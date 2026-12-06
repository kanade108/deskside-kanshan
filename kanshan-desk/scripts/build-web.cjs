// The browser distribution uses the Electron renderer files verbatim. Only the
// three host documents receive a browser bridge and a browser-specific CSP.
const fs = require('node:fs');
const path = require('node:path');
const desk = path.resolve(__dirname, '..');
const web = path.resolve(desk, '../kanshan-showcase');
const version = require('../package.json').version;
const download = 'https://github.com/kanade108/deskside-kanshan/releases/download/v' + version + '/KanshanDesk-' + version + '-Windows-x64.zip';
const adapters = ['web-intent.js', 'example.js', 'web-companion.js', 'zhihu-discussion.js', 'browser-journal.js', 'browser-companion.js', 'browser-community.js'];

const hostedZhihu = 'https://deskside-kanshan-zhihu.quirky-teal-7133.chatgpt.site/api/zhihu/query';
function documentFor(page, zhihuEndpoint = hostedZhihu) {
  const native = fs.readFileSync(path.join(desk, 'ui', page), 'utf8');
  const main = page === 'index.html';
  const policy = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; frame-src 'self'; base-uri 'self'; form-action 'none'";
  const head = [
    main ? '<base href="./ui/" />\n    <meta name="kanshan-version" content="' + version + '" />' : '',
    main ? '<meta name="kanshan-zhihu-api" content="' + zhihuEndpoint + '" />' : '',
    '<meta http-equiv="Content-Security-Policy" content="' + policy + '" />',
    '<link rel="icon" href="mountain.png" />',
    '<link rel="stylesheet" href="../web/browser-shell.css" />',
    '<link rel="stylesheet" href="../web/browser-pet.css" />',
    ...(main ? adapters : []).concat('browser-bridge.js').map(name => '<script defer src="../web/' + name + '"></script>'),
  ].filter(Boolean).join('\n    ');
  const csp = /<meta\b(?=[^>]*\bhttp-equiv="Content-Security-Policy")[^>]*>/gi;
  if ((native.match(csp) || []).length !== 1) throw Error('找不到唯一的内容安全策略：' + page);
  let html = native.replace(csp, head);
  if (main) html = html.replace('<small id="editionInfo">Windows 桌面版</small>', '<small id="editionInfo">网页版</small><a class="textbtn web-download" href="' + download + '">下载 Windows 版 ↗</a>');
  return html;
}

function webFiles(zhihuEndpoint) {
  const files = new Map();
  const ui = path.join(desk, 'ui');
  for (const page of ['index.html', 'quick.html', 'pet.html']) {
    const html = documentFor(page, zhihuEndpoint);
    files.set(page === 'index.html' ? page : 'ui/' + page, {content: html});
    for (const match of html.matchAll(/(?:href|src)="([\w.-]+\.(?:js|css|png))"/g))
      files.set('ui/' + match[1], {file:path.join(ui, match[1])});
  }
  files.set('reference/view-3.jpg', {file:path.join(desk, 'reference/view-3.jpg')});
  for (const name of [...adapters, 'browser-bridge.js', 'browser-shell.css', 'browser-pet.css']) {
    files.set('web/' + name, name === 'web-intent.js' ? {content:require('./build-web-intent.cjs').browserIntent()} :
      {file: name === 'zhihu-discussion.js' ? path.join(desk, 'src/zhihu-discussion.cjs') : path.join(web, name)});
  }
  return files;
}
function build(out = path.join(web, 'dist')) {
  const files = webFiles();
  for (const [name, asset] of files) {
    const dest = path.join(out, name);
    fs.mkdirSync(path.dirname(dest), {recursive:true});
    if (asset.file) fs.copyFileSync(asset.file, dest);
    else fs.writeFileSync(dest, asset.content);
  }
  return files;
}
if (require.main === module) console.log('桌边有山 · 已导出 ' + build(process.argv[2]).size + ' 个网页文件');
module.exports = {build, webFiles, documentFor, download};
