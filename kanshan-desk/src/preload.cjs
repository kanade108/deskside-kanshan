const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kanshan', {
  action: (action, data) => ipcRenderer.invoke('kanshan:action', action, data),
  onRoute: (callback) => ipcRenderer.on('kanshan:route', (_event, route, date) => callback(route, date)),
  onFocus: (callback) => ipcRenderer.on('kanshan:focus', () => callback()),
  onClosePrivate: (callback) => ipcRenderer.on('kanshan:close-private', () => callback()),
  onState: (callback) => ipcRenderer.on('kanshan:state', (_event, state) => callback(state)),
});
