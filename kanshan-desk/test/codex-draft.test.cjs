const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Timeline}=require('../src/timeline.cjs');
const {createCodexDesk}=require('../src/codex-jobs.cjs');
const {codexReceipt}=require('../src/desk-workflow.cjs');

test('correcting a native result updates its journal receipt without changing a draft or another turn',t=>{
  const timeline=new Timeline(':memory:');
  t.after(()=>timeline.close());
  const job={id:'sample',title:'排版笔记',turnId:9,state:'completed-warning',detail:'有一项检查未通过。',result:'已生成笔记。'};
  const card={kind:'codex',jobId:job.id,turnId:job.turnId};
  const old='Codex · 排版笔记 · 执行失败';
  const draft=timeline.addMessage('assistant','已交给 Codex：排版笔记',card);
  const receipt=timeline.addMessage('assistant',old,card);
  const other=timeline.addMessage('assistant',old,{...card,turnId:8});
  const content=codexReceipt(job).content;
  assert.equal(timeline.reviseCodexReceipt(job,content),1);
  const item=id=>timeline.db.prepare('SELECT content,origin FROM chat WHERE id=?').get(id);
  assert.equal(item(draft).content,'已交给 Codex：排版笔记');
  assert.equal(item(other).content,old);
  assert.equal(item(receipt).origin,'receipt');
  assert.match(item(receipt).content,/已完成[\s\S]*检查未通过[\s\S]*已生成笔记/);
});

test('one chat card dispatches one Codex turn across duplicate clicks, continuations and restart',async t=>{
  const timeline=new Timeline(':memory:');
  const cwd=process.cwd();
  let starts=0,client;
  function makeDesk(chatDrafts=timeline) {
    return createCodexDesk({db:timeline.db,chooseFolder:async()=>cwd,chatDrafts,
      makeClient:async callbacks=>{
        client=callbacks;
        return {initialize:async()=>{},close(){},request:async(method,params)=>{
          if(method.startsWith('thread/'))return {thread:{id:'test-thread'},cwd,
            approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:{type:'readOnly'}};
          assert.equal(method,'turn/start');
          return {turn:{id:'turn-'+ ++starts}};
        }};
      }});
  }
  let desk=makeDesk();
  t.after(()=>{desk.close();timeline.close();});
  const firstDraft=timeline.addMessage('assistant','草案',{kind:'codex',prompt:'看说明'});
  const folder=await desk.action('codex-folder');
  const submit={draftId:firstDraft,folderToken:folder.token,mode:'read',prompt:'看修改后的说明'};
  const first=await desk.action('codex-start',submit);
  const repeated=await desk.action('codex-start',submit);
  assert.equal(repeated.id,first.id);
  assert.equal(repeated.selectedTurnId,first.selectedTurnId);
  assert.equal(timeline.codexDraft(firstDraft).turnId,first.selectedTurnId);
  assert.equal(timeline.codexDraft(firstDraft).prompt,'');
  assert.match(timeline.chat()[0].content,/看修改后的说明/);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(starts,1);
  client.onNotice('turn/completed',{threadId:'test-thread',turn:{id:'turn-1',status:'completed',items:[]}});
  const followDraft=timeline.addMessage('assistant','追问',{kind:'codex',jobId:first.id,prompt:'第二问'});
  await assert.rejects(desk.action('codex-start',{...submit,draftId:followDraft}),/不符/);
  const follow={draftId:followDraft,id:first.id,prompt:'第二问'};
  const second=await desk.action('codex-follow',follow);
  await desk.action('codex-follow',follow);
  assert.notEqual(second.selectedTurnId,first.selectedTurnId);
  assert.equal(timeline.codexDraft(followDraft).turnId,second.selectedTurnId);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(starts,2);
  client.onNotice('turn/completed',{threadId:'test-thread',turn:{id:'turn-2',status:'completed',items:[]}});
  desk.close();desk=makeDesk();
  assert.equal((await desk.action('codex-start',submit)).selectedTurnId,first.selectedTurnId);
  assert.equal((await desk.action('codex-follow',follow)).selectedTurnId,second.selectedTurnId);
  assert.equal((await desk.action('codex-get',{id:first.id})).turns.length,2);
  const receipt=timeline.addMessage('assistant','已完成',{kind:'codex',jobId:first.id});
  await assert.rejects(desk.action('codex-start',{...submit,draftId:receipt}),/没有可派发/);

  // A failure writing the chat card must also roll back the job and turn.
  desk.close();
  desk=makeDesk({codexDraft:id=>timeline.codexDraft(id),bindCodexDraft(){throw new Error('bind failed');}});
  const fresh=timeline.addMessage('assistant','草案',{kind:'codex',prompt:'另一项'});
  const newFolder=await desk.action('codex-folder');
  await assert.rejects(desk.action('codex-start',{...submit,draftId:fresh,folderToken:newFolder.token}),/bind failed/);
  assert.equal(timeline.codexDraft(fresh).prompt,'另一项');
  assert.equal((await desk.action('codex-list')).length,1);
});
