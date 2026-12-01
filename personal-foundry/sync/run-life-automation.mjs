#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  DEFAULT_COMPANY_GATEWAY_URL,
  DEFAULT_PERSONAL_GATEWAY_URL,
  formatBeijingIso,
} from './sync-personal-life.mjs';

const execFileAsync = promisify(execFile);

const SELF_FEISHU_USER_ID = process.env.PERSONAL_SELF_FEISHU_USER_ID || 'ou_4b8ba6507b5ea5139fd994fe470d47e0';
const VALID_JOBS = new Set([
  'sync-life-ops',
  'process-alerts',
  'meeting-reminder',
  'subs-alert',
  'morning-brief',
  'media-fullrun',
  'media-hunt',
  'media-nightly',
  'pansou-audit',
]);

function sha256Hex(val) {
  return createHash('sha256').update(String(val)).digest('hex');
}

function cleanText(raw, maxLen = 600) {
  if (!raw) return null;
  const s = String(raw).replace(/\s+/g, ' ').trim();
  if (!s) return null;
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

// Standalone operational source readers (decoupled from PersonalLife Social CRM ontology!)
function mapLegacySubStatus(raw) {
  const map = {
    keep: 'active', active: 'active', watch: 'watch',
    cancel_pending: 'cancel_pending', payment_failed: 'payment_failed',
    paused: 'paused', cancelled: 'cancelled', resolved: 'resolved', done: 'resolved',
  };
  return map[String(raw ?? 'active').toLowerCase()] ?? 'watch';
}

async function readSubscriptionsLedger(ledgerPath) {
  if (!ledgerPath || !existsSync(ledgerPath)) return [];
  const doc = JSON.parse(await readFile(ledgerPath, 'utf8'));
  const mutePatterns = Array.isArray(doc.mail_mute_patterns) ? doc.mail_mute_patterns : [];
  const out = [];
  for (const it of doc.items ?? []) {
    const rawId = String(it.id || it.service || '').trim();
    if (!rawId) continue;
    const service = String(it.service ?? rawId).trim();
    const matchedMute = mutePatterns.find(mp => {
      const p = String(mp.pattern ?? '').toLowerCase();
      return (p.includes('bybit') && service.toLowerCase().includes('bybit')) ||
        (p.includes('cursor') && service.toLowerCase().includes('cursor'));
    });
    const priority = ['P0', 'P1', 'P2'].includes(it.priority) ? it.priority : 'normal';
    out.push({
      id: rawId,
      name: service.slice(0, 180),
      status: mapLegacySubStatus(it.status),
      amountText: it.amount ? String(it.amount).slice(0, 200) : undefined,
      billingCycle: it.cycle ? String(it.cycle).slice(0, 120) : undefined,
      nextDueText: (it.due_date || it.next_due) ? String(it.due_date || it.next_due).slice(0, 200) : undefined,
      priority,
      muted: Boolean(it.muted),
      mutePattern: matchedMute?.pattern ? String(matchedMute.pattern).slice(0, 200) : undefined,
      why: cleanText(it.why, 600),
      recommendedAction: cleanText(it.action, 400),
    });
  }
  for (const mp of mutePatterns) {
    const pat = String(mp.pattern ?? '').trim();
    if (!pat) continue;
    if (pat.toLowerCase().includes('cursor') && !out.some(x => x.id === 'cursor-muted')) {
      out.push({
        id: 'cursor-muted',
        name: 'Cursor 订阅（已静音扣款提醒）',
        status: 'resolved',
        priority: 'normal',
        muted: true,
        mutePattern: pat,
        why: cleanText(mp.reason ?? '用户确认 Cursor 扣款不再提醒', 400),
      });
    }
  }
  return out;
}

async function readQuarkTrackerShows(showsJsonPath) {
  if (!showsJsonPath || !existsSync(showsJsonPath)) return [];
  try {
    const doc = JSON.parse(await readFile(showsJsonPath, 'utf8'));
    const shows = Array.isArray(doc) ? doc : (doc.shows ?? []);
    return shows
      .filter(s => s && (s.id || s.name))
      .map(s => {
        const rawId = String(s.id || s.name).trim();
        const isTracking = s.active !== false;
        const note = cleanText(s.note, 6000) ?? undefined;
        const lowerNote = String(s.note ?? '').toLowerCase();
        const isVariety = /综艺|真人秀|第\d+期/.test(String(s.note ?? ''));
        const isAnime = /动漫|动画|番剧/.test(String(s.note ?? ''));
        const isDoc = /纪录片/.test(String(s.note ?? ''));
        const mediaKind = isVariety ? 'variety' : isAnime ? 'anime' : isDoc ? 'documentary' : 'tv_series';
        const watchStatus = isTracking
          ? 'tracking'
          : /删除|停追|停止追踪/.test(String(s.note ?? ''))
            ? 'dropped'
            : /完结|大结局|已齐|全集已入库/.test(lowerNote)
              ? 'completed'
              : 'paused';
        const trackedSeasons = Array.isArray(s.track_seasons)
          ? s.track_seasons.map(x => String(x)).filter(Boolean).slice(0, 20)
          : undefined;
        const progressMatch = String(s.note ?? '').match(/(?:S\d+[^；。，\n]{0,40}(?:已入库|完结|大结局)|E\d+-E\d+[^；。，\n]{0,20}|第\d+-?\d*期[^；。，\n]{0,20})/);
        return {
          id: rawId,
          title: cleanText(s.name ?? rawId, 200),
          originalTitle: cleanText(s.en_name, 200) ?? undefined,
          mediaKind,
          watchStatus,
          isTracking,
          driveBasePath: cleanText(s.drive_base, 400) ?? undefined,
          trackedSeasons,
          currentProgress: progressMatch ? cleanText(progressMatch[0], 120) : undefined,
          notes: note,
        };
      });
  } catch {
    return [];
  }
}

async function readQuarkTrackerStats(showsJsonPath) {
  const shows = await readQuarkTrackerShows(showsJsonPath);
  return { activeShows: shows.filter(s => s.isTracking).length, totalShows: shows.length };
}

function makeCleanKey(prefix, raw) {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (cleaned && /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(cleaned)) {
    return cleaned;
  }
  return `${prefix}-${sha256Hex(String(raw ?? '')).slice(0, 18)}`;
}

// ---------------------------------------------------------------------------
// Job 0: sync-life-ops (SSOT-Safe Subscriptions Seed + MediaWatchItem Sync -> PersonalLife Ontology)
// ---------------------------------------------------------------------------

async function runSyncLifeOps(opts, personalClient) {
  const [subItems, mediaShows, existingSubsRes] = await Promise.all([
    readSubscriptionsLedger(opts.subsLedgerPath),
    readQuarkTrackerShows(opts.showsJsonPath),
    personalClient.fn('ListSubscriptions', { includeMuted: true }).catch(() => ({ items: [] })),
  ]);

  const existingSubKeys = new Set(
    (existingSubsRes?.items ?? []).flatMap(s => [s.id, s.dedupeKey].filter(Boolean)),
  );
  const missingSubs = subItems.filter(it => {
    const dk = makeCleanKey('sub', it.id);
    return !existingSubKeys.has(dk) && !existingSubKeys.has(`sub-${dk}`);
  });

  if (opts.mode === 'dry-run') {
    return {
      status: 'ok',
      job: 'sync-life-ops',
      mode: 'dry-run',
      existingOntologySubscriptions: (existingSubsRes?.items ?? []).length,
      missingSubscriptionsToSeed: missingSubs.length,
      mediaShowsCandidateCount: mediaShows.length,
    };
  }

  let subscriptionsSeeded = 0;
  for (const it of missingSubs) {
    const dk = makeCleanKey('sub', it.id);
    const payload = {
      dedupeKey: dk,
      serviceName: it.name,
      status: it.status,
      priority: it.priority,
      muted: Boolean(it.muted),
      basisKind: 'observed',
      accessScope: 'PRIVATE',
    };
    if (it.amountText) payload.amountText = it.amountText;
    if (it.billingCycle) payload.billingCycle = it.billingCycle;
    if (it.nextDueText) payload.nextDueText = it.nextDueText;
    if (it.mutePattern) payload.mutePattern = it.mutePattern;
    if (it.why) payload.why = it.why;
    if (it.recommendedAction) payload.recommendedAction = it.recommendedAction;

    await personalClient.action(
      'UpsertSubscription',
      `sync-sub-${dk}-${sha256Hex(JSON.stringify(payload)).slice(0, 12)}`,
      payload,
    );
    subscriptionsSeeded += 1;
  }

  let mediaSynced = 0;
  for (const sh of mediaShows) {
    const dk = makeCleanKey('media', sh.id);
    const payload = {
      dedupeKey: dk,
      title: sh.title,
      mediaKind: sh.mediaKind,
      watchStatus: sh.watchStatus,
      isTracking: sh.isTracking,
      accessScope: 'PRIVATE',
    };
    if (sh.originalTitle) payload.originalTitle = sh.originalTitle;
    if (sh.driveBasePath) payload.driveBasePath = sh.driveBasePath;
    if (sh.trackedSeasons && sh.trackedSeasons.length > 0) payload.trackedSeasons = sh.trackedSeasons;
    if (sh.currentProgress) payload.currentProgress = sh.currentProgress;
    if (sh.notes) payload.notes = sh.notes;

    await personalClient.action(
      'UpsertMediaWatchItem',
      `sync-media-${dk}-${sha256Hex(JSON.stringify(payload)).slice(0, 12)}`,
      payload,
    );
    mediaSynced += 1;
  }

  return {
    status: 'ok',
    job: 'sync-life-ops',
    mode: 'apply',
    existingOntologySubscriptions: (existingSubsRes?.items ?? []).length,
    subscriptionsSeeded,
    mediaSynced,
  };
}

// ---------------------------------------------------------------------------
// Job 0B: process-alerts (Bridge Foundry Native Machinery Dwell Notifications -> Feishu)
// ---------------------------------------------------------------------------

async function runProcessAlerts(opts, personalClient, nowDate) {
  const res = await personalClient.service('process_notifications', { unread: true, limit: 20 });
  const items = Array.isArray(res?.items) ? res.items : [];
  if (items.length === 0) {
    return { status: 'ok', job: 'process-alerts', silent: true, unreadCount: 0 };
  }

  const lines = [`🔔 **PersonalLife 自动治理提醒（${items.length} 条未读流程告警）**`, ''];
  for (const n of items) {
    const refLabel = n.object ? `${n.object.type}/${n.object.id}` : 'unknown';
    const procLabel = n.process?.type ? `${n.process.type}→${n.process.to ?? '*'}` : 'process';
    const msg = n.message || '状态停留超时，请核查处理';
    lines.push(`- **[${procLabel}]** \`${refLabel}\`\n  · ${msg}`);
  }

  const dk = `procalert-${formatBeijingIso(nowDate).slice(0, 10)}-${sha256Hex(items.map(x => x.id).sort().join(',')).slice(0, 12)}`;
  const delivery = await dispatchSelfNotification(personalClient, {
    dedupeKey: dk,
    title: `PersonalLife 流程告警（${items.length} 条）`,
    markdown: lines.join('\n'),
    dryRun: opts.mode === 'dry-run',
  });

  let markedRead = 0;
  if (opts.mode === 'apply' && delivery.dispatched) {
    for (const n of items) {
      if (!n?.id) continue;
      await personalClient.service('read_process_notification', { id: n.id }).catch(() => null);
      markedRead += 1;
    }
  }

  return {
    status: 'ok',
    job: 'process-alerts',
    silent: false,
    unreadCount: items.length,
    markedRead,
    delivery,
  };
}

function buildExecEnv() {
  const home = homedir();
  const extraPaths = [
    join(home, '.local', 'bin'),
    join(home, '.nvm', 'versions', 'node', 'v24.11.1', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(home, '.hermes', 'node', 'bin'),
  ];
  const merged = [...new Set([...(process.env.PATH ?? '').split(':').filter(Boolean), ...extraPaths])].join(':');
  return {
    ...process.env,
    HOME: process.env.HOME || home,
    PATH: merged,
    GOOGLE_WORKSPACE_CLI_KEYRING_BACKEND: 'file',
    LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1',
    LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1',
  };
}

async function runCmd(cmd, args, timeoutMs = 120_000) {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      env: buildExecEnv(),
    });
    return { ok: true, code: 0, stdout: stdout ?? '', stderr: stderr ?? '' };
  } catch (err) {
    return {
      ok: false,
      code: typeof err?.code === 'number' ? err.code : 1,
      stdout: err?.stdout ?? '',
      stderr: err?.stderr ?? (err instanceof Error ? err.message : String(err)),
    };
  }
}

function parseJsonTail(raw) {
  if (!raw) return {};
  const s = String(raw).trim();
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return {};
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return {}; }
}

function resolveToken(homeDir, explicit, envKey) {
  if (explicit?.trim()) return explicit.trim();
  if (process.env[envKey]?.trim()) return process.env[envKey].trim();
  const p = join(homeDir, 'tokens.json');
  if (existsSync(p)) {
    const doc = JSON.parse(readFileSync(p, 'utf8'));
    const tok = doc?.tokens?.operator?.token ?? doc?.tokens?.['schedule-sync']?.token ?? null;
    if (typeof tok === 'string' && tok.length >= 16) return tok;
  }
  return null;
}

function createClient(url, token) {
  const base = url.replace(/\/+$/, '');
  async function call(path, body) {
    const res = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data };
  }
  return {
    call,
    async fn(name, input = {}) {
      const res = await call('/ontology/functions', { function: name, input });
      if (res.status !== 200) throw new Error(`fn(${name}) HTTP ${res.status}: ${JSON.stringify(res.data)}`);
      return res.data;
    },
    async action(name, requestId, input) {
      const res = await call('/ontology/actions', { action: name, requestId, input });
      if (res.status !== 200) throw new Error(`action(${name}) HTTP ${res.status}: ${JSON.stringify(res.data)}`);
      return res.data;
    },
    async service(name, input = {}) {
      const res = await call(`/ontology/services/${name}`, input);
      if (res.status !== 200) throw new Error(`service(${name}) HTTP ${res.status}: ${JSON.stringify(res.data)}`);
      return res.data;
    },
    async ingestEvidence(rows, observedAt) {
      if (!Array.isArray(rows) || rows.length === 0) return { submitted: 0, state: 'skipped_empty' };
      const batchId = `batch-${sha256Hex(JSON.stringify(rows)).slice(0, 24)}`;
      const res = await call('/ingest/streams/PersonalLife/EvidenceStreamSource/subs-billing-evidence', {
        batchId,
        mode: 'stream',
        observedAt,
        rows,
        deleted: [],
      });
      if (res.status !== 202 && res.status !== 200) {
        throw new Error(`ingestEvidence HTTP ${res.status}: ${JSON.stringify(res.data)}`);
      }
      const txId = res.data?.id;
      const deadline = Date.now() + 10_000;
      while (txId && Date.now() < deadline) {
        const st = await call('/ontology/services/index_status', { id: txId });
        if (st.status === 200 && st.data?.state === 'applied') return { submitted: rows.length, txId, state: 'applied' };
        if (st.status === 200 && st.data?.state === 'failed') throw new Error(`Evidence ingest failed: ${st.data?.error}`);
        await new Promise(r => setTimeout(r, 150));
      }
      return { submitted: rows.length, txId, state: 'pending_indexer' };
    },
  };
}

async function dispatchSelfNotification(personalClient, { dedupeKey, title, markdown, dryRun }) {
  if (dryRun) {
    return { mode: 'dry-run', dispatched: false, dedupeKey, title, preview: markdown.slice(0, 600) };
  }
  const refObj = await personalClient.action(
    'RequestSelfSync',
    `self-notify-${dedupeKey}`,
    {
      syncRecordId: dedupeKey,
      title: title.slice(0, 140),
      connector: 'feishu_im',
      operation: 'self_notify',
      targetSummary: `本人飞书自提醒：${title}`.slice(0, 200),
      payloadJson: JSON.stringify({
        userId: SELF_FEISHU_USER_ID,
        markdown: markdown.slice(0, 7200),
      }),
      accessScope: 'PRIVATE',
    },
  );
  return { mode: 'apply', dispatched: true, dispatchId: refObj.id, dedupeKey, title };
}

async function loadJsonState(path, fallback) {
  if (!existsSync(path)) return fallback;
  try { return JSON.parse(await readFile(path, 'utf8')); } catch { return fallback; }
}

async function saveJsonState(path, data) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp.${process.pid}`;
  await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, path);
}

// ---------------------------------------------------------------------------
// Job 1: meeting-reminder (15-min pre-meeting alert + Social CRM "见面小抄")
// ---------------------------------------------------------------------------

async function runMeetingReminder(opts, personalClient, nowDate) {
  const startIso = formatBeijingIso(nowDate.getTime());
  const horizonIso = formatBeijingIso(nowDate.getTime() + 25 * 60_000);
  const res = await runCmd('lark-cli', [
    'calendar', '+agenda', '--start', startIso, '--end', horizonIso, '--as', 'user', '--format', 'json',
  ], 45_000);
  if (!res.ok) {
    return { status: 'error', job: 'meeting-reminder', error: res.stderr.slice(0, 240) };
  }
  const parsed = parseJsonTail(res.stdout);
  const events = Array.isArray(parsed?.data) ? parsed.data : (parsed?.data?.items ?? []);
  const nowMs = nowDate.getTime();
  const minMs = nowMs + 5 * 60_000;
  const maxMs = nowMs + 20 * 60_000;

  const upcoming = [];
  for (const ev of events) {
    if (ev?.status === 'cancelled' || ev?.status === 'declined') continue;
    const rawStart = ev?.start_time?.datetime ?? (ev?.start_time?.timestamp ? Number(ev.start_time.timestamp) * 1000 : null);
    if (!rawStart) continue;
    const sMs = typeof rawStart === 'number' ? rawStart : Date.parse(rawStart);
    if (!Number.isFinite(sMs) || sMs < minMs || sMs > maxMs) continue;
    const mins = Math.max(1, Math.floor((sMs - nowMs) / 60_000));
    const when = formatBeijingIso(sMs).slice(11, 16);
    const loc = ev?.location?.name ? `｜${ev.location.name}` : '';
    const firstDesc = String(ev?.description ?? '').split(/\r?\n/).find(l => l.trim())?.trim()?.slice(0, 90) ?? '';
    upcoming.push({
      eventId: String(ev?.event_id ?? ''),
      startMs: sMs,
      summary: String(ev?.summary ?? '日程'),
      line: `⏰ **${mins} 分钟后（${when}）**｜${ev?.summary ?? '日程'}${loc}${firstDesc ? `\n  · ${firstDesc}` : ''}`,
    });
  }

  if (upcoming.length === 0) {
    return { status: 'ok', job: 'meeting-reminder', silent: true, upcomingCount: 0 };
  }

  const deliveries = [];
  let cachedEvents = null;
  for (const item of upcoming) {
    let enrichedMd = item.line;
    try {
      if (!cachedEvents) {
        const listed = await personalClient.fn('ListEvents', { includeCancelled: false });
        cachedEvents = listed?.items ?? [];
      }
      const matchedEvent = cachedEvents.find(
        ev =>
          (item.eventId && ev.externalCalendarEventId === item.eventId) ||
          (item.summary && ev.title && (ev.title.includes(item.summary) || item.summary.includes(ev.title))),
      );
      if (matchedEvent) {
        const impact = await personalClient.fn('AnalyzeEventContextAndImpact', {
          eventId: matchedEvent.id,
        });
        const extra = [];
        const v = impact.event?.venue;
        if (v?.placeName) {
          const addr = [v.area, v.address].filter(Boolean).join(' · ');
          const note = v.notes ? `｜${v.notes}` : '';
          extra.push(`📍 **地点**：${v.placeName}${addr ? `（${addr}）` : ''}${note}`);
        } else if (impact.event?.locationText) {
          extra.push(`📍 **地点**：${impact.event.locationText}（状态：${impact.event.locationStatus}）`);
        }
        extra.push(`🧭 **活动性质**：${impact.inferredNature}${impact.matter ? `｜关联事项：${impact.matter.title}` : ''}`);
        const nonSelf = (impact.participantsWithRelationships ?? []).filter(p => !p.isSelf);
        if (nonSelf.length > 0) {
          extra.push('🤝 **参与人多语境关系**');
          for (const p of nonSelf.slice(0, 5)) {
            const relSummary =
              (p.relationships ?? [])
                .map(r => `${r.relationshipType}@${r.contextScope}`)
                .join('、') || '已关联参与人';
            extra.push(`- **${p.name}**（${relSummary}）`);
          }
        }
        if (extra.length > 0) {
          enrichedMd = `${item.line}\n\n${extra.join('\n')}`;
        }
      }
    } catch {
      // Non-fatal
    }

    const dk = `mrem-${sha256Hex(`${item.eventId}@${item.startMs}`).slice(0, 16)}`;
    deliveries.push(await dispatchSelfNotification(personalClient, {
      dedupeKey: dk,
      title: `会前提醒：${item.summary}`,
      markdown: enrichedMd,
      dryRun: opts.mode === 'dry-run',
    }));
  }
  return { status: 'ok', job: 'meeting-reminder', silent: false, upcomingCount: upcoming.length, deliveries };
}

// ---------------------------------------------------------------------------
// Job 2: subs-alert (Ontology-Backed Subscription Alert Task -> self_notify)
// ---------------------------------------------------------------------------

async function runSubsAlert(opts, personalClient, nowDate) {
  let items = [];
  let sourceMode = 'ontology';
  try {
    const subRes = await personalClient.fn('ListSubscriptions', { includeMuted: true });
    if (Array.isArray(subRes?.items) && subRes.items.length > 0) {
      items = subRes.items.map(s => ({
        id: s.id,
        revision: s.revision,
        dedupeKey: s.dedupeKey,
        name: s.serviceName ?? s.title,
        status: s.status,
        amountText: s.amountText,
        billingCycle: s.billingCycle,
        nextDueText: s.nextDueText,
        priority: s.priority,
        muted: Boolean(s.muted),
        mutePattern: s.mutePattern,
        why: s.why,
        recommendedAction: s.recommendedAction,
      }));
    }
  } catch {
    // Fallback to legacy JSON ledger if ontology unavailable
  }
  if (items.length === 0) {
    sourceMode = 'legacy_json_fallback';
    items = await readSubscriptionsLedger(opts.subsLedgerPath);
  }
  const statePath = join(opts.personalHomeDir, 'state', 'subs-alert-state.json');
  const state = await loadJsonState(statePath, {});
  const today = formatBeijingIso(nowDate).slice(0, 10);

  const lines = [];
  const pending = items.filter(i => !i.muted && (i.status === 'cancel_pending' || i.status === 'payment_failed'));
  const watching = items.filter(
    i => !i.muted && i.status === 'watch' && i.recommendedAction && !/^无(?:$|（|\()/.test(i.recommendedAction.trim()),
  );

  if (pending.length > 0) {
    lines.push('🔴 **订阅待处理（PersonalLife Ontology 订阅台账）**');
    for (const it of pending) {
      const rec = state[it.id] ?? { first: today, n: 0 };
      if (rec.last !== today) {
        rec.n += 1;
        rec.last = today;
      }
      state[it.id] = rec;
      lines.push(
        `- **${it.name}** — ${it.amountText ?? ''}／${it.billingCycle ?? ''}（${it.priority}）` +
        `${it.nextDueText ? `｜到期：${it.nextDueText}` : ''}\n` +
        `  · 原因：${it.why ?? '—'}\n` +
        `  · 动作：${it.recommendedAction ?? '请核查处理'}\n` +
        `  · 已提醒第 ${rec.n} 天`,
      );
    }
  }

  const watchLines = [];
  for (const it of watching) {
    const key = `watch:${it.id}`;
    const rec = state[key] ?? { first: today, n: 0 };
    if (rec.last !== today) {
      rec.n += 1;
      rec.last = today;
    }
    state[key] = rec;
    if (rec.n % 3 === 1) {
      watchLines.push(`- ${it.name}：${it.recommendedAction}`);
    }
  }
  if (watchLines.length > 0) {
    lines.push('\n🟡 **顺带核对**', ...watchLines);
  }

  const muteRegexes = [/(aliyun|阿里云|阿里雲|google\s*ai|g1ai|google\s*one)/i];
  for (const it of items) {
    if (it.muted && it.mutePattern) {
      try { muteRegexes.push(new RegExp(it.mutePattern, 'i')); } catch { /* ignore */ }
    }
  }

  const bridgePath = process.env.MDN_GWS_BRIDGE_PATH ||
    join(homedir(), '.hermes', 'skills', 'productivity', 'google-workspace', 'scripts', 'gws_bridge.py');
  const failHits = [];
  const flaggedSubscriptionIds = [];
  const observedIso = formatBeijingIso(nowDate);
  const matchOntologySub = combinedText => {
    if (sourceMode !== 'ontology') return null;
    const lower = combinedText.toLowerCase();
    for (const it of items) {
      if (it.muted || it.status === 'cancelled' || it.status === 'resolved' || !it.revision) continue;
      const tokens = String(`${it.name} ${it.dedupeKey ?? ''}`)
        .toLowerCase()
        .split(/[^a-z0-9\u4e00-\u9fa5]+/)
        .filter(t => t.length >= 3 && !['sub', 'card', 'vps', 'app', 'pro', 'plus', 'com', 'api'].includes(t));
      if (tokens.some(tok => lower.includes(tok))) return it;
    }
    return null;
  };
  if (!opts.skipGmail && existsSync(bridgePath)) {
    const q = 'newer_than:1d (subject:(Payment Failed OR declined OR 扣款失败 OR 欠费 OR 账单 OR 賬單) OR "payment failed" OR "unsuccessful")';
    const listRes = await runCmd('python3', [
      bridgePath, 'gmail', 'users', 'messages', 'list',
      '--params', JSON.stringify({ userId: 'me', q, maxResults: 8 }),
    ], 45_000);
    if (listRes.ok) {
      const msgs = parseJsonTail(listRes.stdout)?.messages ?? [];
      for (const m of msgs.slice(0, 8)) {
        if (!m?.id) continue;
        const metaRes = await runCmd('python3', [
          bridgePath, 'gmail', 'users', 'messages', 'get',
          '--params', JSON.stringify({ userId: 'me', id: m.id, format: 'metadata', metadataHeaders: ['Subject', 'From', 'Date'] }),
        ], 30_000);
        if (!metaRes.ok) continue;
        const headers = parseJsonTail(metaRes.stdout)?.payload?.headers ?? [];
        const getH = name => headers.find(h => h.name === name)?.value ?? '';
        const subj = getH('Subject');
        const frm = getH('From');
        const combined = `${frm} ${subj}`;
        if (muteRegexes.some(re => re.test(combined))) continue;
        if (/(failed|unsuccessful|declined|失败|拒絕|欠费|past due|停服|释放预警)/i.test(subj) &&
            /(pay|billing|card|invoice|扣|账单|賬單|stripe|dmit|x\.com|apple|openai)/i.test(combined)) {
          failHits.push(`- [${getH('Date').slice(0, 16)}] ${frm.slice(0, 40)}｜${subj}`);
          const matchedSub = matchOntologySub(combined);
          if (opts.mode === 'apply' && matchedSub && matchedSub.status !== 'payment_failed') {
            try {
              const evId = `ev-subfail-${sha256Hex(String(m.id)).slice(0, 14)}`;
              const excerpt = cleanText(`[Gmail 扣费告警] ${frm}｜${subj}`, 900) ?? subj;
              await personalClient.ingestEvidence(
                [
                  {
                    id: evId,
                    title: `邮件扣费告警：${subj.slice(0, 120)}`,
                    dedupeKey: evId,
                    sourceRef: {
                      sourceSystem: 'gmail',
                      externalId: String(m.id),
                      locator: `gmail://messages/${m.id}`,
                      capturedAt: observedIso,
                    },
                    excerpt,
                    excerptHash: sha256Hex(excerpt),
                    observedAt: observedIso,
                    status: 'active',
                    accessScope: 'PRIVATE',
                    recordedAt: observedIso,
                    updatedAt: observedIso,
                  },
                ],
                observedIso,
              );
              await personalClient.action(
                'FlagSubscriptionPaymentFailure',
                `subfail-${matchedSub.id}-${sha256Hex(String(m.id)).slice(0, 10)}`,
                {
                  subscription: { type: 'Subscription', id: matchedSub.id },
                  expectedRevision: matchedSub.revision,
                  failureDetail: `${frm.slice(0, 60)}｜${subj.slice(0, 180)}`,
                  priority: 'P0',
                  evidenceRefs: [{ type: 'Evidence', id: evId }],
                },
              );
              matchedSub.status = 'payment_failed';
              matchedSub.revision += 1;
              flaggedSubscriptionIds.push(matchedSub.id);
            } catch {
              // Non-fatal writeback error; still alert user via Feishu
            }
          }
        }
      }
    }
  }
  if (failHits.length > 0) {
    lines.push('\n🚨 **近 24h 新扣费失败/欠费邮件**', ...failHits);
  }

  if (opts.mode === 'apply') await saveJsonState(statePath, state);

  if (lines.length === 0) {
    return { status: 'ok', job: 'subs-alert', sourceMode, silent: true, subscriptionsChecked: items.length, flaggedSubscriptionIds };
  }

  const dk = `subs-${today}-${sha256Hex(lines.join('\n')).slice(0, 10)}`;
  const delivery = await dispatchSelfNotification(personalClient, {
    dedupeKey: dk,
    title: `订阅台账提醒（${today}）`,
    markdown: lines.join('\n'),
    dryRun: opts.mode === 'dry-run',
  });
  return { status: 'ok', job: 'subs-alert', sourceMode, silent: false, subscriptionsChecked: items.length, flaggedSubscriptionIds, delivery };
}

// ---------------------------------------------------------------------------
// Job 3: morning-brief (Dual-Ontology Daily 08:00 Brief)
// ---------------------------------------------------------------------------

async function runMorningBrief(opts, personalClient, companyClient, nowDate) {
  const today = formatBeijingIso(nowDate).slice(0, 10);
  const startIso = `${today}T00:00:00+08:00`;
  const endIso = formatBeijingIso(Date.parse(startIso) + 48 * 3600_000);

  const [
    personalBriefing,
    personalPendingSyncs,
    ontologySubs,
    ontologyMedia,
    unreadProcNotifs,
    companyOverview,
    companyDecisions,
    companyPendingDispatches,
    calRes,
    taskRes,
  ] = await Promise.all([
    personalClient.fn('GetPersonalDailyBriefing', { referenceTime: formatBeijingIso(nowDate) }),
    personalClient.fn('ListExternalSyncRecords', { status: 'pending_approval' }),
    personalClient.fn('ListSubscriptions', { includeMuted: true }).catch(() => null),
    personalClient.fn('ListMediaWatchItems', { trackingOnly: true }).catch(() => null),
    personalClient.service('process_notifications', { unread: true, limit: 10 }).catch(() => null),
    companyClient ? companyClient.fn('GetExecutiveOverview', { withinDays: 7 }).catch(() => null) : Promise.resolve(null),
    companyClient ? companyClient.fn('ListPendingDecisions', {}).catch(() => null) : Promise.resolve(null),
    companyClient ? companyClient.fn('ListExternalDispatches', { status: 'pending_approval' }).catch(() => null) : Promise.resolve(null),
    runCmd('lark-cli', ['calendar', '+agenda', '--start', startIso, '--end', endIso, '--as', 'user', '--format', 'json'], 45_000),
    runCmd('lark-cli', ['task', '+get-my-tasks', '--complete=false', '--as', 'user', '--format', 'json'], 45_000),
  ]);

  const subsItems =
    ontologySubs && Array.isArray(ontologySubs.items) && ontologySubs.items.length > 0
      ? ontologySubs.items.map(s => ({
          name: s.serviceName ?? s.title,
          status: s.status,
          muted: Boolean(s.muted),
          recommendedAction: s.recommendedAction,
        }))
      : await readSubscriptionsLedger(opts.subsLedgerPath);
  const quarkStats =
    ontologyMedia && typeof ontologyMedia.trackingCount === 'number' && ontologyMedia.trackingCount > 0
      ? { activeShows: ontologyMedia.trackingCount, totalShows: ontologyMedia.count }
      : await readQuarkTrackerStats(opts.showsJsonPath);

  const calEvents = calRes.ok ? (Array.isArray(parseJsonTail(calRes.stdout)?.data) ? parseJsonTail(calRes.stdout).data : []) : [];
  const openTasks = taskRes.ok ? (parseJsonTail(taskRes.stdout)?.data?.items ?? []) : [];

  const md = [`☀️ **每日晨间计划摘要｜${today}（双本体驱动）**`, ''];

  md.push('### 1. 今日与明日日程（飞书主日历）');
  if (calEvents.length === 0) {
    md.push('- 今明两天暂无排期日程');
  } else {
    for (const ev of calEvents.slice(0, 12)) {
      const t = ev?.start_time?.datetime ? ev.start_time.datetime.slice(5, 16).replace('T', ' ') : (ev?.start_time?.date ?? '');
      md.push(`- **${t}**｜${ev?.summary ?? '未命名日程'}`);
    }
  }

  md.push('', '### 2. 公司经营动态（MDNCompany Ontology）');
  if (companyOverview) {
    const oppCount =
      companyOverview.activeOpportunities?.count ??
      companyOverview.summary?.activeOpportunities ??
      companyOverview.counts?.activeOpportunities ??
      0;
    const decCount = companyDecisions?.count ?? companyOverview.pendingDecisions?.count ?? 0;
    const pendDisp = companyPendingDispatches?.count ?? 0;
    md.push(`- 活跃商机：**${oppCount}**｜待拍板决定：**${decCount}**｜待审批对外动作：**${pendDisp}**`);
    for (const d of (companyDecisions?.items ?? []).slice(0, 5)) {
      md.push(`  · [Decision] ${d.name}`);
    }
  } else {
    md.push('- （MDNCompany 暂未读取到摘要）');
  }

  md.push('', '### 3. 个人本体（PersonalOntology v1.2.0：事项 · 承诺 · 活动 · 订阅 · 追剧）');
  const candPrefs = personalBriefing.candidatePreferencesCount ?? 0;
  const candRels = personalBriefing.candidateRelationshipsCount ?? 0;
  const tbdEvents = personalBriefing.tbdLocationUpcomingEvents ?? [];
  md.push(
    `- 推进中事项：**${(personalBriefing.activeMatters ?? []).length}** 项｜我方待履约承诺：**${(personalBriefing.myDueCommitments ?? []).length}** 项｜等他人兑现：**${(personalBriefing.waitingOnOthersCommitments ?? []).length}** 项｜开放任务：**${(personalBriefing.openTasks ?? []).length}** 项｜待批外部动作：**${personalPendingSyncs.count ?? 0}**`,
  );
  const procAlerts = Array.isArray(unreadProcNotifs?.items) ? unreadProcNotifs.items : [];
  if (candPrefs > 0 || candRels > 0 || procAlerts.length > 0) {
    md.push(
      `- 待人工核验候选：偏好 **${candPrefs}** 项｜关系 **${candRels}** 项｜未读 Automate 流程告警：**${procAlerts.length}** 条`,
    );
  }
  for (const al of procAlerts.slice(0, 4)) {
    md.push(`  · [Automate] ${al.object?.type ?? 'Object'}/${al.object?.id ?? ''}：${al.message ?? '状态停留超时'}`);
  }
  for (const ev of tbdEvents.slice(0, 4)) {
    md.push(`  · [待定地点] ${ev.title}（${String(ev.startAt ?? '').slice(5, 16).replace('T', ' ')}｜locationStatus=tbd）`);
  }
  for (const m of (personalBriefing.activeMatters ?? []).slice(0, 4)) {
    md.push(`  · [事项] ${m.title}（状态：${m.status}）`);
  }
  for (const c of (personalBriefing.myDueCommitments ?? []).slice(0, 4)) {
    md.push(`  · [承诺->${c.promisedToName ?? '对方'}] ${c.title}${c.dueAt ? `（期限 ${String(c.dueAt).slice(5, 16).replace('T', ' ')}）` : ''}`);
  }
  for (const w of (personalBriefing.waitingOnOthersCommitments ?? []).slice(0, 4)) {
    md.push(`  · [等待<-${w.promisedByName ?? '对方'}] ${w.title}`);
  }

  const subAlerts = subsItems.filter(s => !s.muted && ['cancel_pending', 'payment_failed'].includes(s.status));
  md.push('', '### 4. 生活运维域（PersonalLife LifeOperations：订阅台账 / 夸克追剧）');
  md.push(`- 订阅台账待处理：**${subAlerts.length}** 项｜在追剧集：**${quarkStats.activeShows}** 部`);
  for (const s of subAlerts.slice(0, 4)) {
    md.push(`  · [订阅告警] ${s.name}（${s.status}）：${s.recommendedAction ?? ''}`);
  }

  md.push('', '### 5. 未完成飞书待办（前 8 项）');
  if (openTasks.length === 0) {
    md.push('- 暂无未完成飞书待办');
  } else {
    for (const t of openTasks.slice(0, 8)) {
      const due = t.due_at ? `（截止 ${String(t.due_at).slice(5, 10)}）` : '';
      md.push(`- ${t.summary}${due}`);
    }
  }

  const dk = `brief-${today}`;
  const delivery = await dispatchSelfNotification(personalClient, {
    dedupeKey: dk,
    title: `每日晨间计划摘要（${today}）`,
    markdown: md.join('\n'),
    dryRun: opts.mode === 'dry-run',
  });
  return { status: 'ok', job: 'morning-brief', silent: false, delivery };
}

// ---------------------------------------------------------------------------
// Jobs 4-7: Standalone Quark Tracker & Media Maintenance Tasks
//           (Completely decoupled from PersonalLife Social CRM!)
// ---------------------------------------------------------------------------

async function runMediaScriptJob(job, opts, personalClient, nowDate) {
  const home = homedir();
  const today = formatBeijingIso(nowDate).slice(0, 10);
  let cmd;
  let args;
  let title;

  if (job === 'media-fullrun') {
    cmd = 'bash';
    args = [join(home, '.hermes', 'scripts', 'tracker-full-run.sh')];
    title = `夸克追剧全量巡检（${today}）`;
  } else if (job === 'media-hunt') {
    cmd = 'python3';
    args = [join(home, '.hermes', 'scripts', 'quark-tracker-watch.py')];
    title = `夸克追剧缺集监测（${today}）`;
  } else if (job === 'media-nightly') {
    cmd = 'bash';
    args = [join(home, '.hermes', 'scripts', 'nightly-maintenance.sh')];
    title = `夜间影音维护汇总（${today}）`;
  } else {
    cmd = 'python3';
    args = [join(home, '.hermes', 'scripts', 'pansou-plugin-audit.py')];
    title = `PanSou 插件周审计（${today}）`;
  }

  let output = '';
  let exitCode = 0;
  if (opts.injectedScriptOutput !== undefined) {
    output = String(opts.injectedScriptOutput);
  } else {
    const res = await runCmd(cmd, args, 300_000);
    exitCode = res.code;
    output = String(res.stdout ?? '').trim();
    if (!res.ok && !output) {
      output = `❌ ${job} 执行失败（exit=${res.code}）：${String(res.stderr ?? '').slice(0, 400)}`;
    }
  }

  const trimmed = output.trim();
  if (!trimmed || trimmed === '[SILENT]') {
    return { status: 'ok', job, exitCode, silent: true };
  }

  const dk = `${job.slice(0, 12)}-${today}-${sha256Hex(trimmed).slice(0, 12)}`;
  const delivery = await dispatchSelfNotification(personalClient, {
    dedupeKey: dk,
    title,
    markdown: `🎬 **${title}**\n\n${trimmed.slice(0, 6500)}`,
    dryRun: opts.mode === 'dry-run',
  });
  return { status: 'ok', job, exitCode, silent: false, delivery };
}

function parseArgs(argv) {
  const home = homedir();
  const opts = {
    job: null,
    mode: 'dry-run',
    personalHomeDir: resolve(process.env.MDN_PERSONAL_HOME ?? join(home, '.mdn-personal')),
    personalGatewayUrl: process.env.PERSONAL_GATEWAY_URL ?? DEFAULT_PERSONAL_GATEWAY_URL,
    personalToken: null,
    companyHomeDir: resolve(process.env.MDN_COMPANY_HOME ?? join(home, '.mdn-company')),
    companyGatewayUrl: process.env.MDN_GATEWAY_URL ?? DEFAULT_COMPANY_GATEWAY_URL,
    companyToken: null,
    subsLedgerPath: join(home, '.hermes', 'state', 'subs-ledger.json'),
    showsJsonPath: join(home, 'tools', 'quark-tracker', 'shows.json'),
    skipGmail: false,
    nowIso: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--job') opts.job = String(argv[++i] ?? '').trim();
    else if (a === '--dry-run') opts.mode = 'dry-run';
    else if (a === '--apply') opts.mode = 'apply';
    else if (a === '--personal-home') opts.personalHomeDir = resolve(argv[++i] ?? '');
    else if (a === '--personal-gateway-url') opts.personalGatewayUrl = String(argv[++i] ?? DEFAULT_PERSONAL_GATEWAY_URL).trim();
    else if (a === '--personal-token') opts.personalToken = String(argv[++i] ?? '').trim();
    else if (a === '--company-home') opts.companyHomeDir = resolve(argv[++i] ?? '');
    else if (a === '--company-gateway-url') opts.companyGatewayUrl = String(argv[++i] ?? DEFAULT_COMPANY_GATEWAY_URL).trim();
    else if (a === '--company-token') opts.companyToken = String(argv[++i] ?? '').trim();
    else if (a === '--subs-ledger') opts.subsLedgerPath = resolve(argv[++i] ?? '');
    else if (a === '--shows-json') opts.showsJsonPath = resolve(argv[++i] ?? '');
    else if (a === '--skip-gmail') opts.skipGmail = true;
    else if (a === '--now') opts.nowIso = String(argv[++i] ?? '').trim();
    else if (!a.startsWith('--') && !opts.job) opts.job = a;
    else throw new Error(`未知参数: ${a}`);
  }
  if (!opts.job || !VALID_JOBS.has(opts.job)) {
    throw new Error(`必须指定合法 job（${[...VALID_JOBS].join(' | ')}），收到: ${opts.job}`);
  }
  return opts;
}

export async function runLifeAutomation(opts) {
  const nowDate = opts.nowIso ? new Date(opts.nowIso) : new Date();
  const personalToken = resolveToken(opts.personalHomeDir, opts.personalToken, 'PERSONAL_OPERATOR_TOKEN');
  if (!personalToken) throw new Error(`缺少 PersonalLife 令牌（检查 ${join(opts.personalHomeDir, 'tokens.json')}）`);
  const personalClient = createClient(opts.personalGatewayUrl, personalToken);

  const companyToken = resolveToken(opts.companyHomeDir, opts.companyToken, 'MDN_OPERATOR_TOKEN');
  const companyClient = companyToken ? createClient(opts.companyGatewayUrl, companyToken) : null;

  if (opts.job === 'sync-life-ops') return runSyncLifeOps(opts, personalClient);
  if (opts.job === 'process-alerts') return runProcessAlerts(opts, personalClient, nowDate);
  if (opts.job === 'meeting-reminder') return runMeetingReminder(opts, personalClient, nowDate);
  if (opts.job === 'subs-alert') return runSubsAlert(opts, personalClient, nowDate);
  if (opts.job === 'morning-brief') return runMorningBrief(opts, personalClient, companyClient, nowDate);
  return runMediaScriptJob(opts.job, opts, personalClient, nowDate);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runLifeAutomation(parseArgs(process.argv.slice(2)))
    .then(r => console.log(JSON.stringify(r, null, 2)))
    .catch(err => {
      console.error(err instanceof Error ? err.stack ?? err.message : String(err));
      process.exit(1);
    });
}
