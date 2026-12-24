// 由 rehearse-native.sh 在空环境中调用。业务输入、授权与下游裁定全部为合成数据。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { score } from './bridge.mjs';
import { replayCorrection, verifyReconciliation } from './correction.mjs';
import { fixture, prepare, save, sha, tracks, train } from './train.mjs';
import { seed, transition } from './native-fixture.mjs';

const args = process.argv.slice(2);
assert.equal(args.length, 6);
const [engineDir, company, rehearsal, trustedBinary, fixtureDir] = args.slice(0, 5).map(p => resolve(p));
assert.match(args[5], /^\d{1,5}$/);
assert.equal(resolve(process.env.HOME), fixtureDir);
const databaseUrl = 'postgres://postgres:synthetic-only@127.0.0.1:' + args[5] + '/postgres';
const installationDir = join(fixtureDir, 'pkg');
const ml = await import(join(company, 'ml/common.mjs'));
const { syncDownstreamOutcomes } = await import(join(company, 'ml/outcome-feedback.mjs'));
const slot = realpathSync(join(rehearsal, 'fleet/active'));
const enginePath = join(slot, 'engine');
const directory = join(slot, 'bundle');
const engineDigest = sha(readFileSync(trustedBinary));
assert.equal(sha(readFileSync(enginePath)), engineDigest, '恢复后的程序与独立可信构建不一致');
const summary = JSON.parse(readFileSync(join(rehearsal, 'summary.json')));
assert.equal(summary.synthetic, true);
assert.equal(summary.engineDigest, engineDigest);
assert.equal(summary.probes.at(-1).phase, 'rollback');
assert.equal(summary.probes.at(-1).measured.releaseDigest, summary.releaseDigest);
assert.equal(sha(readFileSync(join(directory, 'manifest.json'))), summary.releaseDigest);
// 从合成固定样本独立重建预期版本，拒绝导入其他包或其他数据。
const expected = prepare(fixtureDir, 'v1', engineDigest, 50);
assert.equal(summary.releaseDigest, expected.releaseDigest);
let db, foundryServer, service;
try {
  const fromEngine = rel => import(pathToFileURL(resolve(engineDir, rel)).href);
  const [
    { loadInstallation },
    { Database },
    { Metadata },
    { Indexing },
    { Access, businessGrants, setGrants },
    { createHostApp },
    { readConfig },
  ] = await Promise.all([
    fromEngine('packages/runtime/installation.js'),
    fromEngine('packages/runtime/database.js'),
    fromEngine('packages/runtime/metadata.js'),
    fromEngine('packages/runtime/indexing.js'),
    fromEngine('packages/runtime/access.js'),
    fromEngine('apps/gateway/host.js'),
    fromEngine('packages/core/config.js'),
  ]);

  const manifest = execFileSync(process.execPath, [
    join(company, 'package-installation.mjs'),
    engineDir,
    installationDir,
  ], { encoding: 'utf8' }).trim();
  const installation = await loadInstallation(manifest);
  const { model } = installation;
  assert.equal(model.document.id, 'MDNCompany');

  const schemaName = 'eigos_ml_e2e_' + randomUUID().replaceAll('-', '').slice(0, 16);
  db = new Database(databaseUrl, schemaName, installation.runtimeId('mdn-ml-e2e'));
  await db.initialize();

  const publisher = { owner: 'ml-e2e-publisher', scopes: ['ontology:read', 'ontology:write'] };
  await setGrants(db, publisher.owner, [{ resource: model.document.id, permission: 'manage_definition' }]);
  const capabilities = installation.assemble(db);
  const metadata = new Metadata(db, model.document.id);
  await metadata.publish(model.document, capabilities, await Access.load(db, publisher));
  const indexing = new Indexing(db, metadata);

  async function drainIndexing() {
    let count = 0;
    while (await indexing.runOne()) count += 1;
    return count;
  }

  const owner = 'ml-e2e-operator';
  const writeScopes = ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write'];
  const principals = new Map([
    ['sandbox-crm', { owner, scopes: writeScopes, clientId: 'crm-sync-ingest' }],
    ['ml-e2e-operator-token', { owner, scopes: writeScopes, clientId: 'ml-e2e-operator' }],
  ]);

  const config = readConfig({
    DATABASE_URL: databaseUrl,
    EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: 'e2e-unused-token-'.repeat(2),
    PUBLIC_URL: 'http://127.0.0.1',
  });

  const snapshotStorageRoot = join(fixtureDir, 'pipeline-snapshots');
  const hostResult = createHostApp(
    config,
    db,
    capabilities,
    model.document.id,
    async token => principals.get(token),
    undefined,
    { dataConnections: { allowLocalHttp: true, snapshotStorageRoot, allowedInputRoots: [fixtureDir] } },
  );
  foundryServer = hostResult.app.listen(0, '127.0.0.1');
  await once(foundryServer, 'listening');
  const sandboxBase = `http://127.0.0.1:${foundryServer.address().port}`;
  const sandboxToken = 'ml-e2e-operator-token';

  await setGrants(db, owner, [
    ...businessGrants(model),
    { resource: model.document.id, permission: 'manage_definition' },
    { resource: model.document.id, permission: 'edit_definition' },
    { resource: model.document.id, permission: 'ingest_source' },
    ...model.resolvedDocument.dataSources.map(ds => ({
      resource: `${model.document.id}/datasource/${ds.apiName}`,
      permission: 'ingest_source',
    })),
  ]);

  // 下游结果只回调本次临时网关。
  process.env.MDN_EFFECT_CALLBACK_URL = sandboxBase;
  process.env.MDN_EFFECT_CALLBACK_TOKEN = sandboxToken;

  async function gwPost(path, body) {
    const res = await fetch(`${sandboxBase}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${sandboxToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = { raw: text }; }
    return { status: res.status, data };
  }
  async function gwOk(path, body) {
    const r = await gwPost(path, body);
    assert.equal(r.status, 200, `POST ${path} failed (${r.status}): ${JSON.stringify(r.data)}`);
    return r.data;
  }
  const foundry = await fromEngine('packages/runtime/private-inference.js');
  const { ComputeRegistry } = await fromEngine('packages/runtime/compute-registry.js');
  const scope = { registryPath: join(fixtureDir, 'local.sqlite'), orgId: owner, appId: model.document.id };
  const authorizations = JSON.parse(readFileSync(join(rehearsal, 'v1-grants.json')));
  assert.deepEqual(authorizations, expected.authorizations);
  const { releaseDigest } = foundry.registerBundle({ ...scope, directory, engineDigest, authorizations });
  assert.equal(releaseDigest, summary.releaseDigest);
  foundry.activateBundle({ ...scope, releaseDigest, expectedActiveDigest: null });
  const access = await Access.load(db, principals.get(sandboxToken));
  const registry = new ComputeRegistry(db);
  const published = await metadata.active();
  const artifact = await foundry.publishBundleArtifact({ ...scope, registry, access, model: published, releaseDigest });
  await registry.close();
  const reader = new ComputeRegistry(db);
  const readAccess = await Access.load(db, { owner, scopes: ['ontology:read'] });
  const saved = await reader.getModelArtifact(readAccess, published, { artifactId: artifact.id });
  assert.equal(saved.artifactDigest, releaseDigest);
  assert.deepEqual(saved.metadata, JSON.parse(readFileSync(join(directory, 'manifest.json'))));
  await reader.close();

  // 端点只在本机监听，将真实 Foundry 调用 ID 原样传给独立推理进程。
  const configForScore = { foundry, scope, slot: { directory, enginePath, releaseDigest } };
  service = createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      assert(['/intake', '/opportunity'].includes(req.url));
      const task = req.url.slice(1);
      let raw = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        raw += chunk;
        assert(raw.length <= 64 * 1024);
      }
      const { input, invocationId, modelArtifactDigest } = JSON.parse(raw);
      assert(invocationId);
      assert.equal(modelArtifactDigest, releaseDigest);
      assert(!('amount' in input));
      const text = task === 'intake' ? input.topicSummary : input.contextText;
      const proof = score(configForScore, task, text, invocationId);
      const [low, high] = proof.logits;
      const probability = 1 / (1 + Math.exp(low - high));
      const result = {
        modelName: artifact.modelName, modelVersion: artifact.modelVersion,
        artifactDigest: releaseDigest, priorityScore: probability * 100, topAttributions: [],
        ...(task === 'intake' ? { calibratedProbability: probability, recommendedTriageLane: proof.label } : {
          commercialSegment: input.commercialSegment, isHistoricalJobInterviewLost: input.isHistoricalJobInterviewLost,
          engagementProb: probability, priorityBand: proof.label, coldStartNotice: '合成样本，未经业务校准',
          uncertaintyInterval: { lower: 0, upper: 1, confidenceLevel: 1, method: '全概率区间，无精度估计' },
        }),
      };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch (error) {
      console.error(error);
      res.writeHead(500);
      res.end('{}');
    }
  });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  for (const task of Object.keys(tracks)) {
    const key = task.toUpperCase();
    const endpoint = await gwOk('/ontology/services/register_compute_endpoint', {
      name: ml[key + '_ENDPOINT_NAME'], version: '1.0.0', kind: 'ml_model', executionMode: 'sync',
      endpointUrl: 'http://127.0.0.1:' + service.address().port + '/' + task, timeoutMs: 5000,
      maxResponseBytes: 262144, classification: { sensitivity: 'INTERNAL', compartments: [] },
      inputSchema: ml[key + '_INPUT_SCHEMA'], outputSchema: ml[key + '_OUTPUT_SCHEMA'],
      boundFunctions: ml['BOUND_' + key + '_FUNCTIONS'],
    });
    await gwOk('/ontology/services/bind_endpoint_model', {
      endpointId: endpoint.id, artifactId: artifact.id, artifactDigest: releaseDigest,
      transition: 'bind', reason: '隔离私有推理验证',
    });
  }
  await seed({ gwOk, indexing, company, fixtureDir, sandboxBase });
  await drainIndexing();
  await gwOk('/ontology/actions', {
    action: 'RecordCommunicationIntakePriorityScore',
    requestId: 'act-score-intake-1',
    input: { intake: { type: 'CommunicationIntake', id: 'ci-e2e-commercial-1' } },
  });
  await gwOk('/ontology/actions', {
    action: 'RecordOpportunityPriorityScore',
    requestId: 'act-score-opp-1',
    input: { opportunity: { type: 'Opportunity', id: 'opp-opp_e2e_robotics' } },
  });

  const scoredIntakeObj = await gwOk('/ontology/services/read_object', {
    object: { type: 'CommunicationIntake', id: 'ci-e2e-commercial-1' },
  });
  const scoredOppObj = await gwOk('/ontology/services/read_object', {
    object: { type: 'Opportunity', id: 'opp-opp_e2e_robotics' },
  });
  const intakeInvocationId = scoredIntakeObj.properties.lastMlComputeInvocationId;
  const oppInvocationId = scoredOppObj.properties.lastMlComputeInvocationId;
  assert(intakeInvocationId && oppInvocationId && intakeInvocationId !== oppInvocationId);
  const receipts = [intakeInvocationId, oppInvocationId].map(id => foundry.readInference({ ...scope, id }));
  const labels = receipts.map(r => r.label);
  assert.deepEqual(receipts.map(r => r.task), ['intake', 'opportunity']);
  assert.deepEqual(labels, ['priority_sales_signal', 'p0_immediate_followup']);
  assert.equal(scoredIntakeObj.properties.mlRecommendedTriageLane, labels[0]);
  for (const row of [scoredIntakeObj, scoredOppObj]) assert.equal(row.properties.mlModelArtifactDigest, releaseDigest);

  await transition(gwOk, scoredOppObj.revision);
  let effectsDrained = 0;
  while (await capabilities.effects.runOne()) effectsDrained++;
  assert.equal(effectsDrained, 3);
  const sync = await syncDownstreamOutcomes({ gatewayUrl: sandboxBase, token: sandboxToken });
  const reconciliation = verifyReconciliation(sync);
  const { items } = await gwOk('/ontology/services/list_compute_outcomes', { limit: 100 });
  assert.equal(items.length, 3);
  const outcomes = [];
  for (const { id, task, label } of receipts) {
    const invocation = await gwOk('/ontology/services/get_compute_invocation', { invocationId: id, includeOutcomes: true });
    assert.equal(invocation.status, 'succeeded');
    assert.equal(invocation.modelArtifactDigest, releaseDigest);
    const intake = task === 'intake';
    assert.equal(intake ? invocation.result.recommendedTriageLane : invocation.result.priorityBand, label);
    assert.deepEqual(invocation.outcomes.map(o => o.outcomeLabel).sort(),
      intake ? ['dismissed_no_action'] : ['opportunity_stage_qualified', 'outreach_replied']);
    for (const outcome of invocation.outcomes) {
      assert.equal(outcome.invocationId, id);
      assert.equal(outcome.actualValue, intake ? 0 : 1);
      outcomes.push({ id: outcome.id, invocationId: id, label: outcome.outcomeLabel, value: outcome.actualValue });
    }
  }
  assert.deepEqual(outcomes.map(o => o.id).sort(), items.map(o => o.id).sort());
  // 模拟审核人明确裁定本次误报。其余记录仅供核对，不自动作为训练许可。
  const source = outcomes.find(o => o.label === 'dismissed_no_action');
  assert.equal(source.invocationId, receipts[0].id);
  const correction = {
    synthetic: true, approved: true, reviewer: 'synthetic-intake-reviewer',
    reason: '模拟复核确认该条报价不需跟进', label: 0, id: source.id, invocationId: source.invocationId,
    peer: scoredIntakeObj.properties.peerFingerprint, text: scoredIntakeObj.properties.topicSummary,
  };
  assert(correction.peer && correction.text.includes('报价'));
  const data = fixture('intake');
  data.train.push(correction);
  const datasetDigest = save(join(fixtureDir, 'adjudicated.json'), data.train);
  const { a, b, evaluation } = train('intake', data, 50);
  const candidate = { baseDigest: receipts[0].baseDigest, task: 'intake', labels: tracks.intake.labels, a, b };
  const candidateFile = join(fixtureDir, 'unpublished.json');
  const adapterDigest = save(candidateFile, candidate);
  assert.notEqual(adapterDigest, receipts[0].adapterDigest);
  assert.deepEqual(JSON.parse(readFileSync(candidateFile)), candidate);
  const correctionCheck = replayCorrection({
    fixtureDir, slot: configForScore.slot, original: receipts[0], adapterDigest, datasetDigest,
    correction, holdout: data.holdout,
  });
  assert.equal(correctionCheck.decision, 'blocked_correction');
  assert.deepEqual(correctionCheck.holdout, { correct: 4, total: 4 });
  assert.equal(foundry.resolveAdapter({ ...scope, task: 'intake' }).adapterDigest, receipts[0].adapterDigest);
  const result = {
    candidate: { published: false, correctionCheck, datasetDigest, adapterDigest, outcomeId: source.id, evaluation },
    synthetic: true, customerGrade: false, version: model.document.version, releaseDigest, engineDigest,
    artifactId: artifact.id, receipts, effectsDrained, outcomes, reconciliation, duplicates: sync.recordedCount,
  };
  save(join(fixtureDir, 'result.json'), result);
  console.log(JSON.stringify({ version: result.version, labels, releaseDigest, effectsDrained }));
} finally {
  service?.close();
  foundryServer?.close();
  await db?.close();
}
