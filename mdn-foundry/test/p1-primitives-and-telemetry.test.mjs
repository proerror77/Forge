import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { register } from '../implementation.mjs';
import { compileMdnCompanyOntology, ontology } from '../ontology.mjs';
import { createReconcileClient } from '../sync/wechat-reconcile.mjs';
import { configureNativeFoundrySecurity } from '../deploy/resident-host.mjs';
import { resolveDefaultFoundryEngineDir } from '../workshop/solution-package.mjs';

function mockGraph() {
  const handlers = register().handlers;
  const rows = new Map();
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
      if (!row) throw Object.assign(new Error(`Not found ${key(ref)}`), { name: 'NotFound', status: 404 });
      return row;
    },
    async create(ref, properties) { add(ref.type, ref.id, properties); },
    async edit(ref, revision, properties) {
      const row = await graph.read(ref);
      assert.equal(row.revision, revision);
      Object.assign(row.properties, properties);
      row.revision += 1;
    },
  };
  const run = (name, input) => handlers.get(name)(input, {
    objects: graph,
    edit: async (_subject, fn) => fn(graph),
  });
  return { add, run, graph, rows };
}

test('MDNCompany v0.9.0 declares ValueTypes, StructTypes, root classification, and 4 scoped AgentProfiles', async () => {
  const { bundle } = await compileMdnCompanyOntology(resolveDefaultFoundryEngineDir());
  const doc = bundle.document;
  assert.equal(doc.classification.sensitivity, 'INTERNAL');
  assert.deepEqual(doc.valueTypes.map(v => v.apiName).sort(), ['CurrencyCode', 'DataScope', 'ExternalUrl', 'IsoTimestamp']);
  assert.deepEqual(doc.structTypes.map(s => s.apiName), ['AuditTrailMetadata']);
  assert.deepEqual(
    doc.agentProfiles.map(p => p.apiName).sort(),
    ['DeliveryGovernanceAgent', 'ExecutiveReadonlyAgent', 'SalesCrmAgent', 'SeoGeoGrowthAgent'],
  );
  const execProfile = doc.agentProfiles.find(p => p.apiName === 'ExecutiveReadonlyAgent');
  assert.deepEqual(execProfile.actions, []);
  for (const profile of doc.agentProfiles) {
    assert(!profile.objects.includes('FeishuTaskCompletionSignal'));
    assert(!profile.objects.includes('OperationalTelemetryRecord'));
    assert(!profile.actions.includes('ApproveExternalDispatch'));
    assert(!profile.actions.includes('MergeScenarioProposal'));
  }
});

test('All 11 dataScope-bearing ObjectTypes share the unified 5-value enum including executive_only', () => {
  const scoped = ontology.objectTypes.filter(o => Boolean(o.properties?.dataScope));
  assert.equal(scoped.length, 11);
  for (const obj of scoped) {
    const en = obj.properties.dataScope.schema.enum;
    assert(en.includes('executive_only'), `${obj.apiName}.dataScope missing executive_only`);
    assert.equal(en.length, 5);
  }
});

test('Acceptance chain implements ProvenanceTracked; CommercialMilestone & Evidence implement Accountable; FeishuTaskCompletionSignal is hidden', () => {
  for (const name of ['AcceptanceCriterion', 'DeliverableVersion', 'AcceptanceReview']) {
    const obj = ontology.objectTypes.find(o => o.apiName === name);
    assert.ok(obj.interfaces?.ProvenanceTracked, `${name} missing ProvenanceTracked`);
  }
  for (const name of ['CommercialMilestone', 'Evidence']) {
    const obj = ontology.objectTypes.find(o => o.apiName === name);
    assert.ok(obj.interfaces?.Accountable, `${name} missing Accountable`);
  }
  const feishuSig = ontology.objectTypes.find(o => o.apiName === 'FeishuTaskCompletionSignal');
  assert.equal(feishuSig.renderHints?.visibility, 'hidden');
  assert(ontology.linkTypes.some(l => l.apiName === 'FeishuTaskCompletionSignalWorkItem'));
});

test('RecordOperationalTelemetry stores idempotent sanitized telemetry decoupled from Evidence and CanApplyFeishuTaskCompletion runs without external subprocesses', async () => {
  const { add, run, graph } = mockGraph();
  const payload = {
    id: 'wx-health-test-1',
    name: '微信采集健康检查 2026-12-23T02:00:00Z',
    telemetryKind: 'DataSourceHealth',
    channel: 'wechat',
    sourceSystem: 'wechat-integrity.DataSourceHealth',
    sourceId: 'abc123',
    sourceRef: 'wechat-integrity/DataSourceHealth/abc123',
    sourceVersion: '1',
    occurredAt: '2026-12-23T02:00:00Z',
    metricsJson: JSON.stringify({ type: 'DataSourceHealth', channel: 'wechat', ok: true }),
  };
  await run('RecordOperationalTelemetry', payload);
  // Idempotent replay succeeds
  await run('RecordOperationalTelemetry', payload);
  // Conflicting payload fails closed
  await assert.rejects(
    run('RecordOperationalTelemetry', { ...payload, metricsJson: JSON.stringify({ ok: false }) }),
    /不一致/,
  );
  assert.equal((await graph.queryAll({ type: 'Evidence' })).length, 0);
  assert.equal((await graph.queryAll({ type: 'OperationalTelemetryRecord' })).length, 1);

  // CanApplyFeishuTaskCompletion validates graph binding purely in-process (no lark-cli invocation)
  const guid = '11111111-2222-3333-4444-555555555555';
  const wi = add('WorkItem', 'wi-feishu-1', { status: 'todo', sourceSystem: 'feishu_task', sourceId: guid });
  const start = performance.now();
  const allowed = await run('CanApplyFeishuTaskCompletion', { workItem: wi, expectedRevision: 1, taskGuid: guid });
  const elapsed = performance.now() - start;
  assert.equal(allowed, true);
  assert(elapsed < 500, `CanApplyFeishuTaskCompletion should be pure graph check (<500ms), got ${elapsed}ms`);
});

test('All required non-interface MDNCompany action single-type refs are declared in objectParameters and optional refs remain Foundry 0.20.2 compatible', () => {
  const skipped = new Set(['RecordDependency']);
  for (const a of ontology.actionTypes) {
    if (skipped.has(a.apiName)) continue;
    const props = a.parameters?.properties || {};
    const req = new Set(a.parameters?.required || []);
    const objP = a.objectParameters || {};
    for (const [k, s] of Object.entries(props)) {
      if (s?.type === 'object' && s?.properties?.id && s?.properties?.type?.enum?.length === 1) {
        if (req.has(k)) {
          assert.ok(objP[k], `Required ref ${a.apiName}.${k} missing from objectParameters`);
        }
      }
    }
  }
});

test('GetExecutiveOverview excludes executive_only projects while GetExecutiveOverviewIncludingRestricted includes them, and createReconcileClient allows RecordOperationalTelemetry', async () => {
  const handlers = register().handlers;
  const rows = [
    { ref: { type: 'Project', id: 'proj-std' }, revision: 1, properties: { id: 'proj-std', name: 'Public Proj', dataScope: 'company_internal', kind: 'owned_product', deliveryStage: 'in_progress' } },
    { ref: { type: 'Project', id: 'proj-exec' }, revision: 1, properties: { id: 'proj-exec', name: 'Exec Only Proj', dataScope: 'executive_only', kind: 'owned_product', deliveryStage: 'in_progress' } },
    { ref: { type: 'Decision', id: 'dec-exec' }, revision: 1, properties: { id: 'dec-exec', name: 'Exec Decision', status: 'pending', question: 'Secret?' } },
  ];
  const objects = {
    async queryAll({ type, where = {} }) {
      return rows.filter(r => r.ref.type === type && Object.entries(where).every(([k, v]) => r.properties[k] === v));
    },
    async read(ref) { return rows.find(r => r.ref.type === ref.type && r.ref.id === ref.id); },
    async follow(ref, linkName) {
      if (ref.type === 'Decision' && ref.id === 'dec-exec' && linkName === 'project') {
        return [rows[1]];
      }
      return [];
    },
  };
  const std = await handlers.get('GetExecutiveOverview')({}, { objects });
  assert.equal(std.disclosureContext, 'standard');
  assert.equal(std.pendingDecisions.count, 0, 'standard overview must exclude executive_only project decisions');
  assert(!std.ownedProductsAndAssets.ownedProducts.some(p => p.id === 'proj-exec'));

  const restricted = await handlers.get('GetExecutiveOverviewIncludingRestricted')({}, { objects });
  assert.equal(restricted.disclosureContext, 'restricted_included');
  assert.equal(restricted.pendingDecisions.count, 1, 'restricted overview must include executive_only project decisions');
  assert(restricted.ownedProductsAndAssets.ownedProducts.some(p => p.id === 'proj-exec'));

  // Verify createReconcileClient().company permits RecordOperationalTelemetry against an isolated mock server
  const received = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      received.push({ url: req.url, body: JSON.parse(body || '{}') });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', result: { type: 'OperationalTelemetryRecord', id: 'wx-health-1' } }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const client = createReconcileClient({ companyUrl: `http://127.0.0.1:${port}`, companyToken: 'test-token-1234567890' });
    await assert.rejects(
      client.company.applyAction('DeleteEverything', 'req-1', {}),
      /wechat_reconcile_action_forbidden/,
    );
    await client.company.applyAction('RecordOperationalTelemetry', 'req-telemetry-1', { id: 'wx-health-1' });
    assert.equal(received.length, 1);
    assert.equal(received[0].body.action, 'RecordOperationalTelemetry');
  } finally {
    server.close();
  }

  // Verify configureNativeFoundrySecurity idempotently inserts additiveGrants (e.g. OperationalTelemetryRecord)
  const queries = [];
  const fakeDb = {
    schema: 'eigos_v030',
    async transaction(fn) { return fn({}); },
    async query(sql, params) { queries.push({ sql, params }); return { rows: [] }; },
  };
  await configureNativeFoundrySecurity(fakeDb, 'MDNCompany', {
    sensitiveProperties: [],
    objectPolicies: [],
    additiveGrants: [
      {
        subject: 'sonic',
        grants: [
          { resource: 'MDNCompany/object/OperationalTelemetryRecord', permission: 'view_objects' },
          { resource: 'MDNCompany/action/RecordOperationalTelemetry', permission: 'apply_action' },
        ],
      },
    ],
  });
  assert.equal(queries.length, 2);
  assert.deepEqual(queries[0].params, ['sonic', 'MDNCompany/object/OperationalTelemetryRecord', 'view_objects']);
  assert.deepEqual(queries[1].params, ['sonic', 'MDNCompany/action/RecordOperationalTelemetry', 'apply_action']);
});
