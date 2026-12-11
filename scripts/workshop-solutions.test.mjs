import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  attestPreparedWorkshopUpgrade,
  syncObjectViews,
  validateWorkshopViewsAgainstModel,
} from './workshop-installer-lib.mjs';
import {
  PERSONAL_LIFE_OBJECT_VIEWS,
  PERSONAL_LIFE_WORKSHOP_ID,
  PERSONAL_LIFE_WORKSHOP_VERSION,
  PERSONAL_LIFE_WORKSHOP_VIEWS,
  buildPersonalLifeOntologyPackage,
  buildPersonalLifeOverlay,
  buildPersonalLifeSolutionPackage,
  resolveDefaultFoundryEngineDir,
} from '../personal-foundry/workshop/solution-package.mjs';
import {
  MDN_COMPANY_OBJECT_VIEWS,
  MDN_COMPANY_WORKSHOP_ID,
  MDN_COMPANY_WORKSHOP_VIEWS,
  buildMdnCompanyOverlay,
  buildMdnCompanySolutionPackage,
} from '../mdn-foundry/workshop/solution-package.mjs';

const engineDir = resolveDefaultFoundryEngineDir();
const fromEngine = rel => import(pathToFileURL(resolve(engineDir, rel)).href);

const [{ Ontology }, { resolveSolutionForCustomer }, { objectViewSchema }] = await Promise.all([
  fromEngine('packages/ontology/model.js'),
  fromEngine('packages/runtime/solution-packages.js'),
  fromEngine('packages/runtime/applications.js'),
]);

const REQUIRED_VIEW_KINDS = ['action_form', 'approval_queue', 'detail', 'list', 'metric'];

function assertValidWorkshopSolution(label, pkg, overlay, objectViews, expectedId) {
  assert.equal(pkg.format, 'mdn-solution-package-v1');
  assert.equal(pkg.solutionId, expectedId);
  assert.match(pkg.packageDigest, /^[a-f0-9]{64}$/);
  assert.equal(overlay.format, 'mdn-solution-overlay-v1');

  const resolved = resolveSolutionForCustomer(pkg, overlay);
  assert.equal(resolved.solutionId, expectedId);
  assert.equal(resolved.packageDigest, pkg.packageDigest);
  assert.match(resolved.solutionConfigDigest, /^[a-f0-9]{64}$/);

  const model = new Ontology(resolved.resolvedDocument);
  assert.equal(model.digest, resolved.resolvedOntologyDigest);

  // All 5 view kinds must be present
  const kinds = [...new Set(resolved.views.map(v => v.kind))].sort();
  assert.deepEqual(kinds, REQUIRED_VIEW_KINDS, `${label}: expected all 5 view kinds`);

  // Validate every view's objectType, columns, where (type + enum), and action bindings
  const viewIds = new Set();
  for (const view of resolved.views) {
    assert(!viewIds.has(view.id), `${label}: duplicate view id ${view.id}`);
    viewIds.add(view.id);

    const ot = model.objects.get(view.objectType);
    assert(ot, `${label}: unknown ObjectType ${view.objectType} in view ${view.id}`);

    for (const col of view.columns ?? []) {
      assert(ot.properties[col], `${label}: unknown column ${view.objectType}.${col} in view ${view.id}`);
    }

    for (const [propName, expectedVal] of Object.entries(view.where ?? {})) {
      const propDef = ot.properties[propName];
      assert(propDef, `${label}: unknown where property ${view.objectType}.${propName} in view ${view.id}`);
      const schema = propDef.schema ?? {};
      if (schema.type === 'string') {
        assert.equal(typeof expectedVal, 'string', `${label}: ${view.id} where.${propName} must be string`);
      } else if (schema.type === 'boolean') {
        assert.equal(typeof expectedVal, 'boolean', `${label}: ${view.id} where.${propName} must be boolean`);
      } else if (schema.type === 'integer' || schema.type === 'number') {
        assert.equal(typeof expectedVal, 'number', `${label}: ${view.id} where.${propName} must be number`);
      }
      if (Array.isArray(schema.enum)) {
        assert(
          schema.enum.includes(expectedVal),
          `${label}: ${view.id} where.${propName}="${expectedVal}" is not in enum ${JSON.stringify(schema.enum)}`,
        );
      }
    }

    if (view.kind === 'action_form' || view.kind === 'approval_queue') {
      assert(view.action, `${label}: ${view.kind} view ${view.id} must bind an action`);
    }
    if (view.action) {
      const actionDef = model.actions.get(view.action);
      assert(actionDef, `${label}: unknown action ${view.action} in view ${view.id}`);
      const objectParams = Object.entries(actionDef.objectParameters ?? {});
      const matchingInputs = objectParams.filter(([, targetType]) =>
        model.implements(view.objectType, targetType),
      );
      if (view.kind === 'approval_queue' || objectParams.length > 0) {
        assert(
          matchingInputs.length >= 1,
          `${label}: action ${view.action} in view ${view.id} must accept an object input implementing ${view.objectType}`,
        );
      }
    }

    if (view.kind === 'list' || view.kind === 'approval_queue') {
      const hasDetail = resolved.views.some(
        other => other.kind === 'detail' && other.objectType === view.objectType,
      );
      assert(hasDetail, `${label}: ${view.kind} view ${view.id} (${view.objectType}) should have a matching detail view`);
    }
  }

  // Validate every default object_view against compiled Ontology + Foundry objectViewSchema
  for (const ov of objectViews) {
    const parsed = objectViewSchema.parse({ ...ov, revision: 0 });
    assert(model.objects.has(parsed.type), `${label}: unknown object_view type ${parsed.type}`);
    for (const field of parsed.properties) {
      model.propertyName(parsed.type, parsed.type, field);
    }
    for (const link of parsed.links) {
      model.navigation(parsed.type, link);
    }
    for (const action of parsed.actions) {
      assert(model.actions.has(action), `${label}: unknown object_view action ${action} on ${parsed.type}`);
    }
  }

  return resolved;
}

test('PersonalLife v1.5.0 Workshop SolutionPackage builds deterministically from PersonalLife v1.4.0 ontology and validates all views & object_views', async () => {
  const ontologyPackage = await buildPersonalLifeOntologyPackage(engineDir);
  assert.equal(ontologyPackage.ontology, 'PersonalLife');
  assert.equal(ontologyPackage.version, '1.4.0');
  // Item #83: additive optional CreateTask.externalTaskId parameter updated PersonalLife v1.4.0 digest deterministically
  assert.equal(
    ontologyPackage.digest,
    'f341074f5ff22b807078de2a6263ddf759c6a459eece9996d2992e952cfd1f97',
  );

  const pkg1 = await buildPersonalLifeSolutionPackage({ engineDir, ontologyPackage });
  const pkg2 = await buildPersonalLifeSolutionPackage({ engineDir, ontologyPackage });
  assert.equal(pkg1.version, PERSONAL_LIFE_WORKSHOP_VERSION);
  assert.equal(pkg1.version, '1.5.0');
  assert.equal(pkg1.packageDigest, pkg2.packageDigest, 'packageDigest must be deterministic');
  assert.equal(pkg1.views.length, PERSONAL_LIFE_WORKSHOP_VIEWS.length);
  assert.equal(pkg1.views.length, 36);

  const overlay = buildPersonalLifeOverlay();
  const resolved = assertValidWorkshopSolution(
    'PersonalLife',
    pkg1,
    overlay,
    PERSONAL_LIFE_OBJECT_VIEWS,
    PERSONAL_LIFE_WORKSHOP_ID,
  );

  // Verify core PersonalLife coverage (including Item #82 Person & Relationship views)
  const viewIds = new Set(resolved.views.map(v => v.id));
  for (const requiredViewId of [
    'metric-active-people',
    'metric-candidate-relationships',
    'list-people',
    'detail-person',
    'action-establish-relationship',
    'action-resolve-person-identity',
    'list-active-relationships',
    'list-candidate-relationships',
    'detail-relationship',
    'action-review-candidate-relationship',
  ]) {
    assert(viewIds.has(requiredViewId), `PersonalLife workshop must include view ${requiredViewId}`);
  }

  const boundActions = new Set(resolved.views.map(v => v.action).filter(Boolean));
  for (const requiredAction of [
    'CompleteTask',
    'DropTask',
    'FulfillCommitment',
    'CancelCommitment',
    'ConfirmEvent',
    'CompleteEventIfPast',
    'CancelEvent',
    'ArchiveMatter',
    'CompleteMatter',
    'ApproveExternalSync',
    'EstablishRelationship',
    'ResolvePersonIdentity',
    'ReviewCandidateRelationship',
  ]) {
    assert(boundActions.has(requiredAction), `PersonalLife workshop must bind action ${requiredAction}`);
  }
  assert.deepEqual(
    PERSONAL_LIFE_OBJECT_VIEWS.map(v => v.type),
    ['Commitment', 'Task', 'Event', 'Matter', 'Person', 'Relationship'],
  );
});

test('MDNCompany v0.8.2 Workshop SolutionPackage builds deterministically from source ontology and validates all views & object_views', async () => {
  const pkg1 = await buildMdnCompanySolutionPackage({ engineDir });
  const pkg2 = await buildMdnCompanySolutionPackage({ engineDir });
  assert.equal(pkg1.ontologyPackage.ontology, 'MDNCompany');
  assert.equal(pkg1.ontologyPackage.version, '0.8.2');
  assert.match(pkg1.ontologyPackage.digest, /^[a-f0-9]{64}$/);
  assert.equal(pkg1.packageDigest, pkg2.packageDigest, 'packageDigest must be deterministic');
  assert.equal(pkg1.views.length, MDN_COMPANY_WORKSHOP_VIEWS.length);

  const overlay = buildMdnCompanyOverlay();
  const resolved = assertValidWorkshopSolution(
    'MDNCompany',
    pkg1,
    overlay,
    MDN_COMPANY_OBJECT_VIEWS,
    MDN_COMPANY_WORKSHOP_ID,
  );

  // Verify core MDNCompany v0.7.2 + v0.8.0 SEO/GEO coverage
  const boundActions = new Set(resolved.views.map(v => v.action).filter(Boolean));
  for (const requiredAction of [
    'ResolveDecision',
    'ProposeOutreachFollowUp',
    'UpdateOpportunityDetails',
    'AdvanceOpportunityStage',
    'MarkSalesCollateralDelivered',
    'ApproveExternalDispatch',
    'ConfirmWebPageDeployment',
    'VerifySearchRecrawl',
    'VerifyExternalDistribution',
  ]) {
    assert(boundActions.has(requiredAction), `MDNCompany workshop must bind action ${requiredAction}`);
  }
  assert.deepEqual(
    MDN_COMPANY_OBJECT_VIEWS.map(v => v.type),
    [
      'Decision',
      'Opportunity',
      'OutreachThread',
      'SalesCollateralRequest',
      'CommunicationIntake',
      'WebPage',
      'BuyerIntentCluster',
      'GeoCitationRun',
      'DistributionAsset',
      'GrowthHypothesis',
    ],
  );
});

test('syncObjectViews is idempotent across create, unchanged, and update transitions', async () => {
  const stored = new Map();
  let saveCalls = 0;

  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/ontology/services/object_view') {
        const existing = stored.get(body.type);
        res.end(
          JSON.stringify(
            existing ?? {
              type: body.type,
              title: body.type,
              properties: [],
              links: [],
              actions: [],
              revision: 0,
            },
          ),
        );
        return;
      }
      if (req.url === '/ontology/services/save_object_view') {
        saveCalls++;
        const next = { ...body, revision: (body.revision ?? 0) + 1 };
        stored.set(body.type, next);
        res.end(JSON.stringify(next));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'not found' }));
    });
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const gatewayUrl = `http://127.0.0.1:${port}`;
  try {
    const desired = [PERSONAL_LIFE_OBJECT_VIEWS[0]];
    const first = await syncObjectViews({ gatewayUrl, token: 'test-token', objectViews: desired });
    assert.equal(first[0].status, 'created');
    assert.equal(first[0].revision, 1);
    assert.equal(saveCalls, 1);

    const second = await syncObjectViews({ gatewayUrl, token: 'test-token', objectViews: desired });
    assert.equal(second[0].status, 'unchanged');
    assert.equal(second[0].revision, 1);
    assert.equal(saveCalls, 1);

    const updatedDesired = [{ ...desired[0], title: '双向承诺（Updated）' }];
    const third = await syncObjectViews({ gatewayUrl, token: 'test-token', objectViews: updatedDesired });
    assert.equal(third[0].status, 'updated');
    assert.equal(third[0].revision, 2);
    assert.equal(saveCalls, 2);
  } finally {
    server.close();
  }
});

test('attestPreparedWorkshopUpgrade attests static_check + agent_eval policies and fails closed on suite or human_signoff failures', async () => {
  const ontologyPackage = await buildPersonalLifeOntologyPackage(engineDir);
  const pkg = await buildPersonalLifeSolutionPackage({ engineDir, ontologyPackage });
  const overlay = buildPersonalLifeOverlay();
  const resolved = resolveSolutionForCustomer(pkg, overlay);
  const preparedModel = new Ontology(resolved.resolvedDocument);
  preparedModel.release = 'rel-personal-140';

  const staticChecks = validateWorkshopViewsAgainstModel(preparedModel, resolved.views);
  assert.equal(staticChecks.length, 1);
  assert.equal(staticChecks[0].passed, true);

  // 1. Happy path: static_check + agent_eval both pass
  const recorded = [];
  const res = await attestPreparedWorkshopUpgrade({
    bundles: {
      async candidatePolicies() {
        return [
          { policy: 'personal-life-release-gate-v1', evaluatorKind: 'static_check' },
          { policy: 'personal-life-eval-suite-v1', evaluatorKind: 'agent_eval' },
        ];
      },
      async evaluateGate() {
        return {
          passed: false,
          policies: [
            { policy: 'personal-life-release-gate-v1', status: 'missing' },
            { policy: 'personal-life-eval-suite-v1', status: 'missing' },
          ],
        };
      },
      async recordEvaluation(_actor, _model, payload) {
        recorded.push(payload);
        return { evaluation: payload, bundleState: 'approved' };
      },
    },
    actor: { principal: { owner: 'sonic-personal' } },
    preparedModel,
    bundleDigest: 'b'.repeat(64),
    resolved,
    gatewayUrl: 'http://127.0.0.1:4781',
    token: 'tok-test',
    callService: async (_url, _tok, serviceName) => {
      if (serviceName === 'evaluation_suites') {
        return { suites: [{ id: 'suite-1', name: 'PersonalLife_Archiving_And_Boundary_Suite', revision: 1 }] };
      }
      if (serviceName === 'run_evaluation_suite') {
        return {
          status: 'completed',
          cases: [{ variants: [{ name: 'v1', status: 'passed', error: null }] }],
        };
      }
      throw new Error(`Unexpected service ${serviceName}`);
    },
  });

  assert.equal(res.attestedPolicies.length, 2);
  assert.equal(recorded.length, 2);
  assert.equal(recorded[0].policy, 'personal-life-release-gate-v1');
  assert.equal(recorded[0].evaluatorKind, 'static_check');
  assert.equal(recorded[0].passed, true);
  assert.equal(recorded[1].policy, 'personal-life-eval-suite-v1');
  assert.equal(recorded[1].evaluatorKind, 'agent_eval');
  assert.equal(recorded[1].passed, true);

  // 2. Fail closed when evaluation suite fails
  const failedRecords = [];
  await assert.rejects(
    () =>
      attestPreparedWorkshopUpgrade({
        bundles: {
          async candidatePolicies() {
            return [{ policy: 'personal-life-eval-suite-v1', evaluatorKind: 'agent_eval' }];
          },
          async evaluateGate() {
            return { passed: false, policies: [{ policy: 'personal-life-eval-suite-v1', status: 'missing' }] };
          },
          async recordEvaluation(_actor, _model, payload) {
            failedRecords.push(payload);
          },
        },
        actor: {},
        preparedModel,
        bundleDigest: 'c'.repeat(64),
        resolved,
        gatewayUrl: 'http://127.0.0.1:4781',
        token: 'tok-test',
        callService: async (_url, _tok, serviceName) => {
          if (serviceName === 'evaluation_suites') {
            return { suites: [{ id: 'suite-1', name: 'PersonalLife_Suite', revision: 1 }] };
          }
          return {
            status: 'failed',
            cases: [{ variants: [{ name: 'v1', status: 'failed', error: 'boom' }] }],
          };
        },
      }),
    /Evaluation suite gate failed/,
  );
  assert.equal(failedRecords.length, 1);
  assert.equal(failedRecords[0].passed, false);

  // 3. Fail closed on human_signoff policy (never fabricate sign-off)
  await assert.rejects(
    () =>
      attestPreparedWorkshopUpgrade({
        bundles: {
          async candidatePolicies() {
            return [{ policy: 'manual-release-signoff', evaluatorKind: 'human_signoff' }];
          },
          async evaluateGate() {
            return { passed: false, policies: [{ policy: 'manual-release-signoff', status: 'missing' }] };
          },
          async recordEvaluation() {
            throw new Error('must not record human_signoff automatically');
          },
        },
        actor: {},
        preparedModel,
        bundleDigest: 'd'.repeat(64),
        resolved,
        gatewayUrl: 'http://127.0.0.1:4781',
        token: 'tok-test',
      }),
    /human_signoff/,
  );
});
