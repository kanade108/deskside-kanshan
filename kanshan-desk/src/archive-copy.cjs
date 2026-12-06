const {DatabaseSync} = require('node:sqlite');
const {Worker,isMainThread,workerData} = require('node:worker_threads');
const fs = require('node:fs');

// The caller owns the destination and holds a write lock on the source.
// Use separate connections here so stats and replay stay available on the UI thread.
function copyAndVerify(source,destination) {
  const original = new DatabaseSync(source,{readOnly:true});
  let copied;
  try {
    original.prepare('VACUUM INTO ?').run(destination);
    copied = new DatabaseSync(destination,{readOnly:true});
    const inventory = 'SELECT count(*) AS frames,max(id) AS lastId,total(length(image)) AS bytes FROM visual_frame';
    const before = original.prepare(inventory).get(), after = copied.prepare(inventory).get();
    if (copied.prepare('PRAGMA quick_check').get().quick_check !== 'ok' ||
        before.frames !== after.frames || before.lastId !== after.lastId || before.bytes !== after.bytes)
      throw new Error('截图档案完整性校验失败。');
  } finally {
    copied?.close();
    original.close();
  }
  const fd = fs.openSync(destination,'r+');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

if (!isMainThread && workerData?.operation === 'copy-archive')
  copyAndVerify(workerData.source,workerData.destination);

function copyArchive(source,destination) {
  return new Promise((resolve,reject)=>{
    const worker = new Worker(__filename,{workerData:{operation:'copy-archive',source,destination}});
    worker.once('error',reject);
    worker.once('exit',code=>code === 0 ? resolve() : reject(new Error('迁移截图档案时后台进程已中断。')));
  });
}

module.exports = {copyArchive};
