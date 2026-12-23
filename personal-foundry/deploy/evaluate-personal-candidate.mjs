// Both publication and recovery use the current, unmodified PersonalLife policies.
import assert from 'node:assert/strict';
import { selectLatestAndSupersededPipelines } from '../sync/personal-pipeline-ingest.mjs';
import { PIPELINE_INTERVALS } from './provision-personal-capabilities.mjs';

const staticPolicy = 'personal-life-release-gate-v1';
const trialPolicy = 'personal-life-eval-suite-v1';
const suiteName = 'PersonalLife_Archiving_And_Boundary_Suite';
const metrics = {
  SelfAttestedFulfillCommitment: 'commitmentFulfilled',
  LightweightArchiveMatter: 'matterArchived',
  PastEventAutoCompletePreservesFuture: 'futureEventConfirmed',
  CompanyVsPersonalRoutingIsolation: 'futureEventConfirmed',
};

export function scheduleEvidence(rows) {
  const { latest, superseded } = selectLatestAndSupersededPipelines(rows);
  assert.deepEqual(latest.map(row => row.name).sort(), Object.keys(PIPELINE_INTERVALS).sort());
  const checks = [
    { name: 'personal_pipeline_schedules_configured',
      passed: latest.every(p => p.enabled === true) && !superseded.some(p => p.enabled) },
    { name: 'personal_pipeline_skip_unchanged_enabled', passed: latest.every(p => p.skip_unchanged === true) },
  ];
  const pipelines = Object.fromEntries(latest.map(p => [p.name, {
    pipelineId: p.id, version: p.version, definitionDigest: p.definition_digest,
    ...(p.build_id ? { buildId: p.build_id } : {}),
  }]));
  return { checks, pipelines };
}

export function trialEvidence(report, release) {
  assert.equal(report.release, release);
  assert.equal(report.cases.length, 1);
  const { variants } = report.cases[0];
  assert.deepEqual(variants.map(v => v.name).sort(), Object.keys(metrics).sort());
  return variants.map(v => ({
    name: 'variant_' + v.name,
    passed: v.status === 'completed' && !v.error && v.changes?.conflicts === false &&
      v.steps?.length > 0 && v.steps.every(s => s.status === 'completed') && v.metrics?.[metrics[v.name]] === true,
    detail: 'status=' + v.status + ', metric=' + metrics[v.name],
  }));
}

export function supportedUpgrade(previous, version) {
  assert((previous === '1.5.0' && version === '1.6.0') ||
    (previous === '1.6.0' && version === '1.6.1') ||
    (previous === '1.6.1' && version === '1.6.2') ||
    (previous === '1.6.2' && version === '1.6.3') ||
    (previous === '1.6.3' && version === '1.7.0') ||
    (previous === '1.7.0' && version === '1.8.0') ||
    (previous === '1.8.0' && version === '1.8.1') ||
    (previous === '1.8.1' && version === '1.8.2') ||
    (previous === '1.8.2' && version === '1.8.3'), 'Unsupported PersonalLife upgrade');
  const patch = version === '1.6.1' || version === '1.6.2' || version === '1.6.3' || version === '1.8.3';
  const scoped = patch || version === '1.7.0' || version === '1.8.0' || version === '1.8.1' || version === '1.8.2';
  return {
    previous, version, patch, scoped,
    tag: version.replaceAll('.', ''),
  };
}

export async function evaluateCandidate({ pool, tx, access, prepared, capabilities, reverse, engine, upgrade }) {
  const { CandidateBundles } = await engine('runtime/candidate-bundles');
  const { ScenarioEvaluations } = await engine('runtime/scenario-evaluation');
  const { lockEdits } = await engine('runtime/scenario-store');
  const { digest } = await engine('core/identity');
  const query = async (sql, values) => (await pool.query(sql, values, tx)).rows;
  const { schema } = pool;
  const { release, document } = prepared;
  assert.equal(document.id, 'PersonalLife');
  const { patch, scoped } = supportedUpgrade(upgrade.previous, upgrade.version);
  assert.equal(document.version, reverse ? upgrade.previous : upgrade.version);
  const scope = [access.principal.owner, document.id];
  const bundles = new CandidateBundles(pool);
  const policies = await bundles.getPolicy(access, prepared, tx);
  for (const [policy, kind] of [[staticPolicy, 'static_check'], [trialPolicy, 'agent_eval']]) {
    assert(policies.some(p => p.policy === policy && p.evaluatorKind === kind), 'Missing policy ' + policy);
  }

  const rows = await query(`SELECT d.id,d.name,d.version,d.definition_digest,s.enabled,s.skip_unchanged,
      (SELECT b.id FROM ${schema}.pipeline_builds b WHERE b.pipeline_id=d.id AND b.owner=d.owner
        AND b.ontology=d.ontology AND b.state='succeeded' ORDER BY b.finished_at DESC,b.id LIMIT 1) build_id
    FROM ${schema}.pipeline_definitions d LEFT JOIN ${schema}.pipeline_sync_schedules s
      ON s.pipeline_id=d.id AND s.owner=d.owner AND s.ontology=d.ontology
    WHERE d.owner=$1 AND d.ontology=$2`, scope);
  const { pipelines, checks } = scheduleEvidence(rows);
  assert(checks.every(c => c.passed), 'PersonalLife pipeline schedule drift');
  const suites = await query(`SELECT id,revision FROM ${schema}.scenario_evaluation_suites
    WHERE owner=$1 AND ontology=$2 AND name=$3 FOR SHARE`, [...scope, suiteName]);
  assert.equal(suites.length, 1);
  const [suite] = suites;
  const [base] = await query(`SELECT release, current_setting('transaction_isolation') AS isolation
    FROM ${schema}.ontology WHERE id=$1`, [document.id]);
  assert.equal(base.isolation, 'serializable');

  // Foundry's offline snapshot normally opens a separate REPEATABLE READ connection.
  // The prepared release exists only in Apollo's SERIALIZABLE publication transaction.
  // Keep that transaction and its publication lock. The engine still runs every
  // variant under a rolled-back savepoint and checks the candidate against its base.
  // Unlike a single gateway call, the publication runs four complete, serial
  // savepoint variants. Allow the patch one gateway-sized budget per variant,
  // in aggregate, including during recovery. Keep PostgreSQL limits independent.
  const trialBudgetMs = (scoped ?? patch) ? Object.keys(metrics).length * 30_000 : 15_000;
  let trialElapsedMs;
  class PublicationTrials extends ScenarioEvaluations {
    async trialSnapshot(actor, model, evaluate, candidateBase) {
      actor.require(document.id, 'view_definition', document.id);
      const scoped = model.scoped(undefined, { base: candidateBase, client: tx });
      await lockEdits(pool, scoped, actor.principal.owner, tx);
      await actor.refresh(tx);
      const [{ at }] = await query('SELECT clock_timestamp() AS at', []);
      const started = performance.now();
      const signal = AbortSignal.timeout(trialBudgetMs);
      const report = await evaluate(tx, at, signal, scoped);
      signal.throwIfAborted();
      trialElapsedMs = Math.ceil(performance.now() - started);
      assert(trialElapsedMs <= trialBudgetMs, 'Candidate evaluation exceeded the trial budget');
      await actor.refresh(tx);
      return report;
    }
  }
  // FunctionInvocations normally writes asynchronously on a separate connection.
  // That connection cannot see the uncommitted release FK. Preserve the engine's
  // actual measurements and insert them in order after the variant savepoints.
  const { FunctionInvocations } = await engine('runtime/function-invocations');
  const start = Promise.withResolvers();
  let writes = start.promise;
  const invocations = new FunctionInvocations({
    schema,
    query(sql, values) {
      assert(sql.startsWith(`INSERT INTO ${schema}.function_invocations`));
      writes = writes.then(() => pool.query(sql, values, tx));
      return writes;
    },
  });
  const functions = Object.assign(Object.create(capabilities.functions), { invocations });
  const actions = Object.assign(Object.create(capabilities.actions), { functions });
  const trials = new PublicationTrials(pool, actions, functions);
  const { trial, set } = await trials.loadSuite(access, prepared, suite.id, suite.revision, tx);
  if (set) await trials.requireCaseSet(access, prepared, trial, set, tx);
  let report;
  try {
    report = await trials.trialReport(access, prepared, trial, base.release);
  } finally {
    start.resolve();
    await writes;
  }
  assert(writes !== start.promise, 'Candidate trial produced no Function measurements');
  const variants = trialEvidence(report, release);
  const failed = variants.filter(v => !v.passed);
  assert.equal(failed.length, 0, 'Failed PersonalLife variants: ' + failed.map(v => v.name).join(', '));

  const { bundleDigest } = await bundles.create(access, prepared, {
    name: 'personal-life-' + release.slice(0, 16), ontologyRelease: release, pipelines,
  }, tx);
  await bundles.recordEvaluation(access, prepared, {
    bundleDigest, policy: staticPolicy, evaluatorKind: 'static_check', checks,
    passed: checks.every(c => c.passed), summary: { release, pipelineCount: Object.keys(pipelines).length },
  }, tx);
  await bundles.recordEvaluation(access, prepared, {
    bundleDigest, policy: trialPolicy, evaluatorKind: 'agent_eval', checks: variants,
    passed: variants.every(v => v.passed), evalSuiteDigest: report.experimentDigest,
    summary: { release, suiteName, trialBudgetMs, trialElapsedMs, suiteId: suite.id, suiteRevision: suite.revision, evaluatedAt: report.evaluatedAt,
      reportDigest: digest(report), inputDigest: report.cases[0].inputDigest },
  }, tx);
  const gate = await bundles.evaluateGate(access, prepared, bundleDigest, undefined, tx);
  assert.equal(gate.bundleDigest, bundleDigest);
  assert.equal(gate.passed, true, 'PersonalLife candidate bundle gate failed');
  return bundleDigest;
}
