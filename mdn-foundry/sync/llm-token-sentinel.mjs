#!/usr/bin/env node
/**
 * MDN Local Zero-LLM Token / API Call Sentinel
 *
 * Strictly 0 LLM calls. Parses local `~/.hermes/logs/agent.log` (and rotated `.1` sibling)
 * to compute rolling 1h and 24h API call & token usage broken down by provider, model, and
 * session platform (`webhook`, `feishu`, `cli`, etc.).
 *
 * Safeguards:
 *   - Triggers alert when 1h calls > MDN_SENTINEL_1H_MAX_CALLS (default 50) OR
 *     1h tokens > MDN_SENTINEL_1H_MAX_TOKENS (default 5,000,000).
 *   - In `--apply` mode:
 *       1. Atomically writes `~/.mdn-company/state/llm-token-sentinel-latest.json` (0600).
 *       2. If triggered AND webhook traffic is dominant (>=50% 1h tokens or >=50% 1h call
 *          threshold), automatically writes `~/.mdn-company/state/hermes-alerts-fused.json`
 *          (0600) to fuse alert dispatch fail-closed.
 *       3. If outside alert cooldown (`MDN_SENTINEL_ALERT_COOLDOWN_MS`, default 2h),
 *          sends ONE concise zero-LLM direct Feishu alert via `lark-cli`.
 *
 * CLI flags:
 *   --dry-run   Inspect logs and report metrics/decisions without writing files or alerting
 *   --apply     Persist latest snapshot, auto-fuse on webhook spike, and send cooldown alert
 *   --summary   Print concise Chinese one-line 24h DeepSeek summary + JSON report
 *   --unfuse    Clear/remove `~/.mdn-company/state/hermes-alerts-fused.json`
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const MISSING_FEISHU_USER_ID_ERROR =
  'MDN_ALERT_FEISHU_USER_ID or MDN_SELF_FEISHU_USER_ID is required for direct_feishu delivery';
export const DEFAULT_1H_MAX_CALLS = 50;
export const DEFAULT_1H_MAX_TOKENS = 5_000_000;
export const DEFAULT_ALERT_COOLDOWN_MS = 7_200_000; // 2 hours
export const WINDOW_1H_MS = 3_600_000;
export const WINDOW_24H_MS = 86_400_000;

const TURN_CONTEXT_RE = /\bagent\.turn_context:/;
const BRACKET_SESSION_RE = /\[([^\]]+)\]/;
const SESSION_KV_RE = /\bsession=([^\s,;|]+)/;
const PLATFORM_KV_RE = /\bplatform=([^\s,;|]+)/;
const API_CALL_RE =
  /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:[,.](\d{1,3}))?\s+\w+\s+\[([^\]]+)\]\s+agent\.conversation_loop:\s+API call #(\d+):\s+(.*)$/;

function parsePositiveInt(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function parseTokenCount(raw) {
  const n = Number(String(raw ?? '').replace(/[,_]/g, ''));
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function sha256Hex(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');
}

function loadJson(filePath, fallback) {
  if (!filePath || !existsSync(filePath)) return fallback;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function saveJsonAtomic(filePath, doc) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(doc, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });
  renameSync(tmpPath, filePath);
}

export function resolveDefaultSentinelPaths(env = process.env) {
  const userHome = env.HOME || homedir();
  const companyHome = env.MDN_COMPANY_HOME || join(userHome, '.mdn-company');
  const personalHome = env.MDN_PERSONAL_HOME || join(userHome, '.mdn-personal');
  const stateDir = join(companyHome, 'state');
  return {
    agentLogPath: env.HERMES_AGENT_LOG_PATH || join(userHome, '.hermes', 'logs', 'agent.log'),
    personalUsageLogPath: env.MDN_PERSONAL_LLM_USAGE_LOG || join(personalHome, 'logs', 'llm-usage.jsonl'),
    latestPath: join(stateDir, 'llm-token-sentinel-latest.json'),
    statePath: join(stateDir, 'llm-token-sentinel-state.json'),
    fusePath: env.MDN_ALERT_FUSE_PATH || join(stateDir, 'hermes-alerts-fused.json'),
  };
}

export function parsePersonalLlmUsageJsonl(text) {
  const calls = [];
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let doc;
    try {
      doc = JSON.parse(line);
    } catch {
      continue;
    }
    if (!doc || typeof doc !== 'object') continue;
    const timestampMs = typeof doc.timestampMs === 'number' && Number.isFinite(doc.timestampMs)
      ? doc.timestampMs
      : Date.parse(String(doc.timestampIso ?? ''));
    if (!Number.isFinite(timestampMs)) continue;
    const inTokens = parseTokenCount(doc.inTokens);
    const outTokens = parseTokenCount(doc.outTokens);
    const totalTokens = doc.totalTokens !== undefined ? parseTokenCount(doc.totalTokens) : inTokens + outTokens;
    const model = String(doc.model || 'unknown').trim() || 'unknown';
    const provider = String(doc.provider || (model.toLowerCase().includes('deepseek') ? 'deepseek' : 'unknown')).trim() || 'unknown';
    calls.push({
      timestampMs,
      timestampIso: new Date(timestampMs).toISOString(),
      sessionId: String(doc.requestId || doc.pass || 'personal_life_sync'),
      pass: String(doc.pass || ''),
      callNumber: 0,
      model,
      provider,
      inTokens,
      outTokens,
      totalTokens,
      platform: String(doc.platform || 'personal_life_sync').trim() || 'personal_life_sync',
    });
  }
  return calls;
}

export function parseHermesAgentLogText(text, initialSessionMap = null) {
  const sessionMap = new Map(initialSessionMap instanceof Map ? initialSessionMap : []);
  const rawCalls = [];
  const lines = String(text ?? '').split(/\r?\n/);

  for (const line of lines) {
    if (!line) continue;

    if (TURN_CONTEXT_RE.test(line)) {
      const platformMatch = line.match(PLATFORM_KV_RE);
      if (platformMatch) {
        const platform = platformMatch[1].trim();
        const kvSid = line.match(SESSION_KV_RE)?.[1]?.trim() || '';
        const bracketSid = line.match(BRACKET_SESSION_RE)?.[1]?.trim() || '';
        if (kvSid) sessionMap.set(kvSid, platform);
        if (bracketSid) sessionMap.set(bracketSid, platform);
      }
      continue;
    }

    const m = line.match(API_CALL_RE);
    if (!m) continue;
    const [, y, mo, d, hh, mm, ss, msRaw = '0', sessionIdRaw, callNumRaw, tail] = m;
    const ms = Number(String(msRaw).padEnd(3, '0'));
    const timestampMs = new Date(
      Number(y),
      Number(mo) - 1,
      Number(d),
      Number(hh),
      Number(mm),
      Number(ss),
      ms,
    ).getTime();
    if (!Number.isFinite(timestampMs)) continue;

    const sessionId = String(sessionIdRaw).trim();
    const callNumber = Number(callNumRaw);
    const model = tail.match(/\bmodel=([^\s,;]+)/)?.[1]?.trim() || 'unknown';
    const provider = tail.match(/\bprovider=([^\s,;]+)/)?.[1]?.trim() || 'unknown';
    const inTokens = parseTokenCount(tail.match(/\bin=([0-9,_]+)/)?.[1]);
    const outTokens = parseTokenCount(tail.match(/\bout=([0-9,_]+)/)?.[1]);
    const totalMatch = tail.match(/\btotal=([0-9,_]+)/);
    const totalTokens = totalMatch ? parseTokenCount(totalMatch[1]) : inTokens + outTokens;

    rawCalls.push({
      timestampMs,
      timestampIso: new Date(timestampMs).toISOString(),
      rawTimestamp: `${y}-${mo}-${d} ${hh}:${mm}:${ss},${String(msRaw).padEnd(3, '0')}`,
      sessionId,
      callNumber,
      model,
      provider,
      inTokens,
      outTokens,
      totalTokens,
    });
  }

  const calls = rawCalls.map(c => ({
    ...c,
    platform: sessionMap.get(c.sessionId) || 'unknown',
  }));

  return { calls, sessionMap };
}

function addBucket(map, key, entry) {
  const k = String(key || 'unknown');
  if (!map[k]) {
    map[k] = { calls: 0, tokens: 0, inTokens: 0, outTokens: 0 };
  }
  map[k].calls += 1;
  map[k].tokens += entry.totalTokens;
  map[k].inTokens += entry.inTokens;
  map[k].outTokens += entry.outTokens;
}

function sortRecordKeys(obj) {
  const out = {};
  for (const k of Object.keys(obj).sort()) {
    out[k] = obj[k];
  }
  return out;
}

export function summarizeWindowMetrics(calls, { nowMs = Date.now(), windowMs = WINDOW_1H_MS } = {}) {
  const windowStartMs = nowMs - windowMs;
  let totalCalls = 0;
  let tokens = 0;
  let inTokens = 0;
  let outTokens = 0;
  let deepseekCalls = 0;
  let deepseekTokens = 0;
  let webhookCalls = 0;
  let webhookTokens = 0;
  const byProvider = {};
  const byModel = {};
  const byPlatform = {};

  for (const c of Array.isArray(calls) ? calls : []) {
    if (!c || typeof c.timestampMs !== 'number' || !Number.isFinite(c.timestampMs)) continue;
    if (c.timestampMs < windowStartMs || c.timestampMs > nowMs) continue;

    totalCalls += 1;
    tokens += c.totalTokens;
    inTokens += c.inTokens;
    outTokens += c.outTokens;

    const provLow = String(c.provider || '').toLowerCase();
    const modelLow = String(c.model || '').toLowerCase();
    const platLow = String(c.platform || 'unknown').toLowerCase();

    if (provLow.includes('deepseek') || modelLow.includes('deepseek')) {
      deepseekCalls += 1;
      deepseekTokens += c.totalTokens;
    }
    if (platLow.includes('webhook')) {
      webhookCalls += 1;
      webhookTokens += c.totalTokens;
    }

    addBucket(byProvider, c.provider || 'unknown', c);
    addBucket(byModel, c.model || 'unknown', c);
    addBucket(byPlatform, c.platform || 'unknown', c);
  }

  return {
    windowMs,
    fromIso: new Date(windowStartMs).toISOString(),
    toIso: new Date(nowMs).toISOString(),
    calls: totalCalls,
    tokens,
    inTokens,
    outTokens,
    deepseekCalls,
    deepseekTokens,
    webhookCalls,
    webhookTokens,
    byProvider: sortRecordKeys(byProvider),
    byModel: sortRecordKeys(byModel),
    byPlatform: sortRecordKeys(byPlatform),
  };
}

function formatTokensCompact(count) {
  const n = Number(count || 0);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export function buildSentinelSummaryLine({ metrics1h, metrics24h, fuseActive, fuseCorrupt = false }) {
  const fuseLabel = fuseActive ? (fuseCorrupt ? '已触发(熔断文件损坏)' : '已触发') : '正常';
  return (
    `24h LLM 用量摘要：DeepSeek ${metrics24h.deepseekCalls} 次调用 / ${formatTokensCompact(metrics24h.deepseekTokens)} tokens` +
    `（24h 总计 ${metrics24h.calls} 次 / ${formatTokensCompact(metrics24h.tokens)} tokens；` +
    `近1h ${metrics1h.calls} 次 / ${formatTokensCompact(metrics1h.tokens)} tokens；` +
    `Webhook 1h ${metrics1h.webhookCalls} 次 / ${formatTokensCompact(metrics1h.webhookTokens)} tokens；` +
    `告警熔断=${fuseLabel}）`
  );
}

export function formatSentinelAlertText({ reason, metrics1h, metrics24h, autoFused }) {
  const lines = [
    `[MDN Token Sentinel 告警] 触发阈值：${reason}`,
    `近1h: ${metrics1h.calls} 次调用 / ${formatTokensCompact(metrics1h.tokens)} tokens（DeepSeek ${metrics1h.deepseekCalls} 次 / ${formatTokensCompact(metrics1h.deepseekTokens)}；Webhook ${metrics1h.webhookCalls} 次 / ${formatTokensCompact(metrics1h.webhookTokens)}）`,
    `近24h: ${metrics24h.calls} 次调用 / ${formatTokensCompact(metrics24h.tokens)} tokens（DeepSeek ${metrics24h.deepseekCalls} 次 / ${formatTokensCompact(metrics24h.deepseekTokens)}）`,
    autoFused
      ? '自动处置: 检测到 Webhook 主导流量，已自动写入 hermes-alerts-fused.json 熔断告警转发。恢复请运行: mdn-company-ctl.sh token-sentinel --unfuse'
      : '自动处置: 非 Webhook 主导流量，未自动熔断告警转发；请检查活跃会话。',
  ];
  return lines.join('\n');
}

export function resolveFeishuAlertUserId(explicitUserId, env = process.env) {
  for (const candidate of [explicitUserId, env?.MDN_ALERT_FEISHU_USER_ID, env?.MDN_SELF_FEISHU_USER_ID]) {
    const trimmed = String(candidate ?? '').trim();
    if (trimmed) return trimmed;
  }
  return '';
}

export async function sendSentinelFeishuAlert({
  userId,
  text,
  idempotencyKey,
  env = process.env,
}) {
  const targetUserId = resolveFeishuAlertUserId(userId, env);
  if (!targetUserId) {
    throw new Error(MISSING_FEISHU_USER_ID_ERROR);
  }
  const safeKey = String(idempotencyKey || `sentinel-${sha256Hex(text).slice(0, 32)}`)
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 50);
  const { stdout } = await execFileAsync(
    'lark-cli',
    [
      'im', '+messages-send',
      '--as', 'bot',
      '--user-id', targetUserId,
      '--msg-type', 'text',
      '--content', JSON.stringify({ text: String(text ?? '') }),
      '--idempotency-key', safeKey,
      '--format', 'json',
    ],
    { timeout: 20_000, env },
  );
  let parsed = null;
  try {
    parsed = stdout ? JSON.parse(stdout) : null;
  } catch {
    parsed = { raw: String(stdout).slice(0, 300) };
  }
  if (parsed && parsed.ok === false) {
    throw new Error(`lark-cli sentinel alert failed: ${String(parsed.error || parsed.msg || stdout).slice(0, 220)}`);
  }
  return {
    deliveryId: safeKey,
    messageId: parsed?.data?.message_id ?? null,
    response: parsed,
  };
}

function readAgentLogs(agentLogPath) {
  const candidates = [`${agentLogPath}.1`, agentLogPath];
  const logFilesRead = [];
  const combinedChunks = [];
  for (const filePath of candidates) {
    if (!filePath || !existsSync(filePath)) continue;
    try {
      combinedChunks.push(readFileSync(filePath, 'utf8'));
      logFilesRead.push(filePath);
    } catch {
      // Ignore unreadable sibling log
    }
  }
  if (combinedChunks.length === 0) {
    return { calls: [], sessionMap: new Map(), logFilesRead };
  }
  const { calls: parsedCalls, sessionMap } = parseHermesAgentLogText(combinedChunks.join('\n'));
  const seen = new Set();
  const deduped = [];
  for (const c of parsedCalls) {
    const key = `${c.timestampMs}|${c.sessionId}|${c.callNumber}|${c.model}|${c.provider}|${c.totalTokens}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(c);
  }
  return { calls: deduped, sessionMap, logFilesRead };
}

function readPersonalUsageLogs(personalUsageLogPath) {
  if (!personalUsageLogPath) return { calls: [], logFilesRead: [] };
  const candidates = [`${personalUsageLogPath}.1`, personalUsageLogPath];
  const logFilesRead = [];
  const parsed = [];
  for (const filePath of candidates) {
    if (!filePath || !existsSync(filePath)) continue;
    try {
      parsed.push(...parsePersonalLlmUsageJsonl(readFileSync(filePath, 'utf8')));
      logFilesRead.push(filePath);
    } catch {
      // Ignore unreadable usage log
    }
  }
  const seen = new Set();
  const deduped = [];
  for (const c of parsed) {
    const key = `${c.timestampMs}|${c.sessionId}|${c.pass}|${c.model}|${c.provider}|${c.totalTokens}|${c.platform}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(c);
  }
  return { calls: deduped, logFilesRead };
}

export function readFuseState(fusePath, nowMs = Date.now()) {
  if (!fusePath || !existsSync(fusePath)) {
    return { active: false, corrupt: false, reason: null, fusePath: fusePath ?? null };
  }
  let doc;
  try {
    doc = JSON.parse(readFileSync(fusePath, 'utf8'));
  } catch {
    // Fail-closed: corrupt/unparseable fuse JSON halts dispatch, so report active=true!
    return { active: true, corrupt: true, reason: 'corrupt_fuse_file', fusePath };
  }
  if (!doc || typeof doc !== 'object') {
    return { active: true, corrupt: true, reason: 'corrupt_fuse_file', fusePath };
  }
  if (doc.fused !== true) {
    return { active: false, corrupt: false, reason: null, fusePath };
  }
  if (doc.expiresAt !== undefined && doc.expiresAt !== null && String(doc.expiresAt).trim() !== '') {
    const expMs = Date.parse(String(doc.expiresAt));
    if (!Number.isFinite(expMs)) {
      return { active: true, corrupt: true, reason: 'corrupt_fuse_file', fusePath };
    }
    if (expMs <= nowMs) {
      return { active: false, corrupt: false, reason: 'expired', fusePath };
    }
  }
  return { active: true, corrupt: false, reason: String(doc.reason || 'fused'), fusePath };
}

export function isFuseCurrentlyActive(fusePath, nowMs = Date.now()) {
  return readFuseState(fusePath, nowMs);
}

export async function runTokenSentinel(options = {}) {
  const env = options.env ?? process.env;
  const defaultPaths = resolveDefaultSentinelPaths(env);
  const paths = {
    ...defaultPaths,
    ...(options.paths ?? {}),
    personalUsageLogPath:
      options.paths && Object.hasOwn(options.paths, 'personalUsageLogPath')
        ? options.paths.personalUsageLogPath
        : (options.paths?.agentLogPath && !env?.MDN_PERSONAL_LLM_USAGE_LOG
            ? null
            : defaultPaths.personalUsageLogPath),
  };
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (options.unfuse) {
    const existed = Boolean(paths.fusePath && existsSync(paths.fusePath));
    if (existed) {
      unlinkSync(paths.fusePath);
    }
    return {
      status: 'unfused',
      mode: 'unfuse',
      unfused: true,
      existed,
      fusePath: paths.fusePath,
      checkedAt: nowIso,
    };
  }

  const apply = Boolean(options.apply);
  const summary = Boolean(options.summary);
  const maxCalls1h = parsePositiveInt(options.maxCalls1h ?? env.MDN_SENTINEL_1H_MAX_CALLS, DEFAULT_1H_MAX_CALLS);
  const maxTokens1h = parsePositiveInt(options.maxTokens1h ?? env.MDN_SENTINEL_1H_MAX_TOKENS, DEFAULT_1H_MAX_TOKENS);
  const alertCooldownMs = parsePositiveInt(
    options.alertCooldownMs ?? env.MDN_SENTINEL_ALERT_COOLDOWN_MS,
    DEFAULT_ALERT_COOLDOWN_MS,
  );
  const feishuUserId = resolveFeishuAlertUserId(options.feishuUserId, env);
  const sendFeishu = options.sendFeishu ?? sendSentinelFeishuAlert;

  const agentLogs = readAgentLogs(paths.agentLogPath);
  const personalLogs = readPersonalUsageLogs(paths.personalUsageLogPath);
  const calls = [...agentLogs.calls, ...personalLogs.calls];
  const logFilesRead = [...agentLogs.logFilesRead, ...personalLogs.logFilesRead];
  const metrics1h = summarizeWindowMetrics(calls, { nowMs, windowMs: WINDOW_1H_MS });
  const metrics24h = summarizeWindowMetrics(calls, { nowMs, windowMs: WINDOW_24H_MS });

  const reasons = [];
  if (metrics1h.calls > maxCalls1h) {
    reasons.push(`1h calls ${metrics1h.calls} > ${maxCalls1h}`);
  }
  if (metrics1h.tokens > maxTokens1h) {
    reasons.push(`1h tokens ${metrics1h.tokens} > ${maxTokens1h}`);
  }
  const triggered = reasons.length > 0;
  const reason = triggered ? reasons.join('; ') : null;

  const webhookDominant =
    (metrics1h.tokens > 0 && metrics1h.webhookTokens >= metrics1h.tokens * 0.5) ||
    (metrics1h.webhookCalls > 0 && metrics1h.webhookCalls >= Math.max(1, Math.ceil(maxCalls1h * 0.5)));

  const prevSentinelState = loadJson(paths.statePath, {});
  const lastAlertMs = typeof prevSentinelState?.lastAlertMs === 'number'
    ? prevSentinelState.lastAlertMs
    : Date.parse(prevSentinelState?.lastAlertAt || '');
  const inAlertCooldown = Number.isFinite(lastAlertMs) && nowMs - lastAlertMs < alertCooldownMs;

  let autoFused = false;
  let alertSent = false;
  let alertSuppressedByCooldown = false;
  let alertDeliveryId = null;
  let alertError = null;

  if (apply) {
    if (triggered && webhookDominant) {
      saveJsonAtomic(paths.fusePath, {
        fused: true,
        triggeredBy: 'llm-token-sentinel',
        triggeredAt: nowIso,
        reason,
        metrics1h,
      });
      autoFused = true;
    }

    if (triggered) {
      if (inAlertCooldown) {
        alertSuppressedByCooldown = true;
      } else {
        const text = formatSentinelAlertText({ reason, metrics1h, metrics24h, autoFused });
        const cooldownBucket = alertCooldownMs > 0 ? Math.floor(nowMs / alertCooldownMs) : nowMs;
        const idempotencyKey = `sentinel-${sha256Hex(`${cooldownBucket}|${reason}`).slice(0, 32)}`.slice(0, 50);
        try {
          if (!feishuUserId) {
            throw new Error(MISSING_FEISHU_USER_ID_ERROR);
          }
          const res = await sendFeishu({
            userId: feishuUserId,
            text,
            idempotencyKey,
            env,
          });
          alertSent = true;
          alertDeliveryId = res?.deliveryId ?? idempotencyKey;
          saveJsonAtomic(paths.statePath, {
            lastAlertAt: nowIso,
            lastAlertMs: nowMs,
            lastReason: reason,
            lastDeliveryId: alertDeliveryId,
            autoFused,
          });
        } catch (err) {
          alertError = err instanceof Error ? err.message : String(err);
        }
      }
    }
  }

  const fuseState = autoFused
    ? { active: true, corrupt: false, reason, fusePath: paths.fusePath }
    : readFuseState(paths.fusePath, nowMs);
  const fuseActive = fuseState.active;
  const summaryLine = buildSentinelSummaryLine({
    metrics1h,
    metrics24h,
    fuseActive,
    fuseCorrupt: fuseState.corrupt,
  });

  const report = {
    status: alertError ? 'partial' : (triggered ? 'alert' : 'ok'),
    mode: summary ? 'summary' : (apply ? 'apply' : 'dry-run'),
    checkedAt: nowIso,
    logFilesRead,
    thresholds: {
      maxCalls1h,
      maxTokens1h,
      alertCooldownMs,
    },
    triggered,
    reason,
    webhookDominant,
    fuseActive,
    fuseCorrupt: fuseState.corrupt,
    fuseReason: fuseState.reason,
    autoFused,
    wouldAutoFuse: Boolean(triggered && webhookDominant),
    alertSent,
    wouldAlert: Boolean(triggered && !inAlertCooldown),
    alertSuppressedByCooldown: triggered ? (apply ? alertSuppressedByCooldown : inAlertCooldown) : false,
    alertDeliveryId,
    alertError,
    metrics1h,
    metrics24h,
    summaryLine,
  };

  if (apply) {
    saveJsonAtomic(paths.latestPath, report);
  }

  return report;
}

async function main() {
  const argv = process.argv.slice(2);
  const unfuse = argv.includes('--unfuse');
  const apply = argv.includes('--apply');
  const summary = argv.includes('--summary');
  const report = await runTokenSentinel({ apply, summary, unfuse });
  if (summary && report.summaryLine) {
    console.log(report.summaryLine);
  }
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch(err => {
    console.error(JSON.stringify({ status: 'error', message: err instanceof Error ? err.message : String(err) }, null, 2));
    process.exitCode = 1;
  });
}
