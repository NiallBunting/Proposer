import { expire } from './retention.js'
import { taskJobs, editJob, dueTasks } from './jobs.js'
import { schedules, scheduleJob, runDream, dueDreams } from './dream.js'
import { randomUUID } from 'node:crypto'
import { digest } from './policy.js'
import { App } from './app.js'
import { settings } from './settings.js'
import { memoryFiles, editable } from './workspace.js'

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
    app.save(
      '@config',
      'policy.json',
      app.files.read('policy.json', '@config'),
      JSON.stringify({ dream: 'summer-holiday' }, null, 2)
    )
    app.chat('projects')
    app.receive({ id: 'demo2', from: 'club@example.test', body: 'Our next meeting is on Thursday.' })
    app.tick(new Date(), true)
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
    const dreams = dueDreams(this.app, now)
    const tasks = dueTasks(this.app, now)
    const changed = this.cleanup(now) || tasks || dreams
    const options = this.app.options()
    if (options.daily && options.dream && now.getUTCHours() >= options.hour) {
      const id = this.app.tick(now)
      if (this.app.bus.one('SELECT state FROM events WHERE id=?', id).state === 'queued') {
        this.app.drain()
        return true
      }
    }
    return changed
  }

  snapshot() {
    const { files, bus } = this.app
    const docs = (id, names) => Object.fromEntries(names.map((file) => [file, files.read(file, id)]))
    const projects = files
      .projects()
      .map((id) => ({ id, entries: files.inventory(id), docs: docs(id, ['PROJECT.md', 'TASKS.md']) }))
    const events = bus
      .all(
        `SELECT e.*,o.state AS action FROM events e LEFT JOIN operations o
      ON e.id=o.event WHERE e.parent IS NULL AND e.topic!='expired' ORDER BY e.id DESC`
      )
      .map((e) => ({
        ...e,
        metadata: JSON.parse(e.metadata),
        steps: bus.trace(e.id).steps
      }))
    return {
      threads: bus.all('SELECT * FROM threads ORDER BY rowid DESC'),
      jobs: taskJobs(files),
      jobBase: files.read('jobs.json', '@config'),
      schedules: schedules(files),
      scheduleBase: digest(files.read('schedules.json', '@config')),
      sample: this.sample,
      projects,
      memory: docs('@memory', memoryFiles),
      events,
      pending: this.app.pending().map((op) => ({
        ...op,
        stale:
          !op.external &&
          (op.base !== digest(files.read(op.file, op.call.project)) ||
            (op.source && op.source !== digest(files.read('TASKS.md', op.call.project))))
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
      case 'snapshot':
        break
      case 'refreshProposal':
        result = a.refreshProposal(data.token)
        break
      case 'review':
        result = a.review(data.token, data.approve)
        break
      case 'folder':
        a.files.folder(data.file, data.id)
        break
      case 'document':
        if (
          !a.files.projects().includes(data.id) ||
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
      case 'settings': {
        const options = a.options()
        if (!Object.hasOwn(options, data.key)) throw Error('Unknown option')
        const next = { ...a.files.policy(), [data.key]: data.value }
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
      case 'tick':
        result = a.tick(new Date(), true)
        a.drain()
        break
      case 'raw':
        return JSON.parse(b.one('SELECT raw FROM quarantine WHERE event=?', data.id).raw)
      case 'trace':
        return {
          ...b.trace(data.id),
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
