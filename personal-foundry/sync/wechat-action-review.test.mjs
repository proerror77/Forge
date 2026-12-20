import test from 'node:test';
import assert from 'node:assert/strict';
import { extractPersonalChunk } from './sync-personal-life.mjs';
import { reviewWechatActions, collectWechatReview, appendWechatReview } from './wechat-action-review.mjs';

function segment(id, ...lines) {
  return { kind: 'wechat_thread', _evidenceId: id, isGroup: false, transcript: lines.map((line, i) =>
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

test('模型和原文线索分开，回执使用段内序号，只记录工作排除数', async () => {
  const chunk = [segment('a', '我: I got another meeting at 1500'),
    segment('b', '甲: 不要再聊我的家庭', '我: 好的', '我: 我今天想去游泳', '我: 我可能是7点到8点的课')];
  chunk.forEach(o => { o._interactionId = 'day'; });
  const item = { kind: 'commitments', reason: 'accepted_boundary', evidenceId: 'b', sourceNos: [2, 3] };
  const empty = { people: [], preferences: [], matters: [], decisions: [], commitments: [], events: [], tasks: [] };
  const got = await extractPersonalChunk({}, chunk, {}, async (_, __, receipt) => {
    receipt({ id: 'test' });
    return { ...empty, audit: Array.from({ length: 5 }, (_, i) => [i + 1, '事实', '描述']),
      review: [item, { ...item, sourceNos: [3, 2] }, { ...item, evidenceId: 'a' },
        { ...item, sourceNos: [3] }, { ...item, sourceNos: [1, 2, 3] }, { ...item, title: '随意文本' },
        { kind: 'events', reason: 'missing_time', evidenceId: 'a', sourceNos: [1] }] };
  });
  assert.equal(got.ok, true);
  assert.deepEqual(got.confirmed, ['a', 'b']);
  assert.deepEqual(got.batch, empty);
  assert.deepEqual(got.review.filter(r => r.origin === 'model'), [{ ...item, origin: 'model' }]);
  const out = { review: [], excludedWorkMeetings: 0 };
  appendWechatReview(out, chunk, got.review);
  assert.equal(out.excludedWorkMeetings, 1);
  assert.deepEqual(out.review.map(r => [r.origin, r.evidenceId, r.sourceNos]),
    [['source', 'b', [1, 2]], ['source', 'b', [3, 4]], ['model', 'b', [1, 2]]]);
  assert.equal(out.review[1].startAt, '2026-05-01T19:00:00+08:00');
  assert.equal(out.review[1].endAt, '2026-05-01T20:00:00+08:00');
  assert.doesNotMatch(JSON.stringify(out), /随意文本|家庭|meeting|游泳/);
});

test('群聊、转述、他人活动和非白名单字段均不能混入待核记录', () => {
  const chunk = [segment('a', '我: 我想去旅行', '甲: 我想去旅行', '我: 他说明天出发'),
    { ...segment('b', '我: 我想去旅行'), isGroup: true }];
  const ok = { kind: 'events', reason: 'missing_time', evidenceId: 'a', sourceNos: [1] };
  const bad = [{ kind: 'tasks' }, { reason: '正文' }, { sourceNos: [0] }, { sourceNos: ['1'] },
    { sourceNos: [1, 1] }, { sourceNos: [] }, { sourceNos: [2] }, { sourceNos: [3] },
    { sourceNos: [4], evidenceId: 'b' }, { sourceNos: [5] }, { startAt: '2026-05-01' }];
  assert.deepEqual(collectWechatReview(chunk, [ok, null, ...bad.map(row => ({ ...ok, ...row }))]),
    [{ ...ok, origin: 'model' }]);
  assert.deepEqual(collectWechatReview(chunk, 'no'), []);
});

test('跨行线索保留双方依据，不能单凭一条短回复指派任务', () => {
  const samples = [
    ['peer_reminder_reply', ['我: 下回出发,请提醒我', '甲: 嗯']],
    ['discussion_proposal', ['甲: 能换个地方吗', '我: 我们下次一起商量']],
    ['call_time_unconfirmed', ['我: Maybe call at 1300', '甲: I have an appointment at 1pm', '我: OK 1345']],
    ['shared_day_without_time', ['甲: 期待星期五', '我: 我也是', '我: 周五就有空了']],
  ];
  for (const [reason, lines] of samples) {
    const actual = reviewWechatActions([segment('x', ...lines)]);
    assert.equal(actual.length, 1);
    assert.equal(actual[0].reason, reason);
    assert.deepEqual(actual[0].sourceNos, lines.map((_, i) => i + 1));
    assert.equal(actual[0].startAt, undefined);
    assert.deepEqual(reviewWechatActions([segment('x', ...lines.slice(0, -1)), segment('y', lines.at(-1))]), []);
    assert.deepEqual(reviewWechatActions([{ ...segment('g', ...lines), isGroup: true }]), []);
  }
});

test('对方取消或预订仅留线索，不推断本人责任、具体目标或时间', () => {
  const r = reviewWechatActions([segment('x', '甲: 航班已取消。', '甲: 旅舍预订好了')]);
  assert.deepEqual(r.map(x => x.reason), ['peer_cancellation_unmatched', 'peer_booking_unspecified']);
  assert.ok(r.every(x => x.kind === 'events' && !x.startAt));
  assert.deepEqual(reviewWechatActions([segment('z', '甲: 机票取消失败', '甲: 客房没订好了',
    '甲: 机票取消了吗', '我: 航班取消了', '甲: 如果订好了', '甲: 嗯', '我: 这次不去',
    '我: Call at 1300', '甲: I have dinner at 8pm', '我: Okay 1400',
    '甲: 期待星期三', '我: Me too', '我: 周四有空')]), []);
});

test('接送和时间变动仅在各自证据内合并，重复推辞不等于取消', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { persistWechatReviewQueue, listPendingWechatReviews } = await import('./wechat-action-review.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'wx-review-travel-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const chunk = [
    segment('a', '我: 周六我打算去接一下同学', '我: 我去车站，来回需要一小时'),
    segment('b', '我: 能请个假吗？', '我: 大概13:00到14:30，我得请假', '甲: 我不去了', '我: 好', '甲: 不去'),
  ];
  const out = { review: [] };
  appendWechatReview(out, chunk, collectWechatReview(chunk, []));
  assert.deepEqual(out.review.map(r => [r.evidenceId, r.reason, r.sourceNos]), [
    ['a', 'transport_plan_unconfirmed', [1, 2]], ['b', 'absence_time_unclear', [1, 2]],
    ['b', 'peer_attendance_unclear', [3, 5]],
  ]);
  assert.ok(out.review.every(r => r.kind === 'events' && !r.startAt && !r.endAt));
  await persistWechatReviewQueue(dir, out.review);
  await persistWechatReviewQueue(dir, out.review);
  assert.equal((await listPendingWechatReviews(dir)).length, 3);
});

test('不把单次拒绝、其他人、转述、工作、跨段和假设当作本人行程', () => {
  for (const lines of [
    ['甲: 我不去了'], ['甲: 我不去了', '乙: 不去'], ['我: 不去', '我: 不去了'],
    ['我: 如果明天我去接人', '我: 我去车站'], ['我: 明天我去接客户', '我: 公司安排车站接送'],
    ['甲: 明天我去接朋友', '甲: 我去车站'], ['我: 明天我去接电话', '我: 车站'],
    ['我: 她说明天我去接她', '我: 我去机场'], ['我: 大概五点开会，我先请假'],
    ['我: 如果大概七点到，13:00到15:00不用请假'],
  ]) assert.deepEqual(reviewWechatActions([segment('x', ...lines)]), []);
  assert.deepEqual(reviewWechatActions([segment('a', '甲: 不去了'), segment('b', '甲: 不去')]), []);
});
