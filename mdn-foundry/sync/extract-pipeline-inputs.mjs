#!/usr/bin/env node
/**
 * MDNCompany v0.6.0 Thin Read-Only Pipeline Input Extractor
 *
 * Strictly READ-ONLY toward MDNCompany Ontology:
 *   - NEVER invokes any Ontology Action (`IngestCommunicationIntake` is retired in v0.6.0).
 *   - Reads current canonical Organization / Person / CommunicationIntake snapshots via HTTP query.
 *   - Runs live 4-channel perception (WeChat / Feishu IM / Feishu Mail / Gmail) in strict `--dry-run`
 *     mode via `collectAndIngest({ mode: 'dry-run' })`, which also refreshes `unified-channel-cache.json`
 *     for PersonalLife without writing to Ontology.
 *   - Atomically writes 3 RFC-4180 UTF-8 CSV datasets into `~/.mdn-company/pipeline-inputs/`:
 *       1. crm_organizations.csv（只含 CRM 组织：org-acc_ / org-par_）
 *       2. crm_persons.csv（只含 CRM 联系人：person-con_）
 *       3. comm_intake.csv
 *     前两个文件经 D1 管道写回 CrmOrganizationSource / CrmPersonSource。字段权威上线后这两个数据源的字段取最新值，
 *     写回 MDN 登记的组织和人员会让抽取之后、管道运行之前的 MDN 修改被旧值盖掉，所以不导出它们。
 *
 * Foundry's native D1 Pipelines (`DataConnections` -> `InputSnapshots` -> `Pipelines` ->
 * `Data Expectations` -> `EntityResolution` -> `Indexing` -> `Lineage`) consume these files
 * on schedule inside `worker` (via `PipelineSyncScheduler`) or on demand.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { collectAndIngest } from './collect-comm-intake.mjs';

const HOME = process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
const OUTPUT_DIR = resolve(process.env.MDN_PIPELINE_INPUT_DIR || join(HOME, 'pipeline-inputs'));
const GATEWAY_URL = (process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780').replace(/\/+$/, '');

function loadOperatorToken() {
  const direct = (process.env.FOUNDRY_DEV_TOKEN || process.env.EIGOS_DEV_TOKEN || '').trim();
  if (direct) return direct;
  const envPath = join(HOME, 'env');
  const raw = readFileSync(envPath, 'utf8');
  const m = raw.match(/^(?:FOUNDRY_DEV_TOKEN|EIGOS_DEV_TOKEN)=(.+)$/m);
  if (!m) throw new Error(`FOUNDRY_DEV_TOKEN not found in ${envPath}`);
  return m[1].trim();
}

function salesKey(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function csvCell(val) {
  if (val === null || val === undefined) return '';
  const str = typeof val === 'string' ? val : String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function writeCsvAtomic(filePath, headers, rows) {
  const lines = [headers.join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => csvCell(row[h])).join(','));
  }
  const tmpPath = `${filePath}.tmp.${process.pid}`;
  writeFileSync(tmpPath, lines.join('\n') + '\n', 'utf8');
  renameSync(tmpPath, filePath);
}

async function queryAllObjects(token, type) {
  const items = [];
  let cursor;
  for (let page = 0; page < 50; page++) {
    const body = { query: { type, limit: 100, ...(cursor ? { cursor } : {}) } };
    const res = await fetch(`${GATEWAY_URL}/ontology/query`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`Query ${type} failed: HTTP ${res.status}`);
    }
    const data = await res.json();
    const batch = Array.isArray(data.items) ? data.items : [];
    items.push(...batch);
    const next = data.nextCursor ?? data.cursor;
    if (!next || next === cursor || batch.length === 0) break;
    cursor = next;
  }
  return items;
}

function parseArgs(argv) {
  let windowHours = 72;
  let crmOnly = false;
  let channels = ['wechat', 'feishu_im', 'feishu_mail', 'gmail'];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--window-hours') windowHours = Number(argv[++i] || 72);
    else if (a === '--crm-only') crmOnly = true;
    else if (a === '--channels') {
      channels = String(argv[++i] || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return { windowHours, crmOnly, channels };
}

/** CRM 对象的 ID 前缀，与 implementation.mjs 字段权威规则的来源对象判定一致（运行目录里的副本不能引入 implementation.mjs）。 */
export const CRM_ORGANIZATION_ID_PREFIXES = Object.freeze(['org-acc_', 'org-par_']);
export const CRM_PERSON_ID_PREFIXES = Object.freeze(['person-con_']);
const hasPrefix = (prefixes, id) => prefixes.some(prefix => id.startsWith(prefix));

const orgHeaders = [
  'externalId', 'id', 'name', 'orgRole', 'aliases', 'partnerType',
  'customerStatus', 'partnerStatus', 'industry', 'sourceChannel',
  'customerType', 'cooperationMode', 'notes',
  'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt',
];

/** crm_organizations.csv 的数据行：只含 CRM 组织。 */
export function crmOrganizationRows(orgs) {
  return orgs.map((obj) => {
    const p = obj.properties ?? {};
    const id = String(p.id || obj.ref?.id || '').trim();
    const sourceId = p.sourceId ? String(p.sourceId).trim() : '';
    const externalId = sourceId ? `crm:${sourceId}` : id;
    return {
      externalId,
      id,
      name: p.name ?? '',
      orgRole: p.orgRole ?? '',
      aliases: Array.isArray(p.aliases) && p.aliases.length > 0 ? JSON.stringify(p.aliases) : '',
      partnerType: p.partnerType ?? '',
      customerStatus: p.customerStatus ?? '',
      partnerStatus: p.partnerStatus ?? '',
      industry: p.industry ?? '',
      sourceChannel: p.sourceChannel ?? '',
      customerType: p.customerType ?? '',
      cooperationMode: p.cooperationMode ?? '',
      notes: p.notes ?? '',
      sourceSystem: p.sourceSystem ?? 'mdn_company_crm',
      sourceId: sourceId || id,
      sourceVersion: p.sourceVersion ?? `v060-${obj.revision ?? 1}`,
      occurredAt: p.occurredAt ?? p.updatedAt ?? p.recordedAt ?? new Date().toISOString(),
    };
  }).filter(row => hasPrefix(CRM_ORGANIZATION_ID_PREFIXES, row.id));
}

const personHeaders = [
  'externalId', 'id', 'name', 'roleTitle', 'contactValidity', 'channelRef',
  'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt',
];

/** crm_persons.csv 的数据行：只含 CRM 联系人。 */
export function crmPersonRows(persons) {
  return persons.map((obj) => {
    const p = obj.properties ?? {};
    const id = String(p.id || obj.ref?.id || '').trim();
    const sourceId = p.sourceId ? String(p.sourceId).trim() : '';
    const externalId = sourceId ? `crm:${sourceId}` : id;
    return {
      externalId,
      id,
      name: p.name ?? '',
      roleTitle: p.roleTitle ?? '',
      contactValidity: p.contactValidity ?? '',
      channelRef: p.channelRef ?? '',
      sourceSystem: p.sourceSystem ?? 'mdn_company_crm',
      sourceId: sourceId || id,
      sourceVersion: p.sourceVersion ?? `v060-${obj.revision ?? 1}`,
      occurredAt: p.occurredAt ?? p.updatedAt ?? p.recordedAt ?? new Date().toISOString(),
    };
  }).filter(row => hasPrefix(CRM_PERSON_ID_PREFIXES, row.id));
}

export async function extractPipelineInputs(opts = {}) {
  const { windowHours = 72, crmOnly = false, channels = ['wechat', 'feishu_im', 'feishu_mail', 'gmail'] } = opts;
  const token = loadOperatorToken();
  mkdirSync(OUTPUT_DIR, { recursive: true });

  // 1. Export CRM Organizations & Persons for the D1 writeback (strictly read-only query; CRM objects only)
  const [orgs, persons, existingIntakes] = await Promise.all([
    queryAllObjects(token, 'Organization'),
    queryAllObjects(token, 'Person'),
    queryAllObjects(token, 'CommunicationIntake'),
  ]);

  const orgRows = crmOrganizationRows(orgs);
  const orgCsvPath = join(OUTPUT_DIR, 'crm_organizations.csv');
  writeCsvAtomic(orgCsvPath, orgHeaders, orgRows);

  const personRows = crmPersonRows(persons);
  const personCsvPath = join(OUTPUT_DIR, 'crm_persons.csv');
  writeCsvAtomic(personCsvPath, personHeaders, personRows);

  // 2. Capture live 4-channel communications in strict dry-run mode (ZERO Ontology writes)
  let captureReport = null;
  if (!crmOnly) {
    captureReport = await collectAndIngest({
      mode: 'dry-run',
      gatewayUrl: GATEWAY_URL,
      gatewayExplicit: true,
      token,
      windowHours,
      channels,
      classifier: 'auto',
      includeNoise: false,
      personalRouteSince: process.env.MDN_PERSONAL_ROUTE_SINCE || null,
    });
  }

  // 3. Build comm_intake.csv: preserve existing rows with their current triageState + overlay brand-new captures as 'ingested'
  const commHeaders = [
    'id', 'name', 'channel', 'triageState', 'relationshipClass',
    'sellerSide', 'actionableSales', 'confidence', 'projectKey',
    'peerLabel', 'peerFingerprint', 'topicSummary', 'classifierMode',
    'dataScope', 'proposedNextAction', 'targetOpportunityRevision', 'triageReason',
    'direction', 'threadRef', 'lastOutboundAt', 'lastInboundAt',
    'replyState', 'collateralIntent',
    'ownerPersonId', 'matchedOrganizationId', 'matchedOpportunityId',
    'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState',
  ];

  const byId = new Map();
  for (const obj of existingIntakes) {
    const p = obj.properties ?? {};
    const id = String(p.id || obj.ref?.id || '').trim();
    if (!id) continue;
    byId.set(id, {
      id,
      name: p.name ?? '',
      channel: p.channel ?? '',
      triageState: p.triageState ?? 'ingested',
      relationshipClass: p.relationshipClass ?? 'unknown',
      sellerSide: p.sellerSide === true ? 'true' : 'false',
      actionableSales: p.actionableSales === true ? 'true' : 'false',
      confidence: p.confidence ?? 0,
      projectKey: p.projectKey ?? '',
      peerLabel: p.peerLabel ?? '',
      peerFingerprint: p.peerFingerprint ?? '',
      topicSummary: p.topicSummary ?? '',
      classifierMode: p.classifierMode ?? 'deterministic_rule',
      dataScope: p.dataScope ?? 'company_internal',
      proposedNextAction: p.proposedNextAction ?? '',
      targetOpportunityRevision: p.targetOpportunityRevision ?? '',
      triageReason: p.triageReason ?? '',
      direction: p.direction ?? '',
      threadRef: p.threadRef ?? '',
      lastOutboundAt: p.lastOutboundAt ?? '',
      lastInboundAt: p.lastInboundAt ?? '',
      replyState: p.replyState ?? '',
      collateralIntent: p.collateralIntent ?? '',
      ownerPersonId: p.ownerPersonId ?? 'person-sonic',
      matchedOrganizationId: p.matchedOrganizationId ?? '',
      matchedOpportunityId: p.matchedOpportunityId ?? '',
      sourceSystem: p.sourceSystem ?? p.channel ?? '',
      sourceId: p.sourceId ?? id,
      sourceVersion: p.sourceVersion ?? '',
      occurredAt: p.occurredAt ?? p.recordedAt ?? new Date().toISOString(),
      confirmationState: p.confirmationState ?? 'provisional',
    });
  }

  let newlyExtractedCount = 0;
  for (const planned of captureReport?.plannedPayloads ?? []) {
    const inp = planned.input;
    if (!inp || !inp.channel || !inp.sourceId || !inp.projectKey) continue;
    const id = 'comm-in-' + salesKey([inp.channel, inp.sourceId, inp.projectKey]);
    if (byId.has(id)) continue; // already tracked in Ontology; preserve existing state
    const version = salesKey([
      inp.name,
      inp.occurredAt,
      inp.peerLabel,
      inp.peerFingerprint,
      inp.topicSummary,
      inp.relationshipClass,
      inp.sellerSide,
      inp.actionableSales,
      inp.confidence,
      inp.classifierMode,
      inp.ownerPerson?.id,
      inp.matchedOrganization?.id,
      inp.matchedOpportunity?.id,
      inp.proposedNextAction,
      inp.targetOpportunityRevision,
      inp.triageReason,
    ]);
    byId.set(id, {
      id,
      name: inp.name ?? '',
      channel: inp.channel,
      triageState: 'ingested',
      relationshipClass: inp.relationshipClass ?? 'unknown',
      sellerSide: inp.sellerSide === true ? 'true' : 'false',
      actionableSales: inp.actionableSales === true ? 'true' : 'false',
      confidence: inp.confidence ?? 0,
      projectKey: inp.projectKey,
      peerLabel: inp.peerLabel ?? '',
      peerFingerprint: inp.peerFingerprint ?? '',
      topicSummary: inp.topicSummary ?? '',
      classifierMode: inp.classifierMode ?? 'deterministic_rule',
      dataScope: 'company_internal',
      proposedNextAction: inp.proposedNextAction ?? '',
      targetOpportunityRevision: inp.targetOpportunityRevision ?? '',
      triageReason: inp.triageReason ?? '',
      direction: inp.direction ?? '',
      threadRef: inp.threadRef ?? '',
      lastOutboundAt: inp.lastOutboundAt ?? '',
      lastInboundAt: inp.lastInboundAt ?? '',
      replyState: inp.replyState ?? '',
      collateralIntent: inp.collateralIntent ?? '',
      ownerPersonId: inp.ownerPerson?.id ?? 'person-sonic',
      matchedOrganizationId: inp.matchedOrganization?.id ?? '',
      matchedOpportunityId: inp.matchedOpportunity?.id ?? '',
      sourceSystem: inp.channel,
      sourceId: inp.sourceId,
      sourceVersion: version,
      occurredAt: inp.occurredAt ?? new Date().toISOString(),
      confirmationState: 'provisional',
    });
    newlyExtractedCount += 1;
  }

  const commRows = [...byId.values()].sort((a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt)));
  const commCsvPath = join(OUTPUT_DIR, 'comm_intake.csv');
  writeCsvAtomic(commCsvPath, commHeaders, commRows);

  return {
    status: 'extracted',
    readOnlyOntologyMode: !captureReport?.personalRoute,
    outputDir: OUTPUT_DIR,
    files: {
      crm_organizations: { path: orgCsvPath, rows: orgRows.length },
      crm_persons: { path: personCsvPath, rows: personRows.length },
      comm_intake: { path: commCsvPath, rows: commRows.length, newlyExtracted: newlyExtractedCount },
    },
    channelCapture: captureReport
      ? {
          status: captureReport.status,
          collectedCountsByChannel: captureReport.collectedCountsByChannel,
          plannedCount: captureReport.plannedCount,
          channelErrors: captureReport.channelErrors,
          unifiedBusUpdated: Boolean(captureReport.unifiedBusSnapshot),
          personalRoute: captureReport.personalRoute ?? null,
        }
      : { skipped: true },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = parseArgs(process.argv.slice(2));
  const summary = await extractPipelineInputs(args);
  console.log(JSON.stringify(summary, null, 2));
}
