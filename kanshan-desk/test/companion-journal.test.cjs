const test = require('node:test');
const assert = require('node:assert/strict');
const {Timeline} = require('../src/timeline.cjs');
const {Agenda} = require('../src/agenda.cjs');
const {Companion,companionConversation} = require('../src/companion.cjs');

const minute=60000;
// The companion clock incorporates wall time at delivery. Keep synthetic
// iterations in one local day regardless of when the suite runs.
const midday = new Date();
midday.setDate(midday.getDate()+1);
midday.setHours(12,0,0,0);
const start = +midday;

function setup(t) {
  const db = new Timeline(':memory:');
  t.after(()=>db.close());
  const agenda = new Agenda(db);
  const delivered=[];
  const fx={draft:{},review:{},facts:{},during:()=>{}};
  const pet=new Companion(db,async request=>{
    const review=request.messages[0].content.startsWith('审核桌宠');
    const input=JSON.parse(request.messages[1].content[0].text);
    fx.during(review?'review':'draft',review?input.evidence:input);
    return JSON.stringify(review ? fx.review : fx.draft);
  });
  const task=db.addTask('提交第一份报告',start+minute,start-5*minute);
  async function run(now,overrides={}) {
    let stamp;
    pet.restartClock(now-minute);
    await pet.consider({now,interval:1,periodic:true,eligible:()=>true,
      context() {const {journal,revision} = agenda.companionJournal(now); stamp=revision;
        return {journal,evidenceMode:'timer',...fx.facts};},
      current:()=>stamp===agenda.revision(now),
      deliver:(...args)=>delivered.push(args),...overrides});
  }
  return {db,agenda,delivered,fx,task,run,pet};
}
test('a checked, self-reported, deleted or rescheduled task invalidates a draft and a reviewed message',async t=>{
  for (const stage of ['draft','review']) {
    for (const operation of ['check','report','delete','edit']) {
      const {db,delivered,fx,task,run}=setup(t);
      const phases=[];
      fx.draft={action:'bubble',message:'这份报告还需要提交吗？',taskId:task};
      fx.review={verdict:'publish',taskUse:'nudge',taskId:task};
      fx.during=phase=>{
        phases.push(phase);
        if (phase!==stage) return;
        if (operation==='check') db.completeTask(task,true,start);
        if (operation==='report') db.noteTaskReported(db.tasks()[0],start);
        if (operation==='delete') db.removeTask(task);
        if (operation==='edit') db.updateTask(task,'提交第二份报告',start);
      };
      await run(start);
      assert.deepEqual(delivered,[],stage+' / '+operation);
      assert.deepEqual(phases,stage==='draft'?['draft']:['draft','review']);
    }
  }
});
test('current journal distinguishes reports, checkmarks and future dates even when a model insists on publishing an old nudge',async t=>{
  const {db,agenda,delivered,fx,task,run}=setup(t);
  const later=db.addTask('阅读后续章节',start+86400000-1,start);
  const confirmed=db.addTask('整理资料',null,start);
  db.completeTask(confirmed,true,start-1);
  db.noteTaskReported(db.tasks().find(t=>t.id===task),start);
  const schedule=agenda.companionJournal(start);
  assert.deepEqual(Object.fromEntries(schedule.journal.map(t=>[t.id,t.status])),{[task]:'reported',[later]:'future',[confirmed]:'checked'});
  assert.doesNotMatch(schedule.planBrief,/提交第一份报告/);
  assert.match(agenda.planBrief(start,true),/接下来的安排是「阅读后续章节」/);
  let rounds=0;
  for (const id of [confirmed,later,task,98765]) {
    fx.draft={action:'bubble',taskId:id,message:'到做这一步的时候了。'};
    fx.review={verdict:'publish',taskUse:'nudge',taskId:id};
    await run(start+(++rounds)*minute);
  }
  assert.equal(delivered.length,0);
  fx.draft={action:'bubble',taskId:task,message:'收到，你说报告已经交好。'};
  fx.review={verdict:'publish',taskUse:'acknowledge',taskId:task};
  await run(start+6*minute);
  const ref=delivered[0][4];
  assert.deepEqual(ref,{id:task,title:'提交第一份报告',created:db.tasks().find(t=>t.id===task).created,version:db.tasks().find(t=>t.id===task).version});
  assert.equal(db.tasks().find(t=>t.id===task).completed,null);
  fx.facts={};fx.draft={action:'bubble',message:'这段动画的结尾真有趣。'};
  fx.review={verdict:'publish',taskUse:'none'};
  await run(start+8*minute);
  assert.equal(delivered[1][4],undefined);
});
test('a plan brief, a real reminder and reworded nudges share current task identity; new progress can be acknowledged',async t=>{
  const {db,agenda,delivered,fx,task,run}=setup(t);
  let planRef;
  agenda.daily(start,false,null,{planOnStart:'daily'},ref=>{planRef=ref;});
  assert.equal(planRef.id,task);
  fx.draft={action:'bubble',taskId:task,message:'要不要先动手写报告？'};
  fx.review={verdict:'publish',taskUse:'nudge',taskId:task};
  await run(start+2*minute);
  assert.equal(delivered.length,0);
  // Configured scheduled reminders keep their own cadence.
  assert.equal(agenda.reminder(start+2*minute,0).due,true);
  fx.draft.message='换个方式开始，要不要打开材料？';
  await run(start+67*minute);
  assert.equal(delivered.length,0);
  fx.facts.conversation=[{role:'user',content:'报告的初稿已经写了，接下来我还要补两张图。',at:start+80*minute}];
  fx.draft.message='初稿写好了。要继续补图的话，可以先处理那张流程图。';
  fx.review.newProgressAt=start+80*minute;
  await run(start+82*minute);
  assert.equal(delivered.length,1);
  fx.draft.message='流程图准备好继续补了吗？';
  await run(start+146*minute);
  assert.equal(delivered.length,1);
  db.updateTask(task,'录制这个报告的说明音频',start);
  fx.draft.message='需要开始录制说明吗？';
  await run(start+148*minute);
  assert.equal(delivered.length,2);
});

test('proactive context joins a user turn to an actual journal event without replaying its prose or reviving stale references', t=>{
  const {db,agenda,task,fx,run,delivered}=setup(t);
  const current=db.tasks()[0];
  const ref={id:task,title:current.title,created:current.created,version:current.version};
  const rows=[
    {id:1,sent_at:start-9000,role:'user',origin:'user',content:'OLD_PERSONA'},
    {id:2,sent_at:start-8000,role:'assistant',origin:'companion',content:'PRIVATE_SCREEN_SUMMARY',
      proposal:{kind:'observation',observedAt:start-9000}},
    {id:3,sent_at:start-7000,role:'assistant',origin:'plan',content:'PRIVATE_PAST_PLAN_PROSE',proposal:{kind:'task-reference',taskRef:ref}},
    {id:4,sent_at:start-6000,role:'user',origin:'user',content:'我做完了'},
    {id:5,sent_at:start-5000,role:'assistant',origin:'receipt',content:'PRIVATE_OLD_RECEIPT',proposal:{kind:'task-status',taskId:task,...ref,version:'old'}},
    {id:6,sent_at:start-4000,role:'user',origin:'user',content:'我去散步了'},
    {id:7,sent_at:start-3500,role:'assistant',origin:'plan',content:'PRIVATE_UNBOUND_PLAN'},
    {id:8,sent_at:start-3000,role:'assistant',origin:'zhihu-private',content:'PRIVATE_COMMENTS'},
    {id:9,sent_at:start-2000,role:'assistant',origin:'chat',content:'PRIVATE_ASSISTANT'},
  ];
  const event={origin:'plan',at:start-7000,taskId:task};
  const facts=companionConversation(rows,agenda.companionJournal(start).journal,{now:start,boundary:1});
  assert.deepEqual(facts.journalEvents,[event]);
  assert.deepEqual(facts.conversation.map(x=>x.previousEvent),[event,undefined]);
  assert.ok(facts.conversation.every(x=>x.origin==='user'));
  fx.facts={...facts,recentVisualMemory:[{summary:'PRIVATE_IMAGE_TEXT'}],recentWork:{summary:'PRIVATE_WORK'},
    samples:[{summary:'PRIVATE_SAMPLE'}],episode:'PRIVATE_EPISODE',sinceLastMessage:'PRIVATE_TIMELINE'};
  fx.draft={action:'bubble',message:'散步愉快。'};fx.review={verdict:'publish',taskUse:'none'};
  fx.during=(_,input)=>{
    assert.doesNotMatch(JSON.stringify(input),/PRIVATE|OLD_PERSONA/);
    assert.deepEqual(input.journalEvents,[event]);
  };
  return run(start).then(()=>assert.equal(delivered[0][1],'散步愉快。'));
});

test('visual references require a real source supplied and cited by both model passes, and preserve its basis',async t=>{
  const {fx,run,delivered}=setup(t);
  const frameAt=start-200, sampleAt=start-500, indexedAt=start-1200;
  fx.facts={evidenceMode:'visual',recentVisualMemory:[{id:7,at:indexedAt,summary:'合成的标题'}],
    samples:[{observedAt:sampleAt,summary:'合成的样本'}]};
  const picture={image:Buffer.from('synthetic'),imageAt:frameAt};
  const cases=[
    [{},{},undefined],
    [{sourceId:7},{},undefined],
    [{sourceId:9},{sourceId:9},undefined],
    [{sourceId:7},{sourceId:7},{id:7,at:indexedAt,basis:'summary'}],
    [{observedAt:frameAt},{observedAt:frameAt},{at:frameAt,basis:'frame'}],
    [{observedAt:sampleAt},{observedAt:sampleAt},{at:sampleAt,basis:'summary'}],
  ];
  for (const [index,[draft,review,expected]] of cases.entries()) {
    fx.draft={action:'bubble',message:'各自独立的合成话题 '+index,...draft};
    fx.review={verdict:'publish',taskUse:'none',...review};
    await run(start+2*index*minute,picture);
    assert.deepEqual(delivered[index][3],expected);
  }
});
