const test=require('node:test');
const assert=require('node:assert/strict');
const {DeskWorkflow}=require('../src/desk-workflow.cjs');
const {summarizeZhihu}=require('../src/zhihu.cjs');
const {Timeline}=require('../src/timeline.cjs');

const sources={kind:'zhihu',mode:'search',query:'播音 注意事项',entries:[
  {title:'考场回忆',url:'https://www.zhihu.com/p/1',author:'甲',summary:'建议带好报名使用的身份证件。费用是去年的个人记录。'},
  {title:'考试前准备',url:'https://www.zhihu.com/p/2',author:'乙',summary:'我在考试前核对了准考证和考点地址。'},
]};
const model=request=>({key:'fixture',config:{model:'fixture',endpoint:'https://fixture.invalid'},request});
const response=points=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({points})}}]}));
const quote={id:1,quote:'报名使用的身份证件'};
const point={text:'考前核对证件，并确认考点地址。',evidence:[quote,{id:2,quote:'核对了准考证和考点地址'}]};

test('Zhihu merges advice, cites the supporting entries, and keeps original sources for follow-ups',async()=>{
  let searches=0;
  const timeline=new Timeline(':memory:');
  try {
    const workflow=new DeskWorkflow({timeline,lookup:async()=>{searches++;return sources;}});
    const result=await workflow.run({action:'zhihu',mode:'search'},{
      text:'第一次考播音，要带什么？',frame:'private-screen-fixture',
      retainSources:(content,card)=>timeline.addMessage('assistant',content,card),
      model:model(async(_,options)=>{
        const messages=JSON.parse(options.body).messages;
        const data=JSON.parse(messages.at(-1).content);
        assert.match(data.question,/要带什么/);
        assert.deepEqual(data.sources.map(s=>s.id),[1,2]);
        assert.doesNotMatch(options.body,/private-screen-fixture|image_url/);
        return response([point,point,{text:'无出处费用',evidence:[{id:1,quote:'不存在的费用'}]}]);
      })
    });
    assert.equal(result.text,point.text+' [1][2]');
    timeline.updateZhihuMessage(result.savedId,result.text,result.card);
    assert.deepEqual(timeline.chat(),[]);
    assert.deepEqual(timeline.communityCards().map(row=>row.id),[result.savedId]);
    assert.deepEqual(timeline.communityCards()[0].proposal,{...sources,digest:true});
    assert.equal(searches,1);
  } finally {timeline.close();}
});
test('missing model, invalid citations, or a dropped connection keep retrieved sources available; cancellation propagates',async()=>{
  const flow=new DeskWorkflow({lookup:async()=>sources});
  const ask={action:'zhihu',mode:'search'};
  for (const provider of [undefined,model(async()=>response([{text:'不可靠',evidence:[quote,{id:3,quote:'不在来源中'}]}])),
    model(async()=>{throw new TypeError('offline');})]) {
    const out=await flow.run(ask,{model:provider});
    assert.equal(out.card,sources);assert.doesNotMatch(out.text,/不可靠/);
  }
  const stop=new AbortController();
  const saved=[];
  await assert.rejects(flow.run(ask,{model:model(async()=>{stop.abort();return response([point]);}),
    retainSources:(_,card)=>saved.push(card),signal:stop.signal}),{name:'AbortError'});
  assert.deepEqual(saved,[sources]);
  await assert.rejects(summarizeZhihu(sources,'',null),/连接聊天模型/);
});
