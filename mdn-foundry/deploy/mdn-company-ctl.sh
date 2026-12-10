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
  "com.mandonothing.mdn-company.comm-intake"
  "com.mandonothing.mdn-company.outreach-scan"
  "com.mandonothing.mdn-company.minutes-sync"
  "com.mandonothing.mdn-company.pre-meeting-brief"
  "com.mandonothing.mdn-company.schedule-sync"
  "com.mandonothing.mdn-company.llm-token-sentinel"
)

usage() {
  cat <<'EOF'
用法: mdn-company-ctl.sh <command> [args]

命令:
  status                    查看 PG17 容器、launchd 常驻服务与 Gateway 健康状态
  health                    检查 /health 与 /workbench/ HTTP 200
  overview [withinDays]     以 operator 身份调用 GetExecutiveOverviewIncludingRestricted 输出经营首页摘要 JSON
  reviews [page]            以 operator-reviewer 身份列出待审阅的 HITL Scenario 提案
  reviews-detail [page]     展开展示待审阅 Scenario 的提案摘要、拟变更对象与草稿明细
  approve-scenario <id>     以 operator-reviewer 身份一键批准指定待审阅 Scenario 并触发合入
  reject-scenario <id>      以 operator-reviewer 身份驳回指定待审阅 Scenario
  notify-reviews [--send]   汇总待审阅 Scenario；默认本地输出，传 --send 时写入飞书个人待办提醒
  outreach-scan [--apply]   扫描未回复外联线程与逾期商机（3天/5天未回自动写跟进信进 Scenario）
  hygiene [--apply]         分析商机停滞风险与伙伴引荐同步；传 --apply 生成待审阅外联线程
  deck-prep-check [--apply] 提前 1-7 天扫描客户会议，主动询问是否需要提前做定制简报/Pitch Deck
  confirm-deck-prep <orgId> [--apply] 确认要做简报：建飞书工作记录 + WorkItem + 触发定制 Pitch Deck 生成
  pre-meeting-brief <orgId> 立即查看指定客户组织的一页背景简报
  minutes-sync [--apply]    采集飞书妙记并回写已结束外部日程接触留痕（默认 --dry-run）
  comm-intake [subcmd]      检查或运行 4 渠道沟通线索采集（subcmd: status|dry-run|run|apply，默认 status）
  social-leads [dry-run|apply] 采集 Boss(只读)+小红书(VLM) 14天内新线索并接入 MDNCompany 本体与 Tier-2 草稿（默认 --dry-run）
  token-sentinel [args]     运行本地零 LLM Token/调用哨兵（支持 --dry-run|--apply|--summary|--unfuse）
  semantic-search <idx> <q> 语义向量检索（真实嵌入 idx: EvidenceNotesEmbedding|CommIntakeTopicEmbedding|OpportunityNextActionEmbedding|OutreachSummaryEmbedding；本地哈希后备: 同名 *Semantic）
  semantic-status           查看全部 Semantic Index 覆盖率、自动索引状态与变更延迟
  lookup-entity <src> <id>  通过 Foundry 原生 Entity Resolution 查询外部身份绑定
  governance-status         查看 Release Evaluation Gate、Candidate Bundle、Entity Bindings 与预算护栏状态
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
  local health_json node_bin
  health_json="$(curl -fsS --max-time 5 "$GATEWAY_URL/health")"
  printf '%s\n' "$health_json"
  node_bin="$(find_node)"
  "$node_bin" -e '
    const body = JSON.parse(process.argv[1]);
    if (body.extraSolutionsParity && body.extraSolutionsParity.ok === false) {
      const drifted = (body.extraSolutions || [])
        .filter(e => !e.runtimeIdMatch || !e.actionReady)
        .map(e => `${e.ontology}(active=${e.activeRuntimeId ?? "none"}, expected=${e.expectedRuntimeId ?? "none"})`);
      console.error("错误: co-hosted extraSolutions runtimeId 漂移: " + drifted.join(", "));
      process.exit(1);
    }
  ' "$health_json"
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

cmd_reviews_detail() {
  local page="${1:-1}"
  local token node_bin
  token="$(read_token_alias "operator-reviewer")"
  node_bin="$(find_node)"
  GATEWAY_URL="$GATEWAY_URL" REVIEWER_TOKEN="$token" PAGE="$page" "$node_bin" -e '
    const base = process.env.GATEWAY_URL;
    const token = process.env.REVIEWER_TOKEN;
    const page = Number(process.env.PAGE || 1);
    const post = async (op, body) => {
      const r = await fetch(`${base}/ontology/services/${op}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(`${op} HTTP ${r.status}: ${await r.text()}`);
      return r.json();
    };
    (async () => {
      const list = await post("pending_scenario_reviews", { page });
      const items = list.items || [];
      const details = [];
      for (const it of items) {
        const d = await post("inspect_scenario_review", { id: it.id });
        const summary = (d.objects || []).map(o => ({
          type: o.ref?.type,
          id: o.ref?.id,
          disposition: o.after?.aipRecommendedDisposition ?? o.after?.replyState ?? o.after?.status ?? null,
          confidence: o.after?.aipConfidence ?? null,
          nextAction: o.after?.proposedNextAction ?? o.after?.targetSummary ?? o.after?.previewUrl ?? null,
          note: (o.after?.aipConsultationSummary ?? o.after?.followUpStrategySummary ?? o.after?.painPointsSummary ?? "").slice(0, 140),
        }));
        details.push({
          id: d.id,
          name: d.name,
          revision: d.revision,
          snapshot: d.snapshot,
          conflicts: d.conflicts,
          objects: summary,
        });
      }
      console.log(JSON.stringify({ total: details.length, items: details }, null, 2));
    })().catch(e => { console.error(e.message); process.exit(1); });
  '
}

cmd_decide_scenario() {
  local mode="$1"
  local scenario_id="${2:-}"
  if [[ -z "$scenario_id" ]]; then
    echo "错误: 请提供 scenarioId" >&2
    exit 1
  fi
  local token node_bin
  token="$(read_token_alias "operator-reviewer")"
  node_bin="$(find_node)"
  GATEWAY_URL="$GATEWAY_URL" REVIEWER_TOKEN="$token" SCENARIO_ID="$scenario_id" MODE="$mode" "$node_bin" -e '
    const base = process.env.GATEWAY_URL;
    const token = process.env.REVIEWER_TOKEN;
    const id = process.env.SCENARIO_ID;
    const mode = process.env.MODE;
    const post = async (op, body) => {
      const r = await fetch(`${base}/ontology/services/${op}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const text = await r.text();
      if (!r.ok) throw new Error(`${op} HTTP ${r.status}: ${text}`);
      return text ? JSON.parse(text) : { ok: true };
    };
    (async () => {
      const d = await post("inspect_scenario_review", { id });
      const op = mode === "approve" ? "approve_scenario_review" : "reject_scenario_review";
      const payload = mode === "approve"
        ? { id: d.id, revision: d.revision, snapshot: d.snapshot }
        : { id: d.id, revision: d.revision, snapshot: d.snapshot };
      const res = await post(op, payload);
      console.log(JSON.stringify({ action: op, id: d.id, name: d.name, revision: d.revision, result: res }, null, 2));
    })().catch(e => { console.error(e.message); process.exit(1); });
  '
}

cmd_notify_reviews() {
  local send_flag="${1:-}"
  local rev_token op_token node_bin
  rev_token="$(read_token_alias "operator-reviewer")"
  op_token="$(read_operator_token)"
  node_bin="$(find_node)"
  GATEWAY_URL="$GATEWAY_URL" REVIEWER_TOKEN="$rev_token" OP_TOKEN="$op_token" SEND_FLAG="$send_flag" "$node_bin" -e '
    const base = process.env.GATEWAY_URL;
    const revToken = process.env.REVIEWER_TOKEN;
    const opToken = process.env.OP_TOKEN;
    const doSend = process.env.SEND_FLAG === "--send";
    (async () => {
      const r = await fetch(`${base}/ontology/services/pending_scenario_reviews`, {
        method: "POST",
        headers: { Authorization: `Bearer ${revToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ page: 1 }),
      });
      if (!r.ok) throw new Error(`pending_scenario_reviews HTTP ${r.status}`);
      const list = await r.json();
      const items = list.items || [];
      if (items.length === 0) {
        console.log(JSON.stringify({ pending: 0, sent: false, message: "无待审阅 Scenario" }, null, 2));
        return;
      }
      const lines = items.map((it, idx) => `${idx + 1}. [${it.name}] ${it.id} (rev ${it.revision})`);
      const summary = `MDNCompany 待审阅 Scenario 提案（${items.length} 条）`;
      const description = `${lines.join("\n")}\n\n查看详情: ~/.mdn-company/runtime/mdn-company-ctl.sh reviews-detail\n一键批准: ~/.mdn-company/runtime/mdn-company-ctl.sh approve-scenario <id>`;
      if (!doSend) {
        console.log(JSON.stringify({ pending: items.length, sent: false, summary, description }, null, 2));
        return;
      }
      const dayKey = new Date().toISOString().slice(0, 10);
      const dedupeKey = `review-remind-${dayKey}-${items.length}`;
      const actRes = await fetch(`${base}/ontology/actions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${opToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "RequestSelfExternalAction",
          requestId: `req-${dedupeKey}`,
          input: {
            dedupeKey,
            name: summary,
            connector: "feishu_task",
            operation: "task_create",
            targetSummary: summary,
            payloadJson: JSON.stringify({
              summary,
              description,
              tasklistKind: "ops",
              ...(process.env.MDN_COMPANY_FEISHU_OPS_TASKLIST_GUID
                ? { tasklistId: process.env.MDN_COMPANY_FEISHU_OPS_TASKLIST_GUID.trim() }
                : {}),
            }),
            ownerPerson: { type: "Person", id: "person-sonic" },
            dataScope: "company_internal",
          },
        }),
      });
      const actText = await actRes.text();
      if (!actRes.ok) throw new Error(`RequestSelfExternalAction HTTP ${actRes.status}: ${actText}`);
      console.log(JSON.stringify({ pending: items.length, sent: true, dedupeKey, result: JSON.parse(actText) }, null, 2));
    })().catch(e => { console.error(e.message); process.exit(1); });
  '
}

cmd_outreach_scan() {
  local mode="${1:---apply}"
  local op_token node_bin
  op_token="$(read_operator_token)"
  node_bin="$(find_node)"
  GATEWAY_URL="$GATEWAY_URL" OP_TOKEN="$op_token" SCAN_MODE="$mode" "$node_bin" -e '
    const base = process.env.GATEWAY_URL;
    const token = process.env.OP_TOKEN;
    const dryRun = process.env.SCAN_MODE === "--dry-run";
    (async () => {
      if (dryRun) {
        const r = await fetch(`${base}/ontology/functions`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ function: "ListOutreachThreads", input: { onlyDue: true } }),
        });
        console.log(await r.text());
        return;
      }
      const reqId = `outreach-scan-${new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 12)}`;
      const r = await fetch(`${base}/ontology/actions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "ScanDueOutreachAndOpportunities",
          requestId: reqId,
          input: { ownerPerson: { type: "Person", id: "person-sonic" }, maxThreadsPerRun: 10 },
        }),
      });
      const text = await r.text();
      if (!r.ok) throw new Error(`ScanDueOutreachAndOpportunities HTTP ${r.status}: ${text}`);
      console.log(text);
    })().catch(e => { console.error(e.message); process.exit(1); });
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
  echo "已停止 launchd 常驻服务（with_pg=${with_pg}）"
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
  reviews-detail)
    shift
    cmd_reviews_detail "$@"
    ;;
  approve-scenario)
    shift
    cmd_decide_scenario approve "$@"
    ;;
  reject-scenario)
    shift
    cmd_decide_scenario reject "$@"
    ;;
  notify-reviews)
    shift
    cmd_notify_reviews "$@"
    ;;
  outreach-scan)
    shift
    cmd_outreach_scan "$@"
    ;;
  hygiene)
    shift
    if [[ "${1:-}" == "--apply" ]]; then
      OP_TOKEN="$(read_operator_token)"
      curl -fsS -X POST "$GATEWAY_URL/ontology/actions" \
        -H "Authorization: Bearer $OP_TOKEN" \
        -H "Content-Type: application/json" \
        -d "{\"action\":\"ScanCrmHygieneAndReferrals\",\"requestId\":\"hygiene-scan-$(date +%Y%m%d%H%M)\",\"input\":{\"ownerPerson\":{\"type\":\"Person\",\"id\":\"person-sonic\"},\"maxThreadsPerRun\":5}}"
      echo ""
    else
      OP_TOKEN="$(read_operator_token)"
      curl -fsS -X POST "$GATEWAY_URL/ontology/functions" \
        -H "Authorization: Bearer $OP_TOKEN" \
        -H "Content-Type: application/json" \
        -d '{"function":"AnalyzeCrmPipelineHygiene","input":{}}' | "$(find_node)" -e 'console.log(JSON.stringify(JSON.parse(require("fs").readFileSync(0,"utf8")),null,2))'
    fi
    ;;
  deck-prep-check)
    shift
    "$(find_node)" "$MDN_COMPANY_HOME/runtime/sync/run-pre-meeting-brief.mjs" "${1:---dry-run}"
    ;;
  confirm-deck-prep)
    shift
    org_id="${1:?请传入 Organization ID}"
    shift
    "$(find_node)" "$MDN_COMPANY_HOME/runtime/sync/run-pre-meeting-brief.mjs" --confirm-deck "$org_id" "$@"
    ;;
  pre-meeting-brief)
    shift
    "$(find_node)" "$MDN_COMPANY_HOME/runtime/sync/run-pre-meeting-brief.mjs" --org "${1:?请传入 Organization ID}"
    ;;
  minutes-sync)
    shift
    "$(find_node)" "$MDN_COMPANY_HOME/runtime/sync/collect-meeting-minutes.mjs" "${1:---dry-run}"
    ;;
  bridge-commitments)
    shift
    "$(find_node)" "$MDN_COMPANY_HOME/runtime/sync/bridge-personal-business-commitments.mjs" "$@"
    ;;
  sync-feishu-tasks)
    shift
    "$(find_node)" "$MDN_COMPANY_HOME/runtime/sync/sync-feishu-tasks.mjs" "$@"
    ;;
  send-review-cards)
    shift
    "$(find_node)" "$MDN_COMPANY_HOME/runtime/sync/feishu-approval-cards.mjs" --push "$@"
    ;;
  token-sentinel)
    shift
    "$(find_node)" "$MDN_COMPANY_HOME/runtime/sync/llm-token-sentinel.mjs" ${1+"$@"}
    ;;
  crm-console)
    echo "http://127.0.0.1:4780/crm-console"
    ;;
  machinery-status)
    shift
    OP_TOKEN="$(read_operator_token)"
    "$(find_node)" -e '
      const base = process.env.MDN_GATEWAY_URL || "http://127.0.0.1:4780";
      const token = process.argv[1];
      const svc = async (op, body = {}) => {
        const r = await fetch(`${base}/ontology/services/${op}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        return r.json();
      };
      Promise.all([
        svc("rules"),
        svc("machinery_reviews"),
        svc("process_notifications", { unread: true, limit: 20 }),
      ]).then(([rules, reviews, notifs]) => {
        const dwellRules = (rules.items || []).filter(r => r.process?.dwellSeconds);
        console.log(JSON.stringify({
          totalRules: (rules.items || []).length,
          machineryDwellRules: dwellRules.map(r => ({ name: r.name, process: r.process, enabled: r.enabled })),
          machineryReviews: (reviews.items || []).map(r => ({ name: r.name, type: r.type, periodDays: r.periodDays, enabled: r.enabled, lastRunAt: r.lastRunAt })),
          unreadProcessNotifications: (notifs.items || []).length,
          notifications: (notifs.items || []).slice(0, 10),
        }, null, 2));
      });
    ' "$OP_TOKEN"
    ;;
  semantic-search)
    shift
    OP_TOKEN="$(read_operator_token)"
    "$(find_node)" -e '
      const base = process.env.MDN_GATEWAY_URL || "http://127.0.0.1:4780";
      const [token, name, text, lim] = process.argv.slice(1);
      fetch(`${base}/ontology/services/semantic_search`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name, text, limit: Number(lim || 5) }),
      }).then(r => r.text()).then(t => console.log(t));
    ' "$OP_TOKEN" "${1:?请传入索引名}" "${2:?请传入查询文本}" "${3:-5}"
    ;;
  semantic-status)
    shift
    OP_TOKEN="$(read_operator_token)"
    "$(find_node)" -e '
      const base = process.env.MDN_GATEWAY_URL || "http://127.0.0.1:4780";
      const token = process.argv[1];
      const names = ["EvidenceNotesEmbedding","CommIntakeTopicEmbedding","OpportunityNextActionEmbedding","OutreachSummaryEmbedding","EvidenceNotesSemantic","CommIntakeSemantic","OpportunityNextActionSemantic","OutreachSummarySemantic"];
      const svc = async (op, body = {}) => {
        const r = await fetch(`${base}/ontology/services/${op}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        return r.json();
      };
      Promise.all([
        ...names.map(name => svc("semantic_status", { name })),
        svc("change_consumer_lag", {}),
      ]).then(res => {
        console.log(JSON.stringify({ indexes: res.slice(0, names.length), consumerLag: res[names.length] }, null, 2));
      });
    ' "$OP_TOKEN"
    ;;
  lookup-entity)
    shift
    OP_TOKEN="$(read_operator_token)"
    "$(find_node)" -e '
      const base = process.env.MDN_GATEWAY_URL || "http://127.0.0.1:4780";
      const [token, source, externalId] = process.argv.slice(1);
      fetch(`${base}/ontology/services/lookup_entity`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ source, externalId }),
      }).then(r => r.text()).then(t => console.log(t));
    ' "$OP_TOKEN" "${1:?请传入 source (CrmPersonSource|CrmOrganizationSource)}" "${2:?请传入 externalId}"
    ;;
  pipelines-status)
    shift
    OP_TOKEN="$(read_operator_token)"
    "$(find_node)" -e '
      const base = process.env.MDN_GATEWAY_URL || "http://127.0.0.1:4780";
      const token = process.argv[1];
      const svc = async (op, body = {}) => {
        const r = await fetch(`${base}/ontology/services/${op}`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        return r.json();
      };
      Promise.all([
        svc("list_data_connections"),
        svc("list_pipelines"),
        svc("list_pipeline_builds", {}),
        svc("list_pipeline_sync_schedules"),
      ]).then(([conns, pipes, builds, scheds]) => {
        console.log(JSON.stringify({
          connections: (conns.items || []).map(c => ({ name: c.name, kind: c.kind, datasource: c.datasource })),
          pipelines: (pipes.items || []).map(p => ({ name: p.name, version: p.version, targetDatasource: p.targetDatasource })),
          recentBuilds: (builds.items || []).slice(0, 10).map(b => ({
            id: b.id, state: b.state, inputRows: b.inputRows, emittedRows: b.emittedRows,
            mergedRows: b.mergedRows, droppedRows: b.droppedRows, quarantinedRows: b.quarantinedRows, finishedAt: b.finishedAt,
          })),
          schedules: (scheds.items || []).map(s => ({
            pipelineId: s.pipelineId, intervalSeconds: s.intervalSeconds, mode: s.mode, enabled: s.enabled, nextRunAt: s.nextRunAt, lastError: s.lastError,
          })),
        }, null, 2));
      });
    ' "$OP_TOKEN"
    ;;
  governance-status)
    shift
    docker exec "$PG_CONTAINER" psql -U mdn_company -d mdn_company -c "
      SELECT 'data_connections' AS capability, count(*) AS rows FROM eigos_v030.data_connections
      UNION ALL SELECT 'input_snapshots', count(*) FROM eigos_v030.input_snapshots
      UNION ALL SELECT 'pipeline_definitions', count(*) FROM eigos_v030.pipeline_definitions
      UNION ALL SELECT 'pipeline_builds', count(*) FROM eigos_v030.pipeline_builds
      UNION ALL SELECT 'pipeline_row_outcomes', count(*) FROM eigos_v030.pipeline_row_outcomes
      UNION ALL SELECT 'pipeline_sync_schedules', count(*) FROM eigos_v030.pipeline_sync_schedules
      UNION ALL SELECT 'inbound_listeners', count(*) FROM eigos_v030.inbound_listeners
      UNION ALL SELECT 'inbound_deliveries', count(*) FROM eigos_v030.inbound_deliveries
      UNION ALL SELECT 'lineage_edges', count(*) FROM eigos_v030.lineage_edges
      UNION ALL SELECT 'quarantined_rows', count(*) FROM eigos_v030.quarantined_rows
      UNION ALL SELECT 'semantic_indexes', count(*) FROM eigos_v030.semantic_indexes
      UNION ALL SELECT 'semantic_vectors', count(*) FROM eigos_v030.semantic_vectors
      UNION ALL SELECT 'semantic_index_cursors', count(*) FROM eigos_v030.semantic_index_cursors
      UNION ALL SELECT 'entity_bindings', count(*) FROM eigos_v030.entity_bindings
      UNION ALL SELECT 'entity_binding_history', count(*) FROM eigos_v030.entity_binding_history
      UNION ALL SELECT 'release_evaluation_policy', count(*) FROM eigos_v030.release_evaluation_policy
      UNION ALL SELECT 'release_evaluation_receipts', count(*) FROM eigos_v030.release_evaluation_receipts
      UNION ALL SELECT 'candidate_bundles', count(*) FROM eigos_v030.candidate_bundles
      UNION ALL SELECT 'candidate_bundle_evaluations', count(*) FROM eigos_v030.candidate_bundle_evaluations
      UNION ALL SELECT 'action_write_budgets', count(*) FROM eigos_v030.action_write_budgets;
    "
    ;;
  comm-intake)
    shift
    cmd_comm_intake "$@"
    ;;
  social-leads)
    shift
    SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    RUNNER="$MDN_COMPANY_HOME/runtime/deploy/run-social-leads-sync.sh"
    if [[ ! -x "$RUNNER" ]]; then
      RUNNER="$SCRIPT_DIR/run-social-leads-sync.sh"
    fi
    if [[ "${1:-}" == "dry-run" ]]; then
      shift
      exec bash "$RUNNER" --dry-run ${1+"$@"}
    elif [[ "${1:-}" == "apply" ]]; then
      shift
      exec bash "$RUNNER" --apply ${1+"$@"}
    else
      exec bash "$RUNNER" ${1+"$@"}
    fi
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
