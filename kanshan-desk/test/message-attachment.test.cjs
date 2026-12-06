const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Timeline } = require('../src/timeline.cjs');
const {messageAttachment}=require('../src/message-attachment.cjs');

test('completion cards retain their task identity and require timed evidence',()=>{
  const card = {kind:'completion-check',taskId:7,title:'提交报告',evidence:'看到提交回执',observedAt:2000,expiresAt:3000};
  assert.deepEqual(messageAttachment(card),card);
  for (const invalid of [{taskId:0},{title:''},{evidence:' '},{observedAt:'2000'},{expiresAt:1999}])
    assert.equal(messageAttachment({...card,...invalid}),null);
});

test('recall evidence does not depend on whether the model provides clickable citations', t => {
  const timeline = new Timeline(':memory:');
  t.after(()=>timeline.close());
  for (const [basis,imageCount] of [['images',3],['text',0],['none',0]]) {
    timeline.addMessage('assistant','回忆',{kind:'recall',basis,imageCount,sources:[]});
    assert.deepEqual(timeline.chat().at(-1).proposal,{kind:'recall',basis,imageCount,sources:[]});
  }
});

test('old observation anchors and other non-schedule messages cannot become task proposals', t => {
  const timeline = new Timeline(':memory:');
  t.after(() => timeline.close());
  const now = Date.now();
  const historical = [
    [{ observedAt: now }, 'observation'], [{}, null], [null, null],
    [{ sources: [{ id: 8, at: now }] }, 'sources'], [{ chooseFiles: true }, 'choose-files'],
    [{ files: 'example-job' }, 'files'], [{ title: '破损的日程' }, null],
    [{ items: [{ title: 'a', due: null }, {}] }, null],
    [{ kind: 'future-feature', title: '显示用的标题', due: null }, null],
  ];
  const insert = timeline.db.prepare('INSERT INTO chat(role, content, proposal) VALUES (?, ?, ?)');
  for (const [value] of historical) insert.run('assistant', '普通消息', JSON.stringify(value));
  insert.run('assistant', '旧消息仍然可读', '{invalid');
  const actual = timeline.chat();
  assert.deepEqual(actual.map(m => m.proposal?.kind ?? null), [...historical.map(([,kind]) => kind), null]);
  assert.equal(actual[0].proposal.observedAt, now);
  assert.equal(actual.at(-1).content, '旧消息仍然可读');
  for (const row of actual) {
    for (const accepted of [true, false])
      assert.throws(() => timeline.resolveProposal(row.id, accepted, now), /没有待确认的日程/);
    assert.throws(() => timeline.undoReceipt(row.id), /没有可撤回的日程/);
  }
  assert.ok(timeline.chat().every(row => row.action_taken === 0));
  assert.equal(timeline.tasks().length, 0);
});

test('untyped legacy proposals and receipts keep their actions, and new messages persist their kind', t => {
  const timeline = new Timeline(':memory:');
  t.after(() => timeline.close());
  const now = Date.now();
  const insert = timeline.db.prepare('INSERT INTO chat(role, content, proposal) VALUES (?, ?, ?)');
  const single = { title: '选复习章节', due: null };
  insert.run('assistant', '旧提议', JSON.stringify(single));
  insert.run('assistant', '可略过的提议', JSON.stringify({ items: [single] }));
  insert.run('user', '普通发言', JSON.stringify(single));
  const id = timeline.addTask('交作业', now + 1000, now);
  insert.run('assistant', '旧回执', JSON.stringify({ receipt: id, title: '交作业', due: now + 1000 }));
  const [proposal, draft, user, receipt] = timeline.chat();
  assert.deepEqual(proposal.proposal, { kind: 'task-proposal', items: [single] });
  assert.equal(user.proposal, null);
  timeline.resolveProposal(proposal.id, true, now);
  timeline.resolveProposal(proposal.id, true, now);
  timeline.resolveProposal(draft.id, false, now);
  assert.throws(() => timeline.resolveProposal(receipt.id, true, now), /没有待确认的日程/);
  timeline.undoReceipt(receipt.id);
  assert.deepEqual(timeline.tasks().map(task => task.title), ['选复习章节']);
  assert.deepEqual(timeline.chat().map(m => m.action_taken), [1, -1, 0, -1]);

  timeline.addMessage('assistant', '看山主动打了个招呼', { observedAt: now });
  const stored = timeline.db.prepare('SELECT proposal FROM chat ORDER BY id DESC LIMIT 1').get();
  assert.deepEqual(JSON.parse(stored.proposal), { kind: 'observation', observedAt: now });
});
