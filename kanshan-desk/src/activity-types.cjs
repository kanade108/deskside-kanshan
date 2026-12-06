const kinds = { work: '工作', study: '学习', leisure: '娱乐', rest: '休息', other: '其他', unknown: '未辨认' };

// Stable codes let a change of app, chapter, or wording keep the same activity.
const activities = {
  work_code: '写代码', work_write: '写文档', work_design: '做设计', work_meet: '工作沟通',
  work_data: '分析数据', work_other: '处理工作',
  study_math: '学数学', study_language: '学语言', study_programming: '学编程',
  study_science: '学自然科学', study_humanities: '学人文社科', study_other: '学习其他内容',
  leisure_video: '看休闲视频', leisure_games: '玩游戏', leisure_social: '逛社交平台',
  leisure_other: '休闲娱乐', rest: '休息',
  other_manage: '安排日常事务', other_files: '整理文件', other: '其他活动', unknown: '未辨认',
};

const knownActivity = code => typeof code === 'string' && Object.hasOwn(activities, code);

function foregroundLabel(app) {
  const name = (app || '').trim().replace(/\.exe$/i, '');
  if (!name || /^(?:桌面画面|空闲|主动休息|多项活动|未知|未辨认|unknown|桌面)$/i.test(name) ||
      /[\\/:\r\n]/.test(name)) return '';
  if (/^(?:msedge|chrome|firefox|brave|opera|browser|浏览器)$/i.test(name)) return '浏览器在前台';
  if (/^code$/i.test(name)) return 'VS Code 在前台';
  return name + ' 在前台';
}

function timerEvidence(row) {
  const app = (row.app || '').trim();
  const title = (row.title || '').trim();
  const genericApp = /^(?:桌面画面|桌面|浏览器|空闲|未知|msedge(?:webview2)?|chrome|firefox|brave|opera|browser|chatgpt|explorer|dwm|system|windowsterminal|cmd|powershell|pwsh|code|cursor)(?:\.exe)?$/i;
  const titleText = title.replace(/\s+[-–—|]\s+(?:Microsoft Edge|Google Chrome|Mozilla Firefox|ChatGPT)$/i, '').trim();
  const genericTitle = /^(?:新标签页|新建标签页|新聊天|新对话|new tab|new chat|空白页|about:blank|未命名|untitled|chatgpt|microsoft edge|google chrome|mozilla firefox)$/i;
  const windowTitle = genericTitle.test(titleText) || titleText.toLowerCase() === app.toLowerCase() ? '' : titleText;
  if (!windowTitle && (!app || genericApp.test(app))) return null;
  return { source:'timer', app, windowTitle, noInput:/未检测到键鼠活动/.test(row.summary || '') };
}

// Local fallback for historical text and timer-only rows. A browser, a goal or
// a plan-alignment score alone cannot establish the purpose of an activity.
function inferActivity({ app = '', title = '', summary = '', category }) {
  if (category === 'rest' || app === '主动休息') return 'rest';
  if (app === '空闲' || (!title && /未检测到键鼠活动/.test(summary))) return 'unknown';
  const text = [title, summary, app].join(' ');
  if (/查看手帐|(?:查看|浏览|翻看).{0,6}(?:时间足迹|看山来信)|^刘看山.{0,8}手帐/.test(text))
    return 'other_manage';

  const learning = /学习|课件|课本|教材|课程|网课|讲义|课堂|笔记|复习|题目|习题|例题|板书|课后|教程|讲解|幻灯片|推导|阅读资料/.test(text);
  const math = /概率|数理统计|统计学|微积分|线性代数|数学|正态分布|随机变量|贝叶斯|条件期望|二项分布|置信区间|卡方分布/.test(text);
  const game = /玩游戏|游戏实况|游戏对局|正在游戏|打游戏/.test(text);
  const leisureVideo = /休闲视频|搞笑视频|娱乐视频|娱乐直播|看剧|追剧|综艺|美食(?:博主|视频)|影视剪辑|刷短视频/.test(text);
  if (/多项活动|并排|分屏/.test(text) && learning &&
      (game || leisureVideo || /游戏(?:窗口|界面|画面|并排)/.test(text))) return 'unknown';
  if (math && learning) return 'study_math';
  if (learning && /编程|程序设计|代码教程/.test(text)) return 'study_programming';
  if (learning && /英语|日语|法语|德语|外语|语法|单词/.test(text)) return 'study_language';
  if (learning && /物理|化学|生物|地理|天文/.test(text)) return 'study_science';
  if (learning && /历史|文学|哲学|经济学|社会学/.test(text)) return 'study_humanities';
  if (game) return 'leisure_games';
  if (leisureVideo) return 'leisure_video';
  if (/写代码|编写代码|调试代码|编辑代码|审查代码|修改代码|开发功能|修复.{0,6}(?:bug|代码)/i.test(text) ||
      (/^(?:code|cursor|devenv|idea64|pycharm64)(?:\.exe)?$/i.test(app) &&
        /\.(?:[cm]?[jt]sx?|py|tsx|go|rs|java|cpp|cs|vue|html|css)\b/i.test(title)))
    return 'work_code';
  if (/编写文档|撰写报告|编辑工作文档|写文档/.test(text)) return 'work_write';
  if (/视频会议|工作会议|参加会议/.test(text)) return 'work_meet';
  if (/整理文件|归档文件/.test(text)) return 'other_files';
  if (/浏览社交动态|刷朋友圈/.test(text)) return 'leisure_social';
  if (learning && /课件|课程|教材|网课|课堂|复习|例题|阅读学习资料/.test(text)) return 'study_other';
  return 'unknown';
}

// An overwritten pending inference may still have the exact pixels of a known
// frame. Only use a contiguous duplicate chain bracketed by matching results.
function* resolveDuplicateFrames(rows) {
  let anchor;
  let pending = [];
  for (const row of rows) {
    const previous = pending.at(-1) || anchor;
    const continuous = previous && previous.ended === row.started;
    if (continuous && anchor.source === 'vision' && !['unknown', 'rest'].includes(anchor.activity_code) &&
        row.source === 'local' && row.activity_code === 'unknown' && row.same_frame_as === previous.id &&
        row.ended - anchor.ended <= 30_000) {
      pending.push(row);
      continue;
    }
    if (pending.length) {
      const confirmed = continuous && row.source === 'vision' && row.activity_code === anchor.activity_code;
      for (const frame of pending) yield confirmed ? { ...frame, activity_code: anchor.activity_code, inferred: true } : frame;
      pending = [];
    }
    yield row;
    anchor = row;
  }
  yield* pending;
}

// Keep the measured distribution exact. The compact view describes the main
// activity of a period, including short detours which remain in the detail view.
const briefSwitchMs = 90_000;
const stableRunMs = 60_000;

function activityPeriods(runs) {
  const periods = [];
  function append(start, end, kind) {
    const specific = new Map();
    let primaryMs = 0, inferredMs = 0;
    const duration = runs[end].ended - runs[start].started;
    for (let i = start; i <= end; i++) {
      const run = runs[i];
      inferredMs += run.inferredMs;
      if (kind === 'mixed' && run.kind !== 'unknown') {
        specific.set(kinds[run.kind], (specific.get(kinds[run.kind]) || 0) + run.duration);
      } else if (kind === 'mixed') {
        for (const [label, ms] of run.specific) specific.set(label, (specific.get(label) || 0) + ms);
      } else if (run.kind === kind) {
        primaryMs += run.duration;
        for (const [label, ms] of run.specific) specific.set(label, (specific.get(label) || 0) + ms);
      }
    }
    let label = kinds[kind] || '多项活动';
    const examples = [...specific].filter(([name]) => name !== label)
      .sort((a,b) => b[1] - a[1]).slice(0, 3).map(([name]) => name);
    if (kind === 'unknown' && examples.length) {
      if (examples.length === 1 && specific.get(examples[0]) === duration) {
        label = examples.pop() + ' · 用途未辨认';
      } else {
        label = examples.length > 1 ? '多个应用在前台 · 用途未辨认' : '用途未辨认';
      }
    }
    periods.push({kind, label, examples, started:runs[start].started, ended:runs[end].ended,
      duration, inferredMs, interruptionMs: kind === 'mixed' ? 0 : duration - primaryMs});
  }

  function groupStretch(first, last) {
    // A quick excursion followed by a return to the same established activity.
    const groups = [];
    for (let i = first; i <= last;) {
      const start = i;
      const kind = runs[start].kind;
      let primaryMs = runs[i].duration, detours = 0;
      while (i < last) {
        let next = i + 1;
        while (next <= last && runs[next].kind !== kind && runs[next].duration < stableRunMs &&
               runs[next].ended - runs[i].ended <= briefSwitchMs) next++;
        if (next > last || runs[next].kind !== kind) break;
        const interruption = runs[next].started - runs[i].ended;
        if (interruption > briefSwitchMs || Math.max(primaryMs, runs[next].duration) < stableRunMs ||
            primaryMs + runs[next].duration < 2 * (detours + interruption)) break;
        detours += interruption;
        primaryMs += runs[next].duration;
        i = next;
      }
      groups.push({start, end:i, kind, duration:runs[i].ended - runs[start].started});
      i++;
    }
    for (let i = 0; i < groups.length;) {
      const group = groups[i];
      let end = i;
      if (group.duration < stableRunMs) {
        while (end + 1 < groups.length && groups[end + 1].duration < stableRunMs) end++;
      }
      // No stable activity in a series of short switches. Keep the composition
      // visible without turning a succession of snapshots into dozens of rows.
      if (end - i >= 3 && runs[groups[end].end].ended - runs[group.start].started >= stableRunMs) {
        append(group.start, groups[end].end, 'mixed');
      } else {
        for (let j = i; j <= end; j++) append(groups[j].start, groups[j].end, groups[j].kind);
      }
      i = end + 1;
    }
  }
  for (let first = 0; first < runs.length;) {
    let last = first;
    if (runs[first].kind !== 'rest') {
      while (last + 1 < runs.length && runs[last + 1].kind !== 'rest' &&
             runs[last].ended === runs[last + 1].started) last++;
    }
    groupStretch(first, last);
    first = last + 1;
  }
  return periods.reverse();
}

function summarizeActivities(rows, from, to) {
  const distribution = Object.entries(kinds).map(([kind, label]) => ({ kind, label, duration: 0, inferredMs: 0 }));
  const totals = new Map(distribution.map(bucket => [bucket.kind, bucket]));
  const runs = [];
  let coveredUntil = from;
  let recordedMs = 0;
  for (const row of resolveDuplicateFrames(rows)) {
    const started = Math.max(row.started, coveredUntil);
    const ended = Math.min(row.ended, to);
    if (ended <= started) continue;
    const duration = ended - started;
    const inferredMs = row.inferred ? duration : 0;
    const code = knownActivity(row.activity_code) ? row.activity_code : 'unknown';
    const kind = code.split('_', 1)[0];
    const observedApp = kind === 'unknown' && row.source === 'local' && foregroundLabel(row.app);
    const label = observedApp || activities[code];
    let run = runs.at(-1);
    if (!run || run.kind !== kind || run.ended !== started) {
      run = { kind, started, ended, duration:0, inferredMs:0, specific:new Map() };
      runs.push(run);
    }
    run.ended = ended;
    run.duration += duration;
    run.inferredMs += inferredMs;
    run.specific.set(label, (run.specific.get(label) || 0) + duration);
    coveredUntil = ended;
    const bucket = totals.get(kind);
    bucket.duration += duration;
    bucket.inferredMs += inferredMs;
    recordedMs += duration;
  }
  return { recordedMs, distribution, blocks: activityPeriods(runs) };
}

module.exports = { activities, knownActivity, inferActivity, summarizeActivities, timerEvidence };
