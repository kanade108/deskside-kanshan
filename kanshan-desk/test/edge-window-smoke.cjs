// Windows integration test. Run with Electron; it opens a short-lived Edge
// test profile with a local colored page. Never take the fallback thumbnails.
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs/promises');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {pathToFileURL}=require('node:url');
const {app,BrowserWindow,desktopCapturer,nativeImage}=require('electron');
require('./electron-isolation.cjs').isolateElectron(require('electron'));
const {selectionService}=require('../src/selection.cjs');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const token='Kanshan-Synthetic-'+process.pid;
const root=path.join(os.tmpdir(),token+'-'+Date.now());
app.setPath('userData',path.join(root,'electron'));
app.on('window-all-closed',()=>{});

async function verify() {
  const exe=path.join(process.env['ProgramFiles(x86)'],'Microsoft/Edge/Application/msedge.exe');
  await fs.access(exe);
  await fs.mkdir(root,{recursive:true});
  const file=path.join(root,'fixture.html');
  await fs.writeFile(file,'<!doctype html><meta charset=utf-8><style>html{min-height:100%;background:linear-gradient(90deg,#df2080 50%,#20df60 50%)}</style>'+
    '<script>let p=41950;function update(){document.title=(p++)+" BTC USDT | '+token+'"} update();setInterval(update,200)</script>');
  const edge=spawn(exe,['--user-data-dir='+path.join(root,'edge'),'--no-first-run','--no-default-browser-check','--disable-sync',
    '--disable-background-networking','--app='+pathToFileURL(file).href],{stdio:'ignore'});
  const picker=selectionService({locked:()=>false,blockedApps:()=>new Set(),showOverlay:false});
  const original=desktopCapturer.getSources;
  desktopCapturer.getSources=async options=>{
    assert.equal(options.thumbnailSize.width,0,'Only the selected synthetic HWND may be captured');
    return original.call(desktopCapturer,options);
  };
  try {
    let row;
    for(let i=0;i<35&&!row;i++) {
      row=(await picker.windows()).find(w=>w.app==='msedge'&&w.title.includes(token));
      if(!row) await sleep(250);
    }
    assert.ok(row,'temporary Edge browser appears in the actual selector');
    const selection=picker.select(row);
    // Surface capture errors promptly even before the overlay loads.
    selection.catch(()=>{});
    let overlay;
    for(let i=0;i<100;i++) {
      overlay=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/selection.html'));
      if(overlay && await overlay.webContents.executeJavaScript('!!document.querySelector("#picture")?.naturalWidth'))break;
      await Promise.race([sleep(100),selection.then(()=>{throw Error('selection ended before input');})]);
    }
    assert.ok(overlay,'native Edge snapshot displayed in the region picker');
    void overlay.webContents.executeJavaScript('window.selection.done({x:.05,y:.62,w:.9,h:.2})').catch(()=>{});
    const actual=await selection;
    function checkColors(image) {
      const sample=image.resize({width:20,height:20}).toBitmap();
      const pixel=x=>[...sample.subarray((10*20+x)*4,(10*20+x)*4+3)];
      const [,aGreen,aRed]=pixel(3),[,bGreen,bRed]=pixel(16);
      assert.ok(aRed>175 && aGreen<90 && bGreen>175 && bRed<90,'both painted colors are visible in the cropped browser client');
    }
    checkColors(nativeImage.createFromDataURL(actual.frame));
    await sleep(600);
    const again=await picker.capture(actual.target).catch(async error=>{
      const next=(await picker.windows()).find(w=>w.handle===actual.target.handle);
      if (next?.title.includes(token)) console.error('Synthetic Edge captions:',row.title,actual.label,next.title);
      throw error;
    });
    assert.notEqual(again.label,actual.label);
    checkColors(again.image);
    console.log('PASS: actual isolated Edge listed, selected, cropped and recaptured its two-color web page after live prices changed.');
  } finally {
    desktopCapturer.getSources=original;picker.cancel();
    if(edge.exitCode===null){const exited=once(edge,'exit');edge.kill();await Promise.race([exited,sleep(3000)]);}
  }
}
app.whenReady().then(verify).then(()=>app.exit(0),e=>{console.error(e);app.exit(1);});
process.on('exit',()=>{try{require('node:fs').rmSync(root,{recursive:true,force:true,maxRetries:2});}catch{}});
