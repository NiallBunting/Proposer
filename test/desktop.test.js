import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Desktop } from '../src/desktop.js'
import { reader } from '../src/reader.js'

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
  assert.equal(event.steps.filter((s) => s.valid).length, 4)
  assert.doesNotMatch(JSON.stringify(state), /test@example.test/)
  assert.equal(send('raw', { id: event.id }).body, input.body)
  change('email', false)
  assert.throws(() => send('email', input))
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
  assert.equal(service.app.files.tasks('inbox').length, 1)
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
  change('daily', true)
  assert.equal(service.schedule(new Date('2026-12-13T07:00:00Z')), false)
  assert.equal(service.schedule(new Date('2026-12-13T08:00:00Z')), true)
  assert.equal(service.schedule(new Date('2026-12-13T10:00:00Z')), false)
  assert.equal(service.snapshot().pending[0].call.open, 1)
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

test('dreamer checkpoints only explicit owner declarations and preserves corrections and attribution', (t) => {
  const { send, change, service } = fixture(t)
  const app = service.app
  send('chat', { text: 'Fact: Prefer tea' })
  send('chat', { text: 'Our last invoice was paid' })
  send('chat', { text: 'Fact: password is private' })
  send('dream', { name: 'assimilation' })
  assert.equal(app.pending().length, 0)
  change('dreamChats', true)
  send('dream', { name: 'assimilation' })
  const [op] = app.pending()
  assert.equal(op.call.tool, 'memory.maintain')
  assert.match(op.after, /Prefer tea.*owner chat/)
  assert.doesNotMatch(op.after, /invoice|private/)
  assert.equal(app.files.read('PROFILE.md', '@memory'), '')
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
  assert.match(app.files.read('PROFILE.md', '@memory'), /Prefer tea/)
})
test('dream schedules are opt-in, weekday-aware, once per local day and can also run on demand', (t) => {
  const { send, service } = fixture(t)
  const now = new Date(2026, 11, 14, 1, 20)
  assert.equal(service.schedule(now), false)
  const base = service.snapshot().scheduleBase
  send('schedule', { name: 'anticipation', base, days: [1], time: '01:20', enabled: true })
  assert.throws(() =>
    send('schedule', { name: 'anticipation', base, days: [1], time: '00:00', enabled: true })
  )
  assert.equal(service.schedule(new Date(2026, 11, 14, 1, 19)), false)
  assert.equal(service.schedule(now), true)
  assert.equal(service.schedule(now), false)
  assert.equal(service.schedule(new Date(2026, 11, 15, 1, 20)), false)
  send('dream', { name: 'anticipation' })
  assert.equal(service.snapshot().events.filter((e) => e.topic === 'dream.run').length, 2)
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
  assert.equal(memory.file, 'PROFILE.md')
  send('review', { token: memory.token, approve: true })
  assert.match(a.files.read('PROFILE.md', '@memory'), /prefer mornings.*PA proposal/)
})

test('workspace lists real files, keeps nested text versions and refuses traversal', (t) => {
  const { service, send } = fixture(t)
  const id = 'inbox',
    file = 'Research/Reading list.md'
  assert.deepEqual(service.snapshot().projects[0].entries, [])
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
  const e = send('chat', { text: 'read inbox ' + file }).result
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
  assert.match(send('history', { id: 'inbox', file: 'NOTES.md' })[0].after, /Preserve this/)
  assert.throws(() => change('conversationDays', -1))
})
