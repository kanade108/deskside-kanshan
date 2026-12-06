const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { exampleQuestion } = require('../src/zhihu-example.cjs');

async function verify({ mainWindow, quickWindow, timeline }) {
  const run = (win, script) => win.webContents.executeJavaScript(script);
  const invoke = (win, name, data = {}) => run(win,
    'window.kanshan.action(' + JSON.stringify(name) + ',' + JSON.stringify(data) + ')');
  async function until(win, condition) {
    for (let attempts = 0; attempts < 120; attempts++) {
      if (await run(win, condition)) return;
      await delay(25);
    }
    assert.fail('窗口中未找到预期状态：' + condition);
  }
  const navigate = page => run(mainWindow,
    'document.querySelector(' + JSON.stringify('.rail [data-route=' + page + ']') + ').click()');
  const selectDiscussion = async id => {
    await until(mainWindow, '[...document.querySelector("#communityHistory").options].some(o=>o.value===' + JSON.stringify(String(id)) + ')');
    await run(mainWindow, `(() => {
      const select = document.getElementById('communityHistory');
      select.value = ${JSON.stringify(String(id))};
      select.dispatchEvent(new Event('change'));
    })()`);
    await until(mainWindow, '!!document.querySelector(' + JSON.stringify('#communityCards article[data-message-id="'+id+'"]') + ')');
  };
  const messageIds = (win, container) => run(win, `Array.from(document.querySelectorAll('${container} article[data-message-id]'), node=>Number(node.dataset.messageId))`);
  await Promise.all([mainWindow, quickWindow].map(async win => {
    if (win.webContents.isLoadingMainFrame()) await once(win.webContents, 'did-finish-load');
  }));

  const ordinary = [], restricted = [];
  ordinary.push(timeline.addMessage('user', '我在知乎看到一本小说，晚点想跟你聊聊。'));
  restricted.push(timeline.addMessage('user', '检索资料专用指令', null, 'zhihu'));
  const sourceText = '核对登机牌的舱位和补偿说明。';
  const publicId = timeline.addMessage('assistant', '社区搜索答复', {
    kind:'zhihu', mode:'search', query:'航空出行资料',
    entries:[{title:'航空出行记录', summary:sourceText, url:'https://www.zhihu.com/question/123456'}],
  });
  restricted.push(publicId);
  ordinary.push(timeline.addMessage('assistant', '好，晚上回来聊读书。'));
  restricted.push(timeline.addMessage('assistant', '仅供讨论操作的中间步骤', null, 'zhihu'));
  const privateId = timeline.addMessage('assistant', '不应显示的私人数据文字', {
    kind:'zhihu-private', mode:'favorites', token:randomUUID(),
  },'zhihu-private');
  restricted.push(privateId);
  ordinary.push(timeline.addMessage('assistant','你的下一步是整理笔记。',null,'plan'));
  ordinary.push(timeline.addMessage('assistant','到提醒时间了：开始读书',{
    kind:'task-reminder',taskId:1,title:'开始读书',due:Date.now()+60000,
  },'reminder'));
  await invoke(quickWindow,'ready');
  await navigate('letters');
  const lastId=ordinary.at(-1);
  for (const [win,container] of [[quickWindow,'#messages'],[mainWindow,'#lettersList']]) {
    await until(win, `!!document.querySelector('${container} [data-message-id="${lastId}"]')`);
    const ids=await messageIds(win,container);
    assert.deepEqual(ids.filter(id=>ordinary.includes(id)),ordinary,container+' 漏掉了正常对话、计划或提醒');
    assert.ok(restricted.every(id=>!ids.includes(id)),container+' 显示了知乎操作、公开来源或个人数据');
    assert.equal(await run(win,`document.querySelector('${container}').textContent.includes('不应显示的私人数据文字')`),false);
  }
  assert.equal(await run(quickWindow,'!!document.querySelector("#askTopic,#topicDialog")'),false);
  assert.ok(await invoke(quickWindow,'zhihu-community-history').catch(()=>null)==null);
  assert.ok(await invoke(quickWindow,'zhihu-private-preview',{id:privateId,viewId:randomUUID()}).catch(()=>null)==null);

  await navigate('community');
  await selectDiscussion(publicId);
  await until(mainWindow,'document.querySelector("#communityCards").textContent.includes('+JSON.stringify(sourceText)+')');
  assert.equal(await run(mainWindow,'document.querySelector("#communityCards").textContent.includes("开始读书")'),false);
  await run(mainWindow,`(() => {const input=document.querySelector('#communityCards textarea');
    input.value='还没发送的对照笔记';input.dispatchEvent(new Event('input'));})()`);
  await selectDiscussion(privateId);
  const details = 'document.querySelector("#communityCards .community-private details")';
  await until(mainWindow,'!!'+details);
  assert.equal(await run(mainWindow,details+'.open'),false);
  assert.equal(await run(mainWindow,'document.querySelector("#community").textContent.includes("不应显示的私人数据文字")'),false);
  await run(mainWindow,details+'.querySelector("summary").click()');
  await until(mainWindow,details+'.textContent.includes("临时结果已过期")');
  await navigate('letters');
  await navigate('community');
  await selectDiscussion(privateId);
  assert.equal(await run(mainWindow,details+'.open'),false);
  await selectDiscussion(publicId);
  assert.equal(await run(mainWindow,'document.querySelector("#communityCards textarea").value'),'还没发送的对照笔记');
  await navigate('letters');
  const quickText='体验知乎讨论示例';
  await run(quickWindow,`document.getElementById('message').value=${JSON.stringify(quickText)};document.getElementById('send').requestSubmit()`);
  const example=exampleQuestion().entries[0].title;
  await until(mainWindow,`!document.getElementById('community').hidden && document.getElementById('communityTitle').textContent===${JSON.stringify(example)}`);
  await until(mainWindow,'!!document.querySelector("#communityCards .community-chat textarea")');
  assert.ok((await run(quickWindow,'document.getElementById("messages").textContent')).includes(quickText));
  assert.ok(!(await run(quickWindow,'document.getElementById("messages").textContent')).includes(example));
  await navigate('letters');
  assert.ok((await run(mainWindow,'document.getElementById("lettersList").textContent')).includes(quickText));
  assert.ok(!(await run(mainWindow,'document.getElementById("lettersList").textContent')).includes(example));
  await navigate('community');
  await selectDiscussion(publicId);
  assert.equal(await run(mainWindow,'document.querySelector("#communityCards textarea").value'),'还没发送的对照笔记');
  const beforeDedicated=await messageIds(quickWindow,'#messages');
  await run(mainWindow,`(() => {
    const select=document.getElementById('communityHistory');select.value='home';select.dispatchEvent(new Event('change'));
    document.getElementById('communityExample').click();
  })()`);
  await until(mainWindow,'!!document.querySelector("#communityCards .community-chat textarea")');
  assert.deepEqual(await messageIds(quickWindow,'#messages'),beforeDedicated,'专属操作在小窗插入了模拟用户发言');
  console.log('PASS: mixed public/personal Zhihu rows, normal chat, plans, reminders and a preserved discussion draft across real windows.');
}

module.exports={verify};
