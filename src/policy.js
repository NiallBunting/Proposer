import { validTask, scheduleError, scheduleFields, addJob } from './jobs.js'
import { validWidget, widgetError } from './widgets.js'
import { vocabulary } from './guard.js'
import { createHash } from 'node:crypto'

export const digest = (text) => createHash('sha256').update(text).digest('hex')
// Memory is the default space: it is the inbox really.
export const project = '@memory'
export const validProject = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,55}$/.test(id)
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
const workspaceChange = (operation) => {
  const edit = operation === 'edit'
  const remove = operation === 'rm'
  const fields = {
    edit: 'after,before,path,project,tool',
    write: 'after,path,project,tool',
    rm: 'path,project,tool'
  }
  // Only fixed host guidance may reach the next model turn and the journal.
  function validationError(c, config) {
    if (Object.keys(c).sort().join() !== fields[operation])
      return 'Supply exactly these arguments: ' + fields[operation].replace(',tool', '') + ',reason.'
    if (typeof c.path !== 'string' || !c.path || c.path.includes('\0'))
      return 'Use a nonempty path string without NUL characters.'
    if (config?.sandbox !== false) {
      if (c.path.split('/').some((part) => !part || part.startsWith('.') || /[\\:\x00-\x1f]/.test(part)))
        return 'Use a relative path with / separators and no empty, hidden or dot segments, colons, backslashes or control characters.'
      if (!editable(c.path))
        return 'The path needs a supported text file extension. For a new Markdown note use a name like <hash>.md.'
    }
    if (!remove && (typeof c.after !== 'string' || c.after.length > 65536))
      return 'Supply after as a string of at most 65536 UTF-16 code units.'
    if (edit && (typeof c.before !== 'string' || !c.before || c.before.length > 65536))
      return 'Supply before as a nonempty string of at most 65536 UTF-16 code units.'
  }
  return {
    file: (c) => c.path,
    validationError,
    valid: (c, config) => !validationError(c, config),
    render(c, before) {
      if (remove) return ''
      if (!edit) return c.after
      const start = before.indexOf(c.before)
      if (start < 0) throw Error('Edit text missing')
      if (before.lastIndexOf(c.before) !== start) throw Error('Edit text ambiguous')
      const result = before.slice(0, start) + c.after + before.slice(start + c.before.length)
      if (Buffer.byteLength(result) > 500000) throw Error('Edit too large')
      return result
    }
  }
}
export const isDisplay = (tool) => tool === 'notify.user' || tool === 'notify.draw'
const label = (s, max) => typeof s === 'string' && !!s.trim() && s.length <= max && !/[\x00-\x1f]/.test(s)
function validDisplay(c) {
  const draw = c.tool === 'notify.draw'
  return (
    Object.keys(c).every(
      (key) =>
        ['tool', 'project', 'title', 'message'].includes(key) ||
        (!draw && key === 'ownerQuestion' && c.ownerQuestion === true) ||
        (draw && ['columns', 'rows', 'expiresAt', 'bars', 'html', 'script', 'tabs'].includes(key))
    ) &&
    label(c.title, 120) &&
    typeof c.message === 'string' &&
    !!c.message.trim() &&
    c.message.length <= 4000 &&
    !c.message.includes('\0') &&
    (!draw ||
      (validWidget(c) &&
        (c.bars === undefined ||
          (Array.isArray(c.bars) &&
            c.bars.length >= 1 &&
            c.bars.length <= 10 &&
            c.bars.every(
              (bar) =>
                bar &&
                Object.keys(bar).sort().join() === 'label,value' &&
                label(bar.label, 48) &&
                Number.isFinite(bar.value) &&
                bar.value >= 0
            )))))
  )
}

export const tools = Object.freeze({
  'notify.user': { valid: validDisplay },
  'notify.draw': { valid: validDisplay },
  'workspace.edit': workspaceChange('edit'),
  'workspace.write': workspaceChange('write'),
  'workspace.rm': workspaceChange('rm'),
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
      // Older pending drafts retain their original owner-approval requirement.
      Object.keys(call).sort().join() ===
        (call.draft === true ? 'draft,project,title,tool' : 'project,title,tool') &&
      typeof call.title === 'string' &&
      /^[^<>\x00-\x1f\x7f\u2028\u2029]{1,200}$/.test(call.title) &&
      !!call.title.trim(),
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
      Object.keys(call).sort().join() ===
        (call.draft === true ? 'draft,project,title,tool' : 'project,title,tool') &&
      typeof call.title === 'string' &&
      /^[^\r\n]{1,200}$/.test(call.title),
    render: (call, before, event) =>
      call.draft
        ? tools['projects.create_task'].render(call, before, event)
        : before + (before && !before.endsWith('\n') ? '\n' : '') + '- [ ] ' + call.title + '\n'
  }
})

export function mode(config, name) {
  if (!Object.hasOwn(tools, name)) return 'off'
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw Error('invalid policy')
  if (!Object.hasOwn(config, name)) return name === 'memory.maintain' ? 'allow' : 'ask'
  const value = config[name]
  if (name.startsWith('workspace.') && value === 'askOutside') return value
  if (!['allow', 'ask', 'off'].includes(value)) throw Error('invalid policy')
  return value
}

// The Dreamer's private files inside @memory. dreamer/dreams/ stays host-written.
export const isDreamerFile = (file) => typeof file === 'string' && file.split('/')[0] === 'dreamer'

// Explain a denied proposal without disclosing private state or rejected values.
export function proposalError(call, config) {
  const rule = tools[call.tool]
  if (rule?.valid(call, config))
    return 'Unavailable under current permissions or scope. Choose another offered action or finish.'
  if (rule?.validationError) return rule.validationError(call, config)
  if (call.tool === 'schedules.create')
    return scheduleError(call) || 'Remove extra arguments and use only the offered schedule fields.'
  if (call.tool === 'projects.complete_task')
    return 'Supply only project, reason and the exact single-line open task title (1 to 200 characters).'
  if (call.tool === 'projects.add_note')
    return 'Supply only project, reason and a single-line title (1 to 1000 characters).'
  if (isDisplay(call.tool)) {
    if (!label(call.title, 120)) return 'Supply a nonempty single-line title up to 120 characters.'
    if (
      typeof call.message !== 'string' ||
      !call.message.trim() ||
      call.message.length > 4000 ||
      call.message.includes('\0')
    )
      return 'Supply a nonempty message up to 4000 characters without NUL characters.'
    return call.tool === 'notify.draw'
      ? widgetError(call) ||
          'Use only offered fields. Supply 1 to 10 bars with a single-line label up to 48 characters and a nonnegative numeric value, or omit bars.'
      : 'Supply only title, message and reason.'
  }
  return 'Use only the required fields from the offered tool schema.'
}

// Only role templates can be edited by reflection. The host further narrows
// this list to files actually used in the reviewed turn.
export const reflectionPrompt = (file) =>
  typeof file === 'string' &&
  /^(?:pa_agent|proposer_agent|shared_rules|worker_rules|revision|watched_edit|dreamer\/(?:dreamer_agent|rules|assimilation|consolidation|reflection|anticipation|prioritisation))\.md$/.test(
    file
  )

export function decide(config, actor, call, worker) {
  if (actor === 'reflection') {
    const prompt = call.project === '@prompts' && reflectionPrompt(call.path)
    if (
      !config.reflections ||
      !config.workspaceTools ||
      call.tool !== 'workspace.edit' ||
      !(prompt || (call.project === '@memory' && call.path === 'SOUL.md')) ||
      !tools[call.tool].valid(call, { sandbox: true })
    )
      return 'off'
    const permission = mode(config, call.tool)
    // Standing prompt templates live outside project and memory workspaces.
    return prompt && permission === 'askOutside' ? 'ask' : permission
  }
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
  if (isDisplay(call.tool)) {
    const permission =
      (actor === 'proposer' || (actor === 'pa' && !call.ownerQuestion)) &&
      (validProject(call.project) || call.project === '@memory') &&
      validDisplay(call)
        ? mode(config, call.tool)
        : 'off'
    if (permission === 'off' || call.script === undefined) return permission
    const script = config.widgetScript ?? 'ask'
    if (script === 'ask' || script === 'allow') return script === 'ask' ? 'ask' : permission
    return 'off'
  }
  const privileged = [
    'workspace.rm',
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
  const allowed = {
    proposer: privileged,
    pa: privileged,
    dream: ['memory.maintain'],
    scheduler: ['projects.add_task']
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
export function readerOptions(q, config) {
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
