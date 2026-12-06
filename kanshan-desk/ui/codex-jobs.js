(() => {
  const api = window.kanshan;
  const make = (tag, text) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    return node;
  };
  const button = (text, handler, primary = false) => {
    const node = make('button',text);
    node.type = 'button';
    node.className = primary ? 'inkbtn' : 'textbtn';
    node.addEventListener('click',handler);
    return node;
  };
  const names = {starting:'连接中',running:'执行中','awaiting-input':'等你回应',stopping:'正在停止',
    completed:'已完成','completed-warning':'已完成 · 子步骤有提示',failed:'未完成',unverified:'结果待核实',interrupted:'已中断','needs-input':'需要你处理'};
  const displayState = row => row.recheckable && row.state==='failed' ? 'unverified' : row.state;
  function statusLabel(row,tag) {
    const state=displayState(row), node=make(tag,names[state] || state);
    node.className='codex-outcome';
    node.dataset.state=state;
    return node;
  }
  const attemptedChecks = new Set();
  const busy = state => ['starting','running','awaiting-input','stopping'].includes(state);
  const emptyDraft = {prompt:'',evidence:'',image:null};
  // One live Codex request per desktop. Keep unfinished answers in this window
  // across polling, switching tasks and closing/reopening the progress view.
  let responseDraft = null;
  let dialog, timer, version = 0, view;
  async function open({prompt = '',evidence = '',image = null,jobId = null,draftId,turnId} = {}) {
    if (dialog?.open) dialog.close();
    const seq = ++version;
    const dlg = make('dialog');
    dialog = dlg;
    dlg.className = 'codex-jobs';
    dlg.setAttribute('aria-label','Codex 任务');
    const head = make('header'), title = make('h2','Codex 任务');
    head.append(title,button('关闭',() => dlg.close()));
    const error = make('p'); error.className = 'codex-error'; error.setAttribute('role','alert');
    const body = make('section');
    dlg.append(head,error,body);
    document.body.append(dlg);
    dlg.addEventListener('close',() => { if (dialog === dlg) { ++version; clearTimeout(timer); timer = null; dialog = null; view = null; } dlg.remove(); },{once:true});
    dlg.showModal();
    const alive = () => seq === version && dlg.open;
    const report = err => { if (alive()) error.textContent = String(err.message || err).replace(/^.*?Error: /,''); };
    const action = (name,data = {}) => api.action('codex-'+name,data);
    const remaining = () => { clearTimeout(timer); error.textContent = ''; };
    const initial = {prompt:String(prompt || ''),evidence:String(evidence || ''),image:typeof image === 'string' && image.startsWith('data:image/jpeg;base64,') ? image : null,draftId};

    async function list() {
      remaining(); view = 'list';
      title.textContent = 'Codex 任务';
      const top = button('新建任务',() => form(null,emptyDraft),true);
      body.replaceChildren(top);
      try {
        const rows = await action('list');
        if (!alive() || view !== 'list') return;
        if (!rows.length) { form(null,emptyDraft); return; }
        const items = make('div'); items.className = 'codex-list';
        for (const row of rows) {
          const b = button(row.title,() => detail(row.id)); b.append(statusLabel(row,'small')); items.append(b);
        }
        body.append(items);
      } catch (err) { report(err); }
    }
    function form(job, draft) {
      remaining(); view = 'form';
      title.textContent = job ? '追问同一任务' : '交给 Codex';
      const back = button(job ? '‹ 返回任务' : '‹ 任务记录',() => job ? detail(job.id) : list());
      const formEl = make('form');
      const promptBox = make('textarea');
      promptBox.rows = 4; promptBox.maxLength = 12000; promptBox.required = true;
      promptBox.value = draft.prompt; promptBox.placeholder = '你希望 Codex 具体完成什么？';
      const label = make('label','任务说明'); label.append(promptBox);
      formEl.append(label);
      let chosen = null;
      const folderName = make('small',job?.cwd || '请选择一个项目文件夹');
      const folderControl = button('选择目录', async () => {
        try { const next = await action('folder'); if (alive() && next) {chosen = next; folderName.textContent = next.path;} }
        catch (err) {report(err);}
      });
      const folderRow = make('div'); folderRow.className = 'codex-folder';
      if (!job) folderRow.append(folderControl);
      folderRow.append(folderName); formEl.append(folderRow);
      if (!job) {
        const line=make('div'); line.className='codex-doctor';
        const status=make('small'); status.setAttribute('role','status');
        const scope=make('small','只检查本机连接和临时目录的只读命令。检查不会创建 Codex 聊天。');
        scope.className='codex-probe-scope';scope.hidden=true;
        const check=button('检查本机连接',async()=>{
          check.disabled=true;scope.hidden=false;status.textContent='正在检查…';
          try {
            const result=await action('doctor');
            status.textContent=result.detail || (result.canExecute?'已连接，本次只读命令成功。':result.connected?'已连接，本次只读命令未通过。':'本次没有连上本机 Codex。');
          } catch(err) {status.textContent=String(err.message||err).replace(/^.*?Error: /,'');}
          finally {check.disabled=false;}
        });
        line.append(check,status,scope);formEl.append(line);
      }
      const mode = make('select');
      for (const [v,s] of [['read','只读排查'],['write','允许修改所选项目']]) {
        const opt = make('option',s); opt.value = v; mode.append(opt);
      }
      mode.value = job?.mode || 'read'; mode.disabled = !!job;
      const permission = make('label','执行权限'); permission.append(mode); formEl.append(permission);
      function evidenceChoice(caption, child, checked) {
        const check = make('input'); check.type = 'checkbox'; check.checked = checked;
        const line = make('label'); line.className = 'codex-check'; line.append(check,make('span',caption));
        formEl.append(line,child); return check;
      }
      let textCheck, imageCheck;
      if (draft.evidence) {
        const summary = make('pre',draft.evidence); summary.className = 'codex-evidence';
        textCheck = evidenceChoice('附上这段回忆',summary,true);
      }
      if (draft.image) {
        const img = make('img'); img.alt = '本次派发的圈选画面'; img.className = 'codex-preview'; img.src = draft.image;
        imageCheck = evidenceChoice('本次将这张圈图发送给本机 Codex 及其配置的模型服务商',img,false);
      }
      const submit = make('button',job ? '发送追问' : '确认派发'); submit.type = 'submit'; submit.className = 'inkbtn';
      if (!job) formEl.append(make('small','确认派发后，Codex 聊天列表会保存一条「看山 · 任务名」，后续追问沿用这条聊天。'));
      formEl.append(submit);
      formEl.addEventListener('submit',async event => {
        event.preventDefault(); error.textContent = '';
        if (!job && !chosen) { error.textContent = '请先选择工作目录。'; return; }
        if (submit.disabled) return;
        submit.disabled = true;
        try {
          const args = {prompt:promptBox.value,evidence:textCheck?.checked ? draft.evidence : '',image:imageCheck?.checked ? draft.image : null,
            ...(imageCheck?.checked && {codexImageConsent:true}),
            ...(draft.draftId != null && {draftId:draft.draftId})};
          const result = job ? await action('follow',{...args,id:job.id}) :
            await action('start',{...args,mode:mode.value,folderToken:chosen.token});
          if (alive() && formEl.isConnected) detail(result.id,result.selectedTurnId);
        } catch (err) { report(err); submit.disabled = false; }
      });
      body.replaceChildren(back,formEl);
      promptBox.focus();
    }
    async function detail(id, selectedTurnId) {
      remaining(); view = 'detail:'+id;
      title.textContent = '任务进度';
      const back = button('‹ 任务记录',list);
      const header = make('div'), requests = make('div'), history = make('div'), actions = make('div'), review = make('div');
      header.className = 'codex-job-summary'; history.className = 'codex-history'; actions.className = 'codex-actions';
      review.className='codex-recheck';review.setAttribute('aria-live','polite');
      body.replaceChildren(back,header,review,requests,actions,history);
      let previous = '', currentToken = null, scrolled = false, change = 0;
      let checking=false,checkNotice='';
      const visible = () => alive() && header.isConnected;
      function schedule() {
        clearTimeout(timer);
        timer = setTimeout(refresh,1000);
      }
      async function respond(data,controls) {
        if (!visible() || controls.some(c=>c.disabled)) return;
        const order=++change;
        clearTimeout(timer);
        error.textContent = '';
        controls.forEach(c=>{c.disabled=true;});
        try {
          const row = await action('respond',{id,...data});
          if (responseDraft?.token===data.token) responseDraft=null;
          if (visible() && order===change) render(row);
        } catch (err) {
          if (!visible() || order!==change) return;
          report(err);
          controls.forEach(c=>{c.disabled=false;});
          await refresh();
        }
      }
      function showRequest(req) {
        if ((req?.token || null)===currentToken) return;
        if (responseDraft?.token===currentToken && currentToken) responseDraft=null;
        currentToken=req?.token || null;
        requests.replaceChildren();
        if (!req) return;
        const panel=make('form'); panel.className='codex-request';
        const heading=make('h3',req.kind==='questions' ? 'Codex 想确认一下' : req.title);
        panel.append(heading); requests.append(panel);
        if (req.kind==='approval') {
          const preview=make('pre',req.detail);
          preview.className='codex-change'; panel.append(preview);
          const controls=[];
          if (req.canApprove) controls.push(button('允许本次修改',()=>respond({token:req.token,decision:'accept'},controls),true));
          else panel.append(make('small','这项额外权限需要在原生 Codex 中核对。'));
          controls.push(button('拒绝本次请求',()=>respond({token:req.token,decision:'decline'},controls)));
          const choices=make('div'); choices.className='codex-decisions'; choices.append(...controls); panel.append(choices);
          return;
        }
        if (responseDraft?.token!==req.token) responseDraft={token:req.token,values:new Map()};
        const values=responseDraft.values, fields=[];
        for (const q of req.questions) {
          const group=make('fieldset');
          group.append(make('legend',q.question));
          panel.append(group);
          const saved=values.get(q.id) || {choice:'',text:''};
          values.set(q.id,saved);
          const free=make('textarea');
          free.rows=2; free.maxLength=4000; free.value=saved.text;
          free.setAttribute('aria-label',q.question);
          free.placeholder='输入回答';
          free.addEventListener('input',()=>{saved.text=free.value;});
          let options;
          if (q.options.length) {
            options=make('select'); options.setAttribute('aria-label',q.question);
            const addOption=(value,label)=>{
              const item=make('option',label);
              item.value=value;
              options.append(item);
            };
            addOption('','请选择');
            q.options.forEach((o,index)=>addOption(String(index),o.label));
            if (q.isOther) addOption('other','自己填写');
            options.value=saved.choice;
            const hint=make('small');
            group.append(options,hint);
            const changed=()=>{
              saved.choice=options.value;
              hint.textContent=q.options[options.value]?.description || '';
              free.hidden=options.value!=='other';
            };
            options.addEventListener('change',changed);
            changed();
          }
          if (!options || q.isOther) group.append(free);
          fields.push({id:q.id,answer:()=>options && options.value!=='other' ? q.options[options.value]?.label || '' : free.value.trim()});
        }
        const submit=make('button','发送回答');
        submit.type='submit';submit.className='inkbtn';
        panel.append(submit);
        panel.addEventListener('submit',event=>{
          event.preventDefault();
          const entries=fields.map(f=>[f.id,f.answer()]);
          if (entries.some(([,answer])=>!answer)) {error.textContent='请先回答每个问题。';return;}
          void respond({token:req.token,answers:Object.fromEntries(entries)},[submit]);
        });
      }
      function render(row) {
        showRequest(row.interaction);
        const signature = JSON.stringify([row.state,row.detail,row.updated,row.threadId,row.recheckable,
          row.turns.map(t=>[t.id,t.state,t.detail,t.recheckable])]);
        if (signature !== previous) {
          previous = signature;
          const caption=(row.mode === 'read' ? '只读排查' : '项目修改')+' · '+row.cwd+(row.turns.length>1?' · 最新一轮':'');
          header.replaceChildren(make('strong',row.title),make('small',caption),
            statusLabel(row,'b'),make('span',displayState(row)==='unverified' && row.state==='failed'?'旧回执缺少该轮的最终结论。':row.detail));
          history.replaceChildren();
          for (const turn of row.turns) {
            const item = make('article'); item.append(make('b','你'),make('p',turn.prompt));
            const selected=selectedTurnId!=null && turn.id===selectedTurnId;
            if(selected){item.className='codex-selected-turn';item.setAttribute('aria-label','这条委托');}
            if (!busy(turn.state) && row.turns.length>1) {
              item.append(statusLabel(turn,'small'));
              if (turn.detail && turn.detail!==turn.result && !(turn.recheckable && turn.state==='failed'))
                item.append(make('small',turn.detail));
            }
            if (turn.result) item.append(make('b','Codex'),make('p',turn.result));
            history.append(item);
            if(selected && !scrolled) {scrolled=true;if(!row.interaction)item.scrollIntoView?.({block:'nearest'});}
          }
          const controls = [];
          if (busy(row.state)) {
            const stop = button('停止本轮',async () => {
              stop.disabled = true; const order=++change; clearTimeout(timer);
              try { const next=await action('stop',{id}); if(visible() && order===change)render(next); }
              catch (err) { if(visible() && order===change){report(err);stop.disabled=false;await refresh();} }
            });
            stop.disabled = row.state === 'stopping'; controls.push(stop);
          } else {
            controls.push(button(row.threadId ? '追问' : '重新派发',() => form(row,{prompt:row.threadId ? '' : row.turns.at(-1).prompt,evidence:'',image:null}),true));
            if (row.threadId) {
              const native = make('details'), summary = make('summary','在原生 Codex 继续');
              native.append(summary,make('small','在这个工作目录打开终端，运行'),make('code','codex resume '+row.threadId));
              controls.push(native);
            }
          }
          actions.replaceChildren(...controls);
        }
        const target=selectedTurnId==null ? row.turns.at(-1) : row.turns.find(t=>t.id===selectedTurnId);
        review.replaceChildren();
        if (checkNotice) review.append(make('small',checkNotice));
        if (target?.recheckable) {
          if (checking) review.append(make('small','正在从原生 Codex 核对这一轮的回执…'));
          else if (!attemptedChecks.has(id+'/'+target.id)) {void recheck(row,target);return;}
          else {
            review.append(button('重新核对这一轮',()=>recheck(row,target)));
          }
        }
        if (busy(row.state)) schedule();
      }
      async function recheck(row,turn) {
        if (checking || !visible()) return;
        const order=++change; clearTimeout(timer);
        checking=true;checkNotice='';attemptedChecks.add(id+'/'+turn.id);render(row);
        try {
          const updated=await action('reconcile',{id,turnId:turn.id});
          if (visible() && order===change) {checking=false;checkNotice=updated.reconcileNotice || '';render(updated);}
        } catch(err) {
          if (visible() && order===change) {
            checking=false;checkNotice='这次未能核对。'+String(err.message||err).replace(/^.*?Error: /,'');
            render(row);
          }
        } finally {checking=false;}
      }
      async function refresh() {
        const order=++change;
        try {
          const row=await action('get',{id});
          if (visible() && order===change) render(row);
        } catch(err) {if(visible() && order===change){report(err);schedule();}}
      }
      await refresh();
    }
    const hasDraft = !!(initial.prompt || initial.evidence || initial.image);
    if (jobId && hasDraft) {
      try {
        const row = await action('get',{id:jobId});
        if (alive()) form(row,initial);
      } catch (err) { report(err); }
    } else if (jobId) await detail(jobId,turnId);
    else if (hasDraft) form(null,initial);
    else await list();
  }
  window.codexDesk = Object.freeze({open});
  document.addEventListener('click',event => { if (event.target.closest?.('[data-codex-open]')) void open(); });
})();
