import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture, agentSetup, proposeInvoice, finish } from '../test-support/live.js'
import { Desktop } from '../src/desktop.js'
import { Live } from '../src/live.js'
import { resumeWaits } from '../src/waits.js'
import { reflectDue } from '../src/reflection.js'

const progress = {
  objective: 'Prepare a trip',
  remaining: ['Book a room'],
  completed: ['Choose dates'],
  decisions: ['Avoid overnight trains'],
  dependencies: ['Supplier reply'],
  questions: ['Which hotel?']
}
const wait = (args) => ({ name: 'wait_for_event', args: { reason: 'Need confirmation', ...args } })
const reply = (extra = {}) => ({ name: 'reply', args: { message: 'Done', reason: 'Finished', ...extra } })
const future = '2099-01-02T10:00:00Z'
function setup(t, script) {
  const turns = []
  const api = {
    proposerTurn: async (c, k, system, state, tools) => {
      turns.push(structuredClone(state))
      return script(
        turns.length,
        state,
        tools.map((t) => t.function.name)
      )
    }
  }
  const f = fixture(t, api)
  f.add({ type: 'model', model: 'test', url: 'https://example.test/v1' })
  return { ...f, turns, api }
}

test('approved time wait survives restart and wakes once with remaining turns and progress', async (t) => {
  const { live, desk, turns, api, home } = setup(t, (n) =>
    n === 1 ? wait({ at: future, progress }) : reply()
  )
  const id = await live.chat('Resume at the agreed time')
  const [op] = desk.snapshot().pending
  assert.equal(op.call.tool, 'wait_for_event')
  assert.equal(await live.decision(op.token, true), 'executed')
  assert.equal(live.b.trace(id).event.state, 'waiting_event')
  await live.evaluate()
  assert.equal(turns.length, 1)
  live.stop()
  const reopened = new Desktop(desk.app.files.root)
  const worker = new Live(reopened.app, home, { isEncryptionAvailable: () => true }, api)
  t.after(() => {
    worker.stop()
    reopened.app.bus.db.close()
  })
  t.mock.method(Date, 'now', () => Date.parse(future))
  resumeWaits(reopened.app)
  resumeWaits(reopened.app, Date.parse(future))
  await worker.evaluate()
  assert.equal(turns.length, 2)
  assert.equal(turns[1].turnsRemaining, 31)
  assert.deepEqual(turns[1].wake, { at: future })
  assert.deepEqual(turns[1].conversationState.progress, progress)
  assert.ok(Number.isFinite(Date.parse(turns[1].currentTime)))
  assert.ok(turns[1].elapsedSeconds >= 0)
  assert.equal(turns[1].requestTimeoutSeconds, 1200)
})

test('event wait binds an existing open task and ignores unrelated completions', async (t) => {
  const { live, desk, turns } = setup(t, (n) =>
    n === 1 ? wait({ project: '@memory', title: 'Check invoice' }) : reply()
  )
  const app = desk.app
  const before = '- [ ] Other\n- [ ] Check invoice\n'
  app.save('@memory', 'TASKS.md', '', before)
  await live.chat('Wait for the invoice check')
  await live.decision(app.pending()[0].token, true)
  const partial = before.replace('[ ]', '[x]')
  app.save('@memory', 'TASKS.md', before, partial)
  await live.evaluate()
  assert.equal(turns.length, 1)
  app.save('@memory', 'TASKS.md', partial, partial.replace('[ ]', '[x]'))
  await live.evaluate()
  assert.equal(turns[1].wake.completed, 'Check invoice')
})

test('only a new matching input on the same source wakes the PA without sharing text', async (t) => {
  let inputId
  const { live, desk, turns, add, watch } = setup(t, (n) =>
    n === 1
      ? { name: 'search_inputs', args: { query: 'Input #' + inputId, reason: 'Identify source' } }
      : n === 2
        ? wait({ inputId, query: 'reference' })
        : reply()
  )
  const watcher = live.find(add(watch))
  const ingest = (body, historical = false) =>
    desk.app.ingest(watcher, { body, content: body, change: 'added', key: body }, historical)
  inputId = ingest('first')
  await live.chat('Wait for my reference')
  await live.decision(desk.app.pending()[0].token, true)
  ingest('reference historical', true)
  ingest('irrelevant')
  resumeWaits(desk.app)
  assert.equal(live.b.one("SELECT count(*) AS n FROM events WHERE state='waiting_event'").n, 1)
  const next = ingest('REFERENCE secret-2041')
  resumeWaits(desk.app)
  await live.agents()
  assert.deepEqual(turns[2].wake, { inputId: next })
  assert.doesNotMatch(JSON.stringify(turns), /secret-2041/)
})

test('invalid waits and progress are corrected, scheduling Off cancels a previously approved wait', async (t) => {
  const { live, desk, turns } = setup(
    t,
    (n) =>
      [
        wait({ inputId: 99 }),
        wait({ at: future, command: 'send' }),
        reply({ progress: { ...progress, approved: true } }),
        wait({ at: future })
      ][n - 1] ?? reply()
  )
  const id = await live.chat('Wait for the date')
  assert.equal(turns.length, 4)
  assert.ok(turns.slice(1).every((s) => s.readerValidationError))
  const [op] = desk.app.pending()
  await live.decision(op.token, true)
  desk.dispatch('settings', { key: 'schedules.create', value: 'off', base: desk.snapshot().config })
  resumeWaits(desk.app, Date.parse(future))
  assert.equal(live.b.trace(id).event.state, 'done')
  await live.evaluate()
  assert.equal(turns.length, 4)
})

test('explicit approval wait pauses input triage and resumes with the actual decision', async (t) => {
  const turns = []
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async (c, k, system, state, tools) => {
      turns.push(state)
      if (turns.length === 1) return proposeInvoice
      if (turns.length === 2) {
        assert.ok(tools.some((t) => t.function.name === 'wait_for_approval'))
        return { name: 'wait_for_approval', args: { reason: 'Need decision' } }
      }
      return finish()
    }
  })
  await live.evaluate()
  assert.equal(live.b.trace(id).event.state, 'waiting_approval')
  await live.evaluate()
  assert.equal(turns.length, 2)
  await live.decision(desk.app.pending()[0].token, false)
  await live.evaluate()
  assert.equal(turns.length, 3)
  assert.equal(turns[2].turnsRemaining, 30)
  assert.deepEqual(structuredClone(turns[2].actionResults), [
    { tool: 'projects.create_task', status: 'rejected' }
  ])
})

test('working notes outlive history gaps but do not cross chats, reflection counts only scoped mistakes', async (t) => {
  const { live, desk, turns } = setup(t, (n) =>
    n === 1 ? { name: 'missing', args: {} } : n === 3 ? reply({ progress }) : reply()
  )
  const first = await live.chat('Plan the trip')
  await live.chat('More context')
  const last = await live.chat('More detail')
  live.b.run("INSERT OR REPLACE INTO chat_windows VALUES('main',?,?)", last, last)
  await live.chat('Where are we?')
  assert.deepEqual(turns.at(-1).conversationState.progress, progress)
  assert.ok(first < last)
  await live.chat('Unrelated', desk.app.thread({ title: 'Other' }))
  assert.equal(turns.at(-1).conversationState, undefined)
  live.b.run("UPDATE reflections SET due=0 WHERE thread='main'")
  await reflectDue(live)
  const { patterns } = JSON.parse(turns.at(-1).input)
  assert.equal(patterns.invalidCalls, 1)
  assert.equal(patterns.recovered, 1)
  assert.equal(patterns.reviews, 4)
})

test('a new owner message supersedes an armed date wait', async (t) => {
  const { live, desk, turns } = setup(t, (n) => (n === 1 ? wait({ at: future }) : reply()))
  const original = await live.chat('Remind me later')
  await live.decision(desk.app.pending()[0].token, true)
  await live.chat('I have handled this')
  resumeWaits(desk.app, Date.parse(future))
  await live.evaluate()
  assert.equal(live.b.trace(original).event.state, 'done')
  assert.equal(turns.length, 2)
  assert.equal(turns[1].turnsRemaining, 32)
})
