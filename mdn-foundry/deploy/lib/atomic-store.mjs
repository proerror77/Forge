/**
 * Unified Atomic JSON Store & Inode-Safe File Lock Primitive (`atomic-store.mjs`)
 *
 * Replaces scattered ad-hoc `readFileSync -> writeFileSync` mutations across MDNCompany
 * runtime state files (e.g. `contact-routing-vault.json`, watermark checkpoints) with:
 *   1. Inode-verified PID-liveness exclusive lockfiles (`0o600`, stale-PID reaping).
 *   2. Monotonic `revision` Compare-And-Swap (CAS) & atomic `tmp -> fsync -> rename(2) -> dir fsync`.
 *   3. Strict owner-only (`0o600`) permission enforcement.
 */
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  renameSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';

function sleepMs(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isProcessDead(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return err?.code === 'ESRCH';
  }
}

export function fsyncParentDirectoryBestEffort(targetPath) {
  let dirFd;
  try {
    dirFd = openSync(dirname(targetPath), constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
    fsyncSync(dirFd);
  } catch {
    // Best-effort on filesystems or platforms that reject directory fsync.
  } finally {
    if (dirFd !== undefined) {
      try { closeSync(dirFd); } catch {}
    }
  }
}

function removeLockIfUnchanged(lockPath, fd, expectedRaw) {
  if (expectedRaw !== undefined) {
    try {
      if (readFileSync(lockPath, 'utf8') !== expectedRaw) return false;
    } catch (err) {
      if (err?.code === 'ENOENT') return false;
      throw err;
    }
  }
  const orig = fstatSync(fd);
  const curr = statSync(lockPath, { throwIfNoEntry: false });
  if (!curr || curr.dev !== orig.dev || curr.ino !== orig.ino) return false;
  unlinkSync(lockPath);
  return true;
}

function reapStaleLock(lockPath, fd, raw, pid, staleMs) {
  const { dev, ino } = fstatSync(fd);
  const abandoned = [];
  for (;;) {
    const claim = `${lockPath}.reap-${dev}-${ino}-${abandoned.length}`;
    try {
      symlinkSync(String(process.pid), claim);
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      let reaper = 0;
      try {
        reaper = Number(readlinkSync(claim));
      } catch {
        return false;
      }
      if (!Number.isInteger(reaper) || reaper <= 0 || !isProcessDead(reaper)) return false;
      abandoned.push(claim);
      continue;
    }
    try {
      if (pid ? !isProcessDead(pid) : Date.now() - fstatSync(fd).mtimeMs <= staleMs) return false;
      if (!removeLockIfUnchanged(lockPath, fd, raw)) return false;
      for (const prev of abandoned) {
        try { unlinkSync(prev); } catch {}
      }
      return true;
    } finally {
      try { unlinkSync(claim); } catch {}
    }
  }
}

function checkExistingLockHolder(lockPath, staleMs) {
  let fd;
  try {
    fd = openSync(lockPath, 'r');
    const raw = readFileSync(fd, 'utf8');
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch {}
    const pid = Number(parsed?.pid);
    if (Number.isInteger(pid) && pid > 0) {
      if (!isProcessDead(pid)) return { held: true, owner: parsed?.owner ?? 'unknown', pid };
      return { cleared: reapStaleLock(lockPath, fd, raw, pid, staleMs) };
    }
    if (Date.now() - fstatSync(fd).mtimeMs > staleMs) {
      return { cleared: reapStaleLock(lockPath, fd, raw, null, staleMs) };
    }
    return { held: true, owner: 'initializing' };
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
    return { cleared: !lstatSync(lockPath, { throwIfNoEntry: false })?.isSymbolicLink() };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export async function withAtomicLock(lockPath, ownerLabel, fn, options = {}) {
  const staleMs = Number(options.staleMs ?? 120_000);
  const timeoutMs = Number(options.timeoutMs ?? 15_000);
  const nonBlocking = Boolean(options.nonBlocking);
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });

  const started = performance.now();
  let backoffMs = 40;
  for (;;) {
    let fd;
    try {
      fd = openSync(lockPath, 'wx', 0o600);
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      const status = checkExistingLockHolder(lockPath, staleMs);
      if (status?.cleared) continue;
      if (nonBlocking) return { acquired: false, holder: status };
      const remaining = timeoutMs - (performance.now() - started);
      if (remaining <= 0) {
        throw new Error(`Atomic lock timed out after ${timeoutMs}ms (${lockPath}, holder=${status?.owner ?? 'unknown'})`);
      }
      await sleepMs(Math.min(backoffMs, remaining));
      backoffMs = Math.min(backoffMs * 2, 1000);
      continue;
    }

    let writtenRaw;
    try {
      writtenRaw = JSON.stringify({
        pid: process.pid,
        token: randomUUID(),
        owner: String(ownerLabel || 'unknown'),
        acquiredAt: new Date().toISOString(),
        acquiredAtMs: Date.now(),
      });
      writeFileSync(fd, writtenRaw, 'utf8');
      fsyncSync(fd);
      const value = await fn();
      return nonBlocking ? { acquired: true, value } : value;
    } finally {
      try {
        removeLockIfUnchanged(lockPath, fd, writtenRaw);
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      } finally {
        closeSync(fd);
      }
    }
  }
}

export function writeAtomicJsonSync(targetPath, data, options = {}) {
  const mode = options.mode ?? 0o600;
  const dir = dirname(targetPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;
  const payload = JSON.stringify(data, null, 2) + '\n';
  let fd;
  try {
    fd = openSync(tmpPath, 'wx', mode);
    writeFileSync(fd, payload, 'utf8');
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    chmodSync(tmpPath, mode);
    renameSync(tmpPath, targetPath);
    fsyncParentDirectoryBestEffort(targetPath);
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
    if (existsSync(tmpPath)) {
      try { unlinkSync(tmpPath); } catch {}
    }
  }
}

export function readSafeJsonSync(targetPath, fallbackFactory = () => null) {
  if (!existsSync(targetPath)) return fallbackFactory();
  const st = lstatSync(targetPath);
  if (!st.isFile() || st.isSymbolicLink()) {
    throw new Error(`Refusing non-regular state file: ${targetPath}`);
  }
  return JSON.parse(readFileSync(targetPath, 'utf8'));
}

export async function updateAtomicCasJson(targetPath, ownerLabel, mutatorFn, options = {}) {
  const lockPath = options.lockPath || `${targetPath}.lock`;
  return await withAtomicLock(lockPath, ownerLabel, async () => {
    const current = readSafeJsonSync(targetPath, options.defaultFactory ?? (() => ({ version: 1, revision: 0 })));
    const prevRev = Number.isSafeInteger(current?.revision) && current.revision >= 0 ? current.revision : 0;
    if (options.expectedRevision !== undefined && options.expectedRevision !== prevRev) {
      const err = new Error(`CAS revision mismatch on ${targetPath}: expected ${options.expectedRevision}, got ${prevRev}`);
      err.code = 'CAS_CONFLICT';
      throw err;
    }
    const nextDraft = await mutatorFn(structuredClone(current));
    const nextDoc = {
      ...nextDraft,
      version: nextDraft?.version ?? 1,
      revision: prevRev + 1,
      updatedAt: new Date().toISOString(),
    };
    writeAtomicJsonSync(targetPath, nextDoc, { mode: options.mode ?? 0o600 });
    return nextDoc;
  }, options);
}
