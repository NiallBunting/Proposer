export const scheduleFields = [
  'title',
  'time',
  'days',
  'target',
  'repeat',
  'date',
  'endDate',
  'timeZone',
  'newChat'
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
export function validTask(job) {
  const { repeat = 'weekly', date, endDate, timeZone, newChat = false } = job
  if (timeZone !== undefined) {
    if (typeof timeZone !== 'string' || timeZone.length > 100) return false
    try {
      clock(timeZone)
    } catch {
      return false
    }
  }
  return (
    ['once', 'daily', 'weekly', 'monthly', 'yearly'].includes(repeat) &&
    typeof newChat === 'boolean' &&
    (date === undefined ? ['daily', 'weekly'].includes(repeat) : validDate(date)) &&
    (endDate === undefined || (repeat !== 'once' && validDate(endDate) && (!date || endDate >= date))) &&
    typeof job.title === 'string' &&
    job.title.length <= 4000 &&
    !job.title.includes('\0') &&
    !!job.title.trim() &&
    typeof job.time === 'string' &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(job.time) &&
    (job.days === undefined
      ? repeat !== 'weekly'
      : Array.isArray(job.days) &&
        job.days.length > 0 &&
        job.days.length <= 7 &&
        job.days.every((day) => Number.isInteger(day) && day >= 0 && day <= 6)) &&
    typeof job.target === 'string' &&
    (job.target === '@memory' || /^[a-z0-9][a-z0-9-]{0,55}$/.test(job.target))
  )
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
    if (!job.enabled) continue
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
