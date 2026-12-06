const test = require('node:test');
const assert = require('node:assert/strict');
const {Timeline} = require('../src/timeline.cjs');
const {Goals, parseGoalAction} = require('../src/goals.cjs');
const {manualCheckinReply} = require('../src/manual-checkin.cjs');
const {converse} = require('../src/assistant.cjs');

const now = +new Date(2026,11,6,9);
function setup(t) {
  const timeline=new Timeline(':memory:');
  t.after(()=>timeline.close());
  const goals=new Goals(timeline);
  timeline.db.prepare('INSERT INTO long_goal(id,title,brief,created) VALUES(?,?,?,?)').run(1,'播音 85分','{}',now);
  const step=timeline.addTask('播音听辨',null,now);
  timeline.db.prepare('INSERT INTO long_goal_step VALUES (?,?,?)').run(step,1,30);
  const exam=timeline.addTask('结业考试',null,now);
  return {timeline,goals,step,exam};
}

test('retired goal check-in actions have no effect, even when an exact step and explicit consent are supplied',async t=>{
  const {timeline,goals,step}=setup(t);
  for(const action of ['goal_checkin','goal_done']){
    const data={action,id:1,taskId:step,confirmed:true};
    assert.equal(parseGoalAction(data),null);
    assert.equal(await goals.chatFromModel(data,'帮我把播音听辨打卡',{},now),manualCheckinReply);
    assert.equal(await goals.chat(data,{},now),manualCheckinReply);
    assert.equal(goals.list(now)[0].done,0);
    assert.ok(timeline.tasks().every(task=>task.completed==null));
  }
});

function ask(text,answer) {
  return converse({
    config:{endpoint:'https://fixture.invalid',model:'fixture'},key:'test',now,
    previous:[{role:'user',content:text}],deskContext:{},
    request:async()=>({ok:true,json:async()=>({choices:[{message:{content:typeof answer==='string'?answer:JSON.stringify(answer)}}]})}),
  });
}

test('only a directly requested real step and the exact requested delay can move a goal reminder',async t=>{
  const {timeline,goals,step}=setup(t);
  const due=now+3600000;
  timeline.updateTask(step,'核对附件',due);
  const op = {action:'goal_postpone',id:1,taskId:step,minutes:15};
  for (const [text,action] of [
    ['核对附件何时开始？',op],['请把结业考试推迟15分钟',op],['不要推迟核对附件15分钟',op],
    ['他说“请把核对附件往后推15分钟”',op],['把核对附件推迟2小时',op],['推迟15分钟',op],
    ['把核对附件推迟1.5小时',{...op,minutes:900}],
    ['“把核对附件推迟15分钟”',op],['把核对附件推迟15分钟',{...op,taskId:999}],
  ]) {
    await goals.chatFromModel(action,text,{},now);
    assert.equal(timeline.tasks().find(task=>task.id===step).due,due,text);
  }
  await goals.chatFromModel(op,'请把「核对附件」往后推十五分钟',{},now);
  assert.equal(timeline.tasks().find(task=>task.id===step).due,due+15*60000);
});

test('confirm and discard bind to the current actual preview and explicit user consent',async t=>{
  for (const kind of ['goal_confirm','goal_discard']) {
    const timeline=new Timeline(':memory:'); t.after(()=>timeline.close());
    const goals=new Goals(timeline);
    const preview=()=>goals.chat({action:'goal_start',title:'准备讲座',deadline:'2026-12-08',minutes:60,
      availability:'上午',steps:[{title:'写开场白',due:now+3600000,minutes:20}]},{},now);
    const text=await preview(), goal=goals.list(now)[0];
    const action={action:kind,id:goal.id,token:goal.draft.token};
    const consent=kind==='goal_confirm'?'确认刚才的目标草案。':'放弃这份草案。';
    const pairs=[[null,consent],['companion',consent],['chat',consent],['receipt','你觉得这个可行吗？'],
      ['receipt','如果我确认这份草案会怎样？'],['receipt','确认另外一个目标的草案'],['receipt','他同意了']];
    for(const [origin,request] of pairs){
      if(origin)timeline.addMessage('assistant',text,null,origin);
      timeline.addMessage('user',request);
      await goals.chatFromModel(action,request,{},now);
      assert.equal(goals.goal(goal.id).draft.token,action.token,request);
      assert.equal(timeline.tasks().length,0);
    }
    timeline.addMessage('assistant',text,null,'goal');
    timeline.addMessage('assistant','新的到点消息',null,'reminder');
    timeline.addMessage('user',consent);
    await goals.chatFromModel(action,consent,{},now);
    assert.equal(goals.goal(goal.id).draft,null);
    assert.equal(timeline.tasks().length,kind==='goal_confirm'?1:0);
  }
});

test('an identical-looking replacement preview cannot reuse the receipt for its older version',async t=>{
  const timeline=new Timeline(':memory:'); t.after(()=>timeline.close());
  const goals=new Goals(timeline);
  const steps=[{title:'寄出样品',due:now+3600000,minutes:15}];
  const first=await goals.chat({action:'goal_start',title:'准备展览',deadline:'2026-12-08',minutes:60,availability:'全天',steps},{},now);
  const old=goals.list(now)[0];
  timeline.addMessage('assistant',first,null,'goal');
  const second=await goals.chat({action:'goal_plan',id:old.id,instruction:'再生成一次',steps},{},now);
  const current=goals.goal(old.id);
  assert.equal(second,first);
  assert.notEqual(current.draft.token,old.draft.token);
  const confirmation='确认这份草案';
  timeline.addMessage('user',confirmation);
  await goals.chatFromModel({action:'goal_confirm',id:old.id,token:current.draft.token},confirmation,{},now);
  assert.equal(timeline.tasks().length,0);
});

test('unshared goal reads reveal only a named goal or its actual on-screen draft',async t=>{
  const timeline=new Timeline(':memory:');t.after(()=>timeline.close());
  const goals=new Goals(timeline);
  const create=async title=>goals.chat({action:'goal_start',title,deadline:'2026-12-08',minutes:60,availability:'全天',
    steps:[{title:title+'的第一步',due:now+3600000,minutes:15}]},{},now);
  const first=await create('备考播音85分');
  await create('准备个人财务复盘');
  const read=(text,history=[],share=false)=>goals.context(now,{share,text,history});
  assert.deepEqual(read('我的目标目前怎么样？'),[]);
  assert.deepEqual(read('聊聊播音发音'),[]);
  assert.deepEqual(read('不要查看个人财务复盘目标'),[]);
  assert.deepEqual(read('播音计划做到哪一步了？').map(g=>g.title),['备考播音85分']);
  assert.deepEqual(read('准备个人财务复盘的进度呢？').map(g=>g.title),['准备个人财务复盘']);
  assert.equal(read('我的目标目前怎么样？',[],true).length,2);
  timeline.addMessage('assistant',first,null,'goal');
  timeline.addMessage('assistant','一条没有关系的到点提醒',null,'reminder');
  const selection='确认刚才的目标草案。';
  timeline.addMessage('user',selection);
  const active=read(selection,timeline.chat());
  assert.equal(active.length,1);assert.equal(active[0].title,'备考播音85分');
  assert.equal(active[0].draft.token,goals.goal(active[0].id).draft.token);
  timeline.addMessage('assistant','我们在谈别的事情。',null,'chat');
  timeline.addMessage('user',selection);
  assert.deepEqual(read(selection,timeline.chat()),[]);
});

test('an unshared clarification keeps only the goal whose actual question was shown',async t=>{
  const timeline=new Timeline(':memory:');t.after(()=>timeline.close());
  const question='你希望把练习放在哪一天？';
  const goals=new Goals(timeline,async()=>({question}));
  const start=title=>goals.chat({action:'goal_start',title,deadline:'2026-12-08',minutes:60,availability:'全天'},{},now);
  const answer='我周一有空。';
  const reply=(text)=>goals.context(now,{share:false,text,history:timeline.chat()});
  assert.equal(await start('练习插画'),question);
  timeline.addMessage('assistant',question,null,'goal');
  assert.deepEqual(reply(answer).map(row=>row.title),['练习插画']);
  assert.deepEqual(reply('换个话题。'),[]);
  assert.equal(await start('练习单簧管'),question);
  timeline.addMessage('assistant',question,null,'goal');
  assert.deepEqual(reply(answer),[]);
});

test('a model guesses an appointment from small talk or quoted commands only as an editable proposal',async()=>{
  const task={title:'联系作者',due:'2026-12-07T12:00'};
  const action={action:'create_reminder',task};
  for(const text of ['你好','如果明天12点提醒我联系作者会怎样','小林说“明天12点提醒我联系作者”',
    '明天12点联系作者的电影挺有趣','不用提醒我联系作者','希望你读屏了解我在做什么','提醒我联系作者']){
    const result=await ask(text,action);
    assert.equal(result.create,undefined,text);
    assert.equal(result.proposal.items[0].title,task.title,text);
  }
  assert.equal((await ask('明天12点提醒我联系作者',action)).create.title,task.title);
  assert.equal((await ask('提醒我明天12:00联系作者',action)).create.title,task.title);
  const todo={action:'create_todo',task:{title:'更新摘要'}};
  assert.equal((await ask('请帮我添加一个待办：更新摘要',todo)).create.title,'更新摘要');
  assert.equal((await ask('帮我记个待办：提交海报',todo)).create,undefined);
});

test('a time-only answer can finish a real reminder clarification; unrelated or ungrounded answers cannot',async()=>{
  const item={title:'联系作者',due:'2026-12-07T12:00'};
  const run=(first,last)=>converse({config:{endpoint:'https://fixture.invalid',model:'fixture'},key:'test',now,
    pending:item.title,previous:[{role:'user',content:first},{role:'assistant',origin:'chat',content:'你希望几点提醒？'},
      {role:'assistant',origin:'plan',content:'现在适合检查进度。'},{role:'user',content:last}],deskContext:{},
    request:async()=>Response.json({choices:[{message:{content:JSON.stringify({action:'create_reminder',task:item})}}]})});
  assert.ok((await run('提醒我联系作者','明天中午12点')).create);
  assert.equal((await run('提醒我联系作者','中午12点这个说法怎么翻译？')).create,undefined);
  assert.equal((await run('有人问“提醒我联系作者”','明天中午12点')).create,undefined);
});
test('task command suggestions carry no execution authority; chat and prose cannot serve as write receipts',async()=>{
  const claimed='已经帮你把「播音听辨」标记为完成了。';
  for(const output of [{action:'chat',reply:claimed},{action:'chat',reply:claimed,tasks:[{}]},claimed,{action:'unknown_action',reply:claimed}]){
    const result=await ask('我完成了结业考试',output);
    assert.notEqual(result.reply,claimed);
    assert.equal(result.taskCommand,undefined);
  }
  for(const text of ['她说“结业考试已经删除了”','为什么结业考试被删了？','不要删除结业考试']){
    const result=await ask(text,{action:'chat',reply:'好，已经从手帐删除了。'});
    assert.equal(result.taskCommand,undefined,text);
    assert.doesNotMatch(result.reply,/已经从手帐删除了/u);
  }
  assert.match((await ask('结业考试',{action:'chat',reply:'那条结业考试的提醒不再挂着了。'})).reply,/没有对应/u);
  assert.equal((await ask('你能给待办打卡吗？',{action:'chat',reply:'可以，我能帮你打卡。'})).reply,manualCheckinReply);
  const normal=await ask('这道题怎么做？',{action:'chat',reply:'先用定义拆成两步。'});
  assert.equal(normal.reply,'先用定义拆成两步。');
});

test('only the live user message is an instruction; scheduled, proactive and legacy assistant text carry provenance',async()=>{
  let messages;
  await converse({
    config:{endpoint:'https://fixture.invalid',model:'fixture'},key:'test',now,
    previous:[{role:'assistant',origin:'receipt',content:'前一次操作的回执',sent_at:now-90},
      {role:'assistant',origin:'plan',content:'先做活动甲',sent_at:now-80},
      {role:'assistant',origin:'companion',content:'活动乙要打卡吗？'},
      {role:'assistant',origin:'reminder',content:'活动丙到点了'},
      {role:'assistant',content:'旧数据曾经说要勾选丁'},
      {role:'assistant',origin:'chat',content:'你想聊点什么？'},{role:'user',content:'讲个笑话'}],
    deskContext:{},request:async(_url,opts)=>{
      messages=JSON.parse(opts.body).messages;
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({action:'chat',reply:'好呀。'})}}]})};
    },
  });
  const context=JSON.parse(messages.at(-2).content);
  assert.deepEqual(context.journalEvents.map(e=>e.origin),['receipt','plan','companion','reminder']);
  assert.deepEqual(messages.filter(r=>r.role==='assistant').map(r=>JSON.parse(r.content).origin),['unknown','chat']);
  assert.deepEqual(messages.at(-1),{role:'user',content:'讲个笑话'});
});
