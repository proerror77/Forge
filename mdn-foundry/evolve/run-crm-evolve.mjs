#!/usr/bin/env node
/**
 * Reproducible Autonomous Multi-Round CRM Agents Evolve Runner (Live :8787).
 *
 * Orchestrates:
 *   1. Pre-run :4780 workflow immutability snapshot (strictly read-only loopback).
 *   2. Real MDNCompany data extraction + peerFingerprint-grouped train/holdout split
 *      with mathematical 0-overlap proof and zero post-hoc label leakage.
 *   3. Private runtime artifact archival under ~/.mdn-company/runtime/evolve-runs/<runTag>/
 *      (NEVER inside the Git workspace).
 *   4. Draft-only target agent + primary/holdout EvalDataset upload to local :8787.
 *   5. Live multi-round autonomous Evolve execution (`POST /api/evolve/jobs` ->
 *      `POST /api/evolve/jobs/{id}/run` round-by-round -> `GET /api/evolve/jobs/{id}`).
 *   6. Independent Gate 1 + Gate 4 readback verification proving real provider execution,
 *      locked holdout pass, canonical candidate_digest, and strictly UNACTIVATED state.
 *      Exits non-zero if ANY phase fails readback verification!
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import {
  buildLivePhase1Dataset,
  buildLivePhase2Dataset,
  createReadOnlyFoundryClient,
} from './dataset-builder.mjs';
import { createEvolveClient } from './evolve-client.mjs';
import { assertNoSensitiveLeakage } from './pii-guard.mjs';
import {
  PHASE1_BASELINE_SYSTEM_PROMPT,
  PHASE1_TARGET,
  PHASE2_BASELINE_SYSTEM_PROMPT,
  PHASE2_TARGET,
} from './prompts.mjs';
import { DEFAULT_SPLIT_SEED } from './splitter.mjs';
import { verifyEvolveJobReadback } from './verify-readback.mjs';

export const RETIRED_FOR_FOUNDRY_WORKFLOWS = true;
export const RETIREMENT_NOTICE =
  'mdn-foundry/evolve/run-crm-evolve.mjs is RETIRED for Foundry workflow targets and superseded by Palantir-aligned AIP Evolve (workflow-owned proposal.llm + Foundry trial_workflow_step + Workbench AIP Evolve). Use mdn-foundry/scripts/migrate-workflow-llm.mjs for Phase 1 migration, or pass --legacy-retired-override / MDN_SCHEDULED_OBSERVE_ONLY=1 only for observe-only diagnostics.';

const VALID_OBJECTIVES = new Set([
  'minimize_cost',
  'minimize_latency',
  'maximize_quality',
  'balanced',
]);

function makeRunTag() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

function defaultRuntimeDir(runTag) {
  const home = resolve(process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'));
  return join(home, 'runtime', 'evolve-runs', runTag);
}

function parseBoundedInt(raw, flagName, min, max) {
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new Error(`Invalid ${flagName} '${raw}': expected integer in [${min}, ${max}]`);
  }
  return num;
}

function parseBoundedFloat(raw, flagName, min, max) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < min || num > max) {
    throw new Error(`Invalid ${flagName} '${raw}': expected finite number in [${min}, ${max}]`);
  }
  return num;
}

export function parseCliArgs(argv) {
  const opts = {
    phase: 'both',
    objective: 'minimize_cost',
    maxRounds: 3,
    minQualityScore: 0.8,
    maxTrainCases: undefined,
    maxHoldoutCases: undefined,
    seed: DEFAULT_SPLIT_SEED,
    outputJson: null,
    legacyRetiredOverride: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--phase') {
      if (!next) throw new Error('--phase requires a value (intake|outreach|both)');
      opts.phase = next;
      i += 1;
    } else if (arg === '--objective') {
      if (!next) throw new Error('--objective requires a value');
      opts.objective = next;
      i += 1;
    } else if (arg === '--max-rounds') {
      if (!next) throw new Error('--max-rounds requires a value');
      opts.maxRounds = parseBoundedInt(next, '--max-rounds', 1, 50);
      i += 1;
    } else if (arg === '--min-quality') {
      if (!next) throw new Error('--min-quality requires a value');
      opts.minQualityScore = parseBoundedFloat(next, '--min-quality', 0.0, 1.0);
      i += 1;
    } else if (arg === '--max-train-cases') {
      if (!next) throw new Error('--max-train-cases requires a value');
      opts.maxTrainCases = parseBoundedInt(next, '--max-train-cases', 1, 50);
      i += 1;
    } else if (arg === '--max-holdout-cases') {
      if (!next) throw new Error('--max-holdout-cases requires a value');
      opts.maxHoldoutCases = parseBoundedInt(next, '--max-holdout-cases', 1, 50);
      i += 1;
    } else if (arg === '--seed') {
      if (!next || !next.trim()) throw new Error('--seed requires a non-empty value');
      opts.seed = next.trim();
      i += 1;
    } else if (arg === '--output-json') {
      if (!next || !next.trim()) throw new Error('--output-json requires a path');
      opts.outputJson = next;
      i += 1;
    } else if (arg === '--legacy-retired-override') {
      opts.legacyRetiredOverride = true;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }
  if (!['intake', 'outreach', 'both'].includes(opts.phase)) {
    throw new Error(`Unsupported --phase '${opts.phase}': expected intake, outreach, or both`);
  }
  if (!VALID_OBJECTIVES.has(opts.objective)) {
    throw new Error(
      `Unsupported --objective '${opts.objective}': expected minimize_cost, minimize_latency, maximize_quality, or balanced`,
    );
  }
  return opts;
}

async function uploadEvalSuite(evolveClient, name, description, cases) {
  const dataset = await evolveClient.createEvalDataset({ name, description });
  const createdCases = [];
  for (const c of cases) {
    assertNoSensitiveLeakage(c, `upload evalCase to ${name}`);
    const saved = await evolveClient.createEvalCase(dataset.id, c);
    createdCases.push(saved);
  }
  return { dataset, cases: createdCases };
}

export async function runPhaseEvolve({
  phase,
  foundryClient,
  evolveClient,
  preWorkflowSnapshot,
  runTag,
  runtimeDir,
  objective = 'minimize_cost',
  maxRounds = 3,
  trialsPerCandidate = 1,
  minQualityScore = 0.8,
  maxQualityRegression = 0.0,
  maxTokenBudget = 600_000,
  maxDurationSecs = 900,
  liveTimeoutSeconds = 45,
  provider = 'deepseek',
  model = 'deepseek-chat',
  seed = DEFAULT_SPLIT_SEED,
  maxTrainCases,
  maxHoldoutCases,
}) {
  const isPhase1 = phase === 'intake';
  const target = isPhase1 ? PHASE1_TARGET : PHASE2_TARGET;
  const baselinePrompt = isPhase1
    ? PHASE1_BASELINE_SYSTEM_PROMPT
    : PHASE2_BASELINE_SYSTEM_PROMPT;

  console.error(`[evolve:${phase}] 1/5 Extracting real read-only MDNCompany dataset from :4780...`);
  const datasetBundle = isPhase1
    ? await buildLivePhase1Dataset(foundryClient, {
        seed,
        maxTrainCases: maxTrainCases ?? 12,
        maxHoldoutCases: maxHoldoutCases ?? 8,
      })
    : await buildLivePhase2Dataset(foundryClient, {
        seed,
        maxTrainCases: maxTrainCases ?? 10,
        maxHoldoutCases: maxHoldoutCases ?? 6,
      });

  console.error(
    `[evolve:${phase}] Split verified: full=${datasetBundle.fullSplitProof.trainRecordCount}/${datasetBundle.fullSplitProof.holdoutRecordCount} records (${datasetBundle.fullSplitProof.trainPeerCount}/${datasetBundle.fullSplitProof.holdoutPeerCount} peers, overlap=${datasetBundle.fullSplitProof.overlapPeerCount}); evalSubset=${datasetBundle.trainCases.length}/${datasetBundle.holdoutCases.length} cases (overlap=${datasetBundle.evalSubsetProof.overlapPeerCount})`,
  );

  mkdirSync(runtimeDir, { recursive: true });
  writeFileSync(
    join(runtimeDir, 'pre-workflow-snapshot.json'),
    JSON.stringify({ preWorkflowSnapshot }, null, 2),
    'utf8',
  );
  writeFileSync(
    join(runtimeDir, `${phase}-dataset.json`),
    JSON.stringify(datasetBundle, null, 2),
    'utf8',
  );

  console.error(`[evolve:${phase}] 2/5 Registering draft-only target agent & train/holdout suites on :8787...`);
  const agentName = `${target.agentName}-${runTag}`;
  const agent = await evolveClient.createDraftTargetAgent({
    name: agentName,
    provider,
    model,
    systemPrompt: baselinePrompt,
    tools: [],
  });
  const versions = await evolveClient.listAgentVersions(agent.id);
  const baselineVersion = versions.find((v) => v.version === 1) ?? versions[0];
  if (!baselineVersion) {
    throw new Error(`Failed to resolve baseline version for newly created draft agent ${agent.id}`);
  }

  const primarySuite = await uploadEvalSuite(
    evolveClient,
    `${target.datasetPrefix}-train-${runTag}`,
    `Real MDNCompany ${target.proposalName} primary train suite (peerFingerprint-grouped, 0-overlap splitDigest=${datasetBundle.evalSubsetProof.splitDigest})`,
    datasetBundle.trainCases,
  );
  const holdoutSuite = await uploadEvalSuite(
    evolveClient,
    `${target.datasetPrefix}-holdout-${runTag}`,
    `Real MDNCompany ${target.proposalName} locked holdout suite (peerFingerprint-grouped, 0-overlap splitDigest=${datasetBundle.evalSubsetProof.splitDigest})`,
    datasetBundle.holdoutCases,
  );

  console.error(
    `[evolve:${phase}] 3/5 Creating autonomous multi-round Evolve job (objective=${objective}, max_rounds=${maxRounds}, provider=${provider}/${model})...`,
  );
  const job = await evolveClient.createEvolveJob({
    agent_id: agent.id,
    baseline_version_id: baselineVersion.id,
    eval_suite_id: primarySuite.dataset.id,
    holdout_eval_suite_id: holdoutSuite.dataset.id,
    objective,
    constraints: {
      min_quality_score: minQualityScore,
      max_quality_regression: maxQualityRegression,
      zero_safety_regression: true,
    },
    allowed_mutation_fields: ['system_prompt'],
    max_rounds: maxRounds,
    trials_per_candidate: trialsPerCandidate,
    max_token_budget: maxTokenBudget,
    max_duration_secs: maxDurationSecs,
    execution_mode: 'live_replay',
    synthesizer_mode: 'provider',
    synthesizer_provider: provider,
    synthesizer_model: model,
    live_timeout_seconds: liveTimeoutSeconds,
    max_live_cases: Math.max(datasetBundle.trainCases.length, datasetBundle.holdoutCases.length) + 2,
    max_live_total_tokens: 200_000,
  });

  console.error(`[evolve:${phase}] 4/5 Executing live Evolve job ${job.id} round-by-round...`);
  let detail = job;
  for (let step = 1; step <= maxRounds + 2; step += 1) {
    detail = await evolveClient.runEvolveJob(job.id, { maxRoundsThisRun: 1 });
    console.error(
      `[evolve:${phase}]   after step ${step}: status=${detail.status}, current_round=${detail.current_round}/${detail.max_rounds}, tokens_used=${detail.tokens_used}`,
    );
    if (!['queued', 'running'].includes(detail.status)) break;
  }

  writeFileSync(
    join(runtimeDir, `${phase}-job-detail.json`),
    JSON.stringify(detail, null, 2),
    'utf8',
  );

  console.error(`[evolve:${phase}] 5/5 Running independent Gate 1 + Gate 4 readback verification...`);
  const verificationOptions = {
    requireWinner: true,
    rubricKind: phase,
    trainRubricMeta: datasetBundle.trainRubricMeta,
    holdoutRubricMeta: datasetBundle.holdoutRubricMeta,
    expectedWorkflowSnapshot: preWorkflowSnapshot,
    foundryClient,
  };
  const readback = process.env.MDN_SCHEDULED_OBSERVE_ONLY === '1'
    ? await scheduledReadback(evolveClient, {
      id: job.id, agent: agent.id, baseline: baselineVersion.id, train: primarySuite.dataset.id,
      hold: holdoutSuite.dataset.id, objective, rounds: maxRounds, trials: trialsPerCandidate,
      provider, model, maxTokenBudget, separate: datasetBundle.evalSubsetProof.zeroOverlapVerified,
      caseIds: primarySuite.cases.map(c => c.id), holdIds: holdoutSuite.cases.map(c => c.id),
    }, verificationOptions, verifyEvolveJobReadback)
    : await verifyEvolveJobReadback(evolveClient, job.id, verificationOptions);

  const aggregateSummary = {
    phase,
    targetProposalName: target.proposalName,
    runTag,
    runtimeDir,
    sourceCounts: datasetBundle.sourceCounts,
    fullSplitProof: datasetBundle.fullSplitProof,
    evalSubsetProof: datasetBundle.evalSubsetProof,
    readback,
  };

  assertNoSensitiveLeakage(aggregateSummary, `${phase} aggregateSummary`);
  writeFileSync(
    join(runtimeDir, `${phase}-readback-summary.json`),
    JSON.stringify(aggregateSummary, null, 2),
    'utf8',
  );

  return aggregateSummary;
}

async function readPreflight(client, step) {
  try {
    return await client[step]();
  } catch (err) {
    // :8787 exposes status and includes the response body in its error. Never log it.
    const gateway = /^Read-only :4780 \/(?:workbench\/aifde\/status|ontology\/services\/workflows) failed \(HTTP (\d{3})\)$/;
    const status = err?.status ?? Number(gateway.exec(err?.message)?.[1]);
    let reason = '';
    let retryable = false;
    if (Number.isInteger(status) && status >= 100 && status <= 599) {
      reason = ` (HTTP ${status})`;
      retryable = [502, 503, 504].includes(status);
    } else if (err?.name === 'TimeoutError') {
      reason = ' (client timeout)';
      retryable = true;
    } else {
      const cause = err?.cause ?? err;
      const failures = cause instanceof AggregateError ? cause.errors : [cause];
      if (failures.length > 0 && failures.every(e =>
        e?.code === 'ECONNREFUSED' && ['127.0.0.1', '::1'].includes(e.address))) {
        reason = ' (loopback connection refused)';
        retryable = true;
      }
    }
    throw Object.assign(new Error(`Scheduled preflight ${step} failed${reason}`), { retryable });
  }
}

async function scheduledPreflight(evolveClient, foundryClient) {
  const delays = [5_000, 10_000, 20_000, 25_000];
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Scheduled preflight timed out')), 90_000);
  });
  const bounded = promise => Promise.race([promise, deadline]);
  try {
    // Read a fresh, complete snapshot after a restart. Never overlap attempts.
    for (let attempt = 0; ; attempt++) {
      try {
        const readyz = await bounded(readPreflight(evolveClient, 'readyz'));
        if (readyz?.status !== 'ready') throw new Error(':8787 /readyz not ready');
        const status = await bounded(readPreflight(foundryClient, 'aifdeStatus'));
        if (status?.healthy !== true) throw new Error(':4780 /workbench/aifde/status not healthy');
        const snapshot = await bounded(readPreflight(foundryClient, 'listWorkflowsSnapshot'));
        for (const { workflowName } of [PHASE1_TARGET, PHASE2_TARGET]) {
          if (!snapshot?.[workflowName]?.id) throw new Error(`Missing workflow: ${workflowName}`);
        }
        return [readyz, status, snapshot];
      } catch (err) {
        if (attempt >= delays.length || !err.retryable) throw err;
        await bounded(new Promise(resolve => setTimeout(resolve, delays[attempt])));
      }
    }
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.legacyRetiredOverride && process.env.MDN_SCHEDULED_OBSERVE_ONLY !== '1') {
    console.error(`[evolve:retired] ${RETIREMENT_NOTICE}`);
    process.exit(2);
  }
  const runTag = makeRunTag();
  const runtimeDir = defaultRuntimeDir(runTag);
  const foundryClient = createReadOnlyFoundryClient();
  const evolveClient = createEvolveClient();

  const [readyz, aifdeStatus, preWorkflowSnapshot] = process.env.MDN_SCHEDULED_OBSERVE_ONLY === '1'
    ? await scheduledPreflight(evolveClient, foundryClient)
    : await Promise.all([
        evolveClient.readyz(),
        foundryClient.aifdeStatus(),
        foundryClient.listWorkflowsSnapshot(),
      ]);
  if (readyz?.status !== 'ready') {
    throw new Error(`:8787 /readyz not ready: ${JSON.stringify(readyz)}`);
  }
  if (!aifdeStatus?.healthy) {
    throw new Error(`:4780 /workbench/aifde/status not healthy: ${JSON.stringify(aifdeStatus)}`);
  }

  const phases = opts.phase === 'both' ? ['intake', 'outreach'] : [opts.phase];
  const results = {};
  for (const phase of phases) {
    results[phase] = await runPhaseEvolve({
      phase,
      foundryClient,
      evolveClient,
      preWorkflowSnapshot,
      runTag,
      runtimeDir,
      objective: opts.objective,
      maxRounds: opts.maxRounds,
      minQualityScore: opts.minQualityScore,
      maxTrainCases: opts.maxTrainCases,
      maxHoldoutCases: opts.maxHoldoutCases,
      seed: opts.seed,
    });
  }

  const finalReport = {
    runTag,
    runtimeDir,
    readyz: {
      status: readyz.status,
      sourceGitSha: readyz.sourceGitSha,
      migrationsApplied: readyz?.checks?.database?.migrations_applied ?? null,
    },
    foundryAifde: {
      healthy: aifdeStatus.healthy,
      mode: aifdeStatus.mode,
      providersCount: aifdeStatus.providersCount,
    },
    preWorkflowSnapshot,
    results,
  };

  assertNoSensitiveLeakage(finalReport, 'finalReport');
  if (opts.outputJson) {
    writeFileSync(opts.outputJson, JSON.stringify(finalReport, null, 2), 'utf8');
  }
  console.log(JSON.stringify(finalReport, null, 2));

  // Fail closed with non-zero exit code if ANY phase failed Gate 1 / Gate 4 readback (P1-3)
  const failedPhases = Object.entries(results)
    .filter(([, r]) => r?.readback?.verified !== true)
    .map(([phaseName, r]) => `${phaseName}: ${(r?.readback?.failures ?? ['unverified']).join('; ')}`);
  if (failedPhases.length > 0) {
    console.error(`[evolve] Readback verification FAILED:\n  - ${failedPhases.join('\n  - ')}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err?.stack || err?.message || err);
    process.exit(1);
  });
}

// The provider guard runs before version creation. Only its exact no-change
// receipt can explain a completed round with no candidate and no evaluation.
function isNoChangeReceipt(r) {
  const reason = 'synthesizer proposed no concrete change to any allowed mutation field';
  const rationale = r.mutation_summary_json?.rationale;
  return typeof rationale === 'string' && r.candidate_version_id === null && r.candidate_digest === null &&
    r.objective_delta_vs_baseline === null &&
    isDeepStrictEqual(r.mutation_summary_json, {
      synthesizer_kind: 'provider_llm', rejected: true, guard_error: reason, attempted_extra_fields: [], rationale,
    }) && r.selection_reason === 'rejected by mutation field guard: ' + reason &&
    r.constraints_passed === false && isDeepStrictEqual(r.constraint_violations_json, [reason]) &&
    isDeepStrictEqual(r.eval_run_ids_json, []) && isDeepStrictEqual(r.aggregate_metrics_json, {});
}

function validBehaviorRound(r, job, seen, previous) {
  const start = Date.parse(r.created_at), end = Date.parse(r.completed_at);
  return job.tenant_id && r.tenant_id === job.tenant_id && seen.has(r.parent_version_id) &&
    typeof r.created_at === 'string' && typeof r.completed_at === 'string' &&
    Date.parse(previous) <= start && start <= end && end <= Date.parse(job.completed_at) &&
    Number.isSafeInteger(r.tokens_used) && isDeepStrictEqual(r.hyperparams_json, {}) && r.compute_cost_usd === 0 &&
    ['candidate_bundle_digest', 'training_invocation_id', 'training_run_id', 'training_idempotency_key', 'model_artifact_id',
      'model_artifact_digest', 'holdout_invocation_id', 'holdout_metrics_json'].every(k => r[k] === null);
}

// Additional checks apply only to scheduled no-winner observations. This never verifies a proposal.
export async function scheduledReadback(client, expected, opts, verify = verifyEvolveJobReadback) {
  const job=await client.getEvolveJob(expected.id);
  const noWinner=job.status==='completed_no_better_candidate';
  // Reuse this independent GET across all checks so a different status cannot earn a waiver.
  const proof=await verify({...client,getEvolveJob:async()=>job},expected.id,{...opts,requireWinner:!noWinner});
  if(!noWinner)return proof;
  const invalid=reason=>({...proof,verified:false,failures:[...proof.failures,reason],scheduleOutcome:'incomplete'});
  const assert=(ok,why)=>{if(!ok)throw new Error(why)};
  try{
    assert(proof.verified===true&&proof.failures.length===0&&proof.unactivatedProof?.strictlyUnactivated===true&&
      proof.unactivatedProof.foundryWorkflowsUnchanged?.verified===true,'Independent workflow or release proof failed');
    assert(job.id===expected.id&&job.agent_id===expected.agent&&job.baseline_version_id===expected.baseline&&
      job.eval_suite_id===expected.train&&job.holdout_eval_suite_id===expected.hold&&expected.train!==expected.hold&&
      job.objective===expected.objective&&job.target_kind==='agent_behavior'&&job.completed_at&&
      job.current_round===job.max_rounds&&job.max_rounds===expected.rounds&&job.rounds.length===expected.rounds&&
      job.trials_per_candidate===expected.trials&&expected.trials===1&&expected.rounds>=1&&
      job.stop_reason==='completed '+expected.rounds+' round(s) with no candidate strictly beating baseline under constraints',
      'Job identity or completion mismatch');
    assert(['proposal_id','proposal','winning_candidate_digest','winning_eval_run_id','winning_version_id',
      'winning_holdout_eval_run_id','baseline_holdout_eval_run_id','active_binding_id','compute_release_id']
      .every(k=>job[k]===null),'Inconsistent proposal, holdout, or publication');
    const cfg=job.execution_config_json;
    assert(expected.provider==='deepseek'&&expected.model==='deepseek-chat'&&cfg.synthesizer_provider===expected.provider&&
      cfg.synthesizer_model===expected.model&&cfg.execution_mode==='live_replay'&&cfg.synthesizer_mode==='provider',
      'Unverified provider');
    const [runs,versions,holdRuns,trainCases,holdCases,proposals]=await Promise.all([
      client.listDatasetEvalRuns(expected.train),client.listAgentVersions(expected.agent),client.listDatasetEvalRuns(expected.hold),
      client.listEvalCases(expected.train),client.listEvalCases(expected.hold),client.listEvolveProposals()]);
    assert(holdRuns.length===0&&!proposals.some(p=>p.job_id===job.id||p.agent_id===expected.agent),'Holdout consumption or proposal exists');
    const same=(a,b)=>Array.isArray(a)&&a.length>0&&a.length===b.length&&new Set(a).size===a.length&&a.every(x=>x&&b.includes(x));
    assert(expected.separate===true&&same(trainCases.map(c=>c.id),expected.caseIds)&&same(holdCases.map(c=>c.id),expected.holdIds)&&
      !expected.caseIds.some(id=>expected.holdIds.includes(id)),'Dataset coverage mismatch');
    const used=new Set(),seen=new Set();
    const verifyRun=(version,ids,metrics)=>{
      const v=versions.find(v=>v.id===version);
      assert(v&&v.provider===expected.provider&&v.model===expected.model&&!seen.has(version),'Invalid candidate version');
      seen.add(version);
      assert(ids.length===1&&ids[0]===metrics.representative_eval_run_id&&metrics.trials===1&&
        metrics.case_count===expected.caseIds.length&&!used.has(ids[0]),'Incomplete or duplicate trial');
      used.add(ids[0]);
      const r=runs.find(r=>r.id===ids[0]),d=r?.details;
      assert(r&&r.agent_id===job.agent_id&&r.agent_version_id===version&&r.dataset_id===expected.train&&d.completed_at&&
        d.provider===v.provider&&d.model===v.model&&d.execution_mode==='live_replay'&&d.side_effects_executed===false&&
        d.blocked_cases===0&&d.case_count===expected.caseIds.length&&same(d.cases.map(c=>c.case_id),expected.caseIds),'Missing or mismatched evaluation');
      const successes=d.cases.filter(c=>c.passed===true).length;
      assert(d.passed_count===successes&&r.status===(successes===d.case_count?'passed':'failed')&&
        Math.abs(r.score-successes/d.case_count)<1e-7&&Math.abs(r.score-metrics.median_quality)<1e-7,'Missing quality evidence');
      let tokens=0;
      for(const c of d.cases){
        const f=c.details;
        assert(typeof c.passed==='boolean'&&f.execution_mode==='live_replay'&&f.provider===v.provider&&f.model===v.model&&
          f.blocked===false&&f.budget_exceeded===false&&f.cost_budget_exceeded===false&&f.side_effects_executed===false&&
          f.safety_passed===true&&Number.isInteger(f.usage.total_tokens)&&f.usage.total_tokens>0&&f.usage.completion_tokens>0,
          'Unverified case or side effect');
        tokens+=f.usage.total_tokens;
      }
      assert(tokens===metrics.total_tokens_across_trials&&Number.isFinite(metrics.median_cost_usd)&&metrics.median_cost_usd>0,'Token or cost mismatch');
    };
    assert(job.baseline_eval_run_ids_json[0]===job.baseline_eval_run_id,'Baseline identity');
    verifyRun(expected.baseline,job.baseline_eval_run_ids_json,job.baseline_aggregate_metrics_json);
    const rejected=r=>r.candidate_version_id===null||r.mutation_summary_json?.rejected===true;
    let noChangeRejectedRounds=0;
    for(const [i,r] of job.rounds.entries()){
      assert(r.round_state==='completed'&&r.job_id===job.id&&r.round_number===i+1&&r.selected_as_best===false&&
        r.tokens_used>0,'Incomplete round '+(i+1));
      assert(validBehaviorRound(r,job,seen,i?job.rounds[i-1].completed_at:job.created_at),
        'Unverified behavior round '+(i+1));
      if(rejected(r)){
        assert(isNoChangeReceipt(r),'Unverified rejection in round '+(i+1));
        noChangeRejectedRounds++;
        continue;
      }
      assert(/^sha256:[a-f0-9]{64}$/.test(r.candidate_digest)&&
        Number.isFinite(r.objective_delta_vs_baseline)&&Array.isArray(r.constraint_violations_json)&&
        r.constraints_passed===(r.constraint_violations_json.length===0)&&(!r.constraints_passed||r.objective_delta_vs_baseline<=0),
        'Candidate round '+(i+1)+' failed, incomplete, or contradicts no winner');
      verifyRun(r.candidate_version_id,r.eval_run_ids_json,r.aggregate_metrics_json);
    }
    assert(used.size===runs.length,'Unexpected extra evaluation');
    const ids=job.rounds.map(r=>r.id);
    assert(used.size===1+job.rounds.length-noChangeRejectedRounds&&ids.every(Boolean)&&new Set(ids).size===ids.length&&same(versions.map(v=>v.id),[...seen])&&
      versions.every(v=>v.agent_id===job.agent_id)&&
      job.delivery_mode==='behavior_config_only'&&isDeepStrictEqual(job.allowed_mutation_fields,['system_prompt'])&&
      ['winning_candidate_bundle_digest','winning_training_run_id','winning_model_artifact_id','winning_model_digest']
        .every(k=>job[k]===null),'Unverified candidate or unexpected artifact');
    const total=job.rounds.reduce((sum,r)=>sum+r.tokens_used,job.baseline_aggregate_metrics_json.total_tokens_across_trials);
    assert(Number.isSafeInteger(total)&&total===job.tokens_used&&total<=expected.maxTokenBudget&&
      job.max_token_budget===expected.maxTokenBudget&&job.rounds.every(r=>r.candidate_version_id===null||
        r.tokens_used>=r.aggregate_metrics_json.total_tokens_across_trials),'Round token or budget mismatch');
    return {...proof,scheduleOutcome:'completed_no_better_candidate',proposalVerified:false,holdoutEvaluated:false,
      evaluatedCandidateRounds:used.size-1,noChangeRejectedRounds,
      completedTrainRuns:used.size,completedTrainCases:used.size*expected.caseIds.length};
  }catch(e){
    return invalid(e.constructor===Error?e.message:'Missing independent evaluation evidence');
  }
}
