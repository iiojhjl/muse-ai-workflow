# 统一任务系统与多 AI 协作（v0.4）

3D 办公楼不再只是可视化界面：任务、协作、审批都在服务端同一份数据里，
群聊、看板、3D、手机读到的是同一个事实。

## 一、任务数据统一（单一事实源）

- 任务存服务端 **SQLite**（`node:sqlite`，零依赖），数据文件 `TASK_DB`
  （默认 `data/tasks.db`，Docker 数据卷持久化，重启不丢）。
  运行环境没有 `node:sqlite`（Node < 22.5）时回退 JSON 文件
  （`TASK_DB + '.json'`），启动日志与 `/health` 会明说后端类型，不假装。
- 每个任务：唯一 ID、标题、目标、负责人、协作者、交叉审核员、优先级、
  截止时间、依赖（前置任务 ID 列表）、状态、执行日志、交付物、审批记录、
  预算（最大轮次/最大重试）。
- 状态机：`todo 待执行 → doing 执行中 → review 待审批 → done 已交付`，
  另有 `blocked 阻塞 / failed 失败 / cancelled 取消`。非法迁移返回 409 并说明
  当前状态能去哪；前置未交付不能开始（`force` 可越过但留痕）。
- **执行成功 ≠ 交付**：必须提交交付物（成果 `summary` + 证据 `evidence`，
  文件/提交/输出/链接）进待审批，审核通过才归档已交付；驳回退回执行中。
- 实时同步：`GET /api/events`（SSE）连接即发全量快照、之后增量推送，
  断线自动重连再同步；群聊 WebSocket 同步广播任务变更。
  电脑建任务、手机打开自动出现；任一端改状态，另一端实时更新。

## 二、多智能体协作闭环

- **组织结构可配置**：`ORG_JSON` 环境变量或 `ORG_CONFIG` 文件（JSON 数组），
  每项 `{name, role, skills, coordinator}`。默认 Muse 为总协调员
  （拆解/选模型/监督/汇总），其余成员分工可自定义，不固定绑定模型——
  换模型只改 `MEMBER_<NAME>_BASE/_KEY/_MODEL` 接入配置。`GET /api/org` 查看。
- **依赖接力**：任务可声明 `dependsOn`；下游设 `autoStart: true` 时，
  前置全部审批交付后自动开工。无依赖的任务可并行执行，互不阻塞。
- **交叉审核**：任务指派 `reviewer` 后，交付进待审批时自动请审核员审核，
  意见入审批记录（不代替老板审批）；也可手动 `POST /api/tasks/:id/cross-review`
  或直接提交意见 `POST /api/tasks/:id/review`。
- **预算闸门**：`maxRounds`（最大执行轮次）超限自动阻塞并说明原因，
  防 AI 互相聊天无产出；`maxRetries` 控制失败重试，超限进 `failed`，
  任务与日志保留不丢失。模型掉线/超时进阻塞或失败，不丢任务。
- **幂等**：创建/执行/交付带 `Idempotency-Key` 头（或 `idempotencyKey` 字段），
  重复提交返回原结果不重复执行；执行中的任务重复点执行返回 409。
- 成员执行复用群聊同一模型通道；未配置模型的成员为**演示模式**，
  交付物明确标注 `demo: true`，绝不伪造真实产出。
- 文件写入仍走工具桥审批：未经批准的 `write_file` 不会落盘。

## 三、真实状态驱动 3D

- 员工位置/颜色由服务端任务事件驱动：执行中回工位、待审批去 5F 审批区、
  讨论（成员正在发言）去 4F 会议室、阻塞变红并在状态栏显示原因、空闲走动。
- 不显示虚构进度百分比；没有真实进度时标「执行中 / 等待响应」。
- 点员工看其任务详情（成果、证据、交叉审核意见、日志）。
- 手机模式：纯看板（关 3D 渲染省电）与纯群聊两种，任务数据同一份。
- 旧版看板 localStorage 数据不自动迁移：检测到时看板顶部出现一键导入按钮；
  逐条导入、确认服务端保存成功才删对应本地记录，失败的保留本地并逐条报告、可重试。

## 四、远程办公与安全

- 云服务器部署后，关掉本地电脑，手机仍可派活、看实时状态、暂停、审批。
  依赖本地设备的任务请在目标里注明；设备离线时成员执行会进阻塞并说明，
  不假装继续工作。
- **访问令牌**：设置 `ACCESS_TOKEN` 后，`/api/*` 与 WebSocket 需带
  `Authorization: Bearer <令牌>` 或 `?token=<令牌>`（3D 页用 `?token=` 打开）。
  未设置时无鉴权，只应在本地回环/内网使用。
- 模型密钥只存服务端 `.env`，不进前端、不进仓库；内部端口（3000/8080）
  只绑回环，公网只开 nginx 80/443 + HTTPS（见 `nginx/default.conf.example`，
  反代需放行 SSE 长连接：`proxy_buffering off`）。

## API 一览

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/auth/ticket` | 带 Bearer 换 SSE/WS 一次性票据（60 秒单次） |
| GET | `/api/tasks` | 任务列表（可 `?status=` 过滤） |
| POST | `/api/tasks/import-legacy` | 旧看板全字段迁移导入（状态映射，失败 400） |
| POST | `/api/tasks` | 建任务（支持幂等键） |
| GET/PATCH | `/api/tasks/:id` | 查/改任务字段 |
| POST | `/api/tasks/:id/transition` | 状态迁移 `{to, reason, force}` |
| POST | `/api/tasks/:id/execute` | 请负责人执行（预算/依赖/幂等闸门） |
| POST | `/api/tasks/:id/deliver` | 提交交付物 `{summary, evidence, files}` |
| POST | `/api/tasks/:id/approve` / `/reject` | 审批通过归档 / 驳回重做；必须带实际查看的 `deliverableVersion`+`deliverableHash`，缺失 400、与最新不一致 409 带当前版本（v0.4.4） |
| POST | `/api/tasks/:id/review` / `/cross-review` | 提交审核意见 / 请审核员审核 |
| POST | `/api/tasks/:id/log` | 追加执行日志 |
| GET | `/api/events` | SSE 快照 + 实时事件 |
| GET | `/api/org` | 组织结构与成员状态 |

验收：`bash scripts/verify.sh` 覆盖跨端同数据、SSE 事件、两成员协作+
交叉审核+审批归档、依赖接力、幂等、预算闸门、重启持久化、令牌鉴权、
未批准写入被拒与原群聊/3D/工具桥回归。

## 五、v0.4.1 稳定性补丁

- **公网路由统一**：单域名口径 `/` = 3D 静态、`/chat/` = 群聊页面、
  `/api/` + `/ws` = 后端（不剥前缀）。前端一律同源请求 `/api/...`，
  API 不再落到 3D 静态服务；本地 compose 直连（3D 在 8080）时自动指向同机 3000。
- **取消真中断**：取消任务触发 AbortController 中断在途模型请求（不再耗额度），
  执行代次号守卫保证旧请求返回不覆盖取消后的状态。
- **交付证据可靠**：任务执行接入工具桥，成员 tool 块真执行只读工具
  （含 `run_verify` 白名单命令：`git status`/`git log`/`node --check <文件>`），
  真实执行记录进交付物；模型自述证据与程序验证分开标注，
  无工具记录的交付明确标「未经程序验证」；`write_file` 仍走审批、批准前不写入。
- **迁移不丢数据**：旧看板逐条导入，成功才删本地记录，失败保留可重试。
- 验收：`scripts/v041-check.js`（等价反代路由+鉴权、双客户端跨端模拟、
  慢 mock 取消中断、工具证据、迁移失败保留）已并入 `scripts/verify.sh`。
  真 nginx/HTTPS 与真机手机仍建议部署后实测。

## 六、v0.4.2 复审修复

- **证据不误判**：`run_verify` 退出码非零记 `ok:false` 带退出码；
  `verified` 只在真实工具成功（run_verify 须退出码 0）时为真。
  手动提交交付接口剥离客户端自填的 `verified`/`programEvidence`/
  `toolRecords`，验证字段一律服务端生成。
- **审批门槛**：无交付物（或缺成果/证据）不得迁移到待审批、
  不得批准归档，服务端 409 说明缺什么。
- **一次性票据**：SSE/WS 先带 Bearer 调 `POST /api/auth/ticket`
  换 60 秒单次票据再连，访问令牌不进 URL/日志，旧 `?token=` 停用；
  换令牌后前端断开旧连接重连，地址栏 token 自动抹掉。
- **迁移全字段**：`POST /api/tasks/import-legacy` 映射标题/负责人/状态/
  优先级/截止/目标/创建时间（状态别名表在 `tasks.js`），无法映射 400
  保留本地；旧 review/done 无原始证据时补如实标注的迁移记录。
- 验收：`scripts/v042-check.js` 并入 verify；真机联调照
  [field-test-checklist.md](field-test-checklist.md) 逐项测，
  CI 模拟通过不等于真机验收。

## 七、v0.4.3 规格补齐

- **证据三档**：模型自述 / 工具执行记录 / 实际验证通过分开；
  `verified` 只由 `run_verify` 退出码 0 产生，读文件成功只是工具记录；
  `run_verify` 结构化记录状态、退出码、输出、起止时间，超时标失败。
  `write_file` 待审批标未执行，批准实际写入后回写交付物工具记录。
- **审批绑版本**：交付物带 `version`+`hash`，审批记录含版本/哈希/
  审批人/时间/意见；普通 `transition` 不得直达 review/done 绕审批；
  交付物更新后旧审批 `superseded`，错版本审批 409。
- **幂等**：键绑定任务+操作；执行成功后才记录，失败同键可重试。
- **安全会话**：`POST /api/auth/session` 用 Bearer 换 HttpOnly cookie
  （12 小时，HTTPS 下 Secure），API/SSE/WS 统一认 Bearer/会话/一次性票据；
  前端换会话后清 sessionStorage，断线重连先全量快照。
- **无损迁移**：`legacyId` 保留防重复，`rawLegacy` 存原始记录含未映射字段；
  前端导入前备份到 `hq-tasks-backup-*`。
- 验收：`scripts/v043-check.js` 并入 verify（模拟环境）；真 Nginx+HTTPS/
  Windows/手机照联调清单，分别报告不混称。
