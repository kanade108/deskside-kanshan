const {randomUUID} = require('node:crypto');
const {queryZhihu,summarizeZhihu} = require('./zhihu.cjs');
const {readFeedback}=require('./zhihu-feedback.cjs');
const {personalZhihuRequest}=require('./desk-tools.cjs');
const {exampleQuestion,exampleAnswers}=require('./zhihu-example.cjs');

const jobLabels = {starting:'正在启动',running:'处理中',stopping:'正在停止',completed:'已完成',failed:'执行失败',
  'completed-warning':'已完成（部分步骤有提示）',unverified:'结果待核实',interrupted:'已中断','awaiting-input':'等你回复','needs-input':'需要处理'};

function codexReceipt(job) {
  const title='Codex · '+job.title+' · '+(jobLabels[job.state]||job.state);
  const body=[job.detail,job.result].filter(Boolean).join('\n').slice(0,1400);
  return {title,content:body ? title+'\n'+body : title};
}

class DeskWorkflow {
  constructor({timeline,watch,codex,goals,lookup=queryZhihu,feedback=readFeedback,account}) {
    Object.assign(this,{timeline,watch,codex,goals,lookup,feedback,account});
    this.images = new Map();
    this.privateResults=new Map();
  }
  keep(selection, now=Date.now()) {
    if (!selection?.frame) return null;
    this.prune(now);
    while (this.images.size>=4) this.images.delete(this.images.keys().next().value);
    const id=randomUUID();
    this.images.set(id,{...selection,expires:now+10*60000});
    return {id,label:selection.label,canWatch:Boolean(selection.target)};
  }
  image(id,now=Date.now()) {
    const image=this.images.get(id);
    if (image?.expires>now) return image;
    this.images.delete(id);
    return null;
  }
  prune(now) {
    for (const [id,entry] of this.images) if (entry.expires<=now) this.images.delete(id);
  }
  privateResult(token,now=Date.now()) {
    for (const [id,item] of this.privateResults) if (item.expires<=now) this.privateResults.delete(id);
    return this.privateResults.get(token)?.card || null;
  }
  schedulePrivateExpiry() {
    if (this.privateExpiry || !this.privateResults.size) return;
    const first=this.privateResults.values().next().value;
    this.privateExpiry=setTimeout(()=>{
      this.privateExpiry=null;
      this.privateResult(null);
      this.schedulePrivateExpiry();
    },Math.max(1,first.expires-Date.now()));
    this.privateExpiry.unref();
  }
  async context(area,now,scope={}) {
    if (area==='goals') return {goals:this.goals.context(now,scope)};
    if (area==='watch') return {watches:this.watch.describe().filter(x=>x.state==='active').slice(0,20)
      .map(({id,label,condition})=>({id,label,condition}))};
    if (area==='codex') {
      const jobs=await this.codex.action('codex-list',{});
      return {codexJobs:jobs.slice(0,20).map(({id,title,state})=>({id,title,state}))};
    }
    if (area==='zhihu') return {recentZhihu:this.timeline.lastZhihuCard()};
    throw new Error('无法读取这类资料。');
  }
  async run(request,{signal,selection,imageKey,frame,text,model,retainSources,answerExample=false,cachedAnswers}) {
    const {action,id}=request;
    if (action==='zhihu') {
      if (request.mode==='example' && text==='体验知乎讨论示例') {
        const card=exampleQuestion();
        return {text:'知乎讨论示例 · '+card.entries[0].title,card};
      }
      if (request.mode==='favorites' || request.mode==='feedback') {
        const allowed=personalZhihuRequest(text);
        if (allowed?.mode!==request.mode) return {text:request.mode==='favorites'?'想查自己的收藏时，可以说“找我的知乎收藏：主题”。':'请贴出你本人的知乎作品链接，并说明想看读者评论。'};
        let result;
        if (this.account?.usesAccount) {
          if (allowed.mode==='feedback') return {text:'知乎登录授权支持收藏和创作列表。读者评论只能由作品作者通过自己的创作者凭证查看。'};
          result=await this.account.favorites(allowed.query);
        } else result=allowed.mode==='feedback'?await this.feedback(allowed,signal):await this.lookup(allowed,signal);
        signal?.throwIfAborted();
        const token=randomUUID();
        this.privateResult(token);
        while (this.privateResults.size>=12) this.privateResults.delete(this.privateResults.keys().next().value);
        this.privateResults.set(token,{card:result,expires:Date.now()+30*60000});
        this.schedulePrivateExpiry();
        const caption=request.mode==='feedback'?'本人作品的读者反馈':'我的知乎收藏';
        return {text:caption,card:{kind:'zhihu-private',mode:request.mode,token}};
      }
      if (request.mode==='discuss' && !request.query?.trim()) return {text:'想聊哪个话题？例如“找个知乎问题聊聊：游戏里的音乐”。'};
      const card=request.mode==='answers' && answerExample ? exampleAnswers() : cachedAnswers || await this.lookup(request,signal);
      if (request.mode==='discover') return {text:card.entries.length ?
        (card.query?'关于「'+card.query+'」的知乎问题':'从知乎热榜挑个问题聊聊') : '这批结果里没有更多问题了，可以换个话题。',card};
      if (!card.entries.length) return {text:'这次没有找到相应的知乎内容。',card};
      if (request.mode==='discuss') return {text:'知乎上有人问：「'+card.entries[0].title+'」你怎么看？',card};
      if (request.mode==='hot') return {text:'知乎热榜',card};
      if (request.mode==='answers' && (!model?.key || answerExample)) {
        return {text:answerExample?'三位答主当时的看法':'这道问题下的回答摘录',card};
      }
      const count='「'+card.query+'」找到了 '+card.entries.length+' 条来源。';
      if (!card.entries.some(entry=>entry.summary)) return {text:count+'这些来源仅提供标题，可以展开看原文。',card};
      if (!model?.key) return {text:count+'连接聊天模型后，可以整理这组结果。',card};
      signal?.throwIfAborted();
      const savedId=retainSources?.(count,card);
      try {
        return {text:await summarizeZhihu(card,text,model,signal),card:{...card,digest:true},savedId};
      } catch (error) {
        signal?.throwIfAborted();
        return {text:count+'这次未能完成整理，可展开来源或重新整理。',card,savedId};
      }
    }
    if (action==='watch_create') {
      this.watch.open({type:request.type,condition:request.condition,target:request.type==='window' ? selection?.target : undefined});
      if(request.type==='window' && selection?.kind==='display')
        return {text:'这张圈图只记录了显示器上的这一刻。已带入盯梢条件，请在草稿里选择要持续观察的应用窗口。'};
      return {text:'已打开盯梢草稿，确认观察来源和条件后就会开始。'};
    }
    if (action==='watch_list') {
      const rows=this.watch.describe().filter(x=>x.state==='active');
      return {text:rows.length ? rows.map(r=>r.label+' · '+r.condition+'（'+r.status+'）').join('\n') : '现在没有正在进行的盯梢。'};
    }
    if (action==='watch_cancel') return {text:this.watch.cancel(id) ? '这项盯梢已停止。' : '没有找到这项进行中的盯梢。'};
    const jobs=await this.codex.action('codex-list',{});
    const job=jobs.find(x=>x.id===id) || (!id && jobs.length===1 ? jobs[0] : null);
    if (action==='codex_status') {
      if (!jobs.length) return {text:'目前没有交给 Codex 的任务。'};
      if (!job) return {text:jobs.slice(0,8).map(j=>j.title+' · '+(jobLabels[j.state]||j.state)).join('\n')};
      return {text:codexReceipt(job).content,card:{kind:'codex',jobId:job.id}};
    }
    if ((action==='codex_continue' || action==='codex_stop') && !job) return {text:'你指的是哪个 Codex 任务？请告诉我任务名。'};
    if (action==='codex_stop') {
      const updated=await this.codex.action('codex-stop',{id:job.id});
      return {text:job.title+' · '+(jobLabels[updated.state]||updated.state),card:{kind:'codex',jobId:job.id}};
    }
    const recall=request.includeRecall ? this.timeline.chat().filter(m=>m.proposal?.kind==='recall').at(-1) : null;
    const attachmentId=selection ? imageKey : frame ? this.keep({frame,label:'本次附图'}).id : '';
    return {text:action==='codex_continue' ? '续作内容已经准备好，可以在原任务里检查后发送。' : '委托草稿已准备好。可以选项目、确认权限和要附上的材料。',
      card:{kind:'codex',jobId:action==='codex_continue'?job.id:'',prompt:request.prompt||text,
        evidence:recall?.content.slice(0,2400)||'',imageKey:attachmentId}};
  }
}

module.exports={DeskWorkflow,jobLabels,codexReceipt};
