import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { extractPersonalChunk } from './sync-personal-life.mjs';
import { appendWechatReview, collectWechatReview, persistWechatReviewQueue } from './wechat-action-review.mjs';

const dm = (id, ...rows) => ({ kind: 'wechat_thread', isGroup: false, title: '甲', _evidenceId: id,
  _interactionId: 'i', _contactIdentityId: 'c', transcript: rows.map((text, i) =>
    '[2026-05-01T08:0' + i + ':00+08:00] ' + text).join('\n') });

test('未提供模型提案也保留延后协助、应允的联络请求和未定陪同，只引用有行动内容的行', async t => {
  const chunk = [dm('a', '我: 我先去吃饭。我晚点忙完，再帮你查一下'),
    dm('b', '甲: 联系一下小陈', '甲: 你哥哥平时不接电话', '我: 好的', '我: 你们可能得陪我去医院 我还不确定')];
  const out = { review: [] };
  appendWechatReview(out, chunk, collectWechatReview(chunk, []));
  assert.deepEqual(out.review.map(x => [x.kind, x.evidenceId, x.sourceNos]), [
    ['commitments', 'a', [1]], ['tasks', 'b', [1]], ['events', 'b', [4]],
  ]);
  const dir = await mkdtemp(join(tmpdir(), 'wx-recall-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal((await persistWechatReviewQueue(dir, out.review)).added, 3);
  assert.equal(collectWechatReview([dm('a', '甲: 找舅舅', '我: 明白了')]).length, 1);
  assert.equal(collectWechatReview([dm('a', '我: 等一下我帮你看看')]).length, 1);
});

test('不得将找物、旁人承诺、假设、商务事项和已完成行为混入待核', () => {
  for (const text of ['我: 我等下不帮你查了', '我: 如果有空，我晚点帮你看看', '我: 他说等一下我帮你看看',
    '我: 我晚点帮你看看合同', '我: 我刚帮你看完了', '我: 我等一下帮你查一下吗？',
    '甲: 我等下帮你看看', '甲: 你要陪我去医院', '我: 你们不用陪我去了', '我: 你们可能要陪我去客户公司',
    '我: 我们昨天陪我去旅行', '我: 你们可能要陪我去不了', '我: 他问你要陪我去吗']) {
    assert.deepEqual(collectWechatReview([dm('a', text)]), [], text);
  }
  const ask = '甲: 找妈妈', yes = '我: 好的';
  for (const chunk of [[dm('a', '甲: 找钥匙', yes)], [dm('a', ask, '甲: 先去吃饭', yes)],
    [dm('a', ask, '甲: 算了', yes)], [dm('a', ask, '我: 不好')], [dm('a', ask), dm('b', yes)],
    [dm('a', ask, '甲: 好的')], [dm('a', ask, '乙: 不看手机', yes)],
    [{ ...dm('a', ask, yes), transcript: dm('a', ask, yes).transcript.replace('08:01:', '09:01:') }]]) {
    assert.deepEqual(collectWechatReview(chunk), []);
  }
});

test('发言人冲突时未绑定的行动与模型提案一并拒绝，其他段编号不受影响', async () => {
  const action = '我: 我决定明天去爬山';
  const chunk = [dm('a', '乙: 晚上好', action), dm('b', action)];
  const result = await extractPersonalChunk({}, chunk, {}, async (_, __, receipt) => {
    receipt({ id: 'fixture' });
    return { people: [], matters: [], preferences: [], tasks: [], decisions: [], events: [], commitments: [],
      audit: [[1, '闲聊', '寒暄'], [2, '决定', '计划'], [3, '决定', '计划']] };
  });
  assert.deepEqual(result.review.map(x => [x.evidenceId, x.sourceNos]), [['b', [3]]]);
});
