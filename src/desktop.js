import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { canRetry, retryReview } from './review-failure.js'
import { expire } from './retention.js'
import { workerRuns, taskJobs, editJob, dueTasks } from './jobs.js'
import { schedules, scheduleJob, runDream, nightDreams } from './dream.js'
import { randomUUID } from 'node:crypto'
import { digest, validProject } from './policy.js'
import { App } from './app.js'
import { settings } from './settings.js'
import { editable } from './workspace.js'
import { contactSettings, updateContact } from './contacts.js'
import { disclose, disclosures } from './agents.js'
import { describe } from './reader.js'

// The flags the fixed reader derived, recomputed for the owner's trace view.
const signalsFor = (b, id) => {
  const event = b.one('SELECT topic FROM events WHERE id=?', id)
  const row = event && b.one('SELECT raw FROM quarantine WHERE event=?', id)
  if (!row) return null
  const raw = JSON.parse(row.raw)
  const text =
    event.topic === 'file.changed'
      ? [raw.body, raw.diff, raw.content].filter(Boolean).join('\n')
      : event.topic === 'calendar.changed'
        ? 'event ' + raw.body
        : raw.body
  return describe(typeof text === 'string' ? text : '')
}

export class Desktop {
  constructor(root, sample = false) {
    this.app = new App(root)
    this.sample = sample
    if (sample && !this.app.bus.one('SELECT id FROM events LIMIT 1')) this.seed()
    this.app.drain()
  }

  seed() {
    const app = this.app
    const projects = [
      [
        'summer-holiday',
        'Summer holiday',
        'Plan a week on the coast. Keep flight tickets and accommodation together.',
        ['Compare train times to the airport', 'Check passport expiry dates', 'Book the cottage']
      ],
      [
        'home-studio',
        'Home studio',
        'Make a quiet, comfortable space for recording.',
        ['Measure the desk wall', 'Order acoustic panels', 'Choose a microphone', 'Clear the spare room']
      ],
      [
        'reading-list',
        'Reading list',
        'Collect recommendations for the book club.',
        ['Pick next month’s book', 'Return library books']
      ]
    ]
    for (const [id, title, goal, tasks] of projects) {
      if (!app.files.projects().includes(id)) app.files.create(id)
      app.save(id, 'PROJECT.md', '', '# ' + title + '\n\n' + goal)
      app.save(
        id,
        'TASKS.md',
        '',
        tasks.map((text, i) => (i === tasks.length - 1 ? '- [x] ' : '- [ ] ') + text).join('\n') + '\n'
      )
    }
    app.chat('projects')
    app.receive({ id: 'demo2', from: 'club@example.test', body: 'Our next meeting is on Thursday.' })
    app.receive({ id: 'demo1', from: 'air@example.test', body: 'Please confirm your flight booking.' })
    app.drain()
  }

  cleanup(now) {
    const options = this.app.options()
    const key = [options.eventDays, options.conversationDays].join('/')
    if (this.cleanupKey === key && now.getTime() < this.nextCleanup) return false
    const count = (options.eventDays || options.conversationDays) && expire(this.app.bus, options, now)
    this.nextCleanup = now.getTime() + 3600000
    this.cleanupKey = key
    return count > 0
  }

  schedule(now = new Date()) {
    const expired = this.app.bus.expireApprovals()
    const dreams = nightDreams(this.app, now)
    const tasks = dueTasks(this.app, now)
    const changed = this.cleanup(now) || tasks || dreams || expired
    return changed
  }

  snapshot() {
    this.app.bus.expireApprovals()
    const { files, bus } = this.app
    const docs = (id, names) => Object.fromEntries(names.map((file) => [file, files.read(file, id)]))
    const projects = [
      {
        id: '@memory',
        name: 'Personal memory',
        entries: files.inventory('@memory'),
        docs: docs('@memory', ['PROJECT.md', 'TASKS.md'])
      },
      ...files
        .projects()
        .map((id) => ({ id, entries: files.inventory(id), docs: docs(id, ['PROJECT.md', 'TASKS.md']) }))
    ]
    const events = bus
      .all(
        `SELECT e.*,o.state AS action FROM events e LEFT JOIN operations o
      ON e.id=o.event WHERE e.parent IS NULL AND e.topic!='expired' ORDER BY e.id DESC`
      )
      .map((e) => ({
        ...e,
        metadata: JSON.parse(e.metadata),
        steps: bus.trace(e.id).steps,
        commands: bus.all(
          "SELECT e.id,e.state,count(t.rowid) AS steps FROM events e LEFT JOIN trace t ON t.event=e.id WHERE e.parent=? AND e.topic='proposer.command' GROUP BY e.id ORDER BY e.id",
          e.id
        )
      }))
    return {
      threads: bus.all('SELECT * FROM threads ORDER BY rowid DESC'),
      jobs: taskJobs(files),
      jobBase: files.read('jobs.json', '@config'),
      schedules: schedules(files),
      scheduleBase: digest(files.read('schedules.json', '@config')),
      sample: this.sample,
      projects,
      memory: files.inventory('@memory'),
      dreamer: files.inventory('@dreamer'),
      events,
      ...contactSettings(bus),
      pending: this.app.pending().map((op) => ({
        ...op,
        stale:
          !op.external &&
          !op.inspection &&
          ((op.sandbox === false && this.app.options().sandbox) || op.base !== digest(files.readPlan(op)))
      })),
      options: this.app.options(),
      config: files.read('policy.json', '@config')
    }
  }

  dispatch(command, data = {}) {
    const a = this.app,
      b = a.bus
    let result
    switch (command) {
      case 'thread':
        result = a.thread(data)
        break
      case 'job':
        editJob(a, data, randomUUID())
        break
      case 'schedule':
        scheduleJob(a, data)
        break
      case 'dream':
        result = runDream(a, data.name)
        break
      case 'dreams':
        result = nightDreams(a, new Date(), true)
        break
      case 'deleteProject': {
        const id = data.id
        if (!validProject(id) || !a.files.projects().includes(id)) throw Error('Unknown project')
        if (taskJobs(a.files).some((job) => job.target === id)) throw Error('Jobs still target this project')
        if (a.pending().some((op) => op.call.project === id))
          throw Error('Approvals pending for this project')
        rmSync(join(a.files.root, 'projects', id), { recursive: true, force: true })
        result = true
        break
      }
      case 'snapshot':
        break
      case 'refreshProposal':
        result = a.refreshProposal(data.token)
        break
      case 'contactRequests':
        b.expireApprovals()
        return { result: b.all('SELECT event,address,domain FROM contact_requests ORDER BY event DESC') }
      case 'contact':
        updateContact(b, data)
        break
      case 'review':
        result = a.review(data.token, data.approve)
        break
      case 'declineAll':
        result = a.declineAll()
        break
      case 'folder':
        a.files.folder(data.file, data.id)
        break
      case 'document':
        if (
          (data.id !== '@memory' && data.id !== '@dreamer' && !a.files.projects().includes(data.id)) ||
          !editable(data.file) ||
          a.files.exists(data.file, data.id)
        )
          throw Error('Choose a new text filename')
        a.save(data.id, data.file, '', '')
        break
      case 'readDocument':
        if (!a.files.inventory(data.id).some((e) => e.file === data.file && e.editable))
          throw Error('Choose an editable document')
        return { result: a.files.read(data.file, data.id) }
      case 'save':
        if (
          data.id !== '@memory' &&
          data.id !== '@dreamer' &&
          (!a.files.projects().includes(data.id) ||
            !editable(data.file) ||
            typeof data.after !== 'string' ||
            Buffer.byteLength(data.after) > 500000)
        )
          throw Error('Choose a text file up to 500 KB')
        if (data.id === '@config') throw Error('Use settings')
        a.save(data.id, data.file, data.base, data.after)
        break
      case 'create': {
        if (typeof data.title !== 'string' || !/^.{1,56}$/.test(data.title)) throw Error('Invalid name')
        const id = data.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
        a.files.create(id)
        a.save(id, 'PROJECT.md', '', '# ' + data.title + '\n')
        result = id
        break
      }
      case 'sandbox': {
        if (typeof data.enabled !== 'boolean') throw Error('Choose a sandbox setting')
        b.run("INSERT OR REPLACE INTO owner_controls VALUES('sandbox',?)", Number(data.enabled))
        break
      }
      case 'settings': {
        const options = a.options()
        if (data.key === 'sandbox' || !Object.hasOwn(options, data.key)) throw Error('Unknown option')
        const next = { ...a.files.policy(), [data.key]: data.value }
        // The old master switch disabled all tools. Preserve that choice for
        // every other tool when an owner enables the first individual one.
        if (!options.workspaceTools && data.key.startsWith('workspace') && data.key !== 'workspaceTools') {
          for (const key of Object.keys(options))
            if (key.startsWith('workspace') && key !== data.key) next[key] = 'off'
          next.workspaceTools = true
        }
        settings(next, a.files.projects())
        a.save('@config', 'policy.json', data.base, JSON.stringify(next, null, 2) + '\n')
        break
      }
      case 'email':
        result = a.receive({ id: randomUUID(), from: data.from, body: data.body })
        a.drain()
        break
      case 'chat':
        result = a.chat(data.text, data.thread)
        a.drain()
        break
      case 'retryReview':
        retryReview(b, data.id)
        break
      case 'disclose':
        disclose(b, data)
        break
      case 'raw':
        return JSON.parse(b.one('SELECT raw FROM quarantine WHERE event=?', data.id).raw)
      case 'trace':
        b.expireApprovals()
        return {
          ...b.trace(data.id),
          earlier: data.chat
            ? workerRuns(b, b.one('SELECT * FROM events WHERE id=?', data.id))
                .filter((row) => row.id !== data.id)
                .map((row) => this.dispatch('trace', row))
            : [],
          canRetry: canRetry(b, data.id),
          failures: b
            .all('SELECT at,detail FROM review_failures WHERE event=? ORDER BY rowid', data.id)
            .map((r) => ({ at: r.at, ...JSON.parse(r.detail) })),
          commands: b
            .all("SELECT id FROM events WHERE parent=? AND topic='proposer.command' ORDER BY id", data.id)
            .map((row) => this.dispatch('trace', row)),
          disclosures: disclosures(b, data.id),
          interview: JSON.parse(
            b.one('SELECT history FROM interviews WHERE event=?', data.id)?.history ?? '[]'
          ),
          signals: signalsFor(b, data.id),
          version: b.one(
            `SELECT v.* FROM versions v JOIN operations o
        USING(event) WHERE v.event=? AND o.state='executed'`,
            data.id
          )
        }
      case 'history':
        return b.all(
          `SELECT v.* FROM versions v JOIN operations o USING(event)
        WHERE o.state='executed' AND json_extract(o.plan,'$.call.project')=? AND v.file=? ORDER BY v.event DESC`,
          data.id,
          data.file
        )
      default:
        throw Error('Unknown request')
    }
    return { state: this.snapshot(), result }
  }
}
