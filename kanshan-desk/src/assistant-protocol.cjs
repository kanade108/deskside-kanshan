const {readTime} = require('./intent.cjs');

// Preserve all words except the literal title to which the user is referring.
// An entire quoted command, a question or an instruction attributed to somebody
// else must not turn into the user's own instruction when punctuation is removed.
function requestWords(raw, name = '') {
  let words = String(raw || '').normalize('NFKC').trim();
  if (name) words = words.replaceAll(name.normalize('NFKC'), '#').replace(/["“「『‘']#["”」』’']/gu,'#');
  if (/[?？"“”‘’「」『』']/u.test(words)) return '';
  return words.replace(/[。.!！]+$/gu,'').replace(/[，,\s]/gu,'').replace(/[:：](?!\d)/gu,'');
}

function draftConsent(raw,title,discard) {
  const words = requestWords(raw,title);
  const named = '(?:这份|这个|这个目标的|该|刚才的?|刚刚的?)?(?:#的?)?(?:目标)?(?:计划)?(?:草案|方案|计划|安排)?';
  const verb = discard ? '(?:放弃|舍弃|丢弃|取消|撤回|放下|略过)' : '(?:确认|同意|接受|采用|执行|保存|写入)';
  return !discard && /^(?:好|好的|同意|确认|可以|就按这个来)[啊呀吧]?$/.test(words) ||
    new RegExp('^(?:请|麻烦)?(?:你)?(?:帮我)?(?:先)?(?:'+verb+named+'|把'+named+verb+')(?:写入日程|排进日程|吧|了)?$','u').test(words);
}

function postponeMinutes(raw,title) {
  const words = requestWords(raw,title);
  const verb = '(?:推迟|延后|延迟|延期|推后|往后(?:推|挪)|往后移)';
  const subject = '(?:把|将|给)?#(?:这个步骤|这一步|这项|的提醒|的时间)?';
  const match = new RegExp('^(?:请|麻烦)?(?:你)?(?:帮我|替我|给我)?(?:'+subject+verb+'|'+verb+subject+')(?:一下)?(.+?)(?:吧)?$','u').exec(words);
  if (!match) return null;
  if (match[1] === '半小时' || match[1] === '半个小时') return 30;
  const decimal = /^(\d+\.\d+)(个?小时|分钟)$/u.exec(match[1]);
  if (decimal) {
    const minutes = Number(decimal[1]) * (decimal[2] === '分钟' ? 1 : 60);
    return Number.isSafeInteger(minutes) ? minutes : null;
  }
  const duration = match[1].replace('个小时','小时').replace(/一刻钟$/,'15分钟') + '后';
  const parsed = readTime(duration,0);
  return parsed?.match === duration ? parsed.due / 60000 : null;
}

// This is only a gate for immediate writes. A valid but unfamiliar phrasing
// is still offered as a reviewable task using the model's full interpretation.
const timePart = /^(?:[0-9零〇一二两三四五六七八九十百年月日号周星期礼拜上中下本个第天今明后前早晨午夜晚凌间时分半刻点整至到钟距过再每从在的T:/-])+$/u;
function explicitNewTask(raw,title) {
  const words = requestWords(raw,title);
  if (!words.includes('#')) return false;
  const clean = words.replace(/^(?:请|麻烦|劳驾)?(?:你)?(?:帮我|给我|替我)?/u,'');
  const reminder = /^(.*?)(?:记得提醒我|提醒我|叫我)(.*)$/u.exec(clean);
  if (reminder && (!reminder[1] || timePart.test(reminder[1]))) {
    const parts=reminder[2].replace(/^(?:记得|要)/u,'').replace(/(?:一下|吧)$/u,'').split('#');
    if (parts.length === 2 && parts.every(part=>!part || timePart.test(part))) return true;
  }
  if (/^(?:(?:添加|新增|创建|设|设置|建|记|加|安排|记录)(?:一条|个|一项|一个)?(?:待办|事项|日程|任务|提醒)(?:为|叫|是)?#|(?:把|将)#(?:添加|加入|记入|写入|放进|列入)(?:我的)?(?:待办|日程|手帐)(?:清单|里)?)(?:吧)?$/u.test(clean)) return true;
  return /^(?:记一下|记下来|记得记下)#(?:吧)?$/u.test(clean);
}

function canCreateTask(raw,item,pending,previous) {
  // Validate the original request before replacing the proposed title. A
  // provider can otherwise swallow a quote, a condition or an alternative
  // date into the title and hide those words from the write gate.
  const original=String(raw || '').normalize('NFKC');
  if (/[?？\n]/u.test(original) || /如果|假如|假设|举例|例如|比如|说过|转述|(?:或(?:者)?|还是).{0,12}(?:日|号|点|时)|别帮我|不要(?:帮我)?(?:记|加)|不用(?:帮我)?记/u.test(original)) return false;
  if (explicitNewTask(raw,item.title)) {
    const words=requestWords(raw,item.title);
    const timeGiven=/(?:[0-9零〇一二两三四五六七八九十百]+(?:点|时|[:：][0-5]?\d)|(?:分钟|小时|天)后|(?:凌晨|早上|上午|中午|下午|晚上)\d)/u.test(words);
    if (item.due != null) return timeGiven;
    return !/提醒|叫我|闹钟/u.test(words) && !/(?:[0-9零一二三四五六七八九十]+(?:月|点|时|:\d{2})|今天|明天|后天|明早|明晚)/u.test(original);
  }
  if (typeof pending !== 'string' || pending.trim() !== item.title || item.due == null ||
      !timePart.test(requestWords(raw).replace(/(?:吧|好了)$/u,''))) return false;
  const earlier = previous.slice(0,-1).filter(m=>m.role==='user' || !['reminder','companion','plan','observation'].includes(m.origin));
  const question = earlier.at(-1), intent = earlier.at(-2);
  return question?.role === 'assistant' && /几点|什么时候|何时|哪个?时刻|哪天|日期|时间|何日/u.test(question.content) &&
    intent?.role === 'user' && explicitNewTask(intent.content,pending);
}

// Older conversations may end with a model asking for "嗯" without creating
// any task draft. An acknowledgement of that message authorizes no DB action.
function unbackedAppointmentConfirmation(text,history,now) {
  if (!/^(?:嗯+|好(?:的|啊|呀)?|对(?:的|啊)?|是的|确认|可以|行)[。.!！～~\s]*$/u.test(text)) return null;
  const last=history.at(-1),request=history.at(-2);
  if (last?.role!=='assistant' || last.origin!=='chat' || last.proposal || request?.role!=='user' ||
      !Number.isFinite(last.sent_at) || last.sent_at>now || now-last.sent_at>30*60000) return null;
  if (!/待办|代办|提醒|日程|记一下|帮我记|记录/u.test(request.content) ||
      !/回(?:我|复)|点头|确认|是吗|对(?:吗|吧)/u.test(last.content) ||
      !/记(?:上|下|进|成|为)|写(?:入|进)|设(?:为|成)|加入.{0,6}(?:手帐|待办)/u.test(last.content)) return null;
  return {kind:'ask',title:'',pending:{title:'',at:now},
    reply:'刚才那句确认没有对应的待办草稿。把事项名称发给我，有时间的话一起写上。保存后这里会出现可以打开的手帐回执。'};
}

module.exports = {draftConsent,postponeMinutes,canCreateTask,unbackedAppointmentConfirmation};
