import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewWechatActions } from './wechat-action-review.mjs';

function segment(id, ...lines) {
  return { kind: 'wechat_thread', _evidenceId: id, transcript: lines.map((line, i) =>
    '[2026-05-01T09:' + (30 + i) + ':00Z] ' + line).join('\n') };
}

test('同段本人当天计划消解下午时段，引用编号跨段连续', () => {
  const plan = '我: 我今天想去健身房';
  const time = 'Sonic: 我应该是7点半到9点的课，之前还要热身';
  assert.deepEqual(reviewWechatActions([segment('a', '我: 早'), segment('b', plan, '甲: 几点？', time)]), [{
    kind: 'events', evidenceId: 'b', sourceNos: [2, 4], reason: 'tentative_class_window',
    startAt: '2026-05-01T19:30:00+08:00', endAt: '2026-05-01T21:00:00+08:00',
  }]);
  assert.deepEqual(reviewWechatActions([segment('a', plan), segment('b', time)]), []);
  const ambiguous = segment('c', plan, time);
  ambiguous.transcript = ambiguous.transcript.replaceAll('09:', '01:');
  const [lead] = reviewWechatActions([ambiguous]);
  assert.equal(lead.reason, 'tentative_class_window');
  assert.equal(lead.startAt, undefined);
});

test('同一联系人提出持续边界并由本人回应，只作为承诺线索', () => {
  const note = '甲: 不要再提我的收入';
  const ack = '我: 好的 \u0008';
  assert.deepEqual(reviewWechatActions([segment('a', note, '甲: 这让我有压力', ack)]), [{
    kind: 'commitments', evidenceId: 'a', sourceNos: [1, 3], reason: 'boundary_acknowledgment',
  }]);
  for (const other of ['我: 嗯', '乙: 你在吗', '甲: 另外明天一起吃饭']) {
    assert.deepEqual(reviewWechatActions([segment('a', note, other, ack)]), []);
  }
  assert.deepEqual(reviewWechatActions([segment('x', note), segment('y', ack)]), []);
  assert.deepEqual(reviewWechatActions([{ ...segment('g', note, ack), isGroup: true }]), []);
});

test('工作、缺时间、未接受的请求、交付不明均只保留定位信息', () => {
  const leads = reviewWechatActions([segment('c', '我: I have another meeting at 14:30',
    '我: 我等一下要去跑步', '甲: 看完说明跟我说', '我: 下次我會幫你處理好')]);
  assert.deepEqual(leads.map(x => x.reason), [
    'work_meeting', 'activity_without_time', 'unaccepted_request', 'unclear_deliverable',
  ]);
  for (const [i, row] of leads.entries()) {
    assert.deepEqual(Object.keys(row).sort(), ['evidenceId', 'kind', 'reason', 'sourceNos']);
    assert.deepEqual(row.sourceNos, [i + 1]);
  }
});

test('不把对方自己的安排、转述、无关回应、假设和未定论混作线索', () => {
  assert.deepEqual(reviewWechatActions([segment('a', '甲: I got a meeting at 1100',
    '甲: 我等下去健身', '我: 他说明天，下次我帮你弄好', '我: 好的',
    '我: 如果你愿意，下次我直接帮你弄好', '我: 我还没决定', '我: 我等下去游泳？',
    '我: 听完语音跟我说', '我: 我今天想去训练', '甲: 我应该是7点到8点的课')]), []);
});
