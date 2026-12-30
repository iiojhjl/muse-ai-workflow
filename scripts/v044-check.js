'use strict';
/**
 * v0.4.4 审批版本强制验收（零依赖）：
 * 审批必须提交用户实际查看的交付物 version+hash——缺失 400、
 * 与最新不一致 409 带当前版本信息，批准/驳回同受约束。
 * 双客户端模拟电脑+手机同时操作（非真机）：两端同看 v1，
 * 手机先交新交付物 v2，电脑用旧版本审批被拒，刷新看 v2 后重审成功。
 * 真机（Windows/手机浏览器）不在本脚本范围，见 field-test-checklist。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'v044-'));
const TOKEN = 'v044-test-token';
let pass = 0, fail = 0;
function check(name, ok, extra = '') {
  if (ok) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${extra}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 两个独立客户端：各自维护「实际查看的版本」，模拟电脑与手机同时打开审批
function client(name, port) {
  return {
    name, viewed: null,
    async req(method, p, body) {
      const res = await fetch(`http://127.0.0.1:${port}${p}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, data: await res.json().catch(() => ({})) };
    },
    async openApproval(taskId) { // 打开审批详情：记录所看 version+hash
      const r = await this.req('GET', `/api/tasks/${taskId}`);
      const d = r.data.task.deliverables.at(-1);
      this.viewed = d ? { version: d.version, hash: d.hash } : null;
      return r.data.task;
    },
    approve(taskId, note) {
      return this.req('POST', `/api/tasks/${taskId}/approve`,
        { note, deliverableVersion: this.viewed.version, deliverableHash: this.viewed.hash });
    },
    reject(taskId, note) {
      return this.req('POST', `/api/tasks/${taskId}/reject`,
        { note, deliverableVersion: this.viewed.version, deliverableHash: this.viewed.hash });
    },
  };
}
(async () => {
  const chatPort = 3800 + Math.floor(Math.random() * 200);
  const env = { ...process.env, PORT: String(chatPort),
    DATA_FILE: path.join(TMP, 'chat.json'), TASK_DB: path.join(TMP, 'tasks.db'),
    AUTO_ADVANCE_INTERVAL_MS: '3600000', ACCESS_TOKEN: TOKEN };
  const server = spawn('node', ['services/group-chat/server.js'], { cwd: ROOT, env });
  try {
    for (let i = 0; i < 40; i++) {
      try {
        const h = await fetch(`http://127.0.0.1:${chatPort}/health`);
        if (h.status === 200) break;
      } catch {}
      await sleep(300);
    }
    const pc = client('电脑', chatPort);
    const phone = client('手机', chatPort);

    console.log('[v044] 1. 双端同看 v1，手机先交 v2，电脑旧审批被拒');
    let r = await pc.req('POST', '/api/tasks', { title: '双端审批任务', assignee: 'GPT' });
    const id = r.data.task.id;
    await pc.req('POST', `/api/tasks/${id}/transition`, { to: 'doing' });
    await pc.req('POST', `/api/tasks/${id}/deliver`,
      { summary: 'v1 成果', evidence: 'e1' });
    await pc.openApproval(id);
    await phone.openApproval(id);
    check('两端打开审批看到同一版本 v1',
      pc.viewed.version === 1 && phone.viewed.version === 1
      && pc.viewed.hash === phone.viewed.hash);
    // 手机端提交新交付物，版本变 v2（待审批时重交取代旧版本）
    r = await phone.req('POST', `/api/tasks/${id}/deliver`,
      { summary: 'v2 成果（手机补交）', evidence: 'e2' });
    check('手机提交新交付物版本变 v2',
      r.status === 200 && r.data.task.deliverables.at(-1).version === 2
      && r.data.task.status === 'review', `got ${r.status}`);
    // 电脑端仍拿着 v1 审批 → 409 带当前版本
    r = await pc.approve(id, '电脑看过 v1');
    check('电脑旧版本审批被拒 409 带当前版本信息',
      r.status === 409 && r.data.currentDeliverable
      && r.data.currentDeliverable.deliverableVersion === 2
      && /^[a-f0-9]{64}$/.test(r.data.currentDeliverable.deliverableHash)
      && r.data.error.includes('刷新'), `got ${r.status} ${JSON.stringify(r.data.error)}`);
    r = await pc.req('GET', `/api/tasks/${id}`);
    check('被拒后任务仍待审批、无审批记录落账',
      r.data.task.status === 'review'
      && !r.data.task.approvals.some((a) => a.kind === 'approval'));
    // 电脑刷新看 v2 后重新审批成功
    await pc.openApproval(id);
    check('电脑刷新后看到 v2', pc.viewed.version === 2);
    r = await pc.approve(id, '刷新看过 v2，批准');
    const appr = r.data.task.approvals.at(-1);
    check('刷新重新确认后审批成功且绑定 v2 哈希',
      r.status === 200 && r.data.task.status === 'done'
      && appr.deliverableVersion === 2 && appr.deliverableHash === pc.viewed.hash);

    console.log('[v044] 2. 缺 version/hash 被拒，驳回同受版本约束');
    r = await pc.req('POST', '/api/tasks', { title: '缺字段任务', assignee: 'GPT' });
    const id2 = r.data.task.id;
    await pc.req('POST', `/api/tasks/${id2}/transition`, { to: 'doing' });
    await pc.req('POST', `/api/tasks/${id2}/deliver`, { summary: '成果', evidence: 'e' });
    r = await pc.req('POST', `/api/tasks/${id2}/approve`, { note: '没带版本' });
    check('缺 version+hash 批准被拒 400', r.status === 400
      && r.data.currentDeliverable.deliverableVersion === 1, `got ${r.status}`);
    r = await pc.req('POST', `/api/tasks/${id2}/approve`, { deliverableVersion: 1 });
    check('只带 version 缺 hash 被拒 400', r.status === 400, `got ${r.status}`);
    r = await pc.req('POST', `/api/tasks/${id2}/reject`, { note: '没带版本驳回' });
    check('缺 version+hash 驳回被拒 400', r.status === 400, `got ${r.status}`);
    // 手机看 v1 后电脑交 v2，手机旧版本驳回被拒
    await phone.openApproval(id2);
    await pc.req('POST', `/api/tasks/${id2}/deliver`,
      { summary: 'v2 成果', evidence: 'e2' });
    r = await phone.reject(id2, '手机看的还是 v1');
    check('手机旧版本驳回被拒 409', r.status === 409
      && r.data.currentDeliverable.deliverableVersion === 2, `got ${r.status}`);
    // 哈希对不上（版本对、哈希错）同样 409
    await phone.openApproval(id2);
    r = await phone.req('POST', `/api/tasks/${id2}/approve`,
      { deliverableVersion: phone.viewed.version, deliverableHash: 'f'.repeat(64) });
    check('版本对哈希错被拒 409', r.status === 409, `got ${r.status}`);
    r = await phone.reject(id2, '刷新看过 v2，驳回重做');
    check('刷新后驳回成功退回执行中',
      r.status === 200 && r.data.task.status === 'doing'
      && r.data.task.approvals.at(-1).deliverableVersion === 2);

    console.log('[v044] 3. 前端提交所看版本、冲突刷新不自动重试（代码断言）');
    const board = fs.readFileSync(
      path.join(ROOT, 'services/workspace-3d/index.html'), 'utf8');
    check('前端记录 viewedDeliverable 并提交 version+hash',
      board.includes('viewedDeliverable')
      && board.includes('deliverableVersion: viewedDeliverable.version')
      && board.includes('deliverableHash: viewedDeliverable.hash'));
    check('前端 409 提示刷新重新确认且不自动重试',
      board.includes('交付物已更新，请刷新重新确认') && board.includes('err.status === 409'));
  } finally {
    server.kill();
    fs.rmSync(TMP, { recursive: true, force: true });
  }
  console.log(`[v044] ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error('[v044] error', err); process.exit(1); });
