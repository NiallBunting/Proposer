import { chatTurns, workFor, waitingSteers } from './chat-work.js'
import { phoneApprovals, phoneDecision, phoneSummary } from './phone-approvals.js'
import { toolLabel } from './tool-catalog.js'
import { phoneHistory, phoneOriginal } from './phone-history.js'
import { acknowledgeDisplay, displays } from './displays.js'
import { createHash } from 'node:crypto'

// A reconnect compares the last observed snapshot without sending chat or task text.
export function phoneUpdates({ bus, files }, expanded = true) {
  const latest = bus.one(`SELECT t.rowid AS reply, c.id AS thread FROM trace t
    JOIN events e ON e.id=t.event
    JOIN threads c ON c.id=coalesce(json_extract(e.metadata,'$.thread'),'main')
    WHERE e.topic='chat.received' AND c.archived=0
    AND json_extract(t.detail,'$.actor')='pa' AND json_type(t.detail,'$.reply')='text'
    ORDER BY t.rowid DESC LIMIT 1`)
  const tasks = createHash('sha256').update(JSON.stringify(files.tasks())).digest('hex')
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
    update.inbox = keys.map(({ key }) => createHash('sha256').update(key).digest('hex').slice(0, 16))
  }
  return update
}

function tasks(files) {
  return files.tasks().map(({ project, text }) => ({ project, text: text.split(' <!--')[0] }))
}

// Keep the owner snapshot (credentials, approval tokens and raw traces) off the wire.
function workspace(app, reviewer) {
  const { files, bus } = app
  const approvals = phoneApprovals(app).map((row) => {
    if (reviewer) return phoneSummary(app, row)
    const call = row.op?.call
    return {
      event: row.event,
      title: row.contact
        ? 'Share sender with Proposer?'
        : row.item
          ? 'Review held text'
          : call.tool === 'projects.create_task'
            ? 'Create task · ' + call.title
            : call.tool.replace(/[._]/g, ' ')
    }
  })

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
    inputs: bus.all(`SELECT e.id,e.topic,e.created,e.state,o.state AS action FROM events e
      LEFT JOIN operations o ON e.id=o.event WHERE e.parent IS NULL AND e.topic!='expired'
      ORDER BY e.id DESC LIMIT 100`)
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

// Only the authenticated phone pipe can call this. Never forward arbitrary owner IPC.
export async function phoneRequest(live, request, expanded = true, reviewer = false, originals = false) {
  const { app } = live
  const { bus, files } = app
  let { op, thread, text } = request
  if (expanded && reviewer && ['preview', 'decide'].includes(op)) return phoneDecision(live, request)
  if (op === 'tasks') return { tasks: tasks(files) }
  if (op === 'workspace') return expanded ? workspace(app, reviewer) : { limited: true, tasks: tasks(files) }
  if (expanded && ['history', 'original', 'readMessage', 'dismissMessage', 'dismissTile'].includes(op)) {
    const { id } = request
    if (!Number.isSafeInteger(id) || id < 1) throw Error('Invalid event')
    if (op === 'original') {
      if (!originals) throw Error('Original unavailable')
      return phoneOriginal(bus, id)
    }
    if (op === 'history') {
      const result = phoneHistory(bus, id, originals)
      if (reviewer && result.history.steps) {
        const children = result.history.children.filter((c) => c.topic === 'proposal.requested')
        result.history.reviews = phoneApprovals(app)
          .filter((row) => row.event === id || children.some((c) => c.id === row.event))
          .map((row) => {
            const { ref, title } = phoneSummary(app, row)
            return { ref, title }
          })
      }
      return result
    }
    acknowledgeDisplay(bus, id, op)
    return workspace(app, reviewer)
  }
  if (op === 'documents' && expanded) return documents(files, request)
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
        messages.push({ role: 'Action', text: 'Review · ' + preview.title, preview })
      }
      if (!reviews.length && !active && (!reply || last.action === 'pending')) {
        const text =
          last.action === 'pending'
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
