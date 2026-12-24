import { editTool } from './tool-definitions.js'
import { reflectionPrompt } from './policy.js'
import { signature } from './connection-context.js'
import { activeModels } from './models.js'

export function queueReflection({ app, b }, id, model, thread) {
  if (!app.options().reflections) return
  b.run(
    `INSERT OR IGNORE INTO reflections(event,model,due,thread)
    SELECT id,?,unixepoch()+?,? FROM events WHERE id=? AND state IN ('agent','done','no_action_needed')
    ON CONFLICT(thread) DO UPDATE SET event=excluded.event,model=excluded.model,due=excluded.due
    WHERE excluded.event > reflections.event`,
    signature(model),
    thread ? 3600 : 0,
    thread ?? null,
    id
  )
}

// Only include worker-facing evidence. Reader answers, inspection results, raw
// captures and tool arguments must never be copied from the journal wholesale.
function evidence(b, row) {
  const metadata = JSON.parse(row.metadata)
  const steps = b.trace(row.id).steps
  const requests = steps.filter((s) => s.proposerRequest)
  return {
    id: row.id,
    request:
      row.topic === 'chat.received'
        ? metadata.text.slice(0, 1500)
        : (metadata.ownerCommand?.slice(0, 1500) ??
          requests.findLast((s) => s.inputMessage)?.inputMessage.slice(0, 1500)),
    operations: b.all(
      'SELECT actor,state FROM operations WHERE event=? OR event IN (SELECT id FROM events WHERE parent=?) LIMIT 8',
      row.id,
      row.id
    ),
    actions: steps
      .filter((s) => s.toolCall && ['pa', 'proposer'].includes(s.actor))
      .slice(-8)
      .map((s) => ({ tool: s.toolCall.name, reason: s.reason?.slice(0, 400) })),
    reply: steps.findLast((s) => s.reply && ['pa', 'proposer'].includes(s.actor))?.reply.slice(0, 2000),
    promptFiles: [...new Set(requests.flatMap((s) => s.promptFiles || []))],
    system: requests.findLast((s) => s.system)?.system.slice(0, 6000)
  }
}

// Count only host-observed signals in the same role, scope and model.
function patterns(bus, rows) {
  const counts = {
    reviews: rows.length,
    invalidCalls: 0,
    repeatedActions: 0,
    exhausted: 0,
    conflicts: 0,
    recovered: 0,
    declined: 0
  }
  for (const row of rows) {
    const steps = bus
      .all('SELECT detail FROM trace WHERE event=? ORDER BY rowid', row.id)
      .map((r) => JSON.parse(r.detail))
    let corrected = false
    for (const step of steps) {
      if (step.correctionKind) {
        counts[step.correctionKind === 'repeat' ? 'repeatedActions' : 'invalidCalls']++
        corrected = true
      }
      if (step.budgetExhausted) counts.exhausted++
    }
    const states = bus.all(
      `SELECT state FROM operations WHERE event=? OR event IN
      (SELECT id FROM events WHERE parent=? AND topic='proposal.requested')`,
      row.id,
      row.id
    )
    counts.declined += steps.filter((s) => s.actor === 'owner' && s.state === 'rejected').length
    counts.conflicts += states.filter((s) => s.state === 'conflict').length
    if (
      corrected &&
      !steps.some((s) => s.budgetExhausted) &&
      (steps.some((s) => s.reply && !s.error) || states.some((s) => s.state === 'executed'))
    )
      counts.recovered++
  }
  return counts
}

// Reuse the ordinary edit contract without offering any other workspace tools.
async function review(live, row, model, input, promptFiles, allowed) {
  const { app, b } = live
  const options = app.options()
  const files = promptFiles.map((path) => path.slice('prompts/'.length)).filter(reflectionPrompt)
  const tools = []
  if (options.workspaceTools && options['workspace.edit'] !== 'off') {
    const edit = editTool(
      { type: 'string', enum: ['@memory', '@prompts'] },
      ' Use @memory for SOUL.md or @prompts for one listed template, omitting the prompts/ prefix.'
    )
    edit.function.parameters.properties.path.enum = ['SOUL.md', ...files]
    tools.push(edit)
  }
  const result = await live.api.proposerTurn(
    model,
    live.vault.read(model),
    app.files.prompts.reflect,
    { markdown: {}, input, history: [], calls: [], turnBudget: 1 },
    tools,
    undefined,
    {},
    true
  )
  if (!allowed()) return
  if (typeof result?.text === 'string')
    return { reflection: result.text.trim().slice(0, 2000) || 'No edit requested.' }
  if (!tools.length || result?.name !== 'edit' || !result.args) throw Error('Invalid reflection')
  const { reason, ...args } = result.args
  if (
    typeof reason !== 'string' ||
    !reason.trim() ||
    reason.length > 500 ||
    Object.keys(args).sort().join() !== 'after,before,path,project' ||
    !(
      (args.project === '@memory' && args.path === 'SOUL.md') ||
      (args.project === '@prompts' && files.includes(args.path))
    )
  )
    throw Error('Invalid edit')
  const report = { reflection: reason, edit: args }
  try {
    const target = b.transaction(() => {
      const event = b.publish(
        'reflection.edit',
        'reflection/' + row.id,
        {
          model: row.model,
          files,
          reason,
          historical: JSON.parse(row.metadata).historical
        },
        row
      )
      const token = app.submit(event, 'reflection', { tool: 'workspace.edit', ...args })
      if (!token) throw Error('Edit unavailable')
      return event.id
    })
    app.flushWrites()
    return { ...report, target }
  } catch (error) {
    return {
      ...report,
      issue: error.approvalPending
        ? 'Another approval is pending. No edit queued.'
        : 'Edit unavailable. Check the exact match, template and permissions.'
    }
  }
}

export async function reflectDue(live) {
  const { app, b } = live
  const row = b.one(`SELECT e.*,r.model FROM reflections r JOIN events e ON e.id=r.event
    WHERE due<=unixepoch() ORDER BY due,event LIMIT 1`)
  if (!row) return false
  const model = activeModels(app.files.connections()).chat
  if (model && live.busy.has(model.id)) return false
  // Claim once before sending. A crash or provider failure cannot replay private context.
  if (!b.run('DELETE FROM reflections WHERE event=?', row.id).changes) return false
  const chat = row.topic === 'chat.received'
  const meta = JSON.parse(row.metadata)
  const thread = meta.thread
  const dreaming = row.topic === 'dream.run' || meta.worker === 'dream.run'
  const role = chat ? 'PA' : dreaming ? 'Dreamer' : 'Proposer'
  const allowed = () => app.reflectionInScope(row.id, row.model) && (!chat || live.latestChat(thread, row.id))
  if (!model || !allowed()) return false
  let promptFiles = []
  let report
  try {
    const rows = chat
      ? b
          .all(
            `SELECT * FROM events WHERE topic='chat.received' AND id<=?
      AND json_extract(metadata,'$.thread')=? AND json_extract(metadata,'$.model')=?
      AND json_extract(metadata,'$.project')=? ORDER BY id DESC LIMIT 6`,
            row.id,
            thread,
            row.model,
            meta.project
          )
          .reverse()
      : [row]
    const turns = rows.map((r) => evidence(b, r))
    if (!turns.at(-1).promptFiles.length) return false
    promptFiles = [...new Set(turns.flatMap((t) => t.promptFiles))]
    const systems = [...new Set(turns.map((t) => t.system))]
    const sample = chat
      ? b.all(
          `SELECT id FROM events WHERE topic='chat.received' AND id<=?
        AND json_extract(metadata,'$.thread')=? AND json_extract(metadata,'$.model')=?
        AND json_extract(metadata,'$.project')=? ORDER BY id DESC LIMIT 20`,
          row.id,
          thread,
          row.model,
          meta.project
        )
      : b.all(
          `SELECT e.id FROM events e WHERE e.topic=? AND e.id<=?
          AND json_extract(e.metadata,'$.connection') IS ? AND json_extract(e.metadata,'$.worker') IS ?
          AND EXISTS(SELECT 1 FROM trace t WHERE t.event=e.id AND json_extract(t.detail,'$.modelBinding')=?)
          ORDER BY e.id DESC LIMIT 20`,
          row.topic,
          row.id,
          meta.connection ?? null,
          meta.worker ?? null,
          row.model
        )
    const summary = patterns(b, sample)
    const input = JSON.stringify({
      role,
      patterns: summary,
      'SOUL.md': app.files.read('SOUL.md', '@memory').slice(0, 12000),
      systems,
      turns: turns.map((t) => ({ ...t, system: systems.indexOf(t.system) }))
    })
    report = { ...(await review(live, row, model, input, promptFiles, allowed)), patterns: summary }
  } catch {
    report = {
      reflection: 'Reflection unavailable. Check the model connection, response format and SOUL.md.'
    }
  }
  if (!allowed()) return false
  b.log(row.id, { actor: 'reflection', tainted: true, role, promptFiles, ...report })
  return true
}
