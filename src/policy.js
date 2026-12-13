import { validTask, addJob } from './jobs.js'
import { vocabulary } from './guard.js'
import { createHash } from 'node:crypto'

export const digest = (text) => createHash('sha256').update(text).digest('hex')
export const project = 'inbox'
export const validProject = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,55}$/.test(id)
export const flightConfirmationTask = 'Confirm the flight booking if possible'
const append = (file) => ({
  file,
  valid: (c) =>
    Object.keys(c).sort().join() === 'project,title,tool' &&
    typeof c.title === 'string' &&
    /^[^\r\n]{1,1000}$/.test(c.title),
  render: (c, before, id) =>
    before +
    (before && !before.endsWith('\n') ? '\n' : '') +
    '- ' +
    c.title +
    ' <!-- PA proposal ' +
    id +
    ' -->\n'
})
export const tools = Object.freeze({
  'schedules.create': {
    file: 'jobs.json',
    valid: (c) => Object.keys(c).sort().join() === 'days,project,target,time,title,tool' && validTask(c),
    render: addJob
  },
  'projects.complete_task': {
    file: 'TASKS.md',
    valid: (c) =>
      Object.keys(c).sort().join() === 'project,title,tool' &&
      typeof c.title === 'string' &&
      /^[^\r\n]{1,200}$/.test(c.title),
    render: (call, before) => {
      const lines = before.split('\n')
      const matches = lines.flatMap((line, n) =>
        line.split(' <!--')[0] === '- [ ] ' + call.title ? [n] : []
      )
      if (matches.length !== 1) throw Error('Select one unambiguous open task')
      lines[matches[0]] = lines[matches[0]].replace('- [ ] ', '- [x] ')
      return lines.join('\n')
    }
  },
  'projects.add_note': append('NOTES.md'),
  'memory.add': append('PROFILE.md'),
  'memory.maintain': {
    file: 'PROFILE.md',
    valid: (c) =>
      ['assimilation', 'reflection', 'consolidation'].includes(c.job) &&
      typeof c.after === 'string' &&
      c.after.length <= 500000 &&
      typeof c.base === 'string',
    render: (c) => c.after
  },
  'projects.create_task': {
    file: 'TASKS.md',
    valid: (call) =>
      Object.keys(call).sort().join() === 'project,title,tool' &&
      (call.title === flightConfirmationTask ||
        vocabulary.some((hint) =>
          ['confirmation', 'cancellation', 'request', 'update'].some(
            (kind) => call.title === 'Review ' + hint + ' ' + kind
          )
        )),
    render: (call, before, event) =>
      before +
      (before && !before.endsWith('\n') ? '\n' : '') +
      '- [ ] ' +
      call.title +
      ' <!-- unverified input ' +
      event +
      ' -->\n'
  },
  'projects.add_task': {
    file: 'TASKS.md',
    valid: (call) =>
      Object.keys(call).sort().join() === 'project,title,tool' &&
      typeof call.title === 'string' &&
      /^[^\r\n]{1,200}$/.test(call.title),
    render: (call, before) =>
      before + (before && !before.endsWith('\n') ? '\n' : '') + '- [ ] ' + call.title + '\n'
  },
  'projects.summarise': {
    file: 'SUMMARY.md',
    valid: (call) =>
      Object.keys(call).sort().join() === 'open,project,tool' &&
      Number.isSafeInteger(call.open) &&
      call.open >= 0,
    render: (call) => '# Review\n\nOpen tasks (unverified sources possible) — ' + call.open + '\n'
  }
})

export function mode(config, name) {
  if (!Object.hasOwn(tools, name)) return 'off'
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw Error('invalid policy')
  if (!Object.hasOwn(config, name)) return 'ask'
  const value = config[name]
  if (!['allow', 'ask', 'off'].includes(value)) throw Error('invalid policy')
  return value
}

export function decide(config, actor, call) {
  const allowed = {
    proposer: ['projects.create_task'],
    dream: ['projects.summarise', 'memory.maintain'],
    scheduler: ['projects.add_task'],
    pa: ['schedules.create', 'projects.add_task', 'projects.complete_task', 'projects.add_note', 'memory.add']
  }
  if (
    !Object.hasOwn(allowed, actor) ||
    !allowed[actor].includes(call.tool) ||
    (call.tool === 'schedules.create'
      ? call.project !== '@config'
      : call.tool.startsWith('memory.')
        ? call.project !== '@memory'
        : !validProject(call.project)) ||
    !tools[call.tool].valid(call)
  )
    return 'off'
  return mode(config, call.tool)
}

// The broker determines the domain before the adapter sees the question.
// Unknown and Other are explicit abstentions, never accepted as arbitrary text.
export function readerOptions(q, hint, config) {
  const abstain = ['Unknown', 'Other']
  if (
    q.id === 'topic' &&
    q.type === 'hint' &&
    q.options.length &&
    q.options.every((x) => vocabulary.includes(x))
  )
    return [...q.options]
  if (q.id === 'related' && q.type === 'boolean') return [true, false, ...abstain]
  if (q.id === 'kind' && q.type === 'enum') {
    const allowed = ['confirmation', 'cancellation', 'request', 'update']
    if (hint === 'flight') allowed.push('confirm booking')
    if (q.options.every((x) => allowed.includes(x))) return [...q.options, ...abstain]
  }
  if (
    q.id === 'select' &&
    q.type === 'choice' &&
    JSON.stringify(q.options) === '["review","skip"]' &&
    q.candidates?.skip === null &&
    q.candidates.review?.tool === 'projects.create_task' &&
    decide(config, 'proposer', q.candidates.review) !== 'off'
  ) {
    return ['review', 'skip', ...abstain]
  }
  throw Error('Question unavailable')
}
