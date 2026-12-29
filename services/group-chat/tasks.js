'use strict';
/**
 * 统一任务系统（v0.4）：服务端单一事实源，群聊 / 看板 / 3D / 手机读同一份数据。
 *
 * 存储：优先 node:sqlite（Node >= 22.5，零依赖），数据文件 TASK_DB
 * （默认 ./data/tasks.db，Docker 卷持久化）；sqlite 不可用时回退 JSON 文件
 * （TASK_DB + '.json'）并在启动日志与 /health 里明说，绝不假装用了 SQLite。
 *
 * 状态机：todo 待执行 → doing 执行中 → review 待审批 → done 已交付；
 * 另有 blocked 阻塞 / failed 失败 / cancelled 取消。非法迁移拒绝并说明。
 * 执行成功 ≠ 交付：必须提交交付物（成果+证据）进待审批，审核通过才归档。
 * 幂等：创建/执行/交付可带 idempotencyKey，重复提交返回原结果不重复执行。
 * 预算闸门：maxRounds / maxRetries 超限自动阻塞并说明，防互相聊天无产出。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const STATUSES = ['todo', 'doing', 'blocked', 'review', 'done', 'failed', 'cancelled'];
const STATUS_LABEL = {
  todo: '待执行', doing: '执行中', blocked: '阻塞', review: '待审批',
  done: '已交付', failed: '失败', cancelled: '取消',
};
// 合法迁移表（force 可越过依赖检查，但不能越过终态与待审批交付门槛）
const TRANSITIONS = {
  todo: ['doing', 'blocked', 'cancelled'],
  doing: ['blocked', 'review', 'failed', 'cancelled', 'todo'],
  blocked: ['todo', 'doing', 'cancelled', 'failed'],
  review: ['done', 'doing', 'cancelled'],
  failed: ['todo', 'cancelled'],
  done: [],
  cancelled: ['todo'],
};

class TaskStore {
  constructor(dbPath) {
    this.dbPath = dbPath;
    this.tasks = new Map();
    this.idempotency = new Map(); // key -> {taskId, action, at}
    this.backend = 'json';
    this.sqlite = null;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    try {
      const { DatabaseSync } = require('node:sqlite');
      this.sqlite = new DatabaseSync(dbPath);
      this.sqlite.exec(
        'CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at TEXT NOT NULL);' +
        'CREATE TABLE IF NOT EXISTS idempotency (key TEXT PRIMARY KEY, data TEXT NOT NULL);');
      this.backend = 'sqlite';
      for (const row of this.sqlite.prepare('SELECT data FROM tasks').all()) {
        const t = JSON.parse(row.data); this.tasks.set(t.id, t);
      }
      for (const row of this.sqlite.prepare('SELECT key, data FROM idempotency').all()) {
        this.idempotency.set(row.key, JSON.parse(row.data));
      }
    } catch (err) {
      this.sqlite = null;
      this.backend = 'json';
      this.jsonPath = dbPath + '.json';
      try {
        const parsed = JSON.parse(fs.readFileSync(this.jsonPath, 'utf8'));
        for (const t of parsed.tasks || []) this.tasks.set(t.id, t);
        for (const [k, v] of Object.entries(parsed.idempotency || {})) this.idempotency.set(k, v);
      } catch { /* 首次运行：空白开始 */ }
      console.log(`[tasks] node:sqlite 不可用（${err.message}），回退 JSON 文件存储：${this.jsonPath}`);
    }
  }

  persist(task) {
    if (this.sqlite) {
      this.sqlite.prepare(
        'INSERT INTO tasks (id, data, updated_at) VALUES (?, ?, ?) ' +
        'ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')
        .run(task.id, JSON.stringify(task), task.updatedAt);
    } else {
      this.persistJson();
    }
  }
  persistJson() {
    const tmp = this.jsonPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({
      tasks: [...this.tasks.values()],
      idempotency: Object.fromEntries(this.idempotency),
    }, null, 2));
    fs.renameSync(tmp, this.jsonPath);
  }
  rememberKey(key, value) {
    if (!key) return;
    this.idempotency.set(key, value);
    if (this.sqlite) {
      this.sqlite.prepare(
        'INSERT INTO idempotency (key, data) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data')
        .run(key, JSON.stringify(value));
    } else this.persistJson();
  }
  seenKey(key) { return key ? this.idempotency.get(key) : undefined; }

  list() {
    return [...this.tasks.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  get(id) { return this.tasks.get(id); }

  create(input, actor) {
    const now = new Date().toISOString();
    const task = {
      id: 't_' + crypto.randomBytes(6).toString('hex'),
      title: String(input.title || '').trim().slice(0, 200),
      goal: String(input.goal || '').slice(0, 4000),
      assignee: String(input.assignee || '').slice(0, 60),
      collaborators: Array.isArray(input.collaborators) ? input.collaborators.map(String).slice(0, 12) : [],
      reviewer: String(input.reviewer || '').slice(0, 60),
      priority: ['low', 'normal', 'high', 'urgent'].includes(input.priority) ? input.priority : 'normal',
      dueAt: input.dueAt || null,
      dependsOn: Array.isArray(input.dependsOn) ? input.dependsOn.map(String) : [],
      discussionId: input.discussionId ? Number(input.discussionId) : null,
      autoStart: Boolean(input.autoStart),
      status: 'todo',
      blockedReason: '',
      budget: {
        maxRounds: Math.max(1, Number(input.maxRounds) || 6),
        maxRetries: Math.max(0, input.maxRetries === undefined ? 2 : Number(input.maxRetries) || 0),
        tokenBudget: Number(input.tokenBudget) || null,
      },
      roundsUsed: 0,
      retriesUsed: 0,
      logs: [],
      deliverables: [],
      approvals: [],
      createdBy: actor || '老板',
      createdAt: now,
      updatedAt: now,
    };
    if (!task.title) throw httpError(400, '任务标题必填');
    for (const dep of task.dependsOn) {
      if (!this.tasks.has(dep)) throw httpError(400, `前置任务不存在：${dep}`);
    }
    this.log(task, actor, '创建任务' + (task.assignee ? `，负责人 ${task.assignee}` : ''));
    this.tasks.set(task.id, task);
    this.persist(task);
    return task;
  }

  log(task, actor, text) {
    task.logs.push({ at: new Date().toISOString(), by: actor || '系统', text: String(text).slice(0, 2000) });
    if (task.logs.length > 500) task.logs = task.logs.slice(-500);
    task.updatedAt = new Date().toISOString();
  }
  touch(task) { task.updatedAt = new Date().toISOString(); this.persist(task); }

  unmetDeps(task) {
    return task.dependsOn
      .map((id) => this.tasks.get(id))
      .filter((t) => !t || t.status !== 'done')
      .map((t) => (t ? `${t.id}（${t.title}，${STATUS_LABEL[t.status]}）` : '未知任务'));
  }

  transition(task, to, opts = {}) {
    if (!STATUSES.includes(to)) throw httpError(400, `未知状态：${to}`);
    if (task.status === to) return task; // 幂等：重复迁移到同一状态不重复执行
    if (!TRANSITIONS[task.status].includes(to)) {
      throw httpError(409,
        `非法状态迁移：${STATUS_LABEL[task.status]} → ${STATUS_LABEL[to]}。` +
        `当前状态可去：${TRANSITIONS[task.status].map((s) => STATUS_LABEL[s]).join('、') || '（终态）'}`);
    }
    if (to === 'doing' && !opts.force) {
      const unmet = this.unmetDeps(task);
      if (unmet.length) {
        throw httpError(409, `前置任务未交付，不能开始：${unmet.join('；')}。确需越过请传 force 并留痕。`);
      }
    }
    if (to === 'done' && !task.deliverables.length) {
      throw httpError(409, '没有交付物不能归档已交付：先提交成果+证据进待审批。');
    }
    const from = task.status;
    task.status = to;
    task.blockedReason = to === 'blocked' ? String(opts.reason || '未说明原因').slice(0, 500) : '';
    this.log(task, opts.actor,
      `状态 ${STATUS_LABEL[from]} → ${STATUS_LABEL[to]}` +
      (opts.reason ? `：${opts.reason}` : '') + (opts.force ? '（force 越过依赖检查）' : ''));
    this.touch(task);
    return task;
  }

  deliver(task, input, actor) {
    if (!['doing', 'blocked'].includes(task.status)) {
      throw httpError(409, `只有执行中/阻塞的任务能提交交付物，当前是${STATUS_LABEL[task.status]}`);
    }
    const summary = String(input.summary || '').trim();
    const evidence = String(input.evidence || '').trim();
    if (!summary || !evidence) {
      throw httpError(400, '交付物必须含成果 summary 与证据 evidence（文件/提交/输出/链接），执行成功不等于交付');
    }
    const item = {
      id: 'd_' + crypto.randomBytes(4).toString('hex'),
      by: actor || task.assignee || '成员',
      summary: summary.slice(0, 20000),
      evidence: evidence.slice(0, 4000),
      files: Array.isArray(input.files) ? input.files.map(String).slice(0, 50) : [],
      // 证据分开标注（v0.4.1）：模型自述 vs 程序验证（工具桥真实执行记录）
      claimedEvidence: String(input.claimedEvidence || evidence).slice(0, 1000),
      programEvidence: String(input.programEvidence ||
        '未经程序验证：无工具执行记录，证据仅为提交者自述').slice(0, 2000),
      toolRecords: Array.isArray(input.toolRecords) ? input.toolRecords.slice(0, 20) : [],
      verified: Boolean(input.verified),
      demo: Boolean(input.demo),
      at: new Date().toISOString(),
    };
    task.deliverables.push(item);
    task.status = 'review';
    task.blockedReason = '';
    this.log(task, item.by, `提交交付物进待审批${item.demo ? '（演示模式产出）' : ''}` +
      `${item.verified ? '（含程序验证工具记录）' : '（未经程序验证）'}：${summary.slice(0, 120)}`);
    this.touch(task);
    return item;
  }

  approve(task, input, actor) {
    if (task.status !== 'review') throw httpError(409, `只有待审批任务能审批，当前是${STATUS_LABEL[task.status]}`);
    const verdict = input.verdict === 'reject' ? 'reject' : 'approve';
    const record = {
      by: actor || '老板', verdict, note: String(input.note || '').slice(0, 2000),
      kind: 'approval', at: new Date().toISOString(),
    };
    task.approvals.push(record);
    task.status = verdict === 'approve' ? 'done' : 'doing';
    this.log(task, record.by,
      verdict === 'approve' ? '审批通过，已交付归档' : `审批驳回，退回执行中${record.note ? '：' + record.note : ''}`);
    this.touch(task);
    return record;
  }

  crossReview(task, input, actor) {
    const opinion = String(input.opinion || '').trim();
    if (!opinion) throw httpError(400, '交叉审核意见必填');
    const record = {
      by: actor || input.by || '审核员', verdict: input.verdict || 'comment',
      note: opinion.slice(0, 4000), kind: 'cross-review', demo: Boolean(input.demo),
      at: new Date().toISOString(),
    };
    task.approvals.push(record);
    this.log(task, record.by, `交叉审核（${record.verdict}）：${opinion.slice(0, 160)}`);
    this.touch(task);
    return record;
  }

  /** 预算闸门：返回 null 可继续，返回字符串为超限原因（调用方应阻塞任务）。 */
  budgetGate(task) {
    if (task.roundsUsed >= task.budget.maxRounds) {
      return `已达最大轮次 ${task.budget.maxRounds}，自动阻塞防空转；调大 maxRounds 或人工接手后恢复`;
    }
    return null;
  }
}

function httpError(code, message) {
  const err = new Error(message);
  err.statusCode = code;
  return err;
}

module.exports = { TaskStore, STATUSES, STATUS_LABEL, TRANSITIONS, httpError };
