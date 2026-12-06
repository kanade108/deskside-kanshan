const {manualCheckinReply} = require('./manual-checkin.cjs');

// A model response can discuss an existing checkbox or a user's own progress.
// Neither is an acknowledgement that the assistant changed the journal.
const mark = /打(?:个|过|好|了)?卡|勾(?:上|掉|选|好|完)|打(?:上|了)?[勾钩]|(?:标(?:记|注)?|设|改|记)(?:为|成|作)(?:已)?完成|划(?:掉|去)/u;
const actor = /我|本喵|本狐|看山|(?:帮|替|给|为|代)你/u;
const manner = /(?:来|这就|就|马上|现在|会|能|可以|已经|已|刚才|刚|也|先|直接|顺手|自动|手动|都|帮你|替你|给你|为你|代你)*/u;
const target = /(?:(?:把|将|在|给|为).{1,100}?)?/u;
const assistantMarks = new RegExp('(?:'+actor.source+')'+manner.source+target.source+'(?:'+mark.source+')','u');
const nonActing = /(?:不能|不会|无法|没有|没法|没能|不再|不用|不可以|不支持|不负责|请勿|不要)(?:自动|直接|主动|再|帮你|替你|代你|给你)*(?:把.{1,80})?(?:打|勾|标|划|记上)|(?:查看|查询|看到|看见|听说|解释|指导|核对).{0,18}(?:打卡|勾选|标记|划掉)/u;
const bareReceipt = /^(?:好(?:的)?|行|没问题|收到|嗯|喵|都|这项(?:待办|任务)?|这一步|这条|它|[「《“][^」》”]*[」》”]|\s)*(?:(?:已经|已|刚刚?|成功)(?:打(?:过|好)?卡|勾[选上掉好]|打[勾钩]|标(?:记|注)?[为成](?:已)?完成|划掉)|(?:打卡|勾[选上掉好]|划掉|打[勾钩])(?:好了|成功|完成|啦|了|完毕))/u;
const englishClaim = /\b(?:I(?:['’](?:ll|ve)|\s+(?:have|will|can))?\s+(?:(?:already|just|can|have)\s+)*(?:(?:check(?:ed)?|tick(?:ed)?)\s+(?:it|that|this|the\s+(?:task|item))\s+off|(?:check(?:ed)?|tick(?:ed)?)\s+off\b|mark(?:ed)?\b.{0,60}\b(?:done|complete[d]?)\b|log(?:ged)?\s+(?:it|your check-in)\s+for you))\b/iu;

function claimsAssistantCheckin(text, tasks=[]) {
  if (typeof text !== 'string') return false;
  return text.replace(/[*_`]/gu,'').split(/[。！？!?；;\n，,～~]/u).some(part => {
    const clause = part.trim();
    if (englishClaim.test(clause)) return true;
    if (nonActing.test(clause) || /(?:打卡|勾选)(?:记录|方法|提醒|海报|攻略|教程)/u.test(clause)) return false;
    if (bareReceipt.test(clause)) {
      // A title followed by a status can be a legitimate read from the shared
      // journal. Match the named row, including duplicate titles, before reuse.
      const named = /^[「《“]([^」》”]+)[」》”]/u.exec(clause);
      const rows = named ? tasks.filter(task=>task.title===named[1]) : [];
      return !rows.length || rows.some(task=>task.completed==null);
    }
    if (/^(?:已经|已)(?:把|将).{1,100}(?:标(?:记|注)?[为成](?:已)?完成|勾[上选掉]|打[勾钩])/u.test(clause)) return true;
    return assistantMarks.test(clause) ||
      /(?:帮|替|给|为)你(?:在手[帐账]里)?记上(?:了|啦|吧|喵|$)/u.test(clause) ||
      /(?:我|本喵|看山).{0,18}(?:把|将).{1,60}(?:移入|移到|放进)(?:已完成|完成列表)/u.test(clause);
  });
}

const safeCheckinReply = (text,tasks) => claimsAssistantCheckin(text,tasks) ? manualCheckinReply : text;
module.exports = {claimsAssistantCheckin, safeCheckinReply};
