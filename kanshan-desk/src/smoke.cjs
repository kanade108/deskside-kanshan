const assert = require('node:assert/strict');
const { writeFileSync } = require('node:fs');
const { once } = require('node:events');
const path = require('node:path');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function verify({ mainWindow, petWindow, quickWindow, timeline, visualMemory, openQuick, petMenu, openDashboard, remind,
  recorder, companion, observer, periodicCheckIn, processActivityReview, smokeIsolation }) {
  const { Notification, dialog, nativeImage, app } = require('electron');
  const manual = require('./manual-screen.cjs');
  const fixtureImage = nativeImage.createFromBitmap(Buffer.from([20, 60, 120, 255]), {width:1, height:1}).toJPEG(90);
  const fixtureWindow = {app:'fixture', handle:'42', title:'测试代码窗口', pid:42, monitorPoint:{x:600,y:400}};
  let manualReads = 0;
  manual.currentForeground = async () => fixtureWindow;
  manual.readTarget = async () => { manualReads++; return fixtureImage; };
  Notification.prototype.show = () => {
    throw new Error('测试不得向真实桌面发送系统通知');
  };
  mainWindow.webContents.setBackgroundThrottling(false);
  const windows = [mainWindow, petWindow, quickWindow],
    errors = [];
  for (const w of windows) {
    w.webContents.on('console-message', (event) => {
      if (event.level === 'error') {
        errors.push(event.message);
        console.error(event.message);
      }
    });
    if (w.webContents.isLoadingMainFrame()) await once(w.webContents, 'did-finish-load');
  }
  const js = async (w, code) => {
    try {
      return await w.webContents.executeJavaScript(code);
    } catch (error) {
      throw new Error(code + ' : ' + error.message);
    }
  };
  const action = (w, name, data = {}) =>
    js(w, 'window.kanshan.action(' + JSON.stringify(name) + ',' + JSON.stringify(data) + ')');
  async function verifyBubbleLayout() {
    const layout = await js(petWindow, `(() => {
      const saved = state, checks = [];
      try {
        for (const text of ['摸到啦。', '终端里蹦出 Electron safeStorage.decryptString 的弃用提示。'.repeat(3), 'abcdef'.repeat(150)]) {
          const next = {...saved, thinking:false, mood:{kind:'happy',until:Date.now()+15000}, bubble:{text,until:Date.now()+15000}};
          show(next);
          const sprite = pet.querySelector('canvas:not([hidden]),img[data-skin]:not([hidden])');
          for (const animation of sprite.getAnimations()) {
            animation.pause();
            animation.currentTime = 240;
          }
          const box = bubble.getBoundingClientRect(), character = sprite.getBoundingClientRect();
          bubble.scrollTop = bubble.scrollHeight;
          const scrolled = bubble.scrollTop;
          show(next);
          checks.push({clear:box.bottom + 4 <= character.top, inside:box.top >= 0 && box.left >= 0 && box.right <= innerWidth,
            fitsWidth:bubble.scrollWidth <= bubble.clientWidth, scroll:scrolled, kept:bubble.scrollTop === scrolled});
        }
      } finally {
        for (const animation of pet.getAnimations({subtree:true})) animation.play();
        show(saved);
      }
      return checks;
    })()`);
    assert.ok(layout.every(row => row.clear && row.inside && row.fitsWidth && row.kept), JSON.stringify(layout));
    assert.equal(layout[0].scroll,0);
    assert.equal(layout[1].scroll,0);
    assert.ok(layout[2].scroll > 0);
  }
  async function waitForDom(win, condition) {
    for (let i = 0; i < 80; i++) {
      if (await js(win, condition)) return;
      await delay(25);
    }
    assert.fail('窗口未显示预期内容：' + condition);
  }
  const imageSizes = await require('../test/image-quality-smoke.cjs').verifyImageSizes(mainWindow.webContents);
  console.log('Synthetic screenshot JPEG bytes:', JSON.stringify(imageSizes));
  await require('../test/watch-smoke.cjs').verifyWatchOverlay();
  await require('../test/zhihu-cards-smoke.cjs').verifyZhihuCards();
  await require('../test/zhihu-topic-smoke.cjs')();
  openDashboard('goals');
  await waitForDom(mainWindow,"!document.getElementById('goals').hidden && !!document.querySelector('#goals button')");
  assert.deepEqual(await action(mainWindow,'codex-list'),[]);
  openDashboard('codex');
  await waitForDom(mainWindow,"!!document.querySelector('dialog.codex-jobs[open] textarea')");
  await js(mainWindow,"document.querySelector('dialog.codex-jobs').close()");
  openQuick();
  await action(quickWindow, 'chat', { text: '明晚八点提醒我交报告' });
  await delay(120);
  let [task] = timeline.tasks();
  assert.equal(task.title, '交报告');
  assert.equal(new Date(task.due).getHours(), 20);
  assert.equal(
    await js(quickWindow, "document.querySelector('.receipt').textContent.includes('已写入')"),
    true,
  );
  await js(quickWindow, "document.querySelector('.receipt .textbtn').click()");
  await delay(100);
  assert.equal(
    await js(mainWindow, "document.querySelector('.week .selected b').textContent"),
    String(new Date(task.due).getDate()).padStart(2, '0'),
  );
  openQuick();
  await action(quickWindow, 'chat', { text: '交了' });
  assert.equal(timeline.tasks()[0].completed,null);
  await action(quickWindow, 'chat', { text: '帮我打卡' });
  assert.equal(timeline.chat().at(-1).origin,'checkin-clarify');
  assert.equal(timeline.tasks()[0].completed,null);
  await action(quickWindow, 'chat', {text:'给交报告提前打卡'});
  const review=timeline.chat().at(-1);
  assert.equal(review.proposal?.kind,'checkin-review');
  assert.equal(review.proposal.taskId,task.id);
  const reviewCard=`document.querySelector('#messages [data-message-id="${review.id}"] .completion-card')`;
  await waitForDom(quickWindow,reviewCard+"?.querySelector('button')?.textContent === '提前打卡'");
  assert.equal(timeline.tasks()[0].completed,null);
  await js(quickWindow,reviewCard+".querySelector('button').click()");
  await waitForDom(quickWindow,reviewCard+"?.textContent.includes('已手动打卡')");
  assert.ok(timeline.tasks().find(t=>t.id===task.id).completed);
  await action(quickWindow, 'chat', { text: '提醒我带伞' });
  await action(quickWindow, 'chat', { text: '十分钟后' });
  assert.ok(timeline.tasks().find((t) => t.title === '带伞').due);
  await action(quickWindow, 'undo-receipt', { id: timeline.chat().at(-1).id });
  assert.ok(!timeline.tasks().some((t) => t.title === '带伞'));
  // Exercise the configured-model path through the same IPC as the chat window.
  // No network or user credentials are used in this isolated process.
  const originalFetch = global.fetch;
  try {
    await require('./vision.cjs').completionResult({
      config:{endpoint:'https://api.deepseek.com/v1/chat/completions',model:'fixture'},key:'fixture',purpose:'观察',
      messages:[{role:'user',content:'合成消息'}],maxTokens:10,request:async()=>({
        ok:true,json:async()=>({choices:[{message:{content:'合成回复'}}],usage:{prompt_cache_hit_tokens:128,prompt_cache_miss_tokens:384,completion_tokens:7,total_tokens:519}}),
      }),
    });
    await action(mainWindow,'ready');
    await js(mainWindow, "document.querySelector('[data-route=settings]').click()");
    await waitForDom(mainWindow,"document.getElementById('cacheUsage').textContent.includes('观察 25.0%')");
    await waitForDom(mainWindow,"document.getElementById('tokenBreakdown').textContent.includes('观察 519')");
    await require('../test/visual-directory-smoke.cjs')({mainWindow, js, waitForDom});
    const pickOption = (id, value) => js(mainWindow, `(async () => {
      const select = document.getElementById(${JSON.stringify(id)});
      select.value = ${JSON.stringify(value)};
      await select.onchange();
      return select.value;
    })()`);
    assert.equal(await pickOption('planOnStart','always'), 'always');
    assert.equal(await pickOption('planEveryHours','2'), '2');
    assert.equal(timeline.setting('preferences').planOnStart, 'always');
    assert.equal(timeline.setting('preferences').planEveryHours, 2);
    assert.equal(await pickOption('planOnStart','daily'), 'daily');
    assert.equal(await pickOption('planEveryHours','0'), '0');
    assert.equal(await js(mainWindow, "document.getElementById('imageQuality').value"), 'source');
    assert.equal(await pickOption('imageQuality', 'compact'), 'compact');
    assert.equal(timeline.setting('preferences').vision.imageQuality, 'compact');
    await js(mainWindow, "document.querySelector('[data-route=activity]').click(); document.querySelector('[data-route=settings]').click()");
    assert.equal(await js(mainWindow, "document.getElementById('imageQuality').value"), 'compact');
    const classifySwitch = "document.getElementById('autoClassify')";
    assert.equal(await js(mainWindow, classifySwitch + '.checked'), true);
    assert.ok(await js(mainWindow, "document.getElementById('classificationError').hidden"));
    await js(mainWindow, classifySwitch + ".checked=false; " + classifySwitch + ".onchange()");
    assert.equal(timeline.setting('preferences').autoClassify, false);
    await js(mainWindow, "document.querySelector('[data-route=activity]').click(); document.querySelector('[data-route=settings]').click()");
    assert.equal(await js(mainWindow, classifySwitch + '.checked'), false);
    await js(mainWindow, classifySwitch + ".checked=true; " + classifySwitch + ".onchange()");
    assert.equal(timeline.setting('preferences').autoClassify, true);
    await js(mainWindow, "(() => { const s=document.getElementById('memoryMode'); s.value='full'; return s.onchange(); })()");
    assert.match(await js(mainWindow, "document.getElementById('modeStatus').textContent"), /当前档位：只计时。所选档位尚未生效/);
    assert.equal(Boolean(timeline.setting('visionKey')), false);
    await js(mainWindow, "document.getElementById('prefs').onsubmit({preventDefault(){}})");
    assert.match(await js(mainWindow, "document.getElementById('notice').textContent"), /API Key/);
    assert.equal(Boolean(timeline.setting('preferences')?.vision?.enabled), false);
    await js(mainWindow, "(() => { document.getElementById('endpoint').value='https://example.invalid/v1'; " +
      "document.getElementById('model').value='fixture'; document.getElementById('key').value='smoke-only'; " +
      "return document.getElementById('prefs').onsubmit({preventDefault(){}}); })()");
    assert.equal(timeline.setting('preferences').vision.mode, 'full');
    assert.equal(timeline.setting('preferences').vision.imageQuality, 'compact');
    assert.equal(await pickOption('imageQuality', 'source'), 'source');
    assert.deepEqual(await js(mainWindow,"state.imageUploads.allowed"),[]);
    for (const id of ['imageAuto','imageManual','imageRecall','imageWatch']) {
      await js(mainWindow,`(async()=>{const box=document.getElementById('${id}'); box.checked=true; await box.onchange();})()`);
    }
    assert.deepEqual(await js(mainWindow,"state.imageUploads.allowed"),['auto','manual','recall','watch']);
    await js(mainWindow, "(() => { const s=document.getElementById('memoryMode'); s.value='time'; return s.onchange(); })()");
    assert.equal(timeline.setting('preferences').vision.mode, 'time');
    const searchId=timeline.addMessage('assistant','搜到了来源。',{kind:'zhihu',query:'考试准备',entries:[
      {title:'准备清单',url:'https://www.zhihu.com/p/123',summary:'建议提前核对考点地址。'}]});
    let summaries=0;
    global.fetch=async()=>{
      summaries++;
      return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({
        points:[{text:'先核对考点地址。',evidence:[{id:1,quote:'提前核对考点地址'}]}],
      })}}]}));
    };
    const quickSummary=await action(quickWindow,'zhihu-summarize',{id:searchId}).catch(()=>null);
    assert.ok(quickSummary==null);
    assert.equal(summaries,0);
    await action(mainWindow,'zhihu-summarize',{id:searchId});
    await action(mainWindow,'zhihu-summarize',{id:searchId});
    assert.equal(summaries,1);
    assert.equal(timeline.letter(searchId).content,'先核对考点地址。 [1]');
    let networkCalls=0;
    global.fetch=async()=>{networkCalls++; throw new TypeError('fetch failed');};
    // Even with a configured model, a verified local calendar request works offline.
    const exam=new Date(new Date().getFullYear(),11,31,14,20);
    if (+exam<=Date.now()) exam.setFullYear(exam.getFullYear()+1);
    const send=text=>action(quickWindow,'chat',{text,share:false});
    const sendFromForm=async text=>{
      const previous=timeline.chat().at(-1)?.id || 0;
      await js(quickWindow,`(() => {
        const input=document.getElementById('message');
        document.getElementById('share').checked=false;
        input.value=${JSON.stringify(text)};
        input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
      })()`);
      await waitForDom(quickWindow,`Array.from(document.querySelectorAll('#messages article.assistant')).some(el=>Number(el.dataset.messageId)>${previous})`);
      return timeline.chat().at(-1);
    };
    await send('帮我记一下，12月31号14：20有社区园艺培训考试');
    const original=timeline.chat().at(-1);
    assert.equal(original.proposal?.kind,'receipt');
    assert.equal(original.proposal?.due,+exam);
    assert.equal(original.proposal?.title,'社区园艺培训考试');
    await waitForDom(quickWindow,`document.querySelector('#messages [data-message-id="${original.id}"] .receipt')?.textContent.includes('已写入')`);
    for (const text of ['记录','设成代办','待办']) await send(text);
    assert.equal(timeline.tasks().filter(t=>t.title===original.proposal.title).length,1);
    assert.equal(timeline.chat().at(-1).proposal?.existing,true);
    await send('12月31日要干什么');
    assert.match(timeline.chat().at(-1).content,/14:20.*社区园艺培训考试/u);
    await js(mainWindow,"openTask(null); document.getElementById('taskName').value='482'; document.getElementById('taskTime').value='2027-01-01T09:00'");
    const january=new Date(new Date().getFullYear(),0,1,9);
    if (+january<new Date().setHours(0,0,0,0)) january.setFullYear(january.getFullYear()+1);
    const savedJanuary=timeline.addTask('参观陶艺展',+january,Date.now(),false);
    timeline.addMessage('assistant','画面上打开了记一件事的弹窗，输入框里是 482。',null,'observation');
    timeline.addMessage('assistant','元旦那项安排好像写作 482。');
    const januaryReply=await sendFromForm('1月1日我要干什么');
    assert.doesNotMatch(januaryReply.content,/社区园艺培训考试|482/u);
    assert.match(januaryReply.content,/09:00.*参观陶艺展/u);
    assert.equal(januaryReply.origin,'task-context');
    timeline.removeTask(savedJanuary);
    await js(mainWindow,"document.getElementById('taskDialog').close()");
    timeline.addMessage('user','帮我设代办');
    timeline.addMessage('assistant','你指刚才屏幕上的事吗？回我一个嗯，我就记下。');
    const repair=await sendFromForm('嗯');
    assert.equal(repair.origin,'appointment-clarify');
    assert.equal(repair.proposal,null);
    assert.equal(timeline.setting('pendingReminder').title,'');
    const supplied=await sendFromForm('明天上午10点有读书会');
    assert.equal(supplied.proposal?.kind,'receipt');
    assert.equal(supplied.proposal?.title,'读书会');
    timeline.removeTask(supplied.proposal.receipt);
    remind(+exam);
    const delivered=timeline.chat().filter(m=>m.origin==='reminder' && m.proposal?.taskId===original.proposal.receipt);
    assert.equal(delivered.length,1);
    remind(+exam+1000);
    assert.equal(timeline.chat().filter(m=>m.origin==='reminder' && m.proposal?.taskId===original.proposal.receipt).length,1);
    timeline.removeTask(original.proposal.receipt);
    const phrases = ['后天12点提醒我结业考试', '下个月的第二个星期天的早上8点提醒我检查育苗灯'];
    for (const text of phrases) await action(quickWindow, 'chat', { text });
    assert.equal(networkCalls,0);
    for (const title of ['结业考试', '检查育苗灯']) {
      const saved = timeline.tasks().filter((t) => t.title === title);
      assert.equal(saved.length, 1);
      assert.ok(timeline.chat().some((m) => m.proposal?.receipt === saved[0].id));
    }
    global.fetch = async (_url, opts) => {
      const messages = JSON.parse(opts.body).messages;
      const content = messages.at(-1).content;
      if (typeof content === 'string') assert.equal(content, '你好呀');
      else {
        assert.equal(content[0].text, '你好呀');
        assert.ok(content.length === 2 && content[1].image_url.url.endsWith(fixtureImage.toString('base64')));
      }
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: '{"action":"chat","reply":"你好呀！"}' } }] }),
      };
    };
    await action(quickWindow, 'chat', { text: '你好呀' });
    assert.equal(manualReads, 0);
    const endpoint=timeline.setting('preferences').vision.endpoint;
    await action(mainWindow,'image-permission',{use:'manual',endpoint,allowed:false});
    await action(quickWindow,'chat',{text:'你好呀',frame:true});
    assert.equal(manualReads,0);
    assert.match(timeline.chat().at(-1).content,/没有附上画面/);
    smokeIsolation.allowNextImage('manual');
    await action(quickWindow, 'chat', { text: '你好呀', frame: true });
    assert.equal(manualReads, 1);
    assert.equal(timeline.chat().at(-1).proposal.imageCount, 1);
    assert.match(timeline.chat().at(-1).content, /你好呀！/);
    // Feed a full-size synthetic crop through the real chat transport.
    // Its prompt must contain the selected size even if a source returned more pixels.
    const syntheticCrop = nativeImage.createFromBitmap(Buffer.alloc(2048*512*4,255),{width:2048,height:512}).toJPEG(90);
    const standardRead = manual.readTarget;
    manual.readTarget = async () => syntheticCrop;
    let sentSize;
    try {
      await pickOption('imageQuality','compact');
      global.fetch = async (_url, opts) => {
        const content = JSON.parse(opts.body).messages.at(-1).content;
        const picture = content.find(part=>part.type==='image_url');
        sentSize = nativeImage.createFromDataURL(picture.image_url.url).getSize();
        return new Response(JSON.stringify({choices:[{message:{content:'{"action":"chat","reply":"看到了。"}'}}]}));
      };
      await action(quickWindow,'chat',{text:'看看选区',frame:true});
      assert.deepEqual(sentSize,{width:1280,height:320});
    } finally {
      manual.readTarget = standardRead;
      await pickOption('imageQuality','source');
    }
    global.fetch = async (_url, opts) => {
      const content = JSON.parse(opts.body).messages.at(-1).content;
      const answer = typeof content === 'string' ? '{"action":"read_current_screen"}' : '写着测试报错。';
      return {ok:true,json:async()=>({choices:[{message:{content:answer}}]})};
    };
    await action(quickWindow, 'chat', {text:'请看一眼我屏幕上的报错'});
    await action(quickWindow, 'explain');
    assert.equal(manualReads, 3);
    assert.equal(timeline.chat().at(-1).content, '写着测试报错。');
    assert.equal(timeline.setting('preferences').vision.mode, 'time');
    assert.equal(recorder.enabled, false);
    assert.equal(visualMemory.stats().count, 0);
    assert.ok(await js(quickWindow, "!document.getElementById('files')"));
    await action(quickWindow, 'chat', { text: '已经四分钟了，为什么不提醒', frame: true });
    assert.match(timeline.chat().at(-1).content, /主动提醒/);
    await action(mainWindow, 'preview-reminder');
    assert.match(timeline.chat().at(-1).content, /测试提醒/);
    await delay(80);
    assert.equal(await js(petWindow, "document.getElementById('bubble').hidden"), false);
    await verifyBubbleLayout();
  } finally {
    global.fetch = originalFetch;
  }
  openDashboard();
  await js(mainWindow, "document.getElementById('thisWeek').click(); document.getElementById('forward').click(); document.getElementById('openObserve').click()");
  const localToday = new Date().toLocaleDateString('sv-SE');
  assert.notEqual(await js(mainWindow, "document.getElementById('reportDate').value"), localToday);
  const menu = petMenu();
  menu.getMenuItemById('today-activity').click();
  assert.equal(await js(mainWindow, "document.getElementById('reportDate').value"), localToday);
  const beforeShortcut = timeline.tasks().length;
  menu.getMenuItemById('new-task').click();
  assert.ok(await js(mainWindow, "document.getElementById('taskDialog').open && document.activeElement.id==='taskName'"));
  assert.equal(await js(mainWindow, "document.getElementById('taskTime').value"), '');
  assert.equal(await js(mainWindow, "document.getElementById('taskAlarmRow').hidden"),true);
  assert.equal(timeline.tasks().length, beforeShortcut);
  await js(mainWindow, "document.getElementById('taskName').value='整理桌面素材'");
  menu.getMenuItemById('new-task').click();
  assert.equal(await js(mainWindow, "document.getElementById('taskName').value"), '整理桌面素材');
  await js(
    mainWindow,
    "document.getElementById('taskForm').requestSubmit()",
  );
  await delay(140);
  assert.ok(timeline.tasks().some((t) => t.title === '整理桌面素材'));
  await js(
    mainWindow,
    "Array.from(document.querySelectorAll('.tasktitle')).find(b=>b.textContent==='整理桌面素材').click(); document.getElementById('taskName').value='整理刘看山素材'; const time=document.getElementById('taskTime'); time.value=localInput(Date.now()+86400000); time.dispatchEvent(new Event('input')); document.getElementById('taskAlarm').click(); document.getElementById('taskForm').requestSubmit()",
  );
  await delay(100);
  assert.ok(timeline.tasks().some((t) => t.title === '整理刘看山素材' && t.due>Date.now() && t.reminderEnabled===0));
  await js(mainWindow,"document.getElementById('thisWeek').click()");
  const now = Date.now(),
    yesterday = now - 86400000;
  timeline.addTask('测试到点提醒', yesterday, now);
  remind(now);
  remind(now);
  assert.equal(timeline.chat().filter((m) => m.content.includes('测试到点提醒')).length, 1);
  for (const t of timeline.tasks()) timeline.removeTask(t.id);
  const today = new Date();
  today.setHours(14, 30, 0, 0);
  timeline.addTask('整理期末复习提纲', +today, now);
  today.setHours(19, 0);
  timeline.addTask('试跑桌宠的提醒流程', +today, now);
  timeline.addTask('把这周想看的论文放进书单', null, now);
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  // Three detailed observations represent two continuous activities.
  for (const [first, last, app, title, activityCode] of [
    [0, 15, '编辑器', '编写提醒逻辑', 'work_code'],
    [15, 30, '终端', '调试提醒逻辑', 'work_code'],
    [30, 42, '浏览器', '阅读统计学课件', 'study_math'],
  ]) {
    const at = +start + first * 60_000;
    const id = timeline.start({ now: at, app, title, planId: null, category: 'aligned' });
    timeline.extend(id, +start + last * 60_000);
    timeline.saveAnalysis(id, { category: 'aligned', summary: title, activityCode });
  }
  await action(mainWindow, 'ready');
  await waitForDom(mainWindow, "document.getElementById('timeAmount').textContent === '42'");
  assert.deepEqual(await js(mainWindow, "Array.from(document.querySelectorAll('#agendaUse li strong'), n => n.textContent)"), ['71.4%', '28.6%']);
  assert.equal(await js(mainWindow, "document.querySelectorAll('#week button').length"), 7);
  assert.equal(
    await js(
      petWindow,
      "(()=>{const c=document.querySelector('canvas');return c.getContext('2d').getImageData(c.width/2,c.height/2,1,1).data[3]>200})()",
    ),
    true,
  );
  // Render a fresh compositor frame even when the test window starts hidden on Windows.
  mainWindow.setSkipTaskbar(true);
  if (!process.argv.includes('--check-display')) mainWindow.setOpacity(0);
  mainWindow.setPosition(-30000, -30000);
  mainWindow.showInactive();
  await delay(250);
  await mainWindow.webContents.capturePage();
  await delay(120);
  const preview = await mainWindow.webContents.capturePage();
  assert.ok(!preview.isEmpty());
  assert.ok(new Set(preview.resize({width:32,height:32}).toBitmap()).size>8,'后台渲染应含有实际界面配色');
  if (!process.argv.includes('--no-preview'))
    writeFileSync(path.join(__dirname, '../preview.png'), preview.toPNG());
  await js(mainWindow, "document.querySelector('[data-route=activity]').click()");
  await waitForDom(mainWindow, "document.querySelectorAll('#logs .activity-label').length === 2");
  assert.deepEqual(await js(mainWindow, "Array.from(document.querySelectorAll('#logs .activity-label'), n => n.textContent)"), ['学习', '工作']);
  assert.ok(await js(mainWindow, "!Array.from(document.querySelectorAll('#activity button')).some(b => b.textContent.includes('复判'))"));
  assert.deepEqual(await js(mainWindow, "Array.from(document.querySelectorAll('#logs .elapsed'), n => n.textContent)"), ['12 分钟', '30 分钟']);
  assert.ok(await js(mainWindow, "document.querySelector('#activityUse .use-study').getBoundingClientRect().width > 0"));
  await js(mainWindow, "document.querySelector('#logs details:last-child summary').click()");
  await waitForDom(mainWindow, "document.querySelectorAll('#logs details[open] .footprint-details p').length === 2");
  assert.deepEqual(await js(mainWindow, "Array.from(document.querySelectorAll('#logs details[open] p'), n => n.textContent)"), ['调试提醒逻辑', '编写提醒逻辑']);
  await action(mainWindow, 'footprint-view', { view: 'compact' });
  assert.ok(await js(mainWindow, "document.querySelector('#logs details:last-child').open"));
  await js(mainWindow, "document.querySelector('[data-footprint=detail]').click()");
  await waitForDom(mainWindow, "document.querySelectorAll('#logs .logrow p').length === 3");
  assert.equal(await js(mainWindow, "document.querySelector('#logs .logrow p').textContent"), '阅读统计学课件');
  assert.equal(await js(mainWindow, "document.querySelectorAll('#logs select').length"), 0);
  await js(mainWindow, "document.querySelector('[data-route=settings]').click()");
  assert.equal(await js(mainWindow, "document.getElementById('footprintView').value"), 'detail');
  await js(mainWindow, "const view = document.getElementById('footprintView'); view.value = 'compact'; view.onchange()");
  assert.equal(timeline.setting('footprintView'), 'compact');
  assert.ok(await js(mainWindow, "document.getElementById('endpoint').value.includes('https:')"));
  assert.equal(await js(mainWindow, "document.getElementById('screenSeconds').value"), '6');
  assert.equal(await js(mainWindow, "document.getElementById('checkInMinutes').value"), '3');
  const changeMode = async mode => {
    await js(mainWindow, "(() => { const select = document.getElementById('memoryMode'); select.value = " +
      JSON.stringify(mode) + "; return select.onchange(); })()");
    assert.equal(timeline.setting('preferences').vision.mode, mode);
    assert.equal(await js(mainWindow, "document.getElementById('screenSeconds').disabled"), mode === 'time');
    assert.equal(await js(mainWindow, "document.getElementById('memoryDays').disabled"), !['full','light'].includes(mode));
  };
  const realRead = observer.read, realInfer = observer.infer;
  const sampleAt = Date.now() - 2 * 86400000;
  try {
    observer.read = async () => preview.toJPEG(70);
    observer.infer = async () => ({ category: 'unknown', activity: '测试课件', summary: '同一页课件' });
    await js(mainWindow, "document.getElementById('blocked').value = 'unsaved'");
    for (const [mode, seconds, expectedSaved] of [['full',6,3], ['light',18,1], ['legacy',6,0]]) {
      await changeMode(mode);
      assert.deepEqual(timeline.setting('preferences').blockedApps, []);
      assert.equal(await js(mainWindow, "document.getElementById('blocked').value"), 'unsaved');
      assert.ok(await js(mainWindow, "document.getElementById('modeStatus').textContent.includes('间隔 " + seconds + " 秒')"));
      const before = visualMemory.stats().count;
      recorder.setEnabled(true, sampleAt);
      for (let i = 0; i < 3; i++) {
        const at = sampleAt + i * seconds * 1000;
        const segment = recorder.sample({handle:'fixture',app:'player',title:'课件'}, {
          now:at,idleMs:0,blockedApps:new Set(),cloud:true,display:true,watchIdle:true,
        });
        await observer.tick(segment, at, seconds, () => true);
        await new Promise(resolve => setImmediate(resolve));
      }
      assert.equal(visualMemory.stats().count - before, expectedSaved);
      assert.equal(visualMemory.temporary.length, mode === 'legacy' ? 3 : 0);
    }
    await changeMode('time');
    assert.equal(visualMemory.temporary.length, 3);
    visualMemory.expireRecent(Date.now());
    assert.equal(visualMemory.temporary.length, 0);
    assert.equal(observer.latest, null);
    assert.equal(timeline.setting('preferences').vision.enabled, false);
    await changeMode('light');
    const countBeforeOffline=visualMemory.stats().count;
    observer.infer=async()=>{throw new Error('合成断网');};
    recorder.setEnabled(true,sampleAt);
    for(let i=0;i<=10;i++){
      const at=sampleAt+i*18000;
      const segment=recorder.sample({handle:'offline-test',app:'player',title:'课件'},{
        now:at,idleMs:0,blockedApps:new Set(),cloud:true,display:true,watchIdle:true,
      });
      await observer.tick(segment,at,18,()=>true);
    }
    assert.equal(visualMemory.stats().count-countBeforeOffline,3,'light keeps periodic samples locally while the model is offline');
    await changeMode('legacy');
    await js(mainWindow, "document.getElementById('blocked').value = ''");
  } finally {
    recorder.setEnabled(false, Date.now());
    observer.read = realRead;
    observer.infer = realInfer;
    observer.reset();
  }
  await js(
    mainWindow,
    "document.getElementById('captureScope').value='display'; document.getElementById('screenSeconds').value='3'; document.getElementById('checkInMinutes').value='1'; document.getElementById('watchIdle').checked=false; document.getElementById('prefs').requestSubmit()",
  );
  for (let i = 0; i < 40 && timeline.setting('preferences').vision.seconds !== 3; i++) await delay(25);
  assert.equal(timeline.setting('preferences').vision.seconds, 3);
  assert.equal(timeline.setting('preferences').vision.watchIdle, false);
  assert.equal(timeline.setting('preferences').vision.scope, 'display');
  assert.equal(timeline.setting('preferences').checkInMinutes, 1);
  const originalPicker = dialog.showOpenDialog;
  try {
    const dir = app.getPath('userData');
    writeFileSync(path.join(dir,'idle.png'),preview.resize({width:64}).toPNG());
    dialog.showOpenDialog = async () => ({filePaths:[dir],canceled:false});
    await action(mainWindow,'choose-skin');
    for (let i=0; i<40 && !await js(petWindow,"document.querySelector('[data-skin]').naturalWidth"); i++) await delay(25);
    assert.equal(await js(petWindow,"document.querySelector('[data-skin]').naturalWidth"),64);
    await verifyBubbleLayout();
    await action(mainWindow,'reset-skin');
    for (let i=0; i<40 && await js(petWindow,"document.querySelector('canvas').hidden"); i++) await delay(25);
    assert.equal(await js(petWindow,"document.querySelector('canvas').hidden"),false);
  } finally { dialog.showOpenDialog = originalPicker; }
  await action(mainWindow, 'settings', { mode: 'full', scope: 'display', days: 1, reminders:true, quietNights:false,
    endpoint: 'https://example.invalid/v1', model: 'fixture', key: 'smoke-only' });
  const archived = visualMemory.add(Date.now() - 5000, preview.toJPEG(85), '例题里的换元公式');
  try {
    await action(mainWindow,'settings',{mode:'time'});
    const imageCounts = [];
    global.fetch = async (url, opts) => {
      assert.equal(new URL(url).host, 'example.invalid');
      const messages = JSON.parse(opts.body).messages;
      const user = messages.at(-1).content;
      if (Array.isArray(user)) imageCounts.push(user.length-1);
      const content = typeof user === 'string'
        ? JSON.stringify({action:'recall_screen',mode:'detail',hint:'换元公式',minutes:5,requireImages:user.includes('原图')})
        : JSON.stringify({reply:'翻到了那一页。',sources:user.length === 1 ? [archived] : []});
      return { ok: true, json: async () => ({ choices: [{ message: { content } }] }) };
    };
    await action(quickWindow, 'chat', { text: '刚才那道题是怎么换元的？' });
    assert.equal(timeline.chat().at(-1).proposal.sources[0].id, archived);
    assert.deepEqual(imageCounts,[0]);
    await waitForDom(quickWindow,"document.querySelector('.letter:last-child .receipt small')?.textContent === '文字足迹'");
    await js(quickWindow, "document.querySelector('.letter:last-child .receipt button').click()");
    for (let i = 0; i < 40 && !(await js(quickWindow, "document.querySelector('.visual-image')?.naturalWidth > 0")); i++)
      await delay(25);
    assert.ok(await js(quickWindow, "document.querySelector('.visual-image')?.naturalWidth > 0"));
    await js(quickWindow, "document.querySelector('.visual-dialog').close()");
    assert.equal((await action(mainWindow, 'visual-list', { day: new Date().toLocaleDateString('sv-SE') }))[0].id, archived);
    await action(quickWindow,'chat',{text:'请用刚才题目的原图核对公式'});
    const read = timeline.chat().at(-1).proposal;
    assert.ok(read.imageCount > 0 && read.imageCount <= 4);
    assert.deepEqual(read.sources,[]);
    assert.deepEqual(imageCounts,[0,read.imageCount]);
    await waitForDom(quickWindow,"document.querySelector('.letter:last-child .receipt small')?.textContent === '已核对 " + read.imageCount + " 张截图'");
    let overviewCalls = 0;
    global.fetch = async (url, opts) => {
      assert.equal(new URL(url).host,'example.invalid');
      const {messages} = JSON.parse(opts.body);
      if (messages[0].content.startsWith('根据已有识屏描述逐条复判'))
        return {ok:false,status:503};
      const content = messages.at(-1).content;
      const planning = typeof content === 'string';
      if (!planning) {
        assert.equal(content.length,1);
        const {activity} = JSON.parse(content[0].text).notes;
        assert.ok(activity.recordedSeconds > 0);
        assert.ok(activity.periods.length && activity.distribution.some(row=>row.seconds > 0));
      }
      overviewCalls++;
      const result = planning ? {action:'recall_screen',mode:'overview',minutes:1440} : {reply:'今天记录了项目笔记。',sources:[]};
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(result)}}]})};
    };
    await action(quickWindow,'chat',{text:'回顾过去一天的时间利用'});
    assert.equal(overviewCalls,2);
    assert.equal(timeline.chat().at(-1).content,'今天记录了项目笔记。');
    assert.equal(timeline.chat().at(-1).proposal.basis,'text');
    await action(mainWindow,'settings',{mode:'full'});
    global.fetch = async (url,opts) => {
      assert.equal(new URL(url).host,'example.invalid');
      const content = JSON.parse(opts.body).messages.at(-1).content;
      const colors = content.slice(1).map(part => {
        const [b,g,r] = nativeImage.createFromDataURL(part.image_url.url).toBitmap();
        return r && g ? '黄' : r ? '红' : b ? '蓝' : '绿';
      });
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({colors})}}]})};
    };
    assert.deepEqual(await action(mainWindow,'test-images'),['识别正确','识别正确']);
    const clock = Date.now;
    try {
      const tick = clock()+120000;
      Date.now = () => tick;
      recorder.setEnabled(true,tick);
      const segment = recorder.sample({handle:'fixture',app:'msedge',title:'测试视频'},{
        now:tick,idleMs:180000,blockedApps:new Set(),cloud:true,display:true,watchIdle:true});
      observer.latest = {at:tick,segment,image:preview.toJPEG(80)};
      let calls = 0, reviews = 0;
      global.fetch = async (url,opts) => {
        assert.equal(new URL(url).host,'example.invalid');
        const {messages} = JSON.parse(opts.body);
        if (messages[0].content.startsWith('审核桌宠')) {
          reviews++;
          return {ok:true,json:async()=>({choices:[{message:{content:'{"verdict":"publish","taskUse":"none"}'}}]})};
        }
        const input = messages.at(-1).content;
        assert.ok(JSON.parse(input[0].text).sinceLastMessage);
        calls++;
        return {ok:true,json:async()=>({choices:[{message:{content:'{"action":"bubble","expression":"curious","message":"留意到刚才那个细节了。"}'}}]})};
      };
      companion.restartClock(tick-60000);
      await periodicCheckIn(tick);
      await periodicCheckIn(tick);
      assert.equal(calls,1);
      assert.equal(reviews,1);
      assert.equal(timeline.chat().at(-1).content,'留意到刚才那个细节了。');
      assert.equal(await js(petWindow,"document.getElementById('bubble').textContent"),'留意到刚才那个细节了。');
      await js(mainWindow, "document.querySelector('[data-route=letters]').click()");
      for (const [win, list] of [[quickWindow, 'messages'], [mainWindow, 'lettersList']]) {
        const lastLetter = "document.querySelector('#" + list + " .letter:last-child')";
        for (let i = 0; i < 40 && await js(win, lastLetter + "?.querySelector('p')?.textContent") !== '留意到刚才那个细节了。'; i++)
          await delay(25);
        assert.equal(await js(win, lastLetter + ".querySelector('p').textContent"), '留意到刚才那个细节了。');
        assert.equal(await js(win, lastLetter + ".querySelectorAll('button').length"), 0);
      }
      await action(quickWindow,'chat',{text:'不需要处理'});
      assert.equal(companion.topics.dismissed().at(-1).message,'留意到刚才那个细节了。');
      assert.equal(timeline.chat().at(-1).content,'好，这件事我就放下了。');
    } finally {Date.now=clock; recorder.setEnabled(false,clock()); observer.reset();}
    await require('../test/timer-companion-smoke.cjs')({ mainWindow, quickWindow, js, action, recorder, timeline,
      companion, periodicCheckIn, remind });
    await require('../test/persona-smoke.cjs')({ mainWindow, quickWindow, js, waitForDom, petMenu, timeline });
    await require('../test/completion-card-smoke.cjs')({ mainWindow, quickWindow, petWindow, timeline, js, waitForDom, action, openDashboard });
    await require('../test/background-review-smoke.cjs')({ mainWindow, js, waitForDom, timeline,
      recorder, action, openDashboard, processActivityReview });
  } finally {
    global.fetch = originalFetch;
  }
  if (process.argv.includes('--check-display')) {
    await require('../test/live-display.cjs')({ mainWindow, action, timeline });
  }
  const fs = require('node:fs');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(app.getPath('userData'), 'old-files-')));
  const group = path.join(root, '文档'), sorted = path.join(group, '课件.txt');
  fs.mkdirSync(group);
  fs.writeFileSync(sorted, 'test');
  const st = fs.statSync(sorted, {bigint:true});
  timeline.setSetting('files:old-job', {id:'old-job', state:'done', root, items:[
    {name:'课件.txt',group:'文档',moved:true,fingerprint:[st.dev,st.ino,st.size,st.mtimeNs].join('/')},
  ]});
  timeline.addMessage('assistant','历史清单测试');
  openDashboard('letters');
  await waitForDom(mainWindow, "!document.getElementById('fileHistory').hidden");
  await js(mainWindow, "document.querySelector('#fileHistory summary').click(); document.querySelector('#fileHistoryList button').click()");
  await waitForDom(mainWindow, "document.querySelector('dialog[open] .inkbtn')?.textContent === '撤回整理'");
  await js(mainWindow, "document.querySelector('dialog[open] .inkbtn').click()");
  await waitForDom(mainWindow, "document.getElementById('fileHistory').hidden");
  assert.equal(fs.readFileSync(path.join(root,'课件.txt'),'utf8'), 'test');
  assert.equal(fs.existsSync(sorted), false);
  const historicCard={kind:'zhihu',query:'早期来信测试',entries:[{
    title:'旧清单',url:'https://www.zhihu.com/question/123',summary:'记得带准考证。'}]};
  const sharedId=timeline.addMessage('assistant','早期的知乎检索',historicCard);
  const letterId=timeline.addMessage('assistant','原来讨论过的计划',{kind:'task-proposal',items:[{title:'归还图书',due:null}]});
  for(let i=0;i<55;i++)timeline.addMessage('assistant','分页测试提醒 '+i);
  await action(quickWindow,'ready');
  await waitForDom(mainWindow,"!document.getElementById('earlierLetters').hidden");
  await js(mainWindow,"document.getElementById('latestLetters').click(); document.getElementById('earlierLetters').click()");
  const oldCard=`document.querySelector('#lettersList [data-message-id="${letterId}"]')`;
  await waitForDom(mainWindow,oldCard+"?.querySelector('.inkbtn')");
  assert.equal(await js(mainWindow,`!!document.querySelector('#lettersList [data-message-id="${sharedId}"]')`),false);
  const pageIds="Array.from(document.querySelectorAll('#lettersList article'),r=>r.dataset.messageId)";
  const oldIds=await js(mainWindow,pageIds);
  const incoming=timeline.addMessage('assistant','翻早期来信时收到的新提醒');
  await action(quickWindow,'ready');
  assert.deepEqual(await js(mainWindow,pageIds),oldIds);
  await js(mainWindow,oldCard+".querySelector('.textbtn').click()");
  await waitForDom(mainWindow,oldCard+"?.textContent.includes('已略过')");
  assert.equal(timeline.letter(letterId).action_taken,-1);
  await js(mainWindow,"document.getElementById('newerLetters').click()");
  await waitForDom(mainWindow,pageIds+"[0] > "+Number(oldIds.at(-1)));
  assert.ok((await js(mainWindow,pageIds)).every(id=>!oldIds.includes(id)));
  await js(mainWindow,"document.getElementById('latestLetters').click()");
  await waitForDom(mainWindow,pageIds+".at(-1) === '"+incoming+"'");
  await require('../test/desktop-community-smoke.cjs')(mainWindow,waitForDom);
  await require('../test/desktop-message-channels-smoke.cjs').verify({mainWindow,quickWindow,timeline});
  assert.deepEqual(errors, []);
  console.log(
    'PASS: chat, reminders, agenda, time distribution, compact/detail activity, period drilldown, background classification settings, observation modes, skin, encrypted recall, text overview, image probes and periodic bubble.',
  );
}

module.exports = { verify };
