window.desktopScreen = (() => {
  let lastState, selected, expiryTimer, busy = false, revision = 0;
  const message = (error) => String(error?.message || error).replace(/^.*?Error: /,'');
  const initialHint = '选择一个窗口或显示器，可以保留整幅画面，也可以圈选一部分。';

  function answer(text) {
    $('screenAnswer').textContent = text || '';
    $('screenAnswer').hidden = !text;
  }
  async function release(id) {
    if (!id) return;
    try { await api.action('region-preview-closed',{id}); }
    finally { await api.action('forget-region',{id}); }
  }
  function clear(hint = initialHint) {
    const old = selected;
    selected = null;
    revision++;
    clearTimeout(expiryTimer);
    $('screenPreviewImage').replaceChildren();
    $('screenFigure').hidden = $('screenInput').hidden = true;
    $('screenSelection').textContent = hint;
    $('screenQuestion').value = '';
    answer('');
    if (old) void release(old.id).catch(error => note(message(error)));
    if (lastState) render(lastState);
  }
  function render(s) {
    lastState = s;
    const v = s.settings.vision;
    const target = s.imageUploads?.endpoint;
    const ready = Boolean(s.hasKey && target);
    $('screenReceiver').textContent = ready
      ? '点「发送画面并提问」后，这一帧将发送至 ' + target + '。'
      : '可在本机选图预览。连接支持图片的模型后，可以就画面提问。';
    $('screenModel').hidden = ready;
    $('screenRead').disabled = !selected || !ready || busy || s.thinking;
    $('screenToggle').textContent = s.observing ? '暂停活动记录' : '开启活动记录';
    const status = !s.observing ? '活动记录已暂停。'
      : !v.enabled || v.mode === 'time' ? '只计时中，记录应用和停留时长。'
      : !s.imageUploads?.allowed?.includes('auto') ? '活动记录已开启。后台识屏等待图片授权。'
      : s.suspended ? '系统已暂停后台观察。'
      : selected ? '本地预览中，后台取图已暂停。'
      : !ready ? '活动记录已开启。后台识屏等待连接模型。'
      : '后台识屏已开启，目标间隔 ' + s.effectiveSeconds + ' 秒。';
    $('screenAutoState').textContent = status;
    $('screenAutoLast').textContent = s.visionStatus || '';
    $('screenAutoLast').hidden = !s.visionStatus;
  }
  const picker = bindRegionPicker($('selectRegion'), async choice => {
    if (route !== 'screen' || document.hidden) { await release(choice.id); return; }
    clear();
    const attempt = revision;
    selected = choice;
    $('screenSelection').textContent = '正在准备本地预览…';
    try {
      const preview = await api.action('region-preview',{id:choice.id,purpose:'screen-preview'});
      if (revision !== attempt) { await release(choice.id); return; }
      if (!preview?.url || preview.expiresAt <= Date.now()) throw new Error('画面已过期，请重新选择。');
      $('screenSelection').textContent = choice.label || '已选择画面';
      const image = document.createElement('img');
      image.alt = '所选画面的本地预览';
      image.src = preview.url;
      $('screenPreviewImage').replaceChildren(image);
      $('screenInput').hidden = $('screenFigure').hidden = false;
      expiryTimer = setTimeout(() => clear('这帧画面已过期，请重新选择。'), preview.expiresAt - Date.now());
      if (lastState) render(lastState);
    } catch (error) {
      if (revision === attempt) clear(message(error));
    }
  });
  $('screenRead').onclick = async () => {
    if (!selected || busy || $('screenRead').disabled) return;
    const attempt = revision;
    busy = true;
    render(lastState);
    answer('正在读取选定的画面…');
    try {
      const reply = await api.action('explain',{regionId:selected.id,question:$('screenQuestion').value.trim()});
      if (revision === attempt) answer(reply || '本次读屏已结束。');
    } catch (error) {
      if (revision === attempt) answer(message(error));
    } finally {
      busy = false;
      render(lastState);
    }
  };
  function leave() {
    if (picker.open) picker.close();
    clear();
  }
  function focusSetting(id) {
    navigate('settings');
    const field = $(id), group = field.closest('details');
    if (group) group.open = true;
    field.scrollIntoView({block:'center'});
    field.focus({preventScroll:true});
  }
  $('screenRemove').onclick = () => clear();
  $('screenModel').onclick = () => navigate('model');
  $('screenPreferences').onclick = () => focusSetting('memoryMode');
  $('screenPrivacy').onclick = () => focusSetting('imageManual');
  $('screenToggle').onclick = () => $('observeBtn').click();
  $('screenRecall').onclick = () => navigate('activity', dayKey(Date.now()));
  document.addEventListener('visibilitychange',() => { if (document.hidden) leave(); });
  api.onClosePrivate?.(leave);
  return {render,leave};
})();
