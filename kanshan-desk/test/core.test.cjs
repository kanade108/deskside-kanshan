const test = require('node:test');
const assert = require('node:assert/strict');
const { Timeline } = require('../src/timeline.cjs');
const { Recorder } = require('../src/recorder.cjs');
const { classify, normalizeEndpoint } = require('../src/vision.cjs');

test('segments retain the plan, respect blocked windows, and report exact clipped time', () => {
  const db = new Timeline(':memory:');
  const recorder = new Recorder(db);
  recorder.setEnabled(true, 10_000);
  recorder.startPlan('写黑客松报名方案', 25, 10_000);
  const options = { idleMs: 0, blockedApps: new Set(['private']), ownWindow: false, cloud: true };
  const editor = { app: 'editor', title: '方案.md', handle: '1' };
  const row = recorder.sample(editor, { ...options, now: 10_000 });
  recorder.sample(editor, { ...options, now: 12_000 });
  assert.equal(
    recorder.sample({ app: 'private', title: '不应记录的标题', handle: '2' }, { ...options, now: 14_000 }),
    null,
  );
  recorder.sample(editor, { ...options, now: 18_000 });
  recorder.sample(editor, { ...options, now: 20_000 });
  recorder.setEnabled(false, 22_000);
  assert.deepEqual(db.report(11_000, 21_000).totals, {
    aligned: 0,
    offplan: 0,
    rest: 0,
    unknown: 6_000,
    unplanned: 0,
  });
  assert.equal(db.report(0, 30_000).rows.length, 2);
  assert.equal(db.report(0, 30_000).rows[0].goal, '写黑客松报名方案');
  db.categorize(row.id, 'aligned');
  db.saveAnalysis(row.id, { category: 'offplan', summary: '迟到的模型结果' });
  assert.equal(db.report(0, 30_000).totals.aligned, 4_000);
  assert.equal(db.report(0, 30_000).totals.offplan, 0);
  db.close();
});

test('break accounting and watcher gaps do not inflate observed activity', () => {
  const db = new Timeline(':memory:');
  const recorder = new Recorder(db);
  recorder.setEnabled(true, 1_000);
  const plan = recorder.startPlan('阅读文档', 1, 1_000);
  const options = { idleMs: 0, blockedApps: new Set(), ownWindow: false, cloud: false };
  const doc = { app: 'reader', title: '技术文档', handle: '1' };
  recorder.sample(doc, { ...options, now: 1_000 });
  recorder.sample(doc, { ...options, now: 3_000 });
  recorder.sample(doc, { ...options, now: 19_000 });
  recorder.rest(5, 20_000);
  recorder.sample(doc, { ...options, now: 20_000 });
  recorder.sample(doc, { ...options, now: 22_000 });
  recorder.resume(24_000);
  assert.equal(plan.ends, 65_000);
  assert.equal(db.report(0, 30_000).totals.unknown, 3_000);
  assert.equal(db.report(0, 30_000).totals.rest, 4_000);
  db.close();
});

test('vision uses an HTTPS endpoint and submits the screenshot with the active goal', async () => {
  assert.throws(() => normalizeEndpoint('http://example.invalid'));
  const endpoint = normalizeEndpoint('https://example.invalid/compatible-mode/v1/');
  const result = await classify({
    config: { endpoint, model: 'example' },
    key: 'test',
    image: Buffer.from('frame'),
    goal: '学习 Electron',
    app: 'browser',
    signal: new AbortController().signal,
    request: async (url, opts) => {
      assert.equal(url, 'https://example.invalid/compatible-mode/v1/chat/completions');
      const data = JSON.parse(opts.body);
      assert.match(data.messages[1].content[0].text, /学习 Electron/);
      assert.equal(data.messages[1].content[1].image_url.url, 'data:image/jpeg;base64,ZnJhbWU=');
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: '{"category":"aligned","summary":"正在看文档"}' } }],
        }),
      };
    },
  });
  assert.deepEqual(result, { category: 'aligned', summary: '正在看文档' });
});

test('grouped reports use the full day, preserve app switches, and exclude unobserved time', () => {
  const db = new Timeline(':memory:');
  try {
    function record(start, app) {
      const id = db.start({ now: start, app, title: app, planId: null, category: 'unplanned' });
      db.extend(id, start + 1000);
      return id;
    }
    for (let i = 0; i < 205; i++) record(i * 2000, '浏览器');
    record(410000, '编辑器');
    const id = record(412000, '浏览器');
    db.saveAnalysis(id, { category: 'unknown', summary: '正在查看讨论页' });
    record(414000, '浏览器');
    const report = db.report(0, 500000, true);
    assert.deepEqual(
      report.blocks.map((b) => [b.app, b.duration]),
      [
        ['浏览器', 2000],
        ['编辑器', 1000],
        ['浏览器', 205000],
      ],
    );
    assert.equal(report.blocks[0].summary, '正在查看讨论页');
    assert.deepEqual(report.topApps, [
      ['浏览器', 207000],
      ['编辑器', 1000],
    ]);
  } finally {
    db.close();
  }
});
