import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';

const ontology = 'MDNCompany';
const solution = 'mdn-company-workshop';
const protocol = 'mdn-company-release-evaluation-v1';
const nativeContract = 'solution-activation-evidence-v1';
const hex = /^[a-f0-9]{64}$/u;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/iu;
const suiteNames = [
  'MDN_Q4_Operating_Plan_Evaluation_Suite',
  'MDN_SEO_GEO_Evaluation_Suite',
];

export function evaluationDigest(value) {
  function ordered(item) {
    if (Array.isArray(item)) return item.map(ordered);
    if (item && typeof item === 'object') {
      return Object.fromEntries(Object.keys(item).sort((left, right) => left.localeCompare(right, 'en'))
        .map(key => [key, ordered(item[key])]));
    }
    return item;
  }
  return createHash('sha256').update(JSON.stringify(ordered(value))).digest('hex');
}

function requireEvaluation(condition, reason) {
  if (!condition) throw Object.assign(new Error(reason), { evaluationReason: reason });
}

export async function bindCompanyReleaseEvaluation({ installation, manifestPath, db, coreDigest, computeRuntimeId }) {
  requireEvaluation(isAbsolute(manifestPath), 'ABSOLUTE_MANIFEST_REQUIRED');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const implementation = manifest.implementation;
  requireEvaluation(installation.model.document.id === ontology &&
    manifest.definitionDigest === installation.model.digest &&
    /^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(implementation?.file ?? '') && hex.test(implementation?.sha256) &&
    installation.runtimeId(coreDigest) === computeRuntimeId(coreDigest, implementation.sha256),
  'EVALUATOR_MANIFEST_MISMATCH');
  const bytes = await readFile(join(dirname(manifestPath), implementation.file));
  requireEvaluation(createHash('sha256').update(bytes).digest('hex') === implementation.sha256,
    'EVALUATOR_IMPLEMENTATION_MISMATCH');
  const module = await import('data:text/javascript;base64,' + bytes.toString('base64'));
  requireEvaluation(typeof module.evaluateMdnCompanyRelease === 'function', 'STATIC_EVALUATOR_UNAVAILABLE');
  const capabilities = installation.assemble(db);
  capabilities.evaluateRelease = model => module.evaluateMdnCompanyRelease(model, capabilities);
  return { capabilities, implementationDigest: implementation.sha256, definitionDigest: manifest.definitionDigest };
}

export function verifyCompanyTrial(trial, report, release) {
  requireEvaluation(report.mode === 'offline' && report.release === release && report.experimentDigest === evaluationDigest(trial) &&
    report.cases.length === trial.cases.length, 'SCENARIO_REPORT_MISMATCH');
  const checks = [];
  for (const [caseIndex, item] of trial.cases.entries()) {
    const observed = report.cases[caseIndex];
    requireEvaluation(observed.name === item.name && evaluationDigest(observed.evidence) === evaluationDigest(item.evidence) &&
      (!item.evaluatedAt || Date.parse(observed.evaluatedAt) === Date.parse(item.evaluatedAt)) &&
      hex.test(observed.inputDigest) && observed.variants.length === trial.variants.length, 'SCENARIO_CASE_MISMATCH');
    for (const [variantIndex, expected] of trial.variants.entries()) {
      const actual = observed.variants[variantIndex];
      requireEvaluation(actual.name === expected.name && actual.status === 'completed' &&
        actual.steps.length === expected.steps.length, 'SCENARIO_VARIANT_FAILED');
      for (const [index, step] of expected.steps.entries()) {
        const executed = actual.steps[index];
        requireEvaluation(executed.name === step.name && executed.operation === (step.action ?? step.function) &&
          executed.status === 'completed' && (step.kind !== 'check' || Object.is(executed.value, step.equals)),
        'SCENARIO_ASSERTION_FAILED');
        if (step.kind === 'check') checks.push({ name: 'case_' + caseIndex + '_variant_' + variantIndex + '_assertion_' + index,
          passed: true, detail: step.name });
      }
      requireEvaluation(Object.keys(actual.metrics).length === trial.metrics.length &&
        trial.metrics.every(metric => Object.hasOwn(actual.metrics, metric.name)) &&
        actual.changes.conflicts === false, 'SCENARIO_METRICS_OR_CONFLICT_MISMATCH');
      checks.push({ name: 'case_' + caseIndex + '_variant_' + variantIndex, passed: true,
        detail: 'Verified ' + expected.steps.length + ' steps and ' + trial.metrics.length + ' metrics' });
    }
  }
  return checks;
}

export function mountCompanyReleaseEvaluation(app, {
  db, host, evidence, verifyToken, token, runtimeId, plan,
  Access, CandidateBundles, Objects, ObjectSets, nativeService,
}) {
  requireEvaluation(plan?.dataBasis === 'current-projection' && typeof plan.owner === 'string' && plan.owner.length > 0 &&
    typeof plan.customerId === 'string' && plan.customerId.length > 0 &&
    typeof token === 'string' && token.length > 0 && Array.isArray(plan.suites) &&
    plan.suites.length === suiteNames.length && suiteNames.every(name =>
      plan.suites.filter(suite => suite.name === name).length === 1) && plan.suites.every(suite =>
      uuid.test(suite.id) && uuid.test(suite.setId) && Number.isSafeInteger(suite.revision) && suite.revision > 0 &&
      Number.isSafeInteger(suite.setRevision) && suite.setRevision > 0 &&
      hex.test(suite.trialDigest) && hex.test(suite.setDigest)), 'EVALUATION_PLAN_INCOMPLETE');
  const sets = new ObjectSets(db);
  const bundles = new CandidateBundles(db);
  const planDigest = evaluationDigest(plan);
  const evaluationSuites = plan.suites.map(pin => ({id:pin.id, revision:pin.revision, trialDigest:pin.trialDigest,
    set:{id:pin.setId, revision:pin.setRevision, digest:pin.setDigest}}));
  const tokensEqual = (a, b) => timingSafeEqual(
    createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
  async function loadAccess(principal) {
    const base = await Access.load(db, principal, undefined, [ontology]);
    const access = plan.organizationId ? base.forOrganization(plan.organizationId) : base;
    requireEvaluation(access.principal.owner === plan.owner, 'EVALUATION_OWNER_MISMATCH');
    access.requireWriteScope(access.principal.owner);
    return access;
  }

  async function publicationInputs(access, active, model, bundleDigest) {
    return db.withOwner(access.actorOwner, () => db.transaction(async tx => {
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY', [], tx);
      await access.refresh(tx);
      access.require(ontology, 'edit_definition', ontology);
      access.require(ontology, 'manage_definition', ontology);
      const live = await host.metadata.active(ontology, tx);
      requireEvaluation(active.release === live.release, 'EVALUATION_BASE_CHANGED');
      let installationId;
      if (bundleDigest) {
        const exact = await db.query(`
          SELECT i.id::text FROM ${db.schema}.releases r JOIN ${db.schema}.solution_installations i
            ON i.id=r.solution_installation_id AND i.ontology_release=r.digest
          WHERE r.digest=$1 AND r.prepared_from=$2 AND r.state='prepared'
            AND i.bundle_digest=$3 AND i.ontology=$4 AND i.owner=$5 AND i.solution_id=$6
            AND i.customer_id=$7 AND i.state='upgrade_prepared'`,
        [model.release, active.release, bundleDigest, ontology, plan.owner, solution, plan.customerId], tx);
        requireEvaluation(exact.rows.length === 1, 'PREPARED_INSTALLATION_MISMATCH');
        installationId = exact.rows[0].id;
      }
      const scoped = bundleDigest ? model.scoped(undefined, { base: active.release, client: tx }) : model;
      const graph = new Objects(db, scoped, access, tx);
      const suites = [];
      for (const pin of plan.suites) {
        const { rows: [suite] } = await db.query(`
          SELECT id::text, name, revision, body, machinery_set::text AS "setId"
          FROM ${db.schema}.scenario_evaluation_suites
          WHERE ontology=$1 AND owner=$2 AND id=$3 AND name=$4`,
        [ontology, access.principal.owner, pin.id, pin.name], tx);
        requireEvaluation(suite && Number(suite.revision) === pin.revision && suite.setId === pin.setId &&
          evaluationDigest(suite.body) === pin.trialDigest, 'SAVED_SUITE_CHANGED');
        const { rows: [set] } = await db.query(`
          SELECT revision, expression FROM ${db.schema}.object_sets
          WHERE ontology=$1 AND owner=$2 AND id=$3`, [ontology, access.principal.owner, pin.setId], tx);
        requireEvaluation(set && Number(set.revision) === pin.setRevision &&
          evaluationDigest(set.expression) === pin.setDigest, 'SAVED_OBJECT_SET_CHANGED');
        let members;
        try {
          members = new Set((await sets.members(access, scoped, { op: 'saved', id: pin.setId }, tx, true))
            .map(object => evaluationDigest(object)));
        } catch (error) {
          requireEvaluation(error.message !== 'Guarded Solution evaluation requires a snapshot-local Object Set expression',
            'OBJECT_SET_NOT_SNAPSHOT_LOCAL');
          throw error;
        }
        for (const item of suite.body.cases) {
          requireEvaluation(!item.evaluatedAt, 'HISTORICAL_SCENARIO_SNAPSHOT_REQUIRED');
          requireEvaluation(item.evidence.some(ref => members.has(evaluationDigest(ref.object))), 'CASE_NOT_IN_OBJECT_SET');
          for (const ref of item.evidence) {
            const object = await graph.read(ref.object);
            requireEvaluation(object.revision === ref.revision, 'STALE_CASE_EVIDENCE');
          }
        }
        suites.push({ pin, trial: suite.body });
      }
      requireEvaluation(await access.canReturn(access.dataRequirements(), tx), 'EVALUATION_READ_PERMISSION_DENIED');
      return {installationId, suites};
    }));
  }

  app.all('/forge-rollout/release-evaluation/:release/:bundle', async (req, res) => {
    const authorization = req.headers.authorization;
    if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ') ||
      !tokensEqual(authorization, 'Bearer ' + token)) {
      return res.status(401).json({ protocol, status: 'unauthorized' });
    }
    try {
      const principal = await verifyToken(authorization.slice(7));
      requireEvaluation(principal.scopes.includes('ontology:read') && principal.scopes.includes('ontology:write'),
        'EVALUATION_SCOPE_DENIED');
      const access = await loadAccess(principal);
      const active = await host.metadata.active(ontology);
      let admission;
      try {
        admission = await nativeService?.('workbench_access', {solutionEvaluation:true});
      } catch (error) {
        if (error.status !== 400 && error.status !== 404) throw error;
      }
      const capabilities = admission?.solutionEvaluation;
      requireEvaluation(admission?.release === active.release && capabilities?.contract === nativeContract &&
        capabilities.owner === access.principal.owner && capabilities.actor === access.actorOwner &&
        capabilities.runtimeId === runtimeId, 'NATIVE_ACTIVATION_EVIDENCE_UNAVAILABLE');
      const base = { protocol, activeRelease: active.release, runtimeId, planDigest,
        implementationDigest: evidence.implementationDigest, definitionDigest: evidence.definitionDigest };
      if (req.method === 'GET' && req.params.release === 'ready' && req.params.bundle === 'ready') {
        await publicationInputs(access, active, active);
        return res.json({ ...base, status: 'ready', evaluationSuites });
      }
      const { release, bundle: bundleDigest } = req.params;
      requireEvaluation(req.method === 'POST' && hex.test(release) && hex.test(bundleDigest), 'INVALID_EVALUATION_TARGET');
      const model = await host.metadata.get(release);
      requireEvaluation(model.document.id === ontology && model.runtimeId === runtimeId &&
        model.digest === evidence.definitionDigest, 'PREPARED_RUNTIME_MISMATCH');
      host.metadata.checkBindings(model, evidence.capabilities);
      const bundle = await bundles.get(access, active, bundleDigest);
      requireEvaluation(bundle.ontologyRelease === release && bundle.owner === plan.owner &&
        bundle.state !== 'superseded', 'PREPARED_BUNDLE_MISMATCH');
      const { installationId, suites } = await publicationInputs(access, active, model, bundleDigest);
      const report = evidence.capabilities.evaluateRelease(model);
      requireEvaluation(report.policy === 'mdn-company-release-gate-v1' && report.checks.length > 0 &&
        report.checks.every(check => check.passed === true), 'STATIC_EVALUATION_FAILED');
      const evaluations = [];
      for (const { pin, trial } of suites) {
        const result = await nativeService('trial_candidate_scenarios',
          {release, installationId, suite:{id:pin.id, revision:pin.revision}});
        requireEvaluation(uuid.test(result.evidenceId), 'NATIVE_TRIAL_EVIDENCE_MISSING');
        const checks = verifyCompanyTrial(trial, result, release);
        evaluations.push({ ...pin, experimentDigest: result.experimentDigest,
          evidenceId: result.evidenceId, caseInputDigests: result.cases.map(item => item.inputDigest),
          reportDigest: evaluationDigest(result), checks });
      }
      await publicationInputs(access, active, model, bundleDigest);
      return res.json({ ...base, status: 'evaluated', installationId, release, bundleDigest,
        projectionFingerprint: bundle.projectionFingerprint, staticChecks: report.checks, evaluations });
    } catch (error) {
      return res.status(409).json({ protocol, status: 'blocked',
        ...(error.evaluationReason === 'NATIVE_ACTIVATION_EVIDENCE_UNAVAILABLE' && {code:error.evaluationReason}),
        reason: error.evaluationReason ?? 'FOUNDRY_EVALUATION_REJECTED' });
    }
  });
}
