const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {createLoginService}=require('../services/zhihu-login.cjs');
const {createZhihuAccount}=require('../src/zhihu-account.cjs');
const {DeskWorkflow}=require('../src/desk-workflow.cjs');

async function setup(t,{accept=true,accessSecret='test-developer',options={}}={}) {
  const calls=[];
  const service=createLoginService({
    appId:'test-app',appKey:'test-app-key',redirectUri:'https://login.example/approved?channel=kanshan',
    accessSecret,fetchImpl:async(url,opt)=>{
      calls.push({url,opt});
      if (url.endsWith('/access_token')) {
        assert.equal(opt.body.get('app_key'),'test-app-key');assert.equal(opt.body.get('code'),'test-code');
        return Response.json({code:20000,data:{access_token:'user-authorized',expires_in:300}});
      }
      if (url.endsWith('/user')) {
        assert.equal(opt.headers.Authorization,'Bearer user-authorized');
        return new Response(accept?'{"uid":969570047710216201,"fullname":"测试昵称","phone":"redacted"}':'{"code":404,"data":"User does not exist"}');
      }
      assert.equal(opt.headers['X-OAuth-Token'],'user-authorized');assert.equal(opt.headers.Authorization,'Bearer '+accessSecret);
      return Response.json({Code:0,Data:{Items:[{Title:'认知心理学',Url:'https://www.zhihu.com/question/222'},{Title:'另一条',Url:'https://invalid.example'}]}});
    },...options});
  const server=http.createServer(service.handler);
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const local='http://127.0.0.1:'+server.address().port, base='https://login.example';
  const fetchRelay=(url,init)=>fetch(local+String(url).slice(base.length),{...init,redirect:'manual'});
  let browserURL='';
  const app=createZhihuAccount({origin:base,fetchImpl:fetchRelay,openExternal:async url=>{browserURL=url;}});
  t.after(()=>{app.close();service.close();server.close();server.closeAllConnections();});
  async function authorize() {
    assert.equal((await app.login()).state,'pending');
    const response=await fetchRelay(browserURL);assert.equal(response.status,303);
    const toZhihu=new URL(response.headers.get('location'));
    assert.equal(toZhihu.origin+toZhihu.pathname,'https://openapi.zhihu.com/authorize');
    assert.equal(toZhihu.searchParams.get('app_id'),'test-app');
    assert.equal(toZhihu.searchParams.has('app_key'),false);
    const cookie=response.headers.get('set-cookie').split(';')[0];
    const callback=new URL(toZhihu.searchParams.get('redirect_uri'));
    callback.searchParams.set('authorization_code','test-code');
    return {cookie,callback,state:toZhihu.searchParams.get('state')};
  }
  return {authorize,app,fetchRelay,calls,getBrowserUrl:()=>browserURL};
}

test('official OAuth callback is bound to this browser and the initiating desktop; only public profile reaches the UI',async t=>{
  const {authorize,app,fetchRelay,calls}=await setup(t);
  const {cookie,callback,state}=await authorize();
  assert.equal((await fetchRelay(callback,{headers:{cookie}})).status,400);
  callback.searchParams.set('state',state);
  assert.equal((await fetchRelay(callback)).status,400);
  assert.equal(calls.length,0);
  const response=await fetchRelay(callback,{headers:{cookie}});
  assert.equal(response.status,303);const local=new URL(response.headers.get('location'));
  assert.equal(local.hostname,'127.0.0.1');assert.equal(local.href.includes('user-authorized'),false);
  const bad=await fetchRelay('https://login.example/desktop/redeem',{method:'POST',headers:{
    Authorization:'Bearer '+'z'.repeat(43),'X-Kanshan-Ticket':local.searchParams.get('ticket')}});
  assert.equal(bad.status,401);
  assert.equal((await fetch(local)).status,200);
  assert.deepEqual(app.status(),{configured:true,state:'signed-in',name:'测试昵称',collectionsEnabled:true,message:''});
  assert.equal((await fetchRelay(callback,{headers:{cookie}})).status,400);
  assert.equal(calls.length,2);
  assert.deepEqual(await app.collections(),[{title:'认知心理学',url:'https://www.zhihu.com/question/222'}]);
  assert.equal((await app.favorites('音乐')).entries.length,0);
  assert.equal((await app.logout()).state,'signed-out');
  await assert.rejects(app.collections(),/先登录/);
});

test('provider refusal, invalid user, and cancellation each leave the desktop signed out',async t=>{
  const {authorize,app,fetchRelay}=await setup(t,{accept:false});
  for (const denied of [true,false]) {
    const {cookie,callback,state}=await authorize();
    callback.searchParams.set('state',state);if (denied) callback.searchParams.set('error','access_denied');
    const redirect=await fetchRelay(callback,{headers:{cookie}});
    const local=await fetch(redirect.headers.get('location'));
    assert.equal(local.status,400);assert.equal(app.status().state,'signed-out');
    assert.match(app.status().message,denied?/取消/:/未能/);
  }
  await app.login();assert.equal(app.cancel().state,'signed-out');
});

test('unconfigured service stays in guest mode without opening a browser; configured discussions never query a different CLI account',async()=>{
  const guest=createZhihuAccount({origin:'',openExternal(){throw new Error('must not open');}});
  assert.equal(guest.status().configured,false);await assert.rejects(guest.login(),/尚未配置/);
  const account=createZhihuAccount({origin:'https://login.example'});
  const workflow=new DeskWorkflow({account,lookup(){throw new Error('incorrect CLI fallback');}});
  await assert.rejects(workflow.run({action:'zhihu',mode:'favorites'},{text:'看看我的知乎收藏'}),/先登录/);
});

test('a server-side session expiry clears the desktop account without reading the CLI credential',async t=>{
  let timestamp=Date.now();
  const {authorize,app,fetchRelay,calls}=await setup(t,{options:{now:()=>timestamp}});
  const {cookie,callback,state}=await authorize();
  callback.searchParams.set('state',state);
  const response=await fetchRelay(callback,{headers:{cookie}});
  assert.equal((await fetch(response.headers.get('location'))).status,200);
  timestamp+=301000;
  await assert.rejects(app.collections(),/失效/);
  assert.equal(app.status().state,'signed-out');assert.equal(calls.length,2);
});

test('cancelling before the loopback port opens settles the button request and never launches a browser',async()=>{
  let opened=false;
  const app=createZhihuAccount({origin:'https://login.example',openExternal(){opened=true;}});
  const inFlight=app.login();
  app.cancel();
  assert.equal((await inFlight).state,'signed-out');assert.equal(opened,false);
});
