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
const stringArray = { type: 'array', items: { type: 'string', minLength: 1, maxLength: 200 }, maxItems: 30 };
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
const sourceChannel = choices(
  'wechat',
  'feishu_im',
  'feishu_mail',
  'gmail',
  'sms',
  'phone_notif',
  'feishu_calendar',
  'hermes_migration',
  'quark_tracker',
  'manual',
);

const personalTaskStatus = choices('open', 'in_progress', 'completed', 'cancelled');

const contactRelationship = choices(
  'self',
  'partner',
  'family',
  'close_friend',
  'friend',
  'pet_buddy',
  'hobby_buddy',
  'service_provider',
  'acquaintance',
);

const contactConnectionType = choices(
  'partner',
  'family',
  'introduced_by',
  'close_friend',
  'friend',
  'hobby_buddy',
  'pet_buddy',
  'coach_student',
  'service_for',
  'same_circle',
  'colleague_past',
);

const circleCategory = choices(
  'muay_thai_fitness',
  'dog_walking',
  'camping_outdoor',
  'skiing_surf_dive',
  'social_dining',
  'investing_hobby',
  'home_community',
  'other',
);
const circleStatus = choices('active', 'occasional', 'archived');
const circleMemberRole = choices('owner', 'organizer', 'coach', 'member');
const participantRole = choices('host', 'companion', 'coach', 'vendor', 'invited');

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
  'self_notify',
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
const dateMeta = (group, prominent = true) => ({
  typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
  format: { kind: 'date', locale: 'zh-CN' },
  renderHints: { prominent, group },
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

// 4 Core Personal CRM & Schedule Object Types + 1 External Governance Infrastructure Type
const objects = [
  // 1. PersonalContact (CRM Core: Self + Family/Friends/Buddies/Service Providers)
  object(
    'PersonalContact',
    '人物档案（个人CRM）',
    '个人 CRM 核心实体（本人、伴侣、家人、好友、兴趣/宠物搭子、生活服务对接人），物理隔离于公司 CRM；个人偏好、习惯、宠物照护与兴趣追剧偏好均作为人物属性而非膨胀为独立类',
    {
      isSelf: prop('是否为本人主档案', bool, true, { renderHints: { group: 'social' } }),
      relationship: prop('与本人的关系定位', contactRelationship, true, statusMeta('social', true)),
      tags: prop('兴趣与身份标签（如泰拳、狗友、露营、滑雪、追剧、地暖维保等）', stringArray, false, { renderHints: { prominent: true, group: 'social' } }),
      aliases: prop('昵称或别名', stringArray, false, { renderHints: { group: 'social' } }),
      wechatHandle: prop('微信标识或备注名', text, false, { renderHints: { group: 'social' } }),
      interactionSummary: prop('近期互动摘要', longText, false, { renderHints: { prominent: true, group: 'social' } }),
      preferences: prop('个人偏好、习惯规则、宠物照护或追剧/饮食口味等常驻属性', longText, false, { renderHints: { group: 'social' } }),
      lastContactedAt: prop('最近联系时间', timestamp, false, dateMeta('social', false)),
      notes: prop('补充备注', longText, false, { renderHints: { group: 'social' } }),
      sourceChannel: prop('来源渠道', sourceChannel, true, statusMeta('provenance', false)),
      dedupeKey: prop('幂等去重稳定键', key, true, { renderHints: { group: 'provenance' } }),
      ...provenanceProps,
    },
    {
      typeClasses: [{ kind: 'domain', name: 'personal' }],
      renderHints: { prominent: true, group: 'crm', icon: 'user' },
    },
  ),

  // 2. PersonalCircle (Real Communities / WeChat Groups ONLY — never abstract tags)
  object(
    'PersonalCircle',
    '生活圈子',
    '真实存在的生活社群、俱乐部与活跃微信群（如泰拳馆群、露营群、遛狗群、VIP聚会群），不收录抽象标签',
    {
      category: prop('圈子分类', circleCategory, true, statusMeta('social', true)),
      channel: prop('所在平台渠道', sourceChannel, true, statusMeta('social', false)),
      chatRef: prop('群聊或社群标识', text, false, { renderHints: { group: 'social' } }),
      description: prop('圈子定位与活动摘要', longText, false, { renderHints: { prominent: true, group: 'social' } }),
      activeStatus: prop('活跃状态', circleStatus, true, statusMeta('social', true)),
      notes: prop('备注说明', longText, false, { renderHints: { group: 'social' } }),
      dedupeKey: prop('幂等去重稳定键', key, true, { renderHints: { group: 'provenance' } }),
      ...provenanceProps,
    },
    {
      typeClasses: [{ kind: 'domain', name: 'personal' }],
      renderHints: { prominent: true, group: 'crm', icon: 'users' },
    },
  ),

  // 3. PersonalScheduleEvent (Unified Personal Timeline)
  object(
    'PersonalScheduleEvent',
    '私人行程',
    '统一私人行程与生活活动时间轴（聚会、赛事、演唱会、约练、理疗、露营旅行、师傅上门服务等），通过多对多关系边关联所有同行人与所属圈子',
    {
      eventKind: prop('私人行程分类', personalScheduleKind, true, statusMeta('schedule', true)),
      status: prop('私人行程状态', personalScheduleStatus, true, statusMeta('schedule', true)),
      startAt: prop('开始时间（ISO-8601）', timestamp, true, dateMeta('schedule', true)),
      endAt: prop('结束时间（ISO-8601）', timestamp, false, dateMeta('schedule', true)),
      location: prop('地点或场馆', text, false, { renderHints: { prominent: true, group: 'schedule' } }),
      notes: prop('行程备注、预算/票务或取消原因', longText, false, { renderHints: { prominent: true, group: 'schedule' } }),
      sourceChannel: prop('来源渠道', sourceChannel, true, statusMeta('provenance', false)),
      externalCalendarProvider: prop('同步外部日历提供方', calendarProvider, false, statusMeta('calendar', false)),
      externalCalendarEventId: prop('外部日历事件 ID', id, false, { renderHints: { group: 'calendar' } }),
      calendarSyncState: prop('日历同步状态', calendarSyncState, true, statusMeta('calendar', true)),
      dedupeKey: prop('去重稳定键', key, true, { renderHints: { group: 'provenance' } }),
      ...provenanceProps,
    },
    {
      typeClasses: [{ kind: 'domain', name: 'personal' }, { kind: 'lifecycle', name: 'machinery-managed' }],
      renderHints: { prominent: true, group: 'schedule', icon: 'calendar' },
    },
  ),

  // 4. PersonalTask (Actionable One-Off Personal Tasks ONLY)
  object(
    'PersonalTask',
    '个人待办',
    '具备明确完成/取消生命周期的一次性个人待办事项（可关联人物与对应行程，不混入长期习惯或规则属性）',
    {
      status: prop('任务状态', personalTaskStatus, true, statusMeta('task', true)),
      dueAt: prop('截止时间', timestamp, false, dateMeta('task', true)),
      notes: prop('任务详情', longText, false, { renderHints: { group: 'task' } }),
      externalTaskId: prop('飞书任务 GUID', id, false, { renderHints: { group: 'external' } }),
      dedupeKey: prop('任务去重键', key, true, { renderHints: { group: 'provenance' } }),
      ...provenanceProps,
    },
    {
      typeClasses: [{ kind: 'domain', name: 'personal' }, { kind: 'lifecycle', name: 'machinery-managed' }],
      renderHints: { prominent: true, group: 'schedule', icon: 'check' },
    },
  ),

  // 5. PersonalExternalDispatch (Governance Infrastructure for Feishu/GWS action_effects)
  object(
    'PersonalExternalDispatch',
    '个人外部受控动作单',
    '底层治理执行单：个人侧飞书/GWS 外部动作分级治理审计单（Tier 1 本人自控日历/任务/草稿/自提醒自动执行；Tier 2 对外发信/外邀/共享须人工批准后经 action_effects 执行）',
    {
      connector: prop('外部连接器类型', externalConnector, true, statusMeta('external', true)),
      operation: prop('外部动作操作类型', externalOperation, true, statusMeta('external', true)),
      governanceTier: prop('治理分级', governanceTier, true, statusMeta('governance', true)),
      status: prop('执行状态', dispatchStatus, true, statusMeta('external', true)),
      targetSummary: prop('目标摘要', text, true, { renderHints: { prominent: true, group: 'external' } }),
      payloadJson: prop('结构化外部载荷 JSON', longText, true, { renderHints: { group: 'external' } }),
      externalResourceId: prop('外部返回资源 ID', id, false, { renderHints: { prominent: true, group: 'external' } }),
      approvalNote: prop('审批或驳回说明', text, false, { renderHints: { group: 'governance' } }),
      dispatchReceipt: prop('外部执行回执', longText, false, { renderHints: { group: 'external' } }),
      dedupeKey: prop('幂等去重稳定键', key, true, { renderHints: { group: 'provenance' } }),
      ...provenanceProps,
    },
    {
      typeClasses: [{ kind: 'domain', name: 'personal' }, { kind: 'lifecycle', name: 'machinery-managed' }],
      renderHints: { prominent: false, group: 'governance', icon: 'send' },
    },
  ),
];

export const businessObjectTypeNames = objects.map(o => o.apiName);

export const typeGroups = [
  {
    apiName: 'PersonalCRM',
    displayName: '个人 CRM 与人际圈子',
    description: '人物档案（含本人、亲友与对接人）、真实生活圈子及带语义属性的人际关系图谱',
    objectTypes: ['PersonalContact', 'PersonalCircle'],
  },
  {
    apiName: 'PersonalScheduleAndTasks',
    displayName: '私人行程与待办',
    description: '统一私人行程时间轴、一次性个人待办，关联同行人与所属圈子',
    objectTypes: ['PersonalScheduleEvent', 'PersonalTask'],
  },
  {
    apiName: 'PersonalGovernanceInfra',
    displayName: '外部动作治理基础设施',
    description: '飞书/GWS 外部动作与本人自提醒（self_notify）的分级治理与事务执行单',
    objectTypes: ['PersonalExternalDispatch'],
  },
];

const link = (apiName, description, fromType, fromName, fromCard, toType, toName, toCard, properties = undefined) => ({
  apiName,
  description,
  from: { type: fromType, name: fromName, cardinality: fromCard },
  to: { type: toType, name: toName, cardinality: toCard },
  ...(properties ? { properties } : {}),
  typeClasses: [{ kind: 'domain', name: 'personal' }],
  renderHints: { prominent: true, category: 'personal' },
});

// Rich Property-Graph Links: Remembering HOW people connect to each other, circles, events & tasks!
const links = [
  link(
    'PersonalContactConnection',
    '人与人之间的个人关系网（记住谁和谁认识、谁引荐的谁、家人/搭子/服务关系）',
    'PersonalContact', 'connections', 'many',
    'PersonalContact', 'connectedBy', 'many',
    {
      relationType: prop('关系类型', contactConnectionType, true),
      context: prop('关系背景或认识来源说明', text, false),
    },
  ),
  link(
    'PersonalContactCircle',
    '人物归属真实生活圈子（含圈内角色）',
    'PersonalContact', 'circles', 'many',
    'PersonalCircle', 'members', 'many',
    {
      role: prop('圈内角色', circleMemberRole, false),
      note: prop('圈内备注', text, false),
    },
  ),
  link(
    'PersonalScheduleParticipant',
    '私人行程关联所有同行人/主办人/教练/服务方（多对多，带参与角色）',
    'PersonalScheduleEvent', 'participants', 'many',
    'PersonalContact', 'scheduleEvents', 'many',
    {
      role: prop('参与角色', participantRole, false),
    },
  ),
  link(
    'PersonalScheduleCircle',
    '私人行程关联所属生活圈子',
    'PersonalScheduleEvent', 'circle', 'one',
    'PersonalCircle', 'scheduleEvents', 'many',
  ),
  link(
    'PersonalTaskContact',
    '个人待办关联涉及人物（多对多）',
    'PersonalTask', 'contacts', 'many',
    'PersonalContact', 'tasks', 'many',
  ),
  link(
    'PersonalTaskSchedule',
    '个人待办绑定关联行程（如赛事/聚会对应的购票或准备待办，支持行程取消联动）',
    'PersonalTask', 'scheduleEvent', 'one',
    'PersonalScheduleEvent', 'tasks', 'many',
  ),
  link(
    'PersonalDispatchSchedule',
    '个人外部动作单关联私人行程',
    'PersonalExternalDispatch', 'scheduleEvent', 'one',
    'PersonalScheduleEvent', 'externalDispatches', 'many',
  ),
  link(
    'PersonalDispatchTask',
    '个人外部动作单关联个人待办',
    'PersonalExternalDispatch', 'personalTask', 'one',
    'PersonalTask', 'externalDispatches', 'many',
  ),
];

export const businessLinkTypeNames = links.map(l => l.apiName);

const participantInputSchema = record({
  contact: ref('PersonalContact'),
  role: participantRole,
}, ['role']);

const circleMembershipInputSchema = record({
  circle: ref('PersonalCircle'),
  role: circleMemberRole,
  note: text,
}, ['role', 'note']);

const operations = [
  // CRM & Relationship Graph Actions
  ['UpsertPersonalContact', '建档或更新个人 CRM 人物档案（支持本人 isSelf、兴趣标签、偏好与圈子归属）', {
    dedupeKey: key,
    name: text,
    isSelf: bool,
    relationship: contactRelationship,
    tags: stringArray,
    aliases: stringArray,
    wechatHandle: text,
    interactionSummary: longText,
    preferences: longText,
    lastContactedAt: timestamp,
    notes: longText,
    sourceChannel,
    circles: { type: 'array', items: ref('PersonalCircle'), maxItems: 20 },
    circleMemberships: { type: 'array', items: circleMembershipInputSchema, maxItems: 20 },
  }, ['isSelf', 'tags', 'aliases', 'wechatHandle', 'interactionSummary', 'preferences', 'lastContactedAt', 'notes', 'circles', 'circleMemberships'], {}],

  ['UpsertPersonalCircle', '建档或更新真实生活社群与微信群圈子', {
    dedupeKey: key,
    name: text,
    category: circleCategory,
    channel: sourceChannel,
    chatRef: text,
    description: longText,
    activeStatus: circleStatus,
    notes: longText,
  }, ['chatRef', 'description', 'activeStatus', 'notes'], {}],

  ['LinkPersonalContacts', '建立或更新人与人之间的带属性关系边（记住谁介绍谁、家人、搭子、服务关系）', {
    fromContact: ref('PersonalContact'),
    toContact: ref('PersonalContact'),
    relationType: contactConnectionType,
    context: text,
  }, ['context'], { fromContact: 'PersonalContact', toContact: 'PersonalContact' }],

  ['LinkContactToCircle', '将人物关联到真实生活圈子并标注圈内角色', {
    contact: ref('PersonalContact'),
    circle: ref('PersonalCircle'),
    role: circleMemberRole,
    note: text,
  }, ['role', 'note'], { contact: 'PersonalContact', circle: 'PersonalCircle' }],

  // Schedule & Task Actions
  ['RecordPersonalSchedule', '幂等登记或改期私人行程（支持多同行人与圈子关联，严格拒绝 [公司] 行程进入个人本体）', {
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
    companion: ref('PersonalContact'),
    participants: { type: 'array', items: participantInputSchema, maxItems: 30 },
    circle: ref('PersonalCircle'),
  }, ['endAt', 'location', 'notes', 'status', 'externalCalendarProvider', 'externalCalendarEventId', 'calendarSyncState', 'companion', 'participants', 'circle'], {}],

  ['LinkScheduleParticipant', '为既有私人行程追加或更新同行人/主办人/教练/服务方', {
    scheduleEvent: ref('PersonalScheduleEvent'),
    contact: ref('PersonalContact'),
    role: participantRole,
  }, ['role'], { scheduleEvent: 'PersonalScheduleEvent', contact: 'PersonalContact' }],

  ['MarkPersonalScheduleSynced', '回写私人行程同步到外部日历的 event_id', {
    scheduleEvent: ref('PersonalScheduleEvent'),
    expectedRevision: revision,
    externalCalendarProvider: calendarProvider,
    externalCalendarEventId: id,
    calendarSyncState: choices('synced', 'skipped', 'failed', 'cancelled'),
  }, ['externalCalendarEventId', 'calendarSyncState'], { scheduleEvent: 'PersonalScheduleEvent' }],

  ['UpdatePersonalScheduleStatus', '按合法状态机更新私人行程状态（含取消/完成，支持可选级联取消关联未完成待办）', {
    scheduleEvent: ref('PersonalScheduleEvent'),
    expectedRevision: revision,
    status: personalScheduleStatus,
    notes: longText,
    cascadeCancelTasks: bool,
  }, ['notes', 'cascadeCancelTasks'], { scheduleEvent: 'PersonalScheduleEvent' }],

  ['RecordPersonalTask', '登记一次性个人待办任务（可关联多位人物与对应行程）', {
    dedupeKey: key,
    name: text,
    dueAt: timestamp,
    notes: longText,
    externalTaskId: id,
    contact: ref('PersonalContact'),
    contacts: { type: 'array', items: ref('PersonalContact'), maxItems: 20 },
    scheduleEvent: ref('PersonalScheduleEvent'),
  }, ['dueAt', 'notes', 'externalTaskId', 'contact', 'contacts', 'scheduleEvent'], {}],

  ['UpdatePersonalTaskStatus', '更新个人待办状态', {
    personalTask: ref('PersonalTask'),
    expectedRevision: revision,
    status: personalTaskStatus,
    externalTaskId: id,
    notes: longText,
  }, ['externalTaskId', 'notes'], { personalTask: 'PersonalTask' }],

  // Governed External Dispatch Actions (Feishu / GWS via Foundry action_effects)
  ['RequestPersonalSelfAction', '个人 Tier 1 低风险外部写操作直通车（本人日历/任务/草稿/本人自提醒 self_notify）', {
    dedupeKey: key,
    name: text,
    connector: externalConnector,
    operation: externalOperation,
    targetSummary: text,
    payloadJson: longText,
    scheduleEvent: ref('PersonalScheduleEvent'),
    personalTask: ref('PersonalTask'),
  }, ['scheduleEvent', 'personalTask'], {}],

  ['StagePersonalExternalDispatch', '个人 Tier 2 高风险对外动作暂存待人工审批', {
    dedupeKey: key,
    name: text,
    connector: externalConnector,
    operation: externalOperation,
    targetSummary: text,
    payloadJson: longText,
    scheduleEvent: ref('PersonalScheduleEvent'),
    personalTask: ref('PersonalTask'),
  }, ['scheduleEvent', 'personalTask'], {}],

  ['ApprovePersonalExternalDispatch', '批准个人 Tier 2 外部动作单', {
    dispatch: ref('PersonalExternalDispatch'),
    expectedRevision: revision,
    approvalNote: text,
  }, ['approvalNote'], { dispatch: 'PersonalExternalDispatch' }],

  ['RejectPersonalExternalDispatch', '驳回个人 Tier 2 外部动作单', {
    dispatch: ref('PersonalExternalDispatch'),
    expectedRevision: revision,
    approvalNote: text,
  }, [], { dispatch: 'PersonalExternalDispatch' }],

  ['ExecuteApprovedPersonalDispatch', '将已批准个人外部动作单写入事务性 action_effects Outbox', {
    dispatch: ref('PersonalExternalDispatch'),
    expectedRevision: revision,
  }, [], { dispatch: 'PersonalExternalDispatch' }],

  ['RecordPersonalDispatchReceipt', '回写个人外部动作单执行凭据并自动对账关联日程/任务', {
    dispatch: ref('PersonalExternalDispatch'),
    expectedRevision: revision,
    status: choices('dispatched', 'failed'),
    externalResourceId: id,
    dispatchReceipt: longText,
  }, ['externalResourceId', 'dispatchReceipt'], { dispatch: 'PersonalExternalDispatch' }],
];

const guards = [
  ['CanUpdatePersonalScheduleStatus', '检查私人行程状态机是否允许该状态流转', {
    scheduleEvent: ref('PersonalScheduleEvent'),
    status: personalScheduleStatus,
  }, ['scheduleEvent', 'status']],
  ['CanApprovePersonalExternalDispatch', '检查个人外部动作单是否处于待审批状态', {
    dispatch: ref('PersonalExternalDispatch'),
  }, ['dispatch']],
  ['CanRejectPersonalExternalDispatch', '检查个人外部动作单是否允许驳回', {
    dispatch: ref('PersonalExternalDispatch'),
  }, ['dispatch']],
  ['CanExecuteApprovedPersonalDispatch', '检查个人外部动作单是否已获批可执行', {
    dispatch: ref('PersonalExternalDispatch'),
  }, ['dispatch']],
];

const actionGuards = {
  UpdatePersonalScheduleStatus: { fn: 'CanUpdatePersonalScheduleStatus', params: ['scheduleEvent', 'status'], message: '私人行程状态流转不符合合法状态机' },
  ApprovePersonalExternalDispatch: { fn: 'CanApprovePersonalExternalDispatch', params: ['dispatch'], message: '仅待审批的个人外部动作单允许批准' },
  RejectPersonalExternalDispatch: { fn: 'CanRejectPersonalExternalDispatch', params: ['dispatch'], message: '仅待审批或草稿态个人外部动作单允许驳回' },
  ExecuteApprovedPersonalDispatch: { fn: 'CanExecuteApprovedPersonalDispatch', params: ['dispatch'], message: '仅已批准的个人外部动作单允许入队执行' },
};

const actionTypes = operations.map(([apiName, description, props, optional, objectParameters]) => {
  const guard = actionGuards[apiName];
  return {
    apiName,
    description,
    typeClasses: [{ kind: 'domain', name: 'personal' }],
    renderHints: { prominent: true, category: 'personal' },
    parameters: record(props, optional),
    objectParameters,
    submissionCriteria: guard
      ? [{
          function: guard.fn,
          arguments: Object.fromEntries(guard.params.map(p => [p, { parameter: p }])),
          message: guard.message,
        }]
      : [],
    function: apiName,
  };
});

export const businessActionTypeNames = actionTypes.map(a => a.apiName);

const participantSummary = record({
  id,
  name: text,
  relationship: contactRelationship,
  role: nullableText,
});

const scheduleSummary = record({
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
  circleId: nullableText,
  circleName: nullableText,
  participants: { type: 'array', items: participantSummary },
  revision,
});

const taskSummary = record({
  id,
  ref: ref('PersonalTask'),
  name: text,
  status: personalTaskStatus,
  dueAt: nullableText,
  notes: nullableText,
  externalTaskId: nullableText,
  dedupeKey: key,
  scheduleEventId: nullableText,
  scheduleEventName: nullableText,
  scheduleEventStatus: nullableText,
  contactIds: { type: 'array', items: id },
  contactNames: { type: 'array', items: text },
  revision,
});

const contactSummary = record({
  id,
  ref: ref('PersonalContact'),
  name: text,
  isSelf: bool,
  relationship: contactRelationship,
  tags: { type: 'array', items: text },
  aliases: { type: 'array', items: text },
  wechatHandle: nullableText,
  interactionSummary: nullableText,
  preferences: nullableText,
  lastContactedAt: nullableText,
  notes: nullableText,
  sourceChannel,
  dedupeKey: key,
  revision,
});

const circleSummary = record({
  id,
  ref: ref('PersonalCircle'),
  name: text,
  category: circleCategory,
  channel: sourceChannel,
  chatRef: nullableText,
  description: nullableText,
  activeStatus: circleStatus,
  notes: nullableText,
  memberCount: { type: 'integer', minimum: 0 },
  dedupeKey: key,
  revision,
});

const dispatchSummary = record({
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

const readFunctions = [
  {
    apiName: 'ListPersonalContacts',
    description: '查询个人 CRM 人物档案（支持按关系、标签、关键词筛选）',
    parameters: record({
      relationship: contactRelationship,
      tag: text,
      search: text,
      includeSelf: bool,
    }, ['relationship', 'tag', 'search', 'includeSelf']),
    returns: record({
      count: { type: 'integer', minimum: 0 },
      items: { type: 'array', items: contactSummary },
    }),
    dependencies: { objectTypes: ['PersonalContact'] },
  },
  {
    apiName: 'ListPersonalCircles',
    description: '查询真实生活圈子及成员规模',
    parameters: record({
      category: circleCategory,
      activeStatus: circleStatus,
    }, ['category', 'activeStatus']),
    returns: record({
      count: { type: 'integer', minimum: 0 },
      items: { type: 'array', items: circleSummary },
    }),
    dependencies: { objectTypes: ['PersonalCircle', 'PersonalContact'], linkTypes: ['PersonalContactCircle'] },
  },
  {
    apiName: 'GetPersonalContactGraph',
    description: '查询某位人物的完整个人关系图谱（人与人关系边、所在圈子、共同行程与关联待办）',
    parameters: record({
      contact: ref('PersonalContact'),
      nameQuery: text,
    }, ['contact', 'nameQuery']),
    returns: record({
      found: bool,
      contact: { anyOf: [contactSummary, { type: 'null' }] },
      connections: {
        type: 'array',
        items: record({
          direction: choices('outgoing', 'incoming'),
          otherId: id,
          otherName: text,
          otherRelationship: contactRelationship,
          relationType: contactConnectionType,
          context: nullableText,
        }),
      },
      circles: {
        type: 'array',
        items: record({
          id,
          name: text,
          category: circleCategory,
          role: nullableText,
          note: nullableText,
        }),
      },
      scheduleEvents: {
        type: 'array',
        items: record({
          id,
          name: text,
          status: personalScheduleStatus,
          startAt: timestamp,
          location: nullableText,
          role: nullableText,
        }),
      },
      tasks: {
        type: 'array',
        items: record({
          id,
          name: text,
          status: personalTaskStatus,
          dueAt: nullableText,
        }),
      },
    }),
    dependencies: {
      objectTypes: ['PersonalContact', 'PersonalCircle', 'PersonalScheduleEvent', 'PersonalTask'],
      linkTypes: ['PersonalContactConnection', 'PersonalContactCircle', 'PersonalScheduleParticipant', 'PersonalTaskContact'],
    },
  },
  {
    apiName: 'ListPersonalSchedules',
    description: '查询个人本体中的私人行程（含同行人与所属圈子）',
    parameters: record({
      status: personalScheduleStatus,
      includeCancelled: bool,
    }, ['status', 'includeCancelled']),
    returns: record({
      count: { type: 'integer', minimum: 0 },
      items: { type: 'array', items: scheduleSummary },
    }),
    dependencies: {
      objectTypes: ['PersonalScheduleEvent', 'PersonalContact', 'PersonalCircle'],
      linkTypes: ['PersonalScheduleParticipant', 'PersonalScheduleCircle'],
    },
  },
  {
    apiName: 'ListPersonalTasks',
    description: '查询个人本体中的个人待办（含关联人物与行程）',
    parameters: record({ status: personalTaskStatus }, ['status']),
    returns: record({
      count: { type: 'integer', minimum: 0 },
      items: { type: 'array', items: taskSummary },
    }),
    dependencies: {
      objectTypes: ['PersonalTask', 'PersonalContact', 'PersonalScheduleEvent'],
      linkTypes: ['PersonalTaskContact', 'PersonalTaskSchedule'],
    },
  },
  {
    apiName: 'ListPersonalExternalDispatches',
    description: '查询个人侧飞书/GWS 外部动作治理单',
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
      items: { type: 'array', items: dispatchSummary },
    }),
    dependencies: {
      objectTypes: ['PersonalExternalDispatch', 'PersonalScheduleEvent', 'PersonalTask'],
      linkTypes: ['PersonalDispatchSchedule', 'PersonalDispatchTask'],
    },
  },
  {
    apiName: 'GetPersonalLifeOverview',
    description: '获取精简版个人 CRM、关系图谱与行程待办全景摘要',
    parameters: record({}),
    returns: record({
      counts: record({
        contacts: { type: 'integer', minimum: 0 },
        circles: { type: 'integer', minimum: 0 },
        contactConnections: { type: 'integer', minimum: 0 },
        schedules: { type: 'integer', minimum: 0 },
        activeSchedules: { type: 'integer', minimum: 0 },
        tasks: { type: 'integer', minimum: 0 },
        openTasks: { type: 'integer', minimum: 0 },
        dispatches: { type: 'integer', minimum: 0 },
      }),
      pendingApprovalDispatches: { type: 'integer', minimum: 0 },
      selfProfileName: nullableText,
      selfPreferences: nullableText,
    }),
    dependencies: {
      objectTypes: ['PersonalContact', 'PersonalCircle', 'PersonalScheduleEvent', 'PersonalTask', 'PersonalExternalDispatch'],
      linkTypes: ['PersonalContactConnection'],
    },
  },
];

const functionTypes = [
  ...operations.map(([apiName, description, props, optional]) => ({
    apiName,
    description,
    parameters: record(props, optional),
    returns: ref(),
    edits: true,
    typeClasses: [{ kind: 'domain', name: 'personal' }],
    renderHints: { category: 'personal' },
  })),
  ...guards.map(([apiName, description, props, required]) => ({
    apiName,
    description,
    parameters: record(props, Object.keys(props).filter(k => !required.includes(k))),
    returns: bool,
    edits: false,
    typeClasses: [{ kind: 'domain', name: 'personal' }],
    renderHints: { category: 'governance' },
  })),
  ...readFunctions.map(fn => ({
    ...fn,
    edits: false,
    typeClasses: [{ kind: 'domain', name: 'personal' }],
    renderHints: { prominent: true, category: 'personal' },
  })),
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

export const personalScheduleMachinery = {
  states: personalScheduleStatus.enum.map(name => ({
    name,
    ...(PERSONAL_SCHEDULE_TERMINAL_STATUSES.has(name) ? { terminal: true } : { dwellSeconds: 86400 }),
  })),
  transitions: [
    { from: null, to: 'tentative', action: 'RecordPersonalSchedule' },
    { from: null, to: 'confirmed', action: 'RecordPersonalSchedule' },
    { from: null, to: 'synced', action: 'RecordPersonalSchedule' },
    { from: null, to: 'cancelled', action: 'RecordPersonalSchedule' },
    { from: 'tentative', to: 'confirmed', action: 'UpdatePersonalScheduleStatus', execution: { subject: 'scheduleEvent' } },
    { from: 'tentative', to: 'synced', action: 'MarkPersonalScheduleSynced', execution: { subject: 'scheduleEvent' } },
    { from: 'tentative', to: 'cancelled', action: 'UpdatePersonalScheduleStatus', execution: { subject: 'scheduleEvent' } },
    { from: 'confirmed', to: 'synced', action: 'MarkPersonalScheduleSynced', execution: { subject: 'scheduleEvent' } },
    { from: 'confirmed', to: 'completed', action: 'UpdatePersonalScheduleStatus', execution: { subject: 'scheduleEvent' } },
    { from: 'confirmed', to: 'cancelled', action: 'UpdatePersonalScheduleStatus', execution: { subject: 'scheduleEvent' } },
    { from: 'synced', to: 'completed', action: 'UpdatePersonalScheduleStatus', execution: { subject: 'scheduleEvent' } },
    { from: 'synced', to: 'cancelled', action: 'UpdatePersonalScheduleStatus', execution: { subject: 'scheduleEvent' } },
  ],
  metrics: simpleMetrics('私人行程数量', '私人行程流转', '场'),
};

export const personalTaskMachinery = {
  states: personalTaskStatus.enum.map(name => ({
    name,
    ...(PERSONAL_TASK_TERMINAL_STATUSES.has(name) ? { terminal: true } : { dwellSeconds: 259200 }),
  })),
  transitions: [
    { from: null, to: 'open', action: 'RecordPersonalTask' },
    { from: 'open', to: 'in_progress', action: 'UpdatePersonalTaskStatus', execution: { subject: 'personalTask' } },
    { from: 'open', to: 'completed', action: 'UpdatePersonalTaskStatus', execution: { subject: 'personalTask' } },
    { from: 'open', to: 'cancelled', action: 'UpdatePersonalTaskStatus', execution: { subject: 'personalTask' } },
    { from: 'in_progress', to: 'completed', action: 'UpdatePersonalTaskStatus', execution: { subject: 'personalTask' } },
    { from: 'in_progress', to: 'cancelled', action: 'UpdatePersonalTaskStatus', execution: { subject: 'personalTask' } },
  ],
  metrics: simpleMetrics('个人待办数量', '待办状态流转'),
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
  metrics: simpleMetrics('个人外部动作数', '外部动作流转', '次'),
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
  version: '0.3.0',
  sharedProperties,
  typeGroups,
  objectTypes: objects,
  interfaceTypes,
  linkTypes: links,
  dataSources: [],
  actionTypes,
  functionTypes,
};
