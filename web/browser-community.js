(() => {
  'use strict';
  const key = 'kanshan.web.community.v1';
  const oldKey = 'kanshan.web.journal.v1';
  const pending = new Map();
  let revision = 0;

  function sourceURL(raw) {
    try {
      const url = new URL(raw);
      return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        /^(www\.|zhuanlan\.)?zhihu\.com$/i.test(url.hostname) ? url.href : '';
    } catch { return ''; }
  }
  function questionURL(raw) {
    const match = sourceURL(raw).match(/^https:\/\/(?:www\.)?zhihu\.com\/question\/(\d+)(?:\/answer\/\d+)?\/?(?:[?#].*)?$/u);
    return match ? 'https://www.zhihu.com/question/' + match[1] : '';
  }
  function openOriginal(raw) {
    const url = sourceURL(raw);
    if (!url) throw Error('这条记录没有有效的知乎原文链接。');
    window.open(url, '_blank', 'noopener,noreferrer');
    return true;
  }

  function read() {
    const raw = localStorage.getItem(key);
    if (raw) {
      const data = JSON.parse(raw);
      if (!Array.isArray(data.rows) || !Array.isArray(data.notes)) throw Error('浏览器中的知乎记录无法读取。');
      return data;
    }
    // Keep the original notebook intact. Import only the source bookmarks owned by this page.
    const previous = JSON.parse(localStorage.getItem(oldKey) || '{}');
    const notes = (Array.isArray(previous.notes) ? previous.notes : []).filter(n => n?.kind === 'zhihu-source' && sourceURL(n.url));
    return {rows:[], notes:notes.map(n => ({url:sourceURL(n.url),title:n.title || '知乎来源',text:n.text || '',at:n.at}))};
  }
  function notify() {
    revision++;
    window.webJournal?.notify?.();
  }
  async function change(edit) {
    function commit() {
      const data = read();
      const result = edit(data);
      try { localStorage.setItem(key, JSON.stringify(data)); }
      catch { throw Error('浏览器未能保存这次操作，请检查存储空间和访问权限。'); }
      notify();
      return result;
    }
    return navigator.locks ? navigator.locks.request(key, commit) : commit();
  }
  window.addEventListener('storage', event => { if (event.key === key || event.key === null) notify(); });
  window.addEventListener('pagehide', () => { for (const controller of pending.values()) controller.abort(); });

  function rowFor(data, id) {
    const row = data.rows.find(row => row.id === id);
    if (!row) throw Error('这条讨论已不可用，请重新选择。');
    return row;
  }
  function add(data, proposal) {
    const row = {id:(data.rows.at(-1)?.id || 0) + 1, role:'assistant', origin:'zhihu', sent_at:Date.now(),
      content:proposal.query || '', proposal, discussion:[]};
    data.rows.push(row);
    return row;
  }
  function isLocalService() {
    return location.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(location.hostname);
  }
  async function lookup(input) {
    if (!isLocalService()) throw Error('网页版可在知乎原站查询实时内容。');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 35000);
    try {
      const response = await fetch('/api/zhihu/query', {
        method:'POST',credentials:'omit',redirect:'error',cache:'no-store',signal:controller.signal,
        headers:{'Content-Type':'application/json','X-Kanshan-Web':'1'},body:JSON.stringify(input),
      });
      if (!(response.headers.get('Content-Type') || '').includes('application/json'))
        throw Error('本机未连接知乎查询服务，可以打开知乎原站。');
      const result = await response.json();
      if (!response.ok || !Array.isArray(result.entries)) throw Error(result.error || '知乎服务未返回可读内容。');
      const seen = new Set(), entries = [];
      for (const raw of result.entries) {
        const url = sourceURL(raw?.url);
        if (!url || seen.has(url)) continue;
        const parent = questionURL(raw?.questionUrl) || questionURL(url);
        if (input.mode === 'answers' && (questionURL(url) !== input.url || !/\/answer\/\d+/.test(url))) continue;
        seen.add(url);
        entries.push({url,questionUrl:parent,title:String(raw.title || '知乎来源').slice(0,300),
          author:String(raw.author || '').slice(0,100),summary:String(raw.summary || '').slice(0,1800)});
      }
      return entries;
    } catch (error) {
      if (controller.signal.aborted) throw Error('知乎查询超时，可以重试或打开原站。');
      if (error instanceof TypeError) throw Error('暂时连接不到本机知乎服务，可以打开知乎原站。');
      throw error;
    } finally { clearTimeout(timeout); }
  }
  function openQuestion(data, candidate, sample = false) {
    const url = questionURL(candidate.url);
    if (!url) throw Error('这条来源没有可读取的原问题链接。');
    const sampleDate = sample ? sampleDiscussion.date : undefined;
    const prior = data.rows.find(row => row.proposal.mode === 'discuss' && row.proposal.sampleDate === sampleDate &&
      row.proposal.entries[0]?.url === url);
    return prior || add(data, {kind:'zhihu',mode:'discuss',query:candidate.title,sampleDate,entries:[{...candidate,url}]});
  }
  async function query({mode,query:text = '',excludeUrls = []}) {
    const topic = String(text).trim().slice(0,180);
    if (mode === 'example') return change(data => openQuestion(data, sampleDiscussion.question, true));
    if (mode === 'discover') {
      const skipped = new Set(excludeUrls.map(questionURL));
      let entries, sourceDescription;
      if (isLocalService()) {
        entries = await lookup(topic ? {mode:'search',query:topic} : {mode:'hot'});
      } else {
        entries = [sampleDiscussion.question, ...read().notes];
        if (topic) entries = entries.filter(e => e.title.toLocaleLowerCase().includes(topic.toLocaleLowerCase()));
        sourceDescription = '从收录示例和你收藏的知乎问题中挑选。';
      }
      const questions = [];
      for (const item of entries) {
        const url = questionURL(item.url);
        if (!url || skipped.has(url)) continue;
        skipped.add(url);
        questions.push({title:item.title,url});
      }
      return change(data => add(data,{kind:'zhihu',mode,query:topic,sourceDescription,entries:questions.slice(0,5)}));
    }
    if (mode !== 'search' && mode !== 'hot') throw Error('请选择搜索、热榜或收录讨论。');
    const entries = await lookup(mode === 'search' ? {mode,query:topic} : {mode});
    return change(data => add(data,{kind:'zhihu',mode,query:mode === 'hot' ? '知乎热榜' : topic,entries}));
  }
  async function answers(id) {
    const data = read(), question = rowFor(data,id), card = question.proposal;
    if (card.mode !== 'discuss') throw Error('请从当前记录中选择一个问题。');
    const previous = data.rows.find(row => row.proposal.discussionId === id);
    if (previous) return previous;
    const source = card.entries[0];
    const entries = card.sampleDate ? sampleDiscussion.answers : await lookup({mode:'answers',url:source.url});
    return change(next => next.rows.find(row => row.proposal.discussionId === id) ||
      add(next,{kind:'zhihu',mode:'answers',query:source.title,sampleDate:card.sampleDate,discussionId:id,entries}));
  }
  async function talk({id,mode,text = ''}) {
    const row = rowFor(read(),id);
    if (pending.has(id)) throw Error('看山正在回答这一组来源，请稍候。');
    const model = window.webCompanion;
    const controller = new AbortController();
    pending.set(id,controller);
    try {
      const request = model?.hasModel() ? ({messages,signal}) => model.ask(messages,{signal,timeoutMs:45000,purpose:'知乎讨论'}) : null;
      const turn = await window.kanshanZhihuDiscussion(row,mode,text,controller.signal,request);
      controller.signal.throwIfAborted();
      return await change(data => {
        controller.signal.throwIfAborted();
        const current = rowFor(data,id);
        if (current.discussion.length !== row.discussion.length)
          throw Error('另一标签页已更新这场讨论，请读完最新回复再继续。');
        current.discussion.push(turn);
        return current;
      });
    } finally { pending.delete(id); }
  }
  async function action(name, data = {}) {
    switch (name) {
      case 'zhihu-community-history':
        return read().rows.filter(row => !data.beforeId || row.id < data.beforeId).slice(-12).reverse();
      case 'zhihu-community-query': return query(data);
      case 'zhihu-choose-question': return change(store => {
        const card = rowFor(store,data.id).proposal;
        const selected = card.entries.find(e => e.url === data.url);
        if (!selected) throw Error('请从当前结果中选择问题。');
        const url = selected.questionUrl || questionURL(selected.url);
        return openQuestion(store,{title:selected.title,url},Boolean(card.sampleDate ||
          (card.sourceDescription && url === sampleDiscussion.question.url)));
      });
      case 'zhihu-question-answers': return answers(data.id);
      case 'zhihu-summarize': return talk({id:data.id,mode:'summary'});
      case 'zhihu-discussion-turn': return talk(data);
      case 'zhihu-discussion-cancel': pending.get(data.id)?.abort(); return true;
      case 'zhihu-source': return openOriginal(data.url);
      case 'zhihu-account-status': return {state:'signed-out',configured:false};
      case 'zhihu-private-close': return true;
    }
  }
  function saveNote(entry,text,expected) {
    const url = sourceURL(entry.url);
    if (!url) throw Error('请输入知乎 HTTPS 原文链接。');
    return change(data => {
      let existing = data.notes.find(n => n.url === url);
      if (existing && expected !== undefined && existing.text !== expected)
        throw Error('笔记刚在另一标签页被更新，请重新打开后编辑。');
      if (!existing) {
        existing = {url,title:entry.title || '收藏的知乎原文',text:'',at:Date.now()};
        data.notes.push(existing);
      }
      if (typeof text === 'string') existing.text = text.trim().slice(0,1500);
      return existing;
    });
  }
  function control(label,run) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'textbtn'; b.textContent = label;
    b.onclick = async () => { try { await run(); } catch (error) { note(error.message); } };
    return b;
  }
  function library(entry) {
    const dialog = document.createElement('dialog'), title = document.createElement('h2');
    title.textContent = entry ? '来源笔记' : '我的收藏与笔记';
    const header = document.createElement('header');
    header.className='row between'; header.append(title,control('关闭',() => dialog.close()));
    dialog.append(header);
    const cleanup = () => dialog.remove();
    dialog.addEventListener('close',cleanup,{once:true});
    if (entry) {
      const current = read().notes.find(n => n.url === entry.url);
      const source = document.createElement('p');
      source.append(control(entry.title+' ↗',() => openOriginal(entry.url)));
      const label = document.createElement('label'), field = document.createElement('textarea');
      label.textContent = '我的笔记'; field.maxLength = 1500; field.value = current?.text || '';
      label.append(field);
      dialog.append(source,label,control(current ? '保存笔记' : '收藏并保存',async () => {
        await saveNote(entry,field.value,current?.text || ''); dialog.close(); note('来源和笔记已保存。');
      }));
      if (current) dialog.append(control('移出收藏',async () => {
        if (!window.confirm('移除这条收藏及其笔记？')) return;
        await change(data => {
          if (data.notes.find(n => n.url === entry.url)?.text !== current.text)
            throw Error('笔记已在另一标签页修改，请重新打开。');
          data.notes = data.notes.filter(n => n.url !== entry.url);
        });
        dialog.close(); note('已移出收藏。');
      }));
    } else {
      const notes = read().notes.slice().reverse();
      const list = document.createElement('ul');
      for (const row of notes) {
        const item = document.createElement('li');
        item.append(control(row.title,() => {dialog.close();library(row);}));
        list.append(item);
      }
      if (!notes.length) list.textContent = '还没有收藏，可以从观点下方保存来源和笔记。';
      const form = document.createElement('form'), label = document.createElement('label');
      const url = document.createElement('input'); url.type = 'url'; url.required = true;
      label.textContent = '收藏知乎原文链接'; label.append(url);
      const titleLabel = document.createElement('label'), name = document.createElement('input');
      titleLabel.textContent = '标题（选填）'; name.maxLength = 160; titleLabel.append(name);
      const save = document.createElement('button'); save.textContent = '收藏链接'; save.type='submit';
      form.append(label,titleLabel,save);
      form.onsubmit = async event => {
        event.preventDefault();
        try { await saveNote({url:url.value.trim(),title:name.value.trim()}); dialog.close(); library(); }
        catch (error) { note(error.message); }
      };
      dialog.append(list,form);
    }
    document.body.append(dialog);dialog.showModal();
  }
  function appendSourceTools(parent,entry) {
    if (sourceURL(entry.url)) parent.append(control('收藏与笔记',() => library(entry)));
  }
  document.addEventListener('DOMContentLoaded',() => {
    document.querySelector('#communityStart .community-actions')?.append(control('我的收藏与笔记',() => library()));
  });
  window.webCommunity = Object.freeze({action,appendSourceTools,revision:() => revision});
})();
