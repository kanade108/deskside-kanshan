const {sourceURL,runZhihu} = require('./zhihu.cjs');

// The creator-comments API accepts only these content types for the owner of
// the locally configured Access Secret. Drop tracking, anchors and tokens.
function feedbackURL(raw) {
  const safe=sourceURL(raw);
  if (!safe) return '';
  const url=new URL(safe);
  const path=url.pathname.replace(/\/$/u,'');
  const accepted=url.hostname==='zhuanlan.zhihu.com' ? /^\/p\/\d+$/u.test(path) :
    /^(?:www\.)?zhihu\.com$/u.test(url.hostname) && /^\/(?:answer|pin|zvideo|question\/\d+\/answer)\/\d+$/u.test(path);
  if (!accepted) return '';
  return 'https://'+(url.hostname==='zhihu.com'?'www.zhihu.com':url.hostname)+path;
}

// Questions about the feature and quoted or hypothetical requests never grant a personal read.
function isPersonalRead(text) {
  return typeof text==='string' && !/不要|不必|不用|别(?:再)?(?:看|查|读)|不需要|如果|假设|要是|举例|比如|(?:别人|他|她|有人)(?:说|问)|转述|之前说|曾经说|会不会|会.{0,12}(?:发给|上传|泄露|看到吗)|能不能(?:看到|访问)我的|(?:功能|权限|隐私|需要授权)(?:怎么|如何|吗|[？?])|是什么(?:意思|功能)|什么意思|是什么体验|这句话|自动|每(?:天|隔)|持续|盯(?:着|住)|通知我|提醒我|(?:帮我|请你|替我)(?:发|写|回复|删除)/u.test(text);
}

function parseFeedbackRequest(text) {
  if (typeof text!=='string') return null;
  const links=text.match(/https?:\/\/[^\s\u3000-\u9fff<>「」“”"'()\[\]]+/giu) || [];
  if (links.length!==1) return null;
  const url=feedbackURL(links[0].replace(/[.,!;:]+$/u,''));
  if (!url) return null;
  const words=text.replace(links[0],' ').trim();
  // Match a present, personal read request. Describing a future alert,
  // quoting someone else, or asking to publish cannot authorize this read.
  if (!isPersonalRead(words) || /^(?:我|本人)(?:刚刚?|刚才|之前|已经|昨天|曾经|正好|在).{0,12}(?:看|读|查)(?:过|了)/u.test(words)) return null;
  if (!/(?:我的?|本人)(?:刚刚?|自己|之前|昨天|今天|最近|这[篇条个]|那个|在?知乎上?|发布[了过的]?|写[了过的]?|发[了过的]?|创作的?|的|\s)*(?:作品|创作|文章|回答|想法|帖子|贴子|视频|参赛介绍|读者|评论)|(?:这[篇条个]|链接)(?:作品|文章|回答|想法|帖子)?是(?:我|本人)(?:的|发的|写的)/u.test(words)) return null;
  const read=/(?:看看?|看一下|读|查|整理|列出|找|汇总|了解|收到了?(?:哪些|什么)|都有(?:哪些|什么)|有没有).{0,64}(?:评论|反馈|读者.{0,8}(?:问|说))/su;
  const question=/(?:读者|评论区)(?:们|里|都|有|还|在)*(?:说|问|提|关心).{0,10}(?:什么|哪些)|(?:读者反馈|评论)(?:有哪[些几]|有什么)/su;
  if (!read.test(words) && !question.test(words)) return null;
  return {url};
}

function commentExcerpt(value) {
  if (typeof value!=='string') return '';
  const text=value.replace(/<br\s*\/?\s*>/giu,'\n').replace(/<\/?(?:p|a|em|b|i|span|strong)\b[^>]*>/giu,'')
    .replace(/&(?:amp|lt|gt|quot|#39);/gu,entity=>({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&#39;':"'"}[entity])).trim();
  return text.length>1200 ? text.slice(0,1199)+'…' : text;
}

async function readFeedback(request,signal,run) {
  const sourceUrl=feedbackURL(request?.url);
  if (!sourceUrl) throw new Error('请提供你本人发布的知乎想法、回答、文章或视频链接。');
  const args=['me','comments','--content-url',sourceUrl,'--limit','5','--order','reverse'];
  let data;
  try { data=await runZhihu(args,signal,run); }
  catch(error) {
    signal?.throwIfAborted();
    throw new Error(error.message+' 读者反馈仅支持本机知乎凭证所属账号发布的作品。');
  }
  if (!Array.isArray(data.Items)) throw new Error('知乎没有返回可读的作品评论。');
  const entries=[];
  for (const {Comment} of data.Items.filter(item=>item && typeof item==='object')) {
    const summary=commentExcerpt(Comment?.Content);
    if (!summary) continue;
    const label=/[?？]/u.test(summary)?'读者提问':'读者留言';
    entries.push({title:label+' '+(entries.length+1),url:sourceUrl,summary,author:''});
    if(entries.length===5) break;
  }
  return {kind:'zhihu',mode:'feedback',query:'我的作品 · 读者反馈',sourceUrl,entries};
}

module.exports={parseFeedbackRequest,readFeedback,feedbackURL,isPersonalRead};
