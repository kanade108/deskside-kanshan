const { localDay } = require('./calendar.cjs');
const {taskRef,rememberTaskPrompt} = require('./companion-topics.cjs');

// The agenda owns scheduled messages. Screen observations and proactive model
// replies never enter this path, even when they mention a task by name.
class Agenda {
  constructor(timeline, goalForStep = () => null) {
    this.timeline = timeline;
    this.goalForStep = goalForStep;
    this.checkedMinute = -1;
    this.startupHandled = false;
    this.deferUntil = 0;
  }

  reminder(now, advanceMinutes) {
    const due = this.timeline.dueTasks(now);
    if (due.length) {
      const first = due[0].title.slice(0, 26);
      const prompted = this.timeline.tasks().find(t=>t.id===due[0].id);
      if (prompted) rememberTaskPrompt(this.timeline,prompted,now);
      this.timeline.setSetting('lastTask', due.length === 1 ? due[0].id : null);
      return {
        due: true,
        task: due.length===1 ? due[0] : null,
        text: due.length === 1 ? `到提醒时间了：${first}` : `有 ${due.length} 项待办到了提醒时间，先看看「${first}」。`,
      };
    }
    if (!advanceMinutes) return;
    const upcoming = this.timeline.upcoming(now, advanceMinutes * 60_000);
    if (!upcoming.length) return;
    const [first] = upcoming;
    const prompted = this.timeline.tasks().find(t=>t.id===first.id);
    if (prompted) rememberTaskPrompt(this.timeline,prompted,now);
    const minutes = Math.max(1, Math.ceil((first.due - now) / 60_000));
    const more = upcoming.length > 1 ? ` 另有 ${upcoming.length - 1} 项也快到时间了。` : '';
    return { due: false, task:upcoming.length===1 ? first : null, text: `还有约 ${minutes} 分钟就到「${first.title}」了。${more}` };
  }

  reminderStatus(question, now) {
    const why=/(?:为什么|为啥|怎么).{0,6}?(?:没(?:有)?|不).{0,4}?提醒/.exec(question);
    if (!why) return null;
    const normalize=s=>s.replace(/[\s，。！？、：；,.!?：“”‘’「」《》]/gu,'').toLowerCase();
    const subject=question.slice(why.index+why[0].length).trim().replace(/^(?:过)?我(?:一下)?[，,:：\s]*/,'')
      .replace(/[呢呀啊吗？?。!！\s]+$/u,'').trim();
    const query=normalize(question), hint=normalize(subject);
    const matches=this.timeline.tasks().filter(t=>{
      const title=normalize(t.title);
      return title && (query.includes(title) || (hint.length>=2 && title.includes(hint)));
    });
    if (!matches.length) {
      if (!subject || /^(这|那)(件事|个|项|一项|一下)?$/.test(subject) ||
          /娱乐|摸鱼|刷视频|玩游戏|看视频|主动监督/.test(question)) return null;
      return '手帐里没有找到与「'+subject.slice(0,80)+'」相符的待办。你当时给它起的是什么名字？';
    }
    const clock=at=>new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
    return matches.slice(0,4).map(task=>{
      const label='「'+task.title+'」';
      if (task.due!=null && task.reminderEnabled===0) return label+'安排在 '+clock(task.due)+'，到点提醒已关闭。';
      if (task.reminded!=null) return label+'的提醒已在 '+clock(task.reminded)+' 写入看山来信。'+
        (task.completed!=null?'这项待办已勾选完成。':'');
      if (task.completed!=null) return label+'已在 '+clock(task.completed)+' 勾选完成，没有到点提醒记录。';
      if (task.due==null) return label+'还没有设置提醒时间。';
      if (task.due>now) return label+'将在 '+clock(task.due)+' 提醒，目前还没到时间。';
      return label+'设在 '+clock(task.due)+'，到目前还没有到点提醒记录。看山运行且桌面解锁后会检查到期事项。';
    }).join('\n');
  }

  complete(id, done, now) {
    const task = this.timeline.tasks().find(t => t.id === id);
    if (!task || Boolean(task.completed) === done) return;
    this.timeline.completeTask(id, done, now);
    if (!done) return;
    if (this.timeline.setting('lastTask') === id) this.timeline.setSetting('lastTask', null);
    const [,end] = localDay(new Date(now));
    const next = this.timeline.tasks().find(t => t.completed == null && !t.reportedDoneAt && (t.due == null || t.due < end));
    return `「${task.title}」勾掉了。` +
      (next ? `下一件是「${next.title}」，先伸个懒腰吧。` : '今天没有需要继续推进的待办了。');
  }

  deferBrief(now, milliseconds) {
    this.deferUntil = Math.max(this.deferUntil, now + milliseconds);
  }

  restartPlanInterval(hours, now) {
    this.timeline.setSetting('planCadence', hours ? {hours, from:now} : null);
  }

  // The local revision is never sent to a model. It also accounts for rows not
  // included in the bounded model context and for crossing local midnight.
  revision(now, tasks = this.timeline.tasks()) {
    const [start] = localDay(new Date(now));
    return JSON.stringify([start,tasks.map(t => [t.id,t.title,t.created,t.version,t.due,t.completed,t.reportedDoneAt])]);
  }

  companionJournal(now) {
    const tasks = this.timeline.tasks();
    const [start,end] = localDay(new Date(now));
    const open = tasks.filter(t => t.completed == null && !t.reportedDoneAt);
    const dueToday = open.filter(t => t.due >= start && t.due < end);
    const overdue = open.filter(t => t.due != null && t.due < start).reverse();
    const unscheduled = open.filter(t => t.due == null);
    const nextDays = open.filter(t => t.due >= end).slice(0,3);
    const upcoming = open.filter(t => t.due >= now && t.due < now+86400000).slice(0,5);
    const closed = tasks.filter(t => (t.completed ?? t.reportedDoneAt) >= now - 86400000)
      .sort((a,b) => (b.completed ?? b.reportedDoneAt) - (a.completed ?? a.reportedDoneAt)).slice(0,12);
    const chosen = [...new Set([...dueToday.slice(0,8),...overdue.slice(0,5),...unscheduled.slice(0,5),...upcoming,...nextDays,...closed])];
    return { revision:this.revision(now,tasks), planBrief:this.planBrief(now,false,tasks),
      upcoming:upcoming.map(({id,title,due}) => ({id,title,due})),
      journal:chosen.map(({id,title,created,version,due,completed,reportedDoneAt}) => ({
        id,title,created,version,due,
        status:completed != null ? 'checked' : reportedDoneAt ? 'reported' : due >= end ? 'future' : 'open',
        ...(completed != null || reportedDoneAt ? {at:completed ?? reportedDoneAt} : {}),
      })) };
  }

  planBrief(now, startup, tasks = this.timeline.tasks(), onTarget) {
    const [start, end] = localDay(new Date(now));
    const open = tasks.filter(task => task.completed == null && !task.reportedDoneAt);
    const today = open.filter(task => task.due >= start && task.due < end);
    const overdue = open.filter(task => task.due != null && task.due < start);
    const next = today[0] || overdue.at(-1) || open.find(task => task.due == null) || (startup && open[0]);
    if (!next) {
      if (!startup) return '';
      const done = tasks.filter(task => task.completed >= start && task.completed < end).length;
      if (done) return '今天已打卡 '+done+' 项，目前没有需要推进的待办。';
      if (tasks.some(task => task.completed == null && task.reportedDoneAt))
        return '已记下你说过完成的事项。今天没有其他待推进的安排。';
      return '今天的手帐里还没有待办。有想做的事，跟我说一声。';
    }

    let when = '还没定时间';
    if (next.due != null) {
      const options = {hour:'2-digit', minute:'2-digit', hour12:false};
      const sameDay = next.due >= start && next.due < end;
      if (!sameDay) Object.assign(options, {month:'numeric', day:'numeric'});
      when = (next.due < now ? '原定' : '安排在') + (sameDay ? '今天 ' : '') +
        new Date(next.due).toLocaleString('zh-CN', options);
    }
    const goal = this.goalForStep(next.id);
    const doneToday = tasks.filter(task => task.completed >= start && task.completed < end).length;
    const reported=tasks.filter(task=>task.completed==null && task.reportedDoneAt).length;
    const progress = goal ? `「${goal.title}」已完成 ${goal.done}/${goal.total} 步。` :
      `今天已完成 ${doneToday} 项，` + (reported
        ? `还有 ${open.length} 项待推进，另有 ${reported} 项你已说过做完。` : `手帐里还有 ${open.length} 项待办。`);
    const estimate = goal?.minutes ? `，预计 ${goal.minutes} 分钟` : '';
    onTarget?.(taskRef(next));
    const intro = next.due >= end ? '接下来的安排是' : '下一步是';
    return `${progress}${intro}「${next.title}」，${when}${estimate}。`;
  }

  daily(now, quiet, category, settings = {}, onTarget) {
    const minute = Math.floor(now / 60_000);
    if (minute === this.checkedMinute || quiet || now < this.deferUntil) return [];
    this.checkedMinute = minute;
    const date = new Date(now);
    const [start] = localDay(date);
    const {planOnStart = 'daily', planEveryHours = 0} = settings;
    const startup = planOnStart === 'always' ? !this.startupHandled :
      planOnStart === 'daily' && this.timeline.setting('greeted') !== start;
    this.startupHandled = true;

    const cadence = this.timeline.setting('planCadence');
    const reset = cadence?.hours !== planEveryHours || !Number.isFinite(cadence?.from) || cadence.from > now;
    const intervalDue = !reset && planEveryHours > 0 && now - cadence.from >= planEveryHours * 3_600_000;
    if (planEveryHours ? reset || startup || intervalDue : cadence != null)
      this.restartPlanInterval(planEveryHours, now);
    if (startup)
      this.timeline.setSetting('greeted', start);
    if (startup || intervalDue) {
      const brief = this.planBrief(now, startup, this.timeline.tasks(), ref => {
        rememberTaskPrompt(this.timeline,ref,now);
        onTarget?.(ref);
      });
      if (brief) return [brief];
    }
    if (settings.reminders !== false && date.getHours() === 22 && category === 'aligned' && this.timeline.setting('bedtime') !== start) {
      this.timeline.setSetting('bedtime', start);
      return ['还在忙呀。把手头这一步收个尾，让眼睛也休息一下吧。'];
    }
    return [];
  }
}

module.exports = { Agenda };
