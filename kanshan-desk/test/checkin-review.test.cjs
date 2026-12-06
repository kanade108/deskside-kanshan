const test=require('node:test');
const assert=require('node:assert/strict');
const {Timeline}=require('../src/timeline.cjs');
const {Goals}=require('../src/goals.cjs');
const {TaskCommands}=require('../src/task-command.cjs');
const {createCheckinReview,answerCheckinReview}=require('../src/checkin-review.cjs');
const {DatabaseSync}=require('node:sqlite');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');

const now=+new Date(2026,11,6,18,0);
const tomorrow=+new Date(2026,11,7,0,0);
function fixture(t,due=now) {
  const book=new Timeline(':memory:');
  t.after(()=>book.close());
  new Goals(book);
  const id=book.addTask('整理会议反馈',due,now-3600000);
  const row=()=>new TaskCommands(book).rows().find(task=>task.id===id);
  const finish=(id,done,at)=>{book.completeTask(id,done,at);book.addMessage('assistant','手动确认完成',null,'receipt');return '确认完成';};
  const offer=evidence=>createCheckinReview(book,row(),now,evidence);
  const answer=(messageId,decision='confirm',early=false,at=now)=>answerCheckinReview(book,messageId,decision,early,at,finish);
  return {book,id,row,finish,offer,answer};
}

test('old journals remember a spoken completion across restarts, separately from a manual check',t=>{
  const dir=mkdtempSync(join(tmpdir(),'kanshan-report-test-')),file=join(dir,'book.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const old=new DatabaseSync(file);
  old.exec("CREATE TABLE todo (id INTEGER PRIMARY KEY,title TEXT NOT NULL,due INTEGER,completed INTEGER,reminded INTEGER,created INTEGER NOT NULL)");
  old.prepare('INSERT INTO todo(id,title,created) VALUES(1,?,?)').run('交实验报告',now-5000);
  old.close();
  let book=new Timeline(file);
  try {
    new Goals(book);
    const row=book.tasks()[0];
    assert.equal(row.reportedDoneAt,null);
    assert.equal(book.noteTaskReported(row,now),true);
    const card=createCheckinReview(book,row,now);
    assert.equal(book.letter(card.id).proposal.reportedDone,true);
    book.close();
    book=new Timeline(file);
    assert.equal(book.tasks()[0].reportedDoneAt,now);
    assert.equal(book.tasks()[0].completed,null);
    book.noteTaskReported(row,null);
    assert.equal(book.letter(card.id).action_taken,-2,'a corrected report dismisses its pending confirmation');
    book.noteTaskReported(row,now+1000);
    book.completeTask(row.id,true,now+2000);
    book.completeTask(row.id,false,now+3000);
    assert.equal(book.noteTaskReported(row,now+4000),false,'an old request cannot silently close a reopened task');
    assert.equal(book.tasks()[0].reportedDoneAt,null);
  } finally {book.close();}
});

test('sharing the journal honors the current observation grant and excluded applications',t=>{
  const {book}=fixture(t);
  const insert=book.db.prepare("INSERT INTO activity(started,ended,app,capture_app,title,category,source,summary) VALUES(?,?,'识别出来的活动',?,'窗口','学习','vision',?)");
  insert.run(now-9000,now-8000,'editor','上次授权才可见');
  insert.run(now-2000,now-1000,'editor','本次授权的观察');
  insert.run(now-2000,now-1000,'privateapp','已经排除的观察');
  const read=observationSince=>book.chatReport(now-10000,now,{observationSince,blockedApps:new Set(['privateapp'])}).rows;
  assert.deepEqual(read(now-5000).map(row=>row.summary),['本次授权的观察','']);
  assert.deepEqual(read(Number.MAX_SAFE_INTEGER).map(row=>[row.app,row.summary]),[['editor',''],['editor','']]);
});

test('a future visual suggestion never opens a card; an explicitly requested future card requires an early confirmation',t=>{
  const {book,row,offer,answer}=fixture(t,tomorrow);
  assert.equal(offer({text:'页面显示反馈已提交',observedAt:now-10000}),null);
  const {id}=offer();assert.equal(book.letter(id).proposal.due,tomorrow);
  assert.throws(()=>answer(id),/提前打卡/);
  assert.equal(book.letter(id).action_taken,0);
  assert.equal(row().completed,null);
  assert.equal(answer(id,'confirm',true).status,1);
  assert.equal(row().completed,now);
});

test('changes to a task invalidate old cards even after undoing that change',t=>{
  const {book,id,row,offer,answer}=fixture(t);
  const snapshot=row(), {id:card}=offer();
  book.updateTask(id,'暂时换名',now);
  book.updateTask(id,snapshot.title,now);
  assert.equal(createCheckinReview(book,snapshot,now),null);
  assert.equal(answer(card).status,-2);
  assert.equal(row().completed,null);
  const another=offer();
  book.removeTask(id);
  assert.equal(answer(another.id).status,-2);
  assert.equal(row(),undefined);
});

test('a visual card can be dismissed or expire without closing the task; each requires a fresh review',t=>{
  const {book,row,offer,answer}=fixture(t);
  const evidence={text:'任务反馈页面显示已提交',observedAt:now-2000};
  const dismissed=offer(evidence);
  assert.equal(book.letter(dismissed.id).proposal.evidence,evidence.text);
  assert.equal(answer(dismissed.id,'dismiss').status,-1);
  assert.equal(answer(dismissed.id).status,-1);
  const expired=offer(evidence);
  assert.equal(answer(expired.id,'confirm',false,book.letter(expired.id).proposal.expiresAt).status,-2);
  assert.equal(row().completed,null);
});

test('duplicate confirmations across two cards issue only one receipt and never re-check a reopened task',t=>{
  const {book,id,row,offer,answer}=fixture(t,null);
  const first=offer();
  assert.equal(offer().id,first.id);
  assert.equal(offer({text:'成功页',observedAt:now-100}),null);
  for (let i=0;i<4;i++) book.addMessage('user','另外一个话题');
  const second=offer();
  assert.notEqual(second.id,first.id);
  assert.equal(answer(first.id).status,-2);
  assert.deepEqual(answer(second.id),{status:1,receipt:'确认完成'});
  assert.equal(answer(second.id,'confirm',false,now+10).receipt,undefined);
  assert.equal(row().completed,now);
  book.completeTask(id,false,now+100);
  assert.equal(answer(second.id).status,1);
  assert.equal(row().completed,null);
  assert.equal(book.chat().filter(m=>m.origin==='receipt').length,1);
});

test('a failed confirmation transaction leaves both task and review retryable',t=>{
  const {book,row,offer,answer}=fixture(t);
  const {id}=offer();
  assert.throws(()=>answerCheckinReview(book,id,'confirm',false,now,(taskId,done,at)=>{
    book.completeTask(taskId,done,at);throw new Error('simulated failure');
  }),/simulated failure/);
  assert.equal(book.letter(id).action_taken,0);
  assert.equal(row().completed,null);
  assert.equal(answer(id).status,1);
});
