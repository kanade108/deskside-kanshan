const assert = require('node:assert/strict');
const {personaInstructions} = require('../src/persona.cjs');

module.exports = async function verifyPersona({mainWindow, quickWindow, js, waitForDom, petMenu, timeline}) {
  const read = code => js(mainWindow, code);
  petMenu().getMenuItemById('settings').click();
  await waitForDom(mainWindow, "Boolean(document.querySelector('#menuOptions input[value=codex]'))");
  await read("document.querySelector('#menuPrefs').closest('details').open=true; document.querySelector('#menuOptions input[value=codex]').click()");
  await waitForDom(mainWindow, "document.getElementById('menuStatus').textContent === '已保存'");
  assert.deepEqual(timeline.setting('preferences').hiddenMenuItems,['codex']);
  assert.ok(!petMenu().getMenuItemById('codex'));
  assert.ok(petMenu().getMenuItemById('quit'));
  await read("document.getElementById('resetMenu').click()");
  await waitForDom(mainWindow, "document.querySelector('#menuOptions input[value=codex]').checked && document.getElementById('resetMenu').disabled");
  assert.ok(petMenu().getMenuItemById('codex'));
  petMenu().getMenuItemById('persona-settings').click();
  await waitForDom(mainWindow, "document.activeElement?.id === 'personaMode'");
  assert.deepEqual(await read("[document.getElementById('personaMode').options.length,document.getElementById('personaTone').options.length]"), [3,4]);
  await read(`for (const [id,value] of [['personaMode','coach'],['personaTone','witty'],['personaCustom','叫我小叶']]) {
    const field=document.getElementById(id); field.value=value; field.dispatchEvent(new Event('input'));
  }`);
  const before = timeline.chat().length, prior = timeline.setting('preferences').persona;
  const draft = {mode:'coach',tone:'witty',customPrompt:'叫我小叶'};
  let calls = 0;
  const original = global.fetch;
  try {
    global.fetch = async (url, opts) => {
      assert.equal(new URL(url).hostname,'example.invalid');
      const {messages} = JSON.parse(opts.body);
      assert.equal(messages.length,3);
      assert.ok(JSON.parse(messages[1].content).localTime);
      assert.ok(messages[0].content.includes(personaInstructions(draft)));
      assert.ok(!messages[0].content.includes(draft.customPrompt));
      const sample = JSON.parse(messages.at(-1).content);
      assert.equal(sample.customPrompt, draft.customPrompt);
      assert.match(sample.question,/二十分钟/);
      calls++;
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({action:'chat',reply:'小叶，下一集先欠着，报告标题还等你呢。'})}}]})};
    };
    await read("document.getElementById('previewPersona').onclick()");
    assert.equal(calls,1);
    assert.match(await read("document.getElementById('personaReply').textContent"), /小叶/);
    assert.equal(timeline.chat().length,before);
    assert.deepEqual(timeline.setting('preferences').persona,prior);
    await read("document.getElementById('personaForm').onsubmit({preventDefault(){}})");
    assert.deepEqual(timeline.setting('preferences').persona,draft);
    assert.equal(petMenu().getMenuItemById('persona-coach').checked,true);
    petMenu().getMenuItemById('persona-work').click();
    await waitForDom(mainWindow,"document.getElementById('personaMode').value === 'work'");
    assert.deepEqual(timeline.setting('preferences').persona,{...draft,mode:'work'});
    assert.equal(calls,1);
    const discarded='旧人设延迟回复_样本', observation='旧设置窗口里的昵称_样本', custom='称呼我为云杉';
    const oldQuestion='聊聊雨后的味道', greeting='你好呀', newQuestion='月亮为什么有圆缺？';
    timeline.addMessage('assistant',observation,null,'observation');
    const delayed=Promise.withResolvers(),requests=[];
    let pendingSignal;
    const submit=text=>js(quickWindow,"document.getElementById('message').value="+JSON.stringify(text)+
      "; document.getElementById('send').requestSubmit()");
    const sent=()=>waitForDom(quickWindow,"!document.getElementById('sendBtn').disabled");
    global.fetch=async(url,opts)=>{
      assert.equal(new URL(url).host,'example.invalid');
      const {messages}=JSON.parse(opts.body);
      const input=JSON.parse(messages.at(-1).content);
      requests.push({messages,input});
      if (input.question===oldQuestion) {pendingSignal=opts.signal;await delayed.promise;}
      const reply=input.question===oldQuestion ? discarded : input.question===greeting ? '云杉，你好呀。' : '从地球看见的受光部分在变化。';
      return Response.json({choices:[{message:{content:JSON.stringify({action:'chat',reply})}}]});
    };
    try {
      await submit(oldQuestion);
      for(let i=0;!pendingSignal && i<80;i++) await new Promise(resolve=>setTimeout(resolve,25));
      assert.ok(pendingSignal && !pendingSignal.aborted,'旧请求应保持在途');
      await read("const field=document.getElementById('personaCustom');field.value="+JSON.stringify(custom)+
        ";field.dispatchEvent(new Event('input'));document.getElementById('savePersona').click()");
      await waitForDom(mainWindow,"document.getElementById('personaStatus').textContent === '已保存'");
      assert.equal(timeline.setting('preferences').persona.customPrompt,custom);
      assert.equal(pendingSignal.aborted,true);
    } finally {delayed.resolve();}
    await sent();
    for(const text of [greeting,newQuestion]) {await submit(text);await sent();}
    assert.deepEqual(requests.map(row=>row.input.question),[oldQuestion,greeting,newQuestion]);
    for (const request of requests.slice(1)) {
      assert.equal(request.input.customPrompt,custom);
      const payload=JSON.stringify(request.messages);
      for (const stale of [oldQuestion,discarded,draft.customPrompt,observation]) assert.ok(!payload.includes(stale),stale);
    }
    assert.ok(JSON.stringify(requests.at(-1).messages).includes('云杉，你好呀。'));
    const turns=timeline.chat();
    assert.ok(turns.some(row=>row.content===oldQuestion));
    assert.ok(!turns.some(row=>row.content===discarded));
    assert.equal(turns.at(-1).content,'从地球看见的受光部分在变化。');
    await waitForDom(quickWindow,"document.getElementById('messages').innerText.includes('从地球看见的受光部分在变化')");
    assert.equal(await js(quickWindow,"document.getElementById('messages').innerText.includes("+JSON.stringify(discarded)+")"),false);
  } finally { global.fetch = original; }
};
