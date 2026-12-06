const test=require('node:test');
const assert=require('node:assert/strict');
const {Timeline}=require('../src/timeline.cjs');
const {queryDayAgenda}=require('../src/day-agenda.cjs');

const at=s=>new Date(s).getTime();
const now=at('2026-12-31T18:00:00');
function journal(t) {
  const timeline=new Timeline(':memory:');
  t.after(()=>timeline.close());
  const add=(title,time)=>timeline.addTask(title,time==null?null:at(time),now-1);
  const ask=(text,time=now)=>queryDayAgenda(timeline,text,time);
  return {timeline,add,ask};
}

test('tomorrow and Jan 1 at year end mean the same saved local schedule across midnight',t=>{
  const {timeline,add,ask}=journal(t);
  add('不要显示去年的计划','2026-01-01T11:00:00');
  add('年末收尾','2026-12-31T23:59:59');
  add('交模型报告','2027-01-01T00:00:00');
  const sent=add('发送实验记录','2027-01-01T11:30:00');
  timeline.db.prepare('UPDATE todo SET reported_done_at=? WHERE id=?').run(now,sent);
  const checked=add('预习第二章','2027-01-01T20:00:00');
  timeline.completeTask(checked,true,now-5000);
  add('下一天的日程','2027-01-02T00:00:00');
  add('无日期的私人事项',null);
  for (const text of ['1月1日要干什么','1月1日我要干什么','１月１日我要干什么','明天有什么安排？','我明天要干嘛来着？','一月一号的日程','帮我看看2027-01-01的待办','下周五有什么安排']) {
    const result=ask(text);
    if(text==='下周五有什么安排'){assert.equal(result.day,'2027-01-08');continue;}
    assert.equal(result?.day,'2027-01-01',text);
    assert.match(result.reply,/00:00.*交模型报告（待勾选）/);
    assert.match(result.reply,/11:30.*发送实验记录（你说已完成，待勾选）/);
    assert.match(result.reply,/20:00.*预习第二章（已勾选）/);
    assert.doesNotMatch(result.reply,/去年|年末收尾|下一天|私人/);
  }
  assert.equal(ask('今年1月1日有什么安排？').day,'2026-01-01');
  assert.equal(ask('1月1日原来安排了什么？').day,'2026-01-01');
  assert.equal(ask('1月1日安排了什么？').day,'2027-01-01');
});

test('looks up checkins by completion day and distinguishes empty dates from fully checked days',t=>{
  const {timeline,add,ask}=journal(t);
  const a=add('元旦借书','2027-01-01T14:00:00');
  timeline.completeTask(a,true,at('2026-12-31T15:05:00'));
  const b=add('归档文献',null);
  timeline.completeTask(b,true,at('2026-12-31T18:00:00'));
  assert.match(ask('今天我打卡了哪些事项？').reply,/15:05.*元旦借书[\s\S]*18:00.*归档文献/);
  assert.match(ask('今天的日程').reply,/还没有排定的日程/);
  assert.match(ask('明天还有哪些待办没完成？').reply,/都已勾选/);
  assert.match(ask('明天打卡了什么？').reply,/没有打卡记录/);
  assert.match(ask('明天的待办哪些已经勾选了？').reply,/元旦借书（已勾选）/);
  assert.match(ask('后天的日程').reply,/还没有排定的日程/);
});

test('calendar lookup never claims unrelated dates, proposed tasks, holidays, instructions or quotes',t=>{
  const {timeline,ask}=journal(t);
  timeline.addMessage('assistant','明天的计划草案里有一场模拟答辩。');
  assert.doesNotMatch(ask('明天有什么安排').reply,/答辩/);
  for (const text of ['明天提醒我查快递','帮我安排明天要做什么','1月1日是什么节日？','大家元旦有什么习俗？',
    '1月1日适合做什么？','那部电影里明天要干什么？','同事明天要干什么？','如果明天要干什么怎么办？',
    '我说过「明天有什么安排」','今天和明天有什么安排？','删除明天的日程','明天的日程增加会议',
    '明天下午三点提醒我开会','明天我想聊聊昨天的电影','1月1日的天气怎么样？','我明天有安排','今天有点计划'])
    assert.equal(ask(text),null,text);
  assert.match(ask('2027年2月29日有什么安排？').reply,/不是有效/);
  assert.equal(ask('二月二十九日有什么安排').day,'2028-02-29');
});

test('long days give the actual count and only the earliest twelve entries',t=>{
  const {add,ask}=journal(t);
  for(let i=1;i<=15;i++) add('事项'+String(i).padStart(2,'0'),'2027-01-01T12:00:00');
  const {reply}=ask('明天有什么安排？');
  assert.match(reply,/15 项/);
  assert.match(reply,/另有 3 项/);
  assert.match(reply,/事项12/);
  assert.doesNotMatch(reply,/事项13/);
});

test('an explicit to-do list groups open entries by local day, retaining room for undated items',t=>{
  const {timeline,add,ask}=journal(t);
  const done=add('此前勾选的项目',null);
  timeline.completeTask(done,true,now);
  for(let i=1;i<=12;i++) add('定时任务'+String(i).padStart(2,'0'),'2027-01-01T14:00:00');
  add('第二天的记录','2027-01-02T15:30:00');
  add('找绘图纸',null);add('准备工具箱',null);
  for(const text of ['我的待办有哪些','查看我的待办','我有哪些待办事项？']){
    const result=ask(text);
    assert.equal(result.day,null);
    assert.match(result.reply,/15 项待勾选/);
    assert.match(result.reply,/2027年1月1日[\s\S]*14:00[\s\S]*待安排时间\n找绘图纸\n准备工具箱/);
    assert.match(result.reply,/列出 12 项，另有 3 项/);
    assert.doesNotMatch(result.reply,/此前勾选/);
  }
  assert.equal(ask('有哪些待安排的事？').reply,'有 2 项待安排时间。\n找绘图纸\n准备工具箱');
  assert.doesNotMatch(ask('明天的待办有哪些').reply,/找绘图纸|工具箱/);
  assert.equal(ask('我在研究怎么查看我的待办'),null);
  assert.equal(ask('帮我清空所有待办'),null);
  assert.equal(ask('告诉我别人的待办有哪些'),null);
});
