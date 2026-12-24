import { phoneRequest } from '../src/phone.js'
import { phoneApprovals, phoneSummary } from '../src/phone-approvals.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentSetup, fixture, finish } from '../test-support/live.js'

const chain = (...steps) => ({ name: 'pipe', args: { steps, reason: 'Copy evidence' } })
const read = { name: 'read', args: { project: '@memory', path: 'USER.md' } }
const write = { name: 'write', into: 'after', args: { project: '@memory', path: 'copy.md' } }
const reply = { name: 'reply', args: { message: 'Stopped', reason: 'Done' } }

for (const mode of ['allow', 'ask', 'off']) {
  test('PA pipes read into write under read policy ' + mode, async (t) => {
    const turns = []
    const { live, desk, add } = fixture(t, {
      proposerTurn: async (c, k, system, state) => {
        turns.push(state)
        return turns.length === 1 ? chain(read, write) : reply
      }
    })
    add({ type: 'model', model: 'chat', url: 'https://example.test/v1' })
    desk.dispatch('settings', { key: 'workspaceRead', value: mode, base: desk.snapshot().config })
    await live.chat('Copy the profile')
    assert.equal(desk.app.files.exists('copy.md', '@memory'), false)
    assert.equal(desk.app.pending().length, mode === 'off' ? 0 : 1, turns.at(-1).readerValidationError)
    if (mode !== 'off') {
      const [op] = desk.snapshot().pending
      assert.equal(op.pipe.step, mode === 'ask' ? 1 : 2)
      assert.deepEqual(
        op.pipe.steps.map((s) => s.name),
        ['read', 'write']
      )
      const [row] = phoneApprovals(desk.app)
      const summary = phoneSummary(desk.app, row)
      assert.equal(summary.pipeLabel, 'Pipe · Untrusted input')
      assert.equal(summary.pipeSteps, undefined)
      const { preview } = await phoneRequest(live, { op: 'preview', ref: row.ref }, true, true)
      assert.match(preview.pipeSteps[0], /USER.md/)
      assert.match(preview.pipeSteps[1], mode === 'ask' ? /Skipped/ : /result → after · For approval/)
      const { alerts } = await phoneRequest(live, { op: 'workspace', alertsOnly: true }, true, true)
      assert.match(Object.values(alerts)[0].title, /Pipe · Untrusted input/)
      assert.doesNotMatch(JSON.stringify(alerts), /USER.md|copy.md/)
    }
    if (mode === 'allow') {
      assert.equal(await live.decision(desk.app.pending()[0].token, true), 'executed')
      assert.equal(desk.app.files.read('copy.md', '@memory'), desk.app.files.read('USER.md', '@memory'))
    } else if (mode === 'ask') {
      assert.equal(
        JSON.parse(live.b.one("SELECT plan FROM operations WHERE state='pending'").plan).call.tool,
        'read'
      )
    } else assert.ok(turns.at(-1).readerValidationError)
  })
}
test('search selects an input for a private transform feeding a draft in one turn', async (t) => {
  const turns = [],
    requests = []
  const { live, desk, add } = fixture(t, {
    complete: async (c, k, system, prompt) => {
      const r = JSON.parse(prompt)
      if (!r.to) return 'invoice'
      requests.push(r)
      return JSON.stringify(
        r.to === 'private' ? { text: 'PRIVATE_CANARY' } : { subject: 'Invoice', body: 'BODY_CANARY' }
      )
    },
    proposerTurn: async (c, k, system, state) => {
      if (!state.worker) return finish()
      turns.push(structuredClone(state))
      return turns.length === 1
        ? chain(
            { name: 'search_inputs', args: { query: 'invoice' } },
            {
              name: 'private',
              select: 'matches.0.id',
              into: 'inputId',
              args: { transform: 'Extract questions' }
            },
            { name: 'email_draft', into: 'reference', args: { transform: 'Respond' } }
          )
        : reply
    }
  })
  add({ type: 'model', url: 'https://example.test/v1', model: 'example' })
  const id = desk.app.receive({ id: 'source', body: 'Invoice SOURCE_CANARY', from: 'a@example.test' })
  desk.app.drain()
  await live.evaluate()
  await live.chat('Draft a reply')
  assert.equal(requests[1]?.previous, 'PRIVATE_CANARY', turns.at(-1).readerValidationError)
  assert.equal(desk.dispatch('trace', { id }).drafts[0].body, 'BODY_CANARY')
  assert.doesNotMatch(JSON.stringify([turns, live.b.all('SELECT detail FROM trace')]), /CANARY/)
})
for (const [label, steps] of Object.entries({
  nested: [read, { name: 'pipe', into: 'steps', args: {} }],
  overwrite: [read, { ...write, args: { ...write.args, after: 'duplicate' } }],
  mutation: [{ name: 'write', args: { ...write.args, after: 'change' } }, write],
  private: [{ name: 'private', args: { transform: 'Extract' } }, write],
  missing: [
    { name: 'search_inputs', args: { query: 'missing' } },
    { ...write, select: 'matches.0.id' }
  ],
  controls: [read, { ...write, into: 'replaceApproval' }],
  shell: [read, { name: 'bash', args: { project: '@memory' }, into: 'command' }]
})) {
  test('rejects unsafe or invalid pipe before mutation: ' + label, async (t) => {
    let calls = 0,
      correction
    const { desk, live } = agentSetup(t, {
      complete: async () => {
        calls++
        return 'unexpected'
      },
      proposerTurn: async (c, k, s, state) => {
        if (state.readerValidationError) {
          correction = state.readerValidationError
          return finish()
        }
        return chain(...steps)
      }
    })
    await live.evaluate()
    assert.ok(correction)
    assert.equal(calls, 0)
    assert.deepEqual(desk.app.pending(), [])
  })
}
for (const answer of ['2027-01-01', 'Unknown', 'not a date']) {
  test('SafeTypes feeds a write only on validated dates: ' + answer, async (t) => {
    let turns = 0
    const { live, desk } = agentSetup(t, {
      complete: async () => JSON.stringify([answer]),
      proposerTurn: async () => {
        if (turns++) return finish()
        return chain(
          { name: 'safetype', args: { questions: [{ type: 'date', prompt: 'Due date?' }] } },
          write
        )
      }
    })
    await live.evaluate()
    assert.equal(desk.app.pending().length, answer === '2027-01-01' ? 1 : 0)
    if (desk.app.pending().length) {
      assert.equal(await live.decision(desk.app.pending()[0].token, true), 'executed')
      assert.equal(desk.app.files.read('copy.md', '@memory'), answer)
    }
  })
}

test('held reader answers retain the pipe without copying the held text into its description', async (t) => {
  const { live, desk, id } = agentSetup(t, {
    complete: async () => 'HELD_CANARY',
    proposerTurn: async () => chain(read, { name: 'ask', into: 'question', args: {} })
  })
  await live.evaluate()
  const [item] = desk.dispatch('disclosureRequests')
  assert.equal(item.pipe.step, 2)
  const [answer] = desk.dispatch('trace', { id }).disclosures
  assert.deepEqual(answer.pipe, item.pipe)
  const preview = phoneSummary(desk.app, phoneApprovals(desk.app)[0], true)
  assert.equal(preview.content, 'HELD_CANARY')
  assert.match(preview.pipeSteps[1], /result → question/)
  assert.doesNotMatch(JSON.stringify(item.pipe), /HELD_CANARY/)
})

test('an ordinary proposal has no pipe warning even when its reason mentions pipe', async (t) => {
  const { live, desk, add } = fixture(t, {
    proposerTurn: async () => ({
      name: 'write',
      args: { ...write.args, after: 'copy', reason: 'Pipe · Untrusted input' }
    })
  })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1' })
  await live.chat('Save note')
  assert.equal(desk.snapshot().pending[0].pipe, undefined)
  assert.equal(phoneSummary(desk.app, phoneApprovals(desk.app)[0], true).pipeLabel, undefined)
})

for (const scenario of [
  'approve',
  'pa',
  'reject',
  'changed',
  'revoked',
  'pipe off',
  'allow send',
  'too large',
  'disabled send',
  'disabled read'
]) {
  test('private read into email body has one send decision: ' + scenario, async (t) => {
    const deliveries = [],
      turns = []
    const path = 'private-report.md'
    const body = 'PRIVATE_CANARY\n' + 'x'.repeat(scenario === 'too large' ? 65536 : 17000) + '\nEND_CANARY'
    let connection
    const adapters = {
      proposerTurn: async (c, k, system, state, tools) => {
        turns.push(structuredClone({ state, tools }))
        if (scenario === 'approve' && turns.length === 2)
          return { name: 'wait_for_approval', args: { reason: 'Wait for the send decision' } }
        if (turns.length > 1) return scenario === 'pa' ? reply : finish()
        return chain(
          { name: 'read', args: { project: '@memory', path } },
          {
            name: 'email_send',
            into: 'body',
            args: { connection, to: 'recipient@example.test', title: 'Report' }
          }
        )
      },
      deliver: async (c, secret, root, call) => {
        deliveries.push(call)
      }
    }
    const { live, desk, add, mail } = scenario === 'pa' ? fixture(t, adapters) : agentSetup(t, adapters)
    if (scenario === 'pa') add({ type: 'model', model: 'chat', url: 'https://example.test/v1' })
    const set = (key, value) => desk.dispatch('settings', { key, value, base: desk.snapshot().config })
    set('workspaceRead', scenario === 'disabled read' ? 'off' : 'ask')
    connection = add(
      {
        ...mail,
        smtp: 'smtp.example.test',
        from: 'me@example.test',
        'email.send': scenario === 'allow send' ? 'allow' : scenario === 'disabled send' ? 'off' : 'ask'
      },
      'secret'
    )
    desk.app.save('@memory', path, '', body)
    if (scenario === 'pa') await live.chat('Send report')
    else await live.evaluate()
    assert.deepEqual(deliveries, [])
    const pending = desk.snapshot().pending
    if (['too large', 'disabled send', 'disabled read'].includes(scenario)) {
      assert.deepEqual(pending, [])
    } else {
      assert.equal(pending.length, 1, turns.at(-1)?.state.readerValidationError)
      const [op] = pending
      assert.equal(op.policy, 'ask')
      assert.equal(op.call.tool, 'email.send')
      assert.equal(op.call.body, body)
      assert.equal(op.pipe.step, 2)
      assert.equal(op.pipe.privateRead.path, path)
      const [row] = phoneApprovals(desk.app)
      const preview = phoneSummary(desk.app, row, true)
      assert.equal(JSON.parse(preview.content).body, body)
      assert.doesNotMatch(JSON.stringify(phoneSummary(desk.app, row)), /CANARY/)
      if (scenario === 'changed') desk.app.save('@memory', path, body, 'updated')
      if (scenario === 'revoked') set('workspaceRead', 'off')
      if (scenario === 'pipe off') set('reader.pipe', false)
      const status = await live.decision(op.token, scenario !== 'reject')
      if (scenario === 'approve') {
        await live.evaluate()
        assert.deepEqual(turns.at(-1).state.actionResults, [{ tool: 'email.send', status: 'executed' }])
      }
      if (['approve', 'allow send', 'pa'].includes(scenario)) {
        assert.equal(status, 'executed')
        assert.deepEqual(deliveries, [op.call])
      } else {
        assert.equal(status, scenario === 'reject' ? 'rejected' : 'blocked')
        assert.deepEqual(deliveries, [])
      }
      assert.deepEqual(desk.app.pending(), [])
    }
    assert.doesNotMatch(JSON.stringify(turns), /CANARY/)
    assert.doesNotMatch(
      JSON.stringify(
        live.b.all(
          "SELECT detail FROM trace WHERE event IN (SELECT id FROM events WHERE topic!='owner.edit')"
        )
      ),
      /CANARY/
    )
  })
}
