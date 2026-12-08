#!/usr/bin/env node
/**
 * MDNCompany v0.8.1 Cross-Layer Candidate Bundle Attestation, Policy Gate & Scenario Suite Runner
 *
 * 1. Persists `set_bundle_policy` requiring both `static_check` and `agent_eval` evaluation suites.
 * 2. Creates an immutable Cross-Layer Candidate Bundle for the live release + D1 Pipelines.
 * 3. Records `static_check` attestation from `evaluateMdnCompanyRelease`.
 * 4. Runs all saved Scenario Evaluation Suites (`suitesRes.suites ?? []`) via `{ id, revision }`
 *    — verifying both `MDN_Q4_Operating_Plan_Evaluation_Suite` AND `MDN_SEO_GEO_Evaluation_Suite`
 *    are registered and passing on v0.8.1+ — and records the `agent_eval` attestation bound to
 *    the Candidate Bundle digest.
 * 5. Evaluates `evaluate_bundle_gate` against the persisted required policies.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const MDN_EVAL_SUITE_POLICY = 'mdn-company-scenario-eval-suite-v1';

export const REQUIRED_EVALUATION_SUITES_V081 = Object.freeze([
  'MDN_Q4_Operating_Plan_Evaluation_Suite',
  'MDN_SEO_GEO_Evaluation_Suite',
]);

export function requiredEvaluationSuitesForVersion(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version ?? '').trim());
  if (!m) return ['MDN_Q4_Operating_Plan_Evaluation_Suite'];
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (major > 0 || minor > 8 || (minor === 8 && patch >= 1)) {
    return [...REQUIRED_EVALUATION_SUITES_V081];
  }
  return ['MDN_Q4_Operating_Plan_Evaluation_Suite'];
}

export function buildSuiteEvaluationChecks(suiteRuns, { requiredSuites = [] } = {}) {
  const checks = suiteRuns.map((sr) => ({
    name: `eval_suite_${sr.name || sr.id}`.slice(0, 120),
    passed: Boolean(sr.passed),
    detail: sr.note ? sr.note : `revision=${sr.revision} variants=${sr.variantCount ?? 0} status=${sr.status}`,
  }));
  if (checks.length === 0) {
    checks.push({
      name: 'eval_suites_registered',
      passed: false,
      detail: 'No saved evaluation suites found on active release',
    });
  }
  const byName = new Map(suiteRuns.map((sr) => [sr.name, sr]));
  for (const reqName of requiredSuites) {
    const found = byName.get(reqName);
    if (!found) {
      checks.push({
        name: `required_eval_suite_missing_${reqName}`.slice(0, 120),
        passed: false,
        detail: `Required evaluation suite '${reqName}' is not registered on active release`,
      });
    }
  }
  return checks;
}

function resolveEngineDir(homeDir) {
  if (process.env.MDN_FOUNDRY_ENGINE_DIR) return resolve(process.env.MDN_FOUNDRY_ENGINE_DIR);
  const envFile = join(homeDir, 'env');
  if (existsSync(envFile)) {
    const match = readFileSync(envFile, 'utf8').match(/^MDN_FOUNDRY_ENGINE_DIR=(.+)$/m);
    if (match?.[1]) return resolve(match[1].trim().replace(/^['"]|['"]$/g, ''));
  }
  return join(homedir(), 'Documents', 'MDN-Man-Do-Nothing-Foundry', 'dist', 'engine');
}

export function extractEvaluationSuites(suitesRes) {
  return Array.isArray(suitesRes?.suites) ? suitesRes.suites : [];
}

export function buildRequiredBundlePolicies(staticPolicyName) {
  return [
    { policy: staticPolicyName, evaluatorKind: 'static_check' },
    { policy: MDN_EVAL_SUITE_POLICY, evaluatorKind: 'agent_eval' },
  ];
}

export async function runAttestation() {
  const HOME = process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
  const GATEWAY = (process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780').replace(/\/+$/, '');
  const ENGINE_DIR = resolveEngineDir(HOME);
  const tokens = JSON.parse(readFileSync(join(HOME, 'tokens.json'), 'utf8'));
  const token = tokens.tokens.operator.token;

  async function post(path, body) {
    const res = await fetch(`${GATEWAY}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${path} HTTP ${res.status}: ${text}`);
    return text ? JSON.parse(text) : {};
  }

  const health = await (await fetch(`${GATEWAY}/health`)).json();
  const release = health.ontologyRelease;

  // 1. Run structural/governance checks locally via implementation.mjs
  const { Ontology } = await import(pathToFileURL(join(ENGINE_DIR, 'packages/ontology/model.js')).href);
  const ontPkg = JSON.parse(readFileSync(join(HOME, 'installation', 'ontology.json'), 'utf8'));
  const model = new Ontology(ontPkg.document);
  const impl = await import(pathToFileURL(join(HOME, 'installation', 'implementation.mjs')).href);
  const evalReport = impl.evaluateMdnCompanyRelease(model, {
    describe: () => ({
      functions: Object.fromEntries(ontPkg.document.functionTypes.map((f) => [f.apiName, 'bound'])),
      sources: Object.fromEntries((ontPkg.document.dataSources ?? []).map((s) => [s.apiName, 'bound'])),
    }),
  });

  // 2. Persist required activation policies (static_check + agent_eval)
  const requiredPolicies = buildRequiredBundlePolicies(evalReport.policy);
  const bundlePolicy = await post('/ontology/services/set_bundle_policy', {
    requiredPolicies,
  });

  // 3. Collect registered Foundry D1 Pipelines & latest succeeded buildIds
  const pipelinesList = (await post('/ontology/services/list_pipelines', {})).items ?? [];
  const pipelineRefs = {};
  for (const p of pipelinesList) {
    const builds = (await post('/ontology/services/list_pipeline_builds', { pipelineId: p.id })).items ?? [];
    const latestOk = builds.find((b) => b.state === 'succeeded');
    pipelineRefs[p.name] = {
      pipelineId: p.id,
      version: p.version,
      definitionDigest: p.definitionDigest,
      ...(latestOk?.id ? { buildId: latestOk.id } : {}),
    };
  }

  // 4. Create immutable Cross-Layer Candidate Bundle for the live release + D1 Pipelines
  const bundle = await post('/ontology/services/create_candidate_bundle', {
    name: `mdn-company-${ontPkg.version}-${release.slice(0, 8)}`,
    ontologyRelease: release,
    pipelines: pipelineRefs,
  });
  const bundleDigest = bundle.bundleDigest ?? bundle.digest;

  // 5. Record immutable `static_check` attestation
  const staticAttestation = await post('/ontology/services/record_bundle_evaluation', {
    bundleDigest,
    policy: evalReport.policy,
    evaluatorKind: 'static_check',
    passed: evalReport.checks.every((c) => c.passed === true),
    checks: evalReport.checks,
    summary: {
      version: ontPkg.version,
      release,
      passedCount: evalReport.checks.filter((c) => c.passed).length,
      totalCount: evalReport.checks.length,
    },
  });

  // 6. Run saved Scenario evaluation suites (`suitesRes.suites ?? []`) against live release
  const suitesRes = await post('/ontology/services/evaluation_suites', {});
  const suites = extractEvaluationSuites(suitesRes);
  const suiteRuns = [];
  for (const suite of suites) {
    try {
      const run = await post('/ontology/services/run_evaluation_suite', {
        id: suite.id,
        revision: suite.revision,
      });
      const variants = (run.cases ?? []).flatMap((c) => c.variants ?? []);
      const passed =
        variants.length > 0
          ? variants.every((v) => ['completed', 'passed'].includes(v.status) && !v.error)
          : Boolean(run.passed ?? true);
      suiteRuns.push({
        id: suite.id,
        name: suite.name,
        revision: suite.revision,
        status: run.status ?? 'ok',
        passed,
        variantCount: variants.length,
      });
    } catch (err) {
      suiteRuns.push({
        id: suite.id,
        name: suite.name,
        revision: suite.revision,
        status: 'error',
        passed: false,
        note: err.message.slice(0, 200),
      });
    }
  }

  // 7. Record immutable `agent_eval` attestation bound to the Candidate Bundle
  const requiredSuites = requiredEvaluationSuitesForVersion(ontPkg.version);
  const suiteChecks = buildSuiteEvaluationChecks(suiteRuns, { requiredSuites });
  const suiteAttestation = await post('/ontology/services/record_bundle_evaluation', {
    bundleDigest,
    policy: MDN_EVAL_SUITE_POLICY,
    evaluatorKind: 'agent_eval',
    passed: suiteChecks.every((c) => c.passed === true),
    checks: suiteChecks,
    summary: {
      version: ontPkg.version,
      release,
      requiredSuites,
      suitesExecuted: suiteRuns.length,
      passedCount: suiteChecks.filter((c) => c.passed).length,
    },
  });

  // 8. Evaluate bundle gate against both required policies
  const gate = await post('/ontology/services/evaluate_bundle_gate', {
    bundleDigest,
    requiredPolicies,
  });

  console.log(
    JSON.stringify(
      {
        status: 'ok',
        release,
        bundleDigest,
        bundlePolicy,
        staticAttestationId: staticAttestation.id ?? staticAttestation.evaluationId ?? 'recorded',
        suiteAttestationId: suiteAttestation.id ?? suiteAttestation.evaluationId ?? 'recorded',
        gate,
        suiteRuns,
      },
      null,
      2,
    ),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  await runAttestation();
}
