import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createXhsSourceAgentServer } from './xhs-source-agent.mjs';
import { collectXhsLeads, resolveXhsSourceAgentQueries, selectXhsDailyRotationQueries } from './social-job-leads-xhs.mjs';
import {
  buildXhsDataConnectionSpec, buildXhsSocialLeadsPipelineSpec, buildXhsSyncScheduleSpec, buildXhsDataHealthChecksSpec,
} from '../deploy/xhs-social-leads-pipeline-spec.mjs';

const odd = ['AI 创业 招聘', 'AI native 招聘', 'Founding Engineer 招聘', 'AI 出海 招聘'];
const even = ['Agent 创业 招聘', 'AI 初创 团队 招人', 'Forward Deployed Engineer 招聘', 'AI 产品 早期 招聘'];
const path = '/v1/xhs/leads';
const authToken = randomUUID();
const email = ['Hiring', 'fixture.invalid'].join('@');
const privateText = [authToken, email, 'cookie=hidden'].join(' ');

async function start(t, collector, options = {}) {
  const agent = createXhsSourceAgentServer({ port: 0, authToken, collector, ...options });
  const { baseUrl, port } = await agent.listen();
  assert.equal(baseUrl, 'http://127.0.0.1:' + port);
  t.after(() => agent.close());
  return async (route = path, authorization = 'Bearer ' + authToken, method = 'GET') => {
    const response = await fetch(baseUrl + route, { method, headers: authorization ? { authorization } : {} });
    const body = await response.json();
    assert.equal(JSON.stringify(body).includes(authToken), false);
    assert.equal(JSON.stringify(body).includes('hidden'), false);
    if (route === '/health' || response.status !== 200) assert.doesNotMatch(JSON.stringify(body), /@/);
    return { status: response.status, headers: response.headers, body };
  };
}

test('回环限制和凭证文件权限', async t => {
  for (const host of ['0.0.0.0', '192.168.1.2', '::']) {
    assert.throws(() => createXhsSourceAgentServer({ host, authToken }), /loopback/);
  }
  assert.throws(() => createXhsSourceAgentServer({ authToken: '' }), /凭证/);
  const dir = mkdtempSync(join(tmpdir(), 'xhs-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tokenFile = join(dir, 'credential');
  writeFileSync(tokenFile, authToken + '\n');
  chmodSync(tokenFile, 0o644);
  assert.throws(() => createXhsSourceAgentServer({ tokenFile }), /0600/);
  chmodSync(tokenFile, 0o600);
  const get = await start(t, async () => ({ leads: [] }), { tokenFile, authToken: undefined });
  assert.equal((await get()).status, 200);
});

test('被动健康检查与鉴权，不接受写操作、未知路径或无效日期', async t => {
  let calls = 0;
  const get = await start(t, () => { calls++; });
  for (const header of [null, 'Basic ' + authToken, 'Bearer wrong', 'Bearer  ' + authToken]) {
    const res = await get(path, header);
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { error: 'unauthorized' });
  }
  assert.equal((await get(path, undefined, 'POST')).status, 405);
  assert.equal((await get('/other')).status, 404);
  assert.equal((await get(path + '?date=2026-02-30')).status, 400);
  const { status, body } = await get('/health', null);
  assert.equal(status, 200);
  assert.deepEqual(body, { status: 'ok', service: 'mdn-xhs-source-agent', loopbackOnly: true,
    host: '127.0.0.1', port: body.port, bossPaused: true, readOnly: true, uptimeSec: body.uptimeSec,
    inFlight: false, lastRun: null });
  assert.equal(calls, 0);
});

test('上海日期跨日、轮换上限及真实采集器只读命令', async t => {
  assert.deepEqual(selectXhsDailyRotationQueries('2026-12-01T15:59:59Z'), odd);
  assert.deepEqual(selectXhsDailyRotationQueries('2026-12-01T16:00:00Z'), even);
  const queries = [...odd, ...even];
  assert.deepEqual(resolveXhsSourceAgentQueries({ queries }), odd);
  assert.equal(resolveXhsSourceAgentQueries({ queries, maxQueries: 99 }).length, 5);
  const calls = [];
  const get = await start(t, options => {
    assert.equal(options.windowDays, 30);
    assert.equal(options.maxNotesPerQuery, 1);
    assert.equal(options.skipVision, true);
    return collectXhsLeads({ ...options, proxyConfigPath: null, sleepFn: async () => {},
      runXhsCli: async args => { calls.push(args); return { ok: true, data: { items: [] } }; } });
  });
  for (const [date, bucket, expected] of [['2026-12-01', 'odd', odd], ['2026-12-02', 'even', even]]) {
    const { body, status } = await get(path + '?windowDays=99&maxNotesPerQuery=0&skipVision=1&date=' + date);
    assert.equal(status, 200);
    assert.equal(body.rotationBucket, bucket);
    assert.equal(body.rotationDateShanghai, date);
    assert.deepEqual(body.queriesExecuted, expected);
    assert.deepEqual(calls.splice(0), expected.map(q => ['search', q, '--json']));
  }
});

test('完整导出、稳定主键、联系方式、人工私信与排除项', async t => {
  const base = { companyCategory: 'ai_startup', isAiNativeOrStartup: true, isInternOrCampusOnly: false,
    leadType: 'personal_ai_role', intentSignal: 'xhs_ai_hiring', summary: privateText, query: odd[0] };
  const get = await start(t, async options => {
    assert.equal(options.windowDays, 14);
    assert.equal(options.maxNotesPerQuery, 6);
    return { leads: [
      { ...base, noteId: 'a', contactEmail: email, emailFromVisionImage: true },
      { ...base, noteId: 'b' }, { ...base, noteId: 'c', intentSignal: 'cold' },
      { ...base, noteId: 'd', isAiNativeOrStartup: false, leadType: 'company_b2b' },
      { ...base, noteId: 'e', isInternOrCampusOnly: true },
      ...['big_tech', 'research_lab', 'traditional_enterprise'].map(companyCategory =>
        ({ ...base, noteId: 'f', companyCategory, leadType: 'company_b2b' })),
    ] };
  });
  const { body, status } = await get(path + '?date=2026-12-01');
  assert.equal(status, 200);
  assert.equal(body.complete, true);
  assert.equal(body.totalRows, 4);
  assert.equal(body.items.length, body.totalRows);
  const [a, b, c, d] = body.items;
  assert.equal(a.leadKey, createHash('sha256').update('xiaohongshu:a').digest('hex'));
  assert.equal(a.contactEmail, email.toLowerCase());
  assert.equal(a.emailFromVisionImage, true);
  assert.equal(a.followUpChannel, 'email');
  assert.equal(a.needsManualDmFollowUp, false);
  assert.doesNotMatch(a.summary + a.evidenceNote, /@/);
  assert.equal(JSON.parse(a.evidenceNote).queryTerm, odd[0]);
  assert.equal(b.followUpChannel, 'xhs_manual_dm');
  assert.equal(b.contactEmail, '');
  assert.equal(b.needsManualDmFollowUp, true);
  assert.equal(c.needsManualDmFollowUp, false);
  assert.equal(d.leadTrack, 'b2b_opportunity');
  assert.equal(d.needsManualDmFollowUp, false);
  assert.equal((await get('/health')).body.lastRun.totalRows, 4);
});

for (const reason of ['captcha_required', 'verification_required', 'not_authenticated', 'ip_blocked',
  'rate_limited', 'risk_control', 'signature_error', 'rate_limited_risk']) {
  test('423 零重试并脱敏 ' + reason, async t => {
    const code = ['captcha_required', 'verification_required'].includes(reason) ? 'captcha_required'
      : reason === 'not_authenticated' ? reason : 'rate_limited_risk';
    let calls = 0;
    const get = await start(t, () => {
      calls++;
      if (reason === 'signature_error') throw new Error(reason + ' ' + privateText);
      return { failClosed: true, stoppedReason: reason + ' ' + privateText, leads: [{}] };
    });
    const { status, body, headers } = await get();
    assert.equal(status, 423);
    assert.equal(headers.get('x-foundry-fail-closed'), 'true');
    assert.equal(headers.get('cache-control'), 'no-store');
    assert.equal(body.failClosed, true);
    assert.equal(body.code, code);
    assert.ok(body.message && body.queriedAt && body.rotationBucket);
    assert.equal(body.items, undefined);
    assert.equal((await get('/health')).body.lastRun.failClosedCode, code);
    assert.equal(calls, 1);
  });
}

test('评论触发验证时立即停止，不进入视觉识别', async t => {
  const commands = [];
  const get = await start(t, options => collectXhsLeads({
    ...options, proxyConfigPath: null, sleepFn: async () => {},
    runXhsCli: async ([cmd]) => {
      commands.push(cmd);
      if (cmd === 'search') return { ok: true, data: { items: [{ id: 'a' }] } };
      if (cmd === 'read') return { ok: true, data: { id: 'a', interact_info: { comment_count: 1 } } };
      return { ok: false, errorCode: 'verification_required' };
    },
    imageLoader: async () => { commands.push('vision'); },
  }));
  assert.equal((await get()).status, 423);
  assert.deepEqual(commands, ['search', 'read', 'comments']);
});

test('超时中止并持续持锁到采集退出', async t => {
  const pending = Promise.withResolvers();
  let signal;
  const get = await start(t, options => { signal = options.signal; return pending.promise; }, { hardDeadlineMs: 25 });
  const res = await get();
  assert.equal(res.status, 504);
  assert.equal(res.body.complete, false);
  assert.equal(res.body.error, 'source_agent_deadline_exceeded');
  assert.ok(signal.aborted);
  assert.equal((await get()).status, 409);
  pending.resolve({ leads: [] });
  assert.equal((await get('/health')).body.inFlight, false);
});

test('并发互斥，异常和不完整结果不导出', async t => {
  const pending = Promise.withResolvers();
  const entered = Promise.withResolvers();
  let calls = 0;
  const get = await start(t, async () => {
    if (++calls === 1) { entered.resolve(); return pending.promise; }
    if (calls === 2) throw new Error(privateText);
    return { complete: false, leads: [] };
  });
  const first = get();
  await entered.promise;
  const second = await get();
  assert.equal(second.status, 409);
  assert.equal(second.body.error, 'scrape_in_progress');
  assert.equal(calls, 1);
  pending.resolve({ leads: [] });
  assert.equal((await first).status, 200);
  assert.equal((await get()).status, 502);
  assert.equal((await get()).status, 502);
});

test('Foundry 原生连接、管道、调度和健康契约', () => {
  const connection = buildXhsDataConnectionSpec();
  assert.deepEqual(connection.config, {
    url: 'http://127.0.0.1:4792/v1/xhs/leads', itemsPath: 'items', timeoutMs: 300_000,
    completeExport: { completePath: 'complete', totalRowsPath: 'totalRows' },
    authHeader: 'Authorization', authPrefix: 'Bearer ',
  });
  assert.equal(connection.secretRef, 'xhs_source_agent_token');
  assert.throws(() => buildXhsDataConnectionSpec({ baseUrl: 'http://other.invalid' }));
  const { definition, name, targetDatasource } = buildXhsSocialLeadsPipelineSpec();
  assert.equal(targetDatasource, 'SocialLeadRawSource');
  assert.equal(definition.inputs[0].connectionName, connection.name);
  assert.deepEqual(definition.steps.at(-1).keys, ['leadKey']);
  assert.deepEqual(definition.expectations.find(e => e.field === 'sourceChannel').values, ['xiaohongshu']);
  assert.deepEqual(definition.expectations.filter(e => e.kind === 'not_null').map(e => e.field),
    ['leadKey', 'noteId', 'sourceUrl', 'followUpChannel']);
  assert.deepEqual(definition.expectations.at(-1), { name: 'volume', kind: 'row_count_bounds', minRows: 0, maxRows: 64 });
  const pipelineId = randomUUID();
  assert.deepEqual(buildXhsSyncScheduleSpec({ pipelineId }), {
    pipelineId, dailyAt: '09:20', timezone: 'Asia/Shanghai', mode: 'incremental', enabled: true,
    skipUnchanged: true, pauseOnFatalHttpStatuses: [423, 451], pauseOnFailClosedHeader: true,
  });
  const [fresh, quarantine] = buildXhsDataHealthChecksSpec();
  for (const check of [fresh, quarantine]) {
    assert.deepEqual(check.target, { kind: 'pipeline', pipelineName: name });
    assert.equal(check.cooldownSeconds, 3600);
  }
  assert.deepEqual(fresh.config, { maxStalenessSeconds: 129600, warningStalenessSeconds: 100800,
    maxConsecutiveFailures: 1, alertOnSchedulePaused: true });
  assert.equal(quarantine.config.maxOpenQuarantinedRows, 10);
});

test('真实采集器在请求中收到中止信号，且不执行第二次搜索', async t => {
  let calls = 0;
  const stopped = Promise.withResolvers();
  const get = await start(t, options => collectXhsLeads({
    ...options, proxyConfigPath: null,
    runXhsCli: async (_args, { signal }) => {
      calls++;
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      stopped.resolve();
      return { ok: true, data: { items: [] } };
    },
  }), { hardDeadlineMs: 80 });
  assert.equal((await get()).status, 504);
  await stopped.promise;
  assert.equal(calls, 1);
});

test('采集失败不伪装成完整空快照', async t => {
  const get = await start(t, options => collectXhsLeads({
    ...options, proxyConfigPath: null, runXhsCli: async () => ({ ok: false, errorMessage: privateText }),
  }));
  const res = await get();
  assert.equal(res.status, 502);
  assert.equal(res.body.complete, false);
});
