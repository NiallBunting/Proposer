import { lstatSync, renameSync, writeFileSync, unlinkSync, realpathSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { digest, tools } from './policy.js'
import { capture, revision } from './file-input.js'
import { watchPath } from './connectors.js'

export function editableCapture(raw) {
  return (
    raw.change !== 'removed' &&
    typeof raw.content === 'string' &&
    !!raw.path &&
    /\.(md|txt|csv)$/i.test(raw.body) &&
    digest(raw.body) === raw.key
  )
}

// Direct patches follow the triggering input. A reader draft can also use
// a host-checked search match. Neither route accepts a path from the model.
export function watchedBinding(bus, event, connection, readerInput) {
  let row = readerInput === undefined ? event : bus.one('SELECT * FROM events WHERE id=?', readerInput)
  for (const topic of ['proposal.requested', 'proposer.command']) {
    if (row?.topic === topic) row = bus.one('SELECT * FROM events WHERE id=?', row.parent)
  }
  if (row?.topic !== 'file.changed') throw Error('Edit requires a current file input.')
  const meta = JSON.parse(row.metadata)
  const saved = bus.one('SELECT raw FROM quarantine WHERE event=?', row.id)
  if (
    !saved ||
    meta.connection !== connection.id ||
    meta.revision !== digest(JSON.stringify(connection)) ||
    !editableCapture(JSON.parse(saved.raw))
  )
    throw Error('Watched input unavailable or changed.')
  return { input: row.id, snapshot: digest(saved.raw), ...(readerInput !== undefined && { readerInput }) }
}

export function watchedSource(bus, event, connection, home, watched) {
  const binding = watchedBinding(bus, event, connection, watched.readerInput)
  if (binding.input !== watched.input || binding.snapshot !== watched.snapshot)
    throw Error('Watched input changed.')
  const raw = JSON.parse(bus.one('SELECT raw FROM quarantine WHERE event=?', binding.input).raw)
  const { path, folder } = watchPath(connection, home)
  const target = folder ? join(path, raw.body) : path
  if (
    target !== raw.path ||
    realpathSync(target) !== target ||
    (folder ? !target.startsWith(path + '/') : basename(path) !== raw.body)
  )
    throw Error('Invalid watched target.')
  const stat = lstatSync(target, { bigint: true })
  const current = capture(target, raw.body, stat)
  if (current.content !== raw.content || current.modified !== raw.modified) throw Error('File changed.')
  return { target, stat, raw }
}

export function prepareWatchedEdit(bus, event, connection, home, plan) {
  const { target, stat, raw } = watchedSource(bus, event, connection, home, plan.watched)
  const content = tools['workspace.edit'].render(plan.call, raw.content)
  if (Buffer.byteLength(content) > 262144) throw Error('Edit exceeds watcher limit.')
  return { target, content, stat }
}

export function applyWatchedEdit(bus, event, connection, home, plan) {
  const { target, content, stat } = prepareWatchedEdit(bus, event, connection, home, plan)
  const tmp = join(dirname(target), '.proposer-' + randomUUID())
  writeFileSync(tmp, content, { flag: 'wx', mode: Number(stat.mode & 0o777n), flush: true })
  try {
    const check = lstatSync(target, { bigint: true })
    if (
      check.dev !== stat.dev ||
      check.nlink !== 1n ||
      revision(check) !== revision(stat) ||
      realpathSync(target) !== target
    )
      throw Error('File changed.')
    renameSync(tmp, target)
  } catch (error) {
    unlinkSync(tmp)
    throw error
  }
  return { target, content }
}
