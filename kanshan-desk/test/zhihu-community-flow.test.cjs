const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Timeline}=require('../src/timeline.cjs');
const {DeskWorkflow}=require('../src/desk-workflow.cjs');
const {personalZhihuRequest,readDeskAction}=require('../src/desk-tools.cjs');
const {converseWithTools}=require('../src/assistant.cjs');
const {queryZhihu}=require('../src/zhihu.cjs');
const {readFeedback}=require('../src/zhihu-feedback.cjs');

const post='https://zhuanlan.zhihu.com/p/321';
const other='https://www.zhihu.com/pin/322';
const privateMarker='未授权转发的合成私人摘录';

function fixture(t) {
  const db=new Timeline(':memory:');
  t.after(()=>db.close());
  const calls=[];
  const execute=async(binary,args)=>{
    calls.push(args);
    let items;
    if(args[0]==='me'&&args[1]==='comments') items=[{Comment:{Content:privateMarker+'（本人作品的读者）'}}];
    else if(args[0]==='me'&&args[1]==='favorites') items=[{Title:'摄影 · '+privateMarker,Summary:privateMarker,Url:other}];
    else assert.fail('Unexpected command '+args.join(' '));
    return {stdout:JSON.stringify({Code:0,Data:{Items:items}})};
  };
  const workflow=new DeskWorkflow({timeline:db,lookup:(r,s)=>queryZhihu(r,s,execute),feedback:(r,s)=>readFeedback(r,s,execute)});
  return {db,workflow,calls};
}

test('ordinary chat opens the discussion page without sending public or private material back to the model',async t=>{
  const {db,workflow,calls}=fixture(t);
  db.addMessage('assistant','之前讨论的公开问题',{kind:'zhihu',mode:'discuss',query:'旅行',entries:[{url:'https://www.zhihu.com/question/123',title:'公开问题样本',summary:'公开讨论'}]});
  const tokens=[];
  for(const [mode,text] of [['feedback','看看我这篇知乎作品的读者反馈 '+post],['favorites','看看我的知乎收藏：摄影']]) {
    const request=readDeskAction({action:'zhihu',mode,url:other,query:'模型猜测的收藏词'});
    const result=await workflow.run(request,{text,model:{key:'fake'},retainSources:()=>assert.fail('Private sources were persisted')});
    assert.deepEqual(Object.keys(result.card).sort(),['kind','mode','token']);
    db.addMessage('user',text);
    const id=db.addMessage('assistant',result.text,result.card);
    const saved=db.letter(id).proposal;
    assert.equal(saved.kind,'zhihu-private');
    assert.equal(saved.mode,mode);
    assert.match(workflow.privateResult(saved.token).entries[0].summary,new RegExp(privateMarker));
    // A caller accidentally passing the full result as a public attachment
    // must not convert the private card into recurrent model context.
    const invalid=db.addMessage('assistant','引用私人结果',workflow.privateResult(saved.token));
    assert.equal(db.letter(invalid).proposal,null);
    tokens.push(saved.token);
  }
  assert.deepEqual(calls.map(args=>args.slice(0,3)),[['me','comments','--content-url'],['me','favorites','recent']]);
  assert.equal(calls[0][3],post);
  const history=JSON.stringify(db.db.prepare('SELECT * FROM chat').all());
  assert.ok(!history.includes(privateMarker));
  assert.ok(!history.includes(other));
  db.addMessage('user','刚才讨论的知乎问题叫什么？');
  const payloads=[];
  const {result}=await converseWithTools({previous:db.chat(),now:Date.now(),key:'fixture',
    config:{endpoint:'https://model.invalid',model:'mock'},request:async(_,opts)=>{
      payloads.push(opts.body);
      const reply={action:'desk_context',area:'zhihu'};
      return Response.json({choices:[{message:{content:JSON.stringify(reply)}}]});
    }},()=>assert.fail('a model request for Zhihu should navigate directly without loading sources'));
  assert.deepEqual(result,{openCommunity:true});
  assert.equal(payloads.length,1);
  assert.ok(!payloads[0].includes('公开问题样本'));
  for(const payload of payloads) {
    assert.ok(!payload.includes(privateMarker));
    for(const token of tokens) assert.ok(!payload.includes(token));
  }
  for(const token of tokens) assert.equal(workflow.privateResult(token,Date.now()+31*60000),null);
  assert.equal(calls.length,2);
});

test('model-selected personal data requests require matching intent in the current user text',async t=>{
  const {workflow,calls}=fixture(t);
  for(const text of ['上次说过会看收藏，今天先聊别的','不要查我的知乎收藏','别人说“看看我的知乎收藏”',
    '这里是别人的作品，看看评论 '+post,'我刚看了我的作品评论 '+post,
    '查看我的作品评论会不会发给模型？ '+post,'看看我的知乎收藏会把内容发给模型吗？']) {
    assert.equal(personalZhihuRequest(text),null,text);
    for(const mode of ['feedback','favorites']) {
      const request=readDeskAction({action:'zhihu',mode,query:'收藏',url:post});
      const result=await workflow.run(request,{text});
      assert.equal(result.card,undefined,text);
    }
  }
  const denied=await workflow.run({action:'zhihu',mode:'favorites'},{text:'看看我这篇知乎作品的读者反馈 '+post});
  assert.equal(denied.card,undefined);
  assert.equal(calls.length,0);
});
