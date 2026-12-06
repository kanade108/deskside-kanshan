let state,
  route = 'today',
  selected = dayKey(Date.now()),
  editing = null,
  prefsLoaded = false;
let reportVersion = 0,
  agendaSignature = '',
  letterSignature = '';
let lastReport;
let prefsSaving = false;
let modeNeedsKey = false;
let letterPage = null, lastLivePage = null, lettersLoading = false;
let lettersVisit = 0;
const names = { today: '日程手帐', goals:'目标与打卡', activity: '时间足迹', letters: '看山来信', settings: '偏好设置' };
const asDate = (key) => new Date(key + 'T12:00:00');
names.community = '知乎讨论';
names.screen = '画面观察';
function offset(date, n) {
  const v = new Date(date);
  v.setDate(v.getDate() + n);
  return v;
}
function navigate(next, date) {
  if (next==='codex') { void window.codexDesk.open(date ? {jobId:date} : {}); return; }
  const connectModel = next === 'model';
  const personaPage = next === 'persona';
  const newTask = next === 'new-task';
  const todayActivity = next === 'today-activity';
  if (newTask && $('taskDialog').open) {
    $('taskName').focus();
    return;
  }
  if (newTask || todayActivity) {
    next = newTask ? 'today' : 'activity';
    date = dayKey(Date.now());
  }
  if (connectModel || personaPage) next = 'settings';
  if (next === 'today' && date) selected = date;
  if (next === 'activity' && (date || route === 'today')) $('reportDate').value = date || selected;
  if (!names[next]) return;
  if (route !== 'settings' && next === 'settings') prefsLoaded = false;
  if (next === 'activity' || route === 'activity')
    void act('footprint-visible', {date:next === 'activity' ? $('reportDate').value : null});
  const enteringLetters = next === 'letters' && route !== 'letters';
  if (route==='community' && next!==route) {
    desktopCommunity.leave?.();
    closePrivatePanels();
  }
  if (route === 'letters' && next !== route) {
    lettersVisit++;
    letterPage = lastLivePage = null;
    lettersLoading = false;
  }
  if (route === 'screen' && next !== route) window.desktopScreen?.leave();
  route = next;
  api.didNavigate?.(route);
  if (next==='community') void desktopCommunity.load(Number.isSafeInteger(date) ? date : undefined);
  $('communityAuth').hidden = route !== 'community';
  $('quick').hidden = route === 'community';
  for (const id of Object.keys(names)) $(id).hidden = id !== route;
  for (const button of document.querySelectorAll('.rail [data-route]')) {
    const active=button.dataset.route===route;
    button.classList.toggle('active',active);
    button.ariaCurrent=active?'page':null;
  }
  $('crumb').textContent = names[route];
  document.querySelector('.scroll').scrollTop = 0;
  render();
  if (enteringLetters) {
    const scroller = document.querySelector('.scroll');
    scroller.scrollTop = scroller.scrollHeight;
  }
  if (newTask) openTask(null);
  if (todayActivity && document.querySelector('dialog[open]')) note('关闭当前弹窗即可查看今天的足迹。');
  if (connectModel) { $('modelDetails').open=true; requestAnimationFrame(() => $('key').focus()); }
  if (personaPage) { $('personaDetails').open=true; requestAnimationFrame(() => $('personaMode').focus()); }
}
document.querySelectorAll('[data-route]').forEach((b) => (b.onclick = () => navigate(b.dataset.route)));
$('prefs').addEventListener('invalid',event=>{
  const section=event.target.closest('details');
  if (section) section.open=true;
},true);
async function loadFileHistory() {
  try {
    const rows = await api.action('file-history');
    $('fileHistory').hidden = !rows.length;
    $('fileHistoryList').replaceChildren(...rows.map(row => button(row.folder, 'textbtn', () => filePreview(row.id))));
  } catch (error) { note(error.message); }
}
$('quick').onclick = $('reply').onclick = () => act('quick');
async function openLetterPage(direction) {
  if (lettersLoading) return;
  const rows = letterPage?.rows || state.chat;
  if (!rows.length) return;
  const visit = lettersVisit;
  lettersLoading = true;
  updateLetterButtons();
  try {
    const page = await api.action('letter-page',{direction,first:rows[0].id,
      cursor:direction === 'before' ? rows[0].id : rows.at(-1).id});
    if (visit !== lettersVisit) return;
    if (page.rows.length) letterPage = page;
    if (route === 'letters' && direction !== 'refresh') document.querySelector('.scroll').scrollTop = 0;
  } catch (error) { if (visit === lettersVisit) note(error.message); }
  finally {
    if (visit === lettersVisit) {
      lettersLoading = false;
      if (route === 'letters') renderLetters();
    }
  }
}
function updateLetterButtons() {
  const older = letterPage ? letterPage.hasOlder : state.chatHasOlder;
  $('letterPages').hidden = !older && !letterPage;
  $('earlierLetters').hidden = !older;
  $('newerLetters').hidden = !letterPage || letterPage.rows.at(-1).id >= state.chat.at(-1)?.id;
  $('latestLetters').hidden = !letterPage;
  for (const id of ['earlierLetters','newerLetters','latestLetters']) $(id).disabled = lettersLoading;
}
function renderLetters() {
  const live = state.chat;
  // If the oldest visible letter would drop out of the live 50, keep a reader
  // on their current page. A user at the end continues receiving new letters.
  if (!letterPage && lastLivePage?.rows.length && live[0]?.id > lastLivePage.rows[0].id) {
    const scroller = document.querySelector('.scroll');
    if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 70)
      letterPage = lastLivePage;
  }
  if (!letterPage) lastLivePage = {rows:live, hasOlder:state.chatHasOlder, revision:state.letterEditRevision};
  updateLetterButtons();
  const rows = letterPage?.rows || live;
  const sig = JSON.stringify(rows);
  if (sig !== letterSignature) {
    letterSignature = sig;
    void loadFileHistory();
    displayMessages($('lettersList'),rows,true);
  }
  if (letterPage && letterPage.revision < state.letterEditRevision && !lettersLoading) {
    // A failed background refresh is retried on the next edit or page visit.
    letterPage.revision = state.letterEditRevision;
    void openLetterPage('refresh');
  }
}
$('earlierLetters').onclick = () => openLetterPage('before');
$('newerLetters').onclick = () => openLetterPage('after');
$('latestLetters').onclick = () => {
  letterPage = lastLivePage = null;
  renderLetters();
  const scroller = document.querySelector('.scroll');
  scroller.scrollTop = scroller.scrollHeight;
};
$('openObserve').onclick = () => navigate('activity');
$('reportDate').value = selected;
$('reportDate').onchange = () => {
  if (route === 'activity') void act('footprint-visible',{date:$('reportDate').value});
  return renderReport();
};
function setFootprintView(view) {
  return act('footprint-view', { view }).then(() => renderFootprintPreference());
}
function renderFootprintPreference() {
  if (!state) return;
  $('footprintView').value = state.footprintView;
  for (const button of document.querySelectorAll('[data-footprint]'))
    button.setAttribute('aria-pressed', String(button.dataset.footprint === state.footprintView));
}
$('footprintView').onchange = () => setFootprintView($('footprintView').value);
for (const button of document.querySelectorAll('[data-footprint]'))
  button.onclick = () => setFootprintView(button.dataset.footprint);
function selectDay(key) {
  selected = key;
  agendaSignature = '';
  render();
}
$('back').onclick = () => selectDay(dayKey(offset(asDate(selected), -7)));
$('forward').onclick = () => selectDay(dayKey(offset(asDate(selected), 7)));
$('thisWeek').onclick = () => selectDay(dayKey(Date.now()));
function showAgenda() {
  const sig = selected + JSON.stringify(state.tasks);
  if (sig === agendaSignature) return;
  agendaSignature = sig;
  const d = asDate(selected),
    today = dayKey(Date.now()),
    isToday = selected === today;
  $('coverdate').textContent = d.toLocaleDateString('zh-CN', {
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  });
  $('month').textContent = d.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long' });
  const start = offset(d, -((d.getDay() + 6) % 7)),
    week = $('week');
  week.replaceChildren();
  for (let i = 0; i < 7; i++) {
    const date = offset(start, i),
      key = dayKey(date);
    const b = button('', key === selected ? 'selected' : '', () => selectDay(key));
    b.setAttribute('aria-pressed', String(key === selected));
    b.setAttribute('aria-label', key);
    if (key===today) b.setAttribute('aria-current','date');
    b.classList.toggle(
      'hasdata',
      state.tasks.some((t) => t.due && !t.completed && dayKey(t.due) === key),
    );
    b.append(
      el('span', key === today ? '今天' : ['周一', '周二', '周三', '周四', '周五', '周六', '周日'][i]),
      el('b', pad(date.getDate())),
    );
    week.append(b);
  }
  $('agendaTitle').textContent = isToday ? '今日待办' : d.getMonth() + 1 + '月' + d.getDate() + '日待办';
  const items = $('items');
  items.replaceChildren();
  const dated = state.tasks.filter((t) => t.due && dayKey(t.due) === selected);
  $('agendaProgress').textContent = dated.length ? '已完成 '+dated.filter(t=>t.completed).length+' / '+dated.length : '';
  const backlog = state.tasks.filter((t) => !t.due && (!t.completed || dayKey(t.completed) === today));
  const late = state.tasks.filter((t) => t.due && !t.completed && dayKey(t.due) < today);
  const row = (t) => {
    const node = el('div', undefined, 'taskrow' + (t.completed ? ' done' : ''));
    const early = !t.completed && t.due && dayKey(t.due)>today;
    const check = button(early?'提前打卡':t.completed?'✓':'', early?'textbtn':'complete', () =>
      act('complete-task', { id: t.id, completed: !t.completed,early:Boolean(early) }),
    );
    check.setAttribute('aria-label', (early?'提前打卡':t.completed?'恢复':'完成') + t.title);
    const title = button(t.title, 'tasktitle', () => openTask(t));
    node.append(
      check,
      title,
      el('span', t.due ? (dayKey(t.due) < selected ? dateText(t.due) : clockText(t.due)) : '', 'taskdate'),
    );
    return node;
  };
  if (!dated.length) {
    const e = el('div', isToday ? '今天还没有定时事项。' : '这一天还没有定时事项。', 'empty');
    items.append(e);
  }
  for (const t of dated) items.append(row(t));
  if (isToday)
    for (const [label, group] of [
      ['此前未完成', late],
      ['待安排', backlog],
    ]) {
      if (group.length) items.append(el('div', label + ' · ' + group.length, 'subhead'), ...group.map(row));
    }
}
function openTask(task) {
  editing = task?.id || null;
  $('taskHeading').textContent = editing ? '编辑事项' : '记一件事';
  $('taskName').value = task?.title || '';
  $('taskTime').value = task?.due
    ? localInput(task.due)
    : !task && selected > dayKey(Date.now())
      ? selected + 'T09:00'
      : '';
  $('taskAlarm').checked = task?.reminderEnabled !== 0;
  $('taskAlarmRow').hidden = !$('taskTime').value;
  $('delete').hidden = !editing;
  $('taskDialog').showModal();
  $('taskName').focus();
}
$('add').onclick = () => openTask(null);
$('taskTime').oninput = () => { $('taskAlarmRow').hidden = !$('taskTime').value; };
$('taskForm').onsubmit = async (e) => {
  e.preventDefault();
  const due = $('taskTime').value;
  if (
    await act(editing ? 'update-task' : 'add-task', {
      id: editing,
      title: $('taskName').value,
      due,
      reminderEnabled: !due || $('taskAlarm').checked,
    })
  ) {
    $('taskDialog').close();
    selectDay(due ? due.slice(0,10) : dayKey(Date.now()));
  }
};
$('delete').onclick = async () => {
  if (await act('remove-task', { id: editing })) $('taskDialog').close();
};
document.querySelectorAll('.close').forEach((b) => (b.onclick = () => b.closest('dialog').close()));
$('observeBtn').onclick = () =>
  state.observing
    ? act('observe', { enabled: false })
    : state.settings.consent
      ? act('observe', { enabled: true })
      : $('recordDialog').showModal();
$('recordHere').onclick = () => $('observeBtn').click();
$('testReminder').onclick = async () => {
  if (await act('preview-reminder')) note('已发出测试提醒，可在「看山来信」查看。');
};
$('consent').onclick = async () => {
  if (await act('observe', { enabled: true, consent: true })) $('recordDialog').close();
};
$('focusBtn').onclick = () => (state.plan ? act('end') : $('focusDialog').showModal());
$('restBtn').onclick = () => act(state.breakUntil > Date.now() ? 'resume' : 'rest');
$('focusForm').onsubmit = async (e) => {
  e.preventDefault();
  if (await act('plan', { goal: $('goal').value, minutes: +$('duration').value, consent: true }))
    $('focusDialog').close();
};
function durationText(ms) {
  if (ms >= 3_600_000) {
    const minutes = Math.floor(ms / 60_000) % 60;
    return Math.floor(ms / 3_600_000) + ' 小时' + (minutes ? ' ' + minutes + ' 分钟' : '');
  }
  if (ms < 60000) return Math.max(1, Math.round(ms / 1000)) + ' 秒';
  return Math.floor(ms / 60000) + ' 分钟';
}

$('browseFrames').onclick = async () => {
  const day = $('reportDate').value;
  const dlg = el('dialog');
  const list = el('div', undefined, 'visual-list');
  let before;
  const more = button('更早的截图', 'textbtn', loadFrames);
  const clear = button('删除当天截图…', 'textbtn', () => {
    const confirm = el('dialog');
    confirm.append(el('h2', '删除 ' + day + ' 的截图？'),
      el('p', '这一天的截图和视觉索引将被删除。'),
      button('取消', 'textbtn', () => confirm.close()),
      button('删除截图', 'inkbtn', async () => {
        if (await act('visual-erase', { day })) {
          confirm.close();
          dlg.close();
        }
      }));
    document.body.append(confirm);
    confirm.onclose = () => confirm.remove();
    confirm.showModal();
  });
  async function loadFrames() {
    more.disabled = true;
    try {
      const snapshots = await api.action('visual-list', { day, before });
      if (!snapshots.length && before === undefined) list.append(el('p', '这一天没有保存的截图。'));
      for (const frame of snapshots)
        list.append(button(clockText(frame.at) + ' · ' + (frame.summary || '待识别的画面'), 'textbtn', () => openVisualFrame(frame.id)));
      clear.hidden = before === undefined && !snapshots.length;
      more.hidden = snapshots.length < 36;
      before = snapshots.at(-1)?.id ?? before;
    } catch (error) { note(error.message.replace(/^.*?Error: /, '')); }
    finally { more.disabled = false; }
  }
  dlg.append(el('h2', day + ' 的画面'), list, more, clear, button('关闭', 'textbtn', () => dlg.close()));
  document.body.append(dlg);
  dlg.onclose = () => dlg.remove();
  dlg.showModal();
  await loadFrames();
};

async function renderReport() {
  const version = ++reportVersion;
  if (route==='activity') showRecordingState();
  const key = route === 'today' ? selected : $('reportDate').value;
  if (!key) {
    $('activityUse').replaceChildren();
    $('logs').replaceChildren();
    $('periodCount').textContent='';
    return;
  }
  const view = route === 'today' ? 'day' : state.footprintView;
  const signature = [key, view, state.reportRevision].join('/');
  if (lastReport?.signature !== signature) {
    lastReport = { signature, promise: api.action('activity-report', { date: key, view }) };
  }
  let report;
  try {
    report = await lastReport.promise;
  } catch (error) {
    if (version === reportVersion) {
      lastReport = null;
      const message='所选日期的记录暂时无法读取。'+error.message.replace(/^.*?Error: /,'');
      if (route==='activity') {
        $('activityUse').replaceChildren();
        $('periodCount').textContent='';
        $('logs').replaceChildren(el('p',message,'empty'));
      } else {
        $('timeAmount').textContent='—';
        $('timeUnit').textContent='';
        $('agendaUse').replaceChildren();
        $('observeHint').textContent=message;
      }
    }
    return;
  }
  if (version !== reportVersion || (route !== 'activity' && route !== 'today')) return;
  const total = report.recordedMs;
  showTimeUse($(route === 'today' ? 'agendaUse' : 'activityUse'), report, key === dayKey(Date.now()));
  const useSeconds=total>0 && total<60000;
  $('timeAmount').textContent = useSeconds ? Math.max(1,Math.round(total/1000)) : Math.floor(total / 60000);
  $('timeUnit').textContent=useSeconds?'秒':'分钟';
  $('observeHint').textContent = total
    ? (key===dayKey(Date.now()) ? (state.observing && !state.suspended?'正在记录':'记录已暂停') : '')
    : key === dayKey(Date.now())
      ? state.observing
        ? '正在记录桌面活动'
        : '活动记录尚未开启'
      : '这一天没有活动记录';
  if (route !== 'activity') return;
  $('periodCount').textContent=report.blocks.length ? report.blocks.length+' 段' : '';
  showFootprints($('logs'), report.blocks, view === 'compact', state.reportRevision);
}

function showRecordingState() {
  $('recordState').textContent= state.suspended?'系统已暂停':state.observing?'正在记录':'记录已暂停';
  $('recordState').classList.toggle('recording',state.observing && !state.suspended);
  $('observeBtn').textContent = state.observing ? '暂停记录' : '开启活动记录';
  $('screenStatus').textContent = state.suspended
    ? '系统暂停观察'
    : !state.observing
      ? '活动记录已暂停'
      : !state.settings.vision.enabled
        ? '只计时 · 记录应用和停留时长，自动截图已关闭'
        : state.visionStatus || '自动识屏已开启，等待符合条件的窗口。';
  if (state.observing && state.settings.vision.enabled && !state.suspended) {
    const stamp = (t) => new Date(t).toLocaleTimeString('zh-CN', { hour12: false });
    const labels = [
      modeName(state.settings.vision.mode),
      '本轮取图 ' + state.sampleCount + ' 张 / 识别 ' + state.analysisCount + ' 次 / 本地存图 ' + state.archivedCount + ' 张',
      '目标间隔 ' + state.effectiveSeconds + ' 秒',
      state.settings.vision.scope === 'display' ? '整屏取图' : '前台窗口取图',
    ];
    if (state.sampledAt) labels.push('最近取图 ' + stamp(state.sampledAt));
    if (state.recognizedAt) labels.push('模型返回 ' + stamp(state.recognizedAt));
    $('screenStatus').textContent =
      labels.join(' · ') +
      '。' +
      [state.status, state.captureNote, $('screenStatus').textContent].filter(Boolean).join(' · ');
  }
  const memory = state.visualMemory || {};
  const mode = state.settings.vision.mode;
  $('visualHistory').hidden = !memory.count && mode !== 'full' && mode !== 'light';
  $('memoryStatus').textContent = [
    '本机已存截图 ' + (memory.count || 0) + ' 张' + (memory.count ? '（截图库约 ' + (memory.bytes / 1048576).toFixed(1) + ' MB）' : ''),
    memory.latest && '最近保存 ' + clockText(memory.latest),
    memory.pending > 0 && '待读 ' + memory.pending + ' 张，最早在 ' + clockText(memory.pendingSince),
    memory.error,
  ].filter(Boolean).join(' · ');
  const visionIssue=state.observing && state.settings.vision.enabled && state.visionStatus && !state.visionStatus.startsWith('最近判断 · ')
    ? state.visionStatus : '';
  const issues=[state.status,visionIssue,memory.error,state.activityReviewError].filter(Boolean);
  if (api.platform === 'web') {
    $('screenStatus').textContent = state.visionStatus || (state.observing ? '正在记录此网页的使用时长。' : '活动记录已暂停。');
    $('memoryStatus').textContent = '观察文字保存在当前浏览器。';
  }
  $('recordIssue').hidden=!issues.length;
  const message=issues.join(' · ');
  if ($('recordIssue').textContent!==message) $('recordIssue').textContent=message;
  $('focusLabel').textContent = state.plan ? '正在专注 · ' + state.plan.goal : '专注计时';
  $('focusBtn').textContent = state.plan ? '结束专注' : '开始专注';
  $('restBtn').hidden = !state.plan;
  $('restBtn').textContent = state.breakUntil > Date.now() ? '继续' : '休息五分钟';
}
function modeName(mode) {
  return $('memoryMode').querySelector('option[value="' + mode + '"]').textContent.split(' · ')[0];
}
function renderObservationPrefs() {
  const selectedMode = $('memoryMode').value;
  const active = state.settings.vision.mode;
  const visual = selectedMode !== 'time';
  for (const id of ['memoryDays', 'screenSeconds', 'captureScope', 'watchIdle']) {
    const applicable = id === 'captureScope' || (id === 'memoryDays' ? ['full', 'light'].includes(selectedMode) : visual);
    $(id).disabled = !applicable;
    $(id).closest('label').hidden = !applicable;
  }
  $('captureDisclosure').hidden = !visual;
  const descriptions = {
    full: '每张截图都加密保存到本机，可按时间回看。',
    light: '本机定期保存代表画面。识别到活动变化时会加存，断网留下的画面可在恢复连接后补充描述。',
    legacy: '文字写入足迹，截图在内存暂存，最多 10 分钟或 64 MB。',
    time: '后台只记应用、窗口标题和时长。主动问看山或使用「看一眼」时才临时读屏。',
  };
  const detail = selectedMode !== active
    ? (prefsSaving ? '正在切换。' : '所选档位尚未生效。请填好模型接口和密钥后保存偏好。')
    : [descriptions[active], visual && (state.imageUploads?.allowed.includes('auto') ? '截图间隔 ' + state.effectiveSeconds + ' 秒。' : '后台截图尚未开启。可在「图片隐私」授权后台识屏。'),
      !state.observing && '活动记录已暂停。', state.suspended && '系统正在暂停观察。'].filter(Boolean).join(' ');
  const message = '当前档位：' + modeName(active) + '。' + detail;
  $('modeStatus').textContent = api.platform === 'web' && selectedMode === active
    ? (visual ? '由浏览器选择共享来源，识别文字保存在本浏览器。' : '只记录网页打开期间的时长，画面观察可按需开启。')
    : message;
}
async function savePrefs(data) {
  prefsSaving = true;
  $('planOnStart').disabled = $('planEveryHours').disabled = true;
  $('memoryMode').disabled = $('imageQuality').disabled = true;
  $('proactiveChat').disabled = true;
  $('autoClassify').disabled = true;
  $('prefs').querySelector('[type=submit]').disabled = true;
  renderObservationPrefs();
  try {
    const saved = await api.action('settings', data);
    Object.assign(state, saved);
    return true;
  } catch (error) {
    note(error.message.replace(/^.*?Error: /, ''));
    return false;
  } finally {
    prefsSaving = false;
    $('planOnStart').disabled = $('planEveryHours').disabled = false;
    $('memoryMode').disabled = $('imageQuality').disabled = false;
    $('proactiveChat').disabled = false;
    $('autoClassify').disabled = false;
    $('prefs').querySelector('[type=submit]').disabled = false;
  }
}
let savedPersona = null, savingPersona = false, previewingPersona = false, personaRevision = 0;
const personaFields = {mode:$('personaMode'), tone:$('personaTone'), customPrompt:$('personaCustom')};
const personaDraft = () => Object.fromEntries(Object.entries(personaFields).map(([key, field])=>[key, field.value]));

function personaEdited() {
  personaRevision++;
  $('personaReply').hidden = true;
  refreshPersonaActions();
}
function refreshPersonaActions() {
  const changed = savedPersona && Object.entries(personaFields).some(([key, field])=>field.value !== savedPersona[key]);
  $('savePersona').disabled = savingPersona || !changed;
  $('personaStatus').textContent = savingPersona ? '正在保存…' : changed ? '尚未保存' : '已保存';
  $('previewPersona').disabled = previewingPersona || !state.hasKey;
  $('previewPersona').textContent = previewingPersona ? '正在试聊…' : '试聊一句 ↗';
  $('previewPersona').title = state.hasKey ? '按当前选择生成一句示例，会使用一次模型' : '连接模型后可以试聊';
}
function renderPersona() {
  const choices = state.personaChoices, persona = state.settings.persona;
  if (!choices || !persona) return;
  if (!$('personaMode').options.length) {
    for (const [field, values] of [[personaFields.mode, choices.modes],[personaFields.tone, choices.tones]])
      for (const [id, label] of Object.entries(values)) field.add(new Option(label, id));
    personaFields.customPrompt.maxLength = choices.maxLength;
  }
  let updated = false;
  for (const [key, field] of Object.entries(personaFields)) {
    if ((!savedPersona || field.value === savedPersona[key]) && field.value !== persona[key]) {
      field.value = persona[key];
      updated = true;
    }
  }
  savedPersona = persona;
  if (updated) personaEdited(); else refreshPersonaActions();
}
for (const field of Object.values(personaFields)) field.addEventListener('input', personaEdited);
$('personaForm').onsubmit = async event => {
  event.preventDefault();
  if (savingPersona) return;
  const draft = personaDraft();
  savingPersona = true;
  refreshPersonaActions();
  try {
    const saved = await api.action('settings',{persona:draft});
    Object.assign(state,saved);
    for (const [key, field] of Object.entries(personaFields))
      if (field.value === draft[key]) field.value = saved.settings.persona[key];
  } catch (error) { note(error.message.replace(/^.*?Error: /,'')); }
  finally { savingPersona = false; renderPersona(); }
};
$('previewPersona').onclick = async () => {
  if (previewingPersona || !state.hasKey) return;
  const revision = personaRevision;
  previewingPersona = true;
  refreshPersonaActions();
  try {
    const reply = await api.action('preview-persona',{persona:personaDraft()});
    if (personaRevision === revision) {
      $('personaReply').textContent = reply;
      $('personaReply').hidden = false;
    }
  } catch (error) { note(error.message.replace(/^.*?Error: /,'')); }
  finally { previewingPersona = false; refreshPersonaActions(); }
};
let savingMenu = false;
function fillMenuPrefs() {
  if (savingMenu || !state.menuChoices) return;
  const options = $('menuOptions');
  if (!options.children.length) {
    for (const item of state.menuChoices) {
      const label = document.createElement('label');
      label.className = 'check';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = item.id;
      label.append(input, item.label);
      options.append(label);
    }
  }
  const hidden = state.settings.hiddenMenuItems || [];
  for (const input of options.querySelectorAll('input')) input.checked = !hidden.includes(input.value);
  $('resetMenu').disabled = !hidden.length;
}
async function saveMenuPrefs(hiddenMenuItems) {
  if (savingMenu) return;
  savingMenu = true;
  $('menuPrefs').disabled = true;
  $('menuStatus').textContent = '正在保存…';
  try {
    const saved = await api.action('settings',{hiddenMenuItems});
    Object.assign(state,saved);
    $('menuStatus').textContent = '已保存';
  } catch (error) {
    $('menuStatus').textContent = error.message.replace(/^.*?Error: /,'');
  } finally {
    savingMenu = false;
    $('menuPrefs').disabled = false;
    fillMenuPrefs();
  }
}
$('menuOptions').onchange = () => saveMenuPrefs([...$('menuOptions').querySelectorAll('input:not(:checked)')].map(input => input.value));
$('resetMenu').onclick = () => saveMenuPrefs([]);

const imagePermissionFields={auto:'imageAuto',manual:'imageManual',recall:'imageRecall',watch:'imageWatch'};
let savingImageUse='';
function fillImagePermissions() {
  const policy=state?.imageUploads;
  $('imageDestination').textContent=policy?.endpoint || '尚未设置模型接口';
  for(const [use,id] of Object.entries(imagePermissionFields)){
    const box=$(id);
    if (savingImageUse!==use) box.checked=Boolean(policy?.allowed?.includes(use));
    box.disabled=Boolean(savingImageUse || !policy?.endpoint);
  }
}
for(const [use,id] of Object.entries(imagePermissionFields)) $(id).onchange=async()=>{
  const allowed=$(id).checked, endpoint=state.imageUploads?.endpoint;
  savingImageUse=use;fillImagePermissions();
  try {
    state.imageUploads=await api.action('image-permission',{use,endpoint,allowed});
    $('imagePermissionStatus').textContent=allowed?'授权已保存。':'已撤回，后续图片不会因这项用途发送。';
  } catch(error) {$('imagePermissionStatus').textContent=error.message.replace(/^.*?Error: /,'');}
  finally {savingImageUse='';fillImagePermissions();}
};
let movingVisualDirectory = false;
function fillVisualDirectory() {
  const memory = state.visualMemory;
  $('visualDirectory').textContent = memory?.directory || '正在读取保存位置…';
  $('visualDirectoryError').textContent = memory?.unavailable ? memory.error || '截图库暂时无法访问。' : '';
  $('visualDirectoryError').hidden = !memory?.unavailable;
  $('chooseVisualDirectory').disabled = movingVisualDirectory || !memory?.directory;
  $('resetVisualDirectory').hidden = !memory?.customDirectory;
  $('resetVisualDirectory').disabled = movingVisualDirectory;
}
async function changeVisualDirectory(reset) {
  if (movingVisualDirectory) return;
  movingVisualDirectory = true;
  fillVisualDirectory();
  const status = $('visualDirectoryStatus');
  status.textContent = reset ? '正在恢复默认保存位置…' : '正在更改保存位置…';
  try {
    const result = await api.action('visual-directory', reset ? {reset:true} : {});
    if (!result || result.canceled) {
      status.textContent = '已取消。';
      return;
    }
    state.visualMemory = {...state.visualMemory, directory:result.directory, customDirectory:result.customDirectory};
    status.textContent = result.warning || (result.moved === false ? '已使用此位置。' : '保存位置已更新。');
  } catch (error) {
    status.textContent = error.message.replace(/^.*?Error: /, '');
  } finally {
    movingVisualDirectory = false;
    fillVisualDirectory();
  }
}
$('chooseVisualDirectory').onclick = () => changeVisualDirectory(false);
$('resetVisualDirectory').onclick = () => changeVisualDirectory(true);
function fillPrefs() {
  fillVisualDirectory();
  fillImagePermissions();
  renderPersona();
  fillMenuPrefs();
  $('recordState').textContent =
    state.status ||
    (state.suspended ? '系统暂停' : state.observing ? '活动记录运行中' : '活动记录已暂停，自动截图未运行');
  $('recordHere').textContent = state.observing ? '暂停记录' : '开启活动记录';
  $('checkInStatus').textContent = state.checkInStatus || '';
  const usage=state.tokenUsage;
  if (usage) {
    const fmt=n=>n.toLocaleString('zh-CN');
    const present=(total,reports,responses)=>responses && !reports ? '未上报' : fmt(total);
    $('tokenSummary').textContent='今日 '+present(usage.today,usage.todayReported,usage.todayResponses)+' · 累计 '+present(usage.total,usage.reported,usage.responses)+' Token';
    const entries=usage.rows.filter(r=>r.reported).map(r=>r.purpose+' '+fmt(r.total));
    const details=entries.length ? '累计用量：'+entries.join('、')+'。' : '暂无可核对的总用量。';
    $('tokenBreakdown').textContent=details+(usage.input || usage.output ? ' 接口已列明输入 '+fmt(usage.input)+'、输出 '+fmt(usage.output)+'。' : '')+
      (usage.unreported ? ' 有 '+fmt(usage.unreported)+' 次回复缺少完整用量，累计值仅含可核对部分。' : '');
  }
  const cache=$('cacheUsage'), rows=state.cacheUsage || [];
  cache.hidden=!rows.length;
  if(rows.length){
    const number=n=>n.toLocaleString('zh-CN');
    let hit=0,miss=0,unreported=0;
    for(const row of rows){hit+=row.hit;miss+=row.miss;unreported+=row.unreported;}
    const rate=(h,m)=>h+m ? (100*h/(h+m)).toFixed(1)+'%' : '暂无输入统计';
    const breakdown=rows.filter(r=>r.hit+r.miss).map(r=>r.name+' '+rate(r.hit,r.miss)+'（'+number(r.hit+r.miss)+'）');
    const received=rows.some(r=>r.reported);
    cache.textContent='DeepSeek 输入缓存 · 本次启动。'+
      (received?'命中 '+number(hit)+'，未命中 '+number(miss)+' token，'+rate(hit,miss)+'。':'')+
      (breakdown.length?'各用途命中率（输入 token）：'+breakdown.join('、')+'。':'')+
      (unreported?(received?'另有 ':'')+number(unreported)+' 次回复未返回缓存用量。':'');
  }
  const classify = state.settings.autoClassify !== false;
  if (!prefsSaving) $('autoClassify').checked = classify;
  $('localTimingHint').hidden = classify;
  const error = classify && state.activityReviewError ? '后台整理暂缓。' + state.activityReviewError : '';
  const diagnostic = $('classificationError');
  if (diagnostic.textContent !== error) diagnostic.textContent = error;
  diagnostic.hidden = !error;
  if (prefsLoaded) {
    if (!prefsSaving) $('proactiveChat').checked = Boolean(state.settings.proactiveChat);
    if (!prefsSaving) $('imageQuality').value = state.settings.vision.imageQuality || 'source';
    if (!prefsSaving && !modeNeedsKey) $('memoryMode').value = state.settings.vision.mode;
    renderObservationPrefs();
    return;
  }
  prefsLoaded = true;
  modeNeedsKey = false;
  const p = state.settings;
  $('planOnStart').value = p.planOnStart;
  $('planEveryHours').value = String(p.planEveryHours);
  for (const id of ['auto', 'startup', 'reminders', 'advance', 'proactiveChat']) $(id).checked = Boolean(p[id]);
  $('density').value = p.density || 'normal';
  $('checkInMinutes').value = p.checkInMinutes ?? 3;
  $('quietNights').checked = p.quietNights !== false;
  $('memoryMode').value = p.vision.mode;
  $('memoryDays').value = p.vision.days ?? 1;
  $('captureScope').value = p.vision.scope || 'display';
  $('imageQuality').value = p.vision.imageQuality || 'source';
  $('screenSeconds').value = p.vision.seconds ?? 6;
  $('watchIdle').checked = p.vision.watchIdle !== false;
  $('blocked').value = p.blockedApps.join(', ');
  $('endpoint').value = p.vision.endpoint;
  $('model').value = p.vision.model;
  $('key').value = '';
  $('clearKey').checked = false;
  $('keyStatus').textContent = state.hasKey
    ? (api.platform === 'web' ? '密钥仅在此页面会话使用。' : '已保存密钥。留空会沿用当前密钥。')
    : '当前未连接模型。自由聊天与视觉理解共用此接口。';
  renderObservationPrefs();
}
$('memoryMode').onchange = async () => {
  const mode = $('memoryMode').value;
  modeNeedsKey = mode !== 'time' && !state.hasKey;
  if (modeNeedsKey) {
    $('modelDetails').open=true;
    renderObservationPrefs();
    return;
  }
  await savePrefs({ mode });
  $('memoryMode').value = state.settings.vision.mode;
  renderObservationPrefs();
};
$('proactiveChat').onchange = async () => {
  await savePrefs({ proactiveChat: $('proactiveChat').checked });
  $('proactiveChat').checked = Boolean(state.settings.proactiveChat);
};
$('imageQuality').onchange = async () => {
  await savePrefs({ imageQuality: $('imageQuality').value });
  $('imageQuality').value = state.settings.vision.imageQuality || 'source';
};
$('autoClassify').onchange = async () => {
  await savePrefs({ autoClassify: $('autoClassify').checked });
  fillPrefs();
};
for (const id of ['planOnStart', 'planEveryHours']) {
  $(id).onchange = async () => {
    const value = id === 'planEveryHours' ? Number($(id).value) : $(id).value;
    await savePrefs({[id]:value});
    $(id).value = String(state.settings[id]);
  };
}
$('chooseSkin').onclick = () => act('choose-skin');
$('resetSkin').onclick = () => act('reset-skin');
$('prefs').onsubmit = async (e) => {
  e.preventDefault();
  if (
    await savePrefs({
      auto: $('auto').checked,
      autoClassify: $('autoClassify').checked,
      startup: $('startup').checked,
      reminders: $('reminders').checked,
      proactiveChat: $('proactiveChat').checked,
      advance: $('advance').checked,
      density: $('density').value,
      checkInMinutes: Number($('checkInMinutes').value),
      quietNights: $('quietNights').checked,
      mode: $('memoryMode').value,
      days: $('memoryDays').disabled ? undefined : Number($('memoryDays').value),
      scope: $('captureScope').disabled ? undefined : $('captureScope').value,
      imageQuality: $('imageQuality').value,
      seconds: $('screenSeconds').disabled ? undefined : Number($('screenSeconds').value),
      watchIdle: $('watchIdle').disabled ? undefined : $('watchIdle').checked,
      blockedApps: $('blocked').value,
      model: $('model').value,
      endpoint: $('endpoint').value,
      key: $('key').value,
      clearKey: $('clearKey').checked,
    })
  ) {
    prefsLoaded = false;
    fillPrefs();
    note('偏好已保存');
  } else renderObservationPrefs();
};
async function testCurrentModel(images) {
  const status = $(images ? 'imageTestStatus' : 'keyStatus');
  const data = {endpoint:$('endpoint').value.trim(), model:$('model').value.trim(), key:$('key').value.trim(), clearKey:$('clearKey').checked};
  const checkingDraft = data.endpoint !== state.settings.vision.endpoint || data.model !== state.settings.vision.model || Boolean(data.key);
  const disabled = [$('testModel'),$('testImages')];
  if (disabled.some(button => button.disabled)) return;
  for (const button of disabled) button.disabled = true;
  status.textContent = images ? '正在用测试色卡检查当前填写的接口…' : '正在测试当前填写的接口…';
  try {
    let message;
    if (images) {
      const [single,pair] = await api.action('test-images',data);
      message = data.model + ' · 单张：' + single + '。双张顺序：' + pair + '。';
    } else {
      const {requested,reported} = await api.action('test-model',data);
      message = '已连接 · 请求模型 ' + requested + (reported ? ' · 接口返回 ' + reported : ' · 接口未报告模型名');
    }
    status.textContent = message + (checkingDraft ? '。点「保存偏好」后应用这组设置。' : '');
    note(message);
  } catch (error) {
    status.textContent = error.message.replace(/^.*?Error: /,'');
    note(status.textContent);
  } finally {
    for (const button of disabled) button.disabled = false;
  }
}
$('testModel').onclick = () => testCurrentModel(false);
$('testImages').onclick = () => testCurrentModel(true);
function render() {
  if (!state) return;
  renderFootprintPreference();
  if (route === 'today') {
    showAgenda();
    void renderReport();
  }
  if (route === 'activity') void renderReport();
  if (route === 'settings') fillPrefs();
  if (route === 'goals') void renderGoals(state.tasks,state.goalsRevision);
  if (route === 'letters') renderLetters();
  if (route === 'community') desktopCommunity.update(state);
  if (route === 'screen') window.desktopScreen?.render(state);
}
api.onRoute(navigate);
api.onState((next) => {
  state = next;
  $('editionInfo').textContent = (next.edition || 'Windows 桌面版') + ' ' + next.appVersion;
  render();
});
navigate('today');
void act('ready');
