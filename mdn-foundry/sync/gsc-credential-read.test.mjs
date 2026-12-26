import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { extractSeoGeoInputs, GSC_SYNC_HEADERS } from './extract-seo-geo-inputs.mjs';

const siteUrl = 'https://example.org/';
const success = { status: 0, stdout: 'fixture-access-token\n' };
const reset = {
  status: 1,
  stderr: "ERROR: https://private.invalid/ PRIVATE_DETAIL\nConnectionError: ('Connection aborted.', ConnectionResetError(54, 'Connection reset by peer'))",
};

async function collect(t, replies, { token = '', config } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'gsc-credential-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const statusFile = join(dir, 'status.json');
  const queries = join(dir, 'mdn_gsc_queries.csv');
  writeFileSync(queries, 'previous snapshot\n');
  const original = process.env.GSC_ACCESS_TOKEN;
  process.env.GSC_ACCESS_TOKEN = token;
  const calls = [];
  const auth = [];
  const cli = t.mock.method(childProcess, 'spawnSync', (name, args, opts) => {
    assert.equal(name, 'gcloud');
    assert.deepEqual(args, ['auth', 'application-default', 'print-access-token']);
    assert.equal(opts.env.CLOUDSDK_CONFIG, dir);
    calls.push([opts.timeout, opts.killSignal]);
    return replies[calls.length - 1] ?? assert.fail('意外重试');
  });
  syncBuiltinESMExports();
  try {
    const receipt = await extractSeoGeoInputs({
      homeDir: dir, outputDir: dir, statusFile, websiteRepoDir: dir,
      gatewayUrl: 'https://gateway.example.org', token: 'fixture', siteUrl,
      skipCrawl: true, skipFunnel: true, skipUrlInspection: true, triggerPipelines: false, ingestTsp: false,
      gscConfigOverride: { siteUrl, gscProperty: 'sc-domain:example.org', gcloudConfigDir: config ?? dir },
      fetcher: async (url, init) => {
        if (url.endsWith('/ontology/query')) {
          const page = { ref: { type: 'WebPage', id: 'page-en-home' }, properties: { id: 'page-en-home', url: siteUrl, path: '/' } };
          return Response.json({ items: JSON.parse(init.body).query.type === 'WebPage' ? [page] : [] });
        }
        assert.ok(url.endsWith('/searchAnalytics/query'));
        auth.push(init.headers.Authorization);
        const keys = JSON.parse(init.body).dimensions.includes('query') ? ['example', siteUrl] : [siteUrl];
        return Response.json({ rows: [{ keys, impressions: 8, clicks: 1, position: 2, ctr: 0.125 }] });
      },
    });
    assert.doesNotMatch(readFileSync(statusFile, 'utf8'), /PRIVATE_DETAIL|private\.invalid|fixture-access-token|override-token/);
    assert.ok(calls.every(([timeout, signal]) => timeout > 0 && timeout <= 20_000 && signal === 'SIGKILL'));
    return { receipt, attempts: calls.length, auth, queries: readFileSync(queries, 'utf8') };
  } finally {
    cli.mock.restore();
    syncBuiltinESMExports();
    if (original === undefined) delete process.env.GSC_ACCESS_TOKEN;
    else process.env.GSC_ACCESS_TOKEN = original;
  }
}

test('刷新连接被重置或超时后只重试一次，页面与查询共用恢复后的凭据', async t => {
  for (const failure of [reset, { status: null, signal: 'SIGKILL', error: { code: 'ETIMEDOUT' } }]) {
    const { receipt, attempts, auth, queries } = await collect(t, [failure, success]);
    assert.equal(attempts, 2);
    assert.equal(receipt.gsc.status, 'measured');
    assert.equal(receipt.gscQueries.status, 'measured');
    assert.deepEqual(auth, Array(4).fill('Bearer fixture-access-token'));
    assert.match(queries, /example\.org/);
  }
});

test('两次瞬态失败共用失败结果，保留时序和查询快照，不记录终端内容', async t => {
  const { receipt, attempts, auth, queries } = await collect(t, [reset, reset]);
  assert.equal(attempts, 2);
  assert.deepEqual(auth, []);
  assert.equal(receipt.gsc.status, 'auth_unavailable');
  assert.equal(receipt.gscQueries.status, 'auth_unavailable');
  assert.equal(receipt.gsc.warning, receipt.gscQueries.warning);
  assert.match(receipt.gsc.warning, /dep-gsc-oauth.*transport/);
  assert.equal(receipt.gsc.tspPreserved, true);
  assert.deepEqual(receipt.tspPoints.gsc, []);
  assert.equal(readFileSync(receipt.files.gscSync, 'utf8').trim(), GSC_SYNC_HEADERS.join(','));
  assert.equal(receipt.gscQueries.preserved, true);
  assert.equal(queries, 'previous snapshot\n');
});

test('明确拒绝、配置错误、可执行文件异常及未知错误均不重试', async t => {
  for (const failure of [
    ...['invalid_grant', 'access_denied', 'Reauthentication required', 'insufficient authentication scopes',
      'invalid configuration', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', 'PERMISSION_DENIED'].map(reason => ({ ...reset, stderr: reset.stderr + '\n' + reason })),
    { status: null, error: { code: 'ENOENT' }, stderr: reset.stderr },
    { status: null, error: { code: 'EACCES' } },
    { status: 1, stderr: 'unexpected PRIVATE_DETAIL' },
    { status: 0, stdout: '  ' },
    { status: 0, stdout: 'PRIVATE_DETAIL\nfixture-access-token' },
    { status: null, error: { code: 'ETIMEDOUT' }, stderr: 'invalid_grant' },
  ]) {
    const { receipt, attempts, auth } = await collect(t, [failure]);
    assert.equal(attempts, 1);
    assert.deepEqual(auth, []);
    assert.equal(receipt.gsc.status, 'auth_unavailable');
  }
});

test('显式令牌优先，目录缺失时不调用 gcloud、不记录配置路径', async t => {
  const config = '/PRIVATE_DETAIL/absent';
  const failed = await collect(t, [], { config });
  assert.equal(failed.attempts, 0);
  assert.equal(failed.receipt.gsc.status, 'auth_unavailable');
  const supplied = await collect(t, [], { config, token: '  override-token  ' });
  assert.equal(supplied.attempts, 0);
  assert.deepEqual(supplied.auth, Array(4).fill('Bearer override-token'));
});
