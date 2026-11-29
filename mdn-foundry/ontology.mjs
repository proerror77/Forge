import {
  MILESTONE_LEGAL_TRANSITIONS,
  MILESTONE_TERMINAL_STATUSES,
  OPPORTUNITY_ACTIVE_STAGES,
  OPPORTUNITY_LEGAL_TRANSITIONS,
  OPPORTUNITY_TERMINAL_STAGES,
} from './implementation.mjs';

export {
  MILESTONE_LEGAL_TRANSITIONS,
  MILESTONE_TERMINAL_STATUSES,
  OPPORTUNITY_ACTIVE_STAGES,
  OPPORTUNITY_LEGAL_TRANSITIONS,
  OPPORTUNITY_TERMINAL_STAGES,
};

const text = { type: 'string', minLength: 1, maxLength: 2000 };
const longText = { type: 'string', minLength: 1, maxLength: 8000 };
const id = { type: 'string', minLength: 1, maxLength: 200 };
const key = { ...id, maxLength: 80, pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$' };
const timestamp = { type: 'string', format: 'date-time' };
const revision = { type: 'integer', minimum: 1 };
const nonNegativeNumber = { type: 'number', minimum: 0 };
const percentage = { type: 'number', minimum: 0, maximum: 100 };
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
  { apiName: 'id', description: '稳定标识', schema: id, required: true },
  { apiName: 'name', description: '显示名称', schema: text, required: true },
  { apiName: 'sourceSystem', description: '来源系统', schema: id, required: false },
  { apiName: 'sourceId', description: '来源稳定标识', schema: id, required: false },
  { apiName: 'sourceVersion', description: '来源修订或内容摘要', schema: text, required: false },
  { apiName: 'occurredAt', description: '事实发生时间', schema: timestamp, required: false },
  { apiName: 'recordedAt', description: '首次记录时间（创建后不可篡改）', schema: timestamp, required: false },
  { apiName: 'updatedAt', description: '最后更新时间', schema: timestamp, required: false },
  { apiName: 'confirmationState', description: '确认状态', schema: confirmationState, required: false },
  { apiName: 'dueAt', description: '结构化到期时间', schema: timestamp, required: false },
];

const sharedProp = (sharedProperty, required = false, description) => ({
  sharedProperty,
  required,
  ...(description ? { description } : {}),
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

const prop = (description, schema, required = true) => ({ description, schema, required });

const object = (apiName, displayName, description, properties, interfaces = {}) => ({
  apiName,
  displayName,
  description,
  primaryKey: 'id',
  titleProperty: 'name',
  interfaces,
  properties: {
    id: sharedProp('id', true),
    name: sharedProp('name', true),
    ...properties,
  },
});

// ---------------------------------------------------------------------------
// Business Object Types (15)
// ---------------------------------------------------------------------------

const objects = [
  object('Project', '项目', '有明确目标、归属边界、业务所有者和主负责人的工作范围', {
    kind: prop('项目类别', projectKind),
    objective: prop('目标', text),
    dataScope: prop('数据披露范围', dataScope, false),
    ipReusePolicy: prop('IP 复用策略', ipReusePolicy, false),
    commercialStage: prop('商务阶段', commercialStage, false),
    deliveryStage: prop('实施交付阶段', deliveryStage, false),
    deploymentStage: prop('部署阶段', deploymentStage, false),
    acceptanceStage: prop('验收阶段', acceptanceStage, false),
    billingStage: prop('款项阶段', billingStage, false),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
    Accountable: accountableInterfaceMapping('primaryOwnerPerson'),
    Blockable: blockableInterfaceMapping(),
  }),

  object('Commitment', '承诺', '对明确对象作出、有责任人和交付条件的承诺', {
    dueCondition: prop('日期或触发条件', text),
    state: prop('承诺状态', commitmentState),
    dueAt: sharedProp('dueAt', false),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
    Accountable: accountableInterfaceMapping('ownerPerson'),
    Blockable: blockableInterfaceMapping(),
  }),

  object('AcceptanceCriterion', '验收标准', '来自已确认范围、可用于判断交付版本的条件（支持 1:N 多项标准）', {
    requirement: prop('应验证的条件', text),
  }),

  object('DeliverableVersion', '交付版本', '带制品和版本标识的一次提交', {
    artifactRef: prop('制品引用', text),
    version: prop('制品版本', key),
    submittedAgainstRevision: prop('提交时核对的承诺修订', revision),
  }),

  object('Evidence', '证据', '与已知业务事实关联的可追溯来源引用', {
    kind: prop('证据类别', evidenceKind),
    sourceRef: prop('来源定位', text),
    sourceVersion: sharedProp('sourceVersion', true),
    occurredAt: sharedProp('occurredAt', true),
    recordedAt: sharedProp('recordedAt', true),
    updatedAt: sharedProp('updatedAt', false),
    sourceSystem: sharedProp('sourceSystem', false),
    sourceId: sharedProp('sourceId', false),
    confirmationState: sharedProp('confirmationState', false),
    notes: prop('脱敏关键结论或说明', text, false),
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
  }),

  object('AcceptanceReview', '验收结论', '授权人员依据约定标准对指定交付版本作出的结论', {
    result: prop('验收结论', outcome),
    authorityBasis: prop('结论确认权的依据', text),
    recordedBy: prop('登记结论的身份', id),
  }),

  object('Organization', '组织', '可作为客户、合作方、供应商、潜在客户或内部主体的机构', {
    orgRole: prop('组织角色', orgRole),
    legalName: prop('法定名称（人工/合同核实字段，来源同步严禁覆盖）', text, false),
    aliases: prop('别名列表', stringList, false),
    partnerType: prop('合作方类别', partnerType, false),
    customerStatus: prop('CRM 客户阶段状态', customerStatus, false),
    partnerStatus: prop('合作方推进状态', partnerStatus, false),
    industry: prop('所属行业', text, false),
    sourceChannel: prop('来源渠道', text, false),
    customerType: prop('客户类型', text, false),
    cooperationMode: prop('合作模式', text, false),
    notes: prop('非结构化备注（严禁堆砌结构化字段或敏感原文）', text, false),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
  }),

  object('Person', '联系人', '参与商业协作或项目交付的自然人（支持 M:N 归属多个组织）', {
    roleTitle: prop('岗位或业务角色', text, false),
    contactValidity: prop('联系可达性', contactValidity, false),
    channelRef: prop('脱敏渠道引用', text, false),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
  }),

  object('Opportunity', '商机', '有出处、责任人和下一步推进计划的潜在商业合作', {
    stage: prop('商机阶段', opportunityStage),
    opportunityType: prop('商机类别', opportunityType, false),
    amount: prop('预计金额（配合 ISO 4217 currency 使用）', nonNegativeNumber, false),
    currency: prop('ISO 4217 币种', isoCurrency, false),
    pricingStatus: prop('报价状态', pricingStatus, false),
    winRate: prop('预计赢单率（0-100）', percentage, false),
    nextAction: prop('下一步动作', text, false),
    nextActionDue: prop('下一步目标日期或条件', text, false),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
    Accountable: accountableInterfaceMapping('ownerPerson'),
  }),

  object('WorkItem', '工作项', '为兑现承诺或推进项目安排的具体执行事项', {
    status: prop('工作项状态', workItemStatus),
    description: prop('工作内容说明', text, false),
    dueCondition: prop('日期或触发条件', text, false),
    dueAt: sharedProp('dueAt', false),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
    Accountable: accountableInterfaceMapping('ownerPerson'),
    Blockable: blockableInterfaceMapping(),
  }),

  object('Dependency', '依赖与阻塞', '影响承诺、工作项、项目或商业节点推进的前置依赖与阻塞关系（通过唯一显式链接指向 Blockable 对象）', {
    kind: prop('依赖类型', dependencyKind),
    status: prop('依赖状态', dependencyStatus),
    reason: prop('阻塞或依赖原因', text),
    resolvedAt: prop('解除时间', timestamp, false),
    resolutionNote: prop('解除说明', text, false),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
    Accountable: accountableInterfaceMapping('blockerOwnerPerson'),
  }),

  object('Decision', '决定事项', '需要明确决策人、影响范围与依据的经营或交付决定', {
    question: prop('待决问题', text),
    status: prop('决定状态', decisionStatus),
    affectedScope: prop('影响范围', text),
    optionsSummary: prop('候选方案摘要', text, false),
    decisionOutcome: prop('最终决定（被替代时永久保留原定案结论）', text, false),
    rationale: prop('决策依据（被替代时永久保留原定案依据）', text, false),
    dueAt: sharedProp('dueAt', false),
    decidedAt: prop('作出决定时间（被替代时永久保留）', timestamp, false),
    decidedBy: prop('登记决定身份（被替代时永久保留）', id, false),
    supersededAt: prop('被替代时间', timestamp, false),
    supersededByActor: prop('执行替代操作的身份', id, false),
    supersededReason: prop('替代原因说明', text, false),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
    Accountable: accountableInterfaceMapping('deciderPerson'),
  }),

  object('Asset', '公司资产', '公司拥有或获准维护复用的网站、引擎、连接器、模板与方法论资产', {
    assetKind: prop('资产类别', assetKind),
    version: prop('资产版本', key),
    reuseScope: prop('复用范围', reuseScope),
    status: prop('资产状态', assetStatus),
    canonicalRef: prop('规范定位或网址引用', text, false),
    description: prop('资产说明', text, false),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
    Accountable: accountableInterfaceMapping('maintainerPerson'),
  }),

  object('ProjectSummary', '项目摘要', '来自独立项目本体获准发布的跨项目经营摘要', {
    sourceInstallation: prop('来源安装标识', id),
    sourceOntology: prop('来源本体标识', id),
    sourceObjectId: prop('来源对象标识', id),
    summaryVersion: prop('摘要版本', key),
    occurredAt: sharedProp('occurredAt', true),
    disclosureLevel: prop('披露级别', disclosureLevel),
    status: prop('摘要状态', summaryStatus),
    summaryKind: prop('摘要类别', summaryKind, false),
    summaryText: prop('摘要正文', longText, false),
    expiresAt: prop('过期时间（须晚于 occurredAt）', timestamp, false),
    revocationReason: prop('撤销原因', text, false),
    recordedAt: sharedProp('recordedAt', false),
    updatedAt: sharedProp('updatedAt', false),
    confirmationState: sharedProp('confirmationState', false),
  }, {
    ProvenanceTracked: provenanceInterfaceMapping({
      sourceSystem: 'sourceInstallation',
      sourceId: 'sourceObjectId',
      sourceVersion: 'summaryVersion',
    }),
  }),

  object('CommercialMilestone', '商业节点', '衔接合同或 SOW 条款、付款触发条件、承诺与收款状态的商业节点', {
    contractRef: prop('合同或 SOW 引用', text),
    triggerCondition: prop('付款触发条件', text),
    status: prop('款项节点状态', milestoneStatus),
    amount: prop('节点金额', nonNegativeNumber, false),
    currency: prop('ISO 4217 币种', isoCurrency, false),
    dueAt: sharedProp('dueAt', false),
    invoiceRef: prop('发票或账单引用', text, false),
    paymentEvidenceRef: prop('收款凭证引用', text, false),
    requiresAcceptedCommitment: prop('是否要求关联承诺已获正式验收', bool, false),
    ...provenanceProperties,
  }, {
    ProvenanceTracked: provenanceInterfaceMapping(),
    Blockable: blockableInterfaceMapping(),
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
    description: '外部 CRM 同步与人工核实的组织、联系人、商机与接触证据',
    objectTypes: ['Organization', 'Person', 'Opportunity', 'Evidence'],
  },
  {
    apiName: 'DeliveryGovernance',
    displayName: '项目交付与验收闭环',
    description: '项目边界、承诺、多项验收标准、交付版本与独立验收结论',
    objectTypes: ['Project', 'Commitment', 'AcceptanceCriterion', 'DeliverableVersion', 'AcceptanceReview'],
  },
  {
    apiName: 'ExecutionAndDecisions',
    displayName: '执行阻塞与经营决策',
    description: '执行工作项、Blockable 依赖阻塞与经营决定事项',
    objectTypes: ['WorkItem', 'Dependency', 'Decision'],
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
// Link Types (48 explicit typed graph relationships — zero string pseudo-FKs)
// ---------------------------------------------------------------------------

const link = (apiName, description, fromType, fromName, toType, toName, toCard = 'many', fromCard = 'one') => ({
  apiName,
  description,
  from: { type: fromType, name: fromName, cardinality: fromCard },
  to: { type: toType, name: toName, cardinality: toCard },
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

  ['RecordEvidence', '独立登记可追溯证据（如 CRM 接触活动、发件记录、POC 学习或交接演练）并关联组织/商机', {
    id: key, name: text, kind: evidenceKind, sourceRef: text, sourceVersion: text, occurredAt: timestamp,
    organization: ref('Organization'), opportunity: ref('Opportunity'),
    sourceSystem: id, sourceId: id, confirmationState, notes: text,
  }, ['organization', 'opportunity', 'sourceSystem', 'sourceId', 'confirmationState', 'notes']],

  // Execution, Blockable Dependency & Decision Actions
  ['RecordWorkItem', '在项目下登记执行工作项并绑定规范主负责人与可选承诺', {
    project: ref('Project'), id: key, name: text, ownerPerson: ref('Person'),
    commitment: ref('Commitment'),
    status: workItemStatus, description: text, dueCondition: text, dueAt: timestamp,
    ...provenanceInput,
  }, ['commitment', 'status', 'description', 'dueCondition', 'dueAt', ...provenanceInputKeys], {
    project: 'Project', ownerPerson: 'Person',
  }],

  ['UpdateWorkItemStatus', '更新工作项执行状态与负责人链接', {
    workItem: ref('WorkItem'), expectedRevision: revision, status: workItemStatus,
    description: text, dueCondition: text, dueAt: timestamp, ownerPerson: ref('Person'),
  }, ['description', 'dueCondition', 'dueAt', 'ownerPerson'], { workItem: 'WorkItem' }],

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
];

// ---------------------------------------------------------------------------
// Machinery State Machines (4 ProcessLogs; transitions derived from shared tables)
// ---------------------------------------------------------------------------

export const commitmentMachinery = {
  states: commitmentState.enum.map(name => ({ name, ...(name === 'fulfilled' && { terminal: true }) })),
  transitions: [
    { from: null, to: 'open', action: 'RecordCommitment' },
    { from: 'open', to: 'in_review', action: 'SubmitDeliverable', execution: { subject: 'commitment' } },
    { from: 'in_review', to: 'needs_changes', action: 'RecordAcceptance', execution: { subject: 'commitment' } },
    { from: 'needs_changes', to: 'in_review', action: 'SubmitDeliverable', execution: { subject: 'commitment' } },
    { from: 'in_review', to: 'fulfilled', action: 'RecordAcceptance', execution: { subject: 'commitment' } },
  ],
};

export const decisionMachinery = {
  states: decisionStatus.enum.map(name => ({ name, ...(name === 'superseded' && { terminal: true }) })),
  transitions: [
    { from: null, to: 'pending', action: 'RecordDecision' },
    { from: 'pending', to: 'decided', action: 'ResolveDecision', execution: { subject: 'decision' } },
    { from: 'pending', to: 'superseded', action: 'ResolveDecision', execution: { subject: 'decision' } },
    { from: 'decided', to: 'superseded', action: 'ResolveDecision', execution: { subject: 'decision' } },
  ],
};

export const opportunityMachinery = {
  states: opportunityStage.enum.map(name => ({ name, ...(OPPORTUNITY_TERMINAL_STAGES.has(name) && { terminal: true }) })),
  transitions: [
    ...opportunityStage.enum.map(stage => ({ from: null, to: stage, action: 'RecordOpportunity' })),
    ...[...OPPORTUNITY_LEGAL_TRANSITIONS.entries()].flatMap(([from, targets]) =>
      [...targets].map(to => ({ from, to, action: 'AdvanceOpportunityStage', execution: { subject: 'opportunity' } })),
    ),
  ],
  metrics: {
    node: { label: '预计商机金额', aggregation: { op: 'sum', property: 'amount' }, decimals: 0 },
  },
};

export const commercialMilestoneMachinery = {
  states: milestoneStatus.enum.map(name => ({ name, ...(MILESTONE_TERMINAL_STATUSES.has(name) && { terminal: true }) })),
  transitions: [
    { from: null, to: 'scheduled', action: 'RecordCommercialMilestone' },
    ...[...MILESTONE_LEGAL_TRANSITIONS.entries()].flatMap(([from, targets]) =>
      [...targets].map(to => ({ from, to, action: 'AdvanceCommercialMilestone', execution: { subject: 'milestone' } })),
    ),
  ],
  metrics: {
    node: { label: '商业节点金额', aggregation: { op: 'sum', property: 'amount' }, decimals: 0 },
  },
};

export const scenarioMergeAction = {
  apiName: 'MergeScenarioProposal',
  description: '将已审阅批准的 Scenario 变更提案原子合并至 MDNCompany 实时账本',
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

// ---------------------------------------------------------------------------
// Published MDNCompany 0.3.0 Ontology Document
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
      apiName, description, parameters: record(fields, optional), returns: ref(), edits: true,
    })),
    ...Object.values(guards).map(({ apiName, description, parameters }) => ({
      apiName, description, parameters, returns: { type: 'boolean' },
    })),
    ...readQueries,
    ...sourceFunctions,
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
    };
  }),
  dataSources,
};
