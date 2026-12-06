// Goal pages use the same task ids as the daily agenda. Keep an open form intact during background refresh.
const renderGoals = (() => {
  let signature='', generation=0;
  function errorText(error) { return error.message.replace(/^.*?Error: /,''); }
  function modal(title) {
    const dialog=el('dialog',undefined,'goal-dialog');
    const header=el('header',undefined,'goal-header');
    header.append(el('h2',title),button('关闭','textbtn',()=>dialog.close()));
    dialog.append(header);
    document.body.append(dialog);
    dialog.onclose=()=>dialog.remove();
    dialog.showModal();
    return dialog;
  }
  function field(label,type,value='') {
    const wrapper=el('label',undefined,'goal-field');
    const input=el(type==='textarea'?'textarea':'input');
    if (type!=='textarea') input.type=type;
    input.value=value;
    wrapper.append(el('span',label),input);
    return {wrapper,input};
  }
  async function actOnGoal(data) {
    const text=await api.action('goals-action',data);
    await load();
    return text;
  }
  function editor(goal, suggestion='') {
    const dlg=modal(goal?.total?'调整剩余计划':goal?'继续安排目标':'记下长期目标');
    const form=el('form',undefined,'goal-editor'), brief=goal?.planning?.brief || goal?.draft?.brief || goal?.brief || {};
    let id=goal?.id;
    const title=field('想达成什么目标','text',brief.title || '');
    title.input.required=true; title.input.maxLength=120;
    const deadline=field('截止日期','date',brief.deadline || '');
    deadline.input.min=dayKey(Date.now());
    const minutes=field('每日预算（分钟）','number',brief.minutes || '');
    minutes.input.min=1; minutes.input.max=1440;
    const availability=field('方便安排在哪些日子或时段','text',brief.availability || '');
    availability.input.placeholder='例如 周一到周五 19:00–20:00'; availability.input.maxLength=400;
    const instruction=field('想怎样调整','textarea',suggestion || goal?.planning?.instruction || '');
    instruction.input.maxLength=600;
    const pair=el('div',undefined,'goal-pair');
    pair.append(deadline.wrapper,minutes.wrapper);
    form.append(title.wrapper,pair,availability.wrapper);
    if(goal) form.append(instruction.wrapper);
    const manual=el('details',undefined,'goal-manual');
    manual.append(el('summary','自己填写步骤'));
    const items=el('div');
    function addStep(step) {
      const row=el('div',undefined,'goal-manual-step');
      const what=field('具体行动','text',step?.title || '');
      const when=field('提醒时间','datetime-local',step?.due?localInput(step.due):'');
      const length=field('预计分钟','number',step?.minutes || '');
      length.input.min=1; length.input.max=1440; what.input.maxLength=150;
      row.append(what.wrapper,when.wrapper,length.wrapper,button('移除','textbtn',()=>row.remove()));
      items.append(row);
    }
    for (const step of goal?.draft?.steps || goal?.steps.filter(s=>s.completed==null) || []) addStep(step);
    if(!items.children.length) addStep();
    manual.append(items,button('＋ 加一步','textbtn',()=>addStep()));
    const info=el('p',undefined,'goal-message');
    info.setAttribute('role','status');
    if(goal?.planning?.question) info.textContent=goal.planning.question;
    const submit=el('button','请看山拟草案','inkbtn');
    submit.type='submit';
    const local=el('button','预览手写草案','inkbtn'); local.type='submit';
    manual.append(local);
    form.append(manual,info,submit); dlg.append(form);
    form.onsubmit=async e=>{
      e.preventDefault();
      const handwritten=e.submitter===local;
      const data={action:id?'goal_plan':'goal_start',id,title:title.input.value.trim(),deadline:deadline.input.value,
        minutes:minutes.input.value?Number(minutes.input.value):undefined,availability:availability.input.value,instruction:instruction.input.value};
      if (handwritten) {
        data.steps=[...items.children].map(row=>{
          const [name,time,budget]=row.querySelectorAll('input');
          return {title:name.value,due:time.value,minutes:Number(budget.value)};
        });
        if (!data.steps.length || data.steps.some(step=>!step.title.trim() || !step.due || !step.minutes)) {
          info.textContent='请把每一步的行动、提醒时间和预计分钟填完整。'; return;
        }
      }
      submit.disabled=local.disabled=true;
      info.textContent=handwritten?'正在核对时间…':'正在准备草案…';
      try {
        const message=await actOnGoal(data);
        const updated=await api.action('goals-list');
        const current=updated.find(g=>id?g.id===id:g.title===data.title);
        id=current?.id || id;
        if(current?.draft && message.includes('确认后才写入日程')) {dlg.close(); return;}
        info.textContent=message;
      } catch(error) {
        info.textContent=errorText(error);
        // A target is intentionally retained even when the model is offline.
        if(!id) {const saved=await api.action('goals-list').catch(()=>[]); id=saved.find(g=>g.title===data.title)?.id;}
        void load();
      } finally {submit.disabled=local.disabled=false;}
    };
  }
  function poster(goal) {
    const daily=!goal;
    const dlg=modal(daily?'时间打卡海报':'目标打卡海报');
    const group=el('div',undefined,'goal-poster');
    const canvas=el('canvas');canvas.setAttribute('aria-label','打卡海报预览');
    const controls=el('div'), title=field('海报标题','text',daily?'我的时间手记':goal.title);
    title.input.maxLength=65;
    const day=field('足迹日期','date',dayKey(Date.now()));day.input.max=dayKey(Date.now());
    const theme=el('select'), themeLabel=el('label',undefined,'goal-field');
    const themes=[['ink','松墨'],['lake','青湖'],['dusk','暮色']];
    for(const [id,name] of themes) {
      const o=el('option',name);o.value=id;theme.append(o);
    }
    themeLabel.append(el('span','配色'),theme);
    const show=el('input');show.type='checkbox';show.checked=true;
    const label=el('label',undefined,'goal-check');label.append(show,document.createTextNode(daily?'展示主要活动时段':'展示最近完成的任务'));
    const showTasks=el('input');showTasks.type='checkbox';showTasks.checked=true;
    const tasksLabel=el('label',undefined,'goal-check');tasksLabel.append(showTasks,document.createTextNode('展示当天打卡的任务'));
    let source=goal, seq=0;
    function repaint(){if(source) drawGoalPoster(canvas,source,title.input.value,show.checked,Date.now(),theme.value);}
    async function getDay(){
      const revision=++seq;
      save.disabled=true;source=null;
      canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);
      if (!day.input.validity.valid || !day.input.value) return;
      try {
        const card=await api.action('goals-day',{day:day.input.value,showDetails:show.checked,showTasks:showTasks.checked});
        if(revision!==seq || !dlg.open) return;
        source=card;repaint();save.disabled=false;
      } catch(error){if(revision===seq) note(errorText(error));}
    }
    title.input.oninput=theme.onchange=repaint;
    show.onchange=daily?getDay:repaint;
    showTasks.onchange=getDay;
    day.input.onchange=getDay;
    const save=button('保存 PNG…','inkbtn',async()=>{
      save.disabled=true;
      try {const out=await api.action('goals-poster',{id:goal?.id,kind:daily?'day':'goal',day:day.input.value,
        title:title.input.value,theme:theme.value,showSteps:show.checked,showTasks:daily && showTasks.checked});if(out.saved) note('打卡海报已保存。');}
      catch(error){note(errorText(error));}finally{save.disabled=false;}
    });
    if(daily) controls.append(day.wrapper);
    controls.append(title.wrapper,themeLabel,label);
    if(daily) controls.append(tasksLabel);
    controls.append(save);group.append(canvas,controls);dlg.append(group);
    if(daily) void getDay(); else repaint();
  }
  async function checkStep(step,completed,early=false) {
    const feedback=await api.action('complete-task',{id:step.id,completed,early});
    await load();
    if (feedback) note(feedback);
  }
  function earlyCheck(step) {
    const dlg=modal('提前打卡');
    const confirm=button('确认提前打卡','inkbtn',async()=>{
      confirm.disabled=true;
      try {await checkStep(step,true,true);dlg.close();}
      catch(error){note(errorText(error));confirm.disabled=false;}
    });
    dlg.append(el('h3',step.title),el('p','原定 '+dateText(step.due)+'。现在确认会按今天记录打卡。'),confirm);
  }
  function render(goals) {
    const page=$('goals');
    const head=el('div',undefined,'goal-header');
    const actions=el('div',undefined,'goal-choices');
    actions.append(button('时间打卡海报 ↗','textbtn',()=>poster()),button('＋ 记下目标','inkbtn',()=>editor()));
    head.append(el('h1','长期目标'),actions);
    page.replaceChildren(head);
    if(!goals.length) page.append(el('p','你最近想完成什么？可以记下目标和截止日期，和看山一起安排第一步。','goal-empty'));
    for(const g of goals){
      const section=el('article',undefined,'goal-article'), top=el('div',undefined,'goal-header');
      top.append(el('h2',g.title),button('打卡海报 ↗','textbtn',()=>poster(g)));section.append(top);
      const stats=el('p',(g.brief.deadline?'截至 '+g.brief.deadline+'　':'')+'已完成 '+g.done+' / '+g.total+' 步　·　连续打卡 '+g.streak+' 天','goal-stats');
      section.append(stats);
      if (g.nextStep) {
        const next=el('div',undefined,'goal-next');
        const future=g.nextPeriod==='future';
        next.append(el('small',g.todayStatus),el('strong',g.nextStep.title),el('span',g.nextWhen||'待安排'));
        const check=button(future?'提前打卡…':'完成并打卡',future?'textbtn':'inkbtn',async()=>{
          if(future) return earlyCheck(g.nextStep);
          check.disabled=true;
          try {await checkStep(g.nextStep,true);}
          catch(error){note(errorText(error));check.disabled=false;}
        }); next.append(check);section.append(next);
        if (g.nextStep.due && g.nextStep.due<=Date.now()) {
          const later=button('把这一步推迟 15 分钟','textbtn',async()=>{
            later.disabled=true;
            try {note(await actOnGoal({action:'goal_postpone',id:g.id,taskId:g.nextStep.id,minutes:15}));}
            catch(error){note(errorText(error));later.disabled=false;}
          });section.append(later);
        }
      } else if(g.total) section.append(el('p',g.todayComplete?'今日打卡目标已完成 · 全部步骤已完成':'全部步骤已完成'));
      if (g.adjustment && !g.draft) {
        const box=el('aside',undefined,'goal-draft');
        const dismiss=button('先按原计划','textbtn',async()=>{
          dismiss.disabled=true;try{await actOnGoal({action:'goal_dismiss_advice',id:g.id});}
          catch(error){note(errorText(error));dismiss.disabled=false;}
        });
        box.append(el('p','这个目标的提醒接连推迟了几次。要把下一步拆小，或改到更方便的时段吗？'),
          button('预览调整','inkbtn',()=>editor(g,'最近几次提醒都推迟了，优先把下一步拆成更小的行动。')),dismiss);
        section.append(box);
      }
      if(g.total) {
        const details=el('details',undefined,'goal-steps');details.append(el('summary','查看全部 '+g.total+' 个步骤'));
        for(const s of g.steps) {
          if (s.completed==null && s.due!=null && dayKey(s.due)>dayKey(Date.now())) {
            const row=el('div',undefined,'goal-task');
            row.append(el('span',s.title),el('small',dateText(s.due)),button('提前打卡…','textbtn',()=>earlyCheck(s)));
            details.append(row);
            continue;
          }
          const row=el('label',undefined,'goal-task'), check=el('input');
          check.type='checkbox';check.checked=s.completed!=null;
          check.onchange=async()=>{check.disabled=true;try{await checkStep(s,check.checked);}
            catch(error){check.checked=!check.checked;note(errorText(error));}finally{check.disabled=false;}};
          row.append(check,el('span',s.title),el('small',s.due?dateText(s.due):'待安排'));details.append(row);
        }
        section.append(details);
      }
      if(g.draft){
        const draft=el('div',undefined,'goal-draft');
        draft.append(el('h3',g.planning?'上次生成的草案':g.total?'剩余计划调整草案':'计划草案'),
          el('p',(g.total?'当前还有 '+(g.total-g.done)+' 步待做，确认后改为 ':'确认后安排 ')+g.draft.steps.length+' 步。'+
            (g.done?'已完成的 '+g.done+' 步保留。':'')));
        const proposed=el('ol');
        for(const s of g.draft.steps){const r=el('li');r.append(el('span',s.title),el('small',dateText(s.due)+' · '+s.minutes+' 分钟'));proposed.append(r);}
        const choices=el('div',undefined,'goal-choices');
        for(const [action,caption] of [['goal_confirm',g.planning?'按上次草案写入日程':'确认写入日程'],['goal_discard','放下草案']]) {
          const btn=button(caption,action==='goal_confirm'?'inkbtn':'textbtn',async()=>{
            btn.disabled=true;
            try {note(await actOnGoal({action,id:g.id,token:g.draft.token}));}catch(error){note(errorText(error));btn.disabled=false;}
          });choices.append(btn);
        }
        draft.append(proposed,choices);section.append(draft);
      }
      if(g.planning) section.append(el('p',g.planning.question || '已保存这轮规划条件，可以接着拟草案。','goal-stats'));
      section.append(button(g.planning?'继续这轮规划':g.total?'调整剩余计划':g.draft?'修改草案':'继续规划','textbtn',()=>editor(g)));
      if (!g.total && !g.draft) section.append(button('删除空目标','textbtn',async()=>{
        try {note(await api.action('goals-remove-empty',{id:g.id,revision:g.revision}));await load();}
        catch(error){note(errorText(error));}
      }));
      page.append(section);
    }
  }
  async function load() {
    const current=++generation;
    try {const list=await api.action('goals-list');if(current===generation) render(list);}
    catch(error){if(current===generation){signature='';note(errorText(error));}}
  }
  return function(tasks=[],revision=0){
    const key=JSON.stringify([revision,dayKey(Date.now()),tasks.map(t=>[t.id,t.title,t.due,t.completed])]);
    if(key===signature) return;
    signature=key;void load();
  };
})();
