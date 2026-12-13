import { activeModels } from './models.js'
import { localCommand, assistantTurn, modelSignature } from './assistant.js'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs'
import {
  fields,
  outputs,
  validateConnection,
  validateOutput,
  jevChoice,
  reviewChoice,
  complete,
  poll,
  deliver
} from './connectors.js'
import { digest, decide } from './policy.js'

const signature = (c) => digest(JSON.stringify(c))
const identity = (c) =>
  JSON.stringify([c.type, c.host, c.port, c.user, c.mailbox, c.smtp, c.smtpPort, c.from, c.path, c.url])
const location = (c) => (c.type === 'mail' ? c.from + ' via ' + c.smtp : c.path || c.url)
function modelError(error) {
  if (error.name === 'TimeoutError') return 'Model timed out. Check that the server has loaded the model.'
  if (/^HTTP (401|403)$/.test(error.message)) return 'Check the model API key and permissions.'
  if (error.message === 'HTTP 404') return 'Check the model ID and API base URL (usually ending in /v1).'
  if (
    error instanceof SyntaxError ||
    /^(Invalid PA response|Invalid model (choice|response|reply)|Expected one complete model response)$/.test(
      error.message
    )
  )
    return 'Unexpected model response. Check the API format and model capabilities.'
  return cleanError(error.cause?.code ? error.cause : error)
}
const cleanError = (error) =>
  /^HTTP \d+$|^Watch outside|^Select an existing|^Watch a smaller/.test(error.message)
    ? error.message
    : {
        EAUTH: 'Authentication failed',
        ENOTFOUND: 'Host not found',
        ECONNREFUSED: 'Connection refused',
        ENOENT: 'Path missing',
        EEXIST: 'Already exists',
        EACCES: 'Permission denied'
      }[error.code] || 'Check endpoint, credentials and connectivity'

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
    this.api = { poll, deliver, complete, jevChoice, ...adapters }
    this.busy = new Set()
    this.b.db
      .exec(`CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY, target TEXT, cursor TEXT, checked INTEGER, status TEXT);
      UPDATE operations SET state='uncertain' WHERE state='dispatching';`)
  }
  list() {
    return this.app.files.connections()
  }
  find(id) {
    return this.list().find((c) => c.id === id)
  }
  snapshot() {
    return {
      connections: this.list(),
      connectionBase: digest(this.app.files.read('connections.json', '@config')),
      status: this.b.all('SELECT id,checked,status FROM sources'),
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
        'interval',
        'enabled',
        'project',
        ...fields[type],
        ...outputs[type]
      ]) {
        const v = value[key]
        if (['enabled', 'workspace'].includes(key)) c[key] = v === true
        else if (['port', 'smtpPort', 'interval'].includes(key)) c[key] = Number(v)
        else c[key] = typeof v === 'string' ? v.trim() : ''
      }
      if (type === 'model' && !c.provider) c.provider = 'regular'
      validateConnection(c, this.app.files.projects())
      if (
        type === 'model' &&
        c.enabled &&
        next.some((m) => m.type === 'model' && m.enabled && (m.provider ?? 'regular') === c.provider)
      )
        throw Error('Pause the other enabled model of this type first')
      if (type !== 'watcher') {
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
    if (remove || !prior || identity(prior) !== identity(this.find(id)))
      this.b.run('DELETE FROM sources WHERE id=?', id)
    else this.b.run('UPDATE sources SET checked=0 WHERE id=?', id)
    return id
  }
  async sync(id, action = 'sync') {
    const c = this.find(id)
    if (!c || this.busy.has(id)) throw Error('Connection busy or missing')
    const test = action === 'test',
      latest = action === 'latest'
    if (!test && (!c.enabled || c.type === 'model' || (c.type === 'mail' && !this.app.options().email)))
      throw Error('Enable the input first')
    if (latest && c.type !== 'mail') throw Error('Select a mailbox')
    this.busy.add(id)
    const target = digest(identity(c))
    const old = this.b.one('SELECT * FROM sources WHERE id=?', id)
    let cursor = old?.target === target ? JSON.parse(old.cursor) : null
    let status
    try {
      const response = await this.api.poll(c, this.vault.read(c), this.home, test ? null : cursor, latest)
      if (signature(this.find(id)) !== signature(c)) throw Error('Settings changed')
      if (test) {
        status = 'Connected'
        if (c.enabled && !cursor && response.cursor) {
          cursor = response.cursor
          status = 'Connected · listening for new changes'
        }
      } else {
        const baseline = !cursor && !latest
        const records = response.records
        this.b.transaction(() => {
          for (const record of records) this.app.ingest(c, record, latest)
          this.store(id, target, response.cursor, 'Processing')
        })
        cursor = response.cursor
        this.app.drain()
        status = baseline ? 'Listening for new changes' : records.length + ' input(s) checked'
      }
    } catch (error) {
      status = 'Failed · ' + (c.type === 'model' ? modelError(error) : cleanError(error))
    } finally {
      this.busy.delete(id)
    }
    this.store(id, target, cursor, status)
    return status
  }
  store(id, target, cursor, status) {
    this.b.run(
      'INSERT OR REPLACE INTO sources VALUES(?,?,?,?,?)',
      id,
      target,
      JSON.stringify(cursor ?? null),
      Date.now(),
      status
    )
  }
  async background() {
    if (this.running) return false
    this.running = true
    let changed = false
    try {
      const now = Date.now()
      const due = this.list().filter(
        (c) =>
          c.enabled &&
          c.type !== 'model' &&
          !this.busy.has(c.id) &&
          (c.type !== 'mail' || this.app.options().email) &&
          now - (this.b.one('SELECT checked FROM sources WHERE id=?', c.id)?.checked || 0) >=
            c.interval * 1000
      )
      await Promise.allSettled(due.map((c) => this.sync(c.id)))
      changed = due.length > 0
      return (await this.evaluate()) || changed
    } finally {
      this.running = false
    }
  }

  async evaluate() {
    if (this.evaluating) return false
    this.evaluating = true
    let changed = false
    try {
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
                ? await this.api.jevChoice(model, this.vault.read(model), summary)
                : await this.api.complete(
                    model,
                    this.vault.read(model),
                    'Evaluate the fixed review task against the source context. Return exactly review or skip. No tools or other text.',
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
        this.b.run("UPDATE operations SET state=? WHERE token=? AND state='evaluating'", state, op.token)
        this.b.log(op.event, { state })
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

  async chat(text, thread = 'main', round = 0, previous = null) {
    const model = activeModels(this.list()).chat
    if (!model || localCommand.test(text.trim())) {
      const id = this.app.chat(text, thread)
      this.app.drain()
      return id
    }
    if (this.busy.has(model.id)) throw Error('Model busy. Please try again.')
    const id = this.app.chat(text, thread, modelSignature(model), round, previous)
    this.busy.add(model.id)
    try {
      await assistantTurn(this, model, this.b.one('SELECT * FROM events WHERE id=?', id))
    } catch (error) {
      this.b.log(id, {
        actor: 'pa',
        tainted: true,
        gate: 'answer',
        reply:
          'Could not finish this turn. ' +
          modelError(error) +
          (model.workspace
            ? ' Workspace mode requires structured JSON replies. Try turning off PA workspace and tools for ordinary chat.'
            : ''),
        error: cleanError(error)
      })
    } finally {
      this.busy.delete(model.id)
    }
    if (this.b.one("SELECT event FROM operations WHERE event=? AND state='executed'", id))
      await this.continueChat(id)
    return id
  }

  async decision(token, approve) {
    const op = this.b.one('SELECT * FROM operations WHERE token=?', token)
    const state =
      op?.actor === 'external' ? await this.review(token, approve) : this.app.review(token, approve)
    if (state === 'executed') await this.continueChat(op.event)
    return state
  }

  async continueChat(eventId) {
    const event = this.b.one('SELECT * FROM events WHERE id=?', eventId)
    const meta = JSON.parse(event.metadata)
    if (
      event.topic === 'chat.received' &&
      meta.round < 3 &&
      meta.model &&
      this.app.options().chat &&
      this.app.modelActive(meta.model) &&
      this.b.one('SELECT id FROM threads WHERE id=? AND archived=0', meta.thread) &&
      !this.b.one(
        "SELECT id FROM events WHERE topic='chat.received' AND json_extract(metadata,'$.thread')=? AND id>?",
        meta.thread,
        event.id
      )
    ) {
      try {
        await this.chat('', meta.thread, meta.round + 1, event.id)
      } catch {
        this.b.log(event.id, { outcome: 'Completed. Send another message to continue.' })
      }
    }
  }

  async chatOutput(thread, id, call) {
    const c = this.find(id)
    if (!c || !outputs[c.type].includes(call.tool) || !['ask', 'allow'].includes(c[call.tool]))
      throw Error('Output disabled')
    validateOutput(c, call)
    if (this.busy.has(id)) throw Error('Connection busy')
    const eventId = this.app.chat('Use ' + c.name + ' · ' + call.tool, thread)
    this.b.run("UPDATE events SET state='done' WHERE id=?", eventId)
    return this.proposeOutput(id, call, this.b.one('SELECT * FROM events WHERE id=?', eventId))
  }

  async proposeOutput(id, call, chatEvent = null) {
    const c = this.find(id)
    if (!c || !outputs[c.type].includes(call.tool) || !['allow', 'ask'].includes(c[call.tool]))
      throw Error('Output disabled')
    if (this.busy.has(id)) throw Error('Connection busy. Try again shortly.')
    validateOutput(c, call)
    const policy = chatEvent && JSON.parse(chatEvent.metadata).model ? 'ask' : c[call.tool]
    const token = this.b.transaction(() => {
      const e =
        chatEvent || this.b.publish('output.requested', randomUUID(), { connection: c.name, tool: call.tool })
      this.b.run("UPDATE events SET state='done' WHERE id=?", e.id)
      const plan = JSON.stringify({
        external: true,
        ...(chatEvent ? { pa: true } : {}),
        event: e.id,
        call,
        connection: id,
        destination: location(c),
        binding: signature(c),
        uid: randomUUID()
      })
      const token = digest(plan)
      this.b.run("INSERT INTO operations VALUES(?,?,'external',?,'pending',0)", token, e.id, plan)
      this.b.log(e.id, { selected: call, gate: 'proposal', policy, destination: location(c) })
      return token
    })
    if (policy === 'allow') return this.review(token, true)
    return 'pending'
  }
  async review(token, approve) {
    const b = this.b
    const op = b.one("SELECT * FROM operations WHERE token=? AND actor='external' AND state='pending'", token)
    if (!op || typeof approve !== 'boolean' || digest(op.plan) !== token) throw Error('Invalid approval')
    const plan = JSON.parse(op.plan),
      c = this.find(plan.connection)
    const finish = (state) =>
      b.transaction(() => {
        b.run('UPDATE operations SET state=? WHERE token=?', state, token)
        b.log(op.event, { state, token })
        return state
      })
    if (!approve) return finish('rejected')
    const event = b.one('SELECT metadata FROM events WHERE id=?', op.event)
    const model = JSON.parse(event.metadata).model
    if (
      (plan.pa && (!this.app.options().chat || (model && !this.app.modelActive(model)))) ||
      !c ||
      signature(c) !== plan.binding ||
      !['ask', 'allow'].includes(c[plan.call.tool])
    )
      return finish('blocked')
    if (this.busy.has(c.id)) throw Error('Connection busy. Try again shortly.')
    if (
      !b.run(
        "UPDATE operations SET state='dispatching',approved=? WHERE token=? AND state='pending'",
        Number(!!model || c[plan.call.tool] === 'ask'),
        token
      ).changes
    )
      throw Error('Already processed')
    this.busy.add(c.id)
    try {
      b.log(op.event, {
        gate: 'execution',
        actor: model || c[plan.call.tool] === 'ask' ? 'owner' : 'policy',
        state: 'dispatching'
      })
      await this.api.deliver(c, this.vault.read(c), this.home, plan.call, plan.uid)
      return finish('executed')
    } catch (error) {
      b.log(op.event, { error: cleanError(error) })
      return finish(c.type === 'watcher' ? 'failed' : 'uncertain')
    } finally {
      this.busy.delete(c.id)
    }
  }
}
