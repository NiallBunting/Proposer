const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('owner', {
  request: (command, data) => ipcRenderer.invoke('owner', command, data),
  onRefresh: (fn) => ipcRenderer.on('refresh', () => fn())
})
