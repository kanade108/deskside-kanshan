function posterDay(at) {
  const d = new Date(at);
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
}

function journalDuration(ms) {
  const minutes=Math.floor(ms/60000);
  if(minutes>=60) {
    const hours=Math.floor(minutes/60), remainder=minutes%60;
    return remainder ? [[hours,'小时'],[remainder,'分']] : [[hours,'小时']];
  }
  if(minutes) return [[minutes,'分钟']];
  if(ms>0 && ms<1000) return [['< 1','秒']];
  return ms ? [[Math.floor(ms/1000),'秒']] : [[0,'分钟']];
}

function drawDayPoster(canvas,card,title,showDetails,theme) {
  canvas.width=1080; canvas.height=1440;
  const ctx=canvas.getContext('2d');
  const palettes={
    ink:{paper:'#f8f4e8',ink:'#203e33',muted:'#5b6c5f',rule:'#c5cbb8',red:'#a74732',sun:'#d3aa86',
      hills:['#d3d6bf','#b7c3a6','#8ba387','#5f806d']},
    lake:{paper:'#f2f3f2',ink:'#203a52',muted:'#566b7b',rule:'#becbd1',red:'#a75043',sun:'#d8b1a2',
      hills:['#cbd8da','#a6bcc6','#7796a8','#4a6d83']},
    dusk:{paper:'#faf0e7',ink:'#56383d',muted:'#7c6261',rule:'#d2c2b9',red:'#a84b41',sun:'#deac87',
      hills:['#e6cdbb','#cfb2aa','#ab8a92','#805e70']},
  };
  const {paper,ink,muted,rule,red,sun,hills}=palettes[theme] || palettes.ink;
  const serif='"STZhongsong","Songti SC","SimSun",serif';
  const sans='"Microsoft YaHei","PingFang SC",sans-serif';
  const figures='Georgia,"Times New Roman",serif';
  const left=78,right=1002,width=right-left;
  const draw=(value,x,y,font,color=ink)=>{
    ctx.font=font;ctx.fillStyle=color;ctx.fillText(String(value),x,y);
    return ctx.measureText(String(value)).width;
  };
  const line=(x,y,x2,y2,color=rule,weight=1)=>{
    ctx.beginPath();ctx.strokeStyle=color;ctx.lineWidth=weight;ctx.moveTo(x,y);ctx.lineTo(x2,y2);ctx.stroke();
  };
  const duration=ms=>journalDuration(ms).map(([n,u])=>n+' '+u).join(' ');
  const time=at=>posterDay(at)!==card.day?'24:00':new Date(at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  function lines(value,font,maxWidth,count) {
    ctx.font=font;
    const graphemes=new Intl.Segmenter('zh',{granularity:'grapheme'}).segment(value.replace(/\s+/g,' ').trim());
    const result=[''];
    for(const {segment} of graphemes) {
      let i=result.length-1;
      if(ctx.measureText(result[i]+segment).width<=maxWidth) { result[i]+=segment;continue; }
      if(result.length<count) {result.push(segment);continue;}
      while(result[i] && ctx.measureText(result[i]+'…').width>maxWidth) {
        result[i]=Array.from(new Intl.Segmenter('zh',{granularity:'grapheme'}).segment(result[i]),part=>part.segment).slice(0,-1).join('');
      }
      result[i]+='…';break;
    }
    return result;
  }

  ctx.fillStyle=paper;ctx.fillRect(0,0,1080,1440);
  // Fine-grained paper and contour lines are deterministic, including when a card is reopened for export.
  let seed=18637;
  const noise=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  ctx.fillStyle=ink;ctx.globalAlpha=.055;
  for(let i=0;i<13000;i++){ctx.fillRect(noise()*1080,noise()*1440,1+noise()*1.4,1);}
  ctx.globalAlpha=1;

  ctx.fillStyle=red;ctx.fillRect(left,71,43,43);
  draw('山',left+6,104,'bold 30px '+serif,paper);
  draw('看山手帐',left+59,107,'bold 30px '+serif);
  const selectedDate=new Date(card.day+'T12:00:00');
  const dateLabel=card.day.replaceAll('-','.')+'  /  '+new Intl.DateTimeFormat('zh-CN',{weekday:'long'}).format(selectedDate);
  ctx.textAlign='right';draw(dateLabel,right,105,'24px '+sans,muted);ctx.textAlign='left';
  line(left,140,right,140,ink,2);

  const heading=lines(title || '我的时间手记','bold 65px '+serif,width,2);
  heading.forEach((part,i)=>draw(part,left-2,235+i*77,'bold 65px '+serif));
  const start=heading.length===2?369:328;
  if(card.recordedMs>0) {
    draw('工作与学习',left,start,'27px '+sans,muted);
    let x=left-4;
    for(const [number,unit] of journalDuration(card.focusMs)){
      x+=draw(number,x,start+125,'133px '+figures)+13;
      x+=draw(unit,x,start+113,'35px '+serif)+23;
    }
    line(695,start+2,695,start+131,rule,1.5);
    draw('当天共记录',737,start+10,'25px '+sans,muted);
    const totalLabel=duration(card.recordedMs);
    let size=40;
    while (size>24) {
      ctx.font='bold '+size+'px '+serif;
      if(ctx.measureText(totalLabel).width<=right-734) break;
      size--;
    }
    draw(totalLabel,734,start+69,'bold '+size+'px '+serif);
    if(card.unknownMs) draw('含未辨认 '+duration(card.unknownMs),737,start+116,'22px '+sans,muted);
  } else {
    draw('这一天没有留下活动记录。',left,start+78,'39px '+serif,muted);
  }
  const entries=showDetails ? card.details.slice(0,4) : [];
  const tasks=card.completedTasks || [];
  let bodyEnd=start+192;
  if(tasks.length) {
    line(left,bodyEnd,right,bodyEnd);
    const heading='当天打卡'+(card.completedCount>tasks.length?'  ·  最近 '+tasks.length+' / '+card.completedCount+' 项':'  ·  '+tasks.length+' 项');
    draw(heading,left,bodyEnd+55,'bold 35px '+serif);
    tasks.forEach((task,i)=>{
      const y=bodyEnd+111+i*53;
      draw(time(task.completed),left,y,'29px '+figures,muted);
      draw(lines(task.title,'bold 31px '+serif,759,1)[0],237,y,'bold 31px '+serif);
    });
    bodyEnd+=104+tasks.length*53;
  }
  if(entries.length) {
    line(left,bodyEnd,right,bodyEnd);
    draw('当天的片段',left,bodyEnd+59,'bold 35px '+serif);
    entries.forEach((r,i)=>{
      const y=bodyEnd+116+i*(tasks.length?64:99);
      draw(time(r.started)+' – '+time(r.ended),left,y,'29px '+figures,muted);
      const rowTitle=lines(r.detail || r.label,'bold 33px '+serif,tasks.length?510:682,1)[0];
      draw(rowTitle,310,y,'bold 33px '+serif);
      if(tasks.length) {
        ctx.textAlign='right';draw(duration(r.duration),right,y,'22px '+sans,muted);ctx.textAlign='left';
      } else {
        const sub=(r.detail && r.label!==r.detail ? r.label+'  ·  ' : '')+duration(r.duration);
        draw(lines(sub,'22px '+sans,682,1)[0],310,y+35,'22px '+sans,muted);
        if(i<entries.length-1) line(left,y+58,right,y+58);
      }
    });
    bodyEnd+=82+entries.length*(tasks.length?64:99);
  }

  const bottom=1382, top=Math.max(bodyEnd+35,entries.length?1000:645);
  ctx.save();ctx.beginPath();ctx.rect(left,top,width,bottom-top);ctx.clip();
  const h=bottom-top;
  const ridge=(t,j)=>.39+j*.13+.10*Math.cos(t*9.6+j*1.65)+.085*Math.sin(t*14.8+j*.85)+
    .035*Math.cos(t*26+j*4.2)+.016*Math.sin(t*69+j)+.006*Math.sin(t*192-j);
  ctx.fillStyle=sun;
  ctx.beginPath();ctx.arc(left+width*.76,top+h*.24,Math.min(36,h*.085),0,Math.PI*2);ctx.fill();
  for(let j=0;j<hills.length;j++) {
    ctx.beginPath();ctx.moveTo(left,bottom);
    for(let p=0;p<=width;p+=3)ctx.lineTo(left+p,top+h*ridge(p/width,j));
    ctx.lineTo(right,bottom);ctx.closePath();ctx.fillStyle=hills[j];ctx.fill();
    ctx.save();ctx.clip();ctx.lineWidth=.9;
    for(let k=1;k<=13;k++){
      ctx.beginPath();ctx.strokeStyle=paper;ctx.globalAlpha=.21;
      for(let p=0;p<=width;p+=3){
        const y=top+h*(ridge(p/width,j)+k*.018+.009*Math.sin(k*.4+p/119));
        if(!p)ctx.moveTo(left,y);else ctx.lineTo(left+p,y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.restore();
}

function drawGoalPoster(canvas,goal,title,showSteps,asOf=new Date(),theme='ink') {
  if (goal.kind === 'day') return drawDayPoster(canvas,goal,title,showSteps,theme);
  canvas.width=1080; canvas.height=1440;
  const palettes={
    ink:['#173c34','#506d60','#f6f2e7','#c1cebb','#8fa795','#385b4c'],
    lake:['#213d55','#52718a','#eff4ef','#bbcfd4','#87a9b4','#375b72'],
    dusk:['#552f38','#815c60','#faf0e7','#dfc6ba','#bf9792','#805c65'],
  };
  const ctx=canvas.getContext('2d'),[ink,muted,paper,far,mid,near]=palettes[theme] || palettes.ink;
  ctx.fillStyle=paper; ctx.fillRect(0,0,1080,1440);
  const sans='"Microsoft YaHei",sans-serif', serif='"Songti SC","SimSun",serif';
  const print=(value,x,y,font,color=ink)=>{ctx.fillStyle=color;ctx.font=font;ctx.fillText(value,x,y);};
  function wrap(value,width,rows) {
    const lines=[''];
    for (const char of value) {
      let i=lines.length-1;
      if(ctx.measureText(lines[i]+char).width>width) {
        if(lines.length===rows) {
          while(lines[i] && ctx.measureText(lines[i]+'…').width>width) lines[i]=lines[i].slice(0,-1);
          lines[i]+='…';break;
        }
        lines.push(char);
      } else lines[i]+=char;
    }
    return lines;
  }
  print('看山手帐   /   目标打卡',76,111,'28px '+sans);
  print(posterDay(asOf),766,111,'27px '+sans,muted);
  ctx.strokeStyle='#93a89a';ctx.beginPath();ctx.moveTo(76,146);ctx.lineTo(1004,146);ctx.stroke();
  ctx.font='bold 68px '+serif;
  const headline=wrap(title || '我的目标手记',928,2);
  headline.forEach((line,i)=>print(line,72,266+i*90,'bold 68px '+serif));
  const top=422;
  const ratio=goal.total?goal.done/goal.total:0;
  const primary=String(goal.done);
  print(primary,67,top+174,'bold '+(primary.length>4?140:176)+'px '+serif);
  print('已完成的步骤  /  共 '+goal.total+' 步',78,top+230,'32px '+sans,muted);
  print('连续打卡',680,top+34,'30px '+sans,muted);
  print(goal.streak+' 天',674,top+124,'bold 68px '+serif);
  print('累计 '+goal.days+' 个打卡日',680,top+216,'28px '+sans,muted);
  ctx.fillStyle=far;ctx.fillRect(77,706,926,12);ctx.fillStyle=ink;
  if(ratio) ctx.fillRect(77,706,926*ratio,12);
  const lines=goal.steps.filter(s=>s.completed!=null).sort((a,b)=>b.completed-a.completed).slice(0,4).map(s=>[posterDay(s.completed).slice(5),s.title]);
  if(showSteps && lines.length) {
    print('最近完成',77,805,'bold 35px '+serif);
    lines.forEach(([label,content],i)=>{
      print(label,77,871+i*68,'27px '+sans,muted);
      ctx.font='30px '+sans;
      print(wrap(content,720,1)[0],264,871+i*68,'30px '+sans);
    });
  }
  const hill=(base,depth,color,phase)=>{
    ctx.beginPath();ctx.moveTo(0,1440);
    for(let x=0;x<=1080;x+=10) {
      const y=base-depth*(0.5+0.5*Math.sin(x/180+phase))+22*Math.sin(x/84+phase);
      ctx.lineTo(x,y);
    }
    ctx.lineTo(1080,1440);ctx.closePath();ctx.fillStyle=color;ctx.fill();
  };
  hill(1240,148,far,0.8);hill(1320,135,mid,3.1);hill(1460,200,near,4.3);
  ctx.fillStyle='#ba4936';ctx.fillRect(912,1223,65,69);print('山',923,1272,'bold 43px '+serif,'#fff0d3');
}
