(() => {
  'use strict';
  // Quick chat and the pet are real renderer documents. They share the parent
  // journal, model session, and consent, and release listeners when destroyed.
  if (/\/(quick|pet)\.html$/.test(location.pathname)) {
    try { window.kanshan = window.parent.webBridge.connect(window); }
    catch { location.replace(new URL('../', location.href)); }
    return;
  }
  const adapters = [window.webCompanion, window.webCommunity, window.webJournal];
  const journal = window.webJournal;
  const listeners = {state:new Set(), route:new Set(), focus:new Set(), closePrivate:new Set()};
  function emit(event, ...args) {
    for (const fn of listeners[event]) fn(...args);
  }
  function snapshot() {
    return Object.assign({}, journal.state(), window.webCompanion.state?.(), window.webCommunity.state?.(), {
      edition:'网页版', appVersion:document.querySelector('meta[name="kanshan-version"]').content,
    });
  }
  function emitState() {
    emit('state', snapshot());
    window.webCompanion.refresh();
  }
  const routeAliases = {home:'today', footprints:'activity'};
  const pages = new Set(['today','goals','activity','letters','community','screen','settings']);
  function pageFromURL() {
    const hash = location.hash.slice(1);
    return routeAliases[hash] || (pages.has(hash) ? hash : 'today');
  }
  let initialized = false;
  function route(page,date) {
    window.webCompanion.hideQuick();
    emit('route',page,date);
    window.webCompanion.refresh();
  }
  window.addEventListener('hashchange', () => route(pageFromURL()));
  async function action(name, data = {}, owner = window) {
    if (name === 'ready') {
      emitState();
      if (!initialized && owner === window) { initialized = true; route(pageFromURL()); }
      return true;
    }
    if (name === 'route') {
      if (owner !== window) await window.webCompanion.action('hide-quick', {});
      route(data.page, data.date);
      return true;
    }
    if (name === 'settings') {
      await journal.action('settings', window.webCompanion.prepareSettings(data));
      emitState();
      return snapshot();
    }
    for (const adapter of adapters) {
      const result = await adapter.action(name, data);
      if (result !== undefined) return result;
    }
    if (name === 'file-history') return [];
    if (name === 'footprint-visible' || name === 'region-sources-closed') return true;
    throw new Error('这项操作需要在 Windows 桌面版中使用。');
  }
  function connect(owner) {
    function subscribe(event,callback) {
      listeners[event].add(callback);
      const unsubscribe = () => listeners[event].delete(callback);
      if (owner !== window) owner.addEventListener('pagehide', unsubscribe, {once:true});
      return unsubscribe;
    }
    return {
      platform:'web',
      action:(name,data) => action(name,data,owner),
      onState:fn => subscribe('state',fn), onRoute:fn => subscribe('route',fn),
      onFocus:fn => subscribe('focus',fn), onClosePrivate:fn => subscribe('closePrivate',fn),
      didNavigate(page) {
        if (!initialized || !pages.has(page) || page === pageFromURL()) return;
        const target = new URL(location.href);
        target.hash = page;
        history.pushState(null, '', target.href);
        window.webCompanion.hideQuick();
        window.webCompanion.refresh();
      },
    };
  }
  window.webBridge = {connect, emitState, route, focus:() => emit('focus'), closePrivate:() => emit('closePrivate')};
  window.kanshan = connect(window);
  journal.subscribe(emitState);

  document.addEventListener('DOMContentLoaded', () => {
    const byId = id => document.getElementById(id);
    if (!byId('prefs')) return;
    byId('endpoint').required = false;
    byId('model').required = false;
    const [timeConsent, shareConsent] = byId('recordDialog').querySelectorAll('p');
    timeConsent.textContent = '看山会在此网页打开期间记录时长。暂停记录或关闭网页即可结束计时。';
    shareConsent.textContent = '需要识屏时，在「画面观察」中选择共享窗口、标签页或屏幕。画面只在你授权后发送给所选模型。';
    byId('key').placeholder = '只在当前页面会话中使用';
    byId('clearKey').parentElement.lastChild.textContent = '清除当前页面会话的密钥';
    for (const id of ['blocked','startup','auto','autoClassify','captureScope','memoryDays','watchIdle','imageRecall','imageWatch']) {
      const node = byId(id);
      node.closest('label').hidden = true;
      node.disabled = true;
    }
    byId('visualDirectory').closest('.visual-storage').hidden = true;
    byId('menuPrefs').closest('details').hidden = true;
    for (const id of ['classificationInfo','chooseSkin','resetSkin']) byId(id).hidden = true;
    for (const option of byId('memoryMode').options) {
      if (['full','light'].includes(option.value)) { option.hidden = true; option.disabled = true; }
      if (option.value === 'legacy') option.textContent = '共享画面 · 保存观察文字';
    }
    const privacy = byId('imagePrivacy').querySelector('fieldset');
    privacy.querySelector('p').textContent = '画面可能含有私人内容。选择共享来源并授权后，选中的画面才可发送到上方模型地址。';
    byId('imagePermissionStatus').previousElementSibling.textContent = '停止共享或关闭网页会结束取图。更换模型地址后需要重新授权。';
  });
})();
