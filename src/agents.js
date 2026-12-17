import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { senderAlias, visibleSender } from './contacts.js'
import { validateInspection } from './workspace-tools.js'
import { memoryNote } from './mail.js'
import { validate, vocabulary } from './guard.js'
import { searchLimit, searchRequestValid } from './input-search.js'
import { digest, flightConfirmationTask } from './policy.js'
import { pendingApproval, approvalRows } from './bus.js'
import {
  inspections,
  actionTools,
  inputIntro,
  hintSystem,
  triageSystem,
  safeSystem,
  textSystem,
  readerTools,
  proposerTools
} from './prompts.js'

export const budget = 3
export const textLimit = 8000
// Workspace inspections and retained searches have their own per-run ceilings.
const inspectionLimit = 8
const generic = new Set([
  'file',
  'document',
  'message',
  'update',
  'change',
  'note',
  'text',
  'unknown',
  'other',
  'data',
  'content',
  'inbox'
])
const vagueTitle =
  /^review (?:the )?(?:file|document|message|note|input)(?: (?:update|change|request|confirmation|cancellation))?[.!]?$/i
// Model-facing summaries of executed external outputs, mirroring the journal state.
const delivery = (state) =>
  state === 'executed'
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

async function answer(api, model, key, text, questions, correction, backend, context, sender) {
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
  const readerSystem = backend === 'text' ? textSystem : safeSystem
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

async function readBatch(api, model, vault, text, questions, fields, correction, backend, context) {
  if (questions[0].field === 'full') return [{ value: fields.full }]
  // Let the reader answer sender questions without sending the address to the provider.
  const alias = backend === 'text' && fields.sender ? randomUUID() + '@sender.invalid' : undefined
  try {
    const result = await answer(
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
  } catch {
    return questions.map(() => ({ error: 'The reader request failed.', unavailable: true }))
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
  memory,
  task,
  text,
  note,
  fields = {},
  fileId,
  actions,
  search,
  originalId,
  system = triageSystem,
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
        word = await api.complete(model, vault.read(model), hintSystem, JSON.stringify({ text, correction }))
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
  const titles =
    !worker && vocabulary.includes(hint) && !generic.has(hint)
      ? ['confirmation', 'cancellation', 'request', 'update'].map((k) => 'Review ' + hint + ' ' + k)
      : []
  if (hint === 'flight') titles.push(flightConfirmationTask)
  const steps = bus.trace(id).steps
  let previousInput = steps.findLast((s) => s.proposerRequest && s.inputMessage)?.inputMessage
  let previousSystem = steps.findLast((s) => s.proposerRequest && s.system)?.system
  const calls = history.map((_, i) => steps.find((s) => s.decision === 'ask' && s.round === i + 1)?.toolCall)
  const workspaceResults = []
  let readCount = steps.filter((s) => s.workspaceRead).length
  const turnBudget = actions.options.toolBudget
  let toolTurns = 0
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
  async function inspectOnce(name, args, approved = false) {
    let result
    try {
      result = await actions.inspect(name, args, approved)
    } catch {
      result = { error: 'Unavailable path, invalid arguments or tool limit.' }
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
      !eligible()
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
    if (name === 'memory_note') {
      const call = checkedNote(args)
      return {
        call,
        step: {
          actor,
          agent: chat.name,
          reason,
          decision: 'propose',
          tool: call.tool,
          outcome: 'Propose a memory note'
        }
      }
    }
    if (name === 'create_task') {
      const call = checkedTask(args)
      return { call, step: { ...decision, decision: 'propose', outcome: 'Propose a task', ...call } }
    }
    const internal = {
      write: 'workspace.write',
      edit: 'workspace.edit',
      add_note: 'projects.add_note',
      complete_task: 'projects.complete_task',
      schedule: 'schedules.create'
    }
    const params = { ...args }
    delete params.reason
    if (Object.hasOwn(internal, name)) {
      const schedule = name === 'schedule'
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
    if (vagueTitle.test(args.title.trim()))
      throw Error(
        "create_task: the title is too generic; describe the specific action, e.g. 'Review invoice request'."
      )
    const title = args.title.trim()
    const task = { tool: 'projects.create_task', project: args.project, title }
    return { ...task, ...(titles.includes(title) && !meta.ownerCommand ? {} : { draft: true }) }
  }
  function checkedNote(args) {
    if (!only(args, 'reason', 'body')) throw Error('memory_note takes only body and a reason.')
    if (typeof args.body !== 'string' || !args.body.trim() || args.body.length > 4000)
      throw Error('memory_note: body must be a nonempty string of up to 4000 characters.')
    return memoryNote(worker ? { source: meta.worker, name: meta.name || meta.job?.id } : meta, args.body)
  }
  // Classify a batched response under current host policy. Returns host-authored
  // guidance when the whole response must be rejected, otherwise an ordered plan.
  function batchPlan(calls, offered, pending) {
    const reject = (guidance) => ({ guidance })
    if (calls.some(({ name }) => terminalOnly.has(name)))
      return reject(
        'reply and no_action_needed end the response by themselves; never combine them with other calls.'
      )
    for (let i = 0; i < calls.length; i++)
      for (let j = i + 1; j < calls.length; j++)
        if (isDeepStrictEqual(calls[i], calls[j]))
          return reject('Do not repeat an identical call within one response.')
    const plans = []
    const effects = []
    const readerFailures = []
    let readerCalls = 0
    let inspectionCalls = 0
    let searchCalls = 0
    let proposalCalls = 0
    let blocking = 0
    for (const item of calls) {
      const { name, args } = item
      const reason = name === 'ask' ? 'Ask the reader for a specific answer.' : args?.reason
      if (!offered.some((t) => t.function.name === name))
        return reject('Use offered functions with valid arguments and a short reason.')
      // Reader calls carry their own detailed checks, including the reason, so
      // their specific guidance reaches the model instead of this pre-check.
      if (!Object.hasOwn(readerTools, name) && !bounded(reason, 500))
        return reject('Use offered functions with valid arguments and a short reason.')
      if (name === 'search_inputs') {
        if (!searchRequestValid(args)) return reject('Invalid input search request.')
        searchCalls++
        plans.push({ kind: 'search', call: item })
        continue
      }
      if (Object.hasOwn(readerTools, name)) {
        readerCalls++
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
          policy = validateInspection(
            actions.options,
            actions.extras.length ? [...projects, '@extra'] : projects,
            name,
            args
          )
        } catch {
          return reject('Unavailable workspace inspection.')
        }
        inspectionCalls++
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
      const effect = name === 'memory_note' ? args.body : [proposal.connection, proposal.call]
      if (effects.some((previous) => isDeepStrictEqual(previous, effect)) || repeated(effect))
        return reject(REPEATED_ACTION)
      // The effective host policy decides approval, not the tool name. Planning
      // can fail on workspace state; report it recoverably without echoing
      // private exception details, so no call in the batch is dispatched.
      let policy
      try {
        policy = actions.effectivePolicy(proposal)
      } catch {
        return reject(
          name + ': this action cannot be prepared for this review; choose a different action or finish.'
        )
      }
      if (policy === 'off') return reject('Invalid proposal.')
      effects.push(effect)
      proposalCalls++
      plans.push({ kind: 'proposal', call: item, proposal, effect, policy })
      if (policy === 'ask') blocking++
    }
    if (readerFailures.length) return reject(readerFailures.join(' '))
    if (readerCalls + history.length > budget)
      return reject(
        'The response needs more reader rounds than remain. Split the reader questions across turns.'
      )
    if (readCount + inspectionCalls > inspectionLimit)
      return reject('The response needs more workspace inspections than remain.')
    if (searchCalls + search.results.length > searchLimit)
      return reject('The retained input search limit is reached.')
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
        takenEffects.push(...staged.map((entry) => entry.effect))
        staged.forEach(({ proposal }, i) => {
          const { call, connection } = proposal
          takenActions.push({
            tool: call.tool,
            outcome: !connection
              ? 'Recorded'
              : submitted[i]?.policy === 'allow'
                ? delivery(submitted[i].result)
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
        readCount++
        const step = {
          ...decisionFor(entry.call),
          workspaceRead: true,
          outcome: 'Requested ' + name,
          policy: entry.policy
        }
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
  const terminalOnly = new Set(['reply', 'no_action_needed'])
  const inspect = Object.keys(inspections)
  while (eligible()) {
    if (toolTurns >= turnBudget) {
      log({ actor, outcome: 'Stopped: turn budget of ' + turnBudget + ' reached.' })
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
      proposalLimit: worker || chatTurn ? 1 : actions.options.proposalLimit,
      // Host-calculated accounting for the model's turn planning.
      turnBudget,
      turnsUsed: toolTurns,
      turnsRemaining: turnBudget - toolTurns,
      inspectionsLeft: inspectionLimit - readCount,
      searchesLeft: searchLimit - search.results.length,
      ...(takenActions.length && { takenActions }),
      ...(priorProposals.length && { priorProposals }),
      ...(approvalPending.length && { approvalPending }),
      ...(ownerNotice && { ownerNotice }),
      ...(readerValidationError && { readerValidationError }),
      workspaceResults,
      markdown,
      input: worker ? description : inputIntro(source, time, hint, sender, fileId, note),
      source,
      description,
      projects,
      hint,
      ...(fileId && { file: fileId }),
      titles,
      calls,
      fields: Object.keys(fields),
      history,
      inputSearch: search.results,
      roundsLeft: budget - history.length
    }
    const available = proposerTools({
      ...state,
      options: actions.options,
      worker,
      memory,
      task,
      jev: !!readers.jev
    })
    const canInspect = readCount < inspectionLimit
    available.push(
      ...actionTools({ projects, ...actions }).filter((t) => canInspect || !inspect.includes(t.function.name))
    )
    // Chat always ends with a visible answer or proposal. Cap automatic continuations.
    const tools = chatTurn
      ? available.filter(({ function: fn }) =>
          meta.round >= 3 ? fn.name === 'reply' : fn.name !== 'no_action_needed'
        )
      : available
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
      ...(previousInput === state.input ? {} : { inputMessage: state.input, inputContext }),
      ...(chatTurn && { actor: 'pa' }),
      ...(worker && { modelBinding: digest(JSON.stringify(chat)) }),
      agent: chat.name,
      ...(previousSystem === system ? {} : { system }),
      tools: tools.map((t) => t.function.name)
    })
    previousInput = state.input
    previousSystem = system
    actions.trackCall?.(undefined)
    const stats = {}
    const request = () => api.proposerTurn(chat, key, system, state, tools, stats)
    let toolCall
    try {
      toolCall = await request().catch((error) => {
        if (error.name !== 'TimeoutError' || !eligible()) throw error
        log({ actor, outcome: 'Model request timed out. Retrying this turn once.' })
        return request()
      })
    } catch (error) {
      // A response rejected by the connector still spends one model turn.
      toolTurns += 1
      // Never echo model-authored content; guidance is host-authored.
      if (error.reviewCalls && correct('Use offered functions with valid arguments.')) continue
      throw error
    }
    if (!eligible()) return takenActions.length
    search.check()
    readerValidationError = undefined
    actions.trackCall?.(toolCall)
    // Every model response spends one turn, however many calls it contains.
    toolTurns += 1
    // A one-element batch is an ordinary single call.
    if (Array.isArray(toolCall) && toolCall.length === 1) toolCall = toolCall[0]
    if (Array.isArray(toolCall)) {
      // Validate the entire response against current policy before any dispatch.
      const plan = batchPlan(toolCall, tools, approvalPending)
      if (plan.guidance) {
        if (correct(plan.guidance)) continue
        throw Error('Invalid proposal')
      }
      const status = await dispatchBatch(plan.plans)
      // Chat and scheduled runs stay single-action; other reviews keep gathering.
      if (status === 'paused' || ((chatTurn || worker) && status)) return takenActions.length
      continue
    }
    const { name, args } = toolCall
    const reason = name === 'ask' ? 'Ask the reader for a specific answer.' : args?.reason
    // Single calls and batches report the same recoverable problems: host-authored
    // guidance and another model turn. Reader calls validate their own arguments,
    // including the reason, inside readerPrep.
    if (
      !tools.some((t) => t.function.name === name) ||
      (!Object.hasOwn(readerTools, name) && !bounded(reason, 500))
    ) {
      if (!correct('Use offered functions with valid arguments and a short reason.'))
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
        if (!correct('The retained input search limit is reached.')) throw Error('Invalid proposal')
        continue
      }
      search.search(args)
      continue
    }
    if (name === 'reply') {
      if (
        !only(args, 'reason', 'message') ||
        typeof args.message !== 'string' ||
        !args.message.trim() ||
        args.message.length > 4000
      ) {
        if (
          !correct(
            "reply needs a nonempty 'message' of up to 4000 characters; supply only the reason and message arguments."
          )
        )
          throw Error('Invalid reply')
        continue
      }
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
      return takenActions.length
    }
    if (inspect.includes(name)) {
      let policy
      try {
        policy = validateInspection(
          actions.options,
          actions.extras.length ? [...projects, '@extra'] : projects,
          name,
          args
        )
      } catch {
        // The same recoverable guidance a batched inspection receives.
        if (!correct('Unavailable workspace inspection.')) throw Error('Invalid proposal')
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
        return takenActions.length
      }
      log(step)
      await inspectOnce(name, args)
      continue
    }
    let proposal
    try {
      proposal = checkedProposal(toolCall)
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
      const effect = name === 'memory_note' ? args.body : [connection, call]
      if (repeated(effect)) {
        if (!correct(REPEATED_ACTION)) throw Error('Invalid proposal')
        continue
      }
      // Single and batched calls share one execution path. Every privileged role
      // obeys the connection mode: Allow delivers once staging commits, Ask waits.
      let held
      let outcome = 'Recorded'
      const staged = await actions.submit([proposal])
      if (staged === 'held') held = true
      else if (connection)
        outcome = staged?.[0]?.policy === 'allow' ? delivery(staged[0].result) : 'Requested owner approval'
      if (held)
        ownerNotice =
          'An approval is already pending for this input. This action was not queued. Wait for the owner decision or finish; do not queue further approval-requiring actions.'
      else {
        if (connection && chatTurn) log(step)
        takenActions.push({ tool: call.tool, outcome })
        takenEffects.push(effect)
      }
      if (chatTurn || worker) return takenActions.length
      continue
    }
    if (name === 'no_action_needed') {
      if (!only(args, 'reason')) {
        if (!correct('Remove extra arguments; no_action_needed accepts only an optional short reason.'))
          throw Error('Unexpected arguments')
        continue
      }
      bus.transaction(() => {
        log({
          ...decision,
          decision: name,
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
      throw new ReaderBatchError(name + ': inputId must be an earlier search_inputs result ID.')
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
      problems.push(
        "disclosure takes only 'reason' and an optional search 'inputId'; use ask for every question."
      )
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
  if (history.length >= budget)
    throw new ReaderBatchError(
      name +
        ': the reader round budget is exhausted. Finish without reader answers or use the remaining non-reader tools.'
    )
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
  // Reserve before dispatch so interruption cannot reset the budget.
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
