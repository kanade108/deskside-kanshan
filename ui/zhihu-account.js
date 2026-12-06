window.communityAccount=(()=>{
  const mount=$('communityAuth'), page=$('community');
  const controls=el('div'), message=el('p'), list=el('div');
  message.setAttribute('role','status');message.hidden=true;
  const detail=el('div',undefined,'community-account-detail');
  detail.append(message,list);
  mount.append(controls,detail);
  let timer,viewId=null,revision=0,loading=false;
  const clean=error=>String(error?.message || error).replace(/^.*?Error: /,'');
  function tell(text) {message.textContent=text;message.hidden=!text;}
  function closePrivate() {
    if (viewId) void api.action('zhihu-private-close',{viewId}).catch(()=>{});
    viewId=null;list.replaceChildren();revision++;
  }
  api.onClosePrivate?.(closePrivate);
  const dismiss=()=>{
    const hadList=!!viewId;
    closePrivate();tell('');
    if(hadList && !page.hidden) void load();
  };
  document.addEventListener('pointerdown',event=>{
    if(!page.hidden && !mount.contains(event.target) && (!message.hidden || viewId)) dismiss();
  });
  mount.addEventListener('keydown',event=>{
    if(event.key==='Escape' && (!message.hidden || viewId)) {
      dismiss();controls.querySelector('button')?.focus();
    }
  });
  new MutationObserver(()=>{if(page.hidden) {closePrivate();clearTimeout(timer);}}).observe(page,{attributes:true,attributeFilter:['hidden']});
  document.addEventListener('visibilitychange',()=>{if(document.hidden) closePrivate();});
  function action(label,fn) {
    const control=button(label,'textbtn',async()=>{
      if (loading) return;
      loading=true;control.disabled=true;
      try {await fn();}
      catch(error) {await load().catch(()=>{});tell(clean(error));}
      finally {control.disabled=false;loading=false;}
    });
    controls.append(control);
  }
  async function collections() {
    if(viewId) {closePrivate();await load();return;}
    const request=++revision;
    viewId=crypto.randomUUID();
    tell('正在读取你的近期公开收藏…');
    try {
      const items=await api.action('zhihu-account-collections',{viewId});
      if (revision!==request) return;
      list.replaceChildren();
      for (const item of items) list.append(button(item.title+' ↗','textbtn',()=>act('zhihu-source',{url:item.url})));
      await load();
      tell(items.length?'近期公开收藏':'这个账号暂时没有可读取的公开收藏。');
    } catch(error) {if (revision===request) closePrivate();throw error;}
  }
  async function load() {
    clearTimeout(timer);
    let state;
    try {state=await api.action('zhihu-account-status');} catch(error) {tell(clean(error));return;}
    if(page.hidden) return;
    controls.replaceChildren();
    if (state.state==='signed-in') {
      controls.append(el('span',state.name+' · 知乎'));
      if (state.collectionsEnabled) action(viewId?'收起收藏':'我的收藏',collections);
      action('退出登录',async()=>{closePrivate();await api.action('zhihu-account-logout');await load();});
      timer=setTimeout(load,60000);
    } else if(state.state==='pending') {
      controls.append(el('span','等待你在知乎完成授权'));
      action('取消',async()=>{await api.action('zhihu-account-cancel');await load();});
      timer=setTimeout(load,1200);
    } else {
      closePrivate();
      action('登录知乎',async()=>{
        if(!state.configured) {tell('作品方尚未配置知乎登录服务。你可以继续搜索、看回答和参与讨论。');return;}
        tell('正在打开知乎授权页…');
        await api.action('zhihu-account-login');await load();
      });
    }
    tell(state.message || '');
  }
  return {load};
})();
