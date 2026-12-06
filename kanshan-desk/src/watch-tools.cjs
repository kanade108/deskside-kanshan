const path=require('node:path');
const fs=require('node:fs/promises');
const {app,BrowserWindow,ipcMain,dialog}=require('electron');
const {iconPath,setTaskbarIdentity}=require('./desktop-brand.cjs');
const {selectionService,ensureTarget,normalizeRegion}=require('./selection.cjs');
const {windowLabel}=require('./watch-identity.cjs');
const {WatchManager}=require('./watch-manager.cjs');
const {folderSubscriptions}=require('./watch-files.cjs');
const {sampleFolder,decide}=require('./watch-sources.cjs');

function loadWatchRules(timeline) {
  const stored=timeline.setting('watchRules',[]);
  const rules=[];
  let changed=false;
  for(const row of stored){
    if(row?.type==='window' || (row?.type==='folder' && (row.state!=='active' || row.target?.kind==='directory'))){
      rules.push(row);
    }else if(row?.type==='file' && row.target?.kind==='directory'){
      const {readText,...directory}=row;
      rules.push({...directory,type:'folder'});
      changed=true;
    }else{
      // Completed alerts have their own entry in the chat history.
      changed=true;
    }
  }
  if(changed || timeline.setting('watchFinnhubKey')!==null){
    timeline.db.exec('BEGIN IMMEDIATE');
    try{
      if(changed)timeline.setSetting('watchRules',rules);
      timeline.db.prepare('DELETE FROM settings WHERE key=?').run('watchFinnhubKey');
      timeline.db.exec('COMMIT');
    }catch(error){timeline.db.exec('ROLLBACK');throw error;}
  }
  return rules;
}

function createWatchTools({timeline,model,blockedApps,locked,notify,authorizeWindow,canSendWindow,onSelecting}) {
  const picker=selectionService({blockedApps,locked,onSelecting});
  const showWindow=!process.argv.includes('--smoke');
  let win=null,draft={},folderChoice=null,chosen=null,revision=0,disposed=false;
  const manager=new WatchManager({
    load:()=>loadWatchRules(timeline),
    save:(rows,message)=>{
      if(message){
        timeline.db.exec('BEGIN IMMEDIATE');
        try{timeline.setSetting('watchRules',rows);timeline.addMessage('assistant',message);timeline.db.exec('COMMIT');}
        catch(error){timeline.db.exec('ROLLBACK');throw error;}
      }else timeline.setSetting('watchRules',rows);
      if(win&&!win.isDestroyed())win.webContents.send('ks-watch-changed');
    },
    locked:()=>disposed||locked(),notify,
    capture:(target,signal)=>{
      if(canSendWindow && !canSendWindow()) throw new Error('窗口盯梢传图未授权，请在手帐偏好的「图片隐私」中开启。');
      return picker.capture(target,signal);
    },folder:sampleFolder,
    judge:(condition,evidence,frame,signal)=>decide(condition,evidence,frame,model,signal),
  });
  const subscriptions=folderSubscriptions((id,event)=>manager.folderChanged(id,event));
  const timer=setInterval(()=>{
    if(disposed||locked())return;
    subscriptions.sync(manager.rows);
    void manager.tick().catch(()=>{});
  },2000);
  timer.unref();
  function view() {
    return {rows:manager.describe(),draft,revision,selectedWindow:chosen?windowLabel(chosen):'',selectedFolder:folderChoice?.label||'',locked:locked()};
  }
  function open(input={}) {
    if(disposed)return;
    if(input && (input.condition || input.type || input.target)){
      if(input.type && !['window','folder'].includes(input.type))throw new Error('请选择窗口或文件夹。');
      draft={type:input.type||'window',condition:String(input.condition||'').slice(0,400)};
      chosen=input.target||null;folderChoice=null;revision++;
    }
    if(win&&!win.isDestroyed()){if(showWindow){win.show();win.focus();}win.webContents.send('ks-watch-changed');return;}
    win=new BrowserWindow({width:670,height:760,minWidth:440,minHeight:440,show:false,autoHideMenuBar:true,
      title:'看山盯梢',icon:iconPath,backgroundColor:'#f8f5ec',webPreferences:{preload:path.join(__dirname,'watch-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
    setTaskbarIdentity(win,app);
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',e=>e.preventDefault());
    win.once('ready-to-show',()=>{if(win&&showWindow){win.show();win.focus();}});
    win.on('closed',()=>{win=null;draft={};folderChoice=null;chosen=null;revision++;});
    void win.loadFile(path.join(__dirname,'../ui/watch.html'));
  }
  const own=e=>win && !win.isDestroyed() && e.sender===win.webContents && e.senderFrame===e.sender.mainFrame;
  function cancel(id){
    const result=manager.cancel(id);
    subscriptions.sync(locked()?[]:manager.rows);
    return result;
  }
  async function action(e,op,data={}) {
    if(!own(e)) throw new Error('未知盯梢窗口。');
    if(op==='view')return view();
    if(op==='cancel')return cancel(data.id);
    if(op==='new'){draft={};chosen=null;folderChoice=null;revision++;return view();}
    if(locked())throw new Error('请先解锁桌面。');
    if(op==='replace'){
      const rule=manager.rows.find(r=>r.type==='window'&&r.id===data.id&&r.state==='active');
      if(!rule)throw new Error('这项盯梢已经结束。');
      draft={rebind:rule.id,type:'window',condition:rule.condition,every:rule.every};
      chosen=null;folderChoice=null;revision++;return view();
    }
    if(op==='windows'){
      const rows=await picker.windows();
      return rows.map(({handle,pid,born,app,title,minimized})=>({handle,pid,born,app,title,minimized}));
    }
    if(op==='choose-window'){
      const rows=await picker.windows();
      const row=rows.find(w=>w.handle===data.handle && w.pid===data.pid && w.born===data.born);
      if(!row)throw new Error('该窗口已关闭或不可选。');
      const target={handle:row.handle,pid:row.pid,born:row.born,app:row.app,pageTitle:data.selectedTitle || row.title};
      ensureTarget(target,row,blockedApps());
      target.label=windowLabel(target);
      if(data.region){
        const selected=await picker.select(target);
        if(!selected)return null;
        chosen={...selected.target,label:windowLabel(selected.target)};
      }else chosen=target;
      return chosen.label;
    }
    if(op==='choose-folder'){
      const pick=await dialog.showOpenDialog(win,{title:'选择要观察的文件夹',properties:['openDirectory']});
      if(pick.canceled || !pick.filePaths.length)return null;
      const location=pick.filePaths[0];
      const stat=await fs.lstat(location);
      if(!stat.isDirectory() || stat.isSymbolicLink())throw new Error('请选择一个本机文件夹。');
      folderChoice={path:location,realPath:await fs.realpath(location),kind:'directory',label:path.basename(location)||location};
      return folderChoice.label;
    }
    if(op==='create'){
      const type=data.type;
      let condition=String(data.condition||'').trim().slice(0,400);
      let source;
      const every=Number(data.every);
      if(!Number.isInteger(every) || every<5 || every>3600)throw new Error('检查间隔请输入 5 至 3600 秒。');
      if(type==='window'){
        if(!chosen)throw new Error('请先选择一个窗口或选区。');
        if(!condition)throw new Error('请写下希望看山何时提醒。');
        if(authorizeWindow && !await authorizeWindow()) throw new Error('没有获得窗口盯梢传图授权。');
        const target={...chosen,...(chosen.region&&{region:normalizeRegion(chosen.region)})};
        source={target,label:windowLabel(target)};
      }else if(type==='folder'){
        if(!folderChoice)throw new Error('请先选择一个文件夹。');
        const target={...folderChoice};
        const automatic=!condition;
        const baseline=await sampleFolder(target);
        if(!baseline.facts.exists)throw new Error('所选文件夹已移除，请重新选择。');
        condition=condition || '文件夹内的项目名称有变动';
        source={target,label:target.label,automatic,last:{signature:baseline.signature,names:baseline.names,
          metadata:{exists:true,count:baseline.facts.count},evaluated:false}};
      }else throw new Error('请选择窗口或文件夹。');
      const custom=type==='window'||!source.automatic;
      if(custom&&!model()?.key)throw new Error('自由条件需要先在手帐偏好中连接模型。');
      if(locked())throw new Error('桌面已暂停，未创建盯梢。');
      const rule={type,every,condition,...source};
      const id=draft.rebind||null;
      if(id){
        if(type!=='window')throw new Error('重选窗口时请选择窗口来源。');
        manager.replaceWindow(id,rule);
      }
      const saved=id||manager.add(rule);
      subscriptions.sync(manager.rows);
      draft={};chosen=null;folderChoice=null;revision++;return saved;
    }
    throw new Error('未知盯梢操作。');
  }
  ipcMain.handle('ks-watch',action);
  return {open,selectSource:picker.selectSource,sources:picker.sources,get selecting(){return picker.selecting;},describe:()=>manager.describe(),cancel,
    pause:()=>{subscriptions.close();manager.pause();picker.cancel();},
    dispose:()=>{disposed=true;clearInterval(timer);subscriptions.close();manager.pause();picker.cancel();ipcMain.removeHandler('ks-watch');win?.destroy();}};
}
module.exports={createWatchTools};
