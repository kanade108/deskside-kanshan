const {allowedWindow} = require('./recorder.cjs');
const defaultSeconds = 6;
function intervalSeconds(value = defaultSeconds) {
  const seconds = Number(value);
  if (!Number.isInteger(seconds) || seconds < 2 || seconds > 300)
    throw new Error('截图间隔请输入 2 到 300 之间的整数秒。');
  return seconds;
}
function sameView(a, b) {
  return Boolean(a && b && a.handle === b.handle && a.captureTitle === b.captureTitle && a.app === b.app);
}

// The source dialog, its async handoff and the frozen overlay can overlap. A
// close from one of them must not restart observation while another is open.
function createSelectionPause(onOpen) {
  const holders=new Set();
  return {get active(){return holders.size>0;}, hold(){
    const token=Symbol();
    holders.add(token);
    if(holders.size===1) onOpen();
    return ()=>holders.delete(token);
  }};
}

// The timeline polls foreground metadata independently. Authorize these exact
// display pixels with live Win32 queries on both sides of desktop capture.
async function guardedDisplayFrame({foreground, read, blockedApps, locked, signal, expectedHandle}) {
  async function verify() {
    signal.throwIfAborted();
    if (locked()) throw new Error('桌面已锁定，跳过本帧。');
    const state = await foreground(signal);
    signal.throwIfAborted();
    if (locked() || !allowedWindow(state, blockedApps()) || !state.front || state.hidden || state.minimized ||
        !state.monitorPoint || state.handle !== expectedHandle)
      throw new Error('前台窗口已切换或属于排除范围，跳过本帧。');
    return state;
  }
  const before = await verify();
  const image = await read(before);
  const after = await verify();
  if (before.pid !== after.pid || before.born !== after.born || before.monitor !== after.monitor)
    throw new Error('取图期间窗口或显示器已切换，跳过本帧。');
  return image;
}

// Sampling runs on foreground observations. A slow inference keeps one pending pair, always the latest.
class ScreenObserver {
  constructor({ read, infer, record, failed, sampled, clock = Date.now }) {
    Object.assign(this, { read, infer, record, failed, sampled, clock });
    this.reset();
  }
  reset() {
    this.controller?.abort();
    this.controller = new AbortController();
    this.nextAt = 0;
    this.nextInferenceAt = 0;
    this.retryDelay = 0;
    this.reading = false;
    this.running = false;
    this.latest = null;
    this.pending = null;
  }
  async tick(segment, now, seconds, isCurrent) {
    if (this.reading || now < this.nextAt) return;
    const signal = this.controller.signal;
    this.nextAt = now + seconds * 1000;
    this.reading = true;
    try {
      const foregroundRevision = segment.foregroundRevision;
      const image = await this.read(segment,signal);
      if (signal.aborted || !isCurrent(segment)) return;
      const frame = { image, segment, at: now,
        foregroundRevision: segment.foregroundRevision === foregroundRevision ? foregroundRevision : null };
      const previous = this.latest;
      this.latest = frame;
      this.pending = {
        frame,
        previous:
          sameView(previous?.segment, segment) && now - previous.at <= (seconds + 5) * 1000 ? previous : null,
      };
      const previousFrame = this.pending.previous;
      const sameFrameAs = previousFrame && frame.foregroundRevision != null &&
        previousFrame.foregroundRevision === frame.foregroundRevision &&
        previousFrame.segment.plan?.id === segment.plan?.id && previousFrame.image.equals(image)
        ? previousFrame.segment.id : null;
      this.sampled(frame, sameFrameAs);
      if (!this.running && this.clock() >= this.nextInferenceAt) void this.drain(signal, isCurrent);
    } catch (error) {
      if (!signal.aborted) this.failed(error);
    } finally {
      if (!signal.aborted) this.reading = false;
    }
  }
  async drain(signal, isCurrent) {
    this.running = true;
    try {
      while (this.pending && !signal.aborted) {
        const { frame, previous } = this.pending;
        this.pending = null;
        if (!isCurrent(frame.segment)) continue;
        try {
          const result = await this.infer(frame, previous, signal);
          if (signal.aborted) break;
          this.retryDelay = 0;
          this.nextInferenceAt = 0;
          this.record(frame, result);
        } catch (error) {
          if (signal.aborted) break;
          if (Number.isFinite(error.retryAfterMs)) {
            this.retryDelay = Math.min(60000, Math.max(5000, this.retryDelay * 2));
            this.nextInferenceAt = this.clock() + Math.max(this.retryDelay, error.retryAfterMs);
            this.failed(error, this.nextInferenceAt);
            break;
          }
          this.failed(error);
        }
      }
    } finally {
      if (!signal.aborted) this.running = false;
    }
  }
}
module.exports = { ScreenObserver, sameView, intervalSeconds, guardedDisplayFrame, createSelectionPause };
