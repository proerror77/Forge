# Follow the same reviewed Company evidence through capped Agent replay.
SEOPROOF="$(jq -ce '[.runs[]|{runId,status,consumerReceiptDigest}] | select(length==2)' "$COMPANY_RUN")"
SEODATA="$(mf_post "/api/eval/datasets" '{"name":"Company P0 isolated audit"}' | jq -er '.id')"
mf_post "/api/eval/datasets/$SEODATA/cases" "$(jq -n --arg p "$SEOPROOF" '{input:{prompt:("Company audit evidence "+$p)},expected:{contains:["approval"]},grading_policy:{kind:"live_replay"}}')" >/dev/null
run_cost_case() {
  mf_post "/api/eval/datasets/$SEODATA/runs" "$(jq -n --arg aid "$LIVE_AGENT_ID" --arg vid "$LIVE_V2_ID" --argjson cap "$1" '{agent_id:$aid,agent_version_id:$vid,execution_mode:"live_replay",max_cost_usd:$cap,use_judge:false,max_live_total_tokens:50000}')"
}
BEFORE="$(curl -fsS "$LIVE_MOCK_STATS_URL" | jq -er .chatRequests)"
DENIED="$(run_cost_case 0.000001)"
DENIED_ID="$(jq -er 'select(.status=="failed") | .id | select(type=="string" and length>0)' <<<"$DENIED")"
AFTER="$(curl -fsS "$LIVE_MOCK_STATS_URL" | jq -er .chatRequests)"
BLOCKED_LEDGER="$(mf_get "/v1/budgets/ledger?run_id=$DENIED_ID")"
# 单次 trial 的回执在 cases[].details 中。只保存回读的必要字段。
BLOCKED="$(mf_get "/api/eval/datasets/$SEODATA/runs" | jq -ce \
  --arg id "$DENIED_ID" --argjson before "$BEFORE" --argjson after "$AFTER" --argjson ledger "$BLOCKED_LEDGER" '
  [.[] | select(.id==$id)] | select(length==1) | .[0]
  | select(.status=="failed" and .details.blocked_cases==1 and .details.trials_per_case==1
    and (.details.cases|length)==1 and .details.cases[0].passed==false)
  | .details.cases[0].details as $trial
  | select($trial.error_code=="BUDGET_EXCEEDED" and $trial.budget_exceeded==true
    and $trial.provider_receipts==[] and $ledger.entries==[] and $before==$after)
  | {id,status,blockedCases:.details.blocked_cases,errorCode:$trial.error_code,
     receipts:$trial.provider_receipts,entries:$ledger.entries,requestsBefore:$before,requestsAfter:$after}')"
printf 'Budget refusal, outbound calls = 0\n'
PAID="$(run_cost_case 1.0)"
RID="$(jq -er .id <<<"$PAID")"
LEDGER="$(mf_get "/v1/budgets/ledger?run_id=$RID")"
STATS="$(curl -fsS "$LIVE_MOCK_STATS_URL")"
jq -n --argjson proof "$SEOPROOF" --argjson stats "$STATS" --argjson run "$PAID" --argjson ledger "$LEDGER" --argjson blocked "$BLOCKED" '{proof:$proof,observed:$stats.observed,runId:$run.id,deniedId:$blocked.id,denied:$blocked,runStatus:$run.status,score:$run.score,details:[$run.details|..|objects|.provider_receipts? // empty],entries:[$ledger.entries[]|{reservation_id,ledger_entry_id,scope,settled,outcome}],at:(now|todate)}' > "$EVIDENCE_DIR/ledger.json"
jq -e '.observed==.proof and (.entries|length)==1 and .runId==.entries[0].scope.run_id and .entries[0].settled.total_tokens>0 and .entries[0].settled.actual_cost_microusd>0 and .entries[0].settled.actual_cost_microusd<=1000000 and .details[0][0].ledger_entry_id==.entries[0].ledger_entry_id' "$EVIDENCE_DIR/ledger.json" >/dev/null
echo "Confirmed native Company proof consumption, capped replay and ledger."
