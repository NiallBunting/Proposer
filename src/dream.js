import { randomUUID } from 'node:crypto'
import { digest } from './policy.js'

// Timings from the local Pine dreamer. Local wall time, Sunday = 0.
const daily = [0, 1, 2, 3, 4, 5, 6]
export const jobs = {
  assimilation: ['00:00', daily, 'Collect new owner declarations beginning with “Fact:” or “Preference:”.'],
  consolidation: [
    '00:20',
    daily,
    'Remove exact duplicate dreamer entries while retaining their source references.'
  ],
  reflection: [
    '00:40',
    [1, 3, 5],
    'Check explicit “Correction: old => new” messages against recorded declarations.'
  ],
  anticipation: [
    '01:00',
    daily,
    'Surface the next open task in each project. Never save predictions to memory.'
  ],
  prioritisation: [
    '01:20',
    [3, 6],
    'Flag long profiles and older entries for owner review. No automatic deletion.'
  ]
}
export function schedules(files) {
  const saved = JSON.parse(files.read('schedules.json', '@config') || '{}')
  return Object.entries(jobs).map(([name, [time, days, description]]) => {
    const s = saved[name] || { time, days, enabled: false }
    if (
      typeof s.enabled !== 'boolean' ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.time) ||
      !Array.isArray(s.days) ||
      !s.days.length ||
      !s.days.every((d) => daily.includes(d))
    )
      throw Error('Invalid schedule')
    return { name, description, time: s.time, days: s.days, enabled: s.enabled }
  })
}
export function scheduleJob(app, { name, time, days, enabled, base }) {
  const old = app.files.read('schedules.json', '@config')
  if (!Object.hasOwn(jobs, name) || digest(old) !== base) throw Error('Schedule changed. Refresh first.')
  const json = JSON.stringify({ ...JSON.parse(old || '{}'), [name]: { time, days, enabled } }, null, 2) + '\n'
  schedules({ read: () => json })
  app.save('@config', 'schedules.json', old, json)
}
export function runDream(app, name, now = new Date(), manual = true) {
  if (!Object.hasOwn(jobs, name)) throw Error('Unknown job')
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].join('-')
  const origin = manual ? randomUUID() : 'dream/' + name + '/' + day
  const event = app.bus.publish('dream.run', origin, { name, manual, day })
  if (event.state === 'queued') app.drain()
  return event.id
}
export function dueDreams(app, now) {
  const clock = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0')
  const before = app.bus.one('SELECT MAX(id) AS id FROM events').id
  for (const s of schedules(app.files)) {
    if (s.enabled && s.days.includes(now.getDay()) && s.time <= clock) runDream(app, s.name, now, false)
  }
  return app.bus.one('SELECT MAX(id) AS id FROM events').id !== before
}
const marked = /^- (.+?) <!-- owner chat ([0-9,]+) -->$/
export function dream(app, event, name) {
  const b = app.bus,
    files = app.files
  const profile = files.read('PROFILE.md', '@memory')
  const lines = profile.split('\n')
  const report = (outcome) => b.log(event.id, { actor: 'dream', outcome })
  if (name === 'anticipation') {
    const next = files
      .projects()
      .map((id) => [id, files.tasks(id)[0]?.text?.split(' <!--')[0]])
      .filter(([, text]) => text)
    report(next.map(([id, text]) => id + ' · ' + text).join('\n') || 'No open tasks.')
    return
  }
  if (name === 'prioritisation') {
    const older = lines.filter((line) => marked.test(line)).slice(0, -10).length
    report(
      older || profile.length > 4000
        ? 'Review profile length and ' + older + ' older declarations. No entries removed.'
        : 'No profile pruning suggested.'
    )
    return
  }
  if (app.options()['memory.maintain'] === 'off') {
    report('Memory maintenance is off.')
    return
  }
  let after = profile
  if (name === 'consolidation') {
    const seen = new Map(),
      out = []
    for (const line of lines) {
      const m = marked.exec(line)
      if (!m) {
        out.push(line)
        continue
      }
      if (!seen.has(m[1])) {
        seen.set(m[1], out.length)
        out.push(line)
        continue
      }
      const n = seen.get(m[1]),
        ids = new Set([...marked.exec(out[n])[2].split(','), ...m[2].split(',')])
      out[n] = '- ' + m[1] + ' <!-- owner chat ' + [...ids].join(',') + ' -->'
    }
    after = out.join('\n')
  } else {
    if (!app.options().dreamChats) {
      report('Chat review is disabled.')
      return
    }
    const last = b.one('SELECT last FROM checkpoints WHERE job=?', name)?.last || 0
    const rows = b.all(
      "SELECT id,metadata FROM events WHERE topic='chat.received' AND id>? AND id<? ORDER BY id LIMIT 500",
      last,
      event.id
    )
    const changes = []
    for (const row of rows) {
      const text = JSON.parse(row.metadata).text.trim()
      if (/password|secret|token|api.key|passcode|private.key|<!--|-->/i.test(text)) continue
      if (name === 'assimilation') {
        const match = /^(?:fact|preference):\s*([^\r\n]{1,300})$/i.exec(text)
        if (!match || lines.some((line) => marked.exec(line)?.[1] === match[1])) continue
        lines.push('- ' + match[1] + ' <!-- owner chat ' + row.id + ' -->')
        changes.push(row.id)
      } else if (name === 'reflection') {
        const match = /^correction:\s*(.{1,300}?)\s*=>\s*(.{1,300})$/i.exec(text)
        if (!match) continue
        const found = lines.findIndex((line) => marked.exec(line)?.[1] === match[1])
        if (found < 0) {
          report('Unmatched correction in message #' + row.id)
          continue
        }
        lines[found] =
          '- ' + match[2] + ' <!-- owner chat ' + marked.exec(lines[found])[2] + ',' + row.id + ' -->'
        changes.push(row.id)
      }
    }
    if (changes.length) after = profile ? lines.join('\n') : lines.slice(1).join('\n')
    // A declined proposal is still processed. Keep only source IDs in the checkpoint.
    if (rows.length) b.run('INSERT OR REPLACE INTO checkpoints VALUES(?,?)', name, rows.at(-1).id)
    b.log(event.id, { outcome: 'Reviewed ' + rows.length + ' owner messages', sources: changes })
  }
  if (after === profile) {
    report('No memory changes needed.')
    return
  }
  return { tool: 'memory.maintain', project: '@memory', job: name, after, base: digest(profile) }
}
