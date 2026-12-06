const {allowedWindow}=require('./recorder.cjs');

function awaitThumbnail(sources,signal) {
  const deadline=signal?AbortSignal.any([signal,AbortSignal.timeout(8000)]):AbortSignal.timeout(8000);
  return new Promise((resolve,reject)=>{
    const stop=()=>reject(new Error('画面取图中断或超时，请稍后重试。'));
    if(deadline.aborted){stop();return;}
    deadline.addEventListener('abort',stop,{once:true});
    sources.then(resolve,reject).finally(()=>deadline.removeEventListener('abort',stop));
  });
}
function monitorInfo(screen,id) {
  const displays=screen.getAllDisplays();
  const i=displays.findIndex(d=>String(d.id)===id);
  if(i<0)return null;
  const d=displays[i];
  return {id,bounds:d.bounds,pixels:screen.dipToScreenRect(null,d.bounds),scaleFactor:d.scaleFactor,
    label:'显示器 '+(i+1)+(d.label?' · '+d.label:'')};
}
function validateDisplayWindows(bounds,rows,blocked) {
  if (!Array.isArray(rows) || !rows.length) throw new Error('无法核对显示器上的窗口，请改选一个窗口。');
  const {x,y,width,height}=bounds;
  if (![x,y,width,height].every(Number.isFinite) || width<=0 || height<=0) throw new Error('无法核对显示器范围。');
  for (const row of rows) {
    if (row.hidden || row.minimized || (row.protection!==1 && allowedWindow(row,blocked))) continue;
    const r=row.bounds;
    if (!Array.isArray(r) || r.length!==4 || !r.every(Number.isFinite) ||
        r[2]>r[0] && r[3]>r[1] && r[2]>x && r[0]<x+width && r[3]>y && r[1]<y+height)
      throw new Error('该显示器上有受保护或已忽略的窗口。请选取要看的应用窗口，或先最小化隐私窗口。');
  }
}
async function guardedMonitorImage({id,displayInfo,inspect,read,locked,blockedApps,signal}) {
  const verify=async()=>{
    signal.throwIfAborted();
    if (locked()) throw new Error('桌面已锁定。');
    const info=displayInfo(id);
    if (!info) throw new Error('所选显示器已断开，请重新选择。');
    validateDisplayWindows(info.pixels,await inspect(undefined,signal),blockedApps());
    signal.throwIfAborted();
    if (locked()) throw new Error('桌面已锁定。');
    return info;
  };
  const before=await verify();
  const image=await read(before,signal);
  const after=await verify();
  if (JSON.stringify(before.pixels)!==JSON.stringify(after.pixels) || before.scaleFactor!==after.scaleFactor)
    throw new Error('显示器布局发生改变，请重新选择。');
  if (!image || image.isEmpty()) throw new Error('该显示器未返回画面。');
  return {image,label:before.label};
}
async function displaySnapshot(args) {
  const {image,label}=await guardedMonitorImage(args);
  return {image,label,frame:'data:image/jpeg;base64,'+image.toJPEG(90).toString('base64')};
}
async function monitorThumbnail({screen,desktopCapturer},info,signal,thumbnailSize) {
  const {width,height}=thumbnailSize || info.pixels;
  const entries=await awaitThumbnail(desktopCapturer.getSources({types:['screen'],thumbnailSize:{width,height},fetchWindowIcons:false}),signal);
  const source=entries.find(entry=>entry.display_id===info.id) ||
    (entries.length===1 && screen.getAllDisplays().length===1 && !entries[0].display_id ? entries[0] : null);
  return source?.thumbnail;
}
module.exports={validateDisplayWindows,guardedMonitorImage,displaySnapshot,monitorInfo,monitorThumbnail,awaitThumbnail};
