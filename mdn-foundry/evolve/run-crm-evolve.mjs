#!/usr/bin/env node
/**
 * @deprecated RETIRED / SUPERSEDED BY PALANTIR-ALIGNED AIP EVOLVE (Phase 1 Completion).
 *
 * This legacy shadow-agent CLI runner (`POST /api/evolve/jobs` against `:8787` shadow agents
 * with zero-tool `live_replay` on `deepseek-chat`) is RETIRED for Foundry workflow targets.
 *
 * Superseded by:
 *   1. Workflow-owned `proposal.llm` revisions in MDN Foundry (`runConfigured` + `ModelEgress`),
 *      migrated via `mdn-foundry/scripts/migrate-workflow-llm.mjs` (`--dry-run` default).
 *   2. Production-faithful Foundry Scenario trials (`trial_workflow_step`) executing real
 *      workflow steps, tools, and validators on `deepseek-flash`.
 *   3. Foundry Workbench AIP Evolve (`apps/ontology-workbench/aip-evolve.js`) launching MDN
 *      Agents AI FDE (`mode=evolve`) with four-eyes `workflow_revision` approval & apply.
 *
 * Direct CLI execution fails closed (exit 2) unless `--legacy-retired-override` is passed.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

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
  'mdn-foundry/evolve/run-crm-evolve.mjs is RETIRED for Foundry workflow targets and superseded by Palantir-aligned AIP Evolve (workflow-owned proposal.llm + Foundry trial_workflow_step + Workbench AIP Evolve). Use mdn-foundry/scripts/migrate-workflow-llm.mjs for Phase 1 migration, or pass --legacy-retired-override only for historical diagnostics.';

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
  const readback = await verifyEvolveJobReadback(evolveClient, job.id, {
    requireWinner: true,
    rubricKind: phase,
    trainRubricMeta: datasetBundle.trainRubricMeta,
    holdoutRubricMeta: datasetBundle.holdoutRubricMeta,
    expectedWorkflowSnapshot: preWorkflowSnapshot,
    foundryClient,
  });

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

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.legacyRetiredOverride) {
    console.error(`[evolve:retired] ${RETIREMENT_NOTICE}`);
    process.exit(2);
  }
  const runTag = makeRunTag();
  const runtimeDir = defaultRuntimeDir(runTag);
  const foundryClient = createReadOnlyFoundryClient();
  const evolveClient = createEvolveClient();

  const [readyz, aifdeStatus, preWorkflowSnapshot] = await Promise.all([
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
