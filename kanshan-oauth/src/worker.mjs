const encoder = new TextEncoder();
const decoder = new TextDecoder();
const cookieName = '__Host-kanshan_zhihu';
const minute = 60000;
const validKey = value => typeof value === 'string' && /^[\w-]{43}$/.test(value);
const encode = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const decode = value => Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),ch=>ch.charCodeAt(0));
const random = (size=32) => crypto.getRandomValues(new Uint8Array(size));
const hash = async value => encode(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(value))));

function configuration(env,origin) {
  if (!env.DB || !env.ZHIHU_OAUTH_APP_ID || !env.ZHIHU_OAUTH_APP_KEY || !validKey(env.KANSHAN_SESSION_KEY)) return null;
  try {
    const redirect=new URL(env.ZHIHU_OAUTH_REDIRECT_URI);
    if (redirect.protocol!=='https:' || redirect.origin!==origin || redirect.username || redirect.password || redirect.hash ||
        ['/','/healthz','/callback'].includes(redirect.pathname) || redirect.pathname.startsWith('/desktop/') ||
        ['state','code','error','authorization_code'].some(key=>redirect.searchParams.has(key))) return null;
    return redirect;
  } catch { return null; }
}

function reply(status,body,headers={}) {
  const json=typeof body!=='string';
  return new Response(json?JSON.stringify(body):body,{status,headers:{
    'Content-Type':json?'application/json; charset=utf-8':'text/plain; charset=utf-8',
    'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",...headers}});
}
function finish(flow,params) {
  const local=new URL('http://127.0.0.1:'+flow.port+'/zhihu-result');
  local.search=new URLSearchParams({...params,challenge:flow.challenge}).toString();
  return reply(303,'请返回看山手帐。',{Location:local.href,'Set-Cookie':cookieName+'=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0'});
}
async function cryptoKey(env) {
  return crypto.subtle.importKey('raw',decode(env.KANSHAN_SESSION_KEY),'AES-GCM',false,['encrypt','decrypt']);
}
async function seal(env,token) {
  const iv=random(12), key=await cryptoKey(env);
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,encoder.encode(token));
  return encode(iv)+'.'+encode(new Uint8Array(encrypted));
}
async function unseal(env,value) {
  const [iv,cipher]=value.split('.');
  return decoder.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(iv)},await cryptoKey(env),decode(cipher)));
}
function bearer(request) {
  return (request.headers.get('Authorization') || '').match(/^Bearer ([\w-]{43})$/)?.[1] || '';
}
// An UPDATE/DELETE with RETURNING changes and reads the same row atomically on the primary.
const take=async(statement,...args)=>(await statement.bind(...args).all()).results[0];
async function rateLimit(db,bucket,limit,now) {
  const expires=(Math.floor(now/minute)+1)*minute;
  const row=await take(db.prepare('INSERT INTO oauth_throttle(bucket,requests,expires) VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET requests=CASE WHEN expires<=? THEN 1 ELSE requests+1 END,expires=excluded.expires WHERE requests<? OR expires<=? RETURNING requests'),bucket,expires,now,limit,now);
  return Boolean(row);
}
async function cleanup(db,now) {
  const statements=['oauth_flow','oauth_grant','oauth_throttle'].map(table=>db.prepare(
    'DELETE FROM '+table+' WHERE rowid IN (SELECT rowid FROM '+table+' WHERE expires<=? ORDER BY expires LIMIT 256)'
  ).bind(now));
  await db.batch(statements);
}
function sourceItems(items) {
  const result=[];
  for (const item of items.slice(0,10)) {
    let url;
    try {url=new URL(item.Url);} catch {continue;}
    if (url.protocol!=='https:' || !['www.zhihu.com','zhihu.com','zhuanlan.zhihu.com'].includes(url.host) || url.username || url.password) continue;
    result.push({title:String(item.Title || '知乎收藏').slice(0,160),url:url.href});
  }
  return result;
}

export function createOAuthWorker({fetchImpl=fetch,clock=Date.now}={}) {
  async function provider(url,options) {
    const res=await fetchImpl(url,{...options,redirect:'error',signal:AbortSignal.timeout(10000)});
    if (!res.ok) throw Object.assign(new Error('知乎请求未成功'),{status:res.status});
    return JSON.parse(await res.text(),(key,value,context)=>key==='uid' && typeof value==='number' ?
      (context?.source || (Number.isSafeInteger(value)?String(value):'')):value);
  }
  async function handle(request,env) {
    const url=new URL(request.url), db=env.DB, now=clock();
    const redirect=configuration(env,url.origin);
    if (request.method==='GET' && ['/','/healthz'].includes(url.pathname)) {
      let storageReady=false;
      if (db) try {
        await db.prepare('SELECT 1 FROM oauth_flow WHERE 0 UNION ALL SELECT 1 FROM oauth_grant WHERE 0 UNION ALL SELECT 1 FROM oauth_throttle WHERE 0').all();
        storageReady=true;
      } catch {}
      return reply(200,{service:'kanshan-zhihu-login',alive:true,configured:Boolean(redirect && storageReady),storageReady});
    }
    if (!redirect) return reply(503,'作品方尚未配置知乎登录服务。');
    if (request.method==='GET' && url.pathname==='/desktop/connect') {
      const port=Number(url.searchParams.get('port')), challenge=url.searchParams.get('challenge');
      if (!Number.isInteger(port) || port<1024 || port>65535 || !validKey(challenge)) return reply(400,'无效的桌面授权请求。');
      // CF-Connecting-IP is supplied by the edge. Do not persist the visitor's IP.
      const bucket=await hash(env.KANSHAN_SESSION_KEY+':'+(request.headers.get('CF-Connecting-IP') || 'shared'));
      if (!await rateLimit(db,bucket,15,now) || !await rateLimit(db,'connect-total',300,now))
        return reply(429,'登录请求过多，请稍后重试。',{'Retry-After':'60'});
      await cleanup(db,now);
      const state=encode(random()), cookie=encode(random());
      await db.prepare('INSERT INTO oauth_flow(state_hash,cookie_hash,port,challenge,expires) VALUES(?,?,?,?,?)')
        .bind(await hash(state),await hash(cookie),port,challenge,now+5*minute).run();
      const auth=new URL('https://openapi.zhihu.com/authorize');
      auth.search=new URLSearchParams({redirect_uri:env.ZHIHU_OAUTH_REDIRECT_URI,app_id:env.ZHIHU_OAUTH_APP_ID,response_type:'code',state}).toString();
      return reply(303,'正在前往知乎。',{Location:auth.href,'Set-Cookie':cookieName+'='+cookie+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=300'});
    }
    if (request.method==='GET' && url.pathname===redirect.pathname) {
      const state=url.searchParams.get('state');
      const cookie=(request.headers.get('Cookie') || '').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'='))?.slice(cookieName.length+1);
      if (!validKey(state) || !validKey(cookie) || [...redirect.searchParams].some(([k,v])=>url.searchParams.get(k)!==v))
        return reply(400,'未能核对本次授权。请返回看山重试；如反复出现，请作品方核对知乎回调的 state 参数。');
      const flow=await take(db.prepare('DELETE FROM oauth_flow WHERE state_hash=? AND cookie_hash=? AND expires>? RETURNING port,challenge'),await hash(state),await hash(cookie),now);
      if (!flow) return reply(400,'本次授权已失效，请返回看山重新登录。');
      const code=url.searchParams.get('authorization_code') || url.searchParams.get('code');
      if (url.searchParams.has('error') || !code || code.length>4096) return finish(flow,{error:'denied'});
      try {
        const exchanged=await provider('https://openapi.zhihu.com/access_token',{method:'POST',body:new URLSearchParams({
          grant_type:'authorization_code',app_id:env.ZHIHU_OAUTH_APP_ID,app_key:env.ZHIHU_OAUTH_APP_KEY,redirect_uri:env.ZHIHU_OAUTH_REDIRECT_URI,code})});
        const grant=exchanged?.data || exchanged;
        if (typeof grant?.access_token!=='string' || !grant.access_token.length || grant.access_token.length>16384 ||
            !Number.isFinite(Number(grant.expires_in)) || Number(grant.expires_in)<=0) return finish(flow,{error:'provider'});
        const data=await provider('https://openapi.zhihu.com/user',{headers:{Authorization:'Bearer '+grant.access_token}});
        const user=data?.data || data;
        if (!(typeof user?.uid==='string' && /^[1-9]\d*$/.test(user.uid)) && !(typeof user?.hash_id==='string' && user.hash_id.trim()))
          return finish(flow,{error:'provider'});
        if (data.code!=null && ![0,20000].includes(Number(data.code))) return finish(flow,{error:'provider'});
        const ticket=encode(random()), until=now+Math.floor(Math.min(Number(grant.expires_in),86400)*1000);
        await db.prepare('INSERT INTO oauth_grant(ticket_hash,challenge,sealed_token,nickname,expires,token_expires) VALUES(?,?,?,?,?,?)')
          .bind(await hash(ticket),flow.challenge,await seal(env,grant.access_token),String(user.fullname || '知乎用户').slice(0,100),Math.min(until,now+minute),until).run();
        return finish(flow,{ticket});
      } catch {return finish(flow,{error:'provider'});}
    }
    const key=bearer(request);
    if (request.method==='POST' && url.pathname==='/desktop/redeem') {
      const ticket=request.headers.get('X-Kanshan-Ticket');
      if (!key || !validKey(ticket)) return reply(401,'登录凭据无效。');
      const id=encode(random());
      const user=await take(db.prepare('UPDATE oauth_grant SET session_hash=?,ticket_hash=NULL,challenge=NULL,expires=token_expires WHERE ticket_hash=? AND challenge=? AND expires>? RETURNING nickname,expires'),
        await hash(id),await hash(ticket),await hash(key),now);
      if (!user) return reply(401,'本次登录回执已失效。');
      return reply(200,{sessionId:id,profile:{name:user.nickname},expiresAt:user.expires,collectionsEnabled:Boolean(env.ZHIHU_ACCESS_SECRET)});
    }
    if (request.method==='POST' && url.pathname==='/desktop/logout') {
      if (key) await db.prepare('DELETE FROM oauth_grant WHERE session_hash=?').bind(await hash(key)).run();
      return reply(200,{ok:true});
    }
    if (request.method==='GET' && url.pathname==='/desktop/collections') {
      if (!key) return reply(401,'请登录知乎。');
      const sessionHash=await hash(key);
      const session=await db.prepare('SELECT sealed_token FROM oauth_grant WHERE session_hash=? AND expires>?').bind(sessionHash,now).first();
      if (!session) return reply(401,'知乎登录已失效。');
      if (!env.ZHIHU_ACCESS_SECRET) return reply(503,'作品方尚未配置收藏接口。');
      if (!await rateLimit(db,sessionHash,12,now)) return reply(429,'请求收藏过于频繁，请稍后再试。',{'Retry-After':'60'});
      try {
        const data=await provider('https://developer.zhihu.com/api/v1/user/collections?Limit=10',{headers:{
          Authorization:'Bearer '+env.ZHIHU_ACCESS_SECRET,'X-OAuth-Token':await unseal(env,session.sealed_token),'X-Request-Timestamp':String(Math.floor(now/1000))}});
        if (data?.Code===20001) throw Object.assign(new Error('授权过期'),{status:401});
        if (data?.Code!==0 || !Array.isArray(data.Data?.Items)) return reply(502,'知乎暂未返回收藏列表。');
        return reply(200,{items:sourceItems(data.Data.Items)});
      } catch (err) {
        if ([401,403].includes(err.status)) {
          await db.prepare('DELETE FROM oauth_grant WHERE session_hash=?').bind(sessionHash).run();
          return reply(401,'知乎授权已失效，请重新登录。');
        }
        return reply(502,'暂时无法读取知乎收藏。');
      }
    }
    return reply(404,'没有这个接口。');
  }
  return {async fetch(request,env) {
    try {return await handle(request,env);}
    catch {return reply(503,'知乎登录服务暂不可用，请稍后重试。');}
  }};
}
export default createOAuthWorker();
