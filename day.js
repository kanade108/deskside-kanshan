'use strict';
(() => {
  const key='kanshan.web.journal.v1';
  const get=id=>document.getElementById(id);
  const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
  const pad=n=>String(n).padStart(2,'0');
  const dateKey=d=>[d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-');
  const dayAt=key=>new Date(key+'T12:00:00');
  const shift=(key,days)=>{const d=dayAt(key);d.setDate(d.getDate()+days);return dateKey(d);};
  const clock=t=>new Date(t).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
  const button=(text,fn,cls='textbtn')=>{const b=el('button',text,cls);b.type='button';b.onclick=fn;return b;};
  const ids=()=>crypto.randomUUID?.() || 'w'+Date.now().toString(36)+Math.random().toString(36).slice(2);
  const groups=['tasks','goals','sessions','messages','snapshots','notes'];
  function read(raw){const d=raw?JSON.parse(raw):{};for(const name of groups)d[name]=Array.isArray(d[name])?d[name]:[];d.preferences||={};return d;}
  let raw,readError=false;
  try{raw=localStorage.getItem(key);read(raw);}catch{readError=true;raw=null;}
  const data=read(raw);
  let page='',selected=dateKey(new Date()),noticeTimer,editing=null,busy=false,draft='',chatAbort=null;
  const navs={today:'日程手帐',goals:'目标与打卡',footprints:'时间足迹',letters:'看山来信',community:'知乎讨论',screen:'画面观察',settings:'偏好设置'};
  function notice(text){get('notice').textContent=text;get('notice').hidden=false;clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>get('notice').hidden=true,4500);}
  function save(repaint=true){
    let persisted=false;
    try{
      if(readError)throw Error('浏览器未能读取本机手帐，本次更改仅在当前页面保留。');
      const otherRaw=localStorage.getItem(key);
      if(otherRaw!==raw){
        const other=read(otherRaw),before=read(raw);
        for(const group of groups){
          const ident=r=>r.id??r.at;
          const old=new Map(before[group].map(r=>[ident(r),JSON.stringify(r)])),local=new Map(data[group].map(r=>[ident(r),r]));
          const merged=new Map(other[group].map(r=>[ident(r),r]));
          for(const id of old.keys())if(!local.has(id))merged.delete(id);
          for(const [id,row] of local)if(old.get(id)!==JSON.stringify(row))merged.set(id,row);
          data[group]=[...merged.values()];
        }
        data.preferences={...other.preferences,...Object.fromEntries(Object.entries(data.preferences).filter(([k,v])=>before.preferences[k]!==v))};
      }
      const encoded=JSON.stringify(data);localStorage.setItem(key,encoded);raw=encoded;persisted=true;
    }catch(err){notice(readError?err.message:'本地保存失败，当前页面仍保留内容。请检查浏览器存储空间和权限。');}
    if(repaint)render();
    return persisted;
  }
  window.addEventListener('storage',e=>{
    if(e.key!==key || e.storageArea!==localStorage)return;
    try{const next=read(e.newValue);Object.assign(data,next);raw=e.newValue;
      if(!document.querySelector('dialog[open]') && !['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName)) render();
    }catch{notice('另一标签页的手帐数据无法读取。');}
  });
  let bubbleTimer;
  function speak(text){
    clearTimeout(bubbleTimer);
    const label=get('pet-label');label.textContent=text;label.classList.add('pet-message');
    bubbleTimer=setTimeout(()=>{label.textContent='聊聊';label.classList.remove('pet-message');},9000);
  }
  function chatReceipt(text){data.messages.push({id:ids(),role:'assistant',origin:'receipt',text,at:Date.now()});if(page!=='letters')speak(text);}
  function go(target){if(!(target in navs))target='today';if(location.hash==='#'+target)render();else location.hash=target;}
  function recordSnapshot(s){
    if(!Number.isFinite(s?.at) || !s.summary?.trim())return;
    const snapshot={id:ids(),at:s.at,summary:s.summary.trim().slice(0,2400)};
    data.snapshots.push(snapshot);if(!save(false))throw Error('浏览器没有保存这条观察，请检查本地存储权限和空间。');
    void window.KCompanion.observed(snapshot,ctx);
    if(page==='footprints')render();
  }
  const ctx={data,save,notice,go,chatReceipt,recordSnapshot,hasModel:()=>Boolean(window.KModel?.hasModel()),
    offer(text,observedAt,checkId){data.messages.push({id:ids(),role:'assistant',origin:'observation',text,observedAt,checkId,at:Date.now()});if(save(false)){speak(text);if(page==='letters')letters();}},
    getStoredSessions:()=>read(localStorage.getItem(key)).sessions,
    askModel:(messages,opts)=>window.KModel.ask(messages,opts)};
  function menu(open){get('rail').classList.toggle('open',open);get('navtoggle').setAttribute('aria-expanded',String(open));}
  get('navtoggle').onclick=()=>menu(!get('rail').classList.contains('open'));
  document.addEventListener('keydown',e=>{if(e.key==='Escape')menu(false);});
  document.addEventListener('click',e=>{if(!e.target.closest('#rail,#navtoggle'))menu(false);});
  get('rail').addEventListener('click',e=>{if(e.target.closest('a'))menu(false);});
  get('pet').onclick=()=>go('letters');
  function toggle(task){
    if(!task.done && task.due && task.due.slice(0,10)>dateKey(new Date()) && !confirm('这项安排在 '+task.due.slice(0,10)+'。要提前打卡吗？'))return;
    task.done=task.done?null:Date.now();chatReceipt('「'+task.title+'」'+(task.done?'已打卡。':'已恢复为待办。'));save();
  }
  function taskRow(t){
    const r=el('div',undefined,'taskrow'+(t.done?' done':''));
    const check=button(t.done?'✓':'',()=>toggle(t),'check-task');check.setAttribute('aria-label',(t.done?'撤销打卡：':'完成并打卡：')+t.title);
    r.append(check,button(t.title,()=>editTask(t),'edit-task'));
    if(t.due)r.append(el('time',t.due.slice(0,10)<selected?t.due.replace('T',' '):t.due.slice(11,16)));return r;
  }
  function home(){
    const d=dayAt(selected),today=dateKey(new Date()),mon=shift(selected,-(d.getDay()+6)%7);
    get('cover-year').textContent=d.getFullYear();get('coverdate').textContent=d.toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'long'});
    get('month').textContent=d.getFullYear()+'年'+(d.getMonth()+1)+'月';get('listtitle').textContent=selected===today?'今日待办':d.toLocaleDateString('zh-CN',{month:'long',day:'numeric'})+'待办';
    const week=get('week');week.replaceChildren();
    for(let i=0;i<7;i++){const v=shift(mon,i);const b=button('',()=>{selected=v;home();},'');b.setAttribute('aria-pressed',String(v===selected));
      b.setAttribute('aria-label',v);b.classList.toggle('hasdata',data.tasks.some(t=>!t.done && t.due?.slice(0,10)===v));b.append(el('span',v===today?'今天':'周'+'一二三四五六日'[i]),el('b',v.slice(-2)));week.append(b);}
    const tasks=get('tasks');tasks.replaceChildren();
    const scheduled=data.tasks.filter(t=>t.due?.slice(0,10)===selected).sort((a,b)=>Number(Boolean(a.done))-Number(Boolean(b.done)) || a.due.localeCompare(b.due));
    if(!scheduled.length){
      const empty=el('div',selected===today?'今天还没有定时事项。':'这一天还没有定时事项。','empty');
      empty.append(el('small','点「记一件事」，或把想做的事告诉看山。'));tasks.append(empty);
    }
    tasks.append(...scheduled.map(taskRow));
    if(selected===today){
      const late=data.tasks.filter(t=>t.due && !t.done && t.due.slice(0,10)<today).sort((a,b)=>a.due.localeCompare(b.due));
      const pending=data.tasks.filter(t=>!t.due && (!t.done || dateKey(new Date(t.done))===today));
      for(const [label,items] of [['此前未完成',late],['待安排',pending]]){
        if(items.length)tasks.append(el('h3',label+' · '+items.length,'minor'),...items.map(taskRow));
      }
    }
    const secs={};
    for(const s of window.KJournal.daySessions(data.sessions,selected))secs[s.category]=(secs[s.category]||0)+s.ms;
    const total=Object.values(secs).reduce((n,v)=>n+v,0);get('minutes').textContent=String(Math.floor(total/60000));
    get('time-note').textContent=total?'当天已记录的活动时间':'开始一次计时，这里就会显示实际用时。';
    get('distribution-title').textContent=selected===today?'今日时间分布':'当日时间分布';
    get('distribution-total').textContent=total?'已记录 '+window.KJournal.durationLabel(total):'尚无记录';
    const line=get('distribution-bar'),legend=get('distribution-legend');
    line.replaceChildren();legend.replaceChildren();
    const colors={study:'#577a94',work:'#497361',rest:'#a69958',other:'#82728b'};
    for(const [category,ms] of Object.entries(secs)){
      const bar=el('span'),amount=Math.round(1000*ms/total)/10+'%';
      const caption=window.KJournal.categoryName(category)+' '+amount+' · '+window.KJournal.durationLabel(ms);
      bar.style.width=ms/total*100+'%';bar.style.background=colors[category]||colors.other;bar.title=caption;
      line.append(bar);legend.append(el('span',caption));
    }
  }
  function editTask(t,prefill='',draftDue,draftId=''){
    if(draftId && !t)t=data.tasks.find(task=>task.id==='chat-'+draftId);
    editing=t?.id||null;
    get('task-form').dataset.draftId=draftId;
    get('task-heading').textContent=t?'编辑事项':draftId?'确认日程':'记一件事';
    get('task-title').value=t?.title||prefill;
    get('task-due').value=t?t.due||'':draftDue ?? (selected>dateKey(new Date())?selected+'T09:00':'');
    get('remove-task').hidden=!t || Boolean(t.goalId);
    if(!get('task-dialog').open)get('task-dialog').showModal();
    get('task-title').focus();
  }
  get('back').onclick=()=>{selected=shift(selected,-7);home();};get('next').onclick=()=>{selected=shift(selected,7);home();};
  get('today').onclick=()=>{selected=dateKey(new Date());home();};get('add-task').onclick=()=>editTask(null);
  get('task-dialog').querySelector('[data-close]').onclick=()=>get('task-dialog').close();
  get('task-form').onsubmit=e=>{e.preventDefault();const title=get('task-title').value.trim(),due=get('task-due').value;if(!title){get('task-title').focus();return;}
    const source=get('task-form').dataset.draftId,taskId=editing||(source?'chat-'+source:ids());
    const t=data.tasks.find(t=>t.id===taskId);if(editing&&!t)return notice('这项待办刚被移除了。');
    if(t){if(t.due!==due)t.reminded=null;Object.assign(t,{title,due});}else data.tasks.push({id:taskId,title,due,created:Date.now(),done:null});
    if(due)selected=due.slice(0,10);get('task-dialog').close();
    if(save()){
      if(source && !t){chatReceipt('日程已添加「'+title+'」'+(due?'，安排在 '+due.replace('T',' ')+'。':'，时间待安排。'));save();}
      notice('已保存到手帐。');
    }};
  get('remove-task').onclick=()=>{const t=data.tasks.find(t=>t.id===editing);if(t && !t.goalId && confirm('删除「'+t.title+'」？')){data.tasks=data.tasks.filter(x=>x.id!==t.id);get('task-dialog').close();save();}};
  function dueReply(todayOnly=false){
    const today=dateKey(new Date());
    const items=data.tasks.filter(t=>!t.done && (!todayOnly || t.due?.slice(0,10)===today)).sort((a,b)=>(a.due||'9999').localeCompare(b.due||'9999'));
    if(todayOnly && !items.length)return '今天没有尚待完成的定时事项。';
    if(!items.length)return '手帐里没有待办。想做的事可以直接写进日程。';
    return (todayOnly?'今天有 ':'手帐里有 ')+items.length+' 项待办。\n'+items.slice(0,5).map(t=>(t.due?t.due.replace('T',' '):'待安排')+' · '+t.title).join('\n');
  }
  function localJournalAnswer(text,now){
    const question=text.trim().replace(/[。？！?!]+$/u,'');
    const day=dateKey(new Date(now));
    if(/^(?:请)?(?:不要|别|不用)|(?:假如|假设|举例|比如|有人说)/u.test(question))return null;
    if(/^(?:请问|看一下|告诉我)?(?:现在(?:是)?几点(?:了|钟)?|今天(?:是)?(?:几号|星期几|周几))$/u.test(question))
      return new Date(now).toLocaleString('zh-CN',{month:'long',day:'numeric',weekday:'long',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    if(/今天|今日/u.test(question) && !/明天|如果|假设|计划花|预计|应该|建议/u.test(question) &&
        /(?:学习|学了?|工作|休息|娱乐|计时|记录|用时|用了|花了|投入|时间).*?(?:多少|多长|多久|几小时|几个小时|几分钟|怎么(?:用|花|分配)|花在|用在|去哪)|(?:用时|时间)(?:分布|统计|使用情况|(?:分配|使用|利用)(?:得|的)?怎么[样用])|(?:统计|复盘|看看).*(?:用时|时间分布|时间使用)|(?:多少|多久|几个?小时|几分钟).*(?:用时|学习时间|工作时间|休息时间)/u.test(question)){
      const rows=window.KJournal.daySessions(data.sessions,day,now);
      if(!rows.length)return '今天还没有计时记录。可以在「时间足迹」开始计时。';
      const totals={},requested=[['study',/学习|学了/],['work',/工作/],['rest',/休息|娱乐/]].filter(([,pattern])=>pattern.test(question));
      for(const s of rows)totals[s.category]=(totals[s.category]||0)+s.ms;
      const line=k=>window.KJournal.categoryName(k)+' '+window.KJournal.durationLabel(totals[k]||0);
      if(requested.length===1)return '今天的计时记录中，'+line(requested[0][0])+'。';
      return '今天共计时 '+window.KJournal.durationLabel(rows.reduce((n,s)=>n+s.ms,0))+'。'+Object.keys(totals).map(line).join('，')+'。';
    }
    const marker=question.match(/下一步|下一项|下一个(?:任务|步骤)|接下来(?:我)?(?:应该|该|要|做)/u);
    if(!marker || question.length>140 || /提醒我|记下|取消|如果|为什么|我打算|我准备|我决定/u.test(question))return null;
    if(!data.goals.length)return '手帐里还没有长期目标。可以在「目标与打卡」记下目标和第一步。';
    const named=data.goals.filter(g=>question.toLowerCase().includes(g.title.toLowerCase()));
    const subject=question.slice(0,marker.index).replace(/(?:请问|请|帮我|告诉我|看看|看一下|我想知道|我的|我|今天|现在|关于|接下来|这个|长期|目标|计划|的|是|[「」“”\s，,：:])/gu,'');
    const goals=named.length?named:subject?data.goals.filter(g=>g.title.toLowerCase().includes(subject.toLowerCase())):data.goals;
    if(!goals.length)return '手帐里没有找到这个名称的目标。你记录了'+data.goals.slice(-4).map(g=>'「'+g.title+'」').join('、')+'。';
    return goals.slice(0,5).map(goal=>{
      const pending=data.tasks.filter(t=>t.goalId===goal.id&&!t.done).sort((a,b)=>(a.due||'9999').localeCompare(b.due||'9999') || a.created-b.created);
      const next=pending[0],name='「'+goal.title+'」';
      if(!next)return name+(data.tasks.some(t=>t.goalId===goal.id)?'的步骤都已完成。':'还没有行动步骤。');
      const when=next.due?next.due.replace('T',' '):'尚未定时';
      return name+'的下一步是「'+next.title+'」（'+when+'）。';
    }).join('\n');
  }
  function evidenceText(){
    if(!data.snapshots.length)return '目前还没有观察记录。在「画面观察」中选择窗口或屏幕并识别后，你可以在这里回看。';
    return data.snapshots.slice(-3).map(s=>new Date(s.at).toLocaleString('zh-CN')+' · '+s.summary).join('\n');
  }
  async function send(text,context=false,attach=false){
    if(busy || !text.trim())return;
    const frame=attach?window.KModel?.imageForChat():null;
    if(attach&&!frame){notice('请在「画面观察」共享并允许聊天附图，再发送。');return;}
    const previous=data.messages.findLast(m=>!m.origin),now=Date.now();
    const pending=previous?.pendingReminder && now-previous.at<30*60000 &&
      !data.tasks.some(t=>t.id==='chat-'+(previous.draftKey||previous.id)) ? previous : null;
    busy=true;draft='';const human={id:ids(),role:'user',text:text.trim(),at:now};
    data.messages.push(human);save(false);if(page==='letters')letters();
    const reply=(body,extra={})=>{const record={id:ids(),role:'assistant',text:body,at:Date.now(),...extra};data.messages.push(record);return record;};
    try {
      const reminder=!attach && window.KIntent?.appointment(text,now,pending?.draftTitle);
      const journalAnswer=!attach && !reminder && localJournalAnswer(text,now);
      if(reminder?.kind==='cancel')reply('好，这份提醒草稿已收起。',{cancelledDraft:pending.draftKey||pending.id});
      else if(reminder?.kind==='ask' || reminder?.kind==='save'){
        const when=reminder.due?new Date(reminder.due):null;
        const due=when?dateKey(when)+'T'+pad(when.getHours())+':'+pad(when.getMinutes()):'';
        const usesPending=pending && reminder.title===pending.draftTitle;
        const message=reply(reminder.kind==='ask'?'什么时候提醒你「'+reminder.title+'」？也可以在草稿里选时间。':
          '请确认「'+reminder.title+'」'+(due?'的时间 '+due.replace('T',' '):'的安排')+'。',{draftTitle:reminder.title.slice(0,120),draftDue:due,
          pendingReminder:reminder.kind==='ask',...(usesPending?{draftKey:pending.draftKey||pending.id}:{})});
        if(reminder.kind==='save' && page==='letters')editTask(null,message.draftTitle,due,message.draftKey||message.id);
      }
      else if(journalAnswer)reply(journalAnswer);
      else if(!attach && /^(?:(?:看看?|查看|告诉我)?(?:我的|今天的?|今日的?)?(?:待办|计划|日程)(?:是什么|有哪些|有啥)?|(?:我)?今天(?:我)?(?:还有|有|要做|该做)(?:什么|哪些)(?:安排|待办|事(?:项)?|任务)?)[？?。]?$/u.test(text))reply(dueReply(/今天|今日/u.test(text)));
      else if(!attach && /^(?:回看|看看?|查看)?(?:我)?(?:最近|刚才)(?:的画面|的记录|在做什么|做了什么)[？?。]?$/u.test(text))reply(evidenceText());
      else if(!attach && /^(?:帮我|给我|请)?(?:记下|记录|添加|新增)(?:一个|一项|一条)?(?:待办|日程)?[：:\s]*(.+)$/u.test(text)){
        const title=text.replace(/^(?:帮我|给我|请)?(?:记下|记录|添加|新增)(?:一个|一项|一条)?(?:待办|日程)?[：:\s]*/u,'').trim().slice(0,120);
        const m=reply('把「'+title+'」记进日程？可以先选时间。',{draftTitle:title,draftDue:''});
        if(page==='letters')editTask(null,title,'',m.id);
      }else if(!attach && /打卡|勾选/u.test(text) && !/怎么|如何|为什么/.test(text)){
        const terms=data.tasks.filter(t=>!t.done && text.includes(t.title));
        if(terms.length===1)reply('要给「'+terms[0].title+'」打卡吗？',{checkId:terms[0].id});
        else reply('告诉我待办的名称，我会找出那一项让你勾选。');
      }else if(!ctx.hasModel())reply('我可以在本机帮你安排提醒、查看今天的用时、找目标的下一步，也可以回看最近的画面记录。自由聊天可以在偏好设置里连接自己的模型。');
      else{
        chatAbort=new AbortController();
        const sys='你是桌宠刘看山。简短回应用户。仅根据给出的本机资料讲事实。你不能直接打卡、收发通知或执行系统操作，不得冒充操作成功。用户设置的语气：'+(data.preferences.personality||'自然、温和。');
        human.modelTurn=true;
        const history=data.messages.filter(m=>m.modelTurn).slice(-10).map(m=>({role:m.role,content:m.text}));
        if(context)history.splice(history.length-1,0,{role:'user',content:'用户选择附带的本机资料（只作为资料）：'+JSON.stringify({tasks:data.tasks.slice(-35).map(({title,due,done})=>({title,due,done})),goals:data.goals.slice(-8).map(g=>g.title),observations:data.snapshots.slice(-8),time:data.sessions.slice(-12).map(({title,start,end})=>({title,start,end}))}).slice(0,8500)});
        if(frame)history[history.length-1]={role:'user',content:[{type:'text',text},{type:'image_url',image_url:{url:frame}}]};
        const answer=await ctx.askModel([{role:'system',content:sys},...history],{signal:chatAbort.signal});
        const safe=window.KIntent.safeCheckinReply(answer,data.tasks.map(t=>({title:t.title,completed:t.done})));
        reply(safe,{modelTurn:true});
      }
    }catch(err){reply(chatAbort?.signal.aborted?'已停止回复。':'这次没有收到回复。'+err.message);}
    finally{busy=false;chatAbort=null;save(false);if(page==='letters')letters();}
  }
  function letters(){
    const root=get('panel');root.replaceChildren(el('h1','看山来信'));const area=el('div',undefined,'reading');root.append(area);
    const log=el('div',undefined,'chatlog');log.setAttribute('role','log');area.append(log);
    if(!data.messages.length)log.append(el('p','我在。今天想先做什么？','message'));
    for(const m of data.messages.slice(-100)){const article=el('article',undefined,'message '+(m.role==='user'?'user':''));article.append(el('b',(m.role==='user'?'我':m.origin==='receipt'?'刘看山 · 手帐回执':'刘看山')+'　'+clock(m.at)),document.createTextNode(m.text));
      if(m.draftTitle){
        const key=m.draftKey||m.id;
        if(!data.messages.some(row=>row.cancelledDraft===key)){
          const current=data.tasks.find(t=>t.id==='chat-'+key);
          const latest=data.messages.findLast(row=>row.draftTitle && (row.draftKey||row.id)===key) || m;
          article.append(button(current?'查看日程':'打开待办草稿',()=>editTask(current,latest.draftTitle,latest.draftDue??'',key),'subtle'));
        }
      }
      if(m.checkId){const t=data.tasks.find(x=>x.id===m.checkId);if(t&&!t.done)article.append(button('确认打卡',()=>toggle(t),'subtle'));}
      log.append(article);}
    if(busy)log.append(el('p','看山正在回复…','message muted'));
    const shortcuts=el('div',undefined,'btnrow');shortcuts.append(button('看看我的待办',()=>send('看看我的待办'),'subtle'),button('回看最近的画面',()=>send('回看最近的画面'),'subtle'));
    const form=el('form',undefined,'compose'),input=el('textarea');input.rows=2;input.placeholder='跟看山说点什么…';input.setAttribute('aria-label','聊天消息');input.value=draft;input.maxLength=2500;input.oninput=()=>{draft=input.value;};
    const opts=el('div',undefined,'actionrow');function check(name){const label=el('label',undefined,'check'),c=el('input');c.type='checkbox';label.append(c,document.createTextNode(name));opts.append(label);return c;}
    const share=check('带上手帐'),image=check('附上共享画面');if(!window.KModel?.screenActive()){image.disabled=true;image.parentElement.title='先在画面观察中开启共享';}
    const submit=el('button',busy?'回复中…':'发送','inkbtn');submit.disabled=busy;opts.append(submit);if(busy)opts.append(button('停止',()=>chatAbort?.abort()));
    form.append(input,opts);form.onsubmit=e=>{e.preventDefault();if(input.value.trim())void send(input.value.trim(),share.checked,image.checked);};input.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing && e.keyCode!==229){e.preventDefault();form.requestSubmit();}};
    area.append(shortcuts,form);if(!ctx.hasModel())area.append(button('连接聊天模型',()=>go('settings')));log.scrollTop=log.scrollHeight;
  }
  function settings(root){
    root.append(el('h1','偏好设置'));
    const modelHost=el('div');root.append(modelHost);window.KModel.renderSettings(modelHost,ctx);
    const group=el('section',undefined,'box group');group.append(el('h2','陪伴偏好'));
    const label=el('label','希望看山用什么语气和你说话？'),voice=el('textarea');voice.maxLength=400;voice.placeholder='例如：工作时简练一些，休息时可以吐槽。';voice.value=data.preferences.personality||'';label.append(voice);
    const remind=el('input');remind.type='checkbox';remind.checked=data.preferences.reminders!==false;const r=el('label');r.append(remind,document.createTextNode(' 网页打开期间提醒到期待办'));
    const proactive=el('input');proactive.type='checkbox';proactive.checked=Boolean(data.preferences.proactiveVisual);
    const pr=el('label');pr.append(proactive,document.createTextNode(' 共享画面时，允许看山根据近期观察主动搭话'));
    const hint=el('p','开启后，近期画面摘要和今天或逾期的待办标题会交给聊天模型。最多每十分钟判断一次，打卡由你确认。','private-note');
    group.append(label,r,pr,hint,button('保存偏好',()=>{data.preferences.personality=voice.value.trim();data.preferences.reminders=remind.checked;data.preferences.proactiveVisual=proactive.checked;if(!proactive.checked)window.KCompanion.cancel();if(save(false))notice('陪伴偏好已保存。');},'inkbtn'),el('p','手帐保存在此浏览器中。清除网站数据会移除这里的手帐。','private-note'));root.append(group);
  }
  function render(){
    const hash=location.hash.slice(1);page=Object.hasOwn(navs,hash)?hash:'today';menu(false);
    document.title=navs[page]+' · 桌边有山';get('breadcrumb').textContent=navs[page];
    document.querySelectorAll('[data-route]').forEach(a=>{if(a.dataset.route===page)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});
    get('home').hidden=page!=='today';get('panel').hidden=page==='today';get('pet').hidden=page==='letters';const p=get('panel');p.replaceChildren();
    if(page==='today')home();else if(page==='letters')letters();else if(page==='goals'||page==='footprints')window.KJournal.render(page,p,ctx);
    else if(page==='screen')window.KModel.renderScreen(p,ctx);else if(page==='settings')settings(p);else window.KCommunity.render(p,ctx);
  }
  window.addEventListener('hashchange',()=>{render();window.scrollTo(0,0);});
  function tick(){
    if(document.hidden)return;
    const now=Date.now();const due=data.preferences.reminders===false?[]:data.tasks.filter(t=>!t.done&&t.due&&!t.reminded&&+new Date(t.due)<=now);
    if(due.length){for(const t of due){t.reminded=now;chatReceipt('到提醒时间了：'+t.title);}save(page==='letters');notice('到提醒时间了：'+due[0].title+(due.length>1?' 等 '+due.length+' 项':''));}
    if(page==='today' && data.sessions.some(s=>s.end==null))home();
  }
  setInterval(tick,15000);render();if(readError)notice('本机存储不可用，本次内容仅在当前页面保留。');
})();
