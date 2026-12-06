const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizePersona, updatePersona, personaInstructions, personaModes, personaTones, maxCustomPromptLength } =
  require('../src/persona.cjs');
const { updatePreferences } = require('../src/preferences.cjs');
const { Timeline } = require('../src/timeline.cjs');

const defaults = { mode: 'balanced', tone: 'kanshan', customPrompt: '' };
const legacy = { proactiveChat: false, reminders: true, vision: { enabled: false, mode: 'time', seconds: 6 } };

test('missing or obsolete persona values fall back independently on reading a legacy profile', () => {
  assert.deepEqual(normalizePersona(), defaults);
  assert.deepEqual(normalizePersona({ mode: 'old-mode', tone: 'witty', customPrompt: false }),
    { mode: 'balanced', tone: 'witty', customPrompt: '' });
  assert.deepEqual(normalizePersona({ mode: 'coach', tone: 'constructor' }),
    { mode: 'coach', tone: 'kanshan', customPrompt: '' });
  assert.deepEqual(updatePreferences(legacy, {}, false, false).settings.persona, defaults);
  const text = '鱼'.repeat(maxCustomPromptLength - 1) + '🐟';
  assert.equal(normalizePersona({ customPrompt: text }).customPrompt, '鱼'.repeat(maxCustomPromptLength - 1));
});

test('all mode and tone combinations compose with independent custom instructions kept outside system text', () => {
  assert.deepEqual(Object.keys(personaModes), ['balanced', 'work', 'coach']);
  assert.deepEqual(Object.keys(personaTones), ['kanshan', 'gentle', 'witty', 'concise']);
  const customPrompt = '不要编造我的考试时间。USER_PREFERENCE_EXAMPLE';
  const variants = new Set();
  for (const mode of Object.keys(personaModes)) {
    for (const tone of Object.keys(personaTones)) {
      const selected = updatePersona({ customPrompt }, { mode, tone });
      assert.deepEqual(selected, { mode, tone, customPrompt });
      const system = personaInstructions(selected);
      assert.ok(system.includes(personaModes[mode]));
      assert.ok(system.includes(personaTones[tone]));
      assert.ok(!system.includes(customPrompt));
      variants.add(system);
    }
  }
  assert.equal(variants.size, 12);
});

test('a partial persona save persists without changing observation, reminders, or other persona preferences', t => {
  const store = new Timeline(':memory:');
  t.after(() => store.close());
  const first = updatePreferences(legacy, { persona: { mode: 'work', customPrompt: '  叫我小林。\r\n提醒说一遍就好。  ' } },
    false, false).settings;
  store.setSetting('preferences', first);
  const saved = updatePreferences(store.setting('preferences'), { persona: { tone: 'gentle' } }, false, false).settings;
  store.setSetting('preferences', saved);
  assert.deepEqual(store.setting('preferences').persona, { mode: 'work', tone: 'gentle', customPrompt: '叫我小林。\n提醒说一遍就好。' });
  assert.equal(saved.vision.mode, 'time');
  assert.equal(saved.proactiveChat, false);
  assert.equal(saved.reminders, true);
  assert.deepEqual(updatePreferences(saved, { seconds: 12 }, false, false).settings.persona, saved.persona);
  assert.equal(updatePreferences(saved, { persona: { customPrompt: '' } }, false, false).settings.persona.customPrompt, '');
  assert.equal(first.persona.tone, 'kanshan');
});

test('explicit invalid settings fail validation; clearing a custom prompt and writing the limit are supported', () => {
  for (const patch of [null, [], 'gentle', { mode: 'time' }, { tone: 'coach' }, { mode: '__proto__' },
    { customPrompt: {} }, { customPrompt: '鱼'.repeat(maxCustomPromptLength + 1) }]) {
    assert.throws(() => updatePreferences(legacy, { persona: patch }, false, false), /陪伴|语气|自定义/);
  }
  const atLimit = '鱼'.repeat(maxCustomPromptLength);
  assert.equal(updatePersona(undefined, { customPrompt: atLimit }).customPrompt, atLimit);
  assert.equal(updatePersona({ customPrompt: atLimit }, { customPrompt: '  ' }).customPrompt, '');
});
