#!/usr/bin/env node
// One scheduled tick. The collector owns the snapshot and its checkpoints.
import { randomUUID } from 'node:crypto';
import {
  lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { normalizeBackfillWindowDays, prepareBackfill } from './wechat-archive.mjs';
import { reconcileMessages } from './wechat-reconcile.mjs';
import { publishEvidence } from './wechat-integrity-evidence.mjs';
import { beginAudit, syncDirectory } from './wechat-integrity-audit.mjs';
import { sendOwnerReceipt } from './wechat-health-receipt.mjs';

const home = process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
const HALF_HOUR = 1_800_000, DAY = 86_400_000;
const iso = ms => new Date(ms).toISOString();
const stat = file => lstatSync(file, { throwIfNoEntry: false });
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const counts = (input, keys) => Object.fromEntries(keys.split(' ').map(k => [k, count(input?.[k])]));

// Rename publishes the PID and ownership token atomically. Never remove an
// unfamiliar lock or another worker's marker, including during concurrent reaping.
function acquire(lock) {
  const token = process.pid + '-' + randomUUID();
  const staging = lock + '-' + token;
  mkdirSync(staging, { mode: 0o700 });
  try {
    writeFileSync(join(staging, token), '', { mode: 0o600, flag: 'wx' });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        renameSync(staging, lock);
        return () => {
          unlinkSync(join(lock, token));
          // A contender may already have replaced the empty directory.
          try { rmdirSync(lock); } catch (e) {
            if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(e.code)) throw e;
          }
        };
      } catch (e) {
        if (!['EEXIST', 'ENOTEMPTY'].includes(e.code)) throw e;
      }
      const names = readdirSync(lock);
      if (names.length !== 1 || !/^[1-9]\d*-[0-9a-f-]{36}$/.test(names[0])) return null;
      try { process.kill(Number(names[0].split('-')[0]), 0); return null; }
      catch (e) { if (e.code !== 'ESRCH') return null; }
      try { unlinkSync(join(lock, names[0])); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    return null;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function load(file) {
  const info = stat(file);
  if (!info) return { version: 1, outbox: [], receipts: [] };
  if (!info.isFile() || info.nlink !== 1 || info.mode & 0o077) throw new Error('unsafe_state');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  if (state.version !== 1 || !Array.isArray(state.outbox) || !Array.isArray(state.receipts) ||
      (state.gap && !/^wx-gap-\d+$/.test(state.gap.id))) throw new Error('invalid_state');
  const { gap, health, receipts } = state;
  if ((gap && (!Number.isFinite(Date.parse(gap.openedAt)) || count(gap.candidates) === null ||
      (gap.alert !== undefined && typeof gap.alert !== 'boolean') || !health ||
      !['staleChatCount', 'unknownShardCount'].every(k => health[k] === null || count(health[k]) !== null))) ||
      receipts.some(r => !['alert', 'recovery'].includes(r?.kind) || !/^wx-gap-\d+$/.test(r.gapId) ||
        !Number.isFinite(Date.parse(r.openedAt)))) throw new Error('invalid_state');
  return state;
}

function save(file, state) {
  const tmp = file + '.' + randomUUID();
  try {
    writeFileSync(tmp, JSON.stringify(state) + '\n', { mode: 0o600, flag: 'wx', flush: true });
    renameSync(tmp, file);
    syncDirectory(dirname(file));
  } finally {
    rmSync(tmp, { force: true });
  }
}

function report(state) {
  const phase = state.auditDraft?.value?.phase;
  let { error } = state;
  if (phase === 'preparing') error ??= 'integrity_backfill_pending';
  if (phase === 'prepared' || phase === 'running') error ??= 'integrity_reconciliation_pending';
  if (phase === 'recorded') error ??= 'integrity_evidence_pending';
  return {
    status: state.gap ? 'open' : state.lastCheckedAt ? 'healthy' : 'not_checked',
    lastCheckedAt: state.lastCheckedAt, coverage: state.health, gapId: state.gap?.id,
    openedAt: state.gap?.openedAt, closedAt: state.lastClosedAt,
    batch: state.batch, reconciliation: state.reconciliation,
    evidencePending: state.outbox.length, receiptsPending: state.receipts.length,
    uncertain: state.receipts.filter(r => r.uncertain).length,
    lastReceipt: state.lastReceipt?.kind,
    error,
  };
}

function coverage(result) {
  const c = result?.coverage;
  const stats = counts(c, 'staleChatCount unknownShardCount checkedChatCount ftsFailureCount');
  const gap = c?.gap !== false || c.expired !== false || !stats.checkedChatCount ||
    stats.staleChatCount !== 0 || stats.unknownShardCount !== 0 || stats.ftsFailureCount !== 0 ||
    result.archiveSkipped === true || result.status === 'waiting_snapshot';
  return { gap, expired: c?.expired !== false, ...stats, archiveSkipped: !!result?.archiveSkipped };
}

// A failed readback retains the original delivery. A send with unknown outcome
// must be inspected rather than retried after the provider dedup window.
async function deliverReceipts(state, saveState, notify, now, alertsOnly = false) {
  for (const receipt of [...state.receipts]) {
    if (alertsOnly && receipt.kind !== 'alert') continue;
    if (receipt.uncertain || (receipt.kind === 'recovery' && state.outbox.length)) continue;
    // A process crash during a send must not trigger a second send.
    if (!receipt.previous) {
      receipt.uncertain = true;
      saveState();
    }
    try {
      const response = await notify({ ...receipt, now });
      if (!response?.verified || !response.messageId) {
        receipt.uncertain = true;
      } else {
        state.lastReceipt = { gapId: receipt.gapId, kind: receipt.kind, messageId: response.messageId };
        state.receipts.splice(state.receipts.indexOf(receipt), 1);
      }
    } catch (e) {
      const { messageId, chatId, receiptText } = e ?? {};
      if (messageId && chatId && receiptText) {
        receipt.previous = { messageId, chatId, receiptText };
        receipt.uncertain = false;
      } else if (e?.message === 'wechat_receipt_owner_unverified') receipt.uncertain = false;
    }
    saveState();
  }
}

async function deliver(state, saveState, notify, publish, now) {
  await deliverReceipts(state, saveState, notify, now);
  // Bound work after an outage. Failed events keep their original IDs and timestamps.
  for (const event of state.outbox.slice(0, 24)) {
    try {
      if (!(await publish(event))?.verified) break;
    } catch { break; }
    state.outbox.shift();
    saveState();
  }
}

function queueReceipt(state, gap, kind) {
  state.receipts.push({
    gapId: gap.id, kind, openedAt: gap.openedAt, staleChatCount: state.health.staleChatCount,
    unknownShardCount: state.health.unknownShardCount, recoveredCount: gap.candidates,
  });
}

function dueAlert(state, now) {
  const gap = state.gap;
  if (!gap || gap.alert || now - Date.parse(gap.openedAt) < 2 * HALF_HOUR) return false;
  gap.alert = true;
  queueReceipt(state, gap, 'alert');
  return true;
}

// 状态必须能独立读回。审计或写入故障时只允许原有告警，不用内存中的未提交结果。
async function pendingAlerts(file, notify, now) {
  const state = load(file);
  const persist = () => save(file, state);
  if (dueAlert(state, now)) persist();
  await deliverReceipts(state, persist, notify, now, true);
}

async function reconcileBatch(batch, dir, snapshotPath, reconcile) {
  const { at, details: { gapId, days } } = batch;
  const now = Date.parse(at);
  let result;
  try {
    result = await reconcile({ queuePath: join(dir, gapId + '-candidates.json'), snapshotPath, now, days, apply: true });
  } catch {
    return { event: { type: 'DataReconciliation', id: gapId + '-failed-' + now, at,
      details: { gapId, days, status: 'reconcile_failed' } } };
  }
  const audit = counts(result, 'total verified created pending conflicts company personal invalid unknown failed expired');
  return { result, event: { type: 'DataReconciliation', id: gapId + '-audit-' + now, at,
    details: { gapId, days, ...audit } } };
}

export async function runIntegrity({
  dir = join(home, 'state', 'wechat-integrity'), inbox = join(home, 'backfill-input'),
  snapshotPath = join(home, 'state', 'unified-channel-cache.json'), now = Date.now(),
  apply = false, prepare = prepareBackfill, reconcile = reconcileMessages,
  publish = publishEvidence, notify = sendOwnerReceipt, firstObservedAt,
} = {}) {
  const file = join(dir, 'state.json'), lock = join(dir, '.running');
  if (!apply) return report(load(file));
  if (!Number.isSafeInteger(now) || (firstObservedAt != null &&
      !(Date.parse(firstObservedAt) > 0 && Date.parse(firstObservedAt) <= now))) throw new Error('bad_time');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const info = stat(dir);
  if (!info.isDirectory() || info.mode & 0o077) throw new Error('unsafe_directory');
  const release = acquire(lock);
  if (!release) return { status: 'busy' };
  let handlingAudit = false;
  try {
    const state = load(file);
    const persist = () => save(file, state);
    if (now < Date.parse(state.lastCheckedAt)) throw new Error('integrity_clock_regression');
    handlingAudit = true;
    const audits = await beginAudit(dir, state, persist, now, batch => reconcileBatch(batch, dir, snapshotPath, reconcile));
    const at = iso(now);
    // 同一毫秒的重试只补投原队列，避免重复执行和产生同 ID 异文。
    if (state.lastCheckedAt === at && (state.gap?.lastRun === now || state.error)) {
      handlingAudit = false;
      await deliver(state, persist, notify, publish, now);
      return report(state);
    }
    const event = (type, id, details) => state.outbox.push({ type, id, at, details });
    const options = { dir, snapshotPath, inbox, now };
    state.error = null;
    let probe;
    try { probe = await prepare({ ...options, run: false }); }
    catch { state.error = 'archive_failed'; }
    const health = coverage(probe);
    const prevHealth = state.health;
    const changed = JSON.stringify(prevHealth) !== JSON.stringify(health);
    const healthStrictlyImproved =
      (Boolean(prevHealth?.gap) && !health.gap) ||
      (prevHealth && count(prevHealth.unknownShardCount) !== null && count(health.unknownShardCount) !== null &&
        health.unknownShardCount < prevHealth.unknownShardCount) ||
      (prevHealth && count(prevHealth.ftsFailureCount) !== null && count(health.ftsFailureCount) !== null &&
        health.ftsFailureCount < prevHealth.ftsFailureCount);
    const verifiedScope = typeof probe?.scopeHash === 'string' && probe.scopeHash.trim() &&
      probe.status !== 'waiting_snapshot' && health.checkedChatCount > 0 && health.expired === false
      ? probe.scopeHash : null;
    audits.observe(changed, verifiedScope);
    if (changed) event('DataSourceHealth', 'wx-health-' + now, { coverage: health });
    state.health = health;
    state.lastCheckedAt = at;
    if (health.gap && !state.gap) {
      const openedAt = !state.lastClosedAt && firstObservedAt ? iso(Date.parse(firstObservedAt)) : at;
      state.gap = { id: 'wx-gap-' + now, openedAt, candidates: 0, scopeHash: verifiedScope, stalledBackfills: 0 };
      state.batch = state.reconciliation = null;
      event('DataGap', state.gap.id + '-open', {
        gapId: state.gap.id, status: 'open', openedAt, coverage: health,
      });
    } else if (state.gap) {
      if (!state.gap.scopeHash && verifiedScope) {
        // 首次检查若缺少或读取快照失败，待首个未过期且非空的快照到达后一次性补齐作用域；已有非空作用域绝不改写。
        state.gap.scopeHash = verifiedScope;
      }
      if (healthStrictlyImproved) {
        state.gap.stalledBackfills = 0;
      }
    }
    persist();

    const gap = state.gap;
    if (gap) {
      const gapId = gap.id, openedAt = gap.openedAt;
      // Calendar boundaries are in Shanghai. Monday begins a new week.
      const day = Math.floor((now + 8 * 3600_000) / DAY);
      const week = Math.floor((day + 3) / 7);
      const baseDays = gap.week !== week ? 30 : gap.day !== day ? 7 : 3;
      const gapSpanDays = Math.ceil((now - Date.parse(openedAt)) / DAY) + 1;
      const days = !health.gap && gapSpanDays > baseDays
        ? normalizeBackfillWindowDays(Math.max(baseDays, gapSpanDays))
        : baseDays;
      const stalledCount = count(gap.stalledBackfills) ?? 0;
      const stalledStaticGap =
        health.gap &&
        (health.ftsFailureCount > 0 ||
          state.batch?.status === 'waiting_snapshot' ||
          gap.lastFailedAt === gap.lastRun) &&
        ((state.batch ? state.batch.candidates : gap.candidates) ?? 0) === 0;
      const retryInterval = stalledStaticGap && stalledCount > 0
        ? Math.min(6 * 3600_000, HALF_HOUR * (2 ** Math.min(4, stalledCount)))
        : HALF_HOUR;
      const dueByCalendarSweep =
        baseDays > 3 && !(gap.lastFailedAt === gap.lastRun && gap.lastRun !== undefined && now - gap.lastRun < retryInterval);
      if (probe && (dueByCalendarSweep || (gap.lastRun !== undefined && now - gap.lastRun >= retryInterval) || (changed && !health.gap))) {
        const queuePath = join(dir, gapId + '-candidates.json');
        audits.start(days);
        let batch, result;
        try {
          batch = await prepare({ ...options, days, run: true, activeGap: true, queuePath,
            gapOpenedAt: openedAt, expectedScopeHash: gap.scopeHash,
            sinceMs: Math.max(0, Date.parse(openedAt) - HALF_HOUR) });
          if (!batch) state.error = 'backfill_failed';
        } catch { state.error = 'backfill_failed'; }
        if (!state.error) {
          const stats = counts(batch, 'sourceCount candidates staged invalid unknownChat outsideWindow ambiguous conflicts');
          const status = ['waiting_snapshot', 'waiting_source', 'staged', 'no_change'].includes(batch.status)
            ? batch.status : 'invalid';
          audits.record({ type: 'BackfillRun', id: gapId + '-batch-' + now, at,
            details: { gapId, days, status, completeCoverage: batch.completeCoverage === true, ...stats } }, count(batch.queueCount));
          result = await audits.reconcile();
          if ((stats.candidates ?? 0) > 0 || healthStrictlyImproved) {
            gap.stalledBackfills = 0;
          } else if (health.gap && (health.ftsFailureCount > 0 || status === 'waiting_snapshot')) {
            gap.stalledBackfills = (count(gap.stalledBackfills) ?? 0) + 1;
          }
        } else {
          audits.record({ type: 'BackfillRun', id: gapId + '-failed-' + now, at,
            details: { gapId, days, status: state.error } });
          gap.stalledBackfills = (count(gap.stalledBackfills) ?? 0) + 1;
        }
        audits.finish(batch, result, verifiedScope);
        if (!state.error) {
          const { status } = state.batch;
          const audit = state.reconciliation;
          const verified = audit.total > 0 && audit.verified === audit.total && audit.total === gap.candidates &&
            ['pending', 'conflicts', 'invalid', 'unknown', 'failed', 'expired'].every(k => audit[k] === 0);
          const clean = ['invalid', 'unknownChat', 'ambiguous', 'conflicts', 'outsideWindow'].every(k => state.batch[k] === 0);
          if (verified && clean && state.batch.completeCoverage && !health.gap && !coverage(batch).gap &&
              ['staged', 'no_change'].includes(status) && state.batch.sourceCount > 0 && gap.scopeHash &&
              now - Date.parse(openedAt) <= days * DAY) {
            event('DataGap', gapId + '-closed', { gapId, status: 'closed', openedAt, closedAt: at,
              coverage: health, reconciliation: audit });
            if (gap.alert) queueReceipt(state, gap, 'recovery');
            state.lastClosedAt = at;
            state.gap = null;
          }
        }
      }
      dueAlert(state, now);
    }
    state.error ??= audits.recoveredError;
    persist();
    handlingAudit = false;
    const pendingClose = state.outbox.length && state.receipts.some(r => r.kind === 'recovery');
    await deliver(state, persist, notify, publish, now);
    if (pendingClose && !state.outbox.length) await deliver(state, persist, notify, publish, now);
    return report(state);
  } catch (error) {
    if (handlingAudit) await pendingAlerts(file, notify, now);
    throw error;
  } finally {
    release();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values } = parseArgs({ options: { apply: { type: 'boolean' }, 'first-observed-at': { type: 'string' } } });
    const result = await runIntegrity({ apply: values.apply, firstObservedAt: values['first-observed-at'] });
    console.log(JSON.stringify(result));
    if (result.error || result.evidencePending || result.receiptsPending) process.exitCode = 1;
  } catch (error) {
    const pending = ['integrity_backfill_unresolved', 'integrity_queue_unresolved', 'integrity_reconciliation_unresolved'];
    console.error(JSON.stringify({ status: pending.includes(error?.message) ? error.message : 'integrity_check_failed' }));
    process.exitCode = 1;
  }
}
