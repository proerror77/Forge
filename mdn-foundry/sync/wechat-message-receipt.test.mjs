import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWechatMessageReceipt } from './wechat-message-receipt.mjs';

const key = 'wx:private-account';
const end = '2026-12-20T05:00:00.000Z';
const message = (id, minute) => ({
  id, occurredAt: '2026-12-20T04:0' + minute + ':00.000Z',
  direction: 'inbound', text: 'sensitive text', sender: 'private-sender',
});
function chat(messages, rawKey = key) {
  return { rawKey, rawSourceRef: rawKey.slice(3), channel: 'wechat',
    isGroup: rawKey.endsWith('@chatroom'), messages };
}
function fixture() {
  const meta = { daemonSearch: { ownerFingerprint: 'peer-aabbccdd11223344' } };
  const messages = [message('secret-id-1', 1), message('secret-id-2', 2), message('secret-id-3', 3)];
  return {
    raw: { items: [chat(messages)], startMs: Date.parse(end) - 3600000, nowIso: end, meta },
    snapshot: {
      source: 'mdn-company-comm-intake', version: 1, generatedAt: end, windowHours: 1,
      channelStatus: { wechat: 'ok' }, channelMeta: { wechat: structuredClone(meta) },
      channels: { wechat: [chat(structuredClone(messages.slice(-2)))] },
    },
    overrides: { [key]: { wechatScope: 'personal' } },
    publishedLimit: 2,
  };
}
test('recognizes a capped suffix across reader IDs, retains mixed isolation and emits no plaintext', () => {
  const f = fixture();
  f.snapshot.channels.wechat[0].messages[0].id = 'alternate-reader-id';
  f.raw.items.push(chat([message('mixed-id', 3)], 'wx:mixed-chat'));
  f.overrides['wx:mixed-chat'] = { wechatScope: 'mixed' };
  const before = structuredClone(f);
  const r = buildWechatMessageReceipt(f);
  assert.deepEqual(r.counts, { published: 2, ordered_suffix_limit: 1, mixed_policy: 1, unexplained: 0 });
  assert.equal(r.peers[0].alternateIds, 1);
  assert.equal(r.peers[0].orderedSuffixLimit, 2);
  assert.deepEqual(r.rows.map(m => m.route), ['personal', 'personal', 'personal', 'mixed']);
  assert.equal(r.rows[0].reason, 'ordered_suffix_limit');
  assert.equal(r.rows.at(-1).reason, 'mixed_policy');
  assert.doesNotMatch(JSON.stringify(r), /private|sensitive|secret-id|mixed-chat|mixed-id|alternate-reader-id|peer-aabb|2026-/);
  assert.deepEqual(f, before);
});

test('retains same-second duplicate occurrences and prioritizes exact IDs', () => {
  const f = fixture();
  f.raw.items[0].messages[1].occurredAt = f.raw.items[0].messages[0].occurredAt;
  f.snapshot.channels.wechat[0].messages[0] = structuredClone(f.raw.items[0].messages[0]);
  const r = buildWechatMessageReceipt(f);
  assert.deepEqual(r.rows.map(m => m.reason), ['published', 'unexplained', 'published']);
  assert.equal(new Set(r.rows.map(m => m.messageHash)).size, 3);
  f.snapshot.channels.wechat[0].messages[0].id = 'changed-id';
  assert.equal(buildWechatMessageReceipt(f).counts.unexplained, 1);
});

test('middle holes, uncapped reads and unclaimed absences are not called truncation', () => {
  const f = fixture();
  f.overrides = {};
  f.snapshot.companyRoutedRawKeys = { [key]: { channel: 'wechat', rawKey: key } };
  const [raw] = f.raw.items;
  f.snapshot.channels.wechat[0].messages[0] = raw.messages[0];
  const r = buildWechatMessageReceipt(f);
  assert.equal(r.rows[1].reason, 'unexplained');
  assert.equal(r.rows[1].route, 'company');
  f.snapshot.channels.wechat[0].messages = [raw.messages[2]];
  assert.equal(buildWechatMessageReceipt(f).counts.unexplained, 2);
  f.snapshot.companyRoutedRawKeys = {};
  f.snapshot.channels.wechat = [];
  const absent = buildWechatMessageReceipt(f);
  assert.equal(absent.rows[0].route, 'unclaimed');
  assert.equal(absent.counts.unexplained, 3);
});

test('rejects invalid accounts, time ranges, ordering and ambiguous conversation evidence', () => {
  for (const mutate of [
    f => { f.raw.meta.daemonSearch.ownerFingerprint = 'peer-ffffffffffffffff'; },
    f => { delete f.snapshot.channelMeta.wechat.daemonSearch.ownerFingerprint; },
    f => { f.raw.startMs--; },
    f => { f.snapshot.generatedAt = '2026-12-20T05:00:00'; },
    f => { f.raw.items[0].messages[0].occurredAt = '2026-12-20T03:59:59Z'; },
    f => { f.raw.items[0].messages.reverse(); },
    f => { f.raw.items[0].rawSourceRef = 'another-account'; },
    f => { f.snapshot.channels.wechat.push(f.snapshot.channels.wechat[0]); },
    f => { f.raw.items[0].messages.push(f.raw.items[0].messages[2]); },
    f => { f.raw.items[0].messages[0].fromSessionSummary = true; },
    f => { f.snapshot.channels.wechat[0].messages[0].text = 'changed'; },
    f => { f.overrides[key].wechatScope = 'mixed'; },
    f => { f.snapshot.companyRoutedRawKeys = { [key]: { rawKey: key, channel: 'wechat' } }; },
  ]) {
    const f = fixture();
    mutate(f);
    assert.throws(() => buildWechatMessageReceipt(f), /^Error: wechat_receipt_[a-z_]+$/);
  }
});

test('group sender and message direction must agree when upstream IDs change', () => {
  for (const different of [{ senderId: 'other' }, { direction: 'outbound' }]) {
    const f = fixture();
    const row = message('a', 1);
    f.raw.items.push(chat([{ ...row, senderId: 'original' }], 'wx:g@chatroom'));
    f.snapshot.channels.wechat.push(chat([{ ...row, id: 'b', ...different }], 'wx:g@chatroom'));
    assert.throws(() => buildWechatMessageReceipt(f), /published_only_message/);
  }
});
