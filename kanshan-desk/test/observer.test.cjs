const assert = require('node:assert/strict');
const test = require('node:test');
const { ScreenObserver, intervalSeconds, guardedDisplayFrame } = require('../src/screen-observer.cjs');
const { Recorder } = require('../src/recorder.cjs');
const { Timeline } = require('../src/timeline.cjs');
const { converse } = require('../src/assistant.cjs');
const tick = () => new Promise((resolve) => setImmediate(resolve));
test('whole-display sampling checks live foreground before and after capture; excluded pixels cannot enter memory or inference', async () => {
  const ok={handle:'10',app:'editor',title:'课件',pid:17,born:'t1',monitor:'7',monitorPoint:{x:5,y:5},front:true};
  for(const [views,readCount,accepted] of [
    [[{...ok,app:'secret'}],0,0], [[ok,{...ok,title:'输入密码'}],1,0],
    [[ok,{...ok,handle:'20'}],1,0], [[ok,{...ok,monitor:'8'}],1,0],
    [[ok,undefined],1,0], [[ok,{...ok,pid:18,born:'t2'}],1,0], [[ok,ok],1,1],
  ]) {
    let captures=0,archives=0,submissions=0;
    const observer=new ScreenObserver({
      read:(_,signal)=>guardedDisplayFrame({expectedHandle:'10',signal,locked:()=>false,
        foreground:async()=>views.shift(),blockedApps:()=>new Set(['secret']),
        read:async target=>{assert.deepEqual(target.monitorPoint,ok.monitorPoint);captures++;return Buffer.from('fixture');}}),
      sampled:()=>archives++,infer:async()=>submissions++,record:()=>{},failed:()=>{},
    });
    await observer.tick({id:1,handle:'display:5:5',app:'桌面画面'},1000,2,()=>true);
    assert.deepEqual([captures,archives,submissions],[readCount,accepted,accepted]);
  }
});
test('display samples share their screen across focus changes and group by what each image showed', () => {
  const db = new Timeline(':memory:');
  try {
    const recorder = new Recorder(db);
    recorder.setEnabled(true, 1000);
    function focus(app, handle, title, now) {
      return recorder.sample({ app, handle, title, monitorPoint: {x:200,y:200} },
        { now, blockedApps:new Set(['secret']), cloud:true, watchIdle:true, display:true });
    }
    const first = focus('msedge', '1', '期末复习', 1000);
    const game = recorder.beginFrame(1000);
    db.countFrame(game.id,1000);
    assert.equal(focus('看山手帐', '2', '时间足迹', 7000), first);
    const mixed = recorder.beginFrame(7000);
    assert.notEqual(game.id, mixed.id);
    db.countFrame(mixed.id,7000);
    db.saveAnalysis(game.id, {category:'offplan',summary:'游戏覆盖了课件'}, '玩游戏');
    db.saveAnalysis(mixed.id, {category:'unknown',summary:'课件与游戏并排'}, '多项活动');
    assert.equal(focus('secret','3','私密内容',13000),null);
    assert.deepEqual(db.report(0,20000,true).blocks.map(b=>[b.app,b.captured,b.duration]),
      [['多项活动',1,6000],['玩游戏',1,6000]]);
  } finally { db.close(); }
});
test('repeatedly captures the same unchanging window; keeps only the latest pending inference pair', async () => {
  const segment = { handle: '12', app: 'player', captureTitle: 'video' };
  const sampled = [],
    sent = [],
    saved = [];
  let resume;
  const hold = new Promise((resolve) => {
    resume = resolve;
  });
  const observer = new ScreenObserver({
    read: async () => Buffer.from('frame'),
    sampled: (f) => sampled.push(f.at),
    failed: (e) => {
      throw e;
    },
    infer: async (f, p) => {
      sent.push([f.at, p?.at]);
      await hold;
      return f.at;
    },
    record: (_, r) => saved.push(r),
  });
  for (const now of [0, 1000, 2000, 4000, 6000]) await observer.tick(segment, now, 2, () => true);
  assert.deepEqual(sampled, [0, 2000, 4000, 6000]);
  assert.deepEqual(sent, [[0, undefined]]);
  resume();
  await tick();
  assert.deepEqual(sent, [
    [0, undefined],
    [6000, 4000],
  ]);
  assert.deepEqual(saved, [0, 6000]);
  await observer.tick({ ...segment, handle: '99' }, 8000, 2, () => true);
  await tick();
  assert.deepEqual(sent.at(-1), [8000, undefined]);
  assert.equal(intervalSeconds(), 6);
  assert.throws(() => intervalSeconds(1));
});
test('stopping observation discards pending frames and in-flight results', async () => {
  let resume;
  const hold = new Promise((r) => {
    resume = r;
  });
  let recorded = 0;
  const observer = new ScreenObserver({
    read: async () => Buffer.from('image'),
    infer: () => hold,
    record: () => recorded++,
    sampled: () => {},
    failed: () => {},
  });
  const s = { handle: '1', app: 'video', captureTitle: 'film' };
  await observer.tick(s, 0, 2, () => true);
  await observer.tick(s, 2000, 2, () => true);
  observer.reset();
  resume({});
  await tick();
  assert.equal(recorded, 0);
  assert.equal(observer.latest, null);
});
test('passive viewing continues only when enabled and still respects excluded windows', () => {
  const db = new Timeline(':memory:');
  try {
    const r = new Recorder(db);
    r.setEnabled(true, 1);
    const opt = {
      now: 300000,
      idleMs: 240000,
      ownWindow: false,
      blockedApps: new Set(['private']),
      cloud: true,
    };
    const w = { handle: '1', app: 'player', title: '讲座' };
    assert.equal(r.sample(w, opt).handle, undefined);
    assert.equal(r.sample(w, { ...opt, watchIdle: true }).handle, '1');
    assert.equal(r.sample({ ...w, app: 'private' }, { ...opt, watchIdle: true }), null);
  } finally {
    db.close();
  }
});
test('chat receives actual supervision state and recent observations without a manual screenshot or journal', async () => {
  const context = {
    canSendProactiveMessages: true,
    monitoring: true,
    offPlanThresholdMinutes: 2,
    latestSamples: [{ summary: '红球移到右侧' }],
  };
  const result = await converse({
    config: { model: 'test', endpoint: 'https://example.invalid' },
    key: 'fixture',
    now: Date.now(),
    previous: [{ role: 'user', content: '为什么没提醒？' }],
    observation: context,
    signal: new AbortController().signal,
    request: async (_, opts) => {
      const messages = JSON.parse(opts.body).messages;
      assert.ok(!messages[0].content.includes(JSON.stringify(context)));
      assert.deepEqual(JSON.parse(messages[1].content).observation,context);
      assert.equal(typeof messages.at(-1).content, 'string');
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: '{"action":"chat","reply":"当前记录不足以确定原因。"}' } }],
        }),
      };
    },
  });
  assert.match(result.reply, /记录/);
});
