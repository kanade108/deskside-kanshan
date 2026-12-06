const test=require('node:test');
const assert=require('node:assert/strict');
const {queryZhihu,runZhihu,questionURL}=require('../src/zhihu.cjs');

function runner(responses,calls=[]) {
  return async(file,args,options)=>{
    assert.ok(file.endsWith('zhihu-cli.exe'));
    assert.equal(options.shell,undefined);
    calls.push(args);
    const response=responses.shift();
    assert.ok(response,'unexpected extra request');
    return {stdout:typeof response==='string'?response:JSON.stringify({Code:0,Data:{Items:response}})};
  };
}
const q='https://www.zhihu.com/question/12345';
test('only a public question or its specific answer identifies a readable discussion',()=>{
  for (const url of [q,q+'/?from=share',q+'/answer/4892#reply']) assert.equal(questionURL(url),q);
  for (const url of ['https://zhuanlan.zhihu.com/p/12345','https://www.zhihu.com/answer/4892',q+'/log',q+'/answer/unknown']) {
    assert.equal(questionURL(url),'');
  }
});
const favorite=(title,id,summary)=>({Title:title,Url:q+'/answer/'+id,Summary:summary,Author:{Name:'作者'}});
test('public discovery offers different selectable questions without using the CLI owner profile',async()=>{
  const calls=[];
  const rows=[{Title:'文章',Url:'https://zhuanlan.zhihu.com/p/9'},...Array.from({length:8},(_,i)=>({
    Title:'公开问题 '+i,Url:q+i+'?share=1'}))];
  const run=runner([rows,rows,rows],calls);
  const first=await queryZhihu({mode:'discover'},undefined,run);
  const second=await queryZhihu({mode:'discover',excludeUrls:first.entries.map(e=>e.url)},undefined,run);
  assert.deepEqual(calls[0],['hot','--limit','20']);
  assert.equal(first.entries.length,5);
  assert.deepEqual(second.entries.map(e=>e.title),['公开问题 5','公开问题 6','公开问题 7']);
  const exhausted=await queryZhihu({mode:'discover',query:'城市',excludeUrls:rows.map(e=>e.Url)},undefined,run);
  assert.deepEqual(calls[2],['question','recommend','--query','城市','--count','20']);
  assert.deepEqual(exhausted.entries,[]);
});
test('topics use public recommendations, preserve real question and omit unrelated records',async()=>{
  const calls=[];
  const card=await queryZhihu({mode:'discuss',query:'桌面助手'},undefined,runner([[
    {Title:'外部问题',Url:'https://example.org/question/2'},
    {Title:'桌宠怎么理解日程？',Url:q+'?source=h5'},
    {Title:'第二个问题',Url:q+'6'}
  ]],calls));
  assert.deepEqual(calls,[['question','recommend','--query','桌面助手','--count','5']]);
  assert.deepEqual(card.entries.map(e=>[e.title,e.url]),[['桌宠怎么理解日程？',q]]);
  await assert.rejects(queryZhihu({mode:'discuss',query:''},undefined,runner([])),/话题/);
});
test('matching recent favorites stay local and do not request unrelated folders',async()=>{
  const calls=[],run=runner([[favorite('播音听辨报分经验',1,'关于机考'),
    favorite('其他人的日常',2,'与主题无关'),favorite('重复',1,'播音听辨')]],calls);
  const card=await queryZhihu({mode:'favorites',query:'播音听辨'},undefined,run);
  assert.deepEqual(calls,[['me','favorites','recent','--limit','20']]);
  assert.equal(card.entries.length,1);
  assert.equal(card.entries[0].author,'作者');assert.match(card.scope,/最近 3 条公开收藏/);
  assert.doesNotMatch(JSON.stringify(card),/其他人的日常/);
});
test('on miss, only relevant public folders are read, with exact int64 IDs and an honest scope',async()=>{
  const calls=[],lists='{"Code":0,"Data":{"Items":[{"UrlToken":932248998731214563,"Title":"播音","IsPublic":true},'+
    '{"UrlToken":2,"Title":"播音听辨私密","IsPublic":false},{"UrlToken":3,"Title":"宠物","IsPublic":true}]}}';
  const run=runner([[],lists,[favorite('听辨读题方法',7,'审题实例'),favorite('高考押题',8,'真题解析')]],calls);
  const card=await queryZhihu({mode:'favorites',query:'播音 听辨'},undefined,run);
  assert.deepEqual(calls[2],['me','favorites','items','--url-token','932248998731214563','--limit','50']);
  assert.equal(calls.length,3);assert.match(card.scope,/播音.*2 条/);
  assert.deepEqual(card.entries.map(e=>e.title),['听辨读题方法']);
});
test('recent favorites browse, empty folders, wrong accounts and abort have distinct results',async()=>{
  const recent=await queryZhihu({mode:'favorites'},undefined,runner([[favorite('刚收藏的',1,'摘要')]]));
  assert.equal(recent.entries[0].title,'刚收藏的');
  const empty=await queryZhihu({mode:'favorites',query:'湖泊研究'},undefined,runner([[],[{Title:'旅行',IsPublic:true,UrlToken:1}]]));
  assert.deepEqual(empty.entries,[]);assert.match(empty.scope,/最近 0 条公开收藏/);
  await assert.rejects(queryZhihu({mode:'favorites',query:'私有数据'},undefined,runner(['{"Code":20001}'])),/授权/);
  await assert.rejects(queryZhihu({mode:'favorites'},AbortSignal.abort(),runner([])),{name:'AbortError'});
});
test('typed CLI endpoints can read non-list envelopes without rounding large identifiers',async()=>{
  const data=await runZhihu(['me','content','--url',q+'/answer/123'],undefined,
    runner(['{"Code":0,"Data":{"Body":"短文","ContentToken":1234567890123456789}}']));
  assert.deepEqual(data,{Body:'短文',ContentToken:'1234567890123456789'});
});
