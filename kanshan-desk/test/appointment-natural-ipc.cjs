const assert=require('node:assert/strict');
const {Timeline}=require('../src/timeline.cjs');

module.exports=async function verifyNaturalTaskChat({file,main,quick}) {
  const book=new Timeline(file), originalFetch=global.fetch, start=book.tasks().length;
  const rows=() => book.tasks();
  try {
    let requests=0;
    global.fetch=async()=>{requests++;throw new Error('这条创建通路应由本地手帐处理');};
    const send=(window,text)=>window('chat',{text,share:false,frame:false});
    await send(quick,'帮我设代办');
    assert.equal(book.setting('pendingReminder')?.awaiting,'title');
    assert.equal(rows().length,start);
    await send(main,'嗯');
    assert.equal(book.setting('pendingReminder')?.awaiting,'title');
    assert.equal(book.chat().at(-1).origin,'appointment-clarify');
    assert.equal(rows().length,start);
    await send(quick,'标题：冰箱除霜');
    assert.match(book.chat().at(-1).content,/冰箱除霜/u);
    const date=new Date();date.setDate(date.getDate()+2);date.setHours(16,45,0,0);
    await send(main,'时间：后天下午四点四十五分');
    assert.equal(rows().find(t=>t.title==='冰箱除霜')?.due,+date);
    assert.equal(book.chat().at(-1).origin,'receipt');
    assert.equal(book.setting('pendingReminder'),null);
    await send(main,'帮我记个事');
    await send(quick,'嗯嗯');
    await send(main,'标题：送洗窗帘，时间：后天下午四点四十五分');
    assert.equal(rows().find(t=>t.title==='送洗窗帘')?.due,+date);
    await send(quick,'能不能帮我把后天下午四点四十五分的独立读书会记下来？');
    assert.equal(rows().find(t=>t.title==='独立读书会')?.due,+date);
    assert.equal(rows().length,start+3);
    assert.equal(requests,0);
  } finally {global.fetch=originalFetch;book.close();}
};
