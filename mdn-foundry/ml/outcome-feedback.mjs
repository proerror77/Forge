#!/usr/bin/env node
/**
 * Real Downstream Outcome Reconciler, Error-Analysis & Candidate Retraining CLI.
 *
 * Subcommands:
 *   - `sync-outcomes`: Reconciles scored CommunicationIntake / Opportunity / OutreachThread
 *     real transitions into Foundry `POST /ontology/services/record_compute_outcome`
 *     (covering MergeCommunicationIntakeConsultation, DismissCommunicationIntake,
 *     SubmitCrmSalesSignal, OutreachThread replied/closed, and AdvanceOpportunityStage).
 *   - `analyze-and-retrain`: Pulls persisted outcomes via `list_compute_outcomes` + fresh
 *     read-only real dataset snapshot, computes anonymized error/calibration slices, and
 *     builds a new candidate immutable SHA-256 artifact with baseline-vs-candidate diff.
 */
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_GATEWAY_URL,
  followObjectLinks,
  INTAKE_MODEL_NAME,
  mapWithConcurrency,
  OPPORTUNITY_MODEL_NAME,
  postGatewayJson,
  queryAllObjects,
  readJsonFile,
  resolveGatewayToken,
  resolveMlArtifactsDir,
  UUID_RE,
  writeJsonAtomic,
} from './common.mjs';
import { exportRealMdnDataset } from './export-real-dataset.mjs';
import { computeEce, evaluateBinaryClassifier } from './linear-model.mjs';
import { runDualTrackTraining } from './train-scorers.mjs';

function buildErrorMetrics(predictedProb, actualValue) {
  const y = Number(actualValue);
  if (!Number.isFinite(y)) return {};
  if (predictedProb === null || predictedProb === undefined || !Number.isFinite(Number(predictedProb))) {
    return { actualLabel: y };
  }
  const p = Math.max(0, Math.min(1, Number(predictedProb)));
  return {
    predictedProbability: Number(p.toFixed(6)),
    actualLabel: y,
    absError: Number(Math.abs(p - y).toFixed(6)),
    brierError: Number(((p - y) ** 2).toFixed(6)),
  };
}

function parseIsoMs(val) {
  if (typeof val !== 'string' || !val.trim()) return null;
  const ms = Date.parse(val);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Find the latest state-log transition timestamp matching `expectedNewState` that occurred
 * strictly at or after `scoredAtMs`. Returns `{ verified, observedAt }`.
 *
 * When state logs are provided for an object, ONLY an actual transition log at `>= scoredAtMs`
 * passes (pre-scoring transitions are rejected even if `Record*PriorityScore` touched `updatedAt`).
 * When no state logs exist for the transition (e.g. declarative `MergeCommunicationIntakeConsultation`),
 * requires `fallbackUpdatedAt` strictly `> scoredAtMs`.
 */
function resolvePostScoringTransitionTime({
  scoredAtMs,
  logs,
  expectedNewState,
  fallbackUpdatedAt,
}) {
  if (scoredAtMs === null) return { verified: false, observedAt: null };
  if (Array.isArray(logs) && logs.length > 0) {
    let latestMatchingMs = null;
    let latestMatchingIso = null;
    for (const log of logs) {
      const lp = log.properties || log;
      if (expectedNewState && lp.newState !== expectedNewState) continue;
      const ts = lp.timestamp || lp.recordedAt || null;
      const ms = parseIsoMs(ts);
      if (ms !== null && ms >= scoredAtMs && (latestMatchingMs === null || ms > latestMatchingMs)) {
        latestMatchingMs = ms;
        latestMatchingIso = new Date(ms).toISOString();
      }
    }
    return latestMatchingMs !== null
      ? { verified: true, observedAt: latestMatchingIso }
      : { verified: false, observedAt: null };
  }
  const fbMs = parseIsoMs(fallbackUpdatedAt);
  if (fbMs !== null && fbMs > scoredAtMs) {
    return { verified: true, observedAt: new Date(fbMs).toISOString() };
  }
  return { verified: false, observedAt: null };
}

/**
 * Pure derivation of `record_compute_outcome` candidate payloads from MDNCompany objects.
 * Enforces:
 *   1. Strict post-scoring causality: ignores states that already existed before `mlScoredAt`.
 *   2. Explicit terminal dispositions only: skips `keep_decision_pending`.
 *   3. Exact per-invocation/outcome deduplication.
 */
export function derivePendingOutcomePayloads({
  intakes = [],
  opportunities = [],
  outreachThreadsByOppId = new Map(),
  intakeTriageLogsById = new Map(),
  opportunityStageLogsById = new Map(),
  outreachThreadLogsById = new Map(),
  existingOutcomes = [],
}) {
  const existingKeys = new Set(
    existingOutcomes.map(o => `${o.invocationId}|${o.outcomeLabel || ''}|${o.linkedObjectId || ''}`),
  );
  const existingDismissedKeys = new Set(
    existingOutcomes
      .filter(o => ['consultation_dismissed', 'dismissed_no_action', 'dismissed_private_only'].includes(o.outcomeLabel))
      .map(o => `${o.invocationId}|${o.linkedObjectId || ''}`),
  );
  const candidates = [];

  for (const row of intakes) {
    const p = row.properties || row;
    const id = row.ref?.id || row.id;
    const invocationId = p.lastMlComputeInvocationId;
    if (!invocationId || !UUID_RE.test(invocationId)) continue;
    const scoredAtMs = parseIsoMs(p.mlScoredAt);
    if (scoredAtMs === null) continue;

    const logs = intakeTriageLogsById.get(id) || [];
    let derived = null;

    if (p.aipConsultationStatus === 'dismissed') {
      if (existingDismissedKeys.has(`${invocationId}|${id}`)) continue;
      const check = resolvePostScoringTransitionTime({
        scoredAtMs,
        logs,
        expectedNewState: 'archived_noise',
        fallbackUpdatedAt: p.updatedAt,
      });
      if (!check.verified) continue;
      derived = {
        actualValue: 0,
        outcomeLabel: 'consultation_dismissed',
        sourceTransition: 'DismissCommunicationIntake',
        observedAt: check.observedAt,
      };
    } else if (p.aipConsultationStatus === 'approved') {
      // Only map explicit terminal consultation dispositions; NEVER label `keep_decision_pending` as sales positive!
      const disp = p.aipRecommendedDisposition;
      if (disp !== 'archive_noise' && disp !== 'submit_sales_signal') continue;
      const fbMs = parseIsoMs(p.updatedAt);
      if (fbMs === null || fbMs <= scoredAtMs) continue;
      derived = {
        actualValue: disp === 'archive_noise' ? 0 : 1,
        outcomeLabel: `consultation_merged_${disp}`,
        sourceTransition: 'MergeCommunicationIntakeConsultation',
        observedAt: new Date(fbMs).toISOString(),
      };
    } else if (p.triageState === 'signal_submitted') {
      const check = resolvePostScoringTransitionTime({
        scoredAtMs,
        logs,
        expectedNewState: 'signal_submitted',
        fallbackUpdatedAt: p.updatedAt,
      });
      if (!check.verified) continue;
      derived = {
        actualValue: 1,
        outcomeLabel: 'sales_signal_submitted',
        sourceTransition: 'SubmitCrmSalesSignal',
        observedAt: check.observedAt,
      };
    }

    if (!derived) continue;
    const key = `${invocationId}|${derived.outcomeLabel}|${id}`;
    if (existingKeys.has(key)) continue;
    existingKeys.add(key);

    candidates.push({
      invocationId,
      actualValue: derived.actualValue,
      outcomeLabel: derived.outcomeLabel,
      errorMetrics: buildErrorMetrics(p.mlCalibratedProbability, derived.actualValue),
      observedAt: derived.observedAt,
      linkedObjectType: 'CommunicationIntake',
      linkedObjectId: id,
      metadata: {
        sourceTransition: derived.sourceTransition,
        channel: p.channel ?? null,
        relationshipClass: p.relationshipClass ?? null,
        priorPriorityScore: p.mlPriorityScore ?? null,
      },
    });
  }

  for (const row of opportunities) {
    const p = row.properties || row;
    const id = row.ref?.id || row.id;
    const invocationId = p.lastMlComputeInvocationId;
    if (!invocationId || !UUID_RE.test(invocationId)) continue;
    const scoredAtMs = parseIsoMs(p.mlScoredAt);
    if (scoredAtMs === null) continue;

    // 1. Opportunity stage advancement outcomes (strictly post-scoring)
    if (['qualified', 'proposal', 'negotiation', 'won', 'lost'].includes(p.stage)) {
      const stageLogs = opportunityStageLogsById.get(id) || [];
      const check = resolvePostScoringTransitionTime({
        scoredAtMs,
        logs: stageLogs,
        expectedNewState: p.stage,
        fallbackUpdatedAt: p.updatedAt,
      });
      if (check.verified) {
        const actualValue = p.stage === 'lost' ? 0 : 1;
        const outcomeLabel = `opportunity_stage_${p.stage}`;
        const key = `${invocationId}|${outcomeLabel}|${id}`;
        if (!existingKeys.has(key)) {
          existingKeys.add(key);
          candidates.push({
            invocationId,
            actualValue,
            outcomeLabel,
            errorMetrics: buildErrorMetrics(p.mlEngagementProb, actualValue),
            observedAt: check.observedAt,
            linkedObjectType: 'Opportunity',
            linkedObjectId: id,
            metadata: {
              sourceTransition: 'AdvanceOpportunityStage',
              stage: p.stage,
              commercialSegment: p.mlCommercialSegment ?? null,
              priorPriorityScore: p.mlPriorityScore ?? null,
            },
          });
        }
      }
    }

    // 2. OutreachThread replied/closed outcomes linked to scored Opportunity (strictly post-scoring)
    const linkedThreads = outreachThreadsByOppId.get(id) || [];
    for (const th of linkedThreads) {
      const tp = th.properties || th;
      const thId = th.ref?.id || th.id;
      if (tp.replyState !== 'replied' && tp.replyState !== 'closed') continue;
      const thLogs = outreachThreadLogsById.get(thId) || [];
      const check = resolvePostScoringTransitionTime({
        scoredAtMs,
        logs: thLogs,
        expectedNewState: tp.replyState,
        fallbackUpdatedAt: tp.updatedAt,
      });
      if (!check.verified) continue;
      const actualValue = tp.replyState === 'replied' ? 1 : 0;
      const outcomeLabel = tp.replyState === 'replied' ? 'outreach_replied' : 'outreach_closed';
      const key = `${invocationId}|${outcomeLabel}|${id}`;
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);
      candidates.push({
        invocationId,
        actualValue,
        outcomeLabel,
        errorMetrics: buildErrorMetrics(p.mlEngagementProb, actualValue),
        observedAt: check.observedAt,
        linkedObjectType: 'Opportunity',
        linkedObjectId: id,
        metadata: {
          sourceTransition: 'OutreachThreadReplyTransition',
          outreachThreadId: thId,
          replyState: tp.replyState,
          channel: tp.channel ?? null,
          commercialSegment: p.mlCommercialSegment ?? null,
        },
      });
    }
  }

  return candidates;
}

/**
 * Paginate through ALL persisted outcomes via `untilObservedAt` sliding windowing
 * (never silently truncates at Foundry's 500-row single-page maximum).
 */
export async function listAllComputeOutcomes(gatewayUrl, { token, fetcher = fetch, pageSize = 500, maxPages = 50 } = {}) {
  const seenIds = new Set();
  const all = [];
  let untilObservedAt;
  for (let page = 0; page < maxPages; page += 1) {
    const body = { limit: pageSize, ...(untilObservedAt ? { untilObservedAt } : {}) };
    const res = await postGatewayJson(gatewayUrl, '/ontology/services/list_compute_outcomes', body, { token, fetcher });
    const items = Array.isArray(res.items) ? res.items : [];
    let added = 0;
    let oldestMs = null;
    for (const item of items) {
      if (item.id && seenIds.has(item.id)) continue;
      if (item.id) seenIds.add(item.id);
      all.push(item);
      added += 1;
      const ms = parseIsoMs(item.observedAt);
      if (ms !== null && (oldestMs === null || ms < oldestMs)) oldestMs = ms;
    }
    if (items.length < pageSize || added === 0 || oldestMs === null) break;
    // Step back by 1ms to avoid infinite loop on ties while still capturing the next window cleanly
    untilObservedAt = new Date(oldestMs).toISOString();
    if (items.every(it => parseIsoMs(it.observedAt) === oldestMs)) {
      untilObservedAt = new Date(oldestMs - 1).toISOString();
    }
  }
  return all;
}

export async function syncDownstreamOutcomes({
  gatewayUrl = process.env.MDN_COMPANY_URL || DEFAULT_GATEWAY_URL,
  token,
  tokenAlias = 'operator',
  dryRun = false,
  concurrency = 8,
  fetcher = fetch,
} = {}) {
  const authToken = resolveGatewayToken({ token, tokenAlias });
  if (!authToken) throw new Error('Missing Foundry gateway token');
  const opts = { token: authToken, fetcher };

  const [intakes, opportunities] = await Promise.all([
    queryAllObjects(gatewayUrl, 'CommunicationIntake', opts),
    queryAllObjects(gatewayUrl, 'Opportunity', opts),
  ]);

  const scoredIntakes = intakes.filter(
    i => i.properties?.lastMlComputeInvocationId && UUID_RE.test(i.properties.lastMlComputeInvocationId),
  );
  const scoredOpps = opportunities.filter(
    o => o.properties?.lastMlComputeInvocationId && UUID_RE.test(o.properties.lastMlComputeInvocationId),
  );

  // Per-invocation targeted outcome dedupe (immune to >500 global outcome cap!)
  const uniqueInvocationIds = [
    ...new Set([
      ...scoredIntakes.map(i => i.properties.lastMlComputeInvocationId),
      ...scoredOpps.map(o => o.properties.lastMlComputeInvocationId),
    ]),
  ];
  const existingPerInvocation = await mapWithConcurrency(uniqueInvocationIds, concurrency, async invocationId => {
    const res = await postGatewayJson(
      gatewayUrl,
      '/ontology/services/list_compute_outcomes',
      { invocationId, limit: 100 },
      opts,
    );
    return Array.isArray(res.items) ? res.items : [];
  });
  const existingOutcomes = existingPerInvocation.flat();

  // Fetch state logs ONLY for scored objects so pre-scoring state transitions are strictly rejected
  const intakeTriageLogsById = new Map();
  await mapWithConcurrency(scoredIntakes, concurrency, async ci => {
    const logs = await queryAllObjects(gatewayUrl, 'CommunicationIntakeTriageStateLog', {
      ...opts,
      where: { processId: ci.ref.id },
    }).catch(() => []);
    intakeTriageLogsById.set(ci.ref.id, logs);
  });

  const opportunityStageLogsById = new Map();
  const outreachThreadsByOppId = new Map();
  const outreachThreadLogsById = new Map();
  await mapWithConcurrency(scoredOpps, concurrency, async opp => {
    const [stageLogs, threads] = await Promise.all([
      queryAllObjects(gatewayUrl, 'OpportunityStageLog', {
        ...opts,
        where: { processId: opp.ref.id },
      }).catch(() => []),
      followObjectLinks(gatewayUrl, opp.ref, 'outreachThreads', opts).catch(() => []),
    ]);
    opportunityStageLogsById.set(opp.ref.id, stageLogs);
    outreachThreadsByOppId.set(opp.ref.id, threads);
    for (const th of threads) {
      if (outreachThreadLogsById.has(th.ref.id)) continue;
      const thLogs = await queryAllObjects(gatewayUrl, 'OutreachThreadStateLog', {
        ...opts,
        where: { processId: th.ref.id },
      }).catch(() => []);
      outreachThreadLogsById.set(th.ref.id, thLogs);
    }
  });

  const payloads = derivePendingOutcomePayloads({
    intakes: scoredIntakes,
    opportunities: scoredOpps,
    outreachThreadsByOppId,
    intakeTriageLogsById,
    opportunityStageLogsById,
    outreachThreadLogsById,
    existingOutcomes,
  });

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      pendingCount: payloads.length,
      recordedCount: 0,
      payloads,
    };
  }

  const recorded = [];
  const failed = [];
  for (const payload of payloads) {
    try {
      const rec = await postGatewayJson(
        gatewayUrl,
        '/ontology/services/record_compute_outcome',
        payload,
        opts,
      );
      recorded.push(rec);
    } catch (err) {
      failed.push({
        invocationId: payload.invocationId,
        outcomeLabel: payload.outcomeLabel,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    ok: failed.length === 0,
    dryRun: false,
    pendingCount: payloads.length,
    recordedCount: recorded.length,
    failedCount: failed.length,
    recorded,
    failed,
  };
}

// ---------------------------------------------------------------------------
// Offline Error Analysis (Anonymized Aggregate Calibration & Error Slices)
// ---------------------------------------------------------------------------

function extractPredictedProbability(outcome) {
  const pred = outcome?.predictedResult;
  if (pred && typeof pred === 'object') {
    if (Number.isFinite(Number(pred.calibratedProbability))) return Number(pred.calibratedProbability);
    if (Number.isFinite(Number(pred.engagementProb))) return Number(pred.engagementProb);
    if (Number.isFinite(Number(pred.priorityScore))) return Number(pred.priorityScore) / 100;
  }
  const em = outcome?.errorMetrics;
  if (em && Number.isFinite(Number(em.predictedProbability))) return Number(em.predictedProbability);
  return null;
}

function summarizeSlice(rows) {
  const n = rows.length;
  if (n === 0) return { n: 0 };
  const probs = [];
  const labels = [];
  let sumAbsErr = 0;
  let sumBrier = 0;
  let sumPredPos = 0;
  let cntPos = 0;
  let sumPredNeg = 0;
  let cntNeg = 0;

  for (const r of rows) {
    probs.push(r.predProb);
    labels.push(r.actual);
    sumAbsErr += Math.abs(r.predProb - r.actual);
    sumBrier += (r.predProb - r.actual) ** 2;
    if (r.actual === 1) {
      sumPredPos += r.predProb;
      cntPos += 1;
    } else {
      sumPredNeg += r.predProb;
      cntNeg += 1;
    }
  }

  const evalRes = evaluateBinaryClassifier(probs, labels, { threshold: 0.5, topKs: [5, 10] });
  const ece = computeEce(probs, labels, 5);
  return {
    n,
    nPos: cntPos,
    nNeg: cntNeg,
    mae: Number((sumAbsErr / n).toFixed(4)),
    brierScore: Number((sumBrier / n).toFixed(4)),
    ece: ece === null ? null : Number(ece.toFixed(4)),
    rocAuc: evalRes.rocAuc,
    prAuc: evalRes.prAuc,
    confusionAt050: evalRes.confusion,
    meanPredictedWhenPos: cntPos > 0 ? Number((sumPredPos / cntPos).toFixed(4)) : null,
    meanPredictedWhenNeg: cntNeg > 0 ? Number((sumPredNeg / cntNeg).toFixed(4)) : null,
  };
}

export function analyzeRecordedOutcomes(outcomes = [], snapshot = null) {
  const intakeById = new Map((snapshot?.communicationIntakes || []).map(x => [x.id, x]));
  const oppById = new Map((snapshot?.opportunities || []).map(x => [x.id, x]));

  const normalized = [];
  for (const o of outcomes) {
    const actualRaw = o.actualValue;
    const actual = actualRaw === true ? 1 : actualRaw === false ? 0 : Number(actualRaw);
    const predProb = extractPredictedProbability(o);
    if (!Number.isFinite(actual) || (actual !== 0 && actual !== 1) || predProb === null) continue;

    const intake = o.linkedObjectType === 'CommunicationIntake' ? intakeById.get(o.linkedObjectId) : null;
    const opp = o.linkedObjectType === 'Opportunity' ? oppById.get(o.linkedObjectId) : null;

    normalized.push({
      outcomeId: o.id ?? null,
      invocationId: o.invocationId,
      modelName: o.modelName || o.predictedResult?.modelName || 'unknown',
      modelVersion: o.modelVersion || o.predictedResult?.modelVersion || 'unknown',
      modelArtifactDigest: o.modelArtifactDigest || o.predictedResult?.artifactDigest || null,
      outcomeLabel: o.outcomeLabel || 'unspecified',
      linkedObjectType: o.linkedObjectType || 'unknown',
      channel: intake?.channel || o.metadata?.channel || 'unknown',
      relationshipClass: intake?.relationshipClass || o.metadata?.relationshipClass || 'unknown',
      commercialSegment: o.predictedResult?.commercialSegment || o.metadata?.commercialSegment || (opp ? 'b2b_commercial' : 'n/a'),
      predProb,
      actual,
      absError: Math.abs(predProb - actual),
      brierError: (predProb - actual) ** 2,
      observedAt: o.observedAt || null,
    });
  }

  const groupSummarize = keyFn => {
    const groups = new Map();
    for (const row of normalized) {
      const k = String(keyFn(row) ?? 'unknown');
      let arr = groups.get(k);
      if (!arr) {
        arr = [];
        groups.set(k, arr);
      }
      arr.push(row);
    }
    const out = {};
    for (const k of [...groups.keys()].sort()) {
      out[k] = summarizeSlice(groups.get(k));
    }
    return out;
  };

  const intakeRows = normalized.filter(r => r.modelName === INTAKE_MODEL_NAME || r.linkedObjectType === 'CommunicationIntake');
  const oppRows = normalized.filter(r => r.modelName === OPPORTUNITY_MODEL_NAME || r.linkedObjectType === 'Opportunity');

  const highErrorCases = [...normalized]
    .sort((a, b) => b.brierError - a.brierError)
    .slice(0, 10)
    .map(r => ({
      outcomeId: r.outcomeId,
      invocationId: r.invocationId,
      modelName: r.modelName,
      outcomeLabel: r.outcomeLabel,
      channel: r.channel,
      relationshipClass: r.relationshipClass,
      commercialSegment: r.commercialSegment,
      predProb: Number(r.predProb.toFixed(4)),
      actual: r.actual,
      brierError: Number(r.brierError.toFixed(4)),
    }));

  const recommendations = [];
  const overallIntake = summarizeSlice(intakeRows);
  const overallOpp = summarizeSlice(oppRows);
  if (overallIntake.n > 0 && overallIntake.brierScore > 0.15) {
    recommendations.push('Intake live Brier score exceeds 0.15; review human-dismissed false positives and recalibrate Platt scaler on candidate retrain.');
  }
  if (overallOpp.n > 0 && overallOpp.nPos < 10) {
    recommendations.push(`Opportunity cold-start status persists (live positive outcomes=${overallOpp.nPos}); keep coldStartNotice active and retain strong L2 regularization.`);
  }
  if (normalized.length === 0) {
    recommendations.push('No labeled compute outcomes available yet; run sync-outcomes or accumulate live operator feedback.');
  }

  return {
    schemaVersion: 'mdn-ml-error-analysis-v1',
    analyzedAt: new Date().toISOString(),
    totalOutcomesScanned: outcomes.length,
    totalBinaryEvaluated: normalized.length,
    overall: summarizeSlice(normalized),
    byModel: groupSummarize(r => `${r.modelName}@${r.modelVersion}`),
    byOutcomeLabel: groupSummarize(r => r.outcomeLabel),
    byChannel: groupSummarize(r => r.channel),
    byRelationshipClass: groupSummarize(r => r.relationshipClass),
    byCommercialSegment: groupSummarize(r => r.commercialSegment),
    topHighErrorSlices: highErrorCases,
    recommendations,
  };
}

function diffMetrics(baseline = {}, candidate = {}) {
  const delta = (a, b) =>
    Number.isFinite(a) && Number.isFinite(b) ? Number((b - a).toFixed(4)) : null;
  return {
    rocAucDelta: delta(baseline.rocAuc, candidate.rocAuc),
    prAucDelta: delta(baseline.prAuc, candidate.prAuc),
    brierDelta: delta(baseline.brierScore, candidate.brierScore),
    f1Delta: delta(baseline.f1, candidate.f1),
  };
}

export async function runErrorAnalysisAndRetrain({
  gatewayUrl = process.env.MDN_COMPANY_URL || DEFAULT_GATEWAY_URL,
  token,
  tokenAlias = 'operator',
  snapshotPath,
  snapshot: providedSnapshot,
  outcomesFile,
  outcomes: providedOutcomes,
  baselineReportPath,
  outDir,
  candidateVersion = '1.0.1-candidate',
  writeArtifacts = true,
  fetcher = fetch,
} = {}) {
  let outcomes = providedOutcomes;
  if (!outcomes) {
    if (outcomesFile) {
      const parsed = readJsonFile(outcomesFile);
      outcomes = Array.isArray(parsed) ? parsed : (parsed.items || []);
    } else {
      const authToken = resolveGatewayToken({ token, tokenAlias });
      if (!authToken) throw new Error('Missing Foundry gateway token for list_compute_outcomes');
      outcomes = await listAllComputeOutcomes(gatewayUrl, { token: authToken, fetcher });
    }
  }

  let snapshot = providedSnapshot;
  if (!snapshot) {
    if (snapshotPath) {
      snapshot = readJsonFile(snapshotPath);
    } else {
      const exported = await exportRealMdnDataset({ gatewayUrl, token, tokenAlias, outDir, writeFile: writeArtifacts, fetcher });
      snapshot = exported.snapshot;
    }
  }

  const errorAnalysis = analyzeRecordedOutcomes(outcomes, snapshot);

  const baselineReport = baselineReportPath ? readJsonFile(baselineReportPath) : null;

  // Build new candidate immutable SHA-256 artifacts incorporating real recorded outcome corrections
  const candidateTrain = await runDualTrackTraining({
    snapshot,
    outDir,
    modelVersion: candidateVersion,
    outcomeCorrections: outcomes,
    writeArtifacts,
  });

  const comparison = {
    candidateVersion,
    intake: {
      artifactDigest: candidateTrain.intakeArtifact.artifactDigest,
      holdout: candidateTrain.intakeArtifact.evaluation.holdout,
      deltaVsBaseline: baselineReport?.models?.intake?.evaluation?.holdout
        ? diffMetrics(baselineReport.models.intake.evaluation.holdout, candidateTrain.intakeArtifact.evaluation.holdout)
        : null,
    },
    opportunity: {
      artifactDigest: candidateTrain.opportunityArtifact.artifactDigest,
      holdout: candidateTrain.opportunityArtifact.evaluation.holdout,
      deltaVsBaseline: baselineReport?.models?.opportunity?.evaluation?.holdout
        ? diffMetrics(baselineReport.models.opportunity.evaluation.holdout, candidateTrain.opportunityArtifact.evaluation.holdout)
        : null,
    },
  };

  let errorAnalysisPath = null;
  if (writeArtifacts) {
    const baseDir = resolveMlArtifactsDir(outDir);
    errorAnalysisPath = join(baseDir, 'models', candidateVersion, `error-analysis-${candidateVersion}.json`);
    writeJsonAtomic(errorAnalysisPath, {
      errorAnalysis,
      candidateComparison: comparison,
    }, { pretty: true });
  }

  return {
    ok: true,
    errorAnalysis,
    candidateTrain,
    comparison,
    errorAnalysisPath,
  };
}

function parseArgs(argv) {
  const [subcommand, ...rest] = argv;
  const args = { subcommand };
  for (let i = 0; i < rest.length; i += 1) {
    const tok = rest[i];
    if (tok === '--gateway-url') args.gatewayUrl = rest[++i];
    else if (tok === '--token') args.token = rest[++i];
    else if (tok === '--token-alias') args.tokenAlias = rest[++i];
    else if (tok === '--snapshot') args.snapshotPath = rest[++i];
    else if (tok === '--outcomes-file') args.outcomesFile = rest[++i];
    else if (tok === '--baseline-report') args.baselineReportPath = rest[++i];
    else if (tok === '--out-dir') args.outDir = rest[++i];
    else if (tok === '--candidate-version') args.candidateVersion = rest[++i];
    else if (tok === '--dry-run') args.dryRun = true;
  }
  return args;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = parseArgs(process.argv.slice(2));
  if (args.subcommand === 'sync-outcomes') {
    const res = await syncDownstreamOutcomes(args);
    console.log(JSON.stringify(res, null, 2));
  } else if (args.subcommand === 'analyze-and-retrain') {
    const res = await runErrorAnalysisAndRetrain(args);
    console.log(JSON.stringify({
      ok: res.ok,
      errorAnalysisPath: res.errorAnalysisPath,
      errorAnalysis: res.errorAnalysis,
      comparison: res.comparison,
      candidatePaths: res.candidateTrain.paths,
    }, null, 2));
  } else {
    console.error('Usage: node mdn-foundry/ml/outcome-feedback.mjs <sync-outcomes|analyze-and-retrain> [options]');
    process.exit(1);
  }
}
