import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Desktop } from '../src/desktop.js'
import { Live } from '../src/live.js'
import { triageSystem } from '../src/prompts.js'
import { fixture, agentSetup, askBatch, finish, proposeInvoice } from '../test-support/live.js'

test('Jev batches choice, noul and score without sharing the source with the proposer or reviewer', async (t) => {
  const prompts = [],
    batches = []
  const { live, desk, id } = agentSetup(
    t,
    {
      complete: async (c, k, system, prompt) => {
        prompts.push(prompt)
        if (system !== triageSystem) return 'review'
        if (prompts.length === 1)
          return askBatch(
            [
              { type: 'noul', prompt: 'Is payment due?' },
              { type: 'choice', prompt: 'Currency?', options: ['USD', 'GBP'] },
              { type: 'score', prompt: 'Urgency?', levels: ['low', 'medium', 'high'] }
            ],
            'systemone'
          )
        return JSON.parse(prompt).takenActions?.length ? finish() : proposeInvoice
      },
      jevBatch: async (c, k, state, specs) => {
        batches.push({ c, state, specs })
        return { q0: { noul: 0.8 }, q1: { choice: 'GBP', explanation: 'SECRET' }, q2: { score: 1.5 } }
      }
    },
    'reader-jev'
  )
  await live.evaluate()
  assert.equal(batches.length, 1)
  assert.equal(batches[0].c.provider, 'reader-jev')
  assert.match(batches[0].state.untrusted, /SECRET/)
  assert.deepEqual(Object.keys(batches[0].specs), ['q0', 'q1', 'q2'])
  assert.equal(batches[0].state.context, 'Accounts context')
  assert.deepEqual(batches[0].specs.q2.criteria, ['low', 'medium', 'high'])
  assert.equal(JSON.parse(prompts[0]).hint, 'invoice')
  assert.deepEqual(
    JSON.parse(prompts[1]).history[0].map((x) => x.answer),
    [0.8, 'GBP', 1.5]
  )
  assert.doesNotMatch(JSON.stringify([prompts, live.b.trace(id)]), /SECRET|private@/)
  assert.equal(desk.app.pending().length, 1)
})

test('typed values cross only after validation and Ask answers require independent owner decisions', async (t) => {
  const prompts = []
  const questions = [
    { type: 'decimal', min: 0, max: 500 },
    { type: 'integer', min: 1, max: 3 },
    { type: 'datetime' },
    { type: 'date' },
    { type: 'excerpt' },
    { type: 'excerpt' }
  ].map((q, i) => ({ ...q, prompt: 'Field ' + i }))
  const { live, desk, id } = agentSetup(t, {
    complete: async (c, k, system, prompt) => {
      if (c.provider === 'reader') {
        const { question, questions, correction } = JSON.parse(prompt)
        if (question) {
          if (question === 'Field 5') return '4417'
          return correction && !correction.instruction.includes('JSON') ? 'Tuesday at noon' : '   '
        }
        if (correction) return JSON.stringify(questions.map(() => 'invented'))
        return JSON.stringify([245.5, 99, '2027-06-14T08:30:00+01:00', '2026-02-30'])
      }
      prompts.push(prompt)
      return prompts.length === 1
        ? askBatch(questions.slice(0, 4))
        : prompts.length <= 3
          ? askBatch([questions[prompts.length + 2]], 'text')
          : finish()
    }
  })
  await live.evaluate()
  const requests = desk.dispatch('trace', { id }).disclosures
  assert.equal(requests.length, 1)
  assert.doesNotMatch(
    JSON.stringify([desk.snapshot(), live.b.trace(id), prompts]),
    /SECRET|Tuesday at noon|4417|invented/
  )
  const decision = { id, token: requests[0].token, approve: true }
  assert.throws(() => desk.dispatch('disclose', { ...decision, token: 'wrong' }))
  desk.dispatch('disclose', decision)
  assert.throws(() => desk.dispatch('disclose', decision))
  await live.evaluate()
  assert.equal(prompts.length, 3)
  const [second] = desk.dispatch('trace', { id }).disclosures
  desk.dispatch('disclose', { id, token: second.token, approve: false })
  await live.evaluate()
  assert.deepEqual(
    JSON.parse(prompts[3])
      .history.flat()
      .map((x) => x.answer),
    [245.5, 'Unknown', '2027-06-14T08:30:00+01:00', 'Unknown', 'Tuesday at noon', 'Unknown']
  )
  assert.doesNotMatch(JSON.stringify(prompts), /SECRET|4417|invented/)
  assert.equal(desk.app.pending().length, 0)
})

test('reopening a paused interview preserves decisions and budget until event expiry', async (t) => {
  const rounds = []
  const { live, desk, id } = agentSetup(t, {
    complete: async (c, k, system, prompt) => {
      if (c.provider === 'reader') return '4417'
      rounds.push(JSON.parse(prompt).turnsRemaining)
      return JSON.parse(prompt).history.length === 3
        ? finish()
        : askBatch([{ type: 'text', prompt: 'Reference?' }], 'text')
    }
  })
  await live.evaluate()
  const reopened = new Desktop(desk.app.files.root)
  const fresh = new Live(reopened.app, live.home, null, live.api)
  try {
    for (let i = 0; i < 3; i++) {
      const [item] = reopened.dispatch('trace', { id }).disclosures
      reopened.dispatch('disclose', { id, token: item.token, approve: false })
      await fresh.evaluate()
    }
    assert.deepEqual(rounds, [32, 31, 30, 29])
    assert.equal(fresh.b.trace(id).event.state, 'no_action_needed')
    reopened.dispatch('settings', { key: 'eventDays', value: 1, base: reopened.snapshot().config })
    reopened.cleanup(new Date(Date.now() + 3 * 86400000))
    assert.equal(fresh.b.one('SELECT event FROM interviews WHERE event=?', id), undefined)
  } finally {
    fresh.stop()
    reopened.app.bus.db.close()
  }
})

test('decline all declines held text with the sender request and review resumes without it', async (t) => {
  const { live, desk, id } = agentSetup(t, {
    complete: async (c, k, system, prompt) => {
      if (c.provider === 'reader') return 'HELD-REFERENCE-4417'
      const state = JSON.parse(prompt)
      return state.history.length ? finish() : askBatch([{ type: 'text', prompt: 'Reference?' }], 'text')
    }
  })
  await live.evaluate()
  assert.equal(desk.app.bus.one('SELECT state FROM events WHERE id=?', id).state, 'disclosure')
  assert.deepEqual(
    desk.dispatch('trace', { id }).disclosures.map((item) => item.excerpt),
    ['HELD-REFERENCE-4417']
  )
  // The tray-facing snapshot sees the held input and never the held answers.
  assert.ok(desk.snapshot().events.some((e) => e.id === id && e.state === 'disclosure'))
  assert.doesNotMatch(JSON.stringify(desk.snapshot()), /SECRET|HELD-REFERENCE-4417/)
  // Sender request plus the held text, counted together.
  assert.equal(desk.app.declineAll(), 2)
  assert.equal(desk.app.bus.one('SELECT state FROM events WHERE id=?', id).state, 'agent')
  assert.equal(desk.app.bus.one('SELECT pending FROM interviews WHERE event=?', id).pending, '[]')
  assert.deepEqual(desk.snapshot().contactRequests, [])
  assert.deepEqual(desk.app.pending(), [])
  assert.ok(desk.app.bus.trace(id).steps.some((s) => s.outcome === 'Disclosures declined'))
  await live.evaluate()
  assert.equal(desk.app.bus.trace(id).event.state, 'no_action_needed')
})

test('ten questions per batch even on malformed reader responses', async (t) => {
  for (const n of [10, 11]) {
    const prompts = [],
      calls = []
    const { live, desk, id } = agentSetup(t, {
      complete: async (c, k, system, prompt) => {
        if (c.provider === 'reader') {
          calls.push(prompt)
          return 'SECRET'
        }
        prompts.push(prompt)
        return JSON.parse(prompt).history.length === 3
          ? finish()
          : askBatch(Array(n).fill({ type: 'date', prompt: 'Payment date?' }))
      }
    })
    await live.evaluate()
    assert.equal(calls.length, n === 10 ? 3 * 2 : 0)
    // Eleven questions never dispatch; the rejected correction repeats until the budget stops.
    assert.equal(prompts.length, n === 10 ? 4 : desk.app.options().toolBudget)
    assert.doesNotMatch(JSON.stringify([prompts, live.b.trace(id)]), /SECRET/)
    assert.equal(live.b.trace(id).event.state, n === 10 ? 'no_action_needed' : 'done')
  }
})

test('changing the proposer invalidates pending disclosure and disabling review stops reader dispatch', async (t) => {
  for (const revoke of [true, false]) {
    const prompts = []
    const { live, desk, id, add } = agentSetup(t, {
      complete: async (c, k, system, prompt) => {
        if (c.provider === 'reader') return 'SECRET'
        prompts.push(prompt)
        if (revoke) desk.dispatch('settings', { key: 'email', value: false, base: desk.snapshot().config })
        return JSON.parse(prompt).history.length === 3
          ? finish()
          : askBatch([{ type: 'text', prompt: 'Reference?' }], 'text')
      }
    })
    await live.evaluate()
    const [request] = desk.dispatch('trace', { id }).disclosures
    if (revoke) assert.equal(request, undefined)
    else {
      const brain = live.list().find((c) => c.provider === 'regular')
      add({ ...brain, url: 'https://other.test/v1' })
      desk.dispatch('disclose', { id, token: request.token, approve: true })
      await live.evaluate()
    }
    assert.equal(prompts.length, 1)
    assert.doesNotMatch(prompts[0], /SECRET/)
  }
})

test('reader roles can share a model but cannot gain workspace access', (t) => {
  const { add } = fixture(t)
  const model = { type: 'model', url: 'https://brain.test/v1', model: 'one' }
  add(model)
  add({ ...model, provider: 'reader' })
  assert.throws(() => add({ ...model, provider: 'reader', workspace: true }), /workspace/)
})

test('31 reader turns leave the final turn for one permitted email', async (t) => {
  let connection
  let deliveries = 0
  const remaining = []
  const { live, add, mail } = agentSetup(t, {
    complete: async () => '[1]',
    deliver: async () => {
      deliveries++
    },
    proposerTurn: async (c, key, system, state) => {
      remaining.push(state.turnsRemaining)
      if (state.turnsRemaining === 1) {
        assert.equal(state.history.length, 31)
        return {
          name: 'email_send',
          args: {
            connection,
            to: 'shop@example.test',
            title: 'Invoice',
            body: 'Please confirm receipt.',
            reason: 'Check delivery.'
          }
        }
      }
      return askBatch([{ type: 'integer', min: 0, max: 10, prompt: 'Count for item ' + state.turnsUsed }])
    }
  })
  connection = add(
    { ...mail, smtp: 'smtp.example.test', from: 'owner@example.test', 'email.send': 'allow' },
    'secret'
  )
  await live.evaluate()
  assert.deepEqual(
    remaining,
    Array.from({ length: 32 }, (_, i) => 32 - i)
  )
  assert.equal(deliveries, 1)
})

test('without a regular model inputs keep the fixed reader path', async (t) => {
  const { live, add, desk, mail } = fixture(t, {
    poll: async () => ({
      cursor: { last: 1 },
      records: [
        {
          key: '1/1',
          from: 'a@example.test',
          body: 'Please confirm your flight booking.',
          change: 'received'
        }
      ]
    })
  })
  const id = add(mail, 'pw')
  await live.sync(id, 'latest')
  assert.equal(desk.app.pending().length, 1)
})
