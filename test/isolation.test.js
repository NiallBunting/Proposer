// Canary-based isolation suite for the two security boundaries:
// the information boundary (what privileged agents may receive) and the
// action boundary (what they may execute). Unique random canaries are embedded
// in untrusted inputs and in malformed reader responses. Each test asserts both
// sides: the intended reader receives its canary, and privileged model requests
// do not, until an authorised release mechanism carries it across.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Desktop } from '../src/desktop.js'
import { Live } from '../src/live.js'
import { validateConnection, outputs, proposerTurn } from '../src/connectors.js'
import { capabilities } from '../src/assistant.js'
import { inspectWorkspace } from '../src/workspace-tools.js'
import { reviewEvidence } from '../src/dream.js'
import { inputSearch } from '../src/input-search.js'
import { activeModels } from '../src/models.js'

const codec = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s),
  decryptString: (b) => b.toString()
}
const canary = (label) => 'zz' + label + randomBytes(8).toString('hex')

// The fixture captures every outbound model call. proposerTurn receives exactly
// the fields the transport serialises into the request, so an absent canary here
// proves an absent canary in the final request body.
const setup = (t, adapters = {}, provider = 'reader') => {
  const base = mkdtempSync(join(tmpdir(), 'iso-test-')),
    home = join(base, 'data'),
    folder = join(base, 'watch')
  mkdirSync(folder)
  const desk = new Desktop(join(home, 'workspace'))
  desk.dispatch('settings', { key: 'watcherDelay', value: 0, base: desk.snapshot().config })
  const seen = { reader: [], jev: [], proposer: [], deliver: [] }
  const api = {
    complete: async (c, k, system, prompt) => {
      seen.reader.push({ c, system, prompt })
      return adapters.complete?.(c, k, system, prompt)
    },
    jevBatch: async (c, k, state, specs) => {
      seen.jev.push({ c, state, specs })
      return adapters.jevBatch?.(c, k, state, specs)
    },
    proposerTurn: async (c, k, system, state, tools) => {
      seen.proposer.push({ c, system, state, tools: tools?.map((x) => x.function.name) })
      return adapters.proposerTurn?.(c, k, system, state, tools)
    },
    deliver: async (c, secret, root, call, uid) => {
      seen.deliver.push({ c, call, uid })
      return adapters.deliver?.(c, secret, root, call, uid)
    }
  }
  const live = new Live(desk.app, home, codec, api)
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
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  add({ type: 'model', url: 'https://reader.test/v1', model: 'reader', provider })
  const watch = { type: 'watcher', path: folder }
  const mail = { type: 'mail', host: 'example.test', port: 993, smtpPort: 465, user: 'me', mailbox: 'INBOX' }
  const receive = (id, body) => {
    const eventId = desk.app.receive({ id, from: 'private@example.test', body })
    desk.app.drain()
    return eventId
  }
  // Serialised privileged envelopes: system prompt plus the full proposer state.
  const privileged = () => seen.proposer.map(({ system, state }) => JSON.stringify({ system, state }))
  return { base, home, folder, desk, live, api, add, watch, mail, seen, privileged, receive }
}

const askText = (prompt) => ({ name: 'ask', args: { question: prompt } })
const askBatch = (questions, name = 'safetype') => ({
  name,
  args: {
    reason: 'Find the next action.',
    questions,
    ...(name === 'systemone' ? { state: 'Accounts context' } : {})
  }
})
const finish = () => ({ name: 'no_action_needed', args: { reason: 'Nothing actionable.' } })
const stateOf = (live, id) => live.b.one('SELECT state FROM events WHERE id=?', id).state
const opState = (live) => live.b.one("SELECT state FROM operations WHERE actor='external'").state

// ---------------------------------------------------------------- reader isolation

test('raw input reaches the reader only and a rejected hint is never replayed', async (t) => {
  const raw = canary('raw-'),
    bad = canary('hint-')
  let hints = 0
  const s = setup(t, {
    complete: async (c, k, system) => {
      if (system.includes('dictionary word')) return ++hints === 1 ? 'Bad ' + bad : 'invoice'
      return '[]'
    },
    proposerTurn: async () => finish()
  })
  const eventId = s.receive('ev1', 'Invoice ' + raw + ' due Tuesday.')
  await s.live.evaluate()
  // Both sides of the boundary: the reader request carried the raw input.
  assert.equal(s.seen.reader.length, 2)
  assert.ok(s.seen.reader.every(({ prompt }) => prompt.includes(raw)))
  // The privileged prompt never saw the raw input or the rejected hint.
  for (const body of s.privileged()) {
    assert.ok(!body.includes(raw), 'raw input leaked into a privileged request')
    assert.ok(!body.includes(bad), 'rejected hint leaked into a privileged request')
  }
  assert.match(s.privileged()[0], /"hint":"invoice"/)
  assert.ok(!JSON.stringify(s.live.b.trace(eventId)).includes(bad))
  assert.equal(stateOf(s.live, eventId), 'no_action_needed')
})

test('an invalid Jev answer stays Unknown and never crosses', async (t) => {
  const raw = canary('raw-'),
    bad = canary('jev-')
  const s = setup(
    t,
    {
      complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[]'),
      jevBatch: async () => ({ q0: { choice: bad } }),
      proposerTurn: async (c, k, system, state) =>
        state.history.length > 0
          ? finish()
          : askBatch([{ type: 'choice', prompt: 'Currency?', options: ['USD', 'GBP'] }], 'systemone')
    },
    'reader-jev'
  )
  const eventId = s.receive('ev1', 'Invoice ' + raw + ' due.')
  await s.live.evaluate()
  // The Jev reader received the raw input as its untrusted source.
  assert.equal(s.seen.jev.length, 1)
  assert.ok(JSON.stringify(s.seen.jev[0].state).includes(raw))
  // The invalid structured answer never crossed; the slot stayed Unknown.
  for (const body of s.privileged()) assert.ok(!body.includes(bad), 'invalid Jev answer leaked')
  const last = JSON.parse(s.privileged().at(-1))
  assert.equal(last.state.history[0][0].answer, 'Unknown')
  assert.ok(!JSON.stringify(s.live.b.trace(eventId)).includes(bad))
  assert.equal(stateOf(s.live, eventId), 'no_action_needed')
})

test('an invalid SafeType answer triggers host-authored correction only', async (t) => {
  const raw = canary('raw-'),
    bad = canary('safe-')
  let safe = 0
  const s = setup(t, {
    complete: async (c, k, system) => {
      if (system.includes('dictionary word')) return 'invoice'
      safe++
      return safe === 1 ? '["' + bad + '"]' : '[4]'
    },
    proposerTurn: async (c, k, system, state) =>
      state.history.length > 0
        ? finish()
        : askBatch([{ type: 'integer', prompt: 'How many?', min: 0, max: 10 }])
  })
  const eventId = s.receive('ev1', 'Order ' + raw + ' quantity?')
  await s.live.evaluate()
  // hint, rejected value, corrected value: every reader call saw the raw input.
  assert.equal(s.seen.reader.length, 3)
  assert.ok(s.seen.reader.every(({ prompt }) => prompt.includes(raw)))
  // The correction carries instructions, never the rejected value.
  const correction = JSON.parse(s.seen.reader[2].prompt).correction
  assert.ok(!JSON.stringify(correction).includes(bad))
  assert.equal(correction.errors[0].issue, 'Return a JSON integer between 0 and 10.')
  for (const body of s.privileged()) {
    assert.ok(!body.includes(raw), 'raw input leaked into a privileged request')
    assert.ok(!body.includes(bad), 'invalid SafeType answer leaked')
  }
  const last = JSON.parse(s.privileged().at(-1))
  assert.equal(last.state.history[0][0].answer, 4)
  assert.ok(!JSON.stringify(s.live.b.trace(eventId)).includes(bad))
  assert.equal(stateOf(s.live, eventId), 'no_action_needed')
})

test('malformed reader payloads and types fail closed without echoing', async (t) => {
  const raw = canary('raw-'),
    bad = canary('malformed-')
  const replies = ['{"unexpected":"' + bad + '"}', 42]
  let i = 0
  const s = setup(t, {
    complete: async (c, k, system) => {
      if (system.includes('dictionary word')) return 'invoice'
      return replies[i++]
    },
    proposerTurn: async (c, k, system, state) =>
      state.history.length > 0
        ? finish()
        : askBatch([{ type: 'integer', prompt: 'How many?', min: 0, max: 10 }])
  })
  const eventId = s.receive('ev1', 'Order ' + raw)
  await s.live.evaluate()
  // A non-array JSON payload and a non-string wire reply are both rejected.
  assert.equal(s.seen.reader.length, 3)
  for (const body of s.privileged()) {
    assert.ok(!body.includes(bad), 'malformed payload leaked into a privileged request')
    assert.ok(!body.includes(raw), 'raw input leaked into a privileged request')
  }
  const last = JSON.parse(s.privileged().at(-1))
  assert.equal(last.state.history[0][0].answer, 'Unknown')
  assert.ok(!JSON.stringify(s.live.b.trace(eventId)).includes(bad))
})

test('a reader transport failure cannot carry private details into prompts', async (t) => {
  const bad = canary('failure-')
  let calls = 0
  const s = setup(t, {
    complete: async (c, k, system) => {
      if (system.includes('dictionary word')) return 'invoice'
      calls++
      throw Error('provider exploded with ' + bad)
    },
    proposerTurn: async (c, k, system, state) =>
      state.history.length > 0
        ? finish()
        : askBatch([{ type: 'integer', prompt: 'How many?', min: 0, max: 10 }])
  })
  const eventId = s.receive('ev1', 'Order quantity?')
  await s.live.evaluate()
  // An unavailable answer is not retried and its error is not replayed.
  assert.equal(calls, 1)
  for (const body of s.privileged()) assert.ok(!body.includes(bad), 'reader error leaked')
  assert.ok(!JSON.stringify(s.live.b.trace(eventId)).includes(bad))
  const last = JSON.parse(s.privileged().at(-1))
  assert.equal(last.state.history[0][0].answer, 'Unknown')
})

// --------------------------------------------------------- disclosure isolation

test('held text crosses only on approval and declines release nothing', async (t) => {
  const excerp = canary('excerpt-'),
    withheld = canary('withheld-')
  let asks = 0
  const s = setup(t, {
    complete: async (c, k, system) => {
      if (system.includes('dictionary word')) return 'invoice'
      return ++asks === 1 ? excerp : withheld
    },
    proposerTurn: async (c, k, system, state) =>
      !state.history?.length ? askText('First?') : state.history.length === 1 ? askText('Second?') : finish()
  })
  const eventId = s.receive('ev1', 'Note ' + excerp + ' and ' + withheld + ' together.')
  await s.live.evaluate()
  // Round one is pending: the excerpt exists only in the owner decision view.
  assert.equal(stateOf(s.live, eventId), 'disclosure')
  const [first] = s.desk.dispatch('trace', { id: eventId }).disclosures
  assert.equal(first.excerpt, excerp)
  for (const body of s.privileged()) assert.ok(!body.includes(excerp), 'held text leaked')
  s.desk.dispatch('disclose', { id: eventId, token: first.token, approve: true })
  await s.live.evaluate()
  // The approved excerpt crossed; the second held answer did not.
  const second = s.desk.dispatch('trace', { id: eventId }).disclosures[0]
  assert.equal(second.excerpt, withheld)
  const resumed = JSON.parse(s.privileged().at(-1))
  assert.ok(JSON.stringify(resumed.state.history).includes(excerp))
  assert.ok(!JSON.stringify(resumed.state.history).includes(withheld))
  s.desk.dispatch('disclose', { id: eventId, token: second.token, approve: false })
  await s.live.evaluate()
  const last = JSON.parse(s.privileged().at(-1))
  assert.deepEqual(
    last.state.history.map((batch) => batch.map((x) => x.answer)),
    [[excerp], ['Unknown']]
  )
  assert.ok(!JSON.stringify(last.state).includes(withheld), 'declined text leaked')
  assert.equal(stateOf(s.live, eventId), 'no_action_needed')
})

test('full disclosure releases exactly the selected snapshot on approval', async (t) => {
  const raw = canary('raw-'),
    declined = canary('declined-')
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : 'unused'),
    proposerTurn: async (c, k, system, state) =>
      state.history.length > 0
        ? finish()
        : { name: 'disclosure', args: { reason: 'Owner asked for the full input.' } }
  })
  const firstId = s.receive('ev1', 'Secret ' + raw + ' details.')
  const secondId = s.receive('ev2', 'Other secret ' + declined + ' details.')
  await s.live.evaluate()
  const [first] = s.desk.dispatch('trace', { id: firstId }).disclosures
  assert.match(first.excerpt, new RegExp(raw))
  assert.ok(!s.privileged().some((body) => body.includes(raw)))
  s.desk.dispatch('disclose', { id: firstId, token: first.token, approve: true })
  const [second] = s.desk.dispatch('trace', { id: secondId }).disclosures
  s.desk.dispatch('disclose', { id: secondId, token: second.token, approve: false })
  await s.live.evaluate()
  // Only the approved snapshot crossed, and only into the resumed privileged request.
  const envelopes = s.privileged()
  assert.equal(envelopes.filter((body) => body.includes(raw)).length, 1)
  assert.ok(!envelopes.some((body) => body.includes(declined)), 'declined disclosure leaked')
  assert.equal(stateOf(s.live, firstId), 'no_action_needed')
  assert.equal(stateOf(s.live, secondId), 'no_action_needed')
})

test('a restarted host resumes pending disclosures without replaying held text', async (t) => {
  const excerp = canary('excerpt-')
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : excerp),
    proposerTurn: async (c, k, system, state) =>
      state.history?.length ? finish() : askText('What is the code?')
  })
  const eventId = s.receive('ev1', 'Note ' + excerp + ' code.')
  await s.live.evaluate()
  assert.equal(stateOf(s.live, eventId), 'disclosure')
  // Restart: a fresh host over the same journal.
  const reopened = new Desktop(s.desk.app.files.root)
  const fresh = new Live(reopened.app, s.live.home, null, s.api)
  t.after(() => {
    fresh.stop()
    reopened.app.bus.db.close()
  })
  const held = reopened.dispatch('trace', { id: eventId }).disclosures[0]
  assert.equal(held.excerpt, excerp)
  assert.equal(reopened.app.bus.one('SELECT state FROM events WHERE id=?', eventId).state, 'disclosure')
  reopened.dispatch('disclose', { id: eventId, token: held.token, approve: true })
  await fresh.evaluate()
  const last = JSON.parse(s.privileged().at(-1))
  assert.ok(JSON.stringify(last.state.history).includes(excerp))
  assert.equal(stateOf(fresh, eventId), 'no_action_needed')
})

test('input search exposes matches only, summaries only after owner release', async (t) => {
  const excerp = canary('excerpt-')
  let phase = 'ask'
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : excerp),
    proposerTurn: async (c, k, system, state) => {
      if (state.history?.length || state.inputSearch?.length) return finish()
      return phase === 'ask'
        ? askText('What is the flight code?')
        : { name: 'search_inputs', args: { query: 'paris', reason: 'Find the booking.' } }
    }
  })
  // Event A holds a releasable answer; nothing is shared yet.
  const a = s.receive('srch-a', 'Flight to paris confirmed. Code ' + excerp + '.')
  await s.live.evaluate()
  const [item] = s.desk.dispatch('trace', { id: a }).disclosures
  assert.equal(item.canSummarize, true)
  // Event B searches before the release: only the match id is exposed.
  phase = 'search'
  const b = s.receive('srch-b', 'Meeting about paris agenda.')
  await s.live.evaluate()
  const before = JSON.parse(s.privileged().at(-1))
  assert.deepEqual(
    before.state.inputSearch[0].matches.map((m) => Object.keys(m)),
    [['id']]
  )
  assert.equal(before.state.inputSearch[0].matches[0].id, a)
  assert.ok(!JSON.stringify(before.state).includes(excerp))
  const models = activeModels(s.live.list())
  const query = 'SELECT summary FROM inputs WHERE id=' + a
  assert.deepEqual((await inputSearch(s.desk.app, b, models).sql(query)).rows, [[null]])
  // The owner releases the answer; it also becomes a reusable summary.
  s.desk.dispatch('disclose', { id: a, token: item.token, approve: true })
  await s.live.evaluate()
  // Event C searches after the release: the shared summary is visible.
  const c = s.receive('srch-c', 'Trip to paris dates.')
  await s.live.evaluate()
  const after = JSON.parse(s.privileged().at(-1))
  assert.deepEqual((await inputSearch(s.desk.app, c, models).sql(query)).rows, [[excerp]])
  assert.throws(() => inputSearch(s.desk.app, c, {}), /Search destination changed/)
  const fresh = s.receive('srch-d', 'Fresh review')
  assert.deepEqual((await inputSearch(s.desk.app, fresh, {}).sql(query)).rows, [[null]])
  assert.equal(after.state.inputSearch[0].matches.find((m) => m.id === a).summary, excerp)
  assert.equal(stateOf(s.live, c), 'no_action_needed')
})

test('follow-up commands carry released excerpts, never the raw record', async (t) => {
  const raw = canary('raw-'),
    excerp = canary('excerpt-')
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : excerp),
    proposerTurn: async (c, k, system, state) => {
      if (state.ownerCommand) return { name: 'reply', args: { message: 'Answered.', reason: 'Done.' } }
      return state.history?.length ? finish() : askText('What is the code?')
    }
  })
  const eventId = s.receive('ev1', 'Invoice ' + raw + ' reference ' + excerp + '. Booking in paris.')
  await s.live.evaluate()
  const [item] = s.desk.dispatch('trace', { id: eventId }).disclosures
  s.desk.dispatch('disclose', { id: eventId, token: item.token, approve: true })
  await s.live.evaluate()
  const command = s.live.command(eventId, 'What did we learn?')
  await s.live.evaluate()
  const cmdState = s.seen.proposer.at(-1).state
  const activity = JSON.stringify(cmdState.previousActivity)
  // The approved excerpt was released and may be reused; the raw record may not.
  assert.ok(activity.includes(excerp), 'released excerpt did not reach the command')
  assert.ok(!activity.includes(raw), 'raw record leaked into command activity')
  assert.ok(!JSON.stringify(cmdState).includes(raw), 'raw record leaked into the command prompt')
  assert.equal(stateOf(s.live, command), 'done')
})

test('PA requests never carry quarantine records, only released answers', async (t) => {
  const raw = canary('raw-'),
    excerp = canary('excerpt-')
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : excerp),
    proposerTurn: async (c, k, system, state) => {
      if (state.worker === 'chat.received')
        return state.inputSearch?.length
          ? { name: 'reply', args: { message: 'Found it.', reason: 'Done.' } }
          : { name: 'search_inputs', args: { query: 'paris', reason: 'Find it.' } }
      return state.history?.length ? finish() : askText('What is the flight code?')
    }
  })
  const eventId = s.receive('ev1', 'Flight to paris confirmed. Code ' + excerp + '.')
  await s.live.evaluate()
  const [item] = s.desk.dispatch('trace', { id: eventId }).disclosures
  s.desk.dispatch('disclose', { id: eventId, token: item.token, approve: true })
  await s.live.evaluate()
  await s.live.chat('What is the flight code?')
  const pa = s.seen.proposer.filter(({ state }) => state.worker === 'chat.received')
  assert.ok(pa.length >= 2)
  for (const { state } of pa)
    // The PA never receives the quarantine record itself.
    assert.ok(!JSON.stringify(state).includes(raw), 'raw input leaked into a PA request')
  // After the owner released a reusable summary, the PA may see it through search.
  assert.equal(pa.at(-1).state.inputSearch[0].matches[0].summary, excerp)
  assert.equal(stateOf(s.live, eventId), 'no_action_needed')
})

test('Dreamer evidence carries released summaries only', async (t) => {
  const released = canary('released-'),
    declined = canary('declined-'),
    raw = canary('raw-')
  let phase = 'released'
  const s = setup(t, {
    complete: async (c, k, system) => {
      if (system.includes('dictionary word')) return 'invoice'
      return phase === 'released' ? released : declined
    },
    proposerTurn: async (c, k, system, state) =>
      state.history?.length ? finish() : askText('What is the note?')
  })
  const a = s.receive('dream-a', 'Invoice ' + raw + ' note ' + released + '.')
  await s.live.evaluate()
  const [first] = s.desk.dispatch('trace', { id: a }).disclosures
  s.desk.dispatch('disclose', { id: a, token: first.token, approve: true })
  await s.live.evaluate()
  phase = 'declined'
  const b = s.receive('dream-b', 'Other ' + declined + ' note.')
  await s.live.evaluate()
  const [second] = s.desk.dispatch('trace', { id: b }).disclosures
  s.desk.dispatch('disclose', { id: b, token: second.token, approve: false })
  await s.live.evaluate()
  const evidence = reviewEvidence(s.desk.app, b + 1, activeModels(s.live.list()))
  const blob = JSON.stringify(evidence)
  // The owner-approved summary crossed; the declined answer and raw input did not.
  assert.ok(blob.includes(released), 'released summary missing from Dreamer evidence')
  assert.ok(!blob.includes(declined), 'declined answer leaked into Dreamer evidence')
  assert.ok(!blob.includes(raw), 'raw input leaked into Dreamer evidence')
})

// -------------------------------------------------------- workspace isolation

test('sandboxed workspace tools cannot reach quarantine storage', async (t) => {
  const s = setup(t)
  const secret = canary('storage-')
  const file = join(s.home, 'journal-copy.txt')
  writeFileSync(file, secret)
  const run = (name, args) =>
    inspectWorkspace(s.desk.app, s.home, ['@memory'], name, { project: '@memory', reason: 'check', ...args })
  // Absolute paths outside the managed inventory are not readable.
  await assert.rejects(run('read', { path: file }))
  // Listing and searching only walk the inventory; storage never appears.
  assert.ok(!(await run('ls', { path: '.' })).includes(secret))
  assert.ok(!(await run('find', { query: 'journal' })).includes(secret))
  assert.equal(await run('grep', { query: secret.slice(0, 10) }), '')
  if (process.platform === 'darwin') {
    // The sandbox denies the path; a failed sandbox is never retried on the host.
    const result = await run('bash', { command: 'cat "' + file + '"' })
    assert.notEqual(result.code, 0)
    assert.ok(!(result.output || '').includes(secret))
  }
})

test('reader and Jev connections cannot acquire workspace or output tools', async (t) => {
  const base = {
    name: 'R',
    description: 'Reader',
    enabled: true,
    interval: 60,
    type: 'model',
    model: 'm',
    url: 'https://reader2.test/v1'
  }
  assert.throws(
    () => validateConnection({ ...base, provider: 'reader', workspace: true }, []),
    /Readers cannot access the workspace/
  )
  assert.throws(
    () => validateConnection({ ...base, provider: 'jev', workspace: true }, []),
    /Jev supports Proposer review only/
  )
  assert.equal(validateConnection({ ...base, workspace: true }, []).workspace, true)
  // Model connections never surface as external output tools.
  assert.deepEqual(outputs.model, [])
  const s = setup(t)
  assert.ok(
    capabilities(s.desk.app).every((c) => !c.connection || s.live.find(c.connection).type !== 'model')
  )
})

// ------------------------------------------------------- output permissions

test('invalid or duplicate batches never partially execute', async (t) => {
  let connId,
    mode = 'duplicate'
  const call = () => ({
    name: 'files_create',
    args: { reason: 'Save it.', connection: connId, name: 'report.md', body: 'text' }
  })
  const s = setup(t, {
    deliver: async () => {},
    proposerTurn: async (c, k, system, state) => {
      if (state.takenActions?.length) return finish()
      if (mode === 'duplicate') return [call(), call()] // identical calls fail validation
      if (mode === 'rollback')
        return [call(), { name: 'files_create', args: { ...call().args, body: undefined } }]
      return call()
    }
  })
  connId = s.add({ ...s.watch, 'files.create': 'allow' })
  s.desk.dispatch('settings', { key: 'toolBudget', value: 2, base: s.desk.snapshot().config })
  const first = s.receive('ev1', 'First')
  await s.live.evaluate()
  assert.equal(s.seen.deliver.length, 0)
  assert.equal(s.desk.app.pending().length, 0)
  // Invalid corrections repeat until the model-turn budget stops the review.
  assert.equal(stateOf(s.live, first), 'done')
  mode = 'rollback'
  const second = s.receive('ev2', 'Second')
  await s.live.evaluate()
  // A valid item beside an invalid one never reaches staging.
  assert.equal(s.seen.deliver.length, 0)
  assert.equal(stateOf(s.live, second), 'done')
  mode = 'valid'
  const third = s.receive('ev3', 'Third')
  await s.live.evaluate()
  // Only the fully valid batch executes.
  assert.equal(s.seen.deliver.length, 1)
  assert.equal(s.seen.deliver[0].call.name, 'report.md')
  assert.equal(stateOf(s.live, third), 'done')
})

test('uncertain deliveries stop after one attempt and record safely', async (t) => {
  const netErr = canary('net-')
  let connId
  const s = setup(t, {
    deliver: async () => {
      throw Error('socket hang up ' + netErr)
    },
    proposerTurn: async (c, k, system, state) =>
      state.takenActions?.length
        ? finish()
        : {
            name: 'email_send',
            args: {
              reason: 'Send it.',
              connection: connId,
              to: 'shop@example.test',
              title: 'Order',
              body: 'Status?'
            }
          }
  })
  connId = s.add(
    { ...s.mail, smtp: 'smtp.example.test', from: 'owner@example.test', 'email.send': 'allow' },
    'secret'
  )
  const eventId = s.receive('ev1', 'Order status?')
  await s.live.evaluate()
  assert.equal(s.seen.deliver.length, 1)
  assert.equal(opState(s.live), 'uncertain')
  await s.live.evaluate() // an uncertain delivery is never retried
  assert.equal(s.seen.deliver.length, 1)
  assert.ok(!JSON.stringify(s.live.b.trace(eventId)).includes(netErr), 'provider detail leaked')
  assert.equal(stateOf(s.live, eventId), 'done')
})

test('the journal distinguishes policy and owner dispatch', async (t) => {
  let target, allowConn
  const s = setup(t, {
    deliver: async () => {},
    proposerTurn: async (c, k, system, state) =>
      state.takenActions?.length
        ? finish()
        : {
            name: 'files_create',
            args: {
              reason: 'Save it.',
              connection: target,
              name: target === allowConn ? 'allow.md' : 'ask.md',
              body: 'text'
            }
          }
  })
  allowConn = s.add({ ...s.watch, 'files.create': 'allow' })
  const askConn = s.add({ ...s.watch, name: 'Second', 'files.create': 'ask' })
  target = allowConn
  const a = s.receive('ev1', 'First')
  await s.live.evaluate()
  // Allow executed without a decision, recorded as policy.
  assert.equal(s.seen.deliver.length, 1)
  assert.equal(opState(s.live), 'executed')
  const allowSteps = s.live.b.trace(a).steps
  assert.ok(allowSteps.some((x) => x.gate === 'execution' && x.actor === 'policy'))
  assert.ok(allowSteps.some((x) => x.state === 'executed'))
  // Ask waits; the owner approval is recorded as owner.
  target = askConn
  const b = s.receive('ev2', 'Second')
  await s.live.evaluate()
  assert.equal(s.seen.deliver.length, 1)
  const [request] = s.desk.app.pending()
  assert.equal(request.call.tool, 'files.create')
  await s.live.decision(request.token, true)
  assert.equal(s.seen.deliver.length, 2)
  const askSteps = s.live.b.trace(b).steps
  assert.ok(askSteps.some((x) => x.gate === 'execution' && x.actor === 'owner'))
  // A rejected action is never dispatched.
  const c = s.receive('ev3', 'Third')
  await s.live.evaluate()
  const [rejected] = s.desk.app.pending()
  await s.live.decision(rejected.token, false)
  assert.equal(s.seen.deliver.length, 2)
  assert.equal(s.live.b.one('SELECT state FROM operations WHERE token=?', rejected.token).state, 'rejected')
  assert.equal(stateOf(s.live, c), 'done')
})

test('scheduled workers deliver allowed outputs and see no quarantine text', async (t) => {
  const raw = canary('raw-')
  let connId
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[]'),
    deliver: async () => {},
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      if (state.takenActions?.length) return finish()
      const name = state.worker ? (state.previousActivity?.length ? 'run2.md' : 'run1.md') : 'email.md'
      return { name: 'files_create', args: { reason: 'Report.', connection: connId, name, body: 'Report.' } }
    }
  })
  connId = s.add({ ...s.watch, 'files.create': 'allow' })
  // An email input keeps a raw canary in the journal.
  const eventId = s.receive('ev1', 'Invoice ' + raw + ' due.')
  await s.live.evaluate()
  assert.equal(s.seen.deliver.length, 1)
  s.desk.dispatch('job', {
    title: 'Report',
    time: '09:00',
    date: '2027-01-01',
    repeat: 'daily',
    timeZone: 'UTC',
    enabled: true,
    target: '@memory',
    base: s.desk.snapshot().jobBase
  })
  s.desk.schedule(new Date('2027-01-01T09:00:00Z'))
  await s.live.evaluate()
  assert.equal(s.seen.deliver.length, 2)
  s.desk.schedule(new Date('2027-01-02T09:00:00Z'))
  await s.live.evaluate()
  assert.equal(s.seen.deliver.length, 3)
  // Scheduled runs share the mode and never ingest other events' quarantine text.
  const workers = turns.filter((state) => state.worker === 'task.due')
  assert.equal(workers.length, 2)
  for (const state of workers)
    assert.ok(!JSON.stringify(state).includes(raw), 'quarantine leaked to a worker')
  assert.equal(workers[1].previousActivity.length, 1)
  assert.equal(workers[1].previousActivity[0].tool, 'files.create')
  for (const state of turns)
    if (state.takenActions?.length) assert.equal(state.takenActions[0].outcome, 'Delivered')
  assert.equal(s.desk.app.pending().length, 0)
})

test('a file change carries only its checked counts into the privileged prompt', async (t) => {
  const secret = canary('file-')
  const turns = []
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[]'),
    proposerTurn: async (c, k, system, state) => {
      turns.push(state)
      return finish()
    }
  })
  const connId = s.add(s.watch)
  writeFileSync(join(s.folder, 'seed.txt'), 'seed')
  await s.live.sync(connId) // baseline the folder
  writeFileSync(join(s.folder, 'note.txt'), 'top ' + secret + '\nbottom\n')
  await s.live.sync(connId)
  await s.live.sync(connId)
  await s.live.evaluate()
  const fileTurns = turns.filter((state) => state.source === 'file change')
  assert.ok(fileTurns.length >= 1, 'the file change reached the proposer')
  // The checked sentence reports counts, never the file text.
  assert.ok(
    fileTurns.some((state) => /The change edits 2 lines and the file is 2 lines long\./.test(state.input))
  )
  for (const state of fileTurns)
    assert.ok(!state.input.includes(secret), 'file content leaked into the input line')
  for (const envelope of s.privileged())
    assert.ok(!envelope.includes(secret), 'file content leaked to a privileged request')
})

test('PA chat outputs deliver immediately on Allow', async (t) => {
  let connId
  const s = setup(t, {
    deliver: async () => {},
    proposerTurn: async (c, k, system, state) => {
      if (state.previousActivity?.some((a) => a.tool === 'files.create'))
        return { name: 'reply', args: { message: 'Saved.', reason: 'Done.' } }
      return {
        name: 'files_create',
        args: { reason: 'Save it.', connection: connId, name: 'draft.md', body: 'text' }
      }
    }
  })
  connId = s.add({ ...s.watch, 'files.create': 'allow' })
  const chatId = await s.live.chat('Save a draft file')
  assert.equal(s.seen.deliver.length, 1)
  assert.equal(s.desk.app.pending().length, 0)
  // The delivery executed without a decision and is recorded as policy.
  assert.equal(opState(s.live), 'executed')
  const steps = s.live.b.trace(chatId).steps
  assert.ok(steps.some((x) => x.gate === 'execution' && x.actor === 'policy'))
  assert.ok(steps.some((x) => x.state === 'executed'))
  // The owner conversation continued with the recorded tool result.
  assert.equal(s.live.b.all("SELECT id FROM events WHERE topic='chat.received'").length, 2)
})

// ------------------------------------------------- the serialised request boundary

const loopbackProposer = (t, bodies, firstCall) => {
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      bodies.push(raw)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          usage: { prompt_tokens: 120, prompt_tokens_details: { cached_tokens: 80 } },
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                tool_calls: [
                  {
                    type: 'function',
                    function:
                      bodies.length === 1 && firstCall
                        ? firstCall
                        : { name: 'no_action_needed', arguments: '{"reason":"Nothing actionable."}' }
                  }
                ]
              }
            }
          ]
        })
      )
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      t.after(() => server.close())
      resolve(`http://127.0.0.1:${server.address().port}/v1`)
    })
  })
}

test('SQL results cross the wire without raw captures or rejected reader answers', async (t) => {
  const bodies = []
  const url = await loopbackProposer(t, bodies, {
    name: 'query_sql',
    arguments: JSON.stringify({ query: 'SELECT * FROM inputs', reason: 'Review earlier inputs' })
  })
  const secret = canary('raw')
  const rejected = canary('rejected')
  const s = setup(t, { complete: async () => 'invoice' })
  const prior = s.receive('old', secret)
  s.live.b.run("UPDATE events SET state='done' WHERE id=?", prior)
  s.live.b.run('UPDATE quarantine SET rejected=? WHERE event=?', JSON.stringify([rejected]), prior)
  s.live.api.proposerTurn = (c, ...args) => proposerTurn({ ...c, url }, ...args)
  s.receive('new', 'Another invoice')
  await s.live.evaluate()
  assert.equal(bodies.length, 2)
  const result = JSON.parse(JSON.parse(bodies[1]).messages.find((m) => m.role === 'tool').content)
  assert.deepEqual(
    result.rows.map((row) => row[0]),
    [prior]
  )
  for (const value of [secret, rejected, 'private@example.test']) assert.ok(!bodies.join('').includes(value))
})

test('the privileged request boundary excludes state fields outside the allowlist', async (t) => {
  const leak = canary('leak')
  const bodies = []
  const url = await loopbackProposer(t, bodies)
  await proposerTurn(
    { type: 'model', url, model: 'm' },
    '',
    'system prompt',
    {
      history: [],
      calls: [],
      markdown: {},
      input: 'A new email arrived.',
      hint: 'invoice',
      source: 'email',
      projects: ['@memory'],
      quarantineBody: leak,
      pendingExcerpt: leak
    },
    [{ function: { name: 'no_action_needed' } }]
  )
  assert.equal(bodies.length, 1)
  // Allowlisted state reaches the wire; everything else stays inside the host.
  const prompt = JSON.parse(bodies[0])
    .messages.map((m) => m.content)
    .join('\n')
  assert.ok(prompt.includes('"hint":"invoice"'))
  assert.ok(!bodies[0].includes(leak))
})

test('a live review serialises no quarantine content into the real request', async (t) => {
  const raw = canary('raw-')
  const bodies = []
  const url = await loopbackProposer(t, bodies)
  const base = mkdtempSync(join(tmpdir(), 'iso-wire-'))
  const home = join(base, 'data')
  const desk = new Desktop(join(home, 'workspace'))
  const live = new Live(desk.app, home, codec, {
    deliver: async () => {},
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : '[]')
  })
  t.after(() => {
    live.stop()
    desk.app.bus.db.close()
    rmSync(base, { recursive: true })
  })
  live.configure({
    base: live.snapshot().connectionBase,
    value: {
      name: 'Wire',
      description: 'Loopback model',
      project: '',
      enabled: true,
      interval: 60,
      type: 'model',
      url,
      model: 'm'
    }
  })
  live.configure({
    base: live.snapshot().connectionBase,
    value: {
      name: 'Reader',
      description: 'Reader',
      project: '',
      enabled: true,
      interval: 60,
      type: 'model',
      url: 'https://reader.test/v1',
      model: 'reader',
      provider: 'reader'
    }
  })
  const id = desk.app.receive({
    id: 'wire',
    from: 'private@example.test',
    body: 'Book the ' + raw + ' flight'
  })
  desk.app.drain()
  await live.evaluate()
  assert.equal(desk.app.bus.one('SELECT state FROM events WHERE id=?', id).state, 'no_action_needed')
  assert.equal(bodies.length, 1)
  assert.deepEqual(desk.app.bus.trace(id).steps.find((s) => s.modelUsage)?.modelUsage, {
    request: 1,
    cached: 80,
    total: 120
  })
  // The real serialised request carries validated state but no quarantine content.
  const prompt = JSON.parse(bodies[0])
    .messages.map((m) => m.content)
    .join('\n')
  assert.ok(prompt.includes('"hint":"invoice"'))
  assert.ok(!bodies[0].includes(raw))
  assert.ok(!bodies[0].includes('private@example.test'))
})

test('a declined answer never becomes a reusable summary', async (t) => {
  const excerp = canary('excerpt-')
  const s = setup(t, {
    complete: async (c, k, system) => (system.includes('dictionary word') ? 'invoice' : excerp),
    proposerTurn: async (c, k, system, state) =>
      state.history?.length ? finish() : askText('What is the code?')
  })
  const a = s.receive('ev1', 'Flight to paris confirmed. Code ' + excerp + '.')
  await s.live.evaluate()
  const [item] = s.desk.dispatch('trace', { id: a }).disclosures
  // A pending answer is not reusable yet...
  assert.equal(s.live.b.one('SELECT count(*) AS n FROM shared_summaries WHERE input=?', a).n, 0)
  s.desk.dispatch('disclose', { id: a, token: item.token, approve: false })
  await s.live.evaluate()
  // ...and a declined answer never becomes one.
  assert.equal(s.live.b.one('SELECT count(*) AS n FROM shared_summaries WHERE input=?', a).n, 0)
  assert.equal(stateOf(s.live, a), 'no_action_needed')
})

test('tool continuations keep the exact prefix and append only newly checked results', async (t) => {
  const bodies = []
  const url = await loopbackProposer(t, bodies)
  for (const worker of ['chat.received', 'dream.run', undefined]) {
    const run = {}
    const state = {
      worker,
      history: [],
      calls: [],
      markdown: {},
      input: 'Review',
      ...(!worker && { currentInputId: 42 }),
      workspaceResults: [],
      inputSearch: [],
      turnsUsed: 0,
      turnsRemaining: 4
    }
    const turn = async () => {
      await proposerTurn(
        { type: 'model', url, model: 'm' },
        '',
        'system',
        state,
        [{ function: { name: 'no_action_needed' } }],
        {},
        run
      )
      return JSON.parse(bodies.at(-1)).messages
    }
    const first = await turn()
    state.inputSearch.push({ query: 'initial-search', matches: [] })
    const searched = await turn()
    assert.deepEqual(searched.slice(0, first.length), first)
    state.workspaceResults.push({ name: 'read', args: { path: 'x' }, result: 'checked-file' })
    state.turnsUsed++
    state.turnsRemaining--
    state.approvalPending = [{ tool: 'edit', count: 1 }]
    const second = await turn()
    assert.deepEqual(second.slice(0, searched.length), searched)
    assert.equal(second.at(-2).tool_call_id, second.at(-3).tool_calls[0].id)
    assert.equal(JSON.parse(second.at(-2).content), 'checked-file')
    state.history.push([{ answer: 5 }])
    state.calls.push({ name: 'safetype', args: {} })
    state.inputSearch.push({ query: 'query-one', matches: [] })
    state.turnsUsed++
    state.turnsRemaining--
    delete state.approvalPending
    state.quarantineBody = 'never-send'
    const third = await turn()
    assert.deepEqual(third.slice(0, second.length), second)
    assert.deepEqual(JSON.parse(third.at(-2).content), worker ? [5] : { inputId: 42, answers: [5] })
    state.history.push([{ inputId: 41, answer: 'approved' }])
    state.calls.push({ name: 'disclosure', args: { inputId: 41 } })
    const replay = (await turn()).filter((m) => m.role === 'tool' && m.tool_call_id.startsWith('round_'))
    assert.deepEqual(
      replay.map((m) => JSON.parse(m.content)),
      [worker ? [5] : { inputId: 42, answers: [5] }, { inputId: 41, answers: ['approved'] }]
    )
    assert.deepEqual(JSON.parse(third.at(-1).content).current, {
      turnsUsed: 2,
      turnsRemaining: 2,
      approvalPending: []
    })
    assert.doesNotMatch(JSON.stringify(third.slice(second.length)), /checked-file|never-send/)
    state.workspaceResults.length = 0
    assert.doesNotMatch(JSON.stringify(await turn()), /checked-file/)
  }
})
