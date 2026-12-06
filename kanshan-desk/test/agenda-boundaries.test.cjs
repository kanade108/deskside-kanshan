const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Timeline}=require('../src/timeline.cjs');
const {Goals}=require('../src/goals.cjs');
const {Agenda}=require('../src/agenda.cjs');
const {appointment}=require('../src/intent.cjs');
const {queryDayAgenda}=require('../src/day-agenda.cjs');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');

const now=+new Date(2026,11,6,10);
const at=+new Date(2026,11,7,9);
const brief={deadline:'2026-12-09',minutes:60,availability:'上午'};
test('two independently previewed goals cannot reserve overlapping periods at confirmation',async t=>{
  const book=new Timeline(':memory:');t.after(()=>book.close());
  const goals=new Goals(book);
  async function draft(title,due) {
    await goals.chat({action:'goal_start',title,...brief,steps:[{title:title+'练习',due,minutes:40}]},{},now);
    return goals.list(now).find(g=>g.title===title);
  }
  const confirm=g=>goals.chat({action:'goal_confirm',id:g.id,token:g.draft.token},{},now);
  const first=await draft('演示',at),second=await draft('口语',at+600000);
  await confirm(first);
  await assert.rejects(confirm(second),/演示.*重叠.*草案已保留/);
  assert.equal(goals.goal(second.id).draft.token,second.draft.token);
  assert.equal(book.tasks().length,1);
  await goals.chat({action:'goal_plan',id:second.id,steps:[{title:'口语练习',due:at+40*60000,minutes:40}]},{},now);
  await confirm(goals.list(now).find(g=>g.id===second.id));
  assert.equal(book.tasks().length,2);
  assert.throws(()=>goals.removeEmpty(first.id,goals.goal(first.id).revision),/只有没有草案和步骤/);
});

test('discarded zero-step goals can be removed without reusing their IDs or deleting an active draft',async t=>{
  const book=new Timeline(':memory:');t.after(()=>book.close());
  const goals=new Goals(book), setup={action:'goal_start',title:'试用',...brief,steps:[{title:'阅读',due:at,minutes:20}]};
  await goals.chat(setup,{},now);
  const [g]=goals.list(now);
  assert.throws(()=>goals.removeEmpty(g.id,g.revision),/目标已有变化/);
  await goals.chat({action:'goal_discard',id:g.id,token:g.draft.token},{},now);
  assert.throws(()=>goals.removeEmpty(g.id,g.revision),/目标已有变化/);
  assert.match(goals.removeEmpty(g.id,goals.goal(g.id).revision),/已删除/);
  assert.deepEqual(goals.list(now),[]);
  await goals.chat(setup,{},now);
  assert.notEqual(goals.list(now)[0].id,g.id);
  assert.throws(()=>goals.goal(g.id),/找不到/);
});

test('questions about a particular reminder explain local state and keep entertainment diagnostics separate',t=>{
  const book=new Timeline(':memory:');t.after(()=>book.close());
  const agenda=new Agenda(book), ask=()=>agenda.reminderStatus('为什么没有提醒我喝水？',now);
  assert.match(ask(),/没有找到.*喝水/);
  const id=book.addTask('午后喝水',null,now);
  assert.match(ask(),/还没有设置提醒时间/);
  book.updateTask(id,'午后喝水',now+60000);
  assert.match(ask(),/还没到时间/);
  book.updateTask(id,'午后喝水',now-60000);
  assert.match(ask(),/还没有到点提醒记录/);
  agenda.reminder(now,0);
  assert.match(ask(),/看山来信/);
  book.completeTask(id,true,now);
  assert.match(ask(),/已勾选完成/);
  assert.equal(agenda.reminderStatus('我刷视频很久了，为什么不提醒？',now),null);
});

test('a dated silent task and its receipt survive a restart and remain on the calendar',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agenda-reminder-'));
  let after;
  t.after(()=>{after?.close();fs.rmSync(dir,{recursive:true,force:true});});
  const file=path.join(dir,'journal.sqlite');
  const old=new DatabaseSync(file);
  old.exec('CREATE TABLE todo(id INTEGER PRIMARY KEY,title TEXT NOT NULL,due INTEGER,completed INTEGER,reminded INTEGER,created INTEGER NOT NULL)');
  old.prepare('INSERT INTO todo(title,due,created) VALUES(?,?,?)').run('原有提醒',at,now);
  old.close();
  const before=new Timeline(file);
  try {
    const request='帮我记一下，12月7号9点有线下读书会，不用提醒我';
    const item=appointment(request,now);
    before.recordTask(item,now,request);
    before.recordTask(item,now+1,'记录');
    const repeat=before.chat().at(-1);
    assert.equal(repeat.proposal.existing,true);
    assert.throws(()=>before.undoReceipt(repeat.id),/没有可撤回/);
  } finally {before.close();}
  after=new Timeline(file);
  assert.deepEqual(after.tasks().map(({title,due,reminderEnabled})=>[title,due,reminderEnabled]).sort(),[
    ['原有提醒',at,1],['线下读书会',at,0]
  ].sort());
  assert.match(queryDayAgenda(after,'明天要干什么',now).reply,/线下读书会/);
  assert.match(new Agenda(after).reminderStatus('为什么没有提醒我线下读书会',now),/到点提醒已关闭/);
  assert.deepEqual(after.upcoming(at-240000,300000).map(t=>t.title),['原有提醒']);
  assert.deepEqual(after.dueTasks(at).map(t=>t.title),['原有提醒']);
  assert.deepEqual(after.dueTasks(at+1),[]);
});

test('a failed receipt rolls back the task and a stale receipt cannot undo a re-created item',t=>{
  const book=new Timeline(':memory:'); t.after(()=>book.close());
  const item={title:'提交书稿',due:at};
  book.db.exec("CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON chat WHEN NEW.origin='receipt' BEGIN SELECT RAISE(ABORT,'unavailable'); END");
  assert.throws(()=>book.recordTask(item,now,'记下这件事'),/unavailable/);
  assert.equal(book.tasks().length,0);
  assert.equal(book.chat().length,0);
  book.db.exec('DROP TRIGGER fail_receipt');
  book.recordTask(item,now);
  const first=book.chat().at(-1);
  book.removeTask(first.proposal.receipt);
  book.recordTask(item,now+500);
  assert.throws(()=>book.undoReceipt(first.id),/已.*变动/);
  assert.equal(book.tasks().length,1);
});
