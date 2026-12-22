import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildConversationSummarySeed,
  buildIntakePayload,
  matchFoundryEntity,
} from './collect-comm-intake.mjs';

test('matchFoundryEntity refuses to auto-bind intermediary person or churned org via person_unique_org / entity_resolution_person', () => {
  const changshaOrg = {
    ref: { type: 'Organization', id: 'org-acc_changsha' },
    properties: { id: 'org-acc_changsha', name: '长沙烟火工厂', orgRole: 'client', customerStatus: 'churned' },
  };
  const activeOrg = {
    ref: { type: 'Organization', id: 'org-acc_active' },
    properties: { id: 'org-acc_active', name: '星辰科技', orgRole: 'prospect', customerStatus: 'active' },
  };
  const huIntermediary = {
    ref: { type: 'Person', id: 'person-con_hu' },
    properties: { id: 'person-con_hu', name: '胡子劲', roleTitle: '中间人/介绍人' },
  };
  const churnedContact = {
    ref: { type: 'Person', id: 'person-con_old' },
    properties: { id: 'person-con_old', name: '王五', roleTitle: '采购总监' },
  };
  const normalContact = {
    ref: { type: 'Person', id: 'person-con_active' },
    properties: { id: 'person-con_active', name: '李明', roleTitle: 'CTO' },
  };

  const context = {
    organizations: [changshaOrg, activeOrg],
    persons: [huIntermediary, churnedContact, normalContact],
    opportunities: [],
    personOrgIds: new Map([
      ['person-con_hu', ['org-acc_active']], // even if linked to an active org, intermediary must not auto-bind
      ['person-con_old', ['org-acc_changsha']], // non-intermediary linked only to churned org must not auto-bind
      ['person-con_active', ['org-acc_active']],
    ]),
    entityBindings: new Map([
      ['CrmPersonSource::feishu_im:ou_hu', { type: 'Person', id: 'person-con_hu' }],
      ['CrmPersonSource::feishu_im:ou_old', { type: 'Person', id: 'person-con_old' }],
    ]),
  };

  // Case 1: FDE group with intermediary 胡子劲 sending BP -> must NOT auto-bind to his historical org
  const fdeRes = matchFoundryEntity(
    {
      channel: 'feishu_im',
      isGroup: true,
      peerName: 'FDE✘project',
      peerIds: ['ou_hu'],
      partnerNames: ['胡子劲', '刘俊'],
      messages: [{ direction: 'inbound', sender: '胡子劲', text: '发一份 Jiezhao-BP(1).pdf，下周当面聊' }],
    },
    context,
  );
  assert.equal(fdeRes.matchedOrganization, null);

  // Case 2: Contact whose only org is churned -> must NOT auto-bind when org isn't mentioned
  const churnedRes = matchFoundryEntity(
    {
      channel: 'feishu_im',
      isGroup: false,
      peerName: '王五',
      peerIds: ['ou_old'],
      messages: [{ direction: 'inbound', sender: '王五', text: '聊一个全新的AI项目' }],
    },
    context,
  );
  assert.equal(churnedRes.matchedOrganization, null);

  // Case 3: Normal active client contact -> still binds via person_unique_org
  const normalRes = matchFoundryEntity(
    {
      channel: 'feishu_im',
      isGroup: false,
      peerName: '李明',
      peerIds: ['ou_active'],
      messages: [{ direction: 'inbound', sender: '李明', text: '下周看一下试点排期' }],
    },
    context,
  );
  assert.equal(normalRes.matchedOrganization?.ref?.id, 'org-acc_active');
});

test('buildConversationSummarySeed and buildIntakePayload preserve earlier request messages instead of slicing only last 2', () => {
  const messages = [
    { id: 'm1', occurredAt: '2026-12-22T05:30:01.000Z', direction: 'inbound', text: '可以把你们创始人的一页简历简介发我一下吗？' },
    { id: 'm2', occurredAt: '2026-12-22T05:30:10.000Z', direction: 'inbound', text: '我顺便也发你一份参考模板 ManDoNothing产品介绍.pptx' },
    { id: 'm3', occurredAt: '2026-12-22T05:30:20.000Z', direction: 'inbound', text: '收到看下' },
  ];
  const seed = buildConversationSummarySeed(messages, '孩子与笔记');
  assert.match(seed, /创始人的一页简历简介/);
  assert.match(seed, /ManDoNothing产品介绍\.pptx/);
  assert.match(seed, /收到看下/);

  const payload = buildIntakePayload(
    {
      channel: 'feishu_im',
      rawKey: 'feishu:oc_charles',
      peerName: '孩子与笔记',
      subject: '孩子与笔记',
      occurredAt: '2026-12-22T05:30:20.000Z',
      messages,
    },
    { matchedOrganization: null, matchedOpportunity: null },
    {
      relationshipClass: 'lead',
      sellerSide: true,
      actionableSales: false,
      confidence: 80,
      classifierMode: 'deterministic_rule',
      triageReason: 'test',
    },
  );
  assert.match(payload.input.topicSummary, /创始人的一页简历简介/);
  assert.match(payload.input.topicSummary, /ManDoNothing产品介绍\.pptx/);
  assert.equal(payload.input.collateralIntent, 'pitch_deck');

  // Even with > 6 messages, an earlier high-signal request is retained
  const longMsgs = [
    { id: 'l0', occurredAt: '2026-12-22T05:00:00.000Z', direction: 'inbound', text: '请发我创始人一页简历' },
    ...Array.from({ length: 7 }, (_, i) => ({
      id: `l${i + 1}`,
      occurredAt: `2026-12-22T05:0${i + 1}:00.000Z`,
      direction: 'inbound',
      text: `补充闲聊第 ${i + 1} 条`,
    })),
  ];
  const longSeed = buildConversationSummarySeed(longMsgs, '孩子与笔记');
  assert.match(longSeed, /创始人一页简历/);
  assert.match(longSeed, /补充闲聊第 7 条/);
});
