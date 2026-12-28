#!/usr/bin/env bash
# 一键自检：启动群聊 + 3D 静态服务，验证 health / 页面 / WS 群规 / 密钥扫描。
# 用法：bash scripts/verify.sh   （零依赖：Node >= 18 + python3 + curl）
set -u
cd "$(dirname "$0")/.."
CHAT_PORT="${VERIFY_CHAT_PORT:-3100}"
HQ_PORT="${VERIFY_HQ_PORT:-8180}"
TMP="$(mktemp -d)"
FAIL=0
say() { echo "[verify] $*"; }
check() { # check <名称> <命令...>
  local name="$1"; shift
  if "$@" >/dev/null 2>&1; then say "PASS $name"; else say "FAIL $name"; FAIL=1; fi
}

cleanup() {
  [ -n "${CHAT_PID:-}" ] && kill "$CHAT_PID" 2>/dev/null
  [ -n "${HQ_PID:-}" ] && kill "$HQ_PID" 2>/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT

say "启动群聊服务 :$CHAT_PORT（演示模式，临时数据文件）"
PORT="$CHAT_PORT" DATA_FILE="$TMP/chat.json" AUTO_ADVANCE_INTERVAL_MS=3600000 \
  node services/group-chat/server.js >"$TMP/chat.log" 2>&1 &
CHAT_PID=$!
say "启动 3D 静态服务 :$HQ_PORT"
(cd services/workspace-3d && python3 -m http.server "$HQ_PORT" --bind 127.0.0.1) >"$TMP/hq.log" 2>&1 &
HQ_PID=$!

for i in $(seq 1 30); do
  curl -sf "http://127.0.0.1:$CHAT_PORT/health" >/dev/null 2>&1 && break
  sleep 0.3
done

say "GET /health -> $(curl -s "http://127.0.0.1:$CHAT_PORT/health")"
check "群聊 health 200" curl -sf "http://127.0.0.1:$CHAT_PORT/health"
check "群聊首页 200" curl -sf "http://127.0.0.1:$CHAT_PORT/"
check "成员接口 200" curl -sf "http://127.0.0.1:$CHAT_PORT/api/members"
check "议题接口 200" curl -sf "http://127.0.0.1:$CHAT_PORT/api/discussions"
check "3D 首页 200" curl -sf "http://127.0.0.1:$HQ_PORT/"
check "3D 页含 Three.js 场景" bash -c "curl -s http://127.0.0.1:$HQ_PORT/ | grep -q 'three@0.160.0'"
check "3D 页非占位页" bash -c "! curl -s http://127.0.0.1:$HQ_PORT/ | grep -q '示例占位页'"

say "WebSocket 群规 / @所有人 / 互@链 / 增量加载："
if node scripts/ws-check.js "$CHAT_PORT"; then
  say "PASS WS 群规检查"
else
  say "FAIL WS 群规检查"; FAIL=1
fi

say "全仓密钥/邮箱扫描（排除 .git 与视频虚拟环境）："
SCAN="$(grep -RInE --exclude-dir=.git --exclude-dir=.venv-video --exclude-dir=node_modules \
  -e 'sk-[A-Za-z0-9]{16,}' -e 'ghp_[A-Za-z0-9]{16,}' -e 'github_pat_[A-Za-z0-9_]{16,}' \
  -e 'AKIA[0-9A-Z]{16}' -e 'sessionid=[A-Za-z0-9]' -e '__Secure-[A-Za-z0-9]+=' \
  -e '-----BEGIN [A-Z ]*PRIVATE KEY-----' \
  -e '[A-Za-z0-9._%+-]+@(qq|gmail|163|126|outlook|hotmail|yahoo)\.(com|cn)' \
  . 2>/dev/null | grep -v '^./scripts/verify.sh' || true)"
if [ -z "$SCAN" ]; then
  say "PASS 密钥/邮箱扫描零命中"
else
  say "FAIL 密钥/邮箱扫描命中："; echo "$SCAN"; FAIL=1
fi

if [ "$FAIL" -eq 0 ]; then
  say "VERIFY OK — 下载后照 README 快速开始即可得到同样结果"
else
  say "VERIFY FAILED — 见上方 FAIL 项；服务日志："; tail -n 5 "$TMP/chat.log" "$TMP/hq.log"
fi
exit "$FAIL"
