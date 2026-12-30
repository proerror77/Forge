#!/usr/bin/env node
/**
 * MDNCompany v0.6.0+ Thin Read-Only Pipeline Input Extractor (Decoupled Cloud + WeChat Intake)
 *
 * Strictly READ-ONLY toward MDNCompany Ontology:
 *   - NEVER invokes any Ontology Action (`IngestCommunicationIntake` is retired in v0.6.0).
 *   - Reads current canonical Organization / Person / CommunicationIntake snapshots via HTTP query.
 *   - Runs live 4-channel perception (WeChat / Feishu IM / Feishu Mail / Gmail) in strict `--dry-run`
 *     mode via `collectAndIngest({ mode: 'dry-run' })`, which also refreshes `unified-channel-cache.json`
 *     for PersonalLife without writing to Ontology.
 *   - Atomically writes 4 RFC-4180 UTF-8 CSV datasets into `~/.mdn-company/pipeline-inputs/`:
 *       1. crm_organizations.csv（只含 CRM 组织：org-acc_ / org-par_）
 *       2. crm_persons.csv（只含 CRM 联系人：person-con_）
 *       3. comm_intake.csv（严格非微信云端三通道：feishu_im / feishu_mail / gmail）
 *       4. comm_intake_wechat.csv（严格微信通道：channel === 'wechat'）
 */
import { createHash, createPublicKey, verify } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { collectVerifiedInput, rowCount, withPinnedRelease } from './collector-receipt.mjs';
import { loadArchiveSuppression } from './comm-archive-suppression.mjs';
import { collectAndIngest, loadTriageOverrides, makePeerFingerprint, readIntakePage } from './collect-comm-intake.mjs';
import { summarizeWechatCoverage } from './unified-channel-bus.mjs';
import {
  resolveGatewayOperatorToken,
  sanitizeSecret,
  triggerFoundryPipelines,
  triggerAutomaticIntakePipelines,
  writeCsvIfChanged,
  formatCsv,
} from './foundry-pipeline-trigger.mjs';

const atomicStoreUrl = existsSync(new URL('../lib/atomic-store.mjs', import.meta.url))
  ? new URL('../lib/atomic-store.mjs', import.meta.url)
  : new URL('../deploy/lib/atomic-store.mjs', import.meta.url);
const { writeAtomicJsonSync, readSafeJsonSync } = await import(atomicStoreUrl.href);

export const CLOUD_INTAKE_CHANNELS = Object.freeze(['feishu_im', 'feishu_mail', 'gmail']);
export const QUIET_INTAKE_RECEIPT_MAX_AGE_MS = 30 * 60_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;

const RECEIPT_ERROR_CODES = new Map([
  ['未知采集类型', 'UNKNOWN_SOURCE'],
  ['实际文件与采集结果或绑定不一致', 'SNAPSHOT_MISMATCH'],
  ['采集期间发布版本读取超时', 'RELEASE_CHECK_TIMEOUT'],
  ['采集期间发布版本读取不可用', 'RELEASE_CHECK_UNAVAILABLE'],
  ['采集期间发布版本未通过核验', 'RELEASE_MISMATCH'],
  ['采集输入绑定不符', 'BINDING_MISMATCH'],
  ['采集绑定缺失或重复', 'BINDING_MISSING_OR_DUPLICATE'],
  ['沟通渠道采集不完整', 'COMM_CHANNEL_INCOMPLETE'],
  ['微信沟通覆盖不完整', 'WECHAT_COVERAGE_INCOMPLETE'],
  ['沟通线索身份缺失或重复', 'COMM_ID_INVALID'],
  ['采集期间本体水位已推进', 'WATERMARK_ADVANCED'],
  ['采集期间本体水位不可用', 'WATERMARK_UNAVAILABLE'],
]);

function receiptErrorCode(err) {
  return RECEIPT_ERROR_CODES.get(err?.message) ?? 'COLLECTION_UNVERIFIED';
}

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

export const commHeaders = Object.freeze([
  'id', 'name', 'channel', 'triageState', 'relationshipClass',
  'sellerSide', 'actionableSales', 'confidence', 'projectKey',
  'peerLabel', 'peerFingerprint', 'topicSummary', 'classifierMode',
  'dataScope', 'proposedNextAction', 'targetOpportunityRevision', 'triageReason',
  'direction', 'threadRef', 'lastOutboundAt', 'lastInboundAt',
  'replyState', 'collateralIntent',
  'ownerPersonId', 'matchedOrganizationId', 'matchedOpportunityId',
  'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState',
]);

// The canonical snapshot may still expose user-owned text after CSV correction.
// Only the owner's enumerated archived rows are masked; keep all identifiers and links.
function archivedWechatRedactions(overrides) {
  const byPeer = new Map();
  for (const [key, rule] of Object.entries(overrides ?? {})) {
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

function buildDecoupledIntakeRows({ existingIntakes, plannedPayloads = [], archive, overridesObj }) {
  const byId = new Map();
  const seenSourceKeys = new Set();
  const redactions = archivedWechatRedactions(overridesObj);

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

  let newlyExtractedCloud = 0;
  let newlyExtractedWechat = 0;
  for (const planned of plannedPayloads) {
    const inp = planned?.input;
    if (!inp || !inp.channel || !inp.sourceId || !inp.projectKey) continue;
    if (archive.planned(inp)) continue;
    const sourceKey = `${inp.channel}::${inp.sourceId}`;
    if (seenSourceKeys.has(sourceKey)) continue;
    const id = 'comm-in-' + salesKey([inp.channel, inp.sourceId, inp.projectKey]);
    if (byId.has(id)) continue;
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
    if (inp.channel === 'wechat') newlyExtractedWechat += 1;
    else newlyExtractedCloud += 1;
  }

  const allRows = [...byId.values()].sort(
    (a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt)) || String(a.id).localeCompare(String(b.id)),
  );
  return {
    cloudRows: allRows.filter(r => r.channel !== 'wechat'),
    wechatRows: allRows.filter(r => r.channel === 'wechat'),
    newlyExtractedCloud,
    newlyExtractedWechat,
  };
}

// 独立全量读取，绝不调用渠道采集或写入管道。
export async function verifyCrmSnapshot(source, gateway, token, fetcher = fetch) {
  const org = source === 'organizations';
  const type = org ? 'Organization' : 'Person';
  const items = await queryAllObjects(gateway, token, type, fetcher);
  if (!['organizations', 'persons'].includes(source) ||
      items.some(o => !o.ref?.id || o.ref.type !== type || o.properties?.id !== o.ref.id) ||
      new Set(items.map(o => o.ref.id)).size !== items.length) throw new Error('CRM 对象身份缺失或重复');
  const rows = (org ? crmOrganizationRows(items) : crmPersonRows(items)).sort((a, b) => a.id.localeCompare(b.id));
  return { complete: true, confirmedEmpty: rows.length === 0, rows: rows.length,
    csv: formatCsv(org ? orgHeaders : personHeaders, rows) };
}

/**
 * Read-only snapshot verifier for `comm` (3 cloud channels: feishu_im, feishu_mail, gmail -> comm_intake.csv)
 * and `comm_wechat` (wechat -> comm_intake_wechat.csv).
 * Fails closed if any required channel reports an error or missing count, or (for wechat) if wechatCoverage !== 'complete'.
 */
export async function verifyCommSnapshot({
  homeDir,
  gatewayUrl,
  token,
  fetcher = fetch,
  channelScope = 'cloud',
  windowHours = 72,
  overridesPath,
  collectAndIngestFn = collectAndIngest,
} = {}) {
  if (!['cloud', 'wechat'].includes(channelScope)) {
    throw new Error('未知采集类型');
  }
  const effectiveHome = resolve(homeDir ?? resolveDefaultHome());
  const effectiveGateway = (gatewayUrl ?? resolveDefaultGatewayUrl()).replace(/\/+$/, '');
  const effectiveToken = loadOperatorToken({ token, homeDir: effectiveHome });
  const archive = loadArchiveSuppression(effectiveHome);
  const overridesObj = await loadTriageOverrides(overridesPath);
  const requiredChannels = channelScope === 'wechat' ? ['wechat'] : [...CLOUD_INTAKE_CHANNELS];

  const captureReport = await collectAndIngestFn({
    mode: 'dry-run',
    homeDir: effectiveHome,
    gatewayUrl: effectiveGateway,
    gatewayExplicit: true,
    token: effectiveToken,
    windowHours,
    channels: requiredChannels,
    classifier: 'auto',
    includeNoise: false,
    overridesPath,
    personalRouteSince: null,
    publishUnifiedSnapshot: false,
    busLockPath: join(effectiveHome, 'state', 'unified-channel-bus.lock'),
  });

  const channelErrors = captureReport?.channelErrors ?? {};
  const counts = captureReport?.collectedCountsByChannel ?? {};
  const incompleteSet = new Set(Array.isArray(captureReport?.incompleteChannels) ? captureReport.incompleteChannels : []);
  if (
    !captureReport ||
    captureReport.status === 'error' ||
    requiredChannels.some(
      ch =>
        Object.hasOwn(channelErrors, ch) ||
        !Object.hasOwn(counts, ch) ||
        (ch !== 'wechat' && (captureReport.channelMeta?.[ch]?.complete === false || incompleteSet.has(ch))),
    )
  ) {
    throw new Error('沟通渠道采集不完整');
  }

  let coverage;
  if (channelScope === 'wechat') {
    const wechatMeta = captureReport?.channelMeta?.wechat;
    const wechatCoverage = wechatMeta ? summarizeWechatCoverage(wechatMeta) : null;
    if (
      !wechatCoverage ||
      wechatCoverage.status !== 'complete' ||
      !(Number(wechatCoverage.checkedChatCount) > 0) ||
      captureReport.channelMeta?.wechat?.complete === false ||
      incompleteSet.has('wechat')
    ) {
      throw new Error('微信沟通覆盖不完整');
    }
    coverage = wechatCoverage;
  }

  const current = await queryAllObjects(effectiveGateway, effectiveToken, 'CommunicationIntake', fetcher);
  if (
    current.some(o => !o.ref?.id || o.ref.type !== 'CommunicationIntake' || (o.properties?.id && o.properties.id !== o.ref.id)) ||
    new Set(current.map(o => o.ref.id)).size !== current.length
  ) {
    throw new Error('沟通线索身份缺失或重复');
  }
  const existingIntakes = current.filter(obj => !archive.existing(obj));
  archive.assertCurrent();

  const { cloudRows, wechatRows } = buildDecoupledIntakeRows({
    existingIntakes,
    plannedPayloads: captureReport.plannedPayloads ?? [],
    archive,
    overridesObj,
  });
  archive.assertCurrent();
  const rows = channelScope === 'wechat' ? wechatRows : cloudRows;
  return {
    complete: true,
    confirmedEmpty: rows.length === 0,
    rows: rows.length,
    csv: formatCsv(commHeaders, rows),
    ...(coverage ? { coverage } : {}),
  };
}

function fileSha256OrNull(path) {
  if (!existsSync(path)) return null;
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
  } catch {
    return null;
  }
}

async function fetchOntologyWatermarkToken(gatewayUrl, token, fetcher = fetch) {
  try {
    const res = await fetcher(`${gatewayUrl}/ontology/watermarks`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const body = await res.json();
    if (typeof body?.watermarkToken === 'string' && body.watermarkToken.trim()) {
      return {
        watermarkToken: body.watermarkToken.trim(),
        release: body.release ?? null,
        maxCommitSeq: body.maxCommitSeq ?? null,
      };
    }
    return null;
  } catch {
    return null;
  }
}

const INTAKE_RECEIPT_SPECS = {
  comm: ['comm-intake-pipeline', 'comm-intake-csv', 'comm_intake.csv'],
  comm_wechat: ['comm-intake-wechat-pipeline', 'comm-intake-wechat-csv', 'comm_intake_wechat.csv'],
};

function inspectExistingIntakeReceipt(homeDir, source, nowMs = Date.now()) {
  const [pipeline, connection, file] = INTAKE_RECEIPT_SPECS[source];
  const receiptsDir = join(homeDir, 'pipeline-receipts');
  const signerDir = join(receiptsDir, 'signer');
  const verifiedDir = join(receiptsDir, 'verified');
  const manifestPath = join(signerDir, 'bindings.json');
  const pubKeyPath = join(receiptsDir, 'collector-public.pem');
  if (!existsSync(manifestPath)) {
    return { configured: false, current: false, reason: 'bindings_unconfigured' };
  }
  try {
    const stManifest = lstatSync(manifestPath);
    if (!stManifest.isFile() || realpathSync(manifestPath) !== manifestPath) {
      return { configured: true, current: false, reason: 'invalid_manifest' };
    }
    const { owner, actor, ontology, release, bindings } = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (!Array.isArray(bindings)) {
      return { configured: true, current: false, reason: 'invalid_bindings' };
    }
    const matches = bindings.filter(b => b?.pipeline === pipeline);
    if (matches.length === 0) {
      return { configured: false, current: false, reason: 'binding_not_present' };
    }
    if (matches.length !== 1) {
      return { configured: true, current: false, reason: 'duplicate_binding' };
    }
    const binding = matches[0];
    const expectedInputPath = resolve(homeDir, 'pipeline-inputs', file);
    if (
      ontology !== 'MDNCompany' ||
      ![owner, actor].every(v => typeof v === 'string' && v.trim()) ||
      ![binding.pipelineId, binding.scheduleId, binding.connectionId].every(v => typeof v === 'string' && UUID_RE.test(v)) ||
      ![release, binding.definitionDigest].every(v => typeof v === 'string' && DIGEST_RE.test(v)) ||
      binding.connection !== connection ||
      binding.inputPath !== expectedInputPath
    ) {
      return { configured: true, current: false, reason: 'binding_mismatch' };
    }
    const receiptPath = join(verifiedDir, `${binding.scheduleId}.json`);
    if (!existsSync(receiptPath) || !existsSync(pubKeyPath) || !existsSync(expectedInputPath)) {
      return { configured: true, current: false, reason: 'receipt_missing', scheduleId: binding.scheduleId };
    }
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
    const { payload, signature } = receipt ?? {};
    const scope = {
      version: 1,
      owner,
      ontology,
      release,
      pipelineId: binding.pipelineId,
      definitionDigest: binding.definitionDigest,
      scheduleId: binding.scheduleId,
      actor,
    };
    if (
      !payload ||
      Object.keys(receipt).length !== 2 ||
      Object.keys(payload).length !== 9 ||
      Object.entries(scope).some(([k, v]) => payload[k] !== v) ||
      !Array.isArray(payload.inputs) ||
      payload.inputs.length !== 1
    ) {
      return { configured: true, current: false, reason: 'payload_or_release_mismatch', scheduleId: binding.scheduleId };
    }
    const [input] = payload.inputs;
    const collectedMs = Date.parse(input?.collectedAt);
    const ageMs = nowMs - collectedMs;
    if (
      !input ||
      Object.keys(input).length !== 5 ||
      input.connectionId !== binding.connectionId ||
      input.complete !== true ||
      !Number.isSafeInteger(input.rows) ||
      input.rows < 0 ||
      !Number.isFinite(collectedMs) ||
      new Date(collectedMs).toISOString() !== input.collectedAt ||
      ageMs < 0 ||
      ageMs >= QUIET_INTAKE_RECEIPT_MAX_AGE_MS
    ) {
      return {
        configured: true,
        current: false,
        reason: Number.isFinite(ageMs) && ageMs >= QUIET_INTAKE_RECEIPT_MAX_AGE_MS ? 'receipt_stale' : 'input_invalid',
        ageMs: Number.isFinite(ageMs) ? ageMs : null,
        scheduleId: binding.scheduleId,
      };
    }
    const csvBytes = readFileSync(expectedInputPath);
    if (
      createHash('sha256').update(csvBytes).digest('hex') !== input.contentSha256 ||
      rowCount(csvBytes) !== input.rows
    ) {
      return { configured: true, current: false, reason: 'csv_mismatch', scheduleId: binding.scheduleId };
    }
    const publicPem = readFileSync(pubKeyPath, 'utf8');
    const key = createPublicKey(publicPem);
    const sortedKeys = Object.keys({ ...payload, ...input }).sort();
    const sigBuf = Buffer.from(String(signature ?? ''), 'base64');
    if (
      key.asymmetricKeyType === 'ed25519' &&
      sigBuf.length === 64 &&
      sigBuf.toString('base64') === signature &&
      verify(null, Buffer.from(JSON.stringify(payload, sortedKeys)), key, sigBuf)
    ) {
      return {
        configured: true,
        current: true,
        ageMs,
        scheduleId: binding.scheduleId,
        collectedAt: input.collectedAt,
      };
    }
    return { configured: true, current: false, reason: 'signature_invalid', scheduleId: binding.scheduleId };
  } catch {
    return { configured: true, current: false, reason: 'inspect_error' };
  }
}

async function maybeRefreshQuietIntakeReceipts({
  homeDir,
  outputDir,
  gatewayUrl,
  token,
  fetcher,
  dryRun,
  crmOnly,
  channels,
  captureReport,
  wechatCoverage,
  archive,
  beforeWatermark,
  commState,
  wechatState,
  nowMs = Date.now(),
}) {
  if (dryRun) return { status: 'skipped', reason: 'dry_run' };
  if (crmOnly || !captureReport) return { status: 'skipped', reason: 'crm_only' };
  if (resolve(outputDir) !== resolve(homeDir, 'pipeline-inputs')) {
    return { status: 'skipped', reason: 'custom_output_dir' };
  }
  const manifestPath = join(homeDir, 'pipeline-receipts', 'signer', 'bindings.json');
  if (!existsSync(manifestPath)) {
    return { status: 'skipped', reason: 'bindings_unconfigured' };
  }

  const polledSet = new Set(Array.isArray(channels) ? channels : []);
  const channelErrors = captureReport.channelErrors ?? {};
  const counts = captureReport.collectedCountsByChannel;
  const hasCountsObject = counts && typeof counts === 'object' && Object.keys(counts).length > 0;
  const incompleteSet = new Set(Array.isArray(captureReport.incompleteChannels) ? captureReport.incompleteChannels : []);

  const cloudChannelsComplete =
    captureReport.status !== 'error' &&
    CLOUD_INTAKE_CHANNELS.every(
      ch =>
        polledSet.has(ch) &&
        !Object.hasOwn(channelErrors, ch) &&
        (!hasCountsObject || Object.hasOwn(counts, ch)) &&
        captureReport.channelMeta?.[ch]?.complete !== false &&
        !incompleteSet.has(ch),
    );

  const wechatChannelComplete =
    captureReport.status !== 'error' &&
    polledSet.has('wechat') &&
    !Object.hasOwn(channelErrors, 'wechat') &&
    (!hasCountsObject || Object.hasOwn(counts, 'wechat')) &&
    captureReport.channelMeta?.wechat?.complete !== false &&
    !incompleteSet.has('wechat') &&
    Boolean(wechatCoverage && wechatCoverage.status === 'complete' && Number(wechatCoverage.checkedChatCount) > 0);

  const outcomes = {};
  for (const [source, spec] of [
    ['comm', { changed: commState.changed, expectedSha256: commState.sha256, expectedRows: commState.rows, channelComplete: cloudChannelsComplete }],
    ['comm_wechat', { changed: wechatState.changed, expectedSha256: wechatState.sha256, expectedRows: wechatState.rows, channelComplete: wechatChannelComplete }],
  ]) {
    const existing = inspectExistingIntakeReceipt(homeDir, source, nowMs);
    if (!existing.configured) {
      outcomes[source] = { status: 'skipped', reason: existing.reason };
      continue;
    }
    if (spec.changed) {
      // Never stamp a post-build receipt from stale pre-build rows; fresh pipeline build resets lastSuccessAt.
      outcomes[source] = { status: 'skipped', reason: 'csv_changed_fresh_build' };
      continue;
    }
    if (!spec.channelComplete) {
      outcomes[source] = {
        status: 'skipped',
        reason: source === 'comm_wechat' ? 'wechat_coverage_incomplete' : 'cloud_channels_incomplete',
      };
      continue;
    }
    if (existing.current) {
      outcomes[source] = {
        status: 'current',
        ageMs: existing.ageMs,
        collectedAt: existing.collectedAt,
        scheduleId: existing.scheduleId,
      };
      continue;
    }

    try {
      const published = await collectVerifiedInput(
        homeDir,
        source,
        ({ inputPath, release }) =>
          withPinnedRelease(
            gatewayUrl,
            release,
            async () => {
              archive.assertCurrent();
              if (!beforeWatermark?.watermarkToken) {
                throw new Error('采集期间本体水位不可用');
              }
              const diskBytes = readFileSync(inputPath);
              const diskSha = createHash('sha256').update(diskBytes).digest('hex');
              const diskRows = rowCount(diskBytes);
              if (diskRows < 0 || diskSha !== spec.expectedSha256 || diskRows !== spec.expectedRows) {
                throw new Error('实际文件与采集结果或绑定不一致');
              }
              const afterWm = await fetchOntologyWatermarkToken(gatewayUrl, token, fetcher);
              if (!afterWm) throw new Error('采集期间本体水位不可用');
              if (afterWm.watermarkToken !== beforeWatermark.watermarkToken) {
                throw new Error('采集期间本体水位已推进');
              }
              return {
                complete: true,
                confirmedEmpty: diskRows === 0,
                rows: diskRows,
                csv: diskBytes.toString('utf8'),
              };
            },
            fetcher,
          ),
        { publish: true },
      );
      outcomes[source] = {
        status: 'published',
        reason: existing.reason,
        collectedAt: published.collectedAt,
        rows: published.rows,
        contentSha256: published.contentSha256,
      };
    } catch (err) {
      outcomes[source] = {
        status: 'error',
        code: receiptErrorCode(err),
        message: sanitizeSecret(err, token),
      };
    }
  }

  return outcomes;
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
    nowMs = Date.now(),
  } = opts;
  const homeDir = resolve(opts.homeDir ?? resolveDefaultHome());
  const archive = loadArchiveSuppression(homeDir);
  const outputDir = resolve(opts.outputDir ?? resolveDefaultOutputDir(homeDir));
  const gatewayUrl = (opts.gatewayUrl ?? resolveDefaultGatewayUrl()).replace(/\/+$/, '');
  const token = loadOperatorToken({ token: opts.token, homeDir });

  const orgCsvPath = join(outputDir, 'crm_organizations.csv');
  const personCsvPath = join(outputDir, 'crm_persons.csv');
  const commCsvPath = join(outputDir, 'comm_intake.csv');
  const wechatCsvPath = join(outputDir, 'comm_intake_wechat.csv');
  const wmStatePath = join(homeDir, 'state', 'extractor-watermark-cache.json');

  // Probe O(1) Foundry commit watermark BEFORE running paginated table scans (only when writing to
  // canonical $MDN_COMPANY_HOME/pipeline-inputs, and skipped for custom query-only test fetchers
  // unless opts.enableWatermarkProbe === true).
  const isCanonicalHomeOutput = resolve(outputDir) === resolve(homeDir, 'pipeline-inputs');
  const canProbeWatermark = isCanonicalHomeOutput && !forceTrigger && (!opts.fetcher || opts.enableWatermarkProbe === true);
  const liveWm = canProbeWatermark ? await fetchOntologyWatermarkToken(gatewayUrl, token, fetcher) : null;
  const prevWm = liveWm ? readSafeJsonSync(wmStatePath, () => null) : null;
  const archiveDigest = fileSha256OrNull(join(homeDir, 'state', 'comm-intake-archive.anchor.json')) ?? (archive.active ? 'active' : 'none');

  const curOrgSha = fileSha256OrNull(orgCsvPath);
  const curPersonSha = fileSha256OrNull(personCsvPath);
  const curCommSha = fileSha256OrNull(commCsvPath);
  const curWechatSha = fileSha256OrNull(wechatCsvPath);

  const canSkipCrmScans = Boolean(
    liveWm &&
    prevWm &&
    prevWm.watermarkToken === liveWm.watermarkToken &&
    curOrgSha &&
    curPersonSha &&
    prevWm.orgCsvSha256 === curOrgSha &&
    prevWm.personCsvSha256 === curPersonSha,
  );

  // Only load overrides early when a matching watermark checkpoint exists; otherwise keep
  // Organization/Person /ontology/query as the very first await on cold or --crm-only runs.
  let overridesObj = canSkipCrmScans ? await loadTriageOverrides(opts.overridesPath) : null;
  let overridesDigest = overridesObj ? salesKey(overridesObj) : null;

  // 1. Capture live 4-channel communications in strict dry-run mode FIRST so we know whether any
  //    new external messages arrived before scanning CommunicationIntake on an unchanged watermark.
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
      personalRouteSince: dryRun ? null : (process.env.MDN_PERSONAL_ROUTE_SINCE || null),
      publishUnifiedSnapshot: !dryRun,
      unifiedCachePath: join(homeDir, 'state', 'unified-channel-cache.json'),
      busLockPath: join(homeDir, 'state', 'unified-channel-bus.lock'),
    });
  }

  const plannedPayloads = captureReport?.plannedPayloads ?? [];
  const canSkipIntakeScan = Boolean(
    canSkipCrmScans &&
    curCommSha &&
    curWechatSha &&
    prevWm.commCsvSha256 === curCommSha &&
    prevWm.wechatCsvSha256 === curWechatSha &&
    Number.isSafeInteger(prevWm.commRows) &&
    Number.isSafeInteger(prevWm.wechatRows) &&
    prevWm.overridesDigest === overridesDigest &&
    prevWm.archiveDigest === archiveDigest &&
    plannedPayloads.length === 0,
  );

  if (canSkipCrmScans && canSkipIntakeScan) {
    archive.assertCurrent();
    const wechat = captureReport?.channelMeta?.wechat;
    const wechatCoverage = wechat && summarizeWechatCoverage(wechat);
    const receiptVerification = await maybeRefreshQuietIntakeReceipts({
      homeDir,
      outputDir,
      gatewayUrl,
      token,
      fetcher,
      dryRun,
      crmOnly,
      channels,
      captureReport,
      wechatCoverage,
      archive,
      beforeWatermark: liveWm,
      commState: { changed: false, sha256: curCommSha, rows: prevWm.commRows },
      wechatState: { changed: false, sha256: curWechatSha, rows: prevWm.wechatRows },
      nowMs,
    });
    return {
      status: 'extracted',
      watermarkShortCircuited: true,
      watermarkToken: liveWm.watermarkToken,
      readOnlyOntologyMode: !captureReport?.personalRoute,
      outputDir,
      files: {
        crm_organizations: { path: orgCsvPath, rows: prevWm.orgRows ?? 0 },
        crm_persons: { path: personCsvPath, rows: prevWm.personRows ?? 0 },
        comm_intake: { path: commCsvPath, rows: prevWm.commRows ?? 0, newlyExtracted: 0 },
        comm_intake_wechat: { path: wechatCsvPath, rows: prevWm.wechatRows ?? 0, newlyExtracted: 0 },
      },
      csvChanges: {
        crm_organizations: { path: orgCsvPath, changed: false, sha256: curOrgSha, previousSha256: curOrgSha, rows: prevWm.orgRows ?? 0 },
        crm_persons: { path: personCsvPath, changed: false, sha256: curPersonSha, previousSha256: curPersonSha, rows: prevWm.personRows ?? 0 },
        comm_intake: { path: commCsvPath, changed: false, sha256: curCommSha, previousSha256: curCommSha, rows: prevWm.commRows ?? 0 },
        comm_intake_wechat: { path: wechatCsvPath, changed: false, sha256: curWechatSha, previousSha256: curWechatSha, rows: prevWm.wechatRows ?? 0 },
      },
      pipelineTrigger: { status: 'no_change', triggered: [], skipped: [], errors: [] },
      receiptVerification,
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

  // 2. Export CRM Organizations & Persons (skipped if watermark & CSVs are unchanged!)
  let orgRows = null;
  let personRows = null;
  if (!canSkipCrmScans) {
    const [orgs, persons] = await Promise.all([
      queryAllObjects(gatewayUrl, token, 'Organization', fetcher),
      queryAllObjects(gatewayUrl, token, 'Person', fetcher),
    ]);
    orgRows = crmOrganizationRows(orgs).sort((a, b) => a.id.localeCompare(b.id));
    personRows = crmPersonRows(persons).sort((a, b) => a.id.localeCompare(b.id));
  }

  const current = await queryAllObjects(gatewayUrl, token, 'CommunicationIntake', fetcher);
  const existingIntakes = current.filter(obj => !archive.existing(obj));
  archive.assertCurrent();
  if (!overridesObj) {
    overridesObj = await loadTriageOverrides(opts.overridesPath);
    overridesDigest = salesKey(overridesObj);
  }

  // 3. Build decoupled comm_intake.csv (non-wechat cloud 3-channel) and comm_intake_wechat.csv (wechat only)
  const {
    cloudRows,
    wechatRows,
    newlyExtractedCloud,
    newlyExtractedWechat,
  } = buildDecoupledIntakeRows({
    existingIntakes,
    plannedPayloads: captureReport?.plannedPayloads ?? [],
    archive,
    overridesObj,
  });

  // 全部来源核对完成后再发布，冲突时上次快照均保持原样。
  archive.assertCurrent();
  mkdirSync(outputDir, { recursive: true });
  const orgWrite = orgRows
    ? writeCsvIfChanged(orgCsvPath, orgHeaders, orgRows)
    : { path: orgCsvPath, changed: false, sha256: curOrgSha, previousSha256: curOrgSha, rows: prevWm?.orgRows ?? 0 };
  const personWrite = personRows
    ? writeCsvIfChanged(personCsvPath, personHeaders, personRows)
    : { path: personCsvPath, changed: false, sha256: curPersonSha, previousSha256: curPersonSha, rows: prevWm?.personRows ?? 0 };
  const commWrite = writeCsvIfChanged(commCsvPath, commHeaders, cloudRows);
  const wechatWrite = writeCsvIfChanged(wechatCsvPath, commHeaders, wechatRows);
  const wechatTriggeredByChange = wechatWrite.changed && (wechatRows.length > 0 || wechatWrite.previousSha256 !== null);

  // Persist verified watermark checkpoint ONLY when:
  //   1) `liveWm` was captured strictly BEFORE the /ontology/query scans;
  //   2) no CSV changed (so no pipeline write is about to mutate the watermark); and
  //   3) a post-scan watermark check confirms the ontology did NOT advance mid-scan.
  const afterWm = !dryRun && liveWm && !orgWrite.changed && !personWrite.changed && !commWrite.changed && !wechatWrite.changed
    ? await fetchOntologyWatermarkToken(gatewayUrl, token, fetcher)
    : null;
  if (liveWm && afterWm && afterWm.watermarkToken === liveWm.watermarkToken) {
    try {
      writeAtomicJsonSync(wmStatePath, {
        version: 2,
        watermarkToken: liveWm.watermarkToken,
        release: liveWm.release,
        overridesDigest,
        archiveDigest,
        orgCsvSha256: orgWrite.sha256 ?? fileSha256OrNull(orgCsvPath),
        personCsvSha256: personWrite.sha256 ?? fileSha256OrNull(personCsvPath),
        commCsvSha256: commWrite.sha256 ?? fileSha256OrNull(commCsvPath),
        wechatCsvSha256: wechatWrite.sha256 ?? fileSha256OrNull(wechatCsvPath),
        orgRows: orgRows ? orgRows.length : (prevWm?.orgRows ?? 0),
        personRows: personRows ? personRows.length : (prevWm?.personRows ?? 0),
        commRows: cloudRows.length,
        wechatRows: wechatRows.length,
        updatedAt: new Date(nowMs).toISOString(),
      });
    } catch {}
  }

  // 本轮构建也会推进本体水位。先核验未变化的输入，变化的文件仍由构建确认。
  const wechat = captureReport?.channelMeta?.wechat;
  const wechatCoverage = wechat && summarizeWechatCoverage(wechat);
  const receiptVerification = await maybeRefreshQuietIntakeReceipts({
    homeDir,
    outputDir,
    gatewayUrl,
    token,
    fetcher,
    dryRun,
    crmOnly,
    channels,
    captureReport,
    wechatCoverage,
    archive,
    beforeWatermark: liveWm,
    commState: { changed: commWrite.changed, sha256: commWrite.sha256, rows: cloudRows.length },
    wechatState: { changed: wechatWrite.changed, sha256: wechatWrite.sha256, rows: wechatRows.length },
    nowMs,
  });
  archive.assertCurrent();

  // 4. Immediately trigger changed Foundry D1 pipelines in strict dependency order
  const pipelinesToTrigger = [];
  if (orgWrite.changed || forceTrigger) pipelinesToTrigger.push('crm-organizations-pipeline');
  if (personWrite.changed || forceTrigger) pipelinesToTrigger.push('crm-persons-pipeline');
  if (commWrite.changed || forceTrigger) pipelinesToTrigger.push('comm-intake-pipeline');
  if (wechatTriggeredByChange || (forceTrigger && !crmOnly)) {
    pipelinesToTrigger.push('comm-intake-wechat-pipeline');
  }

  const automatic = (commWrite.changed || wechatTriggeredByChange) && !forceTrigger && !dryRun;
  const hasIntakeTrigger =
    pipelinesToTrigger.includes('comm-intake-pipeline') ||
    pipelinesToTrigger.includes('comm-intake-wechat-pipeline');
  const pipelineTrigger = triggerPipelines
    ? await (automatic ? triggerAutomaticIntakePipelines : triggerFoundryPipelines)({
        gatewayUrl,
        token,
        pipelineNames: pipelinesToTrigger,
        fetcher: (...args) => {
          archive.assertCurrent();
          return fetcher(...args);
        },
        timeoutMs: pipelineTimeoutMs ?? (hasIntakeTrigger ? INTAKE_PIPELINE_TIMEOUT_MS : CRM_PIPELINE_TIMEOUT_MS),
        dryRun,
      }, commWrite, wechatTriggeredByChange ? wechatWrite : undefined)
    : {
        status: 'skipped',
        reason: 'trigger_disabled',
        triggered: [],
        skipped: pipelinesToTrigger,
        errors: [],
      };

  archive.assertCurrent();
  // Foundry 允许部分行被隔离的构建成功。保留原始构建回执，同时让定时采集报告失败。
  for (const pipeName of ['comm-intake-pipeline', 'comm-intake-wechat-pipeline']) {
    const intake = pipelineTrigger.triggered.find(entry => entry.name === pipeName);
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
  }

  return {
    status: 'extracted',
    readOnlyOntologyMode: !captureReport?.personalRoute,
    outputDir,
    files: {
      crm_organizations: { path: orgCsvPath, rows: orgRows ? orgRows.length : (prevWm?.orgRows ?? 0) },
      crm_persons: { path: personCsvPath, rows: personRows ? personRows.length : (prevWm?.personRows ?? 0) },
      comm_intake: { path: commCsvPath, rows: cloudRows.length, newlyExtracted: newlyExtractedCloud },
      comm_intake_wechat: { path: wechatCsvPath, rows: wechatRows.length, newlyExtracted: newlyExtractedWechat },
    },
    csvChanges: {
      crm_organizations: orgWrite,
      crm_persons: personWrite,
      comm_intake: commWrite,
      comm_intake_wechat: wechatWrite,
    },
    pipelineTrigger,
    receiptVerification,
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
