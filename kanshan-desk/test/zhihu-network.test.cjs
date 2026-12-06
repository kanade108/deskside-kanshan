const test = require('node:test');
const assert = require('node:assert/strict');
const {queryZhihu} = require('../src/zhihu.cjs');

const hot = {mode:'hot'};
const good = {stdout:JSON.stringify({Code:0,Data:{Items:[{Title:'恢复后的结果',Url:'https://www.zhihu.com/question/123'}]}})};
const cliFailure = (code, output, extra={}) => Object.assign(new Error('private test diagnostic'), {
  code, stdout:typeof output==='string' ? output : JSON.stringify(output), stderr:'private test diagnostic', ...extra,
});

test('Zhihu shows network, timeout, quota and auth failures separately, without leaking CLI output',async()=>{
  const cases=[
    [cliFailure(5,{ok:false,error:{code:'NETWORK_ERROR'}}),/网络连接/],
    [cliFailure(5,{ok:false,error:{code:'TIMEOUT'}}),/超时/],
    [cliFailure(4,{Code:30001}),/限流/],
    [cliFailure(4,{Code:30002}),/额度已用完/],
    [cliFailure(3,{Code:20001}),/授权/],
    [cliFailure(7,{ok:false,error:{code:'KEYCHAIN_UNAVAILABLE'}}),/凭据/],
    [cliFailure(4,''),/限流|额度/],
    [cliFailure(5,'{partial'),/网络|超时/],
    [cliFailure(null,'',{killed:true,signal:'SIGTERM'}),/超时/],
  ];
  for (const [error,expected] of cases){
    let attempts=0;
    const run=async()=>{if(++attempts===1)throw error;return good;};
    await assert.rejects(queryZhihu(hot,undefined,run),e=>expected.test(e.message)&&!e.message.includes('private'));
    assert.equal(attempts,1);
    assert.equal((await queryZhihu(hot,undefined,run)).entries[0].title,'恢复后的结果');
  }
});

test('Zhihu never starts a cancelled query or accepts an empty process response as success',async()=>{
  let started=0;
  await assert.rejects(queryZhihu(hot,AbortSignal.abort(),async()=>{started++;return good;}),{name:'AbortError'});
  assert.equal(started,0);
  for(const stdout of ['null','{}','[]','{"Code":0}','bad']) {
    await assert.rejects(queryZhihu(hot,undefined,async()=>({stdout})),e=>!(e instanceof TypeError) && /知乎/.test(e.message));
  }
});
