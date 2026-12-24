import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentSetup, fixture, finish } from '../test-support/live.js'
import { expire } from '../src/retention.js'
import { privateResults, readerResult } from '../src/reader-pipe.js'

const pipe = (to, args = {}) => ({
  name: 'pipe',
  args: { reason: 'Draft only', steps: [{ name: to, args: { transform: 'Prepare a response', ...args } }] }
})
const draft = { subject: 'REPLY_CANARY', body: 'BODY_CANARY' }

test('a private result can feed an owner-only email draft without a disclosure or delivery', async (t) => {
  const turns = [],
    requests = []
  let sent = 0
  const { live, desk, id, add, mail } = agentSetup(t, {
    complete: async (c, k, system, prompt) => {
      const request = JSON.parse(prompt)
      requests.push(request)
      return JSON.stringify(request.to === 'private' ? { text: 'INTERMEDIATE_CANARY' } : draft)
    },
    deliver: async () => {
      sent++
    },
    proposerTurn: async (c, k, system, state, tools) => {
      turns.push(structuredClone({ state, tools }))
      if (turns.length === 1) return pipe('private', { transform: 'Extract the questions' })
      if (turns.length === 2) return pipe('email_draft', { reference: state.takenActions[0].reference })
      return finish()
    }
  })
  add({ ...mail, smtp: 'example.test', from: 'me@example.test', 'email.send': 'allow' }, 'secret')
  await live.evaluate()
  assert.equal(turns.length, 3)
  assert.match(turns[1].state.takenActions[0].reference, /^[a-f0-9]{64}$/)
  assert.equal(requests[1].previous, 'INTERMEDIATE_CANARY')
  assert.match(requests[0].source, /SECRET/)
  assert.equal(sent, 0)
  assert.deepEqual(desk.app.pending(), [])
  assert.deepEqual(desk.dispatch('disclosureRequests'), [])
  assert.equal(live.b.all('SELECT * FROM operations WHERE event=?', id).length, 0)
  assert.equal(desk.snapshot().events.find((e) => e.id === id).hasDraft, 1)
  assert.doesNotMatch(JSON.stringify([turns, live.b.trace(id), desk.snapshot()]), /CANARY|SECRET/)
  const [saved] = desk.dispatch('trace', { id }).drafts
  assert.equal(saved.body, draft.body)
  assert.equal(saved.subject, draft.subject)
  assert.equal(saved.input, id)
  assert.equal(saved.event, id)
  expire(live.b, { eventDays: 1 }, new Date(Date.now() + 3 * 86400000))
  assert.deepEqual(live.b.all('SELECT * FROM reader_drafts'), [])
})

test('private references are unique, scoped to one source and one run, and cannot be guessed', () => {
  const slots = privateResults()
  const ref = slots.hold(1, 'data')
  assert.notEqual(ref, slots.hold(1, 'data'))
  assert.equal(slots.resolve(1, ref), 'data')
  assert.throws(() => slots.resolve(2, ref))
  assert.throws(() => slots.resolve(1, '0'.repeat(64)))
  assert.throws(() => privateResults().resolve(1, ref))
})

test('the reader can supply text but cannot choose a recipient, route, tool or header', () => {
  for (const value of [
    { ...draft, to: 'a@example.test' },
    { ...draft, tool: 'email.send' },
    { ...draft, subject: 'hello\r\nBcc: x' },
    { ...draft, body: ' ' },
    { ...draft, body: 'x'.repeat(12001) },
    null
  ])
    assert.throws(() => readerResult('email_draft', JSON.stringify(value)))
  assert.throws(() => readerResult('private', JSON.stringify({ text: 'x', reference: 'chosen' })))
})

for (const role of ['pa', 'dreamer', 'scheduled']) {
  test(role + ' can prepare a draft from a search match and sees only its status', async (t) => {
    const turns = []
    const { live, desk, add } = fixture(t, {
      complete: async (c, k, system, prompt) => (JSON.parse(prompt).to ? JSON.stringify(draft) : 'invoice'),
      proposerTurn: async (c, k, system, state, tools) => {
        if (!state.worker) return finish()
        turns.push(structuredClone({ state, tools }))
        if (!state.inputSearch.length)
          return { name: 'search_inputs', args: { reason: 'Find original', query: 'invoice' } }
        if (!state.takenActions) return pipe('email_draft', { inputId: state.inputSearch[0].matches[0].id })
        return role === 'pa'
          ? { name: 'reply', args: { reason: 'Ready', message: 'Draft in Inputs' } }
          : finish()
      }
    })
    add({ type: 'model', url: 'https://example.test/v1', model: 'example' })
    const id = desk.app.receive({ id: 'source', body: 'Invoice SOURCE_CANARY', from: 'a@example.test' })
    desk.app.drain()
    await live.evaluate()
    if (role === 'pa') await live.chat('Prepare an invoice reply')
    else if (role === 'scheduled') {
      desk.dispatch('job', {
        title: 'Prepare a draft',
        time: '09:00',
        date: '2027-01-01',
        repeat: 'daily',
        timeZone: 'UTC',
        enabled: true,
        target: '@memory',
        base: desk.snapshot().jobBase
      })
      desk.schedule(new Date('2027-01-01T09:00:00Z'))
      await live.evaluate()
    } else {
      desk.dispatch('dream', { name: 'anticipation' })
      await live.evaluate()
    }
    assert.equal(desk.dispatch('trace', { id }).drafts[0].body, draft.body)
    assert.ok(turns[1].tools.some((t) => t.function.name === 'pipe'))
    assert.doesNotMatch(JSON.stringify([turns, live.b.all('SELECT detail FROM trace')]), /CANARY|files_edit/)
  })
}

for (const scenario of [
  'unknown',
  'forged',
  'recipient',
  'stale',
  'malformed',
  'batch',
  'old tool',
  'disabled'
]) {
  test('pipe fails closed for ' + scenario, async (t) => {
    let attempts = 0,
      turns = 0
    const { live, desk, id } = agentSetup(t, {
      complete: async () => {
        attempts++
        if (scenario === 'stale') disable()
        return JSON.stringify(scenario === 'malformed' ? { ...draft, to: 'other@example.test' } : draft)
      },
      proposerTurn: async () => {
        if (turns++) return finish()
        if (scenario === 'batch') return [pipe('email_draft'), finish()]
        if (scenario === 'old tool') return { name: 'files_edit', args: { reason: 'Old route' } }
        return pipe('email_draft', {
          ...(scenario === 'unknown' && { inputId: 999999 }),
          ...(scenario === 'forged' && { reference: '0'.repeat(64) }),
          ...(scenario === 'recipient' && { recipient: 'a@example.test' })
        })
      }
    })
    function disable() {
      desk.dispatch('settings', { key: 'reader.pipe', value: false, base: desk.snapshot().config })
    }
    if (scenario === 'disabled') disable()
    await live.evaluate()
    assert.equal(attempts, ['malformed', 'stale'].includes(scenario) ? 1 : 0)
    assert.deepEqual(desk.dispatch('trace', { id }).drafts, [])
    assert.doesNotMatch(JSON.stringify(live.b.trace(id)), /CANARY/)
  })
}
