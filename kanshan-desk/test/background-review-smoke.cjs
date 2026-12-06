const assert = require('node:assert/strict');

module.exports = async function verifyBackgroundReview({mainWindow, js, waitForDom, timeline, recorder,
  action, openDashboard, processActivityReview}) {
  const day = '2020-09-10', at = new Date(day + 'T14:00:00').getTime();
  const row = (start,title) => {
    const id = timeline.start({now:start,app:'msedge',title,planId:null,category:'unplanned'});
    timeline.extend(id,start+60_000);
    return id;
  };
  const id = row(at,'河堤案例 第三版.pdf');
  const visual = row(at+60_000,'');
  timeline.saveAnalysis(visual,{category:'unknown',activityCode:'unknown',summary:'图中一组圆用不同色块标出占比。'},null,at+60_000);
  const another = row(at-86400000,'另一天的活动记录');
  await action(mainWindow,'observe',{enabled:false,consent:true});
  await action(mainWindow,'settings',{mode:'time',autoClassify:false});
  openDashboard('activity',day);
  const wait = condition => waitForDom(mainWindow,condition);
  await wait("document.getElementById('reportDate').value === '2020-09-10' && document.querySelector('#activityUse .use-unknown')");
  assert.equal(await js(mainWindow,"Boolean(document.getElementById('reviewActivities'))"),false);
  const original = global.fetch;
  let calls = 0;
  const now = Date.now();
  try {
    global.fetch = async (url,init) => {
      calls++;
      assert.equal(new URL(url).hostname,'example.invalid');
      const body = JSON.parse(init.body);
      assert.match(body.messages[0].content,/json/i);
      const rows = JSON.parse(body.messages[1].content).rows;
      assert.deepEqual(new Set(rows.map(r=>r.id)),new Set([id,visual]));
      assert.ok(rows.some(r=>r.source === 'timer' && r.windowTitle === '河堤案例 第三版.pdf'));
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({
        results:rows.map(row=>({id:row.id,activityKind:'study'})),
      })}}]})};
    };
    await processActivityReview(now);
    assert.equal(calls,0);
    // Enable once in preferences; the open historical view is updated by the
    // same scheduler that runs in the normal main-process heartbeat.
    await action(mainWindow,'settings',{autoClassify:true});
    const completed = await processActivityReview(now+1000);
    assert.deepEqual({calls,completed,visible:mainWindow.isVisible()}, {calls:1,completed:{reviewed:2,classified:2},visible:true});
    await wait("document.querySelector('#activityUse .use-study')?.title.includes('100%')");
    await processActivityReview(now+90000);
    assert.equal(calls,1);
    assert.equal(recorder.enabled,false);
    assert.equal(timeline.db.prepare('SELECT review_status FROM activity WHERE id=?').get(another).review_status,0);
  } finally { global.fetch = original; }
};
