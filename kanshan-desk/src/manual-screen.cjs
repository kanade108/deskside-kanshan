const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { allowedWindow } = require('./recorder.cjs');

const run = promisify(execFile);
const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
const foregroundScript = readFileSync(path.join(__dirname, 'foreground.ps1'), 'utf8');

async function currentForeground(signal) {
  const command = '& {\n' + foregroundScript + '\n} -Once -BehindProcess ' + process.pid;
  const {stdout} = await run(executable, ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(command, 'utf16le').toString('base64')], {signal, windowsHide:true, timeout:8000, maxBuffer:65536});
  return JSON.parse(stdout.trim());
}

// The same one-off read is available whether background recording is on or off.
// Check the foreground again before returning pixels to the caller.
async function capture({scope, signal, blockedApps, locked, foreground, read}) {
  async function target() {
    signal.throwIfAborted();
    if (locked()) throw new Error('请先解锁桌面。');
    const window = await foreground(signal);
    signal.throwIfAborted();
    const excluded = typeof blockedApps === 'function' ? blockedApps() : blockedApps;
    if (locked() || !allowedWindow(window, excluded))
      throw new Error('当前画面不可读取，目标窗口可能在忽略范围内。');
    return window;
  }
  const before = await target();
  const image = await read({...before, captureTitle:before.title || ''}, scope, signal);
  const after = await target();
  if (before.handle !== after.handle || before.title !== after.title || before.pid !== after.pid ||
      before.monitorPoint?.x !== after.monitorPoint?.x || before.monitorPoint?.y !== after.monitorPoint?.y)
    throw new Error('取图时页面发生了切换，请在目标页面再试一次。');
  return 'data:image/jpeg;base64,' + image.toString('base64');
}

function readTarget(target, scope, privacy, {runtime, quality = 'source'} = {}) {
  const {windowImage, displayImage} = require('./window-image.cjs');
  return scope === 'window' ? windowImage(target, {quality, runtime}) :
    displayImage(target, {highResolution:true, quality, privacy, runtime});
}

module.exports = { capture, currentForeground, readTarget };
