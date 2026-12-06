const {test}=require('node:test');
const assert=require('node:assert/strict');
const {ensureTarget}=require('../src/selection.cjs');
const {assertSamePage,windowLabel}=require('../src/watch-identity.cjs');
const {WatchManager}=require('../src/watch-manager.cjs');

const handle={pid:8134,handle:'1357',born:'54321',app:'msedge'};
const ticker=(price,pair='BTC USDT',tabs=3)=>price+' '+pair+' 现货交易 | 欧易 和另外 '+tabs+' 个页面 - 个人 - Microsoft​ Edge';
const region={x:0.3,y:0.2,w:0.2,h:0.1};
const selected={...handle,label:ticker('41,953.8')+'（选区）',region};

test('browser progress and completion on the same document remain bound while a different document stops capture',()=>{
  const initial='导出 10% · 报告 - 个人 - Microsoft Edge',target={...handle,pageTitle:initial};
  for(const title of ['导出 20% · 报告','导出完成 · 报告','导出 100% · 报告'])
    assert.doesNotThrow(()=>ensureTarget(target,{...handle,title},new Set()));
  for(const title of ['导出 20% · 其他报告','下载完成 · 报告','导出 · 报告','导出 20% · 报告 InPrivate'])
    assert.throws(()=>ensureTarget(target,{...handle,title},new Set()));
  assert.throws(()=>assertSamePage({...handle,pageTitle:'报告 12 · 文档'},'报告 13 · 文档'));
  assert.throws(()=>assertSamePage({...handle,pageTitle:'Exporting 10%'},'Exporting 80%'));
});

test('live prices and Edge decorations can change, while instrument, source and other page titles stay bound',()=>{
  const raw=ticker('41,953.8'), edge={...handle,title:raw};
  assert.equal(windowLabel(edge),'BTC USDT 现货交易 | 欧易');
  assert.equal(windowLabel(selected),'BTC USDT 现货交易 | 欧易（选区）');
  for(const title of [ticker('41,500.00','BTC USDT',2),'41500 BTC USDT 现货交易 | 欧易','41,499.99 (-1.14%) BTC USDT 现货交易 | 欧易'])
    assert.doesNotThrow(()=>assertSamePage(selected,title));
  for(const title of [ticker('41,500','ETH USDT'),raw.replace('现货交易','永续合约'),raw.replace('欧易','其他交易所'),'电子邮件 - Microsoft Edge'])
    assert.throws(()=>assertSamePage(edge,title),/页面.*不同/);
  const chrome={app:'chrome',title:'1000SATS-USDT 0.0012 | OKX - Google Chrome'};
  assert.doesNotThrow(()=>assertSamePage(chrome,'1000SATS-USDT 0.0014 | OKX'));
  assert.throws(()=>assertSamePage(chrome,'100SATS-USDT 0.0012 | OKX'),/页面/);
  assert.throws(()=>assertSamePage({...handle,title:'报告 16 - Microsoft Edge'},'报告 17 - Microsoft Edge'),/页面/);
  assert.throws(()=>assertSamePage({...handle,title:'2025 BTC USDT 调查报告'},'2026 BTC USDT 调查报告'),/页面/);
  assert.doesNotThrow(()=>assertSamePage({app:'editor',label:'任务准备中'},'任务完成'));
});

test('legacy saved region watches resume on the original market, with zero decisions during a different tab',async()=>{
  let now=100000, caption=ticker('41,701.00'),sequence=0;
  const frames=[],notifications=[],receipts=[];
  let stored=[{id:'legacy',type:'window',condition:'跌到41500',every:5,created:now,lastChecked:0,
    target:selected,label:selected.label,state:'active',status:'等待检查'}];
  const boot=()=>new WatchManager({load:()=>structuredClone(stored),save:(rows,message)=>{
    stored=structuredClone(rows);if(message)receipts.push(message);
  },now:()=>now,locked:()=>false,notify:message=>notifications.push(message),
  capture:async target=>{
    ensureTarget(target,{...handle,title:caption},new Set());
    return {hash:String(++sequence),front:true,frame:'synthetic',label:caption};
  },judge:async(condition,evidence)=>{
    frames.push(evidence);
    return {matched:evidence.current.includes('41,480.'),detail:'合成行情'};
  }});
  let manager=boot();
  assert.equal(manager.describe()[0].label,'BTC USDT 现货交易 | 欧易（选区）');
  await manager.tick();
  caption='别的标签页 - Microsoft Edge'; now+=6000;await manager.tick();
  assert.match(stored[0].status,/切回原页面/); assert.equal(frames.length,1);
  caption=ticker('41,610.30'); now+=6000;await manager.tick();
  assert.equal(frames.length,2);assert.equal(frames.at(-1).previous,undefined);
  manager=boot();caption=ticker('41,480.31');now+=6000;await manager.tick();
  assert.equal(frames.length,3);assert.equal(receipts.length,1);assert.equal(notifications.length,1);
  assert.match(receipts[0],/BTC USDT/);assert.doesNotMatch(receipts[0],/41,953/);
  now+=6000;await boot().tick();assert.equal(receipts.length,1);
  for(const row of [{...handle,born:'other'},{...handle,pid:2345},{...handle,app:'chrome'}])
    assert.throws(()=>ensureTarget(selected,{...row,title:caption},new Set()),/重新选择/);
  assert.throws(()=>ensureTarget(selected,{...handle,title:caption+' InPrivate'},new Set()),/忽略/);
});
