const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('watch',{
  action:(op,data)=>ipcRenderer.invoke('ks-watch',op,data),
  onChange:callback=>ipcRenderer.on('ks-watch-changed',()=>callback()),
});
