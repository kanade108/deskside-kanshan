const test = require('node:test');
const assert = require('node:assert/strict');
const { completionResult, reviewActivities } = require('../src/vision.cjs');
const { ActivityReviewer } = require('../src/activity-review.cjs');
const { Timeline } = require('../src/timeline.cjs');
const {createServer} = require('node:http');
const {once} = require('node:events');

const config = {endpoint:'https://api.deepseek.com/v1/chat/completions',model:'deepseek-flash'};
const sample = {config,key:'synthetic-test-key',rows:[{id:8,app:'文档',summary:'阅读课程讲义'}]};
const failed = (status,error) => ({ok:false,status,json:async()=>({error})});
const answer = content => ({ok:true,json:async()=>({choices:[{message:{content}}]})});
const classified = [{id:8,activityCode:'study_other'}];

test('a broken response body is reported as a disconnect; an explicit retry succeeds',async t=>{
  let requests=0, partial;
  const server=createServer((req,res)=>{
    req.resume();
    if (++requests===1) {
      partial=res;
      res.writeHead(200,{'Content-Type':'application/json','Content-Length':'1024'});
      res.write('{"choices":[');
    } else res.end(JSON.stringify({choices:[{message:{content:'已收到'}}]}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();return new Promise(done=>server.close(done));});
  const options={...sample,config:{...config,endpoint:'http://127.0.0.1:'+server.address().port},
    messages:[{role:'user',content:'合成消息'}],maxTokens:100,request:async(url,init)=>{
      const response=await fetch(url,init);
      if (requests===1) partial.destroy(); // Headers were delivered, the body is incomplete.
      return response;
    }};
  await assert.rejects(completionResult(options),/回复时连接中断/);
  assert.equal(requests,1);
  assert.equal((await completionResult(options)).content,'已收到');
  assert.equal(requests,2);
});

test('a timeout, an explicit cancellation and a complete but malformed body remain distinguishable',async()=>{
  const options={...sample,messages:[],maxTokens:20};
  await assert.rejects(completionResult({...options,request:async()=>{throw new DOMException('timeout','TimeoutError');}}),/超时/);
  const signal=AbortSignal.abort();
  await assert.rejects(completionResult({...options,signal,request:async()=>signal.throwIfAborted()}),{name:'AbortError'});
  await assert.rejects(completionResult({...options,request:async()=>new Response('{')}),/JSON/);
});

test('review satisfies the DeepSeek JSON keyword and example contract on the first text-only call', async () => {
  let calls = 0;
  const result = await reviewActivities({...sample,request:async (_,opts)=>{
    calls++;
    const body = JSON.parse(opts.body);
    assert.equal(body.response_format.type,'json_object');
    assert.equal(body.reasoning_effort,'none');
    assert.ok(Number.isInteger(body.max_tokens) && body.max_tokens > 0);
    assert.equal(typeof body.messages[1].content,'string');
    if (!body.messages.some(m=>['system','user'].includes(m.role) && /\bjson\b/i.test(m.content)))
      return failed(400,{message:"messages must contain the word JSON"});
    assert.match(body.messages[0].content, /"results":\[\{"id":\d+,"activityCode":/);
    return answer(JSON.stringify({results:classified}));
  }});
  assert.deepEqual(result,classified);
  assert.equal(calls,1);
});

test('a JSON caller with no system instruction still sends the required keyword and preserves its input', async () => {
  const messages = [{role:'user',content:[{type:'text',text:'返回颜色列表'}]}];
  await completionResult({...sample,messages,json:true,maxTokens:128,request:async (_,opts)=>{
    const sent = JSON.parse(opts.body).messages;
    assert.match(sent[0].content,/JSON/);
    assert.deepEqual(sent[1],messages[0]);
    return answer('{"colors":[]}');
  }});
  assert.equal(messages.length,1);
});

test('only the explicitly unsupported sent parameter is removed; output still must pass batch validation', async () => {
  for (const [field,error] of [
    ['response_format',{param:'response_format',code:'unsupported_parameter',message:'Not supported.'}],
    ['reasoning_effort',{message:"Unknown field 'reasoning_effort', expected another parameter"}],
  ]) {
    const bodies = [];
    const result = await reviewActivities({...sample,request:async (_,opts)=>{
      bodies.push(JSON.parse(opts.body));
      return bodies.length === 1 ? failed(400,error) : answer(JSON.stringify({results:classified}));
    }});
    assert.deepEqual(result,classified);
    const [before,after] = bodies;
    assert.ok(Object.hasOwn(before,field));
    delete before[field];
    assert.deepEqual(after,before);
  }
  let calls = 0;
  await assert.rejects(reviewActivities({...sample,request:async ()=>{
    calls++;
    return failed(422,{message:calls === 1 ? 'response_format is not supported' : 'reasoning_effort is not supported'});
  }}), /HTTP 422.*reasoning_effort/);
  assert.equal(calls,2);
});

test('auth, insufficient funds, limits and unrelated 400s stay distinct with no retry or request echo', async () => {
  for (const [status,error,wanted] of [
    [401,{message:'unsupported parameter response_format'},/401.*认证/],
    [402,{},/402.*余额/], [429,{},/429.*限额/],
    [400,{param:'messages',message:'Image format is not supported. response_format was accepted.'},/400.*messages/],
    [400,{code:'model_not_found'},/400.*模型/],
    [400,{message:"messages must contain JSON for response_format"},/400.*JSON/],
    [400,{},/400.*请求格式/],
  ]) {
    let calls = 0;
    await assert.rejects(reviewActivities({...sample,request:async ()=>{
      calls++;
      return failed(status,{...error,message:(error.message || '')+' /private/SCREEN-SENTINEL synthetic-test-key'});
    }}), e=>{
      assert.match(e.message,wanted);
      assert.doesNotMatch(e.message,/SCREEN-SENTINEL|synthetic-test-key/);
      return true;
    });
    assert.equal(calls,1);
  }
});

test('an invalid compatibility response leaves the original evidence pending and does not echo text', async t => {
  const db = new Timeline(':memory:');
  t.after(()=>db.close());
  const id = db.start({now:1000,app:'fixture',title:'',planId:null,category:'unknown'});
  db.extend(id,2000);
  db.saveAnalysis(id,{category:'unknown',summary:'课程讲义中的习题'});
  let calls = 0;
  const worker = new ActivityReviewer(db,()=>({...sample,request:async ()=>{
    calls++;
    return calls === 1 ? failed(400,{message:'response_format is not supported'})
      : answer('SCREEN-SENTINEL');
  }}),()=>{});
  await assert.rejects(worker.day(0,4000), e=>{
    assert.match(e.message,/JSON/); assert.doesNotMatch(e.message,/SCREEN-SENTINEL/); return true;
  });
  assert.equal(calls,2);
  assert.deepEqual(db.activityReviewCandidates(0,4000).map(row=>row.id),[id]);
});
