import { ToolFeedback } from './tool-feedback.js'
import { spawn } from 'node:child_process'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import {
  accessSync,
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { inspections } from './prompts.js'
import { editable } from './workspace.js'

const limit = 16000
const fail = () => {
  throw Error('Unavailable workspace file')
}

// The picker grants a single file identity. Replacement or a link invalidates the grant.
export function grantFile(path, home) {
  const absolute = resolve(path)
  const real = realpathSync(absolute)
  const stat = lstatSync(absolute)
  if (!Number.isSafeInteger(stat.ino)) fail()
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > 500000 ||
    !editable(real) ||
    real.split(sep).some((part) => part.startsWith('.')) ||
    real.startsWith(realpathSync(home) + sep) ||
    /[\x00-\x1f]/.test(real)
  )
    fail()
  return { path: real, dev: stat.dev, ino: stat.ino }
}

function checkGrant(grant, home) {
  try {
    const checked = grantFile(grant.path, home)
    if (checked.path === grant.path && checked.dev === grant.dev && checked.ino === grant.ino)
      return grant.path
  } catch {
    // The grant can become inaccessible or point at a different file.
  }
  throw new ToolFeedback('Extra file unavailable. Ask the owner to select it again or choose another file.')
}

function extraText(grant, home) {
  checkGrant(grant, home)
  const fd = openSync(grant.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.dev !== grant.dev ||
      stat.ino !== grant.ino ||
      stat.size > 500000
    )
      fail()
    return new TextDecoder('utf8', { fatal: true }).decode(readFileSync(fd))
  } finally {
    closeSync(fd)
  }
}

// The shell sees a disposable, read-only copy. Never pass host credentials, a writable
// project directory, or an unsandboxed fallback to a model-supplied command.
async function bash(entries, command) {
  if (process.platform !== 'darwin') throw Error('Bash sandbox unavailable')
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'proposer-shell-')))
  try {
    let bytes = 0
    for (const { file, read } of entries) {
      const content = read()
      bytes += Buffer.byteLength(content)
      if (bytes > 5000000)
        throw new ToolFeedback('Bash staging exceeds 5000000 bytes. Use scoped read or search tools instead.')
      const target = join(dir, file)
      if (!target.startsWith(dir + sep)) fail()
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
      writeFileSync(target, content, { flag: 'wx', mode: 0o400 })
    }
    const programs = [
      '/bin/bash',
      '/bin/cat',
      '/bin/ls',
      '/usr/bin/grep',
      '/usr/bin/find',
      '/usr/bin/wc',
      '/usr/bin/head',
      '/usr/bin/tail',
      '/usr/bin/sort',
      '/usr/bin/uniq',
      '/usr/bin/tr',
      '/usr/bin/cut',
      '/usr/bin/awk',
      '/usr/bin/sed'
    ]
    const binaries = programs.map((p) => '(literal "' + p + '")').join(' ')
    const profile = `(version 1)(deny default)(import "dyld-support.sb")(allow process-fork)(allow process-exec ${binaries})
      (allow sysctl-read)(allow file-map-executable file-read* ${binaries} (subpath "/usr/lib") (subpath "/System/Library"))
      (allow file-read* (literal "/dev/null") (subpath ${JSON.stringify(dir)}))
      (allow file-write* (literal "/dev/null"))`
    return await runShell(dir, command, profile)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// Only an explicit owner setting selects host execution. Never retry a failed sandbox on the host.
function runShell(dir, command, profile) {
  const prefix = profile ? ['/usr/bin/sandbox-exec', '-p', profile] : []
  const [program, ...args] = [
    ...prefix,
    '/bin/bash',
    '--noprofile',
    '--norc',
    '-c',
    'ulimit -t 3 -n 64 || exit 125\n' + command
  ]
  return new Promise((resolve, reject) => {
    const proc = spawn(program, args, {
      cwd: dir,
      env: profile ? { PATH: '/bin:/usr/bin', HOME: dir, LC_ALL: 'C' } : process.env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const stop = () => {
      if (!proc.pid) return
      try {
        process.kill(-proc.pid, 'SIGKILL')
      } catch {
        // The process group may already be gone.
      }
    }
    const timer = setTimeout(stop, 5000)
    let output = ''
    const collect = (chunk) => {
      if (output.length < limit) output += chunk.toString()
      if (output.length >= limit) stop()
    }
    proc.stdout.on('data', collect)
    proc.stderr.on('data', collect)
    proc.on('error', () => {
      clearTimeout(timer)
      reject(Error('Bash unavailable'))
    })
    proc.on('exit', stop)
    proc.on('close', (code, signal) => {
      clearTimeout(timer)
      resolve({
        code,
        signal,
        output: profile ? output.slice(0, limit).replaceAll(dir, '.') : output.slice(0, limit)
      })
    })
  })
}

function hostEntries(root) {
  const entries = []
  function visit(folder, depth) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entries.length >= 500) return
      const file = join(folder, entry.name)
      if (entry.isDirectory()) {
        entries.push({ file: file + '/' })
        if (depth < 12 && entries.length < 500) visit(file, depth + 1)
      } else if (entry.isFile() && lstatSync(file).size <= 500000)
        entries.push({ file, read: () => readFileSync(file, 'utf8') })
    }
  }
  visit(root, 0)
  return entries
}

export function extraNames(grants) {
  return grants.map((g, i) => String(i + 1) + '-' + basename(g.path))
}

export function validateInspection(options, projects, name, args) {
  if (!options.workspaceTools || !Object.hasOwn(inspections, name))
    throw new ToolFeedback('Workspace inspection is unavailable. Use existing evidence or finish.')
  if (!projects.includes(args?.project))
    throw new ToolFeedback('Choose a project offered for this inspection.')
  const { field, key } = inspections[name]
  const root =
    options.sandbox === false &&
    args.project !== '@extra' &&
    ['find', 'grep'].includes(name) &&
    Object.hasOwn(args, 'path')
  const fields = [field, 'project', 'reason', ...(root ? ['path'] : [])]
  if (!['ask', 'allow'].includes(options[key]))
    throw new ToolFeedback('Inspection disabled. Use existing evidence or finish.')
  if (Object.keys(args).length !== fields.length || fields.some((k) => !Object.hasOwn(args, k)))
    throw new ToolFeedback('Supply exactly these fields: ' + fields.join(', ') + '.')
  for (const k of fields)
    if (typeof args[k] !== 'string' || !args[k] || args[k].length > 4000 || args[k].includes('\0'))
      throw new ToolFeedback(
        'Supply ' + k + ' as a nonempty string up to 4000 characters without NUL characters.'
      )
  return options[key]
}

// The approval preview checks metadata only. Rebuild it at execution so a
// missing file, changed grant or larger staging set cannot reuse an old check.
function prepareInspection(app, home, options, name, { project, path }) {
  const host = options.sandbox === false && project !== '@extra'
  const unavailable = () => {
    throw new ToolFeedback(
      name === 'read'
        ? 'File unavailable in this scope. Use ls or find and copy an exact readable file path (up to 500000 bytes).'
        : name === 'ls'
          ? 'Choose an existing file or folder in scope. Use . for the project root.'
          : 'Choose an accessible directory as the search or command root.'
    )
  }
  if (host) {
    const target = app.files.hostPath(path || '.', project)
    const stat = lstatSync(target, { throwIfNoEntry: false })
    if (name === 'read') {
      if (!stat?.isFile() || stat.nlink !== 1 || stat.size > 500000) unavailable()
      accessSync(target, constants.R_OK)
    } else if (name !== 'ls' || !stat?.isFile()) {
      if (!stat?.isDirectory()) unavailable()
      accessSync(target, constants.R_OK | constants.X_OK)
    }
    if (name === 'bash') accessSync('/bin/bash', constants.X_OK)
    return { target, host }
  }
  const inventory = project === '@extra' ? [] : app.files.inventory(project)
  const grants = project === '@extra' ? app.extraFiles() : []
  const entries =
    project === '@extra'
      ? extraNames(grants).map((file, i) => ({
          file,
          grant: grants[i],
          read: () => extraText(grants[i], home)
        }))
      : inventory
          .filter((e) => e.editable)
          .map(({ file, size }) => ({ file, size, read: () => app.files.read(file, project) }))
  const entry = entries.find((e) => e.file === path)
  function readable(e) {
    const target = e.grant ? checkGrant(e.grant, home) : app.files.path(e.file, project)
    accessSync(target, constants.R_OK)
    return e.size ?? lstatSync(target).size
  }
  if (name === 'read') {
    if (!entry) unavailable()
    readable(entry)
  }
  if (name === 'ls' && entry?.grant) readable(entry)
  if (name === 'grep' && project === '@extra') entries.slice(0, 500).forEach(readable)
  if (name === 'ls' && path !== '.' && !entry && !inventory.some((e) => e.folder && e.file === path))
    unavailable()
  if (name === 'bash') {
    if (entries.length > 500)
      throw new ToolFeedback('Bash staging exceeds 500 files. Use scoped read or search tools instead.')
    if (entries.reduce((size, e) => size + readable(e), 0) > 5000000)
      throw new ToolFeedback('Bash staging exceeds 5000000 bytes. Use scoped read or search tools instead.')
    try {
      if (process.platform !== 'darwin') fail()
      accessSync('/usr/bin/sandbox-exec', constants.X_OK)
      accessSync('/bin/bash', constants.X_OK)
    } catch {
      throw new ToolFeedback('Bash sandbox unavailable. Use read, find or grep instead.')
    }
  }
  return { inventory, entries, entry }
}

export function checkInspection(app, home, projects, name, args) {
  const options = app.options()
  const policy = validateInspection(options, projects, name, args)
  prepareInspection(app, home, options, name, args)
  return policy
}

// Host-only input to a pending email. Do not use the truncated model preview
// or pass the file to the agent. Reopen under current scope at approval time.
export function privateMailSource(app, home, source) {
  const options = app.options()
  if (!options['reader.pipe']) fail()
  const projects = [...app.files.projects(), '@memory', '@extra']
  const args = { ...source, reason: 'Prepare email for owner approval' }
  validateInspection(options, projects, 'read', args)
  const { host, target, entry } = prepareInspection(app, home, options, 'read', args)
  const body = host ? app.files.readPlan({ file: target, sandbox: false }) : entry.read()
  if (!body.trim() || body.length > 65536 || body.includes('\0')) fail()
  return { body, scope: [options.sandbox, target, entry?.grant] }
}

export async function inspectWorkspace(app, home, projects, name, args, approved = false) {
  const options = app.options()
  if (validateInspection(options, projects, name, args) === 'ask' && !approved) fail()
  const { path, query, command } = args
  const {
    target,
    host,
    inventory = [],
    entries: scoped,
    entry
  } = prepareInspection(app, home, options, name, args)
  if (host) {
    if (name === 'bash') return runShell(target, command)
    if (name === 'ls') {
      const stat = lstatSync(target, { throwIfNoEntry: false })
      if (stat?.isFile()) return basename(target) + '  ' + stat.size
      if (!stat?.isDirectory()) fail()
      return readdirSync(target)
        .slice(0, 100)
        .map((child) => {
          const entry = lstatSync(join(target, child), { throwIfNoEntry: false })
          return entry?.isDirectory() ? child + '/' : entry?.isFile() ? child + '  ' + entry.size : child
        })
        .join('\n')
        .slice(0, limit)
    }
    if (name === 'read') return app.files.readPlan({ file: target, sandbox: false }).slice(0, limit)
  }
  if (name === 'read') return entry.read().slice(0, limit)
  if (name === 'ls' && entry) return entry.size === undefined ? path : path + '  ' + entry.size
  if (name === 'bash') return bash(scoped, command)
  const entries = host ? hostEntries(target) : scoped
  const result = []
  const seen = new Set()
  let size = 0
  const listing = name === 'ls' || name === 'find'
  const candidates = listing
    ? entries.concat(inventory.filter((e) => e.folder).map((e) => ({ file: e.file + '/' })))
    : entries
  for (const { file, size: fileSize, read } of candidates.slice(0, 500)) {
    if (name === 'ls') {
      const prefix = path === '.' ? '' : path + '/'
      if (file !== prefix && file.startsWith(prefix)) {
        const child = file.slice(prefix.length).match(/^[^/]+\/?/)[0]
        if (!seen.has(child)) {
          seen.add(child)
          result.push(child.endsWith('/') || fileSize === undefined ? child : child + '  ' + fileSize)
        }
      }
    } else if (name === 'find') {
      if (file.toLowerCase().includes(query.toLowerCase())) result.push(file)
    } else if (name === 'grep' && read) {
      const text = read()
      size += text.length
      if (size > 5000000) break
      for (const [i, line] of text.split('\n').entries()) {
        if (line.includes(query)) result.push(file + ':' + (i + 1) + ': ' + line.slice(0, 400))
        if (result.length >= 100) break
      }
    }
    if (result.length >= 100) break
  }
  return result.join('\n').slice(0, limit)
}
