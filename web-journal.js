(() => {
  'use strict';
  const categories={study:'学习',work:'工作',rest:'休息',other:'其他'};
  const clock=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const id=()=>crypto.randomUUID?.() || 'kj-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
  const dayOf=(stamp=Date.now())=>{
    const d=new Date(stamp);
    return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
  };
  const categoryName=category=>categories[category] || categories.other;
  const durationLabel=ms=>{
    const seconds=Math.max(0,Math.floor((Number(ms)||0)/1000)), minutes=Math.floor(seconds/60);
    if(!minutes) return seconds+' 秒';
    return minutes<60 ? minutes+' 分钟' : Math.floor(minutes/60)+' 小时'+(minutes%60?' '+minutes%60+' 分钟':'');
  };
  function daySessions(sessions,day=dayOf(),now=Date.now()) {
    const from=new Date(day+'T00:00:00'),next=new Date(from);
    next.setDate(next.getDate()+1);
    if(!Number.isFinite(+from)) return [];
    return sessions.filter(s=>s && Number.isFinite(s.start) && (s.end==null || Number.isFinite(s.end)))
      .map(s=>({...s,at:Math.max(+from,s.start),until:Math.min(+next,s.end??now,now)}))
      .filter(s=>s.until>s.at).map(s=>({...s,ms:s.until-s.at})).sort((a,b)=>a.at-b.at);
  }
  let draft=null, selectedDay='', liveTimer, confirmEarly=null;
  function el(tag,text,cls) {
    const n=document.createElement(tag);
    if(text!=null) n.textContent=text;
    if(cls) n.className=cls;
    return n;
  }
  function btn(text,action,cls='kj-plain') {
    const b=el('button',text,cls);b.type='button';b.addEventListener('click',action);return b;
  }
  function input(type,value='',hint='') {
    const i=el('input');i.type=type;i.value=value;i.placeholder=hint;return i;
  }
  function labelled(caption,control) {
    const l=el('label',null,'kj-field');l.append(el('span',caption),control);return l;
  }
  function header(panel,title,action) {
    const node=el('div',null,'kj-heading');node.append(el('h1',title));
    if(action)node.append(action);panel.append(node);
  }
  function redraw(root,page,ctx) { if(root.isConnected && root.firstElementChild?.dataset.journalPage===page) render(page,root,ctx); }
  const freshStep=()=>({title:'',due:''});
  function editDraft(goal,ctx) {
    return {goalId:goal?.id || '',title:goal?.title || '',due:goal?.due || '',
      steps:goal?ctx.data.tasks.filter(t=>t.goalId===goal.id).map(t=>({id:t.id,title:t.title,due:t.due || ''})):[freshStep()],busy:false};
  }
  function validLocalDate(value,datetime) {
    if(typeof value!=='string' || !value) return '';
    const [date,time]=value.split('T');
    if(!/^\d{4}-\d\d-\d\d$/.test(date) || (datetime && !/^\d\d:\d\d$/.test(time||''))) return '';
    const parsed=new Date(datetime?value:date+'T12:00');
    if(!Number.isFinite(+parsed) || dayOf(parsed)!==date) return '';
    return datetime && clock.format(parsed)!==time ? '' : value;
  }
  async function suggestSteps(root,ctx,current) {
    if(!current.title.trim()) {ctx.notice('先写下想完成的目标。');return;}
    if(!ctx.hasModel()) {ctx.notice('可以直接填写步骤，或在设置里连接模型后让看山拆解。');return;}
    current.busy=true;
    redraw(root,'goals',ctx);
    try {
      const messages=[{role:'system',content:'将用户的目标拆成三到六个可执行、可检查的步骤。根据今天的本地日期与可选截止日期安排，没法确定合适具体时间时留空。只输出 JSON 对象 {"steps":[{"title":"具体的动作","due":"YYYY-MM-DDTHH:mm 或空字符串"}]}。每个步骤只写一个清晰动作。'},
        {role:'user',content:JSON.stringify({目标:current.title.trim(),今天:dayOf(),截止日期:current.due || null})}];
      const answer=await ctx.askModel(messages);
      const raw=typeof answer==='string'?answer:(answer?.content || answer?.reply || '');
      const parsed=JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi,''));
      const steps=(Array.isArray(parsed.steps)?parsed.steps:[]).filter(s=>typeof s?.title==='string' && s.title.trim())
        .slice(0,8).map(s=>{
          let due=validLocalDate(s.due,true);
          if(due && (due.slice(0,10)<dayOf() || (current.due && due.slice(0,10)>current.due))) due='';
          return {title:s.title.trim().slice(0,150),due};
        });
      if(!steps.length) throw new Error('没有收到可用的步骤。');
      if(draft===current) {
        const titles=new Set(current.steps.map(s=>s.title.trim()));
        current.steps=current.steps.filter(s=>s.id || s.title.trim()).concat(steps.filter(s=>!titles.has(s.title))).slice(0,40);
        ctx.notice('步骤草稿已生成，可以修改后保存。');
      }
    } catch(error) { if(draft===current)ctx.notice(error.message || '模型没有完成拆解，仍可手动填写。'); }
    finally {current.busy=false;if(draft===current)redraw(root,'goals',ctx);}
  }
  function goalForm(panel,root,ctx) {
    const current=draft, form=el('form',null,'kj-editor');
    form.append(el('h2',current.goalId?'调整目标与步骤':'记下一个目标'));
    const title=input('text',current.title,'你想完成什么？');title.maxLength=150;title.required=true;
    title.oninput=()=>current.title=title.value;
    const due=input('date',current.due);due.oninput=()=>current.due=due.value;
    const fields=el('div',null,'kj-form-grid');fields.append(labelled('目标名称',title),labelled('截止日期（可选）',due));form.append(fields);
    const top=el('div',null,'kj-row');top.append(el('h3','行动步骤'),btn(current.busy?'看山正在拆解…':'让看山拆解',()=>suggestSteps(root,ctx,current)));form.append(top);
    for(const [index,step] of current.steps.entries()){
      const row=el('div',null,'kj-step-edit');
      const name=input('text',step.title,'写下一步具体行动');name.setAttribute('aria-label','第 '+(index+1)+' 步');name.maxLength=150;
      name.oninput=()=>step.title=name.value;
      const when=input('datetime-local',step.due);when.setAttribute('aria-label','第 '+(index+1)+' 步计划时间');when.oninput=()=>step.due=when.value;
      row.append(name,when);
      if(!step.id) row.append(btn('移除',()=>{current.steps.splice(index,1);redraw(root,'goals',ctx);}));
      form.append(row);
    }
    form.append(btn('＋ 添加一步',()=>{if(current.steps.length<40)current.steps.push(freshStep());redraw(root,'goals',ctx);}));
    const controls=el('div',null,'kj-actions');
    const save=el('button',current.goalId?'保存调整':'确认并加入日程','kj-primary');save.type='submit';
    controls.append(save,btn('取消',()=>{draft=null;redraw(root,'goals',ctx);}));
    form.append(controls);panel.append(form);
    if(current.busy) for(const control of form.elements) control.disabled=true;
    form.onsubmit=e=>{
      e.preventDefault();
      if(current.busy || !current.title.trim()) return;
      if(!current.steps.some(s=>s.title.trim())) {ctx.notice('至少写下一步行动，就可以加入日程。');return;}
      if(current.steps.some(s=>s.id && !s.title.trim())) {ctx.notice('已有步骤需要保留名称。');return;}
      const now=Date.now(),goalId=current.goalId || id();
      const existing=ctx.data.goals.find(g=>g.id===goalId);
      const values={title:current.title.trim(),due:current.due};
      if(existing) Object.assign(existing,values);
      else ctx.data.goals.push({id:goalId,created:now,...values});
      for(const step of current.steps.filter(s=>s.title.trim())) {
        const task=step.id && ctx.data.tasks.find(t=>t.id===step.id && t.goalId===goalId);
        const values={title:step.title.trim(),due:step.due};
        if(task) Object.assign(task,values);
        else ctx.data.tasks.push({id:id(),goalId,created:now,done:null,...values});
      }
      draft=null;if(ctx.save()!==false)ctx.notice(existing?'目标已更新。':'目标和行动步骤已加入日程。');
    };
  }
  function dueLabel(when,today=dayOf()) {
    if(!when) return '待安排';
    const [d,time]=when.split('T');
    return (today===d?'今天':d.slice(5).replace('-','月')+'日')+(time?' '+time:'');
  }
  function setDone(task,ctx) {
    task.done=task.done?null:Date.now();confirmEarly=null;
    ctx.chatReceipt('「'+task.title+'」'+(task.done?'已手动打卡。':'已撤销打卡。'));
    if(ctx.save()!==false)ctx.notice(task.done?'已打卡。':'已撤销打卡。');
  }
  function taskLine(task,root,ctx) {
    const row=el('div',null,'kj-task'+(task.done?' kj-complete':''));
    const label=el('div',null,'kj-task-copy');label.append(el('strong',task.title),el('small',dueLabel(task.due)));
    const early=!task.done && task.due && task.due.slice(0,10)>dayOf();
    const control=btn(task.done?'已完成':early?'提前打卡':'打卡',()=>{
      if(early){confirmEarly=task.id;redraw(root,'goals',ctx);}
      else setDone(task,ctx);
    },'kj-check');
    control.setAttribute('aria-label',(task.done?'撤销打卡':early?'提前打卡':'打卡')+'，'+task.title);
    row.append(label,control);
    if(early && confirmEarly===task.id){
      const bar=el('div',null,'kj-confirm');
      bar.append(el('span','原定'+dueLabel(task.due)+'，现在记为完成？'),btn('确认提前打卡',()=>setDone(task,ctx),'kj-primary'),
        btn('先不打卡',()=>{confirmEarly=null;redraw(root,'goals',ctx);}));
      row.append(bar);
    }
    return row;
  }
  function goalsView(panel,root,ctx) {
    header(panel,'目标与打卡',!draft&&btn('＋ 记下目标',()=>{draft=editDraft(null,ctx);redraw(root,'goals',ctx);},'kj-primary'));
    if(draft){goalForm(panel,root,ctx);return;}
    if(!ctx.data.goals.length) {
      const empty=el('div',null,'kj-empty');
      empty.append(el('h2','你想完成什么？'),el('p','记下目标，把它拆成几步。每一步都能在日程里勾选。'));panel.append(empty);return;
    }
    const today=dayOf();
    for(const goal of [...ctx.data.goals].reverse()) {
      const block=el('section',null,'kj-goal');
      const rows=ctx.data.tasks.filter(t=>t.goalId===goal.id).sort((a,b)=>(a.due||'9999').localeCompare(b.due||'9999') || a.created-b.created);
      const done=rows.filter(t=>t.done).length;
      const top=el('div',null,'kj-row');top.append(el('h2',goal.title),btn('调整',()=>{draft=editDraft(goal,ctx);redraw(root,'goals',ctx);}));block.append(top);
      block.append(el('p',(goal.due?'截至 '+goal.due+'　·　':'')+'已完成 '+done+' / '+rows.length+' 步','kj-meta'));
      const meter=el('progress');meter.max=rows.length||1;meter.value=done;meter.setAttribute('aria-label','目标进度');block.append(meter);
      const pending=rows.filter(t=>!t.done),dueNow=pending.filter(t=>!t.due || t.due.slice(0,10)<=today),future=pending.filter(t=>t.due && t.due.slice(0,10)>today);
      if(dueNow.length) {for(const task of dueNow)block.append(taskLine(task,root,ctx));}
      else if(future.length) {
        const workedToday=rows.some(t=>t.done && dayOf(t.done)===today);
        block.append(el('h3',workedToday?'今天的步骤已完成':'今天没有待打卡的步骤'));
        block.append(el('p','下一步在'+dueLabel(future[0].due)+'　'+future[0].title,'kj-meta'));
      } else if(rows.length && done===rows.length) block.append(el('h3','这个目标已完成'));
      if(future.length || done) {
        const details=el('details');details.open=rows.some(t=>t.id===confirmEarly);
        details.append(el('summary','查看后续与已完成步骤（'+(future.length+done)+'）'));
        for(const task of [...future,...rows.filter(t=>t.done)])details.append(taskLine(task,root,ctx));
        block.append(details);
      }
      panel.append(block);
    }
  }
  function totalsOf(rows) {
    const totals={study:0,work:0,rest:0,other:0};
    for(const row of rows) totals[Object.hasOwn(totals,row.category)?row.category:'other']+=row.ms;
    return totals;
  }
  function exportPoster(root,ctx,day) {
    const now=Date.now(),rows=daySessions(ctx.data.sessions,day,now),totals=totalsOf(rows);
    const checked=ctx.data.tasks.filter(t=>t.done && dayOf(t.done)===day).sort((a,b)=>b.done-a.done);
    if(!rows.length && !checked.length){ctx.notice('这一天还没有计时或打卡记录。');return;}
    const completedTasks=checked.slice(0,3).map(task=>({title:task.title,completed:task.done}));
    const card={day,recordedMs:rows.reduce((sum,s)=>sum+s.ms,0),focusMs:totals.work+totals.study,unknownMs:0,
      completedCount:checked.length,completedTasks,details:rows.slice(-4).map(s=>({started:s.at,ended:s.until,duration:s.ms,label:categoryName(s.category),detail:s.title || categoryName(s.category)}))};
    const dialog=el('dialog',null,'kj-dialog');
    dialog.setAttribute('aria-label','保存时间打卡海报');
    const head=el('div',null,'kj-row'),canvas=el('canvas');
    canvas.setAttribute('aria-label',day+'的时间与打卡海报');
    head.append(el('h2','当天的时间手记'),btn('关闭',()=>dialog.close()));
    const save=el('a','保存 PNG','kj-primary');
    drawDayPoster(canvas,card,'我的时间手记',true,'ink');
    save.href=canvas.toDataURL('image/png');save.download='看山手帐-'+day+'.png';
    dialog.append(head,canvas,save);
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    root.append(dialog);dialog.showModal();
  }
  function footprintView(panel,root,ctx) {
    const day=selectedDay || dayOf();
    header(panel,'时间足迹',btn('导出当天海报',()=>exportPoster(root,ctx,selectedDay || dayOf()),'kj-secondary'));
    const active=ctx.data.sessions.find(s=>s && s.end==null && Number.isFinite(s.start));
    const timer=el('section',null,'kj-timer'),duration=el('strong','','kj-counter');
    if(active) {
      const text=el('div');
      text.append(el('small',categoryName(active.category)+' · 计时中'),el('h2',active.title || categoryName(active.category)),duration);
      const stop=btn('结束计时',()=>{
        const current=ctx.data.sessions.find(s=>s.id===active.id && s.end==null);
        if(current){current.end=Math.max(Date.now(),current.start);if(ctx.save()!==false)ctx.notice('这段时间已记录。');}
      },'kj-primary');
      timer.append(text,stop);
    } else {
      const form=el('form',null,'kj-start');
      const topic=input('text','','例如　读一本书');topic.maxLength=100;
      const category=el('select');
      for(const [key,name] of Object.entries(categories)){const opt=el('option',name);opt.value=key;category.append(opt);}
      const start=el('button','开始计时','kj-primary');start.type='submit';
      form.append(labelled('接下来做什么？',topic),labelled('活动类型',category),start);timer.append(form);
      form.onsubmit=event=>{
        event.preventDefault();
        const begin=()=>{
          let latest;
          try {latest=ctx.getStoredSessions?.();}catch{}
          if(ctx.data.sessions.some(s=>s.end==null) || latest?.some(s=>s.end==null)){
            if(ctx.save()!==false)ctx.notice('已经有一段正在进行的计时。');return;
          }
          const now=Date.now();
          ctx.data.sessions.push({id:id(),title:topic.value.trim() || categoryName(category.value),category:category.value,start:now,end:null});
          selectedDay='';if(ctx.save()!==false)ctx.notice('计时已开始，回来后点「结束计时」即可。');
        };
        if(ctx.getStoredSessions && navigator.locks) {
          start.disabled=true;
          navigator.locks.request('kanshan.web.start-timer',begin).catch(()=>{start.disabled=false;ctx.notice('计时未能开始，请再试一次。');});
        } else begin();
      };
    }
    panel.append(timer);
    const head=el('div',null,'kj-row kj-day');
    const date=input('date',day);date.setAttribute('aria-label','查看日期');
    date.onchange=()=>{selectedDay=validLocalDate(date.value,false)||'';redraw(root,'footprints',ctx);};
    head.append(el('h2','活动时段'),date);panel.append(head);
    const summary=el('div',null,'kj-summary'),list=el('div',null,'kj-logs');panel.append(summary,list);
    const samples=(ctx.data.snapshots || []).filter(s=>s && Number.isFinite(s.at) && s.summary && dayOf(s.at)===day)
      .sort((a,b)=>b.at-a.at);
    if(samples.length) {
      const details=el('details',null,'kj-screen-notes');
      details.append(el('summary','画面观察记录（'+samples.length+'）'));
      for(const sample of samples) {
        const entry=el('div');entry.append(el('time',clock.format(sample.at)),el('p',sample.summary));details.append(entry);
      }
      panel.append(details);
    }
    function update() {
      if(!panel.isConnected)return;
      const actualDay=selectedDay || dayOf();
      if(date.value!==actualDay && !selectedDay)date.value=actualDay;
      const now=Date.now(),rows=daySessions(ctx.data.sessions,actualDay,now),totals=totalsOf(rows);
      if(active) {
        const elapsed=Math.max(0,Math.floor((now-active.start)/1000));
        duration.textContent=[Math.floor(elapsed/3600),Math.floor(elapsed/60)%60,elapsed%60].map(n=>String(n).padStart(2,'0')).join(':');
      }
      summary.replaceChildren();list.replaceChildren();
      if(!rows.length) {list.append(el('p','这一天还没有计时记录。','kj-meta'));return;}
      const sum=rows.reduce((n,s)=>n+s.ms,0);
      summary.append(el('strong','共记录 '+durationLabel(sum)));
      const bar=el('div',null,'kj-bar'),legend=el('div',null,'kj-legend');
      for(const [cat,ms] of Object.entries(totals)) {
        if(!ms) continue;
        const part=el('span',null,'kj-bg-'+cat);part.style.flex=String(ms/sum);bar.append(part);
        const item=el('span');item.append(el('i',null,'kj-bg-'+cat),document.createTextNode(categoryName(cat)+' '+durationLabel(ms)));legend.append(item);
      }
      bar.setAttribute('aria-hidden','true');summary.append(bar,legend);
      for(const s of rows.reverse()){
        const row=el('div',null,'kj-log');
        const end=dayOf(s.until)!==actualDay?'24:00':clock.format(s.until);
        row.append(el('time',clock.format(s.at)+' – '+(s.end==null && actualDay===dayOf(now)?'现在':end)),el('strong',s.title || categoryName(s.category)),
          el('span',categoryName(s.category),'kj-label'),el('span',durationLabel(s.ms),'kj-length'));
        list.append(row);
      }
    }
    update();
    if(active)liveTimer=setInterval(()=>{if(!panel.isConnected)clearInterval(liveTimer);else update();},1000);
  }
  function render(page,root,ctx) {
    clearInterval(liveTimer);
    const panel=el('div',null,'kj');panel.dataset.journalPage=page;root.replaceChildren(panel);
    if(page==='goals')goalsView(panel,root,ctx);
    else if(page==='footprints')footprintView(panel,root,ctx);
  }
  window.KJournal={render,categoryName,durationLabel,daySessions};

  // The website and desktop use the same local day-poster drawing routine.
function posterDay(at) {
  const d = new Date(at);
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
}

function journalDuration(ms) {
  const minutes=Math.floor(ms/60000);
  if(minutes>=60) {
    const hours=Math.floor(minutes/60), remainder=minutes%60;
    return remainder ? [[hours,'小时'],[remainder,'分']] : [[hours,'小时']];
  }
  if(minutes) return [[minutes,'分钟']];
  if(ms>0 && ms<1000) return [['< 1','秒']];
  return ms ? [[Math.floor(ms/1000),'秒']] : [[0,'分钟']];
}

function drawDayPoster(canvas,card,title,showDetails,theme) {
  canvas.width=1080; canvas.height=1440;
  const ctx=canvas.getContext('2d');
  const palettes={
    ink:{paper:'#f8f4e8',ink:'#203e33',muted:'#5b6c5f',rule:'#c5cbb8',red:'#a74732',sun:'#d3aa86',
      hills:['#d3d6bf','#b7c3a6','#8ba387','#5f806d']},
    lake:{paper:'#f2f3f2',ink:'#203a52',muted:'#566b7b',rule:'#becbd1',red:'#a75043',sun:'#d8b1a2',
      hills:['#cbd8da','#a6bcc6','#7796a8','#4a6d83']},
    dusk:{paper:'#faf0e7',ink:'#56383d',muted:'#7c6261',rule:'#d2c2b9',red:'#a84b41',sun:'#deac87',
      hills:['#e6cdbb','#cfb2aa','#ab8a92','#805e70']},
  };
  const {paper,ink,muted,rule,red,sun,hills}=palettes[theme] || palettes.ink;
  const serif='"STZhongsong","Songti SC","SimSun",serif';
  const sans='"Microsoft YaHei","PingFang SC",sans-serif';
  const figures='Georgia,"Times New Roman",serif';
  const left=78,right=1002,width=right-left;
  const draw=(value,x,y,font,color=ink)=>{
    ctx.font=font;ctx.fillStyle=color;ctx.fillText(String(value),x,y);
    return ctx.measureText(String(value)).width;
  };
  const line=(x,y,x2,y2,color=rule,weight=1)=>{
    ctx.beginPath();ctx.strokeStyle=color;ctx.lineWidth=weight;ctx.moveTo(x,y);ctx.lineTo(x2,y2);ctx.stroke();
  };
  const duration=ms=>journalDuration(ms).map(([n,u])=>n+' '+u).join(' ');
  const time=at=>posterDay(at)!==card.day?'24:00':new Date(at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  function lines(value,font,maxWidth,count) {
    ctx.font=font;
    const graphemes=new Intl.Segmenter('zh',{granularity:'grapheme'}).segment(value.replace(/\s+/g,' ').trim());
    const result=[''];
    for(const {segment} of graphemes) {
      let i=result.length-1;
      if(ctx.measureText(result[i]+segment).width<=maxWidth) { result[i]+=segment;continue; }
      if(result.length<count) {result.push(segment);continue;}
      while(result[i] && ctx.measureText(result[i]+'…').width>maxWidth) {
        result[i]=Array.from(new Intl.Segmenter('zh',{granularity:'grapheme'}).segment(result[i]),part=>part.segment).slice(0,-1).join('');
      }
      result[i]+='…';break;
    }
    return result;
  }

  ctx.fillStyle=paper;ctx.fillRect(0,0,1080,1440);
  // Fine-grained paper and contour lines are deterministic, including when a card is reopened for export.
  let seed=18637;
  const noise=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  ctx.fillStyle=ink;ctx.globalAlpha=.055;
  for(let i=0;i<13000;i++){ctx.fillRect(noise()*1080,noise()*1440,1+noise()*1.4,1);}
  ctx.globalAlpha=1;

  ctx.fillStyle=red;ctx.fillRect(left,71,43,43);
  draw('山',left+6,104,'bold 30px '+serif,paper);
  draw('看山手帐',left+59,107,'bold 30px '+serif);
  const selectedDate=new Date(card.day+'T12:00:00');
  const dateLabel=card.day.replaceAll('-','.')+'  /  '+new Intl.DateTimeFormat('zh-CN',{weekday:'long'}).format(selectedDate);
  ctx.textAlign='right';draw(dateLabel,right,105,'24px '+sans,muted);ctx.textAlign='left';
  line(left,140,right,140,ink,2);

  const heading=lines(title || '我的时间手记','bold 65px '+serif,width,2);
  heading.forEach((part,i)=>draw(part,left-2,235+i*77,'bold 65px '+serif));
  const start=heading.length===2?369:328;
  if(card.recordedMs>0) {
    draw('工作与学习',left,start,'27px '+sans,muted);
    let x=left-4;
    for(const [number,unit] of journalDuration(card.focusMs)){
      x+=draw(number,x,start+125,'133px '+figures)+13;
      x+=draw(unit,x,start+113,'35px '+serif)+23;
    }
    line(695,start+2,695,start+131,rule,1.5);
    draw('当天共记录',737,start+10,'25px '+sans,muted);
    const totalLabel=duration(card.recordedMs);
    let size=40;
    while (size>24) {
      ctx.font='bold '+size+'px '+serif;
      if(ctx.measureText(totalLabel).width<=right-734) break;
      size--;
    }
    draw(totalLabel,734,start+69,'bold '+size+'px '+serif);
    if(card.unknownMs) draw('含未辨认 '+duration(card.unknownMs),737,start+116,'22px '+sans,muted);
  } else {
    draw('这一天没有留下活动记录。',left,start+78,'39px '+serif,muted);
  }
  const entries=showDetails ? card.details.slice(0,4) : [];
  const tasks=card.completedTasks || [];
  let bodyEnd=start+192;
  if(tasks.length) {
    line(left,bodyEnd,right,bodyEnd);
    const heading='当天打卡'+(card.completedCount>tasks.length?'  ·  最近 '+tasks.length+' / '+card.completedCount+' 项':'  ·  '+tasks.length+' 项');
    draw(heading,left,bodyEnd+55,'bold 35px '+serif);
    tasks.forEach((task,i)=>{
      const y=bodyEnd+111+i*53;
      draw(time(task.completed),left,y,'29px '+figures,muted);
      draw(lines(task.title,'bold 31px '+serif,759,1)[0],237,y,'bold 31px '+serif);
    });
    bodyEnd+=104+tasks.length*53;
  }
  if(entries.length) {
    line(left,bodyEnd,right,bodyEnd);
    draw('当天的片段',left,bodyEnd+59,'bold 35px '+serif);
    entries.forEach((r,i)=>{
      const y=bodyEnd+116+i*(tasks.length?64:99);
      draw(time(r.started)+' – '+time(r.ended),left,y,'29px '+figures,muted);
      const rowTitle=lines(r.detail || r.label,'bold 33px '+serif,tasks.length?510:682,1)[0];
      draw(rowTitle,310,y,'bold 33px '+serif);
      if(tasks.length) {
        ctx.textAlign='right';draw(duration(r.duration),right,y,'22px '+sans,muted);ctx.textAlign='left';
      } else {
        const sub=(r.detail && r.label!==r.detail ? r.label+'  ·  ' : '')+duration(r.duration);
        draw(lines(sub,'22px '+sans,682,1)[0],310,y+35,'22px '+sans,muted);
        if(i<entries.length-1) line(left,y+58,right,y+58);
      }
    });
    bodyEnd+=82+entries.length*(tasks.length?64:99);
  }

  const bottom=1382, top=Math.max(bodyEnd+35,entries.length?1000:645);
  ctx.save();ctx.beginPath();ctx.rect(left,top,width,bottom-top);ctx.clip();
  const h=bottom-top;
  const ridge=(t,j)=>.39+j*.13+.10*Math.cos(t*9.6+j*1.65)+.085*Math.sin(t*14.8+j*.85)+
    .035*Math.cos(t*26+j*4.2)+.016*Math.sin(t*69+j)+.006*Math.sin(t*192-j);
  ctx.fillStyle=sun;
  ctx.beginPath();ctx.arc(left+width*.76,top+h*.24,Math.min(36,h*.085),0,Math.PI*2);ctx.fill();
  for(let j=0;j<hills.length;j++) {
    ctx.beginPath();ctx.moveTo(left,bottom);
    for(let p=0;p<=width;p+=3)ctx.lineTo(left+p,top+h*ridge(p/width,j));
    ctx.lineTo(right,bottom);ctx.closePath();ctx.fillStyle=hills[j];ctx.fill();
    ctx.save();ctx.clip();ctx.lineWidth=.9;
    for(let k=1;k<=13;k++){
      ctx.beginPath();ctx.strokeStyle=paper;ctx.globalAlpha=.21;
      for(let p=0;p<=width;p+=3){
        const y=top+h*(ridge(p/width,j)+k*.018+.009*Math.sin(k*.4+p/119));
        if(!p)ctx.moveTo(left,y);else ctx.lineTo(left+p,y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.restore();
}

})();
