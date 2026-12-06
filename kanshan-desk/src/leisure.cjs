const { localDay } = require('./timeline.cjs');

// Intervals are supported by consecutive off-plan observations. A gap never
// adds unobserved time; opening the journal does not erase an earlier episode.
class LeisureHistory {
  constructor(store) {
    this.store = store;
    this.active = false;
  }
  gap() {
    this.contiguous = false;
  }
  interrupt() {
    this.active = false;
    this.gap();
  }
  observe(at, category, seconds, { minutes, enabled, quiet, advisory = false, activityCode, hasPlan = false }) {
    let episode = this.store.setting('leisureEpisode');
    const classified = activityCode && activityCode !== 'unknown';
    const leisure = classified ? activityCode.startsWith('leisure_') : !activityCode && !hasPlan && category === 'offplan';
    if (!leisure) {
      this.gap();
      if (classified || category === 'aligned' || category === 'rest') this.interrupt();
      return false;
    }
    const gap = episode ? at - episode.last : Infinity;
    if (gap < 0) return false;
    if (
      !this.active ||
      gap > Math.max(120000, seconds * 2000 + 10000) ||
      episode?.last < localDay(new Date(at))[0]
    )
      episode = { first: at, last: at, duration: 0 };
    else
      episode = {
        ...episode,
        last: at,
        duration:
          episode.duration + (this.contiguous && gap <= Math.max(30000, seconds * 2000 + 10000) ? gap : 0),
      };
    this.active = true;
    this.contiguous = true;
    const threshold = minutes * 60000;
    const lastAlert = this.store.setting('leisureAlertAt', 0);
    episode.reason = advisory && enabled && !quiet
      ? '休闲时长已记录，是否开口由看山结合上下文判断'
      : !enabled
      ? '主动建议已关闭'
      : quiet
        ? '处于静音时段'
        : episode.duration < threshold
          ? '已观测的连续休闲时长未达到阈值'
          : at - lastAlert < threshold * 2
            ? '在上次提醒的冷却期内'
            : '已触发休闲提醒';
    this.store.setSetting('leisureEpisode', episode);
    const fire = episode.reason === '已触发休闲提醒';
    if (fire) this.store.setSetting('leisureAlertAt', at);
    return fire;
  }
  recent(now) {
    const e = this.store.setting('leisureEpisode');
    if (e && e.last >= localDay(new Date(now))[0]) return e;
    // Older releases stored the interval, not the first classified frame.
    const [from, to] = localDay(new Date(now));
    const row = this.store.db
      .prepare(
        "SELECT started,ended FROM activity WHERE source='vision' AND (activity_code GLOB 'leisure_*' OR (activity_code IS NULL AND plan_id IS NULL AND category='offplan')) AND started>=? AND started<? ORDER BY started LIMIT 1",
      )
      .get(from, to);
    return row ? { legacy: true, first: row.started, last: row.ended } : null;
  }
}
module.exports = { LeisureHistory };
