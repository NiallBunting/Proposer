import { chatTurns, workFor, waitingSteers } from './chat-work.js'
import { phoneApprovals, phoneDecision, phoneSummary } from './phone-approvals.js'
import { toolLabel } from './tool-catalog.js'
import { phoneHistory, phoneOriginal, sourceThread } from './phone-history.js'
import { acknowledgeDisplay, displays } from './displays.js'
import { alertAction, pipeLabel } from './approval-labels.js'
import { digest } from './policy.js'

const inboxKey = (key) => digest(key).slice(0, 16)

// A reconnect compares the last observed snapshot without sending chat or task text.
export function phoneUpdates({ bus, files }, expanded = true) {
  const latest = bus.one(`SELECT t.rowid AS reply, c.id AS thread FROM trace t
    JOIN events e ON e.id=t.event
    JOIN threads c ON c.id=coalesce(json_extract(e.metadata,'$.thread'),'main')
    WHERE e.topic='chat.received' AND c.archived=0
    AND json_extract(t.detail,'$.actor')='pa' AND json_type(t.detail,'$.reply')='text'
    ORDER BY t.rowid DESC LIMIT 1`)
  const tasks = digest(JSON.stringify(files.tasks()))
  const update = { tasks, reply: latest?.reply ?? 0, thread: latest?.thread ?? '' }
  if (expanded) {
    // Compare membership, not just counts: a new ask can replace an old one.
    const keys = bus.all(`SELECT 'a'||token AS key FROM operations WHERE state='pending'
      UNION ALL SELECT 's'||event FROM contact_requests
      UNION ALL SELECT 'd'||event||'/'||json_extract(j.value,'$.round')||'/'||json_extract(j.value,'$.index')
        FROM interviews, json_each(interviews.pending) j
      UNION ALL SELECT 'm'||o.event FROM operations o JOIN events e ON e.id=o.event
        WHERE o.state='executed' AND json_extract(o.plan,'$.call.tool')='notify.user'
        AND NOT EXISTS(SELECT 1 FROM trace t WHERE t.event=o.event AND json_extract(t.detail,'$.actor')='owner'
          AND (json_extract(t.detail,'$.inboxRead')=1 OR json_extract(t.detail,'$.inboxDismissed')=1))
      ORDER BY key`)
    update.inbox = keys.map(({ key }) => inboxKey(key))
  }
  return update
}

function tasks(files) {
  return files.tasks().map(({ project, text }) => ({ project, text: text.split(' <!--')[0] }))
}

// Keep the owner snapshot (credentials, approval tokens and raw traces) off the wire.
function inputRows(bus, topic = '', before = Number.MAX_SAFE_INTEGER) {
  if (typeof topic !== 'string' || topic.length > 100 || !Number.isSafeInteger(before) || before < 1)
    throw Error('Invalid input page')
  // Limit first, then check command outcomes. Never include trace text, chat text or captured paths.
  return bus.all(
    `WITH recent AS (
    SELECT id,topic,created,state,metadata FROM events
    WHERE parent IS NULL AND topic!='expired' AND id<? AND (?='' OR topic=?)
    ORDER BY id DESC LIMIT 101
  )
  SELECT e.id,e.topic,e.created,e.state,o.state AS action,
    CASE WHEN e.topic IN ('email.received','calendar.changed','plugin.input','file.changed')
      THEN substr(json_extract(e.metadata,'$.name'),1,100)
      WHEN e.topic='task.due' THEN substr(json_extract(e.metadata,'$.job.title'),1,100)
      WHEN e.topic='dream.run' THEN substr(json_extract(e.metadata,'$.name'),1,100) END AS sourceName,
    CASE WHEN e.topic='plugin.input' AND json_extract(e.metadata,'$.change')='result' THEN 1 END AS result,
    CASE WHEN e.state='failed' OR o.state='failed' OR EXISTS
      (SELECT 1 FROM events c WHERE c.parent=e.id AND c.topic='proposer.command' AND c.state='failed') THEN 'failed'
      WHEN e.state='disclosure' OR EXISTS
      (SELECT 1 FROM events c WHERE c.parent=e.id AND c.topic='proposer.command' AND c.state='disclosure') THEN 'disclosure'
      WHEN e.state IN ('waiting','no_action_needed') THEN e.state
      WHEN o.state IS NOT NULL THEN o.state
      WHEN EXISTS (SELECT 1 FROM trace t WHERE t.event=e.id AND json_extract(t.detail,'$.reply') IS NOT NULL) THEN 'answered'
      ELSE e.state END AS outcome
  FROM recent e LEFT JOIN operations o ON e.id=o.event ORDER BY e.id DESC`,
    before,
    topic,
    topic
  )
}

// The watch is shared across peers. Resolve its opaque IDs separately for each
// phone, without sending workspace contents or putting private titles in alerts.
function alertCards(app, reviewer) {
  const alerts = {}
  for (const { event, ref, op, contact, item } of phoneApprovals(app)) {
    const key = op ? 'a' + op.token : contact ? 's' + event : `d${event}/${item.round}/${item.index}`
    const title = contact
      ? 'Share sender information'
      : item
        ? 'Share held text · question ' + (item.index + 1)
        : alertAction(op.call.tool)
    alerts[inboxKey(key)] = {
      title: (op?.pipe || item?.pipe ? pipeLabel + ' · ' : '') + title + ' · #' + event,
      ...(reviewer && { ref, scopeRequired: !!contact })
    }
  }
  return { alerts }
}

function workspace(app, reviewer, request = {}) {
  const { files, bus } = app
  const approvals = phoneApprovals(app).map((row) => {
    if (reviewer) return phoneSummary(app, row)
    const call = row.op?.call
    return {
      event: row.event,
      ...((row.op?.pipe || row.item?.pipe) && { pipeLabel }),
      title: row.contact
        ? 'Share sender with Proposer?'
        : row.item
          ? 'Review held text'
          : call.tool === 'projects.create_task'
            ? 'Create task · ' + call.title
            : call.tool.replace(/[._]/g, ' ')
    }
  })

  const inputs = inputRows(bus)
  const page =
    request.topic || request.before !== undefined ? inputRows(bus, request.topic, request.before) : inputs
  const { messages, tiles } = displays(bus)
  const output = ({ id, title, project, at, message, bars, read, views, columns, rows, expiresAt }) => ({
    id,
    title,
    project,
    at,
    message,
    bars,
    views,
    columns,
    rows,
    expiresAt,
    read
  })
  return {
    projects: files.projects().map((id) => ({
      id,
      name: files.read('PROJECT.md', id).match(/^# (.+)/m)?.[1] || id
    })),
    tasks: files.tasks().map(({ project, text }) => {
      const input = Number(/ <!-- unverified input ([1-9]\d*) -->$/.exec(text)?.[1])
      const linked =
        Number.isSafeInteger(input) && bus.one("SELECT id FROM events WHERE id=? AND topic!='expired'", input)
      return { project, text: text.split(' <!--')[0], ...(linked && { input }) }
    }),
    approvals,
    tiles: tiles.map(output),
    inbox: messages.map(output).sort((a, b) => Number(a.read) - Number(b.read)),
    inputs: inputs.slice(0, 100),
    inputPage: {
      topic: request.topic ?? '',
      before: request.before,
      more: page.length > 100,
      rows: page === inputs ? undefined : page.slice(0, 100),
      sources: bus
        .all("SELECT DISTINCT topic FROM events WHERE parent IS NULL AND topic!='expired' ORDER BY topic")
        .map((row) => row.topic)
    }
  }
}

function documents(files, { project, file }) {
  if (project !== '@memory' && !files.projects().includes(project)) throw Error('Unknown project')
  const entries = files.inventory(project).filter((e) => e.editable)
  if (file === undefined) return { project, files: entries.map((e) => e.file) }
  if (!entries.some((e) => e.file === file)) throw Error('Unavailable document')
  return { project, file, content: files.read(file, project) }
}

function activity(step) {
  if (step.actor !== 'pa') return
  if (typeof step.reply === 'string') {
    const { model, ms, ttft, in: input, out, reasoning, reason } = step
    return { role: 'PA', text: step.reply, model, ms, ttft, in: input, out, thinking: reasoning || reason }
  }
  if (step.proposerRequest && Array.isArray(step.tools))
    return { role: 'Tools', text: 'Available tools', detail: step.tools.map(toolLabel).join('\n') }
  if (step.toolCall?.name) return { role: 'Tool', text: step.toolCall.name, detail: step.reason }
}

function sourceConversation(live, { thread, op, text, inlineReviews }) {
  const { app } = live
  const { bus } = app
  const id = Number(thread.slice(7))
  if (!Number.isSafeInteger(id) || id < 1 || sourceThread(bus, id) !== thread) throw Error('Chat unavailable')
  if (op === 'send') {
    const busy = bus.one(
      `SELECT id FROM events WHERE (id=? OR (parent=? AND topic='proposer.command'))
      AND state IN ('agent','after_yield')`,
      id,
      id
    )
    live.command(id, text, !!busy)
    live.evaluate().catch(() => live.notify?.())
  }
  // Project only owner messages and published responses, never the raw trace or interview.
  const turns = bus
    .all(
      `SELECT id,state,topic,metadata FROM events
    WHERE id=? OR (parent=? AND topic='proposer.command') ORDER BY id DESC LIMIT 60`,
      id,
      id
    )
    .reverse()
  const messages = []
  const pending = inlineReviews === true ? phoneApprovals(app) : []
  let active = false
  for (const turn of turns) {
    const { steps, children } = bus.trace(turn.id)
    if (turn.topic === 'proposer.command')
      messages.push({ role: 'You', text: JSON.parse(turn.metadata).ownerCommand })
    for (const step of steps)
      if (step.actor === 'owner' && step.steer) messages.push({ role: 'You', text: step.steer })
    const reply =
      steps.find((s) => s.actor === 'proposer' && s.reply)?.reply ??
      steps.findLast((s) => s.decision === 'no_action_needed')?.reason
    if (typeof reply === 'string') messages.push({ role: 'Proposer', text: reply })
    if (turn.state === 'waiting_approval') messages.push({ role: 'Action', text: 'Waiting for approval' })
    if (['agent', 'after_yield'].includes(turn.state)) {
      active = true
      messages.push({
        role: 'Action',
        text: turn.state === 'agent' ? 'Working…' : 'Waiting for the current turn…'
      })
    }
    for (const row of pending) {
      if (
        row.event !== turn.id &&
        !children.some((c) => c.topic === 'proposal.requested' && c.id === row.event)
      )
        continue
      const preview = phoneSummary(app, row, true)
      messages.push({
        role: 'Action',
        text: (preview.pipeLabel ? preview.pipeLabel + ' · ' : 'Review · ') + preview.title,
        preview
      })
    }
  }
  return { thread, title: 'Input #' + id + ' · Chat', messages, active, source: id }
}

// Only the authenticated phone pipe can call this. Never forward arbitrary owner IPC.
export async function phoneRequest(live, request, expanded = true, reviewer = false, originals = false) {
  const { app } = live
  const { bus, files } = app
  let { op, thread, text } = request
  if (expanded && reviewer && ['preview', 'decide'].includes(op))
    return phoneDecision(live, request, originals)
  if (op === 'tasks') return { tasks: tasks(files) }
  if (expanded && op === 'workspace' && request.alertsOnly === true) return alertCards(app, reviewer)
  if (op === 'workspace')
    return expanded ? workspace(app, reviewer, request) : { limited: true, tasks: tasks(files) }
  if (expanded && ['history', 'original', 'readMessage', 'dismissMessage', 'dismissTile'].includes(op)) {
    const { id } = request
    if (!Number.isSafeInteger(id) || id < 1) throw Error('Invalid event')
    if (op === 'original') {
      if (!originals) throw Error('Original unavailable')
      return phoneOriginal(bus, id)
    }
    if (op === 'history') {
      const result = phoneHistory(bus, id, originals)
      if (!reviewer && sourceThread(bus, id)) result.history.chatRestricted = true
      if (reviewer && result.history.steps) {
        result.history.chat = sourceThread(bus, id)
        const children = result.history.children.filter((c) => c.topic === 'proposal.requested')
        result.history.reviews = phoneApprovals(app)
          .filter((row) => row.event === id || children.some((c) => c.id === row.event))
          .map((row) => {
            const { ref, title, pipeLabel } = phoneSummary(app, row)
            return { ref, title: pipeLabel ? pipeLabel + ' · ' + title : title }
          })
      }
      return result
    }
    acknowledgeDisplay(bus, id, op)
    return workspace(app, reviewer)
  }
  if (op === 'documents' && expanded) return documents(files, request)
  if (
    expanded &&
    reviewer &&
    ['read', 'send'].includes(op) &&
    typeof thread === 'string' &&
    thread.startsWith('source/')
  )
    return sourceConversation(live, request)
  if (op === 'threads')
    return { threads: bus.all('SELECT id,title FROM threads WHERE archived=0 ORDER BY rowid DESC') }
  const progress = expanded && request.progress === true
  const queueAction = progress && ['steer', 'queue', 'moveQueued', 'cancelQueued'].includes(op)
  if (op === 'new') thread = app.thread({ title: 'New chat' })
  else if (!queueAction && !['read', 'send'].includes(op)) throw Error('Unknown phone command')
  if (typeof thread !== 'string' || !bus.one('SELECT id FROM threads WHERE archived=0 AND id=?', thread))
    throw Error('Chat unavailable')
  if (queueAction) {
    // A PA phone cannot steer an input worker or withdraw another thread's work.
    const { id, steerId } = request
    if (
      !Number.isSafeInteger(id) ||
      !bus.one(
        `SELECT id FROM
      (SELECT id FROM events WHERE topic='chat.received' AND coalesce(json_extract(metadata,'$.thread'),'main')=?
       ORDER BY id DESC LIMIT 60) WHERE id=?`,
        thread,
        id
      )
    )
      throw Error('Chat unavailable')
    if (op === 'cancelQueued') live.cancelQueued(id, steerId)
    else if (!app.options().chat) throw Error('Chat disabled')
    else if (op === 'moveQueued') live.moveQueued(thread, id, request.target, steerId)
    else if (op === 'steer') live.steer(id, text)
    else {
      if (
        !bus.activeChats?.has(id) &&
        !bus.one("SELECT id FROM events WHERE id=? AND state='after_yield'", id)
      )
        throw Error('Chat is no longer busy')
      live.queueChat(thread, text)
    }
  }
  if (op === 'send') {
    if (typeof text !== 'string' || !text.trim() || text.length > 8000) throw Error('Invalid message')
    if (progress) {
      // Return the accepted turn immediately. Subsequent refreshes only read.
      const running = live.startChat(text, thread)
      Promise.resolve(running).catch(() => live.notify?.())
    } else await live.chat(text, thread)
  }
  const turns = bus.all(
    `SELECT id,metadata,state FROM events WHERE topic='chat.received'
    AND coalesce(json_extract(metadata,'$.thread'),'main')=? ORDER BY id DESC LIMIT 60`,
    thread
  )
  const messages = []
  const title = bus.one('SELECT title FROM threads WHERE id=?', thread).title
  turns.reverse()
  if (progress) {
    const queued = turns
      .filter((e) => e.state === 'after_yield')
      .map((e) => ({ id: e.id, text: JSON.parse(e.metadata).text }))
    const history = turns
      .filter((e) => e.state !== 'after_yield')
      .map(({ id, metadata, state }) => {
        const steps = bus.trace(id).steps
        const action = bus.one('SELECT state FROM operations WHERE event=?', id)?.state
        return {
          id,
          state,
          metadata: JSON.parse(metadata),
          steps,
          action,
          work: workFor(bus, id, steps, reviewer)
        }
      })
    const pending = reviewer && request.inlineReviews === true ? phoneApprovals(app) : []
    const running = history.find((e) => e.work.active)
    const steering = waitingSteers(running)
    for (const { events, items, active, label } of chatTurns(history)) {
      const first = events[0]
      const last = events.at(-1)
      if (first.metadata.text) messages.push({ role: 'You', text: first.metadata.text })
      for (const event of events)
        for (const step of event.steps)
          if (step.actor === 'owner' && step.steer && !steering.some((s) => s.steerId === step.steerId))
            messages.push({ role: 'You', text: step.steer })
      const reply = last.steps.find((s) => s.actor === 'pa' && typeof s.reply === 'string')
      if (items.length || active || reply?.ms !== undefined) {
        const { model, ms, ttft, in: input, out } = reply || {}
        messages.push({
          role: 'Work',
          id: first.id,
          text: label,
          active,
          items,
          model,
          ms,
          ttft,
          in: input,
          out
        })
      }
      if (reply) messages.push({ role: 'PA', text: reply.reply })
      const reviews = pending.filter((row) => events.some((event) => event.id === row.event))
      for (const row of reviews) {
        const preview = phoneSummary(app, row, true)
        messages.push({
          role: 'Action',
          text: (preview.pipeLabel ? preview.pipeLabel + ' · ' : 'Review · ') + preview.title,
          preview
        })
      }
      if (!reviews.length && !active && (!reply || last.action === 'pending')) {
        const text =
          last.state === 'waiting_event'
            ? 'Waiting for an event'
            : last.state === 'waiting_approval'
              ? 'Waiting for approval'
              : last.action === 'pending'
                ? reviewer
                  ? 'Review in Inbox'
                  : 'Review on your Mac'
                : last.action || (last.state === 'disclosure' ? 'Review disclosure' : 'No reply recorded')
        messages.push({ role: 'Action', text })
      }
    }
    return {
      thread,
      messages,
      title,
      active: !!running || queued.length > 0,
      queueTarget: running?.id ?? queued[0]?.id,
      steerable: !!running?.work.steerable,
      steering,
      queued
    }
  }
  for (const { id, metadata } of turns) {
    const meta = JSON.parse(metadata)
    if (!meta.round && meta.text) messages.push({ role: 'You', text: meta.text })
    for (const step of bus.trace(id).steps) {
      const item = activity(step)
      if (expanded && item) messages.push(item)
      else if (item?.role === 'PA') messages.push({ role: 'PA', text: item.text })
    }
    const action = bus.one('SELECT state FROM operations WHERE event=?', id)
    if (action)
      messages.push({
        role: 'Action',
        text:
          action.state === 'pending'
            ? expanded && reviewer
              ? 'Review in Inbox'
              : 'Review on your Mac'
            : action.state
      })
  }
  return { thread, messages, title }
}
