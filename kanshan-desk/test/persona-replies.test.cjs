const test = require('node:test');
const assert = require('node:assert/strict');
const { answerScreenQuestion, converse, converseWithTools } = require('../src/assistant.cjs');
const { VisualMemory } = require('../src/visual-memory.cjs');
const { personaInstructions } = require('../src/persona.cjs');

const persona = {mode:'coach',tone:'witty',customPrompt:'用轻松的口气，叫我小周。'};
const endpoint = {config:{endpoint:'https://example.invalid',model:'mock'},key:'fixture'};
const signal = new AbortController().signal;

function checkReplyContext(messages) {
  assert.ok(messages[0].content.includes(personaInstructions(persona)));
  assert.ok(!messages[0].content.includes(persona.customPrompt));
  const user = messages.at(-1);
  assert.equal(user.role,'user');
  const input = JSON.parse(typeof user.content === 'string' ? user.content : user.content[0].text);
  assert.equal(input.customPrompt,persona.customPrompt);
  return input;
}

test('chat, attached images and on-demand screen answers receive the same style without extra calls', async () => {
  let calls = 0;
  const frame = 'data:image/png;base64,AA==';
  function reply(content,withFrame) {
    return async (_,opts) => {
      calls++;
      const {messages} = JSON.parse(opts.body);
      assert.equal(checkReplyContext(messages).question,'这是什么意思？');
      if (withFrame) assert.equal(messages.at(-1).content[1].image_url.url,frame);
      return {ok:true,json:async()=>({choices:[{message:{content}}]})};
    };
  }
  for (const image of [null,frame]) {
    const result = await converse({...endpoint,persona,signal,now:Date.now(),frame:image,
      previous:[{role:'user',content:'这是什么意思？'}],
      request:reply('{"action":"chat","reply":"是你选中的那一段。"}',Boolean(image))});
    assert.equal(result.reply,'是你选中的那一段。');
  }
  assert.equal(await answerScreenQuestion({...endpoint,persona,signal,frame,question:'这是什么意思？',
    request:reply('左侧显示的是标题。',true)}),'左侧显示的是标题。');
  assert.equal(calls,3);
});

test('recall styles its final answers while frame inspection and factual summaries stay independent', async t => {
  let inspected = 0, summaries = 0, answers = 0;
  const memory = new VisualMemory(':memory:',{request:async ({messages})=>{
    const data = messages.at(-1).content;
    const payload = JSON.parse(typeof data === 'string' ? data : data[0].text);
    if (payload.frames || payload.group) {
      assert.ok(!JSON.stringify(messages).includes(persona.customPrompt));
      assert.ok(!messages[0].content.includes(personaInstructions(persona)));
      if (payload.group) {
        summaries++;
        return JSON.stringify({notes:payload.group.slice(0,1)});
      }
      inspected++;
      return JSON.stringify({frames:payload.frames.map(({id})=>({id,detail:'课件'})),evidence:[]});
    }
    answers++;
    assert.equal(checkReplyContext(messages).question,'这节课讲了什么？');
    return '{"reply":"讲了求导。","sources":[]}';
  }});
  t.after(()=>memory.close());
  for (let i=1;i<=18;i++) memory.add(i,Buffer.from('fixture'), '求导课件');
  const input = {from:0,to:18,persona,options:{signal},question:'这节课讲了什么？'};
  const summary = await memory.recall({...input,mode:'overview'});
  assert.equal(summary.imageCount,0);
  assert.deepEqual([inspected,summaries,answers],[0,0,1]);
  const deep = await memory.recall({...input,full:true});
  assert.equal(deep.imageCount,18);
  assert.deepEqual([inspected,summaries,answers],[5,2,2]);
});

const previousName='旧别称_甲',snapshot='截图里写着_乙',plan='计划里的内容_丙',currentName='当前昵称_丁';
function changedPersona(...extra) {
  return {...endpoint,now:5000,personaBoundaryId:5,personaChangedAt:1000,
    persona:{mode:'balanced',tone:'gentle',customPrompt:currentName},
    observation:{monitoring:true,latestSamples:[{observedAt:1400,summary:snapshot}],
      recentTopics:[{at:999,message:previousName}],companionDecision:{at:900,reason:previousName}},
    pending:'待确认事项_戊',report:{totals:{},rows:[]},tasks:[{title:plan,due:null}],
    previous:[{id:1,role:'user',content:'以前我叫'+previousName},
      {id:2,role:'assistant',origin:'chat',content:'以后都沿用'+previousName},
      {id:3,role:'assistant',origin:'plan',content:plan},
      {id:4,role:'user',content:'封面选绿色。'},
      {id:5,role:'assistant',origin:'chat',content:'好，封面草案用绿色。'},
      {id:6,role:'assistant',origin:'companion',content:'项目加油。'+plan},...extra]};
}
const user=(id,content)=>({id,role:'user',content});
const stubResponse=content=>Response.json({choices:[{message:{content:JSON.stringify(content)}}]});

test('a new-persona greeting uses current settings and genuine dialogue, without background text or old examples',async()=>{
  let calls=0;
  const options=changedPersona(user(7,'午饭吃面'),{id:8,role:'assistant',origin:'chat',content:'你喜欢什么面？'},user(9,'你好'));
  const {result}=await converseWithTools({...options,request:async(_,opts)=>{
    calls++;
    const {messages}=JSON.parse(opts.body);
    const raw=JSON.stringify(messages);
    for(const token of [previousName,snapshot,plan,'待确认事项_戊','封面草案用绿色'])assert.ok(!raw.includes(token),token);
    assert.ok(raw.includes('午饭吃面') && raw.includes('你喜欢什么面'));
    assert.ok(!messages[0].content.includes(currentName));
    assert.equal(JSON.parse(messages.at(-1).content).customPrompt,currentName);
    const data=JSON.parse(messages.at(-2).content);
    assert.deepEqual(data.activePersona,{mode:'balanced',tone:'gentle',customStyleConfigured:true});
    assert.equal(data.observation.monitoring,true);
    assert.equal(data.sharedJournalAvailable,true);
    assert.deepEqual(data.journalEvents.map(r=>r.origin),['plan','companion']);
    return stubResponse({action:'chat',reply:'你好呀。'});
  }},()=>assert.fail('a greeting needs no desk tool'));
  assert.equal(calls,1);assert.equal(result.reply,'你好呀。');
});

test('unsupported check-in claims in stored chat are not reused as dialogue examples',async()=>{
  const options=changedPersona({id:7,role:'assistant',origin:'chat',content:'我已经帮你打好卡了。'},user(8,'手帐里现在有哪些进展？'));
  let calls=0;
  const {result}=await converseWithTools({...options,request:async(_,opts)=>{
    const {messages}=JSON.parse(opts.body);
    assert.ok(!messages.filter(m=>m.role==='assistant').some(m=>m.content.includes('我已经帮你打好卡了')));
    if (++calls===1) return stubResponse({action:'desk_context',area:'journal'});
    const {sharedJournal}=JSON.parse(messages.at(-2).content);
    assert.equal(sharedJournal.tasks[0].done,false);
    return stubResponse({action:'chat',reply:'手帐里这项计划仍待完成。'});
  }},()=>assert.fail());
  assert.equal(result.reply,'手帐里这项计划仍待完成。');
});

test('an explicit cross-persona followup can retrieve a bounded transcript as quotes and then a real project draft',async()=>{
  const options=changedPersona(user(7,'继续上次的封面，帮我检查最新草案'));
  const areas=[];let calls=0;
  const {result}=await converseWithTools({...options,request:async(_,opts)=>{
    const {messages}=JSON.parse(opts.body),reference=JSON.parse(messages.at(-2).content);
    calls++;
    assert.ok(!messages.filter(m=>m.role==='assistant').some(m=>m.content.includes(previousName)));
    assert.equal(reference.sharedJournal,undefined);assert.ok(!JSON.stringify(messages).includes(snapshot));
    if(calls===1){assert.equal(reference.quotedConversation,undefined);return stubResponse({action:'desk_context',area:'conversation'});}
    assert.ok(reference.quotedConversation.some(m=>m.fromPreviousPersona && m.quote==='好，封面草案用绿色。'));
    if(calls===2)return stubResponse({action:'desk_context',area:'goals'});
    assert.deepEqual(reference.goals,[{id:17,title:'封面方案'}]);
    return stubResponse({action:'chat',reply:'上次选了绿色，当前草案是封面方案。'});
  }},async area=>{areas.push(area);return {goals:[{id:17,title:'封面方案'}]};});
  assert.equal(calls,3);assert.deepEqual(areas,['goals']);assert.match(result.reply,/绿色/);
});

test('retrieving recent screen evidence does not reattach a prior-persona nudge, saved diary or historical dialogue',async()=>{
  const options=changedPersona(user(7,'刚才屏幕显示哪句话？'));
  options.observation.latestSamples.unshift({observedAt:999,summary:previousName},{observedAt:1450,surface:'companion_settings',summary:'设置草稿_己'});
  let calls=0;
  const {result}=await converseWithTools({...options,request:async(_,opts)=>{
    const ref=JSON.parse(JSON.parse(opts.body).messages.at(-2).content);
    if(++calls===1)return stubResponse({action:'desk_context',area:'observation'});
    assert.deepEqual(ref.observation.latestSamples,[{observedAt:1400,summary:snapshot}]);
    for(const text of [previousName,plan,'设置草稿_己'])assert.ok(!JSON.stringify(ref).includes(text),text);
    return stubResponse({action:'chat',reply:'屏幕上有一句说明。'});
  }},()=>assert.fail());
  assert.equal(calls,2);assert.match(result.reply,/说明/);
});
