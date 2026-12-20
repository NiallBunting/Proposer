import { join, dirname, basename, sep } from 'node:path'
import { realpathSync, lstatSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs'
import { revision } from '../file-input.js'
import { digest } from '../policy.js'

export function watchPath(c, root) {
  const stat = lstatSync(c.path)
  if (!stat.isFile() && !stat.isDirectory()) throw Error('Select an existing regular file or directory')
  const path = realpathSync(c.path),
    home = realpathSync(root)
  if (path === home || path.startsWith(home + sep) || home.startsWith(path + sep))
    throw Error('Watch outside Proposer storage')
  return { path, folder: stat.isDirectory() }
}

// Nested files are included up to four levels deep; identities hash the relative path.
export function watch(c, root, cursor) {
  const next = Object.create(null)
  const updates = []
  const records = []
  const add = (path, rel, stat) => {
    if (++count > 5000) throw Error('Watch a smaller folder')
    const key = digest(rel)
    const rev = revision(stat)
    next[key] = { rev }
    if (cursor?.[key]?.rev === rev) return
    // Read one file at a time when committing the poll. A large baseline
    // should never require keeping every document in memory at once.
    const update = { key, path, rel, stat }
    updates.push(update)
    if (cursor && cursor[key] !== rev) {
      update.change = Object.hasOwn(cursor, key) ? 'changed' : 'added'
      records.push(update)
    }
  }
  let count = 0
  const visit = (dir, prefix, depth) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const stat = lstatSync(path, { throwIfNoEntry: false, bigint: true })
      if (!stat || stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) continue
      const rel = prefix + name
      if (stat.isDirectory()) {
        if (depth < 4 && !name.startsWith('.') && realpathSync(path) === path)
          visit(path, rel + '/', depth + 1)
      } else add(path, rel, stat)
    }
  }
  if (!(
    cursor &&
    Object.hasOwn(cursor, digest(basename(c.path))) &&
    !lstatSync(c.path, { throwIfNoEntry: false })
  )) {
    const { path, folder } = watchPath(c, root)
    if (folder) visit(path, '', 0)
    else add(path, basename(path), lstatSync(path, { bigint: true }))
  }
  for (const key of Object.keys(cursor ?? {}))
    if (!Object.hasOwn(next, key)) {
      // Legacy revisions included folders and have no file snapshots.
      if (typeof cursor[key] === 'string') continue
      const update = { key, change: 'removed' }
      updates.push(update)
      records.push(update)
    }
  return { cursor: next, records, updates }
}

export function writeWatched(c, root, call) {
  const { path, folder } = watchPath(c, root)
  if (!folder) throw Error('Outputs require a folder connection')
  const target = join(path, call.name)
  if (dirname(target) !== path) throw Error('Outside watched folder')
  if (call.tool === 'folders.create') mkdirSync(target, { mode: 0o700 })
  else {
    writeFileSync(target, call.body, { flag: 'wx', mode: 0o600, flush: true })
    return { target, content: call.body }
  }
}
