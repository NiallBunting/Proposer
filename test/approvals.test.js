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
  // Turn two sees the draft waiting for owner approval.
  assert.ok(turns[1].approvalPending?.some((x) => x.tool === 'projects.create_task'))
  assert.equal(pendingApproval(live.b, id), true)
  const [op] = desk.app.pending()
  assert.equal(op.call.tool, 'projects.create_task')
})

test('a reviewed task cannot become a second approval after a permission change', async (t) => {
  const { live, desk, add } = fixture(t, { jevChoice: async () => 'review' })
  const brain = add({ type: 'model', provider: 'jev', model: 'review', url: 'https://example.test/v1' })
  desk.dispatch('settings', { key: 'projects.create_task', value: 'allow', base: desk.snapshot().config })
  const id = desk.app.receive({ id: 'review', from: 'test@example.test', body: 'Invoice due' })
  desk.app.drain()
  const event = live.b.one('SELECT * FROM events WHERE id=?', id)
  live.execution.stageProposals(event, [
    {
      call: {
        tool: 'memory.note',
        project: '@memory',
        path: 'emailtool/test/order.md',
        body: 'Order 42 expected Tuesday.'
      },
      step: { actor: 'proposer', decision: 'propose', tool: 'memory.note', outcome: 'Propose a memory note' }
    }
  ])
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
  assert.equal(
    rows.find((r) => r.data?.selected?.tool === 'projects.create_task').call.tool,
    'projects.create_task'
  )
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

test('dropping a PA draft closes its card without writing', async (t) => {
  let connection, first
  const { live, desk, add, watch, folder } = fixture(t, {
    proposerTurn: async (c, k, system, state, tools) => {
      if (!first)
        return {
          name: 'files_create',
          args: { connection, name: 'draft.txt', body: 'Draft', reason: 'Draft.' }
        }
      const props = tools.find((t) => t.function.name === 'reply').function.parameters.properties
      assert.deepEqual(props.withdrawApproval.enum, [first])
      return {
        name: 'reply',
        args: { message: 'Dropped.', reason: 'Owner cancelled.', withdrawApproval: first }
      }
    }
  })
  connection = add({ ...watch })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1' })
  first = await live.chat('Draft a file')
  const [old] = desk.app.pending()
  await live.chat('Drop that draft')
  assert.deepEqual(desk.app.pending(), [])
  await assert.rejects(live.review(old.token, true), /Invalid approval/)
  assert.equal(existsSync(join(folder, 'draft.txt')), false)
})

test('no_action_needed can explicitly withdraw an obsolete proposal', async (t) => {
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) =>
      state.takenActions
        ? { name: 'no_action_needed', args: { reason: 'Duplicate.', withdrawApproval: id } }
        : { name: 'capture_observation', args: { body: 'Draft', reason: 'Initial fact.' } }
  })
  await live.evaluate()
  assert.deepEqual(desk.app.pending(), [])
  assert.ok(timeline(live.b.trace(id)).some((x) => x.label === 'Withdrawn without execution'))
})

test('a late withdrawal cannot overwrite an owner decision', async (t) => {
  let old
  const { live, desk, id } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) => {
      if (!state.takenActions)
        return { name: 'capture_observation', args: { body: 'Draft', reason: 'Initial fact.' } }
      if (old) return finish()
      old = desk.app.pending()[0]
      desk.app.review(old.token, false)
      return { name: 'no_action_needed', args: { reason: 'Duplicate.', withdrawApproval: id } }
    }
  })
  await live.evaluate()
  assert.equal(live.b.one('SELECT state FROM operations WHERE token=?', old.token).state, 'rejected')
  assert.ok(!live.b.trace(id).steps.some((step) => step.outcome === 'Withdrawn without execution'))
})

test('a changed file closes the PA card once and a retry needs a fresh approval', async (t) => {
  const turns = []
  const { desk, live, add } = fixture(t, {
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      return {
        name: 'create_task',
        args: { project: 'other', title: 'Review the draft', reason: 'Requested' }
      }
    }
  })
  desk.dispatch('create', { title: 'Other' })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1', workspace: true })
  await live.chat('Create a task about the draft')
  const [old] = desk.app.pending()
  desk.app.save('other', old.file, desk.app.files.read(old.file, 'other'), 'Owner edit')
  assert.deepEqual(desk.snapshot().pending, [])
  assert.equal(await live.desktopDecision(old.token, true), 'closed')
  await live.evaluate()
  await live.evaluate()
  assert.equal(turns.length, 2)
  assert.match(turns[1].previousActivity.at(-1).result, /file changed/i)
  const [next] = desk.app.pending()
  assert.notEqual(next.token, old.token)
  assert.equal(desk.app.files.read(old.file, 'other'), 'Owner edit')
  assert.match(next.after, /Owner edit/)
})

test('input review receives conflict feedback without the changed contents', async (t) => {
  const turns = []
  const { live, desk } = agentSetup(t, {
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      if (turns.length > 1) return finish()
      return { name: 'capture_observation', args: { reason: 'Remember.', body: 'Cabin code 4417' } }
    }
  })
  await live.evaluate()
  const [old] = desk.app.pending()
  const { project } = old.call
  desk.app.save(project, old.file, desk.app.files.read(old.file, project), 'Private edit')
  await live.evaluate()
  assert.deepEqual(desk.app.pending(), [])
  assert.match(turns.at(-1).executionFeedback.join(' '), /file changed/i)
  assert.doesNotMatch(JSON.stringify(turns.at(-1).executionFeedback), /Private edit/)
})

test('another PA message waits for this thread’s approval without spending turns or blocking other threads', async (t) => {
  const turns = []
  const { live, desk, add } = fixture(t, {
    proposerTurn: async (c, key, system, state) => {
      turns.push(state)
      return {
        name: 'create_task',
        args: {
          project: state.description === 'Independent request' ? 'other' : '@memory',
          title: state.description,
          reason: 'Requested'
        }
      }
    }
  })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1' })
  desk.dispatch('create', { title: 'Other' })
  const other = desk.app.thread({ title: 'Other' })
  await live.chat('First request')
  const [first] = desk.app.pending()
  const second = await live.chat('Second request')
  assert.equal(desk.app.pending().length, 1)
  assert.equal(turns[1].turnsRemaining, 32)
  assert.ok(turns[1].approvalPending)
  assert.equal(live.b.trace(second).event.state, 'waiting_approval')
  await live.evaluate()
  assert.equal(turns.length, 2)
  await live.chat('Independent request', other)
  assert.equal(desk.app.pending().length, 2)
  await live.decision(first.token, true)
  await live.evaluate()
  assert.deepEqual(
    desk.app.pending().map((op) => op.call.title),
    ['Second request', 'Independent request']
  )
  assert.equal(turns.at(-1).turnsRemaining, 31)
  assert.equal(desk.app.files.tasks().length, 1)
})

test('PA approvals resume beyond three actions until the original turn budget is spent', async (t) => {
  const remaining = []
  const { live, desk, add } = fixture(t, {
    proposerTurn: async (c, key, system, state) => {
      remaining.push(state.turnsRemaining)
      return {
        name: 'create_task',
        args: { project: '@memory', title: 'Step ' + remaining.length, reason: 'Requested' }
      }
    }
  })
  add({ type: 'model', model: 'chat', url: 'https://example.test/v1' })
  desk.dispatch('settings', { key: 'toolBudget', value: 5, base: desk.snapshot().config })
  await live.chat('Create five tasks')
  for (let i = 0; i < 5; i++) {
    const pending = desk.app.pending()
    assert.equal(pending.length, 1)
    assert.equal(await live.decision(pending[0].token, true), 'executed')
  }
  assert.deepEqual(remaining, [5, 4, 3, 2, 1])
  assert.equal(desk.app.pending().length, 0)
  assert.equal(desk.app.files.tasks().length, 5)
})
