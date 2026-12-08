#!/usr/bin/env node
/**
 * MDN Foundry Machinery / Anomaly -> Hermes PA Webhook Alert Dispatcher
 *
 * Bridges unread Foundry Machinery notifications, failed ExternalDispatches,
 * and ontology health anomalies directly into Hermes Gateway's loopback webhook
 * (`POST http://127.0.0.1:8644/webhooks/mdn-foundry-alerts`) using HMAC-V2
 * (`X-Webhook-Timestamp` + `X-Webhook-Signature-V2`).
 *
 * Idempotent & burst-capped: tracks dispatched event keys in
 * `~/.mdn-company/state/hermes-alert-dispatched.json`.
 *
 * Usage:
 *   node dispatch-machinery-to-hermes.mjs --dry-run
 *   node dispatch-machinery-to-hermes.mjs --apply
 */
import { createHmac } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const HOME = process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
const COMPANY_GW = (process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780').replace(/\/+$/, '');
const PERSONAL_GW = (process.env.MDN_PERSONAL_URL || 'http://127.0.0.1:4781').replace(/\/+$/, '');
const SECRETS_PATH = join(HOME, 'state', 'hermes-webhook-secrets.json');
const STATE_PATH = join(HOME, 'state', 'hermes-alert-dispatched.json');
const MAX_ALERTS_PER_RUN = 3;

function loadJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; }
}

function saveState(st) {
  mkdirSync(dirname(STATE_PATH), { recursive: true });
  writeFileSync(STATE_PATH, JSON.stringify({ ...st, updatedAt: new Date().toISOString() }, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });
}

export async function postSignedHermesWebhook({ routeName = 'mdn-foundry-alerts', payload, deliveryId }) {
  const secrets = loadJson(SECRETS_PATH, null);
  const route = secrets?.routes?.[routeName];
  if (!route?.url || !route?.secret) {
    throw new Error(`Hermes webhook route '${routeName}' secret not configured in ${SECRETS_PATH}`);
  }
  const body = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac('sha256', route.secret).update(`${ts}.${body}`, 'utf8').digest('hex');
  const reqId = deliveryId || `${routeName}-${Date.now()}`;
  const res = await fetch(route.url, {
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
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { raw: text.slice(0, 300) }; }
  if (!res.ok) {
    throw new Error(`Hermes webhook HTTP ${res.status}: ${text.slice(0, 240)}`);
  }
  return { status: res.status, deliveryId: reqId, response: parsed };
}

function loadCompanyOperatorToken() {
  const direct = (process.env.FOUNDRY_DEV_TOKEN || process.env.MDN_COMPANY_OPERATOR_TOKEN || '').trim();
  if (direct) return direct;
  const tokensDoc = loadJson(join(HOME, 'tokens.json'), null);
  return typeof tokensDoc?.tokens?.operator?.token === 'string' ? tokensDoc.tokens.operator.token : '';
}

async function collectAlertCandidates() {
  const alerts = [];
  const opToken = loadCompanyOperatorToken();

  // 1. Check MDNCompany dashboard (Machinery notifications + failed ExternalDispatches)
  try {
    const res = await fetch(`${COMPANY_GW}/api/crm/dashboard`, {
      headers: opToken ? { Authorization: `Bearer ${opToken}` } : {},
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      alerts.push({
        key: `health:company:${new Date().toISOString().slice(0, 13)}`,
        event_type: 'gateway_unhealthy',
        severity: 'high',
        ontology: 'MDNCompany',
        notificationId: `health-company-${Date.now()}`,
        objectType: 'Gateway',
        objectId: 'mdn-company-4780',
        summary: `MDNCompany 网关异常（HTTP ${res.status}）`,
        detail: `/api/crm/dashboard 返回 HTTP ${res.status}`,
      });
    } else {
      const dash = await res.json();
      const notifs = dash.machinery?.notifications ?? [];
      for (const n of notifs) {
        if (n.readAt) continue;
        alerts.push({
          key: `machinery:${n.id}`,
          event_type: 'machinery_notification',
          severity: 'medium',
          ontology: 'MDNCompany',
          notificationId: String(n.id),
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

      const failedDispatches = (dash.pendingDispatches ?? []).filter(d => d.status === 'failed');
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
      key: `health:company-unreachable:${new Date().toISOString().slice(0, 13)}`,
      event_type: 'gateway_unreachable',
      severity: 'high',
      ontology: 'MDNCompany',
      notificationId: `health-company-down-${Date.now()}`,
      objectType: 'Gateway',
      objectId: 'mdn-company-4780',
      summary: 'MDNCompany 本地网关不可达',
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 2. Check PersonalLife gateway health
  try {
    const r2 = await fetch(`${PERSONAL_GW}/health`, { signal: AbortSignal.timeout(8_000) });
    if (!r2.ok) {
      alerts.push({
        key: `health:personal:${new Date().toISOString().slice(0, 13)}`,
        event_type: 'gateway_unhealthy',
        severity: 'high',
        ontology: 'PersonalLife',
        notificationId: `health-personal-${Date.now()}`,
        objectType: 'Gateway',
        objectId: 'mdn-personal-4781',
        summary: `PersonalLife 网关异常（HTTP ${r2.status}）`,
        detail: `${PERSONAL_GW}/health 返回 HTTP ${r2.status}`,
      });
    }
  } catch (err) {
    alerts.push({
      key: `health:personal-unreachable:${new Date().toISOString().slice(0, 13)}`,
      event_type: 'gateway_unreachable',
      severity: 'high',
      ontology: 'PersonalLife',
      notificationId: `health-personal-down-${Date.now()}`,
      objectType: 'Gateway',
      objectId: 'mdn-personal-4781',
      summary: 'PersonalLife 本地网关不可达',
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  return alerts;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const seedOnly = process.argv.includes('--seed-existing');
  const state = loadJson(STATE_PATH, { dispatched: {} });
  if (!state.dispatched || typeof state.dispatched !== 'object') state.dispatched = {};

  const candidates = await collectAlertCandidates();
  const pending = candidates.filter(a => !state.dispatched[a.key]);
  const batch = pending.slice(0, MAX_ALERTS_PER_RUN);

  const sent = [];
  const seeded = [];
  const errors = [];

  for (const item of batch) {
    if (seedOnly) {
      state.dispatched[item.key] = { seededAt: new Date().toISOString(), summary: item.summary };
      seeded.push(item.key);
      continue;
    }
    if (!apply) {
      sent.push({ key: item.key, mode: 'dry-run', event_type: item.event_type, summary: item.summary });
      continue;
    }
    try {
      const result = await postSignedHermesWebhook({
        routeName: 'mdn-foundry-alerts',
        deliveryId: `mdn-${item.key.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64)}`,
        payload: item,
      });
      state.dispatched[item.key] = {
        dispatchedAt: new Date().toISOString(),
        deliveryId: result.deliveryId,
        httpStatus: result.status,
        summary: item.summary,
      };
      sent.push({ key: item.key, mode: 'sent', status: result.status, deliveryId: result.deliveryId });
    } catch (err) {
      errors.push({ key: item.key, error: err instanceof Error ? err.message : String(err) });
    }
  }

  if (apply || seedOnly) saveState(state);
  console.log(JSON.stringify({
    status: errors.length ? 'partial' : 'ok',
    mode: seedOnly ? 'seed-existing' : (apply ? 'apply' : 'dry-run'),
    candidateCount: candidates.length,
    pendingCount: pending.length,
    sent,
    seeded,
    errors,
  }, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(err => {
    console.error(JSON.stringify({ status: 'error', message: err instanceof Error ? err.message : String(err) }, null, 2));
    process.exitCode = 1;
  });
}
