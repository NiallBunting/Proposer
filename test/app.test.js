import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { App } from '../src/app.js'
import { approvalRows, pendingApproval } from '../src/bus.js'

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

test('the approval gate counts every approval kind and exempts the local memory note', (t) => {
  const app = setup(t)
  const fresh = (n) => app.receive({ id: 'gate-' + n, from: 'a@example.test', body: 'flight confirmed' })
  let n = 0
  const op = (eventId, state, plan) => {
    const token = 'gate-op-' + ++n
    app.bus.run(
      'INSERT INTO operations(token,event,actor,plan,state) VALUES(?,?,?,?,?)',
      token,
      eventId,
      'proposer',
      JSON.stringify(plan),
      state
    )
    return token
  }
  const id1 = fresh(1)
  assert.equal(pendingApproval(app.bus, id1), false)
  op(id1, 'pending', { policy: 'ask', call: { tool: 'projects.add_note', project: '@memory', title: 'x' } })
  assert.equal(pendingApproval(app.bus, id1), true)
  // Allow-mode external outputs need no decision and never consume the slot.
  const id2 = fresh(2)
  op(id2, 'pending', { external: true, policy: 'allow', call: { tool: 'files.create', name: 'a.md' } })
  assert.equal(pendingApproval(app.bus, id2), false)
  const id3 = fresh(3)
  op(id3, 'pending', { external: true, policy: 'ask', call: { tool: 'files.create', name: 'a.md' } })
  assert.equal(pendingApproval(app.bus, id3), true)
  // An evaluating task with Ask policy already waits on the owner.
  const id4 = fresh(4)
  op(id4, 'evaluating', {
    policy: 'ask',
    call: { tool: 'projects.create_task', project: '@memory', title: 'x' }
  })
  assert.equal(pendingApproval(app.bus, id4), true)
  // ...but Allow policy does not consume the slot.
  const id5 = fresh(5)
  op(id5, 'evaluating', {
    policy: 'allow',
    call: { tool: 'projects.create_task', project: '@memory', title: 'x' }
  })
  assert.equal(pendingApproval(app.bus, id5), false)
  // Held text answers are outstanding decisions too.
  const id6 = fresh(6)
  app.bus.run("INSERT INTO interviews VALUES(?, 'b', '[]', '[{\"excerpt\":\"x\"}]')", id6)
  assert.equal(pendingApproval(app.bus, id6), true)
  // A transition excludes the operation it is transitioning.
  const id7 = fresh(7)
  const token = op(id7, 'evaluating', { policy: 'ask', call: { tool: 'projects.create_task' } })
  assert.equal(pendingApproval(app.bus, id7, token), false)
  assert.equal(pendingApproval(app.bus, id7), true)
  // The deterministic local memory note keeps its own event and stays exempt.
  const id8 = fresh(8)
  const ev8 = app.bus.one('SELECT * FROM events WHERE id=?', id8)
  const note = app.bus.publish('memory.requested', 'note/' + id8, ev8.metadata, ev8)
  op(note.id, 'pending', {
    policy: 'ask',
    call: { tool: 'memory.note', project: '@memory', path: 'a/b/c.md' }
  })
  assert.equal(pendingApproval(app.bus, id8), false)
})

test('the approval invariant spans the whole event tree', (t) => {
  const app = setup(t)
  const b = app.bus
  const id = app.receive({ id: 'tree-1', from: 'a@example.test', body: 'flight confirmed' })
  const row = (eventId) => b.one('SELECT * FROM events WHERE id=?', eventId)
  // A follow-up command hangs a staged proposal and a further descendant under
  // the original input; a second command opens another branch.
  const cmd1 = b.publish('proposer.command', 'tree/cmd-1', row(id).metadata, row(id))
  const cmd2 = b.publish('proposer.command', 'tree/cmd-2', row(id).metadata, row(id))
  const prop = b.publish('proposal.requested', 'tree/prop-1', cmd1.metadata, cmd1)
  const deep = b.publish('proposal.requested', 'tree/prop-2', prop.metadata, prop)
  let n = 0
  const op = (eventId, plan) => {
    const token = 'tree-op-' + ++n
    b.run(
      'INSERT INTO operations(token,event,actor,plan,state) VALUES(?,?,?,?,?)',
      token,
      eventId,
      'proposer',
      JSON.stringify(plan),
      'pending'
    )
    return token
  }
  // A nested Ask proposal two levels below the original input.
  op(prop.id, { policy: 'ask', call: { tool: 'projects.create_task', project: '@memory', title: 'x' } })
  // The host gate and the model-facing view read the same rows from any event.
  for (const query of [id, cmd1.id, cmd2.id, prop.id, deep.id]) {
    assert.equal(pendingApproval(b, query), true)
    assert.deepEqual(approvalRows(b, query), approvalRows(b, id))
  }
  assert.equal(app.approvalBlocked(row(cmd2.id)), true)
  // A transition excludes its own operation wherever it sits, and nothing else.
  const token = b.one('SELECT token FROM operations WHERE event=?', prop.id).token
  assert.equal(pendingApproval(b, deep.id, token), false)
  // Held text answers count from any related event too.
  b.run("INSERT INTO interviews VALUES(?, 'b', '[]', '[{\"excerpt\":\"x\"}]')", deep.id)
  assert.equal(pendingApproval(b, deep.id, token), true)
  assert.equal(pendingApproval(b, cmd2.id), true)
  // The deterministic local-rule note keeps its exemption anywhere in the tree.
  const other = app.receive({ id: 'tree-2', from: 'a@example.test', body: 'flight confirmed' })
  const note = b.publish('memory.requested', 'tree/note', row(other).metadata, row(other))
  op(note.id, { policy: 'ask', call: { tool: 'memory.note', project: '@memory', path: 'a/b.md' } })
  assert.equal(pendingApproval(b, other), false)
  // A model-generated memory proposal is not exempt.
  const cmd3 = b.publish('proposer.command', 'tree/cmd-3', row(other).metadata, row(other))
  op(cmd3.id, { policy: 'ask', call: { tool: 'memory.note', project: '@memory', path: 'c.md' } })
  assert.equal(pendingApproval(b, other), true)
  assert.equal(pendingApproval(b, note.id), true)
})

test('a permission change never turns an authorised operation into a second approval', (t) => {
  const app = setup(t)
  policy(app, 'allow')
  const id1 = app.receive({ id: 'perm-1', from: 'a@example.test', body: 'flight booking confirmed' })
  const id2 = app.receive({ id: 'perm-2', from: 'a@example.test', body: 'flight booking confirmed' })
  const ev1 = app.bus.one('SELECT * FROM events WHERE id=?', id1)
  const ev2 = app.bus.one('SELECT * FROM events WHERE id=?', id2)
  const task = { tool: 'projects.create_task', project: '@memory', title: 'Review flight confirmation' }
  const tokA = app.submit(ev1, 'proposer', task)
  const child = app.bus.publish('proposal.requested', 'proposal/' + id1 + '/1/a', ev1.metadata, ev1)
  const tokB = app.submit(child, 'proposer', {
    tool: 'projects.add_note',
    project: '@memory',
    title: 'Order 42'
  })
  const tokC = app.submit(ev2, 'proposer', task)
  assert.equal(app.bus.one('SELECT state FROM operations WHERE token=?', tokA).state, 'authorised')
  policy(app, 'ask')
  app.flushWrites()
  // The slot is occupied on input one: the rechecked task is blocked, not queued.
  assert.equal(app.bus.one('SELECT state FROM operations WHERE token=?', tokA).state, 'blocked')
  assert.ok(
    app.bus.trace(id1).steps.some((s) => /Approval already pending for this input/.test(s.outcome ?? ''))
  )
  // Without another approval, the same recheck still becomes pending.
  assert.equal(app.bus.one('SELECT state FROM operations WHERE token=?', tokC).state, 'pending')
  const tokens = app.pending().map((op) => op.token)
  assert.ok(tokens.includes(tokB) && tokens.includes(tokC) && !tokens.includes(tokA))
  assert.deepEqual(app.files.tasks(), [])
})
