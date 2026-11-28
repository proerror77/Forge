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
const contactValidity = choices('reachable', 'pending');
const opportunityStage = choices('research', 'lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost');
const pricingStatus = choices('unpriced', 'indicative', 'quoted', 'contracted');
const workItemStatus = choices('todo', 'in_progress', 'blocked', 'done', 'cancelled');
const dependencyKind = choices('blocks', 'requires_input', 'depends_on', 'external_wait');
const dependencyStatus = choices('active', 'resolved', 'waived');
const dependencyTargetType = choices('Commitment', 'WorkItem', 'Project', 'CommercialMilestone');
const decisionStatus = choices('pending', 'decided', 'superseded');
const assetKind = choices('website', 'engine', 'connector', 'template', 'ontology_pack', 'methodology', 'tool');
const reuseScope = choices('company_internal', 'client_reusable', 'open_source', 'project_bound');
const assetStatus = choices('active', 'beta', 'deprecated', 'archived');
const disclosureLevel = choices('company_internal', 'executive_only', 'partner_shareable', 'public');
const summaryStatus = choices('active', 'stale', 'revoked');
const milestoneStatus = choices('scheduled', 'trigger_met', 'invoiced', 'paid', 'disputed', 'waived');

const record = (properties, optional = []) => ({
  type: 'object',
  properties,
  required: Object.keys(properties).filter(name => !optional.includes(name)),
  additionalProperties: false,
});
const ref = type => record({ type: type ? choices(type) : id, id });

const provenanceFields = {
  sourceSystem: ['来源系统', id],
  sourceId: ['来源稳定标识', id],
  sourceVersion: ['来源修订或内容摘要', text],
  occurredAt: ['事实发生时间', timestamp],
  recordedAt: ['记录时间', timestamp],
  confirmationState: ['确认状态', confirmationState],
};
const provenanceKeys = Object.keys(provenanceFields);
const provenanceInput = {
  sourceSystem: id,
  sourceId: id,
  sourceVersion: text,
  occurredAt: timestamp,
  confirmationState,
};
const provenanceInputKeys = Object.keys(provenanceInput);

const object = (apiName, displayName, description, fields, optional = []) => ({
  apiName, displayName, description, primaryKey: 'id', titleProperty: 'name', interfaces: {},
  properties: Object.fromEntries(Object.entries({
    id: ['稳定标识', id],
    name: ['显示名称', text],
    ...fields,
  }).map(([name, [desc, schema]]) => [name, { description: desc, schema, required: !optional.includes(name) }])),
});

const objects = [
  object('Project', '项目', '有明确目标、归属边界、业务所有者和主负责人的工作范围', {
    kind: ['项目类别', projectKind],
    objective: ['目标', text],
    businessOwner: ['业务所有者', text],
    primaryOwner: ['主负责人', text],
    commissioner: ['委托方', text],
    executor: ['执行方', text],
    dataScope: ['数据披露范围', dataScope],
    ipReusePolicy: ['IP 复用策略', ipReusePolicy],
    commercialStage: ['商务阶段', commercialStage],
    deliveryStage: ['实施交付阶段', deliveryStage],
    deploymentStage: ['部署阶段', deploymentStage],
    acceptanceStage: ['验收阶段', acceptanceStage],
    billingStage: ['款项阶段', billingStage],
    ...provenanceFields,
  }, [
    'commissioner', 'executor', 'dataScope', 'ipReusePolicy',
    'commercialStage', 'deliveryStage', 'deploymentStage', 'acceptanceStage', 'billingStage',
    ...provenanceKeys,
  ]),
  object('Commitment', '承诺', '对明确对象作出、有责任人和交付条件的承诺', {
    recipient: ['承诺对象', text],
    primaryOwner: ['主负责人', text],
    dueCondition: ['日期或触发条件', text],
    state: ['承诺状态', commitmentState],
    currentDeliveryId: ['当前提交的交付版本', id],
    dueAt: ['结构化到期时间', timestamp],
    ...provenanceFields,
  }, ['currentDeliveryId', 'dueAt', ...provenanceKeys]),
  object('AcceptanceCriterion', '验收标准', '来自已确认范围、可用于判断交付版本的条件', {
    requirement: ['应验证的条件', text],
  }),
  object('DeliverableVersion', '交付版本', '带制品和版本标识的一次提交', {
    artifactRef: ['制品引用', text],
    version: ['制品版本', key],
    submittedAgainstRevision: ['提交时核对的承诺修订', revision],
  }),
  object('Evidence', '证据', '与已知业务事实关联的可追溯来源引用', {
    kind: ['证据类别', evidenceKind],
    sourceRef: ['来源定位', text],
    sourceVersion: ['来源修订或内容摘要', text],
    occurredAt: ['事实发生时间', timestamp],
    recordedAt: ['记录时间', timestamp],
    sourceSystem: ['来源系统', id],
    sourceId: ['来源稳定标识', id],
    confirmationState: ['确认状态', confirmationState],
    notes: ['脱敏关键结论或说明', text],
  }, ['sourceSystem', 'sourceId', 'confirmationState', 'notes']),
  object('AcceptanceReview', '验收结论', '授权人员依据约定标准对指定交付版本作出的结论', {
    result: ['验收结论', outcome],
    reviewer: ['作出结论的人或约定主体', text],
    authorityBasis: ['结论确认权的依据', text],
    recordedBy: ['登记结论的身份', id],
  }),
  object('Organization', '组织', '可作为客户、合作方、供应商、潜在客户或内部主体的机构', {
    orgRole: ['组织角色', orgRole],
    legalName: ['法定名称', text],
    aliases: ['别名列表', stringList],
    partnerType: ['合作方类别', text],
    customerStatus: ['来源客户状态快照', text],
    notes: ['备注', text],
    ...provenanceFields,
  }, ['legalName', 'aliases', 'partnerType', 'customerStatus', 'notes', ...provenanceKeys]),
  object('Person', '联系人', '参与商业协作或项目交付的自然人', {
    roleTitle: ['岗位或业务角色', text],
    contactValidity: ['联系可达性', contactValidity],
    channelRef: ['脱敏渠道引用', text],
    ...provenanceFields,
  }, ['roleTitle', 'contactValidity', 'channelRef', ...provenanceKeys]),
  object('Opportunity', '商机', '有出处、责任人和下一步推进计划的潜在商业合作', {
    stage: ['商机阶段', opportunityStage],
    primaryOwner: ['主负责人', text],
    opportunityType: ['商机类别', text],
    amountUsd: ['预计金额（USD）', nonNegativeNumber],
    currency: ['币种', text],
    pricingStatus: ['报价状态', pricingStatus],
    winRate: ['预计赢单率（0-100）', percentage],
    nextAction: ['下一步动作', text],
    nextActionDue: ['下一步目标日期或条件', text],
    ...provenanceFields,
  }, [
    'opportunityType', 'amountUsd', 'currency', 'pricingStatus', 'winRate',
    'nextAction', 'nextActionDue', ...provenanceKeys,
  ]),
  object('WorkItem', '工作项', '为兑现承诺或推进项目安排的具体执行事项', {
    primaryOwner: ['主负责人', text],
    status: ['工作项状态', workItemStatus],
    description: ['工作内容说明', text],
    dueCondition: ['日期或触发条件', text],
    dueAt: ['目标完成时间', timestamp],
    ...provenanceFields,
  }, ['description', 'dueCondition', 'dueAt', ...provenanceKeys]),
  object('Dependency', '依赖与阻塞', '影响承诺、工作项、项目或商业节点推进的前置依赖与阻塞关系', {
    kind: ['依赖类型', dependencyKind],
    status: ['依赖状态', dependencyStatus],
    blockingTargetType: ['受影响对象类型', dependencyTargetType],
    blockingTargetId: ['受影响对象标识', id],
    reason: ['阻塞或依赖原因', text],
    blockerOwner: ['解除阻塞责任人', text],
    resolvedAt: ['解除时间', timestamp],
    resolutionNote: ['解除说明', text],
    ...provenanceFields,
  }, ['blockerOwner', 'resolvedAt', 'resolutionNote', ...provenanceKeys]),
  object('Decision', '决定事项', '需要明确决策人、影响范围与依据的经营或交付决定', {
    question: ['待决问题', text],
    status: ['决定状态', decisionStatus],
    decider: ['决策人', text],
    affectedScope: ['影响范围', text],
    optionsSummary: ['候选方案摘要', text],
    decisionOutcome: ['最终决定', text],
    rationale: ['决策依据', text],
    dueAt: ['期望决定时间', timestamp],
    decidedAt: ['作出决定时间', timestamp],
    decidedBy: ['登记决定身份', id],
    supersededById: ['替代决定标识', id],
    ...provenanceFields,
  }, [
    'optionsSummary', 'decisionOutcome', 'rationale', 'dueAt',
    'decidedAt', 'decidedBy', 'supersededById', ...provenanceKeys,
  ]),
  object('Asset', '公司资产', '公司拥有或获准维护复用的网站、引擎、连接器、模板与方法论资产', {
    assetKind: ['资产类别', assetKind],
    version: ['资产版本', key],
    owner: ['资产所有者', text],
    maintainer: ['维护责任人', text],
    reuseScope: ['复用范围', reuseScope],
    status: ['资产状态', assetStatus],
    canonicalRef: ['规范定位或网址引用', text],
    description: ['资产说明', text],
    ...provenanceFields,
  }, ['canonicalRef', 'description', ...provenanceKeys]),
  object('ProjectSummary', '项目摘要', '来自独立项目本体获准发布的跨项目经营摘要', {
    sourceInstallation: ['来源安装标识', id],
    sourceOntology: ['来源本体标识', id],
    sourceObjectId: ['来源对象标识', id],
    summaryVersion: ['摘要版本', key],
    dedupeKey: ['来源与版本去重键', text],
    occurredAt: ['事实发生时间', timestamp],
    disclosureLevel: ['披露级别', disclosureLevel],
    status: ['摘要状态', summaryStatus],
    evidenceRef: ['证据引用', text],
    summaryKind: ['摘要类别', text],
    summaryText: ['摘要正文', longText],
    expiresAt: ['过期时间', timestamp],
    supersedesId: ['替代的旧摘要标识', id],
    revocationReason: ['撤销原因', text],
    recordedAt: ['记录时间', timestamp],
  }, ['summaryKind', 'summaryText', 'expiresAt', 'supersedesId', 'revocationReason', 'recordedAt']),
  object('CommercialMilestone', '商业节点', '衔接合同或 SOW 条款、付款触发条件、承诺与收款状态的商业节点', {
    contractRef: ['合同或 SOW 引用', text],
    triggerCondition: ['付款触发条件', text],
    status: ['款项节点状态', milestoneStatus],
    amount: ['节点金额', nonNegativeNumber],
    currency: ['币种', text],
    dueAt: ['预计结算时间', timestamp],
    invoiceRef: ['发票或账单引用', text],
    paymentEvidenceRef: ['收款凭证引用', text],
    requiresAcceptedCommitment: ['是否要求关联承诺已获正式验收', bool],
    ...provenanceFields,
  }, [
    'amount', 'currency', 'dueAt', 'invoiceRef', 'paymentEvidenceRef',
    'requiresAcceptedCommitment', ...provenanceKeys,
  ]),
];

const link = (apiName, description, childType, childName, parentType, parentName, reverse = 'many') => ({
  apiName, description,
  from: { type: childType, name: childName, cardinality: 'one' },
  to: { type: parentType, name: parentName, cardinality: reverse },
});

const links = [
  // 0.1.0 preserved links
  link('CommitmentProject', '承诺归属项目', 'Commitment', 'project', 'Project', 'commitments'),
  link('CriterionCommitment', '试点承诺对应一个已确认标准', 'AcceptanceCriterion', 'commitment', 'Commitment', 'criterion', 'one'),
  link('CommitmentScopeEvidence', '承诺的范围来源', 'Commitment', 'scopeEvidence', 'Evidence', 'confirmedCommitment', 'one'),
  link('DeliveryCommitment', '提交的版本对应承诺', 'DeliverableVersion', 'commitment', 'Commitment', 'deliveryVersions'),
  link('DeliveryVerification', '该版本的内部验证', 'DeliverableVersion', 'verification', 'Evidence', 'verifiedDelivery', 'one'),
  link('ReviewDelivery', '结论只适用于对应提交版本', 'AcceptanceReview', 'delivery', 'DeliverableVersion', 'review', 'one'),
  link('ReviewCriterion', '作出结论采用的标准', 'AcceptanceReview', 'criterion', 'AcceptanceCriterion', 'reviews'),
  link('ReviewEvidence', '确认结论的来源', 'AcceptanceReview', 'decisionEvidence', 'Evidence', 'recordedReview', 'one'),
  // 0.2.0 CRM, execution, decision, asset, federation & commercial links
  link('PersonOrganization', '联系人所属组织', 'Person', 'organization', 'Organization', 'people'),
  link('OpportunityOrganization', '商机对应组织', 'Opportunity', 'organization', 'Organization', 'opportunities'),
  link('OpportunityPrimaryContact', '商机主联系人', 'Opportunity', 'primaryContact', 'Person', 'opportunities'),
  link('ProjectOrganization', '项目关联委托组织', 'Project', 'clientOrganization', 'Organization', 'projects'),
  link('ProjectOpportunity', '项目来源商机', 'Project', 'originOpportunity', 'Opportunity', 'projects'),
  link('WorkItemProject', '工作项归属项目', 'WorkItem', 'project', 'Project', 'workItems'),
  link('WorkItemCommitment', '工作项服务于指定承诺', 'WorkItem', 'commitment', 'Commitment', 'workItems'),
  link('DependencyProject', '依赖归属项目', 'Dependency', 'project', 'Project', 'dependencies'),
  link('DependencyBlockedCommitment', '依赖阻塞指定承诺', 'Dependency', 'blockedCommitment', 'Commitment', 'blockingDependencies'),
  link('DependencyBlockedWorkItem', '依赖阻塞指定工作项', 'Dependency', 'blockedWorkItem', 'WorkItem', 'blockingDependencies'),
  link('DecisionProject', '决定事项归属项目', 'Decision', 'project', 'Project', 'decisions'),
  link('DecisionEvidence', '决定依据证据', 'Decision', 'basisEvidence', 'Evidence', 'supportedDecision', 'one'),
  link('AssetProject', '资产关联所属项目', 'Asset', 'project', 'Project', 'assets'),
  link('ProjectSummaryProject', '联邦摘要关联公司侧项目', 'ProjectSummary', 'project', 'Project', 'summaries'),
  link('CommercialMilestoneProject', '商业节点归属项目', 'CommercialMilestone', 'project', 'Project', 'commercialMilestones'),
  link('CommercialMilestoneCommitment', '商业节点关联的验收承诺', 'CommercialMilestone', 'commitment', 'Commitment', 'commercialMilestones'),
  link('CommercialMilestoneReceipt', '商业节点收款凭证', 'CommercialMilestone', 'paymentReceipt', 'Evidence', 'recordedMilestone', 'one'),
];

const evidence = record(
  { sourceRef: text, sourceVersion: text, occurredAt: timestamp, sourceSystem: id, sourceId: id, confirmationState, notes: text },
  ['sourceSystem', 'sourceId', 'confirmationState', 'notes'],
);

// [apiName, description, fields, optionalFields, objectParameters]
const operations = [
  // 0.1.0 preserved & backward-compatible actions
  ['RegisterProject', '登记明确的项目目标、归属边界与多维初始状态', {
    id: key, name: text, kind: projectKind, objective: text, businessOwner: text, primaryOwner: text,
    commissioner: text, executor: text, dataScope, ipReusePolicy,
    commercialStage, deliveryStage, deploymentStage, acceptanceStage, billingStage,
    clientOrganization: ref('Organization'), originOpportunity: ref('Opportunity'),
    ...provenanceInput,
  }, [
    'commissioner', 'executor', 'dataScope', 'ipReusePolicy',
    'commercialStage', 'deliveryStage', 'deploymentStage', 'acceptanceStage', 'billingStage',
    'clientOrganization', 'originOpportunity', ...provenanceInputKeys,
  ]],
  ['RecordCommitment', '登记已确认的承诺、单项验收标准和范围来源', {
    project: ref('Project'), id: key, name: text, recipient: text, primaryOwner: text,
    dueCondition: text, criterion: text, scopeEvidence: evidence,
    dueAt: timestamp, ...provenanceInput,
  }, ['dueAt', ...provenanceInputKeys], { project: 'Project' }],
  ['SubmitDeliverable', '登记指定版本、内部验证证据并进入待验收', {
    commitment: ref('Commitment'), expectedRevision: revision, version: key, name: text,
    artifactRef: text, verification: evidence,
  }, [], { commitment: 'Commitment' }],
  ['RecordAcceptance', '登记已有的验收结论并更新承诺状态', {
    commitment: ref('Commitment'), expectedRevision: revision, delivery: ref('DeliverableVersion'),
    result: outcome, reviewer: text, authorityBasis: text, decisionEvidence: evidence,
  }, [], { commitment: 'Commitment', delivery: 'DeliverableVersion' }],

  // 0.2.0 project dimensions & CRM actions
  ['UpdateProjectDimensions', '按维度独立更新项目归属边界与商务/实施/部署/验收/款项状态', {
    project: ref('Project'), expectedRevision: revision,
    commissioner: text, executor: text, dataScope, ipReusePolicy,
    commercialStage, deliveryStage, deploymentStage, acceptanceStage, billingStage,
    confirmationState, sourceVersion: text,
  }, [
    'commissioner', 'executor', 'dataScope', 'ipReusePolicy',
    'commercialStage', 'deliveryStage', 'deploymentStage', 'acceptanceStage', 'billingStage',
    'confirmationState', 'sourceVersion',
  ], { project: 'Project' }],
  ['RegisterOrganization', '登记客户、合作方、供应商或内部组织及来源映射', {
    id: key, name: text, orgRole,
    legalName: text, aliases: stringList, partnerType: text, customerStatus: text, notes: text,
    ...provenanceInput,
  }, ['legalName', 'aliases', 'partnerType', 'customerStatus', 'notes', ...provenanceInputKeys]],
  ['RegisterPerson', '登记业务联系人并关联所属组织（仅存脱敏渠道引用）', {
    id: key, name: text,
    organization: ref('Organization'), roleTitle: text, contactValidity, channelRef: text,
    ...provenanceInput,
  }, ['organization', 'roleTitle', 'contactValidity', 'channelRef', ...provenanceInputKeys]],
  ['RecordOpportunity', '登记带来源映射与推进阶段的商机', {
    id: key, name: text, stage: opportunityStage, primaryOwner: text,
    organization: ref('Organization'), primaryContact: ref('Person'),
    opportunityType: text, amountUsd: nonNegativeNumber, currency: text, pricingStatus, winRate: percentage,
    nextAction: text, nextActionDue: text, ...provenanceInput,
  }, [
    'organization', 'primaryContact', 'opportunityType', 'amountUsd', 'currency',
    'pricingStatus', 'winRate', 'nextAction', 'nextActionDue', ...provenanceInputKeys,
  ]],
  ['AdvanceOpportunityStage', '推进商机阶段并更新下一步计划', {
    opportunity: ref('Opportunity'), expectedRevision: revision, stage: opportunityStage,
    nextAction: text, nextActionDue: text, pricingStatus, winRate: percentage, amountUsd: nonNegativeNumber,
    sourceVersion: text,
  }, ['nextAction', 'nextActionDue', 'pricingStatus', 'winRate', 'amountUsd', 'sourceVersion'], { opportunity: 'Opportunity' }],

  // 0.2.0 execution, dependency & decision actions
  ['RecordWorkItem', '在项目下登记执行工作项并可选关联承诺', {
    project: ref('Project'), id: key, name: text, primaryOwner: text,
    commitment: ref('Commitment'), status: workItemStatus, description: text, dueCondition: text, dueAt: timestamp,
    ...provenanceInput,
  }, ['commitment', 'status', 'description', 'dueCondition', 'dueAt', ...provenanceInputKeys], { project: 'Project' }],
  ['UpdateWorkItemStatus', '更新工作项执行状态', {
    workItem: ref('WorkItem'), expectedRevision: revision, status: workItemStatus,
    description: text, dueCondition: text, dueAt: timestamp,
  }, ['description', 'dueCondition', 'dueAt'], { workItem: 'WorkItem' }],
  ['RecordDependency', '登记阻塞或前置依赖关系并标注受影响对象', {
    id: key, name: text, kind: dependencyKind, blockingTargetType: dependencyTargetType,
    blockingTargetId: id, reason: text,
    project: ref('Project'), blockedCommitment: ref('Commitment'), blockedWorkItem: ref('WorkItem'),
    blockerOwner: text, ...provenanceInput,
  }, ['project', 'blockedCommitment', 'blockedWorkItem', 'blockerOwner', ...provenanceInputKeys]],
  ['ResolveDependency', '解除或豁免一条活动依赖/阻塞', {
    dependency: ref('Dependency'), expectedRevision: revision, status: choices('resolved', 'waived'),
    resolutionNote: text,
  }, ['resolutionNote'], { dependency: 'Dependency' }],
  ['RecordDecision', '登记待决经营或交付事项', {
    id: key, name: text, question: text, decider: text, affectedScope: text,
    project: ref('Project'), optionsSummary: text, dueAt: timestamp, ...provenanceInput,
  }, ['project', 'optionsSummary', 'dueAt', ...provenanceInputKeys]],
  ['ResolveDecision', '作出决定或将既有决定标记为被替代', {
    decision: ref('Decision'), expectedRevision: revision, status: choices('decided', 'superseded'),
    decisionOutcome: text, rationale: text, supersededById: id, basisEvidence: evidence,
  }, ['supersededById', 'basisEvidence'], { decision: 'Decision' }],

  // 0.2.0 company assets, federated summaries & commercial milestones
  ['RegisterAsset', '登记公司资产、版本、归属与复用范围', {
    id: key, name: text, assetKind, version: key, owner: text, maintainer: text, reuseScope, status: assetStatus,
    project: ref('Project'), canonicalRef: text, description: text, ...provenanceInput,
  }, ['project', 'canonicalRef', 'description', ...provenanceInputKeys]],
  ['PublishProjectSummary', '接收独立项目本体获准发布的摘要并按来源与版本防重复', {
    sourceInstallation: id, sourceOntology: id, sourceObjectId: id, summaryVersion: key,
    name: text, occurredAt: timestamp, disclosureLevel, evidenceRef: text,
    id: key, project: ref('Project'), summaryKind: text, summaryText: longText,
    expiresAt: timestamp, supersedesId: id,
  }, ['id', 'project', 'summaryKind', 'summaryText', 'expiresAt', 'supersedesId']],
  ['MarkProjectSummaryStale', '将活动中的项目摘要标记为已过期或非最新', {
    summary: ref('ProjectSummary'), expectedRevision: revision,
  }, [], { summary: 'ProjectSummary' }],
  ['RevokeProjectSummary', '撤销已发布项目摘要（保留审计记录，终态不可复活）', {
    summary: ref('ProjectSummary'), expectedRevision: revision, revocationReason: text,
  }, [], { summary: 'ProjectSummary' }],
  ['RecordCommercialMilestone', '登记合同或 SOW 商业约定与款项节点', {
    project: ref('Project'), id: key, name: text, contractRef: text, triggerCondition: text,
    commitment: ref('Commitment'), amount: nonNegativeNumber, currency: text, dueAt: timestamp,
    requiresAcceptedCommitment: bool, ...provenanceInput,
  }, ['commitment', 'amount', 'currency', 'dueAt', 'requiresAcceptedCommitment', ...provenanceInputKeys], { project: 'Project' }],
  ['AdvanceCommercialMilestone', '推进商业款项节点状态（要求正式验收时拒绝未验收承诺）', {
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
    description: '结论绑定当前版本，且提供独立的验收来源',
    parameters: record({ commitment: ref('Commitment'), delivery: ref('DeliverableVersion'), decisionEvidence: evidence }),
    message: '验收需对应当前待验收版本，并使用独立于内部验证的结论来源',
  },
  AdvanceOpportunityStage: {
    apiName: 'CanAdvanceOpportunityStage',
    description: '仅未终结商机可推进到新阶段',
    parameters: record({ opportunity: ref('Opportunity'), stage: opportunityStage }),
    message: '商机已终结或目标阶段与当前阶段相同，不可推进',
  },
  ResolveDependency: {
    apiName: 'CanResolveDependency',
    description: '仅活动中的依赖可解除或豁免',
    parameters: record({ dependency: ref('Dependency') }),
    message: '该依赖当前不是活动状态，不可重复解除',
  },
  ResolveDecision: {
    apiName: 'CanResolveDecision',
    description: '校验决定状态跃迁（仅待决可定案，终结态不可再次替代）',
    parameters: record({ decision: ref('Decision'), status: choices('decided', 'superseded') }),
    message: '决定当前状态不允许该变更',
  },
  PublishProjectSummary: {
    apiName: 'CanPublishProjectSummary',
    description: '按来源安装、本体、对象标识与版本防重复发布摘要',
    parameters: record({ sourceInstallation: id, sourceOntology: id, sourceObjectId: id, summaryVersion: key }),
    message: '同一来源与版本的项目摘要已存在，不可重复发布',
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
    description: '核验款项节点未终结，且需正式验收的节点不得以内部验证冒充触发',
    parameters: record({
      milestone: ref('CommercialMilestone'),
      status: choices('trigger_met', 'invoiced', 'paid', 'disputed', 'waived'),
    }),
    message: '商业节点不可推进：节点已终结或关联承诺尚未取得正式验收结论',
  },
};

const nullableText = { type: ['string', 'null'] };
const nullableNumber = { type: ['number', 'null'] };

const pendingDecisionItem = record({
  id, name: text, question: text, decider: text, affectedScope: text,
  status: decisionStatus, dueAt: nullableText, projectId: nullableText, revision,
});
const pendingDecisionsResult = record({
  count: { type: 'integer', minimum: 0 },
  items: { type: 'array', items: pendingDecisionItem },
});

const blockerItem = record({
  id, name: text, kind: dependencyKind, reason: text, blockerOwner: nullableText,
});
const attentionCommitmentItem = record({
  id, name: text, projectId: nullableText, recipient: text, primaryOwner: text,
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

const activeOpportunityItem = record({
  id, name: text, stage: opportunityStage, primaryOwner: text,
  organizationId: nullableText, organizationName: nullableText,
  amountUsd: nullableNumber, currency: nullableText, pricingStatus: nullableText,
  winRate: nullableNumber, nextAction: nullableText, nextActionDue: nullableText,
  sourceSystem: nullableText, sourceId: nullableText,
});
const activeOpportunitiesResult = record({
  count: { type: 'integer', minimum: 0 },
  totalAmountUsd: nonNegativeNumber,
  items: { type: 'array', items: activeOpportunityItem },
});

const pendingAcceptanceItem = record({
  commitmentId: id, commitmentName: text, projectId: nullableText,
  recipient: text, primaryOwner: text,
  deliveryId: id, deliveryName: text, version: key, artifactRef: text,
  verificationSourceRef: nullableText, verificationOccurredAt: nullableText,
});
const pendingAcceptancesResult = record({
  count: { type: 'integer', minimum: 0 },
  items: { type: 'array', items: pendingAcceptanceItem },
});

const ownedProductItem = record({
  id, name: text, objective: text, businessOwner: text, primaryOwner: text,
  deliveryStage: nullableText, deploymentStage: nullableText,
  assetCount: { type: 'integer', minimum: 0 },
});
const assetItem = record({
  id, name: text, assetKind, version: key, owner: text, maintainer: text,
  reuseScope, status: assetStatus, canonicalRef: nullableText, projectId: nullableText,
});
const ownedProductsAndAssetsResult = record({
  ownedProducts: { type: 'array', items: ownedProductItem },
  assets: { type: 'array', items: assetItem },
});

const executiveOverviewResult = record({
  generatedAt: timestamp,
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
    description: '经营首页问题 1：查询待决定事项列表（可按项目过滤）',
    parameters: record({ projectId: id }, ['projectId']),
    returns: pendingDecisionsResult,
  },
  {
    apiName: 'ListAttentionCommitments',
    description: '经营首页问题 2：查询未兑现且受阻塞或临近到期的承诺及阻塞明细',
    parameters: record({
      projectId: id,
      withinDays: { type: 'integer', minimum: 1, maximum: 365 },
      referenceTime: timestamp,
    }, ['projectId', 'withinDays', 'referenceTime']),
    returns: attentionCommitmentsResult,
  },
  {
    apiName: 'ListActiveOpportunities',
    description: '经营首页问题 3：查询推进中的商机列表与预计金额汇总',
    parameters: record({ owner: text, stage: opportunityStage }, ['owner', 'stage']),
    returns: activeOpportunitiesResult,
  },
  {
    apiName: 'ListPendingAcceptances',
    description: '经营首页问题 4：查询已提交内部验证、等待正式验收的交付版本',
    parameters: record({ projectId: id }, ['projectId']),
    returns: pendingAcceptancesResult,
  },
  {
    apiName: 'ListOwnedProductsAndAssets',
    description: '经营首页问题 5：查询公司自有产品目标与公司资产台账清单',
    parameters: record({ assetKind, reuseScope }, ['assetKind', 'reuseScope']),
    returns: ownedProductsAndAssetsResult,
  },
  {
    apiName: 'GetExecutiveOverview',
    description: '一键聚合经营首页五问及联邦摘要、商业节点汇总指标',
    parameters: record({
      referenceTime: timestamp,
      withinDays: { type: 'integer', minimum: 1, maximum: 365 },
    }, ['referenceTime', 'withinDays']),
    returns: executiveOverviewResult,
  },
];

export const commitmentMachinery = {
  states: commitmentState.enum.map(name => ({ name, ...(name === 'fulfilled' && { terminal: true }) })),
  transitions: [
    { from: null, to: 'open', action: 'RecordCommitment' },
    { from: 'open', to: 'in_review', action: 'SubmitDeliverable' },
    { from: 'in_review', to: 'needs_changes', action: 'RecordAcceptance' },
    { from: 'needs_changes', to: 'in_review', action: 'SubmitDeliverable' },
    { from: 'in_review', to: 'fulfilled', action: 'RecordAcceptance' },
  ],
};

export const decisionMachinery = {
  states: decisionStatus.enum.map(name => ({ name, ...(name === 'superseded' && { terminal: true }) })),
  transitions: [
    { from: null, to: 'pending', action: 'RecordDecision' },
    { from: 'pending', to: 'decided', action: 'ResolveDecision' },
    { from: 'pending', to: 'superseded', action: 'ResolveDecision' },
    { from: 'decided', to: 'superseded', action: 'ResolveDecision' },
  ],
};

export const ontology = {
  id: 'MDNCompany',
  version: '0.2.0',
  objectTypes: objects,
  interfaceTypes: [],
  linkTypes: links,
  functionTypes: [
    ...operations.map(([apiName, description, fields, optional = []]) => ({
      apiName, description, parameters: record(fields, optional), returns: ref(), edits: true,
    })),
    ...Object.values(guards).map(({ apiName, description, parameters }) => ({
      apiName, description, parameters, returns: { type: 'boolean' },
    })),
    ...readQueries,
  ],
  actionTypes: operations.map(([apiName, description, fields, optional = [], objectParameters = {}]) => {
    const guard = guards[apiName];
    const submissionCriteria = guard ? [{
      function: guard.apiName,
      message: guard.message,
      arguments: Object.fromEntries(guard.parameters.required.map(parameter => [parameter, { parameter }])),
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
  dataSources: [],
};
