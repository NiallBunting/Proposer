import { createHmac } from 'node:crypto'
export { reader } from './reader.js'
import { flightConfirmationTask } from './policy.js'
import { vocabulary } from './guard.js'

export function metadata(key, { id, from, body }) {
  if (
    typeof id !== 'string' ||
    !id.length ||
    id.length > 256 ||
    typeof from !== 'string' ||
    from.length > 254 ||
    !/^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+$/.test(from) ||
    typeof body !== 'string' ||
    body.length > 65536
  )
    throw new Error('invalid mail fixture')
  const [local, host] = from.split('@')
  const domain = host.toLowerCase()
  const tag = (...parts) => createHmac('sha256', key).update(JSON.stringify(parts)).digest('hex').slice(0, 32)
  return { sender: tag('local', domain, local) + '@' + tag('domain', domain), source: 'fixture' }
}

const noteFolders = { mail: 'emailtool', fixture: 'emailtool', watcher: 'filetool', calendar: 'caltool' }
const segment = (part) =>
  String(part ?? '')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .slice(0, 60) || '_'

// The data worth keeping, bounded, for an approval-gated memory note.
export function memoryNote(meta, sourceText) {
  const user =
    meta.source === 'mail' || meta.source === 'fixture' ? meta.sender?.split('@')[0] : meta.connection
  // Dreamer notes file under the Dreamer's own folder; other sources keep their prefix.
  const folders =
    meta.source === 'dream.run'
      ? ['dreamer', 'memories']
      : [noteFolders[meta.source] || 'sources', segment(user)]
  return {
    tool: 'memory.note',
    project: '@memory',
    path: folders
      .concat(
        segment(meta.name || 'source'),
        `${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.md`
      )
      .join('/'),
    body: `# Memory note\n\nsource: ${meta.source}\nfrom: ${meta.sender || meta.name || meta.connection}\nsaved: ${new Date().toISOString()}\n\n${sourceText.slice(0, 4000)}`
  }
}

// This function receives only a snapshot and a bounded question channel.
export function propose(meta, context, ask) {
  const hint = ask({ id: 'topic', type: 'hint', options: vocabulary })
  const memorable = ask({
    id: 'memorable',
    type: 'boolean',
    prompt: 'Is there anything worth keeping as a memory?'
  })
  if (memorable === true) context.requestNote?.()
  if (!context.outputs.includes('projects.create_task')) return
  if (
    ask({
      id: 'related',
      type: 'boolean',
      prompt: 'Is there a topic or request worth reviewing?'
    }) !== true
  )
    return
  const kinds = ['confirmation', 'cancellation', 'request', 'update']
  if (hint === 'flight') kinds.push('confirm booking')
  const kind = ask({
    id: 'kind',
    type: 'enum',
    prompt: 'What type of change or request is this?',
    options: kinds
  })
  if (!kinds.includes(kind)) return
  const project = context.route?.(hint, kind) ?? context.project
  const review = {
    tool: 'projects.create_task',
    project,
    title: kind === 'confirm booking' ? flightConfirmationTask : 'Review ' + hint + ' ' + kind
  }
  const selection = ask({
    id: 'select',
    type: 'choice',
    options: ['review', 'skip'],
    candidates: { review, skip: null }
  })
  if (selection === 'review') return review
}
