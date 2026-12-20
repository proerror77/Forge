import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { dispatch, runCompanyScores, score } from './bridge.mjs';
import { fixture, identity, prepare, save, sha, tracks } from './train.mjs';

const args = process.argv.slice(2);
assert.equal(args.length, 4, '参数为 Foundry 引擎目录、Apollo 目录、Agents 二进制、新输出目录');
const [engine, apollo, enginePath, output] = args.map(path => resolve(path));
const foundry = await import(pathToFileURL(join(engine, 'packages/runtime/private-inference.js')));
const { deployBundle, signBundle } = await import(pathToFileURL(join(apollo, 'private-inference.mjs')));
const engineDigest = sha(readFileSync(enginePath));
mkdirSync(output, { mode: 0o700 });
const scope = { ...identity, registryPath: join(output, 'revocation.sqlite') };
const root = join(output, 'fleet');
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const requirements = {
  ...identity, arch: process.arch, accelerator: 'cpu', minMemoryBytes: 1048576,
  minDiskBytes: 1048576, maxLatencyMs: 5000, minThroughput: 0.01,
};
const stable = prepare(output, 'v1', engineDigest, 50);
const candidate = prepare(output, 'v2', engineDigest, 80);
assert.notEqual(stable.releaseDigest, candidate.releaseDigest);
for (const { directory, authorizations, releaseDigest } of [stable, candidate]) {
  const registration = { ...scope, directory, engineDigest, authorizations };
  assert.throws(() => foundry.registerBundle({ ...registration, authorizations: authorizations.slice(1) }), /one authorization/);
  for (const field of ['adapterDigest', 'tokenizerDigest', 'engineDigest']) {
    const mismatched = structuredClone(authorizations);
    mismatched[0][field] = '0'.repeat(64);
    assert.throws(() => foundry.registerBundle({ ...registration, authorizations: mismatched }), /mismatched authorization/);
  }
  assert.equal(foundry.registerBundle(registration).releaseDigest, releaseDigest);
}

const probes = [];
function verify(slot) {
  const bundle = [stable, candidate].find(b => b.releaseDigest === slot.releaseDigest);
  assert(bundle);
  const { adapters, baseDigest } = bundle.manifest;
  const requests = [], expected = [];
  for (const index of [0, 1, 2, 3]) {
    for (const { task, digest } of adapters) {
      const sample = fixture(task).holdout[index];
      requests.push({ ...identity, id: randomUUID(), task, text: sample.text, adapterDigest: digest });
      expected.push(tracks[task].labels[sample.label]);
    }
  }
  const start = performance.now();
  const responses = dispatch(slot, requests, engineDigest);
  const latencyMs = performance.now() - start;
  for (const [index, reply] of responses.entries()) {
    assert.equal(reply.ok, true);
    assert.equal(reply.baseDigest, baseDigest);
    assert.equal(reply.label, expected[index]);
  }
  const measured = {
    releaseDigest: responses[0].releaseDigest, baseDigest: responses[0].baseDigest,
    adapterDigests: [...new Set(responses.map(r => r.adapterDigest))],
    latencyMs, throughput: 1000 * requests.length / latencyMs,
  };
  const inject = slot.phase === 'active' && bundle === candidate;
  probes.push({ phase: slot.phase, measured, requests: requests.length, injectedSlowdown: inject });
  return inject ? { ...measured, latencyMs: requirements.maxLatencyMs + 1 } : measured;
}
function deploy({ directory }) {
  return deployBundle({ directory, signature: signBundle(directory, privateKey), publicKey,
    enginePath, root, requirements, verify });
}

const live = await deploy(stable);
assert.equal(live.status, 'active');
assert.equal(live.releaseDigest, stable.releaseDigest);
foundry.activateBundle({ ...scope, releaseDigest: live.releaseDigest, expectedActiveDigest: null });
const initial = await runCompanyScores({ scope, foundry, slot: live });
const denied = dispatch(live, [
  { ...identity, id: randomUUID(), task: 'intake', text: '报价', orgId: 'other', adapterDigest: stable.manifest.adapters[0].digest },
  { ...identity, id: randomUUID(), task: 'intake', text: '报价', adapterDigest: stable.manifest.adapters[1].digest },
], engineDigest);
assert.deepEqual(denied.map(r => r.ok), [false, false]);
assert.deepEqual(denied.map(r => r.error), ['scope denied', 'adapter denied']);
assert.throws(() => score({ scope, foundry, slot: { ...live, enginePath: join(output, 'missing') } }, 'intake', '报价'), /ENOENT/);

const restored = await deploy(candidate);
assert.equal(restored.status, 'rolled_back');
assert.equal(restored.rejected, candidate.releaseDigest);
assert.match(restored.reason, /performance/);
assert.deepEqual(probes.map(p => p.phase), ['warmup', 'active', 'warmup', 'active', 'rollback']);
assert.equal(restored.releaseDigest, stable.releaseDigest);
assert.equal(realpathSync(join(root, 'active')), dirname(restored.directory));
const afterRollback = await runCompanyScores({ scope, foundry, slot: restored });
assert.equal(new Set([...initial.receipts, ...afterRollback.receipts].map(r => r.id)).size, 4);

// 仅保留撤销前的历史快照供离线复核，后续只在本次演练原登记库上测试撤销。
const registry = new DatabaseSync(scope.registryPath);
try { registry.prepare('VACUUM INTO ?').run(join(output, 'release.sqlite')); } finally { registry.close(); }
foundry.revokeAuthorization({ ...scope, authorizationId: stable.authorizations[0].authorizationId });
assert.throws(() => score({ scope, foundry, slot: restored }, 'intake', '报价'), /revoked/);
const { task, label, logits, baseDigest, releaseDigest, adapterDigest } = initial.receipts[0];
const replay = { task, label, logits, baseDigest, releaseDigest, adapterDigest, id: randomUUID(), ok: true };
assert.throws(() => foundry.recordInference({ ...scope, response: replay }), /revoked/);
assert.throws(() => foundry.readInference({ ...scope, id: replay.id }), /Unknown inference receipt/);
const summary = {
  synthetic: true, customerGrade: false, transport: 'local-process', engineDigest,
  releaseDigest: live.releaseDigest, rejected: restored.rejected, rollbackReason: restored.reason,
  metrics: stable.metrics, node: live.node, probes, initial, afterRollback, denied,
  missingEngineBlocked: true, missingGrantBlocked: true, revocationBlocked: true,
};
save(join(output, 'summary.json'), summary);
console.log(JSON.stringify({ output, releaseDigest: live.releaseDigest, metrics: stable.metrics, status: restored.status }));
