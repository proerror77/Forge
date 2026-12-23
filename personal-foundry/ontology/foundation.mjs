// ===========================================================================
// PersonalOntology v1.0.0 — Shared Semantic Foundation
// Follows Palantir Ontology Modeling Principles & MDN Foundry 0.10.0 contracts:
// - Flat scalar StructTypes (no nested structs)
// - Meaningful, verifiable Interface contracts (OpenWorkItem, EvidencedRecord)
// - Domain-driven TypeGroups + Privacy Classification compartments
// ===========================================================================

export const text = { type: 'string', minLength: 1, maxLength: 2000 };
export const shortText = { type: 'string', minLength: 1, maxLength: 240 };
export const longText = { type: 'string', minLength: 1, maxLength: 8000 };
export const id = { type: 'string', minLength: 1, maxLength: 200 };
export const key = { ...id, maxLength: 120, pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$' };
export const timestamp = { type: 'string', format: 'date-time' };
export const revision = { type: 'integer', minimum: 1 };
export const nonNegInt = { type: 'integer', minimum: 0 };
export const bool = { type: 'boolean' };
export const stringArray = {
  type: 'array',
  items: { type: 'string', minLength: 1, maxLength: 200 },
  maxItems: 40,
};

export const choices = (...values) => ({ type: 'string', enum: values });

export const record = (properties, optional = []) => ({
  type: 'object',
  properties,
  required: Object.keys(properties).filter(name => !optional.includes(name)),
  additionalProperties: false,
});

export const ref = type => record({ type: type ? choices(type) : id, id });

export const prop = (description, schema, required = false, extra = {}) => ({
  description,
  schema,
  required,
  ...extra,
});

export const sharedProp = (name, required = false, extra = {}) => ({
  sharedProperty: name,
  required,
  ...extra,
});

// Privacy & Compartment Classifications
export const CLS_PERSONAL_PII = {
  sensitivity: 'CONFIDENTIAL',
  compartments: ['PERSONAL_PII'],
};

export const CLS_PERSONAL_PRIVATE = {
  sensitivity: 'CONFIDENTIAL',
  compartments: ['PERSONAL_PRIVATE'],
};

// Controlled Foundation Vocabularies
export const accessScopeSchema = choices('PRIVATE', 'WORK', 'SHARED');
export const basisKindSchema = choices('stated', 'inferred', 'observed');
export const sourceSystemSchema = choices(
  'wechat',
  'feishu_im',
  'feishu_mail',
  'feishu_calendar',
  'feishu_task',
  'gmail',
  'gws_calendar',
  'sms',
  'phone_notif',
  'ai_session',
  'mdn_company',
  'hermes_migration',
  'variflight',
  'flight_status',
  'manual',
);

// 1. ValueTypes
export const valueTypes = [
  {
    apiName: 'IsoTimestamp',
    version: '1.0.0',
    description: '带时区的 ISO-8601 时间戳（默认东八区 Asia/Shanghai）',
    schema: timestamp,
    typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
  },
  {
    apiName: 'ExternalAccountHandle',
    version: '1.0.0',
    description: '跨平台账号标识（微信号/wxid、飞书 open_id、邮箱、GitHub 账号等）',
    schema: { type: 'string', minLength: 1, maxLength: 180 },
    typeClasses: [{ kind: 'identity', name: 'external-handle' }],
    classification: CLS_PERSONAL_PII,
  },
  {
    apiName: 'ExternalResourceId',
    version: '1.0.0',
    description: '外部系统资源 ID（飞书日历事件 ID、飞书任务 GUID、会话 ID 等）',
    schema: id,
    typeClasses: [{ kind: 'external-id', name: 'resource-id' }],
  },
];

// 2. Flat Scalar StructTypes (strictly compliant with non-nested struct rules)
export const structTypes = [
  {
    apiName: 'TimeWindow',
    description: '实际发生或安排占用的时间段（严格区别于任务的截止时间 dueAt）',
    fields: {
      startAt: timestamp,
      endAt: timestamp,
      timezone: { type: 'string', minLength: 1, maxLength: 64 },
      allDay: bool,
    },
    required: ['startAt', 'endAt', 'timezone'],
    mainField: 'startAt',
    typeClasses: [{ kind: 'temporal', name: 'time-window' }],
  },
  {
    apiName: 'SourceRef',
    description: '指向外部数据源记录的扁平定位指针（系统、外部主键、定位符与采集时间）',
    fields: {
      sourceSystem: { type: 'string', minLength: 1, maxLength: 60 },
      externalId: { type: 'string', minLength: 1, maxLength: 200 },
      locator: { type: 'string', minLength: 1, maxLength: 500 },
      capturedAt: timestamp,
    },
    required: ['sourceSystem', 'externalId', 'capturedAt'],
    mainField: 'sourceSystem',
    typeClasses: [{ kind: 'provenance', name: 'source-ref' }],
  },
  {
    apiName: 'ExternalEntityRef',
    description: '对外部权威本体或工程系统的引用（如 EIGOS、MDNCompany、Monday 或本地工作区路径）',
    fields: {
      ontologyOrSystem: { type: 'string', minLength: 1, maxLength: 80 },
      entityType: { type: 'string', minLength: 1, maxLength: 80 },
      externalId: { type: 'string', minLength: 1, maxLength: 200 },
      displayName: { type: 'string', minLength: 1, maxLength: 240 },
      workspacePath: { type: 'string', minLength: 1, maxLength: 500 },
    },
    required: ['ontologyOrSystem', 'entityType', 'externalId', 'displayName'],
    mainField: 'displayName',
    typeClasses: [{ kind: 'federation', name: 'external-entity-ref' }],
  },
  {
    apiName: 'EventVenue',
    description: '活动地点的值结构（名称、区域、详细地址与交通/集合说明）',
    fields: {
      placeName: { type: 'string', minLength: 1, maxLength: 200 },
      area: { type: 'string', minLength: 1, maxLength: 120 },
      address: { type: 'string', minLength: 1, maxLength: 400 },
      notes: { type: 'string', minLength: 1, maxLength: 600 },
    },
    required: ['placeName'],
    mainField: 'placeName',
    typeClasses: [{ kind: 'geospatial', name: 'event-venue' }],
  },
];

export const timeWindowInputSchema = record(
  {
    startAt: timestamp,
    endAt: timestamp,
    timezone: { type: 'string', minLength: 1, maxLength: 64 },
    allDay: bool,
  },
  ['allDay'],
);

export const sourceRefInputSchema = record(
  {
    sourceSystem: { type: 'string', minLength: 1, maxLength: 60 },
    externalId: { type: 'string', minLength: 1, maxLength: 200 },
    locator: { type: 'string', minLength: 1, maxLength: 500 },
    capturedAt: timestamp,
  },
  ['locator'],
);

export const externalEntityRefInputSchema = record(
  {
    ontologyOrSystem: { type: 'string', minLength: 1, maxLength: 80 },
    entityType: { type: 'string', minLength: 1, maxLength: 80 },
    externalId: { type: 'string', minLength: 1, maxLength: 200 },
    displayName: { type: 'string', minLength: 1, maxLength: 240 },
    workspacePath: { type: 'string', minLength: 1, maxLength: 500 },
  },
  ['workspacePath'],
);

export const eventVenueInputSchema = record(
  {
    placeName: { type: 'string', minLength: 1, maxLength: 200 },
    area: { type: 'string', minLength: 1, maxLength: 120 },
    address: { type: 'string', minLength: 1, maxLength: 400 },
    notes: { type: 'string', minLength: 1, maxLength: 600 },
  },
  ['area', 'address', 'notes'],
);

// 3. Shared Properties
export const sharedProperties = [
  {
    apiName: 'id',
    description: '对象权威主键',
    schema: id,
  },
  {
    apiName: 'title',
    description: '对象主展示标题',
    schema: shortText,
  },
  {
    apiName: 'dedupeKey',
    description: '跨来源幂等身份键',
    schema: key,
  },
  {
    apiName: 'accessScope',
    description: '访问与外部投影范围（PRIVATE 私人 / WORK 工作关联 / SHARED 可共享）',
    schema: accessScopeSchema,
  },
  {
    apiName: 'recordedAt',
    description: '首次记录时间',
    schema: timestamp,
    valueType: { name: 'IsoTimestamp', version: '1.0.0' },
  },
  {
    apiName: 'updatedAt',
    description: '最近更新时间',
    schema: timestamp,
    valueType: { name: 'IsoTimestamp', version: '1.0.0' },
  },
];

// 4. Object Type Groups (3 Core Semantic Domain Modules + 1 Supporting Group)
export const typeGroups = [
  {
    apiName: 'PeopleAndRelationships',
    displayName: 'People & Relationships（人物、关系与个人偏好）',
    description: '统一自然人身份、跨平台账号归属、多语境关系及有依据的个人偏好',
    objectTypes: ['Person', 'ContactIdentity', 'Relationship', 'Preference'],
  },
  {
    apiName: 'MattersAndDecisions',
    displayName: 'Matters & Decisions（个人事项、互动、决定与证据）',
    description: '持续参与的个人事务、沟通与 AI 协作切片、已采纳决定及独立证据记录',
    objectTypes: ['Matter', 'Interaction', 'Decision', 'Evidence'],
  },
  {
    apiName: 'CommitmentsAndActivities',
    displayName: 'Commitments & Activities（承诺、任务与活动安排）',
    description: '双向承诺成立与履行、具体可执行任务、以及占用时间段的活动安排',
    objectTypes: ['Commitment', 'Task', 'Event'],
  },
  {
    apiName: 'LifeOperations',
    displayName: 'Life Operations（个人订阅台账与追剧追踪）',
    description: '具备真实数据源与运维动作的个人生活域：周期订阅账单与扣费监控、追剧媒体追踪',
    objectTypes: ['Subscription', 'MediaWatchItem'],
  },
  {
    apiName: 'OperationalSupport',
    displayName: 'Operational Support（受控同步与外部执行支持）',
    description: '默认隐藏的外部日历/任务投影同步与对外动作审批记录',
    objectTypes: ['ExternalSyncRecord'],
  },
];

// 5. Verified Shared Interfaces
export const interfaceTypes = [
  {
    apiName: 'OpenWorkItem',
    description: '跨事项（Matter）、承诺（Commitment）与任务（Task）的开放工作项共同契约；各实现类保留各自独立状态机',
    properties: {
      id: sharedProp('id', true),
      title: sharedProp('title', true),
      isOpen: prop('当前是否仍处于未完结开放状态', bool, true),
      dueAt: prop('期望完成或履约期限（非日程占用时段）', timestamp, false, {
        valueType: { name: 'IsoTimestamp', version: '1.0.0' },
      }),
      accessScope: sharedProp('accessScope', true),
      updatedAt: sharedProp('updatedAt', true),
    },
    optionalProperties: ['dueAt'],
    links: {},
    actions: {},
  },
  {
    apiName: 'EvidencedRecord',
    description: '具有明确判断来源（用户直述、行为推断或客观观察）并关联独立 Evidence 对象的认知与契约记录',
    properties: {
      id: sharedProp('id', true),
      title: sharedProp('title', true),
      basisKind: prop('成立依据类型（stated 用户明确陈述 / inferred 系统推断 / observed 客观观察）', basisKindSchema, false),
      accessScope: sharedProp('accessScope', true),
      updatedAt: sharedProp('updatedAt', true),
    },
    optionalProperties: ['basisKind'],
    links: {
      supportedBy: { target: 'Evidence', cardinality: 'many', required: false },
    },
    actions: {},
  },
];

// 6. Reusable Read-Only Submission Criteria Functions (Declarative Action Guards)
export const foundationGuardFunctionTypes = [
  {
    apiName: 'CheckObjectStatusIn',
    description: '声明式前置校验：检查目标对象当前 status 是否处于允许状态集合内',
    parameters: record({
      target: ref(),
      allowedStatuses: stringArray,
    }),
    returns: bool,
  },
  {
    apiName: 'CheckPersonMergeAllowed',
    description: '声明式前置校验：检查人物合并请求是否满足非本人源节点、非自合并且双方均未处于已合并态',
    parameters: record({
      sourcePerson: ref('Person'),
      targetPerson: ref('Person'),
    }),
    returns: bool,
    dependencies: { objectTypes: ['Person'] },
  },
  {
    apiName: 'CheckExternalSyncApprover',
    description: '声明式前置校验：检查外部动作单处于 pending_approval 且审批主体与发起主体职责分离',
    parameters: record({
      syncRecord: ref('ExternalSyncRecord'),
    }),
    returns: bool,
    dependencies: { objectTypes: ['ExternalSyncRecord'] },
  },
];

export const statusGuard = (paramName, allowedStatuses, message) => ({
  function: 'CheckObjectStatusIn',
  arguments: {
    target: { parameter: paramName },
    allowedStatuses: { literal: allowedStatuses },
  },
  message,
});
