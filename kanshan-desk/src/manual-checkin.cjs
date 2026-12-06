const manualCheckinReply='打卡由你手动确认。普通待办在「日程手帐」勾选，长期目标的步骤也可以在「目标与打卡」勾选。';
const checkboxVerb=/(?:打(?:个|一下)?卡|勾(?:选|上|掉|一下)|打(?:上|个)?[勾钩]|划掉|(?:标记|标注|标|设|改|记)(?:回|为|成|作)?(?:已|未)?完成|(?:取消|撤销).{0,60}完成状态)/u;

// Only route a request to operate the checkbox. A status report (e.g. “听完了”)
// or a different request about check-ins should continue through normal chat.
function isManualCheckinRequest(text,rows=[]) {
  const value=String(text||'').trim();
  if (!value) return false;
  let request=value.replace(/^(?:那(?:就)?|好(?:的)?[，,\s]*|行[，,\s]+|嗯[，,\s]+)(?=帮我|替我|给我|请|打卡)/u,'');
  for (const {title} of rows) if (title) request=request.replaceAll(title,'这项');
  if (/是否|哪些|哪几|几项|几次|多少|什么状态|查(?:看|查|询)|(?:已|已经|还没|并未|尚未)(?:被)?(?:打卡|勾选)|(?:打卡|勾选|勾上|划掉)(?:了没|了没有|了吗|了么|了嘛|过没|没[？?]?$)/u.test(request)) return false;
  if (/(?:如果|比如|举例|他说|她说|你说过|刚才说|不要|不用|先别|不需要)|(?:提醒我|到时候|等我|计划|准备).{0,30}(?:打卡|勾选|勾上)|(?:打卡|勾选)(?:的)?(?:记录|历史|海报|功能|界面|统计|次数|习惯|设置|提醒)|(?:已经|刚刚?|刚才|昨天|自己|还没|没有)(?:给.{0,30})?打(?:过|了)?卡/u.test(request)) return false;
  if (/^(?:please\s+)?(?:check\s+(?:me\s+)?in|check\s+off\b.+|mark\s+.+\s+(?:as\s+)?(?:complete|done))[.!?\s]*$/i.test(request)) return true;
  if (/(?:添加|新建|创建|新设|记个)(?:一个)?(?:提醒|任务|事项|待办|日程)|(?:查看|了解|看看|查询|删除|取消|关闭|推迟).{0,50}(?:提醒|闹钟)/u.test(request)) return false;
  const clauses=request.split(/[，,。；;：:\n]/u).map(s=>s.trim()).filter(Boolean);
  // An imperative can introduce its object in the next clause, in either order.
  if (clauses.length===2 && /^(?:(?:请|帮我|给我)\s*)?打(?:个|一下)?卡(?:吧)?$/u.test(clauses[0]) &&
      !/[?？]|怎么|什么|哪一|如何|别|不打|不想|取消|撤销|删除/u.test(clauses[1])) return true;
  const clause=clauses.at(-1) || '';
  if (!checkboxVerb.test(clause)) return false;
  if (/^(?:第?[\d一二三四五六七八九十两]+(?:个|项|条|号)?\s*也?\s*)?(?:打卡|勾上)(?:吧|一下)?[。！!]?$/u.test(clause)) return true;
  if (/(?:也|的|提前|先)打(?:个)?卡(?:吧|一下)?[。！!]?$/u.test(clause) &&
      !/(?:还没|没有|未曾|别人|[他她]的|据说|想了解|介绍)/u.test(clause)) return true;
  return /^(?:帮我|替我|给我|请|麻烦|把|将|给|为(?!什么)|能不能|能否|你能|你可以|可以|我要|我想|怎么|如何|在哪|撤销|取消|重新|手动|这项|这个任务|任务|待办|勾选|勾上|打个?卡|标记为|标为)/u.test(clause);
}

module.exports={manualCheckinReply,isManualCheckinRequest};
