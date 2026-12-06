const test = require('node:test');
const assert = require('node:assert/strict');
const {Timeline} = require('../src/timeline.cjs');
const {Agenda} = require('../src/agenda.cjs');
const {Goals,parseGoalAction,exportGoalPoster} = require('../src/goals.cjs');
const now=new Date('2026-06-10T08:00').getTime();
const day1=new Date('2026-06-10T18:00').getTime();
const day2=new Date('2026-06-11T18:00').getTime();
const day3=new Date('2026-06-12T18:00').getTime();
const brief={title:'准备统计期末',deadline:'2026-06-15',minutes:40,availability:'每天 18 点至 19 点'};
const plan=[
  {title:'做两道条件概率例题',due:day1,minutes:25},
  {title:'复盘一个错题',due:day2,minutes:20},
  {title:'做一次小测',due:day3,minutes:30},
];
function book(t,planner=async()=>({steps:plan})) {
  const timeline=new Timeline(':memory:');t.after(()=>timeline.close());
  const goals=new Goals(timeline,planner);
  const chat=(data,at=now)=>goals.chat(data,{},at);
  async function accept(){
    await chat({action:'goal_start',...brief});
    const [g]=goals.list(now);
    await chat({action:'goal_confirm',id:g.id,token:g.draft.token});return g.id;
  }
  return {goals,timeline,chat,accept};
}
test('partial goal persists while constraints are clarified; actual reminders exist only after confirming a particular draft',async t=>{
  let calls=0;
  const {goals,chat,timeline}=book(t,async(_options,payload)=>{calls++;assert.deepEqual(payload.brief,brief);return {steps:plan};});
  const first=await chat({action:'goal_start',title:brief.title});
  assert.match(first,/哪天前/);assert.match(first,/分钟/);assert.equal(calls,0);
  const [{id}]=goals.list(now);
  await chat({action:'goal_plan',id,deadline:brief.deadline});
  await chat({action:'goal_plan',id,minutes:40,availability:brief.availability});
  assert.equal(calls,1);assert.deepEqual(timeline.tasks(),[]);
  const token=goals.context(now)[0].draft.token;
  await assert.rejects(chat({action:'goal_confirm',id,token:'stale'}),/查看当前草案/);
  await chat({action:'goal_confirm',id,token});assert.equal(timeline.tasks().length,3);
  assert.ok(new Agenda(timeline).reminder(day1)?.text.includes(plan[0].title));
  await assert.rejects(chat({action:'goal_confirm',id,token}),/不能重复/);
  assert.equal(timeline.tasks().length,3);
});

test('actual check-in days and streak use completion dates; manual check-in and undo refresh the plan context',async t=>{
  const {goals,timeline,chat,accept}=book(t);
  const id=await accept(), agenda=new Agenda(timeline);
  const [a,b,c]=goals.list(now)[0].steps;
  agenda.complete(a.id,true,day1+100);
  assert.match(goals.feedback(a.id,day1+100),/复盘一个错题/);
  assert.match(await chat({action:'goal_progress',id},day1+200),/已完成 1\/3 步/);
  agenda.complete(b.id,true,day1+300);agenda.complete(c.id,true,day2+100);
  let g=goals.list(day3)[0];
  assert.deepEqual([g.done,g.days,g.streak],[3,2,2]);
  assert.match(goals.feedback(c.id,day2+150),/都做完了/);
  agenda.complete(c.id,false,day2+200);
  g=goals.list(day3)[0];
  assert.deepEqual([g.done,g.days,g.streak,g.nextStep.id],[2,1,0,c.id]);
  assert.deepEqual(new Goals(timeline).context(day3)[0].nextStep,g.nextStep);
});

test('today, tomorrow, overdue and unscheduled goal steps follow local calendar days',async t=>{
  const {goals,timeline,accept}=book(t);
  await accept();
  const [a,b,c]=goals.list(now)[0].steps;
  const before=new Date('2026-06-09T23:59:00').getTime();
  let g=goals.list(before)[0];
  assert.equal(g.todayStatus,'今天没有安排步骤');
  assert.equal(g.todayComplete,false);
  assert.equal(g.nextWhen,'明天 18:00');
  assert.equal(g.nextPeriod,'future');
  g=goals.list(now)[0];
  assert.equal(g.nextPeriod,'today');
  timeline.completeTask(a.id,true,now);
  g=goals.list(now)[0];
  assert.equal(g.todayComplete,true);
  assert.match(goals.feedback(a.id,now),/今日打卡目标已完成。明天 18:00/);
  timeline.completeTask(b.id,true,now);
  assert.match(goals.feedback(b.id,now),/已提前打卡/);
  assert.doesNotMatch(goals.feedback(b.id,now),/明天/);
  assert.match(goals.list(now)[0].nextWhen,/6月12日/);
  timeline.completeTask(a.id,false,now);
  // A current step can be worked on even if yesterday's is still open.
  assert.equal(goals.list(day3)[0].nextStep.id,c.id);
  timeline.completeTask(c.id,true,day3);
  assert.equal(goals.list(day3)[0].nextPeriod,'overdue');
  timeline.updateTask(a.id,a.title,null);
  assert.equal(goals.list(day3)[0].nextPeriod,'undated');
});

test('daily posters show optional task names by actual check-in day, including goal and standalone tasks',async t=>{
  const {goals,timeline,accept}=book(t);
  await accept();
  const step=goals.list(now)[0].steps[1];
  timeline.completeTask(step.id,true,day1);
  const extra=timeline.addTask('写完自己的读书摘记',null,now);
  timeline.completeTask(extra,true,day1+1);
  assert.deepEqual(goals.dayPoster('2026-06-10',false,true).completedTasks.map(s=>s.title),['写完自己的读书摘记',step.title]);
  assert.deepEqual(goals.dayPoster('2026-06-10',true,false).completedTasks,[]);
  assert.equal(goals.dayPoster('2026-06-11',false,true).completedCount,0);
  timeline.completeTask(extra,false,day1+2);
  assert.equal(goals.dayPoster('2026-06-10',false,true).completedCount,1);
});

test('replanning affects only unfinished linked steps, keeps unrelated reminders and rejects stale previews atomically',async t=>{
  const {goals,chat,accept,timeline}=book(t);
  const other=timeline.addTask('约球',day3,now);
  const id=await accept();
  const [a,b,c]=goals.list(now)[0].steps;
  new Agenda(timeline).complete(a.id,true,day1);
  const adjusted=[{title:b.title,due:day3,minutes:10}];
  await chat({action:'goal_plan',id,steps:adjusted},day1);
  let token=goals.list(day1)[0].draft.token;
  assert.equal(timeline.tasks().find(s=>s.id===b.id).due,day2);
  timeline.updateTask(c.id,'大纲已在日程手工改过',day3);
  await assert.rejects(chat({action:'goal_confirm',id,token},day1),/已有变化/);
  assert.equal(timeline.tasks().length,4);
  await chat({action:'goal_plan',id,steps:adjusted},day1);
  token=goals.list(day1)[0].draft.token;
  await chat({action:'goal_confirm',id,token},day1);
  const remaining=timeline.tasks();
  assert.equal(remaining.find(s=>s.id===a.id).completed,day1);
  assert.equal(remaining.find(s=>s.id===b.id).due,day3);
  assert.ok(remaining.some(s=>s.id===other));assert.ok(!remaining.some(s=>s.id===c.id));
  assert.equal(goals.context(day1)[0].nextStep.id,b.id);
  const fresh=timeline.addTask('与目标无关的新任务',null,now);
  assert.ok(!goals.list(now)[0].steps.some(s=>s.id===fresh));
});

test('bad schedules, clarification from the model and an obsolete concurrent response do not write tasks',async t=>{
  const deferred=Promise.withResolvers();
  const {goals,chat,timeline}=book(t,async(_opts,p)=>p.instruction==='重算' ? deferred.promise : {question:'周五晚上可以吗？'});
  assert.match(await chat({action:'goal_start',...brief}),/周五/);
  const [{id}]=goals.list(now);
  const slow=chat({action:'goal_plan',id,instruction:'重算'});
  await assert.rejects(chat({action:'goal_plan',id,steps:[{...plan[0],minutes:50}]}),/超过每日/);
  await assert.rejects(chat({action:'goal_plan',id,steps:[{...plan[0],due:'2026-06-30T18:00'}]}),/期限/);
  await chat({action:'goal_plan',id,steps:[plan[0]]});
  deferred.resolve({steps:plan});
  await assert.rejects(slow,/有变/);
  const {draft}=goals.list(now)[0];
  assert.equal(draft.steps.length,1);
  await chat({action:'goal_discard',id,token:draft.token});assert.deepEqual(timeline.tasks(),[]);
  assert.equal(goals.list(now)[0].draft,null);
  assert.equal(parseGoalAction({action:'chat'}),null);
  assert.equal(parseGoalAction({action:'goal_plan',id,steps:plan}).steps,undefined);
});

test('local midnight changes streak by calendar day; future confirmed steps count in denominator, draft steps do not',async t=>{
  const {goals,timeline,chat,accept}=book(t), id=await accept();
  const [a,b]=goals.list(now)[0].steps;
  const before=new Date('2026-06-10T23:59:00').getTime(), after=new Date('2026-06-11T00:01:00').getTime();
  const agenda=new Agenda(timeline);
  agenda.complete(a.id,true,before);
  agenda.complete(b.id,true,after);
  await chat({action:'goal_plan',id,steps:[{...plan[2],title:'读附录',due:day3-3600000,minutes:10},plan[2]]},after);
  const next=goals.list(after)[0];
  assert.deepEqual([next.done,next.total,next.days,next.streak],[2,3,2,2]);
  assert.equal(goals.list(new Date('2026-06-13T00:01').getTime())[0].streak,0);
  await chat({action:'goal_confirm',id,token:next.draft.token},after);
  assert.equal(goals.list(after)[0].total,4);
});
test('three actual delivered reminder postponements offer a single optional adjustment; ordinary edits and duplicates do not count',async t=>{
  const {goals,timeline,chat,accept}=book(t),id=await accept(), taskId=goals.list(now)[0].nextStep.id;
  let at=day1;
  const later={action:'goal_postpone',id,taskId,minutes:15};
  assert.doesNotMatch(await chat(later,at),/连续推迟/); // reminder was never delivered
  for(let i=0;i<4;i++){
    at+=15*60000;
    timeline.dueTasks(at);
    const before=timeline.tasks().find(s=>s.id===taskId);
    const receipt=await chat(later,at);
    assert.equal(receipt.includes('连续推迟'),i===2);
    assert.equal(goals.notePostponement(before,{title:before.title,due:at+15*60000},at),'');
  }
  const offered=goals.list(at)[0]; assert.ok(offered.adjustment); assert.equal(offered.draft,null);
  await chat({action:'goal_dismiss_advice',id},at);
  assert.equal(goals.list(at)[0].adjustment,null);
  assert.equal(timeline.tasks().find(s=>s.id===taskId).due,at+15*60000);
  assert.equal(timeline.tasks().length,3);
});

test('poster export rebuilds stats from actual check-ins, strips hidden titles, and only writes a verified PNG after save',async t=>{
  const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),zlib=require('node:zlib');
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'kanshan-poster-'));t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const file=path.join(folder,'goal.png');
  const crc32=b=>{let crc=0xffffffff;for(const byte of b){crc^=byte;for(let i=0;i<8;i++) crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;};
  const chunk=(name,b)=>{let body=Buffer.concat([Buffer.from(name),b]),out=Buffer.alloc(body.length+8);out.writeUInt32BE(b.length);body.copy(out,4);out.writeUInt32BE(crc32(body),out.length-4);return out;};
  const header=Buffer.alloc(13);header.writeUInt32BE(1080);header.writeUInt32BE(1440,4);header[8]=8;
  const png=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',zlib.deflateSync(Buffer.alloc(1081*1440))),chunk('IEND',Buffer.alloc(0))]);
  const {goals,timeline,accept}=book(t), id=await accept(),step=goals.list(now)[0].nextStep;
  const data={id,title:'自己起的标题',showSteps:false,goal:{done:999},image:'not-authoritative'};
  let calls=0;
  const render=async payload=>{
    calls++;assert.equal(payload.title,data.title);assert.equal(payload.goal.done,1);
    assert.equal(payload.goal.total,3);assert.deepEqual(payload.goal.steps,[]);
    assert.ok(!JSON.stringify(payload).includes(step.title));return png;
  };
  await assert.rejects(exportGoalPoster({goals,dialog:{},data:{image:'n/a'}}),/选择/);
  assert.deepEqual(await exportGoalPoster({goals,dialog:{showSaveDialog:async()=>({canceled:true})},data},render),{saved:false});
  assert.equal(calls,0);
  assert.deepEqual(await fs.readdir(folder),[]);
  const dialog={showSaveDialog:async()=>{
    new Agenda(timeline).complete(step.id,true,day1);
    return {filePath:file};
  }};
  assert.deepEqual(await exportGoalPoster({goals,dialog,data},render),{saved:true});
  assert.deepEqual(await fs.readFile(file),png);
  await assert.rejects(exportGoalPoster({goals,dialog,data},async()=>Buffer.from('no picture')),/尺寸或格式/);
});

test('daily journal clips midnight, reports durations, and selects observed activity labels without leaking screen or window text',t=>{
  const {goals,timeline}=book(t);
  assert.deepEqual(goals.list(now),[]);
  const from=new Date('2026-06-10T00:00:00').getTime(), min=60000;
  const ins=timeline.db.prepare(`INSERT INTO activity(started,ended,app,title,category,source,summary,activity_code)
    VALUES(?,?,'example','private original title','unknown','vision','private original summary',?)`);
  ins.run(from-10*min,from+10*min,'study_math');
  ins.run(from+10*min,from+20*min,'work_code');
  ins.run(from+20*min,from+40*min,'unknown');
  ins.run(from+50*min,from+60*min,'leisure_games');
  timeline.db.prepare("UPDATE activity SET visual_activity='整理接口测试用例' WHERE activity_code='work_code'").run();
  const card=goals.dayPoster('2026-06-10',true);
  assert.deepEqual([card.recordedMs,card.focusMs,card.unknownMs,card.workMs,card.studyMs],
    [50*min,20*min,20*min,10*min,10*min]);
  assert.equal(Object.hasOwn(card,'focusRatio'),false);
  assert.equal(card.details.length,4);
  assert.equal(card.details[0].detail,'学数学');
  assert.equal(card.details[1].detail,'整理接口测试用例');
  assert.doesNotMatch(JSON.stringify(card),/private original/);
  assert.deepEqual(goals.dayPoster('2026-06-10',false).details,[]);
  assert.equal(goals.dayPoster('2026-06-15',true).recordedMs,0);
  assert.throws(()=>goals.dayPoster('2026-02-31'),/无效日期/);
});
