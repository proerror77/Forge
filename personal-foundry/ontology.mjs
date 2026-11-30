import {
  PERSONAL_DISPATCH_TERMINAL_STATUSES,
  PERSONAL_SCHEDULE_LEGAL_TRANSITIONS,
  PERSONAL_SCHEDULE_TERMINAL_STATUSES,
  PERSONAL_TASK_TERMINAL_STATUSES,
} from './implementation.mjs';

export {
  PERSONAL_DISPATCH_TERMINAL_STATUSES,
  PERSONAL_SCHEDULE_LEGAL_TRANSITIONS,
  PERSONAL_SCHEDULE_TERMINAL_STATUSES,
  PERSONAL_TASK_TERMINAL_STATUSES,
};

const text = { type: 'string', minLength: 1, maxLength: 2000 };
const longText = { type: 'string', minLength: 1, maxLength: 8000 };
const id = { type: 'string', minLength: 1, maxLength: 200 };
const key = { ...id, maxLength: 80, pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$' };
const timestamp = { type: 'string', format: 'date-time' };
const revision = { type: 'integer', minimum: 1 };
const bool = { type: 'boolean' };
const choices = (...values) => ({ type: 'string', enum: values });

const record = (properties, optional = []) => ({
  type: 'object',
  properties,
  required: Object.keys(properties).filter(name => !optional.includes(name)),
  additionalProperties: false,
});
const ref = type => record({ type: type ? choices(type) : id, id });
const nullableText = { type: ['string', 'null'] };
const nullableRef = type => ({ anyOf: [ref(type), { type: 'null' }] });

// Controlled vocabularies
const personalScheduleKind = choices(
  'personal_booking',
  'personal_appointment',
  'personal_travel',
  'personal_activity',
  'family_event',
);
const personalScheduleStatus = choices('tentative', 'confirmed', 'synced', 'completed', 'cancelled');
const calendarSyncState = choices('pending', 'synced', 'skipped', 'failed', 'cancelled');
const calendarProvider = choices('feishu_primary', 'google_primary');
const sourceChannel = choices('wechat', 'feishu_im', 'feishu_mail', 'gmail', 'sms', 'phone_notif', 'manual');

const personalTaskStatus = choices('open', 'in_progress', 'completed', 'cancelled');

const externalConnector = choices(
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
const externalOperation = choices(
  'calendar_create',
  'calendar_update',
  'calendar_delete',
  'calendar_invite',
  'task_create',
  'task_complete',
  'task_reopen',
  'mail_draft',
  'mail_send',
  'im_send',
  'doc_create',
  'drive_create_folder',
  'drive_share',
);
const governanceTier = choices('tier1_auto', 'tier2_hitl');
const dispatchStatus = choices(
  'draft',
  'pending_approval',
  'approved',
  'queued',
  'dispatched',
  'failed',
  'rejected',
  'cancelled',
);

export const sharedProperties = [
  {
    apiName: 'id',
    description: '稳定标识',
    schema: id,
    required: true,
    typeClasses: [{ kind: 'identity', name: 'primary-key' }],
    renderHints: { prominent: true, group: 'identity' },
  },
  {
    apiName: 'name',
    description: '显示名称',
    schema: text,
    required: true,
    typeClasses: [{ kind: 'identity', name: 'display-title' }],
    renderHints: { prominent: true, group: 'identity' },
  },
  {
    apiName: 'recordedAt',
    description: '首次记录时间',
    schema: timestamp,
    required: false,
    typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
    format: { kind: 'date', locale: 'zh-CN' },
    renderHints: { group: 'provenance' },
  },
  {
    apiName: 'updatedAt',
    description: '最后更新时间',
    schema: timestamp,
    required: false,
    typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
    format: { kind: 'date', locale: 'zh-CN' },
    renderHints: { group: 'provenance' },
  },
];

const sharedProp = (sharedProperty, required = false) => ({ sharedProperty, required });
const prop = (description, schema, required = false, meta = {}) => ({ description, schema, required, ...meta });
const statusMeta = (group, prominent = true) => ({
  typeClasses: [
    { kind: 'hubble', name: 'status' },
    { kind: 'formatting', name: 'badge' },
  ],
  renderHints: { badge: true, prominent, group },
});

const provenanceProps = {
  recordedAt: sharedProp('recordedAt', false),
  updatedAt: sharedProp('updatedAt', false),
};

export const interfaceTypes = [
  {
    apiName: 'ProvenanceTracked',
    description: '个人本体统一时间戳追踪接口',
    typeClasses: [{ kind: 'domain', name: 'personal' }],
    renderHints: { prominent: true, category: 'provenance' },
    properties: {
      recordedAt: sharedProp('recordedAt', false),
      updatedAt: sharedProp('updatedAt', false),
    },
    optionalProperties: [],
    links: {},
    actions: {},
  },
];

const provenanceMapping = () => ({
  properties: { recordedAt: 'recordedAt', updatedAt: 'updatedAt' },
  links: {},
  actions: {},
});

const object = (apiName, displayName, description, properties, meta) => ({
  apiName,
  displayName,
  description,
  primaryKey: 'id',
  titleProperty: 'name',
  properties: {
    id: sharedProp('id', true),
    name: sharedProp('name', true),
    ...properties,
  },
  interfaces: { ProvenanceTracked: provenanceMapping() },
  ...meta,
});

const objects = [
  object('PersonalScheduleEvent', '私人行程', '独立物理隔离于 MDNCompany 之外的个人行程记录（餐厅、医院、旅行、赛事、家庭/朋友约定等）', {
    eventKind: prop('私人行程分类', personalScheduleKind, true, statusMeta('schedule', true)),
    status: prop('私人行程状态', personalScheduleStatus, true, statusMeta('schedule', true)),
    startAt: prop('开始时间（ISO-8601）', timestamp, true, {
      typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
      format: { kind: 'date', locale: 'zh-CN' },
      renderHints: { prominent: true, group: 'schedule' },
    }),
    endAt: prop('结束时间（ISO-8601）', timestamp, false, {
      typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
      format: { kind: 'date', locale: 'zh-CN' },
      renderHints: { prominent: true, group: 'schedule' },
    }),
    location: prop('地点', text, false, { renderHints: { group: 'schedule' } }),
    notes: prop('行程备注或取消原因', longText, false, { renderHints: { prominent: true, group: 'schedule' } }),
    sourceChannel: prop('来源渠道', sourceChannel, true, statusMeta('provenance', false)),
    externalCalendarProvider: prop('同步外部日历提供方', calendarProvider, false, statusMeta('calendar', false)),
    externalCalendarEventId: prop('外部日历事件 ID', id, false, { renderHints: { group: 'calendar' } }),
    calendarSyncState: prop('日历同步状态', calendarSyncState, true, statusMeta('calendar', true)),
    dedupeKey: prop('去重稳定键', key, true, { renderHints: { group: 'provenance' } }),
    ...provenanceProps,
  }, {
    typeClasses: [
      { kind: 'domain', name: 'personal' },
      { kind: 'lifecycle', name: 'machinery-managed' },
    ],
    renderHints: { prominent: true, group: 'personal', icon: 'calendar' },
  }),

  object('PersonalTask', '个人待办', '个人待办任务（通过 Foundry Action + Effect 与飞书任务双向同步）', {
    status: prop('任务状态', personalTaskStatus, true, statusMeta('task', true)),
    dueAt: prop('截止时间', timestamp, false, {
      typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
      format: { kind: 'date', locale: 'zh-CN' },
      renderHints: { prominent: true, group: 'task' },
    }),
    notes: prop('任务详情', longText, false, { renderHints: { group: 'task' } }),
    externalTaskId: prop('飞书任务 GUID', id, false, { renderHints: { group: 'external' } }),
    dedupeKey: prop('任务去重键', key, true, { renderHints: { group: 'provenance' } }),
    ...provenanceProps,
  }, {
    typeClasses: [
      { kind: 'domain', name: 'personal' },
      { kind: 'lifecycle', name: 'machinery-managed' },
    ],
    renderHints: { prominent: true, group: 'personal', icon: 'check' },
  }),

  object('PersonalExternalDispatch', '个人外部受控动作单', '个人侧飞书/GWS 外部动作分级治理审计单（Tier 1 本人自控日历/任务/草稿自动执行；Tier 2 对外发信/外邀/共享须人工批准后经 action_effects 执行）', {
    connector: prop('外部连接器类型', externalConnector, true, statusMeta('external', true)),
    operation: prop('外部动作操作类型', externalOperation, true, statusMeta('external', true)),
    governanceTier: prop('治理分级', governanceTier, true, statusMeta('governance', true)),
    status: prop('执行状态', dispatchStatus, true, statusMeta('external', true)),
    targetSummary: prop('目标摘要', text, true, { renderHints: { prominent: true, group: 'external' } }),
    payloadJson: prop('结构化外部载荷 JSON', longText, true, { renderHints: { group: 'external' } }),
    externalResourceId: prop('外部返回资源 ID', id, false, { renderHints: { prominent: true, group: 'external' } }),
    approvalNote: prop('审批或驳回说明', text, false, { renderHints: { group: 'governance' } }),
    dispatchReceipt: prop('外部执行回执', text, false, { renderHints: { group: 'external' } }),
    dedupeKey: prop('幂等去重稳定键', key, true, { renderHints: { group: 'provenance' } }),
    ...provenanceProps,
  }, {
    typeClasses: [
      { kind: 'domain', name: 'personal' },
      { kind: 'lifecycle', name: 'machinery-managed' },
    ],
    renderHints: { prominent: true, group: 'personal', icon: 'send' },
  }),
];

export const businessObjectTypeNames = objects.map(o => o.apiName);

export const typeGroups = [
  {
    apiName: 'PersonalLifeWorkspace',
    displayName: '个人行程、待办与外部动作',
    description: '物理隔离于公司本体之外的个人生活行程、待办任务及受控飞书/GWS 执行单',
    objectTypes: ['PersonalScheduleEvent', 'PersonalTask', 'PersonalExternalDispatch'],
  },
];

const links = [
  {
    apiName: 'PersonalDispatchSchedule',
    description: '个人外部动作单关联私人行程',
    from: { type: 'PersonalExternalDispatch', name: 'scheduleEvent', cardinality: 'one' },
    to: { type: 'PersonalScheduleEvent', name: 'externalDispatches', cardinality: 'many' },
    typeClasses: [{ kind: 'domain', name: 'personal' }],
    renderHints: { prominent: true, category: 'personal' },
  },
  {
    apiName: 'PersonalDispatchTask',
    description: '个人外部动作单关联个人待办',
    from: { type: 'PersonalExternalDispatch', name: 'personalTask', cardinality: 'one' },
    to: { type: 'PersonalTask', name: 'externalDispatches', cardinality: 'many' },
    typeClasses: [{ kind: 'domain', name: 'personal' }],
    renderHints: { prominent: true, category: 'personal' },
  },
];

export const businessLinkTypeNames = links.map(l => l.apiName);

const operations = [
  ['RecordPersonalSchedule', '幂等登记或改期私人行程（严格拒绝 [公司] 行程进入个人本体）', {
    dedupeKey: key,
    name: text,
    eventKind: personalScheduleKind,
    startAt: timestamp,
    endAt: timestamp,
    location: text,
    notes: longText,
    sourceChannel,
    status: choices('tentative', 'confirmed', 'synced', 'cancelled'),
    externalCalendarProvider: calendarProvider,
    externalCalendarEventId: id,
    calendarSyncState,
  }, ['endAt', 'location', 'notes', 'status', 'externalCalendarProvider', 'externalCalendarEventId', 'calendarSyncState'], {}],

  ['MarkPersonalScheduleSynced', '回写私人行程同步到外部日历的 event_id', {
    scheduleEvent: ref('PersonalScheduleEvent'),
    expectedRevision: revision,
    externalCalendarProvider: calendarProvider,
    externalCalendarEventId: id,
    calendarSyncState: choices('synced', 'skipped', 'failed', 'cancelled'),
  }, ['externalCalendarEventId', 'calendarSyncState'], { scheduleEvent: 'PersonalScheduleEvent' }],

  ['UpdatePersonalScheduleStatus', '按合法状态机更新私人行程状态（含取消/完成）', {
    scheduleEvent: ref('PersonalScheduleEvent'),
    expectedRevision: revision,
    status: personalScheduleStatus,
    notes: longText,
  }, ['notes'], { scheduleEvent: 'PersonalScheduleEvent' }],

  ['RecordPersonalTask', '登记个人待办任务', {
    dedupeKey: key,
    name: text,
    dueAt: timestamp,
    notes: longText,
    externalTaskId: id,
  }, ['dueAt', 'notes', 'externalTaskId'], {}],

  ['UpdatePersonalTaskStatus', '更新个人待办任务状态', {
    personalTask: ref('PersonalTask'),
    expectedRevision: revision,
    status: personalTaskStatus,
    externalTaskId: id,
    notes: longText,
  }, ['externalTaskId', 'notes'], { personalTask: 'PersonalTask' }],

  ['RequestPersonalSelfAction', 'Tier 1 个人自控外部动作（本人无外邀日历增/改/删、飞书任务、邮件草稿、文档/目录），提交即进入 PersonalLife action_effects 事务出盒由 personal-life.indexer 自动执行', {
    dedupeKey: key,
    name: text,
    connector: externalConnector,
    operation: externalOperation,
    targetSummary: text,
    payloadJson: longText,
    scheduleEvent: ref('PersonalScheduleEvent'),
    personalTask: ref('PersonalTask'),
  }, ['scheduleEvent', 'personalTask'], {}],

  ['StagePersonalExternalDispatch', 'Tier 2 个人高风险对外动作起草（发飞书消息、发邮件、外邀参会人、对外共享），严禁直接触发外部副作用，须人工审批放行', {
    dedupeKey: key,
    name: text,
    connector: externalConnector,
    operation: externalOperation,
    targetSummary: text,
    payloadJson: longText,
    scheduleEvent: ref('PersonalScheduleEvent'),
    personalTask: ref('PersonalTask'),
  }, ['scheduleEvent', 'personalTask'], {}],

  ['ApprovePersonalExternalDispatch', '人工批准待审阅的个人 Tier 2 外部动作单（pending_approval -> approved）', {
    dispatch: ref('PersonalExternalDispatch'),
    expectedRevision: revision,
    approvalNote: text,
  }, ['approvalNote'], { dispatch: 'PersonalExternalDispatch' }],

  ['RejectPersonalExternalDispatch', '人工驳回待审阅的个人 Tier 2 外部动作单', {
    dispatch: ref('PersonalExternalDispatch'),
    expectedRevision: revision,
    approvalNote: text,
  }, [], { dispatch: 'PersonalExternalDispatch' }],

  ['ExecuteApprovedPersonalDispatch', '将已获人工批准（approved）的个人 Tier 2 外部动作单写入 PersonalLife action_effects 事务出盒交由 indexer 执行', {
    dispatch: ref('PersonalExternalDispatch'),
    expectedRevision: revision,
  }, [], { dispatch: 'PersonalExternalDispatch' }],

  ['RecordPersonalDispatchReceipt', '回写个人外部动作单由 Foundry indexer 执行完成后的外部资源 ID 与回执', {
    dispatch: ref('PersonalExternalDispatch'),
    expectedRevision: revision,
    status: choices('dispatched', 'failed'),
    externalResourceId: id,
    dispatchReceipt: text,
  }, ['externalResourceId', 'dispatchReceipt'], { dispatch: 'PersonalExternalDispatch' }],
];

const guards = {
  UpdatePersonalScheduleStatus: {
    apiName: 'CanUpdatePersonalScheduleStatus',
    description: '校验私人行程状态跃迁合法性',
    parameters: record({ scheduleEvent: ref('PersonalScheduleEvent'), status: personalScheduleStatus }),
    message: '私人行程状态跃迁不合法',
  },
  ApprovePersonalExternalDispatch: {
    apiName: 'CanApprovePersonalExternalDispatch',
    description: '仅 pending_approval 状态的个人外部动作单可批准',
    parameters: record({ dispatch: ref('PersonalExternalDispatch') }),
    message: '仅 pending_approval 状态可批准',
  },
  RejectPersonalExternalDispatch: {
    apiName: 'CanRejectPersonalExternalDispatch',
    description: '仅 draft 或 pending_approval 状态的个人外部动作单可驳回',
    parameters: record({ dispatch: ref('PersonalExternalDispatch') }),
    message: '仅 draft 或 pending_approval 状态可驳回',
  },
  ExecuteApprovedPersonalDispatch: {
    apiName: 'CanExecuteApprovedPersonalDispatch',
    description: '仅已获批准（approved）的个人外部动作单可执行',
    parameters: record({ dispatch: ref('PersonalExternalDispatch') }),
    message: '外部动作单尚未获批准（须为 approved）',
  },
};

const personalScheduleItem = record({
  id,
  ref: ref('PersonalScheduleEvent'),
  name: text,
  eventKind: personalScheduleKind,
  status: personalScheduleStatus,
  startAt: timestamp,
  endAt: nullableText,
  location: nullableText,
  notes: nullableText,
  sourceChannel,
  externalCalendarProvider: nullableText,
  externalCalendarEventId: nullableText,
  calendarSyncState,
  dedupeKey: key,
  revision,
});

const personalTaskItem = record({
  id,
  ref: ref('PersonalTask'),
  name: text,
  status: personalTaskStatus,
  dueAt: nullableText,
  notes: nullableText,
  externalTaskId: nullableText,
  dedupeKey: key,
  revision,
});

const personalDispatchItem = record({
  id,
  ref: ref('PersonalExternalDispatch'),
  name: text,
  connector: externalConnector,
  operation: externalOperation,
  governanceTier,
  status: dispatchStatus,
  targetSummary: text,
  payloadJson: longText,
  externalResourceId: nullableText,
  approvalNote: nullableText,
  dispatchReceipt: nullableText,
  dedupeKey: key,
  scheduleEventId: nullableText,
  scheduleEventRef: nullableRef('PersonalScheduleEvent'),
  personalTaskId: nullableText,
  personalTaskRef: nullableRef('PersonalTask'),
  recordedAt: nullableText,
  updatedAt: nullableText,
  revision,
});

const readQueries = [
  {
    apiName: 'ListPersonalSchedules',
    description: '查询个人本体中的私人行程清单与外部日历同步状态',
    parameters: record({
      status: personalScheduleStatus,
      includeCancelled: bool,
    }, ['status', 'includeCancelled']),
    returns: record({
      count: { type: 'integer', minimum: 0 },
      items: { type: 'array', items: personalScheduleItem },
    }),
    edits: false,
  },
  {
    apiName: 'ListPersonalTasks',
    description: '查询个人待办任务清单',
    parameters: record({ status: personalTaskStatus }, ['status']),
    returns: record({
      count: { type: 'integer', minimum: 0 },
      items: { type: 'array', items: personalTaskItem },
    }),
    edits: false,
  },
  {
    apiName: 'ListPersonalExternalDispatches',
    description: '查询个人侧飞书/GWS 外部动作审计单',
    parameters: record({
      connector: externalConnector,
      governanceTier,
      status: dispatchStatus,
    }, ['connector', 'governanceTier', 'status']),
    returns: record({
      count: { type: 'integer', minimum: 0 },
      pendingApprovalCount: { type: 'integer', minimum: 0 },
      queuedCount: { type: 'integer', minimum: 0 },
      dispatchedCount: { type: 'integer', minimum: 0 },
      items: { type: 'array', items: personalDispatchItem },
    }),
    edits: false,
  },
];

export const personalScheduleMachinery = {
  states: personalScheduleStatus.enum.map(name => ({
    name,
    ...(PERSONAL_SCHEDULE_TERMINAL_STATUSES.has(name)
      ? { terminal: true }
      : { dwellSeconds: name === 'synced' ? 604800 : 86400 }),
  })),
  transitions: [
    { from: null, to: 'tentative', action: 'RecordPersonalSchedule' },
    { from: null, to: 'confirmed', action: 'RecordPersonalSchedule' },
    { from: null, to: 'synced', action: 'RecordPersonalSchedule' },
    { from: null, to: 'cancelled', action: 'RecordPersonalSchedule' },
    { from: 'tentative', to: 'synced', action: 'MarkPersonalScheduleSynced', execution: { subject: 'scheduleEvent' } },
    { from: 'confirmed', to: 'synced', action: 'MarkPersonalScheduleSynced', execution: { subject: 'scheduleEvent' } },
    ...[...PERSONAL_SCHEDULE_LEGAL_TRANSITIONS.entries()].flatMap(([from, targets]) =>
      [...targets].map(to => ({
        from,
        to,
        action: 'UpdatePersonalScheduleStatus',
        execution: { subject: 'scheduleEvent' },
      })),
    ),
  ],
  metrics: {
    node: {
      label: '私人行程数量',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '项',
      colors: [{ min: 0, color: 'green' }, { min: 10, color: 'amber' }, { min: 25, color: 'red' }],
    },
    edge: {
      label: '行程状态流转',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '次',
      colors: [{ min: 0, color: 'green' }, { min: 5, color: 'amber' }, { min: 15, color: 'red' }],
    },
  },
};

export const personalTaskMachinery = {
  states: personalTaskStatus.enum.map(name => ({
    name,
    ...(PERSONAL_TASK_TERMINAL_STATUSES.has(name) ? { terminal: true } : { dwellSeconds: 604800 }),
  })),
  transitions: [
    { from: null, to: 'open', action: 'RecordPersonalTask' },
    { from: 'open', to: 'in_progress', action: 'UpdatePersonalTaskStatus', execution: { subject: 'personalTask' } },
    { from: 'open', to: 'completed', action: 'UpdatePersonalTaskStatus', execution: { subject: 'personalTask' } },
    { from: 'open', to: 'cancelled', action: 'UpdatePersonalTaskStatus', execution: { subject: 'personalTask' } },
    { from: 'in_progress', to: 'completed', action: 'UpdatePersonalTaskStatus', execution: { subject: 'personalTask' } },
    { from: 'in_progress', to: 'cancelled', action: 'UpdatePersonalTaskStatus', execution: { subject: 'personalTask' } },
  ],
  metrics: {
    node: {
      label: '个人待办数量',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '项',
      colors: [{ min: 0, color: 'green' }, { min: 8, color: 'amber' }, { min: 20, color: 'red' }],
    },
    edge: {
      label: '待办状态流转',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '次',
      colors: [{ min: 0, color: 'green' }, { min: 5, color: 'amber' }, { min: 15, color: 'red' }],
    },
  },
};

export const personalDispatchMachinery = {
  states: dispatchStatus.enum.map(name => ({
    name,
    ...(PERSONAL_DISPATCH_TERMINAL_STATUSES.has(name)
      ? { terminal: true }
      : { dwellSeconds: name === 'pending_approval' ? 86400 : 1800 }),
  })),
  transitions: [
    { from: null, to: 'queued', action: 'RequestPersonalSelfAction' },
    { from: null, to: 'pending_approval', action: 'StagePersonalExternalDispatch' },
    { from: 'pending_approval', to: 'approved', action: 'ApprovePersonalExternalDispatch', execution: { subject: 'dispatch' } },
    { from: 'pending_approval', to: 'rejected', action: 'RejectPersonalExternalDispatch', execution: { subject: 'dispatch' } },
    { from: 'draft', to: 'rejected', action: 'RejectPersonalExternalDispatch', execution: { subject: 'dispatch' } },
    { from: 'approved', to: 'queued', action: 'ExecuteApprovedPersonalDispatch', execution: { subject: 'dispatch' } },
    { from: 'queued', to: 'dispatched', action: 'RecordPersonalDispatchReceipt', execution: { subject: 'dispatch' } },
    { from: 'queued', to: 'failed', action: 'RecordPersonalDispatchReceipt', execution: { subject: 'dispatch' } },
  ],
  metrics: {
    node: {
      label: '个人外部动作数',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '次',
      colors: [{ min: 0, color: 'green' }, { min: 5, color: 'amber' }, { min: 15, color: 'red' }],
    },
    edge: {
      label: '外部动作流转',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '次',
      colors: [{ min: 0, color: 'green' }, { min: 5, color: 'amber' }, { min: 15, color: 'red' }],
    },
  },
};

export const scenarioMergeAction = {
  apiName: 'MergeScenarioProposal',
  description: '将已审阅批准的个人 Scenario 提案原子合并至 PersonalLife 实时账本',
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
  rules: [{
    op: 'applyScenario',
    scenario: { parameter: 'scenarioId' },
    expectedRevision: { parameter: 'expectedRevision' },
    objectTypes: businessObjectTypeNames,
    linkTypes: businessLinkTypeNames,
  }],
  result: { type: 'OntologyScenario', id: { parameter: 'scenarioId' } },
};

export const ontology = {
  id: 'PersonalLife',
  version: '0.1.0',
  sharedProperties,
  typeGroups,
  objectTypes: objects,
  interfaceTypes,
  linkTypes: links,
  dataSources: [],
  functionTypes: [
    ...operations.map(([apiName, description, fields, optional = []]) => ({
      apiName,
      description,
      parameters: record(fields, optional),
      returns: ref(),
      edits: true,
      typeClasses: [{ kind: 'function-kind', name: 'action-mutation' }],
      renderHints: { category: 'mutation' },
    })),
    ...Object.values(guards).map(({ apiName, description, parameters }) => ({
      apiName,
      description,
      parameters,
      returns: bool,
      edits: false,
      typeClasses: [{ kind: 'function-kind', name: 'submission-guard' }],
      renderHints: { category: 'guard' },
    })),
    ...readQueries.map(fn => ({
      ...fn,
      edits: false,
      typeClasses: [{ kind: 'function-kind', name: 'read-query' }],
      renderHints: { prominent: true, category: 'query' },
    })),
  ],
  actionTypes: operations.map(([apiName, description, fields, optional = [], objectParameters = {}]) => {
    const guard = guards[apiName];
    return {
      apiName,
      description,
      parameters: record(fields, optional),
      objectParameters,
      submissionCriteria: guard
        ? [{
            function: guard.apiName,
            arguments: Object.fromEntries(
              Object.keys(guard.parameters.properties).map(name => [name, { parameter: name }]),
            ),
            message: guard.message,
          }]
        : [],
      function: apiName,
      typeClasses: [{ kind: 'domain', name: 'personal' }],
      renderHints: { prominent: true, category: 'personal' },
    };
  }),
};
