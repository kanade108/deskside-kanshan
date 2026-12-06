let chatSignature = '',
  sending = false;
let chatBusy=false;
function updateSendButtons() {
  const busy=sending || chatBusy;
  $('sendBtn').disabled=busy;
  $('sendBtn').textContent=busy?'…':'发送';
}
let region=null;
function showRegion(value) {
  region=value;
  $('selectionChip').hidden=!region;
  $('selectedLabel').textContent=region ? '已圈选 · '+region.label : '';
  $('regionWatch').hidden=region?.canWatch===false;
  $('frame').disabled=Boolean(region);
  if (region) $('frame').checked=false;
}
const sourcePicker=bindRegionPicker($('selectRegion'),chosen=>{
  if (region) void act('forget-region',{id:region.id});
  showRegion(chosen);
});
$('clearRegion').onclick=()=>{if (region) void act('forget-region',{id:region.id});showRegion(null);};
$('regionWatch').onclick=()=>region && act('watch-open',{regionId:region.id});
$('regionCodex').onclick=async()=>{
  if (!region) return;
  try {
    const image=await api.action('region-preview',{id:region.id});
    if (!image) {showRegion(null);return note('原选区已过期，请重新圈选。');}
    await window.codexDesk.open({prompt:$('message').value,image});
  } catch(error) {note(error.message);}
};
api.onState((s) => {
  chatBusy=Boolean(s.chatting);
  updateSendButtons();
  const sig = JSON.stringify(s.chat || []);
  if (sig !== chatSignature) {
    displayMessages($('messages'), s.chat || []);
    chatSignature = sig;
  }
  const progress = s.visualMemory?.progress;
  $('cancelRecall').hidden = !progress;
  $('presence').textContent = progress
    ? progress.total ? '正在逐帧回看 ' + progress.done + ' / ' + progress.total :
      progress.mode === 'overview' ? '正在整理文字足迹…' : '正在找相关画面…'
    : s.chatting ? '想一想…' : s.suspended ? '系统已暂停观察' : !s.observing ? '在你桌边' :
      s.breakUntil > Date.now() ? '休息中 · 已暂停观察' :
      s.settings?.vision?.enabled ? '在你桌边 · 正在识屏' : '在你桌边 · 只计时';
  const configured = Boolean(s.hasKey && s.settings?.vision?.endpoint);
  $('connectModel').hidden = configured;
  $('presence').hidden = !configured && !s.observing;
});
$('connectModel').onclick = () => act('route', { page: 'model' });
api.onFocus(() => {if(!sourcePicker.open) $('message').focus();});
$('journal').onclick = () => act('route', { page: 'today' });
$('dismiss').onclick = () => act('hide-quick');
$('cancelRecall').onclick = () => act('cancel-recall');
$('explain').onclick = async () => {
  $('explain').disabled = true;
  await act('explain');
  $('explain').disabled = false;
};
$('send').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('message').value.trim();
  if (!text || sending || chatBusy) return;
  sending = true;
  updateSendButtons();
  $('message').value = '';
  const withFrame = $('frame').checked;
  $('frame').checked = false;
  const selected=region;
  if (selected) showRegion(null);
  if (!(await act('chat', {text, share:$('share').checked, frame:withFrame,regionId:selected?.id})) && !$('message').value) {
    $('message').value = text;
    if (withFrame) $('frame').checked = true;
  }
  sending = false;
  updateSendButtons();
  $('message').focus();
};
$('message').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    $('send').requestSubmit();
  }
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !document.querySelector('dialog[open]')) act('hide-quick');
});
void act('ready');
