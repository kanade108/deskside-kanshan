const assert=require('node:assert/strict');
const {BrowserWindow,nativeImage,dialog,screen}=require('electron');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {selectionService}=require('../src/selection.cjs');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

// Exercise the real sandboxed overlay and preload with an in-memory synthetic
// window image. No desktop capture API, process scan or model call is involved.
async function verifyRegionOverlay() {
  const bitmap=Buffer.alloc(80*40*4);
  for(let p=0;p<80*40;p++){
    bitmap[p*4+(p%80<40?2:0)]=255;bitmap[p*4+3]=255;
  }
  const image=nativeImage.createFromBitmap(bitmap,{width:80,height:40});
  const picker=selectionService({locked:()=>false,blockedApps:()=>new Set(),showOverlay:false,
    captureFrame:async()=>({image,frame:image.toDataURL(),label:'合成测试窗口'})});
  const target={handle:'123',pid:123,born:'fixture',app:'fixture'};
  async function loaded(){
    for(let i=0;i<100;i++){
      const w=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/selection.html'));
      if(w && await w.webContents.executeJavaScript("Boolean(document.getElementById('picture')?.naturalWidth)"))return w;
      await sleep(40);
    }
    throw new Error('圈选窗口测试加载超时。');
  }
  try{
    const full=await picker.select(target,true);
    assert.equal(full.target.handle,target.handle);
    assert.equal(full.frame,image.toDataURL());
    assert.equal(full.target.region,undefined);
    const displayId=String(screen.getPrimaryDisplay().id);
    const fullDisplay=await picker.selectSource({kind:'display',id:displayId,whole:true});
    assert.equal(fullDisplay.frame,image.toDataURL());
    assert.equal(fullDisplay.target,null);
    const selected=picker.select(target),win=await loaded();
    const result=await win.webContents.executeJavaScript("document.getElementById('sourceName').textContent");
    assert.equal(result,'合成测试窗口');
    void win.webContents.executeJavaScript("window.selection.done({x:.5,y:0,w:.5,h:1})").catch(()=>{});
    const selection=await selected;
    assert.equal(selection.target.handle,'123');assert.equal(selection.target.region.x,.5);
    const crop=nativeImage.createFromDataURL(selection.frame);
    assert.deepEqual(crop.getSize(),{width:40,height:40});assert.ok(crop.toBitmap()[0]>240);
    const displayPick=picker.selectSource({kind:'display',id:String(screen.getPrimaryDisplay().id)}),displayWindow=await loaded();
    assert.equal(await displayWindow.webContents.executeJavaScript("window.selection.source().then(v=>v.kind)"),'display');
    void displayWindow.webContents.executeJavaScript("window.selection.done({x:0,y:0,w:.25,h:1})").catch(()=>{});
    const displayRegion=await displayPick,displayCrop=nativeImage.createFromDataURL(displayRegion.frame);
    assert.equal(displayRegion.target,null);assert.equal(displayRegion.kind,'display');
    assert.deepEqual(displayCrop.getSize(),{width:20,height:40});assert.ok(displayCrop.toBitmap()[2]>240);
    const cancelled=picker.select(target), second=await loaded();
    void second.webContents.executeJavaScript("document.getElementById('cancel').click()").catch(()=>{});
    assert.equal(await cancelled,null);
  }finally{picker.cancel();}
}
async function verifyWatchOverlay(){await verifyRegionOverlay();await verifyWatchForm();await require('./desktop-screen-smoke.cjs')();}

async function verifyWatchForm(){
  const main=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/index.html'));
  assert.ok(main);
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'ks-watch-form-'));
  const original=dialog.showOpenDialog;
  let pickerProperties;
  let watch;
  try{
    dialog.showOpenDialog=async(_window,options)=>{
      pickerProperties=options.properties;
      return {canceled:false,filePaths:[folder]};
    };
    await main.webContents.executeJavaScript("window.kanshan.action('watch-open')");
    for(let i=0;i<100;i++){
      watch=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/watch.html'));
      if(watch && await watch.webContents.executeJavaScript("Boolean(document.getElementById('rules')?.childElementCount && window.watch)"))break;
      await sleep(40);
    }
    assert.ok(watch);
    const js=code=>watch.webContents.executeJavaScript(code);
    assert.deepEqual(await js("Array.from(document.querySelector('#type').options,o=>o.value)"),['window','folder']);
    assert.equal(await js("document.querySelector('#type').value"),'window');
    assert.equal(await js("document.querySelector('#condition').required"),true);
    async function startFolderWatch(){
      await js("document.getElementById('type').value='folder';document.getElementById('type').onchange();document.getElementById('folder').onclick()");
      assert.deepEqual(pickerProperties,['openDirectory']);
      assert.equal(await js("document.getElementById('chosenFolder').textContent"),path.basename(folder));
      assert.equal(await js("document.querySelector('#condition').required"),false);
      await js("document.getElementById('editor').onsubmit({preventDefault(){}})");
      const rows=await js("window.watch.action('view').then(v=>v.rows)");
      const rule=rows.find(r=>r.label===path.basename(folder)&&r.type==='folder'&&r.state==='active');
      assert.ok(rule);
      return rule.id;
    }
    const cancelledId=await startFolderWatch();
    await js("document.querySelector('#rules article button').onclick()");
    const ruleId=await startFolderWatch();
    await fs.writeFile(path.join(folder,'新导出的报告.pdf'),'fixture');
    for(let i=0;i<100;i++){
      if(await js("document.getElementById('rules').textContent.includes('已提醒')"))break;
      await sleep(80);
    }
    const final=await js("window.watch.action('view').then(v=>v.rows)");
    assert.equal(final.find(r=>r.id===cancelledId)?.state,'cancelled');
    assert.equal(final.find(r=>r.id===ruleId)?.state,'triggered');
  }finally{
    dialog.showOpenDialog=original;
    if(watch && !watch.isDestroyed())watch.close();
    await fs.rm(folder,{recursive:true,force:true});
  }
}
module.exports={verifyWatchOverlay,verifyRegionOverlay};
