import { capabilities } from '../src/assistant.js'
import { actionTools } from '../src/tool-definitions.js'
import { toolGroup, toolLabel } from '../src/tool-catalog.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Desktop } from '../src/desktop.js'
import { reader } from '../src/reader.js'
import { visibleSender } from '../src/contacts.js'

function fixture(t, sample = false) {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-test-'))
  const service = new Desktop(dir, sample)
  t.after(() => {
    service.app.bus.db.close()
    rmSync(dir, { force: true, recursive: true })
  })
  const send = (cmd, data) => service.dispatch(cmd, data)
  const change = (key, value) => send('settings', { key, value, base: service.snapshot().config })
  return { service, send, change }
}
const input = { from: 'test@example.test', body: 'flight booking confirmed' }
test('reader has one function, no imports, memory or other exports', () => {
  const module = new WebAssembly.Module(readFileSync(new URL('../src/reader.wasm', import.meta.url)))
  assert.deepEqual(WebAssembly.Module.imports(module), [])
  assert.deepEqual(WebAssembly.Module.exports(module), [{ kind: 'function', name: 'answer' }])
  const ask = reader('confirmed cancelled flight booking')
  assert.equal(ask({ id: 'kind' }), '"Unknown"')
  assert.throws(() => ask({ id: 'write' }))
})

test('input settings affect metadata, visibility and processing', (t) => {
  const { send, change } = fixture(t)
  change('sender', false)
  assert.throws(() => change('reader', false))
  const { state } = send('email', input)
  assert.equal(state.pending.length, 1)
  const event = state.events[0]
  assert.equal(event.metadata.sender, undefined)
  assert.equal(event.steps.filter((s) => s.valid).length, 5)
  assert.doesNotMatch(JSON.stringify(state), /test@example.test/)
  assert.equal(send('raw', { id: event.id }).body, input.body)
  const signals = send('trace', { id: event.id }).signals
  assert.deepEqual(signals.words, ['flight', 'booking'])
  assert.deepEqual(signals.groups, ['confirmation'])
  change('email', false)
  assert.throws(() => send('email', input))
})

test('decline all rejects every pending approval and journals each', (t) => {
  const { service, send } = fixture(t)
  send('email', input)
  send('email', { from: 'other@example.test', body: 'invoice attached' })
  assert.equal(service.snapshot().pending.length, 2)
  const declined = send('declineAll').result
  assert.equal(declined, 4)
  assert.deepEqual(service.snapshot().contactRequests, [])
  assert.equal(service.snapshot().pending.length, 0)
  const events = service.snapshot().events
  assert.ok(events.some((e) => JSON.stringify(e).includes('"bulk":true')))
  assert.equal(send('declineAll').result, 0)
})

test('proposer selects relevant projects and uses the default for ties', (t) => {
  const { send, change, service } = fixture(t)
  send('create', { title: 'Flight costs' })
  const first = send('email', input).state.pending[0]
  assert.equal(first.call.project, 'flight-costs')
  assert.equal(send('review', { token: first.token, approve: true }).result, 'executed')
  send('create', { title: 'Flight schedule' })
  change('projects.create_task', 'allow')
  send('email', input)
  assert.equal(service.app.files.tasks('@memory').length, 1)
  change('fallback', 'flight-schedule')
  send('email', { ...input, body: 'Please check payment' })
  assert.equal(service.app.files.tasks('flight-schedule').length, 1)
  assert.throws(() => change('fallback', '../config'))
  assert.throws(() => change('projects.create_task', 'yes'))
})

test('manual edits require the current file and preserve history', (t) => {
  const { send } = fixture(t)
  const data = { id: '@memory', file: 'PROFILE.md', base: '', after: 'Owner declaration' }
  send('save', data)
  assert.throws(() => send('save', data), /changed/)
  assert.throws(() => send('save', { ...data, id: '@config', file: 'policy.json' }))
  assert.throws(() => send('save', { ...data, file: '../policy.json' }))
  send('save', { ...data, base: data.after, after: 'Updated' })
  const rows = send('history', data)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].before, rows[1].after)
})

test('chat and daily worker use independent policy and schedules', (t) => {
  const { send, change, service } = fixture(t)
  change('projects.add_task', 'off')
  assert.equal(send('chat', { text: 'task Test' }).state.pending.length, 0)
  change('projects.add_task', 'ask')
  const op = send('chat', { text: 'task Test' }).state.pending[0]
  send('review', { token: op.token, approve: true })
  send('job', {
    base: service.snapshot().jobBase,
    title: 'Review tasks',
    target: '@memory',
    time: '08:00',
    timeZone: 'UTC',
    repeat: 'once',
    date: '2026-12-13',
    enabled: true
  })
  assert.equal(service.schedule(new Date('2026-12-13T07:00:00Z')), false)
  assert.equal(service.schedule(new Date('2026-12-13T08:00:00Z')), true)
  assert.equal(service.schedule(new Date('2026-12-13T10:00:00Z')), false)
  assert.equal(service.schedule(new Date('2026-12-14T10:00:00Z')), false)
  assert.equal(service.snapshot().pending[0].call.title, 'Review tasks')
})

test('threads keep separate history and project defaults across reloads', (t) => {
  const { send, service } = fixture(t)
  send('create', { title: 'Studio' })
  const id = send('thread', { title: 'New chat', project: 'studio' }).result
  send('chat', { thread: id, text: 'task Record a demo' })
  const op = service.app.pending()[0]
  assert.equal(op.call.project, 'studio')
  send('review', { token: op.token, approve: true })
  send('chat', { text: 'tasks' })
  assert.match(service.snapshot().events[0].steps[0].reply, /studio · Record a demo/)
  send('chat', { text: 'read @config policy.json' })
  assert.match(service.snapshot().events[0].steps[0].reply, /Try read/)
  send('thread', { id, title: 'Demo', archived: true, project: 'studio' })
  assert.throws(() => send('chat', { thread: id, text: 'tasks' }))
  const reopened = new Desktop(service.app.files.root)
  assert.equal(reopened.snapshot().threads.find((row) => row.id === id).archived, 1)
  reopened.app.bus.db.close()
})

test('untouched new chats leave nothing behind', (t) => {
  const { send, service } = fixture(t)
  const root = service.app.files.root
  const draft = send('thread', { title: 'New chat' }).result
  const used = send('thread', { title: 'New chat' }).result
  send('chat', { thread: used, text: 'hello' })
  // A misleading title must not expose history to removal.
  send('thread', { id: used, title: 'New chat', archived: false, project: '' })
  send('thread', { drop: 'main' })
  send('thread', { drop: used })
  let ids = service.snapshot().threads.map((row) => row.id)
  assert.ok(ids.includes('main') && ids.includes(used) && ids.includes(draft))
  send('thread', { drop: draft })
  ids = service.snapshot().threads.map((row) => row.id)
  assert.ok(ids.includes('main') && ids.includes(used) && !ids.includes(draft))
  // A window that closed before anything was written leaves no draft either.
  const stray = send('thread', { title: 'New chat' }).result
  const reopened = new Desktop(root)
  const rows = reopened.snapshot().threads
  assert.ok(!rows.some((row) => row.id === stray) && rows.some((row) => row.id === used))
  reopened.app.bus.db.close()
})

test('dreamer files live inside @memory while the persona lives in settings', (t) => {
  const { send, change, service } = fixture(t)
  assert.ok(!service.snapshot().projects.some((p) => p.id === '@dreamer'))
  assert.ok(service.snapshot().options.dreamerPrompt.includes('You are the Dreamer'))
  assert.throws(() => send('readDocument', { id: '@memory', file: 'dreamer/AGENT.md' }))
  send('document', { id: '@memory', file: 'dreamer/notes.md' })
  send('save', { id: '@memory', file: 'dreamer/notes.md', base: '', after: 'checkpoint note' })
  assert.equal(send('readDocument', { id: '@memory', file: 'dreamer/notes.md' }).result, 'checkpoint note')
  change('dreamerPrompt', 'edited persona')
  assert.equal(service.snapshot().options.dreamerPrompt, 'edited persona')
  const { result } = send('chat', { text: 'read @dreamer AGENT.md' })
  assert.doesNotMatch(service.app.bus.trace(result).steps[0].reply, /You are the Dreamer|checkpoint note/)
})
test('dreamer checkpoints only explicit owner declarations and preserves corrections and attribution', (t) => {
  const { send, change, service } = fixture(t)
  const app = service.app
  send('chat', { text: 'Fact: Prefer tea' })
  send('chat', { text: 'Our last invoice was paid' })
  send('chat', { text: 'Fact: password is private' })
  send('dream', { name: 'assimilation' })
  assert.equal(app.pending().length, 0)
  change('memory.maintain', 'ask')
  change('dreamChats', true)
  send('dream', { name: 'assimilation' })
  const [op] = app.pending()
  assert.equal(op.call.tool, 'memory.maintain')
  assert.match(op.after, /Prefer tea.*owner chat/)
  assert.doesNotMatch(op.after, /invoice|private/)
  assert.doesNotMatch(app.files.read('MEMORY.md', '@memory'), /Prefer tea/)
  send('review', { token: op.token, approve: true })
  send('dream', { name: 'assimilation' })
  assert.equal(app.pending().length, 0)
  send('chat', { text: 'Correction: Prefer tea => Prefer coffee' })
  send('dream', { name: 'reflection' })
  const correction = app.pending()[0]
  assert.match(correction.after, /Prefer coffee.*owner chat \d+,\d+/)
  send('review', { token: correction.token, approve: false })
  send('dream', { name: 'reflection' })
  assert.equal(app.pending().length, 0)
  assert.match(app.files.read('MEMORY.md', '@memory'), /Prefer tea/)
})
test('deleting a project removes its files once nothing targets it', (t) => {
  const { send, service } = fixture(t)
  send('create', { title: 'Old notes' })
  const { jobBase } = service.snapshot()
  send('job', {
    title: 'Review old notes',
    target: 'old-notes',
    time: '09:00',
    days: [1],
    enabled: true,
    base: jobBase
  })
  assert.throws(() => send('deleteProject', { id: 'old-notes' }), /Jobs still target this project/)
  const [job] = service.snapshot().jobs
  send('job', { id: job.id, remove: true, base: service.snapshot().jobBase })
  send('deleteProject', { id: 'old-notes' })
  assert.ok(!service.app.files.projects().includes('old-notes'))
  assert.throws(() => send('deleteProject', { id: 'old-notes' }))
})
test('dreaming queues once per local day, honours skips and can be triggered on demand', (t) => {
  const { send, service } = fixture(t)
  const now = new Date(2026, 11, 14, 1, 20)
  assert.equal(service.schedule(now), false)
  const base = service.snapshot().scheduleBase
  send('schedule', { name: 'anticipation', base, enabled: true })
  assert.throws(() => send('schedule', { name: 'anticipation', base, enabled: true }))
  assert.equal(service.schedule(now), true)
  assert.equal(service.schedule(now), false)
  assert.equal(service.schedule(new Date(2026, 11, 15, 1, 20)), true)
  send('schedule', { name: 'anticipation', base: service.snapshot().scheduleBase, enabled: false })
  send('dreams', {})
  assert.equal(service.snapshot().events.filter((e) => e.topic === 'dream.run').length, 2)
  send('dream', { name: 'anticipation' })
  assert.equal(service.snapshot().events.filter((e) => e.topic === 'dream.run').length, 3)
  assert.equal(service.app.pending().length, 0)
})

test('PA task completion, notes and memories share policy, preserve provenance and require a unique task', (t) => {
  const { send, change, service } = fixture(t)
  const queue = (text) => send('chat', { text }).state.pending
  const a = service.app
  change('projects.add_task', 'allow')
  queue('task Pack bag')
  const [op] = queue('done Pack bag')
  assert.equal(a.files.tasks().length, 1)
  send('review', { token: op.token, approve: true })
  assert.equal(a.files.tasks().length, 0)
  assert.equal(queue('done Pack bag').length, 0)
  change('projects.add_note', 'off')
  assert.equal(queue('note Hidden').length, 0)
  const [memory] = queue('remember I prefer mornings')
  assert.equal(memory.file, 'MEMORY.md')
  send('review', { token: memory.token, approve: true })
  assert.match(a.files.read('MEMORY.md', '@memory'), /prefer mornings.*PA proposal/)
})

test('workspace lists real files, keeps nested text versions and refuses traversal', (t) => {
  const { service, send } = fixture(t)
  send('create', { title: 'Field notes' })
  const id = 'field-notes',
    file = 'Research/Reading list.md'
  const space = service.snapshot().projects[0]
  assert.equal(space.id, '@memory')
  assert.ok(space.entries.some((e) => e.file === 'MEMORY.md'))
  assert.throws(() => send('folder', { id, file: 'TASKS.md' }))
  send('folder', { id, file: 'Research' })
  send('document', { id, file })
  assert.equal(send('readDocument', { id, file }).result, '')
  send('save', { id, file, base: '', after: 'First source' })
  assert.equal(send('history', { id, file }).length, 2)
  assert.throws(() => send('document', { id, file }))
  for (const path of [
    '../policy.json',
    '/private/file.md',
    'Research/../../file.md',
    '.hidden.md',
    'bad\\path.md'
  ])
    assert.throws(() => send('document', { id, file: path }))
  assert.throws(() => send('folder', { id: '@config', file: 'jobs.json' }))
  const e = send('chat', { text: 'read ' + id + ' ' + file }).result
  assert.equal(service.app.bus.trace(e).steps[0].reply, 'First source')
})

test('scheduled tasks require independent policy and remain bound to the approved job', (t) => {
  const { service, send, change } = fixture(t)
  send('chat', { text: 'schedule 08:00 Plan the day' })
  const [proposal] = service.app.pending()
  assert.equal(proposal.call.tool, 'schedules.create')
  assert.deepEqual(service.snapshot().jobs, [])
  send('review', { token: proposal.token, approve: true })
  const now = new Date(2027, 0, 4, 9)
  service.schedule(now)
  service.schedule(now)
  const [task] = service.app.pending()
  assert.equal(task.actor, 'scheduler')
  assert.equal(service.app.pending().length, 1)
  const { jobs, jobBase } = service.snapshot()
  send('job', { ...jobs[0], enabled: false, base: jobBase })
  assert.equal(send('review', { token: task.token, approve: true }).result, 'blocked')
  assert.equal(service.app.files.tasks().length, 0)
  change('schedules.create', 'off')
  send('chat', { text: 'schedule 09:00 Cannot run' })
  assert.equal(service.app.pending().length, 0)
})

test('cleanup clears finished payloads, preserves versions, deduplication and unresolved chats', (t) => {
  const { service, send, change } = fixture(t)
  const { bus } = service.app
  const thread = send('thread', { title: 'Old chat' }).result
  const old = send('chat', { thread, text: 'note Preserve this' }).result
  send('review', { token: service.app.pending()[0].token, approve: true })
  const pending = send('chat', { text: 'task Needs review' }).result
  const mail = { ...input, id: 'dedup' }
  const received = service.app.receive(mail)
  service.app.drain()
  send('review', { token: service.app.pending().find((p) => p.event === received).token, approve: false })
  bus.run("UPDATE events SET created='2020-01-01 00:00:00'")
  assert.equal(service.cleanup(new Date()), false)
  change('eventDays', 30)
  assert.equal(service.cleanup(new Date()), true)
  assert.ok(bus.one('SELECT id FROM threads WHERE id=?', thread))
  assert.equal(service.app.receive(mail), received)
  assert.equal(bus.one('SELECT raw FROM quarantine WHERE event=?', received), undefined)
  change('conversationDays', 7)
  assert.equal(service.cleanup(new Date()), true)
  assert.equal(bus.one('SELECT id FROM threads WHERE id=?', thread), undefined)
  assert.equal(bus.trace(old).event.metadata, '{}')
  assert.deepEqual(bus.trace(old).steps, [])
  assert.ok(bus.trace(pending).steps.length)
  assert.match(send('history', { id: '@memory', file: 'NOTES.md' })[0].after, /Preserve this/)
  assert.throws(() => change('conversationDays', -1))
})

test('manual batches repeat without consuming nightly slots or resetting the reflection interval', (t) => {
  const { send, service } = fixture(t)
  const names = ['assimilation', 'consolidation', 'reflection', 'anticipation', 'prioritisation']
  for (const name of names) send('schedule', { name, enabled: true, base: service.snapshot().scheduleBase })
  const runs = () =>
    service
      .snapshot()
      .events.filter((e) => e.topic === 'dream.run')
      .reverse()
      .map((e) => e.metadata.name)
  const day = (n) => service.schedule(new Date(2026, 2, n, 1))
  assert.equal(day(28), true)
  assert.equal(day(28), false)
  assert.deepEqual(runs(), names.slice(0, 4))
  send('dreams')
  send('dreams')
  assert.deepEqual(runs().slice(4), [...names, ...names])
  day(29)
  assert.deepEqual(runs().slice(14), ['assimilation', 'consolidation', 'anticipation'])
  day(30)
  assert.deepEqual(runs().slice(17), names.slice(0, 4))
})

test('only eligible owner declarations trigger assimilation and committed memory triggers prioritisation', (t) => {
  const { service, send, change } = fixture(t)
  for (const name of ['assimilation', 'prioritisation'])
    send('schedule', { name, enabled: true, base: service.snapshot().scheduleBase })
  const runs = () => service.snapshot().events.filter((e) => e.topic === 'dream.run')
  send('chat', { text: 'Fact: tea' })
  change('memory.maintain', 'ask')
  change('dreamChats', true)
  send('chat', { text: 'Fact: secret token' })
  send('chat', { text: 'Ordinary chat' })
  assert.equal(runs().length, 0)
  const { result } = send('chat', { text: 'Preference: coffee' })
  assert.equal(runs()[0].metadata.source, result)
  assert.equal(runs()[0].metadata.name, 'assimilation')
  const [proposal] = service.app.pending()
  assert.match(proposal.after, /coffee/)
  assert.equal(runs().length, 1)
  send('review', { token: proposal.token, approve: true })
  assert.equal(runs()[0].metadata.name, 'prioritisation')
  assert.equal(runs()[0].metadata.trigger, 'change')
  service.app.drain()
  assert.equal(runs()[0].state, 'done')
})

test('Dreamer limits validate and a reduced memory cap blocks an outstanding proposal', (t) => {
  const { service, send, change } = fixture(t)
  for (const key of ['dreamUserLimit', 'dreamMemoryLimit']) {
    for (const value of [0, 1.5, '123', 65537]) assert.throws(() => change(key, value))
  }
  change('memory.maintain', 'ask')
  change('dreamChats', true)
  send('chat', { text: 'Fact: tea' })
  send('dream', { name: 'assimilation' })
  const [op] = service.app.pending()
  change('dreamMemoryLimit', 10)
  send('review', { token: op.token, approve: true })
  assert.doesNotMatch(service.app.files.read('MEMORY.md', '@memory'), /tea/)
})

test('tool budget validates and persists', (t) => {
  const { service, change } = fixture(t)
  assert.equal(service.app.options().toolBudget, 32)
  for (const value of [0, 1.5, '12', 101]) assert.throws(() => change('toolBudget', value))
  change('toolBudget', 5)
  assert.equal(service.app.options().toolBudget, 5)
})

test('calendar read-ahead horizon validates and persists', (t) => {
  const { service, change } = fixture(t)
  assert.equal(service.app.options().calendarHorizonDays, 90)
  for (const value of [-1, 1.5, '30', 3651]) assert.throws(() => change('calendarHorizonDays', value))
  change('calendarHorizonDays', 0)
  assert.equal(service.app.options().calendarHorizonDays, 0)
  change('calendarHorizonDays', 3650)
  assert.equal(service.app.options().calendarHorizonDays, 3650)
})

test('contact decisions bind the captured address and stay separate from task approvals', (t) => {
  const { send, service } = fixture(t)
  const { result: event } = send('email', input)
  send('email', input)
  send('email', { ...input, from: 'second@EXAMPLE.test' })
  assert.equal(service.snapshot().contactRequests.length, 2)
  const { state } = send('contact', { event, action: 'both', value: 'other@evil.test' })
  assert.deepEqual(state.contacts, ['example.test', input.from])
  assert.deepEqual(state.contactRequests, [])
  assert.equal(state.pending.length, 3)
  assert.throws(() => send('contact', { event, action: 'both' }))
  send('contact', { action: 'remove', value: 'EXAMPLE.TEST' })
  assert.deepEqual(send('email', input).state.contactRequests, [])
  const next = send('email', { ...input, from: 'second@example.test' }).result
  // Unknown actions are refused; spent and expired requests refuse everything.
  assert.throws(() => send('contact', { event: next, action: 'domain' }))
  service.app.bus.expireApprovals(Date.now() + 86401000)
  assert.throws(() => send('contact', { action: 'both', event: next }))
  for (const value of ['a@@example.test', '*.example.test', 'name <a@example.test>', 'a@bad..test'])
    assert.throws(() => send('contact', { action: 'add', value }))
})

test('role usernames are visible with the domain masked and prompt about the domain', (t) => {
  const { send, service } = fixture(t)
  const bus = service.app.bus
  const role = visibleSender(bus, 'No-Reply@Example.test')
  assert.match(role, /^No-Reply@[a-f0-9]{32}$/)
  assert.equal(visibleSender(bus, 'jane@example.test'), undefined)
  // Role mail prompts about the domain, not the username, and the stored
  // sender carries the same domain code.
  const event = send('email', { from: 'No-Reply@Example.test', body: 'Your survey awaits' }).result
  const stored = service.snapshot().events.find((e) => e.id === event).metadata.sender
  assert.equal(stored.split('@')[1], role.split('@')[1])
  const other = send('email', { from: 'jane@example.test', body: 'Hello there' }).result
  assert.deepEqual(
    send('contactRequests', {}).result.map((r) => r.event),
    [other, event]
  )
  // The domain grant on the role request unmasks it for the role username and
  // codes the others; it clears both pending requests for the domain.
  send('contact', { event, action: 'domain' })
  assert.deepEqual(service.snapshot().contacts, ['example.test'])
  assert.deepEqual(service.snapshot().contactRequests, [])
  assert.equal(visibleSender(bus, 'No-Reply@Example.test'), 'No-Reply@example.test')
  assert.match(visibleSender(bus, 'jane@example.test'), /^[a-f0-9]{32}@example\.test$/)
})

test('a wildcard entry admits every username at the domain', (t) => {
  const { send, service } = fixture(t)
  const bus = service.app.bus
  // The tray option stores *@domain and clears the domain's pending request.
  const { result: event } = send('email', { from: 'jane@example.test', body: 'Hello there' })
  send('contact', { event, action: 'all' })
  assert.deepEqual(service.snapshot().contacts, ['*@example.test'])
  assert.deepEqual(service.snapshot().contactRequests, [])
  assert.equal(visibleSender(bus, 'alice@example.test'), 'alice@example.test')
  assert.equal(visibleSender(bus, 'bob@example.test'), 'bob@example.test')
  // A domain grant alone still pseudonymises; the wildcard takes precedence.
  send('contact', { action: 'add', value: 'example.test' })
  assert.equal(visibleSender(bus, 'carol@example.test'), 'carol@example.test')
  send('contact', { action: 'remove', value: '*@example.test' })
  assert.match(visibleSender(bus, 'carol@example.test'), /^[a-f0-9]+@example\.test$/)
  // Once every username is admitted, senders at the domain stop prompting.
  send('contact', { action: 'remove', value: 'example.test' })
  const next = send('email', { from: 'dave@example.test', body: 'Again' }).result
  assert.equal(service.snapshot().contactRequests.length, 1)
  send('contact', { event: next, action: 'all' })
  send('email', { from: 'erin@example.test', body: 'Yet again' })
  assert.deepEqual(service.snapshot().contactRequests, [])
  for (const value of ['*', '*@', '**@example.test', '*@bad..test', '*@a b.test'])
    assert.throws(() => send('contact', { action: 'add', value }))
})

test('the tray grant shares the address and recognises the domain', (t) => {
  const { send, service } = fixture(t)
  const bus = service.app.bus
  // The tray option stores the exact address and its domain and clears the request.
  const { result: event } = send('email', { from: 'jane@example.test', body: 'Hello there' })
  send('contact', { event, action: 'both' })
  assert.deepEqual(service.snapshot().contacts, ['example.test', 'jane@example.test'])
  assert.deepEqual(service.snapshot().contactRequests, [])
  // The address is revealed in full; the domain is recognised, so other
  // usernames there show a stable code and no longer prompt individually.
  assert.equal(visibleSender(bus, 'jane@example.test'), 'jane@example.test')
  assert.match(visibleSender(bus, 'sam@example.test'), /^[a-f0-9]{32}@example\.test$/)
  send('email', { from: 'sam@example.test', body: 'Another sender' })
  assert.deepEqual(service.snapshot().contactRequests, [])
  // The narrow address-only tray grant is gone; a fresh sender is refused it.
  const next = send('email', { from: 'kai@elsewhere.test', body: 'Hello' }).result
  assert.equal(service.snapshot().contactRequests.length, 1)
  assert.throws(() => send('contact', { event: next, action: 'address' }))
  // The Settings list still accepts an exact address on its own.
  send('contact', { action: 'add', value: 'lee@single.test' })
  assert.equal(visibleSender(bus, 'lee@single.test'), 'lee@single.test')
  assert.equal(visibleSender(bus, 'kim@single.test'), undefined)
})

test('schedule dates use the selected zone, inclusive ends and calendar days', (t) => {
  const { service, send } = fixture(t)
  const save = (fields) =>
    send('job', {
      base: service.snapshot().jobBase,
      target: '@memory',
      title: 'Check',
      enabled: true,
      time: '01:30',
      timeZone: 'Europe/London',
      ...fields
    })
  assert.throws(() => save({ repeat: 'once', date: '2027-02-29' }))
  assert.throws(() => save({ repeat: 'daily', timeZone: 'Bad/Zone' }))
  assert.throws(() => save({ repeat: 'daily', date: '2027-01-02', endDate: '2027-01-01' }))
  save({ repeat: 'daily', date: '2027-10-30', endDate: '2027-10-31' })
  save({ repeat: 'monthly', date: '2027-10-31' })
  save({ repeat: 'yearly', date: '2027-10-31' })
  const count = (at) => {
    service.schedule(new Date(at))
    return service.snapshot().events.filter((e) => e.topic === 'task.due').length
  }
  assert.equal(count('2027-10-30T00:29Z'), 0)
  assert.equal(count('2027-10-30T00:30Z'), 1)
  assert.equal(count('2027-10-31T00:30Z'), 4)
  assert.equal(count('2027-10-31T01:30Z'), 4)
  assert.equal(count('2027-11-30T08:00Z'), 4)
  assert.equal(count('2027-12-31T08:00Z'), 5)
  assert.equal(count('2028-10-31T08:00Z'), 7)
})

test('owner file moves retain versions, reject stale and unsafe changes and trash the original', (t) => {
  const { service, send } = fixture(t)
  const { files } = service.app
  const id = '@memory'
  const entry = (file) => ({ id, ...files.inventory(id).find((e) => e.file === file) })
  send('folder', { id, file: 'Plans' })
  send('document', { id, file: 'Draft.md' })
  const original = entry('Draft.md')
  send('save', { id, file: 'Draft.md', base: '', after: 'first' })
  assert.throws(() => send('deleteFile', original), /changed/)
  assert.throws(() => send('deleteFile', entry('USER.md')), /protected/)
  assert.throws(() => send('deleteFile', entry('Plans')), /protected/)
  send('document', { id, file: 'Taken.md' })
  for (const destination of [
    '../outside.md',
    'Plans/../../escape.md',
    'Taken.md',
    'TASKS.md',
    'Plans',
    'missing/file.md'
  ]) {
    assert.throws(() => send('moveFile', { ...entry('Draft.md'), destination }))
  }
  const file = 'Plans/Outline.md'
  send('moveFile', { ...entry('Draft.md'), destination: file })
  assert.equal(files.exists('Draft.md', id), false)
  assert.equal(files.read(file, id), 'first')
  assert.equal(send('history', { id, file })[0].after, 'first')
  send('deleteFile', entry(file))
  assert.equal(files.exists(file, id), false)
  const { trashId } = JSON.parse(
    service.app.bus.one("SELECT metadata FROM events WHERE topic='owner.relocate' ORDER BY id DESC").metadata
  )
  assert.equal(readFileSync(join(files.root, 'trash', trashId, 'Outline.md'), 'utf8'), 'first')
  send('document', { id, file })
  assert.deepEqual(
    send('history', { id, file }).map((v) => v.after),
    ['']
  )
})

test('folder trash checks descendants, preserves the tree and separates reused paths', (t) => {
  const { service, send } = fixture(t)
  const { files, bus } = service.app
  const id = '@memory'
  const folder = (file) => ({ id, ...files.inventory(id).find((e) => e.file === file) })
  const create = (file) => send('folder', { id, file })
  create('Plans')
  create('Plans/Next')
  const file = 'Plans/Next/Task.md'
  send('document', { id, file })
  const stale = folder('Plans')
  send('save', { id, file, base: '', after: 'private draft' })
  assert.throws(() => send('deleteFolder', stale), /changed/)
  assert.throws(() => send('deleteFolder', folder(file)), /protected/)
  assert.throws(() => send('moveFile', { ...folder('Plans'), destination: 'Other' }), /protected/)
  assert.throws(() => send('deleteFolder', { id, file: '../memory' }), /protected/)
  if (!folder('dreamer').file) create('dreamer')
  assert.throws(() => send('deleteFolder', folder('dreamer')), /protected/)
  if (!folder('dreamer/dreams').file) create('dreamer/dreams')
  create('dreamer/dreams/archive')
  assert.throws(() => send('deleteFolder', folder('dreamer/dreams/archive')), /protected/)
  send('deleteFolder', folder('Plans'))
  const { trashId } = JSON.parse(
    bus.one("SELECT metadata FROM events WHERE topic='owner.relocate' ORDER BY id DESC").metadata
  )
  assert.equal(readFileSync(join(files.root, 'trash', trashId, file), 'utf8'), 'private draft')
  assert.equal(folder('Plans').file, undefined)
  create('Plans')
  create('Plans/Next')
  send('document', { id, file })
  assert.deepEqual(
    send('history', { id, file }).map((v) => v.after),
    ['']
  )
})

test('chat uses the Settings group for model calls and local tool names', () => {
  for (const name of ['ls', 'grep', 'read', 'find', 'bash', 'write', 'edit', 'workspace.write'])
    assert.equal(toolGroup(name), 'workspace')
  for (const name of ['search_inputs', 'ask', 'create_task', 'capture_observation', 'projects.add_task'])
    assert.equal(toolGroup(name), 'proposer')
  assert.equal(toolLabel('capture_observation'), 'memory.note (capture_observation)')
  assert.equal(toolLabel('memory_note'), 'memory.note (memory_note)')
  assert.equal(toolGroup('email_send'), 'mail')
  assert.equal(toolGroup('calendar.create'), 'calendar')
  assert.equal(toolGroup('files_create'), 'watcher')
  assert.equal(toolGroup('folders.create'), 'watcher')
})

test('Proposer, Dreamer and PA share only eligible SMTP destinations', () => {
  const mail = { type: 'mail', enabled: true, smtp: 'smtp.example.test' }
  const connections = capabilities({
    files: {
      connections: () => [
        { ...mail, id: 'ask' },
        { ...mail, id: 'allow', 'email.send': 'allow' },
        { ...mail, id: 'disabled', enabled: false },
        { ...mail, id: 'incoming', smtp: '' },
        { ...mail, id: 'off', 'email.send': 'off' }
      ]
    }
  })
  for (const actor of ['proposer', 'dream', 'pa']) {
    const tools = actionTools({ actor, connections, projects: ['@memory'], options: {} })
    const send = tools.find((t) => t.function.name === 'email_send')
    assert.deepEqual(send.function.parameters.properties.connection.enum, ['ask', 'allow'])
  }
})
