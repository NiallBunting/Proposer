import { plugins, pluginTools, available } from './plugins.js'
import { browserAdapter } from './browser.js'
import { argumentLimit } from './prompts.js'
import { ToolFeedback, unavailableTool } from './tool-feedback.js'
import { Agent, fetch as modelFetch } from 'undici'
import { defaultModelTimeoutMinutes } from './settings.js'
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import { createTransport } from 'nodemailer'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { join, dirname, isAbsolute, basename, sep } from 'node:path'
import { realpathSync, lstatSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs'
import { revision } from './file-input.js'
import { calendarFacts, isUpcoming } from './input-facts.js'
import { digest } from './policy.js'

import { outputs } from './tool-names.js'
export { outputs }
export const fields = {
  mail: ['host', 'port', 'user', 'mailbox', 'smtp', 'smtpPort', 'from'],
  watcher: ['path'],
  ...Object.fromEntries(Object.entries(plugins).map(([type, p]) => [type, Object.keys(p.fields)])),
  model: ['url', 'model', 'workspace', 'provider']
}
const isFeed = (c) => c.type === 'calendar' && c.kind === 'ical'
const email = (value) => typeof value === 'string' && /^[a-z0-9._+-]+@[a-z0-9.-]+$/i.test(value)
const host = (value) => typeof value === 'string' && /^[a-zA-Z0-9.-]+$/.test(value)
// CalDAV collections are addressed with a trailing slash; iCal feed links are fetched as written.
export function endpoint(value, { collection = true } = {}) {
  const u = new URL(value)
  if (
    u.username ||
    u.password ||
    u.hash ||
    u.search ||
    !(
      u.protocol === 'https:' ||
      (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
    )
  )
    throw Error('Use HTTPS or a loopback server, with no credentials or query in the URL')
  return collection ? u.href.replace(/\/+$/, '') + '/' : u.href
}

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

async function* boundedChunks(response) {
  if (!response.ok) throw Error('HTTP ' + response.status)
  let bytes = 0
  for await (const chunk of response.body || []) {
    bytes += chunk.length
    if (bytes > 8 * 1024 * 1024) throw Error('Response too large')
    yield chunk
  }
}

async function responseText(response) {
  return Buffer.concat(await Array.fromAsync(boundedChunks(response))).toString('utf8')
}

async function http(url, options, timeout = 25000) {
  return responseText(
    await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(timeout) })
  )
}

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

export async function jevChoice(c, key, state) {
  return jevQuestion(c, key, state, 'decision', {
    type: 'choice',
    instructions: 'Evaluate the fixed review task against the source context.',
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
  'titles',
  'fields',
  'openTasks',
  'recentDecisions',
  'executionFeedback',
  'editFailure',
  'priorProposals'
])

const counters = ['roundsLeft', 'turnsUsed', 'turnsRemaining', 'inspectionsLeft', 'searchesLeft']
const additions = ['inputSearch', 'takenActions']

// Recreate this input's conversation from the journal. Provider-specific call
// identifiers, commentary and rejected answers are never replayed.
export async function proposerTurn(c, key, system, state, tools, stats, conversation = {}) {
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
    if (calls[i])
      appendTool(
        'round_' + (i + 1),
        calls[i],
        batch.map(({ answer }) => answer)
      )
    else {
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
      tools,
      tool_choice: 'required',
      // Independent calls may be batched regardless of the proposal limit.
      parallel_tool_calls: true,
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

export async function mailbox(c, password, cursor, latest = false, Client = ImapFlow, backfill = 0) {
  const client = new Client({
    host: c.host,
    port: c.port,
    secure: true,
    auth: { user: c.user, pass: password },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 15000,
    greetingTimeout: 10000,
    socketTimeout: 30000
  })
  client.on('error', () => {})
  try {
    await client.connect()
    const box = await client.mailboxOpen(c.mailbox, { readOnly: true })
    const validity = String(box.uidValidity)
    if (!box.uidNext || !box.uidValidity) throw Error('Missing IMAP cursor')
    const last = box.uidNext - 1
    const records = []
    let at = cursor?.validity === validity ? cursor.last : last
    let uids
    if (backfill) {
      // Historical import: the newest N messages. Re-imports deduplicate on event origin.
      uids = box.exists
        ? (await client.search({ uid: Math.max(1, last - backfill + 1) + ':*' }, { uid: true }))
            .filter((uid) => uid <= last)
            .sort((a, b) => a - b)
        : []
    } else if ((latest && box.exists) || at < last) {
      uids = latest
        ? [(await client.fetchOne(String(box.exists), { uid: true })).uid]
        : (await client.search({ uid: at + 1 + ':*' }, { uid: true }))
            .filter((uid) => uid > at && uid <= last)
            .sort((a, b) => a - b)
            .slice(0, 20)
    }
    for (const uid of uids ?? []) {
      const item = await client.fetchOne(
        String(uid),
        { uid: true, source: { maxLength: 524288 } },
        { uid: true }
      )
      if (!item?.source) throw Error('Message unavailable')
      const parsed = await simpleParser(item.source, {
        skipImageLinks: true,
        skipTextToHtml: true,
        maxHtmlLengthToParse: 524288
      })
      const from = parsed.from?.value[0]?.address || ''
      records.push({
        key: validity + '/' + uid,
        from,
        // Display fields for the owner's view. The text stays in quarantine, never in events.
        to: (parsed.to?.value || [])
          .map((v) => v?.address || '')
          .filter(Boolean)
          .join(', '),
        subject: parsed.subject || '',
        date: parsed.date instanceof Date ? parsed.date.toISOString() : parsed.date || '',
        body: [parsed.subject, parsed.text].filter(Boolean).join('\n').slice(0, 65536),
        change: 'received'
      })
      at = uid
    }
    const highWater = { validity, last: Math.max(at, last) }
    return { cursor: latest ? cursor : backfill ? highWater : { validity, last: at }, records }
  } finally {
    client.close()
  }
}

export function watchPath(c, root) {
  const stat = lstatSync(c.path)
  if (!stat.isFile() && !stat.isDirectory()) throw Error('Select an existing regular file or directory')
  const path = realpathSync(c.path),
    home = realpathSync(root)
  if (path === home || path.startsWith(home + sep) || home.startsWith(path + sep))
    throw Error('Watch outside Proposer storage')
  return { path, folder: stat.isDirectory() }
}

// Holds one IMAP connection open with IDLE and reports pushes. The caller debounce-syncs;
// polling stays the correctness baseline. Reconnects with backoff while not aborted.
export async function mailboxIdle(c, password, onUpdate, signal, Client = ImapFlow) {
  let backoff = 1000
  while (!signal.aborted) {
    const client = new Client({
      host: c.host,
      port: c.port,
      secure: true,
      auth: { user: c.user, pass: password },
      logger: false,
      disableAutoIdle: true,
      connectionTimeout: 15000,
      greetingTimeout: 10000,
      socketTimeout: 0
    })
    client.on('error', () => {})
    const push = () => onUpdate()
    const abort = () => client.logout().catch(() => {})
    client.on('exists', push)
    signal.addEventListener('abort', abort, { once: true })
    try {
      await client.connect()
      await client.mailboxOpen(c.mailbox, { readOnly: true })
      backoff = 1000
      while (!signal.aborted && client.usable) await client.idle({ whenFree: true })
    } catch {
      if (signal.aborted) break
    } finally {
      signal.removeEventListener('abort', abort)
      client.off('exists', push)
      await client.logout().catch(() => {})
    }
    if (signal.aborted) break
    await new Promise((r) => setTimeout(r, backoff))
    backoff = Math.min(backoff * 2, 60000)
  }
}

// Items whose validated start lies ahead. Live pulls each one in once per
// connection under a stable origin; change tracking stays separate.
function upcomingRecords(entries) {
  const upcoming = []
  for (const [name, , body] of entries) {
    const { start } = calendarFacts(body)
    if (start && isUpcoming(start)) upcoming.push({ key: digest(name), change: 'added', body })
  }
  return upcoming
}
function delta(entries, cursor) {
  const records = []
  const next = Object.create(null)
  for (const [name, revision, body] of entries) {
    const key = digest(name)
    next[key] = revision
    if (cursor && cursor[key] !== revision)
      records.push({ key, change: Object.hasOwn(cursor, key) ? 'changed' : 'added', body })
  }
  if (cursor)
    for (const key of Object.keys(cursor))
      if (!Object.hasOwn(next, key)) records.push({ key, change: 'removed', body: 'Removed item' })
  return { cursor: next, records }
}
// Nested files are included up to four levels deep; identities hash the relative path.
export function watch(c, root, cursor) {
  const next = Object.create(null)
  const updates = []
  const records = []
  const add = (path, rel, stat) => {
    if (++count > 5000) throw Error('Watch a smaller folder')
    const key = digest(rel)
    const rev = revision(stat)
    next[key] = { rev }
    if (cursor?.[key]?.rev === rev) return
    // Read one file at a time when committing the poll. A large baseline
    // should never require keeping every document in memory at once.
    const update = { key, path, rel, stat }
    updates.push(update)
    if (cursor && cursor[key] !== rev) {
      update.change = Object.hasOwn(cursor, key) ? 'changed' : 'added'
      records.push(update)
    }
  }
  let count = 0
  const visit = (dir, prefix, depth) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const stat = lstatSync(path, { throwIfNoEntry: false, bigint: true })
      if (!stat || stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) continue
      const rel = prefix + name
      if (stat.isDirectory()) {
        if (depth < 4 && !name.startsWith('.') && realpathSync(path) === path)
          visit(path, rel + '/', depth + 1)
      } else add(path, rel, stat)
    }
  }
  if (!(
    cursor &&
    Object.hasOwn(cursor, digest(basename(c.path))) &&
    !lstatSync(c.path, { throwIfNoEntry: false })
  )) {
    const { path, folder } = watchPath(c, root)
    if (folder) visit(path, '', 0)
    else add(path, basename(path), lstatSync(path, { bigint: true }))
  }
  for (const key of Object.keys(cursor ?? {}))
    if (!Object.hasOwn(next, key)) {
      // Legacy revisions included folders and have no file snapshots.
      if (typeof cursor[key] === 'string') continue
      const update = { key, change: 'removed' }
      updates.push(update)
      records.push(update)
    }
  return { cursor: next, records, updates }
}

const davAuth = (c, password) =>
  c.user ? { Authorization: 'Basic ' + Buffer.from(c.user + ':' + password).toString('base64') } : {}
const asArray = (v) => (v == null ? [] : Array.isArray(v) ? v : [v])
// iCal feed links are plain GET documents: no account, no writes and events keyed by UID.
export async function calendarFeed(c, cursor) {
  const text = await http(endpoint(c.url, { collection: false }), { method: 'GET' })
  if (!/^\s*BEGIN:VCALENDAR/i.test(text)) throw Error('Expected an iCal feed')
  // Unfold RFC 5545 continuations, then split the document into VEVENT blocks.
  const lines = []
  for (const line of text.split(/\r\n|\n|\r/)) {
    if (/^[ \t]/.test(line) && lines.length) lines[lines.length - 1] += line.slice(1)
    else lines.push(line)
  }
  const entries = []
  let block = null
  for (const line of lines) {
    const upper = line.toUpperCase()
    if (upper === 'BEGIN:VEVENT') block = []
    else if (upper === 'END:VEVENT') {
      if (!block) throw Error('Unbalanced VEVENT in iCal feed')
      const body = block.join('\r\n')
      const uid = block
        .find((l) => /^UID[^:]*:/i.test(l))
        ?.match(/^UID[^:]*:(.*)$/i)[1]
        .trim()
      entries.push([uid || digest(body), digest(body), body.slice(0, 65536)])
      block = null
    } else if (block) block.push(line)
  }
  if (block) throw Error('Unbalanced VEVENT in iCal feed')
  return { ...delta(entries, cursor), upcoming: upcomingRecords(entries) }
}
export async function calendar(c, password, cursor) {
  if (isFeed(c)) return calendarFeed(c, cursor)
  const xml = await http(endpoint(c.url), {
    method: 'REPORT',
    headers: { ...davAuth(c, password), 'Content-Type': 'application/xml; charset=utf-8', Depth: '1' },
    body: '<?xml version="1.0"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"/></c:comp-filter></c:filter></c:calendar-query>'
  })
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true)
    throw Error('Invalid calendar XML')
  const result = new XMLParser({ removeNSPrefix: true, parseTagValue: false }).parse(xml)
  if (!Object.hasOwn(result, 'multistatus')) throw Error('Expected a CalDAV collection')
  const entries = asArray(result.multistatus.response).map((item) => {
    const prop = asArray(item.propstat).find((p) => p.status?.includes(' 200 '))?.prop
    if (typeof item.href !== 'string' || typeof prop?.['calendar-data'] !== 'string')
      throw Error('Cannot read calendar item')
    const body = prop['calendar-data']
    return [item.href, prop.getetag || digest(body), body.slice(0, 65536)]
  })
  return { ...delta(entries, cursor), upcoming: upcomingRecords(entries) }
}

export async function poll(c, secret, root, cursor, latest = false, backfill = 0, settings = {}) {
  if (c.type === 'mail') return mailbox(c, secret, cursor, latest, ImapFlow, backfill)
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
function fold(line) {
  let result = '',
    bytes = 0
  for (const ch of line) {
    const size = Buffer.byteLength(ch)
    if (bytes + size > 75) {
      result += '\r\n '
      bytes = 1
    }
    result += ch
    bytes += size
  }
  return result
}
export async function deliver(c, secret, root, call, uid) {
  validateOutput(c, call)
  if (call.tool === 'files.edit') throw Error('An approved watched input is required.')
  if (c.type === 'watcher') {
    const { path, folder } = watchPath(c, root)
    if (!folder) throw Error('Outputs require a folder connection')
    const target = join(path, call.name)
    if (dirname(target) !== path) throw Error('Outside watched folder')
    if (call.tool === 'folders.create') mkdirSync(target, { mode: 0o700 })
    else {
      writeFileSync(target, call.body, { flag: 'wx', mode: 0o600, flush: true })
      return { target, content: call.body }
    }
  } else if (adapters[c.type]) {
    return adapters[c.type].call(c, secret, call, uid)
  } else {
    const transport = createTransport({
      host: c.smtp,
      port: c.smtpPort,
      secure: c.smtpPort !== 587,
      requireTLS: true,
      auth: { user: c.user, pass: secret },
      disableFileAccess: true,
      disableUrlAccess: true,
      connectionTimeout: 15000,
      socketTimeout: 25000
    })
    await transport.sendMail({
      from: c.from,
      to: call.to,
      subject: call.title,
      text: call.body,
      messageId: '<' + uid + '@proposer.local>'
    })
  }
}

// Only reviewed host code can implement a bundled declaration.
const adapters = {
  browser: browserAdapter(),
  calendar: {
    poll: calendar,
    validate(c) {
      const kind = c.kind || 'caldav'
      if (!['caldav', 'ical'].includes(kind)) throw Error('Unknown calendar type')
      if (kind === 'ical' && c.user) throw Error('iCal feed links do not use a username or password')
      endpoint(c.url, { collection: kind !== 'ical' })
    },
    validateCall(c, call) {
      if (isFeed(c)) throw Error('iCal feed connections are read-only')
      if (
        ![call.start, call.end].every(
          (v) => typeof v === 'string' && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v
        )
      )
        throw Error(
          'Supply start and end as UTC timestamps with milliseconds, for example 2026-01-01T09:30:00.000Z.'
        )
      if (call.start >= call.end) throw Error('Choose an end after the start.')
    },
    async call(c, secret, call, uid) {
      if (isFeed(c)) throw Error('iCal feed connections are read-only')
      const stamp = (v) =>
        new Date(v)
          .toISOString()
          .replace(/[-:]/g, '')
          .replace('.000Z', 'Z')
          .replace(/\.\d+Z$/, 'Z')
      const body = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Proposer//Desktop//EN',
        'BEGIN:VEVENT',
        'UID:' + uid + '@proposer.local',
        'DTSTAMP:' + stamp(Date.now()),
        'DTSTART:' + stamp(call.start),
        'DTEND:' + stamp(call.end),
        'SUMMARY:' + call.title.replace(/[\\,;]/g, '\\$&'),
        'END:VEVENT',
        'END:VCALENDAR',
        ''
      ]
        .map(fold)
        .join('\r\n')
      await http(endpoint(c.url) + uid + '.ics', {
        method: 'PUT',
        headers: {
          ...davAuth(c, secret),
          'Content-Type': 'text/calendar; charset=utf-8',
          'If-None-Match': '*'
        },
        body
      })
    }
  }
}
for (const type of Object.keys(plugins))
  if (!Object.hasOwn(adapters, type)) throw Error('Missing plugin adapter: ' + type)
