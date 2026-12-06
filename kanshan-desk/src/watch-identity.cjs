// Windows identifies the surface by HWND and process lifetime. Browser windows
// also multiplex pages on that surface, so pin the selected page's title.
const browsers = /^(?:msedge|chrome|chromium|firefox|brave|vivaldi|opera|waterfox)(?:\.exe)?$/i;
const browserSuffix = /\s+[-–—]\s+(?:Microsoft\s*Edge|Google Chrome|Chromium|Mozilla Firefox|Firefox|Brave|Vivaldi|Opera(?: GX)?|Waterfox)$/i;
const edgeProfile = /\s+[-–—]\s+(?:个人|工作|学校|配置文件\s*\d+|Personal|Work|School|Profile\s*\d+)$/i;
const extraTabs = /\s+(?:和另外\s*\d+\s*个(?:页面|标签页)|and\s+\d+\s+(?:more|other)\s+(?:pages?|tabs?))$/i;
// Remove only market data next to a recognizable instrument. Digits inside
// symbols, contract dates, article numbers and the rest of the tab title matter.
const pair = /\b(?=[A-Z0-9]*[A-Z])[A-Z0-9]{1,18}[\s/_-]+(?:USDT|USDC|FDUSD|USD|EUR|GBP|JPY|KRW|CNY|BTC|ETH|DAI)\b/i;
const joinedPair = /\b[A-Z][A-Z0-9]{1,15}(?:USDT|USDC|FDUSD)\b/i;
const price = '[$€¥₿]?\\s*\\d+(?:,\\d{3})*(?:\\.\\d+)?';
const movement = '(?:\\s*[(（]?\\s*[+−-]\\d+(?:\\.\\d+)?%[)）]?)?';
const pricePrefix = new RegExp('^'+price+movement+'\\s+(?=[A-Z0-9])','i');
const priceAfterPair = new RegExp('^\\s+'+price+movement+'(?=\\s*(?:[|｜·]|$))');
// Recognize a status segment only when the title also has a stable page name.
// Digits in the document name and unrelated tab titles remain significant.
const progressStatus = /^(导出|下载|上传|渲染|生成|转换|export(?:ing)?|download(?:ing)?|upload(?:ing)?|render(?:ing)?)[\s:：-]*(?:中\s*)?(?:\d{1,3}(?:\.\d+)?\s*%|已?完成|成功|complete[d]?|finished|done)$/i;

function progressTitle(title) {
  const parts=title.split(/\s+[·|｜–—-]\s+|\s*[|｜·]\s*/);
  if(parts.length<2 || !parts.some(s=>progressStatus.test(s.trim())) ||
    !parts.some(s=>s.trim() && !progressStatus.test(s.trim())))return null;
  return parts.map(part=>{
    const match=progressStatus.exec(part.trim());
    return match ? match[1].toLowerCase().replace(/ing$/,'') : part.trim();
  }).join(' · ');
}

function pageTitle(app,title) {
  let value=String(title||'').normalize('NFC').replace(/[\u200b\u200e\u200f\u2066-\u2069]/g,'')
    .replace(/\s+/g,' ').trim();
  if(browsers.test(app)) {
    const bare=value.replace(browserSuffix,'');
    if(bare!==value && /^msedge(?:\.exe)?$/i.test(app)) value=bare.replace(edgeProfile,'');
    else value=bare;
    value=value.replace(extraTabs,'');
  }
  const symbol=value.match(pair) || value.match(joinedPair);
  if(!symbol) return {text:value,market:false};
  const end=symbol.index+symbol[0].length;
  const tail=value.slice(end);
  // Require the live prefix to meet the pair, not a leading document ID.
  const prefix=value.match(pricePrefix);
  const marketLabel=/^\s*(?:$|[|｜·/–—-]|现货|永续|期货|交易|合约|行情|(?:spot|perpetual|futures|trading|swap|price)\b)/i;
  if(prefix && prefix[0].length===symbol.index && marketLabel.test(tail)) value=value.slice(symbol.index);
  else {
    value=value.slice(0,end)+tail.replace(priceAfterPair,'');
  }
  return {text:value,market:true};
}

function targetPageTitle(target) {
  if(target.pageTitle || target.title) return target.pageTitle || target.title;
  // Older region watches only have a display label with an appended suffix.
  return target.region ? target.label?.replace(/（选区）$/,'') : target.label;
}
function assertSamePage(target,title) {
  const expected=targetPageTitle(target);
  if(!expected) return;
  const original=pageTitle(target.app,expected);
  const next=pageTitle(target.app,title);
  if(!browsers.test(target.app) && !original.market)return;
  if(original.text && original.text===next.text)return;
  const progress=progressTitle(original.text);
  if(progress && progress===progressTitle(next.text))return;
  throw new Error('当前显示的页面与选中时不同，已暂停取图。切回原页面后会自动继续，也可以重选窗口。');
}
function windowLabel(target) {
  const title=targetPageTitle(target);
  const label=title ? pageTitle(target.app,title).text || title : target.app || '目标窗口';
  return label+(target.region?'（选区）':'');
}
module.exports={assertSamePage,windowLabel};
