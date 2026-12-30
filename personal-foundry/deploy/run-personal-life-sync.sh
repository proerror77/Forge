#!/usr/bin/env bash
set -euo pipefail

export HOME="${HOME:?HOME must be set}"
export MDN_PERSONAL_HOME="${MDN_PERSONAL_HOME:-$HOME/.mdn-personal}"
export PERSONAL_GATEWAY_URL="${PERSONAL_GATEWAY_URL:-http://127.0.0.1:4781}"
export MDN_COMPANY_HOME="${MDN_COMPANY_HOME:-$HOME/.mdn-company}"
export MDN_WECHAT_SHARED_ONLY=1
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

mkdir -p "$MDN_PERSONAL_HOME/state"
LOCK_FILE="$MDN_PERSONAL_HOME/state/personal-life-sync.flock"
if [[ "${MDN_PERSONAL_LIFE_SYNC_FLOCK:-}" != "$LOCK_FILE" ]]; then
  export MDN_PERSONAL_LIFE_SYNC_FLOCK="$LOCK_FILE"
  exec /usr/bin/python3 -c '
import datetime, errno, fcntl, json, os, sys
lock_path, prog = sys.argv[1], sys.argv[2]
fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
try:
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
except OSError as e:
    if e.errno in (errno.EACCES, errno.EAGAIN):
        sys.stderr.write(json.dumps({"event": "personal_life_sync_skipped_already_running", "at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}) + "\n")
        sys.exit(0)
    raise
os.set_inheritable(fd, True)
os.execv("/bin/bash", ["/bin/bash", prog, *sys.argv[3:]])
' "$LOCK_FILE" "$0" "$@"
fi

if [[ $# -eq 0 ]]; then
  exec "$NODE_BIN" "$MDN_PERSONAL_HOME/runtime/sync/sync-personal-life.mjs" "--apply" "--days" "7"
else
  exec "$NODE_BIN" "$MDN_PERSONAL_HOME/runtime/sync/sync-personal-life.mjs" "$@"
fi
