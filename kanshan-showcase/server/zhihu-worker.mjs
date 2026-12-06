// Server entry point. The build-web asset manifest must never include this file.
const apiRoot = 'https://developer.zhihu.com/api/v1/content/';
const sites = new Set([
  'https://kanade108.github.io',
  'https://kanshan-field-journal.quirky-teal-7133.chatgpt.site',
]);
const memory = new Map();
const pending = new Map();
const visitors = new Map();
let windowEnd = 0, misses = 0;

class QueryError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function readInput(request) {
  if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json') ||
      request.headers.get('X-Kanshan-Web') !== '1') throw new QueryError(415, '需要从看山页面提交 JSON 查询。');
  const reader = request.body?.getReader();
  if (!reader) throw new QueryError(400, '缺少查询内容。');
  const decoder = new TextDecoder();
  let size = 0, text = '';
  while (true) {
    const {done,value} = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 2048) { await reader.cancel(); throw new QueryError(413, '查询内容过长。'); }
    text += decoder.decode(value,{stream:true});
  }
  let input;
  try { input = JSON.parse(text + decoder.decode()); } catch { throw new QueryError(400, '查询格式无效。'); }
  if (input?.mode === 'hot') return {mode:'hot',path:'hot_list',params:{Limit:'20'},ttl:300};
  if (input?.mode === 'search' && typeof input.query === 'string') {
    const query = input.query.trim();
    if (query && query.length <= 180 && !/[\u0000-\u001f]/u.test(query))
      return {mode:'search',path:'zhihu_search',params:{Query:query,Count:'10'},ttl:600};
    throw new QueryError(400, '搜索词需要 1 至 180 个字符。');
  }
  if (input?.mode === 'answers' && typeof input.url === 'string') {
    const id = input.url.match(/^https:\/\/(?:www\.)?zhihu\.com\/question\/([1-9]\d{0,22})\/?$/u)?.[1];
    if (id) return {mode:'answers',id,path:'question_answers',
      params:{QuestionUrl:'https://www.zhihu.com/question/' + id,Offset:'0',Limit:'10'},ttl:600};
  }
  throw new QueryError(400, '请选择公开搜索、热榜或有效的知乎问题。');
}

function excerpt(value, size) {
  return typeof value === 'string' ? value.replace(/<\/?em>/gi,'').replace(/\s+/gu,' ').trim().slice(0,size) : '';
}

function entryFor(row, query, position) {
  let url;
  try { url = new URL(row.Url); } catch { return; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      !['www.zhihu.com','zhihu.com','zhuanlan.zhihu.com'].includes(url.hostname)) return;
  const community = url.hostname !== 'zhuanlan.zhihu.com';
  const question = community && /^\/question\/([1-9]\d*)(?:\/answer\/([1-9]\d*))?\/?$/u.exec(url.pathname);
  const bareAnswer = community && /^\/answer\/([1-9]\d*)\/?$/u.exec(url.pathname);
  let questionUrl = question ? 'https://www.zhihu.com/question/' + question[1] : '';
  if (query.mode === 'answers') {
    if (question) {
      if (question[1] !== query.id || !question[2]) return;
    } else if (bareAnswer) {
      // The official answer list can use short answer URLs. The queried
      // question and this row's actual answer ID identify its canonical URL.
      questionUrl = query.params.QuestionUrl;
      url.pathname = '/question/' + query.id + '/answer/' + bareAnswer[1];
    } else return;
  } else if (!question && !bareAnswer && !/^\/p\/[1-9]\d*\/?$/u.test(url.pathname)) return;
  const summary = excerpt(row.ContentText || row.Summary,1800);
  if (query.mode === 'answers' && !summary) return;
  return {url:url.href,questionUrl,title:excerpt(row.Title,300) || (query.mode === 'answers' ? '回答 ' + position : '知乎来源'),
    author:excerpt(row.AuthorName || row.Author?.Name,100),summary};
}

function upstreamFailure(status, code) {
  if (status === 429 || Number(code) === 30001 || Number(code) === 30002)
    return new QueryError(429, '知乎接口额度或频率已达上限，请稍后再试。');
  if (status === 401 || status === 403 || Number(code) === 20001)
    return new QueryError(503, '作品方的知乎接口授权暂时不可用。');
  return new QueryError(502, '知乎暂时未能返回这次查询的内容。');
}

async function fromZhihu(query, secret) {
  const url = new URL(query.path,apiRoot);
  url.search = new URLSearchParams(query.params).toString();
  const response = await fetch(url,{redirect:'error',headers:{Authorization:'Bearer ' + secret,
    'X-Request-Timestamp':String(Math.floor(Date.now()/1000)),Accept:'application/json','Content-Type':'application/json'},
    signal:AbortSignal.timeout(20000)});
  if (!response.ok) throw upstreamFailure(response.status);
  const data = await response.json();
  if (Number(data?.Code) !== 0 || !Array.isArray(data?.Data?.Items)) throw upstreamFailure(200,data?.Code);
  const seen = new Set(), entries = [];
  for (const row of data.Data.Items) {
    if (!row) continue;
    const item = entryFor(row,query,entries.length+1);
    if (item && !seen.has(item.url)) { entries.push(item); seen.add(item.url); }
  }
  return {at:Date.now(),entries};
}

function reserve(request) {
  const now = Date.now();
  if (now >= windowEnd) {
    windowEnd = now + 60000;
    visitors.clear(); misses = 0;
  }
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const used = visitors.get(ip) || 0;
  if (pending.size >= 5 || misses >= 40 || used >= 10)
    throw new QueryError(429, '查询较频繁，稍后再试。');
  visitors.set(ip,used+1); misses++;
}

async function load(query, request, env, ctx) {
  if (!env.ZHIHU_ACCESS_SECRET) throw new QueryError(503, '作品方尚未连接知乎查询服务。');
  const signature = query.path + '?' + new URLSearchParams(query.params);
  const local = memory.get(signature);
  if (local && local.expires > Date.now()) return local.result;
  if (local) memory.delete(signature);
  const edge = globalThis.caches?.default;
  let key;
  if (edge) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(signature)));
    const hashed = Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('');
    key = new Request(new URL('/.kanshan-cache/zhihu-v1/' + hashed,request.url));
    try {
      const hit = await edge.match(key);
      if (hit) return await hit.json();
    } catch { /* Retain the local cache when edge caching is unavailable. */ }
  }
  if (pending.has(signature)) return pending.get(signature);
  reserve(request);
  const loading = fromZhihu(query,env.ZHIHU_ACCESS_SECRET).then(result=>{
    if (memory.size >= 128) memory.delete(memory.keys().next().value);
    memory.set(signature,{result,expires:Date.now()+query.ttl*1000});
    if (edge) {
      const write = edge.put(key,Response.json(result,{headers:{'Cache-Control':'public, max-age=' + query.ttl}})).catch(()=>{});
      ctx?.waitUntil?.(write);
    }
    return result;
  }).finally(()=>pending.delete(signature));
  pending.set(signature,loading);
  return loading;
}

export default {
  async fetch(request,env,ctx) {
    const url = new URL(request.url);
    if (url.pathname !== '/api/zhihu/query') {
      if (url.pathname.startsWith('/api/') || !env.ASSETS) return new Response('Not Found',{status:404});
      return env.ASSETS.fetch(request);
    }
    const origin = request.headers.get('Origin');
    if (!(origin === url.origin || sites.has(origin) || (!origin && request.headers.get('Sec-Fetch-Site') === 'same-origin')))
      return Response.json({error:'请从桌边有山网页发起查询。'},{status:403,headers:{Vary:'Origin','Cache-Control':'no-store'}});
    const headers = {'Access-Control-Allow-Origin':origin || url.origin,'Access-Control-Allow-Methods':'POST, OPTIONS',
      'Access-Control-Allow-Headers':'Content-Type, X-Kanshan-Web','Access-Control-Max-Age':'600',
      'Cache-Control':'no-store',Vary:'Origin','X-Content-Type-Options':'nosniff'};
    if (request.method === 'OPTIONS') return new Response(null,{status:204,headers});
    if (request.method !== 'POST') return Response.json({error:'请使用 POST 请求。'},{status:405,headers:{...headers,Allow:'POST, OPTIONS'}});
    try {
      const result = await load(await readInput(request),request,env,ctx);
      return Response.json(result,{headers});
    } catch (error) {
      const known = error instanceof QueryError;
      return Response.json({error:known ? error.message : '知乎暂时无法连接，请稍后再试。'},{status:known ? error.status : 502,headers});
    }
  },
};
