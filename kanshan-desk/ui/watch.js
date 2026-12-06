const el=id=>document.getElementById(id);
const action=(op,data)=>window.watch.action(op,data);
let revision=-1,windowRows=[],readVersion=0,loading=false,selecting=false,submitting=false;
function text(tag,value){const n=document.createElement(tag);n.textContent=value;return n;}
function error(e){el('notice').textContent=String(e?.message||e).replace(/^.*?Error: /,'');}
function pickerButtons(){
  const picking=el('type').value==='window' && (!el('chooseWindow').hidden || loading || selecting);
  const row=windowRows[el('windowList').value];
  el('whole').disabled=el('region').disabled=selecting || !row || row.minimized;
  el('save').disabled=submitting || picking;
  el('loadWindows').disabled=loading || selecting;
  el('cancelPick').disabled=el('windowList').disabled=selecting;
}
function visible(){
  const folder=el('type').value==='folder';
  el('windowFields').hidden=folder;
  el('folderFields').hidden=!folder;
  el('condition').placeholder=folder?'例如，出现新的 PDF 文件时':'例如，进度条显示下载完成时';
  el('condition').required=!folder;
  pickerButtons();
}
async function refresh(){
  const seq=++readVersion,v=await action('view');if(seq!==readVersion)return;
  const displayed=[...v.rows.filter(row=>row.state==='active'),...v.rows.filter(row=>row.state!=='active').slice(0,40)];
  el('rules').replaceChildren(...displayed.map(row=>{
    const node=document.createElement('article');
    node.append(text('strong',row.label+' · '+row.condition),text('p',
      ({active:'进行中',triggered:'已提醒',cancelled:'已取消'}[row.state]||'')+' · '+(v.locked&&row.state==='active'?'已暂停':row.status)+
      (row.lastChecked?' · '+new Date(row.lastChecked).toLocaleTimeString('zh-CN'):'')));
    if(row.state==='active'){
      if(row.type==='window'){
        const replace=text('button','重选窗口');replace.type='button';
        replace.onclick=async()=>{try{await action('replace',{id:row.id});await refresh();el('editor').scrollIntoView();el('loadWindows').click();}catch(e){error(e);}};
        node.append(replace);
      }
      const cancel=text('button','取消盯梢');cancel.type='button';cancel.onclick=()=>action('cancel',{id:row.id}).then(refresh).catch(error);node.append(cancel);
    }
    return node;
  }));
  if(!v.rows.length)el('rules').append(text('p','还没有盯梢。'));
  if(revision!==v.revision){
    const d=v.draft;
    el('type').value=d.type==='folder'?'folder':'window';el('condition').value=d.condition||'';
    el('type').disabled=Boolean(d.rebind);el('discardReplace').hidden=!d.rebind;
    el('save').textContent=d.rebind?'更换目标':'开始盯梢';el('formTitle').textContent=d.rebind?'重新选择目标':'新建盯梢';
    el('every').value=d.every||30;
    el('chosenWindow').textContent=v.selectedWindow?'当前目标：'+v.selectedWindow:'';el('chosenFolder').textContent=v.selectedFolder||'';
    el('chooseWindow').hidden=true;el('pickerNotice').textContent='';revision=v.revision;visible();
  }
}
el('type').onchange=visible;
el('discardReplace').onclick=()=>action('new').then(refresh).catch(error);
el('loadWindows').onclick=async()=>{
  if(loading||selecting)return;loading=true;pickerButtons();el('pickerNotice').textContent='正在查找可截取的窗口…';
  try{
    windowRows=await action('windows');
    const placeholder=text('option','请选择目标窗口');placeholder.value='';placeholder.disabled=true;
    el('windowList').replaceChildren(placeholder,...windowRows.map((w,i)=>{const opt=text('option',w.app+' · '+w.title+(w.minimized?'（已最小化）':''));opt.value=i;opt.disabled=w.minimized;return opt;}));
    el('windowList').value='';
    el('chooseWindow').hidden=false;
    el('pickerNotice').textContent=windowRows.some(w=>!w.minimized)?'':'没有可选窗口。将目标窗口恢复到桌面后，再点「选择窗口」。';
  }catch(e){el('pickerNotice').textContent=String(e.message||e).replace(/^.*?Error: /,'');}finally{loading=false;pickerButtons();}
};
el('windowList').onchange=pickerButtons;
el('cancelPick').onclick=()=>{el('chooseWindow').hidden=true;el('pickerNotice').textContent='';pickerButtons();};
for(const id of ['whole','region'])el(id).onclick=async()=>{
  const row=windowRows[el('windowList').value];if(!row || row.minimized || selecting)return;
  selecting=true;pickerButtons();el('pickerNotice').textContent=id==='region'?'正在打开目标窗口的框选画面…':'正在确认目标窗口…';
  try{const label=await action('choose-window',{handle:row.handle,pid:row.pid,born:row.born,selectedTitle:row.title,region:id==='region'});
    if(label){el('chosenWindow').textContent='当前目标：'+label;el('chooseWindow').hidden=true;}
    el('pickerNotice').textContent=label?'':'已取消框选。';
  }catch(e){el('pickerNotice').textContent=String(e.message||e).replace(/^.*?Error: /,'');}
  finally{selecting=false;pickerButtons();}
};
el('folder').onclick=async()=>{
  try{const label=await action('choose-folder');if(label)el('chosenFolder').textContent=label;}catch(e){error(e);}
};
el('editor').onsubmit=async event=>{
  event.preventDefault();if(el('save').disabled)return;submitting=true;pickerButtons();
  try{await action('create',{type:el('type').value,condition:el('condition').value,every:+el('every').value});
    el('notice').textContent='已开始盯梢。';await refresh();}catch(e){error(e);}finally{submitting=false;pickerButtons();}
};
window.watch.onChange(()=>refresh().catch(error));refresh().catch(error);
