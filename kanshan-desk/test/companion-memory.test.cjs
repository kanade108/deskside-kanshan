const test=require('node:test');
const assert=require('node:assert/strict');
const {Timeline}=require('../src/timeline.cjs');
const {VisualMemory}=require('../src/visual-memory.cjs');
const {readCompanionMemory}=require('../src/companion-memory.cjs');

const now=new Date('2026-12-07T12:00:00').getTime();
const day=86_400_000;
const empty={events:[],observations:[]};
function setup(t) {
  const timeline=new Timeline(':memory:');
  const archive=new VisualMemory(':memory:',{unseal(){assert.fail('memory search must not decrypt images');}});
  t.after(()=>{timeline.close();archive.close();});
  const add=(at,role,text,origin,card=null)=>{
    const id=timeline.addMessage(role,text,card,origin);
    timeline.db.prepare('UPDATE chat SET sent_at=? WHERE id=?').run(at,id);
    return id;
  };
  const read=options=>readCompanionMemory(timeline,{now,visualMemory:archive,...options});
  return {timeline,archive,read,add};
}

test('text retrieval spans old dialogue, entries and visual indexes without touching a saved image',t=>{
  const {timeline,archive,read,add}=setup(t);
  const old=now-400*day;
  const user=add(old,'user','我把光谱仪的标定温度改成了20度。','user');
  const reply=add(old+1,'assistant','明白，光谱仪的标定由你完成。','chat');
  const proactive=add(old+2,'assistant','上次那台光谱仪有新的变化。','companion');
  add(old-1,'user','项目代号是星轮光路。','user');
  const id=timeline.start({now:old+3,app:'code',title:'测量软件',planId:null,category:'unplanned'});
  timeline.saveAnalysis(id,{category:'unknown',summary:'光谱仪画面上出现新的谱线。'},null,old+4);
  archive.add(old+5,Buffer.from('SECRET_FRAME_DATA'),'归档显示光谱仪在长曝光。');
  for (let i=0;i<75;i++) add(now-80+i,'assistant','无关的普通对话。','chat');
  assert.equal(timeline.chat().some(row=>row.id===user),false);
  const result=read({query:'光谱仪'});
  assert.deepEqual(result.events.map(e=>[e.id,e.origin,e.role,e.at]),[
    [user,'user','user',old],[reply,'chat','assistant',old+1],[proactive,'companion','assistant',old+2]]);
  assert.deepEqual(result.observations.map(o=>[o.at,o.origin]),[[old+4,'screen'],[old+5,'screen']]);
  assert.doesNotMatch(JSON.stringify(result),/SECRET_FRAME_DATA|image|base64/);
  assert.deepEqual(read({from:old,to:old+2}).events.map(r=>r.id),[user,reply]);
  assert.deepEqual(read({query:'星轮光路'}).events.map(r=>r.text),['项目代号是星轮光路。']);
});

test('time-only, disabled visual consent, excluded sources and persona changes constrain retrospective reads',t=>{
  const {timeline,archive,add,read}=setup(t);
  const t0=now-100;
  add(t0,'user','旧人设的话。','user');
  const boundary=add(t0+1,'assistant','旧人设口头禅。','chat');
  add(t0+2,'user','普通用户说松树。','user');
  add(t0+3,'assistant','普通聊天提到松树。','chat');
  add(t0+4,'assistant','松树视觉回忆里的秘密。','chat',{kind:'recall',imageCount:1,sources:[{id:1,at:t0}]});
  add(t0+5,'assistant','屏幕里的松树是绿色。','companion');
  archive.add(t0,Buffer.from('A'),'旧授权时期的松树。');
  archive.add(t0+10,Buffer.from('B'),'松树新授权记录。');
  const id=timeline.start({now:t0+1,app:'code.exe',title:'绝密窗口名和松树',planId:null,category:'unplanned',summary:'不应出现在计时资料里的截图描述'});
  timeline.extend(id,t0+19);
  const fake=timeline.start({now:t0+2,app:'正在阅读窗口中的松树',title:'松树',planId:null,category:'unplanned'});
  timeline.extend(fake,t0+20);
  const range={from:t0,to:now,personaBoundaryId:boundary,personaChangedAt:t0+1,observationSince:t0+6};
  const full=read(range);
  assert.match(JSON.stringify(full),/新授权记录/);
  assert.doesNotMatch(JSON.stringify(full),/旧人设|旧授权|视觉回忆里的秘密|松树是绿色|绝密窗口名/);
  const timer=read({...range,timerOnly:true});
  assert.deepEqual(timer,read({...range,observationSince:Number.MAX_SAFE_INTEGER}));
  assert.deepEqual(timer.events.map(row=>row.origin),['user','chat']);
  assert.deepEqual(timer.observations,[{at:t0+2,origin:'timer',text:'code.exe',durationMs:17}]);
  assert.doesNotMatch(JSON.stringify(read({...range,blockedApps:['code.exe']})),/新授权记录|code\.exe/);
  assert.deepEqual(read({query:'绝密窗口名',timerOnly:true}),empty);
  assert.doesNotMatch(JSON.stringify(read({query:'旧授权',personaBoundaryId:boundary})),/旧授权/);
  // No query reaches the image archive in timer-only mode.
  assert.doesNotThrow(()=>read({...range,timerOnly:true,visualMemory:{get db(){throw Error('unexpected archive access');}}}));
});

test('ordinary history excludes explicit, inferred and legacy community requests plus their public or private cards',t=>{
  const {timeline,read,add}=setup(t);
  add(now-12,'user','打开我的知乎收藏夹。','user');
  add(now-11,'assistant','这是直接返回的原始话题。','chat');
  add(now-10,'user','不要保留在普通回忆的资料。','community-request');
  add(now-9,'assistant','一个早期的未标记回应。','chat');
  add(now-8,'user','帮我看看这篇的读者反馈。','user');
  timeline.db.prepare('INSERT INTO chat(role,content,proposal,sent_at,origin) VALUES(?,?,?,?,?)')
    .run('assistant','敏感私人数据',JSON.stringify({kind:'zhihu',mode:'favorites',entries:[]}),now-7,null);
  add(now-6,'assistant','知乎上的讨论。','zhihu');
  add(now-5,'user','我把陶罐带回来了。','user');
  add(now-4,'assistant','陶罐是什么样的？','chat');
  add(now-3,'user','交作业了，关知乎什么事？','user');
  assert.deepEqual(read({from:now-100,to:now}).events.map(row=>row.text),['我把陶罐带回来了。','陶罐是什么样的？','交作业了，关知乎什么事？']);
});

test('restricts private tasks for both prose and notes, permits a single genuine task reference',t=>{
  const {timeline,archive,read,add}=setup(t);
  const due=now-1,created=now-day;
  const insert=timeline.db.prepare('INSERT INTO todo(title,created,due) VALUES(?,?,?)');
  const a=Number(insert.run('交材料给指导老师',created,due).lastInsertRowid);
  const b=Number(insert.run('复诊预约',created,due).lastInsertRowid);
  const addReminder=(at,id,title)=>add(at,'assistant','到点了：'+title,'reminder',{kind:'task-reminder',taskId:id,title,due});
  addReminder(now-8,a,'交材料给指导老师');addReminder(now-7,b,'复诊预约');
  add(now-6,'assistant','今天还有复诊预约和其他事。','plan');
  add(now-5,'assistant','此前还有复诊预约。','chat');
  add(now-4,'assistant','这个提醒指向另一份存档。','reminder',{kind:'task-reminder',taskId:a,title:'无关任务',due});
  archive.add(now-3,Buffer.from('X'),'复诊预约在日历上。');
  const range={from:now-10,to:now};
  assert.deepEqual(read(range),empty);
  const allowed=read({...range,allowedTaskId:a});
  assert.deepEqual(allowed.events.map(r=>[r.taskId,r.text]),[[a,'曾收到提醒 · 交材料给指导老师']]);
  assert.deepEqual(allowed.observations,[]);
  assert.match(JSON.stringify(read({...range,includeTasks:true})),/复诊预约/);
});

test('requires a usable local query, bounds retrieval and treats wildcard and SQL syntax as input',t=>{
  const {read,add}=setup(t);
  for(let i=0;i<40;i++) add(now-60+i,'assistant','测量仪器 '+i+'。'+'回声'.repeat(500),'chat');
  for(const options of [{},{query:' '},{from:now-day},{from:now,to:now-day},{from:now-370*day,to:now},
    {query:'%_'},{query:'之前'},{query:'a'.repeat(180)},{query:'测量',timerOnly:'false'},{from:1,to:now,personaChangedAt:NaN}])
    assert.deepEqual(read(options),empty);
  const bounded=read({query:'测量仪器'});
  assert.equal(bounded.events.length,12);assert.ok(bounded.events.every(row=>row.text.length<=320));
  assert.deepEqual(read({query:"' UNION SELECT sql FROM sqlite_master --"}),empty);
});
