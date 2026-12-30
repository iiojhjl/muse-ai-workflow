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
mkdir -p "$TMP/ws/docs" && echo "hello tool bridge" > "$TMP/ws/docs/note.md"
PORT="$CHAT_PORT" DATA_FILE="$TMP/chat.json" TASK_DB="$TMP/tasks.db" AUTO_ADVANCE_INTERVAL_MS=3600000 \
  TOOL_WORKSPACE="$TMP/ws" \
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
check "3D 页含任务看板" bash -c "curl -s http://127.0.0.1:$HQ_PORT/ | grep -q '任务看板'"
check "3D 看板状态列齐全" bash -c "curl -s http://127.0.0.1:$HQ_PORT/ | grep -q '待审批' && curl -s http://127.0.0.1:$HQ_PORT/ | grep -q '阻塞' && curl -s http://127.0.0.1:$HQ_PORT/ | grep -q '已交付'"
check "3D 看板读服务端 API+SSE" bash -c "curl -s http://127.0.0.1:$HQ_PORT/ | grep -q '/api/events'"
check "3D 纯看板模式" bash -c "curl -s http://127.0.0.1:$HQ_PORT/ | grep -q '纯看板'"
check "任务接口 200" curl -sf "http://127.0.0.1:$CHAT_PORT/api/tasks"
check "组织接口 200" curl -sf "http://127.0.0.1:$CHAT_PORT/api/org"
check "群聊页含工具桥审批面板" bash -c "curl -s http://127.0.0.1:$CHAT_PORT/ | grep -q '工具桥审批'"

say "WebSocket 群规 / @所有人 / 互@链 / 增量加载："
if node scripts/ws-check.js "$CHAT_PORT"; then
  say "PASS WS 群规检查"
else
  say "FAIL WS 群规检查"; FAIL=1
fi

say "工具桥只读 / write 审批 / 凭证拒绝："
check "工具桥 list_dir" bash -c "curl -sf -X POST http://127.0.0.1:$CHAT_PORT/api/tools -H 'Content-Type: application/json' -d '{\"tool\":\"list_dir\",\"args\":{\"path\":\"docs\"}}' | grep -q 'note.md'"
check "工具桥 read_file" bash -c "curl -sf -X POST http://127.0.0.1:$CHAT_PORT/api/tools -H 'Content-Type: application/json' -d '{\"tool\":\"read_file\",\"args\":{\"path\":\"docs/note.md\"}}' | grep -q 'hello tool bridge'"
check "工具桥 search_text" bash -c "curl -sf -X POST http://127.0.0.1:$CHAT_PORT/api/tools -H 'Content-Type: application/json' -d '{\"tool\":\"search_text\",\"args\":{\"query\":\"tool bridge\"}}' | grep -q 'note.md'"
check "工具桥拒绝凭证路径" bash -c "! curl -sf -X POST http://127.0.0.1:$CHAT_PORT/api/tools -H 'Content-Type: application/json' -d '{\"tool\":\"read_file\",\"args\":{\"path\":\".env\"}}' >/dev/null"
check "工具桥拒绝越界路径" bash -c "! curl -sf -X POST http://127.0.0.1:$CHAT_PORT/api/tools -H 'Content-Type: application/json' -d '{\"tool\":\"read_file\",\"args\":{\"path\":\"../secret.md\"}}' >/dev/null"
REQ_ID="$(curl -s -X POST "http://127.0.0.1:$CHAT_PORT/api/tools" -H 'Content-Type: application/json' \
  -d '{"member":"GPT","tool":"write_file","args":{"path":"docs/from-member.md","content":"member wrote this\n"}}' \
  | python3 -c 'import sys,json; print(json.load(sys.stdin)["request"]["id"])')"
check "write_file 进审批队列" bash -c "curl -sf http://127.0.0.1:$CHAT_PORT/api/tool-requests | grep -q 'from-member.md'"
check "批准前未写入" bash -c "[ ! -f '$TMP/ws/docs/from-member.md' ]"
curl -sf -X POST "http://127.0.0.1:$CHAT_PORT/api/tool-requests/$REQ_ID/approve" >/dev/null
check "批准后真写入" bash -c "grep -q 'member wrote this' '$TMP/ws/docs/from-member.md'"

say "失败排队退避重试（第二实例，上游指向死端口）："
RETRY_PORT=$((CHAT_PORT + 1))
PORT="$RETRY_PORT" DATA_FILE="$TMP/chat2.json" AUTO_ADVANCE_INTERVAL_MS=3600000 \
  RETRY_BACKOFF_MS=60000,120000 \
  MEMBER_GPT_BASE="http://127.0.0.1:9/v1" MEMBER_GPT_MODEL="demo-model" \
  node services/group-chat/server.js >"$TMP/chat2.log" 2>&1 &
RETRY_PID=$!
for i in $(seq 1 30); do curl -sf "http://127.0.0.1:$RETRY_PORT/health" >/dev/null 2>&1 && break; sleep 0.3; done
curl -sf -X POST "http://127.0.0.1:$RETRY_PORT/api/discussions/1/messages" \
  -H 'Content-Type: application/json' -d '{"text":"@GPT 在吗"}' >/dev/null
for i in $(seq 1 40); do
  curl -s "http://127.0.0.1:$RETRY_PORT/api/retries" | grep -q '"member":"GPT"' && break
  sleep 0.5
done
check "上游失败入重试队列" bash -c "curl -sf http://127.0.0.1:$RETRY_PORT/api/retries | grep -q '\"member\":\"GPT\"'"
kill "$RETRY_PID" 2>/dev/null

say "统一任务系统验收（跨端/SSE/协作/幂等/预算/接力）："
TASKS_OUT="$(node scripts/tasks-check.js "$CHAT_PORT")" && TASKS_RC=0 || TASKS_RC=$?
echo "$TASKS_OUT"
[ "$TASKS_RC" -eq 0 ] && say "PASS 任务系统检查" || { say "FAIL 任务系统检查"; FAIL=1; }
DONE_TASK_ID="$(echo "$TASKS_OUT" | sed -n 's/^TASK_ID=//p')"

say "重启服务后任务/日志/审批保留（SQLite 持久化）："
kill "$CHAT_PID" 2>/dev/null; sleep 1
PORT="$CHAT_PORT" DATA_FILE="$TMP/chat.json" TASK_DB="$TMP/tasks.db" AUTO_ADVANCE_INTERVAL_MS=3600000 \
  TOOL_WORKSPACE="$TMP/ws" \
  node services/group-chat/server.js >"$TMP/chat-restart.log" 2>&1 &
CHAT_PID=$!
for i in $(seq 1 30); do curl -sf "http://127.0.0.1:$CHAT_PORT/health" >/dev/null 2>&1 && break; sleep 0.3; done
if node scripts/tasks-check.js "$CHAT_PORT" after-restart "$DONE_TASK_ID"; then
  say "PASS 重启持久化检查"
else
  say "FAIL 重启持久化检查"; FAIL=1
fi
say "任务存储后端：$(curl -s http://127.0.0.1:$CHAT_PORT/health | python3 -c 'import sys,json; print(json.load(sys.stdin)["tasks"])')"

say "访问令牌鉴权（第三实例）："
AUTH_PORT=$((CHAT_PORT + 2))
PORT="$AUTH_PORT" DATA_FILE="$TMP/chat3.json" TASK_DB="$TMP/tasks3.db" \
  AUTO_ADVANCE_INTERVAL_MS=3600000 ACCESS_TOKEN="verify-secret-token" \
  node services/group-chat/server.js >"$TMP/chat3.log" 2>&1 &
AUTH_PID=$!
for i in $(seq 1 30); do curl -sf "http://127.0.0.1:$AUTH_PORT/health" >/dev/null 2>&1 && break; sleep 0.3; done
check "无令牌访问任务 API 被拒" bash -c "! curl -sf http://127.0.0.1:$AUTH_PORT/api/tasks >/dev/null"
check "带令牌访问任务 API 通过" curl -sf -H "Authorization: Bearer verify-secret-token" "http://127.0.0.1:$AUTH_PORT/api/tasks"
kill "$AUTH_PID" 2>/dev/null

say "v0.4.1 稳定性补丁验收（路由鉴权/取消中断/工具证据/迁移不丢）："
if node scripts/v041-check.js; then
  say "PASS v0.4.1 检查"
else
  say "FAIL v0.4.1 检查"; FAIL=1
fi

say "v0.4.2 复审修复验收（证据误判/审批门槛/票据/迁移全字段）："
if node scripts/v042-check.js; then
  say "PASS v0.4.2 检查"
else
  say "FAIL v0.4.2 检查"; FAIL=1
fi

say "v0.4.3 补齐验收（证据三档/审批版本/幂等/会话/无损迁移）："
if node scripts/v043-check.js; then
  say "PASS v0.4.3 检查"
else
  say "FAIL v0.4.3 检查"; FAIL=1
fi

say "v0.4.4 审批版本强制验收（提交所看版本+哈希/双端冲突）："
if node scripts/v044-check.js; then
  say "PASS v0.4.4 检查"
else
  say "FAIL v0.4.4 检查"; FAIL=1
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
