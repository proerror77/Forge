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
