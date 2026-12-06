const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { Timeline } = require('../src/timeline.cjs');
const { Goals } = require('../src/goals.cjs');

const now = new Date('2027-03-10T08:00').getTime();
const brief = {title:'统计课结课',deadline:'2027-04-02',minutes:60,availability:'工作日晚上'};
const proposed = [{title:'读例题',due:'2027-03-12T19:00',minutes:15},{title:'重做例题',due:'2027-03-15T19:00',minutes:30}];
const offline = async () => { throw new Error('离线'); };

function workspace(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'kanshan-goals-recovery-'));
  const file=path.join(root,'goal.sqlite');
  let db;
  t.after(()=>{db?.close(); fs.rmSync(root,{recursive:true,force:true});});
  return {
    file,
    reopen(planner) {
      db?.close();
      db=new Timeline(file);
      const goals=new Goals(db,planner);
      return {goals, db, chat:(data,options={})=>goals.chat(data,options,now)};
    },
  };
}

test('final clarification survives offline failure and process restart, with the exact planning brief and no phantom reminder',async t=>{
  const disk=workspace(t);
  let session=disk.reopen(offline);
  await session.chat({action:'goal_start',title:brief.title,deadline:brief.deadline});
  const [{id}]=session.goals.list(now);
  await assert.rejects(session.chat({action:'goal_plan',id,minutes:brief.minutes,availability:brief.availability,
    instruction:'把最后三天留给错题'}),/离线/);
  let attempts=0;
  session=disk.reopen(async(_options,payload)=>{
    attempts++;
    assert.deepEqual(payload.brief,brief);
    assert.equal(payload.instruction,'把最后三天留给错题');
    return {steps:proposed};
  });
  assert.equal(attempts,0);
  assert.deepEqual(session.goals.context(now)[0].planning.brief,brief);
  assert.deepEqual(session.db.tasks(),[]);
  await session.chat({action:'goal_start',title:brief.title});
  assert.equal(session.goals.list(now).length,1);
  const preview=session.goals.list(now)[0].draft;
  assert.equal(attempts,1);
  session=disk.reopen(offline);
  assert.deepEqual(session.goals.list(now)[0].draft,preview);
  await session.chat({action:'goal_confirm',id,token:preview.token});
  session=disk.reopen(offline);
  assert.equal(session.db.tasks().length,2);
  await assert.rejects(session.chat({action:'goal_confirm',id,token:preview.token}),/不能重复/);
  assert.equal(session.db.tasks().length,2);
});

test('interrupted replan keeps prior preview, committed agenda, last user constraints and the next clarification independently',async t=>{
  const disk=workspace(t), waiting=Promise.withResolvers();
  let session=disk.reopen(async()=>waiting.promise);
  await session.chat({action:'goal_start',...brief,steps:proposed});
  let [{id,draft}]=session.goals.list(now);
  await session.chat({action:'goal_confirm',id,token:draft.token});
  const committed=session.db.tasks();
  await session.chat({action:'goal_plan',id,steps:[proposed[0]]});
  const previous=session.goals.list(now)[0].draft;
  const signal=new AbortController();
  const attempt=session.chat({action:'goal_plan',id,minutes:20,instruction:'挪开周五晚上的计划'}, {signal:signal.signal});
  signal.abort();
  waiting.resolve({steps:[proposed[0]]});
  await assert.rejects(attempt,{name:'AbortError'});
  session=disk.reopen(async(_opts,payload)=>{
    assert.equal(payload.brief.minutes,20);
    assert.equal(payload.instruction,'挪开周五晚上的计划');
    assert.equal(payload.previousDraft.length,1);
    return {question:'那周一晚可以吗？'};
  });
  let [goal]=session.goals.list(now);
  assert.deepEqual(goal.draft,previous);
  assert.equal(goal.brief.minutes,60);
  assert.deepEqual(session.db.tasks(),committed);
  await session.chat({action:'goal_plan',id});
  session=disk.reopen(offline);
  assert.equal(session.goals.context(now)[0].planning.question,'那周一晚可以吗？');
  await assert.rejects(session.chat({action:'goal_plan',id,instruction:'周一可以'}),/离线/);
  session=disk.reopen(async(_opts,payload)=>{
    assert.deepEqual(payload.clarifications,[{question:'那周一晚可以吗？',previousInstruction:'挪开周五晚上的计划',answer:'周一可以'}]);
    return {steps:[{...proposed[0],due:'2027-03-15T19:00'}]};
  });
  await session.chat({action:'goal_plan',id});
  assert.deepEqual(session.db.tasks(),committed);
  [goal]=session.goals.list(now);
  assert.equal(goal.planning,null);
  assert.notEqual(goal.draft.token,previous.token);
  await assert.rejects(session.chat({action:'goal_confirm',id,token:previous.token}),/查看当前草案/);
});

test('old database migrates and a failure halfway through confirmation rolls back all writes and leaves the preview retryable',async t=>{
  const disk=workspace(t);
  const legacy=new DatabaseSync(disk.file);
  legacy.exec(`CREATE TABLE long_goal(id INTEGER PRIMARY KEY,title TEXT NOT NULL,brief TEXT NOT NULL,
    draft TEXT,revision INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL)`);
  legacy.prepare('INSERT INTO long_goal(id,title,brief,created) VALUES(1,?,?,?)').run(brief.title,JSON.stringify(brief),now);
  legacy.close();
  let session=disk.reopen(offline);
  await session.chat({action:'goal_plan',id:1,steps:proposed});
  const {token}=session.goals.list(now)[0].draft;
  session.db.db.exec(`CREATE TEMP TRIGGER fail_write BEFORE INSERT ON todo
    WHEN NEW.title='重做例题' BEGIN SELECT RAISE(ABORT,'disk write failure'); END;`);
  await assert.rejects(session.chat({action:'goal_confirm',id:1,token}),/disk write failure/);
  session=disk.reopen(offline);
  assert.deepEqual(session.db.tasks(),[]);
  assert.equal(session.goals.steps(1).length,0);
  assert.equal(session.goals.list(now)[0].draft.token,token);
  await session.chat({action:'goal_confirm',id:1,token});
  assert.equal(session.db.tasks().length,2);
});
