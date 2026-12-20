import test from 'node:test'
import assert from 'node:assert/strict'
import { calendarFacts, fileFacts, inputNote, isUpcoming } from '../src/input-facts.js'
import { inputIntro } from '../src/prompts.js'

test('isUpcoming judges stamped and date-only starts against now', () => {
  const utcNow = Date.UTC(2026, 11, 17, 12)
  assert.ok(isUpcoming('2026-12-17T13:00:00Z', utcNow))
  assert.ok(!isUpcoming('2026-12-17T11:00:00Z', utcNow))
  const localNow = new Date(2026, 11, 17, 12).getTime()
  assert.ok(isUpcoming('2026-12-17T13:00:00', localNow))
  assert.ok(!isUpcoming('2026-12-17T11:00:00', localNow))
  // A date-only stamp covers the whole day: today already counts.
  assert.ok(isUpcoming('2026-12-17', localNow))
  assert.ok(!isUpcoming('2026-12-16', localNow))
  assert.ok(isUpcoming('2026-12-18', localNow))
  assert.ok(!isUpcoming('not-a-stamp', localNow))
  // A horizon caps the window; without one any future start counts.
  assert.ok(isUpcoming('2026-12-17T13:00:00', localNow, 3600000))
  assert.ok(!isUpcoming('2026-12-17T13:00:00', localNow, 1800000))
  assert.ok(!isUpcoming('2026-12-18', localNow, 3600000))
  assert.ok(isUpcoming('2026-12-18', localNow, 86400000))
})

test('calendar UTC stamps validate and keep their zone', () => {
  const facts = calendarFacts('DTSTART:20261217T090000Z\r\nDTEND:20261217T100000Z')
  assert.deepEqual(facts, { start: '2026-12-17T09:00:00Z', end: '2026-12-17T10:00:00Z' })
})

test('floating and all-day stamps stay zone-less', () => {
  assert.deepEqual(calendarFacts('DTSTART:20261217T090000'), { start: '2026-12-17T09:00:00' })
  assert.deepEqual(calendarFacts('DTSTART;VALUE=DATE:20261217'), { start: '2026-12-17' })
})

test('TZID stamps resolve through the platform zone database', () => {
  // Winter and summer offsets for the same wall clock.
  assert.equal(
    calendarFacts('DTSTART;TZID=America/New_York:20260117T090000').start,
    '2026-01-17T14:00:00Z'
  )
  assert.equal(
    calendarFacts('DTSTART;TZID=America/New_York:20260717T090000').start,
    '2026-07-17T13:00:00Z'
  )
  // A half-hour offset zone.
  assert.equal(
    calendarFacts('DTSTART;TZID=Asia/Kolkata:20260117T090000').start,
    '2026-01-17T03:30:00Z'
  )
  // POSIX signs invert in Etc zones.
  assert.equal(
    calendarFacts('DTSTART;TZID=Etc/GMT+5:20260117T090000').start,
    '2026-01-17T14:00:00Z'
  )
})

test('impossible stamps are dropped, never guessed', () => {
  // 02:30 does not exist on the 2026 spring-forward day in New York.
  assert.equal(calendarFacts('DTSTART;TZID=America/New_York:20260308T023000').start, undefined)
  assert.equal(calendarFacts('DTSTART;TZID=Mars/Olympus:20260117T090000').start, undefined)
  assert.equal(calendarFacts('DTSTART:20260230T090000Z').start, undefined)
  assert.equal(calendarFacts('DTSTART:20261217T240000Z').start, undefined)
  assert.equal(calendarFacts('DTSTART:20261217T096000Z').start, undefined)
  assert.equal(calendarFacts('DTSTART:00261217T090000Z').start, undefined)
  assert.equal(calendarFacts('DTSTART;VALUE=DATE:20260229').start, undefined)
  assert.equal(calendarFacts('DTSTART;VALUE=DATE:20280229').start, '2028-02-29')
  assert.equal(calendarFacts('DTSTART:tomorrow').start, undefined)
})

test('calendar records without stamps carry no facts', () => {
  assert.deepEqual(calendarFacts('Removed item'), {})
  assert.deepEqual(calendarFacts('SUMMARY:Standup'), {})
  assert.deepEqual(calendarFacts(undefined), {})
})

test('a whole VCALENDAR scans its first VEVENT only', () => {
  const body = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'DTSTART:20261217T090000Z',
    'DTEND:20261217T100000Z',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'DTSTART:20261218T090000Z',
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n')
  assert.deepEqual(calendarFacts(body), { start: '2026-12-17T09:00:00Z', end: '2026-12-17T10:00:00Z' })
})

test('property names fold-insensitive and continuations ignored', () => {
  const facts = calendarFacts('SUMMARY:A long\r\n  DTSTART:20261217T090000Z kept folded\r\ndtstart:20261217T110000Z')
  assert.deepEqual(facts, { start: '2026-12-17T11:00:00Z' })
})

const DIFF = [
  '--- before',
  '+++ after',
  '@@ -1,3 +1,4 @@',
  ' alpha',
  '-bravo',
  '+BRAVO',
  '+charlie',
  ' delta'
].join('\n')

test('file facts count diff edits and file length', () => {
  assert.deepEqual(fileFacts({ diff: DIFF, content: 'one\ntwo\nthree\n' }), { edited: 3, length: 3 })
  // No trailing newline still counts the last line; an empty file is zero.
  assert.equal(fileFacts({ content: 'one\ntwo\nthree' }).length, 3)
  assert.equal(fileFacts({ content: '' }).length, 0)
  assert.equal(fileFacts({ content: '\n' }).length, 1)
})

test('file facts skip whatever was not captured', () => {
  assert.deepEqual(fileFacts({ diff: 'No text changes', content: 'x' }), { length: 1 })
  assert.deepEqual(fileFacts({ diff: DIFF }), { edited: 3 })
  assert.deepEqual(fileFacts({ content: 'x' }), { length: 1 })
  assert.deepEqual(fileFacts({}), {})
  assert.deepEqual(fileFacts(undefined), {})
})

test('each input tool composes its own checked sentence', () => {
  assert.equal(
    inputNote('calendar.changed', { body: 'DTSTART:20261217T090000Z\r\nDTEND:20261217T100000Z' }),
    'The event starts at "2026-12-17T09:00:00Z" and ends at "2026-12-17T10:00:00Z".'
  )
  assert.equal(
    inputNote('calendar.changed', { body: 'DTSTART:20261217T090000Z' }),
    'The event starts at "2026-12-17T09:00:00Z".'
  )
  assert.equal(
    inputNote('calendar.changed', { body: 'Removed item' }),
    undefined
  )
  assert.equal(
    inputNote('file.changed', { change: 'changed', diff: DIFF, content: 'a\nb\nc\n' }),
    'The change edits 3 lines and the file is 3 lines long.'
  )
  assert.equal(
    inputNote('file.changed', { change: 'added', diff: DIFF, content: 'a\n' }),
    'The change edits 3 lines and the file is 1 line long.'
  )
  assert.equal(
    inputNote('file.changed', { change: 'removed', diff: DIFF, content: 'a\nb\nc\n' }),
    'The change edits 3 lines and the removed file was 3 lines long.'
  )
  assert.equal(inputNote('file.changed', { change: 'changed', content: 'a\n' }), 'The file is 1 line long.')
  assert.equal(inputNote('file.changed', {}), undefined)
  assert.equal(inputNote('email.received', { body: 'x' }), undefined)
  assert.equal(inputNote('task.due', {}), undefined)
})

test('the input intro ends with the tool sentence, unchanged without one', () => {
  assert.equal(
    inputIntro('email', '2026-12-17 09:00:00 UTC', 'invoice'),
    'A new email with privacy-masked sender "hidden@hidden" arrived at 2026-12-17 09:00:00 UTC. The reader gave this one-word hint: "invoice".'
  )
  assert.equal(
    inputIntro('calendar change', '2026-12-17 09:00:00 UTC', 'meeting', undefined, undefined, 'The event starts at "2026-12-17T09:00:00Z".'),
    'A new calendar change arrived at 2026-12-17 09:00:00 UTC. The reader gave this one-word hint: "meeting". The event starts at "2026-12-17T09:00:00Z".'
  )
})