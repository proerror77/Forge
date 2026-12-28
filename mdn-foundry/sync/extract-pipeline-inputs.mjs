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
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadArchiveSuppression } from './comm-archive-suppression.mjs';
import { collectAndIngest, loadTriageOverrides, makePeerFingerprint, readIntakePage } from './collect-comm-intake.mjs';
import { summarizeWechatCoverage } from './unified-channel-bus.mjs';
import {
  resolveGatewayOperatorToken,
  triggerFoundryPipelines, triggerAutomaticIntakePipelines,
  writeCsvIfChanged, formatCsv,
} from './foundry-pipeline-trigger.mjs';

function resolveDefaultHome() {
  return process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
}

function resolveDefaultOutputDir(homeDir) {
  return resolve(process.env.MDN_PIPELINE_INPUT_DIR || join(homeDir, 'pipeline-inputs'));
}

function resolveDefaultGatewayUrl() {
  return (process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780').replace(/\/+$/, '');
}

function loadOperatorToken({ token, homeDir } = {}) {
  const resolved = resolveGatewayOperatorToken({ token, homeDir, env: process.env });
  if (!resolved) {
    throw new Error(`FOUNDRY_DEV_TOKEN not found in ${join(homeDir || resolveDefaultHome(), 'env')}`);
  }
  return resolved;
}

function salesKey(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

// Each scan gets a shared deadline across all pages and retries.
const QUERY_MAX_PAGES = 50;
const QUERY_SCAN_TIMEOUT_MS = 270_000;
// 通讯全量构建可能超过 90 秒。仅延长包含通讯构建的批次，避免重放已提交的写入。
const CRM_PIPELINE_TIMEOUT_MS = 90_000;
const INTAKE_PIPELINE_TIMEOUT_MS = 240_000;

async function queryAllObjects(gatewayUrl, token, type, fetcher = fetch) {
  const items = [];
  const seenCursors = new Set();
  const budget = AbortSignal.timeout(QUERY_SCAN_TIMEOUT_MS);
  let cursor;
  for (let page = 0; page < QUERY_MAX_PAGES; page++) {
    const body = JSON.stringify({ query: { type, limit: 100, ...(cursor ? { cursor } : {}) } });
    const { status, data } = await readIntakePage(async signal => {
      const res = await fetcher(`${gatewayUrl}/ontology/query`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body, signal,
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return { status: res.status };
      }
      return { status: res.status, data: await res.json() };
    }, budget, gatewayUrl);
    if (status !== 200) throw new Error(`Query ${type} failed: HTTP ${status}`);
    if (!Array.isArray(data.items)) throw new Error(`Query ${type} returned no items array`);
    if (data.truncated === true) throw new Error(`Query ${type} truncated`);
    const batch = data.items;
    items.push(...batch);
    const next = data.nextCursor ?? data.cursor;
    if (next == null || next === '') {
      if (data.hasMore || data.has_more) throw new Error(`Query ${type} missing cursor`);
      return items;
    }
    if (typeof next !== 'string' || !next.trim()) throw new Error('Invalid query cursor');
    if (batch.length === 0 || seenCursors.has(next)) {
      throw new Error(`Query ${type} returned incomplete pagination`);
    }
    seenCursors.add(next);
    cursor = next;
  }
  throw new Error(`Query ${type} exceeded ${QUERY_MAX_PAGES} pages; keeping previous snapshot`);
}

export function parseArgs(argv) {
  let windowHours = 72;
  let crmOnly = false;
  let channels = ['wechat', 'feishu_im', 'feishu_mail', 'gmail'];
  let triggerPipelines = true;
  let forceTrigger = false;
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--window-hours') windowHours = Number(argv[++i] || 72);
    else if (a === '--crm-only') crmOnly = true;
    else if (a === '--channels') {
      channels = String(argv[++i] || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (a === '--trigger-pipelines') {
      triggerPipelines = true;
    } else if (a === '--no-trigger') {
      triggerPipelines = false;
    } else if (a === '--force-trigger') {
      forceTrigger = true;
    } else if (a === '--dry-run') {
      dryRun = true;
    }
  }
  return { windowHours, crmOnly, channels, triggerPipelines, forceTrigger, dryRun };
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
      occurredAt: p.occurredAt ?? p.updatedAt ?? p.recordedAt ?? '',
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
      occurredAt: p.occurredAt ?? p.updatedAt ?? p.recordedAt ?? '',
    };
  }).filter(row => hasPrefix(CRM_PERSON_ID_PREFIXES, row.id));
}

// The canonical snapshot may still expose user-owned text after CSV correction.
// Only the owner's enumerated archived rows are masked; keep all identifiers and links.
function archivedWechatRedactions(overrides) {
  const byPeer = new Map();
  for (const [key, rule] of Object.entries(overrides)) {
    if (!key.startsWith('wx:') || rule?.wechatScope !== 'personal' || rule.redactIntakeIds === undefined) continue;
    if (!Array.isArray(rule.redactIntakeIds)
      || rule.redactIntakeIds.some(id => typeof id !== 'string' || !/^\S+$/u.test(id))) {
      throw new Error('invalid_wechat_redaction_ids');
    }
    const peer = makePeerFingerprint('wechat', key);
    const ids = byPeer.get(peer) ?? new Set();
    for (const id of rule.redactIntakeIds) ids.add(id);
    byPeer.set(peer, ids);
  }
  return byPeer;
}

// 独立全量读取，绝不调用渠道采集或写入管道。
export async function verifyCrmSnapshot(source, gateway, token, fetcher = fetch) {
  const org = source === 'organizations';
  const type = org ? 'Organization' : 'Person';
  const items = await queryAllObjects(gateway, token, type, fetcher);
  if (!['organizations','persons'].includes(source) ||
      items.some(o => !o.ref?.id || o.ref.type !== type || o.properties?.id !== o.ref.id) ||
      new Set(items.map(o => o.ref.id)).size !== items.length) throw new Error('CRM 对象身份缺失或重复');
  const rows = (org ? crmOrganizationRows(items) : crmPersonRows(items)).sort((a,b) => a.id.localeCompare(b.id));
  return { complete: true, confirmedEmpty: rows.length === 0, rows: rows.length,
    csv: formatCsv(org ? orgHeaders : personHeaders, rows) };
}

export async function extractPipelineInputs(opts = {}) {
  const {
    windowHours = 72,
    crmOnly = false,
    channels = ['wechat', 'feishu_im', 'feishu_mail', 'gmail'],
    triggerPipelines = true,
    forceTrigger = false,
    dryRun = false,
    fetcher = fetch,
    pipelineTimeoutMs,
    collectAndIngestFn = collectAndIngest,
  } = opts;
  const homeDir = resolve(opts.homeDir ?? resolveDefaultHome());
  const archive = loadArchiveSuppression(homeDir);
  const outputDir = resolve(opts.outputDir ?? resolveDefaultOutputDir(homeDir));
  const gatewayUrl = (opts.gatewayUrl ?? resolveDefaultGatewayUrl()).replace(/\/+$/, '');
  const token = loadOperatorToken({ token: opts.token, homeDir });

  // 1. Export CRM Organizations & Persons for the D1 writeback (strictly read-only query; CRM objects only)
  // Avoid scheduling the large intake scan alongside two CRM scans on the same gateway.
  const [orgs, persons] = await Promise.all([
    queryAllObjects(gatewayUrl, token, 'Organization', fetcher),
    queryAllObjects(gatewayUrl, token, 'Person', fetcher),
  ]);
  const current = await queryAllObjects(gatewayUrl, token, 'CommunicationIntake', fetcher);
  const existingIntakes = current.filter(obj => !archive.existing(obj));
  archive.assertCurrent();

  const orgRows = crmOrganizationRows(orgs).sort((a, b) => a.id.localeCompare(b.id));
  const orgCsvPath = join(outputDir, 'crm_organizations.csv');

  const personRows = crmPersonRows(persons).sort((a, b) => a.id.localeCompare(b.id));
  const personCsvPath = join(outputDir, 'crm_persons.csv');

  // 2. Capture live 4-channel communications in strict dry-run mode (ZERO Ontology writes)
  let captureReport = null;
  if (!crmOnly) {
    captureReport = await collectAndIngestFn({
      mode: 'dry-run',
      homeDir,
      gatewayUrl,
      gatewayExplicit: true,
      token,
      windowHours,
      channels,
      classifier: 'auto',
      includeNoise: false,
      overridesPath: opts.overridesPath,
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
  const seenSourceKeys = new Set();
  // Even --crm-only and captures limited to other channels re-export existing WeChat rows.
  const redactions = archivedWechatRedactions(await loadTriageOverrides(opts.overridesPath));
  for (const obj of existingIntakes) {
    const p = obj.properties ?? {};
    const id = String(p.id || obj.ref?.id || '').trim();
    if (!id) continue;
    const ch = String(p.channel ?? '').trim();
    const srcId = String(p.sourceId ?? '').trim();
    if (ch && srcId) seenSourceKeys.add(`${ch}::${srcId}`);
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
      occurredAt: p.occurredAt ?? p.recordedAt ?? '',
      confirmationState: p.confirmationState ?? 'provisional',
    });
    if (p.channel === 'wechat' && p.sourceSystem === 'wechat' && p.triageState === 'archived_noise'
      && p.id === id && (!obj.ref || obj.ref.id === id) && redactions.get(p.peerFingerprint)?.has(id)) {
      Object.assign(byId.get(id), {
        name: '微信私人群聊（已遮盖）',
        peerLabel: '私人群聊',
        topicSummary: '【个人群聊，已按本人要求遮盖正文】',
        triageReason: '本人确认属于个人群聊，不纳入公司业务',
      });
    }
  }

  let newlyExtractedCount = 0;
  for (const planned of captureReport?.plannedPayloads ?? []) {
    const inp = planned.input;
    if (!inp || !inp.channel || !inp.sourceId || !inp.projectKey) continue;
    if (archive.planned(inp)) continue;
    const sourceKey = `${inp.channel}::${inp.sourceId}`;
    if (seenSourceKeys.has(sourceKey)) continue; // already tracked under any projectKey/id
    const id = 'comm-in-' + salesKey([inp.channel, inp.sourceId, inp.projectKey]);
    if (byId.has(id)) continue; // already tracked in Ontology; preserve existing state
    seenSourceKeys.add(sourceKey);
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
      occurredAt: inp.occurredAt ?? '',
      confirmationState: 'provisional',
    });
    newlyExtractedCount += 1;
  }

  const commRows = [...byId.values()].sort(
    (a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt)) || String(a.id).localeCompare(String(b.id)),
  );
  const commCsvPath = join(outputDir, 'comm_intake.csv');
  // 全部来源核对完成后再发布，冲突时三份上次快照均保持原样。
  archive.assertCurrent();
  mkdirSync(outputDir, { recursive: true });
  const orgWrite = writeCsvIfChanged(orgCsvPath, orgHeaders, orgRows);
  const personWrite = writeCsvIfChanged(personCsvPath, personHeaders, personRows);
  const commWrite = writeCsvIfChanged(commCsvPath, commHeaders, commRows);

  // 4. Immediately trigger changed Foundry D1 pipelines in strict dependency order
  const pipelinesToTrigger = [];
  if (orgWrite.changed || forceTrigger) pipelinesToTrigger.push('crm-organizations-pipeline');
  if (personWrite.changed || forceTrigger) pipelinesToTrigger.push('crm-persons-pipeline');
  if (commWrite.changed || forceTrigger) pipelinesToTrigger.push('comm-intake-pipeline');

  const automatic = commWrite.changed && !forceTrigger && !dryRun;
  const pipelineTrigger = triggerPipelines
    ? await (automatic ? triggerAutomaticIntakePipelines : triggerFoundryPipelines)({
        gatewayUrl,
        token,
        pipelineNames: pipelinesToTrigger,
        fetcher: (...args) => {
          archive.assertCurrent();
          return fetcher(...args);
        },
        timeoutMs: pipelineTimeoutMs ?? (pipelinesToTrigger.includes('comm-intake-pipeline')
          ? INTAKE_PIPELINE_TIMEOUT_MS : CRM_PIPELINE_TIMEOUT_MS),
        dryRun,
      }, commWrite)
    : {
        status: 'skipped',
        reason: 'trigger_disabled',
        triggered: [],
        skipped: pipelinesToTrigger,
        errors: [],
      };

  archive.assertCurrent();
  // Foundry 允许部分行被隔离的构建成功。保留原始构建回执，同时让定时采集报告失败。
  const intake = pipelineTrigger.triggered.find(entry => entry.name === 'comm-intake-pipeline');
  if (intake?.quarantinedRows > 0 && !pipelineTrigger.errors.some(error => error.pipeline === intake.name)) {
    pipelineTrigger.errors.push({
      pipeline: intake.name,
      pipelineId: intake.pipelineId,
      buildId: intake.buildId,
      stage: 'run_pipeline',
      quarantinedRows: intake.quarantinedRows,
      message: `通讯构建有 ${intake.quarantinedRows} 行被隔离，请核查原构建回执`,
    });
    pipelineTrigger.status = pipelineTrigger.triggered.some(entry =>
      !pipelineTrigger.errors.some(error => error.pipeline === entry.name)) ? 'partial' : 'error';
  }

  const wechat = captureReport?.channelMeta?.wechat;
  const wechatCoverage = wechat && summarizeWechatCoverage(wechat);
  return {
    status: 'extracted',
    readOnlyOntologyMode: !captureReport?.personalRoute,
    outputDir,
    files: {
      crm_organizations: { path: orgCsvPath, rows: orgRows.length },
      crm_persons: { path: personCsvPath, rows: personRows.length },
      comm_intake: { path: commCsvPath, rows: commRows.length, newlyExtracted: newlyExtractedCount },
    },
    csvChanges: {
      crm_organizations: orgWrite,
      crm_persons: personWrite,
      comm_intake: commWrite,
    },
    pipelineTrigger,
    channelCapture: captureReport
      ? {
          status: captureReport.status === 'ok' && wechatCoverage?.status === 'partial'
            ? 'partial_coverage' : captureReport.status,
          ...(wechatCoverage ? { wechatCoverage } : {}),
          collectedCountsByChannel: captureReport.collectedCountsByChannel,
          plannedCount: captureReport.plannedCount,
          channelErrors: captureReport.channelErrors,
          unifiedBusUpdated: Boolean(captureReport.unifiedBusSnapshot),
          personalRoute: captureReport.personalRoute ?? null,
        }
      : { skipped: true },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = parseArgs(process.argv.slice(2));
  const summary = await extractPipelineInputs(args);
  console.log(JSON.stringify(summary, null, 2));
  if (summary.pipelineTrigger.errors.length > 0) process.exitCode = 1;
}
