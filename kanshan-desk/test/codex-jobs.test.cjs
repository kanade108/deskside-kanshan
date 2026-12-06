const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createCodexDesk } = require('../src/codex-jobs.cjs');
const { CodexClient } = require('../src/codex-client.cjs');
const tick = () => new Promise(resolve => setImmediate(resolve));
const cwd = process.cwd();

function setup(t, options = {}) {
  const db = new DatabaseSync(':memory:');
  const calls = [], clients = [], results = [];
  const makeClient = callbacks => {
    const client = {
      ...callbacks, initialize:options.initialize || (async () => {}), close() {},
      async request(method,params) {
        calls.push({method,params});
        if (method==='thread/read') return options.readHistory(params);
        if (method.startsWith('thread/')) {
          return {thread:{id:'thread-1'},cwd,sandbox:{type:params.sandbox === 'read-only' ? 'readOnly':'workspaceWrite'},
            approvalPolicy:'on-request',approvalsReviewer:'user',...options.override};
        }
        if(method==='turn/start' && options.beforeTurnStarted)await options.beforeTurnStarted(client);
        return {turn:{id:'turn-'+clients.length}};
      },
    };
    clients.push(client); return client;
  };
  const desk = createCodexDesk({db,chooseFolder:async () => cwd,makeClient,isLocked:options.isLocked,temporarySession:options.temporarySession,onReconciled:options.onReconciled,onResult:row => results.push(row)});
  t.after(() => { desk.close(); db.close(); });
  const start = async (extra = {}) => {
    const {token} = await desk.action('codex-folder');
    const row = await desk.action('codex-start',{folderToken:token,mode:'read',prompt:'核对示例',...extra});
    await tick(); return row.id;
  };
  const complete = (turn = 'turn-1',text = '合成结果') => clients.at(-1).onNotice('turn/completed',
    {threadId:'thread-1',turn:{id:turn,status:'completed',items:[{type:'agentMessage',phase:'final_answer',text}]}});
  return {db,calls,clients,results,desk,start,complete,get:id => desk.action('codex-get',{id})};
}
test('dispatches read-only by default UI choice, attributes replies to the exact turn and resumes the same thread',async t => {
  const a = setup(t); const id = await a.start({evidence:'合成课件的第二页'});
  assert.equal(a.calls[0].params.sandbox,'read-only');
  assert.deepEqual(a.calls[1].params.sandboxPolicy,{type:'readOnly',networkAccess:false});
  assert.equal(a.calls[1].params.approvalsReviewer,'user');
  assert.match(a.calls[1].params.input[1].text,/合成课件/);
  a.complete('other-turn'); assert.equal((await a.get(id)).state,'running');
  a.complete(); assert.equal((await a.get(id)).result,'合成结果');
  await a.desk.action('codex-follow',{id,prompt:'把第二步讲清楚',mode:'write'}); await tick();
  const names=a.calls.filter(c=>c.method==='thread/name/set');
  assert.deepEqual(names.map(c=>c.params),[{threadId:'thread-1',name:'看山 · 核对示例'}]);
  const resume=a.calls.find(c=>c.method==='thread/resume');
  assert.equal(resume.params.threadId,'thread-1');
  assert.equal(resume.params.sandbox,'read-only');
  a.complete('turn-2','后续结果');
  assert.equal((await a.get(id)).turns.length,2); assert.equal(a.results.length,2);
});
test('a live diagnostic requires native ephemeral history before sending any input',async t=>{
  const denied=setup(t,{temporarySession:true});
  const blocked=await denied.start();
  assert.equal(denied.calls[0].params.ephemeral,true);
  assert.equal(denied.calls.some(c=>c.method==='turn/start'),false);
  assert.match((await denied.get(blocked)).detail,/临时会话/);
  const ephemeral=setup(t,{temporarySession:true,override:{thread:{id:'thread-1',ephemeral:true}}});
  await ephemeral.start();
  assert.deepEqual(ephemeral.calls.map(c=>c.method),['thread/start','turn/start']);
});
test('workspace write requires a picked directory and refuses broader native policies',async t => {
  const a = setup(t,{override:{sandbox:{type:'dangerFullAccess'}}});
  await assert.rejects(a.desk.action('codex-start',{cwd,mode:'write',prompt:'合成任务'}),/选择/);
  const id = await a.start({mode:'write'}); assert.equal(a.calls[0].params.sandbox,'workspace-write');
  assert.equal((await a.get(id)).state,'failed'); assert.equal(a.calls.length,1);
});
test('native approvals never execute in the background; a closed client cannot overwrite terminal state',async t => {
  const a = setup(t); const id = await a.start({mode:'write'});
  assert.deepEqual(a.calls[1].params.sandboxPolicy,{type:'workspaceWrite',writableRoots:[],networkAccess:false,excludeTmpdirEnvVar:true,excludeSlashTmp:true});
  a.clients[0].onQuestion('item/commandExecution/requestApproval');
  assert.equal(a.calls.at(-1).method,'turn/interrupt');
  a.clients[0].onEnd(); a.complete();
  assert.equal((await a.get(id)).state,'needs-input'); assert.equal(a.results.length,1);
});

const questionParams = (itemId='ask') => ({threadId:'thread-1',turnId:'turn-1',itemId,
  questions:[{id:'subject',header:'章节',question:'选择哪章？',options:[{label:'第三章',description:'概率'}]}]});
test('ordered questions survive reopening the job view, only match their turn, and cannot be answered twice',async t=>{
  const replies=[];
  const a=setup(t,{beforeTurnStarted:client=>client.onQuestion('item/tool/requestUserInput',questionParams(),r=>replies.push(r),10)});
  const id=await a.start(), client=a.clients[0], first=(await a.get(id)).interaction;
  assert.equal((await a.get(id)).state,'awaiting-input');
  assert.equal((await a.get(id)).interaction.token,first.token);
  const other=questionParams('other');other.questions[0].isOther=true;
  client.onQuestion('item/tool/requestUserInput',other,r=>replies.push(r),11);
  await assert.rejects(a.desk.action('codex-respond',{id,token:first.token,answers:{subject:'第三项'}}),/选项/);
  assert.equal(replies.length,0);
  await a.desk.action('codex-respond',{id,token:first.token,answers:{subject:'第三章'}});
  assert.deepEqual(replies,[{answers:{subject:{answers:['第三章']}}}]);
  await assert.rejects(a.desk.action('codex-respond',{id,token:first.token,answers:{subject:'第三章'}}),/已经结束/);
  client.onNotice('serverRequest/resolved',{requestId:11,threadId:'not-ours'});
  const second=(await a.get(id)).interaction;assert.ok(second && second.token!==first.token);
  client.onNotice('serverRequest/resolved',{requestId:11,threadId:'thread-1'});
  assert.equal((await a.get(id)).state,'running');
  client.onQuestion('item/tool/requestUserInput',{...questionParams(),turnId:'stale'},()=>{},12);
  assert.equal((await a.get(id)).state,'running');
  client.onQuestion('item/tool/requestUserInput',other,r=>replies.push(r),13);
  const last=(await a.get(id)).interaction.token;
  await a.desk.action('codex-stop',{id});
  await assert.rejects(a.desk.action('codex-respond',{id,token:last,answers:{subject:'自由答案'}}),/已经结束/);
  client.onEnd();assert.equal((await a.get(id)).state,'interrupted');assert.equal(replies.length,1);
});
test('only a reviewed project file change in write mode can receive one approval; commands and added privileges never do',async t=>{
  const {join}=require('node:path'),p={threadId:'thread-1',turnId:'turn-1',itemId:'patch'};
  for(const mode of ['read','write']){
    const a=setup(t),id=await a.start({mode}),client=a.clients[0],replies=[];
    const ask=async(method,params=p)=>{
      client.onQuestion(method,params,r=>replies.push(r),10);
      return (await a.get(id)).interaction;
    };
    const changes=[{kind:{type:'update'},path:join(cwd,'README.md'),diff:'@@ -old +reviewed change'}];
    client.onNotice('item/started',{...p,item:{type:'fileChange',id:'patch',changes}});
    let v=await ask('item/fileChange/requestApproval');
    assert.equal(v.canApprove,mode==='write');assert.match(v.detail,/reviewed change/);
    if(mode==='write'){
      client.onNotice('item/fileChange/patchUpdated',{...p,changes:[{...changes[0],path:'../outside'}]});
      await assert.rejects(a.desk.action('codex-respond',{id,token:v.token,decision:'accept'}),/范围/);
    }
    await a.desk.action('codex-respond',{id,token:v.token,decision:'decline'});
    assert.deepEqual(replies.at(-1),{decision:'decline'});
    client.onNotice('item/fileChange/patchUpdated',{...p,changes});
    if(mode==='write'){
      v=await ask('item/fileChange/requestApproval');
      await a.desk.action('codex-respond',{id,token:v.token,decision:'accept'});assert.deepEqual(replies.at(-1),{decision:'accept'});
    }
    for(const [method,params] of [['item/fileChange/requestApproval',{...p,grantRoot:cwd}],
      ['item/commandExecution/requestApproval',{...p,command:'arbitrary command'}],['item/permissions/requestApproval',{...p,permissions:{network:{enabled:true}}}]]){
      v=await ask(method,params);assert.equal(v.canApprove,false);
      await assert.rejects(a.desk.action('codex-respond',{id,token:v.token,decision:'accept'}),/范围/);
      await a.desk.action('codex-respond',{id,token:v.token,decision:'decline'});
    }
    assert.deepEqual(replies.at(-1),{permissions:{},scope:'turn'});
  }
});
test('a broken command runtime yields an unverified result; successful recovery preserves a warning',async t=>{
  for(const recovered of [false,true]){
    const a=setup(t),id=await a.start(),client=a.clients[0];
    const command=(exitCode,aggregatedOutput)=>client.onNotice('item/completed',{threadId:'thread-1',turnId:'turn-1',
      item:{type:'commandExecution',exitCode,aggregatedOutput}});
    command(-1,'Failed to create unified exec process: app runtime provisioning service is unavailable; refusing helper fallback');
    if(recovered)command(0,'executed');
    a.complete('turn-1','最终答复');
    const row=await a.get(id);assert.equal(row.state,recovered?'completed-warning':'unverified');assert.equal(row.result,'最终答复');
    if(!recovered)assert.match(row.detail,/命令环境不可用/);
  }
});

const brokenCommand = {id:'cmd',type:'commandExecution',status:'failed',exitCode:-1,
  aggregatedOutput:'Failed to create unified exec process: app runtime provisioning service is unavailable; refusing helper fallback'};
const filePatch = {type:'fileChange',id:'patch',status:'completed',changes:[{kind:{type:'add'},path:'ocr.txt',diff:'+识别的文字'}]};
const nativeTurn = (prompt,id='native-turn',extra={}) => ({id,status:'completed',items:[
  {type:'userMessage',id:'user',content:[{type:'text',text:prompt}]},brokenCommand,filePatch,
  {type:'agentMessage',phase:'final_answer',text:'已生成结果。'}],...extra});
test('completed writes use actual native events across the entire turn, even when the final command failed',async t=>{
  const a=setup(t),id=await a.start({mode:'write'});
  a.clients[0].onNotice('item/completed',{threadId:'thread-1',turnId:'turn-1',item:filePatch});
  a.clients[0].onNotice('turn/completed',{threadId:'thread-1',turn:nativeTurn('核对示例','turn-1')});
  const row=await a.get(id);
  assert.equal(row.state,'completed-warning');assert.match(row.detail,/1 个文件补丁/);assert.match(row.detail,/命令环境不可用/);
  assert.equal(row.turns[0].native_turn_id,'turn-1');assert.equal(row.result,'已生成结果。');
  assert.equal(a.results.length,1);assert.equal(a.results[0].state,'completed-warning');
});
test('a model claim, a patch preview or a failed tool cannot establish that an output was saved',async t=>{
  const a=setup(t),id=await a.start({mode:'write'});
  a.clients[0].onNotice('item/started',{threadId:'thread-1',turnId:'turn-1',item:{...filePatch,status:'inProgress'}});
  a.complete('turn-1','已生成并保存 OCR 文件');
  const row=await a.get(id);assert.equal(row.state,'unverified');assert.equal(row.recheckable,true);
});
test('listing a directory then failing to write a file does not verify a write-mode delivery',async t=>{
  const a=setup(t),id=await a.start({mode:'write'});
  const items=[{id:'ls',type:'commandExecution',status:'completed',exitCode:0,command:'dir'},
    {...brokenCommand,command:'write file',exitCode:1,aggregatedOutput:'access denied'},
    {type:'agentMessage',phase:'final_answer',text:'文件已存在。'}];
  a.clients[0].onNotice('turn/completed',{threadId:'thread-1',turn:{id:'turn-1',status:'completed',items}});
  const row=await a.get(id);assert.equal(row.state,'unverified');assert.match(row.detail,/1 次工具执行成功/);
});
test('native failed or interrupted dominates actual file changes; MCP/dynamic tool success can corroborate recovery',async t=>{
  for(const status of ['failed','interrupted','completed']){
    const a=setup(t),id=await a.start();
    const completedTool={id:'mcp',type:'mcpToolCall',status:'completed',result:{content:[]}};
    const items=status==='completed'?[brokenCommand,completedTool,{id:'fn',type:'dynamicToolCall',status:'completed',success:true}]:[filePatch];
    a.clients[0].onNotice('turn/completed',{threadId:'thread-1',turn:{id:'turn-1',status,items}});
    const row=await a.get(id);
    assert.equal(row.state,status==='completed'?'completed-warning':status);
    assert.match(row.detail,status==='completed'?/2 次工具/:/1 个文件补丁/);
  }
});
function oldTurn(a,prompt='核对示例',append=false) {
  if(!append)a.db.prepare('INSERT INTO codex_job(id,cwd,mode,title,threadId,updated) VALUES (?,?,?,?,?,?)')
    .run('job-legacy',cwd,'write','合成任务','thread-1',Date.now());
  return Number(a.db.prepare('INSERT INTO codex_job_turn(jobId,prompt,evidence,created,state,detail,result) VALUES (?,?,?,?,?,?,?)')
    .run('job-legacy',prompt,'',Date.now(),'failed','Codex 命令环境不可用，未能执行项目命令。','已生成结果。').lastInsertRowid);
}
test('opening an old false failure reconciles exactly one round without new work or a second receipt',async t=>{
  const fixes=[],a=setup(t,{onReconciled:r=>fixes.push(r),readHistory:async()=>({thread:{id:'thread-1',cwd,turns:[nativeTurn('核对示例')]}})});
  const turnId=oldTurn(a),id='job-legacy',later=oldTurn(a,'另一个任务',true);
  assert.equal((await a.get(id)).turns[0].recheckable,true);
  const [r,s]=await Promise.all([a.desk.action('codex-reconcile',{id,turnId}),a.desk.action('codex-reconcile',{id,turnId})]);
  assert.equal(r.reconciledTurnId,turnId);assert.equal(s.reconciledTurnId,turnId);
  assert.equal(r.turns[0].state,'completed-warning');assert.equal(r.turns[0].recheckable,false);assert.equal(r.turns[0].native_turn_id,'native-turn');
  assert.equal(r.turns[1].id,later);assert.equal(r.state,'failed');assert.deepEqual(a.calls.map(c=>c.method),['thread/read']);
  assert.deepEqual(a.calls[0].params,{threadId:'thread-1',includeTurns:true});assert.equal(a.results.length,0);assert.equal(fixes.length,1);
});
test('legacy duplicate prompts, the wrong thread and unavailable history keep the original receipt',async t=>{
  for(const problem of ['remote-duplicate','local-duplicate','wrong-thread','time-mismatch','unavailable','receipt-failed']){
    const a=setup(t,{onReconciled:()=>{if(problem==='receipt-failed')throw new Error('回执写入暂不可用');},
      readHistory:async()=>{
        if(problem==='unavailable')throw new Error('历史已归档');
        const historyTurn=nativeTurn('核对示例');
        if(problem==='time-mismatch')historyTurn.startedAt=1;
        return {thread:{id:problem==='wrong-thread'?'another':'thread-1',turns:problem==='remote-duplicate'?[historyTurn,nativeTurn('核对示例','another')]:[historyTurn]}};
      }});
    const turnId=oldTurn(a);if(problem==='local-duplicate')oldTurn(a,'核对示例',true);
    const r=await a.desk.action('codex-reconcile',{id:'job-legacy',turnId});
    assert.equal(r.reconciledTurnId,null,problem);assert.equal(r.turns[0].state,'failed',problem);assert.equal(r.turns[0].native_turn_id,null,problem);
    assert.deepEqual(a.calls.map(c=>c.method),['thread/read']);
  }
});
test('stops active work through turn/interrupt; closing connections and auth failures never imply success',async t => {
  const a = setup(t), id = await a.start();
  await assert.rejects(a.desk.action('codex-follow',{id,prompt:'同时派发'}),/正在运行/);
  await a.desk.action('codex-stop',{id}); assert.equal(a.calls.at(-1).method,'turn/interrupt');
  a.clients[0].onNotice('turn/completed',{threadId:'thread-1',turn:{id:'turn-1',status:'interrupted'}});
  assert.equal((await a.get(id)).state,'interrupted');
  const b = setup(t,{initialize:async () => {throw new Error('请在原生 Codex 登录');}});
  const other = await b.start(); assert.equal(b.calls.length,0); assert.match((await b.get(other)).detail,/登录/);
});
test('stop during startup prevents subsequent model work, including when initialization settles later',async t => {
  let release; const a = setup(t,{initialize:()=>new Promise(resolve=>{release = resolve;})});
  const id = await a.start(); await a.desk.action('codex-stop',{id});
  release(); await tick(); assert.equal(a.calls.length,0); assert.equal((await a.get(id)).state,'interrupted');
});
test('selected JPEG is explicitly sent once; remote URLs, local paths, and mislabeled bytes are rejected',async t => {
  const a = setup(t);
  const valid = 'data:image/jpeg;base64,' + Buffer.from([0xff,0xd8,0xff,0xc0,0,11,8,0,1,0,1,1,1,0x11,0,0xff,0xda,0,8,1,1,0,0,63,0,0,0xff,0xd9]).toString('base64');
  for (const bad of ['file:///fake','https://example.invalid/a.jpg','data:image/jpeg;base64,YWJj',valid.slice(0,-6)])
    await assert.rejects(a.start({image:bad}),/JPEG/);
  await assert.rejects(a.start({image:valid}),/勾选/);
  await assert.rejects(a.start({image:valid,codexImageConsent:'true'}),/勾选/);
  assert.equal(a.calls.length,0);
  const id = await a.start({image:valid,codexImageConsent:true}); assert.deepEqual(a.calls[1].params.input[1],{type:'image',url:valid});
  assert.doesNotMatch(JSON.stringify(await a.get(id)),/base64/);
  a.complete();
  await assert.rejects(a.desk.action('codex-follow',{id,prompt:'继续',image:valid}),/勾选/);
  await a.desk.action('codex-follow',{id,prompt:'继续'}); await tick();
  assert.equal(a.calls.at(-1).params.input.length,1);
  let locked=true;
  const initializing=Promise.withResolvers();
  const b=setup(t,{isLocked:()=>locked,initialize:()=>initializing.promise});
  await assert.rejects(b.start({image:valid,codexImageConsent:true}),/锁定/);
  locked=false;
  const waiting=await b.start({image:valid,codexImageConsent:true});
  b.desk.suspendImages();
  initializing.resolve();
  await tick();
  assert.equal(b.calls.some(item=>item.method==='turn/start'),false);
  assert.match((await b.get(waiting)).detail,/图片未发送/);
});
test('stdio client handshakes over JSON lines and denies server approval without touching real credentials',async () => {
  const child = new EventEmitter(), sent = [], questions = [];
  Object.assign(child,{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill(){}});
  child.stdin.on('data',bytes => {
    const msg = JSON.parse(bytes); sent.push(msg);
    if (msg.method === 'initialize') child.stdout.write(JSON.stringify({id:msg.id,result:{}})+'\n');
    if (msg.method === 'account/read') child.stdout.write(JSON.stringify({id:msg.id,result:{account:null,requiresOpenaiAuth:true}})+'\n');
  });
  const client = new CodexClient({spawnProcess:() => child,executable:()=>'fake',onEnd(){},onNotice(){},onQuestion:q=>questions.push(q)});
  await assert.rejects(client.initialize(),/登录/);
  assert.deepEqual(sent.map(row => row.method),['initialize','initialized','account/read']);
  child.stdout.write(JSON.stringify({id:99,method:'item/commandExecution/requestApproval',params:{}})+'\n');
  assert.equal(sent.at(-1).result.decision,'cancel'); assert.equal(questions.length,1);
  client.close();
});
test('a retained stdio question emits exactly one JSON-RPC result after a user answers', () => {
  const child = new EventEmitter(), sent = [];
  Object.assign(child,{stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough(), kill(){}});
  child.stdin.on('data',bytes=>sent.push(JSON.parse(bytes)));
  let respond;
  const client = new CodexClient({spawnProcess:()=>child,executable:()=>'fake',onEnd(){},onNotice(){},
    onQuestion(method,params,reply,id){
      assert.equal(id,17);
      assert.equal(method,'item/tool/requestUserInput');
      assert.equal(params.itemId,'ask');
      respond=reply;
      return true;
    }});
  child.stdout.write(JSON.stringify({id:17,method:'item/tool/requestUserInput',params:questionParams()})+'\n');
  assert.deepEqual(sent,[]);
  const result={answers:{subject:{answers:['第三章']}}};
  respond(result);
  assert.deepEqual(sent,[{id:17,result}]);
  assert.throws(()=>respond(result),/请求已结束/);
  client.close();
});
