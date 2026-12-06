const assert = require('node:assert/strict');

module.exports = async function testTimerCompanion({ mainWindow, quickWindow, js, action, recorder, timeline,
  companion, periodicCheckIn, remind }) {
  const clock = Date.now, fetch = global.fetch;
  let now = clock() + 10 * 60000, decisions = 0, reviews = 0;
  try {
    Date.now = () => now;
    const persona = {mode:'coach',tone:'concise',customPrompt:'请说得像一条简短的便签。'};
    await action(mainWindow,'settings',{ mode:'time', reminders:false, proactiveChat:true, quietNights:false, checkInMinutes:1, persona });
    const agendaTitle='把示例材料放进书包';
    const agendaId=timeline.addTask(agendaTitle,now+1000,now-60000);
    timeline.setSetting('companionWork', {at:now,summary:'OLD_VISUAL_MEMORY'});
    const window = {handle:'test-window',app:'msedge',title:'PRIVATE_WINDOW_TITLE'};
    recorder.setEnabled(true,now-60000);
    for (let at = now-60000; at <= now; at += 2000)
      recorder.sample(window,{now:at,idleMs:0,blockedApps:new Set(),cloud:false});
    global.fetch = async (url, opts) => {
      assert.equal(new URL(url).host,'example.invalid');
      const {messages} = JSON.parse(opts.body);
      assert.equal(messages[1].content.length,1);
      const text = messages[1].content[0].text;
      assert.doesNotMatch(text, /OLD_VISUAL_MEMORY|PRIVATE_WINDOW_TITLE/);
      const data = JSON.parse(text);
      assert.ok(messages[0].content.includes('严格监督') && messages[0].content.includes('简练'));
      assert.ok(!messages[0].content.includes(persona.customPrompt));
      assert.deepEqual(data.stylePreference,{customPrompt:persona.customPrompt});
      let reply;
      if (messages[0].content.startsWith('审核桌宠')) {
        reviews++;
        assert.equal(data.evidence.evidenceMode,'timer');
        assert.ok(data.evidence.upcoming.some(task=>task.title===agendaTitle));
        reply = {verdict:'publish',taskUse:'none'};
      } else {
        decisions++;
        assert.ok(data.upcoming.some(task=>task.title===agendaTitle));
        assert.ok(data.planBrief);
        assert.deepEqual(data.foregroundTiming.apps,[{app:'msedge',seconds:60}]);
        assert.equal(data.evidenceMode,'timer');
        assert.equal(data.recentWork,undefined);
        reply = {action:'bubble',message:'要一起看下接下来的安排吗？'};
      }
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(reply)}}]})};
    };
    companion.restartClock(now-60000);
    await periodicCheckIn(now);
    assert.deepEqual([decisions,reviews], [1,1]);
    assert.equal(timeline.tasks().find(task=>task.id===agendaId).completed,null);
    timeline.removeTask(agendaId);
    assert.equal(timeline.chat().at(-1).content,'要一起看下接下来的安排吗？');
    assert.equal(timeline.chat().at(-1).proposal,null);
    assert.match(await js(quickWindow,"document.getElementById('presence').textContent"), /只计时/);
    now += 5 * 60000;
    recorder.sample(window,{now,idleMs:0,blockedApps:new Set(),cloud:false});
    let reviewSignal, releaseReview;
    const reviewGate = new Promise(resolve => { releaseReview = resolve; });
    global.fetch = async (_url, opts) => {
      const review = JSON.parse(opts.body).messages[0].content.startsWith('审核桌宠');
      if (review) {
        reviewSignal = opts.signal;
        await reviewGate;
      }
      const result = review ? {verdict:'publish',taskUse:'none'} : {action:'bubble',message:'切换角色前的候选消息'};
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(result)}}]})};
    };
    const before = companion.lastTurn;
    const pending = periodicCheckIn(now);
    try {
      for (let i = 0; i < 50 && !reviewSignal; i++) await new Promise(resolve => setImmediate(resolve));
      assert.ok(reviewSignal);
      await action(mainWindow,'settings',{persona:{mode:'work',tone:'gentle'}});
      assert.equal(reviewSignal.aborted,true);
      assert.equal(companion.lastTurn,before);
      assert.equal(companion.lastCheck,now);
    } finally {
      releaseReview();
      await pending;
    }
    assert.ok(!timeline.chat().some(turn => turn.content === '切换角色前的候选消息'));
    await action(mainWindow,'settings',{proactiveChat:false});
    now += 5 * 60000;
    recorder.sample(window,{now,idleMs:0,blockedApps:new Set(),cloud:false});
    companion.restartClock(now-60000);
    global.fetch = async () => { decisions++; throw new Error('关闭搭话后仍发出了请求'); };
    await periodicCheckIn(now);
    assert.deepEqual([decisions,reviews], [1,1]);
    remind(now);
    timeline.addTask('计时档到点验收',now,now-60000);
    remind(now);
    remind(now);
    assert.equal(timeline.chat().filter(m => m.content.includes('计时档到点验收')).length,1);
  } finally {
    Date.now = clock;
    global.fetch = fetch;
    recorder.setEnabled(false,clock());
  }
};
