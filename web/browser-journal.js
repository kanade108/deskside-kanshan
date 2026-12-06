/* Local transport for the desktop journal renderer. All persisted dates are epoch milliseconds. */
(() => {
  'use strict';
  const key = 'kanshan.web.desktop-journal.v2';
  const legacyKey = 'kanshan.web.journal.v1';
  const subscribers = new Set();
  const openedAt = Date.now();
  const categories = {work:'工作',study:'学习',rest:'休息',other:'其他',unknown:'未辨认'};
  const modes = {balanced:'自由陪伴',work:'工作陪伴',coach:'严格监督'};
  const tones = {kanshan:'刘看山',gentle:'温柔',witty:'吐槽',concise:'简练'};
  const pad = n => String(n).padStart(2,'0');
  const minute = 60000;
  function dateOf(at) {
    const d = new Date(at);
    return [d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-');
  }
  function bounds(day) {
    const from = new Date(day+'T00:00:00'), until = new Date(from);
    if (!Number.isFinite(+from) || dateOf(from)!==day) throw Error('请选择有效日期。');
    until.setDate(until.getDate()+1);
    return [+from,+until];
  }
  function dueDate(value) {
    if (value==null || value==='') return null;
    const date = new Date(value);
    if (!Number.isSafeInteger(+date)) throw Error('请输入有效的日期和时间。');
    if (typeof value==='string' && dateOf(date)+'T'+pad(date.getHours())+':'+pad(date.getMinutes())!==value)
      throw Error('请输入有效的本地日期和时间。');
    return +date;
  }
  function titleOf(value,max=180) {
    const title = typeof value==='string' ? value.trim() : '';
    if (!title || title.length>max) throw Error('请填写不超过 '+max+' 字的事项名称。');
    return title;
  }
  function initial() {
    return {schema:2,revision:0,sequence:0,tasks:[],goals:[],messages:[],sessions:[],snapshots:[],
      observing:false,plan:null,breakUntil:0,footprintView:'compact',settings:{
        consent:false,auto:false,startup:false,reminders:true,advance:false,quietNights:true,density:'normal',
        proactiveChat:false,checkInMinutes:3,planOnStart:'daily',planEveryHours:0,blockedApps:[],autoClassify:false,
        persona:{mode:'balanced',tone:'kanshan',customPrompt:''},hiddenMenuItems:[],
        vision:{enabled:false,mode:'time',days:1,scope:'display',imageQuality:'source',seconds:60,
          watchIdle:false,endpoint:'',model:''}
      }};
  }
  function nextId(data) { return ++data.sequence; }
  function addMessage(data,role,content,proposal=null,extra={}) {
    const at = extra.sent_at ?? extra.at ?? Date.now();
    const row = {...extra,id:nextId(data),role,content,proposal,at,sent_at:at,action_taken:extra.action_taken??0};
    data.messages.push(row);
    return row;
  }
  function migrate(raw) {
    const data=initial();
    if (!raw) return data;
    const old=JSON.parse(raw), goals=new Map(), tasks=new Map();
    for (const g of old.goals || []) {
      const id=nextId(data);
      goals.set(g.id,id);
      data.goals.push({id,title:g.title,brief:{title:g.title,deadline:g.due||''},created:g.created,revision:1});
    }
    for (const t of old.tasks || []) {
      const id=nextId(data), due=t.due ? +new Date(t.due) : null;
      tasks.set(t.id,id);
      data.tasks.push({id,title:t.title,due:Number.isFinite(due)?due:null,created:t.created,completed:t.done||null,
        goalId:goals.get(t.goalId)??null,reminderEnabled:old.preferences?.reminders===false?0:1,reminded:t.reminded||null,version:1});
    }
    for (const m of old.messages || []) {
      const task=data.tasks.find(t=>t.id===tasks.get(m.checkId));
      let proposal=null, taken=0;
      if (task) {
        proposal={kind:'checkin-review',taskId:task.id,version:task.version,title:task.title,due:task.due,expiresAt:m.at+86400000};
        taken=task.completed?1:0;
      } else if (m.draftTitle) {
        const sourceId=m.draftKey||m.id;
        taken=tasks.has('chat-'+sourceId)?1:(old.messages.some(row=>row.cancelledDraft===sourceId)?-1:0);
        proposal={kind:'task-proposal',items:[{title:m.draftTitle,due:m.draftDue?+new Date(m.draftDue):null}]};
      }
      addMessage(data,m.role,m.text||'',proposal,{at:m.at,origin:m.origin,action_taken:taken});
    }
    for (const s of old.snapshots || []) data.snapshots.push({id:nextId(data),at:s.at,summary:s.summary});
    for (const s of old.sessions || []) {
      if (!Number.isFinite(s.start)) continue;
      data.sessions.push({...s,id:nextId(data),end:s.end??openedAt});
    }
    data.settings.reminders=old.preferences?.reminders!==false;
    data.settings.proactiveChat=old.preferences?.proactiveVisual===true;
    data.settings.persona.customPrompt=String(old.preferences?.personality||'').slice(0,500);
    return data;
  }
  function read() {
    const saved=localStorage.getItem(key);
    if (saved===null) return migrate(localStorage.getItem(legacyKey));
    const data=JSON.parse(saved);
    if (data?.schema!==2 || !Array.isArray(data.tasks) || !Array.isArray(data.messages))
      throw Error('这份手帐无法读取，请保留浏览器数据后再试。');
    return data;
  }
  function notify() { for (const fn of subscribers) fn(); }
  // Use one origin-wide lock for ALL read/modify/write operations, including timers and migration.
  // Older browsers without Web Locks can serialize writers with an IndexedDB transaction.
  let fallbackDb;
  function withLock(fn) {
    if (navigator.locks) return navigator.locks.request(key,fn);
    if (!window.indexedDB) return Promise.reject(Error('当前浏览器无法安全保存手帐，请使用支持本地存储的浏览器。'));
    fallbackDb??=new Promise((resolve,reject)=>{
      const req=indexedDB.open(key+'.lock',1);
      req.onupgradeneeded=()=>req.result.createObjectStore('mutex');
      req.onerror=()=>reject(req.error);
      req.onsuccess=()=>resolve(req.result);
    }).catch(e=>{fallbackDb=null;throw e;});
    return fallbackDb.then(db=>new Promise((resolve,reject)=>{
      const tx=db.transaction('mutex','readwrite');
      let result;
      tx.objectStore('mutex').get(0).onsuccess=()=>{
        try { result=fn(); } catch(error) { tx.abort();reject(error); }
      };
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(tx.error||Error('未能保存手帐。'));
    }));
  }
  async function change(fn) {
    let changed=false;
    const result=await withLock(()=>{
      const data=read(), before=JSON.stringify(data);
      const result=fn(data);
      if (result?.then) throw Error('不能在保存手帐时等待网络。');
      if (JSON.stringify(data)!==before) {
        data.revision++;
        try { localStorage.setItem(key,JSON.stringify(data)); }
        catch { throw Error('本次更改未保存，请检查浏览器的本地存储空间和权限。'); }
        changed=true;
      }
      return result;
    });
    if (changed) notify();
    return result;
  }
  window.addEventListener('storage',event=>{if (event.key===key || event.key===null) notify();});
  function state() {
    let d, status='';
    try { d=read(); }
    catch { d=initial();status='浏览器手帐暂时无法读取，请检查本地存储权限。'; }
    const visible=d.messages.filter(m=>!['zhihu','zhihu-private'].includes(m.origin) && !['zhihu','zhihu-private'].includes(m.proposal?.kind));
    return {appVersion:'0.2.7',settings:d.settings,tasks:d.tasks,chat:visible.slice(-50),chatHasOlder:visible.length>50,
      letterEditRevision:d.revision,goalsRevision:d.revision,reportRevision:d.revision,footprintView:d.footprintView,
      observing:d.observing,suspended:false,status,hasSkin:false,skinVersion:0,chatting:false,thinking:false,
      personaChoices:{modes,tones,maxLength:500},menuChoices:[],hasKey:false,cacheUsage:[],
      plan:d.plan,breakUntil:d.breakUntil,visualMemory:{count:0,bytes:0},sampleCount:0,analysisCount:0,archivedCount:0,
      communityRevision:window.webCommunity?.revision?.()||0};
  }
  function newTask(data,input,extra={}) {
    const task={id:nextId(data),title:titleOf(input.title),due:dueDate(input.due),completed:null,
      created:Date.now(),reminderEnabled:input.reminderEnabled===false||input.reminderEnabled===0?0:1,
      reminded:null,version:1,goalId:null,...extra};
    data.tasks.push(task);
    return task;
  }
  function getTask(data,id) {
    const task=data.tasks.find(t=>t.id===id);
    if (!task) throw Error('这项待办已移除。');
    return task;
  }
  function progress(data,g,now) {
    const steps=data.tasks.filter(t=>t.goalId===g.id).sort((a,b)=>(a.due??Infinity)-(b.due??Infinity)||a.id-b.id);
    const checked=steps.filter(s=>s.completed!=null), open=steps.filter(s=>s.completed==null);
    const [start,end]=bounds(dateOf(now)), today=steps.filter(s=>s.due>=start && s.due<end);
    const nextStep=today.find(t=>t.completed==null)||open.find(t=>t.due!=null && t.due<start)||open.find(t=>t.due==null)||open[0]||null;
    const due=nextStep?.due;
    const nextPeriod=!nextStep?null:due==null?'undated':due<start?'overdue':due<end?'today':'future';
    let nextWhen='';
    if (due!=null) {
      const when=new Date(due);
      const label=due>=start && due<end?'今天':dateOf(due)===dateOf(end)?'明天':when.toLocaleDateString('zh-CN',{month:'long',day:'numeric'});
      nextWhen=(nextPeriod==='overdue'?'原定 ':'')+label+' '+when.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    }
    const todayComplete=today.length>0 && today.every(s=>s.completed!=null);
    const todayStatus=today.length?(todayComplete?'今日打卡目标已完成':'今日待办 '+today.filter(s=>s.completed==null).length+' 项'):'今天没有安排步骤';
    const ordinal=at=>Date.parse(dateOf(at)+'T00:00:00Z')/86400000;
    const days=new Set(checked.map(s=>ordinal(s.completed)));
    let cursor=ordinal(now), streak=0;
    if (!days.has(cursor)) cursor--;
    while (days.has(cursor--)) streak++;
    return {...g,steps,done:checked.length,total:steps.length,streak,days:days.size,nextStep,nextPeriod,nextWhen,todayStatus,todayComplete};
  }
  function complete(data,id,done,early=false) {
    const task=getTask(data,id), now=Date.now();
    if (!!task.completed===!!done) return '「'+task.title+'」'+(done?'已经打卡。':'仍是待办。');
    const future=task.due && dateOf(task.due)>dateOf(now);
    if (done && future && !early) throw Error('这是未来的待办，请选择提前打卡。');
    task.completed=done?now:null;
    task.version=(task.version||0)+1;
    let content='「'+task.title+'」'+(done?(future?'已提前打卡。':'已打卡。'):'已恢复为待办。');
    const goal=data.goals.find(g=>g.id===task.goalId);
    if (goal) {
      const p=progress(data,goal,now);
      content+=goal.title+'完成了 '+p.done+'/'+p.total+' 步。'+p.todayStatus+'。';
      if (p.nextStep) content+=(p.nextWhen||'下一步')+' · 「'+p.nextStep.title+'」。';
    }
    addMessage(data,'assistant',content,null,{origin:'receipt'});
    return content;
  }
  function getGoal(data,id) {
    const goal=data.goals.find(g=>g.id===id);
    if (!goal) throw Error('目标已移除，请重新打开目标页。');
    return goal;
  }
  function validateSteps(steps,brief,data,id) {
    if (!Array.isArray(steps) || !steps.length || steps.length>60) throw Error('草案需包含 1 至 60 个步骤。');
    const end=brief.deadline?bounds(brief.deadline)[1]:Infinity, daily=new Map();
    const result=steps.map(s=>{
      const title=titleOf(s.title,150), due=dueDate(s.due), minutes=Number(s.minutes);
      if (due==null || due<=Date.now() || !Number.isInteger(minutes) || minutes<1 || minutes>1440 || due+minutes*minute>end)
        throw Error('请检查步骤的时间和分钟数，安排须在未来且在目标期限内。');
      const day=dateOf(due), used=(daily.get(day)||0)+minutes;
      if (brief.minutes && used>brief.minutes) throw Error(day+' 的步骤超过每天可用时间。');
      daily.set(day,used);
      return {title,due,minutes};
    }).sort((a,b)=>a.due-b.due);
    const occupied=data.tasks.filter(t=>!t.completed && t.goalId!=null && t.goalId!==id && t.due && t.minutes);
    for (const s of result) {
      if (occupied.some(o=>o.due<s.due+s.minutes*minute && o.due+o.minutes*minute>s.due)) throw Error('有步骤时间重叠，请调整后预览。');
      occupied.push(s);
    }
    return result;
  }
  async function goalAction(input) {
    if (input.action==='goal_start' || input.action==='goal_plan') {
      const pending=await change(d=>{
        let g;
        if (input.id!=null) g=getGoal(d,input.id);
        else {
          const title=titleOf(input.title,120);
          if (d.goals.some(g=>g.title===title)) throw Error('已有同名目标，请从目标页继续规划。');
          g={id:nextId(d),title,brief:{title},created:Date.now(),revision:0};
          d.goals.push(g);
        }
        const brief={...g.brief,...g.draft?.brief,...g.planning?.brief};
        for (const field of ['title','deadline','availability','minutes']) if (input[field]!=null) brief[field]=input[field];
        brief.title=titleOf(brief.title,120);
        if (brief.deadline && bounds(brief.deadline)[1]<=Date.now()) throw Error('请设置今天或之后的截止日期。');
        if (brief.minutes!=null && (!Number.isInteger(brief.minutes)||brief.minutes<1||brief.minutes>1440)) throw Error('每天可用时间应为 1 至 1440 分钟。');
        const instruction=String(input.instruction||'').trim().slice(0,600);
        g.title=brief.title;g.planning={brief,instruction};g.revision++;
        if (input.steps) {
          g.draft={brief,steps:validateSteps(input.steps,brief,d,g.id),token:crypto.randomUUID()};
          g.planning=null;
        }
        return {id:g.id,revision:g.revision,brief,instruction};
      });
      const confirmed='草案已准备好，确认后才写入日程。';
      if (input.steps) return confirmed;
      if (!window.webCompanion?.hasModel()) throw Error('目标已保留。连接模型后可以让看山拟草案，也可以展开「自己填写步骤」。');
      const now=new Date();
      const answer=await window.webCompanion.ask([
        {role:'system',content:'帮助用户把长期目标拆成可执行的计划。生成 3 至 8 个能检查完成的步骤。遵守用户的可用时间、每日预算和截止日期，避开已安排的时间。每个 due 都是本地时区的未来时间 YYYY-MM-DDTHH:mm。仅返回 JSON {"steps":[{"title":"具体行动","due":"YYYY-MM-DDTHH:mm","minutes":20}]}。'},
        {role:'user',content:JSON.stringify({当前本地时间:dateOf(now)+'T'+pad(now.getHours())+':'+pad(now.getMinutes()),
          目标:pending.brief,调整说明:pending.instruction,已安排的时段:read().tasks.filter(t=>t.goalId!=null && t.goalId!==pending.id && !t.completed && t.due>=+now).slice(0,100).map(t=>({开始:new Date(t.due).toLocaleString('zh-CN'),分钟:t.minutes}))})}
      ],{purpose:'目标草案'});
      let steps;
      try { steps=JSON.parse(String(answer).trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi,'')).steps; }
      catch { throw Error('模型没有返回可用的计划，可以重试或手动填写步骤。'); }
      return change(d=>{
        const g=getGoal(d,pending.id);
        if (g.revision!==pending.revision) throw Error('目标已在另一处修改，请查看最新草案。');
        g.draft={brief:pending.brief,steps:validateSteps(steps,pending.brief,d,g.id),token:crypto.randomUUID()};
        g.planning=null;g.revision++;
        return confirmed;
      });
    }
    return change(d=>{
      const g=getGoal(d,input.id);
      if (input.action==='goal_confirm' || input.action==='goal_discard') {
        if (!g.draft || input.token!==g.draft.token) throw Error('草案已有变化，请查看最新版。');
        if (input.action==='goal_confirm') {
          const steps=validateSteps(g.draft.steps,g.draft.brief,d,g.id);
          d.tasks=d.tasks.filter(t=>t.goalId!==g.id || t.completed!=null);
          for (const step of steps) newTask(d,step,{goalId:g.id,minutes:step.minutes});
          g.brief=g.draft.brief;
        }
        g.draft=null;g.planning=null;g.revision++;
        return input.action==='goal_confirm'?'已将步骤写入日程。':'草案已放下。';
      }
      if (input.action==='goal_postpone') {
        const task=getTask(d,input.taskId), minutes=Number(input.minutes);
        if (task.goalId!==g.id || task.completed || !Number.isInteger(minutes) || minutes<1 || minutes>1440) throw Error('无法推迟此项安排。');
        const due=Math.max(Date.now(),task.due||0)+minutes*minute;
        if (g.brief.deadline && due>=bounds(g.brief.deadline)[1]) throw Error('新的时间超过目标期限，请先调整计划。');
        task.due=due;task.reminded=null;task.version++;g.revision++;
        return '已推迟 '+minutes+' 分钟。';
      }
      if (input.action==='goal_dismiss_advice') {g.adjustment=null;g.revision++;return '已保留原计划。';}
      throw Error('不支持这个目标操作。');
    });
  }
  function activity(data,from,to) {
    return data.sessions.map(s=>{
      const started=Math.max(from,s.start), ended=Math.min(to,s.end??s.lastSeen??s.start);
      const kind=Object.hasOwn(categories,s.category)?s.category:'other';
      return {started,ended,duration:ended-started,kind,label:categories[kind],app:s.title||categories[kind],
        examples:s.title ? [s.title] : [],title:s.title,goal:s.goal||'',inferredMs:0,interruptionMs:0};
    }).filter(b=>b.duration>0).sort((a,b)=>b.started-a.started);
  }
  function report(data,day,view) {
    const blocks=activity(data,...bounds(day)), totals={};
    for (const b of blocks) totals[b.kind]=(totals[b.kind]||0)+b.duration;
    const compact=[];
    if (view==='compact') for (const b of blocks) {
      const previous=compact.at(-1);
      if (previous?.kind===b.kind && previous.started===b.ended) {
        previous.duration+=b.duration;previous.started=b.started;
        previous.examples=[...new Set([...previous.examples,...b.examples])].slice(0,3);
      } else compact.push({...b});
    }
    return {recordedMs:blocks.reduce((sum,b)=>sum+b.duration,0),blocks:view==='compact'?compact:blocks,
      distribution:Object.entries(categories).map(([kind,label])=>({kind,label,duration:totals[kind]||0}))};
  }
  function dayPoster(d,p) {
    const reportForDay=report(d,p.day,'compact');
    const totals=Object.fromEntries(reportForDay.distribution.map(i=>[i.kind,i.duration]));
    const tasks=p.showTasks?d.tasks.filter(t=>t.completed && dateOf(t.completed)===p.day).sort((a,b)=>b.completed-a.completed):[];
    const details=p.showDetails?reportForDay.blocks.sort((a,b)=>b.duration-a.duration).slice(0,4).sort((a,b)=>a.started-b.started):[];
    return {kind:'day',day:p.day,recordedMs:reportForDay.recordedMs,focusMs:totals.study+totals.work,unknownMs:totals.unknown,
      details,completedCount:tasks.length,completedTasks:tasks.slice(0,4).map(({title,completed})=>({title,completed}))};
  }
  function closeSegment(d,now) {
    const active=d.sessions.find(s=>s.end==null);
    if (active) active.end=Math.min(now,(active.lastSeen||active.start)+15000);
  }
  function tickSegment(d,now) {
    if (!d.observing) return;
    if (d.plan && now>=d.plan.until && !d.breakUntil) {
      closeSegment(d,d.plan.until);
      addMessage(d,'assistant','专注计时结束：'+d.plan.goal,null,{origin:'reminder'});
      d.plan=null;
    }
    if (d.breakUntil && now>=d.breakUntil) {closeSegment(d,d.breakUntil);d.breakUntil=0;}
    const kind=d.breakUntil?'rest':d.plan?'work':'other';
    const title=d.breakUntil?'休息':d.plan?.goal||'网页计时';
    let s=d.sessions.find(s=>s.end==null);
    if (s && ((s.lastSeen||s.start)+45000<now || s.category!==kind || s.title!==title)) {
      closeSegment(d,now);s=null;
    }
    if (!s) {s={id:nextId(d),start:now,end:null,category:kind,title};d.sessions.push(s);}
    s.lastSeen=now;
  }
  let startupHandled=false;
  function scheduled(d,now) {
    const hour=new Date(now).getHours(), day=dateOf(now);
    const quiet=d.settings.quietNights && (hour<8 || hour>=23);
    const advance=d.settings.advance && !quiet ? ({low:3,normal:5,high:10}[d.settings.density]||5)*minute : 0;
    let due=false;
    for (const t of d.tasks) {
      if (!t.due || t.reminderEnabled===0 || t.completed) continue;
      const overdue=t.due<=now && !t.reminded;
      const soon=t.due>now && t.due<=now+advance && !t.advanced;
      if (!overdue && !soon) continue;
      if (overdue) t.reminded=now;
      else t.advanced=now;
      addMessage(d,'assistant',overdue?'到提醒时间了：'+t.title:'还有约 '+Math.ceil((t.due-now)/minute)+' 分钟就到「'+t.title+'」。',
        {kind:'task-reminder',taskId:t.id,title:t.title,due:t.due},{origin:'reminder'});
      due=true;
    }
    if (quiet || due || document.hidden) return;
    const every=Number(d.settings.planEveryHours), first=!startupHandled;
    const startup=d.settings.planOnStart==='daily'?d.lastBriefDay!==day:d.settings.planOnStart==='always' && first;
    const cadence=every>0 && d.lastBrief && now-d.lastBrief>=every*3600000;
    startupHandled=true;
    if (every && !d.lastBrief) d.lastBrief=now;
    if (startup || cadence) {
      const open=d.tasks.filter(t=>!t.completed && !t.reportedDoneAt).sort((a,b)=>(a.due??Infinity)-(b.due??Infinity)||a.id-b.id);
      const checked=d.tasks.filter(t=>t.completed && dateOf(t.completed)===day).length;
      d.lastBriefDay=day;d.lastBrief=now;
      if (open.length || checked) {
        const text='今天已完成 '+checked+' 项。'+(open.length?'接下来的安排是「'+open[0].title+'」'+(open[0].due?'，'+new Date(open[0].due).toLocaleString('zh-CN'):'，时间待安排')+'。':'今天的待办已经全部完成。');
        addMessage(d,'assistant',text,null,{origin:'plan'});
      }
    }
    if (d.settings.reminders && hour===22 && d.plan && !d.breakUntil && d.lastEvening!==day) {
      d.lastEvening=day;
      addMessage(d,'assistant','还在忙呀，把手头这一步收个尾，让眼睛也休息一下吧。',null,{origin:'companion'});
    }
  }
  async function tick() {
    const now=Date.now();
    let snapshot;
    try {snapshot=read();} catch {return;}
    if (!snapshot.observing && !snapshot.tasks.length) return;
    await change(d=>{
      tickSegment(d,now);
      scheduled(d,now);
    });
  }
  function saveSettings(input) {
    return change(d=>{
      const p=d.settings;
      if (input.planEveryHours!==undefined && input.planEveryHours!==p.planEveryHours) d.lastBrief=Date.now();
      for (const name of ['auto','startup','reminders','proactiveChat','advance','density','checkInMinutes','quietNights','autoClassify','planOnStart','planEveryHours','hiddenMenuItems'])
        if (input[name]!==undefined) p[name]=input[name];
      for (const name of ['days','scope','seconds','watchIdle','imageQuality','endpoint','model','mode'])
        if (input[name]!==undefined) p.vision[name]=input[name];
      p.vision.enabled=p.vision.mode!=='time';
      if (typeof input.blockedApps==='string') p.blockedApps=input.blockedApps.split(/[,，\n]/u).map(s=>s.trim()).filter(Boolean);
      if (input.persona) {
        if (!Object.hasOwn(modes,input.persona.mode) || !Object.hasOwn(tones,input.persona.tone)) throw Error('请选择有效的人设。');
        p.persona={mode:input.persona.mode,tone:input.persona.tone,customPrompt:String(input.persona.customPrompt||'').trim().slice(0,500)};
      }
      return {settings:p,hasKey:!!window.webCompanion?.hasModel(),effectiveSeconds:null};
    });
  }
  async function poster(p) {
    const d=read(), source=p.kind==='day'?dayPoster(d,{...p,showDetails:p.showSteps}):progress(d,getGoal(d,p.id),Date.now());
    const canvas=document.createElement('canvas');
    window.drawGoalPoster(canvas,source,String(p.title||'').slice(0,65),p.showSteps,Date.now(),p.theme);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    if (!blob) throw Error('没能生成 PNG 图片。');
    const link=document.createElement('a'), url=URL.createObjectURL(blob);
    link.href=url;link.download='桌边有山-'+(p.kind==='day'?p.day:'目标打卡')+'.png';
    document.body.append(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),60000);
    return {saved:true};
  }
  async function action(name,input={}) {
    switch (name) {
      case 'activity-report': return report(read(),input.date,input.view);
      case 'footprint-details': return activity(read(),input.started,input.ended);
      case 'footprint-view':
        if (!['compact','detail'].includes(input.view)) throw Error('请选择精简或详细足迹。');
        return change(d=>{d.footprintView=input.view;return true;});
      case 'footprint-visible': return true;
      case 'letter-page': {
        const d=read(), rows=d.messages.filter(m=>!['zhihu','zhihu-private'].includes(m.origin)&&!['zhihu','zhihu-private'].includes(m.proposal?.kind));
        let items;
        if (input.direction==='before') items=rows.filter(r=>r.id<input.cursor).slice(-50);
        else if (input.direction==='after') items=rows.filter(r=>r.id>input.cursor).slice(0,50);
        else items=rows.filter(r=>r.id>=input.first).slice(0,50);
        return {rows:items,hasOlder:!!items.length && rows[0].id<items[0].id,revision:d.revision};
      }
      case 'file-history': return [];
      case 'settings': return saveSettings(input);
      case 'add-task': return change(d=>newTask(d,input));
      case 'update-task': return change(d=>{
        const t=getTask(d,input.id), due=dueDate(input.due), title=titleOf(input.title);
        const enabled=input.reminderEnabled===false||input.reminderEnabled===0?0:1;
        if (due!==t.due || enabled!==t.reminderEnabled) {t.reminded=null;t.advanced=null;}
        if (title!==t.title || due!==t.due) {t.reportedDoneAt=null;t.version++;}
        Object.assign(t,{title,due,reminderEnabled:enabled});
        return t;
      });
      case 'remove-task': return change(d=>{
        getTask(d,input.id);
        d.tasks=d.tasks.filter(t=>t.id!==input.id);
        return true;
      });
      case 'complete-task': return change(d=>complete(d,input.id,!!input.completed,!!input.early));
      case 'goals-list': {
        const d=read();return [...d.goals].reverse().map(g=>progress(d,g,Date.now()));
      }
      case 'goals-action': return goalAction(input);
      case 'goals-day': return dayPoster(read(),input);
      case 'goals-poster': return poster(input);
      case 'goals-remove-empty': return change(d=>{
        const goal=getGoal(d,input.id);
        if (goal.revision!==input.revision || goal.draft || d.tasks.some(t=>t.goalId===goal.id)) throw Error('目标已有变化，请重新打开目标页。');
        d.goals=d.goals.filter(g=>g!==goal);
        return '空目标已删除。';
      });
      case 'observe':
      case 'plan':
      case 'end':
      case 'rest':
      case 'resume': return change(d=>{
        const now=Date.now();
        closeSegment(d,now);
        if (name==='observe') {
          if (input.enabled && !d.settings.consent && !input.consent) throw Error('请先确认是否开始网页计时。');
          if (input.consent) d.settings.consent=true;
          d.observing=!!input.enabled;
          if (!d.observing) {d.plan=null;d.breakUntil=0;}
        } else if (name==='plan') {
          const goal=titleOf(input.goal), duration=Number(input.minutes);
          if (!Number.isInteger(duration)||duration<1||duration>180) throw Error('请输入 1 至 180 分钟的专注时间。');
          if (d.plan) throw Error('已有一段专注正在进行。');
          d.plan={goal,started:now,until:now+duration*minute};d.observing=true;d.settings.consent=true;d.breakUntil=0;
        } else if (name==='end') {
          if (!d.plan) return true;
          addMessage(d,'assistant','这次「'+d.plan.goal+'」专注已结束。',null,{origin:'receipt'});
          d.plan=null;d.breakUntil=0;
        } else if (d.plan && name==='rest' && !d.breakUntil) {
          d.plan.until+=5*minute;d.breakUntil=now+5*minute;
        } else if (d.plan && name==='resume' && d.breakUntil) {
          d.plan.until-=Math.max(0,d.breakUntil-now);d.breakUntil=0;
        }
        tickSegment(d,now);
        return true;
      });
      case 'preview-reminder': return change(d=>addMessage(d,'assistant','这是一条测试提醒。消息会留在「看山来信」。',null,{origin:'reminder'}));
      default: return undefined;
    }
  }
  window.webJournal={read,state,change,action,nextId,complete,addTask:newTask,addMessage,notify,
    appendMessage:(role,content,proposal,extra)=>change(d=>addMessage(d,role,content,proposal,extra)),
    subscribe(fn){subscribers.add(fn);return ()=>subscribers.delete(fn);}
  };
  // Freeze migrated IDs and unfinished legacy timers even if this visit only reads the journal.
  withLock(()=>{
    if (localStorage.getItem(key)!==null) return;
    const legacy=localStorage.getItem(legacyKey);
    if (legacy!==null) localStorage.setItem(key,JSON.stringify(migrate(legacy)));
  }).catch(error=>console.warn('旧网页手帐未迁移，原有记录仍保留',error.message));
  const runTick=()=>tick().catch(error=>console.warn('网页计时或提醒未保存',error.message));
  setInterval(runTick,15000);
  window.addEventListener('pageshow',runTick);
})();
