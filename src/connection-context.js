import { digest } from './policy.js'
import { plugins } from './plugins.js'

export const signature = (c) => digest(JSON.stringify(c))

export const identity = (c) =>
  JSON.stringify([
    c.type,
    c.host,
    c.port,
    c.user,
    c.mailbox,
    c.smtp,
    c.smtpPort,
    c.from,
    c.path,
    c.url,
    ...(plugins[c.type]?.identity ?? []).map((key) => c[key])
  ])
export const location = (c) =>
  c.type === 'mail' ? c.from + ' via ' + c.smtp : c[plugins[c.type]?.destination] || c.path || c.url || c.name
export function modelError(error) {
  if (error.message === 'Workspace access changed') return 'Workspace permissions changed. Please ask again.'
  if (
    /^(Invalid |Expected one offered|Unknown input|Input match|Unavailable |Unexpected arguments|Malformed tool)/.test(
      error.message
    )
  )
    return 'The model requested an invalid or unavailable tool or argument. Check the tool history and try again.'
  if (error.name === 'TimeoutError') return 'Model timed out. Check that the server has loaded the model.'
  if (/^HTTP (401|403)$/.test(error.message)) return 'Check the model API key and permissions.'
  if (error.message === 'HTTP 404') return 'Check the model ID and API base URL (usually ending in /v1).'
  if (
    error instanceof SyntaxError ||
    /^(Invalid PA response|Invalid model (choice|response|reply)|Expected one complete model response)$/.test(
      error.message
    )
  )
    return 'Unexpected model response. Check the API format and model capabilities.'
  return cleanError(error.cause?.code ? error.cause : error)
}
export const cleanError = (error) =>
  /^HTTP \d+$|^Watch outside|^Select an existing|^Watch a smaller/.test(error.message)
    ? error.message
    : {
        EAUTH: 'Authentication failed',
        ENOTFOUND: 'Host not found',
        ECONNREFUSED: 'Connection refused',
        ENOENT: 'Path missing',
        EEXIST: 'Already exists',
        EACCES: 'Permission denied'
      }[error.code] || 'Check endpoint, credentials and connectivity'
