import { endpoint, boundedChunks, responseText } from './connectors/http.js'
import { calendarAdapter } from './connectors/calendar.js'
import { mailbox, sendMail } from './connectors/mail.js'
import { watch, writeWatched } from './connectors/files.js'
export { calendar, calendarFeed } from './connectors/calendar.js'
export { mailboxIdle } from './connectors/mail.js'
export { watchPath } from './connectors/files.js'
export { endpoint, mailbox, watch }
import { plugins, pluginTools, available } from './plugins.js'
import { browserAdapter } from './browser.js'
import { argumentLimit, reviewInstruction } from './prompts.js'
import { ToolFeedback, unavailableTool } from './tool-feedback.js'
import { Agent, fetch as modelFetch } from 'undici'
import { defaultModelTimeoutMinutes } from './settings.js'
import { isAbsolute } from 'node:path'

import { outputs } from './tool-names.js'
export { outputs }
export const fields = {
  mail: ['host', 'port', 'user', 'mailbox', 'smtp', 'smtpPort', 'from'],
  watcher: ['path'],
  ...Object.fromEntries(Object.entries(plugins).map(([type, p]) => [type, Object.keys(p.fields)])),
  model: ['url', 'model', 'workspace', 'provider']
}
const email = (value) => typeof value === 'string' && /^[a-z0-9._+-]+@[a-z0-9.-]+$/i.test(value)
const host = (value) => typeof value === 'string' && /^[a-zA-Z0-9.-]+$/.test(value)
export function validateConnection(c, projects) {
  if (!Object.hasOwn(fields, c.type) || !c.name?.trim() || c.name.length > 80 || c.description.length > 500)
    throw Error('Check the name and description')
  if (c.type === 'watcher' && c['files.edit'] === 'allow') throw Error('Watched edits require Ask or Off.')
  for (const tool of outputs[c.type] || [])
    if (c[tool] !== undefined && !['ask', 'allow', 'off'].includes(c[tool]))
      throw Error('Choose Ask, Allow or Off for each output')
  if (c.project && !projects.includes(c.project)) throw Error('Unknown target project')
  if (c.type === 'mail') {
    if (!host(c.host) || !c.user || !c.mailbox || (c.smtp && (!host(c.smtp) || !email(c.from))))
      throw Error('Check IMAP and SMTP settings')
    for (const port of [c.port, c.smtpPort])
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid port')
  } else if (c.type === 'watcher') {
    if (!isAbsolute(c.path)) throw Error('Choose an absolute file or folder path')
    if (c.trustFileNames !== undefined && typeof c.trustFileNames !== 'boolean')
      throw Error('Trust file names must be on or off')
  } else {
    if (adapters[c.type]) adapters[c.type].validate(c)
    else endpoint(c.url)
    if (c.type === 'model') {
      if (!c.model) throw Error('Enter a model ID')
      if (!['regular', 'jev', 'reader', 'reader-jev'].includes(c.provider ?? 'regular'))
        throw Error('Unknown model provider')
      if (c.provider && c.provider !== 'regular' && c.workspace)
        throw Error(
          c.provider === 'jev' ? 'Jev supports Proposer review only' : 'Readers cannot access the workspace'
        )
    }
  }
  return c
}

// Use one total deadline even if the server spends over five minutes before its first byte.
const modelDispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 })
const modelTimeout = (c) => (c.modelTimeoutMinutes ?? defaultModelTimeoutMinutes) * 60000

// Some servers mirror the same text across fields. Use one readable channel
// and never render opaque signatures, encrypted blocks or ordinary output.
// Shapes follow what OpenAI-compatible gateways actually emit (see the
// oh-my-pi provider notes): plain reasoning strings, OpenRouter/Bifrost
// `reasoning_details` entries (text and summary fragments; encrypted entries
// carry opaque data), LiteLLM `thinking_blocks` — sometimes mirrored under
// `provider_specific_fields` — and inline `<think>` spans.
function thinkingText(delta) {
  for (const field of [delta.reasoning_content, delta.reasoning, delta.reasoning_text, delta.thinking])
    if (typeof field === 'string' && field) return field
  const providerFields = delta.provider_specific_fields
  for (const parts of [
    delta.reasoning_details,
    delta.thinking_blocks,
    providerFields?.thinking_blocks,
    delta.content
  ]) {
    if (!Array.isArray(parts)) continue
    const text = parts
      .map((part) => {
        if (part?.type === 'reasoning.text' && typeof part.text === 'string') return part.text
        if (part?.type === 'reasoning.summary' && typeof part.summary === 'string') return part.summary
        if (part?.type === 'thinking' && typeof part.thinking === 'string') return part.thinking
        return ''
      })
      .join('')
    if (text) return text
  }
  return ''
}

// Keep tag fragments across SSE boundaries. Only explicitly marked spans
// are displayable, even when the same chunk also contains normal prose.
function taggedThinking() {
  let inside = false,
    pending = ''
  return (content) => {
    if (typeof content !== 'string') return ''
    pending += content
    let output = ''
    while (pending) {
      const tag = inside ? '</think>' : '<think>'
      const index = pending.indexOf(tag)
      if (index === -1) {
        let keep = Math.min(tag.length - 1, pending.length)
        while (keep && !pending.endsWith(tag.slice(0, keep))) keep--
        if (inside) output += pending.slice(0, pending.length - keep)
        pending = pending.slice(pending.length - keep)
        break
      }
      if (inside) output += pending.slice(0, index)
      pending = pending.slice(index + tag.length)
      inside = !inside
    }
    return output
  }
}

// Assemble a single choice before applying the same tool validator as JSON.
// Only provider reasoning can leave this function while a call is incomplete.
const oversized =
  'Keep each complete JSON argument string within ' +
  argumentLimit +
  ' characters, including escaping. Prefer a smaller exact edit where possible.'
const tooMany = 'Too many tool calls in one response. Send fewer calls within the turn budget.'
const truncated = 'The response was cut short. Send fewer calls or shorter arguments.'

async function streamedTurn(response, turnBudget, progress) {
  const calls = []
  const tagged = taggedThinking()
  const decoder = new TextDecoder()
  let buffer = '',
    reasoning = '',
    finish,
    usage,
    done = false
  const invalid = () => {
    throw Error('Invalid model stream')
  }
  function read(line) {
    if (!line.startsWith('data:')) return
    const data = line.slice(5).trim()
    if (done) invalid()
    if (data === '[DONE]') {
      done = true
      return
    }
    let chunk
    try {
      chunk = JSON.parse(data)
    } catch {
      invalid()
    }
    if (!chunk || chunk.error) invalid()
    if (chunk.usage) usage = chunk.usage
    if (chunk.usage && !chunk.choices?.length) return
    if (!Array.isArray(chunk.choices) || chunk.choices.length !== 1 || finish != null) invalid()
    const choice = chunk.choices[0]
    if (!choice || (choice.index ?? 0) !== 0) invalid()
    const delta = choice.delta ?? {}
    if (delta.refusal != null || delta.function_call != null) invalid()
    const text = thinkingText(delta) || tagged(delta.content)
    if (text && reasoning.length < 8000) {
      // Some gateways send the entire growing transcript on each update.
      reasoning = (reasoning.length >= 4 && text.startsWith(reasoning) ? text : reasoning + text).slice(
        0,
        8000
      )
      progress(reasoning)
    }
    if (delta.tool_calls != null && !Array.isArray(delta.tool_calls)) invalid()
    for (const part of delta.tool_calls ?? []) {
      const index = part?.index
      if (!Number.isInteger(index) || index < 0 || index > calls.length) invalid()
      if (index >= turnBudget) throw new ToolFeedback(tooMany)
      const call = (calls[index] ??= { function: { name: '', arguments: '' } })
      if (part.type != null) {
        if (part.type !== 'function') invalid()
        call.type = part.type
      }
      for (const key of ['name', 'arguments']) {
        const fragment = part.function?.[key]
        if (fragment == null) continue
        if (typeof fragment !== 'string') invalid()
        call.function[key] += fragment
        if (key === 'arguments' && call.function[key].length > argumentLimit)
          throw new ToolFeedback(oversized)
        if (key === 'name' && call.function.name.length > 16000) invalid()
      }
    }
    finish = choice.finish_reason
  }
  for await (const chunk of boundedChunks(response)) {
    buffer += decoder.decode(chunk, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop()
    for (const line of lines) read(line.trim())
  }
  read((buffer + decoder.decode()).trim())
  if (finish === 'length') throw new ToolFeedback(truncated)
  if (!['tool_calls', 'stop'].includes(finish)) invalid()
  return { choices: [{ finish_reason: finish, message: { tool_calls: calls, reasoning } }], usage }
}

async function modelRequest(c, url, key, body, stream) {
  const signal = AbortSignal.timeout(modelTimeout(c))
  const send = (payload) =>
    modelFetch(url, {
      dispatcher: modelDispatcher,
      redirect: 'error',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
      body: JSON.stringify(payload),
      signal
    })
  let response = await send(body)
  // Some compatible servers reject streaming tools before starting a turn.
  if (stream && [400, 422].includes(response.status)) {
    await response.body?.cancel()
    const { stream_options, ...plain } = body
    // A rejection can concern just the optional usage report.
    response = await send(plain)
    if ([400, 422].includes(response.status)) {
      await response.body?.cancel()
      response = await send({ ...plain, stream: false })
    }
  }
  if (stream && response.headers.get('content-type')?.includes('text/event-stream'))
    return streamedTurn(response, stream.turnBudget, stream.progress)
  const raw = await responseText(response)
  try {
    return JSON.parse(raw)
  } catch {
    throw Error('Invalid model response')
  }
}

export async function jevBatch(c, key, state, questions) {
  const base = endpoint(c.url).replace(/\/v1\/$/, '/')
  const response = await modelRequest(c, base + 'v1/systemone', key, {
    model: c.model,
    state,
    questions
  })
  return response?.answers
}

export async function jevQuestion(c, key, state, id, spec) {
  const answers = await jevBatch(c, key, state, { [id]: spec })
  return answers?.[id]?.choice
}

export async function jevChoice(c, key, state, instructions = reviewInstruction) {
  return jevQuestion(c, key, state, 'decision', {
    type: 'choice',
    instructions,
    criteria: { review: 'Keep the proposed task for policy review', skip: 'Discard the proposed task' }
  })
}

export function reviewChoice(value) {
  if (value !== 'review' && value !== 'skip') throw Error('Invalid model choice')
  return value
}

const unsupportedReply = (message) =>
  (message.tool_calls != null && (!Array.isArray(message.tool_calls) || message.tool_calls.length > 0)) ||
  message.function_call != null ||
  message.refusal != null

const checkedReply = (content, finish, sawTool) => {
  if (![undefined, 'stop'].includes(finish)) throw Error('Expected one complete model response')
  if (typeof content !== 'string' || !content.trim() || sawTool) throw Error('Invalid model reply')
  if (content.length > 16000) throw Error('Invalid model response')
  return content
}

function chatEndpoint(c) {
  const base = endpoint(c.url)
  return base.endsWith('/chat/completions/') ? base.slice(0, -1) : base + 'chat/completions'
}

// The privileged prompt carries an explicit allowlist of model-facing state.
// Fields outside the allowlist never serialise into the request, so a state
// property added later cannot leak quarantine content by accident.
const promptFields = new Set([
  'worker',
  'project',
  'activity',
  'reviewEvidence',
  'characterLimits',
  'ownerCommand',
  'previousActivity',
  'connections',
  'extraReadOnlyFiles',
  'timeZone',
  'now',
  'defaultProject',
  'source',
  'description',
  'projects',
  'hint',
  'file',
  'fileInputId',
  'changedInputId',
  'fields',
  'openTasks',
  'recentDecisions',
  'executionFeedback',
  'editFailure',
  'priorProposals'
])

const counters = ['turnsUsed', 'turnsRemaining', 'inspectionsLeft', 'searchesLeft']
const additions = ['inputSearch', 'takenActions']

// Recreate this input's conversation from the journal. Provider-specific call
// identifiers, commentary and rejected answers are never replayed.
export async function proposerTurn(c, key, system, state, tools, stats, conversation = {}, optional = false) {
  const started = Date.now()
  if ((c.provider ?? 'regular') !== 'regular') throw Error('Expected a regular proposer')
  const {
    history,
    calls,
    markdown,
    input,
    readerValidationError,
    ownerNotice,
    proposalLimit = 1,
    turnBudget = 32
  } = state
  const context = { proposalLimit, turnBudget }
  for (const [field, value] of Object.entries(state)) if (promptFields.has(field)) context[field] = value
  const documents = Object.entries(markdown).map(([name, body]) => '## ' + name + '\n' + body)
  const prompt = [...documents, '## New input', input, JSON.stringify(context)].join('\n\n')
  // Snapshot only allowlisted, host-checked data. The arrays grow in place
  // during a run. Rebuild if earlier data changes or disappears.
  const streams = {
    history,
    calls,
    workspaceResults: state.workspaceResults ?? [],
    steering: state.steering ?? []
  }
  for (const field of additions) streams[field] = state[field] ?? []
  const previous = conversation.lengths
  const resume =
    conversation.system === system &&
    conversation.prompt === prompt &&
    Object.entries(streams).every(
      ([key, rows]) =>
        rows.length >= previous[key] &&
        JSON.stringify(rows.slice(0, previous[key])) === conversation.snapshots[key]
    )
  const messages = resume
    ? [...conversation.messages]
    : [
        { role: 'system', content: system },
        { role: 'user', content: prompt }
      ]
  const start = (key) => (resume ? previous[key] : 0)
  function appendTool(id, { name, args }, result) {
    messages.push(
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }]
      },
      { role: 'tool', tool_call_id: id, content: JSON.stringify(result ?? null) }
    )
  }
  for (let i = start('history'); i < history.length; i++) {
    const batch = history[i]
    if (calls[i]) {
      // Keep the source attached to answers even when approval rebuilds the conversation.
      const inputId = batch[0]?.inputId ?? state.currentInputId
      const answers = batch.map(({ answer }) => answer)
      appendTool('round_' + (i + 1), calls[i], inputId ? { inputId, answers } : answers)
    } else {
      // Interviews started before tool calling still have checked answers.
      messages.push({ role: 'user', content: JSON.stringify({ previousAnswers: batch }) })
    }
  }
  for (let i = start('workspaceResults'); i < streams.workspaceResults.length; i++) {
    const entry = streams.workspaceResults[i]
    appendTool('workspace_' + (i + 1), entry, entry.result)
  }
  const added = {}
  for (const key of additions) {
    const rows = streams[key].slice(start(key))
    if (rows.length) added[key] = rows
  }
  const current = {}
  for (const key of counters) if (state[key] !== undefined) current[key] = state[key]
  if (Object.keys(current).length || Object.keys(added).length || state.approvalPending) {
    current.approvalPending = state.approvalPending ?? []
    const update = JSON.stringify({ added, current })
    if (!resume && messages.length === 2) messages[1].content += '\n\n' + update
    else messages.push({ role: 'user', content: update })
  }
  if (ownerNotice && (!resume || conversation.ownerNotice !== ownerNotice))
    messages.push({ role: 'user', content: ownerNotice })
  for (const text of streams.steering.slice(start('steering'))) messages.push({ role: 'user', content: text })
  const baseline = {
    system,
    prompt,
    ownerNotice,
    messages: [...messages],
    lengths: Object.fromEntries(Object.entries(streams).map(([key, rows]) => [key, rows.length])),
    snapshots: Object.fromEntries(Object.entries(streams).map(([key, rows]) => [key, JSON.stringify(rows)]))
  }
  // A correction only applies to one attempt. Never replay rejected output.
  if (readerValidationError) messages.push({ role: 'user', content: readerValidationError })

  const streaming = typeof stats?.onThinking === 'function'
  const response = await modelRequest(
    c,
    chatEndpoint(c),
    key,
    {
      model: c.model,
      messages,
      ...(tools.length && {
        tools,
        tool_choice: optional ? 'auto' : 'required',
        parallel_tool_calls: !optional
      }),
      stream: streaming,
      ...(streaming && { stream_options: { include_usage: true } })
    },
    streaming && { turnBudget, progress: stats.onThinking }
  )
  const choice = response?.choices?.[0]
  const message = choice?.message
  if (stats) Object.assign(stats, { ms: Date.now() - started, usage: response?.usage })
  const list = message?.tool_calls
  if (choice?.finish_reason === 'length') throw new ToolFeedback(truncated)
  // A reflection may finish silently or with ordinary text. Never persist
  // provider reasoning fields or tagged thinking as the review.
  if (
    optional &&
    response?.choices?.length === 1 &&
    message &&
    !message.refusal &&
    !message.function_call &&
    choice.finish_reason === 'stop' &&
    (list == null || (Array.isArray(list) && !list.length))
  ) {
    const content = typeof message.content === 'string' ? message.content : ''
    return {
      text: content
        .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '')
        .trim()
        .slice(0, 2000)
    }
  }
  if (
    response?.choices?.length !== 1 ||
    !['tool_calls', 'stop', undefined].includes(choice?.finish_reason) ||
    message?.refusal != null ||
    message?.function_call != null ||
    !Array.isArray(list) ||
    !list.length
  )
    throw new ToolFeedback('Return one complete response using the offered tool_calls format.')
  if (list.length > turnBudget) throw new ToolFeedback(tooMany)
  const parsed = list.map((item) => {
    const fn = item?.function
    if (item?.type !== 'function' || !tools.some((t) => t.function.name === fn?.name))
      throw new ToolFeedback(unavailableTool(fn?.name, state))
    if (typeof fn.arguments === 'string' && fn.arguments.length > argumentLimit)
      throw new ToolFeedback(oversized)
    // Preserve the private diagnostic separately from the correction text.
    const malformed = (guidance) =>
      Object.assign(new SyntaxError('Malformed tool arguments', { cause: new ToolFeedback(guidance) }), {
        reviewCalls: [{ name: fn.name, args: fn.arguments }]
      })
    let args
    try {
      if (typeof fn.arguments === 'string') args = JSON.parse(fn.arguments)
    } catch {
      throw malformed(
        'Malformed JSON. Send a complete JSON object with double-quoted keys and no trailing commas.'
      )
    }
    if (!args || typeof args !== 'object' || Array.isArray(args))
      throw new ToolFeedback('Encode each function’s arguments as a JSON object string.')
    // Count member separators outside strings to detect overwritten keys.
    const members = (wire) => wire.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length - 1
    try {
      if (members(fn.arguments) === members(JSON.stringify(args))) return { name: fn.name, args }
    } catch {
      throw new ToolFeedback('Reduce the nesting depth of the JSON arguments.')
    }
    throw malformed('Duplicate JSON keys. Supply each argument exactly once.')
  })
  if (stats && (streaming || state.worker === 'chat.received'))
    stats.reasoning = thinkingText(message) || taggedThinking()(message.content)
  Object.assign(conversation, baseline)
  return parsed.length === 1 ? parsed[0] : parsed
}

// Streams when the server supports it so timing and usage can be reported; falls back to a
// single JSON body. The optional stats object is filled in place for callers that care.
export async function complete(c, key, system, prompt, stats) {
  if (c.provider && !['regular', 'reader'].includes(c.provider)) throw Error('Expected a regular chat model')
  const url = chatEndpoint(c)
  const response = await modelFetch(url, {
    dispatcher: modelDispatcher,
    redirect: 'error',
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
    body: JSON.stringify({
      model: c.model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt }
      ],
      stream: true,
      stream_options: { include_usage: true }
    }),
    signal: AbortSignal.timeout(modelTimeout(c))
  })
  if (!response.ok) throw Error(`HTTP ${response.status}`)
  const t0 = Date.now()
  let content = '',
    reasoning = '',
    finish,
    usage = null,
    ttft = 0,
    sawTool = false
  if ((response.headers.get('content-type') || '').includes('text/event-stream')) {
    let buf = ''
    const decoder = new TextDecoder()
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      let nl
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '[DONE]') continue
        let chunk
        try {
          chunk = JSON.parse(data)
        } catch {
          continue
        }
        if (chunk.usage) usage = chunk.usage
        const choice = chunk.choices?.[0]
        if (choice?.finish_reason) finish = choice.finish_reason
        const delta = choice?.delta ?? choice?.message ?? {}
        if (unsupportedReply(delta)) sawTool = true
        const think = thinkingText(delta)
        if (think) reasoning += think
        if (typeof delta.content === 'string' && delta.content) {
          if (!ttft) ttft = Date.now() - t0
          content += delta.content
        }
      }
    }
  } else {
    const json = await response.json().catch(() => {
      throw Error('Invalid model response')
    })
    usage = json.usage ?? null
    finish = json.choices?.[0]?.finish_reason
    const message = json.choices?.[0]?.message ?? {}
    content = message.content ?? ''
    reasoning = thinkingText(message)
    sawTool = unsupportedReply(message)
  }
  if (stats) {
    stats.ms = Date.now() - t0
    stats.ttftMs = ttft || stats.ms
    if (usage) stats.usage = usage
    if (reasoning) stats.reasoning = reasoning
  }
  return checkedReply(content, finish, sawTool)
}

export async function poll(c, secret, root, cursor, latest = false, backfill = 0, settings = {}) {
  if (c.type === 'mail') return mailbox(c, secret, cursor, latest, undefined, backfill)
  if (c.type === 'watcher') return watch(c, root, cursor)
  // Compare against an empty collection to include every current item on explicit import.
  if (c.type === 'calendar' && backfill) cursor = {}
  if (adapters[c.type]) return adapters[c.type].poll(c, secret, cursor, settings)
  if (['jev', 'reader-jev'].includes(c.provider))
    reviewChoice(
      await jevChoice(c, secret, {
        context: 'Connection test',
        call: { tool: 'projects.create_task', project: '@memory', title: 'Review test' }
      })
    )
  else await complete(c, secret, 'Reply with OK.', 'Connection test')
  return { records: [] }
}

export function validateOutput(c, call) {
  const schemas = {
    'files.edit': 'after,before,tool',
    'files.create': 'body,name,tool',
    'folders.create': 'name,tool',
    ...Object.fromEntries(
      Object.entries(pluginTools).map(([name, t]) => [name, [...Object.keys(t.fields), 'tool'].sort().join()])
    ),
    'email.send': 'body,title,to,tool'
  }
  if (!outputs[c.type].includes(call.tool)) throw Error('Unknown output for this connection')
  if (!available(c, call.tool)) throw Error('Configure the required search key first.')
  if (
    Object.keys(call).length !== schemas[call.tool].split(',').length ||
    !schemas[call.tool].split(',').every((k) => Object.hasOwn(call, k))
  )
    throw Error(
      'Invalid output parameters; ' +
        call.tool +
        ' expects ' +
        schemas[call.tool]
          .split(',')
          .filter((k) => k !== 'tool')
          .join(', ') +
        '.'
    )
  if (adapters[c.type]) {
    for (const [key, spec] of Object.entries(pluginTools[call.tool].fields)) {
      const value = call[key]
      if (
        typeof value !== 'string' ||
        !value.trim() ||
        value.length > spec.maxLength ||
        /[\x00-\x1f]/.test(value)
      )
        throw Error('Supply a single-line ' + key + ' of 1 to ' + spec.maxLength + ' characters.')
    }
    return adapters[c.type].validateCall(c, call)
  }
  const oneLine = (v) => typeof v === 'string' && /^[^\x00-\x1f]{1,200}$/.test(v)
  const text = (v) => typeof v === 'string' && v.length <= 65536
  if (c.type === 'watcher') {
    if (call.tool === 'files.edit') {
      if (
        !text(call.before) ||
        !call.before ||
        !text(call.after) ||
        call.before === call.after ||
        call.after.includes('\0')
      )
        throw Error(
          'Supply a unique nonempty before excerpt and different after text, each up to 65536 characters.'
        )
      return
    }
    if (!oneLine(call.name) || /[\/:\\]/.test(call.name) || call.name.startsWith('.'))
      throw Error(
        'Choose a new plain name. Use 1 to 200 characters without a leading dot, slashes, colon or control characters.'
      )
    if (call.tool === 'files.create' && !/\.(txt|md|csv)$/i.test(call.name))
      throw Error('Use a file name ending in .txt, .md or .csv.')
  } else {
    if (!oneLine(call.title)) throw Error('Supply a single-line title of 1 to 200 characters.')
    if (!c.smtp) throw Error('Sending is unavailable until the owner configures SMTP.')
    if (!email(call.to)) throw Error('Supply one address in to without a display name.')
  }
  if (['files.create', 'email.send'].includes(call.tool) && !text(call.body))
    throw Error('Supply body as a string of at most 65536 characters.')
}
export async function deliver(c, secret, root, call, uid) {
  validateOutput(c, call)
  if (call.tool === 'files.edit') throw Error('An approved watched input is required.')
  if (c.type === 'watcher') return writeWatched(c, root, call)
  if (adapters[c.type]) return adapters[c.type].call(c, secret, call, uid)
  return sendMail(c, secret, call, uid)
}

// Only reviewed host code can implement a bundled declaration.
const adapters = {
  browser: browserAdapter(),
  calendar: calendarAdapter
}
for (const type of Object.keys(plugins))
  if (!Object.hasOwn(adapters, type)) throw Error('Missing plugin adapter: ' + type)
