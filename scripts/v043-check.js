'use strict';
/**
 * v0.4.3 补齐验收（零依赖）：
 * 1. 证据三档：read_file 成功不算验证通过；run_verify 超时标失败；
 *    write 待审批未执行、批准实际写入后才记结果。
 * 2. 审批状态机：普通 transition 不得直达 review/done 绕审批；
 *    审批绑定交付物版本/哈希，旧版本审批被拒，更新后旧审批失效。
 * 3. 幂等：执行失败不留成功记录同键可重试；幂等键绑定任务防串用。
 * 4. 会话：Bearer 换 HttpOnly cookie，cookie 可访问 API/SSE 快照（重连再同步）。
 * 5. 迁移：旧 ID 保留、防重复导入、rawLegacy 存原始记录。
 * 真实 Nginx+HTTPS / 真机不在本脚本范围（模拟环境），见 field-test-checklist。
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'v043-'));
const TOKEN = 'v043-test-token';
let pass = 0, fail = 0;
function check(name, ok, extra = '') {
  if (ok) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${extra}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failLeft = 3; // callMember 内置 3 次重试，全部失败才算执行失败
const mock = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const reply = (text) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: text } }] }));
    };
    if (raw.includes('读文件任务') && !raw.includes('工具桥已真实执行')) {
      reply('先读文件。\n```tool\n{"tool":"read_file","args":{"path":"docs/ok.js"}}\n```\n' +
        '```tool\n{"tool":"write_file","args":{"path":"docs/new.txt","content":"hello v043"}}\n```');
    } else if (raw.includes('失败重试任务') && failLeft > 0) {
      failLeft--;
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'upstream boom' }));
    } else if (raw.includes('工具桥已真实执行')) {
      reply('产出完成。\n证据：工具记录见交付物');
    } else reply('普通产出。\n证据：自述');
  });
});
async function req(port, method, p, body, token, headers = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, headers: res.headers };
}
(async () => {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const mockPort = mock.address().port;
  fs.mkdirSync(path.join(TMP, 'ws', 'docs'), { recursive: true });
  fs.writeFileSync(path.join(TMP, 'ws', 'docs', 'ok.js'), 'const ok = 1;\n');
  const chatPort = 3600 + Math.floor(Math.random() * 200);
  const env = { ...process.env, PORT: String(chatPort),
    DATA_FILE: path.join(TMP, 'chat.json'), TASK_DB: path.join(TMP, 'tasks.db'),
    AUTO_ADVANCE_INTERVAL_MS: '3600000', ACCESS_TOKEN: TOKEN,
    TOOL_WORKSPACE: path.join(TMP, 'ws'), RUN_VERIFY_TIMEOUT_MS: '1',
    MEMBER_GPT_BASE: `http://127.0.0.1:${mockPort}/v1`, MEMBER_GPT_MODEL: 'mock' };
  const server = spawn('node', ['services/group-chat/server.js'], { cwd: ROOT, env });
  try {
    for (let i = 0; i < 40; i++) {
      try { const h = await req(chatPort, 'GET', '/health'); if (h.status === 200) break; } catch {}
      await sleep(300);
    }
    console.log('[v043] 1. 证据三档与 write 未执行标注');
    let r = await req(chatPort, 'POST', '/api/tasks', { title: '读文件任务', assignee: 'GPT' }, TOKEN);
    const readId = r.data.task.id;
    r = await req(chatPort, 'POST', `/api/tasks/${readId}/execute`, {}, TOKEN);
    let d = r.data.task.deliverables.at(-1);
    check('read_file 成功只是工具记录，verified=false',
      d.verified === false && d.toolRecords.some((x) => x.tool === 'read_file' && x.ok)
      && d.programEvidence.includes('读文件成功不等于测试通过'), JSON.stringify(d.programEvidence));
    const wr = d.toolRecords.find((x) => x.tool === 'write_file');
    check('write 待审批标未执行', !!wr && wr.executed === false
      && wr.status === 'pending-approval' && wr.output.includes('未执行'));
    check('交付物带版本与哈希', d.version === 1 && /^[a-f0-9]{64}$/.test(d.hash));
    check('批准前文件未写入', !fs.existsSync(path.join(TMP, 'ws', 'docs', 'new.txt')));
    r = await req(chatPort, 'POST', `/api/tool-requests/${wr.requestId}/approve`, {}, TOKEN);
    check('批准后实际写入', r.status === 200 && r.data.request.executed === true
      && fs.readFileSync(path.join(TMP, 'ws', 'docs', 'new.txt'), 'utf8') === 'hello v043');
    r = await req(chatPort, 'GET', `/api/tasks/${readId}`, null, TOKEN);
    d = r.data.task.deliverables.at(-1);
    check('写入结果回写交付物工具记录',
      d.toolRecords.find((x) => x.tool === 'write_file').executed === true);
    // run_verify 超时（RUN_VERIFY_TIMEOUT_MS=1）
    r = await req(chatPort, 'POST', '/api/tools',
      { tool: 'run_verify', args: { command: 'git status' } }, TOKEN);
    check('run_verify 超时标失败带结构化状态',
      r.status === 400 && r.data.verify && r.data.verify.timedOut === true
      && r.data.verify.status === 'timeout', JSON.stringify(r.data));

    console.log('[v043] 2. 审批状态机与版本绑定');
    r = await req(chatPort, 'POST', `/api/tasks/${readId}/transition`, { to: 'done' }, TOKEN);
    check('普通 transition 直达 done 被拒（防绕审批）',
      r.status === 409 && r.data.error.includes('绕过审批'), `got ${r.status} ${r.data.error}`);
    r = await req(chatPort, 'POST', `/api/tasks/${readId}/approve`,
      { deliverableVersion: 99, deliverableHash: 'deadbeef' }, TOKEN);
    check('审批旧/错版本被拒', r.status === 409 && r.data.error.includes('刷新'));
    r = await req(chatPort, 'POST', `/api/tasks/${readId}/approve`,
      { deliverableVersion: 1, deliverableHash: d.hash, note: '看过 v1' }, TOKEN);
    const appr = r.data.task.approvals.at(-1);
    check('审批记录绑定版本/哈希/审批人/时间/意见',
      r.status === 200 && appr.deliverableVersion === 1 && appr.deliverableHash === d.hash
      && !!appr.by && !!appr.at && appr.note === '看过 v1');
    // 驳回后更新交付物，旧审批失效
    r = await req(chatPort, 'POST', '/api/tasks', { title: '版本任务', assignee: 'GPT' }, TOKEN);
    const verId = r.data.task.id;
    await req(chatPort, 'POST', `/api/tasks/${verId}/transition`, { to: 'doing' }, TOKEN);
    await req(chatPort, 'POST', `/api/tasks/${verId}/deliver`,
      { summary: 'v1 成果', evidence: 'e1' }, TOKEN);
    r = await req(chatPort, 'GET', `/api/tasks/${verId}`, null, TOKEN);
    const vd = r.data.task.deliverables.at(-1);
    await req(chatPort, 'POST', `/api/tasks/${verId}/reject`,
      { note: '重做', deliverableVersion: vd.version, deliverableHash: vd.hash }, TOKEN);
    r = await req(chatPort, 'POST', `/api/tasks/${verId}/deliver`,
      { summary: 'v2 成果', evidence: 'e2' }, TOKEN);
    check('交付物更新版本递增、旧审批标失效',
      r.data.task.deliverables.at(-1).version === 2
      && r.data.task.approvals.every((a) => a.kind !== 'approval' || a.superseded === true));

    console.log('[v043] 3. 幂等失败不留成功记录、键绑定任务');
    r = await req(chatPort, 'POST', '/api/tasks',
      { title: '失败重试任务', assignee: 'GPT', maxRetries: 2 }, TOKEN);
    const retryId = r.data.task.id;
    r = await req(chatPort, 'POST', `/api/tasks/${retryId}/execute`,
      { idempotencyKey: 'exec-1' }, TOKEN);
    check('首次执行上游失败如实报错', r.status >= 400, `got ${r.status}`);
    r = await req(chatPort, 'POST', `/api/tasks/${retryId}/execute`,
      { idempotencyKey: 'exec-1' }, TOKEN);
    check('同键重试真执行（失败未留幂等成功记录）',
      r.status === 200 && !r.data.idempotent && r.data.task.status === 'review',
      `got ${r.status} ${JSON.stringify(r.data.task && r.data.task.status)}`);
    r = await req(chatPort, 'POST', '/api/tasks', { title: '串键任务', assignee: 'GPT' }, TOKEN);
    const otherId = r.data.task.id;
    r = await req(chatPort, 'POST', `/api/tasks/${otherId}/execute`,
      { idempotencyKey: 'exec-1' }, TOKEN);
    check('同幂等键不跨任务串用', r.status === 200 && !r.data.idempotent
      && r.data.task.id === otherId && r.data.task.status === 'review');

    console.log('[v043] 4. HttpOnly 会话与重连快照');
    r = await req(chatPort, 'POST', '/api/auth/session', {}, TOKEN);
    const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
    check('Bearer 换 HttpOnly 会话 cookie',
      r.status === 200 && cookie.startsWith('hq_session=')
      && (r.headers.get('set-cookie') || '').includes('HttpOnly'));
    r = await req(chatPort, 'GET', '/api/tasks', null, null, { Cookie: cookie });
    check('cookie 可访问 API（令牌不进 URL）', r.status === 200);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    let snap = false;
    try {
      const res = await fetch(`http://127.0.0.1:${chatPort}/api/events`,
        { headers: { Cookie: cookie }, signal: ctrl.signal });
      const { value } = await res.body.getReader().read();
      snap = Buffer.from(value).toString().includes('snapshot');
    } catch {} finally { clearTimeout(timer); ctrl.abort(); }
    check('SSE cookie 连接收到全量快照（断线重连再同步）', snap);
    const board = fs.readFileSync(path.join(ROOT, 'services/workspace-3d/index.html'), 'utf8');
    const chat = fs.readFileSync(path.join(ROOT, 'services/group-chat/public/index.html'), 'utf8');
    check('前端换会话+重连（代码断言）',
      board.includes('establishSession') && chat.includes('establishSession')
      && board.includes("credentials: 'include'"));

    console.log('[v043] 5. 迁移无损：旧 ID/raw/防重复/备份');
    const legacy = { id: 'old-42', title: '旧任务甲', owner: 'GPT', status: 'doing',
      priority: 'high', customField: '保留我', nested: { a: 1 } };
    r = await req(chatPort, 'POST', '/api/tasks/import-legacy', { task: legacy }, TOKEN);
    const firstId = r.data.task.id;
    check('旧 ID 保留、无法映射字段存 rawLegacy',
      r.data.task.legacyId === 'old-42' && r.data.task.rawLegacy.customField === '保留我');
    r = await req(chatPort, 'POST', '/api/tasks/import-legacy', { task: legacy }, TOKEN);
    check('重复导入不重复创建', r.data.task.id === firstId);
    r = await req(chatPort, 'GET', '/api/tasks', null, TOKEN);
    check('服务端只有一条旧任务甲',
      r.data.tasks.filter((t) => t.legacyId === 'old-42').length === 1);
    check('前端导入前备份（代码断言）', board.includes('hq-tasks-backup-'));
  } finally {
    server.kill(); mock.close();
    fs.rmSync(TMP, { recursive: true, force: true });
  }
  console.log(`[v043] ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error('[v043] error', err); process.exit(1); });
