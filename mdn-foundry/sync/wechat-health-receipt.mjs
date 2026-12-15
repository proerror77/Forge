// Send only a private, aggregate incident receipt to the signed-in account.
// An alert recipient, group, or contact supplied by an export is never a target.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const execute = promisify(execFile);
const userId = /^ou_[A-Za-z0-9_-]+$/;
const messageId = /^om_[A-Za-z0-9_-]+$/;
const chatId = /^oc_[A-Za-z0-9_-]+$/;

async function lark(args) {
  const { stdout } = await execute('lark-cli', args, {
    timeout: 30_000, maxBuffer: 1024 * 1024,
    env: { ...process.env, LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1' },
  });
  return JSON.parse(stdout);
}

// Name-based UUID, scoped to an owner, one incident, and one transition.
function deliveryKey(owner, gap, kind) {
  const bytes = createHash('sha1').update(Buffer.from('6ba7b8119dad11d180b400c04fd430c8', 'hex'))
    .update(JSON.stringify(['mdn/wechat-health', owner, gap, kind])).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 80;
  bytes[8] = (bytes[8] & 63) | 128;
  return bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.+)$/, '$1-$2-$3-$4-$5');
}

function count(n) {
  return Number.isSafeInteger(n) && n >= 0 ? String(n) : '未知';
}

function receipt(input) {
  const { kind, gapId, openedAt, staleChatCount, unknownShardCount, recoveredCount } = input;
  if (!['alert', 'recovery'].includes(kind) || typeof gapId !== 'string' || !gapId.trim() ||
      !Number.isFinite(Date.parse(openedAt))) throw new Error('invalid_wechat_receipt');
  const ref = createHash('sha256').update(gapId).digest('hex').slice(0, 12);
  const opened = new Date(Date.parse(openedAt) + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
  const title = kind === 'alert' ? '微信采集仍有缺口' : '微信采集已恢复并完成对账';
  const prefix = [title, '缺口编号 ' + ref, '首次发现 ' + opened + '（北京时间）'].join('\n') + '\n';
  const detail = kind === 'alert'
    ? '滞后会话 ' + count(staleChatCount) + ' 个，未知分片 ' + count(unknownShardCount) + ' 个。\n请检查微信同步情况，或提供对应时段的消息导出。'
    : '已核对补录消息 ' + count(recoveredCount) + ' 条。';
  return { prefix, text: prefix + detail };
}

async function self(run) {
  let status;
  try { status = await run(['auth', 'status', '--json', '--verify']); } catch {}
  const { user, bot } = status?.identities ?? {};
  const pinned = process.env.MDN_SELF_FEISHU_USER_ID?.trim();
  if (status?.verified !== true || user?.verified !== true || user?.status !== 'ready' ||
      user?.tokenStatus !== 'valid' || bot?.verified !== true || bot?.status !== 'ready' ||
      typeof user.openId !== 'string' || !userId.test(user.openId) || (!pinned || pinned !== user.openId)) {
    throw new Error('wechat_receipt_owner_unverified');
  }
  return user.openId;
}

// The shortcut renders message text and may omit chat_id. The single-message
// endpoint retains the chat ID and original text. Read as the recipient, not the bot.
async function verify(run, pending) {
  const result = await run(['api', 'GET', '/open-apis/im/v1/messages/' + pending.messageId,
    '--as', 'user', '--format', 'json']);
  if (result?.ok === false || (result?.identity && result.identity !== 'user') ||
      (result?.code != null && result.code !== 0)) return false;
  const items = result?.data?.items ?? result?.items;
  if (!Array.isArray(items) || items.length !== 1) return false;
  const row = items[0];
  return row?.message_id === pending.messageId && row.chat_id === pending.chatId &&
    row.msg_type === 'text' && !row.deleted && !row.updated &&
    JSON.parse(row.body.content).text === pending.receiptText;
}

/** Persist a verified result per (gapId, kind). For a failed readback, store
 * error.messageId, error.chatId and error.receiptText and retry as previous. */
export async function sendOwnerReceipt(input, { run = lark, sleep = delay } = {}) {
  const { prefix, text } = receipt(input);
  const owner = await self(run);
  let pending = input.previous;
  if (!pending) {
    let sent;
    try {
      sent = await run(['im', '+messages-send', '--as', 'bot', '--user-id', owner,
        '--text', text, '--idempotency-key', deliveryKey(owner, input.gapId, input.kind), '--format', 'json']);
    } catch { throw new Error('wechat_receipt_send_uncertain'); }
    if (sent?.ok !== true || sent.identity !== 'bot') throw new Error('wechat_receipt_send_uncertain');
    pending = { messageId: sent.data?.message_id, chatId: sent.data?.chat_id, receiptText: text };
  }
  if (!messageId.test(pending.messageId) || !chatId.test(pending.chatId) ||
      typeof pending.receiptText !== 'string' || !pending.receiptText.startsWith(prefix)) {
    throw new Error('wechat_receipt_invalid_reference');
  }
  for (const wait of [0, 500, 1500]) {
    if (wait) await sleep(wait);
    try {
      if (await verify(run, pending)) return { messageId: pending.messageId, verified: true };
    } catch { /* Retry the read only. CLI errors can contain private data. */ }
  }
  throw Object.assign(new Error('wechat_receipt_readback_failed'), {
    messageId: pending.messageId, chatId: pending.chatId, receiptText: pending.receiptText,
  });
}
