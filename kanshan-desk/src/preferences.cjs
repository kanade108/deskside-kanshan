const { intervalSeconds } = require('./screen-observer.cjs');
const { checkInMinutes } = require('./companion.cjs');
const { defaultModel, normalizeEndpoint } = require('./vision.cjs');
const { updatePersona } = require('./persona.cjs');
const { normalizeHiddenMenuItems } = require('./pet-menu.cjs');
const { normalizeImageQuality } = require('./image-quality.cjs');

const modes = ['time', 'legacy', 'light', 'full'];

function planPreferences(current, changes = {}) {
  const starts = ['daily', 'always', 'off'];
  const periods = [0, 1, 2, 4];
  if (changes.planOnStart !== undefined && !starts.includes(changes.planOnStart))
    throw new Error('请选择有效的启动计划提醒。');
  if (changes.planEveryHours !== undefined && !periods.includes(changes.planEveryHours))
    throw new Error('请选择有效的计划提醒间隔。');
  return {
    planOnStart: changes.planOnStart ?? (starts.includes(current.planOnStart) ? current.planOnStart : current.reminders === false ? 'off' : 'daily'),
    planEveryHours: changes.planEveryHours ?? (periods.includes(current.planEveryHours) ? current.planEveryHours : 0),
  };
}

function observationMode(vision) {
  if (vision.enabled === false) return 'time';
  if (modes.includes(vision.mode)) return vision.mode;
  return vision.enabled ? 'legacy' : 'time';
}

function captureInterval(vision) {
  const seconds = intervalSeconds(vision.seconds);
  return observationMode(vision) === 'light' ? Math.max(18, seconds) : seconds;
}

function representativeFrame(last, frame, result, seconds) {
  // Model-generated activity names vary between otherwise identical frames.
  const subject = [frame.segment.display ? '' : frame.segment.app, result.activityCode, result.category].join('/');
  return representativeDue(last,frame.at,seconds) || last.subject !== subject || result.change ? { at: frame.at, subject } : null;
}
function representativeDue(last,at,seconds) { return !last || at-last.at >= Math.max(90,seconds*3)*1000; }

function updatePreferences(current, data, hasKey, canEncrypt) {
  const previous = current.vision;
  if (data.imageQuality !== undefined && normalizeImageQuality(data.imageQuality) !== data.imageQuality)
    throw new Error('请选择有效的截图清晰度。');
  if (data.autoClassify !== undefined && typeof data.autoClassify !== 'boolean')
    throw new Error('后台整理设置无效。');
  let mode = observationMode(previous);
  if (data.mode !== undefined) {
    if (!modes.includes(data.mode)) throw new Error('观察档位无效。');
    mode = data.mode;
  } else if (typeof data.visionEnabled === 'boolean') {
    mode = data.visionEnabled ? (mode === 'time' ? 'legacy' : mode) : 'time';
  }
  if (data.clearKey) mode = 'time';
  const address = String(data.endpoint ?? previous.endpoint ?? '').trim();
  const endpoint = address ? normalizeEndpoint(address) : '';
  const sameEndpoint = address === previous.endpoint || endpoint === previous.endpoint;
  const model = String(data.model ?? previous.model ?? defaultModel).trim();
  const key = data.clearKey ? '' : String(data.key ?? '').trim();
  const days = Number(data.days ?? previous.days ?? 1);
  if (!Number.isInteger(days) || days < 1 || days > 7) throw new Error('截图保留天数请输入 1 到 7。');
  if ((mode === 'full' || mode === 'light') && !canEncrypt)
    throw new Error('系统加密暂不可用，无法开启截图记忆。');
  if (!model || model.length > 120) throw new Error('请填写有效的模型名称。');
  if (mode !== 'time' && (!endpoint || !(key || (hasKey && sameEndpoint))))
    throw new Error('开启视觉判断时，请填写接口地址和对应 API Key。');
  if (key && !canEncrypt) throw new Error('系统凭证加密暂不可用。');
  if (key && !endpoint) throw new Error('请填写 API Key 对应的接口地址。');

  const settings = {
    ...current,
    ...planPreferences(current, data),
    ...(Array.isArray(data.hiddenMenuItems) && {hiddenMenuItems:normalizeHiddenMenuItems(data.hiddenMenuItems)}),
    persona: updatePersona(current.persona, data.persona),
    vision: {
      ...previous, enabled: mode !== 'time', mode, days, endpoint, model,
      seconds: intervalSeconds(data.seconds ?? previous.seconds),
      scope: ['display', 'window'].includes(data.scope) ? data.scope : previous.scope || 'display',
      imageQuality: normalizeImageQuality(data.imageQuality ?? previous.imageQuality),
      watchIdle: data.watchIdle ?? previous.watchIdle ?? true,
    },
    blockedApps: data.blockedApps === undefined ? current.blockedApps || [] :
      String(data.blockedApps).split(/[,，\s]+/).map(name => name.toLowerCase().replace(/\.exe$/, '')).filter(Boolean).slice(0,60),
    auto: data.auto ?? current.auto ?? false,
    autoClassify: data.autoClassify ?? current.autoClassify ?? true,
    reminders: data.reminders ?? current.reminders ?? true,
    proactiveChat: data.proactiveChat ?? current.proactiveChat ?? current.reminders ?? true,
    quietNights: data.quietNights ?? current.quietNights ?? true,
    checkInMinutes: checkInMinutes(data.checkInMinutes ?? current.checkInMinutes),
    advance: data.advance ?? current.advance ?? false,
    density: ['low', 'normal', 'high'].includes(data.density) ? data.density : current.density || 'normal',
    startup: data.startup ?? current.startup ?? false,
  };
  return { settings, key, removeKey: Boolean(data.clearKey || !sameEndpoint) };
}

module.exports = { observationMode, captureInterval, representativeDue, representativeFrame, updatePreferences, planPreferences };
