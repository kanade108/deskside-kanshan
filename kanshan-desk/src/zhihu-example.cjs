const questionTitle='如果平时只是用AI查资料+学习，且只考虑免费版的话，chatgpt和谷歌Gemini推荐哪个？';
const questionUrl='https://www.zhihu.com/question/2102067586921915721';
const sampleDate='2026-12-06';

function exampleQuestion() {
  return {kind:'zhihu',mode:'discuss',sampleDate,query:'免费的 AI 学习工具',
    entries:[{title:questionTitle,url:questionUrl,author:'',summary:''}]};
}

function exampleAnswers() {
  return {kind:'zhihu',mode:'answers',sampleDate,query:questionTitle,entries:[
    {title:'日常学习与模型选择',url:questionUrl+'/answer/2102789139125031439',author:'',
      summary:'这位答主觉得，两者都能应付平时的查资料和学习，也提到了在 AI Studio 里切换模型的用法。'},
    {title:'免费网页版的文本使用体验',url:questionUrl+'/answer/2102760506704639298',author:'',
      summary:'这位答主把比较限定在官方免费网页版，按自己发文字提问的频率，更喜欢 ChatGPT 当时给的额度。'},
    {title:'用完额度以后的选择',url:questionUrl+'/answer/2102872241788679726',author:'',
      summary:'这位答主更在意碰到使用上限后能否接着做事，自己的办法是在不同工具之间换着用。'},
  ]};
}

module.exports={exampleQuestion,exampleAnswers};
