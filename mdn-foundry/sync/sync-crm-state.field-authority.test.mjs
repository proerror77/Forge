import assert from 'node:assert/strict';
import test from 'node:test';
import { computeSyncPlan } from './sync-crm-state.mjs';

const AT = '2026-12-01T08:00:00.000Z';
const crmOrg = payload => ({
  id: 'org-acc_1',
  sourceId: 'acc_1',
  mergedSourceIds: [],
  digest: 'digest-1',
  payload: {
    id: 'org-acc_1', name: 'Acc One', orgRole: 'prospect', aliases: ['A'],
    sourceSystem: 'operation_forge_crm', sourceId: 'acc_1', sourceVersion: 'v2', occurredAt: AT,
    ...payload,
  },
});
const model = organizations => ({
  organizations, persons: [], opportunities: [], deliveryCandidates: [],
  excludedNonBusinessContacts: [], activitySummary: {}, sourceVersion: 'v2', statePath: 'state.ttl', stateSha: 'sha',
});
const live = properties => ({
  ref: { type: 'Organization', id: 'org-acc_1' },
  properties: {
    id: 'org-acc_1', name: 'Acc One', orgRole: 'prospect', aliases: ['A'], sourceId: 'acc_1',
    sourceSystem: 'operation_forge_crm', sourceVersion: 'v2', occurredAt: AT, confirmationState: 'confirmed',
    ...properties,
  },
});
const orgRows = plan => plan.indexBatches.CrmOrganizationSource;

test('CRM 组织行只带 CRM 别名', () => {
  const plan = computeSyncPlan(model([crmOrg()]), { organizations: [live({ aliases: ['A', 'MDN别名'] })] });
  const [row] = orgRows(plan);
  assert.equal(row.op, 'update');
  assert.deepEqual(row.row.aliases, ['A']);
  assert.ok(row.changedFields.includes('aliases'));
});

test('别名只是顺序不同不算变化', () => {
  const plan = computeSyncPlan(model([crmOrg({ aliases: ['A', 'B'] })]), { organizations: [live({ aliases: ['B', 'A'] })] });
  assert.equal(orgRows(plan).length, 0);
});

test('CRM 组织行不保留 MDN 升级的 orgRole', () => {
  const plan = computeSyncPlan(model([crmOrg({ orgRole: 'prospect' })]), { organizations: [live({ orgRole: 'client' })] });
  const [row] = orgRows(plan);
  assert.equal(row.row.orgRole, 'prospect');
  assert.ok(row.changedFields.includes('orgRole'));
});

const crmOpp = payload => ({
  id: 'opp-o1',
  sourceId: 'o1',
  rawStage: 'SS_Qualified',
  stage: payload?.stage ?? 'qualified',
  organizationId: null,
  primaryContactId: null,
  digest: 'digest-opp-1',
  payload: {
    id: 'opp-o1', name: 'Deal', stage: 'qualified', opportunityType: 'consulting', amount: 200, currency: 'CNY',
    nextAction: 'CRM 下一步', nextActionDue: '2026-12-30', sourceSystem: 'operation_forge_crm', sourceId: 'o1',
    sourceVersion: 'v2', occurredAt: AT, confirmationState: 'provisional',
    ...payload,
  },
});
const liveOpp = (properties, id = 'opp-o1') => ({
  ref: { type: 'Opportunity', id },
  revision: 4,
  properties: {
    id, name: 'Deal', stage: 'lead', opportunityType: 'consulting', amount: 100, currency: 'CNY',
    nextAction: 'MDN 下一步', nextActionDue: '2026-12-20', sourceSystem: 'operation_forge_crm', sourceId: 'o1',
    confirmationState: 'confirmed', ...properties,
  },
});
const oppModel = opportunities => ({ ...model([]), opportunities });

test('已有商机不再同步阶段和下一步', () => {
  const plan = computeSyncPlan(oppModel([crmOpp()]), { organizations: [], opportunities: [liveOpp()] });
  assert.ok(!plan.opportunityOperations.some(op => op.op === 'advance_stage'));
  assert.deepEqual(plan.illegalTransitions, []);
  const update = plan.opportunityOperations.find(op => op.action === 'UpdateOpportunityDetails');
  assert.ok(update, '金额变化应生成 UpdateOpportunityDetails');
  assert.equal(update.input.amount, 200);
  for (const field of ['stage', 'nextAction', 'nextActionDue']) {
    assert.ok(!Object.hasOwn(update.input, field), `更新不应包含 ${field}`);
    assert.ok(!update.changedFields.includes(field), `changedFields 不应包含 ${field}`);
  }
});

test('CRM 只改了阶段或下一步时不生成操作', () => {
  const plan = computeSyncPlan(oppModel([crmOpp({ amount: 100 })]), { organizations: [], opportunities: [liveOpp()] });
  assert.deepEqual(plan.opportunityOperations, []);
  assert.deepEqual(plan.illegalTransitions, []);
});

test('MDN 登记的商机不被同步覆盖', () => {
  const plan = computeSyncPlan(oppModel([crmOpp()]), {
    organizations: [],
    opportunities: [liveOpp({ sourceSystem: 'manual' }, 'opp-manual-1')],
  });
  assert.deepEqual(plan.opportunityOperations, []);
  const skip = plan.skipped.find(item => item.objectType === 'Opportunity');
  assert.equal(skip?.reason, 'mdn_owned_opportunity');
  assert.equal(skip?.id, 'opp-manual-1');
});

test('新建商机仍带起始值', () => {
  const plan = computeSyncPlan(oppModel([crmOpp()]), { organizations: [], opportunities: [] });
  const [create] = plan.opportunityOperations;
  assert.equal(create.action, 'RecordOpportunity');
  assert.equal(create.input.stage, 'qualified');
  assert.equal(create.input.nextAction, 'CRM 下一步');
  assert.equal(create.input.nextActionDue, '2026-12-30');
});
