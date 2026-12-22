import assert from 'node:assert/strict';
import test from 'node:test';
import { appendWechatReview, collectWechatReview } from './wechat-action-review.mjs';

const dm = (id, ...lines) => ({
  kind: 'wechat_thread', _evidenceId: id, title: '甲', isGroup: false,
  transcript: lines.map((text, i) => '[2026-05-01T10:' + (10 + i) + ':00Z] ' + text).join('\n'),
});
const propose = (reason, ...sourceNos) => ({ kind: 'events', reason, evidenceId: 'a', sourceNos });

test('缺少单聊依据或发言方冲突时同时拒绝原文和模型线索，后段行号不变', () => {
  for (const first of [
    dm('a', '乙: 帮我订一张车票'),
    { ...dm('a', '甲: 帮我订一张车票'), isGroup: undefined },
    { ...dm('a', '甲: 帮我订一张车票'), isGroup: null },
  ]) {
    const chunk = [first, dm('b', '我: 我想去旅行')];
    const got = collectWechatReview(chunk, [
      { ...propose('pending_request', 1), kind: 'tasks' },
      { ...propose('missing_time', 2), evidenceId: 'b' },
    ]);
    assert.deepEqual(got.map(r => [r.evidenceId, r.sourceNos]), [['b', [2]]]);
    const out = { review: [], excludedWorkMeetings: 0 };
    appendWechatReview(out, chunk, got);
    assert.deepEqual(out.review[0].sourceNos, [1]);
  }
});

test('活动时间和选择须有本人依据，短答和无关引用不能凑成待核', () => {
  const chunk = [dm('a', '我: 啊', '甲: 我想去旅行', '我: 我想去旅行', '我: 明天三点', '我: 我还没选好哪种车票')];
  for (const reason of ['missing_time', 'tentative_time', 'unconfirmed_choice']) {
    assert.deepEqual(collectWechatReview(chunk, [
      propose(reason, 1), propose(reason, 1, 2), propose(reason, 1, 3), propose(reason, 4),
    ]), []);
  }
  assert.deepEqual(collectWechatReview(chunk, [
    propose('missing_time', 3), propose('tentative_time', 3, 4),
    { ...propose('unconfirmed_choice', 5), kind: 'decisions' },
  ]).map(r => r.sourceNos), [[3], [3, 4], [5]]);
});

test('不能把否定、假设、取消、未来计划或夹带短答列为本人过往活动', () => {
  for (const text of ['我今天没有去跑步', '我没有参加游泳', '没有去旅行', '我没去打球',
    '我沒去健身', '我明天去打拳', '我不去旅行', '我取消了爬山', '我明天可能去健身',
    'I never went hiking', '如果我去旅行']) {
    const chunk = [dm('a', '我: ' + text)];
    assert.deepEqual(collectWechatReview(chunk, [propose('past_activity', 1),
      propose('missing_time', 1), propose('tentative_time', 1)]).filter(r => r.reason === 'past_activity'), [], text);
  }
  const chunk = [dm('a', '我: 我昨天去游泳了', '我: 啊', '我: 我今天没有去跑步')];
  assert.deepEqual(collectWechatReview(chunk, [propose('past_activity', 1), propose('past_activity', 1, 2),
    propose('past_activity', 1, 3), propose('missing_time', 3), propose('tentative_time', 3)]).map(r => r.sourceNos), [[1]]);
});

test('同一请求人立即撤回时拦截原文及模型提案，不跨段撤销或猜测对方回复', () => {
  const ask = '甲: 帮我寄一下材料';
  const proposal = { ...propose('pending_request', 1), kind: 'tasks' };
  assert.deepEqual(collectWechatReview([dm('a', ask, '甲: 算了')], [proposal]), []);
  for (const chunk of [[dm('a', ask, '我: 算了')], [dm('a', ask), dm('b', '甲: 算了')]]) {
    assert.deepEqual(collectWechatReview(chunk, [proposal]).map(r => r.origin), ['source', 'model']);
  }
});
