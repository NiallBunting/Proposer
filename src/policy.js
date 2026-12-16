import { validTask, scheduleFields, addJob } from './jobs.js'
import { vocabulary } from './guard.js'
import { createHash } from 'node:crypto'

export const digest = (text) => createHash('sha256').update(text).digest('hex')
// Memory is the default space: it is the inbox really.
export const project = '@memory'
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
// Dreamer-maintained files stay small; oversized updates error instead of growing silently.
export const memoryCaps = Object.freeze({ 'MEMORY.md': 2200, 'USER.md': 1375 })
export const editable = (file) => /\.(md|txt|markdown|csv|json|yaml|yml|tsv|log|org)$/i.test(file)
const workspaceChange = (edit) => ({
  file: (c) => c.path,
  valid: (c, config) =>
    Object.keys(c).sort().join() === (edit ? 'after,before,path,project,tool' : 'after,path,project,tool') &&
    typeof c.path === 'string' &&
    (config?.sandbox === false
      ? !!c.path && !c.path.includes('\0')
      : editable(c.path) &&
        c.path.split('/').every((part) => part && !part.startsWith('.') && !/[\\:\x00-\x1f]/.test(part))) &&
    typeof c.after === 'string' &&
    c.after.length <= 65536 &&
    (!edit || (typeof c.before === 'string' && c.before.length > 0 && c.before.length <= 65536)),
  render(c, before) {
    if (!edit) return c.after
    const start = before.indexOf(c.before)
    if (start < 0 || before.lastIndexOf(c.before) !== start) throw Error('Edit needs one exact match')
    const result = before.slice(0, start) + c.after + before.slice(start + c.before.length)
    if (Buffer.byteLength(result) > 500000) throw Error('Edit too large')
    return result
  }
})
export const tools = Object.freeze({
  'workspace.edit': workspaceChange(true),
  'workspace.write': workspaceChange(false),
  'schedules.create': {
    file: 'jobs.json',
    valid: (c) =>
      Object.keys(c).every((k) => ['project', 'tool', ...scheduleFields].includes(k)) && validTask(c),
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
  'memory.note': {
    file: (call) => call.path,
    valid: (c) =>
      Object.keys(c).sort().join() === 'body,path,project,tool' &&
      c.project === '@memory' &&
      typeof c.path === 'string' &&
      // 3-5 segments; mail nests sender domain and user, other sources do not.
      /^[\w.-]+(?:\/[\w.-]+){2,4}\.md$/.test(c.path) &&
      !c.path.includes('..') &&
      typeof c.body === 'string' &&
      c.body.length > 0 &&
      c.body.length <= 65536,
    render: (c) => c.body
  },
  'memory.add': append('MEMORY.md'),
  'memory.maintain': {
    file: 'MEMORY.md',
    valid: (c, config) =>
      ['assimilation', 'reflection', 'consolidation'].includes(c.job) &&
      typeof c.after === 'string' &&
      c.after.length <= (config.dreamMemoryLimit ?? memoryCaps['MEMORY.md']) &&
      typeof c.base === 'string',
    render: (c) => c.after
  },
  'projects.create_task': {
    file: 'TASKS.md',
    valid: (call) =>
      (Object.keys(call).sort().join() === 'project,title,tool' &&
        (call.title === flightConfirmationTask ||
          vocabulary.some((hint) =>
            ['confirmation', 'cancellation', 'request', 'update'].some(
              (kind) => call.title === 'Review ' + hint + ' ' + kind
            )
          ))) ||
      (Object.keys(call).sort().join() === 'draft,project,title,tool' &&
        call.draft === true &&
        typeof call.title === 'string' &&
        /^[^<>\x00-\x1f\x7f\u2028\u2029]{1,200}$/.test(call.title) &&
        !!call.title.trim()),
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
  }
})

export function mode(config, name) {
  if (!Object.hasOwn(tools, name)) return 'off'
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw Error('invalid policy')
  if (!Object.hasOwn(config, name)) return name === 'memory.maintain' ? 'allow' : 'ask'
  const value = config[name]
  if (!['allow', 'ask', 'off'].includes(value)) throw Error('invalid policy')
  return value
}

// The Dreamer's private files inside @memory. dreamer/dreams/ stays host-written.
export const isDreamerFile = (file) => typeof file === 'string' && file.split('/')[0] === 'dreamer'

export function decide(config, actor, call, worker) {
  if (
    call.project === '@memory' &&
    actor === 'proposer' &&
    worker === 'dream.run' &&
    ['workspace.write', 'workspace.edit'].includes(call.tool) &&
    isDreamerFile(call.path)
  ) {
    if (
      !config.workspaceTools ||
      mode(config, call.tool) === 'off' ||
      !tools[call.tool].valid(call, { sandbox: true })
    )
      return 'off'
    // Session records belong to the host, never to model-driven edits.
    if (/^dreamer\/dreams\//i.test(call.path)) return 'off'
    return 'allow'
  }
  const allowed = {
    proposer: [
      'projects.create_task',
      'memory.note',
      'workspace.edit',
      'workspace.write',
      'projects.add_note',
      'projects.complete_task',
      'schedules.create'
    ],
    dream: ['memory.maintain'],
    scheduler: ['projects.add_task'],
    pa: [
      'workspace.edit',
      'workspace.write',
      'projects.create_task',
      'memory.note',
      'schedules.create',
      'projects.add_task',
      'projects.complete_task',
      'projects.add_note',
      'memory.add'
    ]
  }
  if (
    !Object.hasOwn(allowed, actor) ||
    !allowed[actor].includes(call.tool) ||
    (call.tool === 'schedules.create'
      ? call.project !== '@config'
      : call.tool.startsWith('memory.')
        ? call.project !== '@memory'
        : !validProject(call.project) && call.project !== '@memory') ||
    !tools[call.tool].valid(call, config)
  )
    return 'off'
  if (call.tool.startsWith('workspace.')) return config.workspaceTools ? mode(config, call.tool) : 'off'
  const permission = mode(config, call.tool)
  if (actor === 'dream') return permission
  if (actor === 'proposer' && call.tool !== 'projects.create_task' && permission === 'allow') return 'ask'
  return (call.tool === 'memory.note' || call.draft === true) && permission === 'allow' ? 'ask' : permission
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
  if (q.id === 'memorable' && q.type === 'boolean') return [true, false, ...abstain]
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
