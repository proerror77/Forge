#!/usr/bin/env bash
# Weekly Scheduled Autonomous CRM AIP Evolve Candidate Generator (Strict Gate 4: UNACTIVATED ONLY).
# Generates verified candidate prompt versions + EvalEvolveProposals on :8787 for Sonic human review.
# NEVER activates, releases, promotes, or mutates production workflows or sends external messages.
set -euo pipefail

export HOME="${HOME:?HOME must be set}"
export MDN_COMPANY_HOME="${MDN_COMPANY_HOME:-$HOME/.mdn-company}"
NODE_BIN="${NODE_BIN:-$HOME/.hermes/node/bin/node}"
if [[ ! -x "$NODE_BIN" ]]; then
  NODE_BIN="$(command -v node)"
fi

mkdir -p "$MDN_COMPANY_HOME/state" "$MDN_COMPANY_HOME/logs"
RECEIPT="$MDN_COMPANY_HOME/state/aip-evolve-latest.json"

export MDN_SCHEDULED_OBSERVE_ONLY=1
exec "$NODE_BIN" "$MDN_COMPANY_HOME/runtime/evolve/run-crm-evolve.mjs" \
  --phase both \
  --objective minimize_cost \
  --max-rounds 2 \
  --min-quality 0.8 \
  --output-json "$RECEIPT"
