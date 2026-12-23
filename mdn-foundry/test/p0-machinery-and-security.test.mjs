import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALL_SECURITY_GROUPS,
  ALL_SECURITY_MARKINGS,
  DEFAULT_OBJECT_POLICIES,
  DEFAULT_SENSITIVE_PROPERTIES,
  configureNativeFoundrySecurity,
  propertySecurityGrants,
} from '../deploy/resident-host.mjs';
import { register } from '../implementation.mjs';
import {
  businessLinkTypeNames,
  businessObjectTypeNames,
  compileMdnCompanyOntology,
  decisionMachinery,
  dependencyMachinery,
  externalDispatchMachinery,
  ontology,
  opportunityMachinery,
  outreachThreadMachinery,
  projectDeliveryStageMachinery,
  salesCollateralMachinery,
  scenarioMergeAction,
  scheduleEventMachinery,
  workItemMachinery,
} from '../ontology.mjs';
import { resolveDefaultFoundryEngineDir } from '../workshop/solution-package.mjs';

function mockGraphFixture() {
  const handlers = register().handlers;
  const rows = new Map();
  const links = [];
  const key = ref => `${ref.type}/${ref.id}`;
  const add = (type, id, properties = {}) => {
    const ref = { type, id };
    rows.set(key(ref), { ref, revision: 1, properties: { id, ...properties } });
    return ref;
  };
  const graph = {
    async queryAll({ type, where = {} }) {
      return [...rows.values()].filter(r => r.ref.type === type &&
        Object.entries(where).every(([k, v]) => r.properties[k] === v));
    },
    async read(ref) {
      const row = rows.get(key(ref));
      assert.ok(row, `Missing ${key(ref)}`);
      return row;
    },
    async create(ref, properties) { add(ref.type, ref.id, properties); },
    async edit(ref, revision, properties) {
      const row = await graph.read(ref);
      assert.equal(row.revision, revision);
      Object.assign(row.properties, properties);
      row.revision += 1;
    },
    async link(edge) {
      if (!links.some(l => l.type === edge.type && key(l.from) === key(edge.from) && key(l.to) === key(edge.to))) {
        links.push(edge);
      }
    },
    async unlink(edge) {
      const i = links.findIndex(l => l.type === edge.type && key(l.from) === key(edge.from) && key(l.to) === key(edge.to));
      if (i >= 0) links.splice(i, 1);
    },
    async readLinks(ref, name) {
      const link = ontology.linkTypes.find(l =>
        [l.from, l.to].some(side => side.type === ref.type && side.name === name));
      assert.ok(link, `${ref.type}.${name}`);
      const [a, b] = link.from.type === ref.type && link.from.name === name ? ['from', 'to'] : ['to', 'from'];
      return links.filter(l => l.type === link.apiName && key(l[a]) === key(ref))
        .map(l => ({ target: rows.get(key(l[b])), properties: l.properties }));
    },
    async follow(ref, name) { return (await graph.readLinks(ref, name)).map(l => l.target); },
  };
  const run = (name, input) => handlers.get(name)(input, {
    objects: graph,
    edit: async (_subject, fn) => fn(graph),
    deferEffect: () => {},
  });
  return { add, run, graph, links };
}

test('MergeScenarioProposal dynamically covers 100% of business ObjectTypes and LinkTypes', async () => {
  const { bundle } = await compileMdnCompanyOntology(resolveDefaultFoundryEngineDir());
  const merge = bundle.document.actionTypes.find(a => a.apiName === 'MergeScenarioProposal');
  assert.ok(merge);
  assert.deepEqual(merge.rules[0].objectTypes, businessObjectTypeNames);
  assert.deepEqual(merge.rules[0].linkTypes, businessLinkTypeNames);
  assert.deepEqual(scenarioMergeAction.rules[0].objectTypes, businessObjectTypeNames);
  assert.deepEqual(scenarioMergeAction.rules[0].linkTypes, businessLinkTypeNames);
});

test('OrganizationMergedInto link inverse name is renamed to mergedOrganizations without colliding with Organization.mergedAliases', () => {
  const org = ontology.objectTypes.find(o => o.apiName === 'Organization');
  assert.ok(org.properties.mergedAliases, 'Organization.mergedAliases property must remain for Field Authority');
  const mergedLink = ontology.linkTypes.find(l => l.apiName === 'OrganizationMergedInto');
  assert.equal(mergedLink.to.name, 'mergedOrganizations');
  assert.equal(Object.hasOwn(org.properties, mergedLink.to.name), false);
});

test('MDNCompany v0.8.8 Machinery declares all 14 previously missing mutator transitions', () => {
  for (const action of [
    'ProposeOutreachFollowUp',
    'ProposeTailoredSalesCollateral',
    'ProposePostMeetingFollowThrough',
    'ProposeExternalDistribution',
    'RequestScheduleEventReschedule',
  ]) {
    assert(
      externalDispatchMachinery.transitions.some(t => t.from === null && t.to === 'pending_approval' && t.action === action),
      `ExternalDispatchStatusLog missing ${action}`,
    );
  }
  assert(externalDispatchMachinery.transitions.some(t => t.from === null && t.to === 'queued' && t.action === 'RequestScheduleEventReschedule'));
  for (const action of ['TriageBlockedCommitment', 'TriageCommunicationIntake', 'ProposeGrowthHypothesis']) {
    assert(decisionMachinery.transitions.some(t => t.from === null && t.to === 'pending' && t.action === action));
  }
  assert(workItemMachinery.transitions.some(t => t.from === null && t.to === 'in_progress' && t.action === 'TriageBlockedCommitment'));
  assert(workItemMachinery.transitions.some(t => t.from === null && t.to === 'todo' && t.action === 'RunOpportunityQualificationPlaybook'));
  assert(workItemMachinery.transitions.some(t => t.from === 'todo' && t.to === 'done' && t.action === 'ReconcileFeishuTaskCompletionSignal'));
  assert(dependencyMachinery.transitions.some(t => t.from === 'resolved' && t.to === 'active' && t.action === 'HandleSeoIndexRegression'));
  assert(dependencyMachinery.transitions.some(t => t.from === 'resolved' && t.to === 'active' && t.action === 'HandleSeoPipelineAuthStale'));
  assert(scheduleEventMachinery.transitions.some(t => t.from === 'confirmed' && t.to === 'synced' && t.action === 'RecordScheduleObservation'));
  assert(opportunityMachinery.transitions.some(t => t.from === null && t.to === 'lead' && t.action === 'ApplyCrmSalesSignal'));
  assert(salesCollateralMachinery.transitions.some(t => t.from === null && t.to === 'requested' && t.action === 'ProposePostMeetingFollowThrough'));
  assert(salesCollateralMachinery.transitions.some(t => t.from === 'requested' && t.to === 'delivered' && t.action === 'MarkSalesCollateralDelivered'));
  assert(outreachThreadMachinery.transitions.some(t => t.from === null && t.to === 'follow_up_due' && t.action === 'ScanCrmHygieneAndReferrals'));
  assert(outreachThreadMachinery.transitions.some(t => t.from === 'follow_up_due' && t.to === 'follow_up_proposed' && t.action === 'MergeOutreachFollowUpProposal'));
  assert(projectDeliveryStageMachinery.transitions.some(t => t.from === null && t.to === 'delivered' && t.action === 'RegisterProject'));
});

test('MDNCompany security tables cover 100% of CONFIDENTIAL properties and dataScope objectTypes atomically', async () => {
  const schemaSensitive = [];
  for (const obj of ontology.objectTypes) {
    for (const [propName, def] of Object.entries(obj.properties ?? {})) {
      const cls = def?.classification;
      if (cls && (cls.sensitivity === 'CONFIDENTIAL' || (cls.compartments?.length ?? 0) > 0)) {
        schemaSensitive.push(`${obj.apiName}.${propName}`);
      }
    }
  }
  const configuredSensitive = DEFAULT_SENSITIVE_PROPERTIES.map(p => `${p.type}.${p.property}`);
  assert.deepEqual(configuredSensitive.sort(), schemaSensitive.sort());
  assert.equal(propertySecurityGrants('MDNCompany').length, schemaSensitive.length);

  const schemaDataScope = ontology.objectTypes
    .filter(obj => Boolean(obj.properties?.dataScope))
    .map(obj => obj.apiName);
  const configuredPolicyTypes = DEFAULT_OBJECT_POLICIES.map(p => p.type);
  assert.deepEqual(configuredPolicyTypes.sort(), ['ProjectSummary', ...schemaDataScope].sort());

  const calls = [];
  const tx = { tag: 'tx' };
  const db = {
    schema: 'eigos_v030',
    async transaction(fn) { return fn(tx); },
    async query(sql, params, client) {
      assert.equal(client, tx);
      calls.push({ sql: sql.trim(), params });
      return { rows: [] };
    },
  };
  await configureNativeFoundrySecurity(db, 'MDNCompany', {
    grantSubjects: ['sonic', 'sonic-reviewer'],
    memberships: [
      { subject: 'sonic', groups: [...ALL_SECURITY_GROUPS], markings: [...ALL_SECURITY_MARKINGS] },
    ],
  });
  const lastGrantOrMember = calls.findLastIndex(
    c => c.sql.includes('resource_grants') || c.sql.includes('security_memberships'),
  );
  const firstPolicy = calls.findIndex(
    c => c.sql.includes('property_security') || c.sql.includes('object_policies'),
  );
  assert(lastGrantOrMember < firstPolicy, 'grants and memberships must precede property_security and object_policies');
});

test('MDNCompany terminal-state guards reject resurrection of closed OutreachThread, delivered Project, archived Asset, done WorkItem, and churned Organization', async () => {
  const { add, run, graph } = mockGraphFixture();
  const owner = add('Person', 'p-owner', { name: 'Owner' });
  const proj = add('Project', 'proj-1', { name: 'Delivered', deliveryStage: 'delivered' });
  const asset = add('Asset', 'asset-1', { name: 'Old', status: 'archived' });
  const wi = add('WorkItem', 'wi-1', { name: 'Done', status: 'done' });
  const org = add('Organization', 'org-1', { name: 'Churned', customerStatus: 'churned' });

  await assert.rejects(
    run('UpdateProjectDimensions', { project: proj, expectedRevision: 1, deliveryStage: 'in_progress' }),
    /终态/,
  );
  await assert.rejects(
    run('UpdateAsset', { asset, expectedRevision: 1, status: 'active' }),
    /终态/,
  );
  await assert.rejects(
    run('UpdateWorkItemStatus', { workItem: wi, expectedRevision: 1, status: 'in_progress' }),
    /终态/,
  );
  await assert.rejects(
    run('UpdateOrganizationProfile', { organization: org, expectedRevision: 1, customerStatus: 'signed' }),
    /终态/,
  );

  // Non-state metadata update on churned org remains allowed
  await run('UpdateOrganizationProfile', { organization: org, expectedRevision: 1, notes: 'post-mortem note' });
  assert.equal((await graph.read(org)).properties.notes, 'post-mortem note');

  // Closed OutreachThread must stay closed when upserted again
  await run('UpsertOutreachThread', {
    channel: 'gmail', threadRef: 'thr-closed-1', peerLabel: 'Acme', peerFingerprint: 'fp-1',
    subject: 'Follow up', direction: 'outbound', ownerPerson: owner, forceReplyState: 'closed',
  });
  await run('UpsertOutreachThread', {
    channel: 'gmail', threadRef: 'thr-closed-1', peerLabel: 'Acme', peerFingerprint: 'fp-1',
    subject: 'Follow up', direction: 'outbound', ownerPerson: owner,
    lastOutboundAt: '2026-12-23T01:00:00Z',
  });
  const threads = await graph.queryAll({ type: 'OutreachThread' });
  assert.equal(threads.length, 1);
  assert.equal(threads[0].properties.replyState, 'closed');
});
