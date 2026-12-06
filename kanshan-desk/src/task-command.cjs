const {manualCheckinReply,isManualCheckinRequest}=require('./manual-checkin.cjs');
const operations=new Set(['cancel_reminder','delete']);
const taskCommandInstruction='仅在用户本轮明确要求取消提醒或删除普通待办时，返回 {"action":"task_command","operation":"cancel_reminder|delete","title":"本轮用户实际说出的待办标题，未指明则空"}。取消闹钟保留事项用 cancel_reminder，删除事项用 delete。打卡由用户在手帐手动勾选。用户说做完了，可以正常回应和讨论下一步，不能据此取消提醒或删除待办。';
const normalize=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'');

function readTaskCommand(data) {
  if (data?.action!=='task_command' || !operations.has(data.operation)) return null;
  return {operation:data.operation,title:typeof data.title==='string'?data.title.trim().slice(0,180):''};
}

// Keep separate named tasks; discard a shorter name only when every mention
// lies inside a longer real title (e.g. “考试” in “期中考试”).
function explicitTaskMatches(text,rows) {
  const source=normalize(text), spans=[];
  if (!source) return [];
  for (const row of rows) {
    const name=normalize(row.title);
    if (!name) continue;
    for (let start=source.indexOf(name);start!==-1;start=source.indexOf(name,start+name.length))
      spans.push({row,start,end:start+name.length});
  }
  const matches=spans.filter(a=>!spans.some(b=>a.start>=b.start && a.end<=b.end && b.end-b.start>a.end-a.start));
  return [...new Set(matches.map(m=>m.row))];
}

const cancelClock=/(?:取消|删除|删掉|删了|去掉|移除|清除|关闭|关掉|撤销|关了).{0,100}?(?:提醒|闹钟)|(?:提醒|闹钟).{0,25}?(?:取消|删除|删掉|去掉|移除|清除|关闭|关掉|关了)|(?:别再|不用再?|不要再|不必再)提醒/u;
const removeVerb=/(?:删除|删掉|删了|移除|去掉|取消|撤掉)/u;
const completeVerb=/(?:打(?:个)?卡|勾(?:选|掉|上)|标(?:记|为).{0,8}完成|(?:已经|已)(?:经)?(?:完成|结束|交卷|考完|做完|写完|提交|交了|搞定)|(?:完成|搞定|做完|考完|写完|学完|交卷|结束)了)/u;
const informational=/(?:怎么(?:样|办|才能|去)?|如何|为什么|为啥|能否解释|假如|假设|如果|比如|举例|意味着|是什么意思|是不是|能不能查|有没有|[?？]|(?:了吗|没呢|了没|了没有|完没|完了吗)[。！!\s]*$)/u;
const negated=/(?:别|不要|不用|先别|不想|不必|不需要)(?:帮我|给我|再|把|将|替我|先|自动|去)*.{0,40}?(?:勾|打卡|删|取消|关闭|标记)|(?:还没|并未|没有|尚未|未曾)(?:做完|考完|完成|交卷|勾选|打卡)/u;
function notAnOrder(value,rows=[]) {
  const words=normalize(value);
  let statement=words;
  for(const t of explicitTaskMatches(value,rows))statement=statement.replaceAll(normalize(t.title),'');
  if (/(?:查看|看看|生成|导出|介绍|解释|设计|实现|开发).{0,24}(?:打卡|完成|提醒).{0,20}(?:记录|海报|统计|次数|方法|功能|系统|历史|界面)/u.test(statement))return true;
  if(informational.test(value) || negated.test(statement) ||
      /(?:没|未|不|别)(?:有|再|给我|替我)?(?:打.{0,4}卡|做|删|完成|提交|考完|勾)|(?:还没|并未|尚未)做/u.test(statement)) return true;
  if(/(?:别人|[她他]|同学|同事|朋友|对方|老师)(?:们|都|说|刚刚|刚|今天|已经|也|把|已|还)*?(?:完成|打卡|删|做完|提交)|(?:刚才说|说过|提到|写着|写道|表示|转述|据说|[她他]说)|(?:演示|测试|试用).{0,60}(?:命令|功能|这句)|这句话/u.test(statement)) return true;
  if(/(?:提醒我|帮我记|我要|想要|准备|争取|打算|计划|到时候|等我).{0,32}(?:完成|考完|提交)/u.test(statement) ||
      /(?:提醒我|帮我记|记个待办|到时候|等我).{0,32}(?:打卡|勾掉)/u.test(statement) ||
      /^(?:明天|后天|下周|下星期|下个月|以后|将来).{0,30}(?:完成|打卡|提交)/u.test(statement)) return true;
  for(const [,quoted] of value.matchAll(/["“「『‘']([^"”」』’'\n]+)["”」』’']/gu))
    if (!rows.some(t=>normalize(t.title)===normalize(quoted)) && (completeVerb.test(quoted) || removeVerb.test(quoted)))return true;
  // “张三已经完成了……” is a report about someone else. Direct reports
  // start with the user's subject, a timing adverb, or the named task itself.
  const before=statement.match(/^(.*?)(?:已经完成|完成了|已经做完|做完了|已经提交|提交了|已打卡)/u)?.[1];
  return Boolean(before && !/^(?:我(?:们|自己)?|本人|这项|那项|任务|事项|待办|它|这件事|今天|刚刚?|刚才|现在|终于|也|都|确定|确实|都已经|已经|已|把|将|给|帮我|请|还|先|之前|顺利|打卡|标记|为|成|勾选|那个|这个|一项|一下)*$/u.test(before));
}
function detectTaskOperation(text,rows=[]) {
  const value=String(text||'').trim();
  if (!value || notAnOrder(value,rows)) return null;
  const mentioned=explicitTaskMatches(value,rows), named=mentioned.length>0;
  // Bind removal to an explicit request. A report can mention a task such as
  // “删除旧文件” and should not authorize deleting that task from the journal.
  const order=value.split(/[，,。；;！!\n]/u).find(clause=>{
    const words=normalize(clause).replace(/^(?:(?:请你?|麻烦你?|帮我|给我|替我|我想要?|我要|现在|先|再|就|也)+)/u,'');
    return removeVerb.test(words) || cancelClock.test(words) ? !/^(?:我|本人|已|刚|今天|昨天|终于|做完|完成|做过|聊|想问|问一下)/u.test(words) : false;
  });
  if (!order) return null;
  let request=normalize(order);
  for(const row of mentioned)request=request.replaceAll(normalize(row.title),'·');
  const clock=cancelClock.test(request);
  const item=/(?:删|移除|取消|撤掉|去掉).{0,100}?(?:这个|那?项)?(?:待办|事项|任务|日程)|(?:待办|事项|任务|日程).{0,32}?(?:删|移除|取消|撤掉)/u.test(request);
  if (isManualCheckinRequest(value,rows)) return null;
  if (!clock && /(?:打卡|勾选|完成状态)/u.test(request) && /(?:取消|撤销)/u.test(request)) return null;
  if (clock && !/(?:待办|事项|任务|日程)(?:和|及|以及|连同).{0,8}(?:提醒|闹钟)/u.test(request)) return 'cancel_reminder';
  if (item || (named && removeVerb.test(request))) return 'delete';
  return null;
}

const pendingKey='pendingTaskCommand';
const selectionOnly=text=>normalize(text).replace(/^(?:我要选|我选择|我指的是|我说的是|就是|我选|选择|选|是)/u,'').replace(/(?:这一项|那一项|这项|那项|这个|那个|吧)$/u,'');
const snapshot=t=>({id:t.id,title:t.title,due:t.due,created:t.created,version:t.version,goal:t.goal});
const unchanged=(a,b)=>a.id===b.id && a.created===b.created && a.title===b.title && a.due===b.due && a.version===b.version && a.goal===b.goal;
const numbered=text=>{
  const m=/^(?:选(?:择)?|就是|我选)?第?([1-8一二三四五六七八])(?:个|项|条)?$/u.exec(normalize(text));
  return m ? Number(m[1]) || '一二三四五六七八'.indexOf(m[1])+1 : 0;
};

class TaskCommands {
  constructor(timeline) {
    this.timeline=timeline;
  }
  rows() {
    return this.timeline.db.prepare(`SELECT t.id,t.title,t.due,t.reminded,t.reminder_enabled AS reminderEnabled,t.completed,t.created,t.completion_version AS version,t.reported_done_at AS reportedDoneAt,g.title AS goal
      FROM todo t LEFT JOIN long_goal_step s ON s.task_id=t.id LEFT JOIN long_goal g ON g.id=s.goal_id AND g.removed=0
      ORDER BY t.completed IS NOT NULL,t.due IS NULL,t.due,t.created DESC,t.id`).all();
  }
  ask(operation,choices,now,explanation='') {
    if (!choices.length) {
      this.timeline.setSetting(pendingKey,null);
      return explanation || '手帐里没有找到可处理的待办。';
    }
    const visible=choices.slice(0,8);
    this.timeline.setSetting(pendingKey,{operation,choices:visible.map(snapshot),at:now});
    const verb={cancel_reminder:'取消哪一项的提醒',delete:'删除哪一项待办'}[operation];
    const options=visible.map((row,i)=>{
      const info=[row.goal,row.due!=null && new Date(row.due).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})].filter(Boolean);
      return (i+1)+'. '+row.title+(info.length?'（'+info.join(' · ')+'）':'');
    });
    return (explanation?explanation+'\n':'')+'要'+verb+'？回复待办名称或下面的序号。\n'+options.join('\n');
  }
  apply(op,row,now,onUpdate) {
    if (!operations.has(op)) return manualCheckinReply;
    const title='「'+row.title+'」';
    if (row.completed!=null && op!=='delete') return title+'已经完成，手帐不会再为它发送到点提醒。';
    if (row.goal) return title+'属于长期目标「'+row.goal+'」。要更改它的安排，请在目标中调整剩余计划。';
    if (op==='cancel_reminder') {
      if (row.due==null || !row.reminderEnabled) return title+'没有设置到点提醒，仍保留在待办里。';
      this.timeline.updateTask(row.id,row.title,row.due,false);
      onUpdate();
      return title+'的到点提醒已取消，事项仍在待办里。';
    }
    this.timeline.removeTask(row.id);
    onUpdate();
    if (this.timeline.setting('lastTask')===row.id) this.timeline.setSetting('lastTask',null);
    return title+'已从待办删除，相关提醒也已取消。';
  }
  recentReference(value,rows,now) {
    // A bare “取消这个提醒” may refer back; “取消某个未登记事项的提醒”
    // names a different object and must not fall through to a nearby notice.
    const phrase=normalize(value).replace(/(?:请|麻烦|帮我|请你|给我|替我|再|一下|吧)/gu,'');
    const clock=/^(?:(?:把|将)?(?:这条|这个|这项|它的|它|那个|该|的)?(?:到点|定时)?(?:提醒|闹钟)(?:取消|删除|删掉|去掉|关掉|关闭|移除)(?:了)?|(?:取消|删除|删掉|去掉|关掉|关闭|移除)(?:这条|这个|这项|它的|那个|该)?(?:到点|定时)?(?:提醒|闹钟)(?:了)?|(?:不用|别|不要|不必)提醒我?(?:了)?)$/u;
    const parts=value.split(/[，,。！!；;\n]+/u).filter(p=>p.trim());
    const clauses=parts.map(p=>normalize(p).replace(/(?:请|麻烦|帮我|请你|给我|替我|再|一下|吧)/gu,''));
    const referencesAlarm=clock.test(phrase) || (clauses.length===2 && clauses.some(p=>clock.test(p)));
    if (!referencesAlarm)return [];
    const assertion=clauses.find(p=>!clock.test(p));
    if (assertion) {
      const body=assertion.replace(/^(?:本人|我们?|已经|已|刚刚?|今天|终于|都|也|先|现在)+/u,'');
      if (!/^(?:做完|完成|搞定|结束|处理好)[了啦咯]?$/u.test(body)) {
        const action=/^([\p{Script=Han}]{1,3}?)完[了啦咯]?$/u.exec(body)?.[1] ||
          /^([\p{Script=Han}]{1,3})[了啦咯]$/u.exec(body)?.[1];
        if(!action)return [];
        rows=rows.filter(t=>normalize(t.title).includes(action));
      }
    }
    let history=this.timeline.chat().filter(m=>m.sent_at>=now-15*60000 && m.sent_at<=now+1000);
    if(history.at(-1)?.role==='user' && history.at(-1).content===value) history=history.slice(0,-1);
    const lastUser=history.findLastIndex(m=>m.role==='user');
    const turn=history.slice(lastUser<0?0:lastUser);
    const explicit=lastUser>=0 && !notAnOrder(turn[0].content,rows) ? explicitTaskMatches(turn[0].content,rows) : [];
    const fromMessages=new Set(explicit);
    for (const m of turn) {
      if(m.role!=='assistant')continue;
      const p=m.proposal;
      if (p?.kind==='receipt' || p?.kind==='task-reminder') {
        const id=p.kind==='receipt'?p.receipt:p.taskId;
        for(const t of rows)if(t.id===id && t.title===p.title && t.due===p.due && t.created<=m.sent_at)
          fromMessages.add(t);
      } else if (!p && m.content.startsWith('到提醒时间了：')) {
        // Older clients wrote single due notices as plain text. Pair the exact
        // client template with the durable delivery timestamp; never mine a
        // free-form assistant message for a task name.
        for (const t of rows) if (t.reminded!=null && Math.abs(t.reminded-m.sent_at)<5000 &&
            m.content==='到提醒时间了：'+t.title.slice(0,26)) fromMessages.add(t);
      }
    }
    return [...fromMessages];
  }
  handle(text,now,hint) {
    return this.execute(text,now,hint)?.reply ?? null;
  }
  execute(text,now,hint) {
    let updated=false;
    const reply=this.resolve(text,now,hint,()=>{updated=true;});
    return reply==null ? null : {reply,updated};
  }
  resolve(text,now,hint,onUpdate) {
    const value=String(text||'').trim(),selection=selectionOnly(value);
    let saved=this.timeline.setting(pendingKey);
    if (saved && (!operations.has(saved.operation) || !Array.isArray(saved.choices))) {
      this.timeline.setSetting(pendingKey,null);
      saved=null;
    }
    if(!saved && !hint && !/待办|事项|任务|日程|提醒|闹钟|打.{0,2}卡|勾|钩|删|取消|移除|完成|划掉|别再|check|mark/iu.test(value)) return null;
    const rows=this.rows();
    if (isManualCheckinRequest(value,rows) || hint?.operation==='complete') {
      if (saved) this.timeline.setSetting(pendingKey,null);
      return manualCheckinReply;
    }
    if (saved && (now<saved.at || now-saved.at>30*60000)) {
      this.timeline.setSetting(pendingKey,null);
      saved=null;
    }
    if (saved && /^(?:算了|取消|不用了|先不用|都不是|都不选|先不选|先别改)$/u.test(normalize(value))) {
      this.timeline.setSetting(pendingKey,null);
      return '好，这次没有更改待办。';
    }
    let op=detectTaskOperation(value,rows);
    if (saved && !op) {
      const index=numbered(value);
      let selected=index ? saved.choices.slice(index-1,index) : saved.choices.filter(t=>normalize(t.title)===selection);
      if(selected.length>1) {
        const open=selected.filter(t=>rows.some(r=>r.completed==null && unchanged(t,r)));
        if(open.length)selected=open;
      }
      if (selected.length>1) return this.ask(saved.operation,selected,now,'有同名事项，请按序号选择。');
      if (selected.length===1) {
        this.timeline.setSetting(pendingKey,null);
        const live=rows.find(t=>unchanged(t,selected[0]));
        return live ? this.apply(saved.operation,live,now,onUpdate) : '刚才列出的待办已变动，这次没有更改。';
      }
      const outside=rows.filter(t=>!saved.choices.some(s=>s.id===t.id) && normalize(t.title)===selection);
      if (!index && outside.length) {
        this.timeline.setSetting(pendingKey,null);
        return outside.length===1 ? this.apply(saved.operation,outside[0],now,onUpdate) : this.ask(saved.operation,outside,now);
      }
      this.timeline.setSetting(pendingKey,null);
      if(index) return '刚才的选项里没有这个序号，这次没有更改。';
    }
    const modelTitle=hint?.title ? normalize(hint.title) : '';
    if (!op && operations.has(hint?.operation)) {
      // A model-suggested title or ID must never substitute for the user's own
      // words. Require an independent indication of the requested operation.
      if (hint.operation==='delete' && !notAnOrder(value,rows) && /^(?:请|麻烦|帮我|给我|替我|把|将|这个|那个|这项|那项|这条|那条)*(?:删除|删掉|移除)(?:一下|吧)?$/u.test(normalize(value)) && !modelTitle) op='delete';
      else return '请说明要取消哪项提醒，或要删除哪项待办。';
    }
    if (!op) return null;
    if (saved) this.timeline.setSetting(pendingKey,null);
    let named=explicitTaskMatches(value,rows);
    if (named.length>1) {
      const wantsHistory=op==='delete' && /(?:已(?:经)?完成|打过卡|勾掉)(?:的|了的)|(?:过去|之前|历史)的/u.test(value);
      const preferred=named.filter(t=>wantsHistory ? t.completed!=null : t.completed==null);
      if (preferred.length) named=preferred;
      if (op==='cancel_reminder') {
        const enabled=named.filter(task=>task.due!=null && task.reminderEnabled);
        if (enabled.length) named=enabled;
      }
    }
    if (named.length===1) return this.apply(op,named[0],now,onUpdate);
    if (named.length>1) return this.ask(op,named,now,'有多项相符，这次先不改。');
    const open=rows.filter(t=>t.completed==null);
    if (op==='cancel_reminder') {
      const reference=this.recentReference(value,open.filter(t=>!t.goal && t.due!=null && t.reminderEnabled),now);
      if(reference.length===1) return this.apply(op,reference[0],now,onUpdate);
      if(reference.length>1) return this.ask(op,reference,now,'刚才涉及多项待办。');
    }
    const choices=op==='cancel_reminder'?open.filter(t=>t.due!=null && t.reminderEnabled):open;
    return this.ask(op,choices,now);
  }
}
module.exports={TaskCommands,taskCommandInstruction,readTaskCommand,detectTaskOperation,explicitTaskMatches};
