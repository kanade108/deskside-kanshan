const $ = (id) => document.getElementById(id);
const api = window.kanshan;
const el = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  if (cls) n.className = cls;
  return n;
};
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (value) => {
  const d = new Date(value);
  return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-');
};
const clockText = (value) => {
  const d = new Date(value);
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
};
const localInput = (value) => dayKey(value) + 'T' + clockText(value);
const dateText = (value) =>
  new Date(value).toLocaleString('zh-CN', {
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
let noticeTimer;
function note(text) {
  const n = $('notice');
  n.textContent = text;
  n.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    n.hidden = true;
  }, 4700);
}
async function act(name, data = {}) {
  try {
    await api.action(name, data);
    return true;
  } catch (error) {
    note(error.message.replace(/^.*?Error: /, ''));
    return false;
  }
}
function bindRegionPicker(trigger,onPick) {
  const sourcePicker=$('sourcePicker'), sourceChoice=$('sourceChoice'), whole=$('sourceWhole');
  let sourceOptions=[], sourceRevision=0;
  function sourceHint() {
    const target=sourceChoice.value && sourceOptions[Number(sourceChoice.value)];
    $('sourceUse').disabled=!target;
    if (whole) whole.disabled=!target;
    $('sourceStatus').textContent=!target ? '请选择要查看的来源。' : whole
      ? '选整个画面可直接预览这一帧，圈选可以只保留需要的部分。'
      : target.kind==='display' ? '框选这块显示器上此刻可见的内容。'
      : '框选这个窗口，也可以在选好后持续盯这里。';
  }
  async function loadSources() {
    const request=++sourceRevision;
    sourceOptions=[];if (whole) whole.disabled=true;sourceChoice.replaceChildren();$('sourceUse').disabled=true;
    $('sourceStatus').textContent='正在查找可用窗口…';
    try {
      const choices=await api.action('region-sources');
      if (!sourcePicker.open || request!==sourceRevision) return;
      const empty=document.createElement('option');empty.value='';empty.textContent='选择来源…';sourceChoice.append(empty);
      for(const [label,kind,rows] of [['应用窗口','window',choices.windows],['显示器','display',choices.displays]]) {
        if (!rows.length) continue;
        const group=document.createElement('optgroup');group.label=label;
        for(const row of rows) {
          const option=document.createElement('option');
          option.value=String(sourceOptions.length);sourceOptions.push({...row,kind});
          option.textContent=kind==='window' ? row.app+' · '+row.title : row.label;
          group.append(option);
        }
        sourceChoice.append(group);
      }
      sourceChoice.value='';sourceHint();sourceChoice.focus();
    } catch(error){if (sourcePicker.open && request===sourceRevision) $('sourceStatus').textContent=error.message.replace(/^.*?Error: /,'');}
  }
  trigger.onclick=()=>{sourcePicker.showModal();void loadSources();};
  sourceChoice.onchange=sourceHint;
  $('sourceRefresh').onclick=loadSources;
  $('sourceCancel').onclick=()=>sourcePicker.close();
  sourcePicker.addEventListener('close',()=>{void act('region-sources-closed');});
  async function take(full){
    const choice=sourceChoice.value && sourceOptions[Number(sourceChoice.value)];
    if (!choice) return;
    sourcePicker.close();trigger.disabled=true;
    try {
      const chosen=await api.action('select-region',full?{...choice,whole:true}:choice);
      if (chosen) await onPick(chosen);
    } catch(error){note(error.message.replace(/^.*?Error: /,''));}
    finally {trigger.disabled=false;}
  }
  $('sourceUse').onclick=()=>take(false);
  if (whole)whole.onclick=()=>take(true);
  return sourcePicker;
}

function button(text, cls, onClick) {
  const b = el('button', text, cls);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}
function showZhihu(n, row, opened, discussion) {
  const {entries, mode, query, digest} = row.proposal;
  const hot = mode === 'hot' || (!mode && query === '知乎热榜');
  const open = entry => act('zhihu-source', {url:entry.url});
  const body = el('p');
  n.append(body);
  if (mode==='discuss' && entries[0]) {
    const question=entries[0];
    body.textContent=row.proposal.sampleDate?'知乎讨论示例 · '+row.proposal.sampleDate+' 收录':'知乎上有人问';
    const card=el('div',undefined,'receipt');
    const opinion=el('textarea');
    opinion.maxLength=400;opinion.rows=2;opinion.placeholder='先写一句自己的看法（可选）';opinion.setAttribute('aria-label',opinion.placeholder);
    const compare=button('看看答主怎么说','inkbtn',async()=>{
      compare.disabled=true;
      try {
        const text=opinion.value.trim();
        const ok=discussion ? await discussion.compare(text) : await act('zhihu-question-answers',{id:row.id,opinion:text});
        if (ok && opinion.value.trim()===text) opinion.value='';
      }
      finally {compare.disabled=false;labelCompare();}
    });
    const labelCompare=()=>{compare.textContent=discussion && opinion.value.trim()?'听看山点评我的想法':'看看答主怎么说';};
    opinion.addEventListener('input',labelCompare);
    card.append(el('b',question.title),opinion,compare,button('去知乎参与讨论 ↗','textbtn',()=>open(question)));
    n.append(card);
    return;
  }
  if (mode==='answers' && !digest && entries.length) {
    body.textContent=row.content;
    if (row.proposal.sampleDate) n.append(el('small','答主观点节选 · '+row.proposal.sampleDate+' 收录'));
    const list=el('ol',undefined,'zhihu-answers');
    for (const [i,entry] of entries.entries()) {
      const item=el('li'),summary=entry.summary || '';
      if (summary) item.append(el('span',summary.length>110?summary.slice(0,110)+'…':summary));
      item.append(button((entry.author || '回答 '+(i+1))+' · 原文 ↗','textbtn',()=>open(entry)));
      list.append(item);
    }
    n.append(list);
    if (!discussion && entries.some(e=>e.summary) && !row.proposal.sampleDate)
      n.append(button('整理这几种看法','textbtn zhihu-organize',()=>act('zhihu-summarize',{id:row.id})));
    return;
  }
  if (hot && entries.length) {
    body.textContent = '知乎热榜';
    const list = el('ol',undefined,'zhihu-ranking');
    for (const entry of entries) {
      const item = el('li');
      item.append(button(entry.title,'textbtn',()=>open(entry)));
      list.append(item);
    }
    n.append(list);
    return;
  }
  if (digest) {
    for (const part of row.content.split(/(\[[1-9]\d*\])/g)) {
      const index = /^\[(\d+)\]$/.exec(part);
      const entry = index && entries[Number(index[1])-1];
      if (!entry) { body.append(part); continue; }
      const link = button(part,'zhihu-citation',()=>open(entry));
      link.title = '来源 '+index[1]+' · '+entry.title;
      link.setAttribute('aria-label',link.title);
      body.append(link);
    }
  } else if (discussion && mode==='search' && entries.some(entry=>entry.summary?.trim())) {
    body.textContent='搜到 '+entries.length+' 条与「'+query+'」相关的来源。';
  } else body.textContent = row.content;
  if (!entries.length) return;
  const details = el('details',undefined,'zhihu-sources');
  details.open = opened;
  details.append(el('summary','查看 '+entries.length+' 条来源'));
  const list = el('ol');
  for (const entry of entries) {
    const item = el('li');
    item.append(button(entry.title+' ↗','textbtn',()=>open(entry)));
    if (entry.author) item.append(el('small',entry.author));
    if (entry.summary) item.append(el('p',entry.summary));
    list.append(item);
  }
  details.append(list);
  n.append(details);
  if (!discussion && !digest && !hot && entries.some(entry=>entry.summary?.trim())) {
    const organize = button('整理这次结果','textbtn zhihu-organize',async()=>{
      organize.disabled = true;
      organize.textContent = '正在整理…';
      try { await act('zhihu-summarize',{id:row.id}); }
      finally { organize.disabled = false; organize.textContent = '整理这次结果'; }
    });
    n.append(organize);
  }
}

const privatePanels=new Map();
let privateObserver;
function closePrivatePanels() {for (const close of [...privatePanels.values()]) close();}
api.onClosePrivate?.(closePrivatePanels);
document.addEventListener('visibilitychange',()=>{if(document.hidden) closePrivatePanels();});
function showPrivateZhihu(article,row) {
  const feedback=row.proposal.mode==='feedback';
  const details=el('details',undefined,'zhihu-sources');
  const list=el('div');
  details.append(el('summary',feedback?'查看这篇作品的读者反馈':'查看匹配的知乎收藏'),list);
  article.append(details);
  const viewId=crypto.randomUUID();
  let revision=0,expiry;
  function close() {
    revision++;clearTimeout(expiry);
    details.open=false;list.replaceChildren();
    if (privatePanels.delete(details)) void api.action('zhihu-private-close',{id:row.id,viewId}).catch(()=>{});
    if (!privatePanels.size) {privateObserver?.disconnect();privateObserver=null;}
  }
  details.ontoggle=async()=>{
    if (!details.open) {close();return;}
    privatePanels.set(details,close);
    if (!privateObserver) {
      privateObserver=new MutationObserver(()=>{for(const [panel,release] of privatePanels) if(!panel.isConnected) release();});
      privateObserver.observe(document.documentElement,{childList:true,subtree:true});
    }
    const request=++revision;
    try {
      const card=await api.action('zhihu-private-preview',{id:row.id,viewId});
      if (!details.open || request!==revision) return;
      if (!card) {list.append(el('p','这次的临时结果已过期，可以重新查询。'));return;}
      expiry=setTimeout(close,Math.max(0,card.expiresAt-Date.now()));
      if (card.scope) list.append(el('small',card.scope));
      if (!card.entries.length) list.append(el('p',feedback?'这篇作品暂时没有可读的评论。':'在这次查看的收藏中没有找到匹配内容。'));
      for (const item of card.entries) {
        const block=el('div',undefined,'receipt');
        if (feedback) block.append(el('b',item.title));
        else block.append(button(item.title+' ↗','textbtn',()=>act('zhihu-source',{url:item.url})));
        if (item.author) block.append(el('small',item.author));
        if (item.summary) block.append(el('p',item.summary));
        list.append(block);
      }
      if (feedback && card.sourceUrl) list.append(button('去原作品回复 ↗','textbtn',()=>act('zhihu-source',{url:card.sourceUrl})));
    } catch(error) {
      if (details.open && request===revision) list.replaceChildren(el('p',error.message));
    }
  };
}
const messageViews = new WeakMap();
const letterOrigin = {reminder:'待办提醒',plan:'计划简报',companion:'桌边搭话',receipt:'手帐回执',observation:'历史进度询问','task-context':'待办核对','checkin-review':'打卡提醒',goal:'目标手帐'};
function showCheckinReview(article,row) {
  const task=row.proposal;
  const card=el('div',undefined,'receipt completion-card');
  article.append(card);
  card.append(el('b',task.title),el('small',[task.goal,task.due?dateText(task.due):'待安排'].filter(Boolean).join(' · ')));
  if (task.reportedDone && row.action_taken===0) card.append(el('div','记住了，你说这项已经做完了。要在手帐里勾上吗？'));
  if (task.evidence) card.append(el('div',clockText(task.observedAt)+' 观察到：'+task.evidence));
  if (row.action_taken!==0 || Date.now()>=task.expiresAt) {
    card.append(el('small',row.action_taken===1?'已手动打卡':row.action_taken===-1?'已略过':'这张卡已失效，可到手帐查看当前任务。'));
    return;
  }
  const early=task.due && dayKey(task.due)>dayKey(Date.now());
  const confirm=button(early?'提前打卡':'确认打卡',early?'textbtn':'inkbtn',()=>decide('confirm'));
  const dismiss=button('先不用','textbtn',()=>decide('dismiss'));
  card.append(confirm,dismiss);
  async function decide(decision) {
    confirm.disabled=dismiss.disabled=true;
    try {
      const state=await api.action('checkin-review-answer',{id:row.id,decision,early:Boolean(early)});
      if (state===-2) note('任务已变更或这张卡已过期。');
    } catch(error) { note(error.message); confirm.disabled=dismiss.disabled=false; }
  }
}
function showPastCompletion(article,row) {
  const {title,evidence,observedAt} = row.proposal;
  const card = el('div',undefined,'receipt completion-card');
  const status = row.action_taken === 1 ? '当时已确认完成' :
    row.action_taken === -1 ? '当时回复「还在做」' : '这条询问已归档';
  card.append(el('b',title),el('small',clockText(observedAt)+' 观察到'),el('div',evidence),el('small',status));
  article.append(card);
}
function displayMessages(box, rows, brief = false) {
  const scroller = brief ? box.closest('.scroll') || box : box;
  const nearEnd = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 70;
  const top = scroller.getBoundingClientRect().top;
  const previous = messageViews.get(box) || new Map(), next = new Map();
  const anchor = [...previous].find(([,view]) => view.node.getBoundingClientRect().bottom > top);
  const anchorOffset = anchor?.[1].node.getBoundingClientRect().top;
  for (const [index,row] of rows.entries()) {
    const p = row.proposal;
    if (row.origin==='zhihu' || row.origin==='zhihu-private' || p?.kind==='zhihu' || p?.kind==='zhihu-private') continue;
    const id = row.id ?? index, signature = JSON.stringify(row), old = previous.get(id);
    if (old?.signature === signature) { next.set(id,old); continue; }
    const n = el('article', undefined, 'letter ' + row.role);
    n.dataset.messageId = String(id);
    if (brief && row.sent_at) {
      const time = el('time',new Date(row.sent_at).toLocaleString('zh-CN',{
        year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false,
      }));
      n.append(time);
    }
    const label = letterOrigin[row.origin];
    n.append(el('strong', row.role === 'user' ? '我' : label ? '刘看山 · '+label : '刘看山'));
    if (p?.kind==='checkin-review') showCheckinReview(n,row);
    else if (p?.kind==='completion-check') showPastCompletion(n,row);
    else n.append(el('p',row.content));
    if (row.origin==='companion' && p?.taskRef) n.append(el('small','手帐事项 · '+p.taskRef.title));
    const observationLabel=p?.observationBasis==='summary' ? '参考的观察记录' : p?.observationBasis==='frame' ? '参考的画面' : '';
    if (observationLabel && p.kind==='observation') n.append(el('small',observationLabel+' · '+dateText(p.observedAt)));
    if (p?.kind==='codex') {
      n.append(button(p.prompt ? '检查委托内容 ↗' : '查看任务与追问 ↗','textbtn',async()=>{
        try {
          const image=p.imageKey ? await api.action('region-preview',{id:p.imageKey}) : null;
          if (p.imageKey && !image) note('原选区已过期，此次仅附文字。');
          await window.codexDesk.open({jobId:p.jobId,turnId:p.turnId,draftId:p.prompt ? row.id : undefined,
            prompt:p.prompt,evidence:p.evidence,image});
        } catch (error) {note(error.message);}
      }));
    } else if (p?.kind === 'files') n.append(button('查看旧清单 ↗', 'textbtn', () => filePreview(p.files)));
    else if (p?.kind === 'sources' || p?.kind === 'recall') {
      const card = el('div', undefined, 'receipt');
      if (p.kind === 'recall') {
        const basis = p.imageCount ? '已核对 ' + p.imageCount + ' 张截图' : p.basis === 'none' ? '未取得所需资料' : '文字足迹';
        card.append(el('small',basis));
      }
      for (const source of p.sources)
        card.append(button((observationLabel || '画面')+' '+dateText(source.at)+' ↗', 'textbtn', () => openVisualFrame(source.id)));
      if (p.kind==='recall' && p.basis!=='none')
        card.append(button('交给 Codex…','textbtn',()=>window.codexDesk.open({evidence:row.content})));
      n.append(card);
    } else if (p?.kind === 'task-proposal' || p?.kind === 'receipt') {
      const isReceipt = p.kind === 'receipt';
      const items = isReceipt ? [p] : p.items;
      const card = el('div', undefined, 'receipt');
      for (const item of items)
        card.append(el('div', (item.due ? dateText(item.due) + ' · ' : '待安排 · ') + item.title +
          (item.due && item.reminderEnabled===false ? '（到点提醒已关闭）' : '')));
      if (isReceipt && row.action_taken === -1) card.append(el('small', '已撤回'));
      else if (isReceipt || row.action_taken === 1)
        card.append(
          button('已写入 · 查看手帐 ↗', 'textbtn', () =>
            act('route', { page: 'today', date: dayKey(items[0].due || Date.now()) }),
          ),
        );
      else if (row.action_taken === -1) card.append(el('small', '已略过'));
      else
        card.append(
          button('写入手帐', 'inkbtn', () => act('proposal', { id: row.id, accepted: true })),
          button('略过', 'textbtn', () => act('proposal', { id: row.id, accepted: false })),
        );
      if (isReceipt && !p.existing && row.action_taken === 0)
        card.append(button('撤回', 'textbtn', () => act('undo-receipt', { id: row.id })));
      n.append(card);
    }
    next.set(id,{node:n,signature});
  }
  const keep = new Set([...next.values()].map(view => view.node));
  for (const child of [...box.children]) if (!keep.has(child)) child.remove();
  let index = 0;
  for (const {node} of next.values()) {
    if (box.children[index] !== node) box.insertBefore(node,box.children[index] || null);
    index++;
  }
  messageViews.set(box,next);
  if (!next.size)
    box.append(
      el(
        'div',
        brief ? '这里收着你和看山说过的话，也会留下它主动发来的提醒。' : '我在。今天想聊点什么？',
        'empty',
      ),
    );
  const visibleIds = [...next.keys()];
  const appended = next.size && !previous.has(visibleIds.at(-1));
  if (appended && nearEnd && (!brief || previous.has(visibleIds[0]))) scroller.scrollTop = scroller.scrollHeight;
  else if (anchor && next.has(anchor[0])) {
    scroller.scrollTop += next.get(anchor[0]).node.getBoundingClientRect().top - anchorOffset;
  }
}
async function openVisualFrame(id) {
  try {
    const frame = await api.action('visual-frame', { id });
    const dlg = el('dialog', undefined, 'visual-dialog');
    const img = el('img', undefined, 'visual-image');
    img.alt = '保存的桌面画面';
    img.src = frame.url;
    dlg.append(el('h2', dateText(frame.at) + ' 的画面'), img,
      button('查看原尺寸', 'textbtn', () => img.classList.toggle('actual-size')),
      button('附图交给 Codex…','textbtn',()=>{dlg.close();void window.codexDesk.open({image:frame.url,evidence:dateText(frame.at)+' 的回忆画面'});}),
      button('关闭', 'textbtn', () => dlg.close()));
    document.body.append(dlg);
    dlg.onclose = () => dlg.remove();
    dlg.showModal();
  } catch (error) { note(error.message.replace(/^.*?Error: /, '')); }
}
async function filePreview(id) {
  let p;
  try {
    p = await api.action('file-preview', { id });
  } catch (error) {
    note(error.message);
    return;
  }
  const dlg = el('dialog'),
    close = button('关闭', 'textbtn', () => dlg.close());
  dlg.append(el('h2', '以前的文件整理'), el('small', p.folder));
  const list = el('div', undefined, 'filelist');
  for (const i of p.items) list.append(el('div', i.name + (i.moved ? ' · 已归入' + i.group : ' · 无需撤回')));
  dlg.append(list);
  const actions = el('div', undefined, 'dialogActions');
  actions.append(close);
  if (p.items.some(item => item.moved)) {
    const apply = button('撤回整理', 'inkbtn', async () => {
      apply.disabled = true;
      try {
        note(await api.action('file-undo', { id }));
        dlg.close();
      } catch (error) {
        note(error.message);
        apply.disabled = false;
      }
    });
    actions.append(apply);
  }
  dlg.append(actions);
  document.body.append(dlg);
  dlg.onclose = () => dlg.remove();
  dlg.showModal();
}
