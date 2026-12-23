// ===========================================================================
// Module 3: Commitments & Activities (+ Hidden OperationalSupport)
// Core Objects: Commitment, Task, Event
// Hidden Supporting Object: ExternalSyncRecord
// ===========================================================================

import {
  CLS_PERSONAL_PRIVATE,
  accessScopeSchema,
  basisKindSchema,
  bool,
  choices,
  eventVenueInputSchema,
  id,
  key,
  longText,
  nonNegInt,
  prop,
  record,
  ref,
  revision,
  sharedProp,
  shortText,
  sourceSystemSchema,
  statusGuard,
  text,
  timeWindowInputSchema,
  timestamp,
} from './foundation.mjs';

export const commitmentDirectionSchema = choices('by_self', 'to_self', 'third_party');
export const commitmentStatusSchema = choices(
  'proposed',
  'active',
  'fulfilled',
  'waived',
  'cancelled',
);
export const COMMITMENT_TERMINAL_STATUSES = new Set(['fulfilled', 'waived', 'cancelled']);
export const commitmentAttestationModeSchema = choices('evidence_backed', 'user_self_report');

export const taskStatusSchema = choices('todo', 'in_progress', 'done', 'dropped');
export const taskPrioritySchema = choices('high', 'normal', 'low');
export const TASK_TERMINAL_STATUSES = new Set(['done', 'dropped']);

export const eventKindSchema = choices(
  'personal_appointment',
  'personal_booking',
  'personal_activity',
  'personal_travel',
  'family_event',
  'work_block',
  'external_meeting',
);
export const eventStatusSchema = choices('proposed', 'confirmed', 'completed', 'cancelled');
export const EVENT_TERMINAL_STATUSES = new Set(['completed', 'cancelled']);

export const eventTimeStatusSchema = choices('tentative', 'confirmed');
export const eventLocationStatusSchema = choices('tbd', 'confirmed', 'online');
export const arrivalVerificationStateSchema = choices(
  'not_applicable',
  'pending_verification',
  'verified_arrived',
  'flight_disrupted',
  'rebound_pending_verification',
);
export const flightProviderStatusSchema = choices(
  'scheduled',
  'airborne',
  'arrived',
  'delayed',
  'cancelled',
  'diverted',
  'returned',
  'unknown',
);
export const calendarSyncStateSchema = choices(
  'pending',
  'synced',
  'skipped',
  'failed',
  'cancelled',
);
export const calendarProviderSchema = choices('feishu_primary', 'google_primary');

export const externalConnectorSchema = choices(
  'feishu_calendar',
  'feishu_im',
  'feishu_mail',
  'feishu_task',
  'feishu_docs',
  'feishu_drive',
  'gws_calendar',
  'gws_gmail',
  'gws_drive',
);

export const externalOperationSchema = choices(
  'calendar_create',
  'calendar_update',
  'calendar_delete',
  'calendar_invite',
  'task_create',
  'task_complete',
  'task_reopen',
  'mail_draft',
  'mail_send',
  'self_notify',
  'im_send',
  'doc_create',
  'drive_create_folder',
  'drive_share',
);

export const governanceTierSchema = choices('tier1_auto', 'tier2_hitl');
export const externalSyncStatusSchema = choices(
  'draft',
  'pending_approval',
  'approved',
  'queued',
  'dispatched',
  'failed',
  'rejected',
  'cancelled',
);
export const EXTERNAL_SYNC_TERMINAL_STATUSES = new Set([
  'dispatched',
  'failed',
  'rejected',
  'cancelled',
]);

export const commitmentsObjectTypes = [
  {
    apiName: 'Commitment',
    displayName: '双向承诺（Commitment）',
    description: '明确的承诺契约（本人向他人作出，或他人向本人作出）；具有独立于 Task 的成立条件与履约判定，任务勾选完成不自动等同于承诺已履行',
    primaryKey: 'id',
    titleProperty: 'title',
    bitemporal: true,
    groups: ['CommitmentsAndActivities'],
    properties: {
      id: sharedProp('id', true),
      title: sharedProp('title', true),
      dedupeKey: sharedProp('dedupeKey', true),
      direction: prop('承诺方向（by_self 我答应对方 / to_self 对方答应我 / third_party 第三方间）', commitmentDirectionSchema, true),
      deliverable: prop('承诺交付的结果或事项内容', longText, true),
      fulfillmentCriteria: prop('判定该承诺已履行的具体条件', text, true),
      status: prop('承诺生命周期状态', commitmentStatusSchema, true),
      isOpen: prop('当前是否仍待履约', bool, true),
      basisKind: prop('成立依据类型', basisKindSchema, true),
      dueAt: prop('承诺期限（逾期后仍可继续履行，不锁死状态机）', timestamp, false, {
        valueType: { name: 'IsoTimestamp', version: '1.0.0' },
      }),
      confirmedAt: prop('承诺成立确认时间', timestamp, false, {
        valueType: { name: 'IsoTimestamp', version: '1.0.0' },
      }),
      fulfilledAt: prop('实际履约完成时间', timestamp, false, {
        valueType: { name: 'IsoTimestamp', version: '1.0.0' },
      }),
      fulfillmentSummary: prop('履约结果或解除原因记录', longText, false),
      accessScope: sharedProp('accessScope', true),
      recordedAt: sharedProp('recordedAt', true),
      updatedAt: sharedProp('updatedAt', true),
      supportingTaskCount: prop('支撑该承诺的执行任务数', nonNegInt, false, {
        derived: { op: 'linked', path: [{ link: 'supportingTasks' }], aggregate: 'count' },
      }),
    },
    interfaces: {
      OpenWorkItem: {
        properties: {
          id: 'id',
          title: 'title',
          isOpen: 'isOpen',
          dueAt: 'dueAt',
          accessScope: 'accessScope',
          updatedAt: 'updatedAt',
        },
        links: {},
        actions: {},
      },
      EvidencedRecord: {
        properties: {
          id: 'id',
          title: 'title',
          basisKind: 'basisKind',
          accessScope: 'accessScope',
          updatedAt: 'updatedAt',
        },
        links: { supportedBy: 'evidence' },
        actions: {},
      },
    },
  },
  {
    apiName: 'Task',
    displayName: '执行任务（Task）',
    description: '具体可执行的工作事项；dueAt 仅表示完成期限而非日程占用，若需占用具体工作时段应通过 EventAllocatesTaskTime 关联工作时段 Event',
    primaryKey: 'id',
    titleProperty: 'title',
    groups: ['CommitmentsAndActivities'],
    properties: {
      id: sharedProp('id', true),
      title: sharedProp('title', true),
      dedupeKey: sharedProp('dedupeKey', true),
      description: prop('任务具体说明', longText, false, {
        classification: CLS_PERSONAL_PRIVATE,
      }),
      status: prop('任务状态', taskStatusSchema, true),
      isOpen: prop('当前是否未完结', bool, true),
      priority: prop('优先级', taskPrioritySchema, true),
      dueAt: prop('任务截止期限（非日程占用块）', timestamp, false, {
        valueType: { name: 'IsoTimestamp', version: '1.0.0' },
      }),
      completedAt: prop('完成时间', timestamp, false, {
        valueType: { name: 'IsoTimestamp', version: '1.0.0' },
      }),
      externalTaskId: prop('已同步的飞书任务 GUID', id, false, {
        valueType: { name: 'ExternalResourceId', version: '1.0.0' },
      }),
      sourceChannel: prop('任务来源渠道', sourceSystemSchema, false),
      accessScope: sharedProp('accessScope', true),
      recordedAt: sharedProp('recordedAt', true),
      updatedAt: sharedProp('updatedAt', true),
      scheduledBlockCount: prop('已排入日程的工作时段数量', nonNegInt, false, {
        derived: { op: 'linked', path: [{ link: 'scheduledBlocks' }], aggregate: 'count' },
      }),
    },
    interfaces: {
      OpenWorkItem: {
        properties: {
          id: 'id',
          title: 'title',
          isOpen: 'isOpen',
          dueAt: 'dueAt',
          accessScope: 'accessScope',
          updatedAt: 'updatedAt',
        },
        links: {},
        actions: {},
      },
      EvidencedRecord: {
        properties: { id: 'id', title: 'title', accessScope: 'accessScope', updatedAt: 'updatedAt' },
        links: { supportedBy: 'evidence' },
        actions: {},
      },
    },
  },
  {
    apiName: 'Event',
    displayName: '活动安排（Event）',
    description: '占用具体时间窗口（TimeWindow）的约会、聚餐、训练、出行或工作时段；分别追踪时间确认状态（timeStatus）与地点确认状态（locationStatus），启用双时态追踪改期历史，并实现 EvidencedRecord 证据溯源',
    primaryKey: 'id',
    titleProperty: 'title',
    bitemporal: true,
    groups: ['CommitmentsAndActivities'],
    properties: {
      id: sharedProp('id', true),
      title: sharedProp('title', true),
      dedupeKey: sharedProp('dedupeKey', true),
      eventKind: prop('活动类型', eventKindSchema, true),
      window: prop('实际占用的时间窗口（用于日程冲突检测）', {}, true, {
        struct: { type: 'TimeWindow' },
      }),
      venue: prop('结构化活动地点', {}, false, {
        struct: { type: 'EventVenue' },
      }),
      locationText: prop('地点简要文本描述', shortText, false),
      status: prop('活动语义状态（proposed 提议中 / confirmed 已确认 / completed 已结束 / cancelled 已取消）', eventStatusSchema, true),
      basisKind: prop('活动成立依据类型（stated / inferred / observed）', basisKindSchema, false),
      timeStatus: prop('时间确认度（tentative 待定 / confirmed 已敲定）', eventTimeStatusSchema, true),
      locationStatus: prop('地点确认度（tbd 待定 / confirmed 已敲定 / online 线上）', eventLocationStatusSchema, true),
      calendarSyncState: prop('外部主日历投影同步状态', calendarSyncStateSchema, true),
      calendarProvider: prop('主同步目标日历（多端同步历史以 ExternalSyncRecord 为准）', calendarProviderSchema, false),
      externalCalendarEventId: prop('主同步外部日历事件 ID（多端同步历史以 ExternalSyncRecord 为准）', id, false, {
        valueType: { name: 'ExternalResourceId', version: '1.0.0' },
      }),
      rescheduleCount: prop('累计改期次数', nonNegInt, true),
      sourceChannel: prop('来源渠道', sourceSystemSchema, false),
      sourceMessageId: prop('稳定来源消息 ID（用于回放幂等匹配同一 Event，防重影与防复活）', id, false),
      sourceOccurredAt: prop('原始消息发生时间（相对日期解析锚点）', timestamp, false),
      flightNumber: prop('承运航班号（如 CX369、MU5006）', shortText, false),
      carrierCode: prop('航司二字码（如 CX、MU）', shortText, false),
      departureAirport: prop('出发机场 IATA 三字码（如 PVG）', shortText, false),
      arrivalAirport: prop('到达机场 IATA 三字码（如 HKG）', shortText, false),
      arrivalVerificationState: prop('航班抵达核验状态（非航班为 not_applicable；航班须凭实际抵达证据结案）', arrivalVerificationStateSchema, false),
      actualArrivalAt: prop('经权威航班源核实的实际抵达时间（ATA）', timestamp, false),
      notes: prop('活动背景或取消/改期说明', longText, false, {
        classification: CLS_PERSONAL_PRIVATE,
      }),
      accessScope: sharedProp('accessScope', true),
      recordedAt: sharedProp('recordedAt', true),
      updatedAt: sharedProp('updatedAt', true),
      participantCount: prop('参与人物数量', nonNegInt, false, {
        derived: { op: 'linked', path: [{ link: 'participants' }], aggregate: 'count' },
      }),
      externalSyncCount: prop('关联外部日历同步记录数（支持多日历投影追踪）', nonNegInt, false, {
        derived: { op: 'linked', path: [{ link: 'externalSyncRecords' }], aggregate: 'count' },
      }),
    },
    interfaces: {
      EvidencedRecord: {
        properties: {
          id: 'id',
          title: 'title',
          basisKind: 'basisKind',
          accessScope: 'accessScope',
          updatedAt: 'updatedAt',
        },
        links: { supportedBy: 'evidence' },
        actions: {},
      },
    },
  },
  {
    apiName: 'ExternalSyncRecord',
    displayName: '外部同步与派发记录（ExternalSyncRecord）',
    description: '默认隐藏的内部支持类型：维护 Event / Task 向飞书日历、飞书任务、Google Workspace 的投影同步回执，以及对外动作（发消息/邮件/共享/邀请）的二级审批状态',
    primaryKey: 'id',
    titleProperty: 'title',
    groups: ['OperationalSupport'],
    renderHints: { visibility: 'hidden', category: 'operational-support' },
    properties: {
      id: sharedProp('id', true),
      title: sharedProp('title', true),
      dedupeKey: sharedProp('dedupeKey', true),
      connector: prop('目标外部连接器', externalConnectorSchema, true),
      operation: prop('执行操作类型', externalOperationSchema, true),
      governanceTier: prop('治理层级（tier1_auto 本人自同步 / tier2_hitl 涉他强阻断审批）', governanceTierSchema, true),
      status: prop('同步与审批状态', externalSyncStatusSchema, true),
      targetSummary: prop('外部操作目标摘要', text, true),
      payloadJson: prop('外部调用载荷 JSON', longText, true, {
        classification: CLS_PERSONAL_PRIVATE,
      }),
      rationale: prop('触发原因或审批说明', text, false),
      requestedBy: prop('发起主体标识', shortText, true),
      reviewedBy: prop('审批人标识', shortText, false),
      reviewedAt: prop('审批时间', timestamp, false, {
        valueType: { name: 'IsoTimestamp', version: '1.0.0' },
      }),
      reviewNotes: prop('审批意见', text, false),
      dispatchedAt: prop('外部执行完成时间', timestamp, false, {
        valueType: { name: 'IsoTimestamp', version: '1.0.0' },
      }),
      externalResourceId: prop('外部返回资源 ID', id, false),
      externalUrl: prop('外部资源链接', text, false),
      errorMessage: prop('失败错误摘要', longText, false),
      accessScope: sharedProp('accessScope', true),
      recordedAt: sharedProp('recordedAt', true),
      updatedAt: sharedProp('updatedAt', true),
    },
    interfaces: {},
  },
];

export const commitmentsLinkTypes = [
  {
    apiName: 'CommitmentPromisedBy',
    description: '承担承诺义务的承诺人',
    from: { type: 'Commitment', name: 'promisedBy', cardinality: 'one' },
    to: { type: 'Person', name: 'commitmentsPromisedBy', cardinality: 'many' },
  },
  {
    apiName: 'CommitmentPromisedTo',
    description: '接受承诺的承诺对象',
    from: { type: 'Commitment', name: 'promisedTo', cardinality: 'one' },
    to: { type: 'Person', name: 'commitmentsPromisedTo', cardinality: 'many' },
  },
  {
    apiName: 'CommitmentConcernsMatter',
    description: '承诺关联的个人事项',
    from: { type: 'Commitment', name: 'matter', cardinality: 'one' },
    to: { type: 'Matter', name: 'commitments', cardinality: 'many' },
  },
  {
    apiName: 'CommitmentSupportedByEvidence',
    description: '支撑承诺成立或履约判定的证据',
    from: { type: 'Commitment', name: 'evidence', cardinality: 'many' },
    to: { type: 'Evidence', name: 'supportedCommitments', cardinality: 'many' },
    properties: {
      supportRole: prop('证据用途（establishment 成立依据 / fulfillment 履约依据 / self_attestation 本人自述履约 / waiver 解除依据）', shortText, false),
    },
  },
  {
    apiName: 'TaskSupportedByEvidence',
    description: '直接支撑任务成立的原始证据，可由证据反查任务',
    from: { type: 'Task', name: 'evidence', cardinality: 'many' },
    to: { type: 'Evidence', name: 'supportedTasks', cardinality: 'many' },
    properties: {
      supportRole: prop('证据用途（origin 来源依据 / follow_up 跟进补充 / completion 完成佐证 / reference 参考）', shortText, false),
    },
  },
  {
    apiName: 'TaskSupportsCommitment',
    description: '任务为履行承诺提供的执行支撑（勾选完成任务不自动将 Commitment 标为 fulfilled）',
    from: { type: 'Task', name: 'supportedCommitments', cardinality: 'many' },
    to: { type: 'Commitment', name: 'supportingTasks', cardinality: 'many' },
    properties: {
      contributionNote: prop('该任务支撑哪部分履约条件', text, false),
    },
  },
  {
    apiName: 'TaskPreparesEvent',
    description: '专门为某场特定 Event 筹备的任务（如为周五饭局找餐厅）；当该 Event 取消时仅评估此类专属筹备任务，不影响其他独立承诺',
    from: { type: 'Task', name: 'preparedEvent', cardinality: 'one' },
    to: { type: 'Event', name: 'preparationTasks', cardinality: 'many' },
  },
  {
    apiName: 'TaskForMatter',
    description: '推进某项个人事项的任务',
    from: { type: 'Task', name: 'matter', cardinality: 'one' },
    to: { type: 'Matter', name: 'tasks', cardinality: 'many' },
  },
  {
    apiName: 'EventAllocatesTaskTime',
    description: '为执行某项 Task 专门划出的日程工作时段（区分任务截止期限与实际时间占用）',
    from: { type: 'Event', name: 'allocatedTask', cardinality: 'one' },
    to: { type: 'Task', name: 'scheduledBlocks', cardinality: 'many' },
  },
  {
    apiName: 'EventInvolvesPerson',
    description: '活动涉及的参与人物及出席状态',
    from: { type: 'Event', name: 'participants', cardinality: 'many' },
    to: { type: 'Person', name: 'events', cardinality: 'many' },
    properties: {
      attendanceStatus: prop('出席状态（confirmed / tentative / declined / host）', shortText, false),
      role: prop('参与角色', shortText, false),
    },
  },
  {
    apiName: 'EventConcernsMatter',
    description: '活动关联的个人事项',
    from: { type: 'Event', name: 'matter', cardinality: 'one' },
    to: { type: 'Matter', name: 'events', cardinality: 'many' },
  },
  {
    apiName: 'EventSupportedByEvidence',
    description: '支撑活动成立、改期或取消的沟通证据',
    from: { type: 'Event', name: 'evidence', cardinality: 'many' },
    to: { type: 'Evidence', name: 'supportedEvents', cardinality: 'many' },
    properties: {
      supportRole: prop('证据用途（proposal / confirmation / reschedule / cancellation）', shortText, false),
    },
  },
  {
    apiName: 'EventHasExternalSync',
    description: '活动对应的外部日历同步与派发记录',
    from: { type: 'Event', name: 'externalSyncRecords', cardinality: 'many' },
    to: { type: 'ExternalSyncRecord', name: 'event', cardinality: 'one' },
  },
  {
    apiName: 'TaskHasExternalSync',
    description: '任务对应的外部任务系统同步与派发记录',
    from: { type: 'Task', name: 'externalSyncRecords', cardinality: 'many' },
    to: { type: 'ExternalSyncRecord', name: 'task', cardinality: 'one' },
  },
];

const personalConnectorEffect = {
  name: 'PersonalConnectorOutboxEffect',
  handler: 'PersonalConnectorEffect',
  payload: {
    syncRecordId: { parameter: 'syncRecordId' },
    connector: { parameter: 'connector' },
    operation: { parameter: 'operation' },
  },
};

const approvedConnectorEffect = {
  name: 'ApprovedPersonalConnectorOutboxEffect',
  handler: 'PersonalConnectorEffect',
  payload: {
    syncRecord: { parameter: 'syncRecord' },
  },
};

export const commitmentsFunctionTypes = [
  {
    apiName: 'CheckScheduleConflicts',
    description: '严格基于未取消 Event 的占用时间段（Event.window）检查时间冲突，绝不把 Task.dueAt 期限误判为日程占用',
    parameters: record(
      {
        startAt: timestamp,
        endAt: timestamp,
        excludeEventId: id,
      },
      ['excludeEventId'],
    ),
    returns: record({
      hasConflict: bool,
      conflicts: { type: 'array', items: { type: 'object' } },
    }),
    dependencies: {
      objectTypes: ['Event'],
    },
  },
  {
    apiName: 'MatchActiveEventsAndCommitments',
    description: '在改期、取消或履约判断前，按参与人或事项召回当前未完结的 Event 与 Commitment 候选，防止重复创建重影对象',
    parameters: record(
      {
        personId: id,
        matterId: id,
        referenceTime: timestamp,
      },
      ['personId', 'matterId', 'referenceTime'],
    ),
    returns: record({
      activeEvents: { type: 'array', items: { type: 'object' } },
      activeCommitments: { type: 'array', items: { type: 'object' } },
    }),
    dependencies: {
      objectTypes: ['Event', 'Commitment', 'Person', 'Matter'],
      linkTypes: [
        'EventInvolvesPerson',
        'EventConcernsMatter',
        'CommitmentPromisedBy',
        'CommitmentPromisedTo',
        'CommitmentConcernsMatter',
      ],
    },
  },
  {
    apiName: 'AnalyzeEventContextAndImpact',
    description: '回答两类核心问题：① 这次活动在多重人物关系下属于私人社交还是商务事项；② 若该活动改期或取消，哪些专属准备任务需要调整、哪些独立承诺不受影响',
    parameters: record({ eventId: id }),
    returns: record({
      event: { type: 'object' },
      participantsWithRelationships: { type: 'array', items: { type: 'object' } },
      inferredNature: shortText,
      matter: { type: ['object', 'null'] },
      preparationTasksAffected: { type: 'array', items: { type: 'object' } },
      independentCommitmentsPreserved: { type: 'array', items: { type: 'object' } },
    }),
    dependencies: {
      objectTypes: ['Event', 'Person', 'Relationship', 'Matter', 'Task', 'Commitment', 'Evidence', 'Interaction'],
      linkTypes: [
        'EventInvolvesPerson',
        'RelationshipCounterparty',
        'EventConcernsMatter',
        'TaskPreparesEvent',
        'EventSupportedByEvidence',
        'EvidenceFromInteraction',
        'CommitmentSupportedByEvidence',
      ],
    },
  },
  {
    apiName: 'ListOpenCommitmentsLedger',
    description: '查询待履约双向承诺账本（区分“我答应谁什么”与“谁答应我什么”，动态计算是否已逾期 isOverdue 及关联支撑任务进度）',
    parameters: record(
      {
        direction: commitmentDirectionSchema,
        asOfTime: timestamp,
        includeClosed: bool,
      },
      ['direction', 'asOfTime', 'includeClosed'],
    ),
    returns: record({
      count: nonNegInt,
      items: { type: 'array', items: { type: 'object' } },
    }),
    dependencies: {
      objectTypes: ['Commitment', 'Person', 'Matter', 'Task', 'Evidence'],
      linkTypes: [
        'CommitmentPromisedBy',
        'CommitmentPromisedTo',
        'CommitmentConcernsMatter',
        'TaskSupportsCommitment',
        'CommitmentSupportedByEvidence',
      ],
    },
  },
  {
    apiName: 'ListEvents',
    description: '查询活动与日程安排列表（含参与人物、地点确认度与外部日历同步状态）',
    parameters: record(
      {
        includeCancelled: bool,
        startAfter: timestamp,
        startBefore: timestamp,
      },
      ['includeCancelled', 'startAfter', 'startBefore'],
    ),
    returns: record({
      count: nonNegInt,
      items: { type: 'array', items: { type: 'object' } },
    }),
    dependencies: {
      objectTypes: ['Event', 'Person', 'Matter'],
      linkTypes: ['EventInvolvesPerson', 'EventConcernsMatter'],
    },
  },
  {
    apiName: 'ListTasks',
    description: '查询个人任务列表（含截止期限、已排工作时段及支撑的承诺）',
    parameters: record({ includeClosed: bool }, ['includeClosed']),
    returns: record({
      count: nonNegInt,
      items: { type: 'array', items: { type: 'object' } },
    }),
    dependencies: {
      objectTypes: ['Task', 'Commitment', 'Event', 'Matter', 'Evidence', 'Decision'],
      linkTypes: [
        'TaskSupportsCommitment', 'TaskPreparesEvent', 'EventAllocatesTaskTime', 'TaskForMatter',
        'TaskSupportedByEvidence', 'DecisionSpawnsTask',
      ],
    },
  },
  {
    apiName: 'ListExternalSyncRecords',
    description: '查询内部外部同步与派发单据状态',
    parameters: record({ status: externalSyncStatusSchema }, ['status']),
    returns: record({
      count: nonNegInt,
      dispatchedCount: nonNegInt,
      items: { type: 'array', items: { type: 'object' } },
    }),
    dependencies: {
      objectTypes: ['ExternalSyncRecord'],
    },
  },
  {
    apiName: 'GetPersonalDailyBriefing',
    description: '聚合生成个人全局简报：今日确认/待定活动、时间冲突、我方临期承诺、等待他人兑现的承诺、开放任务与活跃事项',
    parameters: record({ referenceTime: timestamp }, ['referenceTime']),
    returns: record({
      referenceTime: timestamp,
      todayEvents: { type: 'array', items: { type: 'object' } },
      upcomingEvents: { type: 'array', items: { type: 'object' } },
      myDueCommitments: { type: 'array', items: { type: 'object' } },
      waitingOnOthersCommitments: { type: 'array', items: { type: 'object' } },
      openTasks: { type: 'array', items: { type: 'object' } },
      activeMatters: { type: 'array', items: { type: 'object' } },
      candidatePreferencesCount: nonNegInt,
      candidateRelationshipsCount: nonNegInt,
      tbdLocationUpcomingEvents: { type: 'array', items: { type: 'object' } },
      attentionSubscriptionsCount: nonNegInt,
      activeMediaTrackingCount: nonNegInt,
    }),
    dependencies: {
      objectTypes: ['Event', 'Commitment', 'Task', 'Matter', 'Preference', 'Relationship', 'Person', 'Subscription', 'MediaWatchItem', 'Evidence', 'Decision'],
    },
  },
  {
    apiName: 'AnalyzeStaleBacklog',
    description: '扫描积压与衰减项：识别超期未结任务、无截止日且长期停滞任务、已过结束时间仍为 confirmed 的历史活动以及长期无更新事项',
    parameters: record(
      {
        referenceTime: timestamp,
        staleDays: nonNegInt,
        overdueDays: nonNegInt,
        staleMatterDays: nonNegInt,
      },
      ['referenceTime', 'staleDays', 'overdueDays', 'staleMatterDays'],
    ),
    returns: record({
      referenceTime: timestamp,
      thresholds: record({
        staleDays: nonNegInt,
        overdueDays: nonNegInt,
        staleMatterDays: nonNegInt,
      }),
      overdueTaskCount: nonNegInt,
      undatedStaleTaskCount: nonNegInt,
      pastConfirmedEventCount: nonNegInt,
      staleMatterCount: nonNegInt,
      overdueTasks: { type: 'array', items: { type: 'object' } },
      undatedStaleTasks: { type: 'array', items: { type: 'object' } },
      pastConfirmedEvents: { type: 'array', items: { type: 'object' } },
      staleMatters: { type: 'array', items: { type: 'object' } },
    }),
    dependencies: {
      objectTypes: ['Task', 'Event', 'Matter'],
    },
  },
];

export const commitmentsActionTypes = [
  {
    apiName: 'MakeCommitment',
    description: '建立一项双向承诺（明确承诺人 promisedBy、承诺对象 promisedTo、交付内容、履约判定条件及成立依据 Evidence；不把单方期望误记为对方承诺）',
    parameters: record(
      {
        dedupeKey: key,
        promisedBy: ref('Person'),
        promisedTo: ref('Person'),
        title: shortText,
        deliverable: longText,
        fulfillmentCriteria: text,
        status: choices('proposed', 'active'),
        basisKind: basisKindSchema,
        dueAt: timestamp,
        accessScope: accessScopeSchema,
        matter: ref('Matter'),
        originDecision: ref('Decision'),
        evidenceRefs: { type: 'array', items: ref('Evidence'), minItems: 1, maxItems: 20 },
      },
      ['status', 'basisKind', 'dueAt', 'accessScope', 'matter', 'originDecision'],
    ),
    objectParameters: {
      promisedBy: 'Person',
      promisedTo: 'Person',
    },
    submissionCriteria: [],
    function: 'MakeCommitmentImpl',
  },
  {
    apiName: 'ActivateCommitment',
    description: '将提议中的承诺（proposed）确认为正式生效承诺（active）',
    parameters: record(
      {
        commitment: ref('Commitment'),
        expectedRevision: revision,
        dueAt: timestamp,
        evidenceRefs: { type: 'array', items: ref('Evidence'), maxItems: 20 },
      },
      ['dueAt', 'evidenceRefs'],
    ),
    objectParameters: { commitment: 'Commitment' },
    submissionCriteria: [
      statusGuard('commitment', ['proposed'], '仅 proposed 状态的承诺可激活为 active'),
    ],
    function: 'ActivateCommitmentImpl',
  },
  {
    apiName: 'FulfillCommitment',
    description:
      '将承诺标记为已履行（fulfilled）：支持 evidence_backed（关联已有 Evidence）及 user_self_report（本人自述线下履约确认，省略 evidenceRefs 时自动在事务内生成并关联 self_attestation 证据，保留完整溯源与乐观锁）；仍禁止仅因关联任务勾选而自动调用',
    parameters: record(
      {
        commitment: ref('Commitment'),
        expectedRevision: revision,
        fulfillmentSummary: longText,
        fulfilledAt: timestamp,
        attestationMode: commitmentAttestationModeSchema,
        evidenceRefs: { type: 'array', items: ref('Evidence'), minItems: 0, maxItems: 20 },
      },
      ['fulfilledAt', 'attestationMode', 'evidenceRefs'],
    ),
    objectParameters: { commitment: 'Commitment' },
    submissionCriteria: [
      statusGuard('commitment', ['proposed', 'active'], '仅未终结的承诺可标记为已履行'),
    ],
    function: 'FulfillCommitmentImpl',
  },
  {
    apiName: 'CancelCommitment',
    description: '基于明确解除或豁免依据将承诺标记为 cancelled 或 waived',
    parameters: record(
      {
        commitment: ref('Commitment'),
        expectedRevision: revision,
        terminalStatus: choices('cancelled', 'waived'),
        reason: longText,
        evidenceRefs: { type: 'array', items: ref('Evidence'), maxItems: 20 },
      },
      ['evidenceRefs'],
    ),
    objectParameters: { commitment: 'Commitment' },
    submissionCriteria: [
      statusGuard('commitment', ['proposed', 'active'], '仅未终结的承诺可取消或豁免'),
    ],
    function: 'CancelCommitmentImpl',
  },
  {
    apiName: 'BindExecutionContext',
    description: '为一条既有任务、活动或承诺补充原始证据或来源决定。保留原有关系与状态。',
    parameters: record(
      {
        task: ref('Task'),
        event: ref('Event'),
        commitment: ref('Commitment'),
        originDecision: ref('Decision'),
        evidenceRefs: { type: 'array', items: ref('Evidence'), maxItems: 30 },
      },
      ['task', 'event', 'commitment', 'originDecision', 'evidenceRefs'],
    ),
    objectParameters: {},
    submissionCriteria: [],
    function: 'BindExecutionContextImpl',
  },
  {
    apiName: 'CreateTask',
    description: '创建可执行任务（可关联原始 Evidence、所属 Matter、支撑的 Commitment、来源 Decision 或专门筹备的 Event）',
    parameters: record(
      {
        dedupeKey: key,
        title: shortText,
        description: longText,
        status: choices('todo', 'in_progress'),
        priority: taskPrioritySchema,
        dueAt: timestamp,
        externalTaskId: id,
        sourceChannel: sourceSystemSchema,
        accessScope: accessScopeSchema,
        matter: ref('Matter'),
        originDecision: ref('Decision'),
        evidenceRefs: { type: 'array', items: ref('Evidence'), maxItems: 30 },
        preparedEvent: ref('Event'),
        supportedCommitments: {
          type: 'array',
          items: record(
            {
              commitment: ref('Commitment'),
              contributionNote: text,
            },
            ['contributionNote'],
          ),
          maxItems: 10,
        },
      },
      [
        'description',
        'status',
        'priority',
        'dueAt',
        'externalTaskId',
        'sourceChannel',
        'accessScope',
        'matter',
        'originDecision',
        'evidenceRefs',
        'preparedEvent',
        'supportedCommitments',
      ],
    ),
    objectParameters: {},
    submissionCriteria: [],
    function: 'CreateTaskImpl',
  },
  {
    apiName: 'StartTask',
    description: '将待办任务推进至进行中（in_progress）',
    parameters: record({
      task: ref('Task'),
      expectedRevision: revision,
    }),
    objectParameters: { task: 'Task' },
    submissionCriteria: [
      statusGuard('task', ['todo'], '仅 todo 状态的任务可开始执行'),
    ],
    function: 'StartTaskImpl',
  },
  {
    apiName: 'CompleteTask',
    description: '完成指定任务（标记为 done，但绝不自动将关联 Commitment 改写为 fulfilled）',
    parameters: record(
      {
        task: ref('Task'),
        expectedRevision: revision,
        completionNotes: longText,
      },
      ['completionNotes'],
    ),
    objectParameters: { task: 'Task' },
    submissionCriteria: [
      statusGuard('task', ['todo', 'in_progress'], '已完结或已放弃的任务不可重复完成'),
    ],
    function: 'CompleteTaskImpl',
  },
  {
    apiName: 'DropTask',
    description: '取消或放弃不再需要的任务（标记为 dropped）',
    parameters: record(
      {
        task: ref('Task'),
        expectedRevision: revision,
        reason: text,
      },
      ['reason'],
    ),
    objectParameters: { task: 'Task' },
    submissionCriteria: [
      statusGuard('task', ['todo', 'in_progress'], '已完结或已放弃的任务不可重复放弃'),
    ],
    function: 'DropTaskImpl',
  },
  {
    apiName: 'BatchArchiveTasks',
    description: '原子批量归档或关闭多条开放任务（标记为 dropped 或 done），每条均受乐观锁（expectedRevision）保护并保留归档原因',
    parameters: record(
      {
        items: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: record(
            {
              task: ref('Task'),
              expectedRevision: revision,
              reason: text,
            },
            ['reason'],
          ),
        },
        terminalStatus: choices('dropped', 'done'),
        defaultReason: text,
      },
      ['terminalStatus', 'defaultReason'],
    ),
    objectParameters: {},
    submissionCriteria: [],
    function: 'BatchArchiveTasksImpl',
  },
  {
    apiName: 'ScheduleEvent',
    description: '安排或幂等更新活动/工作时段（Event），分别记录时间与地点确认状态，关联参与人、事项、来源决定或分配的 Task 工作时段',
    parameters: record(
      {
        dedupeKey: key,
        title: shortText,
        eventKind: eventKindSchema,
        window: timeWindowInputSchema,
        venue: eventVenueInputSchema,
        locationText: shortText,
        status: choices('proposed', 'confirmed', 'cancelled'),
        basisKind: basisKindSchema,
        timeStatus: eventTimeStatusSchema,
        locationStatus: eventLocationStatusSchema,
        calendarSyncState: calendarSyncStateSchema,
        calendarProvider: calendarProviderSchema,
        externalCalendarEventId: id,
        sourceChannel: sourceSystemSchema,
        sourceMessageId: id,
        sourceOccurredAt: timestamp,
        flightNumber: shortText,
        carrierCode: shortText,
        departureAirport: shortText,
        arrivalAirport: shortText,
        notes: longText,
        accessScope: accessScopeSchema,
        matter: ref('Matter'),
        originDecision: ref('Decision'),
        allocatedTask: ref('Task'),
        participants: {
          type: 'array',
          items: record(
            {
              person: ref('Person'),
              attendanceStatus: shortText,
              role: shortText,
            },
            ['attendanceStatus', 'role'],
          ),
          maxItems: 30,
        },
        evidenceRefs: { type: 'array', items: ref('Evidence'), maxItems: 20 },
      },
      [
        'venue',
        'locationText',
        'status',
        'basisKind',
        'timeStatus',
        'locationStatus',
        'calendarSyncState',
        'calendarProvider',
        'externalCalendarEventId',
        'sourceChannel',
        'sourceMessageId',
        'sourceOccurredAt',
        'flightNumber',
        'carrierCode',
        'departureAirport',
        'arrivalAirport',
        'notes',
        'accessScope',
        'matter',
        'originDecision',
        'allocatedTask',
        'participants',
        'evidenceRefs',
      ],
    ),
    objectParameters: {},
    submissionCriteria: [],
    function: 'ScheduleEventImpl',
  },
  {
    apiName: 'ConfirmEvent',
    description: '在活动必要条件成立后将其确认为正式安排（confirmed），同步更新 timeStatus/locationStatus',
    parameters: record(
      {
        event: ref('Event'),
        expectedRevision: revision,
        venue: eventVenueInputSchema,
        locationText: shortText,
        locationStatus: eventLocationStatusSchema,
        notes: longText,
        evidenceRefs: { type: 'array', items: ref('Evidence'), maxItems: 20 },
      },
      ['venue', 'locationText', 'locationStatus', 'notes', 'evidenceRefs'],
    ),
    objectParameters: { event: 'Event' },
    submissionCriteria: [
      statusGuard('event', ['proposed', 'confirmed'], '已结束或已取消的活动不可确认'),
    ],
    function: 'ConfirmEventImpl',
  },
  {
    apiName: 'RescheduleEvent',
    description: '基于有效改期依据原地更新同一 Event 的时间窗口或地点（保留原对象 ID，累加 rescheduleCount，若此前已同步日历则将 calendarSyncState 重置为 pending）',
    parameters: record(
      {
        event: ref('Event'),
        expectedRevision: revision,
        window: timeWindowInputSchema,
        timeStatus: eventTimeStatusSchema,
        venue: eventVenueInputSchema,
        locationText: shortText,
        locationStatus: eventLocationStatusSchema,
        reason: text,
        evidenceRefs: { type: 'array', items: ref('Evidence'), maxItems: 20 },
      },
      ['timeStatus', 'venue', 'locationText', 'locationStatus', 'reason', 'evidenceRefs'],
    ),
    objectParameters: { event: 'Event' },
    submissionCriteria: [
      statusGuard('event', ['proposed', 'confirmed'], '已结束或已取消的活动不可改期'),
    ],
    function: 'RescheduleEventImpl',
  },
  {
    apiName: 'CancelEvent',
    description: '取消指定活动安排：仅将该 Event 专属挂载的未完成筹备任务（TaskPreparesEvent）标记为 dropped，绝不触碰同次对话中的其他独立 Commitment 或无关 Task',
    parameters: record(
      {
        event: ref('Event'),
        expectedRevision: revision,
        reason: text,
        dropPreparationTasks: bool,
        evidenceRefs: { type: 'array', items: ref('Evidence'), maxItems: 20 },
      },
      ['dropPreparationTasks', 'evidenceRefs'],
    ),
    objectParameters: { event: 'Event' },
    submissionCriteria: [
      statusGuard('event', ['proposed', 'confirmed'], '已结束或已取消的活动不可重复取消'),
    ],
    function: 'CancelEventImpl',
  },
  {
    apiName: 'CompleteEvent',
    description: '将已发生的活动标记为 completed',
    parameters: record(
      {
        event: ref('Event'),
        expectedRevision: revision,
        notes: longText,
      },
      ['notes'],
    ),
    objectParameters: { event: 'Event' },
    submissionCriteria: [
      statusGuard('event', ['proposed', 'confirmed'], '已结束或已取消的活动不可重复完成'),
    ],
    function: 'CompleteEventImpl',
  },
  {
    apiName: 'CompleteEventIfPast',
    description: '仅当 confirmed 非航班活动的结束时间已早于当前时间（含宽限分钟数）时自动转为 completed；航班活动在缺少匹配承运班次的抵达证据前绝不按时间自动结案，超时无证据将保持 confirmed 并标记 pending_verification 待核',
    parameters: record(
      {
        event: ref('Event'),
        expectedRevision: revision,
        graceMinutes: nonNegInt,
        referenceTime: timestamp,
        notes: longText,
      },
      ['graceMinutes', 'referenceTime', 'notes'],
    ),
    objectParameters: { event: 'Event' },
    submissionCriteria: [
      statusGuard('event', ['confirmed'], '仅 confirmed 状态的活动支持按结束时间自动完结'),
    ],
    function: 'CompleteEventIfPastImpl',
  },
  {
    apiName: 'VerifyFlightArrival',
    description: '写入权威航班动态核验结果与 Evidence：仅当承运班次匹配且状态为 arrived 并具备实际抵达时间（ATA）时自动将航班 Event 完结为 completed 并标记飞书回写 pending；延误/取消/未抵达/班次不匹配保持非终态待核',
    parameters: record(
      {
        event: ref('Event'),
        expectedRevision: revision,
        flightNumber: shortText,
        departureDate: shortText,
        provider: choices('variflight', 'oag', 'flightradar24', 'airline', 'manual'),
        flightStatus: flightProviderStatusSchema,
        origin: shortText,
        destination: shortText,
        actualDepartureAt: timestamp,
        actualArrivalAt: timestamp,
        estimatedArrivalAt: timestamp,
        observedAt: timestamp,
        evidenceSummary: longText,
        evidenceRefs: { type: 'array', items: ref('Evidence'), maxItems: 20 },
      },
      [
        'departureDate',
        'provider',
        'origin',
        'destination',
        'actualDepartureAt',
        'actualArrivalAt',
        'estimatedArrivalAt',
        'observedAt',
        'evidenceSummary',
        'evidenceRefs',
      ],
    ),
    objectParameters: { event: 'Event' },
    submissionCriteria: [
      statusGuard('event', ['proposed', 'confirmed'], '仅未终结的航班活动可执行抵达核验'),
    ],
    function: 'VerifyFlightArrivalImpl',
  },
  {
    apiName: 'CorrectEventFlight',
    description: '可审计的航班纠正与终态重绑动作：支持在 proposed / confirmed / completed 状态下原地修正同一 Event ID 的承运航班、时段、航段与抵达核验状态，完整保留原始证据、递增版本并触发飞书日历回写（严禁用新建行程绕过）',
    parameters: record(
      {
        event: ref('Event'),
        expectedRevision: revision,
        newFlightNumber: shortText,
        reason: text,
        title: shortText,
        window: timeWindowInputSchema,
        departureAirport: shortText,
        arrivalAirport: shortText,
        locationText: shortText,
        arrivalVerified: bool,
        actualArrivalAt: timestamp,
        provider: choices('variflight', 'oag', 'flightradar24', 'airline', 'manual'),
        evidenceSummary: longText,
        evidenceRefs: { type: 'array', items: ref('Evidence'), maxItems: 20 },
      },
      [
        'title',
        'window',
        'departureAirport',
        'arrivalAirport',
        'locationText',
        'arrivalVerified',
        'actualArrivalAt',
        'provider',
        'evidenceSummary',
        'evidenceRefs',
      ],
    ),
    objectParameters: { event: 'Event' },
    submissionCriteria: [
      statusGuard('event', ['proposed', 'confirmed', 'completed'], '已取消的活动不可执行航班纠正改绑'),
    ],
    function: 'CorrectEventFlightImpl',
  },
  {
    apiName: 'MarkEventExternalSynced',
    description: '记录 Event 与外部日历系统的投影同步状态与外部事件 ID（不篡改活动本身的语义状态 status）',
    parameters: record(
      {
        event: ref('Event'),
        expectedRevision: revision,
        calendarProvider: calendarProviderSchema,
        externalCalendarEventId: id,
        calendarSyncState: choices('synced', 'skipped', 'failed', 'cancelled'),
      },
      ['calendarProvider', 'externalCalendarEventId'],
    ),
    objectParameters: { event: 'Event' },
    submissionCriteria: [],
    function: 'MarkEventExternalSyncedImpl',
  },
  // Supporting External Sync & Governance Actions
  {
    apiName: 'RequestSelfSync',
    description: '发起 Tier 1 本人自用外部投影同步（本人日历增改删、本人飞书任务、草稿或本人私聊提醒），入队事务性 Outbox Effect；拦截涉他外发动作',
    parameters: record(
      {
        syncRecordId: key,
        title: shortText,
        connector: externalConnectorSchema,
        operation: externalOperationSchema,
        targetSummary: text,
        payloadJson: longText,
        rationale: text,
        accessScope: accessScopeSchema,
        event: ref('Event'),
        task: ref('Task'),
      },
      ['rationale', 'accessScope', 'event', 'task'],
    ),
    objectParameters: {},
    submissionCriteria: [],
    function: 'RequestSelfSyncImpl',
  },
  {
    apiName: 'StageExternalSync',
    description: '暂存 Tier 2 涉他外部动作（发送消息、发送邮件、外部日历邀请、云盘共享），进入 pending_approval 强阻断等待本人审批，未批前零外部副作用',
    parameters: record(
      {
        syncRecordId: key,
        title: shortText,
        connector: externalConnectorSchema,
        operation: externalOperationSchema,
        targetSummary: text,
        payloadJson: longText,
        rationale: text,
        accessScope: accessScopeSchema,
        event: ref('Event'),
        task: ref('Task'),
      },
      ['rationale', 'accessScope', 'event', 'task'],
    ),
    objectParameters: {},
    submissionCriteria: [],
    function: 'StageExternalSyncImpl',
  },
  {
    apiName: 'ApproveExternalSync',
    description: '审批通过待决的 Tier 2 外部动作单（流转至 approved 以触发 Automate 执行；强制审批人与发起人职责分离）',
    parameters: record(
      {
        syncRecord: ref('ExternalSyncRecord'),
        expectedRevision: revision,
        reviewNotes: text,
      },
      ['reviewNotes'],
    ),
    objectParameters: { syncRecord: 'ExternalSyncRecord' },
    submissionCriteria: [
      statusGuard('syncRecord', ['pending_approval'], '仅 pending_approval 状态的外部动作单可审批通过'),
      {
        function: 'CheckExternalSyncApprover',
        arguments: { syncRecord: { parameter: 'syncRecord' } },
        message: 'Tier 2 外部动作单审批需满足职责分离（审批主体不得与发起主体相同）',
      },
    ],
    function: 'ApproveExternalSyncImpl',
  },
  {
    apiName: 'RejectExternalSync',
    description: '驳回待决的 Tier 2 外部动作单',
    parameters: record(
      {
        syncRecord: ref('ExternalSyncRecord'),
        expectedRevision: revision,
        reviewNotes: text,
      },
      ['reviewNotes'],
    ),
    objectParameters: { syncRecord: 'ExternalSyncRecord' },
    submissionCriteria: [
      statusGuard('syncRecord', ['pending_approval', 'draft'], '仅 pending_approval 或 draft 状态的外部动作单可驳回'),
    ],
    function: 'RejectExternalSyncImpl',
  },
  {
    apiName: 'ExecuteApprovedExternalSync',
    description: '将已获批（approved）的外部动作单推进至 queued 并写入 Outbox Effect 执行',
    parameters: record({
      syncRecord: ref('ExternalSyncRecord'),
      expectedRevision: revision,
    }),
    objectParameters: { syncRecord: 'ExternalSyncRecord' },
    submissionCriteria: [
      statusGuard('syncRecord', ['approved'], '外部动作单尚未获批准（须为 approved 状态）'),
    ],
    function: 'ExecuteApprovedExternalSyncImpl',
  },
  {
    apiName: 'RecordExternalSyncReceipt',
    description: '由 Outbox Effect 执行器回调写回外部同步结果（自动回填关联 Event 或 Task 的外部资源 ID）',
    parameters: record(
      {
        syncRecord: ref('ExternalSyncRecord'),
        expectedRevision: revision,
        outcome: choices('dispatched', 'failed'),
        externalResourceId: id,
        externalUrl: text,
        errorMessage: longText,
      },
      ['externalResourceId', 'externalUrl', 'errorMessage'],
    ),
    objectParameters: { syncRecord: 'ExternalSyncRecord' },
    submissionCriteria: [],
    function: 'RecordExternalSyncReceiptImpl',
  },
];

const simpleMetrics = (nodeLabel, edgeLabel, unit = '项') => ({
  node: {
    label: nodeLabel,
    aggregation: { op: 'count' },
    decimals: 0,
    unit,
    colors: [{ min: 0, color: 'green' }, { min: 10, color: 'amber' }, { min: 30, color: 'red' }],
  },
  edge: {
    label: edgeLabel,
    aggregation: { op: 'count' },
    decimals: 0,
    unit: '次',
    colors: [{ min: 0, color: 'green' }, { min: 5, color: 'amber' }, { min: 15, color: 'red' }],
  },
});

export const commitmentMachinery = {
  states: commitmentStatusSchema.enum.map(name => ({
    name,
    ...(COMMITMENT_TERMINAL_STATUSES.has(name) ? { terminal: true } : { dwellSeconds: 172800 }),
  })),
  transitions: [
    { from: null, to: 'proposed', action: 'MakeCommitment' },
    { from: null, to: 'active', action: 'MakeCommitment' },
    { from: 'proposed', to: 'active', action: 'ActivateCommitment', execution: { subject: 'commitment' } },
    { from: 'proposed', to: 'fulfilled', action: 'FulfillCommitment', execution: { subject: 'commitment' } },
    { from: 'active', to: 'fulfilled', action: 'FulfillCommitment', execution: { subject: 'commitment' } },
    { from: 'proposed', to: 'cancelled', action: 'CancelCommitment', execution: { subject: 'commitment' } },
    { from: 'proposed', to: 'waived', action: 'CancelCommitment', execution: { subject: 'commitment' } },
    { from: 'active', to: 'cancelled', action: 'CancelCommitment', execution: { subject: 'commitment' } },
    { from: 'active', to: 'waived', action: 'CancelCommitment', execution: { subject: 'commitment' } },
  ],
  subprocesses: [{ link: 'supportingTasks', process: 'TaskStatusLog' }],
  metrics: simpleMetrics('双向承诺数量', '承诺状态流转'),
};

export const taskMachinery = {
  states: taskStatusSchema.enum.map(name => ({
    name,
    ...(TASK_TERMINAL_STATUSES.has(name) ? { terminal: true } : { dwellSeconds: 259200 }),
  })),
  transitions: [
    { from: null, to: 'todo', action: 'CreateTask' },
    { from: null, to: 'in_progress', action: 'CreateTask' },
    { from: 'todo', to: 'in_progress', action: 'StartTask', execution: { subject: 'task' } },
    { from: 'todo', to: 'done', action: 'CompleteTask', execution: { subject: 'task' } },
    { from: 'in_progress', to: 'done', action: 'CompleteTask', execution: { subject: 'task' } },
    { from: 'todo', to: 'dropped', action: 'DropTask', execution: { subject: 'task' } },
    { from: 'in_progress', to: 'dropped', action: 'DropTask', execution: { subject: 'task' } },
    { from: 'todo', to: 'dropped', action: 'BatchArchiveTasks' },
    { from: 'in_progress', to: 'dropped', action: 'BatchArchiveTasks' },
    { from: 'todo', to: 'done', action: 'BatchArchiveTasks' },
    { from: 'in_progress', to: 'done', action: 'BatchArchiveTasks' },
    { from: 'todo', to: 'dropped', action: 'CancelEvent' },
    { from: 'in_progress', to: 'dropped', action: 'CancelEvent' },
    { from: 'todo', to: 'done', action: 'RecordExternalSyncReceipt' },
    { from: 'in_progress', to: 'done', action: 'RecordExternalSyncReceipt' },
  ],
  subprocesses: [{ link: 'externalSyncRecords', process: 'ExternalSyncRecordStatusLog' }],
  metrics: simpleMetrics('任务数量', '任务状态流转'),
};

export const eventMachinery = {
  states: eventStatusSchema.enum.map(name => ({
    name,
    ...(EVENT_TERMINAL_STATUSES.has(name) ? { terminal: true } : { dwellSeconds: 86400 }),
  })),
  transitions: [
    { from: null, to: 'proposed', action: 'ScheduleEvent' },
    { from: null, to: 'confirmed', action: 'ScheduleEvent' },
    { from: null, to: 'cancelled', action: 'ScheduleEvent' },
    { from: 'proposed', to: 'confirmed', action: 'ConfirmEvent', execution: { subject: 'event' } },
    { from: 'confirmed', to: 'confirmed', action: 'ConfirmEvent', execution: { subject: 'event' } },
    { from: 'proposed', to: 'completed', action: 'CompleteEvent', execution: { subject: 'event' } },
    { from: 'confirmed', to: 'completed', action: 'CompleteEvent', execution: { subject: 'event' } },
    { from: 'confirmed', to: 'completed', action: 'CompleteEventIfPast', execution: { subject: 'event' } },
    { from: 'confirmed', to: 'confirmed', action: 'CompleteEventIfPast', execution: { subject: 'event' } },
    { from: 'proposed', to: 'proposed', action: 'VerifyFlightArrival', execution: { subject: 'event' } },
    { from: 'confirmed', to: 'confirmed', action: 'VerifyFlightArrival', execution: { subject: 'event' } },
    { from: 'proposed', to: 'completed', action: 'VerifyFlightArrival', execution: { subject: 'event' } },
    { from: 'confirmed', to: 'completed', action: 'VerifyFlightArrival', execution: { subject: 'event' } },
    { from: 'proposed', to: 'confirmed', action: 'CorrectEventFlight', execution: { subject: 'event' } },
    { from: 'proposed', to: 'completed', action: 'CorrectEventFlight', execution: { subject: 'event' } },
    { from: 'confirmed', to: 'confirmed', action: 'CorrectEventFlight', execution: { subject: 'event' } },
    { from: 'confirmed', to: 'completed', action: 'CorrectEventFlight', execution: { subject: 'event' } },
    { from: 'completed', to: 'confirmed', action: 'CorrectEventFlight' },
    { from: 'completed', to: 'completed', action: 'CorrectEventFlight' },
    { from: 'proposed', to: 'cancelled', action: 'CancelEvent', execution: { subject: 'event' } },
    { from: 'confirmed', to: 'cancelled', action: 'CancelEvent', execution: { subject: 'event' } },
    { from: 'proposed', to: 'cancelled', action: 'RecordExternalSyncReceipt' },
    { from: 'confirmed', to: 'cancelled', action: 'RecordExternalSyncReceipt' },
  ],
  subprocesses: [
    { link: 'preparationTasks', process: 'TaskStatusLog' },
    { link: 'externalSyncRecords', process: 'ExternalSyncRecordStatusLog' },
  ],
  metrics: simpleMetrics('活动安排数量', '活动状态流转', '场'),
};

export const externalSyncMachinery = {
  states: externalSyncStatusSchema.enum.map(name => ({
    name,
    ...(EXTERNAL_SYNC_TERMINAL_STATUSES.has(name)
      ? { terminal: true }
      : { dwellSeconds: name === 'pending_approval' ? 86400 : 1800 }),
  })),
  transitions: [
    { from: null, to: 'draft', action: 'StageExternalSync' },
    { from: null, to: 'queued', action: 'RequestSelfSync' },
    { from: null, to: 'pending_approval', action: 'StageExternalSync' },
    { from: 'draft', to: 'pending_approval', action: 'StageExternalSync' },
    { from: 'draft', to: 'cancelled', action: 'RejectExternalSync', execution: { subject: 'syncRecord' } },
    { from: 'pending_approval', to: 'approved', action: 'ApproveExternalSync', execution: { subject: 'syncRecord' } },
    { from: 'pending_approval', to: 'rejected', action: 'RejectExternalSync', execution: { subject: 'syncRecord' } },
    { from: 'pending_approval', to: 'cancelled', action: 'RejectExternalSync', execution: { subject: 'syncRecord' } },
    { from: 'draft', to: 'rejected', action: 'RejectExternalSync', execution: { subject: 'syncRecord' } },
    { from: 'approved', to: 'queued', action: 'ExecuteApprovedExternalSync', execution: { subject: 'syncRecord' } },
    { from: 'queued', to: 'dispatched', action: 'RecordExternalSyncReceipt', execution: { subject: 'syncRecord' } },
    { from: 'queued', to: 'failed', action: 'RecordExternalSyncReceipt', execution: { subject: 'syncRecord' } },
  ],
  metrics: simpleMetrics('外部同步单数', '外部同步流转', '次'),
};
