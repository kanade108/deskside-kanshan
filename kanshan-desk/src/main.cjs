const {
  app,
  globalShortcut,
  dialog,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  ipcMain,
  nativeImage,
  powerMonitor,
  safeStorage,
  screen,
  shell,
} = require('electron');
const { spawn } = require('node:child_process');
const { readFileSync, mkdirSync, mkdtempSync, realpathSync } = require('node:fs');
const path = require('node:path');
const { appId, iconPath, launchTarget, registerStartMenu } = require('./desktop-brand.cjs');
const readline = require('node:readline');
const { Timeline, localDay } = require('./timeline.cjs');
const { dayRange } = require('./calendar.cjs');
const { Agenda } = require('./agenda.cjs');
const {createCheckinReview,answerCheckinReview}=require('./checkin-review.cjs');
const {wantsCheckinReview,resolveCheckinTarget,focusTask}=require('./checkin-target.cjs');
const {VisualCheckins}=require('./visual-checkin.cjs');
const {Goals,exportGoalPoster} = require('./goals.cjs');
const {createWatchTools} = require('./watch-tools.cjs');
const {createCodexDesk} = require('./codex-jobs.cjs');
const {DeskWorkflow,codexReceipt} = require('./desk-workflow.cjs');
const {localDeskAction} = require('./desk-tools.cjs');
const {sourceURL,questionURL,summarizeZhihu} = require('./zhihu.cjs');
const {createZhihuAccount} = require('./zhihu-account.cjs');
const zhihuAccount=createZhihuAccount({openExternal:url=>shell.openExternal(url)});
const {discussZhihu}=require('./zhihu-discussion.cjs');
const { ActivityReviewer } = require('./activity-review.cjs');
const { windowImage, displayImage } = require('./window-image.cjs');
const { imageQuality, fitImageDataURL } = require('./image-quality.cjs');
const manualScreen = require('./manual-screen.cjs');
const { ScreenObserver, sameView, guardedDisplayFrame, createSelectionPause } = require('./screen-observer.cjs');
const {windowInspector} = require('./watch-inspector.cjs');
const { LeisureHistory } = require('./leisure.cjs');
const { Companion, companionConversation, defaultCheckInMinutes } = require('./companion.cjs');
const { readCompanionMemory } = require('./companion-memory.cjs');
const { safeCheckinReply } = require('./checkin-claims.cjs');
const {TaskCommands} = require('./task-command.cjs');
const {ImagePermissions,uses:imageUses} = require('./image-permissions.cjs');
const {setImageRequestGuard} = require('./vision.cjs');
const { VisualMemory, imagePart } = require('./visual-memory.cjs');
const { Recorder } = require('./recorder.cjs');
const { classify, defaultModel, testImageInput } = require('./vision.cjs');
const { cacheUsage,tokenUsage,useUsageDatabase } = require('./model-usage.cjs');
const { observationMode, captureInterval, representativeDue, representativeFrame, updatePreferences, planPreferences } = require('./preferences.cjs');
const {menuChoices, petMenuTemplate} = require('./pet-menu.cjs');
const files = require('./files.cjs');
const {normalizePersona, updatePersona, personaModes, personaTones, maxCustomPromptLength} = require('./persona.cjs');
const { loadSkin } = require('./skin.cjs');
const { createDesktopWindows } = require('./desktop-windows.cjs');
const { appointment, currentPending } = require('./intent.cjs');
const {unbackedAppointmentConfirmation} = require('./assistant-protocol.cjs');
const {queryDayAgenda,readRequestedAgenda} = require('./day-agenda.cjs');
const { answerScreenQuestion, converse, converseWithTools, taskInput, testConversation, monitoringReply } = require('./assistant.cjs');

const appName = require('../package.json').productName;
const minutes = (milliseconds) => Math.floor(milliseconds / 60_000);
const visionDefaults = {
  enabled: false,
  imageQuality: 'source',
  scope: 'display',
  endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
  model: defaultModel,
};
const densityMinutes = { low: 12, normal: 6, high: 2 };
const backgroundStops = new Set();
const sourceMode = Boolean(process.defaultApp) || !app.isPackaged;
const smokeMode = sourceMode && process.argv.includes('--smoke');
const smokeIsolation=smokeMode ? require('../test/electron-isolation.cjs').isolateElectron(require('electron')) : null;
function setWindowsStartup(enabled, repair = false) {
  const { executable, args } = launchTarget(app);
  args.push('--quiet-start');
  const target = enabled ? JSON.stringify([executable,...args]) : null;
  if (repair && timeline.setting('startupTarget') === target) return;
  app.setLoginItemSettings({openAtLogin:Boolean(enabled),path:executable,args});
  timeline.setSetting('startupTarget',target);
}

let timeline;
let agenda;
let taskCommands;
let visualCheckins;
let imagePermissions;
let goals, watchTools, codexDesk, workflow;
let activityReviewer;
let viewedFootprint = null;
let recorder;
let mainWindow;
let petWindow;
let tray;
let watcher;
let quitting = false;
let heartbeat;
let settings;
let hasSavedModelKey = false;
let blockedApps;
let sampledAt = 0;
let recognizedAt = 0;
let observations = [];
let leisureHistory;
let companion;
let visualMemory;
let visualDirectory;
let visualArchiveError = '';
let choosingVisualDirectory = false;
let movingVisualArchive = false;
let quitAfterVisualMove = false;
let memoryProgress = null;
let memoryWriteError = '';
let lastRepresentative = null;
let nextPrune = 0;
let lastChatAt = 0;
let lastForegroundAt = 0;
let watcherRetry;
let sampleCount = 0;
let analysisCount = 0;
let archivedCount = 0;
let captureNote = '';
let messageId = 0;
let visionStatus = '';
let status = '';
let mood = { kind: 'idle', until: 0 };
let bubble = null;
let quickWindow;
let lastRefresh = 0;

let pageRequest;
let positionTimer;
let dashboardReady = false;
let showJournalOnLaunch = !process.argv.includes('--quiet-start');
let previewOnLaunch = process.argv.includes('--preview-reminder');
let currentRoute = { page: 'today' };
let conversation;
const communityJobs=new Map();
let reminderNotice;
let skin;
let skinVersion = 0;

app.setName(appName);
if (smokeMode) app.setPath('userData', mkdtempSync(path.join(app.getPath('temp'),'kanshan-smoke-')));
else if (!app.commandLine.hasSwitch('user-data-dir')) {
  // Keep the profile used by previous editions when the public product name changes.
  const journalDirectory = path.join(app.getPath('appData'), '看山手帐');
  mkdirSync(journalDirectory, { recursive: true });
  app.setPath('userData', journalDirectory);
  app.setPath('sessionData', journalDirectory);
}
app.setAppUserModelId(appId);

function broadcast() {
  if (quitting || !recorder) return;
  const state = {
    appVersion: app.getVersion(),
    observing: recorder.enabled,
    suspended: recorder.locked,
    status,
    visionStatus,
    sampledAt,
    sampleCount,
    analysisCount,
    archivedCount,
    effectiveSeconds: settings.vision.enabled ? captureSeconds() : null,
    captureNote,
    thinking: Boolean(conversation || pageRequest),
    skinVersion,
    hasSkin: Boolean(skin),
    checkInStatus: checkInStatus(Date.now()),
    recognizedAt,
    visualMemory: visualMemoryState(),
    plan: recorder.plan,
    breakUntil: recorder.breakUntil,
    current: recorder.current?.app || '',
    settings,
    hasKey: hasSavedModelKey,
    bubble,
    mood,
  };
  if (mainWindow && !mainWindow.isDestroyed() && (mainWindow.isVisible() || smokeMode)) {
    const chat = timeline.chat();
    mainWindow.webContents.send('kanshan:state', {
      ...state,
      imageUploads:imagePermissions.state(),
      cacheUsage: cacheUsage(),
      tokenUsage: tokenUsage(),
      menuChoices,
      personaChoices: {modes:personaModes, tones:personaTones, maxLength:maxCustomPromptLength},
      reportRevision: timeline.db.prepare('SELECT total_changes() AS revision').get().revision,
      activityReviewError: activityReviewer.error,
      footprintView: timeline.setting('footprintView') === 'detail' ? 'detail' : 'compact',
      tasks: timeline.tasks(),
      goalsRevision:goals?.revision || 0,
      communityRevision:timeline.communityRevision,
      chat, chatHasOlder:timeline.hasEarlierLetters(chat[0]?.id), letterEditRevision:timeline.letterEditRevision,
      chatting: Boolean(conversation),
    });
  }
  if (quickWindow && !quickWindow.isDestroyed() && (quickWindow.isVisible() || smokeMode)) {
    quickWindow.webContents.send('kanshan:state', {
      ...state,
      chat: timeline.chat(),
      chatting: Boolean(conversation),
    });
  }
  if (petWindow && !petWindow.isDestroyed()) petWindow.webContents.send('kanshan:state', state);
  tray?.setToolTip(
    recorder.locked ? '刘看山 · 系统暂停' : recorder.enabled ? '刘看山 · 正在记录' : '刘看山 · 已暂停',
  );
}

function remind(now) {
  if (recorder.locked) return;
  const advance = settings.advance && !quiet(now);
  const reminder = agenda.reminder(now, advance ? ({ low: 3, normal: 5, high: 10 }[settings.density] ?? 5) : 0);
  if (!reminder) return;
  agenda.deferBrief(now, 60_000);
  const ref = reminder.task && {kind:'task-reminder',taskId:reminder.task.id,title:reminder.task.title,due:reminder.task.due,taskRef:reminder.task};
  if (!reminder.due) return nudge(reminder.text,false,ref,'idle','reminder');
  timeline.addMessage('assistant',reminder.text,ref,'reminder');
  say(reminder.text, 'happy');
  desktopNotice('刘看山的待办提醒', reminder.text, () => openDashboard());
}

function say(text, kind = 'idle') {
  const now = Date.now();
  bubble = { id: ++messageId, text, until: now + 15_000 };
  mood = { kind, until: now + (kind === 'sleep' ? 12_000 : 2_400) };
  broadcast();
}

function openQuick() {
  const p = petWindow.getBounds();
  const area = screen.getDisplayMatching(p).workArea;
  const w = Math.min(380, area.width),
    h = Math.min(470, area.height);
  const x = p.x - w + 55 >= area.x ? p.x - w + 55 : p.x + p.width - 55;
  quickWindow.setBounds({
    x: Math.max(area.x, Math.min(x, area.x + area.width - w)),
    y: Math.max(area.y, Math.min(p.y + p.height - h, area.y + area.height - h)),
    width: w,
    height: h,
  });
  if (!smokeMode) {
    quickWindow.show();
    quickWindow.focus();
  }
  quickWindow.webContents.send('kanshan:focus');
  broadcast();
}

function openDashboard(route = 'today', date) {
  currentRoute = { page: route, date };
  if (dashboardReady) sendDashboardRoute();
  quickWindow?.hide();
  if (!smokeMode) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
  broadcast();
}

function sendDashboardRoute() {
  mainWindow.webContents.send('kanshan:route', currentRoute.page, currentRoute.date);
  if (currentRoute.page === 'new-task') currentRoute = { page: 'today' };
  if (currentRoute.page === 'community') currentRoute = { page: 'community' };
}

function togglePet() {
  if (petWindow.isVisible()) petWindow.hide();
  else petWindow.showInactive();
}

function petMenu() {
  return Menu.buildFromTemplate(petMenuTemplate({
    chat: openQuick,
    screen: () => {
      openQuick();
      void explainPage().catch((error) => {
        timeline.addMessage('assistant', error.message);
        broadcast();
      });
    },
    book: () => openDashboard(),
    goals: () => openDashboard('goals'),
    watch: () => watchTools.open(),
    codex: () => openDashboard('codex'),
    'new-task': () => openDashboard('new-task'),
    'today-activity': () => openDashboard('today-activity'),
    persona: {submenu:[
      ...Object.entries(personaModes).map(([mode, label]) => ({
        id:'persona-' + mode, type:'radio', label, checked:settings.persona.mode === mode,
        click:() => saveSettings({persona:{mode}}),
      })),
      {type:'separator'},
      {id:'persona-settings', label:'性格与自定义人设…', click:() => openDashboard('persona')},
    ] },
    observe: {
      label: recorder.enabled ? '暂停观察' : '开始观察',
      click: () => {
        if (recorder.enabled || settings.consent) setRecording(!recorder.enabled);
        else openDashboard('settings');
      },
    },
    feed: () => petAction('feed'),
    sleep: () => petAction('sleep'),
    settings: () => openDashboard('settings'),
    'toggle-pet': {label: petWindow.isVisible() ? '隐藏桌宠' : '显示桌宠', click: togglePet},
    quit: () => app.quit(),
  }, settings.hiddenMenuItems));
}

function petAction(action) {
  switch (action) {
    case 'pat':
      say('摸到啦。继续陪你待一会儿。', 'happy');
      break;
    case 'feed':
      say('小鱼干收到！', 'feed');
      break;
    case 'sleep':
      say('我眯一小会儿。', 'sleep');
      break;
    default:
      throw new Error('未知的桌宠动作。');
  }
}

function setRecording(enabled) {
  if (enabled && !settings.consent) throw new Error('请先确认活动记录范围。');
  if (enabled === recorder.enabled) return;
  activityReviewer.reset();
  recorder.setEnabled(enabled, Date.now());
  status = '';
  if (!enabled) {
    imagePermissions.abort('auto');
    pageRequest?.abort();
    if (conversation?.withFrame || conversation?.usesObservation) conversation.abort();
  }
  if (enabled) startWatcher();
  else stopWatcher();
  broadcast();
}

function startWatcher() {
  if (watcher || watcherRetry || recorder.locked || !recorder.enabled || quitting) return;
  if (process.platform !== 'win32') {
    recorder.setEnabled(false, Date.now());
    status = '当前版本的活动记录需要 Windows。';
    return;
  }
  const script = readFileSync(path.join(__dirname, 'foreground.ps1'), 'utf8');
  const executable = path.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32/WindowsPowerShell/v1.0/powershell.exe',
  );
  const child = spawn(
    executable,
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
  );
  watcher = child;
  lastForegroundAt = Date.now();
  const lines = readline.createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    if (child !== watcher || quitting) return;
    let window;
    try {
      window = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof window.app !== 'string' || typeof window.handle !== 'string') return;
    const now = Date.now();
    lastForegroundAt = now;
    status = '';
    finishPlan(recorder.tick(now), now);
    const own = window.pid === process.pid;
    const autoVision=settings.vision.enabled && imagePermissions.allows('auto');
    const current = recorder.sample(own && !blockedApps.has(window.app.toLowerCase())
      ? { ...window, app: appName } : window, {
      now,
      idleMs: powerMonitor.getSystemIdleTime() * 1_000,
      blockedApps,
      ownWindow: own && settings.vision.scope !== 'display',
      cloud: autoVision,
      watchIdle: autoVision && settings.vision.watchIdle !== false,
      display: autoVision && settings.vision.scope === 'display',
    });
    if (current?.handle) {
      current.monitorPoint = window.monitorPoint;
      captureNote = '';
    } else {
      const skipPet = own && settings.vision.scope !== 'display';
      captureNote = skipPet
        ? '正在使用看山，等待返回目标窗口'
        : !window.handle || window.handle === '0'
          ? '等待前台窗口'
          : '当前窗口已跳过（休息、空闲或排除范围）';
      leisureHistory.gap();
      if (!skipPet && (observer.latest || observer.running || observer.reading || observations.length))
        cancelCapture(false);
    }
    sampleForeground(now);
    if (now - lastRefresh >= 4000) {
      lastRefresh = now;
      broadcast();
    }
  });
  const stopped = () => {
    if (watcher !== child) return;
    watcher = null;
    cancelCapture();
    recorder.cut(Date.now());
    status = '采集进程中断，正在自动重连。';
    if (!quitting && recorder.enabled && !recorder.locked)
      watcherRetry = setTimeout(() => {
        watcherRetry = null;
        startWatcher();
      }, 2000);
    broadcast();
  };
  child.once('error', stopped);
  child.once('exit', stopped);
}

function sampleForeground(now) {
  if (
    !recorder.enabled ||
    recorder.locked || selectionPause.active || movingVisualArchive ||
    !settings.vision.enabled || !imagePermissions.allows('auto') ||
    !watcher ||
    !recorder.current?.handle ||
    now - lastForegroundAt > 6000
  )
    return;
  void observer.tick(
    recorder.current,
    now,
    captureSeconds(),
    (target) =>
      recorder.enabled &&
      !recorder.locked && !selectionPause.active &&
      sameView(recorder.current, target) &&
      recorder.current?.plan?.id === target.plan?.id &&
      Date.now() - lastForegroundAt <= 6000,
  );
}

function cancelCapture(endEpisode = true, keepRecent = false) {
  companion?.cancel();
  if (!keepRecent) visualMemory?.clearRecent();
  lastRepresentative = null;
  if (endEpisode) companion?.restartClock();
  observer.reset();
  observations = [];
  if (endEpisode) leisureHistory?.interrupt();
  else leisureHistory?.gap();

  visionStatus = '';
}

function stopWatcher() {
  cancelCapture();
  displayGuard.close();
  visualMemory?.cancel();
  clearTimeout(watcherRetry);
  watcherRetry = null;
  const child = watcher;
  watcher = null;
  child?.kill();
}

function setBackgroundStop(reason, suspended) {
  const wasLocked = recorder.locked;
  if (suspended) {
    imagePermissions.abort();
    codexDesk?.suspendImages();
    watchTools?.pause();
    workflow?.images.clear();
    workflow?.privateResults.clear();
    for (const win of [mainWindow,quickWindow]) {
      if (win && !win.isDestroyed()) win.webContents.send('kanshan:close-private');
    }
    activityReviewer.reset();
    if (conversation?.withFrame || conversation?.privateRead || conversation?.usesObservation) conversation.abort();
    pageRequest?.abort();
    backgroundStops.add(reason);
    recorder.cut(Date.now());
    stopWatcher();
  } else {
    backgroundStops.delete(reason);
  }
  recorder.locked = backgroundStops.size > 0;
  if (!recorder.locked) {
    if (wasLocked) agenda.deferBrief(Date.now(), 30_000);
    startWatcher();
  }
  broadcast();
}

const displayGuard = windowInspector(0);
const selectionPause = createSelectionPause(()=>{
  observer.reset();
  companion?.cancel({keepCadence:true});
});
function screenLocked() {
  return quitting || recorder.locked || powerMonitor.getSystemIdleState(2)==='locked';
}
function displayPrivacy(signal) {
  return {inspect:displayGuard.inspect,locked:screenLocked,blockedApps:()=>blockedApps,signal};
}
const observer = new ScreenObserver({
  read: (segment,signal) => settings.vision.scope === 'display' ? guardedDisplayFrame({
    foreground:displayGuard.foreground, read:target=>displayImage(target, {
      highResolution:memoryMode()==='full', quality:imageQuality(settings), privacy:displayPrivacy(signal),
    }),
    signal,expectedHandle:recorder.foregroundHandle,blockedApps:()=>blockedApps,
    locked:screenLocked,
  }) : windowImage(segment, {quality:imageQuality(settings)}),
  sampled(frame, sameFrameAs) {
    frame.segment = recorder.beginFrame(frame.at, frame.foregroundRevision);
    sampledAt = frame.at;
    sampleCount++;
    timeline.countFrame(frame.segment.id, frame.at, false, sameFrameAs);
    if (memoryMode() === 'full') rememberFrame(frame);
    if (memoryMode() === 'light' && representativeDue(lastRepresentative,frame.at,captureSeconds())) {
      rememberFrame(frame);
      if (frame.memoryId) lastRepresentative = {at:frame.at,subject:lastRepresentative?.subject};
    }
    if (memoryMode() === 'legacy') visualMemory.keepRecent(frame.at, frame.image);
  },
  async infer(frame, previous, signal) {
    frame.previousImage = previous?.surface === 'companion_settings' || previous?.at <= (settings.personaChangedAt || 0) ? null : previous?.image;
    const encrypted = timeline.setting('visionKey');
    if (!encrypted) throw new Error('尚未连接视觉模型。');
    return classify({
      config: settings.vision,
      key: safeStorage.decryptString(Buffer.from(encrypted, 'base64')),
      image: frame.image,
      previousImage: frame.previousImage,
      gapSeconds: frame.previousImage ? (frame.at - previous.at) / 1000 : null,
      goal: frame.segment.plan?.goal || '未设目标',
      app: frame.segment.app,
      signal,
    });
  },
  record(frame, result) {
    frame.surface=result.surface;
    timeline.countFrame(frame.segment.id, frame.at, true);
    const activity = frame.segment.display ? result.activity || '桌面画面' : frame.segment.app;
    if (memoryMode() === 'light') {
      const representative = representativeFrame(frame.memoryId ? null : lastRepresentative, frame, result, captureSeconds());
      if (representative && (!lastRepresentative || frame.at >= lastRepresentative.at)) {
        if (!frame.memoryId) rememberFrame(frame, result.summary);
        if (frame.memoryId) lastRepresentative = representative;
      }
    }
    timeline.saveAnalysis(frame.segment.id, result, frame.segment.display ? activity : null, frame.at);
    if (frame.memoryId && !visualArchiveError) {
      try { visualMemory.save([{id: frame.memoryId, detail: result.summary}]); }
      catch (error) { memoryWriteError = '画面文字暂未写入：' + error.message; }
    } else if (memoryMode() === 'legacy') {
      const cached = visualMemory.temporary.find(row => row.at === frame.at);
      if (cached) cached.summary = result.summary;
    }
    frame.segment.result = result.category;
    frame.segment.resultAt = frame.at;
    if (/^(?:work|study)_/.test(result.activityCode))
      timeline.setSetting('companionWork', { at: frame.at, summary: result.summary, frame: frame.memoryId });
    recognizedAt = Date.now();
    analysisCount++;
    leisureHistory.observe(frame.at, result.category, captureSeconds(), {
        activityCode:result.activityCode, hasPlan:Boolean(frame.segment.plan),
        minutes: densityMinutes[settings.density || 'normal'],
        enabled: settings.proactiveChat,
        quiet: quiet(recognizedAt),
        advisory: true,
      });
    observations.push({
      at: frame.at,
      surface:result.surface,
      app: activity,
      summary: result.summary,
      category: result.category,
      change: result.change,
    });
    observations = observations.filter((x) => recognizedAt - x.at < 300000).slice(-150);
    const previous = observations.at(-2);
    const changed = result.change || (previous && previous.category !== result.category);
    if (previous && previous.category !== result.category) companion.cancelEvent();
    considerSpeaking(frame, changed);
    visionStatus = '最近判断 · ' + activity + ' · ' + result.summary;
    broadcast();
  },
  failed(error, retryAt) {
    visionStatus = retryAt
      ? error.message + ' 截图继续，' + new Date(retryAt).toLocaleTimeString('zh-CN',{hour12:false}) + ' 起自动重试识别。'
      : error.message;
    broadcast();
  },
});

function memoryMode() {
  return observationMode(settings.vision);
}

function textObservationSince() {
  return recorder.enabled && memoryMode()!=='time' && imagePermissions.allows('auto') && !screenLocked()
    ? imagePermissions.autoSince() : Number.MAX_SAFE_INTEGER;
}

function readDeskMemory({query,from,to},includeTasks,allowedTaskId) {
  if (screenLocked()) return {events:[],observations:[]};
  const observationSince=textObservationSince();
  const timerOnly=observationSince===Number.MAX_SAFE_INTEGER;
  return readCompanionMemory(timeline,{query,from,to,now:Date.now(),includeTasks,allowedTaskId,timerOnly,observationSince,
    blockedApps:[...blockedApps],personaBoundaryId:settings.personaBoundaryId || 0,personaChangedAt:settings.personaChangedAt || 0,
    visualMemory:!timerOnly && ['full','light'].includes(memoryMode()) && !visualArchiveError && !movingVisualArchive ? visualMemory : null});
}

function captureSeconds() {
  return captureInterval(settings.vision);
}

function rememberFrame(frame, summary) {
  if (visualArchiveError) return;
  try {
    frame.memoryId = visualMemory.add(frame.at, frame.image, summary, memoryMode()==='light');
    archivedCount++;
    memoryWriteError = '';
  } catch (error) {
    memoryWriteError = '原图未保存：' + error.message;
  }
}

function openVisualStore(file, expectedArchiveId, existingOnly) {
  return new VisualMemory(file, {
    existingOnly, expectedArchiveId,
    seal: image => safeStorage.encryptString(image.toString('base64')),
    unseal: image => Buffer.from(safeStorage.decryptString(image), 'base64'),
    onIndexed: (at, summary) => timeline.attachArchivedObservation(at, summary),
  });
}

function replaceVisualStore(next) {
  const previous = visualMemory;
  visualMemory = next;
  if (!previous) return;
  if (memoryProgress) conversation?.abort();
  // Instant-mode frames have stable, negative timestamp IDs and live only in RAM.
  next.temporary = previous.temporary;
  next.temporaryBytes = previous.temporaryBytes;
  try { previous.close(); }
  catch (error) { console.warn('关闭旧截图库时遇到读写错误：', error.message); }
}

function visualStoreOffline(error) {
  visualArchiveError = '截图库暂时无法访问。请接回原存储设备或恢复原文件，随后会自动重试。' + error.message;
  if (visualMemory?.currentFile !== ':memory:') replaceVisualStore(openVisualStore(':memory:'));
}

function restoreVisualStore() {
  const expectedId = timeline.setting('visualArchiveId');
  try {
    if (!path.isAbsolute(visualDirectory)) throw new Error('截图保存位置无效。');
    const existingOnly = Boolean(expectedId || timeline.setting('visualDirectory'));
    const file = path.join(visualDirectory, 'visual-memory.sqlite');
    const store = openVisualStore(file, expectedId, existingOnly);
    if (!expectedId) {
      try { timeline.setSetting('visualArchiveId', store.archiveId); }
      catch (error) { store.close(); throw error; }
    }
    replaceVisualStore(store);
    visualArchiveError = memoryWriteError = '';
  } catch (error) { visualStoreOffline(error); }
}

function visualMemoryState() {
  let stats;
  try { stats = visualMemory.stats(); }
  catch (error) {
    if (movingVisualArchive) memoryWriteError = '迁移中暂时无法读取截图库。';
    else visualStoreOffline(error);
  }
  return {...stats, directory:visualDirectory, customDirectory: Boolean(path.relative(app.getPath('userData'), visualDirectory)),
    unavailable:Boolean(visualArchiveError), error:visualArchiveError || memoryWriteError || visualMemory.error || '', progress:memoryProgress};
}

async function changeVisualDirectory(reset) {
  if (choosingVisualDirectory) throw new Error('正在选择截图保存位置。');
  choosingVisualDirectory = true;
  try {
    if (visualArchiveError) {
      restoreVisualStore();
      broadcast();
      if (visualArchiveError) throw new Error(visualArchiveError);
    }
    const defaultDirectory = realpathSync(app.getPath('userData'));
    let directory = defaultDirectory;
    if (!reset) {
      const selection = await dialog.showOpenDialog(mainWindow,{title:'选择截图保存文件夹', defaultPath:visualDirectory,
        properties:['openDirectory','createDirectory']});
      if (selection.canceled || !selection.filePaths?.[0] || quitting) return null;
      directory = realpathSync(selection.filePaths[0]);
    }
    const customDirectory = Boolean(path.relative(directory, defaultDirectory));
    if (!path.relative(visualDirectory,directory)) return {moved:false, directory, customDirectory};
    movingVisualArchive = true;
    observer.reset();
    visualMemory.cancel();
    if (memoryProgress) conversation?.abort();
    const result = await visualMemory.moveToFile(path.join(directory,'visual-memory.sqlite'), () => {
      if (quitting) throw new Error('看山正在退出，保留原截图位置。');
      timeline.setSetting('visualDirectory', customDirectory ? directory : null);
    });
    visualDirectory = directory;
    memoryWriteError = '';
    broadcast();
    return {...result, directory, customDirectory};
  } finally {
    movingVisualArchive = choosingVisualDirectory = false;
    if (quitAfterVisualMove) app.quit();
  }
}

function processActivityReview(now) {
  const visible = viewedFootprint && mainWindow?.isVisible() && !mainWindow.isMinimized() ? viewedFootprint : null;
  const enabled = !quitting && !recorder.locked && settings.autoClassify && settings.consent &&
    (recorder.enabled || Boolean(visible)) && Boolean(settings.vision.endpoint && hasSavedModelKey);
  if (enabled && (conversation || pageRequest)) return;
  return activityReviewer.poll(now, {enabled:Boolean(enabled), from:0, timerFrom:settings.autoClassifyTimerFrom,
    range:recorder.enabled ? undefined : visible || undefined});
}

function processMemory(now) {
  visualMemory.expireRecent(now);
  processActivityReview(now);
  if (movingVisualArchive) return;
  if (now >= nextPrune) {
    nextPrune = now + 60_000;
    if (visualArchiveError) {
      restoreVisualStore();
      if (!visualArchiveError) broadcast();
    }
    try {
      visualMemory.prune(now, settings.vision.days || 1);
    } catch (error) {
      memoryWriteError = '未能清理过期截图：' + error.message;
    }
  }
  if (recorder.locked || !recorder.enabled || !settings.vision.enabled || !imagePermissions.allows('auto') || conversation) return;
  if (visualArchiveError || !['light','full'].includes(memoryMode())) return;
  const encrypted = timeline.setting('visionKey');
  if (!encrypted) return;
  try {
    const key = safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
    void visualMemory.backlog(now, { config: settings.vision, key, imageUse:'auto' }, false, memoryMode()==='light',imagePermissions.autoSince());
  } catch (error) {
    visualMemory.error = error.message;
  }
}

function checkInInterval() {
  return settings.checkInMinutes ?? defaultCheckInMinutes;
}

function checkInStatus(now) {
  const interval = checkInInterval();
  if (!interval) return '定时搭话已关闭。';
  if (!settings.proactiveChat) return '主动搭话已关闭，到点日程照常提醒。';
  if (!recorder.enabled && !hasOpenTasks()) return '有待办或开启活动记录后，看山可以定时判断是否搭话。';
  if (!settings.vision.endpoint || !timeline.setting('visionKey')) return '连接模型后，看山可以主动搭话。';
  if (recorder.locked || recorder.breakUntil > now || quiet(now)) return '定时搭话处于休息或静音时段。';
  const decision = timeline.setting('companionDecision');
  const last = decision?.action === 'error' ? ' ' + decision.reason : '';
  const next = Math.max(companion.lastTurn + interval * 60000, companion.retryAfter);
  if (next <= now) return '定时搭话已到点，等待可用的近期内容或本轮回复。' + last;
  return '下次定时搭话约在 ' + new Date(next).toLocaleTimeString('zh-CN', {hour12:false}) + '。' + last;
}

function periodicCheckIn(now) {
  if (selectionPause.active || !companion.due(now, checkInInterval()) || companion.job) return;
  if (!settings.vision.enabled || !imagePermissions.allows('auto')) return considerSpeaking(null, false, true);
  const latest = observer.latest;
  const fresh = latest && sameView(latest.segment, recorder.current) &&
    now - latest.at < Math.max(35000, captureSeconds() * 2000);
  if (!fresh && !observations.some(item => now - item.at < 300000) && !hasOpenTasks()) return;
  return considerSpeaking(fresh ? latest : null, false, true);
}

function hasOpenTasks() {
  return Boolean(timeline.db.prepare('SELECT 1 FROM todo WHERE completed IS NULL AND reported_done_at IS NULL LIMIT 1').get());
}

function considerSpeaking(frame, change, timerTick = false) {
  if (selectionPause.active) return;
  const now = Date.now();
  const interval = checkInInterval();
  const periodic = timerTick || companion.due(now, interval);
  const timingOnly = !recorder.enabled || memoryMode() === 'time' || !imagePermissions.allows('auto');
  const observedSince = timingOnly ? null : imagePermissions.autoSince();
  const sendImage = !timingOnly && frame?.surface !== 'companion_settings' && frame?.at >= observedSince && frame.at > (settings.personaChangedAt || 0) &&
    (!periodic || change || !observations.some(row => now - row.at <= 60000));
  let recentFrames = [];
  let journalRevision;
  const eligible = () => {
    const at = Date.now();
    const hasPlan = periodic && hasOpenTasks();
    const stillTimingOnly = !recorder.enabled || memoryMode() === 'time' || !imagePermissions.allows('auto');
    return timingOnly === stillTimingOnly && !quitting && !selectionPause.active && (recorder.enabled || hasPlan) && !screenLocked() && settings.proactiveChat &&
      !quiet(at) && !conversation && !(bubble?.until > at) && !recorder.breakUntil &&
      (hasPlan || (Boolean(timingOnly ? recorder.current : recorder.current?.handle) && at - recorder.lastSeen <= 6000)) &&
      (periodic || (frame && lastChatAt < frame.at && at - frame.at < Math.max(35000, captureSeconds() * 2000))) &&
      Boolean(settings.vision.endpoint && timeline.setting('visionKey'));
  };
  return companion.consider({
    now, density: settings.density || 'normal', image: sendImage ? frame?.image : null,
    imageAt:sendImage ? frame.at : null, previousImage: sendImage ? frame?.previousImage : null, change, eligible, periodic, interval,
    current:() => journalRevision === agenda.revision(Date.now()) && (timingOnly || imagePermissions.autoSince()===observedSince),
    readMemory:lookup=>eligible() ? readDeskMemory(lookup,true) : null,
    context() {
      const schedule = agenda.companionJournal(now);
      journalRevision = schedule.revision;
      const open = new Set(schedule.journal.filter(task=>task.status==='open' || task.status==='future').map(t=>t.id));
      const personaChangedAt = settings.personaChangedAt || 0;
      const visualFrom=Math.max(personaChangedAt,observedSince || 0);
      const from = Math.max(companion.lastTurn, timingOnly ? 0 : visualFrom, now - interval * 60000);
      const episode=timingOnly ? null : leisureHistory.recent(now);
      const work=timingOnly ? null : recentPersonaWork();
      recentFrames = !timingOnly && ['full','light'].includes(memoryMode()) ?
        visualMemory.recent(now).filter(f=>f.at>=Math.max(personaChangedAt,observedSince)) : [];
      const evidence = !recorder.enabled ? {evidenceMode:'timer',foregroundTiming:[]} : timingOnly ? {
        evidenceMode:'timer', foregroundTiming:timeline.foregroundTiming(from,now),
      } : {
        evidenceMode:'visual', samples:recentSamples(now).filter(s=>s.observedAt>=observedSince), episode:episode?.first>=visualFrom ? episode : null,
        recentWork:work?.at>=visualFrom ? work : null, recentVisualMemory:recentFrames,
        sinceLastMessage: periodic ? timeline.overview(from, now) : undefined,
      };
      return { config: settings.vision, key: safeStorage.decryptString(Buffer.from(timeline.setting('visionKey'),'base64')),
        ...evidence, persona: settings.persona, personaChangedAt, goal: recorder.plan?.goal || null,
        ...(!timingOnly && evidence.samples.length && {checkinCandidates:visualCheckins.candidates(now).filter(t=>open.has(t.id))}),
        journal:schedule.journal, planBrief:schedule.planBrief, upcoming:schedule.upcoming,
        goalProgress:goals.context(now).filter(g=>open.has(g.nextStep?.id)).map(({title,nextStep,done,total,nextPeriod,nextWhen,todayStatus})=>
          ({title,nextStep,done,total,nextPeriod,nextWhen,todayStatus})),
        ...companionConversation(timeline.chat(),schedule.journal,{now,boundary:settings.personaBoundaryId || 0,personaChangedAt}),
      };
    },
    offerCheckin(decision,candidates,samples) {
      if (!eligible() || memoryMode()==='time' || !imagePermissions.allows('auto') || screenLocked()) return null;
      const offered=visualCheckins.offer(decision,candidates,samples,Date.now(),
        (task,proof)=>createCheckinReview(timeline,task,Date.now(),proof));
      if (offered) {
        say(offered.text,'curious');
        desktopNotice('看山想确认一项进度',offered.text,openQuick);
      }
      return offered;
    },
    deliver(action, message, expression, citation, taskRef) {
      const sourceId = citation?.id || (citation?.basis==='frame' && frame?.at===citation.at ? frame.memoryId : null);
      const evidence = timingOnly || !citation ? null : {...(sourceId
        ? {sources:[{id:sourceId,at:citation.at}]} : {observedAt:citation.at}),observationBasis:citation.basis};
      const archive = taskRef ? {...(evidence || {kind:'task-reference'}),taskRef} : evidence;
      if (action === 'gesture') {
        mood = {kind:expression,until:Date.now()+2400};
        broadcast();
      } else if (action === 'notify' || periodic) nudge(message, action === 'notify', archive, expression);
      else {
        timeline.addMessage('assistant', message, archive,'companion');
        say(message,expression);
      }
    },
  });
}

function recentSamples(now) {
  return observations.filter(x => now - x.at < 300000 && x.at >= (settings.personaChangedAt || 0))
    .filter((_, i, rows) => i === rows.length - 1 || i % Math.ceil(rows.length / 8) === 0)
    .map(x => ({ ...x, observedAt:x.at, at: new Date(x.at).toLocaleTimeString('zh-CN') }));
}

function recentPersonaWork() {
  const work=timeline.setting('companionWork');
  return work?.at >= (settings.personaChangedAt || 0) ? work : null;
}

function markPersonaBoundary(preferences) {
  preferences.personaChangedAt=Date.now();
  preferences.personaBoundaryId=timeline.db.prepare('SELECT COALESCE(MAX(id),0) AS id FROM chat').get().id;
}

function observationContext(now) {
  const floor=textObservationSince();
  const active = floor!==Number.MAX_SAFE_INTEGER;
  const timer = !active;
  const decision = timeline.setting('companionDecision');
  const work=active && recentPersonaWork();
  const episode=active && leisureHistory.recent(now);
  const reminderAt=timeline.setting('leisureAlertAt',null);
  const topicRefs=items=>items.filter(item=>item.evidenceMode==='timer' || active && item.at>=floor)
    .map(({at,topic})=>({at,topic}));
  return {
    canSendProactiveMessages: true,
    monitoring: active,
    observationMode: memoryMode(),
    remindersEnabled: settings.proactiveChat,
    recording: recorder.enabled && !recorder.locked,
    quietHoursNow: quiet(now),
    captureIntervalSeconds: active ? captureSeconds() : null,
    checkInMinutes: checkInInterval(),
    checkInStatus: checkInStatus(now),
    episode: episode && episode.first>=floor ? episode : null,
    lastOffPlanReminderAt: reminderAt!=null && reminderAt>=floor ? reminderAt : null,
    companionDecision: decision?.at >= (settings.personaChangedAt || 0) && (decision?.evidenceMode==='timer' ? timer : decision.at>=floor) ? decision : null,
    agreements: companion.agreements(now).map(({anchor,...agreement})=>({...agreement,
      ...(active && Array.isArray(anchor) && {anchor:anchor.filter(o=>o?.at>=floor)})})),
    recentWork: work && work.at>=floor ? work : null,
    latestSamples: active ? recentSamples(now).filter(s=>s.observedAt>=floor) : [],
    recentTopics:topicRefs(companion.topics.recent(now).slice(-8)),dismissedTopics:topicRefs(companion.topics.dismissed()),
  };
}

function saveSettings(data) {
  const prior = settings;
  const { settings: next, key, removeKey } = updatePreferences(prior, data,
    Boolean(timeline.setting('visionKey')), safeStorage.isEncryptionAvailable());
  const personaChanged=JSON.stringify(normalizePersona(prior.persona)) !== JSON.stringify(next.persona);
  if (data.autoClassify === true && !prior.autoClassify) next.autoClassifyTimerFrom = 0;
  const modeChanged = observationMode(prior.vision) !== observationMode(next.vision);
  const modelChanged = Boolean(key || removeKey || prior.vision.model !== next.vision.model);
  const scopeChanged = (prior.vision.scope || 'display') !== next.vision.scope ||
    (prior.vision.watchIdle !== false) !== next.vision.watchIdle ||
    JSON.stringify(prior.blockedApps || []) !== JSON.stringify(next.blockedApps);
  const captureChanged = modeChanged || modelChanged || scopeChanged ||
    captureInterval(prior.vision) !== captureInterval(next.vision);
  const qualityChanged = imageQuality(prior) !== imageQuality(next);

  const encrypted = key ? safeStorage.encryptString(key).toString('base64') : null;
  timeline.db.exec('BEGIN');
  try {
    if (key || removeKey) timeline.setSetting('visionKey', encrypted);
    if (personaChanged) markPersonaBoundary(next);
    timeline.setSetting('preferences', next);
    if (prior.planEveryHours !== next.planEveryHours) agenda.restartPlanInterval(next.planEveryHours, Date.now());
    timeline.db.exec('COMMIT');
  } catch (error) {
    timeline.db.exec('ROLLBACK');
    throw error;
  }
  if (next.vision.endpoint!==prior.vision.endpoint) imagePermissions.reset();
  if (modelChanged || next.vision.endpoint!==prior.vision.endpoint) {
    for (const job of communityJobs.values()) job.abort();
  }
  settings = next;
  if (personaChanged) {
    conversation?.abort();
    pageRequest?.abort();
    companion.cancel({keepCadence:true});
  }
  if (key || removeKey) hasSavedModelKey = Boolean(encrypted);
  blockedApps = new Set(next.blockedApps);
  if (!smokeMode && Boolean(prior.startup) !== Boolean(next.startup)) setWindowsStartup(next.startup);
  if (captureChanged || prior.autoClassify !== next.autoClassify) activityReviewer.reset();
  if (qualityChanged && !captureChanged) observer.reset();
  if (captureChanged) {
    if (scopeChanged || modelChanged) {workflow?.images.clear(); watchTools?.pause();}
    pageRequest?.abort();
    if (modelChanged || conversation?.withFrame || conversation?.usesObservation) conversation?.abort();
    cancelCapture(true, !modelChanged && !scopeChanged);
    visualMemory.cancel();
    memoryWriteError = '';
    captureNote = '';
    recorder.cut(Date.now());
  } else if (prior.proactiveChat !== next.proactiveChat || prior.density !== next.density ||
      prior.quietNights !== next.quietNights || prior.checkInMinutes !== next.checkInMinutes) {
    companion.cancel();
    companion.restartClock();
  }
  if (modeChanged) {
    sampledAt = recognizedAt = 0;
    sampleCount = analysisCount = archivedCount = 0;
  }
  if (prior.vision.days !== next.vision.days) nextPrune = 0;
  broadcast();
}

function modelForTest(data) {
  if (data.clearKey) throw new Error('已勾选移除密钥。请取消勾选并提供要测试的密钥。');
  const encrypted = timeline.setting('visionKey');
  const input = {mode:'time', model:data.model, endpoint:data.endpoint, key:data.key};
  const checked = updatePreferences(settings, input, Boolean(encrypted), safeStorage.isEncryptionAvailable());
  const key = checked.key || (!checked.removeKey && encrypted && safeStorage.decryptString(Buffer.from(encrypted,'base64')));
  if (!checked.settings.vision.endpoint || !key) throw new Error('请填写这个接口对应的 API Key，再测试连接。');
  return {config:checked.settings.vision,key};
}

function recordTaskCommand(text,now,hint) {
  // Keep the state change, any pending clarification, and its visible answer together.
  timeline.db.exec('SAVEPOINT task_chat');
  try {
    const result = taskCommands.execute(text,now,hint);
    if (result || hint) {
      if (!hint) timeline.addMessage('user',text);
      timeline.addMessage('assistant',result?.reply || '手帐还没有更改。你指的是哪一项？',null,result?.updated ? 'receipt' : 'task-context');
    }
    timeline.db.exec('RELEASE task_chat');
    return Boolean(result || hint);
  } catch (error) {
    timeline.db.exec('ROLLBACK TO task_chat; RELEASE task_chat');
    throw error;
  }
}

function fileSummary(id) {
  const job = timeline.setting('files:' + id);
  if (!job) throw new Error('找不到这份整理清单。');
  return {
    state: job.state,
    folder: job.root,
    items: job.items.map((i) => ({ name: i.name, group: i.group, moved: Boolean(i.moved || i.inFlight) })),
  };
}
function deliverDeskReply(reply) {
  const id=reply.savedId || timeline.addMessage('assistant',reply.text,reply.card);
  if (reply.savedId) timeline.updateZhihuMessage(id,reply.text,reply.card);
  if (reply.card?.kind==='zhihu' || reply.card?.kind==='zhihu-private') openDashboard('community',id);
}

function taskStatusCard(task) {
  return {kind:'task-status',taskId:task.id,title:task.title,created:task.created,version:task.version,done:task.completed!=null};
}

function taskChatFacts(task,history,rows,personaBoundaryId) {
  if (!task) return undefined;
  const facts={title:task.title,done:task.completed!=null,completedAt:task.completed,reportedDoneAt:task.reportedDoneAt,due:task.due};
  // Describe where the reference came from. A timestamp on a picture never
  // certifies completion, and an old receipt can mention a different next step.
  const related=history.slice(-20).filter(row=>{
    const p=row.proposal, ref=p?.taskRef;
    return row.role==='assistant' && row.id>personaBoundaryId && (ref?.id===task.id && ref.created===task.created ||
      ['task-reminder','task-status','checkin-review'].includes(p?.kind) && p.taskId===task.id &&
        p.title===task.title && (p.created==null ? row.sent_at>=task.created : p.created===task.created));
  });
  const events=related.slice(-4).map(row=>{
    const p=row.proposal;
    const event={origin:row.origin,at:row.sent_at,observationBasis:p?.observationBasis,
      screenAt:p?.sources?.[0]?.at || p?.observedAt || null};
    if (p?.kind==='checkin-review') event.manualConfirmed=row.action_taken===1;
    if (p?.kind==='task-status') event.checkedAtTheTime=p.done;
    if (['reminder','companion'].includes(row.origin) && !rows.some(other=>other.id!==task.id && row.content.includes(other.title)))
      event.quote=row.content.slice(0,500);
    return event;
  });
  return {facts,events};
}

function deliverCheckinResult(result,now) {
  const source=result?.task || result?.factTask;
  const sayWhich=()=>timeline.addMessage('assistant',result?.reply || '你想勾哪一项？告诉我任务名称就好。',
    null,result?.clarify===false?'task-context':'checkin-clarify');
  if (!source) return sayWhich();
  timeline.db.exec('SAVEPOINT chat_task_review');
  try {
    const live=taskCommands.rows().find(t=>t.id===source.id && t.created===source.created && t.title===source.title);
    if (!live || live.version!==source.version) {
      if (live?.completed!=null) timeline.addMessage('assistant','手帐里「'+live.title+'」已经勾选了。',taskStatusCard(live),'task-context');
      else timeline.addMessage('assistant','这项待办刚刚有了变动。你现在指的是哪一项？',null,'checkin-clarify');
    } else {
      if (typeof result.reportedDone==='boolean' && live.completed==null)
        timeline.noteTaskReported(live,result.reportedDone ? now : null);
      if (!result.task || live.completed!=null || result.reportedDone===false) {
        const reply=result.reply || (live.completed!=null ? '手帐里「'+live.title+'」已经勾选了。' : '收到，「'+live.title+'」还要继续做。');
        timeline.addMessage('assistant',reply,taskStatusCard(live),'task-context');
      } else {
        const review=createCheckinReview(timeline,live,now);
        if (review?.reused) timeline.addMessage('assistant','「'+live.title+'」的打卡卡片就在上面，点一下即可确认。',taskStatusCard(live),'task-context');
        else if (!review) sayWhich();
      }
    }
    timeline.db.exec('RELEASE chat_task_review');
  } catch (error) {
    timeline.db.exec('ROLLBACK TO chat_task_review; RELEASE chat_task_review');
    throw error;
  }
}

async function talk(data) {
  const text = typeof data.text === 'string' ? data.text.trim() : '';
  if (!text || text.length > 1_500) throw new Error('请输入 1 到 1500 个字符。');
  if (conversation || pageRequest) throw new Error('上一条消息还在处理。');
  if (screenLocked()) throw new Error('桌面已锁定或正在休眠。解锁后可以继续聊天和查看手帐。');
  const now = Date.now();
  lastChatAt = now;
  companion.cancel();
  companion.restartClock(now);
  const history=timeline.chat().filter(row=>row.origin!=='community-request');
  const last=history.at(-1);
  const storedPending = timeline.setting('pendingReminder');
  const lookup = queryDayAgenda(timeline,text,now);
  if (lookup) {
    timeline.addMessage('user',text);
    timeline.addMessage('assistant',lookup.reply,null,'task-context');
    broadcast();
    return;
  }
  const intent = appointment(text, now, storedPending, history) || unbackedAppointmentConfirmation(text,history,now);
  if (intent) {
    if (intent.kind === 'save') timeline.recordTask(intent, now, text);
    else {
      timeline.addMessage('user', text);
      timeline.setSetting('pendingReminder', intent.kind === 'ask' ? intent.pending ?? intent.title : null);
      const reply = intent.kind === 'ask'
        ? intent.reply || '什么时候提醒你「' + intent.title + '」？比如明晚八点。'
        : '好，这条先放下。';
      timeline.addMessage('assistant', reply, null, 'appointment-clarify');
    }
    broadcast();
    return;
  }
  const rows=taskCommands.rows();
  if (wantsCheckinReview(text,rows,history,now)) {
    const job=conversation=new AbortController();
    try {
      if (timeline.setting('pendingTaskCommand')) timeline.setSetting('pendingTaskCommand',null);
      timeline.addMessage('user',text);
      broadcast();
      const result=await resolveCheckinTarget({text,rows,history,now,
        model:data.share===true?modelOptions():null,signal:job.signal});
      if (quitting || job.signal.aborted) return;
      deliverCheckinResult(result,Date.now());
    } finally {
      if (conversation===job) conversation=null;
      broadcast();
    }
    return;
  }
  if (recordTaskCommand(text,now)) {
    broadcast();
    return;
  }
  if (companion.topics.declineReply(text, last)) {
    timeline.addMessage('user', text);
    timeline.addMessage('assistant', '好，这件事我就放下了。');
    broadcast();
    return;
  }
  const reminderStatus=agenda.reminderStatus(text,now);
  if (reminderStatus) {
    timeline.addMessage('user',text);
    timeline.addMessage('assistant',reminderStatus);
    broadcast();
    return;
  }
  if (
    /为什么.{0,6}(?:没|不).{0,4}提醒|怎么.{0,5}(?:没|不).{0,4}提醒|(?:娱乐|刷视频|摸鱼).{0,10}(?:多久|多长时间|什么时候开始)|(?:几点|什么时候).{0,6}开始.{0,5}(?:娱乐|刷视频|摸鱼)/.test(
      text,
    ) &&
    !/待办|到点|会议|考试|昨天|前天|上午|下午|昨晚|上周|上星期|今天一共|全天/.test(text)
  ) {
    timeline.addMessage('user', text);
    timeline.addMessage('assistant', monitoringReply(observationContext(now)));
    broadcast();
    return;
  }
  const encrypted = timeline.setting('visionKey');
  const config = settings.vision;
  const modelReady = Boolean(encrypted && config.endpoint);
  const selection = data.regionId && !recorder.locked ? workflow.image(data.regionId) : null;
  if (data.regionId && !selection) throw new Error('圈选画面已过期，请重新圈选。');
  const shortcut=localDeskAction(text);
  const directAction=(shortcut?.action==='zhihu' || !modelReady) ? shortcut : null;
  if (directAction && (!modelReady || !data.frame && !selection || ['feedback','favorites'].includes(directAction.mode))) {
    const job=conversation=new AbortController();
    job.withFrame=Boolean(selection || data.frame);
    job.privateRead=['feedback','favorites'].includes(directAction.mode);
    try {
      if (job.privateRead && screenLocked()) throw new Error('解锁后才能查看个人知乎资料。');
      timeline.addMessage('user',text,null,directAction.action==='zhihu' ? 'community-request' : 'user'); broadcast();
      const frame=data.frame===true && !selection && directAction.action==='codex_start' ? await recentFrame(job.signal) : null;
      const reply=await workflow.run(directAction,{signal:job.signal,selection,imageKey:data.regionId,frame,text,
        model:modelReady?modelOptions():null});
      if (!quitting && !job.signal.aborted) deliverDeskReply(reply);
    } catch (error) {
      if (!quitting && !job.signal.aborted) timeline.addMessage('assistant',error.message);
    } finally {if(conversation===job) conversation=null;broadcast();}
    return;
  }
  if (!modelReady) {
    timeline.addMessage('user', text);
    timeline.addMessage(
      'assistant',
      /提醒|待办|日程|安排|计划|考试|记一下/.test(text)
        ? '这条安排需要模型帮我理解，目前还没有写入手帐。点聊天框上方的「连接模型」，或直接在手帐里填写日期和时间。'
        : '我现在使用本地模式。点聊天框上方的「连接模型」后，就可以自由聊天和规划日程。',
    );
    broadcast();
    return;
  }
  const pending = currentPending(storedPending,history,now)?.title || null;
  const key = safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
  const persona = settings.persona;
  const job = new AbortController();
  job.withFrame = data.frame === true || Boolean(selection);
  conversation = job;
  const userMessageId=timeline.addMessage('user', text);
  // Freeze this turn before asynchronous capture can interleave an agenda notification.
  const previous=timeline.chat();
  const focused=focusTask(text,rows,history,now);
  function readMemory(lookup) {
    job.signal.throwIfAborted();
    job.privateRead=true;
    return readDeskMemory(lookup,data.share===true,focused?.id);
  }
  broadcast();
  try {
    const observationSince=textObservationSince();
    job.usesObservation=observationSince!==Number.MAX_SAFE_INTEGER;
    const report = data.share === true && !screenLocked()
      ? timeline.chatReport(...localDay(),{observationSince,blockedApps}) : null;
    let recentMemory;
    if (report) {
      const recent=readMemory({from:now-15*60000,to:now});
      // The adjacent dialogue already contains the ordinary user/assistant turns.
      const events=recent.events.filter(row=>row.role==='assistant' && row.origin!=='chat').slice(-4);
      const observations=recent.observations.slice(-3);
      if (events.length || observations.length) recentMemory={events,observations};
    }
    const wantsPicture=Boolean(selection || data.frame===true);
    const granted=!wantsPicture || await askToSendImage('manual');
    if (job.signal.aborted || quitting) return;
    let frame = granted ? selection?.frame || null : null,
      frameFailure = granted ? '' : '未授权发送聊天图片，本次按文字回答。';
    if (granted && !frame && data.frame === true) {
      try {
        frame = await recentFrame(job.signal);
      } catch (error) {
        if (job.signal.aborted) return;
        frameFailure = error.message;
      }
    }
    const {result,frameFailure:unavailable,usedFrame}=await converseWithTools({
      persona,
      personaChangedAt:settings.personaChangedAt || 0, personaBoundaryId:settings.personaBoundaryId || 0,
      observation: { ...observationContext(Date.now()), frameFailure },
      pending,
      frame,
      mayReadCurrentScreen: !recorder.locked && imagePermissions.allows('manual') && !data.frame && !selection,
      config,
      key,
      previous,
      goal: recorder.plan?.goal || null,
      report,recentMemory,readMemory,observationSince,focusedTask:taskChatFacts(focused,history,rows,settings.personaBoundaryId || 0),
      tasks: report ? timeline.tasks() : [],
      readAgenda:scope=>screenLocked() ? {status:'unavailable',reply:'解锁后才能查看手帐。'} :
        readRequestedAgenda(timeline,{text,now,scope}),
      historyAvailable: !recorder.locked,
      momentWindowSeconds: Math.max(30, captureSeconds()),
      now: Date.now(),
      signal: job.signal,
    },area=>workflow.context(area,now,{share:data.share===true,text,history:previous}));
    if (!job.signal.aborted && !quitting) {
      if (result.agendaRead) {
        timeline.addMessage('assistant',result.reply,null,'task-context');
      } else if (result.openCommunity) {
        timeline.tagCommunityRequest(userMessageId);
        openDashboard('community');
      } else if (result.taskCommand) {
        recordTaskCommand(text,Date.now(),result.taskCommand);
      } else if (result.goalAction) {
        const message=await goals.chatFromModel(result.goalAction,text,{config,key,signal:job.signal},Date.now());
        if (!quitting && !job.signal.aborted) timeline.addMessage('assistant',message,null,'goal');
      } else if (result.deskAction) {
        if (result.deskAction.action==='zhihu') timeline.tagCommunityRequest(userMessageId);
        const reply=await workflow.run(result.deskAction,{signal:job.signal,selection,imageKey:data.regionId,frame,text,model:{config,key},
          retainSources:(content,card)=>{
            const id=timeline.addMessage('assistant',content,card);
            broadcast();
            return id;
          }});
        if (!quitting && !job.signal.aborted) deliverDeskReply(reply);
      } else if (result.currentScreen) {
        job.withFrame = true;
        const reply = await answerFromScreen(text, job.signal, persona);
        if (!job.signal.aborted && !quitting)
          timeline.addMessage('assistant', reply, {kind:'recall', imageCount:1, sources:[]});
      } else if (result.recall) {
        job.withFrame = true;
        if (recorder.locked) return;
        if (movingVisualArchive && result.recall.mode !== 'overview') throw new Error('正在迁移截图，完成后即可回看原图。');
        memoryProgress = { done: 0, total: 0, mode: result.recall.mode };
        broadcast();
        const {mode,from,to} = result.recall;
        if (mode === 'overview') {
          // A review can be offline while the existing local timeline is still usable.
          try { await activityReviewer.day(from,to,job.signal); } catch {}
          job.signal.throwIfAborted();
        }
        const activity = timeline.overview(from,to);
        if (mode === 'overview') {
          const summary = timeline.activitySummary(from,to);
          activity.distribution = summary.distribution.map(({label,duration})=>({label,seconds:Math.round(duration/1000)}));
          activity.totalPeriods = summary.blocks.length;
          const longest = [...summary.blocks].sort((a,b)=>b.duration-a.duration).slice(0,40).sort((a,b)=>a.started-b.started);
          activity.periods = longest.map(({label,examples,started,ended,duration,interruptionMs})=>({
            label, examples, start:new Date(started).toLocaleString('zh-CN'), end:new Date(ended).toLocaleString('zh-CN'),
            seconds:Math.round(duration/1000), briefDetourSeconds:Math.round(interruptionMs/1000),
          }));
        }
        const recalled = await visualMemory.recall({
          ...result.recall, question: text, persona, options: { config, key, signal: job.signal },
          activity,imageAccess:imagePermissions.allows('recall'),
          progress: (done, total) => { memoryProgress = { done, total }; broadcast(); },
        });
        if (!job.signal.aborted && !quitting)
          timeline.addMessage('assistant', safeCheckinReply(recalled.reply), {
            kind:'recall',basis:recalled.basis,imageCount:recalled.imageCount,sources:recalled.sources,
          });
      } else if (result.topicChange) {
        const {at, muted} = result.topicChange;
        const saved = companion.topics.setDismissed(at, muted);
        timeline.addMessage('assistant', saved
          ? (muted ? '好，这件事我就放下了。' : '好，之后我们可以再聊这件事。')
          : '你指的是我先前提的哪件事？');
      } else if (result.agreement) {
        const last = observations.filter(o=>now-o.at < 120000).slice(-4);
        const receipt = companion.agree(result.agreement, Date.now(), last);
        const paused = !recorder.enabled || !settings.proactiveChat || recorder.locked;
        const status = paused ? ' 当前主动观察或搭话已暂停，恢复后才会判断。' :
          !config.enabled ? ' 当前只计时，可以根据前台时长和待办判断；依赖画面的条件需开启视觉档。' : '';
        timeline.addMessage('assistant', receipt + (result.agreement.text ? status : ''));
      } else if (result.create) timeline.recordTask(result.create, Date.now());
      else {
        const current=focused && taskCommands.rows().find(t=>t.id===focused.id && t.created===focused.created);
        if (focused && !result.proposal && result.pending===undefined &&
            (!current || current.version!==focused.version || current.reportedDoneAt!==focused.reportedDoneAt)) {
          const latest=!current?'这项待办刚从手帐移除了。':
            '手帐刚有更新，「'+current.title+'」'+(current.completed!=null?'已经勾选了。':current.reportedDoneAt!=null?
            '已记下你说做完了，暂未勾选。':'目前还没有勾选。');
          timeline.addMessage('assistant',latest,current ? taskStatusCard(current) : null,'task-context');
          return;
        }
        if (result.pending !== undefined) timeline.setSetting('pendingReminder', result.pending);
        timeline.addMessage(
          'assistant',
          result.reply + (unavailable ? '\n（这次没有附上画面，按文字回复。）' : ''),
          result.proposal || (usedFrame ? {kind:'recall', imageCount:1, sources:[]} :
            focused ? {kind:'task-reference',taskRef:focused} : null),
        );
      }
    }
  } catch (error) {
    if (!job.signal.aborted && !quitting)
      timeline.addMessage('assistant', '这次没能完成回复。' + error.message);
  } finally {
    if (conversation === job) conversation = null;
    memoryProgress = null;
    broadcast();
  }
}

function finishTask(id, done, now) {
  timeline.db.exec('SAVEPOINT manual_task');
  try {
    const receipt = agenda.complete(id, done, now);
    const feedback=receipt && (goals.feedback(id,now) || receipt);
    if (feedback) {
      const task=taskCommands.rows().find(row=>row.id===id);
      timeline.addMessage('assistant',feedback,taskStatusCard(task),'receipt');
    }
    timeline.db.exec('RELEASE manual_task');
    return feedback;
  } catch (error) {
    timeline.db.exec('ROLLBACK TO manual_task; RELEASE manual_task');
    throw error;
  }
}

async function openPublicDiscussion({mode,query,excludeUrls}) {
  if (!['discuss','discover','search','hot','example'].includes(mode)) throw new Error('请选择公开的知乎内容。');
  const needsTopic=mode==='discuss' || mode==='search';
  const topic=typeof query==='string' ? query.trim() : '';
  if (needsTopic && !topic || topic.length>180) throw new Error('请输入 1 到 180 字的话题。');
  const text=mode==='example'?'体验知乎讨论示例':mode==='hot'?'看看知乎热榜':
    mode==='discover'?'挑个知乎问题聊聊':(mode==='discuss'?'找个知乎问题聊聊：':'搜索知乎：')+topic;
  return communityJob(Symbol(),async signal=>{
    const result=await workflow.run({action:'zhihu',mode,query:needsTopic || mode==='discover'?topic:'',
      ...(mode==='discover' && {excludeUrls})},{text,signal});
    signal.throwIfAborted();
    const id=timeline.addMessage('assistant',result.text,result.card);
    return timeline.letter(id);
  });
}

async function communityJob(id,work) {
  if (communityJobs.has(id)) throw new Error('这张讨论卡正在处理上一条请求。');
  const controller=new AbortController();
  communityJobs.set(id,controller);
  try { return await work(controller.signal); }
  finally { communityJobs.delete(id); broadcast(); }
}

async function communityTurn({id,mode,text=''}) {
  const row=timeline.withDiscussion(timeline.letter(id));
  if (!row) throw new Error('这张公开讨论卡已经不可用。');
  const previous=mode==='summary' ? row.discussion.find(turn=>turn.mode==='summary') : row.discussion.at(-1);
  if (previous && previous.mode===mode && (mode==='summary' || (typeof text==='string' && previous.text===text.trim()))) return row;
  return communityJob(id,async signal=>{
    const turn=await discussZhihu(row,mode,text,modelOptions(),signal);
    signal.throwIfAborted();
    timeline.saveDiscussionTurn(id,turn);
    return timeline.withDiscussion(timeline.letter(id));
  });
}

async function discussionAnswers(row,text,opinion='',sourcesOnly=false) {
  if (row?.proposal?.kind!=='zhihu' || row.proposal.mode!=='discuss' || !row.proposal.entries[0])
    throw new Error('请从想讨论的知乎问题打开回答。');
  const source=row.proposal.entries[0];
  if (typeof opinion!=='string' || opinion.length>400) throw new Error('请将参与对照的看法写在 400 字以内。');
  opinion=opinion.trim();
  if (sourcesOnly) {
    const saved=timeline.answersForQuestion(row.id);
    if (saved) return saved;
    return communityJob(row.id,async signal=>{
      const result=await workflow.run({action:'zhihu',mode:'answers',url:source.url,query:source.title},
        {text,signal,answerExample:Boolean(row.proposal.sampleDate)});
      signal.throwIfAborted();
      const id=timeline.addMessage('assistant',result.text,{...result.card,discussionId:row.id});
      return timeline.withDiscussion(timeline.letter(id));
    });
  }
  const saved=timeline.answersForQuestion(row.id);
  const previous=saved && Date.now()-saved.sent_at<15*60000 && saved.proposal.entries.length ? saved : null;
  return communityJob(row.id,async signal=>{
    const model=modelOptions();
    const result=await workflow.run({action:'zhihu',mode:'answers',url:source.url,query:source.title},{
      text:'关于「'+source.title+'」，几位答主各自怎么想？保留依据和出处。'+
        (opinion?'我想对照自己的看法：'+opinion:'仅在确有分歧时指出。'),
      answerExample:Boolean(row.proposal.sampleDate),cachedAnswers:previous?.proposal && {...previous.proposal,digest:false},
      signal,model:opinion?null:model});
    signal.throwIfAborted();
    const card={...result.card,discussionId:row.id};
    const id=timeline.addMessage('assistant',result.text,card);
    if (opinion) {
      const turn=await discussZhihu({proposal:card,discussion:previous?.discussion || []},'opinion',opinion,model,signal);
      signal.throwIfAborted();
      timeline.saveDiscussionTurn(id,turn);
      timeline.updateZhihuMessage(id,[turn.reply,turn.questions[0]].filter(Boolean).join('\n\n'),{...card,digest:true});
    }
    return timeline.withDiscussion(timeline.letter(id));
  });
}

function quiet(now) {
  const h = new Date(now).getHours();
  return settings.quietNights !== false && (h < 8 || h >= 23);
}
function desktopNotice(title, text, open, always = false) {
  if (smokeMode || (!always && petWindow.isVisible()) || !Notification.isSupported()) return;
  reminderNotice = new Notification({ title, body: text });
  reminderNotice.on('click', open);
  reminderNotice.show();
}
function nudge(text, always = false, proposal = null, kind = 'idle', origin = 'companion') {
  timeline.addMessage('assistant', text, proposal, origin);
  say(text, kind);
  desktopNotice('刘看山', text, openQuick, always);
}
function previewReminder() {
  if (!smokeMode && !petWindow.isVisible()) petWindow.showInactive();
  nudge('这是一条测试提醒。平时看山也会用这个气泡提醒你，消息会留在「看山来信」。', true);
}
function dailyNote(now) {
  if (recorder.locked || conversation || bubble?.until > now) return;
  let reference = null;
  const lines = agenda.daily(now, quiet(now), recorder.current?.result, settings, taskRef => {reference={kind:'task-reference',taskRef};});
  for (const text of lines) nudge(text,false,reference,'idle','plan');
}

async function recentFrame(signal) {
  return manualScreen.capture({
    signal, scope:settings.vision.scope, blockedApps:()=>blockedApps, locked:screenLocked,
    foreground:manualScreen.currentForeground,
    read:(target,scope)=>manualScreen.readTarget(target,scope,displayPrivacy(signal),{quality:imageQuality(settings)}),
  });
}

async function answerFromScreen(question, signal, persona = settings.persona, selectedFrame = null) {
  if (!timeline.setting('visionKey') || !settings.vision.endpoint)
    throw new Error('请先在偏好设置中连接支持图片的模型。');
  const frame = selectedFrame || await recentFrame(signal);
  signal.throwIfAborted();
  const key = safeStorage.decryptString(Buffer.from(timeline.setting('visionKey'), 'base64'));
  return answerScreenQuestion({question,frame,persona,config:settings.vision,key,signal});
}

async function explainPage(data = {}) {
  if (pageRequest || conversation) throw new Error('请等当前回复完成再读屏。');
  if (screenLocked()) throw new Error('解锁后才能读屏。');
  if (!timeline.setting('visionKey') || !settings.vision.endpoint)
    throw new Error('请先在偏好设置中连接支持图片的模型。');
  const selected = Object.hasOwn(data,'regionId');
  const question = String(data.question || '').trim().slice(0,600) || '这页在讲什么？请告诉我内容和要点。';
  function selectedFrame() {
    const image = workflow.image(data.regionId);
    if (!image?.frame) throw new Error('选定的画面已过期，请重新选择。');
    return image.frame;
  }
  if (selected) selectedFrame();
  const job = new AbortController();
  pageRequest = job;
  broadcast();
  try {
    if (!await askToSendImage('manual')) throw new Error('未授权发送读屏图片，可以继续文字聊天。');
    job.signal.throwIfAborted();
    if (screenLocked()) throw new Error('解锁后才能读屏。');
    const frame = selected ? fitImageDataURL(selectedFrame(), imageQuality(settings)) : null;
    const reply = await answerFromScreen(question, job.signal, settings.persona, frame);
    if (!job.signal.aborted && !quitting) {
      timeline.addMessage('user', selected ? '看一下选定的画面。' + question : '帮我看一眼当前画面。');
      timeline.addMessage('assistant', reply, {kind:'recall', imageCount:1, sources:[]});
      return reply;
    }
  } finally {
    if (pageRequest === job) pageRequest = null;
    broadcast();
  }
}

function allow(event, window) {
  return window && !window.isDestroyed() && !event.sender.isDestroyed() &&
    event.sender === window.webContents && event.senderFrame === event.sender.mainFrame;
}

function registerIpc() {
  const protectedPreviews=new WeakMap();
  function protectPreview(win,key) {
    let state=protectedPreviews.get(win);
    if (!state) {
      win.setContentProtection(true);
      state={keys:new Set(),resume:selectionPause.hold()};
      const sender=win.webContents;
      state.clear=()=>{
        if (!win.isDestroyed()) win.setContentProtection(false);
        state.resume();
        win.removeListener('closed',state.clear);
        sender.removeListener('render-process-gone',state.clear);
        protectedPreviews.delete(win);
      };
      protectedPreviews.set(win,state);
      win.once('closed',state.clear);
      win.webContents.once('render-process-gone',state.clear);
    }
    state.keys.add(key);
  }
  function releasePreview(win,key) {
    const state=protectedPreviews.get(win);
    if (!state || !state.keys.delete(key) || state.keys.size) return;
    state.clear();
  }
  const sourcePickers=new Map();
  function pauseSourcePicker(sender) {
    if(sourcePickers.has(sender)) return;
    const win=BrowserWindow.fromWebContents(sender), release=selectionPause.hold();
    const close=()=>{
      release();sourcePickers.delete(sender);
      win?.removeListener('hide',close);sender.removeListener('destroyed',close);sender.removeListener('render-process-gone',close);
    };
    sourcePickers.set(sender,close);
    win?.once('hide',close);sender.once('destroyed',close);sender.once('render-process-gone',close);
  }
  ipcMain.handle('kanshan:action', async (event, action, data = {}) => {
    const isDashboard = allow(event, mainWindow) || allow(event, quickWindow);
    if (!isDashboard && !allow(event, petWindow)) throw new Error('未知的应用窗口。');
    const now = Date.now();
    if (isDashboard && typeof action==='string' && action.startsWith('codex-')) {
      const result=await codexDesk.action(action,data);
      if ((data.draftId!=null && (action==='codex-start' || action==='codex-follow')) || result?.reconciledTurnId) broadcast();
      return result;
    }
    switch (action) {
      case 'letter-page':
        if (allow(event,mainWindow)) return timeline.letterPage(data.direction,data.cursor,data.first);
        break;
      case 'region-sources':
        if (isDashboard && !screenLocked()) {pauseSourcePicker(event.sender);return watchTools.sources();}
        throw new Error('请先解锁桌面。');
      case 'region-sources-closed':
        if (isDashboard) sourcePickers.get(event.sender)?.();
        return;
      case 'select-region': {
        if (!isDashboard || screenLocked()) throw new Error('当前无法圈选画面。');
        const resume=selectionPause.hold();
        const sender=BrowserWindow.fromWebContents(event.sender);
        const restore=sender?.isVisible() && data.kind==='display';
        if (restore) sender.hide();
        try {
          if (restore) await new Promise(resolve=>setTimeout(resolve,150));
          const selection=await watchTools.selectSource(data);
          return recorder.locked ? null : workflow.keep(selection);
        } finally {
          resume();
          if (restore && !quitting && !recorder.locked && !sender.isDestroyed()) {sender.show();sender.focus();}
        }
      }
      case 'region-preview':
        if (isDashboard && !screenLocked()) {
          const item = workflow.image(data.id);
          if (!item) return null;
          const url = fitImageDataURL(item.frame, imageQuality(settings));
          if (data.purpose === 'screen-preview') {
            if (!allow(event,mainWindow)) throw new Error('请在手帐中预览画面。');
            protectPreview(mainWindow,'screen-region:' + data.id);
            return {url,expiresAt:item.expires};
          }
          return url;
        }
        break;
      case 'region-preview-closed':
        if (allow(event,mainWindow)) releasePreview(mainWindow,'screen-region:' + data.id);
        break;
      case 'forget-region':
        if (isDashboard) workflow.images.delete(data.id);
        break;
      case 'watch-open':
        if (isDashboard && !recorder.locked) {
          const selection=data.regionId ? workflow.image(data.regionId) : null;
          if (data.regionId && !selection) throw new Error('圈选画面已过期，请重新圈选。');
          if (selection && !selection.target) throw new Error('持续盯梢需要固定窗口。请圈选应用窗口，或在盯梢里重新选。');
          watchTools.open(selection ? {type:'window',target:selection.target} : undefined);
        }
        break;
      case 'zhihu-account-status':
        if (allow(event,mainWindow)) return zhihuAccount.status();
        break;
      case 'zhihu-account-login':
        if (allow(event,mainWindow) && !screenLocked()) return zhihuAccount.login();
        break;
      case 'zhihu-account-cancel':
        if (allow(event,mainWindow)) return zhihuAccount.cancel();
        break;
      case 'zhihu-account-collections': {
        if (!allow(event,mainWindow) || screenLocked() || !/^[\w-]{36}$/.test(data.viewId || '')) throw new Error('当前无法打开个人收藏。');
        const win=mainWindow;
        protectPreview(win,data.viewId);
        try {
          const items=await zhihuAccount.collections();
          if (screenLocked()) throw new Error('解锁后可重新打开收藏。');
          return items;
        } catch (error) {releasePreview(win,data.viewId);throw error;}
      }
      case 'zhihu-account-logout':
        if (allow(event,mainWindow)) {
          workflow.privateResults.clear();
          for (const win of [mainWindow,quickWindow]) if (win && !win.isDestroyed()) win.webContents.send('kanshan:close-private');
          return zhihuAccount.logout();
        }
        break;
      case 'zhihu-community-history':
        if (allow(event,mainWindow)) return timeline.communityCards(data.beforeId);
        break;
      case 'zhihu-community-query':
        if (allow(event,mainWindow)) return openPublicDiscussion(data);
        break;
      case 'zhihu-choose-question': {
        if (!allow(event,mainWindow)) break;
        const card=Number.isSafeInteger(data.id) && timeline.letter(data.id)?.proposal;
        const source=card?.kind==='zhihu' && card.entries.find(entry=>entry.url===data.url);
        const url=source && (card.mode==='discover'?questionURL(source.url):source.questionUrl);
        if (!url) throw new Error('请从当前结果中选择有原问题链接的条目。');
        const existing=timeline.publicQuestion(url);
        if (existing) return existing;
        const question=card.mode==='discover'?{...source,url}:{url,title:source.title};
        const id=timeline.addMessage('assistant','知乎上有人问：「'+source.title+'」你怎么看？',
          {kind:'zhihu',mode:'discuss',query:card.query,entries:[question]});
        broadcast();
        return timeline.letter(id);
      }
      case 'zhihu-source': {
        const url = sourceURL(data.url);
        if (allow(event,mainWindow) && url) await shell.openExternal(url);
        break;
      }
      case 'zhihu-private-preview':
        if (allow(event,mainWindow) && !screenLocked()) {
          const ref=timeline.letter(data.id)?.proposal;
          if (ref?.kind==='zhihu-private') {
            const card=workflow.privateResult(ref.token);
            if (!card) return null;
            protectPreview(mainWindow,data.viewId || data.id);
            return {...card,expiresAt:workflow.privateResults.get(ref.token).expires};
          }
        }
        return null;
      case 'zhihu-private-close':
        if (allow(event,mainWindow)) releasePreview(mainWindow,data.viewId || data.id);
        break;
      case 'zhihu-question-answers':
        if (allow(event,mainWindow)) return discussionAnswers(timeline.letter(data.id),'看看这道知乎问题的其他答主怎么说。',data.opinion,data.sourcesOnly===true);
        break;
      case 'zhihu-discussion-turn':
        if (allow(event,mainWindow)) return communityTurn(data);
        break;
      case 'zhihu-discussion-cancel':
        if (allow(event,mainWindow)) communityJobs.get(data.id)?.abort();
        break;
      case 'zhihu-summarize': {
        if (!allow(event,mainWindow)) break;
        if (!Number.isSafeInteger(data.id)) throw new Error('请选择要整理的知乎来源。');
        const row=timeline.letter(data.id);
        if (row?.proposal?.kind!=='zhihu' || !row.proposal.entries.some(entry=>entry.summary)) throw new Error('没有可整理的来源摘录。');
        if (row.proposal.digest) return row;
        return communityJob(row.id,async signal=>{
          const content=await summarizeZhihu(row.proposal,row.proposal.query,modelOptions(),signal);
          signal.throwIfAborted();
          timeline.updateZhihuMessage(row.id,content,{...row.proposal,digest:true});
          return timeline.letter(row.id);
        });
      }
      case 'goals-list':
        if (isDashboard) return goals.list(now);
        break;
      case 'goals-remove-empty':
        if (isDashboard) {
          const message=goals.removeEmpty(data.id,data.revision);
          broadcast();
          return message;
        }
        break;
      case 'goals-day':
        if (allow(event,mainWindow)) return goals.dayPoster(data.day,data.showDetails===true,data.showTasks===true);
        break;
      case 'goals-action':
        if (isDashboard) {
          const message=await goals.chat(data,modelOptions(),now);
          if (!quitting) { timeline.addMessage('assistant',message,null,'goal'); broadcast(); }
          return message;
        }
        break;
      case 'goals-poster':
        if (allow(event,mainWindow)) return exportGoalPoster({dialog,parent:mainWindow,goals,data});
        break;
      case 'skin':
        return skin || null;
      case 'choose-skin': {
        if (!allow(event, mainWindow)) break;
        const pick = await dialog.showOpenDialog(mainWindow, {title:'选择角色动作目录', properties:['openDirectory']});
        if (pick.canceled) return;
        skin = await loadSkin(pick.filePaths[0]);
        timeline.setSetting('skinFolder', pick.filePaths[0]);
        skinVersion++;
        broadcast();
        break;
      }
      case 'reset-skin':
        if (!allow(event, mainWindow)) break;
        skin = null;
        timeline.setSetting('skinFolder', null);
        skinVersion++;
        broadcast();
        break;
      case 'ready':
        if (allow(event, mainWindow)) {
          dashboardReady = true;
          sendDashboardRoute();
        }
        broadcast();
        break;
      case 'file-history':
        if (allow(event, mainWindow)) return files.history(timeline.db);
        break;
      case 'file-preview':
        if (isDashboard) return fileSummary(data.id);
        break;
      case 'file-undo':
        if (isDashboard) {
          const job = timeline.setting('files:' + data.id);
          if (!job) throw new Error('找不到这份整理清单。');
          const result = files.undo(job, j => timeline.setSetting('files:' + j.id, j));
          const message = '已撤回 ' + result.count + ' 个文件。' +
            (result.skipped ? result.skipped + ' 个因已改动、名称冲突或不可访问而保留原位。' : '');
          timeline.addMessage('assistant', message);
          broadcast();
          return message;
        }
        break;
      case 'quick':
        openQuick();
        break;
      case 'hide-quick':
        quickWindow.hide();
        break;
      case 'explain':
        if (isDashboard) return explainPage(data);
        break;
      case 'route':
        if (['today', 'activity', 'settings', 'letters', 'community', 'screen', 'model','goals','codex'].includes(data.page))
          openDashboard(data.page, /^\d{4}-\d{2}-\d{2}$/.test(data.date) ? data.date : undefined);
        break;
      case 'open':
        openDashboard();
        break;
      case 'menu':
        petMenu().popup({ window: petWindow });
        break;
      case 'pet':
        petAction(data.action);
        break;
      case 'move': {
        if (isDashboard || !Number.isFinite(data.x) || !Number.isFinite(data.y)) return;
        const area = screen.getDisplayNearestPoint({ x: Math.round(data.x), y: Math.round(data.y) }).workArea;
        const { width, height } = petWindow.getBounds();

        petWindow.setPosition(
          Math.max(area.x, Math.min(area.x + area.width - width, Math.round(data.x))),
          Math.max(area.y, Math.min(area.y + area.height - height, Math.round(data.y))),
        );
        clearTimeout(positionTimer);
        positionTimer = setTimeout(() => {
          const bounds = petWindow.getBounds();
          timeline.setSetting('petLocation', {x: bounds.x, bottom: bounds.y + bounds.height});
        }, 300);
        break;
      }
      case 'observe':
        if (isDashboard && data.consent === true && !settings.consent) {
          settings.consent = true;
          timeline.setSetting('preferences', settings);
        }
        setRecording(Boolean(data.enabled));
        break;
      case 'plan': {
        const goal = typeof data.goal === 'string' ? data.goal.trim() : '';
        const duration = Number(data.minutes);
        if (
          !isDashboard ||
          !goal ||
          goal.length > 180 ||
          !Number.isInteger(duration) ||
          duration < 1 ||
          duration > 180
        ) {
          throw new Error('请输入目标和 1 到 180 分钟的时长。');
        }
        if (!settings.consent) {
          if (data.consent !== true) throw new Error('请先确认活动记录范围。');
          settings.consent = true;
          timeline.setSetting('preferences', settings);
        }
        recorder.resume(now);
        recorder.startPlan(goal, duration, now);
        leisureHistory.interrupt();
        setRecording(true);
        say('这段时间我陪你记下来。');
        break;
      }
      case 'end':
        finishPlan(recorder.endPlan(now), now);
        break;
      case 'rest':
        recorder.rest(5, now);
        say('休息 5 分钟，计划计时顺延。', 'sleep');
        break;
      case 'resume':
        recorder.resume(now);
        say('休息结束，继续吧。');
        break;
      case 'category':
        if (isDashboard && Number.isSafeInteger(data.id)) {
          timeline.categorize(data.id, data.category);
          if (recorder.current?.id === data.id) recorder.current.result = data.category;
          broadcast();
        }
        break;
      case 'report': {
        if (!isDashboard) break;
        const range = dayRange(data.date);
        return timeline.report(...range, data.grouped === true);
      }
      case 'footprint-visible': {
        if (!allow(event, mainWindow)) break;
        viewedFootprint = data.date ? dayRange(data.date) : null;
        if (viewedFootprint) activityReviewer.prioritize(...viewedFootprint);
        break;
      }
      case 'activity-report': {
        if (!allow(event, mainWindow)) break;
        const range = dayRange(data.date);
        const { recordedMs, distribution, blocks } = timeline.activitySummary(...range);
        const report = { recordedMs, distribution };
        if (data.view === 'compact') report.blocks = blocks;
        if (data.view === 'detail') report.blocks = timeline.report(...range, true).blocks;
        return report;
      }
      case 'footprint-details': {
        if (!allow(event, mainWindow)) break;
        const { started, ended } = data;
        if (!Number.isSafeInteger(started) || !Number.isSafeInteger(ended) || started >= ended ||
            ended > localDay(new Date(started))[1]) throw new Error('无效的活动时段。');
        return timeline.report(started, ended, true).blocks;
      }
      case 'footprint-view':
        if (!allow(event, mainWindow)) break;
        if (!['compact', 'detail'].includes(data.view)) throw new Error('请选择精简或详细足迹。');
        timeline.setSetting('footprintView', data.view);
        broadcast();
        break;
      case 'preview-reminder':
        if (isDashboard) previewReminder();
        break;
      case 'visual-directory': {
        if (!allow(event, mainWindow)) throw new Error('截图目录只能在手帐设置中更改。');
        return changeVisualDirectory(data.reset === true);
      }
      case 'visual-frame': {
        if (!isDashboard || recorder.locked || !Number.isSafeInteger(data.id)) break;
        if (visualArchiveError && data.id > 0) throw new Error(visualArchiveError);
        const frame = visualMemory.frame(data.id);
        if (!frame) throw new Error('这张截图已过期或被删除。');
        return { at: frame.at, url: imagePart(frame.image).image_url.url };
      }
      case 'visual-list': {
        if (!allow(event, mainWindow) || recorder.locked) break;
        if (visualArchiveError) throw new Error(visualArchiveError);
        const range = data.day === undefined ? localDay() : dayRange(data.day);
        return visualMemory.list(...range, Number.isSafeInteger(data.before) ? data.before : Number.MAX_SAFE_INTEGER);
      }
      case 'visual-erase': {
        if (!allow(event, mainWindow)) break;
        if (movingVisualArchive) throw new Error('正在迁移截图库，请稍后再清理。');
        if (visualArchiveError) throw new Error(visualArchiveError);
        const range = dayRange(data.day);
        if (conversation?.withFrame) conversation.abort();
        visualMemory.erase(...range);
        broadcast();
        break;
      }
      case 'cancel-recall':
        if (isDashboard && memoryProgress && conversation) {
          conversation.abort();
          timeline.addMessage('assistant', '这次回看已取消。');
          memoryProgress = null;
          broadcast();
        }
        break;
      case 'preview-persona': {
        if (!allow(event, mainWindow)) break;
        const savedKey = timeline.setting('visionKey');
        if (!savedKey) throw new Error('请先连接模型，再试听这一句。');
        const persona = updatePersona(settings.persona, data.persona);
        const result = await converse({
          persona, config:settings.vision, key:safeStorage.decryptString(Buffer.from(savedKey,'base64')),
          previous:[{role:'user',content:'我原本打算休息十分钟再写报告，现在已经看了二十分钟娱乐视频。按我们约好的陪伴方式，跟我说一句吧。'}],
          now, signal:AbortSignal.timeout(25000),
        });
        if (!result.reply || result.proposal || result.create || result.recall || result.currentScreen)
          throw new Error('这次没有得到示例回复，请再试一次。');
        return result.reply;
      }
      case 'image-permission':
        if (!allow(event,mainWindow)) break;
        imagePermissions.set(data.endpoint,data.use,data.allowed);
        if (!data.allowed) {
          if(data.use==='auto') {
            if (conversation?.usesObservation) conversation.abort();
            cancelCapture();
            visualMemory.cancel();
          }
          if(data.use==='watch') watchTools.pause();
        }
        broadcast();
        return imagePermissions.state();
      case 'test-model':
        if (isDashboard) {
          const {config,key} = modelForTest(data);
          return testConversation(config,key);
        }
        break;
      case 'test-images': {
        if (!isDashboard) break;
        return testImageInput({...modelForTest(data),
          makeImage(color) {
            const bgra = {红:[0,0,255,255],绿:[0,200,0,255],蓝:[255,0,0,255],黄:[0,255,255,255]}[color];
            return nativeImage.createFromBitmap(Buffer.alloc(96*96*4,Buffer.from(bgra)),{width:96,height:96}).toDataURL();
          }});
      }
      case 'settings':
        if (isDashboard) {
          saveSettings(data);
          return { settings, hasKey: Boolean(timeline.setting('visionKey')),
            effectiveSeconds: settings.vision.enabled ? captureSeconds() : null };
        }
        break;
      case 'add-task': {
        if (!isDashboard) break;
        const { title, due } = taskInput(data, now);
        timeline.addTask(title, due, now, data.reminderEnabled!==false);
        broadcast();
        break;
      }
      case 'update-task':
        if (isDashboard && Number.isSafeInteger(data.id)) {
          const old = timeline.tasks().find((t) => t.id === data.id);
          const sameDue = old?.due && new Date(data.due).getTime() === old.due;
          const { title, due } = taskInput({ ...data, due: sameDue ? null : data.due }, now);
          const updatedDue=sameDue ? old.due : due;
          timeline.updateTask(data.id, title, updatedDue, typeof data.reminderEnabled==='boolean' ? data.reminderEnabled : undefined);
          const advice=old && goals.notePostponement(old,{title,due:updatedDue},now);
          if (advice) timeline.addMessage('assistant',advice);
          broadcast();
        }
        break;
      case 'remove-task':
        if (isDashboard && Number.isSafeInteger(data.id)) {
          timeline.removeTask(data.id);
          broadcast();
        }
        break;
      case 'complete-task':
        if (allow(event,mainWindow) && Number.isSafeInteger(data.id) && typeof data.completed === 'boolean') {
          const task=timeline.tasks().find(t=>t.id===data.id);
          if (task && task.completed==null && data.completed && task.due>=localDay(now)[1] && data.early!==true)
            throw new Error('这项任务安排在以后，请选择「提前打卡」。');
          const feedback = finishTask(data.id, data.completed, now);
          if (feedback) say(feedback,'happy'); else broadcast();
          return feedback;
        }
        break;
      case 'checkin-review-answer':
        if (isDashboard) {
          const {status,receipt}=answerCheckinReview(timeline,data.id,data.decision,data.early,now,finishTask);
          if (receipt) say(receipt,'happy'); else broadcast();
          return status;
        }
        break;
      case 'chat':
        if (isDashboard) return talk(data);
        break;
      case 'undo-receipt':
        if (isDashboard) {
          timeline.undoReceipt(data.id);
          broadcast();
        }
        break;
      case 'proposal':
        if (isDashboard && Number.isSafeInteger(data.id)) {
          timeline.resolveProposal(data.id, data.accepted === true, now);
          broadcast();
        }
        break;
      default:
        throw new Error('未知操作。');
    }
  });
}

function finishPlan(plan, now) {
  if (!plan) return;
  const totals = timeline.totals(plan.started, Math.min(plan.ends, now));
  const total = Object.values(totals).reduce((sum, time) => sum + time, 0);
  say(`这轮专注结束，记录了 ${minutes(total)} 分钟。来看看时间都用在哪儿吧。`, 'happy');
}

function createWindows() {
  ({ mainWindow, petWindow, quickWindow } = createDesktopWindows({
    title: appName, petLocation: timeline.setting('petLocation'), isQuitting: () => quitting,
  }));
  mainWindow.once('ready-to-show', () => {
    if (!smokeMode && showJournalOnLaunch) openDashboard();
  });
  petWindow.once('ready-to-show', () => {
    if (!smokeMode) {
      petWindow.showInactive();
    }
  });
}

function modelOptions() {
  const saved=timeline.setting('visionKey');
  return {config:settings.vision,key:saved ? safeStorage.decryptString(Buffer.from(saved,'base64')) : ''};
}

async function askToSendImage(use) {
  const state=imagePermissions.state();
  if (!state.endpoint || recorder.locked || quitting) return false;
  if (state.allowed.includes(use)) return true;
  const scope=use==='watch'?'将按盯梢规则反复发送选定窗口或选区的画面，直到规则结束或撤回授权。':
    '附图会包含所选窗口、选区或屏幕上的可见内容，可能包含聊天、账号或密码。';
  const {response}=await dialog.showMessageBox(BrowserWindow.getFocusedWindow() || mainWindow,{
    type:'question',title:'图片发送授权',message:'允许「'+imageUses[use]+'」向这个地址发送画面吗？',
    detail:state.endpoint+'\n\n'+scope+'\n授权可在「偏好设置 → 图片隐私」撤回。',
    buttons:['允许此用途','暂不允许'],defaultId:1,cancelId:1,noLink:true,
  });
  if (response!==0 || recorder.locked || quitting || imagePermissions.state().endpoint!==state.endpoint) return false;
  imagePermissions.set(state.endpoint,use,true);
  broadcast();
  return true;
}

const primary = app.requestSingleInstanceLock();
if (primary) app.on('second-instance', (_event, args) => {
  if (!args.includes('--quiet-start')) {
    showJournalOnLaunch = true;
    if (mainWindow) openDashboard();
  }
  if (args.includes('--preview-reminder')) {
    if (mainWindow) previewReminder(); else previewOnLaunch = true;
  }
});
// Let the Windows launcher distinguish a successful handoff from an early user exit.
if (!primary) app.exit(app.isPackaged ? 72 : 0);
else
  app
    .whenReady()
    .then(async () => {
      if (process.platform==='win32' && !smokeMode && !app.commandLine.hasSwitch('user-data-dir')) {
        try {
          registerStartMenu(app,shell,path.join(app.getPath('appData'),'Microsoft','Windows','Start Menu','Programs'),process.env.LOCALAPPDATA);
        } catch (error) { console.warn('Windows 开始菜单图标更新失败。',error.message); }
      }
      timeline = new Timeline(path.join(app.getPath('userData'), 'timebook.sqlite'));
      useUsageDatabase(timeline.db);
      goals = new Goals(timeline);
      agenda = new Agenda(timeline, id => goals.progressForStep(id));
      imagePermissions = new ImagePermissions(timeline,()=>settings?.vision?.endpoint,
        ()=>quitting || !recorder || recorder.locked || powerMonitor.getSystemIdleState(2)==='locked',()=>recorder?.enabled);
      setImageRequestGuard((endpoint,purpose,use)=>imagePermissions.signal(endpoint,purpose,use));
      taskCommands = new TaskCommands(timeline);
      visualCheckins = new VisualCheckins(timeline);
      activityReviewer = new ActivityReviewer(timeline, ({ live }) => {
        if (quitting || recorder.locked) throw new Error('系统已暂停，暂时无法整理记录。');
        if (live && (!settings.autoClassify || !settings.consent)) throw new Error('后台整理已暂停。');
        const encrypted = timeline.setting('visionKey');
        if (!encrypted) throw new Error('请先配置模型接口与密钥。');
        return { config: settings.vision, key: safeStorage.decryptString(Buffer.from(encrypted, 'base64')) };
      }, broadcast);
      visualDirectory = timeline.setting('visualDirectory') || app.getPath('userData');
      restoreVisualStore();
      recorder = new Recorder(timeline);
      leisureHistory = new LeisureHistory(timeline);
      companion = new Companion(timeline);
      timeline.db
        .prepare('UPDATE plans SET ended = MIN(ends, ?) WHERE ended IS NULL AND started < ?')
        .run(Date.now(), Date.now());
      settings = timeline.setting('preferences', {
        consent: false,
        auto: false,
        reminders: true,
        blockedApps: [],
        vision: visionDefaults,
      });
      hasSavedModelKey = Boolean(timeline.setting('visionKey'));
      if (!smokeMode && settings.startup) {
        try { setWindowsStartup(true,true); }
        catch { status = '开机启动项暂未更新，可以在偏好中重新开启。'; }
      }
      if (settings.planOnStart === undefined && settings.reminders === false) settings.advance = false;
      Object.assign(settings, planPreferences(settings));
      const mode = observationMode(settings.vision || {});
      // Previously timer-only titles stayed local until explicitly reviewed.
      // Preserve that promise for legacy rows across restarts.
      if (!Number.isSafeInteger(settings.autoClassifyTimerFrom)) {
        settings.autoClassifyTimerFrom = settings.consent ? Date.now() : 0;
        if (settings.consent) timeline.setSetting('preferences',settings);
      }
      settings.autoClassify ??= true;
      settings.proactiveChat ??= settings.reminders ?? true;
      settings.persona = normalizePersona(settings.persona);
      if (settings.personaChangedAt == null && settings.persona.customPrompt) {
        markPersonaBoundary(settings);
        timeline.setSetting('preferences',settings);
      }
      settings.vision = { ...visionDefaults, ...settings.vision, mode, enabled: mode !== 'time', imageQuality:imageQuality(settings),
        scope: settings.vision?.scope || 'window' };
      blockedApps = new Set(settings.blockedApps);
      watchTools=createWatchTools({timeline,model:modelOptions,blockedApps:()=>blockedApps,onSelecting:()=>selectionPause.hold(),
        authorizeWindow:()=>askToSendImage('watch'),canSendWindow:()=>imagePermissions.allows('watch'),
        locked:screenLocked,notify:text=>{
          say(text,'curious');
          desktopNotice('刘看山的盯梢提醒',text,openQuick,true);
        }});
      codexDesk=createCodexDesk({db:timeline.db,chatDrafts:timeline,getImageQuality:()=>imageQuality(settings),
        isLocked:()=>recorder.locked || quitting || powerMonitor.getSystemIdleState(2)==='locked',chooseFolder:async()=>{
        const result=await dialog.showOpenDialog(BrowserWindow.getFocusedWindow() || mainWindow,{title:'选择交给 Codex 的项目',properties:['openDirectory']});
        return result.canceled ? null : result.filePaths[0];
      },onInteraction:job=>{
        if (quitting) return;
        const text='「'+job.title+'」需要你回复，打开 Codex 工作台即可继续。';
        say(text,'curious');
        desktopNotice('Codex 等你回复',text,()=>openDashboard('codex',job.id));
      },onReconciled:job=>timeline.reviseCodexReceipt(job,codexReceipt(job).content),onResult:job=>{
        if (quitting) return;
        const {title,content}=codexReceipt(job);
        timeline.addMessage('assistant',content,{kind:'codex',jobId:job.id,turnId:job.turnId},'receipt');
        say(title);
        desktopNotice('Codex 工作回执',title,()=>openDashboard('letters'));
      }});
      workflow=new DeskWorkflow({timeline,watch:watchTools,codex:codexDesk,goals,account:zhihuAccount});
      const folder = timeline.setting('skinFolder');
      if (folder) {
        try { skin = await loadSkin(folder); skinVersion++; }
        catch { status = '自选角色暂时无法读取，已显示刘看山。'; }
      }
      registerIpc();
      createWindows();
      if (smokeMode) {
        await require('./smoke.cjs').verify({
          smokeIsolation,
          mainWindow,
          petWindow,
          quickWindow,
          recorder,
          companion,
          observer,
          periodicCheckIn,
          processActivityReview,
          timeline,
          visualMemory,
          openQuick,
          openDashboard,
          petMenu,
          remind,
        });
        app.quit();
        return;
      }
      tray = new Tray(iconPath);
      globalShortcut.register('CommandOrControl+Shift+Space', openQuick);
      tray.on('click', () => openDashboard());
      tray.on('right-click', () => tray.popUpContextMenu(petMenu()));
      powerMonitor.on('lock-screen', () => setBackgroundStop('lock', true));
      powerMonitor.on('unlock-screen', () => setBackgroundStop('lock', false));
      powerMonitor.on('suspend', () => setBackgroundStop('sleep', true));
      powerMonitor.on('resume', () => setBackgroundStop('sleep', false));
      if (powerMonitor.getSystemIdleState(2) === 'locked') setBackgroundStop('lock', true);
      if (settings.auto && settings.consent) setRecording(true);
      if (previewOnLaunch) setTimeout(previewReminder, 1500);
      heartbeat = setInterval(() => {
        const now = Date.now();
        workflow.prune(now);
        if (watcher && recorder.enabled && !recorder.locked && now - lastForegroundAt > 15000) {
          const stalled = watcher;
          stalled.kill();
        } else sampleForeground(now);
        const plan = recorder.tick(now);
        if (plan) finishPlan(plan, now);
        remind(now);
        processMemory(now);
        dailyNote(now);
        periodicCheckIn(now);
        let changed = false;
        if (bubble && bubble.until < now) {
          bubble = null;
          changed = true;
        }
        if (mood.until && mood.until < now) {
          mood = { kind: 'idle', until: 0 };
          changed = true;
        }
        if (changed) broadcast();
      }, 1_000);
    })
    .catch((error) => {
      console.error(error);
      if (!sourceMode) {
        dialog.showErrorBox(appName + '启动失败', String(error?.message || error));
        app.exit(71);
        return;
      }
      app.exit(1);
    });

app.on('before-quit', event => {
  if (movingVisualArchive) {
    event.preventDefault();
    quitAfterVisualMove = true;
    return;
  }
  if (quitting) return;
  quitting = true;
  zhihuAccount.close();
  for (const job of communityJobs.values()) job.abort();
  displayGuard.close();
  watchTools?.dispose();
  codexDesk?.close();
  workflow?.images.clear();
  activityReviewer?.reset();
  clearInterval(heartbeat);
  clearTimeout(positionTimer);
  pageRequest?.abort();
  conversation?.abort();
  stopWatcher();
  const now = Date.now();
  recorder?.setEnabled(false, now);
  recorder?.endPlan(now);
  visualMemory?.close();
  useUsageDatabase(null);
  timeline?.close();
});
