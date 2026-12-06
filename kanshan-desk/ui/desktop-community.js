const desktopCommunity = (() => {
  const topic=$('communityTopic'), form=$('communityForm'), list=$('communityCards');
  const status=$('communityStatus'), external=$('communityExternal');
  const historyPicker=$('communityHistory'), portrait=$('communityPortrait');
  let fallback='', openedId=null, showingStart=true, visited=false, historySignature='', selectionRevision=0;
  const returnPath=[];
  let browsing=Promise.resolve(), latestRequest=null;
  const cards=new Map(), views=new Map(), answerReads=new Map();
  let visit=0, visible=false, communityRevision, historyWork=null, refreshAgain=false;
  let olderBefore=null, requestedOlder=false, paging=false, jump=null;
  const title=$('communityTitle'), fullTitle=$('communityFullTitle');
  const disclosureLabels=new WeakMap();
  const overflowObserver=new ResizeObserver(entries=>{
    for (const {target} of entries) {
      if (!target.clientWidth) continue;
      const {control,lines}=disclosureLabels.get(target);
      const lineHeight=parseFloat(getComputedStyle(target).lineHeight);
      // CJK glyphs can overhang a line box at fractional DPI. A clamped line is a full line tall.
      const previewHeight=target.classList.contains('expanded') ? lineHeight*lines : target.clientHeight;
      control.hidden=target.scrollHeight-previewHeight<lineHeight/2;
    }
  });
  function collapsible(text,control,lines,openLabel,closeLabel) {
    disclosureLabels.set(text,{control,lines});
    overflowObserver.observe(text);
    control.onclick=()=>{
      const expanded=control.getAttribute('aria-expanded')!=='true';
      control.setAttribute('aria-expanded',String(expanded));
      text.classList.toggle('expanded',expanded);
      control.textContent=expanded?closeLabel:openLabel;
    };
  }
  collapsible(title,fullTitle,2,'展开标题','收起标题');
  function showTitle(value) {
    if (title.textContent===value) return;
    title.textContent=value;
    title.classList.toggle('long-title',Array.from(value).length>24);
    title.classList.remove('expanded');
    fullTitle.setAttribute('aria-expanded','false');
    fullTitle.textContent='展开标题';
    fullTitle.hidden=true;
    // A different title may occupy the same two lines as the previous one.
    overflowObserver.unobserve(title);
    overflowObserver.observe(title);
  }
  const errorText=error=>String(error?.message || error || '请求未完成，请重试。').replace(/^.*?Error: /,'');

  function icon(name) {
    const paths={
      people:'M14.8 7a3.7 3.7 0 1 1-7.4 0 3.7 3.7 0 1 1 7.4 0ZM3 20v-1.1a6.4 6.4 0 0 1 6.4-6.4h3.2a6.4 6.4 0 0 1 6.4 6.4V20ZM17 3.6a3.7 3.7 0 0 1 .6 7.1m1.1 2.5a6.2 6.2 0 0 1 3.5 5.5',
      chat:'M5 4.5h14a3.4 3.4 0 0 1 3.2 3.4v6.2a3.4 3.4 0 0 1-3.4 3.4h-8.4L5.7 21v-3.6A3.5 3.5 0 0 1 2 14V7.9a3.4 3.4 0 0 1 3-3.4ZM8 11h.1m3.9 0h.1m3.9 0h.1',
      send:'M2.6 10.2 21 2.5a.6.6 0 0 1 .8.8L14 21.1l-2.9-7.3 6.7-7.4-8.1 6.1-7.1-2.3Z',
      external:'M13.5 4H20v6.5M20 4l-9.5 9.5M10 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-4',
      person:'M16 8.2a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4.8 20a7.2 6.1 0 0 1 14.4 0Z',
      next:'m9 5 7 7-7 7'
    };
    const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
    svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.classList.add('community-icon');
    path.setAttribute('d',paths[name]);svg.append(path);return svg;
  }

  function citedReply(reply,entries) {
    const body=document.createDocumentFragment();
    for (const line of reply.split(/\n+/).filter(Boolean)) {
      const paragraph=el('p');
      for (const part of line.split(/(\[\d+\])/g)) {
        const marker=/^\[(\d+)\]$/.exec(part);
        const source=marker && entries[Number(marker[1])-1];
        if (source) {
          const link=button(part,'zhihu-citation',()=>act('zhihu-source',{url:source.url}));
          link.title=source.title;
          link.setAttribute('aria-label',part+' '+source.title);
          paragraph.append(link);
        } else paragraph.append(part);
      }
      body.append(paragraph);
    }
    return body;
  }

  // Keep a source card's input and pending request alive when the journal broadcasts unrelated changes.
  function discussionPanel(id) {
    const panel=el('section',undefined,'community-panel community-chat'), turns=el('div',undefined,'community-turns');
    const nickname=el('h2','和看山聊'), header=el('header'), avatar=el('span',undefined,'community-avatar');
    const controls=el('div',undefined,'community-composer');
    const suggestions=el('div',undefined,'community-actions community-suggestions'), prompt=el('textarea');
    const feedback=el('div',undefined,'community-feedback');
    const welcome=el('p',undefined,'community-invite');
    prompt.rows=1;prompt.maxLength=400;
    feedback.setAttribute('role','status');feedback.setAttribute('aria-live','polite');
    const summary=button('请看山总结','textbtn zhihu-organize',()=>send('summary',''));
    const askLabel=el('span','让看山点评');
    const ask=button('','inkbtn',()=>send(composeMode,prompt.value.trim()));
    ask.append(icon('send'),askLabel);ask.classList.add('compact-send');
    let pending=false,signature='',composeMode='opinion',available=true;
    const sync=()=>{
      ask.disabled=!available || pending || !prompt.value.trim();
      summary.disabled=!available || pending;
      for (const item of suggestions.querySelectorAll('button')) item.disabled=pending;
    };
    prompt.addEventListener('input',sync);
    prompt.onkeydown=event=>{
      if ((event.ctrlKey || event.metaKey) && event.key==='Enter' && !event.isComposing && !ask.disabled) {
        event.preventDefault();ask.click();
      }
    };
    nickname.prepend(icon('chat'));header.append(nickname,summary);
    const greeting=el('div',undefined,'community-greeting');greeting.append(avatar,welcome);
    const transcript=el('div',undefined,'community-transcript');
    transcript.append(greeting,turns,suggestions);
    controls.append(icon('chat'),prompt,ask);
    panel.append(header,transcript,feedback,controls);
    sync();

    async function send(mode,text) {
      if (pending || (mode!=='summary' && !text)) return false;
      pending=true;sync();
      feedback.textContent={summary:'看山正在阅读来源并整理要点…',opinion:'看山正在对照你的看法和答主的回答…',followup:'看山正在结合这组来源回答…'}[mode];
      let canceled=false;
      const cancel=button('取消','textbtn',async()=>{
        cancel.disabled=true;canceled=true;
        try { await api.action('zhihu-discussion-cancel',{id}); }
        catch (error) { canceled=false;cancel.disabled=false;note(errorText(error)); }
      });
      feedback.append(cancel);
      try {
        const updated=await api.action('zhihu-discussion-turn',{id,mode,text});
        if (updated?.id!==id || !updated.discussion?.length) throw new Error('没有收到讨论结果，请重试。');
        render([updated]);
        if (mode!=='summary' && prompt.value.trim()===text) prompt.value='';
        feedback.replaceChildren();
        if (panel.isConnected) transcript.scrollTop=transcript.scrollHeight;
        return true;
      } catch (error) {
        const message=canceled?'已取消这次讨论。':errorText(error);
        feedback.replaceChildren(el('p',message),button('重试','textbtn',()=>send(mode,text)));
        if (/模型.*(?:未配置|未连接)|(?:配置|连接|设置).*模型|偏好设置/.test(message))
          feedback.append(button('设置模型','textbtn',()=>navigate('model')));
        return false;
      } finally {pending=false;sync();}
    }
    function update(row) {
      const history=row.discussion || [], version=JSON.stringify([history,row.proposal.entries,row.proposal.mode]);
      if (version===signature) return;
      signature=version;turns.replaceChildren();suggestions.replaceChildren();
      for (const turn of history) {
        const entry=el('div',undefined,'community-turn');
        if (turn.text) {
          const mine=el('div',undefined,'community-bubble mine');
          mine.setAttribute('aria-label',turn.mode==='opinion'?'我的看法':'我的追问');
          mine.append(el('p',turn.text));
          const userRow=el('div',undefined,'community-user-row'), badge=el('span',undefined,'community-user-avatar');
          badge.append(icon('person'));userRow.append(mine,badge);entry.append(userRow);
        }
        const theirs=el('div',undefined,'community-bubble theirs');
        theirs.setAttribute('aria-label',turn.mode==='summary'?'看山总结':'刘看山');
        if (turn.mode==='summary') theirs.append(el('b','看山总结'));
        theirs.classList.toggle('short-reply',turn.reply.length<=80 && turn.mode!=='summary');
        theirs.append(citedReply(turn.reply,row.proposal.entries));
        if (turn===history.at(-1)) {
          const replyRow=el('div',undefined,'community-assistant-row');
          replyRow.append(avatar,theirs);entry.append(replyRow);
        } else entry.append(theirs);
        turns.append(entry);
      }
      const questions=history.at(-1)?.questions || [];
      if (questions.length) suggestions.append(icon('chat'));
      for (const question of questions) {
        const next=button(question,'textbtn',()=>send('followup',question));next.append(icon('next'));suggestions.append(next);
      }
      summary.hidden=history.some(turn=>turn.mode==='summary');
      available=row.proposal.entries.some(entry=>entry.summary?.trim());
      composeMode=row.proposal.mode==='answers' && !history.some(turn=>turn.mode!=='summary') ? 'opinion':'followup';
      prompt.placeholder=composeMode==='opinion'?'写下你的看法…':'继续说说你的想法…';
      prompt.setAttribute('aria-label',composeMode==='opinion'?'写下你的看法':'写下你的追问');
      askLabel.textContent=composeMode==='opinion'?'让看山点评':'追问';
      ask.title=askLabel.textContent+'（Ctrl + Enter）';
      welcome.textContent=available ? (row.proposal.mode==='answers'?'你更认同哪种看法？也可以先让我整理这些回答。':'想从这些来源里了解什么？') : '这次只取到了标题。可以先打开原文看看。';
      greeting.hidden=Boolean(history.length);
      if (!history.length && greeting.firstElementChild!==avatar) greeting.prepend(avatar);
      prompt.disabled=!available;
      sync();
    }
    return {panel,update,avatar,keep:()=>pending || Boolean(prompt.value)};
  }

  function showStatus(message='',url='') {
    status.textContent=message;
    status.hidden=!message;
    fallback=url;
    external.hidden=!url;
  }
  function rememberDiscussion(fromResult=false) {
    const row=!showingStart && cards.get(openedId);
    if (row && (views.get(row.id)?.thread || fromResult) && row.id!==returnPath.at(-1) &&
        (fromResult || row.proposal.mode==='answers' || !returnPath.length)) {
      returnPath.push(row.id);
      if (returnPath.length>12) returnPath.shift();
    }
  }
  function openSaved(row) {
    selectionRevision++;
    showStatus();
    const resolved=savedAnswer(row,[...cards.values()]);
    render([],resolved?.id || row.id);
    $('community').closest('.scroll')?.scrollTo({top:0});
  }
  function browse(key,loading,fetchRow,publicUrl='') {
    if (latestRequest?.key===key && latestRequest.revision===selectionRevision) return browsing;
    const revision=++selectionRevision;
    latestRequest={key,revision};
    showStatus(loading);
    // A late search may enter history while the reader continues with another topic.
    browsing=browsing.then(async()=>{
      if (revision!==selectionRevision) return;
      try {
        const row=await fetchRow();
        if (row?.proposal?.kind!=='zhihu') throw new Error('没有收到知乎内容，请重试。');
        if (revision!==selectionRevision) {render([row]);return;}
        await openRow(row);
        if (revision!==selectionRevision) return;
        const empty=!row.proposal.entries.length && row.proposal.mode!=='discover';
        showStatus(empty?'这次没有找到内容，可以换个话题。':'',empty?publicUrl:'');
      } catch (error) {
        if (revision===selectionRevision) showStatus(errorText(error),publicUrl);
      } finally {
        if (latestRequest?.revision===revision) latestRequest=null;
      }
    });
    return browsing;
  }
  function nextSuggestions(row) {
    const query=row.proposal.query || '';
    const seen=row.proposal.entries.length?[...cards.values()].filter(item=>item.proposal.mode==='discover' && (item.proposal.query || '')===query)
      .flatMap(item=>item.proposal.entries.map(entry=>entry.url)):[];
    return request('discover',query,[...new Set(seen)].slice(-100));
  }
  function chooseQuestion(row,entry) {
    return browse('choose:'+row.id+':'+entry.url,'正在打开这个问题…',async()=>{
      const question=await api.action('zhihu-choose-question',{id:row.id,url:entry.url});
      if (question?.proposal?.mode!=='discuss') throw new Error('没有收到问题，请重新打开。');
      return question;
    });
  }
  function renderQuestions(view,row) {
    const options=el('ol',undefined,'zhihu-ranking'), entries=row.proposal.entries;
    for (const entry of entries) {
      const item=el('li');
      const choose=button(entry.title,'textbtn',()=>chooseQuestion(row,entry));
      item.append(choose);options.append(item);
    }
    const again=button(entries.length?'再找一批':'重新看看这个话题','textbtn',()=>nextSuggestions(row));
    view.source.append(el('h2',entries.length?'选择一个问题':'这次没有更多问题'));
    if (row.proposal.sourceDescription) view.source.append(el('p',row.proposal.sourceDescription,'community-meta'));
    view.source.append(options,again);
  }
  const subject=row=>{
    const card=row.proposal;
    if (card.kind==='zhihu-private') return card.mode==='feedback'?'本人作品的读者反馈':'我的知乎收藏';
    if (card.mode==='discuss') return card.entries[0]?.title || '知乎问题';
    if (card.mode==='answers') return cards.get(card.discussionId)?.proposal.entries?.[0]?.title || card.query || '答主观点';
    if (card.mode==='discover') return card.query?'关于「'+card.query+'」的问题':'有什么问题值得聊？';
    if (card.mode==='hot') return '知乎热榜';
    return card.query || '知乎搜索';
  };
  function savedAnswer(question,rows) {
    if (question?.proposal.mode!=='discuss') return null;
    const source=question.proposal;
    const url=source.entries[0]?.url.replace(/[?#].*$/,'').replace(/\/$/,'');
    const answers=rows.filter(row=>row.proposal.mode==='answers');
    return answers.find(row=>row.proposal.discussionId===question.id) ||
      answers.find(row=>!row.proposal.discussionId && row.proposal.sampleDate===source.sampleDate &&
        url && row.proposal.entries.some(entry=>entry.url.startsWith(url+'/answer/')));
  }
  function selectHistory(rows) {
    const answered=new Set(rows.filter(row=>row.proposal.mode==='answers').map(row=>row.proposal.discussionId));
    const options=rows.filter(row=>!answered.has(row.id));
    const signature=JSON.stringify([olderBefore,paging,options.map(row=>[row.id,subject(row)])]);
    if (signature!==historySignature) {
      historySignature=signature;
      historyPicker.replaceChildren(new Option('历史讨论',''),new Option('话题首页','home'));
      for (const row of options) {
        const stamp=row.proposal.kind==='zhihu-private' && row.sent_at ? ' · '+dateText(row.sent_at) : '';
        historyPicker.add(new Option(subject(row)+stamp,String(row.id)));
      }
      if (olderBefore!==null) {
        const older=new Option(paging?'正在读取更早记录…':'加载更早的记录…','older');
        older.disabled=paging;historyPicker.add(older);
      }
    }
    historyPicker.value='';
  }
  function showSources(view,row) {
    const header=el('header'),sources=el('div',undefined,'community-source-list');
    const isAnswers=row.proposal.mode==='answers';
    const meta=el('div',undefined,'community-source-count');
    meta.append(el('small',row.proposal.entries.length+(isAnswers?' 则摘录':' 条结果')));
    if (isAnswers) {
      const url=cards.get(row.proposal.discussionId)?.proposal.entries?.[0]?.url || row.proposal.entries[0]?.url?.match(/^https:\/\/www\.zhihu\.com\/question\/\d+/)?.[0];
      if (url) meta.append(button('原问题 ↗','textbtn',()=>act('zhihu-source',{url})));
    }
    const isHot=row.proposal.mode==='hot' || (!row.proposal.mode && row.proposal.query==='知乎热榜');
    const heading=el('h2',isAnswers?'社区观点':isHot?'热榜问题':'搜索来源');heading.prepend(icon('people'));
    header.append(heading,meta);
    view.source.append(header,sources);
    if (row.proposal.sampleDate) sources.append(el('p','收录示例 · '+row.proposal.sampleDate,'community-meta'));
    if (!row.proposal.entries.length) sources.append(el('p','没有找到可读的来源。','community-meta'));
    const items=el('ol',undefined,'community-sources zhihu-answers');sources.append(items);
    for (const [index,entry] of row.proposal.entries.entries()) {
      const li=el('li'),meta=el('div',undefined,'community-source-meta');
      const open=button('查看原文','textbtn',()=>act('zhihu-source',{url:entry.url}));open.append(icon('external'));
      open.setAttribute('aria-label','查看原文 · '+(entry.title || entry.author || String(index+1)));
      const label=(isAnswers?'观点':'来源')+(['一','二','三','四','五'][index] || String(index+1));
      meta.append(el('span',label));
      if (entry.author) meta.append(el('small',entry.author));
      meta.append(open);
      li.append(meta);
      const webQuestion=Boolean(window.webCommunity && !isAnswers && (entry.questionUrl || /^https:\/\/(?:www\.)?zhihu\.com\/question\/\d+(?:[/?#]|$)/.test(entry.url)));
      if (entry.title && (!isAnswers || !entry.summary)) {
        const title=el('h3');
        if (webQuestion) {
          const select=button(entry.title,'textbtn',()=>{
            rememberDiscussion(true);
            return chooseQuestion(row,entry);
          });
          select.title='在看山里读这道问题的回答';
          title.append(select);
        } else title.textContent=entry.title;
        li.append(title);
      }
      if (!isAnswers && entry.questionUrl && !webQuestion) {
        const choose=button('聊这个问题','community-enter',()=>{
          rememberDiscussion(true);
          return chooseQuestion(row,entry);
        });
        choose.setAttribute('aria-label','聊这个问题 · '+entry.title);
        li.append(choose);
      }
      const excerpt=(entry.summary || '').trim();
      if (excerpt) {
        const body=el('p',excerpt,'community-excerpt');
        body.id='community-excerpt-'+row.id+'-'+index;
        const more=el('button','展开摘录','excerpt-toggle');
        more.type='button';more.hidden=true;
        more.setAttribute('aria-expanded','false');
        more.setAttribute('aria-controls',body.id);
        collapsible(body,more,3,'展开摘录','收起摘录');
        li.append(body,more);
      }
      window.webCommunity?.appendSourceTools(li,entry);
      items.append(li);
    }
  }
  function createView(row) {
    const element=el('article',undefined,'community-view');
    element.dataset.messageId=String(row.id);
    const source=el('section',undefined,'community-panel community-source'),progress=el('p',undefined,'community-feedback');
    progress.setAttribute('role','status');progress.hidden=true;
    const view={element,source,progress};element.append(source,progress);
    if (row.proposal.kind==='zhihu-private') {
      source.classList.add('community-browser','community-private');
      source.append(el('p','展开后临时显示，离开页面时收起。','community-meta'));
      showPrivateZhihu(source,row);
    } else if (row.proposal.mode==='discover') {
      source.classList.add('community-browser');renderQuestions(view,row);
    } else if (row.proposal.mode==='discuss') {
      source.classList.add('community-browser');
      source.append(el('h2','社区观点'));
      const question=row.proposal.entries[0];
      if (question) source.append(button('读取这道问题的回答','textbtn',()=>readAnswers(row,progress)),
        button('去知乎看原问题 ↗','textbtn',()=>act('zhihu-source',{url:question.url})));
      else source.append(el('p','这条历史问题没有原文链接。','community-meta'));
    } else if (row.proposal.mode==='hot' || row.proposal.query==='知乎热榜' && !row.proposal.mode) {
      if (window.webCommunity) showSources(view,row);
      else {source.classList.add('community-browser');showZhihu(source,row,false);}
    } else {
      element.classList.add('community-spread');
      showSources(view,row);view.thread=discussionPanel(row.id);element.append(view.thread.panel);
      if (row.proposal.digest && !row.discussion?.length) {
        const prior=el('details',undefined,'community-prior');
        prior.append(el('summary','查看已保存的总结'),citedReply(row.content,row.proposal.entries));
        source.append(prior);
      }
    }
    return view;
  }
  function closePrivateView() {
    const panel=list.querySelector('.community-private details[open]');
    if (!panel) return;
    panel.open=false;
    closePrivatePanels();
  }
  function render(rows,openId) {
    if (Number.isSafeInteger(openId)) {openedId=openId;showingStart=false;}
    for (const row of rows) {
      if (['zhihu','zhihu-private'].includes(row?.proposal?.kind) && Number.isSafeInteger(row.id)) {
        const previous=cards.get(row.id);
        cards.set(row.id,row.discussion===undefined && previous?.discussion?{...row,discussion:previous.discussion}:row);
      }
    }
    const items=[...cards.values()].sort((a,b)=>b.id-a.id);
    for (const old of items.slice(36)) {
      if (old.id===openedId || returnPath.includes(old.id) || views.get(old.id)?.thread?.keep()) continue;
      views.get(old.id)?.element.querySelectorAll('.community-excerpt').forEach(node=>overflowObserver.unobserve(node));
      views.delete(old.id);
    }
    selectHistory(items);
    $('communityStart').hidden=!showingStart;
    const row=showingStart?null:cards.get(openedId);
    if (list.firstElementChild?.dataset.messageId!==String(row?.id)) closePrivateView();
    showTitle(row?subject(row):'知乎讨论');
    const previous=cards.get(returnPath.at(-1));
    $('communityReturn').hidden=!row || !previous || row.id===previous.id;
    $('communityReturn').textContent=previous && (!previous.proposal.mode || previous.proposal.mode==='search')
      ?'← 返回搜索结果':'← 返回刚才的讨论';
    $('community').classList.toggle('reading-discussion',Boolean(row?.proposal.kind==='zhihu' && !['discover','discuss','hot'].includes(row.proposal.mode)));
    if (!row) {
      if (portrait.parentElement!==$('communityWelcomePet')) $('communityWelcomePet').append(portrait);
      list.replaceChildren();return;
    }
    if (!views.has(row.id)) views.set(row.id,createView(row));
    const view=views.get(row.id);
    view.thread?.update(row);
    if (view.thread && portrait.parentElement!==view.thread.avatar) view.thread.avatar.append(portrait);
    if (list.firstElementChild!==view.element) list.replaceChildren(view.element);
  }
  async function openRow(row) {
    render([row],row.id);
    if (route==='community') $('community').closest('.scroll')?.scrollTo({top:0});
    if (row.proposal.mode==='discuss' && row.proposal.entries.length) await readAnswers(row,views.get(row.id).progress);
  }
  async function readAnswers(question,progress) {
    const revision=selectionRevision;
    const readButton=views.get(question.id).source.querySelector('button');
    readButton.disabled=true;
    progress.hidden=false;progress.textContent='正在读取这道问题的回答…';
    try {
      if (!answerReads.has(question.id)) {
        answerReads.set(question.id,api.action('zhihu-question-answers',{id:question.id,sourcesOnly:true}));
      }
      const answers=await answerReads.get(question.id);
      if (answers?.proposal?.mode!=='answers') throw new Error('没有收到这道问题的答主观点，可以重新读取。');
      const reading=visible && openedId===question.id && !showingStart && revision===selectionRevision;
      render([answers],reading?answers.id:null);
      progress.hidden=true;
    } catch (error) {progress.textContent=errorText(error);}
    finally {answerReads.delete(question.id);readButton.disabled=false;}
  }
  function request(mode,query='',excludeUrls=[]) {
    if (mode==='search' && !query) {
      topic.setCustomValidity('请输入要搜索的关键词。');topic.reportValidity();topic.focus();
      return;
    }
    rememberDiscussion();
    const loading=mode==='example'?'正在打开收录示例…':mode==='discover'?'正在找可以讨论的问题…':'正在查询知乎…';
    const publicUrl=mode==='hot' || (mode==='discover' && !query)?'https://www.zhihu.com/hot':
      mode==='example'?'':'https://www.zhihu.com/search?'+new URLSearchParams({type:'content',q:query});
    const data={mode,query,...(mode==='discover'?{excludeUrls}:{})};
    return browse(JSON.stringify(data),loading,()=>api.action('zhihu-community-query',data),window.webCommunity?'':publicUrl);
  }
  form.onsubmit=event=>{event.preventDefault();void request('search',topic.value.trim());};
  topic.oninput=()=>topic.setCustomValidity('');
  $('communityHot').onclick=()=>request('hot');
  $('communityExample').onclick=()=>request('example');
  $('communitySwitch').onclick=()=>{
    const current=showingStart?null:cards.get(openedId);
    if (current?.proposal.mode==='discover') return nextSuggestions(current);
    rememberDiscussion();
    const fromSearch=current && views.get(current.id)?.thread && current.proposal.mode!=='answers';
    const query=fromSearch?current.proposal.query:'';
    const options=[...cards.values()].sort((a,b)=>b.id-a.id).find(row=>
      row.proposal.mode==='discover' && row.proposal.entries.length && (!fromSearch || row.proposal.query===query));
    return options?openSaved(options):request('discover',query);
  };
  $('communityReturn').onclick=()=>{
    const row=cards.get(returnPath.pop());
    if (row) void openSaved(row);
  };
  historyPicker.onchange=()=>{
    const value=historyPicker.value;
    if (value==='older') {void loadOlder();return;}
    returnPath.length=0;
    if (value==='home') {
      selectionRevision++;showingStart=true;render([]);showStatus();topic.focus();
    } else {
      const row=cards.get(Number(value));
      if (row) void openSaved(row);
    }
  };
  external.onclick=()=>{if (fallback) void act('zhihu-source',{url:fallback});};
  const pageSize=12;
  const readPage=beforeId=>api.action('zhihu-community-history',beforeId?{beforeId}:{});

  async function loadOlder() {
    if (!olderBefore || paging) return;
    const cursor=olderBefore, activeVisit=visit;
    paging=true;render([]);
    try {
      const rows=await readPage(cursor);
      if (visit!==activeVisit) return;
      requestedOlder=true;
      olderBefore=rows.length===pageSize?rows.at(-1).id:null;
      render(rows);
      showStatus(rows.length?'已载入更早的记录，可在历史讨论中选择。':'已到最早的记录。');
    } catch (error) {
      if (visit===activeVisit) showStatus('读取历史讨论失败。'+errorText(error));
    } finally {paging=false;if (visible) render([]);}
  }

  function refreshHistory() {
    refreshAgain=true;
    if (historyWork) return historyWork;
    historyWork=Promise.resolve().then(async()=>{
      while (visible && refreshAgain) {
        refreshAgain=false;
        const activeVisit=visit, target=jump, revision=selectionRevision;
        const knownIds=[...cards.keys()];
        try {
          const head=await readPage();
          if (activeVisit!==visit || refreshAgain) continue;
          const tail=head.at(-1)?.id;
          if (!requestedOlder || !tail || !cards.has(tail)) {
            requestedOlder=false;
            olderBefore=head.length===pageSize?tail:null;
          }
          // Keep an open older discussion current even when the latest page has moved on.
          const inspectId=target?.id || (!showingStart && openedId);
          const extra=inspectId && head.length===pageSize && inspectId<tail
            ? await readPage(inspectId+1) : [];
          if (activeVisit!==visit || refreshAgain) continue;
          const rows=[...head,...extra], ids=new Set(rows.map(row=>row.id));
          for (const id of knownIds) {
            if (!ids.has(id) && (head.length<pageSize || id>=tail || id===inspectId)) {
              if (id===openedId && !showingStart) {openedId=null;showingStart=true;}
              views.get(id)?.element.querySelectorAll('.community-excerpt').forEach(node=>overflowObserver.unobserve(node));
              cards.delete(id);views.delete(id);
            }
          }
          let open, readQuestion;
          if (revision===selectionRevision && target?.revision===revision) {
            const row=rows.find(item=>item.id===target.id);
            if (row) {
              const linked=savedAnswer(row,[...rows,...cards.values()]);
              open=linked?.id || row.id;
              if (!linked && row.proposal.mode==='discuss' && row.proposal.entries.length) readQuestion=row;
              showStatus();
            }
            else showStatus('这条讨论记录已不可用。可以从历史讨论选择其他记录。');
          } else if (!visited && !selectionRevision && head.length) {
            open=savedAnswer(head[0],rows)?.id || head[0].id;
          }
          if (jump===target) jump=null;
          render(rows,open);visited=true;
          if (readQuestion) void readAnswers(readQuestion,views.get(open).progress);
        } catch (error) {
          if (activeVisit===visit) showStatus('读取知乎讨论记录失败。'+errorText(error));
        }
      }
      historyWork=null;
    });
    return historyWork;
  }
  return {
    load(rowId) {
      visible=true;
      if (Number.isSafeInteger(rowId) && rowId>0) {
        jump={id:rowId,revision:++selectionRevision};
        returnPath.length=0;
      }
      void window.communityAccount?.load();
      return refreshHistory();
    },
    leave() {
      visible=false;visit++;selectionRevision++;jump=null;
      closePrivateView();
    },
    update(state) {
      const next=state?.communityRevision;
      if (!visible || next===undefined || communityRevision===next) return historyWork;
      const first=communityRevision===undefined;
      communityRevision=next;
      return first && historyWork?historyWork:refreshHistory();
    }
  };
})();
