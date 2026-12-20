import test from 'node:test';
import assert from 'node:assert/strict';
import { planWechatPeer, validateWechatExtraction } from './sync-personal-life.mjs';

const thread = { kind: 'wechat_thread', title: '联系人', sessionKey: 'wxid_abc', isGroup: false,
  _evidenceId: 'e', _interactionId: 'i', _contactIdentityId: 'c',
  transcript: '[2026-12-18T10:00:00+08:00] 我: 我们是朋友' };
const person = { id: 'p', isSelf: false, name: '已核实' };
const identity = { id: 'c', platform: 'wechat', accountScope: 'personal_wechat',
  externalId: thread.sessionKey, resolutionStatus: 'verified' };
const row = { name: '编造名称', summary: '编造摘要', key: 'peer', contactIdentityId: 'c',
  interactionId: 'foreign', sourceNos: [1], relationships: [{ sourceNos: [1],
    evidenceId: 'e', relationshipType: 'friend', basisKind: 'stated' }] };
const result = validateWechatExtraction({ people: [row], preferences: [], matters: [], tasks: [],
  commitments: [], events: [], decisions: [], audit: [[1, '事实', '关系']] }, [thread]);
const [peer] = result.batch.people;
test('微信人物来源绑定原会话，已验证人物无需重新写入', () => {
  assert.equal(peer.name, thread.title);
  assert.equal(peer.summary, undefined);
  assert.equal(peer.evidenceId, 'e');
  assert.equal(peer.interactionId, 'i');
  assert.equal(peer.relationships.length, 1);
  assert.deepEqual(planWechatPeer(peer, thread), { name: '联系人' });
  assert.deepEqual(planWechatPeer(peer, thread, person, [identity]),
    { name: '已核实', ref: { type: 'Person', id: 'p' } });
});
test('拒绝错误来源、不可信标题和无效身份，不以模型名称回退', () => {
  for (const change of [{ title: '我' }, { title: 'sonic' }, { title: ' ' }, { title: thread.sessionKey },
    { title: 'Acme组织' }, { isGroup: true }, { _interactionId: 'x' }, { _evidenceId: 'x' }, { _contactIdentityId: 'x' }])
    assert.equal(planWechatPeer(peer, { ...thread, ...change }, null, [], ['ACME']), null);
  for (const change of [{ externalId: 'x' }, { id: 'x' }, { resolutionStatus: 'unresolved' }, { platform: 'email' }])
    assert.equal(planWechatPeer(peer, thread, person, [{ ...identity, ...change }]), null);
  for (const change of [{ isSelf: true }, { recordStatus: 'merged' }, { mergedIntoPersonId: 'q' }])
    assert.equal(planWechatPeer(peer, thread, { ...person, ...change }, [identity]), null);
});
