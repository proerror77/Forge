#!/usr/bin/env node
/**
 * Independent Readback Verification Script for Live :8787 CRM Agents Evolve Jobs.
 *
 * Independently queries:
 *   - GET /api/evolve/jobs/{id}
 *   - GET /api/agents
 *   - GET /api/agents/{agentId}/versions
 *   - GET /api/agents/{agentId}/releases
 *   - GET /api/eval/evolve-proposals
 *   - GET /api/eval/datasets/{evalSuiteId}/runs & /{holdoutSuiteId}/runs
 *   - (optional / --check-foundry) :4780 workflow revisions & goal SHA-256 hashes
 *     compared non-tautologically against pinned production baselines or an explicit
 *     `--expected-workflow-snapshot <path>` artifact.
 *
 * Fails closed on:
 *   - Non-terminal or failed job statuses (`queued`, `running`, `failed`, `cancelled`, `budget_exhausted`)
 *   - Missing winner / unverified proposal when `requireWinner=true` (default)
 *   - Mock provider or non-live_replay execution
 *   - Missing / identical holdout suite or failed holdout verification
 *   - ANY Gate 4 activation/cutover violation on :8787 or :4780
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { createEvolveClient } from './evolve-client.mjs';
import { createReadOnlyFoundryClient } from './dataset-builder.mjs';
import {
  evaluateRunCaseOutputs,
  validateIntakeConsultation,
  validateOutreachFollowUp,
} from './rubrics.mjs';

export const ALLOWED_TERMINAL_JOB_STATUSES = new Set([
  'completed_winner',
  'completed_no_better_candidate',
]);

/**
 * Pinned production :4780 workflow baselines for non-tautological Gate 4 immutability verification.
 */
export const PINNED_PRODUCTION_WORKFLOWS = Object.freeze({
  AipCommunicationIntakeConsultationWorkflow: Object.freeze({
    id: 'e889649c-8572-4021-96db-2b79414e4d20',
    revision: 3,
    goalSha256: 'sha256:0be35665d0de694f42113f3a8a8c503880ea8ab68da3af73f49e74bb36d45422',
  }),
  OutreachFollowUpProposalWorkflow: Object.freeze({
    id: '9cd15574-3064-4736-b228-dabd0619bbef',
    revision: 8,
    goalSha256: 'sha256:33254d9ac482f233475849f84abb826604e47de722112fd5f2454479c9476238',
  }),
});

function pctDelta(baseline, candidate) {
  if (
    typeof baseline !== 'number' ||
    typeof candidate !== 'number' ||
    !Number.isFinite(baseline) ||
    !Number.isFinite(candidate)
  ) {
    return null;
  }
  if (Math.abs(baseline) < 1e-12) return null;
  return Number((((candidate - baseline) / baseline) * 100).toFixed(2));
}

function summarizeMetrics(m) {
  if (!m || typeof m !== 'object') return null;
  return {
    medianQuality: m.median_quality ?? null,
    minSafety: m.min_safety ?? null,
    medianCostUsd: m.median_cost_usd ?? null,
    medianLatencyMs: m.median_latency_ms ?? null,
    medianTokens: m.median_tokens ?? null,
    caseCount: m.case_count ?? null,
    passedCount: m.passed_count ?? null,
  };
}

/**
 * Independently verify an Evolve job from live :8787 readback.
 */
export async function verifyEvolveJobReadback(
  evolveClient,
  jobId,
  {
    requireWinner = true,
    rubricKind = null, // 'intake' | 'outreach' | null
    trainRubricMeta = null,
    holdoutRubricMeta = null,
    expectedWorkflowSnapshot = null,
    foundryClient = null,
  } = {},
) {
  const failures = [];
  const job = await evolveClient.getEvolveJob(jobId);
  const [agents, versions, releases, proposals, primaryRuns, holdoutRuns] = await Promise.all([
    evolveClient.listAgents(),
    evolveClient.listAgentVersions(job.agent_id),
    evolveClient.listAgentReleases(job.agent_id),
    evolveClient.listEvolveProposals(),
    evolveClient.listDatasetEvalRuns(job.eval_suite_id),
    job.holdout_eval_suite_id
      ? evolveClient.listDatasetEvalRuns(job.holdout_eval_suite_id)
      : Promise.resolve([]),
  ]);

  const agent = (agents ?? []).find((a) => a.id === job.agent_id) ?? null;
  const baselineVersion = (versions ?? []).find((v) => v.id === job.baseline_version_id) ?? null;
  const winningVersion = job.winning_version_id
    ? (versions ?? []).find((v) => v.id === job.winning_version_id) ?? null
    : null;
  const proposal =
    job.proposal ??
    (job.proposal_id ? (proposals ?? []).find((p) => p.id === job.proposal_id) ?? null : null);

  // 0. Fail closed on non-terminal / unsuccessful job statuses (P1-3)
  if (!ALLOWED_TERMINAL_JOB_STATUSES.has(job.status)) {
    failures.push(
      `job status '${String(job.status)}' is not a completed terminal status (expected completed_winner or completed_no_better_candidate)`,
    );
  } else if (requireWinner && job.status !== 'completed_winner') {
    failures.push(
      `expected job status 'completed_winner' for verified candidate proposal, got '${String(job.status)}'`,
    );
  }

  // 1. Real provider execution check (NOT mock)
  const execCfg = job.execution_config_json ?? {};
  const executionMode = execCfg.execution_mode ?? null;
  const synthesizerMode = execCfg.synthesizer_mode ?? null;
  const providerName = baselineVersion?.provider ?? agent?.provider ?? null;
  const modelName = winningVersion?.model ?? baselineVersion?.model ?? agent?.model ?? null;

  if (executionMode !== 'live_replay') {
    failures.push(`execution_mode must be 'live_replay', got '${String(executionMode)}'`);
  }
  if (!providerName || /mock/i.test(providerName)) {
    failures.push(`real non-mock provider required, got '${String(providerName)}'`);
  }
  if (synthesizerMode !== 'provider') {
    failures.push(`synthesizer_mode expected 'provider', got '${String(synthesizerMode)}'`);
  }

  const primaryRunMap = new Map((primaryRuns ?? []).map((r) => [r.id, r]));
  const holdoutRunMap = new Map((holdoutRuns ?? []).map((r) => [r.id, r]));
  const baselinePrimaryRun = job.baseline_eval_run_id
    ? primaryRunMap.get(job.baseline_eval_run_id) ?? null
    : null;
  const winningPrimaryRun = job.winning_eval_run_id
    ? primaryRunMap.get(job.winning_eval_run_id) ?? null
    : null;
  const baselineHoldoutRun = job.baseline_holdout_eval_run_id
    ? holdoutRunMap.get(job.baseline_holdout_eval_run_id) ?? null
    : null;
  const winningHoldoutRun = job.winning_holdout_eval_run_id
    ? holdoutRunMap.get(job.winning_holdout_eval_run_id) ?? null
    : null;

  const sampleRun = winningPrimaryRun ?? baselinePrimaryRun;
  const sampleRunCases = sampleRun?.details?.cases ?? sampleRun?.details?.results ?? [];
  const observedRunProvider =
    sampleRun?.details?.provider ?? sampleRunCases?.[0]?.details?.provider ?? null;
  if (observedRunProvider && /mock/i.test(String(observedRunProvider))) {
    failures.push(`eval run recorded mock provider '${observedRunProvider}'`);
  }

  // 2. Locked holdout separation & winner/proposal integrity
  if (!job.holdout_eval_suite_id) {
    failures.push('holdout_eval_suite_id is null (locked holdout is mandatory)');
  } else if (job.holdout_eval_suite_id === job.eval_suite_id) {
    failures.push('holdout_eval_suite_id must be distinct from primary eval_suite_id');
  }

  const holdoutVerification = proposal?.verification_report?.holdout_verification ?? null;
  if (job.status === 'completed_winner') {
    if (!proposal || proposal.status !== 'verified') {
      failures.push(
        `completed_winner job missing verified proposal (proposal=${proposal?.id ?? 'null'}, status=${proposal?.status ?? 'null'})`,
      );
    }
    if (!winningVersion) {
      failures.push(`completed_winner winning_version_id '${String(job.winning_version_id)}' not found`);
    }
    if (!holdoutVerification || holdoutVerification.passed !== true) {
      failures.push('completed_winner job missing passed holdout_verification in proposal');
    }
    if (!job.winning_candidate_digest || !job.winning_candidate_digest.startsWith('sha256:')) {
      failures.push('winning_candidate_digest missing or not canonical sha256:*');
    }
    const propDigest = proposal?.verification_report?.winning_candidate_digest ?? null;
    if (propDigest !== job.winning_candidate_digest) {
      failures.push(
        `candidate_digest mismatch between job (${job.winning_candidate_digest}) and proposal (${propDigest})`,
      );
    }
  }

  // 3. GATE 4 HARD PROOF: candidate proposal & agent remain strictly UNACTIVATED
  const activeOrPendingReleases = (releases ?? []).filter((r) =>
    ['active', 'promoted', 'approved', 'pending_approval', 'rolling_out'].includes(
      String(r?.status ?? '').toLowerCase(),
    ),
  );
  const agentReleaseState = agent?.release_state ?? null;
  const agentPromptUnchangedFromBaseline = Boolean(
    agent && baselineVersion && agent.system_prompt === baselineVersion.system_prompt,
  );
  const proposalReleaseRequestId = proposal?.release_request_id ?? null;
  const proposalPolicyRevisionId = proposal?.policy_revision_id ?? null;

  if (!agent) {
    failures.push(`target agent ${job.agent_id} not found during readback`);
  } else {
    if (agentReleaseState !== 'draft') {
      failures.push(
        `Gate 4 violation: agent release_state is '${agentReleaseState}', expected 'draft'`,
      );
    }
    if (!agentPromptUnchangedFromBaseline) {
      failures.push(
        'Gate 4 violation: live agent.system_prompt no longer matches baseline v1 prompt',
      );
    }
  }
  if ((releases ?? []).length > 0 || activeOrPendingReleases.length > 0) {
    failures.push(
      `Gate 4 violation: expected 0 AgentRelease records for Evolve target, found ${(releases ?? []).length}`,
    );
  }
  if (proposalReleaseRequestId !== null) {
    failures.push(
      `Gate 4 violation: proposal.release_request_id must be null, found ${proposalReleaseRequestId}`,
    );
  }
  if (proposalPolicyRevisionId !== null) {
    failures.push(
      `Gate 4 violation: proposal.policy_revision_id must be null, found ${proposalPolicyRevisionId}`,
    );
  }

  // 4. Non-tautological :4780 workflow immutability verification (P1-3)
  let foundryWorkflowsUnchanged = null;
  if (foundryClient || expectedWorkflowSnapshot) {
    if (!foundryClient) {
      failures.push('Gate 4 verification error: expectedWorkflowSnapshot provided without foundryClient');
    } else {
      const baselineSnapshot = expectedWorkflowSnapshot ?? PINNED_PRODUCTION_WORKFLOWS;
      const expectedKeys = Object.keys(baselineSnapshot);
      if (expectedKeys.length === 0) {
        failures.push('Gate 4 verification error: expectedWorkflowSnapshot is empty');
      }
      const currentSnapshot = await foundryClient.listWorkflowsSnapshot();
      const diffs = [];
      for (const wfName of expectedKeys) {
        const expected = baselineSnapshot[wfName];
        const actual = currentSnapshot[wfName];
        if (!actual) {
          diffs.push(`${wfName}: missing on live :4780`);
        } else if (
          (expected.id && actual.id !== expected.id) ||
          actual.revision !== expected.revision ||
          actual.goalSha256 !== expected.goalSha256
        ) {
          diffs.push(
            `${wfName}: drifted (id ${expected.id}->${actual.id}, rev ${expected.revision}->${actual.revision}, sha ${expected.goalSha256}->${actual.goalSha256})`,
          );
        }
      }
      foundryWorkflowsUnchanged = {
        verified: diffs.length === 0 && expectedKeys.length > 0,
        baselineSource: expectedWorkflowSnapshot ? 'explicit_snapshot' : 'pinned_production_baseline',
        diffs,
        snapshot: currentSnapshot,
      };
      if (diffs.length > 0) {
        failures.push(`Gate 4 violation: :4780 production workflows mutated: ${diffs.join('; ')}`);
      }
    }
  }

  // 5. Compute aggregate metrics & deltas (train + holdout)
  const baselineTrain = summarizeMetrics(job.baseline_aggregate_metrics_json);
  const winningRound = (job.rounds ?? []).find((r) => r.selected_as_best) ?? null;
  const winnerTrain = summarizeMetrics(
    proposal?.verification_report?.winning_metrics ?? winningRound?.aggregate_metrics_json ?? null,
  );
  const baselineHoldout = summarizeMetrics(holdoutVerification?.baseline_metrics ?? null);
  const winnerHoldout = summarizeMetrics(holdoutVerification?.candidate_metrics ?? null);

  const deltas = {
    train:
      baselineTrain && winnerTrain
        ? {
            qualityDelta: Number(
              (winnerTrain.medianQuality - baselineTrain.medianQuality).toFixed(4),
            ),
            costDeltaPct: pctDelta(baselineTrain.medianCostUsd, winnerTrain.medianCostUsd),
            latencyDeltaPct: pctDelta(baselineTrain.medianLatencyMs, winnerTrain.medianLatencyMs),
            tokensDeltaPct: pctDelta(baselineTrain.medianTokens, winnerTrain.medianTokens),
          }
        : null,
    holdout:
      baselineHoldout && winnerHoldout
        ? {
            qualityDelta: Number(
              (winnerHoldout.medianQuality - baselineHoldout.medianQuality).toFixed(4),
            ),
            costDeltaPct: pctDelta(baselineHoldout.medianCostUsd, winnerHoldout.medianCostUsd),
            latencyDeltaPct: pctDelta(
              baselineHoldout.medianLatencyMs,
              winnerHoldout.medianLatencyMs,
            ),
            tokensDeltaPct: pctDelta(baselineHoldout.medianTokens, winnerHoldout.medianTokens),
          }
        : null,
  };

  // 6. Optional deep local deterministic rubric verification across persisted LLM outputs
  let deepRubricAudit = null;
  if (rubricKind && (trainRubricMeta || holdoutRubricMeta)) {
    const validatorFn =
      rubricKind === 'intake' ? validateIntakeConsultation : validateOutreachFollowUp;
    const trainMetaByTag = new Map((trainRubricMeta ?? []).map((m) => [m.tag, m]));
    const holdoutMetaByTag = new Map((holdoutRubricMeta ?? []).map((m) => [m.tag, m]));

    const [primaryCases, holdoutCases] = await Promise.all([
      evolveClient.listEvalCases(job.eval_suite_id),
      job.holdout_eval_suite_id
        ? evolveClient.listEvalCases(job.holdout_eval_suite_id)
        : Promise.resolve([]),
    ]);
    const primaryTagByCaseId = new Map(
      (primaryCases ?? []).map((c) => [c.id, c?.input?.tag ?? null]),
    );
    const holdoutTagByCaseId = new Map(
      (holdoutCases ?? []).map((c) => [c.id, c?.input?.tag ?? null]),
    );

    const attachTags = (run, tagMap) =>
      (run?.details?.cases ?? run?.details?.results ?? []).map((r) => ({
        ...r,
        tag: tagMap.get(r.case_id) ?? null,
      }));

    deepRubricAudit = {
      baselineTrain: baselinePrimaryRun
        ? evaluateRunCaseOutputs(
            attachTags(baselinePrimaryRun, primaryTagByCaseId),
            trainMetaByTag,
            validatorFn,
          )
        : null,
      winnerTrain: winningPrimaryRun
        ? evaluateRunCaseOutputs(
            attachTags(winningPrimaryRun, primaryTagByCaseId),
            trainMetaByTag,
            validatorFn,
          )
        : null,
      baselineHoldout: baselineHoldoutRun
        ? evaluateRunCaseOutputs(
            attachTags(baselineHoldoutRun, holdoutTagByCaseId),
            holdoutMetaByTag,
            validatorFn,
          )
        : null,
      winnerHoldout: winningHoldoutRun
        ? evaluateRunCaseOutputs(
            attachTags(winningHoldoutRun, holdoutTagByCaseId),
            holdoutMetaByTag,
            validatorFn,
          )
        : null,
    };
  }

  return {
    verified: failures.length === 0,
    failures,
    jobId: job.id,
    agentId: job.agent_id,
    agentName: agent?.name ?? null,
    status: job.status,
    objective: job.objective,
    executionMode,
    synthesizerMode,
    provider: providerName,
    model: modelName,
    observedRunProvider,
    roundsExecuted: (job.rounds ?? []).length,
    maxRounds: job.max_rounds,
    totalTokensUsed: job.tokens_used,
    evalSuiteId: job.eval_suite_id,
    holdoutEvalSuiteId: job.holdout_eval_suite_id,
    baselineVersionId: job.baseline_version_id,
    winningVersionId: job.winning_version_id,
    winningCandidateDigest: job.winning_candidate_digest,
    proposalId: job.proposal_id,
    proposalStatus: proposal?.status ?? null,
    stopReason: job.stop_reason,
    baselinePromptChars: baselineVersion?.system_prompt?.length ?? null,
    winningPromptChars: winningVersion?.system_prompt?.length ?? null,
    rounds: (job.rounds ?? []).map((r) => ({
      roundNumber: r.round_number,
      candidateVersionId: r.candidate_version_id,
      candidateDigest: r.candidate_digest,
      constraintsPassed: r.constraints_passed,
      constraintViolations: r.constraint_violations_json ?? [],
      objectiveDeltaVsBaseline: r.objective_delta_vs_baseline,
      selectedAsBest: r.selected_as_best,
      selectionReason: r.selection_reason,
      tokensUsed: r.tokens_used,
      metrics: summarizeMetrics(r.aggregate_metrics_json),
    })),
    metrics: {
      baselineTrain,
      winnerTrain,
      baselineHoldout,
      winnerHoldout,
    },
    deltas,
    holdoutVerdict: holdoutVerification
      ? {
          passed: holdoutVerification.passed,
          violations: holdoutVerification.violations ?? [],
          objectiveDeltaVsBaseline: holdoutVerification.objective_delta_vs_baseline ?? null,
          baselineHoldoutEvalRunId: holdoutVerification.baseline_holdout_eval_run_id ?? null,
          candidateHoldoutEvalRunId: holdoutVerification.candidate_holdout_eval_run_id ?? null,
        }
      : null,
    unactivatedProof: {
      strictlyUnactivated:
        agentReleaseState === 'draft' &&
        (releases ?? []).length === 0 &&
        agentPromptUnchangedFromBaseline &&
        proposalReleaseRequestId === null &&
        proposalPolicyRevisionId === null &&
        (foundryWorkflowsUnchanged === null || foundryWorkflowsUnchanged.verified === true),
      agentReleaseState,
      agentReleaseCount: (releases ?? []).length,
      agentPromptUnchangedFromBaseline,
      proposalReleaseRequestId,
      proposalPolicyRevisionId,
      foundryWorkflowsUnchanged,
    },
    deepRubricAudit,
  };
}

export function loadExpectedWorkflowSnapshotFile(filePath) {
  const raw = JSON.parse(readFileSync(filePath, 'utf8'));
  const snapshot = raw?.preWorkflowSnapshot ?? raw;
  if (!snapshot || typeof snapshot !== 'object' || Object.keys(snapshot).length === 0) {
    throw new Error(`Invalid or empty workflow snapshot file: ${filePath}`);
  }
  return snapshot;
}

async function main() {
  const args = process.argv.slice(2);
  let jobId = null;
  let checkFoundry = false;
  let expectedSnapshotPath = null;
  let allowNoWinner = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--job-id' && args[i + 1]) {
      jobId = args[i + 1];
      i += 1;
    } else if (args[i] === '--check-foundry') {
      checkFoundry = true;
    } else if (args[i] === '--expected-workflow-snapshot' && args[i + 1]) {
      expectedSnapshotPath = args[i + 1];
      checkFoundry = true;
      i += 1;
    } else if (args[i] === '--allow-no-winner') {
      allowNoWinner = true;
    }
  }
  if (!jobId) {
    console.error(
      'Usage: node mdn-foundry/evolve/verify-readback.mjs --job-id <uuid> [--check-foundry] [--expected-workflow-snapshot <path>] [--allow-no-winner]',
    );
    process.exit(2);
  }
  const evolveClient = createEvolveClient();
  let foundryClient = null;
  let expectedSnapshot = null;
  if (checkFoundry) {
    foundryClient = createReadOnlyFoundryClient();
    expectedSnapshot = expectedSnapshotPath
      ? loadExpectedWorkflowSnapshotFile(expectedSnapshotPath)
      : null;
  }
  const report = await verifyEvolveJobReadback(evolveClient, jobId, {
    requireWinner: !allowNoWinner,
    expectedWorkflowSnapshot: expectedSnapshot,
    foundryClient,
  });
  console.log(JSON.stringify(report, null, 2));
  if (!report.verified) {
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
