const fs = require('node:fs');
const path = require('node:path');
const historicalGroups = new Set(['图片', '文档', '影音', '压缩包']);
function stat(p) {
  try {
    return fs.lstatSync(p, { bigint: true });
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}
function fingerprint(st) {
  return [st.dev, st.ino, st.size, st.mtimeNs].map(String).join('/');
}
function history(db) {
  return db.prepare(`SELECT substr(key,7) AS id, json_extract(value,'$.root') AS folder FROM settings
    WHERE key GLOB 'files:*' AND json_valid(value)
      AND json_extract(value,'$.state') IN ('done','undoing','partial','applying')
      AND EXISTS (SELECT 1 FROM json_each(settings.value,'$.items') items
        WHERE json_extract(items.value,'$.moved') OR json_extract(items.value,'$.inFlight'))
    ORDER BY rowid DESC`).all();
}
// A hard link reserves the new name atomically; existing files are never overwritten.
// If interrupted between linking and unlinking, the journal can reconcile both names.
function undo(job, persist) {
  if (fs.realpathSync(job.root) !== job.root) throw new Error('目录位置已变更。');
  if (!['done', 'undoing', 'partial', 'applying'].includes(job.state)) throw new Error('当前没有可撤回的文件。');
  job.state = 'undoing';
  persist(job);
  let count = 0,
    skipped = 0;
  for (const item of job.items) {
    if (!item.moved && !item.inFlight) continue;
    try {
      if (!historicalGroups.has(item.group) || !item.name || path.basename(item.name) !== item.name ||
          item.name === '.' || item.name === '..') throw new Error();
      const directory = path.join(job.root, item.group);
      const src = path.join(directory, item.name), dst = path.join(job.root, item.name);
      const parent = stat(directory);
      if (!parent?.isDirectory() || parent.isSymbolicLink()) throw new Error();
      const from = stat(src),
        to = stat(dst);
      if (to && (!item.inFlight || !to.isFile() || fingerprint(to) !== item.fingerprint)) throw new Error();
      if (from && (!from.isFile() || fingerprint(from) !== item.fingerprint)) throw new Error();
      if (!from && !to) throw new Error();
      if (!to) {
        item.inFlight = true;
        persist(job);
        fs.linkSync(src, dst);
      }
      if (from) fs.unlinkSync(src);
      item.moved = false;
      item.inFlight = false;
      count++;
      persist(job);
    } catch {
      skipped++;
    }
  }
  job.state = job.items.some((i) => i.moved || i.inFlight) ? 'partial' : 'undone';
  persist(job);
  return { count, skipped };
}
module.exports = { history, undo };
