import { Worker } from 'node:worker_threads'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { calendarFacts, isUpcoming } from '../input-facts.js'
import { digest } from '../policy.js'
import { endpoint, http } from './http.js'

const isFeed = (c) => c.type === 'calendar' && c.kind === 'ical'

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
const davAuth = (c, password) =>
  c.user ? { Authorization: 'Basic ' + Buffer.from(c.user + ':' + password).toString('base64') } : {}
const asArray = (v) => (v == null ? [] : Array.isArray(v) ? v : [v])
// iCal feed links are plain GET documents: no account, no writes and events keyed by UID.
async function readFeed(c) {
  const text = await http(endpoint(c.url, { collection: false }), { method: 'GET' })
  if (!/^\s*BEGIN:VCALENDAR/i.test(text)) throw Error('Expected an iCal feed')
  return text
}
export async function calendarFeed(c, cursor) {
  const text = await readFeed(c)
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
async function readDAV(c, password) {
  const xml = await http(endpoint(c.url), {
    method: 'REPORT',
    headers: { ...davAuth(c, password), 'Content-Type': 'application/xml; charset=utf-8', Depth: '1' },
    body: '<?xml version="1.0"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"/></c:comp-filter></c:filter></c:calendar-query>'
  })
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true)
    throw Error('Invalid calendar XML')
  const result = new XMLParser({ removeNSPrefix: true, parseTagValue: false }).parse(xml)
  if (!Object.hasOwn(result, 'multistatus')) throw Error('Expected a CalDAV collection')
  return asArray(result.multistatus.response).map((item) => {
    const prop = asArray(item.propstat).find((p) => p.status?.includes(' 200 '))?.prop
    if (typeof item.href !== 'string' || typeof prop?.['calendar-data'] !== 'string')
      throw Error('Cannot read calendar item')
    const body = prop['calendar-data']
    return [item.href, prop.getetag || digest(body), body]
  })
}
export async function calendar(c, password, cursor) {
  if (isFeed(c)) return calendarFeed(c, cursor)
  const entries = (await readDAV(c, password)).map(([name, tag, body]) => [name, tag, body.slice(0, 65536)])
  return { ...delta(entries, cursor), upcoming: upcomingRecords(entries) }
}

// Untrusted recurrence rules can take unbounded CPU even for a short window.
async function query(c, secret, call) {
  const calendars = isFeed(c) ? [await readFeed(c)] : (await readDAV(c, secret)).map((entry) => entry[2])
  const worker = new Worker(new URL('./agenda.js', import.meta.url), {
    workerData: { calendars, call },
    resourceLimits: { maxOldGenerationSizeMb: 96 }
  })
  const timer = setTimeout(() => worker.terminate(), 5000)
  try {
    return await new Promise((resolve, reject) => {
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', () => reject(Error('Calendar query failed')))
    })
  } finally {
    clearTimeout(timer)
    await worker.terminate()
  }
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

export const calendarAdapter = {
  poll: calendar,
  validate(c) {
    const kind = c.kind || 'caldav'
    if (!['caldav', 'ical'].includes(kind)) throw Error('Unknown calendar type')
    if (kind === 'ical' && c.user) throw Error('iCal feed links do not use a username or password')
    endpoint(c.url, { collection: kind !== 'ical' })
  },
  validateCall(c, call) {
    if (call.tool === 'calendar.query') {
      const { start, end, timeZone } = call
      if (
        ![start, end].every(
          (d) =>
            /^\d{4}-\d{2}-\d{2}$/.test(d) &&
            Number.isFinite(Date.parse(d)) &&
            new Date(d).toISOString().startsWith(d)
        ) ||
        end <= start ||
        Date.parse(end) - Date.parse(start) > 31 * 86400000
      )
        throw Error('Choose 1–31 days using YYYY-MM-DD and an exclusive end date.')
      try {
        new Intl.DateTimeFormat('en', { timeZone })
      } catch {
        throw Error('Choose an IANA time zone such as Europe/London.')
      }
      return
    }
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
    if (call.tool === 'calendar.query') return query(c, secret, call)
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
