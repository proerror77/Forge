import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  appendWechatReview, collectWechatReview, listPendingWechatReviews, persistWechatReviewQueue,
} from './wechat-action-review.mjs';

const dm = (id, ...lines) => ({
  kind: 'wechat_thread', _evidenceId: id, isGroup: false,
  transcript: lines.map((line, i) => '[2026-05-01T10:' + (10 + i) + ':00Z] ' + line).join('\n'),
});
const offer = '我: 需不需要我去接你？';
const detail = '我: 麻烦告诉我你的车次号';
const first = dm('a', '甲: 帮我寄一下材料', '我: 还要签一下表格');
const second = dm('b', offer, detail, '我: 要是方便，我们一起喝茶也行');

test('每行扫描并独立补齐出行请求，换批仍定位相同的待核记录', async t => {
  const state = await mkdtemp(join(tmpdir(), 'wechat-sweep-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const out = { review: [] };
  appendWechatReview(out, [first, second], collectWechatReview([first, second]));
  assert.deepEqual(out.review.map(r => [r.evidenceId, r.sourceNos, r.reason]), [
    ['a', [1], 'unaccepted_request'], ['a', [2], 'unresolved_obligation'],
    ['b', [1, 2], 'transport_offer'], ['b', [3], 'shared_proposal'],
  ]);
  assert.deepEqual(await persistWechatReviewQueue(state, out.review), { added: 4, duplicates: 0 });
  const singles = [second, first].flatMap(obs => collectWechatReview([obs], []));
  assert.deepEqual(await persistWechatReviewQueue(state, singles), { added: 0, duplicates: 4 });
  const saved = await listPendingWechatReviews(state);
  assert.equal(saved.length, 4);
  for (const record of saved) assert.deepEqual(Object.keys(record).sort(),
    ['createdAt', 'evidenceId', 'id', 'kind', 'origin', 'reason', 'sourceNos']);
});

test('出行线索不跨证据、无效行、对话方、时间间隔或无关号码', () => {
  for (const chunk of [
    [dm('a', offer), dm('b', detail)], [dm('a', offer, '甲: 好', detail)],
    [dm('a', offer, '> 引用', detail)], [dm('a', offer, '我: 你发给我你的手机号')],
    [{ ...second, transcript: dm('b', offer, detail).transcript.replace('10:11:', '11:11:') }],
  ]) assert.deepEqual(collectWechatReview(chunk).map(r => r.sourceNos), [[1]]);
  assert.deepEqual(collectWechatReview([dm('x', detail)]), []);
});

test('忽略已完成、取消、转述、群聊及没有主体的旁人计划', () => {
  assert.deepEqual(collectWechatReview([
    { ...second, isGroup: true },
    dm('a', '甲: 我需要续费', '我: 昨天我需要付款，已经付了', '我: 不需要我去接你',
      '我: 同事说我去接你吗？', '我: 客户问我要不要一起吃饭？', '我: 昨天我们一起吃饭了吗？'),
  ]), []);
});

test('模型提案须含请求、交付或过往活动依据，不能夹带无关行', () => {
  const chunk = [dm('e', '我: 最近休息得不错', '我: 我愿意支持你的想法', '我: 我需要续费',
    '我: 上周我去爬山了', '甲: 请你帮我订一张车票', '我: 好的', '我: 我明天打算去爬山')];
  const proposal = (kind, reason, ...sourceNos) => ({ kind, reason, evidenceId: 'e', sourceNos });
  const got = collectWechatReview(chunk, [
    proposal('events', 'past_activity', 1), proposal('commitments', 'unclear_delivery', 2),
    proposal('tasks', 'pending_request', 2, 3), proposal('tasks', 'pending_request', 3),
    proposal('events', 'past_activity', 4), proposal('tasks', 'pending_request', 5, 6),
    proposal('events', 'past_activity', 7),
  ]);
  assert.deepEqual(got.filter(r => r.origin === 'model').map(r => r.sourceNos), [[3], [4], [5, 6]]);
});
