import { currentWake, resumeWaits } from './waits.js'
import { queueReflection, reflectDue } from './reflection.js'
import { OperationExecutor } from './execution.js'
import { agentActions } from './agent-actions.js'
import { SourceMonitor } from './source-monitor.js'
import { signature, identity, modelError } from './connection-context.js'
import { executionFeedback } from './tool-feedback.js'
import { plugins } from './plugins.js'
import { editableCapture } from './watched-edit.js'
import { recentDecisions } from './outcomes.js'
import { inputSearch } from './input-search.js'
import { recordFailure } from './review-failure.js'
import { activeModels } from './models.js'
import { extraNames } from './workspace-tools.js'
import {
  capabilities,
  localCommand,
  assistantTurn,
  modelSignature,
  turnPolicy,
  canRepeatChat,
  canRetryChat
} from './assistant.js'
import { fileContext, revision } from './file-input.js'
import { inputNote } from './input-facts.js'
import { workerRuns, fileIdentity } from './jobs.js'
import { runAgents, textLimit } from './agents.js'
import { dream, dreamTrigger, taskReview, dreamLimits, reviewEvidence, recordDream } from './dream.js'
import { keyContext } from './workspace.js'
import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import { realpathSync, readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs'
import {
  fields,
  outputs,
  validateConnection,
  jevChoice,
  jevBatch,
  proposerTurn,
  reviewChoice,
  complete,
  poll,
  deliver,
  watchPath,
  mailboxIdle
} from './connectors.js'
import { digest, decide, proposalError } from './policy.js'
import { approvalRows, pendingApproval } from './bus.js'

// Keep the cursor digest local. A model can refer only to this input's file,
// even if another watcher has the same relative name.
function watchedFile(bus, source, raw, home, options) {
  if (source?.type !== 'watcher' || !raw.key) return {}
  const hmac = fileIdentity(bus, source.id, raw.key)
  const fileId = source.trustFileNames && typeof raw.body === 'string' ? raw.body : hmac
  if (
    options.sandbox ||
    !options.workspaceTools ||
    options['workspace.edit'] === 'off' ||
    raw.change === 'removed' ||
    typeof raw.content !== 'string' ||
    !raw.path
  )
    return { fileId }
  return {
    fileId,
    editTarget: {
      hmac,
      resolve() {
        // Filesystem errors can contain the private path. Return only a miss.
        try {
          const { path, folder } = watchPath(source, home)
          const target = folder ? join(path, raw.body) : path
          if (
            digest(raw.body) !== raw.key ||
            (folder ? !target.startsWith(path + '/') : basename(path) !== raw.body)
          )
            return
          if (target === raw.path && realpathSync(target) === target) return target
        } catch {
          return
        }
      }
    }
  }
}

export class Vault {
  constructor(root, codec) {
    this.file = join(root, 'config', 'credentials.json')
    this.codec = codec
  }
  entries() {
    return existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : {}
  }
  save(c, password) {
    if (!this.codec?.isEncryptionAvailable() || this.codec.getSelectedStorageBackend?.() === 'basic_text')
      throw Error('OS credential encryption unavailable')
    const value = this.codec.encryptString(JSON.stringify([identity(c), password])).toString('base64')
    const id = randomUUID(),
      temp = this.file + '.' + id
    writeFileSync(temp, JSON.stringify({ ...this.entries(), [id]: value }, null, 2), {
      flag: 'wx',
      mode: 0o600
    })
    renameSync(temp, this.file)
    return id
  }
  read(c) {
    if (!c.credential) return ''
    const [target, value] = JSON.parse(
      this.codec.decryptString(Buffer.from(this.entries()[c.credential], 'base64'))
    )
    if (target !== identity(c)) throw Error('Credential endpoint changed')
    return value
  }
}

export class Live {
  constructor(app, home, codec, adapters = {}) {
    this.app = app
    this.home = home
    this.vault = new Vault(app.files.root, codec)
    this.b = app.bus
    app.onFileWrite = (write) => this.sources.recordFileWrite(write)
    this.api = { poll, deliver, complete, jevChoice, jevBatch, proposerTurn, mailboxIdle, ...adapters }
    // Runtime transport settings must never alter connection identities or interview bindings.
    for (const name of ['poll', 'complete', 'jevChoice', 'jevBatch', 'proposerTurn']) {
      const request = this.api[name]
      this.api[name] = (c, ...args) =>
        request(
          c.type === 'model' ? { ...c, modelTimeoutMinutes: app.options().modelTimeoutMinutes } : c,
          ...args
        )
    }
    this.busy = new Set()
    // The desktop shell sets this to push owner-view refreshes right after a
    // sync ingests changes, so new inputs appear without waiting for a tick.
    this.notify = null
    this.sources = new SourceMonitor(this)
    this.b.db
      .exec(`CREATE TABLE IF NOT EXISTS file_baseline(source TEXT, key TEXT, snapshot TEXT, PRIMARY KEY(source,key));
      CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY, target TEXT, cursor TEXT, checked INTEGER, status TEXT);
      CREATE TABLE IF NOT EXISTS waiting_files(source TEXT,key TEXT,event INTEGER UNIQUE,PRIMARY KEY(source,key));
      CREATE TABLE IF NOT EXISTS source_waits(source TEXT PRIMARY KEY, deadline INTEGER, fingerprint TEXT, note TEXT);`)
    this.execution = new OperationExecutor(this)
  }
  list() {
    return this.app.files.connections()
  }
  find(id) {
    return this.list().find((c) => c.id === id)
  }
  snapshot() {
    return {
      extraFiles: this.app.extraFiles(),
      bashAvailable: process.platform === 'darwin',
      proposerOutputs: capabilities(this.app),
      connections: this.list(),
      connectionBase: digest(this.app.files.read('connections.json', '@config')),
      status: this.b.all(
        `SELECT s.id,s.checked,s.status,w.deadline,w.note FROM sources s
         LEFT JOIN source_waits w ON w.source=s.id`
      ),
      storage: this.app.files.root
    }
  }
  configure({ base, value, remove, password }) {
    const old = this.app.files.read('connections.json', '@config')
    if (base !== digest(old)) throw Error('Settings changed. Refresh first.')
    const list = this.list()
    const prior = this.find(value.id)
    if (value.id && !prior) throw Error('Unknown connection')
    const type = prior?.type || value.type
    if (!Object.hasOwn(fields, type)) throw Error('Unknown type')
    const id = prior?.id || randomUUID()
    if (this.busy.has(id)) throw Error('Connection busy. Try again after the check.')
    const next = list.filter((c) => c.id !== id)
    if (!remove) {
      const c = { id, type }
      for (const key of [
        'name',
        'description',
        ...(prior?.interval !== undefined ? ['interval'] : []),
        'enabled',
        'project',
        ...(type === 'watcher' ? ['trustFileNames'] : []),
        ...fields[type],
        ...(outputs[type] || [])
      ]) {
        const v = key === 'interval' ? prior.interval : value[key]
        if (['enabled', 'workspace', 'trustFileNames'].includes(key)) c[key] = v === true
        else if (['port', 'smtpPort', 'interval'].includes(key)) c[key] = Number(v)
        else c[key] = typeof v === 'string' ? v.trim() : ''
      }
      for (const tool of outputs[type] || []) if (!c[tool]) c[tool] = 'ask'
      for (const [key, field] of Object.entries(plugins[type]?.fields ?? {}))
        if (field.choices && !c[key]) c[key] = Object.keys(field.choices)[0]
      if (type === 'calendar') {
        if (c.kind === 'ical') {
          // Feed links carry no account and cannot create events.
          c.url = c.url.replace(/^webcal:\/\/+/i, 'https://')
          c.user = ''
          c['calendar.create'] = 'off'
        }
      }
      if (type === 'model' && !c.provider) c.provider = 'regular'
      if (type === 'model' && c.provider === 'regular') c.workspace = true
      validateConnection(c, this.app.files.projects())
      if (
        type === 'model' &&
        c.enabled &&
        next.some((m) => m.type === 'model' && m.enabled && (m.provider ?? 'regular') === c.provider)
      )
        throw Error('Pause the other enabled model of this type first')
      // Feed links carry no account, so no credential is stored or required.
      if (type !== 'watcher' && c.kind !== 'ical') {
        if (password) c.credential = this.vault.save(c, password)
        else if (prior?.credential && !value.clear) {
          if (identity(c) !== identity(prior))
            throw Error('Re-enter the password or key for the changed endpoint')
          c.credential = prior.credential
        }
        if (!c.credential && (type === 'mail' || (type === 'calendar' && c.user)))
          throw Error('Enter the account password')
      }
      next.push(c)
    }
    this.app.save('@config', 'connections.json', old, JSON.stringify(next, null, 2) + '\n')
    this.sources.arm()
    const retargeted = remove || !prior || identity(prior) !== identity(this.find(id))
    if (retargeted || !this.find(id)?.enabled) this.b.transaction(() => this.sources.clearWait(id))
    if (retargeted) {
      this.b.run('DELETE FROM file_baseline WHERE source=?', id)
      this.b.run('DELETE FROM sources WHERE id=?', id)
    } else this.b.run('UPDATE sources SET checked=0 WHERE id=?', id)
    return id
  }
  sync(id, action) {
    return this.sources.sync(id, action)
  }
  backfill(id, count) {
    return this.sources.backfill(id, count)
  }
  stop() {
    this.sources.stop()
  }
  async background() {
    if (this.running) return false
    this.running = true
    try {
      const changed = await this.sources.pollDue()
      const evaluated = await this.evaluate()
      return (await reflectDue(this)) || evaluated || changed
    } finally {
      this.running = false
    }
  }

  // Each follow-up gets its own operation and approval, linked to the captured input.
  command(id, text, afterYield = false) {
    const parent = this.b.one(
      "SELECT * FROM events WHERE id=? AND topic IN ('email.received','plugin.input','calendar.changed','file.changed','task.due','dream.run') AND parent IS NULL",
      id
    )
    const worker = ['task.due', 'dream.run'].includes(parent?.topic)
    if (!parent || (!worker && !this.b.one('SELECT event FROM quarantine WHERE event=?', id)))
      throw Error('Open a captured input')
    if (typeof text !== 'string' || !text.trim() || text.length > 8000)
      throw Error('Enter a command up to 8000 characters')
    const model = activeModels(this.list()).chat
    if (!model) throw Error('Enable a regular model in Settings')
    const meta = JSON.parse(parent.metadata)
    if (worker) meta.worker = parent.topic
    if (parent.topic === 'task.due') {
      meta.followUpJob = meta.job.id
      meta.jobRevision = this.app.followUpRevision(meta.job.id)
    }
    const project = this.find(meta.connection)?.project || this.app.options().fallback
    if (!this.app.inScope({ ...meta, call: { project } }, 'proposer'))
      throw Error(worker ? 'Schedule disabled or changed' : 'Input disabled or source changed')
    return this.b.transaction(() => {
      // An obsolete proposal must not occupy the conversation's only approval slot.
      if (parent.topic === 'task.due') {
        for (const op of approvalRows(this.b, id).operations) {
          if (op.state !== 'pending') continue
          const origin = JSON.parse(this.b.one('SELECT metadata FROM events WHERE id=?', op.event).metadata)
          const revision = origin.jobRevision ?? (origin.job && signature(origin.job))
          if (revision && revision !== meta.jobRevision) {
            this.b.run("UPDATE operations SET state='blocked' WHERE token=?", op.token)
            this.b.log(op.event, { state: 'blocked', token: op.token, outcome: 'Schedule changed' })
          }
        }
      }
      const child = this.b.publish(
        'proposer.command',
        randomUUID(),
        { ...meta, ownerCommand: text.trim(), proposerModel: signature(model) },
        parent
      )
      this.b.run('UPDATE events SET state=? WHERE id=?', afterYield ? 'after_yield' : 'agent', child.id)
      this.b.log(child.id, { actor: 'owner', outcome: 'Command sent' })
      return child.id
    })
  }

  // Never forward quarantine text, held answers, or another model's interview.
  priorActivity(parent, id, models) {
    const previous = this.b.all(
      "SELECT id,metadata FROM events WHERE (id=? OR (parent=? AND topic='proposer.command')) AND state!='after_yield' AND id<? ORDER BY id DESC LIMIT 6",
      parent,
      parent,
      id
    )
    return previous.reverse().map((row) => {
      const interview = this.b.one('SELECT binding,history FROM interviews WHERE event=?', row.id)
      const meta = JSON.parse(row.metadata)
      if (
        (interview && interview.binding !== signature(models)) ||
        (meta.proposerModel && meta.proposerModel !== signature(models.chat))
      )
        return {}
      const steps = this.b.trace(row.id).steps
      if (steps.some((s) => s.modelBinding && s.modelBinding !== signature(models.chat))) return {}
      return {
        id: row.id,
        command: meta.ownerCommand,
        steering: steps.filter((s) => s.actor === 'owner' && s.steer).map((s) => s.steer),
        answers: interview ? JSON.parse(interview.history) : [],
        reply: steps.find((s) => s.actor === 'proposer' && s.reply)?.reply,
        tool: steps.find((s) => s.selected)?.selected?.tool,
        decisions: steps.filter((s) => s.actor === 'proposer' && s.reason).map((s) => s.reason),
        result:
          [
            ...executionFeedback(this.b, row.id),
            ...steps
              .filter((s) => s.resultInput)
              .map((s) => s.tool + ' result saved as input #' + s.resultInput)
          ].join(' ') || this.b.one('SELECT state FROM operations WHERE event=?', row.id)?.state
      }
    })
  }

  // The synchronous drain only queues. Model calls happen here with the vault and adapters.
  async agents() {
    if (this.agentsBusy) return false
    this.agentsBusy = true
    try {
      const models = activeModels(this.app.files.connections())
      resumeWaits(this.app)
      // Replan only the latest waiting request after its decision slot clears.
      // The journal survives restart, and no model turns are spent polling.
      for (const row of this.b.all("SELECT * FROM events WHERE state='waiting_approval'")) {
        const latest =
          row.topic === 'chat.received'
            ? this.latestChat(JSON.parse(row.metadata).thread, row.id)
            : !this.b.one(
                "SELECT 1 FROM events WHERE parent=? AND topic='proposer.command' AND id>?",
                row.parent ?? row.id,
                row.id
              )
        if (latest && pendingApproval(this.b, row.id)) continue
        this.b.run('UPDATE events SET state=? WHERE id=?', latest ? 'agent' : 'done', row.id)
      }
      const queued = this.b.all(
        "SELECT * FROM events WHERE state IN ('agent','after_yield') ORDER BY id LIMIT 10"
      )
      for (const event of queued) {
        const meta = JSON.parse(event.metadata)
        const chat = event.topic === 'chat.received'
        if (chat && models.chat && this.busy.has(models.chat.id)) continue
        // A prior turn may have awaited a provider since this batch was read.
        // Only the winner of the claim/cancel race may use the waiting text.
        if (event.state === 'after_yield') {
          const claimed = this.b.transaction(() => {
            if (
              !this.b.run("UPDATE events SET state='agent' WHERE id=? AND state='after_yield'", event.id)
                .changes
            )
              return false
            if (chat) dreamTrigger(this.app, event, meta)
            return true
          })
          if (!claimed) continue
          event.state = 'agent'
          this.b.onStep?.()
        }
        if (chat) {
          this.b.run("UPDATE events SET state='done' WHERE id=?", event.id)
          if (
            !this.app.options().chat ||
            (meta.wake && !currentWake(this.app, event, meta)) ||
            !this.b.one(
              'SELECT id FROM threads WHERE id=? AND archived=0 AND project=?',
              meta.thread,
              meta.project
            )
          )
            this.b.log(event.id, { actor: 'pa', reply: 'Chat settings changed. Please ask again.' })
          else if (!meta.model && localCommand.test(meta.text.trim())) this.app.process(event)
          else if (models.chat && this.app.modelActive(meta.model)) await this.runChat(models.chat, event.id)
          else
            this.b.log(event.id, {
              actor: 'pa',
              error: 'Chat model changed.',
              reply: 'Chat model changed. Please ask again.'
            })
          continue
        }
        const command = event.topic === 'proposer.command'
        const input = command ? this.b.one('SELECT * FROM events WHERE id=?', event.parent) : event
        const worker = ['task.due', 'dream.run'].includes(input.topic)
        const dreaming = input.topic === 'dream.run'
        if (worker && !command)
          Object.assign(meta, { worker: input.topic, jobRevision: meta.job && signature(meta.job) })
        if (dreaming && !command && !models.chat) {
          this.b.run("UPDATE events SET state='queued' WHERE id=?", event.id)
          this.app.drain()
          continue
        }
        const row = this.b.one('SELECT raw FROM quarantine WHERE event=?', input.id)
        const grants = this.app.extraFiles()
        const { options, refresh } = turnPolicy(this.app)
        const source = this.find(meta.connection)
        const cancelled = () => this.b.one("SELECT 1 FROM events WHERE id=? AND state='cancelled'", event.id)
        if (cancelled()) continue
        const eligible = () =>
          !cancelled() &&
          (!command || this.app.modelActive(meta.proposerModel)) &&
          refresh() &&
          signature(activeModels(this.list())) === signature(models) &&
          this.app.inScope({ ...meta, call: { project: source?.project || options.fallback } }, 'proposer')
        let attemptedCall, evidence
        try {
          if (models.chat && (worker || (row && Object.keys(models.readers).length)) && eligible()) {
            const raw = worker ? {} : JSON.parse(row.raw)
            const { fileId, editTarget } =
              input.topic === 'file.changed' ? watchedFile(this.b, source, raw, this.home, options) : {}
            const text = worker
              ? undefined
              : input.topic === 'file.changed'
                ? fileContext(raw)
                : raw.body.slice(0, textLimit)
            // One checked sentence of source facts rides at the end of the input line.
            const note = inputNote(input.topic, raw)
            const projects = source?.project ? [source.project] : this.app.files.projects().concat('@memory')
            if (dreaming && options.dreamChats) evidence = reviewEvidence(this.app, input.id, models)
            const markdown = { ...keyContext(this.app.files) }
            // Resolve by the connection-scoped identity even when real names are visible.
            // A preference note is workspace evidence, never a grant to read the source.
            if (
              fileId &&
              projects.includes('@memory') &&
              options.workspaceTools &&
              options.workspaceRead === 'allow'
            ) {
              const hash = fileIdentity(this.b, source.id, raw.key)
              const notes = this.app.files
                .inventory('@memory')
                .filter(
                  ({ file, editable }) =>
                    editable && file.startsWith('filetool/') && file.endsWith('/' + hash + '.md')
                )
              if (notes.length === 1) {
                const note = notes[0].file
                markdown['Matching file memory · @memory/' + note] = this.app.files
                  .read(note, '@memory')
                  .slice(0, 4000)
              }
            }
            const previousActivity = worker
              ? workerRuns(this.b, input, 6)
                  .flatMap((run) => this.priorActivity(run.id, event.id, models))
                  .sort((a, b) => a.id - b.id)
                  .slice(-6)
              : []
            const prompts = this.app.files.prompts
            const { dreamerRules, scheduleFollowUp, scheduleSystem, workerRules, jobs } = prompts
            const workerSystem =
              worker &&
              (dreaming
                ? options.dreamerPrompt + '\n\n' + dreamerRules
                : command
                  ? scheduleFollowUp
                  : scheduleSystem) +
                '\n' +
                workerRules

            for (const project of projects) {
              const role = project === '@memory' ? 'Personal memory and general tasks' : 'Project'
              const routing = source?.project
                ? 'source destination'
                : project === options.fallback
                  ? 'default'
                  : ''
              const heading = role + (routing ? ' (' + routing + ')' : '') + ' · ' + project + '/PROJECT.md'
              markdown[heading] = this.app.files.read('PROJECT.md', project) || '(No description)'
            }
            for (const project of projects) {
              const tasks = this.app.files.read('TASKS.md', project)
              if (tasks) markdown[project + '/TASKS.md'] = tasks
            }
            const connections = capabilities(
              this.app,
              fileId && editableCapture(raw) ? source.id : undefined
            ).filter(
              (c) => !this.find(c.connection)?.project || projects.includes(this.find(c.connection).project)
            )
            const extras = options.workspaceTools ? extraNames(grants) : []
            const boundEvent = {
              ...event,
              metadata: JSON.stringify({ ...meta, proposerModel: signature(models.chat) })
            }
            const search = inputSearch(this.app, event.id, models, source?.project || meta.job?.target)
            if (meta.changedInputId && !search.results.length)
              search.search({
                query: 'Input #' + meta.changedInputId,
                reason: 'Read the change that triggered this schedule'
              })
            await runAgents({
              prompts,
              search,
              originalId: worker ? undefined : input.id,
              worker,
              system: workerSystem || undefined,
              templates: dreaming
                ? ['dreamer/dreamer_agent', 'dreamer/rules', 'worker_rules', 'dreamer/' + meta.name]
                : worker
                  ? [command ? 'schedule_follow_up' : 'schedule_agent', 'worker_rules']
                  : undefined,
              actions: {
                displayProject:
                  meta.job?.target || (dreaming ? '@memory' : source?.project || options.fallback),
                editTarget,
                trackCall: (call) => {
                  attemptedCall = call
                },
                options,
                connections,
                extras,
                bash: !options.sandbox || process.platform === 'darwin',
                context: {
                  ...(fileId && { fileInputId: input.id }),
                  ...(!worker && source && { recentDecisions: recentDecisions(this.b, input, source.id) }),
                  ...(dreaming && meta.name === 'anticipation' && { openTasks: taskReview(this.app.files) }),
                  ...(meta.changedInputId && { changedInputId: meta.changedInputId }),
                  ...(worker
                    ? {
                        worker: input.topic,
                        ...(dreaming && {
                          activity: meta.name,
                          reviewEvidence: evidence,
                          characterLimits: dreamLimits(options)
                        }),
                        project: meta.job?.target,
                        ownerCommand: meta.ownerCommand,
                        previousActivity,
                        now: event.created + ' UTC'
                      }
                    : command
                      ? {
                          ownerCommand: meta.ownerCommand,
                          previousActivity: this.priorActivity(input.id, event.id, models)
                        }
                      : {}),
                  ...(extras.length ? { extraReadOnlyFiles: extras } : {}),
                  ...(connections.length ? { connections } : {})
                },
                binding: signature([models, projects, grants, options.sandbox, options.workspaceTools]),
                ...agentActions(this, 'proposer', boundEvent, projects, extras),
                validate: (call) => {
                  // A full replacement must not overwrite edits made while the model was running.
                  if (
                    dreaming &&
                    call.tool.startsWith('workspace.') &&
                    call.project === '@memory' &&
                    Object.hasOwn(dreamLimits(options), call.path) &&
                    markdown[call.path] !== this.app.files.read(call.path, '@memory')
                  )
                    throw Error('Review changed')
                  const config = this.app.options()
                  if (decide(config, 'proposer', call, meta.worker) === 'off')
                    throw Error(proposalError(call, config))
                }
              },
              api: this.api,
              vault: this.vault,
              bus: this.b,
              id: event.id,
              models,
              eligible,
              fields: !worker && input.topic === 'email.received' && raw.from ? { sender: raw.from } : {},
              fileId,
              source: worker
                ? input.topic
                : input.topic === 'email.received'
                  ? 'email'
                  : input.topic === 'file.changed'
                    ? 'file change'
                    : input.topic === 'plugin.input'
                      ? plugins[meta.source]?.trigger?.label || 'tool input'
                      : 'calendar change',
              time: input.created + ' UTC',
              markdown,
              meta,
              text,
              note,
              description: dreaming ? jobs[meta.name] : (meta.job?.title ?? meta.description),
              projects
            })
            if (cancelled()) continue
            if (
              (!worker || dreaming) &&
              !this.b.one("SELECT 1 FROM events WHERE id=? AND state='waiting_approval'", event.id)
            )
              queueReflection(this, event.id, models.chat)
            // Actions are submitted as they are recorded. Only the eligibility report remains.
            if (!eligible()) this.b.log(event.id, { outcome: 'Review stopped because permissions changed' })
          } else this.b.log(event.id, { outcome: 'Agent review disabled or scope changed' })
        } catch (error) {
          if (cancelled()) continue
          recordFailure(this.b, event.id, error, attemptedCall)
        }
        // A run may record several operations. Keep deterministic maintenance for reply-only turns.
        if (
          dreaming &&
          this.b.one('SELECT state FROM events WHERE id=?', event.id).state !== 'disclosure' &&
          !command &&
          eligible() &&
          !this.b.one('SELECT 1 FROM operations WHERE event=?', event.id)
        ) {
          try {
            await this.maintain(event, meta, models)
            this.app.flushWrites()
          } catch {
            this.b.log(event.id, { actor: 'dream', outcome: 'Dreamer maintenance failed' })
            this.b.run("UPDATE events SET state='failed' WHERE id=?", event.id)
          }
        }
        this.b.run(
          "UPDATE operations SET state='blocked' WHERE event=? AND state='inspection_ready'",
          event.id
        )
        this.b.run("UPDATE events SET state='done' WHERE id=? AND state='agent'", event.id)
        if (dreaming && !command) recordDream(this.app, event, evidence)
      }
      return queued.length > 0
    } finally {
      this.agentsBusy = false
    }
  }

  async maintain(event, meta, models) {
    const cap = this.app.options().dreamMemoryLimit
    let call = dream(this.app, event, meta.name)
    if (call && call.after.length > cap) {
      // Never grow the file silently: error visibly, then force a read-and-condense turn.
      this.b.log(event.id, {
        actor: 'dream',
        tainted: true,
        valid: false,
        outcome: `Memory update exceeds the ${cap}-character MEMORY.md cap. Read the file and condense it.`
      })
      call = await this.condense(event, call, models, cap)
    }
    if (call) {
      try {
        this.app.submit(event, 'dream', call)
      } catch {
        this.b.log(event.id, { actor: 'dream', outcome: 'Proposal rejected by policy' })
      }
    }
  }

  // Include the new declarations and retain the original base. The maintenance policy also applies to condensed drafts.
  async condense(event, call, models, cap) {
    try {
      const reply = await this.api.complete(
        models.chat,
        this.vault.read(models.chat),
        this.app.files.prompts.condensePrompt(cap),
        JSON.stringify({ job: call.job, cap, proposed: call.after })
      )
      const after = String(reply).trim()
      if (!after || after.length > cap) {
        this.b.log(event.id, {
          actor: 'dream',
          tainted: true,
          valid: false,
          outcome: `Condensed memory is empty or exceeds the ${cap}-character cap. Left unapplied.`
        })
        return null
      }
      if (digest(this.app.files.read('MEMORY.md', '@memory')) !== call.base) throw Error('Memory changed')
      return { ...call, after, draft: true }
    } catch {
      this.b.log(event.id, { actor: 'dream', outcome: 'Condensation turn failed. Memory left unapplied.' })
      return null
    }
  }

  async evaluate() {
    if (this.evaluating) return false
    this.evaluating = true
    let changed = false
    try {
      const expired = this.app.checkApprovals()
      changed = (await this.agents()) || expired
      for (const op of this.b.all(
        "SELECT * FROM operations WHERE state='evaluating' ORDER BY event LIMIT 10"
      )) {
        changed = true
        const plan = JSON.parse(op.plan)
        const model = activeModels(this.list()).review
        const event = this.b.one('SELECT * FROM events WHERE id=?', op.event)
        const meta = JSON.parse(event.metadata)
        let state = 'blocked'
        const eligible = () =>
          model &&
          signature(model) === plan.model &&
          modelSignature(activeModels(this.list()).review ?? null) === plan.model &&
          digest(op.plan) === op.token &&
          plan.event === op.event &&
          op.actor === 'proposer' &&
          plan.call.tool === 'projects.create_task' &&
          decide(this.app.options(), op.actor, plan.call) !== 'off' &&
          this.app.inScope(plan, op.actor)
        const options = eligible() ? ['review', 'skip'] : []
        if (model && this.busy.has(model.id)) continue
        this.b.log(op.event, {
          gate: 'request',
          options,
          outcome: options.length ? 'Model options · ' + options.join(' or ') : 'Model request blocked'
        })
        if (options.length) {
          const summary = {
            options,
            context: meta.description,
            source: meta.source,
            change: meta.change,
            call: plan.call
          }
          this.busy.add(model.id)
          try {
            const choice = reviewChoice(
              model.provider === 'jev'
                ? await this.api.jevChoice(
                    model,
                    this.vault.read(model),
                    summary,
                    this.app.files.prompts.reviewInstruction
                  )
                : await this.api.complete(
                    model,
                    this.vault.read(model),
                    this.app.files.prompts.reviewSystem,
                    JSON.stringify(summary)
                  )
            )
            const valid = eligible()
            this.b.log(op.event, {
              model: model.name,
              tainted: true,
              gate: 'answer',
              choice,
              outcome: valid ? 'Model returned · ' + choice : 'Permission changed · blocked'
            })
            if (valid) {
              const policy = decide(this.app.options(), op.actor, plan.call)
              state =
                choice === 'skip'
                  ? 'skipped'
                  : policy === 'allow' && !meta.historical
                    ? 'authorised'
                    : 'pending'
            }
          } catch {
            this.b.log(op.event, {
              gate: 'answer',
              tainted: true,
              outcome: 'Model failed or returned an invalid choice'
            })
            state = 'failed'
          } finally {
            this.busy.delete(model.id)
          }
        }
        this.b.transaction(() => {
          if (!this.b.one("SELECT 1 FROM operations WHERE token=? AND state='evaluating'", op.token)) {
            state = 'superseded'
            return
          }
          // A review can turn an evaluating task into an approval requirement
          // after a permission change. One decision per input: never queue a
          // second approval behind an outstanding one. Exclude this operation.
          if (state === 'pending' && pendingApproval(this.b, op.event, op.token)) {
            this.b.log(op.event, { outcome: 'Approval already pending for this input · not queued' })
            state = 'blocked'
          }
          this.b.run("UPDATE operations SET state=? WHERE token=? AND state='evaluating'", state, op.token)
          this.b.log(op.event, { state })
        })
        if (state === 'authorised') {
          const latest = JSON.stringify({ ...plan, ...this.app.files.plan(plan.call, op.event) })
          const token = digest(latest)
          this.b.run(
            "UPDATE operations SET token=?,plan=? WHERE token=? AND state='authorised'",
            token,
            latest,
            op.token
          )
          this.app.execute(token)
        }
      }
    } finally {
      this.evaluating = false
    }
    return changed
  }

  steer(id, text) {
    const pending = this.b.steerable?.get(id)
    if (!pending) throw Error('This request has finished. Send a new message.')
    if (typeof text !== 'string' || !text.trim() || text.length > 8000)
      throw Error('Enter a message up to 8000 characters.')
    pending.push(this.recordSteer(id, text))
  }

  recordSteer(id, text) {
    const entry = { steerId: randomUUID(), text: text.trim() }
    this.b.log(id, { actor: 'owner', steerId: entry.steerId, steer: entry.text, outcome: 'Steering' })
    return entry
  }

  withdrawSteer(id, steerId, outcome) {
    if (
      !this.b.run(
        `UPDATE trace SET detail=? WHERE event=? AND json_extract(detail,'$.steerId')=?`,
        JSON.stringify({ actor: 'owner', outcome }),
        id,
        steerId
      ).changes
    )
      throw Error('Message is no longer waiting.')
  }

  withdrawQueued(id) {
    // Preserve the event number and deduplication key, as in retention.
    if (
      !this.b.run(
        `UPDATE events SET topic='expired',state='cancelled',metadata='{}',parent=NULL
        WHERE id=? AND state='after_yield' AND topic IN ('chat.received','proposer.command')`,
        id
      ).changes
    )
      throw Error('Message is no longer waiting. Check the latest chat.')
    this.b.run('DELETE FROM trace WHERE event=?', id)
  }

  cancelQueued(id, steerId) {
    if (!Number.isSafeInteger(id)) throw Error('Invalid message ID.')
    if (steerId !== undefined) {
      const pending = this.b.steerable?.get(id)
      const index = pending?.findIndex((item) => item.steerId === steerId) ?? -1
      if (index < 0) throw Error('Message is no longer waiting. Check the latest chat.')
      this.withdrawSteer(id, steerId, 'Steering cancelled')
      pending.splice(index, 1)
    } else this.b.transaction(() => this.withdrawQueued(id))
    this.b.onStep?.()
  }

  moveQueued(thread, id, target, steerId) {
    const pending = this.b.steerable?.get(target)
    if (!pending || !this.b.activeChats?.has(target)) throw Error('The turn has changed.')
    // Use the host's text and original turn. A stale phone view must never
    // redirect an instruction to a different thread, model or project.
    const active = this.b.one(`SELECT metadata FROM events WHERE id=? AND topic='chat.received'`, target)
    const meta = JSON.parse(active.metadata)
    if (
      meta.thread !== thread ||
      !this.app.modelActive(meta.model) ||
      !this.b.one('SELECT id FROM threads WHERE id=? AND project=? AND archived=0', thread, meta.project)
    )
      throw Error('Chat settings changed.')
    if (steerId !== undefined) {
      const index = pending.findIndex((item) => item.steerId === steerId)
      if (id !== target || index < 0) throw Error('Steering message no longer waiting.')
      const { text } = pending[index]
      this.b.transaction(() => {
        this.withdrawSteer(id, steerId, 'Moved to After yield')
        this.app.publishChat(text, thread, localCommand.test(text.trim()) ? null : meta.model, 0, null, true)
      })
      pending.splice(index, 1)
    } else {
      const entry = this.b.transaction(() => {
        const row = this.b.one(
          "SELECT metadata FROM events WHERE id=? AND topic='chat.received' AND state='after_yield'",
          id
        )
        const queued = row && JSON.parse(row.metadata)
        if (
          !queued ||
          queued.thread !== thread ||
          queued.project !== meta.project ||
          (queued.model && queued.model !== meta.model)
        )
          throw Error('Queued message unavailable.')
        this.withdrawQueued(id)
        return this.recordSteer(target, queued.text)
      })
      pending.push(entry)
    }
    this.b.onStep?.()
  }

  queueChat(thread, text) {
    const model = activeModels(this.list()).chat
    if (!model || typeof text !== 'string') throw Error('Enable a chat model first.')
    return this.app.chat(
      text,
      thread,
      localCommand.test(text.trim()) ? null : modelSignature(model),
      0,
      null,
      true
    )
  }

  async chat(...args) {
    return this.startChat(...args)
  }

  // Reject invalid sends synchronously before acknowledging them to the phone.
  startChat(text, thread = 'main', round = 0, previous = null) {
    const model = activeModels(this.list()).chat
    if (!model || localCommand.test(text.trim())) {
      const id = this.app.chat(text, thread)
      this.app.drain()
      return id
    }
    if (this.busy.has(model.id)) throw Error('Model busy. Please try again.')
    const id = this.app.chat(text, thread, modelSignature(model), round, previous)
    return this.runChat(model, id)
  }

  async retryChat(id) {
    if (!Number.isSafeInteger(id)) throw Error('Invalid message ID.')
    const { event, steps } = this.b.trace(id)
    if (!event) throw Error('Chat message unavailable.')
    const metadata = JSON.parse(event.metadata)
    if (!canRetryChat(this.b, { ...event, metadata }, steps))
      throw Error('This chat message cannot be retried.')
    const model = activeModels(this.list()).chat
    if (!model) throw Error('Enable a chat model first.')
    if (this.busy.has(model.id)) throw Error('Model busy. Please try again.')
    const next = this.app.chat(metadata.text, metadata.thread, modelSignature(model), 0, id)
    for (const step of steps)
      if (step.actor === 'owner' && step.steer)
        this.b.log(next, { actor: 'owner', steer: step.steer, outcome: 'Steering' })
    this.b.log(next, { actor: 'owner', outcome: 'Continued from #' + id })
    return this.runChat(model, next)
  }

  async runChat(model, id) {
    const active = (this.b.activeChats ??= new Set())
    active.add(id)
    this.busy.add(model.id)
    try {
      const event = this.b.one('SELECT * FROM events WHERE id=?', id)
      try {
        await assistantTurn(this, event)
      } catch (error) {
        // Rebuild context once, only for an unanswered request to the same model.
        const meta = JSON.parse(event.metadata)
        if (
          error.message !== 'Workspace access changed' ||
          !this.app.options().chat ||
          !this.app.modelActive(meta.model) ||
          !this.latestChat(meta.thread, id) ||
          !canRepeatChat(this.b, id, this.b.trace(id).steps)
        )
          throw error
        this.b.log(id, { actor: 'pa', outcome: 'Settings changed. Retrying with current permissions.' })
        await assistantTurn(this, event)
      }
      if (this.b.one('SELECT state FROM events WHERE id=?', id).state !== 'waiting_approval')
        queueReflection(this, id, model, JSON.parse(event.metadata).thread)
    } catch (error) {
      this.b.log(id, {
        actor: 'pa',
        tainted: true,
        gate: 'answer',
        reply: 'Could not finish this turn. ' + modelError(error),
        error: modelError(error)
      })
    } finally {
      active.delete(id)
      this.b.onStep?.()
      this.busy.delete(model.id)
    }
    if (
      this.b.one(
        "SELECT event FROM operations WHERE event=? AND state='executed' AND json_type(plan,'$.wait') IS NULL",
        id
      )
    )
      await this.continueChat(id)
    return id
  }

  latestChat(thread, id) {
    return this.app.latestChat(thread, id)
  }

  async continueChat(eventId) {
    let event = this.b.one('SELECT * FROM events WHERE id=?', eventId)
    if (event.topic === 'proposal.requested')
      event = this.b.one('SELECT * FROM events WHERE id=?', event.parent)
    const meta = JSON.parse(event.metadata)
    if (
      event.topic === 'chat.received' &&
      this.app.chatTurns(event.id) < this.app.options().toolBudget &&
      !pendingApproval(this.b, event.id) &&
      meta.model &&
      this.app.options().chat &&
      this.app.modelActive(meta.model) &&
      this.latestChat(meta.thread, event.id)
    ) {
      try {
        await this.chat('', meta.thread, meta.round + 1, event.id)
      } catch {
        this.b.log(event.id, { outcome: 'Completed. Send another message to continue.' })
      }
    }
  }

  decision(token, approve) {
    return this.execution.decision(token, approve)
  }
  settleCard(token, approve) {
    return this.execution.settleCard(token, approve)
  }
  followUp(settled) {
    return this.execution.followUp(settled)
  }
  desktopDecision(token, approve) {
    return this.execution.decision(token, approve, { card: true })
  }
  stageOutput(id, call, chatEvent, proposer, fallbackOf) {
    return this.execution.stageOutput(id, call, chatEvent, proposer, fallbackOf)
  }
  deliverAllowed(entry) {
    return this.execution.deliverAllowed(entry)
  }
  proposeOutput(id, call, chatEvent, proposer) {
    return this.execution.proposeOutput(id, call, chatEvent, proposer)
  }
  review(token, approve) {
    return this.execution.review(token, approve)
  }
  failedSearch(token) {
    return this.execution.failedSearch(token)
  }
  saveSearchPage(token, body) {
    return this.execution.saveSearchPage(token, body)
  }
}
