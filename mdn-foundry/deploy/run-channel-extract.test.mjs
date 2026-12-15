import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('required intake failure replaces previous success and stops downstream work', t => {
  const home = mkdtempSync(join(tmpdir(), 'mdn-required-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const runtime = join(home, 'runtime');
  const sync = join(runtime, 'sync');
  mkdirSync(sync, { recursive: true });
  const fakeNode = join(home, 'node');
  writeFileSync(fakeNode, `#!/bin/bash
echo "\${1##*/}:\${MDN_WECHAT_FTS_CACHE_ONLY:-}:\${MDN_WECHAT_DAEMON_SEARCH:-}:\${MDN_WX_BIN:-}" >> "$HOME/steps"
if [[ "$1" == */extract-pipeline-inputs.mjs ]]; then exit "$RC"; fi
`, { mode: 0o700 });
  writeFileSync(join(sync, 'sync-feishu-tasks.mjs'), '');
  const status = () => JSON.parse(readFileSync(join(home, 'state', 'channel-extract-last-run.json')));
  function run(rc) {
    writeFileSync(join(home, 'steps'), '');
    const result = spawnSync('bash', [join(import.meta.dirname, 'run-channel-extract.sh')], {
      env: { PATH: '/bin:/usr/bin', HOME: home, MDN_COMPANY_HOME: home, NODE_BIN: fakeNode, RC: String(rc) },
      encoding: 'utf8',
    });
    assert.equal(result.status, rc, result.stderr);
    return readFileSync(join(home, 'steps'), 'utf8').trim().split('\n');
  }
  assert.deepEqual(run(0), ['extract-pipeline-inputs.mjs:::', 'sync-feishu-tasks.mjs:::']);
  assert.equal(status().status, 'ok');
  const adapter = join(runtime, 'wx-collector-daemon-only');
  writeFileSync(adapter, '', { mode: 0o700 });
  const intake = 'extract-pipeline-inputs.mjs:1:1:' + adapter;
  assert.deepEqual(run(7), [intake]);
  const failed = status();
  assert.equal(failed.status, 'partial_failure');
  assert.equal(failed.failedSteps, 'extract_pipeline_inputs:7');
  assert.ok(Number.isFinite(Date.parse(failed.finishedAt)));
  assert.deepEqual(run(0), [intake, 'sync-feishu-tasks.mjs:::']);
  assert.equal(status().status, 'ok');
});
