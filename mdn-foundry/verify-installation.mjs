import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const engineDirectory = process.argv[2];
const databaseUrl = process.env.MDN_TEST_DATABASE_URL;
if (!engineDirectory || !databaseUrl) throw new Error('需要 Foundry dist/engine 路径和 MDN_TEST_DATABASE_URL');
const endpoint = new URL(databaseUrl);
if (endpoint.protocol !== 'postgres:' || endpoint.hostname !== '127.0.0.1' || endpoint.password !== 'synthetic-only') {
  throw new Error('验证使用回环地址上的临时测试数据库');
}

const fromEngine = path => import(pathToFileURL(resolve(engineDirectory, path)).href);
const [{ loadInstallation }, { Database }, { Metadata }, { Access, businessGrants, setGrants }, { createHostApp }, { readConfig }] =
  await Promise.all([
    fromEngine('packages/runtime/installation.js'),
    fromEngine('packages/runtime/database.js'),
    fromEngine('packages/runtime/metadata.js'),
    fromEngine('packages/runtime/access.js'),
    fromEngine('apps/gateway/host.js'),
    fromEngine('packages/core/config.js'),
  ]);

const fixture = await mkdtemp(join(tmpdir(), 'mdn-company-test-'));
let db;
let server;

try {
  const manifest = execFileSync(process.execPath, [
    fileURLToPath(new URL('./package-installation.mjs', import.meta.url)), engineDirectory, fixture,
  ], { encoding: 'utf8' }).trim();
  const installation = await loadInstallation(manifest);
  const { model } = installation;
  db = new Database(databaseUrl, 'eigos_mdn_' + randomUUID().replaceAll('-', ''), installation.runtimeId('mdn-company-test'));
  await db.initialize();
  const publisher = { owner: 'fixture-publisher', scopes: [] };
  await setGrants(db, publisher.owner, [{ resource: model.document.id, permission: 'manage_definition' }]);
  const capabilities = installation.assemble(db);
  const published = await new Metadata(db, model.document.id)
    .publish(model.document, capabilities, await Access.load(db, publisher));

  const owner = 'fixture-operator';
  const otherOwner = 'fixture-other';
  const write = ['ontology:read', 'ontology:write'];
  const principals = new Map([
    ['operator', { owner, scopes: write, clientId: 'fixture-console' }],
    ['reader', { owner, scopes: ['ontology:read'], clientId: 'fixture-reader' }],
    ['other', { owner: otherOwner, scopes: write, clientId: 'fixture-other-console' }],
  ]);
  const config = readConfig({
    DATABASE_URL: databaseUrl, EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: 'unused-fixture-token-'.repeat(2), PUBLIC_URL: 'http://127.0.0.1',
  });
  const { app } = createHostApp(config, db, capabilities, model.document.id, async token => principals.get(token));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;

  async function call(path, body, token = 'operator') {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
    return { status: response.status, data: await response.json() };
  }

  async function ok(pending) {
    const { status, data } = await pending;
    assert.equal(status, 200, JSON.stringify(data));
    return data;
  }

  const action = (name, requestId, input, token) => call('/ontology/actions', { action: name, requestId, input }, token);
  const query = (input, token) => ok(call('/ontology/query', { query: input }, token)).then(result => result.items);
  const follow = (object, link, type) => query({ type, from: { object, link } });
  const projectInput = {
    id: 'demo-project', name: '合成交付项目', kind: 'client_delivery',
    objective: '交付合成数据的演示', businessOwner: '示例委托方', primaryOwner: '示例负责人',
  };
  const health = await ok(call('/health'));
  assert.equal(health.ontologyRelease, published.release);
  assert.equal(health.definitionDigest, model.digest);
  assert.equal((await fetch(base + '/workbench/')).status, 200);
  assert.equal((await action('RegisterProject', 'project', projectInput, 'unknown')).status, 401);
  assert.equal((await action('RegisterProject', 'project', projectInput)).status, 403);
  await setGrants(db, owner, businessGrants(model));
  await setGrants(db, otherOwner, businessGrants(model));

  const project = await ok(action('RegisterProject', 'project', projectInput));
  assert.equal((await action('RegisterProject', 'reader-project', projectInput, 'reader')).status, 403);
  assert.equal((await query({ type: 'Project' }, 'reader')).length, 1);
  assert.deepEqual(await query({ type: 'Project' }, 'other'), []);
  const source = (type, version) => ({
    sourceRef: 'fixture:' + type, sourceVersion: version, occurredAt: '2026-11-01T04:00:00Z',
  });
  const commitmentInput = {
    project, id: 'demo-commitment', name: '展示样本风险', recipient: '示例委托方',
    primaryOwner: '示例负责人', dueCondition: '下次样本评审', criterion: '识别约定样本风险',
    scopeEvidence: source('scope', 'signed-v1'),
  };
  assert.equal((await action('RecordCommitment', 'isolation', commitmentInput, 'other')).status, 404);
  const commitment = await ok(action('RecordCommitment', 'commitment', commitmentInput));
  assert.deepEqual(await ok(action('RecordCommitment', 'commitment', commitmentInput)), commitment);
  assert.equal((await action('RecordCommitment', 'commitment', { ...commitmentInput, name: '变更内容' })).status, 409);

  async function currentCommitment() {
    const [item] = await query({ type: 'Commitment', where: { id: commitment.id } });
    assert(item);
    return item;
  }

  const submitInput = (version, expectedRevision) => ({
    commitment, expectedRevision, version, name: '样本演示 ' + version,
    artifactRef: 'fixture:artifact/' + version, verification: source('test', version),
  });
  const reviewInput = (delivery, expectedRevision, result, decisionEvidence) => ({
    commitment, delivery, expectedRevision, result, reviewer: '示例授权验收人',
    authorityBasis: '示例范围确认', decisionEvidence,
  });

  let current = await currentCommitment();
  assert.equal(current.properties.state, 'open');
  const v1Input = submitInput('v1', current.revision);
  const v1 = await ok(action('SubmitDeliverable', 'v1', v1Input));
  current = await currentCommitment();
  assert.equal(current.properties.state, 'in_review');
  assert.deepEqual(await follow(v1, 'review', 'AcceptanceReview'), []);
  assert.equal((await action('RecordAcceptance', 'test-as-acceptance',
    reviewInput(v1, current.revision, 'accepted', v1Input.verification))).status, 409);
  assert.deepEqual(await follow(v1, 'review', 'AcceptanceReview'), []);
  const changes = await ok(action('RecordAcceptance', 'needs-changes',
    reviewInput(v1, current.revision, 'needs_changes', source('decision', 'v1'))));
  current = await currentCommitment();
  assert.equal(current.properties.state, 'needs_changes');
  assert.equal((await action('SubmitDeliverable', 'reuse-v1', submitInput('v1', current.revision))).status, 409);
  assert.deepEqual(await currentCommitment(), current);
  assert.equal((await action('SubmitDeliverable', 'stale-v2', submitInput('v2', current.revision - 1))).status, 409);
  const v2Input = submitInput('v2', current.revision);
  const submissions = await Promise.all([
    action('SubmitDeliverable', 'v2-first', v2Input), action('SubmitDeliverable', 'v2-second', v2Input),
  ]);
  assert.deepEqual(submissions.map(item => item.status).sort(), [200, 409]);
  const v2 = submissions.find(item => item.status === 200).data;
  current = await currentCommitment();
  assert.equal(current.properties.currentDeliveryId, v2.id);
  assert.equal((await action('RecordAcceptance', 'old-version',
    reviewInput(v1, current.revision, 'accepted', source('decision', 'wrong-version')))).status, 409);
  assert.equal((await currentCommitment()).revision, current.revision);

  const decision = reviewInput(v2, current.revision, 'accepted', source('decision', 'v2'));
  const review = await ok(action('RecordAcceptance', 'accepted', decision));
  assert.deepEqual(await ok(action('RecordAcceptance', 'accepted', decision)), review);
  assert.equal((await currentCommitment()).properties.state, 'fulfilled');
  assert.equal((await follow(v1, 'review', 'AcceptanceReview'))[0].ref.id, changes.id);
  assert.equal((await follow(review, 'criterion', 'AcceptanceCriterion'))[0].properties.requirement, commitmentInput.criterion);
  assert.equal((await follow(review, 'decisionEvidence', 'Evidence'))[0].properties.kind, 'acceptance_decision');
  assert.equal((await follow(review, 'delivery', 'DeliverableVersion'))[0].properties.version, 'v2');
  assert.equal((await follow(commitment, 'scopeEvidence', 'Evidence'))[0].properties.kind, 'confirmed_scope');
  assert.equal((await query({ type: 'AcceptanceReview' })).length, 2);

  const logs = await follow(commitment, 'stateLogs', 'CommitmentStateLog');
  assert.deepEqual(logs.map(row => row.properties.newState).sort(),
    ['fulfilled', 'in_review', 'in_review', 'needs_changes', 'open']);
  assert(logs.every(row => row.properties.release === published.release));
  console.log(JSON.stringify({
    ontology: model.document.id, version: model.document.version, definitionDigest: model.digest, release: published.release,
    cases: ['authorization', 'owner-isolation', 'acceptance-evidence', 'revision-conflict', 'concurrent-submit',
      'idempotency', 'version-lineage', 'machinery-log'],
  }));
} finally {
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  try {
    if (db) await db.query('DROP SCHEMA IF EXISTS ' + db.schema + ' CASCADE');
  } finally {
    try { await db?.close(); } finally { await rm(fixture, { recursive: true, force: true }); }
  }
}
