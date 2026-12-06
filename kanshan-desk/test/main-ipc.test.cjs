// Exercise the real main entry and its SQLite databases. Only Electron's OS
// objects and model transport are replaced; this test never starts a desktop,
// reads an existing profile, captures the screen or launches Codex.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const Module = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {Timeline} = require('../src/timeline.cjs');
const {VisualMemory} = require('../src/visual-memory.cjs');
const dateKey = d => [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
const tick = () => new Promise(resolve=>setImmediate(resolve));

test('main IPC routes goals through chat confirmation, scopes watch/Codex/poster actions to the owning window',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kanshan-ipc-'));
  const source=path.join(dir,'example.txt'); fs.writeFileSync(source,'synthetic');
  const watched=path.join(dir,'incoming');
  fs.mkdirSync(watched);
  let pickedFolder=watched;
  let consentChoice=1;
  const consentDialogs=[];
  const seed=new Timeline(path.join(dir,'timebook.sqlite'));
  const externalDirectory=path.join(dir,'external-drive');
  const detachedFile=path.join(dir,'detached.sqlite');
  const archive=new VisualMemory(detachedFile);
  const archivedId=archive.add(Date.now(),Buffer.from(Buffer.from('fixture picture').toString('base64')),'test caption');
  seed.setSetting('visualDirectory',externalDirectory);
  seed.setSetting('visualArchiveId',archive.archiveId);
  archive.close();
  let pickedVisualDirectory=null;
  seed.setSetting('preferences',{consent:false,auto:false,reminders:false,blockedApps:[],vision:{mode:'time',endpoint:'https://model.invalid/v1/chat/completions',model:'fixture'}});
  const legacyDirectory={id:'prior-folder',type:'file',target:{kind:'directory',path:watched,realPath:fs.realpathSync(watched)},
    label:'来件',automatic:true,condition:'文件夹内的项目名称有变动',state:'active',created:1,lastChecked:Date.now(),every:3600};
  const priorWindow={id:'prior-window',type:'window',label:'已完成窗口',state:'triggered',triggeredAt:1};
  seed.setSetting('watchRules',[
    legacyDirectory, priorWindow,
    ...Array.from({length:20},(_,i)=>({id:'removed-'+i,type:'quote',state:'active'})),
    {id:'prior-single',type:'file',target:{kind:'file',path:source},state:'active'},
    {id:'completed-unknown-file',type:'file',state:'triggered'}
  ]);
  seed.setSetting('watchFinnhubKey','opaque-old-value');
  seed.addMessage('assistant','已送达的旧盯梢提醒');
  seed.setSetting('visionKey',Buffer.from('synthetic-key').toString('base64'));
  const morning=new Date();morning.setHours(8,0,0,0);
  seed.db.prepare('INSERT INTO activity(started,ended,app,title,category,summary,activity_code) VALUES(?,?,?,?,?,?,?)')
    .run(+morning,+morning+60000,'fixture','example','unplanned','合成一分钟','work_code');
  seed.close();
  const app=new EventEmitter(),powerMonitor=new EventEmitter(),handlers=new Map(),windows={};
  let startupError;
  Object.assign(app,{commandLine:{hasSwitch:name=>name==='user-data-dir'},setName(){},setAppUserModelId(){},getVersion:()=>require('../package.json').version,requestSingleInstanceLock:()=>true,whenReady:async()=>{},
    getPath:()=>dir,getAppPath:()=>dir,exit:code=>{startupError=code;},getLoginItemSettings:()=>({})});
  powerMonitor.getSystemIdleState=()=>'active';
  class Window extends EventEmitter {
    setAppDetails(details){this.appDetails=details;}
    setContentProtection(value){this.contentProtected=Boolean(value);}
    constructor() {super();this.routes=[];this.webContents=Object.assign(new EventEmitter(),{isDestroyed:()=>false,mainFrame:{},
      send:(name,data,rowId)=>{
        if(name==='kanshan:state')this.state=data;
        if(name==='kanshan:route')this.routes.push({page:data,rowId});
      },setWindowOpenHandler(){},session:{setPermissionRequestHandler(){}}});}
    loadFile(file){windows[path.basename(file)]=this;return Promise.resolve();}
    isDestroyed(){return false;} isVisible(){return true;} isMinimized(){return false;}
    show(){this.hidden=false;} hide(){this.hidden=true;} focus(){} destroy(){this.emit('closed');}
    static getFocusedWindow(){return windows['index.html'];}
  }
  class Tray extends EventEmitter {setToolTip(){}}
  const img={crop(){return this;},resize(){return this;}};
  const electron={app,BrowserWindow:Window,Tray,Menu:{},powerMonitor,
    safeStorage:{isEncryptionAvailable:()=>true,encryptString:v=>Buffer.from(v),decryptString:b=>b.toString()},
    screen:{getPrimaryDisplay:()=>({workArea:{x:0,y:0,width:1200,height:800}})},
    ipcMain:{handle:(name,fn)=>handlers.set(name,fn),removeHandler:name=>handlers.delete(name)},
    globalShortcut:{register(){}},nativeImage:{createFromPath:()=>img},Notification:{isSupported:()=>false},
    dialog:{showMessageBox:async(_owner,opts)=>{consentDialogs.push(opts);return {response:consentChoice};},
      showOpenDialog:async(_owner,opts)=>opts.title==='选择截图保存文件夹'
        ? {canceled:!pickedVisualDirectory,filePaths:pickedVisualDirectory?[pickedVisualDirectory]:[]}
        : {filePaths:[opts.title==='选择要观察的文件夹'?pickedFolder:dir]},
      showSaveDialog:async()=>({canceled:true})},
  };
  const replies=[];
  const nativeFetch=global.fetch, actualLoad=Module._load;
  global.fetch=async (url,init)=>{
    assert.equal(String(url),'https://model.invalid/v1/chat/completions');
    const payload=JSON.parse(init.body); assert.ok(payload.messages.length);
    const answer=replies.shift(); assert.ok(answer,'unexpected model request');
    if(answer.action==='goal_confirm') assert.ok(JSON.stringify(payload.messages).includes(answer.token),'confirmation needs the actual proposed revision');
    return Response.json({choices:[{message:{content:JSON.stringify(answer)}}]});
  };
  Module._load=function(name,...rest){
    if (name==='electron') return electron;
    if (name==='node:child_process' && rest[0]?.filename===path.join(__dirname,'../src/main.cjs')) {
      // Keep a real Recorder enabled without ever starting the Windows foreground watcher.
      return {spawn(exe,args){
        assert.match(exe,/powershell\.exe$/iu);assert.ok(args.includes('-EncodedCommand'));
        const child=new EventEmitter();child.stdout=new (require('node:stream').PassThrough)();
        child.kill=()=>{child.stdout.end();child.emit('exit',0);};
        return child;
      }};
    }
    return actualLoad.call(this,name,...rest);
  };
  t.after(()=>{
    app.emit('before-quit'); Module._load=actualLoad; global.fetch=nativeFetch;
    const actual=fs.realpathSync(dir);
    assert.equal(path.relative(fs.realpathSync(os.tmpdir()),path.dirname(actual)),'');
    assert.match(path.basename(actual),/^kanshan-ipc-[a-z\d]+$/i);
    fs.rmSync(actual,{recursive:true,force:true});
  });
  require('../src/main.cjs'); await tick();
  assert.equal(startupError,undefined); assert.ok(handlers.has('kanshan:action'));
  const sender=file=>({sender:windows[file].webContents,senderFrame:windows[file].webContents.mainFrame});
  const invoke=(file,op,data={})=>handlers.get('kanshan:action')(sender(file),op,data);
  const main=(op,data)=>invoke('index.html',op,data), quick=(op,data)=>invoke('quick.html',op,data);
  await t.test('知乎社区交互经过真实聊天入口',()=>require('./zhihu-community-ipc.cjs')({main,quick,dir,windows}));
  await t.test('offline archive identity survives reconnect, moving and resetting through the dashboard',async()=>{
    const defaultFile=path.join(dir,'visual-memory.sqlite');
    const externalFile=path.join(externalDirectory,'visual-memory.sqlite');
    assert.equal(fs.existsSync(defaultFile),false);
    await assert.rejects(main('visual-frame',{id:archivedId}),/无法访问/);
    await assert.rejects(main('visual-directory',{reset:true}),/原存储设备/);
    assert.equal(windows['index.html'].state.visualMemory.unavailable,true);
    assert.equal(windows['index.html'].state.visualMemory.directory,externalDirectory);
    fs.mkdirSync(externalDirectory);
    const unrelated=new VisualMemory(externalFile);
    assert.equal(unrelated.add(Date.now(),Buffer.from('unrelated frame'),'wrong caption'),archivedId);
    unrelated.close();
    await assert.rejects(main('visual-directory',{reset:true}),/无法访问/);
    assert.equal(fs.existsSync(defaultFile),false);
    fs.renameSync(externalFile,path.join(dir,'unrelated.sqlite'));
    fs.renameSync(detachedFile,externalFile);
    assert.equal(await main('visual-directory'),null);
    assert.equal(windows['index.html'].state.visualMemory.unavailable,false);
    assert.equal(windows['index.html'].state.visualMemory.count,1);
    const uri='data:image/jpeg;base64,'+Buffer.from('fixture picture').toString('base64');
    assert.equal((await main('visual-frame',{id:archivedId})).url,uri);
    await assert.rejects(quick('visual-directory',{reset:true}),/手帐设置/);
    assert.equal((await main('visual-directory',{reset:true})).customDirectory,false);
    assert.equal(fs.existsSync(defaultFile),true);
    pickedVisualDirectory=externalDirectory;
    assert.equal((await main('visual-directory')).moved,true);
    assert.equal((await main('visual-directory')).moved,false);
    assert.equal((await main('visual-frame',{id:archivedId})).url,uri);
    const settings=new Timeline(path.join(dir,'timebook.sqlite'));
    try { assert.equal(settings.setting('visualDirectory'),fs.realpathSync(externalDirectory)); }
    finally { settings.close(); }
  });
  const forged={...sender('index.html'),senderFrame:{}};
  await assert.rejects(handlers.get('kanshan:action')(forged,'codex-list',{}),/未知/);
  await assert.rejects(invoke('pet.html','codex-list'),/未知/);
  assert.deepEqual(await main('codex-list'),[]); assert.deepEqual(await quick('codex-list'),[]);
  await assert.rejects(main('codex-start',{mode:'write',cwd:dir,prompt:'synthetic'}),/选择/);
  const ticket=await quick('codex-folder');assert.equal(ticket.path,fs.realpathSync(dir));assert.ok(ticket.token);
  await quick('watch-open');
  const watch=(op,data)=>handlers.get('ks-watch')(sender('watch.html'),op,data);
  await assert.rejects(handlers.get('ks-watch')(sender('quick.html'),'view'),/未知/);
  const upgrade=await watch('view');
  assert.deepEqual(upgrade.rows.map(r=>[r.id,r.type]),[['prior-window','window'],['prior-folder','folder']]);
  assert.equal(upgrade.selectedFolder,'');
  assert.ok(!Object.hasOwn(upgrade,'hasQuoteKey'));
  const persisted=new Timeline(path.join(dir,'timebook.sqlite'));
  try{
    assert.equal(persisted.setting('watchFinnhubKey'),null);
    assert.deepEqual(persisted.setting('watchRules'),[{...legacyDirectory,type:'folder'},priorWindow]);
    assert.ok(persisted.db.prepare('SELECT id FROM chat WHERE content=?').get('已送达的旧盯梢提醒'));
  }finally{persisted.close();}
  for(const type of ['file','quote'])await assert.rejects(watch('create',{type,every:5}),/窗口或文件夹/);
  for(const op of ['choose-file','quote-help','save-quote-key'])await assert.rejects(watch(op),/未知/);
  pickedFolder=source;
  await assert.rejects(watch('choose-folder'),/本机文件夹/);
  await assert.rejects(watch('create',{type:'folder',every:5}),/先选择/);
  pickedFolder=watched;
  assert.equal(await watch('choose-folder'),'incoming');
  const id=await watch('create',{type:'folder',every:3600,condition:''});
  assert.ok(id);
  assert.equal((await watch('view')).rows.find(r=>r.id===id).type,'folder');
  assert.equal(await watch('cancel',{id}),true);

  const tomorrow=new Date();tomorrow.setDate(tomorrow.getDate()+1);
  const next=dateKey(tomorrow);
  replies.push({action:'goal_start',title:'合成复习',deadline:next,minutes:30,availability:'每天 09:00–12:00'},
    {steps:[{title:'阅读第二页',due:next+'T10:00',minutes:15}]});
  await quick('chat',{text:'给我的合成复习建个目标，明天截止，每天上午留半小时。'});
  let [goal]=await main('goals-list');
  assert.ok(goal?.draft?.token,windows['quick.html'].state?.chat.at(-1)?.content);
  assert.equal(goal.total,0);
  replies.push({action:'desk_context',area:'goals'},{action:'goal_confirm',id:goal.id,token:goal.draft.token});
  await quick('chat',{text:'确认刚才的目标草案。'});
  [goal]=await main('goals-list');assert.equal(goal.total,1);assert.equal(goal.draft,null);
  assert.equal(windows['index.html'].state.tasks.filter(r=>r.title==='阅读第二页').length,1);
  const today=dateKey(morning),poster=await main('goals-day',{day:today});
  assert.equal(poster.kind,'day');assert.equal(poster.focusMs,60000);assert.equal(poster.recordedMs,60000);
  assert.equal(poster.workMs+poster.studyMs,poster.focusMs);assert.deepEqual(poster.details,[]);
  assert.equal((await main('goals-day',{day:today,showDetails:true})).details.length,1);
  assert.equal(await quick('goals-day',{day:next}),undefined);
  const card={kind:'day',day:today,title:'合成时间手记',showSteps:false};
  assert.deepEqual(await main('goals-poster',card),{saved:false});
  assert.equal(await quick('goals-poster',card),undefined);
  assert.equal(replies.length,0);
  await quick('chat',{text:'为什么没有提醒我喝水？'});
  assert.match(windows['quick.html'].state.chat.at(-1).content,/没有找到.*喝水/);

  // An independent notification can be persisted while the OS is acquiring the requested image.
  await t.test('selected screen preview stays local and exact frame requires consent', async () => {
    const {DeskWorkflow} = require('../src/desk-workflow.cjs');
    const original = DeskWorkflow.prototype.image;
    const transport = global.fetch;
    const frame = 'data:image/png;base64,c3ludGhldGlj';
    const expires = Date.now()+60000;
    const id = 'fixture-single-frame';
    const win = windows['index.html'];
    let sends = 0;
    DeskWorkflow.prototype.image = function(key) {
      return key === id ? {frame,expires,label:'合成选区'} : original.call(this,key);
    };
    try {
      global.fetch = async (_,opts) => {
        sends++;
        const messages = JSON.parse(opts.body).messages;
        const content = messages.at(-1).content;
        assert.deepEqual(content.filter(c => c.type==='image_url').map(c => c.image_url.url),[frame]);
        assert.ok(content.some(c => c.text?.includes('合成图里有什么')));
        return Response.json({choices:[{message:{content:'画面里有一个测试色块。'}}]});
      };
      assert.deepEqual(await main('region-preview',{id,purpose:'screen-preview'}),{url:frame,expiresAt:expires});
      assert.equal(win.contentProtected,true);
      await assert.rejects(main('explain',{regionId:'gone'}),/已过期/);
      await assert.rejects(main('explain',{regionId:id,question:'合成图里有什么'}),/未授权/);
      assert.equal(sends,0);
      consentChoice=0;
      assert.equal(await main('explain',{regionId:id,question:'合成图里有什么'}),'画面里有一个测试色块。');
      assert.equal(sends,1);
      assert.equal(win.state.chat.at(-1).content,'画面里有一个测试色块。');
      await main('region-preview-closed',{id});
      assert.equal(win.contentProtected,false);
      await main('image-permission',{use:'manual',endpoint:win.state.imageUploads.endpoint,allowed:false});
    } finally {
      consentChoice=1;
      DeskWorkflow.prototype.image=original;
      global.fetch=transport;
    }
  });
  const screen=require('../src/manual-screen.cjs'),originalCapture=screen.capture;
  t.after(()=>{screen.capture=originalCapture;});
  const image='data:image/jpeg;base64,ZmFrZQ==';
  screen.capture=async()=>{
    await tick();
    const concurrent=new Timeline(path.join(dir,'timebook.sqlite'));
    try {concurrent.addMessage('assistant','到提醒时间了：测试喝水');} finally {concurrent.close();}
    return image;
  };
  let attached=false;
  global.fetch=async(_,opts)=>{
    const body=JSON.parse(opts.body), last=body.messages.at(-1);
    attached=last.role==='user' && Array.isArray(last.content) && last.content.some(part=>part.text==='看看附图') &&
      last.content.some(part=>part.image_url?.url===image);
    return Response.json({choices:[{message:{content:'{"action":"chat","reply":"测试完成"}'}}]});
  };
  await quick('chat',{text:'看看附图',frame:true});
  assert.equal(attached,false);
  assert.match(windows['quick.html'].state.chat.at(-1).content,/按文字/);
  assert.match(consentDialogs.at(-1).detail,/https:\/\/model\.invalid\/v1\/chat\/completions/);
  assert.equal(consentDialogs.at(-1).cancelId,1);
  consentChoice=0;
  await quick('chat',{text:'看看附图',frame:true});
  assert.equal(attached,true,'the picture must be attached to the original question even after a scheduled note');
  assert.ok(windows['quick.html'].state.chat.some(m=>m.content==='到提醒时间了：测试喝水'));

  // Testing a draft endpoint must use that endpoint's own key, without
  // replacing the settings currently used for chat and background work.
  const newEndpoint='https://replacement.invalid/v1/chat/completions';
  let testsSent=0;
  global.fetch=async(url,opts)=>{
    assert.equal(String(url),newEndpoint);
    assert.equal(JSON.parse(opts.body).model,'replacement-model');
    assert.equal(new Headers(opts.headers).get('Authorization'),'Bearer test-only-key');
    testsSent++;
    return Response.json({model:'reported-model',choices:[{message:{content:'{"action":"chat","reply":"你好"}'}}]});
  };
  const draft={endpoint:newEndpoint,model:'replacement-model'};
  await assert.rejects(main('test-model',draft),/接口对应/);
  await assert.rejects(main('test-images',draft),/接口对应/);
  assert.equal(testsSent,0);
  const tested=await main('test-model',{...draft,key:'test-only-key'});
  assert.equal(tested.requested,'replacement-model');
  assert.equal(tested.reported,'reported-model');
  assert.equal(testsSent,1);
  assert.equal(windows['index.html'].state.settings.vision.model,'fixture');
  await t.test('chat reads goals and schedules and offers one manual confirmation before changing a task',()=>
    require('./chat-task-targeting.cjs')({file:path.join(dir,'timebook.sqlite'),main,quick}));
  await t.test('chat with the journal unchecked follows the current task from reminder through manual check-in',()=>
    require('./chat-task-targeting.cjs').verifyTaskContinuity({file:path.join(dir,'timebook.sqlite'),main,quick}));
  await t.test('a goal lookup without sharing the full journal cannot return other goals',()=>
    require('./chat-task-targeting.cjs').verifyScopedGoals({file:path.join(dir,'timebook.sqlite'),quick}));
  await t.test('ordinary chat can retrieve authorized older companion history without full journal or images',()=>
    require('./shared-companion-history.cjs')({file:path.join(dir,'timebook.sqlite'),main,quick}));
  await t.test('the quick chat and journal can complete the same local to-do draft in natural Chinese',()=>
    require('./appointment-natural-ipc.cjs')({file:path.join(dir,'timebook.sqlite'),main,quick}));
  assert.deepEqual(windows['index.html'].state.imageUploads.allowed,['manual']);
  await main('settings',{mode:'time',endpoint:newEndpoint});
  assert.deepEqual(windows['index.html'].state.imageUploads.allowed,[]);
  await main('settings',{mode:'time',endpoint:'https://model.invalid/v1/chat/completions'});
  assert.deepEqual(windows['index.html'].state.imageUploads.allowed,[]);
});
