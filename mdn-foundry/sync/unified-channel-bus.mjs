/**
 * Unified 4-Channel Single-Flight Lock & Shared Snapshot Bus
 *
 * Coordinates raw channel acquisition (`wechat`, `feishu_im`, `feishu_mail`, `gmail`)
 * between MDNCompany (127.0.0.1:4780) and PersonalLife (127.0.0.1:4781) so:
 *   1. `wx` and `gws_bridge.py` never contend concurrently across launchd jobs.
 *   2. Freshly collected WeChat/Gmail payloads and semantic routing decisions are shared
 *      via an atomic 0600 snapshot (`~/.mdn-company/state/unified-channel-cache.json`).
 *   3. Company-bound messages (even from personal WeChat/Gmail) bind to MDNCompany while
 *      personal/friend threads remain isolated in PersonalLife.
 */

import { chmodSync, existsSync, mkdirSync, openSync, closeSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const DEFAULT_MDN_STATE_DIR = join(process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company'), 'state');
export const DEFAULT_BUS_LOCK_PATH = join(DEFAULT_MDN_STATE_DIR, 'comm-channel-bus.lock');
export const DEFAULT_UNIFIED_CACHE_PATH = join(DEFAULT_MDN_STATE_DIR, 'unified-channel-cache.json');

function sleepMs(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function tryClearStaleLock(lockPath, staleMs) {
  try {
    const raw = readFileSync(lockPath, 'utf8');
    const info = JSON.parse(raw);
    const ageMs = Date.now() - Number(info?.acquiredAtMs || 0);
    if (ageMs > staleMs || (info?.pid && !isPidAlive(Number(info.pid)))) {
      unlinkSync(lockPath);
      return true;
    }
  } catch {
    try {
      const st = statSync(lockPath);
      if (Date.now() - st.mtimeMs > staleMs) {
        unlinkSync(lockPath);
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

export async function withChannelBusLock(ownerLabel, fn, options = {}) {
  const lockPath = options.lockPath || DEFAULT_BUS_LOCK_PATH;
  const timeoutMs = Number(options.timeoutMs ?? 120_000);
  const staleMs = Number(options.staleMs ?? 600_000);
  mkdirSync(dirname(lockPath), { recursive: true });

  const deadline = Date.now() + timeoutMs;
  let acquired = false;
  while (Date.now() < deadline) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      writeFileSync(
        fd,
        JSON.stringify({
          pid: process.pid,
          owner: String(ownerLabel || 'unknown'),
          acquiredAt: new Date().toISOString(),
          acquiredAtMs: Date.now(),
        }),
        'utf8',
      );
      closeSync(fd);
      acquired = true;
      break;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      tryClearStaleLock(lockPath, staleMs);
      await sleepMs(350);
    }
  }

  if (!acquired) {
    throw new Error(`Channel bus lock timed out after ${timeoutMs}ms (${lockPath})`);
  }

  try {
    return await fn();
  } finally {
    try {
      unlinkSync(lockPath);
    } catch {
      // ignore if already removed
    }
  }
}

// 老缓存只有样本，无法还原未记录的会话数。
export function summarizeWechatCoverage(meta) {
  const unknownShardCount = meta.unknownShards?.length ?? 0;
  const staleChatCount = meta.staleChatCount ?? null;
  const partial = meta.stale || unknownShardCount || staleChatCount || meta.staleChats?.length || meta.ftsFailureCount;
  return {
    status: partial ? 'partial' : 'complete',
    unknownShardCount,
    checkedChatCount: meta.checkedChatCount ?? null,
    staleChatCount,
    ftsFailureCount: meta.ftsFailureCount ?? null,
  };
}

// A session preview has no reliable message ID, direction or timestamp.
// Keep it in raw diagnostics only, including when reading older snapshots.
export function withoutWechatPreviews(conv) {
  if (!Array.isArray(conv?.messages) || !conv.messages.some(m => m?.fromSessionSummary)) return conv;
  const messages = conv.messages.filter(m => !m?.fromSessionSummary);
  if (!messages.length) return null;
  return {
    ...conv,
    messages,
    occurredAt: messages.at(-1).occurredAt,
    direction: messages.some(m => m.direction === 'inbound') ? 'inbound' : 'outbound',
  };
}

export function writeUnifiedChannelSnapshot(snapshot, options = {}) {
  const cachePath = options.cachePath || DEFAULT_UNIFIED_CACHE_PATH;
  mkdirSync(dirname(cachePath), { recursive: true });
  const payload = {
    version: 1,
    generatedAt: snapshot.generatedAt || new Date().toISOString(),
    generatedAtMs: Date.now(),
    windowHours: Number(snapshot.windowHours ?? 48),
    source: snapshot.source || 'mdn-company-comm-intake',
    channelStatus: snapshot.channelStatus || {},
    ...(snapshot.channelMeta && typeof snapshot.channelMeta === 'object'
      ? { channelMeta: snapshot.channelMeta }
      : {}),
    companyRoutedRawKeys: snapshot.companyRoutedRawKeys || {},
    channels: {
      wechat: Array.isArray(snapshot.channels?.wechat)
        ? snapshot.channels.wechat.map(withoutWechatPreviews).filter(Boolean) : [],
      gmail: Array.isArray(snapshot.channels?.gmail) ? snapshot.channels.gmail : [],
    },
  };
  const tmpPath = `${cachePath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(tmpPath, 0o600);
  } catch {
    // ignore
  }
  renameSync(tmpPath, cachePath);
  const wechatMeta = payload.channelMeta?.wechat;
  const coverage = wechatMeta && summarizeWechatCoverage(wechatMeta);
  return {
    path: cachePath,
    wechatCount: payload.channels.wechat.length,
    gmailCount: payload.channels.gmail.length,
    ...(wechatMeta
      ? {
          wechatTelemetry: {
            stale: coverage.status === 'partial',
            unknownShards: Array.isArray(wechatMeta.unknownShards) ? wechatMeta.unknownShards : [],
            checkedChatCount: coverage.checkedChatCount,
            staleChatCount: coverage.staleChatCount,
            ftsFailureCount: coverage.ftsFailureCount,
            ftsFallbackUsed: Boolean(wechatMeta.ftsFallbackUsed),
            ftsRecoveredThreads: Number(wechatMeta.ftsRecoveredThreads ?? 0),
            ftsRecoveredMessages: Number(wechatMeta.ftsRecoveredMessages ?? 0),
            ftsLatestTs:
              Number.isFinite(Number(wechatMeta.ftsLatestTs)) && Number(wechatMeta.ftsLatestTs) > 0
                ? Number(wechatMeta.ftsLatestTs)
                : null,
          },
        }
      : {}),
  };
}

export function readFreshUnifiedChannelSnapshot(options = {}) {
  const cachePath = options.cachePath || DEFAULT_UNIFIED_CACHE_PATH;
  const maxAgeMs = Number(options.maxAgeMs ?? 30 * 60_000);
  const minWindowHours = Number(options.minWindowHours ?? 24);
  if (!existsSync(cachePath)) return null;
  try {
    const raw = JSON.parse(readFileSync(cachePath, 'utf8'));
    if (raw?.version !== 1) return null;
    const ageMs = Date.now() - Number(raw.generatedAtMs || 0);
    if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > maxAgeMs) return null;
    if (Number(raw.windowHours || 0) < minWindowHours) return null;
    if (Array.isArray(raw.channels?.wechat)) {
      raw.channels.wechat = raw.channels.wechat.map(withoutWechatPreviews).filter(Boolean);
    }
    return { ...raw, ageMs };
  } catch {
    return null;
  }
}
