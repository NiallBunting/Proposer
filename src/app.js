import { armWait } from './waits.js'
import { displayOrigin } from './displays.js'
import { verifyViews } from './widgets.js'
import { requestContact } from './contacts.js'
import { activeModels } from './models.js'
import { taskJobs, currentWatcher, bindFile } from './jobs.js'
import { route } from './routing.js'
import { dream, dreamLimits, dreamTrigger, recordDream } from './dream.js'
import { localTurn } from './assistant.js'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { settings, attached } from './settings.js'
import { join } from 'node:path'
import { Bus, usedTurns, pendingApproval } from './bus.js'
import { bundled, defaultFiles } from './defaults.js'
import { loadPrompts } from './prompts.js'
import { Workspace } from './workspace.js'
import { metadata, reader, propose, memoryNote } from './mail.js'
import { interrogate } from './guard.js'
import { decide, digest, isDisplay, isDreamerFile, mode, readerOptions, tools } from './policy.js'

// PA and Proposer share workspace permissions. Historical inputs still require review.
const demote = (policy, meta, actor, tool) =>
  policy === 'allow' &&
  (meta.historical ||
    (actor === 'pa' && meta.model && tool !== 'projects.create_task' && !tool.startsWith('workspace.')))
    ? 'ask'
    : policy

// A chat that was opened but never written to is a draft: removing it loses
// nothing. This predicate guards every removal, so a stale view can never
// drop a chat with history and the built-in chat is never a draft.
const draftChat = `id!='main' AND archived=0 AND title='New chat' AND NOT EXISTS(
  SELECT 1 FROM events WHERE events.topic='chat.received'
    AND coalesce(json_extract(events.metadata,'$.thread'),'main')=threads.id)`

export class App {
  constructor(root) {
    this.files = new Workspace(root)
    this.migrateDreamerWorkspace()
    const base = this.files.read('policy.json', '@config')
    const policy = JSON.parse(base)
    const source = defaultFiles(root, policy.dreamerPrompt)
    this.files.prompts = loadPrompts(source)
    this.bus = new Bus(join(root, 'journal.sqlite'))
    // Only migrate exact shipped templates. Version each change like any other edit.
    const previous = {
      reflect: [
        '7f670d1ee6718013e50dc6a4f8920e85ebc9ac660fd759a6c6ccfb88fbea8ffd',
        'f3e0291da333eb34d5e22b36b3b78874896f62933017d0ac19241bacf5fa7531',
        '4dd03db9d4ecf783099d98d28105a612188be9b861538d7851ec2b06af16bf30',
        '2c68a670089cf68a8e2fe47209b808a0399b93e5e1c47f9c55f6be65d63c96ca'
      ],
      pa_agent: [
        '50edc331b4d18803bf5dc5a241c8e2f6622c5bce075d150a3aa18cd249033008',
        '54e0e8dc4f91175c7ca1d08e204f0e602a29bf7f9c31c958bb85fab4aac47a28'
      ],
      shared_rules: [
        '71af7d1f4fefdbee6324895ff82c5e103033eb0937d0021411a5869d8eea56cf',
        '69f4fcd0c52918f50164d2eed17358b962ef967d2ef0866d4edbfa82c7a180cb'
      ],
      worker_rules: [
        'edf4074894d0249e50d3fe124e3038b5c35c43a43bd52d457a1cfd111e1a3458',
        '5feb76460e92c15fdbf6c16e562c844cd74341cf9131adedab7b77067db6a4bf'
      ]
    }
    let upgraded = false
    for (const [name, hashes] of Object.entries(previous)) {
      const before = source(name)
      if (hashes.includes(digest(before))) {
        upgraded = true
        this.save(name === 'reflect' ? '@config' : '@prompts', name + '.md', before, bundled(name))
      }
    }
    if (upgraded) this.files.prompts = loadPrompts(source)
    if (
      Object.hasOwn(policy, 'dreamerPrompt') &&
      policy.dreamerPrompt === this.files.prompts.defaultPersona
    ) {
      delete policy.dreamerPrompt
      this.save('@config', 'policy.json', base, JSON.stringify(policy, null, 2) + '\n')
    }
  }

  // One-time move of the former hidden Dreamer workspace into @memory/dreamer/. The
  // The old setting seeds the persona file. Notes and sessions keep their relative layout.
  migrateDreamerWorkspace() {
    const from = join(this.files.root, 'dreamer')
    if (!lstatSync(from, { throwIfNoEntry: false })?.isDirectory()) return
    const config = this.files.policy()
    const persona = join(from, 'AGENT.md')
    if (!Object.hasOwn(config, 'dreamerPrompt') && existsSync(persona))
      writeFileSync(
        this.files.config,
        JSON.stringify({ ...config, dreamerPrompt: readFileSync(persona, 'utf8') }, null, 2) + '\n'
      )
    const to = join(this.files.root, 'memory', 'dreamer')
    mkdirSync(to, { recursive: true, mode: 0o700 })
    const walk = (dir, prefix) => {
      for (const name of readdirSync(dir)) {
        if (prefix === '' && name === 'AGENT.md') continue
        const source = join(dir, name)
        const target = join(to, prefix, name)
        if (lstatSync(source).isDirectory()) {
          mkdirSync(target, { recursive: true, mode: 0o700 })
          walk(source, prefix ? prefix + '/' + name : name)
        } else if (!existsSync(target)) renameSync(source, target)
      }
    }
    walk(from, '')
    rmSync(from, { recursive: true, force: true })
  }

  // True when the input already has an operation awaiting the owner or the
  // reviewer, or a held text answer. Shared with every staging path so no
  // approval type can queue behind another.
  approvalBlocked(event) {
    return pendingApproval(this.bus, event.id)
  }

  extraFiles() {
    return this.bus.all('SELECT * FROM file_grants ORDER BY rowid')
  }

  options() {
    const options = settings(
      { ...this.files.policy(), dreamerPrompt: this.files.prompts.defaultPersona },
      this.files.projects(),
      this.files.connections()
    )
    options.sandbox = this.bus.one("SELECT value FROM owner_controls WHERE name='sandbox'")?.value !== 0
    return options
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
      const inserted = b.run('INSERT OR IGNORE INTO quarantine(event,raw) VALUES(?,?)', event.id, raw)
      if (inserted.changes) requestContact(b, event.id, mail.from)
      if (b.one('SELECT raw FROM quarantine WHERE event=?', event.id).raw !== raw)
        throw Error('message ID reused with different content')
      return event.id
    })
  }

  inputMetadata(c, record, historical) {
    return {
      source: c.type,
      connection: c.id,
      name: c.name,
      description: c.description,
      change: ['mail', 'calendar', 'watcher'].includes(c.type)
        ? record.change
        : record.change === 'result'
          ? 'result'
          : 'changed',
      historical,
      revision: digest(JSON.stringify(c))
    }
  }

  // The caller commits this input and its source cursor together. A stable origin
  // makes historical backfills idempotent; mail digests its record key regardless.
  ingest(c, record, historical, waitingId, stableOrigin, { backfill = false } = {}) {
    const b = this.bus
    const source = c.type
    const meta = this.inputMetadata(c, record, historical)
    if (waitingId) {
      const result = b.run(
        "UPDATE events SET state='queued',metadata=? WHERE id=? AND topic='file.changed' AND state='waiting'",
        JSON.stringify(meta),
        waitingId
      )
      if (!result.changes) throw Error('File change is no longer waiting')
      b.run('INSERT INTO quarantine(event,raw) VALUES(?,?)', waitingId, JSON.stringify(record))
      return waitingId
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
      stableOrigin ??
      (source === 'mail'
        ? digest(JSON.stringify([c.id, c.host, c.port, c.user, c.mailbox, record.key]))
        : randomUUID())
    const event = b.publish(
      record.change === 'result'
        ? 'plugin.input'
        : ({ mail: 'email.received', calendar: 'calendar.changed', watcher: 'file.changed' }[source] ??
            'plugin.input'),
      source + '/' + origin,
      meta,
      undefined,
      { backfill }
    )
    if (!event) return null
    if (event.topic !== 'expired') {
      const inserted = b.run(
        'INSERT OR IGNORE INTO quarantine(event,raw) VALUES(?,?)',
        event.id,
        JSON.stringify(record)
      )
      if (inserted.changes && source === 'mail' && !historical) requestContact(b, event.id, record.from)
    }
    return event.id
  }

  modelActive(signature) {
    const { chat } = activeModels(this.files.connections())
    return !!chat && digest(JSON.stringify(chat)) === signature
  }

  // Only exact profile targets can inherit maintenance permission. Check the
  // rendered file (including unchanged text) again before installing it.
  planPolicy(config, actor, plan, permission = decide(config, actor, plan.call, plan.worker)) {
    const { call } = plan
    if (permission === 'askOutside') permission = this.files.inside(plan) ? 'allow' : 'ask'
    if (permission === 'off' || actor !== 'proposer' || plan.worker !== 'dream.run') return permission
    if (call.tool === 'memory.add')
      return config['memory.maintain'] === 'off' || plan.after.length > dreamLimits(config)['MEMORY.md']
        ? 'off'
        : permission
    if (!call.tool.startsWith('workspace.')) return permission
    if (call.project === '@memory' && isDreamerFile(call.path)) return permission
    const target = this.files.hostPath(call.path, call.project).normalize('NFC').toLowerCase()
    for (const [file, cap] of Object.entries(dreamLimits(config))) {
      if (target !== this.files.hostPath(file, '@memory').normalize('NFC').toLowerCase()) continue
      if (plan.after.length > cap) return 'off'
      if (file !== 'MEMORY.md' && file !== 'USER.md') return permission
      if (call.project !== '@memory' || call.path !== file) return 'off'
      return config['memory.maintain']
    }
    return permission
  }

  // A manual follow-up pins the schedule as it stands when the owner sends it.
  // A paused or removed job can still have a conversation, but cannot run itself.
  followUpRevision(id) {
    return digest(JSON.stringify(taskJobs(this.files).find((job) => job.id === id) ?? null))
  }

  reflectionInScope(id, model) {
    if (!this.options().reflections || !this.modelActive(model)) return false
    const parent = this.bus.one('SELECT topic,metadata FROM events WHERE id=?', id)
    if (!parent || parent.topic === 'expired') return false
    const source = JSON.parse(parent.metadata)
    if (parent.topic === 'chat.received')
      return (
        this.options().chat &&
        !!this.bus.one(
          'SELECT 1 FROM threads WHERE id=? AND project=? AND archived=0',
          source.thread,
          source.project
        )
      )
    if (parent.topic === 'dream.run' || source.worker === 'dream.run') return true
    const connection = this.files.connections().find((c) => c.id === source.connection)
    return this.inScope(
      { ...source, call: { project: connection?.project || this.options().fallback } },
      'proposer'
    )
  }

  inScope(plan, actor) {
    if (actor === 'reflection') {
      const event = this.bus.one(
        "SELECT metadata,parent FROM events WHERE id=? AND topic='reflection.edit'",
        plan.event
      )
      if (!event || plan.sandbox === false) return false
      const meta = JSON.parse(event.metadata)
      if (plan.call.project !== '@memory' && !meta.files.includes(plan.call.path)) return false
      return this.reflectionInScope(event.parent, meta.model)
    }
    if (plan.call.tool === 'schedules.create' && plan.call.repeat === 'file') {
      const binding = bindFile(this, plan.call.inputId, plan.call.target)
      if (
        !binding ||
        binding.fileHash !== plan.call.fileHash ||
        binding.watchRevision !== plan.call.watchRevision
      )
        return false
    }
    if (
      plan.call.tool === 'schedules.create' &&
      !this.files.projects().includes(plan.call.target) &&
      plan.call.target !== '@memory'
    )
      return false
    if (
      plan.call.tool?.startsWith('workspace.') &&
      !(plan.call.project === '@memory' && isDreamerFile(plan.call.path)) &&
      (plan.sandbox ?? true) !== this.options().sandbox
    )
      return false
    if (actor === 'proposer' && plan.proposerModel && !this.modelActive(plan.proposerModel)) return false
    if (actor === 'proposer' && plan.worker) {
      if (plan.worker === 'dream.run') return true
      if (plan.worker === 'task.due' && typeof plan.followUpJob === 'string')
        return this.followUpRevision(plan.followUpJob) === plan.jobRevision
      return (
        plan.worker === 'task.due' &&
        taskJobs(this.files).some(
          (job) =>
            job.enabled && currentWatcher(this.files, job) && digest(JSON.stringify(job)) === plan.jobRevision
        )
      )
    }
    if (actor === 'scheduler')
      return taskJobs(this.files).some(
        (job) =>
          job.enabled &&
          currentWatcher(this.files, job) &&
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
      (!c.project ||
        c.project === (plan.call.tool === 'schedules.create' ? plan.call.target : plan.call.project)) &&
      digest(JSON.stringify(c)) === plan.revision
    )
  }

  thread({ id, title, project = '', archived = false, drop }) {
    // Moving away from an untouched "New chat" erases it; the shared predicate
    // keeps this safe even when the renderer's view is stale.
    if (drop) {
      this.bus.run(`DELETE FROM threads WHERE id=? AND ${draftChat}`, drop)
      return
    }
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

  // Drafts left by a window that closed before anything was written do not
  // survive into the next start.
  sweepDrafts() {
    this.bus.run(`DELETE FROM threads WHERE ${draftChat}`)
  }

  chat(...args) {
    return this.bus.transaction(() => this.publishChat(...args))
  }

  // The caller owns the transaction so a queue move can withdraw and publish together.
  publishChat(text, thread = 'main', model = null, round = 0, previous = null, afterYield = false, wake) {
    if (!this.options().chat || typeof text !== 'string' || (!round && !text.trim()) || text.length > 8000)
      throw Error('Chat disabled or message invalid')
    const row = this.bus.one('SELECT * FROM threads WHERE id=? AND archived=0', thread)
    if (!row) throw Error('Unknown or archived chat')
    const origin = previous ? (round ? 'continue/' : 'retry/') + previous : randomUUID()
    const e = this.bus.publish('chat.received', origin, {
      text,
      thread,
      project: row.project,
      model,
      round,
      ...(round &&
        previous && {
          turnsCarried: this.chatTurns(previous),
          startedAt: this.bus.trace(previous).steps.find((s) => s.startedAt)?.startedAt
        }),
      ...(wake && { wake }),
      previous
    })
    if (!afterYield && !round && !previous) dreamTrigger(this, e, { text })
    if (afterYield) {
      this.bus.run("UPDATE events SET state='after_yield' WHERE id=?", e.id)
      this.bus.log(e.id, { actor: 'owner', outcome: 'After yield' })
    } else if (model) this.bus.run("UPDATE events SET state='done' WHERE id=?", e.id)
    if (row.title === 'New chat' && text)
      this.bus.run('UPDATE threads SET title=? WHERE id=?', text.trim().split('\n')[0].slice(0, 50), thread)
    return e.id
  }

  process(event) {
    const b = this.bus
    const config = this.options()
    const meta = JSON.parse(event.metadata)
    const scope = {
      'calendar.changed': 'projects.create_task',
      'plugin.input': 'projects.create_task',
      'file.changed': 'projects.create_task',
      'email.received': 'projects.create_task',
      'chat.received': 'projects.add_task'
    }[event.topic]
    const outputs = mode(config, scope) === 'off' ? [] : [scope]
    let actor, call
    if (scope === 'projects.create_task') {
      const c = this.files.connections().find((x) => x.id === meta.connection)
      actor = 'proposer'
      b.log(event.id, {
        reader: 'Input guard',
        actor: 'reader',
        tainted: true,
        context: meta.description
      })
      if (!this.inScope({ ...meta, call: { project: c?.project || config.fallback } }, actor))
        return b.log(event.id, { outcome: 'Input disabled or connection changed' })
      const models = activeModels(this.files.connections())
      // A review can use search, reply or connected tools even with task creation disabled.
      if (models.chat) {
        b.run("UPDATE events SET state='agent' WHERE id=?", event.id)
        return b.log(event.id, { actor, outcome: 'Proposer review queued', agent: models.chat.name })
      }
      const raw = JSON.parse(b.one('SELECT raw FROM quarantine WHERE event=?', event.id).raw)
      const sourceText =
        event.topic === 'file.changed'
          ? [raw.body, raw.diff, raw.content].filter(Boolean).join('\n')
          : event.topic === 'calendar.changed'
            ? 'event ' + raw.body
            : raw.body
      let hint
      const request = interrogate(
        reader(sourceText),
        (step, rejected) => {
          b.log(event.id, { ...step, actor: 'reader', tainted: true, gate: 'answer' })
          if (!step.valid) b.run('UPDATE quarantine SET rejected=? WHERE event=?', rejected, event.id)
        },
        5
      )
      const ask = (q) => {
        const allowed = readerOptions(q, this.options())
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
      let requestedNote = false
      call = propose(
        meta,
        {
          outputs,
          requestNote: () => {
            requestedNote = true
          },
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
      if (event.topic === 'file.changed' && ['message', 'file', 'document'].includes(hint)) {
        b.log(event.id, {
          actor: 'proposer',
          outcome: 'No specific topic. Enable a regular model for a summary.'
        })
        call = undefined
      }
      // A journal event can own only one operation. Keep a simultaneous note
      // independent of the task and construct its private contents only here.
      if (requestedNote && config['memory.note'] !== 'off') {
        const note = memoryNote(meta, sourceText)
        if (call) this.submit(b.publish('memory.requested', 'note/' + event.id, meta, event), actor, note)
        else call = note
      }
    } else if (event.topic === 'task.due') {
      actor = 'scheduler'
      call = { tool: 'projects.add_task', project: meta.job.target, title: meta.job.title }
      if (!this.inScope({ call, jobRevision: digest(JSON.stringify(meta.job)) }, actor))
        return b.log(event.id, { outcome: 'Schedule changed' })
      if (activeModels(this.files.connections()).chat) {
        b.run("UPDATE events SET state='agent' WHERE id=?", event.id)
        return b.log(event.id, { actor, outcome: 'Scheduled turn queued' })
      }
      if (call.title.length > 200 || /[\r\n]/.test(call.title))
        return b.log(event.id, {
          actor,
          outcome: 'Enable a regular model for long or multiline instructions.'
        })
    } else if (event.topic === 'review.due') return b.log(event.id, { outcome: 'Project summary retired' })
    else if (event.topic === 'chat.received') {
      actor = 'pa'
      if (config.chat) call = localTurn(this, event, meta)
    } else if (event.topic === 'dream.run') {
      actor = 'dream'
      const models = activeModels(this.files.connections())
      if (models.chat) {
        b.run("UPDATE events SET state='agent' WHERE id=?", event.id)
        return b.log(event.id, { actor, outcome: 'Dreamer turn queued', agent: models.chat.name })
      }
      call = dream(this, event, meta.name)
    } else throw Error('unknown topic')
    if (!call) {
      if (actor === 'proposer') b.log(event.id, { actor, outcome: 'abstained', outputs })
      return
    }
    this.submit(event, actor, call)
  }

  // Bind display output to its real event, including nested proposals and follow-ups.
  displayAllowed(event, actor, model, project, worker) {
    const source = displayOrigin(this.bus, event)
    if (!source || !model || !this.modelActive(model)) return false
    const { topic, metadata } = source
    const meta = JSON.parse(metadata)
    const config = this.options()
    if (topic === 'chat.received') {
      const thread = this.bus.one('SELECT project FROM threads WHERE id=? AND archived=0', meta.thread)
      return (
        actor === 'pa' &&
        model === meta.model &&
        config.chat &&
        thread?.project === meta.project &&
        project === (meta.project || config.fallback)
      )
    }
    if (actor !== 'proposer') return false
    if (topic === 'task.due') return worker === topic && project === meta.job.target
    if (topic === 'dream.run') return worker === topic && project === '@memory'
    const connection = this.files.connections().find((c) => c.id === meta.connection)
    return (
      !worker &&
      project === (connection?.project || config.fallback) &&
      this.inScope({ ...meta, call: { project } }, actor)
    )
  }

  planCall(event, actor, call) {
    const meta = JSON.parse(event.metadata)
    const config = this.options()
    const permission = decide(config, actor, call, meta.worker)
    const change =
      permission === 'off'
        ? null
        : isDisplay(call.tool)
          ? this.displayAllowed(
              event,
              actor,
              actor === 'pa' ? meta.model : meta.proposerModel,
              call.project,
              meta.worker
            )
            ? { event: event.id, call, destination: call.tool === 'notify.user' ? 'Inbox' : 'Overview' }
            : null
          : this.files.plan(
              call,
              event.id,
              actor === 'reflection' ||
                (call.project === '@memory' && isDreamerFile(call.path)) ||
                config.sandbox
            )
    if (change && actor === 'proposer' && meta.worker)
      Object.assign(change, {
        worker: meta.worker,
        jobRevision: meta.jobRevision,
        followUpJob: meta.followUpJob
      })
    const mode = change ? this.planPolicy(config, actor, change, permission) : 'off'
    return { policy: demote(mode, meta, actor, call.tool), change }
  }

  submit(event, actor, call, taskBatch, pipe) {
    const b = this.bus
    const meta = JSON.parse(event.metadata)
    const { policy, change } = this.planCall(event, actor, call)
    b.log(event.id, {
      actor,
      selected: call.tool === 'memory.note' ? { tool: call.tool } : call,
      policy,
      gate: 'proposal'
    })
    if (policy === 'off') {
      if (change?.worker === 'dream.run') {
        b.log(event.id, {
          actor,
          outcome: 'Check Dreamer permissions and condense the file to its character limit.'
        })
        throw Error('Invalid proposal')
      }
      return
    }

    if (!isDisplay(call.tool) && !change.removal && change.base === digest(change.after)) {
      b.log(event.id, { outcome: 'unchanged' })
      return
    }
    if (actor === 'scheduler') change.jobRevision = digest(JSON.stringify(meta.job))
    if (actor === 'proposer' && meta.proposerModel) change.proposerModel = meta.proposerModel
    if (actor === 'pa' && meta.model) change.paModel = meta.model
    if (meta.connection) Object.assign(change, { connection: meta.connection, revision: meta.revision })
    const model =
      actor === 'proposer' &&
      !meta.proposerModel &&
      !call.draft &&
      call.tool === 'projects.create_task' &&
      activeModels(this.files.connections()).review
    if (model) change.model = digest(JSON.stringify(model))
    // Chain same-project appends before committing a batch. Each write still
    // verifies its exact predecessor on disk, including during crash recovery.
    if (taskBatch && call.tool === 'projects.create_task' && policy === 'allow' && !model) {
      const before = taskBatch.get(call.project)
      if (before !== undefined) {
        change.base = digest(before)
        change.after = tools[call.tool].render(call, before, event.id)
      }
      taskBatch.set(call.project, change.after)
    }
    // The plan records the decision that staged it; approval gating reads it.
    const plan = JSON.stringify({ ...change, policy, pipe })
    const token = digest(plan)
    const state = model ? 'evaluating' : policy === 'allow' && !meta.historical ? 'authorised' : 'pending'
    // One owner decision per input. An evaluating task with Ask policy becomes one.
    if (state === 'pending' || (state === 'evaluating' && policy === 'ask')) {
      if (this.approvalBlocked(event))
        throw Object.assign(Error('Approval already pending for this input'), {
          approvalPending: true
        })
    }
    b.run(
      'INSERT INTO operations(token,event,actor,plan,state) VALUES(?,?,?,?,?)',
      token,
      event.id,
      actor,
      plan,
      state
    )
    b.log(event.id, { token, state })
    return token
  }

  drain() {
    const b = this.bus
    let processed
    while (
      b.transaction(() => {
        const event = b.one("SELECT * FROM events WHERE state='queued' ORDER BY id LIMIT 1")
        if (!event) return false
        processed = event
        b.run('UPDATE events SET attempts=attempts+1 WHERE id=?', event.id)
        try {
          this.process(event)
          b.run("UPDATE events SET state='done' WHERE id=? AND state='queued'", event.id)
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
      if (processed.topic === 'dream.run') recordDream(this, processed)
    }
    this.flushWrites()
  }

  flushWrites() {
    const b = this.bus
    for (const { token } of b.all(
      "SELECT token FROM operations WHERE state IN ('authorised','writing') ORDER BY event"
    ))
      this.execute(token)
  }

  // Owner edits and host-generated Dreamer records use pre-authorised edits. The plan
  // uses the same durable write journal and base check as agent operations.
  save(id, file, base, after, actor = 'owner', parent) {
    if (typeof after !== 'string' || after.length > 500000) throw Error('File too large')
    const b = this.bus
    const token = b.transaction(() => {
      const before = this.files.read(file, id)
      if (before !== base) throw Error('File changed. Reload before saving.')
      if (before === after && this.files.exists(file, id)) return
      const event = b.publish(actor + '.edit', randomUUID(), { project: id, file }, parent)
      b.run("UPDATE events SET state='done' WHERE id=?", event.id)
      const plan = JSON.stringify({
        event: event.id,
        call: { project: id, tool: actor + '.edit' },
        file,
        base: digest(before),
        after
      })
      const token = digest(plan)
      b.run("INSERT INTO operations VALUES(?,?,?,?,'authorised',1)", token, event.id, actor, plan)
      b.log(event.id, { actor, state: 'authorised', token })
      return token
    })
    if (token && this.execute(token) !== 'executed') throw Error('Edit conflicted with another change')
  }

  chatTurns(id) {
    const { event, steps } = this.bus.trace(id)
    return usedTurns(steps, JSON.parse(event.metadata))
  }

  latestChat(thread, id) {
    return (
      this.bus.one('SELECT id FROM threads WHERE id=? AND archived=0', thread) &&
      !this.bus.one(
        "SELECT id FROM events WHERE topic='chat.received' AND json_extract(metadata,'$.thread')=? AND id>?",
        thread,
        id
      )
    )
  }

  fileConflict(op) {
    const b = this.bus
    const message =
      'The file changed. Nothing was applied. Check the current file before retrying if still needed.'
    b.run("UPDATE operations SET state='conflict',approved=0 WHERE token=?", op.token)
    b.log(op.event, { actor: 'host', state: 'conflict', token: op.token, executionFeedback: message })
    // Resume the originating turn, never replay the old plan or its approval.
    let turn = b.one('SELECT * FROM events WHERE id=?', op.event)
    if (turn.topic === 'proposal.requested') turn = b.one('SELECT * FROM events WHERE id=?', turn.parent)
    if (turn.state !== 'done') return 'conflict'
    const meta = JSON.parse(turn.metadata)
    if (turn.topic === 'chat.received') {
      if (
        op.actor === 'pa' &&
        this.chatTurns(turn.id) < this.options().toolBudget &&
        meta.model &&
        this.options().chat &&
        this.modelActive(meta.model) &&
        this.latestChat(meta.thread, turn.id)
      ) {
        const next = this.publishChat('', meta.thread, meta.model, meta.round + 1, turn.id)
        b.run("UPDATE events SET state='agent' WHERE id=?", next)
      }
    } else if (
      ['proposer', 'scheduler', 'dream'].includes(op.actor) &&
      b.trace(turn.id).steps.some((step) => step.proposerRequest)
    ) {
      b.run("UPDATE events SET state='agent' WHERE id=?", turn.id)
    }
    return 'conflict'
  }

  fileChanged(op) {
    if (op.actor === 'external' || op.actor === 'inspection') return false
    const plan = JSON.parse(op.plan)
    if (plan.wait || isDisplay(plan.call.tool) || (plan.sandbox === false && this.options().sandbox))
      return false
    try {
      return (
        (plan.removal && !this.files.removalCurrent(plan)) || digest(this.files.readPlan(plan)) !== plan.base
      )
    } catch {
      // An inaccessible target can no longer be verified against the original base.
      return true
    }
  }

  checkApprovals() {
    const b = this.bus
    let changed = b.expireApprovals()
    const check = () => {
      for (const op of b.all("SELECT * FROM operations WHERE state='pending'")) {
        if (digest(op.plan) !== op.token) continue
        if (!this.fileChanged(op)) continue
        this.fileConflict(op)
        changed = true
      }
      return changed
    }
    return b.db.isTransaction ? check() : b.transaction(check)
  }

  pending() {
    this.checkApprovals()
    return this.bus
      .all("SELECT * FROM operations WHERE state='pending' ORDER BY event")
      .map((row) => ({ token: row.token, actor: row.actor, ...JSON.parse(row.plan) }))
  }

  review(token, approve) {
    this.bus.expireApprovals()
    const b = this.bus
    const state = b.transaction(() => {
      const op = b.one("SELECT * FROM operations WHERE token=? AND state='pending'", token)
      if (!op || op.actor === 'external' || digest(op.plan) !== token || typeof approve !== 'boolean')
        throw Error('invalid approval')
      if (this.fileChanged(op)) return this.fileConflict(op)
      if (approve && op.actor === 'inspection') {
        b.run("UPDATE operations SET state='inspection_ready', approved=1 WHERE token=?", token)
        b.run("UPDATE events SET state='agent' WHERE id=?", op.event)
        b.log(op.event, { actor: 'owner', state: 'authorised', token })
        return 'queued'
      }
      const state = approve ? 'authorised' : 'rejected'
      b.run('UPDATE operations SET state=?,approved=? WHERE token=?', state, Number(approve), token)
      b.log(op.event, { actor: 'owner', state, token })
      return state
    })
    return state === 'authorised' ? this.execute(token) : state
  }

  declineAll() {
    this.checkApprovals()
    const b = this.bus
    return b.transaction(() => {
      let declined = 0
      for (const { event } of b.all('DELETE FROM contact_requests RETURNING event')) {
        b.log(event, { actor: 'owner', bulk: true, outcome: 'Contact request declined' })
        declined++
      }
      for (const op of b.all("SELECT * FROM operations WHERE state='pending' AND actor!='external'")) {
        if (digest(op.plan) !== op.token) continue
        b.run("UPDATE operations SET state='rejected',approved=0 WHERE token=?", op.token)
        b.log(op.event, { actor: 'owner', state: 'rejected', token: op.token, bulk: true })
        declined++
      }
      // Held text stays unshared; the review resumes with Unknown, as on expiry.
      for (const { id } of b.all("SELECT id FROM events WHERE state='disclosure'")) {
        b.run("UPDATE interviews SET pending='[]' WHERE event=?", id)
        b.run("UPDATE events SET state='agent' WHERE id=?", id)
        b.log(id, { actor: 'owner', bulk: true, outcome: 'Disclosures declined' })
        declined++
      }
      return declined
    })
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
        if (plan.wait)
          return transition(
            op.actor === 'pa' && op.approved && plan.call.tool === 'wait_for_event'
              ? armWait(this, event, plan)
              : 'blocked'
          )
        const project = plan.call.project
        if (plan.sandbox === false && this.options().sandbox) return transition('blocked')
        const display = isDisplay(plan.call.tool)
        if (
          display &&
          !this.displayAllowed(event, op.actor, plan.paModel || plan.proposerModel, project, plan.worker)
        )
          return transition('blocked')
        const current = display ? null : this.files.readPlan(plan)
        const recovered =
          !display &&
          op.state === 'writing' &&
          (plan.removal
            ? !this.files.exists(plan.file, project, plan.sandbox) && this.files.removed(plan, token)
            : current === plan.after && this.files.exists(plan.file, project, plan.sandbox))
        if (!recovered) {
          const trustedEdit =
            (op.actor === 'owner' ||
              (op.actor === 'system' && project === '@memory' && isDreamerFile(plan.file))) &&
            event.topic === op.actor + '.edit' &&
            op.approved
          const config = this.options()
          if (!trustedEdit && !this.inScope(plan, op.actor)) {
            b.log(event.id, { gate: 'execution', outcome: 'Scope changed · blocked' })
            return transition('blocked')
          }
          const policy = trustedEdit ? 'allow' : this.planPolicy(config, op.actor, plan)
          if (op.state === 'authorised' && !trustedEdit)
            b.log(event.id, {
              gate: 'execution',
              outcome: 'Recheck permission · ' + policy,
              approved: !!op.approved
            })
          if (policy === 'off') return transition('blocked')
          if (policy === 'ask' && !op.approved) {
            // A permission change can turn an authorised operation into an
            // approval requirement. One decision per input: never queue a
            // second approval behind an outstanding one.
            if (this.approvalBlocked(event)) {
              b.log(event.id, { outcome: 'Approval already pending for this input · not queued' })
              return transition('blocked')
            }
            b.run('DELETE FROM versions WHERE event=?', event.id)
            return transition('pending')
          }
          // The executed operation itself is the durable Inbox item or Overview tile.
          // There is no file rename, version or secondary delivery to recover.
          if (display) {
            // Only published questions enter the source chat and its follow-up context.
            if (plan.call.ownerQuestion) {
              const turn = event.topic === 'proposal.requested' ? event.parent : event.id
              b.log(turn, { actor: 'proposer', tainted: true, reply: plan.call.message })
            }
            if (plan.call.tool === 'notify.draw' && (plan.call.html || plan.call.script)) {
              try {
                const views = verifyViews(plan.call)
                if (Date.parse(plan.call.expiresAt) <= Date.now()) return transition('blocked')
                b.log(op.event, { actor: 'host', outcome: 'Widget views verified', widgetViews: views })
              } catch {
                const outcome =
                  'Widget failed verification. Return short supported HTML for every tab within the runtime limit, or omit script and tabs.'
                b.log(op.event, { actor: 'host', outcome, executionFeedback: outcome })
                return transition('failed')
              }
            }
            return transition('executed')
          }
          if (
            (plan.removal && !this.files.removalCurrent(plan)) ||
            digest(current) !== plan.base ||
            (!trustedEdit &&
              JSON.stringify({ ...plan, ...this.files.plan(plan.call, event.id, plan.sandbox) }) !== op.plan)
          )
            return this.fileConflict(op)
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
          this.files.install(plan, token)
        }
        if (plan.sandbox === false && !plan.removal && op.actor !== 'owner')
          this.onFileWrite?.({ target: plan.file, content: plan.after })
        const changed = b.publish(
          project.startsWith('@') ? 'workspace.changed' : 'project.changed',
          'change/' + token,
          { project, file: plan.file, token, ...(plan.removal && { trashId: token }) },
          event
        )
        // A prioritisation edit must not schedule another prioritisation run.
        const job =
          event.topic === 'dream.run' || plan.worker === 'dream.run' ? JSON.parse(event.metadata) : null
        if (job?.name !== 'prioritisation')
          dreamTrigger(this, changed, { project, file: plan.file, runId: job?.runId })
        return transition('executed')
      })
    const state = phase()
    return state === 'writing' ? phase() : state
  }
}
