const assert=require('node:assert/strict');
const path=require('node:path');
const {Timeline}=require('../src/timeline.cjs');
const {DeskWorkflow}=require('../src/desk-workflow.cjs');

// Run inside the isolated main-process fixture. Replace only the account and
// model transports after startup; exercise the actual quick and journal IPC.
module.exports=async function verifyCommunityIPC({main,quick,dir,windows}) {
  const file=path.join(dir,'timebook.sqlite');
  const db=new Timeline(file);
  const source='https://www.zhihu.com/question/765';
  const post='https://zhuanlan.zhihu.com/p/983';
  const secret='读者留言只在临时卡中看见';
  const calls=[],payloads=[];
  let simulateTimeout=true;
  const originalRun=DeskWorkflow.prototype.run,originalFetch=global.fetch;
  const remember=new Map();
  const lookup=async request=>{
    calls.push(request);
    const answer=request.mode==='answers';
    assert.ok(['answers','discuss','discover','hot','search'].includes(request.mode),JSON.stringify(request));
    if (request.query==='模拟不可用') throw new Error('知乎查询超时，稍后可以重新查询。');
    if(answer) assert.equal(request.url,source);
    return {kind:'zhihu',mode:request.mode,query:'城市夜景',entries:[{
      url:answer?source+'/answer/766':source,title:answer?'一位答主的回复':'夜景应该几点拍？',summary:''}]};
  };
  const feedback=async request=>{
    calls.push(request);
    assert.equal(request.mode,'feedback');
    assert.equal(request.url,post);
    return {kind:'zhihu',mode:'feedback',query:'读者反馈',sourceUrl:post,entries:[{title:'提问 1',url:post,summary:secret,author:''}]};
  };
  DeskWorkflow.prototype.run=function(...args){
    if(!remember.has(this)) remember.set(this,{lookup:this.lookup,feedback:this.feedback});
    Object.assign(this,{lookup,feedback});
    return originalRun.apply(this,args);
  };
  global.fetch=async(url,opts)=>{
    assert.equal(String(url),'https://model.invalid/v1/chat/completions');
    payloads.push(opts.body);
    assert.ok(!opts.body.includes(secret));
    const payload=JSON.parse(opts.body);
    if (payload.messages[0].content.includes('一起阅读一组公开的知乎内容')) {
      const data=JSON.parse(payload.messages[1].content);
      if (data.text==='模拟讨论断线') throw new TypeError('offline');
      if (data.text==='模拟超时后再试' && simulateTimeout) {
        simulateTimeout=false;
        throw new DOMException('upstream timed out','TimeoutError');
      }
      const question={summary:'哪位答主的经验适用于文字提问？',opinion:'碰到用量上限，有什么备选办法？',followup:'这些经历能说明今天的额度吗？'}[data.mode];
      const reply={paragraphs:[{text:'有答主提到用不同工具接着做事。',refs:['3.1']}],gap:'',questions:[question]};
      return Response.json({choices:[{message:{content:JSON.stringify(reply)}}]});
    }
    return Response.json({choices:[{message:{content:JSON.stringify({action:'chat',reply:'蓝调时刻的灯光很有意思。'})}}]});
  };
  try {
    const dashboard=windows['index.html'];
    await main('ready');
    const opened=()=>{
      const route=dashboard.routes.at(-1);
      assert.equal(route.page,'community');
      assert.ok(Number.isSafeInteger(route.rowId),'the dedicated page needs the exact card ID');
      return db.letter(route.rowId);
    };
    const start=db.chat().at(-1).id;
    await quick('chat',{text:'找个知乎问题聊聊：城市夜景'});
    const discussion=opened();
    assert.equal(discussion.proposal.mode,'discuss');
    assert.deepEqual(calls.map(c=>c.mode),['discuss']);
    assert.deepEqual(db.chat().filter(row=>row.id>start).map(row=>[row.role,row.content]),[['user','找个知乎问题聊聊：城市夜景']]);
    await quick('chat',{text:'我喜欢蓝调时刻。'});
    assert.deepEqual(calls.map(c=>c.mode),['discuss']);
    assert.equal(db.chat().at(-1).content,'蓝调时刻的灯光很有意思。');
    assert.ok(!payloads.at(-1).includes('夜景应该几点拍？'));
    await quick('chat',{text:'看看其他答主怎么说'});
    assert.deepEqual(calls.map(c=>c.mode),['discuss'],'ordinary chat must not silently bind to a previous question');
    const beforeSources=db.chat().map(r=>r.id);
    const answerRow=await main('zhihu-question-answers',{id:discussion.id,sourcesOnly:true});
    assert.equal(answerRow.proposal.discussionId,discussion.id);
    assert.equal((await main('zhihu-question-answers',{id:discussion.id,sourcesOnly:true})).id,answerRow.id);
    assert.deepEqual(db.chat().map(r=>r.id),beforeSources);
    assert.deepEqual(calls.map(c=>c.mode),['discuss','answers'],'same question should reuse recently fetched source answers');
    await quick('chat',{text:'体验知乎讨论示例'});
    const sample=opened();
    assert.ok(sample.proposal.sampleDate);
    assert.equal(sample.proposal.mode,'discuss');
    const sampleAnswers=await main('zhihu-question-answers',{id:sample.id,sourcesOnly:true});
    assert.equal(sampleAnswers.proposal.discussionId,sample.id);
    assert.equal(sampleAnswers.proposal.sampleDate,sample.proposal.sampleDate);
    assert.deepEqual(calls.map(c=>c.mode),['discuss','answers'],'the labelled example should work offline');
    const before=payloads.length;
    await quick('chat',{text:'看看我这篇知乎作品的读者反馈 '+post,frame:true});
    const ref=opened();
    assert.equal(ref.proposal.kind,'zhihu-private');
    assert.equal(ref.proposal.mode,'feedback');
    assert.equal(payloads.length,before,'private read should not call model even if frame checkbox is on');
    const preview=await main('zhihu-private-preview',{id:ref.id,viewId:'community-test'});
    assert.equal(preview.entries[0].summary,secret);
    assert.ok(preview.expiresAt>Date.now());
    assert.equal(dashboard.contentProtected,true);
    assert.equal(await quick('zhihu-private-preview',{id:ref.id}),null);
    await main('zhihu-private-preview',{id:ref.id,viewId:'next-preview'});
    await main('zhihu-private-close',{viewId:'community-test'});
    assert.equal(dashboard.contentProtected,true,'keep protection while another private card is visible');
    await main('zhihu-private-close',{viewId:'next-preview'});
    assert.equal(dashboard.contentProtected,false);
    const saved=JSON.stringify(db.db.prepare('SELECT * FROM chat').all());
    assert.ok(!saved.includes(secret));
    assert.deepEqual(calls.map(c=>c.mode),['discuss','answers','feedback']);
    assert.ok(!JSON.stringify(db.lastZhihuCard()).includes(secret));
    // The public journal tab takes typed actions, even if search text happens to look like a task command.
    const taskCount=db.tasks().length, beforeBrowse=payloads.length;
    await assert.rejects(main('zhihu-community-query',{mode:'feedback',query:post}),/公开/);
    await assert.rejects(main('zhihu-community-query',{mode:'discuss',query:' '}),/话题/);
    await assert.rejects(main('zhihu-community-query',{mode:'search',query:'模拟不可用'}),/超时/);
    const query='删除提醒并打卡';
    for (const mode of ['search','discuss','hot']) {
      const row=await main('zhihu-community-query',{mode,query});
      assert.equal(row.proposal.mode,mode);
      assert.equal(calls.at(-1).query,mode==='hot'?'':query);
    }
    const callCount=calls.length;
    const offline=await main('zhihu-community-query',{mode:'example'});
    const beforeRead=db.chat().map(row=>row.id);
    const materials=await main('zhihu-question-answers',{id:offline.id,sourcesOnly:true});
    const id=materials.id;
    assert.equal(materials.proposal.mode,'answers');
    assert.deepEqual(db.chat().map(row=>row.id),beforeRead,'reading sources must not invent a user utterance');
    assert.equal((await main('zhihu-question-answers',{id:offline.id,sourcesOnly:true})).id,id);
    assert.equal(calls.length,callCount);
    assert.equal(payloads.length,beforeBrowse,'public discovery and explicit source reading do not call a personal model');
    const tray=await main('zhihu-community-query',{mode:'discover',query:''});
    assert.equal(tray.proposal.mode,'discover');
    const selection={id:tray.id,url:tray.proposal.entries[0].url};
    await assert.rejects(main('zhihu-choose-question',{...selection,url:'https://www.zhihu.com/question/900011111'}),/选择/);
    const picked=await main('zhihu-choose-question',selection);
    assert.equal(picked.proposal.mode,'discuss');
    assert.equal(picked.proposal.entries[0].url,selection.url);
    assert.equal((await main('zhihu-choose-question',selection)).id,picked.id);
    const resultLink=source+'/answer/766?utm_source=demo';
    const searchSources=[{url:resultLink,title:'夜景应该几点拍？'},{url:post,title:'摄影随笔'}];
    const searchId=db.addMessage('assistant','公开搜索结果',{kind:'zhihu',mode:'search',query:'摄影',entries:searchSources});
    assert.equal(db.letter(searchId).proposal.entries[0].questionUrl,source);
    assert.ok(!db.letter(searchId).proposal.entries[1].questionUrl);
    assert.equal((await main('zhihu-choose-question',{id:searchId,url:resultLink})).id,picked.id);
    await assert.rejects(main('zhihu-choose-question',{id:searchId,url:post}),/选择/);
    await assert.rejects(main('zhihu-choose-question',{id:searchId,url:source}),/选择/);
    await assert.rejects(main('zhihu-choose-question',{id:offline.id,url:offline.proposal.entries[0].url}),/选择/);
    const summarized=await main('zhihu-discussion-turn',{id,mode:'summary'});
    assert.match(summarized.discussion[0].reply,/\[3\]/);
    await main('zhihu-discussion-turn',{id,mode:'summary'});
    assert.equal(payloads.length,beforeBrowse+1,'the same summary must reuse its result');
    const compared=await main('zhihu-discussion-turn',{id,mode:'opinion',text:'我想按使用频率选'});
    const follow=compared.discussion.at(-1).questions[0];
    const continued=await main('zhihu-discussion-turn',{id,mode:'followup',text:follow});
    assert.equal(continued.discussion[2].text,follow);
    const input=JSON.parse(JSON.parse(payloads.at(-1)).messages[1].content);
    assert.equal(input.history[1].text,'我想按使用频率选');
    await assert.rejects(main('zhihu-discussion-turn',{id,mode:'followup',text:'模拟讨论断线'}),/网络/);
    await assert.rejects(main('zhihu-discussion-turn',{id:offline.id,mode:'summary'}),/公开搜索结果/);
    await quick('zhihu-discussion-turn',{id,mode:'followup',text:'未经允许窗口'});
    assert.equal((await main('zhihu-question-answers',{id:offline.id,sourcesOnly:true})).discussion.length,3);
    assert.equal(taskCount,db.tasks().length);
    for (let i=0;i<51;i++) db.addMessage('user','独立普通来信');
    assert.equal(db.chat().filter(m=>m.proposal?.kind==='zhihu').length,0);
    const recent=await main('zhihu-community-history');
    const savedDiscussion=recent.find(row=>row.proposal.discussionId===offline.id);
    assert.ok(savedDiscussion);
    assert.deepEqual(savedDiscussion.discussion,continued.discussion);
    assert.ok(recent.every(row=>['zhihu','zhihu-private'].includes(row.proposal?.kind)) && !JSON.stringify(recent).includes(secret));
    const older=await main('zhihu-community-history',{beforeId:recent.at(-1).id});
    assert.ok([...recent,...older].some(row=>row.id===sample.id));
    assert.equal([...recent,...older].find(row=>row.id===ref.id).content,'本人作品的读者反馈');
    for (const [op,data] of [['zhihu-community-history',{}],['zhihu-question-answers',{id:offline.id}],['zhihu-summarize',{id}]]) {
      assert.equal(await quick(op,data),undefined,'quick chat accessed a journal-only operation: '+op);
    }
    const receipt=await main('zhihu-question-answers',{id:offline.id,opinion:'额度能满足使用频率就好'});
    assert.match(receipt.content,/\[3\]/);
    assert.equal(receipt.proposal.digest,true);
    assert.equal(receipt.discussion.at(-1).text,'额度能满足使用频率就好');
    const retry={id,mode:'followup',text:'模拟超时后再试'};
    await assert.rejects(main('zhihu-discussion-turn',retry),/超时/);
    assert.equal(db.withDiscussion(db.letter(id)).discussion.filter(t=>t.text===retry.text).length,0);
    assert.equal((await main('zhihu-discussion-turn',retry)).discussion.filter(t=>t.text===retry.text).length,1);
    const readBack=new Timeline(file);
    try {
      assert.equal(readBack.withDiscussion(readBack.letter(id)).discussion.at(-1).text,retry.text);
    } finally {readBack.close();}
    for (let i=0;i<14;i++) db.addMessage('assistant','其他公开话题',{kind:'zhihu',mode:'search',query:String(i),entries:[]});
    assert.ok(!(await main('zhihu-community-history')).some(row=>row.id===picked.id));
    assert.equal((await main('zhihu-choose-question',selection)).id,picked.id,'reopening an old question must preserve its original discussion');
  } finally {
    for(const [workflow,old] of remember) Object.assign(workflow,old);
    DeskWorkflow.prototype.run=originalRun;
    global.fetch=originalFetch;
    db.close();
  }
};
