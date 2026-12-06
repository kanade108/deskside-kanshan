const test=require('node:test');
const assert=require('node:assert/strict');
const {Timeline}=require('../src/timeline.cjs');
const {discussZhihu}=require('../src/zhihu-discussion.cjs');
const {exampleAnswers,exampleQuestion}=require('../src/zhihu-example.cjs');

const row={id:4,proposal:exampleAnswers()};
const reply={paragraphs:[{text:'一位答主把讨论限定在免费网页版的文本提问。',refs:['2.1']}],gap:'',
  questions:['换成频繁看图提问，这些经历还适用吗？']};
function model(respond) {
  return {config:{endpoint:'https://fixture.invalid',model:'fixture'},key:'fixture',
    request:async(_,options)=>Response.json({choices:[{message:{content:JSON.stringify(await respond(JSON.parse(options.body)))}}]})};
}

test('discussion responds to the specific opinion, persists with its source, and uses that context on a followup',async t=>{
  const db=new Timeline(':memory:');
  t.after(()=>db.close());
  const id=db.addMessage('assistant','问题',exampleQuestion());
  const answers=db.addMessage('assistant','回答摘录',{...row.proposal,discussionId:id});
  db.addMessage('user','不应该跟着发送的无关聊天');
  const opinion='对我来说，能连续提问比能画图要紧。';
  const result=await discussZhihu(db.answersForQuestion(id),'opinion',opinion,model(payload=>{
    const data=JSON.parse(payload.messages.at(-1).content);
    assert.equal(data.text,opinion);
    assert.equal(data.mode,'opinion');
    assert.equal(data.sampleDate,row.proposal.sampleDate);
    assert.equal(data.sources.length,3);
    assert.doesNotMatch(JSON.stringify(data),/不应该跟着发送/);
    return reply;
  }));
  assert.match(result.reply,/\[2\]/);
  db.saveDiscussionTurn(answers,result);
  assert.deepEqual(db.communityCards()[0].discussion,[result]);
  assert.deepEqual(db.answersForQuestion(id).discussion,[result]);
  assert.deepEqual(db.withDiscussion(db.letter(id)).discussion,[]);
  assert.ok(!JSON.stringify(db.chat()).includes(opinion),'opinions should stay in the discussion, outside ordinary prompts');
  const follow=result.questions[0];
  const next=await discussZhihu(db.answersForQuestion(id),'followup',follow,model(payload=>{
    const data=JSON.parse(payload.messages.at(-1).content);
    assert.equal(data.history[0].text,opinion);
    assert.equal(data.text,follow);
    return {paragraphs:[],gap:'材料没有提供图片提问的对照体验。',questions:[follow,'如果只做文字学习，该怎样试用？']};
  }));
  assert.deepEqual(next.questions,['如果只做文字学习，该怎样试用？']);
  assert.match(next.reply,/没有提供图片提问/);
  db.db.prepare('DELETE FROM chat WHERE id=?').run(answers);
  assert.equal(db.db.prepare('SELECT COUNT(*) n FROM zhihu_discussion_turn').get().n,0);
});

test('discussion repairs untraceable output once, refuses private or title-only evidence, and preserves cancellation',async()=>{
  let attempts=0;
  const out=await discussZhihu(row,'summary','',model(payload=>{
    if (++attempts===1) return {...reply,paragraphs:[{text:'无依据',refs:['999.1']}]};
    assert.equal(payload.messages.length,3);
    return reply;
  }));
  assert.equal(attempts,2);
  assert.equal(out.mode,'summary');
  let tries=0;
  const partial=await discussZhihu(row,'summary','',model(()=>{
    if (++tries===2) throw new TypeError('disconnect during repair');
    return {...reply,questions:[]};
  }));
  assert.match(partial.reply,/\[2\]/);
  assert.deepEqual(partial.questions,[]);
  const bad=model(()=>({...reply,paragraphs:[{text:'未核实',refs:['99.7']}]}));
  await assert.rejects(discussZhihu(row,'summary','',bad),/核对/);
  const unused=model(()=>assert.fail('unreadable data must stay local'));
  await assert.rejects(discussZhihu(row,'opinion','',unused),/写下/);
  await assert.rejects(discussZhihu({proposal:{kind:'zhihu-private'}},'summary','',unused),/公开/);
  await assert.rejects(discussZhihu({proposal:{...row.proposal,entries:[]}},'summary','',unused),/缺少/);
  await assert.rejects(discussZhihu(row,'opinion','我的看法',null),/模型接口/);
  const controller=new AbortController();
  await assert.rejects(discussZhihu(row,'summary','',model(()=>{controller.abort();return reply;}),controller.signal),{name:'AbortError'});
});
