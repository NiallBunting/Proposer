import { activeModels } from './models.js'
import { taskJobs } from './jobs.js'
import { route } from './routing.js'
import { dream } from './dream.js'
import { localTurn } from './assistant.js'
import { randomUUID } from 'node:crypto'
import { settings, attached } from './settings.js'
import { join } from 'node:path'
import { Bus } from './bus.js'
import { Workspace } from './workspace.js'
import { metadata, reader, propose } from './mail.js'
import { interrogate } from './guard.js'
import { decide, digest, mode, readerOptions } from './policy.js'

export class App {
  constructor(root) {
    this.files = new Workspace(root)
    this.bus = new Bus(join(root, 'journal.sqlite'))
  }

  options() {
    return settings(this.files.policy(), this.files.projects())
  }

  receive(mail) {
    const opts = this.options()
    if (!opts.email) throw Error('Email input disabled')
    const b = this.bus
    const meta = metadata(b.one('SELECT key FROM secrets').key, mail)
    if (!opts.sender) delete meta.sender
    return b.transaction(() => {
      const event = b.publish('email.received', 'mail/' + digest(mail.id), meta)
      if (event.topic === 'expired') return event.id
      const raw = JSON.stringify({ id: mail.id, from: mail.from, body: mail.body })
      b.run('INSERT OR IGNORE INTO quarantine(event,raw) VALUES(?,?)', event.id, raw)
      if (b.one('SELECT raw FROM quarantine WHERE event=?', event.id).raw !== raw)
        throw Error('message ID reused with different content')
      return event.id
    })
  }

  // The caller commits this input and its source cursor together.
  ingest(c, record, historical) {
    const b = this.bus
    const source = c.type
    const meta = {
      source,
      connection: c.id,
      name: c.name,
      description: c.description,
      change: record.change,
      historical,
      revision: digest(JSON.stringify(c))
    }
    if (source === 'mail' && this.options().sender) {
      try {
        meta.sender = metadata(b.one('SELECT key FROM secrets').key, {
          id: 'live',
          from: record.from,
          body: record.body
        }).sender
      } catch {
        meta.sender = 'unknown'
      }
    }
    const origin =
      source === 'mail'
        ? digest(JSON.stringify([c.id, c.host, c.port, c.user, c.mailbox, record.key]))
        : randomUUID()
    const event = b.publish(
      { mail: 'email.received', calendar: 'calendar.changed', watcher: 'file.changed' }[source],
      source + '/' + origin,
      meta
    )
    if (event.topic !== 'expired')
      b.run('INSERT OR IGNORE INTO quarantine(event,raw) VALUES(?,?)', event.id, JSON.stringify(record))
    return event.id
  }

  modelActive(signature) {
    const { chat } = activeModels(this.files.connections())
    return !!chat?.workspace && digest(JSON.stringify(chat)) === signature
  }

  inScope(plan, actor) {
    if (plan.call.tool === 'schedules.create' && !this.files.projects().includes(plan.call.target))
      return false
    if (actor === 'scheduler')
      return taskJobs(this.files).some(
        (job) =>
          job.enabled &&
          digest(JSON.stringify(job)) === plan.jobRevision &&
          job.target === plan.call.project &&
          job.title === plan.call.title
      )
    if (actor === 'pa' && plan.paModel && !this.modelActive(plan.paModel)) return false
    if (
      actor === 'dream' &&
      ['assimilation', 'reflection'].includes(plan.call.job) &&
      !this.options().dreamChats
    )
      return false
    const config = this.options()
    if (!plan.connection) return attached(config, actor, plan.call.project)
    const c = this.files.connections().find((x) => x.id === plan.connection)
    return (
      actor === 'proposer' &&
      c?.enabled &&
      (c.type !== 'mail' || config.email) &&
      (!c.project || c.project === plan.call.project) &&
      digest(JSON.stringify(c)) === plan.revision
    )
  }

  thread({ id, title, project = '', archived = false }) {
    if (
      typeof title !== 'string' ||
      !title.trim() ||
      title.length > 100 ||
      typeof archived !== 'boolean' ||
      (project && !this.files.projects().includes(project))
    )
      throw Error('Invalid chat settings')
    if (id) {
      if (
        !this.bus.run(
          'UPDATE threads SET title=?,project=?,archived=? WHERE id=?',
          title.trim(),
          project,
          Number(archived),
          id
        ).changes
      )
        throw Error('Unknown chat')
    } else {
      id = randomUUID()
      this.bus.run('INSERT INTO threads(id,title,project) VALUES(?,?,?)', id, title.trim(), project)
    }
    return id
  }

  chat(text, thread = 'main', model = null, round = 0, previous = null) {
    if (!this.options().chat || typeof text !== 'string' || (!round && !text.trim()) || text.length > 8000)
      throw Error('Chat disabled or message invalid')
    const row = this.bus.one('SELECT * FROM threads WHERE id=? AND archived=0', thread)
    if (!row) throw Error('Unknown or archived chat')
    return this.bus.transaction(() => {
      const e = this.bus.publish('chat.received', previous ? 'continue/' + previous : randomUUID(), {
        text,
        thread,
        project: row.project,
        model,
        round,
        previous
      })
      if (model) this.bus.run("UPDATE events SET state='done' WHERE id=?", e.id)
      if (row.title === 'New chat' && text)
        this.bus.run('UPDATE threads SET title=? WHERE id=?', text.trim().split('\n')[0].slice(0, 50), thread)
      return e.id
    })
  }

  tick(now = new Date(), manual = false) {
    const day = now.toISOString().slice(0, 10)
    return this.bus.publish('review.due', manual ? randomUUID() : 'review/' + day, { day, manual }).id
  }

  process(event) {
    const b = this.bus
    const config = this.options()
    const meta = JSON.parse(event.metadata)
    const scope = {
      'calendar.changed': 'projects.create_task',
      'file.changed': 'projects.create_task',
      'email.received': 'projects.create_task',
      'review.due': 'projects.summarise',
      'chat.received': 'projects.add_task'
    }[event.topic]
    const outputs = mode(config, scope) === 'off' ? [] : [scope]
    let actor, call
    if (scope === 'projects.create_task') {
      const c = this.files.connections().find((x) => x.id === meta.connection)
      actor = 'proposer'
      b.log(event.id, {
        reader: 'Local keyword reader',
        actor: 'reader',
        tainted: true,
        context: meta.description
      })
      if (!this.inScope({ ...meta, call: { project: c?.project || config.fallback } }, actor))
        return b.log(event.id, { outcome: 'Input disabled or connection changed' })
      const raw = JSON.parse(b.one('SELECT raw FROM quarantine WHERE event=?', event.id).raw)
      const sourceText =
        event.topic === 'file.changed'
          ? 'file ' + raw.body
          : event.topic === 'calendar.changed'
            ? 'event ' + raw.body
            : raw.body
      let hint
      const request = interrogate(reader(sourceText), (step, rejected) => {
        b.log(event.id, { ...step, actor: 'reader', tainted: true, gate: 'answer' })
        if (!step.valid) b.run('UPDATE quarantine SET rejected=? WHERE event=?', rejected, event.id)
      })
      const ask = (q) => {
        const allowed = readerOptions(q, hint, this.options())
        b.log(event.id, {
          actor: 'proposer',
          outcome: q.prompt || (q.id === 'topic' ? 'Request a topic' : 'Offer review or skip'),
          candidate: q.candidates?.review
        })
        b.log(event.id, { gate: 'request', outcome: 'Allowed answers · ' + q.id, allowed })
        // Keep concrete calls on the host. The reader only receives the question and its domain.
        const answer = request({ id: q.id, type: q.type, prompt: q.prompt, options: allowed, allowed })
        if (q.id === 'topic') hint = answer
        return answer
      }
      call = propose(
        meta,
        {
          outputs,
          route: (hint, kind) => {
            const choice = route(this.files, c, hint, config.fallback, kind)
            b.log(event.id, {
              actor: 'proposer',
              ...choice,
              outcome: 'Route to ' + choice.project + ' · ' + choice.reason
            })
            return choice.project
          }
        },
        ask
      )
    } else if (event.topic === 'task.due') {
      actor = 'scheduler'
      call = { tool: 'projects.add_task', project: meta.job.target, title: meta.job.title }
      if (!this.inScope({ call, jobRevision: digest(JSON.stringify(meta.job)) }, actor))
        return b.log(event.id, { outcome: 'Schedule changed' })
    } else if (event.topic === 'review.due') {
      actor = 'dream'
      if (config.dream && outputs.includes(scope))
        call = { tool: scope, project: config.dream, open: this.files.tasks(config.dream).length }
    } else if (event.topic === 'chat.received') {
      actor = 'pa'
      if (config.chat) call = localTurn(this, event, meta)
    } else if (event.topic === 'dream.run') {
      actor = 'dream'
      call = dream(this, event, meta.name)
    } else throw Error('unknown topic')
    if (!call) {
      if (actor === 'proposer') b.log(event.id, { actor, outcome: 'abstained', outputs })
      return
    }
    this.submit(event, actor, call)
  }

  submit(event, actor, call) {
    const b = this.bus
    const meta = JSON.parse(event.metadata)
    const config = this.options()
    const mode = decide(config, actor, call)
    const policy = mode === 'allow' && (meta.historical || (actor === 'pa' && meta.model)) ? 'ask' : mode
    b.log(event.id, { actor, selected: call, policy, gate: 'proposal' })
    if (policy === 'off') return
    const change = this.files.plan(call, event.id)
    if (this.files.read(change.file, call.project) === change.after) {
      b.log(event.id, { outcome: 'unchanged' })
      return
    }
    if (actor === 'scheduler') change.jobRevision = digest(JSON.stringify(meta.job))
    if (actor === 'pa' && meta.model) change.paModel = meta.model
    if (meta.connection) Object.assign(change, { connection: meta.connection, revision: meta.revision })
    const model = actor === 'proposer' && activeModels(this.files.connections()).review
    if (model) change.model = digest(JSON.stringify(model))
    const plan = JSON.stringify(change)
    const token = digest(plan)
    const state = model ? 'evaluating' : policy === 'allow' && !meta.historical ? 'authorised' : 'pending'
    b.run(
      'INSERT INTO operations(token,event,actor,plan,state) VALUES(?,?,?,?,?)',
      token,
      event.id,
      actor,
      plan,
      state
    )
    b.log(event.id, { token, state })
  }

  drain() {
    const b = this.bus
    while (
      b.transaction(() => {
        const event = b.one("SELECT * FROM events WHERE state='queued' ORDER BY id LIMIT 1")
        if (!event) return false
        b.run('UPDATE events SET attempts=attempts+1 WHERE id=?', event.id)
        try {
          this.process(event)
          b.run("UPDATE events SET state='done' WHERE id=?", event.id)
        } catch (error) {
          // Never retry interrogation after a malformed answer or emit adapter errors.
          const invalid = error.message === 'invalid reader response'
          const questioned = b.one(
            "SELECT 1 FROM trace WHERE event=? AND json_type(detail,'$.question') IS NOT NULL",
            event.id
          )
          const state = invalid || questioned || event.attempts >= 2 ? 'failed' : 'queued'
          b.log(event.id, { state, error: invalid ? error.message : 'processing failed' })
          b.run('UPDATE events SET state=? WHERE id=?', state, event.id)
        }
        return true
      })
    ) {
      // Finish auto-authorised appends before planning the next event.
      this.flushWrites()
    }
    this.flushWrites()
  }

  flushWrites() {
    const b = this.bus
    for (const { token } of b.all("SELECT token FROM operations WHERE state IN ('authorised','writing')"))
      this.execute(token)
  }

  // Only the owner endpoint creates these pre-authorised edits. The plan
  // uses the same durable write journal and base check as agent operations.
  save(id, file, base, after) {
    if (typeof after !== 'string' || after.length > 500000) throw Error('File too large')
    const b = this.bus
    const token = b.transaction(() => {
      const before = this.files.read(file, id)
      if (before !== base) throw Error('File changed. Reload before saving.')
      if (before === after && this.files.exists(file, id)) return
      const event = b.publish('owner.edit', randomUUID(), { project: id, file })
      b.run("UPDATE events SET state='done' WHERE id=?", event.id)
      const plan = JSON.stringify({
        event: event.id,
        call: { project: id, tool: 'owner.edit' },
        file,
        base: digest(before),
        after
      })
      const token = digest(plan)
      b.run("INSERT INTO operations VALUES(?,?,'owner',?,'authorised',1)", token, event.id, plan)
      b.log(event.id, { actor: 'owner', state: 'authorised', token })
      return token
    })
    if (token && this.execute(token) !== 'executed') throw Error('Edit conflicted with another change')
  }

  refreshProposal(token) {
    return this.bus.transaction(() => {
      const row = this.bus.one("SELECT * FROM operations WHERE token=? AND state='pending'", token)
      if (!row || digest(row.plan) !== token || !['proposer', 'pa', 'dream', 'scheduler'].includes(row.actor))
        throw Error('Invalid request')
      const plan = JSON.parse(row.plan)
      if (!this.inScope(plan, row.actor) || decide(this.options(), row.actor, plan.call) === 'off')
        throw Error('Request no longer enabled')
      if (plan.call.tool === 'memory.maintain')
        throw Error('Reject this stale memory proposal and run the job again.')
      if (row.actor === 'dream') plan.call.open = this.files.tasks(plan.call.project).length
      const next = JSON.stringify({ ...plan, ...this.files.plan(plan.call, row.event) })
      const id = digest(next)
      this.bus.run('UPDATE operations SET plan=?,token=?,approved=0 WHERE token=?', next, id, token)
      this.bus.log(row.event, { state: 'refreshed', token: id, selected: plan.call })
      return { token: id, actor: row.actor, ...JSON.parse(next) }
    })
  }

  pending() {
    return this.bus
      .all("SELECT * FROM operations WHERE state='pending' ORDER BY event")
      .map((row) => ({ token: row.token, actor: row.actor, ...JSON.parse(row.plan) }))
  }

  review(token, approve) {
    const b = this.bus
    const state = b.transaction(() => {
      const op = b.one("SELECT * FROM operations WHERE token=? AND state='pending'", token)
      if (!op || op.actor === 'external' || digest(op.plan) !== token || typeof approve !== 'boolean')
        throw Error('invalid approval')
      const state = approve ? 'authorised' : 'rejected'
      b.run('UPDATE operations SET state=?,approved=? WHERE token=?', state, Number(approve), token)
      b.log(op.event, { actor: 'owner', state, token })
      return state
    })
    return approve ? this.execute(token) : state
  }

  execute(token) {
    const b = this.bus
    // Commit intent separately. After a crash only a writing operation may
    // recognise its exact post-image as an already completed rename.
    const phase = () =>
      b.transaction(() => {
        const op = b.one('SELECT * FROM operations WHERE token=?', token)
        if (!op || !['authorised', 'writing'].includes(op.state)) return op?.state
        if (digest(op.plan) !== token) throw Error('operation integrity failure')
        const plan = JSON.parse(op.plan)
        const event = b.one('SELECT * FROM events WHERE id=?', op.event)
        const transition = (state) => {
          b.run('UPDATE operations SET state=? WHERE token=?', state, token)
          b.log(op.event, { state, token })
          return state
        }
        if (plan.event !== event.id) throw Error('event mismatch')
        const project = plan.call.project
        const current = this.files.read(plan.file, project)
        const recovered =
          op.state === 'writing' && current === plan.after && this.files.exists(plan.file, project)
        if (!recovered) {
          const owner = op.actor === 'owner' && event.topic === 'owner.edit' && op.approved
          const config = this.options()
          if (!owner && !this.inScope(plan, op.actor)) {
            b.log(event.id, { gate: 'execution', outcome: 'Scope changed · blocked' })
            return transition('blocked')
          }
          const policy = owner ? 'allow' : decide(config, op.actor, plan.call)
          if (op.state === 'authorised' && !owner)
            b.log(event.id, {
              gate: 'execution',
              outcome: 'Recheck permission · ' + policy,
              approved: !!op.approved
            })
          if (policy === 'off') return transition('blocked')
          if (policy === 'ask' && !op.approved) {
            b.run('DELETE FROM versions WHERE event=?', event.id)
            return transition('pending')
          }
          if (
            owner
              ? digest(current) !== plan.base
              : JSON.stringify({ ...plan, ...this.files.plan(plan.call, event.id) }) !== op.plan
          )
            return transition('conflict')
          if (op.state === 'authorised') {
            b.run(
              'INSERT INTO versions(event,file,actor,before,after) VALUES(?,?,?,?,?)',
              event.id,
              plan.file,
              op.actor,
              current,
              plan.after
            )
            return transition('writing')
          }
          this.files.install(plan)
        }
        b.publish(
          project.startsWith('@') ? 'workspace.changed' : 'project.changed',
          'change/' + token,
          { project, file: plan.file, token },
          event
        )
        return transition('executed')
      })
    const state = phase()
    return state === 'writing' ? phase() : state
  }
}
