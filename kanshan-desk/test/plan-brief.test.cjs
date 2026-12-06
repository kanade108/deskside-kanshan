const test = require('node:test');
const assert = require('node:assert/strict');
const {Timeline} = require('../src/timeline.cjs');
const {Goals} = require('../src/goals.cjs');
const {Agenda} = require('../src/agenda.cjs');
const {planPreferences} = require('../src/preferences.cjs');

const at = +new Date(2026, 11, 6, 9);
const minute = 60000, hour = 60 * minute;
const intervalOnly = {planOnStart:'off', planEveryHours:1, reminders:false};
function book(t) {
  const db = new Timeline(':memory:');
  t.after(() => db.close());
  return db;
}

test('existing reminder opt-out migrates to startup; intervals and chat are independent', () => {
  assert.deepEqual(planPreferences({}), {planOnStart:'daily', planEveryHours:0});
  assert.deepEqual(planPreferences({reminders:false, proactiveChat:true}), {planOnStart:'off', planEveryHours:0});
  assert.deepEqual(planPreferences({planOnStart:'always', reminders:false}, {planEveryHours:2}),
    {planOnStart:'always', planEveryHours:2});
  assert.throws(() => planPreferences({}, {planOnStart:'unknown'}), /启动/);
  assert.throws(() => planPreferences({}, {planEveryHours:-1}), /间隔/);
});

test('offline plan update reports the actual next task and confirmed goal progress, ignoring empty goals and drafts', t => {
  const db = book(t), goals = new Goals(db);
  db.db.prepare('INSERT INTO long_goal(id,title,brief,draft,created) VALUES (?,?,?,?,?)')
    .run(1,'播音 85分','{}',JSON.stringify({steps:[{title:'未经确认的写作练习'}]}),at);
  const add = (title, due, minutes) => {
    const id = db.addTask(title, due, at);
    db.db.prepare('INSERT INTO long_goal_step VALUES (?,?,?)').run(id,1,minutes);
    return id;
  };
  const completed = add('完成一份模考', at, 40);
  const pending = add('复盘听辨错题', at + hour, 25);
  const later = add('做第二篇阅读', at + 3 * hour, 20);
  db.completeTask(completed, true, at);
  const agenda = new Agenda(db, id => goals.progressForStep(id));
  const opts = {planOnStart:'daily', planEveryHours:1, reminders:false, proactiveChat:false};
  const [first] = agenda.daily(at,false,null,opts);
  assert.match(first, /播音 85分.*1\/3 步.*下一步是「复盘听辨错题」.*今天 10:00.*25 分钟/u);
  assert.doesNotMatch(first, /未经确认/);
  db.completeTask(pending, true, at + 50 * minute);
  assert.match(agenda.daily(at + hour,false,null,opts)[0], /2\/3 步.*做第二篇阅读/);
  db.completeTask(later, true, at + 90 * minute);
  assert.deepEqual(agenda.daily(at + 2 * hour,false,null,opts), []);
});

test('daily and per-launch modes have different restart behavior and respect legacy greeted records', t => {
  const db = book(t);
  const daily = {planOnStart:'daily'};
  assert.deepEqual(new Agenda(db).daily(at,true,null,daily), []);
  assert.equal(new Agenda(db).daily(at+minute,false,null,daily).length, 1);
  assert.deepEqual(new Agenda(db).daily(at+2*minute,false,null,daily), []);
  const every = {planOnStart:'always'};
  const process = new Agenda(db);
  assert.equal(process.daily(at+3*minute,false,null,every).length, 1);
  assert.deepEqual(process.daily(at+4*minute,false,null,every), []);
  assert.equal(new Agenda(db).daily(at+5*minute,false,null,every).length, 1);
  assert.equal(new Agenda(db).daily(at+24*hour,false,null,daily).length, 1);
});

test('sleep, quiet hours and restarts produce one interval update and never replace a due notification', t => {
  const db = book(t);
  db.addTask('复习生词', null, at);
  let agenda = new Agenda(db);
  assert.deepEqual(agenda.daily(at,false,null,intervalOnly), []);
  agenda = new Agenda(db);
  assert.deepEqual(agenda.daily(at+50*minute,false,null,intervalOnly), []);
  assert.deepEqual(agenda.daily(at+14*hour,true,null,intervalOnly), []);
  const wake = at + 24 * hour;
  agenda.deferBrief(wake, 30_000);
  assert.deepEqual(agenda.daily(wake,false,null,intervalOnly), []);
  const due = db.addTask('提交申请', wake+30_000, wake);
  assert.match(agenda.reminder(wake+30_000, 0).text, /到提醒时间了：提交申请/);
  agenda.deferBrief(wake+30_000, minute);
  assert.deepEqual(agenda.daily(wake+minute,false,null,intervalOnly), []);
  db.completeTask(due,true,wake+minute);
  assert.match(agenda.daily(wake+90_000,false,null,intervalOnly)[0], /今天已完成 1 项.*复习生词.*还没定时间/);
  assert.deepEqual(new Agenda(db).daily(wake+3*minute,false,null,intervalOnly), []);
  assert.equal(agenda.daily(wake+hour+90_000,false,null,intervalOnly).length, 1);
});

test('after changing cadence the full new period elapses; future-only work waits for its day', t => {
  const db = book(t);
  db.addTask('下周的测验', at+7*24*hour, at);
  const agenda = new Agenda(db);
  assert.match(agenda.daily(at,false,null,{planOnStart:'daily',planEveryHours:1})[0], /下周的测验.*12.?13/u);
  assert.deepEqual(agenda.daily(at+hour,false,null,intervalOnly), []);
  db.addTask('读一章', null, at);
  agenda.restartPlanInterval(2, at+hour+minute);
  const two = {planOnStart:'off',planEveryHours:2};
  assert.deepEqual(agenda.daily(at+3*hour,false,null,two), []);
  assert.match(agenda.daily(at+3*hour+minute,false,null,two)[0], /读一章/);
});
