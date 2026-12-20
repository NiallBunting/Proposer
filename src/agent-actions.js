import { checkInspection, inspectWorkspace } from './workspace-tools.js'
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
        ? execution.outputPolicy(proposal.connection, proposal.call)
        : app.planCall(event, actor, proposal.call).policy,
    approvalBlocked: () => app.approvalBlocked(event),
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
      return staged
    }
  }
}
