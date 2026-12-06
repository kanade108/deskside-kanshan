const test=require('node:test');
const assert=require('node:assert/strict');
const {fixtureEndpoint,isolateElectron}=require('./electron-isolation.cjs');

test('a native test prompt stays silent, cancels by default, and only accepts one matching fixture',async()=>{
  const unexpected=()=>assert.fail('test reached an actual native service');
  const dialog={showMessageBox:unexpected,showMessageBoxSync:unexpected,showOpenDialog:unexpected,showSaveDialog:unexpected};
  const host={fetch:unexpected},shell={openExternal:unexpected};
  let filter,intercept;
  const session={defaultSession:{webRequest:{onBeforeRequest:(f,cb)=>{filter=f;intercept=cb;}}}};
  const isolation=isolateElectron({dialog,shell,session,app:{whenReady:async()=>{}}},host);
  const options={title:'图片发送授权',message:'允许「聊天附图与读屏」向这个地址发送画面吗？',
    detail:fixtureEndpoint+'\n\n合成验收',buttons:['允许此用途','暂不允许'],cancelId:1};
  const respond=async o=>(await dialog.showMessageBox({},o)).response;
  assert.equal(await respond(options),1);
  for(const detail of [fixtureEndpoint+'/other',fixtureEndpoint.replace('example.invalid','other.invalid')]){
    isolation.allowNextImage('manual');
    assert.equal(await respond({...options,detail}),1);
    assert.equal(await respond(options),1);
  }
  isolation.allowNextImage('watch');
  assert.equal(await respond(options),1);
  isolation.allowNextImage('manual');
  assert.equal(await respond(options),0);
  assert.equal(dialog.showMessageBoxSync(options),1);
  assert.equal((await dialog.showOpenDialog()).canceled,true);
  assert.equal((await dialog.showSaveDialog()).canceled,true);
  await assert.rejects(respond({title:'陌生提示',buttons:['继续']}),/取消操作/);
  await assert.rejects(host.fetch(fixtureEndpoint),/未连接网络/);
  await assert.rejects(shell.openExternal('https://example.invalid'),/外部链接/);
  assert.ok(filter.urls.includes('https://*/*'));
  let blocked;
  intercept({url:fixtureEndpoint},response=>{blocked=response.cancel;});
  assert.equal(blocked,true);
});
