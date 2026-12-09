#!/usr/bin/env bash
# MDNCompany Social & Job Leads Governed Ontology Sync Runner (Boss Zhipin read-only + Xiaohongshu VLM)
#
# Defaults to strict read-only `--dry-run --window-days 14` with live :4780 Ontology dedupe.
# Pass `--apply` explicitly to write governed CRM entities (RegisterOrganization, RegisterPerson,
# RecordOpportunity, LinkCrmRelationships, SubmitCrmSalesSignal, RecordEvidence, UpsertOutreachThread)
# and stage Tier-2 ExternalDispatch drafts inside isolated Scenarios for Feishu approval (ZERO auto-send).
set -euo pipefail

export HOME="${HOME:?HOME must be set}"
export MDN_COMPANY_HOME="${MDN_COMPANY_HOME:-$HOME/.mdn-company}"
export MDN_GATEWAY_URL="${MDN_GATEWAY_URL:-http://127.0.0.1:4780}"
export MDN_SOCIAL_VISION_BASE_URL="${MDN_SOCIAL_VISION_BASE_URL:-http://127.0.0.1:8317/v1}"
export MDN_SOCIAL_VISION_MODEL="${MDN_SOCIAL_VISION_MODEL:-gemini-4-neon-xhigh}"
export MDN_SOCIAL_WINDOW_DAYS="${MDN_SOCIAL_WINDOW_DAYS:-14}"

EXTRA_PATHS=(
  "$HOME/.hermes/node/bin"
  "$HOME/.local/bin"
  "/opt/homebrew/bin"
  "/usr/local/bin"
)
NEW_PATH=""
for p in "${EXTRA_PATHS[@]}"; do
  if [[ -d "$p" && ":${NEW_PATH}:" != *":$p:"* ]]; then
    NEW_PATH="${NEW_PATH:+${NEW_PATH}:}$p"
  fi
done
IFS=':' read -r -a EXISTING_PATHS <<< "${PATH:-}"
for p in ${EXISTING_PATHS[@]+"${EXISTING_PATHS[@]}"}; do
  if [[ -n "$p" && ":${NEW_PATH}:" != *":$p:"* ]]; then
    NEW_PATH="${NEW_PATH:+${NEW_PATH}:}$p"
  fi
done
PATH="$NEW_PATH"
export PATH

NODE_BIN="${NODE_BIN:-$HOME/.hermes/node/bin/node}"
if [[ ! -x "$NODE_BIN" ]]; then
  NODE_BIN="$(command -v node)"
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COLLECTOR_SCRIPT="${MDN_SOCIAL_LEADS_SCRIPT:-$MDN_COMPANY_HOME/runtime/sync/collect-social-job-leads.mjs}"
if [[ ! -f "$COLLECTOR_SCRIPT" ]]; then
  COLLECTOR_SCRIPT="$SCRIPT_DIR/../sync/collect-social-job-leads.mjs"
fi

# Default to --dry-run unless caller passes --apply or --dry-run explicitly
MODE_ARGS=()
HAS_MODE=0
HAS_WINDOW=0
for arg in ${1+"$@"}; do
  if [[ "$arg" == "--apply" || "$arg" == "--dry-run" || "$arg" == "--help" || "$arg" == "-h" ]]; then
    HAS_MODE=1
  elif [[ "$arg" == "--window-days" ]]; then
    HAS_WINDOW=1
  fi
done
if [[ "$HAS_MODE" -eq 0 ]]; then
  MODE_ARGS+=(--dry-run)
fi
if [[ "$HAS_WINDOW" -eq 0 ]]; then
  MODE_ARGS+=(--window-days "$MDN_SOCIAL_WINDOW_DAYS")
fi

exec "$NODE_BIN" "$COLLECTOR_SCRIPT" \
  --gateway "$MDN_GATEWAY_URL" \
  --vision-base-url "$MDN_SOCIAL_VISION_BASE_URL" \
  --vision-model "$MDN_SOCIAL_VISION_MODEL" \
  ${MODE_ARGS[@]+"${MODE_ARGS[@]}"} \
  ${1+"$@"}
