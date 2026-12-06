const {test} = require('node:test');
const assert = require('node:assert/strict');
const {Timeline} = require('../src/timeline.cjs');
const {Companion,companionConversation} = require('../src/companion.cjs');

test('recent real conversation includes a labelled assistant reply, with no synthetic or screen-derived turns',()=>{
  const now=Date.now();
  const turn=(id,role,origin,content,proposal=null)=>({id,role,origin,content,proposal,sent_at:now-1000+id});
  const user=(id,text)=>turn(id,'user','user',text);
  const assistant=(id,text,card)=>turn(id,'assistant','chat',text,card);
  const rows=[user(1,'旧风格提问'),assistant(2,'旧风格回答'),user(3,'这张唱片如何？'),
    assistant(4,'我也很喜欢它最后一首的尾奏。'),user(5,'你说的尾奏是指哪一段？'),
    assistant(6,'我已经帮你打卡了。'),user(7,'截图里的敏感提问'),assistant(8,'截图里的隐私',{kind:'recall',imageCount:1}),
    user(9,'自动拼的知乎示例问题'),assistant(10,'合成例题',{kind:'zhihu'}),
    turn(11,'assistant','receipt','点击回执'),turn(12,'assistant','companion','主动催促'),
    user(13,'看看刚才那一页'),assistant(14,'我看到你的窗口上显示绝密档案的名字。'),
    user(15,'我是在知乎认识这个乐队的。'),assistant(16,'原来你是这么发现这张唱片的。')];
  const round=companionConversation(rows,[],{now,boundary:2}).conversation;
  assert.deepEqual(round.map(x=>x.content),['这张唱片如何？','我也很喜欢它最后一首的尾奏。','你说的尾奏是指哪一段？','我是在知乎认识这个乐队的。','原来你是这么发现这张唱片的。']);
  assert.equal(round[1].origin,'chat');
});

function fixture(t,{mode='timer',plan='继续昨天的话题'}={}) {
  const db=new Timeline(':memory:');
  t.after(()=>db.close());
  const now=Date.now(), drafts=[],reviews=[],reads=[],delivered=[];
  const f={decisions:[],memory:{events:[],observations:[]},valid:true,afterRead:()=>{}};
  const pet=new Companion(db,async request=>{
    const input=JSON.parse(request.messages[1].content[0].text);
    if (request.messages[0].content.startsWith('审核桌宠')) {
      reviews.push(input);return JSON.stringify({verdict:'publish',taskUse:'none'});
    }
    drafts.push({input,parts:request.messages[1].content.length,system:request.messages[0].content});
    const next=f.decisions.shift();
    if (next instanceof Error) throw next;
    return JSON.stringify(next);
  });
  pet.restartClock(now-60000);
  const run=()=>pet.consider({now,interval:1,periodic:true,eligible:()=>true,current:()=>f.valid,
    image:Buffer.from('合成图'),imageAt:now-1000,
    context:()=>({evidenceMode:mode,goal:plan,journal:[],conversation:plan ? [
      {role:'user',origin:'user',content:'昨天说的那首曲子',at:now-3000},
      {role:'assistant',origin:'chat',content:'是新专辑里的尾奏吗？',at:now-2000}] : []}),
    readMemory:async args=>{reads.push(args); f.afterRead(); if(f.memory instanceof Error)throw f.memory; return f.read ? f.read(args) : f.memory;},
    deliver:(_,text)=>delivered.push(text)});
  return {now,db,f,run,drafts,reviews,reads,delivered};
}
const lookup={action:'read_companion_memory',query:'唱片尾奏'};
const response={action:'bubble',message:'你昨天说尾奏像雨声。今天还想接着聊那一段吗？',topic:'唱片尾奏'};
test('only an explicit memory request performs the shared lookup; both subsequent passes see source-labelled text',async t=>{
  const {now,f,run,drafts,reviews,reads,delivered}=fixture(t,{mode:'visual'});
  f.decisions=[{...lookup,from:now-86400000,to:now},response];
  f.memory={events:[{id:42,at:now-70000,origin:'user',role:'user',text:'尾奏像雨声'}],observations:[]};
  await run();
  assert.deepEqual(reads,[{query:'唱片尾奏',from:now-86400000,to:now}]);
  assert.equal(drafts[0].input.companionMemory,undefined);
  assert.equal(drafts[0].parts,2);
  assert.deepEqual(drafts[1].input.companionMemory,f.memory);
  assert.equal(drafts[1].parts,1);
  assert.deepEqual(reviews[0].evidence.companionMemory,f.memory);
  assert.equal(reviews[0].evidence.previousChatReplies[0].origin,'chat');
  assert.deepEqual(delivered,[response.message]);
});
test('a direct reply does not query; empty results, invalid dates, repeated requests, interrupted reads and model failures stop quietly',async t=>{
  for (const type of ['direct','empty','bad-range','again','error','read-failed','cancelled','no-anchor']) {
    const {f,run,drafts,reads,delivered,now}=fixture(t,{plan:type==='no-anchor' ? null : '聊音乐'});
    f.decisions=type==='direct' ? [response] : [type==='bad-range' ? {...lookup,from:now} : lookup,
      type==='again' ? lookup : type==='error' ? new Error('模拟模型离线') : response];
    if (type!=='empty') f.memory={events:[],observations:[{at:now-5000,origin:'timer',text:'合成计时'}]};
    if (type==='read-failed') f.memory=new Error('模拟本地文件不可读');
    if (type==='cancelled') f.afterRead=()=>{f.valid=false;};
    await run();
    assert.equal(delivered.length,type==='direct'?1:0,type);
    assert.equal(reads.length,['direct','bad-range','no-anchor'].includes(type)?0:1,type);
    assert.equal(drafts.length,['again','error'].includes(type)?2:1,type);
  }
});

test('the same local history reader can supply an old real conversation in timer mode without forwarding past screen text',async t=>{
  const {readCompanionMemory}=require('../src/companion-memory.cjs');
  const {now,db,f,run,drafts}=fixture(t);
  const earlier=now-3600000;
  const write=(role,text,card,origin)=>{
    const id=db.addMessage(role,text,card,origin);
    db.db.prepare('UPDATE chat SET sent_at=? WHERE id=?').run(earlier,id);
  };
  write('user','我最喜欢唱片尾奏中模拟的雨声。',null,'user');
  write('assistant','唱片尾奏有一段疏密交错的节奏。',null,'chat');
  write('assistant','唱片尾奏的私有画面文字。',{kind:'recall',imageCount:1,sources:[]},'chat');
  for (let i=0;i<55;i++) write('user','无关填充 '+i,null,'user');
  assert.ok(!db.chat().some(row=>row.content.includes('模拟的雨声')));
  f.read=args=>readCompanionMemory(db,{...args,now,timerOnly:true,includeTasks:true,observationSince:0});
  f.decisions=[lookup,response];await run();
  const memory=drafts[1].input.companionMemory;
  assert.ok(memory.events.some(e=>e.origin==='user' && e.text.includes('模拟的雨声')));
  assert.ok(memory.events.some(e=>e.origin==='chat' && e.text.includes('疏密交错')));
  assert.doesNotMatch(JSON.stringify(memory),/私有画面/);
});
