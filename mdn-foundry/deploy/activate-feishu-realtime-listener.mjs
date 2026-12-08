#!/usr/bin/env node
/**
 * MDNCompany v0.6.0 Native Foundry InboundListener Bootstrap (Real-Time Feishu Stream)
 *
 * Registers an HMAC-SHA256 authenticated, rate-limited Foundry InboundListener bound to
 * `CommIntakeSource` (stream: `feishu-realtime`) so real-time Feishu events pushed from
 * Hermes Gateway (`cli_a942a1a142b89cc0`) flow straight into Foundry's native:
 *   POST /ingest/listeners/:listenerId
 *     -> HMAC-SHA256 replay-window check & rate-limit bucket
 *     -> Indexing.submitNext (`CommIntakeSource`, `user_wins`)
 *     -> PendingCommunicationIntakeTriageRule -> TriageCommunicationIntake
 *     -> Funnel 05.4 incremental semantic embedding
 *
 * Zero parallel write path; zero retired Actions.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const HOME = process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
const GATEWAY = (process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780').replace(/\/+$/, '');
const STATE_PATH = join(HOME, 'state', 'feishu-inbound-listener.json');

function loadOperatorToken() {
  const direct = (process.env.FOUNDRY_DEV_TOKEN || process.env.EIGOS_DEV_TOKEN || '').trim();
  if (direct) return direct;
  const raw = readFileSync(join(HOME, 'env'), 'utf8');
  const m = raw.match(/^(?:FOUNDRY_DEV_TOKEN|EIGOS_DEV_TOKEN)=(.+)$/m);
  if (!m) throw new Error('FOUNDRY_DEV_TOKEN not found');
  return m[1].trim();
}

const token = loadOperatorToken();

async function svc(op, body = {}) {
  const res = await fetch(`${GATEWAY}/ontology/services/${op}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${op} HTTP ${res.status}: ${text}`);
  return text ? JSON.parse(text) : {};
}

// Check if an active listener already exists & has saved credentials locally
const existingList = (await svc('list_inbound_listeners', { datasource: 'CommIntakeSource', includeRevoked: false })).items ?? [];
if (existsSync(STATE_PATH)) {
  const saved = JSON.parse(readFileSync(STATE_PATH, 'utf8'));
  const live = existingList.find((l) => l.id === saved.listenerId && l.enabled && !l.revokedAt);
  if (live && saved.secret) {
    console.log(JSON.stringify({
      status: 'existing',
      listenerId: live.id,
      datasource: live.datasource,
      stream: live.stream,
      authKind: live.authKind,
      expiresAt: live.expiresAt,
      endpoint: `${GATEWAY}/ingest/listeners/${live.id}`,
    }, null, 2));
    process.exit(0);
  }
}

const expiresAt = new Date(Date.now() + 360 * 86_400_000).toISOString();
const created = await svc('create_inbound_listener', {
  datasource: 'CommIntakeSource',
  stream: 'feishu-realtime',
  authKind: 'hmac_sha256',
  rateLimit: { perMinute: 120, burst: 40 },
  expiresAt,
});

const listener = created.listener ?? created;
const listenerId = listener.id;
const secret = created.secret ?? created.hmacSecret ?? created.credentials?.secret;
if (!listenerId || !secret) {
  throw new Error(`Unexpected create_inbound_listener response keys: ${Object.keys(created).join(',')}`);
}

mkdirSync(dirname(STATE_PATH), { recursive: true });
const stateObj = {
  schemaVersion: 'mdn-feishu-inbound-listener-v1',
  listenerId,
  secret,
  datasource: listener.datasource ?? 'CommIntakeSource',
  stream: listener.stream ?? 'feishu-realtime',
  authKind: listener.authKind ?? 'hmac_sha256',
  endpoint: `${GATEWAY}/ingest/listeners/${listenerId}`,
  expiresAt: listener.expiresAt ?? expiresAt,
  createdAt: new Date().toISOString(),
};
writeFileSync(STATE_PATH, JSON.stringify(stateObj, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
chmodSync(STATE_PATH, 0o600);

console.log(JSON.stringify({
  status: 'registered',
  listenerId: stateObj.listenerId,
  datasource: stateObj.datasource,
  stream: stateObj.stream,
  authKind: stateObj.authKind,
  expiresAt: stateObj.expiresAt,
  endpoint: stateObj.endpoint,
  statePath: STATE_PATH,
}, null, 2));
