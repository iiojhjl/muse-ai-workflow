# 反向代理与模型网关

本章讲两件事：① 对外入口的 Nginx 反向代理；② 把多家模型统一成 OpenAI 兼容接口的本地网关做法（含风险提示）。仓库只提供配置示例与适配接口，**不包含任何真实凭证，也不复制任何上游项目代码**，上游项目仅以链接引用。

## 1. 对外入口：Nginx（主）/ Caddy（备选）

拓扑原则：**公网只开 80/443**，群聊服务（3000）与 3D 空间（8080）只在容器网络或本机回环暴露，由 Nginx 统一转发：

| 路径 | 转发目标 | 说明 |
|---|---|---|
| `/` | `workspace-3d:8080` | 3D 工作空间静态服务 |
| `/chat/` | `group-chat:3000` | 群聊页面与 HTTP 接口 |
| `/ws` | `group-chat:3000/ws` | WebSocket，必须带 `Upgrade` 头 |

示例配置见 [`nginx/default.conf.example`](../nginx/default.conf.example)，要点：

- HTTP 80 强制跳 HTTPS；TLS 1.2/1.3，证书自行签发（如 certbot），私钥永不进仓库。
- 安全头：`X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy`、HSTS。
- 限流：页面/接口 `10r/s`、WebSocket 握手 `2r/s`、单 IP 并发连接上限，按你的流量调整。
- WebSocket 位置块要 `proxy_http_version 1.1` + `Upgrade/Connection` 头，并把 `proxy_read_timeout` 拉长，避免长连接被掐。

备选方案 Caddy：自动 HTTPS、配置更短，适合个人部署；等价写法大致是：

```caddyfile
example.com {
    handle /ws {
        reverse_proxy group-chat:3000
    }
    handle /chat/* {
        uri strip_prefix /chat
        reverse_proxy group-chat:3000
    }
    handle {
        reverse_proxy workspace-3d:8080
    }
}
```

Caddy 原生支持 WebSocket 转发；限流需额外模块。生产环境二选一即可，本仓库 Compose 默认 Nginx。

## 2. 模型接入：统一成 OpenAI 兼容接口

群聊服务只认一种接口形态：`POST {BASE}/chat/completions`（OpenAI 兼容）。
每位成员可单独配置 `MEMBER_<NAME>_BASE/_KEY/_MODEL` 指向不同网关，
留空回退通用 `MODEL_*`，再留空为演示模式。两条路线：

### 路线 A：官方 API（推荐）

各厂商官方 API 基本都提供 OpenAI 兼容端点。把 `MODEL_API_BASE / MODEL_API_KEY / MODEL_NAME` 填进 `.env` 即可。合规、稳定、按量付费，Key 在厂商控制台可随时吊销。

### 路线 B：本地网关（反代免费网页版）

真实工作流里的做法（通用版描述）：多家模型的**免费网页版**各自没有公开 API，于是用社区开源的「网页版转 API」网关项目，把网页对话接口在本机转换成 OpenAI 兼容接口，再由群聊服务统一调用。典型形态：

```
群聊服务 → http://127.0.0.1:<网关端口>/v1 → 网关 → 各模型网页版
```

纪律（务必遵守）：

1. **网关只绑 `127.0.0.1`**，绝不暴露到公网或局域网；网关的管理接口往往靠回环隔离，暴露等于把账号交出去。
2. **登录 token / cookie 只存本机**（文件权限 600），不进仓库、不发聊天工具、不写日志；失效后由账号本人重新登录取得。
3. **用小号**，不要用主力账号；关掉网关的遥测/统计上报（若有）。
4. **低频串行调用**：并发 1、成员依次发言、控制条数，既符合群聊语义，也降低风控触发概率。
5. 群聊服务在 Docker 里访问宿主机回环网关时，用 `host.docker.internal` + `extra_hosts: host-gateway`（见 `docker-compose.yml` 注释），不要为了方便把网关改绑 `0.0.0.0`。

作者工作区实际采用的四家网关形态（仅类型与链接引用，请自行审查代码与许可证，
本仓库不打包其代码、不含任何凭证）：

| 成员 | 网关形态 | 说明 |
|---|---|---|
| GPT | chat2api 类（<https://github.com/lanqian528/chat2api>） | 免登录通道可用但会被上游风控间歇拦截（HTTP 403，几分钟到几小时放行）；登录 token 可能与 IP 绑定被拒。**不要用主力订阅账号**，用小号 |
| DeepSeek | 官方 API（推荐）或统一网关类（搜索 `webai-gateway`） | 作者最终改用官方 API：`https://api.deepseek.com`，模型如 `deepseek-flash`，按量付费、稳定 |
| 豆包 | doubao2api bridge 类（搜索 `doubao2api`） | 需本人登录 cookie 导入 bridge 本地状态文件；管理接口靠回环隔离，端口绝不能暴露 |
| Gemini | gemini-web2api 类（<https://github.com/Nativu5/gemini-web2api> 等） | 匿名通道只有 flash 类模型；登录 cookie 可能几小时失效（浏览器会话绑定），失效自动降级匿名并如实标注 |

统一纪律：四家网关全部只绑 `127.0.0.1`、关遥测、并发 1 串行调用、
token/cookie 文件权限 600、失效由账号本人重新登录取得；
守护进程定时探活、挂了自动拉起，连续失败才告警。

### 风险提示（重要）

- 通过非官方方式接入免费网页版，**可能违反对应厂商的服务条款**，存在限流、封号、订阅权益损失等风险；是否采用由你自行评估并承担后果。
- 网页版接口随时可能因厂商改版而失效，需要跟随上游更新维护。
- 免费网页版的额度与稳定性不如官方 API；重要业务请走路线 A。
- 本项目与文中提及的任何厂商无隶属或背书关系，名称与商标归其权利人所有。

## 3. 配置清单

```bash
cp .env.example .env
# 官方 API：MODEL_API_BASE=https://<厂商兼容端点>/v1
# 本地网关：MODEL_API_BASE=http://127.0.0.1:<网关端口>/v1（宿主机直跑时）
MODEL_API_KEY=<你自己的 Key 或网关本地授权码>
MODEL_NAME=<模型名>
```

改完 `docker compose up -d` 重启群聊服务，`curl http://127.0.0.1:3000/health`
里 `configured` 数组列出已配置成员；再在群里 @一位成员验证真实回复。
下载后先跑 `bash scripts/verify.sh` 自检（演示模式即可全过）。
