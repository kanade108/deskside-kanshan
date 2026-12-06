const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const source=fs.readFileSync(path.join(__dirname,'../../kanshan-showcase/browser-journal.js'),'utf8');
function origin() {
  const storage=new Map();
  let next=Promise.resolve();
  const locks={request(_key,fn) { const result=next.then(fn); next=result.catch(()=>{});return result; }};
  const localStorage={getItem:key=>storage.get(key)??null,setItem:(k,v)=>storage.set(k,v)};
  function tab() {
    const timers=[];
    const ctx={localStorage,navigator:{locks},Date,console,crypto:{randomUUID},document:{hidden:false},
      setInterval(fn){timers.push(fn);},addEventListener(){},setTimeout};
    ctx.window=ctx;
    vm.runInNewContext(source,ctx);
    return {api:ctx.webJournal,tick:()=>timers[0](),ctx};
  }
  return {storage,tab};
}
test('previous web journal migrates tasks, goal links, messages, observations, and timer totals',async()=>{
  const site=origin(), then=new Date(2024,1,20,9).getTime();
  const legacy={preferences:{reminders:false,personality:'温和'},goals:[{id:'g0',title:'练琴'}],
    tasks:[{id:'t0',title:'练一段',done:then,due:'2024-02-20T09:00',goalId:'g0'}],
    messages:[{id:'m',text:'完成练习了吗？',role:'assistant',checkId:'t0',at:then}],
    snapshots:[{at:then,summary:'练习记录'}],sessions:[{start:then,end:then+60000,category:'study',title:'练琴'}]};
  const fixture=JSON.stringify(legacy);
  site.storage.set('kanshan.web.journal.v1',fixture);
  const {api}=site.tab(), goals=await api.action('goals-list'), day=await api.action('goals-day',{day:'2024-02-20',showTasks:true,showDetails:true});
  assert.equal(goals[0].steps[0].completed,then);
  assert.equal(api.state().chat[0].proposal.taskId,goals[0].steps[0].id);
  assert.equal(api.state().chat[0].action_taken,1);
  assert.equal(api.read().snapshots[0].summary,'练习记录');
  assert.equal(day.focusMs,60000);assert.equal(day.completedTasks[0].title,'练一段');
  assert.equal(api.read().settings.persona.customPrompt,'温和');
  assert.equal(api.state().tasks[0].reminderEnabled,0);
  assert.equal(site.storage.get('kanshan.web.journal.v1'),fixture);
});
test('concurrent tabs preserve independent writes and produce only one completion receipt',async()=>{
  const site=origin(),a=site.tab().api,b=site.tab().api;
  const [one,two]=await Promise.all([a.action('add-task',{title:'一'}),b.action('add-task',{title:'二'})]);
  assert.notEqual(one.id,two.id);
  await Promise.all([a.action('complete-task',{id:one.id,completed:true}),b.action('complete-task',{id:one.id,completed:true})]);
  assert.equal(a.read().tasks.length,2);assert.equal(a.read().messages.length,1);
  await a.action('update-task',{id:two.id,title:'改名',due:'',reminderEnabled:false});
  assert.equal(b.read().tasks[1].title,'改名');
  await b.action('remove-task',{id:two.id});
  assert.equal(a.read().tasks.length,1);
});
test('goal preview and confirmation share task ids, require deliberate early check-in, and reject stale drafts',async()=>{
  const {api}=origin().tab();
  const due=Date.now()+7*86400000;
  await api.action('goals-action',{action:'goal_start',title:'练琴',steps:[{title:'练音阶',due,minutes:15}]});
  let [g]=await api.action('goals-list');
  assert.equal(api.state().tasks.length,0);
  const p={action:'goal_confirm',id:g.id,token:g.draft.token};
  await api.action('goals-action',p);
  await assert.rejects(api.action('goals-action',p),/草案/);
  [g]=await api.action('goals-list');
  const step=g.nextStep.id;
  assert.equal(g.nextPeriod,'future');assert.equal(api.state().tasks[0].id,step);
  await assert.rejects(api.action('complete-task',{id:step,completed:true}),/提前/);
  await api.action('complete-task',{id:step,completed:true,early:true});
  [g]=await api.action('goals-list');
  assert.equal(g.done,1);assert.equal(g.nextStep,null);assert.equal(g.streak,1);
});
test('model draft can be superseded while generation is pending',async()=>{
  const {api,ctx}=origin().tab(), due=Date.now()+7*86400000;
  let resolveModel, started;
  const generating=new Promise(resolve=>{started=resolve});
  ctx.webCompanion={hasModel:()=>true,ask(){started();return new Promise(resolve=>{resolveModel=resolve;});}};
  const pending=api.action('goals-action',{action:'goal_start',title:'练琴'});
  await generating;
  const g=(await api.action('goals-list'))[0];
  await api.action('goals-action',{action:'goal_plan',id:g.id,steps:[{title:'手写',due,minutes:10}]});
  resolveModel(JSON.stringify({steps:[{title:'过期回复',due,minutes:20}]}));
  await assert.rejects(pending,/已在另一处修改/);
  assert.equal((await api.action('goals-list'))[0].draft.steps[0].title,'手写');
});
test('explicit due reminders remain independent of evening care and are delivered at most once across tabs',async()=>{
  const site=origin(), a=site.tab(), b=site.tab();
  await a.api.action('settings',{reminders:false,planOnStart:'off'});
  await a.api.action('add-task',{title:'有提醒',due:Date.now()-1000,reminderEnabled:true});
  await a.api.action('add-task',{title:'静默事项',due:Date.now()-1000,reminderEnabled:false});
  await Promise.all([a.tick(),b.tick()]);
  assert.equal(b.api.read().messages.length,1);
  assert.equal(b.api.read().messages[0].origin,'reminder');
  assert.equal(b.api.read().messages[0].proposal.title,'有提醒');
});
test('a failed localStorage write leaves no success receipt or partial task',async()=>{
  const {api,ctx}=origin().tab();
  ctx.localStorage.setItem=()=>{throw Error('quota exceeded');};
  await assert.rejects(api.change(d=>{api.addTask(d,{title:'任务'});api.addMessage(d,'assistant','成功');}),/未保存/);
  assert.equal(api.read().tasks.length,0);
  assert.equal(api.read().messages.length,0);
});
