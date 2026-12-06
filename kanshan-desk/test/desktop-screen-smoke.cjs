const {BrowserWindow} = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');

async function exercise() {
  const check = (condition,label) => {if (!condition) throw Error(label);};
  const node = id => document.getElementById(id);
  const calls = op => window.calls.filter(c => c.op === op);
  const tick = () => new Promise(resolve=>setTimeout(resolve,10));
  const state = {settings:{vision:{mode:'time',enabled:false}},hasKey:true,
    imageUploads:{allowed:[],endpoint:'https://model.invalid/v1'},observing:true};
  desktopScreen.render(state);
  check(!calls('region-sources').length && !calls('explain').length,'opening the page stays local');
  check(node('screenAutoState').textContent.includes('只计时'),'timing state shown separately');
  node('selectRegion').click(); await tick();
  check(node('sourceWhole').disabled && node('sourceUse').disabled,'no implicit capture target');
  node('sourceChoice').value='0'; node('sourceChoice').dispatchEvent(new Event('change'));
  node('sourceWhole').click(); await tick();
  const whole=calls('select-region')[0].data;
  check(whole.kind==='window' && whole.whole && whole.handle==='37','exact selected window');
  check(node('screenPreviewImage').querySelector('img')?.src.startsWith('data:image/png'),'local preview');
  check(!calls('explain').length,'preview must not contact a model');
  node('screenQuestion').value='框里写了什么？';
  node('screenRead').click();await tick();
  const request=calls('explain')[0]?.data;
  check(request.regionId==='frame-1' && request.question==='框里写了什么？','explicitly submit just the selection and question');
  check(node('screenAnswer').textContent.includes('未授权'),'a denial is visible and never a fake answer');
  window.permit=true;
  node('screenRead').click();await tick();
  check(node('screenAnswer').textContent==='合成画面回答','real IPC receipt is rendered');
  node('screenRemove').click();await tick();
  check(node('screenFigure').hidden && !node('screenPreviewImage').children.length,'clear removes pixels');
  check(calls('region-preview-closed').length && calls('forget-region').length,'clear releases the protected frame');
  node('selectRegion').click();await tick();
  node('sourceChoice').value='1'; node('sourceChoice').dispatchEvent(new Event('change'));
  node('sourceUse').click(); await tick();
  const crop = calls('select-region').at(-1).data;
  check(crop.kind==='display' && crop.id==='42' && !crop.whole,'explicit display crop action');
  window.locked(); await tick();
  check(!node('screenPreviewImage').children.length && node('screenInput').hidden,'lock releases preview');
  check(calls('explain').length===2,'changing or hiding frames has no network side effects');
}
module.exports = async function verifyDesktopScreen() {
  const ui=path.join(__dirname,'../ui');
  const html=await fs.readFile(path.join(ui,'index.html'),'utf8');
  const win=new BrowserWindow({show:false,webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false}});
  try {
    await win.loadURL('about:blank');
    await win.webContents.executeJavaScript('document.body.innerHTML='+JSON.stringify(html.match(/<body>([\s\S]*?)<\/body>/)[1])+';void 0');
    await win.webContents.executeJavaScript(`const route='screen';window.calls=[];let count=0;
      Object.defineProperty(document,'hidden',{get:()=>false});
      window.kanshan={onClosePrivate(fn){window.locked=fn;},async action(op,data){
        window.calls.push({op,data});
        if(op==='region-sources')return {windows:[{handle:'37',pid:9,born:'fixture',app:'测试',title:'合成窗口'}],displays:[{id:'42',label:'合成屏幕'}]};
        if(op==='select-region')return {id:'frame-'+(++count),label:'测试图'};
        if(op==='region-preview')return {expiresAt:Date.now()+60000,url:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII='};
        if(op==='explain'){if(!window.permit)throw Error('未授权发送图片');return '合成画面回答';}
      }};void 0`);
    for (const file of ['shared.js','desktop-screen.js'])
      await win.webContents.executeJavaScript((await fs.readFile(path.join(ui,file),'utf8')) + '\n;void 0');
    await win.webContents.executeJavaScript('('+exercise.toString()+')()');
  } finally {win.destroy();}
};
