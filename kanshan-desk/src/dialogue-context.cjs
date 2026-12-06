const {claimsAssistantCheckin} = require('./checkin-claims.cjs');
const {communityText,legacyScreenText} = require('./companion-memory.cjs');
const journalOrigins=new Set(['plan','companion','reminder','observation','receipt','task-context','appointment-clarify','checkin-review','checkin-clarify','goal']);
const localContextAreas=new Set(['observation','journal','conversation']);

function loadedAreas(context) {
  return new Set([...(context?.loadedAreas || []),context?.area].filter(Boolean));
}

function beforePersona(row,boundary,changedAt) {
  if (!boundary && !changedAt) return false;
  if (Number.isSafeInteger(row.id) && Number.isSafeInteger(boundary)) return row.id<=boundary;
  return !Number.isFinite(row.sent_at) || !changedAt || row.sent_at<=changedAt;
}

function chatContext({previous,observation,deskContext,personaBoundaryId,personaChangedAt,shareJournal,focusedTask,observationSince=0,now}) {
  const loaded=loadedAreas(deskContext);
  const history=[],journalEvents=[];
  const old=row=>beforePersona(row,personaBoundaryId,personaChangedAt);
  const prior=previous.slice(0,-1).filter(row=>{
    if (row.origin==='community-request' || communityText(row.content)) return false;
    const p=row.proposal;
    if (row.role==='assistant' && !p && row.sent_at<observationSince && legacyScreenText(row.content)) return false;
    if (!observationSince || !p) return true;
    if (p.sources?.some(s=>s.at<observationSince) || p.observedAt && p.observedAt<observationSince) return false;
    return !(p.kind==='recall' && p.imageCount && !p.sources?.length && row.sent_at<observationSince);
  });
  const conversation=prior.filter(r=>r.role==='user' || (r.role==='assistant' && !journalOrigins.has(r.origin)));
  // System-generated nudges can arrive between the user's messages. They
  // must neither replace real dialogue nor become examples of how to speak.
  for (const row of conversation.filter(r=>!old(r)).slice(-10)) {
    if (row.role==='user') history.push({role:'user',content:row.content});
    else if(row.origin==='chat' && !claimsAssistantCheckin(row.content)) history.push({role:'assistant',content:JSON.stringify({action:'chat',origin:'chat',reply:row.content})});
    else history.push({role:'assistant',content:JSON.stringify({origin:'unknown',archived:true})});
  }
  const last=prior.at(-1);
  const question=previous.at(-1)?.content || '';
  const responding=last?.role==='assistant' && journalOrigins.has(last.origin) && !old(last) &&
    now>=last.sent_at && now-last.sent_at<=3*60000 &&
    /^(?:好[的啊呀吧，。！!～~\s]*$|可以[啊呀的，。！!～~\s]*$|什么意思|为什么这么说|你刚才|你指的|你说的|这个建议|你怎么知道|刚才.{0,8}(?:那条|说的|建议|提醒))/u.test(question);
  for (const row of prior.filter(r=>r.role==='assistant' && journalOrigins.has(r.origin)).slice(-8)) {
    const entry={origin:row.origin,at:row.sent_at};
    if (loaded.has('journal') && shareJournal) {
      entry.content=row.content.slice(0,1000);
      entry.screenAt=row.proposal?.sources?.[0]?.at || row.proposal?.observedAt;
      if (old(row)) entry.fromPreviousPersona=true;
    }
    journalEvents.push(entry);
  }
  let suppliedObservation=observation;
  if (observation && personaChangedAt) {
    suppliedObservation={...observation};
    for (const field of ['recentWork','companionDecision']) {
      if (!(observation[field]?.at>personaChangedAt)) delete suppliedObservation[field];
    }
    for (const field of ['latestSamples','recentTopics','dismissedTopics']) {
      if (!Array.isArray(observation[field])) continue;
      // Keep original refusals in the companion's local store. Returning to a
      // topic need only quote its subject, not the old assistant's persona.
      suppliedObservation[field]=observation[field].flatMap(row=>{
        const at=Number.isFinite(row.observedAt) ? row.observedAt : row.at;
        if (field==='latestSamples') return Number.isFinite(at) && at>personaChangedAt && row.surface!=='companion_settings' ? [row] : [];
        return at>personaChangedAt ? [row] : row.topic ? [{at:row.at,topic:row.topic}] : [];
      });
    }
  }
  if (deskContext && observation && !loaded.has('observation')) {
    // Whitelist runtime flags. A future free-text field must not silently
    // bring a discarded persona, a screenshot, or a private topic into chat.
    const flags=['canSendProactiveMessages','monitoring','observationMode','remindersEnabled','recording',
      'quietHoursNow','captureIntervalSeconds','checkInMinutes','frameFailure'];
    suppliedObservation=Object.fromEntries(flags.filter(k=>Object.hasOwn(observation,k)).map(k=>[k,observation[k]]));
  }
  const data={observation:suppliedObservation};
  if (focusedTask) {
    const event=focusedTask.events.at(-1);
    data.currentTask={...focusedTask.facts};
    if (event) {
      const {quote,...source}=event;
      data.currentTask.lastEvent=source;
    }
    if (loaded.has('journal') || loaded.has('conversation')) data.currentTask.recentEvents=focusedTask.events;
  }
  // A direct reply to a visible nudge can carry the preceding utterance across
  // the two chat paths. Rich receipts and plans can contain several tasks.
  if (responding && ['companion','reminder'].includes(last.origin)) {
    data.replyingTo={origin:last.origin,at:last.sent_at,quote:last.content.slice(0,500),
      screenAt:last.proposal?.sources?.[0]?.at || last.proposal?.observedAt || null};
  }
  if(journalEvents.length)data.journalEvents=journalEvents;
  if(loaded.has('conversation')) {
    data.quotedConversation=conversation.slice(-18).map(row=>({speaker:row.role,origin:row.origin || 'unknown',
      fromPreviousPersona:old(row),at:row.sent_at,quote:row.content.slice(0,1200)}));
  }
  return {history,data,loaded};
}

module.exports={chatContext,loadedAreas,localContextAreas};
