const path = require('node:path');
const {createHash} = require('node:crypto');
const {allowedWindow} = require('./recorder.cjs');
const {windowInspector}=require('./watch-inspector.cjs');
const {assertSamePage}=require('./watch-identity.cjs');
const {validateDisplayWindows,displaySnapshot,monitorInfo,monitorThumbnail,awaitThumbnail}=require('./display-privacy.cjs');

function normalizeRegion(region) {
  const {x,y,w,h} = region || {};
  if (![x,y,w,h].every(Number.isFinite) || x<0 || y<0 || w<=0 || h<=0 ||
      x+w>1.000001 || y+h>1.000001) throw new Error('选区超出窗口，请重新框选。');
  return {x,y,w:Math.min(w,1-x),h:Math.min(h,1-y)};
}
function pixelRegion(region,width,height) {
  const {x,y,w,h} = normalizeRegion(region);
  const left = Math.min(width-1,Math.floor(x*width)), top = Math.min(height-1,Math.floor(y*height));
  return {x:left,y:top,width:Math.max(1,Math.min(width,Math.ceil((x+w)*width))-left),
    height:Math.max(1,Math.min(height,Math.ceil((y+h)*height))-top)};
}
function ensureTarget(target,row,blocked) {
  if (!row || row.handle!==target.handle || row.pid!==target.pid || row.born!==target.born ||
      (target.app && target.app!==row.app))
    throw new Error('原窗口已关闭或重新打开，请重新选择目标。');
  if (row.pid===process.pid || !allowedWindow(row,blocked)) throw new Error('该窗口在忽略范围内。');
  if (row.protection===1) throw new Error('目标窗口已启用系统截图保护，无法框选或盯梢。');
  if (row.minimized || row.hidden) throw new Error('目标已最小化或位于不可捕获的桌面，恢复后继续。');
  assertSamePage(target,row.title);
}
function utilityWindow(w) {
  const app=w.app.toLowerCase();
  return w.utility ||
    (app==='msedge' && /^(?:(?:microsoft )?edge )?(?:搜索栏|搜尋列|search bar)$/i.test(w.title.trim())) ||
    (/^(?:nvidia(?: share| overlay| app)?|nvcontainer)$/i.test(app) && /^(?:nvidia )?(?:geforce )?overlay$/i.test(w.title.trim()));
}
function selectableWindows(rows,blocked) {
  return rows.filter(w=>w.pid!==process.pid && w.born && w.title && !w.hidden && w.protection!==1 && allowedWindow(w,blocked) && !utilityWindow(w));
}
function behindUtility(current,rows,blocked) {
  const index=rows.findIndex(w=>w.handle===current.handle && w.pid===current.pid);
  if(index>=0) {
    const monitor=rows[index].monitor;
    for(const row of rows.slice(index)) {
      if(row.monitor!==monitor || row.pid===process.pid) continue;
      // Never jump past a private, protected or unavailable foreground to a different app.
      ensureTarget(row,row,blocked);
      if(!utilityWindow(row)) return row;
    }
  }
  throw new Error('请先切换到要圈选的应用主窗口，或在盯梢中选择窗口。');
}
function readableCrop(image,target) {
  if (!image || image.isEmpty()) return null;
  const {width,height}=image.getSize();
  if(target.region && target.aspect && Math.abs((width/height)/target.aspect-1)>.025)
    throw new Error('目标窗口比例已改变，原选区可能移位，请重新圈选。');
  const crop=target.region ? image.crop(pixelRegion(target.region,width,height)) : image;
  const pixels=crop.resize({width:40,height:28}).toBitmap();
  const low=[255,255,255], high=[0,0,0];
  for (let i=0;i<pixels.length;i+=4) {
    for (let c=0;c<3;c++) {
      low[c]=Math.min(low[c],pixels[i+c]);
      high[c]=Math.max(high[c],pixels[i+c]);
    }
  }
  return Math.max(...high)>=14 && high.some((value,c)=>value-low[c]>=3) ? crop : null;
}
function selectionService({locked,blockedApps,captureFrame,onSelecting,showOverlay=true}) {
  const {desktopCapturer,nativeImage,screen,ipcMain,BrowserWindow} = require('electron');
  const native=windowInspector(),inspect=native.inspect;
  let overlay = null, controller = null, collecting=null;
  async function windows(signal) {
    const rows=await inspect(undefined,signal);
    if(locked())throw new Error('桌面已锁定。');
    return selectableWindows(rows,blockedApps());
  }
  const displayInfo=id=>monitorInfo(screen,id);
  async function sources() {
    const rows=await windows();
    return {windows:rows.filter(w=>!w.minimized).map(({handle,pid,born,app,title})=>({handle,pid,born,app,title})),
      displays:screen.getAllDisplays().map(d=>{const {id,label}=displayInfo(String(d.id));return {id,label};})};
  }
  async function selectSource(choice) {
    if (locked()) throw new Error('请先解锁桌面。');
    if (choice?.kind==='display' && typeof choice.id==='string' && displayInfo(choice.id)) return select(choice,choice.whole===true);
    if (choice?.kind==='window') {
      const row=(await windows()).find(w=>w.handle===choice.handle && w.pid===choice.pid && w.born===choice.born);
      if (row && typeof choice.title==='string' && choice.title) {
        const target={...row,pageTitle:choice.title};
        ensureTarget(target,row,blockedApps());
        return select(target,choice.whole===true);
      }
    }
    throw new Error('来源已关闭或无法选取，请刷新后重新选择。');
  }
  function captureDisplay(id,signal) {
    return displaySnapshot({id,displayInfo,inspect,locked,blockedApps,signal,
      read:info=>monitorThumbnail({screen,desktopCapturer},info,signal)});
  }
  async function capture(target,signal) {
    signal?.throwIfAborted();
    if (locked()) throw new Error('桌面已锁定。');
    const [before] = await inspect(target.handle,signal);
    ensureTarget(target,before,blockedApps());
    // Chromium window thumbnails can contain only the browser chrome around a white page.
    // Ask the selected HWND to render its own content, including its GPU client area.
    const shot=await native.snapshot(target.handle,signal);
    const [source]=shot.windows;
    ensureTarget(target,source,blockedApps());
    assertSamePage(before,source.title);
    if (locked()) throw new Error('桌面已锁定。');
    let crop=shot.image && readableCrop(nativeImage.createFromBuffer(Buffer.from(shot.image,'base64')),target);
    const rendered=Boolean(crop);
    if (!crop) {
      collecting??=desktopCapturer.getSources({types:['window'],thumbnailSize:{width:2560,height:1600},fetchWindowIcons:false})
        .finally(()=>{collecting=null;});
      const entries=await awaitThumbnail(collecting,signal);
      const item=entries.find(s=>s.id.startsWith('window:') && s.id.split(':')[1]===target.handle);
      if (!item || !allowedWindow({...source,title:item.name},blockedApps()))
        throw new Error('系统未提供目标窗口的独立画面。');
      assertSamePage(before,item.name);
      crop=readableCrop(item.thumbnail,target);
    }
    const [after] = await inspect(target.handle,signal);
    ensureTarget(target,after,blockedApps());
    signal?.throwIfAborted();
    if (locked()) throw new Error('桌面已锁定。');
    assertSamePage(before,after.title);
    if (!crop) throw new Error('目标画面空白或受保护，暂时无法判断。');
    const bytes=crop.toJPEG(88);
    return {image:crop,frame:'data:image/jpeg;base64,'+bytes.toString('base64'),
      hash:createHash('sha256').update(bytes).digest('hex'),front:before.front&&after.front,rendered,label:after.title};
  }
  function cancel() { controller?.abort();native.close();if (overlay && !overlay.isDestroyed()) overlay.close(); }
  async function select(candidate,whole=false) {
    if (controller) throw new Error('请先完成当前圈选。');
    const pending=controller=new AbortController();
    let target=candidate;
    let resume;
    try {
      resume=onSelecting?.();
      if (!target) {
        const current=await require('./manual-screen.cjs').currentForeground(pending.signal);
        target=behindUtility(current,await inspect(undefined,pending.signal),blockedApps());
      }
      const display=target.kind==='display' ? displayInfo(target.id) : null;
      if (target.kind==='display' && !display) throw new Error('所选显示器已断开。');
      const {handle,pid,born,app}=target;
      const identity=display ? null : {handle,pid,born,app,pageTitle:target.pageTitle || target.title || target.label};
      const snapshot=await (captureFrame ? captureFrame(identity||target,pending.signal) : display ? captureDisplay(display.id,pending.signal) : capture(identity,pending.signal));
      pending.signal.throwIfAborted();
      if (locked()) throw new Error('桌面已锁定。');
      if (whole) return {frame:snapshot.frame,label:snapshot.label,kind:display?'display':'window',
        target:display ? null : {...identity,pageTitle:snapshot.label,label:snapshot.label}};
      const area=display?.bounds || screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds;
      const win=overlay=new BrowserWindow({...area,show:false,frame:false,alwaysOnTop:true,skipTaskbar:true,
        backgroundColor:'#14231f',webPreferences:{preload:path.join(__dirname,'selection-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
      win.setContentProtection(true);
      win.setMenuBarVisibility(false);
      win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
      win.webContents.on('will-navigate',e=>e.preventDefault());
      return await new Promise((resolve,reject)=>{
        let result=null,loadError=null;
        const allowed=e=>!win.isDestroyed() && e.sender===win.webContents && e.senderFrame===e.sender.mainFrame;
        ipcMain.handle('ks-selection-source',e=>{
          if (!allowed(e) || pending.signal.aborted || locked()) throw new Error('圈选已结束。');
          return {frame:snapshot.frame,label:snapshot.label,kind:display?'display':'window'};
        });
        ipcMain.handle('ks-selection-done',(e,region)=>{
          if (!allowed(e)) throw new Error('未知圈选窗口。');
          if (region && !locked() && !pending.signal.aborted) {
            const normalized=normalizeRegion(region);
            const {width,height}=snapshot.image.getSize();
            const selected=snapshot.image.crop(pixelRegion(normalized,width,height)).toJPEG(90);
            result={frame:'data:image/jpeg;base64,'+selected.toString('base64'),label:snapshot.label,kind:display?'display':'window',
              target:display ? null : {...identity,pageTitle:snapshot.label,label:snapshot.label,region:normalized,aspect:width/height}};
          }
          win.close();
        });
        win.once('closed',()=>{
          ipcMain.removeHandler('ks-selection-source');ipcMain.removeHandler('ks-selection-done');overlay=null;
          if(loadError)reject(loadError);else resolve(pending.signal.aborted?null:result);
        });
        win.once('ready-to-show',()=>{if(showOverlay){win.show();win.focus();}});
        win.loadFile(path.join(__dirname,'../ui/selection.html')).catch(error=>{loadError=error;if(!win.isDestroyed())win.close();});
      });
    } finally {if(controller===pending) controller=null;resume?.();}
  }
  return {select,selectSource,capture,windows,sources,cancel,get selecting(){return Boolean(controller);}};
}
module.exports={selectionService,pixelRegion,normalizeRegion,ensureTarget,selectableWindows,behindUtility,displaySnapshot,validateDisplayWindows};
