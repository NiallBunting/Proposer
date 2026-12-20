import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Desktop } from '../src/desktop.js'
import { Live } from '../src/live.js'
import { phoneRequest, phoneUpdates } from '../src/phone.js'

test('phone shows open tasks and shared PA history, with no arbitrary owner commands', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'phone-'))
  const { app } = new Desktop(root, true)
  const live = new Live(app, root)
  t.after(() => {
    live.stop()
    app.bus.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const rpc = (op, data = {}) => phoneRequest(live, { op, ...data })
  const { tasks } = await rpc('tasks')
  assert.ok(tasks.length)
  assert.deepEqual(
    tasks,
    app.files.tasks().map(({ project, text }) => ({ project, text: text.split(' <!--')[0] }))
  )
  const { thread } = await rpc('new')
  const initial = phoneUpdates(app)
  const { messages } = await rpc('send', { thread, text: 'projects' })
  const update = phoneUpdates(app)
  assert.ok(update.reply > initial.reply)
  assert.deepEqual(update, { ...initial, reply: update.reply, thread })
  assert.match(update.tasks, /^[0-9a-f]{64}$/)
  assert.equal(messages[0].text, 'projects')
  assert.equal(messages[1].role, 'PA')
  assert.deepEqual((await rpc('read', { thread })).messages, messages)
  assert.ok((await rpc('threads')).threads.some((row) => row.id === thread))
  for (const op of ['review', 'configure', 'save', 'snapshot', 'switch']) await assert.rejects(rpc(op))
  await assert.rejects(rpc('send', { thread, text: 'a'.repeat(8001) }))
  app.thread({ id: thread, title: 'Private', archived: true })
  assert.deepEqual(phoneUpdates(app), initial)
  await assert.rejects(rpc('read', { thread }))
  await assert.rejects(rpc('send', { thread, text: 'projects' }))
})

import { Devices } from '../desktop/phone.js'
test('device approval requires an authenticated candidate and the active workspace', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'devices-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const codec = { encryptString: (text) => Buffer.from(text), decryptString: (data) => data.toString() }
  const open = (sample) =>
    new Devices(
      '/nonexistent',
      root,
      sample,
      null,
      () => {},
      codec,
      undefined,
      () => () => {}
    )
  const devices = open(true)
  const id = 'a'.repeat(64)
  const request = { action: 'approve', sample: true, id }
  assert.throws(() => devices.command(request), /expired/)
  assert.throws(() => devices.command({ ...request, sample: false }), /active/)
  devices.pair = { candidate: id, child: { kill() {}, stdin: { end() {} } } }
  devices.start = (ids, ready) => {
    ready('mock-mac')
    return () => {}
  }
  assert.throws(() => devices.command({ ...request, id: 'b'.repeat(64) }), /expired/)
  devices.command(request)
  assert.deepEqual(devices.snapshot().ids, [id])
  assert.deepEqual(devices.snapshot().reviewers, [])
  const grant = { action: 'enableReview', id, sample: true }
  assert.throws(() => devices.command({ ...grant, id: 'f'.repeat(64) }))
  assert.throws(() => devices.command({ ...grant, sample: false }))
  const access = { ...grant, action: 'enableOriginals' }
  assert.deepEqual(open(true).snapshot().originals, [])
  assert.throws(() => devices.command({ ...access, id: 'f'.repeat(64) }))
  devices.command(access)
  assert.deepEqual(open(true).snapshot().originals, [id])
  assert.deepEqual(open(true).snapshot().reviewers, [])
  devices.command(grant)
  devices.command({ ...access, action: 'disableOriginals' })
  assert.deepEqual(open(true).snapshot().originals, [])
  assert.deepEqual(open(true).snapshot().reviewers, [id])
  devices.command({ ...grant, action: 'disableReview' })
  assert.deepEqual(open(true).snapshot().reviewers, [])
  assert.deepEqual(open(false).snapshot().ids, [])
  // A pre-workspace pairing requires a desktop decision before wider reads.
  writeFileSync(devices.file, JSON.stringify({ scope: 'sample', ids: [id] }))
  const legacy = open(true)
  assert.equal(legacy.snapshot().expanded, false)
  assert.throws(() => legacy.command(grant))
  assert.throws(() => legacy.command(access))
  assert.throws(() => legacy.command({ action: 'expand', sample: false }), /active/)
  legacy.command({ action: 'expand', sample: true })
  const restored = open(true)
  assert.equal(restored.snapshot().expanded, true)
  assert.deepEqual(restored.snapshot().ids, [id])
  restored.command(grant)
  restored.command(access)
  restored.command({ ...request, action: 'remove' })
  assert.deepEqual(open(true).snapshot().reviewers, [])
  assert.deepEqual(open(true).snapshot().ids, [])
  assert.deepEqual(open(true).snapshot().originals, [])
})

test('workspace shares display data and scoped documents without owner authority', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'phone-view-'))
  const desk = new Desktop(root, true)
  const { app } = desk
  t.after(() => {
    app.bus.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const rpc = (op, args = {}, expanded = true) => phoneRequest(desk, { op, ...args }, expanded)
  const view = await rpc('workspace')
  assert.equal(view.projects.find((p) => p.id === 'summer-holiday').name, 'Summer holiday')
  assert.equal(view.approvals.length, app.pending().length + desk.snapshot().contactRequests.length)
  assert.ok(view.inputs.length)
  assert.doesNotMatch(JSON.stringify(view), /@example.test|metadata|token|steps|Please confirm your flight/)
  const project = '@memory'
  assert.ok((await rpc('documents', { project })).files.includes('USER.md'))
  assert.equal(
    (await rpc('documents', { project, file: 'USER.md' })).content,
    app.files.read('USER.md', project)
  )
  assert.match(
    (await rpc('documents', { project: 'summer-holiday', file: 'PROJECT.md' })).content,
    /Summer holiday/
  )
  for (const query of [
    { project: '@config', file: 'policy.json' },
    { project, file: '../policy.json' },
    { project, file: '/etc/hosts' }
  ])
    await assert.rejects(rpc('documents', query))
  assert.deepEqual(await rpc('workspace', { expanded: true }, false), { limited: true, tasks: view.tasks })
  await assert.rejects(rpc('documents', { project, expanded: true }, false))
  for (const op of ['dismissTile', 'readMessage', 'expand', 'devices']) await assert.rejects(rpc(op))

  const { thread } = await rpc('new')
  const id = app.chat('hello', thread)
  app.bus.log(id, { actor: 'pa', proposerRequest: true, system: 'hidden', tools: ['workspace_read'] })
  app.bus.log(id, {
    actor: 'pa',
    toolCall: { name: 'workspace_read', args: { path: 'hidden' } },
    reason: 'Check tasks'
  })
  app.bus.log(id, { actor: 'pa', reply: 'Hello', reason: 'Greeting', model: 'Local PA', ms: 500, out: 8 })
  const { messages } = await rpc('read', { thread })
  assert.deepEqual(
    messages.map((m) => m.role),
    ['You', 'Tools', 'Tool', 'PA']
  )
  assert.equal(messages.at(-1).thinking, 'Greeting')
  assert.equal(messages.at(-1).ms, 500)
  assert.doesNotMatch(JSON.stringify(messages), /hidden/)
  assert.deepEqual((await rpc('read', { thread }, false)).messages, [
    { role: 'You', text: 'hello' },
    { role: 'PA', text: 'Hello' }
  ])
})

test('input history shows the decision path without raw sources, held text or chat history', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'phone-input-'))
  const desk = new Desktop(root, true)
  const { app } = desk
  const { bus } = app
  t.after(() => {
    bus.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const get = (id, expanded = true) => phoneRequest(desk, { op: 'history', id }, expanded)
  const task = app.pending().find((p) => p.call.project === 'summer-holiday')
  const id = task.event
  const event = bus.trace(id).event
  const child = bus.publish('proposer.command', 'fixture-command', { text: 'PRIVATE' }, event)
  bus.log(id, {
    actor: 'reader',
    question: { type: 'text', field: 'subject' },
    valid: true,
    answer: 'PRIVATE'
  })
  bus.log(id, {
    actor: 'proposer',
    proposerRequest: true,
    system: 'PRIVATE',
    inputMessage: 'PRIVATE',
    tools: ['ask']
  })
  bus.log(id, { actor: 'workspace', bash: { output: 'PRIVATE' }, outcome: 'PRIVATE' })
  const { history } = await get(id)
  assert.equal(history.status, 'Waiting for approval')
  assert.equal(history.target, 'summer-holiday')
  assert.equal(history.task, task.call.title)
  assert.equal(history.pendingSender, true)
  assert.equal(history.children.find((c) => c.id === child.id).topic, 'proposer.command')
  assert.equal((await get(child.id)).history.parent, id)
  assert.ok(history.steps.some((s) => s.answer === 'flight'))
  assert.ok(history.steps.some((s) => s.detail.includes('Permission · ask')))
  assert.doesNotMatch(JSON.stringify(history), /PRIVATE|token|@example.test|Please confirm your flight/)
  await assert.rejects(get(id, false))
  for (const invalid of [null, 0, -1, 100000, '15', 1.5]) await assert.rejects(get(invalid))
  await assert.rejects(phoneRequest(desk, { op: 'readMessage', id }))
  assert.equal(app.review(task.token, true), 'executed')
  assert.equal((await get(id)).history.status, 'Change applied')
  assert.ok((await phoneRequest(desk, { op: 'workspace' })).tasks.some((t) => t.input === id))
  const thread = app.thread({ title: 'Hidden' })
  const chat = app.chat('PRIVATE', thread)
  assert.equal((await get(chat)).history.chat, thread)
  app.thread({ id: thread, title: 'Hidden', archived: true })
  assert.doesNotMatch(JSON.stringify(await get(chat)), /PRIVATE|Hidden|"chat":/)
  bus.run("UPDATE events SET topic='expired' WHERE id=?", child.id)
  await assert.rejects(get(child.id))
})

function mobileFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'phone-review-'))
  const { app } = new Desktop(root, true)
  const live = new Live(app, root)
  t.after(() => {
    live.stop()
    app.bus.db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const rpc = (op, ref, action) => phoneRequest(live, { op, ref, action }, true, true)
  return { app, live, rpc, bus: app.bus }
}

test('phone approval is scoped to the granted device and exact current plan', async (t) => {
  const { app, live, rpc } = mobileFixture(t)
  const initial = phoneUpdates(app)
  assert.equal(phoneUpdates(app, false).inbox, undefined)
  const id = await live.chat('task Review the ticket')
  const op = app.pending().find((p) => p.event === id)
  const { ref } = (await rpc('workspace')).approvals.find((a) => a.event === id)
  assert.ok(ref && ref !== op.token)
  const changed = phoneUpdates(app)
  assert.equal(changed.inbox.length, initial.inbox.length + 1)
  assert.doesNotMatch(JSON.stringify(changed), /ticket|@example|flight/)
  for (const request of [
    { op: 'preview', ref },
    { op: 'decide', ref, action: 'approve' }
  ]) {
    await assert.rejects(phoneRequest(live, { ...request, reviewer: true }))
    await assert.rejects(phoneRequest(live, request, false, true))
  }
  const { preview } = await rpc('preview', ref)
  const chat = { op: 'read', thread: 'main', progress: true, inlineReviews: true }
  const inline = async (reviewer) =>
    (await phoneRequest(live, chat, true, reviewer)).messages.filter((m) => m.preview)
  assert.deepEqual(await inline(false), [])
  assert.equal((await inline(true))[0].preview.ref, ref)
  assert.equal((await inline(true))[0].preview.diff, preview.diff)
  assert.match(preview.diff, /\+.*Review the ticket/)
  assert.doesNotMatch(JSON.stringify(preview), /token|binding|metadata/)
  assert.deepEqual(await rpc('decide', op.token, 'approve'), { closed: true })
  await assert.rejects(rpc('decide', ref, 'allow'))
  assert.deepEqual(await rpc('decide', ref, 'approve'), { decision: 'executed' })
  assert.deepEqual(await inline(true), [])
  assert.deepEqual(await rpc('decide', ref, 'approve'), { closed: true })
  assert.equal(app.files.tasks().filter((x) => x.text.includes('Review the ticket')).length, 1)
  assert.deepEqual(phoneUpdates(app).inbox, initial.inbox)
  const next = await live.chat('task Another request')
  const other = (await rpc('workspace')).approvals.find((a) => a.event === next)
  assert.notDeepEqual(phoneUpdates(app).inbox, changed.inbox)
  assert.deepEqual(await rpc('decide', other.ref, 'reject'), { decision: 'rejected' })
})

test('phone refuses stale or expired approvals and cannot grant arbitrary sender access', async (t) => {
  const { app, rpc, bus } = mobileFixture(t)
  const { approvals } = await rpc('workspace')
  const sender = approvals.find((a) => a.title.startsWith('Share sender'))
  const { preview } = await rpc('preview', sender.ref)
  assert.ok(preview.choices.length === 2)
  await assert.rejects(rpc('decide', sender.ref, 'add'))
  assert.deepEqual(await rpc('decide', sender.ref, 'reject'), { decision: 'rejected' })
  const [first, second] = app.pending()
  const find = (p) => approvals.find((a) => a.event === p.event && a.title.includes('create task')).ref
  app.save(first.call.project, first.file, app.files.read(first.file, first.call.project), 'Changed')
  assert.equal((await rpc('preview', find(first))).preview.stale, true)
  assert.deepEqual(await rpc('decide', find(first), 'approve'), { decision: 'stale' })
  assert.equal(app.files.read(first.file, first.call.project), 'Changed')
  bus.run('UPDATE approval_deadlines SET expires=1 WHERE event=?', second.event)
  assert.deepEqual(await rpc('decide', find(second), 'approve'), { closed: true })
})

test('mobile disclosure keeps held content out of the list and checks the specific question', async (t) => {
  const { app, rpc, bus, live } = mobileFixture(t)
  const root = bus.trace(app.pending()[0].event).event
  const { id } = bus.publish('proposer.command', 'test-held', {}, root)
  const item = {
    inputId: root.id,
    round: 1,
    index: 0,
    type: 'text',
    prompt: 'What changed?',
    excerpt: 'Private answer',
    destination: 'Model',
    canSummarize: true
  }
  bus.run(
    'INSERT INTO interviews VALUES(?,?,?,?)',
    id,
    'test',
    JSON.stringify([[{ answer: 'Unknown' }]]),
    JSON.stringify([item])
  )
  bus.run("UPDATE events SET state='disclosure' WHERE id=?", id)
  const requests = (await rpc('workspace')).approvals
  const { ref } = requests.find((x) => x.event === id)
  assert.doesNotMatch(JSON.stringify([requests, phoneUpdates(app)]), /Private answer/)
  assert.equal((await rpc('preview', ref)).preview.content, item.excerpt)
  let resumed = 0
  live.evaluate = async () => {
    resumed++
  }
  assert.deepEqual(await rpc('decide', ref, 'approve'), { decision: 'shared' })
  assert.deepEqual(await rpc('decide', ref, 'approve'), { closed: true })
  assert.equal(resumed, 1)
  assert.match(bus.one('SELECT history FROM interviews WHERE event=?', id).history, /Private answer/)
})

test('originals require a separate peer grant and return only captured display fields', async (t) => {
  const { app, live, bus } = mobileFixture(t)
  const id = app.pending().find((p) => p.call.project === 'summer-holiday').event
  const request = { op: 'original', id, originals: true }
  const original = () => phoneRequest(live, request, true, false, true)
  await assert.rejects(phoneRequest(live, request, true, true))
  await assert.rejects(phoneRequest(live, request, false, false, true))
  await assert.rejects(phoneRequest(live, { ...request, id: String(id) }, true, false, true))
  const history = { op: 'history', id }
  const reviewer = (await phoneRequest(live, history, true, true)).history
  assert.equal(reviewer.canViewOriginal, false)
  assert.ok(reviewer.reviews.some((r) => r.ref && r.title))
  const view = (await phoneRequest(live, history, true, false, true)).history
  assert.equal(view.canViewOriginal, true)
  assert.equal(view.reviews, undefined)
  assert.doesNotMatch(JSON.stringify(view), /@example.test|Please confirm your flight/)
  assert.ok((await original()).original.some((f) => f.text === 'air@example.test'))
  const capture = (topic, raw) => {
    bus.run('UPDATE events SET topic=? WHERE id=?', topic, id)
    bus.run(
      'UPDATE quarantine SET raw=?,rejected=? WHERE event=?',
      JSON.stringify({ ...raw, key: 'PRIVATE', extra: 'PRIVATE' }),
      'PRIVATE',
      id
    )
  }
  capture('email.received', { subject: 'Subject', body: 'Subject\nBody', to: 'recipient', date: 'today' })
  assert.deepEqual(
    (await original()).original.map((f) => f.text),
    ['Subject', 'recipient', 'today', 'Body']
  )
  capture('file.changed', { path: '/fixture', diff: '-old', content: 'snapshot' })
  assert.deepEqual(
    (await original()).original.map((f) => f.text),
    ['/fixture', '-old', 'snapshot']
  )
  for (const topic of ['calendar.changed', 'plugin.input']) {
    capture(topic, { body: '<script>example</script>' })
    assert.deepEqual((await original()).original, [
      { label: 'Original input', text: '<script>example</script>' }
    ])
  }
  for (const topic of ['chat.received', 'expired']) {
    capture(topic, { body: 'PRIVATE' })
    await assert.rejects(original())
  }
})

test('phone timeline groups checked answers and explains rejected and missing replies', async (t) => {
  const { app, live, bus } = mobileFixture(t)
  const id = app.pending().find((p) => p.call.project === 'summer-holiday').event
  const questions = [
    { type: 'boolean', prompt: 'Confirmed?' },
    { type: 'choice', prompt: 'Which?', options: ['a', 'b'] },
    { type: 'text', prompt: 'PRIVATE' }
  ]
  bus.log(id, { actor: 'proposer', decision: 'ask', round: 2, questions })
  bus.log(id, { actor: 'reader', question: questions[0], round: 2, index: 0, valid: true, answer: false })
  bus.log(id, {
    actor: 'reader',
    question: questions[1],
    round: 2,
    index: 1,
    valid: false,
    answer: 'PRIVATE',
    issue: 'PRIVATE'
  })
  const { history } = await phoneRequest(live, { op: 'history', id })
  assert.doesNotMatch(JSON.stringify(history), /PRIVATE/)
  const rows = history.steps.filter((s) => s.round === 2)
  assert.equal(rows[0].items[1].options, 'a / b')
  assert.match(rows[1].note, /Q3 unanswered/)
  assert.deepEqual(
    rows[2].items.map((q) => q.answer),
    ['false', 'Rejected']
  )
  assert.equal(rows[3].title, '1 passed format checks · 1 rejected')
})
