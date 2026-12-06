const assert = require('node:assert/strict');

// Read an old conversation on both surfaces, then toggle the actual agenda item.
module.exports = async function verifyArchivedCards({timeline,mainWindow,quickWindow,petWindow,action,js,waitForDom,openDashboard}) {
  const now = Date.now();
  const title = '提交路演课件';
  const taskId = timeline.addTask(title,null,now);
  const samples = [[0,'这条询问已归档'],[1,'当时已确认完成'],[-1,'当时回复「还在做」']];
  const ids = samples.map(([status]) => {
    const attachment = {kind:'completion-check',taskId,title,
      evidence:'画面显示课件提交回执',observedAt:now,expiresAt:now+60000};
    const id = timeline.addMessage('assistant','要把课件勾为完成吗？',attachment,'observation');
    timeline.db.prepare('UPDATE chat SET action_taken=? WHERE id=?').run(status,id);
    return id;
  });
  openDashboard('letters');
  await action(quickWindow,'ready');
  for (const [win,area] of [[mainWindow,'#lettersList'],[quickWindow,'#messages']]) {
    for (const [index,id] of ids.entries()) {
      const selector = area+' [data-message-id="'+id+'"]';
      const card = 'document.querySelector('+JSON.stringify(selector)+')';
      await waitForDom(win,card+'?.textContent.includes('+JSON.stringify(samples[index][1])+')');
      assert.ok((await js(win,card+'.textContent')).includes('画面显示课件提交回执'));
      assert.equal(await js(win,card+".querySelectorAll('button').length"),0);
    }
  }
  assert.equal(timeline.tasks().find(task=>task.id===taskId).completed,null);
  openDashboard('today',await js(mainWindow,'dayKey(Date.now())'));
  const checkbox = prefix => 'document.querySelector('+JSON.stringify('#items button[aria-label="'+prefix+title+'"]')+')';
  for (const completed of [true,false]) {
    const before = checkbox(completed ? '完成' : '恢复');
    const after = checkbox(completed ? '恢复' : '完成');
    await waitForDom(mainWindow,before+' != null');
    await js(mainWindow,before+'.click()');
    await waitForDom(mainWindow,after+' != null');
    assert.equal(Boolean(timeline.tasks().find(task=>task.id===taskId).completed),completed);
  }

  const goalTitle = '准备答辩演示', stepTitle = '排练三分钟开场';
  const due = now+2*86400000, deadline = await js(mainWindow,'dayKey('+String(due+86400000)+')');
  await action(mainWindow,'goals-action',{action:'goal_start',title:goalTitle,deadline,minutes:30,
    availability:'随时',steps:[{title:stepTitle,due,minutes:10}]});
  const readGoal = async () => (await action(mainWindow,'goals-list')).find(goal=>goal.title===goalTitle);
  const draft = await readGoal();
  await action(mainWindow,'goals-action',{action:'goal_confirm',id:draft.id,token:draft.draft.token});
  const {nextStep} = await readGoal();
  const agendaTask = () => timeline.tasks().find(task=>task.id===nextStep.id);
  assert.equal(agendaTask().title,stepTitle);
  openDashboard('goals');
  const article = "[...document.querySelectorAll('#goals .goal-article')].find(node=>node.querySelector('h2').textContent==="+JSON.stringify(goalTitle)+")";
  const stats = article+"?.querySelector('.goal-stats')?.textContent";
  const nextButton = article+"?.querySelector('.goal-next button')";
  await waitForDom(mainWindow,nextButton+"?.textContent === '提前打卡…'");
  await js(mainWindow,nextButton+'.click()');
  await waitForDom(mainWindow,"document.querySelector('dialog[open] .inkbtn')?.textContent === '确认提前打卡'");
  assert.equal(agendaTask().completed,null);
  await js(mainWindow,"document.querySelector('dialog[open] .inkbtn').click()");
  await waitForDom(mainWindow,stats+"?.includes('已完成 1 / 1 步')");
  const completedStep = (await readGoal()).steps[0];
  assert.equal(completedStep.id,agendaTask().id);
  assert.ok(completedStep.completed);
  assert.equal(completedStep.completed,agendaTask().completed);
  assert.ok(timeline.chat().some(m=>m.origin==='receipt' && m.content.includes(stepTitle) && m.content.includes('提前打卡')));

  await js(mainWindow,article+".querySelector('.goal-steps summary').click()");
  const stepCheck = article+"?.querySelector('.goal-steps[open] input')";
  await waitForDom(mainWindow,stepCheck+'?.checked === true');
  await js(mainWindow,stepCheck+'.click()');
  await waitForDom(mainWindow,stats+"?.includes('已完成 0 / 1 步')");
  const reopened = await readGoal();
  assert.equal(reopened.nextStep.id,nextStep.id);
  assert.equal(reopened.steps[0].completed,null);
  assert.equal(agendaTask().completed,null);

  timeline.updateTask(nextStep.id,stepTitle,Date.now());
  await action(mainWindow,'ready');
  const todayButton=article+"?.querySelector('.goal-next .inkbtn')";
  await waitForDom(mainWindow,todayButton+"?.textContent === '完成并打卡'");
  const previousMessageId=timeline.chat().at(-1).id;
  await js(mainWindow,todayButton+'.click()');
  await waitForDom(mainWindow,stats+"?.includes('已完成 1 / 1 步')");
  assert.ok(agendaTask().completed);
  assert.ok((await readGoal()).todayComplete);
  const receipts=timeline.chat().filter(row=>row.id>previousMessageId && row.origin==='receipt');
  assert.equal(receipts.length,1);
  const [receipt]=receipts;
  assert.ok(receipt.content.includes(stepTitle));
  const receiptNode=`document.querySelector('#messages [data-message-id="${receipt.id}"] p')`;
  await waitForDom(quickWindow,receiptNode+'?.textContent === '+JSON.stringify(receipt.content));
  await waitForDom(petWindow,"document.querySelector('#bubble')?.textContent === "+JSON.stringify(receipt.content));
};
