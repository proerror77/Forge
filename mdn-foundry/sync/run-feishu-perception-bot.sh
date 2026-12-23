#!/usr/bin/env bash
# Independent Read-Only Feishu Perception Bot Bridge -> Foundry InboundListener (`feishu-realtime`).
# Uses isolated lark-cli profile `mdn-perception-bot` so it NEVER collides with `ai.hermes.gateway` (`cli_a942a1a142b89cc0`).
set -euo pipefail

export HOME="${HOME:-/Users/proerror}"
export MDN_COMPANY_HOME="${MDN_COMPANY_HOME:-$HOME/.mdn-company}"
export MDN_FEISHU_LARK_PROFILE="${MDN_FEISHU_LARK_PROFILE:-mdn-perception-bot}"
export LARK_CLI_BIN="${LARK_CLI_BIN:-$HOME/.local/bin/lark-cli}"
NODE_BIN="/Users/proerror/.hermes/node/bin/node"
if [[ ! -x "$NODE_BIN" ]]; then
  NODE_BIN="$(command -v node)"
fi

mkdir -p "$MDN_COMPANY_HOME/state" "$MDN_COMPANY_HOME/logs"
exec "$NODE_BIN" "$MDN_COMPANY_HOME/runtime/feishu-realtime-bridge.mjs" \
  --profile "$MDN_FEISHU_LARK_PROFILE" \
  --as bot \
  "$@"
