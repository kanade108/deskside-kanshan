const assert=require('node:assert/strict');
const {Timeline}=require('../src/timeline.cjs');

module.exports=async function verifySharedCompanionHistory({file,main,quick}) {
  const book=new Timeline(file), originalFetch=global.fetch;
  const endpoint='https://model.invalid/v1/chat/completions';
  const topic='潮汐展台', visualTopic='星轮光路', now=Date.now();
  const myQuote='我想把底座漆成孔雀蓝。', companionQuote='我提议用可拆卸透明罩。',
    privateNote='私人收藏中的构造笔记', publicNote='知乎讨论里的铝箔灯罩',
    hiddenTask='预约牙科复诊并核对诊所编号', oldClaim='我替你把展台交付勾上了。';
  const task=book.addTask('交付潮汐展台',null,now-86400000);
  book.addTask(hiddenTask,null,now-86400000);
  const add=(role,text,origin,card=null)=>{
    const id=book.addMessage(role,text,card,origin);
    book.db.prepare('UPDATE chat SET sent_at=? WHERE id=?').run(now-40*60000,id);
  };
  add('user',topic+'的事，'+myQuote,'user');
  add('assistant',topic+'的防尘方案：'+companionQuote,'companion');
  add('assistant',topic+'的旧回复：'+oldClaim,'chat');
  add('assistant',topic+'：'+publicNote,'zhihu',{kind:'zhihu',mode:'search',query:topic,
    entries:[{title:publicNote,url:'https://www.zhihu.com/question/324'}]});
  add('assistant',topic+'：'+privateNote,'zhihu-private',{kind:'zhihu-private',mode:'favorites',token:'00000000-0000-4000-a000-0000000000ab'});
  for (let i=0;i<60;i++) book.addMessage('user','无关的隔离测试记录 '+i);
  assert.ok(!book.chat().some(m=>m.content.includes(myQuote)));
  const seen=[],banned=[publicNote,privateNote,hiddenTask];
  const reference=messages=>messages.filter(m=>m.role==='user' && typeof m.content==='string')
    .map(m=>{try{return JSON.parse(m.content);}catch{return null;}}).find(m=>m?.kind==='客户端提供的参考资料');
  const ask=async(text,query,final='找到了相关的文字记录。')=>{
    const calls=[];
    global.fetch=async(url,init)=>{
      assert.equal(String(url),endpoint);const messages=JSON.parse(init.body).messages;
      calls.push(messages);seen.push(messages);
      assert.ok(calls.length<=2,'at most one additional model request for a memory lookup');
      const reply=calls.length===1?{action:'read_companion_memory',query}:{action:'chat',reply:final};
      return Response.json({choices:[{message:{content:JSON.stringify(reply)}}]});
    };
    await quick('chat',{text,share:false,frame:false});
    assert.equal(calls.length,2,'use the requested lookup and return its results on the next model call');
    return {first:reference(calls[0]),memory:reference(calls[1])?.companionMemory};
  };
  const observe=(at,detail)=>{
    const id=book.db.prepare(`INSERT INTO activity(started,ended,app,title,category,source,summary)
      VALUES(?,?,?,?,?,'vision',?)`).run(at,at+1,'合成画布','隔离练习稿','学习',detail).lastInsertRowid;
    book.db.prepare('INSERT INTO activity_observation(at,activity_id,app,detail) VALUES(?,?,?,?)').run(at,id,'合成画布',detail);
  };
  const visible='图上的曲线是橘红色',beforeConsent='当时画了一道银灰色斜线';
  try {
    const {first,memory}=await ask('我们以前聊过的'+topic+'，我说底座要漆什么颜色、你又给过什么防尘建议？',topic);
    assert.ok(!JSON.stringify(first || {}).includes(myQuote),'old records must not fill every prompt by default');
    assert.ok(memory,'return found history in companionMemory');
    const quotes=JSON.stringify(memory);
    assert.ok(quotes.includes(myQuote) && quotes.includes(companionQuote),'find both user and proactive messages beyond the latest 50');
    // A model can find an old assertion, but its text cannot turn a task into a completed one.
    assert.equal(book.tasks().find(t=>t.id===task).completed,null);
    if (quotes.includes(oldClaim)) {
      const containsQuotedAssistant=value=>Boolean(value && typeof value==='object' &&
        ((value.role==='assistant' || value.origin==='chat') && Object.values(value).some(x=>typeof x==='string' && x.includes(oldClaim)) ||
        Object.values(value).some(containsQuotedAssistant)));
      assert.ok(containsQuotedAssistant(memory),'an unverified assistant statement keeps its provenance');
    }
    const receipts=book.db.prepare("SELECT count(*) n FROM chat WHERE origin='receipt'").get().n;
    const unsupported='已经帮你把「交付潮汐展台」打好卡了。';
    await ask('查一查以前关于'+topic+'的谈话，里面那句说办好了可信吗？',topic,unsupported);
    assert.notEqual(book.chat().at(-1).content,unsupported,'looking up an old assertion cannot issue a success receipt');
    assert.equal(book.db.prepare("SELECT count(*) n FROM chat WHERE origin='receipt'").get().n,receipts);
    assert.equal(book.tasks().find(t=>t.id===task).completed,null);
    const settings=await main('settings',{mode:'legacy'});
    assert.equal(settings.settings.vision.enabled,true);
    observe(Date.now()-7200000,'光谱实验（'+visualTopic+'），'+beforeConsent);
    const granted=await main('image-permission',{use:'auto',endpoint,allowed:true});
    assert.ok(granted.allowed.includes('auto'));
    await main('observe',{enabled:true,consent:true});
    const grant=book.setting('imagePermissions').autoSince;
    assert.ok(Number.isSafeInteger(grant));
    observe(Math.max(grant,Date.now()),'光谱实验（'+visualTopic+'），'+visible);
    const visual=await ask('之前做光谱实验时屏幕的文字记录记下了什么颜色？','光谱实验');
    const visualText=JSON.stringify(visual.memory || {});
    if (process.platform==='win32') assert.ok(visualText.includes(visible),'use an authorized text observation from the visual mode');
    else assert.ok(!visualText.includes(visible),'an unsupported desktop cannot enable capture');
    const exact=await ask('以前有没有关于'+visualTopic+'的观察？',visualTopic);
    const exactText=JSON.stringify(exact.memory || {});
    if (process.platform==='win32') assert.ok(exactText.includes(visible),'find an exact compound name even when the dictionary splits it into single characters');
    assert.ok(!visualText.includes(beforeConsent),'honor the timestamp when automatic observations were authorized');
    assert.ok(!exactText.includes(beforeConsent),'an exact-phrase search respects the same grant');
    await main('settings',{mode:'time'});
    const timer=await ask('以前有没有关于'+visualTopic+'的观察？',visualTopic);
    assert.ok(!JSON.stringify(timer.memory || {}).includes(visible),'timing only cannot recover previously visible screen details');
    for (const payload of seen) {
      const body=JSON.stringify(payload);
      for (const restricted of banned) assert.ok(!body.includes(restricted),'outside ordinary chat context: '+restricted);
      assert.doesNotMatch(body,/"type":"image_url"|data:image\//);
    }
    assert.equal(book.tasks().find(t=>t.id===task).completed,null);
  } finally {
    global.fetch=originalFetch;
    try {
      await main('settings',{mode:'time'});
      await main('observe',{enabled:false});
      await main('image-permission',{use:'auto',endpoint,allowed:false});
    } finally {book.close();}
  }
};
