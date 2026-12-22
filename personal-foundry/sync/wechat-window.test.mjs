import test from 'node:test';
import assert from 'node:assert/strict';
import {
  collectWeChatChannel, buildPipelineIngestionRows, buildPersonalWechatSyncReceipt, callLlmExtractor,
} from './sync-personal-life.mjs';
import { confirmedWindow, readScopedSessions } from './wechat-window.mjs';

const nowMs = Date.parse('2026-12-20T13:30:00+08:00');
const iso = offset => new Date(nowMs + offset * 1000).toISOString();
const msg = (i, extra = {}) => ({
  occurredAt: iso(i), text: 'body-' + i, id: String(i), direction: 'outbound', sender: 'Display Name', ...extra,
});
const conversation = (id, messages) => ({
  rawKey: 'wx:' + id, rawSourceRef: id, peerName: id, isGroup: false, messages,
});
const snapshot = () => ({
  channelStatus: { wechat: 'ok' }, channelMeta: { wechat: { daemonSearch: { ownerFingerprint: 'me' } } },
  companyRoutedRawKeys: { 'wx:client': { relationshipClass: 'existing_client' } },
  channels: { wechat: [conversation('client', [msg(-200)]), conversation('friend', [msg(-1)])] },
});
const read = (messages, ownerFingerprint = 'me') => async ({ peers, startMs }) => {
  assert.deepEqual(peers, ['friend']);
  assert.equal(startMs, nowMs - 7 * 86400_000);
  return { allowed: new Set(peers), items: [conversation('friend', messages)],
    meta: { daemonSearch: { ownerFingerprint } } };
};
const scan = (messages, opts = {}) => collectWeChatChannel(7, 30, 18, {
  nowMs, readSnapshot: snapshot, withLock: (_, fn) => fn(), sharedOnly: true, readWindow: read(messages), ...opts,
});
const rows = wechat => buildPipelineIngestionRows({ wechat, feishu: {}, gmail: {}, aiSessions: {}, observedAt: iso(0) });

test('read only routed sessions, preserve owner direction, seven-day window and split at message boundaries', async () => {
  const messages = Array.from({ length: 41 }, (_, i) => msg(i - 41));
  const data = await scan([...messages, msg(-6 * 86400), msg(-8 * 86400), msg(-3, { previewOnly: true }),
    msg(-4, { fromSessionSummary: true }), msg(2), msg(-1, { id: 'other' })]);
  assert.equal(data.threads.length, 4);
  assert.equal(data.window.received, 43);
  assert.equal(data.window.invalid, 2);
  assert.equal(data.window.recovered, 42);
  assert.equal(data.status, 'partial');
  assert(data.threads[0].transcript.endsWith('我: body--1'));
  assert(data.threads.every(t => t.transcript.length <= 1800 && t.transcript.split('\n').length <= 18));
  const pipeline = rows(data);
  assert.equal(pipeline.contactIdentities.length, 2);
  assert.equal(pipeline.interactions.length, 2);
  assert.equal(pipeline.evidences.length, 4);
  assert.match(pipeline.interactions[0].summary, /body--1$/);
  assert(!JSON.stringify(buildPersonalWechatSyncReceipt(data)).includes('friend'));
});

test('long complete lines survive the old 220-character cut, oversized lines surface in diagnostics', async () => {
  const data = await scan([msg(-12, { text: '文'.repeat(1200) + '标记' }), msg(-13, { text: '长'.repeat(1900) })]);
  assert(data.threads[0].transcript.includes('标记'));
  assert.equal(data.window.oversized, 1);
  assert.equal(data.status, 'partial');
  assert(rows(data).evidences[0].excerpt.includes('标记'));
});

test('an ambiguous account, mixed override or missing route cannot become an extra participant', async () => {
  const mismatch = await scan([], { readWindow: read([msg(-60)], 'not-me') });
  assert.equal(mismatch.window.ownerMismatch, true);
  assert.deepEqual(mismatch.threads, []);
  const mixed = await scan([], { readWindow: async ctx => ({ ...await read([])(ctx), allowed: new Set() }) });
  assert.deepEqual(mixed.threads, []);
  const missing = await scan([], { readSnapshot: () => null, readWindow: () => assert.fail('unsafe read') });
  assert.equal(missing.status, 'unavailable');
  assert.deepEqual(missing.threads, []);
});

test('only complete, persisted and successfully extracted chunks checkpoint. No full replay on first sync', async () => {
  const messages = [msg(-2 * 86400), ...Array.from({ length: 22 }, (_, i) => msg(i - 22))];
  const data = await scan(messages, { incremental: true });
  assert.equal(data.threads.length, 2);
  const pipeline = rows(data);
  const valid = new Set(pipeline.evidences.map(e => e.id));
  const linked = new Set(pipeline.interactions.map(i => i.id));
  const checkpoint = confirmedWindow(data, new Set([data.threads[1]._evidenceId]), valid, linked);
  assert.deepEqual(confirmedWindow(data, new Set(), valid, linked).seen, {});
  assert.deepEqual(confirmedWindow(data, valid, new Set(), linked).seen, {});
  assert.deepEqual(confirmedWindow(data, valid, valid, new Set()).seen, {});
  const retry = await scan(messages, { incremental: true, prior: { channels: { wechat: { checkpoint } } } });
  assert.equal(retry.threads.length, 1);
  assert.equal(retry.threads[0].transcript, data.threads[0].transcript);
  const replay = await scan(messages, { incremental: true, prior: { channels: { wechat: {
    checkpoint: confirmedWindow(data, valid, valid, linked),
  } } } });
  assert.deepEqual(replay.threads, []);
});

test('message budget reports deferred work, earlier segments remain retryable', async () => {
  const messages = Array.from({ length: 52 }, (_, i) => msg(i - 60, { text: 'X'.repeat(1120) }));
  const data = await scan(messages, { incremental: true });
  assert.equal(data.threads.length, 48);
  assert.equal(data.window.deferred, 4);
  assert.equal(data.status, 'partial');
});

test('meter returns provider model, ID and usage only', async t => {
  const usage = { prompt_tokens: 42, completion_tokens: 4 };
  const old = globalThis.fetch;
  t.after(() => { globalThis.fetch = old; });
  globalThis.fetch = async () => ({ ok: true, json: async () => ({
    id: 'provider-id', model: 'deployed-model', usage, choices: [{ message: { content: '{"tasks":[]}' } }],
  }) });
  const calls = [];
  const result = await callLlmExtractor({}, { baseUrl: 'https://example.invalid' }, data => calls.push(data));
  assert.deepEqual(result, { tasks: [] });
  assert.deepEqual(calls, [{ id: 'provider-id', model: 'deployed-model', usage }]);
});

test('expand just saturated chats once and keep profile verification on both reads', async () => {
  const source = Array.from({length: 500}, (_, i) => msg(i - 500));
  const calls = [];
  const run = owner => scan([], { readWindow: async ctx => {
    calls.push(ctx.limit);
    const result = await read(source.slice(-ctx.limit), ctx.limit === 400 ? 'me' : owner)(ctx);
    result.meta.limitedChatCount = Number(ctx.limit === 400);
    return result;
  } });
  const result = await run('me');
  assert.deepEqual(calls, [400, 1600]);
  assert.equal(result.window.received, 500);
  assert.equal(result.window.limited, 0);
  assert.equal(result.window.expanded, 1);
  assert.deepEqual((await run('someone-else')).threads, []);
});

test('deferred task chunks cannot roll the daily interaction backwards', async () => {
  const messages = Array.from({ length: 21 }, (_, i) => msg(i - 21));
  const data = await scan(messages, { incremental: true });
  const pipeline = rows(data);
  const checkpoint = confirmedWindow(data, new Set([data.threads[0]._evidenceId]),
    new Set(pipeline.evidences.map(e => e.id)), new Set(pipeline.interactions.map(i => i.id)));
  const retry = await scan(messages, { incremental: true, prior: { channels: { wechat: { checkpoint } } } });
  assert.equal(retry.threads.length, 1);
  assert.match(rows(retry).interactions[0].summary, /body--1$/);
  assert.doesNotMatch(rows(retry).evidences[0].excerpt, /body--1$/);
});

test('unavailable first runs retain the original migration floor until the owner is verified', async () => {
  let prior = { syncedAt: iso(-120) };
  const noOwner = snapshot();
  delete noOwner.channelMeta.wechat.daemonSearch.ownerFingerprint;
  for (const opts of [
    { readSnapshot: () => null },
    { readSnapshot: () => noOwner },
    { readWindow: read([], 'unknown-account') },
    { readWindow: async () => { throw new Error('unreadable_triage_overrides'); } },
  ]) {
    const result = await scan([], { ...opts, incremental: true, prior });
    assert.deepEqual(result.threads, []);
    assert.notEqual(result.status, 'ok');
    const checkpoint = confirmedWindow(result, new Set(), new Set(), new Set());
    assert.deepEqual(checkpoint, { owner: null, floor: nowMs - 120000, seen: {} });
    prior = { syncedAt: iso(-3), channels: { wechat: { checkpoint } } };
  }
  const result = await scan([msg(-75), msg(-180)], { incremental: true, prior });
  assert.equal(result.checkpoint.owner, 'me');
  assert.match(result.threads[0].transcript, /body--75/);
  assert.doesNotMatch(result.threads[0].transcript, /body--180/);
});

test('a failed retry holds mixed sessions and preserves a verified checkpoint', async () => {
  const checkpoint = { owner: 'me', floor: nowMs - 120000, seen: { ['a'.repeat(64)]: nowMs - 65000 } };
  const result = await scan([], {
    incremental: true, prior: { syncedAt: iso(-3), channels: { wechat: { checkpoint } } },
    readWindow: async ctx => {
      if (ctx.limit !== 400) throw new Error('unreadable_triage_overrides');
      return read(Array.from({ length: 400 }, (_, i) => msg(i - 400)))(ctx);
    },
  });
  assert.equal(result.window.unavailable, true);
  assert.deepEqual(result.threads, []);
  assert.deepEqual(confirmedWindow(result, new Set(), new Set(), new Set()), checkpoint);
});

test('same-second distinct IDs survive overlapping reads and rename does not replay confirmed messages', async () => {
  const duplicate = (id, sender) => msg(-10, { id, sender, text: '相同正文'.repeat(250), direction: 'inbound' });
  const run = (sender, prior) => scan([duplicate('first', sender), duplicate('last', sender), duplicate('last', sender)], {
    incremental: true, prior, readSnapshot: () => {
      const state = snapshot();
      state.channels.wechat[1].messages = [duplicate('snapshot-other-id', sender)];
      return state;
    },
  });
  const first = await run('旧昵称');
  assert.equal(first.window.received, 2);
  assert.equal(first.window.recovered, 1);
  assert.equal(first.threads.length, 2);
  assert.notDeepEqual(first.threads[0].messageKeys, first.threads[1].messageKeys);
  const pipeline = rows(first);
  const evidence = new Set(pipeline.evidences.map(e => e.id));
  assert.equal(evidence.size, 2);
  const checkpoint = confirmedWindow(first, new Set([first.threads[0]._evidenceId]), evidence,
    new Set(pipeline.interactions.map(i => i.id)));
  const retry = await run('新昵称', { channels: { wechat: { checkpoint } } });
  assert.equal(retry.threads.length, 1);
  assert.match(retry.threads[0].transcript, /新昵称/);
  assert.deepEqual(retry.threads[0].messageKeys, first.threads[1].messageKeys);
  assert.equal(rows(retry).evidences[0].id, first.threads[1]._evidenceId);
});

test('rotate past 24 chats despite reordering, preserve the queue on read failure, retry unconfirmed messages', async () => {
  const chats = Array.from({ length: 27 }, (_, i) => conversation('friend' + i, [msg(-30)]));
  let prior = { syncedAt: iso(-60) };
  const run = async (chats, fail = false) => {
    const result = await collectWeChatChannel(7, 24, 18, {
      nowMs, withLock: (_, fn) => fn(), sharedOnly: true, incremental: true, prior,
      readSnapshot: () => ({ ...snapshot(), channels: { wechat: chats } }),
      readWindow: async ({ peers }) => {
        if (fail) throw new Error('unavailable');
        assert.equal(peers.length, 24);
        return { allowed: new Set(peers), items: chats.filter(c => peers.includes(c.rawSourceRef)),
          meta: { daemonSearch: { ownerFingerprint: 'me' } } };
      },
    });
    const checkpoint = confirmedWindow(result, new Set(), new Set(), new Set());
    prior = { syncedAt: iso(-1), channels: { wechat: { checkpoint } } };
    return result;
  };
  const first = await run(chats);
  assert.equal(first.window.skippedChats, 3);
  assert.equal(first.threads.length, 24);
  assert(!JSON.stringify(first.checkpoint).includes('friend'));
  const failure = await run(chats, true);
  assert.deepEqual(failure.checkpoint, first.checkpoint);
  const retry = await run([...chats.slice(0, 24).reverse(), ...chats.slice(24)]);
  assert.deepEqual(retry.threads.slice(0, 3).map(t => t.sessionKey), ['friend24', 'friend25', 'friend26']);
  assert.equal(retry.threads.length, 24);
  const next = await run(chats);
  assert(next.threads.some(t => t.sessionKey === 'friend0'));
});

test('history comparison is private and never replays pre-floor rows into daily summaries, evidence or checkpoints', async () => {
  const older = [-90, -80, -70, -60].map(i => msg(i));
  const prior = { syncedAt: iso(-30) };
  const historyReadback = {
    owner: 'me', complete: true,
    evidences: [
      { status: 'active', sourceRef: { sourceSystem: 'wechat', externalId: 'friend' },
        excerpt: '[' + iso(-90) + '] 我: body--90' },
      { status: 'active', sourceRef: { sourceSystem: 'wechat', externalId: 'other' },
        excerpt: '[' + iso(-60) + '] 我: body--60' },
      { status: 'retracted', sourceRef: { sourceSystem: 'wechat', externalId: 'friend' },
        excerpt: '[' + iso(-60) + '] 我: body--60' },
    ],
    interactions: [
      { properties: { channel: 'wechat', sessionKey: 'friend',
        summary: '[' + iso(-90) + '] 我: body--90 [' + iso(-80) + '] 我: body--80' } },
      { channel: 'wechat', sessionKey: 'friend', dedupeKey: 'wx-backfill-1',
        occurredWindow: { startAt: iso(-70) }, summary: 'body--70' },
      { channel: 'wechat', sessionKey: 'friend', summary: '[' + iso(-61) + '] 我: body--60' },
    ],
  };
  const data = await scan(older, { incremental: true, prior, historyReadback });
  assert.deepEqual(data.window.beforeFloor, { total: 4, covered: 3, pendingReview: 1, uncertain: 0, readback: 'complete' });
  assert.deepEqual(data.beforeFloorReceipts.map(r => r.matches),
    [['evidence', 'interaction'], ['interaction'], ['backfill'], []]);
  assert(!/friend|body--|2026|wx-backfill/.test(JSON.stringify(data.beforeFloorReceipts)));
  assert(!JSON.stringify(buildPersonalWechatSyncReceipt(data)).includes('fingerprint'));
  assert(!JSON.stringify(buildPersonalWechatSyncReceipt(data)).includes('body--60'));
  assert.equal(data.beforeFloorPreview.length, 1);
  assert.match(data.beforeFloorPreview[0].transcript, /body--60$/);
  assert.doesNotMatch(data.beforeFloorPreview[0].transcript, /body--[789]0/);
  assert.deepEqual(data.checkpoint.seen, {});
  assert.equal(data.window.received, 5);
  const pipeline = rows(data);
  assert.equal(pipeline.evidences.length, 1);
  assert.equal(pipeline.interactions.length, 1);
  assert.doesNotMatch(JSON.stringify(pipeline), /body--[6789]0/);
  assert.equal(data.threads[0].messageKeys.length, 1);
  const noQuery = await scan(older, { incremental: true, prior });
  assert.equal(noQuery.window.beforeFloor.uncertain, 4);
  assert.equal(noQuery.beforeFloorReceipts, undefined);
  assert.equal(noQuery.beforeFloorPreview, undefined);
  assert.deepEqual(noQuery.threads, (await scan([], { incremental: true, prior })).threads);
});

test('partial, missing or wrong-account history, duplicates and redactions are never marked covered', async () => {
  const prior = { syncedAt: iso(-30) };
  const readback = { owner: 'me', complete: true, evidences: [], interactions: [] };
  const older = [msg(-31), msg(-31, { id: 'second' }), msg(-35, { text: '13800000000' }), msg(-40)];
  const run = historyReadback => scan(older, { incremental: true, prior, historyReadback });
  const seen = await run(readback);
  assert.equal(new Set(seen.beforeFloorReceipts.map(r => r.fingerprint)).size, 4);
  assert.deepEqual(seen.window.beforeFloor, { total: 4, covered: 0, pendingReview: 1, uncertain: 3, readback: 'complete' });
  for (const input of [null, { ...readback, owner: 'other' }, { ...readback, complete: false },
    { ...readback, evidences: null }]) {
    const data = await run(input);
    assert.equal(data.window.beforeFloor.readback, 'unavailable');
    assert.equal(data.window.beforeFloor.uncertain, 4);
    assert.deepEqual(data.beforeFloorPreview, []);
    assert(data.beforeFloorReceipts.every(r => r.state === 'uncertain'));
  }
});

test('650 earlier personal messages are reviewable, 94 mixed messages are held and no earlier task inputs escape', async () => {
  const n = 650;
  const makeRows = count => Array.from({ length: count }, (_, i) => msg(i - count - 100));
  const raw = [conversation('friend1', makeRows(196)), conversation('friend2', makeRows(454)),
    conversation('mixed', makeRows(94)), conversation('client', makeRows(25))];
  const data = await scan([], {
    incremental: true, prior: { syncedAt: iso(-30) },
    readSnapshot: () => ({ ...snapshot(), channels: { wechat: raw } }),
    readWindow: async ({ peers, limit }) => {
      assert(!peers.includes('client'));
      return { allowed: new Set(['friend1', 'friend2']),
        items: raw.map(c => ({ ...c, messages: c.messages.slice(-limit) })),
        meta: { daemonSearch: { ownerFingerprint: 'me' } } };
    },
    historyReadback: { owner: 'me', complete: true, interactions: [], evidences: [] },
  });
  assert.deepEqual(data.window.beforeFloor, { total: n, covered: 0, pendingReview: n, uncertain: 0, readback: 'complete' });
  assert.equal(data.beforeFloorReceipts.length, n);
  const preview = data.beforeFloorPreview;
  assert.equal(new Set(preview.flatMap(t => t.messageKeys.map(([key]) => key))).size, n);
  assert(preview.every(t => t.messageKeys.length <= 18 && t.transcript.length <= 1800));
  assert(preview.every(t => t.previewOnly === true));
  assert.throws(() => rows({ threads: preview }), /Cannot ingest a WeChat history preview/);
  assert(preview.every(t => !t._interactionId && !t._evidenceId));
  assert.equal(data.window.held, 1);
  assert.deepEqual(data.threads, []);
  assert.deepEqual(rows(data).interactions, []);
  assert.deepEqual(rows(data).evidences, []);
  assert.deepEqual(confirmedWindow(data, new Set(), new Set(), new Set()).seen, {});
});

test('scope offline previews by individual receipts before grouping, preserving all receipts and live summaries', async () => {
  const run = previewFingerprints => scan([-90, -80, -70, -60].map(i => msg(i)), {
    incremental: true, prior: { syncedAt: iso(-30) },
    historyReadback: { owner: 'me', complete: true, interactions: [], previewFingerprints,
      evidences: [{ status: 'active', sourceRef: { sourceSystem: 'wechat', externalId: 'friend' },
        excerpt: '[' + iso(-90) + '] 我: body--90' }] },
  });
  const full = await run();
  assert.equal(full.beforeFloorPreview.length, 1);
  const keys = full.beforeFloorReceipts.map(r => r.fingerprint);
  const scoped = await run(new Set([keys[0], keys[1], keys[3]]));
  assert.deepEqual(scoped.beforeFloorReceipts, full.beforeFloorReceipts);
  assert.deepEqual(scoped.window.beforeFloor, full.window.beforeFloor);
  assert.equal(scoped.beforeFloorPreview.length, 1);
  assert.equal(scoped.beforeFloorPreview[0].messageKeys.length, 2);
  assert.match(scoped.beforeFloorPreview[0].transcript, /body--80\n.*body--60$/);
  assert.doesNotMatch(scoped.beforeFloorPreview[0].transcript, /body--[79]0/);
  const pipeline = rows(scoped);
  assert.deepEqual(pipeline, rows(full));
  assert.doesNotMatch(JSON.stringify(pipeline), /body--[6789]0/);
  for (const empty of [new Set(), new Set([keys[0]]), new Set(['f'.repeat(64)])]) {
    const result = await run(empty);
    assert.deepEqual(result.beforeFloorPreview, []);
    assert.deepEqual(result.beforeFloorReceipts, full.beforeFloorReceipts);
    assert.deepEqual(result.window.beforeFloor, full.window.beforeFloor);
  }
  for (const invalid of [null, [], 'all', new Set(['bad']), new Set([keys[1], 12])]) {
    await assert.rejects(run(invalid), /Invalid WeChat preview fingerprint/);
  }
});


test('serialized history previews cannot enter ingestion either directly or as dailyLatest', async () => {
  const data = await scan([msg(-60)], {
    incremental: true, prior: { syncedAt: iso(-30) },
    historyReadback: { owner: 'me', complete: true, interactions: [], evidences: [] },
  });
  const [preview] = JSON.parse(JSON.stringify(data.beforeFloorPreview));
  const [current] = data.threads;
  assert.equal(preview.previewOnly, true);
  for (const threads of [[current, preview], [{ ...current, dailyLatest: preview }]]) {
    assert.throws(() => rows({ threads }), /Cannot ingest a WeChat history preview/);
    assert(threads.every(t => !t._interactionId && !t._evidenceId && !t._contactIdentityId));
  }
  const normal = rows(data);
  assert.equal(normal.interactions.length, 1);
  assert.doesNotMatch(normal.interactions[0].summary, /body--60/);
});

test('readScopedSessions expands unfiltered session pages past 200 before restricting to routed peers', async () => {
  const startMs = nowMs - 7 * 86400_000;
  const recentTs = Math.floor((nowMs - 3600_000) / 1000);
  const allSessions = Array.from({ length: 240 }, (_, i) => ({
    username: i === 205 ? 'routed-late-peer' : `other-peer-${i}`,
    timestamp: recentTs - i,
  }));
  const requestedLimits = [];
  const res = await readScopedSessions({
    cmd: 'wx-adapter',
    args: ['--with-meta', 'sessions', '-n', '200', '--json'],
    allowed: new Set(['routed-late-peer']),
    startMs,
    deadline: Date.now() + 30_000,
    runCommand: async (_cmd, args) => {
      const limit = Number(args[args.indexOf('-n') + 1]);
      requestedLimits.push(limit);
      return {
        stdout: JSON.stringify({ meta: { status: 'ok' }, sessions: allSessions.slice(0, limit) }),
        stderr: '',
      };
    },
  });
  assert.deepEqual(requestedLimits, [200, 400]);
  assert.deepEqual(res.parsed.sessions.map(s => s.username), ['routed-late-peer']);
  assert.equal(res.parsed.meta?.status, 'ok');

  // Truncation at maxSessions with missing routed peer marks meta partial (fail-closed)
  const capped = await readScopedSessions({
    cmd: 'wx-adapter',
    args: ['--with-meta', 'sessions', '-n', '200', '--json'],
    allowed: new Set(['missing-deep-peer']),
    startMs,
    deadline: Date.now() + 30_000,
    maxSessions: 200,
    runCommand: async (_cmd, args) => {
      const limit = Number(args[args.indexOf('-n') + 1]);
      return {
        stdout: JSON.stringify({ meta: { status: 'ok' }, sessions: allSessions.slice(0, limit) }),
        stderr: '',
      };
    },
  });
  assert.deepEqual(capped.parsed.sessions, []);
  assert.equal(capped.parsed.meta?.status, 'partial');
  assert.ok(capped.parsed.meta?.source_errors >= 1);
});
