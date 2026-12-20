import assert from 'node:assert/strict';
import test from 'node:test';
import { validateWechatExtraction } from './sync-personal-life.mjs';

function check(text, label, extra = {}) {
  return validateWechatExtraction({
    people: [], matters: [], preferences: [], decisions: [], commitments: [], tasks: [], events: [],
    audit: [[1, label, '摘要']], ...extra,
  }, [{ kind: 'wechat_thread', _evidenceId: 'e', _interactionId: 'i', _contactIdentityId: 'c',
    transcript: '[2026-12-14T11:00:00+08:00] 我: ' + text }]);
}

test('direct observations, emotional reactions, stable tastes and fragments keep separate labels', () => {
  for (const [text, expected] of [
    ['昨天我到图书馆借书', '事实'], ['I just reached the station.', '事实'],
    ['太好了', '闲聊'], ['看着很有趣', '闲聊'], ['哈哈哈', '闲聊'], ['[微笑][微笑]', '闲聊'],
    ['网球我喜欢的', '偏好'], ['我最近一次去过那间店了', '事实'],
    ['除非天气转好', '不确定'], ['我还没决定', '不确定'], ['咖啡馆', '不确定'],
    ['Okay 1630', '不确定'], ['明天带书吗？', '不确定'],
  ]) {
    for (const label of ['事实', '闲聊', '偏好', '不确定', '决定']) {
      const result = check(text, label);
      assert.equal(result.auditRows[0].category, expected, text);
      assert.equal(result.auditRows[0].rawCategory, label);
      assert.deepEqual(result.batch.decisions, []);
    }
  }
});

test('a display label cannot authorize a rejected source or revoke a validated identity', () => {
  const person = { key: 'peer', contactIdentityId: 'c', sourceNos: [1] };
  for (const label of ['闲聊', '不确定', '承诺']) {
    const result = check('我昨晚到了车站', label, { people: [person] });
    assert.equal(result.auditRows[0].category, '事实');
    assert.equal(result.held[0].reason, 'weak_source');
    assert.deepEqual(result.batch.people, []);
  }
  const result = check('我们是朋友呀', '事实', { people: [person] });
  assert.equal(result.auditRows[0].category, '闲聊');
  assert.equal(result.batch.people.length, 1);
  const pref = { evidenceId: 'e', subjectKey: 'tennis', sourceNos: [1], polarity: 'like' };
  assert.deepEqual(check('网球我喜欢的', '事实', { preferences: [pref] }).batch.preferences, []);
});

test('short answers, person and time words cannot override context without an independent cue', () => {
  for (const text of ['我也这么认为', '这周总算轮到你', '我去车站', 'This is wild', '明天再聊', '在这', '我在一楼🌟']) {
    for (const label of ['事实', '闲聊', '不确定']) {
      const result = check(text, label);
      assert.equal(result.auditRows[0].category, label, text);
    }
  }
});

test('casual questions stay separate from logistics without authorizing weak sources', () => {
  for (const text of ['最近怎麼樣？', '你还好吗？', 'How are you?']) {
    const result = check(text, '事实', { people: [{ key: 'p', contactIdentityId: 'c', sourceNos: [1] }] });
    assert.equal(result.auditRows[0].category, '闲聊', text);
    assert.equal(result.held[0].reason, 'weak_source');
    assert.deepEqual(result.batch.people, []);
  }
  assert.equal(check('你也这样想吗？', '闲聊').auditRows[0].category, '闲聊');
  assert.equal(check('明天几点来？', '闲聊').auditRows[0].category, '不确定');
});
