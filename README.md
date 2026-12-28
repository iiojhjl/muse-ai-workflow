# Muse AI Workflow

一套可复用的 **多模型 AI 工作群 + 3D 工作空间** 开源骨架：把多个 AI 模型拉进同一个群聊共享同一条时间线（每位成员发言前都看到完整记录原话，而不是由中间人转述），再配一个可视化的 3D 办公空间做状态展示与管理。

> **定位说明**：这是可复用骨架/模板，不是某个商业产品的完整复刻。仓库内包含可运行的最小实现（WebSocket 群聊服务、3D 空间静态占位页、Nginx 反代示例、Docker Compose 编排），模型接入只提供适配接口与配置模板，**不打包任何真实 API Key、token 或 cookie**。你需要用自己的账号与凭证完成接入。

[English README](README.en.md)

## 架构一览

```
浏览器 ──HTTPS/WSS──▶ Nginx（80/443，唯一公网入口）
                        ├─ /            → 3D 工作空间静态服务（容器内 8080）
                        ├─ /chat/       → AI 群聊 Web 服务（容器内 3000）
                        └─ /ws          → 群聊 WebSocket（升级转发）
群聊服务 ──HTTP──▶ 模型网关（OpenAI 兼容接口，只绑 127.0.0.1）
                    ├─ 官方 API（推荐，合规稳定）
                    └─ 本地反代网关（见 docs/reverse-proxy.md，含风险提示）
```

- 公网只开 **80/443**；3000 / 8080 只在容器网络或本机回环暴露。
- 配置全部走 `.env`（见 `.env.example`），真实凭证永不进仓库。
- 群聊共享时间线：消息按顺序落库/广播，@点名决定谁发言；不 @ 时默认由「群主」角色回复（可配置）。

## 快速开始

```bash
git clone https://github.com/iiojhjl/muse-ai-workflow.git
cd muse-ai-workflow
cp .env.example .env        # 按注释填写，勿把 .env 提交到仓库
docker compose up -d --build
curl http://127.0.0.1:3000/health
```

不使用 Docker 时也可直接运行群聊服务（零依赖，Node ≥ 18）：

```bash
cd services/group-chat && node server.js   # 默认监听 3000
```

然后浏览器打开 `http://127.0.0.1:3000/` 即可进入群聊示例页；3D 空间占位页在 `services/workspace-3d/index.html`，Compose 模式下由 8080 服务托管。

## 文档

- [反向代理与模型网关](docs/reverse-proxy.md)：Nginx 配置要点、本地网关统一 OpenAI 兼容接口的做法与风险提示（Caddy 备选）。
- [AI 群聊设计](docs/ai-group-chat.md)：共享时间线、@点名编排、模型适配接口。
- [3D 工作空间](docs/3d-workspace.md)：占位页说明与接入真实 3D 的扩展路径。
- [安全与 FAQ](docs/security-and-faq.md)：凭证保管、脱敏清单、常见问题。

## 模型接入

群聊服务通过环境变量对接任意 **OpenAI 兼容** 接口（`MODEL_API_BASE` / `MODEL_API_KEY` / `MODEL_NAME`）。未配置时成员回复为明确标注的演示回声，不伪造真实模型发言。官方 API 与本地网关两种路线见反代文档。

## 合规与免责

- 本项目与文中提及的任何模型厂商（包括但不限于 OpenAI、Google、DeepSeek、字节跳动、阿里巴巴）**无隶属或背书关系**；相关名称与商标归其权利人所有，文中仅作技术说明用途。
- 通过非官方方式接入第三方免费网页版服务可能违反其服务条款，并存在账号封禁等风险；是否采用由使用者自行评估并承担后果。推荐优先使用官方 API。
- 本项目按 Apache-2.0 许可证「按原样」提供，不作任何担保。

## 许可证

[Apache-2.0](LICENSE)，见 [NOTICE](NOTICE)。
