const {rpcProblem} = require('./codex-client.cjs');

// Keep typed execution evidence only. A final answer is useful to read but
// cannot prove a file was written or a command actually ran.
function recordTool(facts,item) {
  if (!item || !['commandExecution','fileChange','mcpToolCall','dynamicToolCall'].includes(item.type)) return;
  const failed = ['failed','declined'].includes(item.status);
  let outcome = 'unknown';
  if (item.type === 'commandExecution') {
    if (failed || Number.isInteger(item.exitCode) && item.exitCode !== 0) {
      outcome = item.exitCode === -1 && /app runtime provisioning service is unavailable|refusing helper fallback/i.test(item.aggregatedOutput || '') ? 'runtime' : 'failed';
    } else if (item.exitCode === 0) outcome = 'tool';
  } else if (item.type === 'fileChange') {
    if (failed) outcome = 'failed';
    else if (item.status === 'completed' && item.changes?.some(c => typeof c?.path === 'string' && c.path.trim())) outcome = 'patch';
  } else if (failed || item.error || item.success === false || item.result?.isError === true) {
    outcome = 'failed';
  } else if (item.status === 'completed' && (item.type === 'mcpToolCall' ? item.result != null : item.success === true)) {
    outcome = 'tool';
  }
  const key = item.id || Symbol();
  if (outcome !== 'unknown' || !facts.has(key)) facts.set(key,outcome);
}

function finalAnswer(turn) {
  const item = (turn.items || []).findLast(i => i?.type === 'agentMessage' && i.phase !== 'commentary' && typeof i.text === 'string');
  return item?.text || '';
}

function turnOutcome(turn, facts, mode, lastError='') {
  for (const item of turn.items || []) recordTool(facts,item);
  const outcomes = [...facts.values()];
  const patches = outcomes.filter(value => value === 'patch').length;
  const tools = outcomes.filter(value => value === 'tool').length;
  const failures = outcomes.filter(value => value === 'runtime' || value === 'failed').length;
  const unknown = outcomes.includes('unknown');
  const evidence = patches ? 'Codex 确认已应用 '+patches+' 个文件补丁。' : tools ? 'Codex 确认有 '+tools+' 次工具执行成功。' : '';
  if (turn.status === 'failed') return {state:'failed',detail:rpcProblem(turn.error?.message || lastError)+' '+evidence};
  if (turn.status === 'interrupted') return {state:'interrupted',detail:'Codex 已确认中止本轮。'+evidence};
  if (turn.status !== 'completed') return null;
  if (failures || unknown) {
    const issue = (outcomes.includes('runtime') ? '部分命令因本机命令环境不可用而未执行。' : '')+
      (outcomes.includes('failed') ? '有工具步骤失败或被拒绝。' : '')+
      (unknown ? '部分工具缺少最终执行回执。' : '');
    const confirmed = patches > 0 || mode === 'read' && tools > 0;
    return confirmed ? {state:'completed-warning',detail:evidence+issue+'可查看本轮答复核对交付内容。'}
      : {state:'unverified',detail:'Codex 已结束本轮。'+evidence+issue+'尚未核实交付结果。'};
  }
  if (!evidence && (mode === 'write' || turn.itemsView && turn.itemsView !== 'full'))
    return {state:'unverified',detail:'Codex 已结束本轮，记录中没有可核对的工具或文件变更回执。'};
  return {state:'completed',detail:evidence};
}

function matchNativeTurn(local,jobTurns,nativeTurns) {
  if (local.native_turn_id) return nativeTurns.find(t => t.id === local.native_turn_id);
  // Older databases recorded no native turn ID. Require a unique prompt in
  // both histories plus an independently matching timestamp or final answer.
  const normalize = s => String(s || '').replace(/\r\n/g,'\n').trim();
  const prompt = normalize(local.prompt);
  if (!prompt || jobTurns.filter(t => normalize(t.prompt) === prompt).length !== 1) return;
  const matches = nativeTurns.filter(t => {
    const user = t.items?.find(i => i.type === 'userMessage');
    return normalize(user?.content?.[0]?.text) === prompt && user?.content[0]?.type === 'text';
  });
  if (matches.length !== 1) return;
  const candidate = matches[0];
  if (Number.isFinite(candidate.startedAt)) {
    if (Math.abs(candidate.startedAt*1000-local.created) < 10*60000) return candidate;
  } else if (local.result && normalize(finalAnswer(candidate)) === normalize(local.result)) return candidate;
}

module.exports = {recordTool,finalAnswer,turnOutcome,matchNativeTurn};
