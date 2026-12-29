# 网关守护与 systemd 托管：一次「每 10 分钟掉一次线」的复盘

> 版本更新（2026-12-29）：四家模型网关的守护修复同步进仓库——新增
> [`deploy/systemd/`](../deploy/systemd/) 四份 unit 模板与安装脚本，
> 本文档记录根因与正确架构。仓库无 CHANGELOG 文件，版本更新记在此处。

群聊里四位成员各走一个本地网关（只绑 `127.0.0.1`）：

| 服务 | 端口 | 说明 |
|---|---|---|
| `ai-gateway` | 18081 | 通用网关 |
| `ai-gpt` | 15005 | GPT 网关 |
| `ai-doubao` | 8800 | 豆包 bridge |
| `ai-gemini` | 18083 | Gemini 网关 |

它们曾反复集体掉线：守护明明在巡查，却从不拉起；手动拉起后约一小时
又全挂。排查下来是两层 bug 叠加，单独看都不起眼，叠起来就是恶性循环。

## 根因一：探活误报「在线」

守护脚本这样判断端口是否活着：

```bash
# 错误写法
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 \
  "http://127.0.0.1:${port}/health" 2>/dev/null || echo 000)
[ "$code" != "000" ] && echo up
```

`curl` 连不上时，`-w '%{http_code}'` 已经打印了 `000`，同时以非零码
退出，于是 `|| echo 000` 又补一个 `000`，拼成 `000000`。它不等于
`000`，判断结果永远是「在线」——服务挂了守护也报平安，自然从不拉起。

正确写法：不要在失败分支再 echo 状态码，让 curl 自己的输出就是唯一来源：

```bash
# 正确写法
check_up() {
  local port="$1" code
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 \
    "http://127.0.0.1:${port}/health" 2>/dev/null || true)
  if [ -z "$code" ] || [ "$code" = "000" ]; then
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 \
      "http://127.0.0.1:${port}/" 2>/dev/null || true)
  fi
  [ -n "$code" ] && [ "$code" != "000" ]
}
```

要点：`|| true` 只吞退出码、不产生输出；空值与 `000` 都算不通；
有些网关没有 `/health` 路径（返回 404 也是「活着」），所以再探根路径兜底。

## 根因二：在巡查脚本里直接拉长驻进程

修好探活后，守护开始真拉起服务了，却出现新症状：每 10 分钟四家一起掉、
再被拉起，守护每轮耗时正好 600 秒。

原因是守护在自己的进程里 `nohup ./start.sh &` 拉起网关。巡查脚本的
执行器会等它派生的所有子进程结束才算本轮完成——网关是长驻服务，永远
不结束，于是守护挂满 600 秒超时；超时时执行器连带杀掉整棵进程树，
刚拉起的网关一起被杀。下一轮巡查发现全挂、再拉起、再挂满超时……
`setsid`、重定向 stdin/stdout 都治不住，因为执行器盯的是后代进程，
不是文件描述符。

结论：**长驻服务不要从巡查/hook 脚本里直接 spawn**。巡查脚本只做
两件事：探活、给真正的进程管理器下指令。

## 正确架构：systemd 托管 + 守护只探活

- 四家网关各一份 systemd unit，`Restart=always`、`RestartSec=3`、
  `WantedBy=default.target`（最小化 guest 环境不一定到达
  `multi-user.target`，挂到实际到达的 target 上），
  `KillMode=control-group` 保证停服时子进程一并清理。
- 守护脚本每 30 秒探活四端口；发现不通只执行
  `systemctl restart <unit>`（立即返回，不派生子进程），
  连续多次仍不通才告警。
- unit 模板正本放在仓库 [`deploy/systemd/`](../deploy/systemd/)，
  守护发现 `/etc/systemd/system/` 里的 unit 丢失（如机器重建）时，
  自动从正本重装并 `daemon-reload` + `enable`，实现自恢复。

安装（模板中 `__HOME__` 会被替换为你的家目录，网关默认放在
`~/ai-group/<name>/`，布局不同先改模板）：

```bash
bash deploy/systemd/install.sh --start
systemctl is-active ai-gateway ai-gpt ai-doubao ai-gemini
```

纪律不变：网关只绑 `127.0.0.1`，这些端口绝不暴露公网/局域网；
登录凭证只存在各网关自己的状态目录（权限 600），unit 里不写任何凭证。

## 验收方法：杀进程实测

不要只看「active」就宣布修好，要真杀一次：

```bash
pid=$(systemctl show -p MainPID --value ai-gemini)
kill -9 "$pid"
sleep 8
systemctl is-active ai-gemini          # 期望 active（已自动拉起）
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18083/
```

同时看守护日志：每轮巡查应在 1 秒内完成（修复前是挂满 600 秒超时）。
2026-12-29 实测：杀掉 Gemini 网关进程后 8 秒内自动恢复响应，
守护周期从 600 秒超时恢复为 0 秒正常巡查，四家全报在线。
