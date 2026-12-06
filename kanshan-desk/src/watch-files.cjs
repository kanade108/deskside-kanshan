const {watch}=require('node:fs');

// Keep periodic snapshots as a fallback for missed events and changes during shutdown.
function folderSubscriptions(onEvent) {
  const open=new Map(),retry=new Map();
  function close(id){open.get(id)?.close();open.delete(id);}
  function sync(rows){
    const active=new Set(rows.filter(r=>r.type==='folder' && r.target?.kind==='directory'&&r.state==='active').map(r=>r.id));
    for(const id of open.keys())if(!active.has(id))close(id);
    for(const id of retry.keys())if(!active.has(id))retry.delete(id);
    for(const rule of rows){
      if(!active.has(rule.id)||open.has(rule.id)||(retry.get(rule.id)||0)>Date.now())continue;
      try{
        const handle=watch(rule.target.path,{persistent:false},(event,name)=>{
          if(event!=='rename')return;
          onEvent(rule.id,{event,name:name?.toString()||'',at:Date.now()});
        });
        handle.on('error',()=>{close(rule.id);retry.set(rule.id,Date.now()+30000);});
        open.set(rule.id,handle);
      }catch{retry.set(rule.id,Date.now()+30000);}
    }
  }
  return {sync,close:()=>{for(const id of open.keys())close(id);retry.clear();}};
}
module.exports={folderSubscriptions};
