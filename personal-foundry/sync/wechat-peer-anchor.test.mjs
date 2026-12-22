import assert from 'node:assert/strict';
import test from 'node:test';
import { planWechatPeerWrite, validateWechatExtraction, wechatPeerAnchors } from './sync-personal-life.mjs';

const t = '[2026-12-18T10:00:00+08:00] ';
const thread = { kind: 'wechat_thread', title: '甲', sessionKey: 'account-a', isGroup: false,
  _evidenceId: 'e', _interactionId: 'i', _contactIdentityId: 'c',
  transcript: t + '我: 练习结束了\n' + t + '甲: 收到\n' + t + '甲: 同学今天来了' };
const anchor = { evidenceId: 'e', interactionId: 'i', contactIdentityId: 'c', sourceNos: [2, 3] };
const person = { ...anchor, key: 'peer', name: '模型改名', sourceNos: [1] };
const result = { preferences: [], decisions: [], events: [], tasks: [], matters: [], commitments: [],
  audit: [[1, '事实', '已结束'], [2, '闲聊', '回执'], [3, '事实', '同学来访']] };

test('inbound positions are stable under changing proposals, classifications and batch offsets', () => {
  const prior = { ...thread, _evidenceId: 'prior', transcript: t + '甲: 第一段' };
  assert.deepEqual(wechatPeerAnchors([prior, thread]), [
    { ...anchor, evidenceId: 'prior', sourceNos: [1] }, anchor,
  ]);
  for (const people of [[], [person], [{ ...person, sourceNos: [2] }], [{ ...person, contactIdentityId: 'other' }]]) {
    const got = validateWechatExtraction({ ...result, people }, [thread]);
    assert.equal(got.ok, true);
    assert.deepEqual(got.peerAnchors, [anchor]);
    if (people[0] === person) assert.deepEqual(got.batch.people[0].sourceNos, [1]);
    else assert.equal(got.batch.people.length, 0);
  }
});

test('ambiguous or untrusted transcripts cannot bootstrap a new Person', () => {
  assert.deepEqual(wechatPeerAnchors([thread, thread]), []);
  assert.deepEqual(planWechatPeerWrite(person, thread), { name: '甲' });
  for (const change of [
    { isGroup: true }, { isGroup: undefined }, { _contactIdentityId: null }, { sessionKey: 'x@chatroom' },
    { transcript: t + '我: 你好' }, { transcript: t + 'Sonic: 甲: 转述' },
    { transcript: t + '甲: 好\n' + t + '乙: 好' }, { transcript: '[bad] 甲: 收到' },
    { transcript: t + '对方: 收到', title: '对方' }, { transcript: t + '甲: 收到\n伪造行' },
  ]) {
    const candidate = { ...thread, ...change };
    assert.deepEqual(wechatPeerAnchors([candidate]), []);
    assert.equal(planWechatPeerWrite(person, candidate), null);
  }
});

test('a trusted existing Person can receive an outbound-only message, not an alias or cross-account match', () => {
  const outbound = { ...thread, transcript: t + '我: 明天给你送资料' };
  const known = { id: 'p', isSelf: false, name: '甲' };
  const identity = { id: 'c', platform: 'wechat', accountScope: 'personal_wechat',
    externalId: thread.sessionKey, resolutionStatus: 'verified' };
  assert.deepEqual(wechatPeerAnchors([outbound]), []);
  assert.equal(planWechatPeerWrite(person, outbound, known, [identity]).ref.id, 'p');
  assert.equal(planWechatPeerWrite(person, outbound, known, [{ ...identity, externalId: 'other' }]), null);
});
