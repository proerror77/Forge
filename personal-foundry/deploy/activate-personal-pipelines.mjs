#!/usr/bin/env node
/**
 * PersonalLife Foundry D1 pipeline registration (added 2026-12-04, Claude Code).
 *
 * Idempotently registers the CSV data connections and immutable pipelines that feed the three personal
 * stream sources. The syncs write the CSV inputs and run the builds themselves (see
 * sync/personal-pipeline-ingest.mjs), so the later relationship Actions always see the ingested objects.
 *
 *   personal-contact-identities-pipeline@1.0.0    contact_identities.csv    -> ContactIdentityStreamSource
 *   personal-interactions-pipeline@1.0.0          interactions.csv          -> InteractionStreamSource
 *   personal-evidence-pipeline@1.0.0              evidence.csv              -> EvidenceStreamSource
 *   personal-subs-billing-evidence-pipeline@1.0.0 subs_billing_evidence.csv -> EvidenceStreamSource
 *
 * Every row carries id, dedupeKey and updatedAt columns plus the full typed row as JSON (row_json).
 * Steps: normalize keys -> deduplicate by id (latest updatedAt wins) -> ParsePersonalPipelineRow.
 * Data Expectations quarantine bad rows; a build aborts when half or more of its rows fail.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PERSONAL_STREAM_PIPELINES, personalRowsCsv } from './sync/personal-pipeline-ingest.mjs';

const HOME = process.env.MDN_PERSONAL_HOME || join(homedir(), '.mdn-personal');
const GATEWAY_URL = (process.env.PERSONAL_GATEWAY_URL || 'http://127.0.0.1:4781').replace(/\/+$/, '');
const TOKEN = JSON.parse(readFileSync(join(HOME, 'tokens.json'), 'utf8')).tokens?.operator?.token;
if (typeof TOKEN !== 'string' || TOKEN.length < 16) throw new Error('PersonalLife operator token is missing');
const INPUT_DIR = join(HOME, 'pipeline-inputs');

async function svc(name, body = {}) {
  const res = await fetch(`${GATEWAY_URL}/ontology/services/${name}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (!res.ok) throw new Error(`Service ${name} HTTP ${res.status}: ${JSON.stringify(data).slice(0, 400)}`);
  return data;
}

const ontology = JSON.parse(readFileSync(join(HOME, 'installation', 'ontology.json'), 'utf8')).document;
const enumOf = (type, property) => ontology.objectTypes.find(o => o.apiName === type)?.properties?.[property]?.schema?.enum;

function pipelineSpec(spec) {
  const source = ontology.dataSources.find(s => s.apiName === spec.datasource);
  if (!source) throw new Error(`Data source ${spec.datasource} is not in the installed ontology`);
  const outputFields = Object.values(source.properties);
  const expectations = [
    { name: `${spec.prefix}_pk_unique`, kind: 'primary_key', field: 'id', onFailure: 'quarantine_row' },
    ...['title', 'dedupeKey', ...spec.requiredText].map(field => ({
      name: `${spec.prefix}_${field}_required`, kind: 'not_null', field, onFailure: 'quarantine_row',
    })),
    ...spec.enums.map(field => ({
      name: `${spec.prefix}_${field}_valid`, kind: 'enum_in', field, values: enumOf(source.objectType, field), onFailure: 'quarantine_row',
    })),
    { name: `${spec.prefix}_batch_health`, kind: 'row_count_bounds', minRows: 1, maxQuarantineRatio: 0.5, onFailure: 'abort_build' },
  ];
  for (const e of expectations) if (e.kind === 'enum_in' && !e.values?.length) throw new Error(`No enum for ${source.objectType}.${e.field}`);
  return {
    name: spec.pipelineName,
    version: '1.0.0',
    targetDatasource: spec.datasource,
    definition: {
      fullSyncBehavior: 'upsert',
      primaryInput: spec.alias,
      inputs: [{ alias: spec.alias, connectionName: spec.connectionName }],
      steps: [
        { id: 'norm_keys', kind: 'normalize', rules: [{ field: 'id', trim: true, unicodeNfc: true }, { field: 'dedupeKey', trim: true, unicodeNfc: true }] },
        { id: 'dedup_id', kind: 'deduplicate', keys: ['id'], orderBy: { field: 'updatedAt', direction: 'desc' }, onDuplicate: 'merge_into_winner', reason: `duplicate_${spec.prefix}_id` },
        { id: 'parse_row', kind: 'wasm_row_transform', functionName: 'ParsePersonalPipelineRow', outputFields },
      ],
      expectations,
    },
  };
}

const report = { connections: [], pipelines: [] };
const existingConnections = (await svc('list_data_connections')).items ?? [];
const existingPipelines = (await svc('list_pipelines')).items ?? [];
mkdirSync(INPUT_DIR, { recursive: true, mode: 0o700 });
for (const spec of Object.values(PERSONAL_STREAM_PIPELINES)) {
  // A connection must point at an existing file; a header-only CSV stands in until the first sync writes rows.
  const inputFile = join(INPUT_DIR, spec.file);
  if (!existsSync(inputFile)) writeFileSync(inputFile, personalRowsCsv([]), { mode: 0o600 });
  const connection =existingConnections.find(c => c.name === spec.connectionName) ?? await svc('register_data_connection', {
    name: spec.connectionName,
    kind: 'file_csv',
    datasource: spec.datasource,
    config: { path: join(INPUT_DIR, spec.file), delimiter: ',', hasHeader: true, encoding: 'utf8' },
    syncMode: 'snapshot',
  });
  report.connections.push({ name: connection.name, id: connection.id, datasource: spec.datasource });
  const body = pipelineSpec(spec);
  const pipeline = existingPipelines.find(p => p.name === body.name && p.version === body.version) ?? await svc('register_pipeline', body);
  report.pipelines.push({ name: pipeline.name, version: pipeline.version, id: pipeline.id, targetDatasource: pipeline.targetDatasource });
}
console.log(JSON.stringify(report, null, 2));
