import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import { createTransport } from 'nodemailer'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { join, dirname, isAbsolute, basename, sep } from 'node:path'
import { realpathSync, lstatSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs'
import { digest } from './policy.js'

export const outputs = {
  mail: ['email.send'],
  watcher: ['files.create', 'folders.create'],
  calendar: ['calendar.create'],
  model: []
}
export const fields = {
  mail: ['host', 'port', 'user', 'mailbox', 'smtp', 'smtpPort', 'from'],
  watcher: ['path'],
  calendar: ['url', 'user'],
  model: ['url', 'model', 'workspace', 'provider']
}
const email = (value) => typeof value === 'string' && /^[a-z0-9._+-]+@[a-z0-9.-]+$/i.test(value)
const host = (value) => typeof value === 'string' && /^[a-zA-Z0-9.-]+$/.test(value)
export function endpoint(value) {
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
  return u.href.replace(/\/+$/, '') + '/'
}

export function validateConnection(c, projects) {
  if (!Object.hasOwn(fields, c.type) || !c.name?.trim() || c.name.length > 80 || c.description.length > 500)
    throw Error('Check the name and description')
  if (c.project && !projects.includes(c.project)) throw Error('Unknown target project')
  if (!Number.isInteger(c.interval) || c.interval < 5 || c.interval > 86400)
    throw Error('Use 5–86400 seconds')
  for (const tool of outputs[c.type])
    if (!['ask', 'allow', 'off'].includes(c[tool])) throw Error('Invalid permission')
  if (c.type === 'mail') {
    if (!host(c.host) || !c.user || !c.mailbox || (c.smtp && (!host(c.smtp) || !email(c.from))))
      throw Error('Check IMAP and SMTP settings')
    for (const port of [c.port, c.smtpPort])
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid port')
  } else if (c.type === 'watcher') {
    if (!isAbsolute(c.path)) throw Error('Choose an absolute file or folder path')
  } else {
    endpoint(c.url)
    if (c.type === 'model') {
      if (!c.model) throw Error('Enter a model ID')
      if (!['regular', 'jev'].includes(c.provider ?? 'regular')) throw Error('Unknown model provider')
      if (c.provider === 'jev' && c.workspace) throw Error('Jev supports Proposer review only')
    }
  }
  return c
}

async function http(url, options, timeout = 25000) {
  const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(timeout) })
  if (!response.ok) throw Error('HTTP ' + response.status)
  let bytes = 0
  const chunks = []
  for await (const chunk of response.body || []) {
    bytes += chunk.length
    if (bytes > 8 * 1024 * 1024) throw Error('Response too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function modelRequest(url, key, body) {
  const raw = await http(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
      body: JSON.stringify(body)
    },
    120000
  )
  try {
    return JSON.parse(raw)
  } catch {
    throw Error('Invalid model response')
  }
}

export async function jevChoice(c, key, state) {
  const base = endpoint(c.url).replace(/\/v1\/$/, '/')
  const response = await modelRequest(base + 'v1/systemone', key, {
    model: c.model,
    state,
    questions: {
      decision: {
        type: 'choice',
        instructions: 'Evaluate the fixed review task against the source context.',
        criteria: { review: 'Keep the proposed task for policy review', skip: 'Discard the proposed task' }
      }
    }
  })
  return response?.answers?.decision?.choice
}

export function reviewChoice(value) {
  if (value !== 'review' && value !== 'skip') throw Error('Invalid model choice')
  return value
}

export async function complete(c, key, system, prompt) {
  if (c.provider && c.provider !== 'regular') throw Error('Expected a regular chat model')
  const base = endpoint(c.url)
  const url = base.endsWith('/chat/completions/') ? base.slice(0, -1) : base + 'chat/completions'
  const { choices } =
    (await modelRequest(url, key, {
      model: c.model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: prompt }
      ]
    })) ?? {}
  if (
    !Array.isArray(choices) ||
    choices.length !== 1 ||
    ![undefined, 'stop'].includes(choices[0]?.finish_reason)
  )
    throw Error('Expected one complete model response')
  const message = choices[0]?.message
  if (
    typeof message?.content !== 'string' ||
    (message.tool_calls != null && (!Array.isArray(message.tool_calls) || message.tool_calls.length)) ||
    !message.content.trim()
  )
    throw Error('Invalid model reply')
  if (message.content.length > 16000 || message.function_call || message.refusal)
    throw Error('Invalid model response')
  return message.content
}

export async function mailbox(c, password, cursor, latest = false, Client = ImapFlow) {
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
    if ((latest && box.exists) || at < last) {
      const uids = latest
        ? [(await client.fetchOne(String(box.exists), { uid: true })).uid]
        : (await client.search({ uid: at + 1 + ':*' }, { uid: true }))
            .filter((uid) => uid > at && uid <= last)
            .sort((a, b) => a - b)
            .slice(0, 20)
      for (const uid of uids) {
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
    }
    return { cursor: latest ? cursor : { validity, last: at }, records }
  } finally {
    client.close()
  }
}

function watchPath(c, root) {
  const stat = lstatSync(c.path)
  if (!stat.isFile() && !stat.isDirectory()) throw Error('Select an existing regular file or directory')
  const path = realpathSync(c.path),
    home = realpathSync(root)
  if (path === home || path.startsWith(home + sep) || home.startsWith(path + sep))
    throw Error('Watch outside Proposer storage')
  return { path, folder: stat.isDirectory() }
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
export function watch(c, root, cursor) {
  if (
    cursor &&
    Object.hasOwn(cursor, digest(basename(c.path))) &&
    !lstatSync(c.path, { throwIfNoEntry: false })
  )
    return delta([], cursor)
  const { path, folder } = watchPath(c, root)
  const names = folder ? readdirSync(path) : [basename(path)]
  if (names.length > 5000) throw Error('Watch a smaller folder')
  const entries = []
  for (const name of names) {
    const s = lstatSync(folder ? join(path, name) : path, { throwIfNoEntry: false, bigint: true })
    if (!s || s.isSymbolicLink() || (!s.isDirectory() && !s.isFile())) continue
    entries.push([name, [s.ino, s.mtimeNs, s.size].join('/'), name])
  }
  return delta(entries, cursor)
}

const davAuth = (c, password) =>
  c.user ? { Authorization: 'Basic ' + Buffer.from(c.user + ':' + password).toString('base64') } : {}
const asArray = (v) => (v == null ? [] : Array.isArray(v) ? v : [v])
export async function calendar(c, password, cursor) {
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
  return delta(entries, cursor)
}

export async function poll(c, secret, root, cursor, latest = false) {
  if (c.type === 'mail') return mailbox(c, secret, cursor, latest)
  if (c.type === 'watcher') return watch(c, root, cursor)
  if (c.type === 'calendar') return calendar(c, secret, cursor)
  if (c.provider === 'jev')
    reviewChoice(
      await jevChoice(c, secret, {
        context: 'Connection test',
        call: { tool: 'projects.create_task', project: 'inbox', title: 'Review test' }
      })
    )
  else await complete(c, secret, 'Reply with OK.', 'Connection test')
  return { records: [] }
}

export function validateOutput(c, call) {
  const schemas = {
    'files.create': 'body,name,tool',
    'folders.create': 'name,tool',
    'calendar.create': 'end,start,title,tool',
    'email.send': 'body,title,to,tool'
  }
  if (!outputs[c.type].includes(call.tool) || Object.keys(call).sort().join() !== schemas[call.tool])
    throw Error('Unknown output or parameters')
  const oneLine = (v) => typeof v === 'string' && /^[^\x00-\x1f]{1,200}$/.test(v)
  const text = (v) => typeof v === 'string' && v.length <= 65536
  if (c.type === 'watcher') {
    if (
      !oneLine(call.name) ||
      /[\/:\\]/.test(call.name) ||
      call.name.startsWith('.') ||
      (call.tool === 'files.create' && (!/\.(txt|md|csv)$/i.test(call.name) || !text(call.body)))
    )
      throw Error('Choose a new plain name. Files must end in .txt, .md or .csv')
  } else if (c.type === 'calendar') {
    if (
      !oneLine(call.title) ||
      ![call.start, call.end].every(
        (v) => typeof v === 'string' && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v
      ) ||
      call.start >= call.end
    )
      throw Error('Choose a title and an end after the start')
  } else if (!c.smtp || !email(call.to) || !oneLine(call.title) || !text(call.body))
    throw Error('Configure SMTP and enter one address, subject and body')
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
  if (c.type === 'watcher') {
    const { path, folder } = watchPath(c, root)
    if (!folder) throw Error('Outputs require a folder connection')
    const target = join(path, call.name)
    if (dirname(target) !== path) throw Error('Outside watched folder')
    if (call.tool === 'folders.create') mkdirSync(target, { mode: 0o700 })
    else writeFileSync(target, call.body, { flag: 'wx', mode: 0o600, flush: true })
  } else if (c.type === 'calendar') {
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
