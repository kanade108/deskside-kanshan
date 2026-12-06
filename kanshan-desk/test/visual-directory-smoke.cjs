const assert = require('node:assert/strict');
const {mkdtempSync} = require('node:fs');
const path = require('node:path');

module.exports = async function verifyVisualDirectory({mainWindow, js, waitForDom}) {
  const {dialog, app} = require('electron');
  const originalPicker = dialog.showOpenDialog;
  const run = code => js(mainWindow, code);
  const folder = "document.getElementById('visualDirectory')";
  const change = "document.getElementById('chooseVisualDirectory')";
  const reset = "document.getElementById('resetVisualDirectory')";
  const status = "document.getElementById('visualDirectoryStatus')";
  const blocked = "document.getElementById('blocked')";
  const draft = await run(blocked + '.value');
  const original = await run(folder + '.textContent');
  assert.ok(path.isAbsolute(original));
  assert.ok(await run(reset + '.hidden'));
  assert.equal(await run("document.getElementById('memoryMode').value"), 'time');

  try {
    await run(blocked + ".value = '未保存的草稿'");
    await run(change + '.click()');
    await waitForDom(mainWindow, status + ".textContent === '已取消。'");
    assert.equal(await run(folder + '.textContent'), original);
    const destination = mkdtempSync(path.join(app.getPath('userData'), '截图库-'));
    let finishPicking;
    const selection = new Promise(resolve => { finishPicking = resolve; });
    dialog.showOpenDialog = () => selection;
    await run(change + '.click()');
    assert.ok(await run(change + '.disabled'));
    await waitForDom(mainWindow, status + ".textContent === '正在更改保存位置…'");
    finishPicking({canceled:false, filePaths:[destination]});
    await waitForDom(mainWindow, '!' + reset + '.hidden && !' + change + '.disabled');
    const selected = await run(folder + '.textContent');
    assert.ok(path.isAbsolute(selected));
    const relative = path.relative(destination, selected);
    assert.ok(!path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..', selected);
    dialog.showOpenDialog = async () => ({canceled:false, filePaths:[selected]});
    await run(change + '.click()');
    await waitForDom(mainWindow, status + ".textContent === '已使用此位置。'");
    assert.equal(await run(folder + '.textContent'), selected);
    await run(reset + '.click()');
    await waitForDom(mainWindow, reset + '.hidden && !' + change + '.disabled');
    assert.equal(await run(folder + '.textContent'), original);
    assert.equal(await run(blocked + '.value'), '未保存的草稿');
  } finally {
    dialog.showOpenDialog = originalPicker;
    await run(blocked + '.value = ' + JSON.stringify(draft));
  }
};
