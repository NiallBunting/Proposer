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

// This function receives only a snapshot and a bounded question channel.
export function propose(meta, context, ask) {
  const hint = ask({ id: 'topic', type: 'hint', options: vocabulary })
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
