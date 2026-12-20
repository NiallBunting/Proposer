import { fileIdentity } from '../src/jobs.js'
import { expire } from '../src/retention.js'
import { inputSearch } from '../src/input-search.js'
import { settings } from '../src/settings.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  realpathSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  rmSync,
  existsSync,
  unlinkSync
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { complete, mailboxIdle, proposerTurn } from '../src/connectors.js'
import { phoneApprovals } from '../src/phone-approvals.js'
import { phoneRequest, phoneUpdates } from '../src/phone.js'
import { Desktop } from '../src/desktop.js'
import { locations } from '../src/storage.js'
import { checkInspection, grantFile, inspectWorkspace } from '../src/workspace-tools.js'
import { Live } from '../src/live.js'
import { mailbox, deliver, endpoint } from '../src/connectors.js'
import { capabilities } from '../src/assistant.js'
import { reviewStatus, timeline } from '../desktop/timeline.js'
import { budget } from '../src/agents.js'
import { chatSystem, triageSystem } from '../src/prompts.js'
import { pendingApproval } from '../src/bus.js'

const fixture = (t, adapters = {}) => {
  const base = mkdtempSync(join(tmpdir(), 'live-test-')),
    home = join(base, 'data'),
    folder = join(base, 'watch')
  mkdirSync(folder)
  const desk = new Desktop(join(home, 'workspace'))
  // Process file changes immediately unless a test opts into the quiet period.
  desk.dispatch('settings', { key: 'watcherDelay', value: 0, base: desk.snapshot().config })
  const live = new Live(
    desk.app,
    home,
    {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s),
      decryptString: (b) => b.toString()
    },
    {
      proposerTurn: (c, k, system, state) => adapters.complete(c, k, system, JSON.stringify(state)),
      ...adapters
    }
  )
  t.after(() => {
    live.stop()
    desk.app.bus.db.close()
    rmSync(base, { recursive: true })
  })
  const add = (value, password) =>
    live.configure({
      base: live.snapshot().connectionBase,
      value: {
        name: 'Test',
        description: 'Accounts payable',
        project: '',
        enabled: true,
        interval: 60,
        ...value
      },
      password
    })
  const watch = { type: 'watcher', path: folder }
  const mail = {
    type: 'mail',
    host: 'example.test',
    port: 993,
    smtpPort: 465,
    user: 'me',
    mailbox: 'INBOX'
  }
  return { base, home, folder, live, desk, add, watch, mail }
}
test('folder polling baselines, detects changes and does not publish names or contents', async (t) => {
  const { folder, live, desk, add, watch } = fixture(t)
  const id = add(watch)
  writeFileSync(join(folder, 'old.txt'), 'private')
  await live.sync(id)
  assert.equal(desk.snapshot().pending.length, 0)
  writeFileSync(join(folder, 'SECRET-invoice.txt'), 'private')
  await live.sync(id)
  await live.sync(id)
  const snapshot = desk.snapshot()
  assert.equal(snapshot.pending.length, 1)
  // The Dreamer persona is a settings value the owner UI needs; it is not source data.
  assert.doesNotMatch(JSON.stringify({ ...snapshot, options: undefined }), /SECRET|private/)
  assert.match(snapshot.pending[0].call.title, /invoice/)
  assert.match(desk.dispatch('raw', { id: snapshot.events[0].id }).body, /SECRET/)
})
test('reader memory question proposes an approval-gated memory note', async (t) => {
  const { desk, add, live } = fixture(t)
  add({ type: 'model', provider: 'jev', url: 'https://brain.test/v1', model: 'brain' })
  desk.dispatch('settings', { key: 'memory.note', value: 'allow', base: desk.snapshot().config })
  const id = desk.app.receive({
    id: 'mem-1',
    from: 'kim@example.test',
    body: 'Remember the lake cabin code 4417.'
  })
  desk.app.drain()
  assert.doesNotMatch(JSON.stringify(live.b.trace(id)), /4417/)
  const [op] = desk.app.pending()
  assert.equal(op.call.tool, 'memory.note')
  assert.match(op.call.path, /^emailtool\/source\/[0-9a-f]{32}\/[0-9a-f]{32}\/[\dT-]+\.md$/)
  assert.match(op.call.body, /lake cabin code 4417/)
  assert.equal(await desk.app.review(op.token, true), 'executed')
  assert.match(readFileSync(join(desk.app.files.root, 'memory', op.call.path), 'utf8'), /4417/)
})
test('a memory note and a task have separate approvals and the reviewer sees only the task', async (t) => {
  const prompts = []
  const { desk, add, live } = fixture(t, {
    jevChoice: async (c, k, prompt) => {
      prompts.push(prompt)
      return 'review'
    }
  })
  add({ type: 'model', provider: 'jev', url: 'https://brain.test/v1', model: 'brain' })
  const id = desk.app.receive({
    id: 'both',
    from: 'kim@example.test',
    body: 'Remember the invoice due tomorrow SECRET.'
  })
  desk.app.drain()
  await live.evaluate()
  assert.equal(live.b.trace(id).event.state, 'done')
  assert.equal(prompts.length, 1)
  assert.doesNotMatch(JSON.stringify([prompts, live.b.trace(id)]), /SECRET/)
  const ops = desk.app.pending()
  assert.equal(ops.length, 2)
  desk.app.review(ops.find((op) => op.call.tool === 'projects.create_task').token, false)
  desk.dispatch('settings', { key: 'eventDays', value: 1, base: desk.snapshot().config })
  desk.cleanup(new Date(Date.now() + 3 * 86400000))
  assert.equal(desk.app.pending()[0].call.tool, 'memory.note')
})
test('the deterministic local memory note stays exempt from the one-approval slot', async (t) => {
  const { desk, add, live } = fixture(t, { jevChoice: async () => 'review' })
  add({ type: 'model', provider: 'jev', url: 'https://brain.test/v1', model: 'brain' })
  const id = desk.app.receive({
    id: 'mem-slot',
    from: 'kim@example.test',
    body: 'Remember the invoice due tomorrow.'
  })
  desk.app.drain()
  await live.evaluate()
  const ops = desk.app.pending()
  assert.equal(ops.length, 2)
  const task = ops.find((op) => op.call.tool === 'projects.create_task')
  const noteOp = ops.find((op) => op.call.tool === 'memory.note')
  assert.ok(task && noteOp)
  // The simultaneous note keeps its own memory.requested event.
  assert.equal(live.b.one('SELECT topic FROM events WHERE id=?', noteOp.event).topic, 'memory.requested')
  assert.ok(pendingApproval(live.b, id))
  desk.app.review(task.token, true)
  // With the task resolved, the exempt note alone keeps the gate clear.
  assert.equal(pendingApproval(live.b, id), false)
  assert.equal(desk.app.pending()[0].call.tool, 'memory.note')
})
test('native watch accelerates nested folder changes', async (t) => {
  const { folder, live, desk, add, watch } = fixture(t)
  const id = add(watch)
  await live.sync(id)
  mkdirSync(join(folder, 'nested'))
  const until = async (fn) => {
    for (let i = 0; i < 40 && !(await fn()); i++) await new Promise((r) => setTimeout(r, 100))
    return fn()
  }
  writeFileSync(join(folder, 'nested', 'invoice.txt'), 'x')
  const invoice = () => desk.app.pending().find((o) => /invoice/.test(o.call.title))
  let notified = 0
  live.notify = () => notified++
  assert.ok(await until(() => invoice()))
  assert.ok(notified > 0)
  assert.equal(desk.dispatch('raw', { id: invoice().event }).body, 'nested/invoice.txt')
})
test('one content change kicks off once regardless of inode or mtime jitter', async (t) => {
  const { folder, live, desk, add, watch } = fixture(t)
  const id = add(watch)
  await live.sync(id)
  const until = async (fn) => {
    for (let i = 0; i < 40 && !(await fn()); i++) await new Promise((r) => setTimeout(r, 100))
    return fn()
  }
  writeFileSync(join(folder, 'note.txt'), 'invoice for september')
  await live.sync(id)
  assert.ok(await until(() => desk.app.pending().length === 1))
  // Same content rewritten through a new inode: no second kickoff.
  unlinkSync(join(folder, 'note.txt'))
  writeFileSync(join(folder, 'note.txt'), 'invoice for september')
  await live.sync(id)
  await new Promise((r) => setTimeout(r, 400))
  assert.equal(desk.app.pending().length, 1)
  writeFileSync(join(folder, 'note.txt'), 'invoice changed again')
  await live.sync(id)
  assert.ok(await until(() => desk.app.pending().length === 2))
})
test('watcher bursts beyond the limit are baselined without approvals', async (t) => {
  const { folder, live, desk, add, watch } = fixture(t)
  const id = add(watch)
  await live.sync(id)
  for (let i = 0; i < 26; i++) writeFileSync(join(folder, `burst-${i}.txt`), 'x')
  assert.match(await live.sync(id), /as baseline/)
  assert.equal(desk.app.pending().length, 0)
  writeFileSync(join(folder, 'quiet.txt'), 'x')
  assert.match(await live.sync(id), /1 input\(s\) checked/)
  assert.equal(desk.app.pending().length, 0)
  assert.match(JSON.stringify(desk.snapshot().events), /No specific topic/)
})
test('watcher changes wait a visible quiet period before processing', async (t) => {
  const { folder, live, desk, add, watch } = fixture(t)
  desk.dispatch('settings', { key: 'watcherDelay', value: 1, base: desk.snapshot().config })
  const id = add(watch)
  await live.sync(id)
  writeFileSync(join(folder, 'invoice.txt'), 'private')
  assert.match(await live.sync(id), /Waiting · 1 input\(s\) detected/)
  const waiting = () => live.snapshot().status.find((s) => s.id === id)
  assert.ok(waiting().deadline > Date.now())
  assert.equal(waiting().note, '1 input(s) detected')
  assert.equal(desk.app.pending().length, 0)
  const files = () => desk.snapshot().events.filter((e) => e.topic === 'file.changed')
  const [event] = files()
  assert.equal(event.state, 'waiting')
  assert.doesNotMatch(JSON.stringify(event), /invoice.txt|private/)
  assert.equal(desk.dispatch('trace', { id: event.id }).signals, null)
  assert.deepEqual(
    timeline(event).map((row) => row.label),
    ['Waiting']
  )
  const until = async (fn) => {
    for (let i = 0; i < 40 && !(await fn()); i++) await new Promise((r) => setTimeout(r, 100))
    return fn()
  }
  // The armed timer syncs when the countdown ends and batches the change.
  assert.ok(await until(() => desk.app.pending().length === 1))
  assert.equal(waiting().deadline, null)
  assert.deepEqual(
    files().map((e) => e.id),
    [event.id]
  )
  assert.equal(desk.app.pending()[0].event, event.id)
  const watcher = timeline(files()[0]).filter((row) => row.role === 'Watcher')
  assert.equal(watcher.length, 1)
  // The commit journals how long the input waited.
  const waited = desk.dispatch('trace', { id: event.id }).steps.find((s) => s.state === 'waited')
  assert.ok(Number.isInteger(waited?.secs))
  assert.match(watcher[0].label, /^Waited \d+ second/)
})
test('repeated writes retain the waiting event and a reverted addition closes it', async (t) => {
  const { folder, live, desk, add, watch } = fixture(t)
  desk.dispatch('settings', { key: 'watcherDelay', value: 60, base: desk.snapshot().config })
  const id = add(watch)
  await live.sync(id)
  const file = join(folder, 'invoice.txt')
  writeFileSync(file, 'first')
  await live.sync(id)
  const events = () => desk.snapshot().events.filter((e) => e.topic === 'file.changed')
  const [first] = events()
  writeFileSync(file, 'second version')
  await live.sync(id)
  assert.deepEqual(events(), [first])
  unlinkSync(file)
  await live.sync(id)
  assert.equal(events()[0].state, 'no_action_needed')
  assert.equal(desk.app.pending().length, 0)
})
test('a newer change restarts the watcher countdown', async (t) => {
  const { folder, live, desk, add, watch } = fixture(t)
  desk.dispatch('settings', { key: 'watcherDelay', value: 2, base: desk.snapshot().config })
  const id = add(watch)
  await live.sync(id)
  writeFileSync(join(folder, 'invoice-first.txt'), 'invoice one')
  assert.match(await live.sync(id), /Waiting · 1 input\(s\) detected/)
  const first = live.snapshot().status.find((s) => s.id === id).deadline
  await new Promise((r) => setTimeout(r, 60))
  writeFileSync(join(folder, 'invoice-second.txt'), 'invoice two')
  assert.match(await live.sync(id), /Waiting · 2 input\(s\) detected/)
  const second = live.snapshot().status.find((s) => s.id === id).deadline
  assert.ok(second > first)
  const until = async (fn) => {
    for (let i = 0; i < 60 && !(await fn()); i++) await new Promise((r) => setTimeout(r, 100))
    return fn()
  }
  assert.ok(await until(() => desk.app.pending().length === 2))
})
test('watcher wait accepts whole seconds from 0 to 86400', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'wait-default-'))
  const fresh = new Desktop(join(base, 'workspace'))
  t.after(() => {
    fresh.app.bus.db.close()
    rmSync(base, { recursive: true })
  })
  assert.equal(fresh.app.options().watcherDelay, 120)
  const { desk } = fixture(t)
  const set = (value) =>
    desk.dispatch('settings', { key: 'watcherDelay', value, base: desk.snapshot().config })
  assert.throws(() => set(1.5), /Invalid setting watcherDelay/)
  assert.throws(() => set(-1), /Invalid setting watcherDelay/)
  assert.throws(() => set(86401), /Invalid setting watcherDelay/)
  set(0)
  assert.equal(desk.app.options().watcherDelay, 0)
  set(86400)
  assert.equal(desk.app.options().watcherDelay, 86400)
})
test('an obsolete per-connection wait key cannot override the tool setting', async (t) => {
  const { folder, live, desk, add, watch } = fixture(t, {
    complete: async (c, k, system, prompt) => {
      if (system.includes('dictionary word')) return 'invoice'
      if (c.provider === 'reader') return '4417'
      const state = JSON.parse(prompt)
      return state.history.length ? finish() : askBatch([{ type: 'text', prompt: 'Reference?' }], 'text')
    }
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  add({ type: 'model', url: 'https://reader.test/v1', model: 'reader', provider: 'reader' })
  const id = add(watch)
  // The fixture waits 0 seconds; a key saved by the old per-connection form is ignored.
  const file = live.app.files.path('connections.json', '@config')
  const old = JSON.parse(readFileSync(file, 'utf8')).map((c) => ({ ...c, delay: 5 }))
  writeFileSync(file, JSON.stringify(old))
  await live.sync(id)
  writeFileSync(join(folder, 'invoice.txt'), 'invoice for september')
  assert.match(await live.sync(id), /1 input\(s\) checked/)
  await live.evaluate()
  const event = desk.app.bus.one("SELECT id,state FROM events WHERE topic='file.changed'")
  assert.equal(event.state, 'disclosure')
  const [request] = desk.dispatch('disclosureRequests')
  assert.equal(request.file, realpathSync(join(folder, 'invoice.txt')))
  assert.equal(request.prompt, 'Reference?')
  assert.doesNotMatch(JSON.stringify(request), /4417|invoice for september/)
  assert.equal(request.token, desk.dispatch('trace', { id: event.id }).disclosures[0].token)
  desk.dispatch('disclose', { id: event.id, token: request.token, approve: false })
  assert.deepEqual(desk.dispatch('disclosureRequests'), [])
  assert.doesNotMatch(JSON.stringify(desk.snapshot()), /4417|invoice.txt/)
})
test('agent file creation skips only its own revision in a watched folder', async (t) => {
  const { folder, live, add, watch } = fixture(t)
  const id = add({ ...watch, 'files.create': 'allow' })
  await live.sync(id)
  writeFileSync(join(folder, 'other.md'), 'Owner')
  assert.equal(await live.proposeOutput(id, { tool: 'files.create', name: 'new.md', body: 'Agent' }), 'executed')
  await live.sync(id)
  const inputs = live.b.all("SELECT raw FROM quarantine JOIN events ON event=id WHERE topic='file.changed'")
  assert.deepEqual(inputs.map(({ raw }) => JSON.parse(raw).body), ['other.md'])
})

test('approval covers destination and settings, file writes never replace or escape', async (t) => {
  const { folder, home, live, desk, add, watch } = fixture(t)
  const id = add(watch)
  const call = { tool: 'files.create', name: 'hello.md', body: 'approved' }
  await assert.rejects(live.proposeOutput(id, { ...call, name: '../escape.txt' }))
  add({ ...live.find(id), enabled: false })
  await assert.rejects(live.proposeOutput(id, call))
  add({ ...live.find(id), enabled: true })
  assert.equal(await live.proposeOutput(id, call), 'pending')
  assert.ok(!existsSync(join(folder, call.name)))
  const token = desk.app.pending()[0].token
  assert.equal(await live.review(token, true), 'executed')
  await assert.rejects(live.proposeOutput(id, { ...call, body: 'overwrite' }), /new name/)
  await assert.rejects(live.proposeOutput(id, { tool: 'folders.create', name: call.name }), /new name/)
  assert.equal(desk.app.pending().length, 0)
  assert.equal(await live.proposeOutput(id, { ...call, name: 'race.md' }), 'pending')
  writeFileSync(join(folder, 'race.md'), 'other')

  const second = desk.app.pending().find((o) => o.token !== token).token
  assert.equal(await live.review(second, true), 'failed')
  assert.equal(readFileSync(join(folder, 'race.md'), 'utf8'), 'other')
  assert.equal(readFileSync(join(folder, call.name), 'utf8'), 'approved')
  add({ ...live.find(id), 'files.create': 'allow' })
  assert.equal(await live.proposeOutput(id, { ...call, name: 'auto.md' }), 'executed')
  assert.equal(readFileSync(join(folder, 'auto.md'), 'utf8'), 'approved')
  add({ ...live.find(id), 'files.create': 'off' })
  await assert.rejects(live.proposeOutput(id, { ...call, name: 'never.md' }), /off/)
  const link = join(folder, 'linked')
  symlinkSync(home, link)
  await assert.rejects(deliver({ ...watch, path: link }, '', home, call, '1'))
  await assert.rejects(deliver({ ...watch, path: home }, '', home, call, '1'))
})
test('independent mailbox cursors and secret references, historical check always asks', async (t) => {
  const { live, desk, mail, add } = fixture(t, {
    poll: async () => ({
      cursor: { last: 1 },
      records: [{ key: '1/1', from: 'someone@example.test', body: 'invoice due', change: 'received' }]
    })
  })
  const first = add(mail, 'sensitive'),
    second = add({ ...mail, name: 'Other', user: 'second' }, 'another')
  assert.throws(() => add({ ...live.find(first), host: 'other.test' }))
  desk.dispatch('settings', { key: 'projects.create_task', value: 'allow', base: desk.snapshot().config })
  await live.sync(first, 'latest')
  await live.sync(first, 'latest')
  await live.sync(second)
  assert.equal(desk.app.pending().length, 1)
  assert.equal(desk.app.files.tasks().length, 1)
  assert.equal(live.snapshot().status.length, 2)
  assert.doesNotMatch(
    JSON.stringify([
      live.snapshot(),
      { ...desk.snapshot(), options: undefined },
      live.b.all('SELECT * FROM versions')
    ]),
    /sensitive|someone@example.test/
  )
})
test('MIME and UID handling use read only access and skip previous messages', async () => {
  class Client {
    on() {}
    async connect() {}
    async mailboxOpen(name, opts) {
      assert.equal(opts.readOnly, true)
      return { uidValidity: 1n, uidNext: 12, exists: 10 }
    }
    async search() {
      return [9, 11]
    }
    async fetchOne(uid, query, options) {
      assert.equal(uid, '11')
      assert.ok(options.uid && query.source.maxLength)
      return {
        source: Buffer.from(
          'From: Jane <jane@example.com>\r\nTo: niall@niallbunting.com\r\nSubject: Receipt\r\n' +
            'Date: Sun, 13 Apr 2025 10:00:00 +0000\r\n\r\nThanks'
        )
      }
    }
    close() {}
  }
  assert.equal((await mailbox({}, '', null, false, Client)).records.length, 0)
  const { records, cursor } = await mailbox({}, '', { validity: '1', last: 9 }, false, Client)
  assert.equal(records[0].from, 'jane@example.com')
  assert.equal(records[0].to, 'niall@niallbunting.com')
  assert.equal(records[0].subject, 'Receipt')
  assert.equal(records[0].date, '2025-04-13T10:00:00.000Z')
  assert.match(records[0].body, /Receipt\nThanks/)
  assert.equal(cursor.last, 11)
})
const agentSetup = (t, adapters, provider = 'reader') => {
  const f = fixture(t, {
    ...adapters,
    complete: async (c, k, system, prompt) => {
      if (system.includes('dictionary word')) return 'invoice'
      return adapters.complete(c, k, system, prompt)
    }
  })
  const brain = f.add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  f.add({ type: 'model', url: 'https://reader.test/v1', model: 'reader', provider })
  const id = f.desk.app.receive({
    id: 'guard',
    from: 'private@example.test',
    body: 'Invoice SECRET 4417 due Tuesday at noon.'
  })
  f.desk.app.drain()
  return { ...f, id, brain }
}
const askBatch = (questions, name = 'safetype') => {
  if (name === 'text') {
    const [q] = questions
    if (questions.length !== 1 || !['text', 'summary', 'excerpt'].includes(q.type))
      return { name: 'ask', args: { questions } }
    if (q.field === 'note')
      return { name: 'disclosure', args: { reason: 'Owner requested the entire input.' } }
    return { name: 'ask', args: { question: q.prompt } }
  }
  return {
    name,
    args: {
      reason: 'Find the next action.',
      questions,
      ...(name === 'systemone' ? { state: 'Accounts context' } : {})
    }
  }
}
const finish = () => ({ name: 'no_action_needed', args: { reason: 'Nothing actionable.' } })
const proposeInvoice = {
  name: 'create_task',
  args: { reason: 'Payment requested.', project: '@memory', title: 'Review invoice request' }
}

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
      rounds.push(JSON.parse(prompt).roundsLeft)
      return !JSON.parse(prompt).roundsLeft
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
    assert.deepEqual(rounds, [3, 2, 1, 0])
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

test('ten questions per batch and three rounds even on malformed reader responses', async (t) => {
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
        return !JSON.parse(prompt).roundsLeft
          ? finish()
          : askBatch(Array(n).fill({ type: 'date', prompt: 'Payment date?' }))
      }
    })
    await live.evaluate()
    assert.equal(calls.length, n === 10 ? budget * 2 : 0)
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
        return !JSON.parse(prompt).roundsLeft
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

test('after three rounds a final proposal is allowed and a fourth reader call is not', async (t) => {
  const remaining = []
  const { live, desk } = agentSetup(t, {
    complete: async (c, key, system, prompt) => {
      if (c.provider === 'reader')
        return JSON.stringify(JSON.parse(prompt).questions.map((q) => (q.type === 'integer' ? 1 : true)))
      if (system !== triageSystem) return 'review'
      const state = JSON.parse(prompt)
      if (state.roundsLeft === 0) {
        if (state.takenActions?.length) return finish()
        remaining.push(state.roundsLeft)
        return proposeInvoice
      }
      remaining.push(state.roundsLeft)
      return askBatch([{ type: 'integer', min: 0, max: 10, prompt: 'How many invoices?' }])
    }
  })
  await live.evaluate()
  assert.deepEqual(remaining, [3, 2, 1, 0])
  assert.equal(desk.app.pending().length, 1)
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
test('dreamer turns post a tainted model reply and keep the local proposal path', async (t) => {
  const { live, add, desk } = fixture(t, {
    complete: async (c, key, system) => {
      assert.ok(system.startsWith('# Dreamer'))
      assert.ok(system.includes('Operational rules'))
      return { name: 'reply', args: { reason: 'Reviewed', message: 'Dreamer note: profile looks tidy.' } }
    }
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  desk.dispatch('dream', { name: 'anticipation' })
  assert.equal(live.b.one("SELECT state FROM events WHERE topic='dream.run'").state, 'agent')
  await live.evaluate()
  const event = live.b.one("SELECT id FROM events WHERE topic='dream.run'")
  const steps = live.b.trace(event.id).steps
  assert.ok(steps.some((s) => s.reply === 'Dreamer note: profile looks tidy.' && s.tainted))
  assert.ok(steps.some((s) => s.actor === 'dream' && s.outcome))
  assert.equal(live.b.one('SELECT state FROM events WHERE id=?', event.id).state, 'done')
})
test('over-cap memory updates error visibly and force a read-and-condense turn', async (t) => {
  const long = Array.from({ length: 80 }, (_, i) => `- existing fact ${i} <!-- owner chat 1 -->`).join('\n')
  const { live, add, desk, mail } = fixture(t, {
    complete: async (c, key, system) =>
      system.includes('Return ONLY') ? 'condensed facts' : 'Dreamer note.',
    jevChoice: async () => 'review'
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  const id = add(mail, 'pw')
  desk.dispatch('settings', { key: 'dreamChats', value: true, base: desk.snapshot().config })
  writeFileSync(join(live.app.files.root, 'memory', 'MEMORY.md'), long + '\n')
  desk.dispatch('chat', { text: 'Fact: new thing' })
  desk.dispatch('dream', { name: 'assimilation' })
  await live.evaluate()
  const event = live.b.one("SELECT id FROM events WHERE topic='dream.run'")
  const steps = live.b.trace(event.id).steps
  assert.ok(steps.some((s) => s.outcome?.includes('exceeds the 2200-character MEMORY.md cap')))
  assert.equal(desk.app.pending().length, 0)
  assert.equal(live.app.files.read('MEMORY.md', '@memory'), 'condensed facts')
})
function syntheticReview(system) {
  if (system.includes('dictionary word')) return 'invoice'
  if (system === triageSystem) return proposeInvoice
  if (system.includes('one JSON array')) return '[true,"request"]'
}
test('model sees bounded context only, invalid decisions cannot execute', async (t) => {
  let response = 'review',
    prompt
  const { live, add, desk, folder, watch } = fixture(t, {
    complete: async (c, key, system, text) => {
      if (system === triageSystem) return JSON.parse(text).takenActions?.length ? finish() : proposeInvoice
      const reply = syntheticReview(system)
      if (reply) return reply
      prompt = text
      return response
    }
  })
  add({ type: 'model', url: 'https://example.test/v1', model: 'example' })
  const id = add(watch)
  await live.sync(id)
  for (const file of ['secret-invoice.txt', 'secret-order.txt']) {
    writeFileSync(join(folder, file), 'untrusted')
    await live.sync(id)
    await live.evaluate()
    assert.doesNotMatch(prompt, /secret|untrusted/)
    assert.match(prompt, /Accounts payable/)
    response = 'review OTHER'
  }
  assert.equal(desk.app.pending().length, 1)
  assert.equal(live.b.one("SELECT COUNT(*) AS n FROM operations WHERE state='failed'").n, 1)
  assert.throws(() => endpoint('http://example.test'))
})
test('multiple proposals require fresh hashes after owner changes, Allow executes sequentially', (t) => {
  const { desk } = fixture(t)
  const a = desk.app
  for (const id of ['1', '2']) a.receive({ id, from: 'a@example.test', body: 'Please review contract' })
  a.drain()
  const [one, two] = a.pending()
  a.review(one.token, true)
  assert.ok(desk.snapshot().pending[0].stale)
  const next = a.refreshProposal(two.token)
  assert.notEqual(two.token, next.token)
  assert.throws(() => a.review(two.token, true))
  a.review(next.token, true)
  desk.dispatch('settings', { key: 'projects.create_task', value: 'allow', base: desk.snapshot().config })
  for (const id of ['3', '4']) a.receive({ id, from: 'a@example.test', body: 'Delivery confirmed' })
  a.drain()
  assert.equal(a.files.tasks().length, 4)
})
test('migration preserves originals and never overwrites the new workspace', (t) => {
  const { base } = fixture(t)
  const legacy = join(base, 'old')
  mkdirSync(legacy)
  writeFileSync(join(legacy, 'journal.sqlite'), 'old')
  const root = join(base, 'new')
  const { personal } = locations(root, [legacy])
  writeFileSync(join(personal, 'journal.sqlite'), 'new')
  locations(root, [legacy])
  assert.equal(readFileSync(join(personal, 'journal.sqlite'), 'utf8'), 'new')
  assert.equal(readFileSync(join(legacy, 'journal.sqlite'), 'utf8'), 'old')
})

test('PA reads workspace files, separates thread history, requests approval and continues on the result', async (t) => {
  const prompts = []
  const responses = [
    { name: 'read', args: { project: 'other', path: 'NOTES.md', reason: 'Check draft' } },
    { name: 'create_task', args: { project: 'other', title: 'Review the draft', reason: 'Requested' } },
    { name: 'reply', args: { message: 'Task added.', reason: 'Done' } }
  ]
  const { desk, live, add } = fixture(t, {
    proposerTurn: async (c, key, system, state) => {
      prompts.push(structuredClone(state))
      return responses.shift()
    }
  })
  desk.dispatch('create', { title: 'Other' })
  desk.app.save('other', 'NOTES.md', '', 'Workspace evidence')
  desk.dispatch('chat', { text: 'Separate thread private message' })
  const thread = desk.dispatch('thread', { title: 'Editing' }).result
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1', workspace: true })
  await live.chat('Check the draft and create a task', thread)
  assert.doesNotMatch(JSON.stringify(prompts), /Separate thread/)
  assert.equal(prompts[1].workspaceResults[0].result, 'Workspace evidence')
  assert.equal(desk.app.files.tasks().length, 0)
  const [op] = desk.app.pending()
  assert.equal(await live.decision(op.token, true), 'executed')
  assert.equal(prompts[2].previousActivity.at(-1).result, 'executed')
  assert.equal(desk.snapshot().events[0].steps.find((s) => s.reply).reply, 'Task added.')
  assert.equal(desk.app.files.tasks('other').length, 1)
})
test('a phone decision answers before the chat continuation runs', async (t) => {
  const released = Promise.withResolvers()
  const started = Promise.withResolvers()
  const responses = [
    { name: 'create_task', args: { project: 'other', title: 'Review the draft', reason: 'Requested' } },
    { name: 'reply', args: { message: 'Task added.', reason: 'Done' } }
  ]
  const { desk, live, add } = fixture(t, {
    proposerTurn: async () => {
      const response = responses.shift()
      if (response.name === 'reply') {
        started.resolve()
        await released.promise
      }
      return response
    }
  })
  desk.dispatch('create', { title: 'Other' })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1', workspace: true })
  const id = await live.chat('Create a task about the draft')
  const [op] = desk.app.pending()
  assert.equal(op.event, id)
  const { approvals } = await phoneRequest(live, { op: 'workspace' }, true, true)
  const { ref } = approvals.find((a) => a.event === id)
  // The phone view stays locked until the decision answers, so the answer must
  // not wait for the gated continuation.
  let timer
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve('blocked'), 2000)
  })
  const decision = await Promise.race([
    phoneRequest(live, { op: 'decide', ref, action: 'approve' }, true, true),
    timeout
  ])
  clearTimeout(timer)
  assert.deepEqual(decision, { decision: 'executed' })
  assert.equal(desk.app.files.tasks('other').length, 1)
  await started.promise
  released.resolve()
  let reply
  for (let i = 0; i < 100 && !reply; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    reply = desk
      .snapshot()
      .events.flatMap((e) => e.steps)
      .find((s) => s.reply)?.reply
  }
  assert.equal(reply, 'Task added.')
})
test('PA connected outputs wait for approval and cannot read credentials', async (t) => {
  let output
  const { desk, live, add, watch, folder } = fixture(t, { proposerTurn: async () => output })
  const id = add(watch)
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1', workspace: true })
  output = { name: 'read', args: { project: '@config', path: 'connections.json', reason: 'Check settings' } }
  await live.chat('Read the settings')
  assert.equal(desk.app.pending().length, 0)
  output = { name: 'folders_create', args: { reason: 'Create folder', connection: id, name: 'dir' } }
  await live.chat('Create a folder')
  const [folderOp] = desk.app.pending()
  assert.equal(folderOp.call.tool, 'folders.create')
  assert.equal(await live.decision(folderOp.token, false), 'rejected')
  assert.ok(!existsSync(join(folder, 'dir')))
  output = {
    name: 'files_create',
    args: { reason: 'Create file', connection: id, name: 'file.md', body: 'content' }
  }
  await live.chat('Write a file')
  const [op] = desk.app.pending()
  assert.equal(op.pa, true)
  assert.equal(desk.snapshot().events[0].id, op.event)
  assert.equal(await live.decision(op.token, false), 'rejected')
  assert.ok(!existsSync(join(folder, 'file.md')))
  await live.chat('Write a file')
  await live.decision(desk.app.pending()[0].token, true)
  assert.equal(readFileSync(join(folder, 'file.md'), 'utf8'), 'content')
})

test('PA keeps the reply when widget and notification permissions change during generation', async (t) => {
  const { desk, live, add } = fixture(t, {
    proposerTurn: async () => {
      for (const key of ['notify.draw', 'widgetScript', 'notify.user'])
        desk.dispatch('settings', { key, value: 'allow', base: desk.snapshot().config })
      return { name: 'reply', args: { message: 'Still here.', reason: 'Done' } }
    }
  })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1', workspace: true })
  const id = await live.chat('Are you there?')
  assert.equal(live.b.trace(id).steps.at(-1).reply, 'Still here.')
})

test('PA uses a newly required inspection approval before reading', async (t) => {
  const { desk, live, add } = fixture(t, {
    proposerTurn: async () => {
      desk.dispatch('settings', { key: 'workspaceRead', value: 'ask', base: desk.snapshot().config })
      return { name: 'read', args: { project: '@memory', path: 'USER.md', reason: 'Check' } }
    }
  })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1', workspace: true })
  const id = await live.chat('Check my file')
  assert.equal(desk.app.pending()[0].call.tool, 'read')
  assert.ok(!live.b.trace(id).steps.some((s) => s.outcome === 'read completed'))
})

test('Proposer drops a newly disabled tool and continues with the updated offer', async (t) => {
  let turns = 0
  const { desk, live, id } = agentSetup(t, {
    proposerTurn: async (model, key, system, state, tools) => {
      if (++turns === 1) {
        desk.dispatch('settings', { key: 'projects.create_task', value: 'off', base: desk.snapshot().config })
        return { name: 'create_task', args: { project: '@memory', title: 'Review invoice', reason: 'Due' } }
      }
      assert.ok(!tools.some((tool) => tool.function.name === 'create_task'))
      return finish()
    }
  })
  await live.evaluate()
  assert.equal(turns, 2)
  assert.equal(live.b.trace(id).event.state, 'no_action_needed')
  assert.equal(desk.app.pending().length, 0)
  assert.equal(desk.app.files.tasks().length, 0)
})

test('revoking PA workspace access blocks a previously proposed write', async (t) => {
  const { desk, live, add } = fixture(t, {
    proposerTurn: async () => ({
      name: 'create_task',
      args: { reason: 'Add it', project: '@memory', title: 'Example' }
    })
  })
  const model = add({
    type: 'model',
    model: 'chat',
    url: 'https://example.test/v1',
    workspace: true
  })
  await live.chat('Add example')
  const [op] = desk.app.pending()
  add({ ...live.find(model), enabled: false })
  assert.equal(await live.decision(op.token, true), 'blocked')
  assert.equal(desk.app.files.tasks().length, 0)
})

test('review model only sees permitted options and cannot inject JSON or bypass revocation', async (t) => {
  let calls = 0,
    wire = 'review'
  const { desk, live, add } = fixture(t, {
    complete: async (c, k, system, prompt) => {
      if (system === triageSystem) return JSON.parse(prompt).takenActions?.length ? finish() : proposeInvoice
      const reply = syntheticReview(system)
      if (reply) return reply
      calls++
      assert.deepEqual(JSON.parse(prompt).options, ['review', 'skip'])
      if (wire === 'review') set('off')
      return wire
    }
  })
  add({ type: 'model', model: 'test', url: 'https://example.test/v1' })
  const set = (value) =>
    desk.dispatch('settings', { key: 'projects.create_task', value, base: desk.snapshot().config })
  const receive = () => desk.dispatch('email', { body: 'flight confirmed', from: 'mail@example.test' }).result
  const first = receive()
  set('off')
  await live.evaluate()
  assert.equal(calls, 0)
  assert.equal(desk.app.bus.one('SELECT state FROM operations WHERE event=?', first), undefined)
  set('allow')
  for (wire of ['{"choice":"review","call":{}}', 'review ', 'review']) {
    const id = receive()
    await live.evaluate()
    assert.equal(
      desk.app.bus.one('SELECT state FROM operations WHERE event=?', id).state,
      wire === 'review' ? 'blocked' : 'failed'
    )
  }
  assert.equal(desk.app.files.tasks().length, 0)
})
test('PA requires a fresh tool offer after enabling a task and still asks for model drafts', async (t) => {
  const offers = []
  const { desk, live, add } = fixture(t, {
    proposerTurn: async (model, key, system, state, tools) => {
      offers.push(tools.some((tool) => tool.function.name === 'create_task'))
      if (offers.length === 1) set('allow')
      return { name: 'create_task', args: { reason: 'Draft', title: 'Check terms', project: '@memory' } }
    }
  })
  const set = (value) =>
    desk.dispatch('settings', { key: 'projects.create_task', value, base: desk.snapshot().config })
  add({ type: 'model', model: 'test', url: 'https://example.test/v1', workspace: true })
  set('off')
  await live.chat('Add a task to check terms')
  assert.deepEqual(offers, [false, true])
  assert.equal(desk.app.pending().length, 1)
  assert.equal(desk.app.files.tasks().length, 0)
})

test('a model can only draft an external output; Ask stages it for review', async (t) => {
  let response,
    deliveries = 0
  const { desk, live, watch, add } = fixture(t, {
    proposerTurn: async () => response,
    deliver: async () => {
      deliveries++
    }
  })
  const connection = add(watch)
  add({ type: 'model', model: 'test', url: 'https://example.test/v1', workspace: true })
  const payload = {
    name: 'files_create',
    args: { reason: 'Draft', connection, name: 'draft.md', body: 'text' }
  }
  response = { ...payload, name: 'files.create' }
  await live.chat('Write a file')
  assert.equal(desk.app.pending().length, 0)
  response = payload
  await live.chat('Write a file')
  assert.equal(deliveries, 0)
  assert.equal(desk.app.pending().length, 1)
})

test('regular PA and Jev review keep prompts, roles and credentials separate', async (t) => {
  const calls = []
  let choice = 'review'
  const { live, add, desk, watch, folder } = fixture(t, {
    complete: async (c, key, system) => syntheticReview(system),
    proposerTurn: async (c, key, system, state, tools) => {
      if (state.worker !== 'chat.received')
        return state.takenActions?.length ? finish() : syntheticReview(system)
      assert.ok(tools.some((t) => t.function.name === 'reply'))
      calls.push([c.model, key, state.input])
      return { name: 'reply', args: { message: 'Hello back', reason: 'Greeting' } }
    },
    jevChoice: async (c, key, state) => {
      calls.push([c.model, key, state])
      return choice
    }
  })
  const regular = { type: 'model', url: 'https://example.test/v1', model: 'ordinary' }
  const jev = { ...regular, provider: 'jev', model: 'decision' }
  assert.throws(() => add({ ...jev, workspace: true }), /review only/)
  add(regular, 'chat-key')
  add(jev, 'choice-key')
  assert.throws(() => add(regular), /Pause the other/)
  const event = await live.chat('private greeting')
  assert.equal(live.b.trace(event).steps.at(-1).reply, 'Hello back')
  await live.chat('tasks')
  assert.deepEqual(calls, [['ordinary', 'chat-key', 'private greeting']])
  const id = add(watch)
  await live.sync(id)
  for (const [i, result] of ['review', 'skip', 'review OTHER', { choice: 'review' }].entries()) {
    choice = result
    writeFileSync(join(folder, 'private-invoice-' + i + '.txt'), 'secret')
    await live.sync(id)
    await live.evaluate()
    const [model, key, state] = calls[i + 1]
    assert.deepEqual([model, key], ['decision', 'choice-key'])
    assert.doesNotMatch(JSON.stringify(state), /private|secret/)
    assert.deepEqual(state.options, ['review', 'skip'])
    assert.equal(
      live.b.one('SELECT state FROM operations ORDER BY event DESC LIMIT 1').state,
      ['pending', 'skipped', 'failed', 'failed'][i]
    )
  }
  assert.equal(desk.app.pending().length, 1)
})

test('PA rebuilds context once after a settings change and retains the original message', async (t) => {
  let calls = 0
  const { desk, live, add } = fixture(t, {
    proposerTurn: async (model, key, system, state) => {
      if (++calls === 1)
        desk.dispatch('settings', { key: 'toolBudget', value: 18, base: desk.snapshot().config })
      return { name: 'reply', args: { reason: 'Done', message: state.input + ' ' + calls } }
    }
  })
  add({ type: 'model', url: 'https://example.test/v1', model: 'ordinary' })
  const id = await live.chat('Please check')
  assert.equal(live.b.trace(id).steps.at(-1).reply, 'Please check 2')
  assert.equal(calls, 2)
  await assert.rejects(live.retryChat(id), /cannot be retried/)
})

test('Continue retries an interrupted older PA message once in its own thread', async (t) => {
  let calls = 0
  const { desk, live, add } = fixture(t, {
    proposerTurn: async (model, key, system, state) => {
      if (++calls <= 2)
        desk.dispatch('settings', { key: 'toolBudget', value: 18 + calls, base: desk.snapshot().config })
      return { name: 'reply', args: { reason: 'Done', message: state.input } }
    }
  })
  add({ type: 'model', url: 'https://example.test/v1', model: 'ordinary' })
  const thread = desk.dispatch('thread', { title: 'Check' }).result
  const id = await live.chat('Original question', thread)
  assert.equal(calls, 2)
  const interrupted = () => desk.snapshot().events.find((e) => e.id === id)
  assert.ok(interrupted().canRetryChat)
  await live.chat('Later question', thread)
  const next = await live.retryChat(id)
  assert.equal(JSON.parse(live.b.trace(next).event.metadata).thread, thread)
  assert.equal(live.b.trace(next).steps.at(-1).reply, 'Original question')
  assert.ok(!interrupted().canRetryChat)
  await assert.rejects(live.retryChat(id), /cannot be retried/)
})

test('Continue does not replay a failed chat with a recorded command or staged operation', async (t) => {
  const { desk, live, add } = fixture(t, {
    proposerTurn: async () => {
      throw Error('HTTP 503')
    }
  })
  add({ type: 'model', url: 'https://example.test/v1', model: 'ordinary' })
  for (const command of [true, false]) {
    const id = await live.chat('Check work')
    if (command) live.b.log(id, { actor: 'workspace', outcome: 'Running approved bash' })
    else live.b.run("INSERT INTO operations VALUES(?,?,'pa',?,'executed',1)", 'test', id, '{}')
    live.b.log(id, { actor: 'pa', error: 'HTTP 503' })
    await assert.rejects(live.retryChat(id), /cannot be retried/)
  }
})

test('chat reports model errors without exposing the response body', async (t) => {
  const { live, add } = fixture(t, {
    complete: async () => {
      throw Error('HTTP 404')
    }
  })
  add({ type: 'model', url: 'https://example.test/v1', model: 'ordinary' })
  const turn = await live.chat('Hello')
  assert.match(live.b.trace(turn).steps.at(-1).reply, /model ID/)
})
test('mail idle stream pushes exists updates and stops cleanly on abort', async (t) => {
  let client,
    updates = 0
  class FakeClient {
    constructor() {
      client = this
      this.handlers = {}
    }
    on(name, cb) {
      ;(this.handlers[name] ||= []).push(cb)
    }
    off(name, cb) {
      this.handlers[name] = (this.handlers[name] || []).filter((x) => x !== cb)
    }
    emit(name) {
      for (const cb of this.handlers[name] || []) cb()
    }
    async connect() {}
    async mailboxOpen() {
      return {}
    }
    async idle() {
      return new Promise((resolve) => {
        this.resolveIdle = resolve
      })
    }
    async logout() {
      this.resolveIdle?.()
    }
    get usable() {
      return true
    }
  }
  const controller = new AbortController()
  const done = mailboxIdle(
    { host: 'h', port: 993, user: 'u', mailbox: 'INBOX' },
    '',
    () => updates++,
    controller.signal,
    FakeClient
  )
  await new Promise((r) => setTimeout(r, 50))
  client.emit('exists')
  assert.equal(updates, 1)
  controller.abort()
  await done
  assert.equal(updates, 1)
})
test('streaming complete reports timing and usage', async (t) => {
  const server = createServer((req, res) => {
    req.resume()
    req.on('end', async () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const chunk = (o) => `data: ${JSON.stringify(o)}\n\n`
      res.write(chunk({ choices: [{ delta: { content: 'Hel' } }] }))
      await new Promise((r) => setTimeout(r, 30))
      res.write(chunk({ choices: [{ delta: { content: 'lo' }, finish_reason: 'stop' }] }))
      await new Promise((r) => setTimeout(r, 30))
      res.write(chunk({ usage: { prompt_tokens: 12, completion_tokens: 2 } }))
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const stats = {}
  try {
    const reply = await complete(
      { type: 'model', url: `http://127.0.0.1:${server.address().port}/v1`, model: 'm' },
      '',
      'sys',
      'prompt',
      stats
    )
    assert.equal(reply, 'Hello')
    assert.ok(stats.ms > 0 && stats.ttftMs > 0 && stats.ttftMs <= stats.ms)
    assert.equal(stats.usage.completion_tokens, 2)
  } finally {
    server.close()
  }
})
test('PA replies carry model timing into the trace', async (t) => {
  const { desk, live, add } = fixture(t, {
    proposerTurn: async (c, key, system, state, tools, stats) => {
      stats.ms = 1200
      stats.ttftMs = 400
      stats.usage = { prompt_tokens: 80, completion_tokens: 24 }
      return { name: 'reply', args: { message: 'Done.', reason: 'Done' } }
    }
  })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1', workspace: true })
  const turn = await live.chat('hello')
  const step = live.b.trace(turn).steps.find((s) => s.reply)
  assert.equal(step.ms, 1200)
  assert.equal(step.ttft, 400)
  assert.equal(step.in, 80)
  assert.equal(step.out, 24)
})

test('one regular model uses isolated chats, batches questions and waits for a file summary decision', async (t) => {
  for (const approve of [true, false]) {
    const proposer = [],
      reader = []
    const summary = 'The renewal needs a price check by Friday.'
    const { desk, live, add, folder, watch } = fixture(t, {
      complete: async (c, k, system, prompt) => {
        const state = JSON.parse(prompt)
        if (system.includes('dictionary word')) {
          reader.push(state)
          return 'file'
        }
        if (state.question) {
          reader.push(state)
          return summary
        }
        proposer.push(state)
        if (!state.history.length) return askBatch([{ type: 'summary', prompt: 'What changed?' }], 'text')
        if (state.history[0].some((x) => x.answer === summary))
          return state.takenActions?.length
            ? finish()
            : {
                name: 'create_task',
                args: {
                  reason: 'Check prices',
                  title: 'Compare renewal prices by Friday',
                  project: '@memory'
                }
              }
        return finish()
      }
    })
    const model = add({ type: 'model', url: 'https://shared.test/v1', model: 'one' })
    assert.ok(live.find(model).workspace)
    desk.dispatch('settings', { key: 'projects.create_task', value: 'allow', base: desk.snapshot().config })
    const source = add(watch)
    const path = join(realpathSync(folder), 'Inbox.md')
    const context = 'PRIVATE-HEADER\n1\n2\n3\n4\n'
    writeFileSync(path, context + 'old line\n')
    await live.sync(source)
    const content = context + 'new private line\n'
    writeFileSync(path, content)
    await live.sync(source)
    await live.evaluate()
    const event = desk.snapshot().events.find((e) => e.topic === 'file.changed')
    const raw = desk.dispatch('raw', { id: event.id })
    assert.equal(raw.path, path)
    assert.ok(Date.parse(raw.modified))
    assert.match(raw.diff, /-old line\n\+new private line/)
    assert.equal(raw.content, content)
    assert.equal(reader.length, 2)
    for (const request of reader) {
      const input = request.text
      assert.equal(input.file, content)
      assert.equal(input.diff, raw.diff)
      assert.equal(request.history, undefined)
      assert.equal(request.tools, undefined)
    }
    assert.equal(reader[1].question, 'What changed?')
    assert.equal(proposer.length, 1)
    const requestContext = event.steps.find((s) => s.proposerRequest).inputContext
    assert.equal(requestContext.source, 'file change')
    assert.equal(requestContext.description, proposer[0].description)
    assert.deepEqual(requestContext.documents, Object.keys(proposer[0].markdown))
    assert.match(raw.key, /^[0-9a-f]{64}$/)
    assert.equal(requestContext.file, proposer[0].file)
    assert.ok(proposer[0].input.includes(requestContext.file))
    assert.ok(!JSON.stringify(proposer).includes(raw.key))
    assert.equal(event.state, 'disclosure')
    assert.doesNotMatch(
      JSON.stringify([desk.snapshot(), proposer, live.b.trace(event.id)]),
      /PRIVATE-HEADER|Inbox.md|new private line|price check/
    )
    const [request] = desk.dispatch('trace', { id: event.id }).disclosures
    assert.equal(request.type, 'text')
    assert.equal(request.excerpt, summary)
    desk.dispatch('disclose', { id: event.id, token: request.token, approve })
    await live.evaluate()
    assert.equal(reader.length, 2)
    // The ask, then the proposal and the finishing turn after it when approved.
    assert.equal(proposer.length, approve ? 3 : 2)
    assert.doesNotMatch(JSON.stringify(proposer), /Inbox.md|PRIVATE-HEADER|new private line/)
    assert.equal(proposer[1].history[0][0].answer, approve ? summary : 'Unknown')
    assert.equal(desk.app.files.tasks().length, 0)
    assert.equal(desk.app.pending().length, Number(approve))
    if (approve) {
      const [task] = desk.app.pending()
      assert.equal(task.call.title, 'Compare renewal prices by Friday')
      assert.equal(desk.app.review(task.token, true), 'executed')
    }
    assert.doesNotMatch(
      live.b.one('SELECT cursor FROM sources WHERE id=?', source).cursor,
      /Inbox.md|PRIVATE/
    )
  }
})

test('text baselines survive a restart and removed files keep their last version', async (t) => {
  const { desk, live, add, folder, watch } = fixture(t)
  const source = add(watch)
  const path = join(realpathSync(folder), 'Notebook.md')
  writeFileSync(path, 'old private line')
  await live.sync(source)
  const reopened = new Desktop(desk.app.files.root)
  const fresh = new Live(reopened.app, live.home, null)
  try {
    writeFileSync(path, 'replacement text')
    await fresh.sync(source)
    const last = () =>
      reopened.dispatch('raw', { id: reopened.snapshot().events.find((e) => e.topic === 'file.changed').id })
    assert.match(last().diff, /-old private line/)
    rmSync(path)
    await fresh.sync(source)
    assert.equal(last().change, 'removed')
    assert.equal(last().path, path)
    assert.match(last().diff, /-replacement text/)
    assert.equal(fresh.b.one('SELECT * FROM file_baseline WHERE source=?', source), undefined)
  } finally {
    fresh.stop()
    reopened.app.bus.db.close()
  }
})

test('watch does not follow links or snapshot binary, hidden or oversized files', async (t) => {
  const { desk, live, add, folder, watch, base } = fixture(t)
  const source = add(watch)
  await live.sync(source)
  const target = join(base, 'outside')
  writeFileSync(target, 'PRIVATE')
  symlinkSync(target, join(folder, 'link'))
  writeFileSync(join(folder, 'blob'), Buffer.from('PRIVATE\0data'))
  writeFileSync(join(folder, '.hidden'), 'PRIVATE')
  writeFileSync(join(folder, 'big'), 'PRIVATE'.repeat(40000))
  await live.sync(source)
  const inputs = desk.snapshot().events.filter((e) => e.topic === 'file.changed')
  assert.equal(inputs.length, 3)
  for (const { id } of inputs) {
    const raw = desk.dispatch('raw', { id })
    assert.ok(raw.unavailable)
    assert.doesNotMatch(JSON.stringify(raw), /PRIVATE/)
  }
})

test('each round repairs only failed slots once and keeps validated answers', async (t) => {
  const turns = [],
    requests = []
  const { live, desk, id } = agentSetup(t, {
    complete: async (c, k, system, prompt) => {
      const state = JSON.parse(prompt)
      if (state.questions) {
        requests.push(state)
        if (state.correction) return '["2026-12-14",99]'
        return '[1,245.00,"PRIVATE INVALID",42,"Unknown","Other"]'
      }
      turns.push(state)
      if (!state.roundsLeft) return finish()
      return askBatch(
        [
          { type: 'integer', min: 0, max: 10 },
          { type: 'decimal', min: 0, max: 500 },
          { type: 'date' },
          { type: 'integer', min: 0, max: 10 },
          { type: 'date' },
          { type: 'date' }
        ].map((q, i) => ({ ...q, prompt: 'Field ' + i }))
      )
    }
  })
  await live.evaluate()
  assert.equal(requests.length, 6)
  assert.deepEqual(
    turns.map((x) => x.roundsLeft),
    [3, 2, 1, 0]
  )
  for (const request of requests.filter((r) => r.correction)) {
    assert.deepEqual(
      request.questions.map((q) => q.prompt),
      ['Field 2', 'Field 3']
    )
    assert.match(request.correction.errors[0].issue, /YYYY-MM-DD/)
    assert.match(request.correction.errors[1].issue, /0 and 10/)
  }
  for (const batch of turns.at(-1).history)
    assert.deepEqual(
      batch.map((x) => x.answer),
      [1, 245, '2026-12-14', 'Unknown', 'Unknown', 'Other']
    )
  const trace = desk.dispatch('trace', { id })
  assert.doesNotMatch(JSON.stringify([trace, turns, requests]), /PRIVATE INVALID/)
  const rows = timeline(trace)
  assert.equal(rows.filter((x) => x.label === 'Correction attempt').length, 3)
  assert.deepEqual(
    rows.filter((x) => x.replies?.length === 2)[0].replies.map((x) => x.index),
    [2, 3]
  )
})

test('each disabled reader tool is omitted and rejected before dispatch', async (t) => {
  const calls = [
    askBatch([{ type: 'text', prompt: 'Reference?' }], 'text'),
    askBatch([{ type: 'text', field: 'note', prompt: 'Whole note?' }], 'text'),
    askBatch([{ type: 'date', prompt: 'When?' }]),
    askBatch([{ type: 'noul', prompt: 'Due?' }], 'systemone')
  ]
  for (const call of calls) {
    let offered,
      requests = 0
    const { live, desk, id } = agentSetup(
      t,
      {
        proposerTurn: async (c, k, system, state, tools) => {
          offered = tools.map((t) => t.function.name)
          return call
        },
        complete: async () => {
          requests++
        },
        jevBatch: async () => {
          requests++
        }
      },
      'reader-jev'
    )
    const key = 'reader.' + call.name
    const set = (value) => desk.dispatch('settings', { key, value, base: desk.snapshot().config })
    assert.equal(desk.app.options()[key], true)
    assert.throws(() => set('off'), /Invalid setting/)
    set(false)
    // A disabled tool is never offered; the unavailability is reported as
    // recoverable guidance and the turn budget stops a fixed retry loop.
    desk.dispatch('settings', { key: 'toolBudget', value: 2, base: desk.snapshot().config })
    await live.evaluate()
    for (const { name } of calls) assert.equal(offered.includes(name), name !== call.name)
    assert.equal(requests, 0)
    assert.equal(live.b.trace(id).event.state, 'done')
    assert.equal(desk.app.pending().length, 0)
    assert.equal(desk.dispatch('trace', { id }).disclosures.length, 0)
  }
})

test('Ask inherits the old Text switch until explicitly changed', () => {
  assert.equal(settings({ 'reader.text': false }, [])['reader.ask'], false)
  assert.equal(settings({ 'reader.text': false, 'reader.ask': true }, [])['reader.ask'], true)
})

test('Ask rejects a whole-source echo and retries only for a focused answer', async (t) => {
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async () => ({ name: 'ask', args: { question: 'Invoice number?' } }),
    complete: async (c, k, system, prompt) => {
      const { correction, text } = JSON.parse(prompt)
      return correction ? '4417' : text
    }
  })
  await live.evaluate()
  assert.equal(desk.dispatch('trace', { id }).disclosures[0].excerpt, '4417')
  assert.doesNotMatch(JSON.stringify(live.b.trace(id)), /SECRET/)
})

test('Ask forwards every question literally, including former shortcuts', async (t) => {
  const questions = ['sender', 'summary: What happened?', 'excerpt: Quote the deadline.']
  const seen = []
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) => ({
      name: 'ask',
      args: { question: questions[state.history.length] }
    }),
    complete: async (c, k, system, prompt) => {
      const request = JSON.parse(prompt)
      seen.push(request.question)
      return 'Reader answer'
    }
  })
  for (const question of questions) {
    await live.evaluate()
    const [item] = desk.dispatch('trace', { id }).disclosures
    assert.equal(item.prompt, question)
    assert.equal(item.excerpt, 'Reader answer')
    desk.dispatch('disclose', { id, token: item.token, approve: false })
  }
  assert.deepEqual(seen, questions)
})

test('ask accepts only a question and never resolves a note field', async (t) => {
  const calls = []
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async (c, k, system, state, tools) => {
      const schema = tools.find((t) => t.function.name === 'ask').function.parameters
      assert.deepEqual(Object.keys(schema.properties), ['question'])
      assert.deepEqual(schema.required, ['question'])
      assert.equal(schema.properties.question.type, 'string')
      assert.equal(schema.additionalProperties, false)
      const question = 'What is the invoice number?'
      return { name: 'ask', args: state.readerValidationError ? { question } : { question, field: 'note' } }
    },
    complete: async (c, k, system, prompt) => {
      calls.push(JSON.parse(prompt))
      return '4417'
    }
  })
  await live.evaluate()
  assert.match(calls[0].sender, /@sender\.invalid$/)
  assert.deepEqual(calls, [
    {
      sender: calls[0].sender,
      question: 'What is the invoice number?',
      text: 'Invoice SECRET 4417 due Tuesday at noon.'
    }
  ])
  assert.equal(desk.dispatch('trace', { id }).disclosures[0].excerpt, '4417')
})

test('ask handles sender and questions while disclosure alone supplies the whole input', async (t) => {
  const turns = [],
    requests = []
  const { live, id, desk } = agentSetup(t, {
    complete: async (c, k, system, prompt) => {
      const state = JSON.parse(prompt)
      if (state.question) {
        requests.push(state)
        if (state.question === 'Who sent it?') return state.sender
        return state.correction ? answer : '   '
      }
      turns.push(state)
      const question = items[state.history.length]
      return question ? askBatch([question], 'text') : finish()
    }
  })
  const answer = '["callback"]\nPlease call "today".'
  const items = [
    { type: 'text', field: 'sender', prompt: 'Who sent it?' },
    { type: 'text', field: 'note', prompt: 'Give me the whole note.' },
    { type: 'text', prompt: 'What does the customer want?' }
  ]
  for (const expected of [
    'private@example.test',
    'From: private@example.test\n\nInvoice SECRET 4417 due Tuesday at noon.',
    answer
  ]) {
    await live.evaluate()
    const trace = desk.dispatch('trace', { id })
    assert.equal(trace.disclosures.length, 1)
    const [{ token, field, excerpt }] = trace.disclosures
    const [request] = desk.dispatch('disclosureRequests')
    assert.equal(request.token, token)
    if (field === 'full') assert.equal(request.reason, 'Owner requested the entire input.')
    assert.doesNotMatch(JSON.stringify(request), /SECRET|callback|private@example.test/)
    assert.equal(excerpt, expected)
    assert.equal(
      timeline(trace).find((x) => x.role === 'Proposer').reason,
      'Ask the reader for a specific answer.'
    )
    assert.doesNotMatch(JSON.stringify([desk.snapshot(), turns, live.b.trace(id)]), /SECRET|callback/)
    desk.dispatch('disclose', { id, token, approve: field !== 'full' })
  }
  await live.evaluate()
  assert.equal(requests.length, 3)
  assert.equal(requests[0].question, 'Who sent it?')
  assert.ok(
    requests
      .slice(1)
      .every((x) => x.question === items[2].prompt && !x.questions && x.text.includes('SECRET'))
  )
  assert.doesNotMatch(JSON.stringify(requests), /private@example/)
  assert.deepEqual(
    turns
      .at(-1)
      .history.flat()
      .map((x) => x.answer),
    ['private@example.test', 'Unknown', answer]
  )
  assert.doesNotMatch(JSON.stringify(turns), /SECRET/)
})

test('an unfinished Jev round becomes a visible gap when review moves on', () => {
  const question = { type: 'noul', prompt: 'Action?' }
  const trace = {
    event: { state: 'agent' },
    steps: [{ decision: 'ask', round: 1, backend: 'systemone', questions: [question, question] }],
    interview: [[{ answer: 'Unknown' }, { answer: 'Unknown' }]]
  }
  assert.match(reviewStatus(trace), /Waiting for Jev/)
  assert.equal(timeline(trace).length, 1)
  trace.steps.push({ proposerRequest: true })
  for (const chat of [true, false]) {
    const warning = timeline(trace, { chat }).find((x) => x.warning)
    assert.match(warning.label, /No reply recorded from Jev/)
    assert.match(warning.note, /Q1, Q2 remained Unknown/)
  }
  trace.steps.splice(
    1,
    0,
    ...[0, 1].map((index) => ({ round: 1, index, question, valid: true, answer: 'Unknown' }))
  )
  assert.equal(
    timeline(trace).some((x) => x.warning),
    false
  )
  trace.event.state = 'disclosure'
  assert.match(reviewStatus(trace), /share or decline/)
})

test('Jev timeouts explain missing answers without storing private errors', async (t) => {
  const { live, id } = agentSetup(
    t,
    {
      complete: async (c, k, system, prompt) =>
        JSON.parse(prompt).history.length
          ? finish()
          : askBatch([{ type: 'noul', prompt: 'Action?' }], 'systemone'),
      jevBatch: async () => {
        throw Object.assign(Error('PRIVATE URL'), { name: 'TimeoutError' })
      }
    },
    'reader-jev'
  )
  await live.evaluate()
  const trace = live.b.trace(id)
  assert.doesNotMatch(JSON.stringify(trace), /PRIVATE URL/)
  assert.match(trace.steps.find((x) => x.batchError).batchError, /timed out/)
  assert.ok(timeline(trace).some((x) => x.note?.includes('Unknown')))
})

test('Jev rejects unknown labels without a conversational retry', async (t) => {
  let calls = 0
  const { live, id } = agentSetup(
    t,
    {
      complete: async (c, k, system, prompt) =>
        JSON.parse(prompt).history.length
          ? finish()
          : askBatch(
              [
                { type: 'choice', options: ['yes', 'no'], prompt: 'Action?' },
                { type: 'noul', prompt: 'Confirmation?' }
              ],
              'systemone'
            ),
      jevBatch: async () => {
        calls++
        return { q0: { choice: 'invalid' }, q1: { noul: 0.4 } }
      }
    },
    'reader-jev'
  )
  await live.evaluate()
  assert.equal(calls, 1)
  assert.equal(live.b.trace(id).steps.filter((s) => s.decision === 'retry').length, 0)
})

test('disclosure shares the reader snapshot without exposing truncated content', async (t) => {
  const hints = [],
    turns = []
  const { desk, live, add } = fixture(t, {
    complete: async (c, k, system, prompt) => {
      const state = JSON.parse(prompt)
      if (system.includes('dictionary word')) {
        hints.push(state)
        return state.correction ? 'renewal' : 'REJECTED HINT'
      }
      turns.push(state)
      return state.history.length
        ? finish()
        : askBatch([{ type: 'text', field: 'note', prompt: 'Show the entire note.' }], 'text')
    }
  })
  add({ type: 'model', model: 'regular', url: 'https://test.example/v1' })
  const body = 'Long note ' + 'x'.repeat(8100) + ' PRIVATE END'
  const id = desk.app.receive({ id: 'long', from: 'me@example.test', body })
  desk.app.drain()
  await live.evaluate()
  const [req] = desk.dispatch('trace', { id }).disclosures
  const snapshot = 'From: me@example.test\n\n' + body.slice(0, 8000)
  assert.equal(req.excerpt, snapshot)
  assert.equal(turns.length, 1)
  assert.doesNotMatch(JSON.stringify([turns, live.b.trace(id), hints]), /REJECTED HINT|PRIVATE END/)
  desk.dispatch('disclose', { id, token: req.token, approve: true })
  await live.evaluate()
  assert.equal(hints.length, 2)
  assert.deepEqual(
    turns.map((x) => x.hint),
    ['renewal', 'renewal']
  )
  assert.equal(turns[1].history[0][0].answer, snapshot)
})

test('proposer sees workspace and a hidden email, and may finish immediately', async (t) => {
  const turns = []
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async (c, key, system, state, tools) => {
      turns.push({ system, state, tools: tools.map((t) => t.function.name) })
      return finish()
    }
  })
  const before = desk.app.files.read('USER.md', '@memory')
  desk.app.save('@memory', 'USER.md', before, 'Prefers morning meetings.')
  desk.dispatch('create', { title: 'Proposer' })
  desk.app.save('proposer', 'PROJECT.md', '# Proposer\n', 'Develop the assistant app.')
  await live.evaluate()
  assert.equal(turns.length, 1)
  const { markdown } = turns[0].state
  assert.match(turns[0].system, /Use capture_observation/)
  assert.match(turns[0].system, /use write to create the file or edit to update it/)
  assert.equal(markdown['Project · proposer/PROJECT.md'], 'Develop the assistant app.')
  assert.ok('Personal memory and general tasks (default) · @memory/PROJECT.md' in markdown)
  assert.doesNotMatch(JSON.stringify(live.b.trace(id)), /Develop the assistant app/)
  assert.deepEqual(turns[0].tools, [
    'safetype',
    'ask',
    'disclosure',
    'search_inputs',
    'capture_observation',
    'create_task',
    'no_action_needed',
    'reply',
    'notify_user',
    'notify_draw',
    'read',
    'ls',
    'find',
    'grep',
    ...(process.platform === 'darwin' ? ['bash'] : []),
    'edit',
    'rm',
    'write',
    'add_task',
    'add_memory',
    'add_note',
    'complete_task',
    'schedule'
  ])
  const trace = live.b.trace(id)
  const request = trace.steps.find((s) => s.proposerRequest)
  assert.equal(request.inputMessage, turns[0].state.input)
  assert.match(request.inputContext.sender, /^[a-f0-9]{32}@[a-f0-9]{32}$/)
  assert.deepEqual(request.inputContext.fields, turns[0].state.fields)
  assert.equal(request.system, turns[0].system)
  assert.deepEqual(request.tools, turns[0].tools)
  assert.doesNotMatch(JSON.stringify(request), /morning meetings|SECRET|private@example/)
  assert.equal(
    timeline(trace).some((r) => r.data?.proposerRequest),
    false
  )
  assert.equal(
    timeline(trace, { chat: true }).some((r) => r.data?.proposerRequest),
    true
  )
  assert.match(turns[0].state.input, /email with privacy-masked sender "[a-f0-9]{32}@[a-f0-9]{32}".*UTC.*invoice/)
  assert.match(turns[0].state.markdown['USER.md'], /morning meetings/)
  assert.doesNotMatch(JSON.stringify(turns), /SECRET|private@example/)
  assert.equal(live.b.trace(id).event.state, 'no_action_needed')
  assert.equal(desk.app.pending().length, 0)
})

test('the project guide follows a configured default while keeping personal memory distinct', async (t) => {
  let guide
  const { live, desk } = agentSetup(t, {
    proposerTurn: async (c, key, system, state) => {
      guide = state.markdown
      return finish()
    }
  })
  desk.dispatch('create', { title: 'Main' })
  desk.dispatch('settings', { key: 'fallback', value: 'main', base: desk.snapshot().config })
  await live.evaluate()
  assert.equal(guide['Project (default) · main/PROJECT.md'], '# Main\n')
  assert.ok('Personal memory and general tasks · @memory/PROJECT.md' in guide)
})

test('memory-only proposer uses the host path and a separate approval even under Allow', async (t) => {
  let names
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async (c, key, system, state, tools) => {
      names = tools.map((t) => t.function.name)
      if (state.takenActions?.length) return finish()
      return {
        name: 'capture_observation',
        args: { reason: 'Lasting preference.', body: 'Prefer quarterly invoices.' }
      }
    }
  })
  for (const [key, value] of [
    ['projects.create_task', 'off'],
    ['memory.note', 'allow']
  ])
    desk.dispatch('settings', { key, value, base: desk.snapshot().config })
  await live.evaluate()
  assert.ok(!names.includes('create_task'))
  const [op] = desk.app.pending()
  assert.equal(op.call.tool, 'memory.note')
  assert.match(op.call.body, /Prefer quarterly invoices/)
  const history = () => timeline(desk.dispatch('trace', { id }))
  assert.deepEqual(history().find((row) => row.data?.decision === 'propose').call, op.call)
  assert.doesNotMatch(JSON.stringify(live.b.trace(id)), /Prefer quarterly invoices/)
  assert.doesNotMatch(JSON.stringify([live.b.trace(id), op.call]), /SECRET|private@example/)
  assert.equal(desk.app.review(op.token, true), 'executed')
  const applied = history().find((row) => row.data?.state === 'executed')
  assert.equal(applied.version.after, op.call.body)
  assert.equal(applied.operation.file, op.call.path)
  assert.equal(history().find((row) => row.data?.state === 'writing').call.body, op.call.body)
})

test('mixed methods, unavailable tools and extra arguments are corrected before dispatch', async (t) => {
  const date = { type: 'date', prompt: 'When?' }
  for (const [call, terminal] of [
    // Correctable reader problems repeat until the budget stops the review.
    [askBatch([date, { type: 'text', prompt: 'Who?' }]), 'done'],
    [{ name: 'disclosure', args: { reason: 'Find detail', question: 'Who?' } }, 'done'],
    [
      {
        name: 'disclosure',
        args: { reason: 'Old request', questions: [{ type: 'summary', prompt: 'What?' }] }
      },
      'done'
    ],
    [askBatch([date], 'text'), 'done'],
    [
      askBatch(
        [
          { type: 'text', prompt: 'Who?' },
          { type: 'summary', prompt: 'What?' }
        ],
        'text'
      ),
      'done'
    ],
    [askBatch([{ type: 'enum', options: ['a', 'b'], prompt: 'Which?' }]), 'done'],
    [askBatch([{ type: 'boolean', prompt: 'Ready?' }]), 'done'],
    // Unoffered tools and malformed terminal calls receive the same
    // recoverable guidance; with the model turning the same call back, the
    // budget stops the review without dispatching anything.
    [askBatch([{ type: 'noul', prompt: 'Ready?' }], 'systemone'), 'done'],
    [{ name: 'no_action_needed', args: { reason: 'Done', body: 'extra' } }, 'done']
  ]) {
    let reads = 0
    const { live, desk, id } = agentSetup(t, {
      proposerTurn: async () => call,
      complete: async () => {
        reads++
        return '[]'
      }
    })
    desk.dispatch('settings', { key: 'toolBudget', value: 2, base: desk.snapshot().config })
    await live.evaluate()
    // Nothing dispatched, queued or staged, whatever the terminal state.
    assert.equal(live.b.trace(id).event.state, terminal)
    assert.equal(reads, 0)
    assert.equal(desk.app.pending().length, 0)
  }
})

test('24-hour disclosure deadline survives restart and resumes with only shared answers', async (t) => {
  const turns = []
  const { live, desk, id } = agentSetup(t, {
    complete: async (c, k, system, prompt) => {
      if (c.provider === 'reader') return turns.length === 1 ? 'shared' : 'withheld'
      if (system !== triageSystem) return 'review'
      turns.push(JSON.parse(prompt))
      if (turns.length <= 2)
        return askBatch([{ type: 'text', prompt: turns.length === 1 ? 'First?' : 'Second?' }], 'text')
      return turns.at(-1).takenActions?.length ? finish() : proposeInvoice
    }
  })
  await live.evaluate()
  const [first] = desk.dispatch('trace', { id }).disclosures
  desk.dispatch('disclose', { id, token: first.token, approve: true })
  await live.evaluate()
  const [second] = desk.dispatch('trace', { id }).disclosures
  const b = live.b
  const { expires } = b.one('SELECT expires FROM approval_deadlines WHERE event=?', id)
  // The earlier sender request has its own deadline and can already be due.
  if (b.one('SELECT 1 FROM contact_requests WHERE event=?', id))
    desk.dispatch('contact', { event: id, action: 'decline' })
  assert.equal(b.expireApprovals(expires * 1000 - 1), false)
  const reopened = new Desktop(desk.app.files.root)
  try {
    assert.equal(reopened.app.bus.expireApprovals(expires * 1000), true)
  } finally {
    reopened.app.bus.db.close()
  }
  assert.throws(() => desk.dispatch('disclose', { id, token: second.token, approve: true }))
  await live.evaluate()
  assert.deepEqual(
    turns[2].history.flat().map((x) => x.answer),
    ['shared', 'Unknown']
  )
  assert.ok(!JSON.stringify(turns[2]).includes('withheld'))
  const [op] = desk.app.pending()
  b.run('UPDATE approval_deadlines SET expires=unixepoch() WHERE event=?', id)
  assert.throws(() => desk.app.review(op.token, true))
  assert.equal(b.one('SELECT state FROM operations WHERE event=?', id).state, 'rejected')
  assert.equal(b.one('SELECT * FROM versions WHERE event=?', id), undefined)
})

test('a timed out proposer turn retries once with the approved answer and unchanged budget', async (t) => {
  const turns = []
  const { live, desk, id } = agentSetup(t, {
    complete: async (c, k, system, prompt) => {
      if (c.provider === 'reader') return '4417'
      if (system !== triageSystem) return 'review'
      turns.push(JSON.parse(prompt))
      if (turns.length === 1) return askBatch([{ type: 'text', prompt: 'Reference?' }], 'text')
      if (turns.length === 2) throw new DOMException('private detail', 'TimeoutError')
      return turns.at(-1).takenActions?.length ? finish() : proposeInvoice
    }
  })
  await live.evaluate()
  const [item] = desk.dispatch('trace', { id }).disclosures
  desk.dispatch('disclose', { id, token: item.token, approve: true })
  await live.evaluate()
  // Ask, the timed-out turn and its retry, the proposal, then the finishing turn.
  assert.equal(turns.length, 4)
  assert.equal(turns[1].history[0][0].answer, '4417')
  assert.deepEqual(turns[2], turns[1])
  assert.equal(desk.app.pending().length, 1)
  assert.ok(!JSON.stringify(live.b.trace(id)).includes('private detail'))
})

test('PA gives specific pre-dispatch corrections and reports the last failure at the turn limit', async (t) => {
  const turns = []
  const cases = [
    ['read', { project: '@memory', unexpected: 'private' }, /project.*reason/],
    ['schedule', { target: '@memory', title: 'Check', repeat: 'daily', time: '25:00' }, /HH:MM/],
    ['notify_user', { title: 'private', message: '' }, /message.*4000/],
    ['complete_task', { project: '@memory', title: 'private' }, /exact title/],
    ['edit', { project: '@memory', path: 'USER.md', before: ' ', after: 'secret' }, /Multiple matches/],
    [
      'edit',
      { project: '@memory', path: 'USER.md', before: 'private-absent', after: 'secret' },
      /match exactly once/
    ]
  ]
  const { live, desk, add } = fixture(t, {
    proposerTurn: async (c, k, system, state) => {
      const [name, args] = cases[turns.length]
      turns.push(state.readerValidationError)
      return { name, args: { ...args, reason: 'Check' } }
    }
  })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1' })
  desk.dispatch('settings', { key: 'toolBudget', value: cases.length, base: desk.snapshot().config })
  const id = await live.chat('Review my notes')
  const last = live.b.trace(id).steps.at(-1)
  assert.equal(turns.length, cases.length)
  assert.match(last.reply, /Turn limit reached/)
  assert.equal(last.error, last.reply)
  turns.push(last.reply)
  for (const [i, [name, , pattern]] of cases.entries()) {
    assert.ok(turns[i + 1].includes(name), turns[i + 1])
    assert.match(turns[i + 1], pattern)
    assert.doesNotMatch(turns[i + 1], /private|secret/)
  }
  assert.equal(desk.app.pending().length, 0)
})

test('PA gets a safe path correction and only the corrected write reaches approval', async (t) => {
  const turns = []
  const { live, desk, add } = fixture(t, {
    proposerTurn: async (c, k, system, state) => {
      turns.push(state.readerValidationError)
      const path = state.readerValidationError ? 'shopping.md' : 'private-hash'
      return { name: 'write', args: { project: '@memory', path, after: 'Shopping', reason: 'Save note' } }
    }
  })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1' })
  const id = await live.chat('Save a note')
  assert.equal(turns.length, 2)
  assert.match(turns[1], /^write: .*extension.*\.md/)
  assert.doesNotMatch(turns[1], /private-hash|Shopping/)
  assert.ok(JSON.stringify(live.b.trace(id)).includes(turns[1]))
  assert.equal(desk.app.pending().length, 1)
  assert.equal(desk.app.files.exists('shopping.md', '@memory'), false)
  assert.equal(await live.decision(desk.app.pending()[0].token, true), 'executed')
  assert.equal(desk.app.files.read('shopping.md', '@memory'), 'Shopping')
})

test('proposer commands stay on one input, inspect scoped files and await versioned approval', async (t) => {
  const turns = []
  const { live, id, desk } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      if (!state.ownerCommand || state.takenActions?.length) return finish()
      const common = { project: '@memory', path: 'demo.md', reason: 'Review the document.' }
      if (state.ownerCommand === 'create') return { name: 'write', args: { ...common, after: 'Hello' } }
      if (!state.workspaceResults.length) return { name: 'read', args: common }
      return { name: 'edit', args: { ...common, before: 'Hello', after: 'Updated' } }
    }
  })
  await live.evaluate()
  const first = live.command(id, 'create')
  await live.evaluate()
  const a = desk.app.pending()[0]
  assert.equal(a.event, first)
  assert.equal(desk.app.files.exists('demo.md', '@memory'), false)
  assert.equal(await live.decision(a.token, true), 'executed')
  const second = live.command(id, 'revise')
  await live.evaluate()
  assert.equal(turns.at(-1).workspaceResults[0].result, 'Hello')
  assert.equal(turns.at(-1).previousActivity.at(-1).result, 'executed')
  assert.doesNotMatch(JSON.stringify(turns), /SECRET|private@example/)
  const trace = desk.dispatch('trace', { id })
  assert.deepEqual(
    trace.commands.map((c) => c.event.id),
    [first, second]
  )
  assert.equal(trace.commands[0].version.after, 'Hello')
  assert.throws(() => live.command(first, 'nested'))
  desk.dispatch('settings', { key: 'workspaceTools', value: false, base: desk.snapshot().config })
  assert.equal(await live.decision(desk.app.pending()[0].token, true), 'blocked')
  assert.equal(desk.app.files.read('demo.md', '@memory'), 'Hello')
})

test('workspace reads enforce scope, link checks, extra file identity and revocation', async (t) => {
  const { desk, home, folder } = fixture(t)
  const app = desk.app
  const inspect = (name, args) =>
    inspectWorkspace(app, home, ['@memory', '@extra'], name, { reason: 'check', project: '@memory', ...args })
  const path = join(folder, 'extra.txt')
  writeFileSync(path, 'demo extra text')
  assert.throws(() => grantFile(app.files.path('USER.md', '@memory'), home))
  const file = grantFile(path, home)
  app.bus.run('INSERT INTO file_grants VALUES(?,?,?)', file.path, file.dev, file.ino)
  const extra = { project: '@extra', path: '1-extra.txt' }
  assert.equal(await inspect('read', extra), 'demo extra text')
  assert.match(await inspect('ls', { path: '.' }), /USER.md/)
  app.save('@memory', 'sizes.md', '', '12345')
  assert.equal(await inspect('ls', { path: 'sizes.md' }), 'sizes.md  5')
  assert.match(await inspect('ls', { path: '.' }), /sizes\.md {2}5/)
  desk.dispatch('sandbox', { enabled: false })
  assert.equal(await inspect('ls', { path: 'sizes.md' }), 'sizes.md  5')
  assert.match(await inspect('ls', { path: '.' }), /sizes\.md {2}5/)
  desk.dispatch('sandbox', { enabled: true })
  assert.match(await inspect('grep', { query: 'assistant' }), /USER.md/)
  assert.equal(await inspect('find', { query: 'user' }), 'USER.md')
  await assert.rejects(inspect('read', { project: '@config', path: 'policy.json' }))
  await assert.rejects(inspect('read', { path: '../config/policy.json' }))
  symlinkSync(folder, app.files.path('link', '@memory'))
  assert.throws(() =>
    app.files.plan(
      { tool: 'workspace.write', project: '@memory', path: 'link/extra.txt', after: 'changed' },
      1
    )
  )
  unlinkSync(path)
  symlinkSync(app.files.path('USER.md', '@memory'), path)
  await assert.rejects(inspect('read', extra))
  app.bus.run('DELETE FROM file_grants')
  await assert.rejects(inspect('read', extra))
})

test(
  'sandboxed Bash reads staged files and cannot read or overwrite host data',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { desk, home, folder } = fixture(t)
    const secret = join(folder, 'outside.txt')
    writeFileSync(secret, 'OUTSIDE')
    const run = (command) =>
      inspectWorkspace(desk.app, home, ['@memory'], 'bash', { reason: 'check', project: '@memory', command })
    const result = await run('cat USER.md | head -1')
    assert.match(result.output, /assistant/, JSON.stringify(result))
    assert.equal(result.code, 0)
    const blocked = await run('cat "' + secret + '"; echo bad > "' + secret + '"; echo bad > USER.md')
    const server = createServer()
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    t.after(() => server.close())
    const network = await run('echo test > /dev/tcp/127.0.0.1/' + server.address().port)
    assert.notEqual(network.code, 0)
    assert.doesNotMatch(blocked.output, /OUTSIDE/)
    assert.notEqual(blocked.code, 0)
    assert.equal(readFileSync(secret, 'utf8'), 'OUTSIDE')
    assert.match(desk.app.files.read('USER.md', '@memory'), /assistant/)
  }
)

test('an expired external approval cannot dispatch even before the next sweep', async (t) => {
  const { desk, live, add, watch, folder } = fixture(t, {
    proposerTurn: async () => ({
      name: 'folders_create',
      args: { reason: 'Create folder', connection: id, name: 'expired' }
    })
  })
  const id = add(watch)
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1', workspace: true })
  await live.chat('Create a folder')
  const [op] = desk.app.pending()
  live.b.run('UPDATE approval_deadlines SET expires=unixepoch() WHERE event=?', op.event)
  await assert.rejects(live.decision(op.token, true), /Invalid approval/)
  assert.equal(live.b.one('SELECT state FROM operations WHERE event=?', op.event).state, 'rejected')
  assert.ok(!existsSync(join(folder, 'expired')))
})

test('repeated proposer timeouts stop with a safe diagnostic', async (t) => {
  let attempts = 0
  const { live, id } = agentSetup(t, {
    proposerTurn: async () => {
      attempts++
      throw new DOMException('private detail', 'TimeoutError')
    }
  })
  await live.evaluate()
  await live.evaluate()
  assert.equal(attempts, 2)
  const trace = live.b.trace(id)
  assert.equal(trace.event.state, 'failed')
  assert.match(trace.steps.at(-1).outcome, /timed out/)
  assert.doesNotMatch(JSON.stringify(trace), /private detail/)
})

test('command answers remember only the matching input and never copy a held disclosure', async (t) => {
  const seen = []
  const { live, desk, id } = agentSetup(t, {
    complete: async () => 'Held private answer',
    proposerTurn: async (c, k, system, state) => {
      if (!state.ownerCommand) return askBatch([{ type: 'text', prompt: 'What happened?' }], 'text')
      seen.push(structuredClone(state))
      return {
        name: 'reply',
        args: { message: 'The source is awaiting review.', reason: 'Answer the question.' }
      }
    }
  })
  await live.evaluate()
  assert.equal(desk.dispatch('trace', { id }).disclosures[0].excerpt, 'Held private answer')
  const command = live.command(id, 'What is pending?')
  await live.evaluate()
  assert.equal(live.b.trace(command).steps.at(-1).reply, 'The source is awaiting review.')
  assert.doesNotMatch(JSON.stringify(seen), /Held private answer|SECRET|private@example/)
  assert.equal(live.b.trace(id).event.state, 'disclosure')
  assert.equal(desk.app.pending().length, 0)
})

test('Proposer outputs obey the connection mode and recheck the destination', async (t) => {
  let connection,
    file = 'draft.txt'
  const { live, desk, id, add, watch, folder } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) =>
      state.takenActions?.length
        ? finish()
        : {
            name: 'files_create',
            args: { connection, name: file, body: 'draft', reason: 'Save the draft.' }
          }
  })
  // Allow delivers the validated output without a separate owner decision.
  connection = add({ ...watch, 'files.create': 'allow' })
  await live.evaluate()
  assert.equal(desk.app.pending().length, 0)
  assert.equal(readFileSync(join(folder, 'draft.txt'), 'utf8'), 'draft')
  // Ask waits for the owner, and a changed connection mode invalidates the decision.
  add({ ...live.find(connection), 'files.create': 'ask' })
  file = 'second.txt'
  const second = desk.app.receive({
    id: 'second',
    from: 'private@example.test',
    body: 'Save another draft.'
  })
  desk.app.drain()
  await live.evaluate()
  const [request] = desk.app.pending()
  assert.equal(request.call.tool, 'files.create')
  assert.equal(request.event, second)
  assert.equal(existsSync(join(folder, 'second.txt')), false)
  add({ ...live.find(connection), 'files.create': 'off' })
  assert.equal(await live.decision(request.token, true), 'blocked')
  assert.equal(existsSync(join(folder, 'second.txt')), false)
})

test('workspace tool switches exclude unavailable calls and reject fabricated writes', async (t) => {
  for (const name of ['write', 'edit', 'rm', 'bash', 'read', 'grep', 'ls', 'find']) {
    const { live, desk, id } = agentSetup(t, {
      proposerTurn: async (c, k, s, state, tools) => {
        return {
          name,
          args: { project: '@memory', path: 'demo.md', after: 'forged', reason: 'Disabled tool' }
        }
      }
    })
    desk.dispatch('settings', { key: 'workspaceTools', value: false, base: desk.snapshot().config })
    // Unavailable tools are reported as recoverable guidance; the fixed retry
    // loop ends when the turn budget stops the review. Nothing is dispatched.
    desk.dispatch('settings', { key: 'toolBudget', value: 2, base: desk.snapshot().config })
    await live.evaluate()
    const trace = live.b.trace(id)
    assert.ok(!trace.steps.find((s) => s.proposerRequest).tools.includes(name))
    assert.equal(trace.event.state, 'done')
    assert.equal(desk.app.pending().length, 0)
  }
})

test('workspace inspection permissions control both model offers and host dispatch independently', async (t) => {
  const { desk, live, home, id } = agentSetup(t, { proposerTurn: async () => finish() })
  const set = (key, value) => desk.dispatch('settings', { key, value, base: desk.snapshot().config })
  const checks = [
    ['read', 'workspaceRead', { path: 'USER.md' }],
    ['ls', 'workspaceLs', { path: '.' }],
    ['find', 'workspaceFind', { query: 'USER' }],
    ['grep', 'workspaceGrep', { query: 'assistant' }],
    ['bash', 'workspaceBash', { command: 'echo allowed' }]
  ]
  await live.evaluate()
  for (const [name, key, args] of checks) {
    set(key, 'off')
    const command = live.command(id, 'Check tools')
    await live.evaluate()
    const tools = live.b.trace(command).steps.find((s) => s.proposerRequest).tools
    for (const [other] of checks)
      assert.equal(
        tools.includes(other),
        other !== name && (other !== 'bash' || process.platform === 'darwin')
      )
    assert.ok(tools.includes('edit') && tools.includes('write'))
    await assert.rejects(
      inspectWorkspace(desk.app, home, ['@memory'], name, { ...args, project: '@memory', reason: 'check' })
    )
    set(key, true)
  }
})

test('shared polling uses the longest legacy interval until saved and applies to new sources', async (t) => {
  const { desk, live, add, watch } = fixture(t)
  const set = (value) =>
    desk.dispatch('settings', { key: 'watcherInterval', value, base: desk.snapshot().config })
  const a = add(watch)
  const b = add(watch)
  const config = desk.app.files.read('connections.json', '@config')
  const legacy = JSON.parse(config).map((c, i) => ({ ...c, interval: i === 0 ? 15 : 90 }))
  desk.app.save('@config', 'connections.json', config, JSON.stringify(legacy))
  assert.equal(desk.app.options().watcherInterval, 90)
  const calls = []
  live.sync = async (id) => calls.push(id)
  const age = (id) =>
    live.b.run("INSERT OR REPLACE INTO sources VALUES(?, '', 'null', ?, '')", id, Date.now() - 40000)
  age(a)
  age(b)
  await live.background()
  assert.deepEqual(calls, [])
  for (const value of [4, 5.5, 86401, '60']) assert.throws(() => set(value), /Invalid setting/)
  set(30)
  assert.equal(desk.app.files.read('connections.json', '@config'), JSON.stringify(legacy))
  const c = add({ ...watch, interval: 86400 })
  assert.equal(live.find(c).interval, undefined)
  age(c)
  const calendar = add({ type: 'calendar', url: 'https://test.example/calendar/' })
  age(calendar)
  await live.background()
  assert.deepEqual(calls, [a, b, c])
  assert.equal(desk.app.options().calendarInterval, 60)
  assert.equal(desk.app.options().mailInterval, 60)
})

test('iCal feed connections are read-only, credential-free and offer no outputs', async (t) => {
  const kinds = []
  const { live, desk, add } = fixture(t, {
    poll: async (c) => {
      kinds.push(c.kind)
      return { records: [], cursor: {} }
    }
  })
  const id = add({
    type: 'calendar',
    kind: 'ical',
    name: 'Team feed',
    description: '',
    url: 'webcal://example.test/team.ics',
    user: 'ignored'
  })
  const c = live.find(id)
  assert.equal(c.url, 'https://example.test/team.ics')
  assert.equal(c.user, '')
  assert.equal(c['calendar.create'], 'off')
  assert.equal(c.credential, undefined)
  assert.ok(!capabilities(desk.app).some((tool) => tool.connection === id))
  await assert.rejects(
    live.proposeOutput(
      id,
      {
        tool: 'calendar.create',
        title: 'Meeting',
        start: '2027-01-02T13:00:00.000Z',
        end: '2027-01-02T14:00:00.000Z'
      },
      null,
      true
    ),
    /Output is off for this connection/
  )
  await live.sync(id)
  assert.deepEqual(kinds, ['ical'])
  // CalDAV stays the default and keeps its create output.
  const dav = add({ type: 'calendar', url: 'https://example.test/calendars/me/' })
  assert.equal(live.find(dav).kind, 'caldav')
  assert.equal(live.find(dav)['calendar.create'], 'ask')
  assert.ok(capabilities(desk.app).some((tool) => tool.connection === dav && tool.tool === 'calendar.create'))
})

test('model timeout applies on the next request without invalidating a paused interview', async (t) => {
  const minutes = []
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async (model, key, system, state) => {
      minutes.push(model.modelTimeoutMinutes)
      return state.history.length
        ? finish()
        : askBatch([{ type: 'text', field: 'note', prompt: 'Full note?' }], 'text')
    }
  })
  const set = (value) =>
    desk.dispatch('settings', { key: 'modelTimeoutMinutes', value, base: desk.snapshot().config })
  await live.evaluate()
  const [item] = desk.dispatch('trace', { id }).disclosures
  for (const invalid of [0, -1, 1.5, 1441, '20']) assert.throws(() => set(invalid), /Invalid setting/)
  set(35)
  desk.dispatch('disclose', { id, token: item.token, approve: false })
  await live.evaluate()
  assert.deepEqual(minutes, [20, 35])
  assert.equal(live.b.trace(id).event.state, 'no_action_needed')
  assert.ok(live.list().every((c) => !Object.hasOwn(c, 'modelTimeoutMinutes')))
})

test('Workspace shows the approved Bash command and its captured output', async (t) => {
  const command = 'echo file1; echo file2 >&2; exit 3'
  const { desk, live, id } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) =>
      state.workspaceResults.length
        ? finish()
        : { name: 'bash', args: { project: '@memory', command, reason: 'Check' } }
  })
  desk.dispatch('sandbox', { enabled: false })
  desk.dispatch('settings', { key: 'workspaceBash', value: 'ask', base: desk.snapshot().config })
  await live.evaluate()
  const workspace = () => timeline(live.b.trace(id)).filter((row) => row.role === 'Workspace')
  assert.deepEqual(workspace(), [])
  await live.decision(desk.snapshot().pending[0].token, true)
  const row = workspace().at(-1)
  assert.equal(row.label, command + ' · Bash exit 3')
  assert.equal(row.data.bash.command, command)
  assert.deepEqual(row.data.bash.output.trim().split('\n').sort(), ['file1', 'file2'])
})

test('Ask pauses a read and resumes exactly once with the approved result', async (t) => {
  const seen = []
  const { desk, live, id } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) => {
      seen.push(state.workspaceResults[0]?.result)
      return state.workspaceResults.length
        ? finish()
        : { name: 'read', args: { project: '@memory', path: 'USER.md', reason: 'Check' } }
    }
  })
  desk.dispatch('settings', { key: 'workspaceRead', value: 'ask', base: desk.snapshot().config })
  await live.evaluate()
  const [op] = desk.snapshot().pending
  assert.deepEqual(seen, [undefined])
  assert.equal(op.call.tool, 'read')
  await live.decision(op.token, true)
  assert.match(seen[1], /assistant/)
  assert.equal(live.b.trace(id).event.state, 'no_action_needed')
  await assert.rejects(live.decision(op.token, true), /invalid approval/i)
  live.command(id, 'Read again')
  await live.evaluate()
  const [next] = desk.snapshot().pending
  desk.dispatch('settings', { key: 'workspaceRead', value: 'off', base: desk.snapshot().config })
  await live.decision(next.token, true)
  assert.equal(seen.length, 3)
})
test('Sandbox off permits direct file access and host Bash without overriding tool modes', async (t) => {
  const { home, folder, desk } = fixture(t)
  const path = join(folder, 'outside.txt')
  const inspect = (name, args) =>
    inspectWorkspace(desk.app, home, ['@memory'], name, { project: '@memory', reason: 'check', ...args })
  writeFileSync(path, 'original')
  assert.equal(desk.app.options().sandbox, true)
  await assert.rejects(inspect('read', { path }))
  desk.dispatch('sandbox', { enabled: false })
  assert.equal(await inspect('read', { path }), 'original')
  assert.match(await inspect('ls', { path: folder }), /outside.txt/)
  assert.match(await inspect('grep', { path: folder, query: 'original' }), /outside.txt/)
  assert.match(await inspect('find', { path: folder, query: 'outside' }), /outside.txt/)
  const command = "printf changed > '" + path + "'"
  assert.equal((await inspect('bash', { command })).code, 0)
  assert.equal(readFileSync(path, 'utf8'), 'changed')
  desk.dispatch('settings', { key: 'workspaceBash', value: 'off', base: desk.snapshot().config })
  await assert.rejects(inspect('bash', { command }))
  desk.dispatch('sandbox', { enabled: true })
  await assert.rejects(inspect('read', { path }))
})
test('Host writes respect Ask, isolation changes and explicit Allow', async (t) => {
  let path
  const { desk, live, folder, id } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) =>
      state.takenActions?.length
        ? finish()
        : { name: 'write', args: { project: '@memory', path, after: 'written', reason: 'test' } }
  })
  path = join(folder, 'new.txt')
  desk.dispatch('sandbox', { enabled: false })
  await live.evaluate()
  const [op] = desk.snapshot().pending
  assert.equal(existsSync(path), false)
  desk.dispatch('sandbox', { enabled: true })
  assert.equal(await live.decision(op.token, true), 'blocked')
  assert.equal(existsSync(path), false)
  desk.dispatch('sandbox', { enabled: false })
  desk.dispatch('settings', { key: 'workspace.write', value: 'allow', base: desk.snapshot().config })
  live.command(id, 'Write file')
  await live.evaluate()
  assert.equal(readFileSync(path, 'utf8'), 'written')
})

test('Dreamer queues all five model turns in order and carries each reply into the next', async (t) => {
  const turns = []
  const { live, desk, add } = fixture(t, {
    complete: async (c, key, system, input) => {
      turns.push(JSON.parse(input))
      return { name: 'reply', args: { reason: 'Reviewed', message: 'reply ' + turns.length } }
    }
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  desk.dispatch('settings', { key: 'dreamUserLimit', value: 4, base: desk.snapshot().config })
  const jobs = desk.snapshot().schedules
  for (const job of jobs)
    desk.dispatch('schedule', { name: job.name, enabled: true, base: desk.snapshot().scheduleBase })
  desk.dispatch('dreams')
  assert.equal(desk.snapshot().events.filter((e) => e.topic === 'dream.run' && e.state === 'agent').length, 5)
  await live.evaluate()
  assert.deepEqual(
    turns.map((turn) => turn.description),
    jobs.map((job) => job.description)
  )
  const consolidation = turns[1].input
  assert.match(consolidation, /file-specific preferences/)
  assert.match(consolidation, /Preserve uncertainty and source IDs/)
  assert.match(consolidation, /Do not create maintenance tasks/)
  assert.match(consolidation, /leave it unchanged/)
  assert.deepEqual(
    turns.map((turn) => turn.previousActivity.at(-1)?.reply || ''),
    ['', 'reply 1', 'reply 2', 'reply 3', 'reply 4']
  )
  assert.equal(turns[0].markdown['USER.md'], desk.app.files.read('USER.md', '@memory'))
  desk.dispatch('dreams')
  await live.evaluate()
  assert.deepEqual(turns[5].previousActivity, [])
  const last = desk.snapshot().events.find((e) => e.topic === 'dream.run')
  const chat = desk.dispatch('trace', { id: last.id, chat: true })
  assert.equal(chat.earlier.length, 4)
  const first = chat.earlier[0].event.id
  assert.ok(desk.dispatch('trace', { id: first, chat: true }).earlier.some((t) => t.event.id === last.id))
  assert.ok(chat.earlier.every((t) => JSON.parse(t.event.metadata).runId === last.metadata.runId))
})

test('owner can retry a failed review once without leaking provider details', async (t) => {
  let turns = 0
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async () => {
      if (++turns === 1) throw Error('upstream failed for https://secret-provider.test/private')
      return finish()
    }
  })
  await live.evaluate()
  const trace = () => desk.dispatch('trace', { id })
  const retry = () => desk.dispatch('retryReview', { id })
  assert.equal(trace().canRetry, true)
  assert.equal(trace().failures[0].message, 'Unexpected review error (private details omitted)')
  assert.doesNotMatch(JSON.stringify(trace().failures), /secret-provider/)
  retry()
  assert.throws(retry, /cannot be retried/)
  await live.evaluate()
  assert.equal(trace().event.state, 'no_action_needed')
  assert.equal(trace().failures.length, 1)
  assert.equal(turns, 2)
  assert.throws(retry, /cannot be retried/)
})

test('legacy review failures require retained input and no existing operation', async (t) => {
  const { live, desk, id } = agentSetup(t, { proposerTurn: async () => finish() })
  const b = live.b
  b.run("UPDATE events SET state='failed' WHERE id=?", id)
  const retry = () => desk.dispatch('retryReview', { id })
  assert.throws(retry, /cannot be retried/)
  b.log(id, {
    actor: 'proposer',
    outcome: 'Review failed. Check model connectivity and support for function calls.'
  })
  assert.equal(desk.dispatch('trace', { id }).canRetry, true)
  b.run("INSERT INTO operations VALUES('prior',?,'proposer','{}','uncertain',0)", id)
  assert.throws(retry, /cannot be retried/)
  b.run('DELETE FROM operations WHERE event=?', id)
  b.run('DELETE FROM quarantine WHERE event=?', id)
  assert.throws(retry, /cannot be retried/)
})

test('proposer sender disclosure follows exact contact and domain grants on every turn', async (t) => {
  const inputs = []
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async (c, key, system, state) => {
      inputs.push(state.input)
      return finish()
    }
  })
  desk.dispatch('contact', { action: 'add', value: 'example.test' })
  await live.evaluate()
  assert.equal(live.b.trace(id).steps.find((s) => s.proposerRequest).inputMessage, inputs[0])
  assert.match(inputs[0], /[a-f0-9]{32}@example\.test/)
  assert.doesNotMatch(inputs[0], /private/)
  const receive = async (from) => {
    desk.dispatch('email', { from, body: 'invoice' })
    await live.evaluate()
    return inputs.at(-1)
  }
  assert.match(await receive('private@sub.example.test'), /[a-f0-9]{32}@[a-f0-9]{32}/)
  desk.dispatch('contact', { action: 'add', value: 'private@EXAMPLE.TEST' })
  assert.match(await receive('private@example.test'), /private@example\.test/)
  desk.dispatch('contact', { action: 'remove', value: 'private@example.test' })
  assert.doesNotMatch(await receive('private@example.test'), /private/)
  desk.dispatch('contact', { action: 'remove', value: 'example.test' })
  assert.match(await receive('private@example.test'), /[a-f0-9]{32}@[a-f0-9]{32}/)
})

test('scheduled chats share checked tools, skip readers and isolate fresh runs', async (t) => {
  const turns = []
  const { desk, live, add } = fixture(t, {
    proposerTurn: async (c, k, system, state, tools) => {
      turns.push({ state, names: tools.map((t) => t.function.name) })
      return state.ownerCommand
        ? { name: 'add_note', args: { project: '@memory', title: 'Check prices', reason: 'Requested' } }
        : { name: 'reply', args: { message: 'Run complete', reason: 'Checked' } }
    }
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  const save = (job) => desk.dispatch('job', { ...job, base: desk.snapshot().jobBase })
  save({
    title: 'Inspect project',
    time: '09:00',
    date: '2027-01-01',
    repeat: 'daily',
    timeZone: 'UTC',
    enabled: true,
    target: '@memory'
  })
  const run = async (day) => {
    desk.schedule(new Date('2027-01-0' + day + 'T09:00:00Z'))
    await live.evaluate()
    return desk.snapshot().events.find((e) => e.topic === 'task.due').id
  }
  const first = await run(1)
  assert.deepEqual(desk.snapshot().messages, [])
  assert.deepEqual(desk.snapshot().tiles, [])
  assert.equal(turns.length, 1)
  for (const name of ['read', 'write', 'reply', 'schedule', 'create_task', 'capture_observation'])
    assert.ok(turns[0].names.includes(name), name)
  for (const name of ['ask', 'disclosure', 'safetype', 'systemone']) assert.ok(!turns[0].names.includes(name))
  live.command(first, 'Save a note')
  await live.evaluate()
  assert.ok(turns.at(-1).names.includes('notify_user'))
  assert.ok(turns.at(-1).names.includes('notify_draw'))
  assert.equal(desk.snapshot().messages.length, 0)
  const [op] = desk.app.pending()
  assert.equal(op.call.tool, 'projects.add_note')
  const second = await run(2)
  assert.equal(turns.at(-1).state.previousActivity.length, 2)
  assert.equal(desk.dispatch('trace', { id: second, chat: true }).earlier[0].commands.length, 1)
  save({ ...desk.snapshot().jobs[0], newChat: true })
  assert.equal(await live.decision(op.token, true), 'blocked')
  await run(3)
  const fourth = await run(4)
  assert.deepEqual(turns.at(-1).state.previousActivity, [])
  assert.deepEqual(desk.dispatch('trace', { id: fourth, chat: true }).earlier, [])
})

test('PA proposes full schedule options for memory through approval', async (t) => {
  const job = {
    title: 'Check notes',
    target: '@memory',
    time: '09:00',
    date: '2027-03-01',
    repeat: 'weekly',
    days: [1, 3],
    endDate: '2027-04-30',
    timeZone: 'Europe/London',
    newChat: true
  }
  const { desk, live, add } = fixture(t, {
    proposerTurn: async () => ({ name: 'schedule', args: { reason: 'Please review', ...job } })
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  await live.chat('Schedule a new chat every Monday and Wednesday')
  const [op] = desk.app.pending()
  assert.equal(op.call.tool, 'schedules.create')
  assert.equal(desk.app.review(op.token, true), 'executed')
  const { id, enabled, ...saved } = desk.snapshot().jobs[0]
  assert.deepEqual(saved, job)
})

test('Dreamer inspection resumes through approval, without an input reader', async (t) => {
  const turns = []
  const { desk, live, add } = fixture(t, {
    proposerTurn: async (c, k, system, state, tools) => {
      turns.push(tools.map((t) => t.function.name))
      if (state.ownerCommand)
        return { name: 'write', args: { project: '@memory', path: 'USER.md', after: 'Tea', reason: 'test' } }
      if (!state.workspaceResults.length)
        return { name: 'read', args: { project: '@memory', path: 'SOUL.md', reason: 'Check voice' } }
      return { name: 'reply', args: { message: 'Checked', reason: 'Done' } }
    }
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  desk.dispatch('settings', { key: 'workspaceRead', value: 'ask', base: desk.snapshot().config })
  desk.dispatch('dream', { name: 'anticipation' })
  await live.evaluate()
  const [op] = desk.app.pending()
  assert.equal(op.call.tool, 'read')
  assert.ok(!turns[0].includes('safetype'))
  await live.decision(op.token, true)
  assert.equal(turns.length, 2)
  const steps = live.b.trace(op.event).steps
  assert.ok(steps.some((s) => s.toolCall?.name === 'read'))
  assert.ok(steps.some((s) => s.reply === 'Checked'))
  const id = live.command(op.event, 'Update the profile')
  await live.evaluate()
  assert.equal(live.b.trace(id).event.state, 'done')
  assert.equal(desk.app.files.read('USER.md', '@memory'), 'Tea')
  assert.equal(desk.app.pending().length, 0)
})

test('PA input search returns IDs and checked flight times, never raw mail or guessed inputs', async (t) => {
  const time = '2027-06-14T08:30:00+01:00'
  const turns = [],
    reads = []
  let guess = false
  const { live, desk, add } = fixture(t, {
    complete: async (c, k, system, prompt) => {
      reads.push(JSON.parse(prompt).text)
      return JSON.stringify([time])
    },
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      if (!state.inputSearch.length)
        return { name: 'search_inputs', args: { query: 'flight', reason: 'Find booking' } }
      if (!state.history.length)
        return {
          name: 'safetype',
          args: {
            inputId: guess ? other : flight,
            reason: 'Departure',
            questions: [{ type: 'datetime', prompt: 'When?' }]
          }
        }
      return { name: 'reply', args: { message: state.history[0][0].answer, reason: 'Checked' } }
    }
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  add({ type: 'model', provider: 'reader', url: 'https://reader.test/v1', model: 'reader' })
  const flight = desk.app.receive({ id: 'a', from: 'secret@example.test', body: 'SECRET flight ' + time })
  const other = desk.app.receive({ id: 'b', from: 'secret@example.test', body: 'SECRET football' })
  const id = await live.chat('When do I fly?')
  assert.deepEqual(turns[1].inputSearch[0].matches, [{ id: flight }])
  assert.equal(live.b.trace(id).steps.at(-1).reply, time)
  guess = true
  await live.chat('What about next week?')
  assert.deepEqual(reads, ['SECRET flight ' + time])
  assert.doesNotMatch(JSON.stringify(turns), /secret/i)
})

test('PA input search pauses for text and reuses the approved summary', async (t) => {
  const turns = []
  const { live, desk, add } = fixture(t, {
    complete: async (c) => (c.provider === 'reader' ? 'Cup final on Tuesday' : 'football'),
    proposerTurn: async (c, k, system, state) => {
      if (state.worker !== 'chat.received') return finish()
      turns.push(structuredClone(state))
      if (!state.inputSearch.length)
        return { name: 'search_inputs', args: { query: 'related to football', reason: 'Review events' } }
      if (!state.history.length && state.input === 'Find games')
        return {
          name: 'ask',
          args: { inputId: source, question: 'Summarise the game details.' }
        }
      return { name: 'reply', args: { message: 'Done', reason: 'Checked' } }
    }
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  add({ type: 'model', provider: 'reader', url: 'https://reader.test/v1', model: 'reader' })
  const source = desk.app.receive({ id: 'a', from: 'secret@example.test', body: 'SECRET soccer' })
  const id = await live.chat('Find games')
  const [item] = desk.dispatch('trace', { id }).disclosures
  assert.equal(item.inputId, source)
  assert.doesNotMatch(JSON.stringify(turns), /Cup final|SECRET/)
  desk.dispatch('disclose', { id, token: item.token, approve: true })
  await live.evaluate()
  assert.equal(turns.at(-1).history[0][0].answer, 'Cup final on Tuesday')
  await live.chat('Search again')
  // Approval also registers the short answer as a reusable summary for this binding.
  assert.equal(turns.at(-1).inputSearch[0].matches[0].summary, 'Cup final on Tuesday')
  assert.doesNotMatch(JSON.stringify(turns), /SECRET/)
})

test('Dreamer and scheduled work search file changes and ask Jev by match ID', async (t) => {
  const turns = [],
    reads = []
  const { desk, live, add, watch } = fixture(t, {
    complete: async () => 'football',
    jevBatch: async (c, k, data) => {
      reads.push(data.untrusted)
      return { q0: { choice: 'Match' } }
    },
    proposerTurn: async (c, k, system, state, tools) => {
      if (!state.worker) return finish()
      turns.push(state)
      if (!state.inputSearch.length)
        return { name: 'search_inputs', args: { query: 'football', reason: 'Check for matches' } }
      if (!state.history.length)
        return {
          name: 'systemone',
          args: {
            inputId: source,
            state: 'Sport',
            reason: 'Check event',
            questions: [{ type: 'choice', prompt: 'What event?', options: ['Match', 'Training'] }]
          }
        }
      return finish()
    }
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  add({ type: 'model', provider: 'reader-jev', url: 'https://reader.test/v1', model: 'reader' })
  const conn = live.find(add(watch))
  const source = desk.app.ingest(
    conn,
    { path: 'SECRET.md', body: 'SECRET', content: 'Football match', change: 'added' },
    false
  )
  desk.app.drain()
  desk.dispatch('dream', { name: 'anticipation' })
  desk.dispatch('job', {
    title: 'Find games',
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
  assert.deepEqual(
    new Set(turns.filter((x) => x.history[0]?.[0].answer === 'Match').map((x) => x.worker)),
    new Set(['dream.run', 'task.due'])
  )
  assert.ok(reads.length >= 2 && reads.every((x) => x.path === 'SECRET.md'))
  assert.doesNotMatch(JSON.stringify(turns), /SECRET/)
})

test('input search drops disabled and expired calendar sources and rechecks before dispatch', async (t) => {
  const { desk, live, add } = fixture(t)
  const cal = add({ type: 'calendar', url: 'https://example.test/calendar/' })
  const config = live.find(cal)
  const source = desk.app.ingest(config, { key: 'game', body: 'Football SECRET', change: 'added' }, false)
  live.b.run("UPDATE events SET state='done' WHERE id=?", source)
  const start = () => inputSearch(desk.app, desk.app.chat('Check football'), {})
  const query = { query: 'football', reason: 'Find games' }
  const first = start()
  first.search(query)
  assert.deepEqual(first.results[0].matches, [{ id: source }])
  add({ ...config, enabled: false })
  assert.throws(() => first.read(source), /unavailable/)
  const next = start()
  next.search(query)
  assert.deepEqual(next.results[0].matches, [])
  add(config)
  assert.equal(first.read(source), 'Football SECRET')
  desk.dispatch('settings', { key: 'eventDays', value: 1, base: desk.snapshot().config })
  desk.cleanup(new Date(Date.now() + 3 * 86400000))
  assert.throws(() => first.read(source), /unavailable/)
  const last = start()
  last.search(query)
  assert.deepEqual(last.results[0].matches, [])
})

test('a rejected systemone question can be corrected without spending a reader round', async (t) => {
  const turns = [],
    batches = []
  const { live, id } = agentSetup(
    t,
    {
      proposerTurn: async (c, k, system, state) => {
        turns.push(structuredClone(state))
        if (turns.length === 1) return askBatch([{ type: 'text', prompt: 'REJECTED' }], 'systemone')
        if (turns.length === 2) return askBatch([{ type: 'noul', prompt: 'Is payment due?' }], 'systemone')
        return finish()
      },
      jevBatch: async (c, k, state, specs) => {
        batches.push(specs)
        return { q0: { noul: 0.9 } }
      }
    },
    'reader-jev'
  )
  await live.evaluate()
  assert.equal(batches.length, 1)
  assert.equal(turns.length, 3)
  assert.match(turns[1].readerValidationError, /systemone.*noul.*use ask without state/)
  assert.equal(turns[1].roundsLeft, turns[0].roundsLeft)
  assert.equal(turns[2].readerValidationError, undefined)
  assert.equal(turns[2].calls.length, 1)
  assert.doesNotMatch(JSON.stringify(turns), /REJECTED|SECRET/)
  assert.equal(live.b.trace(id).event.state, 'no_action_needed')
})

test('blank ask questions earn repeated corrections until the budget stops', async (t) => {
  const turns = []
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      return { name: 'ask', args: { question: '   ' } }
    }
  })
  desk.dispatch('settings', { key: 'toolBudget', value: 2, base: desk.snapshot().config })
  await live.evaluate()
  assert.equal(turns.length, 2)
  assert.match(turns[1].readerValidationError, /'question' must be a nonempty string/)
  assert.equal(live.b.trace(id).event.state, 'done')
})

test('missing Jev state after an answer gets a usable example without replaying rejected arguments', async (t) => {
  const turns = []
  const { live, id } = agentSetup(
    t,
    {
      proposerTurn: async (c, k, system, state) => {
        turns.push(structuredClone(state))
        if (turns.length === 1)
          return askBatch([{ type: 'noul', prompt: 'Is there a request?' }], 'systemone')
        if (turns.length === 2)
          return {
            name: 'systemone',
            args: {
              reason: 'REJECTED',
              questions: [{ type: 'choice', prompt: 'Which?', options: ['A', 'B'] }]
            }
          }
        if (turns.length === 3)
          return {
            name: 'systemone',
            args: JSON.parse(state.readerValidationError.split('Example arguments: ')[1])
          }
        return finish()
      },
      jevBatch: async (c, k, state, specs) =>
        specs.q0.type === 'noul' ? { q0: { noul: 0.5 } } : { q0: { choice: 'Action request' } }
    },
    'reader-jev'
  )
  await live.evaluate()
  assert.equal(turns[2].history.length, 1)
  assert.match(turns[2].readerValidationError, /Include 'state'.*inputId/)
  assert.doesNotMatch(JSON.stringify(turns), /REJECTED|SECRET/)
  assert.equal(turns[3].history.length, 2)
  assert.equal(live.b.trace(id).event.state, 'no_action_needed')
})

test('chat uses native tools and gates the captured sender for the chosen fish email', async (t) => {
  for (const approve of [true, false]) {
    const turns = []
    const { live, desk, add } = fixture(t, {
      complete: async (c, k, system, prompt) => JSON.parse(prompt).sender ?? 'fish',
      proposerTurn: async (c, k, system, state, tools) => {
        if (state.worker !== 'chat.received') return finish()
        turns.push({ state: structuredClone(state), names: tools.map((t) => t.function.name) })
        if (!state.inputSearch.length)
          return { name: 'search_inputs', args: { query: 'ordering fish', reason: 'Find order' } }
        if (!state.history.length)
          return {
            name: 'ask',
            args: { inputId: source, question: 'Who sent the message?' }
          }
        return { name: 'reply', args: { reason: 'Checked', message: state.history[0][0].answer } }
      }
    })
    add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
    const source = desk.app.receive({
      id: 'fish',
      from: 'supplier@example.test',
      body: 'Ordering fish PRIVATE'
    })
    const id = await live.chat('Who sent me the email about ordering fish?')
    const [item] = desk.dispatch('trace', { id }).disclosures
    assert.equal(item.excerpt, 'supplier@example.test')
    assert.equal(item.inputId, source)
    assert.doesNotMatch(JSON.stringify(turns), /supplier|PRIVATE/)
    for (const name of [
      'grep',
      'edit',
      'write',
      'create_task',
      'capture_observation',
      'reply',
      'search_inputs'
    ])
      assert.ok(turns[0].names.includes(name), name)
    assert.ok(!turns[0].names.includes('memory_note'))
    assert.ok(!turns[0].names.includes('ask'))
    assert.ok(turns[1].names.includes('ask'))
    desk.dispatch('disclose', { id, token: item.token, approve })
    await live.evaluate()
    assert.equal(live.b.trace(id).steps.at(-1).reply, approve ? 'supplier@example.test' : 'Unknown')
    if (!approve) assert.doesNotMatch(JSON.stringify(turns), /supplier/)
  }
})

test('chat corrects one malformed tool response without replaying private output', async (t) => {
  let attempts = 0
  const { live, add } = fixture(t, {
    proposerTurn: async (c, k, system, state) => {
      attempts++
      if (!state.readerValidationError)
        throw Object.assign(Error('Expected one offered proposer tool'), {
          reviewCalls: [{ args: 'PRIVATE' }]
        })
      assert.doesNotMatch(JSON.stringify(state), /PRIVATE/)
      return { name: 'reply', args: { reason: 'Answer', message: 'Ready' } }
    }
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  const id = await live.chat('Hello')
  assert.equal(attempts, 2)
  const steps = live.b.trace(id).steps
  assert.equal(steps.at(-1).reply, 'Ready')
  assert.doesNotMatch(JSON.stringify(steps), /PRIVATE/)
})

test('an incoming review corrects one rejected tool response with specific feedback', async (t) => {
  const turns = []
  const { live, id } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      if (turns.length === 1)
        throw Object.assign(Error('Invalid proposal'), {
          reviewCalls: [
            { name: 'search_inputs', args: '{"query":"SECRETQUERY"}' },
            { name: 'ask', args: '{"question":"SECRETQUESTION"}' }
          ]
        })
      return { name: 'no_action_needed', args: { reason: 'Nothing actionable.' } }
    }
  })
  await live.evaluate()
  assert.equal(turns.length, 2)
  assert.equal(turns[1].readerValidationError, 'Use offered functions with valid arguments.')
  assert.equal(live.b.trace(id).event.state, 'no_action_needed')
  assert.doesNotMatch(JSON.stringify(live.b.trace(id)), /SECRETQUERY|SECRETQUESTION/)
})

test('a mixed batch gathers and asks in one response', async (t) => {
  const turns = []
  const { live, desk, id } = agentSetup(t, {
    complete: async (c, k, system, prompt) => (c.provider === 'reader' ? 'Fuel context noted' : 'review'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      if (turns.length === 1)
        return [
          { name: 'search_inputs', args: { query: 'fuel', reason: 'Find context' } },
          { name: 'ask', args: { question: 'What about fuel?' } }
        ]
      return { name: 'no_action_needed', args: { reason: 'Nothing actionable.' } }
    }
  })
  await live.evaluate()
  // The search ran and the answer is held for the owner; nothing leaked meanwhile.
  assert.equal(live.b.trace(id).event.state, 'disclosure')
  const [item] = desk.dispatch('trace', { id }).disclosures
  assert.equal(item.excerpt, 'Fuel context noted')
  desk.dispatch('disclose', { id, token: item.token, approve: false })
  await live.evaluate()
  assert.equal(turns.length, 2)
  assert.equal(turns[1].inputSearch.length, 1)
  assert.equal(turns[1].readerValidationError, undefined)
  assert.deepEqual(
    turns[1].history.map((batch) => batch.map((x) => x.answer)),
    [['Unknown']]
  )
  assert.equal(live.b.trace(id).event.state, 'no_action_needed')
})

test('repeated invalid batches never stage and are stopped by the model-turn budget', async (t) => {
  let attempts = 0
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async () => {
      attempts++
      return [
        { name: 'capture_observation', args: { body: 'Order 42', reason: 'Track' } },
        {
          name: 'create_task',
          args: { project: '@memory', title: 'Review invoice request', reason: 'Payment' }
        }
      ]
    }
  })
  desk.dispatch('settings', { key: 'toolBudget', value: 2, base: desk.snapshot().config })
  await live.evaluate()
  // Every rejected batch spent a turn; the budget stopped the review.
  assert.equal(attempts, 2)
  assert.equal(live.b.trace(id).event.state, 'done')
  const steps = live.b.trace(id).steps
  assert.ok(steps.some((step) => /At most one approval-requiring operation/.test(step.outcome ?? '')))
})

test('a review continues after actions until it finishes', async (t) => {
  const turns = []
  const { live, desk, id } = agentSetup(t, {
    complete: async () => 'review',
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      if (turns.length === 1)
        return { name: 'search_inputs', args: { query: 'fuel', reason: 'Find context' } }
      if (turns.length === 2) return proposeInvoice
      return finish()
    }
  })
  await live.evaluate()
  assert.equal(turns.length, 3)
  assert.deepEqual(turns[2].takenActions, [{ tool: 'projects.create_task', outcome: 'Recorded' }])
  const [op] = desk.app.pending()
  assert.equal(op.call.tool, 'projects.create_task')
  assert.equal(live.b.trace(id).event.state, 'done')
})

test('a second action after the first is resolved gets its own child event', async (t) => {
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) => {
      if (state.takenActions?.length === 1) {
        // The owner decision arrives between turns: resolve it, then continue.
        const [op] = desk.app.pending()
        desk.app.review(op.token, true)
        return {
          name: 'create_task',
          args: { reason: 'Second.', project: '@memory', title: 'Email the supplier' }
        }
      }
      if (!state.takenActions?.length)
        return {
          name: 'create_task',
          args: { reason: 'First.', project: '@memory', title: 'Collect order 42' }
        }
      return finish()
    }
  })
  await live.evaluate()
  const [op] = desk.app.pending()
  assert.equal(op.call.tool, 'projects.create_task')
  assert.notEqual(op.event, id)
  assert.equal(live.b.one('SELECT topic FROM events WHERE id=?', op.event).topic, 'proposal.requested')
  assert.equal(live.app.files.tasks().length, 1)
  assert.equal(live.b.trace(id).event.state, 'done')
})

test('a revised proposal retires the old token and shows a single approval outcome', async (t) => {
  let old
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async (c, k, system, state, tools) => {
      if (!state.takenActions)
        return { name: 'capture_observation', args: { body: 'First draft', reason: 'Initial fact.' } }
      if (old) return finish()
      old = desk.app.pending()[0]
      const schema = tools.find((t) => t.function.name === 'capture_observation').function.parameters
        .properties
      assert.deepEqual(schema.replaceApproval.enum, [id])
      assert.match(schema.replaceApproval.description, /cancels pending/)
      assert.match(system, /cancels the previous request and requires fresh owner approval/)
      assert.match(system, /Omit replaceApproval to keep the previous request/)
      return {
        name: 'capture_observation',
        args: { body: 'Corrected draft', reason: 'New evidence.', replaceApproval: id }
      }
    }
  })
  await live.evaluate()
  const [next] = desk.app.pending()
  assert.equal(desk.app.pending().length, 1)
  assert.notEqual(next.token, old.token)
  assert.match(next.call.body, /Corrected draft/)
  assert.throws(() => desk.app.review(old.token, true), /invalid approval/)
  assert.equal(desk.app.review(next.token, true), 'executed')
  for (const chat of [false, true]) {
    const rows = timeline(live.b.trace(next.event), { chat })
    assert.deepEqual(
      rows.filter((x) => x.role === 'Approval').map((x) => x.label),
      ['Approved by owner']
    )
    assert.ok(!rows.some((x) => x.label === 'Require owner approval'))
    assert.ok(timeline(live.b.trace(id), { chat }).some((x) => x.label.startsWith('Replaced by')))
  }
})

test('an owner decision during revision prevents staging the replacement', async (t) => {
  let old
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) => {
      if (!state.takenActions)
        return { name: 'capture_observation', args: { body: 'First draft', reason: 'Initial fact.' } }
      if (old) return finish()
      old = desk.app.pending()[0]
      desk.app.review(old.token, false)
      return {
        name: 'capture_observation',
        args: { body: 'Corrected draft', reason: 'New evidence.', replaceApproval: id }
      }
    }
  })
  await live.evaluate()
  assert.ok(old)
  assert.equal(desk.app.pending().length, 0)
  assert.equal(live.b.one('SELECT state FROM operations WHERE token=?', old.token).state, 'rejected')
})

test('PA can revise an Ask output in its own thread without delivering either draft', async (t) => {
  let connection, first, crossThreadOffer, correction
  const { live, desk, add, watch, folder } = fixture(t, {
    proposerTurn: async (c, k, system, state, tools) => {
      const props = tools.find((t) => t.function.name === 'files_create').function.parameters.properties
      if (state.description === 'Different request') {
        crossThreadOffer = !!props.replaceApproval
        if (state.readerValidationError) {
          correction = state.readerValidationError
          return { name: 'reply', args: { reason: 'Unavailable.', message: 'No changes.' } }
        }
      } else if (first) {
        assert.deepEqual(props.replaceApproval.enum, [first])
        assert.match(system, /A failed replacement does not cancel it/)
      }
      return {
        name: 'files_create',
        args: {
          connection,
          name: 'draft.txt',
          body: first ? 'Edited' : 'Initial',
          reason: 'Draft.',
          ...(first && { replaceApproval: first })
        }
      }
    }
  })
  connection = add({ ...watch })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1' })
  first = await live.chat('Draft a file')
  const [old] = desk.app.pending()
  await live.chat('Different request', desk.app.thread({ title: 'Separate' }))
  assert.equal(crossThreadOffer, false)
  assert.match(correction, /No matching pending proposal/)
  assert.equal(desk.app.pending()[0].token, old.token)
  await live.chat('Revise that draft')
  assert.deepEqual(
    desk.app.pending().map((x) => x.call.body),
    ['Edited']
  )
  await assert.rejects(live.review(old.token, true), /Invalid approval/)
  assert.equal(existsSync(join(folder, 'draft.txt')), false)
})

test('a second approval-requiring action is held while one is pending', async (t) => {
  const turns = []
  const { live, desk } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      if (turns.length <= 2)
        return {
          name: 'capture_observation',
          args: { reason: 'Again.', body: 'Cabin code 441' + turns.length }
        }
      return finish()
    }
  })
  await live.evaluate()
  assert.equal(turns.length, 3)
  assert.ok(turns[1].approvalPending)
  assert.match(turns[2].ownerNotice, /An approval is already pending for this input/)
  assert.equal(desk.app.pending().length, 1)
})

test('a second task awaiting review is held while one is outstanding', async (t) => {
  const turns = []
  const { live, desk } = agentSetup(t, {
    complete: async () => 'review',
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      if (turns.length <= 2)
        return {
          name: 'create_task',
          args: {
            reason: 'Task.',
            project: '@memory',
            title: 'Review invoice ' + (turns.length === 1 ? 'request' : 'confirmation')
          }
        }
      return finish()
    }
  })
  await live.evaluate()
  assert.equal(turns.length, 3)
  assert.match(turns[2].ownerNotice, /already pending/)
  const [op] = desk.app.pending()
  assert.equal(op.call.tool, 'projects.create_task')
})

test('the model sees the same approvals the host gate counts', async (t) => {
  const turns = []
  const { live, desk, id } = agentSetup(t, {
    complete: async () => 'review',
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      return turns.length === 1 ? proposeInvoice : finish()
    }
  })
  await live.evaluate()
  // Turn two is sent while the task waits on the review model under Ask policy.
  assert.ok(turns[1].approvalPending?.some((x) => x.tool === 'projects.create_task'))
  assert.equal(pendingApproval(live.b, id), true)
  const [op] = desk.app.pending()
  assert.equal(op.call.tool, 'projects.create_task')
})

test('a reviewed task cannot become a second approval after a permission change', async (t) => {
  const turns = []
  const { live, desk, id, brain } = agentSetup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : 'review'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      if (turns.length === 1)
        return [
          proposeInvoice,
          {
            name: 'capture_observation',
            args: { body: 'Order 42 expected Tuesday.', reason: 'Track delivery.' }
          }
        ]
      return finish()
    }
  })
  desk.dispatch('settings', { key: 'projects.create_task', value: 'allow', base: desk.snapshot().config })
  // The review model is busy: the task stays evaluating across the first pass.
  live.busy.add(brain)
  await live.evaluate()
  const taskState = () =>
    live.b.one("SELECT state FROM operations WHERE json_extract(plan,'$.call.tool')='projects.create_task'")
      .state
  assert.equal(taskState(), 'evaluating')
  desk.dispatch('settings', { key: 'projects.create_task', value: 'ask', base: desk.snapshot().config })
  live.busy.delete(brain)
  await live.evaluate()
  // The note already waits on the owner: the rechecked task is blocked, not queued.
  assert.equal(taskState(), 'blocked')
  const ops = desk.app.pending()
  assert.equal(ops.length, 1)
  assert.equal(ops[0].call.tool, 'memory.note')
  const rows = timeline(desk.dispatch('trace', { id }))
  assert.deepEqual(rows.find((r) => r.data?.child === ops[0].event).call, ops[0].call)
  assert.equal(rows.find((r) => r.data?.tool === 'projects.create_task').call.tool, 'projects.create_task')
  assert.ok(
    live.b.trace(id).steps.some((s) => /Approval already pending for this input/.test(s.outcome ?? ''))
  )
  assert.deepEqual(live.app.files.tasks(), [])
})

test('a model-generated memory proposal consumes the approval slot', async (t) => {
  const turns = []
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      if (turns.length === 1)
        return { name: 'capture_observation', args: { body: 'Cabin code 4417', reason: 'Keep it.' } }
      if (turns.length === 2)
        return {
          name: 'create_task',
          args: { reason: 'Follow up.', project: '@memory', title: 'Review invoice request' }
        }
      return finish()
    }
  })
  await live.evaluate()
  const [op] = desk.app.pending()
  assert.equal(op.call.tool, 'memory.note')
  // The model's note sits on the input or a proposal child, never on the
  // exempt memory.requested event, and it occupies the slot.
  assert.notEqual(live.b.one('SELECT topic FROM events WHERE id=?', op.event).topic, 'memory.requested')
  assert.ok(pendingApproval(live.b, id))
  assert.ok(turns[1].approvalPending?.some((x) => x.tool === 'memory.note'))
  // The next approval-requiring call was held, not queued.
  assert.match(turns[2].ownerNotice ?? '', /not queued/)
  assert.equal(desk.app.pending().length, 1)
})

test('a resumed review after a rejection proposes to a fresh child event', async (t) => {
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) =>
      state.takenActions?.length
        ? finish()
        : {
            name: 'capture_observation',
            args: {
              reason: 'Remember.',
              body: 'Cabin code 441' + (state.priorProposals ? 8 : 7)
            }
          }
  })
  await live.evaluate()
  desk.app.review(desk.app.pending()[0].token, false)
  // A restart re-queues the event; the rejected note still occupies the primary slot.
  desk.app.bus.run("UPDATE events SET state='agent' WHERE id=?", id)
  await live.evaluate()
  const [op] = desk.app.pending()
  assert.equal(op.call.tool, 'memory.note')
  assert.notEqual(op.event, id)
  assert.equal(live.b.one('SELECT topic FROM events WHERE id=?', op.event).topic, 'proposal.requested')
})

test('a resumed review sees the pending approval and holds a duplicate', async (t) => {
  const turns = []
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      if (turns.length === 1 || turns.length === 3)
        return {
          name: 'capture_observation',
          args: { reason: 'Remember.', body: 'Cabin code 441' + turns.length }
        }
      return finish()
    }
  })
  await live.evaluate()
  desk.app.bus.run("UPDATE events SET state='agent' WHERE id=?", id)
  await live.evaluate()
  assert.equal(turns.length, 4)
  assert.ok(turns[2].approvalPending)
  assert.match(turns[3].ownerNotice, /already pending/)
  assert.equal(desk.app.pending().length, 1)
})

test('a turn budget stops the review', async (t) => {
  const turns = []
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      return { name: 'search_inputs', args: { query: 'fuel ' + turns.length, reason: 'Find context' } }
    }
  })
  desk.dispatch('settings', { key: 'toolBudget', value: 3, base: desk.snapshot().config })
  await live.evaluate()
  assert.equal(turns.length, 3)
  assert.ok(live.b.trace(id).steps.some((step) => /turn budget of 3 reached/.test(step.outcome ?? '')))
  assert.deepEqual(desk.app.pending(), [])
})

test('file change reviews identify the file by a private HMAC', async (t) => {
  const turns = []
  const { live, add, folder, watch } = fixture(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : 'review'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      return finish()
    }
  })
  add({ type: 'model', url: 'https://example.test/v1', model: 'example' })
  const id = add(watch)
  await live.sync(id)
  writeFileSync(join(folder, 'note.md'), 'Cabin fuel note')
  await live.sync(id)
  await live.evaluate()
  assert.equal(turns.length, 1)
  const match = turns[0].input.match(/\(file "([0-9a-f]{64})"\)/)
  assert.ok(match, turns[0].input)
  assert.equal(turns[0].file, match[1])
  assert.doesNotMatch(JSON.stringify([turns[0].input, turns[0].file]), /note\.md/)
})

test('watched HMAC edits use the current nested file and the ordinary approval path', async (t) => {
  const turns = []
  const { live, desk, add, folder, watch } = fixture(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : 'review'),
    proposerTurn: async (c, k, system, state, tools) => {
      const schema = tools.find((t) => t.function.name === 'edit').function.parameters
      turns.push({ system, state: structuredClone(state), schema })
      if (state.takenActions?.length) return finish()
      const args = {
        project: '@memory',
        hmac: state.file,
        before: 'Tea',
        after: 'Coffee',
        reason: 'Update list'
      }
      if (turns.length === 1) args.hmac = '0'.repeat(64)
      if (turns.length === 2) args.path = 'other.md'
      return { name: 'edit', args }
    }
  })
  desk.dispatch('sandbox', { enabled: false })
  add({ type: 'model', url: 'https://example.test/v1', model: 'example' })
  const id = add(watch)
  mkdirSync(join(folder, 'private'))
  await live.sync(id)
  const file = join(folder, 'private', 'list.md')
  writeFileSync(file, 'Tea and cake')
  await live.sync(id)
  await live.evaluate()
  const { system, state, schema } = turns[0]
  assert.match(system, /HMAC/)
  assert.deepEqual(schema.properties.hmac.enum, [state.file])
  assert.ok(!schema.required.includes('path'))
  assert.notEqual(state.file, live.b.one('SELECT key FROM file_baseline').key)
  assert.doesNotMatch(JSON.stringify(turns), /list\.md/)
  assert.match(turns[1].state.readerValidationError, /HMAC/)
  assert.match(turns[2].state.readerValidationError, /never both/)
  const [op] = desk.app.pending()
  assert.equal(op.file, realpathSync(file))
  assert.equal(op.after, 'Coffee and cake')
  const [review] = desk.snapshot().pending
  assert.equal(review.sameFile, true)
  assert.equal(review.reason, 'Update list')
  assert.equal(review.before, 'Tea and cake')
  assert.equal(review.input, op.event)
  assert.equal(op.before, undefined)
  writeFileSync(file, 'Different contents')
  const [stale] = desk.snapshot().pending
  assert.equal(stale.stale, true)
  assert.equal(stale.before, undefined)
  writeFileSync(file, 'Tea and cake')
  assert.equal(readFileSync(file, 'utf8'), 'Tea and cake')
  assert.equal(await live.decision(op.token, true), 'executed')
  assert.equal(readFileSync(file, 'utf8'), 'Coffee and cake')
  assert.equal(live.b.one('SELECT before FROM versions WHERE event=?', op.event).before, 'Tea and cake')
  desk.dispatch('settings', { key: 'watcherDelay', value: 60, base: desk.snapshot().config })
  await live.sync(id)
  assert.equal(live.b.all("SELECT id FROM events WHERE topic='file.changed'").length, 1)
  desk.dispatch('settings', { key: 'watcherDelay', value: 0, base: desk.snapshot().config })
  writeFileSync(file, 'Milk and cake')
  await live.sync(id)
  const inputs = live.b.all("SELECT raw FROM quarantine JOIN events ON event=id WHERE topic='file.changed' ORDER BY id")
  assert.equal(inputs.length, 2)
  assert.match(JSON.parse(inputs[1].raw).diff, /-Coffee and cake/)
})

test('watched file HMACs cannot bypass Sandbox, including after a follow-up', async (t) => {
  const turns = []
  const { live, desk, add, folder, watch } = fixture(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : 'review'),
    proposerTurn: async (c, k, system, state, tools) => {
      const schema = tools.find((t) => t.function.name === 'edit').function.parameters
      turns.push({ schema, state })
      if (state.readerValidationError || state.takenActions) return finish()
      return {
        name: 'edit',
        args: { project: '@memory', hmac: state.file, before: 'A', after: 'B', reason: 'Update' }
      }
    }
  })
  add({ type: 'model', url: 'https://example.test/v1', model: 'example' })
  const id = add(watch)
  await live.sync(id)
  const file = join(folder, 'note.md')
  writeFileSync(file, 'A')
  await live.sync(id)
  await live.evaluate()
  assert.ok(turns[0].schema.required.includes('path'))
  assert.equal(turns[0].schema.properties.hmac, undefined)
  assert.deepEqual(desk.app.pending(), [])
  desk.dispatch('sandbox', { enabled: false })
  live.command(live.b.one("SELECT id FROM events WHERE topic='file.changed'").id, 'Update the file')
  await live.evaluate()
  assert.equal(turns.at(-1).state.file, turns[0].state.file)
  const [op] = desk.app.pending()
  desk.dispatch('sandbox', { enabled: true })
  assert.equal(await live.decision(op.token, true), 'blocked')
  assert.equal(readFileSync(file, 'utf8'), 'A')
})

test('a trusting watcher reveals the relative path and offers a separate edit HMAC', async (t) => {
  const turns = []
  const { live, desk, add, folder, watch } = fixture(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : 'review'),
    proposerTurn: async (c, k, system, state, tools) => {
      const [hmac] = tools.find((t) => t.function.name === 'edit').function.parameters.properties.hmac.enum
      turns.push({ ...structuredClone(state), hmac })
      if (state.takenActions) return finish()
      return {
        name: 'edit',
        args: { project: '@memory', hmac, before: 'fuel', after: 'food', reason: 'Update' }
      }
    }
  })
  desk.dispatch('sandbox', { enabled: false })
  add({ type: 'model', url: 'https://example.test/v1', model: 'example' })
  const id = add({ ...watch, trustFileNames: true })
  await live.sync(id)
  writeFileSync(join(folder, 'note.md'), 'Cabin fuel note')
  await live.sync(id)
  await live.evaluate()
  assert.equal(turns.length, 2)
  assert.match(turns[0].hmac, /^[a-f0-9]{64}$/)
  assert.equal(desk.app.pending()[0].file, realpathSync(join(folder, 'note.md')))
  assert.match(turns[0].input, /A new file change \(file "note\.md"\)/)
  assert.equal(turns[0].file, 'note.md')
})

test('mail backfill imports history silently and deduplicates', async (t) => {
  const polls = []
  const { live, add, mail } = fixture(t, {
    poll: async (c, key, home, cursor, latest, backfill) => {
      polls.push({ cursor, latest, backfill })
      return {
        cursor: { validity: '7', last: 3 },
        records: [1, 2, 3].map((n) => ({
          key: '7/' + n,
          from: 'sender@example.test',
          to: 'owner@example.test',
          subject: 'History ' + n,
          date: '',
          body: 'Historical body ' + n,
          change: 'received'
        }))
      }
    }
  })
  const id = add(mail, 'pw')
  assert.equal(await live.backfill(id, 3), 'Backfilled 3 message(s)')
  assert.deepEqual(polls[0], { cursor: null, latest: false, backfill: 3 })
  const rows = live.b.all("SELECT state FROM events WHERE topic='email.received'")
  assert.equal(rows.length, 3)
  assert.ok(rows.every((row) => row.state === 'done'))
  const raws = live.b.all('SELECT raw FROM quarantine').map((row) => JSON.parse(row.raw))
  assert.ok(raws.some((raw) => raw.body.includes('Historical body 1')))
  // A second run imports nothing twice.
  assert.equal(await live.backfill(id, 3), 'Backfilled 0 message(s)')
  assert.equal(live.b.all("SELECT id FROM events WHERE topic='email.received'").length, 3)
})

test('mail backfill preserves a queued live review', async (t) => {
  const record = {
    key: '7/1',
    from: 'sender@example.test',
    subject: 'demo',
    body: 'hello',
    change: 'received'
  }
  const { live, add, mail } = fixture(t, {
    poll: async () => ({ records: [record], cursor: { validity: '7', last: 1 } })
  })
  const id = add(mail, 'pw')
  const event = live.app.ingest(live.find(id), record, false)
  assert.equal(await live.backfill(id), 'Backfilled 0 message(s)')
  assert.equal(live.b.one('SELECT state FROM events WHERE id=?', event).state, 'queued')
})

test('iCal backfill imports existing items once through the real adapter', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:abc\r\nSUMMARY:Hello\r\nEND:VEVENT\r\nEND:VCALENDAR'
      )
  )
  const { live, add } = fixture(t)
  const id = add({ type: 'calendar', kind: 'ical', url: 'https://example.test/demo.ics' })
  assert.equal(await live.backfill(id), 'Backfilled 1 event(s)')
  assert.equal(await live.backfill(id), 'Backfilled 0 event(s)')
  assert.equal(live.b.one("SELECT state FROM events WHERE topic='calendar.changed'").state, 'done')
})

test('calendar backfill imports all events silently', async (t) => {
  const { live, add } = fixture(t, {
    poll: async () => ({
      cursor: { 'event-1': { rev: 'r1' } },
      records: [
        { key: 'k1', change: 'added', body: 'Standup moved to nine' },
        { key: 'k2', change: 'added', body: 'Dentist appointment' }
      ]
    })
  })
  const id = add({ type: 'calendar', url: 'https://example.test/calendar/' })
  assert.equal(await live.backfill(id), 'Backfilled 2 event(s)')
  const rows = live.b.all("SELECT state FROM events WHERE topic='calendar.changed'")
  assert.equal(rows.length, 2)
  assert.ok(rows.every((row) => row.state === 'done'))
  const raws = live.b.all('SELECT raw FROM quarantine').map((row) => JSON.parse(row.raw))
  assert.ok(raws.some((raw) => raw.body === 'Standup moved to nine'))
})

// Compact RFC 5545 stamp for starts relative to the test run, so pull-window
// assertions do not depend on the calendar date the suite runs on.
const compactStamp = (ms) => {
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(
    d.getUTCHours()
  )}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`
}

test('calendar sync pulls upcoming items once each, capped per check', async (t) => {
  const items = Array.from({ length: 30 }, (_, n) => ({
    key: 'k' + n,
    change: 'added',
    body: 'DTSTART:' + compactStamp(Date.now() + 86400000) + '\r\nSUMMARY:Item ' + n
  }))
  const { live, add } = fixture(t, {
    poll: async () => ({ cursor: { all: 'r1' }, records: [], upcoming: items })
  })
  const id = add({ type: 'calendar', url: 'https://example.test/calendar/' })
  assert.match(await live.sync(id), /25 upcoming pulled in/)
  assert.match(await live.sync(id), /5 upcoming pulled in/)
  assert.equal(live.b.all("SELECT id FROM events WHERE topic='calendar.changed'").length, 30)
  // Stable origins make later checks and retries idempotent.
  assert.equal(await live.sync(id), '0 input(s) checked')
  const origin = live.b.one(
    "SELECT origin FROM events WHERE topic='calendar.changed' ORDER BY id LIMIT 1"
  ).origin
  assert.ok(origin.startsWith('calendar/upcoming/' + id + '/'))
  assert.ok(
    live.b
      .all('SELECT raw FROM quarantine')
      .some(({ raw }) => JSON.parse(raw).body.includes('SUMMARY:Item 29'))
  )
})

test('calendar sync reviews changes and skips delta records already pulled as upcoming', async (t) => {
  const dupBody = 'DTSTART:' + compactStamp(Date.now() + 86400000)
  const upcoming = [{ key: 'dup', change: 'added', body: dupBody }]
  const records = [
    { key: 'dup', change: 'changed', body: 'Standup moved' },
    { key: 'other', change: 'added', body: 'Dentist appointment' }
  ]
  let first = true
  const { live, add } = fixture(t, {
    poll: async () => {
      const response = first
        ? { cursor: { c: 'r1' }, records, upcoming }
        : { cursor: { c: 'r1' }, records: [], upcoming }
      first = false
      return response
    }
  })
  const id = add({ type: 'calendar', url: 'https://example.test/calendar/' })
  await live.sync(id)
  await live.sync(id)
  const rows = live.b.all("SELECT origin FROM events WHERE topic='calendar.changed'")
  assert.equal(rows.length, 2)
  assert.equal(rows.filter((r) => r.origin.startsWith('calendar/upcoming/')).length, 1)
  // The upcoming pull keeps the first sight of the item; the delta record for
  // the same key is dropped instead of reviewing it twice.
  const dup = live.b.one(
    'SELECT quarantine.raw AS raw FROM events JOIN quarantine ON quarantine.event = events.id WHERE events.origin = ?',
    'calendar/upcoming/' + id + '/dup'
  )
  assert.equal(JSON.parse(dup.raw).body, dupBody)
})

test('calendar upcoming pull respects the read-ahead horizon', async (t) => {
  const day = 86400000
  const items = [
    { key: 'near', change: 'added', body: 'DTSTART:' + compactStamp(Date.now() + day) },
    { key: 'far', change: 'added', body: 'DTSTART:' + compactStamp(Date.now() + 400 * day) }
  ]
  const { desk, live, add } = fixture(t, {
    poll: async () => ({ cursor: { all: 'r1' }, records: [], upcoming: items })
  })
  desk.dispatch('settings', {
    key: 'calendarHorizonDays',
    value: 30,
    base: desk.snapshot().config
  })
  const id = add({ type: 'calendar', url: 'https://example.test/calendar/' })
  assert.match(await live.sync(id), /1 upcoming pulled in/)
  assert.equal(live.b.all("SELECT id FROM events WHERE topic='calendar.changed'").length, 1)
  // Zero disables the pull; change detection keeps running.
  desk.dispatch('settings', {
    key: 'calendarHorizonDays',
    value: 0,
    base: desk.snapshot().config
  })
  assert.equal(await live.sync(id), '0 input(s) checked')
  assert.equal(live.b.all("SELECT id FROM events WHERE topic='calendar.changed'").length, 1)
})

test('watcher backfill imports every file once and keeps the baseline', async (t) => {
  const { live, add, folder, watch } = fixture(t)
  writeFileSync(join(folder, 'a.md'), 'alpha')
  writeFileSync(join(folder, 'b.txt'), 'beta')
  const id = add(watch)
  assert.equal(await live.backfill(id), 'Backfilled 2 file(s)')
  const rows = live.b.all("SELECT state FROM events WHERE topic='file.changed'")
  assert.equal(rows.length, 2)
  assert.ok(rows.every((row) => row.state === 'done'))
  const raws = live.b.all('SELECT raw FROM quarantine').map((row) => JSON.parse(row.raw))
  assert.ok(raws.some((raw) => raw.content === 'alpha' && raw.change === 'added'))
  // A second run does not duplicate anything.
  assert.equal(await live.backfill(id), 'Backfilled 0 file(s)')
  assert.equal(live.b.all("SELECT id FROM events WHERE topic='file.changed'").length, 2)
  const source = live.b.one('SELECT cursor, status FROM sources WHERE id=?', id)
  assert.equal(source.status, 'Backfilled')
  assert.equal(Object.keys(JSON.parse(source.cursor)).length, 2)
  // Ordinary watching continues from the new baseline.
  writeFileSync(join(folder, 'a.md'), 'alpha changed')
  await live.sync(id)
  assert.equal(live.b.all("SELECT id FROM events WHERE topic='file.changed'").length, 3)
})

test('a mid-run rejection is reported to the proposer', async (t) => {
  const turns = []
  const { live, desk } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      if (turns.length === 2) desk.app.review(desk.app.pending()[0].token, false)
      if (turns.length <= 2)
        return {
          name: 'capture_observation',
          args: { reason: 'Again.', body: 'Cabin code 441' + turns.length }
        }
      return finish()
    }
  })
  await live.evaluate()
  assert.equal(turns.length, 3)
  assert.ok(!turns[0].ownerNotice && !turns[1].ownerNotice)
  assert.match(turns[2].ownerNotice, /Owner rejected proposals in this review: memory\.note: 1/)
  assert.doesNotMatch(JSON.stringify(turns), /Cabin code/)
  assert.equal(desk.app.pending().length, 1)
})

test('a resumed review sees earlier proposal outcomes for the input', async (t) => {
  const turns = []
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      if (turns.length === 1)
        return { name: 'capture_observation', args: { reason: 'Remember.', body: 'Cabin code 4417.' } }
      return finish()
    }
  })
  await live.evaluate()
  assert.equal(turns.length, 2)
  desk.app.review(desk.app.pending()[0].token, false)
  // A restart re-queues the event; the fresh run must see what happened to its proposals.
  desk.app.bus.run("UPDATE events SET state='agent' WHERE id=?", id)
  await live.evaluate()
  assert.equal(turns.length, 3)
  assert.ok(!turns[0].priorProposals)
  assert.deepEqual(turns[2].priorProposals, [{ tool: 'memory.note', state: 'rejected', count: 1 }])
  assert.doesNotMatch(JSON.stringify(turns[2]), /4417/)
})

test('Dreamer maintenance is limited to two exact profiles and checks the complete result', async (t) => {
  let action, request
  const { live, desk, add } = fixture(t, {
    proposerTurn: async (c, key, system, state) => {
      request = state
      return action
    }
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  const change = (key, value) => desk.dispatch('settings', { key, value, base: desk.snapshot().config })
  change('dreamUserLimit', 4)
  change('dreamMemoryLimit', 6)
  const run = async (path, after, before) => {
    action = {
      name: before ? 'edit' : 'write',
      args: { project: '@memory', path, after, ...(before && { before }), reason: 'Consolidate' }
    }
    desk.dispatch('dream', { name: 'anticipation' })
    await live.evaluate()
    return desk.snapshot().events.find((e) => e.topic === 'dream.run')
  }
  const read = (path) => desk.app.files.read(path, '@memory')
  const first = await run('USER.md', 'abcd')
  assert.equal(first.action, 'executed')
  assert.equal(first.steps.find((s) => s.proposerRequest).inputMessage, request.input)
  assert.equal(request.characterLimits['USER.md'], 4)
  assert.equal(request.characterLimits['SOUL.md'], 6)
  assert.equal((await run('USER.md', 'xy', 'a')).state, 'failed')
  assert.equal(read('USER.md'), 'abcd')
  assert.equal((await run('USER.md', 'z', 'a')).action, 'executed')
  assert.equal(read('USER.md'), 'zbcd')
  assert.equal((await run('MEMORY.md', '123456')).action, 'executed')
  assert.equal((await run('MEMORY.md', '1234567')).state, 'failed')
  assert.equal(read('MEMORY.md'), '123456')
  for (const file of ['SOUL.md', 'AGENT.md']) {
    assert.equal((await run(file, '1234567')).state, 'failed')
    assert.equal((await run(file, 'short')).action, 'pending')
  }
  const [pending] = desk.app.pending()
  change('dreamMemoryLimit', 4)
  await live.decision(pending.token, true)
  assert.notEqual(read(pending.call.path), 'short')
  change('workspace.write', 'allow')
  assert.equal((await run('SOUL.md', 'calm')).action, 'executed')
  change('memory.maintain', 'ask')
  assert.equal((await run('USER.md', 'tea')).action, 'pending')
  change('memory.maintain', 'off')
  assert.equal((await run('USER.md', 'milk')).state, 'failed')
  assert.equal(read('USER.md'), 'zbcd')
})

test('Dreamer avoids recursive prioritisation and preserves concurrent owner edits', async (t) => {
  let concurrent = false
  const { live, desk, add } = fixture(t, {
    proposerTurn: async (c, key, system, state) => {
      if (concurrent) desk.app.save('@memory', 'USER.md', state.markdown['USER.md'], 'Owner edit')
      return { name: 'write', args: { project: '@memory', path: 'USER.md', after: 'Tea', reason: 'Profile' } }
    }
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  const schedule = (enabled) =>
    desk.dispatch('schedule', { name: 'prioritisation', enabled, base: desk.snapshot().scheduleBase })
  schedule(true)
  desk.dispatch('dream', { name: 'prioritisation' })
  await live.evaluate()
  assert.equal(desk.app.files.read('USER.md', '@memory'), 'Tea')
  assert.equal(desk.snapshot().events.filter((e) => e.topic === 'dream.run').length, 1)
  schedule(false)
  concurrent = true
  desk.dispatch('dream', { name: 'anticipation' })
  await live.evaluate()
  assert.equal(desk.app.files.read('USER.md', '@memory'), 'Owner edit')
})

test('order reply and memory have independent approvals even with Allow', async (t) => {
  let connection,
    deliveries = 0
  const { live, desk, add, mail, id } = agentSetup(t, {
    deliver: async () => {
      deliveries++
    },
    proposerTurn: async (c, k, system, state) => {
      if (state.takenActions?.length >= 2) return finish()
      if (state.takenActions?.length)
        return {
          name: 'capture_observation',
          args: { body: 'Order 42 expected Tuesday.', reason: 'Track delivery.' }
        }
      return {
        name: 'email_send',
        args: {
          connection,
          to: 'shop@example.test',
          title: 'Order status',
          body: 'Could you confirm delivery?',
          reason: 'Clarify delivery.'
        }
      }
    }
  })
  connection = add(
    { ...mail, smtp: 'smtp.example.test', from: 'owner@example.test', 'email.send': 'allow' },
    'secret'
  )
  await live.evaluate()
  // Allow delivered the email without a decision; the memory note still needs one.
  assert.equal(deliveries, 1)
  const [note] = desk.app.pending()
  assert.equal(note.call.tool, 'memory.note')
  assert.equal(live.b.trace(note.event).event.parent, id)
  assert.equal(desk.app.review(note.token, true), 'executed')
})

test('invalid proposal pairs leave no pending operations', async (t) => {
  for (const pair of [
    [proposeInvoice, proposeInvoice],
    [proposeInvoice, { name: 'capture_observation', args: { body: '', reason: 'Invalid' } }],
    [{ name: 'capture_observation', args: { body: 'Order 42', reason: 'Track' } }, finish()]
  ]) {
    const { live, desk } = agentSetup(t, { proposerTurn: async () => pair })
    await live.evaluate()
    assert.deepEqual(desk.app.pending(), [])
  }
})

test('two approval-requiring actions are rejected; a single one proceeds', async (t) => {
  const { live, desk } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) => {
      if (state.takenActions?.length) return finish()
      if (state.readerValidationError)
        return { name: 'capture_observation', args: { body: 'Order 42', reason: 'Keep reference.' } }
      return [
        { name: 'capture_observation', args: { body: 'Order 42', reason: 'Keep reference.' } },
        {
          name: 'create_task',
          args: {
            project: '@memory',
            title: 'Collect order 42 on Tuesday',
            reason: 'Collection required.'
          }
        }
      ]
    }
  })
  await live.evaluate()
  const [note] = desk.app.pending()
  assert.equal(note.call.tool, 'memory.note')
  assert.equal(desk.app.review(note.token, true), 'executed')
  assert.deepEqual(desk.app.pending(), [])
})

test('proposal limit controls distinct calls without requiring memory or a particular tool mix', async (t) => {
  for (const limit of [1, 2, 3, 10]) {
    let observed
    const { live, desk } = agentSetup(t, {
      // The single regular model also reviews proposed tasks.
      complete: async () => 'review',
      proposerTurn: async (c, k, system, state) => {
        observed = state.proposalLimit
        if (state.takenActions?.length) return finish()
        return ['Review invoice request', 'Review invoice confirmation', 'Review invoice cancellation'].map(
          (title) => ({
            name: 'create_task',
            args: { title, project: '@memory', reason: 'Separate work' }
          })
        )
      }
    })
    const set = (value) =>
      desk.dispatch('settings', { key: 'proposalLimit', value, base: desk.snapshot().config })
    assert.equal(desk.app.options().proposalLimit, 2)
    for (const invalid of [0, 11, 1.5, '3']) assert.throws(() => set(invalid))
    // Auto-approved tasks keep batching meaningful; stacked owner approvals do not.
    desk.dispatch('settings', {
      key: 'projects.create_task',
      value: 'allow',
      base: desk.snapshot().config
    })
    set(limit)
    await live.evaluate()
    assert.equal(observed, limit)
    assert.equal(live.app.files.tasks().length, limit < 3 ? 0 : 3)
  }
})

test('an invalid later draft rolls back earlier proposals', async (t) => {
  let connection
  const { live, desk, add, mail } = agentSetup(t, {
    proposerTurn: async () => [
      proposeInvoice,
      {
        name: 'email_send',
        args: { connection, to: 'invalid', title: 'Order', body: 'Hello', reason: 'Reply' }
      }
    ]
  })
  connection = add({ ...mail, smtp: 'smtp.example.test', from: 'owner@example.test' }, 'secret')
  await live.evaluate()
  assert.deepEqual(desk.app.pending(), [])
})

test('Dreamer files private notes under @memory/dreamer and cannot touch host records', async (t) => {
  const turns = []
  let path = 'dreamer/working/food.md'
  const { desk, live, add } = fixture(t, {
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      return {
        name: 'write',
        args: { project: '@memory', path, after: 'Tentative preference', reason: 'Preserve uncertainty' }
      }
    }
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  desk.dispatch('settings', { key: 'toolBudget', value: 2, base: desk.snapshot().config })
  const run = async () => {
    desk.dispatch('dream', { name: 'reflection' })
    await live.evaluate()
    return desk.snapshot().events.find((e) => e.topic === 'dream.run')
  }
  const first = await run()
  assert.equal(first.action, 'executed')
  assert.equal(desk.app.files.read(path, '@memory'), 'Tentative preference')
  assert.ok(desk.app.files.read('dreamer/dreams/' + first.id + '-reflection.md', '@memory').includes(path))
  assert.equal(desk.app.pending().length, 0)
  // Host session records are reserved, and the persona lives in settings, out of the dreamer's reach.
  path = 'dreamer/dreams/hosted.md'
  const second = await run()
  // A reserved destination is refused as recoverable guidance; the fixed
  // retry loop ends at the budget and nothing is written.
  assert.equal(second.state, 'done')
  assert.equal(desk.app.files.read(path, '@memory'), '')
  assert.deepEqual(turns[1].previousActivity, [])
  assert.deepEqual(desk.dispatch('trace', { id: second.id, chat: true }).earlier, [])
  assert.match(desk.app.options().dreamerPrompt, /Proposer/)
  path = '../memory/USER.md'
  // An escaping path is refused as recoverable guidance; the host record stays untouched.
  assert.equal((await run()).state, 'done')
  assert.doesNotMatch(desk.app.files.read('USER.md', '@memory'), /Tentative preference/)
  path = 'dreamer/another.md'
  desk.dispatch('settings', { key: 'workspace.write', value: 'off', base: desk.snapshot().config })
  await run()
  assert.equal(desk.app.files.read(path, '@memory'), '')
})

test('Dreamer receives opted-in PA turns and model-bound checked answers without raw input', async (t) => {
  const turns = []
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async (c, k, s, state) => {
      if (state.worker) {
        turns.push(state)
        return finish()
      }
      if (state.history.length) return finish()
      return askBatch([{ type: 'integer', prompt: 'How many days?', min: 0, max: 10 }])
    },
    complete: async () => '[3]'
  })
  await live.evaluate()
  desk.app.chat('I prefer mint tea')
  desk.app.drain()
  const run = async () => {
    desk.dispatch('dream', { name: 'assimilation' })
    await live.evaluate()
    return turns.at(-1).reviewEvidence
  }
  assert.equal(await run(), undefined)
  desk.dispatch('settings', { key: 'dreamChats', value: true, base: desk.snapshot().config })
  const evidence = await run()
  assert.equal(evidence.conversations.at(-1).owner, 'I prefer mint tea')
  assert.ok(evidence.conversations.at(-1).pa)
  assert.equal(evidence.reviews[0].id, id)
  assert.equal(evidence.reviews[0].answers[0].answer, 3)
  assert.doesNotMatch(JSON.stringify(evidence), /4417|SECRET/)
})

test('PA batches a search with an Allow external output and delivers it without approval', async (t) => {
  let connection
  const turns = []
  const { live, desk, add, watch, folder } = fixture(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (state.worker !== 'chat.received') return finish()
      if (state.previousActivity?.some((a) => a.tool === 'files.create'))
        return { name: 'reply', args: { message: 'Saved.', reason: 'Done.' } }
      return [
        { name: 'search_inputs', args: { query: 'paris', reason: 'Find it.' } },
        {
          name: 'files_create',
          args: { reason: 'Save the note.', connection, name: 'paris.txt', body: 'Paris' }
        }
      ]
    }
  })
  connection = add({ ...watch, 'files.create': 'allow' })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1' })
  desk.app.receive({ id: 'a', from: 'secret@example.test', body: 'SECRET paris notes' })
  desk.app.drain()
  await live.evaluate()
  const turn = await live.chat('Find paris notes and save a copy')
  // The batch ran together: the search returned and the Allow output delivered
  // after the staging transaction committed, without an approval.
  assert.equal(desk.app.pending().length, 0)
  assert.equal(readFileSync(join(folder, 'paris.txt'), 'utf8'), 'Paris')
  const trace = live.b.trace(turn)
  const { messages } = await phoneRequest(live, { op: 'read', thread: 'main', progress: true }, true, true)
  assert.deepEqual(
    messages.map((m) => m.role),
    ['You', 'Work', 'PA']
  )
  assert.deepEqual(
    messages[1].items.flatMap((item) => item.tool || []),
    ['search_inputs', 'files_create']
  )
  assert.equal(messages[2].text, 'Saved.')
  assert.ok(trace.steps.some((s) => s.inputSearch))
  assert.ok(trace.steps.some((s) => s.selected && s.gate === 'proposal'))
  assert.equal(live.b.one('SELECT state FROM operations WHERE event=?', turn).state, 'executed')
  assert.doesNotMatch(JSON.stringify(turns), /SECRET/)
})

test('PA batches a search with an Ask external output and waits for the owner', async (t) => {
  let connection
  const { live, desk, add, watch, folder } = fixture(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[]'),
    proposerTurn: async (c, k, system, state) => {
      if (state.worker !== 'chat.received') return finish()
      if (state.previousActivity?.some((a) => a.tool === 'files.create'))
        return { name: 'reply', args: { message: 'Saved.', reason: 'Done.' } }
      return [
        { name: 'search_inputs', args: { query: 'paris', reason: 'Find it.' } },
        {
          name: 'files_create',
          args: { reason: 'Save the note.', connection, name: 'paris.txt', body: 'Paris' }
        }
      ]
    }
  })
  connection = add({ ...watch })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1' })
  desk.app.receive({ id: 'a', from: 'secret@example.test', body: 'paris notes' })
  desk.app.drain()
  await live.evaluate()
  const turn = await live.chat('Find paris notes and save a copy')
  // The Ask output waits for the owner; nothing was delivered yet.
  const [op] = desk.app.pending()
  assert.equal(op.call.tool, 'files.create')
  assert.equal(existsSync(join(folder, 'paris.txt')), false)
  assert.ok(live.b.trace(turn).steps.some((s) => s.inputSearch))
  assert.equal(await live.decision(op.token, true), 'executed')
  assert.equal(readFileSync(join(folder, 'paris.txt'), 'utf8'), 'Paris')
})

test('off external outputs stay unavailable to PA', async (t) => {
  let offered
  const { live, add, watch } = fixture(t, {
    proposerTurn: async (c, k, system, state, tools) => {
      if (state.worker === 'chat.received') offered = tools?.map((x) => x.function.name)
      return finish()
    }
  })
  add({ ...watch, 'files.create': 'off' })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1' })
  await live.chat('Make a file')
  assert.ok(offered && !offered.includes('files_create'))
})

test('scheduled notify.user requires explicit permission and publishes only to Inbox with a durable read receipt', async (t) => {
  const args = { title: 'Morning briefing', message: 'First line\nSecond line', reason: 'Requested' }
  let turns = 0
  const { desk, live, add } = fixture(t, {
    proposerTurn: async (c, k, system, state, tools) => {
      assert.ok(tools.some((tool) => tool.function.name === 'notify_user'))
      return { name: 'notify_user', args: ++turns === 1 ? { ...args, url: 'https://invalid.test' } : args }
    }
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  desk.dispatch('job', {
    title: 'Brief me',
    time: '09:00',
    date: '2027-01-01',
    repeat: 'once',
    timeZone: 'UTC',
    enabled: true,
    target: '@memory',
    base: desk.snapshot().jobBase
  })
  const now = new Date('2027-01-01T09:00:00Z')
  desk.schedule(now)
  await live.evaluate()
  desk.schedule(now)
  await live.evaluate()
  assert.equal(turns, 2)
  assert.deepEqual(desk.snapshot().messages, [])
  const [request] = desk.snapshot().pending
  assert.equal(request.call.tool, 'notify.user')
  assert.equal(request.destination, 'Inbox')
  const alerts = phoneUpdates(desk.app).inbox
  assert.equal(alerts.length, 1)
  assert.equal(await live.decision(request.token, true), 'executed')
  const unread = phoneUpdates(desk.app).inbox
  assert.equal(unread.length, 1)
  assert.notDeepEqual(unread, alerts)
  assert.doesNotMatch(JSON.stringify(unread), /briefing|First line/)
  assert.deepEqual(desk.snapshot().tiles, [])
  const { messages, pending } = desk.snapshot()
  assert.equal(messages.length, 1)
  assert.equal(pending.length, 0)
  const [{ id, title, message, read }] = messages
  assert.deepEqual([title, message, read], [args.title, args.message, false])
  assert.throws(() => desk.dispatch('readMessage', { id: -1 }), /unavailable/)
  desk.dispatch('readMessage', { id })
  desk.dispatch('readMessage', { id })
  assert.equal(desk.app.bus.trace(id).steps.filter((s) => s.inboxRead).length, 1)
  assert.deepEqual(phoneUpdates(desk.app).inbox, [])
  const reopened = new Desktop(desk.app.files.root)
  try {
    assert.equal(reopened.snapshot().messages[0].read, true)
    reopened.dispatch('dismissMessage', { id })
    assert.deepEqual(desk.snapshot().messages, [])
  } finally {
    reopened.app.bus.db.close()
  }
})

test('notify.draw and notify.user recheck separate modes and never promote ordinary replies', async (t) => {
  let offered,
    name = 'notify_draw'
  const bars = [{ label: 'Open', value: 3 }]
  const { desk, live, add } = fixture(t, {
    proposerTurn: async (c, k, system, state, tools) => {
      offered = tools.map((t) => t.function.name)
      const args = { title: 'Progress', message: 'Scheduled report', reason: 'Requested' }
      if (name === 'notify_draw')
        Object.assign(args, {
          columns: 1,
          rows: 2,
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          bars
        })
      return { name, args }
    }
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  desk.dispatch('job', {
    title: 'Brief me',
    time: '09:00',
    date: '2027-01-01',
    repeat: 'daily',
    timeZone: 'UTC',
    enabled: true,
    target: '@memory',
    base: desk.snapshot().jobBase
  })
  const mode = (key, value) => desk.dispatch('settings', { key, value, base: desk.snapshot().config })
  const run = async (day) => {
    desk.schedule(new Date('2027-01-0' + day + 'T09:00:00Z'))
    await live.evaluate()
    return desk.snapshot()
  }
  mode('notify.user', 'allow')
  const first = await run(1)
  assert.deepEqual(first.tiles, [])
  assert.equal(first.pending[0].call.tool, 'notify.draw')
  mode('notify.draw', 'off')
  assert.equal(await live.decision(first.pending[0].token, true), 'blocked')
  const disabled = await run(2)
  assert.ok(!offered.includes('notify_draw'))
  assert.deepEqual(disabled.tiles, [])
  assert.deepEqual(disabled.pending, [])
  mode('notify.draw', 'allow')
  mode('notify.user', 'off')
  bars[0].html = '<script>'
  assert.deepEqual((await run(3)).tiles, [])
  delete bars[0].html
  const fourth = await run(4)
  assert.ok(!offered.includes('notify_user'))
  assert.deepEqual(fourth.tiles[0].bars, bars)
  assert.deepEqual(fourth.messages, [])
  const fifth = await run(5)
  const phone = () => phoneRequest(live, { op: 'workspace' })
  assert.deepEqual(
    (await phone()).tiles.map((tile) => tile.bars),
    [bars]
  )
  assert.equal(fifth.tiles.length, 1)
  assert.notEqual(fourth.tiles[0].id, fifth.tiles[0].id)
  const act = (op, id, expanded = true) => phoneRequest(live, { op, id }, expanded)
  const tile = fifth.tiles[0].id
  assert.equal((await act('history', tile)).history.control, 'dismissTile')
  await assert.rejects(act('readMessage', tile))
  await assert.rejects(act('dismissMessage', tile))
  await assert.rejects(act('dismissTile', tile, false))
  assert.deepEqual((await act('dismissTile', tile)).tiles, [])
  assert.equal((await act('history', tile)).history.control, undefined)
  assert.deepEqual(desk.snapshot().tiles, [])
  assert.deepEqual((await phone()).tiles, [])
  name = 'notify_user'
  mode('notify.user', 'ask')
  const sixth = await run(6)
  assert.equal(await live.decision(sixth.pending[0].token, false), 'rejected')
  assert.deepEqual(desk.snapshot().messages, [])
  mode('notify.user', 'allow')
  assert.deepEqual((await phone()).inbox, [])
  assert.equal((await run(7)).messages.length, 1)
  const [message] = (await phone()).inbox
  assert.equal(message.read, false)
  await assert.rejects(act('dismissTile', message.id))
  await assert.rejects(act('readMessage', message.id, false))
  assert.equal((await act('history', message.id)).history.control, 'readMessage')
  await act('readMessage', message.id)
  await act('readMessage', message.id)
  assert.equal(desk.snapshot().messages[0].read, true)
  assert.equal(desk.app.bus.trace(message.id).steps.filter((s) => s.inboxRead).length, 1)
  assert.equal((await phone()).inbox[0].read, true)
  assert.equal((await act('history', message.id)).history.canDismissMessage, true)
  const [unread] = (await run(8)).messages
  assert.equal(phoneUpdates(desk.app).inbox.length, 1)
  await assert.rejects(act('dismissMessage', unread.id, false))
  await act('dismissMessage', unread.id)
  const remaining = await act('dismissMessage', unread.id)
  assert.deepEqual(
    remaining.inbox.map((item) => item.id),
    [message.id]
  )
  assert.deepEqual(phoneUpdates(desk.app).inbox, [])
  assert.equal(desk.app.bus.trace(unread.id).steps.filter((s) => s.inboxDismissed).length, 1)
  const { history } = await act('history', unread.id)
  assert.equal(history.control, undefined)
  assert.equal(history.canDismissMessage, undefined)
  await act('dismissMessage', message.id)
  const reopened = new Desktop(desk.app.files.root)
  try {
    assert.deepEqual(reopened.snapshot().messages, [])
  } finally {
    reopened.app.bus.db.close()
  }
  assert.deepEqual(desk.snapshot().tiles, [])
})

test('scripted tiles check permission at approval, publish verified views only and expire without restoring an earlier run', async (t) => {
  let script = 'return html + "<b>" + tab + "</b>"'
  const expires = Date.now() + 3600000
  const { desk, live, add } = fixture(t, {
    proposerTurn: async () => ({
      name: 'notify_draw',
      args: {
        title: 'Work',
        message: 'Totals',
        reason: 'Requested',
        columns: 2,
        rows: 1,
        expiresAt: new Date(expires).toISOString(),
        html: '<p>Work</p>',
        tabs: ['Today', 'Tomorrow'],
        script
      }
    })
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  desk.dispatch('job', {
    title: 'Show a widget',
    time: '09:00',
    date: '2027-01-01',
    repeat: 'daily',
    timeZone: 'UTC',
    enabled: true,
    target: '@memory',
    base: desk.snapshot().jobBase
  })
  const set = (key, value) => desk.dispatch('settings', { key, value, base: desk.snapshot().config })
  const run = async (day) => {
    desk.schedule(new Date('2027-01-0' + day + 'T09:00:00Z'))
    await live.evaluate()
    return desk.snapshot().pending[0]
  }
  set('notify.draw', 'allow')
  const blocked = await run(1)
  assert.equal(blocked.policy, 'ask')
  assert.equal(desk.snapshot().tiles.length, 0)
  set('widgetScript', 'off')
  assert.equal(await live.decision(blocked.token, true), 'blocked')
  set('widgetScript', 'ask')
  const first = await run(2)
  assert.equal(await live.decision(first.token, true), 'executed')
  const [original] = desk.snapshot().tiles
  assert.equal(original.views[1].nodes[1].children[0], 'Tomorrow')
  const phone = async () => (await phoneRequest(live, { op: 'workspace' })).tiles
  const [mobile] = await phone()
  assert.deepEqual(mobile.views, original.views)
  assert.equal(mobile.expiresAt, new Date(expires).toISOString())
  assert.equal(mobile.columns, 2)
  assert.equal(mobile.rows, 1)
  assert.ok(!('script' in mobile) && !('html' in mobile))
  script = 'return index ? "<script>bad()</script>" : "ok"'
  const failed = await run(3)
  assert.equal(await live.decision(failed.token, true), 'failed')
  assert.deepEqual(desk.snapshot().tiles, [original])
  set('widgetScript', 'allow')
  script = 'return "<b>New</b>"'
  assert.equal(await run(4), undefined)
  assert.notEqual(desk.snapshot().tiles[0].id, original.id)
  t.mock.method(Date, 'now', () => expires)
  assert.deepEqual(desk.snapshot().tiles, [])
  assert.deepEqual(await phone(), [])
})

test('historical commands use current policy and bind fresh approvals after edits, pauses and removal', async (t) => {
  const turns = []
  const { desk, live, add } = fixture(t, {
    proposerTurn: async (c, k, system, state, tools) => {
      turns.push({ state, tools: tools.map((tool) => tool.function.name) })
      return { name: 'add_note', args: { project: '@memory', title: 'Save findings', reason: 'Requested' } }
    }
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  const save = (job) => desk.dispatch('job', { ...job, base: desk.snapshot().jobBase })
  save({
    title: 'Complete the old report',
    time: '09:00',
    repeat: 'daily',
    timeZone: 'UTC',
    enabled: true,
    target: '@memory'
  })
  desk.schedule(new Date('2027-01-01T09:00:00Z'))
  await live.evaluate()
  const [old] = desk.app.pending()
  assert.equal(turns[0].state.turnBudget, 32)
  const job = desk.snapshot().jobs[0]
  save({ ...job, title: 'New report', enabled: false })
  desk.dispatch('settings', { key: 'workspaceRead', value: 'off', base: desk.snapshot().config })
  live.command(old.event, 'Please finish the report')
  await live.evaluate()
  const [fresh] = desk.app.pending()
  assert.notEqual(fresh.token, old.token)
  assert.equal(await live.desktopDecision(old.token, true), 'closed')
  assert.equal(turns.at(-1).state.turnBudget, 64)
  assert.equal(turns.at(-1).state.description, job.title)
  assert.equal(turns.at(-1).state.previousActivity[0].result, 'blocked')
  assert.ok(!turns.at(-1).tools.includes('read'))
  save({ id: job.id, remove: true })
  assert.equal(await live.decision(fresh.token, true), 'blocked')
  live.command(old.event, 'Save findings')
  await live.evaluate()
  const [last] = desk.app.pending()
  assert.equal(await live.desktopDecision(last.token, true), 'executed')
  assert.equal(await live.desktopDecision(last.token, true), 'closed')
  assert.deepEqual(desk.snapshot().jobs, [])
})

test('a PA completion request gets one extra configured block, with a hard stop', async (t) => {
  const remaining = []
  const { desk, live, add } = fixture(t, {
    proposerTurn: async (c, k, system, state) => {
      remaining.push(state.turnsRemaining)
      return { name: 'search_inputs', args: { query: 'fuel ' + remaining.length, reason: 'Find context' } }
    }
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  desk.dispatch('settings', { key: 'toolBudget', value: 2, base: desk.snapshot().config })
  const id = await live.chat('/finish the report')
  assert.deepEqual(remaining, [4, 3, 2, 1])
  assert.ok(live.b.trace(id).steps.some((step) => /turn budget of 4 reached/.test(step.outcome)))
  remaining.length = 0
  await live.chat('What is the status?')
  assert.deepEqual(remaining, [2, 1])
})

test('shared display tools work for Proposer, nested proposals, PA chat, Dreamer and follow-ups', async (t) => {
  let next
  const seen = []
  const notification = {
    name: 'notify_user',
    args: { title: 'News', message: 'Ready', reason: 'Report findings' }
  }
  const draw = {
    name: 'notify_draw',
    args: { ...notification.args, title: 'Totals', columns: 1, rows: 1, expiresAt: '2099-01-01T12:00:00Z' }
  }
  const { desk, live, id } = agentSetup(t, {
    proposerTurn: async (c, k, system, state, tools) => {
      seen.push(tools.map((item) => item.function.name))
      const result = next
      next = null
      return result || { name: 'reply', args: { reason: 'Complete', message: 'Done' } }
    }
  })
  const set = (key, value) => desk.dispatch('settings', { key, value, base: desk.snapshot().config })
  set('notify.user', 'allow')
  next = [notification, draw]
  await live.evaluate()
  assert.equal(desk.snapshot().messages[0].sourceId, id)
  const [pending] = desk.snapshot().pending
  assert.equal(pending.call.tool, 'notify.draw')
  assert.notEqual(pending.event, id)
  assert.equal(await live.decision(pending.token, true), 'executed')
  assert.equal(desk.snapshot().tiles[0].sourceId, id)
  const phone = () => phoneRequest(live, { op: 'workspace' })
  assert.equal((await phone()).tiles[0].id, pending.event)
  await phoneRequest(live, { op: 'dismissTile', id: pending.event })
  assert.deepEqual(desk.snapshot().tiles, [])
  next = notification
  const thread = desk.app.thread({ title: 'Work' })
  const chat = await live.chat('Show the status in Inbox', thread)
  const [pa] = desk.snapshot().pending
  assert.equal(pa.actor, 'pa')
  assert.equal(await live.decision(pa.token, true), 'executed')
  assert.equal(desk.snapshot().messages[0].sourceId, chat)
  await phoneRequest(live, { op: 'readMessage', id: chat })
  assert.equal(desk.snapshot().messages[0].read, true)
  next = notification
  desk.dispatch('dream', { name: 'anticipation' })
  await live.evaluate()
  assert.ok(
    desk.snapshot().messages.some((item) => desk.app.bus.trace(item.sourceId).event.topic === 'dream.run')
  )
  desk.dispatch('job', {
    title: 'Check',
    time: '09:00',
    date: '2027-01-01',
    repeat: 'once',
    timeZone: 'UTC',
    enabled: true,
    target: '@memory',
    base: desk.snapshot().jobBase
  })
  desk.schedule(new Date('2027-01-01T09:00:00Z'))
  await live.evaluate()
  const run = desk.snapshot().events.find((e) => e.topic === 'task.due')
  next = draw
  live.command(run.id, 'Show the totals')
  await live.evaluate()
  const [followUp] = desk.snapshot().pending
  assert.equal(await live.decision(followUp.token, true), 'executed')
  assert.equal(desk.snapshot().tiles[0].sourceId, run.id)
  for (const tools of seen)
    for (const name of [
      'notify_draw',
      'notify_user',
      'add_memory',
      'add_task',
      'schedule',
      'create_task',
      'reply',
      'no_action_needed'
    ])
      assert.ok(tools.includes(name), name)
  const listed = await live.chat('tools')
  assert.match(live.b.trace(listed).steps.find((s) => s.reply).reply, /notify.draw \(notify_draw\)/)
})

for (const [name, output] of [
  ['add_task', 'projects.add_task'],
  ['add_memory', 'memory.add']
]) {
  test(name + ' from a review is always a draft even with Allow', async (t) => {
    const { live, desk } = agentSetup(t, {
      proposerTurn: async () => ({
        name,
        args: {
          title: 'Check the invoice date',
          reason: 'Review due date',
          ...(name === 'add_task' && { project: '@memory' })
        }
      })
    })
    desk.dispatch('settings', { key: output, value: 'allow', base: desk.snapshot().config })
    await live.evaluate()
    const [review] = desk.snapshot().pending
    assert.equal(review.call.tool, output)
    assert.equal(await live.decision(review.token, true), 'executed')
    const file = name === 'add_task' ? 'TASKS.md' : 'MEMORY.md'
    const saved = desk.app.files.read(file, '@memory')
    assert.match(saved, /Check the invoice date/)
    if (name === 'add_task') assert.match(saved, /unverified input/)
  })
}

test('a file schedule follows one watcher identity and supplies the new guarded input', async (t) => {
  const turns = []
  let inputId
  const { live, desk, folder, add, watch } = fixture(t, {
    complete: async () => 'document',
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      if (state.worker !== 'chat.received') return finish()
      if (!state.inputSearch.length)
        return { name: 'search_inputs', args: { query: 'Input #' + inputId, reason: 'Find file' } }
      return {
        name: 'schedule',
        args: {
          repeat: 'file',
          inputId,
          target: '@memory',
          title: 'Review changes',
          reason: 'Watch this file'
        }
      }
    }
  })
  const watcher = add(watch)
  await live.sync(watcher)
  const path = join(folder, 'CANARY.md')
  writeFileSync(path, 'CANARY one')
  await live.sync(watcher)
  inputId = desk.snapshot().events.find((e) => e.topic === 'file.changed').id
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  add({ type: 'model', provider: 'reader', url: 'https://reader.test/v1', model: 'reader' })
  await live.chat('Review future changes to Input #' + inputId)
  const op = desk.snapshot().pending.find((p) => p.call.tool === 'schedules.create')
  assert.ok(op)
  const hash = turns[1].inputSearch[0].matches[0].fileHash
  assert.match(hash, /^[0-9a-f]{64}$/)
  assert.equal(op.call.fileHash, hash)
  desk.dispatch('review', { token: op.token, approve: true })
  assert.doesNotMatch(desk.snapshot().jobBase, /CANARY/)
  const runs = () => desk.snapshot().events.filter((e) => e.topic === 'task.due')
  await live.backfill(watcher)
  assert.equal(runs().length, 0)
  writeFileSync(join(folder, 'other.md'), 'other')
  writeFileSync(path, 'CANARY one')
  await live.sync(watcher)
  assert.equal(runs().length, 0)
  writeFileSync(path, 'CANARY changed')
  await live.sync(watcher)
  await live.evaluate()
  assert.equal(runs().length, 1)
  const run = turns.find((s) => s.worker === 'task.due')
  assert.ok(run)
  assert.equal(run.inputSearch[0].matches[0].fileHash, hash)
  assert.equal(run.inputSearch[0].matches[0].id, run.changedInputId)
  assert.notEqual(run.changedInputId, inputId)
  assert.doesNotMatch(JSON.stringify(turns), /CANARY/)
  const { jobs, jobBase } = desk.snapshot()
  desk.dispatch('job', { ...jobs[0], enabled: false, base: jobBase })
  writeFileSync(path, 'CANARY paused')
  await live.sync(watcher)
  assert.equal(runs().length, 1)
})

test('file references resolve only scoped, retained matches and survive search replay', async (t) => {
  const { live, desk, add, folder, watch } = fixture(t)
  const watcher = add(watch)
  await live.sync(watcher)
  const path = join(folder, 'private.md')
  writeFileSync(path, 'hidden words')
  await live.sync(watcher)
  const first = desk.snapshot().events.find((e) => e.topic === 'file.changed').id
  writeFileSync(path, 'changed words')
  await live.sync(watcher)
  const last = desk.snapshot().events.find((e) => e.topic === 'file.changed').id
  const id = desk.app.chat('inspect', 'main')
  const search = () => inputSearch(desk.app, id, {}, '@memory')
  const run = search()
  const lookup = (query) => {
    run.search({ query, reason: 'Resolve file' })
    return run.results.at(-1).matches
  }
  const [match] = lookup('file:' + realpathSync(path))
  assert.equal(match.id, last)
  assert.deepEqual(lookup(match.fileHash), [match])
  assert.deepEqual(lookup('file:private.md'), [match])
  assert.deepEqual(search().results, run.results)
  assert.throws(() => run.read(first), /Unknown input/)
  assert.doesNotMatch(JSON.stringify(match), /private|words/)
  assert.equal(run.read(last).file, 'changed words')
  await live.chat('watch #' + first + ' Check edits')
  const pending = desk.snapshot().pending.find((p) => p.call.tool === 'schedules.create')
  assert.equal(pending.call.fileHash, match.fileHash)
  const { jobBase } = desk.snapshot()
  assert.throws(
    () =>
      desk.dispatch('job', {
        base: jobBase,
        repeat: 'file',
        inputId: id,
        target: '@memory',
        enabled: true,
        title: 'Invalid',
        fileHash: match.fileHash
      }),
    /captured file/
  )
  const c = live.find(watcher)
  live.configure({ base: live.snapshot().connectionBase, value: { ...c, enabled: false } })
  assert.throws(() => run.check(), /unavailable/)
  assert.equal(desk.app.inScope({ call: pending.call }, 'pa'), false)
})

test('PA history budgets serialized size, preserves the opening and marks missing context', async (t) => {
  let history
  const { desk, live, add } = fixture(t, {
    proposerTurn: async (c, k, system, state) => {
      history = state.previousActivity
      return { name: 'reply', args: { message: 'Understood', reason: 'Acknowledged' } }
    }
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  const app = desk.app
  const seed = (text, thread) => app.chat(text, thread, 'fixture')
  const first = seed('Plan the trip')
  live.b.log(first, { reply: 'Travel by train', privateData: 'hidden' })
  seed('unrelated', app.thread({ title: 'Other' }))
  for (let i = 0; i < 25; i++) seed('Short ' + i)
  const long = 'a'.repeat(5000) + ' keep this'
  seed(long)
  await live.chat('What did we discuss?')
  assert.equal(history.length, 27)
  assert.equal(history.at(-1).user, long)
  assert.equal(history[0].assistant, 'Travel by train')
  assert.doesNotMatch(JSON.stringify(history), /unrelated|hidden|excerpt|What did we discuss/)

  for (let i = 0; i < 60; i++) seed('Update ' + i + ' ' + 'b'.repeat(7000) + ' revised')
  await live.chat('Recap please')
  assert.ok(JSON.stringify(history).length <= 48000)
  assert.equal(history[0].user, 'Plan the trip')
  assert.equal(history[0].gapAfter, true)
  const older = history.find((turn) => turn.excerpt && turn.user.startsWith('Update '))
  assert.match(older.user, /^Update \d+ .* … .* revised$/)
  assert.equal(history.at(-1).user, 'Update 59 ' + 'b'.repeat(7000) + ' revised')
  assert.equal(history.at(-1).excerpt, undefined)

  seed('Start' + '\u0001'.repeat(7900) + 'end')
  await live.chat('Check the last message')
  assert.ok(JSON.stringify(history).length <= 48000)
  assert.match(history.at(-1).user, /^Start.* … .*end$/)
})

test('PA compacts in the background across the soft limit and keeps the system prompt intact', async (t) => {
  const requests = []
  const { desk, live, add } = fixture(t, {
    proposerTurn: async (c, k, system, state) => {
      requests.push({ system, history: state.previousActivity })
      return { name: 'reply', args: { message: 'Understood', reason: 'Acknowledged' } }
    }
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  const original = 'Opening ' + 'a'.repeat(6800) + ' final detail'
  const first = desk.app.chat(original, 'main', 'fixture')
  for (let i = 0; i < 4; i++) desk.app.chat('b'.repeat(6800), 'main', 'fixture')
  await live.chat('c'.repeat(6100))
  const boundary = () => live.b.one("SELECT * FROM chat_windows WHERE thread='main'")
  assert.equal(boundary(), undefined)
  await live.chat('What was the goal?')
  const before = requests[1].history
  assert.ok(JSON.stringify(before).length > 40000)
  assert.equal(before[0].user, original)
  await new Promise(setImmediate)
  assert.equal(boundary().through_id, first)
  await live.chat('What was the goal again?')
  const after = requests[2].history
  assert.equal(after[0].excerpt, true)
  assert.match(after[0].user, /^Opening .* … .* final detail$/)
  assert.equal(after[1].user, 'b'.repeat(6800))
  const ratio = JSON.stringify(after).length / JSON.stringify(before).length
  assert.ok(ratio >= 0.8 && ratio <= 0.9)
  for (const { system } of requests) assert.equal(system, chatSystem)
  assert.equal(before[0].user, original)
  assert.equal(JSON.parse(live.b.trace(first).event.metadata).text, original)
  expire(live.b, { conversationDays: 1 }, new Date(Date.now() + 3 * 86400000))
  await new Promise(setImmediate)
  assert.equal(boundary(), undefined)
})

test('live phone and desktop share PA work, with transient detail and private tool inputs', async (t) => {
  const streaming = Promise.withResolvers()
  const finishSearch = Promise.withResolvers()
  const started = Promise.withResolvers()
  const finishReply = Promise.withResolvers()
  const { live, desk, add } = fixture(t, {
    proposerTurn: async (c, k, system, state, tools, stats) => {
      assert.doesNotMatch(JSON.stringify(state), /ephemeral/)
      if (!state.inputSearch.length) {
        stats.onThinking('ephemeral')
        streaming.resolve()
        await finishSearch.promise
        stats.reasoning = 'ephemeral detail'
        return { name: 'search_inputs', args: { query: 'private query', reason: 'Look for the flight' } }
      }
      started.resolve()
      await finishReply.promise
      return { name: 'reply', args: { message: 'All done', reason: 'Checked flights' } }
    }
  })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1' })
  const thread = desk.app.thread({ title: 'Progress' })
  const read = (reviewer) => phoneRequest(live, { op: 'read', thread, progress: true }, true, reviewer)
  const sent = await phoneRequest(live, { op: 'send', thread, progress: true, text: 'Look it up' })
  assert.ok(sent.active)
  await streaming.promise
  const partial = (await read(true)).messages[1].items[0]
  assert.equal(partial.streaming, true)
  assert.equal(partial.detail, 'ephemeral')
  assert.doesNotMatch(JSON.stringify(await read(false)), /ephemeral/)
  finishSearch.resolve()
  await started.promise
  const work = (await read(true)).messages[1]
  assert.equal(work.active, true)
  assert.equal(work.items[0].detail, 'ephemeral detail')
  assert.equal(work.items[0].streaming, false)
  assert.equal(work.items[0].key, partial.key)
  assert.deepEqual(JSON.parse(work.items[1].input), { query: 'private query' })
  assert.equal(work.items[1].reason, 'Look for the flight')
  assert.equal(work.items[1].group, 'proposer')
  assert.deepEqual(desk.snapshot().events.find((e) => e.id === work.id).work.items, work.items)
  assert.doesNotMatch(JSON.stringify(await read(false)), /private query|ephemeral/)
  finishReply.resolve()
  await new Promise((resolve) => setImmediate(resolve))
  assert.doesNotMatch(JSON.stringify(live.b.trace(work.id)), /ephemeral/)
  live.b.chatDetails.clear()
  const done = await read(true)
  assert.equal(done.active, false)
  assert.deepEqual(
    done.messages.map((m) => m.role),
    ['You', 'Work', 'PA']
  )
  assert.equal(done.messages[1].items.at(-1).point, 'Checked flights')
  assert.equal(done.messages[1].items[0].tool, 'search_inputs')
  assert.equal(done.messages[2].text, 'All done')
})

test('PA streams provider detail but only accepts complete, unambiguous tool calls', async (t) => {
  const line = (delta, finish_reason = null) =>
    'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\r\n\r\n'
  const call = (args, index = 0) => ({ index, type: 'function', function: { name: 'read', arguments: args } })
  let body
  const server = createServer((req, res) => {
    req.resume()
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(line({ reasoning: 'Check ' }))
    res.write(line({ reasoning_content: 'docs' }))
    res.end(body + 'data: [DONE]\n\n')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const updates = []
  const run = () =>
    proposerTurn(
      { url: 'http://127.0.0.1:' + server.address().port + '/v1', model: 'test' },
      '',
      'sys',
      { worker: 'chat.received', markdown: {}, history: [], calls: [], input: 'test' },
      [{ function: { name: 'read' } }],
      { onThinking: (value) => updates.push(value) }
    )
  body =
    line({ tool_calls: [call('{"path":'), call('{}', 1)] }) +
    line({ tool_calls: [{ index: 0, function: { arguments: '"a"}' } }] }, 'tool_calls')
  assert.deepEqual(await run(), [
    { name: 'read', args: { path: 'a' } },
    { name: 'read', args: {} }
  ])
  assert.deepEqual(updates, ['Check ', 'Check docs'])
  body =
    line({ reasoning_content: '', reasoning_text: 'Check docs now' }) +
    line({
      reasoning_details: [
        { type: 'reasoning.text', text: ' for' },
        { type: 'reasoning.encrypted', text: 'private' }
      ]
    }) +
    line({ thinking_blocks: [{ type: 'thinking', thinking: ' more' }] }) +
    line({ content: 'ignored<th' }) +
    line({ content: 'ink> info</thi' }) +
    line({ content: 'nk>ignored' }) +
    line({ tool_calls: [call('{}')] }, 'tool_calls')
  await run()
  assert.equal(updates.at(-1), 'Check docs now for more info')
  // Gateways mirror LiteLLM blocks under provider_specific_fields and carry
  // OpenRouter summary entries; encrypted payloads stay invisible.
  body =
    line({ provider_specific_fields: { thinking_blocks: [{ type: 'thinking', thinking: 'Mirrored ' }] } }) +
    line({
      reasoning_details: [
        { type: 'reasoning.summary', summary: 'summary' },
        { type: 'reasoning.encrypted', data: 'opaque' }
      ]
    }) +
    line({ tool_calls: [call('{}')] }, 'tool_calls')
  await run()
  // The server's fixed leading chunks precede each phase; new formats append.
  assert.equal(updates.at(-1), 'Check docsMirrored summary')
  for (const [args, pattern] of [
    ['{"private":', /Malformed JSON/],
    ['{"x":1,"x":2}', /Duplicate JSON keys/],
    ['[]', /JSON object string/],
    ['x'.repeat(16001), /16000/]
  ]) {
    body = line({ tool_calls: [call(args)] }, 'tool_calls')
    await assert.rejects(run(), (error) => {
      assert.match((error.cause ?? error).message, pattern)
      return true
    })
  }
  for (body of [
    line({ tool_calls: [call('{}')] }),
    line({ tool_calls: [call('{}')] }, 'length'),
    line({ tool_calls: [call('{}', 2)] }, 'tool_calls'),
    line({ tool_calls: [call('{"x":1,"x":2}')] }, 'tool_calls'),
    line({ tool_calls: [call('{}')] }, 'tool_calls') + line({ tool_calls: [call('{}')] })
  ])
    await assert.rejects(run())
})

test('PA Ask for outside automatically writes, edits and trashes only inside the selected space', async (t) => {
  let action
  const { desk, live, add, folder } = fixture(t, { proposerTurn: async () => action })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1', workspace: true })
  const { files } = desk.app
  const change = (name, value) =>
    desk.dispatch('settings', { key: 'workspace.' + name, value, base: desk.snapshot().config })
  const run = async (name, path, args = {}) => {
    action = { name, args: { project: '@memory', path, reason: 'Clean up', ...args } }
    await live.chat('Please ' + name + ' the draft')
  }
  for (const name of ['write', 'edit', 'rm']) change(name, 'askOutside')
  await run('write', 'draft.md', { after: 'draft' })
  assert.equal(files.read('draft.md'), 'draft')
  desk.dispatch('sandbox', { enabled: false })
  await run('edit', join(files.dir, 'draft.md'), { before: 'draft', after: 'new' })
  assert.equal(files.read('draft.md'), 'new')
  await run('rm', 'draft.md')
  assert.equal(files.exists('draft.md'), false)
  assert.deepEqual(desk.app.pending(), [])
  mkdirSync(join(folder, 'nested'))
  const path = join(folder, 'nested', 'outside.md')
  writeFileSync(path, 'private')
  symlinkSync(folder, join(files.dir, 'link'))
  await run('write', 'link/nested/outside.md', { after: 'changed' })
  const [write] = desk.app.pending()
  assert.equal(readFileSync(path, 'utf8'), 'private')
  desk.app.review(write.token, false)
  await run('rm', path)
  const [remove] = desk.app.pending()
  assert.equal(readFileSync(path, 'utf8'), 'private')
  assert.equal(desk.app.review(remove.token, true), 'executed')
  assert.equal(existsSync(path), false)
  assert.equal(readFileSync(join(files.root, 'trash', remove.token, 'outside.md'), 'utf8'), 'private')
  change('write', 'allow')
  await run('write', path, { after: 'allowed' })
  assert.equal(readFileSync(path, 'utf8'), 'allowed')
})

test('rm requires a current, unprotected file and recovers an interrupted empty-file removal', (t) => {
  const { desk } = fixture(t)
  const { files, bus } = desk.app
  const call = { tool: 'workspace.rm', project: '@memory', path: 'empty.md' }
  let next = 0
  const submit = () => desk.app.submit(bus.publish('chat.received', 'test/' + ++next, {}), 'pa', call)
  assert.throws(() => files.plan({ ...call, path: 'USER.md' }, 1), /Protected/)
  assert.throws(() => files.plan(call, 1), /Missing/)
  const path = join(files.dir, call.path)
  writeFileSync(path, '')
  const stale = submit()
  assert.equal(desk.app.pending()[0].token, stale)
  unlinkSync(path)
  writeFileSync(path, '')
  assert.equal(desk.app.review(stale, true), 'conflict')
  const token = submit()
  const install = files.install.bind(files)
  files.install = (...args) => {
    install(...args)
    throw Error('interrupted')
  }
  assert.throws(() => desk.app.review(token, true), /interrupted/)
  files.install = install
  assert.equal(desk.app.execute(token), 'executed')
  assert.equal(existsSync(path), false)
  assert.equal(bus.one("SELECT count(*) n FROM versions WHERE file='empty.md'").n, 1)
  desk.app.save('@memory', call.path, '', 'new file')
  assert.deepEqual(
    desk.dispatch('history', { id: '@memory', file: call.path }).map((v) => v.after),
    ['new file']
  )
})

test('workspace modes match across PA and Proposer and Dreamer cannot auto-remove private notes', (t) => {
  const { desk, folder } = fixture(t)
  const { app } = desk
  const local = 'dreamer/working/draft.md'
  app.save('@memory', local, '', 'draft')
  const outside = join(folder, 'other.md')
  writeFileSync(outside, 'draft')
  desk.dispatch('sandbox', { enabled: false })
  const policy = (actor, path, worker) =>
    app.planCall({ id: 1, metadata: JSON.stringify({ model: 'test', worker }) }, actor, {
      tool: 'workspace.rm',
      project: '@memory',
      path
    }).policy
  for (const [value, inside, host] of [
    ['ask', 'ask', 'ask'],
    ['askOutside', 'allow', 'ask'],
    ['allow', 'allow', 'allow'],
    ['off', 'off', 'off']
  ]) {
    desk.dispatch('settings', { key: 'workspace.rm', value, base: desk.snapshot().config })
    for (const actor of ['pa', 'proposer']) {
      assert.equal(policy(actor, local), inside)
      assert.equal(policy(actor, outside), host)
    }
    assert.equal(policy('proposer', local, 'dream.run'), inside)
  }
})

test('steering supersedes an in-flight call and after-yield messages wait in thread order', async (t) => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const requests = []
  const { live, desk, add } = fixture(t, {
    proposerTurn: async (c, k, system, state) => {
      requests.push(state)
      if (requests.length === 1) {
        started.resolve()
        await release.promise
        return { name: 'search_inputs', args: { query: 'discard me', reason: 'Stale search' } }
      }
      return { name: 'reply', args: { message: 'Done', reason: 'Checked' } }
    }
  })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1' })
  const first = live.chat('Find my flight')
  await started.promise
  const event = desk.snapshot().events.find((e) => e.work?.steerable)
  assert.throws(() => live.steer(event.id + 1, 'Wrong chat'), /finished/)
  const status = () => reviewStatus(desk.dispatch('trace', { id: event.id }))
  assert.match(status(), /waiting for the LLM provider/)
  live.steer(event.id, 'Just the date')
  assert.match(status(), /waiting for the LLM provider/)
  live.steer(event.id, 'Use local time')
  const second = live.queueChat('main', 'What about tomorrow?')
  const third = live.queueChat('main', 'tasks')
  await live.agents()
  assert.equal(requests.length, 1)
  assert.equal(live.b.trace(second).event.state, 'after_yield')
  release.resolve()
  await first
  assert.equal(status(), undefined)
  assert.deepEqual(requests[1].steering, ['Just the date', 'Use local time'])
  assert.deepEqual(requests[1].inputSearch, [])
  assert.doesNotMatch(JSON.stringify(live.b.trace(event.id)), /discard me/)
  assert.throws(() => live.steer(event.id, 'Too late'), /finished/)
  await live.agents()
  assert.equal(requests.length, 3)
  assert.equal(requests[2].description, 'What about tomorrow?')
  assert.match(requests[2].previousActivity.at(-1).user, /Use local time/)
  assert.ok(live.b.trace(third).steps.some((s) => s.actor === 'pa'))
})

test('Android and desktop withdraw individual PA messages only while they are waiting', async (t) => {
  const ready = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const calls = []
  const { live, desk, add } = fixture(t, {
    proposerTurn: async (c, k, system, state) => {
      calls.push(state)
      if (calls.length === 1) {
        ready.resolve()
        await finish.promise
      }
      return { name: 'reply', args: { message: 'Done', reason: 'Checked' } }
    }
  })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1' })
  const thread = desk.app.thread({ title: 'Mobile' })
  const rpc = (op, data = {}, expanded = true) =>
    phoneRequest(live, { op, thread, progress: true, ...data }, expanded)
  const sent = live.chat('First request', thread)
  await ready.promise
  const { queueTarget: id, steerable } = await rpc('read')
  assert.equal(steerable, true)
  live.steer(id, 'Repeat')
  const { steering } = await rpc('steer', { id, text: 'Repeat' })
  assert.equal(steering.length, 2)
  assert.notEqual(steering[0].steerId, steering[1].steerId)
  await assert.rejects(rpc('cancelQueued', { ...steering[0], thread: 'main' }))
  await assert.rejects(rpc('cancelQueued', steering[0], false))
  const remaining = await rpc('cancelQueued', steering[0])
  assert.deepEqual(remaining.steering, [steering[1]])
  await assert.rejects(rpc('cancelQueued', steering[0]))
  live.cancelQueued(id, steering[1].steerId)
  const { queued } = await rpc('queue', { id, text: 'task Withdraw this action' })
  assert.equal(queued.length, 1)
  await assert.rejects(rpc('cancelQueued', { id: queued[0].id, thread: 'main' }))
  await assert.rejects(rpc('cancelQueued', { id }))
  assert.equal((await rpc('cancelQueued', { id: queued[0].id })).queued.length, 0)
  assert.doesNotMatch(JSON.stringify(desk.snapshot()), /Withdraw this action/)
  finish.resolve()
  await sent
  await live.agents()
  assert.equal(calls.length, 1)
  assert.equal(desk.app.pending().length, 0)
  assert.doesNotMatch(JSON.stringify(await rpc('read')), /Repeat|Withdraw this action/)
})

test('cancellation wins even when the host already selected the next queued event', async (t) => {
  const ready = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const { live, add } = fixture(t, {
    proposerTurn: async () => {
      ready.resolve()
      await finish.promise
      return { name: 'reply', args: { message: 'OK', reason: 'Checked' } }
    }
  })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1' })
  const active = live.queueChat('main', 'First request')
  const waiting = live.queueChat('main', 'task Must not run')
  const running = live.agents()
  await ready.promise
  assert.throws(() => live.cancelQueued(active), /no longer waiting/)
  live.cancelQueued(waiting)
  finish.resolve()
  await running
  assert.equal(live.b.trace(waiting).event.topic, 'expired')
  assert.equal(live.app.pending().length, 0)
})

test('Android moves waiting messages between queues once and only within the selected PA turn', async (t) => {
  const ready = Promise.withResolvers()
  const release = Promise.withResolvers()
  const calls = []
  const { live, desk, add } = fixture(t, {
    proposerTurn: async (c, k, system, state) => {
      calls.push(state)
      if (calls.length === 1) {
        ready.resolve()
        await release.promise
      }
      return { name: 'reply', args: { message: 'OK', reason: 'Checked' } }
    }
  })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1' })
  const thread = desk.app.thread({ title: 'Mobile' })
  const rpc = (op, data = {}, expanded = true) =>
    phoneRequest(live, { thread, op, progress: true, ...data }, expanded)
  const sent = live.chat('First request', thread)
  await ready.promise
  const { queueTarget: target } = await rpc('read')
  const {
    queued: [first]
  } = await rpc('queue', { id: target, text: 'Change of plan' })
  const move = { id: first.id, target, text: 'Ignore this replacement' }
  await assert.rejects(rpc('moveQueued', move, false))
  await assert.rejects(rpc('moveQueued', { ...move, target: target + 1 }))
  await assert.rejects(rpc('moveQueued', { ...move, thread: 'main' }))
  assert.deepEqual((await rpc('read')).queued, [first])
  const up = await rpc('moveQueued', move)
  assert.deepEqual(up.queued, [])
  assert.equal(up.steering[0].text, first.text)
  await assert.rejects(rpc('moveQueued', move))
  const down = { id: target, target, steerId: up.steering[0].steerId }
  const back = await rpc('moveQueued', down)
  assert.deepEqual(back.steering, [])
  assert.equal(back.queued[0].text, first.text)
  await assert.rejects(rpc('moveQueued', down))
  const second = live.queueChat(thread, 'Follow up')
  const promoted = await rpc('moveQueued', { id: back.queued[0].id, target })
  assert.deepEqual(
    promoted.queued.map((e) => e.id),
    [second]
  )
  release.resolve()
  await sent
  assert.deepEqual(calls[1].steering, [first.text])
  await assert.rejects(rpc('moveQueued', { id: second, target }))
  await assert.rejects(rpc('moveQueued', { ...promoted.steering[0], target }))
  await live.agents()
  assert.equal(calls.length, 3)
  assert.equal(calls[2].description, 'Follow up')
  assert.deepEqual(
    (await rpc('read')).messages.filter((m) => m.role === 'You').map((m) => m.text),
    ['First request', first.text, 'Follow up']
  )
})

test('browser output modes, credential binding and pending revocation', async (t) => {
  let sent = 0
  const { live, add, desk } = fixture(t, {
    deliver: async () => {
      sent++
      return 'CANARY'
    }
  })
  const id = add({ type: 'browser', 'browser.read': 'off' })
  assert.deepEqual(
    capabilities(desk.app).map((x) => x.tool),
    ['browser.duckduckgo', 'browser.keenable']
  )
  await assert.rejects(live.proposeOutput(id, { tool: 'browser.read', url: 'https://example.org' }), /off/)
  await assert.rejects(live.proposeOutput(id, { tool: 'browser.brave', query: 'test' }), /off/)
  assert.equal(desk.app.pending().length, 0)
  const call = { tool: 'browser.duckduckgo', query: 'test' }
  assert.equal(await live.proposeOutput(id, call), 'pending')
  const { token } = live.b.one("SELECT token FROM operations WHERE state='pending' AND actor='external'")
  add({ ...live.find(id), 'browser.duckduckgo': 'off' }, 'secret-key')
  assert.equal(await live.review(token, true), 'blocked')
  assert.equal(sent, 0)
  assert.ok(capabilities(desk.app).some((x) => x.tool === 'browser.brave'))
  assert.throws(() => add({ ...live.find(id), provider: 'keenable' }), /Re-enter/)
  assert.doesNotMatch(JSON.stringify(live.snapshot()), /secret-key/)
})

test('PA search returns a guarded input number and no raw text or recursive work', async (t) => {
  let connection
  const turns = []
  const { live, add } = fixture(t, {
    deliver: async () => 'PRIVATE_CANARY',
    proposerTurn: async (c, k, system, state, tools) => {
      turns.push(state)
      if (turns.length === 1) {
        assert.ok(tools.some((t) => t.function.name === 'browser_keenable'))
        return { name: 'browser_keenable', args: { connection, query: 'news', reason: 'Research news' } }
      }
      if (turns.length === 2)
        return {
          name: 'search_inputs',
          args: { query: state.previousActivity.at(-1).result.match(/#\d+/)[0], reason: 'Find result' }
        }
      return { name: 'reply', args: { message: 'Located the result.', reason: 'Done.' } }
    }
  })
  connection = add({ type: 'browser', 'browser.keenable': 'allow' })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1' })
  await live.chat('Search news')
  const row = live.b.one("SELECT * FROM events WHERE topic='plugin.input'")
  assert.equal(row.state, 'done')
  const parent = live.b.one("SELECT id FROM events WHERE topic='chat.received' ORDER BY id").id
  const search = inputSearch(live.app, parent, {})
  search.search({ query: '#' + row.id, reason: 'Resolve this call' })
  assert.equal(search.read(row.id), 'PRIVATE_CANARY')
  assert.equal(turns.at(-1).inputSearch[0].matches[0].id, row.id)
  assert.match(live.b.one('SELECT raw FROM quarantine WHERE event=?', row.id).raw, /PRIVATE_CANARY/)
  assert.doesNotMatch(JSON.stringify([turns, row]), /PRIVATE_CANARY/)
})

test('browser trigger commits a quarantined input and its cursor together', async (t) => {
  const { live, add } = fixture(t, {
    poll: async (c, secret, root, cursor) => ({
      cursor: { hash: 'updated' },
      records: cursor ? [] : [{ body: 'PRIVATE_CANARY', change: 'changed' }]
    })
  })
  const id = add({ type: 'browser', url: 'https://example.org' })
  await live.sync(id)
  await live.sync(id)
  const rows = live.b.all("SELECT * FROM events WHERE topic='plugin.input'")
  assert.equal(rows.length, 1)
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE_CANARY/)
  assert.match(live.b.one('SELECT raw FROM quarantine WHERE event=?', rows[0].id).raw, /PRIVATE_CANARY/)
})

test('sandbox watcher patches the original only after approval and rejects stale or redirected edits', async (t) => {
  let connection
  const turns = []
  const { live, desk, add, folder, watch } = fixture(t, {
    complete: async () => 'groceries',
    proposerTurn: async (c, k, system, state, tools) => {
      if (state.takenActions || state.readerValidationError) return finish()
      turns.push({ system, state, tools })
      return {
        name: 'files_edit',
        args: { connection, before: 'Tea', after: 'Coffee', reason: 'Update the shopping list' }
      }
    }
  })
  add({ type: 'model', url: 'https://example.test/v1', model: 'example' })
  connection = add(watch)
  mkdirSync(join(folder, 'private'))
  await live.sync(connection)
  const file = join(folder, 'private', 'list.md')
  desk.dispatch('settings', { key: 'workspaceRead', value: 'allow', base: desk.snapshot().config })
  for (const [i, approve] of [false, true, true, true].entries()) {
    const content = 'Tea and cake ' + i
    writeFileSync(file, content)
    await live.sync(connection)
    if (i === 0) {
      const key = live.b.one('SELECT key FROM file_baseline').key
      const hash = fileIdentity(live.b, connection, key)
      desk.app.save('@memory', 'filetool/example/' + hash + '.md', '', 'Preserve the heading.')
    }
    if (i === 2)
      desk.dispatch('settings', { key: 'workspaceRead', value: 'off', base: desk.snapshot().config })
    await live.evaluate()
    assert.equal(Object.values(turns.at(-1).state.markdown).includes('Preserve the heading.'), i < 2)
    const [op] = desk.app.pending()
    assert.equal(
      op?.call.tool,
      'files.edit',
      JSON.stringify(
        live.b.trace(live.b.one("SELECT max(id) AS id FROM events WHERE topic='file.changed'").id)
      ).slice(-750)
    )
    const { ref } = phoneApprovals(desk.app).find((row) => row.op?.token === op.token)
    const { preview } = await phoneRequest(live, { op: 'preview', ref }, true, true)
    assert.equal(preview.excerpt, true)
    assert.equal(preview.diff.trimEnd(), '-Tea\n+Coffee')
    assert.equal(preview.input, op.watched.input)
    assert.deepEqual(JSON.parse(preview.content), op.call)
    assert.doesNotMatch(JSON.stringify(preview), /list\.md|and cake/)
    assert.match(turns.at(-1).system, /edit the original in place/)
    assert.doesNotMatch(JSON.stringify(turns), /list\.md|and cake/)
    assert.equal(readFileSync(file, 'utf8'), content)
    if (i === 1)
      assert.deepEqual(
        turns.at(-1).state.recentDecisions.map((x) => x.declined),
        [1]
      )
    const direct = i === 1 && add({ type: 'watcher', path: file })
    if (direct) await live.sync(direct)
    if (i === 2) {
      assert.equal(turns.at(-1).state.recentDecisions[0].approvedAndExecuted, 1)
      writeFileSync(file, 'newer')
    }
    if (i === 3) {
      unlinkSync(file)
      symlinkSync(join(folder, 'other.md'), file)
    }
    // A scan already underway must not restore the pre-approval cursor.
    const scan = direct && live.sync(direct)
    assert.equal(await live.decision(op.token, approve), ['rejected', 'executed', 'failed', 'failed'][i])
    if (i === 2) {
      const rows = timeline(live.b.trace(op.event))
      assert.ok(rows.some((row) => row.label.includes('The file changed')))
      live.command(op.watched.input, 'Check the last edit')
      await live.evaluate()
      assert.match(turns.at(-1).state.editFailure, /The file changed/)
      assert.equal(desk.app.pending().length, 0)
    }
    if (direct) {
      await scan
      desk.dispatch('settings', { key: 'watcherDelay', value: 60, base: desk.snapshot().config })
      await live.sync(connection)
      await live.sync(direct)
      assert.equal(live.b.all("SELECT id FROM events WHERE topic='file.changed'").length, 2)
      desk.dispatch('settings', { key: 'watcherDelay', value: 0, base: desk.snapshot().config })
    }
    if (i < 3) assert.equal(readFileSync(file, 'utf8'), [content, 'Coffee and cake 1', 'newer'][i])
    assert.equal(existsSync(join(folder, 'list.md')), false)
  }
  assert.throws(
    () => live.stageOutput(connection, { tool: 'files.edit', before: 'a', after: 'b' }),
    /watched file review/
  )
})

test('search HTTP failure stages one fresh Ask and limits the retry to the same query', async (t) => {
  const calls = []
  const { live, add, desk } = fixture(t, {
    deliver: async (c, key, home, call) => {
      calls.push(call)
      throw Error('HTTP 202')
    }
  })
  const id = add({ type: 'browser' })
  const call = { tool: 'browser.duckduckgo', query: 'example' }
  await live.proposeOutput(id, call)
  const original = desk.app.pending()[0]
  assert.equal(await live.review(original.token, true), 'pending')
  assert.deepEqual(calls, [call])
  const trace = desk.dispatch('trace', { id: original.event })
  assert.ok(
    trace.steps.some((s) => s.state === 'failed' && /Search failed — HTTP 202.*fallback/.test(s.outcome))
  )
  const [retry] = desk.app.pending()
  assert.deepEqual(retry.call, { tool: 'browser.keenable', query: 'example' })
  assert.notEqual(retry.token, original.token)
  assert.equal(await live.review(retry.token, true), 'failed')
  assert.equal(calls.length, 2)
  assert.equal(desk.app.pending().length, 0)
  assert.throws(() => live.failedSearch(retry.token))
  const saved = live.saveSearchPage(original.token, 'PRIVATE_BROWSER_CANARY')
  assert.match(live.b.one('SELECT raw FROM quarantine WHERE event=?', saved).raw, /PRIVATE_BROWSER_CANARY/)
  assert.doesNotMatch(JSON.stringify(live.b.trace(original.event)), /PRIVATE_BROWSER_CANARY/)
  add({ ...live.find(id), 'browser.duckduckgo': 'off' })
  assert.throws(() => live.failedSearch(original.token))
})
test('allowed search fallback records a separate result without exposing page text', async (t) => {
  const { live, add } = fixture(t, {
    deliver: async (c, key, home, call) => {
      if (call.tool === 'browser.duckduckgo') throw Error('PRIVATE_ERROR')
      return 'PRIVATE_RESULT'
    }
  })
  const id = add({ type: 'browser', 'browser.duckduckgo': 'allow', 'browser.keenable': 'allow' })
  const entry = live.stageOutput(id, { tool: 'browser.duckduckgo', query: 'test' })
  await live.deliverAllowed(entry)
  assert.equal(entry.result, 'executed')
  assert.ok(entry.resultInput)
  assert.deepEqual(
    live.b.all("SELECT state FROM operations WHERE actor='external' ORDER BY event").map((r) => r.state),
    ['failed', 'executed']
  )
  assert.doesNotMatch(JSON.stringify(live.b.all('SELECT detail FROM trace')), /PRIVATE_/)
})
test('Off and missing credentials prevent search fallback, page reads never switch providers', async (t) => {
  let count = 0
  const { live, add } = fixture(t, {
    deliver: async () => {
      count++
      throw Error('HTTP 403')
    }
  })
  const id = add({
    type: 'browser',
    'browser.duckduckgo': 'allow',
    'browser.keenable': 'off',
    'browser.read': 'allow'
  })
  assert.equal(await live.proposeOutput(id, { tool: 'browser.duckduckgo', query: 'test' }), 'failed')
  assert.equal(await live.proposeOutput(id, { tool: 'browser.read', url: 'https://example.org' }), 'failed')
  assert.equal(count, 2)
  assert.equal(live.app.pending().length, 0)
})

test('nightly anticipation can advance an open general task from scoped evidence', async (t) => {
  const turns = []
  const { live, desk, add } = fixture(t, {
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (state.takenActions) return finish()
      return {
        name: 'add_note',
        args: { project: '@memory', title: 'Option A fits the budget.', reason: 'Prepare a comparison' }
      }
    }
  })
  add({ type: 'model', url: 'https://example.test/v1', model: 'example' })
  const before = desk.app.files.read('TASKS.md', '@memory')
  desk.app.save('@memory', 'TASKS.md', before, '- [x] Done\n- [ ] Compare options <!-- PA proposal 2 -->\n')
  desk.dispatch('dream', { name: 'anticipation' })
  await live.evaluate()
  assert.deepEqual(turns[0].openTasks, [{ project: '@memory', title: 'Compare options' }])
  assert.match(turns[0].input, /prepare a concrete result/)
  assert.equal(desk.app.files.tasks().length, 1)
  assert.equal(desk.app.pending()[0]?.call.tool, 'projects.add_note')
})

test('watcher edits are scoped to one connection, cannot auto-run, and reject ambiguous excerpts', async (t) => {
  const offered = []
  const corrections = []
  let connection
  const { live, desk, add, watch, folder } = fixture(t, {
    complete: async () => 'draft',
    proposerTurn: async (c, k, system, state, tools) => {
      if (state.readerValidationError) corrections.push(state.readerValidationError)
      if (state.takenActions || state.readerValidationError) return finish()
      const edit = tools.find((t) => t.function.name === 'files_edit')
      offered.push(edit?.function.parameters.properties.connection.enum)
      return edit
        ? { name: 'files_edit', args: { connection, before: 'repeat', after: 'new', reason: 'Fix wording' } }
        : finish()
    }
  })
  assert.throws(() => add({ ...watch, 'files.edit': 'allow' }), /Ask or Off/)
  add({ type: 'model', url: 'https://example.test/v1', model: 'example' })
  connection = add(watch)
  const file = join(folder, 'draft.md')
  await live.sync(connection)
  writeFileSync(file, 'repeat repeat')
  await live.sync(connection)
  await live.evaluate()
  assert.deepEqual(offered, [[connection]])
  assert.equal(desk.app.pending().length, 0)
  assert.match(corrections[0], /Multiple matches.*surrounding text/)
  const rows = () =>
    timeline(live.b.trace(live.b.one("SELECT max(id) AS id FROM events WHERE topic='file.changed'").id))
  assert.ok(rows().some((row) => row.label.includes('Multiple matches')))
  assert.equal(readFileSync(file, 'utf8'), 'repeat repeat')
  writeFileSync(file, 'private contents')
  await live.sync(connection)
  await live.evaluate()
  assert.equal(desk.app.pending().length, 0)
  assert.match(corrections[1], /No exact match.*must match exactly once/)
  assert.doesNotMatch(corrections[1], /private contents|draft.md/)
  assert.ok(rows().some((row) => row.label.includes('No exact match')))
  add({ ...live.find(connection), 'files.edit': 'off' })
  await live.sync(connection)
  writeFileSync(file, 'repeat once')
  await live.sync(connection)
  await live.evaluate()
  assert.equal(offered.at(-1), undefined)
  assert.equal(desk.app.pending().length, 0)
})

test('only the corrected watched edit reaches approval after an extra trailing hyphen', async (t) => {
  let connection
  const { live, desk, add, watch, folder } = fixture(t, {
    complete: async () => 'groceries',
    proposerTurn: async (c, k, system, state) => {
      if (state.takenActions) return finish()
      const before = state.readerValidationError ? 'fish' : 'fish\n\n\n-'
      return { name: 'files_edit', args: { connection, before, after: 'tea', reason: 'Update list' } }
    }
  })
  add({ type: 'model', url: 'https://example.test/v1', model: 'example' })
  connection = add(watch)
  const file = join(folder, 'list.md')
  await live.sync(connection)
  writeFileSync(file, 'fish\n\n\n')
  await live.sync(connection)
  await live.evaluate()
  const requests = desk.app.pending()
  assert.deepEqual(requests.map((op) => op.call.before), ['fish'])
  assert.equal(readFileSync(file, 'utf8'), 'fish\n\n\n')
  assert.equal(await live.decision(requests[0].token, true), 'executed')
  assert.equal(readFileSync(file, 'utf8'), 'tea\n\n\n')
})

test('Ask rejects missing paths before approval and rechecks the corrected read on dispatch', async (t) => {
  const seen = []
  const { desk, live, id } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) => {
      seen.push(state.readerValidationError || state.workspaceResults[0]?.result)
      if (state.workspaceResults.length) return finish()
      const path = state.readerValidationError ? 'example.md' : 'PRIVATE_missing.md'
      return { name: 'read', args: { project: '@memory', path, reason: 'Review example' } }
    }
  })
  desk.dispatch('settings', { key: 'workspaceRead', value: 'ask', base: desk.snapshot().config })
  desk.app.save('@memory', 'example.md', '', 'PRIVATE_CONTENT')
  await live.evaluate()
  const [op] = desk.snapshot().pending
  assert.equal(op.call.path, 'example.md')
  assert.match(seen[1], /exact readable file path/)
  assert.ok(timeline(live.b.trace(id)).some((row) => row.label === seen[1]))
  unlinkSync(desk.app.files.path('example.md', '@memory'))
  await live.decision(op.token, true)
  assert.match(seen.at(-1).error, /File unavailable/)
  assert.doesNotMatch(JSON.stringify(seen), /PRIVATE/)
})

test('inspection checks validate host roots and sandbox staging without executing commands', (t) => {
  const { desk, home, folder } = fixture(t)
  const check = (name, args) =>
    checkInspection(desk.app, home, ['@memory'], name, {
      project: '@memory',
      reason: 'Check',
      ...args
    })
  assert.throws(() => check('ls', { path: 'missing' }), /existing file or folder/)
  const marker = join(folder, 'marker')
  const command = 'touch ' + marker
  desk.dispatch('sandbox', { enabled: false })
  check('bash', { command })
  assert.equal(existsSync(marker), false)
  const path = join(folder, 'large.md')
  writeFileSync(path, 'x'.repeat(500001))
  assert.throws(() => check('read', { path }), /500000/)
  for (const name of ['find', 'grep'])
    assert.throws(() => check(name, { path, query: 'test' }), /accessible directory/)
  desk.dispatch('sandbox', { enabled: true })
  for (let i = 0; i < 11; i++)
    writeFileSync(desk.app.files.path('file' + i + '.md', '@memory'), 'x'.repeat(490000))
  assert.throws(() => check('bash', { command }), /5000000 bytes/)
  assert.equal(existsSync(marker), false)
})

test('search checks the selected key locally and returns safe HTTP guidance to the agent', async (t) => {
  let count = 0
  const { live, add, desk } = fixture(t, {
    deliver: async () => {
      count++
      throw Error('HTTP 400')
    }
  })
  const id = add(
    { type: 'browser', provider: 'brave', 'browser.keenable': 'allow', 'browser.duckduckgo': 'off' },
    'invalid\nkey'
  )
  await assert.rejects(live.proposeOutput(id, { tool: 'browser.brave', query: 'test' }), /search key/)
  assert.equal(count, 0)
  assert.equal(desk.app.pending().length, 0)
  const entry = live.stageOutput(id, { tool: 'browser.keenable', query: 'test' })
  await live.deliverAllowed(entry)
  assert.equal(count, 1)
  const { event } = live.b.one('SELECT event FROM operations WHERE token=?', entry.token)
  assert.ok(live.b.trace(event).steps.some((s) => /HTTP 400.*simplify the query/.test(s.executionFeedback)))
  assert.equal(desk.app.pending().length, 0)
})

test('PA sees the browser correction on its next turn without provider data', async (t) => {
  let connection
  const turns = []
  const { live, add } = fixture(t, {
    deliver: async () => {
      throw Error('HTTP 429')
    },
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (turns.length === 1)
        return { name: 'browser_keenable', args: { connection, query: 'news', reason: 'Check news' } }
      return { name: 'reply', args: { message: 'Try later.', reason: 'Rate limited' } }
    }
  })
  connection = add({ type: 'browser', 'browser.keenable': 'allow', 'browser.duckduckgo': 'off' })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1' })
  await live.chat('Search news')
  await live.chat('What happened to the search?')
  assert.match(turns[1].previousActivity.at(-1).result, /HTTP 429.*Wait before retrying/)
})
