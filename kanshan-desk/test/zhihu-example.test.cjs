const {test}=require('node:test');
const assert=require('node:assert/strict');
const {exampleQuestion,exampleAnswers}=require('../src/zhihu-example.cjs');

test('offline discussion identifies its capture date and links three distinct answers to the same real question',()=>{
  const question=exampleQuestion(), answers=exampleAnswers();
  assert.equal(question.kind,'zhihu');
  assert.equal(question.mode,'discuss');
  assert.equal(question.entries.length,1);
  const [entry]=question.entries;
  assert.equal(entry.url,'https://www.zhihu.com/question/2102067586921915721');
  assert.equal(question.sampleDate,'2026-12-06');
  assert.equal(answers.sampleDate,question.sampleDate);
  assert.equal(answers.mode,'answers');
  assert.equal(answers.query,entry.title);
  assert.deepEqual(answers.entries.map(answer=>answer.url),
    ['2102789139125031439','2102760506704639298','2102872241788679726'].map(id=>entry.url+'/answer/'+id));
  assert.ok(answers.entries.every(answer=>answer.author==='' && answer.summary.includes('答主')));
  assert.equal(new Set(answers.entries.map(answer=>answer.summary)).size,3);
  answers.entries.length=0;
  assert.equal(exampleAnswers().entries.length,3);
});
