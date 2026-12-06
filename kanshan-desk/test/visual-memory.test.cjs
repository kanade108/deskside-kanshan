const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { VisualMemory } = require('../src/visual-memory.cjs');
const { dayRange } = require('../src/calendar.cjs');
const { converse } = require('../src/assistant.cjs');

test('deleting a day requires a real local date and preserves adjacent archived and temporary frames', () => {
  const memory = new VisualMemory(':memory:');
  try {
    const [from, to] = dayRange('2028-02-29');
    const before = memory.add(from - 1, Buffer.from('before'));
    const inside = memory.add(from, Buffer.from('inside'));
    const after = memory.add(to, Buffer.from('after'));
    memory.keepRecent(from - 1, Buffer.from('previous'));
    memory.keepRecent(from, Buffer.from('today'));
    for (const invalid of [undefined, '', 'bad', '2027-02-29', '2028-02-30'])
      assert.throws(() => memory.erase(...dayRange(invalid)));
    assert.throws(() => memory.erase());
    assert.equal(memory.stats().count, 3);
    memory.erase(from, to);
    assert.ok(memory.frame(before));
    assert.equal(memory.frame(inside), undefined);
    assert.ok(memory.frame(after));
    assert.deepEqual(memory.temporary.map(frame => frame.at), [from - 1]);
    assert.equal(memory.temporaryBytes, Buffer.byteLength('previous'));
  } finally {
    memory.close();
  }
});

function model(inspected, target = -1) {
  return async ({ messages }) => {
    const data = messages.at(-1).content;
    if (!Array.isArray(data)) {
      const { group } = JSON.parse(data);
      return JSON.stringify({ notes: group.slice(0, 2) });
    }
    const prompt = JSON.parse(data[0].text);
    if (!prompt.frames) return JSON.stringify({ reply: '有原图依据。', sources: [target, 123456] });
    assert.equal(data.length, prompt.frames.length + 1);
    const frames = prompt.frames.map(({ id }) => ({ id, detail: id === target ? '短暂出现的换元公式' : '课件' }));
    frames.forEach(row => inspected.add(row.id));
    return JSON.stringify({ frames, evidence: frames.filter(frame => frame.id === target) });
  };
}

test('full memory survives restart and retries an offline batch without losing a frame', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'visual-memory-test-'));
  const file = path.join(dir, 'memory.sqlite');
  const now = Date.now();
  const inspected = new Set();
  let memory = new VisualMemory(file, { request: async () => { throw new Error('offline'); } });
  try {
    for (let i = 0; i < 7; i++) memory.add(now + i, Buffer.from('frame ' + i));
    await memory.backlog(now + 30001, {});
    assert.equal(memory.stats().pending, 7);
    assert.match(memory.error, /offline/);
    memory.close();
    memory = new VisualMemory(file, { request: model(inspected) });
    for (let i = 0; i < 2; i++) await memory.backlog(now + 31000, {}, true);
    assert.equal(memory.stats().pending, 0);
    assert.equal(inspected.size, 7);
    assert.equal(memory.frame(1).image.toString(), 'frame 0');
    memory.erase(now, now + 4);
    assert.equal(memory.stats().count, 3);
    assert.equal(memory.frame(1), undefined);
  } finally {
    memory.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('light-mode recovery indexes just the locally retained representatives', async () => {
  const seen=new Set();
  const db=new VisualMemory(':memory:',{request:model(seen)});
  try {
    db.add(9000,Buffer.from('full'));
    const light=db.add(10000,Buffer.from('light'),'',true);
    db.add(11000,Buffer.from('full next'));
    await db.backlog(60000,{},true,true);
    assert.deepEqual([...seen],[light]);
    assert.equal(db.stats().pending,2);
    assert.equal(db.recent(60000)[0].summary,'课件');
  } finally {db.close();}
});

test('whole-range review covers a thousand frames and returns only real evidence links', async () => {
  const inspected = new Set();
  const target = 337;
  const memory = new VisualMemory(':memory:', { request: model(inspected, target) });
  try {
    for (let i = 0; i < 1000; i++) memory.add(i * 6000, Buffer.from('each original'), i+1 === target ? '换元公式' : '课件');
    const opts = { from: 0, to: 6000000, hint: '换元公式', question: '解释刚才的换元',
      options: { signal: new AbortController().signal } };
    const lookup = await memory.recall({ ...opts, full: false });
    assert.deepEqual(lookup.sources, [{ id: target, at: (target - 1) * 6000 }]);
    assert.equal(lookup.imageCount, 0);
    inspected.clear();
    const review = await memory.recall({ ...opts, full: true });
    assert.equal(inspected.size, 1000);
    assert.equal(review.imageCount,1000);
    assert.deepEqual(review.sources, lookup.sources);
  } finally { memory.close(); }
});

test('chat can request historical screenshots from an ordinary question without a manual attachment', async () => {
  const now = Date.now();
  const result = await converse({ config: { endpoint: 'https://example.invalid', model: 'test' }, key: 'test',
    recallAvailable: true, signal: new AbortController().signal, now,
    previous: [{ role: 'user', content: '刚才那道积分题最后一步是怎么做的？' }],
    request: async () => ({ ok: true, json: async () => ({ choices: [{ message: {
      content: '{"action":"recall_screen","hint":"积分题","minutes":15,"full":false}',
    } }] }) }),
  });
  assert.deepEqual(result.recall, { mode:'detail', from: now - 900000, to: now, hint: '积分题', full: false });
});

test('moment, overview and explicit original requests use the right evidence across recording modes', async () => {
  const now = Date.now(), target = now - 300000, calls = [];
  const memory = new VisualMemory(':memory:', {request:async ({messages}) => {
    const content = messages.at(-1).content;
    calls.push({images:content.length-1, data:JSON.parse(content[0].text)});
    return JSON.stringify({reply:'依据足迹回答。',sources:[]});
  }});
  try {
    for (let i=0;i<181;i++) memory.add(now-i*6000, Buffer.from('screen'), '学习');
    const opts = {question:'之前做了什么',options:{signal:new AbortController().signal}};
    const response = await converse({now, recallAvailable:true, config:{endpoint:'https://example.invalid/',model:'test'},
      previous:[{role:'user',content:'五分钟前我在做什么'}], signal:new AbortController().signal,
      request:async()=>({ok:true,json:async()=>({choices:[{message:{content:'{"action":"recall_screen","mode":"moment","agoMinutes":5}'}}]})})});
    const answer = await memory.recall({...response.recall,...opts});
    assert.equal(calls[0].images,0);
    assert.equal(answer.basis,'text');
    assert.ok(calls[0].data.notes.captions.some(c => c.id === 51));
    assert.equal(response.recall.moment,target);
    await memory.recall({...opts,mode:'overview',from:now-1080000,to:now,activity:{recordedSeconds:840,unrecordedSeconds:240}});
    assert.equal(calls[1].images,0);
    assert.equal(calls[1].data.notes.activity.unrecordedSeconds,240);
    assert.equal(calls.length,2);
    memory.keepRecent(now-500,Buffer.from('volatile'));
    const original = await memory.recall({...opts,mode:'moment',moment:now,from:now-30000,to:now,requireImages:true});
    assert.equal(calls[2].images,3);
    assert.deepEqual(calls[2].data.imageFrames.map(f=>f.id),[2,500-now,1]);
    assert.equal(original.imageCount,3);
    assert.equal(original.basis,'images');
    assert.deepEqual(original.sources,[]);
    const temporaryOnly = await memory.recall({...opts,mode:'moment',moment:now,from:now-30000,to:now,requireImages:true,
      allowImages:false,useRecent:true});
    assert.equal(temporaryOnly.imageCount,1);
    assert.equal(calls[3].data.imageFrames[0].id,500-now);
    memory.expireRecent(now+600001);
    assert.equal(memory.temporary.length,0);
  } finally {memory.close();}
});

test('an old detail with different wording selects evidence by text before opening any original', async () => {
  const seen = [];
  const memory = new VisualMemory(':memory:',{request:async ({messages}) => {
    const body = messages.at(-1).content;
    if (body.length === 1) {
      const candidates = JSON.parse(body[0].text).notes.captions;
      seen.push('text');
      return JSON.stringify({needImages:true,frameIds:[candidates.find(c=>c.detail === '速度随时间变化的直线').id,123456]});
    }
    seen.push(body.length-1);
    return JSON.stringify({reply:'找到了那页。',sources:[2,123456]});
  }});
  try {
    memory.add(1,Buffer.alloc(4),'开场');
    memory.add(6000,Buffer.alloc(4),'速度随时间变化的直线');
    memory.add(1800000,Buffer.alloc(4),'结束');
    const result = await memory.recall({from:0,to:3600000,mode:'detail',question:'之前那条斜线的含义',hint:'斜率',
      options:{signal:new AbortController().signal}});
    assert.deepEqual(seen,['text',1]);
    assert.equal(result.imageCount,1);
    assert.deepEqual(result.sources,[{id:2,at:6000}]);
  } finally {memory.close();}
});

test('unavailable evidence makes no request; the UI count follows successful image submissions only', async () => {
  const now = Date.now();
  const submissions = [];
  const memory = new VisualMemory(':memory:',{request:async ({messages})=>{
    const count = messages.at(-1).content.length-1;
    submissions.push(count);
    if (count > 1) throw new Error('HTTP 413');
    return JSON.stringify({reply:'书页上写着导数。',sources:[]});
  }});
  const input = {from:now-60000,to:now,moment:now-1000,mode:'moment',question:'请读原图',options:{signal:new AbortController().signal}};
  try {
    const none = await memory.recall(input);
    assert.equal(none.basis,'none');
    assert.deepEqual(submissions,[]);
    await memory.recall({...input,requireImages:true,activity:{recordedSeconds:10}});
    assert.deepEqual(submissions,[]);
    for (let i=1;i<=3;i++) memory.add(now-i*1000,Buffer.from('x'),'文档');
    const answer = await memory.recall({...input,requireImages:true});
    assert.deepEqual(submissions,[3,1]);
    assert.equal(answer.imageCount,1);
  } finally {memory.close();}
});

test('a deep review includes retained RAM and archived images while only permanent sources are linked', async () => {
  const now = Date.now(), inspected = new Set();
  const memory = new VisualMemory(':memory:', {request:model(inspected,1)});
  try {
    memory.add(now-5000,Buffer.from('archived'),'课件');
    memory.keepRecent(now,Buffer.from('temporary'));
    const result = await memory.recall({from:now-6000,to:now,full:true,question:'逐帧核对',options:{signal:new AbortController().signal}});
    assert.equal(result.imageCount,2);
    assert.deepEqual([...inspected],[1,-now]);
    assert.deepEqual(result.sources,[{id:1,at:now-5000}]);
  } finally {memory.close();}
});
