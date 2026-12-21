import { app, BrowserWindow, ipcMain, session, safeStorage, dialog, shell } from 'electron'
import { join, dirname } from 'node:path'
import { mkdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { grantFile } from '../src/workspace-tools.js'
import { Desktop } from '../src/desktop.js'
import { Live } from '../src/live.js'
import { home, locations } from '../src/storage.js'

import { searchWindow } from '../src/search-window.js'
import { Devices } from './phone.js'

const daemon = process.argv.includes('--daemon')
let devices, search
function closeSearch() {
  search?.view.close()
  search = null
}
const binary = app.isPackaged
  ? join(dirname(process.execPath), 'proposer-link')
  : join(import.meta.dirname, '../transport/target/debug/proposer-link')
process.umask(0o077)
app.setName('Proposer')
const profile = join(home(), 'desktop')
mkdirSync(profile, { recursive: true, mode: 0o700 })
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setAppLogsPath(join(home(), 'logs'))
const entry = pathToFileURL(join(import.meta.dirname, 'index.html')).href
let win, service, live, paths
let refreshQueued = false
// Coalesce repaint requests: a burst of inputs must not queue one full
// snapshot per event.
function pushRefresh() {
  if (refreshQueued) return
  refreshQueued = true
  setTimeout(() => {
    refreshQueued = false
    win?.webContents.send('refresh')
  }, 250)
}
function openWorkspace(sample) {
  if (live?.busy.size || live?.running || live?.evaluating)
    throw Error('Wait for the current connection check to finish')
  const next = new Desktop(sample ? paths.sample : paths.personal, sample)
  closeSearch()
  devices?.close()
  service?.app.bus.db.close()
  service = next
  live?.stop()
  live = new Live(service.app, paths.root, safeStorage)
  live.notify = pushRefresh
  const bus = service.app.bus
  bus.onStep = pushRefresh
  // The chat view mounts streaming text from these tokens alone; a full
  // workspace refresh is only needed for real state changes.
  const pending = new Set()
  bus.onThinking = (key) => {
    if (!win || service.app.bus !== bus) return
    if (pending.has(key)) return
    pending.add(key)
    setTimeout(() => {
      pending.delete(key)
      const text = bus.streamingDetails.get(key)
      if (text && service.app.bus === bus) win?.webContents.send('thinking', key, text)
    }, 40)
  }
  paths.save(sample)
  devices = new Devices(
    binary,
    paths.root,
    sample,
    live,
    pushRefresh,
    safeStorage,
    daemon ? process.argv[process.argv.indexOf('--daemon') + 1] || '' : undefined
  )
}
function snapshot(result) {
  return { state: { ...service.snapshot(), ...live.snapshot(), devices: devices.snapshot() }, result }
}
async function owner(command, data) {
  if (command === 'searchWindow') {
    const { token, action } = data
    if (action === 'start') {
      const current = live
      const { query, event } = current.failedSearch(token)
      if (search?.view.active()) throw Error('Close the other search window first.')
      const view = searchWindow({ BrowserWindow, session }, query, () => current.failedSearch(token))
      search = { token, view }
      current.b.log(event, { actor: 'owner', outcome: 'Opened DuckDuckGo in a temporary browser' })
      return { result: true }
    }
    if (search?.token !== token || !search?.view.active()) return { result: false }
    const { view } = search
    if (action === 'close') closeSearch()
    else if (action === 'show') view.show()
    else if (action === 'preview') return { result: await view.preview() }
    else if (action === 'save') {
      const text = await view.text()
      if (search?.view !== view || !view.active()) throw Error('Search window closed.')
      const id = live.saveSearchPage(token, text)
      closeSearch()
      return snapshot(id)
    } else throw Error('Unknown browser action.')
    return { result: true }
  }
  if (command === 'devices') {
    devices.command(data)
    return snapshot()
  }
  if (command === 'switch') {
    if (daemon) throw Error('Stop the phone daemon before switching workspaces')
    openWorkspace(!service.sample)
    return snapshot()
  }
  if (command === 'grantFile') {
    const current = service
    const result = await dialog.showOpenDialog(win, {
      properties: ['openFile', 'multiSelections'],
      title: 'Allow Proposer to read selected text files'
    })
    if (current !== service) throw Error('Workspace changed')
    const grants = result.filePaths.map((path) => grantFile(path, paths.root))
    if (service.app.extraFiles().length + grants.length > 32) throw Error('Choose at most 32 files')
    service.app.bus.transaction(() => {
      for (const g of grants)
        service.app.bus.run('INSERT OR REPLACE INTO file_grants VALUES(?,?,?)', g.path, g.dev, g.ino)
    })
    return snapshot()
  }
  if (command === 'revokeFile') {
    service.app.bus.run('DELETE FROM file_grants WHERE path=?', data.path)
    return snapshot()
  }
  if (command === 'proposerCommand') {
    const id = live.command(data.id, data.text, data.afterYield)
    live
      .evaluate()
      .catch(() => console.error('Command evaluation failed'))
      .finally(pushRefresh)
    return snapshot(id)
  }
  if (command === 'configure') {
    const id = live.configure(data)
    if (search) {
      try {
        live.failedSearch(search.token)
      } catch {
        closeSearch()
      }
    }
    return snapshot(id)
  }
  if (command === 'sync') {
    const result = await live.sync(data.id, data.action)
    await live.evaluate()
    return snapshot(result)
  }
  // Backfilled inputs settle as done; nothing needs evaluating afterwards.
  if (command === 'backfill') return snapshot(await live.backfill(data.id, data.count))
  if (command === 'review') return snapshot(await live.desktopDecision(data.token, data.approve))
  if (command === 'declineAll') return snapshot({ declined: live.app.declineAll() })
  if (command === 'retryChat') return snapshot(await live.retryChat(data.id))
  if (command === 'cancelQueued') return snapshot(live.cancelQueued(data.id, data.steerId))
  if (command === 'steer') return snapshot(live.steer(data.id, data.text))
  if (command === 'chat') {
    if (data.afterYield) return snapshot(live.queueChat(data.thread, data.text))
    const result = live.startChat(data.text, data.thread)
    if (result instanceof Promise) result.catch(() => console.error('Chat failed')).finally(pushRefresh)
    return snapshot()
  }
  if (command === 'browse') {
    const result = await dialog.showOpenDialog(win, { properties: ['openFile', 'openDirectory'] })
    return { result: result.filePaths[0] || '' }
  }
  if (command === 'metrics')
    return {
      result: Math.round(app.getAppMetrics().reduce((sum, m) => sum + m.memory.workingSetSize, 0) / 1024)
    }
  if (command === 'projectFolder') {
    const files = service.app.files
    if (data.id !== '@memory' && !files.projects().includes(data.id)) throw Error('Unknown workspace')
    const dir = dirname(files.path('PROJECT.md', data.id))
    if (data.file && files.inventory(data.id).some((e) => e.file === data.file))
      shell.showItemInFolder(join(dir, data.file))
    else await shell.openPath(dir)
    return snapshot()
  }
  if (command === 'revealPrompts') {
    const error = await shell.openPath(join(service.app.files.root, 'prompts'))
    if (error) throw Error('Unable to open the prompts folder. Reopen the workspace and try again.')
    return snapshot()
  }
  if (command === 'reveal') {
    await shell.openPath(paths.root)
    return snapshot()
  }
  const response = service.dispatch(command, data)
  // Return the input ID immediately so its journal can be opened during model calls.
  if (['email', 'disclose', 'retryReview', 'dreams', 'dream'].includes(command))
    live
      .evaluate()
      .catch(() => console.error('Input evaluation failed'))
      .finally(pushRefresh)
  if (response.state) Object.assign(response.state, live.snapshot(), { devices: devices.snapshot() })
  return response
}
function window() {
  win = new BrowserWindow({
    width: 1220,
    height: 855,
    minWidth: 940,
    minHeight: 660,
    backgroundColor: '#111318',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      preload: join(import.meta.dirname, 'preload.cjs')
    }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.on('closed', () => {
    closeSearch()
    win = null
  })
  win.loadURL(entry)
}
if (!app.requestSingleInstanceLock()) app.quit()
else
  app
    .whenReady()
    .then(() => {
      paths = locations()
      session.defaultSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false))
      openWorkspace(paths.current)
      ipcMain.handle('owner', async (event, command, data) => {
        if (
          event.sender !== win?.webContents ||
          event.senderFrame !== win.webContents.mainFrame ||
          event.senderFrame.url !== entry
        )
          throw Error('Invalid frame')
        const out = await owner(command, data)
        if (out?.state && command !== 'snapshot') pushRefresh()
        return out
      })
      if (daemon) {
        console.log('Serving', service.sample ? 'sample' : 'personal', 'workspace')
        process.once('SIGINT', () => app.quit())
        process.once('SIGTERM', () => app.quit())
      } else window()
      async function schedule() {
        try {
          const changed = service.schedule()
          if ((await live.background()) || changed) pushRefresh()
        } catch (error) {
          console.error(error.message)
        }
      }
      schedule()
      setInterval(schedule, 5000).unref()
      for (const event of ['activate', 'second-instance'])
        app.on(event, () => {
          if (!win) window()
          else win.show()
        })
    })
    .catch((e) => {
      dialog.showErrorBox('Unable to open Proposer', e.message)
      app.quit()
    })
app.on('before-quit', () => {
  closeSearch()
  devices?.close()
  live?.stop()
})
app.on('window-all-closed', () => {
  if (!daemon && !service?.app.options().keepRunning) app.quit()
})
