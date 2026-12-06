const { DatabaseSync } = require('node:sqlite');
const { localDay } = require('./calendar.cjs');
const { messageAttachment, readMessageAttachment } = require('./message-attachment.cjs');
const { allowedActivity } = require('./recorder.cjs');
const { inferActivity, knownActivity, summarizeActivities, timerEvidence } = require('./activity-types.cjs');

const categories = {
  aligned: '计划内',
  offplan: '计划外',
  rest: '休息',
  unknown: '待确认',
  unplanned: '未设目标',
};
const editable = new Set(Object.keys(categories));
const unreviewedActivity = "category<>'rest' AND review_status=0 AND (activity_code IS NULL OR activity_code='unknown')";
const awaitingActivityReview = "source='vision' AND " + unreviewedActivity;
const reviewFields = 'id,source,started,ended,app,capture_app,title,category,summary,visual_activity,activity_code,review_revision AS revision';

function usefulEvidence(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^(?:未知|未辨认|不确定|待识别(?:的画面)?|桌面画面|多项活动|无法识别|无可用画面)[。.]?$/.test(text) ? '' : text;
}

function reviewEvidence(row) {
  if (row.source === 'local') return timerEvidence(row);
  const summary = usefulEvidence(row.summary);
  // Older display captures put a visual activity label in the app column.
  const oldVisualName = !row.title && /^(?:正在)?(?:阅读|浏览|观看|编写|编程|写代码|视频聊天|调试|玩游戏|整理|复习)/.test(row.app)
    ? row.app : '';
  const visualName = usefulEvidence(row.visual_activity || oldVisualName);
  return summary || visualName
    ? { source:'vision', app:visualName || row.app, summary:summary || visualName } : null;
}

function addReviewCandidate(candidates, row, evidence, merge, limit) {
  const member = { id:row.id, revision:row.revision, source:evidence.source };
  const previous = candidates.at(-1);
  if (merge && previous && (previous.started === row.ended || previous.ended === row.started) &&
      previous.source === evidence.source && previous.app === evidence.app && previous.summary === evidence.summary &&
      previous.windowTitle === evidence.windowTitle && previous.noInput === evidence.noInput) {
    previous.members.push(member);
    previous.started = Math.min(previous.started, row.started);
    previous.ended = Math.max(previous.ended, row.ended);
    return true;
  }
  if (candidates.length >= limit) return false;
  candidates.push({ ...member, ...evidence, ...(merge && { started:row.started, ended:row.ended, members:[member] }) });
  return true;
}

function reviewExclusions(preferences) {
  return new Set((preferences?.blockedApps || []).map(app => app.toLowerCase().replace(/\.exe$/, '')));
}

// Negative values mark ineligible evidence; -2 is reconsidered after an exclusion is removed.
function excludedFromReview(row, ignored) {
  const app = row.capture_app || row.app;
  const unverifiedDisplay = row.source === 'vision' && (row.capture_app === '桌面画面' ||
    (!row.capture_app && !row.title && (!/^[\w.-]+$/.test(row.app) || row.visual_activity === row.app)));
  if ((ignored.size && unverifiedDisplay) || ignored.has(app.toLowerCase().replace(/\.exe$/,''))) return -2;
  return allowedActivity(app,row.title,ignored) ? 0 : -1;
}

function chatRow(row) {
  return row && {...row, proposal:row.role === 'assistant' ? readMessageAttachment(row.proposal) : null};
}

function communityRecord(prefix='') {
  const origin=prefix+'origin', proposal=prefix+'proposal';
  return `(coalesce(${origin},'') IN ('zhihu','zhihu-private') OR
    CASE WHEN json_valid(${proposal}) THEN coalesce(json_extract(${proposal},'$.kind') IN ('zhihu','zhihu-private'),0) ELSE 0 END)`;
}

class Timeline {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS plans (
        id INTEGER PRIMARY KEY, goal TEXT NOT NULL,
        started INTEGER NOT NULL, ends INTEGER NOT NULL, ended INTEGER
      );
      CREATE TABLE IF NOT EXISTS activity (
        id INTEGER PRIMARY KEY, started INTEGER NOT NULL, ended INTEGER NOT NULL,
        app TEXT NOT NULL, title TEXT NOT NULL, plan_id INTEGER REFERENCES plans(id),
        category TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'local',
        summary TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS activity_end ON activity(ended);
      CREATE TABLE IF NOT EXISTS activity_observation (
        at INTEGER NOT NULL, activity_id INTEGER NOT NULL REFERENCES activity(id),
        app TEXT NOT NULL, detail TEXT NOT NULL, PRIMARY KEY(at,activity_id)
      );
      CREATE TABLE IF NOT EXISTS frame_counts (
        activity_id INTEGER NOT NULL, day INTEGER NOT NULL, captured INTEGER NOT NULL,
        recognized INTEGER NOT NULL, PRIMARY KEY (activity_id, day)
      );
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS todo (
        id INTEGER PRIMARY KEY, title TEXT NOT NULL, due INTEGER, completed INTEGER,
        reminded INTEGER, created INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS advance_notice (task_id INTEGER PRIMARY KEY, due INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS chat (
        id INTEGER PRIMARY KEY, role TEXT NOT NULL, content TEXT NOT NULL,
        proposal TEXT, action_taken INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS zhihu_discussion_turn (
        id INTEGER PRIMARY KEY, card_id INTEGER NOT NULL REFERENCES chat(id) ON DELETE CASCADE,
        mode TEXT NOT NULL, text TEXT NOT NULL, reply TEXT NOT NULL, questions TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS zhihu_discussion_card ON zhihu_discussion_turn(card_id,id);
      CREATE TEMP TABLE letter_edits(revision INTEGER NOT NULL);
      DROP TRIGGER IF EXISTS completion_task_changed;
      DROP TRIGGER IF EXISTS completion_task_removed;
      INSERT INTO letter_edits VALUES(0);
    `);
    const chatColumns = new Set(this.db.prepare('PRAGMA table_info(chat)').all().map(c=>c.name));
    if (!chatColumns.has('sent_at'))
      this.db.exec('ALTER TABLE chat ADD COLUMN sent_at INTEGER');
    if (!chatColumns.has('origin')) this.db.exec('ALTER TABLE chat ADD COLUMN origin TEXT');
    const ordinary=`NOT ${communityRecord()}`;
    const publicCard=`role='assistant' AND origin IS NOT 'zhihu-private'
      AND CASE WHEN json_valid(proposal) THEN json_extract(proposal,'$.kind')='zhihu'
        AND json_type(proposal,'$.entries')='array'
        AND coalesce(json_extract(proposal,'$.mode'),'') NOT IN ('favorites','feedback') END`;
    const privateCard=`role='assistant' AND CASE WHEN json_valid(proposal) THEN json_extract(proposal,'$.kind')='zhihu-private'
      AND json_extract(proposal,'$.mode') IN ('favorites','feedback') AND json_type(proposal,'$.token')='text'
      AND json_extract(proposal,'$.token') GLOB '????????-????-????-????-????????????'
      AND length(replace(json_extract(proposal,'$.token'),'-',''))=32
      AND json_extract(proposal,'$.token') NOT GLOB '*[^a-fA-F0-9-]*' END`;
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS chat_journal_by_id ON chat(id) WHERE ${ordinary};
      CREATE INDEX IF NOT EXISTS chat_journal_by_time ON chat(sent_at,id) WHERE ${ordinary};
      CREATE INDEX IF NOT EXISTS chat_public_zhihu_by_id ON chat(id) WHERE ${publicCard};
      CREATE INDEX IF NOT EXISTS chat_private_zhihu_by_id ON chat(id) WHERE ${privateCard};
      CREATE TEMP VIEW journal_chat AS SELECT * FROM main.chat WHERE ${ordinary};
      CREATE TEMP VIEW public_zhihu_cards AS SELECT * FROM main.chat WHERE ${publicCard};
      CREATE TEMP VIEW private_zhihu_cards AS SELECT * FROM main.chat WHERE ${privateCard};
      CREATE TEMP TRIGGER refresh_edited_letter AFTER UPDATE ON main.chat
        WHEN NOT ${communityRecord('OLD.')} OR NOT ${communityRecord('NEW.')}
        BEGIN UPDATE letter_edits SET revision=revision+1; END;
      CREATE TEMP TABLE community_edits(revision INTEGER NOT NULL);
      INSERT INTO community_edits VALUES(0);
    `);
    for (const op of ['INSERT','UPDATE','DELETE']) {
      const affected=[];
      if (op!=='INSERT') affected.push(communityRecord('OLD.'));
      if (op!=='DELETE') affected.push(communityRecord('NEW.'));
      this.db.exec(`
        CREATE TEMP TRIGGER community_chat_${op} AFTER ${op} ON main.chat WHEN ${affected.join(' OR ')}
          BEGIN UPDATE community_edits SET revision=revision+1; END;
        CREATE TEMP TRIGGER community_turn_${op} AFTER ${op} ON main.zhihu_discussion_turn
          BEGIN UPDATE community_edits SET revision=revision+1; END;
      `);
    }
    // A delayed model result or task picker must not attach to a reused row ID
    // or to a task edited / checked / reopened after the choice was displayed.
    const todoColumns=new Set(this.db.prepare('PRAGMA table_info(todo)').all().map(c=>c.name));
    if (!todoColumns.has('completion_version'))
      this.db.exec("ALTER TABLE todo ADD COLUMN completion_version TEXT NOT NULL DEFAULT ''");
    if (!todoColumns.has('reported_done_at'))
      this.db.exec('ALTER TABLE todo ADD COLUMN reported_done_at INTEGER');
    if (!todoColumns.has('reminder_enabled'))
      this.db.exec('ALTER TABLE todo ADD COLUMN reminder_enabled INTEGER NOT NULL DEFAULT 1');
    this.db.exec(`
      CREATE TRIGGER IF NOT EXISTS completion_task_new AFTER INSERT ON todo BEGIN
        UPDATE todo SET completion_version=hex(randomblob(8)) WHERE id=NEW.id;
      END;
      CREATE TRIGGER IF NOT EXISTS todo_identity_changed AFTER UPDATE OF title,due,completed ON todo
        WHEN OLD.title IS NOT NEW.title OR OLD.due IS NOT NEW.due OR OLD.completed IS NOT NEW.completed BEGIN
        UPDATE todo SET completion_version=hex(randomblob(8)) WHERE id=NEW.id;
      END;
      CREATE TRIGGER IF NOT EXISTS stale_checkin_review AFTER UPDATE OF completion_version ON todo
        WHEN OLD.completion_version IS NOT NEW.completion_version BEGIN
        UPDATE chat SET action_taken=-2 WHERE action_taken=0 AND
          CASE WHEN json_valid(proposal) THEN json_extract(proposal,'$.kind')='checkin-review'
            AND json_extract(proposal,'$.taskId')=NEW.id END;
      END;
      CREATE TRIGGER IF NOT EXISTS clear_obsolete_task_report AFTER UPDATE OF completion_version ON todo
        WHEN OLD.completion_version IS NOT NEW.completion_version AND NEW.reported_done_at IS NOT NULL BEGIN
        UPDATE todo SET reported_done_at=NULL WHERE id=NEW.id;
      END;
      CREATE TRIGGER IF NOT EXISTS removed_checkin_review AFTER DELETE ON todo BEGIN
        UPDATE chat SET action_taken=-2 WHERE action_taken=0 AND
          CASE WHEN json_valid(proposal) THEN json_extract(proposal,'$.kind')='checkin-review'
            AND json_extract(proposal,'$.taskId')=OLD.id END;
      END;
      CREATE TRIGGER IF NOT EXISTS withdrawn_task_report AFTER UPDATE OF reported_done_at ON todo
        WHEN OLD.reported_done_at IS NOT NULL AND NEW.reported_done_at IS NULL BEGIN
        UPDATE chat SET action_taken=-2 WHERE origin='checkin-review' AND action_taken=0 AND
          CASE WHEN json_valid(proposal) THEN json_extract(proposal,'$.taskId')=NEW.id END;
      END;`);
    const activityColumns = new Set(this.db.prepare('PRAGMA table_info(activity)').all().map(c => c.name));
    if (!activityColumns.has('activity_code'))
      this.db.exec('ALTER TABLE activity ADD COLUMN activity_code TEXT');
    if (!activityColumns.has('same_frame_as'))
      this.db.exec('ALTER TABLE activity ADD COLUMN same_frame_as INTEGER');
    if (!activityColumns.has('review_status'))
      this.db.exec('ALTER TABLE activity ADD COLUMN review_status INTEGER NOT NULL DEFAULT 0');
    if (!activityColumns.has('review_revision'))
      this.db.exec('ALTER TABLE activity ADD COLUMN review_revision INTEGER NOT NULL DEFAULT 0');
    if (!activityColumns.has('visual_activity'))
      this.db.exec("ALTER TABLE activity ADD COLUMN visual_activity TEXT NOT NULL DEFAULT ''");
    if (!activityColumns.has('fallback_code'))
      this.db.exec('ALTER TABLE activity ADD COLUMN fallback_code TEXT');
    if (!activityColumns.has('review_retry_at'))
      this.db.exec('ALTER TABLE activity ADD COLUMN review_retry_at INTEGER NOT NULL DEFAULT 0');
    if (!activityColumns.has('review_failures'))
      this.db.exec('ALTER TABLE activity ADD COLUMN review_failures INTEGER NOT NULL DEFAULT 0');
    if (!activityColumns.has('capture_app'))
      this.db.exec("ALTER TABLE activity ADD COLUMN capture_app TEXT NOT NULL DEFAULT ''");
    if (!this.db.prepare('PRAGMA table_info(activity_observation)').all().some(c => c.name === 'origin'))
      this.db.exec("ALTER TABLE activity_observation ADD COLUMN origin TEXT NOT NULL DEFAULT 'live'");
    this.db.exec(`CREATE INDEX IF NOT EXISTS activity_uncoded ON activity(ended) WHERE activity_code IS NULL;
      CREATE INDEX IF NOT EXISTS activity_source_by_time ON activity(source,started,id);
      CREATE INDEX IF NOT EXISTS activity_text_notes_by_activity ON activity_observation(activity_id) WHERE origin IN ('live','archive');
      CREATE INDEX IF NOT EXISTS activity_archived_notes ON activity_observation(activity_id) WHERE origin='archive';
      CREATE INDEX IF NOT EXISTS activity_review_queue ON activity(source, started, id)
        WHERE ${unreviewedActivity} AND ended>started AND review_retry_at=0;
      CREATE INDEX IF NOT EXISTS activity_review_retry ON activity(review_retry_at, started)
        WHERE ${unreviewedActivity} AND ended>started AND review_retry_at>0;
      CREATE INDEX IF NOT EXISTS activity_review_excluded ON activity(id) WHERE review_retry_at=-2;
      CREATE INDEX IF NOT EXISTS activity_needs_review ON activity(ended) WHERE ${awaitingActivityReview}`);
  }

  createPlan(goal, now, duration) {
    const result = this.db
      .prepare('INSERT INTO plans (goal, started, ends) VALUES (?, ?, ?)')
      .run(goal, now, now + duration);
    return { id: Number(result.lastInsertRowid), goal, started: now, ends: now + duration };
  }

  extendPlan(plan, extension) {
    plan.ends += extension;
    this.db.prepare('UPDATE plans SET ends = ? WHERE id = ?').run(plan.ends, plan.id);
  }

  endPlan(id, now) {
    this.db.prepare('UPDATE plans SET ended = ? WHERE id = ? AND ended IS NULL').run(now, id);
  }

  start({ now, app, captureApp = app, title, planId, category, summary = '' }) {
    const result = this.db
      .prepare(
        `
      INSERT INTO activity (started, ended, app, capture_app, title, plan_id, category, summary, activity_code)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
      )
      .run(now, now, app, captureApp, title, planId, category, summary, inferActivity({app, title, category, summary}));
    return Number(result.lastInsertRowid);
  }

  identifyDisplayCapture(id, captureApp) {
    this.db.prepare("UPDATE activity SET capture_app=? WHERE id=? AND source='local'").run(captureApp,id);
  }

  extend(id, end) {
    this.db.prepare('UPDATE activity SET ended = MAX(ended, ?) WHERE id = ?').run(end, id);
  }

  categorize(id, category) {
    if (!editable.has(category)) throw new Error('无效的分类');
    this.db.prepare(`UPDATE activity SET category=?, source='user', fallback_code=NULL,
      activity_code=CASE WHEN activity_code='rest' THEN NULL ELSE activity_code END WHERE id=?`).run(category,id);
  }

  saveAnalysis(id, { category, summary, activityCode, activity: visualName }, activity = null, sampledAt = null) {
    if (!['aligned', 'offplan', 'unknown'].includes(category)) throw new Error('无效的视觉分类');
    const visualActivity = usefulEvidence(visualName || activity);
    const sameEvidence = "source='vision' AND summary=:summary AND app=COALESCE(:app, app) AND visual_activity=:visualActivity";
    this.db.exec('BEGIN');
    try {
      const written = this.db.prepare(`
        UPDATE activity SET category=:category, summary=:summary, app=COALESCE(:app,app), visual_activity=:visualActivity,
          activity_code=CASE WHEN :code IS NOT NULL AND :code<>'unknown' THEN :code
            WHEN review_status=1 AND ${sameEvidence} THEN activity_code ELSE :code END,
          fallback_code=CASE WHEN ${sameEvidence} THEN fallback_code END,
          review_revision=review_revision+CASE WHEN ${sameEvidence} AND activity_code IS :code THEN 0 ELSE 1 END,
          review_retry_at=CASE WHEN ${sameEvidence} THEN review_retry_at ELSE 0 END,
          review_failures=CASE WHEN ${sameEvidence} THEN review_failures ELSE 0 END,
          review_status=CASE WHEN ${sameEvidence} THEN review_status ELSE 0 END, source='vision'
        WHERE id=:id AND source<>'user' AND category<>'rest'`).run({
          id, category, summary, app:activity, visualActivity, code:knownActivity(activityCode) ? activityCode : null,
        }).changes;
      if (written && Number.isSafeInteger(sampledAt)) this.db.prepare(`
        INSERT INTO activity_observation(at,activity_id,app,detail,origin)
        SELECT ?,id,app,?,'live' FROM activity WHERE id=?
        ON CONFLICT(at,activity_id) DO UPDATE SET app=excluded.app,detail=excluded.detail,origin='live'
      `).run(sampledAt,summary,id);
      if (written) this.db.prepare(`
        UPDATE activity_observation SET origin='superseded' WHERE activity_id=? AND origin='archive'
      `).run(id);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  countFrame(id, at, recognized = false, sameFrameAs = null) {
    if (!recognized) this.db.prepare(`
      INSERT OR IGNORE INTO activity_observation(at,activity_id,app,detail,origin)
      VALUES(?,?,'','','capture')`).run(at,id);
    if (Number.isSafeInteger(sameFrameAs) && sameFrameAs !== id)
      this.db.prepare('UPDATE activity SET same_frame_as=? WHERE id=?').run(sameFrameAs, id);
    this.db
      .prepare(
        `INSERT INTO frame_counts(activity_id,day,captured,recognized) VALUES(?,?,?,?)
      ON CONFLICT(activity_id,day) DO UPDATE SET captured=captured+excluded.captured,
      recognized=recognized+excluded.recognized`,
      )
      .run(id, localDay(new Date(at))[0], recognized ? 0 : 1, recognized ? 1 : 0);
  }

  attachArchivedObservation(at, detail) {
    const summary = usefulEvidence(detail).slice(0, 700);
    if (!Number.isSafeInteger(at) || !summary) return false;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const matches = this.db.prepare(`SELECT a.id,a.app,a.source,a.category,o.origin,o.detail
        FROM activity_observation o JOIN activity a ON a.id=o.activity_id
        WHERE o.at=? LIMIT 2`).all(at);
      const row = matches[0];
      // A day counter or a nearby timestamp cannot identify a particular capture.
      const eligible = matches.length === 1 && row.category !== 'rest' && row.source !== 'user' &&
        (row.origin === 'archive' || (row.origin === 'capture' && row.source === 'local'));
      if (eligible && row.detail !== summary) {
        this.db.prepare(`UPDATE activity SET summary=?,source='vision',activity_code=NULL,fallback_code=NULL,
          review_status=0,review_retry_at=0,review_failures=0,review_revision=review_revision+1 WHERE id=?`).run(summary,row.id);
        this.db.prepare(`UPDATE activity_observation SET app=?,detail=?,origin='archive'
          WHERE at=? AND activity_id=?`).run(row.app,summary,at,row.id);
      }
      this.db.exec('COMMIT');
      return eligible && row.detail !== summary;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  activityReviewCandidates(from, to, limit = 12, { includeTimer = false, merge = false } = {}) {
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || !Number.isSafeInteger(limit) || limit < 1) return [];
    const candidates = [];
    const pending = includeTimer ? "source IN ('vision','local') AND " + unreviewedActivity : awaitingActivityReview;
    if (includeTimer) this.fillActivityCodes(from,to);
    const ignored = reviewExclusions(this.setting('preferences'));
    const rows = this.db.prepare(`SELECT ${reviewFields}
      FROM activity WHERE ${pending} AND ended>? AND started<? AND ended>started
      ORDER BY ended DESC,id DESC`).iterate(from,to);
    for (const row of rows) {
      if (excludedFromReview(row,ignored)) continue;
      const evidence = reviewEvidence(row);
      if (evidence && !addReviewCandidate(candidates,row,evidence,merge,Math.min(100,limit))) break;
    }
    return candidates;
  }

  automaticActivityBatch(from, to, { timerFrom, now, preferRetry }) {
    const candidates = [];
    if (from >= to) return { rows:candidates, more:false };
    const ignored = reviewExclusions(this.setting('preferences'));
    const skip = this.db.prepare(`UPDATE activity SET review_retry_at=?
      WHERE id=? AND review_revision=? AND ${unreviewedActivity}`);
    const local = this.db.prepare(`UPDATE activity SET activity_code=? WHERE id=? AND source='local'
      AND activity_code IS NULL AND review_revision=? AND review_status=0`);
    const eligible = `${unreviewedActivity} AND ended>started AND started>=? AND started<?`;
    const pageSize = 128;
    let more = false;
    // Separate source ranges allow the index to seek past timer titles that predate consent.
    // A failed batch rejoins the queue as individual records to isolate bad input.
    for (const retry of preferRetry ? [true,false] : [false,true]) {
      const when = retry ? 'review_retry_at>0 AND review_retry_at<=?' : 'review_retry_at=0';
      const order = retry ? 'review_retry_at, started, id' : 'started, id';
      const select = `SELECT ${reviewFields},review_retry_at FROM activity WHERE ${when} AND ${eligible} AND source=`;
      const args = retry ? [now,from,to,now,Math.max(from,timerFrom),to] : [from,to,Math.max(from,timerFrom),to];
      const page = this.db.prepare(`${select}'vision' UNION ALL ${select}'local'
        ORDER BY ${order} LIMIT ?`).all(...args,pageSize);
      if (!page.length) continue;
      more ||= page.length === pageSize;
      this.db.exec('BEGIN');
      try {
        for (const row of page) {
          const excluded = excludedFromReview(row,ignored);
          if (excluded) {
            skip.run(excluded,row.id,row.revision);
            continue;
          }
          if (row.source === 'local' && row.activity_code === null) {
            const code = inferActivity(row);
            local.run(code,row.id,row.revision);
            if (code !== 'unknown') continue;
          }
          const evidence = reviewEvidence(row);
          if (!evidence) {
            skip.run(-1,row.id,row.revision);
            continue;
          }
          if (!addReviewCandidate(candidates,row,evidence,true,retry ? 1 : 16)) { more = true; break; }
          if (retry) break;
        }
        this.db.exec('COMMIT');
      } catch (error) { this.db.exec('ROLLBACK'); throw error; }
      if (candidates.length) break;
    }
    return { rows:candidates, more };
  }

  deferActivityReviews(candidates, now) {
    const update = this.db.prepare(`UPDATE activity SET review_retry_at=?+60000*(1<<MIN(review_failures,8)),
      review_failures=review_failures+1 WHERE id=? AND review_revision=? AND ${unreviewedActivity} AND source=?`);
    this.db.exec('BEGIN');
    try {
      for (const row of candidates) for (const member of row.members || [row])
        update.run(now,member.id,member.revision,member.source === 'timer' ? 'local' : 'vision');
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  applyActivityReviews(candidates, decisions) {
    const eligible = new Map(candidates.map(row => [row.id,row]));
    const update = this.db.prepare(`UPDATE activity SET activity_code=?,review_status=1
      WHERE id=? AND review_revision=? AND source=? AND ${unreviewedActivity}`);
    let reviewed = 0, classified = 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const decision of decisions) {
        const candidate = eligible.get(decision?.id);
        if (!candidate || !knownActivity(decision.activityCode) || !Number.isSafeInteger(candidate.revision)) continue;
        for (const member of candidate.members || [candidate]) {
          const source = member.source === 'timer' ? 'local' : 'vision';
          const changed = update.run(decision.activityCode,member.id,member.revision,source).changes;
          reviewed += changed;
          if (decision.activityCode !== 'unknown') classified += changed;
        }
      }
      this.db.exec('COMMIT');
      return { reviewed, classified };
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  setting(key, fallback = null) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? JSON.parse(row.value) : fallback;
  }

  setSetting(key, value) {
    if (key === 'preferences') {
      const before = reviewExclusions(this.setting(key));
      const after = reviewExclusions(value);
      if ([...before].some(app => !after.has(app)))
        this.db.exec('UPDATE activity SET review_retry_at=0 WHERE review_retry_at=-2');
    }
    this.db
      .prepare(
        `
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `,
      )
      .run(key, JSON.stringify(value));
  }

  tasks() {
    return this.db
      .prepare(
        `
      SELECT id,title,due,completed,reminded,created,reminder_enabled AS reminderEnabled,completion_version AS version,reported_done_at AS reportedDoneAt FROM todo
      ORDER BY completed IS NOT NULL, due IS NULL, due, created DESC
    `,
      )
      .all();
  }

  noteTaskReported(task,now) {
    return this.db.prepare(`UPDATE todo SET reported_done_at=?
      WHERE id=? AND created=? AND completion_version=? AND completed IS NULL`)
      .run(now,task.id,task.created,task.version).changes===1;
  }

  addTask(title, due, now, reminderEnabled=true) {
    const result = this.db
      .prepare('INSERT INTO todo (title, due, created, reminder_enabled) VALUES (?, ?, ?, ?)')
      .run(title, due, now, Number(reminderEnabled));
    return Number(result.lastInsertRowid);
  }

  updateTask(id, title, due, reminderEnabled) {
    const result = this.db
      .prepare(
        'UPDATE todo SET title = ?, reminded = CASE WHEN due IS ? THEN reminded ELSE NULL END, due = ?, reminder_enabled=COALESCE(?,reminder_enabled) WHERE id = ?',
      )
      .run(title, due, due, reminderEnabled==null ? null : Number(reminderEnabled), id);
    if (!result.changes) throw new Error('这条待办已经移除。');
  }

  removeTask(id) {
    this.db.prepare('DELETE FROM todo WHERE id = ?').run(id);
  }

  completeTask(id, completed, now) {
    this.db.prepare('UPDATE todo SET completed = ? WHERE id = ?').run(completed ? now : null, id);
  }

  dueTasks(now) {
    const ready = this.db
      .prepare(
        'SELECT id,title,due,created,completion_version AS version FROM todo WHERE completed IS NULL AND reminder_enabled=1 AND reminded IS NULL AND due <= ? ORDER BY due',
      )
      .all(now);
    if (ready.length)
      this.db
        .prepare('UPDATE todo SET reminded = ? WHERE completed IS NULL AND reminder_enabled=1 AND reminded IS NULL AND due <= ?')
        .run(now, now);
    return ready;
  }

  upcoming(now, horizon) {
    const rows = this.db
      .prepare(
        `
      SELECT t.id,t.title,t.due,t.created,t.completion_version AS version FROM todo t LEFT JOIN advance_notice a ON a.task_id=t.id AND a.due=t.due
      WHERE t.completed IS NULL AND t.reminder_enabled=1 AND t.due > ? AND t.due <= ? AND t.created < t.due - ? AND a.task_id IS NULL ORDER BY t.due
    `,
      )
      .all(now + 60_000, now + horizon, horizon * 2);
    const record = this.db.prepare('INSERT OR REPLACE INTO advance_notice(task_id,due) VALUES (?,?)');
    for (const t of rows) record.run(t.id, t.due);
    return rows;
  }

  chat() {
    return this.db
      .prepare('SELECT * FROM (SELECT * FROM journal_chat ORDER BY id DESC LIMIT 50) ORDER BY id')
      .all().map(chatRow);
  }

  letter(id) {
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    return chatRow(this.db.prepare('SELECT * FROM chat WHERE id=?').get(id)) || null;
  }

  get letterEditRevision() {
    return this.db.prepare('SELECT revision FROM letter_edits').get().revision;
  }

  get communityRevision() {
    return this.db.prepare('SELECT revision FROM community_edits').get().revision;
  }

  lastZhihuCard() {
    for (const row of this.db.prepare('SELECT proposal FROM public_zhihu_cards ORDER BY id DESC').iterate()) {
      const card=readMessageAttachment(row.proposal);
      if (card) return card;
    }
    return null;
  }

  communityCards(beforeId) {
    const cursor=beforeId!=null;
    if (cursor && (!Number.isSafeInteger(beforeId) || beforeId<=0)) throw new Error('讨论记录的位置无效。');
    const result=[];
    let before=beforeId;
    while (result.length<12) {
      const needed=12-result.length;
      const rows=this.db.prepare(`SELECT * FROM (
        SELECT * FROM public_zhihu_cards UNION ALL SELECT * FROM private_zhihu_cards
      ) ${before?'WHERE id < ?':''} ORDER BY id DESC LIMIT ?`).all(...(before?[before,needed]:[needed]));
      for (const raw of rows) {
        const row=chatRow(raw);
        if (row.proposal?.kind==='zhihu') result.push(this.withDiscussion(row));
        else if (row.proposal?.kind==='zhihu-private') result.push({id:row.id,role:row.role,sent_at:row.sent_at,
          proposal:row.proposal,content:row.proposal.mode==='favorites'?'我的知乎收藏':'本人作品的读者反馈'});
      }
      if (rows.length<needed) break;
      before=rows.at(-1).id;
    }
    return result;
  }

  withDiscussion(row) {
    if (row?.proposal?.kind!=='zhihu') return null;
    const turns=this.db.prepare('SELECT mode,text,reply,questions FROM zhihu_discussion_turn WHERE card_id=? ORDER BY id').all(row.id);
    return {...row,discussion:turns.map(turn=>({...turn,questions:JSON.parse(turn.questions)}))};
  }

  publicQuestion(url) {
    const row=this.db.prepare(`SELECT * FROM public_zhihu_cards WHERE json_extract(proposal,'$.mode')='discuss'
      AND json_extract(proposal,'$.sampleDate') IS NULL AND json_extract(proposal,'$.entries[0].url')=?
      ORDER BY id DESC LIMIT 1`).get(url);
    return chatRow(row) || null;
  }

  answersForQuestion(id) {
    const row=this.db.prepare(`SELECT * FROM public_zhihu_cards WHERE json_extract(proposal,'$.discussionId')=?
        AND json_extract(proposal,'$.mode')='answers' AND json_array_length(proposal,'$.entries')>0
      ORDER BY id DESC LIMIT 1`).get(id);
    return this.withDiscussion(chatRow(row));
  }

  saveDiscussionTurn(id,turn) {
    this.db.prepare('INSERT INTO zhihu_discussion_turn(card_id,mode,text,reply,questions) VALUES (?,?,?,?,?)')
      .run(id,turn.mode,turn.text,turn.reply,JSON.stringify(turn.questions));
  }

  // Pages use immutable message IDs so arrivals after a click cannot shift its boundary.
  letterPage(direction, cursor, first) {
    if (!['before','after','refresh'].includes(direction) || !Number.isSafeInteger(cursor) || cursor <= 0)
      throw new Error('这页来信的位置无效。');
    let rows;
    if (direction === 'refresh') {
      if (!Number.isSafeInteger(first) || first <= 0 || first > cursor) throw new Error('这页来信的位置无效。');
      rows = this.db.prepare('SELECT * FROM journal_chat WHERE id BETWEEN ? AND ? ORDER BY id LIMIT 50').all(first,cursor);
    } else if (direction === 'before') {
      rows = this.db.prepare('SELECT * FROM journal_chat WHERE id < ? ORDER BY id DESC LIMIT 50').all(cursor).reverse();
    } else {
      rows = this.db.prepare('SELECT * FROM journal_chat WHERE id > ? ORDER BY id LIMIT 50').all(cursor);
    }
    return {rows:rows.map(chatRow), hasOlder:this.hasEarlierLetters(rows[0]?.id), revision:this.letterEditRevision};
  }

  hasEarlierLetters(id) {
    return id != null && !!this.db.prepare('SELECT 1 FROM journal_chat WHERE id < ? LIMIT 1').get(id);
  }

  addMessage(role, content, proposal = null, origin = role==='user'?'user':'chat') {
    const attachment = role === 'assistant' ? messageAttachment(proposal) : null;
    const written=this.db
      .prepare('INSERT INTO chat (role, content, proposal, sent_at, origin) VALUES (?, ?, ?, ?, ?)')
      .run(role, content, attachment && JSON.stringify(attachment), Date.now(), origin);
    return Number(written.lastInsertRowid);
  }

  updateZhihuMessage(id,content,card) {
    this.db.prepare("UPDATE chat SET content=?,proposal=? WHERE id=? AND role='assistant'")
      .run(content,JSON.stringify(messageAttachment(card)),id);
  }

  tagCommunityRequest(id) {
    this.db.prepare("UPDATE chat SET origin='community-request' WHERE id=? AND role='user' AND origin='user'").run(id);
  }

  codexDraft(id) {
    if (!Number.isSafeInteger(id) || id<=0) throw new Error('请选择聊天中的委托草稿。');
    const row=this.db.prepare("SELECT action_taken,proposal FROM chat WHERE id=? AND role='assistant'").get(id);
    const card=readMessageAttachment(row?.proposal);
    if (card?.kind==='codex' &&
        ((!row.action_taken && card.prompt) || (row.action_taken===1 && card.jobId && card.turnId))) return card;
    throw new Error('这条消息没有可派发的 Codex 草稿。');
  }

  bindCodexDraft(id,jobId,turnId,prompt) {
    const card=messageAttachment({kind:'codex',jobId,turnId});
    const changed=this.db.prepare("UPDATE chat SET content=?,proposal=?,action_taken=1 WHERE id=? AND role='assistant' AND action_taken=0")
      .run('已交给 Codex：'+prompt.split(/\r?\n/)[0].slice(0,150),JSON.stringify(card),id);
    if (changed.changes!==1) throw new Error('委托草稿已发生变化，请从原消息查看。');
  }

  reviseCodexReceipt(job,content) {
    // Dispatched drafts also carry the job and turn IDs. Only rewrite the
    // original, system-formatted result message for this turn.
    const prefix='Codex · '+job.title+' · ';
    return this.db.prepare(`UPDATE chat SET content=?,origin='receipt'
      WHERE role='assistant' AND action_taken=0 AND instr(content,?)=1
      AND CASE WHEN json_valid(proposal) THEN json_extract(proposal,'$.kind')='codex'
        AND json_extract(proposal,'$.jobId')=? AND json_extract(proposal,'$.turnId')=? END`)
      .run(content,prefix,job.id,job.turnId).changes;
  }

  recordTask({ title, due, reminderEnabled }, now, userText) {
    if (typeof title!=='string' || !title.trim() || title.length>180) throw new Error('请告诉我待办的名称。');
    if (due !== null && (!Number.isFinite(due) || due <= now)) throw new Error('提醒时间已过，请换个时间。');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (userText) this.addMessage('user', userText);
      const existing = this.db.prepare('SELECT id,reminder_enabled FROM todo WHERE title=? AND due IS ? AND completed IS NULL ORDER BY id LIMIT 1').get(title,due);
      const id = existing?.id ?? this.addTask(title, due, now, reminderEnabled!==false);
      if (existing && typeof reminderEnabled==='boolean' && Boolean(existing.reminder_enabled)!==reminderEnabled)
        this.updateTask(id,title,due,reminderEnabled);
      this.setSetting('lastTask', id);
      this.setSetting('pendingReminder', null);
      const enabled = reminderEnabled ?? (existing ? Boolean(existing.reminder_enabled) : true);
      const receiptText = (existing ? '手帐里已有这项安排。' : '已写入手帐。') +
        (due ? enabled ? '看山运行时会在约定时间提醒你。' : '已保留安排时间，到点提醒已关闭。' : '');
      const {version} = this.db.prepare('SELECT completion_version AS version FROM todo WHERE id=?').get(id);
      this.addMessage('assistant',receiptText,{receipt:id,title,due,version,...(existing && {existing:true})},'receipt');
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  undoReceipt(messageId) {
    this.db.exec('BEGIN');
    try {
      const row = this.db
        .prepare("SELECT proposal FROM chat WHERE id=? AND role='assistant' AND action_taken=0")
        .get(messageId);
      const receipt = readMessageAttachment(row?.proposal);
      if (receipt?.kind !== 'receipt' || receipt.existing) throw new Error('没有可撤回的日程回执。');
      const removed = this.db
        .prepare('DELETE FROM todo WHERE id=? AND title=? AND due IS ? AND completed IS NULL AND (? IS NULL OR completion_version=?)')
        .run(receipt.receipt, receipt.title, receipt.due, receipt.version ?? null, receipt.version ?? null);
      if (!removed.changes) throw new Error('这件事已经变动，请在手帐里查看。');
      this.db.prepare('UPDATE chat SET action_taken=-1 WHERE id=?').run(messageId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  resolveProposal(id, accepted, now) {
    this.db.exec('BEGIN');
    try {
      const row = this.db
        .prepare("SELECT proposal FROM chat WHERE id = ? AND role = 'assistant' AND action_taken = 0")
        .get(id);
      if (row) {
        const proposal = readMessageAttachment(row.proposal);
        if (proposal?.kind !== 'task-proposal') throw new Error('这条消息里没有待确认的日程。');
        if (accepted) {
          for (const { title, due, reminderEnabled } of proposal.items) {
            if (due !== null && due <= now) throw new Error('建议的提醒时间已过，请重新安排。');
            this.setSetting('lastTask', this.addTask(title, due, now, reminderEnabled!==false));
          }
        }
        this.db.prepare('UPDATE chat SET action_taken = ? WHERE id = ?').run(accepted ? 1 : -1, id);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  foregroundTiming(from, to) {
    const rows = this.db.prepare(`SELECT started, ended, app FROM activity
      WHERE source='local' AND category<>'rest' AND started<? AND ended>? AND ended>started
      ORDER BY started,id`).iterate(to, from);
    let coveredUntil = from;
    const usage = new Map();
    for (const row of rows) {
      const start = Math.max(coveredUntil, row.started);
      const end = Math.min(to, row.ended);
      if (end <= start) continue;
      coveredUntil = end;
      usage.set(row.app, (usage.get(row.app) || 0) + end - start);
    }
    return { from, to, apps: [...usage.entries()].sort((a,b) => b[1] - a[1]).slice(0,16)
      .map(([app, ms]) => ({app, seconds:Math.round(ms / 1000)})) };
  }

  overview(from, to) {
    const rows = this.db.prepare(`SELECT a.started, a.ended, a.app, a.title, a.summary, a.category, p.goal
      FROM activity a LEFT JOIN plans p ON p.id=a.plan_id
      WHERE a.started < ? AND a.ended > ? AND a.ended > a.started ORDER BY a.started, a.id`).iterate(to, from);
    const activities = new Map();
    const buckets = new Map();
    const width = Math.max(60_000, Math.ceil((to - from) / 24));
    let coveredUntil = from;
    let covered = 0;
    const addSample = (buckets, at, detail, app) => {
      const slot = Math.floor((at - from) / width);
      const samples = buckets.get(slot) || [];
      if (detail === samples.at(-1)?.detail) return;
      if (samples.length === 3) samples.pop();
      samples.push({ at: new Date(at).toLocaleString('zh-CN'), detail: detail.slice(0,200), app });
      buckets.set(slot, samples);
    };
    for (const row of rows) {
      const start = Math.max(from, row.started, coveredUntil);
      const end = Math.min(to, row.ended);
      if (end <= start) continue;
      const duration = end - start;
      coveredUntil = end;
      covered += duration;
      const key = JSON.stringify([row.app, row.category, row.goal]);
      const activity = activities.get(key) || { app: row.app, category: row.category, goal: row.goal, ms: 0 };
      activity.ms += duration;
      activities.set(key, activity);
      addSample(buckets,start,row.summary || row.title || row.app,row.app);
    }
    const visual = new Map();
    for (const row of this.db.prepare("SELECT at,detail,app FROM activity_observation WHERE at BETWEEN ? AND ? AND detail<>'' ORDER BY at")
      .iterate(from,to)) addSample(visual,row.at,row.detail,row.app);
    for (const [slot,samples] of visual) buckets.set(slot,samples);
    const byTime = [...activities.values()].sort((a, b) => b.ms - a.ms);
    return {
      recordedSeconds: Math.round(covered / 1000),
      unrecordedSeconds: Math.round(Math.max(0, to - from - covered) / 1000),
      activities: byTime.slice(0, 32).map(({ ms, ...item }) => ({ ...item, seconds: Math.round(ms / 1000) })),
      otherSeconds: Math.round(byTime.slice(32).reduce((sum, item) => sum + item.ms, 0) / 1000),
      observations: [...buckets.entries()].sort(([a],[b])=>a-b).flatMap(([,samples])=>samples),
    };
  }

  totals(from, to) {
    const totals = Object.fromEntries(Object.keys(categories).map((key) => [key, 0]));
    for (const entry of this.db.prepare(`
      SELECT category, SUM(MIN(ended, ?) - MAX(started, ?)) AS milliseconds
      FROM activity WHERE ended > ? AND started < ? AND ended > started GROUP BY category
    `).all(to, from, from, to)) totals[entry.category] = entry.milliseconds;
    return totals;
  }

  fillActivityCodes(from, to) {
    const overlap = 'ended > ? AND started < ? AND ended > started';
    const legacy = this.db.prepare(
      'SELECT id, app, title, category, summary FROM activity WHERE activity_code IS NULL AND fallback_code IS NULL AND ' + overlap,
    ).all(from, to);
    if (legacy.length) {
      // A local display fallback must not consume the visual evidence's chance of a model review.
      const update = this.db.prepare(`UPDATE activity SET
        activity_code=CASE WHEN source<>'vision' THEN ? ELSE NULL END,
        fallback_code=? WHERE id=? AND activity_code IS NULL AND fallback_code IS NULL`);
      this.db.exec('BEGIN');
      try {
        for (const row of legacy) {
          const code = inferActivity(row);
          update.run(code, code, row.id);
        }
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    }
  }

  activitySummary(from, to) {
    this.fillActivityCodes(from, to);
    const rows = this.db.prepare(`
      SELECT id, started, ended, source, app, same_frame_as,
        CASE WHEN category='rest' THEN 'rest' ELSE COALESCE(activity_code,fallback_code) END AS activity_code
      FROM activity WHERE ended>? AND started<? AND ended>started ORDER BY started, id
    `).iterate(from, to);
    return summarizeActivities(rows, from, to);
  }

  chatReport(from,to,{observationSince,blockedApps}) {
    const report=this.report(from,to);
    report.rows=report.rows.flatMap(row=>{
      if (excludedFromReview(row,blockedApps)!==0) return [];
      if (row.source==='vision' && row.started>=observationSince) return [row];
      // A display caption may have replaced the application name. Only the
      // original process is suitable for an entry shared as foreground time.
      const app=row.capture_app || (row.source==='local' ? row.app : '');
      return app && app!=='桌面画面' ? [{...row,app,summary:''}] : [];
    });
    return report;
  }

  report(from, to, grouped = false) {
    const overlap = 'a.ended > ? AND a.started < ? AND a.ended > a.started';
    const rows = this.db
      .prepare(
        `
      SELECT a.*, p.goal ${grouped ? ', COALESCE(f.captured,0) AS captured, COALESCE(f.recognized,0) AS recognized' : ''}
      FROM activity a LEFT JOIN plans p ON p.id = a.plan_id
      ${grouped ? 'LEFT JOIN frame_counts f ON f.activity_id=a.id AND f.day=?' : ''}
      WHERE ${overlap} ORDER BY a.started DESC, a.id DESC ${grouped ? '' : 'LIMIT 200'}
    `,
      )
      .all(...(grouped ? [localDay(new Date(from))[0], from, to] : [from, to]))
      .map((row) => ({
        ...row,
        started: Math.max(row.started, from),
        ended: Math.min(row.ended, to),
      }));
    const totals = this.totals(from, to);
    if (!grouped) return { rows, totals };
    const blocks = [];
    const applications = new Map();
    for (const row of rows) {
      const duration = row.ended - row.started;
      applications.set(row.app, (applications.get(row.app) || 0) + duration);
      const last = blocks.at(-1);
      const idle = row.source === 'local' && !row.title && Boolean(row.summary);
      // Rows arrive newest first. Allow brief unrecorded gaps but count only recorded time.
      if (
        last &&
        last.app === row.app &&
        last.planId === row.plan_id &&
        last.idle === idle &&
        last.started - row.ended <= 60_000
      ) {
        last.started = row.started;
        last.duration += duration;
        last.captured += row.captured;
        last.recognized += row.recognized;
        if (!last.summary) last.summary = row.summary;
      } else {
        blocks.push({
          app: row.app,
          started: row.started,
          ended: row.ended,
          duration,
          captured: row.captured,
          recognized: row.recognized,
          goal: row.goal,
          planId: row.plan_id,
          idle,
          title: row.title,
          summary: row.summary,
        });
      }
    }
    const topApps = [...applications].sort((a, b) => b[1] - a[1]).slice(0, 3);
    return { blocks, topApps, totals };
  }

  close() {
    this.db.close();
  }
}

module.exports = { Timeline, categories, localDay };
