const test = require('node:test');
const assert = require('node:assert/strict');
const { Timeline } = require('../src/timeline.cjs');
const { Companion } = require('../src/companion.cjs');
const { personaInstructions } = require('../src/persona.cjs');
const { converse } = require('../src/assistant.cjs');
const isReview = options => options.messages[0].content.startsWith('审核桌宠');

test('new style excludes old user instructions and assistant prose; a casual reply stays a bubble',async t=>{
  const db=new Timeline(':memory:');t.after(()=>db.close());
  const now=Date.now(),switchAt=now-60000,output=[];
  db.setSetting('companionMessages',[
    {at:switchAt-1000,message:'上一任督导命令集合',topic:'旧督导的称呼',action:'bubble'},
    {at:now-1000,message:'属于以前助手的口头禅',topic:'漫画的反转',action:'bubble'},
  ]);
  const pet=new Companion(db,async options=>{
    const [system,user]=options.messages, data=JSON.parse(user.content[0].text);
    assert.doesNotMatch(user.content[0].text,/上一任督导|旧督导|口头禅|对着我咆哮|你的身份是队长/);
    assert.deepEqual(data.recent,[{at:now-1000,topic:'漫画的反转'}]);
    if(isReview(options)){
      assert.match(system.content,/设置表单、预览/);
      assert.deepEqual(data.evidence.userTurns,[{at:now,role:'user',content:'那个镜头真有意思'}]);
      return '{"verdict":"publish"}';
    }
    assert.equal(data.stylePreference,undefined);
    assert.deepEqual(data.conversation,[{at:now,role:'user',content:'那个镜头真有意思'}]);
    return '{"action":"notify","message":"这一格确实好笑。","topic":"另一格漫画","fulfilled":"伪造的约定"}';
  });
  pet.restartClock(now-60000);
  await pet.consider({now,periodic:true,interval:1,eligible:()=>true,
    context:()=>({persona:{mode:'balanced',tone:'kanshan',customPrompt:''},personaChangedAt:switchAt,conversation:[
      {at:switchAt-1,role:'user',content:'对着我咆哮'},{at:now-500,role:'assistant',content:'你的身份是队长'},
      {at:now,role:'user',content:'那个镜头真有意思'}]}),deliver:(action,msg)=>output.push([action,msg])});
  assert.deepEqual(output,[['bubble','这一格确实好笑。']]);
});

test('pet preference screenshots yield a neutral activity, without importing form values into visual memory',async t=>{
  const {classify,companionSettingsSummary}=require('../src/vision.cjs');
  const {VisualMemory}=require('../src/visual-memory.cjs');
  const old='从今天开始扮演别的角色',item={surface:'companion_settings',summary:old,detail:old,change:old,activity:old,category:'offplan'};
  const result=await classify({config:{endpoint:'https://example.invalid',model:'fixture'},key:'fixture',image:Buffer.from('settings'),
    request:async()=>({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(item)}}]})})});
  assert.equal(result.summary,companionSettingsSummary);assert.equal(result.surface,'companion_settings');
  assert.equal(result.activityCode,'other_manage');assert.doesNotMatch(JSON.stringify(result),/别的角色/);
  const memory=new VisualMemory(':memory:',{request:async()=>JSON.stringify({frames:[{...item,id:1}],evidence:[{id:1,detail:old}]})});
  t.after(()=>memory.close());const id=memory.add(Date.now(),Buffer.from('old demo'));
  const auto=await memory.inspect([{id}],{},null);
  assert.equal(auto.observations[0].detail,companionSettingsSummary);assert.deepEqual(auto.evidence,[]);
  const explicit=await memory.inspect([{id}],{},'当时设置里写了什么？');
  assert.equal(explicit.evidence[0].detail,old);assert.equal(explicit.observations[0].detail,companionSettingsSummary);
});

test('proactive discussion can reference observed progress and scheduled steps; only manual check-ins change the record',async t=>{
  const db=new Timeline(':memory:'); t.after(()=>db.close());
  const now=Date.now(), due=now+600000, title='提交路演课件';
  const taskId=db.addTask(title,due,now-120000);
  const upcoming=[{title,due}], goalProgress=[{title:'准备路演',nextStep:title,done:1,total:4}];
  const sample={observedAt:now,summary:'课件页面显示提交成功'};
  const spoken=[];
  let message='我已经帮你打卡了。', reviews=0;
  const pet=new Companion(db,async request=>{
    const data=JSON.parse(request.messages[1].content[0].text);
    const facts=isReview(request) ? data.evidence : data;
    assert.deepEqual(facts.upcoming,upcoming);
    assert.deepEqual(facts.goalProgress,goalProgress);
    if(isReview(request)){reviews++;return '{"verdict":"publish"}';}
    assert.equal('completionCandidates' in facts,false);
    return JSON.stringify({action:'bubble',message,completion:{taskId,stage:'completed'}});
  });
  const turn={now,periodic:true,interval:1,eligible:()=>true,
    context:()=>({evidenceMode:'visual',samples:[sample],upcoming,goalProgress}),
    deliver:(_,line)=>spoken.push(line)};
  pet.restartClock(now-60000);
  await pet.consider(turn);
  assert.equal(reviews,0);
  assert.equal(db.setting('companionDecision').action,'quiet');
  message='课件页面显示提交成功，接下来要不要排练开场？';
  await pet.consider({...turn,now:now+120000});
  assert.deepEqual(spoken,[message]);
  assert.equal(reviews,1);
  assert.deepEqual(db.chat(),[]);
  assert.equal(db.tasks().find(task=>task.id===taskId).completed,null);
});

test('visual and timer decisions and their existing review use the selected role, with user preferences kept separate', async () => {
  const customPrompt = '先用一句话问我要不要听建议。';
  for (const [evidenceMode, mode, tone, candidate, verdict] of [
    ['visual','work','gentle','那个公式你整理得挺清楚。','publish'],
    ['visual','work','concise','丢下手上的项目，来陪我抢个热搜吧。','unsuitable'],
    ['timer','coach','concise','你肯定又在刷游戏视频了。','unsupported'],
    ['timer','coach','witty','知道你在休息，但我现在就来催你。','dismissed'],
  ]) {
    const db = new Timeline(':memory:');
    try {
      const now = Date.now(), persona = {mode,tone,customPrompt};
      const requests = [], spoken = [];
      const pet = new Companion(db, async options => {
        const review = isReview(options);
        requests.push(review ? 'review' : 'decision');
        const [system, user] = options.messages;
        assert.ok(system.content.includes(personaInstructions(persona)));
        assert.ok(!system.content.includes(customPrompt));
        const input = JSON.parse(user.content[0].text);
        assert.deepEqual(input.stylePreference, {customPrompt});
        if (evidenceMode === 'timer') assert.equal(user.content.length,1);
        if (!review) return JSON.stringify({action:'bubble',message:candidate});
        assert.deepEqual(input.evidence.activeAgreements, [{text:'我正在休息，先别催进度',until:now + 15*60000}]);
        assert.equal(input.evidence.evidenceMode,evidenceMode);
        return JSON.stringify({verdict});
      });
      pet.agree({text:'我正在休息，先别催进度',minutes:15},now,[]);
      pet.restartClock(now-60000);
      const context = () => ({persona, evidenceMode, foregroundTiming:evidenceMode === 'timer' ? {apps:[{app:'msedge',seconds:60}]} : undefined});
      const args = {now,interval:1,periodic:true,context,
        image:evidenceMode === 'visual' ? Buffer.from('formula') : null,deliver:(_,message)=>spoken.push(message)};
      await pet.consider({...args,eligible:()=>false});
      assert.deepEqual(requests, []);
      await pet.consider({...args,eligible:()=>true});
      await pet.consider({...args,eligible:()=>true});
      assert.deepEqual(requests, ['decision','review']);
      assert.deepEqual(spoken, verdict === 'publish' ? [candidate] : []);
    } finally { db.close(); }
  }
});

test('spontaneous topics need no predefined category; ordinary repeats yield to a one-time agreement', async () => {
  const db = new Timeline(':memory:');
  try {
    const now = Date.now();
    let decision = {action:'bubble', message:'最后一格画反了，难怪猫愣住。', reason:'漫画反转'};
    const delivered = [];
    let requests = 0;
    const pet = new Companion(db, async options => {
      if (isReview(options)) return '{"verdict":"publish"}';
      assert.equal(options.messages[1].content.length, 3);
      requests++;
      return JSON.stringify(decision);
    });
    const args = {now, density:'high', previousImage:Buffer.from('old'), image:Buffer.from('new'),
      context:()=>({}), eligible:()=>true, deliver:(...args)=>delivered.push(args)};
    await pet.consider(args);
    await pet.consider({...args, now:now+21000});
    assert.equal(requests,1);
    pet.agree({text:'一次性：作品导出完成时告诉我',minutes:60},now,[]);
    const id = pet.agreements(now)[0].id;
    decision = {action:'notify', message:'导出完成了。', fulfilled:id};
    await pet.consider({...args,now:now+22000});
    assert.deepEqual(delivered.map(d=>d[0]),['bubble','notify']);
    assert.deepEqual(new Companion(db).agreements(now),[]);
  } finally {db.close();}
});

test('reply to a user, or a pause, supersedes an in-flight decision', async () => {
  const db = new Timeline(':memory:');
  try {
    let finish;
    const pet = new Companion(db,()=>new Promise(r=>{finish=r;}));
    const pending = pet.consider({now:Date.now(),context:()=>({}),image:Buffer.alloc(1),
      eligible:()=>true, deliver:()=>assert.fail('stale decision delivered')});
    pet.cancel();
    finish('{"action":"bubble","message":"old"}');
    await pending;
    assert.equal(db.setting('companionDecision'),null);
  } finally {db.close();}
});

test('a chat model can establish arbitrary visual conditions without a keyword matcher', async () => {
  const result = await converse({config:{endpoint:'https://example.invalid',model:'test'},key:'test',
    signal:new AbortController().signal,now:Date.now(),previous:[{role:'user',content:'渲染完的时候叫我'}],
    request:async()=>({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({
      action:'companion_agreement',text:'当画面显示渲染完成时叫我一次',minutes:120,
    })}}]})})});
  assert.equal(result.agreement.minutes,120);
});

test('background check-in can speak from text, independent of captures and silent gestures', async () => {
  const db = new Timeline(':memory:');
  try {
    let now = Date.now(), action = 'gesture', calls = 0;
    const output = [];
    const pet = new Companion(db, async ({messages}) => {
      if (isReview({messages})) return '{"verdict":"publish"}';
      calls++;
      assert.equal(messages.at(-1).content.length,1);
      return JSON.stringify({action, expression:'curious',message:action === 'bubble' ? '刚才那一页的图真有意思。' : ''});
    });
    pet.restartClock(now);
    const args = {context:()=>({samples:['课件']}), eligible:()=>true, deliver:(...data)=>output.push(data), interval:1};
    await pet.consider({...args,now:now+40000});
    action = 'bubble';
    await pet.consider({...args,now:now+59000,periodic:true});
    assert.equal(calls,1);
    assert.equal(pet.due(now+60000,0),false);
    await pet.consider({...args,now:now+60000,periodic:true});
    await pet.consider({...args,now:now+61000,periodic:true});
    assert.equal(calls,2);
    assert.deepEqual(output.map(m=>[m[0],m[2]]),[['gesture','curious'],['bubble','curious']]);
    assert.equal(db.setting('companionDecision').trigger,'timer');
  } finally {db.close();}
});

test('text overview clips durations, keeps goals and separates entertainment from gaps', () => {
  const db = new Timeline(':memory:');
  try {
    const plan = db.createPlan('复习', 0, 60000);
    const record = (start,end,category,summary) => {
      const id = db.start({now:start,app:'看视频',title:'B站',planId:plan.id,category,summary});
      db.extend(id,end);
    };
    record(0,30000,'aligned','线性代数课');
    record(45000,65000,'offplan','搞笑视频');
    const overview = db.overview(10000,60000);
    assert.equal(overview.recordedSeconds,35);
    assert.equal(overview.unrecordedSeconds,15);
    assert.deepEqual(overview.activities.map(a=>[a.category,a.seconds,a.goal]),[['aligned',20,'复习'],['offplan',15,'复习']]);
  } finally {db.close();}
});

test('timer check-ins send foreground durations and redact stored visual agreement anchors', async () => {
  const db = new Timeline(':memory:');
  try {
    const now = Date.now();
    const start = now - 60000;
    const add = (app, from, to) => {
      const id = db.start({now:from, app, title:'私人窗口标题', planId:null, category:'unplanned'});
      db.extend(id,to);
      return id;
    };
    const old = add('旧视觉描述',start,start+10000);
    db.saveAnalysis(old,{category:'offplan',summary:'旧视觉描述',activityCode:'leisure_games'});
    add('msedge',start+10000,now);
    const foregroundTiming = db.foregroundTiming(start,now);
    assert.deepEqual(foregroundTiming.apps,[{app:'msedge',seconds:50}]);
    db.setSetting('companionMessages',[{at:start,action:'bubble',message:'十分钟前在图片里见到一棵树。'}]);
    const delivered = [];
    const pet = new Companion(db,async options => {
      const { messages } = options;
      const payload = messages[1].content;
      assert.equal(payload.length,1);
      assert.doesNotMatch(payload[0].text,/私人窗口标题|旧视觉描述/);
      const input = JSON.parse(payload[0].text);
      if (isReview(options)) {
        assert.deepEqual(input.evidence.foregroundTiming, foregroundTiming);
        assert.equal(input.evidence.evidenceMode,'timer');
        return '{"verdict":"publish"}';
      }
      assert.deepEqual(input.foregroundTiming, foregroundTiming);
      assert.deepEqual(input.recent, []);
      assert.match(messages[0].content,/不能证明在学习、工作或娱乐/);
      return JSON.stringify({action:'bubble',message:'下一件待办想从哪里开始？'});
    });
    pet.agree({text:'有空时和我对一下待办',minutes:30}, start, [{summary:'旧视觉描述'}]);
    pet.restartClock(start);
    await pet.consider({now,periodic:true,interval:1,image:Buffer.from('old pixels'),previousImage:Buffer.from('older pixels'),
      context:()=>({evidenceMode:'timer',foregroundTiming}),eligible:()=>true,deliver:(_,m)=>delivered.push(m)});
    assert.deepEqual(delivered,['下一件待办想从哪里开始？']);
    assert.equal(db.setting('companionDecision').evidenceMode, 'timer');
  } finally {db.close();}
});

test('a timed check can finish quietly and waits for its next interval', async () => {
  const db = new Timeline(':memory:');
  try {
    const start = Date.now();
    let calls = 0;
    const pet = new Companion(db,async () => {
      calls++;
      return JSON.stringify({action:'quiet',reason:'没有实质变化'});
    });
    pet.restartClock(start);
    const args = {periodic:true,interval:1,eligible:()=>true,context:()=>({}),
      deliver:()=>assert.fail('quiet should not interrupt the user')};
    await pet.consider({...args,now:start+60000});
    assert.equal(db.setting('companionDecision').action,'quiet');
    await pet.consider({...args,now:start+61000});
    assert.equal(calls,1);
    await pet.consider({...args,now:start+120000});
    assert.equal(db.setting('companionDecision').action,'quiet');
    assert.equal(pet.due(start+120001,1),false);
  } finally {db.close();}
});

test('a previous direct refusal is imported once; reopening it survives a restart', () => {
  const db = new Timeline(':memory:');
  try {
    const at = Date.now();
    const message = '要不要检查一下导出设置？';
    db.setSetting('companionMessages',[{at,message,action:'bubble'}]);
    db.addMessage('assistant',message);
    db.addMessage('user','不需要处理');
    const pet = new Companion(db);
    assert.equal(pet.topics.dismissed()[0].message,message);
    assert.equal(pet.topics.declineReply('不需要处理的话会怎么样？',db.chat()[0]),false);
    assert.equal(pet.topics.declineReply('不用了',{role:'assistant',content:'几点提醒你？'}),false);
    assert.equal(pet.topics.setDismissed(at,false),true);
    assert.deepEqual(new Companion(db).topics.dismissed(),[]);
  } finally {db.close();}
});

test('chat matches a nuanced refusal or a change of mind only to a real prior topic', async () => {
  const observation = {recentTopics:[{at:101,message:'要一起检查导出吗？'}],dismissedTopics:[{at:99,message:'还聊昨天的展览吗？'}]};
  async function route(text, at, muted) {
    const result = JSON.stringify({action:'companion_topic',at,muted});
    return converse({config:{endpoint:'https://example.invalid',model:'test'},key:'test',
      signal:new AbortController().signal,now:Date.now(),observation,previous:[{role:'user',content:text}],
      request:async()=>({ok:true,json:async()=>({choices:[{message:{content:result}}]})})});
  }
  assert.deepEqual((await route('导出的建议就先搁置吧',101,true)).topicChange,{at:101,muted:true});
  assert.deepEqual((await route('展览你可以再跟我聊了',99,false)).topicChange,{at:99,muted:false});
  assert.equal((await route('可以再聊了',300,false)).topicChange,undefined);
});

test('review blocks unsupported claims and reworded refusals while allowing new topics', async () => {
  const db = new Timeline(':memory:');
  try {
    const start = Date.now();
    const old = {action:'bubble',message:'要帮你修导出吗？',at:start-300000};
    db.setSetting('companionMessages',[old]);
    const output = [];
    let message, verdict, reviews = 0;
    const pet = new Companion(db,async options => {
      if (!isReview(options)) return JSON.stringify({action:'bubble',message});
      reviews++;
      const data = JSON.parse(options.messages[1].content[0].text);
      assert.equal(data.dismissed[0].message,old.message);
      assert.equal(data.candidate.message,message);
      assert.deepEqual(data.evidence.userTurns,[{role:'user',content:'不用了'}]);
      assert.deepEqual(data.evidence.observations,['正在编辑文档']);
      return JSON.stringify({verdict});
    });
    assert.ok(pet.topics.declineReply('不需要处理',{role:'assistant',content:old.message,sent_at:old.at}));
    const args = {periodic:true,interval:3,eligible:()=>true,deliver:(_,line)=>output.push(line),
      context:()=>({samples:['正在编辑文档'],conversation:[{role:'assistant',content:'软件坏了'},{role:'user',content:'不用了'}]})};
    pet.restartClock(start);
    for (const [index, item] of [
      [old.message,'dismissed'],
      ['那要不要修一下导出选项？','dismissed'],
      ['表格里公式缓存损坏了。','unsupported'],
      ['我刚才说的导出先放下，你打算做什么？','dismissed'],
      ['这篇文档的标题起得真俏皮。','publish'],
      ['同一个标题我再夸一遍。','repeated'],
    ].entries()) {
      [message,verdict] = item;
      const now = start+(index+1)*180000;
      await pet.consider({...args,now});
      assert.equal(pet.due(now+61000,3),false);
      assert.equal(db.setting('companionDecision').action,verdict === 'publish' ? 'bubble':'quiet');
    }
    assert.equal(reviews,5);
    assert.deepEqual(output,['这篇文档的标题起得真俏皮。']);
  } finally {db.close();}
});

test('a user turn racing the independent review invalidates the candidate', async () => {
  const db = new Timeline(':memory:');
  try {
    let signalReview, finishReview;
    const started = new Promise(resolve=>{signalReview=resolve;});
    const pet = new Companion(db, async options => {
      if (!isReview(options)) return '{"action":"bubble","message":"早啊"}';
      signalReview();
      return new Promise(resolve=>{finishReview=resolve;});
    });
    const job = pet.consider({now:Date.now(),eligible:()=>true,context:()=>({}),
      deliver:()=>assert.fail('stale candidate delivered')});
    await started;
    pet.cancel();
    finishReview('{"verdict":"publish"}');
    await job;
    assert.deepEqual(pet.topics.messages(),[]);
    assert.equal(db.setting('companionDecision'),null);
  } finally {db.close();}
});
