import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { register } from '../implementation.mjs';
import { makeFakeContext } from './fake-graph.mjs';

const { handlers, effects } = register();
const receipt = handlers.get('RecordExternalDispatchReceipt');
const history = handlers.get('GetOutreachFollowUpContext');
const thread = { type: 'OutreachThread', id: 'outreach-one' };
const dispatch = { type: 'ExternalDispatch', id: 'd' };
const owner = { type: 'Person', id: 'person-one' };
const request = { type: 'SalesCollateralRequest', id: 'r' };
const older = '2026-12-25T00:00:00.000Z';
const newer = '2026-12-26T00:00:00.000Z';
const outbound = { channel: 'gmail', threadRef: 'demo', peerLabel: '示例', subject: '跟进', direction: 'outbound', lastOutboundAt: older };
const linked = (type, to) => ({ type, from: dispatch, to });
const input = { dispatch, status: 'dispatched', expectedRevision: 1 };

function fixture(operation, replyState = 'follow_up_proposed') {
  return makeFakeContext({
    objects: [
      { ...thread, properties: { ...outbound, replyState, followUpAttemptCount: 1, cadenceStage: 'd3_nudge' } },
      { ...dispatch, properties: { operation, status: 'queued' } },
      { ...request, properties: { status: 'approved' } },
      { ...owner, properties: {} },
    ],
    links: [
      linked('ExternalDispatchOutreachThread', thread),
      linked('ExternalDispatchOwner', owner),
      { type: 'SalesCollateralRequestDispatch', from: request, to: dispatch },
    ],
  });
}

test('创建人工任务或派发失败只更新动作单，不计外联次数或物料交付', async () => {
  for (const [operation, status] of [['task_create', 'dispatched'], ['mail_send', 'failed']]) {
    const { graph, context } = fixture(operation);
    const before = await graph.read(thread);
    await receipt({ ...input, status }, context);
    assert.equal((await graph.read(dispatch)).properties.status, status);
    assert.deepEqual(await graph.read(thread), before);
    assert.equal((await graph.read(request)).revision, 1);
  }
});

test('邮件与消息成功派发后只推进一次，重复回调不重复计次', async () => {
  for (const operation of ['mail_send', 'im_send']) {
    const { graph, context } = fixture(operation);
    await receipt(input, context);
    await receipt(input, context);
    const row = await graph.read(thread);
    assert.equal(row.revision, 2);
    assert.equal(row.properties.replyState, 'follow_up_sent');
    assert.equal(row.properties.followUpAttemptCount, 2);
    assert.equal((await graph.read(request)).properties.status, 'delivered');
  }
});

test('迟到回执不能重启已回复或已结束的线程，物料回执独立生效', async () => {
  for (const state of ['replied', 'closed', 'dormant', 'bounced']) {
    const { graph, context, objects } = fixture('mail_send', state);
    const before = await graph.read(thread);
    await receipt(input, context);
    assert.equal((await graph.read(dispatch)).properties.status, 'dispatched');
    assert.deepEqual(await graph.read(thread), before);
    assert.equal(objects.size, 4);
    assert.equal((await graph.read(request)).properties.status, 'delivered');
  }
});

test('首次成功发信且没有已有线程时仍创建真实关联', async () => {
  const { graph, context } = makeFakeContext({
    objects: [
      { ...dispatch, properties: { status: 'queued', operation: 'mail_send', connector: 'gws_gmail', name: '邮件', targetSummary: '测试' } },
      { ...owner, properties: {} },
    ],
    links: [linked('ExternalDispatchOwner', owner)],
  });
  await receipt({ ...input, externalResourceId: 'initial' }, context);
  const [first] = await graph.follow(dispatch, 'outreachThread');
  assert.equal(first.properties.threadRef, 'initial');
  assert.equal(first.properties.replyState, 'awaiting_reply');
  assert.equal(first.properties.followUpAttemptCount, 0);
});

test('首封邮件建立关联后，后续提案仅沿用单一明确、可见的邮件地址', async () => {
  const organization = { type: 'Organization', id: 'org-demo' };
  const email = 'original@example.invalid';
  for (const to of [email, [email], email + ',other@example.invalid', [email, 'other@example.invalid'], ['o***@example.invalid'], ['示例公司'], ['pending@example.invalid'], null]) {
    const { graph, context } = makeFakeContext({
      objects: [
        { ...dispatch, properties: { status: 'queued', operation: 'mail_send', connector: 'feishu_mail',
          name: '邮件', targetSummary: '示例', payloadJson: to ? JSON.stringify({ to }) : undefined } },
        { ...owner, properties: {} }, { ...organization, properties: { name: '示例公司' } },
      ],
      links: [linked('ExternalDispatchOwner', owner), linked('ExternalDispatchOrganization', organization)],
    });
    await receipt({ ...input, externalResourceId: 'initial' }, context);
    const [first] = await graph.follow(dispatch, 'outreachThread');
    const followUp = { thread: first.ref, cadenceStage: 'd3_nudge', strategyAction: 'send_follow_up',
      followUpStrategySummary: '同一线程根据此前邮件进行人工复核', draftSubject: 'Follow-up', draftBody: 'Please reply by email.' };
    const visible = await history({ thread: first.ref }, context);
    assert.doesNotMatch(JSON.stringify(visible), /@example/);
    if (to !== email && (to?.length !== 1 || to[0] !== email)) {
      await assert.rejects(handlers.get('ProposeOutreachFollowUp')(followUp, context), /明确指定跟进收件人/);
      assert.equal((await graph.read(first.ref)).properties.replyState, 'awaiting_reply');
      followUp.recipientAddressOrChatId = 'confirmed@example.invalid';
    }
    await handlers.get('ProposeOutreachFollowUp')(followUp, context);
    const [draft] = await graph.queryAll({ type: 'ExternalDispatch', where: { status: 'pending_approval' } });
    assert.deepEqual(JSON.parse(draft.properties.payloadJson).to, [followUp.recipientAddressOrChatId || email]);
  }
});

test('原始邮件目标按真实派发关系取值，查询出错不能推断收件人', async () => {
  const { graph, context } = makeFakeContext({
    objects: [{ ...owner, properties: {} }, { ...dispatch, properties: {
      status: 'dispatched', operation: 'mail_send', connector: 'feishu_mail',
      payloadJson: JSON.stringify({ to: ['unrelated@example.invalid'] }),
    } }],
  });
  const ref = await handlers.get('UpsertOutreachThread')({ ...outbound, channel: 'feishu_mail',
    ownerPerson: owner, sourceId: dispatch.id, peerLabel: '原联系人' }, context);
  const propose = () => handlers.get('ProposeOutreachFollowUp')({
    thread: ref, cadenceStage: 'd3_nudge', strategyAction: 'send_follow_up',
    followUpStrategySummary: '沿用原有联系人标识，草稿等待人工确认', draftSubject: 'Update', draftBody: 'Please reply by email.',
  }, context);
  const query = graph.queryAll;
  graph.queryAll = async args => {
    if (args.select?.includes('payloadJson')) throw new Error('回查失败');
    return query(args);
  };
  await assert.rejects(propose(), /回查失败/);
  graph.queryAll = query;
  await propose();
  const [draft] = await graph.queryAll({ type: 'ExternalDispatch', where: { status: 'pending_approval' } });
  assert.deepEqual(JSON.parse(draft.properties.payloadJson).to, ['原联系人']);
});

test('日历回执仍更新绑定日程', async () => {
  const schedule = { type: 'ScheduleEvent', id: 's' };
  const { graph, context } = makeFakeContext({
    objects: [
      { ...dispatch, properties: { status: 'queued', operation: 'calendar_create', payloadJson: '{}' } },
      { ...schedule, properties: { status: 'tentative' } },
    ],
    links: [linked('ExternalDispatchScheduleEvent', schedule)],
  });
  await receipt({ ...input, externalResourceId: 'event' }, context);
  assert.equal((await graph.read(schedule)).properties.externalCalendarEventId, 'event');
});

test('已有提案只在更新的外发事实到达时计次，同一时间的时区变体及旧消息无效', async () => {
  const { context, graph } = makeFakeContext({ objects: [{ ...owner, properties: {} }] });
  const upsert = lastOutboundAt => handlers.get('UpsertOutreachThread')({ ...outbound, ownerPerson: owner, lastOutboundAt }, context);
  const ref = await upsert(older);
  await graph.edit(ref, 1, { replyState: 'follow_up_proposed', nextFollowUpAt: newer });
  for (const timestamp of [older, '2026-12-25T08:00:00+08:00', '2026-12-21T12:00:00Z']) {
    await upsert(timestamp);
    const { properties } = await graph.read(ref);
    assert.equal(properties.replyState, 'follow_up_proposed');
    assert.equal(properties.followUpAttemptCount, 0);
    assert.equal(properties.lastOutboundAt, older);
    assert.equal(properties.nextFollowUpAt, newer);
  }
  await upsert(newer);
  await upsert(newer);
  const { properties } = await graph.read(ref);
  assert.equal(properties.replyState, 'follow_up_sent');
  assert.equal(properties.followUpAttemptCount, 1);
});

test('双向旧快照和单向补录分别合并收发时间，历史活动不覆盖最新摘要或线索', async () => {
  const current = { type: 'CommunicationIntake', id: 'current' };
  const stale = { type: 'CommunicationIntake', id: 'stale' };
  const { context, graph } = makeFakeContext({
    objects: [owner, current, stale].map(ref => ({ ...ref, properties: {} })),
  });
  const upsert = fields => handlers.get('UpsertOutreachThread')({
    ...outbound, ownerPerson: owner, direction: 'bidirectional', lastOutboundAt: newer, ...fields,
  }, context);
  const reply = '2026-12-27T00:00:00.000Z';
  const sent = '2026-12-28T00:00:00.000Z';
  const ref = await upsert({ lastInboundAt: reply, occurredAt: reply, lastMessageSummary: '最新回复', latestIntake: current });
  for (const fields of [
    { lastOutboundAt: '2026-12-21T00:00:00Z', lastInboundAt: '2026-12-22T00:00:00Z' },
    { direction: 'inbound', lastOutboundAt: undefined, lastInboundAt: '2026-12-27T08:00:00+08:00' },
    { direction: 'outbound', lastOutboundAt: older },
  ]) {
    await upsert({ ...fields, occurredAt: older, lastMessageSummary: '历史摘要', latestIntake: stale });
    const { properties } = await graph.read(ref);
    assert.equal(properties.replyState, 'replied');
    assert.equal(properties.lastOutboundAt, newer);
    assert.equal(properties.lastInboundAt, reply);
    assert.equal(properties.occurredAt, reply);
    assert.equal(properties.lastMessageSummary, '最新回复');
    assert.deepEqual((await graph.follow(ref, 'latestIntake')).map(row => row.ref), [current]);
  }
  await upsert({ lastOutboundAt: sent, lastInboundAt: older, occurredAt: sent, lastMessageSummary: '新邮件' });
  const { properties } = await graph.read(ref);
  assert.equal(properties.replyState, 'awaiting_reply');
  assert.equal(properties.lastInboundAt, reply);
  assert.equal(properties.lastOutboundAt, sent);
  assert.equal(properties.lastMessageSummary, '新邮件');
  assert.equal(properties.occurredAt, sent);
});

test('单向补录能补齐历史收发事实，缺少消息时间的新回复使用其活动时间', async () => {
  const { context, graph } = makeFakeContext({ objects: [{ ...owner, properties: {} }] });
  const upsert = fields => handlers.get('UpsertOutreachThread')({
    ...outbound, ownerPerson: owner, lastOutboundAt: undefined, ...fields,
  }, context);
  const ref = await upsert({ occurredAt: newer, lastMessageSummary: '已发出' });
  await upsert({ direction: 'inbound', occurredAt: older, lastMessageSummary: '历史来信' });
  const { properties } = await graph.read(ref);
  assert.equal(properties.lastInboundAt, older);
  assert.equal(properties.lastOutboundAt, newer);
  assert.equal(properties.replyState, 'awaiting_reply');
  assert.equal(properties.lastMessageSummary, '已发出');
  const reply = '2026-12-27T00:00:00Z';
  await upsert({ direction: 'inbound', occurredAt: reply, lastMessageSummary: '客户已回复' });
  const after = (await graph.read(ref)).properties;
  assert.equal(after.lastInboundAt, reply);
  assert.equal(after.lastOutboundAt, newer);
  assert.equal(after.replyState, 'replied');
  assert.equal(after.lastMessageSummary, '客户已回复');
});

test('同一最新入站补齐缺失关联时才重查对应范围，旧线索不能改写现有关联', async () => {
  const current = { type: 'CommunicationIntake', id: 'current' };
  const stale = { type: 'CommunicationIntake', id: 'stale' };
  for (const scope of ['organization', 'opportunity']) {
    const target = { type: scope === 'organization' ? 'Organization' : 'Opportunity', id: 'current' };
    const other = { ...target, id: 'other' };
    const { context, graph } = makeFakeContext({
      objects: [owner, current, stale, target, other].map(ref => ({ ...ref, properties: {} })),
    });
    const upsert = fields => handlers.get('UpsertOutreachThread')({ ...outbound, ownerPerson: owner, ...fields }, context);
    const mail = await upsert({ [scope]: target, lastOutboundAt: newer });
    const incoming = { channel: 'feishu_im', direction: 'inbound', lastOutboundAt: undefined, occurredAt: '2026-12-27T00:00:00Z' };
    const im = await upsert(incoming);
    const follow = graph.follow;
    let scans = 0;
    graph.follow = async (ref, name) => {
      if (name === 'outreachThreads') scans++;
      return follow(ref, name);
    };
    await upsert({ ...incoming, occurredAt: older, [scope]: other, latestIntake: stale });
    assert.equal((await graph.follow(im, 'latestIntake')).length, 0);
    assert.equal((await graph.follow(im, scope)).length, 0);
    await upsert({ ...incoming, occurredAt: '2026-12-27T08:00:00+08:00', [scope]: target, latestIntake: current });
    assert.equal((await graph.read(mail)).properties.replyState, 'replied');
    await upsert({ ...incoming, [scope]: target, latestIntake: current });
    await upsert({ ...incoming, [scope]: other, latestIntake: stale });
    await upsert({ ...incoming, occurredAt: older, [scope]: other, latestIntake: stale });
    assert.equal(scans, 1);
    assert.deepEqual((await graph.follow(im, scope)).map(row => row.ref), [target]);
    assert.deepEqual((await graph.follow(im, 'latestIntake')).map(row => row.ref), [current]);
  }
});

test('首次入站同时给出矛盾的公司和商机时不创建线程或结算邮件', async () => {
  const [orgX, orgY] = ['x', 'y'].map(id => ({ type: 'Organization', id }));
  const opportunity = { type: 'Opportunity', id: 'b' };
  const { context, graph } = makeFakeContext({
    objects: [owner, orgX, orgY, opportunity].map(ref => ({ ...ref, properties: {} })),
    links: [{ type: 'OpportunityOrganization', from: opportunity, to: orgY }],
  });
  const upsert = fields => handlers.get('UpsertOutreachThread')({ ...outbound, ownerPerson: owner, opportunity, ...fields }, context);
  const mail = await upsert({ organization: orgY });
  await assert.rejects(upsert({ organization: orgX, channel: 'feishu_im', direction: 'inbound', lastOutboundAt: undefined, occurredAt: newer }));
  assert.deepEqual((await graph.queryAll({ type: 'OutreachThread' })).map(row => row.ref), [mail]);
  assert.equal((await graph.read(mail)).properties.replyState, 'awaiting_reply');
});

for (const sameInbound of [true, false]) {
  test(`${sameInbound ? '等时补商机' : '新入站补商机'}时拒绝跨公司归属，只结算本公司商机`, async () => {
    const [orgX, orgY] = ['x', 'y'].map(id => ({ type: 'Organization', id }));
    const [oppA, oppB] = ['a', 'b'].map(id => ({ type: 'Opportunity', id }));
    const { context, graph } = makeFakeContext({
      objects: [owner, orgX, orgY, oppA, oppB].map(ref => ({ ...ref, properties: {} })),
      links: [
        { type: 'OpportunityOrganization', from: oppA, to: orgX },
        { type: 'OpportunityOrganization', from: oppB, to: orgY },
      ],
    });
    const upsert = fields => handlers.get('UpsertOutreachThread')({ ...outbound, ownerPerson: owner, ...fields }, context);
    const incoming = { channel: 'feishu_im', direction: 'inbound', lastOutboundAt: undefined, occurredAt: newer };
    const im = await upsert({ ...(sameInbound ? incoming : { channel: incoming.channel }), organization: orgX });
    const mailA = await upsert({ threadRef: 'mail-a', organization: orgX, opportunity: oppA });
    const mailB = await upsert({ threadRef: 'mail-b', organization: orgY, opportunity: oppB });
    const before = await graph.read(im);
    const other = await graph.read(mailB);
    for (const fields of [{ opportunity: oppB }, { organization: orgX, opportunity: oppB }]) {
      await upsert({ ...incoming, ...fields });
      assert.deepEqual(await graph.read(mailB), other);
      assert.deepEqual(await graph.read(im), before);
      assert.deepEqual(await graph.follow(im, 'opportunity'), []);
      assert.equal((await graph.read(mailA)).properties.replyState, 'awaiting_reply');
    }
    await upsert({ ...incoming, opportunity: oppA });
    assert.deepEqual((await graph.follow(im, 'opportunity')).map(row => row.ref), [oppA]);
    assert.deepEqual((await graph.follow(im, 'organization')).map(row => row.ref), [orgX]);
    assert.equal((await graph.read(mailA)).properties.replyState, 'replied');
    assert.deepEqual(await graph.read(mailB), other);
  });

  test(`${sameInbound ? '等时补公司' : '新入站只提供公司'}时沿用线程已有商机，不关闭同公司其他商机的邮件`, async () => {
    const organization = { type: 'Organization', id: 'x' };
    const unrelated = { type: 'Organization', id: 'y' };
    const [oppA, oppB] = ['a', 'b'].map(id => ({ type: 'Opportunity', id }));
    const { context, graph } = makeFakeContext({
      objects: [owner, organization, unrelated, oppA, oppB].map(ref => ({ ...ref, properties: {} })),
      links: [oppA, oppB].map(from => ({ type: 'OpportunityOrganization', from, to: organization })),
    });
    const upsert = fields => handlers.get('UpsertOutreachThread')({ ...outbound, ownerPerson: owner, ...fields }, context);
    const mailA = await upsert({ threadRef: 'mail-a', organization, opportunity: oppA });
    const mailB = await upsert({ threadRef: 'mail-b', organization, opportunity: oppB });
    const mailY = await upsert({ threadRef: 'mail-y', organization: unrelated });
    const before = await graph.read(mailB);
    const incoming = { channel: 'feishu_im', direction: 'inbound', lastOutboundAt: undefined, occurredAt: newer };
    const im = await upsert({ ...(sameInbound ? incoming : { channel: incoming.channel }), opportunity: oppA });
    await upsert({ ...incoming, organization: unrelated });
    assert.deepEqual(await graph.follow(im, 'organization'), []);
    assert.equal((await graph.read(mailY)).properties.replyState, 'awaiting_reply');
    assert.equal((await graph.read(mailA)).properties.replyState, sameInbound ? 'replied' : 'awaiting_reply');
    await upsert({ ...incoming, organization });
    assert.deepEqual(await graph.read(mailB), before);
    assert.equal((await graph.read(mailA)).properties.replyState, 'replied');
    assert.deepEqual((await graph.follow(im, 'opportunity')).map(row => row.ref), [oppA]);
    assert.deepEqual((await graph.follow(im, 'organization')).map(row => row.ref), [organization]);
  });
}

test('等时补录先核对整组归属，任何冲突都不能补入其他商机或把其邮件判为已回复', async () => {
  const [orgA, orgB] = ['a', 'b'].map(id => ({ type: 'Organization', id }));
  const [oppA, oppB] = ['a', 'b'].map(id => ({ type: 'Opportunity', id }));
  const [intakeA, intakeB] = ['a', 'b'].map(id => ({ type: 'CommunicationIntake', id }));
  const { context, graph } = makeFakeContext({
    objects: [owner, orgA, orgB, oppA, oppB, intakeA, intakeB].map(ref => ({ ...ref, properties: {} })),
  });
  const upsert = fields => handlers.get('UpsertOutreachThread')({ ...outbound, ownerPerson: owner, ...fields }, context);
  const mailB = await upsert({ opportunity: oppB });
  const mailA = await upsert({ threadRef: 'mail-a', opportunity: oppA });
  const incoming = { channel: 'feishu_im', direction: 'inbound', lastOutboundAt: undefined, occurredAt: newer,
    organization: orgA, latestIntake: intakeA };
  const im = await upsert(incoming);
  for (const conflict of [{ organization: orgB, latestIntake: intakeB }, { organization: orgB }, { latestIntake: intakeB }]) {
    await upsert({ ...incoming, opportunity: oppB, ...conflict });
    assert.deepEqual(await graph.follow(im, 'opportunity'), []);
    assert.equal((await graph.read(mailB)).properties.replyState, 'awaiting_reply');
  }
  await upsert({ ...incoming, opportunity: oppA });
  assert.deepEqual((await graph.follow(im, 'opportunity')).map(row => row.ref), [oppA]);
  assert.equal((await graph.read(mailA)).properties.replyState, 'replied');
  assert.equal((await graph.read(mailB)).properties.replyState, 'awaiting_reply');
});

test('重放旧外发或等时外发不会唤醒休眠和退信线程，新活动和明确人工状态仍生效', async () => {
  for (const replyState of ['dormant', 'bounced']) {
    const { context, graph } = makeFakeContext({ objects: [{ ...owner, properties: {} }] });
    const upsert = fields => handlers.get('UpsertOutreachThread')({ ...outbound, ownerPerson: owner, ...fields }, context);
    const ref = await upsert({ lastOutboundAt: newer, forceReplyState: replyState });
    for (const lastOutboundAt of [older, '2026-12-26T08:00:00+08:00']) {
      await upsert({ lastOutboundAt });
      assert.equal((await graph.read(ref)).properties.replyState, replyState);
    }
    await upsert({ lastOutboundAt: newer, forceReplyState: 'awaiting_reply' });
    assert.equal((await graph.read(ref)).properties.replyState, 'awaiting_reply');
    await upsert({ lastOutboundAt: newer, forceReplyState: replyState });
    await upsert({ lastOutboundAt: '2026-12-27T00:00:00Z' });
    assert.equal((await graph.read(ref)).properties.replyState, 'awaiting_reply');
  }
});

test('只读取关联线程的可见派发事实，按更新时间和 ID 稳定排序，不推断客户回复', async () => {
  const rows = [
    ['old', { operation: 'mail_send', updatedAt: older, confirmationState: 'confirmed' }],
    ['task', { operation: 'task_create', updatedAt: '2026-12-26T08:00:00+08:00', recordedAt: older }],
    ['masked', {}],
    ['im', { operation: 'im_send', updatedAt: newer }],
    ['queued', { operation: 'mail_send', status: 'queued', recordedAt: older }],
  ].map(([id, fields]) => ({
    ...dispatch, id, properties: { name: id, status: 'dispatched', targetSummary: '摘要', ...fields,
      payloadJson: 'private', dispatchReceipt: 'private', approvalNote: 'private', externalResourceId: 'private' },
  }));
  for (const order of [rows, [...rows].reverse()]) {
    const { graph, context } = makeFakeContext({
      objects: [{ ...thread, properties: { ...outbound, replyState: 'replied' } }, ...order, { ...dispatch, properties: {} }],
      links: rows.map(({ type, id }) => ({ type: 'ExternalDispatchOutreachThread', from: { type, id }, to: thread })),
    });
    let reads = 0;
    const query = graph.queryAll;
    graph.queryAll = async args => {
      if (args.type === 'ExternalDispatch') {
        reads++;
        assert.deepEqual(args.from, { object: thread, link: 'externalDispatches' });
        assert.doesNotMatch(JSON.stringify(args.select), /payloadJson|dispatchReceipt|approvalNote|externalResourceId/);
      }
      return query(args);
    };
    const { priorDispatches: list } = await history({ thread }, context);
    assert.equal(reads, 1);
    assert.deepEqual(list.map(d => d.id), ['im', 'task', 'old', 'queued', 'masked']);
    assert.deepEqual(list.map(d => d.dispatchOutcome), ['message_dispatched', 'task_created', 'message_dispatched', null, null]);
    assert.equal(list[1].recordedAt, older);
    assert.equal(Date.parse(list[1].updatedAt), Date.parse(newer));
    assert.equal(list[2].confirmationState, 'confirmed');
    assert.equal(list[4].confirmationState, null);
    assert.equal(list[4].updatedAt, null);
    assert.doesNotMatch(JSON.stringify(list), /private|replied/);
  }
});

function stubMail(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-connector-stub-'));
  const env = process.env;
  t.after(() => {
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, 'lark-cli'), '#!/bin/sh\necho \'{"ok":true,"data":{"message_id":"demo"}}\'\n', { mode: 0o700 });
  process.env = { ...env, PATH: dir, MDN_EFFECT_CALLBACK_TOKEN: 'local-stub', MDN_EFFECT_CALLBACK_SKIP: '0', MDN_EFFECT_CALLBACK_URL: 'http://127.0.0.1' };
  return () => effects.get('FeishuConnectorEffect')({
    operation: 'mail_send', args: { to: ['synthetic@example.invalid'], subject: '示例', body: '测试' },
    callback: { homeDir: dir, dispatchId: dispatch.id },
  }, { idempotencyKey: 'local' });
}

test('首次发信回执已建线程和关联时，无组织、非跟进来源的邮件同步也不重复创建', async t => {
  const send = stubMail(t);
  const { context, graph } = makeFakeContext({
    objects: [
      { ...dispatch, properties: { status: 'queued', operation: 'mail_send', connector: 'feishu_mail',
        sourceId: 'proposal-demo', name: '邮件', targetSummary: '示例' } },
      { ...owner, id: 'person-sonic', properties: {} },
      { ...owner, properties: {} },
    ],
    links: [linked('ExternalDispatchOwner', owner)],
  });
  const actions = [];
  const queries = [];
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    const { query, action, input } = JSON.parse(body);
    if (query) {
      queries.push(query.type);
      return Response.json({ items: await graph.queryAll(query) });
    }
    actions.push(action);
    await handlers.get(action)(input, context);
    return Response.json({});
  });
  assert.equal(await send(), 'completed');
  const [first] = await graph.follow(dispatch, 'outreachThread');
  assert.equal(first.properties.threadRef, 'demo');
  const rows = await graph.queryAll({ type: 'OutreachThread' });
  assert.deepEqual(rows.map(row => row.properties.threadRef), ['demo']);
  assert.deepEqual(actions, ['RecordExternalDispatchReceipt']);
  assert.deepEqual(queries, ['ExternalDispatch', 'ExternalDispatch', 'OutreachThread']);
});

test('邮件同步核对派发状态及真实线程链接，已处理的回执无需再次 Upsert', async t => {
  const send = stubMail(t);
  const actions = [];
  let linked;
  let status;
  let state;
  let source;
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    const { query, action } = JSON.parse(body);
    if (action) actions.push(action);
    if (query?.type === 'ExternalDispatch') return Response.json({ items: [
      { ref: dispatch, revision: 2, properties: { ...source, status } },
    ] });
    if (query?.type === 'OutreachThread') {
      if (linked === null && query.from) return new Response(null, { status: 503 });
      const found = !query.from || (linked && query.from.object.id === dispatch.id && query.from.link === 'outreachThread');
      return Response.json({ items: found ? [{ ref: { ...thread, id: source.sourceId }, properties: { ...outbound, replyState: state } }] : [] });
    }
    return Response.json({ items: [] });
  });
  for (const [hasLink, dispatchState, replyState, update, origin] of [
    [true, 'dispatched', 'follow_up_sent', false],
    [true, 'dispatched', 'follow_up_sent', false, { sourceSystem: 'aip_outreach_followup', sourceId: 'custom-id' }],
    [true, 'dispatched', 'replied', false],
    [false, 'dispatched', 'follow_up_proposed', true],
    [true, 'queued', 'follow_up_proposed', false],
    [false, 'failed', 'follow_up_proposed', false],
    [null, 'dispatched', 'follow_up_proposed', false],
  ]) {
    actions.length = 0;
    source = origin ?? { sourceId: thread.id };
    linked = hasLink;
    status = dispatchState;
    state = replyState;
    await send();
    assert.deepEqual(actions, update ? ['RecordExternalDispatchReceipt', 'UpsertOutreachThread'] : ['RecordExternalDispatchReceipt']);
  }
});
