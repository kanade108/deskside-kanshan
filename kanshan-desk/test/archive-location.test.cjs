const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {DatabaseSync} = require('node:sqlite');
const {VisualMemory} = require('../src/visual-memory.cjs');

function locations(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'ks-archive-location-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  return ['原目录','新目录'].map(name=>{
    const folder = path.join(directory,name);
    fs.mkdirSync(folder);
    return path.join(folder,'visual-memory.sqlite');
  });
}

test('moving a WAL archive preserves encrypted rows, replay IDs, indexes and temporary frames',async t=>{
  const [original,destination] = locations(t);
  const codec = {
    seal:bytes=>Buffer.concat([Buffer.from('sealed:'),bytes]),
    unseal:bytes=>bytes.subarray(7),
  };
  let memory = new VisualMemory(original,codec);
  try {
    memory.db.exec('PRAGMA wal_autocheckpoint=0');
    const id = memory.add(100,Buffer.from('fixture'),'',true);
    const deleted = memory.add(200,Buffer.from('discard'));
    memory.db.prepare('DELETE FROM visual_frame WHERE id=?').run(deleted);
    memory.db.prepare('UPDATE visual_frame SET retry_at=450 WHERE id=?').run(id);
    memory.keepRecent(Date.now(),Buffer.from('temporary'));
    let committed = false;
    const archiveId = memory.archiveId;
    const relocating = memory.moveToFile(destination,()=>{
      assert.ok(fs.existsSync(original));
      assert.ok(fs.existsSync(destination));
      committed = true;
    });
    assert.equal(memory.moving,true);
    assert.equal(memory.stats().count,1);
    await assert.rejects(memory.moveToFile(destination,()=>assert.fail()),/正忙/);
    assert.deepEqual(await relocating,{moved:true});
    assert.equal(committed,true);
    assert.equal(memory.currentFile,fs.realpathSync(destination));
    assert.equal(memory.temporary[0].image.toString(),'temporary');
    for (const suffix of ['','-wal','-shm','-journal']) assert.equal(fs.existsSync(original+suffix),false);
    const copied = memory.db.prepare('SELECT image,representative,retry_at FROM visual_frame WHERE id=?').get(id);
    assert.equal(Buffer.from(copied.image).toString(),'sealed:fixture');
    assert.equal(copied.representative,1);
    assert.equal(copied.retry_at,450);
    memory.close();
    memory = new VisualMemory(destination,{...codec,existingOnly:true,expectedArchiveId:archiveId});
    assert.equal(memory.archiveId,archiveId);
    assert.equal(memory.frame(id).image.toString(),'fixture');
    assert.ok(memory.add(300,Buffer.from('next'))>deleted);
    assert.deepEqual(await memory.moveToFile(original,()=>{}),{moved:true});
    assert.equal(memory.stats().count,2);
  } finally {memory.close();}
});

test('failed settings commit and occupied destination preserve the current archive',async t=>{
  const [original,destination] = locations(t);
  const memory = new VisualMemory(original);
  try {
    const id = memory.add(1,Buffer.from('fixture'));
    await assert.rejects(memory.moveToFile(destination,()=>{throw new Error('preferences unavailable');}),/preferences unavailable/);
    assert.equal(memory.frame(id).image.toString(),'fixture');
    assert.equal(memory.currentFile,fs.realpathSync(original));
    assert.deepEqual(fs.readdirSync(path.dirname(destination)),[]);
    const journal = destination+'-wal';
    fs.writeFileSync(journal,'unrelated WAL');
    await assert.rejects(memory.moveToFile(destination,()=>assert.fail()),/同名/);
    assert.equal(fs.readFileSync(journal,'utf8'),'unrelated WAL');
    fs.unlinkSync(journal);
    fs.writeFileSync(destination,'unrelated data');
    await assert.rejects(memory.moveToFile(destination,()=>assert.fail()),/同名/);
    assert.equal(fs.readFileSync(destination,'utf8'),'unrelated data');
    assert.equal(memory.stats().count,1);
  } finally {memory.close();}
});

test('configured archive must exist and contain the archive schema before it is opened for use',t=>{
  const [missing,unrelated] = locations(t);
  assert.throws(()=>new VisualMemory(missing,{existingOnly:true}));
  assert.equal(fs.existsSync(missing),false);
  const db = new DatabaseSync(unrelated);
  db.exec('CREATE TABLE note(title TEXT)');db.close();
  assert.throws(()=>new VisualMemory(unrelated,{existingOnly:true}),/有效的看山截图档案/);
  const check = new DatabaseSync(unrelated,{readOnly:true});
  try {assert.deepEqual(check.prepare('SELECT name FROM sqlite_schema').all().map(row=>row.name),['note']);}
  finally {check.close();}
  const own = new VisualMemory(missing);
  const id = own.archiveId;
  own.close();
  assert.throws(()=>new VisualMemory(missing,{existingOnly:true,expectedArchiveId:'other'}),/不匹配/);
  const reopened = new VisualMemory(missing,{existingOnly:true,expectedArchiveId:id});
  reopened.close();
});

test('a concurrent writer blocks the move, and a reader keeps its old snapshot after a successful move',async t=>{
  const [source,destination] = locations(t);
  const memory = new VisualMemory(source), peer = new DatabaseSync(source);
  try {
    memory.add(10,Buffer.from('original'));
    peer.exec('BEGIN IMMEDIATE');
    await assert.rejects(memory.moveToFile(destination,()=>assert.fail()),/locked|busy/i);
    assert.deepEqual(fs.readdirSync(path.dirname(destination)),[]);
    peer.exec('ROLLBACK; BEGIN');
    assert.equal(peer.prepare('SELECT count(*) AS n FROM visual_frame').get().n,1);
    const result = await memory.moveToFile(destination,()=>{});
    assert.equal(result.moved,true);
    assert.match(result.warning,/旧副本/);
    memory.add(20,Buffer.from('new'));
    assert.equal(peer.prepare('SELECT count(*) AS n FROM visual_frame').get().n,1);
    assert.equal(memory.stats().count,2);
    assert.ok(fs.existsSync(source));
  } finally {peer.close();memory.close();}
});
