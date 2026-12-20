import { app, BrowserWindow, session } from 'electron'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { searchPage } from '../src/browser.js'
import { searchWindow } from '../src/search-window.js'

app.setPath('userData', mkdtempSync(join(tmpdir(), 'search-smoke-')))
app.whenReady().then(async () => {
  try {
    const requests = []
    const view = searchWindow(
      { BrowserWindow, session },
      'a & b',
      () => {},
      (req) =>
        searchPage(req, async (url, options) => {
          requests.push(url.href)
          return new Response(
            options.method === 'POST'
              ? 'Submitted'
              : '<h1>Private test</h1><script>document.body.innerText=123</script><form method="post" action="/html/"><button name="q" value="test">Interact</button></form>',
            { status: 202, headers: { 'content-type': 'text/html' } }
          )
        })
    )
    const [win] = BrowserWindow.getAllWindows()
    const wc = win.webContents
    assert.notEqual(wc.session, session.defaultSession)
    assert.equal(wc.session.isPersistent(), false)
    await new Promise((resolve, reject) => {
      wc.once('did-stop-loading', resolve)
      wc.once('did-fail-load', () => reject(Error('Load failed')))
      setTimeout(() => reject(Error('Timed out')), 6000)
    })
    assert.equal(new URL(requests[0]).searchParams.get('q'), 'a & b')
    assert.equal(await wc.executeJavaScript('typeof window.owner + typeof require'), 'undefinedundefined')
    assert.match(await view.text(), /Private test/)
    assert.match(await view.preview(), /^data:image\/png/)
    assert.equal(win.isVisible(), false)
    view.show()
    assert.ok(win.isVisible())
    const loaded = new Promise((resolve, reject) => {
      wc.once('did-stop-loading', resolve)
      setTimeout(() => reject(Error('Form timed out')), 5000)
    })
    await wc.executeJavaScript('document.querySelector("button").click()')
    await loaded
    assert.equal(await view.text(), 'Submitted')
    await wc.loadURL('https://example.org').catch(() => {})
    assert.equal(requests.length, 2)
    view.close()
    assert.equal(view.active(), false)
    console.log('Temporary search window passed')
    app.exit(0)
  } catch (error) {
    console.error(error)
    app.exit(1)
  }
})
