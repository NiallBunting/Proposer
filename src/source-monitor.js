import { signature, identity, modelError, cleanError } from './connection-context.js'
import { plugins, hasTrigger } from './plugins.js'
import { fileChange, capture, revision } from './file-input.js'
import { calendarFacts, isUpcoming } from './input-facts.js'
import { fileIdentity, taskJobs } from './jobs.js'
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { lstatSync, realpathSync, watch as fsWatch } from 'node:fs'
import { watchPath } from './connectors.js'
import { digest } from './policy.js'

export class SourceMonitor {
  constructor(live) {
    this.live = live
    this.app = live.app
    this.b = live.b
    this.watchers = new Map()
    this.idles = new Map()
    this.touchTimers = new Map()
    this.waitTimers = new Map()
  }

  async pollDue() {
    const now = Date.now()
    const options = this.app.options()
    const due = this.live
      .list()
      .filter(
        (c) =>
          c.enabled &&
          c.type !== 'model' &&
          hasTrigger(c) &&
          !this.live.busy.has(c.id) &&
          (c.type !== 'mail' || options.email) &&
          now - (this.b.one('SELECT checked FROM sources WHERE id=?', c.id)?.checked || 0) >=
            options[c.type + 'Interval'] * 1000
      )
    this.arm()
    await Promise.allSettled(due.map((c) => this.live.sync(c.id)))
    return due.length > 0
  }

  // Native folder events accelerate detection; polling stays the correctness baseline.
  arm() {
    this.armWatchers()
    this.armIdles()
  }
  armWatchers() {
    for (const c of this.live.list())
      if (c.type === 'watcher') this.armWatch(c)
      else this.stopWatch(c.id)
  }
  armWatch(c) {
    const sig = digest(JSON.stringify([c.path, c.enabled]))
    if (this.watchers.get(c.id)?.sig === sig) return
    this.stopWatch(c.id)
    if (!c.enabled) return
    try {
      const { path, folder } = watchPath(c, this.live.home)
      if (!folder) return
      const watcher = fsWatch(path, { recursive: true }, () => this.touch(c.id))
      watcher.on('error', () => this.stopWatch(c.id))
      this.watchers.set(c.id, { sig, watcher })
    } catch {
      // Polling alone still covers the connection.
    }
  }
  stopWatch(id) {
    const current = this.watchers.get(id)
    this.watchers.delete(id)
    clearTimeout(this.touchTimers.get(id))
    this.touchTimers.delete(id)
    current?.watcher.close()
  }
  touch(id) {
    clearTimeout(this.touchTimers.get(id))
    this.touchTimers.set(
      id,
      setTimeout(() => {
        this.touchTimers.delete(id)
        const c = this.live.find(id)
        if (c?.enabled && !this.live.busy.has(id)) this.live.sync(id).catch(() => {})
      }, 300)
    )
  }
  // IDLE pushes accelerate mail detection; the interval poll remains the baseline.
  armIdles() {
    for (const c of this.live.list())
      if (c.type === 'mail') this.armIdle(c)
      else this.stopIdle(c.id)
  }
  armIdle(c) {
    const sig = digest(JSON.stringify([c.host, c.port, c.user, c.mailbox, c.enabled]))
    if (this.idles.get(c.id)?.sig === sig) return
    this.stopIdle(c.id)
    if (!c.enabled) return
    try {
      const controller = new AbortController()
      this.idles.set(c.id, { sig, controller })
      this.live.api
        .mailboxIdle(c, this.live.vault.read(c), () => this.touch(c.id), controller.signal)
        .catch(() => {})
    } catch {
      // Polling alone still covers the connection.
    }
  }
  stopIdle(id) {
    const current = this.idles.get(id)
    this.idles.delete(id)
    current?.controller.abort()
  }
  stop() {
    for (const id of [...this.watchers.keys()]) this.stopWatch(id)
    for (const id of [...this.idles.keys()]) this.stopIdle(id)
    for (const id of [...this.waitTimers.keys()]) {
      clearTimeout(this.waitTimers.get(id))
      this.waitTimers.delete(id)
    }
  }
  // Run inside the detection transaction, before the next quiet period. Waiting
  // rows have no capture yet, so repeated saves keep their existing countdown row.
  cancelPrevious(source, records) {
    if (!records.length) return
    const active = this.b.all(
      `WITH RECURSIVE inputs(id,key) AS (
        SELECT e.id,json_extract(q.raw,'$.key') FROM events e JOIN quarantine q ON q.event=e.id
        WHERE e.topic='file.changed' AND json_extract(e.metadata,'$.connection')=?
          AND json_extract(q.raw,'$.key') IN (SELECT value FROM json_each(?))
      ), chain(id,key) AS (
        SELECT id,key FROM inputs
        UNION SELECT e.id,i.key FROM events e JOIN inputs i ON json_extract(e.metadata,'$.changedInputId')=i.id
          WHERE e.topic='task.due'
        UNION SELECT e.id,chain.key FROM events e JOIN chain ON e.parent=chain.id
      )
      SELECT e.id,chain.key FROM chain JOIN events e ON e.id=chain.id
      LEFT JOIN operations o ON o.event=e.id
      WHERE e.state IN ('queued','agent','after_yield','disclosure')
        OR o.state IN ('pending','evaluating','inspection_ready')`,
      source,
      JSON.stringify(records.map(({ key }) => key))
    )
    // A save that only changes inode or mtime will not publish a replacement.
    const changed = new Set(active.map(({ key }) => key))
    for (const { key, change, path, rel, stat } of records) {
      if (!changed.has(key) || change !== 'changed' || !path) continue
      const old = this.b.one('SELECT snapshot FROM file_baseline WHERE source=? AND key=?', source, key)
      const before = old && JSON.parse(old.snapshot).content
      if (typeof before === 'string' && capture(path, rel, stat).content === before) changed.delete(key)
    }
    for (const { id, key } of active) {
      if (!changed.has(key)) continue
      this.b.run(
        "UPDATE operations SET state='superseded' WHERE event=? AND state IN ('pending','evaluating','inspection_ready')",
        id
      )
      this.b.run("UPDATE interviews SET pending='[]' WHERE event=?", id)
      this.b.run("UPDATE events SET state='cancelled' WHERE id=?", id)
      this.b.log(id, { state: 'superseded', outcome: 'Cancelled because the watched file changed again' })
    }
  }

  // Watcher debounce: detected changes wait a configurable quiet period before
  // ingestion so write bursts settle into one batch. The deadline is stored in
  // source_waits and shown as a countdown in the source status; a newer change
  // restarts it. The interval poll re-arms a timer lost with a restart.
  holdWatch(c, response) {
    const delay = this.app.options().watcherDelay
    if (c.type !== 'watcher' || !(delay > 0) || !response.records.length) return null
    const fingerprint = digest(JSON.stringify(response.cursor))
    const wait = this.b.one('SELECT deadline,fingerprint,note FROM source_waits WHERE source=?', c.id)
    if (wait?.fingerprint === fingerprint) {
      const left = wait.deadline - Date.now()
      if (left <= 0) return null
      this.armWaitTimer(c.id, left)
      return 'Waiting · ' + wait.note
    }
    const note = `${response.records.length} input(s) detected`
    this.b.transaction(() => {
      this.cancelPrevious(c.id, response.records)
      // Keep the path hash out of public metadata. Repeated writes retain the event ID.
      const waiting = this.waitingFiles(c.id)
      for (const record of response.records) {
        if (waiting.delete(record.key)) continue
        const meta = this.app.inputMetadata(c, record, false)
        const { id } = this.b.publish('file.changed', 'watcher/' + randomUUID(), meta)
        this.b.run("UPDATE events SET state='waiting' WHERE id=?", id)
        this.b.run('INSERT INTO waiting_files VALUES(?,?,?)', c.id, record.key, id)
        this.b.log(id, { state: 'waiting' })
      }
      this.finishUnused(waiting)
      this.b.run(
        'INSERT OR REPLACE INTO source_waits VALUES(?,?,?,?)',
        c.id,
        Date.now() + delay * 1000,
        fingerprint,
        note
      )
    })
    this.armWaitTimer(c.id, delay * 1000)
    this.live.notify?.()
    return 'Waiting · ' + note
  }
  armWaitTimer(id, ms) {
    clearTimeout(this.waitTimers.get(id))
    this.waitTimers.set(
      id,
      setTimeout(() => {
        this.waitTimers.delete(id)
        this.live.sync(id).catch(() => {})
      }, ms)
    )
  }
  waitingFiles(source) {
    return new Map(
      this.b
        .all('SELECT key,event FROM waiting_files WHERE source=?', source)
        .map(({ key, event }) => [key, event])
    )
  }
  // Reverted, suppressed or cancelled changes never enter the processing queue.
  finishUnused(waiting) {
    for (const id of waiting.values()) {
      this.b.run("UPDATE events SET state='no_action_needed' WHERE id=?", id)
      this.b.log(id, { state: 'no_action_needed', outcome: 'No action needed' })
      this.b.run('DELETE FROM waiting_files WHERE event=?', id)
    }
  }
  clearWait(id) {
    this.finishUnused(this.waitingFiles(id))
    clearTimeout(this.waitTimers.get(id))
    this.waitTimers.delete(id)
    this.b.run('DELETE FROM source_waits WHERE source=?', id)
  }

  availableConnection(id) {
    const c = this.live.find(id)
    if (!c || this.live.busy.has(id)) throw Error('Connection busy or missing')
    return c
  }

  async sync(id, action = 'sync') {
    const c = this.availableConnection(id)
    const test = action === 'test',
      latest = action === 'latest'
    if (!test && (!c.enabled || c.type === 'model' || (c.type === 'mail' && !this.app.options().email)))
      throw Error('Enable the input first')
    if (!hasTrigger(c)) throw Error('Configure the trigger first.')
    if (latest && c.type !== 'mail') throw Error('Select a mailbox')
    const target = digest(identity(c))
    const old = this.b.one('SELECT * FROM sources WHERE id=?', id)
    let cursor = old?.target === target ? JSON.parse(old.cursor) : null
    let status
    this.live.busy.add(id)
    try {
      const options = this.app.options()
      const settings = Object.fromEntries(
        Object.keys(plugins[c.type]?.settings ?? {}).map((key) => [key, options[key]])
      )
      const response = await this.live.api.poll(
        c,
        this.live.vault.read(c),
        this.live.home,
        test ? null : cursor,
        latest,
        0,
        settings
      )
      if (signature(this.live.find(id)) !== signature(c)) throw Error('Settings changed')
      // A workspace edit or overlapping watcher can advance this cursor
      // while poll is awaiting its result. Discard the stale scan.
      if (
        c.type === 'watcher' &&
        this.b.one('SELECT cursor FROM sources WHERE id=?', id)?.cursor !== old?.cursor
      ) {
        return Promise.resolve().then(() => this.live.sync(id, action))
      }
      if (test) {
        status = 'Connected'
        if (c.enabled && !cursor && response.cursor) {
          this.b.transaction(() => {
            this.commitFiles(c, response.updates, false)
            this.store(id, target, response.cursor, 'Connected')
          })
          cursor = response.cursor
          status = 'Connected · listening for new changes'
        }
      } else {
        const baseline = !cursor && !latest
        const records = response.records
        // A burst far beyond normal traffic (scope changes, write storms) is
        // recorded as the baseline instead of flooding approvals.
        const burst = c.type === 'watcher' && !baseline && records.length > 25
        const held = !burst && this.holdWatch(c, response)
        if (held) status = held
        else {
          let pulled = []
          this.b.transaction(() => {
            pulled = c.type === 'calendar' ? this.pullUpcoming(c, response.upcoming) : []
            const ingested = new Set(pulled.map((record) => record.key))
            if (c.type === 'watcher') this.cancelPrevious(id, records)
            if (c.type === 'watcher' && response.updates) this.commitFiles(c, response.updates, !burst)
            else if (!burst)
              for (const record of records)
                if (!ingested.has(record.key)) this.ingestRecord(c, record, latest)
            if (c.type === 'watcher') this.clearWait(id)
            this.store(id, target, response.cursor, 'Processing')
          })
          cursor = response.cursor
          this.app.drain()
          this.live.notify?.()
          status = [
            burst
              ? `Recorded ${records.length} change(s) as baseline; burst limit is 25`
              : baseline
                ? 'Listening for new changes'
                : `${records.length} input(s) checked`,
            pulled.length ? `${pulled.length} upcoming pulled in` : ''
          ]
            .filter(Boolean)
            .join(' · ')
        }
      }
    } catch (error) {
      status = 'Failed · ' + (c.type === 'model' ? modelError(error) : cleanError(error))
    } finally {
      this.live.busy.delete(id)
    }
    // Draining the queue can itself execute a file write.
    if (c.type === 'watcher' && cursor)
      this.b.run(
        'UPDATE sources SET checked=?,status=? WHERE id=? AND target=?',
        Date.now(),
        status,
        id,
        target
      )
    else this.store(id, target, cursor, status)
    return status
  }

  // Upcoming calendar items enter as ordinary reviewed inputs, one event per
  // connection and item: the stable origin makes repeat polls, a rebaselined
  // cursor and retries idempotent. The pass cap bounds how many reviews one
  // check queues; later checks continue with the remaining items.
  pullUpcoming(c, upcoming = []) {
    // The shared calendar horizon bounds how far ahead counts as coming up;
    // zero turns the pull off while change detection continues.
    const days = this.app.options().calendarHorizonDays
    if (!days) return []
    const prefix = 'upcoming/' + c.id + '/'
    const known = new Set(
      this.b
        .all('SELECT origin FROM events WHERE origin LIKE ?', 'calendar/' + prefix + '%')
        .map(({ origin }) => origin.slice(9))
    )
    const pulled = []
    const now = Date.now()
    for (const record of upcoming) {
      if (pulled.length >= 25 || known.has(prefix + record.key)) continue
      const { start } = calendarFacts(record.body)
      if (!start || !isUpcoming(start, now, days * 86400000)) continue
      this.app.ingest(c, record, false, undefined, prefix + record.key)
      pulled.push(record)
    }
    return pulled
  }

  // Import history without reviewing it: events settle immediately and stay
  // searchable for input search and reader questions.
  async backfill(id, count) {
    const c = this.availableConnection(id)
    if (!c.enabled || c.type === 'model') throw Error('Enable the input first')
    if (c.type === 'mail' && !this.app.options().email) throw Error('Email input disabled')
    if (!['mail', 'calendar', 'watcher'].includes(c.type)) throw Error('Only inputs can be backfilled')
    const n = Math.max(1, Math.min(100, Number(count) || 25))
    const target = digest(identity(c))
    let status
    this.live.busy.add(id)
    try {
      const response = await this.live.api.poll(c, this.live.vault.read(c), this.live.home, null, false, n)
      if (signature(this.live.find(id)) !== signature(c)) throw Error('Settings changed')
      let imported = 0
      this.b.transaction(() => {
        if (c.type === 'watcher') {
          // Record the current folder as the baseline, then import each file.
          this.commitFiles(c, response.updates, false)
          for (const update of response.updates) {
            const current = update.path && capture(update.path, update.rel, update.stat)
            if (!current) continue
            const eventId = this.app.ingest(
              c,
              { key: update.key, ...fileChange('added', null, current) },
              true,
              undefined,
              'backfill/' + digest(JSON.stringify([c.id, update.key])),
              { backfill: true }
            )
            if (eventId) imported++
          }
        } else {
          for (const record of response.records) {
            const origin =
              c.type === 'calendar'
                ? 'backfill/' + digest(JSON.stringify([c.id, record.key, record.body]))
                : undefined
            if (this.app.ingest(c, record, true, undefined, origin, { backfill: true })) imported++
          }
        }
        this.store(id, target, response.cursor, 'Backfilled')
      })
      this.live.notify?.()
      status =
        'Backfilled ' +
        imported +
        (c.type === 'mail' ? ' message(s)' : c.type === 'calendar' ? ' event(s)' : ' file(s)')
    } catch (error) {
      status = 'Failed · ' + cleanError(error)
    } finally {
      this.live.busy.delete(id)
    }
    return status
  }
  ingestRecord(c, record, latest) {
    const wait =
      c.type === 'watcher' &&
      this.b.one('SELECT event FROM waiting_files WHERE source=? AND key=?', c.id, record.key)
    const inputId = this.app.ingest(c, record, latest, wait?.event)
    if (
      c.type === 'watcher' &&
      !latest &&
      record.change !== 'removed' &&
      typeof record.content === 'string'
    ) {
      const hash = fileIdentity(this.b, c.id, record.key)
      for (const job of taskJobs(this.app.files)) {
        if (
          job.enabled &&
          job.repeat === 'file' &&
          job.watchRevision === signature(c) &&
          job.fileHash === hash
        )
          this.b.publish('task.due', 'file-task/' + job.id + '/' + inputId, { job, changedInputId: inputId })
      }
    }
    if (wait) {
      // Journal how long this input waited from first detection until commit.
      const created = this.b.one('SELECT created FROM events WHERE id=?', wait.event)?.created
      const secs = created
        ? Math.max(0, Math.round((Date.now() - Date.parse(created.replace(' ', 'T') + 'Z')) / 1000))
        : 0
      this.b.log(wait.event, { state: 'waited', secs })
      this.b.run('DELETE FROM waiting_files WHERE event=?', wait.event)
    }
  }
  // Inside the execution transaction, advance only the written file. The
  // quiet period creates events before commitFiles can compare text.
  recordFileWrite({ target, content }) {
    let file, stat
    try {
      file = realpathSync(target)
      stat = lstatSync(file, { bigint: true })
    } catch {
      return
    }
    if (!stat.isFile()) return
    for (const c of this.live.list()) {
      if (c.type !== 'watcher') continue
      const source = this.b.one(
        'SELECT cursor FROM sources WHERE id=? AND target=?',
        c.id,
        digest(identity(c))
      )
      const cursor = source && JSON.parse(source.cursor)
      if (!cursor) continue
      let rel
      try {
        const { path, folder } = watchPath(c, this.live.home)
        if (folder ? !file.startsWith(path + '/') : path !== file) continue
        rel = folder ? file.slice(path.length + 1) : basename(file)
      } catch {
        continue // An unrelated watcher may be offline.
      }
      const parts = rel.split('/')
      if (parts.length > 5 || parts.slice(0, -1).some((part) => part.startsWith('.'))) continue
      const snapshot = capture(file, rel, stat)
      // A different writer may already have replaced our output.
      if (snapshot.content !== content) continue
      const key = digest(rel)
      cursor[key] = { rev: revision(stat) }
      this.b.run('UPDATE sources SET cursor=? WHERE id=?', JSON.stringify(cursor), c.id)
      this.b.run('INSERT OR REPLACE INTO file_baseline VALUES(?,?,?)', c.id, key, JSON.stringify(snapshot))
    }
  }
  commitFiles(c, updates = [], publish) {
    for (const { key, path, rel, stat, change } of updates) {
      const current = path && capture(path, rel, stat)
      if (publish && change) {
        const old = this.b.one('SELECT snapshot FROM file_baseline WHERE source=? AND key=?', c.id, key)
        const raw = fileChange(change, old && JSON.parse(old.snapshot), current)
        // Inode and mtime jitter can replay one content change; publish only
        // when the captured text actually differs from the baseline.
        if (raw.diff !== 'No text changes' || change === 'added') this.ingestRecord(c, { key, ...raw }, false)
      }
      if (current)
        this.b.run('INSERT OR REPLACE INTO file_baseline VALUES(?,?,?)', c.id, key, JSON.stringify(current))
      else this.b.run('DELETE FROM file_baseline WHERE source=? AND key=?', c.id, key)
    }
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
}
