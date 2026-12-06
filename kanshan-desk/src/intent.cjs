const {readTime,scheduleTime,clockOn,unsupported}=require('./appointment-time.cjs');

const trim=text=>text.replace(/^[\s,，、:：]+|[\s,，、。.!！]+$/gu,'');
const normalize=text=>trim(text.normalize('NFKC'));
const politeness=/^(?:(?:请|麻烦|劳驾)(?:你)?|你)?(?:帮我|给我|替我)?(?:先)?/u;
const todoNoun='(?:待办|代办|日程|提醒|事项|任务)';
const listCommand=new RegExp('^(?:添加|新增|创建|新建|设(?:成|为|置)?|建|记|加|安排|记录|存)(?:一(?:个|条|项|下)|个)?(?:我的)?'+todoNoun+'(?:事项)?(?:为|叫|是)?','u');
const endCommand=new RegExp('(?:设(?:置)?[成为]|记[成为]|加(?:到|入|进)|写(?:入|进)|列(?:入|为)|放(?:进|入)|存(?:入|为)|作为)(?:我的)?(?:一个|一条|一项)?'+todoNoun+'(?:事项|清单)?(?:中|里)?(?:吧)?$','u');
const trailing=/[,，]\s*(?:请|麻烦)?(?:你)?(?:帮我|给我|替我)?(?:记录(?:一下|下来)?|记一下|记下来|提醒我|叫我)(?:吧)?$/u;
const noteCommand=/^(?:记(?:一?个|一件)事(?:情)?|记一下|记一笔|记下来|记下|记上|记录(?:一下|下来|下)?|记一条)(?:这件事)?/u;
const reminderCommand=/^(?:到时候)?(?:记得)?(?:提醒我|叫我)[,:、\s]*/u;
const shortCommand=/^(?:记录(?:一下|下来)?|记一下|记下来|记上|记吧|待办|代办|设(?:置)?[成为](?:一(?:个|条|项))?(?:待办|代办|日程|提醒)|记[成为](?:待办|代办)|提醒我)(?:吧)?$/u;
const unsafe=/[?？]|^(?:如果|要是|假如|假设|比如|例如|举例|你说|他说|她说|我说过|上次说|我在想|我记得|假装|测试|解释|为什么|怎么)|(?:[:，,\s]|^)(?:如果|要是|举例|假如|别记|不要记|不用记|不记录|先别|暂不|取消|撤销|删掉|删除|改为|改到)|(?:吗|么|不行|是不是|好不好|行不行|对不对)[。.!！]?$/u;
const noAlarm=/(?:[,，、\s]*(?:但(?:是)?|并且)?(?:到时(?:候)?|也|先)?(?:不用|不要|无需|不必|别)(?:再)?(?:定?闹钟|(?:到点)?提醒(?:我)?|叫我)|[,，、\s]*不设(?:置)?(?:闹钟|提醒))(?=[,，、\s]|$)/gu;
const qualifier=/^(?:还没|从没|早就|刚刚|已经|刚才|刚|不再|并不|并非|不需要|无需|不用|不必|不要|别|取消|查询|查看|搜索|举例|示例|假设|如果|假如|是否|为什么|怎么样|怎么用|测试一下)/u;
const futureHint=/考试|测验|答辩|面试|会议|开会|复诊|预约|聚会|约会|比赛|上课|出发|报名|交作业|截止|交稿|开庭|培训|讲座/u;
const unnamed=/^(?:这个|那个|一件事|这件事|那件事|一条|这条|那条|一下|一个|刚才的?|上面的?)(?:待办|任务|事项|安排|提醒)?$|^(?:待办|代办|任务|事项|安排|提醒)$/u;
const splitMore=/(?:[,，;；。]|然后|另外|同时|以及|或者|或是)\s*(?:再|也)?\s*(?:提醒我|帮我|记一下|还要|(?:\d+|明天|后天|下周))/u;
const segmenter=new Intl.Segmenter('zh-CN',{granularity:'word'});
const freshness=30*60000;
const affirmative=/^(?:(?:嗯+|好(?:的|呀|啊|啦|吧)?|对(?:的)?|是的|可以|行|没错|确认|确定|记吧|麻烦了|谢谢)[,，\s]*)+$/u;
const personalFact=/^(?:我|你|他|她|自己)(?:很|也|最|不)?(?:喜欢|讨厌|是|叫|觉得|认为|感觉|知道|有(?:个|一|些)?想法)|(?:密码|验证码)(?:是|为)/u;
const changedTopic=/^(?:换个话题|换个问题|算了先聊|先不说这个|我(?:现在)?想问|你(?:觉得|能不能|能帮|怎么|好|知道|可以)|请问|帮我(?:搜|查|分析|看看)|有什么|怎么|为什么|什么是)/u;
const fields=/^(?:待办(?:事项)?|事项|标题|名称|内容|任务名(?:称)?)\s*(?:是|为|叫|叫做|叫作|[:：])\s*/u;
const clockField=/^(?:(?:提醒|安排)?(?:时间|日期|时刻)[\s:：]*)?(?:就(?:定)?在|是|为|定在|设在|改到|安排在|在|就)?[\s,T]*(?:吧|好了)?$/u;

function reject(text) {
  return unsafe.test(text) || /["“”‘’「」『』]|^'|'$/u.test(text) || /(?:如果|假如|假设).{0,60}(?:就|则|再|才)/u.test(text) ||
    /(?:能不能|是否可以|要不要|可以不可以|可不可以)/u.test(text);
}
const copied=/截图|截屏|屏幕里|屏幕上|画面里|画面上|屏上|草稿|摘录|原文|引用|引文|看到|看见|看过|听说|写着|写的是|报道说|文章里|小说里|另一个人说/u;
function eventStatement(text,when) {
  if (!when.match || copied.test(text) || /哪里|哪个|什么|几项|几个|哪几|有没有|是不是|是否|知道|据说|好像|可能|好比|搜索|查询|别人|朋友圈|新闻说|文章说/u.test(text)) return false;
  // An unprompted personal event must actually describe a scheduled activity.
  // A time mentioned somewhere in an unrelated recollection cannot name a task.
  return /^(?:(?:我们?|自己)(?:定在|会在|要在|在)?)?(?:在|于)?(?:\d|[零〇一二两三四五六七八九十]|今年|明年|后年|今天|明天|后天|今晚|明晚|[早晚]上|中午|下午|上午)/u.test(text) ||
    /(?:定在|安排在|时间(?:是|为))\s*(?:\d|明天|后天|今天)/u.test(text);
}
function instructions(body) {
  const words=body.replace(politeness,'');
  const prefix=reminderCommand.exec(words) || listCommand.exec(words) || noteCommand.exec(words);
  if (prefix) return {title:trim(words.slice(prefix[0].length)),needsTime:reminderCommand.test(words) || /提醒/u.test(prefix[0]),note:noteCommand.test(words) && !listCommand.test(words)};
  const saveNamed=/^(?:把|将)/u.test(words) && /(?:记下来|记下|记上|记录下来|记一下)(?:吧|一下)?$/u.exec(words);
  const suffix=endCommand.exec(words) || trailing.exec(words) || saveNamed;
  if (suffix) return {title:trim(words.slice(0,suffix.index).replace(/^(?:请)?(?:把|将)/u,'')),needsTime:/提醒/u.test(suffix[0]),note:Boolean(saveNamed),named:Boolean(saveNamed)};
  if (/^(?:待办|代办|日程)\s*:/u.test(words))
    return {title:trim(words.slice(words.indexOf(':')+1)),needsTime:false};
  return null;
}
function requestText(raw,now) {
  const original=normalize(raw);
  const courtesy=/^(?:你)?(?:可以|能否|能不能|可不可以|能)\s*(?:请你)?(?:帮我|给我|替我)(.+?)\s*(?:可以吗|行吗|好吗|吗|么)?[?？]?$/u.exec(original);
  const candidate=courtesy?trim(courtesy[1]):original;
  // Quotation marks immediately inside an explicit "把…加入待办" command name
  // a title. A whole quoted command or a quoted illustrative instruction does not.
  const words=candidate.replace(/((?:把|将))\s*[「“]([^「」“”\n]{1,160})[」”](?=(?:记下来|记下|设成|设为|加到|加入|列入|写进))/u,
    (all,verb,title)=>reject(title) || /帮我|提醒我|设(?:置)?(?:为|成)|记一下|添加待办/u.test(title)?all:verb+title);
  if (!courtesy) return words;
  const action=instructions(trim(scheduleTime(words,now).rest));
  return action?.title && !reject(action.title)?words:original;
}
function extractTitle(raw,scheduled) {
  let title=trim(raw);
  if (scheduled) {
    title=title.replace(/^(?:在|于)?(?:的)\s*/u,'').replace(/(?:[,，]\s*(?:时间(?:定|设)?(?:在|为|是)?|定在|安排在|于|在)|[,，]\s*时间[:：]?)$/u,'').trim();
    title=title.replace(/^(?:我|在|于)\s*(?=有)/u,'');
    // 数量和地点修饰语跟在「有」后面。ICU 有时把「有线下活动」的开头误切成「有线」。
    if (/^有(?:一场|一个|一次|一门|个|线[上下])/u.test(title) || [...segmenter.segment(title)][0]?.segment==='有')
      title=title.slice(1).replace(/^(?:一场|一个|一次|一门|个)/u,'');
  }
  return trim(title);
}
function recent(history,now) {
  if (!Array.isArray(history)) return [];
  return history.filter(m=>!['companion','plan','reminder','observation'].includes(m.origin))
    .filter(m=>m.sent_at==null || m.sent_at<=now+1000 && now-m.sent_at<=freshness);
}
function currentPending(value,history,now) {
  if (!value || !(typeof value==='string' || typeof value==='object' && typeof value.title==='string')) return null;
  if (typeof value==='object' && Number.isFinite(value.at) && now-value.at>freshness) return null;
  if (history) {
    const last=recent(history,now), previous=last.at(-1), title=typeof value==='string'?value:value.title;
    if (history.at(-1)!==previous || previous?.role!=='assistant' || title && !previous.content?.includes(title)) return null;
    if (previous.origin!=='appointment-clarify') {
      const source=last.at(-2);
      if (!title || ![null,undefined,'chat'].includes(previous.origin) || !/几点|什么时候|日期|时间|哪一天/u.test(previous.content) ||
          source?.role!=='user' || ![null,undefined,'user','chat'].includes(source.origin) || copied.test(source.content)) return null;
      const intent=fromStatement(source.content,source.sent_at??now);
      if (intent?.kind!=='ask' || intent.title!==title) return null;
    }
  }
  return typeof value==='string'?{title:value}:value;
}
function ask(title,when,now,noReminder,reply) {
  const draft={title,at:now,awaiting:title?'time':'title'};
  if (when?.day!=null) draft.day=when.day;
  if (when?.clock!=null) draft.clock=when.clock;
  if (when?.due!=null && !when.invalid) draft.due=when.due;
  if (noReminder) draft.reminderEnabled=false;
  if (title && !reply && !when && !noReminder) return {kind:'ask',title};
  return {kind:'ask',title,pending:draft,reply:reply || (draft.day!=null?
    '「'+title+'」安排在'+new Date(draft.day).toLocaleDateString('zh-CN')+'，具体几点？':'「'+title+'」安排在哪天、几点？')};
}
function finish(title,when,needsTime,now,noReminder) {
  if (when.invalid) return ask(title,null,now,noReminder,'「'+title+'」的日期或时间无效。具体是哪天、几点？');
  if (when.due!=null && when.due<=now) return ask(title,null,now,noReminder,'「'+title+'」给出的时间已经过去了。你想安排在哪天、几点？');
  if (when.day!=null && when.clock==null || (needsTime || when.needsClock) && when.due==null)
    return ask(title,when.day!=null || when.clock!=null?when:null,now,noReminder);
  return {kind:'save',title,due:when.due??null,...(noReminder && {reminderEnabled:false})};
}
function fromStatement(raw,now,allowStatement=false) {
  const text=requestText(raw,now);
  if (reject(text)) return null;
  const stripped=text.replace(noAlarm,''), noReminder=stripped!==text;
  const when=scheduleTime(stripped,now);
  let action=instructions(trim(when.rest));
  if (copied.test(stripped) && (allowStatement || action?.note || /(?:里|上|中)(?:面)?(?:的|说|写|那|提到)/u.test(stripped))) return null;
  if (!action && allowStatement && when.match) {
    if (!eventStatement(text,when)) return null;
    const rest=trim(when.rest).replace(/^(?:我们?)?(?:计划|打算|准备|要)(?=.{2})/u,'');
    action={title:rest,needsTime:true};
  }
  if (!action) return null;
  const title=extractTitle(action.title,Boolean(when.match));
  if (!title || unnamed.test(title)) return ask('',when,now,noReminder,when.match?'这个时间要安排哪件事？':'具体要记哪件事？有日期和时间的话也请告诉我。');
  if (!allowStatement && title && (unsupported.test(title) || splitMore.test(title) || /今天|明天|后天|今晚|明晚/u.test(title) && when.match))
    return ask('',null,now,noReminder,'我还不能确定要记哪个时间。请把一件事项和它的日期、时间一起告诉我。');
  if (title.length>180 || (allowStatement && /^(?:了|吧|嗯|好|到了|那时候|那会儿|这样|左右)$/u.test(title)) ||
      qualifier.test(title) || unsupported.test(title) || splitMore.test(title) ||
      /(?:记一下|记录|提醒我|设成待办)/u.test(title) || /(?:昨天|已经|刚刚|早就).{0,24}(?:完|过|了)$/u.test(title)) return null;
  if (action.note && !when.match && !futureHint.test(title) && !noReminder && (!action.named || personalFact.test(title))) return null;
  return finish(title,when,action.needsTime || action.note && !noReminder,now,noReminder);
}
function continueTitle(text,draft,now) {
  if (changedTopic.test(text) || copied.test(text) || qualifier.test(text) || personalFact.test(text)) return null;
  const stripped=text.replace(noAlarm,''), noReminder=draft.reminderEnabled===false || text!==stripped;
  const when=scheduleTime(stripped,now);
  const combined={...when};
  if (combined.day==null && draft.day!=null) combined.day=draft.day;
  if (combined.clock==null && draft.clock!=null) combined.clock=draft.clock;
  if (combined.day!=null && combined.clock!=null) combined.due=clockOn(combined.day,combined.clock);
  else if (!when.match) combined.due=draft.due;
  const value=trim(when.rest).replace(/(?:[,，]\s*(?:提醒|安排)?(?:时间|日期)\s*[:：]?)$/u,'');
  if (clockField.test(value) || affirmative.test(text)) return ask('',combined,now,noReminder,'要记哪件事？请直接告诉我待办的名称。');
  const title=extractTitle(value.replace(fields,''),Boolean(when.match)).replace(/^(?:我(?:准备|打算|要|需要))(?=.{2})/u,'');
  if (!title || title.length>100 || unnamed.test(title) || unsupported.test(title) || qualifier.test(title) ||
      changedTopic.test(title) || /(?:是吗|了吗|还有吗|没事了|怎么了|没关系|先不聊)$/u.test(title) ||
      /[。!！?？;；]/u.test(title) || splitMore.test(title) || /(?:我想问|我刚|我记得|帮我|是不是|能不能|没有|未发送)/u.test(title)) return null;
  return finish(title,combined,true,now,noReminder);
}
function appointment(raw,now,pending=null,history) {
  if (typeof raw!=='string' || !raw.trim() || raw.length>1500) return null;
  const text=requestText(raw,now);
  const draft=currentPending(pending,history,now);
  if (draft && /^(?:算了|取消|取消这条|不用了|先不记了|别记了)$/u.test(text)) return {kind:'cancel'};
  if (draft?.title && draft.day==null && /^(?:不用提醒|不设闹钟|只记待办|不用定时间|暂不定时间|时间未定|时间待定|不设时间|先不定时间)$/u.test(text))
    return {kind:'save',title:draft.title,due:null,reminderEnabled:false};
  if (reject(text)) return null;
  if (draft && affirmative.test(text)) return ask(draft.title,draft,now,draft.reminderEnabled===false,draft.title?
    '还需要「'+draft.title+'」的具体时间。'+(draft.day==null?'也可以回复「暂不定时间」。':''):'要记哪件事？请直接告诉我名称。');
  if (draft?.title) {
    const when=scheduleTime(text,now);
    if (when.match && clockField.test(trim(when.rest))) {
      if (when.day==null && draft.day!=null && when.clock!=null) {
        when.day=draft.day;when.due=clockOn(when.day,when.clock);
      } else if (when.day!=null && when.clock==null && draft.clock!=null) {
        when.clock=draft.clock;when.due=clockOn(when.day,when.clock);
      }
      return finish(draft.title,when,true,now,draft.reminderEnabled===false);
    }
  }
  const short=trim(text.replace(noAlarm,'')).replace(politeness,'').replace(/^只(?:要)?(?:记(?=待办)|设成(?=待办))?/u,'');
  const referenced=instructions(short);
  if (shortCommand.test(short) || referenced && unnamed.test(referenced.title)) {
    const turns=recent(history,now), previous=turns.at(-1);
    if (Array.isArray(history) && history.at(-1)!==previous ||
        previous?.role==='assistant' && (!['chat','receipt','appointment-clarify',null,undefined].includes(previous.origin) || previous.action_taken)) return null;
    let i=turns.length-(previous?.role==='assistant'?2:1);
    while (i>=2 && shortCommand.test(normalize(turns[i].content).replace(politeness,'')) && turns[i-1].origin==='receipt' && !turns[i-1].action_taken) i-=2;
    const source=turns[i];
    if (source?.role==='user' && [undefined,null,'user','chat'].includes(source.origin) && !shortCommand.test(normalize(source.content).replace(politeness,''))) {
      let anchored=fromStatement(source.content,Number.isFinite(source.sent_at)?source.sent_at:now,true);
      if (!anchored && referenced && !reject(source.content) && !copied.test(source.content)) {
        const personal=/^(?:我们?|自己)(?:要|得|需要|准备|打算|计划)([^,，;；。?？\n]{2,80})$/u.exec(normalize(source.content));
        if (personal && !qualifier.test(personal[1]) && !unsupported.test(personal[1]) && !scheduleTime(personal[1],now).match)
          anchored={kind:'save',title:personal[1],due:null};
      }
      if (anchored?.kind==='save' && (anchored.due==null || anchored.due>now)) {
        if (text.replace(noAlarm,'')!==text) anchored.reminderEnabled=false;
        return anchored;
      }
      if (anchored?.kind==='ask') return anchored;
    }
    if (/^(?:待办|代办)$/u.test(short)) return null;
    return ask('',null,now,false,'要记哪件事？可以一起告诉我日期和时间。');
  }
  if (draft && !draft.title) {
    const explicit=fromStatement(text,now);
    if (explicit) return explicit;
    return continueTitle(text,draft,now);
  }
  return fromStatement(text,now);
}
module.exports={appointment,currentPending,readTime};
