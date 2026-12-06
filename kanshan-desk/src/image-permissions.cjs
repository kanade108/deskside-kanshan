const uses = Object.freeze({auto:'后台识屏与主动搭话',manual:'聊天附图与读屏',recall:'回忆原图',watch:'窗口盯梢'});
const purposeUses = Object.freeze({'观察':'auto','主动搭话':'auto','聊天':'manual','回忆':'recall','盯梢':'watch'});
function destination(endpoint) {
  try {
    const url=new URL(endpoint);
    if (url.protocol==='https:' && !url.username && !url.password && !url.search && !url.hash) return url.href;
  } catch {}
  return '';
}
class ImagePermissions {
  constructor(timeline,endpoint,locked,recording) {
    this.timeline=timeline;this.endpoint=endpoint;this.locked=locked;this.recording=recording;
    this.controllers=new Map();
  }
  state() {
    const endpoint=destination(this.endpoint()), saved=this.timeline.setting('imagePermissions');
    const allowed=endpoint && saved?.endpoint===endpoint && Array.isArray(saved.allowed)
      ? Object.keys(uses).filter(use=>saved.allowed.includes(use)) : [];
    return {endpoint,allowed};
  }
  allows(use) {return this.state().allowed.includes(use);}
  autoSince() {
    const value=this.timeline.setting('imagePermissions')?.autoSince;
    return Number.isSafeInteger(value) ? value : Number.MAX_SAFE_INTEGER;
  }
  abort(use) {
    const keys=use?[use]:[...this.controllers.keys()];
    for(const key of keys) {this.controllers.get(key)?.abort();this.controllers.delete(key);}
  }
  reset() {this.abort();this.timeline.setSetting('imagePermissions',null);}
  set(endpoint,use,allowed) {
    const current=this.state();
    if(!Object.hasOwn(uses,use) || typeof allowed!=='boolean' || !current.endpoint || endpoint!==current.endpoint)
      throw new Error('模型地址已变化，请查看当前接收地址后再设置。');
    if(current.allowed.includes(use)===allowed) return current;
    this.abort(use);
    const next=new Set(current.allowed);
    if(allowed) next.add(use); else next.delete(use);
    const autoSince=use==='auto' ? (allowed?Date.now():null) : this.timeline.setting('imagePermissions')?.autoSince ?? null;
    this.timeline.setSetting('imagePermissions',{endpoint,allowed:[...next],autoSince});
    return this.state();
  }
  signal(endpoint,purpose,explicitUse) {
    if(this.locked()) throw new Error('桌面已锁定或休眠，已停止传送画面。');
    const use=explicitUse || purposeUses[purpose], state=this.state();
    if(!use || !state.endpoint || state.endpoint!==destination(endpoint) || !state.allowed.includes(use))
      throw new Error('尚未允许向这个地址发送「'+(uses[use] || '未知用途')+'」图片。可在「偏好设置 → 图片隐私」更改。');
    if(use==='auto' && !this.recording()) throw new Error('活动记录已暂停，已停止后台传图。');
    if(!this.controllers.has(use)) this.controllers.set(use,new AbortController());
    return this.controllers.get(use).signal;
  }
}
module.exports={ImagePermissions,uses,destination};
