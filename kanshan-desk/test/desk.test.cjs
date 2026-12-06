const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { appointment } = require('../src/intent.cjs');
const { monthlyWeekday } = require('../src/calendar.cjs');
const { converse } = require('../src/assistant.cjs');
const { Timeline } = require('../src/timeline.cjs');
const { Agenda } = require('../src/agenda.cjs');
const files = require('../src/files.cjs');
const now = +new Date(2026, 10, 28, 12, 0);
const eyeReminder = '下个月的第二个星期天的早上8点提醒我检查育苗灯';
const secondSunday = { type: 'monthly_weekday', monthOffset: 1, ordinal: 2, weekday: 7, time: '08:00' };

test('checking off a different task preserves the due reminder and completed tasks stay quiet', () => {
  const db = new Timeline(':memory:');
  const agenda = new Agenda(db);
  try {
    const report = db.addTask('交报告', now, now - 60_000);
    const exam = db.addTask('结业考试', now + 15 * 60_000, now);
    assert.match(agenda.reminder(now, 5).text, /交报告/);
    assert.match(agenda.complete(exam, true, now), /结业考试/);
    assert.equal(db.setting('lastTask'), report);
    assert.equal(agenda.complete(exam, true, now), undefined);
    assert.ok(agenda.complete(report, true, now));
    assert.equal(db.setting('lastTask'), null);
    assert.equal(agenda.reminder(now + 15 * 60_000, 5), undefined);
    assert.equal(agenda.daily(now, false).length, 1);
    assert.deepEqual(new Agenda(db).daily(now + 60_000, false), []);
  } finally {
    db.close();
  }
});

test('the two reported requests work offline, including month boundaries and nonexistent weekdays', () => {
  assert.deepEqual(appointment('后天12点提醒我结业考试', now), {
    kind: 'save',
    title: '结业考试',
    due: +new Date(2026, 10, 30, 12),
  });
  assert.deepEqual(appointment(eyeReminder, now), {
    kind: 'save',
    title: '检查育苗灯',
    due: +new Date(2026, 11, 13, 8),
  });
  assert.equal(monthlyWeekday(+new Date(2026, 11, 31), secondSunday), +new Date(2027, 0, 10, 8));
  assert.throws(() => monthlyWeekday(now, { ...secondSunday, ordinal: 5 }));
});

test('model actions create validated receipts, clarify missing details, and reject malformed writes', async () => {
  const run = (output) =>
    converse({
      config: { endpoint: 'https://example.invalid', model: 'fixture' },
      key: 'fixture',
      now,
      previous: [{ role: 'user', content: eyeReminder }],
      signal: new AbortController().signal,
      request: async () => ({
        ok: true,
        json: async () => ({ choices: [{ message: { content: JSON.stringify(output) } }] }),
      }),
    });
  const task = { title: '检查育苗灯', when: secondSunday };
  const db = new Timeline(':memory:');
  try {
    const result = await run({ action: 'create_reminder', task });
    db.recordTask(result.create, now);
    assert.equal(db.tasks()[0].due, +new Date(2026, 11, 13, 8));
    assert.equal(db.chat().at(-1).proposal.receipt, db.tasks()[0].id);
    assert.equal(
      (await run({ action: 'clarify', title: '检查育苗灯', reply: '几点提醒？' })).pending,
      '检查育苗灯',
    );
    assert.equal((await run({ action: 'chat', reply: '那天是星期日。', task })).create, undefined);
    for (const invalid of [{title:'检查育苗灯'},{...task,due:'2026-12-14T08:00'}]) {
      const response=await run({action:'create_reminder',task:invalid});
      assert.equal(response.create,undefined);
      assert.match(response.reply,/没有写入/);
    }
    assert.equal(db.tasks().length, 1);
  } finally {
    db.close();
  }
});
test('a dated request commits, vague reminders ask, and conversational examples do not commit', () => {
  const expected = +new Date(2026, 10, 29, 20, 0);
  assert.deepEqual(appointment('明晚八点提醒我交报告', now), {
    kind: 'save',
    title: '交报告',
    due: expected,
  });
  assert.deepEqual(appointment('提醒我交报告', now), { kind: 'ask', title: '交报告' });
  assert.deepEqual(appointment('明晚八点', now, '交报告'), { kind: 'save', title: '交报告', due: expected });
  assert.equal(appointment('如果明晚八点提醒我交报告，你会怎么说？', now), null);
  assert.equal(appointment('周三下午两点提醒我买书', now), null);
});
test('multi-step planning stays a proposal until accepted and confirmation is idempotent', async () => {
  const items = [
    { title: '选复习章节', due: '2026-11-29T09:00' },
    { title: '写一页提纲', due: '2026-11-30T13:00' },
  ];
  const previous = [{ role: 'user', content: '帮我安排期末复习' }];
  const result = await converse({
    frame: 'data:image/jpeg;base64,aGk=',
    config: { endpoint: 'https://example.invalid', model: 'mock' },
    key: 'fixture',
    previous,
    now,
    signal: new AbortController().signal,
    request: async (_url, options) => {
      const msgs = JSON.parse(options.body).messages;
      assert.equal(msgs.at(-1).content[1].type, 'image_url');
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ reply: '复习计划草稿', tasks: items }) } }],
        }),
      };
    },
  });
  const db = new Timeline(':memory:');
  try {
    db.addMessage('assistant', result.reply, result.proposal);
    const id = db.chat()[0].id;
    assert.equal(db.tasks().length, 0);
    db.resolveProposal(id, true, now);
    db.resolveProposal(id, true, now);
    assert.equal(db.tasks().length, 2);
  } finally {
    db.close();
  }
});
test('each reminder and advance notice fires once, changing the due time rearms both', () => {
  const t = new Timeline(':memory:');
  try {
    const due = now + 3600000,
      id = t.addTask('出门', due, now);
    assert.equal(t.upcoming(due - 250000, 300000).length, 1);
    assert.equal(t.upcoming(due - 200000, 300000).length, 0);
    assert.equal(t.dueTasks(due).length, 1);
    assert.equal(t.dueTasks(due + 1).length, 0);
    t.updateTask(id, '出门', due + 3600000);
    assert.equal(t.upcoming(due + 3400000, 300000).length, 1);
    assert.equal(t.dueTasks(due + 3600000).length, 1);
  } finally {
    t.close();
  }
});
test('restoring an old file receipt preserves modified files and names already in use', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanshan-test-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  fs.mkdirSync(path.join(dir, '文档'));
  const p = {id:'legacy', root:fs.realpathSync(dir), state:'done', items:[]};
  for (const name of ['论文.pdf', '笔记.md', '同名.txt', '中断.txt']) {
    const sorted = path.join(dir, '文档', name);
    fs.writeFileSync(sorted, 'original');
    const s = fs.statSync(sorted, {bigint:true});
    p.items.push({name, group:'文档', moved:true, inFlight:name === '中断.txt',
      fingerprint:[s.dev,s.ino,s.size,s.mtimeNs].join('/')});
  }
  fs.linkSync(path.join(dir, '文档', '中断.txt'), path.join(dir, '中断.txt'));
  fs.writeFileSync(path.join(dir, '同名.txt'), 'existing');
  fs.writeFileSync(path.join(dir, '文档', '笔记.md'), 'after editing');
  assert.deepEqual(files.undo(p, () => {}), {count:2, skipped:2});
  assert.equal(p.state, 'partial');
  assert.equal(fs.readFileSync(path.join(dir, '论文.pdf'), 'utf8'), 'original');
  assert.equal(fs.readFileSync(path.join(dir, '同名.txt'), 'utf8'), 'existing');
  assert.equal(fs.existsSync(path.join(dir, '文档', '中断.txt')), false);
  assert.equal(fs.readFileSync(path.join(dir, '文档', '笔记.md'), 'utf8'), 'after editing');
});
