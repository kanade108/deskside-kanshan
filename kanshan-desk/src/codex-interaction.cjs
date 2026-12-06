const fs = require('node:fs');
const path = require('node:path');

const inputMethod = 'item/tool/requestUserInput';
const fileMethod = 'item/fileChange/requestApproval';
const commandMethod = 'item/commandExecution/requestApproval';
const permissionsMethod = 'item/permissions/requestApproval';
const short = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

function questionsFor(raw) {
  if (!Array.isArray(raw) || !raw.length || raw.length > 16) return null;
  const keys = new Set(), questions = [];
  for (const q of raw) {
    if (!q || q.isSecret || !short(q.id,160) || !short(q.question,4000) ||
        typeof q.header !== 'string' || q.header.length > 300 || keys.has(q.id)) return null;
    keys.add(q.id);
    const options = q.options ?? [];
    if (!Array.isArray(options) || options.length > 32 ||
        options.some(o => !o || !short(o.label,500) || typeof o.description !== 'string' || o.description.length > 2000)) return null;
    questions.push({id:q.id,header:q.header,question:q.question,isOther:q.isOther===true,
      options:options.map(({label,description})=>({label,description}))});
  }
  return questions;
}

// Require a normal project-relative path, and inspect every existing ancestor
// before permission is granted. New files can have missing parent directories.
function projectFile(cwd, input) {
  if (!short(input,4000) || input.includes('\0') || input.split(/[\\/]/).includes('..')) return false;
  try {
    const file = path.resolve(cwd,input), rel = path.relative(cwd,file);
    if (!rel || path.isAbsolute(rel) || rel === '..' || rel.startsWith('..'+path.sep)) return false;
    const parts = rel.split(path.sep);
    if (parts.some(p=>/^\.(?:git|codex|agents)$/i.test(p) || (process.platform==='win32' &&
        (/[. ]$|:/.test(p) || /^(?:CON|AUX|PRN|NUL|(?:LPT|COM)[1-9])(?:\.|$)/i.test(p))))) return false;
    let current = cwd;
    for (const part of ['',...parts]) {
      current = path.join(current,part);
      const st = fs.lstatSync(current,{throwIfNoEntry:false});
      if (!st) continue;
      if (st.isSymbolicLink() || path.relative(current,fs.realpathSync(current)) !== '') return false;
      if (current===file && (!st.isFile() || st.nlink>1)) return false;
    }
    return true;
  } catch {return false;}
}

function patchInfo(job, params, changes) {
  let canApprove = job.mode==='write' && params.grantRoot==null &&
    Array.isArray(changes) && changes.length>0 && changes.length<=40;
  const lines = [params.reason, params.grantRoot && '额外授权目录：'+params.grantRoot].filter(Boolean);
  for (const c of Array.isArray(changes)?changes.slice(0,40):[]) {
    if (!c || !['add','delete','update'].includes(c.kind?.type) || !short(c.path,4000) ||
        Object.keys(c.kind).some(k=>k!=='type' && k!=='move_path') ||
        typeof c.diff!=='string' || !projectFile(job.cwd,c.path) || (c.kind.move_path!=null && !projectFile(job.cwd,c.kind.move_path))) canApprove=false;
    lines.push([c?.kind?.type,c?.path,c?.kind?.move_path && '→ '+c.kind.move_path].filter(Boolean).join(' '),String(c?.diff||''));
  }
  const detail = lines.join('\n');
  if (detail.length>20000) canApprove=false;
  return {kind:'approval',title:'Codex 请求修改文件',detail:detail.slice(0,20000) || '未提供可核对的逐文件改动。',canApprove};
}

function interactionFor(job,method,params,changes) {
  if (method===inputMethod) {
    const questions=questionsFor(params.questions);
    return questions && {kind:'questions',questions};
  }
  if (method===fileMethod) return patchInfo(job,params,changes);
  if (method===commandMethod) return {kind:'approval',title:'Codex 请求额外的命令权限',canApprove:false,
    detail:[params.reason,params.cwd,params.command].filter(x=>typeof x==='string'&&x).join('\n').slice(0,20000) || '这项命令须在原生 Codex 核对权限。'};
  if (method===permissionsMethod) return {kind:'approval',title:'Codex 请求额外权限',canApprove:false,
    detail:[params.reason,JSON.stringify(params.permissions||{})].filter(Boolean).join('\n').slice(0,20000)};
  return null;
}

function answerFor(pending,data) {
  const view=pending.view;
  if (view.kind==='questions') {
    const answers=data.answers;
    if (!answers || typeof answers!=='object' || Array.isArray(answers) || Object.keys(answers).length!==view.questions.length)
      throw new Error('请回答当前请求中的每个问题。');
    const entries=view.questions.map(q=>{
      if (!Object.hasOwn(answers,q.id) || !short(answers[q.id],4000)) throw new Error('请填写有效的答案。');
      const answer=answers[q.id].trim();
      if (q.options.length && !q.isOther && !q.options.some(o=>o.label===answer)) throw new Error('请选择问题提供的选项。');
      return [q.id,{answers:[answer]}];
    });
    return {answers:Object.fromEntries(entries)};
  }
  if (data.decision==='decline') return pending.method===permissionsMethod ? {permissions:{},scope:'turn'} : {decision:'decline'};
  if (data.decision!=='accept' || !view.canApprove || !pending.stillAllowed()) throw new Error('此请求超出本轮可批准范围。');
  return {decision:'accept'};
}

module.exports={interactionFor,answerFor};
