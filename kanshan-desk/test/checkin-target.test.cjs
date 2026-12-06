const test=require('node:test');
const assert=require('node:assert/strict');
const {resolveCheckinTarget,wantsCheckinReview,focusTask}=require('../src/checkin-target.cjs');

const due=n=>+new Date(2026,8,n,20);
const now=due(6);
const rows=[
  ['整理错题',8,'学习装帧设计课程'],
  ['做一组听辨练习并核对答案、记录误判位置',8,'播音85分'],
  ['精读一篇讲稿范文，标出重音与停连',9,'播音85分'],
  ['交植物观察报告',6,null],
].map(([title,day,goal],idx)=>({title,id:idx+1,goal,due:due(day),completed:null,created:1,version:0}));
const turn=(role,content,origin=role)=>({role,content,origin,sent_at:now-1000});
const resolve=(text,history=[],overrides={})=>resolveCheckinTarget({text,rows,now,history,...overrides});

test('completion reports, explicit check-in requests and corrections remain distinct',async()=>{
  const tasks=['交制图基础作业','交摄影作业','提交植物观察报告','听播音录音并核对错题']
    .map((title,id)=>({id:id+1,title,completed:null,due:now,created:1,version:'a'}));
  const first=tasks[0],targeted=(text,history=[],list=tasks)=>resolve(text,history,{rows:list});
  const reference={id:first.id,title:first.title,created:1,version:'a'};
  const askAbout={...turn('assistant','处理好了吗？','companion'),proposal:{kind:'note',taskRef:reference}};
  assert.equal((await targeted('打卡，交制图基础作业')).task.id,1);
  assert.equal((await targeted('打卡，交制图基础作业')).reportedDone,undefined);
  assert.equal((await targeted('那帮我打卡',[askAbout])).task.id,1);
  assert.equal((await targeted('给制图作业和摄影作业都打卡')).task,undefined);
  const clarification=[turn('user','打卡'),turn('assistant','你想勾哪件事？','checkin-clarify')];
  assert.equal((await targeted('制图作业',clarification)).task.id,1);
  for (const text of ['制图作业已经交了','我提交了制图作业','交制图基础作业已经交了']) {
    const result=await targeted(text,[turn('assistant','去交摄影作业','reminder')]);
    assert.equal(result.task.id,1,text);assert.equal(result.reportedDone,true,text);
  }
  for (const text of ['已经交了','早就交了，看不见吗','你才说我没交，明明就是交了']) {
    assert.equal((await targeted(text,[askAbout])).task.id,1,text);
    assert.equal((await targeted(text,[askAbout])).reportedDone,true,text);
    assert.equal(await targeted(text,[]),null);
  }
  for (const history of [[turn('assistant','交制图基础作业做完了吗？','companion')],[turn('assistant','制图作业交了吗？','companion')],
    [turn('user','我去交制图作业'),turn('assistant','提醒看播音。','plan')]]) {
    assert.equal((await targeted('已经交了',history)).task.id,1);
  }
  assert.equal((await targeted('已经交了',[{...askAbout,sent_at:now-600001}])),null);
  assert.equal((await targeted('已经交了',[{...askAbout,proposal:{taskRef:{...reference,version:'prior'}}}])),null);
  assert.equal(await targeted('物理作业已经交了',[askAbout]),null);
  assert.equal(await targeted('听完了',[turn('assistant','听播音录音并核对错题弄完了吗？','companion')]),null);
  for (const text of ['还没交','如果制图作业已经交了怎么办','同学说制图作业交了','他早就交了','我打算交制图作业','制图作业交了吗？'])
    assert.equal(await targeted(text,[askAbout]),null,text);
  const duplicate=[...tasks,{...first,id:9}];
  assert.equal((await targeted('制图作业已经交了',[],duplicate)).task,undefined);
  const already=tasks.map(t=>t===first?{...first,completed:now}:t);
  const marked=await targeted('制图作业已经交了',[askAbout],already);
  assert.equal(marked.factTask.id,1);assert.equal(marked.task,undefined);
  const reported=tasks.map(t=>t===first?{...first,reportedDoneAt:now-1000}:t);
  const correct=await targeted('说错了，其实这份作业还没交',[askAbout],reported);
  assert.equal(correct.task.id,1);assert.equal(correct.reportedDone,false);
  assert.equal(await targeted('说错了，其实这份作业还没交',[askAbout]),null);
  const checked=await targeted('说错了，其实这份作业还没交',[askAbout],already);
  assert.equal(checked.factTask.id,1);assert.equal(checked.task,undefined);
  for (const question of ['你怎么知道这件事的','刚才有关这件事的那条消息说了什么','是看到了还是日程里写的',
    '早交了，你刚才还说我没交。那手帐这一项现在勾上了吗？','勾上了吗','在哪儿看到的'])
    assert.equal(focusTask(question,tasks,[askAbout],now)?.id,1,question);
  for (const question of ['这项打过卡没','手帐这一项现在勾上了吗','早交了，你刚才还说我没交。那手帐这一项现在勾上了吗？']) {
    for (const [list,fact] of [[already,/已经勾选/],[reported,/你说已完成/],[tasks,/还没有勾选/]]) {
      const answer=await targeted(question,[askAbout],list);
      assert.equal(answer.factTask.id,1);assert.equal(answer.task,undefined);assert.match(answer.reply,fact);
    }
  }
  for (const q of ['你怎么知道我交没交','是不是应该打卡','他问我制图作业打卡了吗','想讨论这句话“作业打卡了吗”']) {
    assert.equal(await targeted(q,[askAbout]),null,q);
  }
  assert.equal(focusTask('这首歌的歌词是什么',tasks,[askAbout],now),null);
  assert.equal(focusTask('化学作业交了吗',tasks,[askAbout],now),null);
});

test('goal and date identify one real row across several independent plans, including explicit future dates',async()=>{
  for(const text of ['就是播音9月8号的打卡','给播音9月8日打卡','播音9/8打卡','把播音后天的那项勾上']) {
    assert.equal((await resolve(text)).task?.id,2,text);
  }
  assert.ok((await resolve('播音明天的打卡')).clarify);
  assert.ok((await resolve('把播音9月8号的写作打卡')).clarify);
  assert.equal((await resolve('帮我给交植物观察报告打卡')).task.id,4);
  assert.ok(rows.every(t=>t.completed===null));
});

test('unbound numbers and a bare check-in never produce a renumbered menu or guess the only task',async()=>{
  const menu=turn('assistant','要给哪项打卡？\n1. 做一套听辨练习\n2. 整理错题','task-context');
  for(const result of [await resolve('2也打卡',[menu]),await resolve('打卡',[],{rows:rows.slice(0,1)})]) {
    assert.equal(result.clarify,true);
    assert.equal(result.task,undefined);
    assert.doesNotMatch(result.reply,/1\.|2\.|序号选择/);
  }
  assert.equal(await resolve('1',[menu]),null);
});

test('an immediate short reply refines the goal or date; other intents and stale clarifications fall through',async()=>{
  const first=await resolve('播音打卡');
  const history=[turn('user','播音打卡'),turn('assistant',first.reply,'checkin-clarify')];
  assert.equal((await resolve('9月8号',history)).task.id,2);
  assert.equal(await resolve('明天提醒我准备材料',history),null);
  assert.equal(await resolve('9月8号',history.map(m=>({...m,sent_at:now-600001}))),null);
  const duplicate=[...rows,{...rows[1],id:15}];
  assert.equal((await resolve('播音9月8号打卡',[],{rows:duplicate})).task,undefined);
});

test('a fresh user topic grounds the next request, unsolicited reports and suggestions cannot do so',async()=>{
  assert.equal((await resolve('打卡',[turn('user','我刚交了交植物观察报告'),turn('assistant','收到。','chat')])).task.id,4);
  for(const history of [
    [turn('assistant','到提醒时间了：交植物观察报告','reminder')],
    [turn('assistant','要先交植物观察报告吗','companion'), turn('user','做完了')],
    [turn('user','交植物观察报告我还没做')],
    [turn('user','我在想交植物观察报告'),turn('user','先聊一下音乐')],
  ]) assert.equal((await resolve('打卡',history)).task,undefined);
  const future=[turn('user','我刚做了做一组听辨练习并核对答案、记录误判位置')];
  const early=await resolve('打卡',future);
  assert.ok(early.clarify); assert.match(early.reply,/提前/);
  assert.equal((await resolve('提前打卡',[...future,turn('user','打卡'),turn('assistant',early.reply,'checkin-clarify')])).task.id,2);
});

test('status questions and simple reports stay in chat; a completed specific item is never replaced by a different open one',async()=>{
  for(const text of ['听完了','播音昨天已经打卡了吗？','怎么打卡','我今天已经打卡了','帮我撤销勾选','帮我生成打卡海报'])
    assert.equal(wantsCheckinReview(text,rows,[],now),false,text);
  const marked=rows.map(r=>({...r,completed:r.id===4?now:null}));
  const result=await resolve('请把交植物观察报告勾上',[],{rows:marked});
  assert.equal(result.task,undefined);assert.match(result.reply,/已.*勾选/);
  assert.equal((await resolve('请把交植物观察报告和整理错题都勾上')).task,undefined);
});

test('a model can distinguish two related tasks only with an actual specific user clue and a valid candidate id',async()=>{
  const candidates=[{id:10,title:'采访报告和田野笔记',due:now,completed:null},
    {id:11,title:'读书报告和阅读笔记',due:now,completed:null}];
  let calls=0, choice;
  const model={config:{endpoint:'https://example.invalid/chat',model:'fixture'},key:'synthetic',
    request:async(_url,init)=>{
      calls++;const payload=JSON.parse(JSON.parse(init.body).messages[1].content);
      assert.deepEqual(payload.candidates.map(t=>t.id),[10,11]);
      return Response.json({choices:[{message:{content:JSON.stringify(choice)}}]});
    }};
  const message='请给报告笔记里田野那项打卡';
  // The local ranking differs by just one shared pair; the quoted discriminator settles it.
  for(const [result,id] of [[{taskId:10,clue:'田野'},10],[{taskId:11,clue:'田野'},undefined],
      [{taskId:999,clue:'田野'},undefined],[{taskId:10,clue:'凭空捏造'},undefined]]) {
    choice=result;assert.equal((await resolve(message,[],{rows:candidates,model})).task?.id,id);
  }
  assert.equal(calls,4);
});
