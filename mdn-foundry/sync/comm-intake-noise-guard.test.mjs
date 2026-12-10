import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildIntakePayload,
  buildIntakePlan,
  classifyConversationRules,
  collectFeishuImChannel,
  collectFeishuMailChannel,
  collectGmailChannel,
  collectWechatChannel,
  compareIsoTimestampsAsc,
  computeStableLatestRef,
  evaluateLayer1PreFilter,
  evaluatePreEscalationNoiseGuard,
  resolveJevClassification,
  sortConversationMessages,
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

test('feishu_im shuffled messages, duplicate IDs, and shuffled partners produce identical sourceId, requestId, peerLabel, and topicSummary', async () => {
  const nowIso = '2026-12-10T08:00:00.000Z';
  const startDate = new Date('2026-12-07T08:00:00.000Z');
  const endDate = new Date(nowIso);
  const env = { MDN_SELF_FEISHU_USER_ID: 'ou_self_sonic' };

  const baseRawMsgs = [
    {
      chat_id: 'oc_client_nova_proj',
      chat_name: '暖哇交付群',
      chat_type: 'group',
      message_id: 'om_001',
      create_time: '2026-12-08T01:00:00.000Z',
      sender: { id: 'ou_p_zhao', name: '赵明', sender_type: 'user' },
      content: JSON.stringify({ text: 'Phase 3 试点方案先确认一下排期' }),
    },
    {
      chat_id: 'oc_client_nova_proj',
      chat_name: '暖哇交付群',
      chat_type: 'group',
      message_id: 'om_002',
      create_time: '2026-12-08T02:00:00.000Z',
      sender: { id: 'ou_p_li', name: '李华', sender_type: 'user' },
      content: JSON.stringify({ text: '我们本周需要对齐 SOW 报价单' }),
    },
    {
      chat_id: 'oc_client_nova_proj',
      chat_name: '暖哇交付群',
      chat_type: 'group',
      message_id: 'om_003',
      create_time: '2026-12-08T03:00:00.000Z',
      sender: { id: 'ou_p_chen', name: '陈杰', sender_type: 'user' },
      content: JSON.stringify({ text: '技术联调时间定在周四下午' }),
    },
    {
      chat_id: 'oc_client_nova_proj',
      chat_name: '暖哇交付群',
      chat_type: 'group',
      message_id: 'om_004',
      create_time: '2026-12-08T04:00:00.000Z',
      sender: { id: 'ou_p_wang', name: '王芳', sender_type: 'user' },
      content: JSON.stringify({ text: '预算评审已经通过了' }),
    },
    {
      chat_id: 'oc_client_nova_proj',
      chat_name: '暖哇交付群',
      chat_type: 'group',
      message_id: 'om_005',
      create_time: '2026-12-08T05:00:00.000Z',
      sender: { id: 'ou_p_alice', name: 'Alice', sender_type: 'user' },
      content: JSON.stringify({ text: '请尽快发一下正式报价和合同草案' }),
    },
  ];

  // Order A: chronological with a duplicate om_003 injected
  const orderA = [...baseRawMsgs, { ...baseRawMsgs[2] }];
  // Order B: reversed + scrambled order + duplicate om_005 & om_001
  const orderB = [
    baseRawMsgs[4],
    baseRawMsgs[1],
    { ...baseRawMsgs[4] },
    baseRawMsgs[3],
    baseRawMsgs[0],
    baseRawMsgs[2],
    { ...baseRawMsgs[0] },
  ];

  const runWithMessages = async rawList => {
    const collected = await collectFeishuImChannel({
      startDate,
      endDate,
      nowIso,
      env,
      execJson: async () => ({ ok: true, data: { messages: rawList, has_more: false } }),
    });
    assert.equal(collected.items.length, 1);
    const plan = await buildIntakePlan({
      conversations: collected.items,
      graph: EMPTY_GRAPH,
      includeNoise: false,
      classifier: 'rules',
    });
    assert.equal(plan.planned.length, 1);
    return { conv: collected.items[0], built: plan.planned[0] };
  };

  const resA = await runWithMessages(orderA);
  const resB = await runWithMessages(orderB);

  assert.equal(resA.conv.messages.length, 5, 'Duplicate message_id must be deduplicated');
  assert.deepEqual(resA.conv.messages, resB.conv.messages);
  assert.deepEqual(resA.conv.partnerNames, ['Alice', '李华', '王芳', '赵明', '陈杰']);
  assert.deepEqual(resA.conv.partnerNames, resB.conv.partnerNames);
  assert.deepEqual(resA.conv.peerIds, resB.conv.peerIds);
  assert.equal(resA.built.input.sourceId, resB.built.input.sourceId);
  assert.equal(resA.built.requestId, resB.built.requestId);
  assert.equal(resA.built.input.peerLabel, resB.built.input.peerLabel);
  assert.equal(resA.built.input.topicSummary, resB.built.input.topicSummary);
});

test('wechat, feishu_mail, and gmail collectors deterministically dedupe and sort shuffled messages', async () => {
  const nowIso = '2026-12-10T08:00:00.000Z';
  const startDate = new Date('2026-12-08T08:00:00.000Z');
  const endDate = new Date(nowIso);
  const startMs = startDate.getTime();
  const endMs = endDate.getTime();
  const t1 = Math.floor(Date.parse('2026-12-09T01:00:00.000Z') / 1000);
  const t2 = Math.floor(Date.parse('2026-12-09T02:00:00.000Z') / 1000);

  // WeChat shuffled + duplicate ID
  const wxMsgsA = [
    { id: 'wx_1', sender: 'Lucy', content: '我们先对齐一下试点方案', timestamp: t1, is_self: false },
    { id: 'wx_2', sender: 'Lucy', content: '请发报价单和 SOW', timestamp: t2, is_self: false },
  ];
  const wxMsgsB = [wxMsgsA[1], wxMsgsA[0], { ...wxMsgsA[1] }];
  const runWx = async msgs => {
    const res = await collectWechatChannel({
      startMs,
      nowIso,
      ftsFallback: { async querySessionMessages() { return { ok: true, used: false, messages: [] }; } },
      execJson: async (_cmd, args) =>
        args.includes('sessions')
          ? { meta: { status: 'ok', unknown_shards: [] }, sessions: [{ username: 'wxid_lucy', chat: 'Lucy', timestamp: t2 }] }
          : { meta: { status: 'ok', unknown_shards: [], chat_latest_timestamp: t2, session_last_timestamp: t2 }, messages: msgs },
    });
    return buildIntakePayload(res.items[0], {}, classifyConversationRules(res.items[0], {}));
  };
  const wxA = await runWx(wxMsgsA);
  const wxB = await runWx(wxMsgsB);
  assert.equal(wxA.input.sourceId, wxB.input.sourceId);
  assert.equal(wxA.requestId, wxB.requestId);
  assert.equal(wxA.input.topicSummary, wxB.input.topicSummary);

  // Feishu Mail shuffled + duplicate ID
  const fmMsgsA = [
    {
      message_id: 'fm_1',
      thread_id: 'fthr_1',
      internal_date: Date.parse('2026-12-09T01:00:00.000Z'),
      head_from: { mail_address: 'buyer@acme.example', name: 'Buyer A' },
      to: [{ mail_address: 'sonic@mandonothing.com', name: 'Sonic' }],
      subject: 'Pilot Proposal',
      body_plain_text: 'Initial inquiry about AI workshop',
    },
    {
      message_id: 'fm_2',
      thread_id: 'fthr_1',
      internal_date: Date.parse('2026-12-09T03:00:00.000Z'),
      head_from: { mail_address: 'buyer@acme.example', name: 'Buyer A' },
      to: [{ mail_address: 'sonic@mandonothing.com', name: 'Sonic' }],
      subject: 'Re: Pilot Proposal',
      body_plain_text: 'Please send SOW quote this week',
    },
  ];
  const runFm = async batchOrder => {
    const res = await collectFeishuMailChannel({
      startDate,
      endDate,
      startMs,
      endMs,
      nowIso,
      execJson: async (_cmd, args) => {
        if (args.includes('+triage')) {
          return args.includes('INBOX')
            ? { ok: true, messages: [{ message_id: 'fm_1' }, { message_id: 'fm_2' }], has_more: false }
            : { ok: true, messages: [], has_more: false };
        }
        return { ok: true, data: { messages: batchOrder } };
      },
    });
    return buildIntakePayload(res.items[0], {}, classifyConversationRules(res.items[0], {}));
  };
  const fmA = await runFm(fmMsgsA);
  const fmB = await runFm([fmMsgsA[1], fmMsgsA[0], { ...fmMsgsA[0] }]);
  assert.equal(fmA.input.sourceId, fmB.input.sourceId);
  assert.equal(fmA.requestId, fmB.requestId);
  assert.equal(fmA.input.topicSummary, fmB.input.topicSummary);

  // Gmail shuffled + duplicate ID
  const b64 = s => Buffer.from(s, 'utf8').toString('base64url');
  const gmStore = {
    gm_1: {
      id: 'gm_1',
      threadId: 'gthr_1',
      labelIds: ['INBOX'],
      internalDate: String(Date.parse('2026-12-09T01:00:00.000Z')),
      payload: {
        mimeType: 'text/plain',
        headers: [
          { name: 'From', value: 'Jane <jane@acme.example>' },
          { name: 'To', value: 'sonic@mandonothing.com' },
          { name: 'Subject', value: 'Pilot SOW' },
        ],
        body: { data: b64('First message about pilot proposal') },
      },
    },
    gm_2: {
      id: 'gm_2',
      threadId: 'gthr_1',
      labelIds: ['INBOX'],
      internalDate: String(Date.parse('2026-12-09T03:00:00.000Z')),
      payload: {
        mimeType: 'text/plain',
        headers: [
          { name: 'From', value: 'Jane <jane@acme.example>' },
          { name: 'To', value: 'sonic@mandonothing.com' },
          { name: 'Subject', value: 'Re: Pilot SOW' },
        ],
        body: { data: b64('Please send the pricing quote') },
      },
    },
  };
  const runGm = async listOrder => {
    const res = await collectGmailChannel({
      startDate,
      endDate,
      startMs,
      endMs,
      nowIso,
      execJson: async (_cmd, args) => {
        if (args.includes('getProfile')) return { emailAddress: 'sonic@mandonothing.com' };
        if (args.includes('list')) return { messages: listOrder.map(id => ({ id })) };
        const params = JSON.parse(args[args.indexOf('--params') + 1]);
        return gmStore[params.id];
      },
    });
    return buildIntakePayload(res.items[0], {}, classifyConversationRules(res.items[0], {}));
  };
  const gmA = await runGm(['gm_1', 'gm_2']);
  const gmB = await runGm(['gm_2', 'gm_1']);
  assert.equal(gmA.input.sourceId, gmB.input.sourceId);
  assert.equal(gmA.requestId, gmB.requestId);
  assert.equal(gmA.input.topicSummary, gmB.input.topicSummary);
});

test('rolling 72h window front-eviction keeps identical sourceId & requestId; genuine new message creates fresh sourceId', async () => {
  const baseConv = {
    channel: 'feishu_im',
    rawKey: 'fs:oc_rolling_72h_test',
    rawSourceRef: 'oc_rolling_72h_test',
    peerName: '美设国际沟通群',
    subject: '美设国际沟通群',
    isGroup: true,
    occurredAt: '2026-12-09T10:00:00.000Z',
    messages: [
      { id: 'om_old_1', direction: 'inbound', text: '72小时前的老消息：准备看一下试点方案', occurredAt: '2026-12-07T08:00:00.000Z' },
      { id: 'om_mid_2', direction: 'inbound', text: '昨天补充了 SOW 需求细节', occurredAt: '2026-12-08T12:00:00.000Z' },
      { id: 'om_latest_3', direction: 'inbound', text: '请尽快确认最终报价单并推进立项', occurredAt: '2026-12-09T10:00:00.000Z' },
    ],
  };

  // Front-evicted: oldest message fell out of 72h rolling window, latest message unchanged
  const evictedConv = {
    ...baseConv,
    messages: [baseConv.messages[1], baseConv.messages[2]],
  };
  // Even with unsorted direct caller input, latestRef must still anchor to om_latest_3
  const unsortedEvictedConv = {
    ...baseConv,
    messages: [baseConv.messages[2], baseConv.messages[1]],
  };

  const cls = classifyConversationRules(baseConv, {});
  const builtFull = buildIntakePayload(baseConv, {}, cls);
  const builtEvicted = buildIntakePayload(evictedConv, {}, cls);
  const builtUnsorted = buildIntakePayload(unsortedEvictedConv, {}, cls);

  assert.equal(computeStableLatestRef(baseConv), 'om_latest_3');
  assert.equal(builtFull.input.sourceId, builtEvicted.input.sourceId, 'Front-eviction MUST NOT mint a new sourceId');
  assert.equal(builtFull.requestId, builtEvicted.requestId, 'Front-eviction MUST NOT mint a new requestId');
  assert.equal(builtFull.input.sourceId, builtUnsorted.input.sourceId, 'Unsorted direct caller MUST produce identical sourceId');
  assert.equal(builtFull.requestId, builtUnsorted.requestId);

  // Verify buildIntakePlan skips front-evicted thread via existingIntakeSourceIds AND via checkpoint sourceId
  const graphWithExisting = {
    ...EMPTY_GRAPH,
    existingIntakeSourceIds: new Set([`feishu_im:${builtFull.input.sourceId}`]),
  };
  const planExisting = await buildIntakePlan({
    conversations: [evictedConv],
    graph: graphWithExisting,
    classifier: 'rules',
  });
  assert.equal(planExisting.planned.length, 0);
  assert.equal(planExisting.skippedCheckpoint.length, 1);
  assert.equal(planExisting.skippedCheckpoint[0].reason, 'already_ingested');

  const checkpoint = {
    channels: {
      feishu_im: {
        fingerprints: {
          [builtFull.peerFingerprint]: {
            digest: builtFull.digest,
            sourceId: builtFull.input.sourceId,
          },
        },
      },
    },
  };
  const planCheckpoint = await buildIntakePlan({
    conversations: [evictedConv],
    graph: EMPTY_GRAPH,
    checkpoint,
    classifier: 'rules',
  });
  assert.equal(planCheckpoint.planned.length, 0);
  assert.equal(planCheckpoint.skippedCheckpoint.length, 1);
  assert.equal(planCheckpoint.skippedCheckpoint[0].reason, 'unchanged_latest_ref');

  // Genuine new message appended -> MUST produce fresh sourceId and requestId
  const newMsgConv = {
    ...evictedConv,
    occurredAt: '2026-12-10T01:00:00.000Z',
    messages: [
      ...evictedConv.messages,
      { id: 'om_new_4', direction: 'inbound', text: '新消息：周三上午10点拉会定合同条款', occurredAt: '2026-12-10T01:00:00.000Z' },
    ],
  };
  const builtNew = buildIntakePayload(newMsgConv, {}, classifyConversationRules(newMsgConv, {}));
  assert.notEqual(builtNew.input.sourceId, builtFull.input.sourceId);
  assert.notEqual(builtNew.requestId, builtFull.requestId);

  // Fallback latestRef when latest message lacks a real ID ('', 'msg', 'summary')
  for (const syntheticId of ['', 'msg', 'summary']) {
    const noIdFull = {
      ...baseConv,
      messages: [
        { id: 'om_old', direction: 'inbound', text: '历史消息', occurredAt: '2026-12-08T01:00:00.000Z' },
        { id: syntheticId, direction: 'inbound', text: '最新报价确认请求', occurredAt: '2026-12-09T10:00:00.000Z' },
      ],
    };
    const noIdEvicted = {
      ...baseConv,
      messages: [noIdFull.messages[1]],
    };
    const refFull = computeStableLatestRef(noIdFull);
    assert.match(refFull, /^fallback\|[0-9a-f]{16}$/);
    assert.equal(refFull, computeStableLatestRef(noIdEvicted));
    assert.equal(
      buildIntakePayload(noIdFull, {}, cls).input.sourceId,
      buildIntakePayload(noIdEvicted, {}, cls).input.sourceId,
    );
  }
});

test('hard-filters public creator & project-management community groups in Layer 1 even when CRM org/opp matches, while preserving 1:1 and real client groups', async () => {
  const stepStudioGraph = {
    organizations: [
      {
        ref: { type: 'Organization', id: 'org-social-step-studio' },
        revision: 1,
        properties: {
          id: 'org-social-step-studio',
          name: 'Step Studio',
          aliases: ['Step Studio'],
          orgRole: 'prospect',
          customerStatus: 'prospect',
        },
      },
      {
        ref: { type: 'Organization', id: 'org-nova' },
        revision: 1,
        properties: {
          id: 'org-nova',
          name: '暖哇科技',
          aliases: ['暖哇', 'NOVA'],
          orgRole: 'client',
          customerStatus: 'signed',
        },
      },
      {
        ref: { type: 'Organization', id: 'org-didi' },
        revision: 1,
        properties: {
          id: 'org-didi',
          name: '滴滴出行',
          aliases: ['滴滴'],
          orgRole: 'prospect',
          customerStatus: 'prospect',
        },
      },
      {
        ref: { type: 'Organization', id: 'org-meishe' },
        revision: 1,
        properties: {
          id: 'org-meishe',
          name: '美设国际物流',
          aliases: ['美设国际'],
          orgRole: 'prospect',
          customerStatus: 'prospect',
        },
      },
    ],
    persons: [],
    opportunities: [
      {
        ref: { type: 'Opportunity', id: 'opp-social-step-studio' },
        revision: 2,
        properties: {
          id: 'opp-social-step-studio',
          name: 'Step Studio AI 合作线索',
          stage: 'lead',
        },
      },
    ],
    personOrgIds: new Map(),
    opportunityOrgIds: new Map([['opp-social-step-studio', 'org-social-step-studio']]),
  };

  const communityNoiseConvs = [
    {
      channel: 'feishu_im',
      rawKey: 'fs:oc_step_studio_creators',
      rawSourceRef: 'oc_step_studio_creators',
      peerName: 'Step Studio 创作者社区（张三、李四）',
      subject: 'Step Studio 创作者社区',
      isGroup: true,
      occurredAt: '2026-12-09T09:00:00.000Z',
      messages: [
        { id: 'om_ss_1', direction: 'inbound', text: '大家看看新版工作坊方案和 Agent 案例演示！', occurredAt: '2026-12-09T09:00:00.000Z' },
      ],
    },
    {
      channel: 'feishu_im',
      rawKey: 'fs:oc_pm_community',
      rawSourceRef: 'oc_pm_community',
      peerName: '项目管理社区（王五）',
      subject: '项目管理社区',
      isGroup: true,
      occurredAt: '2026-12-09T09:10:00.000Z',
      messages: [
        { id: 'om_pm_1', direction: 'inbound', text: '分享一下企业研发排期与需求评估实践', occurredAt: '2026-12-09T09:10:00.000Z' },
      ],
    },
  ];

  for (const conv of communityNoiseConvs) {
    const guard = evaluatePreEscalationNoiseGuard(conv);
    assert.equal(guard.isNoise, true, `Expected hard community filter to block ${conv.subject}`);
    assert.equal(guard.triageState, 'archived_noise');
    assert.equal(guard.reasonCode, 'public_community_group_noise');
    assert.equal(guard.classification.relationshipClass, 'service');
    assert.equal(guard.classification.sellerSide, false);
    assert.equal(guard.classification.actionableSales, false);
  }

  const realConvs = [
    {
      channel: 'feishu_im',
      rawKey: 'fs:oc_dm_jiangzhen',
      rawSourceRef: 'oc_dm_jiangzhen',
      peerName: '飞书单聊·蒋臻',
      subject: '蒋臻',
      isGroup: false,
      occurredAt: '2026-12-09T09:20:00.000Z',
      messages: [
        { id: 'om_jz_1', direction: 'inbound', text: '我们这边下周沟通一下 Agent 试点方案和报价', occurredAt: '2026-12-09T09:20:00.000Z' },
      ],
    },
    {
      channel: 'feishu_im',
      rawKey: 'fs:oc_nova_delivery',
      rawSourceRef: 'oc_nova_delivery',
      peerName: '暖哇交付群（负责人）',
      subject: '暖哇交付群',
      isGroup: true,
      occurredAt: '2026-12-09T09:30:00.000Z',
      messages: [
        { id: 'om_nv_1', direction: 'inbound', text: '暖哇二期 SOW 排期和联调方案请同步一下', occurredAt: '2026-12-09T09:30:00.000Z' },
      ],
    },
    {
      channel: 'wechat',
      rawKey: 'wx:didi@chatroom',
      rawSourceRef: 'didi@chatroom',
      peerName: '滴滴对接群',
      subject: '滴滴对接群',
      isGroup: true,
      occurredAt: '2026-12-09T09:40:00.000Z',
      messages: [
        { id: 'wx_dd_1', direction: 'inbound', text: '滴滴这边想安排下周工作坊和报价评审', occurredAt: '2026-12-09T09:40:00.000Z' },
      ],
    },
    {
      channel: 'wechat',
      rawKey: 'wx:meishe@chatroom',
      rawSourceRef: 'meishe@chatroom',
      peerName: '美设国际沟通群',
      subject: '美设国际沟通群',
      isGroup: true,
      occurredAt: '2026-12-09T09:50:00.000Z',
      messages: [
        { id: 'wx_ms_1', direction: 'inbound', text: '美设国际试点方案和合同条款已经发给法务评审', occurredAt: '2026-12-09T09:50:00.000Z' },
      ],
    },
  ];

  for (const conv of realConvs) {
    const guard = evaluatePreEscalationNoiseGuard(conv);
    assert.equal(guard.isNoise, false, `Real conversation MUST NOT be filtered as community noise: ${conv.peerName}`);
  }

  // Full Layer 1 + Layer 2 plan with matching CRM org/opp for Step Studio:
  // Step Studio 创作者社区 & 项目管理社区 MUST be filtered in Layer 1 BEFORE CRM match,
  // while all 4 real client/1:1 conversations MUST survive into planned!
  const plan = await buildIntakePlan({
    conversations: [...communityNoiseConvs, ...realConvs],
    graph: stepStudioGraph,
    includeNoise: false,
    classifier: 'rules',
  });
  assert.equal(plan.skippedPreFilter.length, 2);
  assert.deepEqual(
    plan.skippedPreFilter.map(s => s.reason),
    ['public_community_group_noise', 'public_community_group_noise'],
  );
  assert.equal(plan.planned.length, 4);
});

test('P2-2: compareIsoTimestampsAsc ties equal instants across Z / .000Z / +08:00 to 0 (tie-breaking by id ASC) and sorts missing/invalid timestamps before valid ones', () => {
  const isoZ = '2026-12-09T02:00:00Z';
  const isoMs = '2026-12-09T02:00:00.000Z';
  const isoOffset = '2026-12-09T10:00:00+08:00';

  assert.equal(compareIsoTimestampsAsc(isoZ, isoMs), 0);
  assert.equal(compareIsoTimestampsAsc(isoZ, isoOffset), 0);
  assert.equal(compareIsoTimestampsAsc(isoMs, isoOffset), 0);
  assert.equal(compareIsoTimestampsAsc('', isoZ), -1);
  assert.equal(compareIsoTimestampsAsc('not-a-timestamp', isoZ), -1);
  assert.equal(compareIsoTimestampsAsc(isoZ, ''), 1);
  assert.equal(compareIsoTimestampsAsc(isoZ, 'invalid'), 1);

  const msgs = [
    { id: 'om_b', occurredAt: isoOffset, text: 'second by id' },
    { id: 'om_undated', occurredAt: '', text: 'undated message' },
    { id: 'om_c', occurredAt: isoZ, text: 'third by id' },
    { id: 'om_a', occurredAt: isoMs, text: 'first by id' },
    { id: 'om_bad_ts', occurredAt: 'invalid-date', text: 'bad ts' },
  ];
  const sorted = sortConversationMessages(msgs);
  assert.deepEqual(
    sorted.map(m => m.id),
    ['om_undated', 'om_bad_ts', 'om_a', 'om_b', 'om_c'],
    'Undated/invalid timestamps must sort before valid dates, and equal instants must tie-break strictly by id ASC',
  );
  assert.equal(computeStableLatestRef({ messages: msgs }), 'om_c');
});

test('P2-4: collectFeishuImChannel does not promote undated messages to latestMsg via nowIso, falls back occurredAt only if all undated, and computeStableLatestRef supports message_id', async () => {
  const nowIso = '2026-12-10T09:00:00.000Z';
  const startDate = new Date('2026-12-07T09:00:00.000Z');
  const endDate = new Date(nowIso);
  const env = { MDN_SELF_FEISHU_USER_ID: 'ou_self_test' };

  const mixed = await collectFeishuImChannel({
    startDate,
    endDate,
    nowIso,
    env,
    execJson: async () => ({
      ok: true,
      data: {
        messages: [
          {
            chat_id: 'oc_undated_mix',
            chat_name: '暖哇交付群',
            chat_type: 'group',
            message_id: 'om_missing_ts',
            create_time: '',
            sender: { id: 'ou_other', name: '张总', sender_type: 'user' },
            content: JSON.stringify({ text: '缺失时间戳的旧消息' }),
          },
          {
            chat_id: 'oc_undated_mix',
            chat_name: '暖哇交付群',
            chat_type: 'group',
            message_id: 'om_dated_latest',
            create_time: '2026-12-09T04:00:00.000Z',
            sender: { id: 'ou_other', name: '张总', sender_type: 'user' },
            content: JSON.stringify({ text: '请尽快确认最终 SOW 报价单' }),
          },
        ],
        has_more: false,
      },
    }),
  });
  assert.equal(mixed.items.length, 1);
  assert.deepEqual(mixed.items[0].messages.map(m => m.id), ['om_missing_ts', 'om_dated_latest']);
  assert.equal(mixed.items[0].occurredAt, '2026-12-09T04:00:00.000Z');
  assert.equal(computeStableLatestRef(mixed.items[0]), 'om_dated_latest');

  // When ALL messages lack timestamps, conv.occurredAt falls back to nowIso
  const allUndated = await collectFeishuImChannel({
    startDate,
    endDate,
    nowIso,
    env,
    execJson: async () => ({
      ok: true,
      data: {
        messages: [
          {
            chat_id: 'oc_all_undated',
            chat_name: '滴滴对接群',
            chat_type: 'group',
            message_id: 'om_u1',
            sender: { id: 'ou_other', name: '李总', sender_type: 'user' },
            content: JSON.stringify({ text: '无时间戳消息测试' }),
          },
        ],
        has_more: false,
      },
    }),
  });
  assert.equal(allUndated.items.length, 1);
  assert.equal(allUndated.items[0].occurredAt, nowIso);

  // computeStableLatestRef honors message_id consistently with sortConversationMessages
  assert.equal(
    computeStableLatestRef({
      messages: [
        { message_id: 'om_from_msg_id_1', occurredAt: '2026-12-09T01:00:00Z', text: 'first' },
        { message_id: 'om_from_msg_id_2', occurredAt: '2026-12-09T02:00:00Z', text: 'second' },
      ],
    }),
    'om_from_msg_id_2',
  );
});
