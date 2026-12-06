const test=require('node:test');
const assert=require('node:assert/strict');
const {Timeline}=require('../src/timeline.cjs');
const {queryDayAgenda,readRequestedAgenda}=require('../src/day-agenda.cjs');
const {converseWithTools}=require('../src/assistant.cjs');

const now=new Date('2026-12-07T09:00').getTime();
const at=s=>new Date(s).getTime();
function book(t) {
  const table=new Timeline(':memory:');
  t.after(()=>table.close());
  const add=(title,due)=>table.addTask(title,due==null?null:at(due),now-24*3600e3);
  const old=add('提前做好了的海报','2026-12-07T08:00');
  table.db.prepare('UPDATE todo SET reported_done_at=? WHERE id=?').run(now-2000,old);
  add('交光谱实验报告','2026-12-09T10:00');
  add('保存照片','2026-12-13T23:59');
  add('未公开的报告附录','2026-12-14T00:00');
  add('私人预约',null);
  return table;
}

test('questions about capability, remaining todos, a calendar week and the next item have distinct scopes',t=>{
  const table=book(t), query=text=>queryDayAgenda(table,text,now)?.reply;
  for (const phrase of ['我的待办你能看见吗','你能看到我的待办吗？','你是不是看不到我的待办','为什么看不到我的待办？','我有安排吗？']){
    assert.match(query(phrase),/5 项待勾选/);
    assert.doesNotMatch(query(phrase),/报告|私人预约|海报/);
  }
  for (const phrase of ['我有什么待办','我有哪些待办呢']) assert.match(query(phrase),/私人预约/);
  const week=query('这周有哪些安排');
  assert.match(week,/12月7日至2026年12月13日/);
  assert.match(week,/海报[\s\S]*光谱实验报告[\s\S]*保存照片/);
  assert.doesNotMatch(week,/私人预约|报告附录/);
  assert.match(query('下一项是什么'),/交光谱实验报告/);
  assert.doesNotMatch(query('接下来我该做什么'),/海报|私人预约/);
  assert.match(query('下周下一项是什么'),/未公开的报告附录/);
  assert.doesNotMatch(query('下周下一项是什么'),/保存照片/);
});

async function chat(table,text,outputs) {
  const requests=[];
  const {result}=await converseWithTools({
    config:{endpoint:'https://fixture.invalid/v1/chat/completions',model:'fixture'},key:'fixture',
    now,previous:[{role:'user',content:text}],report:null,tasks:[],
    readAgenda:scope=>readRequestedAgenda(table,{text,scope,now}),
    request:async(_url,request)=>{
      const i=requests.push(JSON.parse(request.body))-1;
      assert.ok(i<outputs.length,'unexpected extra model call');
      const content=typeof outputs[i]==='string'?outputs[i]:JSON.stringify(outputs[i]);
      return {ok:true,json:async()=>({choices:[{message:{content}}]})};
    },
  },async()=>assert.fail('an agenda read need not open a different desk tool'));
  return {result,requests};
}

test('with no shared journal, fuzzy language and model denials read the real single week, without sending rows back to the provider',async t=>{
  const table=book(t),question='能不能帮我捋一捋这周的安排？';
  assert.equal(queryDayAgenda(table,question,now),null);
  for (const output of [{action:'read_agenda',from:'2099-01-01'}, {action:'desk_context',area:'journal'},
    {action:'chat',reply:'我看不到日程，只记得 123 草稿。'},'我看不到手帐，只能依据旧草稿。']) {
    const {result,requests}=await chat(table,question,[output]);
    assert.equal(result.agendaRead,true);
    assert.match(result.reply,/交光谱实验报告/);
    assert.doesNotMatch(result.reply,/私人预约|报告附录|草稿|看不到/);
    assert.equal(requests.length,1);
    assert.doesNotMatch(JSON.stringify(requests),/交光谱实验报告|私人预约|未公开的报告附录/);
  }
});

test('a model can look up the specific title a user named but cannot inspect unrelated tasks or override a refused lookup',async t=>{
  const table=book(t);
  const question='我的光谱实验报告什么时候交？';
  assert.equal(queryDayAgenda(table,question,now),null);
  const {result,requests}=await chat(table,question,[{action:'read_agenda',topic:'光谱实验报告'}]);
  assert.equal(result.agendaRead,true);
  assert.match(result.reply,/2026年12月9日 10:00.*交光谱实验报告/);
  assert.equal(requests.length,1);
  assert.doesNotMatch(result.reply,/报告附录|私人预约/);
  for(const [text,scope] of [[question,{topic:'报告'}],['聊点有趣的。',{topic:'私人预约'}],
    ['不要查我的待办。',{}],['他说“我的待办有哪些”，这是例句。',{}],
    ['你如何设计我的待办这个界面？',{}],['今晚的私人预约几点？',{topic:'私人预约'}],
    ['早上有安排的话就帮我取消。',{}]]) {
    assert.equal(readRequestedAgenda(table,{text,scope,share:true,now}).status,'not-requested',text);
  }
  const denied=await chat(table,'早上好',[{action:'read_agenda',topic:'私人预约'},{action:'chat',reply:'早上好。'}]);
  assert.equal(denied.result.reply,'早上好。');
  assert.doesNotMatch(JSON.stringify(denied.requests),/未公开的报告附录|私人预约/);
});
