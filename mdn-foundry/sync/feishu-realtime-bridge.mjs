#!/usr/bin/env node
/**
 * Real-Time Feishu Event Push Bridge (`lark-cli event consume` -> Foundry InboundListener).
 *
 * Upgrades MDNCompany perception from 10-minute polling (`channel-extract`) to sub-second
 * event-driven push using Foundry's native HMAC-SHA256 authenticated InboundListener:
 *   lark-cli event consume im.message.receive_v1 --as bot (NDJSON stream)
 *     -> PII / secret sanitization (`pii-sanitizer.mjs`, fail-closed)
 *     -> Deterministic `CommIntakeSource` row mapping (aligned with `extract-pipeline-inputs.mjs`)
 *     -> HMAC-SHA256 signed `POST /ingest/listeners/:listenerId` (`x-foundry-timestamp`,
 *        `x-foundry-signature`, `x-foundry-delivery-id`)
 *
 * Security & Reliability Invariants:
 *   - Strict loopback-only listener endpoint (refuses non-loopback hosts fail-closed).
 *   - Zero secret / raw PII logging; state receipt (`0600`) stores counters & timestamps only.
 *   - Ignores `sender_type === 'app'` (bot self-echo loop prevention).
 *   - Follows `lark-event` subprocess contract: waits on `[event] ready event_key=...`,
 *     never passes `--quiet`, keeps stdin open for unbounded runs, forwards `SIGTERM` cleanly.
 *   - Supports `--dry-run` (validates & signs without posting) and bounded `--timeout` / `--max-events`.
 */
import { spawn } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  assertNoSensitiveLeakage,
  DEFAULT_OWNER_PERSON_ID,
  sanitizeText,
} from './pii-sanitizer.mjs';

const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const DEFAULT_EVENT_KEY = 'im.message.receive_v1';
const DEFAULT_MAX_DEDUPE = 5000;
const READY_PREFIX = '[event] ready event_key=';

export function salesKey(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export function assertLoopbackEndpoint(endpointUrl) {
  let parsed;
  try {
    parsed = new URL(endpointUrl);
  } catch {
    throw new Error(`Invalid Foundry listener endpoint URL: ${endpointUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported listener URL protocol: ${parsed.protocol}`);
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!ALLOWED_LOOPBACK_HOSTS.has(host)) {
    throw new Error(`Refused non-loopback Foundry listener host: ${parsed.hostname}`);
  }
  if (!/^\/ingest\/listeners\/[0-9a-f-]{36}$/i.test(parsed.pathname)) {
    throw new Error(`Unexpected Foundry listener path: ${parsed.pathname}`);
  }
  return parsed.toString();
}

export function loadListenerConfig(statePath) {
  const raw = JSON.parse(readFileSync(statePath, 'utf8'));
  const endpoint = assertLoopbackEndpoint(raw.endpoint);
  const secret = typeof raw.secret === 'string' ? raw.secret.trim() : '';
  if (secret.length < 16) {
    throw new Error(`Missing or invalid HMAC secret in ${statePath}`);
  }
  return {
    listenerId: String(raw.listenerId || ''),
    datasource: String(raw.datasource || 'CommIntakeSource'),
    stream: String(raw.stream || 'feishu-realtime'),
    authKind: String(raw.authKind || 'hmac_sha256'),
    endpoint,
    secret,
    expiresAt: raw.expiresAt || null,
  };
}

/**
 * Compute Foundry `inbound-listeners.js` compatible HMAC-SHA256 webhook headers.
 * Signature payload: `${timestamp}.${rawBody}` (UTF-8).
 */
export function signFoundryWebhook({ secret, rawBody, deliveryId, timestamp = new Date().toISOString() }) {
  if (!secret || secret.length < 16) throw new Error('Webhook HMAC secret is required');
  if (!deliveryId || deliveryId.length > 200) throw new Error('Valid deliveryId (1..200 chars) is required');
  const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
  const sigHex = createHmac('sha256', secret)
    .update(String(timestamp), 'utf8')
    .update('.')
    .update(bodyBuf)
    .digest('hex');
  return {
    'content-type': 'application/json; charset=utf-8',
    'x-foundry-timestamp': String(timestamp),
    'x-foundry-signature': `sha256=${sigHex}`,
    'x-foundry-delivery-id': String(deliveryId),
  };
}

function normalizeCreateTimeIso(rawMs, fallbackIso) {
  if (typeof rawMs === 'number' && Number.isFinite(rawMs) && rawMs > 1_000_000_000_000) {
    return new Date(rawMs).toISOString();
  }
  if (typeof rawMs === 'string' && /^\d{13}$/.test(rawMs.trim())) {
    return new Date(Number(rawMs.trim())).toISOString();
  }
  if (typeof rawMs === 'string' && /^\d{10}$/.test(rawMs.trim())) {
    return new Date(Number(rawMs.trim()) * 1000).toISOString();
  }
  if (typeof rawMs === 'string' && !Number.isNaN(Date.parse(rawMs))) {
    return new Date(rawMs).toISOString();
  }
  return fallbackIso;
}

function extractReadableContent(event) {
  const raw = event?.content;
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed.text === 'string') return parsed.text;
        if (typeof parsed.title === 'string') return parsed.title;
      } catch {
        // Keep pre-rendered text as-is (per lark-event SKILL.md)
      }
    }
    return trimmed;
  }
  return JSON.stringify(raw);
}

/**
 * Map a single `lark-cli event consume im.message.receive_v1` event into a
 * schema-aligned `CommIntakeSource` row and deterministic delivery envelope.
 * Returns `null` when the event should be skipped (e.g., bot self-echo or missing ID).
 */
export function mapLarkImEventToCommIntake(event, options = {}) {
  if (!event || typeof event !== 'object') return null;

  const senderType = String(event.sender_type || '').trim().toLowerCase();
  if (senderType === 'app' || senderType === 'bot') {
    return { skipped: true, reason: 'bot_or_app_sender' };
  }

  const messageId = String(event.message_id || event.id || '').trim();
  const chatId = String(event.chat_id || '').trim();
  if (!messageId || !chatId) {
    return { skipped: true, reason: 'missing_message_or_chat_id' };
  }

  const ignoreSenderIds = new Set(options.ignoreSenderIds || []);
  const senderId = String(event.sender_id || '').trim();
  if (senderId && ignoreSenderIds.has(senderId)) {
    return { skipped: true, reason: 'ignored_sender' };
  }

  const nowIso = options.nowIso || new Date().toISOString();
  const occurredAt = normalizeCreateTimeIso(event.create_time, nowIso);
  const chatType = event.chat_type === 'p2p' ? 'p2p' : 'group';
  const messageType = String(event.message_type || 'text').trim() || 'text';

  const rawText = extractReadableContent(event);
  const sanitizedSummary = sanitizeText(rawText, 480) || `[${messageType}]`;
  const peerSeed = senderId || chatId;
  const peerFingerprint = 'peer-' + salesKey(['feishu_im', peerSeed]).slice(0, 16);
  const peerLabel = chatType === 'p2p'
    ? `feishu-peer-${peerFingerprint.slice(5, 13)}`
    : `feishu-group-${chatId.slice(-8)}`;

  const sourceId = `feishu-rt:${chatId}:${messageId}`;
  const projectKey = `feishu-rt-${chatId}`;
  const id = 'comm-in-' + salesKey(['feishu_im', sourceId, projectKey]);
  const threadRef = String(event.root_id || event.parent_id || `feishu-${chatId}`);
  const name = sanitizeText(`${peerLabel} · feishu_im`, 120);

  const sourceVersion = salesKey([
    id,
    occurredAt,
    peerFingerprint,
    sanitizedSummary,
    messageType,
    chatType,
  ]);

  const collateralIntent = /pitch\s*deck|\bBP\b|PPT|宣讲|演示稿|路演/i.test(sanitizedSummary)
    ? 'pitch_deck'
    : /公司介绍|产品介绍|能力介绍|一页简历|创始人简介|创始人介绍|简介|发.*资料|发一份介绍/i.test(sanitizedSummary)
      ? 'company_intro'
      : /案例|标杆|case\s*study|客户故事/i.test(sanitizedSummary)
        ? 'case_study'
        : /方案报价|试点方案|\bSOW\b|报价单|proposal|pilot\s*package/i.test(sanitizedSummary)
          ? 'proposal_quote'
          : 'none';

  const row = {
    id,
    name,
    channel: 'feishu_im',
    triageState: 'ingested',
    relationshipClass: 'unknown',
    sellerSide: false,
    actionableSales: false,
    confidence: 50,
    projectKey,
    peerLabel,
    peerFingerprint,
    topicSummary: sanitizedSummary,
    classifierMode: 'deterministic_rule',
    dataScope: 'company_internal',
    triageReason: 'realtime_push_feishu_im',
    direction: 'inbound',
    threadRef,
    lastInboundAt: occurredAt,
    replyState: 'awaiting_reply',
    collateralIntent,
    ownerPersonId: options.ownerPersonId || DEFAULT_OWNER_PERSON_ID,
    sourceSystem: 'feishu_realtime_bridge',
    sourceId,
    sourceVersion,
    occurredAt,
    confirmationState: 'provisional',
  };

  assertNoSensitiveLeakage(row, `feishu-realtime row ${id}`);

  const deliveryId = `lark-im:${messageId}`;
  const payload = {
    rows: [row],
    deleted: [],
    observedAt: nowIso,
  };

  return {
    skipped: false,
    deliveryId,
    messageId,
    chatId,
    rowId: id,
    payload,
  };
}

export async function deliverToFoundryListener({
  listenerConfig,
  deliveryId,
  payload,
  dryRun = false,
  timeoutMs = 10_000,
  fetcher = fetch,
}) {
  const endpoint = assertLoopbackEndpoint(listenerConfig.endpoint);
  const rawBody = JSON.stringify(payload);
  const headers = signFoundryWebhook({
    secret: listenerConfig.secret,
    rawBody,
    deliveryId,
  });

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      status: 200,
      deliveryId,
      duplicate: false,
      state: 'dry_run',
    };
  }

  const res = await fetcher(endpoint, {
    method: 'POST',
    headers,
    body: rawBody,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { raw: text.slice(0, 300) };
  }
  if (!res.ok) {
    throw new Error(`Foundry listener HTTP ${res.status}`);
  }
  return {
    ok: true,
    dryRun: false,
    status: res.status,
    deliveryId,
    duplicate: Boolean(body.duplicate),
    state: body.state || 'enqueued',
    indexTransactionId: body.indexTransactionId ?? null,
    offset: body.offset ?? null,
  };
}

export class BoundedDedupeSet {
  constructor(maxSize = DEFAULT_MAX_DEDUPE) {
    this.maxSize = maxSize;
    this.set = new Set();
  }
  has(key) {
    return this.set.has(key);
  }
  add(key) {
    if (this.set.has(key)) return;
    this.set.add(key);
    if (this.set.size > this.maxSize) {
      const oldest = this.set.values().next().value;
      if (oldest !== undefined) this.set.delete(oldest);
    }
  }
  delete(key) {
    this.set.delete(key);
  }
}

// 源码位于 sync，常驻桥位于 runtime；部署时必须从同一公司目录加载标记和状态。
const bridgeDir = dirname(fileURLToPath(import.meta.url));
const runtimeHome = basename(bridgeDir) === 'runtime' ? dirname(bridgeDir) : null;

function companyHome() {
  const home = resolve(process.env.MDN_COMPANY_HOME || runtimeHome || join(homedir(), '.mdn-company'));
  if (runtimeHome && runtimeHome !== home) throw new Error('invalid_comm_archive');
  return home;
}

async function archiveCheck() {
  const base = new URL(runtimeHome ? './sync/' : './', import.meta.url);
  const { loadArchiveSuppression } = await import(new URL('comm-archive-suppression.mjs', base));
  const archive = loadArchiveSuppression(companyHome());
  const collector = archive.active ? await import(new URL('collect-comm-intake.mjs', base)) : null;
  archive.assertCurrent();
  return mapped => {
    archive.assertCurrent();
    if (!archive.active) return false;
    const { chatId, messageId } = mapped;
    const alias = collector.unmatchedIntakeIdentity('feishu_im', 'fs:' + chatId, chatId, messageId);
    return archive.planned(mapped.payload.rows[0]) || archive.planned(alias);
  };
}

export function parseCliArgs(argv) {
  const home = companyHome();
  const opts = {
    eventKey: DEFAULT_EVENT_KEY,
    asIdentity: 'bot',
    profile: process.env.MDN_FEISHU_LARK_PROFILE || null,
    larkCliBin: process.env.LARK_CLI_BIN || join(homedir(), '.local', 'bin', 'lark-cli'),
    listenerStatePath: process.env.MDN_FEISHU_LISTENER_STATE || join(home, 'state', 'feishu-inbound-listener.json'),
    statusPath: process.env.MDN_FEISHU_BRIDGE_STATUS || join(home, 'state', 'feishu-realtime-bridge-status.json'),
    timeout: null,
    maxEvents: null,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--event-key') opts.eventKey = argv[++i];
    else if (a === '--as') opts.asIdentity = argv[++i];
    else if (a === '--profile') opts.profile = argv[++i];
    else if (a === '--lark-cli') opts.larkCliBin = argv[++i];
    else if (a === '--listener-state') opts.listenerStatePath = argv[++i];
    else if (a === '--status-path') opts.statusPath = argv[++i];
    else if (a === '--timeout') opts.timeout = argv[++i];
    else if (a === '--max-events') opts.maxEvents = Number(argv[++i]);
    else if (a === '--dry-run') opts.dryRun = true;
    else throw new Error(`Unknown CLI option: ${a}`);
  }
  return opts;
}

function writeStatusReceipt(statusPath, state) {
  if (!statusPath) return;
  mkdirSync(dirname(statusPath), { recursive: true });
  writeFileSync(statusPath, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
}

export async function runBridge(opts, { spawnImpl = spawn, fetcher = fetch } = {}) {
  const archived = await archiveCheck();
  const listenerConfig = loadListenerConfig(opts.listenerStatePath);
  const dedupe = new BoundedDedupeSet();

  const args = [];
  if (opts.profile) args.push('--profile', String(opts.profile));
  args.push('event', 'consume', opts.eventKey, '--as', opts.asIdentity);
  if (opts.timeout) args.push('--timeout', String(opts.timeout));
  if (Number.isInteger(opts.maxEvents) && opts.maxEvents > 0) {
    args.push('--max-events', String(opts.maxEvents));
  }

  const stats = {
    schemaVersion: 1,
    eventKey: opts.eventKey,
    profile: opts.profile || null,
    listenerId: listenerConfig.listenerId,
    stream: listenerConfig.stream,
    dryRun: Boolean(opts.dryRun),
    startedAt: new Date().toISOString(),
    readyAt: null,
    lastEventAt: null,
    received: 0,
    delivered: 0,
    duplicates: 0,
    skipped: 0,
    errors: 0,
    lastError: null,
    exitedAt: null,
    exitCode: null,
  };
  writeStatusReceipt(opts.statusPath, stats);

  // Keep stdin piped (not /dev/null) so unbounded runs never hit premature stdin-EOF exit
  const child = spawnImpl(opts.larkCliBin, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const forwardSignal = (sig) => {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
    stats.lastSignal = sig;
  };
  process.once('SIGTERM', () => forwardSignal('SIGTERM'));
  process.once('SIGINT', () => forwardSignal('SIGINT'));

  const expectedReady = `${READY_PREFIX}${opts.eventKey}`;
  let readyResolved = false;
  let resolveReady;
  const readyPromise = new Promise((res) => { resolveReady = res; });

  let sawStderr = false;
  const stderrRl = readline.createInterface({ input: child.stderr });
  stderrRl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (!readyResolved && trimmed.includes(expectedReady)) {
      readyResolved = true;
      stats.readyAt = new Date().toISOString();
      writeStatusReceipt(opts.statusPath, stats);
      resolveReady(true);
      return;
    }
    sawStderr = true;
    if (trimmed.startsWith('{') && trimmed.includes('"ok":false')) {
      stats.errors += 1;
      stats.lastError = 'lark_event_error';
      writeStatusReceipt(opts.statusPath, stats);
    }
  });

  let archiveFailure = null;
  const inFlight = [];
  const stdoutRl = readline.createInterface({ input: child.stdout });
  stdoutRl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let mapped;
    try {
      mapped = mapLarkImEventToCommIntake(JSON.parse(trimmed));
    } catch {
      stats.errors += 1;
      stats.lastError = 'invalid_feishu_event';
      writeStatusReceipt(opts.statusPath, stats);
      return;
    }
    stats.received += 1;
    stats.lastEventAt = new Date().toISOString();
    if (!mapped || mapped.skipped) {
      stats.skipped += 1;
      writeStatusReceipt(opts.statusPath, stats);
      return;
    }
    // 同步核对后才能占用去重键，归档或故障均不确认投递。
    try {
      if (archiveFailure) return;
      if (archived(mapped)) {
        stats.skipped += 1;
        writeStatusReceipt(opts.statusPath, stats);
        return;
      }
    } catch (error) {
      archiveFailure = error?.message === 'comm_archive_reconciliation_required'
        ? 'comm_archive_reconciliation_required' : 'invalid_comm_archive';
      stats.errors += 1;
      stats.lastError = archiveFailure;
      writeStatusReceipt(opts.statusPath, stats);
      if (!child.killed) child.kill('SIGTERM');
      return;
    }
    // Reserve messageId synchronously BEFORE async delivery to prevent concurrent duplicate POSTs
    if (dedupe.has(mapped.messageId)) {
      stats.duplicates += 1;
      writeStatusReceipt(opts.statusPath, stats);
      return;
    }
    dedupe.add(mapped.messageId);
    const work = (async () => {
      try {
        const res = await deliverToFoundryListener({
          listenerConfig,
          deliveryId: mapped.deliveryId,
          payload: mapped.payload,
          dryRun: opts.dryRun,
          fetcher,
        });
        if (res.duplicate) stats.duplicates += 1;
        else stats.delivered += 1;
        writeStatusReceipt(opts.statusPath, stats);
      } catch (err) {
        dedupe.delete(mapped.messageId);
        stats.errors += 1;
        stats.lastError = 'listener_delivery_failed';
        writeStatusReceipt(opts.statusPath, stats);
      }
    })();
    inFlight.push(work);
  });

  const exitCode = await new Promise((resolveExit, rejectExit) => {
    child.on('error', rejectExit);
    child.on('close', (code) => {
      if (!readyResolved) resolveReady(false);
      resolveExit(code ?? 0);
    });
  });

  await readyPromise;
  await Promise.allSettled(inFlight);
  if (exitCode !== 0 && !stats.lastError && sawStderr) stats.lastError = 'lark_event_exited';
  if (archiveFailure) stats.lastError = archiveFailure;
  stats.exitedAt = new Date().toISOString();
  stats.exitCode = archiveFailure ? 1 : exitCode;
  writeStatusReceipt(opts.statusPath, stats);
  return stats;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const opts = parseCliArgs(process.argv.slice(2));
  runBridge(opts)
    .then((stats) => {
      console.log(JSON.stringify(stats, null, 2));
      if (stats.exitCode !== 0) process.exit(stats.exitCode);
    })
    .catch((err) => {
      console.error(err?.message === 'invalid_comm_archive' ? 'invalid_comm_archive' : 'feishu_bridge_failed');
      process.exit(1);
    });
}
