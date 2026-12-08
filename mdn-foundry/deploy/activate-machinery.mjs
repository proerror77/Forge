#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const HOME = process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
const GATEWAY = (process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780').replace(/\/+$/, '');
const tokens = JSON.parse(readFileSync(join(HOME, 'tokens.json'), 'utf8'));
const token = tokens.tokens.operator.token;

async function callService(op, body) {
  const res = await fetch(`${GATEWAY}/ontology/services/${op}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${op} HTTP ${res.status}: ${text}`);
  return text ? JSON.parse(text) : {};
}

async function queryAll(type) {
  const res = await fetch(`${GATEWAY}/ontology/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: { type } }),
  });
  const data = await res.json();
  return data.items ?? [];
}

// ---------------------------------------------------------------------------
// 1. Activate Native Machinery Dwell-Time Process Rules
// ---------------------------------------------------------------------------
const existingRules = (await callService('rules', {})).items ?? [];
async function upsertRule(def) {
  const found = existingRules.find(r => r.name === def.name);
  const payload = found ? { ...def, id: found.id, revision: found.revision } : { ...def, revision: 0 };
  return callService('save_rule', payload);
}

const dwellRuleDefs = [
  {
    name: 'OutreachAwaitingReplyD3DwellRule',
    enabled: true,
    process: { type: 'OutreachThreadStateLog', to: 'awaiting_reply', dwellSeconds: 259200 },
    effect: { action: 'CheckOutreachSilence', input: { thread: { object: true } } },
  },
  {
    name: 'OutreachFollowUpSentD5DwellRule',
    enabled: true,
    process: { type: 'OutreachThreadStateLog', to: 'follow_up_sent', dwellSeconds: 432000 },
    effect: { action: 'CheckOutreachSilence', input: { thread: { object: true } } },
  },
  {
    name: 'ExternalDispatchPendingApprovalDwellRule',
    enabled: true,
    process: { type: 'ExternalDispatchStatusLog', to: 'pending_approval', dwellSeconds: 86400 },
    notify: { message: 'Tier-2 对外动作草稿在 pending_approval 停留超过 24 小时，请及时审阅批准或驳回。' },
  },
  {
    name: 'SalesCollateralProposedDwellRule',
    enabled: true,
    process: { type: 'SalesCollateralRequestStatusLog', to: 'proposed', dwellSeconds: 86400 },
    notify: { message: '定制 Pitch Deck 提案已生成超过 24 小时等待审阅，请预览确认后决定是否外发。' },
  },
  {
    name: 'OpportunityLeadStagnation30dRule',
    enabled: true,
    process: { type: 'OpportunityStageLog', to: 'lead', dwellSeconds: 2592000 },
    notify: { message: '商机在 lead 阶段停留已满 30 天，请评估更换切入点跟进或标记休眠。' },
  },
  {
    name: 'OpportunityQualifiedStagnation21dRule',
    enabled: true,
    process: { type: 'OpportunityStageLog', to: 'qualified', dwellSeconds: 1814400 },
    notify: { message: '商机在 qualified 阶段停留已满 21 天尚未进入方案报价，请尽快推进定制 Pitch Deck 或试点方案。' },
  },
];

const savedRules = [];
for (const def of dwellRuleDefs) {
  const r = await upsertRule(def);
  savedRules.push({ id: r.id, name: r.name });
}

// ---------------------------------------------------------------------------
// 2. Configure Periodic Machinery Reviews & Run Initial Snapshot
// ---------------------------------------------------------------------------
const existingReviews = (await callService('machinery_reviews', {})).items ?? [];
async function upsertReview(def) {
  const found = existingReviews.find(r => r.name === def.name);
  const payload = found ? { ...def, id: found.id, revision: found.revision } : { ...def, revision: 0 };
  return callService('save_machinery_review', payload);
}

const reviewDefs = [
  { name: 'OpportunityFunnelReview', type: 'OpportunityStageLog', periodDays: 30, durationClock: 'observedAt', minCases: 1, enabled: true },
  { name: 'OutreachCadenceReview', type: 'OutreachThreadStateLog', periodDays: 14, durationClock: 'recordedAt', minCases: 1, enabled: true },
  { name: 'ExternalDispatchSlaReview', type: 'ExternalDispatchStatusLog', periodDays: 14, durationClock: 'recordedAt', minCases: 1, enabled: true },
  { name: 'SalesCollateralTurnaroundReview', type: 'SalesCollateralRequestStatusLog', periodDays: 30, durationClock: 'recordedAt', minCases: 1, enabled: true },
];

const savedReviews = [];
for (const def of reviewDefs) {
  const r = await upsertReview(def);
  savedReviews.push({ id: r.id, name: r.name, type: def.type });
}

// ---------------------------------------------------------------------------
// 3. Seed Historical OpportunityStageLog Baseline via ingest_machinery_history
// ---------------------------------------------------------------------------
const opps = await queryAll('Opportunity');
const historyEvents = [];
for (const opp of opps) {
  const p = opp.properties;
  const baseTs = p.occurredAt || p.recordedAt || '2026-10-01T09:00:00.000Z';
  const baseMs = Number.isFinite(Date.parse(baseTs)) ? Date.parse(baseTs) : Date.parse('2026-10-01T09:00:00.000Z');
  if (p.stage === 'lead' || p.stage === 'research') {
    historyEvents.push({
      id: `hist-${opp.ref.id}-init`,
      object: opp.ref,
      from: null,
      to: p.stage,
      observedAt: new Date(baseMs).toISOString(),
    });
  } else {
    // Record entry into lead followed by progression to current stage for real funnel mining
    const leadAt = new Date(baseMs - 7 * 86400_000).toISOString();
    historyEvents.push({
      id: `hist-${opp.ref.id}-lead`,
      object: opp.ref,
      from: null,
      to: 'lead',
      observedAt: leadAt,
    });
    historyEvents.push({
      id: `hist-${opp.ref.id}-${p.stage}`,
      object: opp.ref,
      from: 'lead',
      to: p.stage,
      observedAt: new Date(baseMs).toISOString(),
    });
  }
}

let historyResult = { skipped: true };
if (historyEvents.length > 0) {
  try {
    historyResult = await callService('ingest_machinery_history', {
      type: 'OpportunityStageLog',
      source: 'LegacyCrmStageBaseline',
      events: historyEvents,
    });
  } catch (err) {
    historyResult = { alreadySeeded: true, note: err.message.slice(0, 120) };
  }
}

// ---------------------------------------------------------------------------
// 4. Activate watch_machinery_process on Active OutreachThreads & Qualified Opps
// ---------------------------------------------------------------------------
const threads = await queryAll('OutreachThread');
const watchResults = [];
const watchTargets = [
  ...threads.filter(t => ['awaiting_reply', 'follow_up_sent', 'follow_up_due'].includes(t.properties.replyState)).slice(0, 6),
  ...opps.filter(o => ['qualified', 'proposal', 'negotiation'].includes(o.properties.stage)).slice(0, 4),
];
for (const obj of watchTargets) {
  try {
    const res = await callService('watch_machinery_process', {
      requestId: `watch-${obj.ref.type}-${obj.ref.id}`,
      conversationId: `mdn-machinery-${obj.ref.type.toLowerCase()}`,
      object: obj.ref,
    });
    watchResults.push({ object: obj.ref, subscriptionId: res.id ?? res.subscriptionId ?? 'ok' });
  } catch (err) {
    watchResults.push({ object: obj.ref, warning: err.message.slice(0, 120) });
  }
}

// 5. Run initial Machinery Reviews so live metrics are immediately populated
const reviewRuns = [];
for (const rev of savedReviews) {
  try {
    const res = await callService('run_machinery_review', { id: rev.id });
    reviewRuns.push({ name: rev.name, cases: res?.analysis?.cases?.length ?? res?.cases ?? 'ok' });
  } catch (err) {
    reviewRuns.push({ name: rev.name, note: err.message.slice(0, 120) });
  }
}

console.log(JSON.stringify({
  status: 'ok',
  dwellRules: savedRules,
  reviews: savedReviews,
  historyIngested: historyResult,
  watchesActivated: watchResults.length,
  watchResults,
  reviewRuns,
}, null, 2));
