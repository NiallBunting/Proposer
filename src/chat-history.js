import { executionFeedback } from './tool-feedback.js'

// Only previousActivity counts. The system prompt, workspace and current
// request travel separately and never enter the compaction plan.
const threshold = 40000
const target = 34000
const ceiling = 48000
const openingReserve = 3200
const cost = (turn) => JSON.stringify(turn).length + 1

function excerpt(text, length) {
  if (!text || text.length <= length) return text
  const end = Math.floor(length / 3)
  return (text.slice(0, length - end) + ' … ' + text.slice(-end)).toWellFormed()
}

function compactTurn(turn, length = 240) {
  if (turn.excerpt || (turn.user.length <= length && (turn.assistant?.length ?? 0) <= length)) return turn
  return {
    ...turn,
    user: excerpt(turn.user, length),
    assistant: excerpt(turn.assistant, length),
    excerpt: true
  }
}

function read(bus, row) {
  const steps = bus.trace(row.id).steps
  const results = steps
    .filter((s) => s.resultInput)
    .map((s) => s.tool + ' result saved as input #' + s.resultInput)
  // A PA response may stage several proposals. Surface child outcomes without
  // copying arguments or private reader material into the next request.
  const actions = bus.all(
    `SELECT json_extract(plan,'$.call.tool') AS tool,state AS status FROM operations
    WHERE event=? OR event IN (SELECT id FROM events WHERE parent=? AND topic='proposal.requested') ORDER BY event`,
    row.id,
    row.id
  )
  if (actions.length > 1) for (const item of actions) results.push(item.tool + ': ' + item.status)
  return {
    ...(actions.length && { actions }),
    user: [
      JSON.parse(row.metadata).text,
      ...steps.filter((s) => s.actor === 'owner' && s.steer).map((s) => s.steer)
    ].join('\n'),
    assistant: steps.find((s) => s.reply)?.reply,
    tool: steps.find((s) => s.selected)?.selected?.tool,
    result: [...executionFeedback(bus, row.id), ...results].join(', ') || row.state
  }
}

// Store only event boundaries. Rebuild excerpts from the retained turns to
// reflect current approval outcomes without keeping a second transcript.
function plan(entries, size, through, skipped) {
  // Leave the newest exchange intact whenever it can fit alongside the opening.
  const keepLatest = entries.length > 1 && cost(entries.at(-1).turn) < target - openingReserve
  for (const { id, turn } of entries) {
    if (size <= target || (keepLatest && id === entries.at(-1).id)) break
    if (id <= through) continue
    size += cost(compactTurn(turn)) - cost(turn)
    through = id
  }
  // Even excerpts can fill the window. Preserve the opening and newest turn.
  for (const { id, turn } of entries.slice(1, -1)) {
    if (size <= target) break
    size -= cost(compactTurn(turn))
    skipped = id
  }
  return [through, skipped]
}

const select = `SELECT e.id,e.metadata,o.state FROM events e LEFT JOIN operations o ON o.event=e.id
  WHERE e.topic='chat.received' AND e.state!='after_yield' AND e.id<? AND COALESCE(json_extract(e.metadata,'$.thread'),'main')=?`

export function chatHistory(bus, event, thread) {
  const window = bus.one('SELECT * FROM chat_windows WHERE thread=?', thread)
  let through = window?.through_id ?? 0
  let skipped = window?.skipped_id ?? 0
  const entries = []
  let size = 2
  const rows = bus.db.prepare(select + ' AND e.id>? ORDER BY e.id DESC')
  for (const row of rows.iterate(event.id, thread, skipped)) {
    let turn = read(bus, row)
    if (row.id <= through) turn = compactTurn(turn)
    // Bound catch-up after a large paste or several quick replies. Reserve
    // space for the opening excerpt even with six-character JSON escapes.
    if (size + cost(turn) > ceiling - openingReserve) {
      through = Math.max(through, row.id)
      turn = compactTurn(turn)
      if (size + cost(turn) > ceiling - openingReserve) {
        skipped = row.id
        break
      }
    }
    entries.push({ id: row.id, turn })
    size += cost(turn)
  }
  if (skipped) {
    const first = bus.one(select + ' ORDER BY e.id LIMIT 1', event.id, thread)
    if (first) {
      const turn = compactTurn(read(bus, first))
      if (first.id < skipped) turn.gapAfter = true
      entries.push({ id: first.id, turn })
      size += cost(turn)
    }
  }
  entries.reverse()

  // Defer planning without mutating the in-flight request. A late job cannot
  // rewind a newer boundary or resurrect an expired thread.
  function schedule(includeReply) {
    setImmediate(() => {
      if (!bus.db.isOpen) return
      try {
        const snapshot = [...entries]
        let length = size
        if (includeReply) {
          const state = bus.one('SELECT state FROM operations WHERE event=?', event.id)?.state
          const turn = read(bus, { ...event, state })
          length += cost(turn)
          if (length < threshold) return
          snapshot.push({ id: event.id, turn })
        }
        const [end, gap] = plan(snapshot, length, through, skipped)
        bus.run(
          `INSERT INTO chat_windows(thread,through_id,skipped_id)
           SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM events WHERE id=? AND topic='chat.received')
           ON CONFLICT(thread) DO UPDATE SET through_id=max(through_id,excluded.through_id),
             skipped_id=max(skipped_id,excluded.skipped_id)`,
          thread,
          end,
          gap,
          event.id
        )
      } catch (error) {
        // Retry on a later turn without logging chat content or failing the reply.
        if (error.errcode !== 5) console.warn('Could not save chat history boundaries')
      }
    })
  }
  if (size >= threshold || through > (window?.through_id ?? 0)) schedule(false)
  return {
    history: entries.map(({ turn }) => turn),
    afterReply() {
      if (size < threshold) schedule(true)
    }
  }
}
