const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('owner', {
  request: (command, data) => ipcRenderer.invoke('owner', command, data),
  onThinking: (fn) => {
    const update = (_event, key, text) => fn(key, text)
    ipcRenderer.on('thinking', update)
    return () => ipcRenderer.removeListener('thinking', update)
  },
  onRefresh: (fn) => ipcRenderer.on('refresh', () => fn())
})
