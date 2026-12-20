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
