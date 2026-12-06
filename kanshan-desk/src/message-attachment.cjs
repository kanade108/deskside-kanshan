const positiveId = value => Number.isSafeInteger(value) && value > 0;
const {sourceURL,questionURL} = require('./zhihu.cjs');
const validTime = value => positiveId(value) && Number.isFinite(new Date(value).getTime());
const validTask = item => typeof item?.title === 'string' && item.title.trim().length > 0 &&
  (item.due === null || validTime(item.due));

// Rows from older versions share a single JSON column and have no kind.
function legacyKind(value) {
  if ('receipt' in value) return 'receipt';
  if ('chooseFiles' in value) return 'choose-files';
  if ('files' in value) return 'files';
  if ('sources' in value) return 'sources';
  if ('observedAt' in value) return 'observation';
  if ('items' in value || validTask(value)) return 'task-proposal';
}

function taskReference(ref) {
  return ref && positiveId(ref.id) && typeof ref.title==='string' && ref.title.trim() &&
    validTime(ref.created) && typeof ref.version==='string'
    ? {id:ref.id,title:ref.title,created:ref.created,version:ref.version} : null;
}

function messageAttachment(value) {
  const card=attachmentBody(value);
  if (card && ['observation','sources','task-reference','task-reminder'].includes(card.kind)) {
    const ref=taskReference(value.taskRef);
    if (ref) card.taskRef=ref;
    if (['observation','sources'].includes(card.kind) && ['frame','summary'].includes(value.observationBasis))
      card.observationBasis=value.observationBasis;
  }
  return card;
}

function attachmentBody(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const kind = value.kind ?? legacyKind(value);
  switch (kind) {
    case 'task-reference':
      return taskReference(value.taskRef) ? {kind} : null;
    case 'task-status': {
      const ref=taskReference({...value,id:value.taskId});
      return ref && typeof value.done==='boolean' ? {kind,taskId:ref.id,title:ref.title,created:ref.created,version:ref.version,done:value.done} : null;
    }
    case 'task-reminder':
      return positiveId(value.taskId) && typeof value.title==='string' && validTime(value.due)
        ? {kind,taskId:value.taskId,title:value.title,due:value.due} : null;
    case 'zhihu': {
      if (['favorites','feedback'].includes(value.mode)) return null;
      const entries = (Array.isArray(value.entries) ? value.entries : []).filter(s=>sourceURL(s?.url))
        .slice(0,5).map(s=>({url:sourceURL(s.url),title:String(s.title || '知乎回答').slice(0,150),
          summary:String(s.summary || '').slice(0,1200),author:String(s.author || '').slice(0,64)}));
      return {kind,query:String(value.query || '').slice(0,180),entries,
        ...(['discuss','answers'].includes(value.mode) && value.sampleDate==='2026-12-06' && {sampleDate:value.sampleDate}),
        ...(value.mode==='answers' && Number.isSafeInteger(value.discussionId) && value.discussionId>0 && {discussionId:value.discussionId}),
        ...(['search','hot','answers','discuss','discover'].includes(value.mode)&&{mode:value.mode}),...(value.digest===true&&{digest:true})};
    }
    case 'zhihu-private':
      return ['favorites','feedback'].includes(value.mode) && /^[a-f\d-]{36}$/i.test(value.token || '')
        ? {kind,mode:value.mode,token:value.token} : null;
    case 'codex': {
      const jobId = typeof value.jobId === 'string' ? value.jobId.slice(0,100) : '';
      const prompt = typeof value.prompt === 'string' ? value.prompt.slice(0,1500) : '';
      const evidence = typeof value.evidence === 'string' ? value.evidence.slice(0,2400) : '';
      const imageKey = typeof value.imageKey === 'string' ? value.imageKey.slice(0,80) : '';
      return jobId || prompt ? {kind,jobId,prompt,evidence,imageKey,
        ...(jobId && positiveId(value.turnId) ? {turnId:value.turnId} : {})} : null;
    }
    case 'receipt':
      return positiveId(value.receipt) && validTask(value)
        ? { kind, receipt: value.receipt, title: value.title, due: value.due,
          ...(value.existing===true && {existing:true}), ...(typeof value.version==='string' && {version:value.version}) } : null;
    case 'checkin-review':
      if (!positiveId(value.taskId) || !validTask(value) || !validTime(value.created) ||
          typeof value.version!=='string' || !validTime(value.expiresAt)) return null;
      return {kind,taskId:value.taskId,title:value.title,due:value.due,created:value.created,version:value.version,
        ...(value.reportedDone===true && {reportedDone:true}),
        goal:typeof value.goal==='string'?value.goal:null,expiresAt:value.expiresAt,
        evidence:typeof value.evidence==='string'?value.evidence.slice(0,400):'',observedAt:validTime(value.observedAt)?value.observedAt:null};
    case 'completion-check':
      if (!positiveId(value.taskId) || typeof value.title !== 'string' || !value.title.trim() ||
          typeof value.evidence !== 'string' || !value.evidence.trim() || !validTime(value.observedAt) ||
          !validTime(value.expiresAt) || value.expiresAt <= value.observedAt) return null;
      return {kind,taskId:value.taskId,title:value.title,evidence:value.evidence.trim().slice(0,500),
        observedAt:value.observedAt,expiresAt:value.expiresAt};
    case 'choose-files':
      return value.chooseFiles === true ? { kind, chooseFiles: true } : null;
    case 'files':
      return typeof value.files === 'string' && value.files.length ? { kind, files: value.files } : null;
    case 'sources': {
      const sources = Array.isArray(value.sources) ? value.sources.filter(s => positiveId(s?.id) && validTime(s.at)) : [];
      return sources.length ? { kind, sources } : null;
    }
    case 'recall': {
      if (!Number.isSafeInteger(value.imageCount) || value.imageCount < 0) return null;
      const basis = value.imageCount > 0 ? 'images' : value.basis === 'none' ? 'none' : 'text';
      const sources = Array.isArray(value.sources) ? value.sources.filter(s=>positiveId(s?.id) && validTime(s.at)) : [];
      return {kind,basis,imageCount:value.imageCount,sources};
    }
    case 'observation':
      return validTime(value.observedAt) ? { kind, observedAt: value.observedAt } : null;
    case 'task-proposal': {
      const items = 'items' in value ? value.items : [value];
      if (!Array.isArray(items) || !items.length || !items.every(validTask)) return null;
      return { kind, items: items.map(({ title, due, reminderEnabled }) => ({ title, due, ...(reminderEnabled===false && {reminderEnabled:false}) })) };
    }
    default:
      return null;
  }
}

function readMessageAttachment(json) {
  if (!json) return null;
  try {
    const card=messageAttachment(JSON.parse(json));
    if (card?.kind==='zhihu' && (card.mode==='search' || (!card.mode && card.query!=='知乎热榜'))) {
      for (const entry of card.entries) {
        const url=questionURL(entry.url);
        if (url) entry.questionUrl=url;
      }
    }
    return card;
  } catch {
    return null;
  }
}

module.exports = { messageAttachment, readMessageAttachment };
