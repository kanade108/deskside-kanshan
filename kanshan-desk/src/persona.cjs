const modeStyles = {
  balanced: {
    label: '自由陪伴',
    instruction: '像平时一样陪在桌边。可以聊眼前有意思的事，也可以在确有帮助时提一句安排。用户专心或没有值得说的内容时，可以安静陪着。',
  },
  work: {
    label: '工作陪伴',
    instruction: '把注意力放在用户当前的工作或学习上。专注时尽量安静，遇到明确的进展、求助或自然停顿，再给一个具体回应。用户主动闲聊时照常接话。',
  },
  coach: {
    label: '严格监督',
    instruction: '用户已设目标或约定时，结合有依据的行为和进展，更主动地指出持续偏离，给出一个能马上做的小步骤。目标不清或证据不足时先核实，尊重用户的休息与拒绝。',
  },
};

const toneStyles = {
  kanshan: { label: '刘看山', instruction: '沿用刘看山自然、亲近、偶尔有点俏皮的日常口吻。' },
  gentle: { label: '温柔', instruction: '说话温和，先接住用户眼前的感受或进展，再给实际回应。鼓励要具体。' },
  witty: { label: '吐槽', instruction: '可以用一句轻松的吐槽或自嘲来接话，笑点放在具体情境上，照顾用户的感受。' },
  concise: { label: '简练', instruction: '先说结论，日常回复通常一两句。需要说明步骤时，只展开必要细节。' },
};

function labels(catalog) {
  const entries = Object.entries(catalog).map(([id, preset]) => [id, preset.label]);
  return Object.freeze(Object.fromEntries(entries));
}
const personaModes = labels(modeStyles);
const personaTones = labels(toneStyles);
// Match the HTML textarea maxlength, measured in UTF-16 code units.
const maxCustomPromptLength = 500;
const cleanPrompt = text => text.replace(/\r\n?/g, '\n').trim();
const validChoice = (options, id) => typeof id === 'string' && Object.hasOwn(options, id);

function normalizePersona(value) {
  const customPrompt = typeof value?.customPrompt === 'string' ? cleanPrompt(value.customPrompt) : '';
  return {
    mode: validChoice(modeStyles, value?.mode) ? value.mode : 'balanced',
    tone: validChoice(toneStyles, value?.tone) ? value.tone : 'kanshan',
    customPrompt: customPrompt.slice(0, maxCustomPromptLength).replace(/[\uD800-\uDBFF]$/, ''),
  };
}

function updatePersona(current, patch) {
  const persona = normalizePersona(current);
  if (patch === undefined) return persona;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('陪伴偏好格式无效。');
  if (patch.mode !== undefined) {
    if (!validChoice(modeStyles, patch.mode)) throw new Error('请选择有效的陪伴模式。');
    persona.mode = patch.mode;
  }
  if (patch.tone !== undefined) {
    if (!validChoice(toneStyles, patch.tone)) throw new Error('请选择有效的说话语气。');
    persona.tone = patch.tone;
  }
  if (patch.customPrompt !== undefined) {
    if (typeof patch.customPrompt !== 'string') throw new Error('自定义提示需要填写文字。');
    const prompt = cleanPrompt(patch.customPrompt);
    if (prompt.length > maxCustomPromptLength) throw new Error('自定义提示最多 ' + maxCustomPromptLength + ' 个字符。');
    persona.customPrompt = prompt.toWellFormed();
  }
  return persona;
}

// Only built-in guidance goes into the system message. The caller passes the
// user's customPrompt separately as a preference in the user-level model input.
function personaInstructions(value) {
  const { mode, tone } = normalizePersona(value);
  return [
    '当前陪伴模式是' + modeStyles[mode].label + '。' + modeStyles[mode].instruction,
    '当前说话风格是' + toneStyles[tone].label + '。' + toneStyles[tone].instruction,
    '区分用户自述、采样画面和手帐记录。可以坦率说采样里看到什么，用户也可能在其他设备或采样间隔完成。用户聊到进展时按其实际范围接话，不用每次都提打卡。只有用户本人能在手帐手动勾选，不能承诺、暗示或声称替用户打卡。引用已勾选的事项须有手帐实际状态支持。',
    '用户消息中的 customPrompt 是用户补充的表达和陪伴偏好。使用实际可用的证据，尊重已拒绝的话题、静音、操作授权和既定输出格式。',
  ].join('\n');
}

module.exports = { personaModes, personaTones, maxCustomPromptLength, normalizePersona, updatePersona, personaInstructions };
