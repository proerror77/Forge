#!/usr/bin/env bash
set -euo pipefail

export HOME="${HOME:?HOME must be set}"
export MDN_PERSONAL_HOME="${MDN_PERSONAL_HOME:-$HOME/.mdn-personal}"
export PERSONAL_GATEWAY_URL="${PERSONAL_GATEWAY_URL:-http://127.0.0.1:4781}"
export MDN_COMPANY_HOME="${MDN_COMPANY_HOME:-$HOME/.mdn-company}"
export MDN_GATEWAY_URL="${MDN_GATEWAY_URL:-http://127.0.0.1:4780}"
export GOOGLE_WORKSPACE_CLI_KEYRING_BACKEND=file
export LARKSUITE_CLI_NO_UPDATE_NOTIFIER=1
export LARKSUITE_CLI_NO_SKILLS_NOTIFIER=1

EXTRA_PATHS=(
  "$HOME/.hermes/node/bin"
  "$HOME/.local/bin"
  "$HOME/.nvm/versions/node/v24.11.1/bin"
  "/opt/homebrew/bin"
  "/usr/local/bin"
)
for p in "${EXTRA_PATHS[@]}"; do
  if [[ -d "$p" && ":${PATH:-}:" != *":$p:"* ]]; then
    PATH="$p:${PATH:-}"
  fi
done
export PATH

NODE_BIN="${NODE_BIN:-$HOME/.hermes/node/bin/node}"
if [[ ! -x "$NODE_BIN" ]]; then
  NODE_BIN="$(command -v node)"
fi

if [[ $# -eq 0 ]]; then
  exec "$NODE_BIN" "$MDN_PERSONAL_HOME/runtime/sync/run-life-automation.mjs" 
else
  exec "$NODE_BIN" "$MDN_PERSONAL_HOME/runtime/sync/run-life-automation.mjs" "$@"
fi
