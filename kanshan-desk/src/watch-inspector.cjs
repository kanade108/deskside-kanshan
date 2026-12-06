const path=require('node:path');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const {readFileSync}=require('node:fs');
const source=readFileSync(path.join(__dirname,'watch-window.ps1'),'utf8');
const command=Buffer.from('& {\n'+source+'\n} -Stream','utf16le').toString('base64');

// Compile Win32 bindings once. Request IDs keep concurrent and cancelled reads separate.
function windowInspector(idleMs=45000) {
  let processRef=null,idleTimer,seq=0;
  const pending=new Map();
  function close(){
    clearTimeout(idleTimer);
    const child=processRef;processRef=null;
    child?.kill();
    for(const finish of [...pending.values()])finish(new Error('窗口状态读取已停止。'));
  }
  function idle(){
    clearTimeout(idleTimer);
    if(idleMs && !pending.size && processRef){idleTimer=setTimeout(close,idleMs);idleTimer.unref();}
  }
  function start(){
    if(processRef)return processRef;
    const executable=path.join(process.env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
    const child=processRef=spawn(executable,['-NoProfile','-NonInteractive','-EncodedCommand',command],
      {windowsHide:true,stdio:['pipe','pipe','ignore']});
    const stop=()=>{if(processRef===child)close();};
    child.on('error',stop);child.on('exit',stop);child.stdin.on('error',stop);
    createInterface({input:child.stdout}).on('line',line=>{
      let reply;try{reply=JSON.parse(line);}catch{return;}
      if(Array.isArray(reply.windows))pending.get(reply.id)?.(null,reply);
    });
    return child;
  }
  function request(handle,signal,frame=false,command='list'){
    if(process.platform!=='win32')return Promise.reject(new Error('目标窗口捕获目前需要 Windows。'));
    if(handle!==undefined && !/^\d{1,18}$/.test(handle))return Promise.reject(new Error('窗口标识无效。'));
    signal?.throwIfAborted();clearTimeout(idleTimer);
    const child=start(), id=String(++seq);
    return new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>{
        finish(new Error('目标窗口响应超时，将稍后重试。'));
        // PrintWindow is synchronous in the helper and may block inside another app.
        if(processRef===child)close();
      },10000);
      const abort=()=>finish(new Error('已取消窗口检查。'));
      function finish(error,value){
        if(!pending.delete(id))return;
        clearTimeout(timeout);signal?.removeEventListener('abort',abort);idle();
        if(error)reject(error);else resolve(value);
      }
      pending.set(id,finish);signal?.addEventListener('abort',abort,{once:true});
      child.stdin.write(id+','+(frame?'frame:':'')+(handle||command)+'\n');
    });
  }
  return {inspect:(handle,signal)=>request(handle,signal).then(reply=>reply.windows),
    foreground:signal=>request(undefined,signal,false,'foreground').then(reply=>reply.windows[0]),
    snapshot:(handle,signal)=>request(handle,signal,true),close};
}
module.exports={windowInspector};
