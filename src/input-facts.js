// Host-validated facts about a captured input, composed into one sentence that
// rides at the end of the model-facing input line. Ordinary host code parses
// and checks every value, so the review sees checked structure instead of
// re-deriving it from raw text. Only deliberately exposed metadata travels.

const pad = (n) => String(n).padStart(2, '0')
const floating = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/
const dateOnly = /^(\d{4})(\d{2})(\d{2})$/

function validDate(year, month, day) {
  if (year < 1000 || month < 1 || month > 12 || day < 1) return false
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate()
}

export function wallIn(zone, ms) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  }).formatToParts(new Date(ms))
  const at = (type) => Number(parts.find((p) => p.type === type).value)
  return `${String(at('year')).padStart(4, '0')}-${pad(at('month'))}-${pad(at('day'))}T${pad(at('hour'))}:${pad(at('minute'))}:${pad(at('second'))}`
}

function offsetIn(zone, ms) {
  return Date.parse(wallIn(zone, ms) + 'Z') - ms
}

// Resolve a TZID-qualified wall clock to a UTC instant. Returns undefined for
// an unknown zone or a wall clock that does not exist or fails to round-trip.
export function zonedStamp(year, month, day, hour, minute, second, zone) {
  if (!/^[A-Za-z][A-Za-z0-9_+./-]{0,63}$/.test(zone)) return undefined
  try {
    const wall = Date.UTC(year, month - 1, day, hour, minute, second)
    if (Number.isNaN(wall)) return undefined
    let instant = wall
    for (let i = 0; i < 2; i++) instant = wall - offsetIn(zone, instant)
    if (wallIn(zone, instant) !== `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}`)
      return undefined
    return new Date(instant).toISOString().replace('.000Z', 'Z')
  } catch {
    return undefined
  }
}

// One RFC 5545 timestamp to a checked ISO string: UTC keeps its Z, floating
// local time stays zone-less and all-day values stay plain dates.
function eventStamp(params, value) {
  const dt = floating.exec(value)
  if (dt) {
    const [, y, m, d, h, mi, s] = dt.map(Number)
    if (!validDate(y, m, d) || h > 23 || mi > 59 || s > 59) return undefined
    if (value.endsWith('Z'))
      return `${y}-${pad(m)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(s)}Z`
    const zone = /(?:^|;)TZID=([^;]+)/i.exec(params)?.[1]
    if (!zone) return `${y}-${pad(m)}-${pad(d)}T${pad(h)}:${pad(mi)}:${pad(s)}`
    return zonedStamp(y, m, d, h, mi, s, zone)
  }
  const day = dateOnly.exec(value)
  if (day) {
    const [, y, m, d] = day.map(Number)
    return validDate(y, m, d) ? `${y}-${pad(m)}-${pad(d)}` : undefined
  }
  return undefined
}

// iCal feed entries are one unfolded VEVENT body; CalDAV items may carry a
// whole VCALENDAR. Scan the first VEVENT block when one is present.
export function calendarFacts(body) {
  const facts = {}
  if (typeof body !== 'string') return facts
  const lines = body.split(/\r\n|\r|\n/)
  let from = 0
  let to = lines.length
  for (let i = 0; i < lines.length; i++) {
    const upper = lines[i].toUpperCase()
    if (upper === 'BEGIN:VEVENT') from = i + 1
    else if (upper === 'END:VEVENT') {
      to = i
      break
    }
  }
  for (let i = from; i < to; i++) {
    const line = lines[i]
    // Folded continuations never start a property.
    if (/^[ \t]/.test(line)) continue
    const cut = line.indexOf(':')
    if (cut < 0) continue
    const name = line.slice(0, cut).split(';')[0].toUpperCase()
    if (name !== 'DTSTART' && name !== 'DTEND') continue
    const stamp = eventStamp(line.slice(0, cut).slice(name.length), line.slice(cut + 1).trim())
    if (!stamp || facts[name === 'DTSTART' ? 'start' : 'end']) continue
    facts[name === 'DTSTART' ? 'start' : 'end'] = stamp
  }
  return facts
}

// A validated start lies inside the pull window when it falls after now and,
// when a horizon is given, no further ahead than that: stamped times are
// instants (floating stamps read as the owner's local wall clock), while a
// date-only stamp covers the whole day and qualifies from today onward.
export function isUpcoming(start, now = Date.now(), ahead = Infinity) {
  const limit = now + ahead
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(start)
  if (day) {
    const local = (at) => {
      const d = new Date(at)
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    }
    return start >= local(now) && start <= local(limit)
  }
  const stamp = Date.parse(start)
  return stamp > now && stamp <= limit
}

// Captured diff and text, counted by the host: edited lines plus file length.
export function fileFacts(raw) {
  const facts = {}
  if (!raw || typeof raw !== 'object') return facts
  const diff = typeof raw.diff === 'string' ? raw.diff : undefined
  if (diff && diff !== 'No text changes')
    facts.edited = diff
      .split('\n')
      .filter((line) => /^[+-]/.test(line) && !/^(?:\+\+\+|---)/.test(line)).length
  if (typeof raw.content === 'string')
    facts.length = raw.content ? raw.content.replace(/\n$/, '').split('\n').length : 0
  return facts
}

const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's')

// The custom sentence each input tool attaches to the end of the input line,
// or undefined when no checked value survived validation.
export function inputNote(topic, raw) {
  if (topic === 'calendar.changed') {
    const { start, end } = calendarFacts(raw?.body)
    if (start && end)
      return `The event starts at ${JSON.stringify(start)} and ends at ${JSON.stringify(end)}.`
    if (start) return `The event starts at ${JSON.stringify(start)}.`
    if (end) return `The event ends at ${JSON.stringify(end)}.`
    return undefined
  }
  if (topic === 'file.changed') {
    const { edited, length } = fileFacts(raw)
    const was = raw.change === 'removed'
    if (edited !== undefined)
      return length !== undefined
        ? `The change edits ${plural(edited, 'line')} and the ${was ? 'removed file was' : 'file is'} ${plural(length, 'line')} long.`
        : `The change edits ${plural(edited, 'line')}.`
    return length !== undefined
      ? `The ${was ? 'removed file was' : 'file is'} ${plural(length, 'line')} long.`
      : undefined
  }
  return undefined
}