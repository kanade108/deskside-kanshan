const get=id=>document.getElementById(id);
const stage=get('stage'),picture=get('picture'),rect=get('rect');
let anchor,region;
function point(e){
  const box=stage.getBoundingClientRect();
  return {x:Math.max(0,Math.min(1,(e.clientX-box.left)/box.width)),y:Math.max(0,Math.min(1,(e.clientY-box.top)/box.height))};
}
function setRegion(a,b){
  region={x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),w:Math.abs(a.x-b.x),h:Math.abs(a.y-b.y)};
  rect.hidden=false;
  Object.assign(rect.style,{left:region.x*100+'%',top:region.y*100+'%',width:region.w*100+'%',height:region.h*100+'%'});
  get('done').disabled=region.w*picture.naturalWidth<5 || region.h*picture.naturalHeight<5;
}
function fit(){
  if (!picture.naturalWidth) return;
  const bounds=stage.parentElement.getBoundingClientRect(), scale=Math.min(bounds.width/picture.naturalWidth,bounds.height/picture.naturalHeight);
  stage.style.width=Math.floor(picture.naturalWidth*scale)+'px'; stage.style.height=Math.floor(picture.naturalHeight*scale)+'px';
}
stage.onpointerdown=e=>{if(e.button!==0)return;anchor=point(e);stage.setPointerCapture(e.pointerId);setRegion(anchor,anchor);};
stage.onpointermove=e=>{if(anchor)setRegion(anchor,point(e));};
stage.onpointerup=e=>{if(anchor)setRegion(anchor,point(e));anchor=null;};
stage.onpointercancel=()=>{anchor=null;};
get('all').onclick=()=>setRegion({x:0,y:0},{x:1,y:1});
get('done').onclick=()=>window.selection.done(region);
get('cancel').onclick=()=>window.selection.done(null);
window.onkeydown=e=>{if(e.key==='Escape')get('cancel').click();if(e.key==='Enter' && e.target.tagName!=='BUTTON')get('done').click();};
picture.onload=fit; new ResizeObserver(fit).observe(stage.parentElement);
window.selection.source().then(s=>{get('sourceName').textContent=s.label;picture.src=s.frame;}).catch(e=>{get('tip').textContent=e.message;});
