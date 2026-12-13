// Only the host chooses the settings file. Jobs can request one task, never run arbitrary commands.
export function validTask(job) {
  return (
    typeof job.title === 'string' &&
    /^[^\r\n\0]{1,200}$/.test(job.title) &&
    !!job.title.trim() &&
    typeof job.time === 'string' &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(job.time) &&
    Array.isArray(job.days) &&
    job.days.length > 0 &&
    job.days.length <= 7 &&
    job.days.every((day) => Number.isInteger(day) && day >= 0 && day <= 6) &&
    typeof job.target === 'string' &&
    /^[a-z0-9][a-z0-9-]{0,55}$/.test(job.target)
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
export function addJob({ title, time, days, target }, before, id) {
  const rows = taskJobs({ read: () => before })
  return (
    JSON.stringify([...rows, { id: String(id), title, time, days, target, enabled: true }], null, 2) + '\n'
  )
}
export function editJob(app, { id, title, time, days, target, enabled, remove, base }, newId) {
  const before = app.files.read('jobs.json', '@config')
  if (before !== base) throw Error('Schedule changed. Refresh first.')
  const rows = taskJobs(app.files)
  const index = rows.findIndex((j) => j.id === id)
  if (id && index < 0) throw Error('Unknown job')
  if (remove && id) rows.splice(index, 1)
  else {
    const job = { id: id || newId, title, time, days, target, enabled }
    if (!validTask(job) || typeof enabled !== 'boolean' || !app.files.projects().includes(target))
      throw Error('Choose a project, task, time and days')
    rows[index < 0 ? rows.length : index] = job
  }
  app.save('@config', 'jobs.json', before, JSON.stringify(rows, null, 2) + '\n')
}
export function dueTasks(app, now) {
  const time = now.toTimeString().slice(0, 5)
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].join('-')
  let changed = false
  for (const job of taskJobs(app.files)) {
    if (!job.enabled || !job.days.includes(now.getDay()) || job.time > time) continue
    const event = app.bus.publish('task.due', 'task/' + job.id + '/' + day, { job })
    if (event.state === 'queued') {
      app.drain()
      changed = true
    }
  }
  return changed
}
