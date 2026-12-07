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
    file: 'subs_billing_evidence.csv',
    alias: 'billing',
    prefix: 'billing_evidence',
    requiredText: ['excerpt', 'excerptHash'],
    enums: ['status'],
  },
});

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
async function findPipeline(service, name) {
  if (pipelineCache.has(name)) return pipelineCache.get(name);
  const items = (await service('list_pipelines', {})).items ?? [];
  const versions = items.filter(p => p.name === name);
  if (!versions.length) throw new Error(`Pipeline ${name} is not registered; run runtime/activate-personal-pipelines.mjs`);
  const byVersion = (a, b) => b.version.localeCompare(a.version, undefined, { numeric: true });
  const pipeline = versions.sort(byVersion)[0];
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
      continue;
    }
    byId.set(row.id, row);
  }
  const deduped = [...byId.values()];
  if (!deduped.length) {
    return {
      pipeline: spec.pipelineName,
      submitted: 0,
      excludedByBoundary,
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
    return { pipeline: spec.pipelineName, submitted: deduped.length, snapshotRows: snapshot.rowCount, state: 'previewed', preview: result };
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
  return { ...summary, excludedByBoundary, quarantinedIds, state };
}
