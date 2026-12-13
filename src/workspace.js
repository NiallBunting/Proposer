import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { join, dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { digest, project, tools, validProject } from './policy.js'

const safeName = (name) => !!name && name.length <= 180 && !/^[. ]|[. ]$|[\\:\x00-\x1f\x7f]/.test(name)
export const editable = (file) => /\.(md|txt|markdown|csv|json|yaml|yml|tsv|log|org)$/i.test(file)
export const memoryFiles = ['PROFILE.md', 'PREFERENCES.md', 'PEOPLE.md', 'GOALS.md']
function check(path, directory = false) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (info && !(directory ? info.isDirectory() : info.isFile() && info.nlink === 1))
    throw Error('unsafe workspace entry')
  return !!info
}

export class Workspace {
  constructor(root) {
    this.root = root
    mkdirSync(root, { recursive: true, mode: 0o700 })
    check(root, true)
    for (const folder of ['projects', 'projects/' + project, 'memory', 'pa', 'config']) {
      const path = join(root, folder)
      if (!check(path, true)) mkdirSync(path, { mode: 0o700 })
    }
    this.dir = join(root, 'projects', project)
    this.config = join(root, 'config/policy.json')
    if (!existsSync(this.config)) writeFileSync(this.config, '{}\n', { flag: 'wx', mode: 0o600 })
  }

  projects() {
    const root = join(this.root, 'projects')
    check(root, true)
    return readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && validProject(d.name))
      .map((d) => d.name)
  }

  create(id) {
    if (!validProject(id)) throw Error('Choose a shorter name with letters or numbers')
    if (this.projects().includes(id)) throw Error('Project already exists')
    mkdirSync(join(this.root, 'projects', id), { mode: 0o700 })
  }

  path(file, id = project) {
    let dir
    if (id === '@memory' && memoryFiles.includes(file)) dir = join(this.root, 'memory')
    else if (
      id === '@config' &&
      ['policy.json', 'connections.json', 'schedules.json', 'jobs.json'].includes(file)
    )
      dir = join(this.root, 'config')
    else if (validProject(id) && typeof file === 'string') {
      check(join(this.root, 'projects'), true)
      dir = join(this.root, 'projects', id)
      const parts = file.split('/')
      if (parts.length > 12 || !parts.every(safeName)) throw Error('Invalid workspace path')
      file = parts.pop()
      for (const part of parts) {
        if (!check(dir, true)) throw Error('Missing folder')
        dir = join(dir, part)
      }
    } else throw Error('unknown file')
    if (!check(dir, true)) throw Error('missing workspace')
    return join(dir, file)
  }

  exists(file, id) {
    return check(this.path(file, id))
  }

  inventory(id) {
    if (!validProject(id)) throw Error('Unknown project')
    const entries = []
    const visit = (prefix, depth) => {
      const base = dirname(this.path(prefix + 'placeholder', id))
      for (const name of readdirSync(base).sort()) {
        if (!safeName(name)) continue
        const file = prefix + name
        const stat = lstatSync(join(base, name), { throwIfNoEntry: false })
        if (stat?.isDirectory() && depth < 12) {
          entries.push({ file, folder: true })
          visit(file + '/', depth + 1)
        } else if (stat?.isFile() && stat.nlink === 1) {
          entries.push({
            file,
            modified: stat.mtimeMs,
            size: stat.size,
            editable: editable(file) && stat.size <= 500000
          })
        }
      }
    }
    visit('', 1)
    return entries
  }

  folder(file, id) {
    if (!validProject(id)) throw Error('Unknown project')
    if (
      typeof file !== 'string' ||
      file.split('/').length >= 12 ||
      /^(PROJECT|TASKS|NOTES|SUMMARY)\.md$/i.test(file)
    )
      throw Error('Choose a different folder name or a shallower location')
    mkdirSync(this.path(file, id), { mode: 0o700 })
  }

  connections() {
    return JSON.parse(this.read('connections.json', '@config') || '[]')
  }

  policy() {
    return JSON.parse(this.read('policy.json', '@config'))
  }

  read(file, id = project) {
    const path = this.path(file, id)
    return check(path)
      ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path))
      : ''
  }

  tasks(id) {
    return (id ? [id] : this.projects()).flatMap((project) =>
      this.read('TASKS.md', project)
        .split('\n')
        .filter((line) => line.startsWith('- [ ] '))
        .map((line) => ({ project, text: line.slice(6) }))
    )
  }

  plan(call, event) {
    const tool = tools[call.tool]
    const before = this.read(tool.file, call.project)
    return {
      event,
      call,
      file: tool.file,
      base: digest(before),
      after: tool.render(call, before, event),
      ...(call.tool === 'projects.summarise' ? { source: digest(this.read('TASKS.md', call.project)) } : {})
    }
  }

  install(plan) {
    const path = this.path(plan.file, plan.call.project)
    check(path)
    const tmp = join(dirname(path), '.' + randomUUID())
    writeFileSync(tmp, plan.after, { mode: 0o600, flag: 'wx', flush: true })
    renameSync(tmp, path)
  }
}
