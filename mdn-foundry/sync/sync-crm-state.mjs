#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { OPPORTUNITY_LEGAL_TRANSITIONS, OPPORTUNITY_TERMINAL_STAGES } from '../implementation.mjs';

export const DEFAULT_STATE_PATH = '/Users/proerror/Documents/operation-forge-ontology/data/state.ttl';
export const SOURCE_SYSTEM = 'operation_forge_crm';
export const DEFAULT_OWNER_PERSON_ID = 'person-sonic';
export const DEFAULT_STREAM_NAME = 'crm-state';
export const CRM_ORG_SOURCE = 'CrmOrganizationSource';
export const CRM_PERSON_SOURCE = 'CrmPersonSource';

// Explicitly approved Account + Partner dual-identity merges (aligned with initial-ledger-seed.json & G-05).
// Per CRM-MAPPING-SPEC.md §1.3, cross-source merges are strictly ID-table driven; fuzzy name merging is forbidden.
export const APPROVED_PARTNER_TO_ACCOUNT_MERGE = new Map([
  ['par_recvw2tSIZJUmb', 'acc_recvsTjDsJu0fh'],             // 安势信息
  ['par_reczz28acbuvoC9e', 'acc_reczz28aaOaKk7pq'],         // 滴滴出行
  ['par_local-1c4f39d88a32799c783b', 'acc_reczz28dLjVVX9ft'], // 去哪儿
]);

const CUSTOMER_STATUS_MAP = new Map([
  ['CS_TargetCustomer', { customerStatus: 'target', orgRole: 'prospect' }],
  ['CS_Target', { customerStatus: 'target', orgRole: 'prospect' }],
  ['CS_Contacted', { customerStatus: 'contacted', orgRole: 'prospect' }],
  ['CS_ProposalSent', { customerStatus: 'proposal_sent', orgRole: 'prospect' }],
  ['CS_Negotiation', { customerStatus: 'negotiation', orgRole: 'prospect' }],
  ['CS_Signed', { customerStatus: 'signed', orgRole: 'client' }],
  ['CS_Paused', { customerStatus: 'paused', orgRole: 'prospect' }],
  ['CS_Churned', { customerStatus: 'churned', orgRole: 'prospect' }],
]);

const PARTNER_TYPE_MAP = new Map([
  ['PT_Channel', 'channel'],
  ['PT_Delivery', 'delivery'],
  ['PT_Tech', 'tech'],
  ['PT_Referral', 'referral'],
  ['PT_Supplier', 'supplier'],
  ['PT_Other', 'other'],
]);

export const PARTNER_STATUS_MAP = new Map([
  ['洽谈中', 'discussing'],
  ['对接中', 'onboarding'],
  ['合作中', 'active'],
  ['暂停', 'paused'],
  ['已终止', 'terminated'],
  ['discussing', 'discussing'],
  ['onboarding', 'onboarding'],
  ['active', 'active'],
  ['paused', 'paused'],
  ['terminated', 'terminated'],
]);

const LEGACY_PARTNER_STATUSES = new Set(['洽谈中', '对接中', '合作中', '暂停', '已终止']);

const ISO_CURRENCIES = new Set([
  'USD', 'CNY', 'HKD', 'SGD', 'EUR', 'GBP', 'JPY', 'ZAR', 'AUD', 'CAD', 'CHF', 'INR', 'KRW', 'TWD',
]);

const SALES_STAGE_MAP = new Map([
  ['SS_Lead', 'lead'],
  ['SS_Contacted', 'lead'],
  ['SS_Qualified', 'qualified'],
  ['SS_Proposal', 'proposal'],
  ['SS_Negotiation', 'negotiation'],
  ['SS_Won', 'won'],
  ['SS_Lost', 'lost'],
]);

const OPPORTUNITY_TYPE_MAP = new Map([
  ['OT_Sales', 'sales'],
  ['OT_Recruiting', 'recruiting'],
  ['OT_Financing', 'financing'],
  ['OT_Channel', 'channel'],
  ['OT_Research', 'research'],
]);

const PROJECT_STATUS_MAP = new Map([
  ['PS_NotStarted', 'not_started'],
  ['PS_InProgress', 'in_progress'],
  ['PS_WaitingClient', 'waiting_client'],
  ['PS_Blocked', 'blocked'],
  ['PS_Delivered', 'delivered'],
  ['PS_Paused', 'paused'],
  ['PS_Cancelled', 'cancelled'],
]);

const SENSITIVE_PATTERNS = [
  { name: 'cn_mobile_phone', regex: /(?<!\d)1[3-9]\d{9}(?!\d)/g },
  { name: 'wechat_wxid', regex: /\bwxid_[A-Za-z0-9_-]+/gi },
  { name: 'feishu_chat_id', regex: /\boc_[A-Za-z0-9_-]+/g },
  { name: 'feishu_open_id', regex: /\bou_[A-Za-z0-9_-]+/g },
  { name: 'wechat_chatroom', regex: /[A-Za-z0-9_-]+@chatroom/gi },
  { name: 'raw_email', regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
];

// Datasource field allowlists (strictly aligned with ontology.mjs CrmOrganizationSource & CrmPersonSource;
// intentionally excludes human-owned/edit-only fields: legalName, confirmationState, recordedAt, updatedAt).
const CRM_ORG_SOURCE_FIELDS = [
  'id',
  'name',
  'orgRole',
  'aliases',
  'partnerType',
  'customerStatus',
  'partnerStatus',
  'industry',
  'sourceChannel',
  'customerType',
  'cooperationMode',
  'notes',
  'sourceSystem',
  'sourceId',
  'sourceVersion',
  'occurredAt',
];

const CRM_PERSON_SOURCE_FIELDS = [
  'id',
  'name',
  'roleTitle',
  'contactValidity',
  'channelRef',
  'sourceSystem',
  'sourceId',
  'sourceVersion',
  'occurredAt',
];

// ---------------------------------------------------------------------------
// Zero-dependency Turtle parser (handles rdflib output: @prefix, QNames, IRIs,
// multi-line """...""" / '''...''', escapes, ^^datatype, @lang, decimals, ; , .)
// ---------------------------------------------------------------------------

export function parseTurtle(text) {
  const prefixes = new Map();
  const triples = [];
  let i = 0;
  const n = text.length;

  function skipWs() {
    while (i < n) {
      const c = text[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
        i += 1;
        continue;
      }
      if (c === '#') {
        while (i < n && text[i] !== '\n') i += 1;
        continue;
      }
      break;
    }
  }

  function unescapeString(raw) {
    return raw.replace(/\\(u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|[tbnrf"'\\])/g, (_, esc) => {
      if (esc === 't') return '\t';
      if (esc === 'b') return '\b';
      if (esc === 'n') return '\n';
      if (esc === 'r') return '\r';
      if (esc === 'f') return '\f';
      if (esc === '"') return '"';
      if (esc === "'") return "'";
      if (esc === '\\') return '\\';
      if (esc[0] === 'u' || esc[0] === 'U') {
        return String.fromCodePoint(Number.parseInt(esc.slice(1), 16));
      }
      return esc;
    });
  }

  function readIriOrQName() {
    skipWs();
    if (text[i] === '<') {
      const end = text.indexOf('>', i + 1);
      if (end < 0) throw new Error(`Turtle parse error: unterminated IRI at offset ${i}`);
      const value = text.slice(i + 1, end);
      i = end + 1;
      return { kind: 'iri', value };
    }
    const start = i;
    while (i < n && !/[\s;,()[\]<>"'^]/.test(text[i])) {
      if (text[i] === '.' && (i + 1 >= n || /[\s;,()[\]<>"']/.test(text[i + 1]))) break;
      i += 1;
    }
    const token = text.slice(start, i);
    if (token === 'a') return { kind: 'iri', value: 'rdf:type' };
    return { kind: 'qname', value: token };
  }

  function readLiteral() {
    const quote = text[i];
    let raw = '';
    if (text.slice(i, i + 3) === quote.repeat(3)) {
      i += 3;
      while (i < n) {
        if (text[i] === '\\') {
          raw += text.slice(i, i + 2);
          i += 2;
          continue;
        }
        if (text.slice(i, i + 3) === quote.repeat(3) && text[i + 3] !== quote) {
          i += 3;
          break;
        }
        raw += text[i];
        i += 1;
      }
    } else {
      i += 1;
      while (i < n) {
        if (text[i] === '\\') {
          raw += text.slice(i, i + 2);
          i += 2;
          continue;
        }
        if (text[i] === quote) {
          i += 1;
          break;
        }
        raw += text[i];
        i += 1;
      }
    }

    let datatype = null;
    let lang = null;
    if (text.slice(i, i + 2) === '^^') {
      i += 2;
      datatype = readIriOrQName().value;
    } else if (text[i] === '@') {
      i += 1;
      const start = i;
      while (i < n && /[A-Za-z0-9-]/.test(text[i])) i += 1;
      lang = text.slice(start, i);
    }
    return { kind: 'literal', value: unescapeString(raw), datatype, lang };
  }

  function readTerm() {
    skipWs();
    if (i >= n) return null;
    const c = text[i];
    if (c === '"' || c === "'") return readLiteral();
    if (c === '<') return readIriOrQName();
    const start = i;
    while (i < n && !/[\s;,()[\]<>"']/.test(text[i])) {
      if (text[i] === '.' && (i + 1 >= n || /[\s;,()[\]<>"']/.test(text[i + 1]))) break;
      i += 1;
    }
    const token = text.slice(start, i);
    if (!token) throw new Error(`Turtle parse error: unexpected token ${JSON.stringify(text[i])} at offset ${i}`);
    if (token === 'true' || token === 'false') return { kind: 'boolean', value: token === 'true' };
    if (/^[+-]?(\d+\.\d*|\.\d+|\d+)([eE][+-]?\d+)?$/.test(token)) {
      return { kind: 'number', value: Number(token), raw: token };
    }
    if (token === 'a') return { kind: 'iri', value: 'rdf:type' };
    return { kind: 'qname', value: token };
  }

  while (true) {
    skipWs();
    if (i >= n) break;
    if (text.slice(i, i + 7) === '@prefix' && /\s/.test(text[i + 7] ?? '')) {
      i += 7;
      skipWs();
      const prefixTerm = readIriOrQName();
      const prefixName = prefixTerm.value.replace(/:$/, '');
      skipWs();
      const iriTerm = readIriOrQName();
      skipWs();
      if (text[i] !== '.') {
        throw new Error(`Turtle parse error: expected '.' after @prefix at offset ${i}`);
      }
      i += 1;
      prefixes.set(prefixName, iriTerm.value);
      continue;
    }
    if (text.slice(i, i + 5) === '@base' && /\s/.test(text[i + 5] ?? '')) {
      i += 5;
      readIriOrQName();
      skipWs();
      if (text[i] !== '.') throw new Error(`Turtle parse error: expected '.' after @base at offset ${i}`);
      i += 1;
      continue;
    }

    const subject = readTerm();
    if (!subject) break;

    while (true) {
      skipWs();
      if (text[i] === '.') {
        i += 1;
        break;
      }
      const predicate = readTerm();
      while (true) {
        const object = readTerm();
        triples.push({ subject, predicate, object });
        skipWs();
        if (text[i] === ',') {
          i += 1;
          continue;
        }
        break;
      }
      skipWs();
      if (text[i] === ';') {
        i += 1;
        continue;
      }
      if (text[i] === '.') {
        i += 1;
        break;
      }
      throw new Error(
        `Turtle parse error: unexpected ${JSON.stringify(text[i])} at offset ${i} near ${JSON.stringify(text.slice(Math.max(0, i - 40), i + 40))}`,
      );
    }
  }

  return { prefixes, triples };
}

// ---------------------------------------------------------------------------
// Sanitization & Leakage Guard
// ---------------------------------------------------------------------------

export function sanitizeText(value, maxLength = 1900) {
  if (value === undefined || value === null) return undefined;
  let text = String(value);
  text = text.replace(/微信(?:号)?\s*[:：]?\s*[A-Za-z0-9._-]{4,}/gi, '微信[已脱敏]');
  text = text.replace(/\bwxid_[A-Za-z0-9_-]+/gi, '[wxid已脱敏]');
  text = text.replace(/\bou_[A-Za-z0-9_-]+/g, '[feishu_open_id已脱敏]');
  text = text.replace(/\boc_[A-Za-z0-9_-]+/g, '[feishu_chat_id已脱敏]');
  text = text.replace(/[A-Za-z0-9_-]+@chatroom/gi, '[chatroom已脱敏]');
  text = text.replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '[手机号已脱敏]');
  text = text.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[邮箱已脱敏]');
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  if (text.length > maxLength) text = text.slice(0, maxLength - 1) + '…';
  return text;
}

const SAFE_CRYPTO_TOKEN_RE = /^(?:[0-9a-f]{12}|[0-9a-f]{16}|[0-9a-f]{32}|[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function isInsideSafeCryptoToken(text, matchStart, matchLength) {
  let left = matchStart;
  while (left > 0 && /[0-9A-Za-z_-]/.test(text[left - 1])) left -= 1;
  let right = matchStart + matchLength;
  while (right < text.length && /[0-9A-Za-z_-]/.test(text[right])) right += 1;
  return SAFE_CRYPTO_TOKEN_RE.test(text.slice(left, right));
}

export function scanSensitiveLeakage(value, path = '$', findings = []) {
  if (typeof value === 'string') {
    for (const { name, regex } of SENSITIVE_PATTERNS) {
      regex.lastIndex = 0;
      let match;
      while ((match = regex.exec(value)) !== null) {
        if (name === 'cn_mobile_phone' && isInsideSafeCryptoToken(value, match.index, match[0].length)) {
          continue;
        }
        findings.push({ path, pattern: name });
        break;
      }
    }
    return findings;
  }
  if (Array.isArray(value)) {
    for (let idx = 0; idx < value.length; idx += 1) {
      scanSensitiveLeakage(value[idx], `${path}[${idx}]`, findings);
    }
    return findings;
  }
  if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      scanSensitiveLeakage(nested, `${path}.${key}`, findings);
    }
  }
  return findings;
}

export function assertNoSensitiveLeakage(value, label = 'payload') {
  const findings = scanSensitiveLeakage(value);
  if (findings.length > 0) {
    throw new Error(
      `Desensitization guard blocked ${label}: detected ${findings.length} sensitive match(es) at ${findings.map(f => `${f.path}(${f.pattern})`).join(', ')}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Helpers: Compact, Date Normalization, Digests, Canonical IDs
// ---------------------------------------------------------------------------

function compact(obj) {
  return Object.fromEntries(
    Object.entries(obj).filter(([, v]) => {
      if (v === undefined || v === null) return false;
      if (typeof v === 'string' && v.trim().length === 0) return false;
      if (Array.isArray(v) && v.length === 0) return false;
      return true;
    }),
  );
}

function pickFields(obj, allowlist) {
  const out = {};
  for (const field of allowlist) {
    const v = obj[field];
    if (v === undefined || v === null) continue;
    if (typeof v === 'string' && v.trim().length === 0) continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[field] = v;
  }
  return out;
}

function stripOfPrefix(value) {
  if (typeof value !== 'string') return '';
  if (value.startsWith('of:')) return value.slice(3);
  const hashIdx = value.lastIndexOf('#');
  if (hashIdx >= 0) return value.slice(hashIdx + 1);
  return value;
}

function normalizeIsoDateTime(raw, fallbackIso) {
  if (typeof raw !== 'string' || !raw.trim()) return fallbackIso;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(trimmed)) {
    return trimmed;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(trimmed)) {
    return `${trimmed}+08:00`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T00:00:00+08:00`;
  }
  return fallbackIso;
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256Hex(text) {
  return createHash('sha256').update(text).digest('hex');
}

function entityDigest(payload) {
  const { sourceVersion: _sv, recordedAt: _ra, occurredAt: _oa, ...core } = payload;
  return sha256Hex(stableJson(core)).slice(0, 16);
}

function normalizeWinRate(raw) {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return undefined;
  const pct = raw > 0 && raw <= 1 ? Math.round(raw * 10000) / 100 : raw;
  return Math.max(0, Math.min(100, pct));
}

function canonicalOrgId(sourceId) {
  return `org-${sourceId}`;
}

function canonicalPersonId(sourceId) {
  return `person-${sourceId}`;
}

function canonicalOppId(sourceId) {
  return `opp-${sourceId}`;
}

function isNonBusinessPersonalContact(pm, hasBusinessLink) {
  if (hasBusinessLink) return { excluded: false };
  const notesList = (pm.get('of:notes') ?? []).map(t => String(t.value ?? ''));
  const roleList = (pm.get('of:role') ?? []).map(t => String(t.value ?? ''));
  const combined = [...notesList, ...roleList].join('\n');
  if (/非客户|同行\/朋友|私域往来/.test(combined)) {
    return {
      excluded: true,
      reason: 'CRM-MAPPING-SPEC §3.3: unlinked contact explicitly marked non-client/personal',
    };
  }
  return { excluded: false };
}

function normalizeCurrency(raw, hasAmount = false) {
  if (typeof raw === 'string' && raw.trim()) {
    const upper = raw.trim().toUpperCase();
    if (upper === 'RMB') return 'CNY';
    if (ISO_CURRENCIES.has(upper)) return upper;
  }
  return hasAmount ? 'USD' : undefined;
}

function extractPartnerStatus(pm) {
  const direct = (pm.get('of:partnerStatus') ?? []).map(t => String(t.value ?? '').trim()).find(Boolean);
  if (direct) return PARTNER_STATUS_MAP.get(direct) ?? undefined;
  const legacy = (pm.get('of:notes') ?? [])
    .map(t => String(t.value ?? '').trim())
    .find(v => LEGACY_PARTNER_STATUSES.has(v));
  return legacy ? PARTNER_STATUS_MAP.get(legacy) : undefined;
}

function extractCooperationMode(pm) {
  const direct = sanitizeText(pm.get('of:cooperationMode')?.[0]?.value, 200);
  if (direct) return direct;
  for (const term of pm.get('of:notes') ?? []) {
    const raw = String(term.value ?? '').trim();
    const match = raw.match(/^合作模式[:：\s]+(.{1,120})$/);
    if (match) return sanitizeText(match[1], 120);
  }
  return undefined;
}

function setsEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Build Normalized MDNCompany 0.3.0 Sync Model from state.ttl
// ---------------------------------------------------------------------------

export function buildSyncModel(ttlText, { statePath = DEFAULT_STATE_PATH, mtimeIso = new Date().toISOString() } = {}) {
  const stateSha256 = sha256Hex(ttlText);
  const sourceVersion = `ttl:${stateSha256.slice(0, 12)}`;
  const recordedAt = new Date().toISOString();

  const { triples } = parseTurtle(ttlText);

  const bySubject = new Map();
  for (const { subject, predicate, object } of triples) {
    const subjKey = String(subject.value);
    const predKey = predicate.value === 'rdf:type' ? 'rdf:type' : String(predicate.value);
    if (!bySubject.has(subjKey)) bySubject.set(subjKey, new Map());
    const predMap = bySubject.get(subjKey);
    if (!predMap.has(predKey)) predMap.set(predKey, []);
    predMap.get(predKey).push(object);
  }

  const accounts = new Map();
  const partners = new Map();
  const contacts = new Map();
  const opportunities = new Map();
  const deliveries = new Map();
  const activities = new Map();
  const untypedFragments = new Map();
  let commitReceiptsCount = 0;

  for (const [subjKey, predMap] of bySubject.entries()) {
    if (subjKey.startsWith('urn:operation-forge:commit:')) {
      commitReceiptsCount += 1;
      continue;
    }
    const types = (predMap.get('rdf:type') ?? []).map(t => stripOfPrefix(String(t.value)));
    const localId = stripOfPrefix(subjKey);
    if (types.includes('Account')) accounts.set(localId, predMap);
    else if (types.includes('Partner')) partners.set(localId, predMap);
    else if (types.includes('Contact')) contacts.set(localId, predMap);
    else if (types.includes('Opportunity')) opportunities.set(localId, predMap);
    else if (types.includes('Delivery')) deliveries.set(localId, predMap);
    else if (types.includes('Activity')) activities.set(localId, predMap);
    else if (types.length === 0) untypedFragments.set(localId, predMap);
  }

  // Merge untyped opportunity fragments keyed by opp_<feishuRecordId> into typed Opportunity nodes
  const oppByFeishuId = new Map();
  for (const [oppId, pm] of opportunities.entries()) {
    const fid = pm.get('of:feishuRecordId')?.[0]?.value;
    if (fid) oppByFeishuId.set(String(fid), oppId);
  }
  for (const [fragId, fragPm] of untypedFragments.entries()) {
    if (!fragId.startsWith('opp_')) continue;
    const candidateFid = fragId.slice(4);
    const targetOppId = oppByFeishuId.get(candidateFid);
    if (!targetOppId) continue;
    const targetPm = opportunities.get(targetOppId);
    for (const [predKey, values] of fragPm.entries()) {
      if (!targetPm.has(predKey)) targetPm.set(predKey, [...values]);
    }
  }

  const firstVal = (pm, pred) => pm.get(pred)?.[0]?.value;
  const allVals = (pm, pred) => (pm.get(pred) ?? []).map(t => t.value);

  // Build reverse merge map: accountId -> [partnerId, ...]
  const mergedPartnersByAccount = new Map();
  for (const [partnerId, accountId] of APPROVED_PARTNER_TO_ACCOUNT_MERGE.entries()) {
    if (partners.has(partnerId) && accounts.has(accountId)) {
      const list = mergedPartnersByAccount.get(accountId) ?? [];
      list.push(partnerId);
      mergedPartnersByAccount.set(accountId, list);
    }
  }

  // Track which partner IDs resolve to which canonical Organization ID
  const orgIdByCrmSourceId = new Map();
  const organizations = [];

  // 1) Map Accounts -> CrmOrganizationSource rows (strictly excluding edit-only fields)
  for (const [accId, pm] of [...accounts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const id = canonicalOrgId(accId);
    orgIdByCrmSourceId.set(accId, id);

    const rawStatus = stripOfPrefix(String(firstVal(pm, 'of:hasCustomerStatus') ?? ''));
    const statusInfo = CUSTOMER_STATUS_MAP.get(rawStatus) ?? { customerStatus: undefined, orgRole: 'prospect' };

    const mergedPartnerIds = mergedPartnersByAccount.get(accId) ?? [];
    const aliases = new Set(
      allVals(pm, 'of:alias')
        .map(v => sanitizeText(v, 200))
        .filter(Boolean),
    );
    let orgRole = statusInfo.orgRole;
    let partnerType;
    let partnerStatus;
    let cooperationMode;

    const industry = sanitizeText(firstVal(pm, 'of:industry'), 120);
    const sourceChannel = sanitizeText(firstVal(pm, 'of:sourceChannel'), 120);
    const customerType = sanitizeText(firstVal(pm, 'of:customerType'), 120);

    for (const parId of mergedPartnerIds) {
      orgIdByCrmSourceId.set(parId, id);
      orgRole = 'mixed';
      const ppm = partners.get(parId);
      const rawPt = stripOfPrefix(String(firstVal(ppm, 'of:partnerType') ?? ''));
      partnerType = PARTNER_TYPE_MAP.get(rawPt) ?? partnerType;
      const pName = sanitizeText(firstVal(ppm, 'of:name'), 200);
      const accName = sanitizeText(firstVal(pm, 'of:name'), 200);
      if (pName && pName !== accName) aliases.add(pName);
      partnerStatus = extractPartnerStatus(ppm) ?? partnerStatus;
      cooperationMode = extractCooperationMode(ppm) ?? cooperationMode;
    }

    const notes = mergedPartnerIds.length
      ? sanitizeText(`归并来源: ${mergedPartnerIds.join(', ')}`, 1500)
      : undefined;

    const name = sanitizeText(firstVal(pm, 'of:name'), 200) ?? accId;
    const occurredAt = normalizeIsoDateTime(firstVal(pm, 'of:lastContactDate'), mtimeIso);

    const payload = pickFields({
      id,
      name,
      orgRole,
      aliases: [...aliases].sort(),
      partnerType,
      customerStatus: statusInfo.customerStatus,
      partnerStatus,
      industry,
      sourceChannel,
      customerType,
      cooperationMode,
      notes,
      sourceSystem: SOURCE_SYSTEM,
      sourceId: accId,
      sourceVersion,
      occurredAt,
    }, CRM_ORG_SOURCE_FIELDS);

    assertNoSensitiveLeakage(payload, `Organization:${id}`);
    organizations.push({
      id,
      sourceId: accId,
      mergedSourceIds: mergedPartnerIds,
      digest: entityDigest(payload),
      payload,
    });
  }

  // 2) Map standalone Partners -> CrmOrganizationSource rows
  for (const [parId, pm] of [...partners.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (orgIdByCrmSourceId.has(parId)) continue;
    const id = canonicalOrgId(parId);
    orgIdByCrmSourceId.set(parId, id);

    const rawPt = stripOfPrefix(String(firstVal(pm, 'of:partnerType') ?? ''));
    const partnerType = PARTNER_TYPE_MAP.get(rawPt) ?? 'other';
    const orgRole = partnerType === 'supplier' ? 'vendor' : 'partner';
    const partnerStatus = extractPartnerStatus(pm);
    const cooperationMode = extractCooperationMode(pm);
    const name = sanitizeText(firstVal(pm, 'of:name'), 200) ?? parId;

    const payload = pickFields({
      id,
      name,
      orgRole,
      partnerType,
      partnerStatus,
      cooperationMode,
      sourceSystem: SOURCE_SYSTEM,
      sourceId: parId,
      sourceVersion,
      occurredAt: mtimeIso,
    }, CRM_ORG_SOURCE_FIELDS);

    assertNoSensitiveLeakage(payload, `Organization:${id}`);
    organizations.push({
      id,
      sourceId: parId,
      mergedSourceIds: [],
      digest: entityDigest(payload),
      payload,
    });
  }

  // 3) Map Contacts -> CrmPersonSource rows + M:N PersonOrganization targets (via LinkCrmRelationships)
  const persons = [];
  const excludedNonBusinessContacts = [];
  const personIdByCrmSourceId = new Map();

  for (const [conId, pm] of [...contacts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const accRefs = allVals(pm, 'of:contactOfAccount').map(stripOfPrefix).filter(Boolean);
    const parRefs = allVals(pm, 'of:contactOfPartner').map(stripOfPrefix).filter(Boolean);
    const hasBusinessLink = accRefs.length > 0 || parRefs.length > 0;

    const filterCheck = isNonBusinessPersonalContact(pm, hasBusinessLink);
    if (filterCheck.excluded) {
      excludedNonBusinessContacts.push({
        sourceId: conId,
        name: sanitizeText(firstVal(pm, 'of:name'), 120) ?? conId,
        reason: filterCheck.reason,
      });
      continue;
    }

    const id = canonicalPersonId(conId);
    personIdByCrmSourceId.set(conId, id);

    const resolvedOrgIds = [...new Set(
      [...accRefs, ...parRefs]
        .map(refId => orgIdByCrmSourceId.get(refId))
        .filter(Boolean),
    )].sort();

    const rawValidity = stripOfPrefix(String(firstVal(pm, 'of:contactValidity') ?? ''));
    const contactValidity = rawValidity === 'CV_Reachable' ? 'reachable' : 'pending';

    const channelTypes = [];
    if (pm.has('of:email')) channelTypes.push('email');
    if (pm.has('of:feishuOpenId')) channelTypes.push('feishu');
    if (pm.has('of:phone')) channelTypes.push('phone');
    if (pm.has('of:wechatId')) channelTypes.push('wechat');
    channelTypes.sort();
    const channelRef = `crm:${conId}:channels=${channelTypes.length ? channelTypes.join(',') : 'none'}`;

    const roleParts = [firstVal(pm, 'of:jobTitle'), firstVal(pm, 'of:role')]
      .map(v => sanitizeText(v, 400))
      .filter(Boolean);
    const roleTitle = roleParts.length ? sanitizeText([...new Set(roleParts)].join(' | '), 500) : undefined;
    const name = sanitizeText(firstVal(pm, 'of:name'), 200) ?? conId;

    const payload = pickFields({
      id,
      name,
      roleTitle,
      contactValidity,
      channelRef,
      sourceSystem: SOURCE_SYSTEM,
      sourceId: conId,
      sourceVersion,
      occurredAt: mtimeIso,
    }, CRM_PERSON_SOURCE_FIELDS);

    assertNoSensitiveLeakage(payload, `Person:${id}`);
    persons.push({
      id,
      sourceId: conId,
      organizationIds: resolvedOrgIds,
      digest: entityDigest({ ...payload, organizationIds: resolvedOrgIds }),
      payload,
    });
  }

  // 4) Map Opportunities (Process Object exception: Action-driven with Machinery OpportunityStageLog)
  const mappedOpportunities = [];
  const oppStageByCrmId = new Map();

  for (const [oppId, pm] of [...opportunities.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const id = canonicalOppId(oppId);
    const rawStage = stripOfPrefix(String(firstVal(pm, 'of:hasStage') ?? 'SS_Lead'));
    const stage = SALES_STAGE_MAP.get(rawStage) ?? 'lead';
    oppStageByCrmId.set(oppId, rawStage);

    const accId = stripOfPrefix(String(firstVal(pm, 'of:opportunityOfAccount') ?? ''));
    const resolvedOrgId = accId ? orgIdByCrmSourceId.get(accId) : undefined;

    let primaryContact;
    if (accId && accounts.has(accId)) {
      const primaryConId = stripOfPrefix(String(firstVal(accounts.get(accId), 'of:hasPrimaryContact') ?? ''));
      if (primaryConId && personIdByCrmSourceId.has(primaryConId)) {
        primaryContact = { type: 'Person', id: personIdByCrmSourceId.get(primaryConId) };
      }
    }

    const rawOppType = stripOfPrefix(String(firstVal(pm, 'of:opportunityType') ?? ''));
    const opportunityType = OPPORTUNITY_TYPE_MAP.get(rawOppType);

    const rawAmount = firstVal(pm, 'of:amountUSD');
    const amount = typeof rawAmount === 'number' && Number.isFinite(rawAmount) && rawAmount >= 0 ? rawAmount : undefined;
    const currency = normalizeCurrency(firstVal(pm, 'of:currency'), amount !== undefined);

    const rawPricing = stripOfPrefix(String(firstVal(pm, 'of:pricingStatus') ?? ''));
    let pricingStatus;
    if (rawPricing === 'PS_Priced') pricingStatus = stage === 'won' ? 'contracted' : 'quoted';
    else if (rawPricing === 'PS_Unpriced') pricingStatus = 'unpriced';

    const rawWinRate = firstVal(pm, 'of:winRate');
    const winRate = normalizeWinRate(rawWinRate);

    const nextAction = sanitizeText(firstVal(pm, 'of:nextAction'), 1500);
    const nextActionDueRaw = firstVal(pm, 'of:nextActionDue');
    const nextActionDue = nextActionDueRaw ? sanitizeText(String(nextActionDueRaw), 100) : undefined;

    const occurredAt = normalizeIsoDateTime(
      firstVal(pm, 'of:lastContactDate') ?? firstVal(pm, 'of:closedOn'),
      mtimeIso,
    );
    const name = sanitizeText(firstVal(pm, 'of:name'), 200) ?? oppId;

    const payload = compact({
      id,
      name,
      stage,
      ownerPerson: { type: 'Person', id: DEFAULT_OWNER_PERSON_ID },
      organization: resolvedOrgId ? { type: 'Organization', id: resolvedOrgId } : undefined,
      primaryContact,
      opportunityType,
      amount,
      currency,
      pricingStatus,
      winRate,
      nextAction,
      nextActionDue,
      sourceSystem: SOURCE_SYSTEM,
      sourceId: oppId,
      sourceVersion,
      occurredAt,
      confirmationState: 'provisional',
    });

    assertNoSensitiveLeakage(payload, `Opportunity:${id}`);
    mappedOpportunities.push({
      id,
      sourceId: oppId,
      rawStage,
      stage,
      organizationId: resolvedOrgId ?? null,
      primaryContactId: primaryContact?.id ?? null,
      digest: entityDigest(payload),
      payload,
    });
  }

  // 5) Delivery -> strictly read-only audit candidates (Single Writer: NEVER mutates Foundry Project/Commitment)
  const deliveryCandidates = [];
  for (const [delId, pm] of [...deliveries.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const rawProjectStatus = stripOfPrefix(String(firstVal(pm, 'of:hasProjectStatus') ?? ''));
    const mappedDeliveryStage = PROJECT_STATUS_MAP.get(rawProjectStatus) ?? null;
    const accId = stripOfPrefix(String(firstVal(pm, 'of:deliveryOfAccount') ?? '')) || null;
    const oppId = stripOfPrefix(String(firstVal(pm, 'of:deliveryOfOpportunity') ?? '')) || null;
    const linkedOpportunityStage = oppId ? (oppStageByCrmId.get(oppId) ?? null) : null;
    const isHistoricalExcluded = rawProjectStatus === 'PS_Cancelled' || linkedOpportunityStage === 'SS_Lost';

    const candidate = {
      sourceId: delId,
      name: sanitizeText(firstVal(pm, 'of:name'), 200) ?? delId,
      crmProjectStatus: rawProjectStatus || null,
      mappedDeliveryStage,
      linkedAccountId: accId,
      linkedOrganizationId: accId ? (orgIdByCrmSourceId.get(accId) ?? null) : null,
      linkedOpportunityId: oppId,
      linkedOpportunityStage,
      actualStartDate: sanitizeText(firstVal(pm, 'of:actualStartDate'), 40) ?? null,
      actualEndDate: sanitizeText(firstVal(pm, 'of:actualEndDate'), 40) ?? null,
      singleWriterProtected: true,
      autoWriteAction: 'NONE_READONLY_AUDIT',
      disposition: isHistoricalExcluded
        ? 'excluded_historical_lost_or_cancelled'
        : 'provisional_candidate_requires_contract_review',
    };
    assertNoSensitiveLeakage(candidate, `DeliveryCandidate:${delId}`);
    deliveryCandidates.push(candidate);
  }

  // 6) Activity -> read-only summary statistics (intentionally excluded from datasource ingestion)
  const activityByType = {};
  const accountsWithActivity = new Set();
  const oppsWithActivity = new Set();
  let earliestAt = null;
  let latestAt = null;

  for (const [, pm] of activities.entries()) {
    const rawTypes = allVals(pm, 'of:hasActivityType').map(v => sanitizeText(stripOfPrefix(String(v)), 80)).filter(Boolean);
    if (rawTypes.length === 0) {
      activityByType.unspecified = (activityByType.unspecified ?? 0) + 1;
    } else {
      for (const t of rawTypes) activityByType[t] = (activityByType[t] ?? 0) + 1;
    }
    for (const a of allVals(pm, 'of:activityOfAccount').map(stripOfPrefix).filter(Boolean)) {
      accountsWithActivity.add(a);
    }
    for (const o of allVals(pm, 'of:activityOfOpportunity').map(stripOfPrefix).filter(Boolean)) {
      oppsWithActivity.add(o);
    }
    const at = firstVal(pm, 'of:activityTime');
    if (typeof at === 'string' && at.trim()) {
      if (!earliestAt || at < earliestAt) earliestAt = at;
      if (!latestAt || at > latestAt) latestAt = at;
    }
  }

  const activitySummary = {
    totalCount: activities.size,
    byType: activityByType,
    linkedAccountsCount: accountsWithActivity.size,
    linkedOpportunitiesCount: oppsWithActivity.size,
    earliestAt,
    latestAt,
    policy: 'summary_only_excluded_from_datasource_ingestion',
  };

  return {
    sourceSystem: SOURCE_SYSTEM,
    statePath,
    stateSha256,
    sourceVersion,
    recordedAt,
    parsedCounts: {
      triples: triples.length,
      commitReceipts: commitReceiptsCount,
      accounts: accounts.size,
      partners: partners.size,
      dualIdentityMerged: [...mergedPartnersByAccount.values()].reduce((acc, list) => acc + list.length, 0),
      organizationsCanonical: organizations.length,
      contacts: contacts.size,
      personsMapped: persons.length,
      contactsExcludedNonBusiness: excludedNonBusinessContacts.length,
      opportunities: mappedOpportunities.length,
      deliveries: deliveries.size,
      activities: activities.size,
    },
    organizations,
    persons,
    excludedNonBusinessContacts,
    opportunities: mappedOpportunities,
    deliveryCandidates,
    activitySummary,
  };
}

// ---------------------------------------------------------------------------
// Foundry Gateway HTTP Client
// ---------------------------------------------------------------------------

export function createGatewayClient(gatewayUrl, token) {
  const base = gatewayUrl.replace(/\/+$/, '');
  const headers = {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  };

  async function requestJson(path, body) {
    const response = await fetch(`${base}${path}`, {
      method: body ? 'POST' : 'GET',
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    const text = await response.text();
    let data;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    return { status: response.status, data };
  }

  async function queryAll(type) {
    const items = [];
    let cursor;
    for (let page = 0; page < 100; page += 1) {
      const queryBody = cursor ? { type, cursor } : { type };
      const { status, data } = await requestJson('/ontology/query', { query: queryBody });
      if (status !== 200) {
        const err = new Error(`Gateway query ${type} failed with HTTP ${status}: ${JSON.stringify(data)}`);
        err.httpStatus = status;
        err.responseData = data;
        throw err;
      }
      if (Array.isArray(data?.items)) items.push(...data.items);
      const next = data?.nextCursor ?? data?.cursor;
      if (!next || next === cursor) break;
      cursor = next;
    }
    return items;
  }

  async function follow(objectRef, linkName, targetType) {
    const items = [];
    let cursor;
    for (let page = 0; page < 50; page += 1) {
      const queryBody = {
        type: targetType,
        from: { object: objectRef, link: linkName },
        ...(cursor ? { cursor } : {}),
      };
      const { status, data } = await requestJson('/ontology/query', { query: queryBody });
      if (status !== 200) {
        const err = new Error(
          `Gateway follow ${objectRef.type}:${objectRef.id}.${linkName} failed with HTTP ${status}: ${JSON.stringify(data)}`,
        );
        err.httpStatus = status;
        err.responseData = data;
        throw err;
      }
      if (Array.isArray(data?.items)) items.push(...data.items);
      const next = data?.nextCursor ?? data?.cursor;
      if (!next || next === cursor) break;
      cursor = next;
    }
    return items;
  }

  async function invokeAction(action, requestId, input) {
    assertNoSensitiveLeakage(input, `Action:${action}(${requestId})`);
    const { status, data } = await requestJson('/ontology/actions', { action, requestId, input });
    if (status !== 200) {
      const err = new Error(`Gateway action ${action}(${requestId}) failed with HTTP ${status}: ${JSON.stringify(data)}`);
      err.httpStatus = status;
      err.responseData = data;
      throw err;
    }
    return data;
  }

  async function callService(serviceName, input) {
    assertNoSensitiveLeakage(input, `Service:${serviceName}`);
    const { status, data } = await requestJson(`/ontology/services/${serviceName}`, input);
    if (status !== 200) {
      const err = new Error(`Gateway service ${serviceName} failed with HTTP ${status}: ${JSON.stringify(data)}`);
      err.httpStatus = status;
      err.responseData = data;
      throw err;
    }
    return data;
  }

  async function submitIndex(input) {
    return callService('submit_index', input);
  }

  async function indexStatus(id) {
    return callService('index_status', { id });
  }

  async function waitForIndexApplied(id, { timeoutMs = 30_000, pollMs = 40 } = {}) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const status = await indexStatus(id);
      if (status.state === 'applied') return status;
      if (status.state === 'failed' || status.state === 'canceled') {
        throw new Error(
          `Index transaction ${id} (${status.source}/${status.stream}@${status.offset}) ended in state=${status.state}: ${status.error ?? 'unknown error'}`,
        );
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `Timed out after ${timeoutMs}ms waiting for index transaction ${id} (${status.source}/${status.stream}@${status.offset}, current state=${status.state}, applied_offset=${status.applied_offset})`,
        );
      }
      await delay(pollMs);
    }
  }

  async function health() {
    const { status, data } = await requestJson('/health');
    if (status !== 200) {
      throw new Error(`Gateway /health failed with HTTP ${status}: ${JSON.stringify(data)}`);
    }
    return data;
  }

  return { health, queryAll, follow, invokeAction, callService, submitIndex, indexStatus, waitForIndexApplied };
}

// ---------------------------------------------------------------------------
// Diff & Plan Computation (MDNCompany 0.3.0: submit_index + LinkCrmRelationships + Opportunity Actions)
// ---------------------------------------------------------------------------

const ORG_SYNC_SCALAR_FIELDS = [
  'name',
  'orgRole',
  'partnerType',
  'customerStatus',
  'partnerStatus',
  'industry',
  'sourceChannel',
  'customerType',
  'cooperationMode',
  'notes',
];

const PERSON_SYNC_SCALAR_FIELDS = [
  'name',
  'roleTitle',
  'contactValidity',
  'channelRef',
];

const OPP_SYNC_SCALAR_FIELDS = [
  'name',
  'opportunityType',
  'amount',
  'currency',
  'pricingStatus',
  'winRate',
  'nextAction',
  'nextActionDue',
];

function diffScalarFields(existingProps, desiredProps, fieldNames) {
  const changed = [];
  for (const field of fieldNames) {
    const nextVal = desiredProps[field];
    if (nextVal === undefined) continue;
    const prevVal = existingProps?.[field];
    if (JSON.stringify(prevVal) !== JSON.stringify(nextVal)) {
      changed.push(field);
    }
  }
  return changed;
}

function hasNewAliases(existingAliases, desiredAliases) {
  if (!Array.isArray(desiredAliases) || desiredAliases.length === 0) return false;
  const existingSet = new Set(Array.isArray(existingAliases) ? existingAliases : []);
  return desiredAliases.some(alias => !existingSet.has(alias));
}

function mergeAliases(existingAliases, desiredAliases) {
  const combined = new Set([
    ...(Array.isArray(existingAliases) ? existingAliases : []),
    ...(Array.isArray(desiredAliases) ? desiredAliases : []),
  ]);
  const sorted = [...combined].filter(Boolean).sort();
  return sorted.length > 0 ? sorted : undefined;
}

export function computeSyncPlan(model, existing = null, checkpoint = null) {
  const existingOrgs = existing?.organizations ?? [];
  const existingPersons = existing?.persons ?? [];
  const existingOpps = existing?.opportunities ?? [];
  const existingProjects = existing?.projects ?? [];
  const existingPersonOrgIds = existing?.personOrgIds ?? null;
  const existingOppLinks = existing?.opportunityLinks ?? null;
  const checkpointEntityDigests = checkpoint?.entityDigests ?? null;

  const orgById = new Map();
  const orgBySourceId = new Map();
  for (const item of existingOrgs) {
    const id = item.ref?.id ?? item.properties?.id;
    if (id) orgById.set(id, item);
    if (item.properties?.sourceId) orgBySourceId.set(item.properties.sourceId, item);
  }

  const personById = new Map();
  const personBySourceId = new Map();
  for (const item of existingPersons) {
    const id = item.ref?.id ?? item.properties?.id;
    if (id) personById.set(id, item);
    if (item.properties?.sourceId) personBySourceId.set(item.properties.sourceId, item);
  }

  const oppById = new Map();
  const oppBySourceId = new Map();
  for (const item of existingOpps) {
    const id = item.ref?.id ?? item.properties?.id;
    if (id) oppById.set(id, item);
    if (item.properties?.sourceId) oppBySourceId.set(item.properties.sourceId, item);
  }

  const projectBySourceId = new Map();
  for (const item of existingProjects) {
    if (item.properties?.sourceId) projectBySourceId.set(item.properties.sourceId, item);
  }

  const defaultOwnerPersonRef = { type: 'Person', id: DEFAULT_OWNER_PERSON_ID };

  const orgIndexRows = [];
  const personIndexRows = [];
  const linkOperations = [];
  const opportunityOperations = [];
  const illegalTransitions = [];
  const skipped = [];
  const resolvedOrgIdByPlannedId = new Map();
  const resolvedPersonIdByPlannedId = new Map();

  // 1) Organizations -> CrmOrganizationSource via submit_index
  //    (edit_policy: user_wins preserves human-owned legalName & confirmationState='confirmed')
  for (const org of model.organizations) {
    const match =
      orgById.get(org.id) ??
      orgBySourceId.get(org.sourceId) ??
      org.mergedSourceIds.map(sid => orgBySourceId.get(sid)).find(Boolean);

    if (!match) {
      resolvedOrgIdByPlannedId.set(org.id, org.id);
      orgIndexRows.push({
        op: 'create',
        objectType: 'Organization',
        source: CRM_ORG_SOURCE,
        id: org.id,
        sourceId: org.sourceId,
        row: pickFields(org.payload, CRM_ORG_SOURCE_FIELDS),
      });
      continue;
    }

    const existingId = match.ref?.id ?? match.properties?.id ?? org.id;
    resolvedOrgIdByPlannedId.set(org.id, existingId);

    const existingConfirmation = match.properties?.confirmationState;
    if (['superseded', 'revoked'].includes(existingConfirmation)) {
      skipped.push({
        objectType: 'Organization',
        id: existingId,
        sourceId: org.sourceId,
        reason: `immutable_confirmation_state:${existingConfirmation}`,
      });
      continue;
    }

    // Protect human-upgraded orgRole on confirmed organizations from being downgraded to prospect
    let effectiveOrgRole = org.payload.orgRole;
    if (
      existingConfirmation === 'confirmed' &&
      ['client', 'internal', 'mixed'].includes(match.properties?.orgRole) &&
      effectiveOrgRole === 'prospect'
    ) {
      effectiveOrgRole = match.properties.orgRole;
    }

    const desiredComparable = { ...org.payload, orgRole: effectiveOrgRole };
    const changedFields = diffScalarFields(match.properties, desiredComparable, ORG_SYNC_SCALAR_FIELDS);
    if (hasNewAliases(match.properties?.aliases, desiredComparable.aliases)) {
      changedFields.push('aliases');
    }

    if (changedFields.length === 0) {
      skipped.push({
        objectType: 'Organization',
        id: existingId,
        sourceId: org.sourceId,
        reason: 'up_to_date_in_gateway',
      });
      continue;
    }

    // Build full datasource row preserving existing aliases + omitting human-owned edit-only fields
    const mergedAliases = mergeAliases(match.properties?.aliases, desiredComparable.aliases);
    const row = pickFields({
      ...desiredComparable,
      id: existingId,
      aliases: mergedAliases,
    }, CRM_ORG_SOURCE_FIELDS);

    orgIndexRows.push({
      op: 'update',
      objectType: 'Organization',
      source: CRM_ORG_SOURCE,
      id: existingId,
      sourceId: org.sourceId,
      changedFields,
      row,
    });
  }

  // 2) Persons -> CrmPersonSource via submit_index + M:N PersonOrganization via LinkCrmRelationships
  for (const person of model.persons) {
    const match = personById.get(person.id) ?? personBySourceId.get(person.sourceId);
    const resolvedOrgIds = [...new Set(
      (person.organizationIds ?? []).map(oid => resolvedOrgIdByPlannedId.get(oid) ?? oid),
    )].sort();
    const resolvedOrgRefs = resolvedOrgIds.map(oid => ({ type: 'Organization', id: oid }));

    if (!match) {
      resolvedPersonIdByPlannedId.set(person.id, person.id);
      personIndexRows.push({
        op: 'create',
        objectType: 'Person',
        source: CRM_PERSON_SOURCE,
        id: person.id,
        sourceId: person.sourceId,
        row: pickFields(person.payload, CRM_PERSON_SOURCE_FIELDS),
      });
      if (resolvedOrgRefs.length > 0) {
        const linkDigest = sha256Hex(stableJson({ person: person.id, orgs: resolvedOrgIds })).slice(0, 12);
        linkOperations.push({
          op: 'link',
          objectType: 'Person',
          action: 'LinkCrmRelationships',
          id: person.id,
          sourceId: person.sourceId,
          changedFields: ['organizations'],
          requestId: `crm-sync:Link:Person:${person.id}:${linkDigest}`,
          input: {
            person: { type: 'Person', id: person.id },
            organizations: resolvedOrgRefs,
          },
        });
      }
      continue;
    }

    const existingId = match.ref?.id ?? match.properties?.id ?? person.id;
    resolvedPersonIdByPlannedId.set(person.id, existingId);

    const existingConfirmation = match.properties?.confirmationState;
    if (['superseded', 'revoked'].includes(existingConfirmation)) {
      skipped.push({
        objectType: 'Person',
        id: existingId,
        sourceId: person.sourceId,
        reason: `immutable_confirmation_state:${existingConfirmation}`,
      });
      continue;
    }

    const rawChangedScalarFields = diffScalarFields(match.properties, person.payload, PERSON_SYNC_SCALAR_FIELDS);
    const checkpointDigestMatched =
      Boolean(checkpointEntityDigests) &&
      (checkpointEntityDigests[`Person:${existingId}`] === person.digest ||
        checkpointEntityDigests[`Person:${person.id}`] === person.digest);
    const changedScalarFields = rawChangedScalarFields.filter(
      field => !(field === 'channelRef' && match.properties?.channelRef === null && checkpointDigestMatched),
    );
    const linkedOrgSet = existingPersonOrgIds?.get(existingId) ?? new Set();
    const desiredOrgSet = new Set(resolvedOrgIds);
    const orgLinksChanged = existingPersonOrgIds !== null && !setsEqual(linkedOrgSet, desiredOrgSet);

    if (changedScalarFields.length === 0 && !orgLinksChanged) {
      skipped.push({
        objectType: 'Person',
        id: existingId,
        sourceId: person.sourceId,
        reason: 'up_to_date_in_gateway',
      });
      continue;
    }

    if (changedScalarFields.length > 0) {
      personIndexRows.push({
        op: 'update',
        objectType: 'Person',
        source: CRM_PERSON_SOURCE,
        id: existingId,
        sourceId: person.sourceId,
        changedFields: changedScalarFields,
        row: pickFields({
          ...person.payload,
          id: existingId,
        }, CRM_PERSON_SOURCE_FIELDS),
      });
    }

    if (orgLinksChanged) {
      const linkDigest = sha256Hex(stableJson({ person: existingId, orgs: resolvedOrgIds })).slice(0, 12);
      linkOperations.push({
        op: 'link',
        objectType: 'Person',
        action: 'LinkCrmRelationships',
        id: existingId,
        sourceId: person.sourceId,
        changedFields: ['organizations'],
        requestId: `crm-sync:Link:Person:${existingId}:${linkDigest}`,
        input: {
          person: { type: 'Person', id: existingId },
          organizations: resolvedOrgRefs,
        },
      });
    }
  }

  // 3) Opportunities -> Process-Object exception: RecordOpportunity / AdvanceOpportunityStage /
  //    UpdateOpportunityDetails / LinkCrmRelationships (with Item 6 illegal_transition guard)
  for (const opp of model.opportunities) {
    const match = oppById.get(opp.id) ?? oppBySourceId.get(opp.sourceId);
    const resolvedOrgRef = opp.payload.organization?.id
      ? { type: 'Organization', id: resolvedOrgIdByPlannedId.get(opp.payload.organization.id) ?? opp.payload.organization.id }
      : undefined;
    const resolvedContactRef = opp.payload.primaryContact?.id
      ? { type: 'Person', id: resolvedPersonIdByPlannedId.get(opp.payload.primaryContact.id) ?? opp.payload.primaryContact.id }
      : undefined;

    if (!match) {
      const input = compact({
        ...opp.payload,
        ownerPerson: defaultOwnerPersonRef,
        organization: resolvedOrgRef,
        primaryContact: resolvedContactRef,
      });
      opportunityOperations.push({
        op: 'create',
        objectType: 'Opportunity',
        action: 'RecordOpportunity',
        id: opp.id,
        sourceId: opp.sourceId,
        requestId: `crm-sync:Opportunity:create:${opp.id}:${opp.digest.slice(0, 12)}`,
        input,
      });
      continue;
    }

    const existingId = match.ref?.id ?? match.properties?.id ?? opp.id;
    const existingConfirmation = match.properties?.confirmationState;
    if (['superseded', 'revoked'].includes(existingConfirmation)) {
      skipped.push({
        objectType: 'Opportunity',
        id: existingId,
        sourceId: opp.sourceId,
        reason: `immutable_confirmation_state:${existingConfirmation}`,
      });
      continue;
    }

    const syncFields = match.properties?.salesFollowUpOwned
      ? OPP_SYNC_SCALAR_FIELDS.filter(field => field !== 'nextAction')
      : OPP_SYNC_SCALAR_FIELDS;
    const nextAction = match.properties?.salesFollowUpOwned ? undefined : opp.payload.nextAction;
    const currentStage = match.properties?.stage;
    const isTerminal = OPPORTUNITY_TERMINAL_STAGES.has(currentStage);

    // Stage change validation against the canonical 0.3.0 Opportunity transition table
    if (currentStage !== opp.stage) {
      const allowedNext = OPPORTUNITY_LEGAL_TRANSITIONS.get(currentStage) ?? new Set();
      if (!allowedNext.has(opp.stage)) {
        const entry = {
          objectType: 'Opportunity',
          id: existingId,
          sourceId: opp.sourceId,
          fromStage: currentStage,
          toStage: opp.stage,
          allowedNextStages: [...allowedNext].sort(),
          reason: 'illegal_transition',
          detail: isTerminal
            ? `terminal_stage_locked:${currentStage}`
            : `disallowed_stage_transition:${currentStage}->${opp.stage}`,
        };
        illegalTransitions.push(entry);
        skipped.push(entry);
        continue;
      }

      const advanceInput = compact({
        opportunity: { type: 'Opportunity', id: existingId },
        expectedRevision: match.revision,
        stage: opp.stage,
        nextAction,
        nextActionDue: opp.payload.nextActionDue,
        pricingStatus: opp.payload.pricingStatus,
        winRate: opp.payload.winRate,
        amount: opp.payload.amount,
        currency: opp.payload.currency,
        sourceVersion: opp.payload.sourceVersion,
      });
      opportunityOperations.push({
        op: 'advance_stage',
        objectType: 'Opportunity',
        action: 'AdvanceOpportunityStage',
        id: existingId,
        sourceId: opp.sourceId,
        fromStage: currentStage,
        toStage: opp.stage,
        changedFields: ['stage'],
        requestId: `crm-sync:Opportunity:advance:${existingId}:${currentStage}-to-${opp.stage}:r${match.revision}`,
        input: advanceInput,
      });

      const existingLinks = existingOppLinks?.get(existingId);
      const linkPatch = {};
      if (existingLinks && resolvedOrgRef && existingLinks.organizationId !== resolvedOrgRef.id) {
        linkPatch.organization = resolvedOrgRef;
      }
      if (existingLinks && resolvedContactRef && existingLinks.primaryContactId !== resolvedContactRef.id) {
        linkPatch.primaryContact = resolvedContactRef;
      }
      if (Object.keys(linkPatch).length > 0) {
        const linkDigest = sha256Hex(stableJson({ opp: existingId, ...linkPatch })).slice(0, 12);
        linkOperations.push({
          op: 'link',
          objectType: 'Opportunity',
          action: 'LinkCrmRelationships',
          id: existingId,
          sourceId: opp.sourceId,
          changedFields: Object.keys(linkPatch),
          requestId: `crm-sync:Link:Opportunity:${existingId}:${linkDigest}`,
          input: {
            opportunity: { type: 'Opportunity', id: existingId },
            ...linkPatch,
          },
        });
      }
      continue;
    }

    // Same stage: terminal won/lost records are immutable
    if (isTerminal) {
      skipped.push({
        objectType: 'Opportunity',
        id: existingId,
        sourceId: opp.sourceId,
        reason: `terminal_stage_locked:${currentStage}`,
      });
      continue;
    }

    const changedScalarFields = diffScalarFields(match.properties, opp.payload, syncFields);
    const existingLinks = existingOppLinks?.get(existingId);
    const oppLinkPatch = {};
    if (existingLinks) {
      if (resolvedOrgRef && existingLinks.organizationId !== resolvedOrgRef.id) {
        oppLinkPatch.organization = resolvedOrgRef;
      }
      if (resolvedContactRef && existingLinks.primaryContactId !== resolvedContactRef.id) {
        oppLinkPatch.primaryContact = resolvedContactRef;
      }
    }
    const needsOwnerLink = existingLinks ? !existingLinks.ownerPersonId : false;

    if (changedScalarFields.length === 0 && Object.keys(oppLinkPatch).length === 0 && !needsOwnerLink) {
      skipped.push({
        objectType: 'Opportunity',
        id: existingId,
        sourceId: opp.sourceId,
        reason: 'up_to_date_in_gateway',
      });
      continue;
    }

    if (changedScalarFields.length > 0 || needsOwnerLink) {
      const updateInput = compact({
        opportunity: { type: 'Opportunity', id: existingId },
        expectedRevision: match.revision,
        name: opp.payload.name,
        opportunityType: opp.payload.opportunityType,
        amount: opp.payload.amount,
        currency: opp.payload.currency,
        pricingStatus: opp.payload.pricingStatus,
        winRate: opp.payload.winRate,
        nextAction,
        nextActionDue: opp.payload.nextActionDue,
        ownerPerson: needsOwnerLink ? defaultOwnerPersonRef : undefined,
        sourceVersion: opp.payload.sourceVersion,
      });
      const changedFields = [...changedScalarFields, ...(needsOwnerLink ? ['ownerPerson'] : [])];
      const patchDigest = sha256Hex(stableJson({ id: existingId, rev: match.revision, changedFields, updateInput })).slice(0, 12);

      opportunityOperations.push({
        op: 'update',
        objectType: 'Opportunity',
        action: 'UpdateOpportunityDetails',
        id: existingId,
        sourceId: opp.sourceId,
        changedFields,
        requestId: `crm-sync:Opportunity:update:${existingId}:r${match.revision}:${patchDigest}`,
        input: updateInput,
      });
    }

    if (Object.keys(oppLinkPatch).length > 0) {
      const linkDigest = sha256Hex(stableJson({ opp: existingId, ...oppLinkPatch })).slice(0, 12);
      linkOperations.push({
        op: 'link',
        objectType: 'Opportunity',
        action: 'LinkCrmRelationships',
        id: existingId,
        sourceId: opp.sourceId,
        changedFields: Object.keys(oppLinkPatch),
        requestId: `crm-sync:Link:Opportunity:${existingId}:${linkDigest}`,
        input: {
          opportunity: { type: 'Opportunity', id: existingId },
          ...oppLinkPatch,
        },
      });
    }
  }

  // 4) Cross-reference Delivery candidates read-only against existing Projects
  const deliveryCandidates = model.deliveryCandidates.map(candidate => {
    const matchedProject = projectBySourceId.get(candidate.sourceId);
    if (matchedProject) {
      return {
        ...candidate,
        disposition: 'already_confirmed_in_foundry_readonly',
        matchedProjectId: matchedProject.ref?.id ?? matchedProject.properties?.id ?? null,
        matchedProjectAcceptanceStage: matchedProject.properties?.acceptanceStage ?? null,
        matchedProjectConfirmationState: matchedProject.properties?.confirmationState ?? null,
      };
    }
    return candidate;
  });

  const plannedIndexRows = orgIndexRows.length + personIndexRows.length;
  const summary = {
    plannedWrites: plannedIndexRows + linkOperations.length + opportunityOperations.length,
    plannedIndexRows,
    plannedIndexRowsBySource: {
      [CRM_ORG_SOURCE]: orgIndexRows.length,
      [CRM_PERSON_SOURCE]: personIndexRows.length,
    },
    plannedLinkActions: linkOperations.length,
    plannedOpportunityActions: opportunityOperations.length,
    createsByType: {
      Organization: orgIndexRows.filter(r => r.op === 'create').length,
      Person: personIndexRows.filter(r => r.op === 'create').length,
      Opportunity: opportunityOperations.filter(o => o.op === 'create').length,
    },
    updatesByType: {
      Organization: orgIndexRows.filter(r => r.op === 'update').length,
      Person: personIndexRows.filter(r => r.op === 'update').length,
      Opportunity: opportunityOperations.filter(o => o.op === 'update').length,
    },
    stageAdvances: opportunityOperations.filter(o => o.op === 'advance_stage').length,
    illegalTransitionsCount: illegalTransitions.length,
    skippedCount: skipped.length,
    skippedByType: {
      Organization: skipped.filter(s => s.objectType === 'Organization').length,
      Person: skipped.filter(s => s.objectType === 'Person').length,
      Opportunity: skipped.filter(s => s.objectType === 'Opportunity').length,
    },
    deliveryCandidatesReadOnly: deliveryCandidates.length,
  };

  return {
    summary,
    indexBatches: {
      [CRM_ORG_SOURCE]: orgIndexRows,
      [CRM_PERSON_SOURCE]: personIndexRows,
    },
    linkOperations,
    opportunityOperations,
    illegalTransitions,
    skipped,
    deliveryCandidates,
  };
}

// ---------------------------------------------------------------------------
// Checkpoint Read/Write (persists streamOffsets, streamObservedAt, streamTransactionIds)
// ---------------------------------------------------------------------------

async function loadCheckpoint(checkpointPath) {
  if (!checkpointPath) return null;
  try {
    const raw = await readFile(checkpointPath, 'utf8');
    return JSON.parse(raw);
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function saveCheckpoint(checkpointPath, model, streamState, executionSummary) {
  if (!checkpointPath) return;
  const entityDigests = {};
  for (const org of model.organizations) entityDigests[`Organization:${org.id}`] = org.digest;
  for (const person of model.persons) entityDigests[`Person:${person.id}`] = person.digest;
  for (const opp of model.opportunities) entityDigests[`Opportunity:${opp.id}`] = opp.digest;

  const checkpoint = {
    schemaVersion: 'mdn-crm-sync-checkpoint-v3',
    ontologyVersion: '0.3.0',
    sourceSystem: SOURCE_SYSTEM,
    statePath: model.statePath,
    stateSha256: model.stateSha256,
    sourceVersion: model.sourceVersion,
    syncedAt: new Date().toISOString(),
    streamName: streamState.streamName,
    streamOffsets: streamState.streamOffsets,
    streamObservedAt: streamState.streamObservedAt,
    streamTransactionIds: streamState.streamTransactionIds,
    counts: {
      organizations: model.organizations.length,
      persons: model.persons.length,
      opportunities: model.opportunities.length,
      deliveryCandidates: model.deliveryCandidates.length,
      activities: model.activitySummary.totalCount,
      excludedNonBusinessContacts: model.excludedNonBusinessContacts.length,
    },
    lastRunSummary: executionSummary,
    entityDigests,
  };

  assertNoSensitiveLeakage(checkpoint, 'checkpoint');
  await mkdir(dirname(checkpointPath), { recursive: true });
  const tmpPath = `${checkpointPath}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmpPath, JSON.stringify(checkpoint, null, 2) + '\n', 'utf8');
  await rename(tmpPath, checkpointPath);
}

// ---------------------------------------------------------------------------
// Orchestrator & CLI
// ---------------------------------------------------------------------------

export function parseCliArgs(argv) {
  let statePath = DEFAULT_STATE_PATH;
  let mode = 'dry-run';
  let gatewayUrl = process.env.MDN_GATEWAY_URL ?? null;
  let token = process.env.MDN_CRM_SYNC_TOKEN ?? process.env.MDN_OPERATOR_TOKEN ?? null;
  let checkpointPath = null;
  let streamName = DEFAULT_STREAM_NAME;
  let indexTimeoutMs = 30_000;
  let force = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--state') statePath = resolve(argv[++i] ?? '');
    else if (arg === '--dry-run') mode = 'dry-run';
    else if (arg === '--apply') mode = 'apply';
    else if (arg === '--gateway') gatewayUrl = argv[++i] ?? null;
    else if (arg === '--token') token = argv[++i] ?? null;
    else if (arg === '--checkpoint') checkpointPath = resolve(argv[++i] ?? '');
    else if (arg === '--stream') streamName = argv[++i] ?? DEFAULT_STREAM_NAME;
    else if (arg === '--index-timeout-ms') indexTimeoutMs = Number.parseInt(argv[++i] ?? '30000', 10);
    else if (arg === '--force') force = true;
    else if (arg === '--help' || arg === '-h') help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }

  return { statePath, mode, gatewayUrl, token, checkpointPath, streamName, indexTimeoutMs, force, help };
}

function usageText() {
  return [
    'Usage: node mdn-foundry/sync/sync-crm-state.mjs [options]',
    '',
    'Options:',
    `  --state <path>             Path to Operation Forge CRM state.ttl (default: ${DEFAULT_STATE_PATH})`,
    '  --dry-run                  Parse, diff, and print JSON sync plan without writing (default)',
    '  --apply                    Execute datasource submit_index + LinkCrmRelationships + Opportunity Actions',
    '  --gateway <url>            MDNCompany Gateway base URL (or env MDN_GATEWAY_URL)',
    '  --token <token>            Bearer token (or env MDN_CRM_SYNC_TOKEN, fallback MDN_OPERATOR_TOKEN)',
    '  --checkpoint <path>        Watermark file storing stateSha256, streamOffsets & entityDigests',
    `  --stream <name>            Indexing stream name for submit_index (default: ${DEFAULT_STREAM_NAME})`,
    '  --index-timeout-ms <ms>    Max wait per submit_index transaction to reach applied (default: 30000)',
    '  --force                    Reconcile against Gateway even if stateSha256 matches checkpoint',
    '  -h, --help                 Show this help message',
  ].join('\n');
}

async function mapInBatches(items, batchSize, worker) {
  const results = [];
  for (let i = 0; i < items.length; i += batchSize) {
    const chunk = items.slice(i, i + batchSize);
    results.push(...(await Promise.all(chunk.map(worker))));
  }
  return results;
}

function nextMonotonicObservedAt(previousIso) {
  const prevMs = previousIso ? Date.parse(previousIso) : 0;
  const nowMs = Date.now();
  const nextMs = Number.isFinite(prevMs) && nowMs <= prevMs ? prevMs + 1000 : nowMs;
  return new Date(nextMs).toISOString();
}

export async function runSync(options) {
  const {
    statePath,
    mode,
    gatewayUrl,
    token,
    checkpointPath,
    streamName = DEFAULT_STREAM_NAME,
    indexTimeoutMs = 30_000,
    force,
  } = options;
  if (mode === 'apply' && (!gatewayUrl || !token)) {
    throw new Error('--apply requires --gateway (or MDN_GATEWAY_URL) and --token (or MDN_CRM_SYNC_TOKEN / MDN_OPERATOR_TOKEN)');
  }

  const [ttlText, fileStat, checkpoint] = await Promise.all([
    readFile(statePath, 'utf8'),
    stat(statePath),
    loadCheckpoint(checkpointPath),
  ]);
  const mtimeIso = fileStat.mtime.toISOString();
  const stateSha256 = sha256Hex(ttlText);
  const sourceVersion = `ttl:${stateSha256.slice(0, 12)}`;

  // Watermark fast-path: skip when stateSha256 is unchanged and --force is not set
  if (checkpoint && checkpoint.stateSha256 === stateSha256 && !force) {
    const report = {
      status: 'up_to_date',
      mode,
      sourceSystem: SOURCE_SYSTEM,
      statePath,
      stateSha256,
      sourceVersion,
      skippedByCheckpoint: true,
      checkpointPath,
      previousSyncedAt: checkpoint.syncedAt ?? null,
      streamName: checkpoint.streamName ?? streamName,
      streamOffsets: checkpoint.streamOffsets ?? {},
      executedWrites: 0,
      executedIndexTransactions: [],
      illegalTransitions: [],
      errors: [],
      singleWriterProtected: true,
    };
    assertNoSensitiveLeakage(report, 'up_to_date_report');
    return report;
  }

  const model = buildSyncModel(ttlText, { statePath, mtimeIso });

  let existing = null;
  let gatewayHealth = null;
  let client = null;
  let projectCrossReferenceSkippedByPolicy = false;
  if (gatewayUrl && token) {
    client = createGatewayClient(gatewayUrl, token);
    gatewayHealth = await client.health();
    const [organizations, persons, opportunities, projects] = await Promise.all([
      client.queryAll('Organization'),
      client.queryAll('Person'),
      client.queryAll('Opportunity'),
      client.queryAll('Project').catch(error => {
        if (error?.httpStatus === 403) {
          projectCrossReferenceSkippedByPolicy = true;
          return [];
        }
        throw error;
      }),
    ]);

    // Load M:N PersonOrganization links for existing CRM persons
    const personOrgIds = new Map();
    const crmPersonIds = new Set(model.persons.map(p => p.id));
    const crmPersonSourceIds = new Set(model.persons.map(p => p.sourceId));
    const matchedPersons = persons.filter(
      p => crmPersonIds.has(p.ref?.id) || (p.properties?.sourceId && crmPersonSourceIds.has(p.properties.sourceId)),
    );
    await mapInBatches(matchedPersons, 10, async person => {
      const linked = await client.follow(person.ref, 'organizations', 'Organization');
      personOrgIds.set(person.ref.id, new Set(linked.map(item => item.ref.id)));
    });

    // Load Organization / PrimaryContact / OwnerPerson links for active CRM opportunities
    const opportunityLinks = new Map();
    const activeOpps = opportunities.filter(opp => !OPPORTUNITY_TERMINAL_STAGES.has(opp.properties?.stage));
    await mapInBatches(activeOpps, 8, async opp => {
      const [orgs, contacts, owners] = await Promise.all([
        client.follow(opp.ref, 'organization', 'Organization'),
        client.follow(opp.ref, 'primaryContact', 'Person'),
        client.follow(opp.ref, 'ownerPerson', 'Person'),
      ]);
      opportunityLinks.set(opp.ref.id, {
        organizationId: orgs[0]?.ref.id ?? null,
        primaryContactId: contacts[0]?.ref.id ?? null,
        ownerPersonId: owners[0]?.ref.id ?? null,
      });
    });

    existing = { organizations, persons, opportunities, projects, personOrgIds, opportunityLinks };
  }

  const plan = computeSyncPlan(model, existing, checkpoint);

  // Initialize stream offset state from checkpoint (same stream)
  const sameStreamCheckpoint = checkpoint && (checkpoint.streamName ?? DEFAULT_STREAM_NAME) === streamName;
  const streamOffsets = {
    [CRM_ORG_SOURCE]: sameStreamCheckpoint ? Number(checkpoint.streamOffsets?.[CRM_ORG_SOURCE] ?? 0) : 0,
    [CRM_PERSON_SOURCE]: sameStreamCheckpoint ? Number(checkpoint.streamOffsets?.[CRM_PERSON_SOURCE] ?? 0) : 0,
  };
  const streamObservedAt = {
    ...(sameStreamCheckpoint && checkpoint.streamObservedAt ? checkpoint.streamObservedAt : {}),
  };
  const streamTransactionIds = {
    ...(sameStreamCheckpoint && checkpoint.streamTransactionIds ? checkpoint.streamTransactionIds : {}),
  };

  const executedIndexTransactions = [];
  const executedActions = [];
  const errors = [];
  let streamStateChanged = false;

  if (mode === 'apply') {
    // Verify current applied_offset via index_status when checkpoint has a prior transaction ID
    for (const source of [CRM_ORG_SOURCE, CRM_PERSON_SOURCE]) {
      const priorTxId = streamTransactionIds[source];
      if (priorTxId && plan.indexBatches[source].length > 0) {
        try {
          const status = await client.indexStatus(priorTxId);
          const serverApplied = Number(status.applied_offset);
          if (Number.isInteger(serverApplied) && serverApplied > streamOffsets[source]) {
            streamOffsets[source] = serverApplied;
            streamStateChanged = true;
          }
        } catch {
          // Prior transaction ID may belong to a recreated schema; fall back to checkpoint offset
        }
      }
    }

    // 1) Ingest Organization & Person batches via POST /ontology/services/submit_index
    const CHUNK_SIZE = 500;
    const MAX_OFFSET_RECOVERY_PROBES = 20;
    for (const source of [CRM_ORG_SOURCE, CRM_PERSON_SOURCE]) {
      const entries = plan.indexBatches[source];
      if (entries.length === 0) continue;

      for (let start = 0; start < entries.length; start += CHUNK_SIZE) {
        const chunk = entries.slice(start, start + CHUNK_SIZE);
        let offset = streamOffsets[source] + 1;
        const observedAt = nextMonotonicObservedAt(streamObservedAt[source]);
        const hadCheckpointOffset = sameStreamCheckpoint && Number.isInteger(checkpoint?.streamOffsets?.[source]);

        try {
          let submitted = null;
          for (let probe = 0; probe <= MAX_OFFSET_RECOVERY_PROBES; probe += 1) {
            try {
              submitted = await client.submitIndex({
                source,
                stream: streamName,
                offset,
                mode: 'batch',
                observedAt,
                rows: chunk.map(item => item.row),
                deleted: [],
              });
              break;
            } catch (submitErr) {
              const submitMsg = submitErr instanceof Error ? submitErr.message : String(submitErr);
              if (submitErr?.httpStatus === 409 && /offset/i.test(submitMsg)) {
                if (!hadCheckpointOffset) {
                  throw new Error(
                    `Missing or out-of-sync checkpoint for ${source} stream "${streamName}": offset ${offset} is already occupied on the server. ` +
                    'Foundry v0.3.0 does not expose a stream-offset listing service without a prior transaction ID; ' +
                    'provide the existing --checkpoint file containing streamOffsets or run with a fresh --stream <name>.',
                  );
                }
                if (probe < MAX_OFFSET_RECOVERY_PROBES) {
                  streamOffsets[source] = Math.max(streamOffsets[source], offset);
                  streamStateChanged = true;
                  offset += 1;
                  continue;
                }
              }
              throw submitErr;
            }
          }

          // Persist server-accepted offset & txId immediately in memory before awaiting indexer apply,
          // so even an indexer timeout never causes the next run to collide on this occupied offset.
          streamOffsets[source] = Math.max(streamOffsets[source], offset);
          streamObservedAt[source] = observedAt;
          streamTransactionIds[source] = submitted.id;
          streamStateChanged = true;

          const appliedStatus = await client.waitForIndexApplied(submitted.id, { timeoutMs: indexTimeoutMs });
          const serverAppliedOffset = Number(appliedStatus.applied_offset);
          streamOffsets[source] = Number.isInteger(serverAppliedOffset)
            ? Math.max(offset, serverAppliedOffset)
            : offset;

          executedIndexTransactions.push({
            source,
            stream: streamName,
            offset,
            transactionId: submitted.id,
            state: appliedStatus.state,
            appliedOffset: streamOffsets[source],
            rowCount: chunk.length,
            creates: chunk.filter(item => item.op === 'create').length,
            updates: chunk.filter(item => item.op === 'update').length,
          });
        } catch (error) {
          const rawMsg = error instanceof Error ? error.message : String(error);
          if (!hadCheckpointOffset && /Missing or out-of-sync checkpoint/i.test(rawMsg)) {
            throw error;
          }
          errors.push({
            op: 'submit_index',
            source,
            stream: streamName,
            offset,
            rowCount: chunk.length,
            message: sanitizeText(rawMsg, 600),
          });
          break;
        }
      }
    }

    // 2) Reconcile M:N PersonOrganization links after Organization & Person ingestion is applied
    if (errors.length === 0) {
      const personLinkOps = plan.linkOperations.filter(op => op.objectType === 'Person');
      for (const op of personLinkOps) {
        try {
          const result = await client.invokeAction(op.action, op.requestId, op.input);
          executedActions.push({
            op: op.op,
            action: op.action,
            objectType: op.objectType,
            id: op.id,
            sourceId: op.sourceId,
            requestId: op.requestId,
            changedFields: op.changedFields,
            resultRef: result,
          });
        } catch (error) {
          errors.push({
            op: op.op,
            action: op.action,
            objectType: op.objectType,
            id: op.id,
            sourceId: op.sourceId,
            requestId: op.requestId,
            message: sanitizeText(error instanceof Error ? error.message : String(error), 500),
          });
        }
      }
    }

    // 3) Execute Opportunity Actions (RecordOpportunity / AdvanceOpportunityStage / UpdateOpportunityDetails)
    if (errors.length === 0) {
      for (const op of plan.opportunityOperations) {
        try {
          const result = await client.invokeAction(op.action, op.requestId, op.input);
          executedActions.push({
            op: op.op,
            action: op.action,
            objectType: op.objectType,
            id: op.id,
            sourceId: op.sourceId,
            requestId: op.requestId,
            ...(op.changedFields ? { changedFields: op.changedFields } : {}),
            ...(op.fromStage ? { fromStage: op.fromStage, toStage: op.toStage } : {}),
            resultRef: result,
          });
        } catch (error) {
          errors.push({
            op: op.op,
            action: op.action,
            objectType: op.objectType,
            id: op.id,
            sourceId: op.sourceId,
            requestId: op.requestId,
            message: sanitizeText(error instanceof Error ? error.message : String(error), 500),
          });
        }
      }
    }

    // 4) Reconcile Opportunity organization / primaryContact links via LinkCrmRelationships
    if (errors.length === 0) {
      const oppLinkOps = plan.linkOperations.filter(op => op.objectType === 'Opportunity');
      for (const op of oppLinkOps) {
        try {
          const result = await client.invokeAction(op.action, op.requestId, op.input);
          executedActions.push({
            op: op.op,
            action: op.action,
            objectType: op.objectType,
            id: op.id,
            sourceId: op.sourceId,
            requestId: op.requestId,
            changedFields: op.changedFields,
            resultRef: result,
          });
        } catch (error) {
          errors.push({
            op: op.op,
            action: op.action,
            objectType: op.objectType,
            id: op.id,
            sourceId: op.sourceId,
            requestId: op.requestId,
            message: sanitizeText(error instanceof Error ? error.message : String(error), 500),
          });
        }
      }
    }

    const totalExecutedRows = executedIndexTransactions.reduce((sum, tx) => sum + tx.rowCount, 0);
    if (errors.length === 0 && checkpointPath) {
      await saveCheckpoint(
        checkpointPath,
        model,
        { streamName, streamOffsets, streamObservedAt, streamTransactionIds },
        {
          mode,
          force,
          executedIndexRows: totalExecutedRows,
          executedIndexTransactions: executedIndexTransactions.length,
          executedActions: executedActions.length,
          executedWrites: totalExecutedRows + executedActions.length,
          illegalTransitionsCount: plan.illegalTransitions.length,
          skippedCount: plan.summary.skippedCount,
        },
      );
    } else if (errors.length > 0 && checkpointPath && streamStateChanged && checkpoint) {
      // Preserve prior stateSha256 & entityDigests so the next run retries unapplied CRM data,
      // while persisting any server-occupied streamOffsets / streamTransactionIds so it never 409-loops.
      const partialCheckpoint = {
        ...checkpoint,
        streamName,
        streamOffsets,
        streamObservedAt,
        streamTransactionIds,
      };
      assertNoSensitiveLeakage(partialCheckpoint, 'checkpoint');
      await mkdir(dirname(checkpointPath), { recursive: true });
      const tmpPath = `${checkpointPath}.tmp-${process.pid}-${Date.now()}`;
      await writeFile(tmpPath, JSON.stringify(partialCheckpoint, null, 2) + '\n', 'utf8');
      await rename(tmpPath, checkpointPath);
    }
  }

  const executedIndexRows = executedIndexTransactions.reduce((sum, tx) => sum + tx.rowCount, 0);
  const executedByAction = executedActions.reduce((acc, item) => {
    acc[item.action] = (acc[item.action] ?? 0) + 1;
    return acc;
  }, {});
  const executedIndexRowsBySource = executedIndexTransactions.reduce((acc, tx) => {
    acc[tx.source] = (acc[tx.source] ?? 0) + tx.rowCount;
    return acc;
  }, {});

  const report = {
    status: errors.length === 0 ? 'ok' : 'partial_error',
    mode,
    force,
    sourceSystem: SOURCE_SYSTEM,
    statePath,
    stateSha256: model.stateSha256,
    sourceVersion: model.sourceVersion,
    recordedAt: model.recordedAt,
    skippedByCheckpoint: false,
    checkpointPath: checkpointPath ?? null,
    streamName,
    streamOffsets,
    gatewayConnected: Boolean(client),
    gatewayRelease: gatewayHealth?.ontologyRelease ?? null,
    projectCrossReferenceSkippedByPolicy,
    parsedCounts: model.parsedCounts,
    planSummary: plan.summary,
    executedWrites: executedIndexRows + executedActions.length,
    executedIndexRows,
    executedIndexRowsBySource,
    executedIndexTransactions,
    executedByAction,
    illegalTransitions: plan.illegalTransitions,
    excludedNonBusinessContacts: model.excludedNonBusinessContacts,
    deliveryCandidates: plan.deliveryCandidates,
    activitySummary: model.activitySummary,
    singleWriterProtected: true,
    desensitizationPassed: true,
    errors,
    ...(mode === 'dry-run'
      ? {
          plannedIndexPreview: {
            [CRM_ORG_SOURCE]: plan.indexBatches[CRM_ORG_SOURCE].slice(0, 10).map(item => ({
              op: item.op,
              id: item.id,
              sourceId: item.sourceId,
              ...(item.changedFields ? { changedFields: item.changedFields } : {}),
            })),
            [CRM_PERSON_SOURCE]: plan.indexBatches[CRM_PERSON_SOURCE].slice(0, 10).map(item => ({
              op: item.op,
              id: item.id,
              sourceId: item.sourceId,
              ...(item.changedFields ? { changedFields: item.changedFields } : {}),
            })),
          },
          plannedOperationsPreview: [...plan.linkOperations, ...plan.opportunityOperations].slice(0, 20).map(op => ({
            op: op.op,
            action: op.action,
            objectType: op.objectType,
            id: op.id,
            sourceId: op.sourceId,
            requestId: op.requestId,
            ...(op.changedFields ? { changedFields: op.changedFields } : {}),
            ...(op.fromStage ? { fromStage: op.fromStage, toStage: op.toStage } : {}),
          })),
        }
      : {}),
  };

  assertNoSensitiveLeakage(report, 'final_sync_report');
  return report;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const options = parseCliArgs(process.argv.slice(2));
    if (options.help) {
      console.log(usageText());
      process.exit(0);
    }
    const report = await runSync(options);
    console.log(JSON.stringify(report, null, 2));
    if (report.errors.length > 0) process.exit(1);
  } catch (error) {
    const safeMsg = sanitizeText(error instanceof Error ? error.message : String(error), 1000);
    console.error(JSON.stringify({ status: 'error', error: safeMsg }));
    process.exit(1);
  }
}
