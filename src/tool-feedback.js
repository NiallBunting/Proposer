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
