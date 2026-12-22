import assert from 'node:assert/strict';
import test from 'node:test';
import { validateWechatExtraction } from './sync-personal-life.mjs';

function check(kind, text, expected, props = {}, speaker = '我') {
  const at = '2026-12-18T10:30:00+08:00';
  const label = { events: '活动', commitments: '承诺', tasks: '待办' }[kind];
  const proposal = { sourceNos: [1], evidenceId: 'e',
    ...(kind === 'tasks' ? { actionQuote: text, sourceTimestamp: at } : {}), ...props };
  const promise = kind === 'commitments';
  if (promise) proposal.counterpartyPersonKey = 'peer';
  const result = validateWechatExtraction({
    audit: [[1, label, '模型断言'], [2, '事实', '清单']],
    people: promise ? [{ key: 'peer', contactIdentityId: 'c', sourceNos: [2] }] : [], preferences: [], matters: [], decisions: [],
    commitments: [], events: [], tasks: [], [kind]: [proposal],
  }, [{ kind: 'wechat_thread', _contactIdentityId: 'c', _evidenceId: 'e', _interactionId: 'i',
    transcript: `[${at}] ${speaker}: ${text}\n[${at}] 甲: 文件清单在这里` }], { existingActiveEvents: [{ id: 'evt' }] });
  if (promise && !expected) assert.equal(result.held[0].reason, 'ungrounded_action');
  // The fixture deliberately lacks target details. Distinguish passing the
  // language check from permission to mutate an existing calendar entry.
  if (kind === 'events' && props.operation) {
    assert.equal(result.batch.events.length, 0);
    assert.equal(result.held[0].reason, expected ? 'unverified_event_target' : 'ungrounded_action', text);
    return;
  }
  assert.equal(result.batch[kind].length, Number(expected), text);
  assert.equal(result.auditRows[0].reason === 'grounded_action', expected, text);
}

test('a matched event is never enough to authorize an unconfirmed cancellation', () => {
  const cancel = { operation: 'cancel', matchedExistingEventId: 'evt' };
  for (const text of [
    '别取消了', '取消了又恢复了', '禁止取消明天的课', '不能取消', '无法取消', '取消失败', '我打算取消明天的课', '我试着取消了但失败了',
    '我取消明天的课还没成功', '明天的课尚未确定是否取消', '课程取消申请已提交', '明天的课取消了吧',
    '我没取消明天的课', '我取消不了明天的课', '我不取消了', 'I cannot cancel it.', "I didn't cancel it.",
    'I will cancel tomorrow.', 'It was almost cancelled.', 'Cancellation failed.', 'It is not cancelled.',
    'I tried to cancel it.', 'I cancelled it but it failed.',
  ]) check('events', text, false, cancel);
  for (const text of ['我已取消明天的课', '课程已经取消了', '明天的课取消了', 'I cancelled it.', 'The class was canceled.'])
    check('events', text, true, cancel);
});

test('reschedules and appointments require confirmation and a time', () => {
  const move = { operation: 'reschedule', matchedExistingEventId: 'evt' };
  for (const text of ['我考虑改期到明天', '改期到明天尚未确定', '我不能改到明天', '我们改到明天吧',
    '我想改到明天', '我改到明天失败了', 'I plan to reschedule to tomorrow.', "We couldn't reschedule to tomorrow.",
    'Tomorrow has yet to be rescheduled.', 'It was tentatively rescheduled to tomorrow.'])
    check('events', text, false, move);
  for (const text of ['我们已经改到周一', '课程已改期至明天', 'I rescheduled it to Friday.'])
    check('events', text, true, move);
  for (const text of ['尚未确定明天上课', '明天尚未确认', '明天七点车站不碰头', '明天七点车站碰头吧', '明天七点车站碰头可以吗',
    '我打算明天七点车站碰头', 'Tomorrow is not confirmed.', "We haven't booked dinner tomorrow."])
    check('events', text, false);
  check('events', '明天七点车站碰头', true);
});

test('a reminder aside does not override a genuine obligation or become its own action', () => {
  for (const text of ['我明天要去换证', '我必须取药，记得提醒我', '我明天要去換證'])
    check('tasks', text, true);
  for (const actionQuote of ['我', '我必须', '药。', '明天'])
    check('tasks', '我明天必须取药。', false, { actionQuote });
  check('tasks', '我必须取药，记得提醒我', true, { actionQuote: '取药' });
  check('tasks', '我必须取药，记得提醒我', false, { actionQuote: '记得提醒我' });
  for (const text of ['记得提醒我', '我明天要你去换证', '我明天要去换证吗', '我明天要去换证，帮我预约'])
    check('tasks', text, false);
});

test('incoming commitments must be made to the owner', () => {
  for (const text of ['我答应帮他取药', '我保证帮你弟弟取药', '我承诺给她寄资料', '我会帮你朋友提交资料',
    'I promise to help him.', 'I promise to help your sister.', 'I promise to help him, you know.'])
    check('commitments', text, false, { direction: 'to_self' }, '甲');
  for (const text of ['我答应帮你取药', '我保证明天给你寄资料', 'I promise to help you.'])
    check('commitments', text, true, { direction: 'to_self' }, '甲');
});
