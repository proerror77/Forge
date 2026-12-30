#!/usr/bin/env node
/**
 * MDNCompany v0.6.0 Native Foundry D1 Pipeline Activation & Registration
 *
 * Idempotently provisions and executes the core Foundry D1 Pipelines:
 *   1. crm-organizations-pipeline@1.0.0   (crm-org-csv            -> CrmOrganizationSource -> Organization)
 *   2. crm-persons-pipeline@1.0.0         (crm-person-csv         -> CrmPersonSource       -> Person)
 *   3. comm-intake-pipeline@1.0.1         (comm-intake-csv        -> CommIntakeSource      -> CommunicationIntake, cloud 3-channel)
 *   4. comm-intake-wechat-pipeline@1.0.0  (comm-intake-wechat-csv -> CommIntakeSource      -> CommunicationIntake, wechat-only)
 *
 * Each pipeline exercises native Foundry D1 capabilities:
 *   - DataConnection (`file_csv`) + Schema Probing
 *   - Immutable SHA-256 `InputSnapshot` capture
 *   - Pipeline Builder steps: `normalize` + `deduplicate` + `wasm_row_transform` (`NormalizePipelineRow`)
 *   - Native `EntityResolution` (`entity_bindings` lookup on Org & Person)
 *   - `Data Expectations` (`primary_key`, `not_null`, `enum_in`, `range`, `row_count_bounds`)
 *   - Row conservation (`inputRows === emitted + merged + dropped + quarantined`)
 *   - Quarantine + `Indexing` (`user_wins`) + `Lineage` (`lineage_edges`)
 *   - Native Foundry `PipelineSyncScheduler` inside `worker` (`pipeline_sync_schedules`)
 */
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export const COMM_INTAKE_SEED_HEADERS = Object.freeze([
  'id', 'name', 'channel', 'triageState', 'relationshipClass',
  'sellerSide', 'actionableSales', 'confidence', 'projectKey',
  'peerLabel', 'peerFingerprint', 'topicSummary', 'classifierMode',
  'dataScope', 'proposedNextAction', 'targetOpportunityRevision', 'triageReason',
  'direction', 'threadRef', 'lastOutboundAt', 'lastInboundAt',
  'replyState', 'collateralIntent',
  'ownerPersonId', 'matchedOrganizationId', 'matchedOpportunityId',
  'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState',
]);

function fsyncParentDirBestEffort(dirPath) {
  let fd;
  try {
    fd = openSync(dirPath, 'r');
    fsyncSync(fd);
  } catch {
    // Best-effort directory entry durability.
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
}

/**
 * Atomically seeds a header-only CSV file ONLY when `csvPath` does not yet exist.
 * Uses a private temp file + hard `linkSync` so concurrent readers never observe
 * partial bytes AND an existing CSV is strictly NEVER overwritten (kernel EEXIST).
 */
export function seedHeaderOnlyCsvIfMissing(csvPath, headers = COMM_INTAKE_SEED_HEADERS) {
  if (existsSync(csvPath)) {
    return { seeded: false, path: csvPath };
  }
  const parentDir = dirname(csvPath);
  mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  if (existsSync(csvPath)) {
    return { seeded: false, path: csvPath };
  }
  const tmpPath = join(parentDir, `.seed-${process.pid}-${randomUUID()}.tmp`);
  try {
    writeFileSync(tmpPath, `${headers.join(',')}\n`, {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
      flush: true,
    });
    try {
      linkSync(tmpPath, csvPath);
      fsyncParentDirBestEffort(parentDir);
      return { seeded: true, path: csvPath };
    } catch (err) {
      if (err?.code === 'EEXIST') {
        return { seeded: false, path: csvPath };
      }
      throw err;
    }
  } finally {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup failure
    }
  }
}

function loadOperatorToken(homeDir, explicitToken) {
  const direct = (explicitToken || process.env.FOUNDRY_DEV_TOKEN || process.env.EIGOS_DEV_TOKEN || '').trim();
  if (direct) return direct;
  const raw = readFileSync(join(homeDir, 'env'), 'utf8');
  const m = raw.match(/^(?:FOUNDRY_DEV_TOKEN|EIGOS_DEV_TOKEN)=(.+)$/m);
  if (!m) throw new Error('FOUNDRY_DEV_TOKEN not found in env');
  return m[1].trim();
}

function createServiceClient({ gatewayUrl, token, fetcher = fetch }) {
  const baseUrl = gatewayUrl.replace(/\/+$/, '');
  return async function svc(name, body = {}) {
    const res = await fetcher(`${baseUrl}/ontology/services/${name}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
    if (!res.ok) {
      const err = new Error(`Service ${name} HTTP ${res.status}: ${JSON.stringify(data)}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  };
}

function buildConnections(inputDir) {
  return [
    {
      name: 'crm-org-csv',
      kind: 'file_csv',
      datasource: 'CrmOrganizationSource',
      config: { path: join(inputDir, 'crm_organizations.csv'), delimiter: ',', hasHeader: true, encoding: 'utf8' },
      syncMode: 'snapshot',
    },
    {
      name: 'crm-person-csv',
      kind: 'file_csv',
      datasource: 'CrmPersonSource',
      config: { path: join(inputDir, 'crm_persons.csv'), delimiter: ',', hasHeader: true, encoding: 'utf8' },
      syncMode: 'snapshot',
    },
    {
      name: 'comm-intake-csv',
      kind: 'file_csv',
      datasource: 'CommIntakeSource',
      config: { path: join(inputDir, 'comm_intake.csv'), delimiter: ',', hasHeader: true, encoding: 'utf8' },
      syncMode: 'snapshot',
    },
    {
      name: 'comm-intake-wechat-csv',
      kind: 'file_csv',
      datasource: 'CommIntakeSource',
      config: { path: join(inputDir, 'comm_intake_wechat.csv'), delimiter: ',', hasHeader: true, encoding: 'utf8' },
      syncMode: 'snapshot',
    },
    {
      name: 'schedule-events-csv',
      kind: 'file_csv',
      datasource: 'ScheduleEventSource',
      config: { path: join(inputDir, 'schedule_events.csv'), delimiter: ',', hasHeader: true, encoding: 'utf8' },
      syncMode: 'snapshot',
    },
    {
      name: 'meeting-minutes-csv',
      kind: 'file_csv',
      datasource: 'MeetingMinutesSource',
      config: { path: join(inputDir, 'meeting_minutes.csv'), delimiter: ',', hasHeader: true, encoding: 'utf8' },
      syncMode: 'snapshot',
    },
    {
      name: 'sales-assets-csv',
      kind: 'file_csv',
      datasource: 'SalesAssetSource',
      config: { path: join(inputDir, 'sales_assets.csv'), delimiter: ',', hasHeader: true, encoding: 'utf8' },
      syncMode: 'snapshot',
    },
  ];
}

const PIPELINES = [
  {
    name: 'crm-organizations-pipeline',
    version: '1.0.0',
    targetDatasource: 'CrmOrganizationSource',
    scheduleIntervalSeconds: 3600,
    definition: {
      fullSyncBehavior: 'upsert',
      primaryInput: 'orgs',
      inputs: [{ alias: 'orgs', connectionName: 'crm-org-csv' }],
      steps: [
        {
          id: 'norm_keys',
          kind: 'normalize',
          rules: [
            { field: 'id', trim: true, unicodeNfc: true },
            { field: 'externalId', trim: true, unicodeNfc: true },
            { field: 'name', trim: true, unicodeNfc: true },
            { field: 'orgRole', trim: true, lowercase: true },
          ],
        },
        {
          id: 'dedup_org_id',
          kind: 'deduplicate',
          keys: ['id'],
          orderBy: { field: 'occurredAt', direction: 'desc' },
          onDuplicate: 'merge_into_winner',
          reason: 'duplicate_organization_id',
        },
        {
          id: 'clean_typed_fields',
          kind: 'wasm_row_transform',
          functionName: 'NormalizePipelineRow',
          outputFields: [
            'id', 'name', 'orgRole', 'aliases', 'partnerType',
            'customerStatus', 'partnerStatus', 'industry', 'sourceChannel',
            'customerType', 'cooperationMode', 'notes',
            'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt',
          ],
        },
      ],
      entityResolution: {
        externalIdField: 'externalId',
        primaryKeyField: 'id',
      },
      expectations: [
        { name: 'org_pk_unique', kind: 'primary_key', field: 'id', onFailure: 'quarantine_row' },
        { name: 'org_name_required', kind: 'not_null', field: 'name', onFailure: 'quarantine_row' },
        {
          name: 'org_role_valid',
          kind: 'enum_in',
          field: 'orgRole',
          values: ['client', 'partner', 'vendor', 'internal', 'prospect', 'mixed'],
          onFailure: 'quarantine_row',
        },
        { name: 'org_non_empty_batch', kind: 'row_count_bounds', minRows: 1, maxQuarantineRatio: 0.2, onFailure: 'abort_build' },
      ],
    },
  },
  {
    name: 'crm-persons-pipeline',
    version: '1.0.0',
    targetDatasource: 'CrmPersonSource',
    scheduleIntervalSeconds: 3600,
    definition: {
      fullSyncBehavior: 'upsert',
      primaryInput: 'persons',
      inputs: [{ alias: 'persons', connectionName: 'crm-person-csv' }],
      steps: [
        {
          id: 'norm_keys',
          kind: 'normalize',
          rules: [
            { field: 'id', trim: true, unicodeNfc: true },
            { field: 'externalId', trim: true, unicodeNfc: true },
            { field: 'name', trim: true, unicodeNfc: true },
          ],
        },
        {
          id: 'dedup_person_id',
          kind: 'deduplicate',
          keys: ['id'],
          orderBy: { field: 'occurredAt', direction: 'desc' },
          onDuplicate: 'merge_into_winner',
          reason: 'duplicate_person_id',
        },
        {
          id: 'clean_typed_fields',
          kind: 'wasm_row_transform',
          functionName: 'NormalizePipelineRow',
          outputFields: [
            'id', 'name', 'roleTitle', 'contactValidity', 'channelRef',
            'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt',
          ],
        },
      ],
      entityResolution: {
        externalIdField: 'externalId',
        primaryKeyField: 'id',
      },
      expectations: [
        { name: 'person_pk_unique', kind: 'primary_key', field: 'id', onFailure: 'quarantine_row' },
        { name: 'person_name_required', kind: 'not_null', field: 'name', onFailure: 'quarantine_row' },
        { name: 'person_non_empty_batch', kind: 'row_count_bounds', minRows: 1, maxQuarantineRatio: 0.2, onFailure: 'abort_build' },
      ],
    },
  },
  {
    name: 'comm-intake-pipeline',
    version: '1.0.1',
    targetDatasource: 'CommIntakeSource',
    scheduleIntervalSeconds: 600, // Every 10 min natively inside Foundry worker!
    definition: {
      fullSyncBehavior: 'upsert',
      primaryInput: 'comm',
      inputs: [{ alias: 'comm', connectionName: 'comm-intake-csv' }],
      steps: [
        {
          id: 'norm_scalars',
          kind: 'normalize',
          rules: [
            { field: 'id', trim: true, unicodeNfc: true },
            { field: 'channel', trim: true, lowercase: true },
            { field: 'triageState', trim: true, lowercase: true },
            { field: 'relationshipClass', trim: true, lowercase: true },
            { field: 'sellerSide', parseBoolean: true },
            { field: 'actionableSales', parseBoolean: true },
            { field: 'confidence', parseNumber: true },
          ],
        },
        {
          id: 'dedup_intake_id',
          kind: 'deduplicate',
          keys: ['id'],
          orderBy: { field: 'occurredAt', direction: 'desc' },
          onDuplicate: 'merge_into_winner',
          reason: 'duplicate_comm_intake_id',
        },
        {
          id: 'clean_typed_fields',
          kind: 'wasm_row_transform',
          functionName: 'NormalizePipelineRow',
          outputFields: [
            'id', 'name', 'channel', 'triageState', 'relationshipClass',
            'sellerSide', 'actionableSales', 'confidence', 'projectKey',
            'peerLabel', 'peerFingerprint', 'topicSummary', 'classifierMode',
            'dataScope', 'proposedNextAction', 'targetOpportunityRevision', 'triageReason',
            'direction', 'threadRef', 'lastOutboundAt', 'lastInboundAt',
            'replyState', 'collateralIntent',
            'ownerPersonId', 'matchedOrganizationId', 'matchedOpportunityId',
            'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState',
          ],
        },
      ],
      expectations: [
        { name: 'intake_pk_unique', kind: 'primary_key', field: 'id', onFailure: 'quarantine_row' },
        { name: 'intake_name_required', kind: 'not_null', field: 'name', onFailure: 'quarantine_row' },
        {
          name: 'intake_channel_valid',
          kind: 'enum_in',
          field: 'channel',
          values: ['feishu_im', 'feishu_mail', 'gmail'],
          onFailure: 'quarantine_row',
        },
        {
          name: 'intake_triage_state_valid',
          kind: 'enum_in',
          field: 'triageState',
          values: ['ingested', 'signal_submitted', 'decision_escalated', 'archived_noise'],
          onFailure: 'quarantine_row',
        },
        { name: 'intake_confidence_range', kind: 'range', field: 'confidence', min: 0, max: 100, onFailure: 'quarantine_row' },
        { name: 'intake_quarantine_guard', kind: 'row_count_bounds', minRows: 0, maxQuarantineRatio: 0.25, onFailure: 'abort_build' },
      ],
    },
  },
  {
    name: 'comm-intake-wechat-pipeline',
    version: '1.0.0',
    targetDatasource: 'CommIntakeSource',
    scheduleIntervalSeconds: 600,
    definition: {
      fullSyncBehavior: 'upsert',
      primaryInput: 'comm_wechat',
      inputs: [{ alias: 'comm_wechat', connectionName: 'comm-intake-wechat-csv' }],
      steps: [
        {
          id: 'norm_scalars',
          kind: 'normalize',
          rules: [
            { field: 'id', trim: true, unicodeNfc: true },
            { field: 'channel', trim: true, lowercase: true },
            { field: 'triageState', trim: true, lowercase: true },
            { field: 'relationshipClass', trim: true, lowercase: true },
            { field: 'sellerSide', parseBoolean: true },
            { field: 'actionableSales', parseBoolean: true },
            { field: 'confidence', parseNumber: true },
          ],
        },
        {
          id: 'dedup_intake_id',
          kind: 'deduplicate',
          keys: ['id'],
          orderBy: { field: 'occurredAt', direction: 'desc' },
          onDuplicate: 'merge_into_winner',
          reason: 'duplicate_comm_intake_id',
        },
        {
          id: 'clean_typed_fields',
          kind: 'wasm_row_transform',
          functionName: 'NormalizePipelineRow',
          outputFields: [
            'id', 'name', 'channel', 'triageState', 'relationshipClass',
            'sellerSide', 'actionableSales', 'confidence', 'projectKey',
            'peerLabel', 'peerFingerprint', 'topicSummary', 'classifierMode',
            'dataScope', 'proposedNextAction', 'targetOpportunityRevision', 'triageReason',
            'direction', 'threadRef', 'lastOutboundAt', 'lastInboundAt',
            'replyState', 'collateralIntent',
            'ownerPersonId', 'matchedOrganizationId', 'matchedOpportunityId',
            'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState',
          ],
        },
      ],
      expectations: [
        { name: 'intake_pk_unique', kind: 'primary_key', field: 'id', onFailure: 'quarantine_row' },
        { name: 'intake_name_required', kind: 'not_null', field: 'name', onFailure: 'quarantine_row' },
        {
          name: 'intake_channel_valid',
          kind: 'enum_in',
          field: 'channel',
          values: ['wechat'],
          onFailure: 'quarantine_row',
        },
        {
          name: 'intake_triage_state_valid',
          kind: 'enum_in',
          field: 'triageState',
          values: ['ingested', 'signal_submitted', 'decision_escalated', 'archived_noise'],
          onFailure: 'quarantine_row',
        },
        { name: 'intake_confidence_range', kind: 'range', field: 'confidence', min: 0, max: 100, onFailure: 'quarantine_row' },
        { name: 'intake_quarantine_guard', kind: 'row_count_bounds', minRows: 0, maxQuarantineRatio: 0.25, onFailure: 'abort_build' },
      ],
    },
  },
  {
    name: 'schedule-events-pipeline',
    version: '1.0.1',
    targetDatasource: 'ScheduleEventSource',
    scheduleIntervalSeconds: 3600,
    definition: {
      fullSyncBehavior: 'upsert',
      primaryInput: 'schedules',
      inputs: [{ alias: 'schedules', connectionName: 'schedule-events-csv' }],
      steps: [
        {
          id: 'norm_schedule_keys',
          kind: 'normalize',
          rules: [
            { field: 'id', trim: true, unicodeNfc: true },
            { field: 'eventKind', trim: true, lowercase: true },
            { field: 'status', trim: true, lowercase: true },
            { field: 'sourceChannel', trim: true, lowercase: true },
            { field: 'calendarSyncState', trim: true, lowercase: true },
          ],
        },
        {
          id: 'dedup_schedule_id',
          kind: 'deduplicate',
          keys: ['id'],
          orderBy: { field: 'occurredAt', direction: 'desc' },
          onDuplicate: 'merge_into_winner',
          reason: 'duplicate_schedule_id',
        },
        {
          id: 'clean_schedule_fields',
          kind: 'wasm_row_transform',
          functionName: 'NormalizePipelineRow',
          outputFields: [
            'id', 'name', 'eventKind', 'status', 'startAt', 'endAt',
            'location', 'agendaSummary', 'sourceChannel',
            'externalCalendarProvider', 'externalCalendarId', 'externalCalendarEventId', 'calendarSyncState',
            'dataScope', 'dedupeKey',
            'ownerPersonId', 'matchedOrganizationId', 'matchedOpportunityId', 'relationshipReview',
            'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState',
          ],
        },
      ],
      expectations: [
        { name: 'sched_pk_unique', kind: 'primary_key', field: 'id', onFailure: 'quarantine_row' },
        { name: 'sched_name_required', kind: 'not_null', field: 'name', onFailure: 'quarantine_row' },
        {
          name: 'sched_status_valid',
          kind: 'enum_in',
          field: 'status',
          values: ['tentative', 'confirmed', 'synced', 'completed', 'cancelled'],
          onFailure: 'quarantine_row',
        },
        { name: 'sched_quarantine_guard', kind: 'row_count_bounds', minRows: 0, maxQuarantineRatio: 0.25, onFailure: 'abort_build' },
      ],
    },
  },
  {
    name: 'meeting-minutes-pipeline',
    version: '1.0.1',
    targetDatasource: 'MeetingMinutesSource',
    scheduleIntervalSeconds: 3600,
    definition: {
      fullSyncBehavior: 'upsert',
      primaryInput: 'minutes',
      inputs: [{ alias: 'minutes', connectionName: 'meeting-minutes-csv' }],
      steps: [
        {
          id: 'norm_minutes_keys',
          kind: 'normalize',
          rules: [
            { field: 'id', trim: true, unicodeNfc: true },
            { field: 'kind', trim: true, lowercase: true },
          ],
        },
        {
          id: 'dedup_minutes_id',
          kind: 'deduplicate',
          keys: ['id'],
          orderBy: { field: 'occurredAt', direction: 'desc' },
          onDuplicate: 'merge_into_winner',
          reason: 'duplicate_minutes_evidence_id',
        },
        {
          id: 'clean_minutes_fields',
          kind: 'wasm_row_transform',
          functionName: 'NormalizePipelineRow',
          outputFields: [
            'id', 'name', 'kind', 'meetingFollowThroughStatus',
            'sourceRef', 'sourceVersion', 'occurredAt', 'recordedAt',
            'sourceSystem', 'sourceId', 'confirmationState', 'notes',
            'matchedOrganizationId', 'matchedOpportunityId', 'relationshipReview',
          ],
        },
      ],
      expectations: [
        { name: 'minutes_pk_unique', kind: 'primary_key', field: 'id', onFailure: 'quarantine_row' },
        { name: 'minutes_name_required', kind: 'not_null', field: 'name', onFailure: 'quarantine_row' },
        {
          name: 'minutes_kind_valid',
          kind: 'enum_in',
          field: 'kind',
          values: ['meeting_minutes', 'outreach_activity'],
          onFailure: 'quarantine_row',
        },
        { name: 'minutes_quarantine_guard', kind: 'row_count_bounds', minRows: 0, maxQuarantineRatio: 0.25, onFailure: 'abort_build' },
      ],
    },
  },
  {
    name: 'sales-assets-pipeline',
    version: '1.0.0',
    targetDatasource: 'SalesAssetSource',
    scheduleIntervalSeconds: 10800,
    definition: {
      fullSyncBehavior: 'upsert',
      primaryInput: 'assets',
      inputs: [{ alias: 'assets', connectionName: 'sales-assets-csv' }],
      steps: [
        {
          id: 'norm_asset_keys',
          kind: 'normalize',
          rules: [
            { field: 'id', trim: true, unicodeNfc: true },
            { field: 'assetKind', trim: true, lowercase: true },
            { field: 'reuseScope', trim: true, lowercase: true },
            { field: 'status', trim: true, lowercase: true },
          ],
        },
        {
          id: 'dedup_asset_id',
          kind: 'deduplicate',
          keys: ['id'],
          orderBy: { field: 'occurredAt', direction: 'desc' },
          onDuplicate: 'merge_into_winner',
          reason: 'duplicate_sales_asset_id',
        },
        {
          id: 'clean_asset_fields',
          kind: 'wasm_row_transform',
          functionName: 'NormalizePipelineRow',
          outputFields: [
            'id', 'name', 'assetKind', 'version', 'reuseScope', 'status',
            'canonicalRef', 'description',
            'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState',
          ],
        },
      ],
      expectations: [
        { name: 'asset_pk_unique', kind: 'primary_key', field: 'id', onFailure: 'quarantine_row' },
        { name: 'asset_name_required', kind: 'not_null', field: 'name', onFailure: 'quarantine_row' },
        {
          name: 'asset_kind_valid',
          kind: 'enum_in',
          field: 'assetKind',
          values: ['sales_collateral', 'pitch_deck_template'],
          onFailure: 'quarantine_row',
        },
        { name: 'asset_non_empty_batch', kind: 'row_count_bounds', minRows: 1, maxQuarantineRatio: 0.2, onFailure: 'abort_build' },
      ],
    },
  },
];

const calendarTargets = new Set(['ScheduleEventSource', 'MeetingMinutesSource']);
const commIntakePipelineNames = new Set(['comm-intake-pipeline', 'comm-intake-wechat-pipeline']);
const commIntakeConnectionNames = new Set(['comm-intake-csv', 'comm-intake-wechat-csv']);

async function ensureConnection(svc, spec) {
  const existing = (await svc('list_data_connections')).items || [];
  const found = existing.find((c) => c.name === spec.name);
  if (found) return { status: 'existing', connection: found };
  const created = await svc('register_data_connection', spec);
  return { status: 'registered', connection: created };
}

async function ensurePipeline(svc, spec) {
  const existing = (await svc('list_pipelines')).items || [];
  const found = existing.find((p) => p.name === spec.name && p.version === spec.version);
  if (found) return { status: 'existing', pipeline: found };
  const created = await svc('register_pipeline', spec);
  return { status: 'registered', pipeline: created };
}

async function confirmPipelineIndex(svc, build, label = '管道') {
  const conservationOk =
    Number.isSafeInteger(build?.inputRows) &&
    build.inputRows ===
      (build.emittedRows ?? 0) + (build.mergedRows ?? 0) + (build.droppedRows ?? 0) + (build.quarantinedRows ?? 0);
  const expectationsPassed = (build?.expectationReport || []).every(e => Boolean(e?.passed));
  if (build?.state !== 'succeeded' || build.quarantinedRows || !conservationOk || !expectationsPassed) {
    throw new Error(
      `${label} ${build?.id} 状态 ${build?.state}，隔离行 ${build?.quarantinedRows}，守恒=${conservationOk}，校验=${expectationsPassed}，保留旧调度：${build?.error ?? JSON.stringify(build?.expectationReport)}`,
    );
  }
  for (const id of build.indexTxIds ?? []) {
    for (const deadline = Date.now() + 60_000; ; await delay(250)) {
      const receipt = await svc('index_status', { id });
      if (receipt.state === 'applied') break;
      if (['failed', 'canceled'].includes(receipt.state) || Date.now() >= deadline) {
        throw new Error(`${label}摄入 ${id} 状态为 ${receipt.state}，保留旧调度`);
      }
    }
  }
}

async function migratePipelineHealthChecks(svc, oldPipelineId, newPipelineId) {
  const migrated = [];
  let cursor;
  for (let page = 0; page < 20; page += 1) {
    let listRes;
    try {
      listRes = await svc('list_data_health_checks', { limit: 100, ...(cursor ? { cursor } : {}) });
    } catch (err) {
      if (err?.status === 404) return migrated;
      throw err;
    }
    const items = Array.isArray(listRes?.items) ? listRes.items : [];
    for (const check of items) {
      if (check?.target?.kind === 'pipeline' && check.target.pipelineId === oldPipelineId) {
        await svc('register_data_health_check', {
          name: check.name,
          ...(typeof check.description === 'string' && check.description ? { description: check.description } : {}),
          kind: check.kind,
          target: { ...check.target, pipelineId: newPipelineId },
          config: check.config,
          ...(Number.isInteger(check.cooldownSeconds) ? { cooldownSeconds: check.cooldownSeconds } : {}),
          ...(Number.isInteger(check.evalIntervalSeconds) ? { evalIntervalSeconds: check.evalIntervalSeconds } : {}),
          enabled: Boolean(check.enabled),
          egressTarget: check.egressTarget ?? null,
        });
        migrated.push(check.name);
      }
    }
    if (!listRes?.cursor) break;
    cursor = listRes.cursor;
  }
  return migrated;
}

async function retirePreviousPipelineSchedule(svc, pipeline) {
  const { items: definitions } = await svc('list_pipelines');
  const previous = (definitions || []).find(item => item.name === pipeline.name && item.version === '1.0.0');
  if (!previous) return null;
  // Migrate any DataHealth checks pointing to 1.0.0 BEFORE pausing 1.0.0's schedule,
  // preventing triggerSchedulePausedHealthChecks from firing a false SCHEDULE_PAUSED alert.
  const migratedHealthChecks = await migratePipelineHealthChecks(svc, previous.id, pipeline.id);
  const { items: scheduled } = await svc('list_pipeline_sync_schedules');
  const old = (scheduled || []).find(item => item.pipelineId === previous.id && item.enabled);
  const schedule = old
    ? await svc('set_pipeline_sync_schedule_enabled', { pipelineId: previous.id, enabled: false })
    : null;
  if (!schedule && migratedHealthChecks.length === 0) return null;
  return { schedule, migratedHealthChecks };
}

export async function activateD1Pipelines({
  homeDir = process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company'),
  inputDir,
  gatewayUrl = process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780',
  token,
  argv = [],
  fetcher = fetch,
} = {}) {
  const effectiveInputDir = inputDir || join(homeDir, 'pipeline-inputs');
  const effectiveToken = loadOperatorToken(homeDir, token);
  const svc = createServiceClient({ gatewayUrl, token: effectiveToken, fetcher });

  const calendarOnly = argv.includes('--calendar-only');
  const commIntakeDecouple = argv.includes('--comm-intake-decouple');
  const wechatIntakeOnly = argv.includes('--wechat-intake-only');

  const allConnections = buildConnections(effectiveInputDir);
  const pipelines = calendarOnly
    ? PIPELINES.filter(item => calendarTargets.has(item.targetDatasource))
    : commIntakeDecouple
      ? PIPELINES.filter(item => commIntakePipelineNames.has(item.name))
      : wechatIntakeOnly
        ? PIPELINES.filter(item => item.name === 'comm-intake-wechat-pipeline')
        : PIPELINES;
  const connections = calendarOnly
    ? allConnections.filter(item => calendarTargets.has(item.datasource))
    : commIntakeDecouple
      ? allConnections.filter(item => commIntakeConnectionNames.has(item.name))
      : wechatIntakeOnly
        ? allConnections.filter(item => item.name === 'comm-intake-wechat-csv')
        : allConnections;

  const report = {
    seededInputs: [],
    connections: [],
    snapshots: {},
    pipelines: [],
    builds: [],
    schedules: [],
  };

  // Pre-seed header-only comm_intake.csv / comm_intake_wechat.csv ONLY if missing on disk
  // so fresh/cutover installations avoid the probe_data_connection vs unregistered-pipeline catch-22.
  for (const spec of connections) {
    if (commIntakeConnectionNames.has(spec.name)) {
      const seedOutcome = seedHeaderOnlyCsvIfMissing(spec.config.path, COMM_INTAKE_SEED_HEADERS);
      if (seedOutcome.seeded) {
        report.seededInputs.push(seedOutcome.path);
      }
    }
  }

  // Step 1: Register & probe selected Data Connections + capture immutable SHA-256 InputSnapshots
  for (const spec of connections) {
    const reg = await ensureConnection(svc, spec);
    const probe = await svc('probe_data_connection', { connectionName: spec.name });
    const snap = await svc('capture_input_snapshot', { connectionName: spec.name });
    report.connections.push({
      name: spec.name,
      status: reg.status,
      datasource: spec.datasource,
      probedColumns: probe.schema?.columns?.length ?? 0,
      probedRows: probe.rowCount,
    });
    report.snapshots[spec.name] = {
      id: snap.id,
      rowCount: snap.rowCount,
      sha256: (snap.contentSha256 ?? snap.snapshotDigest)?.slice(0, 16),
    };
  }

  // Step 2: Register immutable Pipelines, preview, run live builds, and confirm EVERY build + index apply
  // BEFORE enabling new sync schedules, migrating health checks, or retiring 1.0.0 schedules!
  const verifiedPipelineRuns = [];
  for (const pSpec of pipelines) {
    const { scheduleIntervalSeconds, ...registerBody } = pSpec;
    const reg = await ensurePipeline(svc, registerBody);
    const pipeline = reg.pipeline;
    const primaryAlias = pSpec.definition.primaryInput;
    const connName = pSpec.definition.inputs[0].connectionName;
    const snapId = report.snapshots[connName].id;

    const preview = await svc('preview_pipeline', {
      pipelineId: pipeline.id,
      inputSnapshots: { [primaryAlias]: snapId },
      mode: 'full',
      sampleLimit: 5,
    });

    const build = await svc('run_pipeline', {
      pipelineId: pipeline.id,
      inputSnapshots: { [primaryAlias]: snapId },
      mode: 'full',
    });

    await confirmPipelineIndex(
      svc,
      build,
      calendarTargets.has(pipeline.targetDatasource) ? '日历管道' : pipeline.name,
    );

    verifiedPipelineRuns.push({ pSpec, reg, pipeline, preview, build, scheduleIntervalSeconds });
  }

  // Step 3: Only after ALL builds and index transactions succeeded cleanly, enable schedules and retire 1.0.0 schedules
  for (const { reg, pipeline, preview, build, scheduleIntervalSeconds } of verifiedPipelineRuns) {
    const replacesV100Pipeline =
      (calendarTargets.has(pipeline.targetDatasource) || pipeline.name === 'comm-intake-pipeline') &&
      pipeline.version === '1.0.1';
    const schedule = await svc('configure_pipeline_sync_schedule', {
      pipelineId: pipeline.id,
      intervalSeconds: scheduleIntervalSeconds,
      mode: 'full',
      enabled: true,
      startImmediately: false,
      skipUnchanged: true,
    });

    const retired = replacesV100Pipeline ? await retirePreviousPipelineSchedule(svc, pipeline) : null;

    report.pipelines.push({
      name: pipeline.name,
      version: pipeline.version,
      id: pipeline.id,
      status: reg.status,
      targetDatasource: pipeline.targetDatasource,
    });
    report.builds.push({
      pipeline: pipeline.name,
      buildId: build.id,
      state: build.state,
      previewSampleCount: preview.samples?.length ?? preview.emittedSamples?.length ?? 0,
      inputRows: build.inputRows,
      emittedRows: build.emittedRows,
      mergedRows: build.mergedRows,
      droppedRows: build.droppedRows,
      quarantinedRows: build.quarantinedRows,
      conservationOk: build.inputRows === (build.emittedRows + build.mergedRows + build.droppedRows + build.quarantinedRows),
      indexTxIds: build.indexTxIds,
      expectationsPassed: (build.expectationReport || []).every((e) => e.passed),
    });
    report.schedules.push({
      pipeline: pipeline.name,
      scheduleId: schedule.id,
      intervalSeconds: schedule.intervalSeconds,
      mode: schedule.mode,
      enabled: schedule.enabled,
      nextRunAt: schedule.nextRunAt,
      ...(retired?.schedule && { replacedScheduleId: retired.schedule.id }),
      ...(retired?.migratedHealthChecks?.length && { migratedHealthChecks: retired.migratedHealthChecks }),
    });
  }

  return report;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const report = await activateD1Pipelines({ argv: process.argv.slice(2) });
  console.log(JSON.stringify(report, null, 2));
}
