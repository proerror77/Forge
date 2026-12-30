#!/usr/bin/env bash
# MDNCompany Consolidated Read-Only Extractor & Auxiliary Maintenance Runner
#
# Single external LaunchAgent (`com.mandonothing.mdn-company.channel-extract`, every 10 min)
# complementing Foundry's 3 resident engines (`gateway`, `worker`, `indexer`) + Hermes real-time Feishu WebSocket:
#   - Every 10 min:
#       1. Read-only CSV extraction (`extract-pipeline-inputs.mjs` -> `~/.mdn-company/pipeline-inputs/*.csv`)
#          for Foundry native D1 DataConnections / Pipelines (WeChat, Gmail, 1:1 Feishu fallback & CRM master data)
#          + refreshes `unified-channel-cache.json` for PersonalLife.
#       2. Cross-ontology PersonalLife -> MDNCompany commitment bridge, silence check & Feishu approval cards.
#       3. Auxiliary pipeline extraction (`extract-aux-pipeline-inputs.mjs`) + 6h receipt refresh (`verify-aux-receipts.mjs`).
set -euo pipefail

export HOME="${HOME:?HOME must be set}"
export MDN_COMPANY_HOME="${MDN_COMPANY_HOME:-$HOME/.mdn-company}"
export MDN_GATEWAY_URL="${MDN_GATEWAY_URL:-http://127.0.0.1:4780}"
export MDN_PERSONAL_HOME="${MDN_PERSONAL_HOME:-$HOME/.mdn-personal}"
export PERSONAL_GATEWAY_URL="${PERSONAL_GATEWAY_URL:-http://127.0.0.1:4781}"
export LARKSUITE_CLI_NO_UPDATE_NOTIFIER=1
export LARKSUITE_CLI_NO_SKILLS_NOTIFIER=1
export LARK_CLI_NO_PROXY_WARN=1

EXTRA_PATHS=(
  "$HOME/.hermes/node/bin"
  "$HOME/.local/bin"
  "/opt/homebrew/bin"
  "/usr/local/bin"
  "$HOME/.bun/bin"
  "$HOME/.volta/bin"
)
NEW_PATH=""
for p in "${EXTRA_PATHS[@]}"; do
  if [[ -d "$p" && ":${NEW_PATH}:" != *":$p:"* ]]; then
    NEW_PATH="${NEW_PATH:+${NEW_PATH}:}$p"
  fi
done
IFS=':' read -r -a EXISTING_PATHS <<< "${PATH:-}"
for p in "${EXISTING_PATHS[@]}"; do
  if [[ -n "$p" && ":${NEW_PATH}:" != *":$p:"* ]]; then
    NEW_PATH="${NEW_PATH:+${NEW_PATH}:}$p"
  fi
done
PATH="$NEW_PATH"
export PATH

# 仅在命中本机原装 npm 入口时，让只读采集直接调用同包的可执行文件。
lark_package="$HOME/.local/lib/node_modules/@larksuite/cli"
if [[ -z "${MDN_LARK_CLI_PATH:-}" && "$(command -v lark-cli || true)" -ef "$lark_package/scripts/run.js" &&
      -f "$lark_package/bin/lark-cli" && -x "$lark_package/bin/lark-cli" ]]; then
  export MDN_LARK_CLI_PATH="$lark_package/bin/lark-cli"
fi

NODE_BIN="${NODE_BIN:-$HOME/.hermes/node/bin/node}"
if [[ ! -x "$NODE_BIN" ]]; then
  NODE_BIN="$(command -v node)"
fi

STEP_FAILURES=()
STEP_STATUS_LOG="$MDN_COMPANY_HOME/state/channel-extract-last-run.json"
mkdir -p "$MDN_COMPANY_HOME/state"

# Non-blocking single-instance kernel flock (in-place exec preserves launchd PID).
LOCK_FILE="$MDN_COMPANY_HOME/state/channel-extract.flock"
PYTHON3_BIN="$(command -v python3 || true)"
if [[ -n "$PYTHON3_BIN" && "${MDN_CHANNEL_EXTRACT_FLOCK:-}" != "$LOCK_FILE" ]]; then
  export MDN_CHANNEL_EXTRACT_FLOCK="$LOCK_FILE"
  exec "$PYTHON3_BIN" -c '
import datetime, errno, fcntl, json, os, sys
lock_path, prog = sys.argv[1], sys.argv[2]
fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
try:
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
except OSError as e:
    if e.errno in (errno.EACCES, errno.EAGAIN):
        sys.stderr.write(json.dumps({"event": "channel_extract_skipped_already_running", "at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}) + "\n")
        sys.exit(0)
    raise
os.set_inheritable(fd, True)
os.execv("/bin/bash", ["/bin/bash", prog, *sys.argv[3:]])
' "$LOCK_FILE" "$0" "$@"
fi

write_failure_summary() {
  local FINISHED_AT FAILED_CSV
  FINISHED_AT="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
  FAILED_CSV="$(IFS=,; echo "${STEP_FAILURES[*]}")"
  printf '{"status":"partial_failure","finishedAt":"%s","failedSteps":"%s"}\n' \
    "$FINISHED_AT" "$FAILED_CSV" > "$STEP_STATUS_LOG"
  printf '{"event":"channel_extract_completed_with_failures","finishedAt":"%s","failedSteps":"%s"}\n' \
    "$FINISHED_AT" "$FAILED_CSV" >&2
}

run_step() {
  local step_name="$1"
  shift
  local started_at
  started_at="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
  if "$@"; then
    return 0
  else
    local rc=$?
    printf '{"event":"channel_extract_step_failed","step":"%s","exitCode":%d,"at":"%s"}\n' \
      "$step_name" "$rc" "$started_at" >&2
    STEP_FAILURES+=("${step_name}:${rc}")
    return "$rc"
  fi
}

# 审批监测独立于采集结果。采用安装的只读查询，不向客户发送消息。
if [[ -f "$MDN_COMPANY_HOME/runtime/sync/crm-approval-watch.mjs" ]]; then
  run_step "crm_approval_watch" \
    "$NODE_BIN" --env-file="$MDN_COMPANY_HOME/env" "$MDN_COMPANY_HOME/runtime/sync/crm-approval-watch.mjs" --apply || true
fi

# 0. Dynamic Feishu task completion check (defaults to all_linked open feishu_task WorkItems;
#    honors optional feishu-task-inbound-allowlist.json mode/disabled); Foundry D1 owns schedule & Action.
if [[ -f "$MDN_COMPANY_HOME/runtime/sync/extract-aux-pipeline-inputs.mjs" ]]; then
  run_step "extract_feishu_task_completions" \
    "$NODE_BIN" "$MDN_COMPANY_HOME/runtime/sync/extract-aux-pipeline-inputs.mjs" --task-completions-only || true
fi
if [[ -f "$MDN_COMPANY_HOME/runtime/sync/verify-company-input.mjs" ]]; then
  run_step "verify_feishu_task_completion_receipt" \
    "$NODE_BIN" "$MDN_COMPANY_HOME/runtime/sync/verify-company-input.mjs" tasks --publish || true
fi

# 1. Read-only multi-channel + CRM CSV export for Foundry native D1 DataConnections (required step)
PERSONAL_ROUTE_MARKER="$MDN_COMPANY_HOME/state/shared-personal-action-enabled-since"
if [[ -r "$PERSONAL_ROUTE_MARKER" ]]; then
  IFS= read -r MDN_PERSONAL_ROUTE_SINCE < "$PERSONAL_ROUTE_MARKER"
  export MDN_PERSONAL_ROUTE_SINCE
fi
CALENDAR_MARKER="$MDN_COMPANY_HOME/state/shared-personal-calendar-enabled-since"
if [[ -r "$CALENDAR_MARKER" ]]; then
  IFS= read -r MDN_PERSONAL_CALENDAR_SINCE < "$CALENDAR_MARKER"
  export MDN_PERSONAL_CALENDAR_SINCE
fi
# Only hosts with the local daemon adapter restrict WeChat to its existing cache.
extract_inputs() {
  local adapter="$MDN_COMPANY_HOME/runtime/wx-collector-daemon-only"
  if [[ -x "$adapter" ]]; then
    local -x MDN_WECHAT_FTS_CACHE_ONLY=1 MDN_WECHAT_DAEMON_SEARCH=1 MDN_WX_BIN="$adapter"
  fi
  "$NODE_BIN" "$MDN_COMPANY_HOME/runtime/sync/extract-pipeline-inputs.mjs" --window-hours 72 "$@"
}
run_step "extract_pipeline_inputs" extract_inputs "$@" || {
  rc=$?
  write_failure_summary
  exit "$rc"
}

# 2. Cross-Ontology Business Commitment Bridge (PersonalLife WORK/collateral promises -> MDNCompany)
if [[ -f "$MDN_COMPANY_HOME/runtime/sync/bridge-personal-business-commitments.mjs" ]]; then
  run_step "bridge_personal_business_commitments" \
    "$NODE_BIN" "$MDN_COMPANY_HOME/runtime/sync/bridge-personal-business-commitments.mjs" --apply || true
fi

# 2b. Company Feishu Tasklist ingestion & outbound governed completion outbox:
#     Disable Input A inbound completion here (`MDN_FEISHU_TASK_PILOT_WORK_ITEMS=disabled`)
#     because Foundry D1 Pipeline (step 0) is the sole authoritative inbound completion owner.
if [[ -f "$MDN_COMPANY_HOME/runtime/sync/sync-feishu-tasks.mjs" ]]; then
  run_step "sync_feishu_tasks" \
    env MDN_FEISHU_TASK_PILOT_WORK_ITEMS=disabled \
    "$NODE_BIN" "$MDN_COMPANY_HOME/runtime/sync/sync-feishu-tasks.mjs" --apply || true
fi

# 3. Reconcile any overdue backfilled OutreachThread silence via native CheckOutreachSilence
if [[ -f "$MDN_COMPANY_HOME/runtime/sync/reconcile-outreach-silence.mjs" ]]; then
  run_step "reconcile_outreach_silence" \
    "$NODE_BIN" "$MDN_COMPANY_HOME/runtime/sync/reconcile-outreach-silence.mjs" || true
fi

# 4. Push Feishu Interactive Card 2.0 notifications for any new pending Scenarios (idempotent per revision)
if [[ -f "$MDN_COMPANY_HOME/runtime/sync/feishu-approval-cards.mjs" ]]; then
  run_step "feishu_approval_cards_push" \
    "$NODE_BIN" "$MDN_COMPANY_HOME/runtime/sync/feishu-approval-cards.mjs" --push || true
fi

# 4b. Dispatch unread Foundry Machinery notifications & gateway anomalies to Hermes PA webhook
if [[ -f "$MDN_COMPANY_HOME/runtime/sync/dispatch-machinery-to-hermes.mjs" ]]; then
  run_step "dispatch_machinery_to_hermes" \
    "$NODE_BIN" "$MDN_COMPANY_HOME/runtime/sync/dispatch-machinery-to-hermes.mjs" --apply || true
fi

# 5. High-frequency (every 10-min cycle) read-only auxiliary extractor for Foundry D1 Pipelines
#    Write `last-3h-sync.ts` ONLY when `extract-aux-pipeline-inputs.mjs` succeeds!
STAMP_FILE="$MDN_COMPANY_HOME/state/last-3h-sync.ts"
BRIEF_STAMP_FILE="$MDN_COMPANY_HOME/state/last-pre-meeting-brief.ts"
MINUTES_BACKFILL_STAMP_FILE="$MDN_COMPANY_HOME/state/last-minutes-full-backfill.ts"
NOW_EPOCH="$(date +%s)"
AUX_OK=1
if [[ -f "$MDN_COMPANY_HOME/runtime/sync/extract-aux-pipeline-inputs.mjs" ]]; then
  if ! run_step "extract_aux_pipeline_inputs" \
    env MDN_FEISHU_TASK_PILOT_WORK_ITEMS=disabled \
    "$NODE_BIN" "$MDN_COMPANY_HOME/runtime/sync/extract-aux-pipeline-inputs.mjs"; then
    AUX_OK=0
  elif [[ -f "$MDN_COMPANY_HOME/runtime/sync/verify-aux-receipts.mjs" || -e "$MDN_COMPANY_HOME/pipeline-receipts/signer/bindings.json" ]]; then
    # 核验失败纳入本次汇总，不改变已成功的辅助采集节流或阻断后续工作。
    # 若因新登记组织匹配到 14 天以前的历史妙记导致 minutes:SNAPSHOT_MISMATCH，按 6h 冷却（21600s）执行一次全量妙记回填后复核。
    verify_aux_with_minutes_backfill() {
      local out rc=0 last_backfill=0
      out="$("$NODE_BIN" "$MDN_COMPANY_HOME/runtime/sync/verify-aux-receipts.mjs")" || rc=$?
      printf '%s\n' "$out"
      if (( rc != 0 )) && [[ "$out" == *'"minutes":"SNAPSHOT_MISMATCH"'* ]]; then
        if [[ -f "$MINUTES_BACKFILL_STAMP_FILE" ]]; then
          last_backfill="$(cat "$MINUTES_BACKFILL_STAMP_FILE" 2>/dev/null || echo 0)"
        fi
        if (( NOW_EPOCH - last_backfill >= 21600 )); then
          printf '%s\n' "$NOW_EPOCH" > "$MINUTES_BACKFILL_STAMP_FILE"
          if env MDN_FEISHU_TASK_PILOT_WORK_ITEMS=disabled \
            "$NODE_BIN" "$MDN_COMPANY_HOME/runtime/sync/extract-aux-pipeline-inputs.mjs" --minutes-only --full-minutes; then
            rc=0
            out="$("$NODE_BIN" "$MDN_COMPANY_HOME/runtime/sync/verify-aux-receipts.mjs")" || rc=$?
            printf '%s\n' "$out"
          fi
        fi
      fi
      return "$rc"
    }
    run_step "verify_aux_receipts" verify_aux_with_minutes_backfill || true
  fi
fi
if (( AUX_OK == 1 )); then
  mkdir -p "$(dirname "$STAMP_FILE")"
  printf '%s\n' "$NOW_EPOCH" > "$STAMP_FILE"
fi
LAST_BRIEF_EPOCH=0
if [[ -f "$BRIEF_STAMP_FILE" ]]; then
  LAST_BRIEF_EPOCH="$(cat "$BRIEF_STAMP_FILE" 2>/dev/null || echo 0)"
fi
if (( NOW_EPOCH - LAST_BRIEF_EPOCH >= 1800 )); then
  if [[ -f "$MDN_COMPANY_HOME/runtime/sync/run-pre-meeting-brief.mjs" ]]; then
    if run_step "run_pre_meeting_brief" \
      "$NODE_BIN" "$MDN_COMPANY_HOME/runtime/sync/run-pre-meeting-brief.mjs" --apply; then
      printf '%s\n' "$NOW_EPOCH" > "$BRIEF_STAMP_FILE"
    fi
  fi
fi

if (( ${#STEP_FAILURES[@]} > 0 )); then
  write_failure_summary
  exit 1
fi
FINISHED_AT="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
printf '{"status":"ok","finishedAt":"%s","failedSteps":""}\n' "$FINISHED_AT" > "$STEP_STATUS_LOG"
