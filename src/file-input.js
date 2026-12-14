import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { createTwoFilesPatch } from 'diff'

export const revision = (s) => [s.ino, s.mtimeNs, s.size].join('/')

// Read the same regular file we inspected, without following a replaced link.
// Unsupported files retain metadata only, never a misleading partial snapshot.
export function capture(path, body, stat) {
  const info = { path, body, modified: new Date(Number(stat.mtimeMs)).toISOString() }
  if (stat.isDirectory()) return { ...info, unavailable: 'Directory' }
  if (stat.size > 262144n) return { ...info, unavailable: 'File exceeds 256 KiB' }
  if (stat.nlink !== 1n || body.split('/').some((part) => part.startsWith('.')))
    return { ...info, unavailable: 'Hidden or linked file' }
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const same = () => {
      const current = fstatSync(fd, { bigint: true })
      return (
        current.isFile() &&
        current.dev === stat.dev &&
        current.nlink === 1n &&
        revision(current) === revision(stat) &&
        realpathSync(path) === path
      )
    }
    if (!same()) throw Error()
    const data = Buffer.alloc(Number(stat.size))
    let offset = 0
    while (offset < data.length) {
      const n = readSync(fd, data, offset, data.length - offset, offset)
      if (!n) throw Error()
      offset += n
    }
    if (!same()) throw Error()
    if (data.includes(0)) return { ...info, unavailable: 'Binary file' }
    try {
      return { ...info, content: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data) }
    } catch {
      return { ...info, unavailable: 'Non-UTF-8 file' }
    }
  } catch {
    return { ...info, unavailable: 'File changed during capture or could not be read' }
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

export function fileChange(change, previous, current) {
  const before = change === 'added' ? '' : previous?.content
  const after = change === 'removed' ? '' : current?.content
  const record = { ...(current ?? previous ?? { body: 'Removed item' }), change }
  if (before === undefined || after === undefined)
    return { ...record, diffUnavailable: record.unavailable ?? 'Previous text was not captured' }
  if (before === after) return { ...record, diff: 'No text changes' }
  const diff = createTwoFilesPatch('before', 'after', before, after, '', '', {
    context: 3,
    maxEditLength: 1500,
    timeout: 100
  })
  return diff === undefined
    ? { ...record, diffUnavailable: 'Too many changes to compare' }
    : { ...record, diff }
}

export function fileContext(raw) {
  return {
    path: raw.path ?? raw.body,
    change: raw.change,
    modified: raw.modified,
    diff: raw.diff ?? raw.diffUnavailable,
    [raw.change === 'removed' ? 'previousFile' : 'file']: raw.content ?? raw.unavailable
  }
}
