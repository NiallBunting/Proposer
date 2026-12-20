import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { timeline } from '../desktop/timeline.js'
import { pendingApproval } from '../src/bus.js'
import { fixture, agentSetup, finish, proposeInvoice } from '../test-support/live.js'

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
