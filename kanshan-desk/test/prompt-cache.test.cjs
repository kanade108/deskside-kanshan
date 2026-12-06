const {test}=require('node:test');
const assert=require('node:assert/strict');
const {classify,completionResult}=require('../src/vision.cjs');
const {cacheUsage}=require('../src/model-usage.cjs');
const {useUsageDatabase,recordModelUsage,tokenUsage}=require('../src/model-usage.cjs');
const {DatabaseSync}=require('node:sqlite');
const {converse}=require('../src/assistant.cjs');
const config={endpoint:'https://api.deepseek.com/v1/chat/completions',model:'deepseek-flash',scope:'display'};
const options={config,key:'synthetic-key'};

test('token totals persist by local day and purpose, count a truncated response once, and expose missing reports',async t=>{
  const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'kanshan-usage-')),file=path.join(dir,'usage.sqlite');
  let db=new DatabaseSync(file);
  t.after(()=>{useUsageDatabase(null);db.close();fs.unlinkSync(file);fs.rmdirSync(dir);});
  useUsageDatabase(db);
  const before=new Date();before.setHours(0,0,0,0);before.setTime(before.getTime()-1);
  recordModelUsage('观察',{prompt_cache_hit_tokens:90,prompt_cache_miss_tokens:10,completion_tokens:4},true,before);
  const request={...options,purpose:'聊天',messages:[],config:{...config,endpoint:'https://example.invalid'}};
  await assert.rejects(completionResult({...request,request:async()=>answer('…',{prompt_tokens:20,completion_tokens:3,total_tokens:23},'length')}),/截断/);
  recordModelUsage('主动搭话',null,false);
  const snapshot=tokenUsage();
  assert.equal(snapshot.today,23);assert.equal(snapshot.total,127);assert.equal(snapshot.unreported,1);
  assert.equal(snapshot.input,120);assert.equal(snapshot.output,7);assert.equal(snapshot.rows.length,3);
  assert.equal(tokenUsage(before).today,104);
  useUsageDatabase(null);db.close();db=new DatabaseSync(file);useUsageDatabase(db);
  assert.deepEqual(tokenUsage(),snapshot);
});
const answer=(content,usage,finish_reason='stop')=>({ok:true,json:async()=>({choices:[{message:{content},finish_reason}],usage})});

test('rolling observations keep all distinct frames, reuse leading images and report identical captures accurately',async()=>{
  const calls=[];
  const images=['A','B','C','D','D'].map(s=>Buffer.from(s));
  for(let i=0;i<images.length;i++) await classify({...options,image:images[i],previousImage:images[i-1],gapSeconds:5+i,goal:'目标'+i,
    request:async(_,init)=>{
      calls.push(JSON.parse(init.body).messages);
      return answer('{"category":"unknown","summary":"合成画面"}');
    }});
  assert.ok(calls.every(([system])=>system.content===calls[0][0].content && system.content.includes('activityCodes')));
  const contents=calls.map(([,user])=>user.content);
  const imageIds=contents.map(parts=>parts.filter(p=>p.type==='image_url').map(p=>Buffer.from(p.image_url.url.split(',')[1],'base64').toString()).join(''));
  assert.deepEqual(imageIds,['A','AB','CB','CD','D']);
  assert.deepEqual(contents[0][0],contents[1][0]);
  assert.deepEqual(contents[2][0],contents[3][0]);
  const meta=contents.map(parts=>JSON.parse(parts.at(-1).text));
  assert.match(meta[2].frameOrder,/第一张是当前帧/);
  assert.match(meta[3].frameOrder,/第二张是当前帧/);
  assert.match(meta[4].frameOrder,/完全一致/);assert.equal(meta[4].gapSeconds,9);
});

test('two chat requests with different times and observations share the full system and unchanged conversation turns',async()=>{
  const sent=[];
  const previous=[{role:'user',content:'我叫小甲'},{role:'assistant',content:'记住了'},{role:'user',content:'现在做什么？'}];
  const chat=async(now,context)=>converse({...options,previous,now,observation:{note:context},
    request:async(_,init)=>{sent.push(JSON.parse(init.body).messages);return answer('{"action":"chat","reply":"好"}');}});
  await chat(1800000000000,'场景一');
  previous.push({role:'assistant',content:'好'},{role:'user',content:'接着讲'});
  await chat(1800000600000,'场景二');
  assert.deepEqual(sent[0].slice(0,3),sent[1].slice(0,3));
  assert.match(sent[0][3].content,/场景一/);
  assert.match(sent[1].at(-2).content,/场景二/);
  assert.equal(sent[1].at(-1).content,'接着讲');
  assert.notEqual(JSON.parse(sent[0][3].content).localTime,JSON.parse(sent[1].at(-2).content).localTime);
});

test('only provider-reported cache counters are attributed; missing fields, limited outputs and other hosts stay distinct',async()=>{
  const base={...options,purpose:'盯梢',messages:[{role:'user',content:'private synthetic material'}],maxTokens:10};
  const counts={prompt_cache_hit_tokens:128,prompt_cache_miss_tokens:400};
  await completionResult({...base,request:async()=>answer('ok',counts)});
  await completionResult({...base,request:async()=>answer('ok',{prompt_tokens:988})});
  await assert.rejects(completionResult({...base,request:async()=>answer('...',counts,'length')}),/截断/);
  await completionResult({...base,config:{...config,endpoint:'https://example.invalid'},request:async()=>answer('ok',counts)});
  const row=cacheUsage().find(g=>g.name==='盯梢');
  assert.deepEqual(row,{name:'盯梢',reported:2,unreported:1,hit:256,miss:800});
  assert.doesNotMatch(JSON.stringify(cacheUsage()),/private|synthetic/);
});
