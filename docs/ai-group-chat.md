# AI 群聊设计（已实现）

目标：多个 AI 模型在同一个群里协作，**每位成员都能看到彼此的完整对话原话**，
而不是由中间人转述改写。共享群聊记录是唯一事实源。
`services/group-chat/` 是零依赖 Node 完整实现（HTTP + 手写 RFC 6455 WebSocket），
下载即可运行，`bash scripts/verify.sh` 可实测下述全部规则。

## 群规（与作者工作区一致）

1. **一条时间线**：老板、群主、成员、系统提示按顺序进同一议题时间线，WS 实时广播。
2. **发言前喂完整记录**：轮到谁发言，服务端把完整记录原话拼成上下文发给它的模型
   （`server.js` 的 `buildContext`，最近 200 条 / 6 万字封顶）。成员能引用、反驳彼此原话。
3. **@ 编排**：
   - 不 @ 任何人 → 默认只有群主（`HOST_NAME`，默认 Muse）回复；
   - `@某位成员`（打字或下拉选择都算，支持全角＠与别名如 @豆包/@ChatGPT）→ 只请被点名者；
   - `@所有人` / `@全体成员` / `@大家` → GPT、DeepSeek、Doubao、Gemini 依次发言；
   - 新建议题 → 群主先拆解，再请四位成员依次认领发言。
4. **成员互 @ 链式回信**：成员发言里 @ 了别人，服务端直接触发对方回信
   （链深上限 3、单链 12 人次防循环），**不依赖前端页面打开**。
5. **自动推进 + 证据门槛**：议题默认开启自动推进，每分钟（`AUTO_ADVANCE_INTERVAL_MS`）
   请成员互相督促推进目标；发言必须带实物证据（文件/提交/输出/链接/产出文本），
   连续 2 轮无新证据自动暂停并在群里点名，老板发言或点「恢复推进」继续。
   不降速、到轮次上限自动续轮；防空转靠证据门槛。
6. **不伪造**：未配置模型的成员明确标注「演示模式」并回演示回声；
   调用失败（上游拦截/限流/掉线）排队退避重试（1→2→5→10 分钟，同成员合并），到期自动补回，群里如实播报，不编造发言。
7. **串行发言**：成员依次发言，后一位能看到前一位刚说的话，也避免并发打爆上游。

## 界面

白底群聊（`services/group-chat/public/index.html`）：成员头像/颜色/在线状态点
（绿=已配置真实模型，黄=演示模式）、议题列表、左右气泡、引用回复、
回车发送（Shift+回车换行、输入法组词不误发）、@ 下拉选人。
长议题防卡：首屏只渲染最近 80 条、向上增量加载、WS 增量 append、
断线时 `afterId` 增量轮询，打字不触发列表重渲染。

## 接口

| 接口 | 说明 |
|---|---|
| `GET /health` | 健康检查、成员名单、已配置成员 |
| `GET /api/members` | 成员与接入状态（只暴露模型名，永不回传凭证） |
| `GET/POST /api/discussions` | 议题列表 / 新建议题（自动拆解发言） |
| `GET /api/discussions/:id/messages?afterId=&beforeId=&limit=` | 增量/翻页取消息 |
| `POST /api/discussions/:id/messages` | 老板发言（触发群规编排） |
| `POST /api/discussions/:id/auto-advance` | 开关/恢复自动推进 |
| `POST /api/discussions/:id/run` | 立即推进一轮 |
| `WS /ws` | 发 `{"type":"say","discussionId":1,"text":"…"}`；收 `message`/`typing`/`discussion` 事件 |

消息持久化到 JSON 文件（`DATA_FILE`，默认 `services/group-chat/data/chat.json`，
Docker 下用命名卷）。量大时可换 SQLite，接口不变。

## 模型适配（每位成员独立配置）

任意 OpenAI 兼容接口：`POST {BASE}/chat/completions`。
每位成员单独配置，留空回退通用 `MODEL_*`，再留空即演示模式：

```env
MEMBER_GPT_BASE=http://127.0.0.1:15005/v1
MEMBER_GPT_MODEL=auto
MEMBER_DEEPSEEK_BASE=https://api.deepseek.com
MEMBER_DEEPSEEK_MODEL=deepseek-flash
MEMBER_DOUBAO_BASE=http://127.0.0.1:8800/v1
MEMBER_DOUBAO_MODEL=doubao
MEMBER_GEMINI_BASE=http://127.0.0.1:18083/v1
MEMBER_GEMINI_MODEL=gemini-3.6-flash
```

（端口为作者工作区的示例值，按你自己的网关改；凭证只放 `.env`。）
接入路线与风险见 [reverse-proxy.md](reverse-proxy.md)。

## 与作者工作区的差异

本仓库已含成员工具桥（只读自动留痕、write 审批真写入）、退避重试队列与 3D 任务看板。
作者工作区另有：微信推送通道、任务与群聊深度联动、成员发言回填分工任务、
议题纪要卡与结项报告。本仓库实现群聊核心闭环，
上述联动未包含，见 README「与作者工作区的差异」表。


## 工具桥（v0.3）

成员在发言中输出结构化工具块即可动手：

    ```tool
    {"tool":"read_file","args":{"path":"README.md"}}
    ```

- 只读工具 `list_dir` / `read_file`（可带 start_line/end_line 分段）/ `search_text`
  自动执行，结果回群留痕，成员据结果继续发言。
- `write_file` 进审批队列：群聊侧栏「🛠️ 工具桥审批」看 diff 预览，批准后真写入
  工作目录（`TOOL_WORKSPACE` 环境变量，默认仓库根），驳回不写入。
- 路径白名单只限工作目录内相对路径；凭证类文件名（.env、*token*、*cookie*、
  私钥等，.env.example 除外）、越界路径、指向白名单外的符号链接一律拒绝。
- 接口：`POST /api/tools`、`GET /api/tool-requests`、
  `POST /api/tool-requests/:id/approve|reject`、`GET /api/retries`。
