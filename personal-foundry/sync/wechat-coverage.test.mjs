import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPersonalWechatSyncReceipt, collectWeChatChannel } from './sync-personal-life.mjs';

const collect = deps => collectWeChatChannel(3, 50, 8, {
  sharedOnly: true,
  readSnapshot: () => null,
  runCommand: () => assert.fail('unexpected direct read'),
  withLock: async (_, fn) => fn(),
  ...deps,
});
const snapshot = meta => () => ({
  channelStatus: { wechat: 'ok' },
  channels: { wechat: [] },
  channelMeta: { wechat: meta },
});

test('shared receipt preserves exact upstream counts separately from stale samples', async () => {
  const sample = Array.from({ length: 20 }, (_, i) => ({ username: 'example' + i }));
  const data = await collect({ readSnapshot: snapshot({
    stale: false, checkedChatCount: 72, staleChatCount: 34, ftsFailureCount: 12, staleChats: sample,
  }) });
  const r = buildPersonalWechatSyncReceipt(data);
  assert.equal(r.checkedChatCount, 72);
  assert.equal(r.staleChatCount, 34);
  assert.equal(r.staleChats.length, 20);
  assert.equal(r.ftsFailureCount, 12);
  assert.equal(r.status, 'partial');
  const legacy = await collect({ readSnapshot: snapshot({ staleChats: sample }) });
  assert.equal(buildPersonalWechatSyncReceipt(legacy).staleChatCount, null);
  for (const meta of [{ ftsFailureCount: 1 }, { staleChatCount: 23 }, { unknownShards: ['missing'], ftsFallbackUsed: true }]) {
    assert.equal((await collect({ readSnapshot: snapshot(meta) })).status, 'partial');
  }
});

test('shared-only missing source and malformed direct sessions cannot imply a healthy empty run', async () => {
  for (const data of [await collect({}), await collect({ sharedOnly: false, runCommand: async () => ({ ok: true, stdout: '{}' }) })]) {
    const r = buildPersonalWechatSyncReceipt(data);
    assert.equal(r.status, 'unavailable');
    assert.equal(r.stale, true);
    assert.equal(r.checkedChatCount, null);
    assert.equal(r.staleChatCount, null);
    assert.equal(r.ftsFailureCount, null);
  }
});

test('direct fallback counts every checked chat and failed read even beyond 20 samples', async () => {
  const timestamp = 1797210000;
  const sessions = Array.from({ length: 28 }, (_, i) => ({ username: 'wxid_alice_' + i, chat: 'Alice', timestamp }));
  sessions.push({ username: 'gh_ignore', timestamp });
  const data = await collect({
    nowMs: timestamp * 1000, sharedOnly: false,
    runCommand: async (_, args) => ({
      ok: true,
      stdout: JSON.stringify(args.includes('sessions')
        ? { sessions, meta: { unknown_shards: ['message/missing'] } }
        : { messages: [] }),
    }),
    ftsFallback: { querySessionMessages: async () => ({ ok: false, used: false }) },
  });
  const r = buildPersonalWechatSyncReceipt(data);
  assert.equal(r.checkedChatCount, 28);
  assert.equal(r.staleChatCount, 28);
  assert.equal(r.ftsFailureCount, 28);
  assert.equal(r.staleChats.length, 20);
  assert.equal(r.status, 'partial');
  assert.match(r.warnings.join(' '), /28 stale/);
});

test('preview-only cached threads are excluded and legacy receipts omit names', async () => {
  const row = snapshot({ staleChats: [{ username: 'wxid_example', chat: 'private-name' }] })();
  row.channels.wechat.push({ rawSourceRef: 'wxid_example', peerName: 'private-name',
    messages: [{ fromSessionSummary: true, text: 'preview', occurredAt: new Date().toISOString() }] });
  const result = await collect({ readSnapshot: () => row });
  assert.equal(result.threads.length, 0);
  assert.doesNotMatch(JSON.stringify(buildPersonalWechatSyncReceipt(result)), /wxid_example|private-name/);
});

test('direct history deduplicates repeated IDs but keeps distinct same-second replies', async () => {
  const timestamp = 1797210000;
  const data = await collect({
    nowMs: timestamp * 1000, sharedOnly: false,
    runCommand: async (_, args) => ({
      ok: true,
      stdout: JSON.stringify(args.includes('sessions')
        ? { sessions: [{ username: 'wxid_example', chat: 'Example', timestamp }] }
        : { history: [1, 1, 2].map(local_id => ({ id: 0, message_id: '0', local_id, timestamp, content: 'synthetic' })) }),
    }),
    ftsFallback: { querySessionMessages: async () => ({ ok: true, messages: [] }) },
  });
  assert.equal(data.threads.length, 1);
  assert.equal(data.threads[0].transcript.split('\n').length, 2);
});
