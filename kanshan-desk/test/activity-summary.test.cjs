const test = require('node:test');
const assert = require('node:assert/strict');
const { Timeline } = require('../src/timeline.cjs');
const { classify } = require('../src/vision.cjs');
const { inferActivity } = require('../src/activity-types.cjs');
const { Recorder } = require('../src/recorder.cjs');
const { ScreenObserver, sameView } = require('../src/screen-observer.cjs');

function fixture(t) {
  const db = new Timeline(':memory:');
  t.after(() => db.close());
  const insert = db.db.prepare(`INSERT INTO activity(started,ended,app,title,category,summary,activity_code)
    VALUES(?,?,?,?,'unplanned',?,?)`);
  return {
    db,
    row: (from, to, app, title, summary = '', code = null) =>
      Number(insert.run(from, to, app, title, summary, code).lastInsertRowid),
  };
}

test('compact report groups the same subject across tools, retains leisure and rest boundaries and skips gaps', t => {
  const {db, row} = fixture(t);
  row(0, 7, '阅读资料', '', '阅读统计学课件');
  row(7, 17, '多项活动', '', '左侧问答和右侧概率公式讲义在讲同一道例题');
  row(17, 25, '浏览器', '', '统计学课件视频在讲置信区间');
  row(25, 42, '阅读学习资料', '', '阅读统计学幻灯片');
  row(42, 45, '浏览器', '', '观看美食博主', 'leisure_video');
  row(45, 50, '未知', '', '', 'rest');
  row(50, 95, '编辑器', '', '修改前端代码', 'work_code');
  row(95, 100, '终端', '', '调试后端代码', 'work_code');
  row(115, 130, '编辑器', '', '写代码', 'work_code');
  const report = db.activitySummary(1, 128);
  assert.deepEqual(report.blocks.map(b => [b.kind,b.label,b.started,b.ended,b.duration]), [
    ['work','工作',115,128,13], ['work','工作',50,100,50], ['rest','休息',45,50,5],
    ['leisure','娱乐',42,45,3], ['study','学习',1,42,41],
  ]);
  assert.equal(report.recordedMs, 112);
  assert.deepEqual(report.distribution.map(bucket => bucket.duration), [63,41,3,5,0,0]);
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM activity WHERE activity_code IS NULL').get().n,0);
  assert.deepEqual(db.activitySummary(1,128), report);
  assert.equal(db.report(1,128).rows.length,9);
});

test('midnight clipping counts a second once even with overlapping historical rows', t => {
  const {db, row} = fixture(t);
  const midnight = +new Date(2026, 11, 6);
  row(midnight-2000,midnight+3000,'code','foo.ts','', 'work_code');
  row(midnight+1000,midnight+4000,'reader','统计学课件');
  assert.equal(db.activitySummary(midnight-86400000,midnight).recordedMs,2000);
  const today = db.activitySummary(midnight,midnight+86400000);
  assert.deepEqual(today.blocks.map(b => [b.label,b.duration]),[['学习',1000],['工作',3000]]);
  assert.equal(today.recordedMs,4000);
  assert.equal(db.activitySummary(midnight+86400000,midnight+172800000).recordedMs,0);
});

test('timer-only, ambiguous observations, educational videos, and deliberate rest use distinct evidence', () => {
  assert.equal(inferActivity({app:'msedge',title:'哔哩哔哩',category:'offplan'}),'unknown');
  assert.equal(inferActivity({app:'ChatGPT',title:'新聊天',category:'aligned'}),'unknown');
  assert.equal(inferActivity({app:'多项活动',summary:'数学课件与一段休闲视频并排'}),'unknown');
  assert.equal(inferActivity({app:'多项活动',summary:'课件与游戏并排'}),'unknown');
  assert.equal(inferActivity({app:'看视频',summary:'课程视频在讲解贝叶斯公式'}),'study_math');
  assert.equal(inferActivity({app:'手帐',summary:'在查看时间足迹，其中显示过去的数学课件'}),'other_manage');
  assert.equal(inferActivity({app:'Code',title:'file.ts - Visual Studio Code'}),'work_code');
  assert.equal(inferActivity({app:'空闲',summary:'未检测到键鼠活动'}),'unknown');
  assert.equal(inferActivity({app:'主动休息',category:'rest'}),'rest');
});

test('a work session spans different kinds of work and a short detour while the daily bar counts each exactly', t => {
  const {db,row} = fixture(t);
  const sec = 1000;
  row(0, 900*sec, '编辑器', '', '', 'work_code');
  row(900*sec, 920*sec, '应用设置', '', '', 'other_manage');
  row(920*sec, 2100*sec, '文档', '', '', 'work_write');
  row(2100*sec, 2280*sec, '视频', '', '', 'leisure_video');
  row(2280*sec, 2400*sec, '编辑器', '', '', 'work_code');
  row(2400*sec, 2403*sec, '休息', '', '', 'rest');
  row(2403*sec, 2520*sec, '编辑器', '', '', 'work_code');
  row(2530*sec, 2700*sec, '编辑器', '', '', 'work_code');
  const report = db.activitySummary(0, 2700*sec);
  assert.deepEqual(report.blocks.map(b => b.label), ['工作','工作','休息','工作','娱乐','工作']);
  const session = report.blocks.at(-1);
  assert.equal(session.duration, 2100*sec);
  assert.equal(session.interruptionMs, 20*sec);
  assert.deepEqual(session.examples, ['写文档', '写代码']);
  assert.equal(report.distribution.find(b => b.kind === 'other').duration, 20*sec);
  assert.equal(report.recordedMs, 2690*sec);
});

test('sustained rapid switching is visible as a mixed block while a quiet recording gap stays open', t => {
  const {db,row} = fixture(t);
  for (let i = 0; i < 8; i++) {
    row(i*15_000,(i+1)*15_000,'测试','','', ['work_code','unknown','other','study_other'][i%4]);
  }
  row(200_000, 260_000,'阅读','','','study_other');
  const report = db.activitySummary(0, 260_000);
  assert.deepEqual(report.blocks.map(b => [b.kind,b.duration]), [['study',60_000],['mixed',120_000]]);
  assert.equal(report.recordedMs,180_000);
});

test('visual activity code is independent from alignment and persists on the corresponding frame', async t => {
  const {db, row} = fixture(t);
  const id = row(10,20,'msedge','视频');
  const result = await classify({
    config:{endpoint:'https://example.invalid',model:'fixture'}, key:'test', image:Buffer.from('image'),
    signal:new AbortController().signal, app:'msedge', goal:'今晚修复代码',
    request: async (_url, opts) => {
      const {messages}=JSON.parse(opts.body);
      assert.match(messages[0].content,/"study_math":"学数学"/);
      assert.equal(JSON.parse(messages[1].content[0].text).goal,'今晚修复代码');
      const body = {category:'offplan',summary:'课件介绍期望的定义',activityCode:'study_math'};
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(body)}}]})};
    },
  });
  db.saveAnalysis(id,result,null,12);
  assert.deepEqual(db.activitySummary(0,30).blocks.map(b => [b.label,b.duration]),[['学习',10]]);
  assert.equal(db.totals(0,30).offplan,10);
});

test('real capture boundaries tolerate timer jitter and can recover only exact, bounded duplicate pixels', async t => {
  async function run(images, switchAway = false) {
    const { db } = fixture(t);
    const recorder = new Recorder(db);
    recorder.setEnabled(true, 1000);
    const options = { cloud: true, display: true, idleMs: 0, blockedApps: new Set() };
    const window = { handle: '1', app: 'browser', title: '课堂', monitorPoint: { x: 5, y: 5 } };
    let now, frameNumber = 0, release;
    const wait = new Promise(resolve => { release = resolve; });
    const observer = new ScreenObserver({
      read: async () => {
        // Another foreground observation lands while the image is being captured.
        recorder.sample(window, { ...options, now: now + 17 });
        return Buffer.from(images[frameNumber++]);
      },
      sampled: (frame, sameFrameAs) => {
        frame.segment = recorder.beginFrame(frame.at);
        db.countFrame(frame.segment.id, frame.at, false, sameFrameAs);
      },
      infer: async () => { await wait; return { category: 'aligned', activityCode: 'study_math', summary: '概率课程' }; },
      record: (frame, result) => {
        db.countFrame(frame.segment.id, frame.at, true);
        db.saveAnalysis(frame.segment.id, result, null, frame.at);
      },
      failed: error => { throw error; },
    });
    for (now of [1000, 3004, 5008, 7013]) {
      if (switchAway && now === 3004)
        recorder.sample({ ...window, handle: '2' }, { ...options, now: now - 100 });
      const segment = recorder.sample(window, { ...options, now });
      await observer.tick(segment, now, 2, target => sameView(target, recorder.current));
    }
    release();
    await new Promise(resolve => setImmediate(resolve));
    recorder.setEnabled(false, 9020);
    assert.deepEqual(db.report(0,10000).rows.map(r => [r.started,r.ended]).reverse(),
      [[1000,3021],[3021,5025],[5025,7030],[7030,9020]]);
    return db.activitySummary(0,10000);
  }
  const same = await run(['课件', '课件', '课件', '另一张课件']);
  assert.deepEqual(same.blocks.map(b => [b.label,b.duration,b.inferredMs]), [['学习',8020,4009]]);
  assert.equal(same.distribution.find(b => b.kind === 'study').inferredMs,4009);
  const different = await run(['课件', '游戏', '游戏', '课件']);
  assert.deepEqual(different.blocks.map(b => [b.label,b.inferredMs]),
    [['学习',0],['未辨认',0],['学习',0]]);
  const switched = await run(['课件', '课件', '课件', '课件'], true);
  assert.deepEqual(switched.blocks.map(b => [b.label,b.inferredMs]),
    [['学习',0],['未辨认',0],['学习',0]]);
});

test('unknown visual results, a long inference outage and a true pause keep separate blocks even with identical pixels', t => {
  const {db,row} = fixture(t);
  const vision = (from, to, code) => {
    const id = row(from, to, '展示', '', '', code);
    db.saveAnalysis(id, {category:'unknown', summary:'模型已读', activityCode:code});
    return id;
  };
  const missing = (from,to,previousId) => {
    const id = row(from,to,'桌面画面','','','unknown');
    db.countFrame(id,from,false,previousId);
    return id;
  };
  const first = vision(1000,2000,'study_math');
  missing(2000,33000,first);
  const second = vision(33000,34000,'study_math');
  missing(35000,36000,second);
  vision(36000,37000,'study_math');
  const unclear = vision(37000,38000,'unknown');
  missing(38000,39000,unclear);
  vision(39000,40000,'study_math');
  const raw = db.activitySummary(0,41000);
  assert.equal(raw.blocks.filter(b => b.kind === 'study').length,4);
  assert.ok(raw.blocks.every(b => b.inferredMs === 0));
  assert.equal(raw.recordedMs,38000);
});
