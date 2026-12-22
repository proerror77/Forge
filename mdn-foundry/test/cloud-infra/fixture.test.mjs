import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('云端替身拒绝其他地区及修改指令，能重现同名资源 ID 漂移', t => {
  const home = mkdtempSync(join(tmpdir(), 'mdn-cloud-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cli = join(home, 'gcloud');
  copyFileSync(new URL('./fixture.mjs', import.meta.url), cli);
  const spec = { provider: 'gcp', kind: 'vm', resourceId: 'synthetic-vm', uid: '123456789',
    location: 'us-central1-a', account: 'mdn-synthetic' };
  const setScenario = drift => writeFileSync(join(home, 'probe.json'), JSON.stringify({ spec, drift }));
  const run = args => JSON.parse(execFileSync(process.execPath, [cli, ...args], { env: { HOME: home },
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  const describe = ['compute', 'instances', 'describe', spec.resourceId, '--project=' + spec.account,
    '--zone=' + spec.location, '--format=json', '--quiet'];
  setScenario(false);
  assert.equal(run(describe).id, spec.uid);
  assert.throws(() => run(describe.with(2, 'delete')));
  assert.throws(() => run(describe.with(5, '--zone=us-east1-a')));
  setScenario(true);
  const replacement = run(describe);
  assert.equal(replacement.name, spec.resourceId);
  assert.notEqual(replacement.id, spec.uid);
  const calls = readFileSync(join(home, 'probes.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(calls.map(r => r.changed), [false, true]);
});
