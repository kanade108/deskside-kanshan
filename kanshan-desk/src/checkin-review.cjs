const {localDay}=require('./calendar.cjs');

function currentTask(timeline,id) {
  return timeline.db.prepare(`SELECT t.id,t.title,t.due,t.created,t.completed,t.completion_version version,t.reported_done_at reportedDoneAt,g.title goal
    FROM todo t LEFT JOIN long_goal_step s ON s.task_id=t.id
    LEFT JOIN long_goal g ON g.id=s.goal_id AND g.removed=0 WHERE t.id=?`).get(id);
}

function matches(task,reference) {
  return task && task.completed==null && task.title===reference.title && task.created===reference.created &&
    task.version===reference.version && task.due===reference.due;
}

// The renderer submits a message ID. Only its stored, still-current task can be marked.
function createCheckinReview(timeline,reference,now,evidence=null) {
  const task=currentTask(timeline,reference.id);
  if (!matches(task,reference)) return null;
  if (evidence && task.due>=localDay(now)[1]) return null;
  const prior=timeline.db.prepare(`SELECT id FROM chat WHERE role='assistant' AND action_taken=0 AND origin='checkin-review'
    AND CASE WHEN json_valid(proposal) THEN json_extract(proposal,'$.taskId') END=? ORDER BY id DESC LIMIT 1`).get(task.id);
  if (prior) {
    const row=timeline.letter(prior.id), valid=matches(task,row.proposal) && row.proposal.expiresAt>now;
    if (valid && evidence) return null;
    const newest=timeline.db.prepare('SELECT MAX(id) id FROM chat').get().id;
    if (valid && newest-row.id<=2 && Boolean(row.proposal.reportedDone)===(task.reportedDoneAt!=null))
      return {id:row.id,text:row.content,reused:true};
  }
  const proposal={kind:'checkin-review',taskId:task.id,title:task.title,due:task.due,
    created:task.created,version:task.version,goal:task.goal,observedAt:evidence?.observedAt,
    evidence:evidence?.text,expiresAt:evidence ? now+30*60000 : now+86400000,...(task.reportedDoneAt!=null && {reportedDone:true})};
  const text=evidence?'画面里出现了与「'+task.title+'」相关的完成结果。要打卡吗？':'你指的是「'+task.title+'」吗？完成后可以在这里勾选。';
  timeline.db.exec('SAVEPOINT replace_checkin_review');
  try {
    if (prior) timeline.db.prepare(`UPDATE chat SET action_taken=-2 WHERE origin='checkin-review' AND action_taken=0
      AND CASE WHEN json_valid(proposal) THEN json_extract(proposal,'$.taskId') END=?`).run(task.id);
    const id=timeline.addMessage('assistant',text,proposal,'checkin-review');
    timeline.db.exec('RELEASE replace_checkin_review');
    return {id,text};
  } catch (error) {
    timeline.db.exec('ROLLBACK TO replace_checkin_review; RELEASE replace_checkin_review');
    throw error;
  }
}

function answerCheckinReview(timeline,id,decision,early,now,finish) {
  if (!Number.isSafeInteger(id) || !['confirm','dismiss'].includes(decision)) throw new Error('这张打卡卡片无效。');
  timeline.db.exec('SAVEPOINT answer_checkin');
  try {
    const row=timeline.letter(id), card=row?.proposal;
    if (row?.role!=='assistant' || card?.kind!=='checkin-review') throw new Error('请从对应的打卡卡片操作。');
    let status=row.action_taken;
    let receipt;
    if (status===0) {
      const task=currentTask(timeline,card.taskId);
      if (now>=card.expiresAt || !matches(task,card)) status=-2;
      else if (decision==='dismiss') status=-1;
      else {
        if (task.due>=localDay(now)[1] && early!==true) throw new Error('这项任务安排在以后，请选择「提前打卡」。');
        status=1;
      }
      timeline.db.prepare('UPDATE chat SET action_taken=? WHERE id=?').run(status,id);
      if (status===1) receipt=finish(task.id,true,now);
    }
    timeline.db.exec('RELEASE answer_checkin');
    return {status,receipt};
  } catch(error) {
    timeline.db.exec('ROLLBACK TO answer_checkin; RELEASE answer_checkin');
    throw error;
  }
}
module.exports={createCheckinReview,answerCheckinReview};
