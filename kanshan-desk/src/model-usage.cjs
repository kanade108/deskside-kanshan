// Cache reporting remains scoped to this process. Daily totals below survive restarts.
const purposes = new Set(['观察','复判','聊天','主动搭话','回忆','盯梢','规划','知乎整理','其他']);
const groups = new Map();
function countCacheUsage(purpose,usage) {
  const name = purposes.has(purpose) ? purpose : '其他';
  const row = groups.get(name) || {name,reported:0,unreported:0,hit:0,miss:0};
  const hit = usage?.prompt_cache_hit_tokens, miss = usage?.prompt_cache_miss_tokens;
  if (Number.isSafeInteger(hit) && hit>=0 && Number.isSafeInteger(miss) && miss>=0) {
    row.reported++; row.hit+=hit; row.miss+=miss;
  } else row.unreported++;
  groups.set(name,row);
}
function cacheUsage() {
  return Array.from(groups.values(),row=>({...row}));
}

const valid = n => Number.isSafeInteger(n) && n>=0;
function localDate(at) {
  const date=new Date(at);
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
}
let ledger;
function useUsageDatabase(db) {
  if (!db) { ledger=null; return; }
  db.exec(`CREATE TABLE IF NOT EXISTS model_usage_day (
    day TEXT NOT NULL, purpose TEXT NOT NULL, responses INTEGER NOT NULL, reported INTEGER NOT NULL,
    input INTEGER NOT NULL, output INTEGER NOT NULL, total INTEGER NOT NULL, PRIMARY KEY(day,purpose))`);
  const insert=db.prepare(`INSERT INTO model_usage_day VALUES(?,?,1,?,?,?,?)
    ON CONFLICT(day,purpose) DO UPDATE SET responses=responses+1,reported=reported+excluded.reported,
    input=input+excluded.input,output=output+excluded.output,total=total+excluded.total`);
  const read=db.prepare(`SELECT purpose,SUM(total) total,SUM(input) input,SUM(output) output,SUM(responses) responses,
    SUM(reported) reported,SUM(CASE WHEN day=?1 THEN reported ELSE 0 END) todayReported,
    SUM(CASE WHEN day=?1 THEN responses ELSE 0 END) todayResponses,SUM(CASE WHEN day=?1 THEN total ELSE 0 END) today
    FROM model_usage_day GROUP BY purpose ORDER BY SUM(total) DESC,purpose`);
  ledger={insert,read,missed:0,snapshot:null};
}
function recordModelUsage(purpose,usage,deepseek,at=Date.now()) {
  if (deepseek) countCacheUsage(purpose,usage);
  if (!ledger) return;
  let input=usage?.prompt_tokens ?? usage?.input_tokens;
  let output=usage?.completion_tokens ?? usage?.output_tokens;
  if (!valid(input) && valid(usage?.prompt_cache_hit_tokens) && valid(usage?.prompt_cache_miss_tokens))
    input=usage.prompt_cache_hit_tokens+usage.prompt_cache_miss_tokens;
  let total=usage?.total_tokens;
  if (!valid(total) && valid(input) && valid(output)) total=input+output;
  if (valid(total)) {
    if (!valid(input) && valid(output) && output<=total) input=total-output;
    if (!valid(output) && valid(input) && input<=total) output=total-input;
  }
  try {
    ledger.insert.run(localDate(at),purposes.has(purpose)?purpose:'其他',Number(valid(total)),
      valid(input)?input:0,valid(output)?output:0,valid(total)?total:0);
  } catch { ledger.missed++; }
  ledger.snapshot=null;
}
function tokenUsage(at=Date.now()) {
  if (!ledger) return null;
  const day=localDate(at);
  if (ledger.snapshot?.day === day) return ledger.snapshot;
  const rows=ledger.read.all({'1':day});
  const summary={day,rows,total:0,today:0,todayReported:0,todayResponses:0,input:0,output:0,responses:0,reported:0,unreported:ledger.missed};
  for (const row of rows) {
    for (const key of ['today','total','todayReported','todayResponses','input','output','responses','reported']) summary[key]+=row[key];
    summary.unreported+=row.responses-row.reported;
  }
  return ledger.snapshot=summary;
}
module.exports = {countCacheUsage,cacheUsage,useUsageDatabase,recordModelUsage,tokenUsage};
