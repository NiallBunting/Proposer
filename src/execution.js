import { signature, cleanError, location } from './connection-context.js'
import { browserFailure, watchedFailure } from './tool-feedback.js'
import { available, pluginTools, searchTools } from './plugins.js'
import { watchedBinding, prepareWatchedEdit, applyWatchedEdit } from './watched-edit.js'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { lstatSync } from 'node:fs'
import { outputs, validateOutput, watchPath } from './connectors.js'
import { digest } from './policy.js'
import { revisionTarget } from './bus.js'
import { privateMailSource } from './workspace-tools.js'
import { PipeError } from './pipe.js'

export class OperationExecutor {
  constructor(live) {
    this.live = live
    this.app = live.app
    this.b = live.b
    // Interrupted reads can fail safely. A write may already have reached its destination.
    this.b.db
      .exec(`UPDATE operations SET state=CASE WHEN actor='external' AND json_extract(plan,'$.call.tool')
        IN ('calendar.query','browser.read','browser.duckduckgo','browser.brave','browser.keenable') THEN 'failed'
        ELSE 'uncertain' END WHERE state='dispatching';`)
  }

  // The decision is final once review returns. Draining the queue or continuing
  // the chat can run full model turns, so decision() and desktopDecision() wait
  // for that follow-up while a phone request must not: its view stays locked
  // until the answer arrives. The phone settles, answers, and runs followUp()
  // in the background; its view updates from its own refresh channels.
  async settle(token, approve) {
    const op = this.b.one('SELECT * FROM operations WHERE token=?', token)
    const state =
      op?.actor === 'external' ? await this.review(token, approve) : this.app.review(token, approve)
    return { op, state }
  }

  followUp({ op, state }) {
    if (!op) return null
    if (state === 'queued') return this.live.evaluate()
    if (state === 'executed') {
      if (JSON.parse(op.plan).wait) return null
      if (op.actor === 'external' && JSON.parse(op.plan).fallbackOf) {
        const { parent } = this.b.one('SELECT parent FROM events WHERE id=?', op.event)
        return this.live.continueChat(parent)
      }
      return this.live.continueChat(op.event)
    }
    return null
  }

  async decision(token, approve, { card = false } = {}) {
    const settled = await (card ? this.settleCard(token, approve) : this.settle(token, approve))
    const follow = this.followUp(settled)
    if (follow) await follow
    return settled.state
  }

  // Desktop and phone cards can be stale: an approval that expired, was
  // refreshed or was decided elsewhere closes instead of throwing.
  async settleCard(token, approve) {
    this.b.expireApprovals()
    if (!this.b.one("SELECT 1 FROM operations WHERE token=? AND state='pending'", token))
      return { op: null, state: 'closed' }
    return this.settle(token, approve)
  }

  // Attach every action to an event without an operation: the input's primary slot is
  // used only while free, so resumes and batches never stack two operations on one event.
  // Returns one entry per proposal; external outputs carry their token and connection mode.
  // Both privileged roles stage through here: single and batched calls share one path.
  stageProposals(event, proposals, actor = 'proposer', replacement) {
    const writes = []
    const taskBatch = new Map()
    const staged = []
    const stale = () => {
      throw Object.assign(Error('Proposal changed'), { approvalPending: true })
    }
    if (replacement) this.b.expireApprovals()
    this.b.transaction(() => {
      if (replacement) {
        if (proposals.length !== 1 || revisionTarget(this.b, event.id)?.token !== replacement.token) stale()
        if (
          !this.b.run(
            "UPDATE operations SET state='superseded' WHERE token=? AND state='pending' AND approved=0",
            replacement.token
          ).changes
        )
          stale()
      }
      let index = 0
      for (const { call, connection, step, readerBinding, pipe } of proposals) {
        const target =
          index === 0 && !this.b.one('SELECT 1 FROM operations WHERE event=?', event.id)
            ? event
            : this.b.publish(
                'proposal.requested',
                'proposal/' + event.id + '/' + index + '/' + randomUUID(),
                JSON.parse(event.metadata),
                event
              )
        if (call.tool === 'memory.note') call.path = call.path.replace(/\.md$/, '-' + target.id + '.md')
        if (connection)
          staged.push(
            this.stageOutput(connection, call, target, actor === 'proposer', undefined, readerBinding, pipe)
          )
        else {
          const token = this.app.submit(target, actor, call, taskBatch, pipe)
          if (token && call.tool.startsWith('workspace.')) writes.push(token)
          staged.push({ token })
        }
        if (replacement) {
          // Roll back the retirement too if validation, policy or staging changed.
          if (
            !this.b.one(
              `SELECT 1 FROM operations WHERE event=? AND state IN ('pending','evaluating')
             AND json_extract(plan,'$.policy')='ask'`,
              target.id
            )
          )
            stale()
          this.b.log(replacement.event, {
            state: 'superseded',
            token: replacement.token,
            outcome: 'Replaced by proposal #' + target.id
          })
          this.b.log(event.id, {
            actor,
            outcome: 'Revised proposal #' + replacement.event + ' as #' + target.id,
            reason: step.reason
          })
        }
        this.b.log(event.id, target === event ? step : { ...step, child: target.id })
        index++
      }
    })
    // Never execute a write until the entire model response has passed validation.
    for (const token of writes) this.app.execute(token)
    return staged
  }

  async deliverAllowed(entry) {
    entry.result = await this.review(entry.token, true)
    if (entry.result === 'executed')
      entry.resultInput = this.b.one(
        `SELECT json_extract(detail,'$.resultInput') AS id FROM trace JOIN operations USING(event)
         WHERE token=? AND json_extract(detail,'$.resultFor')=operations.event ORDER BY trace.rowid LIMIT 1`,
        entry.token
      )?.id
  }

  async proposeOutput(id, call, chatEvent = null, proposer = false) {
    const { token, policy } = this.b.transaction(() => this.stageOutput(id, call, chatEvent, proposer))
    if (policy === 'allow') return this.review(token, true)
    return 'pending'
  }

  // The connection's effective output mode. Validation and staging share it.
  outputPolicy(connectionId, call, pipe) {
    const c = this.live.find(connectionId)
    if (!c || !outputs[c.type].includes(call.tool) || !c.enabled || !available(c, call.tool)) return 'off'
    if (call.tool === 'files.edit') return c[call.tool] === 'off' ? 'off' : 'ask'
    const mode = c[call.tool] || 'ask'
    // Sending an Ask-mode file requires one decision even on Allow mailboxes.
    return pipe?.privateRead && mode === 'allow' ? 'ask' : mode
  }

  // Public searches and page reads never need another provider's key.
  browserKey(c, tool) {
    if (tool !== 'browser.' + c.provider || !c.credential) return ''
    try {
      const key = this.live.vault.read(c)
      if (typeof key === 'string' && key.trim() && !/[^\x20-\x7e]/.test(key)) return key
    } catch {
      // Keep vault exceptions and the key out of the correction loop.
    }
    return null
  }

  checkOutput(c, call, chatEvent, proposer, readerBinding) {
    validateOutput(c, call)
    if (c.type === 'browser' && this.browserKey(c, call.tool) === null)
      throw Error(
        'The saved search key is unavailable or invalid. Re-enter it or choose another permitted provider.'
      )
    if (call.tool === 'files.edit' && ((!proposer && !readerBinding) || !chatEvent))
      throw Error('Edit requires a watched file review.')
    if (c.type !== 'watcher') return
    if (call.tool === 'files.edit') {
      try {
        const watched = watchedBinding(this.b, chatEvent, c, readerBinding?.readerInput)
        if (readerBinding && readerBinding.snapshot !== watched.snapshot) throw Error('File changed.')
        prepareWatchedEdit(this.b, chatEvent, c, this.live.home, { watched, call })
        return watched
      } catch (error) {
        // The correction loop logs this same host-written rule for the owner.
        throw Error(watchedFailure(error).error)
      }
    }
    let available
    try {
      const { path, folder } = watchPath(c, this.live.home)
      available = folder && !lstatSync(join(path, call.name), { throwIfNoEntry: false })
    } catch {
      // Never forward filesystem exceptions or private paths to the model.
    }
    if (!available) throw Error('Use a watched folder and a new name that does not already exist.')
  }

  stageOutput(id, call, chatEvent, proposer, fallbackOf, readerBinding, pipe) {
    const c = this.live.find(id)
    if (!c || !outputs[c.type].includes(call.tool) || !c.enabled) throw Error('Output disabled')
    if (this.live.busy.has(id)) throw Error('Connection busy. Try again shortly.')
    // Every privileged role obeys the same per-connection mode.
    const policy = this.outputPolicy(id, call, pipe)
    if (policy === 'off') throw Error('Output is off for this connection')
    const watched = this.checkOutput(c, call, chatEvent, proposer, readerBinding)
    const origin = proposer ? JSON.parse(chatEvent.metadata) : null
    const e =
      chatEvent || this.b.publish('output.requested', randomUUID(), { connection: c.name, tool: call.tool })
    // At most one owner decision per input; outputs join the same queue.
    if (policy === 'ask' && this.app.approvalBlocked(e))
      throw Object.assign(Error('Approval already pending for this input'), {
        approvalPending: true
      })
    let mailScope
    let plannedCall = call
    if (pipe?.privateRead) {
      if (call.tool !== 'email.send' || call.body !== '') throw Error('Invalid private mail request')
      try {
        const { body, scope } = privateMailSource(this.app, this.live.home, pipe.privateRead)
        plannedCall = { ...call, body }
        validateOutput(c, plannedCall)
        mailScope = signature(scope)
      } catch {
        throw new PipeError(
          'Cannot prepare the complete file for email. Check read access and the 65536 character limit.'
        )
      }
    }
    this.b.run("UPDATE events SET state='done' WHERE id=?", e.id)
    const plan = JSON.stringify({
      external: true,
      mailScope,
      pipe,
      watched,
      fallbackOf,
      policy,
      ...(proposer
        ? {
            source: origin,
            project: this.live.find(origin.connection)?.project || this.app.options().fallback
          }
        : chatEvent
          ? { pa: true }
          : {}),
      event: e.id,
      call: plannedCall,
      connection: id,
      destination: location(c),
      binding: signature(c),
      uid: randomUUID()
    })
    const token = digest(plan)
    this.b.run("INSERT INTO operations VALUES(?,?,'external',?,'pending',0)", token, e.id, plan)
    this.b.log(e.id, {
      selected: readerBinding ? { tool: call.tool, inputId: watched.input } : call,
      gate: 'proposal',
      policy,
      destination: location(c)
    })
    return { token, policy }
  }
  // Owner-only recovery. A renderer can name an operation, never supply a URL or page text.
  failedSearch(token) {
    const row = this.b.one(
      `SELECT event, plan FROM operations WHERE token=? AND approved=1
      AND actor='external' AND state IN ('failed','uncertain')`,
      token
    )
    if (!row || digest(row.plan) !== token) throw Error('Search no longer available.')
    const plan = JSON.parse(row.plan)
    const c = this.live.find(plan.connection)
    if (
      plan.call.tool !== 'browser.duckduckgo' ||
      this.outputPolicy(plan.connection, plan.call) === 'off' ||
      signature(c) !== plan.binding ||
      plan.event !== row.event
    )
      throw Error('Browser settings changed. Request a new search.')
    validateOutput(c, plan.call)
    return { c, query: plan.call.query, event: row.event }
  }

  saveSearchPage(token, body) {
    const { c, event } = this.failedSearch(token)
    if (typeof body !== 'string' || !body.trim() || body.length > 65536) throw Error('Invalid page text.')
    return this.b.transaction(() => {
      const id = this.app.ingest(c, { body, change: 'result' }, false)
      this.b.run("UPDATE events SET state='done' WHERE id=?", id)
      this.b.log(event, {
        actor: 'owner',
        tool: 'browser.duckduckgo',
        resultInput: id,
        outcome: 'Browser text saved as input #' + id
      })
      return id
    })
  }

  // Only the host can attach a fallback. Keep the original operation and its decision intact.
  async searchFallback(plan, event) {
    const c = this.live.find(plan.connection)
    if (!c || signature(c) !== plan.binding || plan.fallbackOf) return 'failed'
    if (plan.source && !this.app.inScope({ ...plan.source, call: { project: plan.project } }, 'proposer'))
      return 'failed'
    // An Allow call in a batch cannot introduce an unplanned approval.
    const modes = plan.policy === 'ask' ? ['allow', 'ask'] : ['allow']
    const tool = modes.flatMap((mode) =>
      searchTools.filter(
        (tool) =>
          tool !== plan.call.tool &&
          this.outputPolicy(c.id, { tool }) === mode &&
          this.browserKey(c, tool) !== null
      )
    )[0]
    if (!tool) return 'failed'
    const b = this.b
    const parent = b.one(
      'SELECT * FROM events WHERE id=?',
      event.topic === 'proposal.requested' ? event.parent : plan.event
    )
    if (!parent || parent.hops >= 4 || (this.app.approvalBlocked(parent) && c[tool] !== 'allow'))
      return 'failed'
    const entry = b.transaction(() => {
      const target = b.publish('proposal.requested', randomUUID(), JSON.parse(parent.metadata), parent)
      const call = { tool, query: plan.call.query }
      const staged = this.stageOutput(c.id, call, target, !!plan.source, plan.event, undefined, plan.pipe)
      b.log(parent.id, {
        child: target.id,
        tool,
        outcome: 'Fallback · ' + pluginTools[tool].label,
        policy: staged.policy
      })
      return staged
    })
    return entry.policy === 'ask' ? 'pending' : this.review(entry.token, true)
  }

  async review(token, approve) {
    this.b.expireApprovals()
    const b = this.b
    const op = b.one("SELECT * FROM operations WHERE token=? AND actor='external' AND state='pending'", token)
    if (!op || typeof approve !== 'boolean' || digest(op.plan) !== token) throw Error('Invalid approval')
    const plan = JSON.parse(op.plan),
      c = this.live.find(plan.connection)
    const finish = (state, body, failure) =>
      b.transaction(() => {
        b.run('UPDATE operations SET state=? WHERE token=?', state, token)
        if (state === 'executed' && c.type === 'watcher' && body?.target)
          this.live.sources.recordFileWrite(body)
        if (state === 'executed' && pluginTools[plan.call.tool]?.result === 'input') {
          if (typeof body !== 'string' || body.length > 65536) throw Error('Invalid plugin result')
          // Results belong to the caller. Only independent triggers start a new review.
          const inputId = this.app.ingest(c, { body, change: 'result' }, false)
          b.run("UPDATE events SET state='done' WHERE id=?", inputId)
          const result = {
            resultFor: plan.fallbackOf || op.event,
            resultInput: inputId,
            outcome: 'Result saved as input #' + inputId,
            tool: plan.call.tool
          }
          b.log(op.event, result)
          if (event.topic === 'proposal.requested') b.log(event.parent, result)
          if (plan.fallbackOf && plan.fallbackOf !== event.parent) b.log(plan.fallbackOf, result)
        }
        b.log(op.event, { state, token, ...failure })
        return state
      })
    if (!approve) return finish('rejected')
    const event = b.one('SELECT metadata,parent,topic FROM events WHERE id=?', op.event)
    const model = JSON.parse(event.metadata).model
    if (
      (plan.source && !this.app.inScope({ ...plan.source, call: { project: plan.project } }, 'proposer')) ||
      (plan.pa && (!this.app.options().chat || (model && !this.app.modelActive(model)))) ||
      !c ||
      this.outputPolicy(c.id, plan.call) === 'off' ||
      signature(c) !== plan.binding
    )
      return finish('blocked')
    if (plan.pipe?.privateRead) {
      try {
        const { body, scope } = privateMailSource(this.app, this.live.home, plan.pipe.privateRead)
        if (signature(scope) !== plan.mailScope || body !== plan.call.body) return finish('blocked')
      } catch {
        return finish('blocked')
      }
    }
    if (this.live.busy.has(c.id)) throw Error('Connection busy. Try again shortly.')
    if (
      !b.run("UPDATE operations SET state='dispatching',approved=1 WHERE token=? AND state='pending'", token)
        .changes
    )
      throw Error('Already processed')
    this.live.busy.add(c.id)
    try {
      b.log(op.event, {
        gate: 'execution',
        actor: plan.policy === 'ask' ? 'owner' : 'policy',
        state: 'dispatching'
      })
      validateOutput(c, plan.call)
      if (plan.call.tool === 'files.edit') {
        let write
        try {
          write = applyWatchedEdit(b, { ...event, id: op.event }, c, this.live.home, plan)
        } catch (error) {
          return finish('failed', undefined, watchedFailure(error))
        }
        return finish('executed', write)
      }
      const secret = c.type === 'browser' ? this.browserKey(c, plan.call.tool) : this.live.vault.read(c)
      if (secret === null) throw Error('Search key unavailable')
      const result = await this.live.api.deliver(c, secret, this.live.home, plan.call, plan.uid)
      return finish('executed', result)
    } catch (error) {
      if (plan.call.tool === 'calendar.query')
        return finish('failed', undefined, {
          executionFeedback:
            'Calendar query failed. Check the connection or try a shorter range. Availability is unknown.'
        })
      const reason = cleanError(error)
      if (c.type === 'browser') {
        const search = searchTools.includes(plan.call.tool)
        const guidance = browserFailure(error, reason)
        const outcome = (search ? 'Search failed' : 'Page read failed') + ' — ' + guidance
        finish('failed', undefined, {
          error: guidance,
          outcome,
          executionFeedback: plan.call.tool + ': ' + outcome
        })
        if (!search || plan.fallbackOf) return 'failed'
      } else {
        b.log(op.event, { error: reason })
        return finish(c.type === 'watcher' ? 'failed' : 'uncertain')
      }
    } finally {
      this.live.busy.delete(c.id)
    }
    return this.searchFallback(plan, event)
  }
}
