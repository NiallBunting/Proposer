// CalDAV collections are addressed with a trailing slash; iCal feed links are fetched as written.
export function endpoint(value, { collection = true } = {}) {
  const u = new URL(value)
  if (
    u.username ||
    u.password ||
    u.hash ||
    u.search ||
    !(
      u.protocol === 'https:' ||
      (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
    )
  )
    throw Error('Use HTTPS or a loopback server, with no credentials or query in the URL')
  return collection ? u.href.replace(/\/+$/, '') + '/' : u.href
}

export async function* boundedChunks(response) {
  if (!response.ok) throw Error('HTTP ' + response.status)
  let bytes = 0
  for await (const chunk of response.body || []) {
    bytes += chunk.length
    if (bytes > 8 * 1024 * 1024) throw Error('Response too large')
    yield chunk
  }
}

export async function responseText(response) {
  return Buffer.concat(await Array.fromAsync(boundedChunks(response))).toString('utf8')
}

export async function http(url, options, timeout = 25000) {
  return responseText(
    await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(timeout) })
  )
}
