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
import { mkdir, open, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { shouldExcludeFromPersonalLife } from './boundary-filter.mjs';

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
  { inputDir, waitAppliedMs = 30_000, preview = false, bypassBoundaryFilter = false, companyOrgNames = [] } = {},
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
  const deduped = [...byId.values()];
  const excludedIds = [...excludedIdSet];
  if (!deduped.length) {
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
    snapshot = await service('capture_input_snapshot', connection);
  }
  if (!matches(snapshot)) throw new Error('缺少与本批 CSV 完全一致的输入快照');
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
  const reuseScheduledBuild = ['contactIdentities', 'interactions', 'evidences'].includes(key);
  const build = await service('run_pipeline', {
    pipelineId: pipeline.id, inputSnapshots, mode: 'full', ...(reuseScheduledBuild ? { reuseScheduledBuild: true } : {}),
  });
  const sourceSnapshotId = checkBuild(build, snapshot, pipeline, reuseScheduledBuild);
  const quarantinedIds = await quarantineIds(service, build, byId, spec.datasource);
  await waitApplied(service, build, spec.datasource, waitAppliedMs);
  await verifyProjection(service, build, { id: sourceSnapshotId, rowCount: snapshot.rowCount }, pipeline);
  return {
    pipeline: spec.pipelineName,
    buildId: build.id,
    snapshotId: snapshot.id,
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
