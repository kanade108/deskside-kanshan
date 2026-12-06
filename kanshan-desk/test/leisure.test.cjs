const test = require('node:test');
const assert = require('node:assert/strict');
const { Timeline } = require('../src/timeline.cjs');
const { LeisureHistory } = require('../src/leisure.cjs');
const { ScreenObserver } = require('../src/screen-observer.cjs');
const { Recorder } = require('../src/recorder.cjs');
const { monitoringReply } = require('../src/assistant.cjs');
const noon = +new Date(2026, 10, 30, 12);
const opts = { minutes: 2, enabled: true, quiet: false };
test('four minutes in the same video without input results in repeated samples and a real threshold decision', async () => {
  const db = new Timeline(':memory:');
  try {
    const recorder = new Recorder(db);
    recorder.setEnabled(true, noon);
    const history = new LeisureHistory(db),
      alerts = [],
      read = [];
    const observer = new ScreenObserver({
      read: async (segment) => {
        read.push(segment.handle);
        return Buffer.from('synthetic frame');
      },
      infer: async () => ({ category: 'offplan', summary: '娱乐视频' }),
      record: (frame, result) => {
        db.saveAnalysis(frame.segment.id, result);
        if (history.observe(frame.at, result.category, 6, opts)) alerts.push(frame.at);
      },
      failed: (e) => {
        throw e;
      },
      sampled: () => {},
    });
    for (let elapsed = 0; elapsed <= 240000; elapsed += 2000) {
      const now = noon + elapsed;
      const segment = recorder.sample(
        { handle: '42', app: 'msedge', title: '固定标题的视频' },
        { now, idleMs: elapsed, watchIdle: true, cloud: true, blockedApps: new Set() },
      );
      await observer.tick(segment, now, 6, (s) => s === recorder.current);
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(read.length, 41);
    assert.deepEqual(alerts, [noon + 120000]);
    history.interrupt();
    const restored = new LeisureHistory(db).recent(noon + 250000);
    assert.equal(restored.first, noon);
    assert.equal(restored.duration, 240000);
    assert.match(monitoringReply({ episode: restored }), /4 分 0 秒/);
  } finally {
    db.close();
  }
});
test('unknown frames, missed samples, and breaks cannot inflate entertainment duration', () => {
  const db = new Timeline(':memory:');
  try {
    const h = new LeisureHistory(db);
    for (const [s, cat] of [
      [0, 'offplan'],
      [6, 'offplan'],
      [12, 'unknown'],
      [18, 'offplan'],
      [80, 'offplan'],
      [86, 'offplan'],
    ])
      h.observe(noon + s * 1000, cat, 6, opts);
    assert.equal(h.recent(noon + 86000).duration, 12000);
    h.observe(noon + 92000, 'aligned', 6, opts);
    h.observe(noon + 98000, 'offplan', 6, opts);
    assert.equal(h.recent(noon + 98000).first, noon + 98000);
  } finally {
    db.close();
  }
});
