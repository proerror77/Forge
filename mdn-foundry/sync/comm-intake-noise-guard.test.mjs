import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildIntakePlan,
  classifyConversationRules,
  evaluateLayer1PreFilter,
  evaluatePreEscalationNoiseGuard,
  resolveJevClassification,
} from './collect-comm-intake.mjs';

const EMPTY_GRAPH = {
  organizations: [],
  persons: [],
  opportunities: [],
  personOrgIds: new Map(),
  opportunityOrgIds: new Map(),
};

test('blocks pure emoji and short acknowledgements as archived_noise', () => {
  const shortCases = [
    {
      channel: 'wechat',
      rawKey: 'wx:mz_emoji',
      rawSourceRef: 'mz_emoji',
      peerName: 'MZ',
      occurredAt: '2026-12-08T01:00:00Z',
      messages: [{ id: 'm1', direction: 'inbound', text: '👌', occurredAt: '2026-12-08T01:00:00Z' }],
    },
    {
      channel: 'wechat',
      rawKey: 'wx:franziska_ack',
      rawSourceRef: 'franziska_ack',
      peerName: 'Franziska',
      occurredAt: '2026-12-08T01:05:00Z',
      messages: [{ id: 'm2', direction: 'inbound', text: '可以可以', occurredAt: '2026-12-08T01:05:00Z' }],
    },
    {
      channel: 'wechat',
      rawKey: 'wx:ack_haode',
      rawSourceRef: 'ack_haode',
      peerName: 'Alice',
      occurredAt: '2026-12-08T01:06:00Z',
      messages: [{ id: 'm3', direction: 'inbound', text: '好的，收到！', occurredAt: '2026-12-08T01:06:00Z' }],
    },
  ];

  for (const conv of shortCases) {
    const guard = evaluatePreEscalationNoiseGuard(conv);
    assert.equal(guard.isNoise, true, `Expected noise for ${conv.peerName}`);
    assert.equal(guard.triageState, 'archived_noise');
    assert.equal(guard.classification.sellerSide, false);
    assert.equal(guard.classification.actionableSales, false);

    const layer1 = evaluateLayer1PreFilter(conv);
    assert.equal(layer1.matched, true);
    assert.equal(layer1.skipByDefault, true);

    const ruleRes = classifyConversationRules(conv, {});
    assert.equal(ruleRes.sellerSide, false);
    assert.equal(ruleRes.triageState, 'archived_noise');

    const jevRes = resolveJevClassification(
      { conv, match: {} },
      { relChoice: 'lead', relConf: 0.97, sellerVal: 0.67, oppVal: 0.17, deliveryVal: 0.02 },
    );
    assert.equal(jevRes.sellerSide, false);
    assert.equal(jevRes.actionableSales, false);
    assert.equal(jevRes.triageState, 'archived_noise');
  }
});

test('blocks automated login / OTP / Passkey / verification emails as archived_noise', () => {
  const loginEmail = {
    channel: 'feishu_mail',
    rawKey: 'fmail:protocol_x_login',
    rawSourceRef: 'protocol_x_login',
    peerName: 'Protocol X 登录',
    subject: 'Protocol X 首次登录',
    occurredAt: '2026-12-08T02:00:00Z',
    messages: [
      {
        id: 'm-login-1',
        direction: 'inbound',
        text: '[主题] Protocol X 首次登录 在 Android 手机上打开下面的链接，然后创建 Passkey。链接 10 分钟内有效。',
        occurredAt: '2026-12-08T02:00:00Z',
      },
    ],
  };

  const guard = evaluatePreEscalationNoiseGuard(loginEmail);
  assert.equal(guard.isNoise, true);
  assert.equal(guard.triageState, 'archived_noise');
  assert.equal(guard.reasonCode, 'auth_login_verification_noise');
  assert.equal(guard.classification.relationshipClass, 'service');
  assert.equal(guard.classification.sellerSide, false);

  const layer1 = evaluateLayer1PreFilter(loginEmail);
  assert.equal(layer1.matched, true);
  assert.equal(layer1.skipByDefault, true);
});

test('blocks broadcast industry news digests and third-party developer Q&A groups as archived_noise', async () => {
  const newsDigest = {
    channel: 'wechat',
    rawKey: 'wx:lianshang_ai_group',
    rawSourceRef: 'lianshang_ai_group',
    peerName: '连尚AI孵化器-超级个体交流群',
    isGroup: true,
    occurredAt: '2026-12-08T03:00:00Z',
    messages: [
      {
        id: 'm-news-1',
        direction: 'inbound',
        text: '【AI 行业速览】12月3日 谷歌发布两款实时语音模型 Gemini 4 Live 与 Gemini 4 Live Translate，价格方案也有调整。',
        occurredAt: '2026-12-08T03:00:00Z',
      },
    ],
  };

  const devQaGroup = {
    channel: 'feishu_im',
    rawKey: 'fs:oc_feishu_dev_qa',
    rawSourceRef: 'oc_feishu_dev_qa',
    peerName: '飞书开发者互助交流群（刘隆钦）',
    subject: '飞书开发者互助交流群',
    isGroup: true,
    occurredAt: '2026-12-08T03:10:00Z',
    messages: [
      {
        id: 'm-dev-1',
        direction: 'inbound',
        text: '@开放平台智能助手 这不是java吗？？；@开放平台智能助手 你倒是提供一下GO SDK交流群链接啊',
        occurredAt: '2026-12-08T03:10:00Z',
      },
    ],
  };

  for (const conv of [newsDigest, devQaGroup]) {
    const guard = evaluatePreEscalationNoiseGuard(conv);
    assert.equal(guard.isNoise, true, `Expected noise for ${conv.peerName}`);
    assert.equal(guard.triageState, 'archived_noise');
    assert.equal(guard.classification.relationshipClass, 'service');
    assert.equal(guard.classification.sellerSide, false);
  }

  const plan = await buildIntakePlan({
    conversations: [newsDigest, devQaGroup],
    graph: EMPTY_GRAPH,
    includeNoise: false,
    classifier: 'rules',
  });
  assert.equal(plan.planned.length, 0, 'Noise broadcasts & third-party dev Q&A groups must not be planned');
  assert.equal(plan.skippedPreFilter.length, 2);
});

test('downgrades casual low-signal Jev chatter (opp < 0.25 && delivery < 0.20) with no commercial action to archived_noise', () => {
  const chiangChatter = {
    channel: 'wechat',
    rawKey: 'wx:chiang_chatter',
    rawSourceRef: 'chiang_chatter',
    peerName: 'Chiang',
    occurredAt: '2026-12-08T04:00:00Z',
    messages: [
      {
        id: 'm-ch-1',
        direction: 'inbound',
        text: '没什么新东西；我在听直播',
        occurredAt: '2026-12-08T04:00:00Z',
      },
    ],
  };

  const jevRes = resolveJevClassification(
    { conv: chiangChatter, match: {} },
    { relChoice: 'unknown', relConf: 0.44, sellerVal: 0.56, oppVal: 0.09, deliveryVal: 0.03 },
  );
  assert.equal(jevRes.sellerSide, false);
  assert.equal(jevRes.actionableSales, false);
  assert.equal(jevRes.triageState, 'archived_noise');
  assert.equal(jevRes.relationshipClass, 'personal');
});

test('preserves genuine commercial leads (Franziska, Walter, TableCheck, Lucy, 蒋臻) without false suppression', () => {
  const realCommercialCases = [
    {
      name: 'Franziska business intro discussion',
      conv: {
        channel: 'wechat',
        rawKey: 'wx:franziska_real',
        peerName: 'Franziska',
        messages: [
          {
            id: 'f1',
            direction: 'inbound',
            text: '我们这种都算定制系统的，这个要怎么去做通用的业务介绍？通用的话可能就是网站上面的',
          },
        ],
      },
      jev: { relChoice: 'lead', relConf: 0.99, sellerVal: 0.8, oppVal: 0.37, deliveryVal: 0.03 },
    },
    {
      name: 'Walter Ontology discussion (opp >= 0.25)',
      conv: {
        channel: 'wechat',
        rawKey: 'wx:walter_real',
        peerName: 'Walter',
        messages: [
          { id: 'w1', direction: 'inbound', text: 'Ontology就是在做这个层；收到 我学习一下 多谢分享' },
        ],
      },
      jev: { relChoice: 'lead', relConf: 1.0, sellerVal: 0.5, oppVal: 0.26, deliveryVal: 0.02 },
    },
    {
      name: 'TableCheck pilot email',
      conv: {
        channel: 'feishu_mail',
        rawKey: 'fmail:tablecheck',
        peerName: 'Steven',
        subject: 'Re: Request for TableCheck Availability v1 access for EIGOS — Shanghai read-only pilot',
        messages: [
          {
            id: 't1',
            direction: 'outbound',
            text: 'Hi Steven, thanks for explaining how TableCheck availability API works for our Shanghai read-only pilot.',
          },
        ],
      },
      jev: { relChoice: 'vendor_partner', relConf: 0.83, sellerVal: 0.5, oppVal: 0.74, deliveryVal: 0.03 },
    },
    {
      name: 'Lucy South Africa visit follow-up',
      conv: {
        channel: 'wechat',
        rawKey: 'wx:lucy_real',
        peerName: 'Lucy',
        messages: [
          {
            id: 'l1',
            direction: 'inbound',
            text: '我们12月访华计划确认了，想约时间在上海做车机方案演示和下一步推进',
          },
        ],
      },
      jev: { relChoice: 'lead', relConf: 0.92, sellerVal: 0.85, oppVal: 0.68, deliveryVal: 0.02 },
    },
    {
      name: '蒋臻 AgentOS discussion (opp >= 0.25)',
      conv: {
        channel: 'feishu_im',
        rawKey: 'fs:jiangzhen_real',
        peerName: '飞书单聊·蒋臻',
        messages: [
          { id: 'j1', direction: 'inbound', text: '可以跑1000个Agent呢；agentos嘛' },
        ],
      },
      jev: { relChoice: 'existing_client', relConf: 0.89, sellerVal: 0.52, oppVal: 0.35, deliveryVal: 0.06 },
    },
  ];

  for (const tc of realCommercialCases) {
    const guard = evaluatePreEscalationNoiseGuard(tc.conv);
    assert.equal(guard.isNoise, false, `Real commercial lead MUST NOT be flagged by Layer 1 noise guard: ${tc.name}`);

    const jevRes = resolveJevClassification({ conv: tc.conv, match: {} }, tc.jev);
    assert.notEqual(jevRes.triageState, 'archived_noise', `Real commercial lead MUST NOT be archived as noise: ${tc.name}`);
    assert.equal(jevRes.sellerSide, true, `Expected sellerSide=true for ${tc.name}`);
  }
});
