import assert from 'node:assert/strict';
import test from 'node:test';
import { ontology } from '../ontology.mjs';
import { CRM_OPPORTUNITY_SYNC, FIELD_AUTHORITY, FieldAuthorityError, register } from '../implementation.mjs';
import { makeFakeContext } from './fake-graph.mjs';

const { handlers } = register();
const ref = (type, id) => ({ type, id });
const AT = '2026-12-01T08:00:00.000Z';
const OPERATOR = { owner: 'sonic', clientId: 'mdn-operator' };
const CRM_SYNC = { owner: 'sonic', clientId: 'crm-sync-ingest' };

const run = async (name, input, { objects = [], links = [], principal = OPERATOR, scenarioEvaluation = false } = {}) => {
  const fake = makeFakeContext({ objects, links, principal, scenarioEvaluation });
  const result = await handlers.get(name)(input, fake.context);
  return { ...fake, result };
};
const rejectsWith = (promise, check = {}) =>
  assert.rejects(promise, error => {
    assert.ok(error instanceof FieldAuthorityError, `应抛出 FieldAuthorityError，实际是 ${error?.name}: ${error?.message}`);
    assert.equal(error.name, 'FieldAuthorityError');
    if (check.message) assert.match(error.message, check.message);
    for (const key of ['type', 'field', 'writer']) {
      if (check[key] !== undefined) assert.equal(error[key], check[key], key);
    }
    return true;
  });

const crmOrg = (id = 'org-acc_1', extra = {}) => ({
  type: 'Organization',
  id,
  properties: {
    id, name: 'A', orgRole: 'client', aliases: ['A1', 'A2'], industry: '金融',
    sourceSystem: 'operation_forge_crm', sourceId: id.replace(/^org-(acc|par)_/, ''), occurredAt: AT,
    recordedAt: AT, updatedAt: AT, confirmationState: 'confirmed', ...extra,
  },
});
const mdnOrg = (id = 'org-acme', extra = {}) => ({
  type: 'Organization',
  id,
  properties: { id, name: 'Acme', orgRole: 'prospect', confirmationState: 'confirmed', recordedAt: AT, updatedAt: AT, ...extra },
});
const crmPerson = (id = 'person-con_1') => ({
  type: 'Person',
  id,
  properties: { id, name: '张三', roleTitle: '总监', sourceSystem: 'operation_forge_crm', sourceId: '1', occurredAt: AT, recordedAt: AT, updatedAt: AT },
});
const ownerPerson = { type: 'Person', id: 'person-sonic', properties: { id: 'person-sonic', name: 'Sonic' } };
const asset = (id, extra = {}) => ({
  type: 'Asset',
  id,
  properties: { id, name: '方案', assetKind: 'proposal', version: '1', reuseScope: 'internal', status: 'active', recordedAt: AT, updatedAt: AT, ...extra },
});
const scheduleEvent = (id, extra = {}) => ({
  type: 'ScheduleEvent',
  id,
  properties: {
    id, name: '周会', eventKind: 'internal_meeting', status: 'confirmed',
    startAt: '2026-12-20T02:00:00.000Z', endAt: '2026-12-20T03:00:00.000Z',
    sourceChannel: 'feishu_calendar', externalCalendarProvider: 'feishu_primary', externalCalendarEventId: 'cal-evt-1',
    calendarSyncState: 'synced', dataScope: 'company_internal', dedupeKey: `k-${id}`, confirmationState: 'confirmed',
    ...extra,
  },
});
const crmOpportunity = (id = 'opp-1', extra = {}) => ({
  type: 'Opportunity',
  id,
  properties: {
    id, name: 'Deal', stage: 'qualified', amount: 100, currency: 'CNY', nextAction: '发方案',
    sourceSystem: 'operation_forge_crm', sourceId: '1', occurredAt: AT, recordedAt: AT, updatedAt: AT,
    confirmationState: 'provisional', ...extra,
  },
});
const mergeDecision = { type: 'Decision', id: 'dec-merge', properties: { id: 'dec-merge', name: '合并', status: 'decided' } };

test('CRM 组织的 CRM 字段被拒绝', async () => {
  await rejectsWith(
    run('UpdateOrganizationProfile', { organization: ref('Organization', 'org-acc_1'), expectedRevision: 1, name: 'B' }, { objects: [crmOrg()] }),
    { message: /Organization\.name 由CRM负责/, type: 'Organization', field: 'name', writer: 'CrmOrganizationSource' },
  );
});

test('原样带回的字段放行，legalName 可改', async () => {
  const { objects } = await run('UpdateOrganizationProfile', {
    organization: ref('Organization', 'org-acc_1'),
    expectedRevision: 1,
    name: 'A',
    orgRole: 'client',
    legalName: 'A 有限公司',
  }, { objects: [crmOrg()] });
  assert.equal(objects.get('Organization/org-acc_1').properties.legalName, 'A 有限公司');
});

test('MDN 组织的任何字段可改', async () => {
  const { objects } = await run('UpdateOrganizationProfile', {
    organization: ref('Organization', 'org-acme'),
    expectedRevision: 1,
    name: 'Acme Inc',
    orgRole: 'client',
    aliases: ['ACM'],
  }, { objects: [mdnOrg()] });
  const props = objects.get('Organization/org-acme').properties;
  assert.equal(props.name, 'Acme Inc');
  assert.equal(props.orgRole, 'client');
});

test('来源资产拒绝修改，判定依据受保护', async () => {
  await rejectsWith(
    run('UpdateAsset', { asset: ref('Asset', 'asset-sales-1'), expectedRevision: 1, name: '新方案' }, {
      objects: [asset('asset-sales-1', { sourceSystem: 'forge_sales_repo', sourceId: 'sales/a.md' })],
    }),
    { type: 'Asset', field: 'name', writer: 'SalesAssetSource' },
  );
  await rejectsWith(
    run('UpdateAsset', { asset: ref('Asset', 'asset-mdn-1'), expectedRevision: 1, sourceSystem: 'forge_sales_repo' }, {
      objects: [asset('asset-mdn-1')],
    }),
    { type: 'Asset', field: 'sourceSystem' },
  );
});

test('行程时间不能直接改', async () => {
  await rejectsWith(
    run('UpdateScheduleEventStatus', {
      scheduleEvent: ref('ScheduleEvent', 'sched-1'),
      expectedRevision: 1,
      status: 'confirmed',
      startAt: '2026-12-21T10:00:00+08:00',
      endAt: '2026-12-21T11:00:00+08:00',
    }, { objects: [scheduleEvent('sched-1')] }),
    { message: /RequestScheduleEventReschedule/, type: 'ScheduleEvent', field: 'startAt' },
  );
  const { objects } = await run('UpdateScheduleEventStatus', {
    scheduleEvent: ref('ScheduleEvent', 'sched-1'),
    expectedRevision: 1,
    status: 'cancelled',
  }, { objects: [scheduleEvent('sched-1')] });
  assert.equal(objects.get('ScheduleEvent/sched-1').properties.status, 'cancelled');
});

test('商机的 CRM 字段只归同步', async () => {
  const update = (principal, fields) =>
    run('UpdateOpportunityDetails', { opportunity: ref('Opportunity', 'opp-1'), expectedRevision: 1, ...fields }, {
      objects: [crmOpportunity()],
      principal,
    });
  const synced = await update(CRM_SYNC, { amount: 200 });
  assert.equal(synced.objects.get('Opportunity/opp-1').properties.amount, 200);
  await rejectsWith(update(OPERATOR, { amount: 200 }), { type: 'Opportunity', field: 'amount', writer: CRM_OPPORTUNITY_SYNC });
  await rejectsWith(update(CRM_SYNC, { nextAction: '改了' }), {
    message: /Opportunity\.nextAction 由 MDN 负责，CRM 同步不能修改/,
    type: 'Opportunity',
    field: 'nextAction',
  });
  const operator = await update(OPERATOR, { nextAction: '改了' });
  assert.equal(operator.objects.get('Opportunity/opp-1').properties.nextAction, '改了');
});

test('只有同步身份能创建 CRM 商机', async () => {
  const input = {
    id: 'opp-new', name: 'New', stage: 'lead', ownerPerson: ref('Person', 'person-sonic'),
    sourceSystem: 'operation_forge_crm', sourceId: 'new',
  };
  await rejectsWith(run('RecordOpportunity', input, { objects: [ownerPerson] }), {
    message: /Opportunity opp-new 属于CRM，MDN 内部不能创建。/,
  });
  const { objects } = await run('RecordOpportunity', input, { objects: [ownerPerson], principal: CRM_SYNC });
  assert.equal(objects.get('Opportunity/opp-new').properties.stage, 'lead');
  const manual = await run('RecordOpportunity', { ...input, id: 'opp-manual', sourceSystem: 'manual' }, { objects: [ownerPerson] });
  assert.ok(manual.objects.get('Opportunity/opp-manual'));
});

test('所有操作都经过守卫', () => {
  const sourceReaders = new Set(ontology.dataSources.map(source => source.function));
  const unguarded = [...handlers]
    .filter(([name, handler]) => !sourceReaders.has(name) && handler.fieldAuthority !== true)
    .map(([name]) => name);
  assert.deepEqual(unguarded, []);
});

const DERIVED_EDIT_EXEMPTIONS = {
  SubmitCrmSalesSignal: '新建 Evidence，同名参数描述的是新对象',
  UpdateCommitmentMetadata: '编辑 Commitment，可选 recipientOrg / ownerPerson 仅用于替换关系链接，不编辑来源组织或联系人属性',
  UpdateOpportunityDetails: '编辑 Opportunity（已有独立商机字段权威单测覆盖），可选 organization / primaryContact / ownerPerson 仅用于替换关系链接',
  UpdateProjectDimensions: '编辑 Project，可选组织与人员引用仅用于替换关系链接，不编辑来源组织或联系人属性',
};
const DERIVED_EDIT_CASES = {
  MergeOrganizations: () => ({
    objects: [crmOrg('org-acc_1'), crmOrg('org-acc_2', { name: 'B' }), mergeDecision],
    input: {
      sourceOrganization: ref('Organization', 'org-acc_2'),
      sourceExpectedRevision: 1,
      targetOrganization: ref('Organization', 'org-acc_1'),
      targetExpectedRevision: 1,
      decision: ref('Decision', 'dec-merge'),
      notes: '改备注',
    },
  }),
  UpdateAsset: () => ({
    objects: [asset('asset-sales-1', { sourceSystem: 'forge_sales_repo' })],
    input: { asset: ref('Asset', 'asset-sales-1'), expectedRevision: 1, description: '改说明' },
  }),
  UpdateOrganizationProfile: () => ({
    objects: [crmOrg()],
    input: { organization: ref('Organization', 'org-acc_1'), expectedRevision: 1, industry: '保险' },
  }),
  UpdatePersonProfile: () => ({
    objects: [crmPerson()],
    input: { person: ref('Person', 'person-con_1'), expectedRevision: 1, roleTitle: 'CTO' },
  }),
  UpdateScheduleEventStatus: () => ({
    objects: [scheduleEvent('sched-1')],
    input: { scheduleEvent: ref('ScheduleEvent', 'sched-1'), expectedRevision: 1, status: 'confirmed', location: '新地点' },
  }),
};

function deriveSourceFieldEditActions() {
  const sourceFields = type =>
    Object.entries(FIELD_AUTHORITY[type].fields)
      .filter(([, owner]) =>
        (owner.kind === 'source' && owner.writer !== CRM_OPPORTUNITY_SYNC) ||
        (owner.kind === 'sources' && !owner.writers.includes(CRM_OPPORTUNITY_SYNC)))
      .map(([field]) => field);
  return ontology.actionTypes
    .filter(action => {
      const params = Object.keys(action.parameters?.properties ?? {});
      if (!params.some(name => name === 'expectedRevision' || name.endsWith('ExpectedRevision'))) return false;
      const types = new Set(Object.values(action.objectParameters ?? {}).filter(type => Object.hasOwn(FIELD_AUTHORITY, type)));
      return [...types].some(type => sourceFields(type).some(field => params.includes(field)));
    })
    .map(action => action.apiName)
    .sort();
}

test('从本体推导的编辑操作都会拒绝来源字段', async () => {
  const derived = deriveSourceFieldEditActions().filter(name => !Object.hasOwn(DERIVED_EDIT_EXEMPTIONS, name));
  assert.deepEqual(derived, ['MergeOrganizations', 'UpdateAsset', 'UpdateOrganizationProfile', 'UpdatePersonProfile', 'UpdateScheduleEventStatus']);
  for (const name of derived) {
    const { objects, input } = DERIVED_EDIT_CASES[name]();
    await rejectsWith(run(name, input, { objects }), {});
  }
});

test('审查重点 1：ApplyCrmSalesSignal 以 CRM 同步身份写 nextAction 放行', async () => {
  const evidence = {
    type: 'Evidence',
    id: 'ev-sales-1',
    properties: {
      id: 'ev-sales-1', name: '商务信号', kind: 'sales_signal', leadProcessing: 'pending',
      salesFollowUp: '周五回电', salesTargetRevision: 1, salesProjectKey: 'p1', occurredAt: AT, recordedAt: AT,
    },
  };
  const { objects } = await run('ApplyCrmSalesSignal', { evidence: ref('Evidence', 'ev-sales-1') }, {
    objects: [evidence, crmOrg(), ownerPerson, crmOpportunity()],
    links: [
      { type: 'EvidenceOrganization', from: ref('Evidence', 'ev-sales-1'), to: ref('Organization', 'org-acc_1') },
      { type: 'EvidenceSalesOwner', from: ref('Evidence', 'ev-sales-1'), to: ref('Person', 'person-sonic') },
      { type: 'EvidenceOpportunity', from: ref('Evidence', 'ev-sales-1'), to: ref('Opportunity', 'opp-1') },
    ],
    principal: CRM_SYNC,
  });
  assert.equal(objects.get('Opportunity/opp-1').properties.nextAction, '周五回电');
  assert.equal(objects.get('Evidence/ev-sales-1').properties.leadProcessing, 'applied');
});

test('审查重点 2：同一时刻的另一种写法视为未改', async () => {
  const { objects } = await run('UpdateScheduleEventStatus', {
    scheduleEvent: ref('ScheduleEvent', 'sched-1'),
    expectedRevision: 1,
    status: 'cancelled',
    startAt: '2026-12-20T10:00:00+08:00',
    endAt: '2026-12-20T11:00:00+08:00',
  }, { objects: [scheduleEvent('sched-1')] });
  assert.equal(objects.get('ScheduleEvent/sched-1').properties.status, 'cancelled');
});

test('审查重点 3：aliases 只是顺序不同视为未改', async () => {
  const { objects } = await run('UpdateOrganizationProfile', {
    organization: ref('Organization', 'org-acc_1'),
    expectedRevision: 1,
    aliases: ['A1', 'A2'],
    legalName: 'A 有限公司',
  }, { objects: [crmOrg('org-acc_1', { aliases: ['A2', 'A1'] })] });
  assert.equal(objects.get('Organization/org-acc_1').properties.legalName, 'A 有限公司');
});

test('审查重点 4：对有值的来源字段写 null 被拒绝，undefined 忽略', async () => {
  await rejectsWith(
    run('UpdateOrganizationProfile', { organization: ref('Organization', 'org-acc_1'), expectedRevision: 1, name: null }, { objects: [crmOrg()] }),
    { type: 'Organization', field: 'name' },
  );
  const { objects } = await run('UpdateOrganizationProfile', {
    organization: ref('Organization', 'org-acc_1'),
    expectedRevision: 1,
    name: undefined,
    legalName: 'A 有限公司',
  }, { objects: [crmOrg()] });
  assert.equal(objects.get('Organization/org-acc_1').properties.name, 'A');
});

test('审查重点 5：Scenario 评估中守卫同样生效，评估时钟照常', async () => {
  await rejectsWith(
    run('UpdateOrganizationProfile', { organization: ref('Organization', 'org-acc_1'), expectedRevision: 1, name: 'B' }, {
      objects: [crmOrg()],
      scenarioEvaluation: true,
    }),
    { type: 'Organization', field: 'name' },
  );
  const { objects } = await run('UpdateOrganizationProfile', {
    organization: ref('Organization', 'org-acc_1'),
    expectedRevision: 1,
    legalName: 'A 有限公司',
  }, { objects: [crmOrg()], scenarioEvaluation: true });
  assert.equal(objects.get('Organization/org-acc_1').properties.updatedAt, '2026-01-01T00:00:00.000Z');
});
