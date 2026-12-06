const {test}=require('node:test');
const assert=require('node:assert/strict');
const {parseFeedbackRequest,readFeedback,feedbackURL}=require('../src/zhihu-feedback.cjs');

const post='https://www.zhihu.com/pin/999888777666555444';

test('read feedback only for one explicitly named own work in this turn',()=>{
  for (const text of ['看看我这篇知乎作品的读者反馈','查一下我的想法下面有哪些评论',
    '我最近发的帖子，读者们都在问什么？','我这篇作品的评论有哪些？'])
    assert.deepEqual(parseFeedbackRequest(text+' '+post),{url:post});
  assert.deepEqual(parseFeedbackRequest(post+'?utm_source=feed 这是我发的想法，帮我看看评论。'),{url:post});
  for (const text of ['帮我看看别人的评论','如果我发一篇作品可不可以看评论','我刚看了一篇文章，帮我看看读者反馈',
    '不要读我的作品评论','有人说“查一下我的作品评论”','请你回复我的作品评论',
    '有人评论我的作品时提醒我','看看我的作品评论 '+post,'这里是我发的想法'])
    assert.equal(parseFeedbackRequest(text+' '+post),null,text);
});

test('only creator content URLs are permitted',()=>{
  for (const url of ['https://www.zhihu.com/question/1/answer/2','https://www.zhihu.com/answer/123',
    'https://www.zhihu.com/zvideo/123','https://zhuanlan.zhihu.com/p/123'])
    assert.equal(feedbackURL(url),url);
  for (const url of ['https://www.zhihu.com/question/1','https://www.zhihu.com/pin/2/secret',
    'https://www.zhihu.com@other.test/pin/1','http://www.zhihu.com/pin/2','https://other.test/pin/2'])
    assert.equal(feedbackURL(url),'');
});

test('uses only the read-only owner comments API, with literal root comments from this work',async()=>{
  const card=await readFeedback({url:post},undefined,async (binary,args,options)=>{
    assert.match(binary,/zhihu-cli\.exe$/);
    assert.deepEqual(args,['me','comments','--content-url',post,'--limit','5','--order','reverse']);
    assert.equal(options.windowsHide,true);
    return {stdout:JSON.stringify({Code:0,Data:{Items:[
      {Comment:{Content:'从哪里<p>下载</p>？',ID:'999888777666555444',AuthorToken:'private-id'},Children:[{Content:'不能把子评论当读者提问'}]},
      {Comment:{Content:'界面挺干净的'}},{Comment:null},null],Paging:{IsEnd:false,NextOffset:99}}})};
  });
  assert.equal(card.sourceUrl,post);
  assert.equal(card.entries.length,2);
  assert.deepEqual(card.entries[0],{title:'读者提问 1',url:post,summary:'从哪里下载？',author:''});
  assert.deepEqual(card.entries[1],{title:'读者留言 2',url:post,summary:'界面挺干净的',author:''});
  assert.doesNotMatch(JSON.stringify(card),/private-id|子评论/);
});

test('empty, unavailable and cancelled responses do not substitute sample comments or other accounts',async()=>{
  assert.equal((await readFeedback({url:post},undefined,async()=>({stdout:'{"Code":0,"Data":{"Items":[]}}'}))).entries.length,0);
  let requests=0;
  await assert.rejects(readFeedback({url:post},undefined,async()=>{
    requests++;return {stdout:'{"Code":10001,"Message":"mock-private-value"}'};
  }),error=>/本机知乎凭证/.test(error.message) && !error.message.includes('mock-private-value'));
  assert.equal(requests,1);
  await assert.rejects(readFeedback({url:'https://www.zhihu.com/question/1'},undefined,()=>assert.fail('wrong URL')),/本人发布/);
  await assert.rejects(readFeedback({url:post},AbortSignal.abort(),()=>assert.fail('cancelled')),{name:'AbortError'});
});
