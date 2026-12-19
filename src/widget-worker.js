// No Node, browser or workspace bindings are installed inside QuickJS.
// One fresh WebAssembly context per view. Only primitive strings cross out.
import { workerData } from 'node:worker_threads'
import { getQuickJS } from 'quickjs-emscripten'

const { buffer, script, html, tabs } = workerData
const status = new Int32Array(buffer, 0, 1)
try {
  const engine = await getQuickJS()
  const deadline = performance.now() + 150
  const outputs = tabs.map((tab, index) => {
    const vm = engine.newContext()
    try {
      vm.runtime.setMemoryLimit(4 * 1024 * 1024)
      vm.runtime.setMaxStackSize(128 * 1024)
      vm.runtime.setInterruptHandler(() => performance.now() >= deadline)
      const result = vm.evalCode(
        'Function("html","tab","index",' +
          JSON.stringify(script) +
          ')(' +
          [html, tab, index].map((arg) => JSON.stringify(arg)).join(',') +
          ')'
      )
      if (result.error) {
        result.error.dispose()
        throw Error()
      }
      const value = result.value
      try {
        if (vm.typeof(value) !== 'string') throw Error()
        const text = vm.getString(value)
        if (text.length > 8192) throw Error()
        return text
      } finally {
        value.dispose()
      }
    } finally {
      vm.dispose()
    }
  })
  const bytes = new TextEncoder().encode(JSON.stringify(outputs))
  new Uint8Array(buffer, 4).set(bytes)
  Atomics.store(status, 0, bytes.length)
} catch {
  Atomics.store(status, 0, -1)
} finally {
  Atomics.notify(status, 0)
}
