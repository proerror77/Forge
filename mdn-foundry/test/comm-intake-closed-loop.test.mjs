import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from '../implementation.mjs';
import { makeFakeContext } from './fake-graph.mjs';

const { handlers } = register();
const ref = (type, id) => ({ type, id });
const AT = '2026-12-22T06:00:00.000Z';
const OPERATOR = { owner: 'sonic', clientId: 'mdn-operator' };

const ownerSonic = () => ({
  type: 'Person',
  id: 'person-sonic',
  properties: { id: 'person-sonic', name: 'Sonic', roleTitle: 'Founder' },
});

const opsProject = () => ({
  type: 'Project',
  id: 'proj-company-operations',
  properties: { id: 'proj-company-operations', name: '公司日常经营跟进', status: 'active' },
});

const makeIntake = (id, overrides = {}) => ({
  type: 'CommunicationIntake',
  id,
  properties: {
    id,
    name: '[Feishu IM] 孩子与笔记（Charles）',
    channel: 'feishu_im',
    direction: 'inbound',
    triageState: 'ingested',
    relationshipClass: 'lead',
    sellerSide: true,
    actionableSales: false,
    confidence: 75,
    projectKey: 'comm-charles',
    peerLabel: '孩子与笔记',
    peerFingerprint: 'fp-charles',
    topicSummary: '沟通摘要',
    collateralIntent: 'none',
    dataScope: 'company_internal',
    sourceSystem: 'feishu_im',
    sourceId: `src-${id}`,
    occurredAt: AT,
    recordedAt: AT,
    updatedAt: AT,
    confirmationState: 'provisional',
    ...overrides,
  },
});

const run = async (name, input, { objects = [], links = [], principal = OPERATOR, now } = {}) => {
  const fake = makeFakeContext({ objects, links, principal });
  if (now !== undefined) fake.context.now = now;
  const result = await handlers.get(name)(input, fake.context);
  return { ...fake, result };
};

test('TriageCommunicationIntake preserves Charles PPT/WeCom & FDE BP cues instead of archiving as noise', async () => {
  const charlesPpt = makeIntake('comm-in-charles-ppt', {
    relationshipClass: 'lead',
    sellerSide: true,
    actionableSales: false,
    collateralIntent: 'pitch_deck',
    topicSummary: '对方发来 ManDoNothing产品介绍.pptx，我方回复稍后仔细看并按模板再出一份',
  });
  const res1 = await run('TriageCommunicationIntake', { intake: ref('CommunicationIntake', charlesPpt.id) }, {
    objects: [ownerSonic(), charlesPpt],
    links: [{ type: 'CommunicationIntakeOwner', from: ref('CommunicationIntake', charlesPpt.id), to: ref('Person', 'person-sonic') }],
  });
  assert.equal(res1.objects.get(`CommunicationIntake/${charlesPpt.id}`).properties.triageState, 'decision_escalated');

  const fdeBp = makeIntake('comm-in-fde-bp', {
    relationshipClass: 'lead',
    sellerSide: false,
    actionableSales: false,
    peerLabel: 'FDE✘project',
    topicSummary: '群内发送 Jiezhao-BP(1).pdf，估值 3000万、出让 100%，约下周当面沟通',
  });
  const res2 = await run('TriageCommunicationIntake', { intake: ref('CommunicationIntake', fdeBp.id) }, {
    objects: [ownerSonic(), fdeBp],
    links: [{ type: 'CommunicationIntakeOwner', from: ref('CommunicationIntake', fdeBp.id), to: ref('Person', 'person-sonic') }],
  });
  assert.equal(res2.objects.get(`CommunicationIntake/${fdeBp.id}`).properties.triageState, 'decision_escalated');

  const realtimeBiz = makeIntake('comm-in-rt-wecom', {
    relationshipClass: 'unknown',
    sellerSide: false,
    actionableSales: false,
    sourceSystem: 'feishu_realtime_bridge',
    topicSummary: '加一下企业微信，1月5号元旦后当面沟通',
  });
  const res3 = await run('TriageCommunicationIntake', { intake: ref('CommunicationIntake', realtimeBiz.id) }, {
    objects: [ownerSonic(), realtimeBiz],
    links: [{ type: 'CommunicationIntakeOwner', from: ref('CommunicationIntake', realtimeBiz.id), to: ref('Person', 'person-sonic') }],
  });
  assert.equal(res3.objects.get(`CommunicationIntake/${realtimeBiz.id}`).properties.triageState, 'decision_escalated');
});

test('TriageCommunicationIntake still archives community/ads/personal and collector noise-guard rows', async () => {
  const communityNoise = makeIntake('comm-in-community', {
    relationshipClass: 'unknown',
    sellerSide: false,
    actionableSales: false,
    peerLabel: 'WaytoAGI',
    topicSummary: '直播预告：本周五晚 8 点开源框架分享',
  });
  const res1 = await run('TriageCommunicationIntake', { intake: ref('CommunicationIntake', communityNoise.id) }, {
    objects: [ownerSonic(), communityNoise],
    links: [{ type: 'CommunicationIntakeOwner', from: ref('CommunicationIntake', communityNoise.id), to: ref('Person', 'person-sonic') }],
  });
  assert.equal(res1.objects.get(`CommunicationIntake/${communityNoise.id}`).properties.triageState, 'archived_noise');

  const collectorGuarded = makeIntake('comm-in-guarded', {
    relationshipClass: 'lead',
    sellerSide: true,
    actionableSales: false,
    topicSummary: '约一下报价',
    triageReason: '预升级零噪音门禁命中：群聊泛讨论降级为 archived_noise',
  });
  const res2 = await run('TriageCommunicationIntake', { intake: ref('CommunicationIntake', collectorGuarded.id) }, {
    objects: [ownerSonic(), collectorGuarded],
    links: [{ type: 'CommunicationIntakeOwner', from: ref('CommunicationIntake', collectorGuarded.id), to: ref('Person', 'person-sonic') }],
  });
  assert.equal(res2.objects.get(`CommunicationIntake/${collectorGuarded.id}`).properties.triageState, 'archived_noise');
});

test('TriageCommunicationIntake blocks auto-emitting sales signal onto churned org & uses deterministic context.now for 7d dedupe', async () => {
  const churnedOrg = {
    type: 'Organization',
    id: 'org-acc_changsha',
    properties: { id: 'org-acc_changsha', name: '长沙烟火工厂', orgRole: 'client', customerStatus: 'churned' },
  };
  const intake = makeIntake('comm-in-churned-fde', {
    relationshipClass: 'lead',
    sellerSide: true,
    actionableSales: true,
    confidence: 92,
    peerLabel: 'FDE✘project',
    topicSummary: '发送 Jiezhao-BP(1).pdf 并约下周当面沟通',
  });
  const res = await run('TriageCommunicationIntake', { intake: ref('CommunicationIntake', intake.id) }, {
    objects: [ownerSonic(), churnedOrg, intake],
    links: [
      { type: 'CommunicationIntakeOwner', from: ref('CommunicationIntake', intake.id), to: ref('Person', 'person-sonic') },
      { type: 'CommunicationIntakeOrganization', from: ref('CommunicationIntake', intake.id), to: ref('Organization', churnedOrg.id) },
    ],
    now: '2026-12-22T12:00:00.000Z',
  });
  assert.equal(res.objects.get(`CommunicationIntake/${intake.id}`).properties.triageState, 'decision_escalated');

  // Verify deterministic 7-day Decision dedupe via context.now
  const oldDec = {
    type: 'Decision',
    id: 'dec-intake-old',
    properties: {
      id: 'dec-intake-old',
      name: '[沟通线索待决] 孩子与笔记：旧线索',
      status: 'pending',
      recordedAt: '2026-12-10T00:00:00.000Z',
      updatedAt: '2026-12-10T00:00:00.000Z',
    },
  };
  const recentDec = {
    type: 'Decision',
    id: 'dec-intake-recent',
    properties: {
      id: 'dec-intake-recent',
      name: '[沟通线索待决] 孩子与笔记：近线索',
      status: 'pending',
      recordedAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
    },
  };
  const intake2 = makeIntake('comm-in-dedupe', { topicSummary: '加一下企业微信后续对接' });
  const resDedupe = await run('TriageCommunicationIntake', { intake: ref('CommunicationIntake', intake2.id) }, {
    objects: [ownerSonic(), oldDec, recentDec, intake2],
    links: [{ type: 'CommunicationIntakeOwner', from: ref('CommunicationIntake', intake2.id), to: ref('Person', 'person-sonic') }],
    now: '2026-12-22T12:00:00.000Z',
  });
  const linkedDecs = resDedupe.links.filter(
    e => e.type === 'CommunicationIntakeDecision' && e.from.id === intake2.id,
  );
  assert.equal(linkedDecs.length, 1);
  assert.equal(linkedDecs[0].to.id, 'dec-intake-recent');
});

test('ProposeCommunicationIntakeConsultation supports create_work_item, request_collateral, schedule_tentative and closes linked Decision', async () => {
  const makeEsc = (id, decId) => ({
    objects: [
      ownerSonic(),
      opsProject(),
      makeIntake(id, { triageState: 'decision_escalated', aipConsultationStatus: 'pending' }),
      {
        type: 'Decision',
        id: decId,
        properties: { id: decId, name: `[沟通线索待决] ${id}`, status: 'pending', optionsSummary: '' },
      },
    ],
    links: [
      { type: 'CommunicationIntakeOwner', from: ref('CommunicationIntake', id), to: ref('Person', 'person-sonic') },
      { type: 'CommunicationIntakeDecision', from: ref('CommunicationIntake', id), to: ref('Decision', decId) },
    ],
  });

  // 1. create_work_item
  const ctx1 = makeEsc('comm-in-wecom', 'dec-wecom');
  const res1 = await run('ProposeCommunicationIntakeConsultation', {
    intake: ref('CommunicationIntake', 'comm-in-wecom'),
    recommendedDisposition: 'create_work_item',
    consultationSummary: '需要建立企业微信账号并作为后续客户对接渠道，沉淀为经营执行待办',
    aipConfidence: 90,
    workItemTitle: '开通并接入企业微信客户沟通渠道（与 Charles 对齐）',
    workItemDueCondition: '1月5日当面沟通前完成',
  }, ctx1);
  assert.equal(res1.objects.get('CommunicationIntake/comm-in-wecom').properties.triageState, 'signal_submitted');
  assert.equal(res1.objects.get('Decision/dec-wecom').properties.status, 'decided');
  const wi = [...res1.objects.values()].find(o => o.ref.type === 'WorkItem' && o.ref.id.startsWith('wi-intake-'));
  assert.ok(wi, 'Expected wi-intake-* WorkItem');
  assert.equal(wi.properties.status, 'todo');
  const v1 = await handlers.get('ValidateCommunicationIntakeConsultation')(
    { intake: ref('CommunicationIntake', 'comm-in-wecom') },
    res1.context,
  );
  assert.equal(v1.valid, true);

  // 2. request_collateral
  const ctx2 = makeEsc('comm-in-deck', 'dec-deck');
  const res2 = await run('ProposeCommunicationIntakeConsultation', {
    intake: ref('CommunicationIntake', 'comm-in-deck'),
    recommendedDisposition: 'request_collateral',
    consultationSummary: 'Charles 发来产品介绍 PPT 模板，承诺仔细审阅后重出一版 ManDoNothing 产品介绍',
    aipConfidence: 92,
    collateralKind: 'pitch_deck',
    collateralTitle: 'ManDoNothing 产品介绍修订版（对照 Charles 模板）',
  }, ctx2);
  assert.equal(res2.objects.get('CommunicationIntake/comm-in-deck').properties.triageState, 'signal_submitted');
  assert.equal(res2.objects.get('Decision/dec-deck').properties.status, 'decided');
  const col = [...res2.objects.values()].find(o => o.ref.type === 'SalesCollateralRequest' && o.ref.id.startsWith('colreq-intake-'));
  assert.ok(col, 'Expected colreq-intake-* SalesCollateralRequest');
  assert.equal(col.properties.collateralKind, 'pitch_deck');
  const v2 = await handlers.get('ValidateCommunicationIntakeConsultation')(
    { intake: ref('CommunicationIntake', 'comm-in-deck') },
    res2.context,
  );
  assert.equal(v2.valid, true);

  // 3. schedule_tentative (must pass FIELD_AUTHORITY guard!)
  const ctx3 = makeEsc('comm-in-jan5', 'dec-jan5');
  const res3 = await run('ProposeCommunicationIntakeConsultation', {
    intake: ref('CommunicationIntake', 'comm-in-jan5'),
    recommendedDisposition: 'schedule_tentative',
    consultationSummary: '与 Charles 约定元旦后 1 月 5 日左右当面沟通，需先登记待确认行程',
    aipConfidence: 88,
    scheduleTitle: '与 Charles 当面沟通（待确认）',
    scheduleStartAt: '2027-01-05T06:00:00.000Z',
    scheduleEndAt: '2027-01-05T07:00:00.000Z',
  }, ctx3);
  assert.equal(res3.objects.get('CommunicationIntake/comm-in-jan5').properties.triageState, 'signal_submitted');
  assert.equal(res3.objects.get('Decision/dec-jan5').properties.status, 'decided');
  const sched = [...res3.objects.values()].find(o => o.ref.type === 'ScheduleEvent' && o.ref.id.startsWith('sched-intake-'));
  assert.ok(sched, 'Expected sched-intake-* ScheduleEvent');
  assert.equal(sched.properties.status, 'tentative');
  assert.equal(sched.properties.ownerPersonId, 'person-sonic');
  const v3 = await handlers.get('ValidateCommunicationIntakeConsultation')(
    { intake: ref('CommunicationIntake', 'comm-in-jan5') },
    res3.context,
  );
  assert.equal(v3.valid, true);
});

test('ProposeCommunicationIntakeConsultation keeps shared Decision pending while another sibling intake is still escalated', async () => {
  const res = await run('ProposeCommunicationIntakeConsultation', {
    intake: ref('CommunicationIntake', 'comm-in-sib-1'),
    recommendedDisposition: 'archive_noise',
    consultationSummary: '第一条线索为纯寒暄确认无业务动作，归档噪音但保留共享待决给同批其余线索',
    aipConfidence: 85,
  }, {
    objects: [
      ownerSonic(),
      makeIntake('comm-in-sib-1', { triageState: 'decision_escalated', aipConsultationStatus: 'pending' }),
      makeIntake('comm-in-sib-2', { triageState: 'decision_escalated', aipConsultationStatus: 'pending' }),
      {
        type: 'Decision',
        id: 'dec-shared',
        properties: { id: 'dec-shared', name: '[沟通线索待决] 共享待决', status: 'pending', optionsSummary: '' },
      },
    ],
    links: [
      { type: 'CommunicationIntakeOwner', from: ref('CommunicationIntake', 'comm-in-sib-1'), to: ref('Person', 'person-sonic') },
      { type: 'CommunicationIntakeDecision', from: ref('CommunicationIntake', 'comm-in-sib-1'), to: ref('Decision', 'dec-shared') },
      { type: 'CommunicationIntakeDecision', from: ref('CommunicationIntake', 'comm-in-sib-2'), to: ref('Decision', 'dec-shared') },
    ],
  });
  assert.equal(res.objects.get('CommunicationIntake/comm-in-sib-1').properties.triageState, 'archived_noise');
  assert.equal(res.objects.get('Decision/dec-shared').properties.status, 'pending');
});

test('ResolveDecision closes linked decision_escalated CommunicationIntakes cleanly', async () => {
  const res = await run('ResolveDecision', {
    decision: ref('Decision', 'dec-close-test'),
    expectedRevision: 1,
    status: 'decided',
    decisionOutcome: '已人工确认无需跟进，直接归档闭环',
    rationale: '经核对为历史失效线索',
  }, {
    objects: [
      ownerSonic(),
      {
        type: 'Decision',
        id: 'dec-close-test',
        properties: { id: 'dec-close-test', name: '历史待决', status: 'pending' },
      },
      makeIntake('comm-in-stuck-1', { triageState: 'decision_escalated', aipConsultationStatus: 'pending' }),
      makeIntake('comm-in-stuck-2', { triageState: 'decision_escalated', aipConsultationStatus: 'approved' }),
    ],
    links: [
      { type: 'CommunicationIntakeDecision', from: ref('CommunicationIntake', 'comm-in-stuck-1'), to: ref('Decision', 'dec-close-test') },
      { type: 'CommunicationIntakeDecision', from: ref('CommunicationIntake', 'comm-in-stuck-2'), to: ref('Decision', 'dec-close-test') },
    ],
    now: '2026-12-22T12:30:00.000Z',
  });
  assert.equal(res.objects.get('Decision/dec-close-test').properties.status, 'decided');
  const i1 = res.objects.get('CommunicationIntake/comm-in-stuck-1').properties;
  const i2 = res.objects.get('CommunicationIntake/comm-in-stuck-2').properties;
  assert.equal(i1.triageState, 'archived_noise');
  assert.equal(i1.aipConsultationStatus, 'dismissed');
  assert.equal(i2.triageState, 'archived_noise');
  assert.equal(i2.aipConsultationStatus, 'approved');
});

test('P0 #5: Unclassified batch feishu_im business cues escape archived_noise with traceable Decision receipt', async () => {
  const batchCharles = makeIntake('comm-in-batch-charles-profile', {
    relationshipClass: 'unknown',
    sellerSide: false,
    actionableSales: false,
    sourceSystem: 'feishu_im',
    peerLabel: '孩子与笔记',
    topicSummary: '对方建议把 ManDoNothing Company Profile 英文简介整理好，加企业微信后 1月5号面聊',
  });
  const res1 = await run('TriageCommunicationIntake', { intake: ref('CommunicationIntake', batchCharles.id) }, {
    objects: [ownerSonic(), batchCharles],
    links: [{ type: 'CommunicationIntakeOwner', from: ref('CommunicationIntake', batchCharles.id), to: ref('Person', 'person-sonic') }],
  });
  const p1 = res1.objects.get(`CommunicationIntake/${batchCharles.id}`).properties;
  assert.equal(p1.triageState, 'decision_escalated');
  assert.equal(p1.resultObjectType, 'Decision');
  assert.ok(p1.resultObjectId, 'Escalated intake must record traceable Decision resultObjectId');
  assert.match(p1.triageOutcome, new RegExp(`\\[回执:Decision:${p1.resultObjectId}\\]`));

  const batchFde = makeIntake('comm-in-batch-fde-deck', {
    relationshipClass: 'unknown',
    sellerSide: false,
    actionableSales: false,
    sourceSystem: 'feishu_im',
    peerLabel: 'FDE✘project（刘俊、胡子劲）',
    topicSummary: '收到 BP 与 deck，讨论项目进展并约下周碰一下',
  });
  const res2 = await run('TriageCommunicationIntake', { intake: ref('CommunicationIntake', batchFde.id) }, {
    objects: [ownerSonic(), batchFde],
    links: [{ type: 'CommunicationIntakeOwner', from: ref('CommunicationIntake', batchFde.id), to: ref('Person', 'person-sonic') }],
  });
  const p2 = res2.objects.get(`CommunicationIntake/${batchFde.id}`).properties;
  assert.equal(p2.triageState, 'decision_escalated');
  assert.equal(p2.resultObjectType, 'Decision');
  assert.ok(p2.resultObjectId);

  // Internal collaborator threads with explicit deliverable/profile cues (e.g. live 12/23 Charles Company Profile)
  // must NOT be dropped to archived_noise, while routine internal chatter still archives cleanly.
  const internalProfile = makeIntake('comm-in-internal-charles-profile', {
    relationshipClass: 'internal',
    sellerSide: false,
    actionableSales: false,
    sourceSystem: 'feishu_im',
    peerLabel: '飞书单聊·孩子与笔记',
    topicSummary: 'Charles，这两份是我们的公司 Profile，你可以先拿来参考一下，看看内容或表达上有没有需要调整的地方',
  });
  const res3 = await run('TriageCommunicationIntake', { intake: ref('CommunicationIntake', internalProfile.id) }, {
    objects: [ownerSonic(), internalProfile],
    links: [{ type: 'CommunicationIntakeOwner', from: ref('CommunicationIntake', internalProfile.id), to: ref('Person', 'person-sonic') }],
  });
  const p3 = res3.objects.get(`CommunicationIntake/${internalProfile.id}`).properties;
  assert.equal(p3.triageState, 'decision_escalated');
  assert.equal(p3.resultObjectType, 'Decision');
  assert.ok(p3.resultObjectId);

  const internalChatter = makeIntake('comm-in-internal-chatter', {
    relationshipClass: 'internal',
    sellerSide: false,
    actionableSales: false,
    sourceSystem: 'feishu_im',
    peerLabel: '飞书单聊·孩子与笔记',
    topicSummary: '好的收到，早点休息',
  });
  const res4 = await run('TriageCommunicationIntake', { intake: ref('CommunicationIntake', internalChatter.id) }, {
    objects: [ownerSonic(), internalChatter],
    links: [{ type: 'CommunicationIntakeOwner', from: ref('CommunicationIntake', internalChatter.id), to: ref('Person', 'person-sonic') }],
  });
  assert.equal(res4.objects.get(`CommunicationIntake/${internalChatter.id}`).properties.triageState, 'archived_noise');
});

test('P0 #5: Confirmed commitment enters Commitment with receipt; unconfirmed/tentative requests are rejected; tentative meetings never promote to synced', async () => {
  const makeEsc = (id, decId) => ({
    objects: [
      ownerSonic(),
      opsProject(),
      makeIntake(id, { triageState: 'decision_escalated', aipConsultationStatus: 'pending' }),
      {
        type: 'Decision',
        id: decId,
        properties: { id: decId, name: `[沟通线索待决] ${id}`, status: 'pending', optionsSummary: '' },
      },
    ],
    links: [
      { type: 'CommunicationIntakeOwner', from: ref('CommunicationIntake', id), to: ref('Person', 'person-sonic') },
      { type: 'CommunicationIntakeDecision', from: ref('CommunicationIntake', id), to: ref('Decision', decId) },
    ],
  });

  // 1. RecordCommitment directly rejects provisional confirmationState
  await assert.rejects(
    run('RecordCommitment', {
      project: ref('Project', 'proj-company-operations'),
      ownerPerson: ref('Person', 'person-sonic'),
      name: '未确认需求不能当承诺',
      deliverable: '待定材料',
      dueCondition: '待定',
      confirmationState: 'provisional',
      sourceSystem: 'feishu_im',
      sourceId: 'src-unconfirmed-1',
    }, { objects: [ownerSonic(), opsProject()] }),
    /不可直接记为正式 Commitment/,
  );

  // 2. ProposeCommunicationIntakeConsultation(create_commitment) rejects commitmentConfirmed !== true
  await assert.rejects(
    run('ProposeCommunicationIntakeConsultation', {
      intake: ref('CommunicationIntake', 'comm-in-unconfirmed-comm'),
      recommendedDisposition: 'create_commitment',
      consultationSummary: '对方提议做一个方案，但双方尚未明确答应',
      aipConfidence: 80,
      commitmentConfirmed: false,
      commitmentTitle: '未确认方案',
      commitmentDeliverable: '方案 PPT',
      commitmentDueAt: '2027-01-05T10:00:00.000Z',
    }, makeEsc('comm-in-unconfirmed-comm', 'dec-unconfirmed-comm')),
    /commitmentConfirmed=true/,
  );

  // 3. Rejects tentative wording even when commitmentConfirmed is true
  await assert.rejects(
    run('ProposeCommunicationIntakeConsultation', {
      intake: ref('CommunicationIntake', 'comm-in-tentative-comm'),
      recommendedDisposition: 'create_commitment',
      consultationSummary: '暂定下周发一版资料，待确认细节',
      aipConfidence: 82,
      commitmentConfirmed: true,
      commitmentTitle: '暂定提交材料',
      commitmentDeliverable: '方案',
      commitmentDueAt: '2027-01-05T10:00:00.000Z',
    }, makeEsc('comm-in-tentative-comm', 'dec-tentative-comm')),
    /未确认\/暂定/,
  );

  // 4. Confirmed explicit commitment succeeds and writes traceable Commitment receipt
  const charlesOrg = {
    type: 'Organization',
    id: 'org-charles-prospect',
    properties: { id: 'org-charles-prospect', name: 'Charles Advisory', orgRole: 'prospect', customerStatus: 'prospect' },
  };
  const confirmedEsc = makeEsc('comm-in-confirmed-comm', 'dec-confirmed-comm');
  confirmedEsc.objects.push(charlesOrg);
  confirmedEsc.links.push({
    type: 'CommunicationIntakeOrganization',
    from: ref('CommunicationIntake', 'comm-in-confirmed-comm'),
    to: ref('Organization', charlesOrg.id),
  });
  const resComm = await run('ProposeCommunicationIntakeConsultation', {
    intake: ref('CommunicationIntake', 'comm-in-confirmed-comm'),
    recommendedDisposition: 'create_commitment',
    consultationSummary: 'Sonic 已明确答应 Charles 在 1 月 4 日前交付新版 ManDoNothing 产品介绍 PPT',
    aipConfidence: 95,
    commitmentConfirmed: true,
    commitmentTitle: '交付新版 ManDoNothing 产品介绍 PPT',
    commitmentDeliverable: '对照 Charles 模板修订后的产品介绍 PPTX',
    commitmentDueAt: '2027-01-04T10:00:00.000Z',
    commitmentCriterion: 'Charles 收到并确认可用于 1 月 5 日前客户沟通',
  }, confirmedEsc);
  const ciComm = resComm.objects.get('CommunicationIntake/comm-in-confirmed-comm').properties;
  assert.equal(ciComm.triageState, 'signal_submitted');
  assert.equal(ciComm.resultObjectType, 'Commitment');
  assert.ok(ciComm.resultObjectId?.startsWith('com-intake-'));
  assert.match(ciComm.triageOutcome, new RegExp(`\\[回执:Commitment:${ciComm.resultObjectId}\\]`));
  assert.equal(resComm.objects.get('Decision/dec-confirmed-comm').properties.status, 'decided');
  const createdComm = resComm.objects.get(`Commitment/${ciComm.resultObjectId}`);
  assert.ok(createdComm);
  assert.equal(createdComm.properties.confirmationState, 'confirmed');
  const vComm = await handlers.get('ValidateCommunicationIntakeConsultation')(
    { intake: ref('CommunicationIntake', 'comm-in-confirmed-comm') },
    resComm.context,
  );
  assert.equal(vComm.valid, true);

  // 5. Tentative ScheduleEvent remains tentative (NEVER promoted to synced) when RecordScheduleObservation updates Feishu sync metadata
  const resTent = await run('ProposeCommunicationIntakeConsultation', {
    intake: ref('CommunicationIntake', 'comm-in-jan5-tent'),
    recommendedDisposition: 'schedule_tentative',
    consultationSummary: '与 Charles 暂定 1 月 5 日碰面，待对方确认最终时间',
    aipConfidence: 88,
    scheduleTitle: '与 Charles 暂定面聊（待确认）',
    scheduleStartAt: '2027-01-05T06:00:00.000Z',
    scheduleEndAt: '2027-01-05T07:00:00.000Z',
  }, makeEsc('comm-in-jan5-tent', 'dec-jan5-tent'));
  const ciTent = resTent.objects.get('CommunicationIntake/comm-in-jan5-tent').properties;
  assert.equal(ciTent.resultObjectType, 'ScheduleEvent');
  assert.ok(ciTent.resultObjectId?.startsWith('sched-intake-'));
  const schedRef = ref('ScheduleEvent', ciTent.resultObjectId);
  assert.equal(resTent.objects.get(`ScheduleEvent/${schedRef.id}`).properties.status, 'tentative');
  assert.equal(resTent.objects.get(`ScheduleEvent/${schedRef.id}`).properties.confirmationState, 'provisional');

  await handlers.get('RecordScheduleObservation')({
    scheduleEvent: schedRef,
    expectedRevision: 1,
    calendar: { calendarId: 'cal-company', eventId: 'fcal-tent-jan5' },
  }, resTent.context);
  const afterObs = resTent.objects.get(`ScheduleEvent/${schedRef.id}`).properties;
  assert.equal(afterObs.status, 'tentative', 'Tentative client meeting MUST NOT be auto-promoted to synced/confirmed');
  assert.equal(afterObs.calendarSyncState, 'synced');
  assert.equal(afterObs.externalCalendarEventId, 'fcal-tent-jan5');
});
