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

test('仅在完整辅助提取成功后核验一次，核验失败仍保留提取节流并运行后续步骤', t => {
  const home = mkdtempSync(join(tmpdir(), 'mdn-aux-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const sync = join(home, 'runtime', 'sync');
  mkdirSync(sync, { recursive: true });
  const fakeNode = join(home, 'node');
  writeFileSync(fakeNode, `#!/bin/bash
echo "\${1##*/}:\${2:-}" >> "$HOME/steps"
if [[ "$1" == */extract-aux-pipeline-inputs.mjs && -z "\${2:-}" ]]; then exit "$AUX"; fi
if [[ "$1" == */verify-aux-receipts.mjs ]]; then exit "$VERIFY"; fi
`, { mode: 0o700 });
  for (const file of ['verify-aux-receipts.mjs', 'run-pre-meeting-brief.mjs']) writeFileSync(join(sync, file), '');
  const run = (aux, verify) => {
    writeFileSync(join(home, 'steps'), '');
    const result = spawnSync('bash', [join(import.meta.dirname, 'run-channel-extract.sh')], {
      env: { PATH: '/bin:/usr/bin', HOME: home, MDN_COMPANY_HOME: home, NODE_BIN: fakeNode, AUX: String(aux), VERIFY: String(verify) },
      encoding: 'utf8',
    });
    assert.equal(result.status, aux || verify ? 1 : 0, result.stderr);
    return readFileSync(join(home, 'steps'), 'utf8').trim().split('\n');
  };
  const primary = 'extract-pipeline-inputs.mjs:--window-hours';
  const brief = 'run-pre-meeting-brief.mjs:--apply';
  assert.deepEqual(run(0, 0), [primary, brief]);
  rmSync(join(home, 'state', 'last-3h-sync.ts'), { force: true });
  writeFileSync(join(sync, 'extract-aux-pipeline-inputs.mjs'), '');
  const prefix = ['extract-aux-pipeline-inputs.mjs:--task-completions-only', primary];
  assert.deepEqual(run(2, 0), [...prefix, 'extract-aux-pipeline-inputs.mjs:', brief]);
  assert.deepEqual(run(0, 1), [...prefix, 'extract-aux-pipeline-inputs.mjs:', 'verify-aux-receipts.mjs:', brief]);
  assert.equal(JSON.parse(readFileSync(join(home, 'state', 'channel-extract-last-run.json'))).failedSteps, 'verify_aux_receipts:1');
  assert.deepEqual(run(0, 0), prefix);
});
