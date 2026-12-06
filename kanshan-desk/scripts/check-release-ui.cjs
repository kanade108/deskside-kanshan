const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const desktop = fs.readFileSync(path.join(__dirname, '../ui/index.html'), 'utf8');
const web = fs.readFileSync(path.join(__dirname, '../../kanshan-showcase/index.html'), 'utf8');
const {version} = require('../package.json');

function sidebar(html) {
  const nav = html.match(/<nav aria-label="手帐目录">([\s\S]*?)<\/nav>/);
  assert.ok(nav, '缺少手帐目录');
  return [...nav[1].matchAll(/<(a|button)\b([^>]*\bdata-route="([^"]+)"[^>]*)>([\s\S]*?)<\/\1>/g)]
    .map(([, ,attributes,route,content]) => {
      const label=attributes.match(/\baria-label="([^"]+)"/)?.[1] ??
        content.replace(/<i>[^<]*<\/i>/g,'').replace(/<[^>]+>/g,'').trim();
      assert.ok(label,'导航缺少可读名称 '+route);
      return {route,label};
    });
}

const pages = sidebar(desktop);
assert.ok(pages.length > 0, '目录没有页面');
assert.deepEqual(sidebar(web).map(page=>page.label), pages.map(page=>page.label), '两端的导航名称或顺序不同');
for (const {route} of pages) assert.ok(desktop.includes('<section id="'+route+'"'), '桌面版缺少页面 '+route);
assert.ok(web.includes('id="editionInfo">'+version+'<'), '网页版本与桌面发行版本不同');
const download = 'https://github.com/kanade108/deskside-kanshan/releases/download/v'+version+'/KanshanDesk-'+version+'-Windows-x64.zip';
assert.ok(web.includes('href="'+download+'"'), '网页须指向同版本的 GitHub Windows 发行包');
console.log(version+' · '+pages.map(page=>page.label).join(' / '));
