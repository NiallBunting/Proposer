import { digest } from './policy.js'
import { inputAllowed } from './input-search.js'

// An event wait suspends a PA request. It cannot store a command to execute.
// Bind a future input to a source already found through guarded input search.
function source(app, id, project) {
  const row = app.bus.one(
    `SELECT e.topic,e.metadata FROM events e JOIN quarantine q ON q.event=e.id
    WHERE e.id=? AND e.topic IN ('email.received','calendar.changed','file.changed','plugin.input')`,
    id
  )
  if (!inputAllowed(row, app.files.connections(), app.options(), project)) return
  const meta = JSON.parse(row.metadata)
  if (meta.connection && meta.change !== 'result')
    return { topic: row.topic, connection: meta.connection, revision: meta.revision }
}

function taskState(app, call) {
  if (
    !app.options().workspaceTools ||
    app.options().workspaceRead !== 'allow' ||
    !(call.project === '@memory' || app.files.projects().includes(call.project))
  )
    return
  let tasks
  try {
    tasks = app.files.read('TASKS.md', call.project)
  } catch {
    return
  }
  const matches = tasks
    .split('\n')
    .filter((line) => /^- \[[ xX]\] /.test(line) && line.slice(6).split(' <!--')[0] === call.title)
  if (matches.length === 1) return matches[0]
}

export function proposeWait(app, event, args, search) {
  const { bus } = app
  const meta = JSON.parse(event.metadata)
  const { reason, progress, ...condition } = args
  const fields = Object.keys(condition).sort().join(',')
  const { at, inputId, project, title, query } = condition
  const wait = { after: bus.one('SELECT max(id) AS id FROM events').id }
  let destination
  if (
    fields === 'at' &&
    typeof at === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(at) &&
    Date.parse(at) > Date.now() &&
    new Date(at).toISOString() === at.replace('Z', '.000Z')
  ) {
    destination = 'Resume at ' + at
  } else if (
    ['inputId', 'inputId,query'].includes(fields) &&
    Number.isSafeInteger(inputId) &&
    search.results.some((r) => r.matches.some((m) => m.id === inputId)) &&
    (query === undefined ||
      (typeof query === 'string' && query.trim() && query.length <= 180 && !/[\x00-\x1f]/.test(query)))
  ) {
    wait.source = source(app, inputId, meta.project)
    if (!wait.source) return
    destination = 'Next input from the source of #' + inputId + (query ? ' containing “' + query + '”' : '')
  } else if (
    fields === 'project,title' &&
    typeof title === 'string' &&
    title.trim() &&
    title.length <= 200 &&
    typeof project === 'string' &&
    (!meta.project || project === meta.project)
  ) {
    const line = taskState(app, condition)
    if (!line?.startsWith('- [ ] ')) return
    wait.task = digest(line.slice(6))
    destination = 'Task completion in ' + project
  } else return
  if (event.topic !== 'chat.received' || !permitted(app, event, meta) || app.approvalBlocked(event)) return
  if (bus.one('SELECT 1 FROM operations WHERE event=?', event.id)) return
  const call = { tool: 'wait_for_event', ...condition, reason }
  const plan = JSON.stringify({
    call,
    wait,
    destination,
    event: event.id,
    policy: 'ask',
    paModel: meta.model
  })
  const token = digest(plan)
  bus.transaction(() => {
    bus.run("INSERT INTO operations VALUES(?,?,'pa',?,'pending',0)", token, event.id, plan)
    bus.log(event.id, {
      actor: 'pa',
      toolCall: { name: call.tool, args },
      tool: call.tool,
      reason,
      progress,
      gate: 'proposal',
      state: 'pending',
      token,
      outcome: destination
    })
  })
  return true
}

function permitted(app, event, meta) {
  const options = app.options()
  return (
    options.chat &&
    options['schedules.create'] !== 'off' &&
    app.modelActive(meta.model) &&
    app.latestChat(meta.thread, event.id) &&
    app.chatTurns(event.id) < options.toolBudget &&
    app.bus.one('SELECT 1 FROM threads WHERE id=? AND project=? AND archived=0', meta.thread, meta.project)
  )
}

// undefined means invalidated, null means still waiting. Matching never
// releases the triggering text. The reader must handle it as any other input.
function check(app, event, plan, now) {
  const meta = JSON.parse(event.metadata)
  if (event.topic !== 'chat.received' || plan.paModel !== meta.model || !permitted(app, event, meta)) return
  const { wait, call } = plan
  if (call.at) return Date.parse(call.at) <= now ? { at: call.at } : null
  if (wait.task) {
    const line = taskState(app, call)
    if (!line || digest(line.slice(6)) !== wait.task) return
    return line.startsWith('- [ ] ') ? null : { project: call.project, completed: call.title }
  }
  const current = source(app, call.inputId, meta.project)
  if (!current || JSON.stringify(current) !== JSON.stringify(wait.source)) return
  const result = app.bus.one(
    `SELECT e.id FROM events e JOIN quarantine q ON e.id=q.event
    WHERE e.id>? AND e.topic=? AND json_extract(e.metadata,'$.connection')=?
    AND json_extract(e.metadata,'$.revision')=? AND json_extract(e.metadata,'$.historical')=0
    AND coalesce(json_extract(e.metadata,'$.change'),'')!='result'
    AND (?='' OR instr(lower(coalesce(json_extract(q.raw,'$.subject'),'')||char(10)||
      coalesce(json_extract(q.raw,'$.body'),'')||char(10)||coalesce(json_extract(q.raw,'$.content'),'')),lower(?))>0)
    ORDER BY e.id LIMIT 1`,
    wait.after,
    current.topic,
    current.connection,
    current.revision,
    call.query ?? '',
    call.query ?? ''
  )
  return result ? { inputId: result.id } : null
}

// A wake may sit in the agent queue across a restart or a configuration
// change. Recheck the original binding just before handing it to a worker.
export function currentWake(app, event, meta) {
  const op = app.bus.one(
    "SELECT plan,token FROM operations WHERE event=? AND state='executed' AND approved=1",
    meta.previous
  )
  if (!op || digest(op.plan) !== op.token) return false
  const plan = JSON.parse(op.plan)
  if (!plan.wait || plan.event !== meta.previous || plan.call.tool !== 'wait_for_event') return false
  const trigger = check(app, event, plan, Date.now())
  return trigger && JSON.stringify(trigger) === JSON.stringify(meta.wake)
}

export function armWait(app, event, plan) {
  if (check(app, event, plan, Date.now()) === undefined) return 'blocked'
  app.bus.run("UPDATE events SET state='waiting_event' WHERE id=?", event.id)
  return 'executed'
}

export function resumeWaits(app, now = Date.now()) {
  const b = app.bus
  for (const row of b.all(`SELECT e.*,o.plan,o.token FROM events e JOIN operations o ON o.event=e.id
    WHERE e.state='waiting_event' AND o.state='executed' AND o.approved=1`)) {
    const plan = JSON.parse(row.plan)
    let wake
    try {
      if (digest(row.plan) === row.token && plan.event === row.id) wake = check(app, row, plan, now)
    } catch {
      /* an inaccessible target cancels the wait */
    }
    if (wake === null) continue
    b.transaction(() => {
      if (!b.run("UPDATE events SET state='done' WHERE id=? AND state='waiting_event'", row.id).changes)
        return
      b.log(row.id, {
        actor: 'host',
        outcome: wake ? 'Wait satisfied' : 'Wait cancelled. Request or scope changed.'
      })
      if (!wake) return
      const meta = JSON.parse(row.metadata)
      const id = app.publishChat('', meta.thread, meta.model, meta.round + 1, row.id, false, wake)
      b.run("UPDATE events SET state='agent' WHERE id=?", id)
    })
  }
}
