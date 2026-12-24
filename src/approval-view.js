import { digest, isDisplay } from './policy.js'
import { disclosures } from './agents.js'
// Owner-only context. Keep the signed plan and the model's view unchanged.
export function approvalView(app, op, preview = true) {
  const { bus, files } = app
  const event = bus.one('SELECT topic,parent FROM events WHERE id=?', op.event)
  const child = event.topic === 'proposal.requested' || event.topic === 'reflection.edit'
  const turn = child ? event.parent : op.event
  const { steps, event: origin } = bus.trace(turn)
  const input = origin.parent || turn
  // Several calls can share a turn. A child proposal has its own reason on the parent.
  const proposal = steps.findLast(
    (s) => s.tool === op.call.tool && s.child === (child ? op.event : undefined) && s.reason
  )
  const view = { ...op, input, reason: op.call.reason || proposal?.reason, stale: false }
  if (op.actor === 'reflection')
    view.reason = JSON.parse(bus.one('SELECT metadata FROM events WHERE id=?', op.event).metadata).reason
  if (op.wait || op.external || op.inspection || isDisplay(op.call.tool)) return view
  if (op.sandbox === false) {
    if (app.options().sandbox) return { ...view, stale: true }
    // Only identify a watched file if its path is already visible as the destination.
    view.sameFile = !!bus.one(
      "SELECT 1 FROM quarantine WHERE event=? AND json_extract(raw,'$.path')=?",
      input,
      op.file
    )
  }
  if (!preview) return view
  if (op.removal && !files.removalCurrent(op)) return { ...view, stale: true }
  const before = files.readPlan(op)
  if (op.base !== digest(before)) return { ...view, stale: true }
  return { ...view, before }
}

export function disclosureRequests(b) {
  // Owner view only. Keep watched paths out of snapshots, and fetch the
  // actual held text only when the owner opens the individual decision.
  b.expireApprovals()
  return b
    .all("SELECT id,parent FROM events WHERE state='disclosure' ORDER BY id DESC")
    .flatMap(({ id, parent }) => {
      const { steps } = b.trace(id)
      const origin = parent || id
      const file = b.one(
        "SELECT json_extract(raw,'$.path') AS path FROM quarantine WHERE event=?",
        origin
      )?.path
      return disclosures(b, id).map(({ token, round, index, field, type, prompt, inputId, pipe }) => {
        const ask = steps.findLast((s) => s.decision === 'ask' && s.round === round)
        return {
          id,
          origin,
          file,
          token,
          round,
          index,
          field,
          type,
          prompt,
          inputId,
          pipe,
          reason: ask?.toolCall?.name === 'ask' ? undefined : ask?.reason
        }
      })
    })
}
