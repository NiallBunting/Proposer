// A command and its batched proposals retain the original source. Resolve it
// through journal parents, never through an ID supplied by the model.
export function displayOrigin(bus, event) {
  while (event && ['proposal.requested', 'proposer.command'].includes(event.topic))
    event = bus.one('SELECT * FROM events WHERE id=?', event.parent)
  if (
    event?.parent == null &&
    [
      'task.due',
      'dream.run',
      'chat.received',
      'email.received',
      'file.changed',
      'plugin.input',
      'calendar.changed'
    ].includes(event?.topic)
  )
    return event
}

// Only committed operations publish content. Read child operations too, since
// input reviews can stage multiple proposals and follow-ups have their own IDs.
export function displays(bus, now = Date.now()) {
  const messages = [],
    tiles = [],
    firstRun = new Map()
  const events = bus.all(`SELECT e.*,o.plan FROM operations o JOIN events e ON e.id=o.event
    WHERE o.state='executed' AND json_extract(o.plan,'$.call.tool') IN ('notify.user','notify.draw')
    ORDER BY e.id DESC`)
  for (const event of events) {
    const source = displayOrigin(bus, event)
    if (!source) continue
    const meta = JSON.parse(source.metadata)
    const { call } = JSON.parse(event.plan)
    const steps = bus.trace(event.id).steps
    const item = { ...call, id: event.id, sourceId: source.id, at: event.created }
    if (call.tool === 'notify.user') {
      if (steps.some((s) => s.actor === 'owner' && s.inboxDismissed)) continue
      messages.push({ ...item, read: steps.some((s) => s.actor === 'owner' && s.inboxRead) })
    } else {
      // Keep each schedule's relative position across updates. Processing
      // newest first ensures an expired update also hides previous runs.
      const job =
        source.topic === 'task.due'
          ? 'schedule/' + meta.job.id
          : source.topic === 'dream.run'
            ? 'dream/' + meta.name
            : source.topic === 'chat.received'
              ? 'chat/' + meta.thread
              : 'input/' + source.id
      const newer = firstRun.has(job)
      firstRun.set(job, event.id)
      if (newer) continue
      if (steps.some((s) => s.actor === 'owner' && s.tileDismissed)) continue
      if (item.expiresAt && !(Date.parse(item.expiresAt) > now)) continue
      const views = steps.find((s) => s.actor === 'host' && s.widgetViews)?.widgetViews
      if ((item.script || item.html) && !views) continue
      // Old half/full tiles remain readable. Never forward program source to a tile.
      const { script, html, tabs, size, ...tile } = item
      tiles.push({ job, tile: { columns: size === 'full' ? 2 : 1, rows: 1, ...tile, views } })
    }
  }
  tiles.sort((a, b) => firstRun.get(a.job) - firstRun.get(b.job))
  return { messages, tiles: tiles.map(({ tile }) => tile) }
}

// Both clients acknowledge only committed outputs. Repeated taps are harmless.
export function acknowledgeDisplay(bus, id, command) {
  const actions = {
    readMessage: ['notify.user', 'inboxRead', 'Marked as read'],
    dismissMessage: ['notify.user', 'inboxDismissed', 'Dismissed notification'],
    dismissTile: ['notify.draw', 'tileDismissed', 'Dismissed tile']
  }
  if (!Object.hasOwn(actions, command)) throw Error('Unknown display command')
  const [tool, key, outcome] = actions[command]
  const op = bus.one(
    `SELECT plan FROM operations o JOIN events e ON e.id=o.event
    WHERE e.id=? AND o.state='executed'`,
    id
  )
  if (!op || JSON.parse(op.plan).call.tool !== tool) throw Error('Output unavailable')
  const owner = bus.trace(id).steps.filter((s) => s.actor === 'owner')
  if (owner.some((s) => s[key])) return
  if (command === 'dismissMessage' && !owner.some((s) => s.inboxRead)) {
    bus.log(id, {
      actor: 'owner',
      inboxRead: true,
      inboxDismissed: true,
      outcome: 'Marked as read and dismissed'
    })
    return
  }
  bus.log(id, { actor: 'owner', [key]: true, outcome })
}
