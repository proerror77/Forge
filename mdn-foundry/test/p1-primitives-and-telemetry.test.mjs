import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from '../implementation.mjs';
import { compileMdnCompanyOntology, ontology } from '../ontology.mjs';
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

test('All non-interface MDNCompany actions declare objectParameters and objectListParameters for single-type refs', () => {
  const skipped = new Set(['RecordDependency']);
  for (const a of ontology.actionTypes) {
    if (skipped.has(a.apiName)) continue;
    const props = a.parameters?.properties || {};
    const objP = a.objectParameters || {};
    const listP = a.objectListParameters || {};
    for (const [k, s] of Object.entries(props)) {
      if (s?.type === 'object' && s?.properties?.id && s?.properties?.type?.enum?.length === 1) {
        assert.ok(objP[k], `${a.apiName}.${k} missing from objectParameters`);
      }
      if (s?.type === 'array' && s?.items?.type === 'object' && s?.items?.properties?.id && s?.items?.properties?.type?.enum?.length === 1) {
        assert.ok(listP[k], `${a.apiName}.${k} missing from objectListParameters`);
      }
    }
  }
});
