import { digestObject, scrubPiiText } from './common.mjs';

export const FEATURE_SPEC_VERSION = 'mdn-crm-dual-track-features-v1';

/**
 * Post-triage and heuristic-classifier fields that MUST NEVER be used as input
 * features for `crm-intake-priority-scorer` (strict anti-leakage guard).
 */
export const FORBIDDEN_INTAKE_LEAKAGE_FIELDS = Object.freeze([
  'triageState',
  'triageOutcome',
  'triageReason',
  'actionableSales',
  'confidence',
  'classifierMode',
  'proposedNextAction',
  'aipConsultationStatus',
  'aipRecommendedDisposition',
  'aipConsultationSummary',
  'target',
]);

/**
 * Target-defining fields that MUST NEVER be used as input features for
 * `crm-opportunity-priority-scorer` engagement propensity training.
 */
export const FORBIDDEN_OPPORTUNITY_LEAKAGE_FIELDS = Object.freeze([
  'stage',
  'winRate',
  'replyState',
  'cadenceStage',
  'outreachRepliedCount',
  'outreachReplyTransitionCount',
  'engaged',
  'target',
]);

const INTAKE_CHANNELS = Object.freeze(['wechat', 'feishu_im', 'feishu_mail', 'gmail']);
const INTAKE_DIRECTIONS = Object.freeze(['inbound', 'outbound', 'bidirectional']);
const INTAKE_REL_CLASSES = Object.freeze([
  'lead',
  'existing_client',
  'vendor_partner',
  'internal',
  'service',
  'ads',
  'personal',
  'unknown',
  'ambiguous',
  'delivery_issue',
]);
const INTAKE_REPLY_STATES = Object.freeze(['awaiting_reply', 'replied', 'no_reply_needed']);
const INTAKE_COLLATERAL_INTENTS = Object.freeze(['none', 'company_intro', 'case_study', 'pitch_deck', 'proposal']);
const ORG_ROLES = Object.freeze(['client', 'prospect', 'mixed', 'partner', 'vendor', 'internal']);
const ORG_STATUSES = Object.freeze([
  'target',
  'contacted',
  'proposal_sent',
  'negotiation',
  'signed',
  'paused',
  'churned',
  'active',
  'prospect',
]);
const OPP_STAGES = Object.freeze(['research', 'lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost']);
const OPP_ACTIVE_STAGES = new Set(['research', 'lead', 'qualified', 'proposal', 'negotiation']);
const COMMERCIAL_REL_CLASSES = new Set(['lead', 'existing_client', 'vendor_partner', 'delivery_issue']);

const SYSTEM_NOISE_RE =
  /首次登录|passkey|验证码|verification\s*code|one-time\s*password|security\s*alert|登录提醒|密码重置|reset\s*your\s*password|no-?reply|unsubscribe|退订|系统通知|自动回复/i;
const COMMERCIAL_INTENT_RE =
  /咨询|顾问|合作|方案|报价|合同|sow|pilot|试点|改造|培训|ai\s*native|ai原生|研发|团队|项目|需求|采购|预算|介绍|deck|案例|pitch|会议|约聊|沟通|对接/i;
const BOSS_MARKER_RE = /boss|直聘/i;
const JOB_INTERVIEW_TEXT_RE = /面试|求职|应聘|薪资|入职|转正|offer|简历|hc|岗位面试/i;
const INTERVIEW_ORG_CHANNELS = new Set(['招聘/面试', '邮件/招聘接触']);

const OPP_PIPELINE_TRACKS = Object.freeze(['client_sales', 'partner_ecosystem', 'fundraising_vc', 'internal_other']);
const OPP_TYPES = Object.freeze(['sales', 'channel', 'financing', 'recruiting', 'research']);
const OPP_SOURCE_SYSTEMS = Object.freeze([
  'operation_forge_crm',
  'social_job_leads',
  'crm_sales_signal',
  'feishu_task',
  'mdn_operator_confirmation',
]);
const OPP_PRICING_STATUSES = Object.freeze(['unpriced', 'indicative', 'quoted', 'contracted']);
const OPP_CONFIRMATION_STATES = Object.freeze(['provisional', 'confirmed']);

function logNorm(value, maxVal) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return 0;
  const clamped = Math.max(0, Math.min(maxVal, Number(value)));
  return Math.log1p(clamped) / Math.log1p(maxVal);
}

function diffHours(laterIso, earlierIso) {
  const a = Date.parse(laterIso || '');
  const b = Date.parse(earlierIso || '');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, (a - b) / 3_600_000);
}

// ---------------------------------------------------------------------------
// Track 1: CommunicationIntake Labels, Point-in-Time History & Features
// ---------------------------------------------------------------------------

/**
 * Derive ground-truth supervised label for CommunicationIntake with explicit
 * handling of human-dismissed and human-approved consultation overrides.
 */
export function deriveIntakeLabel(record) {
  const t = record?.target || record || {};
  const triageState = t.triageState ?? null;
  const actionableSales = Boolean(t.actionableSales);
  const consultStatus = t.aipConsultationStatus ?? null;
  const consultDisp = t.aipRecommendedDisposition ?? null;

  if (consultStatus === 'dismissed') {
    return { label: 0, labelReason: 'human_dismissed_override', isHumanOverride: true };
  }
  if (consultStatus === 'approved' && consultDisp === 'archive_noise') {
    return { label: 0, labelReason: 'human_approved_archive_noise', isHumanOverride: true };
  }
  if (consultStatus === 'approved' && consultDisp === 'submit_sales_signal') {
    return { label: 1, labelReason: 'human_approved_sales_signal', isHumanOverride: true };
  }
  if (actionableSales || triageState === 'signal_submitted' || triageState === 'decision_escalated') {
    return {
      label: 1,
      labelReason: actionableSales ? 'actionable_sales' : triageState,
      isHumanOverride: false,
    };
  }
  if (triageState === 'archived_noise') {
    return { label: 0, labelReason: 'archived_noise', isHumanOverride: false };
  }
  return { label: null, labelReason: 'unlabeled_ingested', isHumanOverride: false };
}

/**
 * Compute strictly point-in-time historical `peerFingerprint` activity (ts_prior < ts_current).
 * Uses ONLY pre-triage observable attributes (never label/triageState/actionableSales).
 */
export function computePointInTimePeerHistory(intakes) {
  const indexed = intakes.map((item, idx) => ({
    idx,
    id: String(item.id || idx),
    peerGroupKey: String(item.peerGroupKey || 'peer_missing'),
    tsMs: Number.isFinite(Date.parse(item.occurredAt || '')) ? Date.parse(item.occurredAt) : 0,
    sellerSide: Boolean(item.sellerSide),
    isInbound: item.direction === 'inbound' || item.direction === 'bidirectional' || Boolean(item.lastInboundAt),
    hasOrg: Boolean(item.matchedOrganizationId || item.hasMatchedOrganization),
    hasOpp: Boolean(item.matchedOpportunityId || item.hasMatchedOpportunity),
  }));

  // Sort chronologically by (tsMs, id)
  indexed.sort((a, b) => (a.tsMs - b.tsMs) || a.id.localeCompare(b.id));

  const historyByIdx = new Array(intakes.length);
  const stateByPeer = new Map();

  // Process in timestamp batches so same-millisecond events never leak into each other
  let i = 0;
  while (i < indexed.length) {
    const batchTs = indexed[i].tsMs;
    const batch = [];
    while (i < indexed.length && indexed[i].tsMs === batchTs) {
      batch.push(indexed[i]);
      i += 1;
    }

    // First emit point-in-time stats strictly from prior timestamps
    for (const row of batch) {
      const st = stateByPeer.get(row.peerGroupKey);
      if (!st || st.count === 0) {
        historyByIdx[row.idx] = {
          priorPeerMessageCount: 0,
          priorPeerSellerSideRate: 0.5,
          priorPeerInboundRate: 0.5,
          hoursSincePriorPeerMessage: null,
          priorPeerHasOrgLink: false,
          priorPeerHasOppLink: false,
        };
      } else {
        const hoursSince = st.lastTsMs > 0 && row.tsMs >= st.lastTsMs
          ? (row.tsMs - st.lastTsMs) / 3_600_000
          : null;
        historyByIdx[row.idx] = {
          priorPeerMessageCount: st.count,
          // Laplace-smoothed rates (Beta(1,1) prior)
          priorPeerSellerSideRate: (st.sellerSideCount + 1) / (st.count + 2),
          priorPeerInboundRate: (st.inboundCount + 1) / (st.count + 2),
          hoursSincePriorPeerMessage: hoursSince,
          priorPeerHasOrgLink: st.everOrgLinked,
          priorPeerHasOppLink: st.everOppLinked,
        };
      }
    }

    // Then advance running counters with this timestamp batch
    for (const row of batch) {
      let st = stateByPeer.get(row.peerGroupKey);
      if (!st) {
        st = {
          count: 0,
          sellerSideCount: 0,
          inboundCount: 0,
          lastTsMs: 0,
          everOrgLinked: false,
          everOppLinked: false,
        };
        stateByPeer.set(row.peerGroupKey, st);
      }
      st.count += 1;
      if (row.sellerSide) st.sellerSideCount += 1;
      if (row.isInbound) st.inboundCount += 1;
      if (row.tsMs > st.lastTsMs) st.lastTsMs = row.tsMs;
      if (row.hasOrg) st.everOrgLinked = true;
      if (row.hasOpp) st.everOppLinked = true;
    }
  }

  return historyByIdx;
}

/**
 * Build a clean pre-triage CommunicationIntake scoring payload from a sanitized
 * record + its point-in-time peer history. Strips all forbidden leakage fields.
 */
export function buildIntakeScoringInput(record, peerHistory = {}) {
  const occurredAt = record.occurredAt ?? null;
  const lastInboundAt = record.lastInboundAt ?? null;
  const lastOutboundAt = record.lastOutboundAt ?? null;

  const inboundLagHours = record.inboundLagHours ?? diffHours(occurredAt, lastInboundAt);
  const outboundLagHours = record.outboundLagHours ?? diffHours(occurredAt, lastOutboundAt);
  const inMs = Date.parse(lastInboundAt || '');
  const outMs = Date.parse(lastOutboundAt || '');
  const inboundAfterOutbound =
    typeof record.inboundAfterOutbound === 'boolean'
      ? record.inboundAfterOutbound
      : (Number.isFinite(inMs) && (!Number.isFinite(outMs) || inMs >= outMs));
  const unansweredInboundHours =
    record.unansweredInboundHours ??
    (inboundAfterOutbound ? diffHours(occurredAt, lastInboundAt) : null);

  return {
    intakeId: record.id ?? record.intakeId ?? undefined,
    channel: String(record.channel || 'unknown'),
    direction: record.direction ?? null,
    relationshipClass: String(record.relationshipClass || 'unknown'),
    sellerSide: Boolean(record.sellerSide),
    replyState: record.replyState ?? null,
    collateralIntent: record.collateralIntent ?? null,
    occurredAt,
    lastInboundAt,
    lastOutboundAt,
    topicSummary: scrubPiiText(record.topicSummaryScrubbed ?? record.topicSummary ?? ''),
    hasMatchedOrganization: Boolean(record.hasMatchedOrganization ?? record.matchedOrganizationId),
    hasMatchedOpportunity: Boolean(record.hasMatchedOpportunity ?? record.matchedOpportunityId),
    matchedOrgRole: record.matchedOrgRole ?? null,
    matchedOrgCustomerStatus: record.matchedOrgCustomerStatus ?? null,
    matchedOppStage: record.matchedOppStage ?? null,
    priorPeerMessageCount: Number(peerHistory.priorPeerMessageCount ?? record.priorPeerMessageCount ?? 0),
    priorPeerSellerSideRate: Number(peerHistory.priorPeerSellerSideRate ?? record.priorPeerSellerSideRate ?? 0.5),
    priorPeerInboundRate: Number(peerHistory.priorPeerInboundRate ?? record.priorPeerInboundRate ?? 0.5),
    hoursSincePriorPeerMessage:
      peerHistory.hoursSincePriorPeerMessage ?? record.hoursSincePriorPeerMessage ?? null,
    priorPeerHasOrgLink: Boolean(peerHistory.priorPeerHasOrgLink ?? record.priorPeerHasOrgLink ?? false),
    priorPeerHasOppLink: Boolean(peerHistory.priorPeerHasOppLink ?? record.priorPeerHasOppLink ?? false),
    inboundLagHours,
    outboundLagHours,
    inboundAfterOutbound,
    unansweredInboundHours,
    hasProjectKey: Boolean(record.hasProjectKey ?? (record.projectKey && String(record.projectKey).trim())),
  };
}

/**
 * Extract structured (non-TF-IDF) numeric features for `crm-intake-priority-scorer`.
 * Deterministic, bounded, and strictly free of any post-triage leakage fields.
 */
export function extractIntakeStructuredFeatures(rawInput) {
  const input = buildIntakeScoringInput(rawInput);
  const f = {};

  // Categorical one-hots
  const ch = INTAKE_CHANNELS.includes(input.channel) ? input.channel : 'other';
  for (const v of [...INTAKE_CHANNELS, 'other']) f[`ch:${v}`] = ch === v ? 1 : 0;

  const dir = input.direction && INTAKE_DIRECTIONS.includes(input.direction) ? input.direction : 'missing';
  for (const v of [...INTAKE_DIRECTIONS, 'missing']) f[`dir:${v}`] = dir === v ? 1 : 0;

  const rel = INTAKE_REL_CLASSES.includes(input.relationshipClass) ? input.relationshipClass : 'unknown';
  for (const v of INTAKE_REL_CLASSES) f[`rel:${v}`] = rel === v ? 1 : 0;

  const rep = input.replyState && INTAKE_REPLY_STATES.includes(input.replyState) ? input.replyState : 'missing';
  for (const v of [...INTAKE_REPLY_STATES, 'missing']) f[`rep:${v}`] = rep === v ? 1 : 0;

  const col = input.collateralIntent && INTAKE_COLLATERAL_INTENTS.includes(input.collateralIntent)
    ? input.collateralIntent
    : (input.collateralIntent ? 'other' : 'missing');
  for (const v of [...INTAKE_COLLATERAL_INTENTS, 'other', 'missing']) f[`col:${v}`] = col === v ? 1 : 0;

  const orgRole = input.matchedOrgRole && ORG_ROLES.includes(input.matchedOrgRole) ? input.matchedOrgRole : 'missing';
  for (const v of [...ORG_ROLES, 'missing']) f[`orgRole:${v}`] = orgRole === v ? 1 : 0;

  const orgStatus = input.matchedOrgCustomerStatus && ORG_STATUSES.includes(input.matchedOrgCustomerStatus)
    ? input.matchedOrgCustomerStatus
    : 'missing';
  for (const v of [...ORG_STATUSES, 'missing']) f[`orgStatus:${v}`] = orgStatus === v ? 1 : 0;

  const oppStage = input.matchedOppStage && OPP_STAGES.includes(input.matchedOppStage)
    ? input.matchedOppStage
    : 'missing';
  for (const v of [...OPP_STAGES, 'missing']) f[`oppStage:${v}`] = oppStage === v ? 1 : 0;

  // Binary & continuous pre-triage signals
  const seller = input.sellerSide ? 1 : 0;
  const hasOrg = input.hasMatchedOrganization ? 1 : 0;
  const hasOpp = input.hasMatchedOpportunity ? 1 : 0;
  const hasActiveOpp = OPP_ACTIVE_STAGES.has(oppStage) ? 1 : 0;
  const isCommercialRel = COMMERCIAL_REL_CLASSES.has(rel) ? 1 : 0;
  const hasCollateralReq = input.collateralIntent && input.collateralIntent !== 'none' ? 1 : 0;
  const topicText = scrubPiiText(input.topicSummary || '');

  f['num:sellerSide'] = seller;
  f['num:hasMatchedOrg'] = hasOrg;
  f['num:hasMatchedOpp'] = hasOpp;
  f['num:hasActiveOpp'] = hasActiveOpp;
  f['num:hasProjectKey'] = input.hasProjectKey ? 1 : 0;
  f['num:hasLastInbound'] = input.lastInboundAt ? 1 : 0;
  f['num:hasLastOutbound'] = input.lastOutboundAt ? 1 : 0;
  f['num:inboundAfterOutbound'] = input.inboundAfterOutbound ? 1 : 0;
  f['num:hasInboundLag'] = input.inboundLagHours !== null ? 1 : 0;
  f['num:logInboundLagHours'] = logNorm(input.inboundLagHours, 720);
  f['num:hasOutboundLag'] = input.outboundLagHours !== null ? 1 : 0;
  f['num:logOutboundLagHours'] = logNorm(input.outboundLagHours, 720);
  f['num:logUnansweredInboundHours'] = logNorm(input.unansweredInboundHours, 720);
  f['num:logPriorPeerMsgCount'] = logNorm(input.priorPeerMessageCount, 500);
  f['num:priorPeerSellerSideRate'] = Math.max(0, Math.min(1, Number(input.priorPeerSellerSideRate ?? 0.5)));
  f['num:priorPeerInboundRate'] = Math.max(0, Math.min(1, Number(input.priorPeerInboundRate ?? 0.5)));
  f['num:hasPriorPeer'] = input.priorPeerMessageCount > 0 ? 1 : 0;
  f['num:logHoursSincePriorPeer'] = logNorm(input.hoursSincePriorPeerMessage, 720);
  f['num:priorPeerHasOrgLink'] = input.priorPeerHasOrgLink ? 1 : 0;
  f['num:priorPeerHasOppLink'] = input.priorPeerHasOppLink ? 1 : 0;
  f['num:logTopicLen'] = logNorm(topicText.length, 600);
  f['num:hasCommercialKeyword'] = COMMERCIAL_INTENT_RE.test(topicText) ? 1 : 0;
  f['num:hasSystemNoiseKeyword'] = SYSTEM_NOISE_RE.test(topicText) ? 1 : 0;
  f['num:hasCollateralReq'] = hasCollateralReq;

  // Pre-triage domain interactions
  f['ix:seller_x_commercialRel'] = seller * isCommercialRel;
  f['ix:seller_x_hasOrg'] = seller * hasOrg;
  f['ix:seller_x_hasOpp'] = seller * hasOpp;
  f['ix:seller_x_activeOpp'] = seller * hasActiveOpp;
  f['ix:commercialRel_x_awaitingReply'] = isCommercialRel * (rep === 'awaiting_reply' ? 1 : 0);
  f['ix:commercialRel_x_collateral'] = isCommercialRel * hasCollateralReq;
  f['ix:commercialRel_x_keyword'] = isCommercialRel * f['num:hasCommercialKeyword'];
  f['ix:nonCommercialRel_or_nonSeller'] = (!seller || ['ads', 'personal', 'service', 'internal'].includes(rel)) ? 1 : 0;

  return f;
}

// ---------------------------------------------------------------------------
// Lightweight Bilingual CJK/Latin Char & Word N-Gram TF-IDF
// ---------------------------------------------------------------------------

const LATIN_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'are', 'was', 'were',
  'have', 'has', 'had', 'not', 'but', 'you', 'your', 'our', 'can', 'will',
  'com', 'www', 'http', 'https', 'null', 'none', 'undefined',
]);

export function tokenizeBilingualNgrams(rawText) {
  const scrubbed = scrubPiiText(rawText || '').toLowerCase();
  if (!scrubbed) return [];
  const tokens = [];

  // 1. Latin word 1-grams and 2-grams
  const latinWords = (scrubbed.match(/[a-z][a-z0-9_-]{1,24}/g) || []).filter(
    w => !LATIN_STOPWORDS.has(w) && !w.startsWith('__'),
  );
  for (let i = 0; i < latinWords.length; i += 1) {
    tokens.push(`w:${latinWords[i]}`);
    if (i + 1 < latinWords.length) {
      tokens.push(`w2:${latinWords[i]}_${latinWords[i + 1]}`);
    }
  }

  // 2. CJK character 2-grams and 3-grams within contiguous Chinese spans
  const cjkSpans = scrubbed.match(/[\u4e00-\u9fff]{2,}/g) || [];
  for (const span of cjkSpans) {
    const chars = [...span];
    for (let i = 0; i + 1 < chars.length; i += 1) {
      tokens.push(`c2:${chars[i]}${chars[i + 1]}`);
      if (i + 2 < chars.length) {
        tokens.push(`c3:${chars[i]}${chars[i + 1]}${chars[i + 2]}`);
      }
    }
  }

  return tokens;
}

/**
 * Fit a privacy-preserving bilingual TF-IDF vectorizer strictly on training documents.
 * Enforces `minPeerGroupDf >= 2` (when sufficient distinct peer groups exist) so no
 * individual peer/customer-specific identifier or name can enter the model vocabulary.
 */
export function fitBilingualTfidf(trainDocs, {
  maxVocab = 250,
  minDocDf = 2,
  minPeerGroupDf = 2,
  maxDocFreqRatio = 0.85,
} = {}) {
  const nDocs = trainDocs.length;
  if (nDocs === 0) {
    return { vocabulary: [], idf: {}, config: { maxVocab, minDocDf, minPeerGroupDf, maxDocFreqRatio } };
  }

  const distinctPeers = new Set(trainDocs.map(d => d.peerGroupKey || 'peer_missing'));
  const effectiveMinPeerDf = distinctPeers.size >= minPeerGroupDf ? minPeerGroupDf : 1;

  const docFreq = new Map();
  const posDocFreq = new Map();
  const peerFreq = new Map();
  let totalPos = 0;

  for (const doc of trainDocs) {
    if (doc.label === 1) totalPos += 1;
    const uniqueTokens = new Set(tokenizeBilingualNgrams(doc.text));
    const peerKey = doc.peerGroupKey || 'peer_missing';
    for (const tok of uniqueTokens) {
      docFreq.set(tok, (docFreq.get(tok) || 0) + 1);
      if (doc.label === 1) posDocFreq.set(tok, (posDocFreq.get(tok) || 0) + 1);
      let peers = peerFreq.get(tok);
      if (!peers) {
        peers = new Set();
        peerFreq.set(tok, peers);
      }
      peers.add(peerKey);
    }
  }

  const maxAllowedDf = Math.max(minDocDf, Math.floor(nDocs * maxDocFreqRatio));
  const basePosRate = (totalPos + 1) / (nDocs + 2);

  const candidates = [];
  for (const [tok, df] of docFreq.entries()) {
    const pDf = peerFreq.get(tok)?.size ?? 0;
    if (df < minDocDf || df > maxAllowedDf) continue;
    if (pDf < effectiveMinPeerDf) continue;

    // Score terms by smoothed log-odds discrimination * log(1 + peerDf) so
    // cross-peer informative bilingual n-grams are selected cleanly
    const posDf = posDocFreq.get(tok) || 0;
    const pGivenTok = (posDf + 1) / (df + 2);
    const separation = Math.abs(Math.log(pGivenTok / (1 - pGivenTok)) - Math.log(basePosRate / (1 - basePosRate)));
    const support = Math.log1p(df) * Math.log1p(pDf);
    candidates.push({
      tok,
      df,
      pDf,
      score: separation * support + 0.05 * support,
    });
  }

  candidates.sort((a, b) => (b.score - a.score) || a.tok.localeCompare(b.tok));
  const selected = candidates.slice(0, maxVocab);

  const vocabulary = selected.map(c => c.tok).sort();
  const idf = {};
  for (const tok of vocabulary) {
    const df = docFreq.get(tok) || 1;
    idf[tok] = Math.log((1 + nDocs) / (1 + df)) + 1;
  }

  return {
    vocabulary,
    idf,
    config: { maxVocab, minDocDf, minPeerGroupDf: effectiveMinPeerDf, maxDocFreqRatio },
  };
}

export function transformBilingualTfidf(rawText, vectorizer, { scale = 1.0 } = {}) {
  const out = {};
  if (!vectorizer || !vectorizer.vocabulary?.length) return out;
  const idf = vectorizer.idf || {};
  const tokens = tokenizeBilingualNgrams(rawText);
  if (tokens.length === 0) return out;

  const counts = new Map();
  for (const tok of tokens) {
    if (Object.hasOwn(idf, tok)) {
      counts.set(tok, (counts.get(tok) || 0) + 1);
    }
  }
  if (counts.size === 0) return out;

  let normSq = 0;
  const weighted = [];
  for (const [tok, count] of counts.entries()) {
    const val = (1 + Math.log(count)) * idf[tok];
    weighted.push([tok, val]);
    normSq += val * val;
  }
  const norm = Math.sqrt(normSq);
  if (norm <= 0) return out;

  for (const [tok, val] of weighted) {
    out[`tfidf:${tok}`] = (val / norm) * scale;
  }
  return out;
}

export function buildIntakeFeatureVector(rawInput, vectorizer, { tfidfScale = 1.0 } = {}) {
  const structured = extractIntakeStructuredFeatures(rawInput);
  const text = rawInput.topicSummaryScrubbed ?? rawInput.topicSummary ?? '';
  const tfidf = transformBilingualTfidf(text, vectorizer, { scale: tfidfScale });
  return { ...structured, ...tfidf };
}

// ---------------------------------------------------------------------------
// Track 2: Opportunity + OutreachThread Segmentation & Cold-Start Features
// ---------------------------------------------------------------------------

/**
 * Explicitly separate historical BOSS / job-interview `lost` records and
 * `recruiting` leads from B2B commercial opportunities.
 */
export function classifyOpportunitySegment(opp) {
  const stage = String(opp.stage || 'lead');
  const sourceSystem = String(opp.sourceSystem || '');
  const pipelineTrack = opp.pipelineTrack ?? null;
  const opportunityType = opp.opportunityType ?? null;
  const orgSourceChannel = opp.orgSourceChannel ?? null;
  const text = scrubPiiText(`${opp.contextTextScrubbed ?? opp.contextText ?? ''} ${opp.name ?? ''} ${opp.nextAction ?? ''}`);

  const hasBoss = BOSS_MARKER_RE.test(`${orgSourceChannel || ''} ${text}`);
  const isInterviewChannel = Boolean(orgSourceChannel && INTERVIEW_ORG_CHANNELS.has(orgSourceChannel));
  const hasInterviewText = JOB_INTERVIEW_TEXT_RE.test(text);

  if (
    stage === 'lost' &&
    (isInterviewChannel || (sourceSystem === 'operation_forge_crm' && (hasBoss || hasInterviewText)))
  ) {
    return {
      commercialSegment: hasBoss ? 'historical_boss_interview_lost' : 'historical_interview_lost',
      isHistoricalJobInterviewLost: true,
      isRecruitingPipeline: false,
    };
  }

  if (opportunityType === 'recruiting' || (pipelineTrack === 'internal_other' && sourceSystem === 'social_job_leads')) {
    return {
      commercialSegment: 'recruiting_pipeline',
      isHistoricalJobInterviewLost: false,
      isRecruitingPipeline: true,
    };
  }

  return {
    commercialSegment: 'b2b_commercial',
    isHistoricalJobInterviewLost: false,
    isRecruitingPipeline: false,
  };
}

/**
 * Build an Opportunity scoring input object from a sanitized Opportunity record
 * plus its linked OutreachThreads, OutreachThreadStateLogs, CommunicationIntakes, and Evidences.
 */
export function buildOpportunityScoringInput(opp, {
  outreachThreads = [],
  outreachStateLogs = [],
  linkedIntakes = [],
  linkedEvidences = [],
  referenceTimeIso,
} = {}) {
  const seg = classifyOpportunitySegment(opp);
  const nowMs = Number.isFinite(Date.parse(referenceTimeIso || ''))
    ? Date.parse(referenceTimeIso)
    : Date.now();

  const logsByThread = new Map();
  for (const l of outreachStateLogs) {
    const pid = l.processId;
    if (!pid) continue;
    let arr = logsByThread.get(pid);
    if (!arr) {
      arr = [];
      logsByThread.set(pid, arr);
    }
    arr.push(l);
  }

  let outreachRepliedCount = 0;
  let outreachClosedCount = 0;
  let outreachFollowUpDueCount = 0;
  let outreachTransitionCount = 0;
  let outreachReplyTransitionCount = 0;
  let outreachBidirectionalCount = 0;
  const channelSet = new Set();
  const touchTimestamps = [];

  if (opp.occurredAt) touchTimestamps.push(opp.occurredAt);
  if (opp.updatedAt) touchTimestamps.push(opp.updatedAt);

  for (const th of outreachThreads) {
    const thLogs = logsByThread.get(th.id) || [];
    const replyLogs = thLogs.filter(l => l.newState === 'replied').length;
    outreachTransitionCount += thLogs.length;
    outreachReplyTransitionCount += replyLogs;
    if (th.replyState === 'replied' || replyLogs > 0) outreachRepliedCount += 1;
    if (th.replyState === 'closed') outreachClosedCount += 1;
    if (th.replyState === 'follow_up_due') outreachFollowUpDueCount += 1;
    if (th.direction === 'bidirectional') outreachBidirectionalCount += 1;
    if (th.channel) channelSet.add(th.channel);
    if (th.lastInboundAt) touchTimestamps.push(th.lastInboundAt);
    if (th.lastOutboundAt) touchTimestamps.push(th.lastOutboundAt);
    if (th.updatedAt) touchTimestamps.push(th.updatedAt);
  }

  let linkedSellerSideIntakeCount = 0;
  for (const ci of linkedIntakes) {
    if (ci.sellerSide) linkedSellerSideIntakeCount += 1;
    if (ci.channel) channelSet.add(ci.channel);
    if (ci.occurredAt) touchTimestamps.push(ci.occurredAt);
  }

  for (const ev of linkedEvidences) {
    if (ev.occurredAt) touchTimestamps.push(ev.occurredAt);
  }

  const validMs = touchTimestamps.map(t => Date.parse(t)).filter(Number.isFinite);
  const lastTouchMs = validMs.length ? Math.max(...validMs) : null;
  const createdMs = Date.parse(opp.occurredAt || opp.recordedAt || '');

  const amountNum = opp.amount !== null && opp.amount !== undefined && Number.isFinite(Number(opp.amount))
    ? Number(opp.amount)
    : null;
  // Rough USD normalization when currency is CNY/RMB
  const amountUsdApprox = amountNum === null
    ? null
    : (String(opp.currency || '').toUpperCase() === 'CNY' ? amountNum / 7.2 : amountNum);

  return {
    opportunityId: opp.id ?? opp.opportunityId ?? undefined,
    stage: String(opp.stage || 'lead'),
    pipelineTrack: opp.pipelineTrack ?? null,
    opportunityType: opp.opportunityType ?? null,
    sourceSystem: opp.sourceSystem ?? null,
    pricingStatus: opp.pricingStatus ?? null,
    confirmationState: opp.confirmationState ?? null,
    salesFollowUpOwned: Boolean(opp.salesFollowUpOwned),
    hasAmount: Boolean(opp.hasAmount ?? (amountNum !== null)),
    amountUsdApprox,
    hasNextAction: Boolean(opp.hasNextAction ?? (opp.nextAction && String(opp.nextAction).trim())),
    hasNextActionDue: Boolean(opp.hasNextActionDue ?? (opp.nextActionDue && String(opp.nextActionDue).trim())),
    orgRole: opp.orgRole ?? null,
    orgCustomerStatus: opp.orgCustomerStatus ?? null,
    orgSourceChannel: opp.orgSourceChannel ?? null,
    commercialSegment: seg.commercialSegment,
    isHistoricalJobInterviewLost: seg.isHistoricalJobInterviewLost,
    isRecruitingPipeline: seg.isRecruitingPipeline,
    outreachThreadCount: outreachThreads.length,
    outreachRepliedCount,
    outreachClosedCount,
    outreachFollowUpDueCount,
    outreachTransitionCount,
    outreachReplyTransitionCount,
    outreachBidirectionalCount,
    outreachChannels: [...channelSet].sort(),
    linkedIntakeCount: linkedIntakes.length,
    linkedSellerSideIntakeCount,
    linkedEvidenceCount: linkedEvidences.length || (opp.evidenceIds?.length ?? 0),
    daysSinceLastTouch: lastTouchMs !== null ? Math.max(0, (nowMs - lastTouchMs) / 86_400_000) : null,
    ageDays: Number.isFinite(createdMs) ? Math.max(0, (nowMs - createdMs) / 86_400_000) : null,
    contextText: scrubPiiText(opp.contextTextScrubbed ?? opp.contextText ?? ''),
  };
}

/**
 * Extract STRICTLY LEAK-FREE pre-outcome features for Track 2 engagement propensity.
 * Notice: NEVER uses `stage`, `replyState`, `cadenceStage`, `outreachRepliedCount`,
 * or `outreachReplyTransitionCount` as features, preventing target leakage!
 */
export function extractOpportunityPropensityFeatures(input) {
  const f = {};
  const track = input.pipelineTrack && OPP_PIPELINE_TRACKS.includes(input.pipelineTrack)
    ? input.pipelineTrack
    : 'missing';
  for (const v of [...OPP_PIPELINE_TRACKS, 'missing']) f[`track:${v}`] = track === v ? 1 : 0;

  const oppType = input.opportunityType && OPP_TYPES.includes(input.opportunityType)
    ? input.opportunityType
    : 'missing';
  for (const v of [...OPP_TYPES, 'missing']) f[`oppType:${v}`] = oppType === v ? 1 : 0;

  const src = input.sourceSystem && OPP_SOURCE_SYSTEMS.includes(input.sourceSystem)
    ? input.sourceSystem
    : 'other';
  for (const v of [...OPP_SOURCE_SYSTEMS, 'other']) f[`src:${v}`] = src === v ? 1 : 0;

  const pricing = input.pricingStatus && OPP_PRICING_STATUSES.includes(input.pricingStatus)
    ? input.pricingStatus
    : 'missing';
  for (const v of [...OPP_PRICING_STATUSES, 'missing']) f[`pricing:${v}`] = pricing === v ? 1 : 0;

  const conf = input.confirmationState && OPP_CONFIRMATION_STATES.includes(input.confirmationState)
    ? input.confirmationState
    : 'missing';
  for (const v of [...OPP_CONFIRMATION_STATES, 'missing']) f[`conf:${v}`] = conf === v ? 1 : 0;

  const orgRole = input.orgRole && ORG_ROLES.includes(input.orgRole) ? input.orgRole : 'missing';
  for (const v of [...ORG_ROLES, 'missing']) f[`orgRole:${v}`] = orgRole === v ? 1 : 0;

  const orgStatus = input.orgCustomerStatus && ORG_STATUSES.includes(input.orgCustomerStatus)
    ? input.orgCustomerStatus
    : 'missing';
  for (const v of [...ORG_STATUSES, 'missing']) f[`orgStatus:${v}`] = orgStatus === v ? 1 : 0;

  const channels = new Set(Array.isArray(input.outreachChannels) ? input.outreachChannels : []);
  f['chan:feishu_im'] = channels.has('feishu_im') ? 1 : 0;
  f['chan:feishu_mail'] = channels.has('feishu_mail') ? 1 : 0;
  f['chan:wechat'] = channels.has('wechat') ? 1 : 0;
  f['chan:multiChannel'] = channels.size >= 2 ? 1 : 0;

  const orgSrcCh = String(input.orgSourceChannel || '');
  f['orgSrc:warmReferral'] = /朋友|介绍|老客|引荐|活动|社群|官网|用户补充/.test(orgSrcCh) ? 1 : 0;
  f['orgSrc:calendarOrInbound'] = /日历|沟通|邮件|飞书|微信/.test(orgSrcCh) ? 1 : 0;
  f['orgSrc:socialCold'] = input.sourceSystem === 'social_job_leads' ? 1 : 0;

  const threadCount = Number(input.outreachThreadCount || 0);
  const intakeCount = Number(input.linkedIntakeCount || 0);
  const sellerIntakeCount = Number(input.linkedSellerSideIntakeCount || 0);
  const evCount = Number(input.linkedEvidenceCount || 0);
  const text = scrubPiiText(input.contextText || '');

  f['num:salesFollowUpOwned'] = input.salesFollowUpOwned ? 1 : 0;
  f['num:hasAmount'] = input.hasAmount ? 1 : 0;
  f['num:logAmountUsd'] = logNorm(input.amountUsdApprox, 200_000);
  f['num:hasNextAction'] = input.hasNextAction ? 1 : 0;
  f['num:hasNextActionDue'] = input.hasNextActionDue ? 1 : 0;
  f['num:hasOutreachThread'] = threadCount > 0 ? 1 : 0;
  f['num:logOutreachThreadCount'] = logNorm(threadCount, 10);
  f['num:hasLinkedIntake'] = intakeCount > 0 ? 1 : 0;
  f['num:logLinkedIntakeCount'] = logNorm(intakeCount, 50);
  f['num:linkedSellerIntakeRatio'] = intakeCount > 0 ? Math.min(1, sellerIntakeCount / intakeCount) : 0;
  f['num:logLinkedEvidenceCount'] = logNorm(evCount, 20);
  f['num:recencyScore'] = input.daysSinceLastTouch !== null && input.daysSinceLastTouch !== undefined
    ? Math.exp(-Math.max(0, Number(input.daysSinceLastTouch)) / 14)
    : 0.25;
  f['num:logAgeDays'] = logNorm(input.ageDays, 180);
  f['num:hasCommercialKeyword'] = COMMERCIAL_INTENT_RE.test(text) ? 1 : 0;
  f['num:isDirectCrmOrSignal'] =
    ['operation_forge_crm', 'crm_sales_signal', 'mdn_operator_confirmation'].includes(src) ? 1 : 0;

  return f;
}

export function buildFeatureSpecManifest({ intakeVectorizer, intakeFeatureNames, opportunityFeatureNames }) {
  const manifest = {
    featureSpecVersion: FEATURE_SPEC_VERSION,
    antiLeakagePolicy: {
      forbiddenIntakeFields: [...FORBIDDEN_INTAKE_LEAKAGE_FIELDS],
      forbiddenOpportunityFields: [...FORBIDDEN_OPPORTUNITY_LEAKAGE_FIELDS],
      pointInTimePeerHistory: 'strictly_prior_timestamps_only',
      tfidfMinPeerGroupDf: intakeVectorizer?.config?.minPeerGroupDf ?? 2,
      piiScrubbing: 'email_phone_url_wxid_long_numeric_masked',
    },
    intakeTrack: {
      structuredFeatureCount: intakeFeatureNames.filter(n => !n.startsWith('tfidf:')).length,
      tfidfVocabSize: intakeVectorizer?.vocabulary?.length ?? 0,
      totalFeatures: intakeFeatureNames.length,
      featureNames: [...intakeFeatureNames].sort(),
    },
    opportunityTrack: {
      totalFeatures: opportunityFeatureNames.length,
      featureNames: [...opportunityFeatureNames].sort(),
      commercialSegments: [
        'b2b_commercial',
        'historical_boss_interview_lost',
        'historical_interview_lost',
        'recruiting_pipeline',
      ],
    },
  };
  return {
    manifest,
    featureSpecDigest: digestObject(manifest),
  };
}
