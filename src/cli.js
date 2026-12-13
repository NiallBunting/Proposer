import { readFileSync } from 'node:fs'
import { locations } from './storage.js'
import { App } from './app.js'

process.umask(0o077)
const [command, arg] = process.argv.slice(2)
const app = new App(locations().personal)
const bus = app.bus
function run() {
  switch (command) {
    case 'receive': {
      const id = app.receive(JSON.parse(readFileSync(arg, 'utf8')))
      app.drain()
      return bus.trace(id)
    }
    case 'tick': {
      const id = app.tick()
      app.drain()
      return bus.trace(id)
    }
    case 'resume':
      app.drain()
      return app.pending()
    case 'pending':
      return app.pending()
    case 'approve':
      return app.review(arg, true)
    case 'reject':
      return app.review(arg, false)
    case 'tasks':
      return app.files.tasks()
    case 'inputs':
      return bus.all("SELECT * FROM events WHERE topic!='expired' ORDER BY id DESC")
    case 'trace':
      return bus.trace(Number(arg))
    case 'raw':
      return bus.one('SELECT raw,rejected FROM quarantine WHERE event=?', Number(arg))
    case 'history':
      return bus.all(`SELECT v.* FROM versions v JOIN operations o USING(event)
      WHERE o.state='executed' ORDER BY event DESC`)
    default:
      throw Error(
        'Use receive FILE, inputs, trace ID, raw ID, pending, approve TOKEN, reject TOKEN, tasks, history, tick or resume'
      )
  }
}
try {
  console.log(JSON.stringify(run() ?? null, null, 2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  bus.db.close()
}
