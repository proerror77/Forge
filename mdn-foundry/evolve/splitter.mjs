/**
 * Zero-Leakage peerFingerprint-Grouped Stratified Train / Locked Holdout Splitter.
 *
 * Guarantees:
 *   1. Every record sharing a canonical `peerFingerprint` is assigned atomically to
 *      EITHER `train` OR `holdout` — NEVER split across both (0 peer overlap).
 *   2. Peers are grouped by their highest-priority stratum so every real class is
 *      represented in both train and locked holdout whenever >= 2 peers exist.
 *   3. Assignment is 100% deterministic given `(seed, holdoutRatio, strataPriority)`.
 *   4. Independent `assertZeroPeerOverlap(train, holdout)` produces an auditable proof
 *      including SHA-256 split digest.
 */
import crypto from 'node:crypto';

export const DEFAULT_SPLIT_SEED = 'mdncompany-crm-evolve-v1';

export const INTAKE_STRATA_PRIORITY = Object.freeze([
  'signal_submitted',
  'approved_sales',
  'adjudicated_noise',
  'decision_escalated',
  'archived_noise',
]);

export const OUTREACH_STRATA_PRIORITY = Object.freeze([
  'wechat_d1_receipt_check',
  'en_follow_up',
  'wechat_colloquial',
  'mail_follow_up_due',
  'im_follow_up_due',
  'completed_or_closed',
]);

function stablePeerHash(peerKey, seed) {
  return crypto
    .createHash('sha256')
    .update(`${seed}::${peerKey}`)
    .digest('hex');
}

function getCanonicalPeerKey(record) {
  const key = record?.peerKey ?? record?.peerFingerprintHash ?? record?.peerFingerprint;
  const trimmed = String(key ?? '').trim();
  if (!trimmed) {
    throw new Error(
      `Record ${record?.id ?? '(unknown)'} is missing canonical peerFingerprint/peerKey; refusing ungrouped split`,
    );
  }
  return trimmed;
}

function countByStratum(records) {
  const counts = {};
  for (const rec of records) {
    const s = String(rec?.stratum ?? 'unknown');
    counts[s] = (counts[s] ?? 0) + 1;
  }
  return counts;
}

/**
 * Verifies strict 0 peerFingerprint overlap between train and holdout sets.
 */
export function assertZeroPeerOverlap(trainRecords, holdoutRecords) {
  const trainPeers = new Set(trainRecords.map(getCanonicalPeerKey));
  const holdoutPeers = new Set(holdoutRecords.map(getCanonicalPeerKey));
  const overlapPeers = [];
  for (const peer of trainPeers) {
    if (holdoutPeers.has(peer)) overlapPeers.push(peer);
  }
  if (overlapPeers.length > 0) {
    throw new Error(
      `Data leakage detected: ${overlapPeers.length} peerFingerprint(s) appear in both train and holdout`,
    );
  }
  const canonicalAssignment = [
    ...[...trainPeers].sort().map((p) => `T:${p}`),
    ...[...holdoutPeers].sort().map((p) => `H:${p}`),
  ].join('\n');
  const splitDigest = `sha256:${crypto
    .createHash('sha256')
    .update(canonicalAssignment)
    .digest('hex')}`;

  return {
    zeroOverlapVerified: true,
    overlapPeerCount: 0,
    overlapPeers: [],
    trainPeerCount: trainPeers.size,
    holdoutPeerCount: holdoutPeers.size,
    totalPeerCount: trainPeers.size + holdoutPeers.size,
    trainRecordCount: trainRecords.length,
    holdoutRecordCount: holdoutRecords.length,
    totalRecordCount: trainRecords.length + holdoutRecords.length,
    trainClassCounts: countByStratum(trainRecords),
    holdoutClassCounts: countByStratum(holdoutRecords),
    splitDigest,
  };
}

/**
 * Deterministically partition records into `{ train, holdout, proof }` grouped by
 * `peerFingerprint` and stratified by peer primary stratum.
 */
export function splitRecordsByPeerFingerprint(
  records,
  {
    holdoutRatio = 0.35,
    seed = DEFAULT_SPLIT_SEED,
    strataPriority = INTAKE_STRATA_PRIORITY,
  } = {},
) {
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error('Cannot split empty dataset');
  }
  if (!Number.isFinite(holdoutRatio) || holdoutRatio <= 0 || holdoutRatio >= 1) {
    throw new Error(`holdoutRatio must be in (0, 1), got ${holdoutRatio}`);
  }

  const priorityRank = new Map(strataPriority.map((name, idx) => [name, idx]));

  // 1. Group records by canonical peer key.
  const peerGroups = new Map();
  for (const record of records) {
    const peerKey = getCanonicalPeerKey(record);
    if (!peerGroups.has(peerKey)) {
      peerGroups.set(peerKey, []);
    }
    peerGroups.get(peerKey).push(record);
  }

  // 2. Bucket peers by their highest-priority stratum.
  const buckets = new Map();
  for (const [peerKey, groupRecords] of peerGroups.entries()) {
    let bestStratum = String(groupRecords[0]?.stratum ?? 'unknown');
    let bestRank = priorityRank.has(bestStratum) ? priorityRank.get(bestStratum) : Number.MAX_SAFE_INTEGER;
    for (const rec of groupRecords) {
      const s = String(rec?.stratum ?? 'unknown');
      const rank = priorityRank.has(s) ? priorityRank.get(s) : Number.MAX_SAFE_INTEGER;
      if (rank < bestRank || (rank === bestRank && s < bestStratum)) {
        bestRank = rank;
        bestStratum = s;
      }
    }
    if (!buckets.has(bestStratum)) buckets.set(bestStratum, []);
    buckets.get(bestStratum).push({
      peerKey,
      sortKey: stablePeerHash(peerKey, seed),
      records: groupRecords,
    });
  }

  // 3. Within each stratum bucket, deterministically assign peers to train vs holdout.
  const train = [];
  const holdout = [];
  const sortedBucketNames = [...buckets.keys()].sort((a, b) => {
    const ra = priorityRank.has(a) ? priorityRank.get(a) : Number.MAX_SAFE_INTEGER;
    const rb = priorityRank.has(b) ? priorityRank.get(b) : Number.MAX_SAFE_INTEGER;
    return ra - rb || a.localeCompare(b);
  });

  for (const bucketName of sortedBucketNames) {
    const peers = buckets.get(bucketName).sort((a, b) => a.sortKey.localeCompare(b.sortKey));
    const n = peers.length;
    // When only 1 peer exists in a stratum, assign to train if we already have holdout peers elsewhere,
    // or deterministically place in train so optimization can learn the rule; when >= 2 peers exist,
    // guarantee at least 1 peer in holdout AND at least 1 peer in train.
    const holdoutCount =
      n <= 1 ? 0 : Math.min(n - 1, Math.max(1, Math.round(n * holdoutRatio)));
    const trainCount = n - holdoutCount;

    for (let i = 0; i < n; i += 1) {
      const target = i < trainCount ? train : holdout;
      target.push(...peers[i].records);
    }
  }

  if (holdout.length === 0 && peerGroups.size >= 2) {
    // Fallback if every bucket had size 1: move the last deterministic peer from train into holdout.
    const allTrainPeers = [...new Set(train.map(getCanonicalPeerKey))].sort((a, b) =>
      stablePeerHash(a, seed).localeCompare(stablePeerHash(b, seed)),
    );
    const movedPeer = allTrainPeers[allTrainPeers.length - 1];
    const remainingTrain = [];
    for (const rec of train) {
      if (getCanonicalPeerKey(rec) === movedPeer) holdout.push(rec);
      else remainingTrain.push(rec);
    }
    train.length = 0;
    train.push(...remainingTrain);
  }

  const proof = assertZeroPeerOverlap(train, holdout);
  return { train, holdout, proof };
}

/**
 * Select a balanced, per-peer-capped evaluation subset from a single split (`train` or `holdout`)
 * so no single high-volume peer dominates the :8787 live_replay score, while preserving
 * coverage across all strata present in that split.
 */
export function selectBalancedEvalSubset(
  splitRecords,
  {
    maxCases = 12,
    maxPerPeer = 1,
    quotaByStratum = {},
    strataPriority = INTAKE_STRATA_PRIORITY,
    seed = DEFAULT_SPLIT_SEED,
  } = {},
) {
  if (!Array.isArray(splitRecords) || splitRecords.length === 0) return [];
  const selected = [];
  const selectedIds = new Set();
  const peerUseCount = new Map();

  const sortDeterministically = (arr) =>
    [...arr].sort((a, b) => {
      const ha = stablePeerHash(`${getCanonicalPeerKey(a)}::${a.id}`, seed);
      const hb = stablePeerHash(`${getCanonicalPeerKey(b)}::${b.id}`, seed);
      return ha.localeCompare(hb);
    });

  const canTake = (rec) => {
    if (selected.length >= maxCases) return false;
    if (selectedIds.has(rec.id)) return false;
    const pk = getCanonicalPeerKey(rec);
    return (peerUseCount.get(pk) ?? 0) < maxPerPeer;
  };

  const take = (rec) => {
    selected.push(rec);
    selectedIds.add(rec.id);
    const pk = getCanonicalPeerKey(rec);
    peerUseCount.set(pk, (peerUseCount.get(pk) ?? 0) + 1);
  };

  // Pass 1: honor per-stratum quotas in priority order, spreading across distinct peers first.
  for (const stratum of strataPriority) {
    const quota = quotaByStratum[stratum] ?? 0;
    if (quota <= 0) continue;
    const candidates = sortDeterministically(
      splitRecords.filter((r) => r.stratum === stratum),
    );
    let takenForStratum = 0;
    // Prefer peers not yet used in this stratum.
    const usedPeersInStratum = new Set();
    for (const rec of candidates) {
      if (takenForStratum >= quota || selected.length >= maxCases) break;
      const pk = getCanonicalPeerKey(rec);
      if (usedPeersInStratum.has(pk) || !canTake(rec)) continue;
      take(rec);
      usedPeersInStratum.add(pk);
      takenForStratum += 1;
    }
    // Second sweep within stratum if quota still unmet and maxPerPeer > 1.
    for (const rec of candidates) {
      if (takenForStratum >= quota || selected.length >= maxCases) break;
      if (!canTake(rec)) continue;
      take(rec);
      takenForStratum += 1;
    }
  }

  // Pass 2: round-robin remaining strata up to maxCases.
  if (selected.length < maxCases) {
    const allSorted = sortDeterministically(splitRecords);
    for (const rec of allSorted) {
      if (selected.length >= maxCases) break;
      if (!canTake(rec)) continue;
      take(rec);
    }
  }

  return selected;
}
