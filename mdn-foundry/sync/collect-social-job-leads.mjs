#!/usr/bin/env node
/**
 * Dual-Channel Social & Job Leads Collector (v2) -> Native MDNCompany Ontology (:4780)
 * Governed Intake & Tier-2 Approval-Gated Outreach Pipeline.
 *
 * Channels:
 *   - `boss`: 100% READ-ONLY local collector reading chat-snapshot-latest.json, chat-threads.ndjson,
 *             ledger.json, and gate-decisions.jsonl (+ objects) under --boss-data-dir
 *             (ZERO HTTP requests to zhipin.com).
 *   - `xhs`:  Read-only `xhs` CLI collector with conservative 2-5s randomized pacing,
 *             Antigravity `gemini-4-neon-xhigh` multimodal VLM extraction on carousel images,
 *             and immediate fail-closed stop on auth/CAPTCHA/429/risk errors.
 *
 * Governance & Safety Invariants:
 *   - Enforces strict `--window-days` recency filter (default 14 days) on BOTH Boss & XHS.
 *   - Default mode is `--dry-run` (read-only live :4780 Ontology dedupe when reachable; ZERO mutations).
 *   - Opt-in `--apply` executes sanctioned MDNCompany Ontology actions:
 *       RegisterOrganization -> RegisterPerson -> RecordOpportunity -> LinkCrmRelationships
 *       -> SubmitCrmSalesSignal -> RecordEvidence -> UpsertOutreachThread
 *       -> Isolated Scenario: ProposeOutreachFollowUp + SubmitScenarioReviewForMerge.
 *   - NEVER auto-sends any external email, Xiaohongshu DM/comment, or Boss Zhipin reply.
 *   - Every external dispatch stays in Tier-2 HITL (`pending_approval`) awaiting Sonic Feishu card approval.
 */
import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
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
  DEFAULT_PROXY_CONFIG_PATH,
  DEFAULT_VISION_BASE_URL,
  DEFAULT_VISION_MODEL,
  DEFAULT_WINDOW_DAYS,
  DEFAULT_XHS_BIN,
  DEFAULT_XHS_QUERIES,
  MAX_IMAGES_PER_NOTE_DEFAULT,
  MAX_NOTES_PER_QUERY_DEFAULT,
  collectXhsLeads,
  resolveDefaultXhsQueries,
} from './social-job-leads-xhs.mjs';
import { organizationNames } from './organization-names.mjs';

export const VALID_SOCIAL_CHANNELS = ['boss', 'xhs'];
export const DEFAULT_GATEWAY_URL = 'http://127.0.0.1:4780';
const MAX_QUERY_PAGES = 50;
const RESERVED_CRM_ID_PREFIXES = ['org-acc_', 'org-par_', 'person-con_'];
const DEFAULT_REVIEWER_ID = 'sonic-reviewer';

const XHS_NO_DM_NOTICE =
  'xhs CLI 不支持小红书网页私信（Web DM），且系统严禁自动评论/私信；本线索仅在本体登记并生成待办草稿，需 Sonic 人工审阅后在小红书端手动触达。';
const BOSS_READONLY_NOTICE =
  'Boss 直聘采集器严格只读本地数据（零请求 zhipin.com）；系统严禁自动回复，需 Sonic 人工审阅后在 Boss 端手动回复。';

const ACTION_SCHEMA_BY_NAME = new Map();

function registerActionSchemas(actionTypes) {
  if (!Array.isArray(actionTypes)) return;
  for (const a of actionTypes) {
    if (a?.apiName) ACTION_SCHEMA_BY_NAME.set(a.apiName, a);
  }
}

// Optional local schema loading when running inside the Forge repo tree.
// Deployed runtimes (e.g. ~/.mdn-company/runtime/sync/) do NOT bundle ../ontology.mjs
// and safely fall back to live :4780/ontology schemas + built-in runtime invariants.
const LOCAL_ONTOLOGY_URL = new URL('../ontology.mjs', import.meta.url);
if (existsSync(LOCAL_ONTOLOGY_URL)) {
  try {
    const mod = await import(LOCAL_ONTOLOGY_URL.href);
    registerActionSchemas(mod?.ontology?.actionTypes);
  } catch {
    // Ignore local ontology load errors outside Forge repo tree
  }
}

function sha256Hex(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function salesKey(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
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
  if (atIdx <= 0) return null;
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx + 1);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***[at]${domain}`;
}

export function maskWechatForSanitizedReport(wechat) {
  const clean = String(wechat ?? '').trim();
  if (!clean) return null;
  if (clean.length <= 3) return `${clean[0]}***`;
  return `${clean.slice(0, 2)}***${clean.slice(-2)}`;
}

export function desensitizeLeadText(raw, maxLen = 400, fallback = '', extraRedactTokens = []) {
  if (raw === null || raw === undefined) return fallback;
  let text = String(raw);
  text = text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (m) => maskEmailForSanitizedReport(m) || '[EMAIL]');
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

function assertNoSecretLeakage(value, contextLabel = 'report') {
  const findings = scanSensitiveLeakage(value).filter((f) => f.kind === 'api_secret');
  if (findings.length > 0) {
    throw new Error(`Secret leakage blocked in ${contextLabel}: ${findings.map((f) => f.path).join(', ')}`);
  }
}

export function normalizeCompanyName(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/(?:信息技术|科技发展|网络科技|智能科技|人工智能|科技|信息|集团|股份|控股)?有限公司$/gu, '')
    .replace(/\b(?:inc|ltd|limited|corp|corporation|llc|co|tech|technology|technologies)\b\.?/gi, '')
    .replace(/[\s·\-_()（）【】[\]….]+/g, '')
    .trim();
}

function assertLoopbackGatewayUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(parsed.hostname)) {
    throw new Error(`Gateway URL must be loopback HTTP (127.0.0.1/localhost), got: ${rawUrl}`);
  }
  return parsed.origin;
}

/**
 * Resolve operator (preferred for full CRM Ontology write actions) or crm-sync Bearer token.
 * NEVER logs or returns token in reports.
 */
export async function resolveOntologyToken(explicitToken, { preferOperator = true } = {}) {
  if (explicitToken && explicitToken.trim()) return { token: explicitToken.trim(), alias: 'explicit' };
  const opEnv = process.env.MDN_OPERATOR_TOKEN?.trim() || process.env.MDN_COMPANY_OPERATOR_TOKEN?.trim();
  const crmEnv = process.env.MDN_CRM_SYNC_TOKEN?.trim();
  if (preferOperator && opEnv) return { token: opEnv, alias: 'operator' };
  if (!preferOperator && crmEnv) return { token: crmEnv, alias: 'crm-sync' };

  const homeDir = process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company');
  const tokensPath = resolve(join(homeDir, 'tokens.json'));
  try {
    const doc = JSON.parse(await readFile(tokensPath, 'utf8'));
    const order = preferOperator ? ['operator', 'crm-sync', 'sales-readonly'] : ['crm-sync', 'operator', 'sales-readonly'];
    for (const alias of order) {
      const tok = doc?.tokens?.[alias]?.token;
      if (typeof tok === 'string' && tok.trim()) return { token: tok.trim(), alias };
    }
  } catch {
    // Missing local tokens file
  }
  if (crmEnv) return { token: crmEnv, alias: 'crm-sync' };
  if (opEnv) return { token: opEnv, alias: 'operator' };
  return { token: null, alias: null };
}

/**
 * Validate an action payload against the real MDNCompany Ontology action JSON Schema + runtime invariants.
 */
export function validateOntologyActionPayload(actionName, input) {
  const errors = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return [`${actionName}: input must be an object`];
  }

  if (ACTION_SCHEMA_BY_NAME.size > 0) {
    const def = ACTION_SCHEMA_BY_NAME.get(actionName);
    if (!def) {
      return [`Unknown MDNCompany Ontology action: ${actionName}`];
    }

    const schema = def.parameters || {};
    const props = schema.properties || {};
    const required = Array.isArray(schema.required) ? schema.required : [];

    for (const reqKey of required) {
      if (input[reqKey] === undefined || input[reqKey] === null) {
        errors.push(`${actionName}: missing required property '${reqKey}'`);
      }
    }

    if (schema.additionalProperties === false) {
      for (const key of Object.keys(input)) {
        if (!(key in props)) {
          errors.push(`${actionName}: unexpected additional property '${key}'`);
        }
      }
    }

    for (const [key, val] of Object.entries(input)) {
      if (val === undefined) continue;
      const pSchema = props[key];
      if (!pSchema) continue;

      if (pSchema.type === 'string') {
        if (typeof val !== 'string') {
          errors.push(`${actionName}.${key}: expected string`);
          continue;
        }
        if (pSchema.minLength && val.length < pSchema.minLength) {
          errors.push(`${actionName}.${key}: length ${val.length} < minLength ${pSchema.minLength}`);
        }
        if (pSchema.maxLength && val.length > pSchema.maxLength) {
          errors.push(`${actionName}.${key}: length ${val.length} > maxLength ${pSchema.maxLength}`);
        }
        if (pSchema.enum && !pSchema.enum.includes(val)) {
          errors.push(`${actionName}.${key}: '${val}' not in enum [${pSchema.enum.join(', ')}]`);
        }
        if (pSchema.pattern && !new RegExp(pSchema.pattern).test(val)) {
          errors.push(`${actionName}.${key}: '${val}' does not match pattern ${pSchema.pattern}`);
        }
        if (pSchema.format === 'date-time' && !Number.isFinite(Date.parse(val))) {
          errors.push(`${actionName}.${key}: invalid date-time '${val}'`);
        }
      } else if (pSchema.type === 'integer') {
        if (!Number.isInteger(val)) errors.push(`${actionName}.${key}: expected integer`);
        if (pSchema.minimum !== undefined && val < pSchema.minimum) errors.push(`${actionName}.${key}: < minimum ${pSchema.minimum}`);
        if (pSchema.maximum !== undefined && val > pSchema.maximum) errors.push(`${actionName}.${key}: > maximum ${pSchema.maximum}`);
      } else if (pSchema.type === 'number') {
        if (typeof val !== 'number' || !Number.isFinite(val)) errors.push(`${actionName}.${key}: expected finite number`);
      } else if (pSchema.type === 'object') {
        if (!val || typeof val !== 'object' || Array.isArray(val)) {
          errors.push(`${actionName}.${key}: expected object ref`);
        } else if (pSchema.properties?.type?.enum) {
          if (!pSchema.properties.type.enum.includes(val.type)) {
            errors.push(`${actionName}.${key}.type: expected ${pSchema.properties.type.enum.join('|')}, got ${val.type}`);
          }
          if (typeof val.id !== 'string' || val.id.length === 0) {
            errors.push(`${actionName}.${key}.id: required non-empty string`);
          }
        }
      } else if (pSchema.type === 'array') {
        if (!Array.isArray(val)) errors.push(`${actionName}.${key}: expected array`);
      }
    }
  }

  // Runtime implementation.mjs invariants
  if ((actionName === 'RegisterOrganization' || actionName === 'RegisterPerson') && typeof input.id === 'string') {
    if (RESERVED_CRM_ID_PREFIXES.some((p) => input.id.startsWith(p))) {
      errors.push(`${actionName}.id: uses reserved CRM prefix (${input.id})`);
    }
  }
  if (actionName === 'LinkCrmRelationships') {
    const hasPersonOp = input.person !== undefined || input.organizations !== undefined;
    if (hasPersonOp && (input.person === undefined || input.organizations === undefined)) {
      errors.push('LinkCrmRelationships: NEVER pass person without organizations (or vice versa)');
    }
    const hasOppOp = input.opportunity !== undefined || input.organization !== undefined || input.primaryContact !== undefined;
    if (hasOppOp && (input.opportunity === undefined || (input.organization === undefined && input.primaryContact === undefined))) {
      errors.push('LinkCrmRelationships: opportunity op requires opportunity + (organization or primaryContact)');
    }
    if (!hasPersonOp && !hasOppOp) {
      errors.push('LinkCrmRelationships: requires at least one valid link operation');
    }
  }
  if (actionName === 'ProposeOutreachFollowUp') {
    if (scanSensitiveLeakage(input.followUpStrategySummary || '').length > 0) {
      errors.push('ProposeOutreachFollowUp.followUpStrategySummary: must not contain raw PII');
    }
    if (
      input.dispatchOperation !== 'task_create' &&
      /\b(?:short\s+call|quick\s+call|jump\s+on\s+a\s+call|hop\s+on\s+a\s+call|phone\s+call)\b|约个?电话|打个?电话|语音通话/i.test(
        String(input.draftBody || ''),
      )
    ) {
      errors.push('ProposeOutreachFollowUp.draftBody: must stay async email-first (no phone/short call wording)');
    }
  }

  return errors;
}

export function createLoopbackGatewayClient(gatewayOrigin, token, { fetchImpl = fetch, timeoutMs = 25_000 } = {}) {
  const headers = {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  };

  async function requestJson(path, body, reqTimeout = timeoutMs) {
    const res = await fetchImpl(`${gatewayOrigin}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'error',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(reqTimeout),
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
    const { status, data } = await requestJson('/health', undefined, Math.min(timeoutMs, 25_000));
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

  async function getObject(type, id) {
    try {
      const { status, data } = await requestJson('/ontology/query', {
        query: { type, where: { id } },
      });
      if (status === 200 && Array.isArray(data?.items) && data.items.length > 0) {
        return data.items[0];
      }
    } catch {
      // Fall through to read_object service fallback
    }
    try {
      const { status, data } = await requestJson('/ontology/services/read_object', {
        object: { type, id },
      });
      if (status === 200 && data && typeof data === 'object') {
        const obj = data.item ?? data.object ?? data;
        if (obj && typeof obj === 'object' && (obj.revision != null || obj.ref?.id || obj.properties)) {
          return obj;
        }
      }
    } catch {
      // Ignore fallback lookup errors when endpoint is unstubbed in minimal mocks
    }
    return null;
  }

  async function invokeAction(action, requestId, input, { scenarioId = null } = {}) {
    const payload = { action, requestId, input, ...(scenarioId ? { scenarioId } : {}) };
    const { status, data } = await requestJson('/ontology/actions', payload, 30_000);
    if (status !== 200) {
      const err = new Error(`${action}(${requestId}) HTTP ${status}: ${desensitizeLeadText(JSON.stringify(data), 240)}`);
      err.httpStatus = status;
      err.responseData = data;
      throw err;
    }
    return data;
  }

  async function createScenario({ requestId, name, description }) {
    const { status, data } = await requestJson(
      '/ontology/scenarios',
      { requestId, name, description, kind: 'persisted' },
      25_000,
    );
    if (status !== 200 && status !== 201) {
      const err = new Error(`CreateScenario(${requestId}) HTTP ${status}: ${desensitizeLeadText(JSON.stringify(data), 200)}`);
      err.httpStatus = status;
      err.responseData = data;
      throw err;
    }
    return data;
  }

  async function inspectScenario(scenarioId) {
    const { status, data } = await requestJson(`/ontology/scenarios/${scenarioId}`, undefined, 20_000);
    if (status !== 200) {
      const err = new Error(`InspectScenario(${scenarioId}) HTTP ${status}`);
      err.httpStatus = status;
      err.responseData = data;
      throw err;
    }
    return data;
  }

  async function fetchOntologySchemas() {
    try {
      const { status, data } = await requestJson('/ontology', undefined, 15_000);
      if (status !== 200 || !data || typeof data !== 'object') return [];
      const def = data.ontology || data.definition || data;
      return Array.isArray(def?.actionTypes) ? def.actionTypes : [];
    } catch {
      return [];
    }
  }

  return { health, queryAll, getObject, invokeAction, createScenario, inspectScenario, fetchOntologySchemas };
}

/**
 * Load existing MDNCompany Ontology graph (read-only) for live deduplication across
 * Organization, Person, Opportunity, CommunicationIntake, and OutreachThread.
 */
export async function loadMdnDedupeGraph(client) {
  if (ACTION_SCHEMA_BY_NAME.size === 0 && typeof client.fetchOntologySchemas === 'function') {
    const liveSchemas = await client.fetchOntologySchemas().catch(() => []);
    registerActionSchemas(liveSchemas);
  }
  const [organizations, persons, opportunities, intakes, outreachThreads] = await Promise.all([
    client.queryAll({ type: 'Organization' }).catch(() => []),
    client.queryAll({ type: 'Person' }).catch(() => []),
    client.queryAll({ type: 'Opportunity' }).catch(() => []),
    client.queryAll({ type: 'CommunicationIntake' }).catch(() => []),
    client.queryAll({ type: 'OutreachThread' }).catch(() => []),
  ]);

  const orgByNormName = new Map();
  const orgById = new Map();
  for (const org of organizations) {
    const p = org?.properties ?? {};
    const id = org?.ref?.id || p.id;
    if (id) orgById.set(id, org);
    const names = organizationNames(p, { includeLegalName: true });
    for (const n of names) {
      const norm = normalizeCompanyName(n);
      if (norm.length >= 2 && !orgByNormName.has(norm)) {
        orgByNormName.set(norm, org);
      }
    }
  }

  const personByChannelRef = new Map();
  const personByNameAndOrg = new Map();
  const personOrgIds = new Map();
  for (const person of persons) {
    const p = person?.properties ?? {};
    const pid = person?.ref?.id || p.id;
    if (typeof p.channelRef === 'string' && p.channelRef.trim()) {
      personByChannelRef.set(p.channelRef.trim().toLowerCase(), person);
    }
    const orgId = p.organizationId || p.organization?.id || null;
    if (pid && orgId) personOrgIds.set(pid, orgId);
    if (typeof p.name === 'string' && p.name.trim() && orgId) {
      personByNameAndOrg.set(`${orgId}::${p.name.trim().toLowerCase()}`, person);
    }
  }

  const oppBySourceId = new Map();
  const oppByNameKey = new Map();
  for (const opp of opportunities) {
    const p = opp?.properties ?? {};
    if (typeof p.sourceId === 'string' && p.sourceId.trim()) {
      oppBySourceId.set(p.sourceId.trim(), opp);
    }
    if (typeof p.name === 'string' && p.name.trim()) {
      oppByNameKey.set(p.name.trim().toLowerCase(), opp);
    }
  }

  const existingIntakeSourceIds = new Set();
  for (const intake of intakes) {
    const sid = intake?.properties?.sourceId;
    if (typeof sid === 'string' && sid.trim()) existingIntakeSourceIds.add(sid.trim());
  }

  const outreachThreadById = new Map();
  const outreachThreadByRef = new Map();
  const outreachThreadBySourceId = new Map();
  for (const thr of outreachThreads) {
    const p = thr?.properties ?? {};
    const tid = thr?.ref?.id || p.id;
    if (tid) outreachThreadById.set(tid, thr);
    if (p.channel && p.threadRef) {
      outreachThreadByRef.set(`${p.channel}:${p.threadRef}`, thr);
    }
    if (typeof p.sourceId === 'string' && p.sourceId.trim()) {
      outreachThreadBySourceId.set(p.sourceId.trim(), thr);
    }
  }

  return {
    counts: {
      organizations: organizations.length,
      persons: persons.length,
      opportunities: opportunities.length,
      communicationIntakes: intakes.length,
      outreachThreads: outreachThreads.length,
    },
    orgByNormName,
    orgById,
    personByChannelRef,
    personByNameAndOrg,
    oppBySourceId,
    oppByNameKey,
    existingIntakeSourceIds,
    outreachThreadById,
    outreachThreadByRef,
    outreachThreadBySourceId,
  };
}

/**
 * Build tailored Chinese async outreach draft compliant with MDNCompany `ProposeOutreachFollowUp`
 * invariants (pure Chinese for zh threads, ZERO phone/short-call phrasing, Tier-2 HITL only).
 */
export function buildOutreachDraft(lead, { cvPdfPath = null } = {}) {
  const isB2b = lead.leadType === 'company_b2b';
  const companyDisplay = desensitizeLeadText(lead.companyName || lead.contactName || '贵司团队', 80, '贵司团队');
  const roleDisplay = desensitizeLeadText(lead.positionTitle || 'AI Agent 架构与落地', 100, 'AI Agent 架构与落地');
  const hasEmail = Boolean(lead.contactEmail);
  const cvConfigured = Boolean(cvPdfPath && existsSync(cvPdfPath));

  const outreachChannel = hasEmail
    ? 'email'
    : lead.sourceChannel === 'xiaohongshu'
      ? 'manual_xhs_dm_or_comment'
      : 'manual_boss_reply';

  const cvNotice = isB2b
    ? null
    : cvConfigured
      ? '已配置 Sonic PDF CV 路径（待 Sonic 飞书审批确认后附带）。'
      : '待补附件：Sonic PDF CV 路径尚未配置（可通过 --cv-pdf-path 或 MDN_SONIC_CV_PDF_PATH 指定），请在审批放行前手动附上最新 PDF 简历。';

  const pitchDeckNotice = isB2b
    ? '建议附带 ManDoNothing · Operation Front 企业能力单页或定制 Pitch Deck（详见 sales/01-capability-sheet.md）。'
    : null;

  const channelNotice =
    outreachChannel === 'manual_xhs_dm_or_comment'
      ? XHS_NO_DM_NOTICE
      : outreachChannel === 'manual_boss_reply'
        ? BOSS_READONLY_NOTICE
        : '已提取到投递/联系邮箱，已组装 Tier-2 ExternalDispatch 邮件草稿（零自动发送），等待 Sonic 飞书审批卡片放行。';

  let subject;
  let body;

  if (isB2b) {
    subject = `关于「${roleDisplay.slice(0, 40)}」的企业 AI Agent 架构与落地合作交流 — ManDoNothing`;
    body = [
      `您好（${companyDisplay} 团队），`,
      '',
      `关注到贵司近期在「${roleDisplay}」方向的推进需求。我们是 ManDoNothing（产品化服务：Operation Front），专注帮助企业建设可审计、可治理的 AI Agent 基础设施与 AI-Native 研发/运营作业系统。`,
      '',
      '我们在多智能体编排、SDD/TDD 工程化导入、MCP/Tool 工作流落地与人机审批控制框架方面有成熟交付实践。如方向契合，欢迎直接回复邮件交流贵司目标场景，我方也可为您同步一版 ManDoNothing 能力单页与定制方案简报。',
      '',
      '顺颂商祺，',
      'Sonic · ManDoNothing（Operation Front）',
    ].join('\n');
  } else {
    subject = `应聘 / 交流「${roleDisplay.slice(0, 40)}」— Sonic（AI Agent 架构与工程）`;
    body = [
      `您好（${companyDisplay} 招聘与技术团队），`,
      '',
      `看到贵司正在招募「${roleDisplay}」，对方向高度匹配。我长期聚焦企业级 AI Agent 架构设计、Harness Engineering、多智能体与 MCP/Tool 工作流编排、Agent Evaluation 质量闭环以及 AI-Native 研发效能落地。`,
      '',
      '期待通过邮件为您同步我的完整简历与代表性项目经历（涵盖从 0→1 Agent 系统架构设计与生产级治理实践），方便的话欢迎直接回复邮件进一步沟通岗位目标与团队方向。',
      '',
      cvNotice,
      '',
      '此致，',
      'Sonic',
    ].join('\n');
  }

  return {
    outreachChannel,
    leadType: lead.leadType,
    subject: desensitizeLeadText(subject, 240),
    body: desensitizeLeadText(body, 3200),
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
 * Plan exact schema-valid MDNCompany Ontology actions for a single fresh qualified lead.
 */
export function planOntologyActionsForLead(
  lead,
  {
    dedupeGraph = null,
    plannedState = { orgIdsByNorm: new Map(), personIdsByKey: new Map(), oppIdsByKey: new Map(), threadIds: new Set() },
    ownerPersonId = DEFAULT_OWNER_PERSON_ID,
    cvPdfPath = null,
    nowIso = new Date().toISOString(),
  } = {},
) {
  const sourceChannel = lead.sourceChannel;
  const occurredAt = lead.sourceTimestamp || nowIso;
  const rawIdentity =
    lead.intentSignal === 'high_icp_company'
      ? `boss-icp:${normalizeCompanyName(lead.companyName)}`
      : sourceChannel === 'boss_zhipin'
        ? `boss-warm:${lead.conversationKey || lead.companyName || lead.contactName}`
        : `xhs-note:${lead.noteId || lead.sourceUrl || lead.companyName}`;

  const dedupeKey = `social:${sourceChannel}:${safeHexKey(rawIdentity, 20)}`;
  const sourceId = `social-${sourceChannel === 'boss_zhipin' ? 'boss' : 'xhs'}-${safeHexKey(rawIdentity, 16)}`;
  const projectKey = safeHexKey(`proj:${rawIdentity}`, 16, sourceChannel === 'boss_zhipin' ? 'boss-' : 'xhs-');
  const peerFingerprint = safeHexKey(`peer:${rawIdentity}`, 16, 'peer-');
  const actions = [];

  const normComp = normalizeCompanyName(lead.companyName);
  const existingOrg = normComp ? dedupeGraph?.orgByNormName?.get(normComp) ?? null : null;
  const alreadyPlannedOrgId = normComp ? plannedState.orgIdsByNorm.get(normComp) ?? null : null;

  let orgId = existingOrg?.ref?.id || existingOrg?.properties?.id || alreadyPlannedOrgId || null;
  let orgActionKind = existingOrg ? 'matched_existing' : alreadyPlannedOrgId ? 'reused_in_batch' : 'none';

  // 1. RegisterOrganization (when companyName present and not yet registered)
  const companyCategory = lead.companyCategory || 'unknown';
  const companyStage = lead.companyStage || 'unknown';
  const isAiNativeOrStartup = Boolean(lead.isAiNativeOrStartup);
  const isInternOrCampusOnly = Boolean(lead.isInternOrCampusOnly);
  const orgCategoryTag =
    companyCategory !== 'unknown' || companyStage !== 'unknown'
      ? `${companyCategory}/${companyStage}, `
      : '';

  if (lead.companyName && normComp.length >= 2 && !orgId) {
    orgId = safeHexKey(`org:${normComp}`, 12, 'org-social-');
    plannedState.orgIdsByNorm.set(normComp, orgId);
    orgActionKind = 'create';
    actions.push({
      action: 'RegisterOrganization',
      targetId: orgId,
      summary: `登记新组织 ${lead.companyName}`,
      input: {
        id: orgId,
        name: lead.companyName.slice(0, 200),
        orgRole: 'prospect',
        customerStatus: 'target',
        sourceChannel,
        notes: desensitizeLeadText(
          `来自 ${sourceChannel}（${orgCategoryTag}${lead.intentSignal}）：${lead.positionTitle || lead.summary}`,
          500,
          `${sourceChannel} prospect`,
        ),
        sourceSystem: 'social_job_leads',
        sourceId: `org-${sourceId}`,
        sourceVersion: 'social-leads-v2',
        occurredAt,
        confirmationState: 'provisional',
      },
    });
  }

  // 2. RegisterPerson (when contactName, contactEmail, or contactWechat is present)
  const hasContactInfo = Boolean(lead.contactName || lead.contactEmail || lead.contactWechat);
  const personChannelRef = lead.contactEmail
    ? `email:${lead.contactEmail}`
    : lead.contactWechat
      ? `wechat:${lead.contactWechat}`
      : lead.sourceUrl
        ? `${sourceChannel}:${lead.sourceUrl}`
        : `${sourceChannel}:${sourceId}`;

  const existingPerson =
    (lead.contactEmail && dedupeGraph?.personByChannelRef?.get(`email:${lead.contactEmail.toLowerCase()}`)) ||
    (lead.contactWechat && dedupeGraph?.personByChannelRef?.get(`wechat:${lead.contactWechat.toLowerCase()}`)) ||
    (orgId && lead.contactName && dedupeGraph?.personByNameAndOrg?.get(`${orgId}::${lead.contactName.trim().toLowerCase()}`)) ||
    null;

  const personKeys = [];
  if (lead.contactEmail) personKeys.push(`email:${lead.contactEmail.toLowerCase()}`);
  if (lead.contactWechat) personKeys.push(`wechat:${lead.contactWechat.toLowerCase()}`);
  if (normComp && lead.contactName) personKeys.push(`orgname:${normComp}:${lead.contactName.trim().toLowerCase()}`);
  const alreadyPlannedPersonId = personKeys.map((k) => plannedState.personIdsByKey.get(k)).find(Boolean) ?? null;

  let personId = existingPerson?.ref?.id || existingPerson?.properties?.id || alreadyPlannedPersonId || null;
  let personActionKind = existingPerson ? 'matched_existing' : alreadyPlannedPersonId ? 'reused_in_batch' : 'none';

  if (hasContactInfo && !personId) {
    personId = safeHexKey(`person:${personKeys[0] || sourceId}`, 12, 'person-social-');
    for (const k of personKeys) plannedState.personIdsByKey.set(k, personId);
    personActionKind = 'create';
    const personName = (lead.contactName || (lead.companyName ? `${lead.companyName} 联系人` : 'Social Lead Contact')).slice(0, 120);
    const personInput = {
      id: personId,
      name: personName,
      contactValidity: lead.contactEmail || lead.contactWechat ? 'reachable' : 'pending',
      channelRef: personChannelRef.slice(0, 300),
      sourceSystem: 'social_job_leads',
      sourceId: `person-${sourceId}`,
      sourceVersion: 'social-leads-v2',
      occurredAt,
      confirmationState: 'provisional',
      ...(orgId ? { organization: { type: 'Organization', id: orgId } } : {}),
      ...(lead.contactTitle ? { roleTitle: lead.contactTitle.slice(0, 120) } : {}),
    };
    actions.push({
      action: 'RegisterPerson',
      targetId: personId,
      summary: `登记联系人 ${personName}`,
      input: personInput,
    });
  }

  const draft = buildOutreachDraft(lead, { cvPdfPath });
  const isHighIntent =
    lead.leadType === 'company_b2b' ||
    Boolean(lead.contactEmail) ||
    ['warm_pricing_or_b2b', 'warm_resume_or_email', 'warm_engaged'].includes(lead.intentSignal);

  // 3. RecordOpportunity + LinkCrmRelationships (NEVER pass `person` without `organizations`!)
  const oppTitle = desensitizeLeadText(
    `${lead.companyName || lead.contactName || 'AI 线索'} · ${lead.positionTitle || (lead.leadType === 'company_b2b' ? '企业 AI 合作' : 'AI 架构/工程机会')}`,
    200,
    'AI 商机线索',
  );
  const existingOpp =
    dedupeGraph?.oppBySourceId?.get(sourceId) ||
    dedupeGraph?.oppByNameKey?.get(oppTitle.toLowerCase()) ||
    null;
  const oppKey = `${orgId || 'no-org'}:${oppTitle.toLowerCase()}`;
  const alreadyPlannedOppId = plannedState.oppIdsByKey.get(oppKey) ?? null;

  let oppId = existingOpp?.ref?.id || existingOpp?.properties?.id || alreadyPlannedOppId || null;
  let oppActionKind = existingOpp ? 'matched_existing' : alreadyPlannedOppId ? 'reused_in_batch' : 'none';

  const nextActionText = desensitizeLeadText(
    draft.outreachChannel === 'email'
      ? `审批 Tier-2 邮件草稿（${lead.leadType === 'company_b2b' ? 'ManDoNothing 能力单页' : 'Sonic 简历'}）并由 Sonic 决定外发`
      : draft.outreachChannel === 'manual_xhs_dm_or_comment'
        ? '人工在小红书 App/网页端私信或评论跟进（xhs CLI 不支持网页私信）'
        : '人工在 Boss 直聘端回复跟进（本采集器严格只读）',
    240,
  );

  if (isHighIntent && !oppId) {
    oppId = safeHexKey(`opp:${sourceId}`, 12, 'opp-social-');
    plannedState.oppIdsByKey.set(oppKey, oppId);
    oppActionKind = 'create';
    actions.push({
      action: 'RecordOpportunity',
      targetId: oppId,
      summary: `创建商机/机会 ${oppTitle.slice(0, 60)}`,
      input: {
        id: oppId,
        name: oppTitle,
        stage: 'lead',
        ownerPerson: { type: 'Person', id: ownerPersonId },
        ...(orgId ? { organization: { type: 'Organization', id: orgId } } : {}),
        ...(personId ? { primaryContact: { type: 'Person', id: personId } } : {}),
        opportunityType: lead.leadType === 'company_b2b' ? 'sales' : 'recruiting',
        pipelineTrack: lead.leadType === 'company_b2b' ? 'client_sales' : 'talent_recruiting',
        nextAction: nextActionText,
        sourceSystem: 'social_job_leads',
        sourceId,
        sourceVersion: 'social-leads-v2',
        occurredAt,
        confirmationState: 'provisional',
      },
    });

    // LinkCrmRelationships: strictly `{ opportunity, primaryContact, ...(organization) }` — NEVER `person` without `organizations`!
    if (personId) {
      actions.push({
        action: 'LinkCrmRelationships',
        targetId: oppId,
        summary: `绑定商机主联系人 ${personId}`,
        input: {
          opportunity: { type: 'Opportunity', id: oppId },
          primaryContact: { type: 'Person', id: personId },
          ...(orgId ? { organization: { type: 'Organization', id: orgId } } : {}),
        },
      });
    }
  }

  // 4. SubmitCrmSalesSignal (for company_b2b leads linked to an Organization)
  const bridgeChannel = lead.contactEmail ? 'feishu_mail' : 'feishu_im';
  if (lead.leadType === 'company_b2b' && orgId) {
    actions.push({
      action: 'SubmitCrmSalesSignal',
      targetId: `ev-sales-${salesKey([bridgeChannel, sourceId, orgId, projectKey]).slice(0, 12)}`,
      summary: `提交 B2B 商务信号 (${lead.companyName || orgId})`,
      input: {
        sourceSystem: bridgeChannel,
        sourceId,
        occurredAt,
        name: desensitizeLeadText(`[${sourceChannel}] ${oppTitle}`, 240),
        projectKey,
        nextAction: nextActionText,
        organization: { type: 'Organization', id: orgId },
        ownerPerson: { type: 'Person', id: ownerPersonId },
        ...(oppId ? { opportunity: { type: 'Opportunity', id: oppId } } : {}),
      },
    });
  }

  // 5. RecordEvidence (ALWAYS recorded per fresh qualified lead preserving full structured provenance!)
  const evidenceId = safeHexKey(`ev:${sourceId}`, 16, 'ev-social-');
  const evidenceMeta = {
    sourceTimestamp: lead.sourceTimestamp,
    sourceChannel: lead.sourceChannel,
    sourceUrl: lead.sourceUrl,
    companyName: lead.companyName,
    companyCategory,
    companyStage,
    isAiNativeOrStartup,
    isInternOrCampusOnly,
    contactName: lead.contactName,
    contactTitle: lead.contactTitle,
    contactEmail: lead.contactEmail,
    contactWechat: lead.contactWechat,
    positionTitle: lead.positionTitle,
    leadType: lead.leadType,
    intentSignal: lead.intentSignal,
    location: lead.location,
    salaryOrBudget: lead.salaryOrBudget,
    visionModel: lead.visionModel || null,
    summary: lead.summary,
  };
  actions.push({
    action: 'RecordEvidence',
    targetId: evidenceId,
    summary: `留存完整线索证据 ${evidenceId}`,
    input: {
      id: evidenceId,
      name: desensitizeLeadText(`[线索证据·${sourceChannel}] ${oppTitle}`, 240),
      kind: 'outreach_activity',
      sourceRef: (lead.sourceUrl || `${sourceChannel}:${sourceId}`).slice(0, 500),
      sourceVersion: lead.visionModel ? `v2:${lead.visionModel}` : 'social-leads-v2',
      occurredAt,
      ...(orgId ? { organization: { type: 'Organization', id: orgId } } : {}),
      ...(oppId ? { opportunity: { type: 'Opportunity', id: oppId } } : {}),
      sourceSystem: sourceChannel,
      sourceId,
      confirmationState: 'provisional',
      notes: JSON.stringify(evidenceMeta).slice(0, 3800),
    },
  });

  // 6. UpsertOutreachThread + Scenario ProposeOutreachFollowUp (Tier-2 ExternalDispatch, ZERO auto-send!)
  const threadRef = sourceId;
  const threadId = `outreach-${salesKey([bridgeChannel, threadRef]).slice(0, 20)}`;
  const existingThread =
    dedupeGraph?.outreachThreadById?.get(threadId) ||
    dedupeGraph?.outreachThreadByRef?.get(`${bridgeChannel}:${threadRef}`) ||
    dedupeGraph?.outreachThreadBySourceId?.get(sourceId) ||
    null;
  const alreadyPlannedThread = Boolean(plannedState.threadIds?.has(threadId));
  const resolvedThreadId = existingThread?.ref?.id || existingThread?.properties?.id || threadId;

  const shouldStageOutreach = isHighIntent;
  const threadActionKind = !shouldStageOutreach
    ? 'none'
    : existingThread
      ? 'matched_existing'
      : alreadyPlannedThread
        ? 'reused_in_batch'
        : 'create';

  if (shouldStageOutreach && !existingThread && !alreadyPlannedThread) {
    plannedState.threadIds?.add(threadId);
    const peerLabel = desensitizeLeadText(
      lead.contactName && lead.companyName
        ? `${lead.companyName} · ${lead.contactName}`
        : lead.companyName || lead.contactName || 'Social Lead',
      120,
      'Social Lead',
    );
    const direction = sourceChannel === 'boss_zhipin' ? 'inbound' : 'outbound';
    actions.push({
      action: 'UpsertOutreachThread',
      targetId: threadId,
      summary: `建立外联线程 ${threadId}`,
      input: {
        channel: bridgeChannel,
        threadRef,
        name: desensitizeLeadText(`${peerLabel} · ${sourceChannel} · ${lead.positionTitle || lead.leadType}`, 400),
        peerLabel,
        peerFingerprint,
        subject: draft.subject,
        direction,
        // Use awaiting_reply (leaving nextFollowUpAt unset) instead of follow_up_due so:
        // 1) DueOutreachFollowUpRule (where replyState === 'follow_up_due') does NOT auto-spawn duplicate Scenarios,
        // 2) CheckOutreachSilence dwell rules remain no-ops while awaiting human review,
        // 3) ProposeOutreachFollowUp (implementation.mjs:4571) accepts 'awaiting_reply' and transitions cleanly to 'follow_up_proposed' on merge.
        forceReplyState: 'awaiting_reply',
        ...(direction === 'inbound' ? { lastInboundAt: occurredAt } : { lastOutboundAt: occurredAt }),
        lastMessageSummary: desensitizeLeadText(lead.summary, 600, oppTitle),
        targetRecipientHint: (lead.contactEmail || lead.contactWechat || lead.sourceUrl || peerLabel).slice(0, 300),
        ownerPerson: { type: 'Person', id: ownerPersonId },
        ...(orgId ? { organization: { type: 'Organization', id: orgId } } : {}),
        ...(oppId ? { opportunity: { type: 'Opportunity', id: oppId } } : {}),
        dataScope: 'company_internal',
        sourceSystem: sourceChannel,
        sourceId,
        occurredAt,
      },
    });

    const dispatchConnector = draft.outreachChannel === 'email' ? 'feishu_mail' : 'feishu_task';
    const dispatchOperation = draft.outreachChannel === 'email' ? 'mail_draft' : 'task_create';
    const targetSummary = desensitizeLeadText(
      draft.outreachChannel === 'email'
        ? `${lead.companyName || peerLabel} (${maskEmailForSanitizedReport(lead.contactEmail)})`
        : `${peerLabel} (${draft.outreachChannel})`,
      240,
    );
    const strategySummary = desensitizeLeadText(
      `来源 ${sourceChannel}（${lead.intentSignal}，${lead.leadType}）：${draft.channelNotice}`,
      600,
    );

    actions.push({
      action: 'ProposeOutreachFollowUp',
      targetId: threadId,
      stagedInScenario: true,
      governanceTier: 'tier2_hitl',
      autoSend: false,
      summary: `Scenario 暂存 Tier-2 外联草稿 (${dispatchConnector}:${dispatchOperation}，待飞书审批)`,
      input: {
        thread: { type: 'OutreachThread', id: threadId },
        strategyAction: draft.outreachChannel === 'email' ? 'send_follow_up' : 'switch_channel',
        cadenceStage: 'd1_receipt_check',
        followUpStrategySummary: strategySummary,
        nextFollowUpDays: 3,
        dispatchConnector,
        dispatchOperation,
        draftSubject: draft.subject,
        draftBody: draft.body,
        draftTargetSummary: targetSummary,
        recipientAddressOrChatId: (lead.contactEmail || lead.contactWechat || peerLabel).slice(0, 280),
        updatedOpportunityNextAction: nextActionText,
      },
    });
  }

  // Validate EVERY planned action against real MDNCompany Ontology schemas
  const schemaValidationErrors = [];
  for (const act of actions) {
    const errs = validateOntologyActionPayload(act.action, act.input);
    for (const e of errs) schemaValidationErrors.push(e);
  }

  const alreadyInIntake = Boolean(dedupeGraph?.existingIntakeSourceIds?.has(sourceId));

  return {
    // First-class top-level structured fields (explicitly guaranteed on EVERY lead!)
    sourceTimestamp: lead.sourceTimestamp || null,
    sourceChannel: lead.sourceChannel,
    sourceUrl: lead.sourceUrl || null,
    companyName: lead.companyName || null,
    companyCategory,
    companyStage,
    isAiNativeOrStartup,
    isInternOrCampusOnly,
    contactName: lead.contactName || null,
    contactTitle: lead.contactTitle || null,
    contactEmail: lead.contactEmail || null,
    contactWechat: lead.contactWechat || null,
    positionTitle: lead.positionTitle || null,
    leadType: lead.leadType,
    intentSignal: lead.intentSignal,
    location: lead.location || null,
    salaryOrBudget: lead.salaryOrBudget || null,
    summary: desensitizeLeadText(lead.summary, 320, oppTitle),
    confidence: Number(lead.confidence ?? 0.8),
    // Masked views & governance / dedupe metadata
    contactEmailMasked: maskEmailForSanitizedReport(lead.contactEmail),
    contactWechatMasked: maskWechatForSanitizedReport(lead.contactWechat),
    dedupeKey,
    sourceId,
    visionModel: lead.visionModel || null,
    emailFromVisionImage: Boolean(lead.emailFromVisionImage),
    outreachChannel: draft.outreachChannel,
    cvAttachmentNotice: draft.cvAttachmentNotice,
    channelNotice: draft.channelNotice,
    dedupe: {
      organizationStatus: orgActionKind,
      organizationId: orgId,
      personStatus: personActionKind,
      personId,
      opportunityStatus: oppActionKind,
      opportunityId: oppId,
      opportunityRevision: Number.isSafeInteger(existingOpp?.revision) && existingOpp.revision >= 1 ? existingOpp.revision : null,
      outreachThreadStatus: threadActionKind,
      outreachThreadId: shouldStageOutreach ? resolvedThreadId : null,
      outreachThreadExists: Boolean(existingThread),
      alreadyInCommunicationIntake: alreadyInIntake,
    },
    plannedActionNames: actions.map((a) => (a.stagedInScenario ? `${a.action}(Scenario/Tier-2)` : a.action)),
    plannedOntologyActions: actions,
    schemaValidationErrors,
    governance: {
      tier: 'tier2_hitl',
      autoSend: false,
      requiresHumanApproval: true,
      approvalSurface: 'feishu_card_2_0',
    },
  };
}

function parsePositiveRevision(value) {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

/**
 * Execute planned MDNCompany Ontology actions in `--apply` mode (strictly ZERO auto-send!).
 */
export async function executeOntologyActionsForLead(lead, client, { reviewerId = DEFAULT_REVIEWER_ID } = {}) {
  const executed = [];
  const errors = [];

  for (const act of lead.plannedOntologyActions) {
    if (act.schemaValidationErrors?.length) {
      errors.push({ action: act.action, error: 'schema_validation_failed' });
      continue;
    }
    const reqId = `social-v2-${safeHexKey(`${lead.sourceId}:${act.action}:${act.targetId}`, 28)}`;

    try {
      const threadAlreadyExists =
        Boolean(lead.dedupe?.outreachThreadExists) ||
        ['existing', 'matched_existing'].includes(lead.dedupe?.outreachThreadStatus);

      if (act.stagedInScenario && act.action === 'ProposeOutreachFollowUp') {
        if (threadAlreadyExists) {
          executed.push({
            action: 'ProposeOutreachFollowUp',
            targetId: act.targetId,
            status: 'idempotent_existing',
            autoSent: false,
          });
          continue;
        }
        const scenReqId = `social-scen-${safeHexKey(`${lead.sourceId}:scenario`, 24)}`;
        const scenario = await client.createScenario({
          requestId: scenReqId,
          name: `Social Lead Outreach: ${desensitizeLeadText(lead.companyName || lead.contactName || lead.sourceId, 80)}`,
          description: `隔离 Scenario 暂存 Tier-2 外联草稿（来源 ${lead.sourceChannel}，零自动发送，待飞书卡片审批）`,
        });
        const scenarioId = scenario.id;
        await client.invokeAction('ProposeOutreachFollowUp', reqId, act.input, { scenarioId });
        const inspected = await client.inspectScenario(scenarioId);
        const submitReqId = `social-submit-${safeHexKey(`${lead.sourceId}:submit`, 24)}`;
        await client.invokeAction('SubmitScenarioReviewForMerge', submitReqId, {
          id: scenarioId,
          revision: inspected.revision,
          reviewers: [reviewerId],
          merge: {
            action: 'MergeOutreachFollowUpProposal',
            input: {
              thread: act.input.thread,
              scenarioId,
              revision: inspected.revision + 1,
            },
          },
        });
        executed.push({
          action: 'ProposeOutreachFollowUp',
          targetId: act.targetId,
          scenarioId,
          status: 'pending_human_approval',
          autoSent: false,
        });
      } else {
        if (act.action === 'UpsertOutreachThread' && threadAlreadyExists) {
          executed.push({
            action: 'UpsertOutreachThread',
            targetId: act.targetId,
            status: 'idempotent_existing',
            autoSent: false,
          });
          continue;
        }
        let actionInput = act.input;
        if (
          act.action === 'SubmitCrmSalesSignal' &&
          act.input?.opportunity?.id &&
          act.input?.nextAction &&
          act.input?.expectedRevision == null
        ) {
          let resolvedRev = null;
          if (typeof client.getObject === 'function') {
            const liveOpp = await client.getObject('Opportunity', act.input.opportunity.id);
            resolvedRev = parsePositiveRevision(
              liveOpp?.revision ?? liveOpp?.object?.revision ?? liveOpp?.item?.revision,
            );
          }
          if (resolvedRev === null) {
            resolvedRev = parsePositiveRevision(lead.dedupe?.opportunityRevision);
          }
          if (resolvedRev === null) {
            resolvedRev = 1;
          }
          actionInput = { ...act.input, expectedRevision: Number(resolvedRev) };
        }
        const res = await client.invokeAction(act.action, reqId, actionInput);
        executed.push({
          action: act.action,
          targetId: act.targetId,
          status: 'applied',
          autoSent: false,
          result: res,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (err?.httpStatus === 409 && /already used|already exists/i.test(msg)) {
        executed.push({ action: act.action, targetId: act.targetId, status: 'idempotent_existing', autoSent: false });
      } else {
        errors.push({ action: act.action, targetId: act.targetId, error: desensitizeLeadText(msg, 240) });
      }
    }
  }

  return { executed, errors };
}

/**
 * Render clean Markdown report with structured lead table:
 * - XHS-only runs: [时间 | 公司(类型/阶段) | 联系人 | Email/微信 | 职位/需求 | 拟写入本体动作]
 * - Dual-channel / Boss runs: [时间 | 渠道 | 公司(类型/阶段) | 联系人 | Email/微信 | 职位/需求 | 拟写入 MDNCompany 本体动作]
 */
export function renderMarkdownReport(report, { maskContacts = true } = {}) {
  const s = report.summary;
  const xhsOnly = Array.isArray(report.channels) && report.channels.length === 1 && report.channels[0] === 'xhs';
  const lines = [
    '# Dual-Channel Social & Job Leads Report (v2 — Multimodal Vision + Native MDNCompany Ontology)',
    '',
    `- **Generated At**: ${report.generatedAt}`,
    `- **Mode**: \`${report.mode}\` (Auto-Send: **DISABLED / Tier-2 HITL Approval Required**)`,
    `- **Recency Window**: last **${report.windowDays} days** (\`oldestIncludedAt=${s.oldestIncludedAt || 'n/a'}\`, \`newestIncludedAt=${s.newestIncludedAt || 'n/a'}\`, \`excludedStaleCount=${s.excludedStaleCount}\`)`,
    `- **MDNCompany Ontology (:4780)**: ${report.gatewayConnected ? `connected (${report.gatewayUrl}, existing Orgs=${s.liveOntologyCounts?.organizations ?? 0}, Persons=${s.liveOntologyCounts?.persons ?? 0}, Opps=${s.liveOntologyCounts?.opportunities ?? 0}, Threads=${s.liveOntologyCounts?.outreachThreads ?? 0})` : 'offline local dedupe'}`,
    `- **Vision Model**: \`${s.xhsVisionModel || 'n/a'}\` (calls=${s.xhsVisionCalls}, imagesSent=${s.xhsVisionImagesSent}, visionEmailHits=${s.xhsVisionEmailHits})`,
    `- **XHS AI-Native Startup Targeting**: qualified=${s.xhsQualifiedLeads ?? 0} (aiNativeOrStartup=${s.xhsAiNativeOrStartupLeads ?? 0}), \`excludedInternCount=${s.excludedInternCount ?? 0}\`, \`excludedBigTechCount=${s.excludedBigTechCount ?? 0}\` (\`includeBigTech=${Boolean(report.filters?.includeBigTech)}\`, \`includeInterns=${Boolean(report.filters?.includeInterns)}\`)`,
    `- **Boss Local Freshness**: \`${s.bossDataFreshnessAt || 'n/a'}\` (fresh warm leads=${s.bossWarmLeads}, fresh ICP companies=${s.bossIcpCompanies}, excluded stale=${s.bossExcludedStaleCount})`,
    `- **Planned MDNCompany Ontology Actions**: Orgs=${report.ontologyPlan.organizationsToCreate}, Persons=${report.ontologyPlan.personsToCreate}, Opps=${report.ontologyPlan.opportunitiesPlanned}, Links=${report.ontologyPlan.linksPlanned}, Signals=${report.ontologyPlan.signalsPlanned}, Evidences=${report.ontologyPlan.evidencesPlanned}, Threads=${report.ontologyPlan.outreachThreadsPlanned}, Tier-2 Proposals=${report.ontologyPlan.outreachProposalsPlanned} (schema errors: ${report.ontologyPlan.schemaValidationErrorCount})`,
    '',
  ];

  if (s.bossPausedWarning) {
    lines.push(`> **Boss Zhipin Freshness Notice**: ${s.bossPausedWarning}`, '');
  }
  if (s.xhsFailClosed) {
    lines.push(`> **Xiaohongshu Fail-Closed Stop**: ${s.xhsStoppedReason}`, '');
  }

  lines.push('## Fresh Qualified Leads (Strict Recency Window)', '');
  if (xhsOnly) {
    lines.push(
      '| 时间 | 公司(类型/阶段) | 联系人 | Email/微信 | 职位/需求 | 拟写入本体动作 |',
      '| --- | --- | --- | --- | --- | --- |',
    );
  } else {
    lines.push(
      '| 时间 | 渠道 | 公司(类型/阶段) | 联系人 | Email/微信 | 职位/需求 | 拟写入 MDNCompany 本体动作 |',
      '| --- | --- | --- | --- | --- | --- | --- |',
    );
  }

  const esc = (v) => String(v ?? '-').replace(/\|/g, '/').replace(/\r?\n/g, ' ').trim() || '-';

  for (const l of report.leads) {
    const timeStr = l.sourceTimestamp ? l.sourceTimestamp.slice(0, 10) : '-';
    const chStr = l.sourceChannel === 'xiaohongshu' ? '小红书' : l.intentSignal === 'high_icp_company' ? 'Boss(ICP)' : 'Boss';
    const hasMeta =
      (l.companyCategory && l.companyCategory !== 'unknown') ||
      (l.companyStage && l.companyStage !== 'unknown');
    const companyWithMeta = hasMeta
      ? `${l.companyName || '未具名团队'} (${l.companyCategory || 'unknown'}/${l.companyStage || 'unknown'})`
      : l.companyName || '-';
    const companyStr = esc(companyWithMeta);
    const contactStr = esc([l.contactName, l.contactTitle].filter(Boolean).join(' / ') || '-');
    const emailDisp = maskContacts ? l.contactEmailMasked : l.contactEmail;
    const wxDisp = maskContacts ? l.contactWechatMasked : l.contactWechat;
    const contactChan = [
      emailDisp ? `Email: ${emailDisp}${l.emailFromVisionImage ? ' (Vision)' : ''}` : null,
      wxDisp ? `WX: ${wxDisp}` : null,
    ]
      .filter(Boolean)
      .join('; ') || `(${l.outreachChannel})`;
    const posStr = esc(`${l.positionTitle || l.summary}`.slice(0, 48));
    const actsStr = esc(l.plannedActionNames.join(' → '));
    if (xhsOnly) {
      lines.push(`| ${timeStr} | ${companyStr} | ${contactStr} | ${esc(contactChan)} | ${posStr} | ${actsStr} |`);
    } else {
      lines.push(`| ${timeStr} | ${chStr} | ${companyStr} | ${contactStr} | ${esc(contactChan)} | ${posStr} | ${actsStr} |`);
    }
  }

  lines.push('');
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
 * Top-level dual-channel orchestrator (v2).
 */
export async function collectSocialJobLeads(options = {}) {
  const {
    mode = 'dry-run',
    channels = VALID_SOCIAL_CHANNELS,
    windowDays = DEFAULT_WINDOW_DAYS,
    bossDataDir = DEFAULT_BOSS_DATA_DIR,
    includeIcpCompanies = true,
    maxIcpCompanies = 15,
    xhsQueries = resolveDefaultXhsQueries(),
    maxNotesPerQuery = MAX_NOTES_PER_QUERY_DEFAULT,
    maxImagesPerNote = MAX_IMAGES_PER_NOTE_DEFAULT,
    includeBigTech = false,
    includeInterns = false,
    skipVision = false,
    visionBaseUrl = DEFAULT_VISION_BASE_URL,
    visionModel = DEFAULT_VISION_MODEL,
    visionApiKey = null,
    proxyConfigPath = DEFAULT_PROXY_CONFIG_PATH,
    visionMockPath = null,
    visionMockData: explicitVisionMockData = null,
    xhsBin = DEFAULT_XHS_BIN,
    cvPdfPath = process.env.MDN_SONIC_CV_PDF_PATH?.trim() || null,
    gatewayUrl = process.env.MDN_GATEWAY_URL?.trim() || DEFAULT_GATEWAY_URL,
    offline = false,
    token: explicitToken = null,
    outputJsonPath = null,
    outputMdPath = null,
    maskReportContacts = true,
    ownerPersonId = DEFAULT_OWNER_PERSON_ID,
    reviewerId = DEFAULT_REVIEWER_ID,
    now = new Date(),
    // Test / DI hooks
    bossCollector = collectBossLeads,
    xhsCollector = collectXhsLeads,
    xhsCliRunner = undefined,
    imageLoader = undefined,
    visionExtractor = undefined,
    sleepFn = undefined,
    randomFn = undefined,
    fetchImpl = fetch,
  } = options;

  const refDate = now instanceof Date ? now : new Date(now);
  const nowIso = refDate.toISOString();
  const effectiveWindowDays = Math.max(1, Number(windowDays) || DEFAULT_WINDOW_DAYS);
  const selectedChannels = [...new Set(channels.filter((c) => VALID_SOCIAL_CHANNELS.includes(c)))];
  const warnings = [];
  const channelResults = {};

  let visionMockData = explicitVisionMockData;
  if (!visionMockData && visionMockPath) {
    visionMockData = JSON.parse(await readFile(visionMockPath, 'utf8'));
  }

  // Step 1: Channel A — Boss Zhipin 100% read-only local collector (strict recency window)
  if (selectedChannels.includes('boss')) {
    const bossRes = await bossCollector({
      bossDataDir,
      includeIcpCompanies,
      maxIcpCompanies,
      windowDays: effectiveWindowDays,
      referenceDate: refDate,
    });
    channelResults.boss = bossRes;
    for (const w of bossRes.warnings ?? []) warnings.push(`boss: ${desensitizeLeadText(w, 240)}`);
  }

  // Step 2: Channel B — Xiaohongshu xhs CLI + gemini-4-neon-xhigh Multimodal Vision (strict recency window)
  if (selectedChannels.includes('xhs')) {
    const xhsRes = await xhsCollector({
      queries: xhsQueries,
      maxNotesPerQuery,
      maxImagesPerNote,
      windowDays: effectiveWindowDays,
      referenceDate: refDate,
      includeBigTech,
      includeInterns,
      skipVision,
      visionBaseUrl,
      visionModel,
      visionApiKey,
      proxyConfigPath,
      visionMockData,
      xhsBin,
      fetchImpl,
      ...(xhsCliRunner ? { runXhsCli: xhsCliRunner } : {}),
      ...(imageLoader ? { imageLoader } : {}),
      ...(visionExtractor ? { visionExtractor } : {}),
      ...(sleepFn ? { sleepFn } : {}),
      ...(randomFn ? { randomFn } : {}),
    });
    channelResults.xhs = xhsRes;
    for (const w of xhsRes.warnings ?? []) warnings.push(`xhs: ${desensitizeLeadText(w, 240)}`);
  }

  // Step 3: Live Read-Only MDNCompany Ontology (:4780) Dedupe (unless --offline)
  let gatewayConnected = false;
  let gatewayOrigin = null;
  let gatewayTokenAlias = null;
  let dedupeGraph = null;
  let gatewayClient = null;

  const shouldConnectGateway = mode === 'apply' || !offline;
  if (shouldConnectGateway && gatewayUrl) {
    gatewayOrigin = assertLoopbackGatewayUrl(gatewayUrl);
    const { token: resolvedToken, alias } = await resolveOntologyToken(explicitToken, { preferOperator: true });
    gatewayTokenAlias = alias;
    if (!resolvedToken) {
      if (mode === 'apply') {
        throw new Error('--apply requires --token, MDN_OPERATOR_TOKEN, or ~/.mdn-company/tokens.json');
      }
      warnings.push('gateway: skipped live :4780 Ontology dedupe (no token configured)');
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
          `gateway: could not reach ${gatewayOrigin} for live dedupe (${desensitizeLeadText(err.message, 120)}); proceeding with offline local dedupe`,
        );
      }
    }
  }

  // Step 4: Merge fresh leads across channels, dedupe, and plan schema-valid MDNCompany Ontology actions
  const rawFreshLeads = [];
  const warmBossCompanyKeys = new Set();

  if (channelResults.boss) {
    for (const w of channelResults.boss.warmLeads ?? []) {
      const ck = normalizeCompanyName(w.companyName);
      if (ck) warmBossCompanyKeys.add(ck);
      rawFreshLeads.push(w);
    }
    for (const icp of channelResults.boss.icpCompanies ?? []) {
      const ck = normalizeCompanyName(icp.companyName);
      if (ck && warmBossCompanyKeys.has(ck)) continue;
      rawFreshLeads.push(icp);
    }
  }

  if (channelResults.xhs) {
    for (const note of channelResults.xhs.leads ?? []) {
      rawFreshLeads.push(note);
    }
  }

  const plannedState = {
    orgIdsByNorm: new Map(),
    personIdsByKey: new Map(),
    oppIdsByKey: new Map(),
    threadIds: new Set(),
  };
  const plannedLeads = [];
  const seenDedupeKeys = new Set();
  let localDuplicatesSkipped = 0;

  for (const raw of rawFreshLeads) {
    const planned = planOntologyActionsForLead(raw, {
      dedupeGraph,
      plannedState,
      ownerPersonId,
      cvPdfPath,
      nowIso,
    });
    if (seenDedupeKeys.has(planned.dedupeKey)) {
      localDuplicatesSkipped += 1;
      continue;
    }
    seenDedupeKeys.add(planned.dedupeKey);
    plannedLeads.push(planned);
  }

  // Step 5: Opt-in --apply execution against live :4780 (ZERO auto-send!)
  const appliedActions = [];
  const applyErrors = [];
  if (mode === 'apply' && gatewayClient) {
    for (const lead of plannedLeads) {
      if (lead.dedupe.alreadyInCommunicationIntake) continue;
      const { executed, errors } = await executeOntologyActionsForLead(lead, gatewayClient, { reviewerId });
      for (const ex of executed) appliedActions.push({ sourceId: lead.sourceId, ...ex });
      for (const er of errors) applyErrors.push({ sourceId: lead.sourceId, ...er });
    }
  }

  // Aggregate Ontology plan counters
  const ontologyPlan = {
    organizationsToCreate: 0,
    personsToCreate: 0,
    opportunitiesPlanned: 0,
    linksPlanned: 0,
    signalsPlanned: 0,
    evidencesPlanned: 0,
    outreachThreadsPlanned: 0,
    outreachProposalsPlanned: 0,
    schemaValidationErrorCount: 0,
    schemaValidationErrors: [],
  };
  for (const l of plannedLeads) {
    for (const a of l.plannedOntologyActions) {
      if (a.action === 'RegisterOrganization') ontologyPlan.organizationsToCreate += 1;
      else if (a.action === 'RegisterPerson') ontologyPlan.personsToCreate += 1;
      else if (a.action === 'RecordOpportunity') ontologyPlan.opportunitiesPlanned += 1;
      else if (a.action === 'LinkCrmRelationships') ontologyPlan.linksPlanned += 1;
      else if (a.action === 'SubmitCrmSalesSignal') ontologyPlan.signalsPlanned += 1;
      else if (a.action === 'RecordEvidence') ontologyPlan.evidencesPlanned += 1;
      else if (a.action === 'UpsertOutreachThread') ontologyPlan.outreachThreadsPlanned += 1;
      else if (a.action === 'ProposeOutreachFollowUp') ontologyPlan.outreachProposalsPlanned += 1;
    }
    for (const err of l.schemaValidationErrors) {
      ontologyPlan.schemaValidationErrorCount += 1;
      ontologyPlan.schemaValidationErrors.push(`${l.sourceId}: ${err}`);
    }
  }

  const includedTs = plannedLeads.map((l) => l.sourceTimestamp).filter(Boolean).sort();
  const bossExcludedStale = Number(channelResults.boss?.excludedStaleCount ?? 0);
  const xhsExcludedStale = Number(channelResults.xhs?.counts?.excludedStaleCount ?? 0);
  const excludedInternCount = Number(channelResults.xhs?.counts?.excludedInternCount ?? 0);
  const excludedBigTechCount = Number(channelResults.xhs?.counts?.excludedBigTechCount ?? 0);

  const report = {
    status:
      applyErrors.length > 0 || ontologyPlan.schemaValidationErrorCount > 0
        ? 'partial_error'
        : channelResults.xhs?.failClosed
          ? 'fail_closed_partial'
          : 'ok',
    schemaVersion: 'social-job-leads-v2',
    mode,
    generatedAt: nowIso,
    windowDays: effectiveWindowDays,
    channels: selectedChannels,
    filters: {
      includeBigTech: Boolean(includeBigTech),
      includeInterns: Boolean(includeInterns),
      includeIcpCompanies: Boolean(includeIcpCompanies),
    },
    governance: {
      tier: 'tier2_hitl',
      autoSendEnabled: false,
      bossNetworkRequests: 0,
      xhsDmSupportedByCli: false,
      approvalSurface: 'feishu_card_2_0',
    },
    gatewayConnected,
    gatewayUrl: gatewayOrigin,
    gatewayTokenAlias,
    ontologyPlan,
    summary: {
      totalQualifiedLeads: plannedLeads.length,
      localDuplicatesSkipped,
      excludedStaleCount: bossExcludedStale + xhsExcludedStale,
      bossExcludedStaleCount: bossExcludedStale,
      xhsExcludedStaleCount: xhsExcludedStale,
      excludedInternCount,
      excludedBigTechCount,
      oldestIncludedAt: includedTs[0] ?? null,
      newestIncludedAt: includedTs[includedTs.length - 1] ?? null,
      bossDataFreshnessAt: channelResults.boss?.bossDataFreshnessAt ?? null,
      bossPausedWarning: channelResults.boss?.bossPausedWarning ?? null,
      bossSiteHealth: channelResults.boss?.siteHealth ?? null,
      bossThreadsScanned: channelResults.boss?.counts?.totalThreadsScanned ?? 0,
      bossWarmLeads: plannedLeads.filter((l) => l.sourceChannel === 'boss_zhipin' && l.intentSignal !== 'high_icp_company').length,
      bossIcpCompanies: plannedLeads.filter((l) => l.sourceChannel === 'boss_zhipin' && l.intentSignal === 'high_icp_company').length,
      xhsVisionModel: channelResults.xhs?.visionModel ?? null,
      xhsQueriesExecuted: channelResults.xhs?.counts?.queriesExecuted ?? 0,
      xhsNotesScanned: channelResults.xhs?.counts?.notesScanned ?? 0,
      xhsNotesRead: channelResults.xhs?.counts?.notesRead ?? 0,
      xhsVisionCalls: channelResults.xhs?.counts?.visionCalls ?? 0,
      xhsVisionImagesSent: channelResults.xhs?.counts?.visionImagesSent ?? 0,
      xhsVisionEmailHits: channelResults.xhs?.counts?.visionEmailHits ?? 0,
      xhsQualifiedLeads: plannedLeads.filter((l) => l.sourceChannel === 'xiaohongshu').length,
      xhsAiNativeOrStartupLeads: plannedLeads.filter((l) => l.sourceChannel === 'xiaohongshu' && l.isAiNativeOrStartup).length,
      xhsWithEmail: plannedLeads.filter((l) => l.sourceChannel === 'xiaohongshu' && Boolean(l.contactEmail)).length,
      xhsWithWechat: plannedLeads.filter((l) => l.sourceChannel === 'xiaohongshu' && Boolean(l.contactWechat)).length,
      xhsFilteredOut: channelResults.xhs?.counts?.filteredOut ?? 0,
      xhsFailClosed: Boolean(channelResults.xhs?.failClosed),
      xhsStoppedReason: channelResults.xhs?.stoppedReason
        ? desensitizeLeadText(channelResults.xhs.stoppedReason, 240)
        : null,
      liveOntologyCounts: dedupeGraph?.counts ?? null,
      appliedActionsCount: appliedActions.length,
    },
    leads: plannedLeads,
    appliedActions,
    applyErrors,
    warnings,
  };

  assertNoSecretLeakage(report, 'social_job_leads_v2_report');

  if (outputJsonPath) {
    await writeAtomicFile(outputJsonPath, JSON.stringify(report, null, 2) + '\n', 0o600);
  }
  if (outputMdPath) {
    const md = renderMarkdownReport(report, { maskContacts: maskReportContacts });
    assertNoSecretLeakage(md, 'social_job_leads_v2_markdown');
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
  let windowDays = DEFAULT_WINDOW_DAYS;
  let bossDataDir = DEFAULT_BOSS_DATA_DIR;
  let includeIcpCompanies = true;
  let maxIcpCompanies = 15;
  let xhsQueries = resolveDefaultXhsQueries();
  let maxNotesPerQuery = MAX_NOTES_PER_QUERY_DEFAULT;
  let maxImagesPerNote = MAX_IMAGES_PER_NOTE_DEFAULT;
  let includeBigTech = false;
  let includeInterns = false;
  let skipVision = false;
  let visionBaseUrl = DEFAULT_VISION_BASE_URL;
  let visionModel = DEFAULT_VISION_MODEL;
  let visionMockPath = null;
  let xhsBin = DEFAULT_XHS_BIN;
  let cvPdfPath = process.env.MDN_SONIC_CV_PDF_PATH?.trim() || null;
  let gatewayUrl = process.env.MDN_GATEWAY_URL?.trim() || DEFAULT_GATEWAY_URL;
  let offline = false;
  let token = process.env.MDN_OPERATOR_TOKEN?.trim() || process.env.MDN_CRM_SYNC_TOKEN?.trim() || null;
  let outputJsonPath = null;
  let outputMdPath = null;
  let maskReportContacts = true;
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
    } else if (arg === '--window-days') {
      const n = Number(argv[++i]);
      if (!Number.isFinite(n) || n <= 0) throw new Error('--window-days must be a positive number');
      windowDays = n;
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
      if (!Number.isInteger(n) || n < 0 || n > 4) throw new Error('--max-images-per-note must be an integer 0..4');
      maxImagesPerNote = n;
    } else if (arg === '--include-big-tech') {
      includeBigTech = true;
    } else if (arg === '--no-include-big-tech') {
      includeBigTech = false;
    } else if (arg === '--include-interns') {
      includeInterns = true;
    } else if (arg === '--no-include-interns') {
      includeInterns = false;
    } else if (arg === '--skip-vision') {
      skipVision = true;
    } else if (arg === '--vision-base-url') {
      visionBaseUrl = String(argv[++i] ?? '').trim();
    } else if (arg === '--vision-model') {
      visionModel = String(argv[++i] ?? '').trim();
    } else if (arg === '--vision-mock') {
      visionMockPath = resolve(String(argv[++i] ?? ''));
    } else if (arg === '--xhs-bin') {
      xhsBin = String(argv[++i] ?? '').trim();
    } else if (arg === '--cv-pdf-path') {
      cvPdfPath = resolve(String(argv[++i] ?? ''));
    } else if (arg === '--gateway') {
      gatewayUrl = String(argv[++i] ?? '').trim();
    } else if (arg === '--offline') {
      offline = true;
    } else if (arg === '--token') {
      token = String(argv[++i] ?? '').trim();
    } else if (arg === '--output-json') {
      outputJsonPath = resolve(String(argv[++i] ?? ''));
    } else if (arg === '--output-md') {
      outputMdPath = resolve(String(argv[++i] ?? ''));
    } else if (arg === '--raw-contacts-in-md') {
      maskReportContacts = false;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    mode,
    channels,
    windowDays,
    bossDataDir,
    includeIcpCompanies,
    maxIcpCompanies,
    xhsQueries,
    maxNotesPerQuery,
    maxImagesPerNote,
    includeBigTech,
    includeInterns,
    skipVision,
    visionBaseUrl,
    visionModel,
    visionMockPath,
    xhsBin,
    cvPdfPath,
    gatewayUrl,
    offline,
    token,
    outputJsonPath,
    outputMdPath,
    maskReportContacts,
    help,
  };
}

function usageText() {
  return [
    'Usage: node mdn-foundry/sync/collect-social-job-leads.mjs [options]',
    '',
    'Options:',
    '  --dry-run                     Read-only live :4780 Ontology dedupe + action plan, zero writes (default)',
    '  --apply                       Execute planned MDNCompany Ontology actions + Scenario Tier-2 drafts (ZERO auto-send)',
    '  --channels <boss,xhs>         Comma-separated channels (default: boss,xhs)',
    `  --window-days <N>             Strict recency window in days for BOTH Boss & XHS (default: ${DEFAULT_WINDOW_DAYS})`,
    `  --boss-data-dir <dir>         Local read-only Boss Zhipin data dir (default: ${DEFAULT_BOSS_DATA_DIR})`,
    '  --include-icp-companies       Include fresh high-ICP AI companies from gate-decisions (default: true)',
    '  --no-include-icp-companies    Skip gate-decisions ICP company aggregation',
    '  --max-icp-companies <N>       Max supplementary ICP companies (default: 15)',
    `  --xhs-queries <csv>           Xiaohongshu search queries (env MDN_XHS_QUERIES, default: ${DEFAULT_XHS_QUERIES.join(',')})`,
    `  --max-notes-per-query <N>     Bounded notes read per XHS query (default: ${MAX_NOTES_PER_QUERY_DEFAULT}, hard cap: 20)`,
    `  --max-images-per-note <0..4>  Max WB_DFT images sent to Vision per note (default: ${MAX_IMAGES_PER_NOTE_DEFAULT}, hard cap: 4)`,
    '  --include-big-tech            Include big_tech / research_lab / traditional_enterprise hiring leads (default: false; B2B always kept)',
    '  --include-interns             Include intern-only / campus-recruiting-only posts (default: false)',
    `  --vision-base-url <url>       Antigravity proxy base URL (env MDN_SOCIAL_VISION_BASE_URL, default: ${DEFAULT_VISION_BASE_URL})`,
    `  --vision-model <name>         Multimodal Vision model (env MDN_SOCIAL_VISION_MODEL, default: ${DEFAULT_VISION_MODEL})`,
    '  --vision-mock <path.json>     Inject mock Vision JSON map by noteId (zero Vision network calls)',
    '  --skip-vision                 Disable Vision extraction (deterministic text-only fallback)',
    `  --xhs-bin <path>              Path to local xhs CLI binary (default: ${DEFAULT_XHS_BIN})`,
    '  --cv-pdf-path <path>          Optional Sonic CV PDF path (env: MDN_SONIC_CV_PDF_PATH)',
    `  --gateway <url>               Loopback MDNCompany Gateway URL (default: ${DEFAULT_GATEWAY_URL})`,
    '  --offline                     Skip live :4780 Ontology dedupe lookup in --dry-run',
    '  --token <token>               MDNCompany Bearer token (env MDN_OPERATOR_TOKEN or ~/.mdn-company/tokens.json)',
    '  --output-json <path>          Write structured JSON report atomically (0600)',
    '  --output-md <path>            Write Markdown lead summary table atomically (0600)',
    '  --raw-contacts-in-md          Show unmasked emails/WeChat in local 0600 Markdown report (masked by default)',
    '  -h, --help                    Show this help message',
  ].join('\n');
}

function resolveRealPath(p) {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

const isMain = Boolean(
  process.argv[1] && resolveRealPath(process.argv[1]) === resolveRealPath(fileURLToPath(import.meta.url)),
);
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
