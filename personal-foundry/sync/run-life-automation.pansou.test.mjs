import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveCliExitCode, runLifeAutomation } from './run-life-automation.mjs';

const run = (job, execMediaFile) => runLifeAutomation({
  job, execMediaFile, mode: 'dry-run', personalToken: 'test-personal', companyToken: 'test-company',
  personalGatewayUrl: "http://127.0.0.1:1", companyGatewayUrl: "http://127.0.0.1:1",
});

test('只有周审计使用三十分钟预算，静默成功不生成提醒', async () => {
  for (const job of ['pansou-audit', 'media-hunt', 'media-nightly', 'media-fullrun']) {
    const result = await run(job, async (cmd, args, options) => {
      assert.equal(options.timeout, job === 'pansou-audit' ? 1_800_000 : 300_000);
      return { stdout: '[SILENT]' };
    });
    assert.deepEqual(result, { status: 'ok', job, exitCode: 0, silent: true });
  }
});

test('周审计超时不把部分结果当成功，预览和退出码可识别超时', async () => {
  const result = await run('pansou-audit', async () => {
    throw Object.assign(new Error('killed'), { killed: true, signal: 'SIGTERM', code: null, stdout: 'partial' });
  });
  assert.equal(result.status, 'error');
  assert.equal(resolveCliExitCode(result), 124);
  assert.match(result.error, /timed out after 1800000ms/);
  assert.equal(result.delivery.dispatched, false);
  assert.match(result.delivery.preview, /超时.*30 分钟/);
  assert.doesNotMatch(result.delivery.preview, /partial/);
});

test('周审计普通失败仍沿用原退出码与错误说明', async () => {
  const result = await run('pansou-audit', async () => {
    throw Object.assign(new Error('script failed'), { code: 2, stderr: 'input unavailable' });
  });
  assert.equal(resolveCliExitCode(result), 2);
  assert.equal(result.error, 'pansou-audit exited with code 2');
  assert.match(result.delivery.preview, /input unavailable/);
});
