#!/usr/bin/env bash
# Independent Read-Only Feishu Perception Bot Bridge -> Foundry InboundListener (`feishu-realtime`).
# Uses isolated lark-cli profile `GOLF-1-1` so it NEVER collides with `ai.hermes.gateway` (`cli_a942a1a142b89cc0`).
set -euo pipefail

export HOME="${HOME:?HOME must be set}"
export MDN_COMPANY_HOME="${MDN_COMPANY_HOME:-$HOME/.mdn-company}"
export MDN_FEISHU_LARK_PROFILE="${MDN_FEISHU_LARK_PROFILE:-GOLF-1-1}"
export LARK_CLI_BIN="${LARK_CLI_BIN:-$HOME/.local/bin/lark-cli}"
NODE_BIN="${NODE_BIN:-$HOME/.hermes/node/bin/node}"
if [[ ! -x "$NODE_BIN" ]]; then
  NODE_BIN="$(command -v node)"
fi

mkdir -p "$MDN_COMPANY_HOME/state" "$MDN_COMPANY_HOME/logs"
exec "$NODE_BIN" "$MDN_COMPANY_HOME/runtime/feishu-realtime-bridge.mjs" \
  --profile "$MDN_FEISHU_LARK_PROFILE" \
  --as bot \
  "$@"
