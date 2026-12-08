import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
import {
  inspectExtraSolutions,
  rebindExtraSolutions,
  registerPerOntologyRuntimeIds,
  resolveTargetRuntimeId,
} from './engine-publish.mjs';
import {
  applyPerOntologyRuntimeIds,
  buildHostOntologyRuntimeIds,
  buildOpenInstallationOptions,
  checkExtraSolutionsParity,
  createHealthParityMiddleware,
  loadInstallationWithExtras,
  preserveMultiSolutionEnvLines,
  resolveExpectedRuntimeId,
  resolveExtraParityMode,
  verifyInstallationWithExtras,
} from './resident-host.mjs';
import { waitForGatewayHealth } from './setup-local-resident.mjs';

const deployDir = dirname(fileURLToPath(import.meta.url));
const matrixPath = resolve(deployDir, '../pa/mcp-permissions-matrix.json');
const realMatrix = JSON.parse(readFileSync(matrixPath, 'utf8'));

function sha256Hex(content) {
  return createHash('sha256').update(content).digest('hex');
}

function writeExtraSolutionFixture(dir, { name = 'MondayV2', version = '2.0.0', defDigest = '8'.repeat(64) } = {}) {
  const implPath = join(dir, `${name.toLowerCase()}-impl.mjs`);
  const implCode = `export function register() { return { handlers: new Map(), sources: new Map() }; } // ${name}\n`;
  writeFileSync(implPath, implCode, 'utf8');
  const implSha = sha256Hex(implCode);
  const manifestPath = join(dir, `${name.toLowerCase()}-manifest.json`);
  writeFileSync(
    manifestPath,
    JSON.stringify({
      format: 'ontology-installation-v1',
      definition: `${name.toLowerCase()}.package.json`,
      definitionDigest: defDigest,
      implementation: { file: `${name.toLowerCase()}-impl.mjs`, sha256: implSha },
    }),
    'utf8',
  );
  const installation = {
    model: {
      document: { id: name, version },
      digest: defDigest,
    },
    runtimeId(core) {
      return sha256Hex(`${core}:${implSha}`);
    },
    assemble() {
      return {
        functions: { registered: new Map([[`Run${name}`, () => 'ok']]) },
        sources: { projections: new Map() },
      };
    },
  };
  return { name, implPath, implSha, manifestPath, defDigest, installation };
}

/**
 * In-memory stateful Foundry release + CandidateBundle simulator supporting:
 * - prepare / prepareRollback / activate / active / get / checkBindings / isContractCompatible
 * - candidate_bundles, candidate_bundle_evaluations, bundle_evaluation_policy
 * - resource_grants, pipeline_definitions, pipeline_builds
 * - zero-data-loss projection reuse enforcement & retired release transitions
 */
function createStatefulFoundrySim({
  initialHostRuntimeId = 'rt-old-1111111111111111111111111111111111111111111111111111111111',
  ontologyId = 'MondayV2',
  org = 'monday',
  publisher = 'monday-operator',
  defDigest = '8'.repeat(64),
  projection = '3eadad01-06a9-412f-abbd-0755b904f1be',
  requiredPolicies = [{ policy: 'monday_v2_static_check', evaluatorKind: 'static_check' }],
  perOntologyRuntimeIds = null,
} = {}) {
  const initialReleaseId = 'rel-initial-aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa';
  const initialRuntime = perOntologyRuntimeIds?.get(ontologyId) ?? initialHostRuntimeId;

  const state = {
    schema: 'eigos_v030',
    releases: new Map([
      [
        initialReleaseId,
        {
          release: initialReleaseId,
          document: { id: ontologyId, version: '2.0.0' },
          digest: defDigest,
          runtimeId: initialRuntime,
          projection,
          state: 'active',
          preparedFrom: null,
        },
      ],
    ]),
    activeByOntology: new Map([[ontologyId, initialReleaseId]]),
    bundlePolicies: new Map([[ontologyId, requiredPolicies]]),
    bundles: [
      {
        bundle_digest: 'bundle-initial-0001',
        sequence: 1,
        owner: `org:${org}`,
        ontology: ontologyId,
        name: 'monday-v2-initial',
        ontology_release: initialReleaseId,
        state: 'approved',
        created_by: publisher,
        manifest: {
          pipelines: {
            'domain.Experiment': {
              pipelineId: '11111111-1111-4111-8111-111111111111',
              version: '1.0.0',
              definitionDigest: 'p'.repeat(64),
              buildId: '22222222-2222-4222-8222-222222222222',
            },
          },
          componentDigests: {},
        },
      },
    ],
    evaluations: [],
    grants: [
      { subject: publisher, resource: ontologyId, permission: 'manage_definition' },
      { subject: publisher, resource: ontologyId, permission: 'edit_definition' },
      { subject: publisher, resource: ontologyId, permission: 'view_definition' },
    ],
    pipelines: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        owner: `org:${org}`,
        ontology: ontologyId,
        name: 'domain.Experiment',
        version: '1.0.0',
        definition_digest: 'p'.repeat(64),
      },
    ],
    pipelineBuilds: [
      {
        id: '22222222-2222-4222-8222-222222222222',
        pipeline_id: '11111111-1111-4111-8111-111111111111',
        owner: `org:${org}`,
        ontology: ontologyId,
        state: 'succeeded',
      },
    ],
    counters: {
      prepare: 0,
      prepareRollback: 0,
      activate: 0,
      bundleCreate: 0,
      bundleEval: 0,
    },
  };

  function makeDbHandle(hostRuntimeId, scopedRuntimeMap = null) {
    const perOntStore = scopedRuntimeMap ? new Map(scopedRuntimeMap) : null;
    const db = {
      schema: state.schema,
      runtimeId: hostRuntimeId,
      ...(perOntStore
        ? {
            runtimeIdForOntology(ont) {
              if (!ont) return this.runtimeId;
              return perOntStore.get(ont) ?? this.runtimeId;
            },
            setOntologyRuntimeId(ont, rt) {
              perOntStore.set(ont, rt);
            },
            registerOntologyRuntimeIds(map) {
              for (const [ont, rt] of Object.entries(map ?? {})) {
                perOntStore.set(ont, rt);
              }
            },
            setOntologyImplementationDigest(ont, implSha, core) {
              perOntStore.set(ont, sha256Hex(`${core}:${implSha ?? 'null'}`));
            },
          }
        : {}),
      async query(sql, params = []) {
        const normalized = sql.replace(/\s+/g, ' ').trim();
        if (normalized.includes('FROM eigos_v030.candidate_bundles')) {
          const ont = params[0];
          const rows = state.bundles
            .filter(b => b.ontology === ont && b.state !== 'superseded')
            .sort((a, b) => b.sequence - a.sequence);
          return { rows: rows.slice(0, 1) };
        }
        if (normalized.includes('FROM eigos_v030.resource_grants')) {
          const ont = params[0];
          const bySub = new Map();
          for (const g of state.grants) {
            if (g.resource !== ont) continue;
            if (!['manage_definition', 'edit_definition'].includes(g.permission)) continue;
            if (!bySub.has(g.subject)) bySub.set(g.subject, new Set());
            bySub.get(g.subject).add(g.permission);
          }
          const rows = [...bySub.entries()].map(([subject, perms]) => ({
            subject,
            perms: [...perms],
          }));
          return { rows };
        }
        if (normalized.includes('FROM eigos_v030.bundle_evaluation_policy')) {
          const ont = params[0];
          const pols = state.bundlePolicies.get(ont);
          return { rows: pols ? [{ required_policies: pols }] : [] };
        }
        if (normalized.includes('FROM eigos_v030.pipeline_definitions') && normalized.includes('SELECT id, name')) {
          const [owner, ont] = params;
          return {
            rows: state.pipelines.filter(p => p.owner === owner && p.ontology === ont),
          };
        }
        if (normalized.includes('FROM eigos_v030.pipeline_builds')) {
          const [pid, owner, ont] = params;
          return {
            rows: state.pipelineBuilds.filter(
              b => b.pipeline_id === pid && b.owner === owner && b.ontology === ont && b.state === 'succeeded',
            ),
          };
        }
        return { rows: [] };
      },
    };
    if (perOntStore) {
      Object.defineProperty(db, 'ontologyRuntimeIds', {
        enumerable: true,
        get() {
          return Object.freeze(Object.fromEntries([...perOntStore.entries()].sort()));
        },
      });
    }
    return db;
  }

  class FakeAccess {
    constructor(principal, actorOwner) {
      this.principal = principal;
      this.actorOwner = actorOwner;
    }
    static async load(_db, principal) {
      return new FakeAccess({ ...principal }, principal.owner);
    }
    forOrganization(orgId) {
      return new FakeAccess({ ...this.principal, owner: `org:${orgId}`, actorOwner: this.actorOwner }, this.actorOwner);
    }
    require(resource, permission) {
      const has = state.grants.some(
        g => g.subject === this.actorOwner && g.resource === resource && g.permission === permission,
      );
      if (!has) {
        throw new Error(`PermissionDenied: ${this.actorOwner} lacks ${permission} on ${resource}`);
      }
    }
  }

  class FakeCandidateBundles {
    constructor(db) {
      this.db = db;
    }
    async create(access, model, payload) {
      state.counters.bundleCreate += 1;
      assert.equal(payload.ontologyRelease, model.release);
      assert.equal(access.principal.owner, `org:${org}`);
      const bundleDigest = sha256Hex(`bundle:${model.release}:${state.bundles.length + 1}`);
      const row = {
        bundle_digest: bundleDigest,
        sequence: state.bundles.length + 1,
        owner: access.principal.owner,
        ontology: model.document.id,
        name: payload.name,
        ontology_release: payload.ontologyRelease,
        state: 'draft',
        created_by: access.actorOwner,
        manifest: {
          pipelines: payload.pipelines ?? {},
          componentDigests: payload.componentDigests ?? {},
        },
      };
      state.bundles.push(row);
      return { bundleDigest, ...row };
    }
    async recordEvaluation(access, model, payload) {
      state.counters.bundleEval += 1;
      assert.equal(payload.passed, true);
      const bundle = state.bundles.find(b => b.bundle_digest === payload.bundleDigest);
      assert.ok(bundle, `Candidate bundle ${payload.bundleDigest} must exist`);
      bundle.state = 'approved';
      state.evaluations.push({
        bundleDigest: payload.bundleDigest,
        ontology: model.document.id,
        owner: access.principal.owner,
        recordedBy: access.actorOwner,
        policy: payload.policy,
        evaluatorKind: payload.evaluatorKind,
        passed: payload.passed,
        checks: payload.checks,
        summary: payload.summary,
      });
      return { id: `eval-${state.evaluations.length}` };
    }
  }

  function createMetadata(db, ontId) {
    const expectedRuntimeFor = ont =>
      typeof db.runtimeIdForOntology === 'function'
        ? db.runtimeIdForOntology(ont)
        : typeof db.runtimeIdFor === 'function'
          ? db.runtimeIdFor(ont)
          : db.runtimeId;
    return {
      async active() {
        const relId = state.activeByOntology.get(ontId);
        if (!relId) throw new Error(`Published Ontology ${ontId} is unavailable`);
        return { ...state.releases.get(relId) };
      },
      async get(relId) {
        const r = state.releases.get(relId);
        if (!r) throw new Error(`Release ${relId} not found`);
        return { ...r };
      },
      isContractCompatible(model, caps) {
        return Boolean(model && caps?.functions?.registered);
      },
      checkBindings(model, caps, options) {
        const rtMismatch = !options?.allowCompatibleRuntime && model.runtimeId !== expectedRuntimeFor(ontId);
        if (rtMismatch || !this.isContractCompatible(model, caps)) {
          throw new Error('The publication does not match this runtime implementation');
        }
      },
      async prepare(doc, _caps, access, _t, _pt, opts) {
        state.counters.prepare += 1;
        access.require(doc.id, 'edit_definition');
        assert.equal(opts?.stageCandidate, false, 'Rebind prepare must use stageCandidate: false for in-place reuse');
        const current = await this.active();
        const rt = expectedRuntimeFor(doc.id);
        const relId = sha256Hex(`prepared:${doc.id}:${rt}:${current.release}:${state.counters.prepare}`);
        const rec = {
          release: relId,
          document: structuredClone(doc),
          digest: defDigest,
          runtimeId: rt,
          projection: current.projection,
          state: 'prepared',
          preparedFrom: current.release,
        };
        state.releases.set(relId, rec);
        return { ...rec };
      },
      async prepareRollback(targetReleaseId, _caps, access, _t, _pt, opts) {
        state.counters.prepareRollback += 1;
        access.require(ontId, 'manage_definition');
        assert.equal(opts?.online, true);
        const target = state.releases.get(targetReleaseId);
        assert.ok(target, `Target rollback release ${targetReleaseId} must exist`);
        assert.equal(target.state, 'retired', 'Rollback requires a previously active retired release');
        const current = await this.active();
        const rt = expectedRuntimeFor(ontId);
        const relId = sha256Hex(`rollback:${ontId}:${rt}:${targetReleaseId}:${state.counters.prepareRollback}`);
        const rec = {
          release: relId,
          document: structuredClone(target.document),
          digest: target.digest,
          runtimeId: rt,
          projection: current.projection,
          state: 'prepared',
          preparedFrom: current.release,
        };
        state.releases.set(relId, rec);
        return { ...rec };
      },
      async activate(releaseId, caps, access, _tx, opts) {
        state.counters.activate += 1;
        access.require(ontId, 'manage_definition');
        assert.equal(opts?.online, true);
        const prepared = state.releases.get(releaseId);
        assert.ok(prepared, `Prepared release ${releaseId} must exist`);
        const current = await this.active();
        assert.equal(prepared.state, 'prepared', 'Can only activate a prepared release');
        assert.equal(prepared.preparedFrom, current.release, 'Prepared release must be based on current active');
        this.checkBindings(prepared, caps);

        // Enforce bundle_evaluation_policy gate identically to real Foundry
        const reqPolicies = state.bundlePolicies.get(ontId) ?? [];
        if (reqPolicies.length > 0) {
          const bundle = [...state.bundles]
            .reverse()
            .find(b => b.ontology === ontId && b.ontology_release === releaseId && b.state !== 'superseded');
          assert.ok(bundle, `Bundle evaluation gate blocked activation: no candidate bundle for ${releaseId}`);
          for (const req of reqPolicies) {
            const evalRec = [...state.evaluations]
              .reverse()
              .find(
                e =>
                  e.bundleDigest === bundle.bundle_digest &&
                  e.policy === req.policy &&
                  e.passed === true &&
                  (!req.evaluatorKind || e.evaluatorKind === req.evaluatorKind),
              );
            assert.ok(evalRec, `Bundle evaluation gate blocked activation: missing passing attestation for ${req.policy}`);
          }
        }

        const prevRec = state.releases.get(current.release);
        prevRec.state = 'retired';
        prepared.state = 'active';
        state.activeByOntology.set(ontId, releaseId);
        return { ...prepared };
      },
    };
  }

  return {
    state,
    initialReleaseId,
    makeDbHandle,
    createMetadata,
    Access: FakeAccess,
    CandidateBundles: FakeCandidateBundles,
  };
}

test('rebindExtraSolutions rebinds drifted extra ontology in-place with CandidateBundle attestation and is a true no-op when already bound', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-rebind-idem-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const monday = writeExtraSolutionFixture(dir, { name: 'MondayV2' });
  const env = {
    MDN_EXTRA_SOLUTION_IMPLEMENTATIONS: JSON.stringify([
      {
        name: monday.name,
        manifest: monday.manifestPath,
        path: monday.implPath,
        sha256: monday.implSha,
      },
    ]),
  };

  const oldRt = 'rt-engine-0171-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const newRt = 'rt-engine-0180-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const sim = createStatefulFoundrySim({
    initialHostRuntimeId: oldRt,
    defDigest: monday.defDigest,
  });

  const newDb = sim.makeDbHandle(newRt);
  const loadInstallation = async p => {
    assert.equal(p, monday.manifestPath);
    return monday.installation;
  };

  // Before rebind: inspectExtraSolutions detects drift
  const beforeInspect = await inspectExtraSolutions({
    db: newDb,
    env,
    primaryOntologyId: 'MDNCompany',
    loadInstallation,
    createMetadata: sim.createMetadata,
    matrix: realMatrix,
  });
  assert.equal(beforeInspect.count, 1);
  assert.equal(beforeInspect.allAligned, false);
  assert.equal(beforeInspect.items[0].runtimeIdMatch, false);
  assert.equal(beforeInspect.items[0].actionReady, false);
  assert.equal(beforeInspect.items[0].org, 'monday');
  assert.equal(beforeInspect.items[0].publisher, 'monday-operator');

  // Run 1: drifted -> prepares in-place (same projection), attests CandidateBundle, activates
  const run1 = await rebindExtraSolutions({
    db: newDb,
    env,
    engineDir: '/opt/foundry/foundry-0.18.0',
    primaryOntologyId: 'MDNCompany',
    loadInstallation,
    createMetadata: sim.createMetadata,
    Access: sim.Access,
    CandidateBundles: sim.CandidateBundles,
    matrix: realMatrix,
  });
  assert.equal(run1.ok, true);
  assert.equal(run1.changedCount, 1);
  assert.equal(run1.results[0].action, 'rebound');
  assert.equal(run1.results[0].changed, true);
  assert.equal(run1.results[0].org, 'monday');
  assert.equal(run1.results[0].publisher, 'monday-operator');
  assert.equal(run1.results[0].runtimeId, newRt);
  assert.equal(run1.results[0].targetRuntimeId, newRt);
  assert.equal(run1.results[0].projectionPreserved, true);
  assert.equal(run1.results[0].actionReady, true);
  assert.ok(run1.results[0].bundleDigest);
  assert.deepEqual(run1.results[0].attestedPolicies, ['monday_v2_static_check']);
  assert.equal(sim.state.counters.prepare, 1);
  assert.equal(sim.state.counters.activate, 1);
  assert.equal(sim.state.counters.bundleCreate, 1);
  assert.equal(sim.state.counters.bundleEval, 1);

  // Run 2: already bound -> TRUE IDEMPOTENT NO-OP (zero writes!)
  const run2 = await rebindExtraSolutions({
    db: newDb,
    env,
    engineDir: '/opt/foundry/foundry-0.18.0',
    primaryOntologyId: 'MDNCompany',
    loadInstallation,
    createMetadata: sim.createMetadata,
    Access: sim.Access,
    CandidateBundles: sim.CandidateBundles,
    matrix: realMatrix,
  });
  assert.equal(run2.ok, true);
  assert.equal(run2.changedCount, 0);
  assert.equal(run2.results[0].action, 'noop');
  assert.equal(run2.results[0].changed, false);
  assert.equal(run2.results[0].release, run1.results[0].release);
  assert.equal(run2.results[0].actionReady, true);
  assert.equal(sim.state.counters.prepare, 1, 'Idempotent no-op must NOT call prepare');
  assert.equal(sim.state.counters.activate, 1, 'Idempotent no-op must NOT call activate');
  assert.equal(sim.state.counters.bundleCreate, 1, 'Idempotent no-op must NOT create CandidateBundle');
  assert.equal(sim.state.counters.bundleEval, 1, 'Idempotent no-op must NOT record evaluation');
});

test('rebindExtraSolutions supports forward-compatible per-ontology runtimeId and fails closed on non-static required policies', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-rebind-per-ont-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const monday = writeExtraSolutionFixture(dir, { name: 'MondayV2' });
  const env = {
    MDN_EXTRA_SOLUTION_IMPLEMENTATIONS: JSON.stringify([
      { name: monday.name, manifest: monday.manifestPath, path: monday.implPath, sha256: monday.implSha },
    ]),
  };

  const hostRt = 'rt-host-mdncompany-ccccccccccccccccccccccccccccccccccccccccccccccc';
  const mondayPerOntRt = 'rt-per-ont-mondayv2-ddddddddddddddddddddddddddddddddddddddddddddd';
  const sim = createStatefulFoundrySim({
    initialHostRuntimeId: 'rt-old-0000000000000000000000000000000000000000000000000000000000',
    defDigest: monday.defDigest,
  });

  // Future Foundry engine DB with per-ontology runtimeIdFor()
  const perOntDb = sim.makeDbHandle(hostRt, new Map([['MondayV2', mondayPerOntRt]]));
  assert.equal(resolveTargetRuntimeId(perOntDb, 'MondayV2'), mondayPerOntRt);
  assert.equal(resolveTargetRuntimeId(perOntDb, 'MDNCompany'), hostRt);

  const res = await rebindExtraSolutions({
    db: perOntDb,
    env,
    primaryOntologyId: 'MDNCompany',
    loadInstallation: async () => monday.installation,
    createMetadata: sim.createMetadata,
    Access: sim.Access,
    CandidateBundles: sim.CandidateBundles,
  });
  assert.equal(res.ok, true);
  assert.equal(res.results[0].runtimeId, mondayPerOntRt);
  assert.equal(res.results[0].targetRuntimeId, mondayPerOntRt);

  // Non-static required policy (human_signoff) must fail closed rather than forging attestation
  sim.state.bundlePolicies.set('MondayV2', [
    { policy: 'manual-signoff', evaluatorKind: 'human_signoff' },
  ]);
  const driftedDb = sim.makeDbHandle('rt-another-eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee');
  await assert.rejects(
    rebindExtraSolutions({
      db: driftedDb,
      env,
      primaryOntologyId: 'MDNCompany',
      loadInstallation: async () => monday.installation,
      createMetadata: sim.createMetadata,
      Access: sim.Access,
      CandidateBundles: sim.CandidateBundles,
    }),
    /cannot be auto-attested/,
  );
});

test('rebindExtraSolutions rollbackPlan restores extra ontology symmetrically back to pre-upgrade runtimeId and is idempotent', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-rebind-rollback-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const monday = writeExtraSolutionFixture(dir, { name: 'MondayV2' });
  const env = {
    MDN_EXTRA_SOLUTION_IMPLEMENTATIONS: JSON.stringify([
      { name: monday.name, manifest: monday.manifestPath, path: monday.implPath, sha256: monday.implSha },
    ]),
  };

  const oldRt = 'rt-engine-old-1111111111111111111111111111111111111111111111111111';
  const newRt = 'rt-engine-new-2222222222222222222222222222222222222222222222222222';
  const sim = createStatefulFoundrySim({
    initialHostRuntimeId: oldRt,
    defDigest: monday.defDigest,
  });

  const oldDb = sim.makeDbHandle(oldRt);
  const newDb = sim.makeDbHandle(newRt);
  const loadInstallation = async () => monday.installation;

  // Step 1: Preflight snapshot under old engine (before upgrade)
  const snapshotBefore = await inspectExtraSolutions({
    db: oldDb,
    env,
    primaryOntologyId: 'MDNCompany',
    loadInstallation,
    createMetadata: sim.createMetadata,
  });
  assert.equal(snapshotBefore.allAligned, true);
  assert.equal(snapshotBefore.items[0].release, sim.initialReleaseId);

  // Step 2: Forward rebind under new engine
  const rebound = await rebindExtraSolutions({
    db: newDb,
    env,
    engineDir: '/opt/foundry/new',
    primaryOntologyId: 'MDNCompany',
    loadInstallation,
    createMetadata: sim.createMetadata,
    Access: sim.Access,
    CandidateBundles: sim.CandidateBundles,
  });
  assert.equal(rebound.ok, true);
  assert.equal(rebound.results[0].action, 'rebound');
  assert.equal(rebound.results[0].runtimeId, newRt);
  const upgradedRelease = rebound.results[0].release;
  assert.notEqual(upgradedRelease, sim.initialReleaseId);

  // Step 3: Upgrade fails downstream -> rollback runs under oldDb using pre-upgrade snapshot!
  const rolledBack = await rebindExtraSolutions({
    db: oldDb,
    env,
    engineDir: '/opt/foundry/old',
    primaryOntologyId: 'MDNCompany',
    loadInstallation,
    createMetadata: sim.createMetadata,
    Access: sim.Access,
    CandidateBundles: sim.CandidateBundles,
    rollbackPlan: snapshotBefore,
  });
  assert.equal(rolledBack.ok, true);
  assert.equal(rolledBack.mode, 'rollback');
  assert.equal(rolledBack.changedCount, 1);
  assert.equal(rolledBack.results[0].action, 'rolled_back');
  assert.equal(rolledBack.results[0].previousRelease, upgradedRelease);
  assert.equal(rolledBack.results[0].targetPriorRelease, sim.initialReleaseId);
  assert.equal(rolledBack.results[0].runtimeId, oldRt);
  assert.equal(rolledBack.results[0].targetRuntimeId, oldRt);
  assert.equal(rolledBack.results[0].projectionPreserved, true);
  assert.equal(rolledBack.results[0].actionReady, true);
  assert.equal(sim.state.counters.prepareRollback, 1);

  // Verify oldDb inspection is now 100% aligned again!
  const postRollbackInspect = await inspectExtraSolutions({
    db: oldDb,
    env,
    primaryOntologyId: 'MDNCompany',
    loadInstallation,
    createMetadata: sim.createMetadata,
  });
  assert.equal(postRollbackInspect.allAligned, true);
  assert.equal(postRollbackInspect.items[0].runtimeId, oldRt);
  assert.equal(postRollbackInspect.items[0].actionReady, true);

  // Also test rollback when extra was NEVER modified (upgrade failed before rebind-extras) -> clean no-op
  const simUnchanged = createStatefulFoundrySim({
    initialHostRuntimeId: oldRt,
    defDigest: monday.defDigest,
  });
  const oldDbUnchanged = simUnchanged.makeDbHandle(oldRt);
  const snapUnchanged = await inspectExtraSolutions({
    db: oldDbUnchanged,
    env,
    primaryOntologyId: 'MDNCompany',
    loadInstallation,
    createMetadata: simUnchanged.createMetadata,
  });
  const noopRollback = await rebindExtraSolutions({
    db: oldDbUnchanged,
    env,
    primaryOntologyId: 'MDNCompany',
    loadInstallation,
    createMetadata: simUnchanged.createMetadata,
    Access: simUnchanged.Access,
    CandidateBundles: simUnchanged.CandidateBundles,
    rollbackPlan: snapUnchanged,
  });
  assert.equal(noopRollback.ok, true);
  assert.equal(noopRollback.changedCount, 0);
  assert.equal(noopRollback.results[0].action, 'noop');
  assert.equal(simUnchanged.state.counters.prepareRollback, 0);
});

test('upgrade-engine.sh executes rebind-extras on success AND invokes rollback + rollback-extras on failure', async t => {
  const root = mkdtempSync(join(tmpdir(), 'forge-upgrade-sh-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const oldEngine = join(root, 'engine-old');
  const newEngine = join(root, 'engine-new');
  const homeDir = join(root, 'home');
  const stageDir = join(root, 'stage');
  const binDir = join(root, 'bin');
  const procDir = join(root, 'procedure');
  mkdirSync(oldEngine, { recursive: true });
  mkdirSync(newEngine, { recursive: true });
  mkdirSync(join(homeDir, 'installation'), { recursive: true });
  mkdirSync(join(stageDir, 'original'), { recursive: true });
  mkdirSync(binDir, { recursive: true });
  mkdirSync(procDir, { recursive: true });

  writeFileSync(join(oldEngine, 'implementation.json'), JSON.stringify({ digest: '1'.repeat(64) }));
  writeFileSync(join(newEngine, 'implementation.json'), JSON.stringify({ digest: '2'.repeat(64) }));
  writeFileSync(join(homeDir, 'installation', 'installation.json'), '{}');

  const origEnv = `MDN_FOUNDRY_ENGINE_DIR=${oldEngine}\nFOUNDRY_PG_SCHEMA=eigos_v030\n`;
  writeFileSync(join(homeDir, 'env'), origEnv);
  writeFileSync(join(stageDir, 'original', 'env'), origEnv);

  // Copy real upgrade-engine.sh into procDir alongside a stateful stub engine-publish.mjs
  const upgradeSh = join(procDir, 'upgrade-engine.sh');
  writeFileSync(upgradeSh, readFileSync(join(deployDir, 'upgrade-engine.sh'), 'utf8'));
  chmodSync(upgradeSh, 0o755);

  const stateFile = join(root, 'sim-state.json');
  const callLogFile = join(root, 'calls.log');
  writeFileSync(
    stateFile,
    JSON.stringify({
      primaryRelease: 'rel-primary-old',
      primaryRuntime: 'old',
      extraRelease: 'rel-monday-old',
      extraRuntime: 'old',
    }),
  );

  // Stub engine-publish.mjs that tracks calls & mutates sim-state.json
  writeFileSync(
    join(procDir, 'engine-publish.mjs'),
    `import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const [kind, eng, mode, _manifest, arg5, arg6] = process.argv.slice(2);
const statePath = process.env.SIM_STATE_FILE;
const logPath = process.env.SIM_LOG_FILE;
const which = eng.endsWith('engine-new') ? 'new' : 'old';
appendFileSync(logPath, JSON.stringify({ kind, which, mode, arg5, arg6 }) + '\\n');
const st = JSON.parse(readFileSync(statePath, 'utf8'));
const save = () => writeFileSync(statePath, JSON.stringify(st));

if (mode === 'status') {
  console.log(JSON.stringify({
    engine: which,
    release: st.primaryRelease,
    version: '0.7.2',
    definitionMatchesManifest: true,
    currentRuntimeMatches: st.primaryRuntime === which,
    effects: [],
    mayPublish: true,
  }));
} else if (mode === 'status-extras') {
  const aligned = st.extraRuntime === which;
  console.log(JSON.stringify({
    engine: which,
    count: 1,
    allAligned: aligned,
    items: [{
      ontology: 'MondayV2',
      org: 'monday',
      release: st.extraRelease,
      runtimeId: 'rt-' + st.extraRuntime,
      targetRuntimeId: 'rt-' + which,
      runtimeIdMatch: aligned,
      definitionMatchesManifest: true,
      actionReady: aligned,
      projection: 'proj-1',
    }],
  }));
} else if (mode === 'upgrade-storage') {
  console.log(JSON.stringify({ engine: which, mode: 'online', applied: [], skipped: 0 }));
} else if (mode === 'activate') {
  st.primaryRelease = 'rel-primary-' + which;
  st.primaryRuntime = which;
  save();
  console.log(JSON.stringify({ engine: which, release: st.primaryRelease, previous: arg5, version: '0.7.2' }));
} else if (mode === 'rollback') {
  st.primaryRelease = 'rel-primary-rb-' + which;
  st.primaryRuntime = which;
  save();
  console.log(JSON.stringify({ engine: which, release: st.primaryRelease, restoredFrom: arg6, version: '0.7.2' }));
} else if (mode === 'rebind-extras') {
  st.extraRelease = 'rel-monday-' + which;
  st.extraRuntime = which;
  save();
  console.log(JSON.stringify({ ok: true, mode: 'rebind', count: 1, changedCount: 1, results: [{ ontology: 'MondayV2', action: 'rebound', release: st.extraRelease, runtimeIdMatch: true, actionReady: true }] }));
} else if (mode === 'rollback-extras') {
  const plan = JSON.parse(readFileSync(arg5, 'utf8'));
  st.extraRelease = 'rel-monday-rb-' + which;
  st.extraRuntime = which;
  save();
  console.log(JSON.stringify({ ok: true, mode: 'rollback', count: 1, changedCount: 1, restoredPlanCount: plan.items.length, results: [{ ontology: 'MondayV2', action: 'rolled_back', targetPriorRelease: plan.items[0].release, release: st.extraRelease, runtimeIdMatch: true, actionReady: true }] }));
}
`,
  );

  // Start tiny local HTTP server for /health so upgrade-engine.sh uses real curl + jq!
  let failNewHealth = false;
  const healthServer = http.createServer((_req, res) => {
    const st = JSON.parse(readFileSync(stateFile, 'utf8'));
    if (failNewHealth && st.primaryRuntime === 'new') {
      res.statusCode = 503;
      res.end(JSON.stringify({ status: 'error' }));
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        status: 'ok',
        ontologyRelease: st.primaryRelease,
        extraSolutions: [
          {
            org: 'monday',
            ontology: 'MondayV2',
            activeReleaseId: st.extraRelease,
            runtimeIdMatch: st.extraRuntime === st.primaryRuntime,
            actionReady: st.extraRuntime === st.primaryRuntime,
          },
        ],
        extraSolutionsParity: {
          ok: st.extraRuntime === st.primaryRuntime,
          count: 1,
          driftedCount: st.extraRuntime === st.primaryRuntime ? 0 : 1,
        },
      }),
    );
  });
  await new Promise(r => healthServer.listen(0, '127.0.0.1', r));
  t.after(() => healthServer.close());
  const { port } = healthServer.address();

  const baseExecEnv = {
    ...process.env,
    NODE_BIN: process.execPath,
    MDN_COMPANY_HOME: homeDir,
    MDN_COMPANY_PORT: String(port),
    UPGRADE_ENGINE_SKIP_LAUNCHD: '1',
    UPGRADE_ENGINE_HEALTH_ATTEMPTS: '3',
    UPGRADE_ENGINE_HEALTH_SLEEP: '0.1',
    SIM_STATE_FILE: stateFile,
    SIM_LOG_FILE: callLogFile,
  };

  // Case A: Happy-path upgrade succeeds and rebinds extras
  const { stdout: okOut } = await execFileAsync('bash', [upgradeSh, 'company', stageDir, newEngine], {
    env: baseExecEnv,
    encoding: 'utf8',
  });
  assert.match(okOut, /rebind-extras:/);
  assert.match(okOut, /with all extra solutions aligned/);
  const callsOk = readFileSync(callLogFile, 'utf8')
    .trim()
    .split('\n')
    .map(l => JSON.parse(l));
  assert.deepEqual(
    callsOk.map(c => `${c.which}:${c.mode}`),
    [
      'old:status',
      'old:status-extras',
      'new:status',
      'new:upgrade-storage',
      'new:activate',
      'new:rebind-extras',
      'new:status',
      'new:status-extras',
    ],
  );
  assert.equal(readFileSync(join(stageDir, 'deployed-release'), 'utf8').trim(), 'rel-primary-new');
  assert.equal(JSON.parse(readFileSync(join(stageDir, 'extras-before.json'), 'utf8')).items[0].release, 'rel-monday-old');
  assert.equal(JSON.parse(readFileSync(join(stageDir, 'extras-after.json'), 'utf8')).allAligned, true);

  // Case B: Failed upgrade (new engine /health fails) -> rollback restores env, primary, AND MondayV2 extras!
  writeFileSync(join(homeDir, 'env'), origEnv);
  writeFileSync(join(stageDir, 'original', 'env'), origEnv);
  writeFileSync(callLogFile, '');
  writeFileSync(
    stateFile,
    JSON.stringify({
      primaryRelease: 'rel-primary-old',
      primaryRuntime: 'old',
      extraRelease: 'rel-monday-old',
      extraRuntime: 'old',
    }),
  );
  failNewHealth = true;

  let failedRc = 0;
  let rbStdout = '';
  let rbStderr = '';
  try {
    await execFileAsync('bash', [upgradeSh, 'company', stageDir, newEngine], {
      env: baseExecEnv,
      encoding: 'utf8',
    });
  } catch (err) {
    failedRc = err.code ?? 1;
    rbStdout = err.stdout ?? '';
    rbStderr = err.stderr ?? '';
  }
  assert.notEqual(failedRc, 0, 'Failed health check must exit non-zero');
  assert.match(rbStdout, /rollback-extras:/);
  assert.match(rbStdout, /Previous engine and extra solutions restored/);
  assert.match(rbStderr, /Upgrade failed/);

  // Verify env file restored to oldEngine AND both primary + extra ontology rolled back to old engine!
  assert.equal(readFileSync(join(homeDir, 'env'), 'utf8'), origEnv);
  const finalState = JSON.parse(readFileSync(stateFile, 'utf8'));
  assert.equal(finalState.primaryRuntime, 'old');
  assert.equal(finalState.extraRuntime, 'old');
  const callsRb = readFileSync(callLogFile, 'utf8')
    .trim()
    .split('\n')
    .map(l => JSON.parse(l));
  assert.deepEqual(
    callsRb.map(c => `${c.which}:${c.mode}`),
    [
      'old:status',
      'old:status-extras',
      'new:status',
      'new:upgrade-storage',
      'new:activate',
      'new:rebind-extras',
      'old:status',
      'old:rollback',
      'old:rollback-extras',
    ],
  );
});

test('resident-host startup parity (warn vs strict/verify) and /health parity middleware detect drift and reflect live alignment', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-host-parity-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const monday = writeExtraSolutionFixture(dir, { name: 'MondayV2' });
  const baseInst = {
    model: { document: { id: 'MDNCompany', version: '0.7.2' }, digest: 'f'.repeat(64) },
    runtimeId: core => sha256Hex(`${core}:base`),
    assemble: () => ({
      functions: { registered: new Map([['GetExecutiveOverview', () => 'ok']]) },
      sources: { projections: new Map() },
    }),
  };

  const merged = await loadInstallationWithExtras(
    '/tmp/base-manifest.json',
    async p => (p === '/tmp/base-manifest.json' ? baseInst : monday.installation),
    {
      MDN_EXTRA_SOLUTION_IMPLEMENTATIONS: JSON.stringify([
        { name: monday.name, manifest: monday.manifestPath, path: monday.implPath, sha256: monday.implSha },
      ]),
    },
  );
  assert.deepEqual(merged.extraSolutions, ['MondayV2']);
  assert.equal(merged.extraSolutionDetails.length, 1);
  assert.equal(typeof merged.ontologyRuntimeIds, 'function');
  assert.equal(typeof merged.runtimeIdFor, 'function');

  // Verify per-ontology runtimeId passthrough works when engine supports it and is no-op otherwise
  const legacyDb = { runtimeId: 'rt-host-new', schema: 'eigos_v030' };
  assert.equal(applyPerOntologyRuntimeIds(legacyDb, merged, 'core-digest-1'), false);
  assert.equal(resolveExpectedRuntimeId(legacyDb, 'MondayV2'), 'rt-host-new');

  const perOntMap = new Map();
  const futureDb = {
    runtimeId: 'rt-host-new',
    ontologyRuntimeIds: perOntMap,
    runtimeIdFor: ont => perOntMap.get(ont) ?? 'rt-host-new',
    setOntologyRuntimeId: (ont, rt) => perOntMap.set(ont, rt),
  };
  assert.equal(applyPerOntologyRuntimeIds(futureDb, merged, 'core-digest-1'), true);
  assert.equal(resolveExpectedRuntimeId(futureDb, 'MondayV2'), monday.installation.runtimeId('core-digest-1'));

  // Verify parity mode resolution (recovery-safe warn default, strict when configured or verify mode)
  assert.equal(resolveExtraParityMode({}), 'warn');
  assert.equal(resolveExtraParityMode({ MDN_EXTRA_SOLUTIONS_PARITY_MODE: 'strict' }), 'strict');
  assert.equal(resolveExtraParityMode({ MDN_EXTRA_SOLUTIONS_PARITY_MODE: 'strict', MDN_RECOVERY_MODE: 'true' }), 'warn');
  assert.equal(resolveExtraParityMode({ MDN_RECOVERY_MODE: 'true' }, { cliMode: 'verify' }), 'strict');

  // Verify preserveMultiSolutionEnvLines keeps MDN_EXTRA_SOLUTIONS_PARITY_MODE
  assert.deepEqual(
    preserveMultiSolutionEnvLines({ MDN_EXTRA_SOLUTIONS_PARITY_MODE: 'strict' }, {}),
    ['MDN_EXTRA_SOLUTIONS_PARITY_MODE=strict'],
  );

  // Set up stateful drifted -> aligned scenario
  let mondayActiveRuntimeId = 'rt-stale-monday-0000000000000000000000000000000000000000000000000';
  const expectedHostRt = 'rt-current-host-9999999999999999999999999999999999999999999999999';
  const db = { runtimeId: expectedHostRt, schema: 'eigos_v030' };
  const capabilities = merged.assemble(db);

  const createMetadata = (_db, ontId) => ({
    async active() {
      assert.equal(ontId, 'MondayV2');
      return {
        release: 'rel-monday-active-1234',
        digest: monday.defDigest,
        runtimeId: mondayActiveRuntimeId,
        document: { id: 'MondayV2', version: '2.0.0' },
      };
    },
    isContractCompatible: () => true,
  });

  // 1. Startup parity check in 'warn' mode: logs CRITICAL drift unmistakably without bricking recovery
  const loggedErrors = [];
  const warnParity = await verifyInstallationWithExtras({
    installation: merged,
    metadata: {},
    capabilities,
    db,
    createMetadata,
    checkInstallation: async () => {},
    matrix: realMatrix,
    parityMode: 'warn',
    role: 'gateway',
    logger: { error: msg => loggedErrors.push(JSON.parse(msg)) },
  });
  assert.equal(warnParity.ok, false);
  assert.equal(warnParity.driftedCount, 1);
  assert.equal(loggedErrors.length, 1);
  assert.equal(loggedErrors[0].event, 'extra_solutions_runtime_drift');
  assert.equal(loggedErrors[0].severity, 'CRITICAL');
  assert.deepEqual(loggedErrors[0].driftedOntologies, ['MondayV2']);

  // 2. Startup parity check in 'strict' mode (verify / strict env): fails closed with clear error!
  await assert.rejects(
    verifyInstallationWithExtras({
      installation: merged,
      metadata: {},
      capabilities,
      db,
      createMetadata,
      checkInstallation: async () => {},
      matrix: realMatrix,
      parityMode: 'strict',
      role: 'verify',
      logger: { error: () => {} },
    }),
    /MondayV2.*activeRuntimeId=rt-stale-monday.*expectedRuntimeId=rt-current-host/,
  );

  // 3. HTTP /health parity middleware tests
  const healthMiddleware = createHealthParityMiddleware({
    installation: merged,
    db,
    createMetadata,
    capabilities,
    matrix: realMatrix,
  });

  let rejectHost = false;
  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    req.path = parsed.pathname;
    req.query = Object.fromEntries(parsed.searchParams.entries());
    res.status = code => {
      res.statusCode = code;
      return res;
    };
    res.json = payload => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(payload));
      return res;
    };
    healthMiddleware(req, res, () => {
      if (rejectHost) {
        res.status(403).json({ error: 'Host is not configured' });
        return;
      }
      res.status(200).json({
        status: 'ok',
        backend: 'postgres',
        sourceCommit: 'b9cb82f',
        ontologyRelease: 'rel-primary-abc',
        definitionDigest: merged.model.digest,
        implementationDigest: expectedHostRt,
      });
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  // 3a. Drifted GET /health preserves all existing top-level keys + exposes additive drift metadata
  const driftedRes = await fetch(`${baseUrl}/health`);
  assert.equal(driftedRes.status, 200);
  const driftedBody = await driftedRes.json();
  assert.equal(driftedBody.status, 'ok');
  assert.equal(driftedBody.backend, 'postgres');
  assert.equal(driftedBody.sourceCommit, 'b9cb82f');
  assert.equal(driftedBody.ontologyRelease, 'rel-primary-abc');
  assert.equal(driftedBody.definitionDigest, merged.model.digest);
  assert.equal(driftedBody.implementationDigest, expectedHostRt);
  assert.deepEqual(driftedBody.extraSolutionsParity, {
    ok: false,
    count: 1,
    driftedCount: 1,
    driftedOntologies: ['MondayV2'],
  });
  assert.equal(driftedBody.extraSolutions.length, 1);
  assert.equal(driftedBody.extraSolutions[0].org, 'monday');
  assert.equal(driftedBody.extraSolutions[0].ontology, 'MondayV2');
  assert.equal(driftedBody.extraSolutions[0].activeReleaseId, 'rel-monday-active-1234');
  assert.equal(driftedBody.extraSolutions[0].expectedRuntimeId, expectedHostRt);
  assert.equal(driftedBody.extraSolutions[0].activeRuntimeId, mondayActiveRuntimeId);
  assert.equal(driftedBody.extraSolutions[0].runtimeIdMatch, false);
  assert.equal(driftedBody.extraSolutions[0].actionReady, false);
  assert.match(driftedBody.extraSolutions[0].reason, /409 Historical Actions are read-only/);

  // 3b. Drifted GET /health?strict=1 returns HTTP 503 loudly!
  const strictDriftedRes = await fetch(`${baseUrl}/health?strict=1`);
  assert.equal(strictDriftedRes.status, 503);
  const strictDriftedBody = await strictDriftedRes.json();
  assert.equal(strictDriftedBody.extraSolutionsParity.ok, false);

  // 3c. Upstream 403 passes through untouched
  rejectHost = true;
  const forbiddenRes = await fetch(`${baseUrl}/health`);
  assert.equal(forbiddenRes.status, 403);
  assert.deepEqual(await forbiddenRes.json(), { error: 'Host is not configured' });
  rejectHost = false;

  // 3d. Rebind happens -> live /health immediately flips to aligned without server restart!
  mondayActiveRuntimeId = expectedHostRt;
  const alignedRes = await fetch(`${baseUrl}/health?strict=1`);
  assert.equal(alignedRes.status, 200);
  const alignedBody = await alignedRes.json();
  assert.equal(alignedBody.status, 'ok');
  assert.deepEqual(alignedBody.extraSolutionsParity, {
    ok: true,
    count: 1,
    driftedCount: 0,
    driftedOntologies: [],
  });
  assert.equal(alignedBody.extraSolutions[0].runtimeIdMatch, true);
  assert.equal(alignedBody.extraSolutions[0].actionReady, true);
  assert.equal(alignedBody.extraSolutions[0].reason, undefined);

  // 3e. setup-local-resident waitForGatewayHealth succeeds once aligned
  const waited = await waitForGatewayHealth(baseUrl, merged.model.digest);
  assert.equal(waited.extraSolutionsParity.ok, true);

  // 3f. Single-solution parity check returns clean empty parity object
  const singleParity = await checkExtraSolutionsParity({
    installation: baseInst,
    db,
    createMetadata,
    capabilities,
  });
  assert.deepEqual(singleParity, {
    ok: true,
    count: 0,
    driftedCount: 0,
    driftedOntologies: [],
    entries: [],
  });
});

test('MDN-Foundry PR #74 exact Database contract (runtimeIdForOntology, registerOntologyRuntimeIds, setOntologyRuntimeId, HostAppOptions.ontologyRuntimeIds, /health ontologyRuntimeIds) + legacy fallback', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-foundry-pr74-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const monday = writeExtraSolutionFixture(dir, { name: 'MondayV2' });
  const coreDigest = 'c0re'.repeat(16);
  const computeOntologyRuntimeId = (core, implSha = null) => sha256Hex(`${core}:${implSha ?? 'null'}`);
  const baseInst = {
    model: { document: { id: 'MDNCompany', version: '0.7.2' }, digest: 'f'.repeat(64) },
    runtimeId: core => computeOntologyRuntimeId(core, 'base-impl-sha'),
    assemble: () => ({
      functions: { registered: new Map([['GetExecutiveOverview', () => 'ok']]) },
      sources: { projections: new Map() },
    }),
  };

  const env = {
    MDN_EXTRA_SOLUTION_IMPLEMENTATIONS: JSON.stringify([
      { name: monday.name, manifest: monday.manifestPath, path: monday.implPath, sha256: monday.implSha },
    ]),
  };
  const merged = await loadInstallationWithExtras(
    '/tmp/base-manifest.json',
    async p => (p === '/tmp/base-manifest.json' ? baseInst : monday.installation),
    env,
  );

  const primaryRt = baseInst.runtimeId(coreDigest);
  const mondayRt = monday.installation.runtimeId(coreDigest);
  assert.notEqual(primaryRt, mondayRt);

  // 1. buildHostOntologyRuntimeIds & buildOpenInstallationOptions match PR #74 HostAppOptions / openInstallation
  const hostMap = buildHostOntologyRuntimeIds(merged, coreDigest, computeOntologyRuntimeId);
  assert.deepEqual(hostMap, {
    MDNCompany: primaryRt,
    MondayV2: mondayRt,
  });
  const openOpts = buildOpenInstallationOptions(merged, coreDigest, computeOntologyRuntimeId);
  assert.equal(openOpts.extraInstallations.length, 1);
  assert.equal(openOpts.extraInstallations[0], monday.installation);
  assert.deepEqual(openOpts.ontologyRuntimeIds, hostMap);

  // 2. PR #74 Database handle: registerOntologyRuntimeIds + runtimeIdForOntology + read-only Record snapshot
  const pr74Store = new Map();
  let registerCalls = 0;
  const pr74Db = {
    runtimeId: primaryRt,
    get ontologyRuntimeIds() {
      return Object.freeze(Object.fromEntries([...pr74Store.entries()].sort()));
    },
    runtimeIdForOntology(ont) {
      return (ont && pr74Store.get(ont)) || this.runtimeId;
    },
    registerOntologyRuntimeIds(map) {
      registerCalls += 1;
      for (const [k, v] of Object.entries(map)) pr74Store.set(k, v);
    },
    setOntologyRuntimeId(ont, rt) {
      pr74Store.set(ont, rt);
    },
    setOntologyImplementationDigest(ont, sha, core) {
      pr74Store.set(ont, computeOntologyRuntimeId(core, sha));
    },
  };
  assert.equal(applyPerOntologyRuntimeIds(pr74Db, merged, coreDigest, computeOntologyRuntimeId), true);
  assert.equal(registerCalls, 1);
  assert.equal(pr74Db.runtimeIdForOntology('MDNCompany'), primaryRt);
  assert.equal(pr74Db.runtimeIdForOntology('MondayV2'), mondayRt);
  assert.deepEqual(pr74Db.ontologyRuntimeIds, { MDNCompany: primaryRt, MondayV2: mondayRt });
  assert.equal(resolveExpectedRuntimeId(pr74Db, 'MondayV2'), mondayRt);
  assert.equal(resolveTargetRuntimeId(pr74Db, 'MondayV2'), mondayRt);

  // Also verify setOntologyImplementationDigest fallback path when only that setter is present
  const digestOnlyStore = new Map();
  const digestOnlyDb = {
    runtimeId: primaryRt,
    runtimeIdForOntology: ont => digestOnlyStore.get(ont) ?? primaryRt,
    setOntologyImplementationDigest: (ont, sha, core) => digestOnlyStore.set(ont, computeOntologyRuntimeId(core, sha)),
  };
  assert.equal(applyPerOntologyRuntimeIds(digestOnlyDb, merged, coreDigest, computeOntologyRuntimeId), true);
  assert.equal(digestOnlyDb.runtimeIdForOntology('MondayV2'), mondayRt);

  // 3. registerPerOntologyRuntimeIds + rebindExtraSolutions registers MondayV2's own runtimeId
  //    BEFORE prepare/activate/checkBindings on PR #74 DB, while falling back to host db.runtimeId on legacy DB!
  const simPr74 = createStatefulFoundrySim({
    initialHostRuntimeId: 'rt-stale-000000000000000000000000000000000000000000000000000000',
    defDigest: monday.defDigest,
  });
  // Start with empty per-ontology map on PR #74 DB (only primaryRt as host default)
  const freshPr74Db = simPr74.makeDbHandle(primaryRt, new Map([['MDNCompany', primaryRt]]));
  assert.equal(freshPr74Db.runtimeIdForOntology('MondayV2'), primaryRt, 'Before registration falls back to host runtimeId');

  const rebindPr74 = await rebindExtraSolutions({
    db: freshPr74Db,
    env,
    primaryOntologyId: 'MDNCompany',
    loadInstallation: async () => monday.installation,
    createMetadata: simPr74.createMetadata,
    Access: simPr74.Access,
    CandidateBundles: simPr74.CandidateBundles,
    coreDigest,
    computeOntologyRuntimeId,
  });
  assert.equal(rebindPr74.ok, true);
  assert.equal(freshPr74Db.runtimeIdForOntology('MondayV2'), mondayRt, 'rebindExtraSolutions must register per-ontology runtimeId before prepare/activate');
  assert.equal(rebindPr74.results[0].runtimeId, mondayRt);
  assert.equal(rebindPr74.results[0].targetRuntimeId, mondayRt);
  assert.notEqual(rebindPr74.results[0].runtimeId, primaryRt);

  // Legacy Foundry 0.17/0.18 DB without runtimeIdForOntology: registerPerOntologyRuntimeIds is no-op,
  // and rebindExtraSolutions binds MondayV2 to host db.runtimeId cleanly!
  const simLegacy = createStatefulFoundrySim({
    initialHostRuntimeId: 'rt-stale-legacy-000000000000000000000000000000000000000000000000',
    defDigest: monday.defDigest,
  });
  const legacyDb = simLegacy.makeDbHandle(primaryRt);
  assert.equal(
    registerPerOntologyRuntimeIds(
      legacyDb,
      baseInst,
      [{ spec: { name: 'MondayV2', sha256: monday.implSha }, installation: monday.installation }],
      coreDigest,
      computeOntologyRuntimeId,
    ),
    false,
  );
  const rebindLegacy = await rebindExtraSolutions({
    db: legacyDb,
    env,
    primaryOntologyId: 'MDNCompany',
    loadInstallation: async () => monday.installation,
    createMetadata: simLegacy.createMetadata,
    Access: simLegacy.Access,
    CandidateBundles: simLegacy.CandidateBundles,
    coreDigest,
    computeOntologyRuntimeId,
  });
  assert.equal(rebindLegacy.ok, true);
  assert.equal(rebindLegacy.results[0].runtimeId, primaryRt);
  assert.equal(rebindLegacy.results[0].targetRuntimeId, primaryRt);

  // 4. /health preserves Foundry PR #74's additive `ontologyRuntimeIds` alongside `extraSolutions` & `extraSolutionsParity`
  const healthMiddleware = createHealthParityMiddleware({
    installation: merged,
    db: freshPr74Db,
    createMetadata: simPr74.createMetadata,
    capabilities: merged.assemble(freshPr74Db),
    matrix: realMatrix,
  });
  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    req.path = parsed.pathname;
    req.query = Object.fromEntries(parsed.searchParams.entries());
    res.status = code => {
      res.statusCode = code;
      return res;
    };
    res.json = payload => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(payload));
      return res;
    };
    healthMiddleware(req, res, () => {
      res.status(200).json({
        status: 'ok',
        backend: 'postgres',
        sourceCommit: '8722268',
        ontologyRelease: 'rel-primary-pr74',
        definitionDigest: merged.model.digest,
        implementationDigest: primaryRt,
        ontologyRuntimeIds: freshPr74Db.ontologyRuntimeIds,
      });
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();

  const res = await fetch(`http://127.0.0.1:${port}/health?strict=1`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.ontologyRuntimeIds, {
    MDNCompany: primaryRt,
    MondayV2: mondayRt,
  });
  assert.equal(body.implementationDigest, primaryRt);
  assert.equal(body.extraSolutionsParity.ok, true);
  assert.equal(body.extraSolutions[0].ontology, 'MondayV2');
  assert.equal(body.extraSolutions[0].expectedRuntimeId, mondayRt);
  assert.equal(body.extraSolutions[0].activeRuntimeId, mondayRt);
  assert.equal(body.extraSolutions[0].runtimeIdMatch, true);
  assert.equal(body.extraSolutions[0].actionReady, true);
});
