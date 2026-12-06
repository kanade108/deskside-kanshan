const {localDay,dayRange}=require('./calendar.cjs');

const offsets={前天:-2,昨天:-1,昨日:-1,今天:0,今日:0,明天:1,明日:1,后天:2,大后天:3};
const number='(?:\\d{1,2}|[一二两三四五六七八九十]{1,3})';
const dateToken=new RegExp('(?:今年|去年|明年|\\d{4}年)?'+number+'月'+number+'[日号]?|(?:\\d{4}[-./])?\\d{1,2}[-./]\\d{1,2}|大后天|前天|昨天|昨日|今天|今日|明天|明日|后天|(?:上|下|这|本)?(?:星期|周|礼拜)[一二三四五六日天]','gu');
const weekToken=/(?:本|这|上|下)(?:一|个)?(?:周|星期|礼拜)(?![一二三四五六日天])/gu;
const entry='(?:日程(?:安排)?|行程(?:安排)?|工作安排|计划安排|安排|待办(?:事项|任务)?|任务|事项|计划|提醒(?:事项)?|要做的事(?:情)?)';
const listQuery=new RegExp('^(?:(?:有|都有|都有哪些|有哪些|有没有|有些什么|有啥|有什么|还有什么|还有哪些|都有什么|都有什么样的|有几项|有多少项)'+entry+
  '|都?有(?:什么|啥|哪些)(?:事|事情)(?:要做|要办|要忙)?|(?:都|还|都还)?(?:需要|要|得|应该)(?:做|干|办|忙)(?:些)?(?:什么|啥|哪些事|哪些任务)|(?:都|还)?(?:要|得)?干嘛'+
  '|(?:都|该|还)?做什么|(?:要|得|需要)完成哪些(?:任务|待办|事项)|'+entry+'(?:清单|列表|是什么|有哪些|有什么|呢|是什么样的|都有些什么|有哪几项|都有哪些|有吗)?'+
  '|安排了(?:什么|啥|哪些事|哪些任务)|原来(?:有|安排了)(?:什么|啥)(?:事|事情)?|有什么要(?:做|办)的(?:事|事情)?|有什么事(?:情)?吗?)$','u');
const openQuery=new RegExp('^(?:还有(?:哪些|多少|几项|什么)'+entry+'(?:没(?:完成|做完|勾选|打卡))?|(?:还有|有|都有哪些|有哪些)?(?:哪些|什么|几项)?(?:未完成|未勾选|还没完成|还没做完|没做完|没勾选)(?:的)?'+entry+
  '|(?:还有|有)?哪些'+entry+'(?:还)?(?:没完成|没做完|没勾选|没打卡)|还有(?:什么|啥)(?:事|事情)?(?:没做|没做完|要做)|(?:还)?剩(?:下)?(?:什么|哪些|几项)(?:事|事情|任务|待办))$','u');
const checkedQuery=/^(?:都|已经|实际)?(?:完成|做完|打卡|勾选|勾上|勾掉)(?:过|了)?(?:什么|哪些|哪几项|多少项|几项)(?:事|事情|任务|待办|事项)?$/u;
const checkedDue=/^(?:(?:有|都)?哪些(?:任务|事项|待办)|(?:待办|任务|事项)(?:里|中)?(?:都有|有|都)?哪些)(?:已经|已)?(?:勾选|勾上|完成|打卡)了?$|^(?:已经|已)(?:完成|勾选)的(?:待办|任务|事项)有哪些$/u;

function requestType(remainder) {
  const text=remainder.replace(/^[，,]/u,'')
    .replace(/^(?:对了|那么|那天|那|顺便)[，,]?/u,'')
    .replace(/^(?:请问|麻烦你|麻烦|请|可以|能不能)?(?:帮我|给我)?(?:看一眼|看一下|看看|看下|查看|查查|查一下|列一下|列出|告诉我)?/u,'')
    .replace(/^(?:我(?:手帐|手账|日历)(?:里|上)(?:的)?|(?:手帐|手账|日历)(?:里|上)(?:的)?|我(?:自己)?(?:的)?|的)/u,'')
    .replace(/^[，,的]/u,'').replace(/(?:来着|呀|啊|呢|吗|吧|[，,。.!！?？])+$/u,'');
  if (checkedQuery.test(text)) return 'checked';
  if (checkedDue.test(text)) return 'scheduled-checked';
  if (openQuery.test(text)) return 'open';
  // “我明天有安排” is a statement. Preserve the distinction from “有安排吗”.
  if (/^(?:都)?有(?:日程|安排|计划|提醒|待办|行程|任务)$/u.test(text) && !/[?？吗]/u.test(remainder)) return null;
  return listQuery.test(text)?'schedule':null;
}

const listAll=/^(?:(?:手帐|手账)(?:里|上)(?:的)?|我(?:手帐里|手账里)?的?)?(?:全部|所有)?(?:待办(?:事项|任务)?|待办清单)(?:里)?(?:有些什么|有哪些|都有些什么|都有哪些|是什么|有什么|还有哪些|有几项)?$/u;
const openList=/^(?:我(?:的)?|(?:手帐|手账)(?:里|上))?(?:还有哪些|有哪些|有什么|有多少|还剩什么|还剩哪些|还有什么|有哪几项)(?:未完成的|没完成的|没勾选的)?待办(?:事项|任务)?$/u;
const unsetList=/^(?:我(?:的)?|(?:手帐|手账)(?:里|上))?(?:还有哪些|有哪些|还有什么|有什么|有几项|还有几项)?(?:待安排|未安排|未定时|未定日期|没定时间|还没安排时间|还没定时间)(?:的)?(?:待办(?:事项|任务)?|事|事项|事情|任务)(?:有哪些|有些什么|有哪些事)?$/u;

function askingVisibility(text) {
  const object=/(?:我的?|手[帐账](?:里的?)?)?(?:待办(?:清单|事项)?|手[帐账]|日程|安排)/u;
  const access=/看(?:得|不)?[见到]|读(?:取|到)|查(?:不?到|看)|访问/u;
  return object.test(text) && access.test(text) && !text.replace(object,'').replace(access,'')
    .replace(/为什么|怎么|难道|是不是|是否|好像|还是|总是|又|一直|能不能|能否|可以|不能|能|我的|我|您|你|了|[，,]/gu,'');
}

function generalRequest(text) {
  const clean=text.replace(/(?:来着|呀|啊|呢|吗|吧|[，,。.!！?？])+$/u,'')
    .replace(/^(?:请问|麻烦你|麻烦|请)/u,'')
    .replace(/^(?:您|你)?(?:可以|能不能)?(?:帮我|给我)?(?:看看|看一下|看下|查看(?:一下)?|查一下|列出|列一下|告诉我)/u,'');
  if (askingVisibility(clean)) return 'visibility';
  if (/^(?:我|我手[账帐]里|手[账帐]里)?(?:是否有|有没有|有(?:没有)?)(?:待办(?:事项)?|安排|日程|任务)$/u.test(clean) &&
      /[?？吗]|是否|有没有/u.test(text)) return 'exists';
  if (/^(?:(?:我|手[帐账](?:里的?)?|待办(?:清单)?(?:里的?)?|接下来))?(?:的)?(?:下一(?:个|项|件)|下一个要做的)(?:待办|任务|安排|事|事项)?(?:是(?:什么|哪一项|哪件事)|该做什么|要做什么)?$/u.test(clean) ||
      /^(?:我)?(?:接下来|下一步|下一项)(?:我)?(?:应该|需要|可以|得|要|该)?(?:先)?(?:做|干|办)(?:什么|哪一项|哪件事|哪个任务)$/u.test(clean)) return 'next';
  if (unsetList.test(clean)) return 'undated';
  if (openList.test(clean) || (listAll.test(clean) && (clean!==text || /我|手帐|手账|清单|全部|所有|哪些|什么|几项/u.test(clean)))) return 'all';
  return null;
}

// In a longer sentence, require both a calendar subject and a read intent.
// Consume only scheduling vocabulary. A specific name, another person's
// calendar, an unsupported time, or an edit instruction cannot become a
// broader query simply because a model classified it as one.
const readWords=('能不能 麻烦你 可以 请问 请 帮我 替我 给我 我想知道 我想了解 想知道 想看看 告诉我 给我说说 帮忙 翻一下 翻翻 打开 查看 看一下 看看 读一下 查一下 查查 列出来 列一下 理一理 捋一捋 统计一下 数一数 总共 一共 目前 现在 眼下 手头 手边 手上 手帐 手账 日历 日程 事项 事情 任务 待办 安排 清单 上面 里面 这份 这一项 这里 自己 我们 我的 我 那个 那个要办的 那些 的 在 里 上 关于 是 还剩 剩下 还有 还 都 有 要办 要做 要处理 等着处理 等着做 什么 哪些 几件 几项 多少 个 数量 哪一件 哪一项 哪个 哪件 哪项 先做 最先 最紧急 下一件 下一项 接下来 第一个 先做哪件 先 需要 应该 做 办 处理 完成 什么时候 何时 几时 几点 截止 到期 提交 交 交付 到底 具体 吗 呢 呗 啊 呀 吧 一下 一遍 ').trim().split(/\s+/u).sort((a,b)=>b.length-a.length);
const vocabulary=new RegExp(readWords.join('|'),'gu');
function onlyReadWords(text) {
  return !text.replace(vocabulary,'').replace(/[，,。.!！?？:：、]/gu,'');
}
function composedRequest(text) {
  if (!onlyReadWords(text) || !/待办|手[账帐]|日历|日程|清单|安排|(?:手头|手边|手上).*(?:事|要做|要办)/u.test(text)) return null;
  if (!/哪些|什么|多少|几[件项]|查看|翻|列|查|统计|数一数|先做|下一[项件]|最紧急|哪个|哪[件项]/u.test(text)) return null;
  if (/先做|下一[项件]|最紧急|哪[一件项]+.*先/u.test(text)) return 'next';
  return /多少|几[项件]|总共|数量/u.test(text)?'exists':'all';
}

const clock=at=>new Date(at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const dayLabel=at=>new Date(at).toLocaleDateString('zh-CN',{year:'numeric',month:'long',day:'numeric'});
const rowLimit=12;
function listOpen(timeline,mode) {
  if (mode==='visibility' || mode==='exists') {
    const row=timeline.db.prepare('SELECT COUNT(*) AS count,COUNT(due) AS scheduled FROM todo WHERE completed IS NULL').get();
    const lead=mode==='visibility'?'能，我可以查这份手帐里的待办。':'';
    return {day:null,reply:lead+(row.count?'整份手帐目前有 '+row.count+' 项待勾选，'+row.scheduled+' 项排了时间，'+(row.count-row.scheduled)+' 项待安排。':'目前没有待勾选的事项。')};
  }
  const select='SELECT title,due,reported_done_at AS reported,COUNT(*) OVER() AS total FROM todo WHERE completed IS NULL AND ';
  const undated=timeline.db.prepare(select+'due IS NULL ORDER BY created,id LIMIT ?').all(rowLimit);
  const dated=mode==='all'?timeline.db.prepare(select+'due IS NOT NULL ORDER BY due,id LIMIT ?').all(rowLimit):[];
  const total=(dated[0]?.total || 0)+(undated[0]?.total || 0);
  if (!total) return {day:null,reply:mode==='undated'?'手帐里没有待安排时间的事项。':'手帐里没有待勾选的事项。'};
  const reserve=Math.min(undated.length,Math.max(3,rowLimit-dated.length));
  const visible=[...dated.slice(0,rowLimit-reserve),...undated.slice(0,reserve)];
  const lines=[mode==='undated'?'有 '+total+' 项待安排时间。':'手帐里有 '+total+' 项待勾选。'];
  let previous;
  for (const row of visible) {
    const group=row.due==null?'待安排时间':dayLabel(row.due);
    if (group!==previous && !(mode==='undated' && !previous)) lines.push(group);
    lines.push((row.due==null?'':clock(row.due)+'　')+row.title+(row.reported!=null?'（你说已完成，待勾选）':''));
    previous=group;
  }
  if (visible.length<total) lines.push('这里只列出 '+visible.length+' 项，另有 '+(total-visible.length)+' 项。');
  return {day:null,reply:lines.join('\n')};
}

function nextItem(timeline,now,period) {
  const where=period?' AND due>=? AND due<?':'';
  const params=period?[period.from,period.to]:[];
  const row=timeline.db.prepare('SELECT title,due FROM todo WHERE completed IS NULL AND reported_done_at IS NULL'+where+
    ' ORDER BY due IS NULL,due,created,id LIMIT 1').get(...params);
  const when=period?period.label+'的手帐':'手帐';
  if (row) {
    const clockText=row.due==null?'还没定时间':(row.due<now?'原定于':'定于')+dayLabel(row.due)+' '+clock(row.due);
    return {day:period?.day??null,reply:when+'里下一项是「'+row.title+'」，'+clockText+'。'};
  }
  const reported=timeline.db.prepare('SELECT 1 FROM todo WHERE completed IS NULL AND reported_done_at IS NOT NULL'+where+' LIMIT 1').get(...params);
  return {day:period?.day??null,reply:when+(reported?'里还没勾选的事项，你都已经说做完了。':'里没有待推进的事项。')};
}

function numeral(token) {
  if (/^\d+$/u.test(token)) return Number(token);
  const digits='零一二三四五六七八九',han=token.replace('两','二');
  if (han.length===1 && han!=='十') return digits.indexOf(han);
  if (!/^[一二三]?十[一二三四五六七八九]?$/u.test(han)) return NaN;
  const [ten,one]=han.split('十');
  return (ten?digits.indexOf(ten):1)*10+(one?digits.indexOf(one):0);
}

function iso(date) {
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
}

function resolveDay(token,now,past) {
  const today=new Date(now),year=today.getFullYear();
  if (Object.hasOwn(offsets,token)) {
    today.setDate(today.getDate()+offsets[token]);
    return iso(today);
  }
  const weekday=/^(上|下|这|本)?(?:周|星期|礼拜)([一二三四五六日天])$/u.exec(token);
  if (weekday) {
    const target='一二三四五六日'.indexOf(weekday[2].replace('天','日'));
    let delta=target-(today.getDay()+6)%7;
    if (weekday[1]==='上') delta-=7;
    if (weekday[1]==='下') delta+=7;
    if (!weekday[1] && !past && delta<0) delta+=7;
    if (!weekday[1] && past && delta>0) delta-=7;
    today.setDate(today.getDate()+delta);
    return iso(today);
  }
  const fields=/^(?:(今年|去年|明年)|(\d{4})[年./-])?([\d一二两三四五六七八九十]+)[月./-]([\d一二两三四五六七八九十]+)[日号]?$/u.exec(token);
  if (!fields) return null;
  const month=numeral(fields[3]),day=numeral(fields[4]);
  let y=fields[2]?Number(fields[2]):year+({去年:-1,明年:1}[fields[1]] || 0);
  const explicit=Boolean(fields[1] || fields[2]);
  // A leap day may be eight years from its next occurrence across a century.
  for (let i=0;i<=(explicit?0:8);i++,y+=past?-1:1) {
    if (!(y>=1000 && y<=9999 && month>=1 && month<=12 && day>=1 && day<=31)) return null;
    const candidate=new Date(y,month-1,day,12);
    if (candidate.getMonth()!==month-1 || candidate.getDate()!==day) continue;
    if (explicit || (past?iso(candidate)<=iso(today):iso(candidate)>=iso(today))) return iso(candidate);
  }
  return null;
}

function listPeriod(timeline,{from,to,day,label:date},type) {
  if (type==='exists' || type==='visibility') {
    const counts=timeline.db.prepare('SELECT COUNT(*) AS count,COUNT(completed) AS checked FROM todo WHERE due>=? AND due<?').get(from,to);
    return {day,reply:(type==='visibility'?'可以查。':'')+date+'的手帐'+(counts.count?'有 '+counts.count+' 项安排，其中 '+counts.checked+' 项已勾选。':'没有排定的事项。')};
  }
  // Work on a draft has no corresponding todo. Checked items have a real
  // completion time, which can fall on a different day than their due date.
  const key=type==='checked'?'completed':'due';
  const range=key+'>=? AND '+key+'<?';
  const rows=timeline.db.prepare('SELECT title,due,completed,reported_done_at AS reported,COUNT(*) OVER() AS total FROM todo WHERE '+range+
    (type==='open'?' AND completed IS NULL':type==='scheduled-checked'?' AND completed IS NOT NULL':'')+
    ' ORDER BY '+key+',id LIMIT ?').all(from,to,rowLimit);
  if (!rows.length) {
    let message=type==='checked'?'没有打卡记录。':'还没有排定的日程。';
    if ((type==='open' || type==='scheduled-checked') && timeline.db.prepare('SELECT 1 FROM todo WHERE due>=? AND due<? LIMIT 1').get(from,to))
      message=type==='open'?'排定的事项都已勾选。':'排定的事项里，还没有已勾选的。';
    return {day,reply:date+'的手帐'+message};
  }
  const count=rows[0].total;
  const head=type==='checked'?'确认打卡了 '+count+' 项。':type==='open'?'有 '+count+' 项待勾选。':
    type==='scheduled-checked'?'排定的事项中，已有 '+count+' 项勾选。':'排了 '+count+' 项。';
  const lines=rows.map(row=>{
    if (type==='checked') return (day?'':dayLabel(row.completed)+' ')+clock(row.completed)+'　'+row.title;
    const label=row.completed!=null?'已勾选':row.reported!=null?'你说已完成，待勾选':'待勾选';
    return (day?'':dayLabel(row.due)+' ')+clock(row.due)+'　'+row.title+'（'+label+'）';
  });
  if (count>rows.length) lines.push('另有 '+(count-rows.length)+' 项，可在当日手帐查看。');
  return {day,reply:date+'的手帐'+head+'\n'+lines.join('\n')};
}

function calendarPeriod(token,week,now,type,text) {
  if (!week) {
    const day=resolveDay(token,now,type==='checked' || /原来|当时/u.test(text));
    if (!day) return null;
    const [from,to]=dayRange(day);
    return {day,from,to,label:dayLabel(from)};
  }
  const first=new Date(now);
  const offset=week.startsWith('下')?7:week.startsWith('上')?-7:0;
  first.setDate(first.getDate()-(first.getDay()+6)%7+offset);
  const [from]=localDay(first);
  first.setDate(first.getDate()+6);
  const [,to]=localDay(first);
  return {day:null,from,to,label:week+'（'+dayLabel(from)+'至'+dayLabel(to-1)+'）'};
}

const refused=/(?:不用|不要|别|不必|禁止|不需要)(?:再|去|替我|帮我|你|擅自)*(?:查|看|读|列|打开)|(?:其他人|同事|朋友|老板|小明|别人|家人|他|她)的(?:日程|任务|待办|安排)|[「」『』“”"]|(?:转述|举例|比如|例如|假如|假设|如果|听说|原话)|(?:增加|删除|新建|新增|设置|设个|添加|创建|修改|改成|清空|清除|取消)(?:一项|一个|我的|这一项|所有)?(?:待办|任务|提醒|安排|日程)|(?:帮我|替我)?安排(?:一下)?(?:今天|明天|后天)/u;
function lookup(timeline,input,now,soft) {
  if (typeof input!=='string' || input.length>250 || !Number.isFinite(new Date(now).getTime())) return null;
  let text=input.normalize('NFKC').replace(/\s+/gu,'').trim();
  if (refused.test(text)) return null;
  if (soft) {
    // Discourse and read verbs can vary while the user's date and subject stay
    // intact. Unknown names, time restrictions and action verbs stay in place.
    text=text.replace(/^(?:我有点记不清了?|我记不太清了?|我忘(?:了|记了)|我想确认一下|我想知道|我想问一下|能不能麻烦你)[，,。:：]?/u,'')
      .replace(/(?:能不能|可以|能否)?(?:麻烦你|请你|帮我|替我)?(?:捋一捋|盘点一下|翻一翻|过一遍|梳理一下|回顾一下|核对一下|查一眼|报一下|数一数|念一下|说说)/u,'查看')
      .replace(/(?:现在|目前|眼下)(?=手[帐账]|我|还有|有|待办)/u,'')
      .replace(/(?:顺便|麻烦)?(?:告诉我|跟我说一下|给我说一下)(?:可以吗|好吗)?[。？?]?$/u,'');
  }
  const dates=[...text.matchAll(dateToken)],weeks=[...text.matchAll(weekToken)];
  if (dates.length+weeks.length>1) return null;
  const token=dates[0]?.[0] || weeks[0]?.[0];
  const rest=token?text.replace(token,''):text;
  const general=generalRequest(rest) || (soft?composedRequest(rest):null);
  if (!token) {
    if (general==='next') return nextItem(timeline,now);
    return general?listOpen(timeline,general):null;
  }
  const type=['exists','visibility'].includes(general)?general:requestType(rest) ||
    (general==='next'?'next':general==='all'?'schedule':null);
  if (!type) return null;
  const period=calendarPeriod(token,weeks[0]?.[0],now,type,text);
  if (!period) return {day:null,reply:'「'+token+'」不是有效的日历日期。你想查哪一天的安排？'};
  return type==='next'?nextItem(timeline,now,period):listPeriod(timeline,period,type);
}

function queryDayAgenda(timeline,input,now=Date.now()) {
  return lookup(timeline,input,now,false);
}

function readRequestedAgenda(timeline,{text,now=Date.now(),scope}={}) {
  // Model-supplied date, keywords or scope cannot authorize a different list.
  let data=lookup(timeline,text,now,true);
  const topic=typeof scope?.topic==='string'?scope.topic.normalize('NFKC').trim():'';
  if (!data && typeof text==='string' && text.length<=250 && topic.length>=2 && topic.length<=45 &&
      /^[\p{L}\p{N}_ -]+$/u.test(topic) && !onlyReadWords(topic)) {
    const raw=text.normalize('NFKC').replace(/\s+/gu,'');
    const key=topic.replace(/\s+/gu,'');
    const rest=raw.replace(key,'');
    if (!refused.test(raw) && raw.includes(key) && onlyReadWords(rest) &&
        /我|手[帐账]|日程|待办|清单/u.test(rest) && /什么时候|何时|几点|到期|截止|看|查|哪些|吗|[?？]/u.test(rest)) {
      const rows=timeline.db.prepare('SELECT title,due,completed,reported_done_at AS reported,COUNT(*) OVER() AS total FROM todo '+
        "WHERE instr(lower(replace(title,' ','')),lower(?))>0 ORDER BY completed IS NOT NULL,due IS NULL,due,id LIMIT 6").all(key);
      const lines=rows.map(r=>(r.due==null?'待安排时间':dayLabel(r.due)+' '+clock(r.due))+'　'+r.title+'（'+
        (r.completed!=null?'已勾选':r.reported!=null?'你说已完成，待勾选':'待勾选')+'）');
      if (rows[0]?.total>rows.length) lines.push('另有 '+(rows[0].total-rows.length)+' 项同名或相关待办。');
      data={day:null,reply:lines.length?'手帐中与「'+topic+'」相符的事项\n'+lines.join('\n'):'手帐中没有找到名称含「'+topic+'」的事项。'};
    }
  }
  return data?{status:'ok',...data}:{status:'not-requested',reply:'你想查哪一天的日程，还是看当前待办？'};
}

module.exports={queryDayAgenda,readRequestedAgenda};
