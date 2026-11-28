const text = { type: 'string', minLength: 1, maxLength: 2000 };
const id = { type: 'string', minLength: 1, maxLength: 200 };
const key = { ...id, maxLength: 80, pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$' };
const timestamp = { type: 'string', format: 'date-time' };
const revision = { type: 'integer', minimum: 1 };
const choices = (...values) => ({ type: 'string', enum: values });
const projectKind = choices('client_delivery', 'owned_product', 'internal_initiative');
const commitmentState = choices('open', 'in_review', 'needs_changes', 'fulfilled');
const outcome = choices('accepted', 'needs_changes');
const record = properties => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
});
const ref = type => record({ type: type ? choices(type) : id, id });

const object = (apiName, displayName, description, fields, optional = []) => ({
  apiName, displayName, description, primaryKey: 'id', titleProperty: 'name', interfaces: {},
  properties: Object.fromEntries(Object.entries({
    id: ['稳定标识', id],
    name: ['显示名称', text],
    ...fields,
  }).map(([name, [description, schema]]) => [name, { description, schema, required: !optional.includes(name) }])),
});

const objects = [
  object('Project', '项目', '有明确目标、业务所有者和主负责人的工作范围', {
    kind: ['项目类别', projectKind],
    objective: ['目标', text],
    businessOwner: ['业务所有者', text],
    primaryOwner: ['主负责人', text],
  }),
  object('Commitment', '承诺', '对明确对象作出、有责任人和交付条件的承诺', {
    recipient: ['承诺对象', text],
    primaryOwner: ['主负责人', text],
    dueCondition: ['日期或触发条件', text],
    state: ['承诺状态', commitmentState],
    currentDeliveryId: ['当前提交的交付版本', id],
  }, ['currentDeliveryId']),
  object('AcceptanceCriterion', '验收标准', '来自已确认范围、可用于判断交付版本的条件', {
    requirement: ['应验证的条件', text],
  }),
  object('DeliverableVersion', '交付版本', '带制品和版本标识的一次提交', {
    artifactRef: ['制品引用', text],
    version: ['制品版本', key],
    submittedAgainstRevision: ['提交时核对的承诺修订', revision],
  }),
  object('Evidence', '证据', '与已知业务事实关联的可追溯来源引用', {
    kind: ['证据类别', choices('confirmed_scope', 'internal_verification', 'acceptance_decision')],
    sourceRef: ['来源定位', text],
    sourceVersion: ['来源修订或内容摘要', text],
    occurredAt: ['事实发生时间', timestamp],
    recordedAt: ['记录时间', timestamp],
  }),
  object('AcceptanceReview', '验收结论', '授权人员依据约定标准对指定交付版本作出的结论', {
    result: ['验收结论', outcome],
    reviewer: ['作出结论的人或约定主体', text],
    authorityBasis: ['结论确认权的依据', text],
    recordedBy: ['登记结论的身份', id],
  }),
];

const link = (apiName, description, childType, childName, parentType, parentName, reverse = 'many') => ({
  apiName, description,
  from: { type: childType, name: childName, cardinality: 'one' },
  to: { type: parentType, name: parentName, cardinality: reverse },
});

const links = [
  link('CommitmentProject', '承诺归属项目', 'Commitment', 'project', 'Project', 'commitments'),
  link('CriterionCommitment', '试点承诺对应一个已确认标准', 'AcceptanceCriterion', 'commitment', 'Commitment', 'criterion', 'one'),
  link('CommitmentScopeEvidence', '承诺的范围来源', 'Commitment', 'scopeEvidence', 'Evidence', 'confirmedCommitment', 'one'),
  link('DeliveryCommitment', '提交的版本对应承诺', 'DeliverableVersion', 'commitment', 'Commitment', 'deliveryVersions'),
  link('DeliveryVerification', '该版本的内部验证', 'DeliverableVersion', 'verification', 'Evidence', 'verifiedDelivery', 'one'),
  link('ReviewDelivery', '结论只适用于对应提交版本', 'AcceptanceReview', 'delivery', 'DeliverableVersion', 'review', 'one'),
  link('ReviewCriterion', '作出结论采用的标准', 'AcceptanceReview', 'criterion', 'AcceptanceCriterion', 'reviews'),
  link('ReviewEvidence', '确认结论的来源', 'AcceptanceReview', 'decisionEvidence', 'Evidence', 'recordedReview', 'one'),
];

const evidence = record({ sourceRef: text, sourceVersion: text, occurredAt: timestamp });
const operations = [
  ['RegisterProject', '登记明确的项目目标与归属', {
    id: key, name: text, kind: projectKind, objective: text, businessOwner: text, primaryOwner: text,
  }],
  ['RecordCommitment', '登记已确认的承诺、单项验收标准和范围来源', {
    project: ref('Project'), id: key, name: text, recipient: text, primaryOwner: text,
    dueCondition: text, criterion: text, scopeEvidence: evidence,
  }, { project: 'Project' }],
  ['SubmitDeliverable', '登记指定版本、内部验证证据并进入待验收', {
    commitment: ref('Commitment'), expectedRevision: revision, version: key, name: text,
    artifactRef: text, verification: evidence,
  }, { commitment: 'Commitment' }],
  ['RecordAcceptance', '登记已有的验收结论并更新承诺状态', {
    commitment: ref('Commitment'), expectedRevision: revision, delivery: ref('DeliverableVersion'),
    result: outcome, reviewer: text, authorityBasis: text, decisionEvidence: evidence,
  }, { commitment: 'Commitment', delivery: 'DeliverableVersion' }],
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
};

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

export const ontology = {
  id: 'MDNCompany',
  version: '0.1.0',
  objectTypes: objects,
  interfaceTypes: [],
  linkTypes: links,
  functionTypes: [
    ...operations.map(([apiName, description, fields]) => ({
      apiName, description, parameters: record(fields), returns: ref(), edits: true,
    })),
    ...Object.values(guards).map(({ apiName, description, parameters }) => ({
      apiName, description, parameters, returns: { type: 'boolean' },
    })),
  ],
  actionTypes: operations.map(([apiName, description, fields, objectParameters = {}]) => {
    const guard = guards[apiName];
    const submissionCriteria = guard ? [{
      function: guard.apiName, message: guard.message,
      arguments: Object.fromEntries(guard.parameters.required.map(parameter => [parameter, { parameter }])),
    }] : [];
    return { apiName, description, parameters: record(fields), objectParameters, submissionCriteria, function: apiName };
  }),
  dataSources: [],
};
