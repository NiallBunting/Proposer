import {
  executionFeedback,
  lastEditFailure,
  ToolFeedback,
  unavailableTool,
  invalidReason,
  planningFeedback
} from './tool-feedback.js'
import { rememberDetail } from './chat-work.js'
import { internal } from './tool-names.js'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { senderAlias, visibleSender } from './contacts.js'
import { memoryNote } from './mail.js'
import { validate } from './guard.js'
import { searchLimit, searchRequestValid } from './input-search.js'
import { digest } from './policy.js'
import { pendingApproval, approvalRows, revisionTarget } from './bus.js'
import { inspections, actionTools, inputIntro, defaults, readerTools, proposerTools } from './prompts.js'

export const textLimit = 8000
// Workspace inspections and retained searches have their own per-run ceilings.
const inspectionLimit = 8
// Model-facing summaries of executed external outputs, mirroring the journal state.
const delivery = ({ result: state, resultInput }) =>
  resultInput
    ? 'Result saved as input #' + resultInput
    : state === 'executed'
      ? 'Delivered'
      : state === 'blocked'
        ? 'Blocked by policy'
        : state === 'uncertain'
          ? 'Delivery uncertain'
          : 'Delivery failed'

const bounded = (s, n) => typeof s === 'string' && s.trim() && s.length <= n && !/[\x00-\x1f]/.test(s)
// Question prompts and Jev context may span lines; other control characters stay rejected.
const multiline = (s, n) =>
  typeof s === 'string' && s.trim() && s.length <= n && !/[\x00-\x08\x0b-\x1f]/.test(s)
const only = (args, ...keys) => Object.keys(args).every((k) => keys.includes(k))
// Returns host-authored descriptions of every problem with one submitted
// question, or an empty array when the question is valid. Never echoes the
// model's own text into guidance.
function questionProblems(q, index, backend, fields) {
  const at = 'Question ' + (index + 1) + ' '
  if (!q || typeof q !== 'object' || Array.isArray(q))
    return [at + 'must be an object with type, prompt and the fields its type requires.']
  const problems = []
  const { type, min, max } = q
  if (!Object.hasOwn(q, 'prompt'))
    problems.push(
      at +
        "is missing the required 'prompt' property. Every question needs type, prompt and its own fields. Add a question describing what the reader should classify."
    )
  else if (!multiline(q.prompt, 3000))
    problems.push(
      at + "'prompt' must be a nonempty string of up to 3000 characters using only ordinary whitespace."
    )
  if (backend === 'text') {
    if (type !== 'text') problems.push(at + "must use type 'text' for a free-text answer.")
    if (Object.hasOwn(q, 'field') && (q.field !== 'full' || !Object.hasOwn(fields, 'full')))
      problems.push(
        at + "the optional 'field' property is only 'full', and only when a full excerpt was requested."
      )
    if (!only(q, 'type', 'prompt', ...(Object.hasOwn(q, 'field') ? ['field'] : [])))
      problems.push(
        at +
          'has unexpected properties; a text question accepts only type, prompt and an optional full field.'
      )
    return problems
  }
  if (backend === 'safetype') {
    if (!['integer', 'decimal', 'date', 'datetime'].includes(type)) {
      problems.push(
        at +
          "has an unsupported 'type'. SafeType accepts integer, decimal, date or datetime; use systemone for classification."
      )
      return problems
    }
    if (type === 'date' || type === 'datetime') {
      if (!only(q, 'type', 'prompt'))
        problems.push(
          at + 'has unexpected properties; date and datetime questions accept only type and prompt.'
        )
      return problems
    }
    const number = type === 'integer' ? Number.isSafeInteger : Number.isFinite
    if (!number(min) || !number(max))
      problems.push(
        at +
          'is missing usable \'min\' and \'max\' bounds. Numeric questions need finite numbers, e.g. {"type":"integer","prompt":"How many items are missing?","min":0,"max":10}.'
      )
    else if (min > max) problems.push(at + 'has min greater than max; bounds must satisfy min <= max.')
    if (!only(q, 'type', 'prompt', 'min', 'max'))
      problems.push(
        at + 'has unexpected properties; numeric questions accept only type, prompt, min and max.'
      )
    return problems
  }
  if (!['choice', 'score', 'noul'].includes(type)) {
    problems.push(
      at +
        "has an unsupported 'type'. Jev accepts choice, score or noul; for a free-text summary use ask without state."
    )
    return problems
  }
  if (type === 'noul') {
    if (!only(q, 'type', 'prompt'))
      problems.push(at + 'has unexpected properties; a noul question accepts only type and prompt.')
    return problems
  }
  const key = type === 'choice' ? 'options' : 'levels'
  const submitted = q[key]
  if (!Array.isArray(submitted)) {
    problems.push(
      type === 'choice'
        ? at +
            'is missing the required \'options\' property. Every choice question must contain type, prompt and options: 2–10 unique labels of up to 200 characters each. Example: {"type":"choice","prompt":"What is this email about?","options":["Refund request","Delivery notice"]}.'
        : at +
            'is missing the required \'levels\' property. Every score question must contain type, prompt and levels: 2–10 unique labels ordered lowest first, up to 200 characters each. Example: {"type":"score","prompt":"How urgent is this?","levels":["low","medium","high"]}.'
    )
    return problems
  }
  if (type === 'choice')
    // Redundant Unknown/Other labels are removed automatically before checking.
    q.options = submitted.filter(
      (x) => typeof x !== 'string' || !['unknown', 'other'].includes(x.trim().toLowerCase())
    )
  const kept = q[key]
  submitted.forEach((x, i) => {
    if (!bounded(x, 200))
      problems.push(
        at +
          (type === 'choice' ? 'option ' : 'level ') +
          (i + 1) +
          ' must be a nonempty single-line label of up to 200 characters.'
      )
  })
  if (kept.length < 2 || kept.length > 10)
    problems.push(
      at +
        (type === 'choice' ? 'options' : 'levels') +
        ' must number 2–10; the question has ' +
        kept.length +
        (kept.length === 1 ? ' label' : ' labels') +
        (kept.length === submitted.length ? '.' : ' after removing redundant Unknown/Other labels.')
    )
  if (new Set(kept).size !== kept.length)
    problems.push(at + 'has duplicate labels; each label must be unique.')
  if (!only(q, 'type', 'prompt', key))
    problems.push(
      at + 'has unexpected properties; a ' + type + ' question accepts only type, prompt and ' + key + '.'
    )
  return problems
}

async function answer(readerSystem, api, model, key, text, questions, correction, backend, context, sender) {
  if (backend === 'systemone') {
    const specs = {}
    questions.forEach((q, i) => {
      const spec = { type: q.type, instructions: q.prompt }
      if (q.type === 'choice')
        spec.criteria = Object.fromEntries([...q.options, 'Unknown', 'Other'].map((x) => [x, 'Choose ' + x]))
      if (q.type === 'score') spec.criteria = q.levels
      specs['q' + i] = spec
    })
    const replies = await api.jevBatch(model, key, { context, untrusted: text }, specs)
    return { values: questions.map((q, i) => replies?.['q' + i]?.[q.type]) }
  }
  const request =
    backend === 'text'
      ? { question: questions[0].prompt, text, sender, correction }
      : { text, questions, correction }
  const wire = await api.complete(model, key, readerSystem, JSON.stringify(request))
  if (typeof wire !== 'string' || wire.length > 16000)
    return { error: 'The reader did not return a usable reply.' }
  if (backend === 'text') return { values: [wire] }
  let values
  try {
    // A lossy number invalidates only that answer. Never shift answers between questions.
    values = JSON.parse(wire, (key, value, context) => {
      if (typeof value !== 'number') return value
      const decimal = context.source.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
      return Number.isFinite(value) && String(value) === decimal ? value : null
    })
  } catch {
    return { error: 'The reader returned invalid JSON.' }
  }
  if (!Array.isArray(values)) return { error: 'Expected an ordered array of answers.' }
  if (values.length !== questions.length)
    return { error: 'Expected ' + questions.length + ' answers and received ' + values.length + '.' }
  return { values }
}

async function readBatch(
  readerSystem,
  api,
  model,
  vault,
  text,
  questions,
  fields,
  correction,
  backend,
  context
) {
  if (questions[0].field === 'full') return [{ value: fields.full }]
  // Let the reader answer sender questions without sending the address to the provider.
  const alias = backend === 'text' && fields.sender ? randomUUID() + '@sender.invalid' : undefined
  try {
    const result = await answer(
      readerSystem,
      api,
      model,
      vault.read(model),
      text,
      questions,
      correction,
      backend,
      context,
      alias
    )
    return questions.map((_, i) => {
      const value = result.values?.[i]
      if (alias && typeof value === 'string' && value.includes(alias))
        return { value: value.replaceAll(alias, () => fields.sender), sender: true }
      return { value, error: result.error }
    })
  } catch (cause) {
    // Never store provider bodies, endpoint URLs or arbitrary exception text.
    const error =
      cause?.name === 'TimeoutError'
        ? 'The reader request timed out.'
        : /^HTTP [0-9]{3}$/.test(cause?.message)
          ? 'The reader service returned ' + cause.message + '.'
          : cause?.message === 'fetch failed'
            ? 'Could not reach the reader service. Check the model connection.'
            : cause?.message === 'Invalid model response'
              ? 'The reader service returned an invalid model response.'
              : 'The reader request failed. No answer was available to check.'
    return questions.map(() => ({ error, unavailable: true }))
  }
}

// Only host-authored instructions can be sent back. Never echo a rejected value.
function expected(q) {
  switch (q.type) {
    case 'noul':
      return 'Expected a probability from 0 to 1.'
    case 'score':
      return 'Expected a numeric score within the defined levels.'
    case 'integer':
    case 'decimal':
      return 'Return a JSON ' + q.type + ' between ' + q.min + ' and ' + q.max + '.'
    case 'date':
      return 'Use a real calendar date in YYYY-MM-DD format.'
    case 'datetime':
      return 'Use a valid ISO timestamp with seconds and Z or an explicit offset.'
    case 'choice':
      return 'Choose one exact string from the supplied options.'
    case 'text':
      return 'Return a nonempty string of at most 4000 characters.'
  }
}

// The saved transcript contains only checked values. Pending excerpts never enter it.
export function disclosures(bus, id) {
  const row = bus.one('SELECT * FROM interviews WHERE event=?', id)
  if (!row) return []
  return JSON.parse(row.pending).map((item) => ({
    ...item,
    token: digest(JSON.stringify([id, row.binding, item]))
  }))
}

export function disclose(bus, { id, token, approve }) {
  bus.expireApprovals()
  bus.transaction(() => {
    const items = disclosures(bus, id)
    const item = items.find((x) => x.token === token)
    if (
      !item ||
      typeof approve !== 'boolean' ||
      bus.one('SELECT state FROM events WHERE id=?', id)?.state !== 'disclosure'
    )
      throw Error('Disclosure request changed. Reopen the input.')
    const history = JSON.parse(bus.one('SELECT history FROM interviews WHERE event=?', id).history)
    if (approve) history.at(-1)[item.index].answer = item.excerpt
    // Approval is the owner's consent step: an eligible short answer also
    // becomes a reusable summary for future searches of the same input.
    const reusableSummary =
      approve && !!item.inputId && (item.type === 'summary' || item.canSummarize === true)
    if (reusableSummary)
      bus.run('INSERT INTO shared_summaries VALUES(?,?,?,?)', item.inputId, id, item.round, item.index)
    const remaining = items.filter((x) => x !== item).map(({ token, ...rest }) => rest)
    bus.run(
      'UPDATE interviews SET history=?,pending=? WHERE event=?',
      JSON.stringify(history),
      JSON.stringify(remaining),
      id
    )
    bus.log(id, {
      actor: 'owner',
      round: history.length,
      index: item.index,
      approved: approve,
      reusableSummary,
      outcome:
        (item.type === 'summary' ? 'Summary' : item.type === 'text' ? 'Text' : 'Excerpt') +
        (approve ? ' approved' : ' declined')
    })
    if (!remaining.length) bus.run("UPDATE events SET state='agent' WHERE id=?", id)
  })
}

export async function runAgents({
  api,
  vault,
  bus,
  id,
  models,
  projects,
  description,
  source,
  time,
  markdown,
  meta,
  text,
  note,
  fields = {},
  fileId,
  actions,
  search,
  originalId,
  prompts = defaults,
  system = prompts.triageSystem,
  templates = ['proposer_agent', 'shared_rules'],
  worker = false,
  eligible
}) {
  const { chat, readers } = models
  const chatTurn = source === 'chat.received'
  const actor = chatTurn ? 'pa' : 'proposer'
  const log = (detail) => bus.log(id, detail)
  const binding = digest(JSON.stringify(models))
  const saved = bus.one('SELECT * FROM interviews WHERE event=?', id)
  if (saved && (saved.binding !== binding || saved.pending !== '[]')) throw Error('Review changed')
  const history = saved ? JSON.parse(saved.history) : []
  const topic = { id: 'topic', type: 'hint', prompt: 'Give me a one-word summary of the subject.' }
  const previousHint = bus.trace(id).steps.findLast((step) => step.question?.type === 'hint')
  let hint = previousHint?.answer ?? 'message'
  if (!worker && !previousHint) {
    const model = readers.normal
    const step = { actor: 'reader', agent: model.name, question: topic, tainted: true }
    for (let attempt = 1; attempt <= 2 && eligible(); attempt++) {
      const correction =
        attempt === 2
          ? 'Your previous response failed the dictionary check. Give exactly one lowercase English word without quotes or punctuation.'
          : undefined
      let word
      try {
        word = await api.complete(
          model,
          vault.read(model),
          prompts.hintSystem,
          JSON.stringify({ text, correction })
        )
      } catch {
        log({ ...step, attempt, valid: false, outcome: 'Reader unavailable.' })
        break
      }
      try {
        hint = validate(topic, word)
        log({ ...step, attempt, correction, valid: true, answer: hint })
        break
      } catch {
        log({
          ...step,
          attempt,
          correction,
          valid: false,
          outcome: 'Expected one lowercase English dictionary word.'
        })
      }
    }
  }
  const steps = bus.trace(id).steps
  const steering = steps.filter((s) => s.actor === 'owner' && s.steer).map((s) => s.steer)
  // One journal entry per turn, including batches. Approval resumes reuse the same budget.
  let requestIndex = steps.filter((s) => s.proposerRequest).length
  let previousInput = steps.findLast((s) => s.proposerRequest && s.inputMessage)?.inputMessage
  let previousSystem = steps.findLast((s) => s.proposerRequest && s.system)?.system
  const calls = history.map((_, i) => steps.find((s) => s.decision === 'ask' && s.round === i + 1)?.toolCall)
  // Never share prompt history across events, approvals or resumed runs.
  const conversation = {}
  const workspaceResults = []
  let readCount = steps.filter((s) => s.workspaceRead).length
  // Only a direct owner message can request extra turns. Never inspect source text,
  // schedule instructions, model replies or prior conversation for this signal.
  const request = chatTurn ? meta.text : meta.ownerCommand
  const finishRequested =
    typeof request === 'string' &&
    (/^\/finish\b/i.test(request.trim()) ||
      /^(?:please[ ,]+)?(?:(?:can|could|would|will) you |i (?:want|need) you to )?(?:please[ ,]+)?(?:finish|complete|continue|keep (?:going|working))\b/i.test(
        request.trim()
      ) ||
      /\b(?:until (?:it(?:'s| is) |you(?:'re| are) )?(?:done|complete|finished)|to completion)\b/i.test(
        request
      ))
  const turnBudget = actions.options.toolBudget * (finishRequested ? 2 : 1)
  if (finishRequested)
    log({ actor, outcome: 'Owner requested completion. Turn budget extended to ' + turnBudget + '.' })
  // Actions recorded this run. The model sees them so it can adapt and not repeat itself.
  const takenActions = []
  // Effects already recorded this run. A repeated effect fails closed, as within a batch.
  const takenEffects = []
  const repeated = (effect) => takenEffects.some((previous) => isDeepStrictEqual(previous, effect))
  // Outcomes of this input's proposals, including earlier attempts after a restart.
  const priorProposals = bus
    .all(
      `SELECT state, json_extract(plan,'$.call.tool') AS tool, count(*) AS n FROM operations
       WHERE event=? OR event IN (SELECT id FROM events WHERE parent=?) GROUP BY state, tool`,
      id,
      id
    )
    .map(({ tool, state, n }) => ({ tool, state, count: n }))
  const rejectedTools = () =>
    new Map(
      bus
        .all(
          `SELECT json_extract(plan,'$.call.tool') AS tool, count(*) AS n FROM operations
           WHERE state='rejected' AND (event=? OR event IN (SELECT id FROM events WHERE parent=?))
           GROUP BY tool`,
          id,
          id
        )
        .map(({ tool, n }) => [tool ?? 'an action', n])
    )
  // Mirrors the host approval gate: the same rows decide both, so the model
  // sees every outstanding decision and stops queueing further approvals.
  // Allow-mode externals need no decision, evaluating tasks with Ask policy
  // and held text answers count exactly as the host gate counts them.
  const pendingApprovals = () => {
    const { operations, heldAnswers } = approvalRows(bus, id)
    const counts = new Map()
    for (const { tool } of operations) counts.set(tool, (counts.get(tool) ?? 0) + 1)
    if (heldAnswers) counts.set('held_answer', (counts.get('held_answer') ?? 0) + heldAnswers)
    return [...counts].map(([tool, count]) => ({ tool, count }))
  }
  // Pre-run rejections belong to priorProposals; the notice covers deltas during the run.
  let seenRejected = rejectedTools()
  let ownerNotice
  function inspectionFeedback(name, error) {
    const fallback =
      name === 'bash'
        ? 'Command result unavailable. Do not repeat the command automatically.'
        : 'Path unavailable in the current scope. Check the project and path or use existing evidence.'
    return name + ': ' + (error instanceof ToolFeedback ? error.message : fallback)
  }

  function requestInspection(name, args, step) {
    const plan = JSON.stringify({
      event: id,
      inspection: true,
      call: { tool: name, ...args },
      sequence: readCount,
      sandbox: actions.options.sandbox,
      binding: actions.binding,
      destination:
        (actions.options.sandbox ? 'Sandbox' : 'Host access') + ' · ' + args.project + ' → ' + chat.name
    })
    const token = digest(plan)
    bus.transaction(() => {
      log(step)
      bus.run("INSERT INTO operations VALUES(?,?,'inspection',?,'pending',0)", token, id, plan)
      bus.run("UPDATE events SET state='done' WHERE id=?", id)
      log({ state: 'pending', token })
    })
  }

  async function inspectOnce(name, args, approved = false) {
    let result
    try {
      result = await actions.inspect(name, args, approved)
    } catch (error) {
      result = { error: inspectionFeedback(name, error) }
    }
    if (!eligible()) return
    workspaceResults.push({ name, args, result })
    log({
      actor: 'workspace',
      ...(name === 'bash' && { bash: { project: args.project, command: args.command, ...result } }),
      outcome:
        result?.error ||
        (name === 'bash' ? 'Bash exit ' + (result.code ?? result.signal) : name + ' completed')
    })
  }

  // Consume a single owner-approved request before execution. A crash may lose
  // the result, but must never automatically replay a shell command.
  const ready = bus.one(
    "SELECT * FROM operations WHERE event=? AND actor='inspection' AND state='inspection_ready' AND approved=1",
    id
  )
  if (ready) {
    const plan = JSON.parse(ready.plan)
    if (
      digest(ready.plan) !== ready.token ||
      plan.event !== id ||
      plan.binding !== actions.binding ||
      !eligible() ||
      actions.options[inspections[plan.call.tool]?.key] === 'off'
    ) {
      bus.run("UPDATE operations SET state='blocked' WHERE token=?", ready.token)
      log({ state: 'blocked', outcome: 'Workspace or permission changed. Request cancelled.' })
      return takenActions.length
    }
    bus.transaction(() => {
      bus.run('DELETE FROM operations WHERE token=?', ready.token)
      log({ actor: 'workspace', outcome: 'Running approved ' + plan.call.tool })
    })
    const { tool, ...args } = plan.call
    await inspectOnce(tool, args, true)
  }
  function checkedProposal(toolCall) {
    const { name, args } = toolCall
    const reason = args.reason
    const decision = { actor, agent: chat.name, reason, toolCall }
    if (name === 'capture_observation') {
      if (actions.options['memory.note'] === 'off') throw Error('Memory notes are disabled.')
      const call = checkedNote(args)
      return {
        call,
        step: {
          actor,
          agent: chat.name,
          reason,
          decision: 'propose',
          ...(chatTurn && { toolCall }),
          tool: call.tool,
          outcome: 'Propose a memory note'
        }
      }
    }
    if (name === 'create_task') {
      if (actions.options['projects.create_task'] === 'off') throw Error('Task creation is disabled.')
      const call = checkedTask(args)
      return { call, step: { ...decision, decision: 'propose', outcome: 'Propose a task', ...call } }
    }
    const params = { ...args }
    delete params.reason
    if (Object.hasOwn(internal, name)) {
      if (name === 'add_task') {
        const task = checkedTask(args)
        if (/[<>]/.test(task.title)) throw Error('add_task requires plain text.')
        params.title = task.title
        params.draft = true
      }
      if (name === 'add_memory') {
        if (!only(args, 'reason', 'title') || !bounded(args.title, 1000))
          throw Error('add_memory requires a single line of text and a reason.')
        params.project = '@memory'
      }
      if (name === 'ask_user' || name === 'notify_user' || name === 'notify_draw') {
        if (Object.hasOwn(params, 'ownerQuestion')) throw Error('The host sets the notification type.')
        if (name === 'ask_user') params.ownerQuestion = true
        if (Object.hasOwn(params, 'project')) throw Error('The host sets the project.')
        params.project = actions.displayProject
      }
      if (name === 'edit' && Object.hasOwn(params, 'hmac')) {
        const target = actions.editTarget
        if (!target || params.hmac !== target.hmac || Object.hasOwn(params, 'path'))
          throw Error('edit: use the offered file HMAC or a path, never both.')
        const path = target.resolve()
        if (!path) throw Error('edit: the watched file is unavailable.')
        delete params.hmac
        params.path = path
      }
      const schedule = name === 'schedule'
      if (schedule && params.repeat === 'file') {
        if ('fileHash' in params || 'watchRevision' in params)
          throw Error('schedule: supply inputId only for the file identity.')
        const matched = search.results.some(({ matches }) =>
          matches.some((m) => m.id === params.inputId && m.fileHash)
        )
        if (!matched && !(fileId && originalId === params.inputId))
          throw Error('schedule: first resolve the file with search_inputs or use the current fileInputId.')
        const binding = actions.bindFile(params.inputId, params.target)
        if (!binding)
          throw Error('schedule: use a captured file input ID from an enabled watcher in the target project.')
        Object.assign(params, binding)
      }
      if ('tool' in params || (schedule && 'project' in params))
        throw Error(name + ": unexpected arguments; supply only this tool's fields.")
      if (!projects.includes(schedule ? params.target : params.project))
        throw Error(name + ': unavailable project; choose one of the offered projects.')
      const call = { ...params, tool: internal[name], ...(schedule ? { project: '@config' } : {}) }
      actions.validate(call)
      return {
        call,
        step: {
          ...decision,
          decision: 'propose',
          reason,
          tool: call.tool,
          project: call.project,
          title: call.title,
          outcome: 'Propose ' + name
        }
      }
    }
    const output = actions.connections.find(
      (c) => c.tool.replace('.', '_') === name && c.connection === args.connection
    )
    if (output) {
      const { connection, ...values } = params
      if ('tool' in values)
        throw Error(name + ': unexpected arguments; supply only the connection, its fields and a reason.')
      const call = { ...values, tool: output.tool }
      // Full argument validation at preflight, so a malformed batch is
      // rejected before any consequential tool runs. Staging and delivery
      // revalidate the call independently.
      actions.validateOutput(connection, call)
      return {
        connection,
        call,
        step: { ...decision, tool: output.tool, outcome: 'Propose output' }
      }
    }
  }
  function checkedTask(args) {
    if (!only(args, 'reason', 'project', 'title'))
      throw Error('create_task takes only project, title and a reason.')
    if (!projects.includes(args.project))
      throw Error('create_task: unavailable project; choose one of the offered projects.')
    if (!bounded(args.title, 200))
      throw Error('create_task: title must be a nonempty single-line string of up to 200 characters.')
    return { tool: 'projects.create_task', project: args.project, title: args.title.trim() }
  }
  function checkedNote(args) {
    if (!only(args, 'reason', 'body')) throw Error('capture_observation takes only body and a reason.')
    if (typeof args.body !== 'string' || !args.body.trim() || args.body.length > 4000)
      throw Error('capture_observation: body must be a nonempty string of up to 4000 characters.')
    return memoryNote(worker ? { source: meta.worker, name: meta.name || meta.job?.id } : meta, args.body)
  }
  // Only planning is retryable. Submission can already have committed effects.
  function preflight(name, proposal) {
    try {
      const policy = actions.effectivePolicy(proposal)
      if (policy === 'off')
        return {
          policy,
          guidance: name + ': unavailable under current policy. Choose another action or finish.'
        }
      return { policy }
    } catch (error) {
      return { guidance: planningFeedback(name, error) }
    }
  }

  // Classify a batched response under current host policy. Returns host-authored
  // guidance when the whole response must be rejected, otherwise an ordered plan.
  function batchPlan(calls, offered, pending, state) {
    const reject = (guidance) => ({ guidance })
    if (calls.some(({ name }) => terminalOnly.has(name)))
      return reject(
        'reply, ask_user and no_action_needed end the response by themselves; never combine them with other calls.'
      )
    for (let i = 0; i < calls.length; i++)
      for (let j = i + 1; j < calls.length; j++)
        if (isDeepStrictEqual(calls[i], calls[j]))
          return reject('Do not repeat an identical call within one response.')
    const plans = []
    const effects = []
    const readerFailures = []
    const inspectionCalls = calls.filter(({ name }) => inspect.includes(name)).length
    if (readCount + inspectionCalls > inspectionLimit)
      return reject(
        'The response needs more workspace inspections than remain. Use fewer calls or finish with existing evidence.'
      )
    let searchCalls = 0
    let proposalCalls = 0
    let blocking = 0
    for (const item of calls) {
      const { name, args } = item
      const reason = name === 'ask' ? 'Ask the reader for a specific answer.' : args?.reason
      if (!offered.some((t) => t.function.name === name)) return reject(unavailableTool(name, state))
      // Reader calls carry their own detailed checks, including the reason, so
      // their specific guidance reaches the model instead of this pre-check.
      if (!Object.hasOwn(readerTools, name) && !bounded(reason, 500))
        return reject(name + ': ' + invalidReason)
      if (name === 'search_inputs') {
        if (!searchRequestValid(args))
          return reject('Supply a search query up to 180 characters and a reason.')
        searchCalls++
        plans.push({ kind: 'search', call: item })
        continue
      }
      if (Object.hasOwn(readerTools, name)) {
        try {
          plans.push({
            kind: 'reader',
            call: item,
            blocking: name === 'ask' || name === 'disclosure',
            prep: readerPrep({ name, args, text, fields, jev: !!readers.jev, search })
          })
          if (name === 'ask' || name === 'disclosure') blocking++
        } catch (error) {
          // Report every invalid reader call in the response together.
          readerFailures.push(
            error instanceof ReaderBatchError ? error.guidance : name + ': invalid reader request.'
          )
        }
        continue
      }
      if (inspect.includes(name)) {
        let policy
        try {
          policy = actions.checkInspection(name, args)
        } catch (error) {
          return reject(inspectionFeedback(name, error))
        }
        plans.push({ kind: 'inspect', call: item, policy })
        if (policy === 'ask') blocking++
        continue
      }
      let proposal
      try {
        proposal = checkedProposal(item)
      } catch (error) {
        return reject(proposalGuidance(name, error?.message))
      }
      if (!proposal) return reject(name + ': unavailable or invalid for this review.')
      const effect = name === 'capture_observation' ? args.body : [proposal.connection, proposal.call]
      if (effects.some((previous) => isDeepStrictEqual(previous, effect)) || repeated(effect))
        return reject(REPEATED_ACTION)
      const { policy, guidance } = preflight(name, proposal)
      if (guidance) return reject(guidance)
      effects.push(effect)
      proposalCalls++
      plans.push({ kind: 'proposal', call: item, proposal, effect, policy })
      if (policy === 'ask') blocking++
    }
    if (readerFailures.length) return reject(readerFailures.join(' '))
    if (searchCalls + search.results.length > searchLimit)
      return reject('The retained input search limit is reached. Use existing results or finish.')
    const limit = worker || chatTurn ? 1 : actions.options.proposalLimit
    if (proposalCalls > limit) return reject('The number of proposals is outside the allowed proposal limit.')
    if (blocking > 1)
      return reject(
        'At most one approval-requiring operation may be submitted per response. Keep one such call or finish.'
      )
    if (blocking && (pending.length || actions.approvalBlocked()))
      return reject(
        'An approval is already pending for this input. Do not queue further approval-requiring calls; gather permitted evidence or finish.'
      )
    return { plans }
  }
  // Runs one classified batch. Independent, non-blocking work executes first;
  // approval-requiring calls run last, because they can pause the review.
  async function dispatchBatch(plans) {
    let acted = false
    const decisionFor = (call) => ({
      actor,
      agent: chat.name,
      reason: call.name === 'ask' ? 'Ask the reader for a specific answer.' : call.args?.reason,
      toolCall: call
    })
    const readerRound = async (entry) => {
      const answered = await askBatch({
        prompts,
        api,
        vault,
        bus,
        id,
        models,
        history,
        decision: decisionFor(entry.call),
        eligible,
        search,
        text: entry.prep.text,
        fields: entry.prep.fields,
        originalId
      })
      if (answered) calls.push(entry.call)
      return answered
    }
    // 1. Local searches return immediately.
    for (const entry of plans) if (entry.kind === 'search') search.search(entry.call.args)
    // 2. Structured reader batches cross only through validated answers.
    for (const entry of plans)
      if (entry.kind === 'reader' && !entry.blocking && !(await readerRound(entry))) return 'paused'
    // 3. Allowed workspace inspections run on the spot.
    for (const entry of plans)
      if (entry.kind === 'inspect' && entry.policy === 'allow') {
        readCount++
        const step = {
          ...decisionFor(entry.call),
          workspaceRead: true,
          outcome: 'Requested ' + entry.call.name,
          policy: entry.policy
        }
        log(step)
        await inspectOnce(entry.call.name, entry.call.args)
      }
    // 4. Proposals stage as one batch; Allow executes once it commits.
    const staged = plans.filter((entry) => entry.kind === 'proposal')
    if (staged.length) {
      acted = true
      const submitted = await actions.submit(staged.map((entry) => entry.proposal))
      if (submitted === 'held')
        ownerNotice =
          'This response contains more than one approval-requiring action, or an approval is already pending. At most one approval may be pending per input. Keep a single action or finish.'
      else {
        // A scheduled agenda read supplies context for the briefing in this run.
        if (
          worker &&
          staged.every((e) => e.proposal.call.tool === 'calendar.query') &&
          submitted.every((e) => e?.policy === 'allow')
        )
          acted = false
        takenEffects.push(...staged.map((entry) => entry.effect))
        staged.forEach(({ proposal }, i) => {
          const { call, connection } = proposal
          takenActions.push({
            tool: call.tool,
            outcome: !connection
              ? 'Recorded'
              : submitted[i]?.policy === 'allow'
                ? delivery(submitted[i])
                : 'Requested owner approval'
          })
        })
      }
    }
    // 5. An Ask answer pauses the review on its owner decision.
    for (const entry of plans)
      if (entry.kind === 'reader' && entry.blocking && !(await readerRound(entry))) return 'paused'
    // 6. An Ask inspection pauses the review for the owner decision.
    for (const entry of plans)
      if (entry.kind === 'inspect' && entry.policy === 'ask') {
        if (actions.approvalBlocked()) {
          ownerNotice =
            'An approval is already pending for this input. The inspection was not queued. Wait for the owner decision or finish.'
          continue
        }
        const { name, args } = entry.call
        // Earlier batch work may have awaited a model or changed this target.
        try {
          if (actions.checkInspection(name, args) !== 'ask') {
            correct(name + ': inspection permissions changed. Review the current tools before continuing.')
            return false
          }
        } catch (error) {
          correct(inspectionFeedback(name, error))
          return false
        }
        readCount++
        const step = {
          ...decisionFor(entry.call),
          workspaceRead: true,
          outcome: 'Requested ' + name,
          policy: entry.policy
        }
        requestInspection(name, args, step)
        return 'paused'
      }
    return acted
  }
  let readerValidationError
  function correct(guidance) {
    // Corrections repeat throughout the run; the model-turn budget limits retries.
    if (!eligible()) return false
    readerValidationError = guidance
    log({ actor, outcome: guidance })
    return true
  }
  // Validator messages are host-authored format guidance. Keep them intact;
  // never prepend a second tool name or echo rejected content.
  const proposalGuidance = (name, message) =>
    message?.startsWith(name) ? message : name + ': ' + (message || 'Invalid proposal')
  const REPEATED_ACTION =
    'Do not repeat an action already recorded or proposed this run; choose different work or finish.'
  // Terminal calls end the response by themselves and are never batched.
  const terminalOnly = new Set(['reply', 'ask_user', 'no_action_needed'])
  const inspect = Object.keys(inspections)
  while (eligible()) {
    if (requestIndex >= turnBudget) {
      const outcome = 'Stopped: turn budget of ' + turnBudget + ' reached.'
      const last = readerValidationError || workspaceResults.at(-1)?.result?.error
      const error = 'Turn limit reached. ' + (last || 'No final response was received.')
      log({ actor, outcome, ...(chatTurn && { gate: 'answer', tainted: true, reply: error, error }) })
      return takenActions.length
    }
    search.check()
    const rejected = rejectedTools()
    if ([...rejected].some(([tool, n]) => n > (seenRejected.get(tool) ?? 0))) {
      seenRejected = rejected
      ownerNotice =
        'Owner rejected proposals in this review: ' +
        [...rejected].map(([tool, n]) => tool + ': ' + n).join(', ') +
        '. Rejected actions will not be saved. Do not repeat them; choose different work or finish.'
    }
    // One owner decision per input: the model may keep gathering evidence meanwhile.
    const approvalPending = pendingApprovals()
    const failures = executionFeedback(bus, id)
    const editFailure = fileId && originalId && lastEditFailure(bus, originalId)
    // Unshared senders appear as a stable HMAC pseudonym (username@domain codes) when
    // pseudonyms are enabled, so the model can correlate them without learning the address.
    const sender =
      source === 'email'
        ? (history.flat().find((x) => !x.inputId && x.question.field === 'sender' && x.answer !== 'Unknown')
            ?.answer ??
          visibleSender(bus, fields.sender) ??
          (actions.options.sender ? senderAlias(bus, fields.sender) : 'hidden@hidden'))
        : undefined
    const state = {
      ...actions.context,
      ...(steering.length && { steering: [...steering] }),
      proposalLimit: worker || chatTurn ? 1 : actions.options.proposalLimit,
      // Host-calculated accounting for the model's turn planning.
      turnBudget,
      turnsUsed: requestIndex,
      turnsRemaining: turnBudget - requestIndex,
      inspectionsLeft: inspectionLimit - readCount,
      searchesLeft: searchLimit - search.results.length,
      ...(takenActions.length && { takenActions }),
      ...(priorProposals.length && { priorProposals }),
      ...(approvalPending.length && { approvalPending }),
      ...(failures.length && { executionFeedback: failures }),
      ...(editFailure && { editFailure }),
      ...(ownerNotice && { ownerNotice }),
      ...(readerValidationError && { readerValidationError }),
      workspaceResults,
      markdown,
      ...(!worker && { currentInputId: originalId }),
      input: worker
        ? description
        : inputIntro(source, time, hint, sender, fileId, note) + ' Current Input #' + originalId + '.',
      source,
      description,
      projects,
      hint,
      ...(fileId && { file: fileId }),
      calls,
      fields: Object.keys(fields),
      history,
      inputSearch: search.results
    }
    // Only checked search matches can extend the current file's edit scope.
    const connections = [...(actions.connections ?? [])]
    for (const { matches } of search.results)
      for (const { editConnection } of matches)
        if (
          editConnection &&
          !connections.some((c) => c.tool === 'files.edit' && c.connection === editConnection)
        )
          connections.push({ tool: 'files.edit', connection: editConnection, mode: 'ask' })
    const available = proposerTools({
      ...state,
      options: actions.options,
      worker,
      memory: projects.includes('@memory') && actions.options['memory.note'] !== 'off',
      task: actions.options['projects.create_task'] !== 'off',
      jev: !!readers.jev
    })
    const canInspect = readCount < inspectionLimit
    available.push(
      ...actionTools({ projects, ...actions, connections, actor }).filter(
        (t) => canInspect || !inspect.includes(t.function.name)
      )
    )
    // Chat always ends with a visible answer or proposal. Cap automatic continuations.
    const tools =
      chatTurn && meta.round >= 3 ? available.filter(({ function: fn }) => fn.name === 'reply') : available
    const target = chatTurn && !meta.text ? undefined : revisionTarget(bus, id)
    const revisable = new Set()
    if (target)
      for (const { function: fn } of tools) {
        if (fn.name === 'reply' || fn.name === 'no_action_needed') {
          fn.parameters.properties.withdrawApproval = {
            type: 'integer',
            enum: [target.event],
            description:
              'Optional. Withdraw pending ' +
              target.tool +
              ' #' +
              target.event +
              ' without executing it.' +
              (chatTurn ? ' Only when the owner asks to drop it.' : '')
          }
        }
        if (
          terminalOnly.has(fn.name) ||
          inspect.includes(fn.name) ||
          Object.hasOwn(readerTools, fn.name) ||
          fn.name === 'search_inputs'
        )
          continue
        revisable.add(fn.name)
        fn.parameters.properties.replaceApproval = {
          type: 'integer',
          enum: [target.event],
          description:
            'Optional. A successful replacement cancels pending ' +
            target.tool +
            ' #' +
            target.event +
            '. Submit one revised action for the same request. Fresh approval required.' +
            (chatTurn ? ' Only when the owner requests a revision.' : '')
        }
      }
    // Apply the same rule to custom prompts and every role that can revise a proposal.
    let turnSystem = target ? system + '\n\n' + prompts.revisionInstructions : system
    const sources = [...templates]
    if (target) sources.push('revision')
    if (actions.editTarget && tools.some((t) => t.function.name === 'edit')) {
      sources.push('watched_edit')
      turnSystem += '\n' + prompts.watchedEdit
    }
    const key = vault.read(chat)
    // Snapshot only model-facing labels. Never journal raw fields, document bodies,
    // search results or workspace tool output as part of the request.
    const inputContext = {
      source,
      sender,
      ...(fileId && { file: fileId }),
      ...(!worker && { time, hint, description, fields: state.fields }),
      projects,
      documents: Object.keys(markdown),
      characterLimits: state.characterLimits,
      defaultProject: state.defaultProject
    }
    log({
      proposerRequest: true,
      promptFiles: sources.map((name) => 'prompts/' + name + '.md'),
      ...(previousInput === state.input ? {} : { inputMessage: state.input, inputContext }),
      ...(chatTurn && { actor: 'pa' }),
      ...(worker && { modelBinding: digest(JSON.stringify(chat)) }),
      agent: chat.name,
      ...(previousSystem === turnSystem ? {} : { system: turnSystem }),
      tools: tools.map((t) => t.function.name)
    })
    requestIndex++
    previousInput = state.input
    previousSystem = turnSystem
    actions.trackCall?.(undefined)
    const stats = {}
    const keyForDetail = id + '/' + requestIndex
    const pendingSteers = []
    const request = async () => {
      if (requestIndex < turnBudget) (bus.steerable ??= new Map()).set(id, pendingSteers)
      const live = (bus.streamingDetails ??= new Map())
      stats.onThinking = (text) => {
        const first = !live.has(keyForDetail)
        live.set(keyForDetail, text)
        bus.onThinking?.(keyForDetail, first)
      }
      try {
        if (chatTurn) (bus.pendingChatRequests ??= new Set()).add(id)
        return await api.proposerTurn(chat, key, turnSystem, state, tools, stats, conversation)
      } finally {
        if (chatTurn) bus.pendingChatRequests.delete(id)
        bus.steerable?.delete(id)
        bus.streamingDetails.delete(keyForDetail)
        bus.onStep?.()
      }
    }
    let toolCall
    try {
      toolCall = await request().catch((error) => {
        if (pendingSteers.length || error.name !== 'TimeoutError' || !eligible()) throw error
        log({ actor, outcome: 'Model request timed out. Retrying this turn once.' })
        return request()
      })
    } catch (error) {
      if (pendingSteers.length) {
        steering.push(...pendingSteers.map((item) => item.text))
        continue
      }
      // Never echo model-authored content; guidance is host-authored.
      const feedback = error instanceof ToolFeedback ? error : error.cause
      if (feedback instanceof ToolFeedback && correct(feedback.message)) continue
      if (error.reviewCalls && correct('Use offered functions with valid arguments.')) continue
      throw error
    }
    if (!eligible()) return takenActions.length
    search.check()
    const usage = stats.usage
    const cached = usage?.prompt_tokens_details?.cached_tokens ?? usage?.prompt_cache_hit_tokens
    if (Number.isSafeInteger(cached) && cached >= 0) {
      const total = usage.prompt_tokens
      log({
        actor: 'host',
        modelUsage: {
          request: requestIndex,
          cached,
          ...(Number.isSafeInteger(total) && total >= cached && { total })
        }
      })
    }
    readerValidationError = undefined
    // Discard the entire stale response before validating or dispatching any call.
    if (pendingSteers.length) {
      steering.push(...pendingSteers.map((item) => item.text))
      continue
    }
    rememberDetail(bus, id, requestIndex, stats.reasoning)
    actions.trackCall?.(toolCall)
    // A one-element batch is an ordinary single call.
    if (Array.isArray(toolCall) && toolCall.length === 1) toolCall = toolCall[0]
    if (Array.isArray(toolCall)) {
      if (toolCall.some((call) => call?.args && Object.hasOwn(call.args, 'replaceApproval'))) {
        correct('Submit a replacement as a single call.')
        continue
      }
      if (
        toolCall.some((call) => call?.name === 'files_edit' && Object.hasOwn(call.args ?? {}, 'transform'))
      ) {
        correct('Submit a reader transform as a single files_edit call.')
        continue
      }
      // Validate the entire response against current policy before any dispatch.
      const plan = batchPlan(toolCall, tools, approvalPending, state)
      if (plan.guidance) {
        if (correct(plan.guidance)) continue
        throw Error('Invalid proposal')
      }
      const status = await dispatchBatch(plan.plans)
      // Chat and scheduled runs stay single-action; other reviews keep gathering.
      if (status === 'paused' || ((chatTurn || worker) && status)) return takenActions.length
      continue
    }
    let replacement
    if (toolCall.args && Object.hasOwn(toolCall.args, 'replaceApproval')) {
      const { replaceApproval, ...args } = toolCall.args
      if (!revisable.has(toolCall.name) || replaceApproval !== target?.event) {
        if (correct('No matching pending proposal. Check the offered tools or finish.')) continue
        throw Error('Invalid proposal')
      }
      replacement = target
      toolCall = { name: toolCall.name, args }
    }
    const { name, args } = toolCall
    const reason = name === 'ask' ? 'Ask the reader for a specific answer.' : args?.reason
    // Single calls and batches report the same recoverable problems: host-authored
    // guidance and another model turn. Reader calls validate their own arguments,
    // including the reason, inside readerPrep.
    const offered = tools.some((t) => t.function.name === name)
    if (!offered || (!Object.hasOwn(readerTools, name) && !bounded(reason, 500))) {
      if (!correct(offered ? name + ': ' + invalidReason : unavailableTool(name, state)))
        throw Error('Invalid proposer call')
      continue
    }
    const decision = { actor, agent: chat.name, reason, toolCall }
    if (name === 'search_inputs') {
      if (!searchRequestValid(args)) {
        if (!correct('Invalid input search request; supply a query of up to 180 characters and a reason.'))
          throw Error('Invalid proposal')
        continue
      }
      if (search.results.length >= searchLimit) {
        if (!correct('The retained input search limit is reached. Use existing results or finish.'))
          throw Error('Invalid proposal')
        continue
      }
      search.search(args)
      continue
    }
    const withdraw = () => {
      if (!Object.hasOwn(args, 'withdrawApproval')) return
      bus.expireApprovals()
      if (
        !target ||
        args.withdrawApproval !== target.event ||
        revisionTarget(bus, id)?.token !== target.token ||
        !bus.run(
          "UPDATE operations SET state='superseded' WHERE token=? AND state='pending' AND approved=0",
          target.token
        ).changes
      )
        throw Error('No matching pending proposal to withdraw.')
      bus.log(target.event, {
        state: 'superseded',
        token: target.token,
        outcome: 'Withdrawn without execution',
        reason
      })
    }
    if (name === 'reply') {
      if (
        !only(args, 'reason', 'message', 'withdrawApproval') ||
        typeof args.message !== 'string' ||
        !args.message.trim() ||
        args.message.length > 4000
      ) {
        if (!correct("reply needs a nonempty 'message' of up to 4000 characters; include a short reason."))
          throw Error('Invalid reply')
        continue
      }
      bus.transaction(() => {
        withdraw()
        log({
          ...decision,
          tainted: true,
          reply: args.message,
          agent: chat.name,
          ...(chatTurn && {
            gate: 'answer',
            model: chat.name,
            ms: stats.ms,
            ttft: stats.ttftMs,
            in: stats.usage?.prompt_tokens,
            out: stats.usage?.completion_tokens
          })
        })
      })
      return takenActions.length
    }
    if (inspect.includes(name)) {
      let policy
      try {
        policy = actions.checkInspection(name, args)
      } catch (error) {
        if (!correct(inspectionFeedback(name, error))) throw Error('Invalid proposal')
        continue
      }
      if (policy === 'ask' && actions.approvalBlocked()) {
        ownerNotice =
          'An approval is already pending for this input. The inspection was not queued. Wait for the owner decision or finish.'
        continue
      }
      readCount++
      const step = { ...decision, workspaceRead: true, outcome: 'Requested ' + name, policy }
      if (policy === 'ask') {
        requestInspection(name, args, step)
        return takenActions.length
      }
      log(step)
      await inspectOnce(name, args)
      continue
    }
    let proposal
    // The privileged call contains instructions only. Never put reader text in
    // the tool transcript, retry guidance, or the list of previous effects.
    if (name === 'files_edit' && Object.hasOwn(args, 'transform')) {
      const { connection, transform, inputId = originalId } = args
      const current =
        fileId &&
        inputId === originalId &&
        actions.connections.some((c) => c.tool === 'files.edit' && c.connection === connection)
      const matched = search.results.some((r) =>
        r.matches.some((m) => m.id === inputId && m.editConnection && m.editConnection === connection)
      )
      if (
        !only(args, 'connection', 'transform', 'inputId', 'reason') ||
        !multiline(transform, 3000) ||
        (!current && !matched) ||
        (!replacement && actions.approvalBlocked())
      ) {
        correct(
          'Use transform alone with a current watched file or a search match and its editConnection. Wait for outstanding approvals.'
        )
        continue
      }
      proposal = {
        connection,
        call: { tool: 'files.edit', transform, inputId },
        step: { ...decision, tool: 'files.edit', outcome: 'Propose reader edit' }
      }
    }
    try {
      proposal ??= checkedProposal(toolCall)
    } catch (error) {
      // Validator messages are host-authored format guidance; nothing dispatched yet.
      if (!correct(proposalGuidance(name, error?.message))) throw error
      continue
    }
    if (!proposal && !Object.hasOwn(readerTools, name) && name !== 'no_action_needed') {
      // A proposal-shaped call matched nothing, e.g. an output without an eligible
      // connection. Reader calls and abstentions are handled below, not here.
      if (!correct(name + ': unavailable for this review; choose an offered tool or finish.'))
        throw Error('Invalid proposal')
      continue
    }
    if (proposal) {
      const { call, connection, step } = proposal
      const effect = name === 'capture_observation' ? args.body : [connection, call]
      if (repeated(effect)) {
        if (!correct(REPEATED_ACTION)) throw Error('Invalid proposal')
        continue
      }
      // Single and batched calls share one execution path. Every privileged role
      // obeys the connection mode: Allow delivers once staging commits, Ask waits.
      let held
      let outcome = 'Recorded'
      const { policy, guidance } = preflight(name, proposal)
      // A rejected Dreamer maintenance plan must fail the job, as in app.submit.
      if (policy === 'off' && source === 'dream.run') {
        log({ actor, outcome: 'Check Dreamer permissions and the complete document character limit.' })
        throw Error('Invalid proposal')
      }
      if (guidance) {
        correct(guidance)
        continue
      }
      if (replacement && policy !== 'ask') {
        correct('Only an action requiring approval can replace a pending proposal.')
        continue
      }
      if (call.tool === 'files.edit' && call.transform) {
        const model = readers.normal
        let draft
        try {
          draft = await actions.prepareReaderEdit(connection, call, model)
        } catch {
          correct('No reader edit prepared. File unavailable or invalid draft. Do not repeat this request.')
          continue
        }
        if (!eligible()) return takenActions.length
        search.check()
        if (!draft) {
          log({ actor: 'reader', tainted: true, outcome: 'Reader returned the unchanged file' })
          ownerNotice = 'Reader returned the unchanged file. No edit was staged. Do not repeat.'
          takenEffects.push(effect)
          continue
        }
        proposal = { ...proposal, ...draft }
        log({
          actor: 'reader',
          agent: model.name,
          tainted: true,
          outcome: 'Prepared private watched edit',
          inputId: call.inputId
        })
      }
      const staged = await actions.submit([proposal], replacement)
      if (replacement && staged === 'held') {
        correct(
          'Replacement not applied. The decision changed or the new plan was unavailable. Check current status or finish.'
        )
        continue
      }
      if (staged === 'held') held = true
      else if (connection)
        outcome = staged?.[0]?.policy === 'allow' ? delivery(staged[0]) : 'Requested owner approval'
      if (held)
        ownerNotice =
          'An approval is already pending for this input. This action was not queued. Wait for the owner decision or finish; do not queue further approval-requiring actions.'
      else {
        takenActions.push({
          tool: call.tool,
          outcome: replacement ? 'Replaced pending ' + replacement.tool : outcome
        })
        takenEffects.push(effect)
      }
      if (worker && call.tool === 'calendar.query' && staged?.[0]?.policy === 'allow') continue
      if (chatTurn || worker || (name === 'ask_user' && !held)) return takenActions.length
      continue
    }
    if (name === 'no_action_needed') {
      if (!only(args, 'reason', 'withdrawApproval')) {
        if (
          !correct(
            target
              ? 'Remove extra arguments from no_action_needed.'
              : 'Remove extra arguments; no_action_needed accepts only an optional short reason.'
          )
        )
          throw Error('Unexpected arguments')
        continue
      }
      bus.transaction(() => {
        withdraw()
        log({
          ...decision,
          decision: name,
          ...(chatTurn && { reply: reason, tainted: true }),
          outcome: takenActions.length
            ? 'Finished after ' + takenActions.length + ' action(s)'
            : 'No action needed'
        })
        bus.run(
          'UPDATE events SET state=? WHERE id=? AND state=?',
          takenActions.length ? 'done' : 'no_action_needed',
          id,
          'agent'
        )
      })
      return takenActions.length
    }
    // One approval per input: an answer that needs approval never queues behind
    // an existing decision. Permitted evidence gathering may continue.
    if ((name === 'ask' || name === 'disclosure') && actions.approvalBlocked()) {
      ownerNotice =
        'An approval is already pending for this input. Answers requiring approval cannot be queued. Gather permitted evidence or finish.'
      continue
    }
    try {
      const answered = await askBatch({
        prompts,
        api,
        vault,
        bus,
        id,
        models,
        history,
        decision,
        eligible,
        search,
        text,
        fields,
        originalId
      })
      if (!answered) return takenActions.length
      calls.push(toolCall)
    } catch (error) {
      // Reader guidance already names the failing tool.
      if (!(error instanceof ReaderBatchError) || !correct(error.guidance)) throw error
    }
  }
  return takenActions.length
}

// Only host-written guidance crosses back into the proposer prompt.
class ReaderBatchError extends Error {
  constructor(guidance) {
    super('Invalid reader batch')
    this.guidance = guidance
  }
}

// Host-authored pre-checks for one reader call. Single calls and batches share
// these checks, so a batch can be validated before any dispatch. Problems are
// collected and reported together; guidance never echoes the model's content.
function readerPrep({ name, args, text, fields, jev, search }) {
  const problems = []
  if (!args || typeof args !== 'object' || Array.isArray(args))
    throw new ReaderBatchError('Submit reader arguments as an object with reason and questions.')
  if (!['safetype', 'ask', 'disclosure', 'systemone'].includes(name))
    throw new ReaderBatchError(name + ': unavailable reader tool.')
  if (name === 'systemone' && !jev)
    problems.push('a Jev reader is required for systemone; use ask or safetype for this review.')
  if (name !== 'ask' && !bounded(args.reason, 500))
    problems.push("Add a short 'reason' of up to 500 characters explaining what this reader call checks.")
  let source = text
  let sourceFields = fields
  if (Object.hasOwn(args, 'inputId')) {
    // Retained-search validation: only IDs an earlier search returned, and only
    // while still available, resolve. Fabricated or dependent IDs fail closed.
    try {
      const match = search.source(args.inputId)
      source = match.text
      sourceFields = match.fields
    } catch {
      throw new ReaderBatchError(
        name +
          ': inputId must be an earlier search_inputs result ID.' +
          (text === undefined ? ' Search first.' : ' Omit inputId for the current input.')
      )
    }
  }
  if (source === undefined)
    throw new ReaderBatchError(name + ': include an inputId returned by search_inputs.')
  const backend = name === 'disclosure' || name === 'ask' ? 'text' : name
  let questions = args.questions
  if (name === 'ask') {
    if (!multiline(args.question, 3000))
      problems.push("'question' must be a nonempty string of up to 3000 characters; newlines are allowed.")
    if (!only(args, 'question', 'inputId'))
      problems.push("ask takes only 'question' and an optional search 'inputId'.")
    questions = [{ type: 'text', prompt: args.question }]
  } else if (name === 'disclosure') {
    if (!only(args, 'reason', 'inputId'))
      problems.push("disclosure takes 'reason' and an optional search 'inputId'. Remove any other fields.")
    // Share only the selected reader snapshot, never the entire quarantine record.
    const full =
      typeof source !== 'string'
        ? JSON.stringify(source, null, 2)
        : sourceFields.sender
          ? 'From: ' + sourceFields.sender + '\n\n' + source
          : source
    sourceFields = { full }
    questions = [{ type: 'text', field: 'full', prompt: 'Share the entire reader input?' }]
  } else {
    if (!only(args, 'inputId', 'reason', 'questions', 'state'))
      problems.push(
        'Remove extra arguments; a reader call accepts only reason, questions, state for Jev and a search inputId.'
      )
    if (name !== 'systemone' && Object.hasOwn(args, 'state'))
      problems.push("'state' is only accepted by systemone; remove it from this safetype call.")
    if (name === 'systemone' && !multiline(args.state, 5000))
      problems.push(
        "Include 'state' alongside reason and questions, even with inputId: up to 5000 characters of context (newlines allowed) describing what is already known and what you are investigating. Example arguments: " +
          JSON.stringify({
            state: 'Checking a file change for follow-up.',
            reason: 'Determine whether a task is needed.',
            questions: [{ type: 'noul', prompt: 'Does this require action?' }]
          })
      )
    if (!Array.isArray(questions) || questions.length < 1 || questions.length > 10)
      problems.push(name + ": 'questions' must be an array with 1–10 questions.")
    else questions.forEach((q, i) => problems.push(...questionProblems(q, i, backend, sourceFields)))
  }
  if (problems.length) throw new ReaderBatchError(name + ': ' + problems.join(' '))
  return { backend, questions, text: source, fields: sourceFields }
}

export async function askBatch({
  prompts = defaults,
  api,
  vault,
  bus,
  id,
  models,
  history,
  decision,
  eligible,
  search,
  text,
  fields = {},
  originalId
}) {
  const { chat, readers } = models
  const binding = digest(JSON.stringify(models))
  const log = (detail) => bus.log(id, detail)
  const { name, args } = decision.toolCall
  const {
    backend,
    questions,
    text: source,
    fields: sourceFields
  } = readerPrep({ name, args, text, fields, jev: !!readers.jev, search })
  const model = backend === 'systemone' ? readers.jev : readers.normal

  const batch = questions.map((question) => ({
    question,
    ...(args.inputId && { inputId: args.inputId }),
    answer: 'Unknown'
  }))
  history.push(batch)
  const round = history.length
  // Reserve before dispatch so an interruption leaves a durable reader record.
  const reserved = bus.run(
    `INSERT INTO interviews VALUES(?,?,?,'[]') ON CONFLICT(event)
      DO UPDATE SET history=excluded.history WHERE binding=excluded.binding AND history=? AND pending='[]'`,
    id,
    binding,
    JSON.stringify(history),
    JSON.stringify(history.slice(0, -1))
  )
  if (!reserved.changes) return false
  log({
    ...decision,
    round,
    decision: 'ask',
    backend,
    questions,
    outcome: 'Requested reader batch',
    count: questions.length
  })
  const pending = []
  let requests = batch.map(({ question }, index) => ({ question, index }))
  // Reserve the round once. On restart its unanswered slots stay Unknown,
  // so a crash cannot trigger an extra attempt or auto-release pending text.
  for (let attempt = 1; attempt <= 2 && requests.length; attempt++) {
    if (!eligible()) return false
    search.check()
    const correction =
      attempt === 2
        ? {
            instruction:
              backend === 'text'
                ? 'Return only the corrected plain text answer. Use Unknown if unsure.'
                : 'Correct only the failed answers. Reply with exactly one JSON array and nothing else, ' +
                  'starting with [ and ending with ], containing one value per question in the questions array, ' +
                  'in the same order. Use JSON numbers for integer and decimal questions, "YYYY-MM-DD" strings ' +
                  'for date questions, and ISO 8601 timestamps with seconds and zone for datetime questions. ' +
                  'Use "Unknown" if unsure and "Other" if the format does not fit.',
            errors: requests.map(({ index, issue }) => ({ question: index + 1, issue }))
          }
        : undefined
    if (correction)
      log({ actor: 'policy', decision: 'retry', round, correction, outcome: 'Request corrected answers' })
    const results = await readBatch(
      backend === 'text' ? prompts.textSystem : prompts.safeSystem,
      api,
      model,
      vault,
      source,
      requests.map((r) => r.question),
      sourceFields,
      correction,
      backend,
      args.state
    )
    if (!eligible()) return false
    search.check()
    const retry = []
    requests.forEach(({ question: q, index }, position) => {
      const { value, error, unavailable } = results[position]
      const step = {
        actor: 'reader',
        tainted: true,
        agent: q.field ? 'Local field' : model.name,
        backend,
        round,
        index,
        attempt,
        question: q
      }
      const reject = (issue) => {
        log({ ...step, valid: false, issue, batchError: error })
        if (attempt === 1 && backend !== 'systemone' && !q.field && !unavailable)
          retry.push({ question: q, index, issue })
      }
      if (error) return reject(error)
      if (q.type === 'text' && (q.field || !['Unknown', 'Other'].includes(value))) {
        if (
          !q.field &&
          typeof value === 'string' &&
          value.trim() &&
          (typeof source === 'string'
            ? [source]
            : [source.file, source.previousFile, JSON.stringify(source), JSON.stringify(source, null, 2)]
          ).some((candidate) => typeof candidate === 'string' && candidate.trim() === value.trim())
        )
          return reject('Answer only the question. Do not repeat the entire source. Use Unknown if unsure.')
        if (typeof value !== 'string' || !value.trim() || (!q.field && value.length > 4000))
          return reject(expected(q))
        pending.push({
          inputId: args.inputId ?? originalId,
          round,
          index,
          type: q.type,
          field: q.field,
          ...(name === 'ask' && value.length <= 500 && !results[position].sender && { canSummarize: true }),
          prompt: q.prompt,
          excerpt: value,
          destination: chat.name + ' · ' + chat.model + ' · ' + chat.url
        })
        return log({ ...step, valid: true, outcome: 'Awaiting ' + q.type + ' approval' })
      }
      try {
        batch[index].answer = validate(q, value)
      } catch {
        return reject(expected(q))
      }
      log({ ...step, valid: true, answer: batch[index].answer })
    })
    requests = retry
  }
  // One approval per input: a held answer never queues behind an existing decision.
  if (pending.length && pendingApproval(bus, id)) {
    log({ actor: 'policy', outcome: 'Answers held back: an approval is already pending for this input.' })
    pending.length = 0
  }
  bus.transaction(() => {
    bus.run(
      'UPDATE interviews SET history=?,pending=? WHERE event=?',
      JSON.stringify(history),
      JSON.stringify(pending),
      id
    )
    if (pending.length) bus.run("UPDATE events SET state='disclosure' WHERE id=?", id)
  })
  return !pending.length
}
