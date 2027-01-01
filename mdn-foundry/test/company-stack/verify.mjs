// 此脚本只处理隔离演练本次生成的回执。绝不提交至常驻 Hub。
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [apollo, engine, api, scratch, output] = process.argv.slice(2);
const load = name => import(pathToFileURL(join(apollo, name + '.mjs')).href);
const { FleetRegistry } = await load('fleet');
const { ApolloReconciler } = await load('reconciler');
const { buildFleetReport } = await load('fleet-report');
const { validatePlatformBaseline, computeOntologyRuntimeId, executePlatformHotCutover } = await load('platform-baseline');
const read = (...path) => JSON.parse(readFileSync(join(...path), 'utf8'));
const sha = data => createHash('sha256').update(data).digest('hex');

const company = read(output, 'company-p0.json');
const agent = read(output, 'ledger.json');
const summary = read(output, 'summary.json');
const manifest = read(scratch, 'pkg/installation.json');
const ontology = read(scratch, 'pkg/ontology.json');
assert(company.synthetic && company.customerGrade === false && company.scope === 'isolated_company');
assert.equal(company.ontology, 'MDNCompany');
assert.equal(company.version, '0.8.5');
assert.equal(company.version, ontology.version);
assert.equal(company.definitionDigest, ontology.digest);
assert.equal(company.definitionDigest, manifest.definitionDigest);
assert.equal(company.implementationDigest, manifest.implementation.sha256);
assert.equal(company.implementationDigest, sha(readFileSync(join(scratch, 'pkg/implementation.mjs'))));
assert.equal(company.engineDigest, read(engine, 'implementation.json').digest);
assert.equal(company.runtimeId, computeOntologyRuntimeId(company.engineDigest, company.implementationDigest));

const crmRead = read(output, 'read.json');
const crmWrite = read(output, 'write.json');
assert(crmRead.sessionId && crmRead.sessionId === crmWrite.sessionId);
assert(crmRead.callId && crmWrite.callId && crmRead.callId !== crmWrite.callId);
assert.equal(crmRead.tool, 'query_ontology');
assert.equal(crmRead.status, 'completed');
assert(crmRead.opportunity && crmRead.opportunity === summary.opportunity_id);
assert.equal(crmRead.stage, 'lead');
assert(summary.active_release && summary.active_release !== company.release);
assert.equal(summary.status, 'passed');
assert.equal(summary.foundry_mode, 'forge_mdn_company');
assert.equal(summary.customer_grade, false);
assert.equal(summary.ontology_id, company.ontology);
assert.equal(summary.governed_write.pre_approval_stage, 'lead');
assert.equal(summary.governed_write.post_approval_stage, 'qualified');
assert(summary.governed_write.machinery_stage_logs > 0 && summary.governed_write.approval_commit_token_id);
assert(summary.trace_correlation.foundry_execution_trace_verified && summary.live_replay.side_effects_executed === false);

assert.equal(company.workflow.publishedRelease, company.release);
for (const samples of [company.control, company.runs]) {
  assert.deepEqual(samples.map(run => run.status), ['active', 'resolved']);
  for (const run of samples) {
    assert.equal(sha(JSON.stringify(run.proof)), run.consumerReceiptDigest);
    assert.equal(run.proof.executionEvidence.consumption, 'independent_review');
    assert.equal(run.proof.executionEvidence.effect, 'verified');
    assert.equal(run.runId, run.proof.runId);
    assert.equal(run.status, run.proof.status);
    assert.deepEqual(run.proof.workflow, company.workflow);
    assert(Number.isFinite(run.latencyMs) && run.latencyMs > 0);
  }
}
assert.equal(new Set([...company.control, ...company.runs].map(run => run.runId)).size, 4);
assert.deepEqual(agent.observed, company.runs.map(({ runId, status, consumerReceiptDigest }) =>
  ({ runId, status, consumerReceiptDigest })));
assert.equal(agent.runStatus, 'completed');
assert.equal(agent.score, 1);
assert(agent.deniedId && agent.deniedId !== agent.runId);
const { denied } = agent;
assert.equal(denied.id, agent.deniedId);
assert.equal(denied.status, 'failed');
assert.equal(denied.blockedCases, 1);
assert.equal(denied.errorCode, 'BUDGET_EXCEEDED');
assert.deepEqual(denied.receipts, []);
assert.deepEqual(denied.entries, []);
assert(Number.isSafeInteger(denied.requestsBefore) && denied.requestsBefore >= 0);
assert.equal(denied.requestsBefore, denied.requestsAfter);
assert.equal(agent.entries.length, 1);
const [entry] = agent.entries;
assert.equal(entry.outcome, 'succeeded');
assert.equal(entry.scope.run_id, agent.runId);
assert(entry.ledger_entry_id && entry.reservation_id);
assert.equal(entry.ledger_entry_id, agent.details[0][0].ledger_entry_id);
assert.equal(entry.reservation_id, agent.details[0][0].reservation_id);
assert.equal(entry.settled.actual_cost_microusd, agent.details[0][0].cost_microusd);
assert(entry.settled.actual_cost_microusd > 0 && entry.settled.actual_cost_microusd <= 1e6);

const archiveDigest = sha(readFileSync(join(scratch, 'company.tar')));
const release = { solution: 'mdn-company-workshop', solutionVersion: company.version, archiveDigest, channel: 'dev' };
const baseline = validatePlatformBaseline({
  baselineId: 'company-' + randomUUID(), stage: 'staging', channel: 'rc',
  apollo: { version: read(apollo, 'package.json').version },
  foundry: { version: read(engine, 'package.json').version, engineDigest: company.engineDigest },
  solutions: [{
    solutionId: release.solution, version: company.version, archiveDigest, ontology: company.ontology,
    ontologyRelease: company.release, definitionDigest: company.definitionDigest,
    implementationSha256: company.implementationDigest, runtimeId: company.runtimeId,
  }],
  workflows: [company.workflow],
});
const { baselineId, baselineDigest } = baseline;
const gate = { baselineId, baselineDigest, scope: company.scope, maxAgeSeconds: 1800,
  requiredServices: ['apollo', 'agents', 'foundry'], maxP95Ratio: 1.25 };
const registry = new FleetRegistry(join(scratch, 'test.sqlite'));
try {
  registry.registerRelease(release);
  registry.registerPlatformBaseline(baseline);
  registry.setChannelRule({ solution: release.solution, fromChannel: 'dev', toChannel: 'rc', soakSeconds: 0, businessGate: gate });
  const keys = generateKeyPairSync('ed25519');
  const installation = { installationId: 'company-isolated', customer: 'synthetic', stage: 'dev' };
  registry.registerInstallation({
    ...installation, channel: 'dev', desiredSolution: release.solution, desiredSolutionVersion: company.version,
    desiredArchiveDigest: archiveDigest, publicKeyPem: keys.publicKey.export({ type: 'spki', format: 'pem' }),
  });
  const at = new Date().toISOString();
  registry.ingestReport(buildFleetReport({
    ...installation, ...release, healthStatus: 'healthy', reportedAt: at, lastVerifiedAt: at,
    privateKeyPem: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
  }), { requireSignature: true });
  const control = new ApolloReconciler({ registry });
  const results = [];
  async function tick(label, expected) {
    const t = await control.reconcileTick();
    const channel = registry.getRelease(archiveDigest).channel;
    const blocks = t.blockedPromotions.map(b => b.reason);
    results.push({ label, channel, blocks });
    assert.equal(channel, expected);
    assert.equal(blocks.length, expected === 'dev' ? 1 : 0);
  }
  await tick('missing', 'dev');

  // 故障注入仅作用于一次性文件。没有真实取消队列或上线切换。
  const slot = join(scratch, 'isolated-slot');
  writeFileSync(slot, 'previous');
  const compensation = await executePlatformHotCutover({
    plan: { readyToExecute: true, phases: [{ id: 'slot' }] },
    steps: { slot: {
      apply() { writeFileSync(slot, archiveDigest); },
      verify() { return false; },
      rollback() { writeFileSync(slot, 'previous'); return { restored: readFileSync(slot, 'utf8') === 'previous' }; },
    } },
  });
  assert.equal(compensation.status, 'rolled_back');
  const before = Math.max(...company.control.map(run => run.latencyMs));
  const after = Math.max(...company.runs.map(run => run.latencyMs));
  const verifiedAt = new Date(Math.min(Date.parse(company.verifiedAt), Date.parse(agent.at))).toISOString();
  const evidence = {
    scope: company.scope, baselineId, baselineDigest,
    workflowsVerified: { total: 1, matchedActiveRelease: 1, failed: 0 },
    realExecution: { executedCount: 2, passedCount: 2, failedCount: 0,
      beforeMetrics: { p95Ms: before, n: 2 }, afterMetrics: { p95Ms: after, n: 2 }, runs: company.runs },
    consumptionAndCost: { meteredCalls: 1, promptTokens: entry.settled.input_tokens,
      completionTokens: entry.settled.output_tokens, estimatedUsd: entry.settled.actual_cost_microusd / 1e6,
      ledgerDigest: sha(JSON.stringify(agent.entries)) },
    invariantsPreserved: { approvalsPreserved: true, canceledTasksNotReplayed: true, rollbackVerified: true },
    independentReadback: { verifiedAt, servicesChecked: gate.requiredServices },
  };
  // 人工构造更早的观察，验证性能退化、后续失败和延迟重交均不能放行。
  function simulated(ms) {
    const copy = structuredClone(evidence);
    copy.independentReadback.verifiedAt = new Date(Date.parse(verifiedAt) - ms).toISOString();
    return copy;
  }
  const bad = simulated(3000);
  bad.realExecution.afterMetrics.p95Ms = 100 * before;
  registry.recordPlatformAcceptance(baselineId, bad);
  await tick('100x-regression', 'dev');
  const prior = simulated(2000);
  registry.recordPlatformAcceptance(baselineId, prior);
  const failed = simulated(1000);
  failed.realExecution.failedCount = 1;
  failed.realExecution.passedCount = 1;
  assert.throws(() => registry.recordPlatformAcceptance(baselineId, failed), /realExecution/);
  await tick('failed-after-receipt', 'dev');
  assert.throws(() => registry.recordPlatformAcceptance(baselineId, prior), /verifiedAt/);
  await tick('late-retry', 'dev');
  const receipt = registry.recordPlatformAcceptance(baselineId, evidence);
  await tick('measured', after / before <= gate.maxP95Ratio ? 'rc' : 'dev');
  const report = { synthetic: true, customerGrade: false, rollbackScope: 'isolated file slot',
    seoRelease: company.release, separateCrmFixture: { release: summary.active_release, crmRead, crmWrite },
    simulatedInvariants: ['approvalsPreserved', 'canceledTasksNotReplayed'],
    pendingApprovalsCarried: 0, canceledTasksInFixture: 0,
    apiSha256: sha(readFileSync(api)), gate, baseline, receipt, results, evalRun: agent.runId };
  writeFileSync(join(output, 'joined.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(results);
  assert.equal(results.at(-1).channel, 'rc', '实测超出示例预算，保持 dev');
} finally {
  registry.close();
}
