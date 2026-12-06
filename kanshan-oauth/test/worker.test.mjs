import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomBytes} from 'node:crypto';
import {createOAuthWorker} from '../src/worker.mjs';
import desktop from '../../kanshan-desk/src/zhihu-account.cjs';

const migration=await readFile(new URL('../migrations/0001_oauth.sql',import.meta.url),'utf8');
const origin='https://login.example';
const randomKey=()=>randomBytes(32).toString('base64url');
const digest=value=>createHash('sha256').update(value).digest('base64url');
function fixture(t) {
  const database=new DatabaseSync(':memory:');
  database.exec(migration);
  t.after(()=>database.close());
  function prepared(sql,values=[]) {
    return {
      bind(...args){return prepared(sql,args);},
      async all(){return {results:database.prepare(sql).all(...values)};},
      async first(){return database.prepare(sql).get(...values) || null;},
      async run(){database.prepare(sql).run(...values);}
    };
  }
  const env={DB:{prepare:prepared,async batch(all){database.exec('BEGIN');try{for(const s of all) await s.run();database.exec('COMMIT');}
    catch(err){database.exec('ROLLBACK');throw err;}}},
    ZHIHU_OAUTH_APP_ID:'fixture-app',ZHIHU_OAUTH_APP_KEY:'fixture-secret',ZHIHU_OAUTH_REDIRECT_URI:origin+'/zhihu/callback?channel=desktop',
    ZHIHU_ACCESS_SECRET:'fixture-developer-token',KANSHAN_SESSION_KEY:randomKey()};
  let now=Date.now(), revoked=false;
  const calls=[];
  async function provider(url,options) {
    calls.push(url);
    if (url.endsWith('/access_token')) {
      assert.equal(options.body.get('app_key'),env.ZHIHU_OAUTH_APP_KEY);
      assert.equal(options.body.get('redirect_uri'),env.ZHIHU_OAUTH_REDIRECT_URI);
      return Response.json({data:{access_token:'token-'+options.body.get('code'),expires_in:120},code:20000});
    }
    if (url.endsWith('/user')) {
      const name=options.headers.Authorization.substring('Bearer token-'.length);
      return new Response('{"uid":969570047710216201,"fullname":'+JSON.stringify(name)+'}');
    }
    assert.match(options.headers['X-OAuth-Token'],/^token-/);
    assert.equal(options.headers.Authorization,'Bearer fixture-developer-token');
    if (revoked) return new Response('',{status:401});
    return Response.json({Code:0,Data:{Items:[{Title:'读书',Url:'https://www.zhihu.com/question/12345'},{Url:'https://invalid.example'}]}});
  }
  const worker=createOAuthWorker({clock:()=>now,fetchImpl:provider});
  const req=(path,opt={},customEnv=env)=>worker.fetch(new Request(new URL(path,origin),opt),customEnv);
  async function start(port='12345',challenge=digest('v'.repeat(43))) {
    const res=await req('/desktop/connect?'+new URLSearchParams({port,challenge}));
    assert.equal(res.status,303);
    const target=new URL(res.headers.get('location'));
    assert.equal(target.origin+target.pathname,'https://openapi.zhihu.com/authorize');
    assert.equal(target.searchParams.get('app_id'),env.ZHIHU_OAUTH_APP_ID);
    assert.equal([...target.searchParams.values()].includes(env.ZHIHU_OAUTH_APP_KEY),false);
    return {state:target.searchParams.get('state'),cookie:res.headers.get('set-cookie').split(';')[0]};
  }
  async function callback(flow,name='看山') {
    const url=new URL(env.ZHIHU_OAUTH_REDIRECT_URI);
    url.searchParams.set('state',flow.state);url.searchParams.set('authorization_code',name);
    return req(url,{headers:{Cookie:flow.cookie}});
  }
  return {database,env,calls,start,callback,req,advance:ms=>{now+=ms;},revoke:()=>{revoked=true;}};
}

test('missing configuration is visible without triggering authorization or touching Zhihu',async t=>{
  const {req,env,calls}=fixture(t);
  const partial={...env,ZHIHU_OAUTH_APP_KEY:''};
  const health=await (await req('/healthz',{},partial)).json();
  assert.deepEqual(health,{service:'kanshan-zhihu-login',alive:true,configured:false,storageReady:true});
  assert.equal((await req('/desktop/connect?port=23456',{},partial)).status,503);
  assert.equal((await (await req('/healthz')).json()).configured,true);
  assert.equal((await (await req('/healthz',{},{})).json()).storageReady,false);
  assert.equal(calls.length,0);
});

test('state, cookie, proof, and expiry bind an encrypted ticket to one desktop session and one user',async t=>{
  const {database,calls,start,callback,req,revoke}=fixture(t);
  const proof=randomKey(), flow=await start('23456',digest(proof));
  assert.equal((await callback({...flow,state:''})).status,400);
  assert.equal((await callback({...flow,cookie:'bad-cookie'})).status,400);
  assert.equal(calls.length,0);
  const both=await Promise.all([callback(flow),callback(flow)]);
  assert.deepEqual(both.map(x=>x.status).sort(),[303,400]);
  const local=new URL(both.find(x=>x.status===303).headers.get('location'));
  const ticket=local.searchParams.get('ticket');
  assert.equal(local.origin,'http://127.0.0.1:23456');
  assert.equal(local.searchParams.get('challenge'),digest(proof));
  const stored=database.prepare('SELECT * FROM oauth_grant').get();
  assert.equal(stored.ticket_hash,digest(ticket));assert.ok(!JSON.stringify(stored).includes('token-看山'));
  const redeem=(verifier)=>req('/desktop/redeem',{method:'POST',headers:{'X-Kanshan-Ticket':ticket,Authorization:'Bearer '+verifier}});
  assert.equal((await redeem(randomKey())).status,401);
  const results=await Promise.all([redeem(proof),redeem(proof)]);
  assert.deepEqual(results.map(x=>x.status).sort(),[200,401]);
  const account=await results.find(x=>x.ok).json();
  assert.deepEqual(account.profile,{name:'看山'});assert.equal(account.collectionsEnabled,true);
  assert.equal(database.prepare('SELECT session_hash FROM oauth_grant').get().session_hash,digest(account.sessionId));
  const headers={Authorization:'Bearer '+account.sessionId};
  assert.equal((await req('/desktop/collections',{headers:{Authorization:'Bearer '+randomKey()}})).status,401);
  assert.deepEqual(await (await req('/desktop/collections',{headers})).json(),{items:[{title:'读书',url:'https://www.zhihu.com/question/12345'}]});
  revoke();
  assert.equal((await req('/desktop/collections',{headers})).status,401);
  assert.equal(database.prepare('SELECT COUNT(*) AS n FROM oauth_grant').get().n,0);
});

test('an actual desktop loopback callback interoperates with the Worker, including explicit logout',async t=>{
  const {req,env,callback,start}=fixture(t);
  let external;
  const account=desktop.createZhihuAccount({origin,fetchImpl:(url,opt)=>req(url,opt),openExternal:async url=>{external=new URL(url);}});
  t.after(()=>account.close());
  assert.equal((await account.login()).state,'pending');
  const flow=await start(external.searchParams.get('port'),external.searchParams.get('challenge'));
  const redirect=await callback(flow,'小北');
  assert.equal((await fetch(redirect.headers.get('location'))).status,200);
  assert.equal(account.status().name,'小北');
  assert.equal((await account.collections()).length,1);
  assert.equal((await account.logout()).state,'signed-out');
  assert.equal((await env.DB.prepare('SELECT count(*) AS n FROM oauth_grant').first()).n,0);
});

test('rate limits, expired flows/tickets and invalid loopback ports have predictable outcomes',async t=>{
  const {req,database,advance,start,callback}=fixture(t);
  assert.equal((await req('/desktop/connect?port=80&challenge='+randomKey())).status,400);
  const flow=await start();
  advance(301000);
  assert.equal((await callback(flow)).status,400);
  const next=await start();
  const finished=await callback(next);
  const ticket=new URL(finished.headers.get('location')).searchParams.get('ticket');
  advance(61000);
  assert.equal((await req('/desktop/redeem',{method:'POST',headers:{Authorization:'Bearer '+'v'.repeat(43),'X-Kanshan-Ticket':ticket}})).status,401);
  for(let i=0;i<15;i++) await start();
  assert.equal((await req('/desktop/connect?port=45678&challenge='+randomKey())).status,429);
  assert.equal(database.prepare('SELECT count(*) AS n FROM oauth_grant').get().n,0);
  advance(61000);await start();
});
