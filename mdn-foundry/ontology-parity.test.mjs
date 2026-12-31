import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  buildRequiredBundlePolicies,
  extractEvaluationSuites,
  MDN_EVAL_SUITE_POLICY,
} from './deploy/attest-release-bundle.mjs';
import * as impl from './implementation.mjs';
import { compileMdnCompanyOntology, MDN_CLASSIFICATIONS, ontology } from './ontology.mjs';
import {
  buildMdnCompanySolutionPackage,
  MDN_COMPANY_WORKSHOP_ID,
  MDN_COMPANY_WORKSHOP_VERSION,
  MDN_COMPANY_WORKSHOP_VIEWS,
  resolveDefaultFoundryEngineDir,
} from './workshop/solution-package.mjs';

const EXPECTED_V072_OBJECT_TYPES = [
  'Project',
  'Commitment',
  'AcceptanceCriterion',
  'DeliverableVersion',
  'Evidence',
  'AcceptanceReview',
  'Organization',
  'Person',
  'Opportunity',
  'WorkItem',
  'Dependency',
  'Decision',
  'Asset',
  'ProjectSummary',
  'CommercialMilestone',
  'CommunicationIntake',
  'ScheduleEvent',
  'ExternalDispatch',
  'OntologyScenario',
  'CommitmentStateLog',
  'DecisionStatusLog',
  'OpportunityStageLog',
  'CommercialMilestoneStatusLog',
  'CommunicationIntakeTriageStateLog',
  'ScheduleEventStatusLog',
  'ExternalDispatchStatusLog',
  'OutreachThread',
  'OutreachThreadStateLog',
  'SalesCollateralRequest',
  'SalesCollateralRequestStatusLog',
  'FeishuTaskCompletionSignal',
];

const EXPECTED_V080_NEW_OBJECT_TYPES = [
  'WebPage',
  'BuyerIntentCluster',
  'GeoCitationRun',
  'DistributionAsset',
  'GrowthHypothesis',
  'GrowthHypothesisStageLog',
  'DistributionAssetStatusLog',
];

const EXPECTED_V072_DATASOURCES = [
  'CrmOrganizationSource',
  'CrmPersonSource',
  'CommIntakeSource',
  'ScheduleEventSource',
  'MeetingMinutesSource',
  'SalesAssetSource',
  'FeishuTaskCompletionSource',
];

const EXPECTED_V080_NEW_DATASOURCES = [
  'WebPageSiteCrawlSource',
  'WebPageGscSyncSource',
  'GrowthFunnelAttributionSource',
  'BuyerIntentClusterRefreshSource',
];

const EXPECTED_CLASSIFIED_TARGETS = [
  ['Project', null],
  ['ProjectSummary', null],
  ['ExternalDispatch', 'payloadJson'],
  ['CommercialMilestone', 'amount'],
  ['CommercialMilestone', 'invoiceRef'],
  ['CommercialMilestone', 'paymentEvidenceRef'],
  ['Person', 'channelRef'],
  ['Opportunity', 'amount'],
];

const EXPECTED_INTERNAL_SUMMARY_TARGETS = [
  ['CommunicationIntake', 'topicSummary'],
  ['Evidence', 'notes'],
];

test('Modular mdn-foundry/ontology.mjs compiles cleanly with 100% v0.7.2 additive parity + v0.8.3 SEO/GEO extension, field authority and classifications', async () => {
  const engineDir = resolveDefaultFoundryEngineDir();
  const { model, bundle } = await compileMdnCompanyOntology(engineDir);
  const doc = bundle.document;

  assert.equal(doc.id, 'MDNCompany');
  assert.equal(doc.version, '0.10.10');
  assert.equal(doc.objectTypes.length, 49);
  assert.equal(doc.linkTypes.length, 133);
  assert.equal(doc.actionTypes.length, 92, 'Expected 87 v0.9.0 + 5 v0.10.0 lifecycle-closure ActionTypes = 92');
  assert.equal(doc.functionTypes.length, 173);
  assert.equal(doc.dataSources.length, 11, 'Expected 7 v0.7.2 + 4 SEO/GEO DataSources = 11');
  assert.equal(doc.interfaceTypes.length, 7);
  assert.equal(doc.sharedProperties.length, 10, 'Expected 10 SharedProperties');
  assert.equal(doc.typeGroups.length, 7, 'Expected 6 v0.8.8 + OperationalSupport = 7 TypeGroups');

  const objNames = new Set(doc.objectTypes.map(o => o.apiName));
  for (const name of [...EXPECTED_V072_OBJECT_TYPES, ...EXPECTED_V080_NEW_OBJECT_TYPES]) {
    assert.ok(objNames.has(name), `Missing ObjectType: ${name}`);
  }

  const dsNames = new Set(doc.dataSources.map(d => d.apiName));
  for (const name of [...EXPECTED_V072_DATASOURCES, ...EXPECTED_V080_NEW_DATASOURCES]) {
    assert.ok(dsNames.has(name), `Missing DataSource: ${name}`);
  }

  // Verify schema-level Foundry classifications on all sensitive types & properties
  const objByName = new Map(doc.objectTypes.map(o => [o.apiName, o]));
  for (const [typeName, propName] of EXPECTED_CLASSIFIED_TARGETS) {
    const obj = objByName.get(typeName);
    assert.ok(obj, `Missing sensitive type ${typeName}`);
    const cls = propName ? obj.properties[propName]?.classification : obj.classification;
    assert.ok(cls, `Missing classification on ${propName ? `${typeName}.${propName}` : typeName}`);
    assert.equal(cls.sensitivity, 'CONFIDENTIAL');
    assert.ok(Array.isArray(cls.compartments) && cls.compartments.length > 0);
  }
  for (const [typeName, propName] of EXPECTED_INTERNAL_SUMMARY_TARGETS) {
    const obj = objByName.get(typeName);
    assert.ok(obj, `Missing redacted summary type ${typeName}`);
    const cls = obj.properties[propName]?.classification;
    assert.ok(cls, `Missing INTERNAL classification on ${typeName}.${propName}`);
    assert.equal(cls.sensitivity, 'INTERNAL');
    assert.deepEqual(cls.compartments, []);
  }
  assert.ok(MDN_CLASSIFICATIONS.redactedSummary.sensitivity === 'INTERNAL');
  assert.deepEqual(MDN_CLASSIFICATIONS.redactedSummary.compartments, []);
  assert.ok(MDN_CLASSIFICATIONS.communications.sensitivity === 'CONFIDENTIAL');

  for (const [name, fields] of Object.entries({
    Organization: ['activeOpportunityCount', 'openPipelineAmount', 'silentOutreachCount', 'accountCommercialTier'],
    Project: ['openCommitmentCount', 'openWorkItemCount', 'activeBlockerCount', 'deliveryHealthTier'],
    Opportunity: ['pendingDispatchCount'],
  })) {
    for (const field of fields) assert.ok(objByName.get(name).properties[field]?.derived, name + '.' + field);
  }
  assert.ok(objByName.get('CommercialDecisionRecord').interfaces.DecisionRecord);
  assert.ok(objByName.get('CommercialDecisionObservation').interfaces.DecisionOutcomeObservation);
  const matrix = JSON.parse(readFileSync(new URL('./pa/mcp-permissions-matrix.json', import.meta.url), 'utf8'));
  assert.equal(matrix.ontology.version, doc.version);
  assert.equal(matrix.ontology.definitionDigest, bundle.digest);

  // 两个 SQL 查询由引擎执行，其余函数都必须有业务实现。
  const sql = doc.functionTypes.filter(f => f.implementation?.kind === 'ontology_sql');
  assert.deepEqual(sql.map(f => f.apiName).sort(), ['SummarizeOutreachCadenceSql', 'SummarizePipelineByStageSql']);
  const reg = impl.register();
  const boundFunctions = new Set([
    ...reg.handlers.keys(),
    ...reg.functions.map(f => f.definition.apiName),
  ]);
  const unbound = doc.functionTypes.filter(f => !sql.includes(f) && !boundFunctions.has(f.apiName)).map(f => f.apiName);
  assert.deepEqual(unbound, [], '非 SQL 函数缺少业务实现');

  // Verify evaluateMdnCompanyRelease passes all 12 checks (10 v0.7.2 + 2 v0.8.0 SEO/GEO)
  const evalReport = impl.evaluateMdnCompanyRelease(model, {
    describe: () => ({
      functions: Object.fromEntries([...boundFunctions].map(n => [n, 'bound'])),
      sources: Object.fromEntries(doc.dataSources.map(s => [s.apiName, 'bound'])),
    }),
  });
  assert.equal(evalReport.checks.length, 12);
  for (const check of evalReport.checks) {
    assert.equal(check.passed, true, `Release gate check failed: ${check.name} (${check.detail})`);
  }
});

test('Workshop solution-package.mjs compiles mdn-company-workshop directly from ontology.mjs', async () => {
  const engineDir = resolveDefaultFoundryEngineDir();
  const pkg = await buildMdnCompanySolutionPackage({ engineDir });
  assert.equal(pkg.solutionId, MDN_COMPANY_WORKSHOP_ID);
  assert.equal(pkg.version, MDN_COMPANY_WORKSHOP_VERSION);
  assert.equal(pkg.views.length, MDN_COMPANY_WORKSHOP_VIEWS.length);
  assert.equal(
    existsSync(resolve(import.meta.dirname, 'workshop', 'mdn-company-v0.7.2-ontology.json')),
    false,
    'Stale static ontology JSON snapshot should remain removed',
  );
});

test('Dynamic workflow handlers TriageBlockedCommitment & RunOpportunityQualificationPlaybook derive graph links & ctx.now', async () => {
  const reg = impl.register();
  const triageFn = reg.handlers.get('TriageBlockedCommitment');
  const playbookFn = reg.handlers.get('RunOpportunityQualificationPlaybook');
  assert.equal(typeof triageFn, 'function');
  assert.equal(typeof playbookFn, 'function');

  // In-memory graph harness
  const objects = new Map([
    ['Commitment:comm-acme-1', { ref: { type: 'Commitment', id: 'comm-acme-1' }, properties: { name: '交付试点验收包', dueCondition: '周五前补交报告' } }],
    ['Project:proj-acme', { ref: { type: 'Project', id: 'proj-acme' }, properties: { name: 'Acme Pilot' } }],
    ['Person:person-alice', { ref: { type: 'Person', id: 'person-alice' }, properties: { name: 'Alice' } }],
    ['Opportunity:opp-acme-1', { ref: { type: 'Opportunity', id: 'opp-acme-1' }, properties: { name: 'Acme Enterprise Deal', stage: 'proposal' } }],
    ['Organization:org-acme', { ref: { type: 'Organization', id: 'org-acme' }, properties: { name: 'Acme Corp' } }],
  ]);
  const followMap = new Map([
    ['Commitment:comm-acme-1:project', [{ ref: { type: 'Project', id: 'proj-acme' } }]],
    ['Commitment:comm-acme-1:ownerPerson', [{ ref: { type: 'Person', id: 'person-alice' } }]],
    ['Opportunity:opp-acme-1:projects', [{ ref: { type: 'Project', id: 'proj-acme' } }]],
    ['Opportunity:opp-acme-1:ownerPerson', [{ ref: { type: 'Person', id: 'person-alice' } }]],
    ['Opportunity:opp-acme-1:organization', [{ ref: { type: 'Organization', id: 'org-acme' } }]],
  ]);

  const created = [];
  const links = [];
  const fakeContext = {
    now: '2026-12-08T10:30:00.000Z',
    async edit(_subject, fn) {
      return fn({
        async read(r) {
          const row = objects.get(`${r.type}:${r.id}`);
          if (!row) throw new Error(`Missing ${r.type}:${r.id}`);
          return row;
        },
        async follow(r, nav) {
          return followMap.get(`${r.type}:${r.id}:${nav}`) ?? [];
        },
        async create(r, props) {
          created.push({ ref: r, props });
          objects.set(`${r.type}:${r.id}`, { ref: r, properties: props });
        },
        async link(edge) {
          links.push(edge);
        },
      });
    },
  };

  const triageRes = await triageFn({ commitment: { type: 'Commitment', id: 'comm-acme-1' } }, fakeContext);
  assert.equal(triageRes.projectId, 'proj-acme', 'Must derive linked project dynamically (never hardcoded proj-eigos)');
  assert.equal(triageRes.ownerPersonId, 'person-alice', 'Must derive linked owner dynamically (never hardcoded person-sonic)');
  assert.equal(triageRes.occurredAt, '2026-12-08T10:30:00.000Z', 'Must use ctx.now');

  const playRes = await playbookFn({ opportunity: { type: 'Opportunity', id: 'opp-acme-1' } }, fakeContext);
  assert.equal(playRes.projectId, 'proj-acme');
  assert.equal(playRes.ownerPersonId, 'person-alice');
  assert.equal(playRes.occurredAt, '2026-12-08T10:30:00.000Z');
  const createdEvidence = created.find(c => c.ref.type === 'Evidence');
  assert.equal(createdEvidence.props.occurredAt, '2026-12-08T10:30:00.000Z', 'Evidence occurredAt must use ctx.now');
  assert.notEqual(createdEvidence.props.occurredAt, '2026-11-29T00:00:00Z');

  for (const directAction of [true, false]) {
    created.length = 0;
    links.length = 0;
    const actionContext = { ...fakeContext, directAction };
    const commitment = { type: 'Commitment', id: 'comm-acme-1' };
    const opportunity = { type: 'Opportunity', id: 'opp-acme-1' };
    assert.deepEqual(await triageFn({ commitment }, actionContext), commitment);
    assert.deepEqual(await playbookFn({ opportunity }, actionContext), opportunity);
    assert.deepEqual(created.map(({ ref }) => ref), [
      { type: 'WorkItem', id: triageRes.workItemId },
      { type: 'Decision', id: triageRes.decisionId },
      { type: 'WorkItem', id: playRes.workItemId },
      { type: 'Evidence', id: playRes.evidenceId },
    ]);
    assert.deepEqual(links.map(({ type }) => type), [
      'WorkItemProject', 'WorkItemOwnerPerson', 'WorkItemCommitment',
      'DecisionProject', 'DecisionDeciderPerson',
      'WorkItemProject', 'WorkItemOwnerPerson', 'EvidenceOpportunity',
      'EvidenceOrganization', 'EvidenceSalesOwner',
    ]);
  }
});

test('HandleSeoPipelineAuthStale returns the same Dependency receipt on create and update', async () => {
  const handler = impl.register().handlers.get('HandleSeoPipelineAuthStale');
  const dep = { type: 'Dependency', id: 'dep-gsc-oauth' };
  const blockedTarget = { type: 'WebPage', id: 'synthetic-page' };
  const project = { type: 'Project', id: 'synthetic-project' };
  const blockerOwnerPerson = { type: 'Person', id: 'synthetic-person' };
  const pipelineName = 'pipe-mdn-gsc-sync';

  for (const directAction of [true, false, undefined]) {
    let row;
    const links = [];
    const checkedRefs = [];
    const graph = {
      async read(ref) {
        if (ref.type !== 'Dependency') {
          checkedRefs.push(ref);
          return { ref };
        }
        assert.deepEqual(ref, dep);
        if (!row) throw Object.assign(new Error('Synthetic dependency is absent'), { status: 404 });
        return row;
      },
      async create(ref, properties) {
        assert.deepEqual(ref, dep);
        assert.equal(row, undefined);
        row = { revision: 1, properties };
      },
      async edit(ref, revision, fields) {
        assert.deepEqual(ref, dep);
        assert.equal(revision, row.revision);
        row = { revision: revision + 1, properties: { ...row.properties, ...fields } };
      },
      async link(edge) {
        links.push(edge);
      },
    };
    const context = {
      directAction,
      now: '2026-12-08T10:30:00.000Z',
      async edit(ref, write) {
        assert.deepEqual(ref, dep);
        return write(graph);
      },
    };
    const receipt = directAction === undefined ? undefined : dep;
    const options = { pipelineName, blockedTarget, project, blockerOwnerPerson };
    assert.deepEqual(await handler({ ...options, reason: 'Synthetic creation' }, context), receipt);
    assert.deepEqual(await handler({ ...options, reason: 'Synthetic refresh' }, context), receipt);
    assert.equal(row.revision, 2);
    assert.equal(row.properties.reason, '[pipe-mdn-gsc-sync] Synthetic refresh');
    assert.deepEqual(links, [
      { type: 'DependencyBlockedWebPage', from: dep, to: blockedTarget },
      { type: 'DependencyProject', from: dep, to: project },
      { type: 'DependencyBlockerOwnerPerson', from: dep, to: blockerOwnerPerson },
    ]);
    assert.deepEqual(checkedRefs, directAction === undefined ? [] : [
      project, blockerOwnerPerson, project, blockerOwnerPerson,
    ]);
  }
});

test('attest-release-bundle helpers extract suitesRes.suites and require static_check + agent_eval policies', () => {
  const extracted = extractEvaluationSuites({
    suites: [{ id: 'suite-1', name: 'MDNSuite', revision: 2 }],
  });
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].id, 'suite-1');
  assert.deepEqual(extractEvaluationSuites({ items: [{ id: 'wrong-key' }] }), []);

  const policies = buildRequiredBundlePolicies('mdn-company-release-gate-v1');
  assert.deepEqual(policies, [
    { policy: 'mdn-company-release-gate-v1', evaluatorKind: 'static_check' },
    { policy: MDN_EVAL_SUITE_POLICY, evaluatorKind: 'agent_eval' },
  ]);
});

test('run-channel-extract.sh tracks step failures and writes last-3h-sync.ts ONLY when aux extractor succeeds', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-channel-extract-test-'));
  try {
    const syncDir = join(dir, 'runtime', 'sync');
    mkdirSync(syncDir, { recursive: true });
    // Primary extractor succeeds, aux extractor FAILS
    writeFileSync(join(syncDir, 'extract-pipeline-inputs.mjs'), 'process.exit(0);\n');
    writeFileSync(join(syncDir, 'extract-aux-pipeline-inputs.mjs'), 'process.exit(2);\n');

    const scriptPath = resolve(import.meta.dirname, 'deploy', 'run-channel-extract.sh');
    let failedAsExpected = false;
    try {
      execFileSync('bash', [scriptPath], {
        env: { ...process.env, MDN_COMPANY_HOME: dir, NODE_BIN: process.execPath },
        stdio: 'pipe',
      });
    } catch (err) {
      failedAsExpected = err.status === 1;
    }
    assert.equal(failedAsExpected, true, 'Runner must surface non-zero exit when aux step fails');
    assert.equal(
      existsSync(join(dir, 'state', 'last-3h-sync.ts')),
      false,
      'last-3h-sync.ts MUST NOT be written when extract-aux-pipeline-inputs.mjs fails',
    );
    const statusLog = JSON.parse(readFileSync(join(dir, 'state', 'channel-extract-last-run.json'), 'utf8'));
    assert.equal(statusLog.status, 'partial_failure');
    assert.match(statusLog.failedSteps, /extract_aux_pipeline_inputs:2/);

    // Now make aux extractor succeed and verify last-3h-sync.ts IS written
    writeFileSync(join(syncDir, 'extract-aux-pipeline-inputs.mjs'), 'process.exit(0);\n');
    execFileSync('bash', [scriptPath], {
      env: { ...process.env, MDN_COMPANY_HOME: dir, NODE_BIN: process.execPath },
      stdio: 'pipe',
    });
    assert.equal(existsSync(join(dir, 'state', 'last-3h-sync.ts')), true);
    const okLog = JSON.parse(readFileSync(join(dir, 'state', 'channel-extract-last-run.json'), 'utf8'));
    assert.equal(okLog.status, 'ok');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ontology.mjs source exports remain valid and consistent', () => {
  assert.equal(ontology.id, 'MDNCompany');
  assert.equal(ontology.version, '0.10.10');
  assert.equal(ontology.objectTypes.length, 27);
  assert.equal(ontology.dataSources.length, 11);
});

test('All 19 MDNCompany Machinery ProcessLogs have zero unreachable states and zero non-terminal dead-ends', async () => {
  const engineDir = resolveDefaultFoundryEngineDir();
  const { bundle } = await compileMdnCompanyOntology(engineDir);
  const logs = bundle.document.objectTypes.filter(o => o.machinery);
  assert.equal(logs.length, 19);
  for (const log of logs) {
    const { states, transitions } = log.machinery;
    const stateSet = new Set(states.map(s => s.name));
    const terminals = new Set(states.filter(s => s.terminal).map(s => s.name));
    const out = new Map([...stateSet].map(s => [s, new Set()]));
    const reachable = new Set();
    const queue = [];
    for (const t of transitions) {
      if (t.from === null) {
        if (!reachable.has(t.to)) {
          reachable.add(t.to);
          queue.push(t.to);
        }
      } else if (out.has(t.from)) {
        out.get(t.from).add(t.to);
      }
    }
    while (queue.length) {
      const cur = queue.shift();
      for (const nxt of out.get(cur) ?? []) {
        if (!reachable.has(nxt)) {
          reachable.add(nxt);
          queue.push(nxt);
        }
      }
    }
    assert.deepEqual([...stateSet].filter(s => !reachable.has(s)), [], `${log.apiName} unreachable states`);
    assert.deepEqual([...stateSet].filter(s => !terminals.has(s) && (out.get(s)?.size ?? 0) === 0), [], `${log.apiName} dead-end states`);
  }
});

test('DecisionStatusLog Machinery permits DismissCommunicationIntake on pending and already-decided Decisions', async () => {
  const engineDir = resolveDefaultFoundryEngineDir();
  const { bundle } = await compileMdnCompanyOntology(engineDir);
  const decisionLog = bundle.document.objectTypes.find(o => o.apiName === 'DecisionStatusLog');
  assert.ok(decisionLog, 'Expected DecisionStatusLog compiled ObjectType');
  const transitions = decisionLog.machinery?.transitions ?? [];
  const dismissPairs = transitions
    .filter(t => t.action === 'DismissCommunicationIntake' && t.execution?.subject === 'decision')
    .map(t => `${t.from}->${t.to}`);
  assert.ok(dismissPairs.includes('pending->decided'), 'Missing pending->decided transition');
  assert.ok(dismissPairs.includes('pending->pending'), 'Missing pending->pending transition for sibling intakes');
  assert.ok(dismissPairs.includes('decided->decided'), 'Missing decided->decided transition for already-decided Decisions');
});
