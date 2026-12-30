import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateOutreachReply, matchOutreachReview, outreachDecisionSandbox } from '../ontology/outreach-decisions.mjs';

const ref = (type, id) => ({ type, id });
const thread = ref('OutreachThread', 'T');
const dispatch = ref('ExternalDispatch', 'D');
const intake = ref('CommunicationIntake', 'I');
const time = second => `2026-01-01T00:00:0${second}.000Z`;

function fixture() {
  const channel = { channel: 'gmail', threadRef: 'mail-thread', peerFingerprint: 'peer' };
  const after = { sourceSystem: 'aip_outreach_followup', sourceId: 'T', governanceTier: 'tier2_hitl',
    operation: 'mail_send', connector: 'gws_gmail', status: 'pending_approval' };
  const review = {
    objects: [
      { ref: thread, before: { replyState: 'follow_up_due' }, after: { replyState: 'follow_up_proposed' } },
      { ref: dispatch, before: null, after },
    ],
    links: [{ type: 'ExternalDispatchOutreachThread', from: dispatch, to: thread, removed: false }],
  };
  const rows = {
    OutreachThread: { ref: thread, properties: { ...channel, lastOutboundAt: time(3), replyState: 'replied' } },
    ExternalDispatch: { ref: dispatch, revision: 3,
      properties: { ...after, status: 'dispatched', externalResourceId: 'outgoing', confirmationState: 'confirmed', updatedAt: time(2) } },
    CommunicationIntake: { ref: intake, revision: 1, properties: { ...channel, direction: 'inbound', occurredAt: time(4),
      sourceSystem: 'synthetic', sourceId: 'incoming', confirmationState: 'confirmed' } },
  };
  const objects = { async queryAll({ type, where, from, select }) {
    assert.equal(select.some(key => ['payloadJson', 'topicSummary', 'lastMessageSummary', 'dispatchReceipt'].includes(key)), false);
    if (type === dispatch.type) assert.ok(select.includes('externalResourceId'));
    if (type === thread.type) assert.deepEqual(where, { id: thread.id });
    else assert.deepEqual(from, { object: thread, link: type === intake.type ? 'latestIntake' : 'externalDispatches' });
    return rows[type] ? [rows[type]] : [];
  } };
  const metrics = { dispatchId: 'D', dispatchRevision: 3, intakeId: 'I', intakeRevision: 1, sourceId: 'incoming' };
  const observation = { decisionId: 'decision', evidence: 'synthetic', observedAt: time(4), metrics };
  const decision = { id: 'decision', decisionKind: 'OutreachReplyReview', state: 'ready_for_review',
    matchKey: 'T', name: '外联跟进 · D', approvedAt: time(1), verifyBy: time(5) };
  return { review, rows, objects, decision, observation };
}

test('仅装配隔离策略，保持原始定义和既有策略不变', () => {
  const source = { id: 'MDNCompany', functionTypes: [] };
  assert.throws(() => outreachDecisionSandbox(source, { sandboxEnabled: false }), /隔离沙箱/);
  const { document, handlers } = outreachDecisionSandbox(source, { sandboxEnabled: true });
  assert.equal(document.decisionPolicies[0].sandboxOnly, true);
  assert.deepEqual(document.functionTypes.map(f => f.apiName), [...handlers.keys()]);
  assert.deepEqual(source, { id: 'MDNCompany', functionTypes: [] });
  assert.throws(() => outreachDecisionSandbox(document, { sandboxEnabled: true }), /隔离沙箱/);
});

test('仅匹配有确定目标且新增了邮件或即时消息草稿的跟进提案', async () => {
  const sample = fixture();
  const result = await matchOutreachReview(sample, sample);
  assert.equal(result.matchKey, 'T');
  assert.deepEqual(result.context, { thread, dispatch });
  sample.rows.OutreachThread.properties.channel = 'feishu_im';
  Object.assign(sample.review.objects[1].after, { operation: 'im_send', connector: 'feishu_im' });
  assert.equal((await matchOutreachReview(sample, sample)).matched, true);
  for (const change of [
    r => r.objects.push(r.objects[0]), r => r.objects.push(r.objects[1]), r => r.links.push(r.links[0]),
    r => { r.links = []; }, r => { r.links[0].removed = true; }, r => { r.links[0].to = ref(thread.type, 'other'); },
    r => { r.objects[1].before = {}; }, r => { r.objects[1].after.sourceId = 'other'; },
    r => { r.objects[1].after.governanceTier = 'tier1_auto'; },
    r => { r.objects[1].after.operation = 'task_create'; }, r => { r.objects[1].after.connector = 'feishu_mail'; },
  ]) {
    const f = fixture();
    change(f.review);
    assert.deepEqual(await matchOutreachReview(f, f), { matched: false });
  }
});

test('复核只回传已核对的同线程入站事实，不传正文或采信自报指标', async () => {
  const f = fixture();
  f.observation.metrics.saleWon = true;
  f.observation.metrics.evidenceRefs = [{ ref: thread, revision: 999 }];
  assert.deepEqual(await evaluateOutreachReply(f, f), {
    dispatchId: dispatch.id, dispatchRevision: 3, intakeId: intake.id, intakeRevision: 1,
    channel: 'gmail', repliedAt: time(4),
    evidenceRefs: [{ ref: dispatch, revision: 3 }, { ref: intake, revision: 1 }],
  });
});

test('外发消息标识缺失或与入站同源不能确认独立回复', async () => {
  for (const externalResourceId of ['incoming', ' incoming ', undefined, null, '', '  ']) {
    const f = fixture();
    f.rows.ExternalDispatch.properties.externalResourceId = externalResourceId;
    await assert.rejects(evaluateOutreachReply(f, f), /未能核实/);
  }
  const f = fixture();
  f.observation.metrics.sourceId = ' outgoing ';
  f.rows.CommunicationIntake.properties.sourceId = ' outgoing ';
  await assert.rejects(evaluateOutreachReply(f, f), /未能核实/);
});

test('只有线程状态、派发或其他渠道记录时不能确认，缺字段、版本过期和时间倒置也应拒绝', async () => {
  for (const [target, patch] of [
    ['decision', { state: 'pending_observation' }], ['decision', { name: '外联跟进 · other' }],
    ['decision', { approvedAt: time(3) }], ['decision', { verifyBy: time(3) }],
    ['observation', { decisionId: 'other' }], ['observation', { observedAt: time(5) }],
    ['observation', { evidence: 'live_readonly' }], ['observation', { metrics: { customerReplied: true } }],
    ['metrics', { intakeRevision: 2 }], ['metrics', { dispatchRevision: 1 }], ['metrics', { sourceId: 'other' }],
    ['ExternalDispatch', { operation: 'task_create' }], ['ExternalDispatch', { status: 'queued' }],
    ['ExternalDispatch', { confirmationState: 'revoked' }], ['OutreachThread', { lastOutboundAt: time(4) }],
    ['CommunicationIntake', { direction: 'outbound' }], ['CommunicationIntake', { channel: 'wechat' }],
    ['CommunicationIntake', { peerFingerprint: 'other' }], ['CommunicationIntake', { threadRef: 'other' }],
    ['CommunicationIntake', { sourceId: null }], ['CommunicationIntake', { confirmationState: 'provisional' }],
    ['CommunicationIntake', null], ['ExternalDispatch', null],
  ]) {
    const f = fixture();
    if (!patch) delete f.rows[target];
    else Object.assign(target === 'metrics' ? f.observation.metrics : f[target] ?? f.rows[target].properties, patch);
    await assert.rejects(evaluateOutreachReply(f, f), /未能核实/, target + JSON.stringify(patch));
  }
});
