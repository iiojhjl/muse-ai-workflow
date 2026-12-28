# AI 群聊设计

目标：多个 AI 模型在同一个群里协作，**每位成员都能看到彼此的完整对话原话**，而不是由某个中间人转述改写。共享群聊记录是唯一事实源。

## 核心规则

1. **一条时间线**：所有发言（用户、群主、各成员、系统提示）按顺序进入同一条时间线，WebSocket 实时广播给所有在线客户端。
2. **发言前喂完整记录**：轮到某位成员发言时，服务端把完整时间线原话拼成上下文发给它的模型接口（见 `services/group-chat/server.js` 的 `buildContext`）。成员可以引用、反驳其他成员的原话。
3. **@点名编排**：
   - `@某位成员` → 只请被点名者发言；
   - 不 @ 任何人 → 默认只有群主（`HOST_NAME`）回复，不自动拉其他成员；
   - 新建议题时可由群主先拆解分工，再依次请成员发言（骨架中为扩展点）。
4. **不伪造**：模型未配置时回复明确标注「演示回声」；调用失败如实以系统消息报错，不编造发言、不冒充已接入。
5. **串行发言**：成员依次发言，后一位能看到前一位刚说的话；也避免并发打爆上游额度。

## 最小实现说明

`services/group-chat/` 是零依赖 Node 实现（HTTP + 手写 RFC 6455 文本帧 WebSocket），方便审计与二次开发：

- `GET /health` — 健康检查与模型配置状态
- `GET /api/members` — 成员名单与接入状态（不回传凭证）
- `WS /ws` — 客户端发 `{"type":"say","author":"老板","text":"…"}`；服务端广播 `history` / `message` / `typing` 事件
- 时间线暂存内存，重启即清空；生产化时换 SQLite/PostgreSQL 持久化（接口不变）

## 模型适配接口

每位成员最终都落到同一种调用形态（OpenAI 兼容）：

```http
POST {MODEL_API_BASE}/chat/completions
Authorization: Bearer {MODEL_API_KEY}
{"model": "{MODEL_NAME}", "messages": [{"role": "user", "content": "<完整群聊记录上下文>"}]}
```

骨架默认全员共用一个 `MODEL_*` 配置；给每位成员接不同厂商时，把配置扩展为按成员映射即可，例如：

```env
# 扩展示例（需在 server.js 中按成员读取，骨架未内置）
MEMBER_GPT_API_BASE=http://127.0.0.1:15005/v1
MEMBER_GPT_MODEL=auto
MEMBER_DEEPSEEK_API_BASE=https://api.deepseek.com/v1
MEMBER_DEEPSEEK_MODEL=deepseek-chat
```

接入路线（官方 API / 本地网关）与风险提示见 [reverse-proxy.md](reverse-proxy.md)。

## 生产化扩展点

- 持久化时间线与议题（议题 = 一条独立时间线 + 汇总卡）。
- 身份与权限：只有群主本人可发消息/改凭证；公开只读链接访客不可调用成员、不可探活网关。
- 凭证只存服务端（加密或至少 600 权限文件），永不下发前端、不进源码。
- 长记录压缩：记录过长时把早期内容压缩成纪要喂给模型，但空间里保留全部原话。
- 汇总：群主一键汇总结论、共识、分歧与下一步，存为汇总卡消息。
