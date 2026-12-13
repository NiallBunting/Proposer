import { homedir } from 'node:os'
import { resolve, join } from 'node:path'
import {
  existsSync,
  mkdirSync,
  cpSync,
  readFileSync,
  renameSync,
  writeFileSync,
  mkdtempSync,
  lstatSync
} from 'node:fs'

export const home = () => resolve(process.env.PROPOSER_HOME || join(homedir(), '.proposer'))
export function locations(
  root = home(),
  legacy = process.env.PROPOSER_HOME
    ? []
    : [
        join(homedir(), 'Library/Application Support/Proposer/workspace'),
        join(homedir(), 'repos/proposer/.proposer')
      ]
) {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const personal = join(root, 'workspace'),
    sample = join(root, 'sample'),
    marker = join(root, 'desktop.json')
  const valid = (p) => existsSync(join(p, 'journal.sqlite'))
  function migrate(dest, paths) {
    const src = paths.find(valid)
    if (!src || existsSync(dest)) return
    const tmp = mkdtempSync(join(root, '.import-'))
    cpSync(src, tmp, {
      recursive: true,
      filter: (file) => !lstatSync(file).isSymbolicLink() && !file.endsWith('/desktop-mode')
    })
    renameSync(tmp, dest)
  }
  migrate(personal, legacy)
  migrate(
    sample,
    legacy.map((path) => path + '-sample')
  )
  const oldMode = legacy.map((path) => join(path, 'desktop-mode')).find((p) => existsSync(p))
  const current = existsSync(marker)
    ? JSON.parse(readFileSync(marker, 'utf8')).sample
    : oldMode
      ? readFileSync(oldMode, 'utf8') === 'sample'
      : !valid(personal)
  return {
    root,
    personal,
    sample,
    current,
    save(isSample) {
      const tmp = marker + '.tmp'
      writeFileSync(tmp, JSON.stringify({ sample: isSample }, null, 2) + '\n', { mode: 0o600 })
      renameSync(tmp, marker)
    }
  }
}
