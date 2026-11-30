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
const nonNegInt = { type: 'integer', minimum: 0 };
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
const nullableBool = { type: ['boolean', 'null'] };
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
const terminalCommitmentStatus = choices('completed', 'cancelled');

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

// Privacy Classification Labels (Field-Level & Link-Property-Level Security!)
const CLS_PERSONAL_PII = { sensitivity: 'CONFIDENTIAL', compartments: ['PERSONAL_PII'] };
const CLS_PERSONAL_PRIVATE = { sensitivity: 'CONFIDENTIAL', compartments: ['PERSONAL_PRIVATE'] };

// ===========================================================================
// 1. ValueTypes (Strong Semantic Domain Primitives)
// ===========================================================================
export const valueTypes = [
  {
    apiName: 'WechatHandle',
    version: '1.0.0',
    description: '微信联系人备注名或 wxid 标识',
    schema: { type: 'string', minLength: 1, maxLength: 120 },
    typeClasses: [{ kind: 'identity', name: 'wechat-handle' }],
    classification: CLS_PERSONAL_PII,
  },
  {
    apiName: 'TagLabel',
    version: '1.0.0',
    description: '个人 CRM 兴趣、身份或场景标签',
    schema: { type: 'string', minLength: 1, maxLength: 60 },
    typeClasses: [{ kind: 'taxonomy', name: 'tag' }],
  },
  {
    apiName: 'IsoTimestamp',
    version: '1.0.0',
    description: '带时区的 ISO-8601 时间戳（默认东八区）',
    schema: timestamp,
    typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
  },
  {
    apiName: 'FeishuResourceId',
    version: '1.0.0',
    description: '飞书日历事件 ID、任务 GUID 或消息 ID',
    schema: id,
    typeClasses: [{ kind: 'external-id', name: 'feishu' }],
  },
];

// ===========================================================================
// 2. StructTypes (Structured Composite Attributes — NO Class Explosion!)
//    Foundry requires scalar fields inside structTypes.
// ===========================================================================
export const structTypes = [
  {
    apiName: 'LifestyleProfile',
    description: '挂在人物（PersonalContact）上的结构化生活方式属性包：习惯底线、宠物照护、追剧口味、场所偏好与运动爱好',
    fields: {
      personalRules: { type: 'string', minLength: 1, maxLength: 1200 },
      petCare: { type: 'string', minLength: 1, maxLength: 1200 },
      mediaTaste: { type: 'string', minLength: 1, maxLength: 1200 },
      spotPrefs: { type: 'string', minLength: 1, maxLength: 1200 },
      hobbies: { type: 'string', minLength: 1, maxLength: 1200 },
    },
    required: [],
    mainField: 'hobbies',
    typeClasses: [{ kind: 'domain', name: 'personal-lifestyle-struct' }],
    classification: CLS_PERSONAL_PRIVATE,
  },
  {
    apiName: 'EventVenue',
    description: '挂在私人行程（PersonalScheduleEvent）上的结构化场馆/地点属性包',
    fields: {
      placeName: { type: 'string', minLength: 1, maxLength: 200 },
      area: { type: 'string', minLength: 1, maxLength: 120 },
      address: { type: 'string', minLength: 1, maxLength: 400 },
      dogFriendly: { type: 'boolean' },
      smokingAllowed: { type: 'boolean' },
      venueNotes: { type: 'string', minLength: 1, maxLength: 600 },
    },
    required: ['placeName'],
    mainField: 'placeName',
    typeClasses: [{ kind: 'geospatial', name: 'venue-struct' }],
  },
];

// Reusable JSON schemas for action inputs / function returns matching the StructTypes
const lifestyleStructInput = record({
  personalRules: { type: 'string', minLength: 1, maxLength: 1200 },
  petCare: { type: 'string', minLength: 1, maxLength: 1200 },
  mediaTaste: { type: 'string', minLength: 1, maxLength: 1200 },
  spotPrefs: { type: 'string', minLength: 1, maxLength: 1200 },
  hobbies: { type: 'string', minLength: 1, maxLength: 1200 },
}, ['personalRules', 'petCare', 'mediaTaste', 'spotPrefs', 'hobbies']);

const eventVenueStructInput = record({
  placeName: { type: 'string', minLength: 1, maxLength: 200 },
  area: { type: 'string', minLength: 1, maxLength: 120 },
  address: { type: 'string', minLength: 1, maxLength: 400 },
  dogFriendly: bool,
  smokingAllowed: bool,
  venueNotes: { type: 'string', minLength: 1, maxLength: 600 },
}, ['area', 'address', 'dogFriendly', 'smokingAllowed', 'venueNotes']);

// ===========================================================================
// 3. SharedProperties
// ===========================================================================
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
    apiName: 'dedupeKey',
    description: '幂等去重稳定键',
    schema: key,
    required: true,
    typeClasses: [{ kind: 'identity', name: 'dedupe-key' }],
    renderHints: { group: 'provenance' },
  },
  {
    apiName: 'notes',
    description: '补充备注',
    schema: longText,
    required: false,
    renderHints: { group: 'details' },
  },
  {
    apiName: 'recordedAt',
    description: '首次记录时间',
    schema: timestamp,
    valueType: { name: 'IsoTimestamp', version: '1.0.0' },
    required: false,
    typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
    format: { kind: 'date', locale: 'zh-CN' },
    renderHints: { group: 'provenance' },
  },
  {
    apiName: 'updatedAt',
    description: '最后更新时间',
    schema: timestamp,
    valueType: { name: 'IsoTimestamp', version: '1.0.0' },
    required: false,
    typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
    format: { kind: 'date', locale: 'zh-CN' },
    renderHints: { group: 'provenance' },
  },
];

const sharedProp = (sharedProperty, required = false, extra = {}) => ({ sharedProperty, required, ...extra });
const prop = (description, schema, required = false, meta = {}) => ({ description, schema, required, ...meta });
const derivedCountProp = (description, linkName, group) => ({
  description,
  schema: nonNegInt,
  required: false,
  derived: { op: 'linked', path: [{ link: linkName }], aggregate: 'count' },
  format: { kind: 'number', locale: 'zh-CN', minimumFractionDigits: 0, maximumFractionDigits: 0 },
  typeClasses: [{ kind: 'metric', name: 'graph-degree' }],
  renderHints: { prominent: true, group },
});
const statusMeta = (group, prominent = true) => ({
  typeClasses: [
    { kind: 'hubble', name: 'status' },
    { kind: 'formatting', name: 'badge' },
  ],
  renderHints: { badge: true, prominent, group },
});
const dateMeta = (group, prominent = true) => ({
  valueType: { name: 'IsoTimestamp', version: '1.0.0' },
  typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
  format: { kind: 'date', locale: 'zh-CN' },
  renderHints: { prominent, group },
});

const provenanceProps = {
  recordedAt: sharedProp('recordedAt', false),
  updatedAt: sharedProp('updatedAt', false),
};

// ===========================================================================
// 4. Polymorphic InterfaceTypes (with extends inheritance, links & actions!)
// ===========================================================================
export const interfaceTypes = [
  {
    apiName: 'ProvenanceTracked',
    description: '个人本体统一时间戳追踪基接口',
    typeClasses: [{ kind: 'domain', name: 'personal' }],
    renderHints: { prominent: false, category: 'provenance' },
    properties: {
      recordedAt: sharedProp('recordedAt', false),
      updatedAt: sharedProp('updatedAt', false),
    },
    optionalProperties: [],
    links: {},
    actions: {},
  },
  {
    apiName: 'PersonalNode',
    description: '所有个人核心实体继承的统一抽象节点（含主键、显示名、幂等键与时间戳）',
    extends: ['ProvenanceTracked'],
    typeClasses: [{ kind: 'domain', name: 'personal' }, { kind: 'abstraction', name: 'entity-root' }],
    renderHints: { prominent: true, category: 'core' },
    properties: {
      id: sharedProp('id', true),
      name: sharedProp('name', true),
      dedupeKey: sharedProp('dedupeKey', true),
      notes: sharedProp('notes', false),
    },
    optionalProperties: ['notes'],
    links: {},
    actions: {},
  },
  {
    apiName: 'SocialEntity',
    description: '多态社交图谱节点接口（PersonalContact 与 PersonalCircle 共同实现，支持跨人/群统一查询与共同行程聚合）',
    extends: ['PersonalNode'],
    typeClasses: [{ kind: 'domain', name: 'personal-crm' }, { kind: 'abstraction', name: 'polymorphic-social' }],
    renderHints: { prominent: true, category: 'crm' },
    properties: {
      channel: prop('来源或活跃渠道', sourceChannel, true),
      eventCount: prop('关联私人行程次数（由引擎派生计算）', nonNegInt, false),
    },
    optionalProperties: ['eventCount'],
    links: {
      scheduleEvents: { target: 'PersonalScheduleEvent', cardinality: 'many', required: true },
    },
    actions: {},
  },
  {
    apiName: 'ActionableCommitment',
    description: '多态个人行动承诺接口（PersonalScheduleEvent 与 PersonalTask 共同实现，统一状态机、外部飞书执行单链路与多态终止动作）',
    extends: ['PersonalNode'],
    typeClasses: [{ kind: 'domain', name: 'personal-schedule' }, { kind: 'abstraction', name: 'polymorphic-commitment' }],
    renderHints: { prominent: true, category: 'schedule' },
    properties: {
      status: prop('承诺状态', { type: 'string' }, true),
      dispatchCount: prop('关联外部执行单次数（由引擎派生计算）', nonNegInt, false),
    },
    optionalProperties: ['dispatchCount'],
    links: {
      externalDispatches: { target: 'PersonalExternalDispatch', cardinality: 'many', required: true },
    },
    actions: {
      resolveCommitment: {
        parameters: record({
          target: ref(),
          expectedRevision: revision,
          status: terminalCommitmentStatus,
          notes: longText,
        }, ['notes']),
        objectParameters: { target: 'ActionableCommitment' },
        required: true,
      },
    },
  },
];

const personalNodeBaseProps = {
  id: 'id',
  name: 'name',
  dedupeKey: 'dedupeKey',
  notes: 'notes',
  recordedAt: 'recordedAt',
  updatedAt: 'updatedAt',
};

const provenanceMapping = () => ({
  properties: { recordedAt: 'recordedAt', updatedAt: 'updatedAt' },
  links: {},
  actions: {},
});

const personalNodeMapping = (includeNotes = true) => ({
  properties: includeNotes
    ? { ...personalNodeBaseProps }
    : { id: 'id', name: 'name', dedupeKey: 'dedupeKey', recordedAt: 'recordedAt', updatedAt: 'updatedAt' },
  links: {},
  actions: {},
});

// ===========================================================================
// 5. Lean 4 Core Business Classes + 1 Governance Class
//    With: Interfaces, StructTypes, ValueTypes, Derived Metrics, Classification, Bi-Temporal!
// ===========================================================================
const objects = [
  // 1. PersonalContact — Bi-Temporal + SocialEntity + LifestyleProfile Struct + Derived Graph Degrees + Field Classification!
  {
    apiName: 'PersonalContact',
    displayName: '人物档案（个人CRM）',
    description: '个人 CRM 核心实体（本人、伴侣、家人、好友、搭子、服务对接人）；开启双时态追踪关系演变，生活偏好/习惯/宠物照护/追剧口味以结构化 LifestyleProfile 属性承载而非拆碎类',
    primaryKey: 'id',
    titleProperty: 'name',
    bitemporal: true,
    properties: {
      id: sharedProp('id', true),
      name: sharedProp('name', true),
      isSelf: prop('是否为本人主档案', bool, true, { renderHints: { group: 'social' } }),
      relationship: prop('与本人的关系定位', contactRelationship, true, statusMeta('social', true)),
      tags: prop('兴趣与身份标签', { type: 'array', items: { valueType: { name: 'TagLabel', version: '1.0.0' } }, maxItems: 30 }, false, {
        renderHints: { prominent: true, group: 'social' },
      }),
      aliases: prop('昵称或别名', stringArray, false, { renderHints: { group: 'social' } }),
      wechatHandle: prop('微信标识或备注名', { type: 'string', minLength: 1, maxLength: 120 }, false, {
        valueType: { name: 'WechatHandle', version: '1.0.0' },
        classification: CLS_PERSONAL_PII,
        renderHints: { group: 'social' },
      }),
      interactionSummary: prop('近期互动摘要', longText, false, {
        renderHints: { prominent: true, group: 'social' },
      }),
      preferences: prop('个人偏好摘要（兼容检索与展示）', longText, false, {
        classification: CLS_PERSONAL_PRIVATE,
        renderHints: { group: 'social' },
      }),
      lifestyle: prop('结构化生活方式属性包（习惯底线、宠物照护、追剧品味、场所与运动偏好）', {}, false, {
        struct: { type: 'LifestyleProfile', mainField: 'hobbies' },
        classification: CLS_PERSONAL_PRIVATE,
        renderHints: { prominent: true, group: 'lifestyle' },
      }),
      lastContactedAt: prop('最近联系时间', timestamp, false, dateMeta('social', false)),
      notes: sharedProp('notes', false, { classification: CLS_PERSONAL_PRIVATE }),
      sourceChannel: prop('来源渠道', sourceChannel, true, statusMeta('provenance', false)),
      dedupeKey: sharedProp('dedupeKey', true),
      // Declarative Engine-Computed Derived Graph Metrics!
      outgoingConnectionCount: derivedCountProp('对外记录的关系边数', 'connections', 'metrics'),
      incomingConnectionCount: derivedCountProp('反向指向该人的关系边数', 'connectedBy', 'metrics'),
      totalConnectionCount: {
        description: '总人际关系度（出度 + 入度，由引擎自动派生）',
        schema: nonNegInt,
        required: false,
        derived: {
          op: 'add',
          left: { op: 'property', property: 'outgoingConnectionCount' },
          right: { op: 'property', property: 'incomingConnectionCount' },
        },
        format: { kind: 'number', locale: 'zh-CN', minimumFractionDigits: 0, maximumFractionDigits: 0 },
        typeClasses: [{ kind: 'metric', name: 'social-centrality' }],
        renderHints: { prominent: true, group: 'metrics' },
      },
      circleCount: derivedCountProp('所属真实圈子数', 'circles', 'metrics'),
      eventCount: derivedCountProp('共同参与私人行程数', 'scheduleEvents', 'metrics'),
      taskCount: derivedCountProp('关联个人待办数', 'tasks', 'metrics'),
      ...provenanceProps,
    },
    interfaces: {
      ProvenanceTracked: provenanceMapping(),
      PersonalNode: personalNodeMapping(true),
      SocialEntity: {
        properties: { ...personalNodeBaseProps, channel: 'sourceChannel', eventCount: 'eventCount' },
        links: { scheduleEvents: 'scheduleEvents' },
        actions: {},
      },
    },
    typeClasses: [
      { kind: 'domain', name: 'personal' },
      { kind: 'temporal', name: 'bitemporal-entity' },
    ],
    renderHints: { prominent: true, group: 'crm', icon: 'user' },
  },

  // 2. PersonalCircle — SocialEntity + Derived Member/Event Counts!
  {
    apiName: 'PersonalCircle',
    displayName: '生活圈子',
    description: '真实存在的生活社群、俱乐部与活跃微信群（如泰拳馆群、露营群、遛狗群、VIP聚会群），不收录抽象标签',
    primaryKey: 'id',
    titleProperty: 'name',
    properties: {
      id: sharedProp('id', true),
      name: sharedProp('name', true),
      category: prop('圈子分类', circleCategory, true, statusMeta('social', true)),
      channel: prop('所在平台渠道', sourceChannel, true, statusMeta('social', false)),
      chatRef: prop('群聊或社群标识', text, false, {
        classification: CLS_PERSONAL_PII,
        renderHints: { group: 'social' },
      }),
      description: prop('圈子定位与活动摘要', longText, false, { renderHints: { prominent: true, group: 'social' } }),
      activeStatus: prop('活跃状态', circleStatus, true, statusMeta('social', true)),
      notes: sharedProp('notes', false),
      dedupeKey: sharedProp('dedupeKey', true),
      memberCount: derivedCountProp('圈内已建档成员数', 'members', 'metrics'),
      eventCount: derivedCountProp('该圈关联行程数', 'scheduleEvents', 'metrics'),
      ...provenanceProps,
    },
    interfaces: {
      ProvenanceTracked: provenanceMapping(),
      PersonalNode: personalNodeMapping(true),
      SocialEntity: {
        properties: { ...personalNodeBaseProps, channel: 'channel', eventCount: 'eventCount' },
        links: { scheduleEvents: 'scheduleEvents' },
        actions: {},
      },
    },
    typeClasses: [{ kind: 'domain', name: 'personal' }],
    renderHints: { prominent: true, group: 'crm', icon: 'users' },
  },

  // 3. PersonalScheduleEvent — Bi-Temporal + ActionableCommitment + EventVenue Struct + Derived Counts!
  {
    apiName: 'PersonalScheduleEvent',
    displayName: '私人行程',
    description: '统一私人行程与生活活动时间轴（聚会、赛事、演唱会、约练、理疗、露营旅行、师傅上门服务等）；开启双时态与跨子流程协同，场馆信息以结构化 EventVenue 属性承载',
    primaryKey: 'id',
    titleProperty: 'name',
    bitemporal: true,
    properties: {
      id: sharedProp('id', true),
      name: sharedProp('name', true),
      eventKind: prop('私人行程分类', personalScheduleKind, true, statusMeta('schedule', true)),
      status: prop('私人行程状态', personalScheduleStatus, true, statusMeta('schedule', true)),
      startAt: prop('开始时间（ISO-8601）', timestamp, true, dateMeta('schedule', true)),
      endAt: prop('结束时间（ISO-8601）', timestamp, false, dateMeta('schedule', true)),
      location: prop('地点简要文本（兼容日历展示）', text, false, { renderHints: { prominent: true, group: 'schedule' } }),
      venue: prop('结构化场馆属性包（场馆名、商圈、地址、是否可带狗/可抽烟）', {}, false, {
        struct: { type: 'EventVenue', mainField: 'placeName' },
        renderHints: { prominent: true, group: 'schedule' },
      }),
      notes: sharedProp('notes', false, { classification: CLS_PERSONAL_PRIVATE }),
      sourceChannel: prop('来源渠道', sourceChannel, true, statusMeta('provenance', false)),
      externalCalendarProvider: prop('同步外部日历提供方', calendarProvider, false, statusMeta('calendar', false)),
      externalCalendarEventId: prop('外部日历事件 ID', id, false, {
        valueType: { name: 'FeishuResourceId', version: '1.0.0' },
        renderHints: { group: 'calendar' },
      }),
      calendarSyncState: prop('日历同步状态', calendarSyncState, true, statusMeta('calendar', true)),
      dedupeKey: sharedProp('dedupeKey', true),
      participantCount: derivedCountProp('行程同行人数', 'participants', 'metrics'),
      linkedTaskCount: derivedCountProp('绑定待办数', 'tasks', 'metrics'),
      dispatchCount: derivedCountProp('关联外部动作单数', 'externalDispatches', 'metrics'),
      ...provenanceProps,
    },
    interfaces: {
      ProvenanceTracked: provenanceMapping(),
      PersonalNode: personalNodeMapping(true),
      ActionableCommitment: {
        properties: { ...personalNodeBaseProps, status: 'status', dispatchCount: 'dispatchCount' },
        links: { externalDispatches: 'externalDispatches' },
        actions: {
          resolveCommitment: {
            action: 'UpdatePersonalScheduleStatus',
            parameters: {
              target: 'scheduleEvent',
              expectedRevision: 'expectedRevision',
              status: 'status',
              notes: 'notes',
            },
          },
        },
      },
    },
    typeClasses: [
      { kind: 'domain', name: 'personal' },
      { kind: 'lifecycle', name: 'machinery-managed' },
      { kind: 'temporal', name: 'bitemporal-entity' },
    ],
    renderHints: { prominent: true, group: 'schedule', icon: 'calendar' },
  },

  // 4. PersonalTask — ActionableCommitment + Derived Contact/Dispatch Counts!
  {
    apiName: 'PersonalTask',
    displayName: '个人待办',
    description: '具备明确完成/取消生命周期的一次性个人待办事项（实现 ActionableCommitment 多态接口，支持与私人行程子流程联动）',
    primaryKey: 'id',
    titleProperty: 'name',
    properties: {
      id: sharedProp('id', true),
      name: sharedProp('name', true),
      status: prop('任务状态', personalTaskStatus, true, statusMeta('task', true)),
      dueAt: prop('截止时间', timestamp, false, dateMeta('task', true)),
      notes: sharedProp('notes', false),
      externalTaskId: prop('飞书任务 GUID', id, false, {
        valueType: { name: 'FeishuResourceId', version: '1.0.0' },
        renderHints: { group: 'external' },
      }),
      dedupeKey: sharedProp('dedupeKey', true),
      contactCount: derivedCountProp('涉及人物数', 'contacts', 'metrics'),
      dispatchCount: derivedCountProp('关联外部动作单数', 'externalDispatches', 'metrics'),
      ...provenanceProps,
    },
    interfaces: {
      ProvenanceTracked: provenanceMapping(),
      PersonalNode: personalNodeMapping(true),
      ActionableCommitment: {
        properties: { ...personalNodeBaseProps, status: 'status', dispatchCount: 'dispatchCount' },
        links: { externalDispatches: 'externalDispatches' },
        actions: {
          resolveCommitment: {
            action: 'UpdatePersonalTaskStatus',
            parameters: {
              target: 'personalTask',
              expectedRevision: 'expectedRevision',
              status: 'status',
              notes: 'notes',
            },
          },
        },
      },
    },
    typeClasses: [{ kind: 'domain', name: 'personal' }, { kind: 'lifecycle', name: 'machinery-managed' }],
    renderHints: { prominent: true, group: 'schedule', icon: 'check' },
  },

  // 5. PersonalExternalDispatch — Governance Infrastructure
  {
    apiName: 'PersonalExternalDispatch',
    displayName: '个人外部受控动作单',
    description: '底层治理执行单：个人侧飞书/GWS 外部动作分级治理审计单（Tier 1 本人自控日历/任务/草稿/自提醒自动执行；Tier 2 对外发信/外邀/共享须人工批准后经 action_effects 执行）',
    primaryKey: 'id',
    titleProperty: 'name',
    properties: {
      id: sharedProp('id', true),
      name: sharedProp('name', true),
      connector: prop('外部连接器类型', externalConnector, true, statusMeta('external', true)),
      operation: prop('外部动作操作类型', externalOperation, true, statusMeta('external', true)),
      governanceTier: prop('治理分级', governanceTier, true, statusMeta('governance', true)),
      status: prop('执行状态', dispatchStatus, true, statusMeta('external', true)),
      targetSummary: prop('目标摘要', text, true, { renderHints: { prominent: true, group: 'external' } }),
      payloadJson: prop('结构化外部载荷 JSON', longText, true, {
        classification: CLS_PERSONAL_PRIVATE,
        renderHints: { group: 'external' },
      }),
      externalResourceId: prop('外部返回资源 ID', id, false, {
        valueType: { name: 'FeishuResourceId', version: '1.0.0' },
        renderHints: { prominent: true, group: 'external' },
      }),
      approvalNote: prop('审批或驳回说明', text, false, { renderHints: { group: 'governance' } }),
      dispatchReceipt: prop('外部执行回执', longText, false, { renderHints: { group: 'external' } }),
      dedupeKey: sharedProp('dedupeKey', true),
      ...provenanceProps,
    },
    interfaces: {
      ProvenanceTracked: provenanceMapping(),
      PersonalNode: personalNodeMapping(false),
    },
    typeClasses: [{ kind: 'domain', name: 'personal' }, { kind: 'lifecycle', name: 'machinery-managed' }],
    renderHints: { prominent: false, group: 'governance', icon: 'send' },
  },
];

export const businessObjectTypeNames = objects.map(o => o.apiName);

export const typeGroups = [
  {
    apiName: 'PersonalCRM',
    displayName: '个人 CRM 与人际圈子',
    description: '双时态人物档案（含 LifestyleProfile 结构化属性）、真实生活圈子及带密级与语义属性的人际关系图谱',
    objectTypes: ['PersonalContact', 'PersonalCircle'],
  },
  {
    apiName: 'PersonalScheduleAndTasks',
    displayName: '私人行程与待办',
    description: '实现 ActionableCommitment 多态接口的统一私人行程（含 EventVenue 结构化地点）与一次性待办',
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

// 8 Business Property-Graph Links (with Link Properties + Property-Level Classification!)
const links = [
  link(
    'PersonalContactConnection',
    '人与人之间的个人关系网（记住谁和谁认识、谁引荐的谁、家人/搭子/服务关系）',
    'PersonalContact', 'connections', 'many',
    'PersonalContact', 'connectedBy', 'many',
    {
      relationType: prop('关系类型', contactConnectionType, true),
      context: prop('关系背景或认识来源说明', text, false, { classification: CLS_PERSONAL_PRIVATE }),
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
    '个人待办绑定关联行程（支持跨子流程协同与取消联动）',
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

// ===========================================================================
// 6. Actions (Function-Backed + Declarative Foundry Native editStruct Rule!)
// ===========================================================================
const operations = [
  ['UpsertPersonalContact', '建档或更新个人 CRM 人物档案（支持本人 isSelf、结构化 LifestyleProfile 属性包、标签与圈子归属）', {
    dedupeKey: key,
    name: text,
    isSelf: bool,
    relationship: contactRelationship,
    tags: stringArray,
    aliases: stringArray,
    wechatHandle: { type: 'string', minLength: 1, maxLength: 120 },
    interactionSummary: longText,
    preferences: longText,
    lifestyle: lifestyleStructInput,
    lastContactedAt: timestamp,
    notes: longText,
    sourceChannel,
    circles: { type: 'array', items: ref('PersonalCircle'), maxItems: 20 },
    circleMemberships: { type: 'array', items: circleMembershipInputSchema, maxItems: 20 },
  }, ['isSelf', 'tags', 'aliases', 'wechatHandle', 'interactionSummary', 'preferences', 'lifestyle', 'lastContactedAt', 'notes', 'circles', 'circleMemberships'], {}],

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

  ['RecordPersonalSchedule', '幂等登记或改期私人行程（支持结构化 EventVenue 地点包、多同行人与圈子关联，严格拒绝 [公司] 行程）', {
    dedupeKey: key,
    name: text,
    eventKind: personalScheduleKind,
    startAt: timestamp,
    endAt: timestamp,
    location: text,
    venue: eventVenueStructInput,
    notes: longText,
    sourceChannel,
    status: choices('tentative', 'confirmed', 'synced', 'cancelled'),
    externalCalendarProvider: calendarProvider,
    externalCalendarEventId: id,
    calendarSyncState,
    companion: ref('PersonalContact'),
    participants: { type: 'array', items: participantInputSchema, maxItems: 30 },
    circle: ref('PersonalCircle'),
  }, ['endAt', 'location', 'venue', 'notes', 'status', 'externalCalendarProvider', 'externalCalendarEventId', 'calendarSyncState', 'companion', 'participants', 'circle'], {}],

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

  // Note: uses generic ref() with objectParameters narrowing so ActionableCommitment.resolveCommitment interface contract binds cleanly!
  ['UpdatePersonalScheduleStatus', '按合法状态机更新私人行程状态（实现 ActionableCommitment.resolveCommitment，支持取消时级联关闭关联待办）', {
    scheduleEvent: ref(),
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

  ['UpdatePersonalTaskStatus', '更新个人待办状态（实现 ActionableCommitment.resolveCommitment）', {
    personalTask: ref(),
    expectedRevision: revision,
    status: personalTaskStatus,
    externalTaskId: id,
    notes: longText,
  }, ['externalTaskId', 'notes'], { personalTask: 'PersonalTask' }],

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

// Declarative Foundry-native editStruct Action (atomic single-field rule — preserves all peer struct fields!)
const declarativeActions = [
  {
    apiName: 'UpdateContactPersonalRules',
    description: '使用 Foundry 原生 editStruct 规则原子更新人物 LifestyleProfile.personalRules（自动保留 petCare/mediaTaste/spotPrefs/hobbies）',
    typeClasses: [{ kind: 'domain', name: 'personal' }, { kind: 'action-kind', name: 'struct-edit' }],
    renderHints: { prominent: true, category: 'crm' },
    parameters: record({
      contact: ref('PersonalContact'),
      expectedRevision: revision,
      personalRules: { type: 'string', minLength: 1, maxLength: 1200 },
    }),
    objectParameters: { contact: 'PersonalContact' },
    submissionCriteria: [],
    rules: [{
      op: 'editStruct',
      object: { parameter: 'contact' },
      expectedRevision: { parameter: 'expectedRevision' },
      property: 'lifestyle',
      fields: {
        personalRules: { parameter: 'personalRules' },
      },
    }],
    result: { type: 'PersonalContact', id: { parameter: 'contact', path: ['id'] } },
  },
];

const guards = [
  ['CanUpdatePersonalScheduleStatus', '检查私人行程状态机是否允许该状态流转', {
    scheduleEvent: ref(),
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

const actionTypes = [
  ...operations.map(([apiName, description, props, optional, objectParameters]) => {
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
  }),
  ...declarativeActions,
];

export const businessActionTypeNames = actionTypes.map(a => a.apiName);

// ===========================================================================
// 7. Read Functions (Polymorphic Interface Queries + Derived Metrics + Pre-Meeting Briefing!)
// ===========================================================================
const lifestyleNullable = { anyOf: [lifestyleStructInput, { type: 'null' }] };
const venueNullable = { anyOf: [eventVenueStructInput, { type: 'null' }] };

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
  venue: venueNullable,
  notes: nullableText,
  sourceChannel,
  externalCalendarProvider: nullableText,
  externalCalendarEventId: nullableText,
  calendarSyncState,
  dedupeKey: key,
  circleId: nullableText,
  circleName: nullableText,
  participantCount: nonNegInt,
  linkedTaskCount: nonNegInt,
  dispatchCount: nonNegInt,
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
  contactCount: nonNegInt,
  dispatchCount: nonNegInt,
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
  lifestyle: lifestyleNullable,
  lastContactedAt: nullableText,
  notes: nullableText,
  sourceChannel,
  dedupeKey: key,
  outgoingConnectionCount: nonNegInt,
  incomingConnectionCount: nonNegInt,
  totalConnectionCount: nonNegInt,
  circleCount: nonNegInt,
  eventCount: nonNegInt,
  taskCount: nonNegInt,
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
  memberCount: nonNegInt,
  eventCount: nonNegInt,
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
    description: '查询个人 CRM 人物档案（含引擎派生关系度/行程数指标，支持按关系、标签、关键词及最密关系排序）',
    parameters: record({
      relationship: contactRelationship,
      tag: text,
      search: text,
      includeSelf: bool,
      sortBy: choices('recent', 'connections', 'events'),
    }, ['relationship', 'tag', 'search', 'includeSelf', 'sortBy']),
    returns: record({
      count: nonNegInt,
      items: { type: 'array', items: contactSummary },
    }),
    dependencies: {
      objectTypes: ['PersonalContact', 'PersonalCircle', 'PersonalScheduleEvent', 'PersonalTask'],
      linkTypes: ['PersonalContactConnection', 'PersonalContactCircle', 'PersonalScheduleParticipant', 'PersonalTaskContact'],
    },
  },
  {
    apiName: 'ListPersonalCircles',
    description: '查询真实生活圈子及引擎派生人数/活动数',
    parameters: record({
      category: circleCategory,
      activeStatus: circleStatus,
    }, ['category', 'activeStatus']),
    returns: record({
      count: nonNegInt,
      items: { type: 'array', items: circleSummary },
    }),
    dependencies: {
      objectTypes: ['PersonalCircle', 'PersonalContact', 'PersonalScheduleEvent'],
      linkTypes: ['PersonalContactCircle', 'PersonalScheduleCircle'],
    },
  },
  {
    apiName: 'ListSocialEntities',
    description: '【多态接口查询】通过 SocialEntity 接口统一跨 PersonalContact 与 PersonalCircle 查询社交图谱节点',
    parameters: record({
      minEvents: nonNegInt,
      search: text,
    }, ['minEvents', 'search']),
    returns: record({
      count: nonNegInt,
      items: {
        type: 'array',
        items: record({
          type: choices('PersonalContact', 'PersonalCircle'),
          id,
          name: text,
          channel: sourceChannel,
          eventCount: nonNegInt,
          dedupeKey: key,
        }),
      },
    }),
    dependencies: {
      interfaceTypes: ['SocialEntity'],
      objectTypes: ['PersonalContact', 'PersonalCircle', 'PersonalScheduleEvent'],
      linkTypes: ['PersonalScheduleParticipant', 'PersonalScheduleCircle'],
    },
  },
  {
    apiName: 'ListActiveCommitments',
    description: '【多态接口查询】通过 ActionableCommitment 接口统一跨 PersonalScheduleEvent 与 PersonalTask 拉取所有未终结个人承诺',
    parameters: record({
      includeTerminal: bool,
    }, ['includeTerminal']),
    returns: record({
      count: nonNegInt,
      items: {
        type: 'array',
        items: record({
          type: choices('PersonalScheduleEvent', 'PersonalTask'),
          id,
          ref: ref(),
          name: text,
          status: text,
          dispatchCount: nonNegInt,
          revision,
        }),
      },
    }),
    dependencies: {
      interfaceTypes: ['ActionableCommitment'],
      objectTypes: ['PersonalScheduleEvent', 'PersonalTask', 'PersonalExternalDispatch'],
      linkTypes: ['PersonalDispatchSchedule', 'PersonalDispatchTask'],
    },
  },
  {
    apiName: 'GetPersonalContactGraph',
    description: '查询某位人物的完整个人关系图谱（结构化 LifestyleProfile、派生度数、人与人关系边、圈子、共同行程与待办）',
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
    apiName: 'GetScheduleBriefing',
    description: '【赴约前见面小抄】根据行程引用、外部日历事件 ID 或标题，返回该行程的场馆结构化属性 + 所有同行人的关系背景、引荐链路、近期互动与偏好',
    parameters: record({
      scheduleEvent: ref('PersonalScheduleEvent'),
      externalCalendarEventId: id,
      titleQuery: text,
    }, ['scheduleEvent', 'externalCalendarEventId', 'titleQuery']),
    returns: record({
      found: bool,
      schedule: { anyOf: [scheduleSummary, { type: 'null' }] },
      participantBriefs: {
        type: 'array',
        items: record({
          id,
          name: text,
          relationship: contactRelationship,
          role: nullableText,
          tags: { type: 'array', items: text },
          interactionSummary: nullableText,
          preferences: nullableText,
          lifestyle: lifestyleNullable,
          relationHighlights: { type: 'array', items: text },
        }),
      },
    }),
    dependencies: {
      objectTypes: ['PersonalScheduleEvent', 'PersonalContact', 'PersonalCircle', 'PersonalTask', 'PersonalExternalDispatch'],
      linkTypes: ['PersonalScheduleParticipant', 'PersonalScheduleCircle', 'PersonalContactConnection', 'PersonalTaskSchedule', 'PersonalDispatchSchedule'],
    },
  },
  {
    apiName: 'ListPersonalSchedules',
    description: '查询个人本体中的私人行程（含结构化 EventVenue、派生人数/待办数、同行人与所属圈子）',
    parameters: record({
      status: personalScheduleStatus,
      includeCancelled: bool,
    }, ['status', 'includeCancelled']),
    returns: record({
      count: nonNegInt,
      items: { type: 'array', items: scheduleSummary },
    }),
    dependencies: {
      objectTypes: ['PersonalScheduleEvent', 'PersonalContact', 'PersonalCircle', 'PersonalTask', 'PersonalExternalDispatch'],
      linkTypes: ['PersonalScheduleParticipant', 'PersonalScheduleCircle', 'PersonalTaskSchedule', 'PersonalDispatchSchedule'],
    },
  },
  {
    apiName: 'ListPersonalTasks',
    description: '查询个人本体中的个人待办（含派生关联人数/执行单数、关联人物与行程）',
    parameters: record({ status: personalTaskStatus }, ['status']),
    returns: record({
      count: nonNegInt,
      items: { type: 'array', items: taskSummary },
    }),
    dependencies: {
      objectTypes: ['PersonalTask', 'PersonalContact', 'PersonalScheduleEvent', 'PersonalExternalDispatch'],
      linkTypes: ['PersonalTaskContact', 'PersonalTaskSchedule', 'PersonalDispatchTask'],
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
      count: nonNegInt,
      pendingApprovalCount: nonNegInt,
      queuedCount: nonNegInt,
      dispatchedCount: nonNegInt,
      items: { type: 'array', items: dispatchSummary },
    }),
    dependencies: {
      objectTypes: ['PersonalExternalDispatch', 'PersonalScheduleEvent', 'PersonalTask'],
      linkTypes: ['PersonalDispatchSchedule', 'PersonalDispatchTask'],
    },
  },
  {
    apiName: 'GetPersonalLifeOverview',
    description: '获取 PersonalLife 0.4.0 个人 CRM、关系图谱、结构化偏好与行程待办全景摘要',
    parameters: record({}),
    returns: record({
      counts: record({
        contacts: nonNegInt,
        circles: nonNegInt,
        contactConnections: nonNegInt,
        schedules: nonNegInt,
        activeSchedules: nonNegInt,
        tasks: nonNegInt,
        openTasks: nonNegInt,
        dispatches: nonNegInt,
      }),
      pendingApprovalDispatches: nonNegInt,
      selfProfileName: nullableText,
      selfPreferences: nullableText,
      selfLifestyle: lifestyleNullable,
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

// ===========================================================================
// 8. AgentProfiles (AI-Native Semantic Navigation Profiles for MCP/Agents!)
// ===========================================================================
export const agentProfiles = [
  {
    apiName: 'PersonalCrmAgent',
    terms: ['亲友', '朋友', '人脉', '关系', '引荐', '圈子', '微信群', '偏好', '习惯', '宠物', '追剧', 'CRM'],
    objects: ['PersonalContact', 'PersonalCircle'],
    interfaces: ['PersonalNode', 'SocialEntity'],
    actions: ['UpsertPersonalContact', 'UpdateContactPersonalRules', 'UpsertPersonalCircle', 'LinkPersonalContacts', 'LinkContactToCircle'],
    functions: ['ListPersonalContacts', 'ListPersonalCircles', 'ListSocialEntities', 'GetPersonalContactGraph', 'GetPersonalLifeOverview'],
  },
  {
    apiName: 'PersonalScheduleAgent',
    terms: ['行程', '日历', '约局', '聚会', '正骨', '泰拳', '取消', '改期', '待办', '小抄', '赴约'],
    objects: ['PersonalScheduleEvent', 'PersonalTask', 'PersonalContact', 'PersonalCircle'],
    interfaces: ['ActionableCommitment', 'SocialEntity'],
    actions: ['RecordPersonalSchedule', 'LinkScheduleParticipant', 'MarkPersonalScheduleSynced', 'UpdatePersonalScheduleStatus', 'RecordPersonalTask', 'UpdatePersonalTaskStatus'],
    functions: ['ListPersonalSchedules', 'ListPersonalTasks', 'ListActiveCommitments', 'GetScheduleBriefing', 'GetPersonalLifeOverview'],
  },
  {
    apiName: 'PersonalGovernanceAgent',
    terms: ['飞书', '提醒', '自提醒', '外发', '审批', '批准', '驳回', '执行'],
    objects: ['PersonalExternalDispatch', 'PersonalScheduleEvent', 'PersonalTask'],
    interfaces: ['ActionableCommitment'],
    actions: ['RequestPersonalSelfAction', 'StagePersonalExternalDispatch', 'ApprovePersonalExternalDispatch', 'RejectPersonalExternalDispatch', 'ExecuteApprovedPersonalDispatch', 'RecordPersonalDispatchReceipt'],
    functions: ['ListPersonalExternalDispatches'],
  },
];

// ===========================================================================
// 9. Machinery Process Specifications (with Cross-Object Subprocesses!)
// ===========================================================================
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
  // Cross-Process Container Topology: Schedule owns linked Task & ExternalDispatch subprocesses!
  subprocesses: [
    { link: 'tasks', process: 'PersonalTaskStatusLog' },
    { link: 'externalDispatches', process: 'PersonalExternalDispatchStatusLog' },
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
  subprocesses: [
    { link: 'externalDispatches', process: 'PersonalExternalDispatchStatusLog' },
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
  version: '0.4.0',
  classification: { sensitivity: 'INTERNAL', compartments: [] },
  valueTypes,
  structTypes,
  sharedProperties,
  typeGroups,
  agentProfiles,
  objectTypes: objects,
  interfaceTypes,
  linkTypes: links,
  dataSources: [],
  actionTypes,
  functionTypes,
};
