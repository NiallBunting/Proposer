import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toolCatalog } from '../src/tool-catalog.js'
import { decide, proposalError } from '../src/policy.js'
import { actionTools } from '../src/prompts.js'
import { verifyViews, widgetTree } from '../src/widgets.js'

const tile = {
  project: '@memory',
  tool: 'notify.draw',
  title: 'Briefing',
  message: 'Tasks',
  columns: 2,
  rows: 1,
  expiresAt: '2099-01-01T00:00:00Z'
}
const policy = (extra, options = {}) => decide(options, 'proposer', { ...tile, ...extra }, 'task.due')

test('widgets require a grid, a real future UTC deadline and closed HTML and script fields', () => {
  assert.equal(policy({}), 'ask')
  for (const invalid of [
    { columns: undefined },
    { rows: 0 },
    { columns: 3 },
    { rows: 1.5 },
    { rows: 4 },
    { expiresAt: undefined },
    { expiresAt: '2000-01-01T00:00:00Z' },
    { expiresAt: '2099-02-30T00:00:00Z' },
    { expiresAt: '2099-01-01T12:00:00' },
    { script: 'return (' },
    { tabs: ['one', 'two'] },
    { html: '<img src="https://invalid.test">text' },
    { html: '<i onclick="run()">text</i>' },
    { html: '<div style="background:url(x)">data</div>' },
    { html: '<script>evil()</script>' },
    { html: '<div>'.repeat(14) + 'text' },
    { html: '<br>' },
    { script: 'return html', tabs: ['a', 'a'] }
  ])
    assert.equal(policy(invalid), 'off', JSON.stringify(invalid))
  assert.deepEqual(widgetTree('&lt;script&gt;'), ['<script>'])
})

test('script permission can only restrict a draw operation', () => {
  const script = 'return "OK"'
  const modes = ['off', 'ask', 'allow']
  for (const draw of modes)
    for (const widgetScript of modes) {
      const options = { 'notify.draw': draw, widgetScript }
      assert.equal(
        policy({ script }, options),
        modes[Math.min(modes.indexOf(draw), modes.indexOf(widgetScript))]
      )
      assert.equal(policy({}, options), draw)
    }
  assert.equal(policy({ script }, { 'notify.draw': 'allow' }), 'ask')
  const offered = actionTools({
    projects: ['@memory'],
    options: { widgetScript: 'off' },
    connections: [],
    context: { worker: 'task.due' }
  }).find((t) => t.function.name === 'notify_draw').function.parameters
  assert.ok(!offered.properties.script && !offered.properties.tabs)
  for (const name of ['columns', 'rows', 'expiresAt']) assert.ok(offered.required.includes(name))
})

test('the isolated guest sees no host bindings, validates every view, and stops stalled code', () => {
  const views = verifyViews({
    html: '<b style="color:#abcdef">Tasks</b>',
    tabs: ['Today', 'Tomorrow'],
    script:
      'if ([typeof process,typeof require,typeof document,typeof fetch,typeof window,typeof WebSocket].some(x=>x!=="undefined")) throw Error(); return html + tab'
  })
  assert.equal(views[0].nodes[0].style.color, '#abcdef')
  assert.equal(views[1].nodes[1], 'Tomorrow')
  for (const script of [
    'while(true){}',
    'throw Error("private")',
    'return index ? "<iframe>bad</iframe>" : "good"',
    'return "x".repeat(9000)',
    'return Promise.resolve("OK")',
    'return "x".repeat(8000000)'
  ]) {
    assert.throws(() => verifyViews({ script, tabs: ['A', 'B'] }), /^Error: Invalid widget$/)
  }
})

test('listing a disabled tool never authorizes it or gives a reader output access', () => {
  const options = { 'notify.user': 'off', 'notify.draw': 'off' }
  const params = { projects: ['@memory'], options, connections: [] }
  const offered = actionTools(params).map((t) => t.function.name)
  const catalog = toolCatalog(params)
  for (const call of [tile, { project: '@memory', tool: 'notify.user', title: 'News', message: 'Ready' }]) {
    const name = call.tool.replace('.', '_')
    assert.equal(catalog.find((t) => t.fn.name === name).status, 'off')
    assert.ok(!offered.includes(name))
    for (const actor of ['proposer', 'pa', 'reader']) {
      assert.equal(decide(options, actor, call), 'off')
      assert.equal(decide({ [call.tool]: 'allow' }, actor, call), actor === 'reader' ? 'off' : 'allow')
    }
  }
})

test('widget corrections name the failing rule without echoing script or markup', () => {
  for (const [fields, rule] of [
    [{ rows: 4 }, /columns.*rows/],
    [{ expiresAt: 'yesterday' }, /future UTC/],
    [{ html: '<img src="PRIVATE">' }, /visible text/],
    [{ script: 'PRIVATE (' }, /JavaScript/],
    [{ tabs: ['PRIVATE'] }, /Tabs require/],
    [{ bars: [{ label: 'PRIVATE', value: -1 }] }, /nonnegative/]
  ]) {
    const message = proposalError({ ...tile, ...fields }, {})
    assert.match(message, rule)
    assert.doesNotMatch(message, /PRIVATE/)
  }
})

test('task and memory descriptions follow the current actor and output setting', () => {
  for (const [name, tool] of [
    ['add_task', 'projects.add_task'],
    ['add_memory', 'memory.add']
  ]) {
    const options = {}
    const params = { projects: ['@memory'], options, connections: [] }
    const description = (actor) =>
      actionTools({ ...params, actor }).find((t) => t.function.name === name)?.function.description
    const reference = () => toolCatalog(params).find((t) => t.fn.name === name).fn.description
    assert.match(description('pa'), /Requires owner approval/)
    options[tool] = 'allow'
    for (const actor of ['pa', 'proposer']) {
      const mode = decide(options, actor, {
        tool,
        project: '@memory',
        title: 'Sample',
        ...(name === 'add_task' && { draft: true })
      })
      assert.notEqual(mode, 'off')
      assert.match(
        description(actor),
        mode === 'allow' ? /No owner approval required/ : /Requires owner approval/
      )
    }
    if (name === 'add_task') assert.match(reference(), /Requires owner approval/)
    else assert.match(reference(), /PA chat.*without approval.*Proposer requires owner approval/)
    options[tool] = 'off'
    assert.equal(description('pa'), undefined)
    assert.match(reference(), /Disabled/)
  }
})

test('only Proposer can ask the owner and Inbox policy still applies', () => {
  const call = { tool: 'notify.user', project: '@memory', title: 'Trip', message: 'When?', ownerQuestion: true }
  for (const mode of ['off', 'ask', 'allow']) {
    const options = { 'notify.user': mode }
    for (const actor of ['pa', 'proposer']) {
      const tools = actionTools({ actor, options, projects: ['@memory'], connections: [] })
      assert.equal(tools.some((t) => t.function.name === 'ask_user'), actor === 'proposer' && mode !== 'off')
      assert.equal(decide(options, actor, call), actor === 'proposer' ? mode : 'off')
    }
    assert.equal(decide(options, 'reader', call), 'off')
  }
})
