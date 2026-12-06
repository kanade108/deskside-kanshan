const test = require('node:test');
const assert = require('node:assert/strict');
const {Timeline} = require('../src/timeline.cjs');
const {DeskWorkflow} = require('../src/desk-workflow.cjs');

test('history anchors survive simultaneous arrivals and retain every old letter exactly once', t => {
  const db = new Timeline(':memory:');
  t.after(()=>db.close());
  const ids = Array.from({length:124},(_,i)=>db.addMessage('assistant','提醒 '+i));
  const latest = db.chat();
  const arrivals = [db.addMessage('user','新问题'),db.addMessage('assistant','新的回答')];
  const older = db.letterPage('before',latest[0].id);
  const earliest = db.letterPage('before',older.rows[0].id);
  assert.deepEqual([...earliest.rows,...older.rows,...latest].map(r=>r.id),ids);
  assert.equal(earliest.hasOlder,false);
  assert.equal(older.hasOlder,true);
  const newer = db.letterPage('after',older.rows.at(-1).id);
  assert.deepEqual(newer.rows,latest);
  assert.deepEqual(db.letterPage('after',newer.rows.at(-1).id).rows.map(r=>r.id),arrivals);
  assert.equal(db.chat().length,50);
  assert.throws(()=>db.letterPage('before',-1),/位置无效/);
});

test('older actions and the last saved Zhihu source resolve by ID while the chat context stays bounded', async t => {
  const db = new Timeline(':memory:');
  t.after(()=>db.close());
  const card={kind:'zhihu',query:'旧检索',entries:[{title:'旧来源',summary:'记录',url:'https://www.zhihu.com/question/123'}]};
  const id=db.addMessage('assistant','未整理',card);
  const proposal=db.addMessage('assistant','建议',{kind:'task-proposal',items:[{title:'旧事项',due:null}]});
  for (let i=0;i<55;i++) db.addMessage('user','交谈');
  assert.ok(!db.chat().some(r=>r.id===id));
  assert.equal((await new DeskWorkflow({timeline:db}).context('zhihu')).recentZhihu.query,'旧检索');
  const page=db.letterPage('before',db.chat()[0].id);
  db.updateZhihuMessage(id,'已整理',{...card,digest:true});
  db.resolveProposal(proposal,true,Date.now());
  const updated=db.letterPage('refresh',page.rows.at(-1).id,page.rows[0].id);
  assert.ok(updated.revision>page.revision);
  assert.deepEqual(updated.rows.map(r=>r.id),page.rows.map(r=>r.id));
  assert.ok(!updated.rows.some(r=>r.id===id));
  assert.equal(db.communityCards().find(r=>r.id===id).proposal.digest,true);
  assert.equal(updated.rows.find(r=>r.id===proposal).action_taken,1);
  assert.equal(db.tasks()[0].title,'旧事项');
});

test('the latest letters and every page count only ordinary conversation and reminders', t=>{
  const db=new Timeline(':memory:');
  t.after(()=>db.close());
  const legacy={kind:'zhihu',query:'旧讨论',entries:[]};
  const privateCard={kind:'zhihu-private',mode:'favorites',token:'00000000-0000-4000-a000-000000000000'};
  const ids=[];
  db.addMessage('assistant','在最早一封来信之前',legacy);
  for (let i=0;i<103;i++) {
    ids.push(i%2?db.addMessage('assistant','到提醒时间了',null,'reminder'):db.addMessage('user','给看山的日常消息'));
    db.addMessage('assistant','早期没记来源的知乎资料',legacy);
    db.addMessage('assistant','私密标题',privateCard);
    db.addMessage('user','讨论里输入的内容',null,'zhihu');
    db.addMessage('assistant','讨论请求出错',null,'zhihu');
  }
  const latest=db.chat();
  assert.deepEqual(latest.map(r=>r.id),ids.slice(-50));
  const middle=db.letterPage('before',latest[0].id);
  const first=db.letterPage('before',middle.rows[0].id);
  assert.deepEqual([...first.rows,...middle.rows,...latest].map(r=>r.id),ids);
  assert.equal(first.hasOlder,false);
  assert.deepEqual(db.letterPage('after',first.rows.at(-1).id).rows,middle.rows);
  assert.deepEqual(db.letterPage('refresh',latest.at(-1).id,latest[0].id).rows,latest);
  const ordinary=db.addMessage('user','我今天在知乎看见一个问题');
  assert.equal(db.chat().at(-1).id,ordinary);
});

test('community pages use safe private references, stable ID cursors and a dedicated revision',t=>{
  const db=new Timeline(':memory:');
  t.after(()=>db.close());
  const initial=db.communityRevision;
  db.addMessage('assistant','提醒',null,'reminder');
  assert.equal(db.communityRevision,initial);
  const published={kind:'zhihu',query:'旧讨论',entries:[]};
  const privateCard={kind:'zhihu-private',mode:'feedback',token:'00000000-0000-4000-a000-000000000000'};
  const ids=Array.from({length:27},(_,i)=>i%2?db.addMessage('assistant','私密内容',privateCard):db.addMessage('assistant','公共资料',published));
  const inserted=db.communityRevision;
  assert.ok(inserted>initial);
  db.updateZhihuMessage(ids[0],'新摘要',{...published,digest:true});
  const updated=db.communityRevision;
  assert.ok(updated>inserted);
  db.saveDiscussionTurn(ids[0],{mode:'summary',text:'',reply:'资料摘要',questions:[]});
  assert.ok(db.communityRevision>updated);
  const raw=db.db.prepare("INSERT INTO chat(role,content,proposal,origin) VALUES ('assistant','私密内容',?,?)");
  raw.run(JSON.stringify({...published,mode:'feedback'}),null);
  raw.run(JSON.stringify({...privateCard,token:'无效',secret:'私密内容'}),'chat');
  raw.run(JSON.stringify({...privateCard,token:'-'.repeat(36)}),'chat');
  raw.run(JSON.stringify({...published,entries:'结构损坏'}),'chat');
  const unreadable={url:'https://www.zhihu.com/question/123',title:{toString:null,valueOf:null}};
  for (let i=0;i<15;i++) raw.run(JSON.stringify({...published,entries:[unreadable]}),'chat');
  raw.run(JSON.stringify(published),'zhihu-private');
  const one=db.communityCards(),two=db.communityCards(one.at(-1).id),three=db.communityCards(two.at(-1).id);
  assert.equal(one.length,12);
  assert.equal(two.length,12);
  const pages=[...one,...two,...three];
  assert.deepEqual(pages.map(row=>row.id),ids.toReversed());
  assert.ok(!JSON.stringify(pages).includes('私密内容'));
  assert.equal(pages.find(row=>row.id===ids[1]).content,'本人作品的读者反馈');
  assert.deepEqual(pages.find(row=>row.id===ids[1]).proposal,privateCard);
  assert.equal(pages.at(-1).discussion.at(-1).reply,'资料摘要');
  assert.deepEqual(db.lastZhihuCard(),published);
  assert.throws(()=>db.communityCards(-1),/位置/);
});
