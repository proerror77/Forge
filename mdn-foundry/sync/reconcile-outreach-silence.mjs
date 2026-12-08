#!/usr/bin/env node
/**
 * Historical Backfill Silence Reconciler (bridges lastOutboundAt vs StateLog.recordedAt lag)
 *
 * Newly dispatched emails have lastOutboundAt === StateLog.recordedAt and fire natively via
 * Foundry Machinery dwellSeconds rules. Backfilled historical emails (sent before onboarding)
 * can have nextFollowUpAt <= now while StateLog.recordedAt is still recent; this lightweight
 * pass invokes Foundry's native CheckOutreachSilence action on any such due thread so
 * DueOutreachFollowUpRule -> OutreachFollowUpProposalWorkflow fires on time.
 *
 * Strictly read + CheckOutreachSilence only. NEVER sends external messages.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const HOME = process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
const GATEWAY = (process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780').replace(/\/+$/, '');
const tokens = JSON.parse(readFileSync(join(HOME, 'tokens.json'), 'utf8'));
const token = tokens.tokens.operator.token;

async function gw(path, body) {
  const res = await fetch(`${GATEWAY}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`${path} HTTP ${res.status}: ${typeof data === 'string' ? data : JSON.stringify(data)}`);
  return data;
}

const nowIso = new Date().toISOString();
const nowMs = Date.parse(nowIso);
const threadsRes = await gw('/ontology/query', { query: { type: 'OutreachThread' } });
const threads = threadsRes.items ?? [];

const dueBackfilled = threads.filter(t => {
  const p = t.properties;
  return (
    ['awaiting_reply', 'follow_up_sent'].includes(p.replyState) &&
    p.nextFollowUpAt &&
    Date.parse(p.nextFollowUpAt) <= nowMs
  );
});

const triggered = [];
for (const thr of dueBackfilled) {
  const res = await gw('/ontology/actions', {
    action: 'CheckOutreachSilence',
    requestId: `reconcile-silence-${thr.ref.id}-${thr.revision}`,
    input: {
      thread: thr.ref,
      asOfIso: nowIso,
    },
  });
  triggered.push({ id: thr.ref.id, peer: thr.properties.peerLabel, nextFollowUpAt: thr.properties.nextFollowUpAt, result: res });
}

console.log(JSON.stringify({
  status: 'ok',
  checkedAt: nowIso,
  scannedThreads: threads.length,
  triggeredCount: triggered.length,
  triggered,
}, null, 2));
