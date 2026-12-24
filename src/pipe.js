// A pipeline is a list of calls, never a command string. Resolve names and
// field bindings before any work. Ordinary tool validators still check values.
export const pipeLimit = 6
const sources = new Set(['read', 'ls', 'find', 'grep', 'search_inputs', 'systemone', 'safetype', 'private'])
const readerStages = new Set(['private', 'email_draft', 'watched_edit'])
const reserved = new Set([
  'reason',
  'replaceApproval',
  'withdrawApproval',
  'connection',
  'project',
  'tool',
  'command',
  'target'
])
const record = (value) => value && typeof value === 'object' && !Array.isArray(value)
const exact = (value, fields) => record(value) && Object.keys(value).every((k) => fields.includes(k))

export class PipeError extends Error {}

export function pipePlan(args, tools) {
  const offered = new Map(tools.map(({ function: fn }) => [fn.name, fn.parameters.properties]))
  if (
    !offered.has('pipe') ||
    !exact(args, ['steps', 'reason']) ||
    !Array.isArray(args.steps) ||
    !args.steps.length ||
    args.steps.length > pipeLimit
  )
    throw new PipeError('Call pipe with steps and reason. Each step needs name and args.')
  const { steps } = args
  for (const [i, step] of steps.entries()) {
    if (!exact(step, i ? ['name', 'args', 'into', 'select'] : ['name', 'args']) || !record(step.args))
      throw new PipeError('Start with {name,args}. Include into on each following step.')
    const { name, args: params, into, select } = step
    const reader = readerStages.has(name)
    if (
      (!reader && !offered.has(name)) ||
      ['pipe', 'bash', 'query_sql', 'no_action_needed', 'wait_for_event', 'wait_for_approval'].includes(
        name
      ) ||
      (i < steps.length - 1 && !sources.has(name))
    )
      throw new PipeError(
        'Only offered reads, search_inputs, systemone, safetype or private can feed another step. Use one action last.'
      )
    if (steps.length === 1 && !reader) throw new PipeError('Call a single ordinary tool directly.')
    if (
      Object.hasOwn(params, 'replaceApproval') ||
      Object.hasOwn(params, 'withdrawApproval') ||
      Object.hasOwn(params, 'reason')
    )
      throw new PipeError('Use one reason on pipe. Keep approval controls outside the steps.')
    if (!i) continue
    const fields = reader ? ['inputId', 'reference', 'transform'] : Object.keys(offered.get(name))
    if (!fields.includes(into) || reserved.has(into) || Object.hasOwn(params, into))
      throw new PipeError('Choose an unfilled data argument of the receiving tool for into.')
    if (steps[i - 1].name === 'private' && (!reader || into !== 'reference' || select !== undefined))
      throw new PipeError('Private results can only feed reference on a reader step for the same input.')
    if (
      select !== undefined &&
      (typeof select !== 'string' || !/^[a-zA-Z0-9_]+(\.[a-zA-Z0-9_]+){0,5}$/.test(select))
    )
      throw new PipeError('Use a result field such as matches.0.id for select.')
  }
  return steps
}

export function bindStep(step, result, reason) {
  const { name, into, select } = step
  const args = { ...step.args }
  if (into) {
    for (const key of select?.split('.') ?? []) {
      if ((!record(result) && !Array.isArray(result)) || !Object.hasOwn(result, key))
        throw new PipeError('The selected result field is unavailable. Check the previous step.')
      result = result[key]
    }
    if (result == null) throw new PipeError('The previous step returned no usable result.')
    args[into] = result
  }
  if (name !== 'ask') args.reason = reason
  return { name, args }
}

// Build owner provenance from validated steps and reader source IDs. Keep private handles and payloads out of the approval summary.
export function pipeReview(steps, index, inputIds) {
  return {
    step: index + 1,
    steps: steps.map(({ name, into, select, args }, i) => {
      const details = {}
      if (i <= index) {
        for (const key of ['project', 'path', 'query', 'inputId', 'transform', 'name']) {
          if (typeof args[key] === 'string' || Number.isSafeInteger(args[key])) details[key] = args[key]
        }
        if (Number.isSafeInteger(inputIds[i])) details.inputId = inputIds[i]
        if (Array.isArray(args.questions))
          details.questions = args.questions.map((q) => q?.prompt).filter((p) => typeof p === 'string')
        if (args.reference) details.reference = 'Private result from this run'
      }
      return { name, into, select, details }
    })
  }
}
