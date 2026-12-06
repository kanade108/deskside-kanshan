const http=require('node:http');
const {randomBytes,createHash}=require('node:crypto');
const {sourceURL,relevance}=require('./zhihu.cjs');

// The native app holds only the publisher's short-lived session in memory.
// The service verifies the callback and holds all Zhihu tokens and keys.
function createZhihuAccount({origin=process.env.KANSHAN_ZHIHU_LOGIN_ORIGIN,openExternal,fetchImpl=fetch,now=Date.now}) {
  let base='', session=null, pending=null, notice='';
  try {
    const url=new URL(origin);
    if (url.protocol==='https:' && url.pathname==='/' && !url.username && !url.password && !url.search && !url.hash) base=url.origin;
  } catch {}
  function status() {
    if (session && session.expiresAt<=now()) { session=null;notice='登录已到期，可以重新登录。'; }
    return {configured:Boolean(base),state:session?'signed-in':pending?'pending':'signed-out',name:session?.name || '',
      collectionsEnabled:Boolean(session?.collectionsEnabled),message:notice};
  }
  async function service(path,options) {
    let response;
    try { response=await fetchImpl(base+path,{...options,redirect:'error',signal:AbortSignal.timeout(12000)}); }
    catch { throw new Error('连接知乎登录服务失败，请检查网络后重试。'); }
    if (response.status===401) throw Object.assign(new Error('登录已失效，请重新登录知乎。'),{expired:true});
    if (!response.ok) throw new Error('知乎登录服务暂不可用，请稍后重试。');
    try { return await response.json(); } catch { throw new Error('登录服务返回了无法读取的结果。'); }
  }
  function endLogin(flow,message='') {
    if (flow!==pending || !flow) return;
    pending=null;notice=message;
    clearTimeout(flow.timer);
    flow.server.close();
    flow.server.closeAllConnections();
  }
  async function login() {
    if (!base) throw new Error('作品方尚未配置知乎登录服务。公共讨论仍可使用。');
    if (status().state!=='signed-out') return status();
    notice='';
    const verifier=randomBytes(32).toString('base64url'), challenge=createHash('sha256').update(verifier).digest('base64url');
    const server=http.createServer();
    const flow={server,consumed:false};
    pending=flow;
    server.on('request',async(req,res)=>{
      const finish=(code,text)=>{res.writeHead(code,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store',
        'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});res.end(text);};
      const address=server.address();
      if (!address || req.headers.host!=='127.0.0.1:'+address.port || req.method!=='GET') return finish(404,'没有这个地址。');
      let url;
      try { url=new URL(req.url,'http://127.0.0.1'); } catch { return finish(400,'无效的回调。'); }
      if (pending!==flow || flow.consumed || url.pathname!=='/zhihu-result' || url.searchParams.get('challenge')!==challenge)
        return finish(400,'无法确认这次登录。');
      const ticket=url.searchParams.get('ticket'), error=url.searchParams.get('error');
      if (!error && !/^[\w-]{43}$/.test(ticket || '')) return finish(400,'无效的登录回执。');
      flow.consumed=true;
      let message='';
      try {
        if (error) throw new Error(error==='denied'?'本次授权已取消。':'知乎未能完成授权，请稍后重试。');
        const data=await service('/desktop/redeem',{method:'POST',headers:{Authorization:'Bearer '+verifier,'X-Kanshan-Ticket':ticket}});
        if (pending!==flow) return;
        if (!/^[\w-]{43}$/.test(data.sessionId || '') || !data.profile?.name || !Number.isFinite(data.expiresAt) || data.expiresAt<=now())
          throw new Error('登录服务未确认当前用户。');
        session={id:data.sessionId,name:String(data.profile.name).slice(0,100),expiresAt:data.expiresAt,collectionsEnabled:data.collectionsEnabled===true};
      } catch (err) { message=err.message; }
      if (pending!==flow) return;
      res.once('finish',()=>endLogin(flow,message));
      finish(message?400:200,message || '知乎登录成功。现在可以关掉这个页面，回到看山手帐。');
    });
    try {
      await new Promise((resolve,reject)=>{
        server.once('error',reject);
        server.once('close',resolve);
        server.listen(0,'127.0.0.1',resolve);
      });
      if (pending!==flow) return status();
      flow.timer=setTimeout(()=>endLogin(flow,'本次登录已超时，可以重新登录。'),5*60000);flow.timer.unref();
      const url=new URL('/desktop/connect',base);
      url.search=new URLSearchParams({port:String(server.address().port),challenge}).toString();
      await openExternal(url.href);
    } catch {
      endLogin(flow,'未能打开授权页面，请重试。');
      throw new Error('未能打开授权页面，请重试。');
    }
    return status();
  }
  async function logout() {
    const current=session;
    endLogin(pending);session=null;notice='';
    if (current) await service('/desktop/logout',{method:'POST',headers:{Authorization:'Bearer '+current.id}});
    return status();
  }
  async function collections() {
    if (status().state!=='signed-in') throw new Error('请先登录需要查看收藏的知乎账号。');
    if (!session.collectionsEnabled) throw new Error('作品方尚未配置知乎收藏接口。');
    const current=session;
    try {
      const data=await service('/desktop/collections',{headers:{Authorization:'Bearer '+current.id}});
      if (session!==current || status().state!=='signed-in') throw new Error('知乎账号已退出。');
      if (!Array.isArray(data?.items)) throw new Error('知乎没有返回可读的收藏。');
      return data.items.slice(0,10).filter(item=>sourceURL(item?.url)).map(item=>({url:item.url,title:String(item.title || '知乎收藏').slice(0,160)}));
    } catch (error) {
      if (session===current && error.expired) {session=null;notice=error.message;}
      throw error;
    }
  }
  async function favorites(query) {
    const items=await collections();
    const score=relevance(query);
    const entries=query?items.map(item=>({item,rank:score(item.title)})).filter(row=>row.rank>=.65)
      .sort((a,b)=>b.rank-a.rank).map(row=>row.item):items;
    return {kind:'zhihu',mode:'favorites',query:query || '近期收藏',scope:'已授权账号最近 '+items.length+' 条公开收藏',
      entries:entries.slice(0,5).map(item=>({...item,author:'',summary:''}))};
  }
  return {usesAccount:Boolean(origin),status,login,collections,favorites,logout,
    cancel(){endLogin(pending,'本次登录已取消。');return status();},close(){endLogin(pending);session=null;}};
}
module.exports={createZhihuAccount};
