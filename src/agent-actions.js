import { proposeWait } from './waits.js'
import { checkInspection, inspectWorkspace } from './workspace-tools.js'
import { watchedBinding, watchedSource } from './watched-edit.js'
import { bindFile } from './jobs.js'

// The host supplies the actor and bound event. Each caller keeps its own
// eligibility, model context and role-specific write validation.
export function agentActions(live, actor, event, projects, extras) {
  const { app, execution } = live
  const scope = extras.length ? [...projects, '@extra'] : projects
  return {
    checkInspection: (name, args) => checkInspection(app, live.home, scope, name, args),
    inspect: (name, args, approved) => inspectWorkspace(app, live.home, scope, name, args, approved),
    bindFile: (id, target) => bindFile(app, id, target),
    async prepareReaderEdit(connection, { inputId, transform }, model, previous) {
      const c = live.find(connection)
      if (execution.outputPolicy(connection, { tool: 'files.edit' }) !== 'ask')
        throw Error('Edit unavailable')
      const binding = watchedBinding(app.bus, event, c, inputId)
      const {
        raw: { content }
      } = watchedSource(app.bus, event, c, live.home, binding)
      if (!content || content.length > 65536) throw Error('Unsupported file')
      const wire = await live.api.complete(
        model,
        live.vault.read(model),
        app.files.prompts.transformSystem,
        JSON.stringify({ transform, content, previous })
      )
      const draft = JSON.parse(wire)
      // The only reader-controlled value is the replacement. Bind both sides
      // of the approval to the same snapshot, including after a restart.
      if (
        typeof draft?.after !== 'string' ||
        Object.keys(draft).length !== 1 ||
        !draft.after.isWellFormed() ||
        draft.after.includes('\0') ||
        draft.after.length > 65536
      )
        throw Error('Invalid draft')
      if (draft.after === content) return null
      return { readerBinding: binding, call: { tool: 'files.edit', before: content, after: draft.after } }
    },
    // Batch preflight shares staging's argument validation, so a malformed
    // output is rejected before any consequential call. Staging and delivery
    // revalidate independently.
    validateOutput: (connectionId, call) => {
      const c = live.find(connectionId)
      if (!c) throw Error('Output disabled')
      execution.checkOutput(c, call, event, actor === 'proposer')
    },
    // Batch validation and staging share one policy decision.
    effectivePolicy: (proposal) =>
      proposal.connection
        ? execution.outputPolicy(proposal.connection, proposal.call, proposal.pipe)
        : app.planCall(event, actor, proposal.call).policy,
    approvalBlocked: () => app.approvalBlocked(event),
    waitForEvent: (args, search) => actor === 'pa' && proposeWait(app, event, args, search),
    // Single and batched calls share this execution path.
    submit: async (proposals, replacement) => {
      let staged
      try {
        staged = execution.stageProposals(event, proposals, actor, replacement)
        app.flushWrites()
      } catch (error) {
        if (!error.approvalPending) throw error
        // One owner decision per input: the action is not queued.
        return 'held'
      }
      // Allow-mode outputs are delivered only after the staging transaction commits.
      for (const entry of staged) if (entry?.policy === 'allow') await execution.deliverAllowed(entry)
      for (const entry of staged) {
        entry.status = entry.token
          ? (app.bus.one('SELECT state FROM operations WHERE token=?', entry.token)?.state ?? 'unknown')
          : 'unchanged'
      }
      return staged
    }
  }
}
