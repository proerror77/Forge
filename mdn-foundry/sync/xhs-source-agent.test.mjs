import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { get as httpGet } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createXhsSourceAgentServer } from './xhs-source-agent.mjs';
import { collectXhsLeads, detectXhsFailClosed, resolveXhsSourceAgentQueries, selectXhsDailyRotationQueries, xhsShanghaiDate } from './social-job-leads-xhs.mjs';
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
  for (const weak of ['', 'a', 'a'.repeat(31), 'a'.repeat(31) + ' ']) {
    assert.throws(() => createXhsSourceAgentServer({ authToken: weak }), /凭证/);
  }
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
    assert.equal(res.headers.get('www-authenticate'), 'Bearer');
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
  }, { allowArbitraryDateForTests: true });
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
  const base = { sourceTimestamp: '2026-12-01T00:00:00.000Z', companyCategory: 'ai_startup', isAiNativeOrStartup: true, isInternOrCampusOnly: false,
    leadType: 'personal_ai_role', intentSignal: 'xhs_ai_hiring', summary: privateText, query: odd[0] };
  const get = await start(t, async options => {
    assert.equal(options.windowDays, 14);
    assert.equal(options.maxNotesPerQuery, 3);
    return { leads: [
      { ...base, noteId: 'a', contactEmail: email, emailFromVisionImage: true },
      { ...base, noteId: 'b' }, { ...base, noteId: 'c', intentSignal: 'cold' },
      { ...base, noteId: 'd', isAiNativeOrStartup: false, leadType: 'company_b2b' },
      { ...base, noteId: 'e', isInternOrCampusOnly: true },
      ...['big_tech', 'research_lab', 'traditional_enterprise'].map(companyCategory =>
        ({ ...base, noteId: 'f', companyCategory, leadType: 'company_b2b' })),
    ] };
  }, { allowArbitraryDateForTests: true });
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
      if (cmd === 'read') return { ok: true, data: { id: 'a', title: 'AI 团队招聘', time: Date.now() - 1000, interact_info: { comment_count: 1 } } };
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
    url: 'http://127.0.0.1:4792/v1/xhs/leads', itemsPath: 'items', timeoutMs: 480_000,
    completeExport: { completePath: 'complete', totalRowsPath: 'totalRows' },
    authHeader: 'Authorization', authPrefix: 'Bearer ',
  });
  assert.equal(connection.secretRef, 'xhs_source_agent_token');
  assert.throws(() => buildXhsDataConnectionSpec({ baseUrl: 'http://other.invalid' }));
  const { definition, targetDatasource } = buildXhsSocialLeadsPipelineSpec();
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
  for (const invalid of [undefined, '', 'pipeline-name', '0'.repeat(36)]) {
    assert.throws(() => buildXhsSyncScheduleSpec({ pipelineId: invalid }), /pipelineId/);
    assert.throws(() => buildXhsDataHealthChecksSpec({ pipelineId: invalid }), /pipelineId/);
  }
  const [fresh, quarantine] = buildXhsDataHealthChecksSpec({ pipelineId });
  for (const check of [fresh, quarantine]) {
    assert.deepEqual(check.target, { kind: 'pipeline', pipelineId });
    assert.equal(check.cooldownSeconds, 3600);
  }
  assert.deepEqual(fresh.config, { maxStalenessSeconds: 129600, warningStalenessSeconds: 100800,
    maxConsecutiveFailures: 1, alertOnSchedulePaused: true });
  assert.deepEqual(quarantine.config, { criticalThreshold: 10, openOnly: true });
  const base = buildXhsDataHealthChecksSpec({ pipelineId, includeSchedulePausedCheck: false });
  assert.deepEqual(base, [{ ...fresh, config: {
    maxStalenessSeconds: 129600, warningStalenessSeconds: 100800, maxConsecutiveFailures: 1,
  } }, quarantine]);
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

// 引擎自带 Zod。独立运行时不引入 npm 依赖，CI 与本地矩阵必须解析真实的严格结构。
// MDN-Foundry #115 @7cee5b5 packages/runtime/data-health.ts 的 pipeline 分支。
if (process.env.MDN_FOUNDRY_ENGINE_DIR) test('F5 严格 Zod 契约及 Gap D 扩展', () => {
  const { z } = createRequire(join(process.env.MDN_FOUNDRY_ENGINE_DIR, 'package.json'))('zod');
  const pipelineId = randomUUID();
  const common = {
    name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/),
    description: z.string().max(500).optional(),
    cooldownSeconds: z.number().int().min(0).max(30 * 86_400).default(300),
    enabled: z.boolean().default(true),
    egressTarget: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,119}$/).nullable().optional(),
    target: z.strictObject({ kind: z.literal('pipeline'), pipelineId: z.uuid() }),
  };
  const seconds = z.number().finite().positive().max(365 * 86_400);
  const threshold = z.number().int().min(0).max(10_000_000);
  const schema = gapD => z.discriminatedUnion('kind', [
    z.strictObject({ ...common, kind: z.literal('freshness'), config: z.strictObject({
      maxStalenessSeconds: seconds, warningStalenessSeconds: seconds.optional(),
      stuckBuildTimeoutSeconds: seconds.optional(), maxConsecutiveFailures: z.number().int().min(1).max(1000).default(1),
      ...(gapD ? { alertOnSchedulePaused: z.boolean() } : {}),
    }).refine(c => c.warningStalenessSeconds === undefined || c.warningStalenessSeconds < c.maxStalenessSeconds) }),
    z.strictObject({ ...common, kind: z.literal('quarantine_spike'), config: z.strictObject({
      warningThreshold: threshold.optional(), criticalThreshold: threshold,
      windowSeconds: z.number().int().min(1).max(365 * 86_400).optional(), openOnly: z.boolean().optional(),
    }).refine(c => c.warningThreshold === undefined || c.warningThreshold < c.criticalThreshold) }),
  ]);
  for (const includeSchedulePausedCheck of [false, true]) {
    const checks = buildXhsDataHealthChecksSpec({ pipelineId, includeSchedulePausedCheck });
    const contract = schema(includeSchedulePausedCheck);
    for (const check of checks) assert.deepEqual(contract.parse(check), check);
    assert.equal(schema(false).safeParse(checks[0]).success, !includeSchedulePausedCheck);
  }
});

function fakeCli(t, script) {
  const dir = mkdtempSync(join(tmpdir(), 'xhs-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'xhs');
  writeFileSync(bin, '#!/usr/bin/env node\n' + script, { mode: 0o700 });
  return bin;
}

test('CLI 内嵌 ASCII 转义风控错误经真实进程及 HTTP 触发 423', async t => {
  let xhsBin;
  const get = await start(t, options => collectXhsLeads({ ...options, xhsBin, proxyConfigPath: null }));
  for (const [code, msg, expected] of [
    [300013, '访问频次异常', 'rate_limited_risk'], [300011, '账号异常', 'rate_limited_risk'],
    [300012, 'IP受限', 'rate_limited_risk'], [300015, '需验证', 'captcha_required'],
    [-100, '登录已过期', 'not_authenticated'],
  ]) {
    const inner = JSON.stringify({ code, msg }).replace(/[^\x00-\x7f]/g,
      c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    const payload = { ok: false, error: { code: 'api_error', message: 'API error: ' + inner } };
    xhsBin = fakeCli(t, 'console.log(JSON.stringify(' + JSON.stringify(payload) + ')); process.exitCode = 1;');
    const { status, headers, body } = await get();
    assert.equal(status, 423);
    assert.equal(headers.get('x-foundry-fail-closed'), 'true');
    assert.equal(body.code, expected);
    assert.equal((await get('/health')).body.lastRun.reasonCode, expected);
  }
  for (const field of ['stderr', 'stdout', 'errorMessage']) {
    assert.equal(detectXhsFailClosed({ ok: false, [field]: '\\u5b89\\u5168\\u9a8c\\u8bc1' }).reason, 'captcha_required');
  }
  assert.equal(detectXhsFailClosed({ ok: true, stdout: '正文中出现 HTTP 429' }).failClosed, false);
});

const freshNote = id => ({ id, title: 'AI 初创团队招聘工程师', time: Date.now() - 60_000 });
function fixtureOptions(read, ids = ['a']) {
  return {
    proxyConfigPath: null, sleepFn: async () => {}, visionApiKey: randomUUID(),
    runXhsCli: async ([cmd, id]) => {
      if (cmd === 'search') return { ok: true, data: { items: ids.map(freshNote) } };
      assert.equal(cmd, 'read');
      return { ok: true, data: read(id) };
    },
  };
}

test('空笔记与有效笔记同批时只导出有效详情，全部不可用时返回 502', async t => {
  let counts;
  let ids = ['empty', 'valid'];
  const get = await start(t, async options => {
    const result = await collectXhsLeads({ ...options, skipVision: true,
      ...fixtureOptions(id => id === 'valid' ? { items: [{ id, note_card: freshNote(id) }] } : { items: [] }, ids) });
    counts = result.counts;
    return result;
  });
  const { status, body } = await get();
  assert.equal(status, 200);
  assert.deepEqual(body.items.map(item => item.noteId), ['valid']);
  assert.ok(Number.isFinite(Date.parse(body.items[0].publishedAt)));
  assert.equal(counts.skippedUnavailableNotes, 1);
  ids = ['empty', 'empty2'];
  const failed = await get();
  assert.equal(failed.status, 502);
  assert.equal(failed.body.complete, false);
  assert.equal(failed.body.reasonCode, 'xhs_incomplete');
  assert.equal((await get('/health')).body.lastRun.reasonCode, 'xhs_incomplete');
});

test('详情缺内容、错 ID、无日期、未来或过期时不得用搜索字段或模型补全', async t => {
  const reads = {
    mismatch: { id: 'mismatch', note_card: freshNote('wrong') },
    blank: { id: 'blank', time: Date.now() - 1000 }, unknown: { ...freshNote('unknown'), time: null },
    future: { ...freshNote('future'), time: Date.now() + 86_400_000 },
    stale: { ...freshNote('stale'), time: Date.now() - 15 * 86_400_000 }, valid: freshNote('valid'),
  };
  const get = await start(t, options => collectXhsLeads({
    ...options, ...fixtureOptions(id => reads[id], Object.keys(reads)), skipVision: true,
  }));
  const res = await get(path + '?maxNotesPerQuery=99');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.items.map(item => item.noteId), ['valid']);
});

test('视觉服务 429/500 降级，图片 CDN 429 触发小红书风控', async t => {
  let cdn = false;
  let status = 429;
  let result;
  const get = await start(t, async options => {
    result = await collectXhsLeads({ ...options,
      ...fixtureOptions(id => ({ ...freshNote(id), image_list: cdn ? [{ url: 'https://fixture.invalid/a' }] : [] })),
      fetchImpl: async () => new Response(privateText, { status }),
    });
    return result;
  });
  for (status of [429, 500]) {
    const res = await get();
    assert.equal(res.status, 200);
    assert.equal(res.headers.has('x-foundry-fail-closed'), false);
    assert.equal(res.body.totalRows, 1);
    assert.equal(result.leads[0].visionModel, 'fallback_text_only');
    assert.deepEqual(result.warnings, ['视觉服务请求失败，仅提取正文']);
  }
  cdn = true;
  status = 429;
  const res = await get();
  assert.equal(res.status, 423);
  assert.equal(res.body.code, 'rate_limited_risk');
});

test('预算不足跳过评论和视觉识别，视觉超时保留 15 秒且最多 45 秒', async () => {
  for (const remaining of [20_000, 34_000, 100_000]) {
    const calls = [];
    const result = await collectXhsLeads({
      ...fixtureOptions(id => ({ ...freshNote(id), interact_info: { comment_count: remaining < 25_000 ? 1 : 0 } })),
      queries: odd.slice(0, 1), requireComplete: true, deadlineAtMs: Date.now() + remaining,
      visionExtractor: async ({ timeoutMs }) => { calls.push(timeoutMs); throw new Error('模拟降级'); },
    });
    assert.equal(result.leads.length, 1);
    if (remaining < 25_000) {
      assert.equal(result.counts.commentsFetched, 0);
      assert.deepEqual(calls, []);
      assert.match(result.warnings.join(''), /剩余时间不足/);
    } else if (remaining === 34_000) {
      assert.ok(calls[0] <= 19_000 && calls[0] >= 18_000);
    } else assert.deepEqual(calls, [45_000]);
  }
});

test('忽略 SIGTERM 的 CLI 被强制回收后才返回 504 并释放互斥锁', async t => {
  const xhsBin = fakeCli(t, `
    const fs = require('node:fs');
    process.on('SIGTERM', () => fs.writeFileSync(__filename + '.term', 'received'));
    fs.writeFileSync(__filename + '.pid', String(process.pid));
    setInterval(() => {}, 1000);
  `);
  const get = await start(t, options => collectXhsLeads({
    ...options, xhsBin, killGraceMs: 150, proxyConfigPath: null,
  }), { hardDeadlineMs: 1000 });
  const res = await get();
  assert.equal(res.status, 504);
  assert.equal(readFileSync(xhsBin + '.term', 'utf8'), 'received');
  const pid = Number(readFileSync(xhsBin + '.pid', 'utf8'));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  const { body } = await get('/health');
  assert.equal(body.inFlight, false);
  assert.equal(body.lastRun.queryCount, 1);
  assert.equal(body.lastRun.reasonCode, 'deadline_exceeded');
});

test('上海日期仅限今天前后一天，空参数使用默认值，截止时间受限', async t => {
  const calls = [];
  const collector = options => {
    calls.push([options.windowDays, options.maxNotesPerQuery, options.deadlineAtMs - options.referenceDate.getTime()]);
    return { leads: [] };
  };
  const get = await start(t, collector);
  for (const date of ['0000-01-01', '2099-12-31']) {
    assert.equal((await get(path + '?date=' + date + '&allowArbitraryDateForTests=true')).status, 400);
  }
  assert.equal((await get(path + '?windowDays=&maxNotesPerQuery=')).status, 200);
  const capped = await start(t, collector, { hardDeadlineMs: 999_999 });
  assert.equal((await capped(path + '?maxNotesPerQuery=7')).status, 200);
  assert.deepEqual(calls, [[14, 3, 420_000], [14, 6, 540_000]]);
  for (const offset of [-1, 0, 1]) {
    const date = xhsShanghaiDate(Date.now() + offset * 86_400_000);
    assert.equal((await get(path + '?date=' + date)).status, 200);
  }
});

test('健康检查限制 Host，客户端断开中止正在执行的查询', { timeout: 5000 }, async t => {
  const entered = Promise.withResolvers();
  const stopped = Promise.withResolvers();
  const get = await start(t, options => collectXhsLeads({
    ...options, proxyConfigPath: null, runXhsCli: async (_, { signal }) => {
      entered.resolve();
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      stopped.resolve();
      signal.throwIfAborted();
    },
  }));
  const base = 'http://127.0.0.1:' + (await get('/health')).body.port;
  for (const host of ['localhost', '[::1]:1234', '127.0.0.1', 'localhost.invalid', 'other.invalid:1234']) {
    const status = await new Promise((resolve, reject) => {
      httpGet(base + '/health', { headers: { host } }, res => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject);
    });
    assert.equal(status, host.includes('invalid') ? 403 : 200);
  }
  const req = httpGet(base + path, { headers: { authorization: 'Bearer ' + authToken } });
  req.on('error', () => {});
  await entered.promise;
  const { body } = await get('/health');
  assert.equal(body.inFlight, true);
  assert.equal(body.lastRun.queryCount, 1);
  req.destroy();
  await stopped.promise;
  assert.equal((await get('/health')).body.inFlight, false);
});

test('符号链接启动能执行入口，弱凭证仅记录结构化错误', t => {
  const dir = mkdtempSync(join(tmpdir(), 'xhs-symlink-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const link = join(dir, 'agent.mjs');
  symlinkSync(new URL('./xhs-source-agent.mjs', import.meta.url), link);
  const result = spawnSync(process.execPath, [link, '--port', '0'], {
    env: { MDN_XHS_SOURCE_AGENT_TOKEN: 'weak' }, encoding: 'utf8', timeout: 3000,
  });
  assert.equal(result.status, 1);
  assert.deepEqual(JSON.parse(result.stderr), { service: 'mdn-xhs-source-agent', event: 'startup_failed' });
});

test('导出前再次检查采集器返回的发布时间和查询数，拒绝不完整快照', async t => {
  const results = [
    { leads: [{ noteId: 'a', sourceTimestamp: null }] },
    { leads: [{ noteId: 'a', sourceTimestamp: '2026-10-01T00:00:00Z' }] },
    { leads: [], counts: { queriesExecuted: 3 } },
  ];
  const get = await start(t, () => results.shift(), { allowArbitraryDateForTests: true });
  for (let i = 0; i < 3; i++) {
    const { status, body } = await get(path + '?date=2026-12-01');
    assert.equal(status, 502);
    assert.equal(body.reasonCode, 'xhs_incomplete');
    assert.equal(body.complete, false);
  }
});
