const test = require('node:test');
const assert = require('node:assert/strict');
const { Timeline } = require('../src/timeline.cjs');
const { ActivityReviewer } = require('../src/activity-review.cjs');

function fixture(t, count, review) {
  const db = new Timeline(':memory:');
  t.after(() => db.close());
  const insert = db.db.prepare(`INSERT INTO activity(started,ended,app,title,source,category,summary,activity_code)
    VALUES(?,?,'桌面画面','','vision','unknown',?,'unknown')`);
  for (let i = 1; i <= count; i++) insert.run(i * 1000, (i + 1) * 1000, '画面显示课堂投影的第 ' + i + ' 页。');
  const worker = new ActivityReviewer(db, () => ({}), () => {}, review);
  worker.reset(0);
  return { db, worker };
}

const classify = rows => rows.map(row => ({ id: row.id, activityCode: row.id === 1 ? 'unknown' : 'study_other' }));

test('concurrent date reviews share model requests, drain all batches and remember inconclusive results', async t => {
  const calls = [];
  const {worker} = fixture(t, 34, async ({rows}) => { calls.push(rows.length); return classify(rows); });
  const first = worker.day(0, 60000);
  const second = worker.day(0, 60000);
  const expected = { reviewed:34, classified:33 };
  assert.deepEqual(await Promise.all([first, second]), [expected, expected]);
  assert.deepEqual(calls, [16, 16, 2]);
  assert.deepEqual(await worker.day(0, 60000), { reviewed:0, classified:0 });
  assert.equal(calls.length, 3);
});

test('a reply received after settings change cannot write to the timeline', async t => {
  let finish;
  const {db, worker} = fixture(t, 2, ({rows}) => new Promise(resolve => { finish = () => resolve(classify(rows)); }));
  const pending = worker.day(0, 60000);
  worker.reset(60000);
  finish();
  await assert.rejects(pending, /复判已停止/);
  assert.equal(db.activityReviewCandidates(0, 60000).length, 2);
});

test('live review backs off on a provider failure and retries the pending evidence', async t => {
  let calls = 0;
  const {db, worker} = fixture(t, 2, async ({rows}) => {
    if (++calls === 1) throw new Error('测试服务暂不可用');
    return classify(rows);
  });
  const grant = {enabled:true,from:0,timerFrom:0};
  worker.poll(10000,grant);
  await assert.rejects(worker.job.promise, /暂不可用/);
  worker.poll(69999,grant);
  assert.equal(calls, 1);
  worker.poll(70000,grant);
  assert.deepEqual(await worker.job.promise, { reviewed:1, classified:0 });
  worker.poll(73000,grant);
  assert.deepEqual(await worker.job.promise, { reviewed:1, classified:1 });
  assert.equal(worker.error, '');
  assert.equal(db.activityReviewCandidates(0, 60000).length, 0);
});

test('cancelling a lone recall aborts the current batch and never dispatches the remaining batches', async t => {
  const controller = new AbortController();
  let requests = 0, received;
  const {db,worker} = fixture(t,34,({signal})=>{
    requests++;
    received = signal;
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
  });
  const recall = worker.day(0,60000,controller.signal);
  controller.abort();
  await assert.rejects(recall,{name:'AbortError'});
  assert.equal(received.aborted,true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(worker.job,null);
  assert.equal(requests,1);
  assert.equal(db.activityReviewCandidates(0,60000,100).length,34);
});

test('a manual review sharing the recall range keeps its worker when the chat cancels', async t => {
  const controller = new AbortController();
  const pending = Promise.withResolvers();
  let requests = 0;
  const {worker} = fixture(t,18,async ({rows})=>{
    if (++requests === 1) await pending.promise;
    return classify(rows);
  });
  const recall = worker.day(0,60000,controller.signal);
  const manual = worker.day(0,60000);
  controller.abort();
  await assert.rejects(recall,{name:'AbortError'});
  assert.equal(worker.job.controller.signal.aborted,false);
  pending.resolve();
  assert.deepEqual(await manual,{reviewed:18,classified:17});
  assert.equal(requests,2);
});

test('a cancelled recall waiting behind another range never starts or interrupts that review', async t => {
  const controller = new AbortController();
  const pending = Promise.withResolvers();
  let requests = 0;
  const {worker} = fixture(t,4,async ({rows})=>{
    requests++;
    await pending.promise;
    return classify(rows);
  });
  const manual = worker.day(0,2500);
  const recall = worker.day(3000,60000,controller.signal);
  controller.abort();
  await assert.rejects(recall,{name:'AbortError'});
  assert.equal(worker.job.controller.signal.aborted,false);
  pending.resolve();
  assert.deepEqual(await manual,{reviewed:2,classified:1});
  assert.equal(requests,1);
});

test('background drains retained vision and authorized timer evidence and never inherits consent from a view', async t => {
  const sent = [];
  const {worker,db} = fixture(t,0,async ({rows}) => { sent.push(rows.map(r=>r.id)); return classify(rows); });
  const insert = db.db.prepare(`INSERT INTO activity(started,ended,source,app,title,summary,activity_code,category)
    VALUES(?,?,?,'msedge','一次有意义的访谈','画面显示一本书','unknown','unknown')`);
  insert.run(1000,2000,'vision');
  insert.run(2000,4500,'local'); // straddles the new timer permission
  insert.run(4000,5000,'local');
  insert.run(10000,11000,'vision');
  insert.run(11000,12000,'local');
  worker.prioritize(10000,13000);
  worker.poll(20000);
  worker.poll(20000,{enabled:true,from:0}); // fail closed without a timer scope
  assert.equal(sent.length,0);
  const policy = {enabled:true,from:0,timerFrom:4000,range:[1000,5500]};
  worker.poll(20000,policy);
  assert.deepEqual(await worker.job.promise,{reviewed:2,classified:1});
  assert.deepEqual(sent,[[1,3]]);
  worker.poll(23000,{...policy,range:null});
  assert.deepEqual(await worker.job.promise,{reviewed:2,classified:2});
  worker.poll(26000,{...policy,range:null});
  assert.deepEqual(await worker.job.promise,{reviewed:0,classified:0});
  assert.deepEqual(sent,[[1,3],[4,5]]);
  assert.deepEqual(await worker.day(0,5000),{reviewed:1,classified:1});
  assert.deepEqual(sent.at(-1),[2]);
});

test('preferred dates lead, with old backlog still progressing; disabling eligibility cancels writeback', async t => {
  const sent = [];
  const {worker,db} = fixture(t,45,async ({rows}) => { sent.push(rows.map(r=>r.id)); return classify(rows); });
  const policy = {enabled:true,from:0,timerFrom:0};
  worker.prioritize(30000,60000);
  worker.poll(60000,policy);
  assert.deepEqual(await worker.job.promise,{reviewed:16,classified:16});
  assert.equal(sent[0][0],30);
  worker.prioritize(30000,60000);
  worker.poll(63000,policy);
  assert.deepEqual(await worker.job.promise,{reviewed:16,classified:15});
  assert.equal(sent[1][0],1);
  const paused = Promise.withResolvers();
  worker.review = async ({rows,signal}) => { await paused.promise; assert.ok(signal.aborted); return classify(rows); };
  worker.poll(66000,policy);
  const pending = worker.job.promise;
  worker.poll(66010,{enabled:false});
  paused.resolve();
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(db.activityReviewCandidates(0,60000,100).length,13);
  worker.poll(100000,{enabled:false});
  assert.equal(worker.job,null);
});

test('one poison record cannot block other batches or its previously batched neighbors', async t => {
  const attempts = new Map();
  const {db,worker} = fixture(t,18,async ({rows}) => {
    for (const row of rows) attempts.set(row.id,(attempts.get(row.id) || 0)+1);
    if (rows.some(row=>row.id===1)) throw new Error('bad record');
    return classify(rows);
  });
  const grant = {enabled:true,from:0,timerFrom:0};
  async function tick(now) {
    worker.poll(now,grant);
    await worker.job?.promise.catch(()=>{});
  }
  await tick(100000);
  // Next dispatch drains the untried siblings before revisiting the failed batch.
  await tick(160000);
  assert.deepEqual(db.db.prepare('SELECT id FROM activity WHERE review_status=1 ORDER BY id').all().map(r=>r.id),[17,18]);
  for (let now=163000; now<=460000; now+=3000) await tick(now);
  assert.deepEqual(db.activityReviewCandidates(0,60000,100).map(r=>r.id),[1]);
  assert.ok(attempts.get(1)<6);
  for (let id=2; id<=16; id++) assert.equal(attempts.get(id),2);
});
