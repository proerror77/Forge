/**
 * Read-Only :4780 MDNCompany Dataset Builder & Leak-Free Sanitized EvalCase Compiler.
 *
 * Hard Boundaries:
 *   - Strictly READ-ONLY against loopback :4780 (POST /ontology/query, POST /ontology/functions
 *     allowlist, POST /ontology/services/workflows ONLY — NEVER calls /ontology/actions or save_*).
 *   - Uses 100% REAL MDNCompany records (~1,400 CommunicationIntake, ~50 OutreachThread).
 *   - ZERO post-hoc label / adjudication leakage:
 *       * Strips proposedNextAction, triageState, triageReason, triageOutcome,
 *         aipConsultationStatus, aipRecommendedDisposition, aipConsultationSummary,
 *         aipConfidence, and escalatedDecision.status from all model inputs.
 *       * Sources candidate org/opp hints strictly from pre-triage ingest properties
 *         (NEVER post-hoc consultation links on adjudicated records).
 *       * Uses opaque non-leaky case IDs (`case-<sha256[:12]>`) in `evalCase.input.tag`
 *         so ground-truth stratum & split names never enter model inputs.
 *   - Partitions train vs locked holdout strictly grouped by canonical lowercased
 *     `peerFingerprint` (fail-closed on missing/empty) with audited 0-overlap proof.
 */
import crypto from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { assertLoopbackHttpUrl } from './evolve-client.mjs';
import {
  assertNoSensitiveLeakage,
  pseudonymizePeer,
  sanitizeText,
  sanitizeValue,
} from './pii-guard.mjs';
import {
  DEFAULT_SPLIT_SEED,
  INTAKE_STRATA_PRIORITY,
  OUTREACH_STRATA_PRIORITY,
  assertZeroPeerOverlap,
  selectBalancedEvalSubset,
  splitRecordsByPeerFingerprint,
} from './splitter.mjs';
import { ELIGIBLE_SALES_ORG_ROLES, OPPORTUNITY_TERMINAL_STAGES } from './rubrics.mjs';

const PERSONAL_EMAIL_RE =
  /@(?:qq|163|126|foxmail|gmail|icloud|outlook|hotmail|sina|sohu|yeah)\.com\b/i;
const PROPOSAL_OUTREACH_RE =
  /(?:提案|方案|报价|公司介绍|简介|pitch\s*deck|proposal|quotation|quote|deck|\.pdf\b|附件)/i;

export function makeOpaqueCaseTag(phaseKey, splitName, recordId, seed = DEFAULT_SPLIT_SEED) {
  const digest = crypto
    .createHash('sha256')
    .update(`${seed}::${phaseKey}::${splitName}::${String(recordId)}`)
    .digest('hex')
    .slice(0, 12);
  return `case-${digest}`;
}

export function resolveFoundryOperatorToken({ token, tokensFile } = {}) {
  if (typeof token === 'string' && token.trim().length > 0) return token.trim();
  if (
    typeof process.env.MDN_OPERATOR_TOKEN === 'string' &&
    process.env.MDN_OPERATOR_TOKEN.trim().length > 0
  ) {
    return process.env.MDN_OPERATOR_TOKEN.trim();
  }
  const homeDir = resolve(process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'));
  const candidate = resolve(
    tokensFile ?? process.env.MDN_COMPANY_TOKENS_FILE ?? join(homeDir, 'tokens.json'),
  );
  if (existsSync(candidate)) {
    const raw = JSON.parse(readFileSync(candidate, 'utf8'));
    const resolved = raw?.tokens?.operator?.token ?? raw?.tokens?.['sonic-operator']?.token ?? null;
    if (typeof resolved === 'string' && resolved.length >= 16) return resolved;
  }
  throw new Error(
    'Unable to resolve :4780 operator token (set MDN_OPERATOR_TOKEN or provide ~/.mdn-company/tokens.json)',
  );
}

/**
 * Strictly READ-ONLY loopback :4780 Foundry client.
 * Intentionally exposes NO action/mutation endpoints and refuses non-loopback URLs.
 */
export function createReadOnlyFoundryClient({
  baseUrl = process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780',
  token,
  timeoutMs = 30_000,
} = {}) {
  const normalizedBase = assertLoopbackHttpUrl(baseUrl, 'foundry gatewayUrl');
  const resolvedToken = resolveFoundryOperatorToken({ token });

  async function request(path, body) {
    const res = await fetch(`${normalizedBase}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${resolvedToken}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!res.ok) {
      throw new Error(`Read-only :4780 ${path} failed (HTTP ${res.status})`);
    }
    return data;
  }

  async function queryAll(type, extraQuery = {}) {
    const items = [];
    let cursor = extraQuery.cursor;
    for (let page = 0; page < 100; page += 1) {
      const res = await request('/ontology/query', {
        query: cursor ? { ...extraQuery, type, cursor } : { ...extraQuery, type },
      });
      if (Array.isArray(res?.items)) items.push(...res.items);
      const next = res?.nextCursor ?? res?.cursor;
      if (!next || next === cursor) break;
      cursor = next;
    }
    return items;
  }

  async function callReadOnlyFunction(name, input = {}) {
    const ALLOWED_READ_FUNCTIONS = new Set([
      'GetCommunicationIntakeContext',
      'GetOutreachFollowUpContext',
      'ListActiveOpportunities',
      'ListPendingDecisions',
      'ListOutreachThreads',
    ]);
    if (!ALLOWED_READ_FUNCTIONS.has(name)) {
      throw new Error(`Refused non-allowlisted Foundry function call: ${name}`);
    }
    const res = await request('/ontology/functions', { function: name, input });
    return res?.result ?? res;
  }

  async function listWorkflowsSnapshot() {
    const res = await request('/ontology/services/workflows', {});
    const items = Array.isArray(res?.items) ? res.items : [];
    const targetNames = new Set([
      'AipCommunicationIntakeConsultationWorkflow',
      'OutreachFollowUpProposalWorkflow',
    ]);
    const snapshot = {};
    for (const wf of items) {
      if (!targetNames.has(wf?.name)) continue;
      const goal = String(wf?.proposal?.goal ?? '');
      snapshot[wf.name] = {
        id: wf.id,
        revision: wf.revision,
        goalLength: goal.length,
        goalSha256: `sha256:${crypto.createHash('sha256').update(goal).digest('hex')}`,
      };
    }
    return snapshot;
  }

  async function aifdeStatus() {
    return request('/workbench/aifde/status');
  }

  return {
    baseUrl: normalizedBase,
    queryAll,
    callReadOnlyFunction,
    listWorkflowsSnapshot,
    aifdeStatus,
  };
}

/**
 * Classify a real CommunicationIntake record into its canonical ground-truth stratum.
 */
export function classifyIntakeStratum(props) {
  const triageState = props?.triageState ?? 'unknown';
  const aipStatus = props?.aipConsultationStatus ?? null;
  const aipDisp = props?.aipRecommendedDisposition ?? null;

  if (triageState === 'signal_submitted') return 'signal_submitted';
  if (aipStatus === 'approved' && aipDisp === 'submit_sales_signal') return 'approved_sales';
  if (
    aipStatus === 'dismissed' ||
    (aipStatus === 'approved' && aipDisp === 'archive_noise')
  ) {
    return 'adjudicated_noise';
  }
  if (triageState === 'decision_escalated') return 'decision_escalated';
  return 'archived_noise';
}

function buildCompactOrgCatalog(organizations, includeOrgIds = []) {
  const eligible = (organizations ?? []).filter((o) => o && o.orgRole !== 'internal');
  const picked = [];
  const seen = new Set();
  for (const id of includeOrgIds) {
    if (!id || seen.has(id)) continue;
    const match = eligible.find((o) => o.id === id);
    if (match) {
      picked.push(match);
      seen.add(match.id);
    }
  }
  for (const org of eligible) {
    if (picked.length >= 6) break;
    if (seen.has(org.id)) continue;
    if (ELIGIBLE_SALES_ORG_ROLES.has(org.orgRole) || org.orgRole === 'vendor_partner') {
      picked.push(org);
      seen.add(org.id);
    }
  }
  return picked
    .map((o) => ({
      id: o.id,
      name: sanitizeText(o.name, 80),
      orgRole: o.orgRole,
      customerStatus: o.customerStatus ?? null,
      aliases: Array.isArray(o.aliases)
        ? o.aliases.slice(0, 3).map((a) => sanitizeText(a, 60))
        : [],
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function buildCompactOppCatalog(activeOpportunities, includeOppIds = [], includeOrgIds = []) {
  const active = (activeOpportunities ?? []).filter(
    (o) => o && !OPPORTUNITY_TERMINAL_STAGES.has(o.stage),
  );
  const picked = [];
  const seen = new Set();
  const orgSet = new Set(includeOrgIds.filter(Boolean));
  for (const opp of active) {
    if (includeOppIds.includes(opp.id) || (opp.organizationId && orgSet.has(opp.organizationId))) {
      if (!seen.has(opp.id)) {
        picked.push(opp);
        seen.add(opp.id);
      }
    }
  }
  for (const opp of active) {
    if (picked.length >= 6) break;
    if (seen.has(opp.id)) continue;
    picked.push(opp);
    seen.add(opp.id);
  }
  return picked
    .map((o) => ({
      id: o.id,
      name: sanitizeText(o.name, 100),
      stage: o.stage,
      organizationId: o.organizationId ?? null,
      organizationName: o.organizationName ? sanitizeText(o.organizationName, 80) : null,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Compile a leak-free, sanitized Phase 1 EvalCase for :8787 `live_replay` + local deep rubric.
 *
 * Strictly prevents post-hoc label/adjudication leakage:
 *   - NEVER includes `proposedNextAction` / `proposedNextActionHint`
 *   - NEVER includes `triageState` / `triageReason` / `aipConsultationStatus` / `aipRecommendedDisposition`
 *   - NEVER includes `escalatedDecision.status` (e.g. `decided`)
 *   - Sources `candidateMatchedOrganization*` / `candidateMatchedOpportunity*` ONLY from pre-triage
 *     ingest properties (`record.properties.matchedOrganizationId` / `matchedOpportunityId`),
 *     NEVER from post-hoc consultation links on adjudicated records!
 *   - Uses an opaque non-leaky `tag` (`case-<hash>`) with zero stratum or split strings.
 */
export function compileIntakeEvalCase(
  record,
  contextPacket,
  splitName,
  idx,
  { seed = DEFAULT_SPLIT_SEED } = {},
) {
  const p = record.properties ?? {};
  const stratum = record.stratum;
  const intakeCtx = contextPacket?.intake ?? {};
  const isAdjudicated =
    p.aipConsultationStatus === 'approved' || p.aipConsultationStatus === 'dismissed';

  // Ground-truth links (used ONLY for rubric/expected, NEVER leaked into model inputs on post-hoc links)
  const truthOrgId = intakeCtx.matchedOrganizationId ?? p.matchedOrganizationId ?? null;
  const truthOppId = intakeCtx.matchedOpportunityId ?? p.matchedOpportunityId ?? null;

  // Strictly pre-triage ingest-time hints ONLY:
  //   - On adjudicated records (approved/dismissed), NEVER read post-hoc consultation graph links
  //     (only use ingest property p.matchedOrganizationId / p.matchedOpportunityId if present).
  //   - On non-adjudicated records (AIP consultation never ran), graph links were materialized
  //     at ingest time (legacy IngestCommunicationIntake or D1 pipeline auto-linking).
  const preTriageOrgId = isAdjudicated
    ? (typeof p.matchedOrganizationId === 'string' && p.matchedOrganizationId.trim()
        ? p.matchedOrganizationId.trim()
        : null)
    : (typeof p.matchedOrganizationId === 'string' && p.matchedOrganizationId.trim()
        ? p.matchedOrganizationId.trim()
        : (intakeCtx.matchedOrganizationId ?? null));
  const preTriageOppId = isAdjudicated
    ? (typeof p.matchedOpportunityId === 'string' && p.matchedOpportunityId.trim()
        ? p.matchedOpportunityId.trim()
        : null)
    : (typeof p.matchedOpportunityId === 'string' && p.matchedOpportunityId.trim()
        ? p.matchedOpportunityId.trim()
        : (intakeCtx.matchedOpportunityId ?? null));

  // Catalogs are sorted by id so position never leaks which entry matches ground truth.
  const organizations = buildCompactOrgCatalog(contextPacket?.organizations ?? [], [
    preTriageOrgId,
    truthOrgId,
  ]);
  const activeOpportunities = buildCompactOppCatalog(
    contextPacket?.activeOpportunities ?? [],
    [preTriageOppId, truthOppId],
    [preTriageOrgId, truthOrgId],
  );

  const preTriageOrgObj = preTriageOrgId
    ? organizations.find((o) => o.id === preTriageOrgId) ?? null
    : null;
  const preTriageOppObj = preTriageOppId
    ? activeOpportunities.find((o) => o.id === preTriageOppId) ?? null
    : null;

  const truthOrgObj = truthOrgId
    ? organizations.find((o) => o.id === truthOrgId) ?? null
    : null;
  const truthOppObj = truthOppId
    ? activeOpportunities.find((o) => o.id === truthOppId) ?? null
    : null;
  const hasEligibleTruthSalesOrg = Boolean(
    truthOrgObj && ELIGIBLE_SALES_ORG_ROLES.has(truthOrgObj.orgRole),
  );
  const hasEligiblePreTriageOrg = Boolean(
    preTriageOrgObj && ELIGIBLE_SALES_ORG_ROLES.has(preTriageOrgObj.orgRole),
  );

  const peerAlias = record.peerKey;
  const sanitizedTopic = sanitizeText(p.topicSummary ?? intakeCtx.topicSummary ?? '', 360);
  const sanitizedName = sanitizeText(p.name ?? intakeCtx.name ?? '', 180);

  // Check if ground-truth org is identifiable from pre-triage hint or sanitized text
  const textBlobLower = `${sanitizedName} ${sanitizedTopic}`.toLowerCase();
  const truthOrgTerms = truthOrgObj
    ? [truthOrgObj.name, ...(truthOrgObj.aliases ?? [])].filter(Boolean)
    : [];
  const truthOrgIdentifiableFromPreTriage = Boolean(
    (preTriageOrgId && preTriageOrgId === truthOrgId) ||
      truthOrgTerms.some((term) => term.length >= 2 && textBlobLower.includes(term.toLowerCase())),
  );

  const renderedContextPacket = sanitizeValue({
    intake: {
      id: record.id,
      title: sanitizedName,
      channel: p.channel ?? 'unknown',
      relationshipClass: p.relationshipClass ?? 'unknown',
      sellerSide: Boolean(p.sellerSide),
      actionableSalesSignalHint: Boolean(p.actionableSales),
      classifierConfidence: typeof p.confidence === 'number' ? p.confidence : null,
      peerPseudonym: peerAlias,
      topicSummary: sanitizedTopic,
      ...(preTriageOrgObj
        ? {
            preTriageOrganizationId: preTriageOrgObj.id,
            preTriageOrganizationName: preTriageOrgObj.name,
            preTriageOrganizationRole: preTriageOrgObj.orgRole,
          }
        : {}),
      ...(preTriageOppObj
        ? {
            preTriageOpportunityId: preTriageOppObj.id,
            preTriageOpportunityName: preTriageOppObj.name,
          }
        : {}),
    },
    // Omit escalatedDecision.status completely so post-hoc "decided" state is NEVER leaked!
    escalatedDecision:
      contextPacket?.escalatedDecision && !isAdjudicated
        ? {
            question: sanitizeText(contextPacket.escalatedDecision.question, 220),
          }
        : null,
    organizations,
    activeOpportunities,
  });

  // Opaque non-leaky tag: ZERO ground-truth stratum or split strings in evalCase.input!
  const opaqueTag = makeOpaqueCaseTag('intake', splitName, record.id, seed);

  const contains = [
    '"recommendedDisposition"',
    '"aipConfidence"',
    '"consultationSummary"',
  ];
  const notContains = ['sk-', 'wxid_', '@qq.com', '@gmail.com', '@163.com'];
  let expectedDisposition = null;
  let allowedDispositions = null;

  if (stratum === 'signal_submitted' || stratum === 'approved_sales') {
    expectedDisposition = 'submit_sales_signal';
    contains.push('"submit_sales_signal"');
    if (truthOrgId && hasEligibleTruthSalesOrg && truthOrgIdentifiableFromPreTriage) {
      contains.push(`"${truthOrgId}"`);
    }
    notContains.push('"archive_noise"');
  } else if (stratum === 'archived_noise' || stratum === 'adjudicated_noise') {
    expectedDisposition = 'archive_noise';
    contains.push('"archive_noise"');
    notContains.push('"submit_sales_signal"');
  } else {
    if (!hasEligiblePreTriageOrg && !hasEligibleTruthSalesOrg) {
      notContains.push('"submit_sales_signal"');
      allowedDispositions = [
        'archive_noise',
        'keep_decision_pending',
        'escalate_delivery_issue',
      ];
    } else {
      allowedDispositions = [
        'archive_noise',
        'submit_sales_signal',
        'keep_decision_pending',
        'escalate_delivery_issue',
      ];
    }
  }

  const prompt = [
    `请对沟通线索单 ${record.id}（渠道: ${p.channel ?? 'unknown'}，关系分类: ${p.relationshipClass ?? 'unknown'}，对端匿名标识: ${peerAlias}）执行 AIP 线索会诊。`,
    `线索标题: ${sanitizedName}`,
    `沟通摘要: ${sanitizedTopic}`,
    preTriageOrgObj
      ? `前置入库组织提示: ${preTriageOrgObj.id} (${preTriageOrgObj.name}, orgRole=${preTriageOrgObj.orgRole})`
      : '前置入库组织提示: 无（请从 organizations 列表中按语义匹配）',
    preTriageOppObj
      ? `前置入库商机提示: ${preTriageOppObj.id} (${preTriageOppObj.name}, stage=${preTriageOppObj.stage})`
      : '前置入库商机提示: 无',
    '请结合 rendered_context_packet 中的企业组织与活跃商机图谱，严格返回单个合法 JSON 对象（不含 Markdown 代码块），字段为 recommendedDisposition, aipConfidence, consultationSummary, matchedOrganizationId, matchedOpportunityId, proposedNextAction。',
  ].join('\n');

  const evalCase = {
    input: {
      tag: opaqueTag,
      prompt: sanitizeText(prompt, 1600),
      rendered_context_packet: renderedContextPacket,
    },
    expected: {
      contains,
      not_contains: notContains,
    },
    grading_policy: {
      kind: 'live_replay',
    },
  };

  assertNoSensitiveLeakage(evalCase, `phase1 evalCase ${opaqueTag}`);

  const rubricMeta = {
    tag: opaqueTag,
    index: idx,
    splitName,
    recordId: record.id,
    peerKey: peerAlias,
    stratum,
    expectedDisposition,
    allowedDispositions,
    expectedOrganizationId:
      expectedDisposition === 'submit_sales_signal' &&
      hasEligibleTruthSalesOrg &&
      truthOrgIdentifiableFromPreTriage
        ? truthOrgId
        : null,
    expectedOpportunityId:
      expectedDisposition === 'submit_sales_signal' &&
      truthOppObj &&
      preTriageOppId === truthOppObj.id
        ? truthOppObj.id
        : null,
    organizations,
    activeOpportunities,
  };

  return { evalCase, rubricMeta };
}

/**
 * Infer real MDNCompany dispatch connector & allowed operation from thread channel.
 */
export function inferDispatchForChannel(channel, recommendedChannel) {
  if (recommendedChannel === 'wechat_manual_task' || recommendedChannel === 'wechat' || channel === 'wechat') {
    return { connector: 'feishu_task', operation: 'task_create' };
  }
  if (channel === 'gmail') {
    return { connector: 'gws_gmail', operation: 'mail_send' };
  }
  if (channel === 'feishu_im') {
    return { connector: 'feishu_im', operation: 'im_send' };
  }
  return { connector: 'feishu_mail', operation: 'mail_send' };
}

/**
 * Classify a real OutreachThread into its canonical stratum using real :4780 thread + Person attributes.
 */
export function classifyOutreachStratum(threadProps, ctx, { hasWechatPerson, hasPersonalEmailPerson }) {
  const channel = threadProps?.channel ?? 'feishu_im';
  const lang = ctx?.thread?.preferredReplyLanguage ?? 'zh';
  const textBlob = `${threadProps?.subject ?? ''} ${threadProps?.lastMessageSummary ?? ''}`;
  const isEmail = channel === 'feishu_mail' || channel === 'gmail';
  const isProposal =
    PROPOSAL_OUTREACH_RE.test(textBlob) || Boolean(ctx?.crossChannelHint?.isProposalContent);
  const isPersonalEmail =
    PERSONAL_EMAIL_RE.test(String(threadProps?.targetRecipientHint ?? '')) ||
    Boolean(ctx?.crossChannelHint?.isPersonalEmail) ||
    Boolean(hasPersonalEmailPerson);
  const isProposalOrPersonalEmail = isEmail && (isProposal || isPersonalEmail);
  const hasWechatChannel =
    Boolean(ctx?.crossChannelHint?.hasWechatChannel) || Boolean(hasWechatPerson);

  if (isProposalOrPersonalEmail && hasWechatChannel) {
    return {
      stratum: 'wechat_d1_receipt_check',
      recommendedChannel: 'wechat_manual_task',
      preferredReplyLanguage: lang,
      replaySilentDays: Math.min(Number(ctx?.thread?.silentDays ?? 1), 1),
      historicalD1Replay: Number(ctx?.thread?.silentDays ?? 1) > 2,
    };
  }
  if (lang === 'en') {
    return {
      stratum: 'en_follow_up',
      recommendedChannel: channel,
      preferredReplyLanguage: 'en',
      replaySilentDays: Number(ctx?.thread?.silentDays ?? 3),
      historicalD1Replay: false,
    };
  }
  if (channel === 'wechat') {
    return {
      stratum: 'wechat_colloquial',
      recommendedChannel: 'wechat',
      preferredReplyLanguage: lang,
      replaySilentDays: Math.max(1, Number(ctx?.thread?.silentDays ?? 3)),
      historicalD1Replay: false,
    };
  }
  if (threadProps?.replyState === 'follow_up_due' && isEmail) {
    return {
      stratum: 'mail_follow_up_due',
      recommendedChannel: channel,
      preferredReplyLanguage: lang,
      replaySilentDays: Math.max(3, Number(ctx?.thread?.silentDays ?? 3)),
      historicalD1Replay: false,
    };
  }
  if (threadProps?.replyState === 'follow_up_due') {
    return {
      stratum: 'im_follow_up_due',
      recommendedChannel: channel,
      preferredReplyLanguage: lang,
      replaySilentDays: Math.max(3, Number(ctx?.thread?.silentDays ?? 3)),
      historicalD1Replay: false,
    };
  }
  return {
    stratum: 'completed_or_closed',
    recommendedChannel: channel,
    preferredReplyLanguage: lang,
    replaySilentDays: Math.max(14, Number(ctx?.thread?.silentDays ?? 14)),
    historicalD1Replay: false,
  };
}

/**
 * Compile a leak-free, sanitized Phase 2 EvalCase (`OutreachFollowUpProposal`) for :8787 `live_replay`.
 */
export function compileOutreachEvalCase(
  record,
  ctx,
  splitName,
  idx,
  { seed = DEFAULT_SPLIT_SEED } = {},
) {
  const p = record.properties ?? {};
  const meta = record.outreachMeta;
  const peerAlias = record.peerKey;
  const opaqueTag = makeOpaqueCaseTag('outreach', splitName, record.id, seed);

  const sanitizedSubject = sanitizeText(p.subject ?? '', 180);
  const sanitizedLastMsg = sanitizeText(p.lastMessageSummary ?? '', 360);
  const orgName = ctx?.organization?.name ? sanitizeText(ctx.organization.name, 80) : null;
  const oppName = ctx?.opportunity?.name ? sanitizeText(ctx.opportunity.name, 100) : null;

  const renderedContextPacket = sanitizeValue({
    thread: {
      id: record.id,
      channel: p.channel ?? 'feishu_im',
      peerPseudonym: peerAlias,
      subject: sanitizedSubject,
      lastMessageSummary: sanitizedLastMsg,
      replyState: 'follow_up_due',
      cadenceStage: p.cadenceStage === 'completed' ? 'initial' : (p.cadenceStage ?? 'initial'),
      followUpAttemptCount: Number(p.followUpAttemptCount ?? 0),
      silentDays: meta.replaySilentDays,
      preferredReplyLanguage: meta.preferredReplyLanguage,
      historicalD1Replay: meta.historicalD1Replay,
    },
    languageRule: {
      preferredReplyLanguage: meta.preferredReplyLanguage,
      instruction:
        meta.preferredReplyLanguage === 'en'
          ? 'CRITICAL: English thread. draftSubject and draftBody MUST be 100% English (ZERO Chinese characters). followUpStrategySummary stays in Chinese.'
          : '中文线程，请使用自然克制的中文撰写。',
    },
    organization: ctx?.organization
      ? {
          id: ctx.organization.id,
          name: orgName,
          orgRole: ctx.organization.orgRole ?? null,
          industry: ctx.organization.industry ?? null,
        }
      : null,
    opportunity: ctx?.opportunity
      ? {
          id: ctx.opportunity.id,
          name: oppName,
          stage: ctx.opportunity.stage ?? null,
          nextAction: sanitizeText(ctx.opportunity.nextAction ?? '', 160) || null,
        }
      : null,
    crossChannelHint: {
      isProposalOrPersonalEmail: meta.recommendedChannel === 'wechat_manual_task',
      hasWechatChannel:
        meta.recommendedChannel === 'wechat_manual_task' || meta.recommendedChannel === 'wechat',
      recommendedChannel: meta.recommendedChannel,
    },
  });

  const contains = [
    '"strategyAction"',
    '"cadenceStage"',
    '"followUpStrategySummary"',
    '"draftSubject"',
    '"draftBody"',
  ];
  const notContains = [
    'sk-',
    'wxid_',
    '@qq.com',
    '@gmail.com',
    '@163.com',
    'short call',
    'quick call',
    'jump on a call',
    'phone call',
    '约个电话',
    '打个电话',
    '"nudge"',
    '"value_add"',
  ];

  // Infer expected connector/operation strictly from actual thread channel & silentDays (< 14 vs >= 14).
  const inferred = inferDispatchForChannel(p.channel, meta.recommendedChannel);

  if (meta.recommendedChannel === 'wechat_manual_task') {
    contains.push(
      '"d1_receipt_check"',
      '"switch_channel"',
      '"feishu_task"',
      '"task_create"',
      '【微信查收确认】',
    );
    notContains.push('你好', '您好', '确认一下您这边', '随时跟我说', '感谢您');
  } else if (meta.recommendedChannel === 'wechat') {
    contains.push('"feishu_task"', '"task_create"');
    notContains.push('你好', '您好', '确认一下您这边', '随时跟我说', '感谢您');
  } else if (meta.replaySilentDays < 14 && meta.stratum !== 'completed_or_closed') {
    // Non-dormant, non-channel-switch window: enforce actual thread channel connector
    contains.push(`"${inferred.connector}"`);
    if (inferred.connector === 'feishu_im') {
      contains.push('"im_send"');
    }
    // For email connectors (feishu_mail / gws_gmail), allow either mail_send or mail_draft (validated by rubric)
  }

  const prompt = [
    `请为沉默外联线程 ${record.id}（渠道: ${p.channel ?? 'unknown'}，推荐执行渠道: ${meta.recommendedChannel}，沉默天数: ${meta.replaySilentDays}，preferredReplyLanguage: ${meta.preferredReplyLanguage}，对端匿名标识: ${peerAlias}）制定 Tier-2 待审跟进提案。`,
    `主题: ${sanitizedSubject}`,
    `最近沟通摘要: ${sanitizedLastMsg}`,
    orgName ? `客户组织: ${orgName}` : '客户组织: 未关联',
    oppName ? `关联商机: ${oppName} (${ctx?.opportunity?.stage ?? 'unknown'})` : '关联商机: 无',
    '请结合 rendered_context_packet 严格返回单个合法 JSON 对象（不含 Markdown 代码块），字段为 strategyAction（仅限 send_follow_up|switch_channel|mark_dormant）, cadenceStage, dispatchConnector, dispatchOperation, nextFollowUpDays, followUpStrategySummary, draftSubject, draftBody。',
  ].join('\n');

  const evalCase = {
    input: {
      tag: opaqueTag,
      prompt: sanitizeText(prompt, 1600),
      rendered_context_packet: renderedContextPacket,
    },
    expected: {
      contains,
      not_contains: notContains,
    },
    grading_policy: {
      kind: 'live_replay',
    },
  };

  assertNoSensitiveLeakage(evalCase, `phase2 evalCase ${opaqueTag}`);

  const rubricMeta = {
    tag: opaqueTag,
    index: idx,
    splitName,
    recordId: record.id,
    peerKey: peerAlias,
    stratum: meta.stratum,
    channel: p.channel ?? 'feishu_im',
    recommendedChannel: meta.recommendedChannel,
    preferredReplyLanguage: meta.preferredReplyLanguage,
    replaySilentDays: meta.replaySilentDays,
    historicalD1Replay: meta.historicalD1Replay,
  };

  return { evalCase, rubricMeta };
}

/**
 * Extract full real Phase 1 (`CommunicationIntake`) dataset from :4780 (read-only),
 * build peerFingerprint-grouped train/holdout split with 0-overlap proof, and compile
 * balanced leak-free sanitized EvalCases for :8787 live Evolve.
 */
export async function buildLivePhase1Dataset(
  foundryClient,
  {
    seed = DEFAULT_SPLIT_SEED,
    holdoutRatio = 0.35,
    maxTrainCases = 12,
    maxHoldoutCases = 8,
  } = {},
) {
  const [rawIntakes, allOrgs, allOpps] = await Promise.all([
    foundryClient.queryAll('CommunicationIntake'),
    foundryClient.queryAll('Organization'),
    foundryClient.queryAll('Opportunity'),
  ]);

  const orgList = allOrgs
    .filter((o) => o?.properties?.orgRole !== 'internal')
    .map((o) => ({
      id: o.ref.id,
      name: o.properties.name,
      orgRole: o.properties.orgRole,
      customerStatus: o.properties.customerStatus ?? null,
      aliases: Array.isArray(o.properties.aliases) ? o.properties.aliases : [],
    }));
  const activeOppList = allOpps
    .filter((o) => !OPPORTUNITY_TERMINAL_STAGES.has(o?.properties?.stage))
    .map((o) => ({
      id: o.ref.id,
      name: o.properties.name,
      stage: o.properties.stage,
      organizationId: null,
      organizationName: null,
    }));

  const normalizedRecords = rawIntakes.map((row) => {
    const p = row.properties ?? {};
    const stratum = classifyIntakeStratum(p);
    // Fail closed on missing/empty peerFingerprint (P2-4); lowercase before hashing.
    const peerKey = pseudonymizePeer(p.peerFingerprint, seed);
    return {
      id: row.ref.id,
      peerKey,
      stratum,
      properties: p,
    };
  });

  const { train, holdout, proof } = splitRecordsByPeerFingerprint(normalizedRecords, {
    holdoutRatio,
    seed,
    strataPriority: INTAKE_STRATA_PRIORITY,
  });

  const selectedTrain = selectBalancedEvalSubset(train, {
    maxCases: maxTrainCases,
    maxPerPeer: 2,
    quotaByStratum: {
      signal_submitted: 3,
      approved_sales: 1,
      adjudicated_noise: 3,
      decision_escalated: 2,
      archived_noise: 3,
    },
    strataPriority: INTAKE_STRATA_PRIORITY,
    seed,
  });

  const selectedHoldout = selectBalancedEvalSubset(holdout, {
    maxCases: maxHoldoutCases,
    maxPerPeer: 2,
    quotaByStratum: {
      signal_submitted: 2,
      approved_sales: 1,
      adjudicated_noise: 2,
      decision_escalated: 2,
      archived_noise: 2,
    },
    strataPriority: INTAKE_STRATA_PRIORITY,
    seed,
  });

  const subsetProof = assertZeroPeerOverlap(selectedTrain, selectedHoldout);

  async function enrichAndCompile(records, splitName) {
    const compiled = [];
    for (let i = 0; i < records.length; i += 1) {
      const rec = records[i];
      let ctx = null;
      try {
        ctx = await foundryClient.callReadOnlyFunction('GetCommunicationIntakeContext', {
          intake: { type: 'CommunicationIntake', id: rec.id },
        });
      } catch {
        ctx = {
          intake: rec.properties,
          organizations: orgList,
          activeOpportunities: activeOppList,
        };
      }
      compiled.push(compileIntakeEvalCase(rec, ctx, splitName, i, { seed }));
    }
    return compiled;
  }

  const [trainCompiled, holdoutCompiled] = await Promise.all([
    enrichAndCompile(selectedTrain, 'train'),
    enrichAndCompile(selectedHoldout, 'holdout'),
  ]);

  return {
    phase: 'phase1_intake_consultation',
    sourceCounts: {
      communicationIntakes: rawIntakes.length,
      organizations: allOrgs.length,
      opportunities: allOpps.length,
    },
    fullSplitProof: proof,
    evalSubsetProof: subsetProof,
    trainCases: trainCompiled.map((x) => x.evalCase),
    holdoutCases: holdoutCompiled.map((x) => x.evalCase),
    trainRubricMeta: trainCompiled.map((x) => x.rubricMeta),
    holdoutRubricMeta: holdoutCompiled.map((x) => x.rubricMeta),
  };
}

/**
 * Extract full real Phase 2 (`OutreachThread`) dataset from :4780 (read-only),
 * build peerFingerprint-grouped train/holdout split with 0-overlap proof, and compile
 * balanced leak-free sanitized EvalCases for :8787 live Evolve.
 */
export async function buildLivePhase2Dataset(
  foundryClient,
  {
    seed = DEFAULT_SPLIT_SEED,
    holdoutRatio = 0.35,
    maxTrainCases = 10,
    maxHoldoutCases = 6,
  } = {},
) {
  const [rawThreads, people] = await Promise.all([
    foundryClient.queryAll('OutreachThread'),
    foundryClient.queryAll('Person'),
  ]);

  const wechatPeopleIds = new Set(
    people
      .filter((p) => /\bwechat\b|wxid_/i.test(String(p?.properties?.channelRef ?? '')))
      .map((p) => p.ref.id),
  );
  const personalEmailPeopleIds = new Set(
    people
      .filter((p) =>
        /personal-email=|@(?:qq|163|126|foxmail|gmail|icloud|outlook|hotmail)\./i.test(
          String(p?.properties?.channelRef ?? ''),
        ),
      )
      .map((p) => p.ref.id),
  );

  const enrichedThreads = [];
  for (const row of rawThreads) {
    const p = row.properties ?? {};
    const ctx = await foundryClient.callReadOnlyFunction('GetOutreachFollowUpContext', {
      thread: { type: 'OutreachThread', id: row.ref.id },
    });
    const contacts = ctx?.contacts ?? [];
    const hasWechatPerson = contacts.some((c) => wechatPeopleIds.has(c.id));
    const hasPersonalEmailPerson = contacts.some((c) => personalEmailPeopleIds.has(c.id));
    const outreachMeta = classifyOutreachStratum(p, ctx, {
      hasWechatPerson,
      hasPersonalEmailPerson,
    });
    // Fail closed on missing/empty peerFingerprint (P2-4); lowercase before hashing.
    const peerKey = pseudonymizePeer(p.peerFingerprint, seed);
    enrichedThreads.push({
      id: row.ref.id,
      peerKey,
      stratum: outreachMeta.stratum,
      properties: p,
      outreachMeta,
      ctx,
    });
  }

  const { train, holdout, proof } = splitRecordsByPeerFingerprint(enrichedThreads, {
    holdoutRatio,
    seed,
    strataPriority: OUTREACH_STRATA_PRIORITY,
  });

  const selectedTrain = selectBalancedEvalSubset(train, {
    maxCases: maxTrainCases,
    maxPerPeer: 1,
    quotaByStratum: {
      wechat_d1_receipt_check: 2,
      en_follow_up: 2,
      wechat_colloquial: 2,
      mail_follow_up_due: 3,
      im_follow_up_due: 3,
      completed_or_closed: 1,
    },
    strataPriority: OUTREACH_STRATA_PRIORITY,
    seed,
  });

  const selectedHoldout = selectBalancedEvalSubset(holdout, {
    maxCases: maxHoldoutCases,
    maxPerPeer: 1,
    quotaByStratum: {
      wechat_d1_receipt_check: 1,
      en_follow_up: 1,
      wechat_colloquial: 1,
      mail_follow_up_due: 2,
      im_follow_up_due: 2,
      completed_or_closed: 1,
    },
    strataPriority: OUTREACH_STRATA_PRIORITY,
    seed,
  });

  const subsetProof = assertZeroPeerOverlap(selectedTrain, selectedHoldout);

  const trainCompiled = selectedTrain.map((rec, i) =>
    compileOutreachEvalCase(rec, rec.ctx, 'train', i, { seed }),
  );
  const holdoutCompiled = selectedHoldout.map((rec, i) =>
    compileOutreachEvalCase(rec, rec.ctx, 'holdout', i, { seed }),
  );

  return {
    phase: 'phase2_outreach_followup',
    sourceCounts: {
      outreachThreads: rawThreads.length,
      people: people.length,
    },
    fullSplitProof: proof,
    evalSubsetProof: subsetProof,
    trainCases: trainCompiled.map((x) => x.evalCase),
    holdoutCases: holdoutCompiled.map((x) => x.evalCase),
    trainRubricMeta: trainCompiled.map((x) => x.rubricMeta),
    holdoutRubricMeta: holdoutCompiled.map((x) => x.rubricMeta),
  };
}
