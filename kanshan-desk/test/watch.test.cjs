const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {WatchManager}=require('../src/watch-manager.cjs');
const {sampleFolder,folderDiff,decide}=require('../src/watch-sources.cjs');
const {ensureTarget,pixelRegion}=require('../src/selection.cjs');
const {folderSubscriptions}=require('../src/watch-files.cjs');

function fixture(extra={}) {
  let stored=[], clock=50000, locked=false;
  const messages=[],bubbles=[];
  function launch(){
    return new WatchManager({load:()=>structuredClone(stored),save:(rows,msg)=>{stored=structuredClone(rows);if(msg)messages.push(msg);},
      now:()=>clock,locked:()=>locked,notify:text=>bubbles.push(text),...extra});
  }
  return {launch,messages,bubbles,advance:(elapsed=60000)=>{clock+=elapsed;},lock:state=>{locked=state;}};
}

test('selection uses window-relative pixels at any scaling and validates original process, privacy and minimized state',()=>{
  assert.deepEqual(pixelRegion({x:.125,y:.25,w:.5,h:.5},800,600),{x:100,y:150,width:400,height:300});
  assert.throws(()=>pixelRegion({x:.9,y:0,w:.2,h:.2},100,100),/超出/);
  const window={handle:'12',pid:1,born:'001',title:'下载',app:'mock'};
  ensureTarget(window,window,new Set());
  assert.throws(()=>ensureTarget(window,{...window,born:'002'},new Set()),/重新选择/);
  assert.throws(()=>ensureTarget(window,{...window,minimized:true},new Set()),/最小化/);
  assert.throws(()=>ensureTarget(window,{...window,title:'密码'},new Set()),/忽略/);
  assert.throws(()=>ensureTarget(window,window,new Set(['mock'])),/忽略/);
});

test('a target behind another application needs a fresh frame, fires once and stays fired on restart',async()=>{
  let hash='first',calls=0;
  const f=fixture({capture:async()=>({hash,frame:'data:test',front:false,label:'进度'}),judge:async()=>{
    calls++;return {matched:true,detail:'窗口显示完成。'};
  }});
  const m=f.launch();
  m.add({type:'window',label:'任务窗口',condition:'进度完成',target:{},every:30});
  await m.tick();f.advance();await m.tick();
  assert.equal(calls,0);assert.match(m.describe()[0].status,/尚无新画面/);
  hash='new';f.advance();await m.tick();assert.equal(calls,1);
  assert.equal(m.describe()[0].state,'triggered');assert.equal(f.messages.length,1);assert.equal(f.bubbles.length,1);
  f.advance();await f.launch().tick();assert.equal(f.messages.length,1);assert.equal(calls,1);
});

test('lock and cancel invalidate an in-flight model completion before a one-shot notification',async()=>{
  let release,started;
  const start=new Promise(r=>{started=r;});
  const f=fixture({capture:async()=>({hash:'a',frame:'fixture',front:true}),judge:()=>{started();return new Promise(r=>{release=r;});}});
  const m=f.launch(), id=m.add({type:'window',target:{},label:'窗口',condition:'完成',every:5});
  const checking=m.tick();await start;
  f.lock(true);m.pause();release({matched:true,detail:'过时回答'});await checking;
  assert.equal(f.messages.length,0);assert.equal(m.describe()[0].state,'active');
  assert.equal(m.cancel(id),true);assert.equal(m.cancel(id),false);
  f.lock(false);f.advance();await f.launch().tick();assert.equal(f.messages.length,0);
});

test('a first background native redraw can prove a visible end-state, never a transition or stale thumbnail',async()=>{
  for(const [rendered,visible,calls,triggered] of [[true,true,1,1],[true,false,1,0],[false,true,0,0]]) {
    let judgments=0;
    const f=fixture({capture:async()=>({hash:'finished',frame:'fixture',front:false,rendered,label:'报告'}),
      judge:async(_,evidence)=>{
        assert.equal(evidence.backgroundFirstFrame,true);assert.equal(evidence.previous,undefined);
        judgments++;return {matched:true,visibleState:visible,detail:'显示导出完成',needsElapsedTime:false};
      }});
    const manager=f.launch();
    manager.add({type:'window',target:{},every:5,condition:visible?'显示导出完成时提醒我':'刚从 90% 跳到 100% 时提醒',label:'报告'});
    for(let i=0;i<13;i++){await manager.tick();f.advance(5000);}
    assert.equal(judgments,calls);assert.equal(f.messages.length,triggered);assert.equal(f.bubbles.length,triggered);
  }
});

test('stable pixels reuse a static judgement; an elapsed-time condition gets fresh clock evidence',async()=>{
  for(const timed of [false,true]){
    const observations=[];
    const f=fixture({capture:async()=>({hash:'fixed',front:true,frame:'fixture',label:'进度窗口'}),judge:async(c,e)=>{
      observations.push(e);return {matched:false,detail:'正在等待',needsElapsedTime:timed};
    }});
    const m=f.launch();m.add({type:'window',target:{},label:'目标',condition:'等待',every:30});
    await m.tick();f.advance();await m.tick();
    assert.equal(observations.length,timed?2:1);
    if(timed)assert.equal(observations[0].sameForegroundSamplesSince,observations[1].sameForegroundSamplesSince);
  }
});

test('new rules accept only window and folder targets',()=>{
  const manager=fixture().launch();
  for(const type of ['file','quote','random']){
    assert.throws(()=>manager.add({type,every:5,target:{kind:'file'}}),/窗口或文件夹/);
  }
  assert.throws(()=>manager.add({type:'folder',every:5,target:{kind:'file'}}),/窗口或文件夹/);
  assert.deepEqual(manager.describe(),[]);
});

test('provider failures back off across restarts and cannot trigger an alert',async()=>{
  let attempts=0;
  const f=fixture({capture:async()=>({hash:'1',front:true,frame:'fixture',label:'测试'}),judge:async()=>{
    attempts++;throw Object.assign(new Error('服务达到限额'),{watchProviderFailure:true});
  }});
  const m=f.launch();m.add({type:'window',target:{},label:'测试',condition:'完成',every:5});await m.tick();
  assert.equal(attempts,1);assert.match(m.describe()[0].status,/30 秒/);
  f.advance(10000);await f.launch().tick();assert.equal(attempts,1);
  f.advance(20000);await f.launch().tick();assert.equal(attempts,2);assert.equal(f.messages.length,0);
});

test('folder watches survive restarts and use only immediate names; new, renamed and removed entries appear in the diff',async(t)=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'kanshan-watch-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const target={path:dir,kind:'directory',realPath:await fs.realpath(dir)};
  const initial=await sampleFolder(target);
  const f=fixture({folder:sampleFolder,judge:()=>{throw Error('应在本机判断');}});
  const m=f.launch();m.add({type:'folder',target,label:'测试目录',condition:'目录变化',automatic:true,every:5,
    last:{signature:initial.signature,names:initial.names}});
  await m.tick();assert.equal(f.messages.length,0);
  const note=path.join(dir,'note.txt');await fs.writeFile(note,'合成资料');
  f.advance();await f.launch().tick();assert.equal(f.messages.length,1);
  assert.deepEqual(folderDiff(initial.names,(await sampleFolder(target)).names),{added:['note.txt'],removed:[]});
  const added=await sampleFolder(target);
  await fs.writeFile(note,'重写内容也不会算作项目名称变化');
  assert.equal((await sampleFolder(target)).signature,added.signature);
  assert.equal(added.facts.excerpt,undefined);
  await assert.rejects(sampleFolder({path:note,kind:'file'}),/文件夹/);
  await assert.rejects(sampleFolder({path:note,kind:'directory'}),/类型/);
  await fs.rename(note,path.join(dir,'done.txt'));
  const renamed=await sampleFolder(target);
  assert.deepEqual(folderDiff(added.names,renamed.names),{added:['done.txt'],removed:['note.txt']});
  await fs.unlink(path.join(dir,'done.txt'));
  assert.deepEqual(folderDiff(renamed.names,(await sampleFolder(target)).names),{added:[],removed:['done.txt']});
});

test('native filesystem event can wake a local watch between samples',async(t)=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'kanshan-watch-event-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const target={path:dir,kind:'directory',realPath:await fs.realpath(dir)}, initial=await sampleFolder(target);
  const f=fixture({folder:sampleFolder}),m=f.launch();
  const id=m.add({type:'folder',target,label:'tmp',automatic:true,condition:'目录变化',every:3600,last:initial});
  await m.tick();
  let eventReady;
  const arrived=new Promise(resolve=>{eventReady=resolve;});
  const handles=folderSubscriptions((ruleId,event)=>{m.folderChanged(ruleId,event);eventReady(ruleId);});
  try{
    handles.sync(m.rows);
    await fs.writeFile(path.join(dir,'fixture'),'synthetic');
    let timeout;
    try {assert.equal(await Promise.race([arrived,new Promise(resolve=>{timeout=setTimeout(resolve,4500);})]),id);}
    finally{clearTimeout(timeout);}
    await m.tick();assert.equal(f.messages.length,1);
  }finally{handles.close();}
});

test('a custom folder rule receives entry-name differences across restarts',async()=>{
  const target={kind:'directory',path:'fixture'};
  let names=['下载中.tmp'];
  const observations=[];
  const f=fixture({folder:async()=>({signature:names.join(','),names,facts:{exists:true,names,count:names.length},label:'一个项目'}),
    judge:async(_condition,evidence)=>{
      observations.push(evidence);
      return {matched:evidence.added?.includes('已完成.pdf')===true,detail:'看到了新增的 PDF',needsElapsedTime:false};
    }});
  const m=f.launch();
  m.add({type:'folder',target,label:'下载',condition:'PDF 下载完成',every:5,automatic:false,
    last:{signature:names.join(','),names,evaluated:false}});
  await m.tick();
  assert.deepEqual(observations[0].added,[]);
  names=['已完成.pdf'];f.advance();
  await f.launch().tick();
  assert.deepEqual(observations[1].added,['已完成.pdf']);
  assert.deepEqual(observations[1].removed,['下载中.tmp']);
  assert.equal(f.messages.length,1);
  await f.launch().tick();assert.equal(f.messages.length,1);
});

test('free conditions require a boolean decision and evidence; malformed output never fires',async()=>{
  const model=()=>({config:{endpoint:'https://example.invalid/v1/chat/completions',model:'fixture'},key:'fixture'});
  let response='{"matched":"true","evidence":"a"}';
  const request=async(url,opts)=>{
    assert.equal(new URL(url).hostname,'example.invalid');
    const messages=JSON.parse(opts.body).messages;
    assert.equal(messages[1].content[1].image_url.url,'data:test');
    return {ok:true,json:async()=>({choices:[{message:{content:response}}]})};
  };
  const run=()=>decide('完成了吗',{title:'任务'},'data:test',model,new AbortController().signal,request);
  await assert.rejects(run(),/可核实/);
  response='{"matched":true,"evidence":"显示完成"}';assert.deepEqual(await run(),{matched:true,detail:'显示完成'});
});

test('a visual watch also honours its model provider cooldown and rechecks the current frame on recovery',async()=>{
  let requests=0;
  const model=()=>({key:'fixture',config:{model:'fixture',endpoint:'https://example.invalid'}});
  const request=async()=>++requests===1 ? new Response('{}',{status:429,headers:{'Retry-After':'150'}}) :
    {ok:true,json:async()=>({choices:[{message:{content:'{"matched":true,"evidence":"已显示完成"}'}}]})};
  const f=fixture({capture:async()=>({front:true,label:'样本',hash:'hash',frame:'data:test'}),
    judge:(condition,evidence,frame,signal)=>decide(condition,evidence,frame,model,signal,request)});
  const m=f.launch();
  m.add({type:'window',target:{},condition:'完成后提醒',label:'样本',every:5});
  await m.tick();
  assert.equal(m.rows[0].retryAt,200000);assert.equal(f.messages.length,0);
  f.advance(149999);await f.launch().tick();assert.equal(requests,1);
  f.advance(1);await f.launch().tick();await f.launch().tick();
  assert.equal(requests,2);assert.equal(f.messages.length,1);
});
