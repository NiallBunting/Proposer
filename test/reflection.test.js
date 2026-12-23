import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentSetup, fixture, finish } from '../test-support/live.js'
import { reflectDue } from '../src/reflection.js'

function setup(t) {
  const reviews = []
  const f = fixture(t, {
    proposerTurn: async (c, k, system, state, tools) => {
      if (state.turnBudget !== 1)
        return { name: 'reply', args: { message: 'Try writing an outline.', reason: 'First step' } }
      reviews.push({ system, ...JSON.parse(state.input) })
      assert.deepEqual(
        tools.map((t) => t.function.name),
        ['edit']
      )
      return {
        name: 'edit',
        args: {
          project: '@memory',
          path: 'SOUL.md',
          reason: 'Suggest a shorter reply.',
          before: 'How the assistant speaks and behaves.',
          after: 'Start with a short answer.'
        }
      }
    }
  })
  f.add({ type: 'model', url: 'https://brain.test/v1', model: 'brain' })
  return { ...f, reviews }
}

test('PA waits for an idle hour, coalesces messages and stages a versioned edit', async (t) => {
  const { live, desk, reviews } = setup(t)
  const soul = desk.app.files.read('SOUL.md', '@memory')
  await live.chat('Help plan my report')
  const id = await live.chat('What comes first?')
  assert.ok(live.b.one('SELECT due-unixepoch() AS delay FROM reflections WHERE event=?', id).delay >= 3598)
  assert.equal(await reflectDue(live), false)
  live.b.run('UPDATE reflections SET due=0')
  assert.equal(live.b.one('SELECT count(*) AS n FROM reflections').n, 1)
  await live.background()
  await live.background()
  assert.equal(reviews.length, 1)
  const [r] = reviews
  assert.equal(r.system, desk.app.files.prompts.reflect)
  assert.equal(r['SOUL.md'], soul)
  assert.deepEqual(
    r.turns.map((t) => t.request),
    ['Help plan my report', 'What comes first?']
  )
  assert.deepEqual(r.turns[1].promptFiles, ['prompts/pa_agent.md', 'prompts/shared_rules.md'])
  assert.equal(desk.snapshot().reflections[0].reflection, 'Suggest a shorter reply.')
  assert.equal(desk.snapshot().reflections[0].edit.after, 'Start with a short answer.')
  const elapsed = desk.snapshot().events.find((e) => e.id === id).work.ms
  live.b.run("UPDATE trace SET at=datetime(at,'+1 hour') WHERE json_extract(detail,'$.actor')='reflection'")
  assert.equal(desk.snapshot().events.find((e) => e.id === id).work.ms, elapsed)
  assert.equal(desk.app.files.read('SOUL.md', '@memory'), soul)
  const [op] = desk.snapshot().pending
  assert.equal(op.call.tool, 'workspace.edit')
  assert.equal(op.input, id)
  assert.equal(await live.decision(op.token, true), 'executed')
  assert.equal(desk.app.files.read('SOUL.md', '@memory'), 'Start with a short answer.\n')
  assert.equal(live.b.one('SELECT before FROM versions WHERE event=?', op.event).before, soul)
  assert.equal(reviews.length, 1)
})

test('Dreamer reports the job template and the worker instructions', async (t) => {
  const { live, desk, reviews } = setup(t)
  desk.dispatch('dream', { name: 'anticipation' })
  await live.background()
  assert.equal(reviews[0].role, 'Dreamer')
  assert.deepEqual(reviews[0].turns[0].promptFiles, [
    'prompts/dreamer/dreamer_agent.md',
    'prompts/dreamer/rules.md',
    'prompts/worker_rules.md',
    'prompts/dreamer/anticipation.md'
  ])
})

test('Proposer reflection excludes quarantined input and reader prompts', async (t) => {
  let review
  const { live } = agentSetup(t, {
    proposerTurn: async (c, k, system, state, tools) => {
      if (state.turnBudget !== 1) return finish()
      review = state.input
      return { text: 'No change.' }
    }
  })
  await live.background()
  assert.doesNotMatch(review, /SECRET|4417|private@example|reader_agent/)
  assert.deepEqual(JSON.parse(review).turns[0].promptFiles, [
    'prompts/proposer_agent.md',
    'prompts/shared_rules.md'
  ])
})

test('disabled reflections and changed model bindings suppress pending reviews', async (t) => {
  const { live, desk, reviews } = setup(t)
  await live.chat('Plan a report')
  live.b.run("UPDATE reflections SET due=0,model='changed'")
  await reflectDue(live)
  await live.chat('Plan another report')
  desk.dispatch('settings', { key: 'reflections', value: false, base: desk.snapshot().config })
  live.b.run('UPDATE reflections SET due=0')
  await reflectDue(live)
  assert.deepEqual(reviews, [])
})

test('each PA chat has its own quiet hour and a new message restarts only its timer', async (t) => {
  const { live, desk, reviews } = setup(t)
  const other = desk.app.thread({ title: 'Another chat' })
  await live.chat('Help me start')
  await live.chat('Separate project', other)
  live.b.run('UPDATE reflections SET due=0')
  await live.chat('One more detail')
  await reflectDue(live)
  assert.equal(reviews.length, 1)
  assert.deepEqual(
    reviews[0].turns.map((t) => t.request),
    ['Separate project']
  )
  assert.equal(await reflectDue(live), false)
  assert.equal(live.b.one('SELECT thread FROM reflections').thread, 'main')
  live.b.run('UPDATE reflections SET due=0')
  await reflectDue(live)
  assert.deepEqual(
    reviews[1].turns.map((t) => t.request),
    ['Help me start', 'One more detail']
  )
})

test('reflections reject unseen prompts, traversal, writes and invalid template edits', async (t) => {
  const { live, desk } = setup(t)
  const worker = live.api.proposerTurn
  const template = desk.app.files.read('pa_agent.md', '@prompts')
  for (const [name, path, before] of [
    ['edit', 'reader_agent.md', 'test'],
    ['edit', '../policy.json', 'test'],
    ['write', 'pa_agent.md', 'test'],
    ['edit', 'pa_agent.md', '{{shared_rules}}']
  ]) {
    live.api.proposerTurn = worker
    await live.chat('Plan my report')
    live.b.run('UPDATE reflections SET due=0')
    live.api.proposerTurn = async () => ({
      name,
      args: { project: '@prompts', path, before, after: 'replace', reason: 'test' }
    })
    await reflectDue(live)
    assert.equal(desk.app.pending().length, 0)
    assert.equal(desk.app.files.read('pa_agent.md', '@prompts'), template)
  }
})

test('template edits follow Edit permissions, are versioned and recheck Off at approval', async (t) => {
  const { live, desk } = setup(t)
  const worker = live.api.proposerTurn
  const change = (value) =>
    desk.dispatch('settings', { key: 'workspace.edit', value, base: desk.snapshot().config })
  const template = desk.app.files.read('pa_agent.md', '@prompts')
  const before = template.split('\n')[0]
  const after = before + ' Updated'
  async function run(mode) {
    change(mode)
    live.api.proposerTurn = worker
    await live.chat('Plan my report')
    live.b.run('UPDATE reflections SET due=0')
    let offered
    live.api.proposerTurn = async (c, k, system, state, tools) => {
      offered = tools.map((t) => t.function.name)
      return {
        name: 'edit',
        args: { project: '@prompts', path: 'pa_agent.md', before, after, reason: 'Clarify' }
      }
    }
    await reflectDue(live)
    assert.deepEqual(offered, mode === 'off' ? [] : ['edit'])
  }
  await run('askOutside')
  const [op] = desk.snapshot().pending
  change('off')
  assert.equal(await live.decision(op.token, true), 'blocked')
  await run('off')
  assert.equal(desk.app.files.read('pa_agent.md', '@prompts'), template)
  await run('allow')
  assert.equal(desk.app.files.read('pa_agent.md', '@prompts'), template.replace(before, after))
  assert.equal(live.b.one("SELECT before FROM versions WHERE actor='reflection'").before, template)
})

test('only optional review turns accept a silent finish without a tool call', async (t) => {
  const { createServer } = await import('node:http')
  const { proposerTurn } = await import('../src/connectors.js')
  const requests = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push(JSON.parse(body))
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        choices: [{ message: { content: null, reasoning_content: 'private detail' }, finish_reason: 'stop' }]
      })
    )
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const run = (optional) =>
    proposerTurn(
      { model: 'test', url: 'http://127.0.0.1:' + server.address().port + '/v1' },
      '',
      'Review',
      { markdown: {}, input: 'Review', history: [], calls: [], turnBudget: 1 },
      [{ type: 'function', function: { name: 'edit' } }],
      undefined,
      {},
      optional
    )
  assert.deepEqual(await run(true), { text: '' })
  await assert.rejects(run(false))
  assert.deepEqual(
    requests.map((r) => r.tool_choice),
    ['auto', 'required']
  )
})
