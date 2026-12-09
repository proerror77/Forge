#!/usr/bin/env node
/**
 * Dual-Channel Social & Job Leads Collector -> MDNCompany Tier-2 Lead Intake & Approval-Gated Outreach Pipeline.
 *
 * Channels:
 *   - `boss`: 100% READ-ONLY local collector reading ~/Library/Application Support/boss-auto-zhipin/data/
 *             (ZERO HTTP requests to zhipin.com).
 *   - `xhs`:  Read-only `xhs` CLI collector with conservative 2-5s randomized pacing, macOS Vision OCR
 *             on carousel images, and immediate fail-closed stop on auth/CAPTCHA/429/risk errors.
 *
 * Governance & Safety Invariants:
 *   - Default mode is `--dry-run` (offline local dedupe; NEVER touches live ~/.mdn-company/ or :4780/:4781
 *     unless `--gateway` is explicitly configured or `--apply` is requested).
 *   - NEVER auto-sends any external email, Xiaohongshu DM, Xiaohongshu comment, or Boss Zhipin message.
 *   - Every external outreach action stays strictly in Tier-2 `ExternalDispatch` (`governanceTier: 'tier2_hitl'`,
 *     `status: 'draft'`, `autoSend: false`) awaiting Sonic's human approval via Feishu Interactive Card 2.0.
 *   - `xhs` CLI does not support web DM; non-email XHS leads route to `manual_xhs_dm_or_comment`.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_OWNER_PERSON_ID,
  assertNoSensitiveLeakage,
  sanitizeText,
  scanSensitiveLeakage,
} from './pii-sanitizer.mjs';
import { DEFAULT_BOSS_DATA_DIR, collectBossLeads } from './social-job-leads-boss.mjs';
import {
  DEFAULT_XHS_BIN,
  DEFAULT_XHS_QUERIES,
  MAX_IMAGES_PER_NOTE_DEFAULT,
  MAX_NOTES_PER_QUERY_DEFAULT,
  collectXhsLeads,
} from './social-job-leads-xhs.mjs';

export const VALID_SOCIAL_CHANNELS = ['boss', 'xhs'];
export const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:4780';
const MAX_QUERY_PAGES = 50;

const XHS_NO_DM_NOTICE =
  'xhs CLI 不支持小红书网页私信（Web DM），且系统严禁自动评论/私信；本线索仅生成草稿与待办，需 Sonic 人工审阅后在小红书 App/网页端手动触达。';
const BOSS_READONLY_NOTICE =
  'Boss 直聘采集器严格只读本地数据（零请求 zhipin.com）；系统严禁自动回复，需 Sonic 人工审阅后在 Boss 直聘端手动回复。';

function sha256Hex(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function safeHexKey(seed, length = 16, prefix = '') {
  let salt = 0;
  for (;;) {
    const raw = salt === 0 ? seed : `${seed}#s${salt}`;
    const candidate = `${prefix}${sha256Hex(raw).slice(0, length)}`;
    if (scanSensitiveLeakage(candidate).length === 0) return candidate;
    salt += 1;
  }
}

export function maskEmailForSanitizedReport(email) {
  const clean = String(email ?? '').trim().toLowerCase();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return '[EMAIL_MASKED]';
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx + 1);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***[at]${domain}`;
}

export function desensitizeLeadText(raw, maxLen = 400, fallback = '', extraRedactTokens = []) {
  if (raw === null || raw === undefined) return fallback;
  let text = String(raw);
  // Mask emails cleanly with domain hint preserved when safe, else redact
  text = text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (m) => maskEmailForSanitizedReport(m));
  // Redact explicit WeChat handles (run leading-token lookahead BEFORE stripping "的微信号")
  text = text.replace(/\b[A-Za-z][A-Za-z0-9_-]{5,24}(?=\s+[^\s]{1,12}的微信号)/gi, '[微信号已脱敏]');
  text = text.replace(
    /(?:的微信号|微信号|微信|加[微vV]|(?<![A-Za-z])(?:vx|wx|wechat)(?![A-Za-z]))\s*[:：\-—]?\s*[A-Za-z][A-Za-z0-9_-]{5,24}/gi,
    '微信[已脱敏]',
  );
  for (const tok of extraRedactTokens) {
    if (typeof tok === 'string' && tok.trim().length >= 4) {
      text = text.split(tok.trim()).join('[已脱敏]');
    }
  }
  text = text.replace(/[\r\n\t]+/g, ' ');
  const cleaned = sanitizeText(text, maxLen);
  return cleaned || fallback;
}

function normalizeCompanyName(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/(?:信息技术|科技发展|网络科技|智能科技|人工智能|科技|信息|集团|股份|控股)?有限公司$/gu, '')
    .replace(/\b(?:inc|ltd|limited|corp|corporation|llc|co|tech|technology|technologies)\b\.?/gi, '')
    .replace(/[\s·\-_()（）【】[\]]+/g, '')
    .trim();
}

function assertLoopbackGatewayUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(parsed.hostname)) {
    throw new Error(`Gateway URL must be loopback HTTP (127.0.0.1/localhost), got: ${rawUrl}`);
  }
  return parsed.origin;
}

async function resolveCrmSyncToken(explicitToken) {
  if (explicitToken && explicitToken.trim()) return explicitToken.trim();
  const envToken = process.env.MDN_CRM_SYNC_TOKEN?.trim();
  if (envToken) return envToken;
  const homeDir = process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company');
  const tokensPath = resolve(join(homeDir, 'tokens.json'));
  try {
    const doc = JSON.parse(await readFile(tokensPath, 'utf8'));
    const tok = doc?.tokens?.['crm-sync']?.token;
    if (typeof tok === 'string' && tok.trim()) return tok.trim();
  } catch {
    // No local token available
  }
  return null;
}

export function createLoopbackGatewayClient(gatewayOrigin, token, { fetchImpl = fetch } = {}) {
  const headers = {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  };

  async function requestJson(path, body, timeoutMs = 15_000) {
    const res = await fetchImpl(`${gatewayOrigin}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'error',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    return { status: res.status, data };
  }

  async function health() {
    const { status, data } = await requestJson('/health', undefined, 5000);
    if (status !== 200) throw new Error(`Gateway /health HTTP ${status}`);
    return data;
  }

  async function queryAll(querySpec) {
    const items = [];
    let cursor;
    for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
      const { status, data } = await requestJson('/ontology/query', {
        query: cursor ? { ...querySpec, cursor } : querySpec,
      });
      if (status !== 200) {
        throw new Error(`Gateway query ${querySpec.type} HTTP ${status}`);
      }
      if (Array.isArray(data?.items)) items.push(...data.items);
      const next = data?.nextCursor ?? data?.cursor;
      if (!next || next === cursor) break;
      cursor = next;
    }
    return items;
  }

  async function invokeAction(action, requestId, input) {
    assertNoSensitiveLeakage(input, `${action}:${requestId}`);
    const { status, data } = await requestJson('/ontology/actions', { action, requestId, input }, 25_000);
    if (status !== 200) {
      const err = new Error(`${action}(${requestId}) HTTP ${status}: ${desensitizeLeadText(JSON.stringify(data), 240)}`);
      err.httpStatus = status;
      throw err;
    }
    return data;
  }

  return { health, queryAll, invokeAction };
}

async function loadMdnDedupeGraph(client) {
  const [organizations, opportunities, intakes] = await Promise.all([
    client.queryAll({ type: 'Organization' }).catch(() => []),
    client.queryAll({ type: 'Opportunity' }).catch(() => []),
    client.queryAll({ type: 'CommunicationIntake' }).catch(() => []),
  ]);

  const existingIntakeSourceIds = new Set();
  for (const row of intakes) {
    const sid = row?.properties?.sourceId;
    if (typeof sid === 'string' && sid.trim()) existingIntakeSourceIds.add(sid.trim());
  }

  const orgByNormName = new Map();
  for (const org of organizations) {
    const p = org?.properties ?? {};
    const names = [p.name, p.legalName, ...(Array.isArray(p.aliases) ? p.aliases : [])].filter(Boolean);
    for (const n of names) {
      const norm = normalizeCompanyName(n);
      if (norm.length >= 2 && !orgByNormName.has(norm)) {
        orgByNormName.set(norm, org);
      }
    }
  }

  const oppByOrgId = new Map();
  for (const opp of opportunities) {
    const p = opp?.properties ?? {};
    const orgId = p.organizationId || p.organization?.id || null;
    if (orgId && !oppByOrgId.has(orgId)) oppByOrgId.set(orgId, opp);
  }

  return { organizations, opportunities, intakes, existingIntakeSourceIds, orgByNormName, oppByOrgId };
}

/**
 * Build tailored bilingual / Chinese outreach draft for Tier-2 human approval (ZERO auto-send).
 */
export function buildOutreachDraft(lead, { cvPdfPath = null } = {}) {
  const isB2b = lead.leadTrack === 'company_b2b';
  const companyDisplay = desensitizeLeadText(lead.company || lead.peerLabel || '贵司团队', 80, '贵司团队');
  const roleDisplay = desensitizeLeadText(lead.roleOrNeed || 'AI Agent 架构与落地', 100, 'AI Agent 架构与落地');
  const hasEmail = Array.isArray(lead.extractedEmails) && lead.extractedEmails.length > 0;
  const emailDomains = [...new Set((lead.extractedEmails || []).map((e) => e.split('@')[1]).filter(Boolean))];
  const cvConfigured = Boolean(cvPdfPath && existsSync(cvPdfPath));

  const outreachChannel = hasEmail
    ? 'email'
    : lead.sourceChannel === 'xiaohongshu'
      ? 'manual_xhs_dm_or_comment'
      : 'manual_boss_reply';

  const cvNotice = isB2b
    ? null
    : cvConfigured
      ? `已配置 Sonic PDF CV 路径（待人工审阅确认后随邮件附带）。`
      : '⚠️ Sonic PDF CV 路径尚未配置（可通过 --cv-pdf-path 或 MDN_SONIC_CV_PDF_PATH 指定），请在飞书审批或发信前手动附上最新 PDF 简历。';

  const pitchDeckNotice = isB2b
    ? '建议附带 ManDoNothing · Operation Front 企业能力单页 / 定制 Pitch Deck（详见 sales/01-capability-sheet.md，待 Sonic 审批确认）。'
    : null;

  const channelNotice =
    outreachChannel === 'manual_xhs_dm_or_comment'
      ? XHS_NO_DM_NOTICE
      : outreachChannel === 'manual_boss_reply'
        ? BOSS_READONLY_NOTICE
        : '已提取到投递/联系邮箱，已组装 Tier-2 ExternalDispatch 邮件草稿（status=draft，零自动发送），等待 Sonic 飞书审批卡片放行。';

  let subject;
  let body;

  if (isB2b) {
    subject = `[ManDoNothing · Operation Front] 关于「${roleDisplay.slice(0, 36)}」的企业 AI Agent 架构与落地合作交流`;
    body = [
      `您好（${companyDisplay} 团队），`,
      '',
      `关注到贵司在「${roleDisplay}」方向的需求。我们是 ManDoNothing（产品化服务：Operation Front），专注于帮助企业构建可审计、可治理的 AI Agent 基础设施与 AI-Native 研发/运营作业系统（Human Thinks. Agents Execute.）。`,
      '',
      '我们在多智能体编排、SDD/TDD 工程化导入、MCP/Tool 工作流落地以及人机审批闭环方面有成熟交付方法论与可复用控制框架。方便的话，期待安排一次 20 分钟的线上架构对齐，并为您同步一版针对贵司场景的 ManDoNothing Pitch Deck 与能力说明。',
      '',
      '---',
      `Hello ${companyDisplay} team,`,
      `We noticed your initiative around "${roleDisplay}". ManDoNothing (Operation Front) helps engineering teams adopt auditable AI Agent infrastructure and AI-native delivery systems with clear governance deliverables. Would you be open to a brief 20-minute architecture call? Happy to share our tailored company intro deck upon confirmation.`,
      '',
      'Best regards,',
      'Sonic · ManDoNothing (Operation Front)',
    ].join('\n');
  } else {
    subject = `[AI Agent 架构 / 工程] 关于「${roleDisplay.slice(0, 36)}」的简历与项目经历交流 — Sonic`;
    body = [
      `您好（${companyDisplay} 招聘/技术团队），`,
      '',
      `看到贵司正在招募「${roleDisplay}」，对方向非常感兴趣。我长期聚焦企业级 AI Agent 架构设计、Harness Engineering、多智能体与 MCP/Tool 工作流编排、Agent Evaluation 质量闭环以及 AI-Native 研发效能落地。`,
      '',
      '随信附上我的个人简历与代表性项目经历概览（含从 0→1 Agent 系统设计与生产治理实践），期待进一步沟通岗位目标与团队技术架构。',
      '',
      '---',
      `Hello ${companyDisplay} team,`,
      `I am writing regarding "${roleDisplay}". My focus spans enterprise AI Agent architecture, Harness Engineering, MCP/workflow orchestration, evaluation pipelines, and AI-native delivery systems. Looking forward to sharing my CV and portfolio and discussing how I can contribute.`,
      '',
      cvNotice,
      '',
      'Best regards,',
      'Sonic',
    ].join('\n');
  }

  return {
    outreachChannel,
    leadTrack: lead.leadTrack,
    subject: desensitizeLeadText(subject, 240),
    body: desensitizeLeadText(body, 3200),
    emailDomains,
    cvConfigured,
    cvAttachmentNotice: cvNotice,
    pitchDeckNotice,
    channelNotice,
    xhsDmSupportedByCli: lead.sourceChannel === 'xiaohongshu' ? false : undefined,
    requiresHumanApproval: true,
    autoSend: false,
  };
}

/**
 * Format a qualified social/job lead into MDNCompany Tier-2 intake & approval-gated dispatch payloads.
 */
export function buildMdnLeadPayloads(lead, { dedupeGraph = null, ownerPersonId = DEFAULT_OWNER_PERSON_ID, cvPdfPath = null, nowIso = new Date().toISOString() } = {}) {
  const sourceChannel = lead.sourceChannel; // 'boss_zhipin' | 'xiaohongshu'
  const rawIdentity =
    lead.leadKind === 'boss_icp_company'
      ? `boss-icp:${normalizeCompanyName(lead.company)}`
      : sourceChannel === 'boss_zhipin'
        ? `boss-warm:${lead.conversationKey || lead.conversationTitle}`
        : `xhs-note:${lead.noteId}`;

  const dedupeKey = `social:${sourceChannel}:${safeHexKey(rawIdentity, 20)}`;
  const sourceId = `social-${sourceChannel === 'boss_zhipin' ? 'boss' : 'xhs'}-${safeHexKey(rawIdentity, 16)}`;
  const projectKey = safeHexKey(`proj:${rawIdentity}`, 16, sourceChannel === 'boss_zhipin' ? 'boss-' : 'xhs-');
  const peerFingerprint = safeHexKey(`peer:${rawIdentity}`, 16, 'peer-');

  // Check MDNCompany graph matches (when connected)
  const normComp = normalizeCompanyName(lead.company);
  const matchedOrg = dedupeGraph?.orgByNormName?.get(normComp) ?? null;
  const matchedOrgId = matchedOrg?.ref?.id ?? matchedOrg?.properties?.id ?? null;
  const matchedOpp = matchedOrgId ? dedupeGraph?.oppByOrgId?.get(matchedOrgId) ?? null : null;
  const matchedOppId = matchedOpp?.ref?.id ?? matchedOpp?.properties?.id ?? null;
  const alreadyIngested = Boolean(dedupeGraph?.existingIntakeSourceIds?.has(sourceId));

  const draft = buildOutreachDraft(lead, { cvPdfPath });
  const hasEmail = (lead.extractedEmails || []).length > 0;
  const bridgeChannel = hasEmail ? 'feishu_mail' : 'feishu_im';
  const occurredAt = lead.occurredAt || nowIso;

  const redactHandles = Array.isArray(lead.wechatHandles) ? lead.wechatHandles : [];
  const peerLabel = desensitizeLeadText(
    lead.peerLabel || lead.conversationTitle || `${lead.company}${lead.author ? ` · ${lead.author}` : ''}`,
    120,
    'Social Lead',
    redactHandles,
  );
  const topicSummary = desensitizeLeadText(
    `[${sourceChannel}:${lead.subClass || lead.leadTrack}] ${lead.company || ''} | ${lead.roleOrNeed || ''} | ${lead.snippet || ''}`,
    480,
    `${sourceChannel} AI lead`,
    redactHandles,
  );
  const proposedNextAction = desensitizeLeadText(
    draft.outreachChannel === 'email'
      ? `审批并经邮箱外发（${lead.leadTrack === 'company_b2b' ? 'ManDoNothing Pitch Deck' : 'Sonic CV'}），禁止自动发送`
      : draft.outreachChannel === 'manual_xhs_dm_or_comment'
        ? '人工在小红书端私信/评论跟进（xhs CLI 不支持网页私信）'
        : '人工在 Boss 直聘端回复跟进（本采集器严格只读）',
    240,
  );

  // 1. CommunicationIntake payload (strictly sanitized, matching MDNCompany schema invariants)
  const communicationIntake = {
    name: desensitizeLeadText(`[${sourceChannel}] ${peerLabel}`, 200),
    channel: bridgeChannel,
    originChannel: sourceChannel,
    sourceId,
    occurredAt,
    relationshipClass: matchedOrg ? 'existing_client' : 'lead',
    sellerSide: lead.leadTrack === 'company_b2b',
    actionableSales: lead.leadKind !== 'boss_icp_company' || (lead.icpScore ?? 0) >= 65,
    confidence: Number(lead.confidence ?? 80),
    classifierMode: 'deterministic_rule',
    projectKey,
    peerLabel,
    peerFingerprint,
    topicSummary,
    proposedNextAction,
    triageReason: desensitizeLeadText(lead.reason || `${sourceChannel} qualified lead`, 240),
    ownerPerson: { type: 'Person', id: ownerPersonId },
    ...(matchedOrgId ? { matchedOrganization: { type: 'Organization', id: matchedOrgId } } : {}),
    ...(matchedOrgId && matchedOppId
      ? {
          matchedOpportunity: { type: 'Opportunity', id: matchedOppId },
          targetOpportunityRevision: Number(matchedOpp?.revision || 1),
        }
      : {}),
  };

  // 2. SubmitCrmSalesSignal payload (for matched or candidate organizations)
  const candidateOrgId = matchedOrgId || safeHexKey(`org:${normComp || rawIdentity}`, 12, 'org-cand-');
  const submitCrmSalesSignal = {
    sourceSystem: bridgeChannel,
    sourceId,
    occurredAt,
    name: desensitizeLeadText(`${lead.company || peerLabel} · ${lead.roleOrNeed || 'AI 线索'}`, 240),
    projectKey,
    nextAction: proposedNextAction,
    organization: { type: 'Organization', id: candidateOrgId },
    organizationRegistered: Boolean(matchedOrgId),
    ownerPerson: { type: 'Person', id: ownerPersonId },
    ...(matchedOrgId && matchedOppId ? { opportunity: { type: 'Opportunity', id: matchedOppId } } : {}),
  };

  // 3. ProposeOutreachFollowUp payload (Scenario draft proposal, Tier-2 HITL)
  const dispatchConnector = draft.outreachChannel === 'email' ? 'feishu_mail' : 'feishu_task';
  const dispatchOperation = draft.outreachChannel === 'email' ? 'mail_draft' : 'task_create';
  const targetSummary = desensitizeLeadText(
    draft.outreachChannel === 'email'
      ? `${lead.company || peerLabel} (${(lead.extractedEmails || []).map(maskEmailForSanitizedReport).join(', ')})`
      : `${peerLabel} (${draft.outreachChannel})`,
    240,
  );

  const proposeOutreachFollowUp = {
    strategyAction: draft.outreachChannel === 'email' ? 'send_follow_up' : 'switch_channel',
    cadenceStage: 'd1_receipt_check',
    followUpStrategySummary: desensitizeLeadText(
      `来源 ${sourceChannel}（${lead.subClass || lead.leadTrack}）：${draft.channelNotice}`,
      600,
    ),
    nextFollowUpDays: 3,
    dispatchConnector,
    dispatchOperation,
    draftSubject: draft.subject,
    draftBody: draft.body,
    draftTargetSummary: targetSummary,
    updatedOpportunityNextAction: proposedNextAction,
  };

  // 4. Tier-2 ExternalDispatch Draft (HARDCODED tier2_hitl + status=draft + autoSend=false)
  const externalDispatchDraft = {
    name: desensitizeLeadText(`[Tier-2 草稿] ${peerLabel} · ${draft.outreachChannel}`, 240),
    connector: dispatchConnector,
    operation: dispatchOperation,
    governanceTier: 'tier2_hitl',
    status: 'draft',
    requiresHumanApproval: true,
    approvalSurface: 'feishu_card_2_0',
    autoSend: false,
    outreachChannel: draft.outreachChannel,
    targetSummary,
    dataScope: 'company_internal',
    payloadJson: JSON.stringify({
      sourceChannel,
      sourceId,
      dedupeKey,
      leadTrack: lead.leadTrack,
      outreachChannel: draft.outreachChannel,
      recipientMasked: (lead.extractedEmails || []).map(maskEmailForSanitizedReport),
      emailDomains: draft.emailDomains,
      hasWechat: Boolean(lead.wechatMentioned || lead.wechatShared),
      subject: draft.subject,
      body: draft.body,
      cvAttachmentNotice: draft.cvAttachmentNotice,
      pitchDeckNotice: draft.pitchDeckNotice,
      channelNotice: draft.channelNotice,
      requiresHumanApproval: true,
      autoSend: false,
    }),
  };

  assertNoSensitiveLeakage(communicationIntake, `CommunicationIntake:${sourceId}`);
  assertNoSensitiveLeakage(submitCrmSalesSignal, `SubmitCrmSalesSignal:${sourceId}`);
  assertNoSensitiveLeakage(proposeOutreachFollowUp, `ProposeOutreachFollowUp:${sourceId}`);
  assertNoSensitiveLeakage(externalDispatchDraft, `ExternalDispatch:${sourceId}`);

  return {
    dedupeKey,
    sourceId,
    sourceChannel,
    leadKind: lead.leadKind,
    subClass: lead.subClass || lead.leadTrack,
    leadTrack: lead.leadTrack,
    priority: lead.priority || (lead.leadTrack === 'company_b2b' ? 'high' : 'warm'),
    dedupeStatus: alreadyIngested ? 'duplicate_in_mdn_intake' : matchedOrgId ? 'matched_existing_org' : 'new_lead',
    matchedOrganizationId: matchedOrgId,
    matchedOpportunityId: matchedOppId,
    company: desensitizeLeadText(lead.company, 120, 'Unknown'),
    peerLabel,
    roleOrNeed: desensitizeLeadText(lead.roleOrNeed, 160),
    noteUrl: lead.noteUrl || null,
    occurredAt,
    outreachChannel: draft.outreachChannel,
    contactsSummary: {
      emailCount: (lead.extractedEmails || []).length,
      emailsMasked: (lead.extractedEmails || []).map(maskEmailForSanitizedReport),
      emailDomains: draft.emailDomains,
      emailsFromOcrCount: (lead.emailsFromOcr || []).length,
      emailsFromOcrMasked: (lead.emailsFromOcr || []).map(maskEmailForSanitizedReport),
      wechatMentioned: Boolean(lead.wechatMentioned || lead.wechatShared),
      wechatHandleCount: (lead.wechatHandles || []).length,
    },
    cvAttachmentNotice: draft.cvAttachmentNotice,
    channelNotice: draft.channelNotice,
    payloads: {
      communicationIntake,
      submitCrmSalesSignal,
      proposeOutreachFollowUp,
      externalDispatchDraft,
    },
  };
}

/**
 * Render human-readable Markdown summary report (100% sanitized).
 */
export function renderMarkdownReport(report) {
  const lines = [
    '# Dual-Channel Social & Job Leads Report (Boss Zhipin + Xiaohongshu)',
    '',
    `- **Generated At**: ${report.generatedAt}`,
    `- **Mode**: \`${report.mode}\` (Auto-Send: **DISABLED / Tier-2 HITL Approval Required**)`,
    `- **Channels**: ${report.channels.join(', ')}`,
    `- **Gateway Lookup**: ${report.gatewayConnected ? `connected (${report.gatewayUrl})` : 'offline local dedupe'}`,
    `- **Total Qualified Leads (Post-Dedupe)**: ${report.summary.totalQualifiedLeads}`,
    `  - Boss Zhipin Warm Leads: ${report.summary.bossWarmLeads} (pricing/B2B: ${report.summary.bossByClass.warm_pricing_or_b2b}, resume/email: ${report.summary.bossByClass.warm_resume_or_email}, engaged: ${report.summary.bossByClass.warm_engaged}; excluded rejected: ${report.summary.bossByClass.rejected})`,
    `  - Boss Zhipin High-ICP AI Companies: ${report.summary.bossIcpCompanies}`,
    `  - Xiaohongshu Qualified Leads: ${report.summary.xhsQualifiedLeads} (company_b2b: ${report.summary.xhsByTrack.company_b2b}, personal_ai_role: ${report.summary.xhsByTrack.personal_ai_role}, with email: ${report.summary.xhsWithEmail}, image OCR email hits: ${report.summary.xhsOcrEmailHits})`,
    `  - Xiaohongshu Fail-Closed Triggered: ${report.summary.xhsFailClosed ? `YES (${report.summary.xhsStoppedReason})` : 'no'}`,
    '',
    '> **Governance Notice**: Every outreach draft is staged strictly as Tier-2 `ExternalDispatch` (`governanceTier: "tier2_hitl"`, `status: "draft"`, `autoSend: false`). `xhs` CLI does not support web DM; Boss Zhipin collector is strictly read-only against local files.',
    '',
  ];

  const bossWarm = report.leads.filter((l) => l.leadKind === 'boss_warm_reply');
  if (bossWarm.length > 0) {
    lines.push('## Channel A1 — Boss Zhipin Warm Leads (Read-Only Local)', '');
    lines.push('| Class | Track | Company / Peer | Outreach Channel | Contact Signals | Summary |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const l of bossWarm) {
      const contactStr =
        l.contactsSummary.emailCount > 0
          ? l.contactsSummary.emailsMasked.join(', ')
          : l.contactsSummary.wechatMentioned
            ? 'WeChat mentioned/shared'
            : 'Boss chat only';
      lines.push(
        `| \`${l.subClass}\` | \`${l.leadTrack}\` | ${l.peerLabel.replace(/\|/g, '/')} | \`${l.outreachChannel}\` | ${contactStr} | ${l.payloads.communicationIntake.topicSummary.slice(0, 90).replace(/\|/g, '/')} |`,
      );
    }
    lines.push('');
  }

  const xhsLeads = report.leads.filter((l) => l.leadKind === 'xhs_post');
  if (xhsLeads.length > 0) {
    lines.push('## Channel B — Xiaohongshu AI Recruiting & B2B Leads (Text + macOS Vision OCR)', '');
    lines.push('| Track | Company / Team | Role / Need | Outreach Channel | Extracted Emails (Masked / OCR) | Note |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const l of xhsLeads) {
      const emailStr =
        l.contactsSummary.emailCount > 0
          ? `${l.contactsSummary.emailsMasked.join(', ')}${l.contactsSummary.emailsFromOcrCount > 0 ? ' **(OCR hit)**' : ''}`
          : l.contactsSummary.wechatMentioned
            ? 'WeChat mentioned (manual)'
            : 'None (manual XHS)';
      lines.push(
        `| \`${l.leadTrack}\` | ${l.company.replace(/\|/g, '/')} | ${l.roleOrNeed.slice(0, 60).replace(/\|/g, '/')} | \`${l.outreachChannel}\` | ${emailStr} | ${l.noteUrl || '-'} |`,
      );
    }
    lines.push('');
  }

  const bossIcp = report.leads.filter((l) => l.leadKind === 'boss_icp_company');
  if (bossIcp.length > 0) {
    lines.push('## Channel A2 — Boss Zhipin High-ICP AI Hiring Companies (Supplementary B2B Signals)', '');
    lines.push('| Company | Roles / Pain Points | Recruiter / Salary |');
    lines.push('| --- | --- | --- |');
    for (const l of bossIcp.slice(0, 15)) {
      lines.push(
        `| ${l.company.replace(/\|/g, '/')} | ${l.roleOrNeed.slice(0, 90).replace(/\|/g, '/')} | ${l.payloads.communicationIntake.topicSummary.slice(0, 80).replace(/\|/g, '/')} |`,
      );
    }
    lines.push('');
  }

  if (report.warnings.length > 0) {
    lines.push('## Warnings & Diagnostics', '');
    for (const w of report.warnings) lines.push(`- ${w}`);
    lines.push('');
  }

  return lines.join('\n');
}

async function writeAtomicFile(targetPath, content, mode = 0o600) {
  const abs = resolve(targetPath);
  await mkdir(dirname(abs), { recursive: true });
  const tmp = `${abs}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmp, content, { encoding: 'utf8', mode });
  await chmod(tmp, mode);
  await rename(tmp, abs);
}

/**
 * Top-level dual-channel orchestrator.
 */
export async function collectSocialJobLeads(options = {}) {
  const {
    mode = 'dry-run',
    channels = VALID_SOCIAL_CHANNELS,
    bossDataDir = DEFAULT_BOSS_DATA_DIR,
    includeIcpCompanies = true,
    maxIcpCompanies = 20,
    xhsQueries = DEFAULT_XHS_QUERIES,
    maxNotesPerQuery = MAX_NOTES_PER_QUERY_DEFAULT,
    maxImagesPerNote = MAX_IMAGES_PER_NOTE_DEFAULT,
    skipOcr = false,
    xhsBin = DEFAULT_XHS_BIN,
    cvPdfPath = process.env.MDN_SONIC_CV_PDF_PATH?.trim() || null,
    gatewayUrl = null,
    gatewayExplicit = false,
    token: explicitToken = null,
    outputJsonPath = null,
    outputMdPath = null,
    ownerPersonId = DEFAULT_OWNER_PERSON_ID,
    now = new Date(),
    // Injectable hooks for tests
    bossCollector = collectBossLeads,
    xhsCollector = collectXhsLeads,
    xhsCliRunner = undefined,
    ocrRunner = undefined,
    sleepFn = undefined,
    randomFn = undefined,
    fetchImpl = fetch,
  } = options;

  const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
  const selectedChannels = [...new Set(channels.filter((c) => VALID_SOCIAL_CHANNELS.includes(c)))];
  const warnings = [];
  const channelResults = {};

  // Step 1: Collect Channel A (Boss Zhipin 100% local read-only)
  if (selectedChannels.includes('boss')) {
    const bossRes = await bossCollector({
      bossDataDir,
      includeIcpCompanies,
      maxIcpCompanies,
    });
    channelResults.boss = bossRes;
    for (const w of bossRes.warnings ?? []) warnings.push(`boss: ${desensitizeLeadText(w, 240)}`);
  }

  // Step 2: Collect Channel B (Xiaohongshu xhs CLI + macOS Vision OCR)
  if (selectedChannels.includes('xhs')) {
    const xhsRes = await xhsCollector({
      queries: xhsQueries,
      maxNotesPerQuery,
      maxImagesPerNote,
      skipOcr,
      xhsBin,
      ...(xhsCliRunner ? { runXhsCli: xhsCliRunner } : {}),
      ...(ocrRunner ? { ocrRunner } : {}),
      ...(sleepFn ? { sleepFn } : {}),
      ...(randomFn ? { randomFn } : {}),
    });
    channelResults.xhs = xhsRes;
    for (const w of xhsRes.warnings ?? []) warnings.push(`xhs: ${desensitizeLeadText(w, 240)}`);
  }

  // Step 3: Optional MDNCompany Gateway read-only dedupe (ONLY when explicitly configured or --apply)
  let gatewayConnected = false;
  let gatewayOrigin = null;
  let dedupeGraph = null;
  let gatewayClient = null;

  const shouldConnectGateway = mode === 'apply' || Boolean(gatewayExplicit && gatewayUrl);
  if (shouldConnectGateway) {
    gatewayOrigin = assertLoopbackGatewayUrl(gatewayUrl || DEFAULT_GATEWAY_URL);
    const resolvedToken = await resolveCrmSyncToken(explicitToken);
    if (!resolvedToken) {
      if (mode === 'apply') {
        throw new Error('--apply requires --token, MDN_CRM_SYNC_TOKEN, or ~/.mdn-company/tokens.json');
      }
      warnings.push('gateway: skipped live dedupe lookup (no crm-sync token provided)');
    } else {
      const candidate = createLoopbackGatewayClient(gatewayOrigin, resolvedToken, { fetchImpl });
      try {
        await candidate.health();
        dedupeGraph = await loadMdnDedupeGraph(candidate);
        gatewayClient = candidate;
        gatewayConnected = true;
      } catch (err) {
        if (mode === 'apply') throw err;
        warnings.push(
          `gateway: could not reach ${gatewayOrigin}; proceeding with local dedupe (${desensitizeLeadText(err.message, 120)})`,
        );
      }
    }
  }

  // Step 4: Normalize, Deduplicate & Format MDNCompany Tier-2 Payloads
  const rawLeads = [];
  const warmBossCompanyKeys = new Set();

  if (channelResults.boss) {
    for (const w of channelResults.boss.warmLeads ?? []) {
      const normComp = normalizeCompanyName(w.company);
      if (normComp) warmBossCompanyKeys.add(normComp);
      rawLeads.push({
        sourceChannel: 'boss_zhipin',
        leadKind: 'boss_warm_reply',
        subClass: w.classification,
        leadTrack: w.leadTrack,
        priority: w.priority,
        confidence: w.classification === 'warm_pricing_or_b2b' ? 92 : w.classification === 'warm_resume_or_email' ? 90 : 80,
        conversationKey: w.conversationKey,
        conversationTitle: w.conversationTitle,
        peerLabel: w.conversationTitle,
        company: w.company,
        roleOrNeed: w.recruiterTitle ? `${w.recruiterTitle} · Boss 沟通线索` : 'Boss 活跃沟通线索',
        snippet: w.lastMessageSnippet,
        reason: w.reason,
        occurredAt: w.latestAt || nowIso,
        extractedEmails: w.extractedEmails ?? [],
        emailsFromOcr: [],
        wechatShared: Boolean(w.wechatShared),
        wechatMentioned: Boolean(w.wechatShared),
        wechatHandles: w.wechatHandles ?? [],
      });
    }

    for (const icp of channelResults.boss.icpCompanies ?? []) {
      const normComp = normalizeCompanyName(icp.company);
      if (normComp && warmBossCompanyKeys.has(normComp)) continue; // Avoid duplicating company already in active warm replies
      const painStr = (icp.jdPainPoints || []).slice(0, 3).join(' / ');
      const salStr = (icp.salaryTexts || []).slice(0, 2).join(', ');
      const recStr = (icp.recruiterTitles || []).slice(0, 2).join(', ');
      rawLeads.push({
        sourceChannel: 'boss_zhipin',
        leadKind: 'boss_icp_company',
        subClass: 'high_icp_company',
        leadTrack: 'company_b2b',
        priority: icp.icpScore >= 75 ? 'high' : 'supplementary',
        confidence: icp.icpScore,
        icpScore: icp.icpScore,
        peerLabel: `${icp.company}${recStr ? ` (${recStr})` : ''}`,
        company: icp.company,
        roleOrNeed: (icp.roles || []).slice(0, 3).join(' / ') || 'AI / Agent 招聘企业',
        snippet: [salStr && `薪资:${salStr}`, painStr && `痛点:${painStr}`, icp.companySize, icp.stage]
          .filter(Boolean)
          .join(' | '),
        reason: `Boss gate-decisions high-ICP AI hiring signal (score=${icp.icpScore}, roles=${(icp.roles || []).length})`,
        occurredAt: icp.latestDecidedAt || nowIso,
        extractedEmails: [],
        emailsFromOcr: [],
        wechatShared: false,
        wechatMentioned: false,
        wechatHandles: [],
      });
    }
  }

  if (channelResults.xhs) {
    for (const note of channelResults.xhs.leads ?? []) {
      rawLeads.push({
        sourceChannel: 'xiaohongshu',
        leadKind: 'xhs_post',
        subClass: note.leadTrack,
        leadTrack: note.leadTrack,
        priority: (note.extractedEmails || []).length > 0 ? 'high' : 'warm',
        confidence: note.confidence ?? 78,
        noteId: note.noteId,
        noteUrl: note.noteUrl,
        author: note.author,
        peerLabel: `${note.company} · ${note.author || 'XHS'}`,
        company: note.company,
        roleOrNeed: note.roleOrNeed || note.title,
        snippet: [note.title, note.salaryHint, note.locationHint].filter(Boolean).join(' | '),
        reason: note.classificationReason,
        occurredAt: note.publishedAt || nowIso,
        extractedEmails: note.extractedEmails ?? [],
        emailsFromOcr: note.emailsFromOcr ?? [],
        wechatShared: false,
        wechatMentioned: Boolean(note.wechatMentioned),
        wechatHandles: note.wechatHandles ?? [],
      });
    }
  }

  const formattedLeads = [];
  const seenDedupeKeys = new Set();
  let localDuplicatesSkipped = 0;

  for (const raw of rawLeads) {
    const formatted = buildMdnLeadPayloads(raw, {
      dedupeGraph,
      ownerPersonId,
      cvPdfPath,
      nowIso,
    });
    if (seenDedupeKeys.has(formatted.dedupeKey)) {
      localDuplicatesSkipped += 1;
      continue;
    }
    seenDedupeKeys.add(formatted.dedupeKey);
    formattedLeads.push(formatted);
  }

  // Step 5: Opt-in --apply mode (ONLY stages sanitized MDNCompany sales signal for matched orgs; ZERO auto-send!)
  const appliedActions = [];
  const applyErrors = [];
  if (mode === 'apply' && gatewayClient) {
    for (const lead of formattedLeads) {
      if (lead.dedupeStatus === 'duplicate_in_mdn_intake') continue;
      if (lead.matchedOrganizationId) {
        const signalInput = { ...lead.payloads.submitCrmSalesSignal };
        delete signalInput.organizationRegistered;
        const reqId = `social-signal-${safeHexKey(`${lead.sourceId}:${lead.occurredAt}`, 24)}`;
        try {
          const res = await gatewayClient.invokeAction('SubmitCrmSalesSignal', reqId, signalInput);
          appliedActions.push({
            action: 'SubmitCrmSalesSignal',
            requestId: reqId,
            sourceId: lead.sourceId,
            status: 'staged',
            autoSent: false,
            result: res,
          });
        } catch (err) {
          applyErrors.push({
            sourceId: lead.sourceId,
            action: 'SubmitCrmSalesSignal',
            error: desensitizeLeadText(err instanceof Error ? err.message : String(err), 240),
          });
        }
      }
    }
  }

  const bossCounts = channelResults.boss?.counts ?? {
    totalThreadsScanned: 0,
    warm_pricing_or_b2b: 0,
    warm_resume_or_email: 0,
    warm_engaged: 0,
    rejected: 0,
    cold_or_no_reply: 0,
  };
  const xhsCounts = channelResults.xhs?.counts ?? {
    queriesExecuted: 0,
    notesScanned: 0,
    notesRead: 0,
    commentsFetched: 0,
    ocrImagesProcessed: 0,
    ocrEmailHitCount: 0,
    qualifiedLeads: 0,
    company_b2b: 0,
    personal_ai_role: 0,
    withEmail: 0,
    filteredOut: 0,
  };

  const report = {
    status: applyErrors.length > 0 ? 'partial_error' : channelResults.xhs?.failClosed ? 'fail_closed_partial' : 'ok',
    mode,
    generatedAt: nowIso,
    channels: selectedChannels,
    governance: {
      tier: 'tier2_hitl',
      autoSendEnabled: false,
      bossNetworkRequests: 0,
      xhsDmSupportedByCli: false,
      approvalSurface: 'feishu_card_2_0',
    },
    gatewayConnected,
    gatewayUrl: gatewayOrigin,
    summary: {
      totalQualifiedLeads: formattedLeads.length,
      localDuplicatesSkipped,
      bossThreadsScanned: bossCounts.totalThreadsScanned,
      bossWarmLeads: formattedLeads.filter((l) => l.leadKind === 'boss_warm_reply').length,
      bossByClass: {
        warm_pricing_or_b2b: bossCounts.warm_pricing_or_b2b,
        warm_resume_or_email: bossCounts.warm_resume_or_email,
        warm_engaged: bossCounts.warm_engaged,
        rejected: bossCounts.rejected,
        cold_or_no_reply: bossCounts.cold_or_no_reply,
      },
      bossSiteHealth: channelResults.boss?.siteHealth ?? null,
      bossIcpCompanies: formattedLeads.filter((l) => l.leadKind === 'boss_icp_company').length,
      xhsQueriesExecuted: xhsCounts.queriesExecuted,
      xhsNotesScanned: xhsCounts.notesScanned,
      xhsNotesRead: xhsCounts.notesRead,
      xhsOcrImagesProcessed: xhsCounts.ocrImagesProcessed,
      xhsOcrEmailHits: xhsCounts.ocrEmailHitCount,
      xhsQualifiedLeads: formattedLeads.filter((l) => l.leadKind === 'xhs_post').length,
      xhsByTrack: {
        company_b2b: xhsCounts.company_b2b,
        personal_ai_role: xhsCounts.personal_ai_role,
      },
      xhsWithEmail: xhsCounts.withEmail,
      xhsFilteredOut: xhsCounts.filteredOut,
      xhsFailClosed: Boolean(channelResults.xhs?.failClosed),
      xhsStoppedReason: channelResults.xhs?.stoppedReason
        ? desensitizeLeadText(channelResults.xhs.stoppedReason, 240)
        : null,
      appliedActionsCount: appliedActions.length,
    },
    leads: formattedLeads,
    appliedActions,
    applyErrors,
    warnings,
    desensitizationPassed: true,
  };

  assertNoSensitiveLeakage(report, 'social_job_leads_final_report');

  if (outputJsonPath) {
    await writeAtomicFile(outputJsonPath, JSON.stringify(report, null, 2) + '\n', 0o600);
  }
  if (outputMdPath) {
    const md = renderMarkdownReport(report);
    assertNoSensitiveLeakage(md, 'social_job_leads_markdown_report');
    await writeAtomicFile(outputMdPath, md + '\n', 0o600);
  }

  return report;
}

// ---------------------------------------------------------------------------
// CLI Argument Parser & Entrypoint
// ---------------------------------------------------------------------------

export function parseCliArgs(argv) {
  let mode = 'dry-run';
  let channels = [...VALID_SOCIAL_CHANNELS];
  let bossDataDir = DEFAULT_BOSS_DATA_DIR;
  let includeIcpCompanies = true;
  let maxIcpCompanies = 20;
  let xhsQueries = [...DEFAULT_XHS_QUERIES];
  let maxNotesPerQuery = MAX_NOTES_PER_QUERY_DEFAULT;
  let maxImagesPerNote = MAX_IMAGES_PER_NOTE_DEFAULT;
  let skipOcr = false;
  let xhsBin = DEFAULT_XHS_BIN;
  let cvPdfPath = process.env.MDN_SONIC_CV_PDF_PATH?.trim() || null;
  let gatewayUrl = null;
  let gatewayExplicit = false;
  let token = process.env.MDN_CRM_SYNC_TOKEN?.trim() || null;
  let outputJsonPath = null;
  let outputMdPath = null;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') mode = 'dry-run';
    else if (arg === '--apply') mode = 'apply';
    else if (arg === '--channels') {
      const list = String(argv[++i] ?? '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (list.length === 0) throw new Error('--channels must specify at least one channel (boss, xhs)');
      for (const ch of list) {
        if (!VALID_SOCIAL_CHANNELS.includes(ch)) {
          throw new Error(`Unknown channel '${ch}' (valid: ${VALID_SOCIAL_CHANNELS.join(', ')})`);
        }
      }
      channels = [...new Set(list)];
    } else if (arg === '--boss-data-dir') {
      bossDataDir = resolve(String(argv[++i] ?? ''));
    } else if (arg === '--include-icp-companies') {
      includeIcpCompanies = true;
    } else if (arg === '--no-include-icp-companies') {
      includeIcpCompanies = false;
    } else if (arg === '--max-icp-companies') {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 0) throw new Error('--max-icp-companies must be a non-negative integer');
      maxIcpCompanies = n;
    } else if (arg === '--xhs-queries') {
      const list = String(argv[++i] ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (list.length === 0) throw new Error('--xhs-queries must specify at least one query');
      xhsQueries = list;
    } else if (arg === '--max-notes-per-query') {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1) throw new Error('--max-notes-per-query must be a positive integer');
      maxNotesPerQuery = n;
    } else if (arg === '--max-images-per-note') {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 0) throw new Error('--max-images-per-note must be a non-negative integer');
      maxImagesPerNote = n;
    } else if (arg === '--skip-ocr') {
      skipOcr = true;
    } else if (arg === '--xhs-bin') {
      xhsBin = String(argv[++i] ?? '').trim();
    } else if (arg === '--cv-pdf-path') {
      cvPdfPath = resolve(String(argv[++i] ?? ''));
    } else if (arg === '--gateway') {
      gatewayUrl = String(argv[++i] ?? '').trim();
      gatewayExplicit = true;
    } else if (arg === '--token') {
      token = String(argv[++i] ?? '').trim();
    } else if (arg === '--output-json') {
      outputJsonPath = resolve(String(argv[++i] ?? ''));
    } else if (arg === '--output-md') {
      outputMdPath = resolve(String(argv[++i] ?? ''));
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    mode,
    channels,
    bossDataDir,
    includeIcpCompanies,
    maxIcpCompanies,
    xhsQueries,
    maxNotesPerQuery,
    maxImagesPerNote,
    skipOcr,
    xhsBin,
    cvPdfPath,
    gatewayUrl,
    gatewayExplicit,
    token,
    outputJsonPath,
    outputMdPath,
    help,
  };
}

function usageText() {
  return [
    'Usage: node mdn-foundry/sync/collect-social-job-leads.mjs [options]',
    '',
    'Options:',
    '  --dry-run                     Collect, classify & build Tier-2 drafts offline without mutating MDNCompany (default)',
    '  --apply                       Opt-in: stage sanitized sales signals for matched orgs on loopback Gateway (NEVER auto-sends)',
    '  --channels <boss,xhs>         Comma-separated channels (default: boss,xhs)',
    `  --boss-data-dir <dir>         Local read-only Boss Zhipin data dir (default: ${DEFAULT_BOSS_DATA_DIR})`,
    '  --include-icp-companies       Include supplementary high-ICP AI companies from gate-decisions (default: true)',
    '  --no-include-icp-companies    Skip gate-decisions ICP company aggregation',
    '  --max-icp-companies <N>       Max supplementary ICP companies (default: 20)',
    `  --xhs-queries <csv>           Xiaohongshu search queries (default: ${DEFAULT_XHS_QUERIES.join(',')})`,
    `  --max-notes-per-query <N>     Bounded notes read per XHS query (default: ${MAX_NOTES_PER_QUERY_DEFAULT}, hard cap: 20)`,
    `  --max-images-per-note <N>     Max WB_DFT images OCRed per XHS note (default: ${MAX_IMAGES_PER_NOTE_DEFAULT}, hard cap: 9)`,
    '  --skip-ocr                    Disable macOS Vision OCR (useful for fast unit tests / non-macOS)',
    `  --xhs-bin <path>              Path to local xhs CLI binary (default: ${DEFAULT_XHS_BIN})`,
    '  --cv-pdf-path <path>          Optional Sonic CV PDF path (env: MDN_SONIC_CV_PDF_PATH)',
    '  --gateway <url>               Optional loopback MDNCompany Gateway URL for read-only dedupe lookup',
    '  --token <token>               Optional crm-sync Bearer token (only used with --gateway or --apply)',
    '  --output-json <path>          Write sanitized JSON report atomically (0600)',
    '  --output-md <path>            Write sanitized Markdown summary report atomically (0600)',
    '  -h, --help                    Show this help message',
  ].join('\n');
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(usageText());
      process.exit(0);
    }
    const report = await collectSocialJobLeads(opts);
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    const safeMsg = desensitizeLeadText(error instanceof Error ? error.message : String(error), 800, 'error');
    console.error(JSON.stringify({ status: 'error', error: safeMsg }));
    process.exit(1);
  }
}
