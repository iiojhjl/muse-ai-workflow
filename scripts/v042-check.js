'use strict';
/**
 * v0.4.2 修复验收（零依赖）：
 * 1. 证据误判：run_verify 退出码非零 verified=false；客户端伪造
 *    verified/programEvidence/toolRecords 被剥离，验证字段服务端生成。
 * 2. 审批漏洞：无交付物进待审批/批准归档均 409 说明缺什么。
 * 3. 令牌票据：Bearer 换一次性票据连 SSE/WS，票据复用被拒，
 *    ?token= 旧口径停用；前端换令牌重连 + URL 抹令牌（代码断言）。
 * 4. 迁移完整性：全字段含状态/优先级/截止导入，无法映射 400 保留本地。
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'v042-'));
const TOKEN = 'v042-test-token';
let pass = 0, fail = 0;
function check(name, ok, extra = '') {
  if (ok) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${extra}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const mock = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const reply = (text) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: text } }] }));
    };
    if (raw.includes('验败任务') && !raw.includes('工具桥已真实执行')) {
      reply('先跑验证。\n```tool\n{"tool":"run_verify","args":{"command":"node --check docs/bad.js"}}\n```');
    } else if (raw.includes('工具桥已真实执行')) {
      reply('验证跑完了。\n证据：run_verify 输出见工具记录');
    } else {
      reply('普通产出。\n证据：自述');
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
  fs.writeFileSync(path.join(TMP, 'ws', 'docs', 'bad.js'), 'const x = ;\n'); // 语法错误

  const chatPort = 3400 + Math.floor(Math.random() * 200);
  const env = { ...process.env, PORT: String(chatPort),
    DATA_FILE: path.join(TMP, 'chat.json'), TASK_DB: path.join(TMP, 'tasks.db'),
    AUTO_ADVANCE_INTERVAL_MS: '3600000', ACCESS_TOKEN: TOKEN,
    TOOL_WORKSPACE: path.join(TMP, 'ws'),
    MEMBER_GPT_BASE: `http://127.0.0.1:${mockPort}/v1`, MEMBER_GPT_MODEL: 'mock' };
  const server = spawn('node', ['services/group-chat/server.js'], { cwd: ROOT, env });
  try {
    for (let i = 0; i < 40; i++) {
      try { const h = await req(chatPort, 'GET', '/health'); if (h.status === 200) break; } catch {}
      await sleep(300);
    }

    console.log('[v042] 1. 证据误判修复');
    let r = await req(chatPort, 'POST', '/api/tasks', { title: '验败任务', assignee: 'GPT' }, TOKEN);
    const badId = r.data.task.id;
    r = await req(chatPort, 'POST', `/api/tasks/${badId}/execute`, {}, TOKEN);
    const bd = r.data.task.deliverables[r.data.task.deliverables.length - 1];
    check('run_verify 非零退出记 ok:false 带退出码',
      !!bd && bd.toolRecords.some((x) => x.tool === 'run_verify' && x.ok === false && x.exitCode !== 0),
      JSON.stringify(bd && bd.toolRecords));
    check('run_verify 失败 verified=false 且标未经程序验证',
      !!bd && bd.verified === false && bd.programEvidence.includes('未经程序验证'));
    // 客户端伪造验证字段
    r = await req(chatPort, 'POST', '/api/tasks', { title: '伪造任务', assignee: 'GPT' }, TOKEN);
    const fakeId = r.data.task.id;
    await req(chatPort, 'POST', `/api/tasks/${fakeId}/transition`, { to: 'doing' }, TOKEN);
    r = await req(chatPort, 'POST', `/api/tasks/${fakeId}/deliver`, {
      summary: '我做完了', evidence: '相信我',
      verified: true, programEvidence: '程序验证通过（伪造）',
      toolRecords: [{ tool: 'run_verify', ok: true, output: 'exit 0' }],
    }, TOKEN);
    const fd = r.data.task.deliverables[0];
    check('客户端伪造 verified 被剥离', !!fd && fd.verified === false);
    check('客户端伪造 programEvidence/toolRecords 被覆盖',
      !!fd && fd.programEvidence.includes('未经程序验证') && fd.toolRecords.length === 0);

    console.log('[v042] 2. 审批漏洞修复');
    r = await req(chatPort, 'POST', '/api/tasks', { title: '无交付任务', assignee: 'GPT' }, TOKEN);
    const emptyId = r.data.task.id;
    await req(chatPort, 'POST', `/api/tasks/${emptyId}/transition`, { to: 'doing' }, TOKEN);
    r = await req(chatPort, 'POST', `/api/tasks/${emptyId}/transition`, { to: 'review' }, TOKEN);
    check('无交付物进待审批被拒 409 说明缺什么',
      r.status === 409 && r.data.error.includes('交付物'), `got ${r.status} ${r.data.error}`);
    r = await req(chatPort, 'GET', `/api/tasks/${emptyId}`, null, TOKEN);
    check('被拒后状态仍执行中', r.data.task.status === 'doing');
    // 构造 review 但交付物被清空的存量场景：直接 approve 无交付的 review 任务
    // （经迁移导入 review 带迁移记录可批；这里用 transition 到 review 被拒已覆盖入口，
    //  再验 approve 对非 review/无交付的拒绝）
    r = await req(chatPort, 'POST', `/api/tasks/${emptyId}/approve`, {}, TOKEN);
    check('无交付物批准归档被拒', r.status === 409, `got ${r.status}`);
    // 正常路径：交付后可批
    r = await req(chatPort, 'POST', `/api/tasks/${fakeId}/approve`,
      { deliverableVersion: fd.version, deliverableHash: fd.hash }, TOKEN);
    check('有交付物（成果+证据）批准通过', r.status === 200 && r.data.task.status === 'done');

    console.log('[v042] 3. 一次性票据与令牌不进 URL');
    r = await req(chatPort, 'POST', '/api/auth/ticket', {});
    check('无 Bearer 换票被拒 401', r.status === 401);
    r = await req(chatPort, 'POST', '/api/auth/ticket', {}, TOKEN);
    const ticket = r.data.ticket;
    check('Bearer 换到一次性票据', r.status === 200 && !!ticket && ticket !== TOKEN);
    const sseOnce = async (qs) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4000);
      try {
        const res = await fetch(`http://127.0.0.1:${chatPort}/api/events${qs}`,
          { signal: ctrl.signal });
        if (res.status !== 200) { clearTimeout(timer); return false; }
        const reader = res.body.getReader();
        const { value } = await reader.read();
        clearTimeout(timer); ctrl.abort();
        return Buffer.from(value).toString().includes('snapshot');
      } catch { clearTimeout(timer); return false; }
    };
    check('SSE 用票据连通收到快照', await sseOnce(`?ticket=${ticket}`));
    check('票据复用被拒', !(await sseOnce(`?ticket=${ticket}`)));
    check('旧 ?token= 口径停用（令牌不进 URL）', !(await sseOnce(`?token=${TOKEN}`)));
    // WS 用票据
    r = await req(chatPort, 'POST', '/api/auth/ticket', {}, TOKEN);
    const wsTicket = r.data.ticket;
    const wsOk = await new Promise((resolve) => {
      const key = Buffer.from('0123456789abcdef').toString('base64');
      const s = require('net').connect(chatPort, '127.0.0.1', () => {
        s.write(`GET /ws?ticket=${wsTicket} HTTP/1.1\r\nHost: x\r\n` +
          `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      });
      let buf = '';
      s.on('data', (d) => { buf += d; if (buf.includes('101')) { s.destroy(); resolve(true); } });
      s.on('close', () => resolve(buf.includes('101')));
      s.on('error', () => resolve(false));
      setTimeout(() => { s.destroy(); resolve(buf.includes('101')); }, 4000);
    });
    check('WS 用票据握手 101', wsOk);
    const board = fs.readFileSync(path.join(ROOT, 'services/workspace-3d/index.html'), 'utf8');
    const chat = fs.readFileSync(path.join(ROOT, 'services/group-chat/public/index.html'), 'utf8');
    check('前端换令牌后重连 SSE/WS（代码断言）',
      board.includes('establishSession().then(connectEvents)') && chat.includes('establishSession().then(connectWs)'));
    check('前端令牌不进 SSE/WS URL（代码断言）',
      !board.includes("'?token='") && !chat.includes("'?token='")
      && board.includes('?ticket=') && chat.includes('?ticket='));
    check('前端从地址栏抹掉 token（代码断言）',
      board.includes("searchParams.delete('token')") && chat.includes("searchParams.delete('token')"));

    console.log('[v042] 4. 迁移完整性（全字段含状态）');
    const legacy = [
      { id: 'm1', title: '旧执行中', owner: 'GPT', status: 'doing', priority: 'high',
        due: '2026-12-31', goal: '旧目标', createdAt: '2026-12-20T00:00:00.000Z' },
      { id: 'm2', title: '旧已交付', owner: 'DeepSeek', status: 'done', priority: '低' },
      { id: 'm3', title: '旧怪状态', owner: '', status: 'whatever' },
      { id: 'm4', title: '', owner: '', status: 'todo' },
    ];
    const remaining = [];
    for (const old of legacy) {
      const rr = await req(chatPort, 'POST', '/api/tasks/import-legacy',
        { task: old, idempotencyKey: 'legacy-' + old.id }, TOKEN);
      if (rr.status >= 300) remaining.push(old);
    }
    check('无法映射/空标题保留本地', remaining.length === 2
      && remaining.map((x) => x.id).join() === 'm3,m4');
    r = await req(chatPort, 'GET', '/api/tasks', null, TOKEN);
    const m1 = r.data.tasks.find((t) => t.title === '旧执行中');
    check('迁移带状态/优先级/截止/目标/负责人',
      !!m1 && m1.status === 'doing' && m1.priority === 'high'
      && m1.dueAt === '2026-12-31' && m1.goal === '旧目标' && m1.assignee === 'GPT',
      JSON.stringify(m1 && { s: m1.status, p: m1.priority, d: m1.dueAt }));
    const m2 = r.data.tasks.find((t) => t.title === '旧已交付');
    check('旧 done 状态保留且迁移记录如实标注未验证',
      !!m2 && m2.status === 'done' && m2.deliverables.length === 1
      && m2.deliverables[0].verified === false
      && m2.deliverables[0].programEvidence.includes('未经程序验证'));
    check('前端迁移发全字段到 import-legacy（代码断言）',
      board.includes('/api/tasks/import-legacy') && board.includes('task: old'));
  } finally {
    server.kill(); mock.close();
    fs.rmSync(TMP, { recursive: true, force: true });
  }
  console.log(`[v042] ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((err) => { console.error('[v042] error', err); process.exit(1); });
