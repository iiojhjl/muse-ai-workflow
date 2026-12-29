'use strict';
/**
 * v0.4.1 稳定性补丁验收（零依赖）：
 * 1. 公网路由+鉴权：无 nginx 环境时用等价 Node 反代按 nginx/default.conf.example
 *    同一规则转发（/=3D 静态、/chat/=群聊页剥前缀、/api/ 与 /ws=后端不剥），
 *    并静态断言 nginx 配置含 /api/ location。带令牌 API/SSE/WS 通、无令牌 401。
 * 2. 跨端同步：两个独立客户端模拟电脑/手机（非真机，如实标注）。
 * 3. 取消真中断：慢 mock 模型，执行中取消，验证上游请求被 abort、状态不被覆盖。
 * 4. 工具证据：mock 成员输出 tool 块，交付物含真实工具记录与程序验证标注；
 *    write_file 未批准不写入。
 * 5. 旧看板迁移：逐条导入逻辑同前端——成功删、失败保留（模拟 localStorage 数组）。
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'v041-'));
const TOKEN = 'v041-test-token';
let pass = 0, fail = 0;
function check(name, ok, extra = '') {
  if (ok) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${extra}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---- mock 模型：按提示词内容决定慢响应 / 工具块 / 普通产出 ---- */
let slowAborted = false;
const mock = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const prompt = raw;
    const reply = (text) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: text } }] }));
    };
    if (prompt.includes('慢任务')) {
      req.on('close', () => { slowAborted = true; });
      setTimeout(() => { if (!res.destroyed) reply('慢产出（不应被采用）\n证据：无'); }, 8000);
    } else if (prompt.includes('工具任务') && !prompt.includes('工具桥已真实执行')) {
      reply('先查文件再交付。\n```tool\n{"tool":"read_file","args":{"path":"docs/note.md"}}\n```\n' +
        '```tool\n{"tool":"write_file","args":{"path":"docs/tool-out.md","content":"from tool\\n"}}\n```');
    } else if (prompt.includes('工具桥已真实执行')) {
      reply('已根据工具结果完成。\n证据：docs/note.md 内容已核对');
    } else {
      reply('普通产出完成。\n证据：模型自述，无工具');
    }
  });
});

async function req(port, method, p, body, token) {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

(async () => {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const mockPort = mock.address().port;
  fs.mkdirSync(path.join(TMP, 'ws', 'docs'), { recursive: true });
  fs.writeFileSync(path.join(TMP, 'ws', 'docs', 'note.md'), 'hello tool bridge\n');

  const chatPort = 3200 + Math.floor(Math.random() * 200);
  const env = { ...process.env, PORT: String(chatPort),
    DATA_FILE: path.join(TMP, 'chat.json'), TASK_DB: path.join(TMP, 'tasks.db'),
    AUTO_ADVANCE_INTERVAL_MS: '3600000', ACCESS_TOKEN: TOKEN,
    TOOL_WORKSPACE: path.join(TMP, 'ws'),
    MEMBER_GPT_BASE: `http://127.0.0.1:${mockPort}/v1`, MEMBER_GPT_MODEL: 'mock' };
  const server = spawn('node', ['services/group-chat/server.js'], { cwd: ROOT, env });
  // 3D 静态服务（模拟 workspace-3d:8080）
  const hq = spawn('python3', ['-m', 'http.server', String(chatPort + 500), '--bind', '127.0.0.1'],
    { cwd: path.join(ROOT, 'services/workspace-3d') });

  /* 等价反代：与 nginx 配置同一规则 */
  const proxy = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let target;
    if (url.pathname.startsWith('/api/') || url.pathname === '/ws') target = chatPort;
    else if (url.pathname.startsWith('/chat/')) { req.url = url.pathname.slice(5) + url.search; target = chatPort; }
    else target = chatPort + 500;
    const up = http.request({ host: '127.0.0.1', port: target, path: req.url,
      method: req.method, headers: req.headers }, (upRes) => {
      res.writeHead(upRes.statusCode, upRes.headers); upRes.pipe(res);
    });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.on('error', () => up.destroy());
    res.on('error', () => up.destroy());
    req.pipe(up);
  });
  proxy.on('upgrade', (req, socket) => {
    const up = require('net').connect(chatPort, '127.0.0.1', () => {
      up.write(`${req.method} ${req.url} HTTP/1.1\r\n` +
        Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n');
      up.on('error', () => socket.destroy()); socket.on('error', () => up.destroy());
      up.pipe(socket); socket.pipe(up);
    });
    up.on('error', () => socket.destroy());
  });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  const proxyPort = proxy.address().port;

  try {
    for (let i = 0; i < 40; i++) {
      try { const h = await req(chatPort, 'GET', '/health'); if (h.status === 200) break; } catch {}
      await sleep(300);
    }
    console.log('[v041] 1. 公网路由与鉴权（等价反代，非真 nginx/HTTPS）');
    const nginxConf = fs.readFileSync(path.join(ROOT, 'nginx/default.conf.example'), 'utf8');
    check('nginx 配置含 /api/ location 转后端', /location \/api\/ \{[^}]*proxy_pass http:\/\/group-chat:3000;/.test(nginxConf));
    check('nginx /chat/ 只做群聊页', nginxConf.includes('location /chat/'));
    let r = await req(proxyPort, 'GET', '/api/tasks');
    check('无令牌经反代访问 /api 401（不落静态服务）', r.status === 401, `got ${r.status}`);
    r = await req(proxyPort, 'GET', '/api/tasks', null, TOKEN);
    check('带令牌经反代访问 /api 200', r.status === 200 && Array.isArray(r.data.tasks));
    r = await fetch(`http://127.0.0.1:${proxyPort}/chat/`);
    check('/chat/ 返回群聊页', r.status === 200 && (await r.text()).includes('工具桥审批'));
    r = await fetch(`http://127.0.0.1:${proxyPort}/`);
    check('/ 返回 3D 页', r.status === 200 && (await r.text()).includes('任务看板'));
    // SSE 带一次性票据经反代收到快照（v0.4.2 起令牌不进 URL）
    const ticketRes = await req(proxyPort, 'POST', '/api/auth/ticket', {}, TOKEN);
    const sseTicket = ticketRes.data.ticket;
    const sseOk = await new Promise(async (resolve) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => { ctrl.abort(); resolve(false); }, 5000);
      try {
        const res = await fetch(`http://127.0.0.1:${proxyPort}/api/events?ticket=${sseTicket}`,
          { signal: ctrl.signal });
        const reader = res.body.getReader();
        const { value } = await reader.read();
        clearTimeout(timer); ctrl.abort();
        resolve(Buffer.from(value).toString().includes('snapshot'));
      } catch { clearTimeout(timer); resolve(false); }
    });
    check('SSE 带票据经反代收到快照', sseOk);
    // WS 带/不带令牌经反代
    const wsTicketRes = await req(proxyPort, 'POST', '/api/auth/ticket', {}, TOKEN);
    const wsTest = (withToken) => new Promise((resolve) => {
      const key = Buffer.from('0123456789abcdef').toString('base64');
      const s = require('net').connect(proxyPort, '127.0.0.1', () => {
        s.write(`GET /ws${withToken ? '?ticket=' + wsTicketRes.data.ticket : ''} HTTP/1.1\r\nHost: x\r\n` +
          `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      });
      let buf = '';
      s.on('data', (d) => { buf += d; if (buf.includes('101')) { s.destroy(); resolve(true); } });
      s.on('close', () => resolve(buf.includes('101')));
      s.on('error', () => resolve(false));
      setTimeout(() => { s.destroy(); resolve(buf.includes('101')); }, 4000);
    });
    check('WS 带票据经反代握手 101', await wsTest(true));
    check('WS 无票据经反代被拒', !(await wsTest(false)));

    console.log('[v041] 2. 跨端同步（双客户端模拟电脑/手机，非真机）');
    r = await req(proxyPort, 'POST', '/api/tasks',
      { title: '跨端任务', assignee: 'GPT' }, TOKEN);
    const crossId = r.data.task.id;
    r = await req(proxyPort, 'GET', '/api/tasks', null, TOKEN); // “手机”另一连接
    check('电脑建任务、手机读到同一任务', r.data.tasks.some((t) => t.id === crossId));

    console.log('[v041] 3. 取消真中断慢模型请求');
    r = await req(proxyPort, 'POST', '/api/tasks', { title: '慢任务', assignee: 'GPT' }, TOKEN);
    const slowId = r.data.task.id;
    const execPromise = req(proxyPort, 'POST', `/api/tasks/${slowId}/execute`, {}, TOKEN);
    await sleep(800);
    r = await req(proxyPort, 'POST', `/api/tasks/${slowId}/transition`,
      { to: 'cancelled', reason: '老板取消' }, TOKEN);
    check('取消状态落定', r.data.task.status === 'cancelled');
    const execRes = await execPromise;
    check('执行请求以取消结束（409）', execRes.status === 409, `got ${execRes.status}`);
    await sleep(500);
    check('上游慢请求确实被 abort', slowAborted);
    r = await req(proxyPort, 'GET', `/api/tasks/${slowId}`, null, TOKEN);
    check('旧返回未覆盖取消状态、无交付物',
      r.data.task.status === 'cancelled' && r.data.task.deliverables.length === 0);

    console.log('[v041] 4. 工具桥证据与 write 审批');
    r = await req(proxyPort, 'POST', '/api/tasks', { title: '工具任务', assignee: 'GPT' }, TOKEN);
    const toolId = r.data.task.id;
    r = await req(proxyPort, 'POST', `/api/tasks/${toolId}/execute`, {}, TOKEN);
    const d = r.data.task.deliverables[r.data.task.deliverables.length - 1];
    check('交付物含真实工具记录', !!d && d.toolRecords.some((x) => x.tool === 'read_file' && x.ok
      && x.output.includes('hello tool bridge')));
    // v0.4.3 三档证据：只有 read_file 工具记录不算验证通过
    check('程序验证与自述证据分开标注', !!d && d.verified === false
      && d.programEvidence.includes('未经程序验证') && d.claimedEvidence.includes('docs/note.md'));
    check('write_file 未批准未写入', !fs.existsSync(path.join(TMP, 'ws', 'docs', 'tool-out.md'))
      && d.toolRecords.some((x) => x.tool === 'write_file' && x.pendingApproval));
    r = await req(proxyPort, 'POST', '/api/tasks', { title: '普通任务', assignee: 'GPT' }, TOKEN);
    const plainId = r.data.task.id;
    r = await req(proxyPort, 'POST', `/api/tasks/${plainId}/execute`, {}, TOKEN);
    const pd = r.data.task.deliverables[0];
    check('无工具交付标未经程序验证', !!pd && pd.verified === false
      && pd.programEvidence.includes('未经程序验证'));

    console.log('[v041] 5. 旧看板迁移不丢数据（模拟 localStorage 逐条导入）');
    let legacy = [{ id: 'a', title: '旧任务甲', owner: 'GPT' },
                  { id: 'b', title: '', owner: '' },
                  { id: 'c', title: '旧任务丙', owner: '' }];
    const remaining = [];
    for (const old of legacy) {
      const rr = await req(proxyPort, 'POST', '/api/tasks/import-legacy',
        { task: old, idempotencyKey: 'legacy-' + old.id }, TOKEN);
      if (rr.status >= 300) remaining.push(old); // 失败保留本地（前端同逻辑）
    }
    check('成功条目导入、失败条目保留', remaining.length === 1 && remaining[0].id === 'b');
    r = await req(proxyPort, 'GET', '/api/tasks', null, TOKEN);
    check('服务端有甲丙两条旧任务',
      ['旧任务甲', '旧任务丙'].every((t) => r.data.tasks.some((x) => x.title === t)));
    const board = fs.readFileSync(path.join(ROOT, 'services/workspace-3d/index.html'), 'utf8');
    check('前端迁移只删成功条目（代码断言）',
      board.includes('remaining.push(old)') && board.includes("localStorage.setItem('hq-tasks'"));
  } finally {
    server.kill(); hq.kill(); proxy.close(); mock.close();
    fs.rmSync(TMP, { recursive: true, force: true });
  }
  console.log(`[v041] ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error('[v041] error', err); process.exit(1); });
