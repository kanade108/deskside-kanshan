const assert = require('node:assert/strict');
const test = require('node:test');
const { observationMode, captureInterval, representativeFrame, updatePreferences } = require('../src/preferences.cjs');
const {menuChoices, petMenuTemplate} = require('../src/pet-menu.cjs');

const current = {
  persona: {mode:'balanced', tone:'kanshan', customPrompt:''},
  consent: true, auto: true, autoClassify: true, reminders: true, proactiveChat:true, startup: true, quietNights: false,
  planOnStart: 'daily', planEveryHours: 0,
  blockedApps: ['private'], density: 'high', checkInMinutes: 7, advance: true,
  vision: { enabled: true, mode: 'full', days: 3, seconds: 6, scope: 'display', watchIdle: false, imageQuality: 'source',
    endpoint: 'https://example.invalid/v1/chat/completions', model: 'configured-model' },
};

test('switching a mode alone preserves the key, model, capture preferences and reminder settings', () => {
  const { settings, removeKey } = updatePreferences(current, { mode: 'time' }, true, true);
  assert.deepEqual(settings, { ...current, vision: { ...current.vision, mode: 'time', enabled: false } });
  assert.equal(removeKey, false);
  assert.deepEqual(updatePreferences(settings, { mode: 'full' }, true, true).settings, current);
  assert.deepEqual(updatePreferences(current, {}, true, true).settings, current);
  assert.throws(() => updatePreferences(current, { mode: 'legacy' }, false, true), /Key/);
  assert.throws(() => updatePreferences(current, { mode: 'other' }, true, true), /档位/);
  assert.equal(updatePreferences(current, { clearKey: true }, true, false).settings.vision.mode, 'time');
});

test('image size defaults to the existing capture size and survives mode changes and old form submissions', () => {
  const { imageQuality, ...previousVision } = current.vision;
  const legacy = { ...current, vision: previousVision };
  assert.equal(updatePreferences(legacy, {}, true, true).settings.vision.imageQuality, 'source');
  assert.throws(() => updatePreferences(legacy, { imageQuality: 'typo' }, true, true), /清晰度/);
  for (const quality of ['source', 'balanced', 'compact']) {
    const saved = updatePreferences(legacy, { imageQuality: quality, mode: 'time' }, false, false).settings;
    assert.equal(saved.vision.imageQuality, quality);
    const reopened = JSON.parse(JSON.stringify(saved));
    assert.equal(updatePreferences(reopened, { mode: 'light' }, true, true).settings.vision.imageQuality, quality);
  }
});

test('menu settings survive unrelated saves, keep essential actions and omit separators for empty groups', () => {
  const all = menuChoices.map(item => item.id);
  const previous = petMenuTemplate({}, undefined);
  assert.ok(all.every(id => previous.some(item => item.id === id)));
  const prefs = updatePreferences(current,{hiddenMenuItems:[...all,'settings','quit','invalid','feed']},true,true).settings;
  assert.deepEqual(prefs.hiddenMenuItems,all);
  const reloaded = JSON.parse(JSON.stringify(prefs));
  const after = updatePreferences(reloaded,{density:'low'},true,true).settings;
  const items = petMenuTemplate({},after.hiddenMenuItems);
  assert.deepEqual(items.map(item => item.id || item.type),['book','separator','settings','toggle-pet','quit']);
  const restored = updatePreferences(after,{hiddenMenuItems:[]},true,true).settings;
  assert.deepEqual(petMenuTemplate({},restored.hiddenMenuItems),previous);
});

test('background classification defaults on for older settings and respects an explicit opt-out in every mode', () => {
  const { autoClassify, ...old } = current;
  assert.equal(updatePreferences(old, {}, true, true).settings.autoClassify, true);
  const disabled = updatePreferences(old, { autoClassify: false }, true, true).settings;
  assert.equal(disabled.proactiveChat, true);
  for (const mode of ['time', 'legacy', 'light', 'full']) {
    const { settings } = updatePreferences(disabled, { mode, density: 'low' }, true, true);
    assert.equal(settings.autoClassify, false);
  }
  const local = updatePreferences(disabled, { mode: 'time', proactiveChat: false }, false, false).settings;
  assert.equal(local.autoClassify, false);
  assert.equal(updatePreferences(local, { autoClassify: true }, false, false).settings.proactiveChat, false);
  assert.equal(updatePreferences(local, { autoClassify: true }, false, false).settings.autoClassify, true);
});

test('existing reminder opt-outs migrate to the chat switch without tying the two controls together', () => {
  const { proactiveChat, ...old } = current;
  const disabled = updatePreferences({...old, reminders:false}, {}, true, true).settings;
  assert.equal(disabled.proactiveChat, false);
  const chatOnly = updatePreferences(disabled, { proactiveChat:true }, true, true).settings;
  assert.equal(chatOnly.proactiveChat, true);
  assert.equal(chatOnly.reminders, false);
  const scheduleOnly = updatePreferences(current, { proactiveChat:false }, true, true).settings;
  assert.equal(scheduleOnly.reminders, true);
  assert.equal(scheduleOnly.advance, true);
});

test('legacy preference migrations and the interval used by light mode', () => {
  assert.equal(observationMode({ enabled: true }), 'legacy');
  assert.equal(observationMode({ enabled: false, mode: 'full' }), 'time');
  const timed = { ...current, vision: { ...current.vision, enabled: false, mode: 'time' } };
  assert.equal(updatePreferences(timed, { visionEnabled: true }, true, true).settings.vision.mode, 'legacy');
  assert.equal(captureInterval({ enabled: true, mode: 'light', seconds: 6 }), 18);
  assert.equal(captureInterval({ enabled: true, mode: 'light', seconds: 40 }), 40);
  assert.equal(captureInterval({ enabled: true, mode: 'full', seconds: 6 }), 6);
});

test('light storage selects scene changes and representative frames even with a long capture interval', () => {
  const frame = at => ({ at, segment: { display: true } });
  const same = { category: 'aligned' };
  const first = representativeFrame(null, frame(0), same, 60);
  assert.ok(first);
  assert.equal(representativeFrame(first, frame(60000), { ...same, activity: '换个说法' }, 60), null);
  assert.ok(representativeFrame(first, frame(60000), { ...same, change: '讲完了' }, 60));
  assert.ok(representativeFrame(first, frame(60000), { category: 'offplan' }, 60));
  const math = representativeFrame(null, frame(0), { ...same, activityCode: 'study_math' }, 60);
  assert.ok(representativeFrame(math, frame(60000), { ...same, activityCode: 'work_code' }, 60));
  assert.ok(representativeFrame(first, frame(180000), same, 60));
});
