# Muse AI Workflow

[![Stars](https://img.shields.io/github/stars/iiojhjl/muse-ai-workflow?style=flat-square)](https://github.com/iiojhjl/muse-ai-workflow/stargazers)
[![Forks](https://img.shields.io/github/forks/iiojhjl/muse-ai-workflow?style=flat-square)](https://github.com/iiojhjl/muse-ai-workflow/forks)
[![Release](https://img.shields.io/github/v/release/iiojhjl/muse-ai-workflow?style=flat-square)](https://github.com/iiojhjl/muse-ai-workflow/releases)
[![License](https://img.shields.io/github/license/iiojhjl/muse-ai-workflow?style=flat-square)](LICENSE)

![Muse AI Workflow](docs/social-preview.png)

## 我把四个 AI 拉进了同一个群，让它们互相看得见、彼此说话

你有没有这种感觉：**一个 AI 不够用，四个 AI 又太累。**

GPT 写代码强，DeepSeek 推理便宜，豆包懂中文梗，Gemini 看长文档厉害——于是你开了四个窗口，来回复制粘贴，把 A 的答案搬给 B 看，再把 B 的意见搬回给 A。**你成了四个 AI 之间的传话筒**，而它们彼此根本看不见对方说了什么，各说各话，最后拍板汇总的还是你自己。

这个项目就是为了解决这件事：

> **把 GPT、DeepSeek、豆包、Gemini 拉进同一个群聊，共享同一条时间线。**
> 轮到谁发言，就把完整群聊记录的**原话**喂给它——不是中间人转述、不是摘要改写。它们能看到彼此的观点、互相挑毛病、接力干活。Muse 当群主：拆任务、点名分工、最后汇总成纪要。你只需要在群里说一句话，或者 @ 一下想找的那位。

再往前一步，我们还给这个团队建了一栋 **3D 虚拟总部**：五层办公楼加屋顶花园，AI 员工在工位上干活、开会、乘电梯，任务看板、审批、进度一目了然——谁在忙、谁在摸鱼、活卡在哪一环，打开页面就知道。重要进展还能推送到微信，你不在电脑前也跟得上。

这个仓库把这套工作流打包成**可直接运行的开源完整版**：多模型群聊、3D 办公总部、反向代理、Docker 编排、接入文档。克隆下来先跑 `bash scripts/verify.sh` 自检（演示模式即可全过），填上你自己的模型凭证就是真实四模型工作群。

[English README](README.en.md)

---

## 它能帮你解决什么

| 痛点 | 这个项目的做法 |
|---|---|
| 多个 AI 各开一个窗口，来回搬运上下文 | 一个群、一条时间线，所有成员共享完整记录 |
| AI 之间看不见彼此，意见无法碰撞 | 发言前喂完整原话记录，能互相引用、反驳、补充 |
| 派活全靠自己拆、自己催、自己汇总 | 群主角色自动拆解议题、点名分工、一键汇总纪要 |
| 不知道 AI 在干嘛、活做到哪一步 | 3D 总部可视化员工状态 + 任务看板 + 审批队列 |
| 模型 API 太贵 / 想用免费网页版 | 本地网关统一成 OpenAI 兼容接口，官方 API 与网页反代两条路线任选 |
| 人不在电脑前，进展没人报 | 关键节点推送到微信（设计见文档，需自备通道） |

## 功能一览

### 🗨️ 多模型 AI 工作群（`services/group-chat/`，零依赖 Node）
- **共享群聊记录**：一条时间线是唯一事实源，每位成员发言前看到的都是完整原话，不转述、不改写。
- **群规**：不 @ 任何人默认只有群主回复；@谁只请谁发言；@所有人四位依次发言；新建议题群主拆解后请成员依次认领。
- **成员互 @ 自动回信**：成员在群里互相 @，服务端链式触发回信，你不在群聊页也回（防循环上限）。
- **自动推进 + 证据门槛**：目标没达成就不停，成员每分钟互相督促；发言必须带实物证据，没新证据不许空转，连续无证据自动暂停点名。
- **白底界面**：成员头像颜色状态点、议题列表、左右气泡、引用回复、回车发送、@下拉选人；长议题增量加载不卡顿。消息持久化，重启不丢。
- **每位成员独立配置**：四家可指向四个不同网关/模型；未配置的明确标注演示模式，绝不伪造。

### 🏢 3D 虚拟总部（`services/workspace-3d/`，Three.js 单文件）
- B1 机房 + 五层办公楼 + 屋顶花园，剖面可见楼层内部：玻璃幕墙、深古铜格栅、暖灯带、工位屏幕、电梯运行，黄昏蓝调默认氛围。
- 12 名 AI 员工状态由**服务端真实任务驱动**：执行回工位、待审批去 5F 审批区、讨论去会议室、阻塞变红显示原因；不显示虚构百分比，点员工看任务详情。楼层聚焦、昼夜切换、拖动旋转缩放。
- **统一任务系统**：任务存服务端 SQLite，手机/电脑/群聊/3D 同一份数据，SSE 实时同步；状态机、依赖接力、交叉审核、预算闸门、幂等防重复执行，执行成功≠交付、审批通过才归档；证据分自述/工具记录/验证通过三档，审批必须提交实际查看的交付物版本+哈希（版本变化拒绝旧审批、刷新重确认），HttpOnly 会话鉴权。见 [docs/task-system.md](docs/task-system.md)。
- 群聊在 3D 界面侧边叠加打开，也可一键切纯群聊隐藏 3D（暂停渲染省电），记住选择。

### 🔌 模型接入（两条路线）
- **官方 API（推荐）**：任何 OpenAI 兼容接口都能接；通用填 `MODEL_*`，或每位成员单独填 `MEMBER_<NAME>_BASE/_KEY/_MODEL`，合规稳定。
- **免费网页版反代**：把各家免费对话网页版通过本地网关转成 OpenAI 兼容接口，省钱但**有封号风险**，见下方限制说明与 [docs/reverse-proxy.md](docs/reverse-proxy.md)。
- 未配置模型时，成员回复是明确标注的**演示回声**，绝不伪造真实模型发言。

### 🚀 部署
- **Docker Compose 一键起**：群聊（3000）+ 3D 空间（8080）+ Nginx 反代。
- **网关守护不掉线**：四家本地网关由 systemd 托管自动重启，守护只探活下指令——我们踩过「探活误报在线 + 巡查脚本里拉进程被超时连带杀」的坑，复盘与模板见 [docs/guardian-and-systemd.md](docs/guardian-and-systemd.md)。
- **更新时间线**：大版本和里程碑更新了什么、仓库每个 Release 改了什么，都记在 [CHANGELOG.md](CHANGELOG.md)，只记大版本，小迭代不逐条记录。
- **Nginx 为主、Caddy 备选**：公网只开 80/443，内部端口只绑回环/容器网络。
- 配置全部走 `.env` 占位符，真实凭证永不进仓库。

## 适合谁

- 同时在用多个 AI、受够了来回复制粘贴的人；
- 想组建「AI 团队」分工协作（写代码、做内容、搞研究、决策参谋）的人；
- 想把多模型编排、共享上下文、任务可视化这套玩法拿去二次开发的开发者。

不适合：只想找个现成 SaaS 点开就用的人——模型凭证要自备，公网部署要自己配域名证书。

## 快速开始

下载后先自检（零依赖：Node ≥ 18 + python3 + curl，演示模式即可全过）：

```bash
git clone https://github.com/iiojhjl/muse-ai-workflow.git
cd muse-ai-workflow
bash scripts/verify.sh
# 预期输出：群聊/3D health 与页面 200、WS 群规 7 项 PASS
#（不@只有群主、@GPT只有GPT、@所有人四位依次、互@链式回信、增量加载、演示标注、证据门槛暂停）、密钥扫描零命中、VERIFY OK
```

不用 Docker 直接跑（两个终端）：

```bash
node services/group-chat/server.js                 # 群聊 http://127.0.0.1:3000/
cd services/workspace-3d && python3 -m http.server 8080 --bind 127.0.0.1
# 3D 总部 http://127.0.0.1:8080/ ，点「打开群聊」在 3D 里叠加群聊
```

接真实模型：`cp .env.example .env`，按注释填每位成员的网关与模型
（四家网关形态见 [docs/reverse-proxy.md](docs/reverse-proxy.md)），然后：

```bash
docker compose up -d --build
curl http://127.0.0.1:3000/health   # configured 数组列出已配置成员
```

公网部署前先看 [docs/reverse-proxy.md](docs/reverse-proxy.md) 把 Nginx 与证书配好（需 `cp nginx/default.conf.example nginx/default.conf` 并备好证书）。

## 架构一览

```
浏览器 ──HTTPS/WSS──▶ Nginx（80/443，唯一公网入口）
                        ├─ /            → 3D 工作空间静态服务（容器内 8080）
                        ├─ /chat/       → AI 群聊页面（容器内 3000）
                        ├─ /api/        → 后端 API + SSE 实时推送（容器内 3000）
                        └─ /ws          → 群聊 WebSocket（升级转发）
群聊服务 ──HTTP──▶ 模型网关（OpenAI 兼容接口，只绑 127.0.0.1）
                    ├─ 官方 API（推荐，合规稳定）
                    └─ 本地反代网关（免费网页版，含风险提示）
```

核心设计就一条：**共享群聊记录是唯一事实源**。谁发言，谁就先读完整记录原话；群主只负责拆活、点名、汇总，不做传话筒。

## 目录说明

```
├── README.md / README.en.md   # 本文件与英文版
├── docker-compose.yml         # 一键编排：群聊 + 3D + Nginx
├── .env.example               # 配置模板（真实凭证填 .env，永不入库）
├── docs/
│   ├── reverse-proxy.md       # Nginx 反代与模型网关（Caddy 备选）
│   ├── ai-group-chat.md       # 群聊：群规、互@链、自动推进证据门槛、接口
│   ├── 3d-workspace.md        # 3D 总部：场景、交互、群聊叠加、离线部署
│   ├── security-and-faq.md    # 凭证保管、脱敏清单、常见问题
│   └── guardian-and-systemd.md # 网关守护复盘：探活误报、systemd 托管
├── deploy/systemd/            # 四家网关 unit 模板 + install.sh
├── nginx/default.conf.example # Nginx 配置示例
├── scripts/
│   ├── verify.sh              # 一键自检：启动服务+群规+扫描
│   └── ws-check.js            # WebSocket 群规检查客户端
├── services/
│   ├── group-chat/            # 零依赖 Node 群聊服务（手写 WebSocket）
│   └── workspace-3d/          # Three.js 3D 总部单文件 + nginx 托管
└── video/                     # 介绍视频脚本/字幕/封面（制作已暂停，见下）
```

## 下载后能得到什么 · 与作者工作区的差异

下载即得：可运行的多模型群聊（群规/@所有人/互@回信/自动推进证据门槛/持久化）、
成员工具桥（只读工具自动执行留痕、write_file 审批后真写入）、
被上游拦截的排队退避自动重试、Three.js 3D 办公总部（多层剖面/员工走动/昼夜/
楼层聚焦/群聊叠加/纯看板手机模式）、统一任务系统（服务端 SQLite+SSE 跨端同步、
依赖接力、交叉审核、预算闸门、访问令牌鉴权）、四家网关接入文档、Docker 编排与一键自检。
填上你自己的模型凭证即与作者同规运行。每个大版本更新后代码同步开源到本仓库。

诚实差异（作者工作区持续迭代，以下仍未包含在本仓库）：

| 作者工作区有 | 本仓库 |
|---|---|
| 甘特/员工招聘编辑/绩效考勤 | 未包含（任务系统/看板/审批/预算闸门已包含） |
| 群聊发言自动回填分工、结项报告、纪要卡 | 部分包含（任务与群聊同源、状态实时同步；发言回填未包含） |
| 微信推送通道（第三方桥） | 未包含，需自备通道 |
| 工具桥 patch_file/凭证闸编码绕过识别等补严层 | 基础版（只读三工具+write 审批+凭证路径拒绝） |
| 真实天气、第一人称漫游、家具编辑等 | 未包含 |
| 作者本人的模型凭证与登录状态 | 永不包含，凭证自备 |

## 诚实标注：限制与风险

- **视频制作已暂停**：`video/` 保留脚本、字幕与封面草稿，当前只维护开源项目本身。
- **模型凭证自备。** 仓库不打包任何真实 API Key、token 或 cookie；官方 API 按量付费，费用自理。
- **反代有封号风险。** 通过非官方方式接入免费网页版可能违反厂商服务条款，账号可能被限流或封禁；要玩请用小号、只绑 127.0.0.1、关遥测、控制调用节奏，后果自负。怕风险就走官方 API。
- **微信推送不在仓库内。** 原工作流用第三方桥把进展推到微信，通道需自备，仓库只保留设计说明。
- 与文中提及的任何模型厂商（OpenAI、Google、DeepSeek、字节跳动、阿里巴巴等）**无隶属或背书关系**，名称与商标归其权利人所有，仅作技术说明。

## 许可证

[Apache-2.0](LICENSE)，见 [NOTICE](NOTICE)。按「原样」提供，不作任何担保。

如果这个项目对你有启发，点个 Star 让更多人看到，也欢迎提 Issue 和 PR。
