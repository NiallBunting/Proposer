import { parentPort, workerData } from 'node:worker_threads'
import ICAL from 'ical.js'
import { wallIn, zonedStamp } from '../input-facts.js'

const {
  calendars,
  call: { start, end, timeZone }
} = workerData
const rows = []
let remaining = 50000

function instant(t, zone) {
  if (t.zone !== ICAL.Timezone.localTimezone && !t.isDate) return t.toUnixTime() * 1000
  const stamp = zonedStamp(
    t.year,
    t.month,
    t.day,
    t.hour,
    t.minute,
    t.second,
    t.isDate ? timeZone : zone || timeZone
  )
  if (!stamp) throw Error('Invalid calendar time')
  return Date.parse(stamp)
}
const midnight = (date) => instant(ICAL.Time.fromDateString(date))
const from = midnight(start),
  until = midnight(end)

for (const text of calendars) {
  const root = new ICAL.Component(ICAL.parse(text))
  if (root.name !== 'vcalendar' || !/END:VCALENDAR\s*$/i.test(text)) throw Error('Incomplete calendar')
  const events = root.getAllSubcomponents('vevent')
  // Detached instances replace their original slot, even when moved into or out of the window.
  const overrides = new Set()
  const key = (event, t) => JSON.stringify([event.uid, t.toString()])
  for (const component of events) {
    const id = component.getFirstProperty('recurrence-id')
    if (id?.getParameter('range')) throw Error('Unsupported range exception')
    if (id) overrides.add(key(new ICAL.Event(component, { exceptions: [] }), id.getFirstValue()))
  }
  for (const component of events) {
    if (component.getFirstPropertyValue('status')?.toUpperCase() === 'CANCELLED') continue
    const event = new ICAL.Event(component, { exceptions: [] })
    const zone = (name) => component.getFirstProperty(name)?.getParameter('tzid')
    const recurring = event.isRecurring()
    const iterator = recurring && event.iterator()
    for (let t = recurring ? iterator.next() : event.startDate; t; t = recurring ? iterator.next() : null) {
      if (--remaining < 0) throw Error('Calendar expansion limit')
      const a = instant(t, zone('dtstart'))
      if (a >= until) break
      if (recurring && overrides.has(key(event, t))) continue
      const finish = recurring ? event.getOccurrenceDetails(t).endDate : event.endDate
      const b = instant(finish, zone('dtend') || zone('dtstart'))
      if (b < a) throw Error('Invalid event duration')
      if (b <= from && a < from) continue
      const format = (ms) => wallIn(timeZone, ms).slice(0, t.isDate ? 10 : 19)
      rows.push({ start: format(a), end: format(b), title: event.summary, location: event.location })
      if (rows.length > 100) throw Error('Too many events')
    }
    if (!event.startDate) throw Error('Missing start')
  }
}
rows.sort((a, b) => a.start.localeCompare(b.start))
const result = JSON.stringify({ start, endExclusive: end, timeZone, events: rows })
// The reader sees at most 8000 characters. Never silently lose the end of an agenda.
if (result.length > 8000) throw Error('Agenda too large')
parentPort.postMessage(result)
