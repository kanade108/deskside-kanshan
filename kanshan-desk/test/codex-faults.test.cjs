const {test} = require('node:test');
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {setTimeout:delay} = require('node:timers/promises');
const {CodexClient} = require('../src/codex-client.cjs');
const {createCodexDesk} = require('../src/codex-jobs.cjs');

// Child fixture speaks the native stdio contract. Its only network request
// goes to the loopback port owned by this test; it never starts a real model.
const protocolFixture = `
const http = require('node:http');
const reader = require('node:readline').createInterface({input:process.stdin});
const write = data => process.stdout.write(JSON.stringify(data)+'\\n');
let thread;
reader.on('line',line=>{
  const {id,method,params} = JSON.parse(line);
  const result = value => write({id,result:value});
  if (method==='initialize') return result({});
  if (method==='account/read') return result({account:null,requiresOpenaiAuth:false});
  if (method==='thread/start' || method==='thread/resume') {
    thread = params.threadId || 'fixture-thread';
    return result({thread:{id:thread},cwd:params.cwd,sandbox:{type:'readOnly'},approvalPolicy:'on-request',approvalsReviewer:'user'});
  }
  if (method!=='turn/start') return;
  result({turn:{id:'fixture-turn'}});
  if (!process.argv[1]) return;
  const req = http.get({host:'127.0.0.1',port:Number(process.argv[1]),path:'/synthetic'},r=>r.resume());
  req.on('error',err=>{
    const info={threadId:thread,turnId:'fixture-turn',error:{message:err.code+' synthetic connection',codexErrorInfo:{streamConnectionFailed:{}}}};
    write({method:'error',params:{...info,willRetry:true}});
    write({method:'error',params:{...info,willRetry:false}});
    write({method:'turn/completed',params:{threadId:thread,turn:{id:'fixture-turn',status:'failed',items:[],error:null}}});
  });
});
`;
function tempProject(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kanshan-codex-fault-'));
  t.after(()=>{
    const location=fs.realpathSync(dir);
    assert.equal(path.relative(fs.realpathSync(os.tmpdir()),path.dirname(location)),'');
    assert.match(path.basename(location),/^kanshan-codex-fault-[a-z\d]+$/i);
    fs.rmSync(location,{recursive:true,force:true,maxRetries:5,retryDelay:50});
  });
  return dir;
}
async function until(fn) {
  const deadline=Date.now()+5000;
  while (Date.now()<deadline) {const value=await fn();if(value) return value;await delay(10);}
  throw new Error('Timed out waiting for synthetic fixture');
}
function fixtureDesk(db,dir,port=0) {
  let child;
  const notices=[],receipts=[];
  const desk=createCodexDesk({db,chooseFolder:async()=>dir,onResult:r=>receipts.push(r),makeClient:cb=>new CodexClient({
    ...cb,onNotice:(method,params)=>{notices.push(method);cb.onNotice(method,params);},executable:()=>process.execPath,
    spawnProcess:(bin,_args,opts)=>(child=spawn(bin,['-e',protocolFixture,...(port?[String(port)]:[])],{...opts,cwd:dir})),
  })});
  return {desk,notices,receipts,child:()=>child};
}
async function start(desk) {
  const picked=await desk.action('codex-folder');
  return (await desk.action('codex-start',{folderToken:picked.token,mode:'read',prompt:'合成测试任务'})).id;
}
test('a reset loopback connection preserves its reason when native completion omits an error',async t=>{
  const dir=tempProject(t);
  const backend=http.createServer((request)=>request.socket.destroy());
  backend.listen(0,'127.0.0.1');await once(backend,'listening');
  const db=new DatabaseSync(':memory:');
  const a=fixtureDesk(db,dir,backend.address().port);
  try {
    const id=await start(a.desk);
    await until(()=>a.receipts.length);
    const row=await a.desk.action('codex-get',{id});
    assert.equal(row.state,'failed'); assert.match(row.detail,/模型服务的连接中断/);
    assert.equal(a.notices.filter(x=>x==='error').length,2);
    assert.equal(a.receipts.length,1); assert.equal(row.result,'');
  } finally {a.desk.close();db.close();backend.close();}
});
test('a killed stdio worker emits one interrupted receipt and preserves its thread across reopen',async t=>{
  const dir=tempProject(t),file=path.join(dir,'work.sqlite');
  let db=new DatabaseSync(file),a=fixtureDesk(db,dir);
  try {
    const id=await start(a.desk);
    await until(async()=> (await a.desk.action('codex-get',{id})).threadId);
    a.child().kill(); await until(()=>a.receipts.length);
    assert.equal(a.receipts.length,1);
    assert.equal(a.receipts[0].state,'interrupted'); assert.match(a.receipts[0].detail,/未收到完成回执/);
    a.desk.close();db.close();db=new DatabaseSync(file);a=fixtureDesk(db,dir);
    await delay(30);assert.equal(a.receipts.length,0);assert.equal(a.child(),undefined);
    assert.equal((await a.desk.action('codex-get',{id})).threadId,'fixture-thread');
  } finally {a.desk.close();db.close();}
});
test('closing the desk while a turn is running defers exactly one receipt to the next startup',async t=>{
  const dir=tempProject(t),file=path.join(dir,'jobs.sqlite');
  let db=new DatabaseSync(file),a=fixtureDesk(db,dir);
  try {
    const id=await start(a.desk);
    await until(async()=> (await a.desk.action('codex-get',{id})).threadId);
    const done=once(a.child(),'close');a.desk.close();await done;
    assert.equal(a.receipts.length,0);db.close();db=new DatabaseSync(file);a=fixtureDesk(db,dir);
    await until(()=>a.receipts.length===1);assert.equal(a.receipts[0].id,id);
    assert.equal(a.receipts[0].state,'interrupted');assert.equal(a.child(),undefined);
    a.desk.close();db.close();db=new DatabaseSync(file);a=fixtureDesk(db,dir);
    await delay(30);assert.equal(a.receipts.length,0);
  } finally {a.desk.close();db.close();}
});
test('bridge process crash recovers a single journal receipt transactionally without dispatching another prompt',async t=>{
  const dir=tempProject(t),file=path.join(dir,'work.sqlite');
  const script=`
    const {DatabaseSync}=require('node:sqlite');
    const {createCodexDesk}=require(process.argv[1]);
    const db=new DatabaseSync(process.argv[2]),cwd=process.cwd();
    const desk=createCodexDesk({db,chooseFolder:async()=>cwd,makeClient:()=>({initialize:async()=>{},close(){},
      async request(method){if(method==='thread/start')return {thread:{id:'saved'},cwd,sandbox:{type:'readOnly'},approvalPolicy:'on-request',approvalsReviewer:'user'};
      return {turn:{id:'prior'}};}})});
    (async()=>{const folder=await desk.action('codex-folder');
      await desk.action('codex-start',{folderToken:folder.token,mode:'read',prompt:'合成测试'});
      setImmediate(()=>process.stdout.write('ready\\n'));setInterval(()=>{},1000);})();
  `;
  const child=spawn(process.execPath,['-e',script,require.resolve('../src/codex-jobs.cjs'),file],{cwd:dir,windowsHide:true});
  const done=once(child,'close');
  let output='';child.stdout.on('data',bytes=>{output+=bytes;});
  try {await until(()=>output.includes('ready'));}
  finally {child.kill();await done;}
  const db=new DatabaseSync(file);
  db.exec('CREATE TABLE receipts(text TEXT)');
  let makeCount=0,writes=0;
  const create=()=>createCodexDesk({db,chooseFolder:async()=>dir,makeClient:()=>{makeCount++;throw Error('Unexpected automatic request');},
    onResult:job=>{assert.equal(job.threadId,'saved');assert.equal(job.state,'interrupted');
      db.prepare('INSERT INTO receipts VALUES (?)').run(job.detail);
      if(++writes===1)throw Error('Journal host not ready');
    }});
  let desk=create();
  try {
    assert.equal(writes,0); await until(()=>writes===1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM receipts').get().n,0);
    desk.close();desk=create();
    await until(()=>writes===2);
    desk.close();desk=create();await delay(25);
    assert.equal(makeCount,0);assert.equal(writes,2);
    assert.equal(db.prepare('SELECT count(*) AS n FROM receipts').get().n,1);
    const [stored]=await desk.action('codex-list');
    assert.equal(stored.state,'interrupted');assert.equal(stored.threadId,'saved');
  } finally {desk.close();db.close();}
});
