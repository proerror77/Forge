#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_STATE_PATH = '/Users/proerror/Documents/operation-forge-ontology/data/state.ttl';
export const SOURCE_SYSTEM = 'operation_forge_crm';
export const DEFAULT_PRIMARY_OWNER = 'Sonic';
export const DEFAULT_OWNER_PERSON_ID = 'person-sonic';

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
  // Redact explicit handle patterns and sensitive identifiers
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

export function scanSensitiveLeakage(value, path = '$', findings = []) {
  if (typeof value === 'string') {
    for (const { name, regex } of SENSITIVE_PATTERNS) {
      regex.lastIndex = 0;
      const match = regex.exec(value);
      if (match) {
        findings.push({ path, pattern: name });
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
  // Exclude volatile provenance timestamps/sourceVersion when hashing logical payload for change tracking
  const { sourceVersion: _sv, recordedAt: _ra, ...core } = payload;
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
      reason: 'CRM-MAPPING-SPEC §2.3: unlinked contact explicitly marked non-client/personal',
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
  // Legacy fallback: rdflib stored standalone status string in of:notes alongside long memo
  const legacy = (pm.get('of:notes') ?? [])
    .map(t => String(t.value ?? '').trim())
    .find(v => LEGACY_PARTNER_STATUSES.has(v));
  return legacy ? PARTNER_STATUS_MAP.get(legacy) : undefined;
}

function extractCooperationMode(pm) {
  const direct = sanitizeText(pm.get('of:cooperationMode')?.[0]?.value, 200);
  if (direct) return direct;
  // Legacy fallback: standalone short "合作模式 ..." line in of:notes
  for (const term of pm.get('of:notes') ?? []) {
    const raw = String(term.value ?? '').trim();
    const match = raw.match(/^合作模式[:：\s]+(.{1,120})$/);
    if (match) return sanitizeText(match[1], 120);
  }
  return undefined;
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

  // 1) Map Accounts (merging dual-identity Partners where approved; structured fields ONLY, zero Kitchen Sink)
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

    const payload = compact({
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
      confirmationState: 'provisional',
    });

    assertNoSensitiveLeakage(payload, `Organization:${id}`);
    organizations.push({
      id,
      sourceId: accId,
      mergedSourceIds: mergedPartnerIds,
      digest: entityDigest(payload),
      payload,
    });
  }

  // 2) Map standalone Partners (excluding those merged into Accounts; partnerStatus enum, zero Kitchen Sink)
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

    const payload = compact({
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
      confirmationState: 'provisional',
    });

    assertNoSensitiveLeakage(payload, `Organization:${id}`);
    organizations.push({
      id,
      sourceId: parId,
      mergedSourceIds: [],
      digest: entityDigest(payload),
      payload,
    });
  }

  // 3) Map Contacts -> Person + M:N PersonOrganization (with §2.3 private-domain filter & strict channelRef desensitization)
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

    // Resolve ALL linked Organizations via Accounts & Partners (M:N, honoring dual-identity merges!)
    const resolvedOrgIds = [...new Set(
      [...accRefs, ...parRefs]
        .map(refId => orgIdByCrmSourceId.get(refId))
        .filter(Boolean),
    )].sort();

    const rawValidity = stripOfPrefix(String(firstVal(pm, 'of:contactValidity') ?? ''));
    const contactValidity = rawValidity === 'CV_Reachable' ? 'reachable' : 'pending';

    // Strictly desensitized channelRef: channel types ONLY, never raw handle/openId/email/phone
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

    const payload = compact({
      id,
      name,
      organizations: resolvedOrgIds.length
        ? resolvedOrgIds.map(oid => ({ type: 'Organization', id: oid }))
        : undefined,
      roleTitle,
      contactValidity,
      channelRef,
      sourceSystem: SOURCE_SYSTEM,
      sourceId: conId,
      sourceVersion,
      occurredAt: mtimeIso,
      confirmationState: 'provisional',
    });

    assertNoSensitiveLeakage(payload, `Person:${id}`);
    persons.push({
      id,
      sourceId: conId,
      organizationIds: resolvedOrgIds,
      digest: entityDigest(payload),
      payload,
    });
  }

  // 4) Map Opportunities (amount + ISO 4217 currency enum, zero amountUsd misnomer)
  const mappedOpportunities = [];
  const oppStageByCrmId = new Map();

  for (const [oppId, pm] of [...opportunities.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const id = canonicalOppId(oppId);
    const rawStage = stripOfPrefix(String(firstVal(pm, 'of:hasStage') ?? 'SS_Lead'));
    const stage = SALES_STAGE_MAP.get(rawStage) ?? 'lead';
    oppStageByCrmId.set(oppId, rawStage);

    const accId = stripOfPrefix(String(firstVal(pm, 'of:opportunityOfAccount') ?? ''));
    const resolvedOrgId = accId ? orgIdByCrmSourceId.get(accId) : undefined;

    // Optional primary contact if Account declares of:hasPrimaryContact and it was synced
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
    // PS_NA -> intentionally omitted per CRM-MAPPING-SPEC §2.4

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
      primaryOwner: DEFAULT_PRIMARY_OWNER,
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

  // 6) Activity -> read-only summary statistics (never copying raw chat/activity bodies)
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
    policy: 'summary_only_no_raw_chat_content',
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
        throw new Error(`Gateway query ${type} failed with HTTP ${status}: ${JSON.stringify(data)}`);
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
        throw new Error(
          `Gateway follow ${objectRef.type}:${objectRef.id}.${linkName} failed with HTTP ${status}: ${JSON.stringify(data)}`,
        );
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
      throw new Error(`Gateway action ${action}(${requestId}) failed with HTTP ${status}: ${JSON.stringify(data)}`);
    }
    return data;
  }

  async function health() {
    const { status, data } = await requestJson('/health');
    if (status !== 200) {
      throw new Error(`Gateway /health failed with HTTP ${status}: ${JSON.stringify(data)}`);
    }
    return data;
  }

  return { health, queryAll, follow, invokeAction };
}

// ---------------------------------------------------------------------------
// Diff & Plan Computation (MDNCompany 0.3.0 Incremental Sync, Human-Field Safe)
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

export function computeSyncPlan(model, existing = null) {
  const existingOrgs = existing?.organizations ?? [];
  const existingPersons = existing?.persons ?? [];
  const existingOpps = existing?.opportunities ?? [];
  const existingProjects = existing?.projects ?? [];
  const existingPersonOrgIds = existing?.personOrgIds ?? null;
  const existingOppLinks = existing?.opportunityLinks ?? null;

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

  const defaultOwnerPersonRef = personById.has(DEFAULT_OWNER_PERSON_ID)
    ? { type: 'Person', id: DEFAULT_OWNER_PERSON_ID }
    : undefined;

  const operations = [];
  const skipped = [];
  const resolvedOrgIdByPlannedId = new Map();
  const resolvedPersonIdByPlannedId = new Map();

  // 1) Organizations -> SyncOrganizationFromSource (create OR incremental update; NEVER touches legalName or downgrades confirmed)
  for (const org of model.organizations) {
    const match =
      orgById.get(org.id) ??
      orgBySourceId.get(org.sourceId) ??
      org.mergedSourceIds.map(sid => orgBySourceId.get(sid)).find(Boolean);

    if (!match) {
      resolvedOrgIdByPlannedId.set(org.id, org.id);
      operations.push({
        op: 'create',
        objectType: 'Organization',
        action: 'SyncOrganizationFromSource',
        id: org.id,
        sourceId: org.sourceId,
        requestId: `crm-sync:Organization:create:${org.id}:${org.digest.slice(0, 12)}`,
        input: org.payload,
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

    // Strictly omit legalName (human-owned) and never downgrade confirmed confirmationState
    const updateInput = compact({
      ...desiredComparable,
      id: existingId,
      expectedRevision: match.revision,
      confirmationState: existingConfirmation === 'confirmed' ? undefined : desiredComparable.confirmationState,
    });
    const patchDigest = sha256Hex(stableJson({ id: existingId, rev: match.revision, changedFields, updateInput })).slice(0, 12);

    operations.push({
      op: 'update',
      objectType: 'Organization',
      action: 'SyncOrganizationFromSource',
      id: existingId,
      sourceId: org.sourceId,
      changedFields,
      requestId: `crm-sync:Organization:update:${existingId}:r${match.revision}:${patchDigest}`,
      input: updateInput,
    });
  }

  // 2) Persons -> SyncPersonFromSource (create OR incremental update with M:N PersonOrganization links)
  for (const person of model.persons) {
    const match = personById.get(person.id) ?? personBySourceId.get(person.sourceId);
    const resolvedOrgIds = [...new Set(
      (person.organizationIds ?? []).map(oid => resolvedOrgIdByPlannedId.get(oid) ?? oid),
    )].sort();
    const resolvedOrgRefs = resolvedOrgIds.length
      ? resolvedOrgIds.map(oid => ({ type: 'Organization', id: oid }))
      : undefined;

    if (!match) {
      resolvedPersonIdByPlannedId.set(person.id, person.id);
      const input = compact({
        ...person.payload,
        organizations: resolvedOrgRefs,
      });
      operations.push({
        op: 'create',
        objectType: 'Person',
        action: 'SyncPersonFromSource',
        id: person.id,
        sourceId: person.sourceId,
        requestId: `crm-sync:Person:create:${person.id}:${person.digest.slice(0, 12)}`,
        input,
      });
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

    const changedFields = diffScalarFields(match.properties, person.payload, PERSON_SYNC_SCALAR_FIELDS);
    const linkedOrgSet = existingPersonOrgIds?.get(existingId);
    if (linkedOrgSet && resolvedOrgIds.some(oid => !linkedOrgSet.has(oid))) {
      changedFields.push('organizations');
    }

    if (changedFields.length === 0) {
      skipped.push({
        objectType: 'Person',
        id: existingId,
        sourceId: person.sourceId,
        reason: 'up_to_date_in_gateway',
      });
      continue;
    }

    const updateInput = compact({
      ...person.payload,
      id: existingId,
      expectedRevision: match.revision,
      organizations: resolvedOrgRefs,
      confirmationState: existingConfirmation === 'confirmed' ? undefined : person.payload.confirmationState,
    });
    const patchDigest = sha256Hex(stableJson({ id: existingId, rev: match.revision, changedFields, updateInput })).slice(0, 12);

    operations.push({
      op: 'update',
      objectType: 'Person',
      action: 'SyncPersonFromSource',
      id: existingId,
      sourceId: person.sourceId,
      changedFields,
      requestId: `crm-sync:Person:update:${existingId}:r${match.revision}:${patchDigest}`,
      input: updateInput,
    });
  }

  // 3) Opportunities -> SyncOpportunityFromSource (create / same-stage update) OR AdvanceOpportunityStage (stage change)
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
        organization: resolvedOrgRef,
        primaryContact: resolvedContactRef,
        ownerPerson: defaultOwnerPersonRef,
      });
      operations.push({
        op: 'create',
        objectType: 'Opportunity',
        action: 'SyncOpportunityFromSource',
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

    const currentStage = match.properties?.stage;
    if (['won', 'lost'].includes(currentStage)) {
      skipped.push({
        objectType: 'Opportunity',
        id: existingId,
        sourceId: opp.sourceId,
        reason: `terminal_stage_locked:${currentStage}`,
      });
      continue;
    }

    const changedFields = diffScalarFields(match.properties, opp.payload, OPP_SYNC_SCALAR_FIELDS);
    const existingLinks = existingOppLinks?.get(existingId);
    if (existingLinks) {
      if (resolvedOrgRef && existingLinks.organizationId !== resolvedOrgRef.id) {
        changedFields.push('organization');
      }
      if (resolvedContactRef && existingLinks.primaryContactId !== resolvedContactRef.id) {
        changedFields.push('primaryContact');
      }
      if (defaultOwnerPersonRef && !existingLinks.ownerPersonId) {
        changedFields.push('ownerPerson');
      }
    }

    if (currentStage !== opp.stage) {
      const advanceInput = compact({
        opportunity: { type: 'Opportunity', id: existingId },
        expectedRevision: match.revision,
        stage: opp.stage,
        nextAction: opp.payload.nextAction,
        nextActionDue: opp.payload.nextActionDue,
        pricingStatus: opp.payload.pricingStatus,
        winRate: opp.payload.winRate,
        amount: opp.payload.amount,
        currency: opp.payload.currency,
        sourceVersion: opp.payload.sourceVersion,
      });
      operations.push({
        op: 'advance_stage',
        objectType: 'Opportunity',
        action: 'AdvanceOpportunityStage',
        id: existingId,
        sourceId: opp.sourceId,
        fromStage: currentStage,
        toStage: opp.stage,
        changedFields: ['stage', ...changedFields],
        requestId: `crm-sync:Opportunity:advance:${existingId}:${currentStage}-to-${opp.stage}:r${match.revision}`,
        input: advanceInput,
      });
      continue;
    }

    if (changedFields.length === 0) {
      skipped.push({
        objectType: 'Opportunity',
        id: existingId,
        sourceId: opp.sourceId,
        reason: 'up_to_date_in_gateway',
      });
      continue;
    }

    const updateInput = compact({
      ...opp.payload,
      id: existingId,
      expectedRevision: match.revision,
      organization: resolvedOrgRef,
      primaryContact: resolvedContactRef,
      ownerPerson: existingLinks?.ownerPersonId ? undefined : defaultOwnerPersonRef,
      confirmationState: existingConfirmation === 'confirmed' ? undefined : opp.payload.confirmationState,
    });
    const patchDigest = sha256Hex(stableJson({ id: existingId, rev: match.revision, changedFields, updateInput })).slice(0, 12);

    operations.push({
      op: 'update',
      objectType: 'Opportunity',
      action: 'SyncOpportunityFromSource',
      id: existingId,
      sourceId: opp.sourceId,
      changedFields,
      requestId: `crm-sync:Opportunity:update:${existingId}:r${match.revision}:${patchDigest}`,
      input: updateInput,
    });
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

  const summary = {
    plannedWrites: operations.length,
    createsByType: {
      Organization: operations.filter(o => o.op === 'create' && o.objectType === 'Organization').length,
      Person: operations.filter(o => o.op === 'create' && o.objectType === 'Person').length,
      Opportunity: operations.filter(o => o.op === 'create' && o.objectType === 'Opportunity').length,
    },
    updatesByType: {
      Organization: operations.filter(o => o.op === 'update' && o.objectType === 'Organization').length,
      Person: operations.filter(o => o.op === 'update' && o.objectType === 'Person').length,
      Opportunity: operations.filter(o => o.op === 'update' && o.objectType === 'Opportunity').length,
    },
    stageAdvances: operations.filter(o => o.op === 'advance_stage').length,
    skippedCount: skipped.length,
    skippedByType: {
      Organization: skipped.filter(s => s.objectType === 'Organization').length,
      Person: skipped.filter(s => s.objectType === 'Person').length,
      Opportunity: skipped.filter(s => s.objectType === 'Opportunity').length,
    },
    deliveryCandidatesReadOnly: deliveryCandidates.length,
  };

  return { summary, operations, skipped, deliveryCandidates };
}

// ---------------------------------------------------------------------------
// Checkpoint Read/Write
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

async function saveCheckpoint(checkpointPath, model, executionSummary) {
  if (!checkpointPath) return;
  const entityDigests = {};
  for (const org of model.organizations) entityDigests[`Organization:${org.id}`] = org.digest;
  for (const person of model.persons) entityDigests[`Person:${person.id}`] = person.digest;
  for (const opp of model.opportunities) entityDigests[`Opportunity:${opp.id}`] = opp.digest;

  const checkpoint = {
    schemaVersion: 'mdn-crm-sync-checkpoint-v2',
    ontologyVersion: '0.3.0',
    sourceSystem: SOURCE_SYSTEM,
    statePath: model.statePath,
    stateSha256: model.stateSha256,
    sourceVersion: model.sourceVersion,
    syncedAt: new Date().toISOString(),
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
  let token = process.env.MDN_OPERATOR_TOKEN ?? null;
  let checkpointPath = null;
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
    else if (arg === '--force') force = true;
    else if (arg === '--help' || arg === '-h') help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }

  return { statePath, mode, gatewayUrl, token, checkpointPath, force, help };
}

function usageText() {
  return [
    'Usage: node mdn-foundry/sync/sync-crm-state.mjs [options]',
    '',
    'Options:',
    `  --state <path>        Path to Operation Forge CRM state.ttl (default: ${DEFAULT_STATE_PATH})`,
    '  --dry-run             Parse, diff, and print JSON sync plan without writing (default)',
    '  --apply               Execute incremental idempotent sync against MDNCompany Gateway',
    '  --gateway <url>       MDNCompany Gateway base URL (or env MDN_GATEWAY_URL)',
    '  --token <token>       Operator bearer token (or env MDN_OPERATOR_TOKEN)',
    '  --checkpoint <path>   Watermark file storing stateSha256, syncedAt & entityDigests',
    '  --force               Reconcile against Gateway even if stateSha256 matches checkpoint',
    '  -h, --help            Show this help message',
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

export async function runSync(options) {
  const { statePath, mode, gatewayUrl, token, checkpointPath, force } = options;
  if (mode === 'apply' && (!gatewayUrl || !token)) {
    throw new Error('--apply requires --gateway (or MDN_GATEWAY_URL) and --token (or MDN_OPERATOR_TOKEN)');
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
      executedWrites: 0,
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
  if (gatewayUrl && token) {
    client = createGatewayClient(gatewayUrl, token);
    gatewayHealth = await client.health();
    const [organizations, persons, opportunities, projects] = await Promise.all([
      client.queryAll('Organization'),
      client.queryAll('Person'),
      client.queryAll('Opportunity'),
      client.queryAll('Project'),
    ]);

    // Load M:N PersonOrganization links for existing persons so org link additions sync incrementally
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
    const activeOpps = opportunities.filter(opp => !['won', 'lost'].includes(opp.properties?.stage));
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

  const plan = computeSyncPlan(model, existing);

  const executed = [];
  const errors = [];

  if (mode === 'apply') {
    for (const op of plan.operations) {
      try {
        const result = await client.invokeAction(op.action, op.requestId, op.input);
        executed.push({
          op: op.op,
          action: op.action,
          objectType: op.objectType,
          id: op.id,
          sourceId: op.sourceId,
          requestId: op.requestId,
          ...(op.changedFields ? { changedFields: op.changedFields } : {}),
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

    if (errors.length === 0 && checkpointPath) {
      await saveCheckpoint(checkpointPath, model, {
        mode,
        force,
        executedWrites: executed.length,
        skippedCount: plan.summary.skippedCount,
      });
    }
  }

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
    gatewayConnected: Boolean(client),
    gatewayRelease: gatewayHealth?.ontologyRelease ?? null,
    parsedCounts: model.parsedCounts,
    planSummary: plan.summary,
    executedWrites: executed.length,
    executedByAction: executed.reduce((acc, item) => {
      acc[item.action] = (acc[item.action] ?? 0) + 1;
      return acc;
    }, {}),
    excludedNonBusinessContacts: model.excludedNonBusinessContacts,
    deliveryCandidates: plan.deliveryCandidates,
    activitySummary: model.activitySummary,
    singleWriterProtected: true,
    desensitizationPassed: true,
    errors,
    ...(mode === 'dry-run'
      ? {
          plannedOperationsPreview: plan.operations.slice(0, 20).map(op => ({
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
