const {test}=require('node:test');
const {manualCheckinReply,isManualCheckinRequest}=require('../src/manual-checkin.cjs');
const assert=require('node:assert/strict');
const {Timeline}=require('../src/timeline.cjs');
const {Agenda}=require('../src/agenda.cjs');
const {Goals}=require('../src/goals.cjs');
const {TaskCommands,detectTaskOperation,readTaskCommand,explicitTaskMatches}=require('../src/task-command.cjs');

function setup(t) {
  const book=new Timeline(':memory:');
  t.after(()=>book.close());
  const goals=new Goals(book),agenda=new Agenda(book);
  const cmds=new TaskCommands(book),now=Date.now();
  const add=(title,due=now)=>book.addTask(title,due,now-60000);
  const state=id=>book.tasks().find(t=>t.id===id);
  return {book,goals,agenda,cmds,now,add,state};
}

test('explicit check-ins always give the manual entry point and never change an ordinary task or a goal step',t=>{
  const {book,cmds,goals,now,add,state}=setup(t);
  const exam=add('结业考试'), listening=add('做一套听辨练习并核对错题');
  const goal=book.db.prepare("INSERT INTO long_goal(title,brief,created) VALUES ('播音','{}',?)").run(now);
  book.db.prepare('INSERT INTO long_goal_step VALUES (?,?,?)').run(listening,goal.lastInsertRowid,60);
  for (const message of ['打卡','帮我给结业考试打卡','请把做一套听辨练习并核对错题标记为已完成',
    '可以帮我打卡吗？','听完了，帮我打卡','把结业考试勾掉','给这项打个勾','取消结业考试的完成状态','将结业考试改为未完成']){
    assert.deepEqual(cmds.execute(message,now),{reply:manualCheckinReply,updated:false},message);
    assert.equal(book.setting('pendingTaskCommand'),null);
  }
  for (const text of ['我已经做完了结业考试','听完了','结业考试','1','我已经自己打过卡了']) {
    assert.equal(cmds.execute(text,now),null,text);
  }
  assert.equal(state(exam).completed,null);assert.equal(goals.progressForStep(listening).done,0);
});

test('an outstanding check-in from an older version cannot execute or fall through to delete',t=>{
  const {book,cmds,now,add,state}=setup(t);
  const exam=add('结业考试');
  const row=cmds.rows()[0];
  for(const oldOperation of ['complete','unknown']){
    book.setSetting('pendingTaskCommand',{operation:oldOperation,choices:[row],at:now});
    assert.equal(new TaskCommands(book).execute('结业考试',now+1),null);
    assert.equal(book.setting('pendingTaskCommand'),null);
    assert.equal(state(exam).completed,null);
    assert.equal(state(exam).due,now);
  }
});

test('a report with an explicit cancellation only silences the actual reminder',t=>{
  const {book,agenda,cmds,add,state,now}=setup(t);
  const exam=add('结业考试'),other=add('整理资料',now+60000);
  const sent=agenda.reminder(now,0);
  book.addMessage('assistant',sent.text);
  book.addMessage('assistant','明天再整理资料吧。');
  book.setSetting('lastTask',other);
  assert.match(cmds.handle('已经考完了，删除提醒',now+25),/结业考试.*提醒已取消/);
  assert.equal(state(exam).completed,null);assert.equal(state(exam).due,now);assert.equal(state(exam).reminderEnabled,0);assert.equal(state(other).completed,null);
  const future=add('演讲排练',now+2*60000);
  book.addMessage('assistant','到提醒时间了：演讲排练');
  assert.match(cmds.handle('已经做完了，删除提醒',now+70),/哪一项/);
  assert.equal(state(future).completed,null);
});

test('canceling an alarm retains an open task, deleting the item removes it, and no due/advance alert survives',t=>{
  const {book,agenda,cmds,now,add,state}=setup(t);
  const task=add('提交周报',now+120000);
  assert.match(cmds.handle('请取消提交周报的提醒',now),/提交周报.*提醒已取消.*仍在待办/);
  assert.equal(state(task).completed,null);assert.equal(state(task).due,now+120000);assert.equal(state(task).reminderEnabled,0);
  assert.equal(agenda.reminder(now+120000,5),undefined);
  book.updateTask(task,'提交周报',now+150000,true);
  assert.match(cmds.handle('取消提交周报这个任务的提醒',now+1),/提醒已取消/);
  assert.equal(state(task).due,now+150000);assert.equal(state(task).reminderEnabled,0);
  assert.match(cmds.handle('删除提交周报这个事项',now+1),/已从待办删除/);
  assert.equal(book.tasks().length,0);
});

test('a delivery can anchor a matching generic verb across domains but never an unlisted named task',t=>{
  const {book,cmds,now,add,state}=setup(t);
  const id=add('校对设计图',now+60000);
  book.addMessage('assistant','提醒',{kind:'task-reminder',taskId:id,title:'校对设计图',due:now+60000});
  assert.match(cmds.handle('删除游泳提醒',now+100),/哪一项/);
  assert.equal(state(id).due,now+60000);
  cmds.handle('算了',now+101);
  assert.match(cmds.handle('已经写完了，删除提醒',now+102),/哪一项/);
  assert.equal(state(id).completed,null);
  cmds.handle('算了',now+103);
  assert.match(cmds.handle('已经校对完了，删除提醒',now+104),/校对设计图.*提醒已取消/);
  assert.equal(state(id).completed,null);assert.equal(state(id).due,now+60000);assert.equal(state(id).reminderEnabled,0);
});

test('reports, status questions, poster creation, reminder setup and ordinary conversation continue normally',t=>{
  const {book,cmds,now,add,state}=setup(t);
  const id=add('听辨');
  for (const text of ['听辨已经完成了','听完了','我自己打了卡','打卡了吗','听辨打卡了吗？','帮我查看哪些任务打卡了',
    '请告诉我听辨任务是否已勾选','该怎么生成打卡海报？','请添加一个待办每天打卡','明天提醒我打卡','我还没勾选听辨']){
    assert.equal(isManualCheckinRequest(text,book.tasks()),false,text);
    assert.equal(cmds.execute(text,now),null,text);
  }
  assert.equal(state(id).completed,null);
});

test('ambiguous cancellations require a live selection; manual edits invalidate old choices',t=>{
  const {book,cmds,now,add,state}=setup(t);
  const a=add('提交报告',now),b=add('提交报告',now+10000);
  assert.match(cmds.handle('取消提交报告的提醒',now),/多项相符/);
  assert.match(cmds.handle('提交报告',now+1),/同名/);
  assert.match(cmds.handle('第二项',now+2),/提交报告.*提醒已取消/);
  assert.equal(state(a).due,now);assert.equal(state(b).due,now+10000);
  assert.equal(state(a).reminderEnabled,1);assert.equal(state(b).reminderEnabled,0);
  book.updateTask(b,'提交报告',now+10000,true);
  cmds.handle('取消提交报告的提醒',now+3);
  book.completeTask(a,true,now+4);book.completeTask(a,false,now+4);
  assert.match(cmds.handle('第一项',now+5),/已变动/);assert.equal(state(a).due,now);
});

test('multiple named tasks, model guesses, quotations, third-party and negative statements never silently change a task',t=>{
  const {book,cmds,now,add,state}=setup(t);
  const a=add('提交周报'),b=add('播音听辨');
  for(const text of ['小王说他已经完成提交周报','同学完成了播音听辨','他说「播音听辨完成了」','李明完成了播音听辨',
    '我在试用“完成播音听辨”这个命令','你刚才说「提交周报」已打卡，但我还没做','如果我完成了提交周报怎么办？',
    '我没完成提交周报','别打这个卡','我不删提交周报','明天提醒我给播音听辨打卡','生成今天的打卡海报','查看播音听辨的打卡记录']){
    assert.equal(detectTaskOperation(text,book.tasks()),null,text);
    cmds.handle(text,now,{operation:'complete',title:'播音听辨'});
    assert.equal(state(a).completed,null,text);assert.equal(state(b).completed,null,text);
  }
  assert.match(cmds.handle('把提交周报删掉，播音听辨留着',now),/多项相符/);
  assert.equal(book.tasks().length,2);
  cmds.handle('算了',now+1);
  assert.match(cmds.handle('那个每周交的东西终于弄好了',now+2,{operation:'complete',title:'提交周报'}),/手动/);
  assert.equal(state(a).completed,null);
  cmds.handle('1',now+3);
  assert.equal(state(a).completed,null);assert.equal(state(b).completed,null);
});

test('reporting finished work cannot be interpreted as an order to delete a mentioned item',t=>{
  const {book,cmds,now,add,state}=setup(t);
  const task=add('旧文件');
  for(const report of ['我已经完成了删除旧文件的任务','刚才删除旧文件的任务做完了','今天终于完成了移除旧文件']){
    assert.equal(detectTaskOperation(report,book.tasks()),null,report);
    cmds.execute(report,now,{operation:'delete',title:'旧文件'});
    assert.equal(state(task).completed,null);assert.equal(state(task).due,now);
    assert.equal(book.setting('pendingTaskCommand'),null);
  }
});

test('title matching preserves separate mentions and filters only a contained shorter title',()=>{
  const items=[{id:1,title:'考试'},{id:2,title:'结业考试'},{id:3,title:'播音听辨'}];
  assert.deepEqual(explicitTaskMatches('给「结业考试」打卡',items).map(t=>t.id),[2]);
  assert.deepEqual(explicitTaskMatches('考试、结业考试都做完了',items).map(t=>t.id),[1,2]);
  assert.equal(readTaskCommand({action:'task_command',operation:'complete',title:'结业考试',id:999}),null);
  assert.equal(readTaskCommand({action:'other',operation:'complete'}),null);
});

test('execute distinguishes writes from choice prompts, cancellations of the conversation and already-applied operations',t=>{
  const {cmds,add,now}=setup(t);
  add('校对设计图');
  assert.equal(cmds.execute('闲聊',now),null);
  assert.equal(cmds.execute('打卡',now).updated,false);
  assert.equal(cmds.execute('算了',now+1),null);
  assert.equal(cmds.execute('取消校对设计图的提醒',now+2).updated,true);
  assert.equal(cmds.execute('取消校对设计图的提醒',now+3).updated,false);
  assert.equal(cmds.execute('给校对设计图打卡',now+4).updated,false);
  assert.equal(cmds.execute('给校对设计图打卡',now+5).updated,false);
  assert.equal(cmds.execute('删除校对设计图这个事项',now+6).updated,true);
});
