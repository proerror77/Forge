#!/usr/bin/env node
/**
 * Shared Foundry Native Incremental CSV Writer, Instant `run_pipeline` Trigger,
 * and Native `ingest_time_series` Client (Wave 2 Track A).
 *
 * Zero external dependencies — uses ONLY Node built-ins and Foundry's native HTTP
 * service endpoints:
 *   - POST /ontology/services/list_pipelines
 *   - POST /ontology/services/capture_input_snapshot
 *   - POST /ontology/services/run_pipeline
 *   - POST /ontology/services/index_status, get_pipeline_build
 *   - GET /health?strict=1
 *   - POST /ontology/services/ingest_time_series
 *
 * Strictly fail-safe / non-fatal:
 *   - Never hardcodes pipeline UUIDs (always resolves name -> latest semver pipelineId).
 *   - Never leaks operator tokens into return receipts, warnings, or error messages.
 *   - Never fabricates 0 values for TimeSeries ingestion.
 *   - Leaves Foundry's native PipelineSyncScheduler schedules intact as fallback.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const DEFAULT_PIPELINE_TIMEOUT_MS = 30_000;
const DEFAULT_TSP_TIMEOUT_MS = 15_000;
const DEFAULT_TSP_CONCURRENCY = 4;
export const MAX_POINTS_PER_INGEST_BATCH = 10_000;
const ISO_DATETIME_WITH_OFFSET_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;

export function sha256Hex(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return createHash('sha256').update(buf).digest('hex');
}

export function csvCell(val) {
  if (val === null || val === undefined) return '';
  const str = typeof val === 'string' ? val : String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatCsv(headers, rows) {
  const lines = [headers.join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => csvCell(row?.[h])).join(','));
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Computes SHA-256 of existing on-disk file (if present) vs new UTF-8 content.
 * Performs an atomic write (`.tmp.<pid>.<rand>` + `renameSync`) ONLY when content
 * differs or the target file does not yet exist — preserving mtime & inode on no-op.
 */
export function writeFileIfChanged(filePath, content, { mode } = {}) {
  const newBuf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  const sha256 = createHash('sha256').update(newBuf).digest('hex');

  let previousSha256 = null;
  if (existsSync(filePath)) {
    const existingBuf = readFileSync(filePath);
    previousSha256 = createHash('sha256').update(existingBuf).digest('hex');
    if (previousSha256 === sha256) {
      return {
        path: filePath,
        changed: false,
        sha256,
        previousSha256,
        bytes: newBuf.length,
      };
    }
  }

  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  try {
    if (mode !== undefined) {
      writeFileSync(tmpPath, newBuf, { mode });
    } else {
      writeFileSync(tmpPath, newBuf);
    }
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Best-effort cleanup of temp file
    }
    throw err;
  }

  return {
    path: filePath,
    changed: true,
    sha256,
    previousSha256,
    bytes: newBuf.length,
  };
}

export function writeCsvIfChanged(filePath, headers, rows, options = {}) {
  const result = writeFileIfChanged(filePath, formatCsv(headers, rows), options);
  return {
    ...result,
    rows: Array.isArray(rows) ? rows.length : 0,
  };
}

function parseEnvValue(rawVal) {
  const trimmed = String(rawVal ?? '').trim();
  if (!trimmed) return '';
  const first = trimmed[0];
  if (first === '"' || first === "'") {
    const closeIdx = trimmed.indexOf(first, 1);
    if (closeIdx > 0) {
      const trailing = trimmed.slice(closeIdx + 1).trim();
      if (trailing === '' || trailing.startsWith('#')) {
        return trimmed.slice(1, closeIdx).trim();
      }
    }
    // Mismatched or unclosed quote: preserve verbatim rather than stripping mismatched quotes
    return trimmed;
  }
  // Unquoted value: strip inline `# comment` when preceded by whitespace (or leading `#`)
  const withoutComment = trimmed.replace(/(?:^|\s+)#.*$/, '').trim();
  return withoutComment;
}

/**
 * Resolves the Foundry gateway operator token from explicit arg, env vars,
 * `$MDN_COMPANY_HOME/tokens.json`, or `$MDN_COMPANY_HOME/env`.
 * Exact env precedence: MDN_OPERATOR_TOKEN > FOUNDRY_DEV_TOKEN > EIGOS_DEV_TOKEN.
 * NEVER logs or echoes the token.
 */
export function resolveGatewayOperatorToken({ token, homeDir, env = process.env } = {}) {
  if (typeof token === 'string' && token.trim().length > 0) {
    return token.trim();
  }
  if (env && typeof env === 'object') {
    for (const key of ['MDN_OPERATOR_TOKEN', 'FOUNDRY_DEV_TOKEN', 'EIGOS_DEV_TOKEN']) {
      if (typeof env[key] === 'string' && env[key].trim().length > 0) {
        return env[key].trim();
      }
    }
  }

  const effectiveHome = homeDir || env?.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
  if (!effectiveHome) return null;

  const tokensPath = join(effectiveHome, 'tokens.json');
  if (existsSync(tokensPath)) {
    try {
      const parsed = JSON.parse(readFileSync(tokensPath, 'utf8'));
      const candidate =
        parsed?.tokens?.operator?.token ?? parsed?.tokens?.['sonic-operator']?.token;
      if (typeof candidate === 'string' && candidate.trim().length >= 16) {
        return candidate.trim();
      }
    } catch {
      // Fallback to env file
    }
  }

  const envPath = join(effectiveHome, 'env');
  if (existsSync(envPath)) {
    try {
      const raw = readFileSync(envPath, 'utf8');
      const found = {
        MDN_OPERATOR_TOKEN: null,
        FOUNDRY_DEV_TOKEN: null,
        EIGOS_DEV_TOKEN: null,
      };
      for (const rawLine of raw.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const match = /^(?:export\s+)?(MDN_OPERATOR_TOKEN|FOUNDRY_DEV_TOKEN|EIGOS_DEV_TOKEN)\s*=(.*)$/.exec(
          line,
        );
        if (match) {
          const val = parseEnvValue(match[2]);
          if (val) found[match[1]] = val;
        }
      }
      return found.MDN_OPERATOR_TOKEN || found.FOUNDRY_DEV_TOKEN || found.EIGOS_DEV_TOKEN || null;
    } catch {
      return null;
    }
  }

  return null;
}

export function sanitizeSecret(errOrText, secretToken = '') {
  let msg =
    errOrText instanceof Error
      ? errOrText.message
      : typeof errOrText === 'string'
        ? errOrText
        : String(errOrText ?? 'unknown error');
  if (secretToken && msg.includes(secretToken)) {
    msg = msg.split(secretToken).join('[REDACTED]');
  }
  msg = msg.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]');
  return msg.replace(/\s+/g, ' ').trim().slice(0, 300) || 'unknown error';
}

function parseSemverParts(raw) {
  const withoutBuild = String(raw ?? '').trim().split('+', 1)[0];
  const dashIdx = withoutBuild.indexOf('-');
  const coreStr = dashIdx >= 0 ? withoutBuild.slice(0, dashIdx) : withoutBuild;
  const preStr = dashIdx >= 0 ? withoutBuild.slice(dashIdx + 1) : '';
  const core = coreStr.split('.').map((n) => (/^\d+$/.test(n) ? Number.parseInt(n, 10) : Number.NaN));
  const pre = preStr ? preStr.split('.') : [];
  return { core, pre };
}

export function comparePipelineVersions(a, b) {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  const len = Math.max(pa.core.length, pb.core.length);
  for (let i = 0; i < len; i += 1) {
    const va = Number.isFinite(pa.core[i]) ? pa.core[i] : 0;
    const vb = Number.isFinite(pb.core[i]) ? pb.core[i] : 0;
    if (va !== vb) return va - vb;
  }
  // SemVer 2.0.0: stable release (no prerelease) ALWAYS ranks higher than prerelease
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;
  const preLen = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < preLen; i += 1) {
    if (i >= pa.pre.length) return -1;
    if (i >= pb.pre.length) return 1;
    const ia = pa.pre[i];
    const ib = pb.pre[i];
    if (ia === ib) continue;
    const aNum = /^\d+$/.test(ia);
    const bNum = /^\d+$/.test(ib);
    if (aNum && bNum) return Number.parseInt(ia, 10) - Number.parseInt(ib, 10);
    if (aNum) return -1;
    if (bNum) return 1;
    return ia < ib ? -1 : 1;
  }
  return 0;
}

function selectLatestPipeline(items, name) {
  const matches = (Array.isArray(items) ? items : []).filter((p) => p?.name === name && p?.id);
  if (matches.length === 0) return null;
  if (matches.length === 1) return matches[0];
  return [...matches].sort((a, b) => {
    const cmp = comparePipelineVersions(b.version, a.version);
    if (cmp !== 0) return cmp;
    return String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? ''));
  })[0];
}

export async function resolveFoundryPipeline({ gatewayUrl, token, name, fetcher, timeoutMs }) {
  const list = await postFoundryService({ gatewayUrl, token, serviceName: 'list_pipelines', body: {}, fetcher, timeoutMs });
  return selectLatestPipeline(list?.items ?? list, name);
}

async function readResponseData(res) {
  if (typeof res.text === 'function') {
    const text = await res.text();
    if (!text) return {};
    try {
      return JSON.parse(text);
    } catch {
      return { raw: text };
    }
  }
  if (typeof res.json === 'function') {
    return (await res.json()) ?? {};
  }
  return {};
}

async function postFoundryService({ gatewayUrl, token, serviceName, body, fetcher, timeoutMs }) {
  const baseUrl = String(gatewayUrl).replace(/\/+$/, '');
  const controller = new AbortController();
  const effectiveTimeoutMs = Math.max(50, Number.isFinite(timeoutMs) ? timeoutMs : DEFAULT_PIPELINE_TIMEOUT_MS);
  const timer = setTimeout(() => {
    controller.abort(new Error(`Foundry service ${serviceName} timed out after ${effectiveTimeoutMs}ms`));
  }, effectiveTimeoutMs);
  if (typeof timer.unref === 'function') timer.unref();

  try {
    const res = await fetcher(`${baseUrl}/ontology/services/${serviceName}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body ?? {}),
      signal: controller.signal,
    });
    const data = await readResponseData(res);
    if (!res.ok) {
      const detail =
        data?.error?.message ??
        (typeof data?.error === 'string' ? data.error : null) ??
        data?.message ??
        (typeof data?.raw === 'string' ? data.raw.slice(0, 160) : null) ??
        `HTTP ${res.status}`;
      const err = new Error(`Foundry ${serviceName} HTTP ${res.status}: ${detail}`);
      err.httpStatus = res.status;
      throw err;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Triggers Foundry native D1 pipelines sequentially in exact dependency order.
 *
 * Resolves `pipelineName -> latest pipelineId` dynamically via `list_pipelines`,
 * captures fresh immutable SHA-256 `InputSnapshot`s for each `definition.inputs`
 * entry via `capture_input_snapshot` (as required by Foundry's `runPipelineSchema`),
 * and executes `run_pipeline`. Non-fatal on HTTP / timeout errors.
 */
export async function triggerFoundryPipelines(options = {}) {
  return trigger(options, false);
}

// 仅两个自动提取器持有本轮的写入回执。手动入口不会转发复用参数。
export function triggerAutomaticIntakePipelines(options, write, wechatWrite) {
  const specs = [
    { write, name: 'comm-intake-pipeline', alias: 'comm',
      connection: 'comm-intake-csv', source: 'CommIntakeSource', file: 'comm_intake.csv' },
  ];
  if (wechatWrite !== undefined) {
    specs.push({ write: wechatWrite, name: 'comm-intake-wechat-pipeline', alias: 'comm_wechat',
      connection: 'comm-intake-wechat-csv', source: 'CommIntakeSource', file: 'comm_intake_wechat.csv' });
  }
  return trigger(options, false, specs);
}

export function triggerAutomaticAuxPipelines(options, write) {
  // 兼容原单参数调用。新采集器显式传入第二参数时，缺少有效回执一律阻断。
  if (arguments.length === 1) return trigger(options, true);
  return trigger(options, true, { write, name: 'schedule-events-pipeline', alias: 'schedules',
    connection: 'schedule-events-csv', source: 'ScheduleEventSource', file: 'schedule_events.csv' });
}

const uuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const completePart = data => data && !data.error && !data.partial && !data.truncated && !data.timedOut &&
  !data.failed && !data.incomplete && !data.hasMore && !data.has_more && !data.nextCursor && !data.cursor &&
  ['ok', 'complete', 'success'].every(key => data[key] === undefined || data[key] === true) &&
  (data.status === undefined || data.status === (data.state ?? 'ok'));
const complete = data => completePart(data) && (data.meta === undefined || completePart(data.meta));
const requireReceipt = (ok, message) => { if (!ok) throw new Error(message); };

function verifyDefinition(spec, pipeline, list) {
  const { inputs, primaryInput } = pipeline.definition ?? {};
  const validVersion = v => typeof v === 'string' && /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(v);
  requireReceipt(complete(list) && Array.isArray(list.items) && complete(pipeline) &&
    list.items.every(p => p?.name !== spec.name || (uuid(p.id) && validVersion(p.version))) &&
    list.items.filter(p => p?.id === pipeline.id).length === 1 &&
    list.items.filter(p => p?.name === spec.name && p.version === pipeline.version).length === 1 &&
    digest(pipeline.definitionDigest) && pipeline.ontology === 'MDNCompany' &&
    typeof pipeline.owner === 'string' && pipeline.owner.trim() && pipeline.owner === pipeline.createdBy &&
    pipeline.targetDatasource === spec.source && primaryInput === spec.alias &&
    Array.isArray(inputs) && inputs.length === 1 && inputs[0]?.alias === spec.alias &&
    inputs[0].connectionName === spec.connection && inputs[0].kind !== 'dataset', '自动采集的管道或唯一输入不匹配');
}

function verifyCsv({ write, file }) {
  requireReceipt(write?.changed === true && basename(write.path) === file && Number.isSafeInteger(write.rows) &&
    write.rows >= 0 && digest(write.sha256) && sha256Hex(readFileSync(write.path)) === write.sha256,
    '自动采集的 CSV 已变化或缺少本次写入回执');
}

function verifySnapshot(spec, pipeline, snap) {
  verifyCsv(spec);
  requireReceipt(complete(snap) && uuid(snap.id) && uuid(snap.connectionId) && snap.connectionName === spec.connection &&
    snap.ontology === pipeline.ontology && snap.owner === pipeline.owner && snap.createdBy === pipeline.createdBy &&
    snap.completeInput === true && snap.schema?.format === 'csv' && snap.rowCount === spec.write.rows &&
    snap.snapshotDigest === spec.write.sha256 && isValidIsoTimestamp(snap.observedAt) &&
    typeof snap.classification?.sensitivity === 'string' && Array.isArray(snap.classification.compartments),
    '自动采集的全量输入快照与 CSV 或身份不符');
}

// 先验证原生终态与归属，再判断业务是否成功。不把未知响应的编号记到本次采集中。
function verifyTerminalBuild(build, pipeline, snap, release) {
  let sourceId = snap.id;
  if (Object.hasOwn(build, 'reusedInput')) {
    const proof = build.reusedInput;
    requireReceipt(proof && typeof proof === 'object' && !Array.isArray(proof) && Object.keys(proof).length === 4 &&
      proof.requestedSnapshotId === snap.id && uuid(proof.sourceSnapshotId) && proof.sourceSnapshotId !== snap.id &&
      proof.snapshotDigest === snap.snapshotDigest && proof.connectionId === snap.connectionId, '自动采集的复用证明无效');
    sourceId = proof.sourceSnapshotId;
  }
  const aborted = build.state === 'aborted';
  requireReceipt(complete(build) && uuid(build.id) && (aborted || build.state === 'succeeded') && build.mode === 'full' &&
    build.pipelineId === pipeline.id && build.ontology === pipeline.ontology && build.owner === pipeline.owner &&
    build.startedBy === snap.createdBy && build.release === release && build.parentBuildId === null &&
    isValidIsoTimestamp(build.startedAt) && isValidIsoTimestamp(build.finishedAt) &&
    Array.isArray(build.expectationReport) && isDeepStrictEqual(build.inputSnapshotIds, [sourceId]) &&
    isDeepStrictEqual(build.outputClassification, snap.classification) &&
    (build.buildId === undefined || build.buildId === build.id), '自动采集未获得同一发布、身份和快照的终态构建');
  const { inputRows, emittedRows, droppedRows, mergedRows, quarantinedRows, indexTxIds, visibility } = build;
  // 原生标准写入按千行分块，历史批量写入按万行分块。两种都必须完整。
  requireReceipt(inputRows === snap.rowCount && [emittedRows, mergedRows, droppedRows, quarantinedRows]
    .every(count => Number.isSafeInteger(count) && count >= 0) &&
    emittedRows + mergedRows + droppedRows + quarantinedRows === inputRows && Array.isArray(indexTxIds) &&
    [1000, 10000].some(width => Math.ceil(emittedRows / width) === indexTxIds.length) &&
    indexTxIds.every(uuid) && new Set(indexTxIds).size === indexTxIds.length, '自动采集的构建行数或索引不完整');
  requireReceipt(complete(visibility) && isValidIsoTimestamp(visibility.capturedAt) &&
    (sourceId !== snap.id || visibility.capturedAt === snap.observedAt) &&
    isDeepStrictEqual(visibility.failedTransactionIds, []) && isDeepStrictEqual(visibility.retryableTransactionIds, []) &&
    (visibility.state === 'applied' ? isValidIsoTimestamp(visibility.appliedAt) : visibility.appliedAt === null),
    '自动采集的构建可见性不完整');
  if (aborted) {
    // 期望校验中止只可能来自本次新构建，原生会把待发出和待合并的行转为丢弃。
    requireReceipt(sourceId === snap.id && emittedRows === 0 && mergedRows === 0 && visibility.state === 'aborted',
      '中止构建的来源、产出或投影状态矛盾');
  } else {
    requireReceipt(emittedRows > 0 ? ['waiting', 'partial', 'applied'].includes(visibility.state) :
      visibility.state === 'no_change', '自动采集的构建可见性不完整');
  }
  return { buildId: build.id, buildStatus: build.state, sourceSnapshotId: sourceId, inputRows, emittedRows,
    droppedRows, mergedRows, quarantinedRows };
}

// 只有投影回读可以确认本次构建真正写入。偏移已前进也可能表示旧快照已被取代。
async function verifyScheduledProjection(build, spec, service, remaining) {
  let applied = null;
  const pending = new Set(build.indexTxIds);
  const decimal = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value);
  while (pending.size) {
    for (const id of pending) {
      const index = await service('index_status', { id });
      requireReceipt(complete(index) && index.id === id && index.release === build.release &&
        index.source === spec.source && index.mode === 'batch' && index.stream === 'pipeline:' + spec.name &&
        index.provenance === 'authenticated_producer', '索引与本次构建不匹配');
      if (index.state === 'pending') continue;
      requireReceipt(index.state === 'applied' && isValidIsoTimestamp(index.appliedAt) && decimal(index.offset) &&
        decimal(index.applied_offset) && BigInt(index.applied_offset) >= BigInt(index.offset), '索引未确认应用或游标未到达');
      pending.delete(id);
      applied = Math.max(applied ?? -Infinity, Date.parse(index.appliedAt));
    }
    if (pending.size) await new Promise(resolve => setTimeout(resolve, Math.min(200, remaining())));
  }
  const { visibility, ...current } = await service('get_pipeline_build', { buildId: build.id });
  // 复用证明只存在于首次响应。回读的完整原始构建必须直接绑定源快照。
  const { visibility: initial, reusedInput, ...original } = build;
  requireReceipt(isDeepStrictEqual(current, original) && complete(visibility) && visibility.capturedAt === initial.capturedAt &&
    isDeepStrictEqual(visibility.failedTransactionIds, []) && isDeepStrictEqual(visibility.retryableTransactionIds, []) &&
    (applied === null ? visibility.state === 'no_change' && visibility.appliedAt === null :
      visibility.state === 'applied' && isValidIsoTimestamp(visibility.appliedAt) &&
      Date.parse(visibility.appliedAt) === applied && (initial.state !== 'applied' || initial.appliedAt === visibility.appliedAt)),
    '回读的原始构建或投影应用回执不一致');
}

// 每条管道在原有预算内仅捕获和提交一次。未取得确定结果时只报错，不重试写入。
async function scheduledRun({ spec, pipeline, list, gatewayUrl, token, fetcher, timeoutMs, attempt }) {
  const deadline = performance.now() + Math.max(50, Number.isFinite(timeoutMs) ? timeoutMs : DEFAULT_PIPELINE_TIMEOUT_MS);
  const remaining = () => {
    const ms = Math.floor(deadline - performance.now());
    requireReceipt(ms > 0, '自动采集的构建或索引回读超时');
    return ms;
  };
  const service = async (serviceName, body) => {
    attempt.stage = serviceName;
    const ms = remaining();
    const result = await postFoundryService({ gatewayUrl, token, serviceName, body, timeoutMs: ms,
      fetcher: (url, init) => fetcher(url, { ...init, redirect: 'error',
        signal: AbortSignal.any([init.signal, AbortSignal.timeout(ms)]) }) });
    remaining();
    return result;
  };
  const readRelease = async () => {
    attempt.stage = 'verify_release';
    const budget = Math.min(gatewayUrl === 'http://127.0.0.1:4780' ? 35_000 : 10_000, remaining());
    const end = performance.now() + budget;
    const signal = AbortSignal.timeout(budget);
    const res = await fetcher(gatewayUrl.replace(/\/+$/, '') + '/health?strict=1', { redirect: 'error', signal });
    const data = res.ok && await res.json();
    remaining();
    requireReceipt(!signal.aborted && performance.now() < end && complete(data) && data.status === 'ok' && digest(data.ontologyRelease),
      '自动采集的发布版本不可用');
    return data.ontologyRelease;
  };
  attempt.stage = 'resolve_pipeline';
  verifyDefinition(spec, pipeline, list);
  verifyCsv(spec);
  const release = await readRelease();
  const snapshot = await service('capture_input_snapshot', { connectionName: spec.connection });
  attempt.stage = 'verify_input_snapshot';
  verifySnapshot(spec, pipeline, snapshot);
  const inputSnapshots = { [spec.alias]: snapshot.id };
  const build = await service('run_pipeline', { pipelineId: pipeline.id, inputSnapshots, mode: 'full', reuseScheduledBuild: true });
  Object.assign(attempt, verifyTerminalBuild(build, pipeline, snapshot, release));
  const { sourceSnapshotId, inputRows, emittedRows, quarantinedRows } = attempt;
  requireReceipt(build.state === 'succeeded', '自动采集构建已中止，请核查原构建回执');
  requireReceipt(build.mergedRows === 0 && build.droppedRows === 0, '自动采集存在合并或丢弃，请核查原构建回执');
  if (!quarantinedRows) {
    await verifyScheduledProjection(build, spec, service, remaining);
    requireReceipt(await readRelease() === release, '自动采集期间发布版本变化');
    verifyCsv(spec);
    remaining();
  }
  return { name: spec.name, pipelineId: pipeline.id, version: pipeline.version, buildId: build.id,
    buildStatus: build.state, inputSnapshots, sourceSnapshotId, inputRows, emittedRows, quarantinedRows };
}

async function trigger({
  gatewayUrl,
  token,
  pipelineNames = [],
  fetcher = fetch,
  timeoutMs = DEFAULT_PIPELINE_TIMEOUT_MS,
  dryRun = false,
  mode = 'full',
  observedAt,
  beforeRun,
} = {}, strictAux, automatic) {
  const orderedNames = [];
  const seen = new Set();
  for (const rawName of Array.isArray(pipelineNames) ? pipelineNames : []) {
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    if (!name || seen.has(name)) continue;
    seen.add(name);
    orderedNames.push(name);
  }

  if (orderedNames.length === 0) {
    return { status: 'no_change', triggered: [], skipped: [], errors: [] };
  }
  if (dryRun) {
    return { status: 'skipped', reason: 'dry_run', triggered: [], skipped: orderedNames, errors: [] };
  }
  if (!gatewayUrl || !String(gatewayUrl).trim()) {
    return {
      status: 'skipped',
      reason: 'missing_gateway_url',
      triggered: [],
      skipped: orderedNames,
      errors: [],
    };
  }
  if (!token || !String(token).trim()) {
    return {
      status: 'skipped',
      reason: 'missing_token',
      triggered: [],
      skipped: orderedNames,
      errors: [],
    };
  }

  let listedPipelines, listResp;
  try {
    listResp = await postFoundryService({
      gatewayUrl,
      token,
      serviceName: 'list_pipelines',
      body: {},
      fetcher,
      timeoutMs,
    });
    listedPipelines = Array.isArray(listResp?.items)
      ? listResp.items
      : Array.isArray(listResp)
        ? listResp
        : [];
  } catch (err) {
    return {
      status: 'error',
      triggered: [],
      skipped: orderedNames,
      errors: [
        {
          stage: 'list_pipelines',
          message: sanitizeSecret(err, token),
        },
      ],
    };
  }

  const triggered = [];
  const skipped = [];
  const errors = [];
  let succeededCount = 0;
  const automaticSpecs = new Map(
    (Array.isArray(automatic) ? automatic : automatic ? [automatic] : [])
      .filter(spec => spec && typeof spec.name === 'string')
      .map(spec => [spec.name, spec]),
  );

  for (const name of orderedNames) {
    const pipeline = selectLatestPipeline(listedPipelines, name);
    if (!pipeline) {
      skipped.push(name);
      errors.push({
        pipeline: name,
        stage: 'resolve_pipeline',
        message: `Pipeline not registered on gateway: ${name}`,
      });
      continue;
    }

    const startedAt = Date.now();
    const autoSpec = automaticSpecs.get(name);
    if (autoSpec) {
      const attempt = { pipeline: name, pipelineId: pipeline.id };
      try {
        requireReceipt(mode === 'full' && observedAt === undefined && !beforeRun, '自动采集只允许本次全量输入');
        const entry = await scheduledRun({ spec: autoSpec, pipeline, list: listResp, gatewayUrl,
          token, fetcher, timeoutMs, attempt });
        triggered.push({ ...entry, durationMs: Math.max(0, Date.now() - startedAt) });
        // 保留原始隔离构建回执，不能把部分行成功计入整条管道成功。
        if (entry.quarantinedRows) {
          errors.push({ ...attempt,
            message: `自动采集有 ${entry.quarantinedRows} 行被隔离，请核查原构建回执` });
        } else succeededCount++;
      } catch (err) {
        errors.push({ ...attempt, message: sanitizeSecret(err, token) });
      }
      continue;
    }
    let currentStage = 'capture_input_snapshot';
    try {
      const inputDefs = Array.isArray(pipeline.definition?.inputs) ? pipeline.definition.inputs : [];
      const captured = [];
      const runBody = {
        pipelineId: pipeline.id,
        mode,
        ...(observedAt ? { observedAt } : {}),
      };

      if (inputDefs.length > 0) {
        const inputSnapshots = {};
        for (const inp of inputDefs) {
          if (!inp?.alias || !inp?.connectionName) {
            throw new Error(`Invalid pipeline input definition on ${name}`);
          }
          const snap = await postFoundryService({
            gatewayUrl,
            token,
            serviceName: 'capture_input_snapshot',
            body: {
              connectionName: inp.connectionName,
              ...(observedAt ? { observedAt } : {}),
            },
            fetcher,
            timeoutMs,
          });
          if (!snap?.id) {
            throw new Error(`capture_input_snapshot returned no snapshot id for ${inp.connectionName}`);
          }
          inputSnapshots[inp.alias] = snap.id;
          captured.push(snap);
        }
        runBody.inputSnapshots = inputSnapshots;
      }

      // 使用即将提交的同一批不可变快照。核验失败只阻断该管道，不重新捕获或改选其他版本。
      if (beforeRun) {
        currentStage = 'verify_input_snapshot';
        await beforeRun({ pipeline, captured });
      }
      currentStage = 'run_pipeline';
      const build = await postFoundryService({
        gatewayUrl,
        token,
        serviceName: 'run_pipeline',
        body: runBody,
        fetcher,
        timeoutMs,
      });

      const durationMs = Math.max(0, Date.now() - startedAt);
      if (strictAux && (typeof build?.id !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(build.id) ||
          build.pipelineId !== pipeline.id || build.mode !== 'full' || build.state !== 'succeeded' ||
          build.quarantinedRows !== 0 || build.error || build.partial || build.truncated || build.timedOut ||
          build.ok === false || build.success === false || build.complete === false ||
          (build.buildId !== undefined && build.buildId !== build.id) ||
          (build.status !== undefined && build.status !== build.state))) throw new Error('辅助采集未获完整成功回执');
      const buildId = build?.id ?? build?.buildId ?? null;
      const buildStatus = build?.state ?? build?.status ?? 'succeeded';
      const entry = {
        name,
        pipelineId: pipeline.id,
        ...(pipeline.version ? { version: pipeline.version } : {}),
        buildId,
        buildStatus,
        ...(runBody.inputSnapshots ? { inputSnapshots: runBody.inputSnapshots } : {}),
        ...(typeof build?.inputRows === 'number' ? { inputRows: build.inputRows } : {}),
        ...(typeof build?.emittedRows === 'number' ? { emittedRows: build.emittedRows } : {}),
        ...(typeof build?.quarantinedRows === 'number' ? { quarantinedRows: build.quarantinedRows } : {}),
        durationMs,
      };
      triggered.push(entry);

      if (['succeeded', 'running', 'ok'].includes(String(buildStatus).toLowerCase())) {
        succeededCount += 1;
      } else {
        errors.push({
          pipeline: name,
          pipelineId: pipeline.id,
          buildId,
          stage: 'run_pipeline',
          message: `Pipeline build ended with status: ${buildStatus}`,
        });
      }
    } catch (err) {
      errors.push({
        pipeline: name,
        pipelineId: pipeline.id,
        stage: currentStage,
        message: sanitizeSecret(err, token),
      });
    }
  }

  let status;
  if (errors.length === 0) {
    status = 'ok';
  } else if (succeededCount > 0) {
    status = 'partial';
  } else {
    status = 'error';
  }

  return {
    status,
    triggered,
    skipped,
    errors,
  };
}

function isValidIsoTimestamp(ts) {
  if (typeof ts !== 'string') return false;
  const trimmed = ts.trim();
  const match = ISO_DATETIME_WITH_OFFSET_RE.exec(trimmed);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (match[8] !== 'Z') {
    const tzHour = Number(match[10]);
    const tzMinute = Number(match[11]);
    if (tzHour > 23 || tzMinute > 59) return false;
  }
  const calCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calCheck.getUTCFullYear() !== year ||
    calCheck.getUTCMonth() + 1 !== month ||
    calCheck.getUTCDate() !== day
  ) {
    return false;
  }
  return Number.isFinite(Date.parse(trimmed));
}

function validateSeriesEntry(entry) {
  if (!entry || typeof entry !== 'object') {
    return { ok: false, error: 'TimeSeries entry must be an object' };
  }
  const sync = typeof entry.sync === 'string' ? entry.sync.trim() : '';
  const datasource = typeof entry.datasource === 'string' ? entry.datasource.trim() : '';
  const seriesId = typeof entry.seriesId === 'string' ? entry.seriesId.trim() : '';
  if (!sync || sync.length > 80) {
    return { ok: false, error: `Invalid sync: ${sync || '(empty)'}` };
  }
  if (!datasource || datasource.length > 80) {
    return { ok: false, error: `Invalid datasource for ${seriesId || sync}` };
  }
  if (!seriesId || seriesId.length > 200) {
    return { ok: false, error: `Invalid seriesId for sync ${sync}` };
  }
  if (!Array.isArray(entry.points) || entry.points.length === 0) {
    return { ok: false, error: `Empty points array for ${seriesId}` };
  }

  const normalizedPoints = [];
  for (const pt of entry.points) {
    if (!pt || typeof pt !== 'object') {
      return { ok: false, error: `Invalid point object in ${seriesId}` };
    }
    if (!isValidIsoTimestamp(pt.ts)) {
      return { ok: false, error: `Invalid ISO timestamp in ${seriesId}: ${String(pt.ts ?? '')}` };
    }
    if (typeof pt.value !== 'number' || !Number.isFinite(pt.value)) {
      return { ok: false, error: `Non-finite numeric value in ${seriesId}` };
    }
    const pointPayload = { ts: pt.ts.trim(), value: pt.value };
    if (pt.observedAt !== undefined) {
      if (!isValidIsoTimestamp(pt.observedAt)) {
        return { ok: false, error: `Invalid observedAt timestamp in ${seriesId}` };
      }
      pointPayload.observedAt = pt.observedAt.trim();
    }
    normalizedPoints.push(pointPayload);
  }

  return {
    ok: true,
    payload: {
      sync,
      datasource,
      seriesId,
      points: normalizedPoints,
    },
  };
}

async function mapWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length || 1));
  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

/**
 * Ingests validated numeric TimeSeries points into Foundry via native
 * `POST /ontology/services/ingest_time_series` with bounded concurrency and
 * per-request AbortController timeout.
 *
 * Strictly validates every entry & point (NO fabricated zeros, non-fatal error capture).
 */
export async function ingestFoundryTimeSeries({
  gatewayUrl,
  token,
  seriesEntries = [],
  fetcher = fetch,
  concurrency = DEFAULT_TSP_CONCURRENCY,
  timeoutMs = DEFAULT_TSP_TIMEOUT_MS,
  dryRun = false,
} = {}) {
  const entries = Array.isArray(seriesEntries) ? seriesEntries : [];
  if (entries.length === 0) {
    return {
      status: 'no_points',
      seriesAttempted: 0,
      seriesSucceeded: 0,
      seriesFailed: 0,
      pointsIngested: 0,
      errors: [],
    };
  }

  const validPayloads = [];
  const errors = [];
  let validationFailures = 0;

  for (const entry of entries) {
    const check = validateSeriesEntry(entry);
    if (!check.ok) {
      validationFailures += 1;
      errors.push({
        sync: typeof entry?.sync === 'string' ? entry.sync : null,
        seriesId: typeof entry?.seriesId === 'string' ? entry.seriesId : null,
        stage: 'validate',
        message: check.error,
      });
    } else {
      validPayloads.push(check.payload);
    }
  }

  if (dryRun) {
    return {
      status: 'skipped',
      reason: 'dry_run',
      seriesAttempted: entries.length,
      seriesSucceeded: 0,
      seriesFailed: validationFailures,
      pointsIngested: 0,
      errors,
    };
  }
  if (!gatewayUrl || !String(gatewayUrl).trim()) {
    return {
      status: 'skipped',
      reason: 'missing_gateway_url',
      seriesAttempted: entries.length,
      seriesSucceeded: 0,
      seriesFailed: validationFailures,
      pointsIngested: 0,
      errors,
    };
  }
  if (!token || !String(token).trim()) {
    return {
      status: 'skipped',
      reason: 'missing_token',
      seriesAttempted: entries.length,
      seriesSucceeded: 0,
      seriesFailed: validationFailures,
      pointsIngested: 0,
      errors,
    };
  }

  if (validPayloads.length === 0) {
    return {
      status: 'error',
      seriesAttempted: entries.length,
      seriesSucceeded: 0,
      seriesFailed: validationFailures,
      pointsIngested: 0,
      errors,
    };
  }

  const effectiveConcurrency = Math.max(
    1,
    Number.isFinite(concurrency) ? Math.floor(concurrency) : DEFAULT_TSP_CONCURRENCY,
  );
  let seriesSucceeded = 0;
  let seriesFailed = validationFailures;
  let pointsIngested = 0;

  await mapWithConcurrency(validPayloads, effectiveConcurrency, async (payload) => {
    // Respect Foundry ingestTimeSeriesSchema max(10_000) points per HTTP request by chunking cleanly
    let seriesHadError = false;
    for (let offset = 0; offset < payload.points.length; offset += MAX_POINTS_PER_INGEST_BATCH) {
      const chunkPoints = payload.points.slice(offset, offset + MAX_POINTS_PER_INGEST_BATCH);
      try {
        const resp = await postFoundryService({
          gatewayUrl,
          token,
          serviceName: 'ingest_time_series',
          body: {
            sync: payload.sync,
            datasource: payload.datasource,
            seriesId: payload.seriesId,
            points: chunkPoints,
          },
          fetcher,
          timeoutMs,
        });
        pointsIngested +=
          typeof resp?.written === 'number' && Number.isFinite(resp.written)
            ? resp.written
            : chunkPoints.length;
      } catch (err) {
        seriesHadError = true;
        errors.push({
          sync: payload.sync,
          seriesId: payload.seriesId,
          stage: 'ingest_time_series',
          message: sanitizeSecret(err, token),
        });
      }
    }
    if (seriesHadError) {
      seriesFailed += 1;
    } else {
      seriesSucceeded += 1;
    }
  });

  let status;
  if (seriesFailed === 0 && errors.length === 0) {
    status = 'ok';
  } else if (seriesSucceeded > 0) {
    status = 'partial';
  } else {
    status = 'error';
  }

  return {
    status,
    seriesAttempted: entries.length,
    seriesSucceeded,
    seriesFailed,
    pointsIngested,
    errors,
  };
}
