const test=require('node:test');
const assert=require('node:assert/strict');
const {ImagePermissions}=require('../src/image-permissions.cjs');
const {complete,setImageRequestGuard}=require('../src/vision.cjs');
const {VisualMemory}=require('../src/visual-memory.cjs');

test('image requests require the saved destination and purpose, on every send; revocation cancels an in-flight upload',async t=>{
  const saved=new Map([['preferences',{consent:true,vision:{enabled:true}}]]);
  const timeline={setting:k=>saved.get(k),setSetting:(k,v)=>saved.set(k,v)};
  let endpoint='https://model.invalid/v1/chat/completions',locked=false,recording=false;
  const policy=new ImagePermissions(timeline,()=>endpoint,()=>locked,()=>recording);
  setImageRequestGuard((...args)=>policy.signal(...args));
  t.after(()=>setImageRequestGuard(undefined));
  const messages=[{role:'user',content:[{type:'text',text:'合成测试'},{type:'image_url',image_url:{url:'data:image/jpeg;base64,AA=='}}]}];
  let sends=0,last;
  const request=async(_url,options)=>{sends++;last=options;return Response.json({choices:[{message:{content:'好'}}]});};
  const options={config:{endpoint,model:'test'},key:'test',request,messages};
  for(const purpose of ['观察','主动搭话','聊天','回忆','盯梢']) await assert.rejects(complete({...options,purpose}),/尚未允许/);
  assert.equal(sends,0);
  await complete({...options,purpose:'聊天',messages:[{role:'user',content:'你好'}]});
  assert.equal(sends,1);
  policy.set(endpoint,'manual',true);
  await complete({...options,purpose:'聊天'});
  assert.equal(last.redirect,'error');
  assert.equal(last.signal.aborted,false);
  policy.set(endpoint,'manual',false);
  assert.equal(last.signal.aborted,true);
  policy.set(endpoint,'auto',true);
  await assert.rejects(complete({...options,purpose:'观察'}),/已暂停/);
  recording=true;
  await complete({...options,purpose:'回忆',imageUse:'auto'});
  await assert.rejects(complete({...options,purpose:'回忆'}),/尚未允许/);
  locked=true;
  await assert.rejects(complete({...options,purpose:'主动搭话'}),/锁定/);
  locked=false;
  const previous=endpoint;
  policy.reset();endpoint='https://replacement.invalid/v1/chat/completions';
  assert.throws(()=>policy.set(previous,'auto',true),/已变化/);
  await assert.rejects(complete({...options,purpose:'观察'}),/尚未允许/);
  endpoint=previous;
  assert.deepEqual(policy.state().allowed,[]);
  assert.equal(sends,3);
});

test('an explicit deep recall with unapproved originals uses captions without decrypting frames',async t=>{
  let requests=0;
  const memory=new VisualMemory(':memory:',{request:async({messages})=>{
    requests++;
    assert.ok(!JSON.stringify(messages).includes('image_url'));
    assert.ok(JSON.stringify(messages).includes('已整理参考文献'));
    return JSON.stringify({reply:'文字足迹中记录了整理参考文献。',sources:[]});
  }});
  t.after(()=>memory.close());
  memory.add(2000,Buffer.from('fixture'),'已整理参考文献');
  memory.frame=()=>assert.fail('image bytes must not be opened');
  const result=await memory.recall({full:true,requireImages:true,imageAccess:false,from:1000,to:4000,
    question:'帮我复盘',options:{signal:new AbortController().signal}});
  assert.equal(result.basis,'text');assert.equal(result.imageCount,0);assert.match(result.reply,/只使用文字/);assert.equal(requests,1);
});
