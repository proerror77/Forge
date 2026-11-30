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

const functionTypes = [
  ...foundationGuardFunctionTypes,
  ...peopleFunctionTypes,
  ...mattersFunctionTypes,
  ...commitmentsFunctionTypes,
  ...lifeOperationsFunctionTypes,
  ...hiddenBridgeFunctionTypes,
  ...actionEditFunctionTypes,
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
        action: 'CancelEvent',
        text: '取消活动仅影响通过 TaskPreparesEvent 绑定在该活动上的准备任务，不得误取消同次沟通中的独立承诺。',
      },
      {
        action: 'FulfillCommitment',
        text: '承诺是否履行必须依据承诺自身的完成条件与履约证据判断，不能仅因关联 Task 完成就自动标记 fulfilled。',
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

export const ontology = {
  id: 'PersonalLife',
  version: '1.2.0',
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
