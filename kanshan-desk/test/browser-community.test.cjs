const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function browser({host='pages.example',legacy=[],lookup} = {}) {
  const store = new Map([['kanshan.web.journal.v1',JSON.stringify({notes:legacy})]]);
  const opened = [];
  const context = vm.createContext({
    URL, AbortController, setTimeout, clearTimeout, Intl,
    location:new URL((host === 'localhost' ? 'http://' : 'https://')+host+'/'),
    navigator:{}, document:{addEventListener(){}}, addEventListener(){},
    open:url => opened.push(url),
    localStorage:{getItem:key => store.get(key) ?? null,setItem:(key,value) => store.set(key,value)},
    fetch:async (url,options) => {
      assert.equal(url,'/api/zhihu/query');
      return {ok:true,headers:new Headers({'Content-Type':'application/json'}),json:() => lookup(JSON.parse(options.body))};
    },
  });
  context.window = context;
  for (const file of ['../src/zhihu-discussion.cjs','../../kanshan-showcase/example.js','../../kanshan-showcase/browser-community.js']) {
    vm.runInContext(fs.readFileSync(path.resolve(__dirname,file),'utf8'),context,{filename:file});
  }
  return {context,action:context.webCommunity.action,store,opened};
}

test('public site opens a dated question and three linked answers; discussions stay scoped to the source',async () => {
  const noteUrl='https://www.zhihu.com/question/222';
  const {context,action,store,opened} = browser({legacy:[{kind:'zhihu-source',url:noteUrl,title:'一条收藏',text:'仅本地的私密笔记'}]});
  const question = await action('zhihu-community-query',{mode:'example'});
  const answers = await action('zhihu-question-answers',{id:question.id});
  assert.equal(answers.proposal.discussionId,question.id);
  assert.equal(answers.proposal.entries.length,3);
  assert.equal(answers.proposal.sampleDate,'2026-12-06');
  assert.equal((await action('zhihu-community-query',{mode:'example'})).id,question.id);
  await assert.rejects(action('zhihu-discussion-turn',{id:answers.id,mode:'summary'}),/连接聊天模型/);
  context.webCompanion={
    hasModel:() => true,
    ask:async (messages,{purpose}) => {
      assert.equal(purpose,'知乎讨论');
      assert.ok(!JSON.stringify(messages).includes('仅本地的私密笔记'));
      assert.match(messages.at(-1).content,/比较条件/);
      return '{"paragraphs":[{"text":"要先约定使用场景。","refs":["1.1"]}],"gap":"","questions":["两者的免费额度如何影响选择？"]}';
    },
  };
  const result=await action('zhihu-discussion-turn',{id:answers.id,mode:'opinion',text:'我会先约定比较条件。'});
  assert.match(result.discussion[0].reply,/\[1\]/);
  assert.match(result.discussion[0].questions[0],/免费额度/);
  assert.equal((await action('zhihu-community-history',{}))[0].discussion.length,1);
  await assert.rejects(action('zhihu-community-query',{mode:'search',query:'未缓存话题'}),/原站/);
  const choices=await action('zhihu-community-query',{mode:'discover',query:'收藏'});
  assert.equal(choices.proposal.entries[0].url,noteUrl);
  assert.match(choices.proposal.sourceDescription,/收藏/);
  assert.equal(JSON.parse(store.get('kanshan.web.community.v1')).notes[0].text,'仅本地的私密笔记');
  await action('zhihu-source',{url:noteUrl});
  assert.deepEqual(opened,[noteUrl]);
  await assert.rejects(action('zhihu-source',{url:'https://www.zhihu.com.attacker.example/q'}),/原文链接/);
});

test('local public queries retain the requested question and filter unrelated answers and external links',async () => {
  const q='https://www.zhihu.com/question/111';
  const {action} = browser({host:'localhost',lookup:body => {
    if (body.mode==='search') return {entries:[{title:'问题',url:q}]};
    assert.equal(body.url,q);
    return {entries:[
      {title:'答主甲',summary:'公开摘录。',url:q+'/answer/1111'},
      {title:'不相干',url:'https://www.zhihu.com/question/333/answer/3333'},
      {title:'其他网站',url:'https://example.com/'},
    ]};
  }});
  const results=await action('zhihu-community-query',{mode:'search',query:'话题'});
  const chosen=await action('zhihu-choose-question',{id:results.id,url:q});
  await assert.rejects(action('zhihu-choose-question',{id:results.id,url:'https://www.zhihu.com/question/999'}));
  const answers=await action('zhihu-question-answers',{id:chosen.id});
  assert.equal(answers.proposal.entries.length,1);
  assert.equal(answers.proposal.entries[0].url,q+'/answer/1111');
});
