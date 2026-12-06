const assert = require('node:assert/strict');
const {Timeline} = require('../src/timeline.cjs');
const {manualCheckinReply} = require('../src/manual-checkin.cjs');

module.exports = async function verifyManualCheckin({file,main,quick}) {
  const db = new Timeline(file);
  const originalFetch = global.fetch;
  const now = Date.now(), day = 86400000;
  const exam = '结业考试', listening = '听一组播音样音并整理错题';
  const last = () => db.chat().at(-1);
  const task = id => db.db.prepare('SELECT due, completed, reminder_enabled FROM todo WHERE id=?').get(id);
  let response, requests = [];
  global.fetch = async (url, init) => {
    assert.equal(String(url),'https://model.invalid/v1/chat/completions');
    requests.push(JSON.parse(init.body).messages);
    assert.ok(response.length,'unexpected model call');
    return Response.json({choices:[{message:{content:JSON.stringify(response.shift())}}]});
  };
  try {
    const past = db.addTask(exam,now-6*day,now-8*day);
    db.completeTask(past,true,now-2*day);
    const today = db.addTask(exam,now-3600000,now-day);
    const step = db.addTask(listening,now+day,now-day);
    const goal = Number(db.db.prepare('INSERT INTO long_goal(title,brief,created) VALUES(?,?,?)')
      .run('准备播音',JSON.stringify({title:'准备播音'}),now-day).lastInsertRowid);
    db.db.prepare('INSERT INTO long_goal_step(task_id,goal_id,minutes) VALUES(?,?,30)').run(step,goal);
    db.addMessage('assistant','到提醒时间了：'+exam,null,'reminder');
    db.addMessage('assistant','下一步可以练习听辨。',null,'companion');
    await quick('chat',{text:'结业考试考完了，取消它的提醒'});
    assert.equal(task(today).due,now-3600000);
    assert.equal(task(today).reminder_enabled,0);
    assert.equal(task(today).completed,null);

    await quick('chat',{text:'帮我把结业考试打卡'});
    assert.equal(last().origin,'checkin-clarify','the two exams with identical names need one clarification');
    assert.doesNotMatch(last().content,/回复.*序号|\n\d+\./);
    assert.equal(task(today).completed,null);
    assert.equal(requests.length,0);

    // Upgrade with an old assistant promise in history and a model which still knows the retired action.
    db.addMessage('assistant','完成后告诉我，我帮你勾上。');
    response = [{action:'goal_checkin',id:goal,taskId:step}];
    await quick('chat',{text:'听完了'});
    assert.equal(last().content,manualCheckinReply);
    response = [{action:'chat',reply:'我已经帮你打好卡了。'}];
    await quick('chat',{text:'你刚才做什么了？'});
    assert.equal(last().content,manualCheckinReply);
    assert.equal(task(step).completed,null);
    assert.equal(task(today).completed,null);
    assert.equal(task(past).completed,now-2*day);

    await quick('complete-task',{id:step,completed:true});
    assert.equal(task(step).completed,null,'the chat window cannot call the manual checkbox');
    await quick('chat',{text:'2也打卡'});
    assert.equal(last().origin,'checkin-clarify');
    const when=new Date(task(step).due);
    const hint='就是播音'+(when.getMonth()+1)+'月'+when.getDate()+'号的打卡';
    await quick('chat',{text:hint});
    const card=last();
    assert.equal(card.proposal?.kind,'checkin-review');
    assert.equal(card.proposal?.taskId,step);
    assert.equal(card.proposal?.title,listening);
    assert.equal(card.action_taken,0);
    assert.equal(task(step).completed,null);
    await assert.rejects(main('complete-task',{id:step,completed:true}),/提前打卡/);
    await assert.rejects(quick('checkin-review-answer',{id:card.id,decision:'confirm'}),/提前打卡/);
    assert.equal(db.letter(card.id).action_taken,0);
    const payload={id:card.id,decision:'confirm',early:true};
    const receiptCount=()=>db.chat().filter(m=>m.origin==='receipt').length;
    const before=receiptCount();
    assert.equal(await quick('checkin-review-answer',payload),1);
    const markedAt = task(step).completed;
    assert.ok(markedAt);
    assert.equal(receiptCount(),before+1,'a physical click issues a persisted receipt');
    assert.equal((await main('goals-list')).find(g=>g.id===goal).done,1);
    assert.equal(await main('checkin-review-answer',payload),1);
    assert.equal(receiptCount(),before+1);
    await main('complete-task',{id:step,completed:true});
    assert.equal(task(step).completed,markedAt);

    // Read both sources via the normal tool loop and check the actual data sent.
    requests = [];
    response = [{action:'desk_context',area:'goals'},{action:'desk_context',area:'journal'},
      {action:'chat',reply:'这一步的听辨已经打过卡，结业考试还在待办里。'}];
    await quick('chat',{text:'我的计划和日程现在进展怎么样？',share:true});
    assert.equal(requests.length,3);
    const facts = requests.at(-1).filter(m=>m.role==='user').map(m=>{
      try {return JSON.parse(m.content);} catch {return null;}
    }).find(v=>v?.sharedJournal && v?.goals);
    assert.ok(facts,'the model should receive both the authorized journal and the goal context');
    assert.equal(facts.goals.find(g=>g.id===goal).done,1);
    assert.ok(facts.sharedJournal.tasks.some(t=>t.title===listening && t.done));
    assert.ok(facts.sharedJournal.tasks.some(t=>t.title===exam && !t.done));
    assert.match(last().content,/结业考试还在待办里/);
    await main('complete-task',{id:step,completed:false});
    assert.equal(task(step).completed,null);
    assert.equal((await main('goals-list')).find(g=>g.id===goal).done,0);
    const circuit=db.addTask('交制图基础作业',now-2000,now-20000);
    const english=db.addTask('交摄影作业',now-1000,now-20000);
    db.addMessage('assistant','到提醒时间了：交摄影作业',{kind:'task-reminder',taskId:english,title:'交摄影作业',due:now-1000},'reminder');
    const live=id=>db.tasks().find(t=>t.id===id);
    const callsBefore=requests.length;
    await quick('chat',{text:'打卡，交制图基础作业'});
    const plain=last();
    assert.equal(plain.proposal.taskId,circuit);
    assert.equal(live(circuit).reportedDoneAt,null);
    await quick('chat',{text:'制图作业已经交了'});
    const report=last();
    assert.equal(report.proposal.taskId,circuit);assert.equal(report.proposal.reportedDone,true);
    assert.equal(db.letter(plain.id).action_taken,-2);
    assert.ok(live(circuit).reportedDoneAt);assert.equal(live(circuit).completed,null);
    await quick('chat',{text:'说错了，其实这份作业还没交'});
    assert.equal(last().proposal?.taskId,circuit);assert.equal(live(circuit).reportedDoneAt,null);
    assert.equal(await quick('checkin-review-answer',{id:report.id,decision:'confirm'}),-2);
    assert.equal(live(circuit).completed,null);assert.equal(live(english).reportedDoneAt,null);
    await quick('chat',{text:'已经交了'});
    const again=last();assert.equal(again.proposal?.taskId,circuit);assert.ok(live(circuit).reportedDoneAt);
    assert.equal(await main('checkin-review-answer',{id:again.id,decision:'confirm'}),1);
    await quick('chat',{text:'这项打过卡没'});
    assert.equal(last().proposal?.taskId,circuit);assert.equal(last().proposal?.done,true);
    assert.match(last().content,/已经勾选/);assert.equal(requests.length,callsBefore);
  } finally { global.fetch=originalFetch; db.close(); }
};

// A transport double answers from the evidence it actually receives. The main process,
// account boundaries, persisted tasks, manual checkbox, receipts and message ordering are real.
module.exports.verifyTaskContinuity=async function verifyTaskContinuity({file,main,quick}) {
  const db=new Timeline(file),oldFetch=global.fetch;
  const now=Date.now(),subject='提交传感器实验报告',unrelated='私人牙周复诊预约',offscreen='校对未公开的排练名单';
  const id=db.addTask(subject,now-30000,now-3600000);
  const other=db.addTask(unrelated,now-90000,now-3600000);
  const privateTask=db.addTask(offscreen,now,now-3600000);
  const done=id=>db.db.prepare('SELECT completed FROM todo WHERE id=?').get(id).completed;
  const latest=()=>db.chat().at(-1);
  const addReminder=(taskId,title,due,at)=>{
    const row=db.addMessage('assistant','到提醒时间了：'+title,{kind:'task-reminder',taskId,title,due},'reminder');
    db.db.prepare('UPDATE chat SET sent_at=? WHERE id=?').run(at,row);
  };
  const payloads=[],issues=[];
  let phase='report',requestedJournal=false;
  const findCompletion=value=>{
    if (!value || typeof value!=='object') return false;
    const values=Object.values(value);
    const strings=values.filter(field=>typeof field==='string').join(' ');
    const matches=strings.includes(subject) || value.taskId===id || value.id===id;
    if (matches && (value.done===true || value.completed===true || Number(value.completed)>0 ||
        Number(value.completedAt)>0 || /(?:checked|completed|已完成|已打卡|已勾选|勾掉了)/i.test(strings))) return true;
    return values.some(findCompletion);
  };
  global.fetch=async(url,init)=>{
    assert.equal(String(url),'https://model.invalid/v1/chat/completions');
    const messages=JSON.parse(init.body).messages;
    payloads.push(messages);
    const reference=messages.filter(m=>m.role==='user').map(m=>{
      try{return JSON.parse(m.content);}catch{return null;}
    }).find(obj=>obj?.kind==='客户端提供的参考资料');
    if (phase==='focused-lookup' && !requestedJournal) {
      requestedJournal=true;
      return Response.json({choices:[{message:{content:JSON.stringify({action:'desk_context',area:'journal'})}}]});
    }
    let reply;
    if (phase==='report') reply=JSON.stringify(reference).includes(subject)?'收到，你说实验报告已经交了。':'你交的是哪份材料？';
    else reply=findCompletion(reference)?'这项实验报告已经确认打卡了。':'我没有看到这项任务已经确认打卡的记录。';
    return Response.json({choices:[{message:{content:JSON.stringify({action:'chat',reply})}}]});
  };
  try {
    addReminder(other,unrelated,now-90000,now-120000);
    const older=db.addMessage('assistant','刚才还没见到实验报告提交回执，可以去看一眼。',null,'companion');
    db.db.prepare('UPDATE chat SET sent_at=? WHERE id=?').run(now-45000,older);
    addReminder(id,subject,now-30000,now-10000);
    const unrelatedDiscussion=await main('zhihu-community-query',{mode:'example'});
    await main('zhihu-question-answers',{id:unrelatedDiscussion.id,sourcesOnly:true});
    const publicTitle=unrelatedDiscussion.proposal.entries[0].title;
    await quick('chat',{text:'已经交了',share:false});
    assert.equal(done(id),null,'reporting a real-world submission cannot change the checkbox');
    assert.equal(done(other),null);
    assert.equal(done(privateTask),null);
    if (/哪份材料/.test(latest().content)) issues.push('the reply lost the subject of the reminder the user just answered');
    const beforeConfirm=db.chat().filter(m=>m.origin==='receipt').length;
    const pendingReview=()=>db.chat().findLast(row=>row.proposal?.kind==='checkin-review' &&
      row.proposal.taskId===id && row.action_taken===0);
    await quick('chat',{text:'那帮我打卡',share:false});
    let review=pendingReview();
    if (!review) {
      issues.push('the check-in request failed to bind to the task under discussion');
      // An explicit title still lets us test the independent receipt path.
      await quick('chat',{text:'帮我给「'+subject+'」打卡',share:false});
      review=pendingReview();
    }
    assert.equal(review?.proposal.taskId,id,'even an explicitly identified task failed to open');
    assert.equal(review.proposal.kind,'checkin-review');
    assert.equal(done(id),null);
    assert.equal(await quick('checkin-review-answer',{id:review.id,decision:'confirm'}),1);
    const recorded=done(id);
    assert.ok(recorded);
    assert.equal(db.chat().filter(m=>m.origin==='receipt').length,beforeConfirm+1);
    phase='after-confirm';
    await quick('chat',{text:'早交了，你刚才还说我没交。那手帐这一项现在勾上了吗？',share:false});
    if (/没有看到这项任务已经确认打卡|(?:手帐|记录|这项).{0,16}(?:还没勾|未完成|尚未打卡)/.test(latest().content))
      issues.push('a verified manual check-in was lost when the user asked again');
    assert.match(latest().content,/勾|打卡|已完成/);
    assert.equal(done(id),recorded);
    assert.equal(done(other),null);
    assert.equal(done(privateTask),null);
    assert.equal(db.chat().filter(m=>m.origin==='receipt').length,beforeConfirm+1,'asking about a past action cannot mark again');
    phase='focused-lookup';
    await quick('chat',{text:'刚才有关这件事的那条消息说了什么？',share:false});
    for (const messages of payloads) {
      const body=JSON.stringify(messages);
      for (const foreign of [unrelated,offscreen,publicTitle]) {
        if (body.includes(foreign)) issues.push('ordinary chat without the journal transmitted an unrelated title: '+foreign);
      }
    }
    assert.deepEqual(issues,[]);
  } finally {global.fetch=oldFetch;db.close();}
};

module.exports.verifyScopedGoals=async function verifyScopedGoals({file,quick}) {
  const db=new Timeline(file),oldFetch=global.fetch;
  const target='整理作品集',other='申请私人补助';
  const add=db.db.prepare('INSERT INTO long_goal(title,brief,created) VALUES (?,?,?)');
  for (const title of [target,other]) add.run(title,JSON.stringify({title}),Date.now());
  let calls;
  global.fetch=async(_,init)=>{
    const messages=JSON.parse(init.body).messages;
    calls.push(messages);
    const reply=calls.length===1?{action:'desk_context',area:'goals'}:{action:'chat',reply:'这次目标查询结束。'};
    return Response.json({choices:[{message:{content:JSON.stringify(reply)}}]});
  };
  async function queried(text,share) {
    calls=[];
    await quick('chat',{text,share});
    assert.equal(calls.length,2);
    const facts=calls[1].filter(m=>m.role==='user').map(m=>{
      try{return JSON.parse(m.content);}catch{return null;}
    }).find(v=>Array.isArray(v?.goals));
    assert.ok(facts);return facts.goals.map(goal=>goal.title);
  }
  try {
    assert.deepEqual(await queried('我的长期目标整体进度怎么样？',false),[]);
    assert.deepEqual(await queried('整理作品集的目标进度呢？',false),[target]);
    assert.ok(!JSON.stringify(calls).includes(other));
    const all=await queried('我的长期目标整体进度怎么样？',true);
    assert.ok(all.includes(target) && all.includes(other));
  } finally {global.fetch=oldFetch;db.close();}
};
