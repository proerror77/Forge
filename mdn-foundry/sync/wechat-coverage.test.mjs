import test from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildIntakePlan, collectAndIngest, collectWechatChannel, makePeerFingerprint } from './collect-comm-intake.mjs';
import { readFreshUnifiedChannelSnapshot, writeUnifiedChannelSnapshot } from './unified-channel-bus.mjs';
import { extractPipelineInputs } from './extract-pipeline-inputs.mjs';

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wx-coverage-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function mockGateway(t) {
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/health')) return Response.json({ status: 'ok', ontologyRelease: 'test' });
    if (url.endsWith('/ontology/query')) return Response.json({ items: [] });
    throw new Error('Unexpected test request');
  });
}

const extract = (dir, report) => extractPipelineInputs({
  homeDir: dir, token: 'synthetic', dryRun: true, triggerPipelines: false,
  fetcher: async () => Response.json({ items: [] }),
  collectAndIngestFn: async () => report,
});

test('微信覆盖统计按实际检查会话计数，样本脱敏且不超过 20 条', async t => {
  const dir = temp(t);
  const cachePath = join(dir, 'cache.json');
  const ts = 1790000000;
  const sessions = Array.from({ length: 26 }, (_, i) => ({
    chat_type: 'private', username: 'wxid_sample_' + i, timestamp: ts, chat: '合成 13812345678',
  }));
  sessions.push({ chat_type: 'official_account', username: 'gh_test', timestamp: ts });
  sessions.push({ chat_type: 'private', username: 'old', timestamp: ts - 864000 });
  mockGateway(t);
  const report = await collectAndIngest({
    token: 'synthetic',
    channels: ['wechat'], mode: 'dry-run', classifier: 'rules', now: new Date(ts * 1000),
    unifiedCachePath: cachePath, busLockPath: join(dir, 'lock'), overridesPath: null, knownContactsPath: null,
    wechatCollectorOptions: {
      execJson: async (_cmd, args) => args.includes('sessions')
        ? { sessions, meta: { unknown_shards: ['message/message_1.db'] } }
        : { messages: [{ timestamp: args[2] === 'wxid_sample_25' ? ts : ts - 700, content: 'synthetic' }] },
      ftsFallback: {
        querySessionBatch: async requests => requests.map((_, i) => ({ ok: i >= 3, used: true, messages: [] })),
      },
    },
  });
  const cache = readFreshUnifiedChannelSnapshot({ cachePath });
  const summary = (await extract(dir, report)).channelCapture;
  assert.equal(summary.status, 'partial_coverage');
  assert.equal(summary.wechatCoverage.status, 'partial');
  assert.equal(summary.wechatCoverage.unknownShardCount, 1);
  for (const stats of [report.channelMeta.wechat, report.unifiedBusSnapshot.wechatTelemetry,
    cache.channelMeta.wechat, summary.wechatCoverage]) {
    assert.equal(stats.checkedChatCount, 26);
    assert.equal(stats.staleChatCount, 25);
    assert.equal(stats.ftsFailureCount, 3);
  }
  for (const stats of [report.channelMeta.wechat, cache.channelMeta.wechat]) {
    assert.equal(stats.staleChats.length, 20);
    assert.equal(stats.lagDiagnostics.length, stats.staleChatCount);
    assert.deepEqual(stats.lagDiagnostics.map(d => d.peerFingerprint),
      sessions.slice(0, 25).map(s => makePeerFingerprint('wechat', 'wx:' + s.username)));
    assert.deepEqual(stats.staleChats.map(c => c.peerFingerprint),
      stats.lagDiagnostics.slice(0, 20).map(d => d.peerFingerprint));
    assert.equal(stats.lagDiagnostics.filter(d => d.ftsFailed).length, 3);
    assert.ok(stats.lagDiagnostics.every(d => d.lagSeconds === 700 && d.ftsAttempted));
    assert.doesNotMatch(JSON.stringify(stats.lagDiagnostics), /合成|13812345678|wxid_sample_|"username"/);
    assert.doesNotMatch(JSON.stringify(stats.staleChats), /13812345678|wxid_sample_|"username"/);
  }
  assert.match(report.channelWarnings.wechat.join(' '), /25 stale/);
  assert.doesNotMatch(report.channelWarnings.wechat.join(' '), /wx init/);
});

test('旧版状态字段为正常时，未知分片和补读失败仍判定为部分覆盖', async t => {
  const dir = temp(t);
  for (const [extra, expected] of [
    [{ unknownShards: ['message/message_1.db'] }, 'partial'],
    [{ ftsFailureCount: 1 }, 'partial'],
    [{ staleChatCount: 25 }, 'partial'],
    [{}, 'complete'],
  ]) {
    const wechat = { stale: false, staleChats: [], ...extra };
    const result = await extract(dir, { status: 'ok', channelMeta: { wechat } });
    assert.equal(result.channelCapture.wechatCoverage.status, expected);
  }
});

test('无时间的会话预览和历史读取失败均降级，预览不进入计划、检查点或共享缓存', async t => {
  const dir = temp(t);
  const cachePath = join(dir, 'cache.json');
  const now = new Date('2026-12-15T03:00:00Z');
  const wechatCollectorOptions = {
    execJson: async (_cmd, args) => {
      if (args.includes('sessions')) return { sessions: [
        { username: 'wxid_failed_preview', chat_type: 'private', summary: 'synthetic preview' },
        { username: 'wxid_failed', chat_type: 'private' },
        { username: 'wxid_empty', chat_type: 'private', summary: 'synthetic preview' },
      ] };
      if (args[2] === 'wxid_empty') return { messages: [] };
      throw new Error('synthetic history failure');
    },
    ftsFallback: { querySessionBatch: async requests => requests.map(() => ({ ok: true, messages: [] })) },
  };
  mockGateway(t);
  const raw = await collectWechatChannel({
    nowIso: now.toISOString(), startMs: now.getTime() - 86400000, ...wechatCollectorOptions,
  });
  assert.equal(raw.meta.stale, true);
  assert.equal(raw.meta.staleChatCount, 3);
  assert.deepEqual(raw.meta.lagDiagnostics.map(d => [d.historyFailed, d.previewOnly, d.lagSeconds, d.status]), [
    [true, true, null, 'history_unavailable'],
    [true, false, null, 'history_unavailable'],
    [false, true, null, 'preview_only'],
  ]);
  assert.doesNotMatch(JSON.stringify(raw.meta.lagDiagnostics), /synthetic|wxid_/);
  assert.deepEqual(raw.meta.unknownShards, []);
  assert.equal(raw.items.length, 2);
  assert.ok(raw.items.every(c => c.messages[0].fromSessionSummary));
  const plan = await buildIntakePlan({ conversations: raw.items, classifier: 'rules', includeNoise: true });
  assert.deepEqual(plan.planned, []);
  assert.deepEqual(plan.watermarkUpdatesByChannel, {});
  const report = await collectAndIngest({
    token: 'synthetic', channels: ['wechat'], mode: 'dry-run', classifier: 'rules', now,
    unifiedCachePath: cachePath, busLockPath: join(dir, 'lock'), overridesPath: null, knownContactsPath: null,
    wechatCollectorOptions,
  });
  assert.equal(report.collectedCountsByChannel.wechat, 0);
  assert.equal((await extract(dir, report)).channelCapture.status, 'partial_coverage');
  assert.deepEqual(readFreshUnifiedChannelSnapshot({ cachePath }).channels.wechat, []);
  assert.doesNotMatch(readFileSync(cachePath, 'utf8'), /synthetic preview/);
});

test('旧版样本不能推断滞后会话总数，读写快照均排除预览并保留真实消息', async t => {
  const dir = temp(t);
  const cachePath = join(dir, 'cache.json');
  const wechat = { stale: false, staleChats: [{ status: 'possibly_stale' }] };
  const result = await extract(dir, { status: 'ok', channelMeta: { wechat } });
  assert.equal(result.channelCapture.wechatCoverage.status, 'partial');
  assert.equal(result.channelCapture.wechatCoverage.staleChatCount, null);
  const preview = { fromSessionSummary: true, text: 'preview' };
  const message = { id: 'real', text: 'synthetic', direction: 'outbound', occurredAt: '2026-12-15T03:00:00Z' };
  const channels = { wechat: [{ messages: [preview] }, { messages: [message, preview] }] };
  const summary = writeUnifiedChannelSnapshot({ channelMeta: { wechat }, channels }, { cachePath });
  assert.equal(summary.wechatTelemetry.stale, true);
  assert.equal(summary.wechatTelemetry.staleChatCount, null);
  const snapshot = JSON.parse(readFileSync(cachePath, 'utf8'));
  const expected = [{ messages: [message], direction: 'outbound', occurredAt: message.occurredAt }];
  assert.deepEqual(snapshot.channels.wechat, expected);
  writeFileSync(cachePath, JSON.stringify({ ...snapshot, channels }));
  assert.deepEqual(readFreshUnifiedChannelSnapshot({ cachePath }).channels.wechat, expected);
});

test('历史数组和三种包装格式均可读，错误对象不得当作空历史', async () => {
  const nowIso = '2026-12-15T03:00:00Z';
  const messages = [{ content: 'synthetic', timestamp: Date.parse(nowIso) / 1000, local_id: 1 }];
  for (const history of [messages, { messages }, { history: messages }, { data: messages },
    { error: 'unavailable', warnings: messages }, { error: 'unavailable', messages: [] }]) {
    const raw = await collectWechatChannel({
      nowIso, startMs: Date.parse(nowIso) - 86400000,
      execJson: async (_, args) => args.includes('sessions')
        ? { sessions: [{ username: 'wxid_synthetic', chat_type: 'private' }] } : history,
      ftsFallback: { querySessionBatch: async requests => requests.map(() => ({ ok: true, messages: [] })) },
    });
    assert.equal(raw.items.length, history.error ? 0 : 1);
    assert.equal(raw.meta.staleChatCount, history.error ? 1 : 0);
  }
});

test('补读仅部分追平时，诊断分列原始和合并时间，不透传读取器状态文本', async () => {
  const ts = 1790000000;
  const iso = seconds => new Date(seconds * 1000).toISOString();
  const result = await collectWechatChannel({
    nowIso: iso(ts), startMs: (ts - 86400) * 1000,
    execJson: async (_, args) => args.includes('sessions')
      ? { sessions: [{ username: 'wxid_sample', chat: '私密昵称', chat_type: 'private', timestamp: ts }] }
      : { messages: [{ timestamp: ts - 900, content: '私密旧正文', local_id: 1 }],
        meta: { status: 'possibly_stale_unknown_shards /private/path secret' } },
    ftsFallback: { querySessionBatch: async () => [
      { ok: true, used: true, messages: [{ timestamp: ts - 300, content: '私密新正文', local_id: 2 }] },
    ] },
  });
  assert.deepEqual(result.meta.lagDiagnostics, [{
    peerFingerprint: makePeerFingerprint('wechat', result.items[0].rawKey),
    status: 'possibly_stale_unknown_shards', sessionLastAt: iso(ts), historyLatestAt: iso(ts - 900),
    chatLatestAt: iso(ts - 300), lagSeconds: 300, historyFailed: false,
    ftsAttempted: true, ftsFailed: false, ftsRecoveredMessages: 1, previewOnly: false,
  }]);
  assert.equal(result.meta.staleChatCount, 1);
  assert.equal(result.meta.stale, true);
});

function mockGraphReads(t) {
  const row = (type, id, name) => ({ ref: { type, id }, properties: { id, name } });
  const objects = {
    Organization: [row('Organization', 'org-1', 'Example Labs')],
    Person: [row('Person', 'person-1', 'Alex Chen')],
    Opportunity: [row('Opportunity', 'opp-1', 'AI 试点')],
    CommunicationIntake: [],
  };
  const rows = [
    { kind: 'person', from_id: 'person-1', to_id: 'org-1' },
    { kind: 'opportunity', from_id: 'opp-1', to_id: 'org-1' },
  ];
  const state = {
    objects, rows, requests: [], active: 0, peak: 0, sql: () => Response.json({ rows, rowCount: 2, truncated: false }),
    page: q => Response.json({ items: objects[q.type] }),
  };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.authorization, 'Bearer synthetic');
    const path = new URL(url).pathname;
    const body = JSON.parse(options.body ?? '{}');
    state.requests.push({ path, body });
    state.peak = Math.max(state.peak, ++state.active);
    try {
      await Promise.resolve();
      if (path === '/health') return Response.json({ status: 'ok' });
      if (path === '/ontology/query') {
        assert.equal(body.query.limit, 100);
        return state.page(body.query);
      }
      if (path === '/ontology/services/lookup_entity') return Response.json({ bound: false });
      assert.equal(path, '/api/v2/ontologies/MDNCompany/sql/query');
      assert.match(body.query, /PersonOrganization.*UNION ALL.*OpportunityOrganization/s);
      assert.equal(body.maxRows, 10000);
      return state.sql();
    } finally { state.active--; }
  });
  const occurredAt = '2026-12-13T11:00:00.000Z';
  state.run = (withMessage = false) => collectAndIngest({
    mode: 'dry-run', gatewayExplicit: true, token: 'synthetic', channels: ['wechat'], classifier: 'rules',
    overridesPath: null, knownContactsPath: null, now: new Date(occurredAt),
    fixtureData: { channels: { wechat: withMessage ? [{
      channel: 'wechat', rawKey: 'wx:mock', peerName: 'Alex Chen', peerIds: ['mock'], occurredAt,
      messages: [{ id: '1', occurredAt, text: '周三做 Agent 工作坊演示和报价评审', direction: 'inbound' }],
    }] : [] } },
  });
  return state;
}

test('one authorized bulk link read replaces per-object requests and preserves matching', async t => {
  const f = mockGraphReads(t);
  const result = await f.run(true);
  assert.equal(result.plannedPayloads[0].input.matchedOrganization.id, 'org-1');
  assert.equal(f.requests.filter(r => r.path.endsWith('/sql/query')).length, 1);
  assert.ok(!f.requests.some(r => r.body.query?.from));
  assert.equal(f.peak, 2);
  f.sql = () => new Response('', { status: 404 });
  const legacy = await f.run(true);
  assert.deepEqual(legacy.plannedPayloads, result.plannedPayloads);
  assert.equal(f.requests.filter(r => r.body.query?.from).length, 2);
});

test('truncated, malformed, unauthorized and inconsistent links never fall back to partial results', async t => {
  const f = mockGraphReads(t);
  for (const response of [
    { rows: f.rows, rowCount: 2, truncated: true },
    { rows: f.rows, rowCount: 3, truncated: false },
    { rows: [{ ...f.rows[0], to_id: 'missing' }], rowCount: 1, truncated: false },
  ]) {
    f.sql = () => Response.json(response);
    await assert.rejects(f.run(), /Gateway link/);
  }
  f.sql = () => new Response('', { status: 403 });
  await assert.rejects(f.run(), /HTTP 403/);
  assert.ok(!f.requests.some(r => r.body.query?.from));
});

test('bounded read retries, pagination and fail-closed intake dedupe', async t => {
  const f = mockGraphReads(t);
  let requests = 0;
  f.page = q => {
    if (q.type === 'Person') {
      if (++requests === 1) throw new DOMException('timeout', 'TimeoutError');
      return Response.json(q.cursor ? { items: [] } : { items: f.objects.Person, nextCursor: 'second' });
    }
    return Response.json({ items: [] });
  };
  await f.run();
  assert.equal(requests, 3);
  assert.ok(!f.requests.some(r => r.path.endsWith('/sql/query')));
  for (const invalid of [{}, { items: [], nextCursor: 'stuck' }, { items: [null] }]) {
    f.page = q => Response.json(q.type === 'CommunicationIntake' ? invalid : { items: [] });
    await assert.rejects(f.run(), /CommunicationIntake/);
  }
  let attempts = 0;
  f.page = q => {
    if (q.type !== 'CommunicationIntake') return Response.json({ items: [] });
    attempts++;
    return new Response('', { status: 503 });
  };
  await assert.rejects(f.run(), /CommunicationIntake HTTP 503/);
  assert.equal(attempts, 2);
});

test('微信归属裁决先于检查点和噪音开关，混合会话不进入共享快照或日程识别', async t => {
  const dir = temp(t);
  const now = new Date('2026-12-15T03:00:00Z');
  const timestamp = now.getTime() / 1000;
  const overrides = { 'wx:group@chatroom': { wechatScope: 'personal' }, 'wx:both': { wechatScope: 'mixed' } };
  const conversations = Object.keys(overrides).map(rawKey => ({
    channel: 'wechat', rawKey, rawSourceRef: rawKey.slice(3), peerName: '客户', occurredAt: now.toISOString(),
    messages: [{ id: '1', direction: 'inbound', text: '请发方案和报价', occurredAt: now.toISOString() }],
  }));
  const prior = await buildIntakePlan({ conversations, classifier: 'rules', includeNoise: true });
  assert.equal(prior.planned.length, 2);
  const checkpoint = { channels: { wechat: { fingerprints: Object.fromEntries(prior.planned.map(row =>
    [row.peerFingerprint, { digest: row.digest, relationshipClass: 'existing_client' }])) } } };
  const plan = await buildIntakePlan({ conversations, checkpoint, overrides, classifier: 'rules', includeNoise: true });
  assert.deepEqual([plan.planned.length, plan.skippedCheckpoint.length, plan.skippedPreFilter.length], [0, 0, 2]);

  const cachePath = join(dir, 'cache.json'), overridesPath = join(dir, 'overrides.json');
  writeFileSync(overridesPath, JSON.stringify(overrides));
  const recognized = [];
  const report = await collectAndIngest({
    mode: 'dry-run', channels: ['wechat'], classifier: 'rules', includeNoise: true, now,
    token: '', gatewayUrl: 'http://127.0.0.1:1', knownContactsPath: null, overridesPath,
    personalRouteSince: new Date(now.getTime() - 60000).toISOString(),
    unifiedCachePath: cachePath, busLockPath: join(dir, 'lock'),
    wechatCollectorOptions: {
      recognizeImages: async ({ username }) => { recognized.push(username); return { events: [], pending: 0 }; },
      execJson: async (_, args) => args.includes('sessions')
        ? { sessions: conversations.map(({ rawSourceRef: username }) => ({ username, chat: username, timestamp })) }
        : { messages: [{ id: '1', content: '请发方案和报价', sender: '客户', timestamp }] },
      ftsFallback: { querySessionBatch: async requests => requests.map(() => ({ ok: true, messages: [] })) },
    },
  });
  assert.equal(report.plannedCount, 0);
  assert.deepEqual(recognized, ['group@chatroom']);
  const snapshot = JSON.parse(readFileSync(cachePath, 'utf8'));
  assert.deepEqual(snapshot.companyRoutedRawKeys, {});
  assert.deepEqual(snapshot.channels.wechat.map(c => c.rawKey), ['wx:group@chatroom']);
});

test('首次安装允许缺省规则，启用 .required 后微信规则丢失即停，其他渠道不受影响', t => {
  const home = temp(t);
  const moduleUrl = new URL('./collect-comm-intake.mjs', import.meta.url).href;
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { dirname } from 'node:path';
    import { DEFAULT_OVERRIDES_PATH as path, loadTriageOverrides, collectAndIngest } from ${JSON.stringify(moduleUrl)};
    assert.ok(path.startsWith(process.env.HOME + '/'));
    assert.deepEqual(await loadTriageOverrides(), {});
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path + '.required', '', { mode: 0o600 });
    await assert.rejects(loadTriageOverrides(), /unreadable_triage_overrides/);
    const run = channel => collectAndIngest({
      channels: [channel], mode: 'dry-run', token: '', fixtureData: { channels: {} },
    });
    await assert.rejects(run('wechat'), /unreadable_triage_overrides/);
    assert.equal((await run('gmail')).status, 'ok');
    writeFileSync(path, '{"wx:private":{"wechatScope":"personal"}}');
    assert.equal((await loadTriageOverrides())['wx:private'].wechatScope, 'personal');
  `], { env: { HOME: home } });
});

test('启用归属规则后拒绝昵称回退和错配历史，不将群聊重命名为销售线索', async t => {
  const dir = temp(t);
  const now = new Date('2026-12-15T03:00:00Z');
  const timestamp = now.getTime() / 1000;
  const overridesPath = join(dir, 'overrides.json'), cachePath = join(dir, 'cache.json');
  const overrides = { 'wx:group@chatroom': { wechatScope: 'personal' }, 'wx:both': { wechatScope: 'mixed' } };
  writeFileSync(overridesPath, JSON.stringify(overrides));
  const calls = [];
  const options = {
    ftsFallback: { querySessionBatch: async requests => requests.map(() => ({ ok: true, messages: [] })) },
    execJson: async (_, args) => {
      if (args.includes('sessions')) return { sessions: [
        { chat: 'group-name', timestamp },
        ...['alias', 'unreachable', 'bad-row', 'both'].map(username => ({ username, chat: 'group-name', timestamp })),
      ] };
      const name = args[args.indexOf('history') + 1];
      calls.push(name);
      if (name === 'unreachable') throw new Error('unavailable');
      return {
        username: name === 'alias' ? 'group@chatroom' : name,
        messages: [{ id: '1', sender: '客户', content: '请发方案和报价', timestamp,
          ...(name === 'bad-row' ? { username: 'group@chatroom' } : {}) }],
      };
    },
  };
  const report = await collectAndIngest({
    mode: 'dry-run', channels: ['wechat'], classifier: 'rules', includeNoise: true, now,
    token: '', gatewayUrl: 'http://127.0.0.1:1', knownContactsPath: null, overridesPath,
    unifiedCachePath: cachePath, busLockPath: join(dir, 'lock'), wechatCollectorOptions: options,
  });
  assert.equal(report.plannedCount, 0);
  assert.ok(!calls.includes('group-name'));
  assert.equal(report.channelMeta.wechat.identityHolds, 3);
  assert.deepEqual(JSON.parse(readFileSync(cachePath, 'utf8')).channels.wechat, []);
  const local = await collectWechatChannel({
    ...options, overrides, startMs: now.getTime() - 60000, nowIso: now.toISOString(),
  });
  assert.deepEqual(local.items.map(conv => conv.rawKey), ['wx:both']);
});

test('仅有最新时间戳但没有可用正文时不能报告完整覆盖', async () => {
  const ts = 1790000000;
  const result = await collectWechatChannel({
    startMs: (ts - 86400) * 1000, nowIso: new Date(ts * 1000).toISOString(),
    execJson: async (_, args) => args.includes('sessions')
      ? { sessions: [{ username: 'sample', timestamp: ts }] }
      : { messages: [], meta: { chat_latest_timestamp: ts } },
    ftsFallback: { querySessionBatch: async () => [{ ok: true, messages: [] }] },
  });
  assert.deepEqual(result.items, []);
  assert.equal(result.meta.staleChatCount, 1);
  assert.equal(result.meta.lagDiagnostics[0].chatLatestAt, null);
});

test('共享快照只保留窗口内的独立正文，补读中断仍明确报告部分覆盖', async t => {
  const dir = temp(t);
  const cachePath = join(dir, 'cache.json');
  const now = new Date('2026-12-15T03:00:00Z');
  const ts = now.getTime() / 1000;
  const messages = Array.from({ length: 12 }, (_, i) => ({ timestamp: ts - i, content: 'synthetic-' + i }));
  messages.push({ timestamp: ts - 86401, content: 'expired' });
  mockGateway(t);
  const report = await collectAndIngest({
    token: 'synthetic', channels: ['wechat'], mode: 'dry-run', classifier: 'rules', now, windowHours: 24,
    unifiedCachePath: cachePath, busLockPath: join(dir, 'lock'), overridesPath: null, knownContactsPath: null,
    wechatCollectorOptions: {
      execJson: async (_, args) => {
        if (args.includes('sessions')) return { sessions: [{ username: 'sample', timestamp: ts }] };
        assert.equal(args[args.indexOf('-n') + 1], '100');
        return { messages, meta: { unknown_shards: ['message/message_1.db'] } };
      },
      ftsFallback: { querySessionBatch: async () => { throw new Error('unavailable'); } },
    },
  });
  const snapshot = readFreshUnifiedChannelSnapshot({ cachePath });
  assert.equal((await extract(dir, report)).channelCapture.status, 'partial_coverage');
  assert.equal(snapshot.channelMeta.wechat.ftsFailureCount, 1);
  assert.equal(snapshot.channels.wechat[0].messages.length, 12);
  assert.doesNotMatch(readFileSync(cachePath, 'utf8'), /expired/);
});

const windowEnd = 1790000000;
const windowOptions = {
  nowIso: new Date(windowEnd * 1000).toISOString(),
  startMs: (windowEnd - 3600) * 1000,
};
const samplePeer = { username: 'synthetic-peer', timestamp: windowEnd };
const busyRows = n => Array.from({ length: n }, (_, index) => ({
  timestamp: windowEnd - Math.floor(index / 3), local_id: index + 1, content: 'body-' + index,
}));
const pageSize = args => Number(args[args.indexOf('-n') + 1]);

test('窗口内跨 100 条与同秒边界的历史完整保留，补页移动时按 ID 去重', async () => {
  const rows = busyRows(1680);
  const calls = [];
  const result = await collectWechatChannel({
    ...windowOptions,
    execJson: async (_, args) => {
      if (args.includes('sessions')) return { sessions: [samplePeer] };
      const n = pageSize(args);
      calls.push(n);
      const shifted = [{ timestamp: windowEnd + 1, content: 'after capture' }, ...rows];
      return { username: samplePeer.username, messages: (n === 100 ? rows : shifted).slice(0, n) };
    },
  });
  assert.deepEqual(calls, [100, 400, 1600, 2000]);
  assert.equal(result.items[0].messages.length, rows.length);
  assert.equal(new Set(result.items[0].messages.map(m => m.id)).size, rows.length);
  assert.equal(result.meta.stale, false);
});

test('补页失败、读取器忽略上限或返回其他会话时保留首批并标记缺口', async () => {
  for (const readNext of [
    () => { throw new Error('private failure'); },
    () => ({ messages: busyRows(100) }),
    () => ({ username: 'other', messages: busyRows(101) }),
  ]) {
    const result = await collectWechatChannel({
      ...windowOptions,
      execJson: async (_, args) => args.includes('sessions') ? { sessions: [samplePeer] }
        : pageSize(args) === 100 ? { messages: busyRows(100) } : readNext(),
    });
    assert.equal(result.items[0].messages.length, 100);
    assert.equal(result.meta.staleChatCount, 0);
    assert.equal(result.meta.limitedChatCount, 1);
    assert.equal(result.meta.limitDiagnostics[0].history, true);
    assert.equal(result.meta.stale, true);
    assert.doesNotMatch(JSON.stringify(result.meta), /synthetic-peer|private failure/);
  }
});

test('批量补读超过旧版 400 条仍可进窗口，禁止把预览和窗口外消息当正文', async () => {
  const rows = [...busyRows(559), { content: 'private', timestamp: windowEnd, previewOnly: true },
    { content: 'private', timestamp: windowEnd - 3601 }];
  const result = await collectWechatChannel({
    ...windowOptions,
    execJson: async (_, args) => args.includes('sessions') ? { sessions: [samplePeer] } : { messages: [] },
    ftsFallback: {
      querySessionBatch: async (_, { limit }) => [{ ok: true, used: true, messages: rows.slice(0, 4 * limit) }],
    },
  });
  assert.equal(result.items[0].messages.length, 559);
  assert.equal(result.meta.limitedChatCount, undefined);
  assert.equal(result.meta.ignoredPreviews, 1);
  assert.equal(result.meta.stale, true);
});

test('会话列表达到 200 条且未到窗口起点时继续读，无法扩展时保留不完整状态', async () => {
  const page = Array.from({ length: 200 }, (_, j) =>
    ({ username: 'gh_' + j, timestamp: windowEnd, chat_type: 'official_account' }));
  for (const saturated of [true, false]) {
    const result = await collectWechatChannel({
      ...windowOptions,
      execJson: async (_, args) => args.includes('sessions')
        ? { sessions: pageSize(args) === 200 || saturated ? page : [...page, samplePeer] }
        : { messages: busyRows(1) },
    });
    assert.equal(result.items.length, saturated ? 0 : 1);
    assert.equal(result.meta.stale, saturated);
    assert.equal(Boolean(result.meta.sessionsLimited), saturated);
  }
});

test('独立记录媒体、系统、最新文本缺口及底层读取异常，窗口外更新不造成假滞后', async () => {
  const sessions = ['系统', '图片', '文本', '文本'].map((last_msg_type, j) =>
    ({ username: 'synthetic-' + j, timestamp: windowEnd + Number(j === 3), last_msg_type }));
  const result = await collectWechatChannel({
    ...windowOptions,
    execJson: async (_, args) => args.includes('sessions') ? { sessions, meta: { source_errors: 1 } }
      : { messages: [{ timestamp: windowEnd - 2, content: 'text' }] },
  });
  assert.deepEqual(result.meta.lagDiagnostics.map(d => d.tailKind), ['system', 'media', 'text']);
  assert.equal(result.meta.newerSessionCount, 1);
  assert.equal(result.meta.sourceErrors, 1);
  assert.equal(result.meta.stale, true);
});

test('定时读取无法确认唯一缓存归属时不读补充正文，不能以昵称重试', async t => {
  const calls = [];
  let queried = false;
  const result = await collectWechatChannel({
    ...windowOptions,
    env: { MDN_WX_BIN: '/runtime/wx-collector-daemon-only', MDN_WECHAT_FTS_CACHE_ONLY: '1', MDN_WECHAT_DAEMON_SEARCH: '1' },
    ftsOptions: { cacheDir: temp(t) },
    execJson: async (_, args) => {
      if (args.includes('sessions')) return { sessions: [{ ...samplePeer, chat: 'alias' }] };
      calls.push(args[2]);
      throw new Error('unavailable');
    },
    ftsFallback: { querySessionBatch: async () => { queried = true; return [{ ok: true, messages: busyRows(1) }]; } },
  });
  assert.deepEqual(calls, [samplePeer.username]);
  assert.equal(queried, false);
  assert.equal(result.meta.ftsFailureCount, 1);
  assert.deepEqual(result.items, []);
});

test('默认采集保留 296 和 554 条个人消息，另 94 条混合消息只计数，不能进入共享或 Company', async t => {
  const dir = temp(t);
  const overridesPath = join(dir, 'overrides.json');
  const cachePath = join(dir, 'cache.json');
  const counts = { one: 296, two: 554, isolated_peer: 94 };
  const sessions = Object.keys(counts).map(username => ({
    username, chat: username === 'isolated_peer' ? 'isolated_nickname' : username,
    timestamp: windowEnd, chat_type: 'private',
  }));
  writeFileSync(overridesPath, JSON.stringify({
    'wx:one': { wechatScope: 'personal' }, 'wx:two': { wechatScope: 'personal' },
    'wx:isolated_peer': { wechatScope: 'mixed' },
  }));
  mockGateway(t);
  const options = {
    mode: 'dry-run', token: 'synthetic', classifier: 'rules', channels: ['wechat'],
    windowHours: 72, now: new Date(windowEnd * 1000), busLockPath: join(dir, 'lock'),
    unifiedCachePath: cachePath, overridesPath, knownContactsPath: null,
    wechatCollectorOptions: {
      execJson: async (_, args) => args.includes('sessions')
        ? { sessions, meta: { unknown_shards: ['message/message_1.db'] } }
        : { messages: [] },
      ftsFallback: { querySessionBatch: async (requests, { limit }) => requests.map(({ sessionUsername }) => {
        const isolated = sessionUsername === 'isolated_peer';
        const rows = busyRows(counts[sessionUsername]).map(row => ({
          ...row, content: (isolated ? 'isolated_content_' : '') + row.content,
          timestamp: row.timestamp - (isolated ? 600 : 0),
        }));
        return { ok: true, used: true, messages: rows.slice(0, limit * 4) };
      }) },
    },
  };
  const report = await collectAndIngest(options);
  const snapshot = readFreshUnifiedChannelSnapshot({ cachePath });
  assert.deepEqual(snapshot.channels.wechat.map(c => c.messages.length), [296, 554]);
  assert.equal(report.plannedCount, 0);
  assert.deepEqual(snapshot.companyRoutedRawKeys, {});
  const expected = { raw: 944, previews: 0, mixedHeld: 94, personalOnly: 850, other: 0, beyond100: 650, published: 850 };
  assert.deepEqual(report.channelMeta.wechat.messageCounts, expected);
  assert.deepEqual(snapshot.channelMeta.wechat.messageCounts, expected);
  assert.equal(snapshot.channelMeta.wechat.staleChatCount, 1);
  const output = JSON.stringify([snapshot, report]);
  assert.doesNotMatch(output, /isolated_peer|isolated_nickname|isolated_content/);
  assert.ok(!output.includes(makePeerFingerprint('wechat', 'wx:isolated_peer')));

  // A successful read followed by a failed atomic snapshot must report zero published rows.
  const failed = await collectAndIngest({ ...options, unifiedCachePath: join(cachePath, 'not-a-dir') });
  assert.equal(failed.unifiedBusSnapshot, null);
  assert.deepEqual(failed.channelMeta.wechat.messageCounts, { ...expected, published: 0, beyond100: 0 });
});

test('计数区分摘要占位和普通消息，混合会话读取失败时告警不泄露身份', async t => {
  const dir = temp(t);
  const overridesPath = join(dir, 'overrides.json');
  writeFileSync(overridesPath, JSON.stringify({ 'wx:isolated_peer': { wechatScope: 'mixed' } }));
  mockGateway(t);
  const report = await collectAndIngest({
    mode: 'dry-run', token: 'synthetic', classifier: 'rules', channels: ['wechat'],
    now: new Date(windowEnd * 1000), busLockPath: join(dir, 'lock'),
    unifiedCachePath: join(dir, 'cache.json'), overridesPath, knownContactsPath: null,
    wechatCollectorOptions: {
      execJson: async (_, args) => {
        if (args.includes('sessions')) return { sessions: [
          { username: 'isolated_peer', chat: 'isolated_nickname', timestamp: windowEnd, summary: 'isolated_preview' },
          samplePeer,
        ] };
        if (args[2] === 'isolated_peer') throw new Error('unavailable');
        return { messages: busyRows(1) };
      },
      ftsFallback: { querySessionBatch: async requests => requests.map(() => ({ ok: true, messages: [] })) },
    },
  });
  assert.deepEqual(report.channelMeta.wechat.messageCounts,
    { raw: 2, previews: 1, mixedHeld: 0, personalOnly: 0, other: 1, beyond100: 0, published: 1 });
  assert.doesNotMatch(JSON.stringify(report) + readFileSync(join(dir, 'cache.json'), 'utf8'), /isolated_/);
});
