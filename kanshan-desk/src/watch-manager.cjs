const {randomUUID} = require('node:crypto');
const {folderDiff} = require('./watch-sources.cjs');
const {windowLabel}=require('./watch-identity.cjs');

class WatchManager {
  constructor({load,save,notify,locked,now=Date.now,capture,folder,judge}) {
    Object.assign(this,{save,notify,locked,now,capture,folder,judge});
    this.rows=(load()||[]).map(row=>row.type==='window' && row.target?.app
      ? {...row,label:windowLabel(row.target)} : row);
    this.pending=new Map();
    this.screenHashes=new Map();
    this.folderEvents=new Map();
  }
  describe() {
    return this.rows.slice().reverse().map(({id,type,label,condition,state,status,created,lastChecked,triggeredAt})=>
      ({id,type,label,condition,state,status,created,lastChecked,triggeredAt}));
  }
  add(input) {
    if(input.type!=='window' && !(input.type==='folder' && input.target?.kind==='directory'))
      throw new Error('请选择窗口或文件夹。');
    if (this.rows.filter(x=>x.state==='active').length>=20) throw new Error('已有 20 个进行中的盯梢，请先取消一项。');
    const row={...input,id:randomUUID(),state:'active',created:this.now(),lastChecked:0,triggeredAt:0,status:'等待首次检查'};
    const rows=[...this.rows,row];this.save(rows);this.rows=rows;return row.id;
  }
  update(row,changes,message) {
    if(changes.state==='cancelled'||changes.state==='triggered'){
      changes={...changes,target:undefined,last:undefined};
    }
    this.save(this.rows.map(item=>item===row?{...row,...changes}:item),message);
    Object.assign(row,changes);
  }
  cancel(id) {
    const row=this.rows.find(r=>r.id===id&&r.state==='active');
    if (!row) return false;
    this.pending.get(id)?.abort();this.screenHashes.delete(id);this.folderEvents.delete(id);
    this.update(row,{state:'cancelled',status:'已取消'});return true;
  }
  replaceWindow(id,rule) {
    const row=this.rows.find(r=>r.id===id&&r.state==='active'&&r.type==='window');
    if(!row)throw new Error('这项盯梢已经结束。');
    this.pending.get(id)?.abort();this.screenHashes.delete(id);
    this.update(row,{...rule,last:null,lastChecked:0,retryAt:0,failures:0,status:'已更换目标，等待首次检查'});
  }
  pause() {
    for(const c of this.pending.values())c.abort();
    this.screenHashes.clear();
    this.folderEvents.clear();
  }
  folderChanged(id,event){
    if(this.locked() || !this.rows.some(r=>r.id===id&&r.state==='active'&&r.type==='folder'))return;
    this.folderEvents.set(id,event);
  }
  async tick() {
    if(this.locked())return;
    const rows=this.rows.filter(r=>r.state==='active' && !this.pending.has(r.id) && !(r.retryAt>this.now()) &&
      (!r.lastChecked || this.now()-r.lastChecked>=r.every*1000 || (r.automatic&&this.folderEvents.has(r.id))))
      .sort((a,b)=>a.lastChecked-b.lastChecked).slice(0,Math.max(0,2-this.pending.size));
    await Promise.all(rows.map(row=>this.check(row)));
  }
  async check(row) {
    const c=new AbortController();this.pending.set(row.id,c);
    const valid=()=>!c.signal.aborted&&!this.locked()&&row.state==='active';
    const previous=row.last;
    const event=this.folderEvents.get(row.id);
    let next=previous;
    try{
      let result={matched:false,detail:''},observed='';
      if(row.type==='window'){
        const frame=await this.capture(row.target,c.signal);
        if(!valid())return;
        const at=this.now(), sample=this.screenHashes.get(row.id);
        const continuity=sample && at>=sample.at && at-sample.at<=Math.max(15000,row.every*3000);
        const same=continuity && frame.hash===sample.hash;
        const stableSince=same&&sample.front&&frame.front?sample.stableSince:at;
        this.screenHashes.set(row.id,{hash:frame.hash,at,front:frame.front,stableSince});
        // A successful native redraw can establish what the window shows now.
        // A cached background thumbnail cannot prove a first state or transition.
        const initialRender=!frame.front && !continuity && frame.rendered===true;
        if(!frame.front && (!continuity || same) && !initialRender) {
          observed='目标在后台，尚无新画面；应用可能暂停绘制。';
        }else if(same && previous?.hash===frame.hash && previous.waitForChange){
          observed='目标画面未变，上次检查的条件尚未满足。';
        }else{
          const scope=row.target.region?'选区':'整个窗口';
          const evidence={source:'目标窗口',current:frame.label,scope,at:new Date(at).toISOString(),
            ...(initialRender && {backgroundFirstFrame:true}),
            ...(frame.front&&{sameForegroundSamplesSince:new Date(stableSince).toISOString()})};
          if(continuity && previous?.note && at-previous.at<=row.every*3000)
            evidence.previous={at:new Date(previous.at).toISOString(),observation:previous.note};
          result=await this.judge(row.condition,evidence,frame.frame,c.signal);
          if(initialRender && result.matched && !result.visibleState)
            result={matched:false,detail:'首次后台画面不足以证明变化，将继续观察。',needsElapsedTime:result.needsElapsedTime};
          next={at,note:result.detail,hash:frame.hash,waitForChange:result.needsElapsedTime===false};
          observed='已检查'+(frame.front?'目标画面':initialRender?'后台窗口显示的状态':'更新的后台画面');
        }
      }else if(row.type==='folder'){
        const folder=await this.folder(row.target);
        if(!valid())return;
        const changed=Boolean(event) || (Boolean(previous) && folder.signature!==previous.signature);
        const at=this.now(), changedAt=changed?at:previous?.changedAt||row.created;
        if(row.automatic){
          result={matched:changed,detail:changed?'已检测到变动，当前'+folder.label:''};
        }else if(!previous?.evaluated || changed || previous.needsElapsedTime){
          const evidence={name:row.label,...folder.facts,at:new Date(at).toISOString(),changedSinceLastCheck:changed,
            lastDetectedChange:new Date(changedAt).toISOString(),...(event&&{folderEvent:event}),...folderDiff(previous?.names,folder.names)};
          if(previous?.metadata)evidence.previous=previous.metadata;
          result=await this.judge(row.condition,evidence,null,c.signal);
        }
        next={signature:folder.signature,names:folder.names,evaluated:true,changedAt,
          metadata:{exists:folder.facts.exists,count:folder.facts.count},
          needsElapsedTime:result.needsElapsedTime??previous?.needsElapsedTime??true};
        observed=folder.label;
      }else throw new Error('无法识别盯梢来源。');
      if(!valid())return;
      const lastChecked=this.now(),status=result.matched?result.detail:observed+(result.detail?' · '+result.detail:'');
      const message=result.matched?'「'+row.label+'」满足了“'+row.condition+'”。'+result.detail:undefined;
      this.update(row,{last:next,lastChecked,status,retryAt:0,failures:0,...(result.matched&&{state:'triggered',triggeredAt:lastChecked})},message);
      if(event===this.folderEvents.get(row.id))this.folderEvents.delete(row.id);
      if(result.matched){this.screenHashes.delete(row.id);this.notify(message);}
    }catch(error){
      if(row.type==='window')this.screenHashes.delete(row.id);
      if(valid()){
        const lastChecked=this.now(), failures=error.watchProviderFailure?Math.min(6,(row.failures||0)+1):0;
        const requested=Number.isSafeInteger(error.retryAfterMs)?Math.ceil(error.retryAfterMs/1000):0;
        const retry=failures?Math.max(requested,Math.min(600,Math.max(30,row.every)*2**(failures-1))):0;
        this.update(row,{lastChecked,failures,retryAt:retry?lastChecked+retry*1000:0,
          status:(error.message||'暂时无法获取数据。')+(retry?' 将在 '+retry+' 秒后再试。':'')});
      }
    }finally{this.pending.delete(row.id);}
  }
}
module.exports={WatchManager};
