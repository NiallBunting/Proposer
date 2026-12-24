import { pluginTools } from './plugins.js'
const actions = {
  ...Object.fromEntries(Object.entries(pluginTools).map(([key, t]) => [key, t.label])),
  'workspace.rm': 'Move file to trash',
  'workspace.edit': 'Edit file',
  'workspace.write': 'Write file',
  'projects.create_task': 'Create task',
  'projects.add_task': 'Create task',
  'projects.complete_task': 'Mark task complete',
  'projects.add_note': 'Add note',
  'memory.note': 'Save unverified memory note',
  'memory.add': 'Add to memory',
  'memory.maintain': 'Update memory',
  wait_for_event: 'Pause and resume this chat',
  'schedules.create': 'Schedule task',
  'email.send': 'Send email to',
  'calendar.create': 'Create calendar event',
  'files.edit': 'Edit original watched file',
  'files.create': 'Create file',
  'folders.create': 'Create folder',
  'notify.user': 'Send notification',
  'notify.draw': 'Publish widget',
  bash: 'Run shell command',
  read: 'Read file',
  ls: 'List directory',
  find: 'Find files',
  grep: 'Search file contents'
}

export function alertAction(tool) {
  return tool === 'email.send' ? 'Send email' : actions[tool] || 'Review action'
}

function originInfo(source, threads, file) {
  const meta = source?.metadata || {}
  const thread = threads.find((t) => t.id === (meta.thread || 'main'))
  const triggers = {
    'file.changed':
      ({ changed: 'Edit to', added: 'Creation of', removed: 'Removal of' }[meta.change] || 'Change to') +
      ' ' +
      (file || 'a watched file'),
    'email.received': 'Incoming email',
    'calendar.changed': 'Calendar change',
    'plugin.input': 'Tool input',
    'chat.received': 'PA chat',
    'task.due': 'Scheduled task',
    'dream.run': 'Dreamer run',
    'output.requested': 'Output request'
  }
  const chat = source?.topic === 'chat.received'
  const label = chat ? thread?.title : meta.name || meta.job?.id
  const trigger = [triggers[source?.topic] || source?.topic, label, '#' + source?.id]
    .filter(Boolean)
    .join(' · ')
  return { source, thread, trigger }
}

export function describeDisclosure(item, { events, threads }) {
  const origin = events.find((e) => e.id === item.origin)
  const info = originInfo(origin, threads, item.file)
  const full = item.field === 'full'
  const kind = full
    ? 'entire reader input'
    : item.field || { summary: 'summary', excerpt: 'excerpt' }[item.type] || 'reader answer'
  const target = item.inputId && item.inputId !== item.origin ? ' from input #' + item.inputId : ''
  const recipient =
    info.source?.topic === 'chat.received'
      ? 'the PA'
      : info.source?.topic === 'dream.run'
        ? 'Dreamer'
        : info.source?.topic === 'task.due'
          ? 'the scheduled agent'
          : 'Proposer'
  return {
    ...info,
    pipe: item.pipe,
    ...(target &&
      origin?.topic === 'email.received' && {
        trigger: 'Reviewing email #' + item.origin + ' · Sharing from a different input #' + item.inputId
      }),
    request: 'Requesting permission to share the ' + kind + target + ' with ' + recipient,
    title:
      (full ? 'Share entire reader input' : 'Share ' + kind) +
      ' — ' +
      (target ? 'Input #' + item.inputId : item.file?.split('/').pop() || 'Input #' + item.origin),
    reason: item.reason || (full ? 'No reason recorded.' : recipient + ' asked “' + item.prompt + '”')
  }
}

export function describeApproval(op, { events, name, threads }) {
  const { call, file } = op
  const source = events.find((e) => e.id === op.input)
  const { thread, trigger } = originInfo(source, threads, op.sameFile ? file.split('/').pop() : undefined)
  const destination = op.destination || (op.sandbox === false ? file : name(call.project) + ' / ' + file)
  const workspace = call.tool.startsWith('workspace.')
  const action = actions[call.tool] || call.tool
  const subject = op.watched?.readerInput
    ? 'from Input #' + op.watched.input
    : workspace
      ? destination
      : call.query ||
        call.url ||
        call.to ||
        call.name ||
        (call.title && '“' + call.title + '”') ||
        call.command ||
        call.path
  const fileBody = op.pipe?.privateRead
  const request = [action, subject, fileBody && 'using the contents of ' + fileBody.path + ' as the body']
    .filter(Boolean)
    .join(' ')
  const target = workspace ? '' : ' · ' + destination
  return {
    pipe: op.pipe,
    source,
    thread,
    destination,
    trigger,
    reason: op.reason || 'No reason recorded.',
    request: 'Requesting permission to ' + request[0].toLowerCase() + request.slice(1) + target,
    title: workspace
      ? (call.tool === 'workspace.rm'
          ? 'Move to trash — '
          : call.tool === 'workspace.edit'
            ? 'Edit Tool — '
            : 'Write Tool — ') + file.split('/').pop()
      : request
  }
}

export const pipeLabel = 'Pipe · Untrusted input'

export function pipeLines(pipe) {
  return pipe.steps.map(({ name, into, select, details }, i) => {
    const status = i + 1 === pipe.step ? ' · For approval' : i + 1 > pipe.step ? ' · Skipped' : ''
    const binding = into ? ' · ' + (select || 'result') + ' → ' + into : ''
    return [
      `${i + 1}. ${name}${binding}${status}`,
      ...Object.entries(details).map(([key, value]) => key + ' = ' + JSON.stringify(value))
    ].join('\n')
  })
}
