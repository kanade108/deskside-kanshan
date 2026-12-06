const test = require('node:test');
const assert = require('node:assert/strict');
const { Timeline } = require('../src/timeline.cjs');
const { Recorder } = require('../src/recorder.cjs');
const { ActivityReviewer } = require('../src/activity-review.cjs');
const { reviewActivities } = require('../src/vision.cjs');

test('a timer-only row names the measured foreground app without claiming a purpose or revealing a title', t => {
  const db = new Timeline(':memory:');
  t.after(() => db.close());
  const minute = 60000;
  const insert = db.db.prepare(`INSERT INTO activity(started,ended,app,title,source,category,summary,activity_code)
    VALUES(?,?,?,'PRIVATE_TAB_TITLE',?,'unknown','','unknown')`);
  insert.run(0,20*minute,'msedge.exe','local');
  const report = db.activitySummary(0,20*minute);
  assert.equal(report.blocks[0].label,'浏览器在前台 · 用途未辨认');
  assert.equal(report.blocks[0].duration,20*minute);
  assert.equal(report.distribution.find(b => b.kind === 'unknown').duration,20*minute);
  insert.run(20*minute,23*minute,'ChatGPT','local');
  insert.run(23*minute,33*minute,'firefox','local');
  const [mixed] = db.activitySummary(0,33*minute).blocks;
  assert.equal(mixed.label,'多个应用在前台 · 用途未辨认');
  assert.deepEqual(mixed.examples,['浏览器在前台','ChatGPT 在前台']);
  assert.doesNotMatch(JSON.stringify(mixed),/PRIVATE_TAB_TITLE|摸鱼/);
  insert.run(34*minute,35*minute,'桌面画面','local');
  insert.run(35*minute,36*minute,'阅读资料','vision');
  assert.equal(db.activitySummary(34*minute,36*minute).blocks[0].label,'未辨认');
});

test('manual review sees persisted foreground evidence in timer mode and while paused, without starting a watcher', async t => {
  const db = new Timeline(':memory:');
  t.after(() => db.close());
  const recorder = new Recorder(db);
  recorder.setEnabled(true, 1000);
  const opts = { blockedApps:new Set(), cloud:false };
  const window = { handle:'1', app:'msedge', title:'货币创造与银行资产负债表 · 第四讲 - Microsoft Edge' };
  recorder.sample(window,{ ...opts, idleMs:200000, now:1000 });
  recorder.sample(window,{ ...opts, idleMs:201000, now:2000 });
  recorder.setEnabled(false,3000);
  const options = [];
  const sent = [];
  const worker = new ActivityReviewer(db, mode => { options.push(mode); return {}; }, () => {}, async ({rows}) => {
    sent.push(...rows);
    return rows.map(row => ({ id:row.id, activityCode:'study_humanities' }));
  });
  worker.reset(0);
  worker.poll(5000);
  assert.ok(!worker.job);
  assert.deepEqual(sent,[]);
  assert.deepEqual(await worker.day(0,5000),{reviewed:1,classified:1});
  assert.deepEqual(options,[{live:false}]);
  assert.equal(sent[0].source,'timer');
  assert.equal(sent[0].windowTitle,'货币创造与银行资产负债表 · 第四讲');
  assert.equal(sent[0].noInput,true);
  assert.equal(recorder.enabled,false);
  assert.equal(db.activitySummary(0,5000).distribution.find(x=>x.kind==='study').duration,2000);
  assert.deepEqual(await worker.day(0,5000),{reviewed:0,classified:0});
});

test('group only adjacent matching evidence, preserve source, protected titles, real gaps and per-row writes', t => {
  const db = new Timeline(':memory:');
  t.after(() => db.close());
  const insert = db.db.prepare(`INSERT INTO activity(started,ended,app,title,source,category,summary,activity_code)
    VALUES(?,?,?,?,'local','unplanned','','unknown')`);
  const row = (start,app,title) => Number(insert.run(start,start+1000,app,title).lastInsertRowid);
  const first = row(1000,'msedge','行业讨论会');
  const second = row(2000,'msedge','行业讨论会 - Microsoft Edge');
  const later = row(4000,'msedge','行业讨论会');
  row(5000,'msedge','新标签页 - Microsoft Edge');
  row(6000,'msedge','这里是密码窗口');
  row(7000,'SecretApp','不发送标题');
  row(8000,'msedge','');
  db.setSetting('preferences',{blockedApps:['SecretApp.exe']});
  const grouped = db.activityReviewCandidates(0,10000,16,{includeTimer:true,merge:true});
  assert.deepEqual(grouped.map(g=>g.members.map(m=>m.id)),[[later],[second,first]]);
  // Another thread of app work or a later live model reply supersedes one member of a group.
  db.categorize(first,'rest');
  const decisions = grouped.map(g => ({id:g.id,activityCode:'work_meet'}));
  assert.deepEqual(db.applyActivityReviews(grouped,decisions),{reviewed:2,classified:2});
  assert.deepEqual(db.activityReviewCandidates(0,10000,16,{includeTimer:true,merge:true}),[]);
});

test('model receives timer titles only for timer evidence and cannot use idle as proof of a break', async () => {
  const rows = [
    {id:1,source:'vision',app:'桌面画面',summary:'一个人站在讲台前',title:'HIDDEN'},
    {id:2,source:'timer',app:'Anki',windowTitle:'卡片复习',noInput:true,summary:'HIDDEN',members:[{id:12345}]},
  ];
  const decisions = await reviewActivities({rows,config:{model:'demo',endpoint:'https://example.invalid'},key:'demo',
    signal:new AbortController().signal, request:async (_url, init) => {
      const {messages} = JSON.parse(init.body);
      const payload = JSON.parse(messages[1].content);
      assert.deepEqual(payload.rows[1],{id:2,source:'timer',app:'Anki',windowTitle:'卡片复习',noInput:true});
      assert.doesNotMatch(init.body,/HIDDEN|12345/);
      assert.match(messages[0].content,/不能断定离开/);
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({results:[
        {id:1,activityCode:'unknown'},{id:2,activityCode:'study_other'},
      ]})}}]})};
    }});
  assert.deepEqual(decisions,[{id:1,activityCode:'unknown'},{id:2,activityCode:'study_other'}]);
});
