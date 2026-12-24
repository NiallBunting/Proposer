import { sourceThread } from './phone-history.js'
import { editDiff, diffHighlights } from './diff-highlight.js'
import { disclosureRequests, approvalView } from './approval-view.js'
import { describeApproval, describeDisclosure, pipeLabel, pipeLines } from './approval-labels.js'
import { isRoleAddress, updateContact } from './contacts.js'
import { disclosures, disclose } from './agents.js'
import { digest } from './policy.js'

// Only the Mac maps the opaque request reference back to a current approval.
// A replacement, refresh or new reader round must never inherit a tap.
export function phoneApprovals(app) {
  const { bus } = app
  const rows = app.pending().map((op) => ({
    event: op.event,
    ref: digest('operation/' + op.token),
    op
  }))
  for (const item of disclosureRequests(bus))
    rows.push({ event: item.id, ref: digest('sharing/' + item.token), item })
  for (const contact of bus.all('SELECT event,address,domain FROM contact_requests'))
    rows.push({ event: contact.event, ref: digest('sender/' + JSON.stringify(contact)), contact })
  return rows.sort((a, b) => b.event - a.event)
}

function context(bus, id) {
  const event = bus.one('SELECT id,topic,metadata FROM events WHERE id=?', id)
  event.metadata = JSON.parse(event.metadata)
  return {
    events: [event],
    threads: bus.all('SELECT id,title FROM threads'),
    name: (id) => ({ '@memory': 'Personal memory', '@config': 'Settings' })[id] || id
  }
}

function pipeInfo(info, detail) {
  if (!info.pipe) return {}
  return { pipeLabel, ...(detail && { pipeSteps: pipeLines(info.pipe) }) }
}

export function phoneSummary(app, row, detail = false) {
  const { bus } = app
  const { event, ref, contact, item, op } = row
  if (contact) {
    const { address, domain } = contact
    const role = isRoleAddress(address)
    return {
      event,
      ref,
      title: 'Share sender information with Proposer',
      input: event,
      chat: sourceThread(bus, event),
      trigger: 'Incoming email · #' + event,
      reason: 'The sender is masked until you grant access.',
      ...(detail && {
        content:
          'From ' +
          address +
          '\n\nApplies across all mailboxes. Senders can be forged. Both options reveal the domain and clear other requests for this domain.',
        choices: [
          role
            ? { action: 'domain', label: 'Share domain ' + domain }
            : { action: 'both', label: 'Share ' + address + ' and its domain' },
          { action: 'all', label: 'Share all addresses at ' + domain }
        ]
      })
    }
  }
  if (item) {
    const info = describeDisclosure(item, context(bus, item.origin))
    const summary = {
      event,
      ref,
      ...pipeInfo(info, detail),
      title: info.request,
      trigger: info.trigger,
      reason: info.reason,
      input: item.inputId || item.origin,
      chat: info.source.topic === 'chat.received' ? info.thread?.id : sourceThread(bus, item.origin)
    }
    if (!detail) return summary
    const answer = disclosures(bus, event).find((d) => d.token === item.token)
    return {
      ...summary,
      destination: answer.destination,
      content: answer.excerpt,
      explanation:
        answer.inputId && (answer.canSummarize || answer.type === 'summary')
          ? 'Share this unverified text. The same models can reuse it in future searches.'
          : 'Share this unverified text for this review only.'
    }
  }
  const plan = approvalView(app, op, detail)
  const info = describeApproval(plan, context(bus, plan.input))
  const summary = {
    event,
    ref,
    ...pipeInfo(info, detail),
    title: info.request,
    trigger: info.trigger,
    reason: info.reason,
    input: plan.input,
    chat: info.source.topic === 'chat.received' ? info.thread?.id : sourceThread(bus, plan.input)
  }
  if (!detail) return summary
  const result = { ...summary, title: info.title, destination: info.destination, stale: plan.stale }
  if (plan.stale) return result
  // Show only the proposed excerpt. Do not read or match against the private file.
  const excerpt = plan.call.tool === 'files.edit'
  const { before, after } = excerpt ? plan.call : plan
  if (excerpt) {
    result.excerpt = true
    result.explanation = 'Replace the matched text in the original watched file.'
    result.content = JSON.stringify(plan.call, null, 2)
  }
  if (before === undefined)
    return {
      ...result,
      content: JSON.stringify(plan.call, null, 2),
      explanation: plan.pipe?.privateRead
        ? 'Approving sends this file as the email body. This read stays private from the agent.'
        : plan.inspection
          ? 'The model will receive the result of this tool call.'
          : 'Exact request'
    }
  const preview = editDiff(before, after, { excerpt, phone: true })
  if (!preview) return { ...result, before, after }
  return { ...result, ...preview, highlights: diffHighlights(preview.diff) }
}

export async function phoneDecision(live, request, originals) {
  const { app } = live
  const { ref, action } = request
  const row = phoneApprovals(app).find((r) => r.ref === ref)
  if (!row) return { closed: true }
  if (row.op?.watched?.readerInput && !originals) throw Error('Original input access required for this edit')
  if (request.op === 'preview') return { preview: phoneSummary(app, row, true) }
  const approve = action === 'approve'
  if (row.contact) {
    const allow = isRoleAddress(row.contact.address) ? 'domain' : 'both'
    if (![allow, 'all', 'reject'].includes(action)) throw Error('Invalid sender decision')
    updateContact(app.bus, { event: row.event, action: action === 'reject' ? 'decline' : action })
    return { decision: action === 'reject' ? 'rejected' : 'shared' }
  }
  if (!approve && action !== 'reject') throw Error('Invalid decision')
  if (row.item) {
    disclose(app.bus, { id: row.event, token: row.item.token, approve })
    // Resume in the background: resuming can run model turns, and the phone
    // stays locked on "Sending decision" until this request answers.
    live.evaluate().catch((error) => console.error('Approval follow-up failed', error))
    return { decision: approve ? 'shared' : 'rejected' }
  }
  if (approve && approvalView(app, row.op).stale) return { decision: 'stale' }
  const settled = await live.settleCard(row.op.token, approve)
  live.followUp(settled)?.catch((error) => console.error('Approval follow-up failed', error))
  return { decision: settled.state }
}
