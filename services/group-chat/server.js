'use strict';
/**
 * AI 群聊最小服务（零依赖，Node >= 18）
 *
 * - HTTP:  GET /        群聊示例页
 *          GET /health  健康检查
 *          GET /api/members  成员与接入状态
 * - WS:    /ws          共享时间线：消息广播、@点名编排
 *
 * 编排规则（与真实工作流一致）：
 * - 每位成员发言前，服务端把完整群聊记录原话作为上下文喂给模型，
 *   不做中间转述；共享时间线是唯一事实源。
 * - @某位成员 → 只请被点名者发言；不 @ 任何人 → 默认群主回复。
 * - 未配置 MODEL_API_BASE 时，成员回复为明确标注的演示回声，不伪造。
 *
 * 模型接入：任意 OpenAI 兼容接口（MODEL_API_BASE / MODEL_API_KEY / MODEL_NAME）。
 * 真实凭证只走环境变量，永不写进代码或仓库。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST_NAME = process.env.HOST_NAME || 'Muse';
const MEMBERS = (process.env.MEMBERS || 'GPT,DeepSeek,Doubao,Gemini,Qwen')
  .split(',').map((s) => s.trim()).filter(Boolean);
const MODEL_API_BASE = (process.env.MODEL_API_BASE || '').replace(/\/$/, '');
const MODEL_API_KEY = process.env.MODEL_API_KEY || '';
const MODEL_NAME = process.env.MODEL_NAME || '';

const timeline = []; // {id, author, role, text, ts}
const clients = new Set();

function pushMessage(author, role, text) {
  const msg = { id: timeline.length + 1, author, role, text, ts: new Date().toISOString() };
  timeline.push(msg);
  broadcast({ type: 'message', message: msg });
  return msg;
}

function parseMentions(text) {
  return MEMBERS.filter((m) => text.includes('@' + m));
}

/** 把完整记录原话拼成上下文（共享时间线为唯一事实源）。 */
function buildContext(forMember) {
  const lines = timeline.map((m) => `${m.author}: ${m.text}`).join('\n');
  return [
    `你是 AI 工作群成员「${forMember}」。以下是群聊的完整记录原话，请看着全部记录直接发言，`,
    '可以回应其他成员的原话，不要复述整段记录。',
    '--- 群聊记录开始 ---',
    lines || '（暂无记录）',
    '--- 群聊记录结束 ---',
  ].join('\n');
}

async function callModel(member) {
  if (!MODEL_API_BASE || !MODEL_NAME) {
    return `（演示回声，未配置模型接口）${member} 已收到完整群聊记录；配置 MODEL_API_BASE / MODEL_NAME 后这里将是真实模型回复。`;
  }
  const res = await fetch(`${MODEL_API_BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(MODEL_API_KEY ? { Authorization: `Bearer ${MODEL_API_KEY}` } : {}),
    },
    body: JSON.stringify({
      model: MODEL_NAME,
      messages: [{ role: 'user', content: buildContext(member) }],
      stream: false,
    }),
  });
  if (!res.ok) throw new Error(`model gateway HTTP ${res.status}`);
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content;
  if (!text) throw new Error('model gateway returned empty content');
  return text;
}

async function orchestrate(userText) {
  const mentioned = parseMentions(userText);
  const speakers = mentioned.length ? mentioned : [HOST_NAME];
  for (const member of speakers) {
    broadcast({ type: 'typing', member });
    try {
      const reply = await callModel(member);
      pushMessage(member, 'member', reply);
    } catch (err) {
      // 失败如实报错，不伪造发言
      pushMessage('系统', 'system', `${member} 调用失败：${err.message}`);
    }
  }
}

/* ---------- 极简 WebSocket（RFC 6455，文本帧） ---------- */
function wsAccept(key) {
  return crypto.createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
}

function wsSend(socket, text) {
  const payload = Buffer.from(text);
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x81, payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81; header[1] = 126; header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81; header[1] = 127; header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  socket.write(Buffer.concat([header, payload]));
}

function broadcast(obj) {
  const text = JSON.stringify(obj);
  for (const socket of clients) {
    try { wsSend(socket, text); } catch { clients.delete(socket); }
  }
}

function handleWs(socket) {
  clients.add(socket);
  wsSend(socket, JSON.stringify({ type: 'history', messages: timeline }));
  let buffer = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 2) return;
      const opcode = buffer[0] & 0x0f;
      const masked = (buffer[1] & 0x80) !== 0;
      let len = buffer[1] & 0x7f;
      let offset = 2;
      if (len === 126) { if (buffer.length < 4) return; len = buffer.readUInt16BE(2); offset = 4; }
      else if (len === 127) { if (buffer.length < 10) return; len = Number(buffer.readBigUInt64BE(2)); offset = 10; }
      const maskLen = masked ? 4 : 0;
      if (buffer.length < offset + maskLen + len) return;
      let payload = buffer.subarray(offset + maskLen, offset + maskLen + len);
      if (masked) {
        const mask = buffer.subarray(offset, offset + 4);
        payload = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]));
      }
      buffer = buffer.subarray(offset + maskLen + len);
      if (opcode === 0x8) { socket.end(); clients.delete(socket); return; }
      if (opcode === 0x9) continue; // ping：最小实现忽略
      if (opcode !== 0x1) continue;
      let data;
      try { data = JSON.parse(payload.toString('utf8')); } catch { continue; }
      if (data.type === 'say' && typeof data.text === 'string' && data.text.trim()) {
        const text = data.text.trim().slice(0, 4000);
        pushMessage(data.author || '老板', 'user', text);
        orchestrate(text).catch((err) => console.error('orchestrate error', err));
      }
    }
  });
  socket.on('close', () => clients.delete(socket));
  socket.on('error', () => clients.delete(socket));
}

/* ---------- HTTP ---------- */
const indexHtml = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, members: MEMBERS, host: HOST_NAME, modelConfigured: Boolean(MODEL_API_BASE && MODEL_NAME) }));
  }
  if (url.pathname === '/api/members') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({
      host: HOST_NAME,
      members: MEMBERS.map((name) => ({ name, status: MODEL_API_BASE ? 'configured' : 'demo' })),
    }));
  }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(indexHtml);
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

server.on('upgrade', (req, socket) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/ws' || !req.headers['sec-websocket-key']) {
    socket.destroy();
    return;
  }
  socket.write([
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${wsAccept(req.headers['sec-websocket-key'])}`,
    '', '',
  ].join('\r\n'));
  handleWs(socket);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`group-chat listening on :${PORT} (host=${HOST_NAME}, members=${MEMBERS.join('/')}, model=${MODEL_API_BASE ? MODEL_NAME : 'demo-echo'})`);
});
