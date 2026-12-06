const test=require('node:test');
const assert=require('node:assert/strict');
const {ScreenObserver}=require('../src/screen-observer.cjs');
const {classify}=require('../src/vision.cjs');

test('visual sampling survives an offline request, timeout, 429, and body disconnect; only a fresh result is recorded',async()=>{
  let now=10000;
  const requests=[],samples=[],failures=[],saved=[];
  const target={handle:'1',app:'合成窗口',captureTitle:'素材'};
  const request=async(_url,options)=>{
    const payload=JSON.parse(options.body).messages.at(-1).content.at(-1).image_url.url;
    requests.push(Buffer.from(payload.split(',')[1],'base64').toString());
    switch(requests.length) {
      case 1: throw new TypeError('offline');
      case 2: throw new DOMException('test timeout','TimeoutError');
      case 3: return new Response('{}',{status:429,headers:{'Retry-After':'45'}});
      case 4: return {ok:true,json:async()=>{throw new TypeError('body interrupted');}};
      default: return {ok:true,json:async()=>({choices:[{message:{content:'{"category":"aligned","summary":"恢复后的新画面"}'}}]})};
    }
  };
  const observer=new ScreenObserver({clock:()=>now,read:async()=>Buffer.from('frame-'+now),
    sampled:frame=>samples.push(frame.at),failed:(error,until)=>failures.push([error.message,until]),
    record:(frame,result)=>saved.push([frame.at,result.summary]),
    infer:(frame,_previous,signal)=>classify({config:{model:'fixture',endpoint:'https://example.invalid'},key:'fixture',
      image:frame.image,signal,request})});
  async function sample(at) {
    now=at;
    await observer.tick(target,now,2,()=>true);
    await new Promise(resolve=>setImmediate(resolve));
  }
  for(const [index,message] of [/网络/,/超时/,/429/,/连接中断/].entries()){
    await sample(now);
    assert.match(failures[index][0],message);
    const until=failures[index][1];
    assert.ok(until>=now+(index===2?45000:5000));
    await sample(now+2000);
    assert.equal(requests.length,index+1);
    assert.deepEqual(saved,[]);
    now=until;
  }
  await sample(now);
  assert.equal(samples.length,9);assert.equal(requests.length,5);
  assert.equal(requests.at(-1),'frame-'+now);
  assert.deepEqual(saved,[[now,'恢复后的新画面']]);
  await sample(now+2000);
  assert.equal(requests.at(-1),'frame-'+now);
  assert.equal(saved.length,2);
});
