// ===========================================================================
// PersonalOntology (PersonalLife v1.0.0) — Root Ontology Composition
// Grounded in Palantir Official Modeling Principles & MDN Foundry 0.10.0:
// - 3 Core Domain Modules: PeopleAndRelationships, MattersAndDecisions, CommitmentsAndActivities
// - 11 Core Semantic Objects: Person, ContactIdentity, Relationship, Preference,
//   Matter, Interaction, Decision, Evidence, Commitment, Task, Event
// - 1 Hidden Supporting Object: ExternalSyncRecord
// - 3 Stream DataSources for Pipeline Indexing (ContactIdentity, Interaction, Evidence)
// ===========================================================================

import {
  COMMITMENT_TERMINAL_STATUSES,
  EVENT_TERMINAL_STATUSES,
  EXTERNAL_SYNC_TERMINAL_STATUSES,
  TASK_TERMINAL_STATUSES,
  calendarProviderSchema,
  calendarSyncStateSchema,
  commitmentMachinery,
  commitmentsActionTypes,
  commitmentsFunctionTypes,
  commitmentsLinkTypes,
  commitmentsObjectTypes,
  eventKindSchema,
  eventMachinery,
  externalConnectorSchema,
  externalOperationSchema,
  externalSyncMachinery,
  taskMachinery,
} from './ontology/commitments-and-activities.mjs';
import {
  bool,
  choices,
  foundationGuardFunctionTypes,
  id,
  interfaceTypes,
  key,
  longText,
  nonNegInt,
  record,
  ref,
  revision,
  sharedProperties,
  shortText,
  sourceSystemSchema,
  structTypes,
  text,
  timestamp,
  typeGroups,
  valueTypes,
} from './ontology/foundation.mjs';
import {
  SUBSCRIPTION_TERMINAL_STATUSES,
  lifeOperationsActionTypes,
  lifeOperationsFunctionTypes,
  lifeOperationsLinkTypes,
  lifeOperationsObjectTypes,
  subscriptionMachinery,
} from './ontology/life-operations.mjs';
import {
  mattersActionTypes,
  mattersDataSources,
  mattersFunctionTypes,
  mattersLinkTypes,
  mattersObjectTypes,
} from './ontology/matters-and-decisions.mjs';
import {
  peopleActionTypes,
  peopleDataSources,
  peopleFunctionTypes,
  peopleLinkTypes,
  peopleObjectTypes,
} from './ontology/people-and-relationships.mjs';

export {
  COMMITMENT_TERMINAL_STATUSES,
  EVENT_TERMINAL_STATUSES,
  EXTERNAL_SYNC_TERMINAL_STATUSES,
  SUBSCRIPTION_TERMINAL_STATUSES,
  TASK_TERMINAL_STATUSES,
  commitmentMachinery,
  eventMachinery,
  externalSyncMachinery,
  subscriptionMachinery,
  taskMachinery,
};

const objectTypes = [
  ...peopleObjectTypes,
  ...mattersObjectTypes,
  ...commitmentsObjectTypes,
  ...lifeOperationsObjectTypes,
];

const linkTypes = [
  ...peopleLinkTypes,
  ...mattersLinkTypes,
  ...commitmentsLinkTypes,
  ...lifeOperationsLinkTypes,
];

const dataSources = [
  ...peopleDataSources,
  ...mattersDataSources,
];

// Hidden compatibility bridge Actions/Functions ONLY for untouched background daemon
// (~/.mdn-company/runtime/sync/sync-schedules.mjs); maps 100% onto Event & ExternalSyncRecord
// with zero duplicate Object Types, and excluded from AgentProfiles.
const hiddenBridgeFunctionTypes = [
  {
    apiName: 'ListPersonalSchedules',
    description: '内部兼容查询：读取 Event 列表供外部日程桥接对账',
    renderHints: { visibility: 'hidden' },
    parameters: record({ includeCancelled: bool }, ['includeCancelled']),
    returns: record({
      count: nonNegInt,
      items: { type: 'array', items: { type: 'object' } },
    }),
    dependencies: { objectTypes: ['Event'] },
  },
];

const hiddenBridgeActionTypes = [
  {
    apiName: 'RecordPersonalSchedule',
    description: '内部兼容动作：将外部桥接传入的私人日程写入权威 Event 对象',
    renderHints: { visibility: 'hidden' },
    parameters: record(
      {
        dedupeKey: key,
        name: shortText,
        eventKind: eventKindSchema,
        startAt: timestamp,
        endAt: timestamp,
        location: shortText,
        notes: longText,
        sourceChannel: sourceSystemSchema,
        status: choices('proposed', 'confirmed', 'cancelled', 'tentative', 'synced'),
        externalCalendarProvider: calendarProviderSchema,
        externalCalendarEventId: id,
        calendarSyncState: calendarSyncStateSchema,
      },
      [
        'endAt',
        'location',
        'notes',
        'sourceChannel',
        'status',
        'externalCalendarProvider',
        'externalCalendarEventId',
        'calendarSyncState',
      ],
    ),
    objectParameters: {},
    submissionCriteria: [],
    function: 'RecordPersonalScheduleBridgeImpl',
  },
  {
    apiName: 'MarkPersonalScheduleSynced',
    description: '内部兼容动作：更新权威 Event 对象的外部日历同步状态',
    renderHints: { visibility: 'hidden' },
    parameters: record(
      {
        scheduleEvent: ref('Event'),
        expectedRevision: revision,
        externalCalendarProvider: calendarProviderSchema,
        externalCalendarEventId: id,
        calendarSyncState: calendarSyncStateSchema,
      },
      ['externalCalendarProvider', 'externalCalendarEventId'],
    ),
    objectParameters: { scheduleEvent: 'Event' },
    submissionCriteria: [],
    function: 'MarkPersonalScheduleSyncedBridgeImpl',
  },
  {
    apiName: 'UpdatePersonalScheduleStatus',
    description: '内部兼容动作：更新权威 Event 对象的生命周期状态',
    renderHints: { visibility: 'hidden' },
    parameters: record(
      {
        scheduleEvent: ref('Event'),
        expectedRevision: revision,
        status: choices('confirmed', 'completed', 'cancelled'),
        notes: longText,
      },
      ['notes'],
    ),
    objectParameters: { scheduleEvent: 'Event' },
    submissionCriteria: [],
    function: 'UpdatePersonalScheduleStatusBridgeImpl',
  },
  {
    apiName: 'RequestPersonalSelfAction',
    description: '内部兼容动作：写入 ExternalSyncRecord 并触发 PersonalConnectorEffect',
    renderHints: { visibility: 'hidden' },
    parameters: record(
      {
        dedupeKey: key,
        name: shortText,
        connector: externalConnectorSchema,
        operation: externalOperationSchema,
        targetSummary: text,
        payloadJson: longText,
        scheduleEvent: ref('Event'),
        personalTask: ref('Task'),
      },
      ['scheduleEvent', 'personalTask'],
    ),
    objectParameters: {},
    submissionCriteria: [],
    function: 'RequestPersonalSelfActionBridgeImpl',
  },
];

// Wire bridge status transitions cleanly into Machinery so bridge cancellations/syncs obey process logs
eventMachinery.transitions.push(
  { from: null, to: 'proposed', action: 'RecordPersonalSchedule' },
  { from: null, to: 'confirmed', action: 'RecordPersonalSchedule' },
  { from: null, to: 'cancelled', action: 'RecordPersonalSchedule' },
  { from: 'proposed', to: 'confirmed', action: 'UpdatePersonalScheduleStatus', execution: { subject: 'scheduleEvent' } },
  { from: 'proposed', to: 'completed', action: 'UpdatePersonalScheduleStatus', execution: { subject: 'scheduleEvent' } },
  { from: 'proposed', to: 'cancelled', action: 'UpdatePersonalScheduleStatus', execution: { subject: 'scheduleEvent' } },
  { from: 'confirmed', to: 'completed', action: 'UpdatePersonalScheduleStatus', execution: { subject: 'scheduleEvent' } },
  { from: 'confirmed', to: 'cancelled', action: 'UpdatePersonalScheduleStatus', execution: { subject: 'scheduleEvent' } },
);
externalSyncMachinery.transitions.push(
  { from: null, to: 'queued', action: 'RequestPersonalSelfAction' },
  { from: null, to: 'queued', action: 'ReportRetractedEvidenceImpact' },
);
taskMachinery.transitions.push(
  { from: 'todo', to: 'dropped', action: 'UpdatePersonalScheduleStatus' },
  { from: 'in_progress', to: 'dropped', action: 'UpdatePersonalScheduleStatus' },
);

const coreActionTypes = [
  ...peopleActionTypes,
  ...mattersActionTypes,
  ...commitmentsActionTypes,
  ...lifeOperationsActionTypes,
];

const actionTypes = [
  ...coreActionTypes,
  ...hiddenBridgeActionTypes,
];

// Auto-register matching edit Function definitions for all function-backed Actions
const actionEditFunctionTypes = actionTypes
  .filter(a => Boolean(a.function))
  .map(a => ({
    apiName: a.function,
    description: `${a.apiName} 受控变更执行函数`,
    parameters: a.parameters,
    returns: record({ type: shortText, id }),
    edits: true,
    ...(a.renderHints ? { renderHints: a.renderHints } : {}),
  }));

const platformFunctionTypes = [
  {
    apiName: 'embedTextExternal',
    description:
      '外部 OpenAI 兼容向量嵌入函数（text-embedding-v4，1024 维，当前由阿里云百炼北京提供）。只用于未受保护的文本；机密或带隔离区的字段不会发往外部（受保护私有文本改由本地零外发函数 embedTextLocal 处理）。更换模型或维度需要发布新的函数版本并重建语义索引。',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
      additionalProperties: false,
    },
    returns: {
      type: 'array',
      items: { type: 'number' },
      minItems: 1024,
      maxItems: 1024,
    },
    version: '1.0.0',
  },
  {
    apiName: 'embedTextLocal',
    description:
      '本地零外发确定性双语（中英）语义特征哈希嵌入函数（256 维单位向量）。纯进程内计算、不访问网络或外部模型，供 PERSONAL_PRIVATE / PERSONAL_PII 受保护对象（Task、Event、Interaction、Evidence）建立本地语义检索索引。',
    typeClasses: [
      { kind: 'embedding', name: 'local' },
      { kind: 'egress', name: 'none' },
    ],
    renderHints: {
      localEmbedding: true,
      egress: 'none',
    },
    parameters: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
      additionalProperties: false,
    },
    returns: {
      type: 'array',
      items: { type: 'number' },
      minItems: 256,
      maxItems: 256,
    },
    version: '1.0.0',
  },
  {
    apiName: 'ParsePersonalPipelineRow',
    description:
      '个人数据管线行解析函数（Wasm 沙箱组件）：把同步脚本写入 CSV 的 row_json 列还原为含嵌套结构（sourceRef、occurredWindow）和数组的完整行，并校验与 id 列一致；解析失败的行进入隔离区。由函数宿主在 WebAssembly 沙箱中运行，不能访问文件、网络或环境变量；超过 1 MiB 的行进入隔离区。',
    parameters: {
      type: 'object',
      additionalProperties: true,
    },
    returns: {
      type: 'object',
      additionalProperties: true,
    },
    version: '1.0.0',
    implementation: {
      kind: 'component',
      sha256: '5f05aed8ec63bddf0a94736e7d8d7f3526ca31cf247f121530b029c6690fed79',
      limits: {
        fuel: 500000000,
        memoryMb: 64,
        deadlineMs: 5000,
        inputBytes: 1048576,
        outputBytes: 1048576,
      },
    },
  },
];

const functionTypes = [
  ...foundationGuardFunctionTypes,
  ...peopleFunctionTypes,
  ...mattersFunctionTypes,
  ...commitmentsFunctionTypes,
  ...lifeOperationsFunctionTypes,
  ...hiddenBridgeFunctionTypes,
  ...actionEditFunctionTypes,
  ...platformFunctionTypes,
];

// Agent Profiles expose clean semantic domain objects, interfaces, links, functions & safe governed actions
// (ExternalSyncRecord, approval/execution actions, and hidden compatibility bridges are omitted by design)
const semanticObjectNames = objectTypes
  .filter(o => o.apiName !== 'ExternalSyncRecord')
  .map(o => o.apiName);

const semanticLinkNames = linkTypes
  .filter(l => l.from.type !== 'ExternalSyncRecord' && l.to.type !== 'ExternalSyncRecord')
  .map(l => l.apiName);

const AGENT_EXCLUDED_ACTIONS = new Set([
  'ApproveExternalSync',
  'RejectExternalSync',
  'ExecuteApprovedExternalSync',
  'RecordExternalSyncReceipt',
  'ReportRetractedEvidenceImpact',
]);

export const agentProfiles = [
  {
    apiName: 'PersonalWorldAgent',
    terms: [
      '人物', '关系', '朋友', '合作方', '偏好', '事项', '推进', '项目',
      '沟通', 'AI对话', '决定', '证据', '承诺', '待办', '任务', '活动', '行程', '改期', '取消', '同步', '审批',
      '订阅', '账单', '扣费', '续费', '追剧', '剧集',
    ],
    objects: semanticObjectNames,
    interfaces: ['OpenWorkItem', 'EvidencedRecord'],
    links: semanticLinkNames,
    actions: [
      ...coreActionTypes
        .filter(a => !AGENT_EXCLUDED_ACTIONS.has(a.apiName))
        .map(a => a.apiName),
      'SubmitScenarioReview',
      'SubmitScenarioReviewForMerge',
    ],
    functions: [
      'GetPersonContext',
      'ListPeopleAndRelationships',
      'GetActiveMattersPortfolio',
      'InspectEvidenceImpact',
      'CheckScheduleConflicts',
      'MatchActiveEventsAndCommitments',
      'AnalyzeEventContextAndImpact',
      'ListOpenCommitmentsLedger',
      'ListEvents',
      'ListTasks',
      'ListSubscriptions',
      'ListMediaWatchItems',
      'GetPersonalDailyBriefing',
      'AnalyzeStaleBacklog',
    ],
    instructions: [
      {
        function: 'MatchActiveEventsAndCommitments',
        text: '在处理任何行程改期、取消或承诺履行前，必须先调用 MatchActiveEventsAndCommitments 检索现有活跃对象，禁止盲目重复新建。',
      },
      {
        function: 'CheckScheduleConflicts',
        text: '日程冲突检测仅依据 Event.window 实际时间窗口，不得将 Task.dueAt 截止期限当作占用时段。',
      },
      {
        action: 'ScheduleEvent',
        text: '创建或回放活动时必须传入稳定 sourceMessageId 与原始消息时间 sourceOccurredAt，并严格基于原消息时间解析「明天/下周」等相对日期；同一消息回放更新同一 Event，绝不复活已 completed/cancelled 行程。',
      },
      {
        action: 'VerifyFlightArrival',
        text: '航班类活动不得仅凭计划到达时间自动结案，必须通过 VerifyFlightArrival 匹配实际承运班次与权威抵达证据（ATA）后才转为 completed。',
      },
      {
        action: 'CorrectEventFlight',
        text: '发现改签或错误结案航班（包括已 completed 的 Event）时，必须通过 CorrectEventFlight 在同一 Event ID 上原地纠正改绑并保留原始证据与飞书回写，严禁用新建行程绕过。',
      },
      {
        action: 'CancelEvent',
        text: '取消活动仅影响通过 TaskPreparesEvent 绑定在该活动上的准备任务，不得误取消同次沟通中的独立承诺。',
      },
      {
        action: 'FulfillCommitment',
        text: '承诺履行支持 evidence_backed（关联已有 Evidence）和 user_self_report（本人线下完成自述确认，省略 evidenceRefs 时自动生成 self_attestation 证据）；严禁借 CancelCommitment(waived) 替代正常履约，也严禁仅因关联 Task 勾选就自动标记 fulfilled。',
      },
      {
        action: 'ArchiveMatter',
        text: '归档或关闭个人事项应优先使用轻量的 ArchiveMatter / CompleteMatter，无需重复调用 UpsertMatter 重填创建字段。',
      },
      {
        action: 'StageExternalSync',
        text: '任何涉他外部动作（发送消息、发送邮件、外部日历邀请、云盘共享）只能调用 StageExternalSync 提交待审批单，严禁尝试绕过审批直接外发。',
      },
      {
        action: 'MergePerson',
        text: '仅在具备明确跨平台身份依据或用户口头/书面确认时才可调用 MergePerson，禁止仅凭姓名相似自动合并。',
      },
    ],
  },
];

export const scenarioMergeAction = {
  apiName: 'MergeScenarioProposal',
  description: '将已审阅批准的个人 Scenario 提案原子合并至个人本体实时状态',
  typeClasses: [
    { kind: 'domain', name: 'personal' },
    { kind: 'action-kind', name: 'scenario-merge' },
  ],
  renderHints: { prominent: true, category: 'personal', confirmRequired: true },
  parameters: record({
    scenarioId: { type: 'string', format: 'uuid' },
    expectedRevision: revision,
  }),
  objectParameters: {},
  submissionCriteria: [],
  rules: [
    {
      op: 'applyScenario',
      scenario: { parameter: 'scenarioId' },
      expectedRevision: { parameter: 'expectedRevision' },
      objectTypes: objectTypes.map(o => o.apiName),
      linkTypes: linkTypes.map(l => l.apiName),
    },
  ],
  result: { type: 'OntologyScenario', id: { parameter: 'scenarioId' } },
};

export const matterMachinery = {
  states: [
    { name: 'active', dwellSeconds: 2592000 },
    { name: 'waiting', dwellSeconds: 1209600 },
    { name: 'paused', dwellSeconds: 2592000 },
    { name: 'completed', terminal: true },
    { name: 'archived', terminal: true },
  ],
  transitions: [
    { from: null, to: 'active', action: 'UpsertMatter' },
    { from: null, to: 'waiting', action: 'UpsertMatter' },
    { from: null, to: 'paused', action: 'UpsertMatter' },
    { from: null, to: 'completed', action: 'UpsertMatter' },
    { from: 'active', to: 'waiting', action: 'UpsertMatter' },
    { from: 'active', to: 'paused', action: 'UpsertMatter' },
    { from: 'active', to: 'completed', action: 'CompleteMatter', execution: { subject: 'matter' } },
    { from: 'active', to: 'archived', action: 'ArchiveMatter', execution: { subject: 'matter' } },
    { from: 'waiting', to: 'active', action: 'UpsertMatter' },
    { from: 'waiting', to: 'paused', action: 'UpsertMatter' },
    { from: 'waiting', to: 'completed', action: 'CompleteMatter', execution: { subject: 'matter' } },
    { from: 'waiting', to: 'archived', action: 'ArchiveMatter', execution: { subject: 'matter' } },
    { from: 'paused', to: 'active', action: 'UpsertMatter' },
    { from: 'paused', to: 'waiting', action: 'UpsertMatter' },
    { from: 'paused', to: 'completed', action: 'CompleteMatter', execution: { subject: 'matter' } },
    { from: 'paused', to: 'archived', action: 'ArchiveMatter', execution: { subject: 'matter' } },
  ],
  metrics: {
    node: { label: '个人事项数', aggregation: { op: 'count' }, decimals: 0, unit: '项', colors: [{ min: 0, color: 'green' }, { min: 15, color: 'amber' }, { min: 35, color: 'red' }] },
    edge: { label: '事项流转次数', aggregation: { op: 'count' }, decimals: 0, unit: '次', colors: [{ min: 0, color: 'green' }, { min: 10, color: 'amber' }, { min: 30, color: 'red' }] },
  },
};

export const decisionMachinery = {
  states: [
    { name: 'adopted', dwellSeconds: 7776000 },
    { name: 'superseded', terminal: true },
    { name: 'revoked', terminal: true },
  ],
  transitions: [
    { from: null, to: 'adopted', action: 'RecordDecision' },
    { from: 'adopted', to: 'superseded', action: 'RecordDecision' },
    { from: 'adopted', to: 'revoked', action: 'RevokeDecision', execution: { subject: 'decision' } },
  ],
  metrics: {
    node: { label: '个人决定数', aggregation: { op: 'count' }, decimals: 0, unit: '项', colors: [{ min: 0, color: 'green' }, { min: 30, color: 'amber' }, { min: 80, color: 'red' }] },
    edge: { label: '决定流转次数', aggregation: { op: 'count' }, decimals: 0, unit: '次', colors: [{ min: 0, color: 'green' }, { min: 15, color: 'amber' }, { min: 40, color: 'red' }] },
  },
};

export const relationshipMachinery = {
  states: [
    { name: 'candidate', dwellSeconds: 604800 },
    { name: 'active', dwellSeconds: 7776000 },
    { name: 'historical', terminal: true },
    { name: 'rejected', terminal: true },
  ],
  transitions: [
    { from: null, to: 'candidate', action: 'EstablishRelationship' },
    { from: null, to: 'active', action: 'EstablishRelationship' },
    { from: 'candidate', to: 'active', action: 'ReviewCandidateRelationship', execution: { subject: 'relationship' } },
    { from: 'candidate', to: 'historical', action: 'ReviewCandidateRelationship', execution: { subject: 'relationship' } },
    { from: 'candidate', to: 'rejected', action: 'ReviewCandidateRelationship', execution: { subject: 'relationship' } },
    { from: 'active', to: 'historical', action: 'ReviewCandidateRelationship', execution: { subject: 'relationship' } },
    { from: 'active', to: 'historical', action: 'EstablishRelationship' },
  ],
  metrics: {
    node: { label: '关系数', aggregation: { op: 'count' }, decimals: 0, unit: '条', colors: [{ min: 0, color: 'green' }, { min: 40, color: 'amber' }, { min: 100, color: 'red' }] },
    edge: { label: '关系流转次数', aggregation: { op: 'count' }, decimals: 0, unit: '次', colors: [{ min: 0, color: 'green' }, { min: 20, color: 'amber' }, { min: 60, color: 'red' }] },
  },
};

export const preferenceMachinery = {
  states: [
    { name: 'candidate', dwellSeconds: 604800 },
    { name: 'active', dwellSeconds: 7776000 },
    { name: 'superseded', terminal: true },
    { name: 'rejected', terminal: true },
  ],
  transitions: [
    { from: null, to: 'candidate', action: 'ProposeInferredPreference' },
    { from: null, to: 'active', action: 'StatePreference' },
    { from: 'candidate', to: 'active', action: 'ReviewCandidatePreference', execution: { subject: 'preference' } },
    { from: 'candidate', to: 'superseded', action: 'ReviewCandidatePreference', execution: { subject: 'preference' } },
    { from: 'candidate', to: 'rejected', action: 'ReviewCandidatePreference', execution: { subject: 'preference' } },
    { from: 'active', to: 'superseded', action: 'StatePreference' },
    { from: 'active', to: 'superseded', action: 'ReviewCandidatePreference', execution: { subject: 'preference' } },
  ],
  metrics: {
    node: { label: '偏好数', aggregation: { op: 'count' }, decimals: 0, unit: '条', colors: [{ min: 0, color: 'green' }, { min: 40, color: 'amber' }, { min: 100, color: 'red' }] },
    edge: { label: '偏好流转次数', aggregation: { op: 'count' }, decimals: 0, unit: '次', colors: [{ min: 0, color: 'green' }, { min: 20, color: 'amber' }, { min: 60, color: 'red' }] },
  },
};

export const contactIdentityMachinery = {
  states: [
    { name: 'unresolved', dwellSeconds: 604800 },
    { name: 'ambiguous', dwellSeconds: 259200 },
    { name: 'verified', dwellSeconds: 7776000 },
  ],
  transitions: [
    { from: null, to: 'unresolved' },
    { from: null, to: 'verified', action: 'ResolvePersonIdentity' },
    { from: null, to: 'ambiguous' },
    { from: 'unresolved', to: 'verified', action: 'ResolvePersonIdentity' },
    { from: 'unresolved', to: 'ambiguous', action: 'UnlinkContactIdentity', execution: { subject: 'identity' } },
    { from: 'ambiguous', to: 'verified', action: 'ResolvePersonIdentity' },
    { from: 'verified', to: 'unresolved', action: 'UnlinkContactIdentity', execution: { subject: 'identity' } },
    { from: 'verified', to: 'ambiguous', action: 'UnlinkContactIdentity', execution: { subject: 'identity' } },
  ],
  metrics: {
    node: { label: '跨平台身份数', aggregation: { op: 'count' }, decimals: 0, unit: '个', colors: [{ min: 0, color: 'green' }, { min: 30, color: 'amber' }, { min: 80, color: 'red' }] },
    edge: { label: '身份消歧次数', aggregation: { op: 'count' }, decimals: 0, unit: '次', colors: [{ min: 0, color: 'green' }, { min: 15, color: 'amber' }, { min: 40, color: 'red' }] },
  },
};

export const evidenceMachinery = {
  states: [
    { name: 'active', dwellSeconds: 7776000 },
    { name: 'retracted', terminal: true },
    { name: 'superseded', terminal: true },
  ],
  transitions: [
    { from: null, to: 'active' },
    { from: null, to: 'active', action: 'FulfillCommitment' },
    { from: null, to: 'active', action: 'VerifyFlightArrival' },
    { from: null, to: 'active', action: 'CorrectEventFlight' },
    { from: 'active', to: 'retracted', action: 'RetractEvidence', execution: { subject: 'evidence' } },
    { from: 'active', to: 'superseded', action: 'RetractEvidence', execution: { subject: 'evidence' } },
  ],
  metrics: {
    node: { label: '证据条目数', aggregation: { op: 'count' }, decimals: 0, unit: '条', colors: [{ min: 0, color: 'green' }, { min: 200, color: 'amber' }, { min: 600, color: 'red' }] },
    edge: { label: '证据状态流转', aggregation: { op: 'count' }, decimals: 0, unit: '次', colors: [{ min: 0, color: 'green' }, { min: 50, color: 'amber' }, { min: 200, color: 'red' }] },
  },
};

export const mediaWatchMachinery = {
  states: [
    { name: 'tracking', dwellSeconds: 2592000 },
    { name: 'paused', dwellSeconds: 2592000 },
    { name: 'completed', terminal: true },
    { name: 'dropped', terminal: true },
  ],
  transitions: [
    { from: null, to: 'tracking', action: 'UpsertMediaWatchItem' },
    { from: null, to: 'paused', action: 'UpsertMediaWatchItem' },
    { from: null, to: 'completed', action: 'UpsertMediaWatchItem' },
    { from: null, to: 'dropped', action: 'UpsertMediaWatchItem' },
    { from: 'tracking', to: 'tracking', action: 'UpsertMediaWatchItem' },
    { from: 'tracking', to: 'paused', action: 'UpsertMediaWatchItem' },
    { from: 'tracking', to: 'completed', action: 'UpsertMediaWatchItem' },
    { from: 'tracking', to: 'dropped', action: 'UpsertMediaWatchItem' },
    { from: 'paused', to: 'paused', action: 'UpsertMediaWatchItem' },
    { from: 'paused', to: 'tracking', action: 'UpsertMediaWatchItem' },
    { from: 'paused', to: 'completed', action: 'UpsertMediaWatchItem' },
    { from: 'paused', to: 'dropped', action: 'UpsertMediaWatchItem' },
    { from: 'tracking', to: 'tracking', action: 'UpdateMediaWatchStatus', execution: { subject: 'mediaItem' } },
    { from: 'tracking', to: 'paused', action: 'UpdateMediaWatchStatus', execution: { subject: 'mediaItem' } },
    { from: 'tracking', to: 'completed', action: 'UpdateMediaWatchStatus', execution: { subject: 'mediaItem' } },
    { from: 'tracking', to: 'dropped', action: 'UpdateMediaWatchStatus', execution: { subject: 'mediaItem' } },
    { from: 'paused', to: 'paused', action: 'UpdateMediaWatchStatus', execution: { subject: 'mediaItem' } },
    { from: 'paused', to: 'tracking', action: 'UpdateMediaWatchStatus', execution: { subject: 'mediaItem' } },
    { from: 'paused', to: 'completed', action: 'UpdateMediaWatchStatus', execution: { subject: 'mediaItem' } },
    { from: 'paused', to: 'dropped', action: 'UpdateMediaWatchStatus', execution: { subject: 'mediaItem' } },
  ],
  metrics: {
    node: { label: '追剧条目数', aggregation: { op: 'count' }, decimals: 0, unit: '部', colors: [{ min: 0, color: 'green' }, { min: 20, color: 'amber' }, { min: 50, color: 'red' }] },
    edge: { label: '追剧状态流转', aggregation: { op: 'count' }, decimals: 0, unit: '次', colors: [{ min: 0, color: 'green' }, { min: 15, color: 'amber' }, { min: 40, color: 'red' }] },
  },
};

export const personRecordMachinery = {
  states: [
    { name: 'active', dwellSeconds: 7776000 },
    { name: 'merged', terminal: true },
  ],
  transitions: [
    { from: null, to: 'active', action: 'ResolvePersonIdentity' },
    { from: 'active', to: 'merged', action: 'MergePerson', execution: { subject: 'sourcePerson' } },
  ],
  metrics: {
    node: { label: '自然人数', aggregation: { op: 'count' }, decimals: 0, unit: '人', colors: [{ min: 0, color: 'green' }, { min: 50, color: 'amber' }, { min: 150, color: 'red' }] },
    edge: { label: '人物归并次数', aggregation: { op: 'count' }, decimals: 0, unit: '次', colors: [{ min: 0, color: 'green' }, { min: 10, color: 'amber' }, { min: 30, color: 'red' }] },
  },
};

export const ontology = {
  id: 'PersonalLife',
  version: '1.8.3',
  classification: { sensitivity: 'INTERNAL', compartments: [] },
  valueTypes,
  structTypes,
  sharedProperties,
  typeGroups,
  agentProfiles,
  objectTypes,
  interfaceTypes,
  linkTypes,
  dataSources,
  actionTypes,
  functionTypes,
};
