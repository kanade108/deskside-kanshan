const idleAfter = 120_000;
const sampleGap = 7_000;
const refreshAfter = 180_000;
const builtInPrivate = new Set(['1password', 'bitwarden', 'keepass', 'keepassxc', 'credentialuibroker']);

function allowedActivity(processName, title, blockedApps) {
  if (!processName) return false;
  const app = processName.toLowerCase().replace(/\.exe$/, '');
  return !builtInPrivate.has(app) && !blockedApps.has(app) &&
    !/incognito|inprivate|无痕|隐私窗口|密码|password/i.test(title || '');
}

function allowedWindow(window, blockedApps) {
  return Boolean(window?.handle && window.handle !== '0' && allowedActivity(window.app, window.title, blockedApps));
}

class Recorder {
  constructor(timeline) {
    this.timeline = timeline;
    this.enabled = false;
    this.locked = false;
    this.breakUntil = 0;
    this.lastSeen = 0;
    this.foregroundHandle = null;
    this.foregroundApp = '';
    this.foregroundRevision = 0;
    this.current = null;
    this.plan = null;
  }

  startPlan(goal, minutes, now) {
    this.endPlan(now);
    this.plan = this.timeline.createPlan(goal, now, minutes * 60_000);
    return this.plan;
  }

  endPlan(now) {
    if (!this.plan) return null;
    const finished = this.plan;
    this.cut(now);
    this.timeline.endPlan(finished.id, now);
    this.plan = null;
    return finished;
  }

  rest(minutes, now) {
    if (this.breakUntil > now) return;
    this.cut(now);
    this.breakUntil = now + minutes * 60_000;
    if (this.plan) this.timeline.extendPlan(this.plan, this.breakUntil - now);
  }

  resume(now) {
    if (this.breakUntil > now && this.plan) {
      this.timeline.extendPlan(this.plan, now - this.breakUntil);
    }
    this.cut(now);
    this.breakUntil = 0;
  }

  setEnabled(value, now) {
    this.cut(now);
    this.enabled = value;
    this.lastSeen = 0;
    this.foregroundRevision++;
  }

  tick(now) {
    if (this.breakUntil && now >= this.breakUntil) {
      this.cut(this.breakUntil);
      this.breakUntil = 0;
    }
    return this.plan && now >= this.plan.ends ? this.endPlan(this.plan.ends) : null;
  }

  cut(now) {
    if (!this.current) return;
    if (now - this.lastSeen < sampleGap) this.timeline.extend(this.current.id, now);
    this.current = null;
  }

  sample(window, { now, idleMs, blockedApps, ownWindow, cloud, watchIdle = false, display = false }) {
    if (!this.enabled || this.locked) return null;
    if (this.foregroundHandle !== window?.handle) {
      this.foregroundHandle = window?.handle;
      this.foregroundRevision++;
    }
    if (this.lastSeen && now - this.lastSeen >= sampleGap) this.current = null;
    this.lastSeen = now;
    const observed = this.describe(window, { now, idleMs, blockedApps, ownWindow, watchIdle, cloud });
    this.foregroundApp = observed?.handle ? window.app : '';
    if (!observed) {
      this.cut(now);
      return null;
    }
    if (display && observed.handle) {
      const p = window.monitorPoint;
      Object.assign(observed, {
        handle: p ? 'display:' + p.x + ':' + p.y : 'display:primary',
        captureTitle: '', title: '', app: '桌面画面', monitorPoint: p, display: true,
      });
    } else if (display && observed.category === 'unknown') {
      observed.app = '空闲';
    }

    const planId = this.plan?.id ?? null;
    const key = JSON.stringify([observed.handle, observed.app, observed.title, planId, observed.category]);
    const fresh =
      this.current?.key === key && (!cloud || !observed.handle || now - this.current.started < refreshAfter);
    if (!fresh) {
      this.cut(now);
      const id = this.timeline.start({ now, planId, ...observed });
      this.current = { ...observed, id, key, started: now, plan: this.plan };
    } else {
      this.timeline.extend(this.current.id, now);
    }
    // Full-display sampling keeps its screen identity across focus changes.
    // This in-memory counter only guards reuse of an unchanged screenshot.
    this.current.foregroundRevision = this.foregroundRevision;
    return this.current;
  }

  // Give each captured frame its own time span so a later result cannot
  // overwrite the activity that was visible in an earlier screenshot.
  beginFrame(at, foregroundRevision = this.foregroundRevision) {
    const segment = this.current;
    if (!segment?.handle) return segment;
    const captureApp = segment.display
      ? (foregroundRevision === this.foregroundRevision && this.foregroundApp || '桌面画面') : segment.app;
    if (segment.sampled) {
      const now = Math.max(this.lastSeen, at);
      this.timeline.extend(segment.id, now);
      const id = this.timeline.start({ ...segment, now, captureApp, planId: segment.plan?.id ?? null });
      this.current = { ...segment, id, started: now, result: null, resultAt: null };
    } else if (segment.display) this.timeline.identifyDisplayCapture(segment.id,captureApp);
    this.current.sampled = true;
    return this.current;
  }

  describe(window, { now, idleMs, blockedApps, ownWindow, watchIdle, cloud }) {
    if (this.breakUntil > now) return { app: '主动休息', title: '', category: 'rest' };
    if (ownWindow || !allowedWindow(window, blockedApps)) return null;
    const title = window.title || '';
    if (!watchIdle && idleMs >= idleAfter) {
      return {
        app: window.app,
        title: cloud === false ? title.slice(0, 240) : '',
        category: 'unknown',
        summary: '长时间未检测到键鼠活动，可能在阅读、等待或离开。',
      };
    }
    return {
      handle: window.handle,
      app: window.app,
      title: title.slice(0, 240),
      captureTitle: title,
      category: this.plan ? 'unknown' : 'unplanned',
    };
  }
}

module.exports = { Recorder, allowedWindow, allowedActivity };
