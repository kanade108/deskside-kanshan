// Local website and read-only public Zhihu queries. No npm dependencies.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {pipeline} = require('node:stream/promises');
const {queryZhihu} = require('../src/zhihu.cjs');

const webRoot = path.resolve(__dirname, '../../kanshan-showcase');
const zipName = 'KanshanDesk-' + require('../package.json').version + '-Windows-x64.zip';
const assets = new Set([
  'index.html','style.css','journal.css','model.css','community.css','day.js','web-model.js','web-community.js',
  'web-journal.js','web-intent.js','web-companion.js','example.js','landscape.js','assets/kanshan.png','assets/field-journal.webp',
  'assets/time-postcard.webp','assets/time-trail.webp','downloads/'+zipName,
]);
const mime = {'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.png':'image/png','.webp':'image/webp','.zip':'application/zip'};
function fail(code,message) { return Object.assign(new Error(message), {status:code}); }
function canonical(body) {
  if (!body || Array.isArray(body) || typeof body !== 'object') throw fail(400,'请求格式无效。');
  if (body.mode === 'hot') return {mode:'hot'};
  if (body.mode === 'search' && typeof body.query === 'string') {
    const query=body.query.trim();
    if (query && query.length <= 180 && !/[\x00-\x1f]/.test(query)) return {mode:'search',query};
    throw fail(400,'搜索词需要 1 至 180 个字符。');
  }
  if (body.mode === 'answers' && typeof body.url === 'string') {
    const match=/^https:\/\/(?:www\.)?zhihu\.com\/question\/([1-9]\d{0,22})\/?$/i.exec(body.url);
    if (match) return {mode:'answers',url:'https://www.zhihu.com/question/'+match[1]};
    throw fail(400,'只能读取知乎公开问题下的回答。');
  }
  throw fail(400,'只支持公开搜索、热榜与问题回答。');
}
async function payload(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||'')) throw fail(415,'需要 JSON 请求。');
  let length=0; const chunks=[];
  for await (const chunk of req) {
    length+=chunk.length;
    if (length>2048) throw fail(413,'请求过长。');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw fail(400,'请求格式无效。'); }
}
function reply(res, status, data) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify(data));
}
function createServer({query=queryZhihu, root=webRoot, now=Date.now}={}) {
  const cache=new Map(), use=[];
  let busy=0;
  const server=http.createServer(async(req,res)=>{
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Referrer-Policy','no-referrer');
    try {
      const port=server.address().port;
      const hosts=['127.0.0.1','localhost'].map(h=>port===80?h:h+':'+port);
      const host=req.headers.host;
      if (!hosts.includes(host) || !req.url.startsWith('/') || req.url.startsWith('//')) throw fail(403,'只接受本机访问。');
      const target=new URL(req.url,'http://'+host);
      if (target.pathname.startsWith('/api/')) {
        if (req.headers['x-kanshan-web']!=='1' || (req.headers.origin && req.headers.origin!=='http://'+host)
            || (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site']!=='same-origin')) throw fail(403,'只接受本网页的请求。');
        if (target.pathname==='/api/zhihu/status' && req.method==='GET') { reply(res,200,{service:'kanshan-zhihu',publicOnly:true}); return; }
        if (target.pathname!=='/api/zhihu/query') throw fail(404,'没有这个接口。');
        if (req.method!=='POST') throw fail(405,'需要 POST 请求。');
        const params=canonical(await payload(req));
        const key=JSON.stringify(params), time=now();
        for(const [id,item] of cache) if(time-item.at>=120000) cache.delete(id);
        if (cache.has(key)) { reply(res,200,cache.get(key)); return; }
        while (use.length && time-use[0]>=86400000) use.shift();
        if (busy>=2 || use.length>=100 || use.filter(at=>time-at<60000).length>=10) throw fail(429,'本地查询较频繁，请稍后再试。每分钟最多 10 次，每天最多 100 次。');
        use.push(time);busy++;
        const controller=new AbortController();
        const cancel=()=>controller.abort();
        res.once('close',cancel);
        try {
          const card=await query(params,controller.signal);
          if (controller.signal.aborted) return;
          const result={at:time,entries:card.entries};
          cache.set(key,result); reply(res,200,result);
        } catch(e) { if (!controller.signal.aborted) throw fail(502,e.message||'知乎未能返回结果。'); }
        finally { busy--;res.off('close',cancel); }
        return;
      }
      if (!['GET','HEAD'].includes(req.method)) throw fail(405,'不支持此操作。');
      const name=target.pathname==='/'?'index.html':target.pathname.slice(1);
      if (!assets.has(name)) throw fail(404,'文件不存在。');
      let file=path.join(root,name);
      if (name==='downloads/'+zipName && !fs.existsSync(file)) file=path.resolve(__dirname,'../dist',zipName);
      let stat; try { stat=await fs.promises.stat(file); } catch { throw fail(404,'文件尚未准备好。'); }
      res.setHeader('Content-Type',mime[path.extname(name)]);
      res.setHeader('Content-Length',stat.size);
      if(name.endsWith('.zip'))res.setHeader('Content-Disposition','attachment; filename="'+zipName+'"');
      if(req.method==='HEAD')res.end();
      else await pipeline(fs.createReadStream(file),res);
    } catch(e) {
      if(!res.destroyed && !res.headersSent)reply(res,e.status||500,{error:e.status?e.message:'服务暂时不可用。'});
    }
  });
  server.requestTimeout=35000;server.headersTimeout=10000;
  return server;
}
if (require.main===module) {
  const port=Number(process.env.PORT || process.argv[2] || 49175);
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('端口须在 1 到 65535 之间。');
  const srv=createServer();
  srv.on('error',e=>{console.error(e.code==='EADDRINUSE'?'本地端口已占用，请指定另一个端口。':e.message);process.exitCode=1;});
  srv.listen(port,'127.0.0.1',()=>console.log('看山手帐已在 http://127.0.0.1:'+port+'/ 打开服务。按 Ctrl+C 结束。'));
}
module.exports={createServer};
