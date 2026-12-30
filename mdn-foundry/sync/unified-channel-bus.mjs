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

import { chmodSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, closeSync, readFileSync, readlinkSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const DEFAULT_MDN_STATE_DIR = join(process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company'), 'state');
export const DEFAULT_BUS_LOCK_PATH = join(DEFAULT_MDN_STATE_DIR, 'comm-channel-bus.lock');
export const DEFAULT_UNIFIED_CACHE_PATH = join(DEFAULT_MDN_STATE_DIR, 'unified-channel-cache.json');

function sleepMs(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// 保留已打开的文件描述符，避免把后来者替换的同名文件当作自己的锁。
function removeIfUnchanged(lockPath, fd, expected) {
  if (expected !== undefined && readFileSync(lockPath, 'utf8') !== expected) return false;
  const original = fstatSync(fd);
  const current = statSync(lockPath, { throwIfNoEntry: false });
  if (current?.dev !== original.dev || current.ino !== original.ino) return false;
  unlinkSync(lockPath);
  return true;
}

function confirmedDead(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return err?.code === 'ESRCH';
  }
}

// 仅回收旧锁时竞争同一 inode 的资格。符号链接原子记录 PID，不留空标记窗口。
// 回收者中断时，后继者竞争下一位置，不能直接拔掉前一个标记再抢占。
function recoverStale(lockPath, fd, raw, pid, staleMs) {
  const { dev, ino } = fstatSync(fd);
  const abandoned = [];
  for (;;) {
    const claim = `${lockPath}.reap-${dev}-${ino}-${abandoned.length}`;
    try {
      symlinkSync(String(process.pid), claim);
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      const reaper = Number(readlinkSync(claim));
      if (!Number.isInteger(reaper) || reaper <= 0 || !confirmedDead(reaper)) return false;
      abandoned.push(claim);
      continue;
    }
    try {
      if (pid ? !confirmedDead(pid) : Date.now() - fstatSync(fd).mtimeMs <= staleMs) return false;
      if (!removeIfUnchanged(lockPath, fd, raw)) return false;
      for (const previous of abandoned) unlinkSync(previous);
      return true;
    } finally {
      unlinkSync(claim);
    }
  }
}

function inspectHolder(lockPath, staleMs) {
  let fd;
  try {
    fd = openSync(lockPath, 'r');
    const raw = readFileSync(fd, 'utf8');
    let info;
    try { info = JSON.parse(raw); } catch { /* 新锁可能还未写完 */ }
    const pid = Number(info?.pid);
    if (Number.isInteger(pid) && pid > 0) {
      if (!confirmedDead(pid)) return { owner: info.owner };
      return { cleared: recoverStale(lockPath, fd, raw, pid, staleMs) };
    }
    if (Date.now() - fstatSync(fd).mtimeMs > staleMs) {
      return { cleared: recoverStale(lockPath, fd, raw, null, staleMs) };
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
    // 创建失败后原持有者已释放，沿用当前预算重试。悬空链接仍须退避。
    return { cleared: !lstatSync(lockPath, { throwIfNoEntry: false })?.isSymbolicLink() };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export async function withChannelBusLock(ownerLabel, fn, options = {}) {
  const lockPath = options.lockPath || DEFAULT_BUS_LOCK_PATH;
  const staleMs = Number(options.staleMs ?? 600_000);
  const nonBlocking = Boolean(options.nonBlocking);
  mkdirSync(dirname(lockPath), { recursive: true });

  const start = performance.now();
  let timeoutMs = Number(options.timeoutMs ?? 120_000);
  let delayMs = 350;
  while (nonBlocking || performance.now() - start < timeoutMs) {
    let fd;
    try {
      fd = openSync(lockPath, 'wx', 0o600);
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      const holder = inspectHolder(lockPath, staleMs);
      if (holder?.cleared) continue;
      if (nonBlocking) {
        return { acquired: false, holderOwner: holder?.owner ?? 'unknown' };
      }
      if (options.timeoutMs == null && ownerLabel === 'personal-life-wechat-window') {
        timeoutMs = holder?.owner === 'mdn-company-comm-intake' ? 300_000 : 120_000;
      }
      const remaining = timeoutMs - (performance.now() - start);
      if (remaining <= 0) break;
      await sleepMs(Math.min(delayMs, remaining));
      delayMs = Math.min(delayMs * 2, 5000);
      continue;
    }

    let written;
    try {
      const raw = JSON.stringify({
        pid: process.pid,
        owner: String(ownerLabel || 'unknown'),
        acquiredAt: new Date().toISOString(),
        acquiredAtMs: Date.now(),
      });
      writeFileSync(fd, raw, 'utf8');
      fsyncSync(fd);
      written = raw;
      const value = await fn();
      return nonBlocking ? { acquired: true, value } : value;
    } finally {
      try {
        removeIfUnchanged(lockPath, fd, written);
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      } finally {
        closeSync(fd);
      }
    }
  }
  throw new Error(`Channel bus lock timed out after ${timeoutMs}ms (${lockPath})`);
}

export async function tryWithChannelBusLock(ownerLabel, fn, options = {}) {
  return await withChannelBusLock(ownerLabel, fn, { ...options, nonBlocking: true });
}

// 老缓存只有样本，无法还原未记录的会话数；checkedChatCount <= 0 绝不能算作完整覆盖。
export function summarizeWechatCoverage(meta) {
  const unknownShardCount = meta?.unknownShards?.length ?? 0;
  const staleChatCount = meta?.staleChatCount ?? null;
  const checkedChatCount = meta?.checkedChatCount ?? null;
  const zeroCheckedChats =
    meta?.checkedChatCount !== undefined && meta?.checkedChatCount !== null && !(Number(checkedChatCount) > 0);
  const partial = Boolean(
    zeroCheckedChats ||
    meta?.stale ||
    unknownShardCount ||
    staleChatCount ||
    meta?.staleChats?.length ||
    meta?.ftsFailureCount,
  );
  return {
    status: partial ? 'partial' : 'complete',
    ...(zeroCheckedChats ? { reason: 'zero_checked_chats' } : {}),
    unknownShardCount,
    checkedChatCount,
    staleChatCount,
    ftsFailureCount: meta?.ftsFailureCount ?? null,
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
  let prevSeq = 0;
  let prevDoc = null;
  if (existsSync(cachePath)) {
    try {
      const prev = JSON.parse(readFileSync(cachePath, 'utf8'));
      if (prev && typeof prev === 'object' && !Array.isArray(prev)) prevDoc = prev;
      if (Number.isSafeInteger(prev?.snapshotSeq) && prev.snapshotSeq >= 0) prevSeq = prev.snapshotSeq;
    } catch {}
  }
  const incomingStatus = snapshot.channelStatus && typeof snapshot.channelStatus === 'object'
    ? { ...snapshot.channelStatus }
    : {};
  const preserveWechat = Boolean(
    prevDoc &&
    incomingStatus.wechat === 'skipped' &&
    prevDoc.channelStatus?.wechat &&
    prevDoc.channelStatus.wechat !== 'skipped',
  );
  const preserveGmail = Boolean(
    prevDoc &&
    incomingStatus.gmail === 'skipped' &&
    prevDoc.channelStatus?.gmail &&
    prevDoc.channelStatus.gmail !== 'skipped',
  );
  if (preserveWechat) incomingStatus.wechat = prevDoc.channelStatus.wechat;
  if (preserveGmail) incomingStatus.gmail = prevDoc.channelStatus.gmail;

  const mergedChannelMeta = {
    ...(preserveWechat && prevDoc.channelMeta?.wechat ? { wechat: prevDoc.channelMeta.wechat } : {}),
    ...(snapshot.channelMeta && typeof snapshot.channelMeta === 'object' ? snapshot.channelMeta : {}),
  };
  const mergedRoutedKeys = {};
  if (prevDoc?.companyRoutedRawKeys && typeof prevDoc.companyRoutedRawKeys === 'object') {
    for (const [k, v] of Object.entries(prevDoc.companyRoutedRawKeys)) {
      if ((preserveWechat && v?.channel === 'wechat') || (preserveGmail && v?.channel === 'gmail')) {
        mergedRoutedKeys[k] = v;
      }
    }
  }
  Object.assign(mergedRoutedKeys, snapshot.companyRoutedRawKeys || {});

  const nextWechatList = preserveWechat && Array.isArray(prevDoc.channels?.wechat)
    ? prevDoc.channels.wechat
    : (Array.isArray(snapshot.channels?.wechat) ? snapshot.channels.wechat : []);
  const nextGmailList = preserveGmail && Array.isArray(prevDoc.channels?.gmail)
    ? prevDoc.channels.gmail
    : (Array.isArray(snapshot.channels?.gmail) ? snapshot.channels.gmail : []);

  const nowMs = Number.isFinite(options.nowMs) ? Number(options.nowMs) : Date.now();
  const nowIso = snapshot.generatedAt || new Date(nowMs).toISOString();
  const winHours = Number(snapshot.windowHours ?? 48);

  const resolveChannelProvenance = (ch, preserved) => {
    if (preserved) {
      const prevAt = prevDoc?.channelGeneratedAt?.[ch] ?? prevDoc?.generatedAt ?? null;
      const rawPrevMs = prevDoc?.channelGeneratedAtMs?.[ch] ?? prevDoc?.generatedAtMs;
      const prevMs = rawPrevMs !== null && rawPrevMs !== undefined && Number.isFinite(Number(rawPrevMs))
        ? Number(rawPrevMs)
        : null;
      const rawPrevWin = prevDoc?.channelWindowHours?.[ch] ?? prevDoc?.windowHours;
      const prevWin = rawPrevWin !== null && rawPrevWin !== undefined && Number.isFinite(Number(rawPrevWin))
        ? Number(rawPrevWin)
        : null;
      return { generatedAt: prevAt, generatedAtMs: prevMs, windowHours: prevWin };
    }
    if (snapshot.channelStatus?.[ch] === 'skipped') {
      return { generatedAt: null, generatedAtMs: null, windowHours: null };
    }
    return { generatedAt: nowIso, generatedAtMs: nowMs, windowHours: winHours };
  };
  const wechatProv = resolveChannelProvenance('wechat', preserveWechat);
  const gmailProv = resolveChannelProvenance('gmail', preserveGmail);

  const payload = {
    version: 1,
    snapshotSeq: prevSeq + 1,
    generatedAt: nowIso,
    generatedAtMs: nowMs,
    windowHours: winHours,
    channelGeneratedAt: {
      wechat: wechatProv.generatedAt,
      gmail: gmailProv.generatedAt,
    },
    channelGeneratedAtMs: {
      wechat: wechatProv.generatedAtMs,
      gmail: gmailProv.generatedAtMs,
    },
    channelWindowHours: {
      wechat: wechatProv.windowHours,
      gmail: gmailProv.windowHours,
    },
    source: snapshot.source || 'mdn-company-comm-intake',
    channelStatus: incomingStatus,
    ...(Object.keys(mergedChannelMeta).length > 0 ? { channelMeta: mergedChannelMeta } : {}),
    companyRoutedRawKeys: mergedRoutedKeys,
    channels: {
      wechat: nextWechatList.map(withoutWechatPreviews).filter(Boolean),
      gmail: nextGmailList,
    },
  };
  const tmpPath = `${cachePath}.${process.pid}.tmp`;
  const fd = openSync(tmpPath, 'w', 0o600);
  try {
    writeFileSync(fd, JSON.stringify(payload), 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    chmodSync(tmpPath, 0o600);
  } catch {
    // ignore
  }
  renameSync(tmpPath, cachePath);
  let dirFd;
  try {
    dirFd = openSync(dirname(cachePath), constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
    fsyncSync(dirFd);
  } catch {
    // Best-effort parent directory fsync
  } finally {
    if (dirFd !== undefined) {
      try { closeSync(dirFd); } catch {}
    }
  }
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
  const nowMs = Number.isFinite(options.nowMs) ? Number(options.nowMs) : Date.now();
  const requestedChannel = typeof options.channel === 'string' && options.channel.trim()
    ? options.channel.trim()
    : null;
  if (!existsSync(cachePath)) return null;
  try {
    const raw = JSON.parse(readFileSync(cachePath, 'utf8'));
    if (raw?.version !== 1) return null;

    const evaluateChannel = ch => {
      if (raw.channelStatus?.[ch] === 'skipped') {
        return { fresh: false, ageMs: Infinity };
      }
      const hasPerChTs = Boolean(
        raw.channelGeneratedAtMs && Object.prototype.hasOwnProperty.call(raw.channelGeneratedAtMs, ch),
      );
      const chGenMs = hasPerChTs ? raw.channelGeneratedAtMs[ch] : raw.generatedAtMs;
      if (chGenMs === null || chGenMs === undefined || !Number.isFinite(Number(chGenMs))) {
        return { fresh: false, ageMs: Infinity };
      }
      const chAgeMs = nowMs - Number(chGenMs);
      const hasPerChWin = Boolean(
        raw.channelWindowHours && Object.prototype.hasOwnProperty.call(raw.channelWindowHours, ch),
      );
      const chWin = hasPerChWin ? raw.channelWindowHours[ch] : raw.windowHours;
      if (chWin === null || chWin === undefined || !Number.isFinite(Number(chWin))) {
        return { fresh: false, ageMs: chAgeMs };
      }
      const fresh = Number.isFinite(chAgeMs) && chAgeMs >= 0 && chAgeMs <= maxAgeMs && Number(chWin) >= minWindowHours;
      return { fresh, ageMs: chAgeMs };
    };

    const scrubExpiredChannel = ch => {
      const hasPerChMeta = Boolean(
        (raw.channelGeneratedAtMs && Object.prototype.hasOwnProperty.call(raw.channelGeneratedAtMs, ch)) ||
        (raw.channelWindowHours && Object.prototype.hasOwnProperty.call(raw.channelWindowHours, ch)),
      );
      if (!hasPerChMeta) return;
      if (evaluateChannel(ch).fresh) return;
      raw.channelStatus = {
        ...(raw.channelStatus || {}),
        [ch]: raw.channelStatus?.[ch] === 'skipped' ? 'skipped' : 'expired',
      };
      raw.channels = {
        ...(raw.channels || {}),
        [ch]: [],
      };
      if (ch === 'wechat' && raw.channelMeta?.wechat) {
        raw.channelMeta = {
          ...raw.channelMeta,
          wechat: { ...raw.channelMeta.wechat, stale: true, expired: true },
        };
      }
    };

    if (requestedChannel !== null) {
      if (requestedChannel !== 'wechat' && requestedChannel !== 'gmail') return null;
      const chEval = evaluateChannel(requestedChannel);
      if (!chEval.fresh) return null;
      for (const sibling of ['wechat', 'gmail']) {
        if (sibling !== requestedChannel) scrubExpiredChannel(sibling);
      }
      if (Array.isArray(raw.channels?.wechat)) {
        raw.channels.wechat = raw.channels.wechat.map(withoutWechatPreviews).filter(Boolean);
      }
      return { ...raw, ageMs: chEval.ageMs };
    }

    const ageMs = nowMs - Number(raw.generatedAtMs || 0);
    if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > maxAgeMs) return null;
    if (Number(raw.windowHours || 0) < minWindowHours) return null;
    scrubExpiredChannel('wechat');
    scrubExpiredChannel('gmail');
    if (Array.isArray(raw.channels?.wechat)) {
      raw.channels.wechat = raw.channels.wechat.map(withoutWechatPreviews).filter(Boolean);
    }
    return { ...raw, ageMs };
  } catch {
    return null;
  }
}
