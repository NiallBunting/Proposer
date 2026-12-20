import { Worker } from 'node:worker_threads'
import { parse } from 'acorn'
import { parseDocument } from 'htmlparser2'

function check(ok) {
  if (!ok) throw Error('Invalid widget')
}

// Rebuild a small presentation tree, never forward raw markup to a browser.
// Both clients render text, typography and colours from these same nodes.
const tags = new Set('div span p h1 h2 h3 strong b em i br ul ol li code'.split(' '))
export function widgetTree(html) {
  check(typeof html === 'string' && html.length <= 8192 && !html.includes('\0'))
  let remaining = 160
  let visible = false
  function visit(node, depth) {
    check(depth <= 10 && --remaining >= 0)
    if (node.type === 'text') {
      if (node.data.trim()) visible = true
      return node.data
    }
    check(node.type === 'tag' && tags.has(node.name))
    check(Object.keys(node.attribs).every((key) => key === 'style'))
    const style = {}
    for (const entry of (node.attribs.style || '').split(';')) {
      if (!entry.trim()) continue
      const match = /^\s*(color|background-color)\s*:\s*(#[\da-fA-F]{6})\s*$/.exec(entry)
      check(match)
      style[match[1] === 'color' ? 'color' : 'backgroundColor'] = match[2]
    }
    return { tag: node.name, style, children: node.children.map((child) => visit(child, depth + 1)) }
  }
  const nodes = parseDocument(html).children.map((node) => visit(node, 0))
  check(visible)
  return nodes
}

export function validWidget(c, now = Date.now()) {
  return !widgetError(c, now)
}

export function widgetError(c, now = Date.now()) {
  let rule = 'Use 1 or 2 columns and 1 to 3 rows.'
  try {
    check([1, 2].includes(c.columns) && [1, 2, 3].includes(c.rows))
    rule = 'Use a valid future UTC expiresAt ending in Z, with seconds and optional milliseconds.'
    check(
      typeof c.expiresAt === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(c.expiresAt)
    )
    const expires = Date.parse(c.expiresAt)
    check(
      expires > now &&
        new Date(expires).toISOString() ===
          (c.expiresAt.includes('.') ? c.expiresAt : c.expiresAt.replace('Z', '.000Z'))
    )
    rule =
      'Use visible text and simple HTML up to 8192 characters. Only color and background-color with six-digit hex values are allowed in style. Omit HTML if unsure.'
    if (c.html !== undefined) widgetTree(c.html)
    rule = 'Supply a valid JavaScript function body up to 8192 characters or omit script and tabs.'
    if (c.script !== undefined) {
      check(
        typeof c.script === 'string' && c.script.trim() && c.script.length <= 8192 && !c.script.includes('\0')
      )
      const program = parse('function render(html,tab,index){\n' + c.script + '\n}', { ecmaVersion: 2023 })
      check(program.body.length === 1)
    }
    rule = 'Tabs require a script and 2 to 5 distinct single-line labels of 1 to 24 characters.'
    if (c.tabs !== undefined) {
      check(
        c.script &&
          Array.isArray(c.tabs) &&
          c.tabs.length >= 2 &&
          c.tabs.length <= 5 &&
          new Set(c.tabs).size === c.tabs.length &&
          c.tabs.every((t) => typeof t === 'string' && t.trim() && /^[^\x00-\x1f]{1,24}$/.test(t))
      )
    }
    return null
  } catch {
    return rule
  }
}

// Called only after execution rechecks BOTH permissions. The journal executor
// is synchronous. Use a hard wall limit even if guest native code fails to yield.
export function verifyViews({ html = '', script, tabs = [''] }) {
  if (!script) return html ? [{ label: '', nodes: widgetTree(html) }] : []
  const buffer = new SharedArrayBuffer(65540)
  const status = new Int32Array(buffer, 0, 1)
  const worker = new Worker(new URL('./widget-worker.js', import.meta.url), {
    workerData: { buffer, html, script, tabs },
    execArgv: [],
    env: {},
    resourceLimits: { maxOldGenerationSizeMb: 32 }
  })
  worker.on('error', () => {})
  try {
    Atomics.wait(status, 0, 0, 2000)
    const length = Atomics.load(status, 0)
    check(length > 0)
    const results = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, length)))
    check(Array.isArray(results) && results.length === tabs.length)
    const views = tabs.map((label, index) => ({ label, nodes: widgetTree(results[index]) }))
    check(Buffer.byteLength(JSON.stringify(views)) <= 65536)
    return views
  } finally {
    worker.terminate()
  }
}
