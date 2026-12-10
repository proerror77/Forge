#!/usr/bin/env bash
# MDNCompany v0.8.1 Read-Only SEO / GEO Upstream Pipeline Extractor Runner
#
# LaunchAgent (`com.mandonothing.mdn-company.seo-geo-extract`, daily 08:40 CST — 10 min before
# Foundry's native D1 PipelineSyncScheduler window: 08:50 site-crawl, 09:00 gsc-sync, 09:05 crm-funnel-link).
#
# Strictly READ-ONLY:
#   - Queries live WebPage / Opportunity / Evidence / GrowthHypothesis via POST /ontology/query
#   - Crawls https://www.mandonothing.com sitemap & canonical pages
#   - Reads Google Search Console Search Analytics (7d & 28d) + URL Inspection (indexStatus & lastCrawlAt),
#     preserving TSP with 0-row CSV on OAuth failure and degrading gracefully per-URL on URL Inspection failure
#   - Writes mdn_site_crawl.csv, mdn_gsc_sync.csv, mdn_crm_funnel_link.csv atomically into
#     $MDN_COMPANY_PIPELINE_INPUTS_DIR (default ~/.mdn-company/pipeline-inputs/)
set -euo pipefail

export HOME="${HOME:?HOME must be set}"
export MDN_COMPANY_HOME="${MDN_COMPANY_HOME:-$HOME/.mdn-company}"
export MDN_GATEWAY_URL="${MDN_GATEWAY_URL:-http://127.0.0.1:4780}"
export MDN_COMPANY_PIPELINE_INPUTS_DIR="${MDN_COMPANY_PIPELINE_INPUTS_DIR:-$MDN_COMPANY_HOME/pipeline-inputs}"
export MDN_SITE_URL="${MDN_SITE_URL:-https://www.mandonothing.com/}"
export MDN_WEBSITE_REPO_DIR="${MDN_WEBSITE_REPO_DIR:-$HOME/Documents/mandonothingpage}"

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
IFS=':' read -r -a EXISTING_PATHS <<< "${PATH:-}"
for p in "${EXISTING_PATHS[@]}"; do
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
