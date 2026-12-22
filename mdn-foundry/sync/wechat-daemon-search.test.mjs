import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { collectWechatChannel, computeStableLatestRef, makeSafeSourceId } from './collect-comm-intake.mjs';
import { withoutWechatPreviews, writeUnifiedChannelSnapshot } from './unified-channel-bus.mjs';

const ts = Date.parse('2026-12-15T17:00:00Z') / 1000;
const shard = 'message/message_1.db';
const row = { username: 'peer', sender: 'Peer', chat: 'Peer', timestamp: ts, source: 'message_fts', type_code: 1, content: 'latest' };
const meta = { source: 'message_fts', status: 'possibly_stale_unknown_shards', unknown_shards: [shard] };
function fixture(t) {
  const cacheDir = mkdtempSync(join(tmpdir(), 'wechat-daemon-'));
  t.after(() => rmSync(cacheDir, { recursive: true, force: true }));
  const storage = join(cacheDir, 'owner_1234', 'db_storage');
  mkdirSync(join(storage, 'contact'), { recursive: true });
  mkdirSync(join(storage, 'message'));
  writeFileSync(join(storage, 'message', 'message_fts.db'), '');
  const db = new DatabaseSync(join(storage, 'contact', 'contact.db'));
  db.exec(`CREATE TABLE contact(username, remark, nick_name);
    INSERT INTO contact VALUES('owner', 'Shared', 'Self'),('peer','Peer','Shared');`);
  db.close();
  const env = { MDN_WECHAT_DAEMON_SEARCH: '1', MDN_WECHAT_FTS_CACHE_ONLY: '1', MDN_WX_BIN: '/runtime/wx-collector-daemon-only' };
  const calls = [];
  async function run({ history = [], cache = [], search = { meta, results: [row] }, user = 'peer', lastType, ...options } = {}) {
    return collectWechatChannel({
      startMs: (ts - 3600) * 1000, nowIso: new Date(ts * 1000).toISOString(), env,
      ftsOptions: { cacheDir, driver: 'node:sqlite' },
      ftsFallback: { querySessionBatch: async () => [{ ok: true, used: true, messages: cache }] },
      execJson: async (_cmd, args) => {
        if (args.includes('sessions')) return { sessions: [{ username: user, timestamp: ts, chat: 'Peer', summary: 'preview', last_msg_type: lastType }] };
        if (args.includes('history')) return { messages: history };
        calls.push(args);
        if (typeof search === 'function') return search();
        if (search instanceof Error) throw search;
        return search;
      },
      ...options,
    });
  }
  return { calls, run, env, cacheDir };
}

test('daemon text fills a lagging cache without duplicating or changing existing ids', async t => {
  const { calls, run } = fixture(t);
  const older = { ...row, timestamp: ts - 700, content: 'native' };
  const cached = { ...row, timestamp: ts - 600, content: 'offline' };
  const reply = { ...row, timestamp: ts - 5, sender: 'Self', content: 'reply' };
  const options = {
    history: [{ ...older, server_id: 41 }], cache: [{ ...cached, id: 'fts:cached' }],
    search: { meta, results: [row, reply, older, cached, row] },
  };
  const result = await run(options);
  assert.deepEqual(calls, [['--with-meta', 'search', '', '--in', 'peer', '--since', '2026-12-16', '-n', '100', '--json']]);
  const { messages } = result.items[0];
  assert.deepEqual(messages.map(m => m.text), ['native', 'offline', 'reply', 'latest']);
  assert.deepEqual(messages.slice(0, 2).map(m => m.id), ['wx-srv:41', 'fts:cached']);
  assert.deepEqual(messages.slice(2).map(m => [m.senderId, m.direction]), [['owner', 'outbound'], ['peer', 'inbound']]);
  assert.deepEqual((await run(options)).items, result.items);
  assert.deepEqual(result.meta.unknownShards, [shard]);
  assert.equal(result.meta.stale, true);
  assert.equal(result.meta.staleChatCount, 0);
  assert.equal(result.meta.ftsRecoveredMessages, 3);
  assert.equal(result.meta.ftsRecoveredThreads, 1);
  assert.equal(result.meta.daemonSearch.recoveredMessages, 2);
});

test('rejects other chats, invalid sources, previews, media, out-of-window and ambiguous senders', async t => {
  const { run } = fixture(t);
  const bad = [{ username: 'other' }, { source: null }, { fromSessionSummary: true }, { type_code: 3 },
    { timestamp: ts - 3601 }, { timestamp: ts + 1 }, { sender: 'Shared' }, { sender: 'Unknown' }];
  const result = await run({ search: { meta, results: bad.map(change => ({ ...row, ...change })) } });
  assert.equal(result.meta.daemonSearch.ambiguousSenders, 2);
  assert.equal(result.meta.daemonSearch.recoveredMessages, 0);
  assert.equal(result.meta.staleChatCount, 1);
  assert.equal(result.meta.lagDiagnostics[0].previewOnly, true);
  assert.equal(withoutWechatPreviews(result.items[0]), null);
  for (const search of [new Error('unavailable'), { results: [row] }, { meta, results: [row], error: 'invalid' }]) {
    const failed = await run({ search });
    assert.equal(failed.meta.daemonSearch.failed, 1);
    assert.equal(failed.meta.stale, true);
    assert.equal(failed.meta.ftsRecoveredMessages, 0);
  }
});

test('healthy history, other adapters, missing guards and multiple account caches never search', async t => {
  const { calls, run, env, cacheDir } = fixture(t);
  await run({ history: [row] });
  await run({ cache: [row] });
  await run({ wxBin: 'wx' });
  await run({ env: { ...env, MDN_WECHAT_DAEMON_SEARCH: '0' } });
  await run({ env: { ...env, MDN_WECHAT_FTS_CACHE_ONLY: '0' } });
  const other = join(cacheDir, 'other', 'db_storage', 'message');
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, 'message_fts.db'), '');
  const failed = await run();
  assert.equal(failed.meta.daemonSearch.failed, 1);
  assert.deepEqual(calls, []);
});

test('group text retains distinct senders without assigning guessed member ids or promoting ambiguous names', async t => {
  const { run } = fixture(t);
  const user = 'room@chatroom';
  const results = ['A', 'B', 'Shared', '我', 'Self'].map(sender => ({ ...row, username: user, sender }));
  const result = await run({ user, search: { meta, results } });
  assert.equal(result.meta.daemonSearch.ambiguousSenders, 3);
  assert.deepEqual(result.items[0].messages.map(m => m.sender).sort(), ['A', 'B']);
  assert.ok(result.items[0].messages.every(m => !m.senderId && m.direction === 'inbound'));
});

test('only readable indexed app-message titles and links are accepted', async t => {
  const { run } = fixture(t);
  const title = '文档 https://example.org/share';
  const results = [title, '<msg><appmsg>secret</appmsg></msg>', '{"payload":"raw"}',
    'raw\u0000bytes', 'a'.repeat(300), '&lt;appmsg&gt;', '  '].map(content => ({
    ...row, type_code: 49, type_id: 'appmsg', content,
  }));
  const result = await run({ search: { meta, results } });
  assert.deepEqual(result.items[0].messages.map(m => m.text), [title]);
  assert.equal(result.meta.daemonSearch.recoveredMessages, 1);
});

test('daemon overlap deduplicates one sender only and preserves identical opposite replies', async t => {
  const { run } = fixture(t);
  const reply = { ...row, timestamp: ts - 10 };
  const history = [{ ...reply, server_id: 100, sender_id: 'peer', direction: 'inbound' }];
  const direct = await run({ history, search: { meta, results: [reply, { ...reply, sender: 'Self' }] } });
  assert.deepEqual(direct.items[0].messages.map(m => m.direction).sort(), ['inbound', 'outbound']);
  assert.equal(direct.meta.daemonSearch.recoveredMessages, 1);
  const user = 'room@chatroom';
  const results = ['A', 'B'].map(sender => ({ ...reply, username: user, sender }));
  const cache = [{ ...reply, sender: 'A', sender_id: 'member', id: 'fts:1' }];
  const group = await run({ user, cache, search: { meta, results } });
  assert.deepEqual(group.items[0].messages.map(m => m.sender).sort(), ['A', 'B']);
  assert.equal(group.items[0].messages.find(m => m.sender === 'A').id, 'fts:1');
  assert.equal(group.meta.daemonSearch.recoveredMessages, 1);
});

test('fresh account-matched snapshot keeps a unique search source id on native recovery only', async t => {
  const { run, cacheDir } = fixture(t);
  const unifiedCachePath = join(cacheDir, 'snapshot.json');
  const initial = await run({ unifiedCachePath });
  const save = () => writeUnifiedChannelSnapshot({
    channelStatus: { wechat: 'ok' }, channelMeta: { wechat: initial.meta }, channels: { wechat: initial.items },
  }, { cachePath: unifiedCachePath });
  save();
  const recovered = async (...history) => (await run({ history, unifiedCachePath })).items[0];
  const native = { ...row, sender_id: 'peer', server_id: 123 };
  const source = conv => makeSafeSourceId('wechat', conv.rawSourceRef, computeStableLatestRef(conv));
  assert.equal(source(await recovered(native)), source(initial.items[0]));
  for (const change of [{ sender_id: 'other' }, { sender_id: '' }, { content: 'other' },
    { direction: 'outbound' }, { timestamp: ts - 1 }]) {
    assert.equal((await recovered({ ...native, ...change })).messages[0].id, 'wx-srv:123');
  }
  assert.deepEqual((await recovered(native, { ...native, server_id: 124 })).messages.map(m => m.id),
    ['wx-srv:123', 'wx-srv:124']);
  initial.meta.daemonSearch.ownerFingerprint = 'other';
  save();
  assert.equal((await recovered(native)).messages[0].id, 'wx-srv:123');
});

test('a busy chat retains more than eight messages and reports a saturated search as partial', async t => {
  const { run } = fixture(t);
  const results = Array.from({ length: 100 }, (_, i) => ({ ...row, timestamp: ts - i, content: 'synthetic-' + i }));
  const search = { meta: { source: 'message_fts' }, results };
  const busy = await run({ search });
  assert.equal(busy.items[0].messages.length, 100);
  assert.equal(busy.items[0].messages.at(-1).text, 'synthetic-0');
  assert.equal(busy.meta.staleChatCount, 0);
  assert.equal(busy.meta.limitedChatCount, 1);
  assert.equal(busy.meta.stale, true);
  const complete = await run({ search: { ...search, results: results.slice(0, 39) } });
  assert.equal(complete.items[0].messages.length, 39);
  assert.equal(complete.meta.stale, false);
});

test('history and cache respect both window boundaries before dedupe and never mask newer daemon text', async t => {
  const { run } = fixture(t);
  const startMs = (ts - 3600) * 1000 + 250;
  const history = [
    { timestamp: startMs - 1, server_id: 1, content: 'expired' },
    { timestamp: startMs, server_id: 1, content: 'boundary' },
    { server_id: 2, content: 'undated' },
    { timestamp: ts * 1000 + 1, server_id: 3, content: 'future' },
  ];
  const cache = [
    { timestamp: ts - 3600, content: 'expired' },
    { occurredAt: new Date((ts - 30) * 1000).toISOString(), content: 'cached' },
    { timestamp: ts + 1, content: 'future' },
  ];
  const result = await run({ history, cache, startMs,
    search: { meta, results: [row, { ...row, timestamp: ts - 3600, content: 'expired' }] },
  });
  const messages = result.items[0].messages;
  assert.deepEqual(messages.map(m => m.text), ['boundary', 'cached', 'latest']);
  assert.equal(messages[0].occurredAt, new Date(startMs).toISOString());
  assert.equal(result.meta.undatedMessages, 1);
});

test('an optional FTS failure cannot discard independent history or prevent the bounded daemon fallback', async t => {
  const { run } = fixture(t);
  const history = [{ ...row, timestamp: ts - 400, content: 'native' }];
  const fail = async () => { throw new Error('private diagnostic'); };
  for (const ftsFallback of [{ querySessionBatch: fail }, { querySessionMessages: fail },
    { querySessionBatch: async () => [{ ok: true, messages: [row] }, { ok: true, messages: [] }] }]) {
    const result = await run({ history, ftsFallback });
    assert.deepEqual(result.items[0].messages.map(m => m.text), ['native', 'latest']);
    assert.equal(result.meta.ftsFailureCount, 1);
    assert.equal(result.meta.daemonSearch.recoveredMessages, 1);
    assert.equal(result.meta.stale, true);
    assert.doesNotMatch(JSON.stringify(result.meta), /private diagnostic/);
  }
});

test('a sessions error with an empty list is never a successful empty channel', async t => {
  const { run } = fixture(t);
  await assert.rejects(run({ execJson: async () => ({ sessions: [], error: 'unavailable' }) }),
    /wx sessions/);
});

test('a transient whole-batch cache failure gets one read-only retry with the same unique owner', async t => {
  const { run, calls } = fixture(t);
  for (const recover of [true, false]) {
    let reads = 0;
    const result = await run({
      ftsFallback: {
        querySessionBatch: async () => ++reads === 2 && recover
          ? [{ ok: true, used: true, messages: [row] }]
          : [{ ok: false, reason: 'fts_session_query_failed', error: 'private diagnostic' }],
      },
    });
    assert.equal(reads, 2);
    assert.equal(result.meta.retriedCache, true);
    assert.equal(result.meta.ftsFailureCount, recover ? 0 : 1);
    assert.equal(calls.length, recover ? 0 : 1);
    assert.doesNotMatch(JSON.stringify(result.meta), /private diagnostic/);
  }
});

const personal = { 'wx:peer': { wechatScope: 'personal' } };

test('personal DM cross-checks a complete tail and traces interior index and search gaps without bodies', async t => {
  const { run, calls } = fixture(t);
  const history = [{ ...row, timestamp: ts - 6, content: 'first', server_id: 1 }, { ...row, server_id: 2 }];
  const cache = [{ ...row, id: 'fts:1', timestamp: ts - 5, content: 'index-only' },
    { ...row, id: 'fts:2', timestamp: ts - 4, content: 'preview', previewOnly: true }];
  const search = { meta: { source: 'message_fts' }, results: [
    { ...row, timestamp: ts - 3, content: 'search-only' },
    { ...row, timestamp: ts - 2, content: 'ambiguous', sender: 'Shared' },
    { ...row, username: 'other', timestamp: ts - 1, content: 'wrong-chat' }, row,
  ] };
  const trace = [];
  const options = { history, cache, search, overrides: personal, onWechatTrace: event => trace.push(event) };
  const result = await run(options);
  assert.equal(calls.length, 1);
  assert.equal(result.meta.expansionCalls, 1);
  assert.equal(result.meta.daemonSearch.recoveredMessages, 1);
  assert.deepEqual(result.items[0].messages.map(m => m.text), ['first', 'index-only', 'search-only', 'latest']);
  assert.equal(result.items[0].messages.at(-1).id, 'wx-srv:2');
  const at = delay => trace.filter(e => e.atMs === (ts - delay) * 1000);
  assert.deepEqual(at(5).map(e => e.stage), ['index', 'indexAccepted', 'merged', 'final']);
  assert.deepEqual(at(4).map(e => e.stage), ['index']);
  assert.deepEqual(at(3).map(e => e.stage), ['search', 'searchAccepted', 'merged', 'final']);
  assert.deepEqual(at(2).map(e => e.stage), ['search']);
  assert.deepEqual(at(1), []);
  assert.deepEqual(at(0).map(e => e.stage), ['history', 'search', 'searchAccepted', 'merged', 'final']);
  assert.equal(new Set(at(0).map(e => e.fingerprint)).size, 1);
  for (const event of trace) {
    assert.match(event.fingerprint, /^[0-9a-f]{64}$/);
    assert.deepEqual(Object.keys(event).sort(), ['atMs', 'fingerprint', 'stage']);
  }
  assert.ok(!JSON.stringify(result.meta).includes(trace[0].fingerprint));
  assert.deepEqual((await run(options)).items, result.items);
});

test('personal overlap is one-to-one and preserves adjacent and opposite-direction replies', async t => {
  const { run } = fixture(t);
  const first = { ...row, timestamp: ts - 3, content: 'OK' };
  const history = [{ ...first, server_id: 10 }, { ...row, server_id: 12 }];
  const cache = [{ ...first, id: 'fts:1' }, { ...first, id: 'fts:2' },
    { ...first, timestamp: ts - 2, id: 'fts:3' }, { ...first, timestamp: ts - 2, id: 'fts:4', is_self: true }];
  const reply = { ...first, timestamp: ts - 1 };
  const search = { meta, results: [reply, reply, { ...reply, sender: 'Self' }, first, row] };
  const options = { history, cache, search, overrides: personal };
  const result = await run(options);
  const messages = result.items[0].messages;
  assert.deepEqual(messages.slice(0, 4).map(m => m.id).sort(), ['fts:2', 'fts:3', 'fts:4', 'wx-srv:10']);
  assert.equal(messages.length, 7);
  assert.deepEqual(messages.slice(4, 6).map(m => m.direction).sort(), ['inbound', 'outbound']);
  assert.equal(result.meta.daemonSearch.recoveredMessages, 2);
  assert.deepEqual((await run({ ...options, cache: [...cache].reverse() })).items, result.items);
});

test('no proactive search for mixed, group or unverifiable owner, no trace for mixed chats', async t => {
  const { run, calls, cacheDir } = fixture(t);
  const trace = [];
  await run({ history: [row], overrides: { 'wx:peer': { wechatScope: 'mixed' } }, onWechatTrace: e => trace.push(e) });
  assert.deepEqual(trace, []);
  const user = 'group@chatroom';
  await run({ history: [{ ...row, username: user }], user, overrides: { ['wx:' + user]: { wechatScope: 'personal' } } });
  const other = join(cacheDir, 'other', 'db_storage', 'message');
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, 'message_fts.db'), '');
  const result = await run({ history: [row], overrides: personal, cache: [{ ...row, timestamp: ts - 1 }] });
  assert.deepEqual(calls, []);
  assert.equal(result.items[0].messages.length, 1);
  assert.equal(result.meta.stale, true);
});

test('personal search preserves one indexed app-message separator and deduplicates the cache', async t => {
  const { run } = fixture(t);
  const title = { ...row, type_code: 49, type_id: 'appmsg', content: '行程\u0008', timestamp: ts - 3 };
  const detail = { ...title, content: '文档\u0008摘要\n第二行', timestamp: ts - 1, sender: 'Self' };
  const options = { overrides: personal, history: [row], search: { meta, results: [detail, title] } };
  const trace = [];
  const recovered = await run({ ...options, onWechatTrace: e => trace.push(e) });
  assert.deepEqual(recovered.items[0].messages.map(m => m.text), [title.content, detail.content, 'latest']);
  assert.deepEqual(recovered.items[0].messages.map(m => m.direction), ['inbound', 'outbound', 'inbound']);
  assert.equal(trace.filter(e => e.stage === 'searchAccepted').length, 2);
  const cache = [{ ...title, id: 'fts:1', direction: 'inbound' }, { ...detail, id: 'fts:2', is_self: true }];
  const both = await run({ ...options, cache });
  assert.deepEqual(both.items[0].messages.map(m => m.text), [title.content, detail.content, 'latest']);
  assert.deepEqual(both.items[0].messages.slice(0, 2).map(m => m.id), ['fts:1', 'fts:2']);
  assert.equal(both.meta.daemonSearch.recoveredMessages, 0);
});

test('personal search rejects serialized app-message fields and payloads split across the separator', async t => {
  const { run } = fixture(t);
  const bad = [
    '\u0008detail', '   \u0008detail', 'title\u0008\u0008', 'a\u0008b\u0008c',
    'title\u0008<msg>bad</msg>', 'title\u0008 {"raw":1}', 'title\u0008 [{"raw":1}]',
    'title\u0008data:text/plain,raw', 'title\u0008a\u0001b', 'title\u0008\ufffd', 'title\u0008\u000b',
    'title\u0008a\u007fb', 'title\u0008&lt;msg&gt;', 'title\u0008' + 'a'.repeat(160),
    'da\u0008ta:text/plain,raw', '&l\u0008t;msg&gt;', '<ms\u0008g>', 'a'.repeat(80) + '\u0008' + 'a'.repeat(80),
  ];
  const results = bad.map(content => ({ ...row, type_code: 49, type_id: 'appmsg', content }));
  results.push({ ...row, type_code: 49, type_id: 'card', content: 'title\u0008detail' });
  const result = await run({ overrides: personal, search: { meta, results: [...results, row] } });
  assert.deepEqual(result.items[0].messages.map(m => m.text), ['latest']);
});

test('app-message separator stays rejected outside an explicitly personal direct chat', async t => {
  const { run, calls } = fixture(t);
  for (const [user, scope] of [['peer', 'mixed'], ['peer', null], ['room@chatroom', 'personal']]) {
    const base = { ...row, username: user };
    const results = [base, { ...base, type_code: 49, type_id: 'appmsg', content: 'title\u0008detail' }];
    const overrides = scope ? { ['wx:' + user]: { wechatScope: scope } } : {};
    const result = await run({ user, overrides, search: { meta, results } });
    assert.deepEqual(result.items[0].messages.map(m => m.text), ['latest']);
  }
  assert.equal(calls.length, 3);
});

test('late personal text is recovered once without crowding out the first page or duplicating replies', async t => {
  const { run, calls } = fixture(t);
  const burst = Array.from({ length: 38 }, (_, i) => ({
    ...row, timestamp: ts - i - 1, content: 'burst-' + i,
  }));
  const trace = [];
  const result = await run({
    overrides: personal, lastType: 'text', onWechatTrace: event => trace.push(event),
    search: () => ({ meta, results: calls.length === 1 ? burst : [
      { ...row, username: 'other', content: 'foreign' }, { ...row, sender: 'Shared' },
      { ...row, session_username: 'other', content: 'conflicting' },
      row, ...burst.slice(0, 9),
    ] }),
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(result.meta.expansionCalls, 1);
  assert.equal(result.meta.daemonSearch.tailRetries, 1);
  assert.equal(result.meta.daemonSearch.tailCaughtUp, 1);
  assert.equal(result.meta.daemonSearch.recoveredThreads, 1);
  assert.equal(result.meta.daemonSearch.recoveredMessages, 39);
  assert.equal(result.meta.staleChatCount, 0);
  assert.deepEqual(result.meta.unknownShards, [shard]);
  assert.deepEqual(result.items[0].messages.map(m => m.text), [...burst].reverse().map(b => b.content).concat('latest'));
  assert.deepEqual(trace.filter(x => x.atMs === ts * 1000).map(x => x.stage),
    ['searchRetry', 'searchRetry', 'searchRetryAccepted', 'merged', 'final']);
});

test('failed or still lagging second search keeps accepted bodies and records the unresolved gap', async t => {
  const { run, calls } = fixture(t);
  for (const fail of [true, false]) {
    calls.length = 0;
    const result = await run({
      overrides: personal, lastType: '文字',
      search: () => {
        if (calls.length > 1 && fail) throw new Error('private error');
        return { meta, results: [{ ...row, timestamp: ts - 5 }] };
      },
    });
    assert.equal(calls.length, 2);
    assert.equal(result.meta.daemonSearch.tailRetries, 1);
    assert.equal(result.meta.daemonSearch.tailCaughtUp, undefined);
    assert.equal(result.meta.daemonSearch.failed, Number(fail));
    assert.equal(result.meta.daemonSearch.recoveredMessages, 1);
    assert.equal(result.meta.lagDiagnostics[0].lagSeconds, 5);
    assert.equal(result.meta.staleChatCount, 1);
    assert.deepEqual(result.items[0].messages.map(m => m.text), ['latest']);
    assert.doesNotMatch(JSON.stringify(result.meta), /private error/);
  }
});

test('late text recheck requires a successful scoped first read and the same verified owner', async t => {
  const { run, calls, cacheDir } = fixture(t);
  for (const changes of [
    { lastType: 'image' }, { lastType: '系统' }, { lastType: undefined }, { overrides: {} },
    { overrides: { 'wx:peer': { wechatScope: 'mixed' } } },
    { user: 'g@chatroom', overrides: { 'wx:g@chatroom': { wechatScope: 'personal' } } },
    { search: new Error('unavailable') }, { search: { meta: { ...meta, status: 'partial' }, results: [] } },
    { search: { meta, results: [row] } },
  ]) {
    calls.length = 0;
    const result = await run({ overrides: personal, lastType: '文本', search: { meta, results: [] }, ...changes });
    assert.equal(calls.length, 1);
    assert.equal(result.meta.daemonSearch.tailRetries, undefined);
  }
  calls.length = 0;
  const result = await run({
    overrides: personal, lastType: '文本',
    search: () => {
      const other = join(cacheDir, 'other', 'db_storage', 'message');
      mkdirSync(other, { recursive: true });
      writeFileSync(join(other, 'message_fts.db'), '');
      return { meta, results: [{ ...row, timestamp: ts - 10 }] };
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(result.meta.daemonSearch.failed, 1);
  assert.equal(result.meta.daemonSearch.tailRetries, undefined);
  assert.equal(result.meta.staleChatCount, 1);
});
