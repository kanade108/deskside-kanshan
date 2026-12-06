const test=require('node:test');
const assert=require('node:assert/strict');
const {selectableWindows,ensureTarget,behindUtility,displaySnapshot}=require('../src/selection.cjs');

test('manual screen preview rechecks the chosen monitor, private windows, lock and layout before returning pixels',async()=>{
  const primary={x:0,y:0,width:1920,height:1080};
  const secondary={x:-2560,y:-160,width:2560,height:1600};
  const normal={handle:'1',app:'editor',title:'草稿',bounds:[-2000,0,-800,1200]};
  const privateApp={handle:'2',app:'ignored',title:'同一窗口',bounds:[10,0,800,800]};
  const image={isEmpty:()=>false,toJPEG:()=>Buffer.from('fixture')};
  async function read(before,after,{lock=false,resize=false,detach=false,abort=false}={}) {
    let steps=0,reads=0; const controller=new AbortController();
    const value=await displaySnapshot({id:'3',signal:controller.signal,locked:()=>lock&&reads>0,blockedApps:()=>new Set(['ignored']),
      displayInfo:id=>{assert.equal(id,'3');return detach&&reads?null:{id,label:'第二显示器',pixels:resize&&reads?primary:secondary,scaleFactor:1.5};},
      inspect:async()=>{steps++;return steps===1?before:after;},
      read:async info=>{reads++;assert.deepEqual(info.pixels,secondary);if(abort)controller.abort();return image;}});
    assert.equal(steps,2);return value.frame;
  }
  const ok=[normal,privateApp];assert.ok((await read(ok,ok)).startsWith('data:image/jpeg;base64,'));
  const touching={...privateApp,bounds:[-1,0,500,400]};
  for(const bad of [touching,{...normal,title:'Password manager'},{...normal,protection:1},{...privateApp,bounds:null}]){
    await assert.rejects(read(ok,[normal,bad]),/隐私窗口/);await assert.rejects(read([normal,bad],ok),/隐私窗口/);
  }
  assert.ok(await read(ok,[normal,{...touching,minimized:true}]));
  await assert.rejects(read(ok,ok,{lock:true}),/锁定/);
  await assert.rejects(read(ok,ok,{resize:true}),/改变|隐私窗口/);
  await assert.rejects(read(ok,ok,{detach:true}),/断开/);
  await assert.rejects(read(ok,ok,{abort:true}),/abort/i);
});

test('chooser keeps separate Edge pages and real app windows; excludes auxiliary, protected and private surfaces',()=>{
  const edge={handle:'1',pid:29,born:'123',app:'msedge',title:'搜索栏 - Microsoft Edge'};
  const second={...edge,handle:'2',title:'41,950 BTC USDT | 欧易 - Microsoft Edge'};
  const rows=[{...edge,title:'搜索栏'},{...edge,app:'NVIDIA Share',title:'NVIDIA GeForce Overlay'},
    {...edge,utility:true},edge,second,{...edge,hidden:true},{...edge,protection:1},
    {...edge,title:'InPrivate'},{...edge,app:'private'},{...edge,pid:process.pid}];
  assert.deepEqual(selectableWindows(rows,new Set(['private'])),[edge,second]);
  assert.throws(()=>ensureTarget(edge,{...edge,protection:1},new Set()),/保护/);
});

test('quick selection steps past only assistant or utility windows on the same monitor, never past a privacy barrier',()=>{
  const helper={handle:'1',pid:29,born:'123',app:'msedge',title:'搜索栏',monitor:'left'};
  const right={...helper,handle:'2',title:'普通文档',monitor:'right'};
  const target={...helper,handle:'3',title:'BTC USDT'};
  const blocked=new Set(['secret']);
  assert.deepEqual(behindUtility(helper,[helper,right,target],blocked),target);
  for(const change of [{app:'secret'},{title:'InPrivate'},{protection:1},{minimized:true},{hidden:true}])
    assert.throws(()=>behindUtility(helper,[helper,{...target,...change},target],blocked));
});
