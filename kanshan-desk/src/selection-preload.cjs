const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('selection',{
  source:()=>ipcRenderer.invoke('ks-selection-source'),done:region=>ipcRenderer.invoke('ks-selection-done',region),
});
