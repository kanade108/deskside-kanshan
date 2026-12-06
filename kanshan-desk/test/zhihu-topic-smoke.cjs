const {BrowserWindow} = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');

async function exerciseTopic() {
  const check=(ok,message)=>{if (!ok) throw new Error(message);};
  const get=id=>document.getElementById(id);
  const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
  check(!get('askTopic') && !get('topicDialog'),'快速聊天仍提供专属知乎操作');
  const draft='我在知乎上看到读书方法，晚上聊聊我的计划。';
  get('message').value=draft;
  get('share').checked=true;
  window.pushState({chatting:false,chat:[{id:1,role:'assistant',content:'稍后读书',origin:'reminder'}],settings:{}});
  check(get('message').value===draft && get('share').checked,'提醒广播覆盖了聊天草稿或手帐选项');
  get('send').requestSubmit();get('send').requestSubmit();
  const calls=window.calls.filter(call=>call.op==='chat');
  check(calls.length===1 && calls[0].data.text===draft && calls[0].data.share,'快捷聊天没有保留提交的文字和手帐选项');
  check(get('sendBtn').disabled,'发送中仍允许重复提交');
  window.releaseChat();await tick();
  check(!get('sendBtn').disabled && !get('message').value,'正常聊天发送后不能继续输入');
}

module.exports = async function verifyZhihuTopic() {
  const ui=path.join(__dirname,'../ui');
  const shell=await fs.readFile(path.join(ui,'quick.html'),'utf8');
  const win=new BrowserWindow({show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true}});
  try {
    await win.loadURL('about:blank');
    await win.webContents.executeJavaScript('document.body.innerHTML='+JSON.stringify(shell.match(/<body>([\s\S]*?)<\/body>/u)[1])+'; void 0');
    await win.webContents.executeJavaScript(`window.calls=[];window.kanshan={
      onState(fn){window.pushState=fn;},onFocus(){},async action(op,data) {
        window.calls.push({op,data});
        if(op==='chat') return new Promise(resolve=>window.releaseChat=resolve);
      }};void 0`);
    for (const file of ['shared.js','quick.js'])
      await win.webContents.executeJavaScript(await fs.readFile(path.join(ui,file),'utf8'));
    await win.webContents.executeJavaScript('('+exerciseTopic.toString()+')()');
  } finally {win.destroy();}
};
