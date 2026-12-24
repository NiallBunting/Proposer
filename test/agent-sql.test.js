import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture, finish } from '../test-support/live.js'
import { inputSearch } from '../src/input-search.js'
import { querySnapshot, validQuery } from '../src/agent-sql.js'

const call = (query) => ({ name: 'query_sql', args: { query, reason: 'Check history' } })
const reply = { name: 'reply', args: { message: 'Checked', reason: 'Done' } }
const tables = {
  inputs: [],
  projects: [],
  tasks: Array.from({ length: 110 }, (_, i) => ['p', String(i), 'open', null])
}

test('SQL rejects writes, internal data, dangerous functions and costly queries', async () => {
  for (const query of ['SELECT 1; SELECT 2', 'SELECT 1\0', 'ATTACH DATABASE x AS y', 'PRAGMA table_list'])
    assert.equal(validQuery(call(query).args), false)
  assert.equal(validQuery({ ...call('SELECT 1').args, project: 'other' }), false)
  for (const query of [
    'SELECT * FROM quarantine',
    'SELECT * FROM sqlite_schema',
    'SELECT * FROM pragma_database_list',
    "SELECT load_extension('x')",
    "SELECT readfile('x')",
    "ATTACH DATABASE ':memory:' AS db",
    'PRAGMA query_only=OFF',
    'CREATE TEMP TABLE foo(x)',
    'WITH a AS (SELECT 1) DELETE FROM tasks RETURNING *',
    'SELECT count(*) FROM tasks a,tasks b,tasks c,tasks d'
  ])
    assert.equal(await querySnapshot(query, tables), null, query)
  const result = await querySnapshot('SELECT title FROM tasks', tables)
  assert.equal(result.truncated, true)
  assert.equal(result.rows.length, 100)
})

test('SQL scopes projects, sender metadata and task links without granting reader access', async (t) => {
  const { desk, live, add, mail } = fixture(t)
  const app = desk.app
  for (const name of ['one', 'two']) app.files.create(name)
  const secret = randomUUID()
  const connection = add({ ...mail, project: 'two' }, 'synthetic')
  const other = app.ingest(
    live.find(connection),
    { from: 'test@example.test', body: secret, key: '1' },
    false
  )
  const prior = app.receive({ id: 'a', from: 'private@example.test', body: secret })
  app.save(
    'one',
    'TASKS.md',
    '',
    '- [ ] Review <!-- unverified input ' + prior + ' -->\n- [x] Done <!-- unverified input ' + other + ' -->'
  )
  app.save('two', 'TASKS.md', '', '- [ ] ' + secret)
  const search = inputSearch(app, prior + 1, {}, 'one')
  const result = await search.sql(
    'WITH p AS (SELECT * FROM projects) SELECT p.name,t.title,t.status,i.id,i.sender FROM p JOIN tasks t ON t.project=p.name LEFT JOIN inputs i ON t.input_id=i.id ORDER BY t.title'
  )
  assert.deepEqual(result.rows[0], ['one', 'Done', 'done', null, null])
  assert.deepEqual(result.rows[1].slice(0, 4), ['one', 'Review', 'open', prior])
  assert.match(result.rows[1][4], /^[a-f0-9]{32}@[a-f0-9]{32}$/)
  assert.deepEqual((await search.sql('SELECT id FROM inputs')).rows, [[prior]])
  assert.throws(() => search.read(prior), /Unknown input/)
  const set = (key, value) => desk.dispatch('settings', { key, value, base: desk.snapshot().config })
  set('workspaceRead', 'ask')
  assert.throws(() => search.check(), /SQL context/)
  set('sender', false)
  const restricted = inputSearch(app, prior + 1, {}, 'one')
  const hidden = await restricted.sql('SELECT sender,(SELECT count(*) FROM tasks) FROM inputs')
  assert.deepEqual(hidden.rows, [[null, 0]])
  assert.equal(hidden.tasksAvailable, false)
})

test('Proposer, PA and Dreamer can query and inspect history without persisting results', async (t) => {
  const turns = []
  const secret = randomUUID()
  const { desk, live, add } = fixture(t, {
    complete: async () => 'invoice',
    proposerTurn: async (c, k, system, state, tools) => {
      turns.push(structuredClone({ state, tools }))
      if (!state.workspaceResults.length && !state.readerValidationError)
        return call('SELECT * FROM inputs ORDER BY id DESC')
      return state.worker ? reply : finish()
    }
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  const old = desk.app.receive({ id: 'old', from: 'private@example.test', body: secret })
  desk.app.drain()
  live.b.run("UPDATE events SET state='done' WHERE id=?", old)
  const id = desk.app.receive({ id: 'new', from: 'private@example.test', body: secret })
  desk.app.drain()
  await live.evaluate()
  await live.chat('Review recent inputs')
  desk.dispatch('dream', { name: 'anticipation' })
  await live.evaluate()
  assert.deepEqual(
    turns.map((t) => t.state.workspaceResults.length),
    [0, 1, 0, 1, 0, 1]
  )
  assert.ok(turns.every((t) => t.tools.some((tool) => tool.function.name === 'query_sql')))
  assert.ok(!JSON.stringify(turns).includes(secret))
  for (const t of [turns[1], turns[3], turns[5]])
    assert.equal(t.state.workspaceResults[0].result.rows.at(-1)[0], old)
  const steps = live.b.trace(id).steps
  assert.ok(steps.some((s) => s.toolCall?.name === 'query_sql' && s.outcome.includes('1 row')))
  assert.ok(!JSON.stringify(steps).includes('received_at'))
})

test('SQL cannot be combined with an action or used to acquire an approval', async (t) => {
  const turns = []
  const { desk, live, add } = fixture(t, {
    proposerTurn: async (c, k, system, state) => {
      turns.push(structuredClone(state))
      if (turns.length === 1)
        return [
          call('SELECT 1'),
          { name: 'add_task', args: { project: '@memory', title: 'Unexpected', reason: 'Check' } }
        ]
      if (turns.length === 2) return call('WITH x AS (SELECT 1) DELETE FROM inputs RETURNING *')
      return reply
    }
  })
  add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  await live.chat('Check history')
  assert.equal(turns.length, 3)
  assert.match(turns[1].readerValidationError, /alone/)
  assert.match(turns[2].readerValidationError, /SQL unavailable or rejected/)
  assert.deepEqual(turns[2].workspaceResults, [])
  assert.deepEqual(desk.app.pending(), [])
  assert.deepEqual(desk.app.files.tasks(), [])
})
