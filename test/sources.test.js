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
import { Desktop } from '../src/desktop.js'
import { mailbox, deliver } from '../src/connectors.js'
import { timeline } from '../desktop/timeline.js'
import { fixture, askBatch, finish } from '../test-support/live.js'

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
  const [original] = desk.app.pending()
  // Same content rewritten through a new inode: no second kickoff.
  unlinkSync(join(folder, 'note.txt'))
  writeFileSync(join(folder, 'note.txt'), 'invoice for september')
  await live.sync(id)
  await new Promise((r) => setTimeout(r, 400))
  assert.equal(desk.app.pending().length, 1)
  writeFileSync(join(folder, 'note.txt'), 'invoice changed again')
  await live.sync(id)
  assert.ok(await until(() => desk.app.pending().some((op) => op.token !== original.token)))
  assert.equal(desk.app.pending().length, 1)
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
  assert.equal(
    await live.proposeOutput(id, { tool: 'files.create', name: 'new.md', body: 'Agent' }),
    'executed'
  )
  await live.sync(id)
  const inputs = live.b.all("SELECT raw FROM quarantine JOIN events ON event=id WHERE topic='file.changed'")
  assert.deepEqual(
    inputs.map(({ raw }) => JSON.parse(raw).body),
    ['other.md']
  )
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
  assert.equal(desk.app.pending().length, 1)
  await live.sync(second)
  // The automatic write from the second mailbox invalidates the historical proposal.
  assert.equal(desk.app.pending().length, 0)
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
