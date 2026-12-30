import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  companyPublicationCatalogPrivileges,
  mountCompanyCatalogProbe,
  runtimeQueueBlockerStates,
} from './mdn-company-catalog-probe.mjs';
import { buildSuppressionFiles } from '../sync/comm-archive-suppression.mjs';

const runnerPath = fileURLToPath(new URL('./mdn-company-apollo-rollout.mjs', import.meta.url));
const sha = value => createHash('sha256').update(value).digest('hex');

function canonicalDigest(value) {
  const ordered = item => Array.isArray(item)
    ? item.map(ordered)
    : item && typeof item === 'object'
      ? Object.fromEntries(Object.keys(item).sort((a, b) => a.localeCompare(b, 'en')).map(k => [k, ordered(item[k])]))
      : item;
  return sha(JSON.stringify(ordered(value)));
}

test('catalog probe exposes runtimeQueue counts matching restart-runtime.mjs and fails closed when unauthorized', async t => {
  assert.deepEqual(companyPublicationCatalogPrivileges.action_effects, ['SELECT']);
  assert.deepEqual(companyPublicationCatalogPrivileges.tasks, ['SELECT', 'UPDATE']);
  assert.deepEqual(companyPublicationCatalogPrivileges.index_transactions, ['SELECT']);
  assert.deepEqual(companyPublicationCatalogPrivileges.workflow_runs, ['SELECT', 'UPDATE']);
  assert.deepEqual(companyPublicationCatalogPrivileges.workflow_steps, ['SELECT']);
  assert.deepEqual(runtimeQueueBlockerStates, {
    tasks: ['submitted', 'working', 'input-required'],
    indexTransactions: ['pending', 'working', 'failed'],
    workflowRuns: ['pending', 'working', 'failed', 'waiting-proposal', 'waiting-approval'],
    actionEffects: ['pending', 'working'],
  });

  const token = 'synthetic-catalog-probe-token-001';
  const storageId = randomUUID();
  const release = sha('synthetic-release-081');
  let authorized = true;
  let queueCounts = { tasks: 0, indexTransactions: 0, workflowRuns: 4, actionEffects: 0, migratableWaitingApprovals: 2 };

  const fakeDb = {
    schema: 'eigos_v030',
    async transaction(fn) { return fn({}); },
    async query(sql, params) {
      if (sql.includes('SET TRANSACTION READ ONLY') || sql.includes('SET LOCAL ROLE')) return { rows: [] };
      if (sql.includes('storage_identity')) {
        return {
          rows: [{
            storageId,
            release,
            releasePolicy: 'mdn-company-release-gate-v1',
            authorized,
          }],
        };
      }
      if (sql.includes('workflow_runs') && sql.includes('action_effects')) {
        assert.match(sql, /tasks\s+WHERE ontology = 'MDNCompany'/);
        assert.match(sql, /index_transactions\s+WHERE ontology = 'MDNCompany'/);
        assert.match(sql, /workflow_runs\s+WHERE ontology = 'MDNCompany'/);
        assert.match(sql, /action_effects\s+WHERE ontology = 'MDNCompany'/);
        assert.deepEqual(params, [
          ['submitted', 'working', 'input-required'],
          ['pending', 'working', 'failed'],
          ['pending', 'working', 'failed', 'waiting-proposal', 'waiting-approval'],
          ['pending', 'working'],
          release,
        ]);
        return { rows: [queueCounts] };
      }
      throw new Error('Unexpected SQL: ' + sql);
    },
  };

  let handler;
  const fakeApp = { get(path, fn) { if (path === '/forge-rollout/catalog-access') handler = fn; } };
  mountCompanyCatalogProbe(fakeApp, { db: fakeDb, token, catalogRole: 'synthetic_catalog_role' });
  const server = createServer((req, res) => {
    const jsonRes = {
      status(code) { res.statusCode = code; return jsonRes; },
      json(body) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); },
    };
    void handler(req, jsonRes);
  }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const unauth = await fetch(`${baseUrl}/forge-rollout/catalog-access`);
  assert.equal(unauth.status, 401);

  const okResp = await fetch(`${baseUrl}/forge-rollout/catalog-access`, {
    headers: { authorization: 'Bearer ' + token },
  });
  assert.equal(okResp.status, 200);
  const okBody = await okResp.json();
  assert.equal(okBody.authorized, true);
  assert.equal(okBody.release, release);
  assert.deepEqual(okBody.runtimeQueue, {
    blockers: 4, tasks: 0, indexTransactions: 0, workflowRuns: 4, actionEffects: 0, migratableWaitingApprovals: 2,
  });

  authorized = false;
  const deniedResp = await fetch(`${baseUrl}/forge-rollout/catalog-access`, {
    headers: { authorization: 'Bearer ' + token },
  });
  assert.equal(deniedResp.status, 200);
  const deniedBody = await deniedResp.json();
  assert.equal(deniedBody.authorized, false);
  assert.equal(deniedBody.release, release);
  assert.equal(deniedBody.runtimeQueue, undefined);
});

async function setupRolloutHarness(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'forge-rollout-b2b3-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const residentRoot = join(root, 'resident');
  const stateDir = join(root, 'state');
  const oldSlot = join(root, 'old-slot');
  const activeSlot = join(root, 'active-slot');
  await mkdir(residentRoot, { mode: 0o700 });
  await mkdir(stateDir, { mode: 0o700 });
  await chmod(residentRoot, 0o700);
  await chmod(stateDir, 0o700);
  await mkdir(join(oldSlot, 'installation'), { recursive: true });
  await mkdir(join(oldSlot, 'omcp', 'runtime'), { recursive: true });
  await symlink(oldSlot, activeSlot);

  const storageId = randomUUID();
  const anchorId = randomUUID();
  const preparedIdR3 = randomUUID();
  const preparedIdR4 = randomUUID();
  const owner = 'synthetic-owner';
  const customerId = 'synthetic-customer';
  const target = 'mdn-company-synthetic';
  const engineCoreDigest = sha('synthetic-engine-core-719fa193');
  const oldRelease = sha('release-0.7.2');
  const liveRelease = sha('release-0.8.1');
  const preparedReleaseR3 = sha('release-0.8.3-r3');
  const preparedReleaseR4 = sha('release-0.8.3-r4');
  const oldBundle = sha('bundle-0.7.2');
  const alignBundle = sha('bundle-0.8.1-align');
  const preparedBundleR3 = sha('bundle-0.8.3-r3');
  const preparedBundleR4 = sha('bundle-0.8.3-r4');
  const oldPkgDigest = sha('pkg-0.7.2');
  const proofPkgDigest = sha('pkg-0.8.1-proof');
  const candPkgDigest = sha('pkg-0.8.3');
  const overlayDigest = sha('overlay-digest');
  const oldConfigDigest = sha('config-0.7.2');
  const candConfigDigest = sha('config-0.8.3');
  const liveDefDigest = sha('def-0.8.1');
  const candDefDigest = sha('def-0.8.3');
  const rollbackRuntimeId = sha('runtime-0.8.1');
  const candRuntimeId = sha('runtime-0.8.3');
  const archiveDigest = sha('signed-archive-0.8.3');

  const oldImplText = 'export const v = "0.8.1";\n';
  const candImplText = 'export const v = "0.8.3";\n';
  const oldImplDigest = sha(oldImplText);
  const candImplDigest = sha(candImplText);

  const oldOntPkg = { format: 'eigos-ontology-package-v1', ontology: 'MDNCompany', version: '0.8.1', digest: liveDefDigest, document: { id: 'MDNCompany', version: '0.8.1' } };
  const candOntPkg = { format: 'eigos-ontology-package-v1', ontology: 'MDNCompany', version: '0.8.3', digest: candDefDigest, document: { id: 'MDNCompany', version: '0.8.3' } };
  await writeFile(join(oldSlot, 'installation/ontology.json'), JSON.stringify(oldOntPkg));
  await writeFile(join(oldSlot, 'installation/implementation.mjs'), oldImplText);
  await writeFile(join(oldSlot, 'installation/installation.json'), JSON.stringify({
    format: 'ontology-installation-v1',
    definition: 'ontology.json',
    definitionDigest: liveDefDigest,
    implementation: { file: 'implementation.mjs', sha256: oldImplDigest },
  }));

  const overlay = { format: 'mdn-solution-overlay-v1', customerId, ontologyId: 'MDNCompany', organizationId: null };
  const overlayPath = join(root, 'overlay.json');
  await writeFile(overlayPath, JSON.stringify(overlay));
  const overlaySha = sha(await readFile(overlayPath));

  const proofPkg = {
    format: 'mdn-solution-package-v1',
    solutionId: 'mdn-company-workshop',
    version: '0.8.1',
    packageDigest: proofPkgDigest,
    ontologyPackage: oldOntPkg,
    views: [],
    pipelineTemplates: [],
    requiredPolicies: [],
  };
  const proofPath = join(root, 'proof.json');
  await writeFile(proofPath, JSON.stringify(proofPkg));

  const candPkg = {
    format: 'mdn-solution-package-v1',
    solutionId: 'mdn-company-workshop',
    version: '0.8.3',
    packageDigest: candPkgDigest,
    ontologyPackage: candOntPkg,
    views: [],
    pipelineTemplates: [],
    requiredPolicies: [],
  };
  const packagePath = join(root, 'candidate-package.json');
  await writeFile(packagePath, JSON.stringify(candPkg));
  const implementationPath = join(root, 'candidate-impl.mjs');
  await writeFile(implementationPath, candImplText);

  const matrixBytes = Buffer.from(JSON.stringify({ ontology: { version: '0.8.3', definitionDigest: candDefDigest } }));
  const runtimeFilesObj = {
    'runtime/mcp-permissions-matrix.json': matrixBytes.toString('base64'),
    'omcp/runtime/gateway.mjs': Buffer.from('export const gw = 1;\n').toString('base64'),
    'omcp/runtime/app-scopes.json': Buffer.from('{}\n').toString('base64'),
  };
  const runtimePath = join(root, 'runtime.json');
  await writeFile(runtimePath, JSON.stringify({
    format: 'mdn-company-runtime-files-v1',
    overlaySha256: overlaySha,
    files: runtimeFilesObj,
  }));

  const policyObj = {
    ontology: 'MDNCompany',
    requiredPolicies: [
      { policy: 'mdn-company-release-gate-v1', evaluatorKind: 'static_check' },
      { policy: 'mdn-company-scenario-eval-suite-v1', evaluatorKind: 'agent_eval' },
    ],
  };
  const evaluationPolicyDigest = canonicalDigest(policyObj);
  const suiteQ4Id = randomUUID();
  const suiteSeoId = randomUUID();
  const setQ4Id = randomUUID();
  const setSeoId = randomUUID();
  const makeSuites = seoRev => [
    { id: suiteQ4Id, revision: 10, trialDigest: sha('q4-r10'), set: { id: setQ4Id, revision: 1, digest: sha('set-q4') } },
    { id: suiteSeoId, revision: seoRev, trialDigest: sha(`seo-r${seoRev}`), set: { id: setSeoId, revision: 1, digest: sha('set-seo') } },
  ];
  const planDigestR3 = sha('plan-r3');
  const planDigestR4 = sha('plan-r4');
  const evalGuardR3 = { evaluationPlanDigest: planDigestR3, evaluationPolicyDigest, evaluationSuites: makeSuites(3) };
  const evalGuardR4 = { evaluationPlanDigest: planDigestR4, evaluationPolicyDigest, evaluationSuites: makeSuites(4) };

  const residentToken = 'synthetic-resident-token-123456';
  const omcpToken = 'synthetic-omcp-token-123456';
  const residentTokenFile = join(residentRoot, 'resident.token');
  const omcpTokenFile = join(residentRoot, 'omcp.token');
  await writeFile(residentTokenFile, residentToken, { mode: 0o600 });
  await writeFile(omcpTokenFile, omcpToken, { mode: 0o600 });
  const auditLogPath = join(residentRoot, 'rollout-audit.ndjson');

  const alignment = {
    installationId: anchorId,
    owner,
    ontology: 'MDNCompany',
    customerId,
    solutionId: 'mdn-company-workshop',
    originalRelease: oldRelease,
    originalBundleDigest: oldBundle,
    ontologyRelease: liveRelease,
    bundleDigest: alignBundle,
    definitionDigest: liveDefDigest,
    runtimeId: rollbackRuntimeId,
    version: '0.8.1',
    packageDigest: proofPkgDigest,
    solutionConfigDigest: oldConfigDigest,
  };

  const state = {
    activeVersion: '0.8.1',
    activeRelease: liveRelease,
    activeDefDigest: liveDefDigest,
    activeRuntimeId: rollbackRuntimeId,
    installations: [
      {
        id: anchorId,
        owner,
        customerId,
        ontology: 'MDNCompany',
        solutionId: 'mdn-company-workshop',
        solutionVersion: '0.7.2',
        packageDigest: oldPkgDigest,
        overlayDigest,
        solutionConfigDigest: oldConfigDigest,
        ontologyRelease: oldRelease,
        bundleDigest: oldBundle,
        state: 'installed',
        installedBy: owner,
        details: {},
      },
    ],
    bundles: new Map([[alignBundle, {
      bundleDigest: alignBundle,
      owner,
      ontology: 'MDNCompany',
      ontologyRelease: liveRelease,
      baseBundleDigest: oldBundle,
      state: 'approved',
      projectionFingerprint: sha('proj-081'),
      manifest: { owner, ontology: 'MDNCompany', ontologyRelease: liveRelease, projectionFingerprint: sha('proj-081'), solutionConfigDigest: oldConfigDigest },
    }]]),
    runtimeQueue: { blockers: 0, tasks: 0, indexTransactions: 0, workflowRuns: 0, actionEffects: 0 },
    omitRuntimeQueue: false,
    supportsSupersedePrevious: true,
    supportsSupersedeCandidate: true,
    activeEvalPlan: evalGuardR3,
    evalReadyError: null,
    evalRunError: null,
    activateError: null,
    beforeActivateHook: null,
    counters: {
      prepares: 0,
      activations: 0,
      activatePayloads: [],
      recoveryActivations: 0,
      supersedes: 0,
      supersedePayloads: [],
      restarts: 0,
    },
  };

  const addPrepared = (id, release, bundle, guard) => {
    state.installations.push({
      id,
      owner,
      customerId,
      ontology: 'MDNCompany',
      solutionId: 'mdn-company-workshop',
      solutionVersion: '0.8.3',
      packageDigest: candPkgDigest,
      overlayDigest,
      solutionConfigDigest: candConfigDigest,
      ontologyRelease: release,
      bundleDigest: bundle,
      state: 'upgrade_prepared',
      installedBy: owner,
      details: {
        baseInstallationId: anchorId,
        alignmentBundleDigest: alignBundle,
        evaluationGuard: guard,
      },
    });
    state.bundles.set(bundle, {
      bundleDigest: bundle,
      owner,
      ontology: 'MDNCompany',
      ontologyRelease: release,
      baseBundleDigest: alignBundle,
      state: 'draft',
      projectionFingerprint: sha('proj-083-' + release),
      manifest: {
        owner,
        ontology: 'MDNCompany',
        ontologyRelease: release,
        projectionFingerprint: sha('proj-083-' + release),
        solutionConfigDigest: candConfigDigest,
      },
    });
  };

  const readBody = async req => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    return raw ? JSON.parse(raw) : {};
  };

  const startServer = async handler => {
    const server = createServer(async (req, res) => {
      try {
        await handler(req, res);
      } catch (error) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: error.message }));
      }
    }).listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, 'listening');
    return `http://127.0.0.1:${server.address().port}`;
  };

  const respond = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const makeFoundryHandler = (role, hostRuntimeId, hostDefDigest, hostImplDigest) => async (req, res) => {
    if (req.url === '/health') {
      return respond(res, 200, {
        status: 'ok',
        ontologyRelease: state.activeRelease,
        definitionDigest: state.activeDefDigest,
        implementationDigest: state.activeRuntimeId,
        ontologyRuntimeIds: { MDNCompany: state.activeRuntimeId },
      });
    }
    if (req.url === '/forge-rollout/catalog-access') {
      const payload = {
        protocol: 'mdn-company-catalog-access-v1',
        ontology: 'MDNCompany',
        storageId,
        release: state.activeRelease,
        releasePolicy: 'mdn-company-release-gate-v1',
        authorized: true,
        ...(!state.omitRuntimeQueue && { runtimeQueue: { ...state.runtimeQueue } }),
      };
      return respond(res, 200, payload);
    }
    if (req.url === '/forge-rollout/release-evaluation/ready/ready') {
      if (state.evalReadyError) {
        return respond(res, state.evalReadyError.status ?? 409, {
          protocol: 'mdn-company-release-evaluation-v1',
          status: 'blocked',
          reason: state.evalReadyError.reason,
        });
      }
      return respond(res, 200, {
        protocol: 'mdn-company-release-evaluation-v1',
        status: 'ready',
        activeRelease: state.activeRelease,
        runtimeId: hostRuntimeId,
        implementationDigest: hostImplDigest,
        definitionDigest: hostDefDigest,
        planDigest: state.activeEvalPlan.evaluationPlanDigest,
        evaluationSuites: state.activeEvalPlan.evaluationSuites,
      });
    }
    if (req.url.startsWith('/forge-rollout/release-evaluation/')) {
      if (state.evalRunError) {
        return respond(res, state.evalRunError.status ?? 409, {
          protocol: 'mdn-company-release-evaluation-v1',
          status: 'blocked',
          reason: state.evalRunError.reason,
        });
      }
      const [, , , targetRelease, targetBundle] = req.url.split('/');
      const targetInst = state.installations.find(i => i.ontologyRelease === targetRelease && i.bundleDigest === targetBundle);
      return respond(res, 200, {
        protocol: 'mdn-company-release-evaluation-v1',
        status: 'evaluated',
        installationId: targetInst.id,
        activeRelease: state.activeRelease,
        release: targetRelease,
        bundleDigest: targetBundle,
        runtimeId: hostRuntimeId,
        implementationDigest: hostImplDigest,
        definitionDigest: hostDefDigest,
        projectionFingerprint: state.bundles.get(targetBundle).projectionFingerprint,
        planDigest: state.activeEvalPlan.evaluationPlanDigest,
        staticChecks: [{ name: 'release_gate', passed: true }],
        evaluations: state.activeEvalPlan.evaluationSuites.map((s, idx) => ({
          name: idx === 0 ? 'MDN_Q4_Operating_Plan_Evaluation_Suite' : 'MDN_SEO_GEO_Evaluation_Suite',
          id: s.id,
          revision: s.revision,
          trialDigest: s.trialDigest,
          setId: s.set.id,
          setRevision: s.set.revision,
          setDigest: s.set.digest,
          evidenceId: randomUUID(),
          reportDigest: sha(`report-${idx}-${targetRelease}`),
          experimentDigest: sha(`exp-${idx}-${targetRelease}`),
          caseInputDigests: [sha(`case-${idx}`)],
          checks: [{ name: 'assert_ok', passed: true }],
        })),
      });
    }
    const body = await readBody(req);
    const service = req.url.replace('/ontology/services/', '');
    if (service === 'workbench_access') {
      return respond(res, 200, {
        ontology: 'MDNCompany',
        version: state.activeVersion,
        release: state.activeRelease,
        role: 'admin',
        canAuthorWorkflows: true,
        canPublishWorkflows: true,
        ...(body.solutionEvaluation && {
          solutionEvaluation: {
            contract: 'solution-activation-evidence-v1',
            owner,
            actor: owner,
            runtimeId: hostRuntimeId,
          },
        }),
      });
    }
    if (service === 'prepared_solution_recovery_capability') {
      const supports = role === 'previous' ? state.supportsSupersedePrevious : state.supportsSupersedeCandidate;
      return respond(res, 200, {
        contract: 'prepared-solution-recovery-v1',
        ontology: 'MDNCompany',
        solutionId: 'mdn-company-workshop',
        owner,
        customerId,
        actor: owner,
        release: state.activeRelease,
        runtimeId: hostRuntimeId,
        engineCoreDigest,
        ...(supports ? {
          supportsSupersedePrepared: true,
          operations: [
            'prepared_solution_recovery_capability',
            'activate_prepared_solution_recovery',
            'supersede_prepared_solution_upgrade',
          ],
        } : {}),
      });
    }
    if (service === 'get_bundle_policy') return respond(res, 200, policyObj);
    if (service === 'evaluate_bundle_gate') return respond(res, 200, { passed: true, bundleDigest: body.bundleDigest });
    if (service === 'record_bundle_evaluation') {
      return respond(res, 200, {
        evaluation: { id: randomUUID(), bundleDigest: body.bundleDigest, policy: body.policy, evaluatorKind: body.evaluatorKind, passed: true },
      });
    }
    if (service === 'list_solution_installations') return respond(res, 200, { items: state.installations });
    if (service === 'get_solution_installation') {
      const found = state.installations.find(i => i.id === body.installationId);
      return found ? respond(res, 200, found) : respond(res, 404, { error: 'Not found' });
    }
    if (service === 'get_solution_installation_alignment') return respond(res, 200, { alignment });
    if (service === 'get_candidate_bundle') {
      const found = state.bundles.get(body.bundleDigest);
      return found ? respond(res, 200, found) : respond(res, 404, { error: 'Not found' });
    }
    if (service === 'resolve_solution_for_customer') {
      const isProof = body.package?.version === '0.8.1';
      return respond(res, 200, {
        solutionId: 'mdn-company-workshop',
        customerId,
        organizationId: null,
        resolvedDocument: { id: 'MDNCompany' },
        solutionVersion: isProof ? '0.8.1' : '0.8.3',
        resolvedOntologyDigest: isProof ? liveDefDigest : candDefDigest,
        packageDigest: isProof ? proofPkgDigest : candPkgDigest,
        overlayDigest,
        solutionConfigDigest: isProof ? oldConfigDigest : candConfigDigest,
      });
    }
    if (service === 'align_solution_installation') return respond(res, 200, alignment);
    if (service === 'prepare_solution_upgrade') {
      state.counters.prepares += 1;
      const existing = state.installations.find(i => i.state === 'upgrade_prepared');
      if (existing) {
        return respond(res, 409, { error: 'The prepared upgrade already belongs to a different evaluation plan' });
      }
      const guard = {
        evaluationPlanDigest: body.evaluationPlanDigest,
        evaluationPolicyDigest: body.evaluationPolicyDigest,
        evaluationSuites: body.evaluationSuites,
      };
      addPrepared(preparedIdR4, preparedReleaseR4, preparedBundleR4, guard);
      const inst = state.installations.find(i => i.id === preparedIdR4);
      return respond(res, 200, { installation: inst, preparedRelease: preparedReleaseR4, bundleDigest: preparedBundleR4 });
    }
    if (service === 'supersede_prepared_solution_upgrade') {
      state.counters.supersedes += 1;
      state.counters.supersedePayloads.push(body);
      const inst = state.installations.find(i => i.id === body.installationId);
      if (!inst || inst.ontologyRelease !== body.release || inst.bundleDigest !== body.bundleDigest ||
        inst.details?.evaluationGuard?.evaluationPlanDigest !== body.expectedEvaluationPlanDigest) {
        return respond(res, 409, { reason: 'SOLUTION_PREPARED_SUPERSEDE_CONFLICT', error: 'Mismatch' });
      }
      const wasPrepared = inst.state === 'upgrade_prepared';
      if (wasPrepared) {
        inst.state = 'superseded';
        inst.details = {
          ...inst.details,
          supersededPrepared: {
            supersededAt: '2026-12-13T12:00:00.000Z',
            reason: body.reason,
            approvedBy: body.approvedBy ?? null,
            actor: owner,
            expectedEvaluationPlanDigest: body.expectedEvaluationPlanDigest,
            previousState: 'upgrade_prepared',
          },
        };
        const b = state.bundles.get(body.bundleDigest);
        if (b) b.state = 'superseded';
      }
      return respond(res, 200, {
        superseded: true,
        idempotent: !wasPrepared,
        installationId: inst.id,
        release: inst.ontologyRelease,
        bundleDigest: inst.bundleDigest,
        expectedEvaluationPlanDigest: body.expectedEvaluationPlanDigest,
        supersededPrepared: inst.details.supersededPrepared,
        installation: inst,
      });
    }
    if (service === 'activate_prepared_solution_recovery' || service === 'activate_solution_upgrade') {
      if (state.beforeActivateHook) {
        const hook = state.beforeActivateHook;
        state.beforeActivateHook = null;
        await hook();
      }
      if (state.activateError) {
        return respond(res, state.activateError.status ?? 409, {
          reason: state.activateError.reason,
          error: state.activateError.error ?? state.activateError.reason,
        });
      }
      state.counters.activations += 1;
      state.counters.activatePayloads.push(body);
      if (service === 'activate_prepared_solution_recovery') state.counters.recoveryActivations += 1;
      const inst = state.installations.find(i => i.id === body.installationId);
      for (const row of state.installations) {
        if (row.state === 'installed') row.state = 'superseded';
      }
      inst.state = 'installed';
      inst.details = { ...inst.details, evaluationActivation: { actor: owner, evidenceIds: body.evaluationEvidenceIds } };
      state.activeVersion = '0.8.3';
      state.activeRelease = inst.ontologyRelease;
      state.activeDefDigest = candDefDigest;
      state.activeRuntimeId = candRuntimeId;
      return respond(res, 200, { installation: inst, ontologyRelease: inst.ontologyRelease });
    }
    return respond(res, 404, { error: `Unknown service ${service}` });
  };

  const residentOrigin = await startServer(makeFoundryHandler('resident', rollbackRuntimeId, liveDefDigest, oldImplDigest));
  const previousOrigin = await startServer(makeFoundryHandler('previous', rollbackRuntimeId, liveDefDigest, oldImplDigest));
  const candidateOrigin = await startServer(makeFoundryHandler('candidate', candRuntimeId, candDefDigest, candImplDigest));
  const omcpOrigin = await startServer(async (req, res) => {
    respond(res, 200, {
      ok: true,
      service: 'mdn-mcp',
      ontologies: {
        company: {
          ok: true,
          ontology: 'MDNCompany',
          endpoint: `${residentOrigin}/mcp`,
          version: state.activeVersion,
          releaseId: state.activeRelease,
          definitionDigest: state.activeDefDigest,
        },
      },
    });
  });

  const restartCommand = join(residentRoot, 'restart-noop.mjs');
  await writeFile(restartCommand, `#!${process.execPath}\nprocess.exit(0);\n`, { mode: 0o700 });
  const runnerCopy = join(residentRoot, 'mdn-company-apollo-rollout.mjs');
  await copyFile(runnerPath, runnerCopy);

  const baseline = {
    workshop: {
      id: anchorId,
      version: '0.7.2',
      release: oldRelease,
      packageDigest: oldPkgDigest,
      solutionConfigDigest: oldConfigDigest,
      bundleDigest: oldBundle,
    },
    resident: {
      version: '0.8.1',
      release: liveRelease,
      definitionDigest: liveDefDigest,
      runtimeId: rollbackRuntimeId,
    },
    omcp: {
      endpoint: `${residentOrigin}/mcp`,
      release: liveRelease,
      version: '0.8.1',
    },
    alignment,
    effective: {
      installationId: anchorId,
      version: '0.8.1',
      release: liveRelease,
      bundleDigest: alignBundle,
      definitionDigest: liveDefDigest,
      runtimeId: rollbackRuntimeId,
      packageDigest: proofPkgDigest,
      solutionConfigDigest: oldConfigDigest,
    },
  };

  const dumpPath = join(residentRoot, 'synthetic.pgdump');
  await writeFile(dumpPath, 'synthetic-pgdump-bytes', { mode: 0o600 });
  const dumpSha256 = sha(await readFile(dumpPath));
  const manifestPath = join(residentRoot, 'backup-manifest.json');
  await writeFile(manifestPath, JSON.stringify({
    format: 'mdn-company-schema-backup-v1',
    schema: 'eigos_v030',
    target,
    installationId: anchorId,
    storageId,
    dumpSha256,
    baseline: { workshop: baseline.workshop, resident: baseline.resident },
  }), { mode: 0o600 });
  const manifestSha256 = sha(await readFile(manifestPath));
  const receiptPath = join(residentRoot, 'backup-receipt.json');
  await writeFile(receiptPath, JSON.stringify({
    format: 'mdn-company-backup-restore-v1',
    restoreExitCode: 0,
    manifestSha256,
    dumpSha256,
    restored: {
      schema: 'eigos_v030',
      storageId,
      anchorId,
      workshop: baseline.workshop,
      resident: baseline.resident,
    },
  }), { mode: 0o600 });
  const receiptSha256 = sha(await readFile(receiptPath));

  const identity = {
    solutionId: 'mdn-company-workshop',
    ontologyId: 'MDNCompany',
    customerId,
    owner,
    installationId: anchorId,
    organizationId: null,
  };
  const expected = {
    version: '0.8.3',
    packageDigest: candPkgDigest,
    definitionDigest: candDefDigest,
    implementationDigest: candImplDigest,
    runtimeId: candRuntimeId,
    runtimeSha256: sha(await readFile(runtimePath)),
  };
  const alignmentProof = {
    path: proofPath,
    sha256: sha(await readFile(proofPath)),
    packageDigest: proofPkgDigest,
    rollbackRuntimeId,
    implementationDigest: oldImplDigest,
  };

  const configPath = join(residentRoot, 'mdn-company-apollo-rollout.config.json');
  const writeConfig = async (evaluationPlanDigest, extra = {}) => {
    const cfg = {
      protocol: 'mdn-company-rollout-v1',
      mode: 'production',
      target,
      identity,
      residentOrigin,
      omcpOrigin,
      previousMaintenanceOrigin: previousOrigin,
      candidateMaintenanceOrigin: candidateOrigin,
      maintenanceOrigin: previousOrigin,
      residentTokenFile,
      omcpTokenFile,
      activeSlot,
      previousSlot: oldSlot,
      stateDirectory: stateDir,
      restartCommand,
      auditLogPath,
      runtimeFiles: Object.keys(runtimeFilesObj),
      production: {
        archiveDigest,
        evaluationPlanDigest,
        recoveryEngineCoreDigest: engineCoreDigest,
        baseline: { workshop: baseline.workshop, resident: baseline.resident },
        backup: { path: receiptPath, sha256: receiptSha256, manifestPath, manifestSha256, dumpPath },
      },
      ...extra,
    };
    await writeFile(configPath, JSON.stringify(cfg), { mode: 0o600 });
    await chmod(configPath, 0o600);
    return cfg;
  };

  const baseInput = {
    protocol: 'mdn-company-rollout-v1',
    target,
    digest: archiveDigest,
    identity,
    expected,
    packagePath,
    implementationPath,
    runtimePath,
    overlayPath,
    rollback: false,
    baseline,
    alignmentProof,
    maintenance: { origin: previousOrigin },
  };

  const runPhase = (phase, payload = baseInput) => new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [runnerCopy, phase], { timeout: 30_000 }, (err, stdout, stderr) => {
      try {
        resolve({ code: err?.code ?? 0, stderr, ...JSON.parse(stdout.trim()) });
      } catch (parseErr) {
        reject(new Error(`Failed to parse stdout (${stdout}) stderr (${stderr}): ${parseErr.message}`));
      }
    });
    child.stdin.end(JSON.stringify(payload));
  });

  const readAuditLines = async () => {
    const text = await readFile(auditLogPath, 'utf8');
    return text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  };

  const seedStaleJournalAndSlot = async (guard = evalGuardR3, candidate = undefined) => {
    const stagedDir = join(stateDir, archiveDigest);
    await mkdir(join(stagedDir, 'installation'), { recursive: true, mode: 0o700 });
    await mkdir(join(stagedDir, 'runtime'), { recursive: true, mode: 0o700 });
    await mkdir(join(stagedDir, 'omcp', 'runtime'), { recursive: true, mode: 0o700 });
    for (const [k, b64] of Object.entries(runtimeFilesObj)) {
      await writeFile(join(stagedDir, k), Buffer.from(b64, 'base64'), { mode: 0o600 });
    }
    await writeFile(join(stagedDir, 'installation/ontology.json'), JSON.stringify(candOntPkg) + '\n', { mode: 0o600 });
    await writeFile(join(stagedDir, 'installation/implementation.mjs'), candImplText, { mode: 0o600 });
    await writeFile(join(stagedDir, 'installation/installation.json'), JSON.stringify({
      format: 'ontology-installation-v1',
      definition: 'ontology.json',
      definitionDigest: candDefDigest,
      implementation: { file: 'implementation.mjs', sha256: candImplDigest },
    }) + '\n', { mode: 0o600 });

    const journalPath = join(stateDir, `${archiveDigest}.json`);
    const journalObj = {
      mode: 'production',
      identity,
      target,
      expected,
      evaluationPlanDigest: guard.evaluationPlanDigest,
      alignmentProof: {
        sha256: alignmentProof.sha256,
        packageDigest: alignmentProof.packageDigest,
        rollbackRuntimeId: alignmentProof.rollbackRuntimeId,
        implementationDigest: alignmentProof.implementationDigest,
      },
      evaluation: guard,
      baseline: { workshop: baseline.workshop, resident: baseline.resident, omcp: baseline.omcp },
      previousSlot: oldSlot,
      previousFiles: {
        'installation/installation.json': sha(await readFile(join(oldSlot, 'installation/installation.json'))),
        'installation/ontology.json': sha(await readFile(join(oldSlot, 'installation/ontology.json'))),
        'installation/implementation.mjs': sha(await readFile(join(oldSlot, 'installation/implementation.mjs'))),
        'runtime/mcp-permissions-matrix.json': null,
        'omcp/runtime/gateway.mjs': null,
        'omcp/runtime/app-scopes.json': null,
      },
      ...(candidate ? { candidate } : {}),
    };
    const bytes = JSON.stringify(journalObj) + '\n';
    await writeFile(journalPath, bytes, { mode: 0o600 });
    await chmod(journalPath, 0o600);
    return { journalPath, bytes };
  };

  return {
    root, stateDir, residentRoot, auditLogPath, state, baseInput, writeConfig, runPhase, readAuditLines,
    addPrepared, seedStaleJournalAndSlot,
    ids: { anchorId, preparedIdR3, preparedIdR4, preparedReleaseR3, preparedBundleR3, preparedReleaseR4, preparedBundleR4 },
    plans: { planDigestR3, planDigestR4, evalGuardR3, evalGuardR4 },
  };
}

test('Blocker 3: pre-activation runtime queue guard fails closed BEFORE Foundry prepare/activation and audits rejection', async t => {
  const h = await setupRolloutHarness(t);
  await h.writeConfig(h.plans.planDigestR3);

  // 4 pending delayed outreach workflow_runs present (exact production morphology)
  h.state.runtimeQueue = { blockers: 4, tasks: 0, indexTransactions: 0, workflowRuns: 4, actionEffects: 0 };

  for (const phase of ['preflight', 'apply']) {
    const res = await h.runPhase(phase);
    assert.equal(res.code, 2);
    assert.equal(res.status, 'blocked');
    assert.equal(res.reason, 'RUNTIME_QUEUE_NOT_EMPTY');
    assert.equal(res.failedStage, 'runtime_queue_guard');
    assert.deepEqual(res.runtimeQueue, { blockers: 4, tasks: 0, indexTransactions: 0, workflowRuns: 4, actionEffects: 0 });
  }
  assert.equal(h.state.counters.prepares, 0);
  assert.equal(h.state.counters.activations, 0);
  assert.deepEqual(await readdir(h.stateDir), []);

  // Also test tasks, indexTransactions, and actionEffects individually
  for (const counts of [
    { blockers: 1, tasks: 1, indexTransactions: 0, workflowRuns: 0, actionEffects: 0 },
    { blockers: 2, tasks: 0, indexTransactions: 2, workflowRuns: 0, actionEffects: 0 },
    { blockers: 1, tasks: 0, indexTransactions: 0, workflowRuns: 0, actionEffects: 1 },
  ]) {
    h.state.runtimeQueue = counts;
    const res = await h.runPhase('preflight');
    assert.equal(res.code, 2);
    assert.equal(res.reason, 'RUNTIME_QUEUE_NOT_EMPTY');
    assert.deepEqual(res.runtimeQueue, counts);
  }

  // Unpatched probe missing runtimeQueue must fail closed
  h.state.omitRuntimeQueue = true;
  const missingQueue = await h.runPhase('preflight');
  assert.equal(missingQueue.code, 2);
  assert.equal(missingQueue.reason, 'MAINTENANCE_RUNTIME_QUEUE_UNAVAILABLE');
  h.state.omitRuntimeQueue = false;

  // Mid-window arrival: queue is empty at preflight/prepare, then a pending workflow_run arrives before activate!
  h.state.runtimeQueue = { blockers: 0, tasks: 0, indexTransactions: 0, workflowRuns: 0, actionEffects: 0 };
  const ready = await h.runPhase('preflight');
  assert.equal(ready.code, 0);
  assert.equal(ready.status, 'ready');

  // Inject a pending outreach run right after prepare completes (during expectGate/before activate)
  const origBundleGet = h.state.bundles.get.bind(h.state.bundles);
  let injected = false;
  h.state.bundles.get = key => {
    if (!injected && key === h.ids.preparedBundleR4) {
      injected = true;
      h.state.runtimeQueue = { blockers: 1, tasks: 0, indexTransactions: 0, workflowRuns: 1, actionEffects: 0 };
    }
    return origBundleGet(key);
  };
  const blockedBeforeActivate = await h.runPhase('apply');
  assert.equal(blockedBeforeActivate.code, 2);
  assert.equal(blockedBeforeActivate.reason, 'RUNTIME_QUEUE_NOT_EMPTY');
  assert.equal(h.state.counters.activations, 0);

  // Verify every rejection reason is recorded in auditLogPath
  const audit = await h.readAuditLines();
  const queueRejections = audit.filter(e => e.reason === 'RUNTIME_QUEUE_NOT_EMPTY');
  assert.ok(queueRejections.length >= 6);
  assert.equal(queueRejections[0].runtimeQueue.workflowRuns, 4);
});

test('Blocker 2: stale evaluation safe rejection, governed supersede-prepared, same-artifact re-prepare/activate, and mid-window drift', async t => {
  const h = await setupRolloutHarness(t);
  await h.writeConfig(h.plans.planDigestR3);
  h.addPrepared(h.ids.preparedIdR3, h.ids.preparedReleaseR3, h.ids.preparedBundleR3, h.plans.evalGuardR3);
  const { journalPath, bytes: originalJournalBytes } = await h.seedStaleJournalAndSlot(h.plans.evalGuardR3);
  const recovery = {
    installationId: h.ids.preparedIdR3,
    release: h.ids.preparedReleaseR3,
    bundleDigest: h.ids.preparedBundleR3,
  };

  // 1. Safe rejection on 409 STALE_CASE_EVIDENCE (r3 suite with drifted WebPage/GrowthHypothesis revisions)
  h.state.evalReadyError = { status: 409, reason: 'STALE_CASE_EVIDENCE' };
  for (const phase of ['preflight', 'apply']) {
    const rejected = await h.runPhase(phase, { ...h.baseInput, recovery });
    assert.equal(rejected.code, 2);
    assert.equal(rejected.status, 'blocked');
    assert.equal(rejected.reason, 'STALE_CASE_EVIDENCE');
    assert.equal(rejected.failedStage, 'release_evaluation');
    assert.equal(rejected.foundryStatus, 409);
  }
  assert.equal(h.state.counters.activations, 0);
  assert.equal(await readFile(journalPath, 'utf8'), originalJournalBytes);

  // 2. Safe rejection if suite advances to r4 while trying to recover old r3 receipt
  h.state.evalReadyError = null;
  h.state.activeEvalPlan = h.plans.evalGuardR4;
  await h.writeConfig(h.plans.planDigestR4);
  for (const phase of ['preflight', 'apply']) {
    const mismatch = await h.runPhase(phase, { ...h.baseInput, recovery });
    assert.equal(mismatch.code, 2);
    assert.equal(mismatch.reason, 'JOURNAL_EVALUATION_PLAN_MISMATCH');
  }
  assert.equal(h.state.counters.activations, 0);
  assert.equal(await readFile(journalPath, 'utf8'), originalJournalBytes);

  // 3. Governed supersede-prepared negative cases
  const supersedePayload = {
    installationId: h.ids.preparedIdR3,
    release: h.ids.preparedReleaseR3,
    bundleDigest: h.ids.preparedBundleR3,
    expectedEvaluationPlanDigest: h.plans.planDigestR3,
    reason: 'STALE_CASE_EVIDENCE',
    approvedBy: 'independent-approver-1',
  };

  // Reject default-admin as approver
  const badApprover = await h.runPhase('supersede-prepared', {
    ...h.baseInput,
    supersedePrepared: { ...supersedePayload, approvedBy: 'default-admin' },
  });
  assert.equal(badApprover.code, 2);
  assert.equal(badApprover.reason, 'INVALID_PREPARED_SUPERSEDE');

  // Reject when candidate maintenance host lacks supportsSupersedePrepared: true
  h.state.supportsSupersedeCandidate = false;
  const noCap = await h.runPhase('supersede-prepared', { ...h.baseInput, supersedePrepared: supersedePayload });
  assert.equal(noCap.code, 2);
  assert.equal(noCap.reason, 'NATIVE_PREPARED_SUPERSEDE_UNAVAILABLE');
  assert.equal(h.state.counters.supersedes, 0);
  assert.equal(await readFile(journalPath, 'utf8'), originalJournalBytes);
  h.state.supportsSupersedeCandidate = true;

  // Reject wrong expectedEvaluationPlanDigest
  const wrongPlan = await h.runPhase('supersede-prepared', {
    ...h.baseInput,
    supersedePrepared: { ...supersedePayload, expectedEvaluationPlanDigest: sha('wrong-plan') },
  });
  assert.equal(wrongPlan.code, 2);
  assert.equal(wrongPlan.reason, 'JOURNAL_EVALUATION_PLAN_MISMATCH');
  assert.equal(h.state.counters.supersedes, 0);

  // Reject RECOVERY_EVALUATION_GUARD_MISMATCH when receipt guard diverges from r3 plan
  await h.writeConfig(h.plans.planDigestR3);
  h.state.activeEvalPlan = h.plans.evalGuardR3;
  const r3Inst = h.state.installations.find(i => i.id === h.ids.preparedIdR3);
  const origR3Guard = r3Inst.details.evaluationGuard;
  r3Inst.details.evaluationGuard = h.plans.evalGuardR4;
  for (const phase of ['preflight', 'apply']) {
    const guardMismatch = await h.runPhase(phase, { ...h.baseInput, recovery });
    assert.equal(guardMismatch.code, 2);
    assert.equal(guardMismatch.reason, 'RECOVERY_EVALUATION_GUARD_MISMATCH');
  }
  assert.equal(await readFile(journalPath, 'utf8'), originalJournalBytes);
  r3Inst.details.evaluationGuard = origR3Guard;
  await h.writeConfig(h.plans.planDigestR4);
  h.state.activeEvalPlan = h.plans.evalGuardR4;

  // Reject supersede-prepared when rollout lock is busy
  const { DatabaseSync } = await import('node:sqlite');
  const lockDb = new DatabaseSync(join(h.stateDir, 'rollout-lock.sqlite'));
  try {
    lockDb.exec('BEGIN IMMEDIATE');
    const busy = await h.runPhase('supersede-prepared', { ...h.baseInput, supersedePrepared: supersedePayload });
    assert.equal(busy.code, 2);
    assert.equal(busy.reason, 'ROLLOUT_LOCK_BUSY');
  } finally {
    lockDb.close();
  }
  assert.equal(h.state.counters.supersedes, 0);
  assert.equal(await readFile(journalPath, 'utf8'), originalJournalBytes);

  // Reject supersede-prepared when a competing upgrade_prepared row exists
  const competingId = randomUUID();
  h.addPrepared(competingId, sha('competing-rel'), sha('competing-bundle'), h.plans.evalGuardR3);
  const notUnique = await h.runPhase('supersede-prepared', { ...h.baseInput, supersedePrepared: supersedePayload });
  assert.equal(notUnique.code, 2);
  assert.equal(notUnique.reason, 'PREPARED_SUPERSEDE_NOT_UNIQUE');
  assert.equal(h.state.counters.supersedes, 0);
  h.state.installations = h.state.installations.filter(i => i.id !== competingId);

  // 4. Governed supersede-prepared succeeds even while 4 delayed outreach runs are draining!
  h.state.runtimeQueue = { blockers: 4, tasks: 0, indexTransactions: 0, workflowRuns: 4, actionEffects: 0 };
  const superseded = await h.runPhase('supersede-prepared', { ...h.baseInput, supersedePrepared: supersedePayload });
  assert.equal(superseded.code, 0, JSON.stringify(superseded));
  assert.equal(superseded.status, 'superseded');
  assert.equal(superseded.installationId, h.ids.preparedIdR3);
  assert.equal(superseded.supersededPrepared.reason, 'STALE_CASE_EVIDENCE');
  assert.equal(superseded.supersededPrepared.approvedBy, 'independent-approver-1');
  assert.equal(h.state.counters.supersedes, 1);
  assert.deepEqual(h.state.counters.supersedePayloads[0], {
    ...supersedePayload,
    _ontology: 'MDNCompany',
  });

  // Original journal is archived byte-for-byte (ZERO deletion) and <digest>.json slot is freed!
  const archivedPath = join(h.stateDir, `${h.baseInput.digest}.superseded-${h.ids.preparedIdR3}.json`);
  assert.equal(superseded.archivedJournalPath, archivedPath);
  assert.equal(await readFile(archivedPath, 'utf8'), originalJournalBytes);
  assert.ok(!(await readdir(h.stateDir)).includes(`${h.baseInput.digest}.json`));

  // Idempotent retry of supersede-prepared succeeds cleanly
  const supersededRetry = await h.runPhase('supersede-prepared', { ...h.baseInput, supersedePrepared: supersedePayload });
  assert.equal(supersededRetry.code, 0);
  assert.equal(supersededRetry.status, 'superseded');

  // 5. While 4 outreach runs are still pending, normal preflight/apply for r4 STILL blocks with RUNTIME_QUEUE_NOT_EMPTY
  const stillQueued = await h.runPhase('preflight');
  assert.equal(stillQueued.code, 2);
  assert.equal(stillQueued.reason, 'RUNTIME_QUEUE_NOT_EMPTY');

  // 6. Queue naturally drains to 0 -> re-prepare same signed artifact with r4, inject mid-window drift (409 SOLUTION_EVALUATION_STALE)
  h.state.runtimeQueue = { blockers: 0, tasks: 0, indexTransactions: 0, workflowRuns: 0, actionEffects: 0 };
  assert.equal((await h.runPhase('preflight')).status, 'ready');
  h.state.activateError = { status: 409, reason: 'SOLUTION_EVALUATION_STALE' };
  const midWindowDrift = await h.runPhase('apply');
  assert.equal(midWindowDrift.code, 2);
  assert.equal(midWindowDrift.reason, 'SOLUTION_EVALUATION_STALE');
  assert.equal(midWindowDrift.failedStage, 'activate_solution_upgrade');
  assert.equal(midWindowDrift.foundryStatus, 409);
  assert.equal(h.state.counters.activations, 0);

  // 7. Clear drift -> clean activation with ZERO duplicate apply (activations === 1)
  h.state.activateError = null;
  const applied = await h.runPhase('apply');
  assert.equal(applied.code, 0, JSON.stringify(applied));
  assert.equal(applied.status, 'applied');
  assert.equal(applied.installationId, h.ids.preparedIdR4);
  assert.equal(h.state.counters.prepares, 1);
  assert.equal(h.state.counters.activations, 1);

  // Original stale receipt r3 is still preserved in installations as state='superseded' with its original evaluationGuard!
  const preservedR3 = h.state.installations.find(i => i.id === h.ids.preparedIdR3);
  assert.equal(preservedR3.state, 'superseded');
  assert.equal(preservedR3.details.evaluationGuard.evaluationPlanDigest, h.plans.planDigestR3);
  assert.equal(preservedR3.details.supersededPrepared.reason, 'STALE_CASE_EVIDENCE');

  // Verify full audit log contains STALE_CASE_EVIDENCE, JOURNAL_EVALUATION_PLAN_MISMATCH, RECOVERY_EVALUATION_GUARD_MISMATCH, NATIVE_PREPARED_SUPERSEDE_UNAVAILABLE, superseded, RUNTIME_QUEUE_NOT_EMPTY, SOLUTION_EVALUATION_STALE, and applied
  const audit = await h.readAuditLines();
  const reasons = new Set(audit.map(e => e.reason).filter(Boolean));
  assert.ok(reasons.has('STALE_CASE_EVIDENCE'));
  assert.ok(reasons.has('JOURNAL_EVALUATION_PLAN_MISMATCH'));
  assert.ok(reasons.has('RECOVERY_EVALUATION_GUARD_MISMATCH'));
  assert.ok(reasons.has('NATIVE_PREPARED_SUPERSEDE_UNAVAILABLE'));
  assert.ok(reasons.has('RUNTIME_QUEUE_NOT_EMPTY'));
  assert.ok(reasons.has('SOLUTION_EVALUATION_STALE'));
  assert.ok(audit.some(e => e.phase === 'supersede-prepared' && e.status === 'superseded'));
  assert.ok(audit.some(e => e.phase === 'apply' && e.status === 'applied'));
});

test('Blocker 3 isolated mode and restore phase also fail closed on non-empty runtime queue', async t => {
  const h = await setupRolloutHarness(t);
  const isolatedCfg = await h.writeConfig(h.plans.planDigestR3);
  delete isolatedCfg.mode;
  delete isolatedCfg.production;
  isolatedCfg.isolated = true;
  await writeFile(join(h.residentRoot, 'mdn-company-apollo-rollout.config.json'), JSON.stringify(isolatedCfg), { mode: 0o600 });

  h.state.runtimeQueue = { blockers: 4, tasks: 0, indexTransactions: 0, workflowRuns: 4, actionEffects: 0 };
  for (const phase of ['preflight', 'apply']) {
    const blocked = await h.runPhase(phase);
    assert.equal(blocked.code, 2);
    assert.equal(blocked.reason, 'RUNTIME_QUEUE_NOT_EMPTY');
    assert.equal(blocked.runtimeQueue.workflowRuns, 4);
  }
  assert.equal(h.state.counters.prepares, 0);
  assert.equal(h.state.counters.activations, 0);
});

test('auditLogPath rejects paths inside stateDirectory or non-private permissions in production mode', async t => {
  const h = await setupRolloutHarness(t);
  await h.writeConfig(h.plans.planDigestR3, { auditLogPath: join(h.stateDir, 'inside.ndjson') });
  const inside = await h.runPhase('preflight');
  assert.equal(inside.code, 2);
  assert.equal(inside.reason, 'INVALID_AUDIT_LOG_PATH');

  await writeFile(h.auditLogPath, '', { mode: 0o644 });
  await chmod(h.auditLogPath, 0o644);
  await h.writeConfig(h.plans.planDigestR3);
  const nonPrivate = await h.runPhase('preflight');
  assert.equal(nonPrivate.code, 2);
  assert.equal(nonPrivate.reason, 'PRODUCTION_CONFIG_NOT_PRIVATE');
});

test('unwritable auditLogPath preserves committed receipts and blocked rejection reasons without crashing', async t => {
  const h = await setupRolloutHarness(t);
  const readonlyAuditDir = join(h.root, 'readonly-audit');
  const readonlyAuditLog = join(readonlyAuditDir, 'new-audit.ndjson');
  await mkdir(readonlyAuditDir, { mode: 0o500 });
  await chmod(readonlyAuditDir, 0o500);
  t.after(() => chmod(readonlyAuditDir, 0o700).catch(() => {}));

  const parseAuditWarning = stderr => {
    const lines = stderr.trim().split('\n').filter(Boolean);
    const parsed = lines.map(line => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(item => item?.warning === 'AUDIT_LOG_WRITE_FAILED');
    assert.equal(parsed.length, 1, `Expected sanitized AUDIT_LOG_WRITE_FAILED warning in stderr: ${stderr}`);
    assert.ok(!stderr.includes(readonlyAuditDir), 'stderr must not leak audit directory path');
    assert.ok(!stderr.includes(readonlyAuditLog), 'stderr must not leak audit file path');
    return parsed[0];
  };

  // (a) Blocked rejection: Blocker 3 RUNTIME_QUEUE_NOT_EMPTY with 0500 audit directory
  await h.writeConfig(h.plans.planDigestR3, { auditLogPath: readonlyAuditLog });
  h.state.runtimeQueue = { blockers: 4, tasks: 0, indexTransactions: 0, workflowRuns: 4, actionEffects: 0 };
  const blockedQueue = await h.runPhase('preflight');
  assert.equal(blockedQueue.code, 2);
  assert.equal(blockedQueue.status, 'blocked');
  assert.equal(blockedQueue.reason, 'RUNTIME_QUEUE_NOT_EMPTY');
  assert.equal(blockedQueue.failedStage, 'runtime_queue_guard');
  assert.deepEqual(blockedQueue.runtimeQueue, { blockers: 4, tasks: 0, indexTransactions: 0, workflowRuns: 4, actionEffects: 0 });
  assert.equal(blockedQueue.auditWriteFailed, true);
  assert.equal(blockedQueue.auditErrorCode, 'EACCES');
  assert.deepEqual(parseAuditWarning(blockedQueue.stderr), {
    warning: 'AUDIT_LOG_WRITE_FAILED',
    phase: 'preflight',
    status: 'blocked',
    auditErrorCode: 'EACCES',
  });

  // (b) Blocked rejection: Blocker 2 409 STALE_CASE_EVIDENCE with 0500 audit directory
  h.addPrepared(h.ids.preparedIdR3, h.ids.preparedReleaseR3, h.ids.preparedBundleR3, h.plans.evalGuardR3);
  const { journalPath, bytes: originalJournalBytes } = await h.seedStaleJournalAndSlot(h.plans.evalGuardR3);
  h.state.evalReadyError = { status: 409, reason: 'STALE_CASE_EVIDENCE' };
  const recovery = {
    installationId: h.ids.preparedIdR3,
    release: h.ids.preparedReleaseR3,
    bundleDigest: h.ids.preparedBundleR3,
  };
  const blockedStale = await h.runPhase('preflight', { ...h.baseInput, recovery });
  assert.equal(blockedStale.code, 2);
  assert.equal(blockedStale.status, 'blocked');
  assert.equal(blockedStale.reason, 'STALE_CASE_EVIDENCE');
  assert.equal(blockedStale.failedStage, 'release_evaluation');
  assert.equal(blockedStale.foundryStatus, 409);
  assert.equal(blockedStale.auditWriteFailed, true);
  assert.equal(blockedStale.auditErrorCode, 'EACCES');
  assert.equal(await readFile(journalPath, 'utf8'), originalJournalBytes);
  assert.deepEqual(parseAuditWarning(blockedStale.stderr), {
    warning: 'AUDIT_LOG_WRITE_FAILED',
    phase: 'preflight',
    status: 'blocked',
    auditErrorCode: 'EACCES',
  });

  // (c) Committed operation: governed supersede-prepared with 0500 audit directory
  h.state.evalReadyError = null;
  h.state.activeEvalPlan = h.plans.evalGuardR4;
  await h.writeConfig(h.plans.planDigestR4, { auditLogPath: readonlyAuditLog });
  const supersedePayload = {
    installationId: h.ids.preparedIdR3,
    release: h.ids.preparedReleaseR3,
    bundleDigest: h.ids.preparedBundleR3,
    expectedEvaluationPlanDigest: h.plans.planDigestR3,
    reason: 'STALE_CASE_EVIDENCE',
    approvedBy: 'independent-approver-1',
  };
  const superseded = await h.runPhase('supersede-prepared', { ...h.baseInput, supersedePrepared: supersedePayload });
  assert.equal(superseded.code, 0);
  assert.equal(superseded.status, 'superseded');
  assert.equal(superseded.installationId, h.ids.preparedIdR3);
  assert.equal(superseded.supersededPrepared.reason, 'STALE_CASE_EVIDENCE');
  assert.equal(superseded.auditWriteFailed, true);
  assert.equal(superseded.auditErrorCode, 'EACCES');
  const archivedPath = join(h.stateDir, `${h.baseInput.digest}.superseded-${h.ids.preparedIdR3}.json`);
  assert.equal(await readFile(archivedPath, 'utf8'), originalJournalBytes);
  assert.deepEqual(parseAuditWarning(superseded.stderr), {
    warning: 'AUDIT_LOG_WRITE_FAILED',
    phase: 'supersede-prepared',
    status: 'superseded',
    auditErrorCode: 'EACCES',
  });

  // (d) Committed operation: apply with 0500 audit directory
  h.state.runtimeQueue = { blockers: 0, tasks: 0, indexTransactions: 0, workflowRuns: 0, actionEffects: 0 };
  const applied = await h.runPhase('apply');
  assert.equal(applied.code, 0);
  assert.equal(applied.status, 'applied');
  assert.equal(applied.installationId, h.ids.preparedIdR4);
  assert.equal(applied.release, h.ids.preparedReleaseR4);
  assert.equal(applied.bundleDigest, h.ids.preparedBundleR4);
  assert.equal(h.state.counters.activations, 1);
  assert.equal(applied.auditWriteFailed, true);
  assert.equal(applied.auditErrorCode, 'EACCES');
  assert.deepEqual(parseAuditWarning(applied.stderr), {
    warning: 'AUDIT_LOG_WRITE_FAILED',
    phase: 'apply',
    status: 'applied',
    auditErrorCode: 'EACCES',
  });

  // (e) Committed verify with 0500 audit directory also preserves stdout receipt
  const verified = await h.runPhase('verify');
  assert.equal(verified.code, 0);
  assert.equal(verified.status, 'verified');
  assert.equal(verified.installationId, h.ids.preparedIdR4);
  assert.equal(verified.auditWriteFailed, true);
  assert.equal(verified.auditErrorCode, 'EACCES');
  assert.deepEqual(parseAuditWarning(verified.stderr), {
    warning: 'AUDIT_LOG_WRITE_FAILED',
    phase: 'verify',
    status: 'verified',
    auditErrorCode: 'EACCES',
  });

  // (f) Mid-run symlink replacement (O_NOFOLLOW -> ELOOP) during committed apply preserves receipt & never follows symlink
  const h2 = await setupRolloutHarness(t);
  const toctouDir = join(h2.root, 'toctou-audit');
  const toctouLog = join(toctouDir, 'audit.ndjson');
  const symlinkTarget = join(h2.root, 'outside-target.txt');
  await mkdir(toctouDir, { mode: 0o700 });
  await chmod(toctouDir, 0o700);
  await writeFile(symlinkTarget, 'do-not-write\n', { mode: 0o600 });
  await h2.writeConfig(h2.plans.planDigestR3, { auditLogPath: toctouLog });
  h2.state.beforeActivateHook = async () => {
    await symlink(symlinkTarget, toctouLog);
  };
  const appliedWithEloop = await h2.runPhase('apply');
  assert.equal(appliedWithEloop.code, 0);
  assert.equal(appliedWithEloop.status, 'applied');
  assert.equal(appliedWithEloop.installationId, h2.ids.preparedIdR4);
  assert.equal(h2.state.counters.activations, 1);
  assert.equal(appliedWithEloop.auditWriteFailed, true);
  assert.equal(appliedWithEloop.auditErrorCode, 'ELOOP');
  assert.equal(await readFile(symlinkTarget, 'utf8'), 'do-not-write\n');
  assert.ok(!appliedWithEloop.stderr.includes(toctouDir), 'stderr must not leak toctou directory path');
  assert.ok(!appliedWithEloop.stderr.includes(symlinkTarget), 'stderr must not leak symlink target path');
  const eloopWarn = appliedWithEloop.stderr.trim().split('\n').filter(Boolean)
    .map(line => { try { return JSON.parse(line); } catch { return null; } })
    .find(item => item?.warning === 'AUDIT_LOG_WRITE_FAILED');
  assert.deepEqual(eloopWarn, {
    warning: 'AUDIT_LOG_WRITE_FAILED',
    phase: 'apply',
    status: 'applied',
    auditErrorCode: 'ELOOP',
  });

  // (g) Mid-run permission widening (0644 in production) triggers AUDIT_LOG_UNSAFE_FILE without losing receipt or writing
  const h3 = await setupRolloutHarness(t);
  const widenedLog = join(h3.residentRoot, 'widened-audit.ndjson');
  await writeFile(widenedLog, '', { mode: 0o600 });
  await chmod(widenedLog, 0o600);
  await h3.writeConfig(h3.plans.planDigestR3, { auditLogPath: widenedLog });
  h3.state.beforeActivateHook = async () => {
    await chmod(widenedLog, 0o644);
  };
  const appliedWithWidened = await h3.runPhase('apply');
  assert.equal(appliedWithWidened.code, 0);
  assert.equal(appliedWithWidened.status, 'applied');
  assert.equal(appliedWithWidened.installationId, h3.ids.preparedIdR4);
  assert.equal(h3.state.counters.activations, 1);
  assert.equal(appliedWithWidened.auditWriteFailed, true);
  assert.equal(appliedWithWidened.auditErrorCode, 'AUDIT_LOG_UNSAFE_FILE');
  assert.equal(await readFile(widenedLog, 'utf8'), '');
  assert.ok(!appliedWithWidened.stderr.includes(widenedLog), 'stderr must not leak widened audit log path');
});

test('apollo slot staging permits runtime/sync/comm-intake-archive.required.json + .swift with 0600 modes and resolves extract-pipeline-inputs.mjs from isolated temp slot', async t => {
  const h = await setupRolloutHarness(t);
  const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
  const suppression = buildSuppressionFiles([
    { id: 'comm-in-archived-001', channel: 'wechat', sourceId: 'wx-archived-001' },
  ]);

  const realSlotFiles = {
    'runtime/mcp-permissions-matrix.json': Buffer.from(
      JSON.stringify({ ontology: { version: '0.8.3', definitionDigest: h.baseInput.expected.definitionDigest } }),
    ).toString('base64'),
    'runtime/lib/atomic-store.mjs': (await readFile(join(repoRoot, 'mdn-foundry/deploy/lib/atomic-store.mjs'))).toString('base64'),
    'runtime/lib/contact-routing-vault.mjs': (await readFile(join(repoRoot, 'mdn-foundry/deploy/lib/contact-routing-vault.mjs'))).toString('base64'),
    'runtime/sync/collector-receipt.mjs': (await readFile(join(repoRoot, 'mdn-foundry/sync/collector-receipt.mjs'))).toString('base64'),
    'runtime/sync/comm-archive-suppression.mjs': (await readFile(join(repoRoot, 'mdn-foundry/sync/comm-archive-suppression.mjs'))).toString('base64'),
    'runtime/sync/comm-intake-archive.required.json': Buffer.from(suppression.marker, 'utf8').toString('base64'),
    'runtime/sync/collect-comm-intake.mjs': (await readFile(join(repoRoot, 'mdn-foundry/sync/collect-comm-intake.mjs'))).toString('base64'),
    'runtime/sync/unified-channel-bus.mjs': (await readFile(join(repoRoot, 'mdn-foundry/sync/unified-channel-bus.mjs'))).toString('base64'),
    'runtime/sync/foundry-pipeline-trigger.mjs': (await readFile(join(repoRoot, 'mdn-foundry/sync/foundry-pipeline-trigger.mjs'))).toString('base64'),
    'runtime/sync/pii-sanitizer.mjs': (await readFile(join(repoRoot, 'mdn-foundry/sync/pii-sanitizer.mjs'))).toString('base64'),
    'runtime/sync/personal-intake-action.mjs': (await readFile(join(repoRoot, 'mdn-foundry/sync/personal-intake-action.mjs'))).toString('base64'),
    'runtime/sync/wechat-fts-fallback.mjs': (await readFile(join(repoRoot, 'mdn-foundry/sync/wechat-fts-fallback.mjs'))).toString('base64'),
    'runtime/sync/organization-names.mjs': (await readFile(join(repoRoot, 'mdn-foundry/sync/organization-names.mjs'))).toString('base64'),
    'runtime/sync/route-dual-intake.mjs': (await readFile(join(repoRoot, 'mdn-foundry/sync/route-dual-intake.mjs'))).toString('base64'),
    'runtime/sync/wechat-itinerary.mjs': (await readFile(join(repoRoot, 'mdn-foundry/sync/wechat-itinerary.mjs'))).toString('base64'),
    'runtime/sync/wechat-itinerary-ocr.swift': (await readFile(join(repoRoot, 'mdn-foundry/sync/wechat-itinerary-ocr.swift'))).toString('base64'),
    'runtime/sync/extract-pipeline-inputs.mjs': (await readFile(join(repoRoot, 'mdn-foundry/sync/extract-pipeline-inputs.mjs'))).toString('base64'),
    'omcp/runtime/gateway.mjs': Buffer.from('export const gw = 1;\n').toString('base64'),
    'omcp/runtime/app-scopes.json': Buffer.from('{}\n').toString('base64'),
    'omcp/runtime/oauth21.mjs': Buffer.from('export const oauth = 1;\n').toString('base64'),
  };

  const overlaySha = sha(await readFile(h.baseInput.overlayPath));
  await writeFile(
    h.baseInput.runtimePath,
    JSON.stringify({
      format: 'mdn-company-runtime-files-v1',
      overlaySha256: overlaySha,
      files: realSlotFiles,
    }),
  );
  const updatedRuntimeSha = sha(await readFile(h.baseInput.runtimePath));
  await h.writeConfig(h.plans.planDigestR3, { runtimeFiles: Object.keys(realSlotFiles) });

  const applied = await h.runPhase('apply', {
    ...h.baseInput,
    expected: { ...h.baseInput.expected, runtimeSha256: updatedRuntimeSha },
  });
  assert.equal(applied.code, 0, JSON.stringify(applied));
  assert.equal(applied.status, 'applied');

  const stagedSlot = join(h.stateDir, h.baseInput.digest);
  const archiveSt = await stat(join(stagedSlot, 'runtime/sync/comm-intake-archive.required.json'));
  const swiftSt = await stat(join(stagedSlot, 'runtime/sync/wechat-itinerary-ocr.swift'));
  const syncDirSt = await stat(join(stagedSlot, 'runtime/sync'));
  assert.equal(archiveSt.mode & 0o777, 0o600, 'comm-intake-archive.required.json must be staged 0o600');
  assert.equal(swiftSt.mode & 0o777, 0o600, 'wechat-itinerary-ocr.swift must be staged 0o600');
  assert.equal(syncDirSt.mode & 0o777, 0o700, 'runtime/sync directory must be staged 0o700');

  // Dynamic import from isolated os.tmpdir() slot (outside repo tree so Node cannot resolve repo files!)
  const importedExtractor = await import(
    pathToFileURL(join(stagedSlot, 'runtime/sync/extract-pipeline-inputs.mjs')).href
  );
  assert.equal(typeof importedExtractor.extractPipelineInputs, 'function');
  assert.equal(typeof importedExtractor.verifyCommSnapshot, 'function');

  // Verify staged comm-archive-suppression.mjs resolves co-located comm-intake-archive.required.json when anchor exists!
  const importedSuppression = await import(
    pathToFileURL(join(stagedSlot, 'runtime/sync/comm-archive-suppression.mjs')).href
  );
  const anchorHome = join(h.root, 'company-anchor-home');
  const archiveDir = join(anchorHome, 'state', 'comm-intake-archive');
  await mkdir(archiveDir, { recursive: true, mode: 0o700 });
  await chmod(anchorHome, 0o700);
  await chmod(join(anchorHome, 'state'), 0o700);
  await chmod(archiveDir, 0o700);
  await writeFile(join(archiveDir, 'ledger.json'), suppression.ledger, { mode: 0o600 });
  await writeFile(join(anchorHome, 'state', 'comm-intake-archive.anchor.json'), suppression.anchor, { mode: 0o600 });
  const loadedArchive = importedSuppression.loadArchiveSuppression(anchorHome);
  assert.equal(loadedArchive.active, true);
  assert.equal(
    loadedArchive.existing({
      ref: { type: 'CommunicationIntake', id: 'comm-in-archived-001' },
      properties: {
        id: 'comm-in-archived-001',
        channel: 'wechat',
        sourceId: 'wx-archived-001',
        triageState: 'archived_noise',
      },
    }),
    true,
  );
});

test('allowLiveApprovals allows rollout when runtimeQueue blockers are solely migratableWaitingApprovals and blocks active queue work', async t => {
  const h = await setupRolloutHarness(t);
  await h.writeConfig(h.plans.planDigestR3);

  // 1) Default rollout blocks even when all blockers are migratableWaitingApprovals
  h.state.runtimeQueue = {
    blockers: 2,
    tasks: 0,
    indexTransactions: 0,
    workflowRuns: 2,
    actionEffects: 0,
    migratableWaitingApprovals: 2,
  };
  const blockedDefault = await h.runPhase('preflight', h.baseInput);
  assert.equal(blockedDefault.code, 2);
  assert.equal(blockedDefault.reason, 'RUNTIME_QUEUE_NOT_EMPTY');

  // 2) Even with allowLiveApprovals=true, non-approval active work still blocks fail-closed
  h.state.runtimeQueue = {
    blockers: 3,
    tasks: 1,
    indexTransactions: 0,
    workflowRuns: 2,
    actionEffects: 0,
    migratableWaitingApprovals: 2,
  };
  const blockedActiveTask = await h.runPhase('preflight', { ...h.baseInput, allowLiveApprovals: true });
  assert.equal(blockedActiveTask.code, 2);
  assert.equal(blockedActiveTask.reason, 'RUNTIME_QUEUE_NOT_EMPTY');

  // 3) With allowLiveApprovals=true and blockers === migratableWaitingApprovals, preflight + apply succeed and forward online + allowLiveApprovals
  h.state.runtimeQueue = {
    blockers: 2,
    tasks: 0,
    indexTransactions: 0,
    workflowRuns: 2,
    actionEffects: 0,
    migratableWaitingApprovals: 2,
  };
  const ready = await h.runPhase('preflight', { ...h.baseInput, allowLiveApprovals: true });
  assert.equal(ready.code, 0, JSON.stringify(ready));
  assert.equal(ready.status, 'ready');

  const applied = await h.runPhase('apply', { ...h.baseInput, allowLiveApprovals: true });
  assert.equal(applied.code, 0, JSON.stringify(applied));
  assert.equal(applied.status, 'applied');
  assert.equal(h.state.counters.activatePayloads.length, 1);
  assert.equal(h.state.counters.activatePayloads[0].online, true);
  assert.equal(h.state.counters.activatePayloads[0].allowLiveApprovals, true);
});
