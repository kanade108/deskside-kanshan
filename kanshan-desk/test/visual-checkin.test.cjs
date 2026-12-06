const test=require('node:test');
const assert=require('node:assert/strict');
const {Timeline}=require('../src/timeline.cjs');
const {Goals}=require('../src/goals.cjs');
const {Companion}=require('../src/companion.cjs');
const {VisualCheckins,checkEvidence}=require('../src/visual-checkin.cjs');

function setup(t,now=Date.now()) {
  const db=new Timeline(':memory:');
  t.after(()=>db.close());
  new Goals(db);
  const checks=new VisualCheckins(db);
  const id=db.addTask('提交统计学课程报告',now-3000,now-60000);
  const sample={observedAt:now,summary:'作业系统中的统计学课程报告显示提交成功。'};
  const decision={action:'suggest_checkin',taskId:id,observedAt:now,evidence:'统计学课程报告显示提交成功'};
  return {db,checks,id,sample,decision,now};
}

test('only one verified current screen result surfaces one manual card even across restarts',async t=>{
  const {db,checks,id,sample,decision,now}=setup(t);
  const cards=[],suggestions=[];
  const pet=new Companion(db,async options=>{
    if (options.messages[0].content.startsWith('独立核对')) {
      const parts=options.messages[1].content;
      const data=JSON.parse(parts[0].text);
      assert.equal(data.screen.summary,sample.summary);
      assert.equal(parts[1].image_url.url,'data:image/jpeg;base64,dGVzdA==');
      return JSON.stringify({match:id,taskObject:'统计学',screenObject:'统计学课程报告'});
    }
    const data=JSON.parse(options.messages[1].content[0].text);
    suggestions.push(data.checkinCandidates);
    return JSON.stringify(decision);
  });
  pet.restartClock(now-60000);
  await pet.consider({now,periodic:true,interval:1,eligible:()=>true,imageAt:now,image:Buffer.from('test'),
    context:()=>({evidenceMode:'visual',samples:[sample],checkinCandidates:checks.candidates(now)}),
    deliver:()=>assert.fail('model wording must not be used for check-in cards'),
    offerCheckin:(d,rows,samples)=>checks.offer(d,rows,samples,now,(task,evidence)=>{
      cards.push({task,evidence});
      return db.addMessage('assistant','请打开此事项',{kind:'manual-test',taskId:task.id});
    })});
  assert.equal(cards.length,1);
  assert.equal(cards[0].task.id,id);
  assert.equal(cards[0].evidence.text,decision.evidence);
  assert.equal(db.tasks()[0].completed,null);
  assert.deepEqual(new VisualCheckins(db).candidates(now+120000),[]);
  assert.equal(checks.offer(decision,suggestions[0],[sample],now+1,()=>assert.fail('duplicate')),null);
});

test('stale, changed, completed, generic, future, and ambiguous targets cannot produce a card',t=>{
  const now=new Date(2026,11,6,23,59,20).getTime();
  const {db,checks,id,sample,decision}=setup(t,now);
  const tomorrow=new Date(2026,11,7,0,0,0).getTime();
  const future=db.addTask('提交明日练习',tomorrow,now-120000);
  const rows=checks.candidates(now);
  assert.ok(!rows.some(row=>row.id===future));
  const fail=()=>assert.fail('unexpected offer');
  const offer=(d=decision,s=sample,at=now)=>checks.offer(d,rows,[s],at,fail);
  assert.equal(offer({...decision,taskId:future}),null);
  assert.equal(offer(decision,sample,now+300001),null);
  assert.equal(offer({...decision,evidence:'统计学报告已完成但不在这帧'}),null);
  assert.equal(offer({...decision,evidence:'作业已提交成功'},{...sample,summary:'作业已提交成功'}),null);
  assert.equal(offer({...decision,evidence:'统计学报告尚未完成'},{...sample,summary:'统计学报告尚未完成'}),null);
  assert.equal(offer(decision,{...sample,surface:'companion_settings'}),null);
  const later=checks.candidates(tomorrow+1000);
  assert.equal(checkEvidence({...decision,taskId:future},later,[sample],tomorrow+1000),null);
  const twin=db.addTask(rows[0].title,now,now-1000);
  assert.equal(offer(),null);
  db.removeTask(twin);
  db.updateTask(id,rows[0].title,now+2000);
  assert.equal(offer(),null);
  db.completeTask(id,true,now+100);
  assert.equal(offer(),null);
});

test('denied screen review and revoked observation never surface a check-in',async t=>{
  for (const scenario of ['partial','wrongTarget','revoked','timer','invented']) {
    const {db,checks,id,sample,decision,now}=setup(t);
    let eligible=true,requests=0;
    const pet=new Companion(db,async options=>{
      requests++;
      if (requests===1) {
        const data=JSON.parse(options.messages[1].content[0].text);
        if (scenario==='timer') {
          assert.equal(data.checkinCandidates,undefined);
          assert.equal(options.messages[1].content.length,1);
        }
        return JSON.stringify(scenario==='invented'?{...decision,evidence:'虚构回执与观察不符'}:decision);
      }
      assert.equal(options.messages[1].content.length,1,'unmatched frame must not be included in visual verification');
      if (scenario==='revoked') eligible=false;
      return JSON.stringify({match:scenario==='partial'?null:scenario==='wrongTarget'?id+1:id,
        taskObject:'统计学',screenObject:'统计学'});
    });
    pet.restartClock(now-60000);
    await pet.consider({now,periodic:true,interval:1,eligible:()=>eligible,image:Buffer.from('test'),
      context:()=>({evidenceMode:scenario==='timer'?'timer':'visual',samples:[sample],checkinCandidates:checks.candidates(now)}),
      deliver:()=>assert.fail(scenario),offerCheckin:()=>assert.fail(scenario)});
    assert.equal(requests,['timer','invented'].includes(scenario)?1:2);
    assert.equal(db.tasks()[0].completed,null);
  }
});
