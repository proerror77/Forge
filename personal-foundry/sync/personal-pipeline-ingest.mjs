/**
 * PersonalLife stream sources through Foundry D1 pipelines (added 2026-12-04, Claude Code).
 *
 * Every write of ContactIdentity, Interaction and Evidence rows goes through a registered pipeline:
 * CSV input -> immutable SHA-256 snapshot -> normalize / deduplicate / ParsePersonalPipelineRow ->
 * Data Expectations (bad rows quarantined) -> Indexing -> lineage. ingestViaPipeline waits until the
 * build's index transactions are applied, so later Actions can rely on the objects, and reports the
 * ids of quarantined rows so callers skip work that depends on them.
 * Registration: ../activate-personal-pipelines.mjs
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { shouldExcludeFromPersonalLife } from './boundary-filter.mjs';

export const PERSONAL_FRESHNESS_KEEPALIVE_MS = 12 * 3600_000;

function countPersonalCsvLogicalRows(raw) {
  let quoted = false;
  let rows = -1;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 34) quoted = !quoted;
    else if (!quoted && code === 10) rows += 1;
  }
  return !quoted && raw.endsWith('\n') ? rows : -1;
}

export const PERSONAL_STREAM_PIPELINES = Object.freeze({
  contactIdentities: {
    datasource: 'ContactIdentityStreamSource',
    connectionName: 'personal-contact-identities-csv',
    pipelineName: 'personal-contact-identities-pipeline',
    version: '1.0.0',
    minRows: 1,
    file: 'contact_identities.csv',
    alias: 'identities',
    prefix: 'contact_identity',
    requiredText: ['externalId', 'accountScope'],
    enums: ['platform', 'resolutionStatus'],
  },
  interactions: {
    datasource: 'InteractionStreamSource',
    connectionName: 'personal-interactions-csv',
    pipelineName: 'personal-interactions-pipeline',
    version: '1.0.0',
    minRows: 1,
    file: 'interactions.csv',
    alias: 'interactions',
    prefix: 'interaction',
    requiredText: ['summary', 'sessionKey'],
    enums: ['channel'],
  },
  evidences: {
    datasource: 'EvidenceStreamSource',
    connectionName: 'personal-evidence-csv',
    pipelineName: 'personal-evidence-pipeline',
    version: '1.0.0',
    minRows: 1,
    file: 'evidence.csv',
    alias: 'evidence',
    prefix: 'evidence',
    requiredText: ['excerpt', 'excerptHash'],
    enums: ['status'],
  },
  subsBillingEvidence: {
    datasource: 'EvidenceStreamSource',
    connectionName: 'personal-subs-billing-evidence-csv',
    pipelineName: 'personal-subs-billing-evidence-pipeline',
    version: '1.1.0',
    minRows: 0,
    file: 'subs_billing_evidence.csv',
    alias: 'billing',
    prefix: 'billing_evidence',
    requiredText: ['excerpt', 'excerptHash'],
    enums: ['status'],
  },
});

export function comparePipelineVersions(a, b) {
  const pa = String(a ?? '').split('.').map(n => Number.parseInt(n, 10));
  const pb = String(b ?? '').split('.').map(n => Number.parseInt(n, 10));
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const va = Number.isFinite(pa[i]) ? pa[i] : 0;
    const vb = Number.isFinite(pb[i]) ? pb[i] : 0;
    if (va !== vb) return va - vb;
  }
  return String(a ?? '').localeCompare(String(b ?? ''), 'en', { numeric: true });
}

export function selectLatestAndSupersededPipelines(items = []) {
  const groups = new Map();
  for (const item of items ?? []) {
    if (!item?.name) continue;
    const list = groups.get(item.name) ?? [];
    list.push(item);
    groups.set(item.name, list);
  }
  const latest = [];
  const superseded = [];
  const byName = new Map();
  for (const [name, list] of groups.entries()) {
    const sorted = [...list].sort((a, b) => comparePipelineVersions(b.version, a.version));
    latest.push(sorted[0]);
    byName.set(name, sorted[0]);
    for (let i = 1; i < sorted.length; i += 1) {
      superseded.push(sorted[i]);
    }
  }
  return { latest, superseded, byName };
}

const csvCell = value => {
  const text = value === undefined || value === null ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/** One CSV row per object: key columns for normalisation and deduplication, the typed row as JSON. */
export function personalRowsCsv(rows) {
  const lines = ['id,dedupeKey,updatedAt,row_json'];
  for (const row of rows) lines.push([row.id, row.dedupeKey, row.updatedAt, JSON.stringify(row)].map(csvCell).join(','));
  return `${lines.join('\n')}\n`;
}

let pipelineCache = new WeakMap();
export function clearPipelineCache() {
  pipelineCache = new WeakMap();
}
async function findPipeline(service, name) {
  const cache = pipelineCache.get(service) ?? new Map();
  if (cache.has(name)) return cache.get(name);
  const items = (await service('list_pipelines', {})).items ?? [];
  const versions = items.filter(p => p.name === name);
  if (!versions.length) throw new Error(`Pipeline ${name} is not registered; run runtime/activate-personal-pipelines.mjs`);
  const pipeline = [...versions].sort((a, b) => comparePipelineVersions(b.version, a.version))[0];
  cache.set(name, pipeline);
  pipelineCache.set(service, cache);
  return pipeline;
}

const validId = id => typeof id === 'string' && id !== '' && id === id.trim() && id === id.normalize('NFC');
const sameScope = (record, pipeline) => record?.owner === pipeline.owner && record.ontology === pipeline.ontology;

function checkBuild(build, snapshot, pipeline, reuseScheduledBuild = false) {
  if (build?.state !== 'succeeded') throw new Error('管道构建未成功');
  const { inputRows, emittedRows, mergedRows, droppedRows, quarantinedRows, indexTxIds } = build;
  let sourceSnapshotId = snapshot.id;
  // 只有主动请求复用的 run_pipeline 能证明两次捕获等价。后续回读必须直接匹配原始快照。
  if (Object.hasOwn(build, 'reusedInput')) {
    const proof = build.reusedInput;
    const fields = ['requestedSnapshotId', 'sourceSnapshotId', 'snapshotDigest', 'connectionId'];
    if (!reuseScheduledBuild || !proof || typeof proof !== 'object' || Array.isArray(proof) ||
        Object.keys(proof).length !== fields.length || !fields.every(field => Object.hasOwn(proof, field)) ||
        !validId(proof.sourceSnapshotId) || proof.sourceSnapshotId === snapshot.id ||
        proof.requestedSnapshotId !== snapshot.id || proof.snapshotDigest !== snapshot.snapshotDigest ||
        !validId(snapshot.connectionId) || proof.connectionId !== snapshot.connectionId) {
      throw new Error('管道构建的复用证明与输入快照不一致');
    }
    sourceSnapshotId = proof.sourceSnapshotId;
  }
  // 已按标识去重。合并或丢弃时仅凭计数无法证明哪些行可用于后续动作。
  if (!validId(build.id) || !validId(build.release) || !sameScope(build, pipeline) ||
      build.mode !== 'full' || build.pipelineId !== pipeline.id || !Array.isArray(build.inputSnapshotIds) ||
      build.inputSnapshotIds.length !== 1 || build.inputSnapshotIds[0] !== sourceSnapshotId ||
      ![inputRows, emittedRows, quarantinedRows].every(n => Number.isSafeInteger(n) && n >= 0) ||
      inputRows !== snapshot.rowCount || mergedRows !== 0 || droppedRows !== 0 ||
      emittedRows + quarantinedRows !== inputRows || !Array.isArray(indexTxIds) ||
      (emittedRows > 0) !== (indexTxIds.length > 0) || indexTxIds.length > emittedRows ||
      !indexTxIds.every(validId) || new Set(indexTxIds).size !== indexTxIds.length) {
    throw new Error('管道构建回执与输入或产出不一致');
  }
  return sourceSnapshotId;
}

async function quarantineIds(service, build, byId, datasource) {
  if (!build.quarantinedRows) return [];
  const { items } = await service('list_quarantined_rows', { buildId: build.id }) ?? {};
  if (!Array.isArray(items) || items.length !== build.quarantinedRows) throw new Error('隔离明细不完整');
  const receipts = new Set();
  const ids = new Set();
  for (const item of items) {
    const id = item?.rawRow?.id;
    if (!validId(item?.id) || receipts.has(item.id) || !sameScope(item, build) ||
        item.state !== 'open' || item.buildId !== build.id || item.datasource !== datasource ||
        item.inputSnapshotId !== build.inputSnapshotIds[0] || !byId.has(id) || ids.has(id) ||
        item.rawRow.row_json !== JSON.stringify(byId.get(id))) {
      throw new Error('隔离明细与本批输入不一致');
    }
    receipts.add(item.id);
    ids.add(id);
  }
  return [...ids];
}

// 数据库返回 Date，网关返回 ISO 字符串。偏移量是 PostgreSQL bigint 的十进制字符串。
function validAppliedAt(appliedAt) {
  const at = appliedAt instanceof Date ? appliedAt.getTime()
    : typeof appliedAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(appliedAt)
      ? Date.parse(appliedAt) : NaN;
  return Number.isFinite(at);
}

function appliedReceipt({ appliedAt, offset, applied_offset }) {
  const decimal = value => typeof value === 'string' && /^\d{1,19}$/.test(value);
  return validAppliedAt(appliedAt) && decimal(offset) && decimal(applied_offset) && BigInt(applied_offset) >= BigInt(offset);
}

async function waitApplied(service, build, datasource, waitAppliedMs) {
  const deadline = Date.now() + waitAppliedMs;
  const pending = new Set(build.indexTxIds);
  while (pending.size) {
    for (const id of pending) {
      const status = await service('index_status', { id });
      if (status?.id !== id || status.source !== datasource || status.release !== build.release) {
        throw new Error('索引回执与构建不一致');
      }
      if (status.state === 'applied') {
        if (!appliedReceipt(status)) throw new Error('索引回执缺少应用时刻或游标未到达');
        pending.delete(id);
      } else if (status.state !== 'pending') throw new Error('索引事务失败、取消或状态未知');
    }
    if (!pending.size) break;
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('索引待处理，停止后续同步');
    await new Promise(resolve => setTimeout(resolve, Math.min(remaining, 200)));
  }
}

async function verifyProjection(service, build, snapshot, pipeline) {
  // 旧输入被更新的全量快照覆盖时，索引偏移仍可获确认。必须回读这一构建的投影结果。
  const current = await service('get_pipeline_build', { buildId: build.id });
  checkBuild(current, snapshot, pipeline);
  if (current.id !== build.id || current.release !== build.release ||
      current.emittedRows !== build.emittedRows || current.quarantinedRows !== build.quarantinedRows ||
      current.indexTxIds.length !== build.indexTxIds.length ||
      current.indexTxIds.some((id, i) => id !== build.indexTxIds[i])) {
    throw new Error('回读的构建与提交时不一致');
  }
  const { visibility } = current;
  if (current.emittedRows > 0) {
    if (visibility?.state !== 'applied' || !validAppliedAt(visibility.appliedAt)) {
      throw new Error('构建尚未确认全部写入投影');
    }
  } else if (visibility?.state !== 'no_change' || visibility.appliedAt !== null) {
    throw new Error('全量隔离的构建未确认无变更');
  }
  return current;
}

// 采集时钟只接受带时区的实际日期，不能让 Date.parse 将 2 月 30 日等输入自动顺延。
function clockMs(value) {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)) return NaN;
  const day = value.slice(0, 10);
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(day).toISOString().startsWith(day) ? ms : NaN;
}

// 只替换本次生产者注入的时钟再做完整比较。邮件、微信和 AI 的 observedAt 是业务事实。
function sameObservation(key, row, old, collectedAt, observedAt) {
  const recorded = clockMs(old?.recordedAt);
  if (!old || row.recordedAt !== collectedAt || row.updatedAt !== collectedAt ||
      old.updatedAt !== old.recordedAt || !(recorded <= observedAt && recorded < clockMs(collectedAt))) return false;
  const next = { ...old, recordedAt: collectedAt, updatedAt: collectedAt };
  if (key !== 'contactIdentities') {
    if (old.sourceRef?.capturedAt !== old.recordedAt) return false;
    next.sourceRef = { ...old.sourceRef, capturedAt: collectedAt };
    const source = old.sourceRef.sourceSystem;
    if (key === 'evidences' && ((source === 'feishu_calendar' && old.id.startsWith('ev-fcal-')) ||
        (source === 'feishu_task' && old.id.startsWith('ev-ftask-')))) {
      if (old.observedAt !== old.recordedAt) return false;
      next.observedAt = collectedAt;
    }
  }
  return isDeepStrictEqual(row, next);
}

function uniqueKeys(rows) {
  return rows.every(r => validId(r.dedupeKey)) && new Set(rows.map(r => r.dedupeKey)).size === rows.length;
}

async function recentBuilds(service, pipeline) {
  const { items } = await service('list_pipeline_builds', { pipelineId: pipeline.id, limit: 2 });
  // 网关在 SQL LIMIT 之后才过滤不可见记录。只返回一条时无法证明它就是最新构建。
  if (!Array.isArray(items) || items.length !== 2) return;
  const [build, previous] = items;
  const start = clockMs(build.startedAt);
  if (!(start <= Date.now()) || !sameScope(previous, pipeline) || previous.pipelineId !== pipeline.id ||
      !validId(previous.id) || previous.id === build.id || !(clockMs(previous.startedAt) < start)) return;
  return items;
}

// 这一层仅允许复用时间。任何证明不可用时仍须按当次原始行走完整的写入和回读。
async function priorCapture(service, pipeline, spec, rows, capture) {
  const { inputs, primaryInput } = pipeline.definition;
  if (primaryInput !== spec.alias || !Array.isArray(inputs) || inputs.length !== 1 || inputs[0].alias !== spec.alias ||
      inputs[0].connectionName !== spec.connectionName || rows.length > 200 || !uniqueKeys(rows)) return;
  const recent = await recentBuilds(service, pipeline);
  const build = recent?.[0];
  // 最多核验一页和一笔索引，不能将截断预览或部分成功当作整批收据。
  if (!build || build.parentBuildId !== null || build.inputRows < 1 || build.inputRows > 200 ||
      build.quarantinedRows !== 0 || build.indexTxIds?.length !== 1 ||
      build.visibility?.state !== 'applied' || !(clockMs(build.visibility.appliedAt) <= Date.now()) ||
      !(clockMs(build.finishedAt) <= Date.now()) || !(clockMs(build.startedAt) <= clockMs(build.finishedAt)) ||
      !validId(build.startedBy) || !/^[a-f0-9]{64}$/.test(build.release) ||
      build.release !== await capture.activeRelease()) return;
  const snapshotId = build.inputSnapshotIds[0];
  if (!validId(snapshotId)) return;
  checkBuild(build, { id: snapshotId, rowCount: build.inputRows }, pipeline);
  const { snapshot, rows: preview } = await service('preview_input_snapshot', { snapshotId, limit: 200 });
  const observedAt = clockMs(snapshot.observedAt);
  if (!sameScope(snapshot, pipeline) || snapshot.id !== snapshotId || !validId(snapshot.connectionId) ||
      snapshot.connectionName !== spec.connectionName || snapshot.createdBy !== build.startedBy ||
      snapshot.completeInput !== true || snapshot.schema?.format !== 'csv' ||
      !(observedAt <= Date.now()) || !(clockMs(snapshot.createdAt) <= Date.now()) ||
      !Array.isArray(preview) || preview.length !== snapshot.rowCount || snapshot.rowCount !== build.inputRows) return;
  const old = new Map();
  for (const cell of preview) {
    const row = JSON.parse(cell.row_json);
    if (Object.keys(cell).length !== 4 || !validId(row.id) || old.has(row.id) ||
        cell.id !== row.id || cell.dedupeKey !== row.dedupeKey || cell.updatedAt !== row.updatedAt ||
        JSON.stringify(row) !== cell.row_json) return;
    old.set(row.id, row);
  }
  const ordered = [...old.values()];
  if (!uniqueKeys(ordered) || createHash('sha256').update(personalRowsCsv(ordered)).digest('hex') !== snapshot.snapshotDigest) return;
  await waitApplied(service, build, spec.datasource, 0);
  if (!isDeepStrictEqual(build, await verifyProjection(service, build, snapshot, pipeline)) ||
      !isDeepStrictEqual(recent, await recentBuilds(service, pipeline))) return;
  return { old, build, snapshot, observedAt };
}

async function publishCsv(path, csv) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = await open(temporary, 'wx', 0o600);
  try {
    try {
      await file.writeFile(csv);
    } finally {
      await file.close();
    }
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary);
    throw error;
  }
}

/** 写入后核对不可变快照、构建、隔离明细和每笔索引回执。预览只允许读取已有快照。 */
export async function ingestViaPipeline(
  service,
  key,
  rows,
  { inputDir, waitAppliedMs = 30_000, preview = false, bypassBoundaryFilter = false, companyOrgNames = [], capture } = {},
) {
  const spec = PERSONAL_STREAM_PIPELINES[key];
  if (!spec) throw new Error(`Unknown personal stream pipeline: ${key}`);
  if (!inputDir) throw new Error('ingestViaPipeline needs inputDir');
  if (!Number.isSafeInteger(waitAppliedMs) || waitAppliedMs < 0) throw new Error('索引等待时间无效');
  const byId = new Map();
  let excludedByBoundary = 0;
  const excludedIdSet = new Set();
  const applyBoundaryGuard = !bypassBoundaryFilter && (key === 'interactions' || key === 'evidences');
  for (const row of rows ?? []) {
    if (!validId(row?.id)) throw new Error('输入行标识无效');
    if (
      applyBoundaryGuard &&
      shouldExcludeFromPersonalLife(
        {
          title: row.title,
          description: row.summary ?? row.excerpt ?? '',
        },
        { companyOrgNames },
      )
    ) {
      if (byId.has(row.id)) throw new Error('同一行标识跨越隔离边界');
      excludedByBoundary += 1;
      excludedIdSet.add(row.id);
      continue;
    }
    if (excludedIdSet.has(row.id) || (byId.has(row.id) && JSON.stringify(byId.get(row.id)) !== JSON.stringify(row))) {
      throw new Error('同一行标识对应不同输入');
    }
    byId.set(row.id, row);
  }
  let deduped = [...byId.values()];
  const excludedIds = [...excludedIdSet];
  const reuseScheduledBuild = ['contactIdentities', 'interactions', 'evidences'].includes(key);
  const trackCapture = !preview && !bypassBoundaryFilter && reuseScheduledBuild && capture !== undefined;
  const refNowMs = trackCapture && Number.isFinite(clockMs(capture?.collectedAt))
    ? clockMs(capture.collectedAt)
    : Date.now();

  if (!deduped.length) {
    const existingCsvPath = join(inputDir, spec.file);
    if (!preview && existsSync(existingCsvPath)) {
      let keepAliveCandidate = null;
      try {
        const diskCsv = await readFile(existingCsvPath, 'utf8');
        const diskRows = countPersonalCsvLogicalRows(diskCsv);
        if (diskRows >= Math.max(1, spec.minRows)) {
          const pipeline = await findPipeline(service, spec.pipelineName);
          if (validId(pipeline.id) && validId(pipeline.owner) && pipeline.ontology === 'PersonalLife' &&
              pipeline.targetDatasource === spec.datasource) {
            const buildsRes = await service('list_pipeline_builds', { pipelineId: pipeline.id, limit: 2 });
            const items = Array.isArray(buildsRes?.items) && buildsRes.items.length > 0 ? buildsRes.items : null;
            const latest = items ? items.find(b => b?.state === 'succeeded') : null;
            const latestFinishedMs = clockMs(latest?.finishedAt);
            if (latest && Number.isFinite(latestFinishedMs) && refNowMs - latestFinishedMs >= PERSONAL_FRESHNESS_KEEPALIVE_MS) {
              keepAliveCandidate = { diskCsv, diskRows, pipeline };
            }
          }
        }
      } catch {
        // Pre-commit readiness check only: if pipeline/builds listing is not configured, fall through to skipped_empty.
      }

      if (keepAliveCandidate) {
        const { diskCsv, diskRows, pipeline } = keepAliveCandidate;
        const diskDigest = createHash('sha256').update(diskCsv).digest('hex');
        const connection = {
          connectionName: spec.connectionName,
          ...(trackCapture ? { observedAt: new Date().toISOString() } : {}),
        };
        const snapshot = await service('capture_input_snapshot', connection);
        const matchesKeepAlive = validId(snapshot?.id) && sameScope(snapshot, pipeline) &&
          snapshot.connectionName === spec.connectionName &&
          snapshot.completeInput === true && snapshot.schema?.format === 'csv' &&
          snapshot.rowCount === diskRows && snapshot.snapshotDigest === diskDigest;
        if (!matchesKeepAlive) {
          throw new Error('缺少与保活 CSV 完全一致的输入快照');
        }
        const inputSnapshots = { [pipeline.definition?.primaryInput ?? spec.alias]: snapshot.id };
        const build = await service('run_pipeline', {
          pipelineId: pipeline.id,
          inputSnapshots,
          mode: 'full',
        });
        const sourceSnapshotId = checkBuild(build, snapshot, pipeline, false);
        if (build.quarantinedRows !== 0) {
          throw new Error('保活构建包含隔离行');
        }
        await waitApplied(service, build, spec.datasource, waitAppliedMs);
        await verifyProjection(service, build, { id: sourceSnapshotId, rowCount: snapshot.rowCount }, pipeline);
        return {
          pipeline: spec.pipelineName,
          buildId: build.id,
          snapshotId: snapshot.id,
          submitted: 0,
          inputRows: build.inputRows,
          emitted: build.emittedRows,
          merged: build.mergedRows,
          dropped: build.droppedRows,
          quarantined: build.quarantinedRows,
          txIds: build.indexTxIds,
          excludedByBoundary,
          excludedIds,
          quarantinedIds: [],
          keepAliveRefreshed: true,
          state: 'keepalive_refreshed',
        };
      }
    }
    return {
      pipeline: spec.pipelineName,
      submitted: 0,
      excludedByBoundary,
      excludedIds,
      state: 'skipped_empty',
      quarantinedIds: [],
    };
  }

  const pipeline = await findPipeline(service, spec.pipelineName);
  if (!validId(pipeline.id) || !validId(pipeline.owner) || pipeline.ontology !== 'PersonalLife' ||
      pipeline.targetDatasource !== spec.datasource) throw new Error('管道归属或目标不一致');

  let prior, reusedClockRows = 0;
  if (trackCapture) {
    if (!(clockMs(capture.collectedAt) <= Date.now())) throw new Error('本次采集时间无效');
    prior = await priorCapture(service, pipeline, spec, deduped, capture).catch(() => undefined);
    if (prior) {
      for (const row of deduped) {
        const old = prior.old.get(row.id);
        if (!sameObservation(key, row, old, capture.collectedAt, prior.observedAt)) continue;
        byId.set(row.id, old);
        reusedClockRows++;
      }
      // 整批相同则连同行序沿用。增删或业务变化时以当前输入为准。
      deduped = reusedClockRows === deduped.length && prior.old.size === deduped.length
        ? [...prior.old.values()] : [...byId.values()];
    }
  }
  const csv = personalRowsCsv(deduped);
  const digest = createHash('sha256').update(csv).digest('hex');
  const matches = snap => validId(snap?.id) && sameScope(snap, pipeline) &&
    snap.connectionName === spec.connectionName && snap.completeInput === true && snap.schema?.format === 'csv' &&
    snap.rowCount === deduped.length && snap.snapshotDigest === digest;
  const connection = { connectionName: spec.connectionName };
  let snapshot;
  if (preview) {
    // 共享 CSV 由定时任务读取，预览不能替换它或创建新的调度输入。
    const listed = await service('list_input_snapshots', connection);
    snapshot = listed?.items?.find(matches);
  } else {
    await mkdir(inputDir, { recursive: true, mode: 0o700 });
    await publishCsv(join(inputDir, spec.file), csv);
    if (trackCapture) connection.observedAt = new Date().toISOString();
    snapshot = await service('capture_input_snapshot', connection);
  }
  if (!matches(snapshot)) throw new Error('缺少与本批 CSV 完全一致的输入快照');
  if (trackCapture) {
    // observedAt 必须精确匹配。本次请求的数据库创建时刻可能只保留到秒。
    const created = clockMs(snapshot.createdAt);
    if (snapshot.duplicate !== false || snapshot.observedAt !== connection.observedAt ||
        !(created >= Date.parse(connection.observedAt) - 1000 && created <= Date.now() + 1000) ||
        (reusedClockRows && (snapshot.id === prior.snapshot.id || snapshot.connectionId !== prior.snapshot.connectionId ||
          snapshot.createdBy !== prior.snapshot.createdBy))) throw new Error('本次采集的独立快照回执不一致');
  }
  const inputSnapshots = { [pipeline.definition?.primaryInput ?? spec.alias]: snapshot.id };
  if (preview) {
    const result = await service('preview_pipeline', { pipelineId: pipeline.id, inputSnapshots, mode: 'full', sampleLimit: 3 });
    return {
      pipeline: spec.pipelineName,
      submitted: deduped.length,
      excludedByBoundary,
      excludedIds,
      snapshotRows: snapshot.rowCount,
      state: 'previewed',
      preview: result,
    };
  }
  const priorFinishedMs = prior ? clockMs(prior.build?.finishedAt) : NaN;
  const forceFreshKeepAlive = Boolean(
    prior && Number.isFinite(priorFinishedMs) && refNowMs - priorFinishedMs >= PERSONAL_FRESHNESS_KEEPALIVE_MS,
  );
  const effectiveReuseScheduledBuild = reuseScheduledBuild && !forceFreshKeepAlive;
  const build = await service('run_pipeline', {
    pipelineId: pipeline.id, inputSnapshots, mode: 'full', ...(effectiveReuseScheduledBuild ? { reuseScheduledBuild: true } : {}),
  });
  const sourceSnapshotId = checkBuild(build, snapshot, pipeline, effectiveReuseScheduledBuild);
  if (reusedClockRows && (build.release !== prior.build.release || build.startedBy !== prior.build.startedBy)) {
    throw new Error('沿用采集时间的构建版本或身份已变化');
  }
  const quarantinedIds = await quarantineIds(service, build, byId, spec.datasource);
  await waitApplied(service, build, spec.datasource, waitAppliedMs);
  await verifyProjection(service, build, { id: sourceSnapshotId, rowCount: snapshot.rowCount }, pipeline);
  return {
    pipeline: spec.pipelineName,
    buildId: build.id,
    snapshotId: snapshot.id,
    ...(trackCapture && {
      collectedAt: capture.collectedAt, snapshotObservedAt: snapshot.observedAt, snapshotCreatedAt: snapshot.createdAt,
      sourceSnapshotId, reusedClockRows, ...(reusedClockRows && { clockBuildId: prior.build.id }),
    }),
    submitted: deduped.length,
    inputRows: build.inputRows,
    emitted: build.emittedRows,
    merged: build.mergedRows,
    dropped: build.droppedRows,
    quarantined: build.quarantinedRows,
    txIds: build.indexTxIds,
    excludedByBoundary,
    excludedIds,
    quarantinedIds,
    state: 'applied',
  };
}
