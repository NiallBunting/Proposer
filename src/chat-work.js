import { toolGroup } from './tool-catalog.js'

// Only the owner views consume this projection. Never feed provider detail back
// into previousActivity, the journal, or another model request.
export function rememberDetail(bus, id, request, text) {
  if (typeof text !== 'string' || !text.trim()) return
  const cache = (bus.chatDetails ??= new Map())
  const key = id + '/' + request
  cache.set(key, text.slice(0, 8000).toWellFormed())
  if (cache.size > 64) cache.delete(cache.keys().next().value)
  setTimeout(() => {
    cache.delete(key)
    if (bus.db.isOpen) bus.onStep?.()
  }, 15 * 60_000).unref()
}

export function workFor(bus, id, steps, privateDetails = true) {
  const items = []
  let request = 0
  let inspection
  // A proposal also logs its normalised policy input. Prefer the original
  // call and keep the policy record as a fallback for local commands.
  const proposals = steps.filter((s) => s.actor === 'pa' && s.toolCall && s.tool)
  const seen = new Set()
  for (const s of steps) {
    if (s.proposerRequest) {
      request++
      if (!privateDetails) continue
      const key = id + '/' + request
      const live = bus.streamingDetails?.get(key)
      const detail = live || bus.chatDetails?.get(key)
      if (detail) items.push({ detail, streaming: !!live, key })
      continue
    }
    if (s.actor === 'workspace' && inspection) {
      inspection.result = s.outcome
      inspection = undefined
      continue
    }
    const search = s.actor === 'host' && s.inputSearch
    if (!search && s.actor !== 'pa' && !s.selected) continue
    if (s.selected && proposals.some((t) => t.tool === s.selected.tool)) continue
    if (proposals.includes(s)) {
      // Older external outputs logged the proposal both at staging and delivery.
      const signature = JSON.stringify(s.toolCall)
      if (seen.has(signature)) continue
      seen.add(signature)
    }
    const call = search ? { name: 'search_inputs', args: { query: search.query } } : s.toolCall
    if (!s.reply && !call && !s.selected) continue
    const reason = s.reason || (s.selected && steps.find((t) => t.tool === s.selected.tool)?.reason)
    if (s.reply) {
      if (reason && reason !== s.reply) items.push({ point: reason })
      continue
    }
    const { reason: why, ...args } = call?.args || s.selected || {}
    const item = { tool: call?.name || s.selected.tool, reason: typeof why === 'string' ? why : reason }
    item.group = toolGroup(item.tool)
    if (privateDetails) item.input = JSON.stringify(args, null, 2)
    if (s.workspaceRead) inspection = item
    if (search || call?.name === 'query_sql') item.result = s.outcome
    items.push(item)
  }
  // Delayed reviews are separate from the original turn's elapsed time.
  const last = steps.findLast((s) => s.actor !== 'reflection')
  const ms = Date.parse(last?.at + 'Z') - Date.parse(steps[0]?.at + 'Z')
  return {
    items,
    steerable: !!bus.steerable?.has(id),
    pendingSteers: bus.steerable?.get(id)?.length || 0,
    waitingForProvider: !!bus.pendingChatRequests?.has(id),
    active: !!bus.activeChats?.has(id),
    ms: ms > 0 ? ms : 0
  }
}

// Only expose message identities while the host can still withdraw them.
export function waitingSteers(event) {
  if (!event?.work.pendingSteers) return []
  return event.steps
    .filter((s) => s.actor === 'owner' && s.steerId)
    .slice(-event.work.pendingSteers)
    .map((s) => ({ id: event.id, steerId: s.steerId, text: s.steer }))
}

// A continuation is another event, but belongs to the same owner message.
export function chatTurns(events) {
  const turns = []
  for (const event of events) {
    const last = turns.at(-1)
    if (!event.metadata.round || !last || last.events.at(-1).id !== event.metadata.previous)
      turns.push({ events: [], items: [], ms: 0 })
    const turn = turns.at(-1)
    turn.events.push(event)
    turn.items.push(...event.work.items)
    if (event.action) turn.items.push({ status: event.action })
    turn.ms += event.work.ms
    turn.active = event.work.active
  }
  for (const turn of turns) {
    const seconds = Math.round(turn.ms / 1000)
    const time = seconds >= 60 ? Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's' : seconds + 's'
    turn.label = turn.active ? 'Working…' : seconds ? 'Worked for ' + time : 'Work details'
  }
  return turns
}
