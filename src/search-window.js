import { randomUUID } from 'node:crypto'
import { searchPage, searchOrigin as allowed } from './browser.js'

// This window has no owner preload, persistent profile, debugging port or model controls.
// The host supplies the query. The owner can interact with DuckDuckGo and save visible text.
export function searchWindow({ BrowserWindow, session }, query, check, load = searchPage) {
  const isolated = session.fromPartition('search-' + randomUUID(), { cache: false })
  isolated.setPermissionRequestHandler((_wc, _permission, cb) => cb(false))
  isolated.setPermissionCheckHandler(() => false)
  isolated.on('will-download', (e) => e.preventDefault())
  isolated.webRequest.onBeforeRequest((details, done) => done({ cancel: !allowed(details.url) }))
  isolated.protocol.handle('https', async (req) => {
    try {
      check()
      if (!allowed(req.url)) throw Error()
      return await load(req)
    } catch {
      return new Response('Could not load this DuckDuckGo page. Check the connection and try again.', {
        status: 502,
        headers: { 'content-type': 'text/plain' }
      })
    }
  })
  const win = new BrowserWindow({
    width: 1060,
    height: 760,
    show: false,
    title: 'Proposer · DuckDuckGo',
    webPreferences: {
      session: isolated,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: false,
      disableDialogs: true,
      webviewTag: false
    }
  })
  const wc = win.webContents
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('page-title-updated', (e) => e.preventDefault())
  for (const name of ['will-navigate', 'will-redirect', 'will-frame-navigate'])
    wc.on(name, (e, url) => {
      if (!allowed(typeof url === 'string' ? url : e.url)) e.preventDefault()
    })
  win.once('closed', () => {
    isolated.protocol.unhandle('https')
    isolated.webRequest.onBeforeRequest(null)
    isolated.clearStorageData().catch(() => {})
  })
  const target = 'https://html.duckduckgo.com/html/?' + new URLSearchParams({ q: query })
  win.loadURL(target).catch(() => {})
  return {
    close: () => {
      if (!win.isDestroyed()) win.destroy()
    },
    active: () => !win.isDestroyed(),
    show: () => win.show(),
    async preview() {
      if (wc.isLoadingMainFrame()) return ''
      const image = await wc.capturePage(
        {
          x: 0,
          y: 0,
          width: Math.min(1040, win.getContentSize()[0]),
          height: Math.min(680, win.getContentSize()[1])
        },
        { stayHidden: true }
      )
      return image.isEmpty() ? '' : image.resize({ width: 680 }).toDataURL()
    },
    async text() {
      if (wc.isLoadingMainFrame() || !allowed(wc.getURL()))
        throw Error('Wait for the search to finish loading.')
      const body = await wc.executeJavaScriptInIsolatedWorld(1001, [
        { code: 'document.body.innerText.trim().slice(0,65536)' }
      ])
      if (!body) throw Error('No visible text to save.')
      return body
    }
  }
}
