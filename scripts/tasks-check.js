'use strict';
/**
 * v0.4 统一任务系统验收（零依赖，Node >= 18）：
 * 跨端同数据、SSE 实时事件、状态机、依赖接力、两成员协作+交叉审核+审批归档、
 * 幂等不重复执行、预算闸门、未批准写入被拒（工具桥回归在 verify.sh）。
 * 用法：node scripts/tasks-check.js <port> [phase]
 *   phase=main（默认）跑全流程并把关键任务 id 写到 stdout 最后一行 TASK_ID=...
 *   phase=after-restart <taskId> 验证重启后任务/日志/审批保留
 */
const http = require('http');

const PORT = Number(process.argv[2] || 3100);
const PHASE = process.argv[3] || 'main';
const BASE = `http://127.0.0.1:${PORT}`;
let failures = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
}
async function api(path, opts = {}) {
  const res = await fetch(BASE + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
const post = (path, body, headers) =>
  api(path, { method: 'POST', body: JSON.stringify(body || {}), headers });

function collectSse(ms) {
  return new Promise((resolve) => {
    const events = [];
    const req = http.get(`${BASE}/api/events`, (res) => {
      let buf = '';
      res.on('data', (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const line = buf.slice(0, idx); buf = buf.slice(idx + 2);
          if (line.startsWith('data: ')) {
            try { events.push(JSON.parse(line.slice(6))); } catch { /* ignore */ }
          }
        }
      });
    });
    req.on('error', () => {});
    setTimeout(() => { req.destroy(); resolve(events); }, ms);
  });
}

async function main() {
  if (PHASE === 'after-restart') {
    const id = process.argv[4];
    const { data } = await api(`/api/tasks/${id}`);
    check('重启后任务保留', data.task && data.task.status === 'done');
    check('重启后日志保留', data.task && data.task.logs.length >= 3);
    check('重启后审批记录保留', data.task && data.task.approvals.length >= 2);
    check('重启后交付物保留', data.task && data.task.deliverables.length >= 1);
    process.exit(failures ? 1 : 0);
  }

  // SSE 先连上，后面验证实时事件 + 快照
  const ssePromise = collectSse(6000);
  await new Promise((r) => setTimeout(r, 300));

  // 1. 建任务（客户端 A）→ 另一客户端读到同一任务（模拟跨端）
  const created = await post('/api/tasks', {
    title: '协作测试：写一页说明', goal: '产出可核验文本',
    assignee: 'GPT', reviewer: 'DeepSeek', priority: 'high',
  }, { 'Idempotency-Key': 'verify-create-1' });
  check('创建任务 201', created.status === 201);
  const task = created.data.task;
  const dup = await post('/api/tasks', { title: '重复提交' },
    { 'Idempotency-Key': 'verify-create-1' });
  check('重复创建幂等（同一任务）', dup.data.idempotent === true && dup.data.task.id === task.id);
  const otherClient = await api('/api/tasks');
  check('另一客户端读到同一任务（跨端同数据）',
    otherClient.data.tasks.some((t) => t.id === task.id));
  check('任务字段齐全', Boolean(task.id && task.title && task.assignee &&
    Array.isArray(task.dependsOn) && Array.isArray(task.logs) &&
    Array.isArray(task.deliverables) && Array.isArray(task.approvals) && task.budget.maxRounds));

  // 2. 状态机：非法迁移拒绝
  const illegal = await post(`/api/tasks/${task.id}/transition`, { to: 'done' });
  check('非法迁移 todo→done 被拒', illegal.status === 409);

  // 3. 依赖：下游前置未交付不能开始；交付后自动接力
  const downstream = (await post('/api/tasks', {
    title: '接力任务：审核说明', assignee: 'Gemini', dependsOn: [task.id], autoStart: true,
  })).data.task;
  const early = await post(`/api/tasks/${downstream.id}/execute`, {});
  check('前置未交付执行被拒', early.status === 409);

  // 4. 两成员协作：GPT 执行（演示模式如实标注）→ 交付进待审批 → DeepSeek 交叉审核
  const exec1 = await post(`/api/tasks/${task.id}/execute`, {},
    { 'Idempotency-Key': 'verify-exec-1' });
  check('成员执行后进待审批', exec1.data.task.status === 'review');
  check('交付物含成果+证据', exec1.data.task.deliverables.length === 1 &&
    Boolean(exec1.data.task.deliverables[0].summary) &&
    Boolean(exec1.data.task.deliverables[0].evidence));
  check('演示模式如实标注', exec1.data.task.deliverables[0].demo === true);
  const execDup = await post(`/api/tasks/${task.id}/execute`, {},
    { 'Idempotency-Key': 'verify-exec-1' });
  check('重复执行幂等不重复跑', execDup.data.idempotent === true &&
    execDup.data.task.roundsUsed === 1);
  // 交叉审核自动触发（reviewer 已指派），等它落记录
  let reviewed = null;
  for (let i = 0; i < 20; i++) {
    const { data } = await api(`/api/tasks/${task.id}`);
    if (data.task.approvals.some((a) => a.kind === 'cross-review' && a.by === 'DeepSeek')) {
      reviewed = data.task; break;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  check('交叉审核意见入审批记录', Boolean(reviewed));

  // 5. 审批通过归档 → 依赖接力自动开工下游
  const viewed = reviewed.deliverables.at(-1);
  const approved = await post(`/api/tasks/${task.id}/approve`,
    { note: '验收通过', deliverableVersion: viewed.version, deliverableHash: viewed.hash });
  check('审批通过已交付', approved.data.task.status === 'done');
  let relayed = null;
  for (let i = 0; i < 20; i++) {
    const { data } = await api(`/api/tasks/${downstream.id}`);
    if (['doing', 'review'].includes(data.task.status)) { relayed = data.task; break; }
    await new Promise((r) => setTimeout(r, 300));
  }
  check('依赖接力自动开工', Boolean(relayed), relayed && relayed.status);

  // 6. 预算闸门：maxRounds=1 的任务第二轮自动阻塞
  const budgetTask = (await post('/api/tasks', {
    title: '预算闸门测试', assignee: 'GPT', maxRounds: 1,
  })).data.task;
  const budgetExec = await post(`/api/tasks/${budgetTask.id}/execute`, {});
  const bd = budgetExec.data.task.deliverables.at(-1);
  await post(`/api/tasks/${budgetTask.id}/reject`,
    { note: '重做', deliverableVersion: bd.version, deliverableHash: bd.hash });
  const over = await post(`/api/tasks/${budgetTask.id}/execute`, {});
  check('超最大轮次自动阻塞', over.status === 409 &&
    over.data.task.status === 'blocked' && /最大轮次/.test(over.data.task.blockedReason));

  // 7. 组织结构接口
  const org = await api('/api/org');
  check('组织结构可查（协调员+成员）', org.data.org.some((o) => o.coordinator) &&
    org.data.org.length >= 5);

  // 8. SSE 快照 + 实时任务事件
  const events = await ssePromise;
  check('SSE 连接发全量快照', events.some((e) => e.type === 'snapshot'));
  check('SSE 实时推送任务变更', events.some((e) => e.type === 'task' && e.task.id === task.id));

  console.log('TASK_ID=' + task.id);
  process.exit(failures ? 1 : 0);
}
main().catch((err) => { console.error('tasks-check error:', err); process.exit(1); });
