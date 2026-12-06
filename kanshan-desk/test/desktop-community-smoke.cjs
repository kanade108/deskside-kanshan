const assert=require('node:assert/strict');
const {exampleAnswers,exampleQuestion}=require('../src/zhihu-example.cjs');

// Execute on the real journal and IPC in the isolated, hidden Electron smoke process.
module.exports=async function verifyCommunityNavigation(mainWindow,waitForDom) {
  const js=code=>mainWindow.webContents.executeJavaScript(code);
  await js("document.querySelector('.rail [data-route=community]').click()");
  await waitForDom(mainWindow,"!document.getElementById('community').hidden && document.getElementById('crumb').textContent==='知乎讨论'");
  assert.equal(await js("document.querySelector('.rail .active').dataset.route"),'community');
  await js("document.getElementById('communityTopic').value='电影配乐';document.getElementById('communityExample').click();document.getElementById('communityExample').click()");
  await waitForDom(mainWindow,"!!document.querySelector('#communityCards textarea') && !document.getElementById('communityExample').disabled");
  const question=exampleQuestion().entries[0];
  assert.equal(await js("document.getElementById('communityTitle').textContent"),question.title);
  assert.equal(await js("document.querySelectorAll('#communityCards .community-chat').length"),1);
  await js("document.querySelector('#communityCards textarea').value='我会先看使用频率';document.querySelector('.rail [data-route=letters]').click();document.querySelector('.rail [data-route=community]').click()");
  assert.equal(await js("document.querySelector('#communityCards textarea').value"),'我会先看使用频率');
  await waitForDom(mainWindow,"document.querySelectorAll('#communityCards .zhihu-answers .community-source-meta button').length===3");
  assert.equal(await js("document.getElementById('communityTopic').value"),'电影配乐');
  assert.equal(await js("document.querySelectorAll('#communityCards .zhihu-answers li').length"),exampleAnswers().entries.length);
  const history=await js("window.kanshan.action('zhihu-community-history')");
  assert.equal(history[0].proposal.discussionId,history[1].id);
  assert.deepEqual(history[0].proposal.entries.map(item=>item.url),exampleAnswers().entries.map(item=>item.url));
};
