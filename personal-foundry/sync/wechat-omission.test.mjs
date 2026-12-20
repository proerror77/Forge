import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  appendWechatReview, collectWechatReview, listPendingWechatReviews, persistWechatReviewQueue,
} from './wechat-action-review.mjs';

function dm(id, ...lines) {
  return { kind: 'wechat_thread', isGroup: false, title: '甲', _evidenceId: id,
    transcript: lines.map((line, i) => '[2026-05-01T10:' + (10 + i) + ':00Z] ' + line).join('\n') };
}

const ask = '甲: 记得明天把钥匙带给我';
const promise = '我: 我明晚会把照片发给你';
const choice = '甲: 你要订民宿还是酒店？';
const pick = '我: 我倾向第二个';
const invite = '甲: 周日一起打球吗？';
const time = '我: 下午三点行吗？';

test('二审在模型没有提案时独立补齐四类待核，换批重放只保留定位信息', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wx-omissions-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const chunk = [dm('a', ask, promise), dm('b', choice, pick, invite, time)];
  const out = { review: [] };
  appendWechatReview(out, chunk, collectWechatReview(chunk, []));
  assert.deepEqual(out.review.map(r => [r.kind, r.reason, r.evidenceId, r.sourceNos]), [
    ['tasks', 'unaccepted_request', 'a', [1]],
    ['commitments', 'promised_followup', 'a', [2]],
    ['decisions', 'tentative_selection', 'b', [1, 2]],
    ['events', 'proposed_slot', 'b', [3, 4]],
  ]);
  assert.deepEqual(await persistWechatReviewQueue(dir, out.review), { added: 4, duplicates: 0 });
  const singles = chunk.flatMap(x => collectWechatReview([x]));
  assert.deepEqual(await persistWechatReviewQueue(dir, singles), { added: 0, duplicates: 4 });
  const saved = await listPendingWechatReviews(dir);
  assert.equal(saved.length, 4);
  assert.ok(saved.every(r => r.origin === 'source' && !r.startAt && !r.endAt));
  assert.doesNotMatch(JSON.stringify(saved), /民宿|照片|钥匙|打球/);
});

test('缺少直接对话、相邻回复或同一段内的短时间上下文，不拼接孤立答复', () => {
  for (const [left, right] of [[choice, pick], [invite, time]]) {
    const pair = dm('a', left, right);
    for (const chunk of [
      [dm('a', left), dm('b', right)], [dm('a', left, '我: 好', right)],
      [dm('a', left, '> 引用', right)], [dm('a', left, right.replace('我:', '甲:'))],
      [dm('a', left.replace('甲:', '乙:'), right)], [{ ...pair, isGroup: true }],
      [{ ...pair, transcript: pair.transcript.replace('10:11:', '11:11:') }],
      [{ ...pair, transcript: pair.transcript.replace('10:11:', '10:09:') }],
    ]) assert.deepEqual(collectWechatReview(chunk), []);
  }
});

test('二审忽略已完成、转述、否定、工作、反向请求、疑问承诺及无依据的回复', () => {
  for (const line of [
    '我: 我明晚会把照片发给你吗？', '我: 我明晚不会把照片发给你',
    '甲: 我明晚会把照片发给你', '我: 记得明天把钥匙带给我',
    '我: 我已经把照片发给你了', '我: 我明晚会把客户的照片发给你',
    '我: 她说我明晚会把照片发给你', '我: 明天我会把工作文件发给你',
    '甲: 记得明天把合同带给我', '甲: 不用记得明天把钥匙带给我',
    '甲: 记得明天把钥匙带给他', '我: 我倾向第二个', '我: 下午三点行吗？',
  ]) assert.deepEqual(collectWechatReview([dm('x', line)]), []);
  assert.deepEqual(collectWechatReview([dm('x', ask, '甲: 算了', promise, '甲: 不用了')]), []);
  assert.deepEqual(collectWechatReview([dm('x', ask, '我: 我已经带了')]), []);
  assert.deepEqual(collectWechatReview([dm('x', '甲: 周日一起打球吗？', '我: 下午三点不行')]), []);
  assert.deepEqual(collectWechatReview([dm('x', '甲: 帮我寄一下材料')]).map(x => x.sourceNos), [[1]]);
});
