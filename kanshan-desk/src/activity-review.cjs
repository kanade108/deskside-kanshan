const { reviewActivities } = require('./vision.cjs');

// A caller can leave a shared promise without cancelling unrelated work.
function waitWithSignal(promise, signal, onAbort) {
  if (!signal) return promise;
  const cancelled = Promise.withResolvers();
  const leave = () => {
    onAbort?.();
    cancelled.reject(signal.reason);
  };
  signal.addEventListener('abort', leave, {once:true});
  if (signal.aborted) leave();
  return Promise.race([promise,cancelled.promise])
    .finally(()=>signal.removeEventListener('abort',leave));
}

function validRange(range) {
  return Array.isArray(range) && range.length === 2 && range.every(Number.isSafeInteger) && range[0] < range[1];
}

// Background maintenance and explicit recalls share a single model request at a time.
class ActivityReviewer {
  constructor(timeline, options, notify, review = reviewActivities) {
    Object.assign(this, { timeline, options, notify, review });
    this.epoch = 0;
    this.reset();
  }

  reset() {
    this.epoch++;
    this.job?.controller.abort();
    this.nextAt = 0;
    this.failures = 0;
    this.error = '';
    this.scope = '';
    this.priority = null;
    this.priorityKey = '';
    this.batches = 0;
  }

  prioritize(from, to) {
    if (!validRange([from,to]) || this.priorityKey === from + '/' + to) return;
    this.priorityKey = from + '/' + to;
    this.priority = [from,to];
    this.priorityFirst = true;
    if (!this.failures) this.nextAt = 0;
  }

  poll(now, policy) {
    const allowed = policy?.enabled === true && Number.isSafeInteger(policy.from) && policy.from >= 0 &&
      Number.isSafeInteger(policy.timerFrom) && (!policy.range || validRange(policy.range));
    const scope = allowed ? JSON.stringify([policy.from,policy.timerFrom,policy.range || null]) : '';
    if (scope !== this.scope) {
      this.scope = scope;
      if (this.job?.live) this.job.controller.abort();
      if (!this.failures) this.nextAt = 0;
    }
    if (!allowed || this.job || now < this.nextAt) return;
    const from = Math.max(policy.from, policy.range?.[0] ?? 0);
    const to = Math.min(now, policy.range?.[1] ?? now);
    if (from >= to) return;
    this.nextAt = now + 30_000;
    const job = this.start(from,to,true,{now,timerFrom:Math.max(policy.timerFrom,policy.from)});
    return job.promise.catch(error => {
      if (job.controller.signal.aborted) return;
      this.failures++;
      this.nextAt = now + Math.min(900_000, 30_000 * 2 ** Math.min(5, this.failures));
      this.error = error.message;
      this.notify();
    });
  }

  async day(from, to, signal) {
    signal?.throwIfAborted();
    const epoch = this.epoch;
    while (this.job) {
      if (!this.job.controller.signal.aborted && !this.job.live && this.job.from === from && this.job.to === to)
        break;
      await waitWithSignal(this.job.promise.catch(() => {}),signal);
      signal?.throwIfAborted();
      if (this.epoch !== epoch) throw new Error('观察设置已变更，本次复判已停止。');
    }
    const job = this.job || this.start(from, to, false);
    job.callers++;
    return waitWithSignal(job.promise,signal,()=>{
      if (--job.callers === 0) job.controller.abort();
    });
  }

  start(from, to, live, policy) {
    const controller = new AbortController();
    const job = { controller, from, to, live, callers:0 };
    this.job = job;
    job.promise = (live ? this.background(from,to,policy,controller.signal) :
      this.run(from,Math.min(to,Date.now()+1),controller.signal)).finally(() => {
      if (this.job === job) this.job = null;
    });
    return job;
  }

  async background(from,to,policy,signal) {
    const query = { ...policy, preferRetry:++this.batches % 4 === 0 };
    const range = this.priority && [Math.max(this.priority[0],from), Math.min(this.priority[1],to)];
    const priority = validRange(range) && (range[0] !== from || range[1] !== to) ? range : null;
    // Interleave preferred-date work with the oldest outstanding records.
    const ranges = !priority ? [[from,to]] : this.priorityFirst ? [priority,[from,to]] : [[from,to],priority];
    let more = false;
    for (const bounds of ranges) {
      const batch = this.timeline.automaticActivityBatch(...bounds,query);
      more ||= batch.more;
      if (!batch.rows.length) {
        if (bounds === priority && !batch.more) this.priority = null;
        continue;
      }
      this.priorityFirst = bounds !== priority;
      const options = this.options({live:true});
      let decisions;
      try {
        decisions = await this.review({...options,rows:batch.rows,signal});
      } catch (error) {
        if (!signal.aborted) this.timeline.deferActivityReviews(batch.rows,policy.now);
        throw error;
      }
      signal.throwIfAborted();
      const written = this.timeline.applyActivityReviews(batch.rows,decisions);
      this.failures = 0;
      this.error = '';
      this.nextAt = policy.now + 3000;
      if (written.reviewed) this.notify();
      return written;
    }
    // An empty indexed queue is cheap to check periodically; skipped legacy pages drain promptly.
    this.nextAt = policy.now + (more ? 3000 : 30_000);
    return { reviewed:0, classified:0 };
  }

  async run(from, to, signal) {
    let reviewed = 0, classified = 0;
    try {
      do {
        signal.throwIfAborted();
        const rows = this.timeline.activityReviewCandidates(from, to, 16, { includeTimer:true, merge:true });
        if (!rows.length) break;
        const decisions = await this.review({ ...this.options({ live:false }), rows, signal });
        signal.throwIfAborted();
        const written = this.timeline.applyActivityReviews(rows, decisions);
        reviewed += written.reviewed;
        classified += written.classified;
        this.error = '';
        this.failures = 0;
        if (written.reviewed) this.notify();
        if (written.reviewed === 0) break;
      } while (true);
      return { reviewed, classified };
    } catch (error) {
      const reason = signal.aborted ? '观察设置已变更或系统已锁定，复判已停止。' : error.message;
      throw new Error((reviewed ? `已复判 ${reviewed} 条，可继续处理剩余记录。` : '') + reason);
    }
  }
}
module.exports = { ActivityReviewer };
