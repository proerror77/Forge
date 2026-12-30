import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { resolveGatewayOperatorToken } from './foundry-pipeline-trigger.mjs';
import { createGatewayClient } from './sync-crm-state.mjs';
import {
  computeStableLatestRef, desensitizeIntakeText, loadTriageOverrides, makePeerFingerprint, makeSafeSourceId,
} from './collect-comm-intake.mjs';
import { isValidBackfillWindowDays } from './wechat-archive.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const companyClasses = new Set(['internal', 'vendor_partner', 'existing_client', 'delivery_issue', 'sales_lead']);
const isCompany = row => companyClasses.has(row.relationshipClass)
  || (row.relationshipClass === 'lead' && row.actionableSales === true);

// During a rolling upgrade, the prior personal writer supports only
// the original interaction. Resolve identities strictly on the personal gateway.
export function personalInteractionWriter(writer, loadParticipants) {
  let participants;
  return async (requestId, input) => {
    if (loadParticipants) {
      participants ??= loadParticipants(writer);
      input = { ...input, participantRefs: (await participants)(input) };
    }
    return writer.applyAction('RecordInteraction', requestId, input);
  };
}

// Do not reuse company credentials for PersonalLife. Neither client is opened until needed.
export function createReconcileClient(options = {}) {
  function gateway(personal) {
    const url = personal
      ? (options.personalUrl || 'http://127.0.0.1:4781')
      : (options.companyUrl || 'http://127.0.0.1:4780');
    const homeDir = join(homedir(), personal ? '.mdn-personal' : '.mdn-company');
    let token = personal ? options.personalToken : options.companyToken;
    let writer;
    function auth() {
      token ??= resolveGatewayOperatorToken(personal
        ? { token: process.env.PERSONAL_OPERATOR_TOKEN, homeDir, env: {} } : { homeDir });
      if (!token) throw new Error('wechat_reconcile_auth_unavailable');
      return token;
    }
    return {
      async queryAll(type, where) {
        const items = [], seen = new Set();
        let cursor;
        do {
          const res = await fetch(url + '/ontology/query', {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
            headers: { authorization: 'Bearer ' + auth(), 'content-type': 'application/json' },
            body: JSON.stringify({ query: { type, where, limit: 100, cursor } }),
          });
          if (!res.ok) throw new Error('wechat_reconcile_query_failed');
          const data = await res.json();
          cursor = data.nextCursor ?? data.cursor;
          if (!Array.isArray(data.items) || (cursor && (seen.has(cursor) || !data.items.length))) {
            throw new Error('wechat_reconcile_incomplete_query');
          }
          items.push(...data.items);
          seen.add(cursor);
        } while (cursor);
        return items;
      },
      async applyAction(action, requestId, input) {
        const allowedActions = personal ? ['RecordInteraction'] : ['RecordEvidence', 'RecordOperationalTelemetry'];
        if (!allowedActions.includes(action)) {
          throw new Error('wechat_reconcile_action_forbidden');
        }
        if (personal) {
          const { createPersonalOntologyClient, loadPersonalBackfillParticipants } =
            await import(join(homeDir, 'runtime/sync/sync-personal-life.mjs'));
          writer ??= personalInteractionWriter(createPersonalOntologyClient(url, auth()), loadPersonalBackfillParticipants);
          return writer(requestId, input);
        }
        writer ??= createGatewayClient(url, auth());
        return writer.invokeAction(action, requestId, input);
      },
    };
  }
  return { company: gateway(false), personal: gateway(true) };
}

function safeBody(text) {
  return desensitizeIntakeText(String(text ?? '')
    .replace(/\b(?:Bearer\s+[A-Za-z0-9._-]{16,}|pers_[A-Za-z0-9_]{20,})\b/gi, '[凭证已脱敏]')
    .replace(/\b\d{17}[\dXx]\b/g, '[证件号已脱敏]')
    .replaceAll('[手机已脱敏]', '[手机号已脱敏]'), 2000);
}

function prepare(key, message) {
  const m = message ?? {};
  const id = typeof m.id === 'string' || Number.isSafeInteger(m.id) ? String(m.id).trim() : '';
  const time = Date.parse(m.occurredAt);
  if (!/^wx:[^\s]+$/u.test(key) || !id || /^(0+|summary|undefined|null|msg)$/i.test(id)
    || m.fromSessionSummary || m.preview || m.isPreview || !['inbound', 'outbound'].includes(m.direction)
    || !Number.isFinite(time) || !/(Z|[+-]\d\d:\d\d)$/i.test(m.occurredAt)
    || typeof m.text !== 'string' || !m.text.trim()) return null;
  const text = safeBody(m.text);
  if (!text) return null;
  const messageHash = digest([key, id]);
  const stableId = 'wx-backfill-' + messageHash.slice(0, 36);
  return {
    key, session: key.slice(3), messageHash, stableId, text, time, at: new Date(time).toISOString(),
    version: digest([m.direction, time, m.text.trim()]),
    sourceId: makeSafeSourceId('wechat', key.slice(3), computeStableLatestRef({ messages: [{ ...m, id }] })),
  };
}

function destination(m, company) {
  const locator = 'wechat-backfill://' + m.stableId;
  if (company) {
    return {
      id: m.stableId, type: 'Evidence', action: 'RecordEvidence',
      input: {
        id: m.stableId, name: '微信历史消息补录', kind: 'internal_verification',
        sourceRef: locator, sourceVersion: m.version, occurredAt: m.at,
        sourceSystem: 'wechat', sourceId: m.sourceId, confirmationState: 'provisional', notes: m.text,
      },
    };
  }
  return {
    id: 'inter-' + m.stableId, type: 'Interaction', action: 'RecordInteraction',
    input: {
      dedupeKey: m.stableId, title: '微信历史消息补录', channel: 'wechat', sessionKey: m.session,
      occurredWindow: { startAt: m.at, endAt: m.at, timezone: 'Asia/Shanghai' },
      sourceRef: { sourceSystem: 'wechat', externalId: m.sourceId, locator: locator + '/' + m.version, capturedAt: m.at },
      summary: m.text, accessScope: 'PRIVATE',
    },
  };
}

function matches(row, m, dest) {
  if (row.id !== dest.id) return false;
  if (dest.type === 'Evidence') {
    return row.sourceId === m.sourceId && row.sourceSystem === 'wechat' && row.sourceVersion === m.version
      && row.sourceRef === dest.input.sourceRef && Date.parse(row.occurredAt) === m.time && row.notes === m.text;
  }
  return row.dedupeKey === m.stableId && row.channel === 'wechat' && row.sessionKey === m.session
    && row.sourceRef?.externalId === m.sourceId && row.sourceRef?.locator === dest.input.sourceRef.locator
    && row.summary === m.text && Date.parse(row.occurredWindow?.startAt) === m.time && row.accessScope === 'PRIVATE';
}

async function rows(client, type, where) {
  const result = await client.queryAll(type, where);
  if (!Array.isArray(result) || result.some(row => !row?.properties)) throw new Error('invalid_gateway_rows');
  return result.map(row => row.properties);
}

function containsPersonalMessage(p, m) {
  if (p.sourceRef?.externalId === m.sourceId) return true;
  if (Date.parse(p.occurredWindow?.startAt) === m.time && safeBody(p.summary) === m.text) return true;
  return String(p.summary ?? '').split(/\s+(?=\[\d{4}-\d{2}-\d{2}T)/).some(line => {
    const match = /^\[([^\]]+)\] [^:：]*[:：]\s*(.*)$/u.exec(line);
    return match && Date.parse(match[1]) === m.time && safeBody(match[2]) === m.text;
  });
}

async function history(client, snapshot, key, forcePrivate) {
  const peerFingerprint = makePeerFingerprint('wechat', key);
  const sessionKey = key.slice(3);
  const [intakes, interactions] = await Promise.all([
    rows(client.company, 'CommunicationIntake', { peerFingerprint }),
    rows(client.personal, 'Interaction', { sessionKey }),
  ]);
  const company = intakes.filter(p => p.peerFingerprint === peerFingerprint && p.channel === 'wechat');
  const personal = interactions.filter(p => p.sessionKey === sessionKey && p.channel === 'wechat');
  // Owner decisions supersede session-level claims, never message-level duplicate checks.
  if (forcePrivate) return { owner: 'personal', company, personal };
  const claims = [key, peerFingerprint].map(k => snapshot.companyRoutedRawKeys?.[k]).filter(Boolean);
  if (company.some(p => p.confirmationState === 'confirmed' && ['personal', 'service', 'ads'].includes(p.relationshipClass))
    || claims.some(r => r.channel !== 'wechat' || (r.rawKey && r.rawKey !== key) || !isCompany(r))
    || (personal.length && (company.length || claims.length))) return { status: 'conflicts' };
  const confirmed = company.some(p => p.confirmationState === 'confirmed' && isCompany(p));
  const owner = claims.length || confirmed ? 'company' : personal.length ? 'personal' : null;
  return owner ? { owner, company, personal } : { status: 'unknown' };
}

async function reconcileOne(m, h, client, apply) {
  if (h.status) return h.status;
  const company = h.owner === 'company';
  const inIntake = h.company.some(p => p.sourceId === m.sourceId || (Date.parse(p.occurredAt) === m.time &&
    (p.topicSummary === m.text || p.topicSummary?.endsWith('；' + m.text))));
  if (!company && (inIntake || (await rows(client.company, 'Evidence', { sourceId: m.sourceId })).length)) {
    return 'conflicts';
  }
  const dest = destination(m, company);
  const target = client[h.owner];
  const lookup = () => rows(target, dest.type, { id: dest.id });
  const prior = await lookup();
  if (prior.length) return prior.length === 1 && matches(prior[0], m, dest) ? 'verified' : 'conflicts';
  if (company) {
    if (inIntake) return 'verified';
    const evidence = await rows(target, 'Evidence', { sourceId: m.sourceId });
    if (evidence.length) return evidence.length === 1 && evidence[0].sourceSystem === 'wechat'
      && Date.parse(evidence[0].occurredAt) === m.time && evidence[0].notes === m.text ? 'verified' : 'conflicts';
  } else {
    if (h.personal.some(p => containsPersonalMessage(p, m))) return 'verified';
  }
  if (!apply) return 'planned';
  await target.applyAction(dest.action, m.stableId, dest.input);
  const saved = await lookup();
  if (!saved.length) return 'failed';
  return saved.length === 1 && matches(saved[0], m, dest) ? 'created' : 'conflicts';
}

/** Inject { company, personal } with queryAll(type, where) -> [{properties}]
 * and applyAction(action, requestId, input). No writes unless apply === true. */
export async function reconcileMessages({
  queuePath, snapshotPath, overridesPath, now = Date.now(), days = 3, apply = false, client = createReconcileClient(),
}) {
  if (!isValidBackfillWindowDays(days) || !Number.isFinite(now)) throw new Error('invalid_reconcile_window');
  const report = {
    total: 0, verified: 0, created: 0, pending: 0, conflicts: 0, company: 0, personal: 0,
    invalid: 0, unknown: 0, failed: 0, expired: 0, planned: 0, duplicates: 0,
  };
  let queue;
  try { queue = JSON.parse(await readFile(queuePath, 'utf8')); }
  catch (err) {
    if (err.code === 'ENOENT') return report;
    throw new Error('unreadable_wechat_queue');
  }
  if (queue?.format !== 'wechat-backfill-v1' || !Array.isArray(queue.channels?.wechat)) {
    throw new Error('invalid_wechat_queue');
  }
  const overrides = await loadTriageOverrides(overridesPath);
  const snapshot = JSON.parse(await readFile(snapshotPath, 'utf8'));
  if (!Array.isArray(snapshot?.channels?.wechat)) throw new Error('invalid_wechat_snapshot');
  const candidates = new Map(), versions = new Map(), conflicts = new Set(), histories = new Map();
  const contentIds = new Map();
  function observe(m) {
    const bodyKey = JSON.stringify([m.key, m.version]);
    const other = contentIds.get(bodyKey);
    if (other && other !== m.stableId) {
      conflicts.add(other);
      conflicts.add(m.stableId);
    }
    contentIds.set(bodyKey, m.stableId);
    if (versions.has(m.stableId) && versions.get(m.stableId) !== m.version) conflicts.add(m.stableId);
    versions.set(m.stableId, m.version);
  }
  for (const chat of snapshot.channels.wechat) {
    for (const msg of chat.messages ?? []) {
      const m = prepare(chat.rawKey, msg);
      if (m) observe(m);
    }
  }
  for (const chat of queue.channels.wechat) {
    if (!Array.isArray(chat?.messages)) throw new Error('invalid_wechat_queue');
    for (const msg of chat.messages) {
      const m = prepare(chat.rawKey, msg);
      if (!m || chat.channel !== 'wechat' || m.time > now || (chat.rawSourceRef && chat.rawSourceRef !== m.session)) {
        report.invalid++;
        continue;
      }
      if (m.time < now - days * 86400000) { report.expired++; continue; }
      observe(m);
      if (candidates.has(m.stableId)) report.duplicates++;
      candidates.set(m.stableId, m);
    }
  }
  report.total = report.invalid + candidates.size;
  for (const m of candidates.values()) {
    if (conflicts.has(m.stableId)) { report.conflicts++; continue; }
    try {
      const rule = overrides[m.key];
      if (rule?.wechatScope === 'mixed' && !rule.personalMessageHashes?.includes(m.messageHash)) {
        report.unknown++;
        continue;
      }
      if (!histories.has(m.key)) histories.set(m.key, history(client, snapshot, m.key, Boolean(rule?.wechatScope)));
      const h = await histories.get(m.key);
      const result = await reconcileOne(m, h, client, apply === true);
      if (result === 'created' || result === 'verified') {
        report[h.owner]++;
        report.verified++;
        if (result === 'created') report.created++;
      } else report[result]++;
    } catch { report.failed++; }
  }
  report.pending = report.total - report.verified;
  return report;
}
