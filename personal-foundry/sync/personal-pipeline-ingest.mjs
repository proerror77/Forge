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
import { mkdir, rename, writeFile } from 'node:fs/promises';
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

const pipelineCache = new Map();
export function clearPipelineCache() {
  pipelineCache.clear();
}
async function findPipeline(service, name) {
  if (pipelineCache.has(name)) return pipelineCache.get(name);
  const items = (await service('list_pipelines', {})).items ?? [];
  const versions = items.filter(p => p.name === name);
  if (!versions.length) throw new Error(`Pipeline ${name} is not registered; run runtime/activate-personal-pipelines.mjs`);
  const pipeline = [...versions].sort((a, b) => comparePipelineVersions(b.version, a.version))[0];
  pipelineCache.set(name, pipeline);
  return pipeline;
}

const quarantinedRowId = item => {
  const raw = item?.rawRow ?? item?.raw_row ?? item?.row ?? {};
  const id = typeof raw === 'string' ? JSON.parse(raw)?.id : raw?.id;
  return typeof id === 'string' && id.trim() ? id.trim() : null;
};

async function waitApplied(service, txIds, waitAppliedMs) {
  const deadline = Date.now() + waitAppliedMs;
  const pending = new Set(txIds);
  while (pending.size) {
    for (const id of [...pending]) {
      const status = await service('index_status', { id });
      if (status?.state === 'applied') pending.delete(id);
      else if (status?.state === 'failed') throw new Error(`Indexing transaction ${id} failed: ${status.error ?? 'unknown error'}`);
    }
    if (!pending.size) break;
    if (Date.now() > deadline) return 'pending_indexer';
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return 'applied';
}

/**
 * Writes the rows as the pipeline's CSV input, snapshots it, runs (or previews) the pipeline and waits
 * for indexing. `service(name, input)` calls a PersonalLife gateway service and throws on HTTP errors.
 */
export async function ingestViaPipeline(
  service,
  key,
  rows,
  { inputDir, waitAppliedMs = 30_000, preview = false, bypassBoundaryFilter = false, companyOrgNames = [] } = {},
) {
  const spec = PERSONAL_STREAM_PIPELINES[key];
  if (!spec) throw new Error(`Unknown personal stream pipeline: ${key}`);
  if (!inputDir) throw new Error('ingestViaPipeline needs inputDir');
  const byId = new Map();
  let excludedByBoundary = 0;
  const excludedIdSet = new Set();
  const applyBoundaryGuard = !bypassBoundaryFilter && (key === 'interactions' || key === 'evidences');
  for (const row of rows ?? []) {
    if (!row || typeof row.id !== 'string' || !row.id) continue;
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
      excludedByBoundary += 1;
      excludedIdSet.add(row.id);
      continue;
    }
    byId.set(row.id, row);
  }
  const deduped = [...byId.values()];
  const excludedIds = [...excludedIdSet].filter(id => !byId.has(id));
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

  await mkdir(inputDir, { recursive: true, mode: 0o700 });
  const path = join(inputDir, spec.file);
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, personalRowsCsv(deduped), { mode: 0o600 });
  await rename(temporary, path);

  const pipeline = await findPipeline(service, spec.pipelineName);
  const snapshot = await service('capture_input_snapshot', { connectionName: spec.connectionName });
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
  const build = await service('run_pipeline', { pipelineId: pipeline.id, inputSnapshots, mode: 'full' });
  const summary = {
    pipeline: spec.pipelineName,
    buildId: build.id,
    snapshotId: snapshot.id,
    submitted: deduped.length,
    inputRows: build.inputRows,
    emitted: build.emittedRows,
    merged: build.mergedRows,
    dropped: build.droppedRows,
    quarantined: build.quarantinedRows,
    txIds: build.indexTxIds ?? [],
  };
  if (build.state !== 'succeeded') {
    const failed = (build.expectationReport ?? []).filter(check => !check.passed).map(check => check.name);
    throw new Error(`Pipeline ${spec.pipelineName} build ${build.id} ${build.state}${failed.length ? `: ${failed.join(', ')}` : ''}`);
  }
  let quarantinedIds = [];
  if (Number(build.quarantinedRows) > 0) {
    const listed = await service('list_quarantined_rows', { buildId: build.id });
    quarantinedIds = (listed.items ?? []).map(quarantinedRowId).filter(Boolean);
  }
  const state = await waitApplied(service, summary.txIds, waitAppliedMs);
  return { ...summary, excludedByBoundary, excludedIds, quarantinedIds, state };
}
