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

test('邮件同步核对派发状态及真实线程链接，已处理的回执无需再次 Upsert', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-connector-stub-'));
  const env = process.env;
  t.after(() => {
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, 'lark-cli'), '#!/bin/sh\necho \'{"ok":true,"data":{"message_id":"demo"}}\'\n', { mode: 0o700 });
  process.env = { ...env, PATH: dir, MDN_EFFECT_CALLBACK_TOKEN: 'local-stub', MDN_EFFECT_CALLBACK_SKIP: '0', MDN_EFFECT_CALLBACK_URL: 'http://127.0.0.1' };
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
    [true, 'queued', 'follow_up_proposed', true],
  ]) {
    actions.length = 0;
    source = origin ?? { sourceId: thread.id };
    linked = hasLink;
    status = dispatchState;
    state = replyState;
    await effects.get('FeishuConnectorEffect')({
      operation: 'mail_send', args: { to: ['synthetic@example.invalid'], subject: '示例', body: '测试' },
      callback: { homeDir: dir, dispatchId: dispatch.id },
    }, { idempotencyKey: 'local' });
    assert.deepEqual(actions, update ? ['RecordExternalDispatchReceipt', 'UpsertOutreachThread'] : ['RecordExternalDispatchReceipt']);
  }
});
