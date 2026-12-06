const {explicitTaskMatches}=require('./task-command.cjs');

const normalize=v=>String(v || '').normalize('NFKC').toLowerCase();
const verbs=/(提交|上交|递交|交卷|交|发送|寄出|发出|发|上传|完成|搞定|结束|做完|做好|写完|写好|听完|看完|学完|读完|整理完|考完|填完|改完|修好)/gu;
const spoken=/^(?:我(?:自己|这边|的)?|本人|其实|真的|确实|明明(?:就是)?|早(?:就|已经)|已经|都|就|已|刚(?:才|刚)?|终于|也|把|将|那个|这个|那项|这项|今天|刚刚才)+/u;
const tail=/(?:我|刚刚?|刚才|早就|已经|终于|确实|都|也|已|早|其实|明明(?:就是)?)+$/u;
const generic=/^(?:这份|那份|这项|那项|这个|那个)?(?:那项|这项|那个|这个|它|这件事|那件事|作业|练习|材料|文件|表格|课程|视频|报告|文档|任务|待办|项目|稿子|东西|这次|全部|全都)$/u;

// Only accept a completed action in the speaker's own words. A normal question,
// somebody else's statement, or a future condition must stay in conversation.
function readCompletionReport(input) {
  let text=normalize(input).trim().replace(/[。！!～~]+$/u,'').trim();
  if (!text || text.length>180) return null;
  const correction=/(?:早就|明明|你(?:才|刚才|不是)说|看不见吗|没看(?:见|到)吗)/u.test(text);
  text=text.replace(/[，,。！!\s]*(?:[你您](?:还|就)?(?:没|看不)|(?:我说过了你)?看不|没看)(?:看)?(?:见|到)(?:了吗|吗|么|啊)?[?？!！。\s]*$/u,'');
  // A correction may quote an assistant's mistake before stating the outcome.
  if (/^(?:你|刚才你).{0,35}(?:说|以为|说过)/u.test(text) && /[，,。]/u.test(text))
    text=text.split(/[，,。]/u).at(-1).trim();
  if (/如果|假如|假设|比如|据说|听说|说过|他说|她说|(?:朋友|老师|同学|同事|别人|对方).{0,8}说|(?:还没|并未|未曾|没有|尚未|没交|没做|没写|不曾)|[?？“”「」]|是否|[吗么]|没[呢呀]?$|怎么办|下一步|帮我|提醒我|取消|删除|打卡|等我|的话|再说|之后|之前|才能|到时候|就会|有没有|打算|准备|计划|(?:明天|后天|下周).{0,12}(?:再|要|会)|我想|我要/u.test(text)) return null;
  if (/^(?:他|她|别人|对方|朋友|同事|同学|老师).{0,12}(?:已经|也交|已交|刚刚|刚交|做完|交了|完成了)/u.test(text)) return null;
  if (/[，,；;。\n]/u.test(text)) return null;
  const matches=[...text.matchAll(verbs)];
  const match=matches.findLast(m=>/(?:了|啦|咯)$/.test(text.slice(m.index)) && /^(?:成功|完毕|好了|完了|掉了|好|完)?[了啦咯]/u.test(text.slice(m.index+m[0].length))) ||
    matches.findLast(m=>/(?:已经|早就|已|刚刚?)$/u.test(text.slice(0,m.index))) || matches[0];
  if (!match) return null;
  const left=text.slice(0,match.index),end=text.slice(match.index+match[0].length);
  const particle=/^(?:成功|完毕|好了|完了|掉了|好|完)?[了啦咯]/u.exec(end);
  if (!particle && !/(?:已经|早就|已|刚刚?)$/u.test(left) && !/[了啦咯喵]$/u.test(text)) return null;
  const after=end.slice(particle?.[0].length || 0).replace(/[了啦咯喵呢啊呀]+$/u,'');
  if (/了.+(?:吗|没)|可以|怎么|想|再|之后|好像|可能|一半|一点|部分/u.test(after)) return null;
  const subject=(left.replace(spoken,'').replace(tail,'')+after.replace(/^了/u,'')).replace(/\s+/gu,'').trim();
  return {subject,verb:match[0],correction};
}

// Accept omitted words inside a title only when every meaningful character in
// the abbreviation occurs in ordered groups. Shared suffixes such as “作业”
// cannot make “化学作业” identify a task about physics.
function topicTasks(subject,rows) {
  const value=normalize(subject).replace(/^[\s请]*(?:给|把|将|替|为)?/u,'').replace(/^(?:交|提交|上交|完成|整理|检查|准备)/u,'')
    .replace(/(?:这一项|那一项|那项|这项|的)?$/u,'').replace(/[\s\p{P}]/gu,'');
  if (value.length<2 || generic.test(value)) return [];
  const exact=explicitTaskMatches(subject,rows);
  if (exact.length) return exact;
  return rows.filter(row=>{
    const name=normalize(row.title).replace(/[\s\p{P}]/gu,'');
    if (name.includes(value)) return true;
    let offset=0;
    for (let i=0;i<value.length;) {
      let length=value.length-i;
      while (length>=2 && !name.includes(value.slice(i,i+length),offset)) length--;
      if (length<2) return false;
      offset=name.indexOf(value.slice(i,i+length),offset)+length;
      i+=length;
    }
    return true;
  });
}

function boundRow(message,rows) {
  const p=message?.proposal;
  if (!p) return null;
  const ref=p.taskRef || (['checkin-review','task-status','task-reminder'].includes(p.kind) ? {...p,id:p.taskId} :
    p.kind==='receipt' ? {...p,id:p.receipt} : null);
  if (!ref) return null;
  return rows.find(t=>t.id===ref.id && t.title===ref.title && (ref.created==null || t.created===ref.created) &&
    (ref.version==null || t.version===ref.version) && (!Object.hasOwn(ref,'due') || ref.due===t.due) && t.created<=message.sent_at) || null;
}

const segmenter=new Intl.Segmenter('zh-CN',{granularity:'word'});
function dialogueTasks(text,rows) {
  const named=explicitTaskMatches(text,rows);
  if (named.length) return named;
  const found=new Set();
  for (const clause of normalize(text).split(/[，,。；;：:\n\s]+/u)) {
    const words=[...segmenter.segment(clause)].map(s=>s.segment);
    for (let i=0;i<words.length-1;i++) {
      if (words[i].length<2 || words[i+1].length<2) continue;
      for (const task of topicTasks(words[i]+words[i+1],rows)) found.add(task);
    }
  }
  return [...found];
}

function compatible(report,row) {
  if (!row) return false;
  const strong=report.verb;
  if (/^(?:交|上交|递交|提交|交卷)/u.test(strong)) return /交|寄|上传|递送|报送|发给|发出|作业|申请|报名/u.test(row.title);
  const skill=/^(听|看|读|写|学|考)/u.exec(strong)?.[1];
  if (skill && /并|然后|之后|，|、/u.test(row.title)) return false;
  return !skill || row.title.includes(skill) || (skill==='看' && /阅读|观看|视频/u.test(row.title));
}

function anchorTasks(history,rows,now,report) {
  // Source cards and their generated “show answers” click live in chat history,
  // but reading a source in the journal does not turn it into a task referent.
  const recent=history.filter((m,index)=>m.sent_at<=now+1000 && m.sent_at>=now-10*60000 &&
    !['zhihu','zhihu-private'].includes(m.proposal?.kind) &&
    !(m.role==='user' && m.content==='看看这道知乎问题的其他答主怎么说。' && history[index+1]?.proposal?.mode==='answers'));
  const userIndex=recent.findLastIndex(m=>m.role==='user');
  const user=recent[userIndex];
  const after=recent.slice(userIndex+1);
  const norm=normalize(user?.content);
  const own=user && !/不要|算了|没做|别提|换个话题|如果|别人|据说|为什么/u.test(norm)
    ? dialogueTasks(norm,rows) : [];
  const personal=own.filter(t=>compatible(report,t) && !(t.created>user.sent_at));
  if (!after.length) return personal;
  const last=after.at(-1);
  if (last.sent_at<now-3*60000) return personal;
  const bound=boundRow(last,rows);
  if (bound && compatible(report,bound) && (!personal.length || personal.includes(bound))) return [bound];
  if (personal.length) return personal;
  if (bound) return [];
  if (last.proposal?.taskRef || ['task-reminder','checkin-review','task-status','receipt'].includes(last.proposal?.kind)) return [];
  // Old unbound briefings may mention several unrelated steps. Only a direct,
  // fresh utterance about exactly one full, live task is a usable reference.
  if (!['chat','companion','reminder'].includes(last.origin)) return [];
  const named=dialogueTasks(last.content,rows);
  if (named.length!==1 || named[0].created>last.sent_at || !compatible(report,named[0])) return [];
  return named;
}

function completionReference(text,rows,history=[],now=Date.now()) {
  const corrected=normalize(text).replace(/^(?:我?(?:刚才)?(?:说错了?|搞错了?|记错了?)|更正一下)[，,。\s]*/u,'').replace(/^(?:其实|实际上)/u,'');
  const retract=/(?:还没(?:有)?|并未|尚未|实际没)(?:交|上交|递交|提交|发|寄|完成|做|写|看|听|学|整理|读|考|修|填)/u.test(corrected);
  const report=readCompletionReport(retract?corrected.replace(/还没(?:有)?|并未|尚未|实际没/u,'已经'):text);
  if (!report) return null;
  const subject=report.subject;
  const explicit=subject && !generic.test(subject);
  const candidates=explicit?topicTasks(subject,rows).filter(t=>compatible(report,t)):anchorTasks(history,rows,now,report);
  if (!candidates.length) return null;
  if (retract && !candidates.some(t=>t.reportedDoneAt!=null || t.completed!=null)) return null;
  return {report,candidates,reportedDone:!retract};
}

function focusTask(text,rows,history=[],now=Date.now()) {
  const stated=completionReference(text,rows,history,now);
  if (stated) return stated.candidates.length===1 ? stated.candidates[0] : null;
  const value=normalize(text),direct=dialogueTasks(value,rows);
  if (direct.length) return direct.length===1 ? direct[0] : null;
  // An omitted subject is reasonable in a follow-up about that task's status.
  // A new or unfamiliar named subject must not silently select the preceding topic.
  const words=value.replace(/打(?:过|了|好|上)卡/gu,'打卡').replace(/[\s\p{P}]/gu,'');
  const conversational=words.replace(/怎么回事|哪来的|怎么会|日程|手[帐账]|这件事|那件事|这条|那条|为啥|为什么|什么|怎么|刚才|之前|当时|现在|原来|提醒|知道|凭什么|凭啥|明明|到底|觉得|看见|看到|观察|看了|读屏|画面|屏幕|根据|(?:在|从)?哪[里儿]?|是从|有关|关于|消息|说过|说的|记下|写的|写了|判断|依据|来源|记录|状态|任务|待办|作业|报告|提交|打卡|勾[选上]|完成|真的|确定|已经|还是|[你我才说总又老从这那个一项份件条的写里是它还都就没未有交完了在早吗呢]/gu,'');
  if (conversational) return null;
  const matches=anchorTasks(history,rows,now,{verb:'完成'});
  return matches.length===1 ? matches[0] : null;
}

function checkedStatusTask(text,rows,history,now) {
  const value=normalize(text).trim();
  if (/如果|假设|比如|据说|(?:有人|[他她]|别人|同学|老师|朋友)(?:刚才|之前|也)?(?:说|问|提到|想知道)|什么意思|这句话|[“”"]/u.test(value)) return null;
  const clause=value.split(/[，,。；;!?！？]/u).filter(s=>s.trim()).at(-1) || '';
  if (/知道|为什么|为啥|怎么|如何|凭|依据|是不是该|应该|要不要|能不能|你能|可以|想要|帮我|替我/u.test(clause)) return null;
  if (!/(?:打(?:过|了|好|上)?卡|勾(?:选|上|掉)|已完成)(?:了|过|好)?(?:了没(?:有)?|没有|没|吗|么|嘛)$/u.test(clause.trim())) return null;
  return focusTask(value,rows,history,now);
}

module.exports={readCompletionReport,topicTasks,completionReference,boundRow,focusTask,checkedStatusTask};
