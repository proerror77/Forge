#!/usr/bin/env node
/**
 * MDN Foundry Machinery / Anomaly Alert Dispatcher (Zero-LLM Direct Feishu Default)
 *
 * Bridges critical Foundry gateway health anomalies, failed ExternalDispatches, and
 * explicitly allowlisted Machinery notifications to Sonic via:
 *   - Default (`MDN_ALERT_DELIVERY_MODE=direct_feishu`): Zero-LLM direct Feishu bot DM
 *     via `lark-cli im +messages-send --as bot --msg-type text`.
 *   - Opt-in (`MDN_ALERT_DELIVERY_MODE=hermes_webhook`): Signed HMAC-V2 loopback webhook
 *     to Hermes Gateway.
 *
 * Safeguards:
 *   - Fail-closed fuse file (`~/.mdn-company/state/hermes-alerts-fused.json`).
 *   - Strict infra-only default event filter (`gateway_unhealthy`, `gateway_unreachable`,
 *     `external_dispatch_failed`); routine CRM/SEO/GEO `machinery_notification` events are
 *     suppressed by default unless explicitly listed in `MDN_ALERT_ALLOWED_RULES`.
 *   - Best-effort mark-read (`read_process_notification`) for seen unread Machinery
 *     notifications in `--apply` / `--seed-existing` mode when delivered, suppressed as
 *     non-allowlisted routine/cooldown/daily-cap, or seeded — while preserving unread
 *     status for allowlisted notifications that failed delivery or were deferred by run_cap.
 *   - 24h cooldown across 3 keys (exact key, object tuple, summary hash) + daily hard cap
 *     (default 10/day) + per-run cap (3/run) + >=14-day (or cooldownMs) state pruning.
 *   - PersonalLife (:4781) health check strictly opt-in (`MDN_ALERT_CHECK_PERSONAL=1`).
 *
 * Usage:
 *   node dispatch-machinery-to-hermes.mjs --dry-run
 *   node dispatch-machinery-to-hermes.mjs --apply
 *   node dispatch-machinery-to-hermes.mjs --seed-existing
 */
import { execFile } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_DELIVERY_MODE = 'direct_feishu';
export const MISSING_FEISHU_USER_ID_ERROR =
  'MDN_ALERT_FEISHU_USER_ID or MDN_SELF_FEISHU_USER_ID is required for direct_feishu delivery';
export const DEFAULT_ALLOWED_EVENT_TYPES = new Set([
  'gateway_unhealthy',
  'gateway_unreachable',
  'external_dispatch_failed',
]);
export const DEFAULT_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_MAX_PER_DAY = 10;
export const MAX_ALERTS_PER_RUN = 3;
export const STATE_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_NOTIFICATION_PAGES = 10;

function parsePositiveInt(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function sha256Hex(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');
}

function loadJson(filePath, fallback) {
  if (!filePath || !existsSync(filePath)) return fallback;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function saveJsonAtomic(filePath, doc) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(doc, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });
  renameSync(tmpPath, filePath);
}

export function resolveDefaultPaths(env = process.env) {
  const home = env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
  return {
    home,
    secretsPath: join(home, 'state', 'hermes-webhook-secrets.json'),
    statePath: join(home, 'state', 'hermes-alert-dispatched.json'),
    fusePath: env.MDN_ALERT_FUSE_PATH || join(home, 'state', 'hermes-alerts-fused.json'),
    tokensPath: join(home, 'tokens.json'),
  };
}

export function readFuseState(fusePath, nowMs = Date.now()) {
  if (!fusePath || !existsSync(fusePath)) {
    return { fused: false, reason: null, fusePath: fusePath ?? null, doc: null };
  }
  let doc;
  try {
    doc = JSON.parse(readFileSync(fusePath, 'utf8'));
  } catch {
    // Fail-closed: an unreadable/corrupt fuse file MUST halt dispatches
    return {
      fused: true,
      reason: 'fuse_file_unreadable_fail_closed',
      fusePath,
      triggeredAt: null,
      triggeredBy: null,
      expiresAt: null,
      doc: null,
    };
  }
  if (!doc || typeof doc !== 'object') {
    return {
      fused: true,
      reason: 'fuse_file_invalid_fail_closed',
      fusePath,
      triggeredAt: null,
      triggeredBy: null,
      expiresAt: null,
      doc: null,
    };
  }
  if (doc.fused !== true) {
    return { fused: false, reason: null, fusePath, doc };
  }
  if (doc.expiresAt !== undefined && doc.expiresAt !== null && String(doc.expiresAt).trim() !== '') {
    const expMs = Date.parse(String(doc.expiresAt));
    if (!Number.isFinite(expMs)) {
      return {
        fused: true,
        reason: 'fuse_invalid_expiresAt_fail_closed',
        fusePath,
        triggeredAt: doc.triggeredAt ?? null,
        triggeredBy: doc.triggeredBy ?? null,
        expiresAt: String(doc.expiresAt),
        doc,
      };
    }
    if (expMs <= nowMs) {
      return { fused: false, reason: 'expired', fusePath, doc };
    }
  }
  return {
    fused: true,
    reason: String(doc.reason || 'fused'),
    fusePath,
    triggeredAt: doc.triggeredAt ?? null,
    triggeredBy: doc.triggeredBy ?? null,
    expiresAt: doc.expiresAt ?? null,
    doc,
  };
}

export function parseAllowedRules(raw) {
  if (raw instanceof Set) return new Set([...raw].map(s => String(s).trim()).filter(Boolean));
  if (Array.isArray(raw)) return new Set(raw.map(s => String(s).trim()).filter(Boolean));
  return new Set(
    String(raw ?? '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean),
  );
}

function extractNotificationRuleInfo(n) {
  const names = [];
  let primary = null;
  if (typeof n?.rule === 'string' && n.rule.trim()) {
    primary = n.rule.trim();
    names.push(primary);
  } else if (n?.rule && typeof n.rule === 'object') {
    if (typeof n.rule.name === 'string' && n.rule.name.trim()) {
      names.push(n.rule.name.trim());
      if (!primary) primary = n.rule.name.trim();
    }
    if (typeof n.rule.id === 'string' && n.rule.id.trim()) {
      names.push(n.rule.id.trim());
      if (!primary) primary = n.rule.id.trim();
    }
  }
  if (typeof n?.ruleName === 'string' && n.ruleName.trim()) {
    names.push(n.ruleName.trim());
    if (!primary) primary = n.ruleName.trim();
  }
  if (typeof n?.ruleId === 'string' && n.ruleId.trim()) {
    names.push(n.ruleId.trim());
    if (!primary) primary = n.ruleId.trim();
  }
  return { primary, names: [...new Set(names)] };
}

export function evaluateAlertEligibility(
  item,
  { allowedEventTypes = DEFAULT_ALLOWED_EVENT_TYPES, allowedRules = new Set() } = {},
) {
  const eventType = String(item?.event_type || '');
  if (allowedEventTypes.has(eventType)) {
    return { eligible: true, reason: 'allowed_event_type' };
  }
  if (eventType === 'machinery_notification') {
    const ruleSet = allowedRules instanceof Set ? allowedRules : parseAllowedRules(allowedRules);
    const candidates = new Set();
    if (Array.isArray(item?.ruleNames)) {
      for (const r of item.ruleNames) {
        const clean = String(r ?? '').trim();
        if (clean) candidates.add(clean);
      }
    }
    for (const r of [item?.rule, item?.ruleName, item?.ruleId]) {
      if (typeof r === 'string' && r.trim()) candidates.add(r.trim());
    }
    if (ruleSet.size > 0 && [...candidates].some(r => ruleSet.has(r))) {
      return { eligible: true, reason: 'allowed_machinery_rule' };
    }
    return { eligible: false, reason: 'suppressed_routine_machinery' };
  }
  return { eligible: false, reason: 'suppressed_event_type' };
}

export function buildCooldownKeys(item) {
  const eventType = String(item?.event_type || 'unknown');
  const rule = String(item?.rule || '-').trim() || '-';
  const objectType = String(item?.objectType || 'Unknown');
  const objectId = String(item?.objectId || '-');
  const summaryHash = sha256Hex(String(item?.summary || '')).slice(0, 16);
  const keys = [
    String(item?.key || ''),
    `obj:${eventType}:${rule}:${objectType}:${objectId}`,
    `sum:${eventType}:${rule}:${summaryHash}`,
  ].filter(Boolean);
  return [...new Set(keys)];
}

export function checkAlertCooldown(item, state, nowMs, cooldownMs = DEFAULT_COOLDOWN_MS) {
  const keys = buildCooldownKeys(item);
  for (const ck of keys) {
    const cdEntry = state?.cooldowns?.[ck];
    if (cdEntry && typeof cdEntry === 'object') {
      const ts = typeof cdEntry.lastSentMs === 'number'
        ? cdEntry.lastSentMs
        : Date.parse(cdEntry.lastSentAt || cdEntry.dispatchedAt || cdEntry.seededAt || '');
      if (Number.isFinite(ts) && nowMs - ts < cooldownMs) {
        return { inCooldown: true, matchedKey: ck, lastSentMs: ts, remainingMs: cooldownMs - (nowMs - ts), keys };
      }
    }
    const dispEntry = state?.dispatched?.[ck];
    if (dispEntry && typeof dispEntry === 'object') {
      const ts = Date.parse(dispEntry.dispatchedAt || dispEntry.seededAt || '');
      if (Number.isFinite(ts) && nowMs - ts < cooldownMs) {
        return { inCooldown: true, matchedKey: ck, lastSentMs: ts, remainingMs: cooldownMs - (nowMs - ts), keys };
      }
    }
  }
  return { inCooldown: false, matchedKey: null, lastSentMs: null, remainingMs: 0, keys };
}

export function pruneAlertState(state, nowMs, retentionMs = STATE_RETENTION_MS) {
  const cutoffMs = nowMs - retentionMs;
  const cutoffDay = new Date(cutoffMs).toISOString().slice(0, 10);

  const dispatched = {};
  for (const [k, v] of Object.entries(state?.dispatched ?? {})) {
    if (!v || typeof v !== 'object') continue;
    const ts = Date.parse(v.dispatchedAt || v.seededAt || '');
    if (Number.isFinite(ts) && ts >= cutoffMs) {
      dispatched[k] = v;
    }
  }

  const cooldowns = {};
  for (const [k, v] of Object.entries(state?.cooldowns ?? {})) {
    if (!v || typeof v !== 'object') continue;
    const ts = typeof v.lastSentMs === 'number'
      ? v.lastSentMs
      : Date.parse(v.lastSentAt || v.dispatchedAt || v.seededAt || '');
    if (Number.isFinite(ts) && ts >= cutoffMs) {
      cooldowns[k] = v;
    }
  }

  const dailyCounts = {};
  for (const [day, count] of Object.entries(state?.dailyCounts ?? {})) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day >= cutoffDay && typeof count === 'number' && Number.isFinite(count)) {
      dailyCounts[day] = count;
    }
  }

  return {
    dispatched,
    cooldowns,
    dailyCounts,
  };
}

export function buildFeishuIdempotencyKey(prefix, seed) {
  const cleanPrefix = String(prefix || 'mdn-alert').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 14) || 'mdn';
  const digest = sha256Hex(seed).slice(0, 32);
  return `${cleanPrefix}-${digest}`.slice(0, 50);
}

export function formatDirectFeishuAlertText(item) {
  const sev = String(item?.severity || 'high').toUpperCase();
  const lines = [
    `[MDN告警/${sev}] ${item?.event_type || 'alert'} (${item?.ontology || 'MDNCompany'})`,
    `对象: ${item?.objectType || 'Unknown'}:${item?.objectId || '-'}${item?.rule ? ` | 规则: ${item.rule}` : ''}`,
    `摘要: ${String(item?.summary || '').slice(0, 260)}`,
  ];
  if (item?.detail) {
    lines.push(`详情: ${String(item.detail).slice(0, 320)}`);
  }
  return lines.join('\n');
}

export function resolveFeishuAlertUserId(explicitUserId, env = process.env) {
  for (const candidate of [explicitUserId, env?.MDN_ALERT_FEISHU_USER_ID, env?.MDN_SELF_FEISHU_USER_ID]) {
    const trimmed = String(candidate ?? '').trim();
    if (trimmed) return trimmed;
  }
  return '';
}

export async function sendDirectFeishuAlert({
  userId,
  text,
  idempotencyKey,
  env = process.env,
}) {
  const targetUserId = resolveFeishuAlertUserId(userId, env);
  if (!targetUserId) {
    throw new Error(MISSING_FEISHU_USER_ID_ERROR);
  }
  const safeKey = String(idempotencyKey || buildFeishuIdempotencyKey('mdn-alert', text))
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 50);
  const { stdout } = await execFileAsync(
    'lark-cli',
    [
      'im', '+messages-send',
      '--as', 'bot',
      '--user-id', targetUserId,
      '--msg-type', 'text',
      '--content', JSON.stringify({ text: String(text ?? '') }),
      '--idempotency-key', safeKey,
      '--format', 'json',
    ],
    { timeout: 20_000, env },
  );
  let parsed = null;
  try {
    parsed = stdout ? JSON.parse(stdout) : null;
  } catch {
    parsed = { raw: String(stdout).slice(0, 300) };
  }
  if (parsed && parsed.ok === false) {
    throw new Error(`lark-cli direct Feishu alert failed: ${String(parsed.error || parsed.msg || stdout).slice(0, 220)}`);
  }
  return {
    deliveryId: safeKey,
    messageId: parsed?.data?.message_id ?? null,
    status: 200,
    response: parsed,
  };
}

export async function postSignedHermesWebhook({
  routeName = 'mdn-foundry-alerts',
  payload,
  deliveryId,
  secretsPath = resolveDefaultPaths().secretsPath,
  fetchImpl = globalThis.fetch,
  nowMs = Date.now(),
}) {
  const secrets = loadJson(secretsPath, null);
  const route = secrets?.routes?.[routeName];
  if (!route?.url || !route?.secret) {
    throw new Error(`Hermes webhook route '${routeName}' secret not configured in ${secretsPath}`);
  }
  const body = JSON.stringify(payload);
  const ts = String(Math.floor(nowMs / 1000));
  const sig = createHmac('sha256', route.secret).update(`${ts}.${body}`, 'utf8').digest('hex');
  const reqId = deliveryId || `${routeName}-${nowMs}`;
  const res = await fetchImpl(route.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Webhook-Timestamp': ts,
      'X-Webhook-Signature-V2': sig,
      'X-Request-ID': reqId,
      'X-Webhook-Event': String(payload?.event_type || 'machinery_alert'),
    },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { raw: text.slice(0, 300) };
  }
  if (!res.ok) {
    throw new Error(`Hermes webhook HTTP ${res.status}: ${text.slice(0, 240)}`);
  }
  return { status: res.status, deliveryId: reqId, response: parsed };
}

function loadCompanyOperatorToken(tokensPath, env = process.env) {
  const direct = (env.FOUNDRY_DEV_TOKEN || env.MDN_COMPANY_OPERATOR_TOKEN || '').trim();
  if (direct) return direct;
  const tokensDoc = loadJson(tokensPath, null);
  return typeof tokensDoc?.tokens?.operator?.token === 'string' ? tokensDoc.tokens.operator.token : '';
}

async function fetchPaginatedUnreadNotifications({ companyGw, opToken, fetchImpl }) {
  const collected = [];
  let cursor;
  for (let page = 0; page < MAX_NOTIFICATION_PAGES; page += 1) {
    const res = await fetchImpl(`${companyGw}/ontology/services/process_notifications`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(opToken ? { Authorization: `Bearer ${opToken}` } : {}),
      },
      body: JSON.stringify(cursor ? { unread: true, limit: 50, cursor } : { unread: true, limit: 50 }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) break;
    const data = await res.json();
    const items = Array.isArray(data?.items) ? data.items : [];
    collected.push(...items);
    const next = data?.nextCursor ?? data?.cursor;
    if (!next || next === cursor || items.length === 0) break;
    cursor = next;
  }
  return collected;
}

export async function collectAlertCandidates({
  companyGw = (process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780').replace(/\/+$/, ''),
  personalGw = (process.env.MDN_PERSONAL_URL || 'http://127.0.0.1:4781').replace(/\/+$/, ''),
  opToken = '',
  checkPersonal = false,
  fetchImpl = globalThis.fetch,
  nowMs = Date.now(),
} = {}) {
  const alerts = [];
  const seenMachineryNotificationIds = [];
  const seenNotifIdSet = new Set();
  const hourBucket = new Date(nowMs).toISOString().slice(0, 13);

  // 1. Check MDNCompany dashboard (Machinery notifications + failed ExternalDispatches)
  try {
    const res = await fetchImpl(`${companyGw}/api/crm/dashboard`, {
      headers: opToken ? { Authorization: `Bearer ${opToken}` } : {},
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      alerts.push({
        key: `health:company:${hourBucket}`,
        event_type: 'gateway_unhealthy',
        severity: 'high',
        ontology: 'MDNCompany',
        notificationId: `health-company-${nowMs}`,
        objectType: 'Gateway',
        objectId: 'mdn-company-4780',
        summary: `MDNCompany 网关异常（HTTP ${res.status}）`,
        detail: `/api/crm/dashboard 返回 HTTP ${res.status}`,
      });
    } else {
      const dash = await res.json();
      const dashNotifs = Array.isArray(dash?.machinery?.notifications) ? dash.machinery.notifications : [];
      let pagedNotifs = [];
      try {
        pagedNotifs = await fetchPaginatedUnreadNotifications({ companyGw, opToken, fetchImpl });
      } catch {
        // Fallback to dashboard notifications only if process_notifications service call fails
      }

      const unreadById = new Map();
      for (const n of [...dashNotifs, ...pagedNotifs]) {
        if (!n || typeof n !== 'object' || n.readAt) continue;
        const nid = String(n.id ?? '').trim();
        if (!nid || unreadById.has(nid)) continue;
        unreadById.set(nid, n);
      }

      for (const [nid, n] of unreadById.entries()) {
        if (!seenNotifIdSet.has(nid)) {
          seenNotifIdSet.add(nid);
          seenMachineryNotificationIds.push(nid);
        }
        const ruleInfo = extractNotificationRuleInfo(n);
        alerts.push({
          key: `machinery:${nid}`,
          event_type: 'machinery_notification',
          severity: 'medium',
          ontology: 'MDNCompany',
          notificationId: nid,
          rule: ruleInfo.primary,
          ruleNames: ruleInfo.names,
          objectType: String(n.object?.type || 'Unknown'),
          objectId: String(n.object?.id || '-'),
          summary: String(n.message || `Machinery 规则触发 (${n.process?.type || ''} -> ${n.process?.to || ''})`).slice(0, 220),
          detail: JSON.stringify({
            rule: n.rule,
            process: n.process,
            sequence: n.sequence,
            dueAt: n.dueAt,
            deliveredAt: n.deliveredAt,
          }),
        });
      }

      const failedDispatches = (dash?.pendingDispatches ?? []).filter(d => d && d.status === 'failed');
      for (const d of failedDispatches) {
        alerts.push({
          key: `dispatch-failed:${d.id}:rev${d.revision}`,
          event_type: 'external_dispatch_failed',
          severity: 'high',
          ontology: 'MDNCompany',
          notificationId: `disp-${d.id}-r${d.revision}`,
          objectType: 'ExternalDispatch',
          objectId: String(d.id),
          summary: `外部发送执行失败：${d.targetSummary || d.id}`,
          detail: JSON.stringify({
            connector: d.connector,
            operation: d.operation,
            receipt: d.dispatchReceipt,
          }),
        });
      }
    }
  } catch (err) {
    alerts.push({
      key: `health:company-unreachable:${hourBucket}`,
      event_type: 'gateway_unreachable',
      severity: 'high',
      ontology: 'MDNCompany',
      notificationId: `health-company-down-${nowMs}`,
      objectType: 'Gateway',
      objectId: 'mdn-company-4780',
      summary: 'MDNCompany 本地网关不可达',
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 2. Optional PersonalLife gateway health check (opt-in only via MDN_ALERT_CHECK_PERSONAL=1)
  if (checkPersonal) {
    try {
      const r2 = await fetchImpl(`${personalGw}/health`, { signal: AbortSignal.timeout(8_000) });
      if (!r2.ok) {
        alerts.push({
          key: `health:personal:${hourBucket}`,
          event_type: 'gateway_unhealthy',
          severity: 'high',
          ontology: 'PersonalLife',
          notificationId: `health-personal-${nowMs}`,
          objectType: 'Gateway',
          objectId: 'mdn-personal-4781',
          summary: `PersonalLife 网关异常（HTTP ${r2.status}）`,
          detail: `${personalGw}/health 返回 HTTP ${r2.status}`,
        });
      }
    } catch (err) {
      alerts.push({
        key: `health:personal-unreachable:${hourBucket}`,
        event_type: 'gateway_unreachable',
        severity: 'high',
        ontology: 'PersonalLife',
        notificationId: `health-personal-down-${nowMs}`,
        objectType: 'Gateway',
        objectId: 'mdn-personal-4781',
        summary: 'PersonalLife 本地网关不可达',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { alerts, seenMachineryNotificationIds };
}

export async function runDispatch(options = {}) {
  const env = options.env ?? process.env;
  const defaultPaths = resolveDefaultPaths(env);
  const paths = {
    ...defaultPaths,
    ...(options.paths ?? {}),
  };
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const todayKey = nowIso.slice(0, 10);

  const apply = Boolean(options.apply);
  const seedOnly = Boolean(options.seedOnly);
  const rawMode = String(options.deliveryMode ?? env.MDN_ALERT_DELIVERY_MODE ?? DEFAULT_DELIVERY_MODE).trim().toLowerCase();
  const deliveryMode = rawMode === 'hermes_webhook' ? 'hermes_webhook' : 'direct_feishu';
  const feishuUserId = resolveFeishuAlertUserId(options.feishuUserId, env);
  const allowedRules = parseAllowedRules(options.allowedRules ?? env.MDN_ALERT_ALLOWED_RULES ?? '');
  const checkPersonal = options.checkPersonal !== undefined
    ? Boolean(options.checkPersonal)
    : (env.MDN_ALERT_CHECK_PERSONAL === '1' || String(env.MDN_ALERT_CHECK_PERSONAL || '').toLowerCase() === 'true');
  const cooldownMs = parsePositiveInt(options.cooldownMs ?? env.MDN_ALERT_COOLDOWN_MS, DEFAULT_COOLDOWN_MS);
  const maxPerDay = parsePositiveInt(options.maxPerDay ?? env.MDN_ALERT_MAX_PER_DAY, DEFAULT_MAX_PER_DAY);
  const maxPerRun = parsePositiveInt(options.maxPerRun, MAX_ALERTS_PER_RUN);
  const companyGw = (options.companyGw || env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780').replace(/\/+$/, '');
  const personalGw = (options.personalGw || env.MDN_PERSONAL_URL || 'http://127.0.0.1:4781').replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const sendDirectFeishu = options.sendDirectFeishu ?? sendDirectFeishuAlert;
  const postWebhook = options.postWebhook ?? postSignedHermesWebhook;

  // 1. Fail-closed fuse check
  const fuse = readFuseState(paths.fusePath, nowMs);
  if (fuse.fused) {
    return {
      status: 'fused',
      fused: true,
      reason: fuse.reason,
      fusePath: fuse.fusePath,
      triggeredAt: fuse.triggeredAt ?? null,
      triggeredBy: fuse.triggeredBy ?? null,
      expiresAt: fuse.expiresAt ?? null,
      mode: seedOnly ? 'seed-existing' : (apply ? 'apply' : 'dry-run'),
      deliveryMode,
      candidateCount: 0,
      eligibleCount: 0,
      sent: [],
      seeded: [],
      suppressed: [],
      markedRead: [],
      retainedUnread: [],
      markReadErrors: [],
      dailyCapReached: false,
      errors: [],
    };
  }

  // 2. Load & prune persisted state (at least 14 days, or cooldownMs if longer)
  const rawState = loadJson(paths.statePath, { dispatched: {}, cooldowns: {}, dailyCounts: {} });
  const retentionMs = Math.max(STATE_RETENTION_MS, cooldownMs);
  const state = pruneAlertState(rawState, nowMs, retentionMs);
  // Separate working copy for dry-run so we never mutate persisted state during dry-run
  const workingState = {
    dispatched: { ...state.dispatched },
    cooldowns: { ...state.cooldowns },
    dailyCounts: { ...state.dailyCounts },
  };

  // 3. Collect candidates
  const opToken = options.opToken !== undefined ? options.opToken : loadCompanyOperatorToken(paths.tokensPath, env);
  const { alerts: candidates, seenMachineryNotificationIds } = await collectAlertCandidates({
    companyGw,
    personalGw,
    opToken,
    checkPersonal,
    fetchImpl,
    nowMs,
  });

  const sent = [];
  const seeded = [];
  const suppressed = [];
  const errors = [];
  const retainUnreadNotificationIds = new Set();
  let eligibleCount = 0;
  let sentToday = Number(workingState.dailyCounts[todayKey] || 0);
  let sentInRun = 0;
  let dailyCapHit = false;

  for (const item of candidates) {
    const eligibility = evaluateAlertEligibility(item, { allowedRules });
    if (!eligibility.eligible) {
      suppressed.push({
        key: item.key,
        event_type: item.event_type,
        ...(item.rule ? { rule: item.rule } : {}),
        reason: eligibility.reason,
      });
      continue;
    }

    eligibleCount += 1;
    const cooldownCheck = checkAlertCooldown(item, workingState, nowMs, cooldownMs);
    if (cooldownCheck.inCooldown) {
      suppressed.push({
        key: item.key,
        event_type: item.event_type,
        ...(item.rule ? { rule: item.rule } : {}),
        reason: 'cooldown',
        matchedKey: cooldownCheck.matchedKey,
      });
      continue;
    }

    if (seedOnly) {
      state.dispatched[item.key] = { seededAt: nowIso, summary: item.summary };
      workingState.dispatched[item.key] = state.dispatched[item.key];
      for (const ck of cooldownCheck.keys) {
        const entry = { lastSentAt: nowIso, lastSentMs: nowMs, event_type: item.event_type, key: item.key, seeded: true };
        state.cooldowns[ck] = entry;
        workingState.cooldowns[ck] = entry;
      }
      seeded.push(item.key);
      continue;
    }

    if (sentToday >= maxPerDay) {
      dailyCapHit = true;
      suppressed.push({
        key: item.key,
        event_type: item.event_type,
        ...(item.rule ? { rule: item.rule } : {}),
        reason: 'daily_cap',
        dailyCapReached: true,
      });
      continue;
    }

    if (sentInRun >= maxPerRun) {
      if (item.event_type === 'machinery_notification' && item.notificationId) {
        retainUnreadNotificationIds.add(String(item.notificationId));
      }
      suppressed.push({
        key: item.key,
        event_type: item.event_type,
        ...(item.rule ? { rule: item.rule } : {}),
        reason: 'run_cap',
      });
      continue;
    }

    if (!apply) {
      sent.push({
        key: item.key,
        mode: 'dry-run',
        deliveryMode,
        event_type: item.event_type,
        summary: item.summary,
      });
      for (const ck of cooldownCheck.keys) {
        workingState.cooldowns[ck] = { lastSentAt: nowIso, lastSentMs: nowMs, event_type: item.event_type, key: item.key };
      }
      sentToday += 1;
      sentInRun += 1;
      continue;
    }

    try {
      let result;
      if (deliveryMode === 'hermes_webhook') {
        result = await postWebhook({
          routeName: 'mdn-foundry-alerts',
          deliveryId: `mdn-${item.key.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64)}`,
          payload: item,
          secretsPath: paths.secretsPath,
          fetchImpl,
          nowMs,
        });
      } else {
        if (!feishuUserId) {
          throw new Error(MISSING_FEISHU_USER_ID_ERROR);
        }
        const text = formatDirectFeishuAlertText(item);
        const cooldownBucket = Math.floor(nowMs / Math.max(60_000, cooldownMs));
        const idempotencyKey = buildFeishuIdempotencyKey('mdn-alert', `${item.key}|${todayKey}|b${cooldownBucket}`);
        result = await sendDirectFeishu({
          userId: feishuUserId,
          text,
          idempotencyKey,
          item,
          env,
        });
      }

      const dispRecord = {
        dispatchedAt: nowIso,
        deliveryMode,
        deliveryId: result?.deliveryId ?? null,
        httpStatus: result?.status ?? 200,
        summary: item.summary,
      };
      state.dispatched[item.key] = dispRecord;
      workingState.dispatched[item.key] = dispRecord;
      for (const ck of cooldownCheck.keys) {
        const cdRecord = { lastSentAt: nowIso, lastSentMs: nowMs, event_type: item.event_type, key: item.key };
        state.cooldowns[ck] = cdRecord;
        workingState.cooldowns[ck] = cdRecord;
      }
      sentToday += 1;
      sentInRun += 1;
      state.dailyCounts[todayKey] = sentToday;
      workingState.dailyCounts[todayKey] = sentToday;
      sent.push({
        key: item.key,
        mode: 'sent',
        deliveryMode,
        status: result?.status ?? 200,
        deliveryId: result?.deliveryId ?? null,
      });
    } catch (err) {
      if (item.event_type === 'machinery_notification' && item.notificationId) {
        retainUnreadNotificationIds.add(String(item.notificationId));
      }
      errors.push({
        key: item.key,
        deliveryMode,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // 4. In --apply / --seed-existing mode, best-effort mark seen unread machinery_notification
  //    items as read EXCEPT allowlisted notifications that failed delivery or were deferred by run_cap
  //    so undelivered critical alerts remain unread and retry on the next cycle.
  const markedRead = [];
  const markReadErrors = [];
  const retainedUnread = seenMachineryNotificationIds.filter(id => retainUnreadNotificationIds.has(id));
  if ((apply || seedOnly) && seenMachineryNotificationIds.length > 0) {
    for (const notifId of seenMachineryNotificationIds) {
      if (retainUnreadNotificationIds.has(notifId)) continue;
      try {
        const r = await fetchImpl(`${companyGw}/ontology/services/read_process_notification`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(opToken ? { Authorization: `Bearer ${opToken}` } : {}),
          },
          body: JSON.stringify({ id: notifId }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!r.ok) {
          const bodyTxt = await r.text().catch(() => '');
          throw new Error(`HTTP ${r.status}: ${bodyTxt.slice(0, 120)}`);
        }
        markedRead.push(notifId);
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        markReadErrors.push({ id: notifId, error });
        console.error(JSON.stringify({ event: 'mark_notification_read_error', notificationId: notifId, error }));
      }
    }
  }

  // 5. Persist state atomically
  if (apply || seedOnly) {
    saveJsonAtomic(paths.statePath, {
      ...state,
      updatedAt: nowIso,
    });
  }

  const dailyCapReached = dailyCapHit || sentToday >= maxPerDay;
  return {
    status: errors.length ? 'partial' : 'ok',
    fused: false,
    mode: seedOnly ? 'seed-existing' : (apply ? 'apply' : 'dry-run'),
    deliveryMode,
    candidateCount: candidates.length,
    eligibleCount,
    dailyCountToday: apply ? sentToday : Number(state.dailyCounts[todayKey] || 0),
    maxPerDay,
    dailyCapReached,
    sent,
    seeded,
    suppressed,
    markedRead,
    retainedUnread,
    markReadErrors,
    errors,
  };
}

async function main() {
  const apply = process.argv.includes('--apply');
  const seedOnly = process.argv.includes('--seed-existing');
  const report = await runDispatch({ apply, seedOnly });
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch(err => {
    console.error(JSON.stringify({ status: 'error', message: err instanceof Error ? err.message : String(err) }, null, 2));
    process.exitCode = 1;
  });
}
