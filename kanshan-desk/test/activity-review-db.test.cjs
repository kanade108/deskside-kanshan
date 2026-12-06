const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Timeline } = require('../src/timeline.cjs');
const { Recorder } = require('../src/recorder.cjs');

function store(t) {
  const db = new Timeline(':memory:');
  t.after(() => db.close());
  const insert = db.db.prepare(`INSERT INTO activity(started,ended,app,title,source,category,summary,activity_code)
    VALUES(?,?,?,'',?,?,?,?)`);
  const row = (start, source, summary, code = null, app = 'msedge', category = 'unplanned') =>
    Number(insert.run(start,start + 1000,app,source,category,summary,code).lastInsertRowid);
  return { db, row, candidates: () => db.activityReviewCandidates(0,60000) };
}

test('review uses real visual evidence including old unknown codes, independent of local fallback and selected date', t => {
  const {db,row,candidates} = store(t);
  const missing = row(1000,'vision','阅读概率课件');
  const oldUnknown = row(2000,'vision','有人在操作绿色台面上的小球','unknown');
  const legacyName = row(3000,'vision','','unknown','阅读资料');
  row(4000,'vision','已分类','work_code');
  row(5000,'user','用户手改','unknown');
  row(6000,'local','标题中出现游戏','unknown');
  row(7000,'vision','视频','unknown','桌面画面','rest');
  row(8000,'vision','待识别的画面','unknown');
  row(9000,'vision','','unknown','msedge');
  row(100000,'vision','另一天的摘要');
  assert.equal(db.activitySummary(0,60000).blocks.find(b=>b.started===1000).kind,'study');
  assert.deepEqual(candidates().map(c => c.id),[legacyName,oldUnknown,missing]);
  assert.deepEqual(db.activityReviewCandidates(0,60000,1).map(c => c.id),[legacyName]);
  assert.equal(db.activityReviewCandidates(0,60000,1)[0].summary,'阅读资料');
  const decisions = [
    { id:missing, activityCode:'study_math' },{ id:oldUnknown, activityCode:'unknown' },
    { id:legacyName, activityCode:'invented' },{ id:999999, activityCode:'leisure_games' },
    { id:missing, activityCode:'work_code' },
  ];
  const original = candidates();
  assert.deepEqual(db.applyActivityReviews(original,decisions),{reviewed:2,classified:1});
  assert.deepEqual(db.applyActivityReviews(original,decisions),{reviewed:0,classified:0});
  assert.deepEqual(candidates().map(c => c.id),[legacyName]);
});

test('stale classification cannot replace new evidence, a live classification or a user correction', t => {
  const {db,row,candidates} = store(t);
  const a = row(1000,'vision','笔记页面','unknown');
  const b = row(2000,'vision','视频页面','unknown');
  const c = row(3000,'vision','普通页面','unknown');
  const d = row(4000,'vision','没有可辨认的细节','unknown');
  const original = candidates();
  db.saveAnalysis(a,{category:'unknown',summary:'新画面中有方程',activityCode:'unknown'},null,1100);
  db.saveAnalysis(b,{category:'aligned',summary:'文档编辑器',activityCode:'work_write'},null,2100);
  db.categorize(c,'aligned');
  assert.deepEqual(db.applyActivityReviews(original,original.map(row => ({id:row.id, activityCode:'unknown'}))),
    {reviewed:1,classified:0});
  assert.deepEqual(candidates().map(row => row.id),[a]);
  db.saveAnalysis(d,{category:'unknown',summary:'没有可辨认的细节',activityCode:'unknown'},null,4100);
  assert.deepEqual(candidates().map(row => row.id),[a]);
  db.saveAnalysis(d,{category:'unknown',summary:'出现课堂笔记',activityCode:'unknown'},null,4100);
  assert.deepEqual(candidates().map(row => row.id),[d,a]);
  const latest = candidates();
  assert.deepEqual(db.applyActivityReviews(latest,latest.map(row => ({id:row.id,activityCode:'study_math'}))),
    {reviewed:2,classified:2});
});

test('archive descriptions use the exact captured timestamp and never replace live or manually corrected evidence', t => {
  const {db,row,candidates} = store(t);
  const a = row(1000,'local','');
  const b = row(2000,'local','');
  const c = row(3000,'local','');
  const d = row(4000,'local','');
  db.countFrame(a,1017);
  assert.equal(db.overview(0,2000).observations.some(o => o.detail === ''),false);
  assert.equal(db.attachArchivedObservation(1000,'附近但非采样时刻'),false);
  assert.equal(db.attachArchivedObservation(1017,'课件上的随机变量'),true);
  assert.equal(db.attachArchivedObservation(1017,'课件上的随机变量'),false);
  assert.deepEqual(candidates().map(c => c.id),[a]);
  const archived = candidates();
  assert.deepEqual(db.applyActivityReviews(archived,[{id:a,activityCode:'unknown'}]),{reviewed:1,classified:0});
  assert.equal(db.attachArchivedObservation(1017,'课件上可以读到概率公式'),true);
  assert.deepEqual(db.applyActivityReviews(archived,[{id:a,activityCode:'study_math'}]),{reviewed:0,classified:0});
  db.saveAnalysis(a,{category:'aligned',summary:'教师讲解新例题',activityCode:'study_math'},'阅读资料',1017);
  assert.equal(db.attachArchivedObservation(1017,'迟到的归档文字'),false);
  assert.equal(db.overview(0,2000).observations.some(o => o.detail === '教师讲解新例题'),true);
  assert.equal(db.report(0,2000).rows[0].activity_code,'study_math');
  // A collision and a row with only a legacy day-level count have no provable unique capture.
  db.countFrame(b,2020);
  db.countFrame(c,2020);
  assert.equal(db.attachArchivedObservation(2020,'时间冲突'),false);
  db.db.prepare('INSERT INTO frame_counts VALUES(?,?,1,0)').run(d,0);
  assert.equal(db.attachArchivedObservation(4017,'旧截图'),false);
  db.countFrame(d,4150);
  db.categorize(d,'aligned');
  assert.equal(db.attachArchivedObservation(4150,'手动更正后收到的归档描述'),false);
});

test('migrated databases retain prior observations and remember an inconclusive review across a restart', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'kanshan-review-'));
  const file = path.join(dir,'timeline.sqlite');
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE activity(id INTEGER PRIMARY KEY,started INTEGER,ended INTEGER,app TEXT,title TEXT,
      plan_id INTEGER,category TEXT,source TEXT,summary TEXT,activity_code TEXT);
    INSERT INTO activity VALUES(3,1100,2200,'桌面画面','',NULL,'unknown','vision','几种颜色的小球','unknown');
    CREATE TABLE activity_observation(at INTEGER,activity_id INTEGER,app TEXT,detail TEXT,PRIMARY KEY(at,activity_id));
    INSERT INTO activity_observation VALUES(1190,3,'桌面画面','几种颜色的小球');
  `);
  old.close();
  let db = new Timeline(file);
  t.after(() => { db.close(); fs.rmSync(dir,{recursive:true,force:true}); });
  const evidence = db.activityReviewCandidates(0,5000);
  assert.deepEqual(evidence.map(c=>c.id),[3]);
  assert.equal(db.attachArchivedObservation(1190,'迟到的归档内容'),false);
  db.applyActivityReviews(evidence,[{id:3,activityCode:'unknown'}]);
  db.close();
  db = new Timeline(file);
  assert.deepEqual(db.activityReviewCandidates(0,5000),[]);
  assert.ok(db.overview(0,5000).observations.some(o=>o.detail==='几种颜色的小球'));
});

test('bounded queue pages retire blank legacy rows locally; revised evidence becomes eligible again', t => {
  const {db, row} = store(t);
  for (let i=1;i<=280;i++) row(i*1000,'local','','unknown');
  const good = row(281000,'vision','镜头中正在进行一次交谈','unknown');
  const batch = () => db.automaticActivityBatch(0,400000,{timerFrom:0,now:400000,preferRetry:false});
  assert.deepEqual(batch(),{rows:[],more:true});
  assert.deepEqual(batch(),{rows:[],more:true});
  const last = batch();
  assert.deepEqual(last.rows.map(r=>r.id),[good]);
  assert.equal(last.more,false);
  db.applyActivityReviews(last.rows,[{id:good,activityCode:'unknown'}]);
  assert.deepEqual(batch(),{rows:[],more:false});
  assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM activity WHERE review_retry_at=-1').get().n,280);
  db.saveAnalysis(1,{category:'unknown',summary:'新收到的识屏描述',activityCode:'unknown'});
  assert.deepEqual(batch().rows.map(r=>r.id),[1]);
});

test('display reviews use the verified capture foreground process and re-open when exclusions are removed', t => {
  const {db,row} = store(t);
  const recorder = new Recorder(db);
  recorder.setEnabled(true,1000);
  const sample = (now,app,handle) => recorder.sample({app,handle,title:'window'},{
    now,blockedApps:new Set(),cloud:true,watchIdle:true,display:true,idleMs:0,
  });
  sample(1000,'Secret','1');
  const secret = recorder.beginFrame(1000).id;
  sample(2000,'msedge','2');
  const safe = recorder.beginFrame(2000).id;
  sample(3000,'msedge','2');
  const changedDuringCapture = recorder.beginFrame(3000,null).id;
  recorder.setEnabled(false,4000);
  for (const id of [secret,safe,changedDuringCapture])
    db.saveAnalysis(id,{category:'unknown',summary:'窗边摆着一排相框',activityCode:'unknown'},'多项活动');
  const old = row(4000,'vision','旧整屏记录只剩画面文字','unknown','正在整理桌面');
  const oldLocal = row(5000,'local','','unknown','Secret');
  db.setSetting('preferences',{blockedApps:['secret.exe']});
  const batch = () => db.automaticActivityBatch(0,10000,{timerFrom:0,now:10000,preferRetry:false});
  assert.deepEqual(batch().rows.map(r=>r.id),[safe]);
  db.setSetting('preferences',{blockedApps:[]});
  assert.deepEqual(batch().rows.flatMap(r=>r.members.map(m=>m.id)),[secret,safe,changedDuringCapture,old,oldLocal]);
});
