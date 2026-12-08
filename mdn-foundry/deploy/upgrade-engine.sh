#!/usr/bin/env bash
# Guarded Foundry engine upgrade for one installation:
# 1. Preflight under the current and new engines (primary + co-hosted extraSolutions snapshot).
# 2. Online storage upgrade under the new engine.
# 3. Switch MDN_FOUNDRY_ENGINE_DIR, activate primary ontology, and idempotently rebind all
#    co-hosted MDN_EXTRA_SOLUTION_IMPLEMENTATIONS ontologies in-place (zero data loss).
# 4. Restart roles and wait for /health to serve the new release with full extraSolutions parity.
# 5. Any failure after the switch restores the env file, rolls back primary + EVERY extra ontology
#    to its pre-upgrade release under the old engine, and restarts roles.
#
# Usage: upgrade-engine.sh <company|personal> <stageDir> <newEngineDir> [candidateRelease]
set -euo pipefail

if [[ $# -lt 3 ]]; then
  echo "usage: upgrade-engine.sh <company|personal> <stageDir> <newEngineDir> [candidateRelease]" >&2
  exit 2
fi

kind="$1"
stage="$2"
new_engine="$3"
candidate_release="${4:-}"
here="$(cd "$(dirname "$0")" && pwd)"

if [[ -n "${NODE_BIN:-}" && -x "${NODE_BIN}" ]]; then
  node="$NODE_BIN"
elif command -v node >/dev/null 2>&1; then
  node="$(command -v node)"
elif [[ -x "$HOME/.hermes/node/bin/node" ]]; then
  node="$HOME/.hermes/node/bin/node"
else
  echo "error: node binary not found" >&2
  exit 1
fi

case "$kind" in
  company)
    h="${MDN_COMPANY_HOME:-$HOME/.mdn-company}"
    label="com.mandonothing.mdn-company"
    port="${MDN_COMPANY_PORT:-4780}"
    ;;
  personal)
    h="${MDN_PERSONAL_HOME:-$HOME/.mdn-personal}"
    label="com.mandonothing.personal-life"
    port="${MDN_PERSONAL_PORT:-4781}"
    ;;
  *)
    echo "usage: upgrade-engine.sh <company|personal> <stageDir> <newEngineDir> [candidateRelease]" >&2
    exit 2
    ;;
esac

l="gui/$(id -u)"
manifest="$h/installation/installation.json"
extras_before_file="$stage/extras-before.json"
extras_after_file="$stage/extras-after.json"

pub() {
  "$node" "$here/engine-publish.mjs" "$kind" "$@"
}

json_query() {
  local payload="$1"
  shift
  printf '%s\n' "$payload" | jq -r "$@"
}

cmp -s "$stage/original/env" "$h/env" || {
  echo "Live env changed since staging; stage again" >&2
  exit 3
}

old_engine="$(sed -nE 's/^MDN_FOUNDRY_ENGINE_DIR=(.*)$/\1/p' "$stage/original/env" | tail -1)"
test -f "$old_engine/implementation.json"
test -f "$new_engine/implementation.json"
test "$old_engine" != "$new_engine"

restart_roles() {
  if [[ "${UPGRADE_ENGINE_SKIP_LAUNCHD:-0}" = "1" ]]; then
    return 0
  fi
  for role in gateway worker indexer; do
    launchctl kickstart -k "$l/$label.$role"
  done
}

wait_healthy() {
  local want="$1"
  local health_body current extras_ok
  local max_attempts="${UPGRADE_ENGINE_HEALTH_ATTEMPTS:-120}"
  local sleep_secs="${UPGRADE_ENGINE_HEALTH_SLEEP:-1}"
  for _ in $(seq 1 "$max_attempts"); do
    health_body="$(curl -fsS --max-time 5 "http://127.0.0.1:$port/health" 2>/dev/null || true)"
    if [[ -n "$health_body" ]]; then
      current="$(json_query "$health_body" '.ontologyRelease // ""' 2>/dev/null || true)"
      extras_ok="$(json_query "$health_body" '((.extraSolutionsParity.ok // true) == true) and ((.extraSolutions // []) | all((.runtimeIdMatch == true) and (.actionReady == true)))' 2>/dev/null || echo false)"
      if [[ -n "$current" && ( -z "$want" || "$current" = "$want" ) && "$extras_ok" = "true" ]]; then
        if [[ "${UPGRADE_ENGINE_SKIP_LAUNCHD:-0}" = "1" ]]; then
          return 0
        fi
        if launchctl print "$l/$label.worker" | grep -q 'state = running' &&
           launchctl print "$l/$label.indexer" | grep -q 'state = running'; then
          return 0
        fi
      fi
    fi
    sleep "$sleep_secs"
  done
  return 1
}

set_engine() {
  local tmp="$h/env.engine-upgrade.$$"
  awk -v dir="$1" '/^MDN_FOUNDRY_ENGINE_DIR=/{ if (!done) print "MDN_FOUNDRY_ENGINE_DIR=" dir; done=1; next } { print }
    END { if (!done) print "MDN_FOUNDRY_ENGINE_DIR=" dir }' "$h/env" > "$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$h/env"
}

before="$(pub "$old_engine" status "$manifest")"
echo "preflight, current engine: $before"
test "$(json_query "$before" '.currentRuntimeMatches and .definitionMatchesManifest and .mayPublish and (.effects|length==0)')" = "true"
prev="$(json_query "$before" '.release')"

extras_before="$(pub "$old_engine" status-extras "$manifest")"
printf '%s\n' "$extras_before" > "$extras_before_file"
echo "preflight, current extras: $extras_before"

after="$(pub "$new_engine" status "$manifest")"
echo "preflight, new engine: $after"
test "$(json_query "$after" --arg p "$prev" '.release==$p and .definitionMatchesManifest and .mayPublish and (.currentRuntimeMatches|not)')" = "true"

echo "storage: $(pub "$new_engine" upgrade-storage "$manifest")"

changed=0
rollback() {
  local rc=$?
  trap - EXIT
  if [[ "$rc" != 0 && "$changed" = 1 ]]; then
    echo "Upgrade failed (rc=$rc); restoring $(basename "$old_engine")" >&2
    install -m 600 "$stage/original/env" "$h/env.rollback"
    mv -f "$h/env.rollback" "$h/env"

    local current
    current="$(pub "$old_engine" status "$manifest" | jq -r '.release' 2>/dev/null)" || current=""
    if [[ -n "$current" && "$current" != "$prev" ]]; then
      pub "$old_engine" rollback "$manifest" "$current" "$prev" || {
        echo "Rollback publication of primary ontology needs inspection" >&2
        exit "$rc"
      }
    fi

    if [[ -f "$extras_before_file" ]]; then
      local extras_rb
      extras_rb="$(pub "$old_engine" rollback-extras "$manifest" "$extras_before_file")" || {
        echo "Rollback of extra solutions needs inspection" >&2
        exit "$rc"
      }
      echo "rollback-extras: $extras_rb"
    fi

    restart_roles
    if wait_healthy ""; then
      echo "Previous engine and extra solutions restored"
    else
      echo "Roles or extra solutions not healthy after rollback; inspect" >&2
    fi
  fi
  exit "$rc"
}
trap rollback EXIT

changed=1
set_engine "$new_engine"

out="$(pub "$new_engine" activate "$manifest" "$prev" "$candidate_release")"
echo "activated: $out"
target="$(printf '%s\n' "$out" | tail -1 | jq -r '.release')"
test -n "$target" && test "$target" != "null"

extras_rebound="$(pub "$new_engine" rebind-extras "$manifest")"
echo "rebind-extras: $extras_rebound"
test "$(json_query "$extras_rebound" '.ok == true')" = "true"

restart_roles
wait_healthy "$target"

final="$(pub "$new_engine" status "$manifest")"
echo "postflight: $final"
test "$(json_query "$final" --arg t "$target" '.release==$t and .currentRuntimeMatches and .definitionMatchesManifest')" = "true"

extras_final="$(pub "$new_engine" status-extras "$manifest")"
printf '%s\n' "$extras_final" > "$extras_after_file"
echo "postflight, extras: $extras_final"
test "$(json_query "$extras_final" '.allAligned == true')" = "true"

printf '%s\n' "$target" > "$stage/deployed-release"
echo "done: $kind serves release $target on $(basename "$new_engine") with all extra solutions aligned"
