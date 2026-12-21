import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// The caller supplies fixed application names only. Never discover prompts by
// enumerating a user directory or copying files from another space.
export function bundled(name) {
  return readFileSync(new URL('../prompts/' + name + '.md', import.meta.url), 'utf8').trimEnd()
}

export function defaultFiles(root, previousPersona) {
  const dir = join(root, 'prompts')
  for (const folder of [dir, join(dir, 'dreamer')]) {
    if (!lstatSync(folder, { throwIfNoEntry: false })) mkdirSync(folder, { mode: 0o700 })
    if (!lstatSync(folder).isDirectory()) throw Error('Unsafe prompt directory')
  }
  return (name) => {
    const path = join(dir, name + '.md')
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (!info) {
      const text =
        name === 'dreamer/dreamer_agent' && typeof previousPersona === 'string'
          ? previousPersona
          : bundled(name)
      writeFileSync(path, text, { flag: 'wx', mode: 0o600 })
      return text
    }
    if (!info.isFile() || info.nlink !== 1 || info.size > 500000)
      throw Error('Unsafe or oversized prompt: ' + name + '.md')
    return new TextDecoder('utf8', { fatal: true }).decode(readFileSync(path))
  }
}
