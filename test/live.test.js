import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, symlinkSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Desktop } from '../src/desktop.js'
import { locations } from '../src/storage.js'
import { Live } from '../src/live.js'
import { mailbox, deliver, endpoint } from '../src/connectors.js'

const fixture = (t, adapters = {}) => {
  const base = mkdtempSync(join(tmpdir(), 'live-test-')),
    home = join(base, 'data'),
    folder = join(base, 'watch')
  mkdirSync(folder)
  const desk = new Desktop(join(home, 'workspace'))
  const live = new Live(
    desk.app,
    home,
    {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s),
      decryptString: (b) => b.toString()
    },
    adapters
  )
  t.after(() => {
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
  const watch = { type: 'watcher', path: folder, 'files.create': 'ask', 'folders.create': 'off' }
  const mail = {
    type: 'mail',
    host: 'example.test',
    port: 993,
    smtpPort: 465,
    user: 'me',
    mailbox: 'INBOX',
    'email.send': 'ask'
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
  assert.doesNotMatch(JSON.stringify(snapshot), /SECRET|private/)
  assert.match(snapshot.pending[0].call.title, /invoice/)
  assert.match(desk.dispatch('raw', { id: snapshot.events[0].id }).body, /SECRET/)
})
test('approval covers destination and settings, file writes never replace or escape', async (t) => {
  const { folder, home, live, desk, add, watch } = fixture(t)
  const id = add(watch)
  const call = { tool: 'files.create', name: 'hello.md', body: 'approved' }
  await assert.rejects(live.proposeOutput(id, { ...call, name: '../escape.txt' }))
  await assert.rejects(live.proposeOutput(id, { tool: 'folders.create', name: 'test' }))
  assert.equal(await live.proposeOutput(id, call), 'pending')
  assert.ok(!existsSync(join(folder, call.name)))
  const token = desk.app.pending()[0].token
  add({ ...live.find(id), 'files.create': 'off' })
  assert.equal(await live.review(token, true), 'blocked')
  add({ ...live.find(id), 'files.create': 'allow' })
  assert.equal(await live.proposeOutput(id, call), 'executed')
  assert.equal(await live.proposeOutput(id, { ...call, body: 'overwrite' }), 'failed')
  assert.equal(readFileSync(join(folder, call.name), 'utf8'), 'approved')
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
    JSON.stringify([live.snapshot(), desk.snapshot(), live.b.all('SELECT * FROM versions')]),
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
test('model sees bounded context only, invalid decisions cannot execute', async (t) => {
  let response = 'review',
    prompt
  const { live, add, desk, folder, watch } = fixture(t, {
    complete: async (c, key, system, text) => {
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
    { read: { project: 'other', file: 'NOTES.md' } },
    {
      reply: 'I can add the task.',
      call: { tool: 'projects.add_task', project: 'other', title: 'Review the draft' }
    },
    { reply: 'Task added.' }
  ]
  const { desk, live, add } = fixture(t, {
    complete: async (c, key, system, prompt) => {
      prompts.push(JSON.parse(prompt))
      return JSON.stringify(responses.shift())
    }
  })
  desk.dispatch('create', { title: 'Other' })
  desk.app.save('other', 'NOTES.md', '', 'Workspace evidence')
  desk.dispatch('chat', { text: 'Separate thread private message' })
  const thread = desk.dispatch('thread', { title: 'Editing' }).result
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1', workspace: true })
  await live.chat('Check the draft and create a task', thread)
  assert.doesNotMatch(JSON.stringify(prompts), /Separate thread/)
  assert.equal(prompts[1].readResults[0].text, 'Workspace evidence')
  assert.equal(desk.app.files.tasks().length, 0)
  const [op] = desk.app.pending()
  assert.equal(await live.decision(op.token, true), 'executed')
  assert.equal(prompts[2].history.at(-1).result, 'executed')
  assert.equal(desk.snapshot().events[0].steps.find((s) => s.reply).reply, 'Task added.')
  assert.equal(desk.app.files.tasks('other').length, 1)
})
test('PA connected outputs share approvals, cannot bypass Off or read credentials', async (t) => {
  let output
  const { desk, live, add, watch, folder } = fixture(t, { complete: async () => JSON.stringify(output) })
  const id = add(watch)
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1', workspace: true })
  output = { read: { project: '@config', file: 'connections.json' } }
  await live.chat('Read the settings')
  assert.equal(desk.app.pending().length, 0)
  output = { reply: 'Create folder', connection: id, call: { tool: 'folders.create', name: 'dir' } }
  await live.chat('Create a folder')
  assert.equal(desk.app.pending().length, 0)
  output = {
    reply: 'Create file',
    connection: id,
    call: { tool: 'files.create', name: 'file.md', body: 'content' }
  }
  await live.chat('Write a file')
  const [op] = desk.app.pending()
  assert.equal(op.pa, true)
  assert.equal(desk.snapshot().events[0].id, op.event)
  assert.equal(await live.decision(op.token, false), 'rejected')
  assert.ok(!existsSync(join(folder, 'file.md')))
  await live.chatOutput('main', id, output.call)
  await live.decision(desk.app.pending()[0].token, true)
  assert.equal(readFileSync(join(folder, 'file.md'), 'utf8'), 'content')
})

test('revoking PA workspace access blocks a previously proposed write', async (t) => {
  const { desk, live, add } = fixture(t, {
    complete: async () =>
      JSON.stringify({
        reply: 'Add it',
        call: { tool: 'projects.add_task', project: 'inbox', title: 'Example' }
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
  add({ ...live.find(model), workspace: false })
  assert.equal(await live.decision(op.token, true), 'blocked')
  assert.equal(desk.app.files.tasks().length, 0)
})

test('review model only sees permitted options and cannot inject JSON or bypass revocation', async (t) => {
  let calls = 0,
    wire = 'review'
  const { desk, live, add } = fixture(t, {
    complete: async (c, k, system, prompt) => {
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
  assert.equal(desk.app.bus.one('SELECT state FROM operations WHERE event=?', first).state, 'blocked')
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
test('PA cannot add a newly enabled option mid-turn or execute arbitrary model text under Allow', async (t) => {
  let calls = 0
  const { desk, live, add } = fixture(t, {
    complete: async () => {
      if (!calls++) set('allow')
      return JSON.stringify({
        reply: 'Draft',
        call: { tool: 'projects.add_task', title: 'Check terms', project: 'inbox' }
      })
    }
  })
  const set = (value) =>
    desk.dispatch('settings', { key: 'projects.add_task', value, base: desk.snapshot().config })
  add({ type: 'model', model: 'test', url: 'https://example.test/v1', workspace: true })
  set('off')
  await live.chat('Add a task to check terms')
  assert.equal(desk.app.pending().length, 0)
  await live.chat('Add a task to check terms')
  assert.equal(desk.app.pending().length, 1)
  assert.equal(desk.app.files.tasks().length, 0)
})

test('a model can only draft an external output, including when connection mode is Allow', async (t) => {
  let response,
    deliveries = 0
  const { desk, live, watch, add } = fixture(t, {
    complete: async () => response,
    deliver: async () => {
      deliveries++
    }
  })
  const connection = add({ ...watch, 'files.create': 'allow' })
  add({ type: 'model', model: 'test', url: 'https://example.test/v1', workspace: true })
  const payload = JSON.stringify({
    reply: 'Draft',
    connection,
    call: { tool: 'files.create', name: 'draft.md', body: 'text' }
  })
  response = payload.replace('"reply":', '"reply":"duplicate","reply":')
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
    complete: async (c, key, system, text) => {
      calls.push([c.model, key, text])
      return 'Hello back'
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
