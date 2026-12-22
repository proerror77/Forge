// Supplement only conversations already routed through the current shared bus.
// Never fall back to another wx account, display-name lookup or session text.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const hour = 3_600_000;
const hash = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const maxRows = 400;
const maxSessionLimit = 800;

function sessionTimestampMs(row) {
  const raw = row?.timestamp;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw > 1e12 ? raw : raw * 1000;
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const num = Number(raw.trim());
    return num > 1e12 ? num : num * 1000;
  }
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function withSessionLimit(args, limit) {
  const next = [...args];
  const idx = next.indexOf('-n');
  if (idx >= 0 && idx + 1 < next.length) {
    next[idx + 1] = String(limit);
    return next;
  }
  return [...next, '-n', String(limit)];
}

function mergeSessionMeta(prevMeta, nextMeta) {
  const prevErrors = Number(prevMeta?.source_errors);
  const nextErrors = Number(nextMeta?.source_errors);
  const shards = new Set([
    ...(Array.isArray(prevMeta?.unknown_shards) ? prevMeta.unknown_shards : []),
    ...(Array.isArray(nextMeta?.unknown_shards) ? nextMeta.unknown_shards : []),
  ]);
  const merged = { ...(prevMeta ?? {}), ...(nextMeta ?? {}) };
  if ((Number.isSafeInteger(prevErrors) && prevErrors > 0) || (Number.isSafeInteger(nextErrors) && nextErrors > 0)) {
    merged.source_errors = Math.max(Number.isSafeInteger(prevErrors) ? prevErrors : 0, Number.isSafeInteger(nextErrors) ? nextErrors : 0);
  }
  if (prevMeta?.status === 'partial' || nextMeta?.status === 'partial') merged.status = 'partial';
  if (shards.size) merged.unknown_shards = [...shards];
  return merged;
}

// Expand unfiltered session pages before restricting to routed personal peers so peers past
// the initial 200-session page are still discovered without ever fetching unscoped histories.
export async function readScopedSessions({ cmd, args, allowed, startMs, deadline, runCommand = run, maxSessions = maxSessionLimit }) {
  const idx = args.indexOf('-n');
  const initialLimit = idx >= 0 && Number.isSafeInteger(Number(args[idx + 1])) && Number(args[idx + 1]) > 0
    ? Number(args[idx + 1]) : 200;
  const fetchPage = async pageArgs => {
    const left = deadline - Date.now();
    if (left < 1) throw new Error('WeChat read budget exhausted');
    const { stdout, stderr } = await runCommand(cmd, pageArgs, { timeout: Math.min(left, 12000), maxBuffer: 8 * 1024 ** 2 });
    const parsed = JSON.parse(stdout);
    if (parsed?.error || !Array.isArray(parsed?.sessions)) throw new Error('Invalid session response');
    return { parsed, stderr };
  };
  let { parsed, stderr } = await fetchPage(args);
  let unfiltered = parsed.sessions;
  let mergedMeta = parsed.meta;
  const stderrParts = stderr ? [stderr] : [];
  let truncated = false;
  const allAllowedSeen = rows => {
    const names = new Set(rows.map(r => r?.username).filter(Boolean));
    for (const id of allowed) if (!names.has(id)) return false;
    return true;
  };
  const crossesFloor = rows => rows.some(row => {
    const ms = sessionTimestampMs(row);
    return ms !== null && ms < startMs;
  });
  for (let n = initialLimit; unfiltered.length >= n && !allAllowedSeen(unfiltered) && !crossesFloor(unfiltered);) {
    if (n >= maxSessions) { truncated = true; break; }
    n = Math.min(n * 2, maxSessions);
    try {
      const page = await fetchPage(withSessionLimit(args, n));
      if (page.stderr) stderrParts.push(page.stderr);
      mergedMeta = mergeSessionMeta(mergedMeta, page.parsed.meta);
      const rows = page.parsed.sessions;
      const names = new Set(rows.map(r => r?.username).filter(Boolean));
      if (rows.length <= unfiltered.length || !unfiltered.every(r => r?.username && names.has(r.username))) {
        truncated = true;
        break;
      }
      unfiltered = rows;
      parsed = page.parsed;
    } catch {
      truncated = true;
      break;
    }
  }
  if (mergedMeta) parsed = { ...parsed, meta: mergedMeta };
  if (truncated && !allAllowedSeen(unfiltered)) {
    const existingErrors = Number(parsed.meta?.source_errors);
    parsed = {
      ...parsed,
      meta: {
        ...(parsed.meta ?? {}),
        status: 'partial',
        source_errors: Math.max(1, Number.isSafeInteger(existingErrors) ? existingErrors : 0),
      },
    };
  }
  return {
    parsed: { ...parsed, sessions: unfiltered.filter(row => allowed.has(row?.username)) },
    stderr: stderrParts.join('\n'),
  };
}

export async function readRoutedWindow({ peers, startMs, nowMs, limit, deadline }) {
  const runtime = join(homedir(), '.mdn-company/runtime');
  const { collectWechatChannel, loadTriageOverrides } = await import(join(runtime, 'sync/collect-comm-intake.mjs'));
  const overrides = await loadTriageOverrides();
  const allowed = new Set(peers.filter(id => overrides['wx:' + id]?.wechatScope !== 'mixed'));
  const adapter = join(runtime, 'wx-collector-daemon-only');
  const env = { ...process.env, MDN_WECHAT_FTS_CACHE_ONLY: '1', MDN_WECHAT_DAEMON_SEARCH: '1' };
  const result = await collectWechatChannel({
    startMs, nowIso: new Date(nowMs).toISOString(), env, wxBin: adapter, maxMsgsPerChat: limit,
    ftsOptions: { autoRefresh: false }, overrides,
    async execWithStderr(cmd, args) {
      const [meta, action, target] = args;
      const user = action === 'history' ? target : args[4];
      if (cmd !== adapter || meta !== '--with-meta' ||
          !(action === 'sessions' || (['history', 'search'].includes(action) && allowed.has(user)))) {
        throw new Error('Unscoped personal WeChat read');
      }
      if (action === 'sessions') {
        return readScopedSessions({ cmd, args, allowed, startMs, deadline });
      }
      const left = deadline - Date.now();
      if (left < 1) throw new Error('WeChat read budget exhausted');
      const { stdout, stderr } = await run(cmd, args, { timeout: Math.min(left, 12000), maxBuffer: 8 * 1024 ** 2 });
      const parsed = JSON.parse(stdout);
      return { parsed, stderr };
    },
  });
  return { ...result, allowed };
}

// Each source may use different IDs. Count independent occurrences within
// each read, then take the fullest set per raw identity across overlapping reads.
function mergeWechatMessages(peer, sources, startMs, nowMs, stats) {
  const selected = new Map();
  for (const source of sources) {
    const ids = new Set();
    const groups = new Map();
    for (const row of source ?? []) {
      if (row.fromSessionSummary || row.previewOnly) continue;
      const ts = Date.parse(row.occurredAt);
      if (!Number.isFinite(ts) || ts < startMs || ts > nowMs || !['outbound', 'inbound'].includes(row.direction)) {
        stats.invalid++;
        continue;
      }
      if (row.id && ids.has(row.id)) continue;
      if (row.id) ids.add(row.id);
      const senderId = peer.isGroup && row.direction === 'inbound' ? row.senderId ?? '' : '';
      const key = hash([peer.rawSourceRef, ts, row.direction, senderId, row.text ?? row.content]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    for (const [key, group] of groups) {
      const previousCount = selected.get(key)?.length ?? 0;
      if (group.length <= previousCount) continue;
      if (source !== peer.messages) stats.recovered += group.length - previousCount;
      selected.set(key, group);
    }
  }
  const messages = [];
  for (const [key, group] of selected) {
    group.forEach((row, occurrence) => messages.push({ ...row, messageKey: hash([key, occurrence]) }));
  }
  return messages.sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
}

export async function extendWechatWindow(snapshot, peers, startMs, nowMs, read = readRoutedWindow) {
  const owner = snapshot.channelMeta?.wechat?.daemonSearch?.ownerFingerprint;
  const stats = { requestedHours: (nowMs - startMs) / hour, routedChats: peers.length,
    recovered: 0, held: 0, limited: 0, deferred: 0, oversized: 0, invalid: 0 };
  // A failed policy read can hide a mixed conversation. Do not send even
  // snapshot text downstream until both routing and identity are verified.
  const unavailable = () => ({ peers: [], stats: { ...stats, held: peers.length, unavailable: true } });
  if (typeof owner !== 'string' || !owner.trim() || !peers.length) return unavailable();
  const deadline = Date.now() + 75_000;
  let result;
  try {
    result = await read({ peers: peers.map(p => p.rawSourceRef), startMs, nowMs, deadline, limit: maxRows });
  } catch {
    return unavailable();
  }
  if (result.meta?.daemonSearch?.ownerFingerprint !== owner) {
    return { peers: [], stats: { ...stats, held: peers.length, ownerMismatch: true } };
  }
  stats.limited = result.meta.limitedChatCount || 0;
  stats.partial = Boolean(result.meta.stale);
  const fresh = new Map(result.items.map(c => [c.rawSourceRef, c]));
  // Expand only saturated peers. A full final page still means the window
  // is incomplete. Recheck the owner and route even between the two reads.
  const saturated = peers.map(p => p.rawSourceRef).filter(id =>
    result.allowed.has(id) && fresh.get(id)?.messages?.length >= maxRows);
  const extended = new Map();
  if (saturated.length && Date.now() < deadline) {
    let retry;
    try {
      retry = await read({ peers: saturated, startMs, nowMs, deadline, limit: maxRows * 4 });
    } catch {
      return unavailable();
    }
    if (retry && retry.meta?.daemonSearch?.ownerFingerprint !== owner) {
      return { peers: [], stats: { ...stats, held: peers.length, ownerMismatch: true } };
    }
    if (retry) {
      for (const id of saturated) {
        if (!retry.allowed.has(id)) { result.allowed.delete(id); continue; }
        const page = retry.items.find(c => c.rawSourceRef === id);
        const first = fresh.get(id);
        if (page?.rawKey !== first.rawKey || page.isGroup !== first.isGroup ||
            page.messages.length < first.messages.length) continue;
        extended.set(id, page.messages);
      }
      stats.expanded = extended.size;
      stats.limited = Math.max(0, stats.limited - extended.size) + (retry.meta.limitedChatCount || 0);
      stats.partial ||= Boolean(retry.meta.stale);
    }
  }
  const merged = [];
  for (const peer of peers) {
    const id = peer.rawSourceRef;
    if (!result.allowed.has(id)) { stats.held++; continue; }
    const update = fresh.get(id);
    const sources = [peer.messages];
    if (!update || update.rawKey !== peer.rawKey || Boolean(update.isGroup) !== Boolean(peer.isGroup)) {
      stats.held++;
    } else {
      sources.push(update.messages, extended.get(id));
    }
    const messages = mergeWechatMessages(peer, sources, startMs, nowMs, stats);
    if (messages.length >= (extended.has(id) ? maxRows * 4 : maxRows)) stats.capped = true;
    merged.push({ ...peer, messages });
  }
  return { peers: merged, stats };
}

// The request window can exceed the action window. During the initial upgrade
// only process the interval since the last sync, never a week of old obligations.
export function actionWindow(owner, prior, nowMs, startMs) {
  const checkpoint = prior?.channels?.wechat?.checkpoint;
  // A failed migration still writes the overall sync time. Keep the original
  // lower bound unbound until we can establish the account independently.
  if (!owner && checkpoint) return checkpoint;
  const savedFloor = Number.isFinite(checkpoint?.floor) && checkpoint.floor <= nowMs;
  const pending = savedFloor && checkpoint.owner === null;
  const sameOwner = savedFloor && owner && checkpoint.owner === owner;
  const last = Date.parse(prior?.syncedAt);
  const initial = Number.isFinite(last) && last <= nowMs ? Math.max(last, nowMs - 24 * hour) : nowMs - 12 * hour;
  const floor = Math.max(startMs, sameOwner || pending ? checkpoint.floor : initial);
  const seen = sameOwner ? Object.fromEntries(Object.entries(checkpoint.seen ?? {})
    .filter(([key, at]) => /^[a-f0-9]{64}$/.test(key) && at >= floor && at <= nowMs)) : {};
  return { owner, floor, seen };
}

// Keep deferred peers ahead of recent ones even if the bus reorders sessions.
// Store only hashes. Every turn intersects them with the current route list.
export function selectWechatPeers(peers, maxChats, owner, prior) {
  const checkpoint = prior?.channels?.wechat?.checkpoint;
  const pending = owner && checkpoint?.owner === owner && Array.isArray(checkpoint.pendingPeers)
    ? checkpoint.pendingPeers : [];
  const byKey = new Map(peers.map(peer => [hash(peer.rawSourceRef), peer]));
  const ordered = [...new Set([...pending.filter(key => byKey.has(key)), ...byKey.keys()])];
  return {
    peers: ordered.slice(0, maxChats).map(key => byKey.get(key)),
    pending: ordered.slice(maxChats),
  };
}

// Read-only comparison for already routed personal rows. A body match is
// evidence of storage only, never of LLM extraction or task completion.
// Input rows and source identifiers must not reach sync logs or checkpoints.
export function reviewWechatBeforeFloor(owner, candidates, readback) {
  const indexed = new Map();
  const sessions = new Set(candidates.map(r => r.sessionKey));
  const normalized = s => s.normalize('NFC').replace(/\s+/gu, ' ').trim();
  const bodyKey = (peer, ms, body) => hash([peer, ms, normalized(body)]);
  const index = (peer, content, source, directTime) => {
    if (!sessions.has(peer) || typeof content !== 'string') return;
    const add = (ms, body) => {
      if (!Number.isFinite(ms) || !body.trim()) return;
      const id = bodyKey(peer, ms, body);
      if (!indexed.has(id)) indexed.set(id, new Set());
      indexed.get(id).add(source);
    };
    // Daily summaries may be single-line, even when they cover several messages.
    for (const line of content.split(/\s+(?=\[\d{4}-\d{2}-\d{2}T)/u)) {
      const parts = /^\[([^\]]+(?:Z|[+-]\d\d:\d\d))\] [^:：]*[:：]\s*(.*)$/u.exec(line);
      if (parts) add(Date.parse(parts[1]), parts[2]);
    }
    if (directTime) add(Date.parse(directTime), content);
  };
  const ready = Boolean(owner && readback?.owner === owner && readback.complete === true &&
    Array.isArray(readback.evidences) && Array.isArray(readback.interactions));
  if (ready) {
    for (const row of readback.evidences) {
      const p = row?.properties ?? row;
      if (p?.sourceRef?.sourceSystem === 'wechat' && p.status === 'active') {
        index(p.sourceRef.externalId, p.excerpt, 'evidence');
      }
    }
    for (const row of readback.interactions) {
      const p = row?.properties ?? row;
      if (p?.channel !== 'wechat') continue;
      const backfill = p.dedupeKey?.startsWith('wx-backfill-');
      index(p.sessionKey, p.summary, backfill ? 'backfill' : 'interaction',
        backfill ? p.occurredWindow?.startAt : undefined);
    }
  }
  const summary = { total: candidates.length, covered: 0, pendingReview: 0, uncertain: 0,
    readback: ready ? 'complete' : 'unavailable' };
  // The saved transcript cannot distinguish same-body duplicates at the same
  // second. Never use a single persisted line to confirm multiple messages.
  const counts = new Map();
  const keys = candidates.map(c => {
    const id = bodyKey(c.sessionKey, c.ms, c.text);
    counts.set(id, (counts.get(id) ?? 0) + 1);
    return id;
  });
  const receipts = candidates.map((c, i) => {
    const id = keys[i];
    const uncertain = !ready || c.redacted || counts.get(id) !== 1;
    const matches = uncertain ? [] : [...(indexed.get(id) ?? [])];
    const state = uncertain ? 'uncertain' : matches.length ? 'covered' : 'pendingReview';
    summary[state]++;
    return { fingerprint: hash([owner, c.key]), state, matches };
  });
  return { summary, receipts };
}

export function segmentWechat(thread, lines, maxLines, stats, checkpoint) {
  const parts = [];
  let part;
  for (const { at, line, key } of lines) {
    const ms = Date.parse(at);
    if (checkpoint && (ms < checkpoint.floor || checkpoint.seen[key])) continue;
    if (line.length > 1800) { stats.oversized++; continue; }
    if (!part || part.startAt.slice(0, 10) !== at.slice(0, 10) ||
        part.messageKeys.length >= maxLines || part.transcript.length + line.length + 1 > 1800) {
      part = { ...thread, startAt: at, endAt: at, transcript: '', messageKeys: [] };
      parts.push(part);
    }
    part.endAt = at;
    part.transcript += (part.transcript ? '\n' : '') + line;
    part.messageKeys.push([key, ms]);
  }
  return parts;
}

export function confirmedWindow(wechat, extractedIds, validEvidenceIds, validInteractionIds) {
  const checkpoint = wechat.checkpoint;
  if (!checkpoint?.owner) return checkpoint;
  const seen = { ...checkpoint.seen };
  for (const thread of wechat.threads) {
    if (extractedIds.has(thread._evidenceId) && validEvidenceIds.has(thread._evidenceId) &&
        validInteractionIds.has(thread._interactionId)) {
      for (const [key, at] of thread.messageKeys) seen[key] = at;
    }
  }
  return { ...checkpoint, seen };
}
