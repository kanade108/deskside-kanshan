const {test}=require('node:test');
const assert=require('node:assert/strict');
const {displayImage,windowImage}=require('../src/window-image.cjs');
const {capture,readTarget}=require('../src/manual-screen.cjs');
const {ScreenObserver,guardedDisplayFrame,createSelectionPause}=require('../src/screen-observer.cjs');

function fixture(scenario, image) {
  const bounds={x:-1280,y:0,width:1280,height:720};
  const external={id:48,bounds,scaleFactor:1.5}, other={id:9,bounds:{x:0,y:0,width:800,height:600},scaleFactor:1};
  const target={handle:'8',app:'editor',title:'草稿',pid:18,born:'19',monitorPoint:{x:-900,y:300},monitor:'left',front:true};
  let captured=0,encoded=0,inspections=0;
  const pixels=image || {isEmpty:()=>false,toJPEG(){encoded++;return Buffer.from('external');}};
  const screen={getAllDisplays:()=>[other,external],getPrimaryDisplay:()=>other,screenToDipPoint:p=>p,
    getDisplayNearestPoint:p=>p.x<0?external:other,
    dipToScreenRect:(_,r)=>r===bounds?{x:-1920,y:0,width:1920,height:1080}:r};
  const runtime={screen,desktopCapturer:{async getSources(){
    captured++;
    return [{display_id:'9',thumbnail:{isEmpty(){throw Error('wrong monitor');}}},{display_id:'48',thumbnail:pixels}];
  }}};
  const privacy={signal:new AbortController().signal,locked:()=>false,blockedApps:()=>new Set(['private']),
    inspect:async()=>{
      inspections++;
      const privateWin={handle:'11',app:'private',title:'',front:false,bounds:[-1500,100,-1300,500]};
      if (scenario==='other-display') privateWin.bounds=[5,10,450,400];
      if (scenario==='minimized') privateWin.minimized=true;
      if (scenario==='after' && captured===0) return [target];
      return [target,privateWin];
    }};
  const foreground=async()=>target;
  return {runtime,privacy,target,foreground,counts:()=>[captured,encoded,inspections]};
}

test('automatic and one-off display actions refuse nonforeground private windows before encoding any pixels',async()=>{
  for(const mode of ['auto','manual']){
    for(const scenario of ['before','after','other-display','minimized']){
      const {runtime,privacy,target,foreground,counts}=fixture(scenario);
      const work=mode==='auto'?guardedDisplayFrame({...privacy,expectedHandle:target.handle,foreground,
        read:t=>displayImage(t,{highResolution:false,privacy,runtime})}):
        capture({...privacy,scope:'display',foreground,read:(t,scope)=>readTarget(t,scope,privacy,{runtime})});
      if (scenario==='before' || scenario==='after') {
        await assert.rejects(work,/隐私窗口/);
        assert.deepEqual(counts(),scenario==='before'?[0,0,1]:[1,0,2]);
      } else {
        const result=await work;
        assert.equal(mode==='auto'?result.toString():Buffer.from(result.split(',')[1],'base64').toString(),'external');
        assert.deepEqual(counts(),[1,1,2]);
      }
    }
  }
});

test('automatic display and window sampling share one resized JPEG between storage and inference',async()=>{
  for(const scope of ['display','window']) {
    let encodes=0,archived,sent;
    const expected=Buffer.from('synthetic small JPEG');
    const pixels={isEmpty:()=>false,getSize:()=>({width:1920,height:1080}),
      toJPEG:()=>assert.fail('encoded full-size capture'),
      resize({width,height}) {
        if(width===48) return {toBitmap:()=>Buffer.alloc(48*27*4,255)};
        assert.deepEqual([width,height],[1280,720]);
        return {toJPEG(){encodes++;return expected;}};
      }};
    const {runtime,privacy,target}=fixture('minimized',pixels);
    if(scope==='window') runtime.desktopCapturer.getSources=async()=>[{id:'window:8:0',name:target.title,thumbnail:pixels}];
    const observer=new ScreenObserver({
      read:segment=>scope==='display' ? displayImage(segment,{highResolution:true,quality:'compact',privacy,runtime}) :
        windowImage(segment,{quality:'compact',runtime}),
      sampled:frame=>{archived=frame.image;}, infer:async frame=>{sent=frame.image;},
      record(){}, failed:error=>assert.fail(error),
    });
    await observer.tick({...target,captureTitle:target.title},1000,6,()=>true);
    assert.equal(archived,expected);
    assert.equal(sent,expected);
    assert.equal(encodes,1);
  }
});

test('opening the picker aborts in-flight background pixels, remains paused through dialog handoff, and resumes on final close',async()=>{
  let finishRead,stopSpeaking=0,frames=0;
  const observer=new ScreenObserver({read:()=>new Promise(resolve=>{finishRead=resolve;}),
    sampled:()=>{frames++;},infer:async()=>({}),record(){},failed:e=>assert.fail(e)});
  const pause=createSelectionPause(()=>{observer.reset();stopSpeaking++;});
  const current=()=>!pause.active,segment={handle:'frame',id:1};
  const work=observer.tick(segment,1000,6,current);
  const dialogClose=pause.hold(),overlayClose=pause.hold();
  assert.equal(stopSpeaking,1);dialogClose();dialogClose();
  assert.equal(pause.active,true);finishRead(Buffer.from('before'));await work;
  assert.equal(frames,0);overlayClose();assert.equal(pause.active,false);
  const next=observer.tick(segment,8000,6,current);finishRead(Buffer.from('after'));await next;
  assert.equal(frames,1);
});
