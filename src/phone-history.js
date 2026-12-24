import { capturedGaps, diffHighlights } from './diff-highlight.js'
import { mailParts } from './mail-parts.js'
import { timeline, promptFor, reviewStatus } from './timeline.js'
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
  waiting_event: 'Waiting for an event',
  waiting_approval: 'Waiting for approval',
  agent: 'Review in progress'
}
const status = (state) => labels[state] || readable(state)
function describeStep(s) {
  if (s.actor === 'owner' && s.inboxDismissed)
    return s.inboxRead ? 'Marked as read and dismissed' : 'Dismissed notification'
  if (s.actor === 'owner' && s.inboxRead) return 'Marked as read'
  if (s.actor === 'owner' && s.tileDismissed) return 'Dismissed widget'
  if (s.state) return status(s.state)
  if (s.proposerRequest) return 'Requested model review'
  if (s.actor === 'owner' && s.round) return s.approved ? 'Sharing approved' : 'Sharing declined'
  if (s.gate === 'proposal') return 'Proposed ' + readable(s.selected?.tool || 'action')
  if (s.gate === 'execution') return 'Rechecked permission'
  if (s.project && s.matches) return 'Routed to ' + s.project
  if (s.decision === 'propose') return 'Propose ' + readable(s.tool || 'a change')
  if (s.decision === 'ask' || s.outcome === 'Requested reader batch') return 'Requested reader checks'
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

const sources = ['email.received', 'file.changed', 'plugin.input', 'calendar.changed']

// Only the saved capture, never a fresh read of a path or an arbitrary quarantine row.
export function phoneOriginal(bus, id) {
  const row = bus.one('SELECT e.topic,q.raw FROM events e JOIN quarantine q ON q.event=e.id WHERE e.id=?', id)
  if (!row || !sources.includes(row.topic)) throw Error('Original unavailable')
  const raw = JSON.parse(row.raw)
  const original = []
  function field(label, value) {
    if (typeof value === 'string') original.push({ label, text: value })
  }
  if (row.topic === 'email.received') {
    const mail = mailParts(raw)
    field('Subject', mail.subject || '(none)')
    field('To', mail.to)
    field('From', mail.from)
    field('Date', mail.date)
    field('Original message', mail.text)
  } else if (row.topic === 'file.changed') {
    field('Path', raw.path || raw.body)
    field('Change', raw.change)
    field('Modified', raw.modified)
    const diff = raw.diff ?? raw.diffUnavailable ?? 'No snapshot recorded'
    if (typeof diff === 'string')
      original.push({
        label: 'File diff',
        text: diff,
        highlights: diffHighlights(diff),
        gaps: capturedGaps(diff, raw.change === 'removed' ? undefined : raw.content)
      })
    field(raw.change === 'removed' ? 'Last file before removal' : 'Full file at capture', raw.content)
  } else {
    field('From', raw.from)
    field('Original input', raw.body)
  }
  return { original }
}

function questionText(q) {
  if (q.field || ['text', 'summary', 'excerpt'].includes(q.type)) return 'Private text request'
  return promptFor(q)
}

function checkedAnswer(reply) {
  if (!reply.valid) return 'Rejected'
  if (reply.sharing) return reply.sharing
  if (
    reply.actor === 'reader' &&
    !reply.question.field &&
    ['hint', 'boolean', 'choice', 'enum', 'number'].includes(reply.question.type) &&
    ['string', 'boolean', 'number'].includes(typeof reply.answer)
  )
    return String(reply.answer).slice(0, 250)
  return 'Private · inspect on Mac'
}

// The shared timeline can use journal text as a label. Only forward generated labels
// for known row types. Never serialise a row, its data or the raw reply.
function historyStep(row) {
  const { role, data: s, round, replies, questions, warning } = row
  const generated =
    replies ||
    questions?.length ||
    row.validation ||
    row.missingReply ||
    ['waiting', 'waited'].includes(s.state) ||
    (role === 'Approval' && !s.outcome && ['authorised', 'dispatching', 'rejected'].includes(s.state))
  const title = generated ? row.label : describeStep(s)
  if (!title) return []
  const details = []
  if (s.policy) details.push('Permission · ' + s.policy)
  if (s.selected?.tool === 'projects.create_task') details.push(s.selected.title)
  if (s.selected?.project) details.push('Project · ' + s.selected.project)
  if (s.proposerRequest && Array.isArray(s.tools))
    details.push('Available tools\n' + s.tools.map(toolLabel).join(', '))
  if (s.toolCall && typeof s.reason === 'string') details.push(s.reason.slice(0, 500))
  const items =
    replies?.map((r, i) => ({
      number: (r.index ?? i) + 1,
      prompt: questionText(r.question),
      answer: checkedAnswer(r),
      rejected: !r.valid
    })) ??
    questions?.map((q, i) => ({
      number: i + 1,
      prompt: questionText(q),
      options: !q.field && ['boolean', 'choice', 'enum'].includes(q.type) ? q.options?.join(' / ') : undefined
    }))
  return [
    {
      at: s.at ?? replies?.[0].at ?? '',
      role,
      title,
      round,
      warning,
      items,
      note: row.validation || row.missingReply ? row.note : undefined,
      answer: replies?.length === 1 ? items[0].answer : undefined,
      detail: details.join('\n')
    }
  ]
}

// Only a retained source or worker root can receive an owner follow-up.
export function sourceThread(bus, id) {
  for (let depth = 0; depth < 3; depth++) {
    const row = bus.one('SELECT topic,parent FROM events WHERE id=?', id)
    if (!row) return
    if (row.parent == null) {
      if (
        ['task.due', 'dream.run'].includes(row.topic) ||
        (sources.includes(row.topic) && bus.one('SELECT 1 FROM quarantine WHERE event=?', id))
      )
        return 'source/' + id
      return
    }
    if (!['proposal.requested', 'proposer.command'].includes(row.topic)) return
    id = row.parent
  }
}

export function phoneHistory(bus, id, originals = false) {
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
  if (sources.includes(event.topic) && bus.one('SELECT 1 FROM quarantine WHERE event=?', id))
    history.canViewOriginal = originals
  const trace = {
    event,
    steps,
    interview: JSON.parse(bus.one('SELECT history FROM interviews WHERE event=?', id)?.history ?? '[]')
  }
  history.progress = reviewStatus(trace)
  history.steps = timeline(trace).flatMap(historyStep)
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
