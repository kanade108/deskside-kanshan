const {readMessageAttachment}=require('./message-attachment.cjs');
const {allowedActivity}=require('./recorder.cjs');
const {localDeskAction}=require('./desk-tools.cjs');

const day=86_400_000;
const segmenter=new Intl.Segmenter('zh-CN',{granularity:'word'});
const genericWords=new Set('之前 以前 那个 这个 怎么 什么 时候 一下 关于 刚才 记录 记得 还记得 记忆 回忆 聊过 说过 查询 上次 过去 帮我 有没有 所有 全部 哪些 当时 最近 昨天 今天 上周'.split(' '));
const taskOrigins=new Set(['reminder','receipt','plan','goal','checkin-review','checkin-clarify','task-context','appointment-clarify']);
const taskKinds=new Set(['receipt','task-status','checkin-review','task-reference','task-reminder','completion-check','task-proposal']);
const visualKinds=new Set(['observation','recall','sources','completion-check']);
const epoch=n=>Number.isSafeInteger(n) && n>=0 && Number.isFinite(new Date(n).getTime());
const norm=text=>text.normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
const privateSurface=/陪伴设置|自定义人设|人设预览|说话性格|密码管理器|隐私窗口|无痕窗口|inprivate|incognito/iu;
const encodedImage=/data:image\/|;base64,|[a-z\d+/=]{160}/iu;
const screenWording=/画面|屏幕|截[图屏]|[读识]屏|你(?:正在|刚才)?的窗口|我(?:刚才|刚)?(?:看见|瞅见|看到)你(?:的)?(?:窗口|打开|切换|刚把|在|正在)|^「[^」]+」满足了“/u;
const communityWording=/知乎|(?:^|[/.])zhihu\.com\b|看看其他答主怎么说/iu;

function legacyScreenText(value) {
  return typeof value==='string' && screenWording.test(value);
}

function communityText(value) {
  if (typeof value!=='string') return false;
  return localDeskAction(value.trim())?.action==='zhihu' ||
    /(?:查找|搜索?|打开|浏览|获取|查看|看看?|找个|帮我找).{0,8}知乎|知乎(?:的)?(?:热榜|搜索|讨论示例|收藏夹)|知乎上有人问|看看其他答主怎么说|https?:\/\/(?:[\w-]+\.)?zhihu\.com\b/iu.test(value);
}

function criteria(options) {
  const {query='',from,to,now=Date.now(),observationSince=0,personaChangedAt=0,personaBoundaryId=0}=options;
  if (typeof query!=='string' || query.length>160 || !epoch(now) || !(epoch(observationSince) || observationSince===Number.MAX_SAFE_INTEGER) ||
      !epoch(personaChangedAt) || !Number.isSafeInteger(personaBoundaryId) || personaBoundaryId<0) return null;
  if (['timerOnly','includeTasks'].some(key=>options[key]!=null && typeof options[key]!=='boolean')) return null;
  const hasRange=from!=null || to!=null;
  if (hasRange && (!epoch(from) || !epoch(to) || from>=to || from>now || to-from>366*day)) return null;
  const phrase=query.normalize('NFKC').toLowerCase().trim();
  const segments=[...segmenter.segment(phrase)].filter(w=>w.isWordLike && !genericWords.has(w.segment));
  const compact=segments.length && /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,70}$/u.test(phrase) && !genericWords.has(phrase);
  const words=[...new Set([...(compact?[phrase]:[]),...segments.filter(w=>w.segment.length>=2 || phrase===w.segment)
    .map(w=>w.segment)])].slice(0,6);
  if ((!hasRange || query.trim()) && !words.length) return null;
  if (options.allowedTaskId!=null && !(Number.isSafeInteger(options.allowedTaskId) && options.allowedTaskId>0)) return null;
  if (options.blockedApps!=null && (!Array.isArray(options.blockedApps) || options.blockedApps.some(app=>typeof app!=='string'))) return null;
  return {words,phrase:compact?phrase:null,from:hasRange?from:0,to:Math.min(to??now+1,now+1),observationSince,personaChangedAt,personaBoundaryId,
    blocked:new Set((options.blockedApps || []).map(app=>app.toLowerCase().replace(/\.exe$/u,'')))};
}

function matches(column,words,join=' OR ') {
  return words.length?' AND ('+words.map(()=>'instr(lower('+column+'),?)>0').join(join)+')':'';
}

// Try the literal topic first, then all terms, then related partial matches.
// Each pass can stop as soon as the caller has enough results in time-index
// order, without sorting all matches across years of conversations.
function* rankedRows(db,select,column,order,params,scope,limit='') {
  const {words,phrase}=scope;
  const groups=[];
  const parts=words.filter(w=>w!==phrase);
  if (phrase) groups.push([[phrase],' OR ']);
  if (parts.length>1) groups.push([parts,' AND ']);
  if (parts.length || !phrase) groups.push([parts,' OR ']);
  for (const [group,join] of groups) {
    const sql=select+matches(column,group,join)+' ORDER BY '+order+limit;
    yield* db.prepare(sql).iterate(...params,...group);
  }
}

function snippet(text,words) {
  const clean=text.replace(/\s+/gu,' ').trim();
  if (clean.length<=320) return clean;
  const lower=clean.toLowerCase();
  const hit=words.map(word=>lower.indexOf(word)).filter(i=>i>=0).sort((a,b)=>a-b)[0]??0;
  const start=Math.min(Math.max(0,hit-64),clean.length-316);
  return (start?'…':'')+clean.slice(start,start+316)+(start+316<clean.length?'…':'');
}

function taskPrivacy(db,options) {
  if (options.includeTasks) return {allowed:null,hidden:()=>false};
  const tasks=db.prepare('SELECT id,title,created FROM todo').all();
  const allowed=tasks.find(task=>task.id===options.allowedTaskId);
  const titles=tasks.filter(task=>task.id!==allowed?.id).map(task=>task.title);
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='long_goal'").get())
    titles.push(...db.prepare('SELECT title FROM long_goal WHERE removed=0').all().map(goal=>goal.title));
  const hiddenTitles=titles.filter(Boolean).map(norm);
  return {allowed,hidden:text=>{
    const normalized=norm(text);
    return hiddenTitles.some(title=>normalized.includes(title));
  }};
}

function textAllowed(text,privacy) {
  return typeof text==='string' && text.trim() && !encodedImage.test(text) && !privacy.hidden(text);
}

function historyEvents(db,options,scope,privacy) {
  const {words,from,to,personaBoundaryId,personaChangedAt,observationSince}=scope;
  const result=[];
  const previous=db.prepare("SELECT role,content,origin FROM chat WHERE id<? AND (role='user' OR coalesce(origin,'chat') NOT IN ('reminder','plan','companion','observation')) ORDER BY id DESC LIMIT 1");
  const next=db.prepare("SELECT role,NOT EXISTS(SELECT 1 FROM journal_chat j WHERE j.id=c.id) AS community FROM chat c WHERE id>? AND (role='user' OR coalesce(origin,'chat') NOT IN ('reminder','plan','companion','observation')) ORDER BY id LIMIT 1");
  const sql="SELECT id,role,sent_at AS at,origin,content,proposal FROM journal_chat WHERE origin IS NOT 'community-request' AND id>? AND sent_at>=? AND sent_at<?";
  const params=[personaBoundaryId,Math.max(from,personaChangedAt?personaChangedAt+1:0),to];
  for (const row of rankedRows(db,sql,'content','sent_at DESC,id DESC',params,scope)) {
    if (result.some(entry=>entry.id===row.id)) continue;
    if (!['user','assistant'].includes(row.role) || !textAllowed(row.content,privacy) || communityText(row.content)) continue;
    const isUser=row.role==='user';
    const origin=row.origin || (isUser?'user':'legacy-assistant');
    const card=readMessageAttachment(row.proposal);
    if (row.proposal && !card) continue;
    if (isUser) {
      // Old versions recorded the user's ordinary-looking question immediately
      // before the resulting private or public community card.
      const reply=next.get(row.id);
      if (reply?.role==='assistant' && reply.community) continue;
    } else if (origin==='chat' || origin==='legacy-assistant') {
      const turn=previous.get(row.id);
      if (turn?.role==='user' && (turn.origin==='community-request' || communityText(turn.content))) continue;
    }
    const visual=visualKinds.has(card?.kind) || card?.observedAt || card?.imageKey || ['observation','watch-window'].includes(origin) ||
      (!isUser && origin!=='watch-folder' && legacyScreenText(row.content));
    if (visual) {
      const floor=Math.max(observationSince,personaChangedAt?personaChangedAt+1:0);
      if (options.timerOnly || row.at<floor || privateSurface.test(row.content) || scope.blocked.size) continue;
      if (card?.sources?.some(s=>s.at<floor) || (card?.observedAt && card.observedAt<floor)) continue;
      if (card?.kind==='recall' && floor && !card.sources?.length) continue;
    }
    const ref=card?.taskRef || card;
    const taskId=ref?.taskId || ref?.id || (card?.kind==='receipt'?card.receipt:null);
    const taskEvent=taskOrigins.has(origin) && !(origin==='receipt' && card?.kind==='codex');
    if (!options.includeTasks && (taskEvent || taskKinds.has(card?.kind) || taskId)) {
      // A goal brief or receipt paragraph can name several steps. Rebuild a
      // single-task reference from the allowed ID and its original identity.
      const own=privacy.allowed;
      if (!own || own.id!==taskId || own.title!==ref.title || own.created>row.at ||
          (ref.created!=null && own.created!==ref.created)) continue;
      const label=card.kind==='task-status'?(card.done?'当时已勾选':'当时未勾选'):
        card.kind==='checkin-review'?'曾请求确认打卡':origin==='reminder'?'曾收到提醒':'曾提到这项待办';
      result.push({id:row.id,origin,role:row.role,at:row.at,text:label+' · '+own.title,taskId});
    } else {
      result.push({id:row.id,origin,role:row.role,at:row.at,text:snippet(row.content,words),...(taskId && {taskId})});
    }
    if (result.length===12) break;
  }
  return result.sort((a,b)=>a.at-b.at || a.id-b.id);
}

function observations(timeline,options,scope,privacy) {
  const {db}=timeline;
  const {words,to,blocked}=scope;
  const from=Math.max(scope.from,scope.personaChangedAt?scope.personaChangedAt+1:0);
  if (from>=to) return [];
  const result=[];
  function append(rows,origin) {
    const retained=new Set();
    for (const row of rows) {
      const key=row.at+' '+row.text;
      if (retained.has(key)) continue;
      if (!textAllowed(row.text,privacy) || communityWording.test(row.text) || privateSurface.test(row.text)) continue;
      if (row.app!=null && (!allowedActivity(row.app,row.title,blocked) || communityWording.test(row.title) ||
          (blocked.size && (!row.app || row.app==='桌面画面')))) continue;
      if (origin==='timer') {
        // Older recordings sometimes used a visual activity label as the app.
        // Only a process-shaped value may be described as foreground time.
        if (!/^(?:[a-z][a-z\d._-]{0,68}|[\p{L}\d][\p{L}\d ._()-]{0,68}\.exe)$/iu.test(row.app)) continue;
        const at=Math.max(row.at,from),durationMs=Math.min(row.ended,to)-at;
        if (durationMs<=0) continue;
        result.push({at,origin,text:row.app,durationMs});
      } else result.push({at:row.at,origin,text:snippet(row.text,words)});
      retained.add(key);
      if (retained.size===8) break;
    }
  }
  const process="coalesce(nullif(capture_app,''),app)";
  const local="SELECT started AS at,ended,"+process+" AS app,title,"+process+" AS text FROM activity ";
  const inRange=local+"WHERE source='local' AND started>=? AND started<?"+matches(process,words)+' ORDER BY started DESC,id DESC';
  append(db.prepare(inRange).iterate(from,to,...words),'timer');
  if (from>0) {
    const overlap=local+"INDEXED BY activity_end WHERE source='local' AND ended>? AND started<?"+
      matches(process,words)+' ORDER BY ended DESC,id DESC';
    append(db.prepare(overlap).iterate(from,from,...words),'timer');
  }
  const screenFrom=Math.max(from,scope.observationSince);
  if (!options.timerOnly && screenFrom<to) {
    const notes="SELECT o.at,o.detail AS text,coalesce(nullif(a.capture_app,''),a.app) AS app,a.title "+
      "FROM activity_observation o JOIN activity a ON a.id=o.activity_id WHERE o.origin IN ('live','archive') "+
      "AND o.detail<>'' AND o.at>=? AND o.at<?";
    append(rankedRows(db,notes,'o.detail','o.at DESC,o.activity_id DESC',[screenFrom,to],scope),'screen');
    // Older databases can have an activity-level caption but no per-frame note.
    const legacy="SELECT started AS at,summary AS text,coalesce(nullif(capture_app,''),app) AS app,title FROM activity a "+
      "WHERE source='vision' AND summary<>'' AND started>=? AND started<? "+
      "AND NOT EXISTS (SELECT 1 FROM activity_observation WHERE activity_id=a.id AND origin IN ('live','archive'))";
    append(rankedRows(db,legacy,'summary','started DESC,id DESC',[screenFrom,to],scope),'screen');
    const archive=options.visualMemory?.db;
    // The archive has no app identity. An exclusion list requires verified
    // provenance; matched per-frame notes above already provide that route.
    if (archive && archive.isOpen!==false && !blocked.size) {
      const indexed="SELECT at,summary AS text FROM visual_frame WHERE indexed=1 AND summary<>'' AND at>=? AND at<?";
      append(rankedRows(archive,indexed,'summary','at DESC,id DESC',[screenFrom,to],scope,' LIMIT 40'),'screen');
    }
  }
  const seen=new Set();
  const weight=row=>{
    const text=row.text.toLowerCase();
    return words.reduce((score,word)=>score+(text.includes(word)?1:0),scope.phrase && text.includes(scope.phrase)?words.length:0);
  };
  return result.sort((a,b)=>weight(b)-weight(a) || b.at-a.at).filter(row=>{
    const key=row.origin+' '+row.text+(row.origin==='timer'?' '+row.at:'');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0,8).sort((a,b)=>a.at-b.at);
}

function readCompanionMemory(timeline,options={}) {
  const scope=options && criteria(options);
  if (!scope) return {events:[],observations:[]};
  if (scope.personaBoundaryId && !scope.personaChangedAt) {
    const prior=timeline.db.prepare('SELECT sent_at FROM chat WHERE id=?').get(scope.personaBoundaryId);
    // Legacy persona changes may only have a chat ID. Without its timestamp,
    // a screenshot cannot be assigned to the active persona.
    scope.observationSince=Math.max(scope.observationSince,epoch(prior?.sent_at)?prior.sent_at+1:scope.to);
  }
  const privacy=taskPrivacy(timeline.db,options);
  return {events:historyEvents(timeline.db,options,scope,privacy),observations:observations(timeline,options,scope,privacy)};
}

module.exports={readCompanionMemory,legacyScreenText,communityText};
