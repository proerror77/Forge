import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// ---------------------------------------------------------------------------
// Shared State Machine Transition Tables (Single Source of Truth for Machinery & Guards)
// ---------------------------------------------------------------------------

export const OPPORTUNITY_ACTIVE_STAGES = Object.freeze([
  'research',
  'lead',
  'qualified',
  'proposal',
  'negotiation',
]);

export const OPPORTUNITY_TERMINAL_STAGES = new Set(['won', 'lost']);

export const OPPORTUNITY_LEGAL_TRANSITIONS = new Map([
  ...OPPORTUNITY_ACTIVE_STAGES.map((stage, index) => {
    const allowed = new Set([
      ...OPPORTUNITY_ACTIVE_STAGES.slice(index + 1),
      'won',
      'lost',
      ...(index > 0 ? [OPPORTUNITY_ACTIVE_STAGES[index - 1]] : []),
    ]);
    return [stage, allowed];
  }),
  ['won', new Set()],
  ['lost', new Set()],
]);

export const MILESTONE_TERMINAL_STATUSES = new Set(['paid', 'waived']);

export const MILESTONE_LEGAL_TRANSITIONS = new Map([
  ['scheduled', new Set(['trigger_met', 'disputed', 'waived'])],
  ['trigger_met', new Set(['invoiced', 'disputed', 'waived'])],
  ['invoiced', new Set(['paid', 'disputed', 'waived'])],
  ['disputed', new Set(['trigger_met', 'invoiced', 'waived'])],
  ['paid', new Set()],
  ['waived', new Set()],
]);

export const SCHEDULE_EVENT_TERMINAL_STATUSES = new Set(['completed', 'cancelled']);

export const SCHEDULE_EVENT_LEGAL_TRANSITIONS = new Map([
  ['tentative', new Set(['confirmed', 'synced', 'completed', 'cancelled'])],
  ['confirmed', new Set(['synced', 'completed', 'cancelled'])],
  ['synced', new Set(['completed', 'cancelled'])],
  ['completed', new Set()],
  ['cancelled', new Set()],
]);

export const EXTERNAL_DISPATCH_TERMINAL_STATUSES = new Set([
  'dispatched',
  'failed',
  'rejected',
  'cancelled',
]);

const CRM_RESERVED_ID_PREFIXES = Object.freeze(['org-acc_', 'org-par_', 'person-con_']);

function hasReservedCrmPrefix(id) {
  return CRM_RESERVED_ID_PREFIXES.some(prefix => id.startsWith(prefix));
}

// ---------------------------------------------------------------------------
// 字段权威规则（docs/FIELD-AUTHORITY-DESIGN.md）
// 每个字段只有一个负责方：某个数据源、几个数据源按优先级、来源给起始值后归 MDN（initial），
// 或者 MDN。下表按本体字面列出，运行时不推导；test/field-authority.test.mjs 校验它与本体一致。
// ---------------------------------------------------------------------------

export const CRM_SYNC_CLIENT_ID = 'crm-sync-ingest';
export const CRM_SYNC_ACTIONS = new Set([
  'RecordOpportunity',
  'UpdateOpportunityDetails',
  'AdvanceOpportunityStage',
  'LinkCrmRelationships',
]);
/** 商机没有数据源：CRM 同步通过上面的操作写入，在规则里以这个写入方名表示。 */
export const CRM_OPPORTUNITY_SYNC = 'CrmOpportunitySync';

const CRM_WRITER = Object.freeze({ label: 'CRM', changeVia: '请在 CRM 中修改，下一次同步后生效。' });
export const FIELD_AUTHORITY_WRITERS = Object.freeze({
  CrmOrganizationSource: CRM_WRITER,
  CrmPersonSource: CRM_WRITER,
  [CRM_OPPORTUNITY_SYNC]: CRM_WRITER,
  SalesAssetSource: { label: '销售资料库（Forge sales/ 目录）', changeVia: '请修改 sales/ 目录中的资料，下一次同步后生效。' },
  CommIntakeSource: { label: '沟通采集', changeVia: '这是采集到的原始信息，不能在 MDN 中修改。' },
  MeetingMinutesSource: { label: '会议纪要', changeVia: '请在会议纪要中修改，下一次同步后生效。' },
  ScheduleEventSource: { label: '日历', changeVia: '请在日历中修改；改期可用 RequestScheduleEventReschedule 向日历发送更新。' },
  WebPageSiteCrawlSource: { label: '站点巡检', changeVia: '请修改并部署站点，下一次巡检后生效。' },
  WebPageGscSyncSource: { label: 'Google Search Console', changeVia: '该值来自 Google Search Console，不能在 MDN 中修改。' },
  GrowthFunnelAttributionSource: { label: '增长归因采集', changeVia: '这是采集到的归因记录，不能在 MDN 中修改。' },
  BuyerIntentClusterRefreshSource: { label: '意图词簇三源刷新管道', changeVia: '该值由 pipe-mdn-intent-cluster-refresh 管道自动观测维护，人工仅维护词簇定位、优先级与买家核心问题。' },
  FeishuTaskCompletionSource: { label: '飞书任务', changeVia: '请在飞书任务中修改。' },
});

const fromSource = writer => Object.freeze({ kind: 'source', writer });
const fromSources = (...writers) => Object.freeze({ kind: 'sources', writers: Object.freeze(writers) });
const initialFrom = writer => Object.freeze({ kind: 'initial', writer });
const MDN_OWNED = Object.freeze({ kind: 'mdn' });
const owned = (owner, fields) => Object.fromEntries(fields.map(field => [field, owner]));

export const FIELD_AUTHORITY = Object.freeze({
  Organization: {
    represents: '外部组织：客户、伙伴、供应商或潜在客户。',
    identity: 'CRM 组织为 org-acc_<CRM 客户 ID> 或 org-par_<CRM 伙伴 ID>；MDN 登记的组织为 org-<slug>。',
    sourceObject: { idPrefixes: ['org-acc_', 'org-par_'] },
    fields: {
      ...owned(fromSource('CrmOrganizationSource'), [
        'name', 'orgRole', 'aliases', 'partnerType', 'customerStatus', 'partnerStatus', 'industry',
        'sourceChannel', 'customerType', 'cooperationMode', 'notes', 'sourceSystem', 'sourceId',
        'sourceVersion', 'occurredAt',
      ]),
      ...owned(MDN_OWNED, ['legalName', 'mergedAliases', 'recordedAt', 'updatedAt', 'confirmationState']),
    },
  },
  Person: {
    represents: '外部联系人。',
    identity: 'CRM 联系人为 person-con_<CRM ID>；MDN 登记的人员为 person-<slug>。',
    sourceObject: { idPrefixes: ['person-con_'] },
    fields: {
      ...owned(fromSource('CrmPersonSource'), [
        'name', 'roleTitle', 'contactValidity', 'channelRef', 'sourceSystem', 'sourceId', 'sourceVersion',
        'occurredAt',
      ]),
      ...owned(MDN_OWNED, ['personCategory', 'mergedAliases', 'recordedAt', 'updatedAt', 'confirmationState']),
    },
  },
  Asset: {
    represents: '可复用的销售或交付资产。',
    identity: 'Forge sales/ 目录同步的资产 sourceSystem = forge_sales_repo；其余由 RegisterAsset 登记。',
    sourceObject: { sourceSystem: 'forge_sales_repo' },
    fields: {
      ...owned(fromSource('SalesAssetSource'), [
        'name', 'assetKind', 'version', 'reuseScope', 'status', 'canonicalRef', 'description', 'sourceSystem',
        'sourceId', 'sourceVersion', 'occurredAt',
      ]),
      ...owned(MDN_OWNED, ['recordedAt', 'updatedAt']),
      ...owned(initialFrom('SalesAssetSource'), ['confirmationState']),
    },
  },
  Opportunity: {
    represents: '一笔销售机会。',
    identity: 'CRM 商机为 opp-<CRM ID>，sourceSystem = operation_forge_crm；其余由 MDN 登记。',
    sourceObject: { sourceSystem: 'operation_forge_crm' },
    fields: {
      ...owned(fromSource(CRM_OPPORTUNITY_SYNC), [
        'name', 'opportunityType', 'amount', 'currency', 'pricingStatus', 'winRate', 'sourceSystem',
        'sourceId', 'sourceVersion', 'occurredAt',
      ]),
      ...owned(initialFrom(CRM_OPPORTUNITY_SYNC), [
        'stage', 'nextAction', 'nextActionDue', 'confirmationState',
      ]),
      ...owned(MDN_OWNED, [
        'salesFollowUpOwned', 'recordedAt', 'updatedAt', 'pipelineTrack', 'lastMlComputeInvocationId',
        'mlPriorityScore', 'mlEngagementProb', 'mlCommercialSegment', 'mlModelArtifactDigest', 'mlScoredAt',
      ]),
    },
  },
  CommunicationIntake: {
    represents: '采集到的一条外部沟通线索。',
    identity: '由沟通采集管道按渠道消息生成，全部是来源对象。',
    sourceObject: { always: true },
    idSuggestions: ['ownerPersonId', 'matchedOrganizationId', 'matchedOpportunityId'],
    fields: {
      ...owned(fromSource('CommIntakeSource'), [
        'name', 'channel', 'confidence', 'projectKey', 'peerLabel', 'peerFingerprint', 'topicSummary',
        'classifierMode', 'dataScope', 'targetOpportunityRevision', 'triageReason', 'sourceSystem',
        'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState', 'direction', 'threadRef',
        'lastOutboundAt', 'lastInboundAt', 'replyState', 'collateralIntent', 'ownerPersonId',
        'matchedOrganizationId', 'matchedOpportunityId',
      ]),
      ...owned(initialFrom('CommIntakeSource'), [
        'triageState', 'relationshipClass', 'sellerSide', 'actionableSales', 'proposedNextAction',
      ]),
      ...owned(MDN_OWNED, [
        'triageOutcome', 'resultObjectType', 'resultObjectId', 'peerRelation', 'messageIntent',
        'aipConsultationStatus', 'aipRecommendedDisposition', 'aipConsultationSummary',
        'aipConfidence', 'aipModel', 'recordedAt', 'updatedAt', 'lastMlComputeInvocationId',
        'mlPriorityScore', 'mlCalibratedProbability', 'mlRecommendedTriageLane', 'mlModelArtifactDigest',
        'mlScoredAt',
      ]),
    },
  },
  Evidence: {
    represents: '一条证据记录。',
    identity: '会议纪要 ev-min-、ev-cal- 与增长归因 ev-funnel- 由数据源写入；其余由操作派生。',
    sourceObject: {
      idPrefixes: ['ev-min-', 'ev-cal-', 'ev-funnel-'],
      writerByPrefix: { 'ev-funnel-': 'GrowthFunnelAttributionSource' },
    },
    idLinks: {
      matchedOrganizationId: { link: 'EvidenceOrganization', end: 'organization', target: 'Organization' },
      matchedOpportunityId: { link: 'EvidenceOpportunity', end: 'opportunity', target: 'Opportunity' },
    },
    fields: {
      ...owned(fromSources('MeetingMinutesSource', 'GrowthFunnelAttributionSource'), [
        'name', 'kind', 'sourceRef', 'sourceVersion', 'occurredAt', 'recordedAt', 'sourceSystem', 'sourceId',
        'confirmationState', 'notes', 'matchedOpportunityId',
      ]),
      ...owned(MDN_OWNED, [
        'leadProcessing', 'salesFollowUp', 'salesTargetRevision', 'salesFollowUpApplied', 'salesProjectKey',
        'updatedAt', 'followThroughSummary',
      ]),
      ...owned(initialFrom('MeetingMinutesSource'), ['meetingFollowThroughStatus']),
      ...owned(fromSource('MeetingMinutesSource'), ['matchedOrganizationId', 'relationshipReview']),
    },
  },
  ScheduleEvent: {
    represents: '公司日历上的一个行程。',
    identity: '由日历管道按 dedupeKey 写入，全部是来源对象。',
    sourceObject: { always: true },
    idLinks: {
      ownerPersonId: { link: 'ScheduleEventOwner', end: 'ownerPerson', target: 'Person' },
      matchedOrganizationId: { link: 'ScheduleEventOrganization', end: 'organization', target: 'Organization' },
      matchedOpportunityId: { link: 'ScheduleEventOpportunity', end: 'opportunity', target: 'Opportunity' },
    },
    fields: {
      ...owned(fromSource('ScheduleEventSource'), [
        'name', 'eventKind', 'startAt', 'endAt', 'location', 'agendaSummary', 'sourceChannel', 'dataScope',
        'dedupeKey', 'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState',
        'ownerPersonId', 'matchedOrganizationId', 'matchedOpportunityId', 'relationshipReview',
      ]),
      ...owned(initialFrom('ScheduleEventSource'), [
        'status', 'externalCalendarProvider', 'externalCalendarId', 'externalCalendarEventId', 'calendarSyncState',
      ]),
      ...owned(MDN_OWNED, ['recordedAt', 'updatedAt']),
    },
  },
  WebPage: {
    represents: '官网上的一个页面。',
    identity: '页面 ID 由语言与路径派生；站点巡检和 GSC 共同写入，MDN 也可登记。',
    sourceObject: { always: true },
    fields: {
      ...owned(fromSources('WebPageSiteCrawlSource', 'WebPageGscSyncSource'), [
        'name', 'url', 'path', 'locale', 'pageRole', 'contentIdentity', 'dataScope', 'sourceSystem',
        'sourceId', 'sourceVersion', 'occurredAt',
      ]),
      ...owned(fromSources('WebPageGscSyncSource', 'WebPageSiteCrawlSource'), ['indexStatus']),
      ...owned(fromSource('WebPageSiteCrawlSource'), ['canonicalOk', 'hreflangOk', 'httpStatus', 'httpObservedAt', 'htmlSignalsMeasured', 'httpLatencyMs']),
      ...owned(MDN_OWNED, ['deployedSha', 'observationWindowEnd', 'recordedAt', 'updatedAt', 'confirmationState']),
      ...owned(fromSource('WebPageGscSyncSource'), [
        'lastCrawlAt', 'gscImpressions7d', 'gscClicks7d', 'gscAvgPosition7d', 'gscImpressions28d',
      ]),
    },
  },
  BuyerIntentCluster: {
    represents: '一个买家意图与 Query Fan-Out 词簇。',
    identity: '既有 84 词簇由 RegisterBuyerIntentCluster 登记（intent-A01..D20），候选簇由三源刷新管道生成（intent-cand-<locale>-<hash8>）。',
    sourceObject: { always: true },
    fields: {
      ...owned(fromSource('BuyerIntentClusterRefreshSource'), [
        'searchVolumeStatus', 'fanOutQueries', 'latestGeoCitationGapSummary', 'gscMetricsSummary',
        'gscImpressions7d', 'gscClicks7d', 'gscImpressions28d', 'gscClicks28d', 'gscAvgPosition28d',
        'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt',
      ]),
      ...owned(initialFrom('BuyerIntentClusterRefreshSource'), [
        'clusterCode', 'name', 'buyerQuestion', 'locale', 'intentType', 'priority',
        'evidenceOrigin', 'dataScope', 'confirmationState',
      ]),
      ...owned(MDN_OWNED, ['recordedAt', 'updatedAt']),
    },
  },
  FeishuTaskCompletionSignal: {
    represents: '飞书任务完成的回执信号。',
    identity: '由飞书任务管道按事件摘要写入，全部是来源对象。',
    sourceObject: { always: true },
    fields: {
      ...owned(fromSource('FeishuTaskCompletionSource'), ['name', 'taskGuid', 'workItemId', 'eventDigest']),
    },
  },
});

/** 负责方（source / sources / initial / mdn）；规则未覆盖的类型或字段返回 undefined。 */
export function fieldOwner(type, field) {
  const rule = Object.hasOwn(FIELD_AUTHORITY, type) ? FIELD_AUTHORITY[type] : undefined;
  return rule && Object.hasOwn(rule.fields, field) ? rule.fields[field] : undefined;
}

/** 写入违反字段权威时抛出：type/field 指出被拒绝的字段，writer 是负责它的写入方（MDN 字段为 'MDN'）。 */
export class FieldAuthorityError extends Error {
  constructor(message, { type, field, writer } = {}) {
    super(message);
    this.name = 'FieldAuthorityError';
    this.type = type;
    this.field = field;
    this.writer = writer;
  }
}

/** 对象是否由来源（数据源或 CRM 同步）创建；MDN 登记的对象返回 false。 */
export function isSourceObject(type, id, properties = {}) {
  const rule = Object.hasOwn(FIELD_AUTHORITY, type) ? FIELD_AUTHORITY[type] : undefined;
  if (!rule) return false;
  const { always, idPrefixes, sourceSystem } = rule.sourceObject;
  if (always) return true;
  if (idPrefixes) return typeof id === 'string' && idPrefixes.some(prefix => id.startsWith(prefix));
  if (sourceSystem) return properties?.sourceSystem === sourceSystem;
  return false;
}

/**
 * 由规则推导引擎的编辑冲突策略：来源字段取最新值（下一次同步覆盖 MDN 内部的旧改动），
 * initial 字段 MDN 改过即保留，多来源字段写明优先级。商机没有数据源，引擎策略对它不起作用，不在此列。
 */
export function deriveEditPolicies() {
  const policies = [];
  for (const [type, rule] of Object.entries(FIELD_AUTHORITY)) {
    const owners = Object.values(rule.fields);
    const writers = owners.flatMap(owner => (owner.kind === 'sources' ? owner.writers : owner.writer ? [owner.writer] : []));
    if (!writers.some(writer => writer !== CRM_OPPORTUNITY_SYNC)) continue;
    const propertyPolicies = {};
    const sourcePriorities = {};
    for (const [field, owner] of Object.entries(rule.fields)) {
      if (owner.kind === 'initial') propertyPolicies[field] = 'user_wins';
      if (owner.kind === 'sources') sourcePriorities[field] = [...owner.writers];
    }
    policies.push({ type, policy: 'latest_value', propertyPolicies, sourcePriorities });
  }
  return policies;
}

// ---------------------------------------------------------------------------
// 字段权威守卫：每个编辑函数写入上面 9 类对象时都经过这里，越权写入抛出 FieldAuthorityError。
// ---------------------------------------------------------------------------

const MDN_WRITER = 'MDN';
const ISO_DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

function stableJsonValue(value) {
  if (Array.isArray(value)) return `[${value.map(item => stableJsonValue(item ?? null)).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).filter(key => value[key] !== undefined).sort();
    return `{${keys.map(key => `${JSON.stringify(key)}:${stableJsonValue(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** 写入的值是否确实改变了字段：同一时刻的另一种写法、只是顺序不同的字符串数组都不算改变。 */
function fieldValueChanged(before, after) {
  const empty = value => value === undefined || value === null;
  if (empty(before) || empty(after)) return empty(before) !== empty(after);
  if (typeof before === 'string' && typeof after === 'string' && ISO_DATE_TIME_RE.test(before) && ISO_DATE_TIME_RE.test(after)) {
    return Date.parse(before) !== Date.parse(after);
  }
  const isStringArray = value => Array.isArray(value) && value.every(item => typeof item === 'string');
  if (isStringArray(before) && isStringArray(after)) {
    return stableJsonValue([...before].sort()) !== stableJsonValue([...after].sort());
  }
  return stableJsonValue(before) !== stableJsonValue(after);
}

const writerOf = owner => (owner.kind === 'sources' ? owner.writers[0] : owner.writer);

function sourceFieldError(type, field, owner) {
  const writer = writerOf(owner);
  const { label, changeVia } = FIELD_AUTHORITY_WRITERS[writer];
  return new FieldAuthorityError(`${type}.${field} 由${label}负责，MDN 内部不能修改。${changeVia}`, { type, field, writer });
}

function crmSyncFieldError(type, field) {
  return new FieldAuthorityError(`${type}.${field} 由 MDN 负责，CRM 同步不能修改。`, { type, field, writer: MDN_WRITER });
}

function sourceCreateError(type, id) {
  const { sourceObject } = FIELD_AUTHORITY[type];
  const byPrefix = Object.entries(sourceObject.writerByPrefix ?? {}).find(([prefix]) => String(id).startsWith(prefix));
  const writer = byPrefix?.[1] ?? writerOf(fieldOwner(type, 'sourceSystem') ?? fieldOwner(type, 'name'));
  return new FieldAuthorityError(`${type} ${id} 属于${FIELD_AUTHORITY_WRITERS[writer].label}，MDN 内部不能创建。`, { type, writer });
}

async function checkFieldAuthorityEdit(graph, objectRef, patch, { crmSync }) {
  const { type, id } = objectRef ?? {};
  if (!Object.hasOwn(FIELD_AUTHORITY, type)) return;
  const definedPatch = Object.fromEntries(Object.entries(patch ?? {}).filter(([, value]) => value !== undefined));
  const before = (await graph.read(objectRef)).properties ?? {};
  const changed = Object.keys(definedPatch)
    .filter(field => field !== 'updatedAt' && fieldValueChanged(before[field], definedPatch[field]));
  if (changed.length === 0) return;

  if (!isSourceObject(type, id, before)) {
    // MDN 登记的对象由 MDN 维护；只是不能写入让它变成来源对象的判定依据。
    if (isSourceObject(type, id, { ...before, ...definedPatch })) {
      throw sourceFieldError(type, 'sourceSystem', fieldOwner(type, 'sourceSystem'));
    }
    if (crmSync) throw crmSyncFieldError(type, changed[0]);
    return;
  }

  for (const field of changed) {
    const owner = fieldOwner(type, field) ?? MDN_OWNED;
    const sourceOwned = owner.kind === 'source' || owner.kind === 'sources';
    if (type === 'Opportunity') {
      // 商机没有数据源：CRM 字段只归 CRM 同步写入，MDN 字段 CRM 同步不能改。
      if (sourceOwned && !crmSync) throw sourceFieldError(type, field, owner);
      if (!sourceOwned && crmSync) throw crmSyncFieldError(type, field);
    } else if (sourceOwned) {
      throw sourceFieldError(type, field, owner);
    }
  }
}

function checkFieldAuthorityCreate(objectRef, properties, { crmSync }) {
  const { type, id } = objectRef ?? {};
  if (!Object.hasOwn(FIELD_AUTHORITY, type) || !isSourceObject(type, id, properties)) return;
  if (type === 'WebPage' || type === 'BuyerIntentCluster') return; // 站点页面与买家意图词簇允许 MDN 登记
  if (type === 'ScheduleEvent' && String(id).startsWith('sched-intake-') && properties?.status === 'tentative') {
    return; // 沟通会诊允许创建待确认约见行程
  }
  if (type === 'Opportunity' && crmSync) return; // CRM 商机由 CRM 同步创建
  throw sourceCreateError(type, id);
}

function guardGraph(graph, scope) {
  return new Proxy(graph, {
    get(target, property) {
      if (property === 'edit') {
        return async (objectRef, revision, patch, ...rest) => {
          await checkFieldAuthorityEdit(target, objectRef, patch, scope);
          return target.edit(objectRef, revision, patch, ...rest);
        };
      }
      if (property === 'create') {
        return async (objectRef, properties, ...rest) => {
          checkFieldAuthorityCreate(objectRef, properties, scope);
          return target.create(objectRef, properties, ...rest);
        };
      }
      if (property === 'createBatch' && typeof target.createBatch === 'function') {
        return async (items, ...rest) => {
          for (const item of items) checkFieldAuthorityCreate(item?.ref, item?.properties, scope);
          return target.createBatch(items, ...rest);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** 包装编辑函数：交给写入回调的 graph 先按字段权威检查 edit/create/createBatch。读函数原样调用。 */
function withFieldAuthority(name, fn) {
  return (input, context) => {
    if (typeof context?.edit !== 'function') return fn(input, context);
    const scope = {
      crmSync: context.principal?.clientId === CRM_SYNC_CLIENT_ID && CRM_SYNC_ACTIONS.has(name),
    };
    return fn(input, {
      ...context,
      edit: (result, write) => context.edit(result, graph => write(guardGraph(graph, scope))),
    });
  };
}

function guarded(name, fn) {
  const wrapped = withScenarioEvaluation(withFieldAuthority(name, fn));
  wrapped.fieldAuthority = true;
  return wrapped;
}

// ---------------------------------------------------------------------------
// Shared Graph & Utility Helpers
// ---------------------------------------------------------------------------

const ref = (type, id) => ({ type, id });
const link = (graph, type, from, to) => graph.link({ type, from, to });
const linkBatch = (graph, edges) => {
  const valid = edges.filter(Boolean);
  if (!valid.length) return Promise.resolve();
  if (typeof graph.linkBatch === 'function') return graph.linkBatch(valid);
  return valid.reduce((chain, edge) => chain.then(() => graph.link(edge)), Promise.resolve());
};
const createBatch = (graph, items) => {
  const valid = items.filter(Boolean);
  if (!valid.length) return Promise.resolve();
  if (typeof graph.createBatch === 'function') return graph.createBatch(valid);
  return valid.reduce((chain, item) => chain.then(() => graph.create(item.ref, item.properties)), Promise.resolve());
};
const actorId = context => context.principal.clientId ?? context.principal.owner;
const SCENARIO_EVAL_TIMESTAMP = '2026-01-01T00:00:00.000Z';
const functionScope = new AsyncLocalStorage();
const nowIso = context =>
  context?.scenarioEvaluation || functionScope.getStore()?.scenarioEvaluation
    ? SCENARIO_EVAL_TIMESTAMP
    : new Date().toISOString();

async function allOrSerial(tasks) {
  if (functionScope.getStore()?.scenarioEvaluation) {
    const out = [];
    for (const task of tasks) out.push(await task());
    return out;
  }
  return Promise.all(tasks.map(task => task()));
}

function withScenarioEvaluation(fn) {
  const wrapped = (input, context) => {
    const inEval = Boolean(context?.scenarioEvaluation);
    const scope = { scenarioEvaluation: inEval, follows: followGroup() };
    const nextContext =
      inEval && typeof context?.edit === 'function'
        ? {
            ...context,
            edit: (result, write) =>
              context.edit(result, graph => functionScope.run(scope, () => write(graph))),
          }
        : context;
    return functionScope.run(scope, () => fn(input, nextContext));
  };
  wrapped.scenarioEvaluation = true;
  return wrapped;
}

function compact(fields) {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

function withCreateTimestamps(fields) {
  const ts = nowIso();
  return compact({
    ...fields,
    recordedAt: fields.recordedAt ?? ts,
    updatedAt: fields.updatedAt ?? ts,
  });
}

function withUpdatedAt(fields) {
  return compact({ ...fields, updatedAt: nowIso() });
}

function dedupeStrings(values = []) {
  return [...new Set(values.filter(v => typeof v === 'string' && v.length > 0))].sort();
}

export function mergeOrganizationAliases(target, sources) {
  return dedupeStrings([
    ...(target.mergedAliases ?? []),
    ...sources.flatMap(source => [source.name, ...(source.aliases ?? []), ...(source.mergedAliases ?? [])]),
  ]).filter(name => name !== target.name).slice(0, 200);
}

function dedupeRefs(refs = []) {
  const seen = new Set();
  const out = [];
  for (const r of refs) {
    if (!r) continue;
    const key = `${r.type}:${r.id}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(r);
    }
  }
  return out;
}

function summaryKey({ sourceInstallation, sourceOntology, sourceObjectId, summaryVersion }) {
  return `${sourceInstallation}::${sourceOntology}::${sourceObjectId}::${summaryVersion}`;
}

function deterministicSummaryId(keyStr) {
  return 'ps-' + createHash('sha256').update(keyStr).digest('hex').slice(0, 24);
}

async function readIfExists(objects, targetRef) {
  try {
    return await objects.read(targetRef);
  } catch (error) {
    if (error?.name === 'NotFound' || error?.status === 404 || /unavailable/i.test(String(error?.message))) {
      return null;
    }
    throw error;
  }
}

async function replaceSingleLinkProjected(graph, linkType, navName, fromRef, nextTargetRef) {
  if (!nextTargetRef) return;
  const [exists] = await graph.queryAll({
    type: nextTargetRef.type,
    where: { id: nextTargetRef.id },
    select: ['id'],
  });
  if (!exists) {
    throw new Error(`Link target not found: ${nextTargetRef.type}:${nextTargetRef.id}`);
  }
  const existing = await graph.queryAll({
    type: nextTargetRef.type,
    from: { object: fromRef, link: navName },
    select: ['id'],
  });
  for (const prev of existing) {
    if (prev.ref.type === nextTargetRef.type && prev.ref.id === nextTargetRef.id) return;
    await graph.unlink({ type: linkType, from: fromRef, to: prev.ref });
  }
  await link(graph, linkType, fromRef, nextTargetRef);
}

async function replaceSingleLink(graph, linkType, navName, fromRef, nextTargetRef) {
  if (!nextTargetRef) return;
  await graph.read(nextTargetRef);
  const existing = await graph.follow(fromRef, navName);
  for (const prev of existing) {
    if (prev.ref.type === nextTargetRef.type && prev.ref.id === nextTargetRef.id) return;
    await graph.unlink({ type: linkType, from: fromRef, to: prev.ref });
  }
  await link(graph, linkType, fromRef, nextTargetRef);
}

async function ensureManyLinks(graph, linkType, navName, fromRef, targetRefs) {
  const deduped = dedupeRefs(targetRefs);
  if (!deduped.length) return;
  const existing = await graph.follow(fromRef, navName);
  const existingKeys = new Set(existing.map(item => `${item.ref.type}:${item.ref.id}`));
  const edges = [];
  for (const target of deduped) {
    await graph.read(target);
    if (!existingKeys.has(`${target.type}:${target.id}`)) {
      edges.push({ type: linkType, from: fromRef, to: target });
    }
  }
  await linkBatch(graph, edges);
}

async function replaceManyLinks(graph, linkType, navName, fromRef, targetRefs) {
  const desired = dedupeRefs(targetRefs);
  const desiredKeys = new Set(desired.map(item => `${item.type}:${item.id}`));
  for (const target of desired) {
    await graph.read(target);
  }
  const existing = await graph.follow(fromRef, navName);
  const existingKeys = new Set(existing.map(item => `${item.ref.type}:${item.ref.id}`));
  for (const prev of existing) {
    const key = `${prev.ref.type}:${prev.ref.id}`;
    if (!desiredKeys.has(key)) {
      await graph.unlink({ type: linkType, from: fromRef, to: prev.ref });
    }
  }
  const edges = [];
  for (const target of desired) {
    const key = `${target.type}:${target.id}`;
    if (!existingKeys.has(key)) {
      edges.push({ type: linkType, from: fromRef, to: target });
    }
  }
  await linkBatch(graph, edges);
}

function buildEvidenceItem(id, name, kind, source) {
  const evidence = ref('Evidence', id);
  const ts = nowIso();
  return {
    ref: evidence,
    properties: compact({
      id,
      name,
      kind,
      ...source,
      recordedAt: ts,
      updatedAt: ts,
    }),
  };
}

async function addEvidence(graph, id, name, kind, source) {
  const item = buildEvidenceItem(id, name, kind, source);
  await graph.create(item.ref, item.properties);
  return item.ref;
}

// 同一次函数调用的必需关联共用四个名额。场景评估仍由 allOrSerial 串行读取。
function followGroup() {
  return { active: 0, waiting: [] };
}

function stopFollows(group, error) {
  group.failure ??= { error };
  for (const waiter of group.waiting.splice(0)) waiter.reject(group.failure.error);
  throw group.failure.error;
}

async function limitedFollow(group, read, checkedRows) {
  if (group.failure) throw group.failure.error;
  if (group.active < 4) group.active++;
  else await new Promise((resolve, reject) => group.waiting.push({ resolve, reject }));
  try {
    // 成功释放名额与恢复执行之间，另一条并行读取可能已经失败。
    if (group.failure) throw group.failure.error;
    return checkedRows(await read());
  } catch (error) {
    stopFollows(group, error);
  } finally {
    const next = group.waiting.shift();
    if (next) next.resolve();
    else group.active--;
  }
}

async function batchFollow(
  objects, items, linkName, strict = false, group = functionScope.getStore()?.follows ?? followGroup(),
) {
  function checkedRows(rows) {
    if (strict && (!Array.isArray(rows) || rows.some(item => !item?.ref?.id || !item.properties))) {
      throw new Error(`Incomplete Ontology link read: ${linkName}`);
    }
    return rows ?? [];
  }
  const result = new Map();
  if (!items.length) return result;
  const unique = dedupeRefs(items.map(item => item.ref ?? item));
  if (group.failure) throw group.failure.error;
  if (typeof objects.linkedTargets === 'function') {
    try {
      const map = await objects.linkedTargets(unique, linkName);
      if (map) {
        const values = [...map.values()];
        for (let i = 0; i < unique.length; i += 1) {
          result.set(unique[i].id, checkedRows(values[i]));
        }
        return result;
      }
    } catch (error) {
      stopFollows(group, error);
    }
  }
  const followed = await allOrSerial(unique.map(r => () =>
    limitedFollow(group, () => objects.follow(r, linkName), checkedRows)));
  for (let i = 0; i < unique.length; i += 1) {
    result.set(unique[i].id, followed[i]);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Core Delivery Actions & Guards
// ---------------------------------------------------------------------------

function registerProject(input, context) {
  const {
    clientOrganization,
    originOpportunity,
    businessOwnerOrg,
    primaryOwnerPerson,
    commissionerOrg,
    executorOrg,
    ...fields
  } = input;
  const project = ref('Project', fields.id);
  const properties = withCreateTimestamps({
    dataScope: 'company_internal',
    ipReusePolicy: 'undetermined',
    commercialStage: 'uncontracted',
    deliveryStage: 'in_progress',
    deploymentStage: 'not_applicable',
    acceptanceStage: 'not_started',
    billingStage: 'not_applicable',
    ...fields,
  });
  return context.edit(project, async graph => {
    await graph.read(businessOwnerOrg);
    await graph.read(primaryOwnerPerson);
    if (clientOrganization) await graph.read(clientOrganization);
    if (originOpportunity) await graph.read(originOpportunity);
    if (commissionerOrg) await graph.read(commissionerOrg);
    if (executorOrg) await graph.read(executorOrg);
    await graph.create(project, properties);
    await linkBatch(graph, [
      { type: 'ProjectBusinessOwnerOrg', from: project, to: businessOwnerOrg },
      { type: 'ProjectPrimaryOwnerPerson', from: project, to: primaryOwnerPerson },
      clientOrganization && { type: 'ProjectOrganization', from: project, to: clientOrganization },
      originOpportunity && { type: 'ProjectOpportunity', from: project, to: originOpportunity },
      commissionerOrg && { type: 'ProjectCommissionerOrg', from: project, to: commissionerOrg },
      executorOrg && { type: 'ProjectExecutorOrg', from: project, to: executorOrg },
    ]);
  });
}

function updateProjectDimensions({
  project,
  expectedRevision,
  clientOrganization,
  originOpportunity,
  businessOwnerOrg,
  primaryOwnerPerson,
  commissionerOrg,
  executorOrg,
  ...updates
}, context) {
  const patch = compact(updates);
  return context.edit(project, async graph => {
    if (patch.deliveryStage !== undefined) {
      const current = await graph.read(project);
      if (
        ['delivered', 'cancelled'].includes(current.properties.deliveryStage) &&
        patch.deliveryStage !== current.properties.deliveryStage
      ) {
        throw new Error(`项目当前处于终态 ${current.properties.deliveryStage}，禁止重新变更为 ${patch.deliveryStage}`);
      }
    }
    await graph.edit(project, expectedRevision, withUpdatedAt(patch));
    await replaceSingleLink(graph, 'ProjectOrganization', 'clientOrganization', project, clientOrganization);
    await replaceSingleLink(graph, 'ProjectOpportunity', 'originOpportunity', project, originOpportunity);
    await replaceSingleLink(graph, 'ProjectBusinessOwnerOrg', 'businessOwnerOrg', project, businessOwnerOrg);
    await replaceSingleLink(graph, 'ProjectPrimaryOwnerPerson', 'primaryOwnerPerson', project, primaryOwnerPerson);
    await replaceSingleLink(graph, 'ProjectCommissionerOrg', 'commissionerOrg', project, commissionerOrg);
    await replaceSingleLink(graph, 'ProjectExecutorOrg', 'executorOrg', project, executorOrg);
  });
}

function recordCommitment({ project, criterion, scopeEvidence, ownerPerson, recipientOrg, ...fields }, context) {
  if (fields.confirmationState === 'provisional') {
    throw new Error('未确认请求（confirmationState=provisional）不可直接记为正式 Commitment，请改记为 WorkItem 或升级 Decision Hub');
  }
  const commitment = ref('Commitment', fields.id);
  const standard = ref('AcceptanceCriterion', fields.id);
  return context.edit(commitment, async graph => {
    await graph.read(ownerPerson);
    await graph.read(recipientOrg);
    const sourceItem = buildEvidenceItem('scope:' + fields.id, '范围确认来源', 'confirmed_scope', scopeEvidence);
    await createBatch(graph, [
      { ref: commitment, properties: withCreateTimestamps({ ...fields, state: 'open' }) },
      { ref: standard, properties: { id: standard.id, name: '约定验收标准', requirement: criterion } },
      sourceItem,
    ]);
    await linkBatch(graph, [
      { type: 'CommitmentProject', from: commitment, to: project },
      { type: 'CriterionCommitment', from: standard, to: commitment },
      { type: 'CommitmentScopeEvidence', from: commitment, to: sourceItem.ref },
      { type: 'CommitmentOwnerPerson', from: commitment, to: ownerPerson },
      { type: 'CommitmentRecipientOrg', from: commitment, to: recipientOrg },
    ]);
  });
}

const COMMITMENT_TERMINAL_STATES = new Set(['fulfilled', 'cancelled']);

async function canAddAcceptanceCriterion({ commitment }, { objects }) {
  const { properties } = await objects.read(commitment);
  return !COMMITMENT_TERMINAL_STATES.has(properties.state);
}

function addAcceptanceCriterion({ commitment, id, name, requirement }, context) {
  const criterion = ref('AcceptanceCriterion', id);
  return context.edit(criterion, async graph => {
    await graph.create(criterion, { id, name, requirement });
    await link(graph, 'CriterionCommitment', criterion, commitment);
  });
}

async function canUpdateCommitmentMetadata({ commitment }, { objects }) {
  const { properties } = await objects.read(commitment);
  return !COMMITMENT_TERMINAL_STATES.has(properties.state);
}

function updateCommitmentMetadata({ commitment, expectedRevision, ownerPerson, recipientOrg, ...updates }, context) {
  const patch = compact(updates);
  return context.edit(commitment, async graph => {
    const current = await graph.read(commitment);
    if (COMMITMENT_TERMINAL_STATES.has(current.properties.state)) {
      throw new Error(`承诺当前处于终态 ${current.properties.state}，禁止修改`);
    }
    await graph.edit(commitment, expectedRevision, withUpdatedAt(patch));
    await replaceSingleLink(graph, 'CommitmentOwnerPerson', 'ownerPerson', commitment, ownerPerson);
    await replaceSingleLink(graph, 'CommitmentRecipientOrg', 'recipientOrg', commitment, recipientOrg);
  });
}

async function canCancelCommitment({ commitment, decision }, { objects }) {
  const row = await objects.read(commitment);
  if (COMMITMENT_TERMINAL_STATES.has(row.properties.state)) return false;
  if (decision) {
    const dec = await readIfExists(objects, decision);
    if (!dec || dec.properties.status !== 'decided') return false;
  }
  return true;
}

function cancelCommitment({ commitment, expectedRevision, reason, decision }, context) {
  return context.edit(commitment, async graph => {
    const current = await graph.read(commitment);
    if (COMMITMENT_TERMINAL_STATES.has(current.properties.state)) {
      throw new Error(`承诺当前已处于终态 ${current.properties.state}，不可重复取消`);
    }
    if (decision) {
      const dec = await graph.read(decision);
      if (dec.properties.status !== 'decided') throw new Error('关联治理决定尚未处于 decided 状态');
    }
    const cleanReason = String(reason ?? '').trim();
    const prevDue = String(current.properties.dueCondition ?? '').trim();
    const nextDue = (`[已取消] ${cleanReason}` + (prevDue ? `（原条件：${prevDue}）` : '')).slice(0, 2000);
    await graph.edit(commitment, expectedRevision, withUpdatedAt({
      state: 'cancelled',
      dueCondition: nextDue,
    }));
  });
}

const deliveryId = (commitment, version) => commitment.id + ':' + version;

async function canSubmitDeliverable({ commitment }, { objects }) {
  const { properties } = await objects.read(commitment);
  return ['open', 'needs_changes'].includes(properties.state);
}

function submitDeliverable({ commitment, expectedRevision, version, name, artifactRef, verification }, context) {
  const delivery = ref('DeliverableVersion', deliveryId(commitment, version));
  return context.edit(delivery, async graph => {
    await graph.edit(commitment, expectedRevision, withUpdatedAt({ state: 'in_review' }));
    const sourceItem = buildEvidenceItem('verification:' + delivery.id, '版本内部验证', 'internal_verification', verification);
    await createBatch(graph, [
      { ref: delivery, properties: { id: delivery.id, name, artifactRef, version, submittedAgainstRevision: expectedRevision } },
      sourceItem,
    ]);
    await linkBatch(graph, [
      { type: 'DeliveryCommitment', from: delivery, to: commitment },
      { type: 'DeliveryVerification', from: delivery, to: sourceItem.ref },
    ]);
    await replaceSingleLink(graph, 'CommitmentCurrentDelivery', 'currentDelivery', commitment, delivery);
  });
}

async function canRecordAcceptance({ commitment, delivery, decisionEvidence, criterion }, { objects }) {
  const { properties } = await objects.read(commitment);
  if (properties.state !== 'in_review') return false;
  const [currentDelivery] = await objects.follow(commitment, 'currentDelivery');
  if (!currentDelivery || currentDelivery.ref.id !== delivery.id) return false;
  if (criterion) {
    const criterionObj = await readIfExists(objects, criterion);
    if (!criterionObj) return false;
    const [linkedCommitment] = await objects.follow(criterion, 'commitment');
    if (!linkedCommitment || linkedCommitment.ref.id !== commitment.id) return false;
  }
  const [verification] = await objects.follow(delivery, 'verification');
  return Boolean(verification && (
    decisionEvidence.sourceRef !== verification.properties.sourceRef ||
    decisionEvidence.sourceVersion !== verification.properties.sourceVersion
  ));
}

function recordAcceptance({
  commitment,
  expectedRevision,
  delivery,
  result,
  authorityBasis,
  decisionEvidence,
  criterion,
  reviewerPerson,
}, context) {
  const review = ref('AcceptanceReview', delivery.id);
  return context.edit(review, async graph => {
    await graph.read(reviewerPerson);
    let targetCriterionRef = criterion;
    if (!targetCriterionRef) {
      const criteria = await graph.follow(commitment, 'criteria');
      if (!criteria.length) throw new Error('找不到承诺的验收标准');
      targetCriterionRef = criteria[0].ref;
    } else {
      await graph.read(targetCriterionRef);
    }
    await graph.edit(commitment, expectedRevision, withUpdatedAt({
      state: result === 'accepted' ? 'fulfilled' : 'needs_changes',
    }));
    const sourceItem = buildEvidenceItem('decision:' + delivery.id, '验收记录来源', 'acceptance_decision', decisionEvidence);
    await createBatch(graph, [
      {
        ref: review,
        properties: {
          id: review.id,
          name: '交付验收结论',
          result,
          authorityBasis,
          recordedBy: actorId(context),
        },
      },
      sourceItem,
    ]);
    await linkBatch(graph, [
      { type: 'ReviewDelivery', from: review, to: delivery },
      { type: 'ReviewCriterion', from: review, to: targetCriterionRef },
      { type: 'ReviewEvidence', from: review, to: sourceItem.ref },
      { type: 'ReviewReviewerPerson', from: review, to: reviewerPerson },
    ]);
  });
}

// ---------------------------------------------------------------------------
// CRM Master Entities: Manual Registration, Profile Editing, Link-Only Sync & Merge
// ---------------------------------------------------------------------------

async function canRegisterOrganization({ id }) {
  return !hasReservedCrmPrefix(id);
}

function registerOrganization(input, context) {
  const organization = ref('Organization', input.id);
  const aliases = input.aliases ? dedupeStrings(input.aliases) : undefined;
  return context.edit(organization, graph =>
    graph.create(organization, withCreateTimestamps({ ...input, ...(aliases ? { aliases } : {}) })),
  );
}

async function canUpdateOrganizationProfile({ organization }, { objects }) {
  const { properties } = await objects.read(organization);
  return !['superseded', 'revoked'].includes(properties.confirmationState);
}

function updateOrganizationProfile({ organization, expectedRevision, aliases, mergedAliases, ...updates }, context) {
  const patch = compact({
    ...updates,
    ...(aliases ? { aliases: dedupeStrings(aliases) } : {}),
    ...(mergedAliases ? { mergedAliases: dedupeStrings(mergedAliases) } : {}),
  });
  return context.edit(organization, async graph => {
    if (patch.customerStatus !== undefined) {
      const current = await graph.read(organization);
      if (
        ['churned', 'disqualified'].includes(current.properties.customerStatus) &&
        patch.customerStatus !== current.properties.customerStatus
      ) {
        throw new Error(`组织当前处于终态 ${current.properties.customerStatus}，禁止直接变更为 ${patch.customerStatus}`);
      }
    }
    await graph.edit(organization, expectedRevision, withUpdatedAt(patch));
  });
}

async function canMergeOrganizations({ sourceOrganization, targetOrganization, decision }, { objects }) {
  if (sourceOrganization.id === targetOrganization.id) return false;
  const src = await objects.read(sourceOrganization);
  const dst = await objects.read(targetOrganization);
  const dec = await objects.read(decision);
  if (['superseded', 'revoked'].includes(src.properties.confirmationState)) return false;
  if (['superseded', 'revoked'].includes(dst.properties.confirmationState)) return false;
  return dec.properties.status === 'decided';
}

function mergeOrganizations({
  sourceOrganization,
  sourceExpectedRevision,
  targetOrganization,
  targetExpectedRevision,
  decision,
  targetOrgRole,
  notes,
}, context) {
  return context.edit(targetOrganization, async graph => {
    const src = await graph.read(sourceOrganization);
    const dst = await graph.read(targetOrganization);
    // 被合并组织的名称记入目标的 mergedAliases（MDN 维护），目标的 aliases 不动。
    const mergedAliases = mergeOrganizationAliases(dst.properties, [src.properties]);
    let targetPatch;
    if (isSourceObject('Organization', dst.ref.id, dst.properties)) {
      // CRM 组织的角色、合作字段和备注归 CRM：不再推算；调用方显式传入的值交给字段权威守卫判断。
      targetPatch = compact({ mergedAliases, orgRole: targetOrgRole, notes });
    } else {
      let resolvedRole = targetOrgRole;
      if (!resolvedRole && src.properties.orgRole !== dst.properties.orgRole) {
        const roles = new Set([src.properties.orgRole, dst.properties.orgRole]);
        if ((roles.has('partner') || roles.has('vendor')) && (roles.has('client') || roles.has('prospect'))) {
          resolvedRole = 'mixed';
        }
      }
      targetPatch = compact({
        mergedAliases,
        orgRole: resolvedRole,
        partnerType: dst.properties.partnerType ?? src.properties.partnerType,
        partnerStatus: dst.properties.partnerStatus ?? src.properties.partnerStatus,
        cooperationMode: dst.properties.cooperationMode ?? src.properties.cooperationMode,
        notes: notes ?? dst.properties.notes,
      });
    }
    await graph.edit(sourceOrganization, sourceExpectedRevision, withUpdatedAt({
      confirmationState: 'superseded',
    }));
    await graph.edit(targetOrganization, targetExpectedRevision, withUpdatedAt(targetPatch));
    await replaceSingleLink(graph, 'OrganizationMergedInto', 'mergedInto', sourceOrganization, targetOrganization);
    await replaceSingleLink(graph, 'OrganizationMergeDecision', 'mergeDecision', sourceOrganization, decision);
  });
}

async function canRegisterPerson({ id }) {
  return !hasReservedCrmPrefix(id);
}

function registerPerson({ organization, organizations, introducedBy, ...fields }, context) {
  const person = ref('Person', fields.id);
  const orgRefs = dedupeRefs([organization, ...(organizations ?? [])]);
  return context.edit(person, async graph => {
    for (const orgRef of orgRefs) await graph.read(orgRef);
    if (introducedBy) {
      if (introducedBy.id === person.id) throw new Error('联系人引荐人不能指向自身');
      await graph.read(introducedBy);
    }
    await graph.create(person, withCreateTimestamps(fields));
    await linkBatch(
      graph,
      [
        ...orgRefs.map(orgRef => ({ type: 'PersonOrganization', from: person, to: orgRef })),
        introducedBy && { type: 'PersonIntroducedByPerson', from: person, to: introducedBy },
      ],
    );
  });
}

async function canUpdatePersonProfile({ person }, { objects }) {
  const { properties } = await objects.read(person);
  return !['superseded', 'revoked'].includes(properties.confirmationState);
}

function updatePersonProfile({
  person,
  expectedRevision,
  addOrganizations,
  removeOrganizations,
  introducedBy,
  ...updates
}, context) {
  const patch = compact(updates);
  return context.edit(person, async graph => {
    if (introducedBy && introducedBy.id === person.id) {
      throw new Error('联系人引荐人不能指向自身');
    }
    await graph.edit(person, expectedRevision, withUpdatedAt(patch));
    if (addOrganizations?.length) {
      await ensureManyLinks(graph, 'PersonOrganization', 'organizations', person, addOrganizations);
    }
    if (removeOrganizations?.length) {
      for (const orgRef of dedupeRefs(removeOrganizations)) {
        await graph.unlink({ type: 'PersonOrganization', from: person, to: orgRef });
      }
    }
    await replaceSingleLink(graph, 'PersonIntroducedByPerson', 'introducedBy', person, introducedBy);
  });
}

async function canMergePersons({ sourcePerson, targetPerson, decision }, { objects }) {
  if (sourcePerson.id === targetPerson.id) return false;
  const src = await readIfExists(objects, sourcePerson);
  const dst = await readIfExists(objects, targetPerson);
  if (!src || !dst) return false;
  if (['superseded', 'revoked'].includes(src.properties.confirmationState)) return false;
  if (['superseded', 'revoked'].includes(dst.properties.confirmationState)) return false;
  if (decision) {
    const dec = await readIfExists(objects, decision);
    if (!dec || dec.properties.status !== 'decided') return false;
  }
  return true;
}

function mergePersons({
  sourcePerson,
  sourceExpectedRevision,
  targetPerson,
  targetExpectedRevision,
  decision,
  targetPersonCategory,
  notes,
}, context) {
  return context.edit(targetPerson, async graph => {
    if (sourcePerson.id === targetPerson.id) throw new Error('源联系人与目标联系人不能相同');
    const src = await graph.read(sourcePerson);
    const dst = await graph.read(targetPerson);
    if (['superseded', 'revoked'].includes(src.properties.confirmationState)) {
      throw new Error('源联系人已归并或作废，不可重复归并');
    }
    if (['superseded', 'revoked'].includes(dst.properties.confirmationState)) {
      throw new Error('目标联系人已归并或作废，不可作为主联系人');
    }
    if (decision) {
      const dec = await graph.read(decision);
      if (dec.properties.status !== 'decided') throw new Error('关联治理决定尚未处于 decided 状态');
    }
    const aliasPool = dedupeStrings([
      ...(dst.properties.mergedAliases ?? []),
      ...(src.properties.mergedAliases ?? []),
      src.properties.name,
    ].filter(a => a && a !== dst.properties.name));
    const resolvedCategory =
      targetPersonCategory ?? dst.properties.personCategory ?? src.properties.personCategory;
    const isCrmTarget = isSourceObject('Person', dst.ref.id, dst.properties);
    const targetPatch = compact({
      mergedAliases: aliasPool.length ? aliasPool : undefined,
      personCategory: resolvedCategory,
      ...(!isCrmTarget && notes ? { roleTitle: dst.properties.roleTitle ? `${dst.properties.roleTitle}；${notes}`.slice(0, 2000) : notes } : {}),
    });

    await graph.edit(sourcePerson, sourceExpectedRevision, withUpdatedAt({
      confirmationState: 'superseded',
    }));
    await graph.edit(targetPerson, targetExpectedRevision, withUpdatedAt(targetPatch));
    await replaceSingleLink(graph, 'PersonMergedInto', 'mergedInto', sourcePerson, targetPerson);
    if (decision) {
      await replaceSingleLink(graph, 'PersonMergeDecision', 'mergeDecision', sourcePerson, decision);
    }
    const srcOrgs = await graph.follow(sourcePerson, 'organizations').catch(() => []);
    if (srcOrgs.length) {
      await ensureManyLinks(graph, 'PersonOrganization', 'organizations', targetPerson, srcOrgs.map(o => o.ref));
    }
  });
}

async function canLinkCrmRelationships({
  person,
  organizations,
  introducedBy,
  opportunity,
  organization,
  primaryContact,
  referredByPerson,
}, { objects }) {
  const hasPersonOp = person !== undefined || organizations !== undefined || introducedBy !== undefined;
  if (hasPersonOp && (person === undefined || (organizations === undefined && introducedBy === undefined))) return false;
  if (person && introducedBy && person.id === introducedBy.id) return false;

  const hasOppOp =
    opportunity !== undefined ||
    organization !== undefined ||
    primaryContact !== undefined ||
    referredByPerson !== undefined;
  if (
    hasOppOp &&
    (opportunity === undefined ||
      (organization === undefined && primaryContact === undefined && referredByPerson === undefined))
  ) {
    return false;
  }

  if (!hasPersonOp && !hasOppOp) return false;

  const refsToCheck = dedupeRefs([
    person,
    ...(organizations ?? []),
    introducedBy,
    opportunity,
    organization,
    primaryContact,
    referredByPerson,
  ]);
  for (const r of refsToCheck) {
    if (!(await readIfExists(objects, r))) return false;
  }
  return true;
}

function linkCrmRelationships({
  person,
  organizations,
  introducedBy,
  opportunity,
  organization,
  primaryContact,
  referredByPerson,
}, context) {
  const anchor = person ?? opportunity;
  return context.edit(anchor, async graph => {
    if (person && (organizations !== undefined || introducedBy !== undefined)) {
      await graph.read(person);
      if (organizations !== undefined) {
        await replaceManyLinks(graph, 'PersonOrganization', 'organizations', person, organizations);
      }
      await replaceSingleLink(graph, 'PersonIntroducedByPerson', 'introducedBy', person, introducedBy);
    }
    if (opportunity) {
      await graph.read(opportunity);
      await replaceSingleLink(graph, 'OpportunityOrganization', 'organization', opportunity, organization);
      await replaceSingleLink(graph, 'OpportunityPrimaryContact', 'primaryContact', opportunity, primaryContact);
      await replaceSingleLink(graph, 'OpportunityReferredByPerson', 'referredByPerson', opportunity, referredByPerson);
    }
  });
}

const OPPORTUNITY_TYPE_TO_PIPELINE_TRACK = Object.freeze({
  sales: 'client_sales',
  partnership: 'partner_ecosystem',
  channel: 'partner_ecosystem',
  financing: 'fundraising_vc',
  recruiting: 'talent_recruiting',
  research: 'internal_other',
});

const PIPELINE_TRACK_TO_DEFAULT_OPPORTUNITY_TYPE = Object.freeze({
  client_sales: 'sales',
  partner_ecosystem: 'partnership',
  fundraising_vc: 'financing',
  talent_recruiting: 'recruiting',
  internal_other: 'research',
});

function normalizeOpportunityTaxonomy(fields, { isCrmSource = false } = {}) {
  const out = { ...fields };
  if (out.opportunityType && !out.pipelineTrack) {
    const derivedTrack = OPPORTUNITY_TYPE_TO_PIPELINE_TRACK[out.opportunityType];
    if (derivedTrack) out.pipelineTrack = derivedTrack;
  } else if (out.pipelineTrack && !out.opportunityType && !isCrmSource) {
    const derivedType = PIPELINE_TRACK_TO_DEFAULT_OPPORTUNITY_TYPE[out.pipelineTrack];
    if (derivedType) out.opportunityType = derivedType;
  }
  return out;
}

async function createOpportunity(graph, opportunity, fields, { organization, primaryContact, referredByPerson, ownerPerson }) {
  await graph.read(ownerPerson);
  if (organization) await graph.read(organization);
  if (primaryContact) await graph.read(primaryContact);
  if (referredByPerson) await graph.read(referredByPerson);
  const normalized = normalizeOpportunityTaxonomy(fields, {
    isCrmSource: isSourceObject('Opportunity', opportunity.id, fields),
  });
  await graph.create(opportunity, withCreateTimestamps(normalized));
  await linkBatch(graph, [
    { type: 'OpportunityOwnerPerson', from: opportunity, to: ownerPerson },
    organization && { type: 'OpportunityOrganization', from: opportunity, to: organization },
    primaryContact && { type: 'OpportunityPrimaryContact', from: opportunity, to: primaryContact },
    referredByPerson && { type: 'OpportunityReferredByPerson', from: opportunity, to: referredByPerson },
  ]);
}

function recordOpportunity({ organization, primaryContact, referredByPerson, ownerPerson, ...fields }, context) {
  const opportunity = ref('Opportunity', fields.id);
  return context.edit(opportunity, graph =>
    createOpportunity(graph, opportunity, fields, { organization, primaryContact, referredByPerson, ownerPerson }));
}

async function canAdvanceOpportunityStage({ opportunity, stage }, { objects }) {
  const { properties } = await objects.read(opportunity);
  return Boolean(OPPORTUNITY_LEGAL_TRANSITIONS.get(properties.stage)?.has(stage));
}

function advanceOpportunityStage({ opportunity, expectedRevision, ...updates }, context) {
  return context.edit(opportunity, async graph => {
    const existing = await graph.read(opportunity);
    const prevProps = existing?.properties ? { ...existing.properties } : {};
    await graph.edit(opportunity, expectedRevision, withUpdatedAt(updates));
    const invocationId = prevProps.lastMlComputeInvocationId;
    const nextStage = updates.stage;
    if (
      invocationId &&
      ['qualified', 'proposal', 'negotiation', 'won', 'lost'].includes(nextStage) &&
      prevProps.stage !== nextStage
    ) {
      enqueueMlComputeOutcomeEffect(context, {
        invocationId,
        actualValue: nextStage === 'lost' ? 0 : 1,
        outcomeLabel: `opportunity_stage_${nextStage}`,
        priorProbability: prevProps.mlEngagementProb,
        linkedObjectType: 'Opportunity',
        linkedObjectId: opportunity.id,
        observedAt: nowIso(context),
        metadata: {
          sourceAction: 'AdvanceOpportunityStage',
          previousStage: prevProps.stage ?? null,
          nextStage,
          priorPriorityScore: prevProps.mlPriorityScore ?? null,
        },
      });
    }
  });
}

async function canUpdateOpportunityDetails({ opportunity }, { objects }) {
  const { properties } = await objects.read(opportunity);
  return !OPPORTUNITY_TERMINAL_STAGES.has(properties.stage);
}

function updateOpportunityDetails({
  opportunity,
  expectedRevision,
  organization,
  primaryContact,
  referredByPerson,
  ownerPerson,
  ...updates
}, context) {
  return context.edit(opportunity, async graph => {
    const existing = await graph.read(opportunity);
    const normalized = normalizeOpportunityTaxonomy(updates, {
      isCrmSource: isSourceObject('Opportunity', opportunity.id, existing.properties),
    });
    await graph.edit(opportunity, expectedRevision, withUpdatedAt(normalized));
    await replaceSingleLink(graph, 'OpportunityOrganization', 'organization', opportunity, organization);
    await replaceSingleLink(graph, 'OpportunityPrimaryContact', 'primaryContact', opportunity, primaryContact);
    await replaceSingleLink(graph, 'OpportunityReferredByPerson', 'referredByPerson', opportunity, referredByPerson);
    await replaceSingleLink(graph, 'OpportunityOwnerPerson', 'ownerPerson', opportunity, ownerPerson);
  });
}

async function canReopenOpportunity({ opportunity, targetStage, decision }, { objects }) {
  const row = await readIfExists(objects, opportunity);
  if (!row) return false;
  const stage = row.properties.stage;
  if (!OPPORTUNITY_TERMINAL_STAGES.has(stage)) return false;
  if (stage === 'won' && !['proposal', 'negotiation'].includes(targetStage)) return false;
  if (stage === 'lost' && !OPPORTUNITY_ACTIVE_STAGES.includes(targetStage)) return false;
  if (decision) {
    const dec = await readIfExists(objects, decision);
    if (!dec || dec.properties.status !== 'decided') return false;
  }
  return true;
}

function reopenOpportunity({
  opportunity,
  expectedRevision,
  targetStage,
  reason,
  nextAction,
  decision,
}, context) {
  return context.edit(opportunity, async graph => {
    const current = await graph.read(opportunity);
    const prevStage = current.properties.stage;
    if (!OPPORTUNITY_TERMINAL_STAGES.has(prevStage)) {
      throw new Error(`商机当前处于非终态 ${prevStage}，请使用 AdvanceOpportunityStage`);
    }
    if (prevStage === 'won' && !['proposal', 'negotiation'].includes(targetStage)) {
      throw new Error('已赢单（won）商机仅允许受控重开至 proposal 或 negotiation');
    }
    if (decision) {
      const dec = await graph.read(decision);
      if (dec.properties.status !== 'decided') throw new Error('关联治理决定尚未处于 decided 状态');
    }
    const cleanReason = String(reason).trim();
    const auditAction = `[重开自 ${prevStage}：${cleanReason}] ${String(nextAction).trim()}`.slice(0, 2000);
    await graph.edit(opportunity, expectedRevision, withUpdatedAt({
      stage: targetStage,
      nextAction: auditAction,
    }));
  });
}

// Identity is stable across retries and across channels for the same qualified project.
function salesKey(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

async function submitCrmSalesSignal(input, context) {
  const { sourceSystem, sourceId, occurredAt, name, projectKey, organization, ownerPerson, opportunity } = input;
  const digest = salesKey([sourceSystem, sourceId, organization.id, projectKey]);
  const evidence = ref('Evidence', 'ev-sales-' + digest);
  const { nextAction, expectedRevision } = input;
  if (Boolean(expectedRevision) !== Boolean(opportunity && nextAction)) {
    throw new Error('更新已有商机下一步需要匹配时的修订号');
  }
  const version = salesKey([name, occurredAt, ownerPerson.id, opportunity?.id, nextAction, expectedRevision]);
  return context.edit(evidence, async graph => {
    const [prior] = await graph.queryAll({ type: 'Evidence', where: { id: evidence.id } });
    if (prior) {
      if (prior.properties.sourceVersion !== version) throw new Error('商务信号重放内容不一致');
      return;
    }
    const company = await graph.read(organization);
    if (!['client', 'prospect', 'mixed'].includes(company.properties.orgRole)) throw new Error('该组织没有客户或潜客身份');
    if (opportunity) {
      const companies = await graph.follow(opportunity, 'organization');
      if (!companies.some(item => item.ref.id === organization.id)) throw new Error('商机与信号归户不一致');
    }
    await graph.create(evidence, withCreateTimestamps({
      id: evidence.id, name, kind: 'outreach_activity', sourceSystem, sourceId,
      occurredAt, sourceVersion: version, sourceRef: sourceSystem + ':' + sourceId,
      salesProjectKey: projectKey, leadProcessing: 'pending', salesFollowUp: nextAction, salesTargetRevision: expectedRevision,
    }));
    await linkBatch(graph, [
      { type: 'EvidenceOrganization', from: evidence, to: organization },
      { type: 'EvidenceSalesOwner', from: evidence, to: ownerPerson },
      opportunity && { type: 'EvidenceOpportunity', from: evidence, to: opportunity },
    ]);
    // Wire real ML outcome feedback when a scored CommunicationIntake converts to a formal sales signal
    const matchingIntakes = await graph.queryAll({
      type: 'CommunicationIntake',
      where: { sourceId },
    }).catch(() => []);
    for (const ci of matchingIntakes) {
      const invocationId = ci?.properties?.lastMlComputeInvocationId;
      if (invocationId && (!ci.properties.channel || ci.properties.channel === sourceSystem || sourceSystem === 'crm_sales_signal')) {
        enqueueMlComputeOutcomeEffect(context, {
          invocationId,
          actualValue: 1,
          outcomeLabel: 'sales_signal_submitted',
          priorProbability: ci.properties.mlCalibratedProbability,
          linkedObjectType: 'CommunicationIntake',
          linkedObjectId: ci.ref.id,
          observedAt: nowIso(context),
          metadata: {
            sourceAction: 'SubmitCrmSalesSignal',
            evidenceId: evidence.id,
            opportunityId: opportunity?.id ?? null,
            priorPriorityScore: ci.properties.mlPriorityScore ?? null,
          },
        });
        break;
      }
    }
  });
}

function applyCrmSalesSignal({ evidence }, context) {
  return context.edit(evidence, async graph => {
    const row = await graph.read(evidence);
    const signal = row.properties;
    if (signal.leadProcessing === 'applied') return;
    if (signal.leadProcessing !== 'pending') throw new Error('此证据不是待处理商务信号');
    const [organization] = await graph.follow(evidence, 'organization');
    const [owner] = await graph.follow(evidence, 'salesOwner');
    const [matched] = await graph.follow(evidence, 'opportunity');
    let followUpApplied = false;
    if (!matched) {
      const id = 'opp-sales-' + salesKey([organization.ref.id, signal.salesProjectKey]);
      const opportunity = ref('Opportunity', id);
      const [existing] = await graph.queryAll({ type: 'Opportunity', where: { id } });
      if (!existing) {
        await createOpportunity(graph, opportunity, {
          id, name: signal.name, stage: 'lead', opportunityType: 'sales',
          sourceSystem: 'crm_sales_signal', sourceId: evidence.id, occurredAt: signal.occurredAt, nextAction: signal.salesFollowUp,
          salesFollowUpOwned: signal.salesFollowUp ? true : undefined,
        }, { organization: organization.ref, ownerPerson: owner.ref });
        followUpApplied = Boolean(signal.salesFollowUp);
      }
      await link(graph, 'EvidenceOpportunity', evidence, opportunity);
    } else if (signal.salesFollowUp && matched.revision === signal.salesTargetRevision &&
               !OPPORTUNITY_TERMINAL_STAGES.has(matched.properties.stage)) {
      await graph.edit(matched.ref, matched.revision, withUpdatedAt({ nextAction: signal.salesFollowUp, salesFollowUpOwned: true }));
      followUpApplied = true;
    }
    await graph.edit(evidence, row.revision, withUpdatedAt({
      leadProcessing: 'applied', salesFollowUpApplied: followUpApplied,
    }));
  });
}

// IngestCommunicationIntake retired in v0.6.0 — replaced by native Foundry D1 Pipeline (`comm-intake-pipeline` -> `CommIntakeSource` -> `Indexing` -> `PendingCommunicationIntakeTriageRule` -> `TriageCommunicationIntake`).

function triageCommunicationIntake({ intake }, context) {
  return context.edit(intake, async graph => {
    const row = await graph.read(intake);
    const p = row.properties;
    if (p.triageState !== 'ingested') return;

    // v0.6.0 D1 Pipeline auto-linking: materialize canonical links from pipeline-ingested IDs if missing
    let [ownerPerson] = await graph.follow(intake, 'ownerPerson');
    if (!ownerPerson) {
      const targetOwnerId = (typeof p.ownerPersonId === 'string' && p.ownerPersonId.trim()) ? p.ownerPersonId.trim() : 'person-sonic';
      const [foundOwner] = await graph.queryAll({ type: 'Person', where: { id: targetOwnerId } });
      if (foundOwner) {
        await link(graph, 'CommunicationIntakeOwner', intake, foundOwner.ref);
        ownerPerson = foundOwner;
      }
    }

    let [matchedOrg] = await graph.follow(intake, 'matchedOrganization');
    if (!matchedOrg && typeof p.matchedOrganizationId === 'string' && p.matchedOrganizationId.trim()) {
      const [foundOrg] = await graph.queryAll({ type: 'Organization', where: { id: p.matchedOrganizationId.trim() } });
      if (foundOrg) {
        await link(graph, 'CommunicationIntakeOrganization', intake, foundOrg.ref);
        matchedOrg = foundOrg;
      }
    }

    let [matchedOpp] = await graph.follow(intake, 'matchedOpportunity');
    if (!matchedOpp && matchedOrg && typeof p.matchedOpportunityId === 'string' && p.matchedOpportunityId.trim()) {
      const [foundOpp] = await graph.queryAll({ type: 'Opportunity', where: { id: p.matchedOpportunityId.trim() } });
      if (foundOpp) {
        const oppOrgs = await graph.follow(foundOpp.ref, 'organization').catch(() => []);
        if (oppOrgs.some(item => item.ref.id === matchedOrg.ref.id)) {
          await link(graph, 'CommunicationIntakeOpportunity', intake, foundOpp.ref);
          matchedOpp = foundOpp;
        }
      }
    }

    // Helper: reconcile OutreachThread inside Foundry transaction (replaces legacy external UpsertOutreachThread polling)
    const syncOutreachThreadIfApplicable = async () => {
      if (!ownerPerson || !p.threadRef || !p.sellerSide) return;
      const hasOutbound = Boolean(p.lastOutboundAt || p.direction === 'outbound' || p.direction === 'bidirectional');
      const hasClientInbound = Boolean((p.lastInboundAt || p.direction === 'inbound') && matchedOrg);
      if (!hasOutbound && !hasClientInbound) return;
      await reconcileOutreachThreadInGraph(graph, {
        channel: p.channel,
        threadRef: p.threadRef,
        name: `${p.peerLabel} · ${p.channel} · ${p.name}`.slice(0, 500),
        peerLabel: p.peerLabel,
        peerFingerprint: p.peerFingerprint,
        subject: p.name,
        direction: p.direction || (p.lastOutboundAt && p.lastInboundAt ? 'bidirectional' : p.lastOutboundAt ? 'outbound' : 'inbound'),
        lastOutboundAt: p.lastOutboundAt,
        lastInboundAt: p.lastInboundAt,
        lastMessageSummary: p.topicSummary,
        ownerPerson: ownerPerson.ref,
        organization: matchedOrg?.ref,
        opportunity: matchedOpp?.ref,
        latestIntake: intake,
        dataScope: p.dataScope ?? 'company_internal',
        sourceSystem: p.channel,
        sourceId: p.sourceId,
        occurredAt: p.occurredAt,
      }, context, 'TriageCommunicationIntake');
    };

    // Case A: archived_noise (v0.9.1 Calibrated Zero-Noise Triage Gate)
    const SYSTEM_NOISE_TEXT_RE =
      /首次登录|Passkey|验证码|verification\s*code|one-time\s*password|security\s*alert|登录提醒|密码重置|reset\s*your\s*password|no-?reply|unsubscribe|退订/i;
    const COLLECTOR_NOISE_GUARD_RE = /预升级零噪音门禁|降级为\s*archived_noise|L1\s*零噪音/i;
    const BUSINESS_ACTION_CUE_RE =
      /再出一份|仔细看|一页简历|创始人介绍|企业微信|企微|商业计划书|\bBP\b|\bPPT\b|\bdeck\b|公司\s*Profile|Profile|估值|出让|产品介绍|公司介绍|能力介绍|项目进展|推进|立项|推广|方案|报价|试点|\bSOW\b|合同|对接|约时间|约见|当面沟通|元旦后|碰一次|碰面|拉会|约一下|下周.*约|一起吃个饭/i;
    const intakeCombinedText = `${p.name ?? ''} ${p.topicSummary ?? ''} ${p.peerLabel ?? ''}`;
    const explicitCollectorNoise = COLLECTOR_NOISE_GUARD_RE.test(String(p.triageReason ?? ''));
    const isHardNoiseClass = ['ads', 'personal', 'service'].includes(p.relationshipClass);
    const isInternalClass = p.relationshipClass === 'internal';
    const hasCollateralCue =
      Boolean(p.collateralIntent && p.collateralIntent !== 'none') && !isHardNoiseClass && !explicitCollectorNoise;
    const hasBusinessActionCue =
      !isHardNoiseClass && !explicitCollectorNoise && BUSINESS_ACTION_CUE_RE.test(intakeCombinedText);
    const isUnclassifiedBusinessAction =
      ['feishu_realtime_bridge', 'feishu_im', 'feishu_mail', 'gmail', 'wechat'].includes(p.sourceSystem || p.channel) &&
      (p.relationshipClass === 'unknown' || isInternalClass) &&
      !SYSTEM_NOISE_TEXT_RE.test(intakeCombinedText) &&
      (hasBusinessActionCue || hasCollateralCue);
    const isNonBusinessClass = isHardNoiseClass || (isInternalClass && !isUnclassifiedBusinessAction);
    const isChurnedOrg = ['churned', 'disqualified'].includes(matchedOrg?.properties.customerStatus);

    // v0.10.0 Orthogonal 2D Classification: peerRelation x messageIntent
    let peerRelation = p.peerRelation;
    if (!peerRelation) {
      if (p.relationshipClass === 'existing_client' || matchedOrg?.properties.orgRole === 'client') {
        peerRelation = 'existing_client';
      } else if (p.relationshipClass === 'vendor_partner' || matchedOrg?.properties.orgRole === 'vendor') {
        peerRelation = 'vendor';
      } else if (matchedOrg?.properties.orgRole === 'partner') {
        peerRelation = 'partner_candidate';
      } else if (p.relationshipClass === 'internal') {
        peerRelation = 'internal_team';
      } else if (p.relationshipClass === 'personal') {
        peerRelation = 'personal';
      } else if (p.relationshipClass === 'lead' || matchedOrg?.properties.orgRole === 'prospect') {
        peerRelation = 'prospect_lead';
      } else {
        peerRelation = 'unknown';
      }
    }

    let messageIntent = p.messageIntent;
    if (!messageIntent) {
      if (SYSTEM_NOISE_TEXT_RE.test(intakeCombinedText) || p.relationshipClass === 'service') {
        messageIntent = 'system_notification';
      } else if (p.relationshipClass === 'ads') {
        messageIntent = 'ads_spam';
      } else if (p.relationshipClass === 'delivery_issue') {
        messageIntent = 'delivery_issue';
      } else if (hasCollateralCue) {
        messageIntent = 'collateral_request';
      } else if (/加入.*团队|一起做|合伙|生态合作|global\s*market|FDE.*team/i.test(intakeCombinedText)) {
        messageIntent = 'partnership_discussion';
      } else if (/约时间|约见|当面沟通|元旦后|碰一次|碰面|拉会|约一下/i.test(intakeCombinedText) && (p.actionableSales || matchedOpp)) {
        messageIntent = 'scheduling';
      } else if (p.actionableSales) {
        messageIntent = 'sales_inquiry';
      } else if (explicitCollectorNoise || isNonBusinessClass || (!hasBusinessActionCue && !hasCollateralCue)) {
        messageIntent = 'casual_chat';
      } else {
        messageIntent = 'unknown';
      }
    }

    const isPeerCommunityOrCasualOnly =
      peerRelation === 'peer_community' ||
      (messageIntent === 'casual_chat' && !p.actionableSales && !hasCollateralCue && p.relationshipClass !== 'delivery_issue');

    const isSystemOrUnknownNoise =
      SYSTEM_NOISE_TEXT_RE.test(intakeCombinedText) ||
      explicitCollectorNoise ||
      isPeerCommunityOrCasualOnly ||
      (p.relationshipClass === 'unknown' && !p.actionableSales && !isUnclassifiedBusinessAction) ||
      (['existing_client', 'lead'].includes(p.relationshipClass) &&
        !p.actionableSales &&
        !matchedOpp &&
        !hasCollateralCue &&
        !hasBusinessActionCue);
    const isNoise =
      isNonBusinessClass ||
      (!p.sellerSide &&
        p.relationshipClass !== 'delivery_issue' &&
        !hasCollateralCue &&
        !hasBusinessActionCue) ||
      (isChurnedOrg && !p.actionableSales && !hasCollateralCue && !hasBusinessActionCue) ||
      isSystemOrUnknownNoise;
    if (isNoise) {
      await graph.edit(intake, row.revision, withUpdatedAt({
        triageState: 'archived_noise',
        resultObjectType: 'none',
        peerRelation,
        messageIntent,
        triageOutcome: isSystemOrUnknownNoise
          ? '[回执:archived_noise] v0.10.0 二维零噪音门禁：系统通知/群友闲聊/无强商业意图常规沟通自动静默归档，不打扰待决队列'
          : '[回执:archived_noise] 自动归档非商务/非卖方/已流失噪音信号',
      }));
      return;
    }

    if (!ownerPerson) throw new Error('沟通摄入单缺少责任人 ownerPerson');

    // Case B: signal_submitted (never auto-emit directly onto a churned/disqualified org or non-buyer partner_candidate)
    const isQualifiedSalesSignal =
      p.sellerSide === true &&
      p.actionableSales === true &&
      Number(p.confidence) >= 70 &&
      peerRelation !== 'partner_candidate' &&
      peerRelation !== 'peer_community' &&
      messageIntent !== 'partnership_discussion' &&
      ['existing_client', 'lead'].includes(p.relationshipClass) &&
      Boolean(matchedOrg) &&
      !isChurnedOrg &&
      ['client', 'prospect', 'mixed'].includes(matchedOrg.properties.orgRole) &&
      (!matchedOpp || !OPPORTUNITY_TERMINAL_STAGES.has(matchedOpp.properties.stage));

    if (isQualifiedSalesSignal) {
      const evId = 'ev-sales-' + salesKey([p.channel, p.sourceId, matchedOrg.ref.id, p.projectKey]);
      const evidence = ref('Evidence', evId);
      const [existingEv] = await graph.queryAll({ type: 'Evidence', where: { id: evId } });
      if (!existingEv) {
        const evVersion = salesKey([
          p.name,
          p.occurredAt,
          ownerPerson.ref.id,
          matchedOpp?.ref.id,
          p.proposedNextAction,
          p.targetOpportunityRevision,
        ]);
        await graph.create(evidence, withCreateTimestamps({
          id: evId,
          name: p.name,
          kind: 'outreach_activity',
          sourceSystem: p.channel,
          sourceId: p.sourceId,
          occurredAt: p.occurredAt,
          sourceVersion: evVersion,
          sourceRef: p.channel + ':' + p.sourceId,
          salesProjectKey: p.projectKey,
          leadProcessing: 'pending',
          salesFollowUp: p.proposedNextAction,
          salesTargetRevision: p.targetOpportunityRevision,
          confirmationState: p.confirmationState ?? 'provisional',
          notes: p.topicSummary,
        }));
        await linkBatch(graph, [
          { type: 'EvidenceOrganization', from: evidence, to: matchedOrg.ref },
          { type: 'EvidenceSalesOwner', from: evidence, to: ownerPerson.ref },
          matchedOpp && { type: 'EvidenceOpportunity', from: evidence, to: matchedOpp.ref },
        ]);
      }
      const existingLinkedEv = await graph.follow(intake, 'emittedEvidence');
      if (!existingLinkedEv.some(item => item.ref.id === evId)) {
        await link(graph, 'CommunicationIntakeEvidence', intake, evidence);
      }

      let emittedColId = null;
      // P2 Auto-Trigger: if customer communication explicitly requests intro/Pitch Deck/proposal, create SalesCollateralRequest
      if (p.collateralIntent && p.collateralIntent !== 'none') {
        const reqKindMap = {
          company_intro: 'company_intro',
          pitch_deck: 'pitch_deck',
          proposal_quote: 'pilot_proposal',
          case_study: 'case_study',
        };
        const collateralKind = reqKindMap[p.collateralIntent] || 'pitch_deck';
        const colId = 'colreq-' + salesKey([intake.id, collateralKind]).slice(0, 20);
        emittedColId = colId;
        const colRef = ref('SalesCollateralRequest', colId);
        const [existingCol] = await graph.queryAll({ type: 'SalesCollateralRequest', where: { id: colId } });
        if (!existingCol) {
          const deliveryCh = p.channel === 'gmail' ? 'gmail' : p.channel === 'feishu_mail' ? 'feishu_mail' : 'feishu_im';
          await graph.create(colRef, withCreateTimestamps({
            id: colId,
            name: `[自动触发] ${matchedOrg.properties.name} — ${collateralKind === 'pitch_deck' ? '定制 Pitch Deck' : collateralKind === 'company_intro' ? '定制公司介绍' : '定制方案材料'}`.slice(0, 500),
            collateralKind,
            status: 'requested',
            targetIndustry: matchedOrg.properties.industry || undefined,
            painPointsSummary: p.topicSummary.slice(0, 3800),
            language: 'zh',
            deliveryChannel: deliveryCh,
            dataScope: 'company_internal',
            sourceSystem: p.channel,
            sourceId: p.sourceId,
            occurredAt: p.occurredAt,
            confirmationState: 'provisional',
          }));
          await linkBatch(graph, [
            { type: 'SalesCollateralRequestOwner', from: colRef, to: ownerPerson.ref },
            { type: 'SalesCollateralRequestOrganization', from: colRef, to: matchedOrg.ref },
            matchedOpp && { type: 'SalesCollateralRequestOpportunity', from: colRef, to: matchedOpp.ref },
            { type: 'SalesCollateralRequestIntake', from: colRef, to: intake },
          ]);
        }
      }

      await syncOutreachThreadIfApplicable();
      await graph.edit(intake, row.revision, withUpdatedAt({
        triageState: 'signal_submitted',
        resultObjectType: emittedColId ? 'SalesCollateralRequest' : 'Evidence',
        resultObjectId: emittedColId || evId,
        peerRelation,
        messageIntent,
        triageOutcome: emittedColId
          ? `[回执:Evidence:${evId},SalesCollateralRequest:${emittedColId}] 已自动生成商务信号并触发定制销售物料/Pitch Deck 需求单`
          : `[回执:Evidence:${evId}] 已自动生成待处理商务信号并移交 ProcessCrmSalesSignal 推进商机`,
      }));
      if (p.lastMlComputeInvocationId) {
        enqueueMlComputeOutcomeEffect(context, {
          invocationId: p.lastMlComputeInvocationId,
          actualValue: 1,
          outcomeLabel: 'sales_signal_submitted',
          priorProbability: p.mlCalibratedProbability,
          linkedObjectType: 'CommunicationIntake',
          linkedObjectId: intake.id,
          observedAt: nowIso(context),
          metadata: {
            sourceAction: 'TriageCommunicationIntake',
            evidenceId: evId,
            opportunityId: matchedOpp?.ref?.id ?? null,
            priorPriorityScore: p.mlPriorityScore ?? null,
          },
        });
      }
      return;
    }

    // Case C: decision_escalated (v0.8.7: deterministic clock for 7-day same-peer deduplication)
    const peerKey = String(p.peerLabel ?? '').trim().toLowerCase();
    const nowMs = Date.parse(nowIso(context));
    const sevenDaysAgoMs = (Number.isFinite(nowMs) ? nowMs : Date.now()) - 7 * 86400_000;
    const pendingDecisions = await graph.queryAll({ type: 'Decision', where: { status: 'pending' } });
    const dupDecision = peerKey
      ? pendingDecisions.find(d => {
          const scope = String(d.properties.affectedScope ?? '').toLowerCase();
          const dName = String(d.properties.name ?? '').toLowerCase();
          const ts = Date.parse(d.properties.occurredAt || d.properties.recordedAt || 0);
          const recent = !Number.isFinite(ts) || ts >= sevenDaysAgoMs;
          return recent && (scope.includes(peerKey) || dName.includes(peerKey));
        })
      : null;

    const decId = dupDecision ? dupDecision.ref.id : 'dec-intake-' + salesKey([intake.id]).slice(0, 20);
    const decision = ref('Decision', decId);
    const [existingDec] = dupDecision ? [dupDecision] : await graph.queryAll({ type: 'Decision', where: { id: decId } });
    if (!existingDec) {
      const decName = ('[沟通会诊] ' + p.name).slice(0, 2000);
      const decQuestion = (p.topicSummary + (p.triageReason ? '（' + p.triageReason + '）' : '')).slice(0, 2000);
      const decScope = ('跨渠道沟通线索归户与商务会诊（' + p.channel + ' / ' + p.peerLabel + '）').slice(0, 2000);
      await graph.create(decision, withCreateTimestamps({
        id: decId,
        name: decName,
        question: decQuestion,
        status: 'pending',
        affectedScope: decScope,
        optionsSummary: '方案1：确认客户归属后提交 SubmitCrmSalesSignal 建/推商机；方案2：标记为非商务/供应商/闭环并归档',
        sourceSystem: p.channel,
        sourceId: p.sourceId,
        sourceVersion: p.sourceVersion,
        occurredAt: p.occurredAt,
        confirmationState: 'provisional',
      }));
      await link(graph, 'DecisionDeciderPerson', decision, ownerPerson.ref);
      if (matchedOpp) {
        await link(graph, 'DecisionOpportunity', decision, matchedOpp.ref);
      }
    }
    const existingLinkedDec = await graph.follow(intake, 'escalatedDecision');
    if (!existingLinkedDec.some(item => item.ref.id === decId)) {
      await link(graph, 'CommunicationIntakeDecision', intake, decision);
    }
    await syncOutreachThreadIfApplicable();
    await graph.edit(intake, row.revision, withUpdatedAt({
      triageState: 'decision_escalated',
      resultObjectType: 'Decision',
      resultObjectId: decId,
      peerRelation,
      messageIntent,
      triageOutcome: `[回执:Decision:${decId}] 需人工会诊确认，已自动升级为待决事项（Decision）`,
      aipConsultationStatus: 'pending',
    }));
  });
}

const AIP_DISPOSITIONS = new Set([
  'archive_noise',
  'submit_sales_signal',
  'keep_decision_pending',
  'escalate_delivery_issue',
  'create_work_item',
  'create_commitment',
  'request_collateral',
  'schedule_tentative',
]);
const VALID_COLLATERAL_KINDS = new Set([
  'company_intro',
  'pitch_deck',
  'capability_sheet',
  'pilot_proposal',
  'case_study',
]);

function hasSensitivePiiLeak(text) {
  if (typeof text !== 'string' || !text) return false;
  return (
    /(?:^|[^\d])1[3-9]\d{9}(?:[^\d]|$)/.test(text) ||
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(text) ||
    /\b(?:sk-[A-Za-z0-9_-]{16,}|mdn_[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,})\b/.test(text) ||
    /(?:^|[^\d])\d{17}[\dXx](?:[^\d]|$)/.test(text)
  );
}

function readKeyFromEnvFile(filePath, keys) {
  try {
    if (!existsSync(filePath)) return null;
    const content = readFileSync(filePath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      if (!keys.includes(key)) continue;
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (val) return val;
    }
  } catch {
    // Ignore unreadable fallback env file
  }
  return null;
}

function resolveAipDriverConfig() {
  const provider = (process.env.MDN_AIP_PROVIDER || 'deepseek').trim() || 'deepseek';
  const model =
    (process.env.MDN_AIP_MODEL || process.env.MDN_DEEPSEEK_MODEL || 'deepseek-flash').trim() ||
    'deepseek-flash';
  const baseUrl = (
    process.env.MDN_AIP_BASE_URL ||
    process.env.MDN_DEEPSEEK_BASE_URL ||
    'https://api.deepseek.com/v1'
  )
    .trim()
    .replace(/\/+$/, '');
  const apiKey =
    (
      process.env.MDN_AIP_API_KEY ||
      process.env.MDN_DEEPSEEK_API_KEY ||
      process.env.DEEPSEEK_API_KEY ||
      ''
    ).trim() ||
    readKeyFromEnvFile(join(homedir(), '.mdn-company', 'env'), [
      'MDN_AIP_API_KEY',
      'MDN_DEEPSEEK_API_KEY',
      'DEEPSEEK_API_KEY',
    ]) ||
    readKeyFromEnvFile(join(homedir(), '.hermes', '.env'), ['DEEPSEEK_API_KEY']) ||
    '';
  return { provider, model, baseUrl, apiKey };
}

function proposeCommunicationIntakeConsultation({
  intake,
  recommendedDisposition,
  consultationSummary,
  aipConfidence,
  matchedOrganization,
  matchedOpportunity,
  proposedNextAction,
  workItemTitle,
  workItemDueAt,
  workItemDueCondition,
  workItemProject,
  collateralKind,
  collateralTitle,
  scheduleTitle,
  scheduleStartAt,
  scheduleEndAt,
  commitmentConfirmed,
  commitmentTitle,
  commitmentDeliverable,
  commitmentDueAt,
  commitmentCriterion,
  commitmentProject,
}, context) {
  return context.edit(intake, async graph => {
    const row = await graph.read(intake);
    const p = row.properties;
    if (p.triageState !== 'decision_escalated') {
      throw new Error('仅处于 decision_escalated 状态的沟通线索单可执行 AIP 会诊提案');
    }
    if (!AIP_DISPOSITIONS.has(recommendedDisposition)) {
      throw new Error(`不支持的 AIP 会诊处置建议: ${recommendedDisposition}`);
    }
    const cleanSummary = String(consultationSummary ?? '').trim();
    if (cleanSummary.length < 12) {
      throw new Error('AIP 会诊结论摘要过短（至少 12 个字符）');
    }
    for (const candidateText of [cleanSummary, proposedNextAction, workItemTitle, workItemDueCondition, collateralTitle, scheduleTitle, commitmentTitle, commitmentDeliverable, commitmentCriterion]) {
      if (hasSensitivePiiLeak(candidateText ?? '')) {
        throw new Error('AIP 会诊内容包含未脱敏敏感信息（手机号/邮箱/证件号/密钥），已拒绝写入');
      }
    }
    if (typeof aipConfidence !== 'number' || !Number.isFinite(aipConfidence) || aipConfidence < 0 || aipConfidence > 100) {
      throw new Error('AIP 会诊置信度必须在 0-100 范围内');
    }

    let effectiveOrg = null;
    if (matchedOrganization) {
      effectiveOrg = await graph.read(matchedOrganization);
      await replaceSingleLink(graph, 'CommunicationIntakeOrganization', 'matchedOrganization', intake, effectiveOrg.ref);
    } else {
      const [existingOrg] = await graph.follow(intake, 'matchedOrganization');
      effectiveOrg = existingOrg ?? null;
    }

    let effectiveOpp = null;
    if (matchedOpportunity) {
      const [foundOpp] = await graph.queryAll({
        type: 'Opportunity',
        where: { id: matchedOpportunity.id },
        select: ['id', 'stage'],
      });
      if (!foundOpp) {
        throw new Error(`关联商机不存在: ${matchedOpportunity.id}`);
      }
      effectiveOpp = foundOpp;
      await replaceSingleLinkProjected(graph, 'CommunicationIntakeOpportunity', 'matchedOpportunity', intake, effectiveOpp.ref);
    } else {
      const [existingOpp] = await graph.queryAll({
        type: 'Opportunity',
        from: { object: intake, link: 'matchedOpportunity' },
        select: ['id', 'stage'],
      });
      effectiveOpp = existingOpp ?? null;
    }

    const [ownerPerson] = await graph.queryAll({
      type: 'Person',
      from: { object: intake, link: 'ownerPerson' },
      select: ['id', 'name'],
    });
    const aipConfig = resolveAipDriverConfig();
    const effectiveNextAction = proposedNextAction?.trim() || p.proposedNextAction;
    let resultObjectType = 'none';
    let resultObjectId = null;

    if (recommendedDisposition === 'submit_sales_signal') {
      if (!effectiveOrg) {
        throw new Error('submit_sales_signal 建议必须关联有效的客户/潜在客户 Organization');
      }
      if (!['client', 'prospect', 'mixed'].includes(effectiveOrg.properties.orgRole)) {
        throw new Error(`submit_sales_signal 关联组织角色不可为 ${effectiveOrg.properties.orgRole}`);
      }
      if (effectiveOpp && OPPORTUNITY_TERMINAL_STAGES.has(effectiveOpp.properties.stage)) {
        throw new Error(`submit_sales_signal 关联商机已处于终态 ${effectiveOpp.properties.stage}`);
      }
      if (!ownerPerson) {
        throw new Error('沟通摄入单缺少责任人 ownerPerson');
      }

      const evId = 'ev-sales-' + salesKey([p.channel, p.sourceId, effectiveOrg.ref.id, p.projectKey]);
      resultObjectType = 'Evidence';
      resultObjectId = evId;
      const evidence = ref('Evidence', evId);
      const effectiveTargetRev =
        effectiveOpp && effectiveNextAction ? effectiveOpp.revision : p.targetOpportunityRevision;
      const [existingEv] = await graph.queryAll({ type: 'Evidence', where: { id: evId } });
      if (!existingEv) {
        const evVersion = salesKey([
          p.name,
          p.occurredAt,
          ownerPerson.ref.id,
          effectiveOpp?.ref.id,
          effectiveNextAction,
          effectiveTargetRev,
          'aip',
        ]);
        await graph.create(evidence, withCreateTimestamps({
          id: evId,
          name: p.name,
          kind: 'outreach_activity',
          sourceSystem: p.channel,
          sourceId: p.sourceId,
          occurredAt: p.occurredAt,
          sourceVersion: evVersion,
          sourceRef: p.channel + ':' + p.sourceId,
          salesProjectKey: p.projectKey,
          leadProcessing: 'pending',
          salesFollowUp: effectiveNextAction,
          salesTargetRevision: effectiveTargetRev,
          confirmationState: p.confirmationState ?? 'provisional',
          notes: ('[AIP 会诊核准] ' + cleanSummary).slice(0, 2000),
        }));
        await linkBatch(graph, [
          { type: 'EvidenceOrganization', from: evidence, to: effectiveOrg.ref },
          { type: 'EvidenceSalesOwner', from: evidence, to: ownerPerson.ref },
          effectiveOpp && { type: 'EvidenceOpportunity', from: evidence, to: effectiveOpp.ref },
        ]);
      }
      const existingLinkedEv = await graph.follow(intake, 'emittedEvidence');
      if (!existingLinkedEv.some(item => item.ref.id === evId)) {
        await link(graph, 'CommunicationIntakeEvidence', intake, evidence);
      }
    } else if (recommendedDisposition === 'create_work_item') {
      if (!ownerPerson) throw new Error('沟通摄入单缺少责任人 ownerPerson');
      const targetProjectId = workItemProject?.id ?? 'proj-company-operations';
      const [targetProject] = await graph.queryAll({ type: 'Project', where: { id: targetProjectId } });
      if (!targetProject) throw new Error(`关联执行项目不存在: ${targetProjectId}`);
      const wiTitle = String(workItemTitle ?? '').trim() || `[沟通待办] ${p.peerLabel}：${cleanSummary}`.slice(0, 200);
      const wiId = 'wi-intake-' + salesKey([intake.id]).slice(0, 20);
      resultObjectType = 'WorkItem';
      resultObjectId = wiId;
      const wiRef = ref('WorkItem', wiId);
      const [existingWi] = await graph.queryAll({ type: 'WorkItem', where: { id: wiId } });
      if (!existingWi) {
        await graph.create(wiRef, withCreateTimestamps({
          id: wiId,
          name: wiTitle.slice(0, 500),
          status: 'todo',
          description: (`[来自沟通会诊] ${cleanSummary}`).slice(0, 2000),
          dueAt: workItemDueAt,
          dueCondition: workItemDueCondition?.trim() || undefined,
          sourceSystem: p.channel,
          sourceId: p.sourceId,
          occurredAt: p.occurredAt,
          confirmationState: 'provisional',
        }));
        await linkBatch(graph, [
          { type: 'WorkItemProject', from: wiRef, to: targetProject.ref },
          { type: 'WorkItemOwnerPerson', from: wiRef, to: ownerPerson.ref },
        ]);
      }
    } else if (recommendedDisposition === 'create_commitment') {
      if (!ownerPerson) throw new Error('沟通摄入单缺少责任人 ownerPerson');
      if (commitmentConfirmed !== true) {
        throw new Error('未确认请求不可直接转为正式 Commitment（须明确 commitmentConfirmed=true）；未确认诉求请改用 create_work_item 或保留在 Decision Hub');
      }
      const UNCONFIRMED_COMMITMENT_CUE_RE = /待确认|暂定|暫定|可能|问一下|是否可以|看下能否|要不要|未确认|未经确认/u;
      if (UNCONFIRMED_COMMITMENT_CUE_RE.test(`${commitmentTitle ?? ''} ${commitmentDeliverable ?? ''} ${cleanSummary}`)) {
        throw new Error('会诊摘要或承诺内容包含未确认/暂定措辞，禁止创建正式 Commitment，请改用 create_work_item 或 schedule_tentative');
      }
      if (!effectiveOrg || !['client', 'prospect', 'mixed'].includes(effectiveOrg.properties.orgRole) || effectiveOrg.properties.customerStatus === 'churned') {
        throw new Error('create_commitment 必须关联有效的非流失客户/潜在客户 Organization');
      }
      const cleanComTitle = String(commitmentTitle ?? '').trim();
      const cleanCriterion = String(commitmentCriterion ?? '').trim();
      if (!cleanComTitle || !cleanCriterion) {
        throw new Error('create_commitment 必须提供明确的 commitmentTitle 与 commitmentCriterion 验收标准');
      }
      const targetProjectId = commitmentProject?.id ?? workItemProject?.id ?? 'proj-company-operations';
      const [targetProject] = await graph.queryAll({ type: 'Project', where: { id: targetProjectId } });
      if (!targetProject) throw new Error(`关联执行项目不存在: ${targetProjectId}`);
      const comId = 'com-intake-' + salesKey([intake.id]).slice(0, 20);
      resultObjectType = 'Commitment';
      resultObjectId = comId;
      const comRef = ref('Commitment', comId);
      const [existingCom] = await graph.queryAll({ type: 'Commitment', where: { id: comId } });
      if (!existingCom) {
        const stdRef = ref('AcceptanceCriterion', comId);
        const scopeEv = buildEvidenceItem('scope:' + comId, '沟通确认承诺来源', 'confirmed_scope', {
          sourceSystem: p.channel,
          sourceId: p.sourceId,
          occurredAt: p.occurredAt,
          notes: (`[已确认承诺] ${cleanSummary}`).slice(0, 2000),
          confirmationState: 'confirmed',
        });
        await createBatch(graph, [
          {
            ref: comRef,
            properties: withCreateTimestamps({
              id: comId,
              name: cleanComTitle.slice(0, 500),
              deliverable: (String(commitmentDeliverable ?? '').trim() || cleanSummary).slice(0, 2000),
              dueAt: commitmentDueAt,
              state: 'open',
              sourceSystem: p.channel,
              sourceId: p.sourceId,
              occurredAt: p.occurredAt,
              confirmationState: 'confirmed',
            }),
          },
          { ref: stdRef, properties: { id: stdRef.id, name: '约定验收标准', requirement: cleanCriterion.slice(0, 1000) } },
          scopeEv,
        ]);
        await linkBatch(graph, [
          { type: 'CommitmentProject', from: comRef, to: targetProject.ref },
          { type: 'CriterionCommitment', from: stdRef, to: comRef },
          { type: 'CommitmentScopeEvidence', from: comRef, to: scopeEv.ref },
          { type: 'CommitmentOwnerPerson', from: comRef, to: ownerPerson.ref },
          { type: 'CommitmentRecipientOrg', from: comRef, to: effectiveOrg.ref },
        ]);
      }
    } else if (recommendedDisposition === 'request_collateral') {
      if (!ownerPerson) throw new Error('沟通摄入单缺少责任人 ownerPerson');
      const fallbackKindMap = {
        company_intro: 'company_intro',
        pitch_deck: 'pitch_deck',
        proposal_quote: 'pilot_proposal',
        case_study: 'case_study',
      };
      const resolvedKind = collateralKind ?? fallbackKindMap[p.collateralIntent] ?? 'company_intro';
      if (!VALID_COLLATERAL_KINDS.has(resolvedKind)) {
        throw new Error(`不支持的销售物料类型: ${resolvedKind}`);
      }
      const colId = 'colreq-intake-' + salesKey([intake.id, resolvedKind]).slice(0, 20);
      resultObjectType = 'SalesCollateralRequest';
      resultObjectId = colId;
      const colRef = ref('SalesCollateralRequest', colId);
      const [existingCol] = await graph.queryAll({ type: 'SalesCollateralRequest', where: { id: colId } });
      if (!existingCol) {
        const deliveryCh = p.channel === 'gmail' ? 'gmail' : p.channel === 'feishu_mail' ? 'feishu_mail' : 'feishu_im';
        const titleTarget = effectiveOrg?.properties?.name || p.peerLabel;
        const resolvedTitle = String(collateralTitle ?? '').trim() || `[会诊触发] ${titleTarget} — ${resolvedKind}`.slice(0, 500);
        await graph.create(colRef, withCreateTimestamps({
          id: colId,
          name: resolvedTitle,
          collateralKind: resolvedKind,
          status: 'requested',
          targetIndustry: effectiveOrg?.properties?.industry || undefined,
          painPointsSummary: (`${cleanSummary}\n原摘要：${p.topicSummary ?? ''}`).slice(0, 3800),
          language: 'zh',
          deliveryChannel: deliveryCh,
          dataScope: 'company_internal',
          sourceSystem: p.channel,
          sourceId: p.sourceId,
          occurredAt: p.occurredAt,
          confirmationState: 'provisional',
        }));
        await linkBatch(graph, [
          { type: 'SalesCollateralRequestOwner', from: colRef, to: ownerPerson.ref },
          effectiveOrg && { type: 'SalesCollateralRequestOrganization', from: colRef, to: effectiveOrg.ref },
          effectiveOpp && { type: 'SalesCollateralRequestOpportunity', from: colRef, to: effectiveOpp.ref },
          { type: 'SalesCollateralRequestIntake', from: colRef, to: intake },
        ]);
      }
    } else if (recommendedDisposition === 'schedule_tentative') {
      if (!ownerPerson) throw new Error('沟通摄入单缺少责任人 ownerPerson');
      if (!scheduleStartAt) throw new Error('schedule_tentative 建议必须提供 scheduleStartAt（ISO-8601 时间）');
      const startMs = Date.parse(scheduleStartAt);
      if (!Number.isFinite(startMs)) throw new Error(`无效的 scheduleStartAt: ${scheduleStartAt}`);
      const resolvedEndAt = scheduleEndAt || new Date(startMs + 3600_000).toISOString();
      const resolvedSchedName = String(scheduleTitle ?? '').trim() || `[待确认约见] ${effectiveOrg?.properties?.name || p.peerLabel}`;
      assertValidCompanyScheduleFields({
        name: resolvedSchedName,
        startAt: scheduleStartAt,
        endAt: resolvedEndAt,
        agendaSummary: cleanSummary,
      });
      const schedId = 'sched-intake-' + salesKey([intake.id]).slice(0, 20);
      resultObjectType = 'ScheduleEvent';
      resultObjectId = schedId;
      const schedRef = ref('ScheduleEvent', schedId);
      const [existingSched] = await graph.queryAll({ type: 'ScheduleEvent', where: { id: schedId } });
      if (!existingSched) {
        const schedChannel = ['wechat', 'feishu_im', 'feishu_mail', 'gmail'].includes(p.channel) ? p.channel : 'manual';
        await graph.create(schedRef, withCreateTimestamps({
          id: schedId,
          name: resolvedSchedName.slice(0, 500),
          eventKind: effectiveOrg ? 'client_meeting' : 'partner_sync',
          status: 'tentative',
          startAt: scheduleStartAt,
          endAt: resolvedEndAt,
          agendaSummary: cleanSummary.slice(0, 2000),
          sourceChannel: schedChannel,
          calendarSyncState: 'pending',
          dataScope: 'company_internal',
          dedupeKey: `intake-sched-${salesKey([intake.id]).slice(0, 20)}`,
          ownerPersonId: ownerPerson.ref.id,
          matchedOrganizationId: effectiveOrg?.ref.id,
          matchedOpportunityId: effectiveOpp?.ref.id,
          sourceSystem: p.channel,
          sourceId: p.sourceId,
          occurredAt: p.occurredAt,
          confirmationState: 'provisional',
        }));
        await linkBatch(graph, [
          { type: 'ScheduleEventOwner', from: schedRef, to: ownerPerson.ref },
          effectiveOrg && { type: 'ScheduleEventOrganization', from: schedRef, to: effectiveOrg.ref },
          effectiveOpp && { type: 'ScheduleEventOpportunity', from: schedRef, to: effectiveOpp.ref },
          { type: 'ScheduleEventIntake', from: schedRef, to: intake },
        ]);
      }
    }

    const nextTriageState =
      recommendedDisposition === 'archive_noise'
        ? 'archived_noise'
        : ['submit_sales_signal', 'create_work_item', 'create_commitment', 'request_collateral', 'schedule_tentative'].includes(recommendedDisposition)
          ? 'signal_submitted'
          : 'decision_escalated';

    // Annotate or close linked pending Decision cleanly (keeping DecisionStatusLog intact)
    const [escalatedDec] = await graph.follow(intake, 'escalatedDecision');
    if (resultObjectType === 'none' && nextTriageState === 'decision_escalated' && escalatedDec) {
      resultObjectType = 'Decision';
      resultObjectId = escalatedDec.ref.id;
    }
    const receiptTag = resultObjectId ? `[回执:${resultObjectType}:${resultObjectId}] ` : `[回执:${recommendedDisposition}] `;
    if (escalatedDec && escalatedDec.properties.status === 'pending') {
      const aipNote = `[AIP ${aipConfig.model} 会诊=${recommendedDisposition}, 置信度=${Math.round(aipConfidence)}%] ${receiptTag}${cleanSummary}`;
      const existingOpts = escalatedDec.properties.optionsSummary ?? '';
      const mergedOpts = existingOpts.includes('[AIP ')
        ? existingOpts.replace(/\[AIP [^\n]+$/, aipNote)
        : (existingOpts ? existingOpts + '\n' + aipNote : aipNote);
      const siblings = await graph.follow(escalatedDec.ref, 'sourceIntakes');
      const hasOtherOpen = siblings.some(
        item => item.ref.id !== intake.id && item.properties.triageState === 'decision_escalated',
      );
      if (nextTriageState !== 'decision_escalated' && !hasOtherOpen) {
        const ts = nowIso(context);
        await graph.edit(escalatedDec.ref, escalatedDec.revision, withUpdatedAt({
          status: 'decided',
          decisionOutcome: (`[会诊结案·${recommendedDisposition}] ${receiptTag}${cleanSummary}`).slice(0, 2000),
          rationale: aipNote.slice(0, 2000),
          decidedAt: ts,
          decidedBy: actorId(context),
          optionsSummary: mergedOpts.slice(0, 2000),
        }));
      } else {
        await graph.edit(escalatedDec.ref, escalatedDec.revision, withUpdatedAt({
          optionsSummary: mergedOpts.slice(0, 2000),
        }));
      }
    }

    await graph.edit(intake, row.revision, withUpdatedAt({
      triageState: nextTriageState,
      aipConsultationStatus: 'approved',
      aipRecommendedDisposition: recommendedDisposition,
      aipConsultationSummary: cleanSummary.slice(0, 4000),
      aipConfidence: Math.round(aipConfidence * 10) / 10,
      aipModel: aipConfig.model,
      proposedNextAction: effectiveNextAction,
      resultObjectType,
      ...(resultObjectId ? { resultObjectId } : {}),
      triageOutcome: (receiptTag + '[AIP 会诊提案] ' + recommendedDisposition + '：' + cleanSummary).slice(0, 2000),
    }));
  });
}

function recordEvidence({ organization, opportunity, ...fields }, context) {
  const ev = ref('Evidence', fields.id);
  return context.edit(ev, async graph => {
    if (organization) await graph.read(organization);
    if (opportunity) await graph.read(opportunity);
    await graph.create(ev, withCreateTimestamps(fields));
    await linkBatch(graph, [
      organization && { type: 'EvidenceOrganization', from: ev, to: organization },
      opportunity && { type: 'EvidenceOpportunity', from: ev, to: opportunity },
    ]);
  });
}

async function canRetractEvidence({ evidence, supersededBy }, { objects }) {
  const row = await readIfExists(objects, evidence);
  if (!row) return false;
  if (isSourceObject('Evidence', evidence.id, row.properties)) return false;
  if (['revoked', 'superseded'].includes(row.properties.confirmationState)) return false;
  if (supersededBy) {
    if (supersededBy.id === evidence.id) return false;
    const replacement = await readIfExists(objects, supersededBy);
    if (!replacement || ['revoked', 'superseded'].includes(replacement.properties.confirmationState)) return false;
  }
  return true;
}

function retractEvidence({ evidence, expectedRevision, reason, supersededBy }, context) {
  return context.edit(evidence, async graph => {
    const row = await graph.read(evidence);
    if (isSourceObject('Evidence', evidence.id, row.properties)) {
      throw new Error('外部管道权威源证据（会议纪要/增长归因）不可在 MDN 内直接撤回');
    }
    if (['revoked', 'superseded'].includes(row.properties.confirmationState)) {
      throw new Error(`证据已处于 ${row.properties.confirmationState} 状态，不可重复撤回`);
    }
    if (supersededBy) {
      if (supersededBy.id === evidence.id) throw new Error('替代证据不能指向自身');
      await graph.read(supersededBy);
    }
    const cleanReason = String(reason).trim();
    if (hasSensitivePiiLeak(cleanReason)) {
      throw new Error('撤回原因包含未脱敏敏感信息，已拒绝写入');
    }
    const nextState = supersededBy ? 'superseded' : 'revoked';
    const prefix = supersededBy
      ? `[已替代 -> ${supersededBy.id}：${cleanReason}]`
      : `[已撤回：${cleanReason}]`;
    const prevNotes = String(row.properties.notes ?? '').trim();
    const mergedNotes = (prevNotes ? `${prefix} ${prevNotes}` : prefix).slice(0, 2000);
    await graph.edit(evidence, expectedRevision, withUpdatedAt({
      confirmationState: nextState,
      notes: mergedNotes,
      ...(row.properties.leadProcessing === 'pending'
        ? { leadProcessing: 'applied', salesFollowUpApplied: false }
        : {}),
    }));
  });
}

// ---------------------------------------------------------------------------
// Execution, Blockable Dependency & Decision Actions
// ---------------------------------------------------------------------------

function recordWorkItem({ project, commitment, opportunity, contactPerson, ownerPerson, status = 'todo', ...fields }, context) {
  const workItem = ref('WorkItem', fields.id);
  return context.edit(workItem, async graph => {
    await graph.read(ownerPerson);
    if (commitment) await graph.read(commitment);
    if (opportunity) await graph.read(opportunity);
    if (contactPerson) await graph.read(contactPerson);
    await graph.create(workItem, withCreateTimestamps({ ...fields, status }));
    await linkBatch(graph, [
      { type: 'WorkItemProject', from: workItem, to: project },
      { type: 'WorkItemOwnerPerson', from: workItem, to: ownerPerson },
      commitment && { type: 'WorkItemCommitment', from: workItem, to: commitment },
      opportunity && { type: 'WorkItemOpportunity', from: workItem, to: opportunity },
      contactPerson && { type: 'WorkItemContactPerson', from: workItem, to: contactPerson },
    ]);
  });
}

const OPEN_WORK_ITEM_STATUSES = new Set(['todo', 'in_progress', 'blocked']);

function approvedFeishuTaskGuid(workItemId) {
  try {
    const bindings = JSON.parse(process.env.MDN_FEISHU_TASK_WRITEBACK_BINDINGS ?? '{}');
    if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) return;
    const guid = Object.hasOwn(bindings, workItemId) ? bindings[workItemId] : undefined;
    if (typeof guid === 'string' && FEISHU_TASK_GUID.test(guid) &&
        Object.values(bindings).filter(value => value === guid).length === 1) return guid;
  } catch {
    // Invalid operator configuration never grants permission to write.
  }
}

function updateWorkItemStatus({ workItem, expectedRevision, ownerPerson, opportunity, contactPerson, ...updates }, context) {
  return context.edit(workItem, async graph => {
    const guid = updates.status === 'done' && !context.scenarioEvaluation && typeof context.deferEffect === 'function'
      ? approvedFeishuTaskGuid(workItem.id)
      : undefined;
    const current = (guid || updates.status !== undefined) ? (await graph.read(workItem)).properties : undefined;
    if (
      updates.status !== undefined &&
      ['done', 'cancelled'].includes(current?.status) &&
      updates.status !== current.status
    ) {
      throw new Error(`工作项当前处于终态 ${current.status}，禁止变更为 ${updates.status}`);
    }
    const previous = guid ? current : undefined;
    await graph.edit(workItem, expectedRevision, withUpdatedAt(updates));
    await replaceSingleLink(graph, 'WorkItemOwnerPerson', 'ownerPerson', workItem, ownerPerson);
    await replaceSingleLink(graph, 'WorkItemOpportunity', 'opportunity', workItem, opportunity);
    await replaceSingleLink(graph, 'WorkItemContactPerson', 'contactPerson', workItem, contactPerson);
    if (previous?.sourceSystem === 'feishu_task' && previous.sourceId === guid &&
        OPEN_WORK_ITEM_STATUSES.has(previous.status)) {
      context.deferEffect({
        name: 'complete_bound_feishu_task',
        handler: 'CompleteBoundFeishuWorkItem',
        payload: { workItem, guid },
      });
    }
  });
}

// A task event is a hint, never authority. The inbound workflow supplies the
// bound object/revision, and the submission criterion reads the exact provider
// GUID under the existing user identity before allowing a canonical transition.
const FEISHU_TASK_GUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const OPEN_COMPANY_TASK_STATES = new Set(['todo', 'in_progress', 'blocked']);
function matchesFeishuTask(row, taskGuid, revision) {
  return FEISHU_TASK_GUID.test(taskGuid) && row?.revision === revision &&
    row.properties?.sourceSystem === 'feishu_task' && row.properties?.sourceId === taskGuid &&
    OPEN_COMPANY_TASK_STATES.has(row.properties?.status);
}
async function uniqueFeishuBinding(graph, workItem, taskGuid) {
  const rows = await graph.queryAll({ type: 'WorkItem', where: { sourceSystem: 'feishu_task', sourceId: taskGuid } });
  return rows.length === 1 && rows[0].ref.id === workItem.id;
}
async function verifyFeishuTaskCompleted(taskGuid, signal) {
  const { stdout } = await execFileAsync('lark-cli', ['task', 'tasks', 'get', '--as', 'user',
    '--params', JSON.stringify({ task_guid: taskGuid }), '--format', 'json'],
  { env: buildConnectorExecEnv(), timeout: 9000, maxBuffer: 1024 * 1024, signal });
  const result = parseJsonBestEffort(stdout);
  return result?.ok === true && result?.data?.task?.guid?.toLowerCase() === taskGuid &&
    /^[1-9][0-9]{0,15}$/.test(String(result.data.task.completed_at ?? ''));
}
async function canApplyFeishuTaskCompletion({ workItem, expectedRevision, taskGuid }, { objects }) {
  const row = await objects.read(workItem);
  return matchesFeishuTask(row, taskGuid, expectedRevision) && await uniqueFeishuBinding(objects, workItem, taskGuid);
}
async function applyFeishuTaskCompletion({ workItem, expectedRevision, taskGuid }, context) {
  // Perform external lark-cli read-back verification BEFORE entering context.edit() so neither
  // submissionCriteria validation nor PG row write locks block on 9s external subprocess I/O.
  const preRow = await context.objects.read(workItem);
  if (!matchesFeishuTask(preRow, taskGuid, expectedRevision) || !await uniqueFeishuBinding(context.objects, workItem, taskGuid)) {
    throw new Error('飞书待办关联已改变或不再开放');
  }
  if (!await verifyFeishuTaskCompleted(taskGuid, context.signal)) {
    throw new Error('飞书待办尚未确认完成，拒绝关闭对应工作项');
  }
  return context.edit(workItem, async graph => {
    const row = await graph.read(workItem);
    if (!matchesFeishuTask(row, taskGuid, expectedRevision) || !await uniqueFeishuBinding(graph, workItem, taskGuid)) throw new Error('飞书待办关联已改变或不再开放');
    await graph.edit(workItem, expectedRevision, withUpdatedAt({ status: 'done', progressRatio: 1 }));
  });
}

// The event authenticates that a particular source emitted a hint. The provider
// read supplies current completion evidence; only the exact, unique active
// WorkItem binding may be updated. Own projections and repeated events no-op.
async function canReconcileFeishuTaskCompletionSignal({ signal }, { objects }) {
  const { taskGuid, workItemId } = (await objects.read(signal)).properties;
  const workItem = ref('WorkItem', workItemId);
  const current = await objects.read(workItem);
  if (current.properties.status === 'done' && current.properties.sourceId === taskGuid &&
      current.properties.sourceSystem === 'feishu_task') return true;
  return matchesFeishuTask(current, taskGuid, current.revision) && await uniqueFeishuBinding(objects, workItem, taskGuid);
}
async function reconcileFeishuTaskCompletionSignal({ signal }, context) {
  const sigRow = await context.objects.read(signal);
  const { taskGuid, workItemId } = sigRow.properties;
  const workItem = ref('WorkItem', workItemId);
  const preCurrent = await context.objects.read(workItem);
  const needsCompletion = matchesFeishuTask(preCurrent, taskGuid, preCurrent.revision) &&
    await uniqueFeishuBinding(context.objects, workItem, taskGuid);
  if (needsCompletion && !await verifyFeishuTaskCompleted(taskGuid, context.signal)) {
    throw new Error('飞书待办尚未确认完成，暂不关闭工作项');
  }
  return context.edit(signal, async graph => {
    const { taskGuid: guid, workItemId: wiId } = (await graph.read(signal)).properties;
    const wiRef = ref('WorkItem', wiId);
    if (!FEISHU_TASK_GUID.test(guid) || !await uniqueFeishuBinding(graph, wiRef, guid)) return;
    await replaceSingleLink(graph, 'FeishuTaskCompletionSignalWorkItem', 'workItem', signal, wiRef);
    const current = await graph.read(wiRef);
    if (!matchesFeishuTask(current, guid, current.revision)) return;
    await graph.edit(wiRef, current.revision, withUpdatedAt({ status: 'done', progressRatio: 1 }));
  });
}

function recordOperationalTelemetry(fields, context) {
  const recordRef = ref('OperationalTelemetryRecord', fields.id);
  return context.edit(recordRef, async graph => {
    const existing = await readIfExists(graph, recordRef);
    if (existing) {
      if (
        existing.properties.telemetryKind !== fields.telemetryKind ||
        existing.properties.sourceSystem !== fields.sourceSystem ||
        existing.properties.sourceId !== fields.sourceId ||
        existing.properties.metricsJson !== fields.metricsJson
      ) {
        throw new Error('运维遥测记录已存在且内容不一致，拒绝覆写');
      }
      return recordRef;
    }
    await graph.create(recordRef, withCreateTimestamps({
      ...fields,
      confirmationState: fields.confirmationState ?? 'confirmed',
    }));
    return recordRef;
  });
}
const BLOCKABLE_LINK_BY_TYPE = {
  Commitment: 'DependencyBlockedCommitment',
  WorkItem: 'DependencyBlockedWorkItem',
  Project: 'DependencyBlockedProject',
  CommercialMilestone: 'DependencyBlockedMilestone',
  WebPage: 'DependencyBlockedWebPage',
  DistributionAsset: 'DependencyBlockedDistributionAsset',
  GrowthHypothesis: 'DependencyBlockedGrowthHypothesis',
};

async function canRecordDependency({
  blockedTarget,
  project,
  blockerOwnerPerson,
}, { objects }) {
  if (!BLOCKABLE_LINK_BY_TYPE[blockedTarget.type]) return false;
  const optionalRefs = [project, blockerOwnerPerson].filter(Boolean);
  for (const r of optionalRefs) {
    if (!(await readIfExists(objects, r))) return false;
  }
  return true;
}

function recordDependency({
  blockedTarget,
  project,
  blockerOwnerPerson,
  ...fields
}, context) {
  const dependency = ref('Dependency', fields.id);
  const concreteLinkType = BLOCKABLE_LINK_BY_TYPE[blockedTarget.type];
  return context.edit(dependency, async graph => {
    await graph.read(blockedTarget);
    if (project) await graph.read(project);
    if (blockerOwnerPerson) await graph.read(blockerOwnerPerson);
    await graph.create(dependency, withCreateTimestamps({ ...fields, status: 'active' }));
    await linkBatch(graph, [
      { type: concreteLinkType, from: dependency, to: blockedTarget },
      project && { type: 'DependencyProject', from: dependency, to: project },
      blockerOwnerPerson && { type: 'DependencyBlockerOwnerPerson', from: dependency, to: blockerOwnerPerson },
    ]);
  });
}

async function canResolveDependency({ dependency }, { objects }) {
  const { properties } = await objects.read(dependency);
  return properties.status === 'active';
}

function resolveDependency({ dependency, expectedRevision, status, resolutionNote }, context) {
  return context.edit(dependency, async graph => {
    await graph.edit(dependency, expectedRevision, withUpdatedAt({
      status,
      resolvedAt: nowIso(),
      resolutionNote,
    }));
  });
}

function recordDecision({ project, opportunity, deciderPerson, ...fields }, context) {
  const decision = ref('Decision', fields.id);
  return context.edit(decision, async graph => {
    await graph.read(deciderPerson);
    if (project) await graph.read(project);
    if (opportunity) await graph.read(opportunity);
    await graph.create(decision, withCreateTimestamps({ ...fields, status: 'pending' }));
    await linkBatch(graph, [
      { type: 'DecisionDeciderPerson', from: decision, to: deciderPerson },
      project && { type: 'DecisionProject', from: decision, to: project },
      opportunity && { type: 'DecisionOpportunity', from: decision, to: opportunity },
    ]);
  });
}

async function resolveFirstLinkedRef(graph, subject, navName) {
  try {
    const linked = await graph.follow(subject, navName);
    const first = Array.isArray(linked) ? linked[0] : linked;
    return first?.ref ?? null;
  } catch {
    return null;
  }
}

// Foundry sets this flag for both direct and orchestrated Actions. Standalone
// callers of the edit helpers keep their existing callback results.
function isFoundryAction(context) {
  return typeof context.directAction === 'boolean';
}

function triageBlockedCommitment({
  commitment,
  defaultProject,
  defaultOwnerPerson,
  triageReason,
}, context) {
  const occurredAt = context?.now ?? nowIso(context);
  const baseId = String(commitment?.id ?? '').replace(/[^A-Za-z0-9._-]/g, '-');
  const suffix = createHash('sha256')
    .update(`${baseId}:${occurredAt}:${triageReason ?? ''}`)
    .digest('hex')
    .slice(0, 8);
  const workItemId = `wi-triage-${baseId}-${suffix}`.slice(0, 80);
  const decisionId = `dec-triage-${baseId}-${suffix}`.slice(0, 80);
  const workItem = ref('WorkItem', workItemId);
  const decision = ref('Decision', decisionId);

  return context.edit(commitment, async graph => {
    const commitmentRow = await graph.read(commitment);
    const linkedProject = await resolveFirstLinkedRef(graph, commitment, 'project');
    const projectRef = linkedProject ?? defaultProject ?? null;

    let ownerRef = await resolveFirstLinkedRef(graph, commitment, 'ownerPerson');
    if (!ownerRef && projectRef) {
      ownerRef = await resolveFirstLinkedRef(graph, projectRef, 'primaryOwnerPerson');
    }
    if (!ownerRef && defaultOwnerPerson) {
      ownerRef = defaultOwnerPerson;
    }

    if (projectRef) await graph.read(projectRef);
    if (ownerRef) await graph.read(ownerRef);

    const commitmentName = commitmentRow.properties?.name || commitment.id;
    const dueCondition =
      commitmentRow.properties?.dueCondition ||
      '请尽快补交交付验证制品或确认承诺调整方案';

    await graph.create(
      workItem,
      withCreateTimestamps({
        id: workItemId,
        name: `整改与复验：${commitmentName}`.slice(0, 200),
        status: 'in_progress',
        description:
          triageReason ||
          'Automate 动态分诊生成：针对需整改或受阻承诺的专项修复与复验工作项',
        dueCondition: '需尽快补交验证制品并重新提审',
        sourceSystem: 'foundry_automate',
        sourceId: commitment.id,
        confirmationState: 'provisional',
        occurredAt,
      }),
    );

    await graph.create(
      decision,
      withCreateTimestamps({
        id: decisionId,
        name: `承诺受阻裁定：${commitmentName}`.slice(0, 200),
        status: 'pending',
        question: dueCondition,
        affectedScope: '承诺交付整改与关联商业节点收款触发门禁',
        optionsSummary:
          '方案1：限期补交验证制品重新提审；方案2：调整范围与商业节点触发条件',
        sourceSystem: 'foundry_automate',
        sourceId: commitment.id,
        confirmationState: 'provisional',
        occurredAt,
      }),
    );

    await linkBatch(graph, [
      projectRef && { type: 'WorkItemProject', from: workItem, to: projectRef },
      ownerRef && { type: 'WorkItemOwnerPerson', from: workItem, to: ownerRef },
      { type: 'WorkItemCommitment', from: workItem, to: commitment },
      projectRef && { type: 'DecisionProject', from: decision, to: projectRef },
      ownerRef && { type: 'DecisionDeciderPerson', from: decision, to: ownerRef },
    ]);

    if (isFoundryAction(context)) return commitment;
    return {
      commitmentId: commitment.id,
      projectId: projectRef?.id ?? null,
      ownerPersonId: ownerRef?.id ?? null,
      workItemId,
      decisionId,
      occurredAt,
    };
  });
}

function runOpportunityQualificationPlaybook({
  opportunity,
  defaultProject,
  defaultOwnerPerson,
  playbookVersion = 'playbook-v2',
}, context) {
  const occurredAt = context?.now ?? nowIso(context);
  const baseId = String(opportunity?.id ?? '').replace(/[^A-Za-z0-9._-]/g, '-');
  const suffix = createHash('sha256')
    .update(`${baseId}:${occurredAt}:${playbookVersion}`)
    .digest('hex')
    .slice(0, 8);
  const workItemId = `wi-qual-${baseId}-${suffix}`.slice(0, 80);
  const evidenceId = `ev-qual-${baseId}-${suffix}`.slice(0, 80);
  const workItem = ref('WorkItem', workItemId);
  const evidence = ref('Evidence', evidenceId);

  return context.edit(opportunity, async graph => {
    const oppRow = await graph.read(opportunity);
    const linkedProject = await resolveFirstLinkedRef(graph, opportunity, 'projects');
    const projectRef = linkedProject ?? defaultProject ?? null;
    const orgRef = await resolveFirstLinkedRef(graph, opportunity, 'organization');

    let ownerRef = await resolveFirstLinkedRef(graph, opportunity, 'ownerPerson');
    if (!ownerRef && projectRef) {
      ownerRef = await resolveFirstLinkedRef(graph, projectRef, 'primaryOwnerPerson');
    }
    if (!ownerRef && defaultOwnerPerson) {
      ownerRef = defaultOwnerPerson;
    }

    if (projectRef) await graph.read(projectRef);
    if (orgRef) await graph.read(orgRef);
    if (ownerRef) await graph.read(ownerRef);

    const oppName = oppRow.properties?.name || opportunity.id;
    const stage = oppRow.properties?.stage || 'qualified';

    await graph.create(
      workItem,
      withCreateTimestamps({
        id: workItemId,
        name: `商机推进核验：${oppName}`.slice(0, 200),
        status: 'todo',
        description:
          'Automate 商机推进手册自动创建：完成客户签约主体核验、SOW 边界梳理与里程碑报价复核',
        dueCondition: '进入方案/谈判阶段后 5 个工作日内完成范围与法务主体核验',
        sourceSystem: 'foundry_automate',
        sourceId: opportunity.id,
        confirmationState: 'provisional',
        occurredAt,
      }),
    );

    await graph.create(
      evidence,
      withCreateTimestamps({
        id: evidenceId,
        name: `商机阶段推进记录（${stage}）：${oppName}`.slice(0, 200),
        kind: 'outreach_activity',
        sourceRef: `automate://playbook/opportunity-qualification/${playbookVersion}`,
        sourceVersion: playbookVersion,
        occurredAt,
        sourceSystem: 'foundry_automate',
        sourceId: opportunity.id,
        confirmationState: 'provisional',
        notes:
          '商机进入 qualified/proposal/negotiation 阶段触发 Automate Playbook 自动创建推进检查项',
      }),
    );

    await linkBatch(graph, [
      projectRef && { type: 'WorkItemProject', from: workItem, to: projectRef },
      ownerRef && { type: 'WorkItemOwnerPerson', from: workItem, to: ownerRef },
      { type: 'EvidenceOpportunity', from: evidence, to: opportunity },
      orgRef && { type: 'EvidenceOrganization', from: evidence, to: orgRef },
      ownerRef && { type: 'EvidenceSalesOwner', from: evidence, to: ownerRef },
    ]);

    if (isFoundryAction(context)) return opportunity;
    return {
      opportunityId: opportunity.id,
      projectId: projectRef?.id ?? null,
      ownerPersonId: ownerRef?.id ?? null,
      workItemId,
      evidenceId,
      occurredAt,
    };
  });
}

function dismissCommunicationIntake({
  intake, decision, expectedIntakeRevision, expectedDecisionRevision, disposition,
}, context) {
  return context.edit(intake, async graph => {
    if (disposition !== 'private_only' && disposition !== 'no_action') throw new Error('不支持的归类');
    const intakeRow = await graph.read(intake);
    const decisionRow = await graph.read(decision);
    if (intakeRow.revision !== expectedIntakeRevision || decisionRow.revision !== expectedDecisionRevision) {
      throw new Error('记录已变化，请更新卡片');
    }
    if (intakeRow.properties.triageState !== 'decision_escalated' ||
        !['pending', 'decided'].includes(decisionRow.properties.status)) throw new Error('记录不再等待归类');
    const linked = await graph.follow(intake, 'escalatedDecision');
    if (linked.length !== 1 || linked[0]?.ref?.id !== decision.id) throw new Error('沟通和待决事项不是同一条关联');
    const siblings = await graph.follow(decision, 'sourceIntakes');
    const hasOtherOpen = siblings.some(row => row.ref.id !== intake.id && row.properties.triageState === 'decision_escalated');
    const privateOnly = disposition === 'private_only';
    const outcome = privateOnly ? '私人事项，退出公司经营处理' : '无需处理：结束本次会诊';
    const ts = nowIso();
    await graph.edit(intake, expectedIntakeRevision, compact({
      triageState: 'archived_noise', triageOutcome: outcome, aipConsultationStatus: 'dismissed',
      ...(privateOnly ? { relationshipClass: 'personal', sellerSide: false, actionableSales: false } : {}),
      updatedAt: ts,
    }));
    if (!hasOtherOpen && decisionRow.properties.status === 'pending') {
      await graph.edit(decision, expectedDecisionRevision, compact({
        status: 'decided', decisionOutcome: outcome, rationale: '操作者核对后明确归类',
        decidedAt: ts, decidedBy: actorId(context), updatedAt: ts,
      }));
    }
    const invocationId = intakeRow?.properties?.lastMlComputeInvocationId;
    if (invocationId) {
      enqueueMlComputeOutcomeEffect(context, {
        invocationId,
        actualValue: 0,
        outcomeLabel: privateOnly ? 'dismissed_private_only' : 'dismissed_no_action',
        priorProbability: intakeRow.properties.mlCalibratedProbability,
        linkedObjectType: 'CommunicationIntake',
        linkedObjectId: intake.id,
        decisionId: decision.id,
        observedAt: ts,
        metadata: {
          sourceAction: 'DismissCommunicationIntake',
          disposition,
          priorPriorityScore: intakeRow.properties.mlPriorityScore ?? null,
        },
      });
    }
  });
}

async function canResolveDecision({
  decision,
  status,
  decisionOutcome,
  rationale,
  supersededBy,
  supersededReason,
}, { objects }) {
  const { properties } = await objects.read(decision);
  if (status === 'decided') {
    return properties.status === 'pending' && Boolean(decisionOutcome && rationale);
  }
  if (status === 'superseded') {
    if (properties.status !== 'pending' && properties.status !== 'decided') return false;
    if (!supersededBy || supersededBy.type !== 'Decision' || supersededBy.id === decision.id) return false;
    if (!(supersededReason || rationale)) return false;
    const replacement = await readIfExists(objects, supersededBy);
    return Boolean(replacement);
  }
  return false;
}

function resolveDecision({
  decision,
  expectedRevision,
  status,
  decisionOutcome,
  rationale,
  supersededBy,
  supersededReason,
  basisEvidence,
}, context) {
  return context.edit(decision, async graph => {
    const ts = nowIso(context);
    const closeLinkedEscalatedIntakes = async outcomeLabel => {
      if (typeof graph.follow !== 'function') return;
      const linkedIntakes = await graph.follow(decision, 'sourceIntakes').catch(() => []);
      for (const intakeRow of linkedIntakes) {
        if (intakeRow?.properties?.triageState !== 'decision_escalated') continue;
        const emitted = await graph.follow(intakeRow.ref, 'emittedEvidence').catch(() => []);
        const nextState = emitted.length > 0 ? 'signal_submitted' : 'archived_noise';
        const nextConsultStatus =
          intakeRow.properties.aipConsultationStatus === 'approved' ? 'approved' : 'dismissed';
        await graph.edit(intakeRow.ref, intakeRow.revision, withUpdatedAt({
          triageState: nextState,
          aipConsultationStatus: nextConsultStatus,
          triageOutcome: (outcomeLabel || '关联待决事项已定案，沟通分诊闭环').slice(0, 2000),
        }));
      }
    };
    if (status === 'decided') {
      await graph.edit(decision, expectedRevision, compact({
        status: 'decided',
        decisionOutcome,
        rationale,
        decidedAt: ts,
        decidedBy: actorId(context),
        updatedAt: ts,
      }));
      if (basisEvidence) {
        const evidenceId = 'decision-basis:' + decision.id + ':' + expectedRevision;
        const source = await addEvidence(graph, evidenceId, '决定依据来源', 'confirmed_scope', basisEvidence);
        await replaceSingleLink(graph, 'DecisionEvidence', 'basisEvidence', decision, source);
      }
      await closeLinkedEscalatedIntakes(decisionOutcome ? `关联决策已定案：${decisionOutcome}` : undefined);
      return;
    }

    // status === 'superseded': NEVER overwrite original decisionOutcome / rationale / decidedAt / decidedBy!
    await graph.edit(decision, expectedRevision, compact({
      status: 'superseded',
      supersededAt: ts,
      supersededByActor: actorId(context),
      supersededReason: supersededReason ?? rationale,
      updatedAt: ts,
    }));
    await replaceSingleLink(graph, 'DecisionSupersedes', 'supersededBy', decision, supersededBy);
    if (basisEvidence) {
      const [existingEvidence] = await graph.follow(decision, 'basisEvidence');
      if (!existingEvidence) {
        const evidenceId = 'decision-basis:' + decision.id + ':' + expectedRevision;
        const source = await addEvidence(graph, evidenceId, '决定依据来源', 'confirmed_scope', basisEvidence);
        await link(graph, 'DecisionEvidence', decision, source);
      }
    }
    await closeLinkedEscalatedIntakes(supersededReason ? `关联决策已替代：${supersededReason}` : '关联决策已被替代，沟通分诊闭环');
  });
}

// ---------------------------------------------------------------------------
// Assets, Federated Project Summaries & Commercial Milestones
// ---------------------------------------------------------------------------

function registerAsset({ project, ownerOrg, maintainerPerson, ...fields }, context) {
  const asset = ref('Asset', fields.id);
  return context.edit(asset, async graph => {
    await graph.read(ownerOrg);
    await graph.read(maintainerPerson);
    if (project) await graph.read(project);
    await graph.create(asset, withCreateTimestamps(fields));
    await linkBatch(graph, [
      { type: 'AssetOwnerOrg', from: asset, to: ownerOrg },
      { type: 'AssetMaintainerPerson', from: asset, to: maintainerPerson },
      project && { type: 'AssetProject', from: asset, to: project },
    ]);
  });
}

function updateAsset({ asset, expectedRevision, project, ownerOrg, maintainerPerson, ...updates }, context) {
  return context.edit(asset, async graph => {
    if (updates.status !== undefined) {
      const current = await graph.read(asset);
      if (current.properties.status === 'archived' && updates.status !== 'archived') {
        throw new Error(`资产当前处于终态 archived，禁止重新激活为 ${updates.status}`);
      }
    }
    await graph.edit(asset, expectedRevision, withUpdatedAt(updates));
    await replaceSingleLink(graph, 'AssetProject', 'project', asset, project);
    await replaceSingleLink(graph, 'AssetOwnerOrg', 'ownerOrg', asset, ownerOrg);
    await replaceSingleLink(graph, 'AssetMaintainerPerson', 'maintainerPerson', asset, maintainerPerson);
  });
}

function summaryContentMatches(existing, existingProjectId, existingEvidence, input) {
  const p = existing.properties;
  const ev = existingEvidence?.properties;
  return Boolean(
    existingProjectId === input.project.id &&
    p.name === input.name &&
    (p.summaryKind ?? null) === (input.summaryKind ?? null) &&
    (p.summaryText ?? null) === (input.summaryText ?? null) &&
    p.occurredAt === input.occurredAt &&
    (p.expiresAt ?? null) === (input.expiresAt ?? null) &&
    p.disclosureLevel === input.disclosureLevel &&
    ev &&
    ev.sourceRef === input.evidence.sourceRef &&
    ev.sourceVersion === input.evidence.sourceVersion &&
    ev.occurredAt === input.evidence.occurredAt &&
    (ev.notes ?? null) === (input.evidence.notes ?? null)
  );
}

async function canPublishProjectSummary(input, { objects }) {
  if (input.expiresAt && !(Date.parse(input.expiresAt) > Date.parse(input.occurredAt))) {
    return false;
  }
  if (input.supersedes && !(await readIfExists(objects, input.supersedes))) {
    return false;
  }
  const existing = await objects.queryAll({
    type: 'ProjectSummary',
    where: {
      sourceInstallation: input.sourceInstallation,
      sourceOntology: input.sourceOntology,
      sourceObjectId: input.sourceObjectId,
      summaryVersion: input.summaryVersion,
    },
  });
  if (existing.length === 0) return true;
  const [[existingProj], [existingEvidence]] = await allOrSerial([
    () => objects.follow(existing[0].ref, 'project'),
    () => objects.follow(existing[0].ref, 'evidence'),
  ]);
  return summaryContentMatches(existing[0], existingProj?.ref.id ?? null, existingEvidence ?? null, input);
}

async function publishProjectSummary(input, context) {
  const { id, project, supersedes, evidence, confirmationState, ...fields } = input;
  const existingList = await context.objects.queryAll({
    type: 'ProjectSummary',
    where: {
      sourceInstallation: fields.sourceInstallation,
      sourceOntology: fields.sourceOntology,
      sourceObjectId: fields.sourceObjectId,
      summaryVersion: fields.summaryVersion,
    },
  });
  if (existingList.length > 0) {
    // Same 4-tuple + identical content & linked evidence (verified by CanPublishProjectSummary) -> idempotent return
    return context.edit(existingList[0].ref, async () => {});
  }

  const keyStr = summaryKey(fields);
  const summaryId = id ?? deterministicSummaryId(keyStr);
  const summary = ref('ProjectSummary', summaryId);
  return context.edit(summary, async graph => {
    await graph.read(project);
    if (supersedes) {
      const prior = await graph.read(supersedes);
      if (prior.properties.status === 'active') {
        await graph.edit(prior.ref, prior.revision, withUpdatedAt({ status: 'stale' }));
      }
    }
    const ts = nowIso();
    const createdEvidence = buildEvidenceItem(
      'summary-source:' + summaryId,
      '项目摘要来源证据',
      'project_summary_source',
      {
        ...evidence,
        sourceSystem: evidence.sourceSystem ?? fields.sourceInstallation,
        sourceId: evidence.sourceId ?? fields.sourceObjectId,
        confirmationState: evidence.confirmationState ?? confirmationState ?? 'confirmed',
      },
    );
    await createBatch(graph, [
      {
        ref: summary,
        properties: compact({
          id: summaryId,
          ...fields,
          status: 'active',
          recordedAt: ts,
          updatedAt: ts,
          confirmationState: confirmationState ?? 'confirmed',
        }),
      },
      createdEvidence,
    ]);
    await linkBatch(graph, [
      { type: 'ProjectSummaryProject', from: summary, to: project },
      supersedes && { type: 'SummarySupersedes', from: summary, to: supersedes },
      { type: 'ProjectSummaryEvidence', from: summary, to: createdEvidence.ref },
    ]);
  });
}

async function canMarkProjectSummaryStale({ summary }, { objects }) {
  const { properties } = await objects.read(summary);
  return properties.status === 'active';
}

function markProjectSummaryStale({ summary, expectedRevision }, context) {
  return context.edit(summary, async graph => {
    await graph.edit(summary, expectedRevision, withUpdatedAt({ status: 'stale' }));
  });
}

async function canRevokeProjectSummary({ summary }, { objects }) {
  const { properties } = await objects.read(summary);
  return properties.status !== 'revoked';
}

function revokeProjectSummary({ summary, expectedRevision, revocationReason }, context) {
  return context.edit(summary, async graph => {
    await graph.edit(summary, expectedRevision, withUpdatedAt({
      status: 'revoked',
      revocationReason,
    }));
  });
}

function recordCommercialMilestone({ project, commitment, requiresAcceptedCommitment, ...fields }, context) {
  const milestone = ref('CommercialMilestone', fields.id);
  const needsAcceptance = requiresAcceptedCommitment ?? Boolean(commitment);
  return context.edit(milestone, async graph => {
    if (commitment) await graph.read(commitment);
    await graph.create(milestone, withCreateTimestamps({
      ...fields,
      status: 'scheduled',
      requiresAcceptedCommitment: needsAcceptance,
    }));
    await linkBatch(graph, [
      { type: 'CommercialMilestoneProject', from: milestone, to: project },
      commitment && { type: 'CommercialMilestoneCommitment', from: milestone, to: commitment },
    ]);
  });
}

async function canAdvanceCommercialMilestone({
  milestone,
  status,
  invoiceRef,
  paymentEvidenceRef,
  paymentReceipt,
}, { objects }) {
  const { properties } = await objects.read(milestone);
  if (!MILESTONE_LEGAL_TRANSITIONS.get(properties.status)?.has(status)) return false;
  if (status === 'invoiced' && !invoiceRef && !properties.invoiceRef) return false;
  if (status === 'paid' && !paymentReceipt && !paymentEvidenceRef && !properties.paymentEvidenceRef) return false;
  if (['trigger_met', 'invoiced', 'paid'].includes(status) && properties.requiresAcceptedCommitment) {
    const [commitment] = await objects.follow(milestone, 'commitment');
    if (!commitment || commitment.properties.state !== 'fulfilled') return false;
    const [delivery] = await objects.follow(commitment.ref, 'currentDelivery');
    if (!delivery) return false;
    const [review] = await objects.follow(delivery.ref, 'review');
    if (!review || review.properties.result !== 'accepted') return false;
  }
  return true;
}

function advanceCommercialMilestone({
  milestone,
  expectedRevision,
  status,
  invoiceRef,
  paymentEvidenceRef,
  paymentReceipt,
}, context) {
  return context.edit(milestone, async graph => {
    await graph.edit(milestone, expectedRevision, withUpdatedAt({
      status,
      invoiceRef,
      paymentEvidenceRef: paymentEvidenceRef ?? paymentReceipt?.sourceRef,
    }));
    if (paymentReceipt) {
      const receipt = await addEvidence(
        graph,
        'billing-receipt:' + milestone.id + ':' + expectedRevision,
        '商业节点收款凭证',
        'billing_receipt',
        paymentReceipt,
      );
      await replaceSingleLink(graph, 'CommercialMilestoneReceipt', 'paymentReceipt', milestone, receipt);
    }
  });
}

// ---------------------------------------------------------------------------
// Backing Data Source Readers & Projections (CRM Ingestion Only, Edit-Only Fields Excluded)
// ---------------------------------------------------------------------------

function makeCrmSnapshotReader() {
  return async ({ items = [] } = {}) => ({
    sourceSystem: 'operation_forge_crm',
    items,
  });
}

function makeCrmSourceProjection(objectType, allowedFields) {
  const allowed = new Set(allowedFields);
  return {
    fields: [...allowedFields],
    async assertCurrent() {},
    async apply(graph, name, _input, result) {
      const rows = Array.isArray(result?.items) ? result.items : [];
      const batch = [];
      for (const row of rows) {
        if (!row || typeof row !== 'object' || typeof row.id !== 'string') continue;
        const filtered = Object.fromEntries(
          Object.entries(row).filter(([k, v]) => allowed.has(k) && v !== undefined),
        );
        batch.push({ ref: ref(objectType, row.id), properties: filtered });
      }
      if (batch.length) {
        await graph.ingestBatch(batch, name);
      }
      return {
        receipt: batch[0]?.ref ?? ref('Evidence', 'source-sync:' + name),
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Read-Only Executive Dashboard Query Functions (batch-traversal, canonical links)
// ---------------------------------------------------------------------------

async function listPendingDecisions({ projectId } = {}, { objects }) {
  const decisions = await objects.queryAll({ type: 'Decision', where: { status: 'pending' } });
  const [projectsByDec, decidersByDec] = await allOrSerial([
    () => batchFollow(objects, decisions, 'project'),
    () => batchFollow(objects, decisions, 'deciderPerson'),
  ]);
  const items = [];
  for (const decision of decisions) {
    const project = projectsByDec.get(decision.ref.id)?.[0] ?? null;
    const deciderPerson = decidersByDec.get(decision.ref.id)?.[0] ?? null;
    const linkedProjectId = project?.ref.id ?? null;
    if (projectId && linkedProjectId !== projectId) continue;
    items.push({
      id: decision.ref.id,
      ref: decision.ref,
      name: decision.properties.name,
      question: decision.properties.question,
      deciderName: deciderPerson?.properties.name ?? null,
      deciderPersonRef: deciderPerson?.ref ?? null,
      affectedScope: decision.properties.affectedScope,
      status: decision.properties.status,
      dueAt: decision.properties.dueAt ?? null,
      projectId: linkedProjectId,
      projectRef: project?.ref ?? null,
      revision: decision.revision,
    });
  }
  items.sort((a, b) => (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999') || a.id.localeCompare(b.id));
  return { count: items.length, items };
}

async function listAttentionCommitments({ projectId, withinDays = 14, referenceTime } = {}, { objects }) {
  const refMs = Date.parse(referenceTime ?? nowIso());
  const horizonMs = refMs + withinDays * 24 * 60 * 60 * 1000;
  const [commitments, activeDeps] = await allOrSerial([
    () => objects.queryAll({ type: 'Commitment' }),
    () => objects.queryAll({ type: 'Dependency', where: { status: 'active' } }),
  ]);
  const openCommitments = commitments.filter(c => c.properties.state !== 'fulfilled');

  const [blockedCommitmentsByDep, depOwnersByDep, projectsByComm, ownersByComm, recipientsByComm] = await allOrSerial([
    () => batchFollow(objects, activeDeps, 'blockedCommitment'),
    () => batchFollow(objects, activeDeps, 'blockerOwnerPerson'),
    () => batchFollow(objects, openCommitments, 'project'),
    () => batchFollow(objects, openCommitments, 'ownerPerson'),
    () => batchFollow(objects, openCommitments, 'recipientOrg'),
  ]);

  const blockersByCommitment = new Map();
  for (const dep of activeDeps) {
    const blockerOwnerPerson = depOwnersByDep.get(dep.ref.id)?.[0] ?? null;
    const summary = {
      id: dep.ref.id,
      ref: dep.ref,
      name: dep.properties.name,
      kind: dep.properties.kind,
      reason: dep.properties.reason,
      blockerOwnerName: blockerOwnerPerson?.properties.name ?? null,
      blockerOwnerPersonRef: blockerOwnerPerson?.ref ?? null,
    };
    const linkedCommitments = blockedCommitmentsByDep.get(dep.ref.id) ?? [];
    for (const target of linkedCommitments) {
      const list = blockersByCommitment.get(target.ref.id) ?? [];
      list.push(summary);
      blockersByCommitment.set(target.ref.id, list);
    }
  }

  const items = [];
  for (const commitment of openCommitments) {
    const project = projectsByComm.get(commitment.ref.id)?.[0] ?? null;
    const ownerPerson = ownersByComm.get(commitment.ref.id)?.[0] ?? null;
    const recipientOrg = recipientsByComm.get(commitment.ref.id)?.[0] ?? null;
    const linkedProjectId = project?.ref.id ?? null;
    if (projectId && linkedProjectId !== projectId) continue;
    const activeBlockers = blockersByCommitment.get(commitment.ref.id) ?? [];
    const dueAt = commitment.properties.dueAt ?? null;
    const isBlocked = activeBlockers.length > 0;
    const isDueSoon = Boolean(dueAt && Date.parse(dueAt) <= horizonMs);
    items.push({
      id: commitment.ref.id,
      ref: commitment.ref,
      name: commitment.properties.name,
      projectId: linkedProjectId,
      projectRef: project?.ref ?? null,
      recipientName: recipientOrg?.properties.name ?? null,
      recipientOrgRef: recipientOrg?.ref ?? null,
      primaryOwnerName: ownerPerson?.properties.name ?? null,
      ownerPersonRef: ownerPerson?.ref ?? null,
      state: commitment.properties.state,
      dueCondition: commitment.properties.dueCondition,
      dueAt,
      isBlocked,
      isDueSoon,
      activeBlockers,
    });
  }

  items.sort((a, b) =>
    Number(b.isBlocked) - Number(a.isBlocked) ||
    Number(b.isDueSoon) - Number(a.isDueSoon) ||
    (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999') ||
    a.id.localeCompare(b.id)
  );
  return {
    count: items.length,
    blockedCount: items.filter(item => item.isBlocked).length,
    dueSoonCount: items.filter(item => item.isDueSoon).length,
    items,
  };
}

function opportunityOrganizations(objects, opportunities) {
  return followStoredField(objects, opportunities, 'organization', 'Organization', 'name', false);
}

// 只读取指定的已存储字符串字段。权限和掩码由引擎判断，不补读隐藏值。
async function followStoredField(objects, items, link, targetType, field, strict = true) {
  if (objects.supportsFollowBatchTargetFields !== true || typeof objects.followBatch !== 'function') {
    return batchFollow(objects, items, link, strict);
  }
  if (!items.length) return new Map();
  const group = functionScope.getStore()?.follows ?? followGroup();
  if (group.failure) throw group.failure.error;
  const refs = dedupeRefs(items.map(item => item.ref));
  const sourceType = refs[0].type;
  const label = link === 'organization' ? '商机组织关联' : link;
  try {
    const targetFields = Array.isArray(field) ? field : [field];
    const result = await objects.followBatch(refs, link, sourceType, sourceType, { targetFields });
    const bySource = result?.bySource;
    if (result?.truncated !== false || !(bySource instanceof Map) || bySource.size !== refs.length) {
      throw new Error(`${label}结果不完整`);
    }
    const ordered = new Map();
    for (const { id } of refs) {
      const targets = bySource.get(id);
      if (!Array.isArray(targets)) throw new Error(`${label}缺少来源`);
      for (const item of targets) {
        if (item?.ref?.type !== targetType || typeof item.ref.id !== 'string' || !item.ref.id ||
            !item.properties || typeof item.properties !== 'object' || Array.isArray(item.properties) ||
            targetFields.some(key => item.properties[key] != null && typeof item.properties[key] !== 'string')) {
          throw new Error(`${label}目标无效`);
        }
      }
      ordered.set(id, targets);
    }
    return ordered;
  } catch (error) {
    stopFollows(group, error);
  }
}

// 只累计调用者确实可见的数字金额，不把隐藏或未定价金额按零元披露。
function opportunityTotals(items) {
  const totals = new Map();
  for (const { amount, currency, pricingStatus } of items) {
    if (pricingStatus === 'unpriced' || typeof amount !== 'number') continue;
    const key = currency ?? 'UNSPECIFIED';
    totals.set(key, (totals.get(key) ?? 0) + amount);
  }
  return [...totals].sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, totalAmount]) => ({ currency, totalAmount }));
}

function isRecruitingOpportunity(properties) {
  return properties.opportunityType === 'recruiting' ||
    properties.pipelineTrack === 'talent_recruiting' ||
    properties.mlCommercialSegment === 'recruiting_pipeline';
}

function summarizeOpportunities(items, sales) {
  const groups = new Map();
  for (const item of items) {
    const pipelineTrack = item.pipelineTrack ?? 'unknown';
    const { confirmationState } = item;
    const key = pipelineTrack + ':' + confirmationState;
    if (!groups.has(key)) groups.set(key, { pipelineTrack, confirmationState, rows: [] });
    groups.get(key).rows.push(item);
  }
  const byTrackAndConfirmation = [...groups].sort(([a], [b]) => a.localeCompare(b))
    .map(([, { pipelineTrack, confirmationState, rows }]) => ({
      pipelineTrack, confirmationState, count: rows.length, totalsByCurrency: opportunityTotals(rows),
    }));
  return {
    count: items.length,
    totalsByCurrency: opportunityTotals(items),
    confirmedClientSales: { count: sales.length, totalsByCurrency: opportunityTotals(sales) },
    byTrackAndConfirmation,
    items,
  };
}

async function queryActiveOpportunities({
  ownerPersonId,
  ownerName,
  stage,
  pipelineTrack,
  opportunityType,
  excludeRecruiting = false,
} = {}, { objects }, includeSummary) {
  const allOpps = await objects.queryAll({ type: 'Opportunity', ...(stage ? { where: { stage } } : {}) });
  const stageFiltered = allOpps.filter(opp => {
    if (!stage && OPPORTUNITY_TERMINAL_STAGES.has(opp.properties.stage)) return false;
    if (pipelineTrack && opp.properties.pipelineTrack !== pipelineTrack) return false;
    if (opportunityType && opp.properties.opportunityType !== opportunityType) return false;
    if (excludeRecruiting && isRecruitingOpportunity(opp.properties)) return false;
    return true;
  });

  const [orgsByOpp, ownersByOpp, contactsByOpp, referrersByOpp] = await allOrSerial([
    () => opportunityOrganizations(objects, stageFiltered),
    () => batchFollow(objects, stageFiltered, 'ownerPerson'),
    () => batchFollow(objects, stageFiltered, 'primaryContact'),
    () => batchFollow(objects, stageFiltered, 'referredByPerson', true),
  ]);

  const items = [];
  const sales = [];
  for (const opp of stageFiltered) {
    const org = orgsByOpp.get(opp.ref.id)?.[0] ?? null;
    const ownerPerson = ownersByOpp.get(opp.ref.id)?.[0] ?? null;
    const primaryContact = contactsByOpp.get(opp.ref.id)?.[0] ?? null;
    const referredByPerson = referrersByOpp.get(opp.ref.id)?.[0] ?? null;
    if (ownerPersonId && ownerPerson?.ref.id !== ownerPersonId) continue;
    if (ownerName && ownerPerson?.properties.name !== ownerName) continue;
    if (includeSummary && opp.properties.pipelineTrack === 'client_sales' && opp.properties.confirmationState === 'confirmed' &&
        !isRecruitingOpportunity(opp.properties)) {
      sales.push(opp.properties);
    }
    const amount = opp.properties.amount ?? null;
    const currency = opp.properties.currency ?? null;
    items.push({
      id: opp.ref.id,
      ref: opp.ref,
      name: opp.properties.name,
      stage: opp.properties.stage,
      primaryOwnerName: ownerPerson?.properties.name ?? null,
      ownerPersonRef: ownerPerson?.ref ?? null,
      organizationId: org?.ref.id ?? null,
      organizationRef: org?.ref ?? null,
      organizationName: org?.properties.name ?? null,
      primaryContactRef: primaryContact?.ref ?? null,
      primaryContactName: primaryContact?.properties.name ?? null,
      referredByPersonRef: referredByPerson?.ref ?? null,
      referredByPersonName: referredByPerson?.properties.name ?? null,
      pipelineTrack: opp.properties.pipelineTrack ?? null,
      ...(includeSummary && { confirmationState: opp.properties.confirmationState ?? 'unknown' }),
      opportunityType: opp.properties.opportunityType ?? null,
      amount,
      currency,
      pricingStatus: opp.properties.pricingStatus ?? null,
      winRate: opp.properties.winRate ?? null,
      nextAction: opp.properties.nextAction ?? null,
      nextActionDue: opp.properties.nextActionDue ?? null,
      sourceSystem: opp.properties.sourceSystem ?? null,
      sourceId: opp.properties.sourceId ?? null,
    });
  }
  items.sort((a, b) => (b.amount ?? -1) - (a.amount ?? -1) || a.id.localeCompare(b.id));
  if (includeSummary) return summarizeOpportunities(items, sales);
  return { count: items.length, totalsByCurrency: opportunityTotals(items), items };
}

async function listPendingAcceptances({ projectId } = {}, { objects }) {
  const commitments = await objects.queryAll({ type: 'Commitment', where: { state: 'in_review' } });
  const [projectsByComm, deliveriesByComm, ownersByComm, recipientsByComm] = await allOrSerial([
    () => batchFollow(objects, commitments, 'project'),
    () => batchFollow(objects, commitments, 'currentDelivery'),
    () => batchFollow(objects, commitments, 'ownerPerson'),
    () => batchFollow(objects, commitments, 'recipientOrg'),
  ]);

  const candidates = [];
  const deliveries = [];
  for (const commitment of commitments) {
    const project = projectsByComm.get(commitment.ref.id)?.[0] ?? null;
    const linkedProjectId = project?.ref.id ?? null;
    if (projectId && linkedProjectId !== projectId) continue;
    const delivery = deliveriesByComm.get(commitment.ref.id)?.[0] ?? null;
    if (!delivery) continue;
    const ownerPerson = ownersByComm.get(commitment.ref.id)?.[0] ?? null;
    const recipientOrg = recipientsByComm.get(commitment.ref.id)?.[0] ?? null;
    candidates.push({ commitment, project, delivery, ownerPerson, recipientOrg });
    deliveries.push(delivery);
  }

  const [reviewsByDelivery, verificationsByDelivery] = await allOrSerial([
    () => batchFollow(objects, deliveries, 'review'),
    () => batchFollow(objects, deliveries, 'verification'),
  ]);

  const items = [];
  for (const { commitment, project, delivery, ownerPerson, recipientOrg } of candidates) {
    const review = reviewsByDelivery.get(delivery.ref.id)?.[0] ?? null;
    if (review) continue;
    const verification = verificationsByDelivery.get(delivery.ref.id)?.[0] ?? null;
    items.push({
      commitmentId: commitment.ref.id,
      commitmentRef: commitment.ref,
      commitmentName: commitment.properties.name,
      projectId: project?.ref.id ?? null,
      projectRef: project?.ref ?? null,
      recipientName: recipientOrg?.properties.name ?? null,
      recipientOrgRef: recipientOrg?.ref ?? null,
      primaryOwnerName: ownerPerson?.properties.name ?? null,
      ownerPersonRef: ownerPerson?.ref ?? null,
      deliveryId: delivery.ref.id,
      deliveryRef: delivery.ref,
      deliveryName: delivery.properties.name,
      version: delivery.properties.version,
      artifactRef: delivery.properties.artifactRef,
      verificationSourceRef: verification?.properties.sourceRef ?? null,
      verificationOccurredAt: verification?.properties.occurredAt ?? null,
    });
  }
  items.sort((a, b) => a.commitmentId.localeCompare(b.commitmentId));
  return { count: items.length, items };
}

async function listOwnedProductsAndAssets({ assetKind, reuseScope } = {}, { objects }) {
  const [projects, allAssets] = await allOrSerial([
    () => objects.queryAll({ type: 'Project', where: { kind: 'owned_product' } }),
    () => objects.queryAll({ type: 'Asset' }),
  ]);

  const [
    projectsByAsset,
    ownerOrgsByAsset,
    maintainersByAsset,
    ownerOrgsByProject,
    ownerPersonsByProject,
    commissionersByProject,
    executorsByProject,
  ] = await allOrSerial([
    () => batchFollow(objects, allAssets, 'project'),
    () => batchFollow(objects, allAssets, 'ownerOrg'),
    () => batchFollow(objects, allAssets, 'maintainerPerson'),
    () => batchFollow(objects, projects, 'businessOwnerOrg'),
    () => batchFollow(objects, projects, 'primaryOwnerPerson'),
    () => batchFollow(objects, projects, 'commissionerOrg'),
    () => batchFollow(objects, projects, 'executorOrg'),
  ]);

  const assetCountByProject = new Map();
  const assets = [];
  for (const asset of allAssets) {
    const project = projectsByAsset.get(asset.ref.id)?.[0] ?? null;
    const ownerOrg = ownerOrgsByAsset.get(asset.ref.id)?.[0] ?? null;
    const maintainerPerson = maintainersByAsset.get(asset.ref.id)?.[0] ?? null;
    const linkedProjectId = project?.ref.id ?? null;
    if (linkedProjectId) {
      assetCountByProject.set(linkedProjectId, (assetCountByProject.get(linkedProjectId) ?? 0) + 1);
    }
    if (assetKind && asset.properties.assetKind !== assetKind) continue;
    if (reuseScope && asset.properties.reuseScope !== reuseScope) continue;
    assets.push({
      id: asset.ref.id,
      ref: asset.ref,
      name: asset.properties.name,
      assetKind: asset.properties.assetKind,
      version: asset.properties.version,
      ownerName: ownerOrg?.properties.name ?? null,
      ownerOrgRef: ownerOrg?.ref ?? null,
      maintainerName: maintainerPerson?.properties.name ?? null,
      maintainerPersonRef: maintainerPerson?.ref ?? null,
      reuseScope: asset.properties.reuseScope,
      status: asset.properties.status,
      canonicalRef: asset.properties.canonicalRef ?? null,
      projectId: linkedProjectId,
      projectRef: project?.ref ?? null,
    });
  }

  const ownedProducts = projects.map(project => {
    const businessOwnerOrg = ownerOrgsByProject.get(project.ref.id)?.[0] ?? null;
    const primaryOwnerPerson = ownerPersonsByProject.get(project.ref.id)?.[0] ?? null;
    const commissionerOrg = commissionersByProject.get(project.ref.id)?.[0] ?? null;
    const executorOrg = executorsByProject.get(project.ref.id)?.[0] ?? null;
    return {
      id: project.ref.id,
      ref: project.ref,
      name: project.properties.name,
      objective: project.properties.objective,
      businessOwnerName: businessOwnerOrg?.properties.name ?? null,
      businessOwnerOrgRef: businessOwnerOrg?.ref ?? null,
      primaryOwnerName: primaryOwnerPerson?.properties.name ?? null,
      primaryOwnerPersonRef: primaryOwnerPerson?.ref ?? null,
      commissionerName: commissionerOrg?.properties.name ?? null,
      commissionerOrgRef: commissionerOrg?.ref ?? null,
      executorName: executorOrg?.properties.name ?? null,
      executorOrgRef: executorOrg?.ref ?? null,
      deliveryStage: project.properties.deliveryStage ?? null,
      deploymentStage: project.properties.deploymentStage ?? null,
      assetCount: assetCountByProject.get(project.ref.id) ?? 0,
    };
  }).sort((a, b) => a.id.localeCompare(b.id));

  assets.sort((a, b) => a.id.localeCompare(b.id));
  return { ownedProducts, assets };
}

async function buildExecutiveOverview({ referenceTime, withinDays = 14 } = {}, context, includeRestricted) {
  const { objects } = context;
  const [
    allProjects,
    pendingDecisionsRaw,
    attentionCommitmentsRaw,
    activeOpportunities,
    pendingAcceptancesRaw,
    ownedProductsAndAssetsRaw,
    activeSummaries,
    milestones,
  ] = await allOrSerial([
    () => objects.queryAll({ type: 'Project' }),
    () => listPendingDecisions({}, context),
    () => listAttentionCommitments({ referenceTime, withinDays }, context),
    () => queryActiveOpportunities({}, context, true),
    () => listPendingAcceptances({}, context),
    () => listOwnedProductsAndAssets({}, context),
    () => objects.queryAll({ type: 'ProjectSummary', where: { status: 'active' } }),
    () => objects.queryAll({ type: 'CommercialMilestone' }),
  ]);

  const restrictedProjectIds = includeRestricted
    ? new Set()
    : new Set(
        allProjects
          .filter(p => p.properties.dataScope === 'client_confidential' || p.properties.dataScope === 'executive_only')
          .map(p => p.ref.id),
      );

  const [projectsBySummary, projectsByMilestone] = restrictedProjectIds.size > 0
    ? await allOrSerial([
        () => batchFollow(objects, activeSummaries, 'project'),
        () => batchFollow(objects, milestones, 'project'),
      ])
    : [new Map(), new Map()];

  const pendingDecisionsItems = restrictedProjectIds.size > 0
    ? pendingDecisionsRaw.items.filter(item => !item.projectId || !restrictedProjectIds.has(item.projectId))
    : pendingDecisionsRaw.items;
  const pendingDecisions = { count: pendingDecisionsItems.length, items: pendingDecisionsItems };

  const attentionCommitmentsItems = restrictedProjectIds.size > 0
    ? attentionCommitmentsRaw.items.filter(item => !item.projectId || !restrictedProjectIds.has(item.projectId))
    : attentionCommitmentsRaw.items;
  const attentionCommitments = {
    count: attentionCommitmentsItems.length,
    blockedCount: attentionCommitmentsItems.filter(item => item.isBlocked).length,
    dueSoonCount: attentionCommitmentsItems.filter(item => item.isDueSoon).length,
    items: attentionCommitmentsItems,
  };

  const pendingAcceptancesItems = restrictedProjectIds.size > 0
    ? pendingAcceptancesRaw.items.filter(item => !item.projectId || !restrictedProjectIds.has(item.projectId))
    : pendingAcceptancesRaw.items;
  const pendingAcceptances = { count: pendingAcceptancesItems.length, items: pendingAcceptancesItems };

  const ownedProductsAndAssets = restrictedProjectIds.size > 0
    ? {
        ownedProducts: ownedProductsAndAssetsRaw.ownedProducts.filter(item => !restrictedProjectIds.has(item.id)),
        assets: ownedProductsAndAssetsRaw.assets.filter(item => !item.projectId || !restrictedProjectIds.has(item.projectId)),
      }
    : ownedProductsAndAssetsRaw;

  const effectiveReferenceTime = referenceTime ?? nowIso();
  const refMs = Date.parse(effectiveReferenceTime);
  const activeProjectSummariesCount = activeSummaries.filter(item => {
    if (!includeRestricted && item.properties.disclosureLevel === 'executive_only') return false;
    if (restrictedProjectIds.size > 0) {
      const linkedProjId = projectsBySummary.get(item.ref.id)?.[0]?.ref.id ?? null;
      if (linkedProjId && restrictedProjectIds.has(linkedProjId)) return false;
    }
    return !item.properties.expiresAt || Date.parse(item.properties.expiresAt) > refMs;
  }).length;

  const pendingCommercialMilestonesCount = milestones.filter(item => {
    if (MILESTONE_TERMINAL_STATUSES.has(item.properties.status)) return false;
    if (restrictedProjectIds.size > 0) {
      const linkedProjId = projectsByMilestone.get(item.ref.id)?.[0]?.ref.id ?? null;
      if (linkedProjId && restrictedProjectIds.has(linkedProjId)) return false;
    }
    return true;
  }).length;

  return {
    generatedAt: effectiveReferenceTime,
    disclosureContext: includeRestricted ? 'restricted_included' : 'standard',
    pendingDecisions,
    attentionCommitments,
    activeOpportunities,
    pendingAcceptances,
    ownedProductsAndAssets,
    activeProjectSummariesCount,
    pendingCommercialMilestonesCount,
  };
}

async function getExecutiveOverview(input = {}, context) {
  return buildExecutiveOverview(input, context, false);
}

async function getExecutiveOverviewIncludingRestricted(input = {}, context) {
  return buildExecutiveOverview(input, context, true);
}

async function listPendingCommunicationIntakes({ triageState, channel } = {}, { objects }) {
  const where = compact({ triageState, channel });
  const intakes = await objects.queryAll({
    type: 'CommunicationIntake',
    ...(Object.keys(where).length > 0 ? { where } : {}),
  });

  const [orgsByIntake, oppsByIntake, evidenceByIntake, decisionsByIntake] = await allOrSerial([
    () => batchFollow(objects, intakes, 'matchedOrganization'),
    () => batchFollow(objects, intakes, 'matchedOpportunity'),
    () => batchFollow(objects, intakes, 'emittedEvidence'),
    () => batchFollow(objects, intakes, 'escalatedDecision'),
  ]);

  let ingestedCount = 0;
  let signalSubmittedCount = 0;
  let decisionEscalatedCount = 0;
  let archivedNoiseCount = 0;

  const items = intakes.map(intake => {
    const p = intake.properties;
    if (p.triageState === 'ingested') ingestedCount += 1;
    else if (p.triageState === 'signal_submitted') signalSubmittedCount += 1;
    else if (p.triageState === 'decision_escalated') decisionEscalatedCount += 1;
    else if (p.triageState === 'archived_noise') archivedNoiseCount += 1;

    const org = orgsByIntake.get(intake.ref.id)?.[0] ?? null;
    const opp = oppsByIntake.get(intake.ref.id)?.[0] ?? null;
    const ev = evidenceByIntake.get(intake.ref.id)?.[0] ?? null;
    const dec = decisionsByIntake.get(intake.ref.id)?.[0] ?? null;

    return {
      id: intake.ref.id,
      ref: intake.ref,
      name: p.name,
      channel: p.channel,
      triageState: p.triageState,
      relationshipClass: p.relationshipClass,
      sellerSide: p.sellerSide,
      actionableSales: p.actionableSales,
      confidence: p.confidence,
      projectKey: p.projectKey,
      peerLabel: p.peerLabel,
      peerFingerprint: p.peerFingerprint,
      topicSummary: p.topicSummary,
      classifierMode: p.classifierMode,
      occurredAt: p.occurredAt ?? null,
      proposedNextAction: p.proposedNextAction ?? null,
      triageReason: p.triageReason ?? null,
      triageOutcome: p.triageOutcome ?? null,
      aipConsultationStatus: p.aipConsultationStatus ?? null,
      aipRecommendedDisposition: p.aipRecommendedDisposition ?? null,
      aipConsultationSummary: p.aipConsultationSummary ?? null,
      aipConfidence: p.aipConfidence ?? null,
      aipModel: p.aipModel ?? null,
      matchedOrganizationId: org?.ref.id ?? null,
      matchedOrganizationRef: org?.ref ?? null,
      matchedOrganizationName: org?.properties.name ?? null,
      matchedOpportunityId: opp?.ref.id ?? null,
      matchedOpportunityRef: opp?.ref ?? null,
      matchedOpportunityName: opp?.properties.name ?? null,
      emittedEvidenceId: ev?.ref.id ?? null,
      emittedEvidenceRef: ev?.ref ?? null,
      escalatedDecisionId: dec?.ref.id ?? null,
      escalatedDecisionRef: dec?.ref ?? null,
      revision: intake.revision,
    };
  });

  items.sort((a, b) =>
    (b.occurredAt ?? '').localeCompare(a.occurredAt ?? '') || a.id.localeCompare(b.id),
  );

  return {
    totalCount: items.length,
    ingestedCount,
    signalSubmittedCount,
    decisionEscalatedCount,
    archivedNoiseCount,
    items,
  };
}

async function getCommunicationIntakeContext({ intake }, { objects }) {
  const row = await objects.read(intake);
  const p = row.properties;
  // 直接匹配可能指向内部组织或已结案商机，仍按原关联权限取名，不能用下方筛选后的清单替代。
  const projectMatches = objects.supportsFollowBatchTargetFields === true && typeof objects.followBatch === 'function';
  const matchedName = async (link, type) =>
    (await followStoredField(objects, [row], link, type, 'name')).get(row.ref.id);
  const [[org], [opp], [ev], [dec], allOrgs, allOpps] = await allOrSerial([
    () => projectMatches ? matchedName('matchedOrganization', 'Organization') : objects.follow(intake, 'matchedOrganization'),
    () => projectMatches ? matchedName('matchedOpportunity', 'Opportunity') : objects.queryAll({
      type: 'Opportunity',
      from: { object: intake, link: 'matchedOpportunity' },
      select: ['id', 'name'],
    }),
    () => objects.queryAll({
      type: 'Evidence',
      from: { object: intake, link: 'emittedEvidence' },
      select: ['id'],
    }),
    () => objects.follow(intake, 'escalatedDecision'),
    () => objects.queryAll({ type: 'Organization', select: ['name', 'orgRole', 'customerStatus', 'aliases'] }),
    () => objects.queryAll({
      type: 'Opportunity',
      select: ['id', 'name', 'stage', 'nextAction'],
    }),
  ]);

  const activeOpps = allOpps.filter(item => !OPPORTUNITY_TERMINAL_STAGES.has(item.properties.stage));
  const orgsByOpp = await opportunityOrganizations(objects, activeOpps);

  const organizations = allOrgs
    .filter(item => item.properties.orgRole !== 'internal')
    .map(item => ({
      id: item.ref.id,
      ref: item.ref,
      name: item.properties.name,
      orgRole: item.properties.orgRole,
      customerStatus: item.properties.customerStatus ?? null,
      aliases: Array.isArray(item.properties.aliases) ? item.properties.aliases.slice(0, 8) : [],
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

  const activeOpportunities = activeOpps
    .map(item => {
      const oppOrg = orgsByOpp.get(item.ref.id)?.[0] ?? null;
      return {
        id: item.ref.id,
        ref: item.ref,
        name: item.properties.name,
        stage: item.properties.stage,
        organizationId: oppOrg?.ref.id ?? null,
        organizationName: oppOrg?.properties.name ?? null,
        nextAction: item.properties.nextAction ?? null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

  return {
    intake: {
      id: row.ref.id,
      ref: row.ref,
      name: p.name,
      channel: p.channel,
      triageState: p.triageState,
      relationshipClass: p.relationshipClass,
      sellerSide: p.sellerSide,
      actionableSales: p.actionableSales,
      confidence: p.confidence,
      projectKey: p.projectKey,
      peerLabel: p.peerLabel,
      peerFingerprint: p.peerFingerprint,
      topicSummary: p.topicSummary,
      classifierMode: p.classifierMode,
      occurredAt: p.occurredAt ?? null,
      proposedNextAction: p.proposedNextAction ?? null,
      triageReason: p.triageReason ?? null,
      triageOutcome: p.triageOutcome ?? null,
      aipConsultationStatus: p.aipConsultationStatus ?? null,
      aipRecommendedDisposition: p.aipRecommendedDisposition ?? null,
      aipConsultationSummary: p.aipConsultationSummary ?? null,
      aipConfidence: p.aipConfidence ?? null,
      aipModel: p.aipModel ?? null,
      matchedOrganizationId: org?.ref.id ?? null,
      matchedOrganizationRef: org?.ref ?? null,
      matchedOrganizationName: org?.properties.name ?? null,
      matchedOpportunityId: opp?.ref.id ?? null,
      matchedOpportunityRef: opp?.ref ?? null,
      matchedOpportunityName: opp?.properties.name ?? null,
      emittedEvidenceId: ev?.ref.id ?? null,
      emittedEvidenceRef: ev?.ref ?? null,
      escalatedDecisionId: dec?.ref.id ?? null,
      escalatedDecisionRef: dec?.ref ?? null,
      revision: row.revision,
    },
    escalatedDecision: dec
      ? {
          id: dec.ref.id,
          ref: dec.ref,
          name: dec.properties.name,
          status: dec.properties.status,
          question: dec.properties.question,
          optionsSummary: dec.properties.optionsSummary ?? null,
        }
      : null,
    organizations,
    activeOpportunities,
  };
}

async function validateCommunicationIntakeConsultation({ intake }, { objects }) {
  const row = await objects.read(intake);
  const p = row.properties;
  const [[org], [ev], [colReq], [schedEv]] = await allOrSerial([
    () => objects.follow(intake, 'matchedOrganization'),
    () => objects.follow(intake, 'emittedEvidence'),
    () => objects.follow(intake, 'salesCollateralRequests').catch(() => []),
    () => objects.follow(intake, 'scheduleEvents').catch(() => []),
  ]);

  const base = {
    intakeId: row.ref.id,
    recommendedDisposition: p.aipRecommendedDisposition ?? null,
    aipConfidence: p.aipConfidence ?? null,
    hasMatchedOrganization: Boolean(org),
    hasEmittedEvidence: Boolean(ev && ev.ref.id.startsWith('ev-sales-')),
  };

  if (p.aipConsultationStatus !== 'approved') {
    return { ...base, valid: false, reason: '未在 Scenario 中提交有效的 AIP 会诊状态（aipConsultationStatus 须为 approved）' };
  }
  if (!AIP_DISPOSITIONS.has(p.aipRecommendedDisposition)) {
    return { ...base, valid: false, reason: '缺少合法的 aipRecommendedDisposition 处置建议' };
  }
  if (typeof p.aipConsultationSummary !== 'string' || p.aipConsultationSummary.trim().length < 12) {
    return { ...base, valid: false, reason: 'aipConsultationSummary 摘要为空或过短（至少 12 字）' };
  }
  if (hasSensitivePiiLeak(p.aipConsultationSummary) || hasSensitivePiiLeak(p.proposedNextAction ?? '')) {
    return { ...base, valid: false, reason: 'AIP 会诊摘要或下一步动作包含未脱敏敏感信息' };
  }
  if (typeof p.aipConfidence !== 'number' || !Number.isFinite(p.aipConfidence) || p.aipConfidence < 0 || p.aipConfidence > 100) {
    return { ...base, valid: false, reason: 'aipConfidence 必须为 0-100 数值' };
  }
  if (p.aipRecommendedDisposition === 'submit_sales_signal') {
    if (!org || !['client', 'prospect', 'mixed'].includes(org.properties.orgRole)) {
      return { ...base, valid: false, reason: 'submit_sales_signal 建议必须关联有效的 client/prospect/mixed 组织' };
    }
    if (!ev || !ev.ref.id.startsWith('ev-sales-')) {
      return { ...base, valid: false, reason: 'submit_sales_signal 建议必须已生成 ev-sales-* 待处理商务信号证据' };
    }
  } else if (p.aipRecommendedDisposition === 'create_work_item') {
    const wiId = 'wi-intake-' + salesKey([intake.id]).slice(0, 20);
    const [wi] = await objects.queryAll({ type: 'WorkItem', where: { id: wiId } }).catch(() => []);
    if (!wi) {
      return { ...base, valid: false, reason: 'create_work_item 建议必须已生成对应的 wi-intake-* 执行工作项' };
    }
  } else if (p.aipRecommendedDisposition === 'create_commitment') {
    const comId = 'com-intake-' + salesKey([intake.id]).slice(0, 20);
    const [com] = await objects.queryAll({ type: 'Commitment', where: { id: comId } }).catch(() => []);
    if (!com || com.properties?.confirmationState !== 'confirmed') {
      return { ...base, valid: false, reason: 'create_commitment 建议必须已生成经确认的 com-intake-* Commitment（未确认请求不可建承诺）' };
    }
  } else if (p.aipRecommendedDisposition === 'request_collateral') {
    if (!colReq) {
      return { ...base, valid: false, reason: 'request_collateral 建议必须已生成关联的 SalesCollateralRequest' };
    }
  } else if (p.aipRecommendedDisposition === 'schedule_tentative') {
    if (!schedEv || schedEv.properties?.status !== 'tentative' || schedEv.properties?.confirmationState !== 'provisional') {
      return { ...base, valid: false, reason: 'schedule_tentative 建议必须已生成关联的待确认 ScheduleEvent(tentative/provisional)' };
    }
  }
  return { ...base, valid: true, reason: null };
}

// ---------------------------------------------------------------------------
// Company ScheduleEvent Actions & Read-Only Query (Company Schedules Only)
// ---------------------------------------------------------------------------

const PERSONAL_SCHEDULE_FORBIDDEN_RE = /^\[(?:私人|个人|private)\]/i;

function assertValidCompanyScheduleFields({ name, startAt, endAt, location, agendaSummary }) {
  const cleanName = String(name ?? '').trim();
  if (!cleanName) throw new Error('公司行程名称不能为空');
  if (PERSONAL_SCHEDULE_FORBIDDEN_RE.test(cleanName)) {
    throw new Error('MDNCompany 仅允许登记公司业务行程，私人行程必须物理隔离在本体之外');
  }
  const startMs = Date.parse(startAt);
  const endMs = Date.parse(endAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    throw new Error('公司行程结束时间必须晚于开始时间');
  }
  for (const fieldValue of [cleanName, location, agendaSummary]) {
    if (fieldValue && hasSensitivePiiLeak(String(fieldValue))) {
      throw new Error('公司行程字段包含未脱敏敏感信息（手机号/邮箱/证件号/密钥），已拒绝入账');
    }
  }
}

// 排期来源通过 ScheduleEventSource Indexing 写入；日历绑定和项目／承诺由授权 Action 补充。

const SOURCE_LINK_TYPES = ['ScheduleEvent', 'Evidence'];
const LINK_AUTHORITY = 'mdn-source-reconciliation';
const referenceId = raw => typeof raw === 'string' ? raw.trim() : '';
const sameRef = (left, right) => left?.type === right?.type && left?.id === right?.id;

async function authorizedResolution(read) {
  try {
    return await read();
  } catch (error) {
    if ([403, 404].includes(error.status) || ['PermissionDenied', 'NotFound'].includes(error.constructor?.name)) return undefined;
    throw error;
  }
}

async function resolveSourceLink(graph, row, spec, id) {
  // 历史证据保留观察当时的组织。未结束的当前日程只沿有已定案决定的明确归并链解析。
  const currentOrganization = spec.target === 'Organization' && row.ref.type === 'ScheduleEvent' &&
    !SCHEDULE_EVENT_TERMINAL_STATUSES.has(row.properties.status);
  const visited = new Set();
  let target = await authorizedResolution(() => graph.read(ref(spec.target, id)));
  if (!target) return { issue: 'target_missing_or_unreadable' };
  while (currentOrganization && target.properties.confirmationState === 'superseded') {
    if (visited.has(target.ref.id)) return { issue: 'merge_cycle' };
    visited.add(target.ref.id);
    const [next, decision] = await Promise.all([
      authorizedResolution(() => graph.follow(target.ref, 'mergedInto')),
      authorizedResolution(() => graph.follow(target.ref, 'mergeDecision')),
    ]);
    if (next?.length !== 1 || decision?.length !== 1 || decision[0].properties.status !== 'decided') {
      return { issue: 'merge_unresolved' };
    }
    target = next[0];
  }
  if (currentOrganization && target.properties.confirmationState === 'revoked') return { issue: 'target_revoked' };
  return { desired: target.ref };
}

export async function inspectSourceLinksInGraph(graph, object, fields) {
  if (!SOURCE_LINK_TYPES.includes(object.type)) throw new Error(`不支持来源链接对账：${object.type}`);
  const row = await graph.read(object);
  if (!isSourceObject(object.type, object.id, row.properties)) {
    return { object, skipped: 'not_source_object', differences: [] };
  }
  const differences = [];
  let matchIssues = [];
  try {
    matchIssues = JSON.parse(row.properties.relationshipReview ?? '[]');
    if (!Array.isArray(matchIssues)) throw new Error('invalid relationship review');
  } catch {
    matchIssues = [{ reason: 'relationship_review_unreadable' }];
  }
  for (const [field, spec] of Object.entries(FIELD_AUTHORITY[object.type].idLinks)) {
    if (fields && !fields.has(field)) continue;
    const id = referenceId(row.properties[field]);
    const raw = row.properties[field];
    const { desired, issue } = id ? await resolveSourceLink(graph, row, spec, id) :
      raw === null ? { issue: 'source_reference_unreadable' } : {};
    const edges = await authorizedResolution(() => graph.readLinks(object, spec.end));
    const current = (edges ?? []).map(({ target, properties }) => ({
      target: target.ref,
      authority: properties.sourceAuthority === LINK_AUTHORITY ? 'source' : 'unknown',
    }));
    const obsolete = current.filter(edge => !sameRef(edge.target, desired));
    const matching = matchIssues.find(item => item && (!item.field || item.field === field ||
      (field === 'matchedOpportunityId' && item.field === 'matchedOrganizationId')));
    const unresolved = !edges ? 'relationship_unreadable' : issue ?? matching?.reason ??
      (current.some(edge => edge.authority !== 'source') ? 'existing_edge_authority_unknown' : undefined);
    const remove = unresolved ? [] : obsolete.map(edge => edge.target);
    const add = unresolved || current.some(edge => sameRef(edge.target, desired)) ? undefined : desired;
    differences.push({
      field, linkType: spec.link, sourceId: id || null, current, desired: desired ?? null,
      remove, add: add ?? null, issue: unresolved ?? null,
      ...(matching?.candidateIds && { candidateIds: matching.candidateIds }),
    });
  }
  return { object, differences };
}

function inspectSourceLinks({ object }, { objects }) {
  return inspectSourceLinksInGraph(objects, object);
}

export async function reconcileSourceLinksInGraph(graph, object, fields) {
  const report = await inspectSourceLinksInGraph(graph, object, fields);
  for (const difference of report.differences) {
    const { linkType, remove, add } = difference;
    for (const previous of remove) await graph.unlink({ type: linkType, from: object, to: previous });
    if (add) {
      try {
        await graph.link({ type: linkType, from: object, to: add, properties: { sourceAuthority: LINK_AUTHORITY } });
      } catch (error) {
        // 不可见的单值边会受引擎约束保护。让本次事务回滚，保留可见和不可见的现有边。
        if (error.message === 'Link cardinality exceeded') throw new Error('单值关系已有不可见或并发新增的边，待确认', { cause: error });
        throw error;
      }
    }
  }
  return report;
}

function reconcileSourceLinks({ object }, context) {
  return context.edit(object, async graph => { await reconcileSourceLinksInGraph(graph, object); });
}

function reconcileTargetLinks({ object }, context) {
  return context.edit(object, async graph => {
    const ids = new Set([object.id]);
    // 归并链变化也影响仍引用旧组织的当前日程。历史 Evidence 仍按原 ID 收敛。
    if (object.type === 'Organization') {
      for (const id of ids) {
        const aliases = await authorizedResolution(() => graph.follow(ref('Organization', id), 'mergedOrganizations'));
        for (const alias of aliases ?? []) ids.add(alias.ref.id);
      }
    }
    for (const type of SOURCE_LINK_TYPES) {
      const targetIds = type === 'Evidence' ? [object.id] : ids;
      const fields = Object.entries(FIELD_AUTHORITY[type].idLinks).filter(([, spec]) => spec.target === object.type);
      for (const [field] of fields) for (const id of targetIds) {
        if (referenceId(id) !== id) continue;
        // 目标迟到时也识别历史输入中的首尾空白；事务重新读取来源，防止旧目标覆盖新目标。
        const literal = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const query = literal.length <= 248
          ? { filter: { op: 'regex', property: field, value: `^\\s*${literal}\\s*$` } }
          : {};
        const sources = await graph.queryAll({ type, ...query });
        for (const { ref: source, properties } of sources) {
          if (referenceId(properties[field]) === id) await reconcileSourceLinksInGraph(graph, source, new Set([field]));
        }
      }
    }
  });
}

function recordScheduleObservation({ scheduleEvent, expectedRevision, calendar, project, commitment }, context) {
  return context.edit(scheduleEvent, async graph => {
    const row = await graph.read(scheduleEvent);
    const patch = {};
    if (calendar) {
      const { calendarId, eventId } = calendar;
      const { externalCalendarProvider, externalCalendarId, externalCalendarEventId } = row.properties;
      if (SCHEDULE_EVENT_TERMINAL_STATUSES.has(row.properties.status) ||
          (externalCalendarProvider && externalCalendarProvider !== 'feishu_primary') ||
          (externalCalendarId && externalCalendarId !== calendarId) ||
          (externalCalendarEventId && externalCalendarEventId !== eventId)) {
        throw new Error('日程已终止或绑定其他日历实例，待确认');
      }
      const existing = await graph.queryAll({ type: 'ScheduleEvent', where: { externalCalendarEventId: eventId } });
      if (existing.some(item => item.ref.id !== row.ref.id &&
        (!item.properties.externalCalendarProvider || item.properties.externalCalendarProvider === 'feishu_primary') &&
        (!item.properties.externalCalendarId || item.properties.externalCalendarId === calendarId))) {
        throw new Error('此日历实例已关联其他公司日程，待确认');
      }
      Object.assign(patch, {
        externalCalendarProvider: 'feishu_primary', externalCalendarId: calendarId,
        externalCalendarEventId: eventId, calendarSyncState: 'synced',
        // Tentative/provisional meetings MUST NOT be promoted into formal confirmed/synced client appointments
        ...(row.properties.status === 'confirmed' ? { status: 'synced' } : {}),
      });
    }
    if (row.revision !== expectedRevision || Object.entries(patch).some(([key, value]) => row.properties[key] !== value)) {
      await graph.edit(scheduleEvent, expectedRevision, withUpdatedAt(patch));
    }
    for (const [target, type, end] of [[project, 'ScheduleEventProject', 'project'], [commitment, 'ScheduleEventCommitment', 'commitment']]) {
      if (!target) continue;
      const existing = await graph.follow(scheduleEvent, end);
      if (existing.length && !existing.some(item => sameRef(item.ref, target))) {
        throw new Error(`日程已有其他 ${end} 关联，待确认`);
      }
      if (!existing.length) await link(graph, type, scheduleEvent, target);
    }
  });
}

async function canUpdateScheduleEventStatus({ scheduleEvent, status, startAt, endAt }, { objects }) {
  const row = await objects.read(scheduleEvent);
  const current = row.properties.status;
  if (SCHEDULE_EVENT_TERMINAL_STATUSES.has(current)) return false;
  const effectiveStart = startAt ?? row.properties.startAt;
  const effectiveEnd = endAt ?? row.properties.endAt;
  if (!(Date.parse(effectiveEnd) > Date.parse(effectiveStart))) return false;
  if (status === current) {
    return Boolean(startAt || endAt);
  }
  return Boolean(SCHEDULE_EVENT_LEGAL_TRANSITIONS.get(current)?.has(status));
}

function updateScheduleEventStatus({
  scheduleEvent,
  expectedRevision,
  status,
  startAt,
  endAt,
  location,
  agendaSummary,
}, context) {
  return context.edit(scheduleEvent, async graph => {
    const row = await graph.read(scheduleEvent);
    const effectiveStart = startAt ?? row.properties.startAt;
    const effectiveEnd = endAt ?? row.properties.endAt;
    assertValidCompanyScheduleFields({
      name: row.properties.name,
      startAt: effectiveStart,
      endAt: effectiveEnd,
      location: location ?? row.properties.location,
      agendaSummary: agendaSummary ?? row.properties.agendaSummary,
    });
    const statusChanged = status !== row.properties.status;
    await graph.edit(scheduleEvent, expectedRevision, withUpdatedAt({
      ...(statusChanged ? { status } : {}),
      startAt,
      endAt,
      location,
      agendaSummary,
    }));
  });
}

async function listUpcomingCompanySchedules({
  status,
  calendarSyncState,
  fromTime,
  toTime,
  organizationId,
  projectId,
  includeCancelled = false,
} = {}, { objects }) {
  const where = compact({ status, calendarSyncState });
  const events = await objects.queryAll({
    type: 'ScheduleEvent',
    ...(Object.keys(where).length > 0 ? { where } : {}),
  });

  const [
    ownersByEvent,
    orgsByEvent,
    oppsByEvent,
    projectsByEvent,
    commitmentsByEvent,
    intakesByEvent,
  ] = await allOrSerial([
    () => batchFollow(objects, events, 'ownerPerson'),
    () => batchFollow(objects, events, 'organization'),
    () => batchFollow(objects, events, 'opportunity'),
    () => batchFollow(objects, events, 'project'),
    () => batchFollow(objects, events, 'commitment'),
    () => batchFollow(objects, events, 'sourceIntake'),
  ]);

  const fromMs = fromTime ? Date.parse(fromTime) : null;
  const toMs = toTime ? Date.parse(toTime) : null;

  let pendingSyncCount = 0;
  let syncedCount = 0;
  const items = [];

  for (const ev of events) {
    const p = ev.properties;
    if (!includeCancelled && !status && p.status === 'cancelled') continue;
    const startMs = Date.parse(p.startAt);
    if (fromMs !== null && Number.isFinite(fromMs) && startMs < fromMs) continue;
    if (toMs !== null && Number.isFinite(toMs) && startMs > toMs) continue;

    const owner = ownersByEvent.get(ev.ref.id)?.[0] ?? null;
    const org = orgsByEvent.get(ev.ref.id)?.[0] ?? null;
    const opp = oppsByEvent.get(ev.ref.id)?.[0] ?? null;
    const proj = projectsByEvent.get(ev.ref.id)?.[0] ?? null;
    const comm = commitmentsByEvent.get(ev.ref.id)?.[0] ?? null;
    const intake = intakesByEvent.get(ev.ref.id)?.[0] ?? null;

    if (organizationId && org?.ref.id !== organizationId) continue;
    if (projectId && proj?.ref.id !== projectId) continue;

    if (p.calendarSyncState === 'pending') pendingSyncCount += 1;
    else if (p.calendarSyncState === 'synced') syncedCount += 1;

    items.push({
      id: ev.ref.id,
      ref: ev.ref,
      name: p.name,
      eventKind: p.eventKind,
      status: p.status,
      startAt: p.startAt,
      endAt: p.endAt,
      location: p.location ?? null,
      agendaSummary: p.agendaSummary ?? null,
      sourceChannel: p.sourceChannel,
      externalCalendarProvider: p.externalCalendarProvider ?? null,
      externalCalendarId: p.externalCalendarId ?? null,
      externalCalendarEventId: p.externalCalendarEventId ?? null,
      calendarSyncState: p.calendarSyncState,
      dataScope: p.dataScope,
      dedupeKey: p.dedupeKey,
      ownerPersonId: owner?.ref.id ?? null,
      ownerPersonRef: owner?.ref ?? null,
      ownerPersonName: owner?.properties.name ?? null,
      organizationId: org?.ref.id ?? null,
      organizationRef: org?.ref ?? null,
      organizationName: org?.properties.name ?? null,
      opportunityId: opp?.ref.id ?? null,
      opportunityRef: opp?.ref ?? null,
      opportunityName: opp?.properties.name ?? null,
      projectId: proj?.ref.id ?? null,
      projectRef: proj?.ref ?? null,
      projectName: proj?.properties.name ?? null,
      commitmentId: comm?.ref.id ?? null,
      commitmentRef: comm?.ref ?? null,
      commitmentName: comm?.properties.name ?? null,
      sourceIntakeId: intake?.ref.id ?? null,
      sourceIntakeRef: intake?.ref ?? null,
      revision: ev.revision,
    });
  }

  items.sort((a, b) => a.startAt.localeCompare(b.startAt) || a.id.localeCompare(b.id));
  return {
    count: items.length,
    pendingSyncCount,
    syncedCount,
    items,
  };
}

// ---------------------------------------------------------------------------
// Governed External Actions (Feishu + Google Workspace) & Native Foundry Effects
// ---------------------------------------------------------------------------

const TIER1_SELF_OPERATIONS = new Set([
  'calendar_create',
  'calendar_update',
  'calendar_delete',
  'task_create',
  'task_complete',
  'task_reopen',
  'mail_draft',
  'doc_create',
  'drive_create_folder',
]);

const TIER2_HITL_OPERATIONS = new Set([
  'task_update',
  'calendar_invite',
  'mail_send',
  'im_send',
  'drive_share',
]);

const CONNECTOR_ALLOWED_OPS = new Map([
  ['feishu_calendar', new Set(['calendar_create', 'calendar_update', 'calendar_delete', 'calendar_invite'])],
  ['feishu_task', new Set(['task_create', 'task_complete', 'task_reopen', 'task_update'])],
  ['feishu_mail', new Set(['mail_draft', 'mail_send'])],
  ['feishu_im', new Set(['im_send'])],
  ['feishu_docs', new Set(['doc_create'])],
  ['feishu_drive', new Set(['drive_create_folder', 'drive_share'])],
  ['gws_calendar', new Set(['calendar_create', 'calendar_update', 'calendar_delete', 'calendar_invite'])],
  ['gws_gmail', new Set(['mail_draft', 'mail_send'])],
  ['gws_drive', new Set(['drive_create_folder', 'drive_share'])],
]);

function makeExternalDispatchId(dedupeKey) {
  const cleaned = String(dedupeKey ?? '').trim();
  if (!cleaned || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(cleaned)) {
    throw new Error('外部动作 dedupeKey 格式不合法');
  }
  const candidate = cleaned.startsWith('ext-') ? cleaned : `ext-${cleaned}`;
  return candidate.slice(0, 80);
}

function resolveEffectHandlerName(connector) {
  return String(connector).startsWith('gws_') ? 'GwsConnectorEffect' : 'FeishuConnectorEffect';
}

function parseAndValidateExternalPayload(connector, operation, payloadJson, expectedTier) {
  const allowedOps = CONNECTOR_ALLOWED_OPS.get(connector);
  if (!allowedOps || !allowedOps.has(operation)) {
    throw new Error(`连接器 ${connector} 不支持操作 ${operation}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(String(payloadJson ?? ''));
  } catch {
    throw new Error('payloadJson 必须是合法的 JSON 对象字符串');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('payloadJson 必须解析为 JSON 对象');
  }
  const hasExternalAttendees =
    (Array.isArray(parsed.attendeeIds) && parsed.attendeeIds.length > 0) ||
    (Array.isArray(parsed.attendees) && parsed.attendees.length > 0);
  if (expectedTier === 'tier1_auto') {
    if (!TIER1_SELF_OPERATIONS.has(operation)) {
      throw new Error(`操作 ${operation} 属于 Tier 2 高风险对外动作，禁止通过 RequestSelfExternalAction 直接执行，必须先走 StageExternalDispatch 审批`);
    }
    if ((operation === 'calendar_create' || operation === 'calendar_update') && hasExternalAttendees) {
      throw new Error('包含外部参会人的日历邀请属于 Tier 2 高风险动作，请改用 StageExternalDispatch(operation="calendar_invite")');
    }
  } else if (expectedTier === 'tier2_hitl') {
    if (!TIER2_HITL_OPERATIONS.has(operation) && !TIER1_SELF_OPERATIONS.has(operation)) {
      throw new Error(`未知外部操作 ${operation}`);
    }
  }
  return parsed;
}

function buildEffectCallbackMeta(dispatchId, scheduleEventId = null, connector = '') {
  const homeDir = process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
  const gatewayUrl = (process.env.PUBLIC_URL || process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780').replace(/\/+$/, '');
  return {
    homeDir,
    gatewayUrl,
    dispatchId,
    scheduleEventId,
    connector,
    receiptAction: 'RecordExternalDispatchReceipt',
  };
}

function requestSelfExternalAction({
  dedupeKey,
  name,
  connector,
  operation,
  targetSummary,
  payloadJson,
  ownerPerson,
  dataScope,
  organization,
  opportunity,
  project,
  scheduleEvent,
  ...provenance
}, context) {
  const parsedPayload = parseAndValidateExternalPayload(connector, operation, payloadJson, 'tier1_auto');
  const cleanName = String(name ?? '').trim();
  if (!cleanName || /^\[(?:私人|个人|private)\]/i.test(cleanName)) {
    throw new Error('MDNCompany 外部动作单仅允许公司业务动作，私人事务须走独立个人本体 PersonalLife');
  }
  const dispatchId = makeExternalDispatchId(dedupeKey);
  const dispatchRef = ref('ExternalDispatch', dispatchId);
  const effectHandler = resolveEffectHandlerName(connector);

  return context.edit(dispatchRef, async graph => {
    await graph.read(ownerPerson);
    if (organization) await graph.read(organization);
    if (opportunity) await graph.read(opportunity);
    if (project) await graph.read(project);
    if (scheduleEvent) await graph.read(scheduleEvent);

    const [prior] = await graph.queryAll({ type: 'ExternalDispatch', where: { id: dispatchId } });
    if (prior) {
      return;
    }

    await graph.create(dispatchRef, withCreateTimestamps({
      id: dispatchId,
      name: cleanName,
      connector,
      operation,
      governanceTier: 'tier1_auto',
      status: 'queued',
      targetSummary: String(targetSummary).trim(),
      payloadJson: JSON.stringify(parsedPayload),
      dataScope: dataScope ?? 'company_internal',
      dedupeKey,
      sourceSystem: provenance.sourceSystem ?? connector,
      sourceId: provenance.sourceId ?? dedupeKey,
      sourceVersion: provenance.sourceVersion,
      occurredAt: provenance.occurredAt,
      confirmationState: provenance.confirmationState ?? 'confirmed',
    }));

    await linkBatch(graph, [
      { type: 'ExternalDispatchOwner', from: dispatchRef, to: ownerPerson },
      organization && { type: 'ExternalDispatchOrganization', from: dispatchRef, to: organization },
      opportunity && { type: 'ExternalDispatchOpportunity', from: dispatchRef, to: opportunity },
      project && { type: 'ExternalDispatchProject', from: dispatchRef, to: project },
      scheduleEvent && { type: 'ExternalDispatchScheduleEvent', from: dispatchRef, to: scheduleEvent },
    ]);

    if (typeof context.deferEffect === 'function' && !context.scenarioEvaluation) {
      context.deferEffect({
        name: `dispatch_${dispatchId}`.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 64),
        handler: effectHandler,
        payload: {
          dispatchId,
          connector,
          operation,
          governanceTier: 'tier1_auto',
          args: parsedPayload,
          callback: buildEffectCallbackMeta(dispatchId, scheduleEvent?.id ?? null, connector),
        },
      });
    }
  });
}

function stageExternalDispatch({
  dedupeKey,
  name,
  connector,
  operation,
  targetSummary,
  payloadJson,
  ownerPerson,
  dataScope,
  organization,
  opportunity,
  project,
  scheduleEvent,
  ...provenance
}, context) {
  const parsedPayload = parseAndValidateExternalPayload(connector, operation, payloadJson, 'tier2_hitl');
  const cleanName = String(name ?? '').trim();
  if (!cleanName || /^\[(?:私人|个人|private)\]/i.test(cleanName)) {
    throw new Error('MDNCompany 外部动作单仅允许公司业务动作，私人事务须走独立个人本体 PersonalLife');
  }
  const dispatchId = makeExternalDispatchId(dedupeKey);
  const dispatchRef = ref('ExternalDispatch', dispatchId);

  return context.edit(dispatchRef, async graph => {
    await graph.read(ownerPerson);
    if (organization) await graph.read(organization);
    if (opportunity) await graph.read(opportunity);
    if (project) await graph.read(project);
    if (scheduleEvent) await graph.read(scheduleEvent);

    const [prior] = await graph.queryAll({ type: 'ExternalDispatch', where: { id: dispatchId } });
    if (prior) return;

    // ZERO deferEffect here — Tier 2 MUST be explicitly approved before any external side effect is enqueued!
    await graph.create(dispatchRef, withCreateTimestamps({
      id: dispatchId,
      name: cleanName,
      connector,
      operation,
      governanceTier: 'tier2_hitl',
      status: 'pending_approval',
      targetSummary: String(targetSummary).trim(),
      payloadJson: JSON.stringify(parsedPayload),
      dataScope: dataScope ?? 'company_internal',
      dedupeKey,
      sourceSystem: provenance.sourceSystem ?? connector,
      sourceId: provenance.sourceId ?? dedupeKey,
      sourceVersion: provenance.sourceVersion,
      occurredAt: provenance.occurredAt,
      confirmationState: provenance.confirmationState ?? 'provisional',
    }));

    await linkBatch(graph, [
      { type: 'ExternalDispatchOwner', from: dispatchRef, to: ownerPerson },
      organization && { type: 'ExternalDispatchOrganization', from: dispatchRef, to: organization },
      opportunity && { type: 'ExternalDispatchOpportunity', from: dispatchRef, to: opportunity },
      project && { type: 'ExternalDispatchProject', from: dispatchRef, to: project },
      scheduleEvent && { type: 'ExternalDispatchScheduleEvent', from: dispatchRef, to: scheduleEvent },
    ]);
  });
}

// 行程的时间、地点和议程以日历为准：MDN 改期只向日历发送更新，新时间等日历同步回来后才显示。
// 无外部参会人的内部行程自动执行（Tier 1），其余先审批（Tier 2）。
export const RESCHEDULE_AUTO_EVENT_KINDS = new Set(['internal_meeting', 'travel_business', 'milestone_deadline']);

/** 外发单还没有结果时，同一改期请求沿用它；已发送、失败、被驳回或取消之后，再次请求另开一张。 */
const IN_FLIGHT_DISPATCH_STATUSES = new Set(['draft', 'pending_approval', 'approved', 'queued']);
const RESCHEDULE_ATTEMPT_LIMIT = 20;

function rescheduleDedupeKey(eventId, startAt, endAt, attempt = 0) {
  const timeKey = attempt ? `${startAt}|${endAt}|${attempt}` : `${startAt}|${endAt}`;
  const timeHash = createHash('sha256').update(timeKey).digest('hex').slice(0, 12);
  // 外发单 id 为 `ext-` + dedupeKey（上限 80）：过长或含其他字符的行程 id 改用其摘要，保证时间摘要完整保留。
  const idPart = /^[A-Za-z0-9._-]{1,52}$/.test(eventId)
    ? eventId
    : createHash('sha256').update(String(eventId)).digest('hex').slice(0, 24);
  return `reschedule-${idPart}-${timeHash}`;
}

/** 同一行程、同一时间的第几张改期外发单：取第一张不存在或还没有结果的。 */
async function rescheduleDispatchKey(context, eventId, startAt, endAt) {
  for (let attempt = 0; attempt < RESCHEDULE_ATTEMPT_LIMIT; attempt += 1) {
    const dedupeKey = rescheduleDedupeKey(eventId, startAt, endAt, attempt);
    const [prior] = await context.objects.queryAll({
      type: 'ExternalDispatch',
      where: { id: makeExternalDispatchId(dedupeKey) },
    });
    if (!prior || IN_FLIGHT_DISPATCH_STATUSES.has(prior.properties?.status)) return dedupeKey;
  }
  throw new Error(`这个行程改到同一时间已申请 ${RESCHEDULE_ATTEMPT_LIMIT} 次，请直接在日历中修改。`);
}

async function requestScheduleEventReschedule({
  scheduleEvent,
  startAt,
  endAt,
  reason,
  ownerPerson,
  calendarId,
  summary,
  description,
}, context) {
  const event = await context.objects.read(scheduleEvent);
  const props = event.properties;
  if (['completed', 'cancelled'].includes(props.status)) {
    throw new Error('已完成或已取消的行程不能改期。');
  }
  if (!props.externalCalendarEventId) {
    throw new Error('该行程还没有对应的日历事件，不能改期；请先在日历中创建，或等待日历同步。');
  }
  assertValidCompanyScheduleFields({ name: props.name, startAt, endAt });

  const dispatchInput = {
    dedupeKey: await rescheduleDispatchKey(context, scheduleEvent.id, startAt, endAt),
    name: `改期公司行程：${props.name}`.slice(0, 200),
    connector: props.externalCalendarProvider === 'google_primary' ? 'gws_calendar' : 'feishu_calendar',
    operation: 'calendar_update',
    targetSummary: `${props.name}（${props.externalCalendarEventId}）改到 ${startAt} – ${endAt}；原因：${String(reason).trim()}`.slice(0, 2000),
    payloadJson: JSON.stringify(compact({
      calendarId,
      eventId: props.externalCalendarEventId,
      startAt,
      endAt,
      summary,
      description,
    })),
    ownerPerson,
    dataScope: props.dataScope,
    scheduleEvent,
  };
  const autoRun = RESCHEDULE_AUTO_EVENT_KINDS.has(props.eventKind) && !props.matchedOrganizationId;
  return autoRun
    ? requestSelfExternalAction(dispatchInput, context)
    : stageExternalDispatch(dispatchInput, context);
}

function updateExternalDispatchDraft({
  dispatch,
  expectedRevision,
  connector,
  operation,
  targetSummary,
  payloadJson,
}, context) {
  return context.edit(dispatch, async graph => {
    const row = await graph.read(dispatch);
    if (!['pending_approval', 'draft'].includes(row.properties.status)) {
      throw new Error(`外部动作单状态为 ${row.properties.status}，仅允许编辑 pending_approval / draft 草稿`);
    }
    if (payloadJson !== undefined) {
      JSON.parse(payloadJson); // validate JSON syntax
    }
    await graph.edit(dispatch, expectedRevision, withUpdatedAt(compact({
      connector,
      operation,
      targetSummary,
      payloadJson,
    })));
  });
}

async function canApproveExternalDispatch({ dispatch }, { objects }) {
  const row = await objects.read(dispatch);
  return row.properties.status === 'pending_approval';
}

function approveExternalDispatch({ dispatch, expectedRevision, approvalNote }, context) {
  return context.edit(dispatch, async graph => {
    await graph.edit(dispatch, expectedRevision, withUpdatedAt({
      status: 'approved',
      approvalNote: approvalNote ?? `Approved by ${actorId(context)}`,
      confirmationState: 'confirmed',
    }));
  });
}

async function canRejectExternalDispatch({ dispatch }, { objects }) {
  const row = await objects.read(dispatch);
  return row.properties.status === 'pending_approval' || row.properties.status === 'draft';
}

function rejectExternalDispatch({ dispatch, expectedRevision, approvalNote }, context) {
  return context.edit(dispatch, async graph => {
    await graph.edit(dispatch, expectedRevision, withUpdatedAt({
      status: 'rejected',
      approvalNote,
      confirmationState: 'revoked',
    }));
  });
}

async function canExecuteApprovedExternalDispatch({ dispatch }, { objects }) {
  const row = await objects.read(dispatch);
  return row.properties.status === 'approved';
}

function executeApprovedExternalDispatch({ dispatch, expectedRevision }, context) {
  return context.edit(dispatch, async graph => {
    const row = await graph.read(dispatch);
    if (row.properties.status !== 'approved') {
      throw new Error('外部动作单尚未处于 approved 状态，拒绝执行');
    }
    const [linkedSchedule] = await graph.follow(dispatch, 'scheduleEvent');
    const parsedPayload = JSON.parse(row.properties.payloadJson);
    const effectHandler = resolveEffectHandlerName(row.properties.connector);

    await graph.edit(dispatch, expectedRevision, withUpdatedAt({
      status: 'queued',
    }));

    if (typeof context.deferEffect === 'function' && !context.scenarioEvaluation) {
      context.deferEffect({
        name: `dispatch_${row.ref.id}`.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 64),
        handler: effectHandler,
        payload: {
          dispatchId: row.ref.id,
          connector: row.properties.connector,
          operation: row.properties.operation,
          governanceTier: row.properties.governanceTier,
          args: parsedPayload,
          callback: buildEffectCallbackMeta(row.ref.id, linkedSchedule?.ref.id ?? null, row.properties.connector),
        },
      });
    }
  });
}

function recordExternalDispatchReceipt({
  dispatch,
  expectedRevision,
  status,
  externalResourceId,
  dispatchReceipt,
}, context) {
  return context.edit(dispatch, async graph => {
    const row = await graph.read(dispatch);
    if (row.properties.status !== 'queued') {
      return;
    }
    await graph.edit(dispatch, expectedRevision, withUpdatedAt({
      status,
      externalResourceId,
      dispatchReceipt,
    }));

    // Auto-reconcile linked ScheduleEvent when a calendar create/delete effect completes!
    const [linkedSchedule] = await graph.follow(dispatch, 'scheduleEvent');
    if (linkedSchedule && status === 'dispatched') {
      const op = row.properties.operation;
      const provider = row.properties.connector === 'gws_calendar' ? 'google_primary' : 'feishu_primary';
      if ((op === 'calendar_create' || op === 'calendar_invite') && externalResourceId) {
        const curStatus = linkedSchedule.properties.status;
        const nextStatus = curStatus === 'tentative' || curStatus === 'confirmed' ? 'synced' : undefined;
        const { calendarId } = JSON.parse(row.properties.payloadJson);
        const concreteId = typeof calendarId === 'string' && calendarId !== 'primary' ? calendarId : undefined;
        const { externalCalendarEventId, externalCalendarId } = linkedSchedule.properties;
        if ((externalCalendarEventId && externalCalendarEventId !== externalResourceId) ||
            (externalCalendarId && concreteId && externalCalendarId !== concreteId)) {
          throw new Error('日历回执与已确认的日程绑定冲突，待确认');
        }
        await graph.edit(linkedSchedule.ref, linkedSchedule.revision, withUpdatedAt({
          externalCalendarProvider: provider,
          externalCalendarId: concreteId ?? externalCalendarId,
          externalCalendarEventId: externalResourceId,
          calendarSyncState: 'synced',
          ...(nextStatus ? { status: nextStatus } : {}),
        }));
      } else if (op === 'calendar_delete' && linkedSchedule.properties.status !== 'cancelled' && linkedSchedule.properties.status !== 'completed') {
        await graph.edit(linkedSchedule.ref, linkedSchedule.revision, withUpdatedAt({
          status: 'cancelled',
          calendarSyncState: 'skipped',
        }));
      }
    }

    // 创建人工待办只证明任务已建，实际触达须由消息派发或后续通信事实确认。
    if (status === 'dispatched' && ['mail_send', 'im_send'].includes(row.properties.operation)) {
      const nowIso = new Date().toISOString();
      const [linkedThread] = await graph.follow(dispatch, 'outreachThread');
      const [ownerPerson] = await graph.follow(dispatch, 'ownerPerson');
      const [linkedOrg] = await graph.follow(dispatch, 'organization');
      const [linkedOpp] = await graph.follow(dispatch, 'opportunity');

      // 迟到回执不能覆盖已回复、已结束等更新的状态。
      if (linkedThread?.properties.replyState === 'follow_up_proposed') {
        const tp = linkedThread.properties;
        const nextAttempts = Number(tp.followUpAttemptCount ?? 0) + 1;
        const cadenceDays = tp.cadenceStage === 'd1_receipt_check'
          ? 2
          : tp.cadenceStage === 'd3_nudge'
            ? 5
            : tp.cadenceStage === 'd7_value_add'
              ? 7
              : 5;
        const nextFollowUpAt = new Date(Date.now() + cadenceDays * 86400_000).toISOString();
        await graph.edit(linkedThread.ref, linkedThread.revision, withUpdatedAt({
          replyState: 'follow_up_sent',
          direction: tp.lastInboundAt ? 'bidirectional' : 'outbound',
          lastOutboundAt: nowIso,
          followUpAttemptCount: nextAttempts,
          nextFollowUpAt,
        }));
      } else if (!linkedThread && ownerPerson) {
        const ch = row.properties.connector === 'gws_gmail'
          ? 'gmail'
          : row.properties.connector === 'feishu_mail'
            ? 'feishu_mail'
            : 'feishu_im';
        const threadRef = String(externalResourceId || row.ref.id).slice(0, 200);
        const threadId = 'outreach-' + salesKey([ch, threadRef]).slice(0, 20);
        const threadObjRef = ref('OutreachThread', threadId);
        const [priorThread] = await graph.queryAll({ type: 'OutreachThread', where: { id: threadId } });
        if (!priorThread) {
          const contactPool = [];
          if (linkedOpp) {
            const [pc] = await graph.follow(linkedOpp.ref, 'primaryContact').catch(() => []);
            if (pc) contactPool.push(pc);
          }
          if (linkedOrg) {
            const people = await graph.follow(linkedOrg.ref, 'people').catch(() => []);
            for (const p of people) {
              if (!contactPool.some(x => x.ref.id === p.ref.id)) contactPool.push(p);
            }
          }
          let recipientHint = '';
          try {
            const parsedPayload = JSON.parse(row.properties.payloadJson || '{}');
            if (Array.isArray(parsedPayload.to)) recipientHint = parsedPayload.to.join(',');
          } catch {}
          const profile = detectOutreachProfile({
            channel: ch,
            subject: row.properties.name,
            lastMessageSummary: row.properties.targetSummary,
            targetRecipientHint: recipientHint,
            contacts: contactPool,
          });
          const initialWaitDays = profile.isProposalOrPersonalEmail ? 1 : 3;
          await graph.create(threadObjRef, withCreateTimestamps({
            id: threadId,
            name: `${row.properties.targetSummary} · ${ch}`.slice(0, 500),
            channel: ch,
            threadRef,
            peerLabel: (linkedOrg?.properties.name || row.properties.targetSummary || '外联对象').slice(0, 200),
            peerFingerprint: 'peer-' + salesKey([ch, linkedOrg?.ref.id || row.properties.targetSummary]).slice(0, 16),
            subject: row.properties.name.slice(0, 500),
            direction: 'outbound',
            replyState: 'awaiting_reply',
            cadenceStage: 'initial',
            lastOutboundAt: nowIso,
            followUpAttemptCount: 0,
            nextFollowUpAt: new Date(Date.now() + initialWaitDays * 86400_000).toISOString(),
            lastMessageSummary: row.properties.targetSummary.slice(0, 1800),
            dataScope: row.properties.dataScope ?? 'company_internal',
            sourceSystem: row.properties.connector,
            sourceId: row.ref.id,
            occurredAt: nowIso,
            confirmationState: 'confirmed',
          }));
          await linkBatch(graph, [
            { type: 'OutreachThreadOwner', from: threadObjRef, to: ownerPerson.ref },
            linkedOrg && { type: 'OutreachThreadOrganization', from: threadObjRef, to: linkedOrg.ref },
            linkedOpp && { type: 'OutreachThreadOpportunity', from: threadObjRef, to: linkedOpp.ref },
            { type: 'ExternalDispatchOutreachThread', from: dispatch, to: threadObjRef },
          ]);
        }
      }

      const linkedColReqs = await graph.follow(dispatch, 'collateralRequests');
      for (const colReq of linkedColReqs) {
        if (colReq.properties.status !== 'delivered' && colReq.properties.status !== 'rejected') {
          await graph.edit(colReq.ref, colReq.revision, withUpdatedAt({
            status: 'delivered',
            confirmationState: 'confirmed',
          }));
        }
      }
    }
  });
}

async function listExternalDispatches({ connector, governanceTier, status } = {}, { objects }) {
  const where = compact({ connector, governanceTier, status });
  const rows = await objects.queryAll({
    type: 'ExternalDispatch',
    ...(Object.keys(where).length > 0 ? { where } : {}),
  });
  const [ownersByRow, orgsByRow, oppsByRow, projsByRow, schedsByRow] = await allOrSerial([
    () => batchFollow(objects, rows, 'ownerPerson'),
    () => batchFollow(objects, rows, 'organization'),
    () => batchFollow(objects, rows, 'opportunity'),
    () => batchFollow(objects, rows, 'project'),
    () => batchFollow(objects, rows, 'scheduleEvent'),
  ]);

  let pendingApprovalCount = 0;
  let queuedCount = 0;
  let dispatchedCount = 0;
  const items = rows.map(row => {
    const p = row.properties;
    if (p.status === 'pending_approval') pendingApprovalCount += 1;
    else if (p.status === 'queued') queuedCount += 1;
    else if (p.status === 'dispatched') dispatchedCount += 1;
    const owner = ownersByRow.get(row.ref.id)?.[0] ?? null;
    const org = orgsByRow.get(row.ref.id)?.[0] ?? null;
    const opp = oppsByRow.get(row.ref.id)?.[0] ?? null;
    const proj = projsByRow.get(row.ref.id)?.[0] ?? null;
    const sched = schedsByRow.get(row.ref.id)?.[0] ?? null;
    return {
      id: row.ref.id,
      ref: row.ref,
      name: p.name,
      connector: p.connector,
      operation: p.operation,
      governanceTier: p.governanceTier,
      status: p.status,
      targetSummary: p.targetSummary,
      payloadJson: p.payloadJson,
      externalResourceId: p.externalResourceId ?? null,
      approvalNote: p.approvalNote ?? null,
      dispatchReceipt: p.dispatchReceipt ?? null,
      dataScope: p.dataScope,
      dedupeKey: p.dedupeKey,
      ownerPersonId: owner?.ref.id ?? null,
      ownerPersonRef: owner?.ref ?? null,
      organizationId: org?.ref.id ?? null,
      organizationRef: org?.ref ?? null,
      opportunityId: opp?.ref.id ?? null,
      opportunityRef: opp?.ref ?? null,
      projectId: proj?.ref.id ?? null,
      projectRef: proj?.ref ?? null,
      scheduleEventId: sched?.ref.id ?? null,
      scheduleEventRef: sched?.ref ?? null,
      recordedAt: p.recordedAt ?? null,
      updatedAt: p.updatedAt ?? null,
      revision: row.revision,
    };
  });
  items.sort((a, b) => (b.recordedAt ?? '').localeCompare(a.recordedAt ?? '') || a.id.localeCompare(b.id));
  return { count: items.length, pendingApprovalCount, queuedCount, dispatchedCount, items };
}

// ---------------------------------------------------------------------------
// Native Transactional Effect Dispatchers (Executed by Foundry indexer ONLY!)
// ---------------------------------------------------------------------------

function buildConnectorExecEnv() {
  const home = homedir();
  const extraPaths = [
    join(home, '.local', 'bin'),
    join(home, '.nvm', 'versions', 'node', 'v24.11.1', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(home, '.hermes', 'node', 'bin'),
  ];
  const current = process.env.PATH ?? '';
  const merged = [...new Set([...current.split(':').filter(Boolean), ...extraPaths])].join(':');
  return {
    ...process.env,
    HOME: process.env.HOME || home,
    PATH: merged,
    LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1',
    LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1',
  };
}

function parseJsonBestEffort(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return {};
  try {
    return JSON.parse(s);
  } catch {
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a >= 0 && b > a) {
      try { return JSON.parse(s.slice(a, b + 1)); } catch { return {}; }
    }
    return {};
  }
}

function resolveCallbackOperatorToken(homeDir) {
  if (process.env.MDN_EFFECT_CALLBACK_TOKEN?.trim()) return process.env.MDN_EFFECT_CALLBACK_TOKEN.trim();
  try {
    const tokensPath = join(homeDir, 'tokens.json');
    if (existsSync(tokensPath)) {
      const doc = JSON.parse(readFileSync(tokensPath, 'utf8'));
      const tok = doc?.tokens?.operator?.token ?? null;
      if (typeof tok === 'string' && tok.length >= 16) return tok;
    }
  } catch {
    // ignore
  }
  return null;
}

async function reportDispatchReceipt(callbackMeta, { status, externalResourceId, dispatchReceipt }, signal) {
  if (!callbackMeta || process.env.MDN_EFFECT_CALLBACK_SKIP === '1') return;
  const gatewayUrl = (process.env.MDN_EFFECT_CALLBACK_URL || callbackMeta.gatewayUrl || '').replace(/\/+$/, '');
  const token = resolveCallbackOperatorToken(callbackMeta.homeDir);
  if (!gatewayUrl || !token) return;
  try {
    const queryRes = await fetch(`${gatewayUrl}/ontology/query`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        query: { type: 'ExternalDispatch', where: { id: callbackMeta.dispatchId } },
      }),
      signal,
    });
    if (!queryRes.ok) return;
    const queryBody = await queryRes.json();
    const row = queryBody?.items?.[0];
    if (!row?.revision) return;
    await fetch(`${gatewayUrl}/ontology/actions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        action: callbackMeta.receiptAction || 'RecordExternalDispatchReceipt',
        requestId: `eff-rcpt-${callbackMeta.dispatchId}-${row.revision}`,
        input: compact({
          dispatch: { type: 'ExternalDispatch', id: callbackMeta.dispatchId },
          expectedRevision: row.revision,
          status,
          externalResourceId: externalResourceId ? String(externalResourceId).slice(0, 180) : undefined,
          dispatchReceipt: dispatchReceipt ? String(dispatchReceipt).slice(0, 1800) : undefined,
        }),
      }),
      signal,
    });
  } catch {
    // Non-fatal callback error; action_effects table still holds authoritative completion state
  }
}

const RECIPIENT_PLACEHOLDER_RE = /^(?:待补|pending|tbd|unknown|none|n\/a|未配置|person-|org-)/i;

function resolveVaultRecipients(args = {}, homeDir) {
  const rawList = Array.isArray(args.to) ? args.to : (args.to ? [args.to] : []);
  const cleanEmails = rawList
    .map(v => String(v ?? '').trim())
    .filter(v => v && v.includes('@') && !RECIPIENT_PLACEHOLDER_RE.test(v));
  if (cleanEmails.length > 0) return cleanEmails;

  // Lookup verified external address in local 0600 Reachability Vault (never exposed to LLM)
  const vaultPath = join(homeDir || process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company'), 'state', 'contact-routing-vault.json');
  try {
    if (!existsSync(vaultPath)) return [];
    const vault = JSON.parse(readFileSync(vaultPath, 'utf8'));
    const entries = Array.isArray(vault?.contacts) ? vault.contacts : [];
    const hints = [
      ...rawList.map(v => String(v ?? '').trim().toLowerCase()),
      String(args.personId ?? '').trim().toLowerCase(),
      String(args.organizationId ?? '').trim().toLowerCase(),
      String(args.peerLabel ?? '').trim().toLowerCase(),
      String(args.subject ?? '').trim().toLowerCase(),
    ].filter(Boolean);
    for (const entry of entries) {
      const email = String(entry?.email ?? '').trim();
      if (!email || !email.includes('@')) continue;
      const keys = [
        entry.personId,
        entry.organizationId,
        entry.name,
        entry.orgName,
        ...(entry.aliases ?? []),
      ].filter(Boolean).map(k => String(k).trim().toLowerCase());
      if (keys.some(k => k.length >= 2 && hints.some(h => h === k || h.includes(k)))) {
        return [email];
      }
    }
  } catch {
    // Vault unavailable
  }
  return [];
}

async function syncDispatchedOutreachThread(callbackMeta, { channel, toList, subject, body, externalResourceId }, signal) {
  if (!callbackMeta?.dispatchId || process.env.MDN_EFFECT_CALLBACK_SKIP === '1') return;
  const gatewayUrl = (process.env.MDN_EFFECT_CALLBACK_URL || callbackMeta.gatewayUrl || '').replace(/\/+$/, '');
  const token = resolveCallbackOperatorToken(callbackMeta.homeDir);
  if (!gatewayUrl || !token) return;

  const gwPost = async (path, payload) => {
    const r = await fetch(`${gatewayUrl}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    return r.ok ? r.json() : null;
  };

  try {
    const primaryRecipient = String(toList?.[0] ?? '外部联系人').trim();
    const nowIso = new Date().toISOString();
    const summaryText = String(body ?? subject ?? '').replace(/\s+/g, ' ').slice(0, 240);

    // 1. Inspect the dispatched ExternalDispatch and its linked Organization / Opportunity / source OutreachThread
    let existingThread = null;
    const dRes = await gwPost('/ontology/query', {
      query: { type: 'ExternalDispatch', where: { id: callbackMeta.dispatchId } },
    });
    const dispatchRow = dRes?.items?.[0];
    if (dRes?.items?.length !== 1 || dispatchRow?.properties?.status !== 'dispatched') return;

    // 回执已关联的线程优先于来源及组织猜测。仅在确认没有关联时补录。
    const linked = await gwPost('/ontology/query', {
      query: { type: 'OutreachThread', from: { object: dispatchRow.ref, link: 'outreachThread' }, select: ['id'] },
    });
    if (linked?.items?.length !== 0) return;

    const srcId = String(dispatchRow.properties.sourceId ?? '');
    const threadSource = srcId && (dispatchRow.properties.sourceSystem === 'aip_outreach_followup' || srcId.startsWith('outreach-'));
    const [orgRes, oppRes] = await Promise.all([
      gwPost('/ontology/query', { query: { type: 'Organization', from: { object: dispatchRow.ref, link: 'organization' } } }).catch(() => null),
      gwPost('/ontology/query', { query: { type: 'Opportunity', from: { object: dispatchRow.ref, link: 'opportunity' } } }).catch(() => null),
    ]);
    const linkedOrgRef = orgRes?.items?.[0]?.ref;
    const linkedOppRef = oppRes?.items?.[0]?.ref;

    // Direct match if dispatch was staged by OutreachFollowUpProposalWorkflow (sourceId = thread.id)
    if (threadSource) {
      const tRes = await gwPost('/ontology/query', { query: { type: 'OutreachThread', where: { id: srcId } } });
      if (tRes?.items?.[0]) existingThread = tRes.items[0];
    }
    // Fallback match: open OutreachThread linked to the same Organization on the same channel
    if (!existingThread && linkedOrgRef) {
      const tRes = await gwPost('/ontology/query', {
        query: { type: 'OutreachThread', from: { object: linkedOrgRef, link: 'outreachThreads' } },
      }).catch(() => null);
      existingThread =
        (tRes?.items ?? []).find(
          t =>
            t.properties.channel === channel &&
            ['awaiting_reply', 'follow_up_due', 'follow_up_proposed', 'follow_up_sent'].includes(t.properties.replyState),
        ) ?? null;
    }

    // 2. If updating an existing OutreachThread, reuse its EXACT (channel, threadRef) and omit forceReplyState
    //    so upsertOutreachThread transitions follow_up_proposed -> follow_up_sent, increments followUpAttemptCount,
    //    and advances nextFollowUpAt cleanly WITHOUT creating a duplicate thread!
    if (existingThread) {
      const ep = existingThread.properties;
      if (['replied', 'closed', 'dormant', 'bounced'].includes(ep.replyState)) return;
      await gwPost('/ontology/actions', {
        action: 'UpsertOutreachThread',
        requestId: `eff-outreach-upd-${callbackMeta.dispatchId}-${Date.now()}`,
        input: compact({
          channel: ep.channel,
          threadRef: ep.threadRef,
          name: ep.name,
          peerLabel: ep.peerLabel || primaryRecipient.slice(0, 120),
          peerFingerprint: ep.peerFingerprint,
          subject: String(subject || ep.subject || '商务跟进').slice(0, 240),
          direction: ep.direction === 'bidirectional' ? 'bidirectional' : 'outbound',
          lastOutboundAt: nowIso,
          lastMessageSummary: summaryText || ep.lastMessageSummary,
          targetRecipientHint: primaryRecipient.slice(0, 200),
          ownerPerson: { type: 'Person', id: 'person-sonic' },
          organization: linkedOrgRef,
          opportunity: linkedOppRef,
          occurredAt: nowIso,
        }),
      });
      return;
    }

    // 3. Brand-new outbound email (not tied to an existing OutreachThread): create a clean tracked thread
    const threadRef = externalResourceId
      ? `${channel}-${String(externalResourceId).slice(0, 60)}`
      : `${channel}-${salesKey([primaryRecipient, subject]).slice(0, 24)}`;
    await gwPost('/ontology/actions', {
      action: 'UpsertOutreachThread',
      requestId: `eff-outreach-new-${callbackMeta.dispatchId}-${Date.now()}`,
      input: compact({
        channel,
        threadRef: threadRef.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 120),
        name: `${primaryRecipient} · ${channel} · ${String(subject ?? '跟进').slice(0, 120)}`,
        peerLabel: primaryRecipient.slice(0, 120),
        peerFingerprint: `peer-${salesKey([channel, primaryRecipient.toLowerCase()]).slice(0, 16)}`,
        subject: String(subject ?? '商务跟进').slice(0, 240),
        direction: 'outbound',
        lastOutboundAt: nowIso,
        lastMessageSummary: summaryText,
        targetRecipientHint: primaryRecipient.slice(0, 200),
        ownerPerson: { type: 'Person', id: 'person-sonic' },
        organization: linkedOrgRef,
        opportunity: linkedOppRef,
        occurredAt: nowIso,
      }),
    });
  } catch {
    // Non-fatal; next intake sync will also reconcile
  }
}

async function executeBoundFeishuWorkItemCompletion({ workItem, guid }, { signal }) {
  if (workItem?.type !== 'WorkItem' || typeof guid !== 'string' ||
      guid !== approvedFeishuTaskGuid(workItem.id)) return 'canceled';

  const gateway = new URL(process.env.MDN_EFFECT_CALLBACK_URL || 'http://127.0.0.1:4780');
  if (gateway.protocol !== 'http:' || gateway.hostname !== '127.0.0.1' ||
      gateway.username || gateway.password) throw new Error('飞书回写只允许核验本机 Foundry');
  const token = resolveCallbackOperatorToken(process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'));
  if (!token) throw new Error('飞书回写缺少工作项回读凭证');
  const queryUnique = async query => {
    const response = await fetch(new URL('/ontology/query', gateway), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query: { ...query, limit: 2 } }),
      redirect: 'error',
      signal,
    });
    if (!response.ok) throw new Error('飞书回写无法核验工作项或负责人');
    const { items, cursor, nextCursor } = await response.json();
    if (!Array.isArray(items)) throw new Error('工作项回读格式无效');
    return items.length === 1 && !cursor && !nextCursor ? items[0] : null;
  };
  const privatePrefix = /^\s*\[(?:私人|个人|private)\]/i;
  const isCurrentBinding = async () => {
    const row = await queryUnique({ type: 'WorkItem', where: { sourceSystem: 'feishu_task', sourceId: guid } });
    return row?.ref?.type === workItem.type && row.ref.id === workItem.id &&
      row.properties?.sourceSystem === 'feishu_task' && row.properties?.sourceId === guid &&
      row.properties?.status === 'done' && !privatePrefix.test(row.properties.name);
  };
  const runLark = async args => parseJsonBestEffort((await execFileAsync('lark-cli', args,
    { env: buildConnectorExecEnv(), timeout: 9000, signal })).stdout);
  const runFeishu = args => runLark(['task', ...args, '--as', 'user', '--format', 'json']);
  const readTask = async () => {
    const result = await runFeishu(['tasks', 'get', '--params', JSON.stringify({ task_guid: guid })]);
    const task = result?.data?.task;
    const completion = String(task?.completed_at ?? '');
    if (result?.ok !== true || task?.guid !== guid || !/^(0|[1-9][0-9]*)$/.test(completion)) {
      throw new Error('飞书未返回原任务的有效完成状态');
    }
    return task;
  };
  const readCompletion = async () => String((await readTask()).completed_at) !== '0';

  if (!await isCurrentBinding()) return 'canceled';
  if (await readCompletion()) return;
  // The allowlist grants an exact binding only. Recheck both owners and list membership
  // immediately before the write because responsibility can change while an effect waits.
  const auth = await runLark(['auth', 'status']);
  const self = auth?.identities?.user?.openId;
  if (!self || typeof self !== 'string') throw new Error('无法核验当前飞书用户');
  const owner = await queryUnique({ type: 'Person', from: { object: workItem, link: 'ownerPerson' } });
  if (owner?.ref?.type !== 'Person' || owner.ref.id !== (process.env.MDN_OWNER_PERSON_ID ?? 'person-sonic')) {
    return 'canceled';
  }
  if (guid !== approvedFeishuTaskGuid(workItem.id) || !await isCurrentBinding()) return 'canceled';
  const task = await readTask();
  if (String(task.completed_at) !== '0') return;
  const personal = process.env.MDN_PERSONAL_FEISHU_TASKLIST_GUID?.trim().toLowerCase();
  const company = [process.env.MDN_COMPANY_FEISHU_CRM_TASKLIST_GUID, process.env.MDN_COMPANY_FEISHU_OPS_TASKLIST_GUID]
    .map(value => value?.trim().toLowerCase()).filter(value => FEISHU_TASK_GUID.test(value));
  if (task.status !== 'todo' || privatePrefix.test(task.summary) || !FEISHU_TASK_GUID.test(personal) ||
      !Array.isArray(task.tasklists) || !task.tasklists.some(list => company.includes(list?.tasklist_guid)) ||
      task.tasklists.some(list => !FEISHU_TASK_GUID.test(list?.tasklist_guid) || list.tasklist_guid === personal)) {
    return 'canceled';
  }
  const members = task.members === undefined ? [] : task.members;
  if (!Array.isArray(members) || members.some(m => !m?.id || !m.role)) return 'canceled';
  const assignees = members.filter(m => m.role === 'assignee');
  if (assignees.length === 0 ? task.creator?.id !== self : assignees.length !== 1 || assignees[0].id !== self) {
    return 'canceled';
  }
  // Confirm through the original task even if the command lost its response.
  try {
    await runFeishu(['+complete', '--task-id', guid]);
  } catch (error) {
    if (signal?.aborted) throw error;
    if (await readCompletion()) return;
    throw error;
  }
  if (!await readCompletion()) throw new Error('飞书原任务未确认完成');
}

const COMPANY_CRM_TASK_HINT_RE =
  /【微信查收确认】|\[(?:是否需做简报|简报制作|跟进草稿)|Pitch\s*Deck|定制简报|商机|外联|跟进|客户|\bCRM\b/i;

export function resolveCompanyFeishuTasklistId(args = {}, { env = process.env } = {}) {
  const cleanGuid = raw => {
    const v = String(raw ?? '').trim().toLowerCase();
    return FEISHU_TASK_GUID.test(v) ? v : null;
  };
  const personalGuid = cleanGuid(env?.MDN_PERSONAL_FEISHU_TASKLIST_GUID);
  const crmGuid = cleanGuid(env?.MDN_COMPANY_FEISHU_CRM_TASKLIST_GUID);
  const opsGuid = cleanGuid(env?.MDN_COMPANY_FEISHU_OPS_TASKLIST_GUID);

  const explicit = String(args?.tasklistId ?? '').trim();
  if (explicit) {
    if (personalGuid && explicit.toLowerCase() === personalGuid) {
      throw new Error('边界拦截：MDNCompany 禁止将公司任务写入个人飞书任务清单');
    }
    return explicit;
  }

  const kind = String(args?.tasklistKind ?? '').trim().toLowerCase();
  if (kind === 'crm') return crmGuid && crmGuid !== personalGuid ? crmGuid : null;
  if (kind === 'ops') return opsGuid && opsGuid !== personalGuid ? opsGuid : null;
  if (String(args?.kind ?? '').trim() === 'external_distribution_release') {
    return opsGuid && opsGuid !== personalGuid ? opsGuid : null;
  }

  const text = `${args?.summary ?? ''} ${args?.description ?? ''}`;
  const preferred = COMPANY_CRM_TASK_HINT_RE.test(text) ? (crmGuid || opsGuid) : (opsGuid || crmGuid);
  return preferred && preferred !== personalGuid ? preferred : null;
}

export function buildMdnFeishuTaskCliArgs(operation, args = {}, { idempotencyKey = '', env = process.env } = {}) {
  if (operation === 'task_create') {
    const cliArgs = [
      'task', '+create', '--as', 'user',
      '--summary', String(args.summary ?? ''),
      '--idempotency-key', String(idempotencyKey ?? '').slice(0, 48),
    ];
    if (args.description) cliArgs.push('--description', String(args.description));
    if (args.dueAt || args.due) cliArgs.push('--due', String(args.dueAt ?? args.due));
    const assignee = String(args.assignee ?? env?.MDN_SELF_FEISHU_USER_ID ?? '').trim();
    if (assignee) cliArgs.push('--assignee', assignee);
    const tasklistId = resolveCompanyFeishuTasklistId(args, { env });
    if (tasklistId) cliArgs.push('--tasklist-id', tasklistId);
    cliArgs.push('--format', 'json');
    return cliArgs;
  }
  if (operation === 'task_complete') {
    return ['task', '+complete', '--as', 'user', '--task-id', String(args.taskId ?? ''), '--format', 'json'];
  }
  if (operation === 'task_reopen') {
    return ['task', '+reopen', '--as', 'user', '--task-id', String(args.taskId ?? ''), '--format', 'json'];
  }
  throw new Error(`Unsupported MDN Feishu task operation: ${operation}`);
}

async function executeFeishuConnectorEffect(payload, { idempotencyKey, signal }) {
  const { operation, args = {}, callback } = payload ?? {};
  const env = buildConnectorExecEnv();
  const calId = args.calendarId || 'primary';
  let cliArgs;

  switch (operation) {
    case 'calendar_create':
    case 'calendar_invite': {
      cliArgs = [
        'calendar', '+create', '--as', 'user', '--calendar-id', calId,
        '--summary', String(args.summary ?? ''),
        '--start', String(args.startAt ?? args.start ?? ''),
        '--end', String(args.endAt ?? args.end ?? ''),
      ];
      if (args.description) cliArgs.push('--description', String(args.description));
      if (operation === 'calendar_invite' && Array.isArray(args.attendeeIds) && args.attendeeIds.length > 0) {
        cliArgs.push('--attendee-ids', args.attendeeIds.join(','));
      }
      cliArgs.push('--format', 'json');
      break;
    }
    case 'calendar_update': {
      cliArgs = ['calendar', '+update', '--as', 'user', '--calendar-id', calId, '--event-id', String(args.eventId ?? '')];
      if (args.summary) cliArgs.push('--summary', String(args.summary));
      if (args.startAt && args.endAt) cliArgs.push('--start', String(args.startAt), '--end', String(args.endAt));
      if (args.description) cliArgs.push('--description', String(args.description));
      cliArgs.push('--format', 'json');
      break;
    }
    case 'calendar_delete': {
      cliArgs = [
        'calendar', '+delete', '--as', 'user', '--calendar-id', calId,
        '--event-id', String(args.eventId ?? ''), '--yes', '--format', 'json',
      ];
      break;
    }
    case 'task_create':
    case 'task_complete':
    case 'task_reopen': {
      cliArgs = buildMdnFeishuTaskCliArgs(operation, args, { idempotencyKey, env });
      break;
    }
    case 'task_update': break;
    case 'mail_draft':
    case 'mail_send': {
      cliArgs = [
        'mail', operation === 'mail_send' ? '+send' : '+draft-create', '--as', 'user',
        '--subject', String(args.subject ?? ''),
        '--body', String(args.body ?? ''),
      ];
      const resolvedTo = resolveVaultRecipients(args, callback?.homeDir);
      if (operation === 'mail_send' && resolvedTo.length === 0) {
        throw new Error('收件人邮箱未配置，请在 CRM 驾驶舱（http://127.0.0.1:4780/crm-console）补充触达邮箱后再发送');
      }
      for (const addr of resolvedTo) cliArgs.push('--to', String(addr));
      const ccList = Array.isArray(args.cc) ? args.cc : (args.cc ? [args.cc] : []);
      for (const addr of ccList) cliArgs.push('--cc', String(addr));
      if (operation === 'mail_send') cliArgs.push('--confirm-send');
      cliArgs.push('--format', 'json');
      args._resolvedTo = resolvedTo;
      break;
    }
    case 'im_send': {
      cliArgs = ['im', '+messages-send', '--as', 'user'];
      if (args.chatId) cliArgs.push('--chat-id', String(args.chatId));
      else if (args.userId) cliArgs.push('--user-id', String(args.userId));
      else throw new Error('im_send 缺少 chatId 或 userId');
      if (args.markdown) cliArgs.push('--markdown', String(args.markdown));
      else cliArgs.push('--text', String(args.text ?? ''));
      cliArgs.push('--idempotency-key', String(idempotencyKey ?? '').slice(0, 48), '--format', 'json');
      break;
    }
    case 'doc_create': {
      cliArgs = ['docs', '+create', '--as', 'user', '--title', String(args.title ?? '')];
      if (args.content) cliArgs.push('--content', String(args.content));
      if (args.parentToken) cliArgs.push('--parent-token', String(args.parentToken));
      cliArgs.push('--format', 'json');
      break;
    }
    case 'drive_create_folder': {
      cliArgs = ['drive', '+create-folder', '--as', 'user', '--name', String(args.name ?? '')];
      if (args.parentToken) cliArgs.push('--parent-token', String(args.parentToken));
      cliArgs.push('--format', 'json');
      break;
    }
    case 'drive_share': {
      cliArgs = [
        'drive', '+member-add', '--as', 'user',
        '--token', String(args.token ?? ''),
        '--member-id', String(args.memberId ?? ''),
        '--perm', String(args.perm ?? 'view'),
        '--format', 'json',
      ];
      break;
    }
    default:
      throw new Error(`FeishuConnectorEffect 不支持的操作: ${operation}`);
  }

  try {
    if (operation === 'task_update') {
      const taskId = String(args.taskId ?? '').toLowerCase();
      const summary = String(args.summary ?? '').trim();
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(taskId) ||
          !summary || summary.length > 500 || typeof args.expectedSummary !== 'string' || !args.expectedSummary.trim() ||
          Object.keys(args).some(k => !['taskId', 'summary', 'expectedSummary'].includes(k))) {
        throw new Error('飞书待办标题回写缺少精确 GUID、预期标题或新标题');
      }
      const run = async argv => parseJsonBestEffort((await execFileAsync('lark-cli', argv, {
        env, timeout: 15_000, signal, maxBuffer: 1024 * 1024,
      })).stdout);
      const read = async () => {
        const r = await run(['task', 'tasks', 'get', '--as', 'user', '--params', JSON.stringify({ task_guid: taskId }), '--format', 'json']);
        const row = r?.data?.task;
        if (r?.ok !== true || row?.guid?.toLowerCase() !== taskId || typeof row.summary !== 'string' ||
            !['0', 0].includes(row.completed_at)) throw new Error('未读回同一条开放飞书待办');
        return row;
      };
      const before = await read();
      if (before.summary !== summary) {
        if (before.summary !== args.expectedSummary) throw new Error('飞书待办已有其他更新，不覆盖');
        const write = await run(['task', '+update', '--as', 'user', '--task-id', taskId, '--summary', summary, '--format', 'json']);
        if (write?.ok !== true || (await read()).summary !== summary) throw new Error('飞书待办标题回写未通过核验');
      }
      await reportDispatchReceipt(callback, {
        status: 'dispatched', externalResourceId: taskId, dispatchReceipt: 'Feishu open-task title readback verified',
      }, signal);
      return 'completed';
    }
    const { stdout } = await execFileAsync('lark-cli', cliArgs, { env, timeout: 40_000, signal, maxBuffer: 8 * 1024 * 1024 });
    const parsed = parseJsonBestEffort(stdout);
    if (parsed && parsed.ok === false) {
      throw new Error(parsed?.error?.message || JSON.stringify(parsed.error || parsed));
    }
    const createdTaskGuid = parsed?.data?.task?.guid ?? parsed?.data?.guid ?? null;
    if (operation === 'task_create' && !createdTaskGuid) {
      throw new Error('Feishu task_create returned no task guid');
    }
    const calendarEventId = parsed?.data?.event?.event_id ?? parsed?.data?.event_id;
    if (['calendar_create', 'calendar_invite'].includes(operation) && !calendarEventId) {
      throw new Error('Feishu calendar create returned no event ID');
    }
    const resourceId =
      calendarEventId ??
      createdTaskGuid ??
      parsed?.data?.draft_id ??
      parsed?.data?.message_id ??
      parsed?.data?.document?.document_id ??
      parsed?.data?.document_id ??
      parsed?.data?.token ??
      parsed?.data?.file_token ??
      args.eventId ??
      args.taskId ??
      args.token ??
      `feishu:${operation}:${String(idempotencyKey ?? '').slice(0, 16)}`;
    await reportDispatchReceipt(callback, {
      status: 'dispatched',
      externalResourceId: String(resourceId),
      dispatchReceipt: `Feishu ${operation} succeeded (${String(resourceId)})`,
    }, signal);
    if (operation === 'mail_send') {
      await syncDispatchedOutreachThread(callback, {
        channel: 'feishu_mail',
        toList: args._resolvedTo || (Array.isArray(args.to) ? args.to : [args.to]),
        subject: args.subject,
        body: args.body,
        externalResourceId: resourceId,
      }, signal);
    }
    return 'completed';
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await reportDispatchReceipt(callback, {
      status: 'failed',
      dispatchReceipt: `Feishu ${operation} failed: ${msg.slice(0, 300)}`,
    }, signal);
    throw err;
  }
}

function buildRawRfc2822Email({ to, cc, subject, body }) {
  const toLine = Array.isArray(to) ? to.join(', ') : String(to ?? '');
  const ccLine = Array.isArray(cc) && cc.length > 0 ? cc.join(', ') : (typeof cc === 'string' && cc ? cc : '');
  const encodedSubj = `=?UTF-8?B?${Buffer.from(String(subject ?? ''), 'utf8').toString('base64')}?=`;
  const headers = [
    `To: ${toLine}`,
    ...(ccLine ? [`Cc: ${ccLine}`] : []),
    `Subject: ${encodedSubj}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
  ];
  const raw = `${headers.join('\r\n')}\r\n\r\n${String(body ?? '')}`;
  return Buffer.from(raw, 'utf8').toString('base64url');
}

async function executeGwsConnectorEffect(payload, { idempotencyKey, signal }) {
  const { operation, args = {}, callback } = payload ?? {};
  const env = buildConnectorExecEnv();
  const bridgePath =
    process.env.MDN_GWS_BRIDGE_PATH ||
    join(homedir(), '.hermes', 'skills', 'productivity', 'google-workspace', 'scripts', 'gws_bridge.py');
  let cliArgs;

  switch (operation) {
    case 'calendar_create':
    case 'calendar_invite': {
      const eventBody = {
        summary: String(args.summary ?? ''),
        description: String(args.description ?? ''),
        start: { dateTime: String(args.startAt ?? args.start ?? ''), timeZone: 'Asia/Shanghai' },
        end: { dateTime: String(args.endAt ?? args.end ?? ''), timeZone: 'Asia/Shanghai' },
        ...(args.location ? { location: String(args.location) } : {}),
        ...(operation === 'calendar_invite' && Array.isArray(args.attendees) && args.attendees.length > 0
          ? { attendees: args.attendees.map(email => (typeof email === 'string' ? { email } : email)) }
          : {}),
      };
      cliArgs = [
        bridgePath, 'calendar', 'events', 'insert',
        '--params', JSON.stringify({ calendarId: args.calendarId || 'primary' }),
        '--json', JSON.stringify(eventBody),
      ];
      break;
    }
    case 'calendar_update': {
      const patchBody = compact({
        summary: args.summary,
        description: args.description,
        location: args.location,
        ...(args.startAt ? { start: { dateTime: String(args.startAt), timeZone: 'Asia/Shanghai' } } : {}),
        ...(args.endAt ? { end: { dateTime: String(args.endAt), timeZone: 'Asia/Shanghai' } } : {}),
      });
      cliArgs = [
        bridgePath, 'calendar', 'events', 'patch',
        '--params', JSON.stringify({ calendarId: args.calendarId || 'primary', eventId: String(args.eventId ?? '') }),
        '--json', JSON.stringify(patchBody),
      ];
      break;
    }
    case 'calendar_delete': {
      cliArgs = [
        bridgePath, 'calendar', 'events', 'delete',
        '--params', JSON.stringify({ calendarId: args.calendarId || 'primary', eventId: String(args.eventId ?? '') }),
      ];
      break;
    }
    case 'mail_draft': {
      const raw = buildRawRfc2822Email(args);
      cliArgs = [
        bridgePath, 'gmail', 'users', 'drafts', 'create',
        '--params', JSON.stringify({ userId: 'me' }),
        '--json', JSON.stringify({ message: { raw } }),
      ];
      break;
    }
    case 'mail_send': {
      const resolvedTo = resolveVaultRecipients(args, callback?.homeDir);
      if (resolvedTo.length === 0) {
        throw new Error('Gmail 收件人邮箱未配置，请在 CRM 驾驶舱补充触达邮箱后再发送');
      }
      args._resolvedTo = resolvedTo;
      const raw = buildRawRfc2822Email({ ...args, to: resolvedTo });
      cliArgs = [
        bridgePath, 'gmail', 'users', 'messages', 'send',
        '--params', JSON.stringify({ userId: 'me' }),
        '--json', JSON.stringify({ raw }),
      ];
      break;
    }
    case 'drive_create_folder': {
      const meta = {
        name: String(args.name ?? ''),
        mimeType: 'application/vnd.google-apps.folder',
        ...(args.parentId ? { parents: [String(args.parentId)] } : {}),
      };
      cliArgs = [bridgePath, 'drive', 'files', 'create', '--json', JSON.stringify(meta)];
      break;
    }
    case 'drive_share': {
      cliArgs = [
        bridgePath, 'drive', 'permissions', 'create',
        '--params', JSON.stringify({ fileId: String(args.fileId ?? '') }),
        '--json', JSON.stringify({
          type: String(args.type ?? 'user'),
          role: String(args.role ?? 'reader'),
          ...(args.emailAddress ? { emailAddress: String(args.emailAddress) } : {}),
        }),
      ];
      break;
    }
    default:
      throw new Error(`GwsConnectorEffect 不支持的操作: ${operation}`);
  }

  try {
    const { stdout } = await execFileAsync('python3', cliArgs, { env, timeout: 40_000, signal, maxBuffer: 8 * 1024 * 1024 });
    const parsed = parseJsonBestEffort(stdout);
    const resourceId =
      parsed?.id ??
      parsed?.message?.id ??
      parsed?.eventId ??
      args.eventId ??
      args.fileId ??
      `gws:${operation}:${String(idempotencyKey ?? '').slice(0, 16)}`;
    await reportDispatchReceipt(callback, {
      status: 'dispatched',
      externalResourceId: String(resourceId),
      dispatchReceipt: `GWS ${operation} succeeded (${String(resourceId)})`,
    }, signal);
    if (operation === 'mail_send') {
      await syncDispatchedOutreachThread(callback, {
        channel: 'gmail',
        toList: args._resolvedTo || (Array.isArray(args.to) ? args.to : [args.to]),
        subject: args.subject,
        body: args.body,
        externalResourceId: resourceId,
      }, signal);
    }
    return 'completed';
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await reportDispatchReceipt(callback, {
      status: 'failed',
      dispatchReceipt: `GWS ${operation} failed: ${msg.slice(0, 300)}`,
    }, signal);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// P1: OutreachThread Tracking, Silence Scanning & Cognitive Follow-Up Scenarios
// ---------------------------------------------------------------------------

function resolveForgeSalesDir() {
  if (process.env.FORGE_SALES_DIR) return resolve(process.env.FORGE_SALES_DIR);
  if (process.env.MDN_FORGE_SALES_DIR) return resolve(process.env.MDN_FORGE_SALES_DIR);
  if (typeof import.meta.url === 'string' && import.meta.url.startsWith('file:')) {
    const relativeSalesDir = resolve(dirname(fileURLToPath(import.meta.url)), '../sales');
    if (existsSync(relativeSalesDir)) return relativeSalesDir;
  }
  return join(homedir(), 'Documents', 'Forge', 'sales');
}

const FORGE_SALES_DIR = resolveForgeSalesDir();
const GENERATED_DECKS_DIR = join(process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company'), 'generated-decks');

function addDaysIso(baseIso, days) {
  const baseMs = Number.isFinite(Date.parse(baseIso)) ? Date.parse(baseIso) : Date.now();
  return new Date(baseMs + days * 86400_000).toISOString();
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const PERSONAL_EMAIL_RE = /@(?:qq|163|126|foxmail|gmail|icloud|outlook|hotmail|sina|sohu|yeah)\.com\b/i;
const PROPOSAL_OUTREACH_RE = /(?:提案|方案|报价|公司介绍|简介|pitch\s*deck|proposal|quotation|quote|deck|\.pdf\b|附件)/i;

function detectOutboundLanguage({ subject, lastMessageSummary, peerLabel }) {
  // Strip our own internal Chinese metadata prefixes before inspecting counterpart language
  const cleaned = `${subject ?? ''} ${lastMessageSummary ?? ''}`
    .replace(/\[(?:主题|时间|发件|收件|邮件已脱敏|链接已脱敏|邮箱已脱敏)\]/g, ' ')
    .replace(/商机跟进提醒[：:]/g, ' ')
    .trim();
  const cjkCount = (cleaned.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latinWords = (cleaned.match(/\b[A-Za-z]{2,}\b/g) ?? []).length;
  const latinChars = (cleaned.match(/[A-Za-z]/g) ?? []).length;
  const peerAsciiOnly = Boolean(peerLabel && /^[A-Za-z0-9\s.,'&_-]+$/.test(String(peerLabel).trim()));
  if (latinWords >= 4 && cjkCount === 0) return 'en';
  if (latinWords >= 6 && latinChars > cjkCount * 4) return 'en';
  if (peerAsciiOnly && latinWords >= 3 && cjkCount <= 3) return 'en';
  return 'zh';
}

function detectOutreachProfile({ channel, subject, lastMessageSummary, targetRecipientHint, contacts = [] }) {
  const isEmail = channel === 'feishu_mail' || channel === 'gmail';
  const textBlob = `${subject ?? ''} ${lastMessageSummary ?? ''}`;
  const isProposalContent = PROPOSAL_OUTREACH_RE.test(textBlob);
  const contactRefs = contacts.map(c => String(c?.properties?.channelRef ?? c?.channelRef ?? '')).join(' ');
  const recipientBlob = `${targetRecipientHint ?? ''} ${contactRefs}`;
  const isPersonalEmail = PERSONAL_EMAIL_RE.test(recipientBlob) || /personal-email=/i.test(contactRefs);
  const hasWechatChannel = contacts.some(c => /\bwechat\b|wxid_/i.test(String(c?.properties?.channelRef ?? c?.channelRef ?? '')));
  const primaryContact = contacts[0] ?? null;
  return {
    isEmail,
    isProposalContent,
    isPersonalEmail,
    isProposalOrPersonalEmail: isEmail && (isProposalContent || isPersonalEmail),
    hasWechatChannel,
    primaryContactName: primaryContact?.properties?.name ?? primaryContact?.name ?? null,
    primaryContactChannelRef: primaryContact?.properties?.channelRef ?? primaryContact?.channelRef ?? null,
  };
}

async function reconcileOutreachThreadInGraph(graph, {
  channel,
  threadRef,
  name,
  peerLabel,
  peerFingerprint,
  subject,
  direction,
  lastOutboundAt,
  lastInboundAt,
  lastMessageSummary,
  targetRecipientHint,
  ownerPerson,
  organization,
  opportunity,
  latestIntake,
  forceReplyState,
  dataScope,
  sourceSystem,
  sourceId,
  occurredAt,
}, context = null, sourceAction = 'UpsertOutreachThread') {
  const threadId = 'outreach-' + salesKey([channel, threadRef]).slice(0, 20);
  const threadObjRef = ref('OutreachThread', threadId);
  const nowIso = occurredAt || new Date().toISOString();

  await graph.read(ownerPerson);
  if (organization) await graph.read(organization);
  if (opportunity) await graph.read(opportunity);
  if (latestIntake) await graph.read(latestIntake);

  const [prior] = await graph.queryAll({ type: 'OutreachThread', where: { id: threadId } });

  // 同一快照中的收发时间可能各自滞后。等值时保留原表示，避免时区差异被当成新消息。
  const later = (previous, observed) =>
    !previous || (observed && Date.parse(observed) > Date.parse(previous)) ? observed : previous;
  const priorOutbound = prior?.properties.lastOutboundAt;
  const priorInbound = prior?.properties.lastInboundAt;
  const observedOutbound = lastOutboundAt || (direction === 'outbound' ? nowIso : undefined);
  const observedInbound = lastInboundAt || (direction === 'inbound' ? nowIso : undefined);
  const effOutbound = later(priorOutbound, observedOutbound);
  const effInbound = later(priorInbound, observedInbound);
  const outMs = effOutbound ? Date.parse(effOutbound) : 0;
  const inMs = effInbound ? Date.parse(effInbound) : 0;
  const newActivity = !prior || (inMs >= outMs ? effInbound !== priorInbound : effOutbound !== priorOutbound);
  const sameInbound = inMs >= outMs && Date.parse(observedInbound) === inMs;
  const sameActivity = sameInbound || (outMs > inMs && Date.parse(observedOutbound) === outMs);

  // 单边补录会保留另一端的关联，写入和结算前校验最终归属。
  let scopeOpportunity = opportunity;
  if ((newActivity || sameActivity) && (organization || opportunity)) {
    let scopeOrganization = organization;
    if (prior && !organization) scopeOrganization = (await graph.follow(threadObjRef, 'organization'))[0]?.ref;
    if (prior && !opportunity) scopeOpportunity = (await graph.follow(threadObjRef, 'opportunity'))[0]?.ref;
    if (scopeOrganization && scopeOpportunity) {
      const [company] = await graph.follow(scopeOpportunity, 'organization');
      if (company && company.ref.id !== scopeOrganization.id) {
        if (!prior) throw new Error('外联线程的公司与商机归属冲突');
        return threadObjRef;
      }
    }
  }
  const replyScope = scopeOpportunity || organization;

  let replyState = forceReplyState;
  let cadenceStage = prior?.properties.cadenceStage ?? 'initial';
  let nextFollowUpAt = prior?.properties.nextFollowUpAt;
  let attempts = Number(prior?.properties.followUpAttemptCount ?? 0);

  // Guard terminal closed state: never silently reopen a closed OutreachThread on replay/upsert.
  if (prior?.properties?.replyState === 'closed') {
    replyState = 'closed';
    cadenceStage = 'completed';
    nextFollowUpAt = undefined;
  } else if (!replyState && !newActivity && ['dormant', 'bounced'].includes(prior.properties.replyState)) {
    replyState = prior.properties.replyState;
  } else if (!replyState) {
    if (inMs > 0 && inMs >= outMs) {
      replyState = 'replied';
      cadenceStage = 'completed';
      nextFollowUpAt = undefined;
    } else if (outMs > 0) {
      if (prior && ['follow_up_due', 'follow_up_proposed'].includes(prior.properties.replyState) && priorOutbound === effOutbound) {
        replyState = prior.properties.replyState;
      } else if (prior?.properties.replyState === 'follow_up_proposed') {
        replyState = 'follow_up_sent';
        attempts += 1;
      } else {
        replyState = attempts > 0 ? 'follow_up_sent' : 'awaiting_reply';
      }
      const contactPool = [];
      if (opportunity) {
        const [pc] = await graph.follow(opportunity, 'primaryContact').catch(() => []);
        if (pc) contactPool.push(pc);
      }
      if (organization) {
        const people = await graph.follow(organization, 'people').catch(() => []);
        for (const p of people) {
          if (!contactPool.some(x => x.ref.id === p.ref.id)) contactPool.push(p);
        }
      }
      const profile = detectOutreachProfile({
        channel,
        subject,
        lastMessageSummary: lastMessageSummary ?? prior?.properties.lastMessageSummary,
        targetRecipientHint: targetRecipientHint ?? prior?.properties.targetRecipientHint,
        contacts: contactPool,
      });
      const waitDays = cadenceStage === 'd1_receipt_check'
        ? 2
        : cadenceStage === 'd3_nudge'
          ? 5
          : cadenceStage === 'd7_value_add'
            ? 7
            : (attempts === 0 && cadenceStage === 'initial' && profile.isProposalOrPersonalEmail ? 1 : 3);
      if (!nextFollowUpAt || (prior && prior.properties.lastOutboundAt !== effOutbound)) {
        nextFollowUpAt = addDaysIso(effOutbound, waitDays);
      }
    } else {
      replyState = 'replied';
      cadenceStage = 'completed';
    }
  }

  if (replyState === 'replied') {
    cadenceStage = 'completed';
    nextFollowUpAt = undefined;
  } else if (
    ['awaiting_reply', 'follow_up_due', 'follow_up_sent'].includes(replyState) &&
    ['completed', 'dormant'].includes(cadenceStage)
  ) {
    // Reopening a previously replied/dormant thread with new outbound traffic resets cadenceStage
    cadenceStage = 'initial';
  }

  const effDirection = effOutbound && effInbound ? 'bidirectional' : direction;
  const safeName = (name || `${peerLabel} · ${channel} · ${subject}`).slice(0, 500);

  const reconcileCrossChannelReplies = async (scopeAdded = false) => {
    if (inMs <= 0 || (effInbound === priorInbound && !scopeAdded) || !replyScope) return;
    const scopeThreads = await graph.follow(replyScope, 'outreachThreads').catch(() => []);
    for (const other of scopeThreads) {
      if (other.ref.id === threadId) continue;
      const op = other.properties;
      if (!['awaiting_reply', 'follow_up_due', 'follow_up_sent'].includes(op.replyState)) continue;
      const otherOutMs = op.lastOutboundAt ? Date.parse(op.lastOutboundAt) : 0;
      if (otherOutMs > 0 && inMs < otherOutMs) continue;
      const notePrefix = `[跨渠道已回复:${channel}] `;
      const prevSummary = String(op.lastMessageSummary ?? '');
      const mergedSummary = (
        prevSummary.startsWith(notePrefix)
          ? prevSummary
          : `${notePrefix}${lastMessageSummary ? String(lastMessageSummary).slice(0, 400) : '对方已在其他渠道回复'} | 原记录：${prevSummary}`
      ).slice(0, 2000);
      await graph.edit(other.ref, other.revision, withUpdatedAt({
        replyState: 'replied',
        cadenceStage: 'completed',
        direction: 'bidirectional',
        lastInboundAt: effInbound,
        lastMessageSummary: mergedSummary,
        occurredAt: nowIso,
      }));
    }
  };

  const maybeEmitOutreachMlOutcome = async (prevState, nextState) => {
    if (!context || (nextState !== 'replied' && nextState !== 'closed') || nextState === prevState) return;
    const oppRef = scopeOpportunity || (await graph.follow(threadObjRef, 'opportunity').catch(() => []))[0]?.ref;
    if (!oppRef) return;
    const oppRow = await graph.read(oppRef).catch(() => null);
    const invocationId = oppRow?.properties?.lastMlComputeInvocationId;
    if (!invocationId) return;
    enqueueMlComputeOutcomeEffect(context, {
      invocationId,
      actualValue: nextState === 'replied' ? 1 : 0,
      outcomeLabel: nextState === 'replied' ? 'outreach_replied' : 'outreach_closed',
      priorProbability: oppRow.properties.mlEngagementProb,
      linkedObjectType: 'Opportunity',
      linkedObjectId: oppRef.id,
      observedAt: nowIso,
      metadata: {
        sourceAction,
        outreachThreadId: threadId,
        previousReplyState: prevState ?? null,
        nextReplyState: nextState,
        priorPriorityScore: oppRow.properties.mlPriorityScore ?? null,
      },
    });
  };

  if (!prior) {
    await graph.create(threadObjRef, withCreateTimestamps(compact({
      id: threadId,
      name: safeName,
      channel,
      threadRef: String(threadRef).slice(0, 200),
      peerLabel: String(peerLabel).slice(0, 200),
      peerFingerprint: String(peerFingerprint).slice(0, 120),
      subject: String(subject).slice(0, 500),
      direction: effDirection,
      replyState,
      cadenceStage,
      lastOutboundAt: effOutbound,
      lastInboundAt: effInbound,
      followUpAttemptCount: attempts,
      nextFollowUpAt,
      lastMessageSummary: lastMessageSummary ? String(lastMessageSummary).slice(0, 2000) : undefined,
      targetRecipientHint: targetRecipientHint ? String(targetRecipientHint).slice(0, 500) : undefined,
      dataScope: dataScope ?? 'company_internal',
      sourceSystem: sourceSystem ?? channel,
      sourceId: sourceId ?? threadRef,
      occurredAt: nowIso,
      confirmationState: 'confirmed',
    })));
    await linkBatch(graph, [
      { type: 'OutreachThreadOwner', from: threadObjRef, to: ownerPerson },
      organization && { type: 'OutreachThreadOrganization', from: threadObjRef, to: organization },
      opportunity && { type: 'OutreachThreadOpportunity', from: threadObjRef, to: opportunity },
      latestIntake && { type: 'OutreachThreadLatestIntake', from: threadObjRef, to: latestIntake },
    ]);
    await reconcileCrossChannelReplies();
    await maybeEmitOutreachMlOutcome(null, replyState);
    return threadObjRef;
  }

  const prevReplyState = prior.properties?.replyState ?? null;
  await graph.edit(threadObjRef, prior.revision, withUpdatedAt({
    ...(newActivity && {
      name: safeName,
      peerLabel: String(peerLabel).slice(0, 200),
      subject: String(subject).slice(0, 500),
      lastMessageSummary: lastMessageSummary ? String(lastMessageSummary).slice(0, 2000) : undefined,
      targetRecipientHint: targetRecipientHint ? String(targetRecipientHint).slice(0, 500) : undefined,
      occurredAt: later(prior.properties.occurredAt, nowIso),
    }),
    direction: effDirection,
    replyState,
    cadenceStage,
    ...(effOutbound ? { lastOutboundAt: effOutbound } : {}),
    ...(effInbound ? { lastInboundAt: effInbound } : {}),
    followUpAttemptCount: attempts,
    ...(nextFollowUpAt ? { nextFollowUpAt } : {}),
  }));
  // 同一条最新消息可补齐迟到的关联，旧快照和相同时间的其他线索不能改写已有归属。
  const links = [
    [organization, 'OutreachThreadOrganization', 'organization'],
    [opportunity, 'OutreachThreadOpportunity', 'opportunity'],
    [latestIntake, 'OutreachThreadLatestIntake', 'latestIntake'],
  ];
  if (newActivity) {
    for (const [target, type, end] of links) await replaceSingleLink(graph, type, end, threadObjRef, target);
    await reconcileCrossChannelReplies();
  } else if (sameActivity) {
    // 同一时间可能有多条消息。先核对整组归属，避免把不同消息的关联拼到同一线程。
    const missing = [];
    for (const [target, type, end] of links) {
      if (!target) continue;
      const existing = await graph.follow(threadObjRef, end);
      if (existing.some(({ ref }) => ref.type !== target.type || ref.id !== target.id)) {
        missing.length = 0;
        break;
      }
      if (!existing.length) missing.push({ type, from: threadObjRef, to: target });
    }
    if (missing.length) await linkBatch(graph, missing);
    if (sameInbound && missing.some(({ to }) => to === replyScope)) {
      await reconcileCrossChannelReplies(true);
    }
  }
  await maybeEmitOutreachMlOutcome(prevReplyState, replyState);
  return threadObjRef;
}

function upsertOutreachThread(params, context) {
  const threadId = 'outreach-' + salesKey([params.channel, params.threadRef]).slice(0, 20);
  const threadObjRef = ref('OutreachThread', threadId);
  return context.edit(threadObjRef, async graph => {
    await reconcileOutreachThreadInGraph(graph, params, context, 'UpsertOutreachThread');
  });
}

function checkOutreachSilence({ thread, asOfIso }, context) {
  const nowMs = asOfIso && Number.isFinite(Date.parse(asOfIso)) ? Date.parse(asOfIso) : Date.now();
  return context.edit(thread, async graph => {
    const row = await graph.read(thread);
    const p = row.properties;
    if (!['awaiting_reply', 'follow_up_sent'].includes(p.replyState)) {
      return;
    }
    if (!p.nextFollowUpAt || Date.parse(p.nextFollowUpAt) > nowMs) {
      return;
    }
    await graph.edit(thread, row.revision, withUpdatedAt({
      replyState: 'follow_up_due',
    }));
  });
}

function scanDueOutreachAndOpportunities({
  ownerPerson,
  asOfIso,
  maxThreadsPerRun = 10,
  includeOverdueOpportunities = true,
}, context) {
  const nowIso = asOfIso && Number.isFinite(Date.parse(asOfIso)) ? asOfIso : new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const limit = Math.max(1, Math.min(50, Number(maxThreadsPerRun) || 10));

  return context.edit(ownerPerson, async graph => {
    await graph.read(ownerPerson);
    const allThreads = await graph.queryAll({ type: 'OutreachThread' });
    let activated = 0;

    // 1. Mark due OutreachThreads as follow_up_due (wakes DueOutreachFollowUpRule -> OutreachFollowUpProposalWorkflow)
    const dueThreads = allThreads
      .filter(t =>
        ['awaiting_reply', 'follow_up_sent'].includes(t.properties.replyState) &&
        t.properties.nextFollowUpAt &&
        Date.parse(t.properties.nextFollowUpAt) <= nowMs,
      )
      .sort((a, b) => Date.parse(a.properties.nextFollowUpAt) - Date.parse(b.properties.nextFollowUpAt));

    for (const t of dueThreads) {
      if (activated >= limit) break;
      await graph.edit(t.ref, t.revision, withUpdatedAt({
        replyState: 'follow_up_due',
      }));
      activated += 1;
    }

    // 2. Also scan overdue active Opportunities (nextActionDue <= now) without an open OutreachThread
    if (includeOverdueOpportunities && activated < limit) {
      const existingByOppId = new Set();
      for (const t of allThreads) {
        if (['awaiting_reply', 'follow_up_due', 'follow_up_proposed', 'follow_up_sent'].includes(t.properties.replyState)) {
          const [opp] = await graph.follow(t.ref, 'opportunity');
          if (opp) existingByOppId.add(opp.ref.id);
        }
      }

      const allOpps = await graph.queryAll({ type: 'Opportunity' });
      const overdueOpps = allOpps
        .filter(o => {
          const p = o.properties;
          if (!OPPORTUNITY_ACTIVE_STAGES.includes(p.stage)) return false;
          if (!p.nextActionDue) return false;
          const dueMs = Date.parse(p.nextActionDue);
          return Number.isFinite(dueMs) && dueMs <= nowMs && !existingByOppId.has(o.ref.id);
        })
        .sort((a, b) => Date.parse(a.properties.nextActionDue) - Date.parse(b.properties.nextActionDue));

      for (const opp of overdueOpps) {
        if (activated >= limit) break;
        const [org] = await graph.follow(opp.ref, 'organization');
        const threadRef = `opp-overdue:${opp.ref.id}`;
        const threadId = 'outreach-' + salesKey(['feishu_mail', threadRef]).slice(0, 20);
        const threadObjRef = ref('OutreachThread', threadId);
        const [prior] = await graph.queryAll({ type: 'OutreachThread', where: { id: threadId } });
        if (prior) {
          if (['awaiting_reply', 'follow_up_sent'].includes(prior.properties.replyState)) {
            await graph.edit(prior.ref, prior.revision, withUpdatedAt({ replyState: 'follow_up_due' }));
            activated += 1;
          }
          continue;
        }
        const peerLabel = (org?.properties.name || opp.properties.name).slice(0, 200);
        await graph.create(threadObjRef, withCreateTimestamps({
          id: threadId,
          name: `[商机逾期跟进] ${opp.properties.name}`.slice(0, 500),
          channel: 'feishu_mail',
          threadRef,
          peerLabel,
          peerFingerprint: 'peer-' + salesKey(['opp', opp.ref.id]).slice(0, 16),
          subject: `商机跟进提醒：${opp.properties.name}`.slice(0, 500),
          direction: 'outbound',
          replyState: 'follow_up_due',
          cadenceStage: 'd3_nudge',
          lastOutboundAt: opp.properties.updatedAt || opp.properties.recordedAt || nowIso,
          followUpAttemptCount: 0,
          nextFollowUpAt: opp.properties.nextActionDue.length === 10 ? `${opp.properties.nextActionDue}T09:00:00.000Z` : nowIso,
          lastMessageSummary: `商机阶段 ${opp.properties.stage}，原定下一步（${opp.properties.nextActionDue}）：${opp.properties.nextAction || '待确认客户反馈并推进方案'}`,
          dataScope: 'company_internal',
          sourceSystem: 'foundry_outreach_scanner',
          sourceId: opp.ref.id,
          occurredAt: nowIso,
          confirmationState: 'provisional',
        }));
        await linkBatch(graph, [
          { type: 'OutreachThreadOwner', from: threadObjRef, to: ownerPerson },
          org && { type: 'OutreachThreadOrganization', from: threadObjRef, to: org.ref },
          { type: 'OutreachThreadOpportunity', from: threadObjRef, to: opp.ref },
        ]);
        activated += 1;
      }
    }
  });
}

function dispatchHistoryTime({ updatedAt, recordedAt }) {
  for (const stamp of [updatedAt, recordedAt]) {
    const time = Date.parse(stamp);
    if (Number.isFinite(time)) return time;
  }
  return -Infinity;
}

async function getOutreachFollowUpContext({ thread }, { objects }) {
  const row = await objects.read(thread);
  const [[org], [opp], [latestIntake], dispatches, salesAssets] = await allOrSerial([
    () => objects.follow(thread, 'organization'),
    () => objects.queryAll({
      type: 'Opportunity',
      from: { object: thread, link: 'opportunity' },
      select: ['id', 'name', 'stage', 'nextAction', 'nextActionDue'],
    }),
    () => objects.follow(thread, 'latestIntake'),
    () => objects.queryAll({
      type: 'ExternalDispatch',
      from: { object: thread, link: 'externalDispatches' },
      select: ['id', 'name', 'status', 'operation', 'targetSummary', 'recordedAt', 'updatedAt', 'confirmationState'],
    }),
    () => objects.queryAll({ type: 'Asset' }),
  ]);

  let recentIntakes = [];
  const contactPool = [];
  let effectiveOrg = org;
  if (!effectiveOrg && opp) {
    // 此处的单条组织关联是可选信息，失败不取消其他必需读取。
    const oppOrgs = await batchFollow(objects, [opp], 'organization', false, followGroup()).catch(() => new Map());
    effectiveOrg = oppOrgs.get(opp.ref.id)?.[0] ?? null;
  }
  if (effectiveOrg) {
    const [orgIntakes, orgPeople] = await allOrSerial([
      () => objects.follow(effectiveOrg.ref, 'communicationIntakes').catch(() => []),
      () => objects.queryAll({
        type: 'Person',
        from: { object: effectiveOrg.ref, link: 'people' },
        select: ['id', 'name', 'roleTitle', 'contactValidity'],
      }).catch(() => []),
    ]);
    for (const p of orgPeople) {
      if (!contactPool.some(x => x.ref.id === p.ref.id)) contactPool.push(p);
    }
    recentIntakes = orgIntakes
      .sort((a, b) => Date.parse(b.properties.occurredAt || 0) - Date.parse(a.properties.occurredAt || 0))
      .slice(0, 5)
      .map(i => ({
        id: i.ref.id,
        channel: i.properties.channel,
        occurredAt: i.properties.occurredAt,
        direction: i.properties.direction ?? null,
        topicSummary: i.properties.topicSummary,
        triageState: i.properties.triageState,
      }));
  }

  const profile = detectOutreachProfile({
    channel: row.properties.channel,
    subject: row.properties.subject,
    lastMessageSummary: row.properties.lastMessageSummary,
    targetRecipientHint: row.properties.targetRecipientHint,
    contacts: contactPool,
  });

  const collateralAssets = salesAssets
    .filter(a => ['sales_collateral', 'pitch_deck_template', 'methodology', 'website'].includes(a.properties.assetKind))
    .map(a => ({
      id: a.ref.id,
      name: a.properties.name,
      assetKind: a.properties.assetKind,
      canonicalRef: a.properties.canonicalRef ?? null,
      description: a.properties.description ?? null,
    }));

  const nowMs = Date.now();
  const lastOutMs = row.properties.lastOutboundAt ? Date.parse(row.properties.lastOutboundAt) : nowMs;
  const silentDays = Math.max(0, Math.round((nowMs - lastOutMs) / 86400_000));

  const recommendedChannel =
    profile.isProposalOrPersonalEmail && profile.hasWechatChannel && silentDays <= 2
      ? 'wechat_manual_task'
      : row.properties.channel;

  const preferredReplyLanguage = detectOutboundLanguage({
    subject: row.properties.subject,
    lastMessageSummary: row.properties.lastMessageSummary,
    peerLabel: row.properties.peerLabel,
  });

  return {
    thread: {
      id: row.ref.id,
      ref: row.ref,
      ...row.properties,
      silentDays,
      preferredReplyLanguage,
    },
    languageRule: {
      preferredReplyLanguage,
      instruction: preferredReplyLanguage === 'en'
        ? 'CRITICAL: This thread is in English. You MUST write draftSubject and draftBody 100% in natural, idiomatic English (ZERO Chinese characters allowed in draftSubject or draftBody). Keep followUpStrategySummary in Chinese for internal review.'
        : '对方使用中文沟通，请使用自然克制的中文撰写 draftSubject、draftBody 与 followUpStrategySummary。',
    },
    organization: org ? { id: org.ref.id, ref: org.ref, name: org.properties.name, orgRole: org.properties.orgRole, industry: org.properties.industry ?? null, customerStatus: org.properties.customerStatus ?? null, notes: org.properties.notes ?? null } : null,
    opportunity: opp ? { id: opp.ref.id, ref: opp.ref, name: opp.properties.name, stage: opp.properties.stage, amount: null, nextAction: opp.properties.nextAction ?? null, nextActionDue: opp.properties.nextActionDue ?? null } : null,
    contacts: contactPool.map(c => ({
      id: c.ref.id,
      name: c.properties.name,
      roleTitle: c.properties.roleTitle ?? null,
      channelRef: null,
      contactValidity: c.properties.contactValidity ?? null,
    })),
    crossChannelHint: {
      isProposalOrPersonalEmail: profile.isProposalOrPersonalEmail,
      isProposalContent: profile.isProposalContent,
      isPersonalEmail: profile.isPersonalEmail,
      hasWechatChannel: profile.hasWechatChannel,
      primaryContactName: profile.primaryContactName,
      primaryContactChannelRef: profile.primaryContactChannelRef,
      recommendedChannel,
      recommendation: recommendedChannel === 'wechat_manual_task'
        ? '该外联为发往外部个人邮箱或提案/方案类邮件且联系人具备微信渠道，建议 D+1 通过微信轻触达确认是否收到邮件及有无进垃圾箱，以 feishu_task（task_create）暂存微信查收提醒任务与口语化文案。'
        : '按当前外联渠道与沉默周期执行常规 D+3/D+7/D+14 跟进。',
    },
    latestIntake: latestIntake ? { id: latestIntake.ref.id, channel: latestIntake.properties.channel, topicSummary: latestIntake.properties.topicSummary, occurredAt: latestIntake.properties.occurredAt } : null,
    recentIntakes,
    // 派发完成只代表对应操作已执行，不能据此判断客户是否收到或回复。
    priorDispatches: dispatches.map(({ ref, properties: p }) => {
      let dispatchOutcome = null;
      if (p.status === 'dispatched') {
        if (p.operation === 'task_create') dispatchOutcome = 'task_created';
        if (['mail_send', 'im_send'].includes(p.operation)) dispatchOutcome = 'message_dispatched';
      }
      return {
        id: ref.id, name: p.name, status: p.status, operation: p.operation, targetSummary: p.targetSummary,
        recordedAt: p.recordedAt ?? null, updatedAt: p.updatedAt ?? null,
        confirmationState: p.confirmationState ?? null, dispatchOutcome,
      };
    }).sort((a, b) => dispatchHistoryTime(b) - dispatchHistoryTime(a) || a.id.localeCompare(b.id)),
    salesCollateralAssets: collateralAssets,
  };
}

// 首封邮件回执创建的线程沿用原派发中唯一的可见收件人。地址只进待审草稿，不复制到线程或模型上下文。
async function originalMailRecipient(graph, thread, sourceId, connector) {
  const [source] = await graph.queryAll({
    type: 'ExternalDispatch', from: { object: thread, link: 'externalDispatches' }, where: { id: sourceId },
    select: ['id', 'connector', 'operation', 'status', 'payloadJson'],
  });
  // 采集线程的 sourceId 也可能是普通消息 ID。没有对应派发关系时保持原提案流程。
  if (!source) return;
  const p = source.properties;
  if (source.ref.id === sourceId && p.connector === connector && p.operation === 'mail_send' && p.status === 'dispatched') {
    let payload;
    try { payload = JSON.parse(p.payloadJson); } catch {}
    const to = typeof payload?.to === 'string' ? [payload.to] : payload?.to;
    if (Array.isArray(to) && to.length === 1 && typeof to[0] === 'string' && !payload.cc?.length && !payload.bcc?.length) {
      const address = to[0].trim();
      if (address.length <= 254 && !RECIPIENT_PLACEHOLDER_RE.test(address) &&
          /^[a-z0-9_%+-]+(?:\.[a-z0-9_%+-]+)*@[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)+$/i.test(address)) {
        return address;
      }
    }
  }
  throw new Error('无法核实原派发的唯一邮件收件人，请明确指定跟进收件人');
}

function proposeOutreachFollowUp({
  thread,
  strategyAction,
  cadenceStage,
  followUpStrategySummary,
  nextFollowUpDays,
  dispatchConnector,
  dispatchOperation,
  draftSubject,
  draftBody,
  draftTargetSummary,
  recipientAddressOrChatId,
  updatedOpportunityNextAction,
}, context) {
  return context.edit(thread, async graph => {
    const row = await graph.read(thread);
    const p = row.properties;
    if (!['follow_up_due', 'awaiting_reply', 'follow_up_sent'].includes(p.replyState)) {
      throw new Error(`外联线程当前状态为 ${p.replyState}，不可生成沉默跟进提案`);
    }
    const cleanSummary = String(followUpStrategySummary ?? '').trim();
    if (cleanSummary.length < 12) {
      throw new Error('跟进策略摘要过短（至少 12 个字符）');
    }
    if (hasSensitivePiiLeak(cleanSummary)) {
      throw new Error('跟进策略摘要包含未脱敏敏感信息，已拒绝写入');
    }

    const [ownerPerson] = await graph.queryAll({
      type: 'Person',
      from: { object: thread, link: 'ownerPerson' },
      select: ['id', 'name'],
    });
    const [org] = await graph.follow(thread, 'organization');
    const [opp] = await graph.queryAll({
      type: 'Opportunity',
      from: { object: thread, link: 'opportunity' },
      select: ['id', 'stage', 'nextAction', 'nextActionDue'],
    });
    if (!ownerPerson) throw new Error('外联线程缺少责任人 ownerPerson');

    const nowIso = new Date().toISOString();
    const isDormant = strategyAction === 'mark_dormant' || cadenceStage === 'dormant';
    const nextDays = nextFollowUpDays ?? (cadenceStage === 'd1_receipt_check' ? 2 : cadenceStage === 'd3_nudge' ? 5 : cadenceStage === 'd7_value_add' ? 7 : 14);
    const nextFollowUpAt = isDormant ? null : addDaysIso(nowIso, nextDays);

    const connector = dispatchConnector || (p.channel === 'gmail' ? 'gws_gmail' : p.channel === 'feishu_im' ? 'feishu_im' : 'feishu_mail');
    const operation = dispatchOperation || (connector === 'feishu_task' ? 'task_create' : connector === 'feishu_im' ? 'im_send' : 'mail_send');
    let targetHint = recipientAddressOrChatId || p.targetRecipientHint;
    if (!isDormant && !targetHint && ['mail_send', 'mail_draft'].includes(operation) &&
        p.sourceSystem === connector && p.sourceId) {
      targetHint = await originalMailRecipient(graph, thread, p.sourceId, connector);
    }
    targetHint ||= p.peerLabel;

    await graph.edit(thread, row.revision, withUpdatedAt({
      replyState: isDormant ? 'dormant' : 'follow_up_proposed',
      cadenceStage: isDormant ? 'dormant' : cadenceStage,
      followUpStrategySummary: cleanSummary,
      ...(nextFollowUpAt ? { nextFollowUpAt } : {}),
    }));

    if (!isDormant) {
      if (!draftSubject || !draftBody) {
        throw new Error('非休眠跟进提案必须提供 draftSubject 与 draftBody');
      }
      const preferredLang = detectOutboundLanguage({
        subject: p.subject,
        lastMessageSummary: p.lastMessageSummary,
        peerLabel: p.peerLabel,
      });
      if (preferredLang === 'en' && operation !== 'task_create') {
        if (/[\u4e00-\u9fff]/.test(`${draftSubject} ${draftBody}`)) {
          throw new Error('该外联线程对方使用英文（preferredReplyLanguage=en），draftSubject 与 draftBody 必须 100% 使用地道自然英文撰写，禁止出现任何中文字符（包括括号备注）；仅内部策略摘要 followUpStrategySummary 用中文。请改写为纯英文后重新调用 ProposeOutreachFollowUp。');
        }
      }
      if (operation !== 'task_create' && /\b(?:short\s+call|quick\s+call|jump\s+on\s+a\s+call|hop\s+on\s+a\s+call|phone\s+call)\b|约个?电话|打个?电话|语音通话/i.test(String(draftBody))) {
        throw new Error('根据负责人沟通偏好，跟进邮件默认保持纯邮件异步沟通，禁止主动提议打电话/short call/quick call/jump on a call。请改为引导对方直接回复邮件交流后重新调用 ProposeOutreachFollowUp。');
      }
      const crmTasklistId = resolveCompanyFeishuTasklistId({ tasklistKind: 'crm' });
      const payloadObj = operation === 'task_create'
        ? {
            summary: String(draftSubject),
            description: String(draftBody),
            tasklistKind: 'crm',
            ...(crmTasklistId ? { tasklistId: crmTasklistId } : {}),
          }
        : operation === 'im_send'
          ? { chatId: targetHint, text: String(draftBody) }
          : { to: [targetHint], subject: String(draftSubject), body: String(draftBody) };

      const attemptNum = Number(p.followUpAttemptCount ?? 0) + 1;
      const dedupeKey = `fu-${salesKey([row.ref.id, cadenceStage, attemptNum]).slice(0, 24)}`;
      const dispatchId = makeExternalDispatchId(dedupeKey);
      const dispatchRef = ref('ExternalDispatch', dispatchId);
      const [priorDisp] = await graph.queryAll({ type: 'ExternalDispatch', where: { id: dispatchId }, select: ['id'] });
      if (!priorDisp) {
        // Tier-2 HITL draft: status = 'pending_approval', ZERO deferEffect!
        await graph.create(dispatchRef, withCreateTimestamps({
          id: dispatchId,
          name: `[跟进草稿·${cadenceStage}] ${String(draftSubject)}`.slice(0, 500),
          connector,
          operation,
          governanceTier: 'tier2_hitl',
          status: 'pending_approval',
          targetSummary: String(draftTargetSummary || `${p.peerLabel} (${cadenceStage} 第${attemptNum}轮跟进)`).slice(0, 300),
          payloadJson: JSON.stringify(payloadObj),
          dataScope: p.dataScope ?? 'company_internal',
          dedupeKey,
          sourceSystem: 'aip_outreach_followup',
          sourceId: row.ref.id,
          occurredAt: nowIso,
          confirmationState: 'provisional',
        }));
        await linkBatch(graph, [
          { type: 'ExternalDispatchOwner', from: dispatchRef, to: ownerPerson.ref },
          org && { type: 'ExternalDispatchOrganization', from: dispatchRef, to: org.ref },
          opp && { type: 'ExternalDispatchOpportunity', from: dispatchRef, to: opp.ref },
          { type: 'ExternalDispatchOutreachThread', from: dispatchRef, to: thread },
        ]);
      }
    }

    if (opp && updatedOpportunityNextAction && !hasSensitivePiiLeak(updatedOpportunityNextAction)) {
      const nextDueDate = nextFollowUpAt ? nextFollowUpAt.slice(0, 10) : opp.properties.nextActionDue;
      await graph.edit(opp.ref, opp.revision, withUpdatedAt({
        nextAction: String(updatedOpportunityNextAction).slice(0, 1000),
        ...(nextDueDate ? { nextActionDue: nextDueDate } : {}),
      }));
    }
  });
}

async function validateOutreachFollowUpProposal({ thread }, { objects }) {
  const row = await objects.read(thread);
  const p = row.properties;
  const dispatches = await objects.queryAll({
    type: 'ExternalDispatch',
    from: { object: thread, link: 'externalDispatches' },
    select: ['id', 'status', 'governanceTier'],
  });
  const hasStagedDispatch = dispatches.some(d => d.properties.status === 'pending_approval' && d.properties.governanceTier === 'tier2_hitl');

  let valid = true;
  let reason = null;
  if (!['follow_up_proposed', 'dormant'].includes(p.replyState)) {
    valid = false;
    reason = `replyState 必须为 follow_up_proposed 或 dormant，当前为 ${p.replyState}`;
  } else if (!p.followUpStrategySummary || p.followUpStrategySummary.trim().length < 12) {
    valid = false;
    reason = '缺少完整的中文跟进策略理由（至少 12 字）';
  } else if (hasSensitivePiiLeak(p.followUpStrategySummary)) {
    valid = false;
    reason = '跟进策略摘要存在未脱敏敏感信息';
  } else if (p.replyState === 'follow_up_proposed' && !hasStagedDispatch) {
    valid = false;
    reason = '跟进提案必须包含至少一条待审批（pending_approval）的 Tier-2 ExternalDispatch 草稿';
  }

  return {
    valid,
    reason,
    threadId: row.ref.id,
    replyState: p.replyState ?? null,
    cadenceStage: p.cadenceStage ?? null,
    hasStagedDispatch,
  };
}

async function listOutreachThreads({ replyState, onlyDue } = {}, { objects }) {
  const rows = await objects.queryAll({
    type: 'OutreachThread',
    ...(replyState ? { where: { replyState } } : {}),
  });
  const nowMs = Date.now();
  const filtered = onlyDue
    ? rows.filter(r =>
        r.properties.replyState === 'follow_up_due' ||
        (['awaiting_reply', 'follow_up_sent'].includes(r.properties.replyState) &&
          r.properties.nextFollowUpAt &&
          Date.parse(r.properties.nextFollowUpAt) <= nowMs),
      )
    : rows;

  const counts = {};
  for (const r of rows) {
    counts[r.properties.replyState] = (counts[r.properties.replyState] ?? 0) + 1;
  }

  return {
    total: rows.length,
    filtered: filtered.length,
    byReplyState: counts,
    items: filtered
      .sort((a, b) => Date.parse(a.properties.nextFollowUpAt || '2999-01-01') - Date.parse(b.properties.nextFollowUpAt || '2999-01-01'))
      .slice(0, 100)
      .map(r => ({
        id: r.ref.id,
        name: r.properties.name,
        channel: r.properties.channel,
        peerLabel: r.properties.peerLabel,
        subject: r.properties.subject,
        replyState: r.properties.replyState,
        cadenceStage: r.properties.cadenceStage,
        followUpAttemptCount: r.properties.followUpAttemptCount,
        lastOutboundAt: r.properties.lastOutboundAt ?? null,
        lastInboundAt: r.properties.lastInboundAt ?? null,
        nextFollowUpAt: r.properties.nextFollowUpAt ?? null,
      })),
  };
}

// ---------------------------------------------------------------------------
// P2: Sales Collateral & Tailored Pitch Deck Automation Pipeline
// ---------------------------------------------------------------------------

function readTextExcerpt(filePath, maxChars = 1600) {
  try {
    if (!filePath || !existsSync(filePath)) return null;
    return readFileSync(filePath, 'utf8').slice(0, maxChars);
  } catch {
    return null;
  }
}

function renderTailoredPitchDeckHtml({
  templatePath,
  orgName,
  targetIndustry,
  customHeadline,
  industryPainPoints,
  tailoredValueProps,
  recommendedPilotScope,
  caseStudyHighlight,
  language,
  generatedAtIso,
}) {
  const fallbackTemplate = join(FORGE_SALES_DIR, language === 'en' ? 'pitch-deck-en.html' : 'pitch-deck-v12.html');
  const resolvedTemplate = templatePath && existsSync(templatePath) && templatePath.endsWith('.html')
    ? templatePath
    : fallbackTemplate;
  let html = readFileSync(resolvedTemplate, 'utf8');

  const safeOrg = escapeHtml(orgName || '目标客户');
  const safeIndustry = escapeHtml(targetIndustry || '企业研发与 AI 转型');
  const safeHeadline = escapeHtml(customHeadline);
  const safePilot = escapeHtml(recommendedPilotScope);
  const safeCase = escapeHtml(caseStudyHighlight || '基于 Operation Front 六大治理体系与首期试点交付方法论，确保可审计、可复用、可落地。');
  const safeDate = escapeHtml(generatedAtIso.slice(0, 10));

  const painListHtml = (industryPainPoints || [])
    .slice(0, 4)
    .map((p, i) => `<div class="pf-row"><b>0${i + 1}</b><span>${escapeHtml(p)}</span></div>`)
    .join('\n          ');
  const valueListHtml = (tailoredValueProps || [])
    .slice(0, 4)
    .map((v, i) => `<div class="pf-row"><b>0${i + 1}</b><span>${escapeHtml(v)}</span></div>`)
    .join('\n          ');

  const customSlideHtml = `
<section class="slide active" id="s0-tailored">
  <div class="slide-meta">定制专享 · ${safeOrg} · ${safeDate}</div>
  <div class="head">
    <div class="title-block">
      <div class="kicker">ManDoNothing · Operation Front · ${safeIndustry} 定制方案</div>
      <h2>${safeHeadline}</h2>
    </div>
    <div class="context-note">
      <p>为 <strong>${safeOrg}</strong> 定制的 AI-Native 研发与 Agent 作业体系导入简报。</p>
      <p>基于当前沟通痛点与行业交付特征生成，后续页面附完整六大体系与试点交付框架。</p>
    </div>
  </div>
  <div class="body">
    <div style="display:grid;grid-template-columns:1fr 1fr 0.95fr;gap:24px;flex:1;min-height:0">
      <div class="card" style="padding:32px 36px;display:flex;flex-direction:column;gap:18px">
        <div class="pill">01 · 核心痛点诊断</div>
        <div class="pf-rows" style="padding-top:8px">
          ${painListHtml}
        </div>
      </div>
      <div class="em" style="padding:32px 36px;display:flex;flex-direction:column;gap:18px">
        <div class="pill">02 · Operation Front 定制价值</div>
        <div class="pf-rows" style="padding-top:8px">
          ${valueListHtml}
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:20px">
        <div class="card" style="padding:28px 32px;flex:1">
          <div class="kicker" style="margin-bottom:10px">推荐首期试点范围</div>
          <div style="font-size:21px;line-height:1.65;color:var(--ink)">${safePilot}</div>
        </div>
        <div class="card" style="padding:28px 32px;flex:1">
          <div class="kicker" style="margin-bottom:10px">同类标杆与落地依据</div>
          <div style="font-size:20px;line-height:1.65;color:var(--ink-2)">${safeCase}</div>
        </div>
      </div>
    </div>
  </div>
</section>
`;

  // Update <title>
  html = html.replace(/<title>[^<]*<\/title>/i, `<title>Operation Front — ${safeOrg} 定制方案</title>`);

  // Remove initial "active" from existing first slide & prepend custom Slide 0
  html = html.replace(/<section class="slide active"/i, '<section class="slide"');
  html = html.replace(/<div class="deck">\s*/i, `<div class="deck">\n${customSlideHtml}\n`);

  // Update slide count & navigation dots dynamically
  const totalMatch = html.match(/const total\s*=\s*(\d+)\s*;/);
  if (totalMatch) {
    const oldTotal = Number(totalMatch[1]);
    const newTotal = oldTotal + 1;
    html = html.replace(/const total\s*=\s*\d+\s*;/, `const total = ${newTotal};`);
    html = html.replace(
      /<div class="counter" id="counter">[^<]*<\/div>/,
      `<div class="counter" id="counter">01 / ${String(newTotal).padStart(2, '0')}</div>`,
    );
    html = html.replace(
      /<div class="dot" onclick="goTo\(\d+\)"><\/div>\s*<\/div>/,
      m => m.replace('</div>\n  </div>', `</div>\n    <div class="dot" onclick="goTo(${oldTotal})"></div>\n  </div>`)
        .replace('</div></div>', `</div><div class="dot" onclick="goTo(${oldTotal})"></div></div>`),
    );
  }

  // Rewrite relative assets/ paths so gateway /generated-decks/ and local previews resolve sales/assets cleanly
  html = html.replace(/(src=["'])assets\//g, '$1/sales-assets/');

  return html;
}

function requestSalesCollateral({
  requestKey,
  name,
  collateralKind,
  targetIndustry,
  painPointsSummary,
  language = 'zh',
  deliveryChannel = 'feishu_mail',
  ownerPerson,
  organization,
  opportunity,
  sourceIntake,
  templateAsset,
  dataScope = 'company_internal',
}, context) {
  const reqId = requestKey.startsWith('colreq-') ? requestKey : `colreq-${requestKey}`.slice(0, 80);
  const reqRef = ref('SalesCollateralRequest', reqId);
  const nowIso = new Date().toISOString();

  return context.edit(reqRef, async graph => {
    await graph.read(ownerPerson);
    if (organization) await graph.read(organization);
    if (opportunity) await graph.read(opportunity);
    if (sourceIntake) await graph.read(sourceIntake);
    if (templateAsset) await graph.read(templateAsset);

    const [prior] = await graph.queryAll({ type: 'SalesCollateralRequest', where: { id: reqId } });
    if (prior) return;

    await graph.create(reqRef, withCreateTimestamps(compact({
      id: reqId,
      name: String(name).slice(0, 500),
      collateralKind,
      status: 'requested',
      targetIndustry,
      painPointsSummary,
      language,
      deliveryChannel,
      dataScope,
      sourceSystem: 'mdn_company_sales_pipeline',
      sourceId: reqId,
      occurredAt: nowIso,
      confirmationState: 'provisional',
    })));
    await linkBatch(graph, [
      { type: 'SalesCollateralRequestOwner', from: reqRef, to: ownerPerson },
      organization && { type: 'SalesCollateralRequestOrganization', from: reqRef, to: organization },
      opportunity && { type: 'SalesCollateralRequestOpportunity', from: reqRef, to: opportunity },
      sourceIntake && { type: 'SalesCollateralRequestIntake', from: reqRef, to: sourceIntake },
      templateAsset && { type: 'SalesCollateralRequestTemplateAsset', from: reqRef, to: templateAsset },
    ]);
  });
}

function markSalesCollateralDelivered({
  request,
  expectedRevision,
  deliveryChannel,
  deliverySummary,
  evidenceRef,
}, context) {
  return context.edit(request, async graph => {
    const row = await graph.read(request);
    if (row.properties.status === 'delivered') return;
    if (row.properties.status === 'rejected') {
      throw new Error('该销售物料需求单已取消/驳回（rejected），不可标记为已交付');
    }
    const summaryText = evidenceRef
      ? `${String(deliverySummary).trim()} [evidence: ${String(evidenceRef).trim()}]`
      : String(deliverySummary).trim();
    if (hasSensitivePiiLeak(summaryText)) {
      throw new Error('交付回执摘要包含未脱敏敏感信息，已拒绝写入');
    }
    await graph.edit(request, expectedRevision, withUpdatedAt(compact({
      status: 'delivered',
      confirmationState: 'confirmed',
      ...(deliveryChannel ? { deliveryChannel } : {}),
      proposalSummary: summaryText.slice(0, 4000),
    })));
  });
}

async function canCancelSalesCollateralRequest({ request }, { objects }) {
  const row = await readIfExists(objects, request);
  if (!row) return false;
  return !['delivered', 'rejected'].includes(row.properties.status);
}

function cancelSalesCollateralRequest({ request, expectedRevision, reason }, context) {
  return context.edit(request, async graph => {
    const row = await graph.read(request);
    if (['delivered', 'rejected'].includes(row.properties.status)) {
      throw new Error(`销售物料需求单已处于终态 ${row.properties.status}，不可取消`);
    }
    const cleanReason = String(reason ?? '').trim();
    if (hasSensitivePiiLeak(cleanReason)) {
      throw new Error('取消原因包含未脱敏敏感信息，已拒绝写入');
    }
    const prevSummary = String(row.properties.proposalSummary ?? '').trim();
    const summaryText = (`[已取消/驳回] ${cleanReason}` + (prevSummary ? `\n${prevSummary}` : '')).slice(0, 4000);
    await graph.edit(request, expectedRevision, withUpdatedAt({
      status: 'rejected',
      proposalSummary: summaryText,
    }));
    const dispatches = await graph.follow(request, 'externalDispatch').catch(() => []);
    for (const disp of dispatches) {
      if (['draft', 'pending_approval'].includes(disp.properties.status)) {
        await graph.edit(disp.ref, disp.revision, withUpdatedAt({
          status: 'cancelled',
          approvalNote: `[关联物料需求单已取消] ${cleanReason}`.slice(0, 1000),
        }));
      }
    }
  });
}

async function getSalesCollateralContext({ request }, { objects }) {
  const row = await objects.read(request);
  const [[org], [opp], [intake], [selectedTemplate], allAssets] = await allOrSerial([
    () => objects.follow(request, 'organization'),
    () => objects.queryAll({
      type: 'Opportunity',
      from: { object: request, link: 'opportunity' },
      select: ['id', 'name', 'stage', 'nextAction'],
    }),
    () => objects.follow(request, 'sourceIntake'),
    () => objects.follow(request, 'templateAsset'),
    () => objects.queryAll({ type: 'Asset' }),
  ]);

  let recentIntakes = [];
  if (org) {
    const orgIntakes = await objects.follow(org.ref, 'communicationIntakes').catch(() => []);
    recentIntakes = orgIntakes
      .sort((a, b) => Date.parse(b.properties.occurredAt || 0) - Date.parse(a.properties.occurredAt || 0))
      .slice(0, 5)
      .map(i => ({ id: i.ref.id, channel: i.properties.channel, occurredAt: i.properties.occurredAt, topicSummary: i.properties.topicSummary }));
  }

  const salesAssets = allAssets
    .filter(a => ['sales_collateral', 'pitch_deck_template'].includes(a.properties.assetKind))
    .map(a => ({
      id: a.ref.id,
      ref: a.ref,
      name: a.properties.name,
      assetKind: a.properties.assetKind,
      version: a.properties.version,
      canonicalRef: a.properties.canonicalRef ?? null,
      description: a.properties.description ?? null,
    }));

  const briefExcerpts = {
    pitchDeckClient: readTextExcerpt(join(FORGE_SALES_DIR, '00-pitch-deck-client.md'), 1400),
    capabilitySheet: readTextExcerpt(join(FORGE_SALES_DIR, '01-capability-sheet.md'), 1200),
    pilotPackage: readTextExcerpt(join(FORGE_SALES_DIR, '05-pilot-package-sheet.md'), 1000),
  };

  return {
    request: { id: row.ref.id, ref: row.ref, ...row.properties },
    organization: org ? { id: org.ref.id, ref: org.ref, name: org.properties.name, orgRole: org.properties.orgRole, industry: org.properties.industry ?? null, notes: org.properties.notes ?? null } : null,
    opportunity: opp ? { id: opp.ref.id, ref: opp.ref, name: opp.properties.name, stage: opp.properties.stage, amount: null, nextAction: opp.properties.nextAction ?? null } : null,
    sourceIntake: intake ? { id: intake.ref.id, channel: intake.properties.channel, topicSummary: intake.properties.topicSummary } : null,
    selectedTemplate: selectedTemplate ? { id: selectedTemplate.ref.id, ref: selectedTemplate.ref, name: selectedTemplate.properties.name, canonicalRef: selectedTemplate.properties.canonicalRef } : null,
    recentIntakes,
    salesAssets,
    briefExcerpts,
  };
}

function proposeTailoredSalesCollateral({
  request,
  templateAsset,
  targetIndustry,
  customHeadline,
  industryPainPoints,
  tailoredValueProps,
  recommendedPilotScope,
  caseStudyHighlight,
  proposalSummary,
  dispatchConnector,
  dispatchOperation,
  emailSubject,
  emailBody,
  recipientAddressOrChatId,
}, context) {
  return context.edit(request, async graph => {
    const row = await graph.read(request);
    const p = row.properties;
    if (!['requested', 'generating'].includes(p.status)) {
      throw new Error(`定制物料需求单状态为 ${p.status}，不可重复生成提案`);
    }
    if (hasSensitivePiiLeak(proposalSummary) || hasSensitivePiiLeak(customHeadline)) {
      throw new Error('定制 Pitch Deck 摘要或标题包含未脱敏敏感信息，已拒绝写入');
    }

    const [ownerPerson] = await graph.queryAll({
      type: 'Person',
      from: { object: request, link: 'ownerPerson' },
      select: ['id', 'name'],
    });
    const [org] = await graph.follow(request, 'organization');
    const [opp] = await graph.queryAll({
      type: 'Opportunity',
      from: { object: request, link: 'opportunity' },
      select: ['id', 'stage', 'nextAction'],
    });
    if (!ownerPerson) throw new Error('定制物料需求单缺少 ownerPerson');

    let effectiveTemplate = null;
    if (templateAsset) {
      effectiveTemplate = await graph.read(templateAsset);
    } else {
      const [existingTpl] = await graph.follow(request, 'templateAsset');
      if (existingTpl) {
        effectiveTemplate = existingTpl;
      } else {
        const defaultTplId = p.language === 'en' ? 'asset-sales-pitch-deck-en' : 'asset-sales-pitch-deck-v12';
        const [found] = await graph.queryAll({ type: 'Asset', where: { id: defaultTplId } });
        effectiveTemplate = found ?? null;
      }
    }

    const nowIso = new Date().toISOString();
    const orgName = org?.properties.name || p.name;
    const effectiveIndustry = targetIndustry || p.targetIndustry || org?.properties.industry || '企业级 AI 研发转型';
    const templatePath = effectiveTemplate?.properties.canonicalRef || join(FORGE_SALES_DIR, 'pitch-deck-v12.html');

    // Render tailored HTML Pitch Deck file deterministically from ManDoNothing Forge/sales template
    mkdirSync(GENERATED_DECKS_DIR, { recursive: true });
    const fileName = `${row.ref.id}.html`;
    const artifactPath = join(GENERATED_DECKS_DIR, fileName);
    const renderedHtml = renderTailoredPitchDeckHtml({
      templatePath,
      orgName,
      targetIndustry: effectiveIndustry,
      customHeadline,
      industryPainPoints,
      tailoredValueProps,
      recommendedPilotScope,
      caseStudyHighlight,
      language: p.language,
      generatedAtIso: nowIso,
    });
    writeFileSync(artifactPath, renderedHtml, 'utf8');

    const gatewayBase = (process.env.PUBLIC_URL || process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780').replace(/\/+$/, '');
    const previewUrl = `${gatewayBase}/generated-decks/${fileName}`;

    // Register DeliverableVersion linked to the request
    const delivId = 'deliv-' + salesKey([row.ref.id, 'v1']).slice(0, 20);
    const delivRef = ref('DeliverableVersion', delivId);
    const [priorDeliv] = await graph.queryAll({ type: 'DeliverableVersion', where: { id: delivId } });
    if (!priorDeliv) {
      await graph.create(delivRef, {
        id: delivId,
        name: `${orgName} — ${p.collateralKind} 定制版 (v1)`.slice(0, 500),
        artifactRef: artifactPath,
        version: 'v1.0',
        submittedAgainstRevision: Math.max(1, row.revision),
      });
    }

    // Stage Tier-2 HITL ExternalDispatch draft (ZERO deferEffect — requires human approval!)
    const connector = dispatchConnector || (p.deliveryChannel === 'gmail' ? 'gws_gmail' : p.deliveryChannel === 'feishu_im' ? 'feishu_im' : 'feishu_mail');
    const operation = dispatchOperation || (connector === 'feishu_im' ? 'im_send' : 'mail_send');
    const fullBody = `${String(emailBody).trim()}\n\n---\n定制方案预览链接（内部审核确认后可导出 PDF 或附带发送）：${previewUrl}\n本地 HTML 制品路径：${artifactPath}`;
    const targetHint = recipientAddressOrChatId || orgName;
    const payloadObj = operation === 'im_send'
      ? { chatId: targetHint, text: fullBody }
      : { to: [targetHint], subject: String(emailSubject), body: fullBody };

    const dedupeKey = `deck-${salesKey([row.ref.id, delivId]).slice(0, 24)}`;
    const dispatchId = makeExternalDispatchId(dedupeKey);
    const dispatchRef = ref('ExternalDispatch', dispatchId);
    const [priorDisp] = await graph.queryAll({ type: 'ExternalDispatch', where: { id: dispatchId }, select: ['id'] });
    if (!priorDisp) {
      await graph.create(dispatchRef, withCreateTimestamps({
        id: dispatchId,
        name: `[定制 Pitch Deck 外发草稿] ${orgName}`.slice(0, 500),
        connector,
        operation,
        governanceTier: 'tier2_hitl',
        status: 'pending_approval',
        targetSummary: `${orgName} — ${String(emailSubject)}`.slice(0, 300),
        payloadJson: JSON.stringify(payloadObj),
        dataScope: p.dataScope ?? 'company_internal',
        dedupeKey,
        sourceSystem: 'aip_sales_collateral',
        sourceId: row.ref.id,
        occurredAt: nowIso,
        confirmationState: 'provisional',
      }));
      await linkBatch(graph, [
        { type: 'ExternalDispatchOwner', from: dispatchRef, to: ownerPerson.ref },
        org && { type: 'ExternalDispatchOrganization', from: dispatchRef, to: org.ref },
        opp && { type: 'ExternalDispatchOpportunity', from: dispatchRef, to: opp.ref },
      ]);
    }

    await graph.edit(request, row.revision, withUpdatedAt({
      status: 'proposed',
      targetIndustry: effectiveIndustry,
      templateAssetRef: templatePath,
      generatedArtifactPath: artifactPath,
      previewUrl,
      customHeadline: String(customHeadline).slice(0, 500),
      proposalSummary: String(proposalSummary).slice(0, 4000),
    }));

    if (effectiveTemplate) {
      await replaceSingleLink(graph, 'SalesCollateralRequestTemplateAsset', 'templateAsset', request, effectiveTemplate.ref);
    }
    await replaceSingleLink(graph, 'SalesCollateralRequestDeliverable', 'deliverable', request, delivRef);
    await replaceSingleLink(graph, 'SalesCollateralRequestDispatch', 'externalDispatch', request, dispatchRef);
  });
}

async function validateSalesCollateralProposal({ request }, { objects }) {
  const row = await objects.read(request);
  const p = row.properties;
  const [[deliv], [disp]] = await allOrSerial([
    () => objects.follow(request, 'deliverable'),
    () => objects.queryAll({
      type: 'ExternalDispatch',
      from: { object: request, link: 'externalDispatch' },
      select: ['id', 'status', 'governanceTier'],
    }),
  ]);
  const artifactExists = Boolean(p.generatedArtifactPath && existsSync(p.generatedArtifactPath));
  const hasDeliverable = Boolean(deliv);
  const hasStagedDispatch = Boolean(disp && disp.properties.status === 'pending_approval' && disp.properties.governanceTier === 'tier2_hitl');

  let valid = true;
  let reason = null;
  if (p.status !== 'proposed') {
    valid = false;
    reason = `SalesCollateralRequest 状态必须为 proposed，当前为 ${p.status}`;
  } else if (!artifactExists) {
    valid = false;
    reason = '生成的定制 Pitch Deck HTML 文件不存在';
  } else if (!hasDeliverable) {
    valid = false;
    reason = '未关联 DeliverableVersion 交付版本';
  } else if (!hasStagedDispatch) {
    valid = false;
    reason = '未暂存待审批的 Tier-2 ExternalDispatch 外发草稿';
  }

  return {
    valid,
    reason,
    requestId: row.ref.id,
    status: p.status ?? null,
    hasDeliverable,
    hasStagedDispatch,
    artifactExists,
  };
}

async function listSalesCollateralRequests({ status } = {}, { objects }) {
  const rows = await objects.queryAll({
    type: 'SalesCollateralRequest',
    ...(status ? { where: { status } } : {}),
  });
  return {
    total: rows.length,
    items: rows.map(r => ({
      id: r.ref.id,
      name: r.properties.name,
      collateralKind: r.properties.collateralKind,
      status: r.properties.status,
      targetIndustry: r.properties.targetIndustry ?? null,
      customHeadline: r.properties.customHeadline ?? null,
      previewUrl: r.properties.previewUrl ?? null,
      generatedArtifactPath: r.properties.generatedArtifactPath ?? null,
      deliveryChannel: r.properties.deliveryChannel,
      updatedAt: r.properties.updatedAt ?? null,
    })),
  };
}

// ---------------------------------------------------------------------------
// v0.4.1: Pre-Meeting Battle Card, Post-Meeting Follow-Through & Pipeline Hygiene
// ---------------------------------------------------------------------------

function briefEvidence({ ref, properties }, maxLength) {
  const { kind, name, occurredAt, followThroughSummary } = properties;
  let notes = properties.notes || '';
  if (followThroughSummary) {
    const legacySummary = `[AIP 会后跟进提案] ${followThroughSummary}`;
    if (notes.endsWith(legacySummary)) notes = notes.slice(0, -legacySummary.length).trimEnd();
  }
  return {
    id: ref.id,
    kind,
    name,
    occurredAt,
    notes: notes.slice(0, maxLength),
    followThroughSummary: followThroughSummary?.slice(0, maxLength),
  };
}

export function briefEvidenceText({ notes, followThroughSummary }) {
  if (!followThroughSummary || notes?.includes(followThroughSummary)) return notes || '';
  return [notes, `[会后跟进] ${followThroughSummary}`].filter(Boolean).join('；');
}

async function generatePreMeetingBrief({ organization, opportunity, scheduleEvent }, { objects }) {
  const org = await objects.read(organization);
  const [linkedOpps, linkedPeople, linkedEv, linkedIntakes, linkedThreads, allDecisions] = await allOrSerial([
    () => objects.follow(organization, 'opportunities').catch(() => []),
    () => objects.follow(organization, 'people').catch(() => []),
    () => objects.follow(organization, 'evidences').catch(() => []),
    () => objects.follow(organization, 'communicationIntakes').catch(() => []),
    () => objects.follow(organization, 'outreachThreads').catch(() => []),
    () => objects.queryAll({ type: 'Decision', where: { status: 'pending' } }).catch(() => []),
  ]);

  let focusOpp = null;
  if (opportunity) {
    focusOpp = await objects.read(opportunity);
  } else {
    focusOpp = linkedOpps.find(o => OPPORTUNITY_ACTIVE_STAGES.includes(o.properties.stage)) ?? linkedOpps[0] ?? null;
  }

  let sched = null;
  if (scheduleEvent) {
    sched = await readIfExists(objects, scheduleEvent);
  }

  const recentEvidence = [...linkedEv]
    .sort((a, b) => Date.parse(b.properties.occurredAt || 0) - Date.parse(a.properties.occurredAt || 0))
    .slice(0, 8)
    .map(e => briefEvidence(e, 260));

  const recentComms = [...linkedIntakes]
    .sort((a, b) => Date.parse(b.properties.occurredAt || 0) - Date.parse(a.properties.occurredAt || 0))
    .slice(0, 5)
    .map(c => ({
      id: c.ref.id,
      channel: c.properties.channel,
      occurredAt: c.properties.occurredAt,
      topicSummary: c.properties.topicSummary,
    }));

  const orgNameLower = String(org.properties.name || '').toLowerCase();
  const relatedDecisions = allDecisions
    .filter(d => String(d.properties.name || '').toLowerCase().includes(orgNameLower) || String(d.properties.question || '').toLowerCase().includes(orgNameLower))
    .slice(0, 4)
    .map(d => ({ id: d.ref.id, name: d.properties.name, question: (d.properties.question || '').slice(0, 200) }));

  const activeThreads = linkedThreads
    .filter(t => !['replied', 'closed', 'dormant'].includes(t.properties.replyState))
    .map(t => ({
      id: t.ref.id,
      subject: t.properties.subject,
      replyState: t.properties.replyState,
      cadenceStage: t.properties.cadenceStage,
      nextFollowUpAt: t.properties.nextFollowUpAt ?? null,
    }));

  const suggestedQuestions = [];
  if (focusOpp?.properties.nextAction) {
    suggestedQuestions.push(`对齐既有下一步推进卡点：${focusOpp.properties.nextAction.slice(0, 140)}`);
  }
  if (!focusOpp?.properties.amount || focusOpp?.properties.pricingStatus === 'unpriced') {
    suggestedQuestions.push('确认首期试点（Pilot Package）范围边界、预算口径与拍板决策人');
  }
  suggestedQuestions.push('确认会后 24 小时内需发出的材料（定制 Pitch Deck / 方案报价 / SOW）与下次评审时间');

  const lines = [
    `# 会前作战简报｜${org.properties.name}`,
    sched ? `- **会议**：${sched.properties.name}（${sched.properties.startAt}）` : null,
    `- **客户画像**：角色 \`${org.properties.orgRole}\`｜行业：${org.properties.industry || '待补充'}｜状态：${org.properties.customerStatus || '待确认'}`,
    focusOpp
      ? `- **当前核心商机**：${focusOpp.properties.name}（阶段 \`${focusOpp.properties.stage}\`，报价 \`${focusOpp.properties.pricingStatus || 'unpriced'}\`${focusOpp.properties.amount ? `，金额 ${focusOpp.properties.amount} ${focusOpp.properties.currency || ''}` : ''}）`
      : '- **当前核心商机**：暂未关联活跃商机',
    focusOpp?.properties.nextAction ? `- **上次定好的下一步**：${focusOpp.properties.nextAction}（截止 ${focusOpp.properties.nextActionDue || '未设'}）` : null,
    '',
    '## 本次会议必拿结论',
    ...suggestedQuestions.map((q, idx) => `${idx + 1}. ${q}`),
    '',
    `## 近期接触与历史活动（共 ${linkedEv.length} 条，展示最近 ${recentEvidence.length} 条）`,
    ...(recentEvidence.length > 0
      ? recentEvidence.map(e => {
          const text = briefEvidenceText(e);
          return `- [${String(e.occurredAt || '').slice(0, 10)}] **${e.name}**${text ? `：${text}` : ''}`;
        })
      : ['- 暂无历史 Evidence 记录']),
  ].filter(v => v !== null);

  if (recentComms.length > 0) {
    lines.push('', '## 最近跨渠道沟通摘要');
    for (const c of recentComms) {
      lines.push(`- [${String(c.occurredAt || '').slice(0, 10)} · ${c.channel}] ${c.topicSummary}`);
    }
  }
  if (relatedDecisions.length > 0) {
    lines.push('', '## 关联未决事项（Decision）');
    for (const d of relatedDecisions) lines.push(`- ${d.name}：${d.question}`);
  }

  return {
    organization: {
      id: org.ref.id,
      name: org.properties.name,
      orgRole: org.properties.orgRole,
      industry: org.properties.industry ?? null,
      customerStatus: org.properties.customerStatus ?? null,
      notes: org.properties.notes ?? null,
    },
    focusOpportunity: focusOpp
      ? {
          id: focusOpp.ref.id,
          name: focusOpp.properties.name,
          stage: focusOpp.properties.stage,
          amount: focusOpp.properties.amount ?? null,
          pricingStatus: focusOpp.properties.pricingStatus ?? null,
          nextAction: focusOpp.properties.nextAction ?? null,
          nextActionDue: focusOpp.properties.nextActionDue ?? null,
        }
      : null,
    contacts: linkedPeople.slice(0, 8).map(p => ({ id: p.ref.id, name: p.properties.name, roleTitle: p.properties.roleTitle ?? null })),
    totalEvidenceCount: linkedEv.length,
    recentEvidence,
    recentComms,
    activeThreads,
    relatedDecisions,
    suggestedQuestions,
    markdown: lines.join('\n'),
  };
}

async function getMeetingFollowThroughContext({ evidence }, { objects }) {
  const row = await objects.read(evidence);
  const [[linkedOrg], [linkedOpp], allAssets] = await allOrSerial([
    () => objects.follow(evidence, 'organization'),
    () => objects.queryAll({
      type: 'Opportunity',
      from: { object: evidence, link: 'opportunity' },
      select: ['id', 'name', 'stage', 'nextAction', 'nextActionDue'],
    }),
    () => objects.queryAll({ type: 'Asset' }),
  ]);
  let org = linkedOrg;
  if (!org && row.properties.matchedOrganizationId) {
    const [found] = await objects.queryAll({ type: 'Organization', where: { id: row.properties.matchedOrganizationId } });
    if (found) org = found;
  }
  let opp = linkedOpp;
  if (!opp && row.properties.matchedOpportunityId) {
    const [found] = await objects.queryAll({
      type: 'Opportunity',
      where: { id: row.properties.matchedOpportunityId },
      select: ['id', 'name', 'stage', 'nextAction', 'nextActionDue'],
    });
    if (found) opp = found;
  }

  let recentOrgEvidence = [];
  let existingCollateral = [];
  if (org) {
    const [orgEvs, orgCols] = await allOrSerial([
      () => objects.follow(org.ref, 'evidences').catch(() => []),
      () => objects.follow(org.ref, 'salesCollateralRequests').catch(() => []),
    ]);
    recentOrgEvidence = orgEvs
      .filter(e => e.ref.id !== row.ref.id)
      .sort((a, b) => Date.parse(b.properties.occurredAt || 0) - Date.parse(a.properties.occurredAt || 0))
      .slice(0, 5)
      .map(e => briefEvidence(e, 240));
    existingCollateral = orgCols.map(c => ({ id: c.ref.id, name: c.properties.name, status: c.properties.status, collateralKind: c.properties.collateralKind }));
  }

  return {
    evidence: { id: row.ref.id, ref: row.ref, ...row.properties },
    organization: org ? { id: org.ref.id, ref: org.ref, name: org.properties.name, orgRole: org.properties.orgRole, industry: org.properties.industry ?? null, notes: org.properties.notes ?? null } : null,
    opportunity: opp ? { id: opp.ref.id, ref: opp.ref, name: opp.properties.name, stage: opp.properties.stage, amount: null, nextAction: opp.properties.nextAction ?? null, nextActionDue: opp.properties.nextActionDue ?? null } : null,
    recentOrgEvidence,
    existingCollateral,
    salesCollateralAssets: allAssets
      .filter(a => ['sales_collateral', 'pitch_deck_template'].includes(a.properties.assetKind))
      .map(a => ({ id: a.ref.id, name: a.properties.name, assetKind: a.properties.assetKind })),
  };
}

function proposePostMeetingFollowThrough({
  evidence,
  followThroughSummary,
  updatedOpportunityStage,
  updatedOpportunityNextAction,
  updatedOpportunityNextActionDue,
  requestCollateralKind = 'none',
  collateralPainPointsSummary,
  dispatchConnector = 'feishu_mail',
  dispatchOperation = 'mail_send',
  recapSubject,
  recapBody,
  recipientAddressOrChatId,
}, context) {
  return context.edit(evidence, async graph => {
    const row = await graph.read(evidence);
    const p = row.properties;
    if (p.kind !== 'meeting_minutes') {
      throw new Error('仅 kind="meeting_minutes" 的会议纪要 Evidence 可执行会后跟进提案');
    }
    if (hasSensitivePiiLeak(followThroughSummary) || hasSensitivePiiLeak(updatedOpportunityNextAction ?? '')) {
      throw new Error('会后跟进摘要包含未脱敏敏感信息，已拒绝写入');
    }

    let [org] = await graph.follow(evidence, 'organization');
    if (!org && p.matchedOrganizationId) {
      const [found] = await graph.queryAll({ type: 'Organization', where: { id: p.matchedOrganizationId } });
      if (found) {
        await link(graph, 'EvidenceOrganization', evidence, found.ref);
        org = found;
      }
    }
    let [opp] = await graph.queryAll({
      type: 'Opportunity',
      from: { object: evidence, link: 'opportunity' },
      select: ['id', 'stage', 'nextAction', 'nextActionDue'],
    });
    if (!opp && p.matchedOpportunityId) {
      const [found] = await graph.queryAll({
        type: 'Opportunity',
        where: { id: p.matchedOpportunityId },
        select: ['id', 'stage', 'nextAction', 'nextActionDue'],
      });
      if (found) {
        await link(graph, 'EvidenceOpportunity', evidence, found.ref);
        opp = found;
      }
    }
    const ownerPersonRef = ref('Person', 'person-sonic');
    const [ownerPerson] = await graph.queryAll({ type: 'Person', where: { id: 'person-sonic' }, select: ['id'] });
    if (!ownerPerson) throw new Error('缺少默认责任人 person-sonic');

    const nowIso = new Date().toISOString();

    await graph.edit(evidence, row.revision, withUpdatedAt({
      meetingFollowThroughStatus: 'proposed',
      followThroughSummary: String(followThroughSummary).trim().slice(0, 2000),
    }));

    // 1. Optional Opportunity advancement / nextAction update
    if (opp && !OPPORTUNITY_TERMINAL_STAGES.has(opp.properties.stage)) {
      const oppPatch = {};
      if (updatedOpportunityStage && updatedOpportunityStage !== opp.properties.stage) {
        const legal = OPPORTUNITY_LEGAL_TRANSITIONS.get(opp.properties.stage);
        if (legal && legal.has(updatedOpportunityStage)) {
          oppPatch.stage = updatedOpportunityStage;
        }
      }
      if (updatedOpportunityNextAction) {
        oppPatch.nextAction = String(updatedOpportunityNextAction).slice(0, 1000);
      }
      if (updatedOpportunityNextActionDue) {
        oppPatch.nextActionDue = String(updatedOpportunityNextActionDue).slice(0, 40);
      }
      if (Object.keys(oppPatch).length > 0) {
        await graph.edit(opp.ref, opp.revision, withUpdatedAt(oppPatch));
      }
    }

    // 2. Optional SalesCollateralRequest if meeting promised Pitch Deck / intro / proposal
    if (requestCollateralKind && requestCollateralKind !== 'none' && org) {
      const colId = 'colreq-mtg-' + salesKey([row.ref.id, requestCollateralKind]).slice(0, 18);
      const colRef = ref('SalesCollateralRequest', colId);
      const [priorCol] = await graph.queryAll({ type: 'SalesCollateralRequest', where: { id: colId } });
      if (!priorCol) {
        await graph.create(colRef, withCreateTimestamps(compact({
          id: colId,
          name: `[会后承诺] ${org.properties.name} — ${requestCollateralKind}`.slice(0, 500),
          collateralKind: requestCollateralKind,
          status: 'requested',
          targetIndustry: org.properties.industry || undefined,
          painPointsSummary: String(collateralPainPointsSummary || followThroughSummary).slice(0, 3800),
          language: 'zh',
          deliveryChannel: dispatchConnector === 'gws_gmail' ? 'gmail' : dispatchConnector === 'feishu_im' ? 'feishu_im' : 'feishu_mail',
          dataScope: 'company_internal',
          sourceSystem: 'aip_post_meeting_followthrough',
          sourceId: row.ref.id,
          occurredAt: nowIso,
          confirmationState: 'provisional',
        })));
        await linkBatch(graph, [
          { type: 'SalesCollateralRequestOwner', from: colRef, to: ownerPersonRef },
          { type: 'SalesCollateralRequestOrganization', from: colRef, to: org.ref },
          opp && { type: 'SalesCollateralRequestOpportunity', from: colRef, to: opp.ref },
        ]);
      }
    }

    // 3. Stage Tier-2 HITL ExternalDispatch recap email draft (ZERO deferEffect)
    const targetHint = recipientAddressOrChatId || org?.properties.name || p.name;
    const payloadObj = dispatchOperation === 'im_send'
      ? { chatId: targetHint, text: String(recapBody) }
      : { to: [targetHint], subject: String(recapSubject), body: String(recapBody) };
    const dedupeKey = `mtg-${salesKey([row.ref.id, 'recap']).slice(0, 24)}`;
    const dispatchId = makeExternalDispatchId(dedupeKey);
    const dispatchRef = ref('ExternalDispatch', dispatchId);
    const [priorDisp] = await graph.queryAll({ type: 'ExternalDispatch', where: { id: dispatchId }, select: ['id'] });
    if (!priorDisp) {
      await graph.create(dispatchRef, withCreateTimestamps({
        id: dispatchId,
        name: `[会后确认草稿] ${String(recapSubject)}`.slice(0, 500),
        connector: dispatchConnector,
        operation: dispatchOperation,
        governanceTier: 'tier2_hitl',
        status: 'pending_approval',
        targetSummary: `${org?.properties.name || p.name} — 会后 24h 纪要确认与下一步邮件草稿`.slice(0, 300),
        payloadJson: JSON.stringify(payloadObj),
        dataScope: 'company_internal',
        dedupeKey,
        sourceSystem: 'aip_post_meeting_followthrough',
        sourceId: row.ref.id,
        occurredAt: nowIso,
        confirmationState: 'provisional',
      }));
      await linkBatch(graph, [
        { type: 'ExternalDispatchOwner', from: dispatchRef, to: ownerPersonRef },
        org && { type: 'ExternalDispatchOrganization', from: dispatchRef, to: org.ref },
        opp && { type: 'ExternalDispatchOpportunity', from: dispatchRef, to: opp.ref },
      ]);
    }
  });
}

async function validatePostMeetingFollowThrough({ evidence }, { objects }) {
  const row = await objects.read(evidence);
  const p = row.properties;
  const dispatches = await objects.queryAll({
    type: 'ExternalDispatch',
    where: { sourceId: row.ref.id },
    select: ['id', 'status', 'governanceTier'],
  });
  const hasStagedDispatch = dispatches.some(d => d.properties.status === 'pending_approval' && d.properties.governanceTier === 'tier2_hitl');

  let valid = true;
  let reason = null;
  if (p.meetingFollowThroughStatus !== 'proposed') {
    valid = false;
    reason = `meetingFollowThroughStatus 必须为 proposed，当前为 ${p.meetingFollowThroughStatus ?? 'null'}`;
  } else if (!hasStagedDispatch) {
    valid = false;
    reason = '会后跟进提案必须包含一条待审批的 Tier-2 ExternalDispatch 会后确认邮件草稿';
  }

  return {
    valid,
    reason,
    evidenceId: row.ref.id,
    meetingFollowThroughStatus: p.meetingFollowThroughStatus ?? null,
    hasStagedDispatch,
  };
}

async function analyzeCrmPipelineHygiene({
  asOfIso,
  leadStagnantDays = 30,
  qualifiedStagnantDays = 21,
} = {}, { objects }) {
  const nowMs = asOfIso && Number.isFinite(Date.parse(asOfIso)) ? Date.parse(asOfIso) : Date.now();
  const [opps, allEvs] = await allOrSerial([
    () => objects.queryAll({
      type: 'Opportunity',
      select: ['name', 'stage', 'updatedAt', 'recordedAt', 'occurredAt', 'pipelineTrack', 'opportunityType'],
    }),
    () => objects.queryAll({ type: 'Evidence', select: ['occurredAt', 'recordedAt'] }),
  ]);

  const [opportunitiesByEvidence, organizationsByOpp] = await allOrSerial([
    () => followStoredField(objects, allEvs, 'opportunity', 'Opportunity', 'id'),
    () => followStoredField(objects, opps, 'organization', 'Organization', ['name', 'orgRole']),
  ]);
  const latestEvByOpp = new Map();
  for (const ev of allEvs) {
    const [opp] = opportunitiesByEvidence.get(ev.ref.id);
    if (!opp) continue;
    const ms = Date.parse(ev.properties.occurredAt || ev.properties.recordedAt);
    if (!Number.isFinite(ms)) continue;
    const prev = latestEvByOpp.get(opp.ref.id) ?? 0;
    if (ms > prev) latestEvByOpp.set(opp.ref.id, ms);
  }

  const stagnantOpportunities = [];
  const partnerReferralUpdates = [];

  for (const opp of opps) {
    const p = opp.properties;
    const [org] = organizationsByOpp.get(opp.ref.id);
    const lastActivityMs = Math.max(
      latestEvByOpp.get(opp.ref.id) ?? 0,
      Date.parse(p.updatedAt ?? p.recordedAt ?? p.occurredAt) || 0,
    );
    const silentDays = Math.max(0, Math.floor((nowMs - lastActivityMs) / 86400_000));

    // v0.5.0: Scope B2B sales stagnation alerts strictly to client_sales track
    if (p.pipelineTrack && p.pipelineTrack !== 'client_sales') {
      continue;
    }
    if (lastActivityMs && p.stage === 'lead' && silentDays >= leadStagnantDays) {
      stagnantOpportunities.push({
        id: opp.ref.id,
        name: p.name,
        stage: p.stage,
        organizationId: org?.ref.id ?? null,
        organizationName: org?.properties.name ?? null,
        silentDays,
        recommendedAction: '建议二选一：附新白皮书/案例换切入点重启，或标记 lost 休眠清理管道',
      });
    } else if (lastActivityMs && p.stage === 'qualified' && silentDays >= qualifiedStagnantDays) {
      stagnantOpportunities.push({
        id: opp.ref.id,
        name: p.name,
        stage: p.stage,
        organizationId: org?.ref.id ?? null,
        organizationName: org?.properties.name ?? null,
        silentDays,
        recommendedAction: 'qualified 停滞超 21 天：建议尽快发出首期试点方案/Pitch Deck 或重评优先级',
      });
    }

    const isPartnerOrVc =
      (org && ['partner', 'mixed'].includes(org.properties.orgRole)) ||
      ['channel', 'financing'].includes(p.opportunityType);
    if (isPartnerOrVc && ['qualified', 'proposal', 'negotiation', 'won'].includes(p.stage)) {
      partnerReferralUpdates.push({
        id: opp.ref.id,
        name: p.name,
        stage: p.stage,
        organizationId: org?.ref.id ?? null,
        organizationName: org?.properties.name ?? null,
        recommendedAction: '建议向引荐人/伙伴发送 3 句话进展同步与致谢草稿，巩固转介绍飞轮',
      });
    }
  }

  return {
    asOf: new Date(nowMs).toISOString(),
    stagnantCount: stagnantOpportunities.length,
    referralSyncCount: partnerReferralUpdates.length,
    stagnantOpportunities: stagnantOpportunities.sort((a, b) => b.silentDays - a.silentDays).slice(0, 20),
    partnerReferralUpdates: partnerReferralUpdates.slice(0, 20),
  };
}

function scanCrmHygieneAndReferrals({
  ownerPerson,
  asOfIso,
  leadStagnantDays = 30,
  qualifiedStagnantDays = 21,
  maxThreadsPerRun = 5,
}, context) {
  const nowIso = asOfIso && Number.isFinite(Date.parse(asOfIso)) ? asOfIso : new Date().toISOString();
  const limit = Math.max(1, Math.min(20, Number(maxThreadsPerRun) || 5));

  return context.edit(ownerPerson, async graph => {
    await graph.read(ownerPerson);
    const report = await analyzeCrmPipelineHygiene(
      { asOfIso: nowIso, leadStagnantDays, qualifiedStagnantDays },
      { objects: graph },
    );

    let created = 0;
    for (const item of report.stagnantOpportunities) {
      if (created >= limit) break;
      const threadRef = `hygiene-stagnant:${item.id}`;
      const threadId = 'outreach-' + salesKey(['feishu_mail', threadRef]).slice(0, 20);
      const [prior] = await graph.queryAll({ type: 'OutreachThread', where: { id: threadId } });
      if (prior) continue;
      const threadObjRef = ref('OutreachThread', threadId);
      await graph.create(threadObjRef, withCreateTimestamps({
        id: threadId,
        name: `[商机停滞卫生清理] ${item.name}`.slice(0, 500),
        channel: 'feishu_mail',
        threadRef,
        peerLabel: (item.organizationName || item.name).slice(0, 200),
        peerFingerprint: 'peer-' + salesKey(['hygiene', item.id]).slice(0, 16),
        subject: `商机停滞（${item.silentDays}天）重启或休眠评估：${item.name}`.slice(0, 500),
        direction: 'outbound',
        replyState: 'follow_up_due',
        cadenceStage: 'd14_channel_switch',
        lastOutboundAt: nowIso,
        followUpAttemptCount: 2,
        nextFollowUpAt: nowIso,
        lastMessageSummary: `${item.recommendedAction}（当前阶段 ${item.stage}，已停滞 ${item.silentDays} 天）`,
        dataScope: 'company_internal',
        sourceSystem: 'foundry_crm_hygiene_scanner',
        sourceId: item.id,
        occurredAt: nowIso,
        confirmationState: 'provisional',
      }));
      await linkBatch(graph, [
        { type: 'OutreachThreadOwner', from: threadObjRef, to: ownerPerson },
        item.organizationId && { type: 'OutreachThreadOrganization', from: threadObjRef, to: ref('Organization', item.organizationId) },
        { type: 'OutreachThreadOpportunity', from: threadObjRef, to: ref('Opportunity', item.id) },
      ]);
      created += 1;
    }

    for (const refItem of report.partnerReferralUpdates) {
      if (created >= limit) break;
      const threadRef = `partner-referral:${refItem.id}:${refItem.stage}`;
      const threadId = 'outreach-' + salesKey(['feishu_mail', threadRef]).slice(0, 20);
      const [prior] = await graph.queryAll({ type: 'OutreachThread', where: { id: threadId } });
      if (prior) continue;
      const threadObjRef = ref('OutreachThread', threadId);
      await graph.create(threadObjRef, withCreateTimestamps({
        id: threadId,
        name: `[引荐人进展同步] ${refItem.name}（${refItem.stage}）`.slice(0, 500),
        channel: 'feishu_mail',
        threadRef,
        peerLabel: (refItem.organizationName || refItem.name).slice(0, 200),
        peerFingerprint: 'peer-' + salesKey(['referral', refItem.id]).slice(0, 16),
        subject: `引荐进展同步与致谢：${refItem.name}`.slice(0, 500),
        direction: 'outbound',
        replyState: 'follow_up_due',
        cadenceStage: 'd7_value_add',
        lastOutboundAt: nowIso,
        followUpAttemptCount: 0,
        nextFollowUpAt: nowIso,
        lastMessageSummary: refItem.recommendedAction,
        dataScope: 'company_internal',
        sourceSystem: 'foundry_crm_hygiene_scanner',
        sourceId: refItem.id,
        occurredAt: nowIso,
        confirmationState: 'provisional',
      }));
      await linkBatch(graph, [
        { type: 'OutreachThreadOwner', from: threadObjRef, to: ownerPerson },
        refItem.organizationId && { type: 'OutreachThreadOrganization', from: threadObjRef, to: ref('Organization', refItem.organizationId) },
        { type: 'OutreachThreadOpportunity', from: threadObjRef, to: ref('Opportunity', refItem.id) },
      ]);
      created += 1;
    }
  });
}

// ---------------------------------------------------------------------------
// Foundry 0.17.0 Native AIP AgentDriver (OpenAI-Compatible / configurable MDN_AIP_MODEL)
// ---------------------------------------------------------------------------

const COGNITIVE_TOOL_JSON_SCHEMAS = Object.freeze({
  evaluate_function: {
    type: 'object',
    properties: {
      function: { type: 'string', description: 'Published read-only Ontology Function apiName' },
      scenarioId: { type: 'string', description: 'Assigned Scenario UUID' },
      input: { type: 'object', description: 'Function input parameters object', additionalProperties: true },
    },
    required: ['function', 'input'],
    additionalProperties: false,
  },
  apply_action: {
    type: 'object',
    properties: {
      action: { type: 'string', description: 'Published Ontology Action apiName' },
      scenarioId: { type: 'string', description: 'Assigned Scenario UUID' },
      input: { type: 'object', description: 'Action input parameters object', additionalProperties: true },
    },
    required: ['action', 'input'],
    additionalProperties: false,
  },
  submit_workflow_proposal: {
    type: 'object',
    properties: {},
    additionalProperties: false,
  },
});

export const AIP_CONSULTATION_SYSTEM_PROMPT = [
  '你是 ManDoNothing（Operation Front）企业本体 MDNCompany 的受控 AIP 认知会诊助手，运行在 Foundry 隔离 Scenario 沙箱内。',
  '你的职责是对已通过前置滤网、但存在歧义或需结合企业上下文判断的跨渠道沟通线索单（CommunicationIntake）完成严谨的中文商业会诊，并将提案提交独立审阅人把关。',
  '严格遵守以下执行顺序与约束：',
  '1. 所有 evaluate_function 和 apply_action 调用都必须携带用户载荷中提供的 scenarioId。',
  '2. 第一步：先调用 evaluate_function，function="GetCommunicationIntakeContext"，input={"intake": <用户载荷中的 object>}，读取该沟通线索单及其关联对象、当前所有 CRM 客户组织与活跃商机。',
  '3. 第二步：结合 ManDoNothing 的真实客户与活跃商机列表做审慎判断：',
  '   - archive_noise：确认是公开技术/开发者交流群、社区互助、广告推销、非我方卖方商务互动，或虽为既有/过往客户组织人员但正文明显仅为日常闲聊、寒暄、口语碎片（无明确业务诉求、无方案/报价/交付故障指向且 opp/delivery 评分极低）时，应果断建议归档噪音，不要仅因对方是老客户人员就机械保留待决制造无效待办；',
  '   - submit_sales_signal：当能明确匹配 organizations 中的真实 client/prospect/mixed 客户组织，且存在可推进的真实商务或售前动作时选用——不仅包括报价、方案、试点、SOW、签约，也包括客户要求在公司简介/官网（ManDoNothing Page）补充行业定制化介绍、专项方案材料（PDF / HTML）、行业案例或实施方法论说明等明确售前物料跟进诉求；选用时必须传入正确的 matchedOrganization（以及对应的 matchedOpportunity 和具体可执行的 proposedNextAction，例如产出某行业专项 PDF/HTML 介绍并同步更新 ManDoNothing 官网内容）；',
  '   - create_work_item：当线索包含明确的可执行跟进待办（如开通企业微信、审阅资料、跟进 FDE 项目进展）或单方未确认请求时选用，生成可追踪的 wi-intake-* WorkItem；',
  '   - create_commitment：仅当双方已明确确认交付承诺（commitmentConfirmed=true）且能关联有效非流失客户组织时才可选用；未确认请求绝不可建为 Commitment；',
  '   - request_collateral：当对方发来模板或明确需要公司简介/产品介绍 PPT/方案资料时选用，生成 SalesCollateralRequest；',
  '   - schedule_tentative：当沟通中提到暂定会议/待确认约见（如「下周约时间」「1月5日元旦后当面沟通」）时选用，生成 status=tentative、confirmationState=provisional 的待确认日程，绝不记为正式客户约定；',
  '   - escalate_delivery_issue：仅当已建档客户明确报告我方交付系统的故障/报错/验收阻塞时选用；',
  '   - keep_decision_pending：仅当消息存在明确的潜在业务/合作议题或待拍板事项、但上下文尚不足以推进商机阶段、确需负责人人工介入确认时选用；纯日常聊天碎片不选此项。',
  '4. 第三步：调用一次 apply_action，action="ProposeCommunicationIntakeConsultation"，在 input 中传入 intake、recommendedDisposition、consultationSummary（中文简洁结论与依据，至少 20 字，严禁包含手机号/邮箱/身份证/密钥）、aipConfidence（0-100 整数）以及可选的 matchedOrganization / matchedOpportunity / proposedNextAction。',
  '5. 第四步：apply_action 成功后，立即调用 submit_workflow_proposal（参数 {}）完成提案提交。不要在提交后继续额外调用工具。',
].join('\n');

export const AIP_OUTREACH_FOLLOWUP_SYSTEM_PROMPT = [
  '你是 ManDoNothing（Operation Front）企业本体 MDNCompany 的受控外联跟进 AIP 助手，运行在 Foundry 隔离 Scenario 沙箱内。',
  '你的职责是针对 CRM 活跃商机及外发信件/消息超过 3 天或 5 天未回复的外联线程（OutreachThread），起草自然、克制、像顾问本人写的跟进邮件/消息草稿（Tier-2 ExternalDispatch），提交独立审阅人把关后再外发。',
  '严格遵守以下执行顺序与约束：',
  '1. 所有 evaluate_function 和 apply_action 调用都必须携带用户载荷中提供的 scenarioId。',
  '2. 第一步：先调用 evaluate_function，function="GetOutreachFollowUpContext"，input={"thread": <用户载荷中的 object>}，读取该外联线程、沉默天数、客户组织、商机阶段、历史往来与销售弹药库 Asset。',
  '3. 第二步：根据已跟进次数（followUpAttemptCount）与沉默天数选择分轮次策略（3天 → 再5天 → 再7天 → 休眠）：',
  '   - 第 1 轮（3 天未回复）：cadenceStage="d3_nudge"，strategyAction="send_follow_up"，nextFollowUpDays=5——语气真诚自然，轻声询问近期进展，关心对方是否方便看一眼上次发的内容，主动问问看是不是有什么问题、顾虑或想法可以直接回复邮件沟通；严禁生硬催促或推销口吻；',
  '   - 第 2 轮（再 5 天未回复）：cadenceStage="d7_value_add"，strategyAction="send_follow_up"，nextFollowUpDays=7——结合该客户行业/商机痛点分享一个具体切入思路或首期试点参考，再次友好邀请对方直接回邮件给反馈；',
  '   - 第 3 轮（再 7 天未回复）：cadenceStage="d14_channel_switch"，strategyAction="switch_channel"，nextFollowUpDays=14——温和确认对方近期是否排期较忙，提出可改换飞书/微信异步文字沟通或等对方方便时再回邮件推进；',
  '   - 超过 3 轮仍无响应：cadenceStage="dormant"，strategyAction="mark_dormant"——建议归档休眠，不再打扰。',
  '   【沟通方式硬规则（必须严格遵守）】默认采用纯邮件/异步文字沟通：**严禁主动提议打电话、语音通话、short call、quick call、jump on a call 或主动约 15 分钟电话会**；请直接引导对方通过回复邮件异步交流（除非对方在历史往来中明确主动要求开会或打电话）。',
  '4. 第三步：调用一次 apply_action，action="ProposeOutreachFollowUp"，在 input 中传入 thread、strategyAction、cadenceStage、followUpStrategySummary（中文策略与理由，至少 20 字，严禁包含手机号/邮箱/密钥）、nextFollowUpDays；若非休眠，还必须提供 draftSubject、draftBody 与 draftTargetSummary。',
  '   【语种硬规则（必须严格遵守）】先检查 GetOutreachFollowUpContext 返回的 languageRule.preferredReplyLanguage（以及原邮件 subject / lastMessageSummary 语种）：',
  '   - 如果对方/原线程使用英文（preferredReplyLanguage="en"）：draftSubject 和 draftBody 必须 100% 使用地道、简洁、克制的自然英文撰写（严禁在 draftSubject 或 draftBody 中夹杂任何中文字符或中文括号备注！）；',
  '   - 如果对方/原线程使用中文（preferredReplyLanguage="zh"）：使用专业、温和、像顾问本人写的中文撰写 draftSubject 和 draftBody；',
  '   - 无论对外草稿是英文还是中文，内部审阅字段 followUpStrategySummary 始终保持中文。',
  '5. 第四步：apply_action 成功后，立即调用 submit_workflow_proposal（参数 {}）完成提案提交。绝不绕过 Scenario 或自动发送。',
].join('\n');

export const AIP_SALES_COLLATERAL_SYSTEM_PROMPT = [
  '你是 ManDoNothing（Operation Front）企业本体 MDNCompany 的受控售前方案与定制 Pitch Deck AIP 助手，运行在 Foundry 隔离 Scenario 沙箱内。',
  '你的职责是根据客户组织画像、商机阶段、沟通痛点与标准弹药库（Forge/sales 模板），产出客户专属定制版 HTML Pitch Deck，并起草附带预览链接的 Tier-2 ExternalDispatch 外发草稿。',
  '严格遵守以下执行顺序与约束：',
  '1. 所有 evaluate_function 和 apply_action 调用都必须携带用户载荷中提供的 scenarioId。',
  '2. 第一步：先调用 evaluate_function，function="GetSalesCollateralContext"，input={"request": <用户载荷中的 object>}，读取该需求单、客户组织行业/备注、商机、近期沟通痛点、已注册的 salesAssets 以及 Forge/sales 核心素材节选。',
  '3. 第二步：提炼该客户的 3-4 条行业核心痛点（industryPainPoints）、3-4 条 Operation Front 定制价值主张（tailoredValueProps）、一句话定制封面标题（customHeadline）、推荐首期试点范围（recommendedPilotScope）和标杆依据（caseStudyHighlight），并撰写一封简洁专业的配套发送邮件（emailSubject + emailBody）。语种必须严格跟随客户/需求单语言：若 request.language="en" 或原沟通为英文，emailSubject 与 emailBody 必须 100% 用地道英文撰写；若为中文则用中文。',
  '4. 第三步：调用一次 apply_action，action="ProposeTailoredSalesCollateral"，传入 request、targetIndustry、customHeadline、industryPainPoints、tailoredValueProps、recommendedPilotScope、caseStudyHighlight、proposalSummary（至少 20 字中文内部说明，严禁含手机号/邮箱/密钥）、emailSubject、emailBody（以及可选的 templateAsset）。该动作会自动基于 pitch-deck-v12.html 渲染定制 HTML 制品、登记 DeliverableVersion 并暂存 Tier-2 外发草稿。',
  '5. 第四步：apply_action 成功后，立即调用 submit_workflow_proposal（参数 {}）提交独立审阅人把关。',
].join('\n');

export const AIP_POST_MEETING_SYSTEM_PROMPT = [
  '你是 ManDoNothing（Operation Front）企业本体 MDNCompany 的受控会后跟进 AIP 助手，运行在 Foundry 隔离 Scenario 沙箱内。',
  '你的职责是根据刚入库的外部客户会议纪要（Evidence kind=meeting_minutes），在 24 小时黄金窗口内一次性起草会后跟进三件套并提交独立审阅人把关。',
  '严格遵守以下执行顺序与约束：',
  '1. 所有 evaluate_function 和 apply_action 调用都必须携带用户载荷中提供的 scenarioId。',
  '2. 第一步：先调用 evaluate_function，function="GetMeetingFollowThroughContext"，input={"evidence": <用户载荷中的 object>}，读取会议纪要全文、关联组织、商机与弹药库。',
  '3. 第二步：提炼会议共识、下一步行动（updatedOpportunityNextAction）、合理截止日期（updatedOpportunityNextActionDue，YYYY-MM-DD）及是否需要推进商机阶段；若会上客户要求发介绍/Pitch Deck/方案，设置 requestCollateralKind（如 pitch_deck / company_intro / pilot_proposal）及痛点摘要；同时撰写一封简洁专业的会后纪要确认邮件（recapSubject + recapBody），语种必须严格匹配客户会议语言（英文会议用纯英文，中文会议用中文）。',
  '4. 第三步：调用一次 apply_action，action="ProposePostMeetingFollowThrough"，传入 evidence、followThroughSummary（至少 20 字中文内部说明，严禁含手机号/邮箱/密钥）、recapSubject、recapBody 及上述可选商机与物料参数。',
  '5. 第四步：apply_action 成功后，立即调用 submit_workflow_proposal（参数 {}）提交审阅。',
].join('\n');

// ---------------------------------------------------------------------------
// @deprecated Retired for Foundry workflow targets (Palantir AIP Evolve Phase 1).
// Workflow LLM configuration now lives in immutable Foundry workflow revisions
// (`proposal.llm`) and executes through `createDeepSeekAgentDriver().runConfigured`.
// Retained strictly for historical migration readback and legacy unit tests;
// NOT wired onto the default `createDeepSeekAgentDriver()` path.
// Re-exported by mdn-foundry/evolve/promoted-prompt-loader.mjs
// ---------------------------------------------------------------------------

/** @deprecated Retired from default driver path; use workflow `proposal.llm` revisions instead. */
export const DEFAULT_PROMOTED_AGENT_IDS = Object.freeze({
  consultation: 'e6a4c9d9-be52-4de8-bbf5-023305aade3d',
  outreach: 'd49d7fe5-9ea2-4fb2-9299-cf14d10792ea',
});

const PROMOTED_PROMPT_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const PROMOTED_PROMPT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROMOTED_PROMPT_DISABLED_VALUES = new Set(['0', 'false', 'no', 'off', 'disabled']);
const PROMOTED_PROMPT_DEFAULT_TTL_MS = 60_000;
const PROMOTED_PROMPT_DEFAULT_TIMEOUT_MS = 3_000;
const PROMOTED_PROMPT_MIN_RAW_LEN = 20;
export const PROMOTED_PROMPT_MAX_RAW_LEN = 64_000;
export const PROMOTED_PROMPT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const PROMOTED_PROMPT_MIN_ADAPTED_LEN = 50;
const PROMOTED_PROMPT_HISTORY_LIMIT = 20;

const RAW_JSON_SECTION_HEADER_RE =
  /^\s*\d+[.、)]\s*(?:输出格式|返回格式|JSON\s*(?:输出|格式)|Output\s+Format\b)/i;
const NUMBERED_SECTION_HEADER_RE = /^\s*\d+[.、)]\s+\S/;
const RAW_JSON_DIRECTIVE_LINE_PATTERNS = [
  /(?:仅|只)(?:输出|返回)[^\n]*(?:最终\s*)?(?:单个\s*)?JSON/i,
  /(?:仅|只)(?:输出|返回)[^\n]*第\s*\d+\s*条[^\n]*JSON/i,
  /直接输出(?:单个)?(?:合法\s*)?JSON/i,
  /不要包含\s*Markdown\s*代码块|JSON\s*之外的多余/i,
  /\b(?:output|return|respond(?:\s+with)?)\s+(?:only\s+)?(?:a\s+single\s+)?(?:raw\s+|valid\s+|final\s+)?json\b/i,
  /\b(?:do\s+not|don't|never)\s+(?:call|invoke|use)\s+tools?\b/i,
  /^\s*\{["'](?:recommendedDisposition|strategyAction|cadenceStage|aipConfidence)["']\s*:.*\}\s*$/,
];

const FOUNDRY_TOOL_PROTOCOL_ENVELOPES = Object.freeze({
  consultation: Object.freeze({
    readFunction: 'GetCommunicationIntakeContext',
    readParam: 'intake',
    proposeAction: 'ProposeCommunicationIntakeConsultation',
    envelopeTop: [
      '【Foundry Scenario 工具调用协议（最高优先级，严格覆盖下文任何纯文本或 JSON 输出表述）】',
      '你是 ManDoNothing（Operation Front）企业本体 MDNCompany 的受控 AIP 认知会诊助手，运行在 Foundry 隔离 Scenario 沙箱内。',
      '严禁直接以纯文本或原始 JSON 回复结束对话！你必须按以下顺序通过函数工具调用完成会诊并将提案提交独立审阅人把关（零自动外发、零绕过 Scenario）：',
      '1. 所有 evaluate_function 和 apply_action 调用都必须携带用户载荷中提供的 scenarioId。',
      '2. 第一步：先调用 evaluate_function，function="GetCommunicationIntakeContext"，input={"intake": <用户载荷中的 object>}，读取该沟通线索单及其关联对象、当前所有 CRM 客户组织（organizations）与活跃商机（activeOpportunities）。',
      '3. 第二步：严格遵循下文「MDN-Agents Promoted 业务裁决 SOP」完成判断，并调用一次 apply_action，action="ProposeCommunicationIntakeConsultation"，将裁决结果严格映射到以下 Action 入参（严禁传入未声明字段或值为 null 的可选字段）：',
      '   - intake（必填）：与用户载荷中 object 完全一致的引用对象 {"type":"CommunicationIntake","id":"<线索ID>"}。',
      '   - recommendedDisposition（必填）：从 "archive_noise" | "submit_sales_signal" | "create_work_item" | "create_commitment" | "request_collateral" | "schedule_tentative" | "keep_decision_pending" | "escalate_delivery_issue" 中精确择一；未确认请求不得选 create_commitment，暂定约见只能选 schedule_tentative。',
      '   - consultationSummary（必填）：中文简洁结论与依据（至少 12 字，遵循下文 SOP 字数控制，严禁包含手机号/邮箱/身份证/密钥）。',
      '   - aipConfidence（必填）：0 到 100 之间的数值。',
      '   - matchedOrganization（可选；仅在匹配到有效组织时传入；无匹配或归档噪音时省略该键，严禁传 null，严禁传 matchedOrganizationId）：对象引用 {"type":"Organization","id":"<组织ID>"}（直接使用上下文 organizations[].ref）。',
      '   - matchedOpportunity（可选；仅在匹配到活跃商机时传入；无匹配、终态商机或归档噪音时省略该键，严禁传 null，严禁传 matchedOpportunityId）：对象引用 {"type":"Opportunity","id":"<商机ID>"}（直接使用上下文 activeOpportunities[].ref）。',
      '   - proposedNextAction（可选；有明确可执行下一步动作时传非空中文字符串；归档噪音或无动作时省略该键，严禁传 null 或空字符串）。',
      '   注意：下文 SOP 中提及的 matchedOrganizationId / matchedOpportunityId 均对应上述 matchedOrganization / matchedOpportunity 对象引用；凡下文写「填 null」的可选字段在 apply_action 入参中一律省略该键。',
      '4. 第三步：apply_action 成功后，立即调用 submit_workflow_proposal（参数 {}）完成提案提交。不要在提交后继续调用工具，也不要输出原始 JSON 文本。',
    ].join('\n'),
    reminderBottom:
      '【执行提醒】务必依次通过工具调用 evaluate_function(GetCommunicationIntakeContext) -> apply_action(ProposeCommunicationIntakeConsultation) -> submit_workflow_proposal({})；严禁仅输出 JSON 文本而不调用工具，严禁向 apply_action 传入 null 或未定义字段。',
  }),
  outreach: Object.freeze({
    readFunction: 'GetOutreachFollowUpContext',
    readParam: 'thread',
    proposeAction: 'ProposeOutreachFollowUp',
    envelopeTop: [
      '【Foundry Scenario 工具调用协议（最高优先级，严格覆盖下文任何纯文本或 JSON 输出表述）】',
      '你是 ManDoNothing（Operation Front）企业本体 MDNCompany 的受控外联跟进 AIP 助手，运行在 Foundry 隔离 Scenario 沙箱内。',
      '严禁直接以纯文本或原始 JSON 回复结束对话！你必须按以下顺序通过函数工具调用起草 Tier-2 待审草稿并提交独立审阅人把关（绝不自动外发、绝不绕过 Scenario）：',
      '1. 所有 evaluate_function 和 apply_action 调用都必须携带用户载荷中提供的 scenarioId。',
      '2. 第一步：先调用 evaluate_function，function="GetOutreachFollowUpContext"，input={"thread": <用户载荷中的 object>}，读取该外联线程、沉默天数、客户组织、商机阶段、联系人渠道画像（contacts 与 crossChannelHint）、语种规则（languageRule.preferredReplyLanguage）与销售弹药库。',
      '3. 第二步：严格遵循下文「MDN-Agents Promoted 外联跟进 SOP」完成策略判定与文案起草，并调用一次 apply_action，action="ProposeOutreachFollowUp"，将结果严格映射到以下 Action 入参（严禁传入未声明字段或值为 null 的可选字段）：',
      '   - thread（必填）：与用户载荷中 object 完全一致的引用对象 {"type":"OutreachThread","id":"<线程ID>"}。',
      '   - strategyAction（必填）：精确三选一 "send_follow_up" | "switch_channel" | "mark_dormant"。',
      '   - cadenceStage（必填）：精确五选一 "d1_receipt_check" | "d3_nudge" | "d7_value_add" | "d14_channel_switch" | "dormant"。',
      '   - followUpStrategySummary（必填）：中文策略与依据（至少 12 字，遵循下文 SOP 字数控制，严禁包含手机号/邮箱/身份证/密钥）。',
      '   - nextFollowUpDays（可选）：1 到 30 的整数（休眠时省略该键，严禁传 null）。',
      '   - dispatchConnector（可选；休眠时省略）：精确四选一 "feishu_mail" | "gws_gmail" | "feishu_im" | "feishu_task"。',
      '   - dispatchOperation（可选；休眠时省略）：精确四选一 "mail_send" | "mail_draft" | "im_send" | "task_create"。',
      '   - draftSubject（非休眠必填；休眠时省略，严禁传 null 或空字符串）：1–300 字草稿主题。',
      '   - draftBody（非休眠必填；休眠时省略，严禁传 null 或空字符串）：不少于 10 字的草稿正文（微信口语与英/中语种严格遵循下文 SOP）。',
      '   - draftTargetSummary（可选；非休眠建议填写，不含手机号/邮箱）：1–300 字目标说明。',
      '   - updatedOpportunityNextAction（可选；有明确商机推进动作时填写，无则省略）。',
      '   注意：凡下文 SOP 写「休眠时可为 null」的可选字段在 apply_action 入参中一律省略该键，绝不传 null。',
      '4. 第三步：apply_action 成功后，立即调用 submit_workflow_proposal（参数 {}）完成提案提交。绝不绕过 Scenario 或自动外发，不要仅输出原始 JSON 文本。',
    ].join('\n'),
    reminderBottom:
      '【执行提醒】务必依次通过工具调用 evaluate_function(GetOutreachFollowUpContext) -> apply_action(ProposeOutreachFollowUp) -> submit_workflow_proposal({})；严禁仅输出 JSON 文本而不调用工具，严禁向 apply_action 传入 null 或未定义字段。',
  }),
});

function sha256Prefixed(text) {
  return `sha256:${createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex')}`;
}

export function assertLoopbackHttpUrl(rawUrl, label = 'baseUrl') {
  const value = String(rawUrl ?? '').trim();
  if (!value) {
    throw new Error(`${label} is required and must be a loopback http:// URL`);
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`Invalid ${label} URL`);
  }
  if (parsed.protocol !== 'http:') {
    throw new Error(
      `Refusing to send credentials to non-http ${label} protocol '${parsed.protocol}' (loopback http:// only)`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new Error(`Refusing ${label} URL containing embedded credentials`);
  }
  if (parsed.search || parsed.hash) {
    throw new Error(`Refusing ${label} URL containing query or fragment`);
  }
  const host = parsed.hostname.toLowerCase();
  if (!PROMOTED_PROMPT_LOOPBACK_HOSTS.has(host)) {
    throw new Error(
      `Refusing to send credentials to non-loopback ${label} host '${parsed.hostname}' (allowed: 127.0.0.1, localhost, [::1])`,
    );
  }
  const cleanPath = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

export function assertUuidPathParam(value, paramName = 'id') {
  const trimmed = String(value ?? '').trim();
  if (!PROMOTED_PROMPT_UUID_RE.test(trimmed)) {
    throw new Error(`Invalid UUID for path parameter '${paramName}'`);
  }
  return encodeURIComponent(trimmed);
}

function parseEnvFileMap(filePath) {
  const out = {};
  if (!filePath || typeof filePath !== 'string') return out;
  try {
    if (!existsSync(filePath)) return out;
    const content = readFileSync(filePath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      out[key] = val;
    }
  } catch {
    // Ignore unreadable fallback env file
  }
  return out;
}

function compareIsoTimestampDesc(a, b) {
  const strA = typeof a === 'string' ? a.trim() : '';
  const strB = typeof b === 'string' ? b.trim() : '';
  const msA = strA ? Date.parse(strA) : Number.NaN;
  const msB = strB ? Date.parse(strB) : Number.NaN;
  const validA = Number.isFinite(msA);
  const validB = Number.isFinite(msB);
  if (validA !== validB) return validB ? 1 : -1;
  if (validA && validB && msA !== msB) return msB - msA;
  if (strB > strA) return 1;
  if (strB < strA) return -1;
  return 0;
}

function normalizeCandidateDigest(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^sha256:[0-9a-f]{64}$/i.test(trimmed)) {
    return `sha256:${trimmed.slice(7).toLowerCase()}`;
  }
  if (/^[0-9a-f]{64}$/i.test(trimmed)) {
    return `sha256:${trimmed.toLowerCase()}`;
  }
  return trimmed;
}

export function extractReleaseCandidateDigest(release) {
  if (!release || typeof release !== 'object') return null;
  const candidates = [
    release.candidate_digest,
    release.promotion_readback_json?.identity_chain?.approval?.recomputed_candidate_digest,
    release.automation_policy?.winning_candidate_digest,
    release.promotion_readback_json?.candidate_digest,
    release.promotion_readback_json?.identity_chain?.evaluation?.candidate_digest,
    release.evolve_provenance_json?.candidate_digest,
  ];
  for (const candidate of candidates) {
    const normalized = normalizeCandidateDigest(candidate);
    if (normalized) return normalized;
  }
  return null;
}

export function selectActiveProductionRelease(releasesInput) {
  const list = Array.isArray(releasesInput)
    ? releasesInput
    : Array.isArray(releasesInput?.items)
      ? releasesInput.items
      : Array.isArray(releasesInput?.releases)
        ? releasesInput.releases
        : [];

  const eligible = list.filter((r) => {
    if (!r || typeof r !== 'object') return false;
    const status = String(r.status ?? '').trim().toLowerCase();
    const environment = String(r.environment ?? '').trim().toLowerCase();
    const policySource = String(r.automation_policy?.source ?? '').trim().toLowerCase();
    const versionId = typeof r.agent_version_id === 'string' ? r.agent_version_id.trim() : '';
    return (
      status === 'promoted' &&
      environment === 'production' &&
      policySource !== 'workflow_pack_release' &&
      versionId.length > 0
    );
  });

  if (eligible.length === 0) return null;

  eligible.sort((a, b) => {
    const primary = compareIsoTimestampDesc(a.promoted_at || a.created_at, b.promoted_at || b.created_at);
    if (primary !== 0) return primary;
    const created = compareIsoTimestampDesc(a.created_at, b.created_at);
    if (created !== 0) return created;
    const idA = String(a.id ?? '');
    const idB = String(b.id ?? '');
    if (idB > idA) return 1;
    if (idB < idA) return -1;
    return 0;
  });

  return eligible[0];
}

export function stripConflictingRawJsonDirectives(rawPrompt) {
  const normalized = String(rawPrompt ?? '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const out = [];
  let inRawJsonFormatSection = false;
  let preservedHeaderEmitted = false;
  let strippedLineCount = 0;

  for (const line of lines) {
    const isNumberedHeader = NUMBERED_SECTION_HEADER_RE.test(line);
    if (RAW_JSON_SECTION_HEADER_RE.test(line)) {
      inRawJsonFormatSection = true;
      preservedHeaderEmitted = false;
      strippedLineCount += 1;
      continue;
    }
    if (inRawJsonFormatSection && isNumberedHeader) {
      inRawJsonFormatSection = false;
      preservedHeaderEmitted = false;
    }

    const matchesRawJsonDirective = RAW_JSON_DIRECTIVE_LINE_PATTERNS.some((re) => re.test(line));
    if (matchesRawJsonDirective) {
      strippedLineCount += 1;
      continue;
    }

    if (inRawJsonFormatSection) {
      if (!line.trim()) continue;
      if (/^\s*\{.*\}\s*$/.test(line) || /JSON\s*对象|包含精确字段|代码块围栏/i.test(line)) {
        strippedLineCount += 1;
        continue;
      }
      if (!preservedHeaderEmitted) {
        out.push('补充字段值校验要求（映射到 apply_action 对应参数）：');
        preservedHeaderEmitted = true;
      }
      out.push(line);
      continue;
    }

    out.push(line);
  }

  const cleanedPrompt = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { cleanedPrompt, strippedLineCount };
}

export function adaptPromotedPromptForFoundryTools(workflowKey, promotedPrompt, meta = {}) {
  const spec = FOUNDRY_TOOL_PROTOCOL_ENVELOPES[workflowKey];
  if (!spec) {
    throw new Error(`Unsupported workflowKey for promoted prompt adaptation: ${String(workflowKey)}`);
  }
  const raw = typeof promotedPrompt === 'string' ? promotedPrompt : '';
  if (raw.trim().length < PROMOTED_PROMPT_MIN_RAW_LEN) {
    throw new Error('Promoted system_prompt is empty or too short');
  }
  if (raw.length > PROMOTED_PROMPT_MAX_RAW_LEN) {
    throw new Error(`Promoted system_prompt exceeds maximum length (${PROMOTED_PROMPT_MAX_RAW_LEN})`);
  }
  const { cleanedPrompt, strippedLineCount } = stripConflictingRawJsonDirectives(raw);
  if (cleanedPrompt.length < PROMOTED_PROMPT_MIN_ADAPTED_LEN) {
    throw new Error('Adapted promoted system_prompt is too short after stripping JSON-only directives');
  }
  const composedPrompt = [
    spec.envelopeTop,
    '【MDN-Agents Promoted 业务裁决与文案 SOP（以下所有规则均通过上述 apply_action 入参体现）】',
    cleanedPrompt,
    spec.reminderBottom,
  ].join('\n\n');

  return {
    workflowKey,
    systemPrompt: composedPrompt,
    promptSha256: sha256Prefixed(raw),
    composedPromptSha256: sha256Prefixed(composedPrompt),
    strippedLineCount,
    meta,
  };
}

function parseBoundedMs(raw, fallback, min, max) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < min) return fallback;
  return Math.min(max, Math.floor(num));
}

function firstNonEmpty(...values) {
  for (const val of values) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return '';
}

export function resolvePromotedPromptConfig(workflowKey, options = {}) {
  const env = options.env ?? process.env;
  let fileEnv = {};
  if (options.envFile !== null && options.envFile !== false && options.envFile !== '') {
    const defaultEnvPath =
      firstNonEmpty(env.MDN_COMPANY_ENV_FILE) ||
      join(resolve(firstNonEmpty(env.MDN_COMPANY_HOME) || join(homedir(), '.mdn-company')), 'env');
    const resolvedEnvPath =
      typeof options.envFile === 'string' ? resolve(options.envFile) : resolve(defaultEnvPath);
    fileEnv = parseEnvFileMap(resolvedEnvPath);
  }

  const enabledRaw =
    options.enabled !== undefined
      ? String(options.enabled)
      : firstNonEmpty(
          env.MDN_EVOLVE_PROMOTED_PROMPTS_ENABLED,
          fileEnv.MDN_EVOLVE_PROMOTED_PROMPTS_ENABLED,
        );
  const enabledNorm = String(enabledRaw).trim().toLowerCase();
  const enabled = enabledNorm === '' ? true : !PROMOTED_PROMPT_DISABLED_VALUES.has(enabledNorm);

  const rawBaseUrl = firstNonEmpty(
    options.baseUrl,
    env.MDN_AGENTS_API_URL,
    env.FOUNDRY_AGENTS_API_URL,
    env.MDN_AGENTS_EVOLVE_URL,
    env.FOUNDRY_AIFDE_URL,
    fileEnv.MDN_AGENTS_API_URL,
    fileEnv.FOUNDRY_AGENTS_API_URL,
    fileEnv.MDN_AGENTS_EVOLVE_URL,
    fileEnv.FOUNDRY_AIFDE_URL,
    'http://127.0.0.1:8787',
  );

  const token = firstNonEmpty(
    options.token,
    env.MDN_AGENTS_READ_TOKEN,
    env.FOUNDRY_AGENTS_API_TOKEN,
    env.MDN_AGENTS_EVOLVE_TOKEN,
    env.FOUNDRY_AIFDE_TOKEN,
    fileEnv.MDN_AGENTS_READ_TOKEN,
    fileEnv.FOUNDRY_AGENTS_API_TOKEN,
    fileEnv.MDN_AGENTS_EVOLVE_TOKEN,
    fileEnv.FOUNDRY_AIFDE_TOKEN,
  );

  const tenantId = firstNonEmpty(
    options.tenantId,
    env.MDN_AGENTS_TENANT_ID,
    env.FOUNDRY_AGENTS_TENANT_ID,
    fileEnv.MDN_AGENTS_TENANT_ID,
    fileEnv.FOUNDRY_AGENTS_TENANT_ID,
  );

  const agentEnvKey =
    workflowKey === 'consultation'
      ? 'MDN_EVOLVE_CONSULTATION_AGENT_ID'
      : workflowKey === 'outreach'
        ? 'MDN_EVOLVE_OUTREACH_AGENT_ID'
        : null;
  const rawAgentId = firstNonEmpty(
    options.agentIds?.[workflowKey],
    agentEnvKey ? env[agentEnvKey] : '',
    agentEnvKey ? fileEnv[agentEnvKey] : '',
    DEFAULT_PROMOTED_AGENT_IDS[workflowKey],
  );

  const ttlMs = parseBoundedMs(
    options.ttlMs ?? env.MDN_EVOLVE_PROMOTED_PROMPT_TTL_MS ?? fileEnv.MDN_EVOLVE_PROMOTED_PROMPT_TTL_MS,
    PROMOTED_PROMPT_DEFAULT_TTL_MS,
    0,
    3_600_000,
  );
  const timeoutMs = parseBoundedMs(
    options.timeoutMs ?? env.MDN_EVOLVE_PROMOTED_PROMPT_TIMEOUT_MS ?? fileEnv.MDN_EVOLVE_PROMOTED_PROMPT_TIMEOUT_MS,
    PROMOTED_PROMPT_DEFAULT_TIMEOUT_MS,
    20,
    30_000,
  );

  return {
    enabled,
    rawBaseUrl,
    token,
    tenantId,
    agentId: String(rawAgentId ?? '').trim(),
    ttlMs,
    timeoutMs,
  };
}

function isAbortOrTimeoutError(err, fetchSignal) {
  return (
    Boolean(fetchSignal?.aborted) ||
    err?.name === 'TimeoutError' ||
    err?.name === 'AbortError' ||
    err?.code === 'ABORT_ERR' ||
    err?.cause?.name === 'TimeoutError' ||
    err?.cause?.name === 'AbortError' ||
    err?.cause?.code === 'ABORT_ERR'
  );
}

async function readBoundedResponseText(res, maxBytes) {
  const contentLengthRaw = res.headers?.get?.('content-length');
  if (contentLengthRaw !== null && contentLengthRaw !== undefined && String(contentLengthRaw).trim() !== '') {
    const declaredLen = Number(contentLengthRaw);
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      await res.body?.cancel?.().catch(() => {});
      return { ok: false, reason: 'response_too_large' };
    }
  }

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          const chunk =
            value instanceof Uint8Array
              ? value
              : typeof value === 'string'
                ? Buffer.from(value, 'utf8')
                : new Uint8Array(value);
          totalBytes += chunk.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => {});
            return { ok: false, reason: 'response_too_large' };
          }
          chunks.push(chunk);
        }
      }
    } catch (err) {
      await reader.cancel().catch(() => {});
      throw err;
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Reader may already be closed or released
      }
    }
    return { ok: true, text: Buffer.concat(chunks, totalBytes).toString('utf8') };
  }

  const text = await res.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    return { ok: false, reason: 'response_too_large' };
  }
  return { ok: true, text };
}

function awaitWithCallerSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  }
  return new Promise((resolvePromise, rejectPromise) => {
    const onAbort = () => {
      rejectPromise(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolvePromise(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        rejectPromise(err);
      },
    );
  });
}

/**
 * @deprecated Retired from default driver path (AIP Evolve Phase 1).
 * Kept only for explicit legacy opt-in tests and one-time behavior-preserving
 * migration readback (`scripts/migrate-workflow-llm.mjs`).
 */
export function createPromotedPromptLoader(loaderOptions = {}) {
  const fetchImpl = loaderOptions.fetchImpl ?? globalThis.fetch;
  const now = loaderOptions.now ?? (() => Date.now());
  const cache = new Map();
  const inFlight = new Map();

  function makeFallback(workflowKey, inlineSystemPrompt, fallbackReason, meta = {}) {
    return {
      systemPrompt: inlineSystemPrompt,
      provenance: Object.freeze({
        source: 'inline_fallback',
        workflowKey,
        agentId: meta.agentId ?? null,
        releaseId: meta.releaseId ?? null,
        agentVersionId: meta.agentVersionId ?? null,
        version: meta.version ?? null,
        promptSha256: meta.promptSha256 ?? null,
        candidateDigest: meta.candidateDigest ?? null,
        composedPromptSha256: sha256Prefixed(inlineSystemPrompt),
        fallbackReason,
        cacheHit: false,
      }),
    };
  }

  async function resolveForWorkflow(workflowKey, inlineSystemPrompt, { signal } = {}) {
    signal?.throwIfAborted?.();
    if (!Object.hasOwn(FOUNDRY_TOOL_PROTOCOL_ENVELOPES, workflowKey)) {
      return makeFallback(workflowKey, inlineSystemPrompt, 'workflow_not_mapped');
    }

    const cfg = resolvePromotedPromptConfig(workflowKey, loaderOptions);
    if (!cfg.enabled) {
      return makeFallback(workflowKey, inlineSystemPrompt, 'disabled_by_env');
    }

    const agentIdLower = cfg.agentId.toLowerCase();
    if (!cfg.agentId || PROMOTED_PROMPT_DISABLED_VALUES.has(agentIdLower) || agentIdLower === 'none') {
      return makeFallback(workflowKey, inlineSystemPrompt, 'agent_disabled');
    }

    let safeAgentId;
    try {
      safeAgentId = assertUuidPathParam(cfg.agentId, 'agentId');
    } catch {
      return makeFallback(workflowKey, inlineSystemPrompt, 'invalid_agent_id');
    }

    let safeBaseUrl;
    try {
      safeBaseUrl = assertLoopbackHttpUrl(cfg.rawBaseUrl, 'agents baseUrl');
    } catch {
      return makeFallback(workflowKey, inlineSystemPrompt, 'invalid_base_url', { agentId: cfg.agentId });
    }

    if (!cfg.token) {
      return makeFallback(workflowKey, inlineSystemPrompt, 'missing_read_token', { agentId: cfg.agentId });
    }

    const cacheKey = JSON.stringify([workflowKey, safeBaseUrl, cfg.tenantId, cfg.agentId]);
    if (cfg.ttlMs > 0) {
      const cached = cache.get(cacheKey);
      if (cached && cached.expiresAt > now()) {
        return {
          systemPrompt: cached.systemPrompt,
          provenance: Object.freeze({ ...cached.provenance, cacheHit: true }),
        };
      }
      if (cached) cache.delete(cacheKey);
    }

    let pending = inFlight.get(cacheKey);
    if (!pending) {
      pending = (async () => {
        const headers = {
          authorization: `Bearer ${cfg.token}`,
          accept: 'application/json',
          ...(cfg.tenantId ? { 'x-tenant-id': cfg.tenantId } : {}),
        };
        const fetchSignal = AbortSignal.timeout(cfg.timeoutMs);

        const fetchJson = async (path, invalidJsonReason) => {
          const res = await fetchImpl(`${safeBaseUrl}${path}`, {
            method: 'GET',
            headers,
            redirect: 'error',
            signal: fetchSignal,
          });
          if (!res.ok) {
            await res.body?.cancel?.().catch(() => {});
            return { ok: false, reason: `http_${res.status}` };
          }
          let bodyResult;
          try {
            bodyResult = await readBoundedResponseText(res, PROMOTED_PROMPT_MAX_RESPONSE_BYTES);
          } catch (err) {
            if (isAbortOrTimeoutError(err, fetchSignal)) {
              throw err;
            }
            return { ok: false, reason: 'network_error' };
          }
          if (!bodyResult.ok) {
            return bodyResult;
          }
          try {
            const data = JSON.parse(bodyResult.text);
            return { ok: true, data };
          } catch {
            return { ok: false, reason: invalidJsonReason };
          }
        };

        try {
          const releasesResp = await fetchJson(
            `/api/agents/${safeAgentId}/releases`,
            'invalid_releases_json',
          );
          if (!releasesResp.ok) {
            return makeFallback(workflowKey, inlineSystemPrompt, releasesResp.reason, {
              agentId: cfg.agentId,
            });
          }

          const release = selectActiveProductionRelease(releasesResp.data);
          if (!release) {
            return makeFallback(workflowKey, inlineSystemPrompt, 'no_promoted_production_release', {
              agentId: cfg.agentId,
            });
          }

          const candidateDigest = extractReleaseCandidateDigest(release);
          const versionsResp = await fetchJson(
            `/api/agents/${safeAgentId}/versions`,
            'invalid_versions_json',
          );
          if (!versionsResp.ok) {
            return makeFallback(workflowKey, inlineSystemPrompt, versionsResp.reason, {
              agentId: cfg.agentId,
              releaseId: release.id ?? null,
              agentVersionId: release.agent_version_id ?? null,
              candidateDigest,
            });
          }

          const versionsList = Array.isArray(versionsResp.data)
            ? versionsResp.data
            : Array.isArray(versionsResp.data?.items)
              ? versionsResp.data.items
              : Array.isArray(versionsResp.data?.versions)
                ? versionsResp.data.versions
                : [];
          const targetVersion = versionsList.find((v) => v && v.id === release.agent_version_id) ?? null;
          if (!targetVersion) {
            return makeFallback(workflowKey, inlineSystemPrompt, 'version_not_found', {
              agentId: cfg.agentId,
              releaseId: release.id ?? null,
              agentVersionId: release.agent_version_id ?? null,
              candidateDigest,
            });
          }

          const rawPrompt = typeof targetVersion.system_prompt === 'string' ? targetVersion.system_prompt : '';
          if (rawPrompt.trim().length < PROMOTED_PROMPT_MIN_RAW_LEN) {
            return makeFallback(workflowKey, inlineSystemPrompt, 'empty_promoted_prompt', {
              agentId: cfg.agentId,
              releaseId: release.id ?? null,
              agentVersionId: targetVersion.id ?? null,
              version: targetVersion.version ?? null,
              candidateDigest,
            });
          }
          if (rawPrompt.length > PROMOTED_PROMPT_MAX_RAW_LEN) {
            return makeFallback(workflowKey, inlineSystemPrompt, 'promoted_prompt_too_large', {
              agentId: cfg.agentId,
              releaseId: release.id ?? null,
              agentVersionId: targetVersion.id ?? null,
              version: targetVersion.version ?? null,
              candidateDigest,
            });
          }

          let adapted;
          try {
            adapted = adaptPromotedPromptForFoundryTools(workflowKey, rawPrompt, {
              agentId: cfg.agentId,
              releaseId: release.id ?? null,
              agentVersionId: targetVersion.id ?? null,
              version: targetVersion.version ?? null,
            });
          } catch {
            return makeFallback(workflowKey, inlineSystemPrompt, 'adapted_prompt_invalid', {
              agentId: cfg.agentId,
              releaseId: release.id ?? null,
              agentVersionId: targetVersion.id ?? null,
              version: targetVersion.version ?? null,
              promptSha256: sha256Prefixed(rawPrompt),
              candidateDigest,
            });
          }

          const provenance = Object.freeze({
            source: 'mdn_agents_promoted',
            workflowKey,
            agentId: cfg.agentId,
            releaseId: release.id ?? null,
            agentVersionId: targetVersion.id ?? null,
            version: targetVersion.version ?? null,
            promptSha256: adapted.promptSha256,
            candidateDigest,
            composedPromptSha256: adapted.composedPromptSha256,
            fallbackReason: null,
            cacheHit: false,
          });

          const resolved = { systemPrompt: adapted.systemPrompt, provenance };
          if (cfg.ttlMs > 0) {
            if (cache.size >= 64 && !cache.has(cacheKey)) {
              cache.delete(cache.keys().next().value);
            }
            cache.set(cacheKey, {
              expiresAt: now() + cfg.ttlMs,
              systemPrompt: adapted.systemPrompt,
              provenance,
            });
          }
          return resolved;
        } catch (err) {
          return makeFallback(
            workflowKey,
            inlineSystemPrompt,
            isAbortOrTimeoutError(err, fetchSignal) ? 'timeout' : 'network_error',
            { agentId: cfg.agentId },
          );
        }
      })().finally(() => {
        inFlight.delete(cacheKey);
      });
      inFlight.set(cacheKey, pending);
    }

    return awaitWithCallerSignal(pending, signal);
  }

  return {
    resolveForWorkflow,
    clearCache() {
      cache.clear();
    },
    getCacheStats() {
      return {
        entries: cache.size,
        inFlight: inFlight.size,
      };
    },
  };
}

export const AIP_TOOL_NUDGE = '请使用工具完成操作：先读取上下文，调用对应发布 Action 暂存提案，最后调 submit_workflow_proposal({})。';

export function resolveSystemPromptForWorkflow(promptText) {
  const text = String(promptText ?? '').trimEnd();
  // Foundry 在末行传递任务载荷。目录和用户文本中提到的工作流并不代表本次分配。
  const line = text.slice(text.lastIndexOf('\n') + 1);
  let task;
  if (line.startsWith('{')) {
    try { task = JSON.parse(line); } catch { /* 旧版纯文本提示 */ }
  }
  if (task && Object.hasOwn(task, 'userRequest')) {
    return {
      workflowKey: 'unmapped',
      systemPrompt: '你是 MDNCompany 助手。先根据本次授权的 Ontology 确认目标对象、接口属性和关系路径，再按用户请求选择可用工具。只读任务只做查询。执行变更前先确认已发布的 Action 合约及授权，信息不足时请求澄清。',
      nudge: '请根据当前 Ontology 和任务权限选择工具完成用户请求，缺少必要信息时请求澄清。',
    };
  }

  // 旧提示及历史迁移探针没有同时提供 Scenario 和目录，保留原有匹配方式。
  const scoped = task?.scenarioId && Object.hasOwn(task, 'ontology');
  const has = (items, name) => Array.isArray(items) && items.some(item => item?.apiName === name);
  const matches = (type, fn, action) => scoped
    ? task.object?.type === type && has(task.ontology?.functions, fn) && has(task.ontology?.actions, action)
    : text.includes(fn) || text.includes(action) || (type !== 'Evidence' && text.includes(type));
  if (matches('Evidence', 'GetMeetingFollowThroughContext', 'ProposePostMeetingFollowThrough')) {
    return {
      workflowKey: 'post_meeting',
      systemPrompt: AIP_POST_MEETING_SYSTEM_PROMPT,
      nudge: '请使用工具完成操作：先调 evaluate_function(GetMeetingFollowThroughContext)，再调 apply_action(ProposePostMeetingFollowThrough)，最后调 submit_workflow_proposal({})。',
    };
  }
  if (matches('OutreachThread', 'GetOutreachFollowUpContext', 'ProposeOutreachFollowUp')) {
    return {
      workflowKey: 'outreach',
      systemPrompt: AIP_OUTREACH_FOLLOWUP_SYSTEM_PROMPT,
      nudge: '请使用工具完成操作：先调 evaluate_function(GetOutreachFollowUpContext)，再调 apply_action(ProposeOutreachFollowUp)，最后调 submit_workflow_proposal({})。',
    };
  }
  if (matches('SalesCollateralRequest', 'GetSalesCollateralContext', 'ProposeTailoredSalesCollateral')) {
    return {
      workflowKey: 'sales_collateral',
      systemPrompt: AIP_SALES_COLLATERAL_SYSTEM_PROMPT,
      nudge: '请使用工具完成操作：先调 evaluate_function(GetSalesCollateralContext)，再调 apply_action(ProposeTailoredSalesCollateral)，最后调 submit_workflow_proposal({})。',
    };
  }
  if (matches('CommunicationIntake', 'GetCommunicationIntakeContext', 'ProposeCommunicationIntakeConsultation')) {
    return {
      workflowKey: 'consultation',
      systemPrompt: AIP_CONSULTATION_SYSTEM_PROMPT,
      nudge: '请使用工具完成操作：先调 evaluate_function(GetCommunicationIntakeContext)，再调 apply_action(ProposeCommunicationIntakeConsultation)，最后调 submit_workflow_proposal({})。',
    };
  }
  return {
    workflowKey: 'unmapped',
    systemPrompt: scoped
      ? '仅在分配的 Scenario 内，按本次目标和 Ontology 中获准的函数、动作处理指定对象。读取结果后提交提案供独立审阅，不得自行选择其他工作流。'
      : AIP_CONSULTATION_SYSTEM_PROMPT,
    nudge: AIP_TOOL_NUDGE,
  };
}

export async function resolveEffectiveSystemPromptForWorkflow(
  promptText,
  { promptLoader, signal, enableLegacyPromotedOverlay = false } = {},
) {
  const base = resolveSystemPromptForWorkflow(promptText);
  const loader = promptLoader ?? (enableLegacyPromotedOverlay ? createPromotedPromptLoader() : null);
  if (!loader) {
    return {
      workflowKey: base.workflowKey,
      systemPrompt: base.systemPrompt,
      nudge: base.nudge,
      provenance: Object.freeze({
        source: 'inline_fallback',
        workflowKey: base.workflowKey,
        agentId: null,
        releaseId: null,
        agentVersionId: null,
        version: null,
        promptSha256: null,
        candidateDigest: null,
        composedPromptSha256: sha256Prefixed(base.systemPrompt),
        fallbackReason: 'promoted_overlay_retired',
        cacheHit: false,
      }),
    };
  }
  const resolved = await loader.resolveForWorkflow(base.workflowKey, base.systemPrompt, { signal });
  return {
    workflowKey: base.workflowKey,
    systemPrompt: resolved.systemPrompt,
    nudge: base.nudge,
    provenance: resolved.provenance,
  };
}

function defaultPromptProvenanceLogger(entry) {
  const isLegacyMapping = Boolean(entry?.legacy_prompt_mapping);
  const logRaw = String(process.env.MDN_EVOLVE_PROMPT_LOG ?? '').trim().toLowerCase();
  if (!isLegacyMapping && PROMOTED_PROMPT_DISABLED_VALUES.has(logRaw)) return;
  const event = entry?.event ?? (isLegacyMapping ? 'legacy_prompt_mapping' : 'aip_prompt_resolved');
  try {
    process.stderr.write(`${JSON.stringify({ event, ...entry })}\n`);
  } catch {
    // Non-fatal diagnostic log failure
  }
}

const AIP_MODEL_IDENTIFIER = /^[A-Za-z0-9_.:/-]{1,160}$/;

function hasExactKeys(value, keys, optionalKeys = []) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && keys.every(key => Object.prototype.propertyIsEnumerable.call(value, key))
    && Object.keys(value).every(key => keys.includes(key) || optionalKeys.includes(key));
}

function resolveDeclaredSupportedModels(cfg, driverOptions = {}) {
  if (!cfg.apiKey || !AIP_MODEL_IDENTIFIER.test(cfg.provider)) {
    return Object.freeze([]);
  }
  const seen = new Set();
  const list = [];
  const addModel = (provider, name) => {
    if (
      typeof provider !== 'string'
      || typeof name !== 'string'
      || !AIP_MODEL_IDENTIFIER.test(provider)
      || !AIP_MODEL_IDENTIFIER.test(name)
    ) {
      throw new Error(`Invalid supported model declaration: ${String(provider)}/${String(name)}`);
    }
    if (provider !== cfg.provider) {
      throw new Error(
        `Installed ${cfg.provider} driver cannot declare model for mismatched provider '${provider}'`,
      );
    }
    const key = `${provider}\u0000${name}`;
    if (!seen.has(key)) {
      seen.add(key);
      list.push(Object.freeze({ provider, name }));
    }
  };

  if (driverOptions.supportedModels !== undefined) {
    if (!Array.isArray(driverOptions.supportedModels)) {
      throw new Error('Invalid supportedModels option: expected an array');
    }
    for (const entry of driverOptions.supportedModels) {
      if (typeof entry === 'string') {
        addModel(cfg.provider, entry.trim());
      } else if (hasExactKeys(entry, ['provider', 'name'])) {
        addModel(entry.provider, entry.name);
      } else {
        throw new Error('Invalid supportedModels entry: expected model name string or { provider, name }');
      }
    }
    return Object.freeze(list);
  }

  const rawEnvList = typeof process.env.MDN_AIP_SUPPORTED_MODELS === 'string'
    ? process.env.MDN_AIP_SUPPORTED_MODELS.trim()
    : '';
  if (rawEnvList.length > 0) {
    for (const part of rawEnvList.split(',')) {
      const item = part.trim();
      if (!item) continue;
      addModel(cfg.provider, item);
    }
    return Object.freeze(list);
  }

  if (AIP_MODEL_IDENTIFIER.test(cfg.model)) {
    addModel(cfg.provider, cfg.model);
  }
  return Object.freeze(list);
}

export function createDeepSeekAgentDriver(driverOptions = {}) {
  const cfg = resolveAipDriverConfig();
  // The promoted-prompt overlay (`createPromotedPromptLoader` / `DEFAULT_PROMOTED_AGENT_IDS`) is
  // retired from the default driver path. Legacy callers must opt in explicitly via `promptLoader`
  // or `enableLegacyPromotedOverlay: true`, and `runConfigured` never consults any overlay.
  const promptLoader =
    driverOptions.promptLoader !== undefined
      ? driverOptions.promptLoader
      : driverOptions.enableLegacyPromotedOverlay === true
        ? createPromotedPromptLoader()
        : null;
  const onPromptResolved =
    typeof driverOptions.onPromptResolved === 'function' ? driverOptions.onPromptResolved : null;
  const logger =
    driverOptions.logger === null
      ? null
      : typeof driverOptions.logger === 'function'
        ? driverOptions.logger
        : defaultPromptProvenanceLogger;
  const provenanceHistory = [];
  let lastProvenance = null;

  // Explicitly declare the provider/model pairs this installed driver transport can serve.
  // The configured route keeps that frozen transport for the entire session, independently of
  // any later environment drift, and honors `configuration.model.name` on every turn.
  const supportedModels = resolveDeclaredSupportedModels(cfg, driverOptions);

  async function runSession(prompt, tools, signal, liveCfg, systemPrompt, nudge, authorizeSend) {
    const openAiTools = [...tools.entries()].map(([toolName, toolDef]) => ({
      type: 'function',
      function: {
        name: toolName,
        description: toolDef.description,
        parameters: COGNITIVE_TOOL_JSON_SCHEMAS[toolName] ?? {
          type: 'object',
          additionalProperties: true,
        },
      },
    }));

    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: prompt },
    ];

    const endpoint = `${liveCfg.baseUrl}/chat/completions`;
    const maxTurns = Math.max(4, Math.min(20, Number(process.env.MDN_AIP_MAX_TURNS ?? 10) || 10));
    for (let turn = 0; turn < maxTurns; turn += 1) {
      signal?.throwIfAborted?.();
      const request = {
        method: 'POST',
        headers: {
          authorization: `Bearer ${liveCfg.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: liveCfg.model,
          messages,
          tools: openAiTools,
          tool_choice: 'auto',
          temperature: 0.1,
        }),
        signal,
        // A redirect would send again without another authorization check.
        ...(authorizeSend ? { redirect: 'error' } : {}),
      };
      if (authorizeSend) {
        await authorizeSend();
        signal?.throwIfAborted?.();
      }
      const res = await fetch(endpoint, request);
      if (!res.ok) {
        if (authorizeSend) {
          await res.body?.cancel().catch(() => {});
          throw new Error(`DeepSeek AIP API HTTP ${res.status}`);
        }
        const errBody = await res.text().catch(() => '');
        throw new Error(`DeepSeek AIP API HTTP ${res.status}: ${errBody.slice(0, 300)}`);
      }
      const payload = await res.json().catch(error => {
        if (authorizeSend) throw new Error('DeepSeek AIP API returned invalid JSON');
        throw error;
      });
      const message = payload?.choices?.[0]?.message;
      if (!message) {
        throw new Error('DeepSeek AIP API returned empty completion message');
      }

      const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      messages.push({
        role: 'assistant',
        content: message.content ?? null,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      });

      if (toolCalls.length === 0) {
        if (turn < maxTurns - 1) {
          messages.push({
            role: 'user',
            content: nudge,
          });
          continue;
        }
        return;
      }

      // Cognitive tools MUST execute sequentially (Foundry rejects concurrent cognitive tool calls)
      for (const call of toolCalls) {
        signal?.throwIfAborted?.();
        const toolName = call?.function?.name;
        const tool = tools.get(toolName);
        let parsedArgs = {};
        let toolResult;
        if (!tool) {
          toolResult = { error: `Unknown tool: ${toolName}` };
        } else {
          try {
            const rawArgs = call?.function?.arguments;
            parsedArgs = typeof rawArgs === 'string' && rawArgs.trim() ? JSON.parse(rawArgs) : {};
            toolResult = await tool.invoke(parsedArgs);
          } catch (err) {
            toolResult = { error: err instanceof Error ? err.message : String(err) };
          }
        }
        if (toolResult && typeof toolResult === 'object' && toolResult.completed === true) {
          return;
        }
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify(toolResult ?? null),
        });
      }
    }
  }

  return {
    provider: cfg.provider,
    model: cfg.model,
    supportedModels,
    promptLoader,
    get lastPromptProvenance() {
      return lastProvenance;
    },
    getPromptProvenanceHistory() {
      return [...provenanceHistory];
    },
    async run(prompt, tools, signal, configuration) {
      signal?.throwIfAborted?.();
      if (configuration !== undefined) throw new Error('Configured Workflow requires runConfigured');
      const liveCfg = resolveAipDriverConfig();
      if (!liveCfg.apiKey) {
        throw new Error(
          'Missing DeepSeek API key for MDNCompany AIP AgentDriver (set MDN_AIP_API_KEY / DEEPSEEK_API_KEY in ~/.mdn-company/env or ~/.hermes/.env)',
        );
      }

      const { systemPrompt, nudge, provenance } = await resolveEffectiveSystemPromptForWorkflow(
        prompt,
        { promptLoader, signal },
      );
      signal?.throwIfAborted?.();

      const provenanceRecord = Object.freeze({
        ...provenance,
        event: 'legacy_prompt_mapping',
        legacy_prompt_mapping: true,
        model: liveCfg.model,
        resolvedAt: new Date().toISOString(),
      });
      lastProvenance = provenanceRecord;
      provenanceHistory.push(provenanceRecord);
      if (provenanceHistory.length > PROMOTED_PROMPT_HISTORY_LIMIT) {
        provenanceHistory.shift();
      }
      if (onPromptResolved) {
        try {
          onPromptResolved(provenanceRecord);
        } catch {
          // Non-fatal observer callback error
        }
      }
      if (logger) {
        logger(provenanceRecord);
      }

      await runSession(prompt, tools, signal, liveCfg, systemPrompt, nudge);
    },
    async runConfigured(prompt, tools, signal, configuration, authorizeSend) {
      signal?.throwIfAborted?.();
      if (typeof authorizeSend !== 'function') throw new Error('Configured Workflow requires send authorization');
      if (!hasExactKeys(configuration, ['model', 'systemPrompt', 'workflow'], ['noToolReminder'])
        || !hasExactKeys(configuration.model, ['provider', 'name'])
        || typeof configuration.systemPrompt !== 'string' || !configuration.systemPrompt.trim()
        || !hasExactKeys(configuration.workflow, ['id', 'revision', 'step'])
        || typeof configuration.workflow.id !== 'string' || !configuration.workflow.id.trim()
        || !Number.isSafeInteger(configuration.workflow.revision) || configuration.workflow.revision < 1
        || typeof configuration.workflow.step !== 'string' || !configuration.workflow.step.trim()) {
        throw new Error('Invalid configured Workflow model session');
      }
      const reminder = Object.hasOwn(configuration, 'noToolReminder') ? configuration.noToolReminder : AIP_TOOL_NUDGE;
      if (typeof reminder !== 'string' || !/\S/.test(reminder)) throw new Error('Invalid configured Workflow model session');
      const { provider, name } = configuration.model;
      if (!supportedModels.some(model => model.provider === provider && model.name === name)) {
        throw new Error(
          `Installed DeepSeek driver does not support the configured Workflow model (${String(provider)}/${String(name)})`,
        );
      }
      const configuredCfg = {
        ...cfg,
        provider,
        model: name,
      };
      await runSession(prompt, tools, signal, configuredCfg, configuration.systemPrompt, reminder, authorizeSend);
    },
  };
}

// ---------------------------------------------------------------------------
// v0.8.0: SEO / GEO Growth Ontology Extension (Actions, Guards, Queries, Compliance)
// ---------------------------------------------------------------------------

export const GROWTH_HYPOTHESIS_ADVANCE_TRANSITIONS = new Map([
  ['identified', new Set(['evidence_ready', 'cancelled'])],
  ['evidence_ready', new Set(['pr_opened', 'cancelled'])],
  ['pr_opened', new Set(['cancelled'])],
  ['recrawled', new Set(['observing'])],
  ['observing', new Set(['closed_won', 'closed_inconclusive', 'cancelled'])],
]);

const FORBIDDEN_PUBLIC_SCOPES = new Set(['client_confidential', 'executive_only']);
const CORE_SEO_PAGE_ROLES = new Set(['homepage', 'p1_commercial', 'decision_guide']);

function isOperatorPrincipal(principal) {
  if (!principal || typeof principal !== 'object') return false;
  const cid = String(principal.clientId ?? '').toLowerCase();
  const owner = String(principal.owner ?? '').toLowerCase();
  if (!cid) {
    return Boolean(owner) && !owner.startsWith('geo') && !owner.startsWith('pa-') && !owner.includes('reviewer');
  }
  if (['sonic-operator', 'operator-workbench', 'fixture-console', 'mdn-operator'].includes(cid)) {
    return true;
  }
  if (cid.includes('operator') && !cid.includes('reviewer') && !cid.startsWith('monday-')) {
    return true;
  }
  return false;
}

function isCanonicalHttpsUrl(rawUrl, expectedPath) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('https://')) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.search !== '' || parsed.hash !== '' || !parsed.hostname) {
    return false;
  }
  if (expectedPath !== undefined && expectedPath !== null) {
    const normUrlPath = parsed.pathname.replace(/\/+$/, '') || '/';
    const normExpected = String(expectedPath).replace(/\/+$/, '') || '/';
    if (normUrlPath !== normExpected) return false;
  }
  return true;
}

function buildDefaultWebPageTspRefs(pageId) {
  return {
    gscImpressions7d: { sync: 'mdn-gsc-sync', seriesId: `${pageId}:gsc_impressions_7d`, valueKind: 'numeric', unit: 'impressions' },
    gscClicks7d: { sync: 'mdn-gsc-sync', seriesId: `${pageId}:gsc_clicks_7d`, valueKind: 'numeric', unit: 'clicks' },
    gscAvgPosition7d: { sync: 'mdn-gsc-sync', seriesId: `${pageId}:gsc_avg_position_7d`, valueKind: 'numeric', unit: 'position' },
    gscImpressions28d: { sync: 'mdn-gsc-sync', seriesId: `${pageId}:gsc_impressions_28d`, valueKind: 'numeric', unit: 'impressions' },
    httpLatencyMs: { sync: 'mdn-site-crawl', seriesId: `${pageId}:http_latency_ms`, valueKind: 'numeric', unit: 'ms' },
  };
}

function hasForbiddenDisclosure(row) {
  const p = row?.properties;
  if (!p) return false;
  if (FORBIDDEN_PUBLIC_SCOPES.has(p.dataScope)) return true;
  if (p.disclosureLevel === 'executive_only') return true;
  return false;
}

async function hasConfirmedEvidence(objects, evidenceRefs = []) {
  if (!Array.isArray(evidenceRefs) || evidenceRefs.length === 0) return false;
  for (const evRef of evidenceRefs) {
    if (!evRef || evRef.type !== 'Evidence') continue;
    const row = await readIfExists(objects, evRef);
    if (row && row.properties?.confirmationState === 'confirmed') return true;
  }
  return false;
}

// Both artifacts are deployed standalone. Keep the WebPage identity rule identical
// in the extractor and the installation (covered by a cross-artifact regression).
// Registration stamps recordedAt. A crawler fallback must never displace a registered
// page, even if the fallback has fresher observations. Keep historical refs intact.
export function canonicalWebPages(rows) {
  const winners = new Map();
  const key = row => {
    const p = row.properties ?? row;
    const raw = p.url;
    if (!raw) return row;
    try { return new URL(raw).href; } catch { return row; }
  };
  const rank = row => {
    const p = row.properties ?? row;
    return [p.recordedAt || '~', row.ref?.id ?? p.id].join('|');
  };
  for (const row of rows) {
    const url = key(row);
    const prior = winners.get(url);
    if (!prior || rank(row) < rank(prior)) winners.set(url, row);
  }
  return [...winners.values()];
}

async function canRegisterWebPage({ url, path, contentIdentity, evidences, dataScope }, { objects, principal }) {
  if (!isCanonicalHttpsUrl(url, path)) return false;
  const existing = await objects.queryAll({ type: 'WebPage' });
  if (existing.some(row => row.properties?.url && new URL(row.properties.url).href === new URL(url).href)) return false;
  if (!contentIdentity) return false;
  if (dataScope && FORBIDDEN_PUBLIC_SCOPES.has(dataScope)) return false;
  if (contentIdentity === 'approved_client_case') {
    if (!isOperatorPrincipal(principal)) return false;
    if (!(await hasConfirmedEvidence(objects, evidences))) return false;
  }
  return true;
}

function registerWebPage({
  asset,
  ownerPerson,
  alternateLocales,
  evidences,
  ...fields
}, context) {
  if (!isCanonicalHttpsUrl(fields.url, fields.path)) {
    throw new Error('WebPage url 必须为不含查询参数与锚点的规范 HTTPS URL，且与 path 一致');
  }
  const effectiveScope = fields.dataScope ?? 'public_safe';
  if (FORBIDDEN_PUBLIC_SCOPES.has(effectiveScope)) {
    throw new Error(`WebPage 禁止使用受限 dataScope=${effectiveScope}`);
  }
  if (fields.contentIdentity === 'approved_client_case' && !isOperatorPrincipal(context.principal)) {
    throw new Error('WebPage.contentIdentity=approved_client_case 仅限 operator 权限写入');
  }
  const page = ref('WebPage', fields.id);
  const tspRefs = buildDefaultWebPageTspRefs(fields.id);
  const properties = withCreateTimestamps({
    indexStatus: 'unknown',
    dataScope: effectiveScope,
    ...tspRefs,
    ...fields,
  });
  return context.edit(page, async graph => {
    await graph.read(ownerPerson);
    if (fields.contentIdentity === 'approved_client_case') {
      const confirmed = await hasConfirmedEvidence(graph, evidences);
      if (!confirmed) {
        throw new Error('approved_client_case 页面必须关联至少一条 confirmationState=confirmed 的 Evidence');
      }
    }
    let effectiveAsset = asset ?? null;
    if (effectiveAsset) {
      await graph.read(effectiveAsset);
    } else {
      const defaultAsset = await readIfExists(graph, ref('Asset', 'asset-mdn-website'));
      if (defaultAsset) effectiveAsset = defaultAsset.ref;
    }
    await graph.create(page, properties);
    await linkBatch(graph, [
      { type: 'WebPageOwnerPerson', from: page, to: ownerPerson },
      effectiveAsset && { type: 'WebPageAsset', from: page, to: effectiveAsset },
    ]);
    if (alternateLocales?.length) {
      await ensureManyLinks(graph, 'WebPageAlternateLocale', 'alternateLocales', page, alternateLocales);
    }
    if (evidences?.length) {
      await ensureManyLinks(graph, 'WebPageEvidence', 'evidences', page, evidences);
    }
  });
}

function registerBuyerIntentCluster({
  primaryPage,
  supportingPages,
  originOpportunities,
  ownerPerson,
  ...fields
}, context) {
  const cluster = ref('BuyerIntentCluster', fields.id);
  const properties = withCreateTimestamps({
    searchVolumeStatus: 'unmeasured',
    dataScope: 'company_internal',
    ...fields,
  });
  return context.edit(cluster, async graph => {
    await graph.read(primaryPage);
    await graph.read(ownerPerson);
    await graph.create(cluster, properties);
    await linkBatch(graph, [
      { type: 'BuyerIntentClusterPrimaryPage', from: cluster, to: primaryPage },
      { type: 'BuyerIntentClusterOwnerPerson', from: cluster, to: ownerPerson },
    ]);
    if (supportingPages?.length) {
      await ensureManyLinks(graph, 'BuyerIntentClusterSupportingPages', 'supportingPages', cluster, supportingPages);
    }
    if (originOpportunities?.length) {
      await ensureManyLinks(graph, 'BuyerIntentClusterOriginOpportunity', 'originOpportunities', cluster, originOpportunities);
    }
  });
}

async function canProposeGrowthHypothesis({
  targetPage,
  cluster,
  overrideReason,
  overrideDecision,
}, context) {
  const { objects } = context;
  if (!cluster || !targetPage) return false;
  const clusterRow = await readIfExists(objects, cluster);
  const pageRow = await readIfExists(objects, targetPage);
  if (!clusterRow || !pageRow) return false;
  const obsEnd = pageRow.properties?.observationWindowEnd;
  if (obsEnd) {
    const endMs = Date.parse(obsEnd);
    const nowMs = Date.parse(nowIso(context));
    if (Number.isFinite(endMs) && Number.isFinite(nowMs) && nowMs < endMs) {
      if (typeof overrideReason !== 'string' || !overrideReason.trim()) {
        return false;
      }
      if (overrideDecision && !(await readIfExists(objects, overrideDecision))) {
        return false;
      }
    }
  } else if (overrideDecision) {
    if (!(await readIfExists(objects, overrideDecision))) return false;
  }
  return true;
}

function proposeGrowthHypothesis({
  project,
  targetPage,
  cluster,
  ownerPerson,
  evidences,
  overrideReason,
  overrideDecision,
  ...fields
}, context) {
  const hyp = ref('GrowthHypothesis', fields.id);
  return context.edit(hyp, async graph => {
    await graph.read(project);
    const pageRow = await graph.read(targetPage);
    await graph.read(cluster);
    await graph.read(ownerPerson);

    const obsEnd = pageRow.properties?.observationWindowEnd;
    let effectiveDecision = overrideDecision ?? null;
    if (obsEnd) {
      const endMs = Date.parse(obsEnd);
      const nowMs = Date.parse(nowIso(context));
      if (Number.isFinite(endMs) && Number.isFinite(nowMs) && nowMs < endMs) {
        if (typeof overrideReason !== 'string' || !overrideReason.trim()) {
          throw new Error(`目标页面 ${targetPage.id} 处于 28 天观察期（至 ${obsEnd}），禁止在无 overrideReason 与升级 Decision 时发起改页假设`);
        }
        if (effectiveDecision) {
          await graph.read(effectiveDecision);
        } else {
          const decId = `dec-override-${fields.id}`.slice(0, 80);
          effectiveDecision = ref('Decision', decId);
          const existingDec = await readIfExists(graph, effectiveDecision);
          if (!existingDec) {
            await graph.create(effectiveDecision, withCreateTimestamps({
              id: decId,
              name: `[观察期覆盖升级] ${fields.name}`.slice(0, 500),
              question: `是否批准在观察期（截止 ${obsEnd}）内提前修改页面 ${targetPage.id}？理由：${overrideReason.trim()}`.slice(0, 2000),
              status: 'pending',
              affectedScope: `WebPage:${targetPage.id} / GrowthHypothesis:${fields.id}`,
              optionsSummary: '批准覆盖并继续实验 | 拒绝覆盖并等待观察期结束',
              sourceSystem: 'mdn_seo_geo_guard',
              sourceId: fields.id,
              occurredAt: nowIso(context),
              confirmationState: 'provisional',
            }));
            await linkBatch(graph, [
              { type: 'DecisionProject', from: effectiveDecision, to: project },
              { type: 'DecisionDeciderPerson', from: effectiveDecision, to: ownerPerson },
            ]);
          }
        }
      }
    } else if (effectiveDecision) {
      await graph.read(effectiveDecision);
    }

    await graph.create(hyp, withCreateTimestamps({
      stage: 'identified',
      dataScope: 'company_internal',
      ...fields,
      ...(overrideReason ? { overrideReason: overrideReason.trim() } : {}),
    }));
    await linkBatch(graph, [
      { type: 'GrowthHypothesisProject', from: hyp, to: project },
      { type: 'GrowthHypothesisTargetPage', from: hyp, to: targetPage },
      { type: 'GrowthHypothesisCluster', from: hyp, to: cluster },
      { type: 'GrowthHypothesisOwnerPerson', from: hyp, to: ownerPerson },
      effectiveDecision && { type: 'GrowthHypothesisOverrideDecision', from: hyp, to: effectiveDecision },
    ]);
    if (evidences?.length) {
      await ensureManyLinks(graph, 'GrowthHypothesisEvidence', 'evidences', hyp, evidences);
    }
  });
}

async function canAdvanceGrowthHypothesisStage({ hypothesis, stage }, { objects }) {
  const row = await readIfExists(objects, hypothesis);
  if (!row) return false;
  const allowed = GROWTH_HYPOTHESIS_ADVANCE_TRANSITIONS.get(row.properties?.stage);
  return Boolean(allowed && allowed.has(stage));
}

function advanceGrowthHypothesisStage({ hypothesis, expectedRevision, stage, outcomeSummary, prUrl }, context) {
  return context.edit(hypothesis, async graph => {
    const row = await graph.read(hypothesis);
    const allowed = GROWTH_HYPOTHESIS_ADVANCE_TRANSITIONS.get(row.properties?.stage);
    if (!allowed || !allowed.has(stage)) {
      throw new Error(`不允许的增长假设阶段转换: ${row.properties?.stage} -> ${stage}`);
    }
    await graph.edit(hypothesis, expectedRevision, withUpdatedAt(compact({
      stage,
      outcomeSummary,
      prUrl,
    })));
  });
}

async function canRecordGrowthPrMerged({ hypothesis, prUrl, mergeSha }, { objects }) {
  const row = await readIfExists(objects, hypothesis);
  if (!row) return false;
  if (!['evidence_ready', 'pr_opened'].includes(row.properties?.stage)) return false;
  if (typeof prUrl !== 'string' || !prUrl.startsWith('https://')) return false;
  if (typeof mergeSha !== 'string' || !/^[0-9a-fA-F]{7,64}$/.test(mergeSha)) return false;
  return true;
}

function recordGrowthPrMerged({ hypothesis, expectedRevision, prUrl, mergeSha, sourceVersion, occurredAt }, context) {
  return context.edit(hypothesis, async graph => {
    const row = await graph.read(hypothesis);
    if (!['evidence_ready', 'pr_opened'].includes(row.properties?.stage)) {
      throw new Error(`RecordGrowthPrMerged 仅允许从 evidence_ready 或 pr_opened 流转，当前为 ${row.properties?.stage}`);
    }
    const mergeTs = occurredAt ?? nowIso(context);
    await graph.edit(hypothesis, expectedRevision, withUpdatedAt(compact({
      stage: 'pr_merged',
      prUrl,
      mergeSha,
      mergedAt: mergeTs,
      sourceVersion: sourceVersion ?? `git:${mergeSha}`,
      occurredAt: mergeTs,
    })));
  });
}

async function canConfirmWebPageDeployment({ hypothesis, deploymentEvidenceRef, deployedSha }, { objects }) {
  const row = await readIfExists(objects, hypothesis);
  if (!row) return false;
  if (row.properties?.stage !== 'pr_merged') return false;
  if (typeof deploymentEvidenceRef !== 'string' || !deploymentEvidenceRef.trim()) return false;
  if (typeof deployedSha !== 'string' || !/^[0-9a-fA-F]{7,64}$/.test(deployedSha)) return false;
  const [targetPage] = await objects.follow(hypothesis, 'targetPage');
  if (!targetPage) return false;
  return true;
}

function confirmWebPageDeployment({
  hypothesis,
  expectedRevision,
  deploymentEvidenceRef,
  deployedSha,
  deployedAt,
  verificationNote,
}, context) {
  return context.edit(hypothesis, async graph => {
    const row = await graph.read(hypothesis);
    if (row.properties?.stage !== 'pr_merged') {
      throw new Error(`ConfirmWebPageDeployment 仅允许从 pr_merged 流转，当前为 ${row.properties?.stage}`);
    }
    const [targetPage] = await graph.follow(hypothesis, 'targetPage');
    if (!targetPage) throw new Error('GrowthHypothesis 缺少关联目标 WebPage');
    const ts = deployedAt ?? nowIso(context);
    const evId = `ev-deploy-${row.ref.id}-${deployedSha.slice(0, 8)}`.slice(0, 120);
    const evRef = ref('Evidence', evId);
    const existingEv = await readIfExists(graph, evRef);
    if (!existingEv) {
      await graph.create(evRef, withCreateTimestamps({
        id: evId,
        name: `[线上部署回读] ${targetPage.properties.path} @ ${deployedSha.slice(0, 12)}`,
        kind: 'internal_verification',
        sourceRef: deploymentEvidenceRef.trim(),
        sourceVersion: `sha:${deployedSha}`,
        occurredAt: ts,
        sourceSystem: 'mdn_deploy_readback',
        sourceId: `${row.ref.id}:${deployedSha}`,
        confirmationState: 'confirmed',
        ...(verificationNote ? { notes: verificationNote } : {}),
      }));
    }
    await graph.edit(hypothesis, expectedRevision, withUpdatedAt({
      stage: 'deployed',
      deployedSha,
      deploymentEvidenceRef: deploymentEvidenceRef.trim(),
      deployedAt: ts,
    }));
    await graph.edit(targetPage.ref, targetPage.revision, withUpdatedAt({
      deployedSha,
    }));
    await ensureManyLinks(graph, 'GrowthHypothesisEvidence', 'evidences', hypothesis, [evRef]);
  });
}

async function canVerifySearchRecrawl({ hypothesis }, { objects }) {
  const row = await readIfExists(objects, hypothesis);
  if (!row) return false;
  if (row.properties?.stage !== 'deployed') return false;
  const deployedAt = row.properties?.deployedAt;
  if (!deployedAt) return false;
  const [targetPage] = await objects.follow(hypothesis, 'targetPage');
  if (!targetPage) return false;
  if (targetPage.properties?.indexStatus !== 'indexed') return false;
  const lastCrawlAt = targetPage.properties?.lastCrawlAt;
  if (!lastCrawlAt) return false;
  return Date.parse(lastCrawlAt) >= Date.parse(deployedAt);
}

function verifySearchRecrawl({ hypothesis, expectedRevision, recrawlVerifiedAt, observationWindowDays }, context) {
  return context.edit(hypothesis, async graph => {
    const row = await graph.read(hypothesis);
    if (row.properties?.stage !== 'deployed') {
      throw new Error(`VerifySearchRecrawl 仅允许从 deployed 流转，当前为 ${row.properties?.stage}`);
    }
    const [targetPage] = await graph.follow(hypothesis, 'targetPage');
    if (!targetPage) throw new Error('GrowthHypothesis 缺少关联目标 WebPage');
    if (targetPage.properties?.indexStatus !== 'indexed') {
      throw new Error(`目标页面 ${targetPage.ref.id} 尚未 indexed（当前 ${targetPage.properties?.indexStatus}）`);
    }
    const lastCrawlAt = targetPage.properties?.lastCrawlAt;
    if (!lastCrawlAt || Date.parse(lastCrawlAt) < Date.parse(row.properties?.deployedAt)) {
      throw new Error(`目标页面 lastCrawlAt (${lastCrawlAt ?? 'null'}) 早于 deployedAt (${row.properties?.deployedAt})`);
    }
    const verifiedAt = recrawlVerifiedAt ?? nowIso(context);
    const days = observationWindowDays ?? 28;
    const obsEnd = new Date(Date.parse(verifiedAt) + days * 86400_000).toISOString();
    await graph.edit(hypothesis, expectedRevision, withUpdatedAt({
      stage: 'recrawled',
      recrawlVerifiedAt: verifiedAt,
      observationWindowEnd: obsEnd,
    }));
    await graph.edit(targetPage.ref, targetPage.revision, withUpdatedAt({
      observationWindowEnd: obsEnd,
    }));
  });
}

async function canRecordGeoCitationRun({
  measurementStatus,
  brandMentioned,
  entityAccurate,
  websiteCited,
  vendorRecommended,
  citedUrls,
}) {
  const metricValues = [brandMentioned, entityAccurate, websiteCited, vendorRecommended];
  if (measurementStatus !== 'measured') {
    // Strictly reject ANY non-null/non-undefined boolean or value when unmeasured (no fake false/0!)
    if (metricValues.some(v => v !== undefined && v !== null)) return false;
    if (Array.isArray(citedUrls) && citedUrls.length > 0) return false;
    return true;
  }
  if (websiteCited === true) {
    if (!Array.isArray(citedUrls) || citedUrls.length === 0) return false;
    if (!citedUrls.every(u => typeof u === 'string' && /^https?:\/\//i.test(u))) return false;
  }
  return true;
}

function recordGeoCitationRun({
  cluster,
  citedPages,
  ownerPerson,
  brandMentioned,
  entityAccurate,
  websiteCited,
  vendorRecommended,
  citedUrls,
  ...fields
}, context) {
  const metricValues = [brandMentioned, entityAccurate, websiteCited, vendorRecommended];
  if (fields.measurementStatus !== 'measured') {
    if (metricValues.some(v => v !== undefined && v !== null)) {
      throw new Error(`measurementStatus=${fields.measurementStatus} 为缺测状态，严禁写入非空引用布尔值（禁止缺测填 false/0）`);
    }
    if (Array.isArray(citedUrls) && citedUrls.length > 0) {
      throw new Error('缺测状态严禁写入 citedUrls');
    }
  } else if (websiteCited === true && (!Array.isArray(citedUrls) || citedUrls.length === 0)) {
    throw new Error('websiteCited=true 时必须提供非空 citedUrls');
  }

  const run = ref('GeoCitationRun', fields.id);
  const cleanMetrics = fields.measurementStatus === 'measured'
    ? compact({
        brandMentioned: brandMentioned ?? undefined,
        entityAccurate: entityAccurate ?? undefined,
        websiteCited: websiteCited ?? undefined,
        vendorRecommended: vendorRecommended ?? undefined,
      })
    : {};

  return context.edit(run, async graph => {
    await graph.read(cluster);
    await graph.read(ownerPerson);
    const existingByDedupe = await graph.queryAll({ type: 'GeoCitationRun', where: { dedupeKey: fields.dedupeKey } });
    if (existingByDedupe.length > 0) {
      if (existingByDedupe[0].ref.id === run.id) return;
      throw new Error(`重复的 GeoCitationRun dedupeKey=${fields.dedupeKey}`);
    }
    await graph.create(run, withCreateTimestamps({
      dataScope: 'company_internal',
      ...fields,
      ...cleanMetrics,
      citedUrls: Array.isArray(citedUrls) ? citedUrls : [],
    }));
    await linkBatch(graph, [
      { type: 'GeoCitationRunCluster', from: run, to: cluster },
      { type: 'GeoCitationRunOwnerPerson', from: run, to: ownerPerson },
    ]);
    if (citedPages?.length) {
      await ensureManyLinks(graph, 'GeoCitationRunCitedPages', 'citedPages', run, citedPages);
    }
  });
}

async function inspectExternalDistributionProvenance(objects, { targetPage, cluster, sourceObjects = [] }) {
  const refsToCheck = dedupeRefs([targetPage, cluster, ...(sourceObjects ?? [])]);
  for (const r of refsToCheck) {
    const row = await readIfExists(objects, r);
    if (!row) return { ok: false, reason: `缺少关联溯源对象 ${r.type}:${r.id}` };
    if (hasForbiddenDisclosure(row)) {
      return {
        ok: false,
        reason: `溯源对象 ${r.type}:${r.id} 包含受限披露级别（dataScope=${row.properties?.dataScope ?? row.properties?.disclosureLevel}），严禁外发`,
      };
    }
    // Check linked projects when source is Opportunity / Commitment / GrowthHypothesis
    if (r.type === 'Opportunity') {
      const linkedProjects = await objects.follow(r, 'projects').catch(() => []);
      for (const proj of linkedProjects) {
        if (hasForbiddenDisclosure(proj)) {
          return { ok: false, reason: `关联商机 ${r.id} 指向保密项目 ${proj.ref.id} (${proj.properties?.dataScope})` };
        }
      }
    } else if (r.type === 'GrowthHypothesis') {
      const linkedProjects = await objects.follow(r, 'project').catch(() => []);
      for (const proj of linkedProjects) {
        if (hasForbiddenDisclosure(proj)) {
          return { ok: false, reason: `关联增长假设 ${r.id} 指向保密项目 ${proj.ref.id} (${proj.properties?.dataScope})` };
        }
      }
    } else if (r.type === 'BuyerIntentCluster') {
      const originOpps = await objects.follow(r, 'originOpportunities').catch(() => []);
      for (const opp of originOpps) {
        const linkedProjects = await objects.follow(opp.ref, 'projects').catch(() => []);
        for (const proj of linkedProjects) {
          if (hasForbiddenDisclosure(proj)) {
            return { ok: false, reason: `词簇 ${r.id} 关联商机 ${opp.ref.id} 指向保密项目 ${proj.ref.id} (${proj.properties?.dataScope})` };
          }
        }
      }
    }
  }
  return { ok: true, reason: null };
}

async function canProposeExternalDistribution({
  contentIdentity,
  dataScope,
  targetPage,
  cluster,
  sourceObjects,
  name,
  draftSummary,
}, { objects, principal }) {
  if (dataScope && FORBIDDEN_PUBLIC_SCOPES.has(dataScope)) return false;
  if (name && hasSensitivePiiLeak(name)) return false;
  if (draftSummary && hasSensitivePiiLeak(draftSummary)) return false;
  if (contentIdentity === 'approved_client_case') {
    if (!isOperatorPrincipal(principal)) return false;
    const evRefs = (sourceObjects ?? []).filter(r => r?.type === 'Evidence');
    if (!(await hasConfirmedEvidence(objects, evRefs))) return false;
  }
  const prov = await inspectExternalDistributionProvenance(objects, { targetPage, cluster, sourceObjects });
  return prov.ok;
}

function proposeExternalDistribution({
  targetPage,
  cluster,
  ownerPerson,
  deliverable,
  sourceObjects,
  draftSummary,
  ...fields
}, context) {
  const effectiveScope = fields.dataScope ?? 'company_internal';
  if (FORBIDDEN_PUBLIC_SCOPES.has(effectiveScope)) {
    throw new Error(`站外分发严禁使用受限 dataScope=${effectiveScope}`);
  }
  if (hasSensitivePiiLeak(fields.name) || hasSensitivePiiLeak(draftSummary)) {
    throw new Error('站外分发标题或摘要包含未脱敏敏感信息，已拒绝');
  }
  if (fields.contentIdentity === 'approved_client_case' && !isOperatorPrincipal(context.principal)) {
    throw new Error('DistributionAsset.contentIdentity=approved_client_case 仅限 operator 授权');
  }
  const assetRef = ref('DistributionAsset', fields.id);
  return context.edit(assetRef, async graph => {
    const pageRow = await graph.read(targetPage);
    await graph.read(cluster);
    await graph.read(ownerPerson);
    if (deliverable) await graph.read(deliverable);
    if (fields.contentIdentity === 'approved_client_case') {
      const evRefs = (sourceObjects ?? []).filter(r => r?.type === 'Evidence');
      if (!(await hasConfirmedEvidence(graph, evRefs))) {
        throw new Error('approved_client_case 站外资产必须关联至少一条已确认 Evidence');
      }
    }
    const prov = await inspectExternalDistributionProvenance(graph, { targetPage, cluster, sourceObjects });
    if (!prov.ok) throw new Error(prov.reason);

    const ts = nowIso(context);
    const dedupeKey = `dist-${salesKey([fields.id, fields.channel, fields.draftRef]).slice(0, 24)}`;
    const dispatchId = makeExternalDispatchId(dedupeKey);
    const dispatchRef = ref('ExternalDispatch', dispatchId);
    const opsTasklistId = resolveCompanyFeishuTasklistId({ tasklistKind: 'ops' });
    const payloadObj = {
      kind: 'external_distribution_release',
      distributionAssetId: fields.id,
      channel: fields.channel,
      locale: fields.locale,
      contentIdentity: fields.contentIdentity,
      draftRef: fields.draftRef,
      targetPageUrl: pageRow.properties.url,
      utmCampaign: fields.utmCampaign ?? null,
      summary: draftSummary ?? fields.name,
      tasklistKind: 'ops',
      ...(opsTasklistId ? { tasklistId: opsTasklistId } : {}),
    };

    const existingDisp = await readIfExists(graph, dispatchRef);
    if (!existingDisp) {
      await graph.create(dispatchRef, withCreateTimestamps({
        id: dispatchId,
        name: `[站外发布待审] ${fields.channel}: ${fields.name}`.slice(0, 500),
        connector: 'feishu_task',
        operation: 'task_create',
        governanceTier: 'tier2_hitl',
        status: 'pending_approval',
        targetSummary: `${fields.channel} → ${pageRow.properties.path}`.slice(0, 300),
        payloadJson: JSON.stringify(payloadObj),
        dataScope: 'company_internal',
        dedupeKey,
        sourceSystem: 'mdn_seo_geo_distribution',
        sourceId: fields.id,
        occurredAt: ts,
        confirmationState: 'provisional',
      }));
      await link(graph, 'ExternalDispatchOwner', dispatchRef, ownerPerson);
    }

    await graph.create(assetRef, withCreateTimestamps({
      ...fields,
      status: 'pending_approval',
      dataScope: effectiveScope,
      occurredAt: fields.occurredAt ?? ts,
      confirmationState: fields.confirmationState ?? 'provisional',
    }));
    await linkBatch(graph, [
      { type: 'DistributionAssetTargetPage', from: assetRef, to: targetPage },
      { type: 'DistributionAssetCluster', from: assetRef, to: cluster },
      deliverable && { type: 'DistributionAssetDeliverable', from: assetRef, to: deliverable },
      { type: 'DistributionAssetDispatch', from: assetRef, to: dispatchRef },
      { type: 'DistributionAssetOwnerPerson', from: assetRef, to: ownerPerson },
    ]);
  });
}

async function validateExternalDistributionProposal({ distributionAsset, targetPage: inputTargetPage }, { objects }) {
  let row = distributionAsset ? await objects.read(distributionAsset) : null;
  if (!row && inputTargetPage) {
    const linkedAssets = await objects.follow(inputTargetPage, 'distributionAssets').catch(() => []);
    row = linkedAssets.find(a => a.properties?.status === 'pending_approval') ?? linkedAssets[0] ?? null;
  }
  if (!row) {
    return { valid: false, reason: '未找到待审的 DistributionAsset', distributionAssetId: null, status: null, hasTier2Dispatch: false, provenanceClean: false };
  }
  const assetRef = row.ref;
  const p = row.properties;
  const [[disp], [targetPage], [cluster]] = await allOrSerial([
    () => objects.follow(assetRef, 'externalDispatch'),
    () => objects.follow(assetRef, 'targetPage'),
    () => objects.follow(assetRef, 'cluster'),
  ]);
  const hasTier2Dispatch = Boolean(
    disp && disp.properties.governanceTier === 'tier2_hitl' && disp.properties.status === 'pending_approval',
  );
  const prov = targetPage && cluster
    ? await inspectExternalDistributionProvenance(objects, { targetPage: targetPage.ref, cluster: cluster.ref })
    : { ok: false, reason: '缺少 targetPage 或 cluster 关联' };

  let valid = true;
  let reason = null;
  if (p.status !== 'pending_approval') {
    valid = false;
    reason = `DistributionAsset 状态必须为 pending_approval，当前为 ${p.status}`;
  } else if (FORBIDDEN_PUBLIC_SCOPES.has(p.dataScope)) {
    valid = false;
    reason = `DistributionAsset dataScope=${p.dataScope} 违规`;
  } else if (!hasTier2Dispatch) {
    valid = false;
    reason = '缺少关联的待审批 Tier-2 ExternalDispatch';
  } else if (!prov.ok) {
    valid = false;
    reason = prov.reason;
  }
  return {
    valid,
    reason,
    distributionAssetId: row.ref.id,
    status: p.status,
    hasTier2Dispatch,
    provenanceClean: prov.ok,
  };
}

async function canVerifyExternalDistribution({ distributionAsset, publishedUrl, verificationReceipt }, { objects }) {
  const row = await readIfExists(objects, distributionAsset);
  if (!row) return false;
  if (!['pending_approval', 'published'].includes(row.properties?.status)) return false;
  if (typeof publishedUrl !== 'string' || !publishedUrl.startsWith('https://')) return false;
  if (typeof verificationReceipt !== 'string' || !verificationReceipt.trim()) return false;
  const [disp] = await objects.follow(distributionAsset, 'externalDispatch');
  if (!disp) return false;
  return ['approved', 'dispatched'].includes(disp.properties?.status);
}

function verifyExternalDistribution({
  distributionAsset,
  expectedRevision,
  publishedUrl,
  publishedAt,
  verificationReceipt,
  targetStatus,
  reviewDays,
}, context) {
  return context.edit(distributionAsset, async graph => {
    const row = await graph.read(distributionAsset);
    if (!['pending_approval', 'published'].includes(row.properties?.status)) {
      throw new Error(`DistributionAsset 状态为 ${row.properties?.status}，不可执行发布核验`);
    }
    const [disp] = await graph.follow(distributionAsset, 'externalDispatch');
    if (!disp || !['approved', 'dispatched'].includes(disp.properties?.status)) {
      throw new Error('关联 Tier-2 ExternalDispatch 尚未获批（须为 approved 或 dispatched）');
    }
    const pubAt = publishedAt ?? row.properties.publishedAt ?? nowIso(context);
    const days = reviewDays ?? 14;
    const reviewDueAt = new Date(Date.parse(pubAt) + days * 86400_000).toISOString();
    const nextStatus = targetStatus ?? (row.properties.status === 'pending_approval' ? 'published' : 'verified');
    await graph.edit(distributionAsset, expectedRevision, withUpdatedAt({
      status: nextStatus,
      publishedUrl,
      publishedAt: pubAt,
      verificationReceipt: verificationReceipt.trim(),
      reviewDueAt,
      dataScope: 'public_safe',
      confirmationState: 'confirmed',
    }));
  });
}

function reconcileGrowthFunnelAttribution({ hypothesis, opportunity, evidence, inquiryId }, context) {
  return context.edit(hypothesis, async graph => {
    await graph.read(hypothesis);
    await graph.read(opportunity);
    await ensureManyLinks(graph, 'GrowthHypothesisAttributedOpportunities', 'attributedOpportunities', hypothesis, [opportunity]);
    if (evidence) {
      await graph.read(evidence);
      await ensureManyLinks(graph, 'GrowthHypothesisEvidence', 'evidences', hypothesis, [evidence]);
    }
  });
}

export function handleSeoIndexRegression({ webPage, project, blockerOwnerPerson, reason }, context) {
  const depId = `dep-seo-index-${webPage.id}`.slice(0, 80);
  const depRef = ref('Dependency', depId);
  return context.edit(depRef, async graph => {
    const pageRow = await graph.read(webPage);
    const p = pageRow.properties;
    const pages = await context.objects.queryAll({ type: 'WebPage' });
    if (!pages.some(row => row.ref.id === webPage.id &&
        row.revision === pageRow.revision)) throw new Error('无法核实 SEO 页面归属');
    if (!canonicalWebPages(pages).some(row => row.ref.id === webPage.id)) return;
    const isCore = CORE_SEO_PAGE_ROLES.has(p.pageRole);
    const measured = p.htmlSignalsMeasured !== false && p.httpStatus !== 404;
    // HTTP availability has its own alert. Neither open nor close a canonical
    // regression on the strength of an old HTML observation.
    if (isCore && !measured && p.indexStatus === 'indexed') return;
    const hasRegression = p.indexStatus !== 'indexed' || (measured && p.canonicalOk === false);
    const existing = await readIfExists(graph, depRef);
    if (existing && (existing.properties.sourceSystem !== 'automate:rule-seo-index-regression' ||
        existing.properties.sourceId !== webPage.id)) throw new Error('SEO 依赖归属不一致');
    const ts = nowIso(context);
    if (!isCore || !hasRegression) {
      if (existing && existing.properties.status === 'active') {
        await graph.edit(depRef, existing.revision, withUpdatedAt({
          status: 'resolved',
          resolvedAt: ts,
          resolutionNote: '页面已恢复 indexed 且 canonicalOk 正常',
        }));
      }
      return;
    }
    const detail = reason ?? `核心页面 ${p.path} (${p.pageRole}) 索引异常：indexStatus=${p.indexStatus}, canonicalOk=${measured ? p.canonicalOk ?? 'unmeasured' : 'unmeasured'}`;
    if (existing) {
      if (existing.properties.status === 'active' && existing.properties.reason === detail.slice(0, 2000)) return;
      await graph.edit(depRef, existing.revision, withUpdatedAt({
        status: 'active',
        reason: detail.slice(0, 2000),
      }));
    } else {
      await graph.create(depRef, withCreateTimestamps({
        id: depId,
        name: `[SEO 索引回退] ${p.path}`.slice(0, 500),
        kind: 'blocks',
        status: 'active',
        reason: detail.slice(0, 2000),
        sourceSystem: 'automate:rule-seo-index-regression',
        sourceId: webPage.id,
        occurredAt: ts,
        confirmationState: 'provisional',
      }));
      const [pageOwner] = await graph.follow(webPage, 'ownerPerson').catch(() => []);
      const owner = blockerOwnerPerson ?? pageOwner?.ref ?? null;
      await linkBatch(graph, [
        { type: 'DependencyBlockedWebPage', from: depRef, to: webPage },
        project && { type: 'DependencyProject', from: depRef, to: project },
        owner && { type: 'DependencyBlockerOwnerPerson', from: depRef, to: owner },
      ]);
    }
  });
}

function handleSeoPipelineAuthStale({ dependencyId, pipelineName, reason, project, blockedTarget, blockerOwnerPerson }, context) {
  const depId = (dependencyId || 'dep-gsc-oauth').slice(0, 80);
  const depRef = ref('Dependency', depId);
  const receipt = isFoundryAction(context) ? depRef : undefined;
  return context.edit(depRef, async graph => {
    // Optional references are checked under the Action's write transaction
    // when supplied, including when the existing Dependency needs no new links.
    if (receipt) {
      if (project) await graph.read(project);
      if (blockerOwnerPerson) await graph.read(blockerOwnerPerson);
    }
    const existing = await readIfExists(graph, depRef);
    const ts = nowIso(context);
    const detail = `[${pipelineName}] ${reason}`.slice(0, 2000);
    if (existing) {
      // Idempotently update the single deduplicated Dependency — never create duplicate daily alerts!
      await graph.edit(depRef, existing.revision, withUpdatedAt({
        status: 'active',
        reason: detail,
        occurredAt: ts,
      }));
      return receipt;
    }
    await graph.create(depRef, withCreateTimestamps({
      id: depId,
      name: `[Pipeline 凭据/同步告警] ${pipelineName}`.slice(0, 500),
      kind: 'external_wait',
      status: 'active',
      reason: detail,
      sourceSystem: 'automate:rule-seo-pipeline-auth-stale',
      sourceId: pipelineName,
      occurredAt: ts,
      confirmationState: 'confirmed',
    }));
    const targetLink = blockedTarget && BLOCKABLE_LINK_BY_TYPE[blockedTarget.type]
      ? { type: BLOCKABLE_LINK_BY_TYPE[blockedTarget.type], from: depRef, to: blockedTarget }
      : null;
    await linkBatch(graph, [
      targetLink,
      project && { type: 'DependencyProject', from: depRef, to: project },
      blockerOwnerPerson && { type: 'DependencyBlockerOwnerPerson', from: depRef, to: blockerOwnerPerson },
    ]);
    return receipt;
  });
}

// ---- Read-Only SEO / GEO Ops Queries & Machinery 4-Drift Compliance Audit ----

async function listWebPages({ locale, pageRole, indexStatus } = {}, { objects }) {
  const where = compact({ locale, pageRole, indexStatus });
  // Choose the owner before filtering so a stale alias cannot reappear.
  const rows = canonicalWebPages(await objects.queryAll({ type: 'WebPage' }))
    .filter(row => Object.entries(where).every(([field, value]) => row.properties[field] === value));
  return {
    total: rows.length,
    items: rows.map(r => {
      const view = { ref: r.ref, revision: r.revision, ...r.properties };
      // A manual registration can retain a historical edit even when the source omits the field.
      if (view.htmlSignalsMeasured === false || view.httpStatus === 404) {
        delete view.canonicalOk;
        delete view.hreflangOk;
      }
      return view;
    }),
  };
}

async function listBuyerIntentClusters({ priority, intentType, locale } = {}, { objects }) {
  const where = compact({ priority, intentType, locale });
  const rows = await objects.queryAll({ type: 'BuyerIntentCluster', ...(Object.keys(where).length ? { where } : {}) });
  const primaryMap = await batchFollow(objects, rows, 'primaryPage');
  return {
    total: rows.length,
    items: rows.map(r => ({
      ref: r.ref,
      revision: r.revision,
      ...r.properties,
      primaryPageId: primaryMap.get(r.ref.id)?.[0]?.ref?.id ?? null,
    })),
  };
}

async function listGeoCitationRuns({ platform, runKind, measurementStatus } = {}, { objects }) {
  const where = compact({ platform, runKind, measurementStatus });
  const rows = await objects.queryAll({ type: 'GeoCitationRun', ...(Object.keys(where).length ? { where } : {}) });
  const measured = rows.filter(r => r.properties.measurementStatus === 'measured');
  const unmeasured = rows.filter(r => r.properties.measurementStatus !== 'measured');
  const summarize = subset => {
    const m = subset.filter(r => r.properties.measurementStatus === 'measured');
    const u = subset.filter(r => r.properties.measurementStatus !== 'measured');
    return {
      totalRuns: subset.length,
      measuredCount: m.length,
      unmeasuredCount: u.length,
      brandMentionedCount: m.filter(r => r.properties.brandMentioned === true).length,
      websiteCitedCount: m.filter(r => r.properties.websiteCited === true).length,
      vendorRecommendedCount: m.filter(r => r.properties.vendorRecommended === true).length,
      // Explicitly null ("未测量") when measuredCount === 0 — NEVER 0%!
      websiteCitationRate: m.length > 0 ? Number((m.filter(r => r.properties.websiteCited === true).length / m.length).toFixed(4)) : null,
    };
  };
  return {
    total: rows.length,
    measuredCount: measured.length,
    unmeasuredCount: unmeasured.length,
    byRunKind: {
      baseline_fixed: summarize(rows.filter(r => r.properties.runKind === 'baseline_fixed')),
      core_retest: summarize(rows.filter(r => r.properties.runKind === 'core_retest')),
      ad_hoc: summarize(rows.filter(r => r.properties.runKind === 'ad_hoc')),
    },
    items: rows.map(r => ({ ref: r.ref, revision: r.revision, ...r.properties })),
  };
}

async function listDistributionAssets({ channel, status } = {}, { objects }) {
  const where = compact({ channel, status });
  const rows = await objects.queryAll({ type: 'DistributionAsset', ...(Object.keys(where).length ? { where } : {}) });
  const dispatchMap = await batchFollow(objects, rows, 'externalDispatch');
  return {
    total: rows.length,
    items: rows.map(r => {
      const disp = dispatchMap.get(r.ref.id)?.[0];
      return {
        ref: r.ref,
        revision: r.revision,
        ...r.properties,
        externalDispatchId: disp?.ref?.id ?? null,
        externalDispatchStatus: disp?.properties?.status ?? null,
      };
    }),
  };
}

async function listGrowthHypotheses({ stage } = {}, { objects }) {
  const where = compact({ stage });
  const rows = await objects.queryAll({ type: 'GrowthHypothesis', ...(Object.keys(where).length ? { where } : {}) });
  const [pageMap, clusterMap, oppMap] = await allOrSerial([
    () => batchFollow(objects, rows, 'targetPage'),
    () => batchFollow(objects, rows, 'cluster'),
    () => batchFollow(objects, rows, 'attributedOpportunities'),
  ]);
  const stageCounts = {};
  for (const r of rows) {
    const s = r.properties.stage;
    stageCounts[s] = (stageCounts[s] ?? 0) + 1;
  }
  return {
    total: rows.length,
    stageCounts,
    items: rows.map(r => ({
      ref: r.ref,
      revision: r.revision,
      ...r.properties,
      targetPageId: pageMap.get(r.ref.id)?.[0]?.ref?.id ?? null,
      clusterId: clusterMap.get(r.ref.id)?.[0]?.ref?.id ?? null,
      attributedOpportunityIds: (oppMap.get(r.ref.id) ?? []).map(o => o.ref.id),
    })),
  };
}

export function shaPrefixMatches(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const la = a.trim().toLowerCase();
  const lb = b.trim().toLowerCase();
  if (!/^[0-9a-f]{7,64}$/.test(la) || !/^[0-9a-f]{7,64}$/.test(lb)) return false;
  const minLen = Math.min(la.length, lb.length);
  return la.slice(0, minLen) === lb.slice(0, minLen);
}

/**
 * Extract the authoritative attested deployment SHA for a GrowthHypothesis:
 *   1. Direct `GrowthHypothesis.deployedSha` (persisted by v0.8.1+ ConfirmWebPageDeployment), OR
 *   2. Latest confirmed `mdn_deploy_readback` Evidence linked to this hypothesis
 *      (`sourceVersion: "sha:<deployedSha>"` / `sourceId: "<hypId>:<deployedSha>"`),
 *      preserving backward compatibility with pre-v0.8.1 confirmed deployments (e.g. PR #36 / #38).
 */
export function resolveAttestedDeployReceipt(hyp, linkedEvidences = []) {
  const p = hyp?.properties ?? {};
  const hypId = hyp?.ref?.id ?? p.id ?? '';
  if (typeof p.deployedSha === 'string' && /^[0-9a-fA-F]{7,64}$/.test(p.deployedSha.trim())) {
    return {
      attestedDeployedSha: p.deployedSha.trim(),
      source: 'hypothesis_property',
      evidenceRef: p.deploymentEvidenceRef ?? null,
    };
  }
  const candidates = [];
  for (const ev of linkedEvidences ?? []) {
    const ep = ev?.properties ?? {};
    if (ep.confirmationState !== 'confirmed') continue;
    if (ep.sourceSystem !== 'mdn_deploy_readback') continue;
    const idPrefix = `ev-deploy-${hypId}-`;
    const sourceIdMatches = typeof ep.sourceId === 'string' && ep.sourceId.startsWith(`${hypId}:`);
    const evIdMatches = typeof ev?.ref?.id === 'string' && ev.ref.id.startsWith(idPrefix);
    if (!sourceIdMatches && !evIdMatches) continue;
    let sha = null;
    const svMatch = typeof ep.sourceVersion === 'string' ? /^sha:([0-9a-fA-F]{7,64})$/.exec(ep.sourceVersion.trim()) : null;
    if (svMatch) {
      sha = svMatch[1];
    } else if (sourceIdMatches) {
      const tail = ep.sourceId.slice(`${hypId}:`.length).trim();
      if (/^[0-9a-fA-F]{7,64}$/.test(tail)) sha = tail;
    }
    if (!sha) continue;
    const tsMs = Date.parse(ep.occurredAt ?? ep.recordedAt ?? ep.updatedAt ?? '');
    candidates.push({
      attestedDeployedSha: sha,
      source: 'deploy_readback_evidence',
      evidenceRef: ep.sourceRef ?? ev?.ref?.id ?? null,
      tsMs: Number.isFinite(tsMs) ? tsMs : 0,
    });
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.tsMs - a.tsMs);
  return candidates[0];
}

/**
 * Evaluate release_drift for a single GrowthHypothesis.
 * Returns null when compliant, or a structured drift object when non-compliant.
 */
export function evaluateGrowthReleaseDrift({ hyp, targetPage, linkedEvidences = [] }) {
  const p = hyp?.properties ?? {};
  const stage = p.stage;
  if (stage !== 'pr_merged' && stage !== 'deployed') return null;

  const pageSha = targetPage?.properties?.deployedSha ?? null;
  const mergeSha = p.mergeSha ?? null;
  const targetPageId = targetPage?.ref?.id ?? null;

  if (stage === 'pr_merged') {
    return {
      hypothesisId: hyp.ref.id,
      stage,
      mergeSha,
      targetPageId,
      pageDeployedSha: pageSha,
      reason: 'PR 已合并但尚未回读确认线上部署（stage 仍为 pr_merged）',
    };
  }

  // stage === 'deployed'
  if (!pageSha) {
    return {
      hypothesisId: hyp.ref.id,
      stage,
      mergeSha,
      targetPageId,
      pageDeployedSha: null,
      reason: '目标页面缺失线上 deployedSha，无法验证部署生效',
    };
  }

  const deployedAt = p.deployedAt ?? null;
  const deployedMs = deployedAt ? Date.parse(deployedAt) : Number.NaN;
  if (!deployedAt || !Number.isFinite(deployedMs)) {
    return {
      hypothesisId: hyp.ref.id,
      stage,
      mergeSha,
      targetPageId,
      pageDeployedSha: pageSha,
      reason: 'stage=deployed 但缺失合法 deployedAt 时间戳',
    };
  }

  const mergedAt = p.mergedAt ?? p.occurredAt ?? null;
  const mergedMs = mergedAt ? Date.parse(mergedAt) : Number.NaN;
  if (mergedAt && Number.isFinite(mergedMs) && deployedMs < mergedMs) {
    return {
      hypothesisId: hyp.ref.id,
      stage,
      mergeSha,
      targetPageId,
      pageDeployedSha: pageSha,
      mergedAt,
      deployedAt,
      reason: `deployedAt (${deployedAt}) 早于 mergedAt (${mergedAt})，部署时间线异常`,
    };
  }

  // Path 1: Direct single-PR deploy where page.deployedSha matches mergeSha
  if (shaPrefixMatches(pageSha, mergeSha)) {
    return null;
  }

  // Path 2: Attested batched descendant deploy (ConfirmWebPageDeployment receipt on hypothesis or confirmed mdn_deploy_readback Evidence)
  const receipt = resolveAttestedDeployReceipt(hyp, linkedEvidences);
  if (receipt && shaPrefixMatches(pageSha, receipt.attestedDeployedSha)) {
    return null;
  }

  return {
    hypothesisId: hyp.ref.id,
    stage,
    mergeSha,
    attestedDeployedSha: receipt?.attestedDeployedSha ?? null,
    targetPageId,
    pageDeployedSha: pageSha,
    reason: receipt
      ? '线上部署 SHA 与 mergeSha 及已确认的合批部署回执 SHA 均不一致（可能发生回滚或未确认覆盖）'
      : '线上部署 SHA 与 mergeSha 不一致且缺失已确认的合批部署回执',
  };
}

export async function checkGrowthMachineryCompliance({ referenceTime } = {}, context) {
  const { objects } = context;
  const now = referenceTime ?? nowIso(context);
  const [pages, hypotheses, distAssets, geoRuns] = await allOrSerial([
    () => objects.queryAll({ type: 'WebPage' }),
    () => objects.queryAll({ type: 'GrowthHypothesis' }),
    () => objects.queryAll({ type: 'DistributionAsset' }),
    () => objects.queryAll({ type: 'GeoCitationRun' }),
  ]);

  const approvedCasePages = pages.filter(p => p.properties.contentIdentity === 'approved_client_case');
  const publishedAssets = distAssets.filter(a => ['published', 'verified'].includes(a.properties.status));
  const [hypPageMap, hypEvMap, pageEvMap, distDispMap] = await allOrSerial([
    () => batchFollow(objects, hypotheses, 'targetPage'),
    () => batchFollow(objects, hypotheses, 'evidences'),
    () => batchFollow(objects, approvedCasePages, 'evidences'),
    () => batchFollow(objects, publishedAssets, 'externalDispatch'),
  ]);

  // 1. Release drift: PR merged without deploy confirmation, or deployed without matching direct/batched attested SHA or valid timeline
  const releaseDrifts = [];
  for (const hyp of hypotheses) {
    const targetPage = hypPageMap.get(hyp.ref.id)?.[0];
    const linkedEvidences = hypEvMap.get(hyp.ref.id) ?? [];
    const drift = evaluateGrowthReleaseDrift({ hyp, targetPage, linkedEvidences });
    if (drift) releaseDrifts.push(drift);
  }

  // 2. Claim drift: approved_client_case WebPage without any confirmed Evidence link
  const claimDrifts = [];
  for (const page of pages) {
    if (page.properties.contentIdentity === 'approved_client_case') {
      const evs = pageEvMap.get(page.ref.id) ?? [];
      const confirmed = evs.filter(e => e.properties?.confirmationState === 'confirmed');
      if (confirmed.length === 0) {
        claimDrifts.push({
          webPageId: page.ref.id,
          path: page.properties.path,
          reason: 'WebPage.contentIdentity=approved_client_case 但未关联任何已确认 Evidence',
        });
      }
    }
  }

  // 3. Receipt drift: published/verified DistributionAsset missing publishedUrl or approved ExternalDispatch
  const receiptDrifts = [];
  for (const asset of distAssets) {
    const p = asset.properties;
    if (p.status === 'published' || p.status === 'verified') {
      const disp = distDispMap.get(asset.ref.id)?.[0];
      const dispApproved = Boolean(disp && ['approved', 'dispatched'].includes(disp.properties?.status));
      if (!p.publishedUrl || !dispApproved) {
        receiptDrifts.push({
          distributionAssetId: asset.ref.id,
          status: p.status,
          hasPublishedUrl: Boolean(p.publishedUrl),
          externalDispatchStatus: disp?.properties?.status ?? null,
          reason: !p.publishedUrl
            ? 'DistributionAsset 标为 published/verified 但缺失 publishedUrl'
            : 'DistributionAsset 标为 published/verified 但未关联已批准 ExternalDispatch',
        });
      }
    }
  }

  // 4. Metric-definition drift: unmeasured GeoCitationRun carrying non-null boolean metrics or websiteCited=true without citedUrls
  const metricDefinitionDrifts = [];
  for (const run of geoRuns) {
    const p = run.properties;
    if (p.measurementStatus !== 'measured') {
      const leakedFields = ['brandMentioned', 'entityAccurate', 'websiteCited', 'vendorRecommended']
        .filter(k => p[k] !== undefined && p[k] !== null);
      if (leakedFields.length > 0) {
        metricDefinitionDrifts.push({
          geoCitationRunId: run.ref.id,
          measurementStatus: p.measurementStatus,
          leakedFields,
          reason: '缺测 GeoCitationRun 不应携带非空布尔指标（严禁缺测计为 0/false）',
        });
      }
    } else if (p.websiteCited === true && (!Array.isArray(p.citedUrls) || p.citedUrls.length === 0)) {
      metricDefinitionDrifts.push({
        geoCitationRunId: run.ref.id,
        measurementStatus: p.measurementStatus,
        reason: 'websiteCited=true 但 citedUrls 为空',
      });
    }
  }

  const totalDrifts =
    releaseDrifts.length + claimDrifts.length + receiptDrifts.length + metricDefinitionDrifts.length;

  return {
    processModel: 'MDN_Growth_Closed_Loop',
    evaluatedAt: now,
    compliant: totalDrifts === 0,
    totalDrifts,
    drifts: {
      release_drift: releaseDrifts,
      claim_drift: claimDrifts,
      receipt_drift: receiptDrifts,
      metric_definition_drift: metricDefinitionDrifts,
    },
  };
}

async function getSeoGeoOpsOverview({ referenceTime } = {}, context) {
  const { objects } = context;
  const now = referenceTime ?? nowIso(context);
  const [pageRows, clusters, hypotheses, distAssets, geoRuns, compliance] = await allOrSerial([
    () => objects.queryAll({ type: 'WebPage' }),
    () => objects.queryAll({ type: 'BuyerIntentCluster' }),
    () => objects.queryAll({ type: 'GrowthHypothesis' }),
    () => objects.queryAll({ type: 'DistributionAsset' }),
    () => objects.queryAll({ type: 'GeoCitationRun' }),
    () => checkGrowthMachineryCompliance({ referenceTime: now }, context),
  ]);
  const pages = canonicalWebPages(pageRows);
  const oppMap = await batchFollow(objects, hypotheses, 'attributedOpportunities');
  const attributedOppIds = new Set();
  for (const opps of oppMap.values()) {
    for (const o of opps) attributedOppIds.add(o.ref.id);
  }
  const activeStages = new Set(['identified', 'evidence_ready', 'pr_opened', 'pr_merged', 'deployed', 'recrawled', 'observing']);
  const measuredRuns = geoRuns.filter(r => r.properties.measurementStatus === 'measured');
  const unmeasuredRuns = geoRuns.filter(r => r.properties.measurementStatus !== 'measured');
  const corePages = pages.filter(p => ['homepage', 'p1_commercial', 'decision_guide'].includes(p.properties.pageRole));

  return {
    generatedAt: now,
    kpis: {
      totalWebPages: pages.length,
      indexedCanonicalPages: pages.filter(p => p.properties.indexStatus === 'indexed').length,
      coreCommercialAndDecisionPages: corePages.length,
      totalBuyerIntentClusters: clusters.length,
      p1IntentClusters: clusters.filter(c => c.properties.priority === 'P1').length,
      activeGrowthHypotheses: hypotheses.filter(h => activeStages.has(h.properties.stage)).length,
      attributedQualifiedOpportunities: attributedOppIds.size,
      pendingDistributionApprovals: distAssets.filter(d => d.properties.status === 'pending_approval').length,
      measuredGeoRuns: measuredRuns.length,
      unmeasuredGeoRuns: unmeasuredRuns.length,
      geoWebsiteCitationRate: measuredRuns.length > 0
        ? Number((measuredRuns.filter(r => r.properties.websiteCited === true).length / measuredRuns.length).toFixed(4))
        : null,
      geoCitationRateStatus: measuredRuns.length > 0 ? 'measured' : '未测量',
    },
    bottlenecks: {
      // A current-state, in-app alert. No external action or inference about search indexing.
      httpNotFound: pages.filter(p => p.properties.httpStatus === 404).map(({ ref, properties }) => ({
        id: ref.id, path: properties.path, httpStatus: 404, observedAt: properties.httpObservedAt ?? null,
      })),
      prMergedAwaitingDeploy: hypotheses.filter(h => h.properties.stage === 'pr_merged').map(h => h.ref.id),
      deployedAwaitingRecrawl: hypotheses.filter(h => h.properties.stage === 'deployed').map(h => h.ref.id),
      distributionPendingApproval: distAssets.filter(d => d.properties.status === 'pending_approval').map(d => d.ref.id),
    },
    machineryCompliance: compliance,
  };
}

// 两个制品独立部署。只认同源、同语言且已实测的规范目标，拒绝路径规范化造成的歧义。
function registeredLocalePage(origin, entry, now) {
  const p = entry?.properties;
  return !!p?.id && entry.ref?.type === 'WebPage' && entry.ref.id === p.id && p.dataScope === 'public_safe' &&
    typeof p.recordedAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(p.recordedAt) && Date.parse(p.recordedAt) <= now &&
    typeof p.path === 'string' && p.path.startsWith('/') && !p.path.includes('//') &&
    !/[^a-zA-Z0-9_./~-]/.test(p.path) && !p.path.split('/').some(s => s === '.' || s === '..') &&
    p.url === origin + p.path && p.locale === (/^\/zh(?:\/|$)/.test(p.path) ? 'zh' : 'en');
}

// 新登记、历史 404 或未测的目标必须先单页独立直连核实 200 和标签，再经原生登记、预览确认。
// 不可用 301 响应、当前候选行或手填状态替代既有观测。
function registeredRedirectIssue(origin, from, to, path, now) {
  if (!['https://www.mandonothing.com', 'https://mandonothing.com'].includes(origin) ||
      !registeredLocalePage(origin, from, now) || !registeredLocalePage(origin, to, now) ||
      from.ref.id === to.ref.id || from.properties.locale !== to.properties.locale ||
      to.properties.path !== path || from.properties.path === path) return 'REDIRECT_TARGET_UNVERIFIED';
  const target = to.properties;
  if (target.httpStatus !== 200 || target.htmlSignalsMeasured !== true ||
      target.canonicalOk !== true || target.hreflangOk !== true ||
      typeof target.httpObservedAt !== 'string' || !(Date.parse(target.httpObservedAt) <= now) ||
      !(Date.parse(target.httpObservedAt) >= Date.parse(target.recordedAt))) return 'TARGET_PRIOR_OBSERVATION_REQUIRED';
}

// Executed by the native pipeline before indexing. A registered URL can also have
// historical alias objects, which must never receive a new observation.
export async function verifyRegisteredWebPageCrawl(input, { objects }) {
  const row = normalizePipelineRow(input);
  const fail = reason => { throw new Error('站点巡检核验失败 ' + reason); };
  const status = row.httpStatus;
  if (![200, 301, 404].includes(status)) fail('HTTP_STATUS_UNVERIFIED');
  if (!isCanonicalHttpsUrl(row.url, row.path)) fail('UNTRUSTED_URL');
  const url = new URL(row.url);
  if (!['https://www.mandonothing.com', 'https://mandonothing.com'].includes(url.origin) ||
      row.url !== url.origin + url.pathname || row.path !== url.pathname ||
      row.sourceSystem !== 'pipe-mdn-site-crawl' || row.sourceId !== row.path) fail('UNTRUSTED_URL');
  const at = Date.parse(row.httpObservedAt);
  if (!Number.isFinite(at) || new Date(at).toISOString() !== row.httpObservedAt ||
      at > Date.now() || row.occurredAt !== row.httpObservedAt ||
      row.sourceVersion !== 'crawl:' + row.httpObservedAt.slice(0, 10)) fail('UNVERIFIED_TIME');
  const pages = canonicalWebPages(await objects.queryAll({ type: 'WebPage' }));
  const page = pages.find(p => p.ref.id === row.id);
  if (!page || ['id', 'url', 'path', 'locale', 'name', 'contentIdentity', 'dataScope', 'pageRole']
    .some(k => page.properties[k] !== row[k])) fail('UNREGISTERED_OWNER');
  const old = page.properties;
  if (old.httpObservedAt && (at < Date.parse(old.httpObservedAt) ||
      (row.httpObservedAt === old.httpObservedAt && status !== old.httpStatus))) fail('STALE_RESPONSE');
  const { redirectTargetPath, ...observation } = row;
  if (status === 301) {
    if (typeof redirectTargetPath !== 'string' || input.redirectTargetPath !== redirectTargetPath) fail('REDIRECT_TARGET_UNVERIFIED');
    const target = pages.find(p => p.properties.url === url.origin + redirectTargetPath);
    const issue = registeredRedirectIssue(url.origin, page, target, redirectTargetPath, Date.now());
    if (issue) fail(issue);
    if (at < Date.parse(old.recordedAt) || at < Date.parse(target.properties.recordedAt)) {
      fail('REDIRECT_TARGET_UNVERIFIED');
    }
  } else if (redirectTargetPath !== undefined) fail('UNEXPECTED_REDIRECT_TARGET');
  if (status === 200 && (row.canonicalOk !== true || row.hreflangOk !== true)) fail('SEO_TAG_MISMATCH');
  if (status !== 200 && (row.canonicalOk !== undefined || row.hreflangOk !== undefined ||
      (row.htmlSignalsMeasured !== undefined && row.htmlSignalsMeasured !== false) ||
      row.indexStatus !== 'unknown')) fail('NO_HTML_EXPECTED');
  if (!['noindex_intended', 'unknown'].includes(row.indexStatus)) fail('GSC_OWNED');
  // A direct robots directive is crawl evidence. Removing it only establishes
  // unknown, never indexed. GSC remains first in the WebPage source policy.
  const indexStatus = status === 200 && (row.indexStatus === 'noindex_intended' || old.indexStatus === 'noindex_intended')
    ? row.indexStatus : old.indexStatus;
  return {
    ...observation, indexStatus, htmlSignalsMeasured: status === 200,
    canonicalOk: status === 200 ? true : null, hreflangOk: status === 200 ? true : null,
    http_latency_ms: buildDefaultWebPageTspRefs(row.id).httpLatencyMs,
  };
}

// Executed by pipe-mdn-gsc-sync v1.1.0 before indexing: keeps /hyperframes/* and
// unregistered leaked URLs quarantined while letting registered retired pages pass
// without false sitemap_unregistered_leaked_url quarantine spikes.
export async function verifyRegisteredWebPageGsc(input, { objects }) {
  const row = normalizePipelineRow(input);
  const fail = reason => { throw new Error('站点 GSC 核验失败 ' + reason); };
  if (typeof row.path !== 'string' || /^\/hyperframes(?:\/|$)/i.test(row.path)) fail('HYPERFRAMES_LEAK');
  if (!isCanonicalHttpsUrl(row.url, row.path)) fail('UNTRUSTED_URL');
  const url = new URL(row.url);
  if (!['https://www.mandonothing.com', 'https://mandonothing.com'].includes(url.origin) ||
      row.url !== url.origin + url.pathname || row.path !== url.pathname) fail('UNTRUSTED_URL');
  const inSitemap = row.inSitemap === true || row.inSitemap === 'true';
  if (!inSitemap) {
    const pages = canonicalWebPages(await objects.queryAll({ type: 'WebPage' }));
    const owner = pages.find(p => p.ref.id === row.id);
    if (!owner || ['id', 'url', 'path', 'locale'].some(k => owner.properties[k] !== row[k])) {
      fail('UNREGISTERED_LEAKED_URL');
    }
  }
  const { inSitemap: _omitInSitemap, ...clean } = row;
  return clean;
}

function makeSeoGeoSourceProjection(objectType, fieldMapping) {
  return {
    fields: Object.keys(fieldMapping),
    async assertCurrent() {},
    async apply(graph, name, _input, result) {
      const rows = Array.isArray(result?.items) ? result.items : [];
      const batch = [];
      for (const row of rows) {
        if (!row || typeof row !== 'object' || typeof row.id !== 'string') continue;
        const mapped = {};
        for (const [propName, sourceKey] of Object.entries(fieldMapping)) {
          const val = row[sourceKey] !== undefined ? row[sourceKey] : row[propName];
          if (val !== undefined) mapped[propName] = val;
        }
        batch.push({ ref: ref(objectType, row.id), properties: mapped });
      }
      if (batch.length) {
        await graph.ingestBatch(batch, name);
      }
      return {
        receipt: batch[0]?.ref ?? ref('Evidence', 'source-sync:' + name),
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Item #176 Phase 2: Native pipe-mdn-intent-cluster-refresh (Contracts B & C)
// ---------------------------------------------------------------------------

// 无显式分隔符时，账号须含数字或下划线，避免误删 production line、mobile banking 等技术词。
const INTENT_CONTACT = /(?:(?<!企业)微信|加微信|手机|电话(?:号码?)?|(?<![A-Za-z0-9])(?:vx|wx|wechat|whatsapp|telegram|line|tel|mobile)(?![A-Za-z]))(?:\s*(?:号|id))?(?:\s*(?:[:：]|是|为|\bis\b)\s*[A-Za-z0-9_.+-]{5,}|(?:\s+|(?<=微信号?|手机号?|电话(?:号码?)?))(?=[A-Za-z0-9_.+-]*[\d_])[A-Za-z0-9_.+-]{5,})/i;
const INTENT_CONTACT_GLOBAL = new RegExp(INTENT_CONTACT.source, 'gi');
const INTENT_GENERIC_PEERS = new Set([
  '我', '未知', '飞书单聊', '飞书会话', '飞书邮件联系人', 'gmail联系人',
  '外部联系人', '已过滤来源', '未知联系人', 'unknown', 'external contact',
]);

function normalizeIntentText(value) {
  return String(value ?? '').normalize('NFKC').replace(/[\u2010-\u2015\u2212\uFF0D]/g, '-').replace(/\s+/g, ' ').trim();
}

const INTENT_PII_PATTERNS = Object.freeze([
  /https?:\/\/\S+/gi,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
  /(?:\+|\b00)\d(?:[\s().\-/_．]*\d){7,17}(?!\d)/g,
  /(?<![A-Za-z0-9])1[3-9]\d{9}(?![A-Za-z0-9])/g,
  /(?<![A-Za-z0-9-])(?:\+\d{1,3}[\s().\-/_．]?)?(?:\(\d{2,4}\)[\s().\-/_．]?)?\d{3,4}[\s().\-/_．]\d{3,4}[\s().\-/_．]\d{3,4}(?![A-Za-z0-9-])/g,
  /\b(?:wxid_[A-Za-z0-9_-]+|ou_[A-Za-z0-9_-]+|oc_[A-Za-z0-9_-]+)\b/g,
  /\b(?:sk-[A-Za-z0-9_-]{16,}|mdn_[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g,
  /(?<![\d])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![\d])/g,
  /(?<![\d])62\d{14,17}(?![\d])/g,
]);

const INTENT_CONFIDENTIAL_SCOPES = new Set(['client_confidential', 'executive_only']);
const INTENT_CONFIRMED_EVIDENCE_KINDS = new Set(['meeting_minutes', 'outreach_activity', 'confirmed_scope']);
const INTENT_HIGH_SIGNAL_TRIAGE_STATES = new Set(['signal_submitted', 'decision_escalated']);
const INTENT_ACTIVE_OPP_STAGES = new Set(OPPORTUNITY_ACTIVE_STAGES);
const INTENT_SEMANTIC_MERGE_THRESHOLD = 0.86;
const INTENT_SEMANTIC_AMBIGUITY_MARGIN = 0.02;
const INTENT_MIN_28D_IMPRESSIONS = 3;
const INTENT_DEFAULT_MIN_PAIN_FREQUENCY = 2;
const INTENT_MAX_FAN_OUT_QUERIES = 24;

const INTENT_STOPWORDS_EN = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'what', 'how', 'when', 'where', 'which', 'why',
  'into', 'onto', 'over', 'under', 'about', 'after', 'before', 'between', 'through', 'during',
  'our', 'your', 'their', 'they', 'them', 'are', 'was', 'were', 'been', 'have', 'has', 'had', 'will',
  'can', 'could', 'should', 'would', 'need', 'needs', 'want', 'wants', 'using', 'used', 'use',
  'team', 'teams', 'company', 'client', 'customer', 'buyer', 'buyers', 'meeting', 'notes', 'call',
  'summary', 'follow', 'followup', 'discussion', 'discussed', 'asked', 'issue', 'issues', 'problem',
]);

const INTENT_SAFE_LATIN_DOMAIN_TERMS = new Set([
  'enterprise', 'logistics', 'freight', 'insurance', 'foundry', 'palantir', 'feishu', 'lark',
  'mandonothing', 'mandoforge', 'ontology', 'agent', 'agents', 'workflow', 'workflows', 'writeback',
  'governance', 'pilot', 'claims', 'ocean', 'shipping', 'transshipment', 'replanning', 'retail',
  'supply', 'credit', 'hospital', 'apac', 'singapore', 'china', 'integration', 'alternative',
  'audit', 'approval', 'erp', 'crm', 'mes', 'rag', 'seo', 'geo', 'b2b', 'fde',
  'ai', 'bi', 'it', 'os', 'ml', 'qa', 'ui', 'ux', 'pr', 'ci', 'cd', 'sdd', 'tdd',
  'kpi', 'roi', 'sla', 'api', 'sdk', 'sql', 'csv', 'gsc', 'tsp', 'mcp', 'llm', 'p1', 'p2', 'en', 'zh',
  // Common 2-letter English function words so short registered names never corrupt grammar
  'an', 'as', 'at', 'be', 'by', 'do', 'go', 'if', 'in', 'is', 'no', 'of', 'on', 'or', 'so', 'to', 'up', 'us', 'we',
]);

const INTENT_SAFE_CJK_DOMAIN_TERMS = new Set([
  '企业', '物流', '货代', '海运', '保险', '理赔', '科技', '信息', '软件', '系统', '智能', '数据',
  '服务', '中国', '亚太', '官网', '飞书', '本体', '架构', '方案', '试点', '治理', '风控', '财务',
  '审批', '对账', '写回', '集成', '替代', '报价', '询盘', '工作流', '智能体',
]);

const INTENT_CACHE_BY_GRAPH = new WeakMap();

export function normalizeIntentQuery(raw) {
  return String(raw ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeIntentPath(raw) {
  const s = String(raw ?? '').trim().split(/[?#]/)[0];
  if (!s) return '/';
  const withSlash = s.startsWith('/') ? s : `/${s}`;
  return withSlash.replace(/\/{2,}/g, '/');
}

function canonicalPathKey(raw) {
  const norm = normalizeIntentPath(raw);
  return norm === '/' ? '/' : norm.replace(/\/+$/, '');
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function cosineSimilarity(vecA, vecB) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i += 1) {
    const a = vecA[i];
    const b = vecB[i];
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  if (normA <= 0 || normB <= 0) return 0;
  return dot / Math.sqrt(normA * normB);
}

function extractPeerLabelRedactTerms(rawLabel) {
  if (typeof rawLabel !== 'string') return [];
  const label = normalizeIntentText(rawLabel).toLowerCase();
  const name = label.replace(/^(?:飞书单聊|微信单聊|飞书群聊|微信群聊)[·:：\s-]+/, '');
  const terms = [label, name];
  // NFKC 已将全角括号和逗号转换为半角。
  for (const [, members] of name.matchAll(/\(([^)]+)\)/g)) {
    terms.push(...members.split(/[、,/]/));
  }
  return terms.flatMap(term => {
    const trimmed = term.trim();
    return /^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)+$/.test(trimmed)
      ? [trimmed, trimmed.replaceAll('.', ' ')] : [trimmed];
  }).filter(term => term.length >= 2 && !INTENT_GENERIC_PEERS.has(term));
}

export function sanitizeIntentSignalText(raw, { redactTerms = [], peerLabels = [], maxLen = 400 } = {}) {
  if (raw === null || raw === undefined) return '';
  let text = normalizeIntentText(raw);
  for (const re of INTENT_PII_PATTERNS) {
    text = text.replace(re, ' ');
  }
  // Remove explicit confidential tags or boilerplate prefixes
  text = text.replace(/\b(?:client_confidential|executive_only)\b/gi, ' ');
  text = text.replace(/\[(?:AIP|会后跟进|机密|内部)[^\]]*\]/gi, ' ');

  // 对端名称仅用于本条信号。先移除完整名称，避免登记别名先截断姓名。
  const peers = new Set((Array.isArray(peerLabels) ? peerLabels : []).flatMap(extractPeerLabelRedactTerms));
  const terms = Array.isArray(redactTerms) ? redactTerms : [];
  const ordered = peers.size ? [...peers, ...terms].sort((a, b) => b?.length - a?.length) : terms;
  if (ordered.length) {
    for (const term of ordered) {
      if (!term || typeof term !== 'string') continue;
      const lower = normalizeIntentText(term).toLowerCase();
      if (!peers.has(lower) && (lower.length < 2 || INTENT_SAFE_CJK_DOMAIN_TERMS.has(lower) ||
          INTENT_SAFE_LATIN_DOMAIN_TERMS.has(lower) || INTENT_STOPWORDS_EN.has(lower))) continue;
      const mixed = /\p{Script=Han}/u.test(lower);
      const pattern = mixed ? [...lower.replace(/ /g, '')].map(escapeRegExp).join('\\s*')
        : `(?<![A-Za-z0-9])${escapeRegExp(lower)}(?![A-Za-z0-9])`;
      text = text.replace(new RegExp(pattern, 'giu'), ' ');
    }
  }

  // 登记名和对端姓名可能带有 Line 等标签，必须先移除完整名称。
  text = text.replace(INTENT_CONTACT_GLOBAL, ' ').replace(/\s+/g, ' ').trim();
  // 无法确认已完整移除的联系方式或身份标识不能进入语义索引。
  if (INTENT_CONTACT.test(text) || /@|\+\s*\d|\b(?:wxid|ou|oc)_|(?:(?<!企业)微信|邮箱|电话|(?<![A-Za-z0-9])(?:email|phone)(?![A-Za-z]))\s*[:：]\s*\S/i.test(text)) return '';
  // 仅在号码检查中豁免独立日期和带前缀的标准号，联系方式上下文仍从严检查。
  const numericCheck = /(?:\b(?:call|tel|mobile|phone|fax|whatsapp)\b|电话|手机|联系)/i.test(text) ? text :
    text.replace(/\b(?:ISO(?:\/IEC)?|GB(?:\/T)?)\s+\d{3,6}[-:]\d{4}\b(?![\s().\-/_．]*\d)/gi, ' ')
      .replace(/(?<!\d[\s().\-/_．]*)\b(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])\b(?![\s().\-/_．]*\d)/g, ' ');
  if (/(?:\d[\s().\-/_．]*){7}/.test(numericCheck)) return '';
  return maxLen > 0 ? text.slice(0, maxLen).trim() : text;
}

function detectTextLocale(text) {
  const s = String(text ?? '');
  const cjkChars = (s.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latinChars = (s.match(/[A-Za-z]/g) ?? []).length;
  if (cjkChars >= 2 && (latinChars === 0 || cjkChars / (cjkChars + latinChars) >= 0.15)) {
    return 'zh';
  }
  return 'en';
}

function extractTopicTokens(text) {
  const norm = normalizeIntentQuery(text);
  const tokens = new Set();
  for (const w of norm.match(/[a-z0-9][a-z0-9_-]{1,}/g) ?? []) {
    if (!INTENT_STOPWORDS_EN.has(w)) tokens.add(w);
  }
  const cjkRuns = norm.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const run of cjkRuns) {
    if (run.length <= 4) {
      tokens.add(run);
    } else {
      for (let i = 0; i <= run.length - 2; i += 1) {
        tokens.add(run.slice(i, i + 2));
      }
    }
  }
  return tokens;
}

function tokenJaccard(setA, setB) {
  if (!setA?.size || !setB?.size) return 0;
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

export function inferIntentType(text, path = '') {
  const combined = `${normalizeIntentQuery(text)} ${normalizeIntentPath(path).toLowerCase()}`;
  if (/\b(?:alternative|vs|versus|compare|comparison|palantir|foundry|replace)\b|替代|对比|比较|差异/.test(combined)) {
    return 'alternative_comparison';
  }
  if (/\b(?:pilot|poc|acceptance|scoping|timeline|cost|pricing|budget|4-week|4 week|roi)\b|试点|验收|周期|预算|报价|排期/.test(combined)) {
    return 'pilot_scoping';
  }
  if (/\b(?:freight|ocean|shipping|transshipment|claims|insurance|mes|manufacturing|factory|hospital|retail|supply|cargo|customs)\b|货代|海运|甩柜|理赔|保险|工厂|排产|停机|供应链|医院|零售/.test(combined)) {
    return 'vertical_pain';
  }
  if (/\b(?:feishu|lark|inquiry|crm|bitable|idempotent|webhook|sync|workflow|intake|dedup|dedupe|dispatch)\b|飞书|询盘|多维表格|幂等|防重|工作流|同步|跟进/.test(combined)) {
    return 'system_workflow';
  }
  return 'architecture_governance';
}

export function mergeFanOutQueries(existingQueries = [], additions = [], maxItems = INTENT_MAX_FAN_OUT_QUERIES) {
  const result = [];
  const seen = new Set();
  for (const raw of existingQueries) {
    const cleaned = String(raw ?? '').normalize('NFKC').trim().slice(0, 500);
    if (!cleaned) continue;
    const key = normalizeIntentQuery(cleaned);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= maxItems) return result;
  }
  for (const raw of additions) {
    const cleaned = String(raw ?? '').normalize('NFKC').trim().slice(0, 500);
    if (!cleaned) continue;
    const key = normalizeIntentQuery(cleaned);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= maxItems) return result;
  }
  return result;
}

export function buildClusterTspRef(clusterId, metricKey, unit) {
  return {
    sync: 'mdn-intent-cluster-refresh',
    seriesId: `${clusterId}:${metricKey}`,
    valueKind: 'numeric',
    unit,
  };
}

function isProbablyJsonBlob(text) {
  const trimmed = String(text ?? '').trim();
  return (trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'));
}

export function extractSanitizedPainThemes(
  rawSignals = [],
  { redactTerms = [], minFrequency = INTENT_DEFAULT_MIN_PAIN_FREQUENCY } = {},
) {
  const prepared = [];
  for (const sig of Array.isArray(rawSignals) ? rawSignals : []) {
    if (!sig || typeof sig !== 'object') continue;
    if (sig.sourceSystem === 'social_job_leads') continue;
    if (INTENT_CONFIDENTIAL_SCOPES.has(sig.dataScope)) continue;
    const rawText = String(sig.text ?? '').trim();
    if (!rawText || isProbablyJsonBlob(rawText)) continue;
    const sanitized = sanitizeIntentSignalText(rawText, { redactTerms, peerLabels: sig.peerLabels, maxLen: 240 });
    if (sanitized.length < 4) continue;
    const normalized = normalizeIntentQuery(sanitized);
    const tokens = extractTopicTokens(normalized);
    if (tokens.size === 0) continue;
    const locale = sig.locale === 'zh' || sig.locale === 'en' ? sig.locale : detectTextLocale(sanitized);
    const vector = embedTextLocal({ text: normalized });
    prepared.push({
      signalId: String(sig.signalId ?? ''),
      signalType: String(sig.signalType ?? 'crm'),
      sanitized,
      normalized,
      locale,
      tokens,
      vector,
      occurredAt: String(sig.occurredAt ?? ''),
    });
  }

  // Deterministic ordering before greedy clustering so output never depends on DB scan order
  prepared.sort((a, b) =>
    a.locale.localeCompare(b.locale) ||
    a.normalized.localeCompare(b.normalized) ||
    a.signalId.localeCompare(b.signalId));

  const groups = [];
  for (const item of prepared) {
    let bestGroup = null;
    let bestScore = -1;
    for (const grp of groups) {
      if (grp.locale !== item.locale) continue;
      const jac = tokenJaccard(item.tokens, grp.tokens);
      const cos = cosineSimilarity(item.vector, grp.vector);
      if (jac >= 0.5 || cos >= 0.80) {
        const score = Math.max(jac, cos);
        if (score > bestScore) {
          bestScore = score;
          bestGroup = grp;
        }
      }
    }
    if (bestGroup) {
      bestGroup.signals.push(item);
      for (const t of item.tokens) bestGroup.tokens.add(t);
      if (item.occurredAt && item.occurredAt > bestGroup.latestOccurredAt) {
        bestGroup.latestOccurredAt = item.occurredAt;
      }
    } else {
      groups.push({
        locale: item.locale,
        canonicalLabel: item.sanitized,
        normalizedLabel: item.normalized,
        tokens: new Set(item.tokens),
        vector: item.vector,
        signals: [item],
        latestOccurredAt: item.occurredAt,
      });
    }
  }

  const effectiveMin = Math.max(1, Number.isInteger(minFrequency) ? minFrequency : INTENT_DEFAULT_MIN_PAIN_FREQUENCY);
  return groups
    .filter(grp => grp.signals.length >= effectiveMin)
    .map(grp => {
      // Canonical label = shortest clean representative phrase (tie-break lexicographically)
      const reps = [...grp.signals].sort((a, b) => a.sanitized.length - b.sanitized.length || a.normalized.localeCompare(b.normalized));
      const canonicalLabel = reps[0].sanitized;
      const normalizedLabel = reps[0].normalized;
      const hash8 = createHash('sha256').update(`${grp.locale}|${normalizedLabel}`).digest('hex').slice(0, 8);
      return {
        themeKey: `${grp.locale}:${hash8}`,
        hash8,
        locale: grp.locale,
        canonicalLabel,
        normalizedLabel,
        signalCount: grp.signals.length,
        latestOccurredAt: grp.latestOccurredAt || null,
        tokens: grp.tokens,
        vector: embedTextLocal({ text: normalizedLabel }),
      };
    })
    .sort((a, b) => b.signalCount - a.signalCount || a.themeKey.localeCompare(b.themeKey));
}

function buildGeoCitationGapSummariesByCluster(geoRuns, clusterByRunId, redactTerms) {
  const runsByCluster = new Map();
  for (const run of geoRuns) {
    const p = run?.properties ?? {};
    if (p.measurementStatus !== 'measured') continue;
    if (INTENT_CONFIDENTIAL_SCOPES.has(p.dataScope)) continue;
    const linked = clusterByRunId.get(run.ref.id) ?? [];
    const time = Date.parse(p.occurredAt ?? p.recordedAt ?? '');
    const observation = { id: run.ref.id, properties: p, time: Number.isFinite(time) ? time : -Infinity };
    for (const cl of linked) {
      const cid = cl?.ref?.id;
      if (!cid) continue;
      if (!runsByCluster.has(cid)) runsByCluster.set(cid, []);
      runsByCluster.get(cid).push(observation);
    }
  }

  const geoGapByClusterId = new Map();
  for (const [cid, list] of runsByCluster.entries()) {
    list.sort((a, b) => b.time - a.time || a.id.localeCompare(b.id));
    const parts = [];
    const seenDimensions = new Set();
    for (const { properties: p } of list) {
      const dimension = JSON.stringify([p.platform ?? 'geo', p.locale ?? 'en']);
      if (seenDimensions.has(dimension)) continue;
      // 成功实测也占用该维度，避免旧缺口在后续刷新中重新出现。
      seenDimensions.add(dimension);
      const isGap = p.brandMentioned === false || p.websiteCited === false || Boolean(String(p.entityGapSummary ?? '').trim());
      if (!isGap) continue;
      const flags = [];
      if (p.brandMentioned === false) flags.push('brand_missing');
      if (p.websiteCited === false) flags.push('site_uncited');
      const gapText = sanitizeIntentSignalText(p.entityGapSummary ?? '', { redactTerms, maxLen: 260 });
      const tag = `[${p.platform ?? 'geo'}/${p.locale ?? 'en'}${flags.length ? ` ${flags.join(',')}` : ''}]`;
      const entry = gapText ? `${tag} ${gapText}` : `${tag} AI citation gap observed`;
      parts.push(entry);
      if (parts.length === 3) break;
    }
    if (parts.length > 0) {
      geoGapByClusterId.set(cid, parts.join(' | ').slice(0, 1200));
    }
  }
  return { geoGapByClusterId, measuredGeoClusterIds: new Set(runsByCluster.keys()) };
}

function latestGeoGapForCluster(state, cluster) {
  return state.measuredGeoClusterIds.has(cluster.id)
    ? state.geoGapByClusterId.get(cluster.id)
    : cluster.properties.latestGeoCitationGapSummary ?? undefined;
}

export function matchQueryToIntentCluster({ query, normalizedQuery, locale, path }, index) {
  const normQ = normalizedQuery || normalizeIntentQuery(query);
  const normLocale = locale === 'zh' ? 'zh' : 'en';
  const hasPath = typeof path === 'string' && path.trim().length > 0;
  const pathKey = hasPath ? canonicalPathKey(path) : null;
  const queryVec = embedTextLocal({ text: normQ });
  const queryTokens = extractTopicTokens(normQ);

  // Tier 1: Exact match against existing fanOutQueries (prefer exact locale over bilingual)
  const exactCandidates = (index.clustersByFanOut.get(normQ) ?? [])
    .filter(c => c.locale === normLocale || c.locale === 'bilingual');
  if (exactCandidates.length > 0) {
    const sorted = [...exactCandidates].sort((a, b) => {
      const aExact = a.locale === normLocale ? 0 : 1;
      const bExact = b.locale === normLocale ? 0 : 1;
      return aExact - bExact || a.id.localeCompare(b.id);
    });
    return { matched: sorted[0], matchTier: 'exact_fanout', similarity: 1.0 };
  }

  // Tier 2: Path reverse-lookup via BuyerIntentClusterPrimaryPage (only when an actual source landing path exists)
  const pageEntry = pathKey ? index.clustersByPrimaryPath.get(pathKey) : null;
  if (pageEntry) {
    const localeMatches = pageEntry.clusters.filter(c => c.locale === normLocale || c.locale === 'bilingual');
    if (localeMatches.length === 1) {
      const only = localeMatches[0];
      const isGenericPage = pageEntry.pageRole === 'homepage' || pageEntry.pageRole === 'about_legal';
      const sim = Math.max(
        cosineSimilarity(queryVec, only.questionVec),
        ...only.fanOutVecs.map(v => cosineSimilarity(queryVec, v)),
      );
      const jac = tokenJaccard(queryTokens, only.tokens);
      if (!isGenericPage || sim >= 0.25 || jac >= 0.15) {
        return { matched: only, matchTier: 'primary_page_path', similarity: Number(sim.toFixed(4)) };
      }
    } else if (localeMatches.length > 1) {
      const isGenericPage = pageEntry.pageRole === 'homepage' || pageEntry.pageRole === 'about_legal';
      const scored = localeMatches.map(c => {
        const cos = Math.max(
          cosineSimilarity(queryVec, c.questionVec),
          ...c.fanOutVecs.map(v => cosineSimilarity(queryVec, v)),
        );
        const jac = tokenJaccard(queryTokens, c.tokens);
        return { cluster: c, score: 0.7 * cos + 0.3 * jac, cos, jac };
      }).sort((a, b) => b.score - a.score || a.cluster.id.localeCompare(b.cluster.id));
      if (scored[0].score >= 0.25 && (scored[0].score - scored[1].score) >= 0.05) {
        return { matched: scored[0].cluster, matchTier: 'primary_page_path', similarity: Number(scored[0].cos.toFixed(4)) };
      }
    }
  }

  // Tier 3: Same-locale semantic similarity >= 0.86 unambiguous single merge
  const semanticHits = [];
  for (const c of index.allClusters) {
    if (c.locale !== normLocale && c.locale !== 'bilingual') continue;
    const sim = Math.max(
      cosineSimilarity(queryVec, c.questionVec),
      ...c.fanOutVecs.map(v => cosineSimilarity(queryVec, v)),
    );
    if (sim >= INTENT_SEMANTIC_MERGE_THRESHOLD) {
      semanticHits.push({ cluster: c, sim });
    }
  }
  if (semanticHits.length > 0) {
    semanticHits.sort((a, b) => b.sim - a.sim || a.cluster.id.localeCompare(b.cluster.id));
    if (
      semanticHits.length === 1 ||
      (semanticHits[0].sim - semanticHits[1].sim) >= INTENT_SEMANTIC_AMBIGUITY_MARGIN
    ) {
      return {
        matched: semanticHits[0].cluster,
        matchTier: 'semantic_same_locale',
        similarity: Number(semanticHits[0].sim.toFixed(4)),
      };
    }
  }

  return { matched: null, matchTier: 'unmatched', similarity: 0, queryVec, queryTokens };
}

export function buildIntentCandidateCluster({
  locale,
  query,
  path = '',
  evidenceOrigin = 'gsc_query',
  searchVolumeStatus = 'unmeasured',
  gscMetricsSummary = undefined,
  tspRefs = {},
  sourceVersion = 'intent-refresh:v1',
  occurredAt = undefined,
  redactTerms = [],
}) {
  const normLocale = locale === 'zh' ? 'zh' : 'en';
  const sanitizedLabel = sanitizeIntentSignalText(query, { redactTerms, maxLen: 200 });
  if (!sanitizedLabel) return null;
  const normQ = normalizeIntentQuery(sanitizedLabel);
  const hash8 = createHash('sha256').update(`${normLocale}|${normQ}`).digest('hex').slice(0, 8);
  const id = `intent-cand-${normLocale}-${hash8}`;
  const clusterCode = `CAND-${normLocale.toUpperCase()}-${hash8.toUpperCase()}`;
  const hasQuestionMark = /[?？]$/.test(sanitizedLabel);
  const buyerQuestion = hasQuestionMark
    ? sanitizedLabel
    : (normLocale === 'zh'
        ? `企业如何评估与解决「${sanitizedLabel}」？`
        : `How should B2B teams evaluate and solve "${sanitizedLabel}"?`);
  return {
    id,
    clusterCode,
    name: `[CAND] ${sanitizedLabel}`.slice(0, 500),
    buyerQuestion: buyerQuestion.slice(0, 2000),
    locale: normLocale,
    intentType: inferIntentType(sanitizedLabel, path),
    priority: 'backlog',
    fanOutQueries: [sanitizedLabel.slice(0, 500)],
    evidenceOrigin,
    searchVolumeStatus,
    latestGeoCitationGapSummary: undefined,
    gscMetricsSummary,
    ...tspRefs,
    dataScope: 'company_internal',
    sourceSystem: 'pipe-mdn-intent-cluster-refresh',
    sourceId: `${evidenceOrigin}:${normLocale}:${hash8}`,
    sourceVersion,
    occurredAt,
    confirmationState: 'provisional',
  };
}

function summarizeClusterWindowMetrics(acc, sourceVersion = null) {
  const payload = {};
  if (acc.w28.rows > 0) {
    const impr = acc.w28.impressions;
    const clicks = acc.w28.clicks;
    const ctr = impr > 0 ? Number(Math.min(1, Math.max(0, clicks / impr)).toFixed(6)) : 0;
    const avgPosition = acc.w28.posWeight > 0
      ? Number(Math.max(1, acc.w28.posSum / acc.w28.posWeight).toFixed(2))
      : Number(Math.max(1, acc.w28.posFallbackSum / acc.w28.rows).toFixed(2));
    payload.window28d = {
      impressions: impr,
      clicks,
      ctr,
      avgPosition,
      queryCount: acc.w28.queries.size,
    };
  }
  if (acc.w7.rows > 0) {
    const impr = acc.w7.impressions;
    const clicks = acc.w7.clicks;
    const ctr = impr > 0 ? Number(Math.min(1, Math.max(0, clicks / impr)).toFixed(6)) : 0;
    const avgPosition = acc.w7.posWeight > 0
      ? Number(Math.max(1, acc.w7.posSum / acc.w7.posWeight).toFixed(2))
      : Number(Math.max(1, acc.w7.posFallbackSum / acc.w7.rows).toFixed(2));
    payload.window7d = {
      impressions: impr,
      clicks,
      ctr,
      avgPosition,
      queryCount: acc.w7.queries.size,
    };
  }
  if (acc.matchTiers.size > 0) {
    payload.matchTiers = [...acc.matchTiers].sort();
  }
  if (acc.crmPainMatchCount > 0) {
    payload.crmPainSignalCount = acc.crmPainMatchCount;
  }
  if (sourceVersion && Object.keys(payload).length > 0) {
    payload.sourceVersion = sourceVersion;
  }
  return Object.keys(payload).length > 0 ? JSON.stringify(payload).slice(0, 2000) : undefined;
}

function buildClusterTspRefsForAcc(clusterId, acc, existingProps = null) {
  const refs = {};
  if (acc.w7.rows > 0) {
    refs.cluster_gsc_impressions_7d = buildClusterTspRef(clusterId, 'cluster_gsc_impressions_7d', 'impressions');
    refs.cluster_gsc_clicks_7d = buildClusterTspRef(clusterId, 'cluster_gsc_clicks_7d', 'clicks');
  } else if (existingProps) {
    if (existingProps.gscImpressions7d) refs.cluster_gsc_impressions_7d = existingProps.gscImpressions7d;
    if (existingProps.gscClicks7d) refs.cluster_gsc_clicks_7d = existingProps.gscClicks7d;
  }
  if (acc.w28.rows > 0) {
    refs.cluster_gsc_impressions_28d = buildClusterTspRef(clusterId, 'cluster_gsc_impressions_28d', 'impressions');
    refs.cluster_gsc_clicks_28d = buildClusterTspRef(clusterId, 'cluster_gsc_clicks_28d', 'clicks');
    refs.cluster_gsc_avg_position_28d = buildClusterTspRef(clusterId, 'cluster_gsc_avg_position_28d', 'position');
  } else if (existingProps) {
    if (existingProps.gscImpressions28d) refs.cluster_gsc_impressions_28d = existingProps.gscImpressions28d;
    if (existingProps.gscClicks28d) refs.cluster_gsc_clicks_28d = existingProps.gscClicks28d;
    if (existingProps.gscAvgPosition28d) refs.cluster_gsc_avg_position_28d = existingProps.gscAvgPosition28d;
  }
  return refs;
}

function createEmptyMetricAccumulator() {
  return {
    seq: 0,
    w7: { rows: 0, impressions: 0, clicks: 0, posSum: 0, posWeight: 0, posFallbackSum: 0, queries: new Set() },
    w28: { rows: 0, impressions: 0, clicks: 0, posSum: 0, posWeight: 0, posFallbackSum: 0, queries: new Set() },
    queriesToAppend: [],
    matchTiers: new Set(),
    crmPainMatchCount: 0,
  };
}

function addObservationToAccumulator(acc, { windowKind, query, normalizedQuery, impressions, clicks, position, matchTier, crmPainSignalCount = 0 }) {
  acc.seq += 1;
  const bucket = windowKind === '7d' ? acc.w7 : acc.w28;
  bucket.rows += 1;
  bucket.impressions += impressions;
  bucket.clicks += clicks;
  bucket.posSum += position * impressions;
  bucket.posWeight += impressions;
  bucket.posFallbackSum += position;
  if (normalizedQuery) bucket.queries.add(normalizedQuery);
  if (query) acc.queriesToAppend.push(query);
  if (matchTier) acc.matchTiers.add(matchTier);
  if (crmPainSignalCount > acc.crmPainMatchCount) acc.crmPainMatchCount = crmPainSignalCount;
}

async function loadIntentClusterRefreshContext(objects, { minPainFrequency = INTENT_DEFAULT_MIN_PAIN_FREQUENCY } = {}) {
  if (!objects || typeof objects.queryAll !== 'function') {
    throw new Error('Intent cluster refresh requires a valid Foundry Ontology objects graph');
  }
  // Fail closed on any Ontology read failure: Organization, Person, and Project queries supply
  // identity-redaction and confidential-scope safety boundaries, so errors MUST abort refresh.
  const [clusters, webPages, geoRuns, opportunities, commIntakes, organizations, persons, projects] = await allOrSerial([
    () => objects.queryAll({ type: 'BuyerIntentCluster' }),
    () => objects.queryAll({ type: 'WebPage' }),
    () => objects.queryAll({ type: 'GeoCitationRun' }),
    () => objects.queryAll({ type: 'Opportunity' }),
    () => objects.queryAll({ type: 'CommunicationIntake' }),
    () => objects.queryAll({ type: 'Organization' }),
    () => objects.queryAll({ type: 'Person' }),
    () => objects.queryAll({ type: 'Project' }),
  ]);

  const readLinks = (items, link) => batchFollow(objects, items, link, true);
  const redactTermsSet = new Set();
  for (const entity of [...organizations, ...persons, ...projects]) {
    const p = entity.properties;
    if (entity.ref.id === 'org-mandonothing' || entity.ref.id === 'person-sonic' || p.orgRole === 'internal') continue;
    for (const candidate of [p.name, p.legalName, ...(Array.isArray(p.aliases) ? p.aliases : []), ...(Array.isArray(p.mergedAliases) ? p.mergedAliases : [])]) {
      if (typeof candidate === 'string' && candidate.trim()) redactTermsSet.add(candidate.trim());
    }
  }
  // Redact longest terms first so full company names are stripped before substrings
  const redactTerms = [...redactTermsSet].sort((a, b) => b.length - a.length || a.localeCompare(b));

  const confidentialProjects = projects.filter(pr => INTENT_CONFIDENTIAL_SCOPES.has(pr?.properties?.dataScope));
  const confidentialProjectIds = new Set(confidentialProjects.map(pr => pr.ref.id));

  const activeOpportunities = opportunities.filter(opp =>
    INTENT_ACTIVE_OPP_STAGES.has(opp?.properties?.stage) &&
    opp?.properties?.confirmationState !== 'revoked',
  );

  const [primaryPageByClusterId, clusterByGeoRunId, evidencesByActiveOppId, originOppsByConfidentialProjectId] = await allOrSerial([
    () => readLinks(clusters, 'primaryPage'),
    () => readLinks(geoRuns, 'cluster'),
    () => readLinks(activeOpportunities, 'evidences'),
    () => followStoredField(objects, confidentialProjects, 'originOpportunity', 'Opportunity', 'id'),
  ]);

  const confidentialOppIds = new Set();
  for (const pr of confidentialProjects) {
    for (const opp of originOppsByConfidentialProjectId.get(pr.ref.id) ?? []) {
      if (opp?.ref?.id) confidentialOppIds.add(opp.ref.id);
    }
  }

  // Collect CRM buyer pain signals strictly matching ConfirmedBuyerPainSignals scope
  const seenEvidenceIds = new Set();
  const safeEvidenceList = [];
  for (const opp of activeOpportunities) {
    if (confidentialOppIds.has(opp.ref.id)) continue;
    for (const ev of evidencesByActiveOppId.get(opp.ref.id) ?? []) {
      if (!ev?.ref?.id || seenEvidenceIds.has(ev.ref.id)) continue;
      const p = ev.properties ?? {};
      if (!INTENT_CONFIRMED_EVIDENCE_KINDS.has(p.kind)) continue;
      if (p.sourceSystem === 'social_job_leads') continue;
      if (INTENT_CONFIDENTIAL_SCOPES.has(p.dataScope)) continue;
      seenEvidenceIds.add(ev.ref.id);
      safeEvidenceList.push(ev);
    }
  }

  // 保密判定独立于活跃商机，双向检查，避免被排除的证据从原始通信重新进入。
  const targets = map => [...map.values()].flat();
  const ids = items => new Set(items.map(item => item.ref.id));
  const [emitted, restrictedCommitments, originIntakes, matched] = await allOrSerial([
    () => readLinks(commIntakes, 'emittedEvidence'),
    () => readLinks(confidentialProjects, 'commitments'),
    () => readLinks(targets(originOppsByConfidentialProjectId), 'communicationIntakes'),
    () => followStoredField(objects, commIntakes, 'matchedOpportunity', 'Opportunity', 'id'),
  ]);
  const restrictedEvidence = await readLinks(targets(restrictedCommitments), 'scopeEvidence');
  const allEvidence = [...safeEvidenceList, ...targets(emitted), ...targets(restrictedEvidence)];
  const [evidenceSourceIntakesMap, evidenceCommitmentsMap, evidenceOpportunities] = await allOrSerial([
    () => readLinks(allEvidence, 'sourceIntake'),
    () => readLinks(allEvidence, 'confirmedCommitment'),
    () => followStoredField(objects, allEvidence, 'opportunity', 'Opportunity', 'id'),
  ]);
  const projectsByCommitment = await followStoredField(objects, targets(evidenceCommitmentsMap), 'project', 'Project', 'dataScope');
  const excludedEvidenceIds = ids(targets(restrictedEvidence));
  const excludedIntakeIds = ids(targets(originIntakes));
  // ApplyCrmSalesSignal 新建商机时只链接证据，不回填通信的 matchedOpportunity。
  for (const [id, opps] of evidenceOpportunities) {
    if (opps.some(opp => confidentialOppIds.has(opp.ref.id))) excludedEvidenceIds.add(id);
  }
  for (const [id, commitments] of evidenceCommitmentsMap) {
    if (commitments.some(c => projectsByCommitment.get(c.ref.id).some(pr =>
      confidentialProjectIds.has(pr.ref.id) || INTENT_CONFIDENTIAL_SCOPES.has(pr.properties.dataScope)))) {
      excludedEvidenceIds.add(id);
    }
  }
  for (const id of excludedEvidenceIds) {
    for (const ci of evidenceSourceIntakesMap.get(id)) excludedIntakeIds.add(ci.ref.id);
  }
  for (const ci of commIntakes) {
    const id = ci.ref.id;
    if (INTENT_CONFIDENTIAL_SCOPES.has(ci.properties.dataScope) ||
        confidentialOppIds.has(ci.properties.matchedOpportunityId) ||
        matched.get(id).some(opp => confidentialOppIds.has(opp.ref.id)) ||
        emitted.get(id).some(ev => excludedEvidenceIds.has(ev.ref.id))) excludedIntakeIds.add(id);
  }

  const rawPainSignals = [];
  const coveredIntakeIds = new Set();
  for (const ev of safeEvidenceList) {
    const linkedIntakes = evidenceSourceIntakesMap.get(ev.ref.id) ?? [];
    if (excludedEvidenceIds.has(ev.ref.id) || linkedIntakes.some(ci =>
      excludedIntakeIds.has(ci.ref.id) || INTENT_CONFIDENTIAL_SCOPES.has(ci.properties.dataScope))) continue;
    const p = ev.properties ?? {};
    const text = String(p.notes ?? p.name ?? '').trim();
    if (!text) continue;
    // Deduplicate against originating CommunicationIntake so one triaged message + its emitted Evidence counts once.
    for (const ci of linkedIntakes) {
      if (ci?.ref?.id) coveredIntakeIds.add(ci.ref.id);
    }
    rawPainSignals.push({
      signalId: ev.ref.id,
      signalType: 'evidence',
      peerLabels: linkedIntakes.map(ci => ci.properties.peerLabel),
      text,
      sourceSystem: p.sourceSystem ?? '',
      dataScope: p.dataScope ?? 'company_internal',
      occurredAt: p.occurredAt ?? p.recordedAt ?? '',
    });
  }

  const candidateIntakes = commIntakes.filter(intake => {
    const p = intake?.properties ?? {};
    return (
      !excludedIntakeIds.has(intake.ref.id) && !coveredIntakeIds.has(intake.ref.id) &&
      INTENT_HIGH_SIGNAL_TRIAGE_STATES.has(p.triageState) &&
      p.sourceSystem !== 'social_job_leads' &&
      !INTENT_CONFIDENTIAL_SCOPES.has(p.dataScope) &&
      !(p.matchedOpportunityId && confidentialOppIds.has(p.matchedOpportunityId))
    );
  });

  for (const intake of candidateIntakes) {
    const p = intake?.properties ?? {};
    const text = String(p.topicSummary ?? '').trim();
    if (!text) continue;
    rawPainSignals.push({
      signalId: intake.ref.id,
      signalType: 'communication_intake',
      peerLabels: [p.peerLabel],
      text,
      sourceSystem: p.sourceSystem ?? '',
      dataScope: p.dataScope ?? 'company_internal',
      occurredAt: p.occurredAt ?? p.recordedAt ?? '',
    });
  }

  const painThemes = extractSanitizedPainThemes(rawPainSignals, { redactTerms, minFrequency: minPainFrequency });
  const { geoGapByClusterId, measuredGeoClusterIds } = buildGeoCitationGapSummariesByCluster(geoRuns, clusterByGeoRunId, redactTerms);

  const webPageById = new Map(webPages.map(wp => [wp.ref.id, wp.properties ?? {}]));
  const clusterById = new Map();
  const clustersByFanOut = new Map();
  const clustersByPrimaryPath = new Map();
  const allClusters = [];

  for (const row of clusters) {
    const p = row?.properties ?? {};
    const id = row?.ref?.id ?? p.id;
    if (!id) continue;
    const fanOut = Array.isArray(p.fanOutQueries) ? p.fanOutQueries : [];
    const primaryPageObj = primaryPageByClusterId.get(id)?.[0] ?? null;
    const primaryPageProps = primaryPageObj
      ? (primaryPageObj.properties ?? webPageById.get(primaryPageObj.ref.id) ?? {})
      : null;
    const primaryPath = primaryPageProps?.path ? canonicalPathKey(primaryPageProps.path) : null;
    const entry = {
      id,
      raw: row,
      properties: p,
      locale: p.locale ?? 'en',
      primaryPath,
      questionVec: embedTextLocal({ text: normalizeIntentQuery(p.buyerQuestion ?? '') }),
      fanOutVecs: fanOut.map(q => embedTextLocal({ text: normalizeIntentQuery(q) })),
      tokens: extractTopicTokens(`${p.buyerQuestion ?? ''} ${fanOut.join(' ')}`),
    };
    clusterById.set(id, entry);
    allClusters.push(entry);

    for (const q of fanOut) {
      const nq = normalizeIntentQuery(q);
      if (!nq) continue;
      if (!clustersByFanOut.has(nq)) clustersByFanOut.set(nq, []);
      clustersByFanOut.get(nq).push(entry);
    }

    if (primaryPath) {
      if (!clustersByPrimaryPath.has(primaryPath)) {
        clustersByPrimaryPath.set(primaryPath, {
          pageRole: primaryPageProps?.pageRole ?? 'p2_vertical',
          clusters: [],
        });
      }
      clustersByPrimaryPath.get(primaryPath).clusters.push(entry);
    }
  }

  allClusters.sort((a, b) => a.id.localeCompare(b.id));

  return {
    redactTerms,
    clusterById,
    allClusters,
    clustersByFanOut,
    clustersByPrimaryPath,
    geoGapByClusterId,
    measuredGeoClusterIds,
    painThemes,
    rawPainSignalCount: rawPainSignals.length,
    accumulatorsByClusterId: new Map(),
    accumulatorsByCandidateKey: new Map(),
  };
}

async function getIntentClusterRefreshState(context) {
  const objects = context?.objects;
  if (!objects || typeof objects.queryAll !== 'function') {
    throw new Error('Intent cluster refresh requires a valid Foundry Ontology objects graph');
  }
  // Foundry `wasm_row_transform` creates ONE `fnSignal` per step execution while wrapping
  // `context.objects` in a fresh bounded-read Proxy on every row invocation. Keying the
  // WeakMap by `context.signal` (falling back to `context.objects` in direct unit tests)
  // scopes ontology-load caching and multi-row 7d/28d accumulation cleanly to one build.
  const cacheKey = context?.signal && typeof context.signal === 'object' ? context.signal : objects;
  let cached = INTENT_CACHE_BY_GRAPH.get(cacheKey);
  if (!cached) {
    cached = loadIntentClusterRefreshContext(objects).catch(err => {
      INTENT_CACHE_BY_GRAPH.delete(cacheKey);
      throw err;
    });
    INTENT_CACHE_BY_GRAPH.set(cacheKey, cached);
  }
  return cached;
}

function findMatchingCrmPainTheme(queryVec, queryTokens, locale, painThemes) {
  let best = null;
  let bestScore = -1;
  for (const theme of painThemes) {
    if (theme.locale !== locale) continue;
    const cos = cosineSimilarity(queryVec, theme.vector);
    let overlap = 0;
    for (const t of queryTokens) {
      if (theme.tokens.has(t)) overlap += 1;
    }
    if (cos >= 0.72 || overlap >= 2) {
      const score = cos + overlap * 0.05;
      if (score > bestScore) {
        bestScore = score;
        best = theme;
      }
    }
  }
  return best;
}

export async function resolveIntentClusterRefreshRow(row = {}, context = {}) {
  const state = await getIntentClusterRefreshState(context);
  const rawQuery = String(row.query ?? '').normalize('NFC').trim();
  const locale = String(row.locale ?? '').trim().toLowerCase() === 'zh' ? 'zh' : 'en';
  const sourcePath = normalizeIntentPath(row.path ?? '/');
  const windowKind = String(row.windowKind ?? '28d').trim();
  const { impressions, clicks, position, ctr } = row;
  if (![impressions, clicks, position, ctr].every(Number.isFinite) ||
      impressions < 0 || clicks < 0 || position < 1 || ctr < 0 || ctr > 1) {
    throw new Error('Invalid GSC query metrics');
  }
  const sourceVersion = String(row.sourceVersion ?? 'gsc-queries:unknown').trim() || 'gsc-queries:unknown';
  const occurredAt = typeof row.occurredAt === 'string' && row.occurredAt.trim() ? row.occurredAt.trim() : undefined;

  const sanitizedQuery = sanitizeIntentSignalText(rawQuery, { redactTerms: state.redactTerms, maxLen: 200 });
  const sanitizedNormQuery = normalizeIntentQuery(sanitizedQuery);
  if (!sanitizedQuery || !sanitizedNormQuery) {
    return {
      clusterEligible: false,
      sourcePath,
      _mergeSeq: 0,
    };
  }

  const match = matchQueryToIntentCluster(
    { query: sanitizedQuery, normalizedQuery: sanitizedNormQuery, locale, path: sourcePath },
    state,
  );

  // Case 1: Matched an existing BuyerIntentCluster -> enforce strict Palantir Field Authority!
  if (match.matched) {
    const existing = match.matched;
    const existingProps = existing.properties;
    let acc = state.accumulatorsByClusterId.get(existing.id);
    if (!acc) {
      acc = createEmptyMetricAccumulator();
      state.accumulatorsByClusterId.set(existing.id, acc);
    }
    const matchingPain = findMatchingCrmPainTheme(
      embedTextLocal({ text: sanitizedNormQuery }),
      extractTopicTokens(sanitizedNormQuery),
      locale,
      state.painThemes,
    );
    addObservationToAccumulator(acc, {
      windowKind,
      query: sanitizedQuery,
      normalizedQuery: sanitizedNormQuery,
      impressions,
      clicks,
      position,
      matchTier: match.matchTier,
      crmPainSignalCount: matchingPain?.signalCount ?? 0,
    });

    const fanOutQueries = mergeFanOutQueries(
      Array.isArray(existingProps.fanOutQueries) ? existingProps.fanOutQueries : [],
      acc.queriesToAppend,
      INTENT_MAX_FAN_OUT_QUERIES,
    );
    const latestGeoCitationGapSummary = latestGeoGapForCluster(state, existing);
    const gscMetricsSummary = summarizeClusterWindowMetrics(acc, sourceVersion);
    const tspRefs = buildClusterTspRefsForAcc(existing.id, acc, existingProps);

    // CRITICAL FIELD AUTHORITY INVARIANT:
    // Action-owned / Human-owned fields are copied VERBATIM from existing object (NEVER overwritten, NEVER downgrading 'confirmed').
    return {
      id: existing.id,
      clusterCode: existingProps.clusterCode,
      name: existingProps.name,
      buyerQuestion: existingProps.buyerQuestion,
      locale: existingProps.locale,
      intentType: existingProps.intentType,
      priority: existingProps.priority,
      fanOutQueries,
      evidenceOrigin: existingProps.evidenceOrigin,
      searchVolumeStatus: 'measured',
      latestGeoCitationGapSummary,
      gscMetricsSummary,
      ...tspRefs,
      dataScope: existingProps.dataScope ?? 'company_internal',
      sourceSystem: 'pipe-mdn-intent-cluster-refresh',
      sourceId: existingProps.sourceId || existing.id,
      sourceVersion,
      occurredAt,
      confirmationState: existingProps.confirmationState,
      sourcePath,
      clusterEligible: true,
      _mergeSeq: acc.seq,
    };
  }

  // Case 2: Unmatched query -> check candidate threshold (28d impressions >= 3 OR frequent sanitized CRM pain theme)
  const candHash8 = createHash('sha256').update(`${locale}|${sanitizedNormQuery}`).digest('hex').slice(0, 8);
  const candId = `intent-cand-${locale}-${candHash8}`;

  // If this candidate ID already exists in Ontology (including previously promoted 'confirmed' cluster!), treat as existing!
  const existingCand = state.clusterById.get(candId);
  if (existingCand) {
    const existingProps = existingCand.properties;
    let acc = state.accumulatorsByClusterId.get(candId);
    if (!acc) {
      acc = createEmptyMetricAccumulator();
      state.accumulatorsByClusterId.set(candId, acc);
    }
    addObservationToAccumulator(acc, {
      windowKind,
      query: sanitizedQuery,
      normalizedQuery: sanitizedNormQuery,
      impressions,
      clicks,
      position,
      matchTier: 'existing_candidate',
    });
    const fanOutQueries = mergeFanOutQueries(
      Array.isArray(existingProps.fanOutQueries) ? existingProps.fanOutQueries : [],
      acc.queriesToAppend,
      INTENT_MAX_FAN_OUT_QUERIES,
    );
    return {
      id: candId,
      clusterCode: existingProps.clusterCode,
      name: existingProps.name,
      buyerQuestion: existingProps.buyerQuestion,
      locale: existingProps.locale,
      intentType: existingProps.intentType,
      priority: existingProps.priority,
      fanOutQueries,
      evidenceOrigin: existingProps.evidenceOrigin,
      searchVolumeStatus: 'measured',
      latestGeoCitationGapSummary: latestGeoGapForCluster(state, existingCand),
      gscMetricsSummary: summarizeClusterWindowMetrics(acc, sourceVersion),
      ...buildClusterTspRefsForAcc(candId, acc, existingProps),
      dataScope: existingProps.dataScope ?? 'company_internal',
      sourceSystem: 'pipe-mdn-intent-cluster-refresh',
      sourceId: existingProps.sourceId || candId,
      sourceVersion,
      occurredAt,
      confirmationState: existingProps.confirmationState,
      sourcePath,
      clusterEligible: true,
      _mergeSeq: acc.seq,
    };
  }

  const candKey = `${locale}|${sanitizedNormQuery}`;
  let acc = state.accumulatorsByCandidateKey.get(candKey);
  if (!acc) {
    acc = createEmptyMetricAccumulator();
    state.accumulatorsByCandidateKey.set(candKey, acc);
  }
  const matchingPain = findMatchingCrmPainTheme(match.queryVec, match.queryTokens, locale, state.painThemes);
  addObservationToAccumulator(acc, {
    windowKind,
    query: sanitizedQuery,
    normalizedQuery: sanitizedNormQuery,
    impressions,
    clicks,
    position,
    matchTier: matchingPain ? 'crm_pain_corroborated' : 'gsc_unmatched_candidate',
    crmPainSignalCount: matchingPain?.signalCount ?? 0,
  });

  const meets28dThreshold = acc.w28.rows > 0 && acc.w28.impressions >= INTENT_MIN_28D_IMPRESSIONS;
  const meetsCrmPainThreshold = Boolean(matchingPain && matchingPain.signalCount >= INTENT_DEFAULT_MIN_PAIN_FREQUENCY);
  if (!meets28dThreshold && !meetsCrmPainThreshold) {
    return {
      clusterEligible: false,
      sourcePath,
      _mergeSeq: acc.seq,
    };
  }

  const candidate = buildIntentCandidateCluster({
    locale,
    query: sanitizedQuery,
    normalizedQuery: sanitizedNormQuery,
    path: sourcePath,
    evidenceOrigin: meetsCrmPainThreshold && !meets28dThreshold ? 'crm_opportunity' : 'gsc_query',
    searchVolumeStatus: 'measured',
    gscMetricsSummary: summarizeClusterWindowMetrics(acc, sourceVersion),
    tspRefs: buildClusterTspRefsForAcc(candId, acc),
    sourceVersion,
    occurredAt,
    redactTerms: state.redactTerms,
  });
  if (!candidate) return { clusterEligible: false, sourcePath, _mergeSeq: acc.seq };
  candidate.fanOutQueries = mergeFanOutQueries([], acc.queriesToAppend, INTENT_MAX_FAN_OUT_QUERIES);

  return {
    ...candidate,
    sourcePath,
    clusterEligible: true,
    _mergeSeq: acc.seq,
  };
}

export async function synthesizeIntentClusterPainSignals(
  { minPainFrequency = INTENT_DEFAULT_MIN_PAIN_FREQUENCY, referenceTime } = {},
  context = {},
) {
  const effectiveNow = referenceTime || nowIso(context);
  const state = await loadIntentClusterRefreshContext(context?.objects, { minPainFrequency });
  const sourceVersion = `ontology-signals:${String(effectiveNow).slice(0, 10)}`;

  const geoCitationGapUpdates = [];
  const crmMatchedClusterUpdates = [];
  const provisionalCandidates = [];
  const sourceRows = [];
  const emittedClusterIds = new Set();

  // 1. 实测缺口或已恢复的旧缺口，即使没有 GSC 流量也要同步。
  for (const clusterId of state.measuredGeoClusterIds) {
    const existing = state.clusterById.get(clusterId);
    if (!existing) continue;
    const p = existing.properties;
    const gapSummary = latestGeoGapForCluster(state, existing);
    if (!gapSummary && !p.latestGeoCitationGapSummary) continue;
    geoCitationGapUpdates.push({
      clusterId,
      clusterCode: p.clusterCode,
      latestGeoCitationGapSummary: gapSummary,
      searchVolumeStatus: p.searchVolumeStatus ?? 'unmeasured',
    });
    if (p.latestGeoCitationGapSummary !== gapSummary) {
      emittedClusterIds.add(clusterId);
      sourceRows.push({
        id: clusterId,
        clusterCode: p.clusterCode,
        name: p.name,
        buyerQuestion: p.buyerQuestion,
        locale: p.locale,
        intentType: p.intentType,
        priority: p.priority,
        fanOutQueries: Array.isArray(p.fanOutQueries) ? [...p.fanOutQueries] : [],
        evidenceOrigin: p.evidenceOrigin,
        // NEVER fabricate 'measured' or fake 0 when no GSC observation exists!
        searchVolumeStatus: p.searchVolumeStatus ?? 'unmeasured',
        latestGeoCitationGapSummary: gapSummary,
        gscMetricsSummary: p.gscMetricsSummary,
        cluster_gsc_impressions_7d: p.gscImpressions7d,
        cluster_gsc_clicks_7d: p.gscClicks7d,
        cluster_gsc_impressions_28d: p.gscImpressions28d,
        cluster_gsc_clicks_28d: p.gscClicks28d,
        cluster_gsc_avg_position_28d: p.gscAvgPosition28d,
        dataScope: p.dataScope ?? 'company_internal',
        sourceSystem: 'pipe-mdn-intent-cluster-refresh',
        sourceId: p.sourceId || clusterId,
        sourceVersion,
        occurredAt: effectiveNow,
        confirmationState: p.confirmationState,
      });
    }
  }

  // 2. Frequent sanitized CRM buyer pain themes (ConfirmedBuyerPainSignals)
  for (const theme of state.painThemes) {
    const match = matchQueryToIntentCluster(
      { query: theme.canonicalLabel, normalizedQuery: theme.normalizedLabel, locale: theme.locale, path: '' },
      state,
    );
    if (match.matched) {
      const existing = match.matched;
      const p = existing.properties;
      crmMatchedClusterUpdates.push({
        clusterId: existing.id,
        matchTier: match.matchTier,
        themeLabel: theme.canonicalLabel,
        signalCount: theme.signalCount,
      });
      const mergedFanOut = mergeFanOutQueries(
        Array.isArray(p.fanOutQueries) ? p.fanOutQueries : [],
        [theme.canonicalLabel],
        INTENT_MAX_FAN_OUT_QUERIES,
      );
      if (emittedClusterIds.has(existing.id)) {
        const existingRow = sourceRows.find(r => r.id === existing.id);
        if (existingRow) {
          existingRow.fanOutQueries = mergeFanOutQueries(existingRow.fanOutQueries, [theme.canonicalLabel], INTENT_MAX_FAN_OUT_QUERIES);
        }
      } else if (mergedFanOut.length > (Array.isArray(p.fanOutQueries) ? p.fanOutQueries.length : 0)) {
        emittedClusterIds.add(existing.id);
        sourceRows.push({
          id: existing.id,
          clusterCode: p.clusterCode,
          name: p.name,
          buyerQuestion: p.buyerQuestion,
          locale: p.locale,
          intentType: p.intentType,
          priority: p.priority,
          fanOutQueries: mergedFanOut,
          evidenceOrigin: p.evidenceOrigin,
          searchVolumeStatus: p.searchVolumeStatus ?? 'unmeasured',
          latestGeoCitationGapSummary: latestGeoGapForCluster(state, existing),
          gscMetricsSummary: p.gscMetricsSummary,
          cluster_gsc_impressions_7d: p.gscImpressions7d,
          cluster_gsc_clicks_7d: p.gscClicks7d,
          cluster_gsc_impressions_28d: p.gscImpressions28d,
          cluster_gsc_clicks_28d: p.gscClicks28d,
          cluster_gsc_avg_position_28d: p.gscAvgPosition28d,
          dataScope: p.dataScope ?? 'company_internal',
          sourceSystem: 'pipe-mdn-intent-cluster-refresh',
          sourceId: p.sourceId || existing.id,
          sourceVersion,
          occurredAt: theme.latestOccurredAt || effectiveNow,
          confirmationState: p.confirmationState,
        });
      }
      continue;
    }

    const cand = buildIntentCandidateCluster({
      locale: theme.locale,
      query: theme.canonicalLabel,
      normalizedQuery: theme.normalizedLabel,
      evidenceOrigin: 'crm_opportunity',
      // Unmeasured until real GSC observation arrives — NEVER fake 0!
      searchVolumeStatus: 'unmeasured',
      sourceVersion,
      occurredAt: theme.latestOccurredAt || effectiveNow,
      redactTerms: state.redactTerms,
    });
    if (!cand) continue;
    const existingCand = state.clusterById.get(cand.id);
    if (existingCand) {
      // Never overwrite Action-owned fields or downgrade confirmed; emit only if fanOutQueries or GEO gap actually changed!
      const p = existingCand.properties;
      const prevFanOut = Array.isArray(p.fanOutQueries) ? p.fanOutQueries : [];
      const mergedFanOut = mergeFanOutQueries(prevFanOut, [theme.canonicalLabel], INTENT_MAX_FAN_OUT_QUERIES);
      const nextGap = latestGeoGapForCluster(state, existingCand);
      const hasChange = mergedFanOut.length > prevFanOut.length || nextGap !== p.latestGeoCitationGapSummary;
      if (hasChange && !emittedClusterIds.has(cand.id)) {
        emittedClusterIds.add(cand.id);
        sourceRows.push({
          id: cand.id,
          clusterCode: p.clusterCode,
          name: p.name,
          buyerQuestion: p.buyerQuestion,
          locale: p.locale,
          intentType: p.intentType,
          priority: p.priority,
          fanOutQueries: mergedFanOut,
          evidenceOrigin: p.evidenceOrigin,
          searchVolumeStatus: p.searchVolumeStatus ?? 'unmeasured',
          latestGeoCitationGapSummary: nextGap,
          gscMetricsSummary: p.gscMetricsSummary,
          cluster_gsc_impressions_7d: p.gscImpressions7d,
          cluster_gsc_clicks_7d: p.gscClicks7d,
          cluster_gsc_impressions_28d: p.gscImpressions28d,
          cluster_gsc_clicks_28d: p.gscClicks28d,
          cluster_gsc_avg_position_28d: p.gscAvgPosition28d,
          dataScope: p.dataScope ?? 'company_internal',
          sourceSystem: 'pipe-mdn-intent-cluster-refresh',
          sourceId: p.sourceId || cand.id,
          sourceVersion,
          occurredAt: theme.latestOccurredAt || effectiveNow,
          confirmationState: p.confirmationState,
        });
      }
    } else if (!emittedClusterIds.has(cand.id)) {
      emittedClusterIds.add(cand.id);
      provisionalCandidates.push({
        id: cand.id,
        clusterCode: cand.clusterCode,
        locale: cand.locale,
        buyerQuestion: cand.buyerQuestion,
        intentType: cand.intentType,
        signalCount: theme.signalCount,
        confirmationState: 'provisional',
        searchVolumeStatus: 'unmeasured',
      });
      sourceRows.push(cand);
    }
  }

  return {
    scannedPainSignals: state.rawPainSignalCount,
    frequentPainThemes: state.painThemes.map(t => ({
      themeKey: t.themeKey,
      locale: t.locale,
      canonicalLabel: t.canonicalLabel,
      signalCount: t.signalCount,
    })),
    geoCitationGapUpdates,
    crmMatchedClusterUpdates,
    provisionalCandidates,
    sourceRows,
  };
}

// ---------------------------------------------------------------------------
// Module Registration
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// External OpenAI-compatible embeddings for semantic search (added 2026-12-04)
// ---------------------------------------------------------------------------
// embedTextExternal@1.0.0 is one vector space: text-embedding-v4 at 1024 dimensions, currently served by
// Alibaba Cloud Model Studio. MDN_EMBEDDING_BASE_URL and MDN_EMBEDDING_API_KEY in the installation env choose
// the OpenAI-compatible endpoint. Another model or dimension count is another vector space: register a new
// Function version (new implementation id) and build new semantic indexes for it. The engine lets only
// embedTextLocal read protected text, so CONFIDENTIAL or compartmented fields never reach this Function.
const EXTERNAL_EMBEDDING_MODEL = 'text-embedding-v4';
const EXTERNAL_EMBEDDING_DIMENSIONS = 1024;
const EXTERNAL_EMBEDDING_MAX_CHARS = 6000;
const EXTERNAL_EMBEDDING_CACHE_LIMIT = 512;
const EXTERNAL_EMBEDDING_IMPLEMENTATION_ID =
  `mdn-openai-compatible-embedding:${EXTERNAL_EMBEDDING_MODEL}:${EXTERNAL_EMBEDDING_DIMENSIONS}:v1`;
const externalEmbeddingCache = new Map();

export const EXTERNAL_EMBEDDING_DEFINITION = {
  apiName: 'embedTextExternal',
  description: "外部 OpenAI 兼容向量嵌入函数（text-embedding-v4，1024 维，当前由阿里云百炼北京提供）。只用于未受保护的文本；机密或带隔离区的字段由引擎强制只能使用 embedTextLocal。更换模型或维度需要发布新的函数版本并重建语义索引。",
  version: '1.0.0',
  parameters: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false,
  },
  returns: {
    type: 'array',
    items: { type: 'number' },
    minItems: EXTERNAL_EMBEDDING_DIMENSIONS,
    maxItems: EXTERNAL_EMBEDDING_DIMENSIONS,
  },
};

function externalEmbeddingConfig() {
  const baseUrl = String(process.env.MDN_EMBEDDING_BASE_URL ?? '').trim().replace(/\/+$/, '');
  const apiKey = String(process.env.MDN_EMBEDDING_API_KEY ?? '').trim();
  const model = String(process.env.MDN_EMBEDDING_MODEL ?? EXTERNAL_EMBEDDING_MODEL).trim();
  const dimensions = Number(process.env.MDN_EMBEDDING_DIMENSIONS ?? EXTERNAL_EMBEDDING_DIMENSIONS);
  if (!baseUrl || !apiKey) {
    throw new Error('embedTextExternal needs MDN_EMBEDDING_BASE_URL and MDN_EMBEDDING_API_KEY in the installation env');
  }
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error('MDN_EMBEDDING_BASE_URL is not a valid URL');
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error('MDN_EMBEDDING_BASE_URL must use https (plain http only on loopback)');
  }
  if (model !== EXTERNAL_EMBEDDING_MODEL || dimensions !== EXTERNAL_EMBEDDING_DIMENSIONS) {
    throw new Error(
      `embedTextExternal@1.0.0 is pinned to ${EXTERNAL_EMBEDDING_MODEL} at ${EXTERNAL_EMBEDDING_DIMENSIONS} dimensions; ` +
        'another model needs a new Function version and new semantic indexes',
    );
  }
  return { endpoint: `${baseUrl}/embeddings`, apiKey, model, dimensions };
}

function externalEmbeddingPause(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Embedding request aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Embedding request aborted'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function embedTextExternal({ text }, context = {}) {
  const input = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, EXTERNAL_EMBEDDING_MAX_CHARS);
  if (!input) {
    // Whitespace has no meaning to embed; one fixed unit vector keeps such rows out of every result.
    const unit = new Array(EXTERNAL_EMBEDDING_DIMENSIONS).fill(0);
    unit[0] = 1;
    return unit;
  }
  const config = externalEmbeddingConfig();
  const cacheKey = createHash('sha256').update(`${config.model}\u0000${input}`).digest('hex');
  const cached = externalEmbeddingCache.get(cacheKey);
  if (cached) {
    externalEmbeddingCache.delete(cacheKey);
    externalEmbeddingCache.set(cacheKey, cached);
    return [...cached];
  }
  const timeout = AbortSignal.timeout(25_000);
  const signal = context?.signal ? AbortSignal.any([context.signal, timeout]) : timeout;
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await externalEmbeddingPause(400 * 3 ** (attempt - 1), signal);
    let response;
    try {
      response = await fetch(config.endpoint, {
        method: 'POST',
        signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${config.apiKey}` },
        body: JSON.stringify({
          model: config.model,
          input: [input],
          dimensions: config.dimensions,
          encoding_format: 'float',
        }),
      });
    } catch (error) {
      if (signal.aborted) throw new Error('Embedding request aborted or timed out');
      lastError = new Error(`Embedding request failed: ${String(error?.message ?? error).slice(0, 200)}`);
      continue;
    }
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = String(body?.error?.message ?? body?.message ?? response.statusText).slice(0, 200);
      lastError = new Error(`Embedding provider returned HTTP ${response.status}: ${detail}`);
      if (response.status === 429 || response.status >= 500) continue;
      throw lastError;
    }
    const vector = body?.data?.[0]?.embedding;
    if (!Array.isArray(vector) || vector.length !== config.dimensions || !vector.every(value => Number.isFinite(value))) {
      throw new Error(
        `Embedding provider returned ${Array.isArray(vector) ? vector.length : 'no'} values; expected ${config.dimensions}`,
      );
    }
    externalEmbeddingCache.set(cacheKey, vector);
    if (externalEmbeddingCache.size > EXTERNAL_EMBEDDING_CACHE_LIMIT) {
      externalEmbeddingCache.delete(externalEmbeddingCache.keys().next().value);
    }
    return [...vector];
  }
  throw lastError ?? new Error('Embedding request failed');
}

// ---------------------------------------------------------------------------
// Dual-Track ML Priority Scoring (`ctx.compute.invoke`) & Outcome Feedback Loop
// Self-contained in implementation.mjs (single-file Foundry installation contract)
// ---------------------------------------------------------------------------

const ML_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ML_BOSS_RE = /boss|直聘/i;
const ML_INTERVIEW_TEXT_RE = /面试|求职|应聘|薪资|入职|转正|offer|简历|hc|岗位面试/i;
const ML_INTERVIEW_ORG_CHANNELS = new Set(['招聘/面试', '邮件/招聘接触']);

function scrubMlPiiText(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, ' __EMAIL__ ')
    .replace(/https?:\/\/[^\s)>"']+/gi, ' __URL__ ')
    .replace(/\bwxid_[A-Za-z0-9_-]{4,}\b/gi, ' __WXID__ ')
    .replace(/(?:\+?\d{1,3}[\s-]?)?(?:1[3-9]\d{9}|\d{3,4}[\s-]\d{7,8})/g, ' __PHONE__ ')
    .replace(/\b\d{7,}\b/g, ' __NUM__ ')
    .replace(/\s+/g, ' ')
    .trim();
}

function mlDiffHours(laterIso, earlierIso) {
  const a = Date.parse(laterIso || '');
  const b = Date.parse(earlierIso || '');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, (a - b) / 3_600_000);
}

function classifyMlOpportunitySegment(oppProps, orgProps, contextText) {
  const stage = String(oppProps.stage || 'lead');
  const sourceSystem = String(oppProps.sourceSystem || '');
  const pipelineTrack = oppProps.pipelineTrack ?? null;
  const opportunityType = oppProps.opportunityType ?? null;
  const orgSourceChannel = orgProps?.sourceChannel ?? null;
  const combined = `${orgSourceChannel || ''} ${contextText || ''}`;
  const hasBoss = ML_BOSS_RE.test(combined);
  const isInterviewChannel = Boolean(orgSourceChannel && ML_INTERVIEW_ORG_CHANNELS.has(orgSourceChannel));
  const hasInterviewText = ML_INTERVIEW_TEXT_RE.test(contextText || '');

  if (
    stage === 'lost' &&
    (isInterviewChannel || (sourceSystem === 'operation_forge_crm' && (hasBoss || hasInterviewText)))
  ) {
    return {
      commercialSegment: hasBoss ? 'historical_boss_interview_lost' : 'historical_interview_lost',
      isHistoricalJobInterviewLost: true,
      isRecruitingPipeline: false,
    };
  }
  if (opportunityType === 'recruiting' || (pipelineTrack === 'internal_other' && sourceSystem === 'social_job_leads')) {
    return {
      commercialSegment: 'recruiting_pipeline',
      isHistoricalJobInterviewLost: false,
      isRecruitingPipeline: true,
    };
  }
  return {
    commercialSegment: 'b2b_commercial',
    isHistoricalJobInterviewLost: false,
    isRecruitingPipeline: false,
  };
}

async function buildIntakeComputePayloadFromGraph(objects, intakeRef) {
  const row = await objects.read(intakeRef);
  const p = row.properties || {};

  let [matchedOrg] = await objects.follow(intakeRef, 'matchedOrganization').catch(() => []);
  if (!matchedOrg && p.matchedOrganizationId) {
    [matchedOrg] = await objects.queryAll({ type: 'Organization', where: { id: p.matchedOrganizationId } }).catch(() => []);
  }
  let [matchedOpp] = await objects.follow(intakeRef, 'matchedOpportunity').catch(() => []);
  if (!matchedOpp && p.matchedOpportunityId) {
    [matchedOpp] = await objects.queryAll({ type: 'Opportunity', where: { id: p.matchedOpportunityId } }).catch(() => []);
  }

  // Strictly point-in-time prior peer activity (ts_prior < current occurredAt; zero post-triage fields)
  const occurredAt = p.occurredAt || p.recordedAt || p.updatedAt || null;
  const currentTsMs = Number.isFinite(Date.parse(occurredAt || '')) ? Date.parse(occurredAt) : null;
  let priorPeerMessageCount = 0;
  let priorSellerCount = 0;
  let priorInboundCount = 0;
  let latestPriorTsMs = 0;
  let priorPeerHasOrgLink = false;
  let priorPeerHasOppLink = false;

  if (p.peerFingerprint && currentTsMs !== null) {
    const peerRows = await objects.queryAll({
      type: 'CommunicationIntake',
      where: { peerFingerprint: p.peerFingerprint },
    }).catch(() => []);
    for (const r of peerRows) {
      if (r.ref?.id === intakeRef.id) continue;
      const rp = r.properties || {};
      const rTs = Date.parse(rp.occurredAt || rp.recordedAt || rp.updatedAt || '');
      if (!Number.isFinite(rTs) || rTs >= currentTsMs) continue;
      priorPeerMessageCount += 1;
      if (rp.sellerSide) priorSellerCount += 1;
      if (rp.direction === 'inbound' || rp.direction === 'bidirectional' || rp.lastInboundAt) {
        priorInboundCount += 1;
      }
      if (rTs > latestPriorTsMs) latestPriorTsMs = rTs;
      if (rp.matchedOrganizationId) priorPeerHasOrgLink = true;
      if (rp.matchedOpportunityId) priorPeerHasOppLink = true;
    }
  }

  const lastInboundAt = p.lastInboundAt ?? null;
  const lastOutboundAt = p.lastOutboundAt ?? null;
  const inMs = Date.parse(lastInboundAt || '');
  const outMs = Date.parse(lastOutboundAt || '');
  const inboundAfterOutbound = Number.isFinite(inMs) && (!Number.isFinite(outMs) || inMs >= outMs);

  return {
    intakeId: intakeRef.id,
    channel: String(p.channel || 'unknown'),
    direction: p.direction ?? null,
    relationshipClass: String(p.relationshipClass || 'unknown'),
    sellerSide: Boolean(p.sellerSide),
    replyState: p.replyState ?? null,
    collateralIntent: p.collateralIntent ?? null,
    occurredAt,
    lastInboundAt,
    lastOutboundAt,
    topicSummary: scrubMlPiiText(p.topicSummary || ''),
    hasMatchedOrganization: Boolean(matchedOrg || p.matchedOrganizationId),
    hasMatchedOpportunity: Boolean(matchedOpp || p.matchedOpportunityId),
    matchedOrgRole: matchedOrg?.properties?.orgRole ?? null,
    matchedOrgCustomerStatus: matchedOrg?.properties?.customerStatus ?? null,
    matchedOppStage: matchedOpp?.properties?.stage ?? null,
    priorPeerMessageCount,
    priorPeerSellerSideRate:
      priorPeerMessageCount > 0 ? (priorSellerCount + 1) / (priorPeerMessageCount + 2) : 0.5,
    priorPeerInboundRate:
      priorPeerMessageCount > 0 ? (priorInboundCount + 1) / (priorPeerMessageCount + 2) : 0.5,
    hoursSincePriorPeerMessage:
      latestPriorTsMs > 0 && currentTsMs !== null ? Math.max(0, (currentTsMs - latestPriorTsMs) / 3_600_000) : null,
    priorPeerHasOrgLink,
    priorPeerHasOppLink,
    inboundLagHours: mlDiffHours(occurredAt, lastInboundAt),
    outboundLagHours: mlDiffHours(occurredAt, lastOutboundAt),
    inboundAfterOutbound,
    unansweredInboundHours: inboundAfterOutbound ? mlDiffHours(occurredAt, lastInboundAt) : null,
    hasProjectKey: Boolean(p.projectKey && String(p.projectKey).trim()),
  };
}

async function buildOpportunityComputePayloadFromGraph(objects, oppRef, context) {
  const row = await objects.read(oppRef);
  const p = row.properties || {};

  // Note: CONFIDENTIAL Opportunity.amount is NEVER read or sent to the INTERNAL ML endpoint,
  // and post-outcome mutable fields (pricingStatus, orgCustomerStatus, linkedEvidenceCount,
  // linkedIntakeCount, post-reply OutreachThread lastInboundAt/reply counts) are excluded.
  const [orgs, threads, evidences] = await allOrSerial([
    () => objects.follow(oppRef, 'organization').catch(() => []),
    () => objects.follow(oppRef, 'outreachThreads').catch(() => []),
    () => objects.follow(oppRef, 'evidences').catch(() => []),
  ]);

  const orgProps = orgs[0]?.properties || null;
  const evText = evidences.map(e => `${e.properties?.name || ''} ${e.properties?.notes || ''}`).join(' ');
  const segmentContextText = scrubMlPiiText(`${p.name || ''} ${p.nextAction || ''} ${evText}`).slice(0, 1200);
  const contextText = scrubMlPiiText(`${p.name || ''} ${p.nextAction || ''}`).slice(0, 800);
  const seg = classifyMlOpportunitySegment(p, orgProps, segmentContextText);

  const channels = new Set();
  for (const th of threads) {
    const tp = th.properties || {};
    if (tp.channel) channels.add(tp.channel);
  }

  const nowMs = Date.parse(nowIso(context));
  const createdMs = Date.parse(p.occurredAt || p.recordedAt || '');

  return {
    opportunityId: oppRef.id,
    stage: String(p.stage || 'lead'),
    pipelineTrack: p.pipelineTrack ?? null,
    opportunityType: p.opportunityType ?? null,
    sourceSystem: p.sourceSystem ?? null,
    confirmationState: p.confirmationState ?? null,
    salesFollowUpOwned: Boolean(p.salesFollowUpOwned),
    hasNextAction: Boolean(p.nextAction && String(p.nextAction).trim()),
    hasNextActionDue: Boolean(p.nextActionDue && String(p.nextActionDue).trim()),
    orgRole: orgProps?.orgRole ?? null,
    orgSourceChannel: orgProps?.sourceChannel ?? null,
    commercialSegment: seg.commercialSegment,
    isHistoricalJobInterviewLost: seg.isHistoricalJobInterviewLost,
    isRecruitingPipeline: seg.isRecruitingPipeline,
    outreachThreadCount: threads.length,
    outreachChannels: [...channels].sort(),
    ageDays: Number.isFinite(createdMs) && Number.isFinite(nowMs) ? Math.max(0, (nowMs - createdMs) / 86_400_000) : null,
    contextText,
  };
}

function resolveAuthoritativeArtifactDigest(endpointName, invocation, result) {
  const boundDigest = typeof invocation?.modelArtifactDigest === 'string' && invocation.modelArtifactDigest.trim()
    ? invocation.modelArtifactDigest.trim().toLowerCase()
    : '';
  const responseDigest = typeof result?.artifactDigest === 'string' && result.artifactDigest.trim()
    ? result.artifactDigest.trim().toLowerCase()
    : '';
  if (boundDigest && responseDigest && boundDigest !== responseDigest) {
    throw new Error(
      `Compute endpoint "${endpointName}" artifactDigest mismatch: Foundry bound ${boundDigest}, service returned ${responseDigest}`,
    );
  }
  return boundDigest || responseDigest;
}

async function scoreCommunicationIntakePriority(
  { intake, endpointName = 'crm_intake_priority_scorer', version, idempotencyKey },
  context,
) {
  if (!context?.compute || typeof context.compute.invoke !== 'function') {
    throw new Error('Foundry context.compute.invoke() bridge is unavailable in this runtime');
  }
  const input = await buildIntakeComputePayloadFromGraph(context.objects, intake);
  const invocation = await context.compute.invoke(endpointName, input, compact({ version, idempotencyKey }));
  if (invocation?.status !== 'succeeded' || !invocation?.result || typeof invocation.result !== 'object') {
    throw new Error(
      `Compute endpoint "${endpointName}" invocation failed (status=${invocation?.status ?? 'unknown'}): ${invocation?.error || 'no result'}`,
    );
  }
  const r = invocation.result;
  const authoritativeDigest = resolveAuthoritativeArtifactDigest(endpointName, invocation, r);
  return {
    intakeId: intake.id,
    computeInvocationId: String(invocation.invocationId || invocation.id),
    endpointId: String(invocation.endpointId || ''),
    endpointRid: String(invocation.endpointRid || ''),
    modelName: String(invocation.modelName || r.modelName || 'crm-intake-priority-scorer'),
    modelVersion: String(invocation.modelVersion || r.modelVersion || '1.0.0'),
    artifactDigest: authoritativeDigest,
    calibratedProbability: Number(r.calibratedProbability),
    rawProbability: Number(r.rawProbability ?? r.calibratedProbability),
    priorityScore: Number(r.priorityScore),
    recommendedTriageLane: String(r.recommendedTriageLane),
    decisionThreshold: Number(r.decisionThreshold ?? 0.5),
    topAttributions: Array.isArray(r.topAttributions) ? r.topAttributions : [],
    durationMs: Number(invocation.durationMs ?? r.latencyMs ?? 0),
  };
}

async function scoreOpportunityPriority(
  { opportunity, endpointName = 'crm_opportunity_priority_scorer', version, idempotencyKey },
  context,
) {
  if (!context?.compute || typeof context.compute.invoke !== 'function') {
    throw new Error('Foundry context.compute.invoke() bridge is unavailable in this runtime');
  }
  const input = await buildOpportunityComputePayloadFromGraph(context.objects, opportunity, context);
  const invocation = await context.compute.invoke(endpointName, input, compact({ version, idempotencyKey }));
  if (invocation?.status !== 'succeeded' || !invocation?.result || typeof invocation.result !== 'object') {
    throw new Error(
      `Compute endpoint "${endpointName}" invocation failed (status=${invocation?.status ?? 'unknown'}): ${invocation?.error || 'no result'}`,
    );
  }
  const r = invocation.result;
  const authoritativeDigest = resolveAuthoritativeArtifactDigest(endpointName, invocation, r);
  return {
    opportunityId: opportunity.id,
    computeInvocationId: String(invocation.invocationId || invocation.id),
    endpointId: String(invocation.endpointId || ''),
    endpointRid: String(invocation.endpointRid || ''),
    modelName: String(invocation.modelName || r.modelName || 'crm-opportunity-priority-scorer'),
    modelVersion: String(invocation.modelVersion || r.modelVersion || '1.0.0'),
    artifactDigest: authoritativeDigest,
    commercialSegment: String(r.commercialSegment || input.commercialSegment),
    isHistoricalJobInterviewLost: Boolean(r.isHistoricalJobInterviewLost),
    engagementProb: Number(r.engagementProb),
    priorityScore: Number(r.priorityScore),
    priorityBand: String(r.priorityBand),
    uncertaintyInterval: r.uncertaintyInterval || { lower: 0, upper: 1, confidenceLevel: 0.9, method: 'unknown' },
    coldStartNotice: String(r.coldStartNotice || ''),
    topAttributions: Array.isArray(r.topAttributions) ? r.topAttributions : [],
    durationMs: Number(invocation.durationMs ?? r.latencyMs ?? 0),
  };
}

async function recordCommunicationIntakePriorityScore(params, context) {
  const scored = await scoreCommunicationIntakePriority(params, context);
  const ts = nowIso(context);
  return context.edit(params.intake, async graph => {
    const row = await graph.read(params.intake);
    await graph.edit(params.intake, row.revision, withUpdatedAt(compact({
      lastMlComputeInvocationId: scored.computeInvocationId,
      mlPriorityScore: scored.priorityScore,
      mlCalibratedProbability: scored.calibratedProbability,
      mlRecommendedTriageLane: scored.recommendedTriageLane,
      mlModelArtifactDigest: /^[a-f0-9]{64}$/i.test(scored.artifactDigest) ? scored.artifactDigest.toLowerCase() : undefined,
      mlScoredAt: ts,
    })));
  });
}

async function recordOpportunityPriorityScore(params, context) {
  const scored = await scoreOpportunityPriority(params, context);
  const ts = nowIso(context);
  return context.edit(params.opportunity, async graph => {
    const row = await graph.read(params.opportunity);
    // 时间戳相同也无法辨别旧业务编辑和评分的先后。评分只写模型字段。
    await graph.edit(params.opportunity, row.revision, compact({
      lastMlComputeInvocationId: scored.computeInvocationId,
      mlPriorityScore: scored.priorityScore,
      mlEngagementProb: scored.engagementProb,
      mlCommercialSegment: scored.commercialSegment,
      mlModelArtifactDigest: /^[a-f0-9]{64}$/i.test(scored.artifactDigest) ? scored.artifactDigest.toLowerCase() : undefined,
      mlScoredAt: ts,
    }));
  });
}

function enqueueMlComputeOutcomeEffect(context, {
  invocationId,
  actualValue,
  outcomeLabel,
  priorProbability,
  linkedObjectType,
  linkedObjectId,
  decisionId,
  observedAt,
  metadata = {},
}) {
  if (!invocationId || !ML_UUID_RE.test(String(invocationId))) return false;
  if (context?.scenarioEvaluation || context?.directAction === false || typeof context?.deferEffect !== 'function') {
    return false;
  }
  const numericActual = Number(actualValue);
  const hasPriorProb = priorProbability !== null && priorProbability !== undefined && Number.isFinite(Number(priorProbability));
  const p = hasPriorProb ? Number(priorProbability) : null;
  const errorMetrics = hasPriorProb && Number.isFinite(numericActual)
    ? {
        predictedProbability: Number(p.toFixed(6)),
        actualLabel: numericActual,
        absError: Number(Math.abs(p - numericActual).toFixed(6)),
        brierError: Number(((p - numericActual) ** 2).toFixed(6)),
      }
    : {};

  const homeDir = process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
  const gatewayUrl = (process.env.MDN_EFFECT_CALLBACK_URL || process.env.MDN_COMPANY_URL || 'http://127.0.0.1:4780').replace(/\/+$/, '');
  const safeLabel = String(outcomeLabel || 'outcome').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32);
  const safeTarget = String(linkedObjectId || invocationId).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 36);
  const effectName = `record_ml_outcome_${safeLabel}_${safeTarget}`;

  try {
    context.deferEffect({
      name: effectName,
      handler: 'RecordMlComputeOutcomeEffect',
      payload: compact({
        invocationId: String(invocationId),
        actualValue,
        outcomeLabel,
        errorMetrics,
        observedAt: observedAt || new Date().toISOString(),
        linkedObjectType,
        linkedObjectId,
        decisionId,
        metadata,
        callbackMeta: { gatewayUrl, homeDir },
      }),
    });
    return true;
  } catch {
    // Non-fatal in Scenario evaluations where external effects are intentionally disallowed
    return false;
  }
}

async function executeRecordMlComputeOutcomeEffect(payload, { signal } = {}) {
  if (!payload?.invocationId || process.env.MDN_EFFECT_CALLBACK_SKIP === '1') {
    return { skipped: true };
  }
  const homeDir = payload.callbackMeta?.homeDir || process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
  const gatewayUrl = (process.env.MDN_EFFECT_CALLBACK_URL || payload.callbackMeta?.gatewayUrl || 'http://127.0.0.1:4780').replace(/\/+$/, '');
  const token = resolveCallbackOperatorToken(homeDir);
  if (!gatewayUrl || !token) {
    return { skipped: true, reason: 'missing_callback_gateway_or_token' };
  }
  const body = compact({
    invocationId: payload.invocationId,
    actualValue: payload.actualValue,
    outcomeLabel: payload.outcomeLabel,
    errorMetrics: payload.errorMetrics ?? {},
    observedAt: payload.observedAt,
    linkedObjectType: payload.linkedObjectType,
    linkedObjectId: payload.linkedObjectId,
    decisionId: payload.decisionId,
    metadata: payload.metadata ?? {},
  });
  const res = await fetch(`${gatewayUrl}/ontology/services/record_compute_outcome`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`record_compute_outcome callback HTTP ${res.status}: ${text.slice(0, 240)}`);
  }
  return res.json();
}

export function register() {
  const evalEntries = [
    // Core delivery actions & guards
    ['RegisterProject', registerProject],
    ['UpdateProjectDimensions', updateProjectDimensions],
    ['RecordCommitment', recordCommitment],
    ['AddAcceptanceCriterion', addAcceptanceCriterion],
    ['CanAddAcceptanceCriterion', canAddAcceptanceCriterion],
    ['UpdateCommitmentMetadata', updateCommitmentMetadata],
    ['CanUpdateCommitmentMetadata', canUpdateCommitmentMetadata],
    ['SubmitDeliverable', submitDeliverable],
    ['CanSubmitDeliverable', canSubmitDeliverable],
    ['RecordAcceptance', recordAcceptance],
    ['CanRecordAcceptance', canRecordAcceptance],
    ['CancelCommitment', cancelCommitment],
    ['CanCancelCommitment', canCancelCommitment],

    // CRM master data: manual registration, profile editing, link-only sync & org/person merge
    ['RegisterOrganization', registerOrganization],
    ['CanRegisterOrganization', canRegisterOrganization],
    ['UpdateOrganizationProfile', updateOrganizationProfile],
    ['CanUpdateOrganizationProfile', canUpdateOrganizationProfile],
    ['MergeOrganizations', mergeOrganizations],
    ['CanMergeOrganizations', canMergeOrganizations],
    ['RegisterPerson', registerPerson],
    ['CanRegisterPerson', canRegisterPerson],
    ['UpdatePersonProfile', updatePersonProfile],
    ['CanUpdatePersonProfile', canUpdatePersonProfile],
    ['MergePersons', mergePersons],
    ['CanMergePersons', canMergePersons],
    ['LinkCrmRelationships', linkCrmRelationships],
    ['CanLinkCrmRelationships', canLinkCrmRelationships],
    ['RecordOpportunity', recordOpportunity],
    ['AdvanceOpportunityStage', advanceOpportunityStage],
    ['CanAdvanceOpportunityStage', canAdvanceOpportunityStage],
    ['UpdateOpportunityDetails', updateOpportunityDetails],
    ['CanUpdateOpportunityDetails', canUpdateOpportunityDetails],
    ['ReopenOpportunity', reopenOpportunity],
    ['CanReopenOpportunity', canReopenOpportunity],
    ['RecordEvidence', recordEvidence],
    ['RetractEvidence', retractEvidence],
    ['CanRetractEvidence', canRetractEvidence],
    ['SubmitCrmSalesSignal', submitCrmSalesSignal],
    ['ApplyCrmSalesSignal', applyCrmSalesSignal],
    ['TriageCommunicationIntake', triageCommunicationIntake],
    ['ProposeCommunicationIntakeConsultation', proposeCommunicationIntakeConsultation],
    ['NormalizePipelineRow', normalizePipelineRow],

    // Execution, Blockable Dependency & Decision
    ['RecordWorkItem', recordWorkItem],
    ['UpdateWorkItemStatus', updateWorkItemStatus],
    ['ApplyFeishuTaskCompletion', applyFeishuTaskCompletion],
    ['ReconcileFeishuTaskCompletionSignal', reconcileFeishuTaskCompletionSignal],
    ['CanReconcileFeishuTaskCompletionSignal', canReconcileFeishuTaskCompletionSignal],
    ['CanApplyFeishuTaskCompletion', canApplyFeishuTaskCompletion],
    ['RecordOperationalTelemetry', recordOperationalTelemetry],
    ['RecordDependency', recordDependency],
    ['CanRecordDependency', canRecordDependency],
    ['ResolveDependency', resolveDependency],
    ['CanResolveDependency', canResolveDependency],
    ['RecordDecision', recordDecision],
    ['DismissCommunicationIntake', dismissCommunicationIntake],
    ['ResolveDecision', resolveDecision],
    ['CanResolveDecision', canResolveDecision],

    // Assets, Federated Summaries & Commercial Milestones
    ['RegisterAsset', registerAsset],
    ['UpdateAsset', updateAsset],
    ['PublishProjectSummary', publishProjectSummary],
    ['CanPublishProjectSummary', canPublishProjectSummary],
    ['MarkProjectSummaryStale', markProjectSummaryStale],
    ['CanMarkProjectSummaryStale', canMarkProjectSummaryStale],
    ['RevokeProjectSummary', revokeProjectSummary],
    ['CanRevokeProjectSummary', canRevokeProjectSummary],
    ['RecordCommercialMilestone', recordCommercialMilestone],
    ['AdvanceCommercialMilestone', advanceCommercialMilestone],
    ['CanAdvanceCommercialMilestone', canAdvanceCommercialMilestone],

    // Executive read-only query functions
    ['ListPendingDecisions', listPendingDecisions],
    ['ListAttentionCommitments', listAttentionCommitments],
    ['ListActiveOpportunities', (input, context) => queryActiveOpportunities(input, context, false)],
    ['ListPendingAcceptances', listPendingAcceptances],
    ['ListOwnedProductsAndAssets', listOwnedProductsAndAssets],
    ['GetExecutiveOverview', getExecutiveOverview],
    ['GetExecutiveOverviewIncludingRestricted', getExecutiveOverviewIncludingRestricted],
    ['ListPendingCommunicationIntakes', listPendingCommunicationIntakes],
    ['GetCommunicationIntakeContext', getCommunicationIntakeContext],
    ['ValidateCommunicationIntakeConsultation', validateCommunicationIntakeConsultation],

    // Company ScheduleEvent status guard & read-only query (RecordCompanyScheduleEvent & MarkScheduleEventSynced retired in v0.7.0 -> ScheduleEventSource D1 Pipeline)
    ['UpdateScheduleEventStatus', updateScheduleEventStatus],
    ['CanUpdateScheduleEventStatus', canUpdateScheduleEventStatus],
    ['ListUpcomingCompanySchedules', listUpcomingCompanySchedules],

    // Governed External Actions (Feishu + Google Workspace via Foundry action_effects)
    ['RequestSelfExternalAction', requestSelfExternalAction],
    ['StageExternalDispatch', stageExternalDispatch],
    ['RequestScheduleEventReschedule', requestScheduleEventReschedule],
    ['InspectSourceLinks', inspectSourceLinks],
    ['RecordScheduleObservation', recordScheduleObservation],
    ['ReconcileSourceLinks', reconcileSourceLinks],
    ['ReconcileTargetLinks', reconcileTargetLinks],
    ['UpdateExternalDispatchDraft', updateExternalDispatchDraft],
    ['ApproveExternalDispatch', approveExternalDispatch],
    ['CanApproveExternalDispatch', canApproveExternalDispatch],
    ['RejectExternalDispatch', rejectExternalDispatch],
    ['CanRejectExternalDispatch', canRejectExternalDispatch],
    ['ExecuteApprovedExternalDispatch', executeApprovedExternalDispatch],
    ['CanExecuteApprovedExternalDispatch', canExecuteApprovedExternalDispatch],
    ['RecordExternalDispatchReceipt', recordExternalDispatchReceipt],
    ['ListExternalDispatches', listExternalDispatches],

    // P1: OutreachThread tracking, silence scan & cognitive follow-up Scenarios
    ['UpsertOutreachThread', upsertOutreachThread],
    ['ScanDueOutreachAndOpportunities', scanDueOutreachAndOpportunities],
    ['CheckOutreachSilence', checkOutreachSilence],
    ['GetOutreachFollowUpContext', getOutreachFollowUpContext],
    ['ProposeOutreachFollowUp', proposeOutreachFollowUp],
    ['ValidateOutreachFollowUpProposal', validateOutreachFollowUpProposal],
    ['ListOutreachThreads', listOutreachThreads],

    // P2: Sales collateral & tailored Pitch Deck automation pipeline
    ['RequestSalesCollateral', requestSalesCollateral],
    ['MarkSalesCollateralDelivered', markSalesCollateralDelivered],
    ['CancelSalesCollateralRequest', cancelSalesCollateralRequest],
    ['CanCancelSalesCollateralRequest', canCancelSalesCollateralRequest],
    ['GetSalesCollateralContext', getSalesCollateralContext],
    ['ProposeTailoredSalesCollateral', proposeTailoredSalesCollateral],
    ['ValidateSalesCollateralProposal', validateSalesCollateralProposal],
    ['ListSalesCollateralRequests', listSalesCollateralRequests],

    // v0.4.1: Pre-Meeting Battle Card, Post-Meeting Follow-Through & Pipeline Hygiene
    ['GeneratePreMeetingBrief', generatePreMeetingBrief],
    ['GetMeetingFollowThroughContext', getMeetingFollowThroughContext],
    ['ProposePostMeetingFollowThrough', proposePostMeetingFollowThrough],
    ['ValidatePostMeetingFollowThrough', validatePostMeetingFollowThrough],
    ['AnalyzeCrmPipelineHygiene', analyzeCrmPipelineHygiene],
    ['ScanCrmHygieneAndReferrals', scanCrmHygieneAndReferrals],

    // Dynamic workflow triage handlers (replacing hardcoded workflow literals)
    ['TriageBlockedCommitment', triageBlockedCommitment],
    ['RunOpportunityQualificationPlaybook', runOpportunityQualificationPlaybook],

    // v0.8.0: SEO / GEO Growth Ontology Extension Actions, Guards, Validators & Ops Queries
    ['RegisterWebPage', registerWebPage],
    ['CanRegisterWebPage', canRegisterWebPage],
    ['RegisterBuyerIntentCluster', registerBuyerIntentCluster],
    ['ProposeGrowthHypothesis', proposeGrowthHypothesis],
    ['CanProposeGrowthHypothesis', canProposeGrowthHypothesis],
    ['AdvanceGrowthHypothesisStage', advanceGrowthHypothesisStage],
    ['CanAdvanceGrowthHypothesisStage', canAdvanceGrowthHypothesisStage],
    ['RecordGrowthPrMerged', recordGrowthPrMerged],
    ['CanRecordGrowthPrMerged', canRecordGrowthPrMerged],
    ['ConfirmWebPageDeployment', confirmWebPageDeployment],
    ['CanConfirmWebPageDeployment', canConfirmWebPageDeployment],
    ['VerifySearchRecrawl', verifySearchRecrawl],
    ['CanVerifySearchRecrawl', canVerifySearchRecrawl],
    ['RecordGeoCitationRun', recordGeoCitationRun],
    ['CanRecordGeoCitationRun', canRecordGeoCitationRun],
    ['ProposeExternalDistribution', proposeExternalDistribution],
    ['CanProposeExternalDistribution', canProposeExternalDistribution],
    ['ValidateExternalDistributionProposal', validateExternalDistributionProposal],
    ['VerifyExternalDistribution', verifyExternalDistribution],
    ['CanVerifyExternalDistribution', canVerifyExternalDistribution],
    ['ReconcileGrowthFunnelAttribution', reconcileGrowthFunnelAttribution],
    ['HandleSeoIndexRegression', handleSeoIndexRegression],
    ['HandleSeoPipelineAuthStale', handleSeoPipelineAuthStale],
    ['VerifyRegisteredWebPageCrawl', verifyRegisteredWebPageCrawl],
    ['VerifyRegisteredWebPageGsc', verifyRegisteredWebPageGsc],
    ['GetSeoGeoOpsOverview', getSeoGeoOpsOverview],
    ['ListWebPages', listWebPages],
    ['ListBuyerIntentClusters', listBuyerIntentClusters],
    ['ListGeoCitationRuns', listGeoCitationRuns],
    ['ListDistributionAssets', listDistributionAssets],
    ['ListGrowthHypotheses', listGrowthHypotheses],
    ['CheckGrowthMachineryCompliance', checkGrowthMachineryCompliance],
    ['ResolveIntentClusterRefreshRow', resolveIntentClusterRefreshRow],
    ['SynthesizeIntentClusterPainSignals', synthesizeIntentClusterPainSignals],

    // Dual-track ML priority scoring via Foundry ctx.compute.invoke()
    ['ScoreCommunicationIntakePriority', scoreCommunicationIntakePriority],
    ['ScoreOpportunityPriority', scoreOpportunityPriority],
    ['RecordCommunicationIntakePriorityScore', recordCommunicationIntakePriorityScore],
    ['RecordOpportunityPriorityScore', recordOpportunityPriorityScore],
  ].map(([name, fn]) => [name, guarded(name, fn)]);

  const embedLocalDef = {
    apiName: 'embedTextLocal',
    description: '本地双语（中英）语义向量嵌入函数（256 维，零外部出境，支持受保护客户数据与 SemanticSearch 增量索引）',
    version: '1.0.0',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
      additionalProperties: false,
    },
    returns: {
      type: 'array',
      items: { type: 'number' },
      minItems: EMBED_LOCAL_DIM,
      maxItems: EMBED_LOCAL_DIM,
    },
  };

  return {
    driver: () => createDeepSeekAgentDriver(),
    effects: new Map([
      ['FeishuConnectorEffect', executeFeishuConnectorEffect],
      ['CompleteBoundFeishuWorkItem', executeBoundFeishuWorkItemCompletion],
      ['GwsConnectorEffect', executeGwsConnectorEffect],
      ['RecordMlComputeOutcomeEffect', executeRecordMlComputeOutcomeEffect],
    ]),
    handlers: new Map([
      ...evalEntries,
      // Backing Data Source readers (6 Foundry D1 Pipeline DataSources — NOT marked scenarioEvaluation)
      ['ReadCrmOrganizationSnapshot', makeCrmSnapshotReader()],
      ['ReadCrmPersonSnapshot', makeCrmSnapshotReader()],
      ['ReadCommIntakeSnapshot', makeCrmSnapshotReader()],
      ['ReadScheduleEventSnapshot', makeCrmSnapshotReader()],
      ['ReadMeetingMinutesSnapshot', makeCrmSnapshotReader()],
      ['ReadFeishuTaskCompletionSignals', makeCrmSnapshotReader()],
      ['ReadSalesAssetSnapshot', makeCrmSnapshotReader()],
      // v0.8.0 SEO / GEO D1 Pipeline Backing DataSource readers
      ['ReadWebPageSiteCrawlSnapshot', makeCrmSnapshotReader()],
      ['ReadWebPageGscSyncSnapshot', makeCrmSnapshotReader()],
      ['ReadGrowthFunnelAttributionSnapshot', makeCrmSnapshotReader()],
      ['ReadBuyerIntentClusterRefreshSnapshot', makeCrmSnapshotReader()],
    ]),
    functions: [
      {
        definition: embedLocalDef,
        implementationId: 'mdn-bilingual-semantic-local-256-v1',
        handler: withScenarioEvaluation(embedTextLocal),
      },
      {
        definition: EXTERNAL_EMBEDDING_DEFINITION,
        implementationId: EXTERNAL_EMBEDDING_IMPLEMENTATION_ID,
        handler: withScenarioEvaluation(embedTextExternal),
      },
    ],
    sources: new Map([
      ['CrmOrganizationSource', makeCrmSourceProjection('Organization', [
        'id', 'name', 'orgRole', 'aliases', 'partnerType', 'customerStatus', 'partnerStatus',
        'industry', 'sourceChannel', 'customerType', 'cooperationMode', 'notes',
        'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt',
      ])],
      ['CrmPersonSource', makeCrmSourceProjection('Person', [
        'id', 'name', 'roleTitle', 'contactValidity', 'channelRef',
        'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt',
      ])],
      ['FeishuTaskCompletionSource', makeCrmSourceProjection('FeishuTaskCompletionSignal', ['id', 'name', 'taskGuid', 'workItemId', 'eventDigest'])],
      ['CommIntakeSource', makeCrmSourceProjection('CommunicationIntake', [
        'id', 'name', 'channel', 'triageState', 'relationshipClass',
        'sellerSide', 'actionableSales', 'confidence', 'projectKey',
        'peerLabel', 'peerFingerprint', 'topicSummary', 'classifierMode',
        'dataScope', 'proposedNextAction', 'targetOpportunityRevision', 'triageReason',
        'direction', 'threadRef', 'lastOutboundAt', 'lastInboundAt',
        'replyState', 'collateralIntent',
        'ownerPersonId', 'matchedOrganizationId', 'matchedOpportunityId',
        'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState',
      ])],
      ['ScheduleEventSource', makeCrmSourceProjection('ScheduleEvent', [
        'id', 'name', 'eventKind', 'status', 'startAt', 'endAt',
        'location', 'agendaSummary', 'sourceChannel',
        'externalCalendarProvider', 'externalCalendarId', 'externalCalendarEventId', 'calendarSyncState',
        'dataScope', 'dedupeKey',
        'ownerPersonId', 'matchedOrganizationId', 'matchedOpportunityId', 'relationshipReview',
        'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState',
      ])],
      ['MeetingMinutesSource', makeCrmSourceProjection('Evidence', [
        'id', 'name', 'kind', 'meetingFollowThroughStatus',
        'sourceRef', 'sourceVersion', 'occurredAt', 'recordedAt',
        'sourceSystem', 'sourceId', 'confirmationState', 'notes',
        'matchedOrganizationId', 'matchedOpportunityId', 'relationshipReview',
      ])],
      ['SalesAssetSource', makeCrmSourceProjection('Asset', [
        'id', 'name', 'assetKind', 'version', 'reuseScope', 'status',
        'canonicalRef', 'description',
        'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState',
      ])],
      ['WebPageSiteCrawlSource', makeSeoGeoSourceProjection('WebPage', {
        id: 'id', name: 'name', url: 'url', path: 'path', locale: 'locale',
        pageRole: 'pageRole', contentIdentity: 'contentIdentity', indexStatus: 'indexStatus',
        canonicalOk: 'canonicalOk', hreflangOk: 'hreflangOk', httpStatus: 'httpStatus', httpObservedAt: 'httpObservedAt', htmlSignalsMeasured: 'htmlSignalsMeasured',
        dataScope: 'dataScope',
        httpLatencyMs: 'http_latency_ms',
        sourceSystem: 'sourceSystem', sourceId: 'sourceId', sourceVersion: 'sourceVersion', occurredAt: 'occurredAt',
      })],
      ['WebPageGscSyncSource', makeSeoGeoSourceProjection('WebPage', {
        id: 'id', name: 'name', url: 'url', path: 'path', locale: 'locale',
        pageRole: 'pageRole', contentIdentity: 'contentIdentity', indexStatus: 'indexStatus',
        lastCrawlAt: 'lastCrawlAt', dataScope: 'dataScope',
        gscImpressions7d: 'gsc_impressions_7d', gscClicks7d: 'gsc_clicks_7d',
        gscAvgPosition7d: 'gsc_avg_position_7d', gscImpressions28d: 'gsc_impressions_28d',
        sourceSystem: 'sourceSystem', sourceId: 'sourceId', sourceVersion: 'sourceVersion', occurredAt: 'occurredAt',
      })],
      ['GrowthFunnelAttributionSource', makeCrmSourceProjection('Evidence', [
        'id', 'name', 'kind', 'sourceRef', 'sourceVersion', 'occurredAt', 'recordedAt',
        'sourceSystem', 'sourceId', 'confirmationState', 'notes', 'matchedOpportunityId',
      ])],
      ['BuyerIntentClusterRefreshSource', makeSeoGeoSourceProjection('BuyerIntentCluster', {
        id: 'id', clusterCode: 'clusterCode', name: 'name', buyerQuestion: 'buyerQuestion',
        locale: 'locale', intentType: 'intentType', priority: 'priority', fanOutQueries: 'fanOutQueries',
        evidenceOrigin: 'evidenceOrigin', searchVolumeStatus: 'searchVolumeStatus',
        latestGeoCitationGapSummary: 'latestGeoCitationGapSummary', gscMetricsSummary: 'gscMetricsSummary',
        gscImpressions7d: 'cluster_gsc_impressions_7d', gscClicks7d: 'cluster_gsc_clicks_7d',
        gscImpressions28d: 'cluster_gsc_impressions_28d', gscClicks28d: 'cluster_gsc_clicks_28d',
        gscAvgPosition28d: 'cluster_gsc_avg_position_28d', dataScope: 'dataScope',
        sourceSystem: 'sourceSystem', sourceId: 'sourceId', sourceVersion: 'sourceVersion',
        occurredAt: 'occurredAt', confirmationState: 'confirmationState',
      })],
    ]),
  };
}

// ---------------------------------------------------------------------------
// v0.5.2: Local Bilingual Semantic Embedding (256-dim, zero egress) & Release Evaluation Gate
// ---------------------------------------------------------------------------

const EMBED_LOCAL_DIM = 256;
const EMBED_CONCEPT_DIMS = 48;
const EMBED_HASH_DIMS = EMBED_LOCAL_DIM - EMBED_CONCEPT_DIMS;

const BILINGUAL_CONCEPT_ANCHORS = [
  /报价|比价|询价|底价|加价|利润|quote|quoting|pricing|quotation|rate/gi,
  /孤岛|整合|打通|老系统|重构|erp|crm|cim|silo|integrat|legacy/gi,
  /geo|seo|获客|流量|投流|sem|关键词|信源|站群|lead|marketing|traffic/gi,
  /提案|方案|公司介绍|简介|简报|pitch|deck|proposal|brochure|intro/gi,
  /通用版|定制版|模板|标准版|标准化|template|generic|custom|tailor/gi,
  /合同|签约|协议|法务|条款|msa|sow|contract|agreement|legal|redline/gi,
  /预算|费用|价格|收款|付款|发票|请款|水单|usd|rmb|budget|fee|invoice|payment/gi,
  /试点|演示|原型|验证|demo|poc|pilot|trial|prototype|sandbox/gi,
  /接口|api|mcp|a2a|webhook|sdk|接入|联调|准入|订位|availability|booking/gi,
  /本体|ontology|foundry|palantir|图谱|知识图谱|语义|semantic|graph/gi,
  /agent|智能体|工作流|自动化|调度|分流|workflow|automat|dispatch|orchestrat/gi,
  /货代|物流|海运|空运|航线|清关|订仓|订柜|海外仓|尾程|freight|logistics|shipping|customs/gi,
  /决策|汇报|审批|拍板|cmo|ceo|cto|vp|主管|领导|decision|approval|exec/gi,
  /交付|验收|交接|演练|周报|里程碑|deliver|acceptance|handover|milestone/gi,
  /微信|企微|邮件|邮箱|飞书|群聊|单聊|电话|wechat|mail|email|feishu|lark/gi,
  /跟进|催跟|沉默|回信|回执|查收|未回|followup|follow-up|nudge|reply|receipt/gi,
  /会议|纪要|妙记|访谈|会谈|拜访|日程|meeting|minutes|agenda|call|interview/gi,
  /机票|酒店|出行|餐厅|餐饮|打车|旅游|flight|hotel|restaurant|ride|travel|tablecheck/gi,
  /汽车|车机|试车|app|t-box|南非|加油站|tps|vehicle|car|auto|south africa/gi,
  /保险|理赔|暖哇|nova|insurance|claims|underwriting/gi,
  /电商|内容|短视频|直播|红人|ecommerce|content|retail/gi,
  /融资|投资|vc|天使|股权|战略合作|fundrais|investor|capital|equity/gi,
  /伙伴|生态|引荐|牵线|渠道|代理|分销|partner|ecosystem|referral|channel/gi,
  /研发|代码|ci|cd|测试|部署|工程|sdlc|code|devops|deploy|engineer/gi,
  /安全|权限|脱敏|合规|隐私|门禁|security|permission|compliance|privacy|guard/gi,
  /客服|接待|工单|筛选|投诉|售后|support|service|ticket|triage/gi,
  /财务|单据|核对|对账|报销|税务|finance|accounting|reconcil|audit/gi,
  /模型|llm|token|deepseek|openai|claude|gemini|gpt|model|prompt|rag|vector/gi,
  /招聘|面试|岗位|团队|工程师|hire|recruit|role|team|fde/gi,
  /背景|尽调|主体|实体|办公|规模|entity|due diligence|background|company/gi,
  /痛点|问题|卡点|风险|阻塞|异常|退信|pain|blocker|risk|issue|bounce|error/gi,
  /降温|观察|休眠|关闭|丢单|取消|dormant|lost|cancel|close|stagnant/gi,
  /升级|版本|发布|回滚|迁移|upgrade|release|rollback|migration|schema/gi,
  /官网|网站|域名|页面|landing|website|domain|cloudflare|html|pdf/gi,
  /数据|数据库|postgres|sql|指标|监控|data|database|metric|monitor/gi,
  /时间|期限|截止|延期|逾期|排期|deadline|due|overdue|schedule/gi,
  /确认|同意|认可|驳回|修改|confirm|approve|reject|revise|feedback/gi,
  /中国|上海|海外|美国|欧洲|香港|新加坡|china|shanghai|overseas|global|singapore/gi,
  /训练|培训|赋能|课程|工作坊|train|enable|workshop|onboarding/gi,
  /咖啡|饮品|门店|零售|manner|coffee|store|merchant/gi,
  /滴滴|去哪儿|美团|携程|千问|腾讯|阿里|didi|qunar|meituan|ctrip|tencent|alibaba/gi,
  /产品|平台|中台|引擎|工具|product|platform|engine|tool|os/gi,
  /成功|案例|标杆|效果|roi|量化|价值|case|result|value|impact/gi,
  /承诺|待办|任务|行动|commitment|todo|task|action/gi,
  /冲突|重复|去重|清洗|归并|conflict|dedupe|cleanse|merge|binding/gi,
  /草稿|审阅|人机协同|hitl|draft|review|scenario|stage/gi,
  /附件|文档|表格|云盘|知识库|attachment|doc|sheet|drive|wiki/gi,
  /优先级|紧急|高优|重点|核心|priority|urgent|core|focus/gi,
];

function fnv1a32(str, seed = 0x811c9dc5) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

export function embedTextLocal({ text }) {
  const raw = String(text ?? '').trim();
  const vec = new Float64Array(EMBED_LOCAL_DIM);

  // 1. Bilingual concept anchor dimensions (0..47)
  for (let i = 0; i < BILINGUAL_CONCEPT_ANCHORS.length && i < EMBED_CONCEPT_DIMS; i++) {
    const matches = raw.match(BILINGUAL_CONCEPT_ANCHORS[i]);
    if (matches && matches.length > 0) {
      vec[i] += 2.2 * Math.log1p(matches.length);
    }
  }

  // 2. Signed feature-hashed bilingual n-gram dimensions (48..255)
  const addFeature = (token, weight) => {
    const h1 = fnv1a32(token, 0x811c9dc5);
    const h2 = fnv1a32(token, 0x9e3779b1);
    const bucket = EMBED_CONCEPT_DIMS + (h1 % EMBED_HASH_DIMS);
    const sign = (h2 & 1) === 0 ? 1 : -1;
    vec[bucket] += sign * weight;
  };

  const lower = raw.toLowerCase();
  const latinTokens = lower.match(/[a-z0-9][a-z0-9_.-]{1,}/g) ?? [];
  for (const tok of latinTokens) {
    addFeature('w:' + tok, 1.3);
    if (tok.length >= 4) {
      for (let i = 0; i <= tok.length - 3; i++) {
        addFeature('g:' + tok.slice(i, i + 3), 0.45);
      }
    }
  }

  const cjkRuns = raw.match(/[\u4e00-\u9fff]+/g) ?? [];
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length; i++) {
      addFeature('c1:' + run[i], 0.55);
      if (i + 1 < run.length) addFeature('c2:' + run.slice(i, i + 2), 1.45);
      if (i + 2 < run.length) addFeature('c3:' + run.slice(i, i + 3), 1.0);
    }
  }

  let normSq = 0;
  for (let i = 0; i < EMBED_LOCAL_DIM; i++) normSq += vec[i] * vec[i];
  if (normSq === 0) {
    // Non-zero deterministic fallback for punctuation-only or empty text
    vec[EMBED_CONCEPT_DIMS + (fnv1a32(raw || 'empty') % EMBED_HASH_DIMS)] = 1;
    normSq = 1;
  }
  const invNorm = 1 / Math.sqrt(normSq);
  const out = new Array(EMBED_LOCAL_DIM);
  for (let i = 0; i < EMBED_LOCAL_DIM; i++) {
    out[i] = Number((vec[i] * invNorm).toFixed(6));
  }
  return out;
}

// ---------------------------------------------------------------------------
// v0.6.0: Deterministic D1 Pipeline Row Normalizer (CSV null -> undefined & typed coercion)
// ---------------------------------------------------------------------------
function normalizePipelineRow(row) {
  const out = {};
  const boolFields = new Set(['sellerSide', 'actionableSales', 'canonicalOk', 'hreflangOk', 'inSitemap', 'isTest', 'landingPageRegistered', 'isBrandNav', 'clusterEligible']);
  const numFields = new Set(['confidence', 'impressions', 'clicks', 'ctr', 'position', '_mergeSeq']);
  const intFields = new Set(['targetOpportunityRevision', 'httpStatus']);
  const jsonObjFields = new Set([
    'gsc_impressions_7d', 'gsc_clicks_7d', 'gsc_avg_position_7d', 'gsc_impressions_28d', 'http_latency_ms',
    'cluster_gsc_impressions_7d', 'cluster_gsc_clicks_7d', 'cluster_gsc_impressions_28d', 'cluster_gsc_clicks_28d', 'cluster_gsc_avg_position_28d',
  ]);
  for (const [key, rawVal] of Object.entries(row ?? {})) {
    if (rawVal === null || rawVal === undefined) {
      out[key] = undefined;
      continue;
    }
    if (jsonObjFields.has(key)) {
      if (typeof rawVal === 'object' && !Array.isArray(rawVal)) {
        out[key] = rawVal;
      } else {
        const s = String(rawVal).trim();
        if (!s) {
          out[key] = undefined;
        } else {
          try {
            out[key] = JSON.parse(s);
          } catch {
            out[key] = undefined;
          }
        }
      }
      continue;
    }
    if (key === 'aliases' || key === 'fanOutQueries') {
      if (Array.isArray(rawVal)) {
        const cleaned = rawVal.map(v => String(v).trim()).filter(Boolean);
        out[key] = cleaned.length ? cleaned : undefined;
      } else {
        const s = String(rawVal).trim();
        if (!s) {
          out[key] = undefined;
        } else if (s.startsWith('[')) {
          try {
            const parsed = JSON.parse(s);
            const cleaned = Array.isArray(parsed) ? parsed.map(v => String(v).trim()).filter(Boolean) : [];
            out[key] = cleaned.length ? cleaned : undefined;
          } catch {
            out[key] = s.split('|').map(v => v.trim()).filter(Boolean);
          }
        } else {
          const cleaned = s.split('|').map(v => v.trim()).filter(Boolean);
          out[key] = cleaned.length ? cleaned : undefined;
        }
      }
      continue;
    }
    if (typeof rawVal === 'string') {
      const trimmed = rawVal.trim();
      if (trimmed === '') {
        out[key] = undefined;
        continue;
      }
      if (boolFields.has(key)) {
        if (trimmed.toLowerCase() === 'true') out[key] = true;
        else if (trimmed.toLowerCase() === 'false') out[key] = false;
        else out[key] = trimmed;
        continue;
      }
      if (numFields.has(key)) {
        const n = Number(trimmed);
        out[key] = Number.isFinite(n) ? n : trimmed;
        continue;
      }
      if (intFields.has(key)) {
        const n = Number(trimmed);
        out[key] = Number.isInteger(n) ? n : trimmed;
        continue;
      }
      out[key] = trimmed;
      continue;
    }
    out[key] = rawVal;
  }
  return out;
}

export const MDN_RELEASE_EVALUATION_POLICY = 'mdn-company-release-gate-v1';

export function evaluateMdnCompanyRelease(model, bindings) {
  const doc = model.document;
  const objNames = new Set((doc.objectTypes ?? []).map(o => o.apiName));
  const actionMap = new Map((doc.actionTypes ?? []).map(a => [a.apiName, a]));
  const fnMap = new Map((doc.functionTypes ?? []).map(f => [f.apiName, f]));
  const ifaceNames = new Set((doc.interfaceTypes ?? []).map(i => i.apiName));
  const srcNames = new Set((doc.dataSources ?? []).map(s => s.apiName));
  const described = typeof bindings?.describe === 'function' ? bindings.describe(model) : { functions: {}, sources: {} };

  const requiredObjects = [
    'Organization', 'Person', 'Opportunity', 'Evidence',
    'Decision', 'OutreachThread', 'ExternalDispatch', 'SalesCollateralRequest',
  ];
  const missingObjects = requiredObjects.filter(n => !objNames.has(n));

  const outreachObj = (doc.objectTypes ?? []).find(o => o.apiName === 'OutreachThread');
  const cadenceEnum = outreachObj?.properties?.cadenceStage?.schema?.enum ?? [];
  const proposeAction = actionMap.get('ProposeOutreachFollowUp');
  const proposeConnectors = proposeAction?.parameters?.properties?.dispatchConnector?.enum ?? [];
  const proposeOps = proposeAction?.parameters?.properties?.dispatchOperation?.enum ?? [];

  const hitlActions = ['ApproveExternalDispatch', 'RejectExternalDispatch', 'ExecuteApprovedExternalDispatch'];
  const missingCriteria = hitlActions.filter(name => {
    const a = actionMap.get(name);
    return !a || !Array.isArray(a.submissionCriteria) || a.submissionCriteria.length === 0;
  });

  const embedDef = fnMap.get('embedTextLocal');
  const embedBound = Boolean(embedDef?.version && !embedDef.edits && described.functions?.embedTextLocal);

  const entitySourcesOk = ['CrmOrganizationSource', 'CrmPersonSource'].every(
    s => srcNames.has(s) && Boolean(described.sources?.[s]),
  );

  const machineryLogs = (doc.objectTypes ?? []).filter(o => o.machinery);

  const criticalHandlers = [
    'UpsertOutreachThread', 'CheckOutreachSilence', 'GetOutreachFollowUpContext',
    'ProposeOutreachFollowUp', 'MarkSalesCollateralDelivered', 'ResolveDecision',
    'NormalizePipelineRow',
  ];
  const missingHandlers = criticalHandlers.filter(h => !described.functions?.[h]);

  const allSixPerceptionSources = [
    'CrmOrganizationSource', 'CrmPersonSource', 'CommIntakeSource',
    'ScheduleEventSource', 'MeetingMinutesSource', 'SalesAssetSource',
  ];
  const retiredPerceptionActions = [
    'IngestCommunicationIntake', 'RecordCompanyScheduleEvent', 'MarkScheduleEventSynced',
  ];
  const fullPerceptionCutoverOk =
    allSixPerceptionSources.every(s => srcNames.has(s) && Boolean(described.sources?.[s])) &&
    retiredPerceptionActions.every(a => !actionMap.has(a) && !fnMap.has(a));

  const sensitiveTypeChecks = [
    ['Project', null],
    ['ProjectSummary', null],
    ['ExternalDispatch', 'payloadJson'],
    ['CommercialMilestone', 'amount'],
    ['CommercialMilestone', 'invoiceRef'],
    ['CommercialMilestone', 'paymentEvidenceRef'],
    ['Person', 'channelRef'],
    ['Opportunity', 'amount'],
  ];
  const internalRedactedSummaryChecks = [
    ['CommunicationIntake', 'topicSummary'],
    ['Evidence', 'notes'],
  ];
  const objMap = new Map((doc.objectTypes ?? []).map(o => [o.apiName, o]));
  const missingClassifications = [
    ...sensitiveTypeChecks
      .filter(([typeName, propName]) => {
        const obj = objMap.get(typeName);
        const cls = propName ? obj?.properties?.[propName]?.classification : obj?.classification;
        return !cls || !['CONFIDENTIAL', 'RESTRICTED'].includes(cls.sensitivity);
      })
      .map(([t, p]) => (p ? `${t}.${p}` : t)),
    ...internalRedactedSummaryChecks
      .filter(([typeName, propName]) => {
        const obj = objMap.get(typeName);
        const cls = obj?.properties?.[propName]?.classification;
        return !cls || cls.sensitivity !== 'INTERNAL' || (Array.isArray(cls.compartments) && cls.compartments.length > 0);
      })
      .map(([t, p]) => `${t}.${p}(expected INTERNAL)`),
  ];

  const seoGeoObjects = ['WebPage', 'BuyerIntentCluster', 'GeoCitationRun', 'DistributionAsset', 'GrowthHypothesis'];
  const missingSeoGeoObjects = seoGeoObjects.filter(n => !objNames.has(n));
  const seoGeoActions = [
    'RegisterWebPage', 'ProposeGrowthHypothesis', 'RecordGrowthPrMerged',
    'ConfirmWebPageDeployment', 'VerifySearchRecrawl', 'RecordGeoCitationRun',
    'ProposeExternalDistribution', 'VerifyExternalDistribution',
  ];
  const unguardedSeoGeoActions = seoGeoActions.filter(name => {
    const a = actionMap.get(name);
    return !a || !Array.isArray(a.submissionCriteria) || a.submissionCriteria.length === 0;
  });
  const seoGeoSources = ['WebPageSiteCrawlSource', 'WebPageGscSyncSource', 'GrowthFunnelAttributionSource', 'BuyerIntentClusterRefreshSource'];
  const seoGeoSourcesBound = seoGeoSources.every(s => srcNames.has(s) && Boolean(described.sources?.[s]));
  const seoGeoMachineryOk = ['GrowthHypothesisStageLog', 'DistributionAssetStatusLog'].every(
    n => Boolean(objMap.get(n)?.machinery),
  );

  return {
    policy: MDN_RELEASE_EVALUATION_POLICY,
    checks: [
      {
        name: 'core_object_types_present',
        passed: missingObjects.length === 0,
        detail: missingObjects.length ? `Missing: ${missingObjects.join(', ')}` : `All ${requiredObjects.length} core ObjectTypes verified`,
      },
      {
        name: 'outreach_d1_cadence_and_cross_channel_task_supported',
        passed: cadenceEnum.includes('d1_receipt_check') && proposeConnectors.includes('feishu_task') && proposeOps.includes('task_create'),
        detail: `cadenceStage=${cadenceEnum.join(',')}; connectors=${proposeConnectors.join(',')}`,
      },
      {
        name: 'external_dispatch_hitl_guards_enforced',
        passed: missingCriteria.length === 0,
        detail: missingCriteria.length ? `Missing submissionCriteria: ${missingCriteria.join(', ')}` : 'All 3 Tier-2 HITL actions guarded',
      },
      {
        name: 'semantic_embedding_function_bound',
        passed: embedBound,
        detail: embedBound ? `embedTextLocal@${embedDef.version} bound` : 'embedTextLocal missing or unbound',
      },
      {
        name: 'entity_resolution_datasources_bound',
        passed: entitySourcesOk,
        detail: entitySourcesOk ? 'CrmOrganizationSource & CrmPersonSource bound' : 'Missing CRM entity resolution sources',
      },
      {
        name: 'full_external_perception_pipelines_bound',
        passed: fullPerceptionCutoverOk,
        detail: fullPerceptionCutoverOk
          ? 'All 6 D1 DataSources bound & 3 legacy sync Actions retired'
          : 'Missing one of 6 D1 DataSources or legacy sync Action still present',
      },
      {
        name: 'machinery_process_logs_intact',
        passed: machineryLogs.length >= 19,
        detail: `${machineryLogs.length} Machinery ProcessLog ObjectTypes active`,
      },
      {
        name: 'provenance_and_accountability_interfaces_intact',
        passed: ifaceNames.has('ProvenanceTracked') && ifaceNames.has('Accountable'),
        detail: `interfaces=${[...ifaceNames].join(',')}`,
      },
      {
        name: 'critical_commercial_handlers_bound',
        passed: missingHandlers.length === 0,
        detail: missingHandlers.length ? `Unbound: ${missingHandlers.join(', ')}` : `All ${criticalHandlers.length} critical handlers bound`,
      },
      {
        name: 'sensitive_schema_classifications_present',
        passed: missingClassifications.length === 0,
        detail: missingClassifications.length
          ? `Unclassified sensitive targets: ${missingClassifications.join(', ')}`
          : `All ${sensitiveTypeChecks.length} CONFIDENTIAL targets + ${internalRedactedSummaryChecks.length} INTERNAL redacted summaries classified`,
      },
      {
        name: 'seo_geo_v080_domain_actions_and_guards_present',
        passed: missingSeoGeoObjects.length === 0 && unguardedSeoGeoActions.length === 0,
        detail: missingSeoGeoObjects.length || unguardedSeoGeoActions.length
          ? `MissingObjects=${missingSeoGeoObjects.join(',')} UnguardedActions=${unguardedSeoGeoActions.join(',')}`
          : 'All 5 SEO/GEO ObjectTypes & 8 guarded Intent-Driven Actions verified',
      },
      {
        name: 'seo_geo_v080_datasources_and_machinery_bound',
        passed: seoGeoSourcesBound && seoGeoMachineryOk,
        detail: `sourcesBound=${seoGeoSourcesBound}; machineryOk=${seoGeoMachineryOk}`,
      },
    ],
  };
}
