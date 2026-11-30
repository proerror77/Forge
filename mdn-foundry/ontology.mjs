import {
  EXTERNAL_DISPATCH_TERMINAL_STATUSES,
  MILESTONE_LEGAL_TRANSITIONS,
  MILESTONE_TERMINAL_STATUSES,
  OPPORTUNITY_ACTIVE_STAGES,
  OPPORTUNITY_LEGAL_TRANSITIONS,
  OPPORTUNITY_TERMINAL_STAGES,
  SCHEDULE_EVENT_LEGAL_TRANSITIONS,
  SCHEDULE_EVENT_TERMINAL_STATUSES,
} from './implementation.mjs';

export {
  EXTERNAL_DISPATCH_TERMINAL_STATUSES,
  MILESTONE_LEGAL_TRANSITIONS,
  MILESTONE_TERMINAL_STATUSES,
  OPPORTUNITY_ACTIVE_STAGES,
  OPPORTUNITY_LEGAL_TRANSITIONS,
  OPPORTUNITY_TERMINAL_STAGES,
  SCHEDULE_EVENT_LEGAL_TRANSITIONS,
  SCHEDULE_EVENT_TERMINAL_STATUSES,
};

const text = { type: 'string', minLength: 1, maxLength: 2000 };
const longText = { type: 'string', minLength: 1, maxLength: 8000 };
const id = { type: 'string', minLength: 1, maxLength: 200 };
const key = { ...id, maxLength: 80, pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$' };
const timestamp = { type: 'string', format: 'date-time' };
const revision = { type: 'integer', minimum: 1 };
const nonNegativeNumber = { type: 'number', minimum: 0 };
const percentage = { type: 'number', minimum: 0, maximum: 100 };
const unitRatio = { type: 'number', minimum: 0, maximum: 1 };
const bool = { type: 'boolean' };
const stringList = { type: 'array', items: text, maxItems: 50 };
const choices = (...values) => ({ type: 'string', enum: values });

// ---------------------------------------------------------------------------
// Controlled Vocabularies (Enums)
// ---------------------------------------------------------------------------

const projectKind = choices('client_delivery', 'owned_product', 'internal_initiative');
const dataScope = choices('company_internal', 'project_restricted', 'client_confidential', 'public_safe');
const ipReusePolicy = choices('company_reusable', 'client_exclusive', 'joint_licensed', 'open_source', 'undetermined');
const commercialStage = choices('uncontracted', 'discussion', 'scoping', 'contracted', 'amendment', 'closed');
const deliveryStage = choices('not_started', 'in_progress', 'waiting_client', 'blocked', 'handover', 'delivered', 'paused', 'cancelled');
const deploymentStage = choices('not_applicable', 'staging', 'pilot', 'production', 'retired');
const acceptanceStage = choices('not_started', 'pending_review', 'partial', 'accepted', 'needs_changes');
const billingStage = choices('not_applicable', 'unbilled', 'invoiced', 'partial_paid', 'paid', 'disputed');

const commitmentState = choices('open', 'in_review', 'needs_changes', 'fulfilled');
const outcome = choices('accepted', 'needs_changes');
const confirmationState = choices('unconfirmed', 'provisional', 'confirmed', 'superseded', 'revoked');
const evidenceKind = choices(
  'confirmed_scope',
  'internal_verification',
  'acceptance_decision',
  'outreach_activity',
  'delivery_dispatch',
  'poc_learning',
  'handover_drill',
  'project_summary_source',
  'billing_receipt',
);

const orgRole = choices('client', 'partner', 'vendor', 'internal', 'prospect', 'mixed');
const partnerType = choices('channel', 'delivery', 'tech', 'referral', 'supplier', 'other');
const customerStatus = choices('target', 'contacted', 'proposal_sent', 'negotiation', 'signed', 'paused', 'churned');
const partnerStatus = choices('discussing', 'onboarding', 'active', 'paused', 'terminated');
const contactValidity = choices('reachable', 'pending');

const opportunityStage = choices('research', 'lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost');
const opportunityType = choices('sales', 'recruiting', 'financing', 'channel', 'research');
const isoCurrency = choices('USD', 'CNY', 'HKD', 'SGD', 'EUR', 'GBP', 'JPY', 'ZAR', 'AUD', 'CAD', 'CHF', 'INR', 'KRW', 'TWD');
const pricingStatus = choices('unpriced', 'indicative', 'quoted', 'contracted');

const workItemStatus = choices('todo', 'in_progress', 'blocked', 'done', 'cancelled');
const dependencyKind = choices('blocks', 'requires_input', 'depends_on', 'external_wait');
const dependencyStatus = choices('active', 'resolved', 'waived');
const decisionStatus = choices('pending', 'decided', 'superseded');
const assetKind = choices('website', 'engine', 'connector', 'template', 'ontology_pack', 'methodology', 'tool');
const reuseScope = choices('company_internal', 'client_reusable', 'open_source', 'project_bound');
const assetStatus = choices('active', 'beta', 'deprecated', 'archived');
const disclosureLevel = choices('company_internal', 'executive_only', 'partner_shareable', 'public');
const summaryKind = choices('milestone', 'blocker', 'risk', 'release', 'status_snapshot');
const summaryStatus = choices('active', 'stale', 'revoked');
const milestoneStatus = choices('scheduled', 'trigger_met', 'invoiced', 'paid', 'disputed', 'waived');
const commChannel = choices('wechat', 'feishu_im', 'feishu_mail', 'gmail');
const commTriageState = choices('ingested', 'signal_submitted', 'decision_escalated', 'archived_noise');
const commRelationshipClass = choices(
  'existing_client',
  'lead',
  'vendor_partner',
  'delivery_issue',
  'ads',
  'personal',
  'service',
  'internal',
  'ambiguous',
  'unknown',
);
const commClassifierMode = choices('deterministic_rule', 'override_rule', 'jev_structured', 'manual');
const aipConsultationStatus = choices('pending', 'proposed', 'approved', 'dismissed');
const aipRecommendedDisposition = choices(
  'archive_noise',
  'submit_sales_signal',
  'keep_decision_pending',
  'escalate_delivery_issue',
);
const scheduleEventKind = choices(
  'client_meeting',
  'sales_demo',
  'delivery_review',
  'partner_sync',
  'internal_meeting',
  'travel_business',
  'milestone_deadline',
);
const scheduleEventStatus = choices('tentative', 'confirmed', 'synced', 'completed', 'cancelled');
const calendarSyncState = choices('pending', 'synced', 'skipped', 'failed');
const calendarProvider = choices('feishu_primary', 'google_primary');
const scheduleSourceChannel = choices(
  'wechat',
  'feishu_im',
  'feishu_mail',
  'gmail',
  'sms',
  'phone_notif',
  'manual',
);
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
const externalGovernanceTier = choices('tier1_auto', 'tier2_hitl');
const externalDispatchStatus = choices(
  'draft',
  'pending_approval',
  'approved',
  'queued',
  'dispatched',
  'failed',
  'rejected',
  'cancelled',
);

const record = (properties, optional = []) => ({
  type: 'object',
  properties,
  required: Object.keys(properties).filter(name => !optional.includes(name)),
  additionalProperties: false,
});
const ref = type => record({ type: type ? choices(type) : id, id });
const refList = type => ({ type: 'array', items: ref(type), maxItems: 20 });

// ---------------------------------------------------------------------------
// Shared Properties & Interfaces (DRY / Composition over Repetition)
// ---------------------------------------------------------------------------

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
    apiName: 'sourceSystem',
    description: '来源系统',
    schema: id,
    required: false,
    typeClasses: [
      { kind: 'provenance', name: 'source-system' },
      { kind: 'provenance', name: 'source-tracking' },
    ],
    renderHints: { group: 'provenance' },
  },
  {
    apiName: 'sourceId',
    description: '来源稳定标识',
    schema: id,
    required: false,
    typeClasses: [
      { kind: 'provenance', name: 'source-id' },
      { kind: 'provenance', name: 'source-tracking' },
    ],
    renderHints: { group: 'provenance' },
  },
  {
    apiName: 'sourceVersion',
    description: '来源修订或内容摘要',
    schema: text,
    required: false,
    typeClasses: [
      { kind: 'provenance', name: 'source-version' },
      { kind: 'provenance', name: 'source-tracking' },
    ],
    renderHints: { group: 'provenance' },
  },
  {
    apiName: 'occurredAt',
    description: '事实发生时间',
    schema: timestamp,
    required: false,
    typeClasses: [
      { kind: 'temporal', name: 'occurred-at' },
      { kind: 'temporal', name: 'timestamp' },
    ],
    format: { kind: 'date', locale: 'zh-CN' },
    renderHints: { group: 'provenance' },
  },
  {
    apiName: 'recordedAt',
    description: '首次记录时间（创建后不可篡改）',
    schema: timestamp,
    required: false,
    typeClasses: [
      { kind: 'temporal', name: 'recorded-at' },
      { kind: 'temporal', name: 'timestamp' },
    ],
    format: { kind: 'date', locale: 'zh-CN' },
    renderHints: { group: 'provenance' },
  },
  {
    apiName: 'updatedAt',
    description: '最后更新时间',
    schema: timestamp,
    required: false,
    typeClasses: [
      { kind: 'temporal', name: 'updated-at' },
      { kind: 'temporal', name: 'timestamp' },
    ],
    format: { kind: 'date', locale: 'zh-CN' },
    renderHints: { group: 'provenance' },
  },
  {
    apiName: 'confirmationState',
    description: '确认状态',
    schema: confirmationState,
    required: false,
    typeClasses: [
      { kind: 'hubble', name: 'status' },
      { kind: 'formatting', name: 'badge' },
      { kind: 'governance', name: 'confirmation-state' },
    ],
    renderHints: { badge: true, tone: 'status', group: 'governance' },
  },
  {
    apiName: 'dueAt',
    description: '结构化到期时间',
    schema: timestamp,
    required: false,
    typeClasses: [
      { kind: 'temporal', name: 'deadline' },
      { kind: 'temporal', name: 'timestamp' },
    ],
    format: { kind: 'date', locale: 'zh-CN' },
    renderHints: { prominent: true, group: 'schedule' },
  },
];

const sharedProp = (sharedProperty, required = false, description, meta = {}) => ({
  sharedProperty,
  required,
  ...(description ? { description } : {}),
  ...meta,
});

const provenanceProperties = {
  sourceSystem: sharedProp('sourceSystem', false),
  sourceId: sharedProp('sourceId', false),
  sourceVersion: sharedProp('sourceVersion', false),
  occurredAt: sharedProp('occurredAt', false),
  recordedAt: sharedProp('recordedAt', false),
  updatedAt: sharedProp('updatedAt', false),
  confirmationState: sharedProp('confirmationState', false),
};

const provenanceInterfaceMapping = (overrides = {}) => ({
  properties: {
    sourceSystem: 'sourceSystem',
    sourceId: 'sourceId',
    sourceVersion: 'sourceVersion',
    occurredAt: 'occurredAt',
    recordedAt: 'recordedAt',
    updatedAt: 'updatedAt',
    confirmationState: 'confirmationState',
    ...overrides,
  },
  links: {},
  actions: {},
});

const accountableInterfaceMapping = (personLink) => ({
  properties: {},
  links: { accountablePerson: personLink },
  actions: {},
});

const provenanceInput = {
  sourceSystem: id,
  sourceId: id,
  sourceVersion: text,
  occurredAt: timestamp,
  confirmationState,
};
const provenanceInputKeys = Object.keys(provenanceInput);

const recordBlockerInterfaceParams = record({
  id: key,
  name: text,
  kind: dependencyKind,
  target: ref(),
  reason: text,
  project: ref('Project'),
  blockerOwnerPerson: ref('Person'),
  ...provenanceInput,
}, ['project', 'blockerOwnerPerson', ...provenanceInputKeys]);

const blockableInterfaceMapping = () => ({
  properties: { id: 'id', name: 'name' },
  links: { blockingDependencies: 'blockingDependencies' },
  actions: {
    recordBlocker: {
      action: 'RecordDependency',
      parameters: {
        id: 'id',
        name: 'name',
        kind: 'kind',
        target: 'blockedTarget',
        reason: 'reason',
        project: 'project',
        blockerOwnerPerson: 'blockerOwnerPerson',
        sourceSystem: 'sourceSystem',
        sourceId: 'sourceId',
        sourceVersion: 'sourceVersion',
        occurredAt: 'occurredAt',
        confirmationState: 'confirmationState',
      },
    },
  },
});

export const interfaceTypes = [
  {
    apiName: 'ProvenanceTracked',
    description: '具备统一来源溯源、不可变首次记录时间、更新时间与确认状态的对象接口',
    typeClasses: [
      { kind: 'role', name: 'lineage' },
      { kind: 'domain', name: 'governance' },
    ],
    renderHints: { prominent: true, category: 'provenance' },
    properties: {
      sourceSystem: sharedProp('sourceSystem', false),
      sourceId: sharedProp('sourceId', false),
      sourceVersion: sharedProp('sourceVersion', false),
      occurredAt: sharedProp('occurredAt', false),
      recordedAt: sharedProp('recordedAt', false),
      updatedAt: sharedProp('updatedAt', false),
      confirmationState: sharedProp('confirmationState', false),
    },
    optionalProperties: [],
    links: {},
    actions: {},
  },
  {
    apiName: 'Accountable',
    description: '具备规范责任人链接（accountablePerson → Person）的对象接口',
    typeClasses: [
      { kind: 'role', name: 'accountability' },
      { kind: 'domain', name: 'governance' },
    ],
    renderHints: { prominent: true, category: 'ownership' },
    properties: {},
    optionalProperties: [],
    links: {
      accountablePerson: { target: 'Person', cardinality: 'one', required: false },
    },
    actions: {},
  },
  {
    apiName: 'Blockable',
    description: '可被前置依赖或阻塞关系（Dependency）阻断的业务对象接口',
    typeClasses: [
      { kind: 'role', name: 'execution-gate' },
      { kind: 'domain', name: 'delivery' },
    ],
    renderHints: { prominent: true, category: 'execution' },
    properties: {
      id: sharedProp('id', true),
      name: sharedProp('name', true),
    },
    optionalProperties: [],
    links: {
      blockingDependencies: { target: 'Dependency', cardinality: 'many', required: true },
    },
    actions: {
      recordBlocker: {
        parameters: recordBlockerInterfaceParams,
        objectParameters: { target: 'Blockable' },
        required: true,
      },
    },
  },
];

const prop = (description, schema, required = true, meta = {}) => ({
  description,
  schema,
  required,
  ...meta,
});

const statusMeta = (group = 'lifecycle', prominent = true) => ({
  typeClasses: [
    { kind: 'hubble', name: 'status' },
    { kind: 'formatting', name: 'badge' },
  ],
  renderHints: { prominent, badge: true, tone: 'status', group },
});

const dateMeta = (group = 'schedule', prominent = false) => ({
  typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
  format: { kind: 'date', locale: 'zh-CN' },
  renderHints: { ...(prominent ? { prominent: true } : {}), group },
});

const currencyAmountMeta = (sensitive = false) => ({
  typeClasses: [
    { kind: 'hubble', name: 'currency-amount' },
    { kind: 'metric', name: 'monetary-value' },
    ...(sensitive ? [{ kind: 'security', name: 'sensitive-property' }] : []),
  ],
  format: {
    kind: 'currency',
    currency: 'USD',
    locale: 'en-US',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  },
  renderHints: { prominent: true, group: 'commercial', sensitive },
});

const actorAuditMeta = {
  typeClasses: [{ kind: 'audit', name: 'actor-client-id' }],
  renderHints: { group: 'governance' },
};

const sensitiveTextMeta = (group = 'commercial') => ({
  typeClasses: [{ kind: 'security', name: 'sensitive-property' }],
  renderHints: { group, sensitive: true },
});

const object = (apiName, displayName, description, properties, interfaces = {}, meta = {}) => ({
  apiName,
  displayName,
  description,
  primaryKey: 'id',
  titleProperty: 'name',
  interfaces,
  ...meta,
  properties: {
    id: sharedProp('id', true),
    name: sharedProp('name', true),
    ...properties,
  },
});

// ---------------------------------------------------------------------------
// Business Object Types (16)
// ---------------------------------------------------------------------------

const objects = [
  object('Project', '项目', '有明确目标、归属边界、业务所有者和主负责人的工作范围', {
    kind: prop('项目类别', projectKind, true, statusMeta('classification', true)),
    objective: prop('目标', text, true, { renderHints: { prominent: true, group: 'summary' } }),
    dataScope: prop('数据披露范围', dataScope, false, {
      typeClasses: [
        { kind: 'hubble', name: 'status' },
        { kind: 'formatting', name: 'badge' },
        { kind: 'security', name: 'row-policy-attribute' },
      ],
      renderHints: { prominent: true, badge: true, tone: 'security', group: 'governance' },
    }),
    ipReusePolicy: prop('IP 复用策略', ipReusePolicy, false, statusMeta('governance', false)),
    commercialStage: prop('商务阶段', commercialStage, false, statusMeta('commercial', true)),
    deliveryStage: prop('实施交付阶段', deliveryStage, false, statusMeta('delivery', true)),
    deploymentStage: prop('部署阶段', deploymentStage, false, statusMeta('delivery', false)),
    acceptanceStage: prop('验收阶段', acceptanceStage, false, statusMeta('delivery', true)),
    billingStage: prop('款项阶段', billingStage, false, statusMeta('commercial', false)),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
    Accountable: accountableInterfaceMapping('primaryOwnerPerson'),
    Blockable: blockableInterfaceMapping(),
  }, {
    typeClasses: [
      { kind: 'domain', name: 'delivery' },
      { kind: 'role', name: 'accountability' },
      { kind: 'security', name: 'row-policy-protected' },
    ],
    renderHints: { prominent: true, group: 'delivery', icon: 'briefcase' },
  }),

  object('Commitment', '承诺', '对明确对象作出、有责任人和交付条件的承诺', {
    dueCondition: prop('日期或触发条件', text, true, { renderHints: { prominent: true, group: 'schedule' } }),
    state: prop('承诺状态', commitmentState, true, statusMeta('delivery', true)),
    dueAt: sharedProp('dueAt', false),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
    Accountable: accountableInterfaceMapping('ownerPerson'),
    Blockable: blockableInterfaceMapping(),
  }, {
    typeClasses: [
      { kind: 'domain', name: 'delivery' },
      { kind: 'lifecycle', name: 'machinery-managed' },
      { kind: 'role', name: 'accountability' },
    ],
    renderHints: { prominent: true, group: 'delivery', icon: 'check-circle' },
  }),

  object('AcceptanceCriterion', '验收标准', '来自已确认范围、可用于判断交付版本的条件（支持 1:N 多项标准）', {
    requirement: prop('应验证的条件', text, true, { renderHints: { prominent: true, group: 'delivery' } }),
  }, {}, {
    typeClasses: [
      { kind: 'domain', name: 'delivery' },
      { kind: 'governance', name: 'acceptance-contract' },
    ],
    renderHints: { group: 'delivery', icon: 'list-checks' },
  }),

  object('DeliverableVersion', '交付版本', '带制品和版本标识的一次提交', {
    artifactRef: prop('制品引用', text, true, {
      typeClasses: [{ kind: 'provenance', name: 'artifact-locator' }],
      renderHints: { prominent: true, group: 'delivery' },
    }),
    version: prop('制品版本', key, true, statusMeta('delivery', true)),
    submittedAgainstRevision: prop('提交时核对的承诺修订', revision, true, {
      typeClasses: [{ kind: 'audit', name: 'revision-pin' }],
      format: { kind: 'number', locale: 'zh-CN', maximumFractionDigits: 0 },
      renderHints: { group: 'governance' },
    }),
  }, {}, {
    typeClasses: [
      { kind: 'domain', name: 'delivery' },
      { kind: 'role', name: 'lineage' },
    ],
    renderHints: { group: 'delivery', icon: 'package' },
  }),

  object('Evidence', '证据', '与已知业务事实关联的可追溯来源引用', {
    leadProcessing: prop('商务信号处理状态', choices('pending', 'applied'), false),
    salesFollowUp: prop('沟通中已确定的下一步', text, false),
    salesTargetRevision: prop('匹配时的商机修订号', revision, false),
    salesFollowUpApplied: prop('已更新商机下一步', bool, false),
    salesProjectKey: prop('已归户的项目键', key, false),
    kind: prop('证据类别', evidenceKind, true, statusMeta('provenance', true)),
    sourceRef: prop('来源定位', text, true, {
      typeClasses: [{ kind: 'provenance', name: 'source-locator' }],
      renderHints: { prominent: true, group: 'provenance' },
    }),
    sourceVersion: sharedProp('sourceVersion', true),
    occurredAt: sharedProp('occurredAt', true),
    recordedAt: sharedProp('recordedAt', true),
    updatedAt: sharedProp('updatedAt', false),
    sourceSystem: sharedProp('sourceSystem', false),
    sourceId: sharedProp('sourceId', false),
    confirmationState: sharedProp('confirmationState', false),
    notes: prop('脱敏关键结论或说明', text, false, { renderHints: { group: 'summary' } }),
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
  }, {
    typeClasses: [
      { kind: 'domain', name: 'governance' },
      { kind: 'role', name: 'lineage' },
    ],
    renderHints: { group: 'governance', icon: 'file-check' },
  }),

  object('AcceptanceReview', '验收结论', '授权人员依据约定标准对指定交付版本作出的结论', {
    result: prop('验收结论', outcome, true, statusMeta('governance', true)),
    authorityBasis: prop('结论确认权的依据', text, true, { renderHints: { prominent: true, group: 'governance' } }),
    recordedBy: prop('登记结论的身份', id, true, actorAuditMeta),
  }, {}, {
    typeClasses: [
      { kind: 'domain', name: 'delivery' },
      { kind: 'governance', name: 'hitl-gated' },
    ],
    renderHints: { prominent: true, group: 'delivery', icon: 'shield-check' },
  }),

  object('Organization', '组织', '可作为客户、合作方、供应商、潜在客户或内部主体的机构', {
    orgRole: prop('组织角色', orgRole, true, statusMeta('crm', true)),
    legalName: prop('法定名称（人工/合同核实字段，来源同步严禁覆盖）', text, false, {
      typeClasses: [{ kind: 'governance', name: 'user-wins-protected' }],
      renderHints: { prominent: true, group: 'identity' },
    }),
    aliases: prop('别名列表', stringList, false, { renderHints: { group: 'identity' } }),
    partnerType: prop('合作方类别', partnerType, false, statusMeta('crm', false)),
    customerStatus: prop('CRM 客户阶段状态', customerStatus, false, statusMeta('crm', true)),
    partnerStatus: prop('合作方推进状态', partnerStatus, false, statusMeta('crm', true)),
    industry: prop('所属行业', text, false, { renderHints: { prominent: true, group: 'crm' } }),
    sourceChannel: prop('来源渠道', text, false, { renderHints: { group: 'crm' } }),
    customerType: prop('客户类型', text, false, { renderHints: { group: 'crm' } }),
    cooperationMode: prop('合作模式', text, false, { renderHints: { group: 'crm' } }),
    notes: prop('非结构化备注（严禁堆砌结构化字段或敏感原文）', text, false, { renderHints: { group: 'summary' } }),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
  }, {
    typeClasses: [
      { kind: 'domain', name: 'crm' },
      { kind: 'ingestion', name: 'datasource-backed' },
    ],
    renderHints: { prominent: true, group: 'crm', icon: 'building' },
  }),

  object('Person', '联系人', '参与商业协作或项目交付的自然人（支持 M:N 归属多个组织）', {
    roleTitle: prop('岗位或业务角色', text, false, { renderHints: { prominent: true, group: 'crm' } }),
    contactValidity: prop('联系可达性', contactValidity, false, statusMeta('crm', true)),
    channelRef: prop('脱敏渠道引用', text, false, sensitiveTextMeta('crm')),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
  }, {
    typeClasses: [
      { kind: 'domain', name: 'crm' },
      { kind: 'ingestion', name: 'datasource-backed' },
      { kind: 'security', name: 'property-redacted' },
    ],
    renderHints: { prominent: true, group: 'crm', icon: 'user' },
  }),

  object('Opportunity', '商机', '有出处、责任人和下一步推进计划的潜在商业合作', {
    stage: prop('商机阶段', opportunityStage, true, statusMeta('commercial', true)),
    opportunityType: prop('商机类别', opportunityType, false, statusMeta('commercial', true)),
    amount: prop('预计金额（配合 ISO 4217 currency 使用）', nonNegativeNumber, false, currencyAmountMeta(false)),
    currency: prop('ISO 4217 币种', isoCurrency, false, statusMeta('commercial', true)),
    pricingStatus: prop('报价状态', pricingStatus, false, statusMeta('commercial', false)),
    winRate: prop('预计赢单率（0-100）', percentage, false, {
      typeClasses: [
        { kind: 'hubble', name: 'percentage' },
        { kind: 'metric', name: 'win-rate' },
      ],
      format: { kind: 'number', locale: 'zh-CN', minimumFractionDigits: 0, maximumFractionDigits: 1 },
      renderHints: { prominent: true, unit: '%', group: 'commercial' },
    }),
    salesFollowUpOwned: prop('由商务信号自动化维护下一步', bool, false),
    nextAction: prop('下一步动作', text, false, { renderHints: { prominent: true, group: 'execution' } }),
    nextActionDue: prop('下一步目标日期或条件', text, false, { renderHints: { group: 'schedule' } }),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
    Accountable: accountableInterfaceMapping('ownerPerson'),
  }, {
    typeClasses: [
      { kind: 'domain', name: 'crm' },
      { kind: 'domain', name: 'commercial' },
      { kind: 'lifecycle', name: 'machinery-managed' },
      { kind: 'role', name: 'accountability' },
    ],
    renderHints: { prominent: true, group: 'crm', icon: 'trending-up' },
  }),

  object('WorkItem', '工作项', '为兑现承诺或推进项目安排的具体执行事项', {
    status: prop('工作项状态', workItemStatus, true, statusMeta('execution', true)),
    progressRatio: prop('完成进度比例（0-1）', unitRatio, false, {
      typeClasses: [
        { kind: 'hubble', name: 'percentage' },
        { kind: 'metric', name: 'completion-ratio' },
      ],
      format: { kind: 'percent', locale: 'zh-CN', minimumFractionDigits: 0, maximumFractionDigits: 1 },
      renderHints: { prominent: true, group: 'execution' },
    }),
    description: prop('工作内容说明', text, false, { renderHints: { prominent: true, group: 'execution' } }),
    dueCondition: prop('日期或触发条件', text, false, { renderHints: { group: 'schedule' } }),
    dueAt: sharedProp('dueAt', false),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
    Accountable: accountableInterfaceMapping('ownerPerson'),
    Blockable: blockableInterfaceMapping(),
  }, {
    typeClasses: [
      { kind: 'domain', name: 'delivery' },
      { kind: 'role', name: 'accountability' },
    ],
    renderHints: { group: 'execution', icon: 'check-square' },
  }),

  object('Dependency', '依赖与阻塞', '影响承诺、工作项、项目或商业节点推进的前置依赖与阻塞关系（通过唯一显式链接指向 Blockable 对象）', {
    kind: prop('依赖类型', dependencyKind, true, statusMeta('execution', true)),
    status: prop('依赖状态', dependencyStatus, true, statusMeta('execution', true)),
    reason: prop('阻塞或依赖原因', text, true, { renderHints: { prominent: true, group: 'execution' } }),
    resolvedAt: prop('解除时间', timestamp, false, dateMeta('schedule', false)),
    resolutionNote: prop('解除说明', text, false, { renderHints: { group: 'execution' } }),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
    Accountable: accountableInterfaceMapping('blockerOwnerPerson'),
  }, {
    typeClasses: [
      { kind: 'domain', name: 'delivery' },
      { kind: 'role', name: 'execution-gate' },
      { kind: 'role', name: 'accountability' },
    ],
    renderHints: { prominent: true, group: 'execution', icon: 'alert-triangle' },
  }),

  object('Decision', '决定事项', '需要明确决策人、影响范围与依据的经营或交付决定', {
    question: prop('待决问题', text, true, { renderHints: { prominent: true, group: 'governance' } }),
    status: prop('决定状态', decisionStatus, true, statusMeta('governance', true)),
    affectedScope: prop('影响范围', text, true, { renderHints: { prominent: true, group: 'governance' } }),
    optionsSummary: prop('候选方案摘要', text, false, { renderHints: { group: 'governance' } }),
    decisionOutcome: prop('最终决定（被替代时永久保留原定案结论）', text, false, { renderHints: { prominent: true, group: 'governance' } }),
    rationale: prop('决策依据（被替代时永久保留原定案依据）', text, false, { renderHints: { group: 'governance' } }),
    dueAt: sharedProp('dueAt', false),
    decidedAt: prop('作出决定时间（被替代时永久保留）', timestamp, false, dateMeta('governance', false)),
    decidedBy: prop('登记决定身份（被替代时永久保留）', id, false, actorAuditMeta),
    supersededAt: prop('被替代时间', timestamp, false, dateMeta('governance', false)),
    supersededByActor: prop('执行替代操作的身份', id, false, actorAuditMeta),
    supersededReason: prop('替代原因说明', text, false, { renderHints: { group: 'governance' } }),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
    Accountable: accountableInterfaceMapping('deciderPerson'),
  }, {
    typeClasses: [
      { kind: 'domain', name: 'governance' },
      { kind: 'lifecycle', name: 'machinery-managed' },
      { kind: 'governance', name: 'hitl-gated' },
      { kind: 'role', name: 'accountability' },
    ],
    renderHints: { prominent: true, group: 'governance', icon: 'scale' },
  }),

  object('Asset', '公司资产', '公司拥有或获准维护复用的网站、引擎、连接器、模板与方法论资产', {
    assetKind: prop('资产类别', assetKind, true, statusMeta('assets', true)),
    version: prop('资产版本', key, true, statusMeta('assets', true)),
    reuseScope: prop('复用范围', reuseScope, true, statusMeta('governance', true)),
    status: prop('资产状态', assetStatus, true, statusMeta('assets', true)),
    canonicalRef: prop('规范定位或网址引用', text, false, { renderHints: { prominent: true, group: 'assets' } }),
    description: prop('资产说明', text, false, { renderHints: { group: 'summary' } }),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
    Accountable: accountableInterfaceMapping('maintainerPerson'),
  }, {
    typeClasses: [
      { kind: 'domain', name: 'commercial' },
      { kind: 'role', name: 'accountability' },
    ],
    renderHints: { group: 'assets', icon: 'layers' },
  }),

  object('ProjectSummary', '项目摘要', '来自独立项目本体获准发布的跨项目经营摘要', {
    sourceInstallation: prop('来源安装标识', id, true, { renderHints: { group: 'provenance' } }),
    sourceOntology: prop('来源本体标识', id, true, { renderHints: { group: 'provenance' } }),
    sourceObjectId: prop('来源对象标识', id, true, { renderHints: { group: 'provenance' } }),
    summaryVersion: prop('摘要版本', key, true, statusMeta('federation', true)),
    occurredAt: sharedProp('occurredAt', true),
    disclosureLevel: prop('披露级别', disclosureLevel, true, {
      typeClasses: [
        { kind: 'hubble', name: 'status' },
        { kind: 'formatting', name: 'badge' },
        { kind: 'security', name: 'row-policy-attribute' },
      ],
      renderHints: { prominent: true, badge: true, tone: 'security', group: 'governance' },
    }),
    status: prop('摘要状态', summaryStatus, true, statusMeta('federation', true)),
    summaryKind: prop('摘要类别', summaryKind, false, statusMeta('federation', true)),
    summaryText: prop('摘要正文', longText, false, { renderHints: { prominent: true, group: 'summary' } }),
    expiresAt: prop('过期时间（须晚于 occurredAt）', timestamp, false, dateMeta('schedule', false)),
    revocationReason: prop('撤销原因', text, false, { renderHints: { group: 'governance' } }),
    recordedAt: sharedProp('recordedAt', false),
    updatedAt: sharedProp('updatedAt', false),
    confirmationState: sharedProp('confirmationState', false),
  }, {
    ProvenanceTracked: provenanceInterfaceMapping({
      sourceSystem: 'sourceInstallation',
      sourceId: 'sourceObjectId',
      sourceVersion: 'summaryVersion',
    }),
  }, {
    typeClasses: [
      { kind: 'domain', name: 'federation' },
      { kind: 'security', name: 'row-policy-protected' },
      { kind: 'role', name: 'lineage' },
    ],
    renderHints: { prominent: true, group: 'federation', icon: 'file-text' },
  }),

  object('CommercialMilestone', '商业节点', '衔接合同或 SOW 条款、付款触发条件、承诺与收款状态的商业节点', {
    contractRef: prop('合同或 SOW 引用', text, true, { renderHints: { prominent: true, group: 'commercial' } }),
    triggerCondition: prop('付款触发条件', text, true, { renderHints: { prominent: true, group: 'commercial' } }),
    status: prop('款项节点状态', milestoneStatus, true, statusMeta('commercial', true)),
    amount: prop('节点金额', nonNegativeNumber, false, currencyAmountMeta(true)),
    currency: prop('ISO 4217 币种', isoCurrency, false, statusMeta('commercial', true)),
    dueAt: sharedProp('dueAt', false),
    invoiceRef: prop('发票或账单引用', text, false, sensitiveTextMeta('commercial')),
    paymentEvidenceRef: prop('收款凭证引用', text, false, sensitiveTextMeta('commercial')),
    requiresAcceptedCommitment: prop('是否要求关联承诺已获正式验收', bool, false, {
      typeClasses: [{ kind: 'governance', name: 'cross-process-gate' }],
      renderHints: { prominent: true, group: 'governance' },
    }),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
    Blockable: blockableInterfaceMapping(),
  }, {
    typeClasses: [
      { kind: 'domain', name: 'commercial' },
      { kind: 'lifecycle', name: 'machinery-managed' },
      { kind: 'security', name: 'property-redacted' },
    ],
    renderHints: { prominent: true, group: 'commercial', icon: 'dollar-sign' },
  }),

  object('CommunicationIntake', '沟通线索摄入单', '跨渠道脱敏沟通线索摄入与本体自动分诊载体（归档噪音 / 派发商务信号 / 升级待决事项）', {
    channel: prop('来源沟通渠道', commChannel, true, statusMeta('intake', true)),
    triageState: prop('本体自动分诊状态', commTriageState, true, statusMeta('intake', true)),
    relationshipClass: prop('沟通对象关系类别', commRelationshipClass, true, statusMeta('intake', true)),
    sellerSide: prop('是否为卖方商务角色', bool, true, { renderHints: { prominent: true, group: 'intake' } }),
    actionableSales: prop('是否包含可推进商机信号', bool, true, { renderHints: { prominent: true, group: 'intake' } }),
    confidence: prop('分类置信度（0-100）', percentage, true, {
      typeClasses: [
        { kind: 'hubble', name: 'percentage' },
        { kind: 'metric', name: 'confidence' },
      ],
      format: { kind: 'number', locale: 'zh-CN', minimumFractionDigits: 0, maximumFractionDigits: 1 },
      renderHints: { prominent: true, unit: '%', group: 'intake' },
    }),
    projectKey: prop('项目归户稳定键', key, true, { renderHints: { group: 'intake' } }),
    peerLabel: prop('脱敏对方或群组显示标签', text, true, { renderHints: { prominent: true, group: 'intake' } }),
    peerFingerprint: prop('对方身份脱敏指纹', key, true, { renderHints: { group: 'provenance' } }),
    topicSummary: prop('脱敏一句话业务摘要', text, true, { renderHints: { prominent: true, group: 'intake' } }),
    classifierMode: prop('分类器判定模式', commClassifierMode, true, statusMeta('intake', false)),
    dataScope: prop('数据披露范围', dataScope, true, statusMeta('security', false)),
    proposedNextAction: prop('建议商机下一步动作（脱敏）', text, false, { renderHints: { group: 'execution' } }),
    targetOpportunityRevision: prop('匹配时的目标商机修订号', revision, false, { renderHints: { group: 'provenance' } }),
    triageReason: prop('采集侧分类依据说明', text, false, { renderHints: { group: 'intake' } }),
    triageOutcome: prop('本体分诊结果摘要', text, false, { renderHints: { prominent: true, group: 'intake' } }),
    aipConsultationStatus: prop('AIP 认知会诊状态', aipConsultationStatus, false, statusMeta('aip', true)),
    aipRecommendedDisposition: prop('AIP 会诊建议处置方向', aipRecommendedDisposition, false, statusMeta('aip', true)),
    aipConsultationSummary: prop('AIP 会诊结论与依据（已脱敏）', longText, false, { renderHints: { prominent: true, group: 'aip' } }),
    aipConfidence: prop('AIP 会诊置信度（0-100）', percentage, false, {
      typeClasses: [
        { kind: 'hubble', name: 'percentage' },
        { kind: 'metric', name: 'confidence' },
      ],
      format: { kind: 'number', locale: 'zh-CN', minimumFractionDigits: 0, maximumFractionDigits: 1 },
      renderHints: { prominent: false, unit: '%', group: 'aip' },
    }),
    aipModel: prop('执行 AIP 会诊的模型标识', text, false, { renderHints: { group: 'aip' } }),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
    Accountable: accountableInterfaceMapping('ownerPerson'),
  }, {
    typeClasses: [
      { kind: 'domain', name: 'commercial' },
      { kind: 'lifecycle', name: 'machinery-managed' },
      { kind: 'role', name: 'intake' },
      { kind: 'security', name: 'restricted-intake' },
    ],
    renderHints: { prominent: true, group: 'commercial', icon: 'inbox' },
  }),

  object('ScheduleEvent', '公司行程', '公司业务排期与对外/内部行程（严格仅限公司业务行程，私人行程物理隔离不得入账）', {
    eventKind: prop('公司行程类型', scheduleEventKind, true, statusMeta('schedule', true)),
    status: prop('行程生命周期状态', scheduleEventStatus, true, statusMeta('schedule', true)),
    startAt: prop('行程开始时间（ISO-8601）', timestamp, true, {
      typeClasses: [
        { kind: 'temporal', name: 'timestamp' },
      ],
      format: { kind: 'date', locale: 'zh-CN' },
      renderHints: { prominent: true, group: 'schedule' },
    }),
    endAt: prop('行程结束时间（ISO-8601）', timestamp, true, {
      typeClasses: [
        { kind: 'temporal', name: 'timestamp' },
      ],
      format: { kind: 'date', locale: 'zh-CN' },
      renderHints: { prominent: true, group: 'schedule' },
    }),
    location: prop('地点或会议室/线上会议说明（已脱敏）', text, false, { renderHints: { group: 'schedule' } }),
    agendaSummary: prop('脱敏议程摘要与关联业务说明', longText, false, { renderHints: { prominent: true, group: 'schedule' } }),
    sourceChannel: prop('行程来源渠道', scheduleSourceChannel, true, statusMeta('provenance', false)),
    externalCalendarProvider: prop('同步目标外部日历提供方', calendarProvider, false, statusMeta('calendar', false)),
    externalCalendarEventId: prop('外部日历事件 ID（飞书 event_id）', id, false, { renderHints: { group: 'calendar' } }),
    calendarSyncState: prop('外部日历同步状态', calendarSyncState, true, statusMeta('calendar', true)),
    dataScope: prop('数据披露范围', dataScope, true, statusMeta('security', false)),
    dedupeKey: prop('公司行程幂等去重稳定键', key, true, { renderHints: { group: 'provenance' } }),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
    Accountable: accountableInterfaceMapping('ownerPerson'),
  }, {
    typeClasses: [
      { kind: 'domain', name: 'delivery' },
      { kind: 'lifecycle', name: 'machinery-managed' },
      { kind: 'role', name: 'schedule' },
    ],
    renderHints: { prominent: true, group: 'execution', icon: 'calendar' },
  }),

  object('ExternalDispatch', '外部系统受控动作单', '飞书（日历/消息/邮件/任务/云文档/云盘）与 Google Workspace（Gmail/Calendar/Drive）的分级治理外部执行载体（Tier 1 本人自控动作经 action_effects 自动执行；Tier 2 对外发信/外邀/共享须人工批准后执行）', {
    connector: prop('外部连接器类型', externalConnector, true, statusMeta('external', true)),
    operation: prop('外部动作操作类型', externalOperation, true, statusMeta('external', true)),
    governanceTier: prop('治理分级（tier1_auto / tier2_hitl）', externalGovernanceTier, true, statusMeta('governance', true)),
    status: prop('外部执行生命周期状态', externalDispatchStatus, true, statusMeta('external', true)),
    targetSummary: prop('脱敏目标摘要（收件人/日历/文档标识）', text, true, { renderHints: { prominent: true, group: 'external' } }),
    payloadJson: prop('结构化外部动作载荷 JSON', longText, true, { renderHints: { group: 'external' } }),
    externalResourceId: prop('外部系统返回的资源或消息 ID', id, false, { renderHints: { prominent: true, group: 'external' } }),
    approvalNote: prop('人工审批/驳回说明', text, false, { renderHints: { group: 'governance' } }),
    dispatchReceipt: prop('外部执行回执摘要或失败诊断', text, false, { renderHints: { group: 'external' } }),
    dataScope: prop('数据披露范围', dataScope, true, statusMeta('security', false)),
    dedupeKey: prop('外部动作幂等去重稳定键', key, true, { renderHints: { group: 'provenance' } }),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
    Accountable: accountableInterfaceMapping('ownerPerson'),
  }, {
    typeClasses: [
      { kind: 'domain', name: 'governance' },
      { kind: 'lifecycle', name: 'machinery-managed' },
      { kind: 'role', name: 'external-dispatch' },
    ],
    renderHints: { prominent: true, group: 'execution', icon: 'send' },
  }),
];

export const businessObjectTypeNames = objects.map(item => item.apiName);

// ---------------------------------------------------------------------------
// Type Groups (for Workbench & Scoped OSDK Discovery)
// ---------------------------------------------------------------------------

export const typeGroups = [
  {
    apiName: 'CrmMasterData',
    displayName: 'CRM 关系与商机主数据',
    description: '外部 CRM 同步与人工核实的组织、联系人、商机、接触证据与跨渠道沟通线索摄入单',
    objectTypes: ['Organization', 'Person', 'Opportunity', 'Evidence', 'CommunicationIntake'],
  },
  {
    apiName: 'DeliveryGovernance',
    displayName: '项目交付与验收闭环',
    description: '项目边界、承诺、多项验收标准、交付版本与独立验收结论',
    objectTypes: ['Project', 'Commitment', 'AcceptanceCriterion', 'DeliverableVersion', 'AcceptanceReview'],
  },
  {
    apiName: 'ExecutionAndDecisions',
    displayName: '执行阻塞、经营决策、公司行程与外部受控动作',
    description: '执行工作项、Blockable 依赖阻塞、经营决定事项、公司业务排期行程与飞书/GWS 外部动作审计单',
    objectTypes: ['WorkItem', 'Dependency', 'Decision', 'ScheduleEvent', 'ExternalDispatch'],
  },
  {
    apiName: 'CommercialAndAssets',
    displayName: '商业节点与公司资产',
    description: '合同款项节点与公司可复用产品/工具资产',
    objectTypes: ['CommercialMilestone', 'Asset'],
  },
  {
    apiName: 'FederatedReporting',
    displayName: '跨项目联邦摘要',
    description: 'EIGOS / TOC / 客户独立项目本体获准发布的经营摘要',
    objectTypes: ['ProjectSummary'],
  },
];

// ---------------------------------------------------------------------------
// Link Types (53 explicit typed graph relationships — zero string pseudo-FKs)
// ---------------------------------------------------------------------------

function classifyLink(apiName, fromType, toType) {
  if (toType === 'Person' || fromType === 'Person') {
    const isAccountable = /(?:(?:Owner|Decider|Maintainer|Reviewer)Person|IntakeOwner|ScheduleEventOwner|ExternalDispatchOwner)$/.test(apiName);
    return {
      typeClasses: [
        { kind: 'domain', name: isAccountable ? 'governance' : 'crm' },
        { kind: 'role', name: isAccountable ? 'accountability' : 'crm-relationship' },
      ],
      renderHints: { prominent: true, category: isAccountable ? 'accountability' : 'crm' },
    };
  }
  if (fromType === 'ExternalDispatch' || toType === 'ExternalDispatch') {
    return {
      typeClasses: [
        { kind: 'domain', name: 'governance' },
        { kind: 'role', name: 'external-dispatch-context' },
      ],
      renderHints: { prominent: true, category: 'governance' },
    };
  }
  if (fromType === 'ScheduleEvent' || toType === 'ScheduleEvent') {
    return {
      typeClasses: [
        { kind: 'domain', name: 'delivery' },
        { kind: 'role', name: 'schedule-context' },
      ],
      renderHints: { prominent: true, category: 'schedule' },
    };
  }
  if (toType === 'Evidence' || fromType === 'Evidence') {
    return {
      typeClasses: [
        { kind: 'domain', name: 'governance' },
        { kind: 'role', name: 'lineage' },
      ],
      renderHints: { prominent: true, category: 'evidence' },
    };
  }
  if (fromType === 'CommunicationIntake' || toType === 'CommunicationIntake') {
    return {
      typeClasses: [
        { kind: 'domain', name: 'commercial' },
        { kind: 'role', name: toType === 'Decision' ? 'intake-escalation' : 'intake-routing' },
      ],
      renderHints: { prominent: true, category: 'intake' },
    };
  }
  if (apiName.startsWith('DependencyBlocked')) {
    return {
      typeClasses: [
        { kind: 'domain', name: 'delivery' },
        { kind: 'role', name: 'execution-gate' },
      ],
      renderHints: { prominent: true, category: 'blocker' },
    };
  }
  if (fromType === 'CommercialMilestone' || toType === 'CommercialMilestone') {
    return {
      typeClasses: [
        { kind: 'domain', name: 'commercial' },
        { kind: 'role', name: 'commercial-settlement' },
      ],
      renderHints: { prominent: true, category: 'commercial' },
    };
  }
  if (fromType === 'ProjectSummary' || toType === 'ProjectSummary') {
    return {
      typeClasses: [
        { kind: 'domain', name: 'federation' },
        { kind: 'role', name: 'lineage' },
      ],
      renderHints: { prominent: true, category: 'federation' },
    };
  }
  if (fromType === 'Organization' || toType === 'Organization') {
    const isOwnership = /(?:Owner|Commissioner|Executor|Recipient)Org$/.test(apiName);
    return {
      typeClasses: [
        { kind: 'domain', name: isOwnership ? 'governance' : 'crm' },
        { kind: 'role', name: isOwnership ? 'accountability' : 'crm-relationship' },
      ],
      renderHints: { prominent: true, category: isOwnership ? 'accountability' : 'crm' },
    };
  }
  return {
    typeClasses: [
      { kind: 'domain', name: 'delivery' },
      { kind: 'role', name: 'delivery-hierarchy' },
    ],
    renderHints: { prominent: true, category: 'delivery' },
  };
}

const link = (apiName, description, fromType, fromName, toType, toName, toCard = 'many', fromCard = 'one') => ({
  apiName,
  description,
  from: { type: fromType, name: fromName, cardinality: fromCard },
  to: { type: toType, name: toName, cardinality: toCard },
  ...classifyLink(apiName, fromType, toType),
});

const links = [
  // Core delivery loop
  link('CommitmentProject', '承诺归属项目', 'Commitment', 'project', 'Project', 'commitments'),
  link('CriterionCommitment', '承诺对应的已确认验收标准（1:N）', 'AcceptanceCriterion', 'commitment', 'Commitment', 'criteria', 'many', 'one'),
  link('CommitmentScopeEvidence', '承诺的范围来源', 'Commitment', 'scopeEvidence', 'Evidence', 'confirmedCommitment', 'one'),
  link('CommitmentCurrentDelivery', '承诺当前待验收或已验收的交付版本', 'Commitment', 'currentDelivery', 'DeliverableVersion', 'currentForCommitment', 'one'),
  link('DeliveryCommitment', '提交的版本对应承诺', 'DeliverableVersion', 'commitment', 'Commitment', 'deliveryVersions'),
  link('DeliveryVerification', '该版本的内部验证', 'DeliverableVersion', 'verification', 'Evidence', 'verifiedDelivery', 'one'),
  link('ReviewDelivery', '结论只适用于对应提交版本', 'AcceptanceReview', 'delivery', 'DeliverableVersion', 'review', 'one'),
  link('ReviewCriterion', '作出结论采用的标准', 'AcceptanceReview', 'criterion', 'AcceptanceCriterion', 'reviews'),
  link('ReviewEvidence', '确认结论的来源', 'AcceptanceReview', 'decisionEvidence', 'Evidence', 'recordedReview', 'one'),

  // CRM, Organization resolution & Evidence links
  link('PersonOrganization', '联系人所属组织（M:N）', 'Person', 'organizations', 'Organization', 'people', 'many', 'many'),
  link('OrganizationMergedInto', '已归并别名组织指向主组织', 'Organization', 'mergedInto', 'Organization', 'mergedAliases'),
  link('OrganizationMergeDecision', '组织归并所依据的已定案决定', 'Organization', 'mergeDecision', 'Decision', 'mergedOrganizations'),
  link('OpportunityOrganization', '商机对应组织', 'Opportunity', 'organization', 'Organization', 'opportunities'),
  link('OpportunityPrimaryContact', '商机主联系人', 'Opportunity', 'primaryContact', 'Person', 'primaryOpportunities'),
  link('ProjectOrganization', '项目关联委托组织', 'Project', 'clientOrganization', 'Organization', 'clientProjects'),
  link('ProjectOpportunity', '项目来源商机', 'Project', 'originOpportunity', 'Opportunity', 'projects'),
  link('EvidenceOrganization', '证据关联组织（如 CRM 接触活动）', 'Evidence', 'organization', 'Organization', 'evidences'),
  link('EvidenceSalesOwner', '已确认商务信号的商机负责人', 'Evidence', 'salesOwner', 'Person', 'assignedSalesEvidence'),
  link('EvidenceOpportunity', '证据关联商机（如 CRM 接触活动）', 'Evidence', 'opportunity', 'Opportunity', 'evidences'),

  // Execution & Blockable Dependency links (all 4 Blockable types)
  link('WorkItemProject', '工作项归属项目', 'WorkItem', 'project', 'Project', 'workItems'),
  link('WorkItemCommitment', '工作项服务于指定承诺', 'WorkItem', 'commitment', 'Commitment', 'workItems'),
  link('DependencyProject', '依赖归属项目', 'Dependency', 'project', 'Project', 'dependencies'),
  link('DependencyBlockedCommitment', '依赖阻塞指定承诺', 'Dependency', 'blockedCommitment', 'Commitment', 'blockingDependencies'),
  link('DependencyBlockedWorkItem', '依赖阻塞指定工作项', 'Dependency', 'blockedWorkItem', 'WorkItem', 'blockingDependencies'),
  link('DependencyBlockedProject', '依赖阻塞指定项目', 'Dependency', 'blockedProject', 'Project', 'blockingDependencies'),
  link('DependencyBlockedMilestone', '依赖阻塞指定商业节点', 'Dependency', 'blockedMilestone', 'CommercialMilestone', 'blockingDependencies'),

  // Decision, Asset, Federation & Commercial links
  link('DecisionProject', '决定事项归属项目', 'Decision', 'project', 'Project', 'decisions'),
  link('DecisionEvidence', '决定依据证据', 'Decision', 'basisEvidence', 'Evidence', 'supportedDecision', 'one'),
  link('DecisionSupersedes', '旧决定指向替代它的新决定', 'Decision', 'supersededBy', 'Decision', 'supersedes'),
  link('AssetProject', '资产关联所属项目', 'Asset', 'project', 'Project', 'assets'),
  link('ProjectSummaryProject', '联邦摘要关联公司侧项目', 'ProjectSummary', 'project', 'Project', 'summaries'),
  link('SummarySupersedes', '新项目摘要指向其替代的旧摘要', 'ProjectSummary', 'supersedes', 'ProjectSummary', 'supersededBy'),
  link('ProjectSummaryEvidence', '项目摘要关联来源证据对象', 'ProjectSummary', 'evidence', 'Evidence', 'projectSummaries'),
  link('CommercialMilestoneProject', '商业节点归属项目', 'CommercialMilestone', 'project', 'Project', 'commercialMilestones'),
  link('CommercialMilestoneCommitment', '商业节点关联的验收承诺', 'CommercialMilestone', 'commitment', 'Commitment', 'commercialMilestones'),
  link('CommercialMilestoneReceipt', '商业节点收款凭证', 'CommercialMilestone', 'paymentReceipt', 'Evidence', 'recordedMilestone', 'one'),

  // Canonical Person / Organization Ownership, Decision & Review Links (13 links — single source of truth)
  link('ProjectBusinessOwnerOrg', '项目业务所有者规范组织', 'Project', 'businessOwnerOrg', 'Organization', 'ownedProjects'),
  link('ProjectPrimaryOwnerPerson', '项目主负责人规范联系人', 'Project', 'primaryOwnerPerson', 'Person', 'ownedProjects'),
  link('ProjectCommissionerOrg', '项目委托方规范组织', 'Project', 'commissionerOrg', 'Organization', 'commissionedProjects'),
  link('ProjectExecutorOrg', '项目执行方规范组织', 'Project', 'executorOrg', 'Organization', 'executedProjects'),
  link('CommitmentOwnerPerson', '承诺主负责人规范联系人', 'Commitment', 'ownerPerson', 'Person', 'ownedCommitments'),
  link('CommitmentRecipientOrg', '承诺对象规范组织', 'Commitment', 'recipientOrg', 'Organization', 'receivedCommitments'),
  link('OpportunityOwnerPerson', '商机主负责人规范联系人', 'Opportunity', 'ownerPerson', 'Person', 'ownedOpportunities'),
  link('WorkItemOwnerPerson', '工作项主负责人规范联系人', 'WorkItem', 'ownerPerson', 'Person', 'ownedWorkItems'),
  link('DependencyBlockerOwnerPerson', '解除阻塞责任人规范联系人', 'Dependency', 'blockerOwnerPerson', 'Person', 'ownedBlockers'),
  link('DecisionDeciderPerson', '决定事项决策人规范联系人', 'Decision', 'deciderPerson', 'Person', 'assignedDecisions'),
  link('AssetOwnerOrg', '公司资产所有者规范组织', 'Asset', 'ownerOrg', 'Organization', 'ownedAssets'),
  link('AssetMaintainerPerson', '公司资产维护责任人规范联系人', 'Asset', 'maintainerPerson', 'Person', 'maintainedAssets'),
  link('ReviewReviewerPerson', '验收结论作出人规范联系人', 'AcceptanceReview', 'reviewerPerson', 'Person', 'acceptanceReviews'),

  // Promptless Communication Intake & Ontology-Native Triage links (5 links)
  link('CommunicationIntakeOrganization', '沟通线索摄入单匹配的组织', 'CommunicationIntake', 'matchedOrganization', 'Organization', 'communicationIntakes'),
  link('CommunicationIntakeOpportunity', '沟通线索摄入单匹配的商机', 'CommunicationIntake', 'matchedOpportunity', 'Opportunity', 'communicationIntakes'),
  link('CommunicationIntakeOwner', '沟通线索摄入单责任人', 'CommunicationIntake', 'ownerPerson', 'Person', 'communicationIntakes'),
  link('CommunicationIntakeEvidence', '沟通线索摄入单派生的商务信号证据', 'CommunicationIntake', 'emittedEvidence', 'Evidence', 'sourceIntake'),
  link('CommunicationIntakeDecision', '沟通线索摄入单升级的待决事项', 'CommunicationIntake', 'escalatedDecision', 'Decision', 'sourceIntakes'),

  // Company ScheduleEvent links (6 links — strictly company schedules only, personal schedules never enter MDNCompany)
  link('ScheduleEventOwner', '公司行程主责任人', 'ScheduleEvent', 'ownerPerson', 'Person', 'scheduleEvents'),
  link('ScheduleEventOrganization', '公司行程关联客户/合作组织', 'ScheduleEvent', 'organization', 'Organization', 'scheduleEvents'),
  link('ScheduleEventOpportunity', '公司行程关联商机', 'ScheduleEvent', 'opportunity', 'Opportunity', 'scheduleEvents'),
  link('ScheduleEventProject', '公司行程关联项目', 'ScheduleEvent', 'project', 'Project', 'scheduleEvents'),
  link('ScheduleEventCommitment', '公司行程关联承诺', 'ScheduleEvent', 'commitment', 'Commitment', 'scheduleEvents'),
  link('ScheduleEventIntake', '公司行程来源沟通线索单', 'ScheduleEvent', 'sourceIntake', 'CommunicationIntake', 'scheduleEvents'),

  // Governed External Dispatch links (5 links — Feishu & GWS transactional action_effects audit)
  link('ExternalDispatchOwner', '外部动作单主责任人', 'ExternalDispatch', 'ownerPerson', 'Person', 'externalDispatches'),
  link('ExternalDispatchOrganization', '外部动作单关联客户/合作组织', 'ExternalDispatch', 'organization', 'Organization', 'externalDispatches'),
  link('ExternalDispatchOpportunity', '外部动作单关联商机', 'ExternalDispatch', 'opportunity', 'Opportunity', 'externalDispatches'),
  link('ExternalDispatchProject', '外部动作单关联项目', 'ExternalDispatch', 'project', 'Project', 'externalDispatches'),
  link('ExternalDispatchScheduleEvent', '外部动作单关联公司行程', 'ExternalDispatch', 'scheduleEvent', 'ScheduleEvent', 'externalDispatches'),
];

export const businessLinkTypeNames = links.map(item => item.apiName);

// ---------------------------------------------------------------------------
// Backing Data Sources (Real Indexing Ingestion Only; Edit-Only Fields Excluded)
// ---------------------------------------------------------------------------

const sourceSnapshotParams = record({
  items: { type: 'array', items: { type: 'object' }, maxItems: 500 },
}, ['items']);
const sourceSnapshotReturns = record({
  sourceSystem: id,
  items: { type: 'array', items: { type: 'object' } },
});

const sourceFunctions = [
  {
    apiName: 'ReadCrmOrganizationSnapshot',
    description: '读取外部 CRM 组织主数据快照（仅覆盖系统同步字段，排除人工核实与编辑态字段）',
    parameters: sourceSnapshotParams,
    returns: sourceSnapshotReturns,
  },
  {
    apiName: 'ReadCrmPersonSnapshot',
    description: '读取外部 CRM 脱敏联系人快照（仅覆盖系统同步字段，排除人工编辑态字段）',
    parameters: sourceSnapshotParams,
    returns: sourceSnapshotReturns,
  },
];

export const dataSources = [
  {
    apiName: 'CrmOrganizationSource',
    objectType: 'Organization',
    function: 'ReadCrmOrganizationSnapshot',
    properties: {
      id: 'id',
      name: 'name',
      orgRole: 'orgRole',
      aliases: 'aliases',
      partnerType: 'partnerType',
      customerStatus: 'customerStatus',
      partnerStatus: 'partnerStatus',
      industry: 'industry',
      sourceChannel: 'sourceChannel',
      customerType: 'customerType',
      cooperationMode: 'cooperationMode',
      notes: 'notes',
      sourceSystem: 'sourceSystem',
      sourceId: 'sourceId',
      sourceVersion: 'sourceVersion',
      occurredAt: 'occurredAt',
      // Intentionally excludes human-owned/edit-only fields: legalName, confirmationState, recordedAt, updatedAt
    },
  },
  {
    apiName: 'CrmPersonSource',
    objectType: 'Person',
    function: 'ReadCrmPersonSnapshot',
    properties: {
      id: 'id',
      name: 'name',
      roleTitle: 'roleTitle',
      contactValidity: 'contactValidity',
      channelRef: 'channelRef',
      sourceSystem: 'sourceSystem',
      sourceId: 'sourceId',
      sourceVersion: 'sourceVersion',
      occurredAt: 'occurredAt',
      // Intentionally excludes human-owned/edit-only fields: confirmationState, recordedAt, updatedAt
    },
  },
];

// ---------------------------------------------------------------------------
// Actions & Guards
// ---------------------------------------------------------------------------

const evidence = record(
  { sourceRef: text, sourceVersion: text, occurredAt: timestamp, sourceSystem: id, sourceId: id, confirmationState, notes: text },
  ['sourceSystem', 'sourceId', 'confirmationState', 'notes'],
);

// [apiName, description, fields, optionalFields, objectParameters]
// Foundry v0.3.0 actions.js unconditionally validates all keys in objectParameters;
// therefore ALL required ObjectRef parameters are declared in objectParameters, while
// optional ObjectRef parameters are validated explicitly in Guards & handlers.
const operations = [
  // Core delivery loop
  ['RegisterProject', '登记明确的项目目标、规范组织/责任人链接与多维初始状态', {
    id: key, name: text, kind: projectKind, objective: text,
    businessOwnerOrg: ref('Organization'), primaryOwnerPerson: ref('Person'),
    commissionerOrg: ref('Organization'), executorOrg: ref('Organization'),
    dataScope, ipReusePolicy,
    commercialStage, deliveryStage, deploymentStage, acceptanceStage, billingStage,
    clientOrganization: ref('Organization'), originOpportunity: ref('Opportunity'),
    ...provenanceInput,
  }, [
    'commissionerOrg', 'executorOrg', 'dataScope', 'ipReusePolicy',
    'commercialStage', 'deliveryStage', 'deploymentStage', 'acceptanceStage', 'billingStage',
    'clientOrganization', 'originOpportunity',
    ...provenanceInputKeys,
  ], { businessOwnerOrg: 'Organization', primaryOwnerPerson: 'Person' }],

  ['UpdateProjectDimensions', '按维度独立更新项目归属链接与商务/实施/部署/验收/款项状态', {
    project: ref('Project'), expectedRevision: revision,
    name: text, objective: text, dataScope, ipReusePolicy,
    commercialStage, deliveryStage, deploymentStage, acceptanceStage, billingStage,
    clientOrganization: ref('Organization'), originOpportunity: ref('Opportunity'),
    businessOwnerOrg: ref('Organization'), primaryOwnerPerson: ref('Person'),
    commissionerOrg: ref('Organization'), executorOrg: ref('Organization'),
    confirmationState, sourceVersion: text,
  }, [
    'name', 'objective', 'dataScope', 'ipReusePolicy',
    'commercialStage', 'deliveryStage', 'deploymentStage', 'acceptanceStage', 'billingStage',
    'clientOrganization', 'originOpportunity', 'businessOwnerOrg', 'primaryOwnerPerson',
    'commissionerOrg', 'executorOrg', 'confirmationState', 'sourceVersion',
  ], { project: 'Project' }],

  ['RecordCommitment', '登记已确认的承诺、规范责任人与承诺对象链接、初始验收标准和范围来源', {
    project: ref('Project'), id: key, name: text,
    ownerPerson: ref('Person'), recipientOrg: ref('Organization'),
    dueCondition: text, criterion: text, scopeEvidence: evidence,
    dueAt: timestamp, ...provenanceInput,
  }, ['dueAt', ...provenanceInputKeys], { project: 'Project', ownerPerson: 'Person', recipientOrg: 'Organization' }],

  ['AddAcceptanceCriterion', '为未完结承诺追加额外的已确认验收标准（支持 1:N）', {
    commitment: ref('Commitment'), id: key, name: text, requirement: text,
  }, [], { commitment: 'Commitment' }],

  ['UpdateCommitmentMetadata', '更新未完结承诺的到期条件、规范责任人/承诺对象链接或确认状态', {
    commitment: ref('Commitment'), expectedRevision: revision,
    name: text, dueCondition: text, dueAt: timestamp,
    ownerPerson: ref('Person'), recipientOrg: ref('Organization'),
    confirmationState, sourceVersion: text,
  }, [
    'name', 'dueCondition', 'dueAt',
    'ownerPerson', 'recipientOrg', 'confirmationState', 'sourceVersion',
  ], { commitment: 'Commitment' }],

  ['SubmitDeliverable', '登记指定版本、内部验证证据并进入待验收', {
    commitment: ref('Commitment'), expectedRevision: revision, version: key, name: text,
    artifactRef: text, verification: evidence,
  }, [], { commitment: 'Commitment' }],

  ['RecordAcceptance', '登记已有的验收结论并更新承诺状态（强制绑定规范验收人 Person）', {
    commitment: ref('Commitment'), expectedRevision: revision, delivery: ref('DeliverableVersion'),
    result: outcome, reviewerPerson: ref('Person'), authorityBasis: text, decisionEvidence: evidence,
    criterion: ref('AcceptanceCriterion'),
  }, ['criterion'], { commitment: 'Commitment', delivery: 'DeliverableVersion', reviewerPerson: 'Person' }],

  // CRM Master Entities: Manual Registration, Profile Editing, Link-Only Sync & Org Merge
  ['RegisterOrganization', '人工登记非 CRM 保留前缀的组织及来源映射', {
    id: key, name: text, orgRole,
    legalName: text, aliases: stringList, partnerType, customerStatus, partnerStatus,
    industry: text, sourceChannel: text, customerType: text, cooperationMode: text, notes: text,
    ...provenanceInput,
  }, [
    'legalName', 'aliases', 'partnerType', 'customerStatus', 'partnerStatus',
    'industry', 'sourceChannel', 'customerType', 'cooperationMode', 'notes',
    ...provenanceInputKeys,
  ]],

  ['UpdateOrganizationProfile', '人工维护组织档案（设置合同核实 legalName、确认状态及结构化属性）', {
    organization: ref('Organization'), expectedRevision: revision,
    name: text, orgRole, legalName: text, aliases: stringList, partnerType, customerStatus, partnerStatus,
    industry: text, sourceChannel: text, customerType: text, cooperationMode: text, notes: text,
    confirmationState, sourceVersion: text,
  }, [
    'name', 'orgRole', 'legalName', 'aliases', 'partnerType', 'customerStatus', 'partnerStatus',
    'industry', 'sourceChannel', 'customerType', 'cooperationMode', 'notes',
    'confirmationState', 'sourceVersion',
  ], { organization: 'Organization' }],

  ['MergeOrganizations', '依据已定案治理 Decision 将重复或双身份组织归并至主组织', {
    sourceOrganization: ref('Organization'), sourceExpectedRevision: revision,
    targetOrganization: ref('Organization'), targetExpectedRevision: revision,
    decision: ref('Decision'),
    targetOrgRole: orgRole, notes: text,
  }, ['targetOrgRole', 'notes'], {
    sourceOrganization: 'Organization',
    targetOrganization: 'Organization',
    decision: 'Decision',
  }],

  ['RegisterPerson', '人工登记非 CRM 保留前缀的业务联系人并关联所属组织（仅存脱敏渠道引用）', {
    id: key, name: text,
    organization: ref('Organization'), organizations: refList('Organization'),
    roleTitle: text, contactValidity, channelRef: text,
    ...provenanceInput,
  }, ['organization', 'organizations', 'roleTitle', 'contactValidity', 'channelRef', ...provenanceInputKeys]],

  ['UpdatePersonProfile', '人工更新联系人信息及 M:N 组织归属链接', {
    person: ref('Person'), expectedRevision: revision,
    name: text, roleTitle: text, contactValidity, channelRef: text,
    addOrganizations: refList('Organization'), removeOrganizations: refList('Organization'),
    confirmationState, sourceVersion: text,
  }, [
    'name', 'roleTitle', 'contactValidity', 'channelRef',
    'addOrganizations', 'removeOrganizations', 'confirmationState', 'sourceVersion',
  ], { person: 'Person' }],

  ['LinkCrmRelationships', '为 CRM 入库的联系人与商机幂等维护图谱关系链接（纯链接写操作，不修改对象属性）', {
    person: ref('Person'),
    organizations: refList('Organization'),
    opportunity: ref('Opportunity'),
    organization: ref('Organization'),
    primaryContact: ref('Person'),
  }, ['person', 'organizations', 'opportunity', 'organization', 'primaryContact'], {}],

  ['RecordOpportunity', '登记带来源映射、规范责任人、ISO 币种金额与推进阶段的商机', {
    id: key, name: text, stage: opportunityStage, ownerPerson: ref('Person'),
    organization: ref('Organization'), primaryContact: ref('Person'),
    opportunityType, amount: nonNegativeNumber, currency: isoCurrency,
    pricingStatus, winRate: percentage, nextAction: text, nextActionDue: text,
    ...provenanceInput,
  }, [
    'organization', 'primaryContact', 'opportunityType',
    'amount', 'currency', 'pricingStatus', 'winRate', 'nextAction', 'nextActionDue',
    ...provenanceInputKeys,
  ], { ownerPerson: 'Person' }],

  ['AdvanceOpportunityStage', '按合法状态机推进未终结商机至新阶段并更新下一步计划', {
    opportunity: ref('Opportunity'), expectedRevision: revision, stage: opportunityStage,
    nextAction: text, nextActionDue: text, pricingStatus, winRate: percentage,
    amount: nonNegativeNumber, currency: isoCurrency, sourceVersion: text,
  }, [
    'nextAction', 'nextActionDue', 'pricingStatus', 'winRate', 'amount', 'currency', 'sourceVersion',
  ], { opportunity: 'Opportunity' }],

  ['UpdateOpportunityDetails', '同阶段更新商机的下一步动作、金额、币种、报价状态、赢率或归属链接', {
    opportunity: ref('Opportunity'), expectedRevision: revision,
    name: text, opportunityType,
    amount: nonNegativeNumber, currency: isoCurrency,
    pricingStatus, winRate: percentage, nextAction: text, nextActionDue: text,
    organization: ref('Organization'), primaryContact: ref('Person'), ownerPerson: ref('Person'),
    confirmationState, sourceVersion: text,
  }, [
    'name', 'opportunityType', 'amount', 'currency',
    'pricingStatus', 'winRate', 'nextAction', 'nextActionDue',
    'organization', 'primaryContact', 'ownerPerson', 'confirmationState', 'sourceVersion',
  ], { opportunity: 'Opportunity' }],

  ['SubmitCrmSalesSignal', '提交已经识别、归户的脱敏商务信号', {
    sourceSystem: choices('wechat', 'feishu_im', 'gmail', 'feishu_mail'),
    sourceId: id, occurredAt: timestamp, name: text, projectKey: key, nextAction: text, expectedRevision: revision,
    organization: ref('Organization'), ownerPerson: ref('Person'), opportunity: ref('Opportunity'),
  }, ['opportunity', 'nextAction', 'expectedRevision'], { organization: 'Organization', ownerPerson: 'Person' }],
  ['ApplyCrmSalesSignal', '将已归户的商务信号关联到已有商机或登记为线索', {
    evidence: ref('Evidence'),
  }, [], { evidence: 'Evidence' }],

  ['IngestCommunicationIntake', '摄入跨渠道脱敏沟通线索单（幂等重放保护，交由本体 Automate 自动分诊）', {
    channel: commChannel,
    sourceId: id,
    occurredAt: timestamp,
    name: text,
    projectKey: key,
    peerLabel: text,
    peerFingerprint: key,
    topicSummary: text,
    relationshipClass: commRelationshipClass,
    sellerSide: bool,
    actionableSales: bool,
    confidence: percentage,
    classifierMode: commClassifierMode,
    ownerPerson: ref('Person'),
    matchedOrganization: ref('Organization'),
    matchedOpportunity: ref('Opportunity'),
    proposedNextAction: text,
    targetOpportunityRevision: revision,
    triageReason: text,
  }, ['matchedOrganization', 'matchedOpportunity', 'proposedNextAction', 'targetOpportunityRevision', 'triageReason'], {
    ownerPerson: 'Person',
  }],
  ['TriageCommunicationIntake', '按本体确定性规则自动分诊已摄入的沟通线索单（归档噪音 / 派发商务信号 / 升级待决事项）', {
    intake: ref('CommunicationIntake'),
  }, [], { intake: 'CommunicationIntake' }],
  ['ProposeCommunicationIntakeConsultation', '在隔离 Scenario 中暂存沟通线索 AIP 认知会诊提案（写入会诊建议、可选匹配组织/商机及待核准商务信号，须经确定性校验与独立审阅人批准后合入实盘）', {
    intake: ref('CommunicationIntake'),
    recommendedDisposition: aipRecommendedDisposition,
    consultationSummary: longText,
    aipConfidence: percentage,
    matchedOrganization: ref('Organization'),
    matchedOpportunity: ref('Opportunity'),
    proposedNextAction: text,
  }, ['matchedOrganization', 'matchedOpportunity', 'proposedNextAction'], {
    intake: 'CommunicationIntake',
  }],

  ['RecordEvidence', '独立登记可追溯证据（如 CRM 接触活动、发件记录、POC 学习或交接演练）并关联组织/商机', {
    id: key, name: text, kind: evidenceKind, sourceRef: text, sourceVersion: text, occurredAt: timestamp,
    organization: ref('Organization'), opportunity: ref('Opportunity'),
    sourceSystem: id, sourceId: id, confirmationState, notes: text,
  }, ['organization', 'opportunity', 'sourceSystem', 'sourceId', 'confirmationState', 'notes']],

  // Execution, Blockable Dependency & Decision Actions
  ['RecordWorkItem', '在项目下登记执行工作项并绑定规范主负责人与可选承诺', {
    project: ref('Project'), id: key, name: text, ownerPerson: ref('Person'),
    commitment: ref('Commitment'),
    status: workItemStatus, progressRatio: unitRatio, description: text, dueCondition: text, dueAt: timestamp,
    ...provenanceInput,
  }, ['commitment', 'status', 'progressRatio', 'description', 'dueCondition', 'dueAt', ...provenanceInputKeys], {
    project: 'Project', ownerPerson: 'Person',
  }],

  ['UpdateWorkItemStatus', '更新工作项执行状态与负责人链接', {
    workItem: ref('WorkItem'), expectedRevision: revision, status: workItemStatus,
    progressRatio: unitRatio, description: text, dueCondition: text, dueAt: timestamp, ownerPerson: ref('Person'),
  }, ['progressRatio', 'description', 'dueCondition', 'dueAt', 'ownerPerson'], { workItem: 'WorkItem' }],

  ['RecordDependency', '登记阻塞或前置依赖关系并通过唯一强类型链接绑定受影响 Blockable 对象', {
    id: key, name: text, kind: dependencyKind, blockedTarget: ref(), reason: text,
    project: ref('Project'),
    blockerOwnerPerson: ref('Person'),
    ...provenanceInput,
  }, [
    'project', 'blockerOwnerPerson', ...provenanceInputKeys,
  ], { blockedTarget: 'Blockable' }],

  ['ResolveDependency', '解除或豁免一条活动依赖/阻塞', {
    dependency: ref('Dependency'), expectedRevision: revision, status: choices('resolved', 'waived'),
    resolutionNote: text,
  }, ['resolutionNote'], { dependency: 'Dependency' }],

  ['RecordDecision', '登记待决经营或交付事项（强制绑定规范决策人 Person）', {
    id: key, name: text, question: text, deciderPerson: ref('Person'), affectedScope: text,
    project: ref('Project'), optionsSummary: text, dueAt: timestamp, ...provenanceInput,
  }, ['project', 'optionsSummary', 'dueAt', ...provenanceInputKeys], { deciderPerson: 'Person' }],

  ['ResolveDecision', '作出决定或将既有决定标记为被新决定替代（被替代时永久保留原定案记录）', {
    decision: ref('Decision'), expectedRevision: revision, status: choices('decided', 'superseded'),
    decisionOutcome: text, rationale: text, supersededBy: ref('Decision'), supersededReason: text, basisEvidence: evidence,
  }, ['decisionOutcome', 'rationale', 'supersededBy', 'supersededReason', 'basisEvidence'], { decision: 'Decision' }],

  // Company Assets, Federated Summaries & Commercial Milestones
  ['RegisterAsset', '登记公司资产、版本、规范所有组织/维护人链接与复用范围', {
    id: key, name: text, assetKind, version: key,
    ownerOrg: ref('Organization'), maintainerPerson: ref('Person'),
    reuseScope, status: assetStatus,
    project: ref('Project'),
    canonicalRef: text, description: text, ...provenanceInput,
  }, ['project', 'canonicalRef', 'description', ...provenanceInputKeys], {
    ownerOrg: 'Organization', maintainerPerson: 'Person',
  }],

  ['UpdateAsset', '更新公司资产版本、状态、归属组织或维护人链接', {
    asset: ref('Asset'), expectedRevision: revision,
    name: text, assetKind, version: key, reuseScope, status: assetStatus,
    project: ref('Project'), ownerOrg: ref('Organization'), maintainerPerson: ref('Person'),
    canonicalRef: text, description: text, confirmationState, sourceVersion: text,
  }, [
    'name', 'assetKind', 'version', 'reuseScope', 'status',
    'project', 'ownerOrg', 'maintainerPerson', 'canonicalRef', 'description',
    'confirmationState', 'sourceVersion',
  ], { asset: 'Asset' }],

  ['PublishProjectSummary', '接收独立项目本体获准发布的摘要（强制关联 Project 与新建来源 Evidence，支持同内容幂等重放）', {
    project: ref('Project'),
    sourceInstallation: id, sourceOntology: id, sourceObjectId: id, summaryVersion: key,
    name: text, occurredAt: timestamp, disclosureLevel, evidence,
    id: key, summaryKind, summaryText: longText, expiresAt: timestamp,
    supersedes: ref('ProjectSummary'), confirmationState,
  }, ['id', 'summaryKind', 'summaryText', 'expiresAt', 'supersedes', 'confirmationState'], { project: 'Project' }],

  ['MarkProjectSummaryStale', '将活动中的项目摘要标记为已过期或非最新', {
    summary: ref('ProjectSummary'), expectedRevision: revision,
  }, [], { summary: 'ProjectSummary' }],

  ['RevokeProjectSummary', '撤销已发布项目摘要（保留审计记录，终态不可复活）', {
    summary: ref('ProjectSummary'), expectedRevision: revision, revocationReason: text,
  }, [], { summary: 'ProjectSummary' }],

  ['RecordCommercialMilestone', '登记合同或 SOW 商业约定与款项节点', {
    project: ref('Project'), id: key, name: text, contractRef: text, triggerCondition: text,
    commitment: ref('Commitment'), amount: nonNegativeNumber, currency: isoCurrency, dueAt: timestamp,
    requiresAcceptedCommitment: bool, ...provenanceInput,
  }, ['commitment', 'amount', 'currency', 'dueAt', 'requiresAcceptedCommitment', ...provenanceInputKeys], { project: 'Project' }],

  ['AdvanceCommercialMilestone', '按合法状态机推进商业款项节点（需验收与收款凭证均在 Guard 强制校验）', {
    milestone: ref('CommercialMilestone'), expectedRevision: revision,
    status: choices('trigger_met', 'invoiced', 'paid', 'disputed', 'waived'),
    invoiceRef: text, paymentEvidenceRef: text, paymentReceipt: evidence,
  }, ['invoiceRef', 'paymentEvidenceRef', 'paymentReceipt'], { milestone: 'CommercialMilestone' }],

  // Company ScheduleEvent Actions (Strictly company schedules only — personal schedules are physically isolated outside MDNCompany)
  ['RecordCompanyScheduleEvent', '幂等登记公司业务行程并关联客户组织、商机、项目、承诺或沟通线索单（严格拒绝私人行程与敏感 PII）', {
    dedupeKey: key,
    name: text,
    eventKind: scheduleEventKind,
    startAt: timestamp,
    endAt: timestamp,
    sourceChannel: scheduleSourceChannel,
    ownerPerson: ref('Person'),
    status: choices('tentative', 'confirmed'),
    location: text,
    agendaSummary: longText,
    dataScope,
    organization: ref('Organization'),
    opportunity: ref('Opportunity'),
    project: ref('Project'),
    commitment: ref('Commitment'),
    sourceIntake: ref('CommunicationIntake'),
    ...provenanceInput,
  }, [
    'status', 'location', 'agendaSummary', 'dataScope',
    'organization', 'opportunity', 'project', 'commitment', 'sourceIntake',
    ...provenanceInputKeys,
  ], { ownerPerson: 'Person' }],

  ['MarkScheduleEventSynced', '回写公司行程已同步至外部飞书主日历的 event_id 与同步状态', {
    scheduleEvent: ref('ScheduleEvent'),
    expectedRevision: revision,
    externalCalendarProvider: calendarProvider,
    externalCalendarEventId: id,
    calendarSyncState: choices('synced', 'skipped', 'failed'),
  }, ['externalCalendarEventId', 'calendarSyncState'], { scheduleEvent: 'ScheduleEvent' }],

  ['UpdateScheduleEventStatus', '按合法状态机更新公司行程状态或改期时间/地点（仅限操作者独占）', {
    scheduleEvent: ref('ScheduleEvent'),
    expectedRevision: revision,
    status: scheduleEventStatus,
    startAt: timestamp,
    endAt: timestamp,
    location: text,
    agendaSummary: longText,
  }, ['startAt', 'endAt', 'location', 'agendaSummary'], { scheduleEvent: 'ScheduleEvent' }],

  // Governed External Actions (Feishu + Google Workspace via Foundry Native Transactional action_effects)
  ['RequestSelfExternalAction', 'Tier 1 自控外部动作（仅限本人无外邀日历增改删、任务、邮件草稿、新建文档/目录），提交即进入 Foundry action_effects 事务出盒由 indexer 自动执行', {
    dedupeKey: key,
    name: text,
    connector: externalConnector,
    operation: externalOperation,
    targetSummary: text,
    payloadJson: longText,
    ownerPerson: ref('Person'),
    dataScope,
    organization: ref('Organization'),
    opportunity: ref('Opportunity'),
    project: ref('Project'),
    scheduleEvent: ref('ScheduleEvent'),
    ...provenanceInput,
  }, [
    'dataScope', 'organization', 'opportunity', 'project', 'scheduleEvent',
    ...provenanceInputKeys,
  ], { ownerPerson: 'Person' }],

  ['StageExternalDispatch', 'Tier 2 高风险对外动作起草（发飞书消息、发飞书邮件、发 Gmail、外邀日历参会人、对外共享文档/Drive），严禁直接触发外部副作用，须经人工审阅批准后才可放行', {
    dedupeKey: key,
    name: text,
    connector: externalConnector,
    operation: externalOperation,
    targetSummary: text,
    payloadJson: longText,
    ownerPerson: ref('Person'),
    dataScope,
    organization: ref('Organization'),
    opportunity: ref('Opportunity'),
    project: ref('Project'),
    scheduleEvent: ref('ScheduleEvent'),
    ...provenanceInput,
  }, [
    'dataScope', 'organization', 'opportunity', 'project', 'scheduleEvent',
    ...provenanceInputKeys,
  ], { ownerPerson: 'Person' }],

  ['ApproveExternalDispatch', '人工批准待审阅的 Tier 2 外部动作单（pending_approval -> approved，触发 Automate 自动入盒执行）', {
    dispatch: ref('ExternalDispatch'),
    expectedRevision: revision,
    approvalNote: text,
  }, ['approvalNote'], { dispatch: 'ExternalDispatch' }],

  ['RejectExternalDispatch', '人工驳回待审阅的 Tier 2 外部动作单（pending_approval/draft -> rejected，永不触发外部副作用）', {
    dispatch: ref('ExternalDispatch'),
    expectedRevision: revision,
    approvalNote: text,
  }, [], { dispatch: 'ExternalDispatch' }],

  ['ExecuteApprovedExternalDispatch', '将已获人工批准（approved）的 Tier 2 外部动作单原子写入 Foundry action_effects 事务出盒交由 indexer 执行', {
    dispatch: ref('ExternalDispatch'),
    expectedRevision: revision,
  }, [], { dispatch: 'ExternalDispatch' }],

  ['RecordExternalDispatchReceipt', '回写 Foundry indexer 执行飞书/GWS Effect 后的真实外部回执 ID 与状态（dispatched / failed）', {
    dispatch: ref('ExternalDispatch'),
    expectedRevision: revision,
    status: choices('dispatched', 'failed'),
    externalResourceId: id,
    dispatchReceipt: text,
  }, ['externalResourceId', 'dispatchReceipt'], { dispatch: 'ExternalDispatch' }],
];

const guards = {
  SubmitDeliverable: {
    apiName: 'CanSubmitDeliverable',
    description: '当前承诺允许提交',
    parameters: record({ commitment: ref('Commitment') }),
    message: '承诺当前不可提交交付版本',
  },
  RecordAcceptance: {
    apiName: 'CanRecordAcceptance',
    description: '结论绑定当前交付版本、隶属本承诺的验收标准，且提供独立于内部验证的验收来源',
    parameters: record({
      commitment: ref('Commitment'),
      delivery: ref('DeliverableVersion'),
      decisionEvidence: evidence,
      criterion: ref('AcceptanceCriterion'),
    }, ['criterion']),
    message: '验收需对应当前待验收版本、有效验收标准，并使用独立于内部验证的结论来源',
  },
  AddAcceptanceCriterion: {
    apiName: 'CanAddAcceptanceCriterion',
    description: '仅未完结承诺可追加验收标准',
    parameters: record({ commitment: ref('Commitment') }),
    message: '已兑现的承诺不可再追加验收标准',
  },
  UpdateCommitmentMetadata: {
    apiName: 'CanUpdateCommitmentMetadata',
    description: '仅未完结承诺可修改元数据',
    parameters: record({ commitment: ref('Commitment') }),
    message: '已兑现的承诺元数据已冻结，不可修改',
  },
  RegisterOrganization: {
    apiName: 'CanRegisterOrganization',
    description: '人工登记组织不得使用 CRM 数据源保留前缀（org-acc_ / org-par_ / person-con_）',
    parameters: record({ id: key }),
    message: 'CRM 保留前缀（org-acc_ / org-par_ / person-con_）须通过数据源管道入库，禁止手工 RegisterOrganization',
  },
  UpdateOrganizationProfile: {
    apiName: 'CanUpdateOrganizationProfile',
    description: '已归并或作废组织不可直接编辑',
    parameters: record({ organization: ref('Organization') }),
    message: '该组织已处于 superseded 或 revoked 状态，不可编辑',
  },
  MergeOrganizations: {
    apiName: 'CanMergeOrganizations',
    description: '校验源/目标组织互斥且有效，且已关联已定案的治理 Decision',
    parameters: record({
      sourceOrganization: ref('Organization'),
      targetOrganization: ref('Organization'),
      decision: ref('Decision'),
    }),
    message: '组织归并需指定两个不同的有效组织，且必须由状态为 decided 的治理决定背书',
  },
  RegisterPerson: {
    apiName: 'CanRegisterPerson',
    description: '人工登记联系人不得使用 CRM 数据源保留前缀（org-acc_ / org-par_ / person-con_）',
    parameters: record({ id: key }),
    message: 'CRM 保留前缀（org-acc_ / org-par_ / person-con_）须通过数据源管道入库，禁止手工 RegisterPerson',
  },
  UpdatePersonProfile: {
    apiName: 'CanUpdatePersonProfile',
    description: '已替代或作废联系人不可编辑',
    parameters: record({ person: ref('Person') }),
    message: '该联系人已处于 superseded 或 revoked 状态，不可编辑',
  },
  LinkCrmRelationships: {
    apiName: 'CanLinkCrmRelationships',
    description: '校验至少指定一项链接操作且所有引用对象均已存在',
    parameters: record({
      person: ref('Person'),
      organizations: refList('Organization'),
      opportunity: ref('Opportunity'),
      organization: ref('Organization'),
      primaryContact: ref('Person'),
    }, ['person', 'organizations', 'opportunity', 'organization', 'primaryContact']),
    message: 'CRM 关系链接参数不完整或存在不存在的对象引用',
  },
  AdvanceOpportunityStage: {
    apiName: 'CanAdvanceOpportunityStage',
    description: '按共享状态机表校验商机推进合法性（允许前推/赢单/输单/回退一步，禁止回退两步以上或修改终态）',
    parameters: record({ opportunity: ref('Opportunity'), stage: opportunityStage }),
    message: '商机阶段跃迁不合法：禁止修改终态（won/lost）、同阶段空转或跨两步及以上回退',
  },
  UpdateOpportunityDetails: {
    apiName: 'CanUpdateOpportunityDetails',
    description: '仅未终结商机支持同阶段明细更新',
    parameters: record({ opportunity: ref('Opportunity') }),
    message: '已终结（won / lost）商机不可修改商机明细',
  },
  RecordDependency: {
    apiName: 'CanRecordDependency',
    description: '校验唯一受阻 Blockable 目标与可选关联对象存在',
    parameters: record({
      blockedTarget: ref(),
      project: ref('Project'),
      blockerOwnerPerson: ref('Person'),
    }, ['project', 'blockerOwnerPerson']),
    message: '依赖关系受阻目标无效或关联对象不存在',
  },
  ResolveDependency: {
    apiName: 'CanResolveDependency',
    description: '仅活动中的依赖可解除或豁免',
    parameters: record({ dependency: ref('Dependency') }),
    message: '该依赖当前不是活动状态，不可重复解除',
  },
  ResolveDecision: {
    apiName: 'CanResolveDecision',
    description: '校验决定状态跃迁、必填结论/依据，以及替代决定指向有效不同 Decision',
    parameters: record({
      decision: ref('Decision'),
      status: choices('decided', 'superseded'),
      decisionOutcome: text,
      rationale: text,
      supersededBy: ref('Decision'),
      supersededReason: text,
    }, ['decisionOutcome', 'rationale', 'supersededBy', 'supersededReason']),
    message: '决定状态跃迁不合法：定案须提供 decisionOutcome 与 rationale；替代须提供有效的新 Decision（supersededBy）与替代原因',
  },
  PublishProjectSummary: {
    apiName: 'CanPublishProjectSummary',
    description: '校验过期时间晚于发生时间、引用对象存在，并按四元组与关联证据实现同内容幂等/异内容 409 防篡改',
    parameters: record({
      project: ref('Project'),
      sourceInstallation: id,
      sourceOntology: id,
      sourceObjectId: id,
      summaryVersion: key,
      name: text,
      occurredAt: timestamp,
      disclosureLevel,
      evidence,
      summaryKind,
      summaryText: longText,
      expiresAt: timestamp,
      supersedes: ref('ProjectSummary'),
    }, ['summaryKind', 'summaryText', 'expiresAt', 'supersedes']),
    message: '项目摘要校验失败：过期时间须晚于发生时间、引用对象须存在，且同一来源与版本禁止不同内容或证据篡改',
  },
  MarkProjectSummaryStale: {
    apiName: 'CanMarkProjectSummaryStale',
    description: '仅活动中的项目摘要可标记为过期',
    parameters: record({ summary: ref('ProjectSummary') }),
    message: '仅活动中的项目摘要可标记为已过期',
  },
  RevokeProjectSummary: {
    apiName: 'CanRevokeProjectSummary',
    description: '已撤销摘要为终态，不可重复撤销',
    parameters: record({ summary: ref('ProjectSummary') }),
    message: '该项目摘要已处于撤销终态，不可重复撤销',
  },
  AdvanceCommercialMilestone: {
    apiName: 'CanAdvanceCommercialMilestone',
    description: '按共享状态机表严格校验商业节点流转（paid 仅可由 invoiced 到达）、正式验收结论、开票引用与收款凭证',
    parameters: record({
      milestone: ref('CommercialMilestone'),
      status: choices('trigger_met', 'invoiced', 'paid', 'disputed', 'waived'),
      invoiceRef: text,
      paymentEvidenceRef: text,
      paymentReceipt: evidence,
    }, ['invoiceRef', 'paymentEvidenceRef', 'paymentReceipt']),
    message: '商业节点不可推进：不合法的状态跃迁、关联承诺未获正式验收，或缺少必需的发票/收款凭证',
  },
  UpdateScheduleEventStatus: {
    apiName: 'CanUpdateScheduleEventStatus',
    description: '按共享状态机表校验公司行程状态跃迁及起止时间合法性',
    parameters: record({
      scheduleEvent: ref('ScheduleEvent'),
      status: scheduleEventStatus,
      startAt: timestamp,
      endAt: timestamp,
    }, ['startAt', 'endAt']),
    message: '公司行程状态跃迁不合法（终态 completed/cancelled 不可再变更，或结束时间须晚于开始时间）',
  },
  ApproveExternalDispatch: {
    apiName: 'CanApproveExternalDispatch',
    description: '仅处于 pending_approval 状态的外部动作单可批准放行',
    parameters: record({ dispatch: ref('ExternalDispatch') }),
    message: '仅 pending_approval 状态的外部动作单可批准放行',
  },
  RejectExternalDispatch: {
    apiName: 'CanRejectExternalDispatch',
    description: '仅处于 draft 或 pending_approval 状态的外部动作单可驳回',
    parameters: record({ dispatch: ref('ExternalDispatch') }),
    message: '仅 draft 或 pending_approval 状态的外部动作单可驳回',
  },
  ExecuteApprovedExternalDispatch: {
    apiName: 'CanExecuteApprovedExternalDispatch',
    description: '仅已获人工批准（approved）的外部动作单可进入 action_effects 事务出盒执行',
    parameters: record({ dispatch: ref('ExternalDispatch') }),
    message: '外部动作单尚未获人工批准（须为 approved 状态），禁止触发外部副作用',
  },
};

// ---------------------------------------------------------------------------
// Read-Only Executive Query Functions (7 optimized batch-traversal views)
// ---------------------------------------------------------------------------

const nullableText = { type: ['string', 'null'] };
const nullableNumber = { type: ['number', 'null'] };
const nullableRef = type => ({ anyOf: [ref(type), { type: 'null' }] });

const pendingDecisionItem = record({
  id, ref: ref('Decision'), name: text, question: text,
  deciderName: nullableText, deciderPersonRef: nullableRef('Person'),
  affectedScope: text, status: decisionStatus, dueAt: nullableText,
  projectId: nullableText, projectRef: nullableRef('Project'), revision,
});
const pendingDecisionsResult = record({
  count: { type: 'integer', minimum: 0 },
  items: { type: 'array', items: pendingDecisionItem },
});

const blockerItem = record({
  id, ref: ref('Dependency'), name: text, kind: dependencyKind, reason: text,
  blockerOwnerName: nullableText, blockerOwnerPersonRef: nullableRef('Person'),
});
const attentionCommitmentItem = record({
  id, ref: ref('Commitment'), name: text,
  projectId: nullableText, projectRef: nullableRef('Project'),
  recipientName: nullableText, recipientOrgRef: nullableRef('Organization'),
  primaryOwnerName: nullableText, ownerPersonRef: nullableRef('Person'),
  state: commitmentState, dueCondition: text, dueAt: nullableText,
  isBlocked: bool, isDueSoon: bool,
  activeBlockers: { type: 'array', items: blockerItem },
});
const attentionCommitmentsResult = record({
  count: { type: 'integer', minimum: 0 },
  blockedCount: { type: 'integer', minimum: 0 },
  dueSoonCount: { type: 'integer', minimum: 0 },
  items: { type: 'array', items: attentionCommitmentItem },
});

const currencyTotalItem = record({
  currency: choices(...isoCurrency.enum, 'UNSPECIFIED'),
  totalAmount: nonNegativeNumber,
});
const activeOpportunityItem = record({
  id, ref: ref('Opportunity'), name: text, stage: opportunityStage,
  primaryOwnerName: nullableText, ownerPersonRef: nullableRef('Person'),
  organizationId: nullableText, organizationRef: nullableRef('Organization'), organizationName: nullableText,
  primaryContactRef: nullableRef('Person'), primaryContactName: nullableText,
  opportunityType: nullableText,
  amount: nullableNumber, currency: nullableText, pricingStatus: nullableText,
  winRate: nullableNumber, nextAction: nullableText, nextActionDue: nullableText,
  sourceSystem: nullableText, sourceId: nullableText,
});
const activeOpportunitiesResult = record({
  count: { type: 'integer', minimum: 0 },
  totalsByCurrency: { type: 'array', items: currencyTotalItem },
  items: { type: 'array', items: activeOpportunityItem },
});

const pendingAcceptanceItem = record({
  commitmentId: id, commitmentRef: ref('Commitment'), commitmentName: text,
  projectId: nullableText, projectRef: nullableRef('Project'),
  recipientName: nullableText, recipientOrgRef: nullableRef('Organization'),
  primaryOwnerName: nullableText, ownerPersonRef: nullableRef('Person'),
  deliveryId: id, deliveryRef: ref('DeliverableVersion'), deliveryName: text,
  version: key, artifactRef: text,
  verificationSourceRef: nullableText, verificationOccurredAt: nullableText,
});
const pendingAcceptancesResult = record({
  count: { type: 'integer', minimum: 0 },
  items: { type: 'array', items: pendingAcceptanceItem },
});

const ownedProductItem = record({
  id, ref: ref('Project'), name: text, objective: text,
  businessOwnerName: nullableText, businessOwnerOrgRef: nullableRef('Organization'),
  primaryOwnerName: nullableText, primaryOwnerPersonRef: nullableRef('Person'),
  commissionerName: nullableText, commissionerOrgRef: nullableRef('Organization'),
  executorName: nullableText, executorOrgRef: nullableRef('Organization'),
  deliveryStage: nullableText, deploymentStage: nullableText,
  assetCount: { type: 'integer', minimum: 0 },
});
const assetItem = record({
  id, ref: ref('Asset'), name: text, assetKind, version: key,
  ownerName: nullableText, ownerOrgRef: nullableRef('Organization'),
  maintainerName: nullableText, maintainerPersonRef: nullableRef('Person'),
  reuseScope, status: assetStatus, canonicalRef: nullableText,
  projectId: nullableText, projectRef: nullableRef('Project'),
});
const ownedProductsAndAssetsResult = record({
  ownedProducts: { type: 'array', items: ownedProductItem },
  assets: { type: 'array', items: assetItem },
});

const executiveOverviewParams = record({
  referenceTime: timestamp,
  withinDays: { type: 'integer', minimum: 1, maximum: 365 },
}, ['referenceTime', 'withinDays']);

const executiveOverviewResult = record({
  generatedAt: timestamp,
  disclosureContext: choices('standard', 'restricted_included'),
  pendingDecisions: pendingDecisionsResult,
  attentionCommitments: attentionCommitmentsResult,
  activeOpportunities: activeOpportunitiesResult,
  pendingAcceptances: pendingAcceptancesResult,
  ownedProductsAndAssets: ownedProductsAndAssetsResult,
  activeProjectSummariesCount: { type: 'integer', minimum: 0 },
  pendingCommercialMilestonesCount: { type: 'integer', minimum: 0 },
});

const communicationIntakeItem = record({
  id,
  ref: ref('CommunicationIntake'),
  name: text,
  channel: commChannel,
  triageState: commTriageState,
  relationshipClass: commRelationshipClass,
  sellerSide: bool,
  actionableSales: bool,
  confidence: percentage,
  projectKey: key,
  peerLabel: text,
  peerFingerprint: key,
  topicSummary: text,
  classifierMode: commClassifierMode,
  occurredAt: nullableText,
  proposedNextAction: nullableText,
  triageReason: nullableText,
  triageOutcome: nullableText,
  aipConsultationStatus: nullableText,
  aipRecommendedDisposition: nullableText,
  aipConsultationSummary: nullableText,
  aipConfidence: nullableNumber,
  aipModel: nullableText,
  matchedOrganizationId: nullableText,
  matchedOrganizationRef: nullableRef('Organization'),
  matchedOrganizationName: nullableText,
  matchedOpportunityId: nullableText,
  matchedOpportunityRef: nullableRef('Opportunity'),
  matchedOpportunityName: nullableText,
  emittedEvidenceId: nullableText,
  emittedEvidenceRef: nullableRef('Evidence'),
  escalatedDecisionId: nullableText,
  escalatedDecisionRef: nullableRef('Decision'),
  revision,
});
const pendingCommunicationIntakesResult = record({
  totalCount: { type: 'integer', minimum: 0 },
  ingestedCount: { type: 'integer', minimum: 0 },
  signalSubmittedCount: { type: 'integer', minimum: 0 },
  decisionEscalatedCount: { type: 'integer', minimum: 0 },
  archivedNoiseCount: { type: 'integer', minimum: 0 },
  items: { type: 'array', items: communicationIntakeItem },
});

const aipOrgContextItem = record({
  id,
  ref: ref('Organization'),
  name: text,
  orgRole: orgRole,
  customerStatus: nullableText,
  aliases: { type: 'array', items: text },
});
const aipOppContextItem = record({
  id,
  ref: ref('Opportunity'),
  name: text,
  stage: opportunityStage,
  organizationId: nullableText,
  organizationName: nullableText,
  nextAction: nullableText,
});
const communicationIntakeContextResult = record({
  intake: communicationIntakeItem,
  escalatedDecision: {
    anyOf: [
      record({
        id,
        ref: ref('Decision'),
        name: text,
        status: decisionStatus,
        question: text,
        optionsSummary: nullableText,
      }),
      { type: 'null' },
    ],
  },
  organizations: { type: 'array', items: aipOrgContextItem },
  activeOpportunities: { type: 'array', items: aipOppContextItem },
});
const consultationValidationResult = record({
  valid: bool,
  reason: nullableText,
  intakeId: id,
  recommendedDisposition: nullableText,
  aipConfidence: nullableNumber,
  hasMatchedOrganization: bool,
  hasEmittedEvidence: bool,
});

const companyScheduleItem = record({
  id,
  ref: ref('ScheduleEvent'),
  name: text,
  eventKind: scheduleEventKind,
  status: scheduleEventStatus,
  startAt: timestamp,
  endAt: timestamp,
  location: nullableText,
  agendaSummary: nullableText,
  sourceChannel: scheduleSourceChannel,
  externalCalendarProvider: nullableText,
  externalCalendarEventId: nullableText,
  calendarSyncState,
  dataScope,
  dedupeKey: key,
  ownerPersonId: nullableText,
  ownerPersonRef: nullableRef('Person'),
  ownerPersonName: nullableText,
  organizationId: nullableText,
  organizationRef: nullableRef('Organization'),
  organizationName: nullableText,
  opportunityId: nullableText,
  opportunityRef: nullableRef('Opportunity'),
  opportunityName: nullableText,
  projectId: nullableText,
  projectRef: nullableRef('Project'),
  projectName: nullableText,
  commitmentId: nullableText,
  commitmentRef: nullableRef('Commitment'),
  commitmentName: nullableText,
  sourceIntakeId: nullableText,
  sourceIntakeRef: nullableRef('CommunicationIntake'),
  revision,
});
const upcomingCompanySchedulesResult = record({
  count: { type: 'integer', minimum: 0 },
  pendingSyncCount: { type: 'integer', minimum: 0 },
  syncedCount: { type: 'integer', minimum: 0 },
  items: { type: 'array', items: companyScheduleItem },
});

const externalDispatchItem = record({
  id,
  ref: ref('ExternalDispatch'),
  name: text,
  connector: externalConnector,
  operation: externalOperation,
  governanceTier: externalGovernanceTier,
  status: externalDispatchStatus,
  targetSummary: text,
  payloadJson: longText,
  externalResourceId: nullableText,
  approvalNote: nullableText,
  dispatchReceipt: nullableText,
  dataScope,
  dedupeKey: key,
  ownerPersonId: nullableText,
  ownerPersonRef: nullableRef('Person'),
  organizationId: nullableText,
  organizationRef: nullableRef('Organization'),
  opportunityId: nullableText,
  opportunityRef: nullableRef('Opportunity'),
  projectId: nullableText,
  projectRef: nullableRef('Project'),
  scheduleEventId: nullableText,
  scheduleEventRef: nullableRef('ScheduleEvent'),
  recordedAt: nullableText,
  updatedAt: nullableText,
  revision,
});
const externalDispatchesResult = record({
  count: { type: 'integer', minimum: 0 },
  pendingApprovalCount: { type: 'integer', minimum: 0 },
  queuedCount: { type: 'integer', minimum: 0 },
  dispatchedCount: { type: 'integer', minimum: 0 },
  items: { type: 'array', items: externalDispatchItem },
});

const readQueries = [
  {
    apiName: 'ListPendingDecisions',
    description: '经营首页问题 1：批量查询待决定事项列表（按规范链接派生决策人名称与项目引用）',
    parameters: record({ projectId: id }, ['projectId']),
    returns: pendingDecisionsResult,
  },
  {
    apiName: 'ListAttentionCommitments',
    description: '经营首页问题 2：批量查询未兑现且受阻塞或临近到期的承诺及阻塞明细',
    parameters: record({
      projectId: id,
      withinDays: { type: 'integer', minimum: 1, maximum: 365 },
      referenceTime: timestamp,
    }, ['projectId', 'withinDays', 'referenceTime']),
    returns: attentionCommitmentsResult,
  },
  {
    apiName: 'ListActiveOpportunities',
    description: '经营首页问题 3：批量查询推进中的商机列表与按币种汇总金额',
    parameters: record({
      ownerPersonId: id,
      ownerName: text,
      stage: opportunityStage,
    }, ['ownerPersonId', 'ownerName', 'stage']),
    returns: activeOpportunitiesResult,
  },
  {
    apiName: 'ListPendingAcceptances',
    description: '经营首页问题 4：批量查询已提交内部验证、等待正式验收的当前交付版本',
    parameters: record({ projectId: id }, ['projectId']),
    returns: pendingAcceptancesResult,
  },
  {
    apiName: 'ListOwnedProductsAndAssets',
    description: '经营首页问题 5：批量查询公司自有产品目标与公司资产台账清单',
    parameters: record({ assetKind, reuseScope }, ['assetKind', 'reuseScope']),
    returns: ownedProductsAndAssetsResult,
  },
  {
    apiName: 'GetExecutiveOverview',
    description: '标准经营首页聚合视图（始终排除 executive_only 摘要与 client_confidential 项目及其关联项）',
    parameters: executiveOverviewParams,
    returns: executiveOverviewResult,
  },
  {
    apiName: 'GetExecutiveOverviewIncludingRestricted',
    description: '全量经营首页聚合视图（含 executive_only 摘要与 client_confidential 项目；仅通过 Foundry 授权与网关白名单授予操作者）',
    parameters: executiveOverviewParams,
    returns: executiveOverviewResult,
  },
  {
    apiName: 'ListPendingCommunicationIntakes',
    description: '按分诊状态与渠道批量查询跨渠道沟通线索摄入单及关联组织/商机/派生证据/升级待决事项',
    parameters: record({ triageState: commTriageState, channel: commChannel }, ['triageState', 'channel']),
    returns: pendingCommunicationIntakesResult,
    edits: false,
  },
  {
    apiName: 'GetCommunicationIntakeContext',
    description: '读取单条沟通线索摄入单及其关联组织/商机/待决事项，以及当前活跃 CRM 组织与商机精简上下文（专供 AIP 认知会诊只读查询）',
    parameters: record({ intake: ref('CommunicationIntake') }),
    returns: communicationIntakeContextResult,
    edits: false,
  },
  {
    apiName: 'ValidateCommunicationIntakeConsultation',
    description: '对 Scenario 中暂存的沟通线索 AIP 会诊提案执行确定性业务与脱敏硬校验（作为 Cognitive Workflow validation 门禁）',
    parameters: record({ intake: ref('CommunicationIntake') }),
    returns: consultationValidationResult,
    edits: false,
  },
  {
    apiName: 'ListUpcomingCompanySchedules',
    description: '批量查询公司业务行程（仅含 MDNCompany 业务行程）及其关联组织、商机、项目、承诺与飞书日历同步状态',
    parameters: record({
      status: scheduleEventStatus,
      calendarSyncState,
      fromTime: timestamp,
      toTime: timestamp,
      organizationId: id,
      projectId: id,
      includeCancelled: bool,
    }, ['status', 'calendarSyncState', 'fromTime', 'toTime', 'organizationId', 'projectId', 'includeCancelled']),
    returns: upcomingCompanySchedulesResult,
    edits: false,
  },
  {
    apiName: 'ListExternalDispatches',
    description: '批量查询公司侧飞书/GWS 外部动作审计单（含分级治理状态、外部回执 ID 及关联对象）',
    parameters: record({
      connector: externalConnector,
      governanceTier: externalGovernanceTier,
      status: externalDispatchStatus,
    }, ['connector', 'governanceTier', 'status']),
    returns: externalDispatchesResult,
    edits: false,
  },
];

// ---------------------------------------------------------------------------
// Machinery State Machines (5 ProcessLogs; SLA dwellSeconds, subprocesses, cross-process requires & color-band metrics)
// ---------------------------------------------------------------------------

const COMMITMENT_DWELL_SECONDS = {
  open: 604800,          // 7d SLA
  in_review: 259200,     // 3d SLA
  needs_changes: 172800, // 2d SLA
};

export const commitmentMachinery = {
  states: commitmentState.enum.map(name => ({
    name,
    ...(name === 'fulfilled'
      ? { terminal: true }
      : { dwellSeconds: COMMITMENT_DWELL_SECONDS[name] ?? 604800 }),
  })),
  transitions: [
    { from: null, to: 'open', action: 'RecordCommitment' },
    { from: 'open', to: 'in_review', action: 'SubmitDeliverable', execution: { subject: 'commitment' } },
    { from: 'in_review', to: 'needs_changes', action: 'RecordAcceptance', execution: { subject: 'commitment' } },
    { from: 'needs_changes', to: 'in_review', action: 'SubmitDeliverable', execution: { subject: 'commitment' } },
    { from: 'in_review', to: 'fulfilled', action: 'RecordAcceptance', execution: { subject: 'commitment' } },
  ],
  subprocesses: [
    { link: 'commercialMilestones', process: 'CommercialMilestoneStatusLog' },
  ],
  metrics: {
    node: {
      label: '阶段承诺数',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '项',
      colors: [
        { min: 0, color: 'green' },
        { min: 3, color: 'amber' },
        { min: 6, color: 'red' },
      ],
    },
    edge: {
      label: '承诺流转次数',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '次',
      colors: [
        { min: 0, color: 'green' },
        { min: 3, color: 'amber' },
        { min: 6, color: 'red' },
      ],
    },
  },
};

const DECISION_DWELL_SECONDS = {
  pending: 259200,  // 3d SLA
  decided: 2592000, // 30d review horizon
};

export const decisionMachinery = {
  states: decisionStatus.enum.map(name => ({
    name,
    ...(name === 'superseded'
      ? { terminal: true }
      : { dwellSeconds: DECISION_DWELL_SECONDS[name] ?? 259200 }),
  })),
  transitions: [
    { from: null, to: 'pending', action: 'RecordDecision' },
    { from: 'pending', to: 'decided', action: 'ResolveDecision', execution: { subject: 'decision' } },
    { from: 'pending', to: 'superseded', action: 'ResolveDecision', execution: { subject: 'decision' } },
    { from: 'decided', to: 'superseded', action: 'ResolveDecision', execution: { subject: 'decision' } },
  ],
  metrics: {
    node: {
      label: '决策事项数',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '项',
      colors: [
        { min: 0, color: 'green' },
        { min: 4, color: 'amber' },
        { min: 8, color: 'red' },
      ],
    },
    edge: {
      label: '决策流转次数',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '次',
      colors: [
        { min: 0, color: 'green' },
        { min: 3, color: 'amber' },
        { min: 6, color: 'red' },
      ],
    },
  },
};

const OPPORTUNITY_DWELL_SECONDS = {
  research: 1209600,   // 14d
  lead: 1209600,       // 14d
  qualified: 864000,   // 10d
  proposal: 604800,    // 7d
  negotiation: 604800, // 7d
};

export const opportunityMachinery = {
  states: opportunityStage.enum.map(name => ({
    name,
    ...(OPPORTUNITY_TERMINAL_STAGES.has(name)
      ? { terminal: true }
      : { dwellSeconds: OPPORTUNITY_DWELL_SECONDS[name] ?? 604800 }),
  })),
  transitions: [
    ...opportunityStage.enum.map(stage => ({ from: null, to: stage, action: 'RecordOpportunity' })),
    ...[...OPPORTUNITY_LEGAL_TRANSITIONS.entries()].flatMap(([from, targets]) =>
      [...targets].map(to => ({ from, to, action: 'AdvanceOpportunityStage', execution: { subject: 'opportunity' } })),
    ),
  ],
  metrics: {
    node: {
      label: '预计商机金额',
      aggregation: { op: 'sum', property: 'amount' },
      decimals: 0,
      unit: 'USD',
      colors: [
        { min: 0, color: 'red' },
        { min: 50000, color: 'amber' },
        { min: 200000, color: 'green' },
      ],
    },
    edge: {
      label: '阶段推进次数',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '次',
      colors: [
        { min: 0, color: 'green' },
        { min: 5, color: 'amber' },
        { min: 15, color: 'red' },
      ],
    },
  },
};

const MILESTONE_DWELL_SECONDS = {
  scheduled: 1209600,  // 14d
  trigger_met: 432000, // 5d to invoice
  invoiced: 1296000,   // 15d payment term
  disputed: 259200,    // 3d urgent dispute SLA
};

const FULFILLMENT_GATED_MILESTONE_TARGETS = new Set(['trigger_met', 'invoiced', 'paid']);

export const commercialMilestoneMachinery = {
  states: milestoneStatus.enum.map(name => ({
    name,
    ...(MILESTONE_TERMINAL_STATUSES.has(name)
      ? { terminal: true }
      : { dwellSeconds: MILESTONE_DWELL_SECONDS[name] ?? 604800 }),
  })),
  transitions: [
    { from: null, to: 'scheduled', action: 'RecordCommercialMilestone' },
    ...[...MILESTONE_LEGAL_TRANSITIONS.entries()].flatMap(([from, targets]) =>
      [...targets].map(to => ({
        from,
        to,
        action: 'AdvanceCommercialMilestone',
        execution: FULFILLMENT_GATED_MILESTONE_TARGETS.has(to)
          ? {
              subject: 'milestone',
              requires: [
                {
                  process: 'CommitmentStateLog',
                  link: 'commitment',
                  states: ['fulfilled'],
                  match: 'all',
                },
              ],
            }
          : { subject: 'milestone' },
      })),
    ),
  ],
  metrics: {
    node: {
      label: '商业节点金额',
      aggregation: { op: 'sum', property: 'amount' },
      decimals: 0,
      unit: 'USD',
      colors: [
        { min: 0, color: 'amber' },
        { min: 20000, color: 'green' },
        { min: 250000, color: 'red' },
      ],
    },
    edge: {
      label: '结算流转次数',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '次',
      colors: [
        { min: 0, color: 'green' },
        { min: 3, color: 'amber' },
        { min: 8, color: 'red' },
      ],
    },
  },
};

const COMMUNICATION_INTAKE_DWELL_SECONDS = {
  ingested: 1800,             // 30m triage SLA
  decision_escalated: 172800, // 48h consultation SLA
};

const COMMUNICATION_INTAKE_TERMINAL_STATES = new Set(['signal_submitted', 'archived_noise']);

export const communicationIntakeMachinery = {
  states: commTriageState.enum.map(name => ({
    name,
    ...(COMMUNICATION_INTAKE_TERMINAL_STATES.has(name)
      ? { terminal: true }
      : { dwellSeconds: COMMUNICATION_INTAKE_DWELL_SECONDS[name] ?? 1800 }),
  })),
  transitions: [
    { from: null, to: 'ingested', action: 'IngestCommunicationIntake' },
    { from: 'ingested', to: 'signal_submitted', action: 'TriageCommunicationIntake', execution: { subject: 'intake' } },
    { from: 'ingested', to: 'decision_escalated', action: 'TriageCommunicationIntake', execution: { subject: 'intake' } },
    { from: 'ingested', to: 'archived_noise', action: 'TriageCommunicationIntake', execution: { subject: 'intake' } },
  ],
  subprocesses: [
    { link: 'escalatedDecision', process: 'DecisionStatusLog' },
  ],
  metrics: {
    node: {
      label: '分诊阶段线索数',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '条',
      colors: [
        { min: 0, color: 'green' },
        { min: 3, color: 'amber' },
        { min: 8, color: 'red' },
      ],
    },
    edge: {
      label: '线索分诊流转次数',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '次',
      colors: [
        { min: 0, color: 'green' },
        { min: 5, color: 'amber' },
        { min: 15, color: 'red' },
      ],
    },
  },
};

const SCHEDULE_EVENT_DWELL_SECONDS = {
  tentative: 43200,  // 12h confirmation SLA
  confirmed: 86400,  // 24h calendar sync SLA
  synced: 604800,    // 7d execution window
};

export const scheduleEventMachinery = {
  states: scheduleEventStatus.enum.map(name => ({
    name,
    ...(SCHEDULE_EVENT_TERMINAL_STATUSES.has(name)
      ? { terminal: true }
      : { dwellSeconds: SCHEDULE_EVENT_DWELL_SECONDS[name] ?? 86400 }),
  })),
  transitions: [
    { from: null, to: 'tentative', action: 'RecordCompanyScheduleEvent' },
    { from: null, to: 'confirmed', action: 'RecordCompanyScheduleEvent' },
    { from: 'tentative', to: 'synced', action: 'MarkScheduleEventSynced', execution: { subject: 'scheduleEvent' } },
    { from: 'confirmed', to: 'synced', action: 'MarkScheduleEventSynced', execution: { subject: 'scheduleEvent' } },
    ...[...SCHEDULE_EVENT_LEGAL_TRANSITIONS.entries()].flatMap(([from, targets]) =>
      [...targets].map(to => ({
        from,
        to,
        action: 'UpdateScheduleEventStatus',
        execution: { subject: 'scheduleEvent' },
      })),
    ),
  ],
  metrics: {
    node: {
      label: '公司行程数量',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '项',
      colors: [
        { min: 0, color: 'green' },
        { min: 5, color: 'amber' },
        { min: 15, color: 'red' },
      ],
    },
    edge: {
      label: '行程状态流转次数',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '次',
      colors: [
        { min: 0, color: 'green' },
        { min: 5, color: 'amber' },
        { min: 15, color: 'red' },
      ],
    },
  },
};

const EXTERNAL_DISPATCH_DWELL_SECONDS = {
  draft: 43200,            // 12h
  pending_approval: 86400, // 24h HITL approval SLA
  approved: 3600,          // 1h dispatch SLA
  queued: 1800,            // 30m indexer effect SLA
};

export const externalDispatchMachinery = {
  states: externalDispatchStatus.enum.map(name => ({
    name,
    ...(EXTERNAL_DISPATCH_TERMINAL_STATUSES.has(name)
      ? { terminal: true }
      : { dwellSeconds: EXTERNAL_DISPATCH_DWELL_SECONDS[name] ?? 3600 }),
  })),
  transitions: [
    { from: null, to: 'queued', action: 'RequestSelfExternalAction' },
    { from: null, to: 'pending_approval', action: 'StageExternalDispatch' },
    { from: 'pending_approval', to: 'approved', action: 'ApproveExternalDispatch', execution: { subject: 'dispatch' } },
    { from: 'pending_approval', to: 'rejected', action: 'RejectExternalDispatch', execution: { subject: 'dispatch' } },
    { from: 'draft', to: 'rejected', action: 'RejectExternalDispatch', execution: { subject: 'dispatch' } },
    { from: 'approved', to: 'queued', action: 'ExecuteApprovedExternalDispatch', execution: { subject: 'dispatch' } },
    { from: 'queued', to: 'dispatched', action: 'RecordExternalDispatchReceipt', execution: { subject: 'dispatch' } },
    { from: 'queued', to: 'failed', action: 'RecordExternalDispatchReceipt', execution: { subject: 'dispatch' } },
  ],
  metrics: {
    node: {
      label: '外部受控动作数',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '次',
      colors: [
        { min: 0, color: 'green' },
        { min: 5, color: 'amber' },
        { min: 15, color: 'red' },
      ],
    },
    edge: {
      label: '外部动作流转次数',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '次',
      colors: [
        { min: 0, color: 'green' },
        { min: 5, color: 'amber' },
        { min: 15, color: 'red' },
      ],
    },
  },
};

const OPERATOR_EXCLUSIVE_ACTIONS = new Set([
  'RecordAcceptance',
  'ResolveDecision',
  'RecordCommercialMilestone',
  'AdvanceCommercialMilestone',
  'MergeOrganizations',
  'RegisterProject',
  'RecordCommitment',
  'RegisterOrganization',
  'RegisterPerson',
  'RegisterAsset',
  'MarkProjectSummaryStale',
  'RevokeProjectSummary',
  'TriageCommunicationIntake',
  'ProposeCommunicationIntakeConsultation',
  'UpdateScheduleEventStatus',
  'ApproveExternalDispatch',
  'RejectExternalDispatch',
  'ExecuteApprovedExternalDispatch',
  'RecordExternalDispatchReceipt',
]);

function classifyAction(apiName) {
  const domain = /(?:CommunicationIntake)/.test(apiName)
    ? 'commercial'
    : /(?:Organization|Person|Opportunity|Crm)/.test(apiName)
      ? 'crm'
      : /(?:CommercialMilestone|Asset)/.test(apiName)
        ? 'commercial'
        : /(?:ProjectSummary)/.test(apiName)
          ? 'federation'
          : /(?:Decision)/.test(apiName)
            ? 'governance'
            : 'delivery';

  const actionKind = apiName === 'LinkCrmRelationships'
    ? 'relationship-sync'
    : /^Ingest/.test(apiName)
      ? 'intake-ingestion'
      : /^(?:Advance|Submit|Resolve|RecordAcceptance|Mark|Revoke|Merge|Triage)/.test(apiName)
        ? 'state-transition'
        : /^Update/.test(apiName)
          ? 'profile-update'
          : 'registration';

  const exclusive = OPERATOR_EXCLUSIVE_ACTIONS.has(apiName);
  return {
    typeClasses: [
      { kind: 'domain', name: domain },
      { kind: 'action-kind', name: actionKind },
      ...(exclusive ? [{ kind: 'governance', name: 'operator-exclusive' }] : []),
    ],
    renderHints: {
      prominent: true,
      category: domain,
      confirmRequired: exclusive,
    },
  };
}

export const scenarioMergeAction = {
  apiName: 'MergeScenarioProposal',
  description: '将已审阅批准的 Scenario 变更提案原子合并至 MDNCompany 实时账本',
  typeClasses: [
    { kind: 'domain', name: 'governance' },
    { kind: 'action-kind', name: 'scenario-merge' },
    { kind: 'governance', name: 'hitl-gated' },
    { kind: 'governance', name: 'operator-exclusive' },
  ],
  renderHints: { prominent: true, category: 'governance', confirmRequired: true },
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

export const communicationIntakeMergeAction = {
  apiName: 'MergeCommunicationIntakeConsultation',
  description: '将经独立审阅人批准的沟通线索 AIP 会诊 Scenario 提案原子合并至 MDNCompany 实时账本',
  typeClasses: [
    { kind: 'domain', name: 'commercial' },
    { kind: 'action-kind', name: 'scenario-merge' },
    { kind: 'governance', name: 'hitl-gated' },
    { kind: 'governance', name: 'operator-exclusive' },
  ],
  renderHints: { prominent: true, category: 'commercial', confirmRequired: true },
  parameters: record({
    intake: ref('CommunicationIntake'),
    scenarioId: { type: 'string', format: 'uuid' },
    revision,
  }),
  objectParameters: { intake: 'CommunicationIntake' },
  submissionCriteria: [],
  rules: [{
    op: 'applyScenario',
    scenario: { parameter: 'scenarioId' },
    expectedRevision: { parameter: 'revision' },
    objectTypes: ['CommunicationIntake', 'Evidence', 'Decision', 'Organization', 'Opportunity'],
    linkTypes: [
      'CommunicationIntakeOrganization',
      'CommunicationIntakeOpportunity',
      'CommunicationIntakeEvidence',
      'EvidenceOrganization',
      'EvidenceOpportunity',
      'EvidenceSalesOwner',
    ],
  }],
  result: { type: 'OntologyScenario', id: { parameter: 'scenarioId' } },
};

// ---------------------------------------------------------------------------
// Published MDNCompany 0.3.0 Ontology Document (Foundry 0.10.0 Enriched)
// ---------------------------------------------------------------------------

export const ontology = {
  id: 'MDNCompany',
  version: '0.3.0',
  sharedProperties,
  typeGroups,
  objectTypes: objects,
  interfaceTypes,
  linkTypes: links,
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
      returns: { type: 'boolean' },
      typeClasses: [{ kind: 'function-kind', name: 'submission-guard' }],
      renderHints: { category: 'guard' },
    })),
    ...readQueries.map(q => ({
      ...q,
      typeClasses: [
        { kind: 'function-kind', name: 'executive-query' },
        ...(q.apiName === 'GetExecutiveOverviewIncludingRestricted'
          ? [{ kind: 'security', name: 'operator-restricted-view' }]
          : []),
      ],
      renderHints: { prominent: true, category: 'executive' },
    })),
    ...sourceFunctions.map(fn => ({
      ...fn,
      typeClasses: [{ kind: 'function-kind', name: 'datasource-reader' }],
      renderHints: { category: 'ingestion' },
    })),
  ],
  actionTypes: operations.map(([apiName, description, fields, optional = [], objectParameters = {}]) => {
    const guard = guards[apiName];
    const submissionCriteria = guard ? [{
      function: guard.apiName,
      message: guard.message,
      arguments: Object.fromEntries(Object.keys(guard.parameters.properties).map(parameter => [parameter, { parameter }])),
    }] : [];
    return {
      apiName,
      description,
      parameters: record(fields, optional),
      objectParameters,
      submissionCriteria,
      function: apiName,
      ...classifyAction(apiName),
    };
  }),
  dataSources,
};
