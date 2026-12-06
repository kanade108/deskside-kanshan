const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {webFiles, download} = require('./build-web.cjs');
const ui = path.resolve(__dirname, '../ui');
const files = webFiles();
const body = html => html.slice(html.indexOf('<body>'));
for (const name of ['index.html','quick.html','pet.html']) {
  const key = name === 'index.html' ? name : 'ui/' + name;
  const native = fs.readFileSync(path.join(ui, name), 'utf8');
  const exported = files.get(key).content;
  const adapted = body(exported).replace(/<small id="editionInfo">网页版<\/small><a class="textbtn web-download"[^>]+>[^<]*<\/a>/,
    '<small id="editionInfo">Windows 桌面版</small>');
  assert.equal(adapted, body(native), key + ' 必须复用桌面版的页面内容');
  for (const match of native.matchAll(/(?:src|href)="([\w.-]+\.(?:js|css|png))"/g))
    assert.equal(files.get('ui/' + match[1])?.file, path.join(ui, match[1]), '需要桌面版原文件 ' + match[1]);
  assert.ok(exported.includes('browser-bridge.js') && exported.indexOf('browser-bridge.js') < exported.indexOf('sprite.js'));
}
assert.ok(files.get('index.html').content.includes('href="' + download + '"'));
for (const [name, asset] of files) {
  if (asset.file) assert.ok(fs.statSync(asset.file).isFile(), name);
  if (name.endsWith('.js')) new vm.Script(asset.content ?? fs.readFileSync(asset.file,'utf8'), {filename:name});
}
const context = {window:{}};
vm.runInNewContext(files.get('web/web-intent.js').content, context);
assert.equal(typeof context.window.KIntent.appointment, 'function');
assert.equal(typeof context.window.KIntent.scheduleTime, 'function');
console.log('手帐、快捷聊天和桌宠使用桌面原版页面、脚本及样式，共 ' + files.size + ' 项网页资源。');
