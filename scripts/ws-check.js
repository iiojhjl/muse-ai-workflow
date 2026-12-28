'use strict';
/* 零依赖 WebSocket 客户端：验证群规 / @所有人 / 互@链式回信（演示模式即可跑）。
   用法：node scripts/ws-check.js [port] */
const net = require('net');
const crypto = require('crypto');

const PORT = parseInt(process.argv[2] || '3100', 10);
const HOST = '127.0.0.1';

function connect() {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const socket = net.connect(PORT, HOST, () => {
      socket.write([
        'GET /ws HTTP/1.1', `Host: ${HOST}:${PORT}`, 'Upgrade: websocket',
        'Connection: Upgrade', `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13', '', '',
      ].join('\r\n'));
    });
    let buffer = Buffer.alloc(0);
    let handshaken = false;
    const listeners = [];
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!handshaken) {
        const idx = buffer.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const head = buffer.subarray(0, idx).toString();
        if (!head.includes('101')) return reject(new Error('WS handshake failed: ' + head.split('\r\n')[0]));
        handshaken = true;
        buffer = buffer.subarray(idx + 4);
        resolve(api);
      }
      for (;;) {
        if (buffer.length < 2) return;
        let len = buffer[1] & 0x7f;
        let offset = 2;
        if (len === 126) { if (buffer.length < 4) return; len = buffer.readUInt16BE(2); offset = 4; }
        else if (len === 127) { if (buffer.length < 10) return; len = Number(buffer.readBigUInt64BE(2)); offset = 10; }
        if (buffer.length < offset + len) return;
        const payload = buffer.subarray(offset, offset + len).toString('utf8');
        buffer = buffer.subarray(offset + len);
        try { const obj = JSON.parse(payload); listeners.forEach((fn) => fn(obj)); } catch { /* ignore */ }
      }
    });
    socket.on('error', reject);
    const api = {
      onMessage: (fn) => listeners.push(fn),
      send(obj) {
        const payload = Buffer.from(JSON.stringify(obj));
        const mask = crypto.randomBytes(4);
        let header;
        if (payload.length < 126) header = Buffer.from([0x81, 0x80 | payload.length]);
        else if (payload.length < 65536) {
          header = Buffer.alloc(4); header[0] = 0x81; header[1] = 0x80 | 126; header.writeUInt16BE(payload.length, 2);
        } else throw new Error('payload too large for check client');
        const masked = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]));
        socket.write(Buffer.concat([header, mask, masked]));
      },
      close: () => socket.end(),
    };
  });
}

async function httpJson(method, path, body) {
  const res = await fetch(`http://${HOST}:${PORT}${path}`, {
    method, headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path} HTTP ${res.status}`);
  return res.json();
}

function waitFor(predicate, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const hit = predicate();
      if (hit) { clearInterval(timer); resolve(hit); }
      else if (Date.now() - started > timeoutMs) {
        clearInterval(timer); reject(new Error('timeout waiting: ' + label));
      }
    }, 100);
  });
}

(async () => {
  const received = [];
  const ws = await connect();
  ws.onMessage((obj) => { if (obj.type === 'message') received.push(obj.message); });
  const inDisc = (id) => received.filter((m) => m.discussionId === id);
  const replies = (id) => inDisc(id).filter((m) => m.role === 'member' || m.role === 'host');
  let passed = 0;
  const ok = (name, cond, extra = '') => {
    if (!cond) throw new Error(`FAIL ${name} ${extra}`);
    passed++; console.log(`PASS ${name}${extra ? ' — ' + extra : ''}`);
  };

  // 1) 不 @ 任何人 → 只有群主回复
  let d = (await httpJson('POST', '/api/discussions',
    { title: 'verify-群规', brief: '', goal: '验证群规', breakdown: false })).discussion;
  ws.send({ type: 'say', discussionId: d.id, author: '老板', text: '大家好，今天进度如何？' });
  await waitFor(() => replies(d.id).length >= 1, 8000, 'host reply');
  await new Promise((r) => setTimeout(r, 600));
  ok('不@只有群主回复', replies(d.id).length === 1 && replies(d.id)[0].role === 'host',
    `回复者=${replies(d.id).map((m) => m.author).join(',')}`);

  // 2) @GPT → 只有 GPT 回复
  d = (await httpJson('POST', '/api/discussions',
    { title: 'verify-点名', brief: '', goal: '验证点名', breakdown: false })).discussion;
  ws.send({ type: 'say', discussionId: d.id, author: '老板', text: '@GPT 你来写这一段' });
  await waitFor(() => replies(d.id).length >= 1, 8000, 'gpt reply');
  await new Promise((r) => setTimeout(r, 600));
  ok('@GPT只有GPT回复', replies(d.id).length === 1 && replies(d.id)[0].author === 'GPT',
    `回复者=${replies(d.id).map((m) => m.author).join(',')}`);

  // 3) @所有人 → 四位成员依次发言
  d = (await httpJson('POST', '/api/discussions',
    { title: 'verify-所有人', brief: '', goal: '验证@所有人', breakdown: false })).discussion;
  ws.send({ type: 'say', discussionId: d.id, author: '老板', text: '@所有人 依次报到' });
  await waitFor(() => replies(d.id).length >= 4, 10000, 'all members reply');
  ok('@所有人四位依次发言',
    replies(d.id).map((m) => m.author).join(',') === 'GPT,DeepSeek,Doubao,Gemini',
    `顺序=${replies(d.id).map((m) => m.author).join('→')}`);

  // 4) 互 @ 链式回信：GPT 发言里 @DeepSeek，DeepSeek 服务端自动回信
  d = (await httpJson('POST', '/api/discussions',
    { title: 'verify-互@链', brief: '', goal: '验证互@链', breakdown: false })).discussion;
  ws.send({ type: 'say', discussionId: d.id, author: '老板', text: '@GPT 接力给DeepSeek核对' });
  await waitFor(() => replies(d.id).length >= 2, 10000, 'chain reply');
  ok('互@服务端链式回信',
    replies(d.id)[0].author === 'GPT' && replies(d.id)[1].author === 'DeepSeek',
    `链=${replies(d.id).map((m) => m.author).join('→')}`);

  // 5) 增量加载：afterId 只返回新消息
  const all = await httpJson('GET', `/api/discussions/${d.id}/messages?limit=80`);
  const lastId = all.messages[all.messages.length - 1].id;
  const inc = await httpJson('GET', `/api/discussions/${d.id}/messages?afterId=${lastId}`);
  ok('增量加载afterId', inc.messages.length === 0 && inc.messageCount === all.messageCount,
    `总数=${inc.messageCount} 增量=${inc.messages.length}`);

  // 6) 演示模式标注（未配置模型时不得伪造）
  const members = await httpJson('GET', '/api/members');
  const demo = members.members.filter((m) => m.status === 'demo');
  if (demo.length) {
    ok('未配置成员标注演示模式', replies(d.id).every((m) => m.text.includes('演示模式')),
      `演示成员=${demo.map((m) => m.name).join(',')}`);
  } else {
    console.log('SKIP 演示模式标注（成员均已配置真实模型）');
  }

  // 7) 自动推进证据门槛：演示发言无实物证据，连续 2 轮后暂停点名
  d = (await httpJson('POST', '/api/discussions',
    { title: 'verify-证据门槛', brief: '', goal: '验证证据门槛', breakdown: false })).discussion;
  await httpJson('POST', `/api/discussions/${d.id}/run`);
  await httpJson('POST', `/api/discussions/${d.id}/run`);
  const second = await httpJson('POST', `/api/discussions/${d.id}/run`);
  ok('自动推进无证据暂停', second.result.paused === true && second.autoAdvance.paused === true,
    `reason=${second.result.reason}`);

  console.log(`WS-CHECK OK (${passed} passed)`);
  ws.close();
  process.exit(0);
})().catch((err) => { console.error('WS-CHECK FAILED:', err.message); process.exit(1); });
