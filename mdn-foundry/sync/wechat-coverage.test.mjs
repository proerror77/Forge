import test from 'node:test';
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
        : { messages: [], meta: { chat_latest_timestamp: args[2] === 'wxid_sample_25' ? ts : ts - 700 } },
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
