import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  PERSONAL_SCHEDULED_JOBS,
  RETIRED_PERSONAL_SCHEDULED_LABELS,
  retirePersonalScheduledJobs,
} from '../deploy/setup-personal-resident.mjs';
import { formatOpportunitySnapshot, resolveCliExitCode, runLifeAutomation } from './run-life-automation.mjs';

test('晨报区分已确认客户销售与全部机会，老版摘要的总数不能推算已确认数量', () => {
  const current = formatOpportunitySnapshot({ activeOpportunities: { count: 47, confirmedClientSales: { count: 1 } } });
  assert.match(current, /已确认客户销售商机 \*\*1\*\*.*全部活跃机会.*47/);
  assert.match(formatOpportunitySnapshot({ activeOpportunities: { count: 8, confirmedClientSales: { count: 0 } } }),
    /已确认客户销售商机 \*\*0\*\*/);
  for (const legacy of [{ activeOpportunities: { count: 47 } }, { summary: { activeOpportunities: 47 } },
    { counts: { activeOpportunities: 47 } }]) {
    assert.match(formatOpportunitySnapshot(legacy), /已确认客户销售商机 \*\*未提供\*\*.*全部活跃机会.*47/);
  }
});

test('PersonalLife 安装器只注册生活任务，保留同步和提醒排程', () => {
  assert.deepEqual(PERSONAL_SCHEDULED_JOBS.map(job => [job.label, job.args]), [
    ['com.mandonothing.personal-life.life-sync', ['--apply', '--days', '3']],
    ['com.mandonothing.personal-life.life-ops-sync', ['--job', 'sync-life-ops', '--apply']],
    ['com.mandonothing.personal-life.process-alerts', ['--job', 'process-alerts', '--apply']],
    ['com.mandonothing.personal-life.morning-brief', ['--job', 'morning-brief', '--apply']],
    ['com.mandonothing.personal-life.meeting-reminder', ['--job', 'meeting-reminder', '--apply']],
    ['com.mandonothing.personal-life.subs-alert', ['--job', 'subs-alert', '--apply']],
  ]);
});

test('重装 PersonalLife 时退役四个旧影音 LaunchAgent 并删除旧 plist，不影响活跃生活任务', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'retire-media-agents-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const label of RETIRED_PERSONAL_SCHEDULED_LABELS) {
    writeFileSync(join(dir, `${label}.plist`), '<plist/>', 'utf8');
  }
  const activePlist = join(dir, 'com.mandonothing.personal-life.subs-alert.plist');
  writeFileSync(activePlist, '<plist/>', 'utf8');
  const calls = [];
  const res = await retirePersonalScheduledJobs({
    launchAgentsDir: dir,
    uid: 501,
    runLaunchctl: (cmd, args) => {
      calls.push([cmd, ...args]);
      if (args[1].endsWith('media-hunt')) throw new Error('not loaded');
    },
  });
  assert.deepEqual(res.retiredLabels, [
    'com.mandonothing.personal-life.media-fullrun',
    'com.mandonothing.personal-life.media-hunt',
    'com.mandonothing.personal-life.media-nightly',
    'com.mandonothing.personal-life.pansou-audit',
  ]);
  assert.equal(calls.length, 4);
  assert.equal(res.removedPlists.length, 4);
  for (const label of RETIRED_PERSONAL_SCHEDULED_LABELS) {
    assert.equal(existsSync(join(dir, `${label}.plist`)), false);
  }
  assert.equal(existsSync(activePlist), true);
});

test('直接调用与命令行都在读取凭据前拒绝影音任务与未知任务', async t => {
  const home = mkdtempSync(join(tmpdir(), 'life-auto-retired-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('./run-life-automation.mjs', import.meta.url));
  for (const job of ['media-fullrun', 'media-hunt', 'media-nightly', 'pansou-audit', 'unknown']) {
    await assert.rejects(runLifeAutomation({ job, mode: 'apply', personalHomeDir: home }), /必须指定合法 job/);
    const result = spawnSync(process.execPath, [script, '--job', job, '--apply'], {
      env: { HOME: home, MDN_PERSONAL_HOME: home }, encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /必须指定合法 job/);
    assert.equal(result.stdout, '');
  }
});

test('没有未读提醒时流程告警正常静默，且不发送通知', async t => {
  const calls = [];
  const server = createServer((req, res) => {
    calls.push(req.url);
    req.resume();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ items: [] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const result = await runLifeAutomation({
    job: 'process-alerts', mode: 'apply',
    personalToken: 'test-personal', personalGatewayUrl: `http://127.0.0.1:${server.address().port}`,
    companyToken: 'test-company', companyGatewayUrl: 'http://127.0.0.1:1',
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.silent, true);
  assert.ok(calls.includes('/ontology/services/process_notifications'));
  assert.ok(!calls.includes('/ontology/actions'));
});

test('命令行保持有效的退出码，异常值统一为 1', () => {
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

test('旧补偿命令对本机、指定时钟和自定义端点均只读', async t => {
  const calls = [];
  const server = createServer((req, res) => {
    calls.push(req.url);
    req.resume();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.url === '/health'
      ? { status: 'ok', ontologyRelease: 'a'.repeat(64) } : { items: [] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const opts = { job: 'event-clock', personalToken: 'test', personalGatewayUrl: 'http://127.0.0.1:' + server.address().port };
  const plan = await runLifeAutomation({ ...opts, mode: 'dry-run' });
  assert.equal(plan.completed, 0);
  assert.deepEqual(calls, ['/health', '/ontology/query', '/health']);
  await assert.rejects(runLifeAutomation({ ...opts, mode: 'apply' }), /仅可预览/);
  await assert.rejects(runLifeAutomation({ ...opts, mode: 'apply', personalGatewayUrl: 'http://127.0.0.1:4781' }), /仅可预览/);
  await assert.rejects(runLifeAutomation({ ...opts, mode: 'apply', personalGatewayUrl: 'http://127.0.0.1:4781',
    nowIso: '2099-01-01T00:00:00Z' }), /仅可预览/);
  assert.equal(calls.length, 3);
});
