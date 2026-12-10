import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { resolveCliExitCode, runLifeAutomation } from './run-life-automation.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const RUN_LIFE_AUTOMATION_PATH = join(__dirname, 'run-life-automation.mjs');

async function startMockPersonalGateway(t) {
  const actions = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : null;

    if (req.url === '/ontology/actions' && req.method === 'POST') {
      actions.push({
        authorization: req.headers.authorization ?? null,
        body,
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: `sync-rec-${actions.length}`, ok: true }));
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  t.after(() => new Promise(r => server.close(() => r())));

  const port = server.address().port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    actions,
  };
}

function runCliSubprocess(args, envOverrides) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [RUN_LIFE_AUTOMATION_PATH, ...args], {
      env: {
        ...process.env,
        ...envOverrides,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', chunk => {
      stderr += chunk.toString('utf8');
    });
    child.once('error', rejectRun);
    child.once('close', (code, signal) => {
      resolveRun({ code, signal, stdout, stderr });
    });
  });
}

test('media-fullrun with exitCode 0 returns status ok and handles silent vs non-silent output', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'life-auto-ok-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const gw = await startMockPersonalGateway(t);

  const okWithOutput = await runLifeAutomation({
    job: 'media-fullrun',
    mode: 'apply',
    personalHomeDir: join(dir, 'personal'),
    companyHomeDir: join(dir, 'company'),
    personalGatewayUrl: gw.baseUrl,
    personalToken: 'pers_test_token_1111111111111111',
    nowIso: '2026-12-10T02:00:00Z',
    injectedScriptOutput: '✅ 夸克追剧更新 2 集',
    injectedExitCode: 0,
  });

  assert.equal(okWithOutput.status, 'ok');
  assert.equal(okWithOutput.job, 'media-fullrun');
  assert.equal(okWithOutput.exitCode, 0);
  assert.equal(okWithOutput.silent, false);
  assert.equal(okWithOutput.error, undefined);
  assert.equal(okWithOutput.delivery.dispatched, true);
  assert.equal(gw.actions.length, 1);
  assert.equal(gw.actions[0].body.action, 'RequestSelfSync');

  const okSilent = await runLifeAutomation({
    job: 'media-fullrun',
    mode: 'apply',
    personalHomeDir: join(dir, 'personal'),
    companyHomeDir: join(dir, 'company'),
    personalGatewayUrl: gw.baseUrl,
    personalToken: 'pers_test_token_1111111111111111',
    nowIso: '2026-12-10T02:00:00Z',
    injectedScriptOutput: '[SILENT]',
    injectedExitCode: 0,
  });

  assert.deepEqual(okSilent, {
    status: 'ok',
    job: 'media-fullrun',
    exitCode: 0,
    silent: true,
  });
  assert.equal(gw.actions.length, 1, 'Successful [SILENT] run must not dispatch notification');
});

test('media-fullrun with exitCode 2 (e.g. expired KUAKE_COOKIE) returns status error, includes error, and still notifies', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'life-auto-err-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const gw = await startMockPersonalGateway(t);

  const failed = await runLifeAutomation({
    job: 'media-fullrun',
    mode: 'apply',
    personalHomeDir: join(dir, 'personal'),
    companyHomeDir: join(dir, 'company'),
    personalGatewayUrl: gw.baseUrl,
    personalToken: 'pers_test_token_2222222222222222',
    nowIso: '2026-12-10T02:00:00Z',
    injectedScriptOutput: '⚠️ KUAKE_COOKIE 已过期，请重新登录刷新 Cookie',
    injectedExitCode: 2,
  });

  assert.equal(failed.status, 'error', 'Non-zero exitCode must NEVER fake status ok');
  assert.equal(failed.job, 'media-fullrun');
  assert.equal(failed.exitCode, 2);
  assert.equal(failed.silent, false);
  assert.equal(failed.error, 'media-fullrun exited with code 2');
  assert.equal(failed.delivery.dispatched, true);
  assert.equal(gw.actions.length, 1);

  const payload = JSON.parse(gw.actions[0].body.input.payloadJson);
  assert.match(payload.markdown, /KUAKE_COOKIE 已过期/);
});

test('media job with exitCode 2 and [SILENT] or empty stdout returns status error and synthesizes failure notice', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'life-auto-silent-err-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const gw = await startMockPersonalGateway(t);

  const silentFail = await runLifeAutomation({
    job: 'media-fullrun',
    mode: 'apply',
    personalHomeDir: join(dir, 'personal'),
    companyHomeDir: join(dir, 'company'),
    personalGatewayUrl: gw.baseUrl,
    personalToken: 'pers_test_token_3333333333333333',
    nowIso: '2026-12-10T02:00:00Z',
    injectedScriptOutput: '[SILENT]',
    injectedExitCode: 2,
  });

  assert.equal(silentFail.status, 'error');
  assert.equal(silentFail.job, 'media-fullrun');
  assert.equal(silentFail.exitCode, 2);
  assert.equal(silentFail.silent, false);
  assert.equal(silentFail.error, 'media-fullrun exited with code 2');
  assert.equal(silentFail.delivery.dispatched, true);
  assert.equal(gw.actions.length, 1);
  const payload1 = JSON.parse(gw.actions[0].body.input.payloadJson);
  assert.match(payload1.markdown, /❌ media-fullrun 执行失败（exit=2）/);

  const emptyFail = await runLifeAutomation({
    job: 'media-hunt',
    mode: 'apply',
    personalHomeDir: join(dir, 'personal'),
    companyHomeDir: join(dir, 'company'),
    personalGatewayUrl: gw.baseUrl,
    personalToken: 'pers_test_token_3333333333333333',
    nowIso: '2026-12-10T02:00:00Z',
    injectedScriptOutput: '   ',
    injectedExitCode: 1,
  });

  assert.equal(emptyFail.status, 'error');
  assert.equal(emptyFail.job, 'media-hunt');
  assert.equal(emptyFail.exitCode, 1);
  assert.equal(emptyFail.silent, false);
  assert.equal(emptyFail.error, 'media-hunt exited with code 1');
  assert.equal(gw.actions.length, 2);
  const payload2 = JSON.parse(gw.actions[1].body.input.payloadJson);
  assert.match(payload2.markdown, /❌ media-hunt 执行失败（exit=1）/);
});

test('CLI invocation propagates non-zero exit code when media-fullrun fails and exits 0 on success', async t => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'life-auto-cli-'));
  t.after(() => rmSync(fakeHome, { recursive: true, force: true }));

  const scriptsDir = join(fakeHome, '.hermes', 'scripts');
  mkdirSync(scriptsDir, { recursive: true });
  const scriptPath = join(scriptsDir, 'tracker-full-run.sh');

  const commonArgs = [
    '--job',
    'media-fullrun',
    '--dry-run',
    '--personal-home',
    join(fakeHome, '.mdn-personal'),
    '--company-home',
    join(fakeHome, '.mdn-company'),
    '--personal-token',
    'pers_cli_test_token_444444444444',
    '--now',
    '2026-12-10T02:00:00Z',
  ];
  const isolatedEnv = {
    HOME: fakeHome,
    MDN_PERSONAL_HOME: join(fakeHome, '.mdn-personal'),
    MDN_COMPANY_HOME: join(fakeHome, '.mdn-company'),
    PERSONAL_OPERATOR_TOKEN: '',
    MDN_OPERATOR_TOKEN: '',
  };

  // 1. Failing script (exit 2 with cookie expiry stdout) -> CLI exits 2 and prints status: "error"
  writeFileSync(
    scriptPath,
    '#!/usr/bin/env bash\necho "⚠️ KUAKE_COOKIE 已过期"\nexit 2\n',
    'utf8',
  );
  chmodSync(scriptPath, 0o755);

  const errRun = await runCliSubprocess(commonArgs, isolatedEnv);
  assert.equal(errRun.code, 2, `Expected CLI exit code 2, got ${errRun.code}; stderr=${errRun.stderr}`);
  const errJson = JSON.parse(errRun.stdout);
  assert.equal(errJson.status, 'error');
  assert.equal(errJson.exitCode, 2);
  assert.equal(errJson.silent, false);
  assert.equal(errJson.error, 'media-fullrun exited with code 2');

  // 2. Failing script with [SILENT] stdout and exit 2 -> CLI exits 2 and NEVER masks as ok/silent
  writeFileSync(
    scriptPath,
    '#!/usr/bin/env bash\necho "[SILENT]"\nexit 2\n',
    'utf8',
  );
  chmodSync(scriptPath, 0o755);

  const silentErrRun = await runCliSubprocess(commonArgs, isolatedEnv);
  assert.equal(silentErrRun.code, 2, `Expected CLI exit code 2, got ${silentErrRun.code}`);
  const silentErrJson = JSON.parse(silentErrRun.stdout);
  assert.equal(silentErrJson.status, 'error');
  assert.equal(silentErrJson.exitCode, 2);
  assert.equal(silentErrJson.silent, false);
  assert.match(silentErrJson.delivery.preview, /❌ media-fullrun 执行失败（exit=2）/);

  // 3. Succeeding script with [SILENT] stdout and exit 0 -> CLI exits 0 and prints status: "ok"
  writeFileSync(
    scriptPath,
    '#!/usr/bin/env bash\necho "[SILENT]"\nexit 0\n',
    'utf8',
  );
  chmodSync(scriptPath, 0o755);

  const okRun = await runCliSubprocess(commonArgs, isolatedEnv);
  assert.equal(okRun.code, 0, `Expected CLI exit code 0, got ${okRun.code}; stderr=${okRun.stderr}`);
  const okJson = JSON.parse(okRun.stdout);
  assert.deepEqual(okJson, {
    status: 'ok',
    job: 'media-fullrun',
    exitCode: 0,
    silent: true,
  });

  // 4. resolveCliExitCode handles missing/negative/>255 exit codes safely (never wraps 256 -> 0)
  assert.equal(resolveCliExitCode({ status: 'ok', exitCode: 0 }), 0);
  assert.equal(resolveCliExitCode({ status: 'error' }), 1);
  assert.equal(resolveCliExitCode({ status: 'error', exitCode: -1 }), 1);
  assert.equal(resolveCliExitCode({ status: 'error', exitCode: 2 }), 2);
  assert.equal(resolveCliExitCode({ status: 'error', exitCode: 255 }), 255);
  assert.equal(resolveCliExitCode({ status: 'error', exitCode: 256 }), 1);
  assert.equal(resolveCliExitCode({ status: 'error', exitCode: 512 }), 1);
  assert.equal(resolveCliExitCode({ status: 'ok', exitCode: 3 }), 3);
  assert.equal(resolveCliExitCode({ status: 'ok', exitCode: 256 }), 1);
});
