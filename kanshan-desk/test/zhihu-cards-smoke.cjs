const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {app,BrowserWindow} = require('electron');
const {exampleQuestion,exampleAnswers} = require('../src/zhihu-example.cjs');

// Private previews live in the dedicated community view and require an explicit click.

async function exercisePrivacy() {
  const check=(ok,why)=>{if(!ok) throw new Error(why);};
  const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
  const wait=async(predicate,why)=>{
    for(let i=0;i<60;i++){if(predicate())return;await tick();}
    throw new Error(why);
  };
  const box=document.createElement('div');document.body.append(box);
  const privateRow={id:242,role:'assistant',content:'个人资料已就绪',proposal:{kind:'zhihu-private',mode:'favorites',token:'synthetic'}};
  const privateTitle='合成收藏标题', privateText='仅用于验收的个人摘录';
  let result={scope:'合成测试的公开收藏夹',entries:[{title:privateTitle,summary:privateText,author:'甲',url:'https://www.zhihu.com/question/321'}],expiresAt:Date.now()+60000};
  window.previewResult=()=>result;
  showPrivateZhihu(box,privateRow);
  const panel=box.querySelector('details'), toggle=()=>panel.querySelector('summary').click();
  const calls=name=>window.calls.filter(call=>call.name===name);
  const hasPrivate=()=>box.textContent.includes(privateTitle) || box.textContent.includes(privateText);
  check(!panel.open && !hasPrivate() && !calls('zhihu-private-preview').length,'sealed favorites must not fetch or render any contents');
  toggle();
  await wait(()=>box.textContent.includes(privateText),'opening the private card did not reveal the fixture');
  const view=calls('zhihu-private-preview')[0]?.data;
  check(view.id===privateRow.id && !!view.viewId,'private preview must belong to its own card and view');
  toggle();
  await wait(()=>!panel.open && !hasPrivate() && calls('zhihu-private-close').length===1,'collapsing left private contents or authorization behind');
  check(calls('zhihu-private-close')[0].data.viewId===view.viewId,'the same private view must be released');

  toggle();await wait(hasPrivate,'second private preview did not open');
  window.lockPrivate();
  check(!panel.open && !hasPrivate(),'lock signal did not erase the private contents');
  await tick();
  let release;
  window.previewResult=()=>new Promise(resolve=>{release=resolve;});
  toggle();await wait(()=>!!release,'pending private request did not start');
  window.lockPrivate();release(result);await tick();
  check(!panel.open && !hasPrivate(),'late private response leaked after the window was locked');
  let reject;
  window.previewResult=()=>new Promise((_,fail)=>{reject=fail;});
  toggle();await wait(()=>!!reject,'pending private rejection did not start');
  window.lockPrivate();reject(new Error('已失效的私人结果错误'));await tick();
  check(!panel.open && !panel.textContent.includes('已失效的私人结果错误'),'a stale error repopulated a locked private preview');

  result=null;window.previewResult=()=>result;
  toggle();await wait(()=>panel.textContent.includes('临时结果已过期'),'expired disclosure did not explain its state');
  check(!hasPrivate() && !panel.querySelector('button') && panel.querySelectorAll('div p').length===1,
    'expired card should only show the clearance notice');
  toggle();await tick();
}

async function exerciseJournal(question,answers) {
  const check=(condition,reason)=>{if (!condition) throw new Error(reason);};
  const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
  const clicked=(node,text)=>[...node.querySelectorAll('button')].find(item=>item.textContent===text).click();
  const card=id=>document.querySelector('#communityCards [data-message-id="'+id+'"]');
  const questionRow={id:310,role:'assistant',content:'一个问题',sent_at:Date.now(),proposal:question};
  const discoverRow={id:309,role:'assistant',content:'可以聊的问题',sent_at:Date.now(),proposal:{
    kind:'zhihu',mode:'discover',query:'',entries:[question.entries[0],{title:'另一条问题',url:'https://www.zhihu.com/question/386',summary:''}]}};
  const answersRow={id:311,role:'assistant',content:'三条答主摘录',sent_at:Date.now(),proposal:{...answers,discussionId:310}};
  const searchRow={...answersRow,id:312,proposal:{kind:'zhihu',mode:'search',query:'旅行',entries:[
    {...answers.entries[0],questionUrl:question.entries[0].url},
    {title:'旅行随笔',url:'https://zhuanlan.zhihu.com/p/123456',summary:'北方山地的旅行手记。'}
  ]}};
  const history=[], requests=[];
  let storedRows=[];
  let failOnce=true,release,rejectTurn,holdSearch=false,finishSearch;
  window.kanshan.action=async(name,data)=>{
    requests.push({name,data});
    if (name==='zhihu-community-history') return storedRows;
    if (name==='zhihu-community-query') {
      if (data.mode==='search') {
        if (holdSearch) await new Promise(resolve=>{finishSearch=resolve;});
        return {...searchRow,proposal:{...searchRow.proposal,query:data.query}};
      }
      return discoverRow;
    }
    if (name==='zhihu-choose-question') return questionRow;
    if (name==='zhihu-question-answers') return answersRow;
    if (name==='zhihu-source') return;
    if (name==='zhihu-discussion-cancel') {rejectTurn(new Error('aborted'));return;}
    check(name==='zhihu-discussion-turn','unexpected desktop action: '+name);
    if (failOnce) {failOnce=false;throw new Error('请先连接聊天模型。');}
    await new Promise((resolve,reject)=>{release=resolve;rejectTurn=reject;});
    history.push({mode:data.mode,text:data.text,reply:'可以留意使用的频率。[2]',questions:['低频使用时还值得买吗？']});
    return {...answersRow,discussion:history.slice()};
  };
  await desktopCommunity.load();
  const switchQuestion=document.getElementById('communitySwitch'),form=document.getElementById('communityForm');
  const topic=document.getElementById('communityTopic'),historyPicker=document.getElementById('communityHistory');
  const chooseHistory=value=>{historyPicker.value=value;historyPicker.dispatchEvent(new Event('change'));};
  switchQuestion.click();await tick();
  check(requests.at(-1).data.mode==='discover' && requests.at(-1).data.query==='','discovery should accept an empty topic');
  clicked(card(309),'再找一批');await tick();
  check(requests.at(-1).data.excludeUrls.includes(discoverRow.proposal.entries[1].url),'discover requested the same set again');
  clicked(card(309),question.entries[0].title);await tick();
  check(requests.find(item=>item.name==='zhihu-choose-question')?.data.url===question.entries[0].url &&
    requests.at(-1).name==='zhihu-question-answers' && requests.at(-1).data.sourcesOnly,
    'selecting a proposal must open the selected question');
  check(document.getElementById('communityTitle').textContent===question.entries[0].title && !card(309) && !card(310),
    'the selected question and its sources should replace the discovery screen');
  const opinion=card(311).querySelector('textarea');opinion.value='我先比较使用频率';
  opinion.dispatchEvent(new Event('input'));
  clicked(card(311),'让看山点评');await tick();
  check(requests.at(-1).data.mode==='opinion' && requests.at(-1).data.text===opinion.value,'opinion not sent for review');
  check(card(311).textContent.includes('连接聊天模型') && opinion.value,'model error swallowed or original stance lost');
  clicked(card(311),'重试');await tick();
  check(card(311).innerText.includes('正在对照'),'missing in-place loading state');
  release();await tick();
  check(card(311).innerText.includes('我先比较使用频率'),'opinion missing from discussion');
  const citation=card(311).querySelector('.zhihu-citation');citation.click();
  check(requests.at(-1).data.url===answers.entries[1].url,'wrong answer linked from review');
  clicked(card(311),'低频使用时还值得买吗？');await tick();
  check(requests.at(-1).data.mode==='followup' && requests.at(-1).data.id===311,'followup lost its source or mode');
  release();await tick();
  const input=card(311).querySelector('textarea');
  input.value='这一条适合我吗？';input.dispatchEvent(new Event('input'));
  storedRows=[{...answersRow,discussion:[...history]},questionRow,discoverRow];
  await desktopCommunity.update({communityRevision:1});
  check(card(311).contains(input) && input.value==='这一条适合我吗？' && card(311).innerText.includes('我先比较使用频率'),
    'unrelated journal broadcast deleted draft or thread');
  check(form.closest('.top') && switchQuestion.closest('.top') && historyPicker.closest('.top'),'reader navigation is not in the persistent toolbar');
  chooseHistory('home');
  check(!card(311) && !document.getElementById('communityStart').hidden,'new topic should show the start page without old panels');
  chooseHistory('311');
  check(card(311).contains(input) && input.value==='这一条适合我吗？','history navigation lost the unsent draft');
  topic.value='旅行';form.requestSubmit();await tick();
  check(requests.at(-1).data.mode==='search' && card(312),'pressing Enter in a running discussion should search');
  const resultInput=card(312).querySelector('textarea');
  resultInput.value='从整组来源中找到一点线索';resultInput.dispatchEvent(new Event('input'));
  check(card(312).querySelectorAll('button[aria-label^="聊这个问题"]').length===1,'articles must keep only the original link');
  clicked(card(312),'聊这个问题');await tick();
  check(card(311) && requests.findLast(item=>item.name==='zhihu-choose-question').data.url===searchRow.proposal.entries[0].url,'search chose an unrelated question');
  check(document.getElementById('communityReturn').textContent.includes('返回搜索结果'),'the original search was lost');
  document.getElementById('communityReturn').click();
  check(card(312).contains(resultInput) && resultInput.value==='从整组来源中找到一点线索','returning from one question replaced the search draft');
  document.getElementById('communityReturn').click();
  check(card(311).contains(input) && input.value==='这一条适合我吗？','search prevented returning to a discussion draft');
  switchQuestion.click();await tick();
  check(card(309),'switching from a reader should open selectable questions in one click');
  chooseHistory('311');
  holdSearch=true;topic.value='晚到的搜索';form.querySelector('button').click();await tick();
  const before=requests.length;
  topic.value='又一项搜索';form.requestSubmit();form.requestSubmit();await tick();
  check(requests.length===before,'more than one public query was sent concurrently');
  chooseHistory('311');finishSearch();await tick();
  check(requests.length===before && card(311).contains(input) && input.value==='这一条适合我吗？','an outdated search replaced the selected history or draft');
  holdSearch=true;topic.value='先找甲';form.requestSubmit();await tick();
  topic.value='再找乙';form.requestSubmit();form.requestSubmit();holdSearch=false;finishSearch();await tick();
  check(requests.filter(item=>item.data?.query==='再找乙').length===1 && document.getElementById('communityTitle').textContent==='再找乙','the most recent search did not run exactly once');
  document.getElementById('communityReturn').click();
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));await tick();
  check(requests.at(-1).data.text===input.value,'freeform followup was lost');
  clicked(card(311),'取消');await tick();
  check(input.value==='这一条适合我吗？' && card(311).innerText.includes('已取消'),'cancel lost draft or status');
  clicked(card(311),'重试');await tick();
  release();await tick();check(input.value==='','sent followup remained in composer');
  clicked(card(311),'请看山总结');await tick();
  check(requests.at(-1).data.mode==='summary','summary routed to another conversation');
  switchQuestion.click();await tick();
  release();await tick();check(card(309),'the previous question stole focus when its summary arrived');
  document.getElementById('communityReturn').click();
  check(card(311).innerText.includes('看山总结'),'a summary that finished in the background was lost');
  storedRows=[{...answersRow,discussion:[...history,{mode:'followup',text:'展开说说',reply:'一段用于检查长讨论布局的摘录。\n'.repeat(95),questions:[]}]},questionRow,discoverRow];
  await desktopCommunity.update({communityRevision:2});
}

async function verifyZhihuCards() {
  const shell=path.join(app.getPath('temp'),'kanshan-zhihu-card-'+randomUUID()+'.html');
  const win = new BrowserWindow({show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true}});
  try {
    // A local document supplies the same secure origin for Web Crypto as the shipped chat window.
    await fs.writeFile(shell,'<!doctype html><meta charset="utf-8"><body></body>');
    await win.loadFile(shell);
    await win.webContents.executeJavaScript(`window.calls=[];window.kanshan={onClosePrivate(fn){window.lockPrivate=fn;},async action(name,data) {
      window.calls.push({name,data});if(name==='zhihu-summarize')return new Promise((_,reject)=>window.rejectSummary=reject);
      if(name==='zhihu-private-preview')return window.previewResult();
    }}; void 0`);
    await win.webContents.executeJavaScript(await fs.readFile(path.join(__dirname,'../ui/shared.js'),'utf8'));
    await win.webContents.executeJavaScript('('+exercisePrivacy.toString()+')()');
    const documentHtml=await fs.readFile(path.join(__dirname,'../ui/index.html'),'utf8');
    await win.webContents.executeJavaScript(`
      const journalDom=new DOMParser().parseFromString(${JSON.stringify(documentHtml)},'text/html');
      const journalScroller=document.createElement('div');
      journalScroller.className='scroll';
      journalScroller.style.minHeight='0';
      journalScroller.append(journalDom.getElementById('community'));
      document.body.style.cssText='display:flex;flex-direction:column;height:100vh';
      document.body.replaceChildren(journalDom.querySelector('.top'),journalScroller);
      document.getElementById('community').hidden=false;
      document.getElementById('communityAuth').hidden=false;
      document.getElementById('quick').hidden=true;
      window.route='community';void 0`);
    await win.webContents.executeJavaScript(await fs.readFile(path.join(__dirname,'../ui/desktop-community.js'),'utf8'));
    await win.webContents.executeJavaScript('('+exerciseJournal.toString()+')('+JSON.stringify(exampleQuestion())+','+JSON.stringify(exampleAnswers())+')');
    for (const name of ['desk.css','desktop-community.css']) await win.webContents.insertCSS(await fs.readFile(path.join(__dirname,'../ui',name),'utf8'));
    for (const width of [1130,550]) {
      win.setContentSize(width,760);
      const layout=await win.webContents.executeJavaScript("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{const a=document.querySelector('.community-source').getBoundingClientRect(),b=document.querySelector('.community-chat').getBoundingClientRect(),composer=document.querySelector('.community-composer').getBoundingClientRect(),transcript=document.querySelector('.community-transcript');resolve([b.left>=a.right-1,b.top>=a.bottom-1,document.querySelector('.community-view').scrollWidth<=document.querySelector('.community-view').clientWidth+1,Math.abs(a.bottom-b.bottom)<2 && b.bottom<=innerHeight && b.bottom-composer.bottom<45,transcript.scrollHeight>transcript.clientHeight]);})))");
      if (!layout[width>700?0:1] || !layout[2] || !layout[4] || (width>700 && !layout[3])) throw new Error('Wrong community layout at '+width+': '+layout);
    }
  } finally {win.destroy();await fs.rm(shell,{force:true});}
}
module.exports = {verifyZhihuCards};
