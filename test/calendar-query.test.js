import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deliver, validateOutput } from '../src/connectors.js'

const c = { type: 'calendar', kind: 'ical', url: 'https://example.test/agenda.ics' }
const call = { tool: 'calendar.query', start: '2027-07-01', end: '2027-07-02', timeZone: 'Europe/London' }

test('calendar queries require a bounded date window and known zone', () => {
  for (const fields of [
    { start: '2027-02-30' },
    { end: call.start },
    { end: '2027-08-02' },
    { timeZone: 'Unknown/Zone' },
    { url: c.url }
  ]) {
    assert.throws(() => validateOutput(c, { ...call, ...fields }))
  }
})

test('agenda uses local boundaries, overlapping events, recurrence exceptions and cancellations', async (t) => {
  const blocks = [
    'SUMMARY:Overnight\nDTSTART:20270630T220000Z\nDTEND:20270630T230100Z',
    'SUMMARY:Earlier\nDTSTART:20270630T220000Z\nDTEND:20270630T230000Z',
    'SUMMARY:Tomorrow\nDTSTART:20270701T230000Z',
    'SUMMARY:Holiday\nDTSTART;VALUE=DATE:20270701',
    'SUMMARY:Cancelled\nSTATUS:CANCELLED\nDTSTART:20270701T080000Z',
    'UID:meeting\nSUMMARY:Daily\nDTSTART:20270630T080000Z\nRRULE:FREQ=DAILY',
    'UID:meeting\nSUMMARY:Moved\nRECURRENCE-ID:20270701T080000Z\nDTSTART:20270701T100000Z',
    'UID:skip\nSUMMARY:Excluded\nDTSTART:20270630T080000Z\nRRULE:FREQ=DAILY\nEXDATE:20270701T080000Z'
  ]
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        [
          'BEGIN:VCALENDAR',
          ...blocks.map((b) => 'BEGIN:VEVENT\n' + b + '\nEND:VEVENT'),
          'END:VCALENDAR'
        ].join('\r\n')
      )
  )
  const { events } = JSON.parse(await deliver(c, '', '', call))
  assert.deepEqual(
    events.map((e) => e.title),
    ['Overnight', 'Holiday', 'Moved']
  )
  assert.equal(events[2].start, '2027-07-01T11:00:00')
})
