import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture, finish } from '../test-support/live.js'
import { phoneApprovals } from '../src/phone-approvals.js'
import { phoneRequest } from '../src/phone.js'

for (const role of ['proposer', 'pa', 'dreamer']) {
  test(role + ' sends a private reader transform straight to one watched write', async (t) => {
    const before = 'SECRET cake\nPears'
    const after = '- [ ] Pears\n\n- [ ] SECRET cake'
    const turns = []
    const drafts = []
    let connection
    const { live, add, desk, folder, watch } = fixture(t, {
      complete: async (c, k, system, prompt) => {
        const request = JSON.parse(prompt)
        if (!request.transform) return 'fruit'
        drafts.push(request)
        return JSON.stringify({ after })
      },
      proposerTurn: async (c, k, system, state, tools) => {
        turns.push({ system, state, tools })
        if (state.takenActions || state.readerValidationError || (role !== 'proposer' && state.file))
          return finish()
        if (role !== 'proposer' && !state.inputSearch.length)
          return { name: 'search_inputs', args: { query: 'file:list.md', reason: 'Find groceries' } }
        const match = state.inputSearch[0]?.matches[0]
        return {
          name: 'pipe',
          args: {
            steps: [
              {
                name: 'watched_edit',
                args: {
                  connection: match?.editConnection ?? connection,
                  ...(match && { inputId: match.id }),
                  transform: 'Sort fruit first and add checkboxes'
                }
              }
            ],
            reason: 'Organise groceries'
          }
        }
      }
    })
    add({ type: 'model', url: 'https://example.test/v1', model: 'example' })
    connection = add(watch)
    await live.sync(connection)
    const file = join(folder, 'list.md')
    writeFileSync(file, before)
    await live.sync(connection)
    await live.evaluate()
    if (role === 'pa') await live.chat('Organise groceries')
    if (role === 'dreamer') {
      desk.dispatch('dream', { name: 'anticipation' })
      await live.evaluate()
    }
    assert.deepEqual(drafts, [{ transform: 'Sort fruit first and add checkboxes', content: before }])
    const pending = phoneApprovals(desk.app)
    assert.equal(pending.length, 1)
    const [{ op, ref }] = pending
    assert.deepEqual(op.call, { tool: 'files.edit', before, after })
    assert.equal(readFileSync(file, 'utf8'), before)
    await assert.rejects(phoneRequest(live, { op: 'preview', ref }, true, true), /Original input/)
    const { preview } = await phoneRequest(live, { op: 'preview', ref }, true, true, true)
    assert.match(preview.content, /SECRET/)
    assert.equal(preview.pipeLabel, 'Pipe · Untrusted input')
    assert.match(preview.pipeSteps[0], /watched_edit · For approval/)
    assert.match(preview.pipeSteps[0], /Sort fruit first/)
    assert.doesNotMatch(JSON.stringify(preview.pipeSteps), /SECRET|Pears/)
    if (role === 'dreamer') writeFileSync(file, 'newer')
    const status = await live.review(op.token, role !== 'pa')
    assert.equal(status, { pa: 'rejected', dreamer: 'failed', proposer: 'executed' }[role])
    assert.equal(readFileSync(file, 'utf8'), { pa: before, dreamer: 'newer', proposer: after }[role])
    assert.doesNotMatch(JSON.stringify([turns, live.b.all('SELECT detail FROM trace')]), /SECRET|Pears/)
  })
}

for (const scenario of ['malformed', 'unchanged', 'unmatched', 'off', 'mixed', 'batch']) {
  test('private watched transform fails closed for ' + scenario, async (t) => {
    const turns = []
    let connection
    let attempts = 0
    const { live, desk, watch, folder, add } = fixture(t, {
      complete: async (c, k, system, prompt) => {
        const { transform, content } = JSON.parse(prompt)
        if (!transform) return 'fruit'
        attempts++
        return scenario === 'unchanged'
          ? JSON.stringify({ after: content })
          : JSON.stringify({ after: 'DRAFT_CANARY', path: 'elsewhere.md' })
      },
      proposerTurn: async (c, k, system, state, tools) => {
        turns.push({ state, tools })
        if (turns.length > 1) return finish()
        const call = {
          name: 'pipe',
          args: {
            steps: [
              {
                name: 'watched_edit',
                args: {
                  connection,

                  transform: 'Sort fruit first',
                  ...(scenario === 'unmatched' && { inputId: 123456 }),
                  ...(scenario === 'mixed' && { before: 'a', after: 'b' })
                }
              }
            ],
            reason: 'Sort'
          }
        }
        return scenario === 'batch' ? [call, finish()] : call
      }
    })
    add({ type: 'model', url: 'https://example.test/v1', model: 'example' })
    connection = add({ ...watch, ...(scenario === 'off' && { 'files.edit': 'off' }) })
    await live.sync(connection)
    const file = join(folder, 'list.md')
    writeFileSync(file, 'SOURCE_CANARY')
    await live.sync(connection)
    await live.evaluate()
    assert.ok(turns.length)
    assert.equal(attempts, ['malformed', 'unchanged'].includes(scenario) ? 1 : 0)
    assert.equal(phoneApprovals(desk.app).length, 0)
    assert.equal(readFileSync(file, 'utf8'), 'SOURCE_CANARY')
    assert.doesNotMatch(JSON.stringify([turns, live.b.all('SELECT detail FROM trace')]), /CANARY/)
  })
}
