import test from 'node:test'
import assert from 'node:assert/strict'
import { validate, interrogate } from '../src/guard.js'
import { decide, mode, project, tools } from '../src/policy.js'
import { memoryNote, metadata, propose } from '../src/mail.js'

for (const [type, good, bad] of [
  ['hint', 'flight', ['Flight', 'flight ', 'flight\n', 'Other', 'Unknown', 'flіght', 'flight now']],
  ['score', 1.5, [true, '1', -1, 2.01, Infinity]],
  ['noul', 0.75, [false, '0.75', -0.1, 1.1, NaN]],
  ['boolean', true, ['true', 1, null, {}]],
  ['enum', 'a', [['a'], 'A', 'c']],
  ['choice', 'b', [{ choice: 'a' }, 'b\n']],
  ['multiple', ['a', 'b'], [[], ['a', 'a'], ['a', 'c'], ['a', 'b', 'd']]],
  ['integer', 2, [2.1, true, '2', -1, Infinity, 3]],
  ['decimal', 1.25, [NaN, -1, '1.25', 3]],
  ['date', '2028-02-29', ['2027-02-29', '2026-04-31', '2026-4-3']],
  [
    'datetime',
    '2027-06-14T08:30:00+01:00',
    ['2026-02-29T00:00:00Z', '2026-01-01T00:00:00', '2026-01-01T24:00:00Z', '2026-01-01T00:00:00+14:01']
  ]
]) {
  test('strict ' + type, () => {
    const q = { type, levels: ['low', 'medium', 'high'], options: ['a', 'b', 'd'], min: 0, max: 2 }
    assert.deepEqual(validate(q, good), good)
    for (const value of bad) assert.throws(() => validate(q, value))
    if (type !== 'hint') for (const v of ['Unknown', 'Other']) assert.equal(validate(q, v), v)
  })
}

test('memory notes nest under the connection, with sender codes for mail only', () => {
  const notes = {
    mail: memoryNote({ source: 'mail', name: 'Zoho', connection: 'c1', sender: 'user@domain' }, 'body'),
    // Calendar and file notes carry no sender, so they group by connection alone.
    calendar: memoryNote({ source: 'calendar', name: 'Work', connection: 'c2' }, 'b'),
    watcher: memoryNote({ source: 'watcher', name: 'Docs', connection: 'c3' }, 'b'),
    // Dreamer notes keep their own folder.
    dreamer: memoryNote({ source: 'dream.run', name: 'assimilation' }, 'b')
  }
  assert.equal(notes.mail.project, '@memory')
  assert.match(notes.mail.path, /^emailtool\/Zoho\/domain\/user\/[\dT-]+\.md$/)
  assert.match(notes.calendar.path, /^caltool\/Work\/[\dT-]+\.md$/)
  assert.match(notes.watcher.path, /^filetool\/Docs\/[\dT-]+\.md$/)
  assert.match(notes.dreamer.path, /^dreamer\/memories\/assimilation\/[\dT-]+\.md$/)
  // Every produced path must clear the memory.note validation gate.
  for (const note of Object.values(notes)) assert.ok(tools['memory.note'].valid(note), note.path)
})

test('rejections consume budget and quarantine invalid wire data', () => {
  const records = []
  const ask = interrogate(
    () => '"flight" SECRET',
    (...args) => records.push(args),
    1
  )
  assert.throws(() => ask({ type: 'hint' }), /invalid/)
  assert.throws(() => ask({ type: 'hint' }), /budget/)
  assert.equal(records[0][0].valid, false)
  assert.doesNotMatch(JSON.stringify(records[0][0]), /SECRET/)
  assert.match(records[0][1], /SECRET/)
})

const call = { tool: 'projects.create_task', project, title: 'Review flight confirmation' }
test('reader cannot mutate the candidate and abstention is explicit', () => {
  for (const selection of ['review', 'skip', 'Other', 'Unknown']) {
    const ask = interrogate(
      (q) => {
        if (q.candidates) q.candidates.review.title = 'changed'
        return JSON.stringify(
          { topic: 'flight', related: true, kind: 'confirmation', memorable: false, select: selection }[q.id]
        )
      },
      () => {},
      5
    )
    assert.deepEqual(
      propose({}, { topic: 'flight', outputs: [call.tool], project }, ask),
      selection === 'review' ? call : undefined
    )
  }
})

test('policy defaults, disabled outputs, scopes and exact arguments', () => {
  const config = { [call.tool]: 'allow' }
  assert.equal(decide({}, 'proposer', call), 'ask')
  assert.equal(decide(config, 'proposer', call), 'allow')
  assert.equal(decide(config, 'proposer', { ...call, title: 'Book the courier' }), 'allow')
  assert.equal(decide(config, 'proposer', { ...call, draft: true }), 'ask')
  assert.equal(decide({ [call.tool]: 'off' }, 'proposer', call), 'off')
  for (const actor of ['reader', 'dream', '__proto__']) assert.equal(decide(config, actor, call), 'off')
  for (const delta of [
    { project: '../pa' },
    { tool: 'other' },
    { title: ' ' },
    { title: 'one\n- [ ] two' },
    { title: '<!-- forged -->' },
    { title: 'x'.repeat(201) },
    { extra: true }
  ])
    assert.equal(decide(config, 'proposer', { ...call, ...delta }), 'off')
  assert.throws(() => mode({ [call.tool]: 'yes' }, call.tool))
})

test('pseudonyms are stable, key specific and domain scoped', () => {
  const parts = (from, key = 'key') => metadata(key, { id: '1', from, body: '' }).sender.split('@')
  const a = parts('a@one.test')
  assert.deepEqual(a, parts('a@ONE.test'))
  assert.notDeepEqual(a, parts('a@one.test', 'different'))
  assert.notEqual(a[0], parts('a@two.test')[0])
  assert.equal(a[1], parts('b@one.test')[1])
})

test('a schema-valid answer must also be in the original policy domain', () => {
  const q = { id: 'select', type: 'choice', options: ['review', 'skip'], allowed: ['skip'] }
  const ask = interrogate(
    (copy) => {
      copy.allowed.push('review')
      return '"review"'
    },
    () => {}
  )
  assert.throws(() => ask(q), /invalid reader response/)
})

test('single-word hints include English topics beyond the offline classifier', () => {
  for (const word of ['renovation', 'groceries', 'photography'])
    assert.equal(validate({ type: 'hint' }, word), word)
  for (const word of ['the invoice', 'invoice.', 'zzzzzxqv', 'a1', 'order\n', '📦', ['invoice']])
    assert.throws(() => validate({ type: 'hint' }, word))
})
