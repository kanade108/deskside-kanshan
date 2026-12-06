// Runs the production HTML entry points and their event handlers without
// Electron or a user profile. The small DOM only implements the controls used
// by these flows; this is a wiring test, not a layout or permissions test.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ui = path.join(__dirname,'../ui');
const tick = () => new Promise(resolve => setImmediate(resolve));

class Control extends EventTarget {
  constructor(tag) {
    super(); this.tag = tag; this.children = []; this.dataset = {}; this.textContent = ''; this.value = '';
    this.classList = {toggle(){}};
  }
  append(...nodes) {
    for (const node of nodes) {node.parent = this; this.children.push(node);}
  }
  insertBefore(node,ref) {
    node.remove(); node.parent = this;
    this.children.splice(ref ? this.children.indexOf(ref) : this.children.length,0,node);
  }
  closest() { return null; }
  querySelector() { return null; }
  getBoundingClientRect() { return {top:0,bottom:0}; }
  replaceChildren(...nodes) {for (const c of this.children) c.parent = null; this.children = []; this.append(...nodes);}
  remove() {if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null;}
  get isConnected() {return this.tag === 'body' || !!this.parent?.isConnected;}
  setAttribute(name,value) {this[name] = value;}
  focus() {}
  scrollIntoView() {this.scrolled=true;}
  click() {if (this.disabled) return; this.onclick?.(); this.dispatchEvent(new Event('click'));}
  showModal() {this.open = true;}
  close() {this.open = false; this.dispatchEvent(new Event('close'));}
  *all() {for (const child of this.children) {yield child; yield* child.all();}}
}
function screen(file,{handle,clock}={}) {
  const html = fs.readFileSync(path.join(ui,file),'utf8');
  const document = new EventTarget(); const body = new Control('body');
  Object.assign(document,{body,createElement:tag=>new Control(tag)});
  for (const match of html.matchAll(/<([\w-]+)\b([^>]*?)>/g)) {
    const attrs = match[2]; if (!/\b(?:id|class|data-route|data-footprint)="/.test(attrs)) continue;
    const node = new Control(match[1]);
    for (const [,k,v] of attrs.matchAll(/([\w-]+)="([^"]*)"/g)) {
      if (k.startsWith('data-')) node.dataset[k.slice(5)] = v; else node[k === 'class' ? 'className' : k] = v;
    }
    body.append(node);
  }
  document.getElementById = id => [...body.all()].find(n => n.id === id) || null;
  document.querySelectorAll = q => [...body.all()].filter(n =>
    q.includes('[data-route]') ? n.dataset.route : q === '[data-footprint]' ? n.dataset.footprint :
      q.startsWith('.') ? (n.className || '').split(' ').includes(q.slice(1)) : false);
  document.querySelector = q => document.querySelectorAll(q)[0] || null;
  const window = new EventTarget(), calls = [];
  const image = 'data:image/jpeg;base64,/9j/2Q==';
  const original = {id:'job-1',mode:'read',state:'completed',title:'测试任务',cwd:'示例目录',threadId:'thread-test',turns:[],updated:1};
  window.kanshan = {
    onState(fn) {this.state = fn;},onRoute(fn) {this.route = fn;},onFocus(){},
    async action(name,data) {
      calls.push({name,data});
      if(handle){const handled=handle(name,data);if(handled!==undefined)return handled;}
      if (name === 'codex-list' || name === 'file-history') return [];
      if (name === 'codex-get' || name === 'codex-start' || name === 'codex-follow') return original;
      if (name === 'codex-folder') return {token:'chosen',path:'示例目录'};
      if (name === 'region-sources') return {windows:[{handle:'42',pid:8,born:'12',title:'示例文档',app:'editor'}],displays:[{id:'2',label:'显示器 2'}]};
      if (name === 'select-region') return {id:'crop-1',label:'选区'};
      if (name === 'region-preview') return image;
    },
  };
  const ctx = vm.createContext({window,document,console,setTimeout,clearTimeout,...clock,requestAnimationFrame:f=>f()});
  const sources = [...html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)].map(m=>m[1]);
  for (const src of sources.filter(s => ['shared.js','codex-jobs.js','desk.js','quick.js'].includes(s)))
    vm.runInContext(fs.readFileSync(path.join(ui,src),'utf8'),ctx,{filename:src});
  const find = (tag,text) => [...body.all()].find(n => n.tag === tag && (text === undefined || n.textContent === text));
  const form = () => find('form') && [...body.all()].find(n => n.tag === 'form' && n.parent?.tag === 'section');
  return {api:window.kanshan,desk:window.codexDesk,calls,id:document.getElementById,find,form,body,image};
}
test('handbook and quick chat each open a continuation with the actual card prompt, evidence and selected JPEG',async () => {
  for (const file of ['index.html','quick.html']) {
    const s = screen(file);
    if (file === 'index.html') s.api.route('letters');
    const card = {id:17,role:'assistant',content:'请检查',proposal:{kind:'codex',jobId:'job-1',prompt:'继续核对',evidence:'第二页',imageKey:'crop-1'}};
    s.api.state({chat:[card]});
    s.find('button','检查委托内容 ↗').click(); await tick();
    assert.equal([...s.form().all()].find(n=>n.tag==='textarea').value,'继续核对');
    assert.equal(s.find('pre').textContent,'第二页');
    assert.equal(s.find('img').src,s.image);
    const check=[...s.form().all()].filter(n=>n.type==='checkbox').at(-1);
    assert.equal(check.checked,false);
    assert.ok(s.find('span','本次将这张圈图发送给本机 Codex 及其配置的模型服务商'));
    check.checked=true;
    assert.equal([...s.form().all()].find(n=>n.tag==='select').disabled,true);
    assert.equal(s.calls.filter(c=>c.name==='codex-follow').length,0);
    s.form().dispatchEvent(new Event('submit',{cancelable:true})); await tick();
    const follow = s.calls.find(c=>c.name==='codex-follow').data;
    assert.equal(follow.id,'job-1'); assert.equal(follow.prompt,'继续核对');
    assert.equal(follow.evidence,'第二页'); assert.equal(follow.image,s.image);
    assert.equal(follow.codexImageConsent,true);
    assert.equal(follow.draftId,17);
    s.find('button','关闭').click();
  }
});
test('quick chat region selection previews the image, retains the prompt and sends only after folder choice and confirmation',async () => {
  const s = screen('quick.html');
  s.id('message').value='找这个按钮的代码';
  s.id('selectRegion').click(); await tick();
  assert.ok(!s.calls.some(c=>c.name==='select-region'));
  s.id('sourceChoice').value='0';s.id('sourceChoice').onchange();s.id('sourceUse').click();await tick();
  assert.equal(s.calls.find(c=>c.name==='select-region').data.handle,'42');
  s.id('regionCodex').click(); await tick();
  assert.equal(s.find('img').src,s.image);
  const f = s.form(); assert.equal([...f.all()].find(n=>n.tag==='select').value,'read');
  f.dispatchEvent(new Event('submit',{cancelable:true})); await tick();
  assert.ok(!s.calls.some(c=>c.name==='codex-start'));
  s.find('button','选择目录').click(); await tick();
  assert.equal([...f.all()].find(n=>n.type === 'checkbox').checked,false);
  f.dispatchEvent(new Event('submit',{cancelable:true})); await tick();
  const started = s.calls.find(c=>c.name==='codex-start').data;
  assert.equal(started.prompt,'找这个按钮的代码'); assert.equal(started.folderToken,'chosen');
  assert.equal(started.mode,'read'); assert.equal(started.image,null);
  assert.equal(Object.hasOwn(started,'codexImageConsent'),false);
  assert.equal(Object.hasOwn(started,'draftId'),false);
  s.find('button','关闭').click();
});

test('the chat source picker can cancel without capturing and offers screen crops only as one-time attachments',async()=>{
  const s=screen('quick.html',{handle:name=>name==='select-region'?{id:'still-3',label:'第二显示器',canWatch:false}:undefined});
  s.id('selectRegion').click();await tick();
  s.id('sourceCancel').click();assert.ok(!s.calls.some(c=>c.name==='select-region'));
  s.id('selectRegion').click();await tick();
  s.id('sourceChoice').value='1';s.id('sourceChoice').onchange();s.id('sourceUse').click();await tick();
  const read=s.calls.find(c=>c.name==='select-region');assert.equal(read.data.kind,'display');assert.equal(read.data.id,'2');
  assert.equal(s.id('regionWatch').hidden,true);assert.equal(s.id('selectionChip').hidden,false);
  assert.ok(!s.calls.some(c=>['chat','codex-start','watch-open'].includes(c.name)));
});

function task(state='completed',interaction) {
  return {id:'work',title:'修改配色',mode:'write',cwd:'fixture',threadId:'thread',state,updated:1,
    turns:[{id:5,prompt:'查看配色',state:'completed',result:'已查看'},{id:7,prompt:'开始修改',state:'running'}],interaction};
}
const submit=form=>form.dispatchEvent(new Event('submit',{cancelable:true}));

test('both entries bind new drafts to the selected turn, reopen it and keep unrelated followups independent',async()=>{
  for(const file of ['index.html','quick.html']){
    const s=screen(file,{handle:(name)=>name==='codex-get'?task():name==='codex-start'?{...task(),selectedTurnId:5}:undefined});
    if(file==='index.html')s.api.route('letters');
    s.api.state({chat:[{id:13,role:'assistant',content:'开始处理',proposal:{kind:'codex',prompt:'查看配色'}}]});
    s.find('button','检查委托内容 ↗').click();await tick();
    assert.equal(s.calls.some(c=>c.name==='codex-doctor'),false);
    s.find('button','选择目录').click();await tick();
    submit(s.form());await tick();
    assert.equal(s.calls.find(c=>c.name==='codex-start').data.draftId,13);
    const selected=()=>[...s.body.all()].find(n=>n.className==='codex-selected-turn');
    assert.ok(selected().scrolled);assert.ok([...selected().all()].some(n=>n.textContent==='查看配色'));
    s.find('button','关闭').click();
    s.api.state({chat:[{id:13,role:'assistant',content:'委托已发送',proposal:{kind:'codex',jobId:'work',turnId:5}}]});
    s.find('button','查看任务与追问 ↗').click();await tick();
    assert.ok(selected().scrolled);
    assert.equal(s.calls.filter(c=>c.name==='codex-start').length,1);
    s.find('button','追问').click();
    [...s.form().all()].find(n=>n.tag==='textarea').value='另一个问题';
    submit(s.form());await tick();
    assert.equal(Object.hasOwn(s.calls.find(c=>c.name==='codex-follow').data,'draftId'),false);
    s.find('button','关闭').click();
  }
});

test('pending questions retain text during polling, after reopen and after rejected submit; next approval works',async()=>{
  const req={token:'questions',kind:'questions',questions:[
    {id:'scope',question:'需要哪个主题？',options:[{label:'亮色',description:'浅色背景'}],isOther:true},
    {id:'reason',question:'理由？',options:[]}]};
  let row=task('awaiting-input',req),poll,fail=true;
  const s=screen('quick.html',{clock:{setTimeout(fn){poll=fn;return 1;},clearTimeout(){poll=null;}},
    handle:(name,data)=>{
      if(name==='codex-get')return row;
      if(name==='codex-respond'){
        if(fail){fail=false;throw new Error('暂时无法送达');}
        if(data.answers)return row=task('awaiting-input',{token:'approval',kind:'approval',title:'修改文件',detail:'修改主题文件',canApprove:true});
        return row=task();
      }
    }});
  const fields=()=>[...s.body.all()].find(n=>n.className==='codex-request');
  const question=(index)=>[...fields().all()].filter(n=>n.tag==='fieldset')[index];
  const element=(g,tag)=>[...g.all()].find(n=>n.tag===tag);
  const fill=(el,value,event)=>{el.value=value;el.dispatchEvent(new Event(event));};
  await s.desk.open({jobId:'work'});
  submit(fields());await tick();assert.ok(!s.calls.some(c=>c.name==='codex-respond'));
  const first=question(0);
  fill(element(first,'select'),'0','change');assert.equal(element(first,'small').textContent,'浅色背景');
  assert.equal(element(first,'textarea').hidden,true);
  fill(element(first,'select'),'other','change');fill(element(first,'textarea'),'暖灰','input');
  fill(element(question(1),'textarea'),'晚上看','input');
  const panel=fields();
  row={...row,updated:2};await poll();
  assert.equal(fields(),panel);
  s.find('button','关闭').click();await s.desk.open({jobId:'work'});
  assert.equal(element(question(0),'select').value,'other');assert.equal(element(question(0),'textarea').value,'暖灰');
  assert.equal(element(question(1),'textarea').value,'晚上看');
  submit(fields());await tick();
  assert.equal(element(question(1),'textarea').value,'晚上看');
  assert.equal(s.find('button','发送回答').disabled,false);
  submit(fields());await tick();
  const answers=s.calls.filter(c=>c.name==='codex-respond')[1].data;
  assert.equal(answers.token,'questions');assert.deepEqual({...answers.answers},{scope:'暖灰',reason:'晚上看'});
  assert.equal(s.find('pre','修改主题文件').textContent,'修改主题文件');
  s.find('button','允许本次修改').click();await tick();
  assert.equal(s.calls.at(-1).data.decision,'accept');
  assert.equal(s.calls.at(-1).data.token,'approval');
  assert.equal(fields(),undefined);
  s.find('button','关闭').click();
});

test('out-of-scope requests allow declining or stopping while waiting, from either entry',async()=>{
  for(const [file,choice] of [['index.html','拒绝本次请求'],['quick.html','停止本轮']]){
    let row=task('awaiting-input',{token:'outside',kind:'approval',title:'额外权限',detail:'需要额外权限',canApprove:false});
    const s=screen(file,{handle:name=>name==='codex-get'?row:['codex-respond','codex-stop'].includes(name)?row=task('interrupted'):undefined});
    if(file==='index.html')s.api.route('letters');
    s.api.state({chat:[{id:9,role:'assistant',content:'请确认',proposal:{kind:'codex',jobId:'work',turnId:7}}]});
    s.find('button','查看任务与追问 ↗').click();await tick();
    assert.equal(s.find('button','允许本次修改'),undefined);
    s.find('button',choice).click();await tick();
    const call=s.calls.at(-1);
    if(choice==='停止本轮')assert.equal(call.name,'codex-stop');
    else {assert.equal(call.name,'codex-respond');assert.equal(call.data.decision,'decline');assert.equal(call.data.token,'outside');}
    assert.equal(call.data.id,'work');assert.ok(s.find('b','已中断'));
    s.find('button','关闭').click();
  }
});

test('optional local connection check displays diagnostics without submitting or clearing the draft',async()=>{
  const s=screen('quick.html',{handle:name=>name==='codex-doctor'?{connected:true,canExecute:false,detail:'本机能够连接，无法执行命令。'}:undefined});
  await s.desk.open({prompt:'保留我的草稿'});
  s.find('button','检查本机连接').click();await tick();
  assert.ok(s.find('small','本机能够连接，无法执行命令。'));
  assert.equal(s.find('small','只检查本机连接和临时目录的只读命令。检查不会创建 Codex 聊天。').hidden,false);
  assert.ok(s.find('small','确认派发后，Codex 聊天列表会保存一条「看山 · 任务名」，后续追问沿用这条聊天。'));
  assert.equal([...s.form().all()].find(n=>n.tag==='textarea').value,'保留我的草稿');
  assert.equal(s.calls.some(c=>c.name==='codex-start'),false);
  s.find('button','关闭').click();
});

test('list and selected turn distinguish final failure, successful delivery with warnings and missing receipts',async()=>{
  const states=[['completed-warning','已完成 · 子步骤有提示'],['failed','未完成'],['unverified','结果待核实']];
  const jobs=states.map(([state],i)=>({id:'j'+i,title:'任务'+i,mode:'read',state,updated:1,cwd:'fixture',detail:'测试记录'+i,
    turns:[{id:i+1,state,prompt:'核对报告',result:'这轮的原始答复'}]}));
  const s=screen('index.html',{handle:(name,data)=>name==='codex-list'?jobs:name==='codex-get'?jobs.find(j=>j.id===data.id):undefined});
  await s.desk.open();
  for (const [,label] of states) assert.ok(s.find('small',label));
  for (const [i,[,label]] of states.entries()) {
    await s.desk.open({jobId:'j'+i,turnId:i+1});
    assert.ok(s.find('b',label));
    assert.ok(s.find('span','测试记录'+i));
    assert.ok(s.find('p','这轮的原始答复'));
    assert.equal(s.find('button','重新核对这一轮'),undefined);
  }
  assert.equal(s.calls.filter(c=>c.name==='codex-reconcile').length,0);
  s.find('button','关闭').click();
});

test('rechecking an old exact turn is read-only and retries only when requested',async()=>{
  let reads=0;
  const older={id:5,state:'failed',recheckable:true,prompt:'早先的任务',detail:'旧的错误推断',result:'原答复'};
  const current={id:6,state:'completed',prompt:'后来追问',result:'新答复'};
  const job={id:'work',title:'两轮委托',state:'completed',mode:'read',threadId:'thread',cwd:'fixture',turns:[older,current]};
  const s=screen('quick.html',{handle:(name,data)=>{
    if (name==='codex-get') return job;
    if (name==='codex-reconcile') {
      assert.deepEqual({...data},{id:'work',turnId:5});
      if(++reads===1) throw new Error('本次读取超时');
      Object.assign(older,{state:'completed-warning',recheckable:false,detail:'有一步探测失败，最终答复已送达'});
      return {...job,reconcileNotice:'已核对原会话。'};
    }
  }});
  await s.desk.open({jobId:'work',turnId:6});
  assert.equal(reads,0);
  await s.desk.open({jobId:'work',turnId:5});await tick();
  assert.ok(s.find('small','结果待核实'));
  assert.equal(s.find('small','旧的错误推断'),undefined);
  assert.ok(s.find('small','这次未能核对。本次读取超时'));
  s.find('button','重新核对这一轮').click();await tick();
  assert.ok(s.find('small','已完成 · 子步骤有提示'));
  assert.ok(s.find('small','已核对原会话。'));assert.equal(reads,2);
  assert.equal(s.find('button','重新核对这一轮'),undefined);
  assert.equal(s.calls.some(c=>['codex-start','codex-follow','codex-stop','codex-respond'].includes(c.name)),false);
  s.find('button','关闭').click();
});
