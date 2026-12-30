#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { scanEventClock } from './event-clock.mjs';
import { verifyPersonalFlightArrivals } from './verify-flight-arrivals.mjs';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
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
import { ingestViaPipeline } from './personal-pipeline-ingest.mjs';
import { isClosedPersonalStatus, shouldExcludeFromPersonalLife } from './boundary-filter.mjs';

const execFileAsync = promisify(execFile);

const SELF_FEISHU_USER_ID = process.env.PERSONAL_SELF_FEISHU_USER_ID || 'ou_4b8ba6507b5ea5139fd994fe470d47e0';
const VALID_JOBS = new Set([
  'sync-life-ops',
  'process-alerts',
  'lifecycle-sweep',
  'event-clock',
  'flight-verify',
  'meeting-reminder',
  'subs-alert',
  'morning-brief',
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
  const release = await personalClient.release();
  const [subItems, mediaShows, existingSubsRes, existingMediaRes] = await Promise.all([
    readSubscriptionsLedger(opts.subsLedgerPath),
    readQuarkTrackerShows(opts.showsJsonPath),
    personalClient.fn('ListSubscriptions', { includeMuted: true }),
    personalClient.fn('ListMediaWatchItems'),
  ]);

  if (!Array.isArray(existingSubsRes?.items) || !Array.isArray(existingMediaRes?.items)) {
    throw new Error('PersonalLife readback did not return complete item lists');
  }
  const existingMedia = new Map(existingMediaRes.items.map(row => [row.dedupeKey, row]));
  if (existingMedia.size !== existingMediaRes.items.length || existingMedia.has(undefined)) {
    throw new Error('PersonalLife media readback contains ambiguous keys');
  }
  if (new Set(mediaShows.map(sh => makeCleanKey('media', sh.id))).size !== mediaShows.length) {
    throw new Error('Media source contains duplicate normalized keys');
  }
  const existingSubKeys = new Set(
    (existingSubsRes?.items ?? []).flatMap(s => [s.id, s.dedupeKey].filter(Boolean)),
  );
  const missingSubs = subItems.filter(it => {
    const dk = makeCleanKey('sub', it.id);
    return !existingSubKeys.has(dk) && !existingSubKeys.has(`sub-${dk}`);
  });

  const mediaPlan = mediaShows.map(sh => {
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

    const prior = existingMedia.get(dk);
    if (prior && (!Number.isSafeInteger(prior.revision) || prior.revision < 1)) {
      throw new Error('PersonalLife media readback is missing an object revision');
    }
    return { dk, payload, prior, changed: !prior || Object.entries(payload)
      .some(([key, value]) => JSON.stringify(value) !== JSON.stringify(prior[key])) };
  });
  const changedMedia = mediaPlan.filter(row => row.changed);
  await personalClient.expectRelease(release);
  if (opts.mode === 'dry-run') {
    return {
      status: 'ok',
      job: 'sync-life-ops',
      mode: 'dry-run',
      existingOntologySubscriptions: (existingSubsRes?.items ?? []).length,
      missingSubscriptionsToSeed: missingSubs.length,
      mediaShowsCandidateCount: mediaShows.length,
      mediaWritesPlanned: changedMedia.length,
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

    await personalClient.expectRelease(release);
    await personalClient.action(
      'UpsertSubscription',
      `sync-sub-v2-${sha256Hex(JSON.stringify([release, dk, payload])).slice(0, 48)}`,
      payload,
    );
    subscriptionsSeeded += 1;
  }

  let mediaSynced = 0;
  for (const { dk, payload, prior } of changedMedia) {
    await personalClient.expectRelease(release);
    await personalClient.action(
      'UpsertMediaWatchItem',
      `sync-media-v2-${sha256Hex(JSON.stringify([release, dk, prior?.revision ?? 0, payload])).slice(0, 48)}`,
      payload,
    );
    mediaSynced += 1;
  }
  await personalClient.expectRelease(release);

  return {
    status: 'ok',
    job: 'sync-life-ops',
    mode: 'apply',
    existingOntologySubscriptions: (existingSubsRes?.items ?? []).length,
    subscriptionsSeeded,
    mediaSynced,
    mediaUnchanged: mediaPlan.length - changedMedia.length,
  };
}

// ---------------------------------------------------------------------------
// Fresh Closed-Object Index & Lifecycle Sweep Helpers (Never resurface closed items)
// ---------------------------------------------------------------------------

function normTitleKey(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[\s\-_—–:：,，.。()（）【】[\]「」『』/|｜]+/g, '')
    .trim();
}

async function fetchClosedPersonalIndex(personalClient) {
  const queryType = async (type, select) => {
    const items = [];
    let cursor;
    for (let page = 0; page < 20; page += 1) {
      const res = await personalClient.call('/ontology/query', {
        query: { type, select, ...(cursor ? { cursor } : {}) },
      });
      if (res.status !== 200) break;
      const batch = res.data?.items ?? [];
      items.push(...batch);
      const next = res.data?.nextCursor ?? res.data?.cursor ?? null;
      if (!next || next === cursor || batch.length === 0) break;
      cursor = next;
    }
    return items;
  };

  const comms = await queryType('Commitment', ['id', 'status', 'isOpen']);
  const tasks = await queryType('Task', ['id', 'status', 'isOpen', 'dedupeKey', 'title']);
  const events = await queryType('Event', ['id', 'status', 'externalCalendarEventId', 'title']);
  const matters = await queryType('Matter', ['id', 'status', 'isOpen']);

  const closedObjectKeys = new Set();
  const closedFeishuTaskDedupeKeys = new Set();
  const closedTaskTitles = new Set();
  const closedFeishuEventIds = new Set();
  const closedEventTitles = new Set();

  for (const row of comms) {
    const c = row.properties ?? row;
    const id = row.ref?.id ?? c.id;
    if (isClosedPersonalStatus(c.status, c.isOpen)) {
      closedObjectKeys.add(`Commitment/${id}`);
    }
  }
  for (const row of tasks) {
    const t = row.properties ?? row;
    const id = row.ref?.id ?? t.id;
    if (isClosedPersonalStatus(t.status, t.isOpen)) {
      closedObjectKeys.add(`Task/${id}`);
      if (t.dedupeKey) closedFeishuTaskDedupeKeys.add(t.dedupeKey);
      if (t.title) closedTaskTitles.add(normTitleKey(t.title));
    }
  }
  for (const row of events) {
    const e = row.properties ?? row;
    const id = row.ref?.id ?? e.id;
    if (isClosedPersonalStatus(e.status)) {
      closedObjectKeys.add(`Event/${id}`);
      if (e.externalCalendarEventId) closedFeishuEventIds.add(e.externalCalendarEventId);
      if (e.title) closedEventTitles.add(normTitleKey(e.title));
    }
  }
  for (const row of matters) {
    const m = row.properties ?? row;
    const id = row.ref?.id ?? m.id;
    if (isClosedPersonalStatus(m.status, m.isOpen)) {
      closedObjectKeys.add(`Matter/${id}`);
    }
  }

  return {
    closedObjectKeys,
    closedFeishuTaskDedupeKeys,
    closedTaskTitles,
    closedFeishuEventIds,
    closedEventTitles,
  };
}

async function runLifecycleSweep(opts, personalClient, nowDate) {
  const apply = opts.mode === 'apply';
  const [eventSweep, closedIndex, unreadRes, staleBacklog] = await Promise.all([
    scanEventClock(personalClient, { now: nowDate.getTime() }),
    fetchClosedPersonalIndex(personalClient),
    personalClient.service('process_notifications', { unread: true, limit: 50 }).catch(() => ({ items: [] })),
    personalClient.fn('AnalyzeStaleBacklog', { referenceTime: formatBeijingIso(nowDate) }).catch(() => null),
  ]);

  const staleNotifs = (unreadRes?.items ?? []).filter(n => {
    const key = n?.object ? `${n.object.type}/${n.object.id}` : null;
    return key && closedIndex.closedObjectKeys.has(key);
  });
  let dismissedClosedNotifications = 0;
  if (apply) {
    for (const n of staleNotifs) {
      if (!n?.id) continue;
      await personalClient.service('read_process_notification', { id: n.id }).catch(() => null);
      dismissedClosedNotifications += 1;
    }
  }

  return {
    status: 'ok',
    job: 'lifecycle-sweep',
    mode: opts.mode,
    pastConfirmedEvents: eventSweep,
    staleNotificationsForClosedObjects: staleNotifs.length,
    dismissedClosedNotifications,
    staleBacklog: staleBacklog
      ? {
          overdueTaskCount: staleBacklog.overdueTaskCount,
          undatedStaleTaskCount: staleBacklog.undatedStaleTaskCount,
          pastConfirmedEventCount: staleBacklog.pastConfirmedEventCount,
          staleMatterCount: staleBacklog.staleMatterCount,
        }
      : null,
  };
}

// ---------------------------------------------------------------------------
// Job 0B: process-alerts (Bridge Foundry Native Machinery Dwell Notifications -> Feishu)
// ---------------------------------------------------------------------------

async function runProcessAlerts(opts, personalClient, nowDate) {
  const [res, closedIndex] = await Promise.all([
    personalClient.service('process_notifications', { unread: true, limit: 20 }),
    fetchClosedPersonalIndex(personalClient),
  ]);
  const rawItems = Array.isArray(res?.items) ? res.items : [];
  const staleClosedItems = [];
  const items = [];
  for (const n of rawItems) {
    const key = n?.object ? `${n.object.type}/${n.object.id}` : null;
    if (key && closedIndex.closedObjectKeys.has(key)) {
      staleClosedItems.push(n);
    } else {
      items.push(n);
    }
  }
  let autoDismissedClosed = 0;
  if (opts.mode === 'apply' && staleClosedItems.length > 0) {
    for (const n of staleClosedItems) {
      if (!n?.id) continue;
      await personalClient.service('read_process_notification', { id: n.id }).catch(() => null);
      autoDismissedClosed += 1;
    }
  }
  if (items.length === 0) {
    return {
      status: 'ok',
      job: 'process-alerts',
      silent: true,
      unreadCount: 0,
      autoDismissedClosed,
    };
  }

  const humanizePersonalAlert = async (n) => {
    const objType = n.object?.type || '';
    const objId = n.object?.id || '';
    const rawMsg = String(n.message || '').trim();
    if (objType === 'DataHealthCheck' || rawMsg.includes('[data_health:')) {
      const mQuar = /Quarantined rows for ontology (\S+) reached (\d+) \(critical threshold (\d+)\)/i.exec(rawMsg);
      if (mQuar) {
        return `- **个人数据隔离行偏多（严重）**：个人数据同步出现 **${mQuar[2]}** 条异常隔离记录（阈值 ${mQuar[3]}），建议在 Mac 上排查最新一次个人同步日志。`;
      }
      const mFail = /Pipeline ([^\s]+) has (\d+) recent failed build/i.exec(rawMsg);
      if (mFail) {
        return `- **个人数据流水线构建失败（预警）**：\`${mFail[1]}\` 最近有 **${mFail[2]}** 次构建失败，建议检查输入数据与日志。`;
      }
      const mStale = /STALE_DATA:\s*([^\s]+)/i.exec(rawMsg);
      if (mStale) {
        return `- **数据同步延迟**：\`${mStale[1]}\` 超过预期时间未更新，建议检查定时任务是否正常运行。`;
      }
      const cleanHealth = rawMsg.replace(/^\[data_health:[^\]]+\]\s*/i, '');
      return `- **数据健康提醒**：${cleanHealth || '请检查个人系统数据同步健康状态'}`;
    }
    let displayTitle = '';
    if (objType && objId) {
      const obj = await personalClient.service('read_object', { object: { type: objType, id: objId } })
        .then(r => (r?.item ?? r)?.properties ?? null)
        .catch(() => null);
      displayTitle = obj?.title || obj?.name || '';
    }
    const typeCn = { Commitment: '双向承诺', Task: '个人任务', Event: '日程活动', Matter: '个人事项', Subscription: '订阅服务' }[objType] || '个人事项';
    const titlePart = displayTitle ? `「${displayTitle}」` : '';
    const msg = rawMsg || '状态停留超过预期时间，请确认是否已完成或需跟进';
    return `- **${typeCn}超时提醒**${titlePart}：${msg}`;
  };

  const lines = [`🔔 **个人助理提醒（${items.length} 条待关注）**`, ''];
  for (const n of items) {
    lines.push(await humanizePersonalAlert(n));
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
    autoDismissedClosed,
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
  if (!homeDir) return null;
  const p = join(homeDir, 'tokens.json');
  if (existsSync(p)) {
    const doc = JSON.parse(readFileSync(p, 'utf8'));
    const tok = doc?.tokens?.operator?.token ?? doc?.tokens?.['schedule-sync']?.token ?? null;
    if (typeof tok === 'string' && tok.length >= 16) return tok;
  }
  return null;
}

function createClient(url, token, { eventClock = false } = {}) {
  const base = url.replace(/\/+$/, '');
  async function call(path, body) {
    let lastRes = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt > 0) await new Promise(r => setTimeout(r, 400 * attempt));
      try {
        const res = await fetch(base + path, {
          ...(eventClock ? { redirect: 'error' } : {}),
          method: body === undefined ? 'GET' : 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(60_000),
        });
        const text = await res.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = text; }
        lastRes = { status: res.status, data };
        if (res.status < 500 || path === '/ontology/actions') return lastRes;
      } catch (err) {
        if (attempt === 2 || path === '/ontology/actions') throw err;
      }
    }
    return lastRes;
  }
  async function release() {
    const res = await call('/health');
    const id = res.data?.ontologyRelease;
    if (res.status !== 200 || res.data?.status !== 'ok' || typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) {
      throw new Error('Cannot verify active PersonalLife release');
    }
    return id;
  }
  return {
    call,
    release,
    async expectRelease(expected) {
      if (await release() !== expected) throw new Error('PersonalLife release changed during sync; rerun from a fresh readback');
    },
    async fn(name, input = {}) {
      const res = await call('/ontology/functions', { function: name, input });
      if (res.status !== 200) throw new Error(`fn(${name}) HTTP ${res.status}: ${JSON.stringify(res.data)}`);
      return res.data;
    },
    async action(name, requestId, input) {
      const res = await call('/ontology/actions', { action: name, requestId, input });
      if (res.status !== 200) throw new Error(eventClock ? '日程动作失败 HTTP ' + res.status : `action(${name}) HTTP ${res.status}: ${JSON.stringify(res.data)}`);
      return res.data;
    },
    async service(name, input = {}) {
      const res = await call(`/ontology/services/${name}`, input);
      if (res.status !== 200) throw new Error(eventClock ? '日程规则检查失败 HTTP ' + res.status : `service(${name}) HTTP ${res.status}: ${JSON.stringify(res.data)}`);
      return res.data;
    },
    // Billing evidence enters PersonalLife only through its Foundry pipeline (personal-pipeline-ingest.mjs).
    // A quarantined row throws, so callers never cite evidence that did not reach the Ontology.
    async ingestEvidence(rows, _observedAt, personalHome) {
      if (!personalHome) throw new Error('缺少个人域输入目录');
      const result = await ingestViaPipeline((name, input) => this.service(name, input), 'subsBillingEvidence', rows, {
        inputDir: join(personalHome, 'pipeline-inputs'),
      });
      if (result.state !== 'applied' || result.submitted !== rows.length || result.inputRows !== rows.length ||
          result.quarantined !== 0 || result.dropped !== 0 || result.quarantinedIds?.length) {
        throw new Error('账单证据未确认完成');
      }
      return result;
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

const BILLING_QUERY = '(subject:(Payment Failed OR declined OR 扣款失败 OR 欠费 OR 账单 OR 賬單) OR "payment failed" OR "unsuccessful")';
const NON_BILLING_CI_FROM = /(?:^|[<\s])notifications@github\.com(?:[>\s]|$)/i;
const NON_BILLING_CI_SUBJECT = /^\s*(?:Re:\s*)?\[[^\]\s]+\/[^\]\s]+\]\s*(?:PR|Run|Workflow)\b/i;

export function billingFailure({ subject, from }) {
  const subj = String(subject ?? '');
  const frm = String(from ?? '');
  if (NON_BILLING_CI_FROM.test(frm) || NON_BILLING_CI_SUBJECT.test(subj)) return false;
  return /(failed|unsuccessful|declined|失败|拒絕|欠费|past due|停服|释放预警)/i.test(subj) &&
    /(pay|billing|card|invoice|扣|账单|賬單|stripe|dmit|x\.com|apple|openai|anthropic)/i.test(frm + ' ' + subj);
}

export function billingBridgePath() {
  return process.env.MDN_GWS_BRIDGE_PATH ||
    join(homedir(), '.hermes', 'skills', 'productivity', 'google-workspace', 'scripts', 'gws_bridge.py');
}

// 先读完所有列表及详情，再进入写回循环。日志只带页号、阶段及邮件标识的摘要。
export async function readBillingMessages({ bridgePath = billingBridgePath(), runCommand = runCmd, fullScan = false, afterSeconds = null } = {}) {
  if (afterSeconds !== null && (!fullScan || !Number.isSafeInteger(afterSeconds) || afterSeconds < 0))
    throw new Error('Gmail 无效时间区间');
  const startedAt = new Date().toISOString();
  const messages = [], ids = new Set(), pages = new Set(), originalBatch = new Set();
  let pageToken, page = 0;
  const read = async (operation, params) => {
    const result = await runCommand('python3', [bridgePath, 'gmail', 'users', 'messages', operation,
      '--params', JSON.stringify({ userId: 'me', ...params })], operation === 'list' ? 45000 : 30000);
    const data = result?.ok === true && parseJsonTail(result.stdout);
    if (!data || data.error || data.ok === false) throw new Error('Gmail 调用失败');
    return data;
  };
  do {
    if (++page > 100) throw new Error('Gmail 分页超限');
    let data;
    try {
      const prefix = !fullScan ? 'newer_than:1d ' : afterSeconds === null ? '' : 'after:' + afterSeconds + ' ';
      data = await read('list', { q: prefix + BILLING_QUERY,
        maxResults: fullScan ? 100 : 8, ...(pageToken ? { pageToken } : {}) });
    } catch {
      throw new Error('Gmail 列表失败，页 ' + page);
    }
    const batch = data.messages === undefined && data.resultSizeEstimate === 0 ? [] : data.messages;
    if (!Array.isArray(batch) || (!batch.length && (data.resultSizeEstimate !== 0 || page > 1)) ||
        (batch.length && data.resultSizeEstimate === 0)) throw new Error('Gmail 列表不完整，页 ' + page);
    for (const { id } of batch) {
      if (typeof id !== 'string' || !id.trim() || ids.has(id)) throw new Error('Gmail 标识缺失或重复，页 ' + page);
      ids.add(id);
      if (!fullScan && page === 1 && originalBatch.size < 8) originalBatch.add(id);
    }
    pageToken = data.nextPageToken;
    if (pageToken === undefined) {
      if (data.hasMore || data.has_more) throw new Error('缺少 Gmail 下一页');
      break;
    }
    if (typeof pageToken !== 'string' || !pageToken.trim() || !batch.length || pages.has(pageToken))
      throw new Error('Gmail 翻页凭证无效，页 ' + page);
    pages.add(pageToken);
  } while (pageToken);
  const failures = [];
  for (const id of ids) {
    try {
      const meta = await read('get', { id, format: 'metadata', metadataHeaders: ['Subject', 'From', 'Date'] });
      if (meta.id !== id || !Array.isArray(meta.payload?.headers)) throw new Error('未核实元数据');
      const header = name => {
        const fields = meta.payload.headers.filter(h => h.name?.toLowerCase() === name);
        if (fields.length !== 1 || !fields[0].value?.trim()) throw new Error('缺少邮件头');
        return fields[0].value;
      };
      messages.push({ id, subject: header('subject'), from: header('from'), date: header('date'),
        internalDate: meta.internalDate, originalBatch: originalBatch.has(id) });
    } catch {
      failures.push(sha256Hex(id).slice(0, 14));
    }
  }
  if (failures.length) throw new Error('Gmail 元数据读取失败 ' + failures.join(','));
  return { messages, coverage: { startedAt, finishedAt: new Date().toISOString(), fullScan: fullScan && afterSeconds === null, afterSeconds,
    pages: page, messages: messages.length, idDigest: sha256Hex(JSON.stringify([...ids].sort())) } };
}

// 只有原首批内的邮件，且主题可唯一确认一个完整产品名称，才有资格进入写回。
// 供应商、发件人、部分关键词和 dedupeKey 都不能单独作为产品身份。
export function billingWriteTarget(message, items) {
  if (!message.originalBatch) return null;
  const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const subject = ' ' + normalize(message.subject) + ' ';
  const candidates = items.map(item => ({ item, name: normalize(item.name) }));
  const matches = candidates.filter(({ name }) => name && subject.includes(' ' + name + ' '));
  if (matches.length !== 1) return null;
  const { item, name } = matches[0];
  if (item.status !== 'active' || item.muted || !item.id || !Number.isSafeInteger(item.revision) || item.revision < 1) return null;
  const generic = new Set(['payment', 'billing', 'subscription', 'invoice', 'failed', 'card', 'app', 'plus', 'pro', 'api']);
  const distinct = name.split(' ').some(word => word.length >= 3 && !generic.has(word) &&
    !candidates.some(other => other.item !== item && other.name.split(' ').includes(word)));
  return distinct ? item : null;
}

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

  const bridgePath = billingBridgePath();
  const billingWriteFailures = [];
  let billingCoverage = null;
  let billingReadFailure = null;
  const failHits = [];
  const flaggedSubscriptionIds = [];
  const observedIso = formatBeijingIso(nowDate);
  const billingNeedsReview = [];
  if (!opts.skipGmail) {
    let messages = [];
    try {
      if (!existsSync(bridgePath)) throw new Error('Gmail 采集桥接缺失');
      const result = await readBillingMessages({ bridgePath });
      messages = result.messages;
      billingCoverage = result.coverage;
    } catch (err) {
      // 保留原有独立到期提醒，采集失败仍由真实退出码上报。
      billingReadFailure = err.message?.startsWith('Gmail ') ? err.message : 'Gmail 采集异常';
    }
    for (const m of messages) {
      const { subject: subj, from: frm } = m;
      const combined = frm + ' ' + subj;
      if (muteRegexes.some(re => re.test(combined))) continue;
      if (billingFailure(m)) {
        const matchedSub = sourceMode === 'ontology' ? billingWriteTarget(m, items) : null;
        if (!matchedSub) {
          billingNeedsReview.push(sha256Hex(m.id).slice(0, 14));
          continue;
        }
        failHits.push(`- [${m.date.slice(0, 16)}] ${frm.slice(0, 40)}｜${subj}`);
        if (opts.mode === 'apply') {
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
              opts.personalHomeDir,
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
            billingWriteFailures.push(sha256Hex(m.id).slice(0, 14));
          }
        }
      }
    }
  }
  if (failHits.length > 0) {
    lines.push('\n🚨 **近 24h 新扣费失败/欠费邮件**', ...failHits);
  }

  let billingReceiptRefresh = null;
  if (
    opts.mode === 'apply' &&
    !opts.skipGmail &&
    !billingReadFailure &&
    flaggedSubscriptionIds.length === 0 &&
    billingWriteFailures.length === 0 &&
    billingNeedsReview.length === 0 &&
    existsSync(join(opts.personalHomeDir, 'pipeline-receipts', 'signer', 'bindings.json'))
  ) {
    try {
      const { verifyBillingInput } = await import('./verify-billing-input.mjs');
      const pub = await verifyBillingInput(['--publish'], {
        homeDir: opts.personalHomeDir,
        gatewayUrl: opts.personalGatewayUrl,
        bridgePath,
      });
      billingReceiptRefresh = {
        status: 'published',
        collectedAt: pub.collectedAt,
        rows: pub.rows,
        contentSha256: pub.contentSha256,
      };
    } catch (err) {
      const { billingFailureCode } = await import('./verify-billing-input.mjs');
      billingReceiptRefresh = {
        status: 'error',
        code: billingFailureCode(err),
      };
    }
  }

  if (opts.mode === 'apply') await saveJsonState(statePath, state);

  const hasSubsError = Boolean(
    billingReadFailure ||
    billingWriteFailures.length ||
    billingReceiptRefresh?.status === 'error',
  );
  const summary = { status: hasSubsError ? 'error' : 'ok', ok: !hasSubsError,
    job: 'subs-alert', sourceMode, billingCoverage, billingReadFailure, billingWriteFailures, billingNeedsReview,
    ...(billingReceiptRefresh ? { billingReceiptRefresh } : {}),
    subscriptionsChecked: items.length, flaggedSubscriptionIds };
  if (lines.length === 0) return { ...summary, silent: true };

  const dk = `subs-${today}-${sha256Hex(lines.join('\n')).slice(0, 10)}`;
  const delivery = await dispatchSelfNotification(personalClient, {
    dedupeKey: dk,
    title: `订阅台账提醒（${today}）`,
    markdown: lines.join('\n'),
    dryRun: opts.mode === 'dry-run',
  });
  return { ...summary, silent: false, delivery };
}

// ---------------------------------------------------------------------------
// Job 3: morning-brief (Dual-Ontology Daily 08:00 Brief)
// ---------------------------------------------------------------------------

export function formatOpportunitySnapshot(overview) {
  const all = overview.activeOpportunities?.count ?? overview.summary?.activeOpportunities ??
    overview.counts?.activeOpportunities;
  const sales = overview.activeOpportunities?.confirmedClientSales?.count;
  return `已确认客户销售商机 **${sales ?? '未提供'}**｜全部活跃机会（含招聘等） **${all ?? '未提供'}**`;
}

// Keep these buckets disjoint and explicitly based on the same Foundry reply-state snapshot.
function formatOutreachSnapshot(snapshot) {
  const total = snapshot?.total;
  const counts = snapshot?.byReplyState;
  if (!Number.isSafeInteger(total) || total < 0 ||
      !counts || typeof counts !== 'object' || Array.isArray(counts) ||
      Object.values(counts).some(n => !Number.isSafeInteger(n) || n < 0) ||
      Object.values(counts).reduce((a, b) => a + b, 0) !== total) {
    return '- 外联追踪：待核实（本体读取失败或状态未对齐，不等于没有回信）';
  }
  const waiting = (counts.awaiting_reply ?? 0) + (counts.follow_up_sent ?? 0);
  const due = (counts.follow_up_due ?? 0) + (counts.follow_up_proposed ?? 0);
  const replied = counts.replied ?? 0;
  const closed = counts.closed ?? 0;
  const other = total - waiting - due - replied - closed;
  const active = [`待回·未到跟进点 ${waiting}`, `待回·需跟进或已拟稿 ${due}`,
    `已回复 ${replied}`, `已关闭 ${closed}`];
  if (other) active.push(`其他状态·待核实 ${other}`);
  return `- 外联追踪线程：**${total}** 条（${active.join('｜')}）。按本体已入库状态统计，不代表各渠道已同步至此刻。`;
}

async function runMorningBrief(opts, personalClient, companyClient, nowDate) {
  const today = formatBeijingIso(nowDate).slice(0, 10);
  const startIso = `${today}T00:00:00+08:00`;
  const endIso = formatBeijingIso(Date.parse(startIso) + 48 * 3600_000);

  let companyReviewerClient = null;
  try {
    const companyTokens = JSON.parse(readFileSync(join(opts.companyHomeDir, 'tokens.json'), 'utf8'));
    const revTok = companyTokens?.tokens?.['operator-reviewer']?.token;
    if (revTok) companyReviewerClient = createClient(opts.companyGatewayUrl, revTok);
  } catch {
    // Optional reviewer digest
  }

  // Run Company + Feishu reads in parallel with staged PersonalLife reads to avoid exhausting :4781's PG queryPool
  const personalReadsPromise = (async () => {
    const personalBriefing = await personalClient.fn('GetPersonalDailyBriefing', {
      referenceTime: formatBeijingIso(nowDate),
    });
    const staleBacklog = await personalClient
      .fn('AnalyzeStaleBacklog', { referenceTime: formatBeijingIso(nowDate) })
      .catch(() => null);
    const closedIndex = await fetchClosedPersonalIndex(personalClient);
    const [personalPendingSyncs, ontologySubs, ontologyMedia, unreadProcNotifs] = await Promise.all([
      personalClient.fn('ListExternalSyncRecords', { status: 'pending_approval' }),
      personalClient.fn('ListSubscriptions', { includeMuted: true }).catch(() => null),
      personalClient.fn('ListMediaWatchItems', { trackingOnly: true }).catch(() => null),
      personalClient.service('process_notifications', { unread: true, limit: 20 }).catch(() => null),
    ]);
    return {
      personalBriefing,
      staleBacklog,
      closedIndex,
      personalPendingSyncs,
      ontologySubs,
      ontologyMedia,
      unreadProcNotifs,
    };
  })();

  const [
    personalData,
    companyOverview,
    companyDecisions,
    companyPendingDispatches,
    companyOutreach,
    companyCollateral,
    companyHygiene,
    companyPendingReviews,
    companyMachineryReviews,
    companyMachineryNotifs,
    calRes,
    taskRes,
  ] = await Promise.all([
    personalReadsPromise,
    companyClient ? companyClient.fn('GetExecutiveOverview', { withinDays: 7 }).catch(() => null) : Promise.resolve(null),
    companyClient ? companyClient.fn('ListPendingDecisions', {}).catch(() => null) : Promise.resolve(null),
    companyClient ? companyClient.fn('ListExternalDispatches', { status: 'pending_approval' }).catch(() => null) : Promise.resolve(null),
    companyClient ? companyClient.fn('ListOutreachThreads', {}).catch(() => null) : Promise.resolve(null),
    companyClient ? companyClient.fn('ListSalesCollateralRequests', {}).catch(() => null) : Promise.resolve(null),
    companyClient ? companyClient.fn('AnalyzeCrmPipelineHygiene', {}).catch(() => null) : Promise.resolve(null),
    companyReviewerClient ? companyReviewerClient.service('pending_scenario_reviews', { page: 1 }).catch(() => null) : Promise.resolve(null),
    companyClient ? companyClient.service('machinery_reviews', {}).catch(() => null) : Promise.resolve(null),
    companyClient ? companyClient.service('process_notifications', { unread: true, limit: 10 }).catch(() => null) : Promise.resolve(null),
    runCmd('lark-cli', ['calendar', '+agenda', '--start', startIso, '--end', endIso, '--as', 'user', '--format', 'json'], 45_000),
    runCmd('lark-cli', ['task', '+get-my-tasks', '--complete=false', '--as', 'user', '--format', 'json'], 45_000),
  ]);
  const {
    personalBriefing,
    staleBacklog,
    closedIndex,
    personalPendingSyncs,
    ontologySubs,
    ontologyMedia,
    unreadProcNotifs,
  } = personalData;

  // Always trust fresh Ontology state when reachable (never resurface closed records from legacy local JSON)
  const subsItems =
    ontologySubs && Array.isArray(ontologySubs.items)
      ? ontologySubs.items.map(s => ({
          name: s.serviceName ?? s.title,
          status: s.status,
          muted: Boolean(s.muted),
          recommendedAction: s.recommendedAction,
        }))
      : await readSubscriptionsLedger(opts.subsLedgerPath);
  const quarkStats =
    ontologyMedia && typeof ontologyMedia.trackingCount === 'number'
      ? { activeShows: ontologyMedia.trackingCount, totalShows: ontologyMedia.count }
      : await readQuarkTrackerStats(opts.showsJsonPath);

  const rawCalEvents = calRes.ok ? (Array.isArray(parseJsonTail(calRes.stdout)?.data) ? parseJsonTail(calRes.stdout).data : []) : [];
  const rawOpenTasks = taskRes.ok ? (parseJsonTail(taskRes.stdout)?.data?.items ?? []) : [];

  const calEvents = rawCalEvents.filter(ev => {
    const summary = String(ev?.summary ?? '').trim();
    if (!summary) return false;
    if (shouldExcludeFromPersonalLife({ title: summary, description: ev?.description ?? '' })) return false;
    if (ev?.event_id && closedIndex.closedFeishuEventIds.has(String(ev.event_id))) return false;
    return true;
  });

  const openTasks = rawOpenTasks.filter(t => {
    const summary = String(t?.summary ?? '').trim();
    if (!summary) return false;
    if (shouldExcludeFromPersonalLife({ title: summary, description: t?.description ?? '' })) return false;
    const guid = String(t?.guid ?? t?.id ?? '');
    const ftaskKey = guid ? `ftask-${sha256Hex(guid).slice(0, 18)}` : null;
    if (ftaskKey && closedIndex.closedFeishuTaskDedupeKeys.has(ftaskKey)) return false;
    if (closedIndex.closedTaskTitles.has(normTitleKey(summary))) return false;
    return true;
  });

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
    const decCount = companyDecisions?.count ?? companyOverview.pendingDecisions?.count ?? 0;
    const pendDisp = companyPendingDispatches?.count ?? 0;
    const reviewItems = Array.isArray(companyPendingReviews?.items) ? companyPendingReviews.items : [];
    const reviewCn = {
      AipCommunicationIntakeConsultation: '消息分诊',
      OutreachFollowUpProposal: '客户跟进',
      TailoredSalesCollateralProposal: '定制物料',
      GenerateTailoredPitchDeck: '定制 Deck',
      PostMeetingFollowThroughProposal: '会后跟进',
      PostMeetingFollowThrough: '会后跟进',
    };
    const deckStatusCn = { requested: '待制作', in_progress: '制作中', delivered: '已生成待发', approved: '已批准' };
    md.push(
      `- ${formatOpportunitySnapshot(companyOverview)}｜待拍板决定：**${decCount}**｜待审提案：**${reviewItems.length}**｜待发外联草稿：**${pendDisp}**`,
    );
    md.push(formatOutreachSnapshot(companyOutreach));
    if (reviewItems.length > 0) {
      const byWf = {};
      for (const rv of reviewItems) {
        const label = reviewCn[rv.name] || rv.name;
        byWf[label] = (byWf[label] ?? 0) + 1;
      }
      const wfBreakdown = Object.entries(byWf).map(([k, v]) => `${k} ${v} 条`).join('、');
      md.push(`  · 待审提案：${wfBreakdown}（可直接看飞书审批卡或本机驾驶舱）`);
    }
    const decks = (companyCollateral?.items ?? []).filter(
      c => !['sent', 'archived', 'rejected', 'canceled', 'cancelled'].includes(c.status),
    );
    for (const dk of decks.slice(0, 4)) {
      md.push(`  · 定制物料（${deckStatusCn[dk.status] || dk.status}）：${dk.name}`);
    }
    const machReviews = Array.isArray(companyMachineryReviews?.items) ? companyMachineryReviews.items : [];
    const machNotifs = Array.isArray(companyMachineryNotifs?.items) ? companyMachineryNotifs.items : [];
    if (machNotifs.length > 0) {
      md.push(`  · 流程超时提醒：**${machNotifs.length}** 条`);
      for (const mn of machNotifs.slice(0, 3)) {
        md.push(`    - ${mn.message ?? '流程停留超时，请核查'}`);
      }
    }
    const stagnantCount = companyHygiene?.stagnantCount ?? companyHygiene?.stagnantOpportunities?.length ?? 0;
    const referralCount = companyHygiene?.referralSyncCount ?? companyHygiene?.partnerReferralUpdates?.length ?? 0;
    if (!companyHygiene) {
      md.push('  · 商机停滞检查未返回结果，需稍后核对。');
    } else if (stagnantCount > 0 || referralCount > 0) {
      md.push(`  · 商机跟进提示：停滞待清理 **${stagnantCount}** 条｜伙伴/VC 进展可同步 **${referralCount}** 条`);
    }
    for (const d of (companyDecisions?.items ?? []).slice(0, 5)) {
      md.push(`  · 待拍板：${String(d.name || '').replace(/^\[待决\]\s*/, '')}`);
    }
  } else {
    md.push('- （MDNCompany 暂未读取到摘要）');
  }

  md.push('', '### 3. 个人本体（PersonalOntology v1.4.0：事项 · 承诺 · 活动 · 订阅 · 追剧）');
  const candPrefs = personalBriefing.candidatePreferencesCount ?? 0;
  const candRels = personalBriefing.candidateRelationshipsCount ?? 0;
  const activeMatters = (personalBriefing.activeMatters ?? []).filter(
    m => !isClosedPersonalStatus(m.status, m.isOpen) && !shouldExcludeFromPersonalLife(m),
  );
  const myDueCommitments = (personalBriefing.myDueCommitments ?? []).filter(
    c => !isClosedPersonalStatus(c.status, c.isOpen) && !shouldExcludeFromPersonalLife(c),
  );
  const waitingCommitments = (personalBriefing.waitingOnOthersCommitments ?? []).filter(
    c => !isClosedPersonalStatus(c.status, c.isOpen) && !shouldExcludeFromPersonalLife(c),
  );
  const ontOpenTasks = (personalBriefing.openTasks ?? []).filter(
    t => !isClosedPersonalStatus(t.status, t.isOpen) && !shouldExcludeFromPersonalLife(t),
  );
  const tbdEvents = (personalBriefing.tbdLocationUpcomingEvents ?? []).filter(
    ev => !isClosedPersonalStatus(ev.status) && !shouldExcludeFromPersonalLife(ev),
  );
  md.push(
    `- 推进中事项：**${activeMatters.length}** 项｜我方待履约承诺：**${myDueCommitments.length}** 项｜等他人兑现：**${waitingCommitments.length}** 项｜开放任务：**${ontOpenTasks.length}** 项｜待批外部动作：**${personalPendingSyncs.count ?? 0}**`,
  );
  if (
    staleBacklog &&
    (staleBacklog.overdueTaskCount > 0 ||
      staleBacklog.undatedStaleTaskCount > 0 ||
      staleBacklog.pastConfirmedEventCount > 0)
  ) {
    md.push(
      `- 积压衰减巡检：超期任务 **${staleBacklog.overdueTaskCount}** 项｜无期限停滞任务 **${staleBacklog.undatedStaleTaskCount}** 项｜待自动完结历史活动 **${staleBacklog.pastConfirmedEventCount}** 场`,
    );
  }
  const rawProcAlerts = Array.isArray(unreadProcNotifs?.items) ? unreadProcNotifs.items : [];
  const procAlerts = [];
  for (const al of rawProcAlerts) {
    const key = al?.object ? `${al.object.type}/${al.object.id}` : null;
    if (key && closedIndex.closedObjectKeys.has(key)) {
      if (opts.mode === 'apply' && al.id) {
        await personalClient.service('read_process_notification', { id: al.id }).catch(() => null);
      }
      continue;
    }
    procAlerts.push(al);
  }
  if (candPrefs > 0 || candRels > 0 || procAlerts.length > 0) {
    md.push(
      `- 待人工核验候选：偏好 **${candPrefs}** 项｜关系 **${candRels}** 项｜未读 Automate 流程告警：**${procAlerts.length}** 条`,
    );
  }
  for (const al of procAlerts.slice(0, 4)) {
    md.push(`  · 流程提醒：${al.message ?? '状态停留超时，请核查'}`);
  }
  for (const ev of tbdEvents.slice(0, 4)) {
    md.push(`  · 地点待定：${ev.title}（${String(ev.startAt ?? '').slice(5, 16).replace('T', ' ')}）`);
  }
  const matterStatusCn = { active: '推进中', waiting: '等待反馈', paused: '已暂停' };
  for (const m of activeMatters.slice(0, 4)) {
    md.push(`  · 事项（${matterStatusCn[m.status] || m.status}）：${m.title}`);
  }
  for (const c of myDueCommitments.slice(0, 4)) {
    md.push(`  · 我答应 ${c.promisedToName ?? '对方'}：${c.title}${c.dueAt ? `（截止 ${String(c.dueAt).slice(5, 16).replace('T', ' ')}）` : ''}`);
  }
  for (const w of waitingCommitments.slice(0, 4)) {
    md.push(`  · 等 ${w.promisedByName ?? '对方'} 兑现：${w.title}`);
  }

  const subAlerts = subsItems.filter(s => !s.muted && ['cancel_pending', 'payment_failed'].includes(s.status));
  const subStatusCn = { cancel_pending: '待取消', payment_failed: '扣款失败' };
  md.push('', '### 4. 生活运维（订阅台账 / 夸克追剧）');
  md.push(`- 订阅待处理：**${subAlerts.length}** 项｜在追剧集：**${quarkStats.activeShows}** 部`);
  for (const s of subAlerts.slice(0, 4)) {
    md.push(`  · 订阅提醒（${subStatusCn[s.status] || s.status}）：${s.name}${s.recommendedAction ? ` — ${s.recommendedAction}` : ''}`);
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
    if (a === '--personal-home' && (!argv[i + 1]?.trim() || argv[i + 1].startsWith('--'))) {
      throw new Error('缺少个人域目录');
    }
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
  return opts;
}

export async function runLifeAutomation(opts) {
  if (!opts.job || !VALID_JOBS.has(opts.job)) {
    throw new Error(`必须指定合法 job（${[...VALID_JOBS].join(' | ')}），收到: ${opts.job}`);
  }
  opts = { ...opts, personalHomeDir: resolve(opts.personalHomeDir ?? process.env.MDN_PERSONAL_HOME ?? join(homedir(), '.mdn-personal')) };
  const nowDate = opts.nowIso ? new Date(opts.nowIso) : new Date();
  const personalToken = resolveToken(opts.personalHomeDir, opts.personalToken, 'PERSONAL_OPERATOR_TOKEN');
  if (!personalToken) throw new Error(`缺少 PersonalLife 令牌（检查 ${join(opts.personalHomeDir, 'tokens.json')}）`);
  const personalClient = createClient(opts.personalGatewayUrl, personalToken, { eventClock: opts.job === 'event-clock' });
  if (opts.job === 'event-clock') {
    const report = await scanEventClock(personalClient, { apply: opts.mode === 'apply', now: nowDate.getTime() });
    return { status: 'ok', job: opts.job, mode: opts.mode, ...report };
  }
  if (opts.job === 'flight-verify') {
    const report = await verifyPersonalFlightArrivals({
      client: personalClient,
      nowMs: nowDate.getTime(),
      apply: opts.mode === 'apply',
    });
    return { job: opts.job, mode: opts.mode, ...report };
  }

  const companyToken = resolveToken(opts.companyHomeDir, opts.companyToken, 'MDN_OPERATOR_TOKEN');
  const companyClient = companyToken ? createClient(opts.companyGatewayUrl, companyToken) : null;

  if (opts.job === 'sync-life-ops') return runSyncLifeOps(opts, personalClient);
  if (opts.job === 'process-alerts') return runProcessAlerts(opts, personalClient, nowDate);
  if (opts.job === 'lifecycle-sweep') return runLifecycleSweep(opts, personalClient, nowDate);
  if (opts.job === 'meeting-reminder') return runMeetingReminder(opts, personalClient, nowDate);
  if (opts.job === 'subs-alert') return runSubsAlert(opts, personalClient, nowDate);
  if (opts.job === 'morning-brief') return runMorningBrief(opts, personalClient, companyClient, nowDate);
  throw new Error(`未实现的生活任务: ${opts.job}`);
}

export function resolveCliExitCode(result) {
  if (result?.status === 'error' || (Number.isInteger(result?.exitCode) && result.exitCode !== 0)) {
    return Number.isInteger(result?.exitCode) && result.exitCode > 0 && result.exitCode <= 255
      ? result.exitCode
      : 1;
  }
  return 0;
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isDirectExecution()) {
  runLifeAutomation(parseArgs(process.argv.slice(2)))
    .then(r => {
      console.log(JSON.stringify(r, null, 2));
      const code = resolveCliExitCode(r);
      if (code !== 0) {
        process.exitCode = code;
      }
    })
    .catch(err => {
      console.error(err instanceof Error ? err.stack ?? err.message : String(err));
      process.exit(1);
    });
}
