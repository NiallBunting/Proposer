import { lstatSync } from 'node:fs'
import { Worker } from 'node:worker_threads'

export function validQuery(args) {
  return (
    args &&
    Object.keys(args).sort().join() === 'query,reason' &&
    typeof args.query === 'string' &&
    args.query.length <= 4096 &&
    /^\s*(select|with)\b[^;\0]*;?\s*$/i.test(args.query)
  )
}

export function querySnapshot(query, tables) {
  return new Promise((resolve) => {
    const worker = new Worker(new URL('./sql-worker.js', import.meta.url), {
      workerData: { query, tables },
      env: {},
      execArgv: [],
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 48 }
    })
    const timer = setTimeout(() => finish(null), 3000)
    function finish(result) {
      clearTimeout(timer)
      resolve(result)
      worker.terminate()
    }
    worker.once('message', finish)
    worker.once('error', () => finish(null))
    worker.once('exit', () => {
      clearTimeout(timer)
      resolve(null)
    })
  })
}

export function workspaceRows(app, project, options, ids) {
  const names = app.files
    .projects()
    .concat('@memory')
    .filter((name) => !project || project === name)
  const projects = names.map((name) => [name])
  const tasks = []
  const tasksAvailable = options.workspaceTools && options.workspaceRead === 'allow'
  if (tasksAvailable) {
    let remaining = 4000000
    for (const name of names) {
      const stat = lstatSync(app.files.path('TASKS.md', name), { throwIfNoEntry: false })
      if (!stat) continue
      remaining -= stat.size
      if (stat.size > 500000 || remaining < 0) throw Error('Task file limit exceeded')
      for (const line of app.files.read('TASKS.md', name).split(/\r?\n/)) {
        const match = /^- \[([ xX])\] (.+)$/.exec(line)
        if (!match) continue
        const source = Number(/ <!-- unverified input (\d+) -->$/.exec(line)?.[1])
        tasks.push([
          name,
          match[2].split(' <!--')[0],
          match[1] === ' ' ? 'open' : 'done',
          ids.has(source) ? source : null
        ])
        if (tasks.length > 10000) throw Error('Task limit exceeded')
      }
    }
  }
  return { projects, tasks, tasksAvailable }
}
