// Run on the publisher's HTTPS service. This file and its credentials stay off the desktop.
const http = require('node:http');
const {createHash,randomBytes} = require('node:crypto');

const randomKey = () => randomBytes(32).toString('base64url');
const proofHash = value => createHash('sha256').update(value).digest('base64url');
const validKey = value => typeof value==='string' && /^[\w-]{43}$/.test(value);
const callbackCookie = '__Host-kanshan_zhihu';
const authorize = 'https://openapi.zhihu.com/authorize';
const tokenEndpoint = 'https://openapi.zhihu.com/access_token';
const profileEndpoint = 'https://openapi.zhihu.com/user';

function createLoginService({appId,appKey,redirectUri,accessSecret,fetchImpl=fetch,now=Date.now}) {
  const redirect = new URL(redirectUri);
  if (!appId || !appKey || redirect.protocol!=='https:' || redirect.username || redirect.password || redirect.hash ||
      redirect.pathname.startsWith('/desktop/') || ['state','authorization_code','code','error'].some(key=>redirect.searchParams.has(key)))
    throw new Error('请配置赛事 App ID、App Key 和已登记的 HTTPS 回调地址。');
  const flows=new Map(), tickets=new Map(), sessions=new Map();
  const maps=[flows,tickets,sessions];
  function prune() {
    for (const map of maps) for (const [key,value] of map) if (value.until<=now()) map.delete(key);
  }
  const sweeper=setInterval(prune,60000);
  sweeper.unref();
  async function provider(url,options={}) {
    const response=await fetchImpl(url,{...options,redirect:'error',signal:AbortSignal.timeout(10000)});
    if (!response.ok) throw Object.assign(new Error('知乎接口暂不可用。'),{status:response.status});
    return JSON.parse(await response.text(),(key,value,context)=>
      key==='uid' && Number.isInteger(value) ? (context?.source ?? (Number.isSafeInteger(value)?String(value):'')) : value);
  }
  function reply(res,code,body,headers={}) {
    res.writeHead(code,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer',
      'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",...headers});
    res.end(typeof body==='string'?body:JSON.stringify(body));
  }
  function finish(res,flow,params) {
    const target=new URL('http://127.0.0.1:'+flow.port+'/zhihu-result');
    target.search=new URLSearchParams({...params,challenge:flow.challenge}).toString();
    reply(res,303,'请返回看山手帐。',{Location:target.href,'Set-Cookie':callbackCookie+'=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0'});
  }
  async function handle(req,res) {
    prune();
    const url=new URL(req.url,redirect.origin);
    const key=(req.headers.authorization || '').replace(/^Bearer /,'');
    const session=validKey(key)?sessions.get(key):null;
    if (req.method==='GET' && url.pathname==='/desktop/connect') {
      const port=Number(url.searchParams.get('port')), challenge=url.searchParams.get('challenge');
      if (!Number.isInteger(port) || port<1024 || port>65535 || !validKey(challenge)) return reply(res,400,'无效的桌面授权请求。');
      if (flows.size+tickets.size+sessions.size>=4096) return reply(res,503,'登录服务繁忙，请稍后再试。');
      const state=randomKey(), cookie=randomKey();
      flows.set(state,{port,challenge,cookie,until:now()+5*60000});
      const auth=new URL(authorize);
      auth.search=new URLSearchParams({redirect_uri:redirectUri,app_id:appId,response_type:'code',state}).toString();
      return reply(res,303,'正在前往知乎授权。',{Location:auth.href,'Set-Cookie':callbackCookie+'='+cookie+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=300'});
    }
    if (req.method==='GET' && url.pathname===redirect.pathname) {
      const state=url.searchParams.get('state'), flow=flows.get(state);
      const cookie=(req.headers.cookie || '').split(';').map(v=>v.trim()).find(v=>v.startsWith(callbackCookie+'='));
      if (!flow || cookie!==callbackCookie+'='+flow.cookie ||
          [...redirect.searchParams].some(([k,v])=>url.searchParams.get(k)!==v))
        return reply(res,400,'未能核对本次授权，请返回看山重新登录。如反复出现，请联系作品方核对知乎回调的 state 参数。');
      flows.delete(state);
      const code=url.searchParams.get('authorization_code') || url.searchParams.get('code');
      if (!code || code.length>4096 || url.searchParams.has('error')) return finish(res,flow,{error:'denied'});
      try {
        const exchange=await provider(tokenEndpoint,{method:'POST',body:new URLSearchParams({
          grant_type:'authorization_code',app_id:appId,app_key:appKey,redirect_uri:redirectUri,code})});
        const grant=exchange.data || exchange, expires=Number(grant.expires_in);
        if (typeof grant.access_token!=='string' || !grant.access_token || !Number.isFinite(expires) || expires<=0)
          throw new Error('无有效授权');
        const body=await provider(profileEndpoint,{headers:{Authorization:'Bearer '+grant.access_token}});
        const user=body.data || body;
        const uid=(typeof user.uid==='string' && /^[1-9]\d*$/.test(user.uid)) ? user.uid : '';
        const hashId=typeof user.hash_id==='string'?user.hash_id.trim():'';
        if ((!uid && !hashId) || (body.code!=null && ![0,20000].includes(Number(body.code)))) throw new Error('无有效身份');
        const profile={name:String(user.fullname || '知乎用户').slice(0,100)};
        const tokenUntil=now()+Math.min(expires,86400)*1000;
        const ticket=randomKey();
        tickets.set(ticket,{challenge:flow.challenge,profile,token:grant.access_token,tokenUntil,until:Math.min(tokenUntil,now()+60000)});
        return finish(res,flow,{ticket});
      } catch { return finish(res,flow,{error:'provider'}); }
    }
    if (req.method==='POST' && url.pathname==='/desktop/redeem') {
      const ticket=req.headers['x-kanshan-ticket'], grant=tickets.get(ticket);
      if (!grant || !validKey(key) || proofHash(key)!==grant.challenge) return reply(res,401,'桌面登录凭据已失效。');
      tickets.delete(ticket);
      const sessionId=randomKey();
      sessions.set(sessionId,{token:grant.token,profile:grant.profile,until:grant.tokenUntil});
      return reply(res,200,{sessionId,profile:grant.profile,expiresAt:grant.tokenUntil,collectionsEnabled:Boolean(accessSecret)});
    }
    if (url.pathname==='/desktop/logout' && req.method==='POST') {
      sessions.delete(key);
      return reply(res,200,{ok:true});
    }
    if (url.pathname==='/desktop/collections' && req.method==='GET') {
      if (!session) return reply(res,401,'登录已到期，请重新登录知乎。');
      if (!accessSecret) return reply(res,503,'作品方尚未开通收藏接口。');
      try {
        const data=await provider('https://developer.zhihu.com/api/v1/user/collections?Limit=10',{headers:{
          Authorization:'Bearer '+accessSecret,'X-OAuth-Token':session.token,'X-Request-Timestamp':String(Math.floor(now()/1000))}});
        if (data.Code===20001) throw Object.assign(new Error(),{status:401});
        if (data.Code!==0 || !Array.isArray(data.Data?.Items)) return reply(res,502,'知乎暂未返回收藏列表。');
        const items=[];
        for (const row of data.Data.Items.slice(0,10)) {
          let link;
          try { link=new URL(row.Url); } catch { continue; }
          if (link.protocol!=='https:' || !['www.zhihu.com','zhihu.com','zhuanlan.zhihu.com'].includes(link.host) || link.username || link.password) continue;
          items.push({title:String(row.Title || '知乎收藏').slice(0,160),url:link.href});
        }
        return reply(res,200,{items});
      } catch (error) {
        if ([401,403].includes(error.status)) { sessions.delete(key);return reply(res,401,'授权已失效，请重新登录知乎。'); }
        return reply(res,502,'暂时无法读取知乎收藏。');
      }
    }
    reply(res,404,'没有这个接口。');
  }
  return {handler:(req,res)=>{handle(req,res).catch(()=>reply(res,500,'登录服务暂不可用。'));},
    close(){clearInterval(sweeper);maps.forEach(map=>map.clear());}};
}

if (require.main===module) {
  const env=process.env;
  const service=createLoginService({appId:env.ZHIHU_OAUTH_APP_ID,appKey:env.ZHIHU_OAUTH_APP_KEY,
    redirectUri:env.ZHIHU_OAUTH_REDIRECT_URI,accessSecret:env.ZHIHU_ACCESS_SECRET});
  http.createServer(service.handler).listen(Number(env.PORT || 8789),'127.0.0.1');
}
module.exports={createLoginService};
