#!/usr/bin/env bash
# MDNCompany v0.8.1 Read-Only SEO / GEO Upstream Pipeline Extractor Runner
#
# LaunchAgent (`com.mandonothing.mdn-company.seo-geo-extract`, daily 08:40 CST — 10 min before
# Foundry's native D1 PipelineSyncScheduler window: 08:50 site-crawl, 09:00 gsc-sync, 09:05 crm-funnel-link, 09:10 intent-cluster-refresh).
#
# Strictly read-only toward Ontology Actions (zero Action writes):
#   - Queries live WebPage / Opportunity / Evidence / GrowthHypothesis via POST /ontology/query
#   - Crawls https://www.mandonothing.com sitemap & canonical pages
#   - Reads Google Search Console Search Analytics (7d & 28d by page AND by query+page) + URL Inspection (indexStatus & lastCrawlAt),
#     failing closed without fabricating 0s on OAuth/API failure and degrading gracefully per-URL on URL Inspection failure
#   - Writes mdn_site_crawl.csv, mdn_gsc_sync.csv, mdn_gsc_queries.csv, mdn_crm_funnel_link.csv incrementally & atomically into
#     $MDN_COMPANY_PIPELINE_INPUTS_DIR (default ~/.mdn-company/pipeline-inputs/)
#   - Ingests real observed TimeSeries points via native POST /ontology/services/ingest_time_series
#   - Immediately triggers changed D1 pipelines via native POST /ontology/services/run_pipeline
#     (keeping Foundry's native PipelineSyncScheduler schedules intact as fallback)
set -euo pipefail

export HOME="${HOME:?HOME must be set}"
export MDN_COMPANY_HOME="${MDN_COMPANY_HOME:-$HOME/.mdn-company}"
export MDN_GATEWAY_URL="${MDN_GATEWAY_URL:-http://127.0.0.1:4780}"
export MDN_COMPANY_PIPELINE_INPUTS_DIR="${MDN_COMPANY_PIPELINE_INPUTS_DIR:-$MDN_COMPANY_HOME/pipeline-inputs}"
export MDN_SITE_URL="${MDN_SITE_URL:-https://www.mandonothing.com/}"
export MDN_WEBSITE_REPO_DIR="${MDN_WEBSITE_REPO_DIR:-$HOME/Documents/mandonothingpage}"

# Safely resolve operator token from $MDN_COMPANY_HOME/env ONLY when no env token is set
# and $MDN_COMPANY_HOME/tokens.json is absent (never shadow tokens.json rotation, never echo secrets).
# Exact precedence across full file: MDN_OPERATOR_TOKEN > FOUNDRY_DEV_TOKEN > EIGOS_DEV_TOKEN.
_parse_env_val() {
  local v="$1"
  v="${v#"${v%%[![:space:]]*}"}"
  v="${v%"${v##*[![:space:]]}"}"
  if [[ -z "$v" ]]; then
    printf ''
    return 0
  fi
  local first="${v:0:1}"
  if [[ "$first" == '"' ]]; then
    local rest="${v#\"}"
    if [[ "$rest" == *'"'* ]]; then
      local inner="${rest%%\"*}"
      local after="${rest#*\"}"
      after="${after#"${after%%[![:space:]]*}"}"
      if [[ -z "$after" || "${after:0:1}" == "#" ]]; then
        inner="${inner#"${inner%%[![:space:]]*}"}"
        inner="${inner%"${inner##*[![:space:]]}"}"
        printf '%s' "$inner"
        return 0
      fi
    fi
    printf '%s' "$v"
    return 0
  elif [[ "$first" == "'" ]]; then
    local rest="${v#\'}"
    if [[ "$rest" == *"'"* ]]; then
      local inner="${rest%%\'*}"
      local after="${rest#*\'}"
      after="${after#"${after%%[![:space:]]*}"}"
      if [[ -z "$after" || "${after:0:1}" == "#" ]]; then
        inner="${inner#"${inner%%[![:space:]]*}"}"
        inner="${inner%"${inner##*[![:space:]]}"}"
        printf '%s' "$inner"
        return 0
      fi
    fi
    printf '%s' "$v"
    return 0
  fi
  if [[ "${v:0:1}" == "#" ]]; then
    printf ''
    return 0
  fi
  local out="$v"
  while [[ "$out" == *[[:space:]]'#'* ]]; do
    out="${out%[[:space:]]#*}"
  done
  out="${out%"${out##*[![:space:]]}"}"
  printf '%s' "$out"
}

if [[ -z "${MDN_OPERATOR_TOKEN:-}" && -z "${FOUNDRY_DEV_TOKEN:-}" && -z "${EIGOS_DEV_TOKEN:-}" && ! -r "$MDN_COMPANY_HOME/tokens.json" && -r "$MDN_COMPANY_HOME/env" ]]; then
  _op_tok=""
  _foundry_tok=""
  _eigos_tok=""
  while IFS= read -r _env_line || [[ -n "$_env_line" ]]; do
    _env_line="${_env_line%$'\r'}"
    _env_line="${_env_line#"${_env_line%%[![:space:]]*}"}"
    if [[ -z "$_env_line" || "${_env_line:0:1}" == "#" ]]; then
      continue
    fi
    case "$_env_line" in
      export[[:space:]]*)
        _env_line="${_env_line#export}"
        _env_line="${_env_line#"${_env_line%%[![:space:]]*}"}"
        ;;
    esac
    if [[ "$_env_line" != *=* ]]; then
      continue
    fi
    _key="${_env_line%%=*}"
    _key="${_key%"${_key##*[![:space:]]}"}"
    _raw="${_env_line#*=}"
    case "$_key" in
      MDN_OPERATOR_TOKEN)
        _val="$(_parse_env_val "$_raw")"
        if [[ -n "$_val" ]]; then _op_tok="$_val"; fi
        ;;
      FOUNDRY_DEV_TOKEN)
        _val="$(_parse_env_val "$_raw")"
        if [[ -n "$_val" ]]; then _foundry_tok="$_val"; fi
        ;;
      EIGOS_DEV_TOKEN)
        _val="$(_parse_env_val "$_raw")"
        if [[ -n "$_val" ]]; then _eigos_tok="$_val"; fi
        ;;
    esac
  done < "$MDN_COMPANY_HOME/env"
  if [[ -n "$_op_tok" ]]; then
    export MDN_OPERATOR_TOKEN="$_op_tok"
  elif [[ -n "$_foundry_tok" ]]; then
    export FOUNDRY_DEV_TOKEN="$_foundry_tok"
  elif [[ -n "$_eigos_tok" ]]; then
    export EIGOS_DEV_TOKEN="$_eigos_tok"
  fi
  unset _env_line _key _raw _val _op_tok _foundry_tok _eigos_tok
fi
unset -f _parse_env_val

EXTRA_PATHS=(
  "$HOME/.hermes/node/bin"
  "$HOME/.local/bin"
  "/opt/homebrew/bin"
  "/usr/local/bin"
  "$HOME/google-cloud-sdk/bin"
  "/opt/homebrew/share/google-cloud-sdk/bin"
)
NEW_PATH=""
for p in "${EXTRA_PATHS[@]}"; do
  if [[ -d "$p" && ":${NEW_PATH}:" != *":$p:"* ]]; then
    NEW_PATH="${NEW_PATH:+${NEW_PATH}:}$p"
  fi
done
if [[ -n "${PATH:-}" ]]; then
  IFS=':' read -r -a EXISTING_PATHS <<< "$PATH"
  for p in "${EXISTING_PATHS[@]+"${EXISTING_PATHS[@]}"}"; do
    if [[ -n "$p" && ":${NEW_PATH}:" != *":$p:"* ]]; then
      NEW_PATH="${NEW_PATH:+${NEW_PATH}:}$p"
    fi
  done
fi
PATH="$NEW_PATH"
export PATH

NODE_BIN="${NODE_BIN:-$HOME/.hermes/node/bin/node}"
if [[ ! -x "$NODE_BIN" ]]; then
  NODE_BIN="$(command -v node)"
fi

EXTRACTOR_SCRIPT="${MDN_SEO_GEO_EXTRACTOR_SCRIPT:-$MDN_COMPANY_HOME/runtime/sync/extract-seo-geo-inputs.mjs}"
if [[ ! -f "$EXTRACTOR_SCRIPT" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  EXTRACTOR_SCRIPT="$SCRIPT_DIR/../sync/extract-seo-geo-inputs.mjs"
fi

exec "$NODE_BIN" "$EXTRACTOR_SCRIPT" \
  --home "$MDN_COMPANY_HOME" \
  --output-dir "$MDN_COMPANY_PIPELINE_INPUTS_DIR" \
  --gateway-url "$MDN_GATEWAY_URL" \
  --site-url "$MDN_SITE_URL" \
  --website-repo "$MDN_WEBSITE_REPO_DIR" \
  "$@"
