import { createHmac, createHash } from 'node:crypto'

export function fileIdentity(bus, watcher, key) {
  return createHmac('sha256', bus.one('SELECT key FROM secrets').key)
    .update(JSON.stringify(['watcher', watcher, key]))
    .digest('hex')
}

export function currentWatcher(files, job) {
  if (job.repeat !== 'file') return true
  return files
    .connections()
    .some(
      (c) =>
        c.type === 'watcher' &&
        c.enabled &&
        (!c.project || c.project === job.target) &&
        createHash('sha256').update(JSON.stringify(c)).digest('hex') === job.watchRevision
    )
}

// Resolve only retained watcher captures. Never accept a path or identity from inference.
export function bindFile(app, inputId, target) {
  if (!Number.isSafeInteger(inputId) || inputId < 1) return
  const row = app.bus.one(
    `SELECT metadata, raw FROM events JOIN quarantine ON event=id
    WHERE id=? AND topic='file.changed'`,
    inputId
  )
  if (!row) return
  const { connection, revision } = JSON.parse(row.metadata)
  const { key } = JSON.parse(row.raw)
  if (!key || !currentWatcher(app.files, { repeat: 'file', target, watchRevision: revision })) return
  return { watchRevision: revision, fileHash: fileIdentity(app.bus, connection, key) }
}

export const scheduleFields = [
  'title',
  'time',
  'days',
  'target',
  'repeat',
  'date',
  'endDate',
  'timeZone',
  'newChat',
  'inputId',
  'watchRevision',
  'fileHash'
]
const validDate = (value) =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().startsWith(value)
function clock(timeZone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  })
}
function fields(input) {
  return Object.fromEntries(scheduleFields.filter((k) => Object.hasOwn(input, k)).map((k) => [k, input[k]]))
}
function validInstructions(job) {
  return (
    typeof job.title === 'string' &&
    job.title.length <= 4000 &&
    !job.title.includes('\0') &&
    !!job.title.trim() &&
    (job.newChat === undefined || typeof job.newChat === 'boolean') &&
    typeof job.target === 'string' &&
    (job.target === '@memory' || /^[a-z0-9][a-z0-9-]{0,55}$/.test(job.target))
  )
}
export function validTask(job) {
  return !scheduleError(job)
}

export function scheduleError(job) {
  const { repeat = 'weekly', date, endDate, timeZone, days } = job
  if (!validInstructions(job))
    return 'Provide a nonempty title up to 4000 characters, an offered target and an optional boolean newChat.'
  if (repeat === 'file') {
    if (['time', 'days', 'date', 'endDate', 'timeZone'].some((k) => Object.hasOwn(job, k)))
      return 'For file triggers omit time, days, date, endDate and timeZone.'
    if (
      !Number.isSafeInteger(job.inputId) ||
      job.inputId < 1 ||
      !['watchRevision', 'fileHash'].every((k) => typeof job[k] === 'string' && /^[a-f0-9]{64}$/.test(job[k]))
    )
      return 'Use the inputId of a captured file from an enabled watcher.'
    return
  }
  if (['inputId', 'watchRevision', 'fileHash'].some((k) => Object.hasOwn(job, k)))
    return 'Omit file trigger fields for a timed schedule.'
  if (!['once', 'daily', 'weekly', 'monthly', 'yearly'].includes(repeat))
    return 'Choose repeat from once, daily, weekly, monthly, yearly or file.'
  if (timeZone !== undefined) {
    try {
      if (typeof timeZone !== 'string' || timeZone.length > 100) throw Error()
      clock(timeZone)
    } catch {
      return 'Use a valid timeZone such as Europe/London or omit it.'
    }
  }
  if (date === undefined ? !['daily', 'weekly'].includes(repeat) : !validDate(date))
    return 'Supply a real date in YYYY-MM-DD format. Only daily and weekly schedules may omit it.'
  if (endDate !== undefined && (repeat === 'once' || !validDate(endDate) || (date && endDate < date)))
    return 'Omit endDate for once. Otherwise use YYYY-MM-DD on or after the start date.'
  if (typeof job.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(job.time))
    return 'Supply time in 24-hour HH:MM format, for example 09:30.'
  if (
    days === undefined
      ? repeat === 'weekly'
      : !Array.isArray(days) ||
        !days.length ||
        days.length > 7 ||
        !days.every((day) => Number.isInteger(day) && day >= 0 && day <= 6)
  )
    return 'Supply days as an array of 1 to 7 integers from 0 (Sunday) to 6 (Saturday). Weekly requires days.'
}

export function taskJobs(files) {
  const rows = JSON.parse(files.read('jobs.json', '@config') || '[]')
  if (
    !Array.isArray(rows) ||
    !rows.every(
      (row) => row && validTask(row) && typeof row.id === 'string' && typeof row.enabled === 'boolean'
    )
  )
    throw Error('Invalid task schedules')
  return rows
}
export function addJob(input, before, id) {
  const rows = taskJobs({ read: () => before })
  return JSON.stringify([...rows, { id: String(id), ...fields(input), enabled: true }], null, 2) + '\n'
}
export function editJob(app, input, newId) {
  const { id, target, enabled, remove, base } = input
  const before = app.files.read('jobs.json', '@config')
  if (before !== base) throw Error('Schedule changed. Refresh first.')
  const rows = taskJobs(app.files)
  const index = rows.findIndex((j) => j.id === id)
  if (id && index < 0) throw Error('Unknown job')
  if (remove && id) rows.splice(index, 1)
  else {
    const job = { id: id || newId, ...fields(input), enabled }
    if (job.repeat === 'file') {
      const old = rows[index]
      if (old?.repeat === 'file' && old.inputId === job.inputId && old.target === target) {
        job.fileHash = old.fileHash
        job.watchRevision = old.watchRevision
      } else {
        const binding = bindFile(app, job.inputId, target)
        if (!binding) throw Error('Choose a captured file input from an enabled watcher in this project.')
        Object.assign(job, binding)
      }
    }
    if (
      !validTask(job) ||
      typeof enabled !== 'boolean' ||
      (target !== '@memory' && !app.files.projects().includes(target))
    )
      throw Error('Check instructions, project, time zone, dates and repeat days')
    rows[index < 0 ? rows.length : index] = job
  }
  app.save('@config', 'jobs.json', before, JSON.stringify(rows, null, 2) + '\n')
}
export function dueTasks(app, now) {
  let changed = false
  for (const job of taskJobs(app.files)) {
    if (!job.enabled || job.repeat === 'file') continue
    const parts = Object.fromEntries(
      clock(job.timeZone)
        .formatToParts(now)
        .map((p) => [p.type, p.value])
    )
    const { year, month, day, hour, minute } = parts
    const today = year + '-' + month + '-' + day
    const { repeat = 'weekly', date, endDate } = job
    if (today < date || today > endDate || hour + ':' + minute < job.time) continue
    if (repeat === 'once' && today !== date) continue
    if (repeat === 'weekly' && !job.days.includes(new Date(today).getUTCDay())) continue
    if (repeat === 'monthly' && day !== date.slice(-2)) continue
    if (repeat === 'yearly' && today.slice(5) !== date.slice(5)) continue
    // Keep existing origin keys across upgrades and repeated daylight saving hours.
    const origin = 'task/' + job.id + '/' + [year, +month, +day].join('-')
    const event = app.bus.publish('task.due', origin, { job })
    if (event.state === 'queued') {
      app.drain()
      changed = true
    }
  }
  return changed
}

// Follow-ups belong to their original run. A changed schedule starts a separate conversation.
export function workerRuns(bus, event, limit = 100) {
  if (event.topic === 'dream.run') {
    const { runId } = JSON.parse(event.metadata)
    if (!runId) return [{ id: event.id }]
    return bus
      .all(
        "SELECT id FROM events WHERE topic='dream.run' AND json_extract(metadata,'$.runId')=? ORDER BY id DESC LIMIT ?",
        runId,
        limit
      )
      .reverse()
  }
  if (event.topic !== 'task.due') return []
  const { job } = JSON.parse(event.metadata)
  if (job.newChat) return [{ id: event.id }]
  return bus
    .all(
      "SELECT id FROM events WHERE topic='task.due' AND json_extract(metadata,'$.job')=? AND id<=? ORDER BY id DESC LIMIT ?",
      JSON.stringify(job),
      event.id,
      limit
    )
    .reverse()
}
