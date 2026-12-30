// Local retention and recovery only. The primary snapshot is never modified.
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  readdirSync, renameSync, rmSync, unlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { runBackfill } from './wechat-backfill.mjs';

const DAY = 86_400_000;
const FORMAT = 'wechat-archive-v1';
const ARCHIVE = /^wechat-v1-([a-f0-9]{64})\.json$/;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const stat = file => lstatSync(file, { throwIfNoEntry: false });

function check(condition) {
  if (!condition) throw new Error('invalid local backup');
}

function checkPath(file) {
  for (let p = file; p !== dirname(p); p = dirname(p)) {
    // macOS provides these system aliases for temporary directories.
    if (process.platform === 'darwin' && ['/var', '/tmp'].includes(p)) continue;
    check(!stat(p)?.isSymbolicLink());
  }
}

function readFile(file) {
  check(stat(file)?.isFile());
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    check(fstatSync(fd).isFile());
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

function snapshotView(current) {
  if (!current) return null;
  const hasPerChannelAt = Boolean(
    current.channelGeneratedAt && Object.prototype.hasOwnProperty.call(current.channelGeneratedAt, 'wechat'),
  );
  const hasPerChannelMs = Boolean(
    current.channelGeneratedAtMs && Object.prototype.hasOwnProperty.call(current.channelGeneratedAtMs, 'wechat'),
  );
  const generatedAt = hasPerChannelAt ? current.channelGeneratedAt.wechat : current.generatedAt;
  const generatedAtMs = hasPerChannelMs ? current.channelGeneratedAtMs.wechat : current.generatedAtMs;
  const chats = current.channels?.wechat;
  return {
    generatedAt, generatedAtMs,
    channelStatus: { wechat: current.channelStatus?.wechat },
    channelMeta: { wechat: current.channelMeta?.wechat },
    channels: { wechat: chats },
  };
}

// Exclude changing capture metadata, other channels, display names and summaries
// from the content hash and the archive. Identity comes from the live snapshot.
function archiveBody(view) {
  const wechat = [];
  for (const { rawKey, messages } of view?.channels?.wechat ?? []) {
    check(typeof rawKey === 'string' && /^wx:.+/.test(rawKey) && Array.isArray(messages));
    const kept = messages.filter(m => m && !m.fromSessionSummary && !m.preview && !m.isPreview && m.text && m.id)
      .map(({ id, occurredAt, direction, text, sender, senderId }) =>
        ({ id, occurredAt, direction, text, sender, senderId }))
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));
    if (kept.length) wechat.push({ rawKey, messages: kept });
  }
  wechat.sort((a, b) => a.rawKey.localeCompare(b.rawKey));
  return wechat.length ? JSON.stringify({ format: FORMAT, channels: { wechat } }) : null;
}

function rotate(folder, view, now, maxBytes, maxArchives) {
  const captured = view?.generatedAtMs ?? Date.parse(view?.generatedAt);
  const cutoff = now - 31 * DAY;
  const body = Number.isFinite(captured) && captured >= cutoff && captured <= now && archiveBody(view);
  const archiveSkipped = !!body && Buffer.byteLength(body) > maxBytes;
  if (body && !archiveSkipped) {
    const file = join(folder, 'wechat-v1-' + hash(body) + '.json');
    if (!stat(file)) {
      const temp = join(folder, randomUUID() + '.tmp');
      try {
        writeFileSync(temp, body, { mode: 0o600, flag: 'wx' });
        utimesSync(temp, captured / 1000, captured / 1000);
        renameSync(temp, file);
      } finally {
        rmSync(temp, { force: true });
      }
    }
  }
  const files = [];
  for (const name of readdirSync(folder)) {
    const match = ARCHIVE.exec(name);
    if (!match) continue;
    const file = join(folder, name);
    const info = stat(file);
    check(info?.isFile() && info.nlink === 1 && !(info.mode & 0o077));
    files.push({ file, size: info.size, time: info.mtimeMs, digest: match[1] });
  }
  files.sort((a, b) => b.time - a.time || a.file.localeCompare(b.file));
  const keep = [];
  let archiveBytes = 0;
  for (const item of files) {
    if (item.time < cutoff || keep.length >= maxArchives || archiveBytes + item.size > maxBytes) {
      // Never remove an unrelated file merely because its name happens to match.
      loadArchive(item);
      unlinkSync(item.file);
    } else {
      archiveBytes += item.size;
      keep.push(item);
    }
  }
  return { keep, archiveBytes, archiveSkipped };
}

function loadArchive(item) {
  const raw = readFile(item.file);
  check(hash(raw) === item.digest);
  const doc = JSON.parse(raw);
  check(doc.format === FORMAT && Array.isArray(doc.channels?.wechat));
  return doc.channels.wechat;
}

// The exporter, not this monitor, attests to completeness. Ordinary exports
// remain useful for filling individual holes but cannot close an outage.
function scopeHash(rows) {
  return hash(JSON.stringify(rows.map(c => c.rawKey).sort()));
}
function covers(data, manifest, view, start, expected, since, now) {
  try {
    const end = view.generatedAtMs ?? Date.parse(view.generatedAt);
    const proof = JSON.parse(readFile(manifest));
    if (proof.format !== 'wechat-complete-v1' || proof.sha256 !== hash(data) ||
        !expected || Date.parse(start) < since || !(Date.parse(proof.from) <= Date.parse(start)) ||
        !(Date.parse(proof.through) >= end && Date.parse(proof.through) <= now && end >= Date.parse(start))) return false;
    const chats = JSON.parse(data).channels.wechat;
    if (scopeHash(chats) !== expected || scopeHash(view.channels.wechat) !== expected ||
        chats.length !== view.channelMeta.wechat.checkedChatCount) return false;
    const rows = chats.flatMap(c => c.messages);
    return rows.length === proof.messageCount && rows.length > 0 &&
      rows.every(m => !m.preview && !m.isPreview && Date.parse(m.occurredAt) >= since && Date.parse(m.occurredAt) <= now);
  } catch { return false; }
}

function recoverSources({ view, keep, inbox, temp, since, now, report, gapOpenedAt, expectedScopeHash }) {
  const sources = [];
  const latest = new Map();
  for (const chat of view.channels.wechat) {
    for (const msg of chat.messages) {
      if (!msg || msg.fromSessionSummary || msg.preview || msg.isPreview || !msg.text || !msg.id) continue;
      const ts = Date.parse(msg.occurredAt);
      if (ts <= now && ts > (latest.get(chat.rawKey) ?? 0)) latest.set(chat.rawKey, ts);
    }
  }
  // A rolling head naturally drops old rows. Restore only a demonstrated
  // regression of that chat's head. Older holes require an explicit export.
  for (const item of keep) {
    if (item.time < since || item.time > now) continue;
    const wechat = [];
    for (const { rawKey, messages } of loadArchive(item)) {
      const head = latest.get(rawKey);
      if (!head) continue;
      const newer = messages.filter(m => Date.parse(m.occurredAt) > head);
      if (newer.length) wechat.push({ rawKey, messages: newer });
    }
    if (wechat.length) {
      const path = join(temp, item.digest + '.json');
      writeFileSync(path, JSON.stringify({ channels: { wechat } }), { mode: 0o600, flag: 'wx' });
      sources.push(path);
    }
  }
  report.historySourceCount = sources.length;
  if (inbox && stat(inbox)) {
    check(stat(inbox).isDirectory());
    for (const name of readdirSync(inbox).sort()) {
      if (name.startsWith('.') || !/\.jsonl?$/i.test(name)) continue;
      const path = join(temp, 'export-' + sources.length + '.json');
      const data = readFile(join(inbox, name));
      const manifest = join(inbox, name + '.coverage');
      if (stat(manifest) && covers(data, manifest, view, gapOpenedAt, expectedScopeHash, since, now))
        report.completeCoverage = true;
      writeFileSync(path, data, { mode: 0o600, flag: 'wx' });
      sources.push(path);
      report.inboxSourceCount++;
    }
  }
  report.sourceCount = sources.length;
  return sources.flatMap(path => ['--source', path]);
}

export function isValidBackfillWindowDays(days) {
  return [3, 7, 30].includes(days) || (Number.isSafeInteger(days) && days > 30 && days <= 90);
}

export function normalizeBackfillWindowDays(rawDays) {
  const n = Math.ceil(Number(rawDays));
  if (!Number.isFinite(n) || n <= 3) return 3;
  if (n <= 7) return 7;
  if (n <= 30) return 30;
  return Math.min(90, n);
}

export async function prepareBackfill({
  snapshotPath, dir, inbox, queuePath: explicitQueue, gapOpenedAt, expectedScopeHash, sinceMs = 0, now = Date.now(), days = 3, run = false, activeGap = false,
  maxBytes = 128 * 1024 * 1024, maxArchives = 91 * 24 * 6,
}) {
  try {
    check(isValidBackfillWindowDays(days) && Number.isSafeInteger(now));
    check([maxBytes, maxArchives].every(n => Number.isSafeInteger(n) && n > 0));
    const root = resolve(dir), folder = join(root, 'archive'), queuePath = explicitQueue ? resolve(explicitQueue) : join(root, 'candidates.json');
    check(dirname(queuePath) === root && /^(wx-gap-[0-9]+-)?candidates[.]json$/.test(queuePath.slice(root.length + 1)));
    check(Number.isSafeInteger(sinceMs) && sinceMs >= 0 && sinceMs <= now);
    const input = resolve(snapshotPath);
    check(input !== queuePath);
    checkPath(input);
    checkPath(folder);
    checkPath(queuePath);
    if (inbox) {
      inbox = resolve(inbox);
      checkPath(inbox);
      check(inbox !== folder && inbox !== root);
    }
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    check(!(stat(folder).mode & 0o077));
    const view = snapshotView(stat(input) ? JSON.parse(readFile(input)) : null);
    const temp = mkdtempSync(join(root, '.backfill-'));
    try {
      const copy = join(temp, 'snapshot.json');
      if (view) writeFileSync(copy, JSON.stringify(view), { mode: 0o600, flag: 'wx' });
      const args = ['--snapshot', copy, '--output', queuePath];
      const initial = runBackfill(args, now);
      const { keep, archiveBytes, archiveSkipped } = rotate(folder, view, now, maxBytes, maxArchives);
      const report = { ...initial, queuePath, completeCoverage: false,
        scopeHash: Array.isArray(view?.channels?.wechat) ? scopeHash(view.channels.wechat) : null, archiveCount: keep.length, archiveBytes, archiveSkipped,
        sourceCount: 0, historySourceCount: 0, inboxSourceCount: 0 };
      if (!run || (!initial.coverage.gap && !activeGap) || initial.status === 'waiting_snapshot') return report;
      if (!initial.coverage.gap) {
        // A fresh head alone does not resolve a previously recorded outage.
        view.channelMeta.wechat.stale = true;
        writeFileSync(copy, JSON.stringify(view));
      }
      const since = Math.max(now - days * DAY, sinceMs);
      const sourceArgs = recoverSources({ view, keep, inbox, temp, since, now, report, gapOpenedAt, expectedScopeHash });
      // A certified export is checked in full, including rows already cached
      // by the primary reader. The ledger still checks for prior writes.
      if (report.completeCoverage) {
        for (const chat of view.channels.wechat) chat.messages = [];
        writeFileSync(copy, JSON.stringify(view));
      }
      const staged = join(temp, 'queue.json');
      if (stat(queuePath)) {
        const info = stat(queuePath);
        check(info.isFile() && info.nlink === 1 && !(info.mode & 0o077));
        writeFileSync(staged, readFile(queuePath), { mode: 0o600, flag: 'wx' });
      }
      const result = runBackfill(['--snapshot', copy, '--output', staged, '--stage', '--since', new Date(since).toISOString(), ...sourceArgs], now);
      if (result.status === 'staged') renameSync(staged, queuePath);
      const queueCount = stat(queuePath) ? JSON.parse(readFile(queuePath)).channels.wechat
        .reduce((n, chat) => n + chat.messages.length, 0) : 0;
      return { ...report, ...result, queueCount, coverage: initial.coverage };
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  } catch {
    // Do not put paths, peer identifiers, JSON fragments or message text in a receipt.
    throw new Error('微信备份或补录失败，请检查本地文件、权限、格式和并发锁');
  }
}
