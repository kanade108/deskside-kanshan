const { lstat, readFile } = require('node:fs/promises');
const path = require('node:path');

// A skin is a local folder of still or animated images, named after pet states.
async function loadSkin(folder) {
  const poses = {};
  let total = 0;
  for (const state of ['idle', 'lifted', 'thinking', 'happy', 'curious', 'sleep', 'feed']) {
    for (const ext of ['webp', 'png']) {
      const file = path.join(folder, state + '.' + ext);
      let stat;
      try { stat = await lstat(file); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      if (!stat.isFile() || stat.size > 12 * 1024 * 1024 || (total += stat.size) > 32 * 1024 * 1024)
        throw new Error('动作文件须为普通图片，每张不超过 12 MB，整套不超过 32 MB。');
      const data = await readFile(file);
      const valid = ext === 'webp' ? data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP' :
        data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
      if (!valid) throw new Error(path.basename(file) + ' 的图片格式无法读取。');
      poses[state] = 'data:image/' + ext + ';base64,' + data.toString('base64');
      break;
    }
  }
  if (!poses.idle) throw new Error('角色目录需要一张 idle.webp 或 idle.png。');
  return poses;
}
module.exports = { loadSkin };
