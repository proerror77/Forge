import test from 'node:test';
import assert from 'node:assert/strict';
import {
  collectWeChatChannel, buildPipelineIngestionRows, buildPersonalWechatSyncReceipt, callLlmExtractor,
} from './sync-personal-life.mjs';
import { confirmedWindow } from './wechat-window.mjs';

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
