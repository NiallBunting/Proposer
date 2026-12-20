import { inspections } from './prompts.js'

// Only construct this with host-authored guidance. Provider and filesystem
// exception text may contain credentials, private paths or rejected content.
export class ToolFeedback extends Error {}

export function unavailableTool(name, state) {
  if (name === 'search_inputs' && state.searchesLeft === 0)
    return 'The input search limit is reached. Use existing matches or finish.'
  if (typeof name === 'string' && Object.hasOwn(inspections, name) && state.inspectionsLeft === 0)
    return 'The workspace inspection limit is reached. Use existing results or finish.'
  return 'That tool is unavailable. Choose a currently offered function or finish.'
}
export const invalidReason =
  'Supply reason as a nonempty single line of up to 500 characters without control characters.'

const planning = new Map([
  [
    'Edit text missing',
    'No exact match. Read the file again and copy before including whitespace to match exactly once.'
  ],
  [
    'Edit text ambiguous',
    'Multiple matches. Include more surrounding text in both before and after to select one occurrence.'
  ],
  ['Edit too large', 'The edited document would exceed 500000 bytes. Reduce the replacement.'],
  [
    'Select one unambiguous open task',
    'Read TASKS.md and copy the exact title of one open task. If titles repeat, ask the owner to disambiguate.'
  ],
  ['Missing folder', 'Choose an existing parent folder. Use ls to check the path if available.'],
  ['Missing file', 'Choose an existing file. Use ls to check the path if available.'],
  ['Protected workspace file', 'This file is protected. Leave it unchanged.'],
  ['Unavailable workspace document', 'Use an existing folder and a text file of at most 500000 bytes.'],
  ['Invalid workspace path', 'Use a supported workspace path with at most 12 segments.']
])

export function planningFeedback(name, error) {
  return (
    name +
    ': ' +
    (planning.get(error.message) ??
      'this action cannot be prepared for this review; choose a different action or finish.')
  )
}

// Only fixed rules can cross from a private-file check into model context.
const watchedRules = new Map([
  [
    'Edit text missing',
    'No exact match. The before text must match exactly once. Copy a verified excerpt, preserving spaces, punctuation and line breaks.'
  ],
  [
    'Edit text ambiguous',
    'Multiple matches. Extend before with surrounding text until it matches exactly once. Preserve that context in after.'
  ],
  ['File changed.', 'The file changed. Review the latest file input before proposing another edit.'],
  ['Edit exceeds watcher limit.', 'The edited file must fit within 262144 bytes. Reduce the replacement.'],
  ['unavailable', 'Could not verify or write the original file. Check file access and review a fresh input.']
])

export function watchedFailure(error) {
  const rule = watchedRules.has(error.message) ? error.message : 'unavailable'
  const reason = watchedRules.get(rule)
  return { watchedRule: rule, error: reason, outcome: 'Watched edit failed — ' + reason }
}

export function lastEditFailure(bus, input) {
  const last = bus.one(
    `SELECT o.state, json_extract(t.detail,'$.watchedRule') AS rule
     FROM operations o LEFT JOIN trace t ON t.event=o.event
       AND json_extract(t.detail,'$.token')=o.token AND json_extract(t.detail,'$.state')='failed'
     WHERE o.actor='external' AND o.approved=1 AND json_extract(o.plan,'$.watched.input')=?
     ORDER BY o.event DESC LIMIT 1`,
    input
  )
  if (last?.state === 'failed' && watchedRules.has(last.rule))
    return (
      'Approved files_edit failed. ' +
      watchedRules.get(last.rule) +
      ' Use only verified text. Any corrected proposal needs fresh approval.'
    )
}

// Only host-authored corrections travel to later turns. Never include response
// bodies, provider messages, command output or exceptions from widget scripts.
const browserRules = new Map([
  ['Search key unavailable', 'Re-enter the saved search key or choose another permitted provider.'],
  ['HTTP 202', 'No results returned yet. Check for a fallback result before retrying.'],
  ['HTTP 400', 'Request rejected. Check the URL or simplify the query before retrying.'],
  ['HTTP 401', 'Check the selected provider and API key before retrying.'],
  ['HTTP 403', 'Access denied. Check provider access or use another permitted source.'],
  ['HTTP 404', 'Check the requested address before retrying.'],
  ['HTTP 429', 'Rate limited. Wait before retrying.'],
  ['Unexpected search redirect', 'Search redirected. Try another permitted provider.'],
  [
    'Invalid search response',
    'Search returned an unsupported result format. Try another permitted provider.'
  ],
  ['Page outside allowed domains.', 'Choose a URL whose redirects also stay within permitted domains.'],
  ['Unsupported page type', 'Choose a supported text or HTML page.'],
  ['Page too large', 'Choose a smaller page under 2 MiB.'],
  ['Too many redirects', 'Use a direct URL within the permitted domains.']
])

export function browserFailure(error, reason) {
  const rule = browserRules.get(error.message)
  if (rule) return reason.startsWith('HTTP ') ? reason + '. ' + rule : rule
  if (/^HTTP 5\d\d$/.test(reason)) return reason + '. Provider error. Try again later.'
  if (error instanceof SyntaxError) return 'Invalid provider response. Try another permitted source.'
  if (error.name === 'TimeoutError') return 'Request timed out. Check connectivity or try again later.'
  if (/^HTTP \d{3}$/.test(reason) || ['Host not found', 'Connection refused'].includes(reason)) return reason
  return 'Request failed. Check connectivity and provider settings before retrying.'
}

export function executionFeedback(bus, id) {
  return bus
    .all(
      `SELECT json_extract(detail,'$.executionFeedback') AS message FROM trace
     WHERE (event=? OR event IN (SELECT id FROM events WHERE parent=? AND topic='proposal.requested'))
     AND json_type(detail,'$.executionFeedback')='text' ORDER BY rowid DESC LIMIT 3`,
      id,
      id
    )
    .reverse()
    .map((row) => row.message)
}
