import { test } from 'node:test'
import assert from 'node:assert/strict'
import { browserAdapter, pageURL, publicAddress, searchPage, searchOrigin } from '../src/browser.js'
import { validateOutput } from '../src/connectors.js'

const c = {
  type: 'browser',
  url: 'https://news.example.org/',
  allowHosts: 'example.org',
  denyHosts: 'private.example.org',
  provider: 'brave'
}

test('page reads enforce public destinations and domain rules at every hop', async () => {
  for (const url of [
    'file:///tmp/secret',
    'http://example.org',
    'https://127.1',
    'https://[::1]',
    'https://user@example.org',
    'https://example.org:444',
    'https://example.org.evil.com',
    'https://fakeexample.org',
    'https://a.private.example.org'
  ]) {
    assert.throws(() => pageURL(c, url))
  }
  assert.throws(() => pageURL({}, 'https://127.0.0.1'))
  for (const ip of [
    '::1',
    '127.0.0.1',
    '169.254.169.254',
    '10.0.0.1',
    '172.16.1.1',
    '192.168.0.1',
    '100.64.0.1',
    '224.1.1.1'
  ])
    assert.equal(publicAddress(ip), false)
  assert.equal(publicAddress('8.8.8.8'), true)
  let calls = 0
  const adapter = browserAdapter(async () => {
    calls++
    return { redirect: 'https://private.example.org' }
  })
  await assert.rejects(adapter.poll(c, ''), /outside allowed/)
  assert.equal(calls, 1)
  assert.throws(() => validateOutput(c, { tool: 'browser.read', url: c.url, headers: {} }))
  assert.throws(() => validateOutput(c, { tool: 'browser.duckduckgo', query: ' ' }))
})

test('page watches compare text, ignore scripts and baseline silently', async () => {
  let body = '<p>1 &amp; 2</p>'
  const adapter = browserAdapter(async () => ({ body, type: 'text/html' }))
  const { cursor, records } = await adapter.poll(c, '')
  assert.deepEqual(records, [])
  body += '<script>secret</script>'
  assert.deepEqual((await adapter.poll(c, '', cursor)).records, [])
  body += '<p>new</p>'
  const next = await adapter.poll(c, '', cursor)
  assert.deepEqual(next.records, [{ body: '1 & 2 new', change: 'changed' }])
  assert.deepEqual((await adapter.poll(c, '', next.cursor)).records, [])
})

test('provider keys never accompany page requests or cross search providers', async () => {
  const sent = []
  const adapter = browserAdapter(async (url, options) => {
    sent.push({ url, options })
    return { body: '{"web":{"results":[]},"results":[]}', type: 'application/json' }
  })
  for (const tool of ['browser.duckduckgo', 'browser.read', 'browser.keenable', 'browser.brave'])
    await adapter.call(c, 'CANARY', { tool, url: c.url, query: 'a & b' })
  assert.doesNotMatch(JSON.stringify(sent.slice(0, 3)), /CANARY/)
  assert.equal(sent[0].url.searchParams.get('q'), 'a & b')
  assert.equal(sent[2].url.pathname, '/v1/search/public')
  assert.equal(sent[2].options.headers['x-keenable-title'], 'Proposer')
  for (const index of [0, 1, 3]) assert.equal(sent[index].options.headers?.['x-keenable-title'], undefined)
  assert.equal(sent[3].options.headers['x-subscription-token'], 'CANARY')
  await adapter.call({ ...c, provider: 'keenable' }, 'OTHER', { tool: 'browser.keenable', query: 'test' })
  assert.equal(sent[4].options.headers['x-api-key'], 'OTHER')
  assert.equal(sent[4].options.headers['x-keenable-title'], undefined)
  assert.equal(sent[4].url.pathname, '/v1/search')
})

import { registerPlugins, plugins, hasTrigger } from '../src/plugins.js'
import { settings } from '../src/settings.js'
test('plugin registrations cannot shadow built-ins or escape their namespace', () => {
  const p = plugins.browser
  assert.throws(() => registerPlugins([['mail', p]]))
  assert.throws(() =>
    registerPlugins([
      ['browser', p],
      ['browser', p]
    ])
  )
  assert.throws(() => registerPlugins([['browser', { ...p, tools: plugins.calendar.tools }]]))
  assert.throws(() => registerPlugins([['browser', { ...p, fields: { credential: {} } }]]))
  assert.equal(hasTrigger({ type: 'browser', url: '' }), false)
  assert.equal(hasTrigger(c), true)
  assert.equal(settings({}, []).browserWatchTimeout, 20)
  assert.throws(() => settings({ browserWatchTimeout: 1000 }, []))
})

import { timeline } from '../src/timeline.js'

test('temporary browser restricts forms and redirects and strips private headers', async () => {
  for (const url of [
    'https://duckduckgo.com.example.org/',
    'https://user@duckduckgo.com/',
    'blob:https://duckduckgo.com/test',
    'http://duckduckgo.com/',
    'https://duckduckgo.com:9000/',
    'file:///tmp/example'
  ])
    assert.equal(searchOrigin(url), false)
  const request = new Request('https://html.duckduckgo.com/html/', {
    headers: { authorization: 'CANARY', cookie: 'CANARY' }
  })
  const page = await searchPage(request, async (_, options) => {
    assert.equal(options.headers, undefined)
    assert.equal(options.redirect, 'manual')
    return new Response('test', { status: 202, headers: { 'set-cookie': 'CANARY' } })
  })
  assert.equal(page.status, 202)
  assert.equal(page.headers.has('set-cookie'), false)
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/)
  await assert.rejects(searchPage(request, async () => Response.redirect('https://example.org/')))
  await assert.rejects(searchPage(new Request(request.url, { method: 'POST', body: 'text' }), assert.fail))
})

test('legacy HTTP search failures show a single reason without changing the journal or delivery labels', () => {
  const steps = [
    { selected: { tool: 'browser.duckduckgo' }, gate: 'proposal' },
    { error: 'HTTP 202' },
    { state: 'uncertain' }
  ]
  const labels = () => timeline({ steps }).map((row) => row.label)
  assert.deepEqual(
    labels().filter((label) => /HTTP|uncertain/.test(label)),
    ['Search failed — HTTP 202']
  )
  assert.equal(steps.at(-1).state, 'uncertain')
  steps[0].selected.tool = 'email.send'
  assert.equal(labels().at(-1), 'uncertain')
})
