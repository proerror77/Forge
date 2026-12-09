/**
 * Read-Only :4780 MDNCompany Dataset Builder & Sanitized EvalCase Compiler.
 *
 * Hard Boundaries:
 *   - Strictly READ-ONLY against :4780 (POST /ontology/query, POST /ontology/functions,
 *     POST /ontology/services/workflows ONLY — NEVER calls /ontology/actions or save_*).
 *   - Uses 100% REAL MDNCompany records (~1,390 CommunicationIntake, ~50 OutreachThread).
 *   - Sanitizes ALL PII & replaces raw peerFingerprint/peerLabel with opaque pseudonyms
 *     before emitting EvalCases or runtime snapshots.
 *   - Partitions train vs locked holdout strictly grouped by canonical peerFingerprint
 *     with audited 0-overlap proof.
 */
import crypto from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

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
 * Strictly READ-ONLY :4780 Foundry client.
 * Intentionally exposes NO action/mutation endpoints.
 */
export function createReadOnlyFoundryClient({
  baseUrl = process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780',
  token,
  timeoutMs = 30_000,
} = {}) {
  const normalizedBase = baseUrl.replace(/\/+$/, '');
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

function buildCompactOrgCatalog(organizations, matchedOrgId = null) {
  const eligible = (organizations ?? []).filter(
    (o) => o && o.orgRole !== 'internal',
  );
  // Keep matched org + up to 5 competing external orgs so context stays realistic yet token-bounded.
  const picked = [];
  const seen = new Set();
  if (matchedOrgId) {
    const match = eligible.find((o) => o.id === matchedOrgId);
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
  return picked.map((o) => ({
    id: o.id,
    name: sanitizeText(o.name, 80),
    orgRole: o.orgRole,
    customerStatus: o.customerStatus ?? null,
    aliases: Array.isArray(o.aliases)
      ? o.aliases.slice(0, 3).map((a) => sanitizeText(a, 60))
      : [],
  }));
}

function buildCompactOppCatalog(activeOpportunities, matchedOppId = null, matchedOrgId = null) {
  const active = (activeOpportunities ?? []).filter(
    (o) => o && !OPPORTUNITY_TERMINAL_STAGES.has(o.stage),
  );
  const picked = [];
  const seen = new Set();
  for (const opp of active) {
    if (opp.id === matchedOppId || (matchedOrgId && opp.organizationId === matchedOrgId)) {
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
  return picked.map((o) => ({
    id: o.id,
    name: sanitizeText(o.name, 100),
    stage: o.stage,
    organizationId: o.organizationId ?? null,
    organizationName: o.organizationName ? sanitizeText(o.organizationName, 80) : null,
  }));
}

/**
 * Compile a sanitized Phase 1 EvalCase for :8787 `live_replay` + local deep rubric verification.
 */
export function compileIntakeEvalCase(record, contextPacket, splitName, idx) {
  const p = record.properties ?? {};
  const stratum = record.stratum;
  const intakeCtx = contextPacket?.intake ?? {};
  const matchedOrgId = intakeCtx.matchedOrganizationId ?? null;
  const matchedOppId = intakeCtx.matchedOpportunityId ?? null;
  const organizations = buildCompactOrgCatalog(contextPacket?.organizations ?? [], matchedOrgId);
  const activeOpportunities = buildCompactOppCatalog(
    contextPacket?.activeOpportunities ?? [],
    matchedOppId,
    matchedOrgId,
  );

  const matchedOrgObj = matchedOrgId
    ? organizations.find((o) => o.id === matchedOrgId) ?? null
    : null;
  const matchedOppObj = matchedOppId
    ? activeOpportunities.find((o) => o.id === matchedOppId) ?? null
    : null;
  const hasEligibleSalesOrg = Boolean(
    matchedOrgObj && ELIGIBLE_SALES_ORG_ROLES.has(matchedOrgObj.orgRole),
  );

  const peerAlias = record.peerKey;
  const sanitizedTopic = sanitizeText(p.topicSummary ?? intakeCtx.topicSummary ?? '', 360);
  const sanitizedName = sanitizeText(p.name ?? intakeCtx.name ?? '', 180);
  const sanitizedNextAction = sanitizeText(
    p.proposedNextAction ?? intakeCtx.proposedNextAction ?? '',
    160,
  );

  // NOTE: Omit triageState, triageReason, aipConsultationStatus, and aipRecommendedDisposition
  // from model input to guarantee ZERO post-triage label leakage into the prompt!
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
      proposedNextActionHint: sanitizedNextAction || null,
      candidateMatchedOrganizationId: matchedOrgId,
      candidateMatchedOrganizationName: matchedOrgObj?.name ?? null,
      candidateMatchedOrganizationRole: matchedOrgObj?.orgRole ?? null,
      candidateMatchedOpportunityId: matchedOppObj?.id ?? null,
      candidateMatchedOpportunityName: matchedOppObj?.name ?? null,
    },
    escalatedDecision: contextPacket?.escalatedDecision
      ? {
          status: contextPacket.escalatedDecision.status,
          question: sanitizeText(contextPacket.escalatedDecision.question, 220),
        }
      : null,
    organizations,
    activeOpportunities,
  });

  const tag = `crm-intake/${splitName}/${stratum}/${String(idx + 1).padStart(2, '0')}`;

  // Construct strict deterministic :8787 live_replay expectations aligned with ValidateCommunicationIntakeConsultation.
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
    if (matchedOrgId && hasEligibleSalesOrg) {
      contains.push(`"${matchedOrgId}"`);
    }
    notContains.push('"archive_noise"');
  } else if (stratum === 'archived_noise' || stratum === 'adjudicated_noise') {
    expectedDisposition = 'archive_noise';
    contains.push('"archive_noise"');
    notContains.push('"submit_sales_signal"');
  } else {
    // decision_escalated (pending): must NOT violate ValidateCommunicationIntakeConsultation org eligibility.
    if (!hasEligibleSalesOrg) {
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
    matchedOrgObj
      ? `候选关联组织: ${matchedOrgObj.id} (${matchedOrgObj.name}, orgRole=${matchedOrgObj.orgRole})`
      : '候选关联组织: 无',
    matchedOppObj
      ? `候选关联商机: ${matchedOppObj.id} (${matchedOppObj.name}, stage=${matchedOppObj.stage})`
      : '候选关联商机: 无',
    '请结合 rendered_context_packet 中的企业组织与活跃商机图谱，严格返回单个合法 JSON 对象（不含 Markdown 代码块），字段为 recommendedDisposition, aipConfidence, consultationSummary, matchedOrganizationId, matchedOpportunityId, proposedNextAction。',
  ].join('\n');

  const evalCase = {
    input: {
      tag,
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

  assertNoSensitiveLeakage(evalCase, `phase1 evalCase ${tag}`);

  const rubricMeta = {
    tag,
    recordId: record.id,
    peerKey: peerAlias,
    stratum,
    expectedDisposition,
    allowedDispositions,
    expectedOrganizationId:
      expectedDisposition === 'submit_sales_signal' && hasEligibleSalesOrg ? matchedOrgId : null,
    expectedOpportunityId:
      expectedDisposition === 'submit_sales_signal' && matchedOppObj ? matchedOppObj.id : null,
    organizations,
    activeOpportunities,
  };

  return { evalCase, rubricMeta };
}

/**
 * Classify a real OutreachThread into its canonical stratum using real :4780 thread + Person attributes.
 */
export function classifyOutreachStratum(threadProps, ctx, { hasWechatPerson, hasPersonalEmailPerson }) {
  const channel = threadProps?.channel ?? 'feishu_im';
  const lang = ctx?.thread?.preferredReplyLanguage ?? 'zh';
  const textBlob = `${threadProps?.subject ?? ''} ${threadProps?.lastMessageSummary ?? ''}`;
  const isEmail = channel === 'feishu_mail' || channel === 'gmail';
  const isProposal = PROPOSAL_OUTREACH_RE.test(textBlob) || Boolean(ctx?.crossChannelHint?.isProposalContent);
  const isPersonalEmail =
    PERSONAL_EMAIL_RE.test(String(threadProps?.targetRecipientHint ?? '')) ||
    Boolean(ctx?.crossChannelHint?.isPersonalEmail) ||
    Boolean(hasPersonalEmailPerson);
  const isProposalOrPersonalEmail = isEmail && (isProposal || isPersonalEmail);
  const hasWechatChannel = Boolean(ctx?.crossChannelHint?.hasWechatChannel) || Boolean(hasWechatPerson);

  // Real D+1 proposal/personal-email + WeChat contact cross-channel case (historical D+1 replay when silentDays > 2)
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
 * Compile a sanitized Phase 2 EvalCase (`OutreachFollowUpProposal`) for :8787 `live_replay`.
 */
export function compileOutreachEvalCase(record, ctx, splitName, idx) {
  const p = record.properties ?? {};
  const meta = record.outreachMeta;
  const peerAlias = record.peerKey;
  const tag = `crm-outreach/${splitName}/${meta.stratum}/${String(idx + 1).padStart(2, '0')}`;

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
  ];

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
  } else if (meta.preferredReplyLanguage === 'en') {
    contains.push('"feishu_mail"', '"mail_send"');
  } else if (meta.stratum === 'mail_follow_up_due' && meta.replaySilentDays < 14) {
    contains.push('"feishu_mail"', '"mail_send"');
  } else if (meta.stratum === 'im_follow_up_due' && meta.replaySilentDays < 14) {
    contains.push('"feishu_im"', '"im_send"');
  }

  const prompt = [
    `请为沉默外联线程 ${record.id}（渠道: ${p.channel ?? 'unknown'}，推荐执行渠道: ${meta.recommendedChannel}，沉默天数: ${meta.replaySilentDays}，preferredReplyLanguage: ${meta.preferredReplyLanguage}，对端匿名标识: ${peerAlias}）制定 Tier-2 待审跟进提案。`,
    `主题: ${sanitizedSubject}`,
    `最近沟通摘要: ${sanitizedLastMsg}`,
    orgName ? `客户组织: ${orgName}` : '客户组织: 未关联',
    oppName ? `关联商机: ${oppName} (${ctx?.opportunity?.stage ?? 'unknown'})` : '关联商机: 无',
    '请结合 rendered_context_packet 严格返回单个合法 JSON 对象（不含 Markdown 代码块），字段为 strategyAction, cadenceStage, dispatchConnector, dispatchOperation, nextFollowUpDays, followUpStrategySummary, draftSubject, draftBody。',
  ].join('\n');

  const evalCase = {
    input: {
      tag,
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

  assertNoSensitiveLeakage(evalCase, `phase2 evalCase ${tag}`);

  const rubricMeta = {
    tag,
    recordId: record.id,
    peerKey: peerAlias,
    stratum: meta.stratum,
    recommendedChannel: meta.recommendedChannel,
    preferredReplyLanguage: meta.preferredReplyLanguage,
    historicalD1Replay: meta.historicalD1Replay,
  };

  return { evalCase, rubricMeta };
}

/**
 * Extract full real Phase 1 (`CommunicationIntake`) dataset from :4780 (read-only),
 * build peerFingerprint-grouped train/holdout split with 0-overlap proof, and compile
 * balanced sanitized EvalCases for :8787 live Evolve.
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
    const peerKey = pseudonymizePeer(p.peerFingerprint || `missing:${row.ref.id}`, seed);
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

  // Balanced, per-peer-capped eval subsets covering every real stratum present in each split.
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

  // Independent zero-overlap proof on the selected EvalCase subsets as well!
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
      compiled.push(compileIntakeEvalCase(rec, ctx, splitName, i));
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
 * balanced sanitized EvalCases for :8787 live Evolve.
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
    const peerKey = pseudonymizePeer(p.peerFingerprint || `missing:${row.ref.id}`, seed);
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
    compileOutreachEvalCase(rec, rec.ctx, 'train', i),
  );
  const holdoutCompiled = selectedHoldout.map((rec, i) =>
    compileOutreachEvalCase(rec, rec.ctx, 'holdout', i),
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
