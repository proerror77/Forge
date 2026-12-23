import test from 'node:test';
import assert from 'node:assert/strict';
import { sendOwnerReceipt } from './wechat-health-receipt.mjs';

const input = {
  gapId: 'private-chat-name', kind: 'alert', openedAt: '2026-12-15T18:01:00Z',
  now: Date.parse('2026-12-15T19:02:00Z'), staleChatCount: 27, unknownShardCount: 1, recoveredCount: 4,
};
const value = (args, name) => args[args.indexOf(name) + 1];
function fixture(t) {
  const prior = process.env.MDN_SELF_FEISHU_USER_ID;
  process.env.MDN_SELF_FEISHU_USER_ID = 'ou_self';
  t.after(() => {
    if (prior === undefined) delete process.env.MDN_SELF_FEISHU_USER_ID;
    else process.env.MDN_SELF_FEISHU_USER_ID = prior;
  });
  const state = {
    auth: { verified: true, identities: {
      user: { verified: true, status: 'ready', tokenStatus: 'valid', openId: 'ou_self' },
      bot: { verified: true, status: 'ready' },
    } },
    calls: [], sends: [], reads: [], change: row => row,
  };
  state.deps = {
    sleep: async () => {},
    run: async args => {
      state.calls.push(args);
      if (args[0] === 'auth') return state.auth;
      if (args[1] === '+messages-send') {
        state.sends.push(args);
        if (state.error) throw state.error;
        state.text = value(args, '--text');
        return { ok: true, identity: 'bot', data: { message_id: 'om_123', chat_id: 'oc_123' } };
      }
      state.reads.push(args);
      const row = state.change({ message_id: 'om_123', chat_id: 'oc_123', msg_type: 'text',
        body: { content: JSON.stringify({ text: state.text }) } });
      return { code: 0, data: { items: [row] } };
    },
  };
  return state;
}

test('only verified self receives aggregate receipts, with stable per-transition delivery keys', async t => {
  const f = fixture(t);
  const out = await sendOwnerReceipt({ ...input, userId: 'ou_other', chatId: 'oc_external' }, f.deps);
  assert.deepEqual(out, { verified: true, messageId: 'om_123' });
  assert.deepEqual(f.calls[0], ['auth', 'status', '--json', '--verify']);
  assert.equal(value(f.sends[0], '--user-id'), 'ou_self');
  assert.equal(value(f.sends[0], '--as'), 'bot');
  assert.ok(!f.sends[0].includes('--chat-id'));
  assert.doesNotMatch(f.text, /private-chat-name|ou_other|oc_external/);
  assert.match(f.text, /滞后会话 27 个，未知分片 1 个/);
  assert.match(f.text, /2026-12-16 02:01/);
  assert.deepEqual(f.reads[0], ['api', 'GET', '/open-apis/im/v1/messages/om_123', '--as', 'user', '--format', 'json']);
  await sendOwnerReceipt({ ...input, now: input.now + 10000, staleChatCount: 28 }, f.deps);
  await sendOwnerReceipt({ ...input, kind: 'recovery' }, f.deps);
  const keys = f.sends.map(args => value(args, '--idempotency-key'));
  assert.match(keys[0], /^[0-9a-f-]{36}$/);
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[0], keys[2]);
  assert.match(f.text, /补录消息 4 条/);
});

test('missing verification, changed accounts, and untrusted identities never send', async t => {
  const f = fixture(t);
  const user = f.auth.identities.user;
  for (const change of [{ verified: false }, { openId: 'ou_other' }, { openId: 'oc_external' }, { tokenStatus: 'expired' }]) {
    f.auth.identities.user = { ...user, ...change };
    await assert.rejects(sendOwnerReceipt(input, f.deps), /owner_unverified/);
  }
  f.auth.identities.user = user;
  f.auth.identities.bot.verified = false;
  await assert.rejects(sendOwnerReceipt(input, f.deps), /owner_unverified/);
  await assert.rejects(sendOwnerReceipt({ ...input, kind: 'other' }, f.deps), /invalid_wechat_receipt/);
  assert.equal(f.sends.length, 0);
});

test('wrong DM, wrong ID or altered text never pass, previous retries only re-read', async t => {
  const f = fixture(t);
  let previous;
  for (const changes of [{ chat_id: 'oc_wrong' }, { message_id: 'om_wrong' }, { deleted: true },
    { body: { content: '{"text":"other"}' } }]) {
    f.change = row => ({ ...row, ...changes });
    await assert.rejects(sendOwnerReceipt({ ...input, previous }, f.deps), error => {
      assert.equal(error.message, 'wechat_receipt_readback_failed');
      assert.equal(error.messageId, 'om_123');
      previous = { messageId: error.messageId, chatId: error.chatId, receiptText: error.receiptText };
      return true;
    });
  }
  f.change = row => row;
  assert.equal((await sendOwnerReceipt({ ...input, previous, staleChatCount: 2 }, f.deps)).verified, true);
  assert.equal(f.reads.length, 13);
  assert.equal(f.sends.length, 1);
  await assert.rejects(sendOwnerReceipt({ ...input, kind: 'recovery', previous }, f.deps), /invalid_reference/);
});

test('unknown delivery status is never blindly retried or echoed', async t => {
  const f = fixture(t);
  f.error = new Error('private CLI output');
  await assert.rejects(sendOwnerReceipt(input, f.deps), { message: 'wechat_receipt_send_uncertain' });
  assert.equal(f.sends.length, 1);
  assert.equal(f.reads.length, 0);
});

test('refuses an unpinned account before sending', async t => {
  const f = fixture(t);
  delete process.env.MDN_SELF_FEISHU_USER_ID;
  await assert.rejects(sendOwnerReceipt(input, f.deps), /owner_unverified/);
  assert.equal(f.sends.length, 0);
});
