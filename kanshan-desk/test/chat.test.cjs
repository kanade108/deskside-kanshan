const test = require('node:test');
const assert = require('node:assert/strict');
const { converse } = require('../src/assistant.cjs');
const {manualCheckinReply} = require('../src/manual-checkin.cjs');
const {claimsAssistantCheckin} = require('../src/checkin-claims.cjs');
const config = { endpoint: 'https://api.deepseek.com/v1/chat/completions', model: 'deepseek-flash' };
function run(text, content, reason = 'stop') {
  return converse({
    config,
    key: 'fixture',
    previous: [{ role: 'user', content: text }],
    now: Date.now(),
    signal: new AbortController().signal,
    request: async (_, options) => {
      const body = JSON.parse(options.body);
      assert.deepEqual(body.response_format, { type: 'json_object' });
      assert.equal(body.reasoning_effort, 'none');
      return {
        ok: true,
        json: async () => ({
          model: 'deepseek-flash',
          choices: [{ finish_reason: reason, message: { content } }],
        }),
      };
    },
  });
}
test('a DeepSeek greeting can be plain prose or a structured reply', async () => {
  for (const content of ['你好呀！', '{"action":"chat","reply":"你好呀！"}']) {
    assert.deepEqual(await run('你好', content), { reply: '你好呀！', proposal: null });
  }
});
test('unstructured and partial responses cannot write or acknowledge a task', async () => {
  const result = await run('明早提醒我开会', '已经帮你安排好了！');
  assert.equal(result.create, undefined);
  assert.match(result.reply, /还没有/);
  await assert.rejects(run('明早提醒我开会', '{"action":"create_reminder"'), /不完整/);
  await assert.rejects(run('你好', ' ', 'stop'), /空回复/);
  await assert.rejects(run('你好', '{"reply"', 'length'), /截断/);
});

test('progress can be discussed even when a user has not touched a checkbox', async () => {
  for (const reply of [
    '听完第一节辛苦啦。哪一段最难听清？',
    '手帐显示「听辨练习」已勾选。下一步是整理错题。',
    '手帐里这一步已勾选。',
    '这一步的听辨已经打过卡，结业考试还在待办里。',
    '你可以在手帐里自己勾选。',
    '我能帮你查看哪些任务已勾选。',
    '需要打卡时由你在手帐勾选，我不能代你打卡。',
    '这段视频讲了职场打卡制度。',
  ]) {
    assert.equal(claimsAssistantCheckin(reply),false,reply);
    assert.equal((await run('听完第一节了', JSON.stringify({action:'chat',reply}))).reply,reply);
  }
});

test('an ordinary model reply cannot impersonate a saved schedule or promise a timed alert',async()=>{
  for (const content of ['喵～12月31日14:20，社区园艺培训考试，记下啦喵！晚点我提醒你。','我帮你记下一条下班提醒。']) {
    for (const answer of [content,JSON.stringify({action:'chat',reply:content})]) {
      const result=await run('帮我记一下',answer);
      assert.match(result.reply,/还没有写入/);
      assert.equal(result.create,undefined);
    }
  }
  const prose='我记得你说过，社区园艺课很有意思。';
  assert.equal((await run('你还记得聊的什么吗',JSON.stringify({action:'chat',reply:prose}))).reply,prose);
  const unsupported='喵～记上了！12月31日14:20，社区园艺培训考试，待办，不设闹钟。';
  assert.match((await run('嗯',JSON.stringify({action:'chat',reply:unsupported}))).reply,/还没有写入/);
  assert.match((await run('帮我设代办',JSON.stringify({action:'chat',reply:'回我一个「嗯」，我立刻记上。'}))).reply,/还没有写入/);
});

test('model text and obsolete model actions cannot claim or offer a check-in', async () => {
  for (const reply of [
    '行，我这就帮你打卡。',
    '我已经帮你打好卡了。',
    '给你记上，辛苦了。',
    '好哒，已经把「整理讲义」标记为已完成。',
    '我勾选好了！',
    '这一步已打卡。',
    '你可以让我帮你把这一项勾掉。',
    'I marked the task as complete.',
  ]) {
    assert.equal(claimsAssistantCheckin(reply),true,reply);
    for (const response of [reply,JSON.stringify({action:'chat',reply})])
      assert.deepEqual(await run('听完了',response),{reply:manualCheckinReply,proposal:null});
  }
  for (const action of [{action:'goal_checkin'},{action:'goal_done'},{action:'task_command',operation:'complete'}])
    assert.deepEqual(await run('听完了',JSON.stringify(action)),{reply:manualCheckinReply,proposal:null});
  assert.deepEqual(await converse({previous:[{role:'user',content:'帮我打卡'}]}),{reply:manualCheckinReply,proposal:null});
});

test('a named journal status needs a matching completed row; a real row never authorizes the assistant to claim credit',() => {
  const receipt='「提交报告」已打卡。';
  const done={title:'提交报告',completed:1780000000000};
  const open={title:'提交报告',completed:null};
  assert.equal(claimsAssistantCheckin(receipt,[done]),false);
  assert.equal(claimsAssistantCheckin(receipt,[open]),true);
  assert.equal(claimsAssistantCheckin(receipt,[open,done]),true);
  assert.equal(claimsAssistantCheckin('我已经帮你把「提交报告」勾上了。',[done]),true);
});
