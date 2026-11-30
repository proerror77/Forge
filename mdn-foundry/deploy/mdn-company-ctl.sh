#!/usr/bin/env bash
set -euo pipefail

MDN_COMPANY_HOME="${MDN_COMPANY_HOME:-$HOME/.mdn-company}"
TOKENS_FILE="${MDN_COMPANY_TOKENS_FILE:-$MDN_COMPANY_HOME/tokens.json}"
LOGS_DIR="$MDN_COMPANY_HOME/logs"
LAUNCH_AGENTS_DIR="$HOME/Library/LaunchAgents"
GATEWAY_URL="${MDN_COMPANY_URL:-http://127.0.0.1:4780}"
PG_CONTAINER="mdn-company-pg17"
UID_NUM="$(id -u)"

SERVICES=(
  "com.mandonothing.mdn-company.gateway"
  "com.mandonothing.mdn-company.worker"
  "com.mandonothing.mdn-company.indexer"
)

OPTIONAL_SERVICES=(
  "com.mandonothing.mdn-company.crm-sync"
  "com.mandonothing.mdn-company.comm-intake"
)

usage() {
  cat <<'EOF'
用法: mdn-company-ctl.sh <command> [args]

命令:
  status                    查看 PG17 容器、launchd 常驻服务与 Gateway 健康状态
  health                    检查 /health 与 /workbench/ HTTP 200
  overview [withinDays]     以 operator 身份调用 GetExecutiveOverviewIncludingRestricted 输出经营首页摘要 JSON
  reviews [page]            以 operator-reviewer 身份列出待审阅的 HITL Scenario 提案
  comm-intake [subcmd]      检查或运行 4 渠道沟通线索采集（subcmd: status|dry-run|run|apply，默认 status）
  logs [role] [lines]       查看日志（role: gateway|worker|indexer|crm-sync|comm-intake|all，默认 all；默认 40 行）
  start                     确保 PG17 启动并加载/启动 launchd 常驻服务
  stop [--with-pg]          卸载停止 launchd 常驻服务（默认保留 PG17；加 --with-pg 同时停止容器）
  restart                   重启 gateway / worker / indexer 并等待 /health 就绪
EOF
}

find_node() {
  if command -v node >/dev/null 2>&1; then
    command -v node
  elif [[ -x "$HOME/.hermes/node/bin/node" ]]; then
    echo "$HOME/.hermes/node/bin/node"
  else
    echo "错误: 未找到 node 可执行文件" >&2
    exit 1
  fi
}

read_token_alias() {
  local alias="$1"
  local node_bin
  node_bin="$(find_node)"
  if [[ ! -f "$TOKENS_FILE" ]]; then
    echo "错误: 找不到凭据文件 $TOKENS_FILE" >&2
    exit 1
  fi
  "$node_bin" -e '
    const fs = require("node:fs");
    const doc = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const token = doc?.tokens?.[process.argv[2]]?.token;
    if (!token) process.exit(1);
    process.stdout.write(token);
  ' "$TOKENS_FILE" "$alias"
}

read_operator_token() {
  read_token_alias "operator"
}

check_health() {
  echo "=== Gateway /health ==="
  curl -fsS --max-time 5 "$GATEWAY_URL/health"
  echo ""
  local wb_status
  wb_status="$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' "$GATEWAY_URL/workbench/")"
  echo "=== Workbench /workbench/ ==="
  echo "HTTP $wb_status"
  if [[ "$wb_status" != "200" ]]; then
    echo "错误: /workbench/ 返回非 200 ($wb_status)" >&2
    exit 1
  fi
}

print_launchd_state() {
  local label="$1"
  local output state pid
  if output="$(launchctl print "gui/$UID_NUM/$label" 2>/dev/null)"; then
    state="$(printf '%s\n' "$output" | awk '/state = / {print $3; exit}')"
    pid="$(printf '%s\n' "$output" | awk '/pid = / {print $3; exit}')"
    printf "  %-44s state=%-10s pid=%s\n" "$label" "${state:-loaded}" "${pid:--}"
  else
    printf "  %-44s state=unloaded\n" "$label"
  fi
}

cmd_status() {
  echo "=== PostgreSQL 17 Container ($PG_CONTAINER) ==="
  docker ps -a --filter "name=^/${PG_CONTAINER}$" --format "table {{.Names}}\t{{.Image}}\t{{.Ports}}\t{{.Status}}"
  echo ""
  echo "=== launchd Agents (gui/$UID_NUM) ==="
  for svc in "${SERVICES[@]}"; do
    print_launchd_state "$svc"
  done
  for svc in "${OPTIONAL_SERVICES[@]}"; do
    if [[ -f "$LAUNCH_AGENTS_DIR/${svc}.plist" ]]; then
      print_launchd_state "$svc"
    fi
  done
  echo ""
  check_health
}

cmd_overview() {
  local within_days="${1:-14}"
  local token node_bin
  token="$(read_operator_token)"
  node_bin="$(find_node)"
  curl -fsS --max-time 10 \
    -X POST "$GATEWAY_URL/ontology/functions" \
    -H "Authorization: Bearer $token" \
    -H "Content-Type: application/json" \
    -d "{\"function\":\"GetExecutiveOverviewIncludingRestricted\",\"input\":{\"withinDays\":${within_days}}}" \
    | "$node_bin" -e '
        const chunks = [];
        process.stdin.on("data", c => chunks.push(c));
        process.stdin.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          console.log(JSON.stringify(JSON.parse(text), null, 2));
        });
      '
}

cmd_reviews() {
  local page="${1:-1}"
  local token node_bin
  token="$(read_token_alias "operator-reviewer")"
  node_bin="$(find_node)"
  curl -fsS --max-time 10 \
    -X POST "$GATEWAY_URL/ontology/services/pending_scenario_reviews" \
    -H "Authorization: Bearer $token" \
    -H "Content-Type: application/json" \
    -d "{\"page\":${page}}" \
    | "$node_bin" -e '
        const chunks = [];
        process.stdin.on("data", c => chunks.push(c));
        process.stdin.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          console.log(JSON.stringify(JSON.parse(text), null, 2));
        });
      '
}

cmd_logs() {
  local role="${1:-all}"
  local lines="${2:-40}"
  if [[ "$role" == "all" ]]; then
    for f in "$LOGS_DIR"/*.log; do
      [[ -e "$f" ]] || continue
      echo "=== $f (last $lines lines) ==="
      tail -n "$lines" "$f"
    done
  else
    local matched=0
    for f in "$LOGS_DIR/${role}"*.log; do
      [[ -e "$f" ]] || continue
      matched=1
      echo "=== $f (last $lines lines) ==="
      tail -n "$lines" "$f"
    done
    if [[ "$matched" -eq 0 ]]; then
      echo "未找到角色 '$role' 的日志文件（目录: $LOGS_DIR）" >&2
      exit 1
    fi
  fi
}

wait_for_health() {
  local tries=0
  while (( tries < 120 )); do
    if curl -fsS --max-time 2 "$GATEWAY_URL/health" >/dev/null 2>&1; then
      return 0
    fi
    tries=$((tries + 1))
    sleep 0.5
  done
  echo "错误: 等待 $GATEWAY_URL/health 就绪超时" >&2
  exit 1
}

cmd_start() {
  if docker inspect "$PG_CONTAINER" >/dev/null 2>&1; then
    docker start "$PG_CONTAINER" >/dev/null
  else
    echo "错误: 未找到容器 $PG_CONTAINER，请先运行 setup-local-resident.mjs" >&2
    exit 1
  fi
  for svc in "${SERVICES[@]}"; do
    local plist="$LAUNCH_AGENTS_DIR/${svc}.plist"
    if [[ ! -f "$plist" ]]; then
      echo "错误: 找不到 $plist，请先运行 setup-local-resident.mjs" >&2
      exit 1
    fi
    if ! launchctl print "gui/$UID_NUM/$svc" >/dev/null 2>&1; then
      launchctl bootstrap "gui/$UID_NUM" "$plist"
    fi
    launchctl kickstart "gui/$UID_NUM/$svc" >/dev/null 2>&1 || true
  done
  wait_for_health
  check_health
}

cmd_stop() {
  local with_pg=0
  if [[ "${1:-}" == "--with-pg" ]]; then
    with_pg=1
  fi
  for svc in "${SERVICES[@]}"; do
    launchctl bootout "gui/$UID_NUM/$svc" >/dev/null 2>&1 || true
  done
  if [[ "$with_pg" -eq 1 ]]; then
    docker stop "$PG_CONTAINER" >/dev/null 2>&1 || true
  fi
  echo "已停止 launchd 常驻服务（with_pg=$with_pg）"
}

cmd_restart() {
  if docker inspect "$PG_CONTAINER" >/dev/null 2>&1; then
    docker start "$PG_CONTAINER" >/dev/null
  fi
  for svc in "${SERVICES[@]}"; do
    local plist="$LAUNCH_AGENTS_DIR/${svc}.plist"
    if [[ ! -f "$plist" ]]; then
      echo "错误: 找不到 $plist，请先运行 setup-local-resident.mjs" >&2
      exit 1
    fi
    if launchctl print "gui/$UID_NUM/$svc" >/dev/null 2>&1; then
      launchctl kickstart -k "gui/$UID_NUM/$svc"
    else
      launchctl bootstrap "gui/$UID_NUM" "$plist"
    fi
  done
  wait_for_health
  check_health
}

cmd_comm_intake() {
  local subcmd="${1:-status}"
  if (( $# > 0 )); then
    shift
  fi
  local label="com.mandonothing.mdn-company.comm-intake"
  local runner="$MDN_COMPANY_HOME/runtime/run-comm-intake.sh"
  local collector="$MDN_COMPANY_HOME/runtime/sync/collect-comm-intake.mjs"
  local checkpoint="$MDN_COMPANY_HOME/state/comm-intake-checkpoint.json"
  case "$subcmd" in
    status|check)
      echo "=== Communication Intake LaunchAgent ==="
      print_launchd_state "$label"
      if [[ -f "$checkpoint" ]]; then
        echo "=== Checkpoint ($checkpoint) ==="
        local node_bin
        node_bin="$(find_node)"
        "$node_bin" -e '
          const fs = require("node:fs");
          const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
          const summary = {
            schemaVersion: d.schemaVersion ?? null,
            updatedAt: d.updatedAt ?? null,
            channels: Object.fromEntries(
              Object.entries(d.channels ?? {}).map(([ch, st]) => [
                ch,
                { lastCollectedAt: st?.lastCollectedAt ?? null, trackedThreads: Object.keys(st?.fingerprints ?? {}).length },
              ]),
            ),
          };
          console.log(JSON.stringify(summary, null, 2));
        ' "$checkpoint"
      else
        echo "Checkpoint 尚未创建: $checkpoint"
      fi
      if [[ -f "$LOGS_DIR/comm-intake.log" ]]; then
        echo "=== Recent comm-intake.log (last 20 lines) ==="
        tail -n 20 "$LOGS_DIR/comm-intake.log"
      fi
      ;;
    dry-run)
      if [[ ! -f "$collector" ]]; then
        echo "错误: 未找到采集脚本 $collector，请先运行 setup-local-resident.mjs" >&2
        exit 1
      fi
      local node_bin
      node_bin="$(find_node)"
      MDN_COMPANY_HOME="$MDN_COMPANY_HOME" MDN_GATEWAY_URL="$GATEWAY_URL" \
        "$node_bin" "$collector" --dry-run --checkpoint "$checkpoint" "$@"
      ;;
    run|apply)
      if [[ ! -x "$runner" ]]; then
        echo "错误: 未找到可执行入口 $runner，请先运行 setup-local-resident.mjs" >&2
        exit 1
      fi
      MDN_COMPANY_HOME="$MDN_COMPANY_HOME" MDN_GATEWAY_URL="$GATEWAY_URL" "$runner" "$@"
      ;;
    *)
      echo "错误: 未知 comm-intake 子命令 '$subcmd'（支持: status|dry-run|run|apply）" >&2
      exit 1
      ;;
  esac
}

case "${1:-}" in
  status)
    cmd_status
    ;;
  health)
    check_health
    ;;
  overview)
    shift
    cmd_overview "$@"
    ;;
  reviews)
    shift
    cmd_reviews "$@"
    ;;
  comm-intake)
    shift
    cmd_comm_intake "$@"
    ;;
  logs)
    shift
    cmd_logs "$@"
    ;;
  start)
    cmd_start
    ;;
  stop)
    shift
    cmd_stop "$@"
    ;;
  restart)
    cmd_restart
    ;;
  -h|--help|"")
    usage
    ;;
  *)
    echo "未知命令: $1" >&2
    usage >&2
    exit 1
    ;;
esac
