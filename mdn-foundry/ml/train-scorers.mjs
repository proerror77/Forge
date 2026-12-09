#!/usr/bin/env node
/**
 * Leak-Free Dual-Track ML Trainer for MDNCompany Priority Scoring.
 *
 * Trains exclusively on real historical MDNCompany data (exported read-only from :4780):
 *   1. `crm-intake-priority-scorer`: Calibrated L2-regularized Logistic Regression +
 *      privacy-preserving bilingual TF-IDF on CommunicationIntake with strict chronological
 *      peerFingerprint-grouped train / calibration-val / locked holdout split (0 overlap).
 *   2. `crm-opportunity-priority-scorer`: Cold-start strongly L2-regularized engagement/
 *      progression propensity scorer over real OutreachThread transitions & B2B commercial
 *      Opportunity signals, explicitly separating historical BOSS/job-interview `lost` and
 *      `recruiting` records, with Laplace uncertainty intervals & explicit n_won=1 notice.
 *
 * Writes immutable SHA-256 artifacts ONLY into runtime directory (~/.mdn-company/runtime/ml-artifacts/
 * or --out-dir), NEVER into the Git repository.
 */
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  digestObject,
  INTAKE_MODEL_NAME,
  OPPORTUNITY_MODEL_NAME,
  readJsonFile,
  resolveMlArtifactsDir,
  writeJsonAtomic,
} from './common.mjs';
import { exportRealMdnDataset } from './export-real-dataset.mjs';
import {
  buildFeatureSpecManifest,
  buildIntakeFeatureVector,
  buildIntakeScoringInput,
  buildOpportunityScoringInput,
  classifyOpportunitySegment,
  computePointInTimePeerHistory,
  deriveIntakeLabel,
  extractOpportunityPropensityFeatures,
  fitBilingualTfidf,
} from './feature-engineering.mjs';
import {
  applyCalibration,
  computePrAuc,
  evaluateBinaryClassifier,
  fitLogisticRegressionL2,
  fitPlattCalibrator,
  predictRawLogit,
  scoreLinearModel,
  sealModelArtifact,
  selectOptimalThreshold,
  verifyModelArtifact,
} from './linear-model.mjs';

// ---------------------------------------------------------------------------
// Leak-Free Grouped Chronological Splitting & Grouped K-Fold Utilities
// ---------------------------------------------------------------------------

/**
 * Split labeled records strictly by `groupKey` in chronological order of each group's
 * first-seen timestamp (`min(occurredAt)`), guaranteeing:
 *   - 0 groupKey overlap across train, val, and holdout
 *   - Chronological monotonicity: max(train.firstSeen) <= min(val.firstSeen) <= min(holdout.firstSeen)
 *   - Every split contains >= 1 positive and >= 1 negative when total positive groups >= 3
 */
export function splitGroupedChronological(records, {
  groupKeyFn = r => r.peerGroupKey,
  timestampFn = r => r.occurredAt || '',
  labelFn = r => r.label,
  targetTrainPosGroupFrac = 0.55,
  targetValPosGroupFrac = 0.22,
} = {}) {
  const byGroup = new Map();
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    const rawKey = groupKeyFn(rec);
    const gKey = rawKey ? String(rawKey) : `missing_group_${rec.id || rec.entityId || i}`;
    const ts = String(timestampFn(rec) || '');
    const y = labelFn(rec) === 1 ? 1 : 0;
    let g = byGroup.get(gKey);
    if (!g) {
      g = { key: gKey, indices: [], posCount: 0, negCount: 0, minTs: ts, maxTs: ts };
      byGroup.set(gKey, g);
    }
    g.indices.push(i);
    if (y === 1) g.posCount += 1;
    else g.negCount += 1;
    if (ts && (!g.minTs || ts < g.minTs)) g.minTs = ts;
    if (ts && (!g.maxTs || ts > g.maxTs)) g.maxTs = ts;
  }

  // Strictly chronological order by each group's firstSeen timestamp (tie-broken by key)
  const groups = [...byGroup.values()].sort(
    (a, b) => a.minTs.localeCompare(b.minTs) || a.key.localeCompare(b.key),
  );
  const G = groups.length;
  if (G < 3) {
    throw new Error(`Need at least 3 distinct groups for train/val/holdout split, got ${G}`);
  }

  const posGroupIndices = [];
  for (let gi = 0; gi < G; gi += 1) {
    if (groups[gi].posCount > 0) posGroupIndices.push(gi);
  }

  let trainEnd;
  let valEnd;

  if (posGroupIndices.length >= 3) {
    // Choose chronological cut boundaries on the sorted peer timeline so each split gets positive groups
    // while keeping strict chronological order (groups[0..trainEnd-1], [trainEnd..valEnd-1], [valEnd..G-1])
    const pCount = posGroupIndices.length;
    const trainPosGroups = Math.max(1, Math.min(pCount - 2, Math.round(pCount * targetTrainPosGroupFrac)));
    const valPosGroups = Math.max(1, Math.min(pCount - trainPosGroups - 1, Math.round(pCount * targetValPosGroupFrac)));

    // Cut immediately after the last positive group assigned to train / val
    trainEnd = posGroupIndices[trainPosGroups - 1] + 1;
    valEnd = posGroupIndices[trainPosGroups + valPosGroups - 1] + 1;

    // Ensure every split also has negative examples (strictly preserving non-empty train, val, holdout)
    const hasNeg = (start, end) => groups.slice(start, end).some(g => g.negCount > 0);
    while (valEnd < G - 1 && !hasNeg(trainEnd, valEnd)) valEnd += 1;
    while (trainEnd < valEnd - 1 && !hasNeg(0, trainEnd)) trainEnd += 1;
    if (!hasNeg(valEnd, G) && valEnd > trainEnd + 1) valEnd -= 1;
  } else {
    trainEnd = Math.max(1, Math.floor(G * 0.6));
    valEnd = Math.max(trainEnd + 1, Math.min(G - 1, Math.floor(G * 0.8)));
  }

  const trainGroups = groups.slice(0, trainEnd);
  const valGroups = groups.slice(trainEnd, valEnd);
  const holdoutGroups = groups.slice(valEnd);

  const trainSet = new Set(trainGroups.map(g => g.key));
  const valSet = new Set(valGroups.map(g => g.key));
  const holdoutSet = new Set(holdoutGroups.map(g => g.key));

  // Hard invariant assertions: 0 group overlap across all split pairs!
  const trainValOverlap = [...trainSet].filter(k => valSet.has(k));
  const trainHoldoutOverlap = [...trainSet].filter(k => holdoutSet.has(k));
  const valHoldoutOverlap = [...valSet].filter(k => holdoutSet.has(k));

  assert.equal(trainValOverlap.length, 0, 'Leakage violation: train/val group overlap');
  assert.equal(trainHoldoutOverlap.length, 0, 'Leakage violation: train/holdout group overlap');
  assert.equal(valHoldoutOverlap.length, 0, 'Leakage violation: val/holdout group overlap');

  const maxTrainFirstSeen = trainGroups[trainGroups.length - 1]?.minTs ?? null;
  const minValFirstSeen = valGroups[0]?.minTs ?? null;
  const maxValFirstSeen = valGroups[valGroups.length - 1]?.minTs ?? null;
  const minHoldoutFirstSeen = holdoutGroups[0]?.minTs ?? null;

  if (maxTrainFirstSeen && minValFirstSeen) {
    assert.ok(maxTrainFirstSeen <= minValFirstSeen, 'Chronological violation: train > val');
  }
  if (maxValFirstSeen && minHoldoutFirstSeen) {
    assert.ok(maxValFirstSeen <= minHoldoutFirstSeen, 'Chronological violation: val > holdout');
  }

  return {
    trainIndices: trainGroups.flatMap(g => g.indices),
    valIndices: valGroups.flatMap(g => g.indices),
    holdoutIndices: holdoutGroups.flatMap(g => g.indices),
    audit: {
      totalGroups: G,
      trainGroups: trainGroups.length,
      valGroups: valGroups.length,
      holdoutGroups: holdoutGroups.length,
      trainValOverlapCount: trainValOverlap.length,
      trainHoldoutOverlapCount: trainHoldoutOverlap.length,
      valHoldoutOverlapCount: valHoldoutOverlap.length,
      chronologicalBoundaries: {
        trainFirstSeenRange: [trainGroups[0]?.minTs ?? null, maxTrainFirstSeen],
        valFirstSeenRange: [minValFirstSeen, maxValFirstSeen],
        holdoutFirstSeenRange: [minHoldoutFirstSeen, holdoutGroups[holdoutGroups.length - 1]?.minTs ?? null],
      },
    },
  };
}

/**
 * Deterministic Grouped K-Fold partition assigning whole groups to folds so
 * positive groups are balanced across folds with 0 group overlap.
 */
export function buildGroupedKFolds(records, groupKeyFn, labelFn, k = 5) {
  const byGroup = new Map();
  for (let i = 0; i < records.length; i += 1) {
    const rawKey = groupKeyFn(records[i]);
    const gKey = rawKey ? String(rawKey) : `missing_group_${records[i]?.id || records[i]?.entityId || i}`;
    let g = byGroup.get(gKey);
    if (!g) {
      g = { key: gKey, indices: [], pos: 0, total: 0 };
      byGroup.set(gKey, g);
    }
    g.indices.push(i);
    g.total += 1;
    if (labelFn(records[i]) === 1) g.pos += 1;
  }

  const groups = [...byGroup.values()].sort(
    (a, b) => (b.pos - a.pos) || (b.total - a.total) || a.key.localeCompare(b.key),
  );
  const effK = Math.max(2, Math.min(k, groups.length));
  const folds = Array.from({ length: effK }, () => ({ indices: [], pos: 0, total: 0, groups: new Set() }));

  // Greedy stratified-by-positive-count bin packing across folds
  for (const g of groups) {
    folds.sort((a, b) => (a.pos - b.pos) || (a.total - b.total));
    folds[0].indices.push(...g.indices);
    folds[0].pos += g.pos;
    folds[0].total += g.total;
    folds[0].groups.add(g.key);
  }

  return folds.map(f => f.indices);
}

// ---------------------------------------------------------------------------
// Track 1: Train `crm-intake-priority-scorer`
// ---------------------------------------------------------------------------

export function mapIntakeTriageLane(calibratedProbability, decisionThreshold = 0.5) {
  const highCut = Math.max(0.65, decisionThreshold);
  const lowCut = Math.max(0.08, decisionThreshold * 0.45);
  if (calibratedProbability >= highCut) return 'priority_sales_signal';
  if (calibratedProbability >= decisionThreshold) return 'human_consultation_review';
  if (calibratedProbability >= lowCut) return 'monitor_low_priority';
  return 'archive_noise';
}

export function trainIntakePriorityScorer(snapshot, {
  modelVersion = '1.0.0',
  outcomeCorrections = [],
  extraSampleWeightForOverrides = 2.0,
} = {}) {
  const rawIntakes = snapshot.communicationIntakes || [];
  if (rawIntakes.length === 0) {
    throw new Error('Snapshot contains 0 CommunicationIntake records');
  }

  // Apply any recorded real-world outcomes from record_compute_outcome (for retraining!)
  const correctionByIntakeId = new Map();
  for (const c of outcomeCorrections) {
    if (c.linkedObjectType === 'CommunicationIntake' && c.linkedObjectId && (c.actualValue === 0 || c.actualValue === 1)) {
      correctionByIntakeId.set(c.linkedObjectId, {
        label: Number(c.actualValue),
        labelReason: `outcome_feedback:${c.outcomeLabel || 'recorded'}`,
        isHumanOverride: true,
      });
    }
  }

  // Compute strictly point-in-time historical peerFingerprint activity BEFORE splitting
  // (strictly ts_prior < ts_current, zero label fields, zero future leakage)
  const peerHistory = computePointInTimePeerHistory(rawIntakes);

  const labeledRows = [];
  let unlabeledCount = 0;
  let mutatedInPlacePrivateOnlyExcluded = 0;
  let humanOverrideCount = 0;
  let outcomeFeedbackAppliedCount = 0;

  for (let i = 0; i < rawIntakes.length; i += 1) {
    const rec = rawIntakes[i];
    const override = correctionByIntakeId.get(rec.id);
    const derived = override || deriveIntakeLabel(rec);
    if (derived.label === null) {
      unlabeledCount += 1;
      continue;
    }
    // Exclude historical private_only dismissals whose pre-triage relationshipClass/sellerSide were mutated in place
    if (!override && derived.mutatedInPlacePrivateOnly) {
      mutatedInPlacePrivateOnlyExcluded += 1;
      continue;
    }
    if (override) outcomeFeedbackAppliedCount += 1;
    if (derived.isHumanOverride) humanOverrideCount += 1;

    const scoringInput = buildIntakeScoringInput(rec, peerHistory[i]);
    labeledRows.push({
      id: rec.id,
      peerGroupKey: rec.peerGroupKey || `missing_peer_${rec.id || i}`,
      occurredAt: rec.occurredAt || rec.recordedAt || rec.updatedAt || '',
      label: derived.label,
      labelReason: derived.labelReason,
      isHumanOverride: derived.isHumanOverride,
      scoringInput,
      text: scoringInput.topicSummary || '',
    });
  }

  const split = splitGroupedChronological(labeledRows, {
    groupKeyFn: r => r.peerGroupKey,
    timestampFn: r => r.occurredAt,
    labelFn: r => r.label,
    targetTrainPosGroupFrac: 0.40,
    targetValPosGroupFrac: 0.25,
  });

  const trainRows = split.trainIndices.map(i => labeledRows[i]);
  const valRows = split.valIndices.map(i => labeledRows[i]);
  const holdoutRows = split.holdoutIndices.map(i => labeledRows[i]);

  // Double-check 0 peerFingerprint overlap between train and holdout directly on materialized rows
  const trainPeers = new Set(trainRows.map(r => r.peerGroupKey));
  const valPeers = new Set(valRows.map(r => r.peerGroupKey));
  const holdoutPeers = new Set(holdoutRows.map(r => r.peerGroupKey));
  assert.equal([...trainPeers].filter(p => holdoutPeers.has(p)).length, 0, 'Train/holdout peerFingerprint overlap must be 0');
  assert.equal([...trainPeers].filter(p => valPeers.has(p)).length, 0, 'Train/val peerFingerprint overlap must be 0');
  assert.equal([...valPeers].filter(p => holdoutPeers.has(p)).length, 0, 'Val/holdout peerFingerprint overlap must be 0');

  // Grouped CV strictly inside train split to select regularization & classWeight
  const candidateGrid = [
    { l2: 0.01, classWeight: 'balanced', tfidfScale: 1.5 },
    { l2: 0.05, classWeight: 'balanced', tfidfScale: 1.5 },
    { l2: 0.15, classWeight: 'balanced', tfidfScale: 1.2 },
    { l2: 0.5, classWeight: 'balanced', tfidfScale: 1.0 },
    { l2: 0.05, classWeight: null, tfidfScale: 1.5 },
    { l2: 0.15, classWeight: null, tfidfScale: 1.2 },
    { l2: 0.5, classWeight: null, tfidfScale: 1.0 },
  ];

  const innerFolds = buildGroupedKFolds(trainRows, r => r.peerGroupKey, r => r.label, 4);
  let bestCfg = candidateGrid[1];
  let bestCvScore = -Infinity;
  const cvSearchSummary = [];

  for (const cfg of candidateGrid) {
    const oofProbs = new Array(trainRows.length).fill(0);
    const oofLabels = trainRows.map(r => r.label);
    for (let f = 0; f < innerFolds.length; f += 1) {
      const valIdxSet = new Set(innerFolds[f]);
      const fTrain = [];
      const fValIdx = [];
      for (let i = 0; i < trainRows.length; i += 1) {
        if (valIdxSet.has(i)) fValIdx.push(i);
        else fTrain.push(trainRows[i]);
      }
      if (fTrain.length === 0 || fValIdx.length === 0) continue;
      const fVec = fitBilingualTfidf(fTrain, { maxVocab: 220, minDocDf: 2, minPeerGroupDf: 2 });
      const fX = fTrain.map(r => buildIntakeFeatureVector(r.scoringInput, fVec, { tfidfScale: cfg.tfidfScale }));
      const fY = fTrain.map(r => r.label);
      const fW = fTrain.map(r => (r.isHumanOverride ? extraSampleWeightForOverrides : 1.0));
      const fModel = fitLogisticRegressionL2(fX, fY, {
        l2: cfg.l2,
        classWeight: cfg.classWeight,
        sampleWeights: fW,
        maxIter: 180,
      });
      for (const idx of fValIdx) {
        const xm = buildIntakeFeatureVector(trainRows[idx].scoringInput, fVec, { tfidfScale: cfg.tfidfScale });
        oofProbs[idx] = applyCalibration(predictRawLogit(fModel, xm), null);
      }
    }
    const prAuc = computePrAuc(oofProbs, oofLabels) ?? 0;
    const evalCv = evaluateBinaryClassifier(oofProbs, oofLabels);
    const composite = prAuc - 0.15 * (evalCv.brierScore ?? 1);
    cvSearchSummary.push({
      ...cfg,
      oofPrAuc: Number(prAuc.toFixed(4)),
      oofRocAuc: evalCv.rocAuc,
      oofBrier: evalCv.brierScore,
    });
    if (composite > bestCvScore) {
      bestCvScore = composite;
      bestCfg = cfg;
    }
  }

  // Fit final TF-IDF vectorizer & L2 Logistic Regression strictly on TRAIN split
  const vectorizer = fitBilingualTfidf(trainRows, { maxVocab: 240, minDocDf: 2, minPeerGroupDf: 2 });
  const trainX = trainRows.map(r => buildIntakeFeatureVector(r.scoringInput, vectorizer, { tfidfScale: bestCfg.tfidfScale }));
  const trainY = trainRows.map(r => r.label);
  const trainW = trainRows.map(r => (r.isHumanOverride ? extraSampleWeightForOverrides : 1.0));
  const featureNames = [...new Set(trainX.flatMap(x => Object.keys(x)))].sort();

  const model = fitLogisticRegressionL2(trainX, trainY, {
    featureNames,
    l2: bestCfg.l2,
    classWeight: bestCfg.classWeight,
    sampleWeights: trainW,
    maxIter: 300,
    computeFullCovariance: false,
  });

  // Fit Platt probability calibration strictly on disjoint CALIBRATION-VAL split
  const valX = valRows.map(r => buildIntakeFeatureVector(r.scoringInput, vectorizer, { tfidfScale: bestCfg.tfidfScale }));
  const valY = valRows.map(r => r.label);
  const valLogits = valX.map(x => predictRawLogit(model, x));
  const calibrator = fitPlattCalibrator(valLogits, valY, { priorShrinkage: 0.08 });
  const valCalProbs = valLogits.map(z => applyCalibration(z, calibrator));
  const decisionThreshold = selectOptimalThreshold(valCalProbs, valY, { beta: 1.5, minThreshold: 0.04, maxThreshold: 0.85 });

  // Evaluate ONCE on locked chronological HOLDOUT split (0 peerFingerprint overlap!)
  const holdoutX = holdoutRows.map(r => buildIntakeFeatureVector(r.scoringInput, vectorizer, { tfidfScale: bestCfg.tfidfScale }));
  const holdoutY = holdoutRows.map(r => r.label);
  const holdoutLogits = holdoutX.map(x => predictRawLogit(model, x));
  const holdoutProbs = holdoutLogits.map(z => applyCalibration(z, calibrator));

  const trainCalProbs = trainX.map(x => applyCalibration(predictRawLogit(model, x), calibrator));
  const trainMetrics = evaluateBinaryClassifier(trainCalProbs, trainY, { threshold: decisionThreshold });
  const valMetrics = evaluateBinaryClassifier(valCalProbs, valY, { threshold: decisionThreshold });
  const holdoutMetrics = evaluateBinaryClassifier(holdoutProbs, holdoutY, { threshold: decisionThreshold });

  // Explicit slice check on human-dismissed overrides inside holdout
  const holdoutDismissed = holdoutRows
    .map((r, i) => ({ r, p: holdoutProbs[i] }))
    .filter(x => x.r.isHumanOverride && x.r.label === 0);
  const holdoutDismissedMetrics = {
    count: holdoutDismissed.length,
    correctlyBelowThreshold: holdoutDismissed.filter(x => x.p < decisionThreshold).length,
    meanPredictedProb: holdoutDismissed.length
      ? Number((holdoutDismissed.reduce((s, x) => s + x.p, 0) / holdoutDismissed.length).toFixed(4))
      : null,
  };

  // Supplementary 5-Fold Grouped CV across all peer groups (diagnostic generalization check)
  const fullFolds = buildGroupedKFolds(labeledRows, r => r.peerGroupKey, r => r.label, 5);
  const fullOofProbs = new Array(labeledRows.length).fill(0);
  const fullOofLabels = labeledRows.map(r => r.label);
  for (let f = 0; f < fullFolds.length; f += 1) {
    const testSet = new Set(fullFolds[f]);
    const tr = [];
    const teIdx = [];
    for (let i = 0; i < labeledRows.length; i += 1) {
      if (testSet.has(i)) teIdx.push(i);
      else tr.push(labeledRows[i]);
    }
    const fVec = fitBilingualTfidf(tr, { maxVocab: 240, minDocDf: 2, minPeerGroupDf: 2 });
    const fX = tr.map(r => buildIntakeFeatureVector(r.scoringInput, fVec, { tfidfScale: bestCfg.tfidfScale }));
    const fY = tr.map(r => r.label);
    const fW = tr.map(r => (r.isHumanOverride ? extraSampleWeightForOverrides : 1.0));
    const fModel = fitLogisticRegressionL2(fX, fY, {
      l2: bestCfg.l2,
      classWeight: bestCfg.classWeight,
      sampleWeights: fW,
      maxIter: 220,
    });
    // Calibrate fold logits using training-split unweighted Platt fit
    const fTrLogits = fX.map(x => predictRawLogit(fModel, x));
    const fCal = fitPlattCalibrator(fTrLogits, fY, { priorShrinkage: 0.1 });
    for (const idx of teIdx) {
      const xm = buildIntakeFeatureVector(labeledRows[idx].scoringInput, fVec, { tfidfScale: bestCfg.tfidfScale });
      fullOofProbs[idx] = applyCalibration(predictRawLogit(fModel, xm), fCal);
    }
  }
  const grouped5FoldCvMetrics = evaluateBinaryClassifier(fullOofProbs, fullOofLabels, { threshold: decisionThreshold });

  const artifact = sealModelArtifact({
    artifactFormat: 'mdn-ml-weights-bundle-v1',
    modelName: INTAKE_MODEL_NAME,
    modelVersion,
    track: 'primary_supervised_intake',
    datasetSnapshotDigest: snapshot.datasetSnapshotDigest,
    trainedOnRealDataOnly: true,
    hyperparameters: {
      algorithm: 'l2_logistic_regression_lbfgs_platt_calibrated',
      ...bestCfg,
      extraSampleWeightForOverrides,
      decisionThreshold,
      tfidfConfig: vectorizer.config,
    },
    splitAudit: {
      strategy: 'chronological_peer_fingerprint_grouped_split',
      ...split.audit,
      counts: {
        totalLabeled: labeledRows.length,
        unlabeledExcluded: unlabeledCount,
        mutatedInPlacePrivateOnlyExcluded,
        humanOverridesIncluded: humanOverrideCount,
        outcomeFeedbackApplied: outcomeFeedbackAppliedCount,
        train: trainRows.length,
        val: valRows.length,
        holdout: holdoutRows.length,
      },
    },
    vectorizer,
    tfidfScale: bestCfg.tfidfScale,
    model,
    calibrator,
    decisionThreshold,
    evaluation: {
      train: trainMetrics,
      calibrationVal: valMetrics,
      holdout: holdoutMetrics,
      holdoutDismissedSlice: holdoutDismissedMetrics,
      grouped5FoldCvAllPeers: grouped5FoldCvMetrics,
      innerCvGridSearch: cvSearchSummary,
    },
  });

  verifyModelArtifact(artifact);
  return { artifact, vectorizer, featureNames };
}

// ---------------------------------------------------------------------------
// Track 2: Train `crm-opportunity-priority-scorer` (Cold-Start Calibrated)
// ---------------------------------------------------------------------------

export function mapOpportunityPriorityBand(engagementProb, commercialSegment) {
  if (commercialSegment !== 'b2b_commercial') return 'excluded_non_commercial';
  if (engagementProb >= 0.45) return 'p0_immediate_followup';
  if (engagementProb >= 0.22) return 'p1_active_nurture';
  return 'p2_monitor';
}

export function trainOpportunityPriorityScorer(snapshot, {
  modelVersion = '1.0.0',
  outcomeCorrections = [],
} = {}) {
  const opps = snapshot.opportunities || [];
  const threads = snapshot.outreachThreads || [];
  const threadLogs = snapshot.outreachThreadStateLogs || [];
  const intakes = snapshot.communicationIntakes || [];
  const evidences = snapshot.evidences || [];
  const orgs = snapshot.organizations || [];

  const threadById = new Map(threads.map(t => [t.id, t]));
  const intakeById = new Map(intakes.map(ci => [ci.id, ci]));
  const evById = new Map(evidences.map(e => [e.id, e]));
  const orgById = new Map(orgs.map(o => [o.id, o]));
  const oppById = new Map(opps.map(o => [o.id, o]));

  const repliedThreadIds = new Set();
  for (const l of threadLogs) {
    if (l.newState === 'replied' && l.processId) repliedThreadIds.add(l.processId);
  }
  for (const t of threads) {
    if (t.replyState === 'replied') repliedThreadIds.add(t.id);
  }

  const correctionByOppId = new Map();
  for (const c of outcomeCorrections) {
    if (c.linkedObjectType === 'Opportunity' && c.linkedObjectId && (c.actualValue === 0 || c.actualValue === 1)) {
      correctionByOppId.set(c.linkedObjectId, Number(c.actualValue));
    }
  }

  // Audit all Opportunity segments explicitly (separating ~13 historical BOSS job-interview lost + recruiting)
  const segmentCounts = {
    b2b_commercial: 0,
    historical_boss_interview_lost: 0,
    historical_interview_lost: 0,
    recruiting_pipeline: 0,
  };
  const stageCountsCommercial = { research: 0, lead: 0, qualified: 0, proposal: 0, negotiation: 0, won: 0, lost: 0 };
  const stageCountsAll = {};

  const refTime = snapshot.exportedAt || new Date().toISOString();
  const trainingSamples = [];
  const coveredThreadIds = new Set();

  for (const opp of opps) {
    const seg = classifyOpportunitySegment(opp);
    segmentCounts[seg.commercialSegment] = (segmentCounts[seg.commercialSegment] || 0) + 1;
    stageCountsAll[opp.stage] = (stageCountsAll[opp.stage] || 0) + 1;

    if (seg.commercialSegment !== 'b2b_commercial') {
      // Explicitly excluded from B2B commercial engagement training signal!
      for (const tid of opp.outreachThreadIds || []) coveredThreadIds.add(tid);
      continue;
    }

    stageCountsCommercial[opp.stage] = (stageCountsCommercial[opp.stage] || 0) + 1;

    const linkedThreads = (opp.outreachThreadIds || []).map(id => threadById.get(id)).filter(Boolean);
    for (const th of linkedThreads) coveredThreadIds.add(th.id);
    const linkedIntakes = (opp.communicationIntakeIds || []).map(id => intakeById.get(id)).filter(Boolean);
    const linkedEvidences = (opp.evidenceIds || []).map(id => evById.get(id)).filter(Boolean);

    const scoringInput = buildOpportunityScoringInput(opp, {
      outreachThreads: linkedThreads,
      outreachStateLogs: threadLogs,
      linkedIntakes,
      linkedEvidences,
      referenceTimeIso: refTime,
    });

    // Engagement/progression target:
    //   1 = progressed beyond lead (qualified/proposal/negotiation/won) OR linked OutreachThread ever replied OR linked actionable intake
    //   0 = commercial lost OR unengaged lead with no reply / no actionable intake
    const threadReplied = linkedThreads.some(t => repliedThreadIds.has(t.id));
    const intakeEngaged = linkedIntakes.some(
      ci => ci.target?.actionableSales || ['signal_submitted', 'decision_escalated'].includes(ci.target?.triageState),
    );
    const progressed = ['qualified', 'proposal', 'negotiation', 'won'].includes(opp.stage);
    const overrideLabel = correctionByOppId.get(opp.id);
    const engaged = overrideLabel !== undefined ? overrideLabel : ((progressed || threadReplied || intakeEngaged) ? 1 : 0);

    trainingSamples.push({
      entityKind: 'Opportunity',
      entityId: opp.id,
      groupKey: opp.organizationId || `opp_${opp.id}`,
      occurredAt: opp.occurredAt || opp.recordedAt || opp.updatedAt || '',
      label: engaged,
      scoringInput,
      features: extractOpportunityPropensityFeatures(scoringInput),
    });
  }

  // Also incorporate standalone commercial OutreachThreads not linked to an Opportunity
  // (so every real commercial OutreachThread engagement transition contributes!)
  let standaloneCommercialThreads = 0;
  for (const th of threads) {
    if (coveredThreadIds.has(th.id)) continue;
    const linkedOpp = th.opportunityId ? oppById.get(th.opportunityId) : null;
    if (linkedOpp && classifyOpportunitySegment(linkedOpp).commercialSegment !== 'b2b_commercial') continue;
    const org = th.organizationId ? orgById.get(th.organizationId) : null;
    // Strictly pre-reply thread attributes only (omit nextFollowUpAt/lastMessageSummary which mutate on reply)
    const syntheticOppView = {
      id: `thread_ctx_${th.id}`,
      stage: 'lead',
      pipelineTrack: 'client_sales',
      opportunityType: 'sales',
      sourceSystem: th.sourceSystem || th.channel,
      confirmationState: th.confirmationState,
      salesFollowUpOwned: true,
      hasNextAction: false,
      hasNextActionDue: false,
      occurredAt: th.occurredAt,
      updatedAt: th.updatedAt,
      orgRole: org?.orgRole ?? null,
      orgSourceChannel: org?.sourceChannel ?? null,
      contextTextScrubbed: '',
    };
    const scoringInput = buildOpportunityScoringInput(syntheticOppView, {
      outreachThreads: [th],
      referenceTimeIso: refTime,
    });
    const engaged = repliedThreadIds.has(th.id) ? 1 : 0;
    standaloneCommercialThreads += 1;
    trainingSamples.push({
      entityKind: 'OutreachThread',
      entityId: th.id,
      groupKey: th.organizationId || th.peerGroupKey || `th_${th.id}`,
      occurredAt: th.occurredAt || th.updatedAt || '',
      label: engaged,
      scoringInput,
      features: extractOpportunityPropensityFeatures(scoringInput),
    });
  }

  const featureNames = [...new Set(trainingSamples.flatMap(s => Object.keys(s.features)))].sort();

  // Grouped chronological split for honest holdout + Grouped 5-Fold CV for small-sample robustness
  const split = splitGroupedChronological(trainingSamples, {
    groupKeyFn: s => s.groupKey,
    timestampFn: s => s.occurredAt,
    labelFn: s => s.label,
    targetTrainPosGroupFrac: 0.62,
    targetValPosGroupFrac: 0.15,
  });

  const trainSamples = split.trainIndices.map(i => trainingSamples[i]);
  const valSamples = split.valIndices.map(i => trainingSamples[i]);
  const holdoutSamples = split.holdoutIndices.map(i => trainingSamples[i]);

  // Helper: select best L2 strictly inside a provided training subset via grouped CV
  const l2Grid = [0.25, 0.5, 1.0, 2.0, 4.0];
  function selectBestL2OnSubset(subset) {
    const distinctGroups = new Set(subset.map(s => s.groupKey));
    const hasBothClasses = subset.some(s => s.label === 1) && subset.some(s => s.label === 0);
    if (distinctGroups.size < 2 || !hasBothClasses) {
      return { bestL2: 1.0, gridSummary: [] };
    }
    const innerFolds = buildGroupedKFolds(subset, s => s.groupKey, s => s.label, Math.min(4, distinctGroups.size));
    let chosenL2 = 1.0;
    let bestScore = -Infinity;
    const gridSummary = [];
    for (const l2 of l2Grid) {
      const oofProbs = new Array(subset.length).fill(0.5);
      for (let f = 0; f < innerFolds.length; f += 1) {
        const teSet = new Set(innerFolds[f]);
        const tr = [];
        const teIdx = [];
        for (let i = 0; i < subset.length; i += 1) {
          if (teSet.has(i)) teIdx.push(i);
          else tr.push(subset[i]);
        }
        if (tr.length === 0 || teIdx.length === 0) continue;
        const m = fitLogisticRegressionL2(
          tr.map(s => s.features),
          tr.map(s => s.label),
          { featureNames, l2, classWeight: null, maxIter: 200 },
        );
        for (const idx of teIdx) {
          oofProbs[idx] = applyCalibration(predictRawLogit(m, subset[idx].features), null);
        }
      }
      const labelsSub = subset.map(s => s.label);
      const pr = computePrAuc(oofProbs, labelsSub) ?? 0;
      const ev = evaluateBinaryClassifier(oofProbs, labelsSub);
      const score = pr - 0.5 * (ev.brierScore ?? 1);
      gridSummary.push({
        l2,
        innerPrAuc: Number(pr.toFixed(4)),
        innerRocAuc: ev.rocAuc,
        innerBrier: ev.brierScore,
      });
      if (score > bestScore) {
        bestScore = score;
        chosenL2 = l2;
      }
    }
    return { bestL2: chosenL2, gridSummary };
  }

  // Strictly train-only inner grouped CV for L2 selection (ZERO val/holdout leakage!)
  const { bestL2, gridSummary: trainInnerCvGridSearch } = selectBestL2OnSubset(trainSamples);

  // Fit holdout-evaluating model strictly on train split, calibrate & tune threshold on val, score holdout ONCE
  const holdoutModel = fitLogisticRegressionL2(
    trainSamples.map(s => s.features),
    trainSamples.map(s => s.label),
    { featureNames, l2: bestL2, classWeight: null, maxIter: 250, computeFullCovariance: true },
  );
  const valLogits = valSamples.map(s => predictRawLogit(holdoutModel, s.features));
  const valCal = fitPlattCalibrator(valLogits, valSamples.map(s => s.label), { priorShrinkage: 0.25 });
  const valProbs = valLogits.map(z => applyCalibration(z, valCal));
  const holdoutProbs = holdoutSamples.map(s => applyCalibration(predictRawLogit(holdoutModel, s.features), valCal));
  const decisionThreshold = selectOptimalThreshold(valProbs, valSamples.map(s => s.label), {
    beta: 1.25,
    minThreshold: 0.08,
    maxThreshold: 0.75,
  });

  const holdoutMetrics = evaluateBinaryClassifier(holdoutProbs, holdoutSamples.map(s => s.label), {
    threshold: decisionThreshold,
    topKs: [3, 5, 10],
  });
  const valMetrics = evaluateBinaryClassifier(valProbs, valSamples.map(s => s.label), {
    threshold: decisionThreshold,
    topKs: [3, 5, 10],
  });

  // Independent nested 5-fold grouped CV diagnostic (inner L2 + inner Platt calibration strictly per outer fold;
  // evaluated at standard 0.5 / prevalence-anchored threshold rather than val-tuned holdout threshold)
  const outerFolds = buildGroupedKFolds(trainingSamples, s => s.groupKey, s => s.label, 5);
  const nestedOofProbs = new Array(trainingSamples.length).fill(0);
  const nestedFoldChosenL2 = [];
  for (let f = 0; f < outerFolds.length; f += 1) {
    const teSet = new Set(outerFolds[f]);
    const tr = [];
    const teIdx = [];
    for (let i = 0; i < trainingSamples.length; i += 1) {
      if (teSet.has(i)) teIdx.push(i);
      else tr.push(trainingSamples[i]);
    }
    const { bestL2: foldL2 } = selectBestL2OnSubset(tr);
    nestedFoldChosenL2.push(foldL2);
    const m = fitLogisticRegressionL2(
      tr.map(s => s.features),
      tr.map(s => s.label),
      { featureNames, l2: foldL2, classWeight: null, maxIter: 220 },
    );
    // Unweighted L2 logistic regression outputs native probabilities; avoid fitting Platt on in-sample training logits
    for (const idx of teIdx) {
      nestedOofProbs[idx] = applyCalibration(predictRawLogit(m, trainingSamples[idx].features), null);
    }
  }
  const nestedCvThreshold = Number(
    Math.max(0.15, Math.min(0.5, trainingSamples.filter(s => s.label === 1).length / Math.max(1, trainingSamples.length))).toFixed(4),
  );
  const grouped5FoldCvMetrics = evaluateBinaryClassifier(
    nestedOofProbs,
    trainingSamples.map(s => s.label),
    { threshold: nestedCvThreshold, topKs: [5, 10, 20] },
  );

  // Fit serving model on train+val (or full commercial engagement data with exact full Hessian covariance
  // while keeping holdout metrics strictly out-of-sample from holdoutModel above!)
  // To guarantee 100% leak-free evaluation correspondence, we package `holdoutModel` + `valCal`
  // so the served artifact weights are NEVER trained on holdout rows!
  const nWon = stageCountsCommercial.won || 0;
  const nQualified = stageCountsCommercial.qualified || 0;
  const nTotalTransitions = threadLogs.length;

  const coldStartNotice =
    `Cold-start engagement/progression propensity scorer (n_won=${nWon}, n_qualified=${nQualified} in B2B commercial opportunities). ` +
    `Calibrated over ${trainingSamples.length} real B2B commercial opportunity & outreach-thread engagement observations ` +
    `(${nTotalTransitions} real OutreachThreadStateLog transitions; explicitly excluding ` +
    `${segmentCounts.historical_boss_interview_lost} historical BOSS job-interview lost, ` +
    `${segmentCounts.historical_interview_lost} other interview lost, and ` +
    `${segmentCounts.recruiting_pipeline} recruiting pipeline records). ` +
    `Do NOT interpret priorityScore as a validated supervised win-rate probability until live post-qualification/won outcomes accumulate via record_compute_outcome.`;

  // Epistemic variance floor reflects tiny n_won/n_qualified cold-start uncertainty
  const epistemicLogitVarFloor = Number((1 / Math.max(2, (nWon + nQualified) * 2)).toFixed(4));

  const artifact = sealModelArtifact({
    artifactFormat: 'mdn-ml-weights-bundle-v1',
    modelName: OPPORTUNITY_MODEL_NAME,
    modelVersion,
    track: 'cold_start_opportunity_engagement_propensity',
    datasetSnapshotDigest: snapshot.datasetSnapshotDigest,
    trainedOnRealDataOnly: true,
    coldStartNotice,
    uncertaintyConfig: {
      epistemicLogitVarFloor,
      confidenceLevel: 0.9,
      rationale: `Small-sample cold-start prior floor (n_won=${nWon}, n_qualified=${nQualified}) combined with Laplace full-Hessian covariance`,
    },
    segmentAudit: {
      totalOpportunities: opps.length,
      segmentCounts,
      commercialStageCounts: stageCountsCommercial,
      allStageCounts: stageCountsAll,
      totalOutreachThreads: threads.length,
      totalOutreachTransitions: nTotalTransitions,
      standaloneCommercialThreadsIncluded: standaloneCommercialThreads,
      totalCommercialEngagementSamples: trainingSamples.length,
    },
    hyperparameters: {
      algorithm: 'strongly_l2_regularized_logistic_engagement_propensity_laplace_uq',
      l2: bestL2,
      classWeight: 'none',
      decisionThreshold,
    },
    splitAudit: {
      strategy: 'chronological_org_grouped_split',
      ...split.audit,
      counts: {
        train: trainSamples.length,
        val: valSamples.length,
        holdout: holdoutSamples.length,
      },
    },
    model: holdoutModel,
    calibrator: valCal,
    decisionThreshold,
    evaluation: {
      calibrationVal: valMetrics,
      holdout: holdoutMetrics,
      grouped5FoldCvCommercial: grouped5FoldCvMetrics,
      trainInnerCvGridSearch,
      nestedCvFoldL2s: nestedFoldChosenL2,
    },
  });

  verifyModelArtifact(artifact);
  return { artifact, featureNames };
}

// ---------------------------------------------------------------------------
// Inference Convenience Helpers (Shared by Loopback Server & Unit Tests)
// ---------------------------------------------------------------------------

export function scoreIntakeWithArtifact(artifact, rawInput) {
  const t0 = performance.now();
  const fm = buildIntakeFeatureVector(rawInput, artifact.vectorizer, {
    tfidfScale: artifact.tfidfScale ?? 1.0,
  });
  const scored = scoreLinearModel(artifact, fm, { topK: 6 });
  const threshold = Number(artifact.decisionThreshold ?? 0.5);
  const recommendedTriageLane = mapIntakeTriageLane(scored.calibratedProbability, threshold);
  return {
    modelName: artifact.modelName,
    modelVersion: artifact.modelVersion,
    artifactDigest: artifact.artifactDigest,
    calibratedProbability: scored.calibratedProbability,
    rawProbability: scored.rawProbability,
    priorityScore: scored.priorityScore,
    recommendedTriageLane,
    decisionThreshold: threshold,
    topAttributions: scored.topAttributions,
    latencyMs: Number((performance.now() - t0).toFixed(3)),
  };
}

export function scoreOpportunityWithArtifact(artifact, rawInput) {
  const t0 = performance.now();
  const seg = rawInput.commercialSegment
    ? {
        commercialSegment: rawInput.commercialSegment,
        isHistoricalJobInterviewLost: Boolean(
          rawInput.isHistoricalJobInterviewLost ??
          ['historical_boss_interview_lost', 'historical_interview_lost'].includes(rawInput.commercialSegment),
        ),
        isRecruitingPipeline: rawInput.commercialSegment === 'recruiting_pipeline',
      }
    : classifyOpportunitySegment(rawInput);

  const fm = extractOpportunityPropensityFeatures(rawInput);
  const scored = scoreLinearModel(artifact, fm, { topK: 6 });

  const isExcluded = seg.commercialSegment !== 'b2b_commercial';
  const engagementProb = isExcluded ? 0 : scored.calibratedProbability;
  const priorityScore = isExcluded ? 0 : scored.priorityScore;
  const priorityBand = mapOpportunityPriorityBand(engagementProb, seg.commercialSegment);
  const uncertaintyInterval = isExcluded
    ? { lower: 0, upper: 0.05, confidenceLevel: 0.9, method: 'excluded_non_commercial_segment' }
    : scored.uncertaintyInterval;

  return {
    modelName: artifact.modelName,
    modelVersion: artifact.modelVersion,
    artifactDigest: artifact.artifactDigest,
    commercialSegment: seg.commercialSegment,
    isHistoricalJobInterviewLost: seg.isHistoricalJobInterviewLost,
    engagementProb,
    priorityScore,
    priorityBand,
    uncertaintyInterval,
    coldStartNotice: artifact.coldStartNotice,
    topAttributions: scored.topAttributions,
    latencyMs: Number((performance.now() - t0).toFixed(3)),
  };
}

// ---------------------------------------------------------------------------
// End-to-End Dual-Track Training Driver
// ---------------------------------------------------------------------------

export async function runDualTrackTraining({
  snapshotPath,
  snapshot: providedSnapshot,
  gatewayUrl,
  token,
  outDir,
  modelVersion = '1.0.0',
  outcomeCorrections = [],
  writeArtifacts = true,
} = {}) {
  let snapshot = providedSnapshot;
  let resolvedSnapshotPath = snapshotPath || null;
  if (!snapshot) {
    if (snapshotPath) {
      snapshot = readJsonFile(snapshotPath);
    } else {
      const exported = await exportRealMdnDataset({
        gatewayUrl,
        token,
        outDir,
        writeFile: writeArtifacts,
      });
      snapshot = exported.snapshot;
      resolvedSnapshotPath = exported.snapshotPath;
    }
  }

  const startedAt = new Date().toISOString();
  const intakeRes = trainIntakePriorityScorer(snapshot, { modelVersion, outcomeCorrections });
  const oppRes = trainOpportunityPriorityScorer(snapshot, { modelVersion, outcomeCorrections });
  const completedAt = new Date().toISOString();

  const { manifest: featureSpecManifest, featureSpecDigest } = buildFeatureSpecManifest({
    intakeVectorizer: intakeRes.vectorizer,
    intakeFeatureNames: intakeRes.featureNames,
    opportunityFeatureNames: oppRes.featureNames,
  });

  // Attach featureSpecDigest onto both artifacts and re-seal deterministically
  const intakeArtifact = sealModelArtifact({
    ...intakeRes.artifact,
    featureSpecDigest,
  });
  const opportunityArtifact = sealModelArtifact({
    ...oppRes.artifact,
    featureSpecDigest,
  });
  verifyModelArtifact(intakeArtifact);
  verifyModelArtifact(opportunityArtifact);

  const report = {
    schemaVersion: 'mdn-ml-training-report-v1',
    startedAt,
    completedAt,
    datasetSnapshotDigest: snapshot.datasetSnapshotDigest,
    featureSpecDigest,
    datasetCounts: snapshot.counts,
    models: {
      intake: {
        modelName: intakeArtifact.modelName,
        modelVersion: intakeArtifact.modelVersion,
        artifactDigest: intakeArtifact.artifactDigest,
        splitAudit: intakeArtifact.splitAudit,
        hyperparameters: intakeArtifact.hyperparameters,
        evaluation: intakeArtifact.evaluation,
      },
      opportunity: {
        modelName: opportunityArtifact.modelName,
        modelVersion: opportunityArtifact.modelVersion,
        artifactDigest: opportunityArtifact.artifactDigest,
        segmentAudit: opportunityArtifact.segmentAudit,
        splitAudit: opportunityArtifact.splitAudit,
        hyperparameters: opportunityArtifact.hyperparameters,
        coldStartNotice: opportunityArtifact.coldStartNotice,
        evaluation: opportunityArtifact.evaluation,
      },
    },
  };

  let paths = null;
  if (writeArtifacts) {
    const baseDir = resolveMlArtifactsDir(outDir);
    const verDir = join(baseDir, 'models', modelVersion);
    const intakePath = join(verDir, `${INTAKE_MODEL_NAME}-${modelVersion}-${intakeArtifact.artifactDigest.slice(0, 12)}.json`);
    const oppPath = join(verDir, `${OPPORTUNITY_MODEL_NAME}-${modelVersion}-${opportunityArtifact.artifactDigest.slice(0, 12)}.json`);
    const specPath = join(verDir, `feature-spec-${featureSpecDigest.slice(0, 12)}.json`);
    const reportPath = join(verDir, `training-report-${modelVersion}.json`);
    const latestManifestPath = join(baseDir, 'latest-bundle.json');

    writeJsonAtomic(intakePath, intakeArtifact, { pretty: false });
    writeJsonAtomic(oppPath, opportunityArtifact, { pretty: false });
    writeJsonAtomic(specPath, featureSpecManifest, { pretty: true });
    writeJsonAtomic(reportPath, report, { pretty: true });
    writeJsonAtomic(latestManifestPath, {
      updatedAt: completedAt,
      modelVersion,
      datasetSnapshotDigest: snapshot.datasetSnapshotDigest,
      featureSpecDigest,
      snapshotPath: resolvedSnapshotPath,
      intake: {
        modelName: intakeArtifact.modelName,
        modelVersion: intakeArtifact.modelVersion,
        artifactDigest: intakeArtifact.artifactDigest,
        artifactPath: intakePath,
        artifactUri: pathToFileURL(intakePath).href,
      },
      opportunity: {
        modelName: opportunityArtifact.modelName,
        modelVersion: opportunityArtifact.modelVersion,
        artifactDigest: opportunityArtifact.artifactDigest,
        artifactPath: oppPath,
        artifactUri: pathToFileURL(oppPath).href,
      },
      featureSpecPath: specPath,
      reportPath,
    }, { pretty: true });

    paths = {
      baseDir,
      snapshotPath: resolvedSnapshotPath,
      intakeArtifactPath: intakePath,
      opportunityArtifactPath: oppPath,
      featureSpecPath: specPath,
      reportPath,
      latestManifestPath,
    };
  }

  return {
    intakeArtifact,
    opportunityArtifact,
    featureSpecManifest,
    featureSpecDigest,
    datasetSnapshotDigest: snapshot.datasetSnapshotDigest,
    report,
    paths,
  };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === '--snapshot') args.snapshotPath = argv[++i];
    else if (tok === '--gateway-url') args.gatewayUrl = argv[++i];
    else if (tok === '--out-dir') args.outDir = argv[++i];
    else if (tok === '--version') args.modelVersion = argv[++i];
    else if (tok === '--token') args.token = argv[++i];
  }
  return args;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = parseArgs(process.argv.slice(2));
  const res = await runDualTrackTraining(args);
  console.log(JSON.stringify({
    ok: true,
    datasetSnapshotDigest: res.datasetSnapshotDigest,
    featureSpecDigest: res.featureSpecDigest,
    paths: res.paths,
    intake: {
      modelName: res.intakeArtifact.modelName,
      modelVersion: res.intakeArtifact.modelVersion,
      artifactDigest: res.intakeArtifact.artifactDigest,
      splitAudit: res.intakeArtifact.splitAudit,
      holdout: res.intakeArtifact.evaluation.holdout,
      holdoutDismissedSlice: res.intakeArtifact.evaluation.holdoutDismissedSlice,
      grouped5FoldCvAllPeers: res.intakeArtifact.evaluation.grouped5FoldCvAllPeers,
    },
    opportunity: {
      modelName: res.opportunityArtifact.modelName,
      modelVersion: res.opportunityArtifact.modelVersion,
      artifactDigest: res.opportunityArtifact.artifactDigest,
      segmentAudit: res.opportunityArtifact.segmentAudit,
      splitAudit: res.opportunityArtifact.splitAudit,
      coldStartNotice: res.opportunityArtifact.coldStartNotice,
      holdout: res.opportunityArtifact.evaluation.holdout,
      grouped5FoldCvCommercial: res.opportunityArtifact.evaluation.grouped5FoldCvCommercial,
    },
  }, null, 2));
}
