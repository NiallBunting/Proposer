import { app, BrowserWindow, ipcMain, session, safeStorage, dialog, shell } from 'electron'
import { join, dirname } from 'node:path'
import { mkdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { Desktop } from '../src/desktop.js'
import { Live } from '../src/live.js'
import { home, locations } from '../src/storage.js'

process.umask(0o077)
app.setName('Proposer')
const profile = join(home(), 'desktop')
mkdirSync(profile, { recursive: true, mode: 0o700 })
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setAppLogsPath(join(home(), 'logs'))
const entry = pathToFileURL(join(import.meta.dirname, 'index.html')).href
let win, service, live, paths
function openWorkspace(sample) {
  if (live?.busy.size || live?.running || live?.evaluating)
    throw Error('Wait for the current connection check to finish')
  const next = new Desktop(sample ? paths.sample : paths.personal, sample)
  service?.app.bus.db.close()
  service = next
  live = new Live(service.app, paths.root, safeStorage)
  paths.save(sample)
}
function snapshot(result) {
  return { state: { ...service.snapshot(), ...live.snapshot() }, result }
}
async function owner(command, data) {
  if (command === 'switch') {
    openWorkspace(!service.sample)
    return snapshot()
  }
  if (command === 'configure') return snapshot(live.configure(data))
  if (command === 'sync') {
    const result = await live.sync(data.id, data.action)
    await live.evaluate()
    return snapshot(result)
  }
  if (command === 'output' && data.thread)
    return snapshot(await live.chatOutput(data.thread, data.id, data.call))
  if (command === 'output') return snapshot(await live.proposeOutput(data.id, data.call))
  if (command === 'review') return snapshot(await live.decision(data.token, data.approve))
  if (command === 'chat') return snapshot(await live.chat(data.text, data.thread))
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
    if (!files.projects().includes(data.id)) throw Error('Unknown workspace')
    const dir = dirname(files.path('PROJECT.md', data.id))
    if (data.file && files.inventory(data.id).some((e) => e.file === data.file))
      shell.showItemInFolder(join(dir, data.file))
    else await shell.openPath(dir)
    return snapshot()
  }
  if (command === 'reveal') {
    await shell.openPath(paths.root)
    return snapshot()
  }
  const response = service.dispatch(command, data)
  if (command === 'email' && (await live.evaluate())) return snapshot(response.result)
  if (response.state) Object.assign(response.state, live.snapshot())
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
      ipcMain.handle('owner', (event, command, data) => {
        if (
          event.sender !== win?.webContents ||
          event.senderFrame !== win.webContents.mainFrame ||
          event.senderFrame.url !== entry
        )
          throw Error('Invalid frame')
        return owner(command, data)
      })
      window()
      async function schedule() {
        try {
          const changed = service.schedule()
          if ((await live.background()) || changed) win?.webContents.send('refresh')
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
app.on('window-all-closed', () => {
  if (!service?.app.options().keepRunning) app.quit()
})
