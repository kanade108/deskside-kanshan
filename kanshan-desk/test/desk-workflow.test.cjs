const test=require('node:test');
const assert=require('node:assert/strict');
const {Timeline}=require('../src/timeline.cjs');
const {LeisureHistory}=require('../src/leisure.cjs');
const {DeskWorkflow}=require('../src/desk-workflow.cjs');
const {localDeskAction}=require('../src/desk-tools.cjs');
const {converse,converseWithTools}=require('../src/assistant.cjs');
const {sourceURL,queryZhihu}=require('../src/zhihu.cjs');
const {completionResult}=require('../src/vision.cjs');

test('Zhihu CLI uses public question URLs, separate literal args and the service result envelope',async()=>{
  const cmd=[];
  const run=async(file,args,options)=>{
    assert.ok(file.endsWith('zhihu-cli.exe'));assert.equal(options.windowsHide,true);assert.ok(!options.shell);
    cmd.push(args);
    return {stdout:JSON.stringify({Code:0,Data:{Items:[
      {Title:'<em>课件</em>的做法',Url:'https://www.zhihu.com/question/123/answer/456',AuthorName:'甲',ContentText:'一段摘录'},
      {Title:'相同链接',Url:'https://www.zhihu.com/question/123/answer/456'},
      {Url:'https://www.zhihu.com.evil.test/question/1'},
    ]}})};
  };
  const s=await queryZhihu({mode:'search',query:'课件 & echo demo'},undefined,run);
  assert.equal(s.entries.length,1);
  assert.equal(s.entries[0].title,'课件的做法');
  assert.deepEqual(cmd[0],['search','zhihu','--query','课件 & echo demo','--count','5']);
  await queryZhihu({mode:'answers',url:s.entries[0].url},undefined,run);
  assert.equal(cmd[1][3],'https://www.zhihu.com/question/123');
  await assert.rejects(queryZhihu({mode:'search',query:'样本'},undefined,async()=>({stdout:'{"Code":30001}'})),/额度/);
  for (const url of ['file:///C:/secret','https://www.zhihu.com@evil.test','https://evil.test@www.zhihu.com/p/1']) assert.equal(sourceURL(url),'');
  assert.deepEqual(localDeskAction('知乎搜一下课件'),{action:'zhihu',mode:'search',query:'课件'});
  assert.equal(localDeskAction('我昨天说过让Codex写一个课件'),null);
});

test('selected pixels stay volatile; an explicit Codex draft and public citations round-trip in chat',async()=>{
  const timeline=new Timeline(':memory:');
  let opened,jobReads=0;
  const jobs=[{id:'a',title:'检查课件',state:'running',result:'',detail:'处理中'}];
  const flow=new DeskWorkflow({timeline,watch:{open:x=>{opened=x;},describe:()=>[],cancel:()=>false},
    goals:{context:()=>['goal']},codex:{action:async()=>{jobReads++;return jobs;}}});
  try {
    const shot={frame:'data:image/jpeg;base64,example',target:{handle:2},label:'课件'};
    const key=flow.keep(shot,100);
    assert.deepEqual(flow.image(key.id,110),{...shot,expires:600100});
    const card=(await flow.run({action:'codex_start',prompt:'分析结构'},{text:'',selection:shot,imageKey:key.id})).card;
    timeline.addMessage('assistant','检查草稿',card);
    assert.equal(timeline.chat()[0].proposal.imageKey,key.id);
    assert.ok(!JSON.stringify(timeline.chat()).includes('image/jpeg'));
    assert.deepEqual(await flow.context('goals',100),{goals:['goal']});
    assert.equal(jobReads,1);
    await flow.run({action:'watch_create',type:'window',condition:'出现完成'},{selection:shot});
    assert.equal(opened.target,shot.target);
    await flow.run({action:'watch_create',type:'folder',condition:'出现 PDF'},{selection:shot});
    assert.deepEqual(opened,{type:'folder',condition:'出现 PDF',target:undefined});
    flow.prune(600100);assert.equal(flow.image(key.id,600110),null);
    timeline.addMessage('assistant','查到了',{kind:'zhihu',query:'课件',entries:[{url:'https://www.zhihu.com/question/123',title:'原文'}]});
    assert.equal((await flow.context('zhihu')).recentZhihu.entries[0].title,'原文');
    assert.equal((await flow.run({action:'codex_status'},{text:'进度'})).card.jobId,'a');
  } finally {timeline.close();}
});

test('chat requests only the section needed for an existing goal, and ordinary greetings have no attachment',async()=>{
  const call=(action,ctx={})=>converse({deskContext:ctx,config:{endpoint:'https://fixture.invalid',model:'fixture'},key:'fixture',
    now:Date.now(),previous:[{role:'user',content:'继续'}],request:async()=>({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(action)}}]})})});
  const confirm={action:'goal_confirm',id:3,token:'example'};
  assert.deepEqual(await call(confirm),{loadDeskContext:'goals'});
  assert.equal((await call(confirm,{area:'goals',goals:[{id:3}]})).goalAction.id,3);
  assert.equal((await call(confirm,{area:'goals',goals:[{id:17}]})).goalAction,undefined);
  assert.deepEqual(await call({action:'chat',reply:'早啊'}),{reply:'早啊',proposal:null});
  for (const type of ['window','folder']) {
    const action={action:'watch_create',type,condition:'出现 PDF'};
    assert.deepEqual((await call({...action,untrustedPath:'C:/'})).deskAction,action);
  }
  for (const type of ['quote','file']) {
    const result=await call({action:'watch_create',type,reply:'已经开始了。'});
    assert.equal(result.deskAction,undefined);
    assert.match(result.reply,/窗口.*文件夹/);
  }
  assert.equal(localDeskAction('盯欧易 BTC-USDT，跌到41500提醒我'),null);
});

test('time spent on a different work task is not counted as entertainment; leisure without a goal is counted',()=>{
  const timeline=new Timeline(':memory:');
  try {
    const h=new LeisureHistory(timeline), now=Date.now(), opts={enabled:true,minutes:1};
    h.observe(now,'offplan',6,{...opts,activityCode:'work_code',hasPlan:true});
    assert.equal(h.recent(now),null);
    h.observe(now+6000,'unknown',6,{...opts,activityCode:'leisure_video'});
    h.observe(now+12000,'unknown',6,{...opts,activityCode:'leisure_video'});
    assert.equal(h.recent(now+12000).duration,6000);
  } finally {timeline.close();}
});

test('only a rejected image or oversized input qualifies for the one-time text fallback',async()=>{
  const options={config:{endpoint:'https://fixture.invalid',model:'fixture'},key:'fixture',
    messages:[{role:'user',content:'请解释'}],maxTokens:100};
  for (const [status,message,rejected] of [[400,'image_url input not supported',true],[413,'',true],
    [401,'invalid token',false],[400,'invalid date',false]]) {
    await assert.rejects(completionResult({...options,request:async()=>({ok:false,status,json:async()=>({error:{message}})})}),
      error=>error.imageRejected===rejected);
  }
});

test('a text-only endpoint can continue the same chat after rejecting the optional image',async()=>{
  const seen=[];
  const {result,usedFrame,frameFailure}=await converseWithTools({frame:'data:image/jpeg;base64,c21va2U=',
    config:{endpoint:'https://example.invalid',model:'text-only'},key:'x',now:Date.now(),
    previous:[{role:'user',content:'我们聊聊最近的安排'}],
    request:async(_,opts)=>{
      const messages=JSON.parse(opts.body).messages;
      seen.push(messages.at(-1).content);
      if (seen.length===1) return {ok:false,status:400,json:async()=>({error:{message:'image_url not supported'}})};
      assert.equal(JSON.parse(messages[1].content).observation.frameFailure,'模型没有接受这次附上的画面。');
      return {ok:true,json:async()=>({choices:[{message:{content:'{"action":"chat","reply":"你想从哪一天聊起？"}'}}]})};
    }},()=>assert.fail('普通聊天无需读取任务'));
  assert.equal(seen.length,2);assert.ok(Array.isArray(seen[0]));assert.equal(typeof seen[1],'string');
  assert.equal(result.reply,'你想从哪一天聊起？');assert.equal(usedFrame,false);assert.ok(frameFailure);
});
