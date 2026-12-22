import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const [apollo, engine, alternate, output] = process.argv.slice(2, 6).map(path => resolve(path));
const port = process.argv[6];
assert.match(port, /^\d{1,5}$/);
assert.equal(process.env.PATH, join(output, 'bin'));
assert.equal(process.env.HOME, output);
const save = (name, value) => writeFileSync(join(output, name), JSON.stringify(value, null, 2) + '\n');
function pack(source, name) {
  const dir = join(output, name);
  execFileSync(process.execPath, [join(source, 'package-installation.mjs'), engine, dir]);
  const files = ['installation.json', 'ontology.json', 'implementation.mjs'];
  const bytes = JSON.stringify(Object.fromEntries(files.map(file => [file, readFileSync(join(dir, file), 'utf8')])));
  const archive = join(output, name + '.json');
  writeFileSync(archive, bytes);
  return { archive, digest: createHash('sha256').update(bytes).digest('hex'),
    version: JSON.parse(JSON.parse(bytes)['ontology.json']).version };
}
const stable = pack(resolve(here, '../..'), 'stable');
const candidate = pack(alternate, 'candidate');
assert.notEqual(stable.version, candidate.version, '请提供另一个版本的 MDNCompany 源码');

const aliyun = { provider: 'aliyun', account: '1234567890123456', location: 'cn-hangzhou' };
const gcp = { provider: 'gcp', account: 'mdn-synthetic' };
const specs = {
  ecs: { ...aliyun, kind: 'vm', resourceId: 'i-synthetic', uid: 'i-synthetic' },
  ack: { ...aliyun, kind: 'kubernetes', resourceId: 'c12345678', uid: 'c12345678' },
  gce: { ...gcp, kind: 'vm', location: 'us-central1-a', resourceId: 'synthetic-vm', uid: '123456789' },
  gke: { ...gcp, kind: 'kubernetes', location: 'us-central1', resourceId: 'synthetic-cluster', uid: 'cluster-id' },
};
function configuration(first, second) {
  const targets = { dev: 'company-' + first, staging: 'company-' + second, production: 'unused-' + first };
  const id = 'i-unused-' + first;
  const infrastructure = {
    [targets.dev]: specs[first], [targets.staging]: specs[second],
    [targets.production]: { ...aliyun, kind: 'vm', resourceId: id, uid: id },
  };
  const config = first + '.json';
  save(config, { solution: 'mdn-company', targets, infrastructure, database: join(output, first + '.sqlite'),
    adapter: join(here, 'adapter.mjs') });
  return join(output, config);
}
function deploy(config, command, args, failDigest = '') {
  const raw = execFileSync(process.execPath, [join(apollo, 'deploy.mjs'), command, config, ...args], {
    env: { ...process.env, SYNTHETIC_PORT: port, ENGINE: engine, LOSE_RESPONSE: failDigest },
    encoding: 'utf8', timeout: 300000, killSignal: 'SIGKILL',
  });
  return JSON.parse(raw);
}
function checkObservation({ infrastructure }, spec) {
  const { observedAt, status, transport, ...observed } = infrastructure;
  assert.equal(transport, 'operator-managed');
  assert.deepEqual(observed, spec);
  assert.equal(status.toLowerCase(), 'running');
  assert(Number.isFinite(Date.parse(observedAt)));
}
function operations() {
  const file = join(output, 'operations.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
}
const targets = {};
for (const [first, second] of [['ecs', 'gce'], ['ack', 'gke']]) {
  const config = configuration(first, second);
  for (const [stage, alias] of [['dev', first], ['staging', second]]) {
    const spec = specs[alias];
    save('probe.json', { spec, drift: false });
    const plan = deploy(config, 'plan', [stage, stable.archive, stable.digest]);
    checkObservation(plan, spec);
    const receipt = deploy(config, 'apply', [plan.id]);
    checkObservation(receipt, spec);
    assert.equal(receipt.target, 'company-' + alias);
    assert.equal(receipt.version, stable.version);
    assert.equal(receipt.digest, stable.digest);
    assert.equal(receipt.readback.id, 'org-' + receipt.target);
    const count = operations().length;
    save('probe.json', { spec, drift: true });
    assert.throws(() => deploy(config, 'apply', [plan.id]), /Cloud resource identity mismatch/);
    assert.equal(operations().length, count);
    save('probe.json', { spec, drift: false });
    const repeated = deploy(config, 'apply', [plan.id]);
    assert.equal(operations().length, count + 1);
    assert.equal(operations().at(-1).operation, 'verify');
    assert.deepEqual(repeated.installation, receipt.installation);
    assert.deepEqual(repeated.readback, receipt.readback);
    checkObservation(repeated, spec);
    targets[alias] = { planId: plan.id, receipt, driftRejected: true, retryOperation: 'verify' };
  }
}

// 候选版实际切换后丢失响应。身份漂移时不得恢复，身份复原后回到原 schema。
const config = join(output, 'ecs.json');
const spec = specs.ecs;
save('probe.json', { spec, drift: false });
const upgrade = deploy(config, 'plan', ['dev', candidate.archive, candidate.digest]);
assert.equal(upgrade.previous, targets.ecs.planId);
assert.throws(() => deploy(config, 'apply', [upgrade.id], candidate.digest), /simulated response loss/);
const switched = operations().at(-1);
assert.equal(switched.receipt.digest, candidate.digest);
assert.equal(switched.receipt.version, candidate.version);
assert.notEqual(switched.receipt.installation.release, targets.ecs.receipt.installation.release);
const active = () => readFileSync(join(output, 'company-ecs.active'), 'utf8');
assert.equal(active(), candidate.digest);
save('probe.json', { spec, drift: true });
const count = operations().length;
assert.throws(() => deploy(config, 'recover', [upgrade.id]), /Cloud resource identity mismatch/);
assert.equal(operations().length, count);
assert.equal(active(), candidate.digest);
save('probe.json', { spec, drift: false });
const restored = deploy(config, 'recover', [upgrade.id]);
checkObservation(restored, spec);
assert.equal(active(), stable.digest);
assert.equal(restored.digest, stable.digest);
assert.deepEqual(restored.installation, targets.ecs.receipt.installation);
assert.deepEqual(restored.readback, targets.ecs.receipt.readback);
assert.equal(operations().at(-1).fresh, false);
const events = deploy(config, 'events', [upgrade.id]);
assert.equal(events.at(-1).state, 'recovered');
const status = deploy(config, 'status', ['dev']);
assert.deepEqual(status.installation, restored.installation);
assert.deepEqual(status.readback, restored.readback);
save('result.json', {
  synthetic: true, cloudProvider: 'cli-fixtures', realCloud: false, customerGrade: false,
  agentConsumer: 'MCP protocol client', targets,
  recovery: { planId: upgrade.id, switched, driftRejected: true, restored, events },
});
console.log('四个目标均通过隔离演练，恢复后已回读原版本。');
