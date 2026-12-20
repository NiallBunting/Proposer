import { Agent, fetch } from 'undici'
import { lookup } from 'node:dns'
import { BlockList, isIPv4, isIP } from 'node:net'
import { createHash } from 'node:crypto'
import { Parser } from 'htmlparser2'

// Use only checked A records at connection time. IP literals skip lookup entirely.
const excluded = new BlockList()
for (const cidr of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3'
]) {
  const [address, bits] = cidr.split('/')
  excluded.addSubnet(address, Number(bits))
}
export const publicAddress = (address) => isIPv4(address) && !excluded.check(address)
const dispatcher = new Agent({
  connect: {
    lookup(host, options, done) {
      lookup(host, { all: true, family: 4 }, (error, answers) => {
        if (error || !answers.length || answers.some((a) => !publicAddress(a.address)))
          return done(Error('Public addresses only'))
        if (options.all) done(null, answers)
        else done(null, answers[0].address, 4)
      })
    }
  }
})
function domain(host) {
  return (
    host.length <= 253 &&
    host.includes('.') &&
    !isIP(host) &&
    !/(^|\.)(localhost|local|internal|home|lan)$/.test(host) &&
    host.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
  )
}
function domains(value = '') {
  if (!value.trim()) return []
  const names = value
    .toLowerCase()
    .split(',')
    .map((s) => s.trim())
  if (!names.every(domain)) throw Error('Use comma-separated domain names without paths or wildcards.')
  return names
}
export function pageURL(c, value) {
  const url = URL.parse(value)
  if (
    !url ||
    value.length > 2000 ||
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    !domain(url.hostname)
  )
    throw Error('Use a public HTTPS domain without a custom port or credentials.')
  const matches = (d) => url.hostname === d || url.hostname.endsWith('.' + d)
  const allowed = domains(c.allowHosts)
  if (domains(c.denyHosts).some(matches) || (allowed.length && !allowed.some(matches)))
    throw Error('Page outside allowed domains.')
  return url
}

async function request(url, options) {
  const response = await fetch(url, { dispatcher, redirect: 'manual', ...options })
  const redirect = response.headers.get('location')
  if (response.status !== 200) {
    await response.body?.cancel()
    if (redirect && [301, 302, 303, 307, 308].includes(response.status)) return { redirect }
    throw Error('HTTP ' + response.status)
  }
  return {
    body: (await limitedBody(response)).toString(),
    type: response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  }
}

async function limitedBody(response) {
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 2 * 1024 * 1024) throw Error('Page too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function extract(body, search = false) {
  const parts = []
  let skip = 0
  const hidden = new Set(['head', 'script', 'style', 'template', 'noscript', 'svg', 'iframe'])
  const parser = new Parser({
    onopentag(name, attrs) {
      if (hidden.has(name)) skip++
      if (!skip && search && name === 'a' && attrs.class?.split(/\s+/).includes('result__a')) {
        const link = URL.parse(attrs.href, 'https://html.duckduckgo.com')
        if (link) parts.push(link.searchParams.get('uddg') || link.href)
      }
    },
    onclosetag(name) {
      if (hidden.has(name)) skip--
    },
    ontext(text) {
      if (!skip) parts.push(text)
    }
  })
  parser.end(body)
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

async function page(c, value, send, signal) {
  let url = pageURL(c, value)
  for (let hop = 0; hop < 6; hop++) {
    const { redirect, body, type } = await send(url, { signal })
    if (redirect) {
      url = pageURL(c, new URL(redirect, url).href)
      continue
    }
    if (['text/html', 'application/xhtml+xml'].includes(type)) return extract(body)
    if (['text/plain', 'application/json'].includes(type)) return body.trim()
    throw Error('Unsupported page type')
  }
  throw Error('Too many redirects')
}

export const browserAdapter = (send = request) => ({
  validate(c) {
    domains(c.allowHosts)
    domains(c.denyHosts)
    if (c.url) pageURL(c, c.url)
    if (!['brave', 'keenable'].includes(c.provider)) throw Error('Choose a search provider.')
  },
  validateCall(c, call) {
    if (call.tool === 'browser.read') pageURL(c, call.url)
  },
  async poll(c, secret, cursor, { browserWatchTimeout = 20 } = {}) {
    if (!c.url) throw Error('Set a watch URL first')
    const body = await page(c, c.url, send, AbortSignal.timeout(browserWatchTimeout * 1000))
    const hash = createHash('sha256').update(body).digest('hex')
    return {
      cursor: { hash },
      records: cursor && cursor.hash !== hash ? [{ body: body.slice(0, 65536), change: 'changed' }] : []
    }
  },
  async call(c, secret, { tool, url, query }) {
    const signal = AbortSignal.timeout(20000)
    if (tool === 'browser.read') return (await page(c, url, send, signal)).slice(0, 65536)
    // Never follow redirects with a search credential or forward it to a page.
    const headers = { accept: 'application/json' }
    let target,
      options = { signal, headers }
    if (tool === 'browser.brave') {
      if (c.provider !== 'brave' || !secret) throw Error('Brave key required')
      headers['x-subscription-token'] = secret
      target =
        'https://api.search.brave.com/res/v1/web/search?' + new URLSearchParams({ q: query, count: '5' })
    } else if (tool === 'browser.keenable') {
      if (c.provider === 'keenable' && secret) headers['x-api-key'] = secret
      else headers['x-keenable-title'] = 'Proposer'
      headers['content-type'] = 'application/json'
      target = 'https://api.keenable.ai/v1/search' + (headers['x-api-key'] ? '' : '/public')
      options.method = 'POST'
      options.body = JSON.stringify({ query, max_results: 5, snippet_max_length: 500 })
    } else if (tool === 'browser.duckduckgo') {
      target = 'https://html.duckduckgo.com/html/?' + new URLSearchParams({ q: query })
      options = { signal }
    } else throw Error('Unknown search provider')
    const { body, redirect } = await send(new URL(target), options)
    if (redirect) throw Error('Unexpected search redirect')
    if (tool === 'browser.duckduckgo') return extract(body, true).slice(0, 65536)
    const data = JSON.parse(body)
    const rows = tool === 'browser.brave' ? data.web?.results : data.results
    if (!Array.isArray(rows)) throw Error('Invalid search response')
    return (
      rows
        .slice(0, 5)
        .map((row) => [row.title, row.url, row.snippet ?? row.description].join('\n'))
        .join('\n\n')
        .slice(0, 65536) || 'No results'
    )
  }
})

// Chromium renders the search form, but requests still use the public-address
// dispatcher. Never pass through browser credentials, scripts or arbitrary headers.
export function searchOrigin(value) {
  const url = URL.parse(value)
  return (
    !!url &&
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    ['https://html.duckduckgo.com', 'https://duckduckgo.com'].includes(url.origin)
  )
}

export async function searchPage(req, send = fetch) {
  const url = new URL(req.url)
  if (!searchOrigin(url.href) || !['GET', 'POST'].includes(req.method))
    throw Error('Unsupported search request')
  const options = { dispatcher, redirect: 'manual', signal: AbortSignal.timeout(20000), method: req.method }
  if (req.method === 'POST') {
    if (!req.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) throw Error()
    const body = await req.text()
    if (body.length > 16384) throw Error()
    options.body = body
    options.headers = { 'content-type': 'application/x-www-form-urlencoded' }
  }
  const response = await send(url, options)
  const headers = {
    'content-security-policy':
      "default-src 'none'; style-src 'unsafe-inline' https://duckduckgo.com https://html.duckduckgo.com; img-src https://duckduckgo.com https://html.duckduckgo.com; form-action https://duckduckgo.com https://html.duckduckgo.com; base-uri 'none'",
    'content-type': response.headers.get('content-type') || 'text/plain',
    'x-content-type-options': 'nosniff'
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel()
    const next = new URL(response.headers.get('location'), url)
    if (!searchOrigin(next.href)) throw Error()
    return Response.redirect(next, 303)
  }
  return new Response(await limitedBody(response), { headers, status: response.status })
}
