const test=require('node:test');
const assert=require('node:assert/strict');
const {appointment,currentPending}=require('../src/intent.cjs');
const {Timeline}=require('../src/timeline.cjs');

const now=+new Date(2026,11,7,16,20);
const title='社区园艺培训考试';
const due=+new Date(2026,11,31,12,30);
const expected={kind:'save',title,due};
const event='12月31号12：30有'+title;
const user=(content,sent_at=now)=>({role:'user',origin:'user',content,sent_at});
const said=(content,origin='chat',sent_at=now)=>({role:'assistant',content,origin,sent_at});

test('Chinese add-event requests keep the real event name and full local datetime',()=>{
  for (const raw of ['帮我记一下，'+event,'记录：'+event,'请帮我添加一个待办，'+event,
    '帮我把１２月３１日１２：３０的'+title+'设成代办',event+'，设成代办',
    event+'，帮我记一下','设成代办，'+event,'帮我记下来，在十二月三十一日中午十二点半有一场'+title])
    assert.deepEqual(appointment(raw,now),expected,raw);
  assert.deepEqual(appointment('记一下，12月31号12:30有机化学考试',now),{...expected,title:'有机化学考试'});
  for(const [eventText,name] of [['有线下读书会','线下读书会'],['有线上业务培训','线上业务培训'],['有线电视安装','有线电视安装']])
    assert.deepEqual(appointment('帮我记一下，12月31号12:30'+eventText+'，不用提醒我',now),{...expected,title:name,reminderEnabled:false});
  assert.deepEqual(appointment('帮我设个待办：给爸妈寄相册',now),{kind:'save',title:'给爸妈寄相册',due:null});
  assert.deepEqual(appointment('帮我记一下，'+event+'，不用提醒我',now),{...expected,reminderEnabled:false});
  assert.deepEqual(appointment('帮我把这份报告设成待办，不设闹钟',now),{kind:'save',title:'这份报告',due:null,reminderEnabled:false});
  assert.equal(appointment('明天中午十一点半提醒我看医生',now)?.due,+new Date(2026,11,8,11,30));
  assert.deepEqual(appointment('1200分钟后提醒我取快递',now),{kind:'save',title:'取快递',due:now+1200*60000});
});

test('month and day without a year use the next local occurrence; explicit years and invalid dates stay distinct',()=>{
  const newYear=+new Date(2026,11,31,21);
  const scheduled=+new Date(2027,0,2,8,5);
  for(const date of ['1月2号','明年一月二日','二〇二七年一月二日','2027-01-02','2027/1/2'])
    assert.deepEqual(appointment('请记一下，'+date+'早上8：05有晨会',newYear),{kind:'save',title:'晨会',due:scheduled},date);
  for(const date of ['今年1月2日8点','2026年1月2日8点','2月30日8点','13月1号8点','1月2号12:75','12月31号12:30'])
    assert.equal(appointment('帮我记录，'+date+'有答辩',newYear)?.kind,'ask',date);
  assert.equal(appointment('设个待办，2028年2月29日10点参加演练',now)?.due,+new Date(2028,1,29,10));
});

test('clarification remembers the named date, yields to topic changes, and respects the notification choice',()=>{
  const request='帮我记一下，12月31号有'+title+'，但不用提醒我';
  const q=appointment(request,now);
  assert.equal(q.kind,'ask');assert.equal(q.title,title);assert.match(q.reply,/几点/u);
  const history=[user(request),said(q.reply,'appointment-clarify')];
  assert.deepEqual(appointment('中午12：30',now,q.pending,history),{...expected,reminderEnabled:false});
  assert.deepEqual(appointment('取消',now,q.pending,history),{kind:'cancel'});
  assert.equal(appointment('12:30',now,q.pending,[...history,user('现在换个话题'),said('好呀。')]),null);
  assert.equal(appointment('12:30',now+3600000,q.pending,history),null);
  assert.equal(appointment('取消',now),null);
  assert.equal(appointment('帮我记一下，社区园艺培训考试',now)?.kind,'ask');
  assert.notEqual(appointment('帮我添加待办，这件事',now)?.kind,'save');
  const initial=appointment('设成代办',now,null,[]);
  const fillTitle=appointment(title,now,initial.pending,[user('设成代办'),said(initial.reply,'appointment-clarify')]);
  assert.deepEqual(fillTitle,{kind:'ask',title});
  const timeFirst=appointment('帮我记一下，12月31号12:30',now);
  assert.equal(timeFirst.kind,'ask');
  assert.deepEqual(appointment(title,now,timeFirst.pending,[user('帮我记一下，12月31号12:30'),said(timeFirst.reply,'appointment-clarify')]),expected);
  assert.equal(appointment('12:30',now,'交作业',[user('看这段话'),said('今天天气不错')]),null);
  assert.equal(currentPending(title,[user('你从截图上看到了什么？'),said('什么时候提醒你「'+title+'」？')],now),null);
  assert.equal(currentPending(title,[user('提醒我'+title),said('什么时候提醒你「'+title+'」？'),said('桌边说一句。','companion')],now),null);
  assert.deepEqual(currentPending(title,[user('提醒我'+title),said('什么时候提醒你「'+title+'」？')],now),{title});
});

test('short requests attach only to the adjacent event said by the user; repeating one resolves to the same item',()=>{
  const receipt=said('已经记进手帐。','receipt');
  for (const reply of ['记录','帮我记录一下','设成代办','待办'])
    assert.deepEqual(appointment(reply,now,null,[user(event),said('你希望把它记在哪里？')]),expected,reply);
  assert.deepEqual(appointment('设成代办',now,null,[user('帮我记一下，'+event),receipt,user('记录'),receipt]),expected);
  assert.notEqual(appointment('设成待办',now,null,[said(event,'reminder')])?.kind,'save');
  assert.notEqual(appointment('记录',now,null,[user('聊聊色彩'),said(event,'chat')])?.kind,'save');
  assert.notEqual(appointment('待办',now,null,[user('我听说'+event)])?.kind,'save');
  for (const source of ['刚从截图抄下：'+event,'12月31号12:30我看过一个化学考试的截图','12点给你看截图里的草稿',
    '12月31号12:30我有什么安排','提醒我看看截图里写的'+event]) {
    assert.notEqual(appointment('记录',now,null,[user(source),said('我看到啦')])?.kind,'save',source);
  }
  assert.notEqual(appointment('记录',now,null,[user(event),{...receipt,action_taken:1}])?.kind,'save');
  assert.notEqual(appointment('记录',now,null,[user(event),said('另一个待办到了','reminder')])?.kind,'save');
  assert.notEqual(appointment('待办',now,null,[user(event,now-3600000)])?.kind,'save');
  assert.equal(appointment(event,now),null);
  assert.equal(appointment('待办',now),null);
  assert.notEqual(appointment('记录',now,null,[user('明晚八点有面试',now+3600000)])?.kind,'save');
  const late=+new Date(2026,11,7,23,55), afterMidnight=+new Date(2026,11,8,0,5);
  assert.equal(appointment('设成待办',afterMidnight,null,[user('明晚八点有面试',late)])?.due,+new Date(2026,11,8,20));
});

test('a dated to-do and repeated shorthand commit to one real SQLite task and preserve the notification preference',()=>{
  const book=new Timeline(':memory:');
  try {
    const actual=Date.now(), future=new Date(actual);future.setDate(future.getDate()+10);future.setHours(12,30,0,0);
    const raw='帮我记一下，'+(future.getMonth()+1)+'月'+future.getDate()+'号12：30有'+title+'，不设闹钟';
    for (const text of [raw,'记录','设成代办','待办']) {
      const result=appointment(text,actual,book.setting('pendingReminder'),book.chat());
      assert.equal(result?.kind,'save',text);
      book.recordTask(result,actual,text);
    }
    const [row]=book.db.prepare('SELECT title,due,reminder_enabled FROM todo').all();
    assert.equal(book.tasks().length,1);
    assert.deepEqual({...row},{title,due:+future,reminder_enabled:0});
  } finally {book.close();}
});

test('queries, quoted commands, cancellations, examples and compound requests cannot write unintended events',()=>{
  for(const raw of ['你知道'+event+'吗？','如果'+event+'，就帮我记一下','举例：帮我记一下，'+event,
    '她说“帮我记一下，'+event+'”','“帮我记一下，'+event+'”','别帮我记录，'+event,
    '取消12月31日12:30的'+title,'帮我看看12月31日12:30的待办','帮我记录：如果12月31号12:30下雨就去看展',
    '帮我记一下，12月31号12:30考试，13:30还要交报告','把每周五下午的游泳设为待办',
    '提醒我去看《周三下午两点的约定》','你觉得要把'+title+'设成待办吗'])
    assert.notEqual(appointment(raw,now)?.kind,'save',raw);
});

test('users can start an empty to-do, give its fields in either order, or change the topic',()=>{
  for (const text of ['帮我设代办','帮我设待办','设个待办','帮我记个事','帮我记一件事情']) {
    const q=appointment(text,now);
    assert.equal(q.kind,'ask',text);assert.equal(q.pending.awaiting,'title',text);
    const history=[user(text),said(q.reply,'appointment-clarify')];
    const ack=appointment('嗯',now,q.pending,history);
    assert.equal(ack.kind,'ask');assert.equal(ack.pending.title,'');
    assert.equal(appointment('我现在想问别的',now,q.pending,history),null);
    const titled=appointment('内容是冰箱除霜',now,q.pending,history);
    assert.equal(titled.kind,'ask');assert.equal(titled.title,'冰箱除霜');
    const history2=[...history,user('内容是冰箱除霜'),said('什么时候提醒你「冰箱除霜」？','appointment-clarify')];
    assert.deepEqual(appointment('暂不定时间',now,titled.title,history2),{kind:'save',title:'冰箱除霜',due:null,reminderEnabled:false});
    const timed=appointment('时间：12月31号12:30',now,q.pending,history);
    assert.equal(timed.kind,'ask');assert.equal(timed.pending.due,due);assert.equal(timed.title,'');
    assert.deepEqual(appointment('团建',now,timed.pending,[...history,user('时间：12月31号12:30'),said(timed.reply,'appointment-clarify')]),{...expected,title:'团建'});
  }
});

test('polite requests and user references carry actual task content; capability questions and assistant-only drafts cannot write',()=>{
  const original=[user(event),said('听起来那天有安排。')];
  assert.deepEqual(appointment('把这个加到待办',now,null,original),expected);
  assert.deepEqual(appointment('可以帮我把这个记下来吗？',now,null,original),expected);
  assert.deepEqual(appointment('能不能帮我把12月31号12:30的社区园艺培训考试记下来？',now),expected);
  assert.deepEqual(appointment('能不能帮我把「租车还钥匙」加入待办？',now),{kind:'save',title:'租车还钥匙',due:null});
  assert.equal(appointment('能不能帮我把换电池记下来？',now)?.title,'换电池');
  assert.deepEqual(appointment('把这件事列入待办',now,null,[user('我得换净水器滤芯'),said('知道了。')]),{kind:'save',title:'换净水器滤芯',due:null});
  for(const input of ['你能不能帮我添加待办？','你可以帮我记待办吗','能不能帮我解释一下怎么创建计划？','不用帮我把采购会议记下来',
    '如果我说能不能帮我把采购会议记下来会怎样？','能不能帮我把“帮我把报告设为待办”加入待办？'])
    assert.notEqual(appointment(input,now)?.kind,'save',input);
  const silence=appointment('把这个加到待办',now,null,[user('你看到了什么？'),said(event)]);
  assert.notEqual(silence?.kind,'save');
  const unrelated=[user('我在屏幕上看到有人说：'+event),said('收到了。')];
  assert.notEqual(appointment('可以帮我把这件事记下来吗',now,null,unrelated)?.kind,'save');
});
