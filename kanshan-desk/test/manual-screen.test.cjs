const test = require('node:test');
const assert = require('node:assert/strict');
const {capture} = require('../src/manual-screen.cjs');

const target = {pid:12, handle:'47', app:'editor', title:'项目终端', monitorPoint:{x:960,y:540}};
function fixture(targets, extra) {
  let reads = 0;
  const options = {signal:new AbortController().signal, scope:'display', blockedApps:new Set(['private']), locked:() => false,
    foreground: async () => targets.shift(), read: async () => { reads++; return Buffer.from('test'); }, ...extra};
  return {run:() => capture(options), reads:() => reads};
}
test('manual capture checks the target before and after a one-off read for both scopes', async () => {
  for (const scope of ['window','display']) {
    const targets = [target,target];
    const f = fixture(targets,{scope, read:async (actual, kind) => {
      assert.equal(actual.captureTitle,target.title);
      assert.equal(kind,scope);
      return Buffer.from('test');
    }});
    assert.equal(await f.run(),'data:image/jpeg;base64,dGVzdA==');
    assert.equal(targets.length,0);
  }
});
test('manual capture leaves excluded windows alone and drops pixels on a foreground change or lock', async () => {
  for (const bad of [{...target, app:'private'},{...target, title:'InPrivate'},{...target, app:'1password'},null]) {
    const f = fixture([bad]);
    await assert.rejects(f.run(),/不可读取/);
    assert.equal(f.reads(),0);
  }
  for (const bad of [{...target,title:'another page'},{...target,app:'private'},{...target,monitorPoint:{x:42,y:55}}]) {
    const f = fixture([target,bad]);
    await assert.rejects(f.run(),/切换|不可读取/);
    assert.equal(f.reads(),1);
  }
  const locked = fixture([target],{locked:()=>true});
  await assert.rejects(locked.run(),/解锁/);
  assert.equal(locked.reads(),0);
});
