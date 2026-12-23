/**
 * Read-Only WeChat `message_fts.db` Fallback Helper (Item #70)
 *
 * Strictly read-only, zero external npm dependencies, and mirrored identically in both:
 *   - `personal-foundry/sync/wechat-fts-fallback.mjs`
 *   - `mdn-foundry/sync/wechat-fts-fallback.mjs`
 *
 * On macOS with SIP enabled + Hardened Runtime WeChat 4.1.13, WeChat rolls over to
 * newer encrypted message shards (e.g. `message/message_1.db`) whose keys may be absent
 * from legacy KeyStore snapshots, causing `wx --with-meta history` to report
 * `meta.unknown_shards` and miss recent messages. Meanwhile `wx-cli decrypt --incremental`
 * cleanly decrypts `message/message_fts.db` and `contact/contact.db` into
 * `$HOME/Library/Caches/wx-cli/<account_dir>/db_storage/`, where WeChat continuously
 * indexes all new text/link/quote/mini-program messages across `message_fts_v4_*_content`.
 *
 * Design guarantees:
 *   1. Strictly additive — never invoked when `wx` history is healthy.
 *   2. Strictly read-only — opens SQLite via `sqlite3 -readonly -json` (preferred on Node 22
 *      to avoid `ExperimentalWarning` stderr noise) or `node:sqlite` `DatabaseSync(..., { readOnly: true })`.
 *   3. Strictly non-fatal — missing `wx-cli`, locked shards, or missing/corrupt DBs degrade cleanly.
 *   4. Self-contained — zero relative imports outside Node built-ins so standalone runtime
 *      directories (`~/.mdn-personal/runtime/sync/` and `~/.mdn-company/runtime/sync/`) work independently.
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_WX_CLI_CACHE_DIR = join(homedir(), 'Library', 'Caches', 'wx-cli');
export const DEFAULT_WX_CLI_BIN = join(homedir(), '.local', 'bin', 'wx-cli');
export const DEFAULT_REFRESH_TIMEOUT_MS = 25_000;
export const DEFAULT_SQLITE_TIMEOUT_MS = 15_000;
export const STALE_LAG_THRESHOLD_SEC = 120;

const FTS_CONTENT_TABLE_RE = /^message_fts_v4_[A-Za-z0-9_]+_content$/;
const TAG_PREFIX_RE = /^\[[^\]]{1,16}\]\s*/;
const UNKNOWN_SHARD_STDERR_PATTERNS = [
  /decrypt\s+err\s+(message\/message_\d+\.db)/gi,
  /不认识的分片\s+(message\/message_\d+\.db)/gi,
  /unknown[_ ]shard[s]?\s*[:=\[]?\s*["']?(message\/message_\d+\.db)/gi,
];

function compareStrings(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

const FTS_LOCAL_TYPE_LABELS = new Map([
  [1, '文本'],
  [48, '位置'],
  [244813135921, '引用'],
  [17179869233, '链接'],
  [21474836529, '链接'],
  [154618822705, '小程序'],
  [25769803825, '文件'],
]);

/**
 * Convert a WeChat timestamp (Unix seconds, Unix ms, Beijing local datetime, or ISO string)
 * to integer Unix epoch seconds. Returns `null` when invalid or non-positive.
 */
export function toUnixSeconds(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw <= 0) return null;
    const sec = raw > 1e11 ? Math.floor(raw / 1000) : Math.floor(raw);
    return sec > 0 ? sec : null;
  }
  const str = String(raw).trim();
  if (!str) return null;
  if (/^\d{10}$/.test(str)) {
    const n = Number(str);
    return n > 0 ? n : null;
  }
  if (/^\d{13}$/.test(str)) {
    const n = Math.floor(Number(str) / 1000);
    return n > 0 ? n : null;
  }
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/.test(str)) {
    const normalized = str.replace(' ', 'T');
    const withSec = normalized.length === 16 ? `${normalized}:00+08:00` : `${normalized}+08:00`;
    const ms = Date.parse(withSec);
    return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : null;
  }
  const ms = Date.parse(str);
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : null;
}

/**
 * Check whether a message only carries minute-precision timestamp (e.g. `time: "2026-12-07 21:16"`
 * without numeric `timestamp` or `create_time`).
 */
function hasMinuteOnlyTimestamp(msg) {
  if (!msg || typeof msg !== 'object') return false;
  if (toUnixSeconds(msg.timestamp ?? msg.create_time) !== null) return false;
  const raw = String(msg.time ?? '').trim();
  return /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/.test(raw);
}

/**
 * Extract Unix epoch seconds from a message object across wx / FTS / unified-bus shapes.
 */
export function extractMessageUnixTs(msg) {
  if (!msg || typeof msg !== 'object') return null;
  return (
    toUnixSeconds(msg.timestamp) ??
    toUnixSeconds(msg.create_time) ??
    toUnixSeconds(msg.occurredAt) ??
    toUnixSeconds(msg.time)
  );
}

/**
 * Compute maximum Unix epoch seconds across an array of messages, falling back to `fallbackTs`.
 */
export function getLatestMessageUnixTs(messages, fallbackTs = 0) {
  let latest = Number.isFinite(Number(fallbackTs)) && Number(fallbackTs) > 0 ? Math.floor(Number(fallbackTs)) : 0;
  if (!Array.isArray(messages)) return latest;
  for (const m of messages) {
    const ts = extractMessageUnixTs(m);
    if (ts !== null && ts > latest) {
      latest = ts;
    }
  }
  return latest;
}

/**
 * Normalize message text for cross-source deduplication.
 */
export function normalizeMessageTextForDedupe(raw) {
  return String(raw ?? '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Deterministic short content digest for WeChat dedupe and tie-breaking.
 */
export function computeWechatContentHash(rawText) {
  const norm = normalizeMessageTextForDedupe(rawText);
  return createHash('sha256').update(norm).digest('hex').slice(0, 16);
}

/**
 * Extract a deterministic message identifier across wx-cli (`server_id`),
 * wx-legacy (`local_id`), FTS (`id: fts:...`), and fixture (`id`/`message_id`) shapes.
 */
export function extractWechatMessageStableId(msg) {
  if (!msg || typeof msg !== 'object') return '';
  for (const key of ['id', 'message_id']) {
    const val = msg[key];
    if (typeof val === 'string' || typeof val === 'number') {
      const clean = String(val).trim();
      if (clean && clean !== '0') return clean;
    }
  }
  const srv = msg.server_id;
  if (srv !== undefined && srv !== null) {
    const cleanSrv = String(srv).trim();
    if (cleanSrv && cleanSrv !== '0') {
      return `wx-srv:${cleanSrv}`;
    }
  }
  const loc = msg.local_id;
  if (loc !== undefined && loc !== null) {
    const cleanLoc = String(loc).trim();
    if (cleanLoc && cleanLoc !== '0') {
      const ts = extractMessageUnixTs(msg) ?? 0;
      return `wx-local:${cleanLoc}:${ts}`;
    }
  }
  return '';
}

/**
 * Extract encrypted/unknown message shard names (e.g. `message/message_1.db`)
 * emitted on stderr by `wx-cli` (`decrypt err message/message_1.db: ...`) or `wx-legacy`.
 */
export function extractUnknownShardsFromStderr(stderr) {
  if (!stderr) return [];
  const text = String(stderr);
  const found = new Set();
  for (const re of UNKNOWN_SHARD_STDERR_PATTERNS) {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(text)) !== null) {
      const shard = String(match[1] ?? '').trim();
      if (shard) found.add(shard);
    }
  }
  return [...found].sort();
}

/**
 * Map WeChat FTS `local_type` (`c3`) to a human-readable type label.
 */
export function mapFtsLocalType(localType) {
  const n = Number(localType);
  if (!Number.isFinite(n)) return '其他';
  if (FTS_LOCAL_TYPE_LABELS.has(n)) return FTS_LOCAL_TYPE_LABELS.get(n);
  if (n > 0 && n % 4294967296 === 49) return '链接';
  return '其他';
}

/**
 * Derive self base username from a WeChat `<account_dir>` name (e.g. `sonic0923_aa22` -> `sonic0923`).
 */
export function deriveSelfBaseUsername(accountDirName) {
  if (!accountDirName || typeof accountDirName !== 'string') return null;
  const trimmed = accountDirName.trim();
  if (!trimmed) return null;
  const m = trimmed.match(/^(.+)_([0-9a-zA-Z]{4})$/);
  if (m && m[1] && m[1].toLowerCase() !== 'wxid') {
    return m[1];
  }
  return trimmed;
}

/**
 * Strictly additive trigger condition for invoking read-only `message_fts.db` fallback.
 * Returns `false` (zero extra work) when `wx` history is healthy.
 */
export function shouldTriggerWechatFtsFallback({
  unknownShards = [],
  stderr = '',
  sessionTs = 0,
  latestHistoryTs = 0,
  historyMessageCount = 0,
  cutoffTs = 0,
  staleLagSec = STALE_LAG_THRESHOLD_SEC,
} = {}) {
  if (Array.isArray(unknownShards) && unknownShards.length > 0) {
    return true;
  }
  if (stderr && extractUnknownShardsFromStderr(stderr).length > 0) {
    return true;
  }
  const sTs = Number(sessionTs) || 0;
  const hTs = Number(latestHistoryTs) || 0;
  const cTs = Number(cutoffTs) || 0;
  if (sTs > 0 && sTs > hTs + staleLagSec) {
    return true;
  }
  if (Number(historyMessageCount) === 0 && sTs > 0 && sTs >= cTs) {
    return true;
  }
  return false;
}

/**
 * Recompute whether a session is still stale AFTER merging FTS messages.
 * Chats that caught up within `staleLagSec` (default 120s) of `sessionTs` are NOT stale.
 */
export function isSessionStaleAfterMerge({
  sessionTs = 0,
  effectiveLatestTs = 0,
  metaStatus = '',
  messageCount = 0,
  cutoffTs = 0,
  staleLagSec = STALE_LAG_THRESHOLD_SEC,
} = {}) {
  const sTs = Number(sessionTs) || 0;
  const eTs = Number(effectiveLatestTs) || 0;
  const cTs = Number(cutoffTs) || 0;
  if (sTs > 0) {
    if (eTs > 0 && sTs - eTs <= staleLagSec) {
      return false;
    }
    if (eTs > 0 && sTs - eTs > staleLagSec) {
      return true;
    }
    if (Number(messageCount) === 0 && sTs >= cTs) {
      return true;
    }
    return false;
  }
  return Boolean(metaStatus && /stale|unknown_shard/i.test(String(metaStatus)));
}

/**
 * Discover the active decrypted `message_fts.db` & `contact.db` under `WX_CLI_CACHE_DIR`
 * (or explicit `ftsDbPath` / `contactDbPath` overrides). Selects the newest `message_fts.db`.
 */
export function discoverWechatFtsStorage(options = {}) {
  const explicitFts = options.ftsDbPath ?? (options.cacheDir ? null : process.env.WX_FTS_DB_PATH ?? null);
  const explicitContact = options.contactDbPath ?? (options.cacheDir ? null : process.env.WX_CONTACT_DB_PATH ?? null);
  const cacheDir = options.cacheDir ?? process.env.WX_CLI_CACHE_DIR ?? DEFAULT_WX_CLI_CACHE_DIR;

  if (explicitFts) {
    try {
      if (!existsSync(explicitFts) || !statSync(explicitFts).isFile()) {
        return {
          available: false,
          reason: 'fts_db_not_found',
          ftsDbPath: explicitFts,
          contactDbPath: null,
          accountDirName: null,
          selfBaseUsername: options.selfBaseUsername ?? null,
        };
      }
      const st = statSync(explicitFts);
      const msgDir = dirname(explicitFts);
      const dbStorageDir = basename(msgDir) === 'message' ? dirname(msgDir) : null;
      const accountDirName =
        dbStorageDir && basename(dbStorageDir) === 'db_storage' ? basename(dirname(dbStorageDir)) : null;
      let contactDbPath = null;
      if (explicitContact) {
        contactDbPath = existsSync(explicitContact) && statSync(explicitContact).isFile() ? explicitContact : null;
      } else if (dbStorageDir) {
        const siblingContact = join(dbStorageDir, 'contact', 'contact.db');
        if (existsSync(siblingContact) && statSync(siblingContact).isFile()) {
          contactDbPath = siblingContact;
        }
      }
      return {
        available: true,
        ftsDbPath: explicitFts,
        contactDbPath,
        accountDirName,
        selfBaseUsername: options.selfBaseUsername ?? deriveSelfBaseUsername(accountDirName),
        mtimeMs: st.mtimeMs,
      };
    } catch {
      return {
        available: false,
        reason: 'fts_db_unreadable',
        ftsDbPath: explicitFts,
        contactDbPath: null,
        accountDirName: null,
        selfBaseUsername: options.selfBaseUsername ?? null,
      };
    }
  }

  if (!cacheDir || !existsSync(cacheDir)) {
    return {
      available: false,
      reason: 'cache_dir_not_found',
      ftsDbPath: null,
      contactDbPath: null,
      accountDirName: null,
      selfBaseUsername: options.selfBaseUsername ?? null,
    };
  }

  let best = null;
  try {
    const entries = readdirSync(cacheDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const candidateFts = join(cacheDir, entry.name, 'db_storage', 'message', 'message_fts.db');
      try {
        if (!existsSync(candidateFts)) continue;
        const st = statSync(candidateFts);
        if (!st.isFile()) continue;
        if (
          !best ||
          st.mtimeMs > best.mtimeMs ||
          (st.mtimeMs === best.mtimeMs && entry.name.localeCompare(best.accountDirName) > 0)
        ) {
          best = {
            ftsDbPath: candidateFts,
            accountDirName: entry.name,
            dbStorageDir: join(cacheDir, entry.name, 'db_storage'),
            mtimeMs: st.mtimeMs,
          };
        }
      } catch {
        // Ignore unreadable candidate directory
      }
    }
  } catch {
    return {
      available: false,
      reason: 'cache_dir_unreadable',
      ftsDbPath: null,
      contactDbPath: null,
      accountDirName: null,
      selfBaseUsername: options.selfBaseUsername ?? null,
    };
  }

  if (!best) {
    return {
      available: false,
      reason: 'fts_db_not_found',
      ftsDbPath: null,
      contactDbPath: null,
      accountDirName: null,
      selfBaseUsername: options.selfBaseUsername ?? null,
    };
  }

  let contactDbPath = null;
  if (explicitContact) {
    try {
      if (existsSync(explicitContact) && statSync(explicitContact).isFile()) {
        contactDbPath = explicitContact;
      }
    } catch {
      contactDbPath = null;
    }
  } else {
    const candidateContact = join(best.dbStorageDir, 'contact', 'contact.db');
    try {
      if (existsSync(candidateContact) && statSync(candidateContact).isFile()) {
        contactDbPath = candidateContact;
      }
    } catch {
      contactDbPath = null;
    }
  }

  return {
    available: true,
    ftsDbPath: best.ftsDbPath,
    contactDbPath,
    accountDirName: best.accountDirName,
    selfBaseUsername: options.selfBaseUsername ?? deriveSelfBaseUsername(best.accountDirName),
    mtimeMs: best.mtimeMs,
  };
}

/**
 * Best-effort refresh of decrypted WeChat SQLite cache via `wx-cli decrypt --incremental`.
 * Strictly non-fatal and bounded in duration.
 */
export async function refreshWechatFtsCache(options = {}) {
  const explicitBin = options.wxCliBin ?? process.env.WX_CLI_BIN ?? null;
  const wxCliBin = explicitBin ?? (existsSync(DEFAULT_WX_CLI_BIN) ? DEFAULT_WX_CLI_BIN : 'wx-cli');
  const timeoutMs = Number(options.timeoutMs ?? DEFAULT_REFRESH_TIMEOUT_MS);
  const args = ['decrypt', '--incremental'];

  if (typeof options.runCommand === 'function') {
    try {
      const res = await options.runCommand(wxCliBin, args, timeoutMs);
      if (res && typeof res === 'object' && 'ok' in res) {
        return {
          attempted: true,
          ok: Boolean(res.ok),
          ...(res.ok ? {} : { error: String(res.stderr ?? 'refresh_failed').slice(0, 200) }),
        };
      }
      return { attempted: true, ok: true };
    } catch (err) {
      return {
        attempted: true,
        ok: false,
        error: String(err instanceof Error ? err.message : err).slice(0, 200),
      };
    }
  }

  if (wxCliBin.includes('/') && !existsSync(wxCliBin)) {
    return { attempted: false, ok: false, skippedReason: 'wx_cli_missing' };
  }

  try {
    await execFileAsync(wxCliBin, args, {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      env: options.env ?? process.env,
    });
    return { attempted: true, ok: true };
  } catch (err) {
    const code = err?.code;
    if (code === 'ENOENT') {
      return { attempted: false, ok: false, skippedReason: 'wx_cli_missing' };
    }
    return {
      attempted: true,
      ok: false,
      error: String(err?.stderr || err?.message || err).slice(0, 200),
    };
  }
}

function inlineValidatedIntParams(sql, params) {
  let idx = 0;
  const rendered = sql.replace(/\?/g, () => {
    if (idx >= params.length) {
      throw new Error('SQL parameter count mismatch');
    }
    const val = params[idx++];
    if (!Number.isSafeInteger(val)) {
      throw new Error(`sqlite3 CLI driver only accepts safe integer parameters (got ${typeof val})`);
    }
    return String(val);
  });
  if (idx !== params.length) {
    throw new Error('Unused SQL parameters');
  }
  return rendered;
}

async function queryViaSqlite3Cli(dbPath, sql, params, options = {}) {
  const sqlite3Bin = options.sqlite3Bin ?? process.env.WX_SQLITE3_BIN ?? 'sqlite3';
  const timeoutMs = Number(options.sqliteTimeoutMs ?? DEFAULT_SQLITE_TIMEOUT_MS);
  const finalSql = params.length > 0 ? inlineValidatedIntParams(sql, params) : sql;
  const { stdout } = await execFileAsync(
    sqlite3Bin,
    ['-readonly', '-cmd', '.timeout 3000', '-json', dbPath, finalSql],
    {
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
      env: options.env ?? process.env,
    },
  );
  const trimmed = String(stdout ?? '').trim();
  if (!trimmed) return [];
  const parsed = JSON.parse(trimmed);
  return Array.isArray(parsed) ? parsed : [];
}

let cachedNodeSqliteModule = null;
async function queryViaNodeSqlite(dbPath, sql, params) {
  if (!cachedNodeSqliteModule) {
    cachedNodeSqliteModule = await import('node:sqlite');
  }
  const { DatabaseSync } = cachedNodeSqliteModule;
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const stmt = db.prepare(sql);
    const rows = params.length > 0 ? stmt.all(...params) : stmt.all();
    return rows.map(row => ({ ...row }));
  } finally {
    db.close();
  }
}

/**
 * Strictly read-only SQLite query helper supporting both `sqlite3 -readonly -json`
 * (default when available, avoiding Node 22 `ExperimentalWarning` stderr noise)
 * and Node's built-in `node:sqlite` `DatabaseSync(path, { readOnly: true })`.
 */
export async function querySqliteReadOnly(dbPath, sql, params = [], options = {}) {
  const driver = String(options.driver ?? 'auto').toLowerCase();
  if (driver === 'node:sqlite' || driver === 'node-sqlite') {
    return queryViaNodeSqlite(dbPath, sql, params);
  }
  if (driver === 'sqlite3') {
    return queryViaSqlite3Cli(dbPath, sql, params, options);
  }
  try {
    return await queryViaSqlite3Cli(dbPath, sql, params, options);
  } catch (err) {
    const msg = String(err?.stderr || err?.message || err);
    const shouldFallbackToNodeSqlite =
      err?.code === 'ENOENT' || /unknown option|unrecognized option|no such file/i.test(msg);
    if (shouldFallbackToNodeSqlite) {
      return queryViaNodeSqlite(dbPath, sql, params);
    }
    throw err;
  }
}

/**
 * Strictly read-only, non-fatal lookup of WeChat official/service account usernames
 * (`(verify_flag & 8) != 0` in decrypted `contact.db`). Never invokes `wx-cli decrypt`.
 * Used when `wx sessions --json` omits `chat_type: "official_account"`.
 */
export async function loadWechatOfficialAccountUsernames(options = {}) {
  const official = new Set();
  const storage = discoverWechatFtsStorage(options);
  const contactDbPath = options.contactDbPath ?? storage?.contactDbPath ?? null;
  if (!contactDbPath || !existsSync(contactDbPath)) {
    return official;
  }
  try {
    const rows = await querySqliteReadOnly(
      contactDbPath,
      "SELECT username FROM contact WHERE username IS NOT NULL AND username != '' AND (COALESCE(verify_flag, 0) & 8) != 0",
      [],
      options,
    );
    for (const row of rows) {
      const uname = String(row?.username ?? '').trim();
      if (uname) official.add(uname);
    }
  } catch {
    // Missing verify_flag column (e.g. minimal test DB) or locked DB is strictly non-fatal
  }
  return official;
}

/**
 * Merge messages returned by `wx history` with recovered messages from `message_fts.db`.
 * Strictly deduplicates both intra-source and cross-source duplicates (by stableId or exact
 * `(timestamp, content)` or same timestamp within ±2s + normalized text), deterministically
 * sorts chronologically by ascending `(timestamp, sort_seq, stableId, contentHash, normText)`,
 * and caps to the newest `limit` messages.
 */
export function mergeWechatHistoryWithFts(wxMessages = [], ftsMessages = [], options = {}) {
  const limit = Number.isFinite(Number(options.limit)) && Number(options.limit) > 0
    ? Math.floor(Number(options.limit))
    : 0;
  const cutoffTs = Number.isFinite(Number(options.cutoffTs)) && Number(options.cutoffTs) > 0
    ? Math.floor(Number(options.cutoffTs))
    : 0;

  const accepted = [];
  const fingerprints = [];
  const seenStableIds = new Set();

  const decorate = (msg, source) => {
    const rawText = String(msg?.content ?? msg?.text ?? '');
    const normText = normalizeMessageTextForDedupe(rawText);
    const strippedTagNorm = normText.replace(TAG_PREFIX_RE, '').trim();
    const ts = extractMessageUnixTs(msg);
    const minuteOnly = hasMinuteOnlyTimestamp(msg);
    const sortSeq = Number(msg?.sort_seq ?? 0) || 0;
    const stableId = extractWechatMessageStableId(msg);
    const contentHash = computeWechatContentHash(rawText);
    const rawSender = String(msg?.sender_id ?? msg?.from_id ?? msg?.sender_name ?? msg?.sender ?? msg?.from ?? '')
      .trim()
      .toLowerCase();
    const direction =
      msg?.is_self || msg?.direction === 'outbound' || rawSender === '我' ? 'outbound' : 'inbound';
    const senderKey = `${direction}:${rawSender}`;
    return {
      msg,
      source,
      rawText,
      normText,
      strippedTagNorm,
      ts,
      minuteOnly,
      sortSeq,
      stableId,
      contentHash,
      senderKey,
    };
  };

  const compareDecorated = (a, b) => {
    const ta = a.ts ?? 0;
    const tb = b.ts ?? 0;
    if (ta !== tb) return ta - tb;
    if (a.sortSeq !== b.sortSeq) {
      return a.sortSeq - b.sortSeq;
    }
    const idCmp = compareStrings(a.stableId, b.stableId);
    if (idCmp !== 0) return idCmp;
    const hashCmp = compareStrings(a.contentHash, b.contentHash);
    if (hashCmp !== 0) return hashCmp;
    const textCmp = compareStrings(a.normText, b.normText);
    if (textCmp !== 0) return textCmp;
    return compareStrings(a.senderKey, b.senderKey);
  };

  const registerAccepted = entry => {
    if (entry.stableId) seenStableIds.add(entry.stableId);
    accepted.push(entry);
    fingerprints.push(entry);
  };

  const isDuplicate = (entry, { allowEmptyText = false } = {}) => {
    if (!allowEmptyText && !entry.normText) return true;
    if (entry.stableId && seenStableIds.has(entry.stableId)) return true;

    for (const fp of fingerprints) {
      if (entry.ts === null || fp.ts === null) continue;
      if (entry.source !== fp.source) {
        // Cross-source (`wx` vs `message_fts`) overlap dedupe: IDs live in separate namespaces
        // and timestamps/tags may differ slightly (±2s, minute-only, or `[Link]` prefix).
        if (entry.ts === fp.ts && entry.rawText === fp.rawText) {
          return true;
        }
        if (Math.abs(entry.ts - fp.ts) <= 2) {
          if (entry.normText === fp.normText) {
            return true;
          }
          if (fp.strippedTagNorm && fp.strippedTagNorm !== fp.normText && entry.normText === fp.strippedTagNorm) {
            return true;
          }
        }
        if (fp.minuteOnly && Math.floor(entry.ts / 60) === Math.floor(fp.ts / 60) && entry.normText === fp.normText) {
          return true;
        }
        continue;
      }

      // Same-source dedupe: NEVER drop two distinct messages that carry distinct explicit IDs
      // or come from distinct senders/directions (e.g. same-second group replies).
      if (entry.stableId && fp.stableId) continue;
      if (entry.senderKey !== fp.senderKey) continue;
      if (entry.ts === fp.ts && (entry.rawText === fp.rawText || (entry.normText && entry.normText === fp.normText))) {
        return true;
      }
    }
    return false;
  };

  const decoratedWx = (Array.isArray(wxMessages) ? wxMessages : [])
    .filter(m => m && typeof m === 'object')
    .map(m => decorate(m, 'wx'))
    .sort(compareDecorated);

  for (const entry of decoratedWx) {
    if (isDuplicate(entry, { allowEmptyText: true })) continue;
    registerAccepted(entry);
  }

  const decoratedFts = (Array.isArray(ftsMessages) ? ftsMessages : [])
    .filter(fm => fm && typeof fm === 'object')
    .map(fm => decorate(fm, 'message_fts'))
    .sort(compareDecorated);

  for (const entry of decoratedFts) {
    if (cutoffTs > 0 && entry.ts !== null && entry.ts < cutoffTs) continue;
    if (isDuplicate(entry, { allowEmptyText: false })) continue;
    registerAccepted(entry);
  }

  accepted.sort(compareDecorated);

  const capped = limit > 0 && accepted.length > limit ? accepted.slice(-limit) : accepted;
  let ftsRecoveredCount = 0;
  let latestFtsTs = null;
  let latestMergedTs = 0;

  for (const item of capped) {
    if (item.ts !== null && item.ts > latestMergedTs) {
      latestMergedTs = item.ts;
    }
    if (item.source === 'message_fts') {
      ftsRecoveredCount += 1;
      if (item.ts !== null && (latestFtsTs === null || item.ts > latestFtsTs)) {
        latestFtsTs = item.ts;
      }
    }
  }

  return {
    messages: capped.map(item => item.msg),
    ftsRecoveredCount,
    latestFtsTs,
    latestMergedTs,
  };
}

/**
 * Create a lazy, per-sync-run read-only `message_fts.db` fallback reader.
 * Does zero work until `querySessionMessages()` is invoked for a stale thread.
 */
export function createWechatFtsFallback(options = {}) {
  const hasExplicitTestOverride = Boolean(options.ftsDbPath || options.cacheDir);
  const hasExplicitRefreshConfig = Boolean(options.wxCliBin || typeof options.runCommand === 'function');
  const autoRefresh =
    options.autoRefresh !== undefined
      ? Boolean(options.autoRefresh)
      : !hasExplicitTestOverride || hasExplicitRefreshConfig;

  let refreshed = false;
  let refreshResult = null;
  let loaded = false;
  let loadState = null;

  async function ensureLoaded() {
    if (!refreshed && autoRefresh) {
      refreshed = true;
      refreshResult = await refreshWechatFtsCache({
        wxCliBin: options.wxCliBin,
        timeoutMs: options.refreshTimeoutMs ?? options.timeoutMs,
        runCommand: options.runCommand,
        env: options.env,
      });
    }
    if (loaded) return loadState;
    loaded = true;

    const storage = discoverWechatFtsStorage(options);
    if (!storage.available) {
      loadState = { ok: false, reason: storage.reason, storage, refreshResult };
      return loadState;
    }

    try {
      const tableRows = await querySqliteReadOnly(
        storage.ftsDbPath,
        "SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'message_fts_v4_*_content' ORDER BY name",
        [],
        options,
      );
      const ftsTables = tableRows
        .map(r => String(r?.name ?? '').trim())
        .filter(name => FTS_CONTENT_TABLE_RE.test(name));

      if (ftsTables.length === 0) {
        loadState = { ok: false, reason: 'no_fts_content_tables', storage, refreshResult };
        return loadState;
      }

      const nameRows = await querySqliteReadOnly(
        storage.ftsDbPath,
        'SELECT rowid, username FROM name2id',
        [],
        options,
      );
      const usernameToRowId = new Map();
      const rowIdToUsername = new Map();
      for (const r of nameRows) {
        const rid = Number(r?.rowid);
        const uname = String(r?.username ?? '').trim();
        if (Number.isSafeInteger(rid) && rid > 0 && uname) {
          usernameToRowId.set(uname, rid);
          rowIdToUsername.set(rid, uname);
        }
      }

      const contactMap = new Map();
      if (storage.contactDbPath) {
        try {
          const contactRows = await querySqliteReadOnly(
            storage.contactDbPath,
            "SELECT username, remark, nick_name FROM contact WHERE username IS NOT NULL AND username != ''",
            [],
            options,
          );
          for (const c of contactRows) {
            const uname = String(c?.username ?? '').trim();
            if (!uname) continue;
            const remark = String(c?.remark ?? '').trim();
            const nickName = String(c?.nick_name ?? '').trim();
            contactMap.set(uname, {
              remark,
              nickName,
              displayName: remark || nickName || uname,
            });
          }
        } catch {
          // Missing/unreadable contact.db is strictly non-fatal; fall back to username.
        }
      }

      const selfUsernames = new Set();
      if (storage.selfBaseUsername) selfUsernames.add(storage.selfBaseUsername);
      if (storage.accountDirName && usernameToRowId.has(storage.accountDirName)) {
        selfUsernames.add(storage.accountDirName);
      }
      for (const extra of options.selfUsernames ?? []) {
        const clean = String(extra ?? '').trim();
        if (clean) selfUsernames.add(clean);
      }
      if (options.selfUsername) {
        const clean = String(options.selfUsername).trim();
        if (clean) selfUsernames.add(clean);
      }

      const selfDisplayNames = new Set();
      for (const name of options.wxSelfNames ?? []) {
        const clean = String(name ?? '').trim().toLowerCase();
        if (clean) selfDisplayNames.add(clean);
      }
      if (options.wxSelfName) {
        const clean = String(options.wxSelfName).trim().toLowerCase();
        if (clean) selfDisplayNames.add(clean);
      }

      loadState = {
        ok: true,
        storage,
        refreshResult,
        ftsTables,
        usernameToRowId,
        rowIdToUsername,
        contactMap,
        selfUsernames,
        selfDisplayNames,
      };
      return loadState;
    } catch (err) {
      loadState = {
        ok: false,
        reason: 'fts_db_query_failed',
        error: String(err instanceof Error ? err.message : err).slice(0, 200),
        storage,
        refreshResult,
      };
      return loadState;
    }
  }

  async function querySessionBatch(requests, { cutoffTs = 0, limit = 20 } = {}) {
    if (!requests.length) return [];
    const state = await ensureLoaded();
    if (!state?.ok) {
      return requests.map(() => ({
        ok: false, used: false, messages: [],
        reason: state?.reason ?? 'unavailable', error: state?.error ?? null,
      }));
    }

    const safeCutoff = Math.max(0, Math.floor(Number(cutoffTs) || 0));
    const requestedLimit = Math.max(1, Math.floor(Number(limit) || 20));
    const fetchLimit = Math.max(requestedLimit * 4, 60);
    const ids = requests.map(r => state.usernameToRowId.get(String(r.sessionUsername ?? '').trim()));
    const bySession = new Map();
    for (const id of ids) {
      if (Number.isSafeInteger(id) && id > 0) bySession.set(id, []);
    }

    let failure = null;
    if (bySession.size) {
      // Only scan the selected sessions. Rank across shards before applying each
      // session's original fetch cap, including its deterministic tie-breakers.
      const unions = state.ftsTables.map(tbl => {
        const shard = tbl.slice('message_fts_v4_'.length, -'_content'.length);
        if (!/^[A-Za-z0-9_]+$/.test(shard)) throw new Error('Invalid FTS shard key');
        return `SELECT '${shard}' AS fts_shard, c0, c1, c2, c3, c4, c5, c6 FROM "${tbl}"
          WHERE c4 IN (SELECT id FROM selected) AND c6 >= ? AND c0 IS NOT NULL AND length(c0) > 0`;
      }).join(' UNION ALL ');
      const sql = `WITH selected(id) AS (VALUES ${Array(bySession.size).fill('(?)').join(',')}),
        ranked AS (
          SELECT *, ROW_NUMBER() OVER (
            PARTITION BY c4 ORDER BY c6 DESC, c2 DESC, c1 DESC, fts_shard DESC, c5 DESC, c0 DESC
          ) AS rn FROM (${unions})
        )
        SELECT fts_shard, c0, c1, c2, c3, c4, c5, c6 FROM ranked WHERE rn <= ? ORDER BY c4, rn`;
      const params = [...bySession.keys(), ...state.ftsTables.map(() => safeCutoff), fetchLimit];
      try {
        const rows = await querySqliteReadOnly(state.storage.ftsDbPath, sql, params, {
          ...options,
          sqliteTimeoutMs: options.sqliteTimeoutMs ?? (bySession.size > 1 ? 60_000 : DEFAULT_SQLITE_TIMEOUT_MS),
        });
        for (const row of rows) bySession.get(Number(row.c4))?.push(row);
      } catch (err) {
        failure = String(err instanceof Error ? err.message : err).slice(0, 200);
      }
    }

    return requests.map(({ chatTitle = '', wxMessages = [] }, index) => {
      const rows = bySession.get(ids[index]);
      if (!rows) return { ok: true, used: true, messages: [], reason: 'session_not_indexed' };
      if (failure !== null) {
        return { ok: false, used: false, messages: [], reason: 'fts_session_query_failed', error: failure };
      }

      // Derive any additional wx self display names observed in wxMessages (`is_self: true`)
      const runtimeSelfNames = new Set(state.selfDisplayNames);
      for (const wm of Array.isArray(wxMessages) ? wxMessages : []) {
        if (wm?.is_self || wm?.direction === 'outbound') {
          const s = String(wm.sender_name ?? wm.sender ?? '').trim().toLowerCase();
          if (s && s !== '我') runtimeSelfNames.add(s);
        }
      }

      const messages = [];
      for (const row of rows) {
        const rawText = String(row?.c0 ?? '').trim();
        if (!rawText) continue;
        const localId = Number(row?.c1 ?? 0) || 0;
        const sortSeq = Number(row?.c2 ?? 0) || 0;
        const localType = Number(row?.c3 ?? 1) || 1;
        const senderRowId = Number(row?.c5 ?? 0) || 0;
        const createTime = Number(row?.c6 ?? 0) || 0;
        if (createTime < safeCutoff) continue;

        const senderUsername = state.rowIdToUsername.get(senderRowId) ?? '';
        const contactEntry = senderUsername ? state.contactMap.get(senderUsername) : null;
        const contactDisplayName = contactEntry?.displayName ?? '';

        const isSelf = Boolean(
          (senderUsername && state.selfUsernames.has(senderUsername)) ||
            (contactDisplayName && runtimeSelfNames.has(contactDisplayName.toLowerCase())) ||
            (senderUsername && runtimeSelfNames.has(senderUsername.toLowerCase())),
        );

        const resolvedSender = isSelf
          ? '我'
          : contactDisplayName || senderUsername || String(chatTitle || '').trim();

        const ftsShard = String(row?.fts_shard ?? '').trim() || '0';
        const contentHash8 = computeWechatContentHash(rawText).slice(0, 8);
        messages.push({
          id: `fts:${ftsShard}:${localId}:${sortSeq || createTime}:${contentHash8}`,
          fts_shard: ftsShard,
          local_id: localId,
          sort_seq: sortSeq,
          local_type: localType,
          type: mapFtsLocalType(localType),
          sender: resolvedSender,
          sender_name: resolvedSender,
          sender_id: senderUsername,
          sender_display_name: contactDisplayName || senderUsername || '',
          is_self: isSelf,
          direction: isSelf ? 'outbound' : 'inbound',
          content: rawText,
          text: rawText,
          timestamp: createTime,
          create_time: createTime,
          source: 'message_fts',
        });
      }

      // Return chronological order (ascending by create_time, sort_seq, local_id, fts_shard, content, id)
      messages.sort((a, b) => {
        if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
        if (a.sort_seq !== b.sort_seq) return a.sort_seq - b.sort_seq;
        if (a.local_id !== b.local_id) return a.local_id - b.local_id;
        return (
          compareStrings(a.fts_shard, b.fts_shard) ||
          compareStrings(a.content, b.content) ||
          compareStrings(a.id, b.id)
        );
      });

      return {
        ok: true,
        used: true,
        messages,
      };
    });
  }

  return {
    getStatus() {
      return loadState;
    },
    querySessionBatch,
    async querySessionMessages(sessionUsername, { cutoffTs, limit, chatTitle, wxMessages } = {}) {
      const [result] = await querySessionBatch([{ sessionUsername, chatTitle, wxMessages }], { cutoffTs, limit });
      return result;
    },
  };
}
