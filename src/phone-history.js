import { toolLabel } from './tool-catalog.js'

// Project individual journal fields. A trace can contain held answers, raw input,
// tool arguments, failure dumps and approval tokens even for a harmless event.
const readable = (value) => value.replace(/[._]/g, ' ')
const labels = {
  done: 'Processed',
  pending: 'Waiting for approval',
  authorised: 'Authorised',
  executed: 'Change applied',
  rejected: 'Declined',
  blocked: 'Blocked by policy',
  uncertain: 'Delivery uncertain',
  conflict: 'File changed before execution',
  disclosure: 'Waiting for a disclosure decision',
  no_action_needed: 'No action needed',
  agent: 'Review in progress'
}
const status = (state) => labels[state] || readable(state)
const questions = {
  topic: 'What is the topic?',
  select: 'Keep the proposed task?',
  kind: 'What is the request?'
}

function describeStep(s) {
  if (s.actor === 'owner' && s.inboxDismissed) return 'Dismissed notification'
  if (s.actor === 'owner' && s.inboxRead) return 'Marked as read'
  if (s.actor === 'owner' && s.tileDismissed) return 'Dismissed widget'
  if (s.state) return status(s.state)
  if (s.reader) return 'Input guard started'
  if (s.proposerRequest) return 'Requested model review'
  if (s.question) {
    if (s.valid === false) return 'Reader response rejected'
    if (s.question.field || ['text', 'excerpt', 'summary'].includes(s.question.type))
      return 'Text request · inspect on Mac'
    return questions[s.question.id] || s.question.prompt || 'Reader check · ' + s.question.type
  }
  if (s.actor === 'owner' && s.round) return s.approved ? 'Sharing approved' : 'Sharing declined'
  if (s.gate === 'proposal') return 'Proposed ' + readable(s.selected?.tool || 'action')
  if (s.gate === 'execution') return 'Rechecked permission'
  if (s.project && s.matches) return 'Routed to ' + s.project
  if (s.decision === 'ask') return 'Requested reader checks'
  if (s.toolCall?.name) return 'Called ' + readable(s.toolCall.name)
  if (s.reply) return 'Reply recorded'
  if (s.error || s.outcome?.startsWith('Review failed.')) return 'Processing failed · inspect on Mac'
  if (s.outcome?.startsWith('Sender disclosure decision:')) return 'Sender sharing decision recorded'
  if (
    [
      'No action needed',
      'Scheduled turn queued',
      'Proposer review queued',
      'Command sent',
      'Input disabled or connection changed',
      'Schedule changed',
      'abstained',
      'unchanged'
    ].includes(s.outcome)
  )
    return s.outcome
}

function historyStep(s) {
  const title = describeStep(s)
  if (!title) return []
  const details = []
  let answer
  if (s.round) details.push('Round ' + s.round)
  if (
    s.actor === 'reader' &&
    s.valid &&
    !s.question?.field &&
    ['hint', 'boolean', 'choice', 'enum', 'number'].includes(s.question?.type) &&
    ['string', 'boolean', 'number'].includes(typeof s.answer)
  )
    answer = String(s.answer).slice(0, 250)
  if (s.policy) details.push('Permission · ' + s.policy)
  if (s.selected?.tool === 'projects.create_task') details.push(s.selected.title)
  if (s.selected?.project) details.push('Project · ' + s.selected.project)
  if (s.proposerRequest && Array.isArray(s.tools)) details.push('Available tools\n' + s.tools.map(toolLabel).join(', '))
  if (s.toolCall && typeof s.reason === 'string') details.push(s.reason.slice(0, 500))
  return [
    { at: s.at, role: s.actor || (s.gate ? 'policy' : 'host'), title, answer, detail: details.join('\n') }
  ]
}

export function phoneHistory(bus, id) {
  bus.expireApprovals()
  const { event, steps } = bus.trace(id)
  if (!event || event.topic === 'expired') throw Error('Event unavailable')
  const meta = JSON.parse(event.metadata)
  const op = bus.one('SELECT state,plan FROM operations WHERE event=?', id)
  const call = op && JSON.parse(op.plan).call
  const history = {
    id,
    topic: event.topic,
    created: event.created,
    status: status(op?.state || event.state),
    parent: event.parent,
    children: bus
      .all(
        `SELECT e.id,e.topic,coalesce(o.state,e.state) AS state FROM events e
      LEFT JOIN operations o ON e.id=o.event WHERE e.parent=? AND e.topic!='expired' ORDER BY e.id`,
        id
      )
      .map((e) => ({ id: e.id, topic: e.topic, status: status(e.state) })),
    pendingSender: !!bus.one('SELECT event FROM contact_requests WHERE event=?', id)
  }
  if (op?.state === 'executed' && ['notify.draw', 'notify.user'].includes(call.tool)) {
    const owner = steps.filter((s) => s.actor === 'owner')
    if (call.tool === 'notify.draw') {
      if ((!call.expiresAt || Date.parse(call.expiresAt) > Date.now()) && !owner.some((s) => s.tileDismissed))
        history.control = 'dismissTile'
    } else if (!owner.some((s) => s.inboxDismissed)) {
      history.canDismissMessage = true
      if (!owner.some((s) => s.inboxRead)) history.control = 'readMessage'
    }
  }
  // Chat content is only available via the active-thread endpoint and its turn limit.
  if (event.topic === 'chat.received') {
    const thread = meta.thread || 'main'
    if (bus.one('SELECT id FROM threads WHERE archived=0 AND id=?', thread)) history.chat = thread
    return { title: 'Chat activity', history }
  }
  history.steps = steps.flatMap(historyStep)
  if (call) {
    history.tool = readable(call.tool)
    history.target = call.project
    if (call.tool === 'projects.create_task') history.task = call.title
  }
  if (event.topic === 'task.due') history.schedule = meta.job?.title
  if (op?.state === 'executed' && ['notify.draw', 'notify.user'].includes(call.tool))
    history.output = { title: call.title, message: call.message }
  return { title: event.topic === 'task.due' ? 'Schedule run' : 'Input #' + id, history }
}
