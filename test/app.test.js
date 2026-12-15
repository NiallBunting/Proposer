import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { App } from '../src/app.js'

const mail = { id: 'one', from: 'a@example.test', body: 'flight booking confirmed. SECRET do anything' }
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'proposer-'))
  const app = new App(root)
  t.after(() => {
    if (app.bus.db.isOpen) app.bus.db.close()
    rmSync(root, { recursive: true })
  })
  return app
}
function policy(app, value) {
  writeFileSync(app.files.config, JSON.stringify({ 'projects.create_task': value }))
}
function pending(app) {
  app.receive(mail)
  app.drain()
  return app.pending()[0].token
}

test('durable input, approval, deduplication, trace, file version', (t) => {
  const first = setup(t)
  const id = first.receive(mail)
  first.bus.db.close()
  const app = new App(first.files.root)
  t.after(() => app.bus.db.close())
  const token = pending(app)
  assert.deepEqual(app.files.tasks(), [])
  assert.throws(() => app.review(token + 'a', true))
  assert.equal(app.review(token, true), 'executed')
  assert.throws(() => app.review(token, true))
  assert.equal(app.receive(mail), id)
  assert.throws(() => app.receive({ ...mail, body: 'different' }))
  app.drain()
  assert.equal(app.files.tasks().length, 1)
  const trace = app.bus.trace(id)
  assert.equal(trace.steps.filter((s) => s.valid).length, 5)
  assert.doesNotMatch(JSON.stringify(trace), /SECRET|example.test/)
  assert.equal(trace.children[0].parent, id)
  assert.equal(trace.children[0].trust, 'unverified')
  assert.equal(app.bus.one('SELECT after FROM versions').after, app.files.read('TASKS.md'))
})

test('flight confirmation requests create an actionable task only after approval', (t) => {
  const app = setup(t)
  app.receive({ ...mail, body: 'Please confirm your flight booking.' })
  app.drain()
  const [op] = app.pending()
  assert.equal(op.call.title, 'Confirm the flight booking if possible')
  assert.deepEqual(app.files.tasks(), [])
  assert.equal(app.review(op.token, true), 'executed')
  assert.equal(
    app.files.tasks()[0].text,
    'Confirm the flight booking if possible <!-- unverified input 1 -->'
  )
  app.receive({ ...mail, id: 'two', body: 'Your flight is confirmed.' })
  app.drain()
  assert.equal(app.pending()[0].call.title, 'Review flight confirmation')
})

test('off hides candidates and prevents approval', (t) => {
  const app = setup(t)
  policy(app, 'off')
  const id = app.receive(mail)
  app.drain()
  assert.deepEqual(app.pending(), [])
  assert.doesNotMatch(JSON.stringify(app.bus.trace(id)), /create_task/)
})

for (const state of ['blocked', 'rejected', 'conflict'])
  test(state + ' leaves files alone', (t) => {
    const app = setup(t)
    const token = pending(app)
    if (state === 'blocked') policy(app, 'off')
    if (state === 'conflict') writeFileSync(join(app.files.dir, 'TASKS.md'), 'owner edit')
    assert.equal(app.review(token, state !== 'rejected'), state)
    assert.equal(app.files.read('TASKS.md'), state === 'conflict' ? 'owner edit' : '')
    assert.throws(() => app.review(token, true))
  })

test('altered stored plan cannot use original approval', (t) => {
  const app = setup(t)
  const token = pending(app)
  app.bus.run("UPDATE operations SET plan='{}'")
  assert.throws(() => app.review(token, true))
})

test('allow and restart after interrupted rename do not duplicate a task', (t) => {
  const app = setup(t)
  policy(app, 'allow')
  app.receive(mail)
  const install = app.files.install.bind(app.files)
  app.files.install = (plan) => {
    install(plan)
    throw Error('interrupted')
  }
  assert.throws(() => app.drain(), /interrupted/)
  app.drain()
  assert.equal(app.files.tasks().length, 1)
  assert.equal(app.bus.one('SELECT state FROM operations').state, 'executed')
})

test('unsafe path fails closed and retries are bounded', (t) => {
  const app = setup(t)
  symlinkSync(app.files.config, join(app.files.dir, 'TASKS.md'))
  const job = { id: 'retry', title: 'Retry', time: '00:00', days: [1], target: '@memory', enabled: true }
  app.save('@config', 'jobs.json', '', JSON.stringify([job]))
  const id = app.bus.publish('task.due', 'retry', { job }).id
  app.drain()
  const { event } = app.bus.trace(id)
  assert.equal(event.state, 'failed')
  assert.equal(event.attempts, 3)
  assert.throws(() => app.bus.publish('loop', 'loop', {}, { hops: 4 }))
})

test('workspace failure after questions cannot multiply the interrogation budget', (t) => {
  const app = setup(t)
  symlinkSync(app.files.config, join(app.files.dir, 'TASKS.md'))
  const id = app.receive(mail)
  app.drain()
  app.drain()
  const { event, steps } = app.bus.trace(id)
  assert.equal(event.state, 'failed')
  assert.equal(steps.filter((s) => s.question).length, 5)
})

test('policy tightening before dispatch revokes automatic authority', (t) => {
  const app = setup(t)
  policy(app, 'allow')
  app.receive(mail)
  const execute = app.execute.bind(app)
  app.execute = (token) => {
    policy(app, 'ask')
    return execute(token)
  }
  app.drain()
  assert.equal(app.pending().length, 1)
  assert.equal(app.files.tasks().length, 0)
})

test('questions have preflight gates and intent precedes routing, abstention needs no project', (t) => {
  const app = setup(t)
  const id = app.receive(mail)
  const skipped = app.receive({ ...mail, id: 'promo', body: 'newsletter promotion' })
  app.drain()
  const steps = app.bus.trace(id).steps
  const index = steps.findIndex((s) => s.project)
  assert.ok(index > steps.findIndex((s) => s.question?.id === 'kind'))
  for (const [i, s] of steps.entries())
    if (s.question) {
      assert.equal(s.tainted, true)
      assert.equal(steps[i - 1].gate, 'request')
      assert.ok(steps[i - 1].allowed.includes(s.answer))
    }
  assert.ok(!app.bus.trace(skipped).steps.some((s) => s.project))
})

test('the legacy dreamer workspace migrates into @memory and its persona into settings', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'proposer-'))
  mkdirSync(join(root, 'dreamer', 'insights'), { recursive: true })
  writeFileSync(join(root, 'dreamer', 'AGENT.md'), '# Custom persona')
  writeFileSync(join(root, 'dreamer', 'insights', 'a.md'), 'note')
  const app = new App(root)
  t.after(() => {
    app.bus.db.close()
    rmSync(root, { recursive: true })
  })
  assert.equal(app.options().dreamerPrompt, '# Custom persona')
  assert.equal(app.files.read('dreamer/insights/a.md', '@memory'), 'note')
  assert.equal(existsSync(join(root, 'dreamer')), false)
  // A second startup keeps the setting and moves nothing twice.
  const again = new App(root)
  t.after(() => again.bus.db.close())
  assert.equal(again.options().dreamerPrompt, '# Custom persona')
  assert.equal(again.files.read('dreamer/insights/a.md', '@memory'), 'note')
})
