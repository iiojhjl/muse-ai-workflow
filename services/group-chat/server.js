'use strict';
/**
 * AI 工作群服务（零依赖，Node >= 18）
 *
 * 功能（与作者工作区群聊同规）：
 * - 议题列表 + 共享时间线：成员发言前喂完整记录原话，不中间转述。
 * - 群规：不 @ 任何人 → 只有群主回复；@谁 → 只请被点名者；
 *   @所有人/@全体成员/@大家 → 四位成员依次发言。
 * - 成员互 @：服务端解析成员发言里的 @ 并链式触发回信
 *   （链深上限 3、单链 12 人次防循环），不依赖前端页面打开。
 * - 自动推进：议题目标未达成时按间隔请成员互相督促；证据门槛——
 *   发言必须带实物证据（文件/提交/输出/链接/产出文本），
 *   连续无新证据则暂停并在群里点名缺什么，不空转、不降速。
 * - 引用回复、回车发送（前端）、增量加载（afterId）防长议题卡顿。
 * - 消息持久化到 JSON 文件（DATA_FILE，默认 ./data/chat.json）。
 *
 * 模型接入：任意 OpenAI 兼容接口。每位成员可单独配置
 *   MEMBER_<NAME>_BASE / MEMBER_<NAME>_KEY / MEMBER_<NAME>_MODEL
 * 未单独配置时回退到 MODEL_API_BASE / MODEL_API_KEY / MODEL_NAME。
 * 未配置的成员明确标注「演示模式」，回复是演示回声，绝不伪造。
 * 凭证只走环境变量，永不写进代码、日志或接口响应。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST_NAME = process.env.HOST_NAME || 'Muse';
const MEMBERS = (process.env.MEMBERS || 'GPT,DeepSeek,Doubao,Gemini')
  .split(',').map((s) => s.trim()).filter(Boolean);
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'chat.json');
const AUTO_INTERVAL_MS = parseInt(process.env.AUTO_ADVANCE_INTERVAL_MS || '60000', 10);
const MODEL_TIMEOUT_MS = parseInt(process.env.MODEL_TIMEOUT_MS || '120000', 10);

const MEMBER_META = {
  [HOST_NAME]: { color: '#7c5cff', emoji: '👑', role: '群主' },
  GPT: { color: '#10a37f', emoji: '🟢', role: '代码与文档' },
  DeepSeek: { color: '#4d6bfe', emoji: '🔵', role: '推理与核验' },
  Doubao: { color: '#ff7a45', emoji: '🟠', role: '中文与内容' },
  Gemini: { color: '#1ba8cb', emoji: '💎', role: '长文档与视觉' },
  Qwen: { color: '#6c3ce9', emoji: '🟣', role: '通用' },
};
const ALIASES = { ChatGPT: 'GPT', 群主: HOST_NAME, Muse: HOST_NAME, 豆包: 'Doubao', 千问: 'Qwen' };

function memberConfig(name) {
  const key = name.toUpperCase().replace(/[^A-Z0-9]/g, '_');
  const base = (process.env[`MEMBER_${key}_BASE`] || process.env.MODEL_API_BASE || '').replace(/\/$/, '');
  const apiKey = process.env[`MEMBER_${key}_KEY`] || process.env.MODEL_API_KEY || '';
  const model = process.env[`MEMBER_${key}_MODEL`] || process.env.MODEL_NAME || '';
  return { base, apiKey, model, configured: Boolean(base && model) };
}
function allSpeakers() { return [HOST_NAME, ...MEMBERS]; }

/* ---------------- 持久化 ---------------- */
let db = { nextDiscussionId: 1, nextMessageId: 1, discussions: [] };
function loadDb() {
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    if (parsed && Array.isArray(parsed.discussions)) db = parsed;
  } catch { /* 首次运行或文件损坏：从空白开始，不伪造历史 */ }
  if (!db.discussions.length) {
    createDiscussion('欢迎来到 AI 工作群',
      '在群里说一句话：不 @ 任何人默认群主回复；@某位成员只请他发言；@所有人四位依次发言。',
      '熟悉群规并配置模型接口');
  }
}
let saveTimer = null;
function saveDb() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
      const tmp = DATA_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
      fs.renameSync(tmp, DATA_FILE);
    } catch (err) { console.error('save failed:', err.message); }
  }, 150);
}
function createDiscussion(title, brief, goal) {
  const d = {
    id: db.nextDiscussionId++, title: String(title || '未命名议题').slice(0, 120),
    brief: String(brief || '').slice(0, 4000), goal: String(goal || '').slice(0, 1000),
    status: 'open', createdAt: new Date().toISOString(), messages: [],
    autoAdvance: { enabled: true, round: 0, maxRounds: 20, noEvidenceRounds: 0, paused: false, lastRunAt: null },
  };
  db.discussions.push(d);
  if (d.brief) pushMessage(d, '老板', 'user', d.brief, null, { silent: true });
  saveDb();
  broadcast({ type: 'discussion', discussion: publicDiscussion(d) });
  return d;
}
function publicDiscussion(d) {
  const last = d.messages[d.messages.length - 1];
  return {
    id: d.id, title: d.title, brief: d.brief, goal: d.goal, status: d.status,
    createdAt: d.createdAt, messageCount: d.messages.length,
    lastMessageAt: last ? last.ts : d.createdAt, autoAdvance: d.autoAdvance,
  };
}
function getDiscussion(id) { return db.discussions.find((d) => d.id === Number(id)); }

/* ---------------- 消息与广播 ---------------- */
const clients = new Set();
function pushMessage(d, author, role, text, quoteId, opts = {}) {
  const msg = {
    id: db.nextMessageId++, discussionId: d.id, author, role,
    text: String(text).slice(0, 20000), quoteId: quoteId || null,
    ts: new Date().toISOString(),
  };
  d.messages.push(msg);
  saveDb();
  if (!opts.silent) broadcast({ type: 'message', message: msg });
  return msg;
}

/* ---------------- @ 解析 ---------------- */
function parseMentions(text) {
  if (/@(所有人|全体成员|大家)/.test(text) || /＠(所有人|全体成员|大家)/.test(text)) {
    return { all: true, names: [...MEMBERS] };
  }
  const found = [];
  for (const name of [...allSpeakers(), ...Object.keys(ALIASES)]) {
    if (text.includes('@' + name) || text.includes('＠' + name)) {
      const canonical = ALIASES[name] || name;
      if (allSpeakers().includes(canonical) && !found.includes(canonical)) found.push(canonical);
    }
  }
  return { all: false, names: found };
}

/* ---------------- 证据门槛 ---------------- */
const EVIDENCE_RE = /(https?:\/\/|[\w./-]+\.(js|ts|json|md|sh|html|css|py|ya?ml|toml)\b|commit\s*[0-9a-f]{7,}|\b[0-9a-f]{7,40}\b|```|输出[:：]|exit\s*code|HTTP\s*\d{3}|文件[:：]|路径[:：])/i;
function hasEvidence(text) { return EVIDENCE_RE.test(text || ''); }

/* ---------------- 模型调用 ---------------- */
function buildContext(d, member, instruction) {
  const lines = d.messages.slice(-200)
    .map((m) => `${m.author}: ${m.text}`).join('\n').slice(-60000);
  return [
    `你是 AI 工作群成员「${member}」。议题：${d.title}。目标：${d.goal || d.brief || '完成议题'}`,
    '以下是群聊完整记录原话（共享时间线为唯一事实源）。看着全部记录直接发言，',
    '可以回应、反驳、补充其他成员的原话；不要复述整段记录，不要替别人发言。',
    '发言纪律：带实物证据（文件路径/提交号/命令输出/链接/具体产出文本）；',
    '没有新证据不要重复表态，明确说缺什么证据、谁去拿。需要别人接力时 @ 对方。',
    instruction ? `本轮要求：${instruction}` : '',
    '--- 群聊记录开始 ---', lines || '（暂无记录）', '--- 群聊记录结束 ---',
  ].filter(Boolean).join('\n');
}

async function callModel(d, member, instruction) {
  const cfg = memberConfig(member);
  if (!cfg.configured) {
    // 演示模式：明确标注，不伪造真实模型发言。
    // 若上一条发言明确要求「接力给某人」，演示回声会带上该 @，
    // 以便离线验证互 @ 链式回信机制。
    const last = d.messages[d.messages.length - 1];
    let relay = '';
    if (last && last.author !== member) {
      const names = [...allSpeakers(), ...Object.keys(ALIASES)].join('|');
      const m = last.text.match(new RegExp('接力给\\s*[@＠]?(' + names + ')'));
      if (m) {
        const target = ALIASES[m[1]] || m[1];
        if (allSpeakers().includes(target) && target !== member) {
          relay = ` @${target} 请接力（演示模式链式回信）。`;
        }
      }
    }
    return `（演示模式，未配置 ${member} 的模型接口）${member} 已看到议题「${d.title}」的完整记录` +
      `（共 ${d.messages.length} 条）。配置 MEMBER_${member.toUpperCase()}_BASE / _MODEL 后这里将是真实模型回复。${relay}`;
  }
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), MODEL_TIMEOUT_MS);
      const res = await fetch(`${cfg.base}/chat/completions`, {
        method: 'POST', signal: ctrl.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: cfg.model, stream: false,
          messages: [{ role: 'user', content: buildContext(d, member, instruction) }],
        }),
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`上游 HTTP ${res.status}`);
      const data = await res.json();
      const text = data?.choices?.[0]?.message?.content;
      if (!text) throw new Error('上游返回空内容');
      return text;
    } catch (err) {
      lastErr = err;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
  throw lastErr;
}

/* ---------------- 编排：群规 + 互 @ 链 ---------------- */
const queues = new Map();
function enqueue(d, job) {
  const prev = queues.get(d.id) || Promise.resolve();
  const next = prev.then(job, job);
  queues.set(d.id, next.catch(() => {}));
  return next;
}

async function speak(d, member, instruction, chain) {
  broadcast({ type: 'typing', discussionId: d.id, member });
  try {
    const reply = await callModel(d, member, instruction);
    const msg = pushMessage(d, member, member === HOST_NAME ? 'host' : 'member', reply);
    if (chain.depth < 3 && chain.count < 12) {
      const { names } = parseMentions(reply);
      for (const target of names) {
        if (target === member || chain.count >= 12) continue;
        chain.count++;
        await speak(d, target, `${member} 在群里 @ 了你，请看着完整记录回信。`,
          { depth: chain.depth + 1, count: chain.count });
      }
    }
    return msg;
  } catch (err) {
    return pushMessage(d, '系统', 'system',
      `${member} 暂时回不了（${err.message}）。已记录，恢复后可重新 @ 他；其他成员不受影响。`);
  } finally {
    broadcast({ type: 'typing-done', discussionId: d.id, member });
  }
}

function orchestrate(d, userText) {
  const { names } = parseMentions(userText);
  const speakers = names.length ? names : [HOST_NAME];
  return enqueue(d, async () => {
    const chain = { depth: 0, count: speakers.length };
    for (const member of speakers) await speak(d, member, '', chain);
  });
}

/* ---------------- 自动推进 + 证据门槛 ---------------- */
async function autoAdvanceRun(d) {
  const aa = d.autoAdvance;
  if (!aa.enabled || aa.paused || d.status !== 'open') return { skipped: true };
  aa.lastRunAt = new Date().toISOString();
  const recentMember = d.messages
    .filter((m) => m.role === 'member' || m.role === 'host').slice(-MEMBERS.length);
  const anyEvidence = recentMember.some((m) => hasEvidence(m.text));
  if (recentMember.length && !anyEvidence) {
    aa.noEvidenceRounds++;
    if (aa.noEvidenceRounds >= 2) {
      aa.paused = true;
      pushMessage(d, '系统', 'system',
        '自动推进暂停：连续 2 轮发言无实物证据（文件/提交/输出/链接/产出文本）。' +
        '请先交证据再发言；老板在群里发言或点「恢复推进」即可继续。');
      saveDb();
      return { paused: true, reason: 'no-evidence' };
    }
  } else {
    aa.noEvidenceRounds = 0;
  }
  if (aa.round >= aa.maxRounds) aa.maxRounds += 10;
  aa.round++;
  saveDb();
  broadcast({ type: 'discussion', discussion: publicDiscussion(d) });
  await enqueue(d, async () => {
    const chain = { depth: 0, count: 0 };
    for (const member of MEMBERS) {
      chain.count++;
      await speak(d, member,
        `自动推进第 ${aa.round} 轮：目标「${d.goal || d.title}」未达成。` +
        '发言必须带实物证据；没新证据就明确说缺什么、谁去拿，不要重复表态。需要接力就 @ 对方。',
        chain);
    }
  });
  return { round: aa.round };
}
setInterval(() => {
  for (const d of db.discussions) {
    if (d.autoAdvance.enabled && !d.autoAdvance.paused && d.status === 'open') {
      autoAdvanceRun(d).catch((err) => console.error('auto-advance error', err.message));
    }
  }
}, AUTO_INTERVAL_MS).unref();

/* ---------------- WebSocket（RFC 6455 文本帧） ---------------- */
function wsAccept(key) {
  return crypto.createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
}
function wsSend(socket, text) {
  const payload = Buffer.from(text);
  let header;
  if (payload.length < 126) header = Buffer.from([0x81, payload.length]);
  else if (payload.length < 65536) {
    header = Buffer.alloc(4); header[0] = 0x81; header[1] = 126; header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10); header[0] = 0x81; header[1] = 127; header.writeBigUInt64BE(BigInt(payload.length), 2);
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
  wsSend(socket, JSON.stringify({ type: 'hello', host: HOST_NAME, members: MEMBERS }));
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
      if (opcode === 0x9) {
        try { socket.write(Buffer.from([0x8a, 0])); } catch { /* ignore */ }
        continue;
      }
      if (opcode !== 0x1) continue;
      let data;
      try { data = JSON.parse(payload.toString('utf8')); } catch { continue; }
      if (data.type === 'say' && typeof data.text === 'string' && data.text.trim()) {
        const d = getDiscussion(data.discussionId) || db.discussions[0];
        if (!d) continue;
        const text = data.text.trim().slice(0, 8000);
        if (d.autoAdvance.paused) { d.autoAdvance.paused = false; d.autoAdvance.noEvidenceRounds = 0; }
        pushMessage(d, data.author || '老板', 'user', text, data.quoteId || null);
        orchestrate(d, text).catch((err) => console.error('orchestrate error', err.message));
      }
    }
  });
  socket.on('close', () => clients.delete(socket));
  socket.on('error', () => clients.delete(socket));
}

/* ---------------- HTTP ---------------- */
const indexHtml = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));
function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); } });
  });
}
function membersPayload() {
  return allSpeakers().map((name) => {
    const cfg = memberConfig(name);
    const meta = MEMBER_META[name] || { color: '#888888', emoji: '🤖', role: '成员' };
    return {
      name, ...meta, isHost: name === HOST_NAME,
      status: cfg.configured ? 'configured' : 'demo',
      model: cfg.configured ? cfg.model : null,
    };
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    if (p === '/health') {
      return sendJson(res, 200, {
        ok: true, service: 'group-chat', host: HOST_NAME, members: MEMBERS,
        discussions: db.discussions.length,
        configured: membersPayload().filter((m) => m.status === 'configured').map((m) => m.name),
      });
    }
    if (p === '/api/members') return sendJson(res, 200, { host: HOST_NAME, members: membersPayload() });
    if (p === '/api/discussions' && req.method === 'GET') {
      return sendJson(res, 200, { discussions: db.discussions.map(publicDiscussion) });
    }
    if (p === '/api/discussions' && req.method === 'POST') {
      const body = await readBody(req);
      const d = createDiscussion(body.title, body.brief, body.goal);
      if (body.breakdown !== false) {
        enqueue(d, async () => {
          const chain = { depth: 0, count: 0 };
          await speak(d, HOST_NAME, '新议题拆解：拆成可执行分工并点名，发言带实物证据要求。', chain);
          for (const member of MEMBERS) {
            chain.count++;
            await speak(d, member, '按群主拆解认领分工并给出第一步产出，带实物证据。', chain);
          }
        }).catch((err) => console.error('breakdown error', err.message));
      }
      return sendJson(res, 201, { discussion: publicDiscussion(d) });
    }
    const m = p.match(/^\/api\/discussions\/(\d+)(\/messages|\/auto-advance|\/run)?$/);
    if (m) {
      const d = getDiscussion(m[1]);
      if (!d) return sendJson(res, 404, { error: 'discussion not found' });
      if (!m[2] && req.method === 'GET') return sendJson(res, 200, { discussion: publicDiscussion(d) });
      if (m[2] === '/messages' && req.method === 'GET') {
        const afterId = Number(url.searchParams.get('afterId') || 0);
        const beforeId = Number(url.searchParams.get('beforeId') || 0);
        const limit = Math.min(Number(url.searchParams.get('limit') || 80), 500);
        let msgs = d.messages;
        if (afterId) msgs = msgs.filter((x) => x.id > afterId);
        else if (beforeId) msgs = msgs.filter((x) => x.id < beforeId).slice(-limit);
        else msgs = msgs.slice(-limit);
        return sendJson(res, 200, { messages: msgs, messageCount: d.messages.length });
      }
      if (m[2] === '/messages' && req.method === 'POST') {
        const body = await readBody(req);
        if (!body.text || !String(body.text).trim()) return sendJson(res, 400, { error: 'text required' });
        if (d.autoAdvance.paused) { d.autoAdvance.paused = false; d.autoAdvance.noEvidenceRounds = 0; }
        const msg = pushMessage(d, body.author || '老板', 'user', String(body.text).trim(), body.quoteId || null);
        orchestrate(d, msg.text).catch((err) => console.error('orchestrate error', err.message));
        return sendJson(res, 201, { message: msg });
      }
      if (m[2] === '/auto-advance' && req.method === 'POST') {
        const body = await readBody(req);
        if (typeof body.enabled === 'boolean') d.autoAdvance.enabled = body.enabled;
        if (body.resume) { d.autoAdvance.paused = false; d.autoAdvance.noEvidenceRounds = 0; }
        if (body.maxRounds) d.autoAdvance.maxRounds = Number(body.maxRounds);
        saveDb();
        broadcast({ type: 'discussion', discussion: publicDiscussion(d) });
        return sendJson(res, 200, { autoAdvance: d.autoAdvance });
      }
      if (m[2] === '/run' && req.method === 'POST') {
        const result = await autoAdvanceRun(d);
        return sendJson(res, 200, { result, autoAdvance: d.autoAdvance });
      }
    }
    if (p === '/' || p === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(indexHtml);
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
  } catch (err) {
    sendJson(res, 500, { error: err.message });
  }
});

server.on('upgrade', (req, socket) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/ws' || !req.headers['sec-websocket-key']) { socket.destroy(); return; }
  socket.write([
    'HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${wsAccept(req.headers['sec-websocket-key'])}`, '', '',
  ].join('\r\n'));
  handleWs(socket);
});

loadDb();
server.listen(PORT, '0.0.0.0', () => {
  const configured = membersPayload().filter((x) => x.status === 'configured').map((x) => x.name);
  console.log(`group-chat listening on :${PORT} host=${HOST_NAME} members=${MEMBERS.join('/')} ` +
    `configured=${configured.join(',') || 'none(demo)'} data=${DATA_FILE}`);
});
