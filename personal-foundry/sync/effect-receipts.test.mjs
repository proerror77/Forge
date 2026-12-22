import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { register } from '../implementation.mjs';
import { buildFeishuTaskSyncRequest, planPersonalCalendarOutboundSync, planPersonalTaskOutboundSync } from './sync-personal-life.mjs';

// 测试仅使用临时命令和内存网关，禁止真实消息、网络和主机身份。
function fixture(t, gws = false) {
  const dir = mkdtempSync(join(tmpdir(), 'receipt-only-'));
  const log = join(dir, 'calls');
  const previous = process.env;
  process.env = {
    PATH: dir, HOME: dir, PERSONAL_EFFECT_CALLBACK_TOKEN: 'synthetic-fixture',
    OUTPUT: JSON.stringify(gws ? { id: 'remote-1' } : { ok: true, data: { message_id: 'remote-1' } }),
  };
  t.after(() => {
    process.env = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, gws ? 'python3' : 'lark-cli'), `#!${process.execPath}
const read = process.argv.slice(2, 5).join(' ') === 'task tasks get';
require('node:fs').appendFileSync(${JSON.stringify(log)}, read ? 'R' : 'W');
if (process.env.SLOW) setTimeout(() => {}, 10000);
else console.log(read ? process.env.READBACK : process.env.OUTPUT);
`, { mode: 0o700 });
  const operation = gws ? 'drive_create_folder' : 'self_notify';
  const connector = gws ? 'gws_drive' : 'feishu_im';
  const args = gws ? { name: 'private-sample' } : { text: 'private-sample' };
  const payload = {
    connector, operation, syncRecordId: 'sync-1', args, governanceTier: 'tier1_auto',
    callback: { receiptProtocol: 2, homeDir: dir, syncRecordId: 'sync-1', gatewayUrl: 'http://127.0.0.1:4781' },
  };
  const record = {
    revision: 1, ref: { type: 'ExternalSyncRecord', id: 'sync-1' },
    properties: { status: 'queued', connector, operation, governanceTier: 'tier1_auto', payloadJson: JSON.stringify(args) },
  };
  const client = {
    payload, record, dir, writes: [], calls: () => existsSync(log) ? readFileSync(log, 'utf8').length : 0,
    operations: () => readFileSync(log, 'utf8'),
    run: (signal, idempotencyKey = 'effect-1') => register().effects
      .get(gws ? 'GwsConnectorEffectV2' : 'FeishuConnectorEffectV2')(payload, { signal, idempotencyKey }),
  };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.origin, 'http://127.0.0.1:4781');
    assert.equal(options.redirect, 'error');
    options.signal.throwIfAborted();
    if (url.pathname === '/ontology/query') {
      const { query } = JSON.parse(options.body);
      if (query.filter?.property === 'externalCalendarEventId') {
        assert.equal(query.filter.op, 'contains');
        assert.equal(query.filter.value, client.payload.args.eventId);
        return Response.json(client.ownerPage ?? { items: [client.source, ...(client.otherOwners ?? [])] });
      }
      if (query.filter?.property === 'externalResourceId') {
        assert.equal(query.filter.op, 'contains');
        assert.equal(query.filter.value, client.payload.args.eventId);
        assert.deepEqual(query.where, { connector: 'feishu_calendar', status: 'dispatched' });
        return Response.json(client.claimPage ?? { items: [] });
      }
      if (query.from?.object.id === 'claim') {
        assert.equal(query.from.link, 'event');
        return Response.json(client.claimLinks);
      }
      if (!query.from) return Response.json({ items: [record] });
      assert.deepEqual(query.from.object, record.ref);
      assert.equal(query.from.link, query.type.toLowerCase());
      return Response.json({ items: query.type === client.source.ref.type ? [client.source] : [] });
    }
    assert.equal(url.pathname, '/ontology/actions');
    const action = JSON.parse(options.body);
    assert.equal(action.action, 'RecordExternalSyncReceipt');
    const { outcome, externalResourceId, errorMessage } = action.input;
    client.writes.push(action);
    if (client.offline) return Response.json({}, { status: 503 });
    if (!client.noop) {
      record.revision++;
      Object.assign(record.properties, { status: outcome, externalResourceId, errorMessage });
    }
    if (client.lost) throw new Error('lost acknowledgement');
    return Response.json({ ok: true });
  });
  return client;
}

test('发送超时后使用独立信号写入待核验结果，重启后不重复发送', async t => {
  const c = fixture(t);
  process.env.SLOW = '1';
  const abort = new AbortController();
  const result = assert.rejects(c.run(abort.signal), /DELIVERY_UNKNOWN/);
  for (let i = 0; i < 500 && !c.calls(); i++) await wait(10);
  assert.equal(c.calls(), 1);
  await assert.rejects(c.run(), /in progress/);
  abort.abort(new DOMException('timed out', 'TimeoutError'));
  await result;
  assert.equal(c.writes.length, 1);
  assert.equal(c.record.properties.status, 'failed');
  assert.match(c.record.properties.errorMessage, /^DELIVERY_UNKNOWN/);
  await assert.rejects(c.run(), /DELIVERY_UNKNOWN/);
  assert.equal(c.calls(), 1);
  assert.equal(c.writes.length, 1);
});

for (const gws of [false, true]) {
  test(`${gws ? 'GWS' : '飞书'} 已送达但网关拒绝回执，只补回执`, async t => {
    const c = fixture(t, gws);
    c.offline = true;
    await assert.rejects(c.run(), { retryable: true });
    assert.equal(c.record.properties.status, 'queued');
    // Foundry dispatches by the stored name. A pre-v2 worker has no matching handler.
    const legacy = gws ? 'GwsConnectorEffect' : 'FeishuConnectorEffect';
    const registry = register().effects;
    assert.equal(registry.has(legacy), false);
    assert.equal(registry.has(legacy + 'V2'), true);
    c.offline = false;
    assert.equal(await c.run(), 'completed');
    assert.equal(await c.run(), 'completed');
    assert.equal(c.calls(), 1);
    assert.equal(c.writes.length, 2);
    assert.deepEqual(c.writes[0], c.writes[1]);
    assert.equal(c.record.properties.externalResourceId, 'remote-1');
    const dir = join(c.dir, 'effect-receipts-v2');
    for (const file of readdirSync(dir)) {
      assert.doesNotMatch(readFileSync(join(dir, file), 'utf8'), /private-sample|synthetic-fixture/);
    }
    await assert.rejects(c.run(undefined, 'different-effect'), /identity mismatch/);
    assert.equal(c.calls(), 1);
  });
}

test('HTTP 成功未写入与提交后响应丢失分别复核', async t => {
  const c = fixture(t);
  c.noop = true;
  await assert.rejects(c.run(), { retryable: true });
  c.noop = false;
  c.lost = true;
  await assert.rejects(c.run(), { retryable: true });
  assert.equal(await c.run(), 'completed');
  assert.equal(c.writes.length, 2);
  assert.equal(c.calls(), 1);
  c.record.properties.externalResourceId = 'wrong';
  await assert.rejects(c.run(), { retryable: true });
});

test('旧消息、载荷漂移、缺少身份、取消及绕过回执均在投递前阻断', async t => {
  const c = fixture(t);
  delete c.payload.callback.receiptProtocol;
  await assert.rejects(c.run(), /reconciliation/);
  c.payload.callback.receiptProtocol = 2;
  c.record.properties.operation = 'wrong';
  await assert.rejects(c.run(), /preflight failed/);
  c.record.properties.operation = 'self_notify';
  await assert.rejects(c.run(AbortSignal.abort()), { name: 'AbortError' });
  process.env.MDN_EFFECT_CALLBACK_SKIP = '1';
  await assert.rejects(c.run(), /reconciliation/);
  delete process.env.MDN_EFFECT_CALLBACK_SKIP;
  delete process.env.PERSONAL_EFFECT_CALLBACK_TOKEN;
  await assert.rejects(c.run(), /identity/);
  assert.equal(c.calls(), 0);
});

test('无提供方回执 ID 不能伪造成功，也不重发', async t => {
  const c = fixture(t);
  process.env.OUTPUT = '{"ok":true,"data":{}}';
  await assert.rejects(c.run(), /DELIVERY_UNKNOWN/);
  await assert.rejects(c.run(), /DELIVERY_UNKNOWN/);
  assert.equal(c.calls(), 1);
  assert.equal(c.writes[0].input.externalResourceId, undefined);
});

test('未明确送达的回执没有成功时间，也不能再次提交同一任务', async () => {
  const { handlers } = register();
  const syncRecord = { type: 'ExternalSyncRecord', id: 'test' };
  const task = { type: 'Task', id: 't-1' };
  let change;
  const graph = {
    read: async () => ({ properties: { status: 'queued' } }),
    follow: async () => [],
    edit: async (_, revision, values) => { assert.equal(revision, 1); change = values; },
    queryAll: async () => [],
  };
  const context = { edit: (_, apply) => apply(graph), now: new Date().toISOString() };
  await handlers.get('RecordExternalSyncReceiptImpl')({
    syncRecord, expectedRevision: 1, outcome: 'failed',
    errorMessage: 'DELIVERY_UNKNOWN: verify provider before any further delivery',
  }, context);
  assert.equal(change.status, 'failed');
  assert.equal(change.dispatchedAt, undefined);
  graph.follow = async () => [{ properties: { ...change, connector: 'feishu_task' } }];
  await assert.rejects(handlers.get('RequestSelfSyncImpl')({
    syncRecordId: 'new-id', task, title: '测试任务', targetSummary: '测试任务',
    operation: 'task_create', connector: 'feishu_task', payloadJson: '{"summary":"测试任务"}',
  }, context), /previous unknown delivery/);
});

test('个人日历保护拒绝无权访问的日历，保留原日历核验', async t => {
  const c = fixture(t);
  c.payload.connector = 'feishu_calendar';
  c.payload.operation = 'calendar_create';
  c.payload.args = { guard: 'shared-private-calendar-v1', calendarId: 'private-calendar-01' };
  Object.assign(c.record.properties, {
    connector: c.payload.connector, operation: c.payload.operation, payloadJson: JSON.stringify(c.payload.args),
  });
  process.env.OUTPUT = JSON.stringify({ ok: true, data: {
    calendar: { role: 'reader', calendar_id: 'private-calendar-01', permissions: 'private' },
  } });
  await assert.rejects(c.run(), /DELIVERY_UNKNOWN/);
  assert.equal(c.calls(), 1);
  assert.equal(c.record.properties.status, 'failed');
});

function boundQueue(t, source) {
  const c = fixture(t);
  c.source = source;
  const { handlers } = register();
  const records = [];
  const changes = [];
  const graph = {
    read: async ref => ref.type === source.ref.type ? source : records.find(r => r.ref.id === ref.id),
    follow: async (ref, link) => link === 'externalSyncRecords' ? records :
      (link === source.ref.type.toLowerCase() ? [source] : []),
    queryAll: async ({ type, where }) => type === 'Event'
      ? [source, ...(c.otherOwners ?? [])] : records.filter(r => r.ref.id === where.id),
    create: async (ref, properties) => {
      Object.assign(c.record, { ref, properties });
      records.push(c.record);
    },
    readLinks: async () => [],
    link: async () => {},
    edit: async (ref, revision, patch) => { changes.push({ ref, revision, patch }); },
  };
  const context = {
    edit: (_, apply) => apply(graph),
    deferEffect: ({ payload, handler }) => {
      c.handler = handler;
      assert.equal(handler, 'FeishuConnectorEffectV2');
      payload.callback.homeDir = c.dir;
      payload.callback.gatewayUrl = 'http://127.0.0.1:4781';
      Object.assign(c.payload, payload);
    },
  };
  return Object.assign(c, {
    records, changes,
    queue: req => handlers.get('RequestSelfSyncImpl')(req.input, context),
    commit: input => handlers.get('RecordExternalSyncReceiptImpl')(input, context),
  });
}

function personalCalendar(t) {
  const c = boundQueue(t, {
    ref: { type: 'Event', id: 'event-1' }, revision: 7,
    properties: {
      status: 'confirmed', title: '个人计划', accessScope: 'PRIVATE', timeStatus: 'confirmed',
      calendarSyncState: 'pending', sourceChannel: 'manual',
      window: { startAt: '2099-12-21T10:00:00Z', endAt: '2099-12-21T11:00:00Z' },
    },
  });
  c.plan = () => planPersonalCalendarOutboundSync({
    events: [c.source], nowDate: new Date('2026-12-19T01:00:00Z'),
  }).creates[0].req;
  c.move = () => {
    c.source.revision++;
    c.source.properties.window = { startAt: '2099-12-23T10:00:00Z', endAt: '2099-12-23T11:00:00Z' };
  };
  process.env.OUTPUT = JSON.stringify({ ok: true, data: { event_id: 'remote-calendar' } });
  return c;
}

test('普通日历投影成功、回调 503、用户改期后新计划不能重发，旧回执不能写入', async t => {
  const c = personalCalendar(t);
  const original = c.plan();
  await c.queue(original);
  c.offline = true;
  await assert.rejects(c.run(), { retryable: true });
  const receipt = c.writes[0].input;
  assert.equal(receipt.externalResourceId, 'remote-calendar');
  c.move();
  const next = c.plan();
  assert.notEqual(next.input.syncRecordId, original.input.syncRecordId);
  await assert.rejects(c.queue(next), /unresolved/);
  c.offline = false;
  await assert.rejects(c.run(), /Personal source changed/);
  await assert.rejects(c.commit(receipt), /Personal source changed/);
  assert.equal(c.record.properties.status, 'queued');
  assert.equal(c.source.properties.calendarSyncState, 'pending');
  assert.equal(c.calls(), 1);
  assert.equal(c.writes.length, 1);
  assert.equal(c.records.length, 1);
  assert.equal(c.changes.length, 0);
  const dir = join(c.dir, 'effect-receipts-v2');
  const saved = readdirSync(dir).find(name => name.endsWith('.receipt'));
  assert.equal(JSON.parse(readFileSync(join(dir, saved))).receipt.externalResourceId, 'remote-calendar');
});

test('缺少新协议的普通日历旧单在改期、崩溃或失败后不能重复创建', async t => {
  const c = personalCalendar(t);
  const original = c.plan();
  c.move();
  c.records.push({
    ref: { type: 'ExternalSyncRecord', id: 'legacy' },
    properties: { operation: 'calendar_create', connector: 'feishu_calendar', status: 'queued', payloadJson: original.input.payloadJson },
  });
  for (const status of ['queued', 'failed', 'pending_approval', 'approved']) {
    c.records[0].properties.status = status;
    await assert.rejects(c.queue(c.plan()), /unresolved/);
  }
  assert.equal(c.records.length, 1);
  assert.equal(c.calls(), 0);
});

test('发送前复核日程链接、修订和时间窗，任何一项变化都阻止执行', async t => {
  const c = personalCalendar(t);
  await c.queue(c.plan());
  c.source.revision++;
  await assert.rejects(c.run(), /Personal source changed/);
  c.source.revision--;
  c.source.ref.id = 'different-id';
  await assert.rejects(c.run(), /Personal source changed/);
  c.source.ref.id = 'event-1';
  c.source.properties.window.endAt = '2099-12-21T13:00:00Z';
  await assert.rejects(c.run(), /Personal source changed/);
  assert.equal(c.calls(), 0);
  assert.equal(c.writes.length, 0);
});

test('关联未漂移的日程仅补交一次回执并使用原业务修订', async t => {
  const c = personalCalendar(t);
  await c.queue(c.plan());
  c.offline = true;
  await assert.rejects(c.run(), { retryable: true });
  await c.commit(c.writes[0].input);
  const event = c.changes.find(row => row.ref.type === 'Event');
  assert.equal(event.revision, 7);
  assert.equal(event.patch.externalCalendarEventId, 'remote-calendar');
  assert.equal(event.patch.calendarSyncState, 'synced');
  c.offline = false;
  assert.equal(await c.run(), 'completed');
  assert.equal(c.calls(), 1);
});

test('任务重新打开后不得用旧 task_complete 回执写成 done', async t => {
  const c = boundQueue(t, {
    ref: { type: 'Task', id: 'task-1' }, revision: 3,
    properties: {
      title: '个人任务', status: 'done', isOpen: false,
      externalTaskId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    },
  });
  await c.queue(buildFeishuTaskSyncRequest({
    ...c.source.properties, id: c.source.ref.id, revision: c.source.revision,
  }, 'task_complete'));
  process.env.OUTPUT = JSON.stringify({ ok: true, data: { guid: c.source.properties.externalTaskId, status: 'done' } });
  c.offline = true;
  await assert.rejects(c.run(), { retryable: true });
  c.source.revision++;
  c.source.properties.isOpen = true;
  c.source.properties.status = 'todo';
  c.offline = false;
  await assert.rejects(c.run(), /Personal source changed/);
  await assert.rejects(c.commit(c.writes[0].input), /Personal source changed/);
  assert.equal(c.changes.length, 0);
  assert.equal(c.calls(), 1);
  assert.equal(c.source.properties.status, 'todo');
});

function plannedCalendar(t, operation) {
  const c = personalCalendar(t);
  Object.assign(c.source.properties, {
    status: operation === 'calendar_delete' ? 'cancelled' : 'confirmed',
    calendarProvider: 'feishu_primary', externalCalendarEventId: 'calendar-original',
    window: { startAt: '2099-10-02T08:00:00Z', endAt: '2099-10-02T09:00:00Z' },
  });
  const plan = planPersonalCalendarOutboundSync({ events: [c.source] });
  c.request = (operation === 'calendar_delete' ? plan.deletes : plan.updates)[0].req;
  return c;
}

for (const operation of ['calendar_update', 'calendar_delete']) {
  test(`${operation} 规划后换绑、改期、状态变化或修订漂移均不得入队`, async t => {
    const c = plannedCalendar(t, operation);
    const p = c.source.properties;
    const original = structuredClone(p);
    c.source.revision++;
    await assert.rejects(c.queue(c.request), /Personal source changed/);
    c.source.revision--;
    for (const change of [
      { status: operation === 'calendar_delete' ? 'confirmed' : 'cancelled' },
      { externalCalendarEventId: 'another' }, { calendarProvider: 'google_primary' },
      { calendarSyncState: 'synced' }, { accessScope: 'WORK' },
      { window: { ...p.window, startAt: '2099-10-02T08:30:00Z' } },
      ...(operation === 'calendar_update' ? [{ timeStatus: 'tentative' }, { title: '新标题' }] : []),
    ]) {
      Object.assign(p, original, change);
      await assert.rejects(c.queue(c.request), /Personal source changed/);
    }
    Object.assign(p, original);
    for (const change of [{ _personalPlan: undefined }, { calendarId: 'changed' }, { eventId: 'changed' }]) {
      const input = structuredClone(c.request.input);
      input.payloadJson = JSON.stringify({ ...JSON.parse(input.payloadJson), ...change });
      await assert.rejects(c.queue({ input }), /Personal source changed/);
    }
    if (operation === 'calendar_delete') {
      c.otherOwners = [{ ref: { type: 'Event', id: 'other' }, properties: { status: 'confirmed', externalCalendarEventId: 'calendar-original' } }];
      await assert.rejects(c.queue(c.request), /Personal source changed/);
      c.otherOwners = [];
    }
    assert.equal(c.records.length, 0);
    assert.equal(c.handler, undefined);
    assert.equal(c.calls(), 0);
    await c.queue(c.request);
    assert.equal(c.payload.args._personalPlan, undefined);
    const receipt = { syncRecord: c.record.ref, expectedRevision: 1, outcome: 'dispatched',
      externalResourceId: 'calendar-original' };
    await assert.rejects(c.commit({ ...receipt, externalResourceId: 'different' }), /Personal source changed/);
    Object.assign(p, { status: operation === 'calendar_delete' ? 'confirmed' : 'cancelled' });
    await assert.rejects(c.commit(receipt), /Personal source changed/);
    assert.equal(c.changes.length, 0);
    Object.assign(p, original);
    await c.commit(receipt);
    assert.equal(c.changes[1].patch.calendarSyncState, operation === 'calendar_delete' ? 'cancelled' : 'synced');
  });
}

test('旧任务计划不能重新创建已绑定、已结束、来源变化或被改派的任务', async t => {
  const c = boundQueue(t, {
    ref: { type: 'Task', id: 'task-new' }, revision: 4,
    properties: { title: '任务', status: 'todo', isOpen: true, sourceChannel: 'manual', accessScope: 'PRIVATE' },
  });
  const request = buildFeishuTaskSyncRequest({ ...c.source.properties, id: c.source.ref.id, revision: 4 },
    'task_create', { personalTasklistGuid: 'my-list' });
  const original = structuredClone(c.source.properties);
  c.source.revision++;
  await assert.rejects(c.queue(request), /Personal source changed/);
  c.source.revision--;
  for (const change of [
    { isOpen: false }, { status: 'dropped' }, { status: 'done' }, { sourceChannel: 'feishu_task' },
    { externalTaskId: 'already-linked' }, { accessScope: 'WORK' }, { title: '变更' },
  ]) {
    c.source.properties = { ...original, ...change };
    await assert.rejects(c.queue(request), /Personal source changed/);
  }
  c.source.properties = original;
  const input = structuredClone(request.input);
  input.payloadJson = JSON.stringify({ ...JSON.parse(input.payloadJson), tasklistId: 'other-list' });
  await assert.rejects(c.queue({ input }), /Personal source changed/);
  assert.equal(c.records.length, 0);
  assert.equal(c.handler, undefined);
  await c.queue(request);
  c.source.properties.externalTaskId = 'already-linked';
  await assert.rejects(c.run(), /Personal source changed/);
  await assert.rejects(c.commit({ syncRecord: c.record.ref, expectedRevision: 1, outcome: 'dispatched',
    externalResourceId: 'replacement' }), /Personal source changed/);
  assert.equal(c.calls(), 0);
  assert.equal(c.changes.length, 0);
});

test('guarded 日历取消保留独立的原窗口校验与活动日程语义', async t => {
  const c = plannedCalendar(t, 'calendar_update');
  const input = { ...c.request.input, operation: 'calendar_delete' };
  const payload = { guard: 'shared-private-calendar-v1', eventId: 'calendar-original',
    expectedStartAt: c.source.properties.window.startAt, expectedEndAt: c.source.properties.window.endAt };
  input.payloadJson = JSON.stringify({ ...payload, expectedStartAt: '2099-10-02T07:00:00Z' });
  await assert.rejects(c.queue({ input }), /original event mismatch/);
  input.payloadJson = JSON.stringify(payload);
  await c.queue({ input });
  await c.commit({ syncRecord: c.record.ref, expectedRevision: 1, outcome: 'dispatched',
    externalResourceId: 'calendar-original' });
  assert.equal(c.changes[1].patch.status, 'cancelled');
});

test('提供方确认其他日程时保留未知结果且不再派发', async t => {
  const c = plannedCalendar(t, 'calendar_update');
  await c.queue(c.request);
  process.env.OUTPUT = JSON.stringify({ ok: true, data: { event_id: 'different' } });
  await assert.rejects(c.run(), /DELIVERY_UNKNOWN/);
  await assert.rejects(c.run(), /DELIVERY_UNKNOWN/);
  assert.equal(c.calls(), 1);
  assert.equal(c.writes.length, 1);
  assert.equal(c.writes[0].input.outcome, 'failed');
  assert.equal(c.source.properties.externalCalendarEventId, 'calendar-original');
});

test('旧版若错误固定了恢复后的日程，普通取消回执仍不可写回', async t => {
  const c = plannedCalendar(t, 'calendar_update');
  await c.queue(c.request);
  // Reproduce an older enqueue that captured a valid pin on an already restored Event.
  c.record.properties.operation = 'calendar_delete';
  await assert.rejects(c.commit({ syncRecord: c.record.ref, expectedRevision: 1,
    outcome: 'dispatched', externalResourceId: 'calendar-original' }), /Personal source changed/);
  assert.equal(c.changes.length, 0);
});

function calendarClaim() {
  return {
    ref: { type: 'ExternalSyncRecord', id: 'claim' }, revision: 2,
    properties: { status: 'dispatched', connector: 'feishu_calendar', operation: 'calendar_create',
      externalResourceId: 'calendar-original' },
  };
}

for (const viaReceipt of [false, true]) {
  test(`排队后其他日程通过${viaReceipt ? '已派发同步单' : '外部 ID'}认领，删除前零外发`, async t => {
    const c = plannedCalendar(t, 'calendar_delete');
    await c.queue(c.request);
    const newOwner = { ref: { type: 'Event', id: 'other' }, revision: 1, properties: {
      status: 'confirmed', externalCalendarEventId: viaReceipt ? 'other' : ' calendar-original ',
    } };
    if (viaReceipt) {
      c.claimPage = { items: [calendarClaim()] };
      c.claimLinks = { items: [newOwner] };
    } else c.otherOwners = [newOwner];
    await assert.rejects(c.run(), /Personal source changed/);
    assert.equal(c.calls(), 0);
    assert.equal(c.writes.length, 0);
    assert.equal(c.record.properties.status, 'queued');
    assert.deepEqual(readdirSync(join(c.dir, 'effect-receipts-v2')), []);
  });
}

test('删除预检拒绝分页截断、无主或多主认领和过期时间窗，已送达仅补回执', async t => {
  const c = plannedCalendar(t, 'calendar_delete');
  await c.queue(c.request);
  const refused = async () => {
    await assert.rejects(c.run(), /Personal source changed/);
    assert.equal(c.calls(), 0);
    assert.equal(c.writes.length, 0);
  };
  c.ownerPage = { items: [c.source], cursor: 'incomplete' };
  await refused();
  c.ownerPage = { items: [c.source], nextCursor: 'incomplete' };
  await refused();
  c.ownerPage = { items: [] };
  await refused();
  delete c.ownerPage;
  c.claimPage = { items: [], cursor: 'incomplete' };
  await refused();
  c.claimPage = { items: [], nextCursor: 'incomplete' };
  await refused();
  c.claimPage = { items: [calendarClaim()] };
  for (const links of [
    { items: [] },
    { items: [c.source, c.source] },
    { items: [c.source], cursor: 'more' },
    { items: [c.source], nextCursor: 'more' },
  ]) {
    c.claimLinks = links;
    await refused();
  }
  c.claimLinks = { items: [c.source] };
  const clock = t.mock.method(Date, 'now', () => Date.parse(c.source.properties.window.endAt) + 2 * 3600_000);
  await refused();
  clock.mock.restore();
  process.env.OUTPUT = JSON.stringify({ ok: true, data: { event_id: 'calendar-original' } });
  c.offline = true;
  await assert.rejects(c.run(), { retryable: true });
  assert.equal(c.calls(), 1);
  c.offline = false;
  c.claimLinks = { items: [{ ...c.source, properties: { status: 'confirmed' } }] };
  assert.equal(await c.run(), 'completed');
  assert.equal(c.calls(), 1);
  assert.equal(c.record.properties.status, 'dispatched');
});

test('普通新建日程仅接纳原修订、已确认状态、时间窗、内容和来源范围', async t => {
  const c = personalCalendar(t);
  c.source.properties.notes = '原备注';
  const req = c.plan();
  const original = structuredClone(c.source.properties);
  c.source.revision = 8;
  await assert.rejects(c.queue(req), /Personal source changed/);
  c.source.revision = 7;
  for (const patch of [
    { title: '新标题' }, { notes: '新备注' }, { timeStatus: 'tentative' }, { status: 'proposed' },
    { sourceChannel: 'gmail' }, { sourceChannel: 'feishu_calendar' }, { accessScope: 'WORK' },
    { calendarSyncState: 'synced' }, { externalCalendarEventId: 'already-created' },
    { window: { ...original.window, endAt: '2099-12-21T13:00:00Z' } },
  ]) {
    c.source.properties = { ...original, ...patch };
    await assert.rejects(c.queue(req), /Personal source changed/);
  }
  c.source.properties = original;
  const noPlan = JSON.parse(req.input.payloadJson);
  delete noPlan._personalPlan;
  await assert.rejects(c.queue({ input: { ...req.input, payloadJson: JSON.stringify(noPlan) } }), /Personal source changed/);
  assert.equal(c.records.length, 0);
  assert.equal(c.handler, undefined);
  await c.queue(req);
  c.source.properties.notes = '已入队后变更';
  await assert.rejects(c.run(), /Personal source changed/);
  assert.equal(c.calls(), 0);
});

test('受保护创建仍按独立的私人日程校验，允许拟定状态', async t => {
  const c = personalCalendar(t);
  const input = c.plan().input;
  c.source.properties.status = 'proposed';
  const payload = JSON.parse(input.payloadJson);
  delete payload._personalPlan;
  payload.guard = 'shared-private-calendar-v1';
  input.payloadJson = JSON.stringify(payload);
  await c.queue({ input });
  assert.equal(c.records.length, 1);
  assert.equal(c.calls(), 0);
});

for (const descriptionOnly of [false, true]) {
  test(`任务完成须保留原修订、范围和${descriptionOnly ? '描述链接' : '直接绑定'}，拒绝撤销、换绑和冲突`, async t => {
    const guid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const other = 'ffffffff-bbbb-cccc-dddd-eeeeeeeeeeee';
    const c = boundQueue(t, {
      ref: { type: 'Task', id: 'task-1' }, revision: 7,
      properties: { title: '已完成任务', status: 'done', isOpen: false, accessScope: 'PRIVATE', sourceChannel: 'manual',
        ...(descriptionOnly ? { description: 'feishu://task/' + guid } : { externalTaskId: guid }) },
    });
    const req = planPersonalTaskOutboundSync({ tasks: [c.source], feishu: { openTaskIds: [guid] } }).completes[0].req;
    const original = structuredClone(c.source.properties);
    c.source.revision = 8;
    await assert.rejects(c.queue(req), /Personal source changed/);
    c.source.revision = 7;
    for (const patch of [
      { externalTaskId: null, description: '' }, { accessScope: 'WORK' }, { status: 'dropped' }, { isOpen: true },
      { externalTaskId: other }, { externalTaskId: null, description: 'guid=' + other },
      { externalTaskId: guid, description: 'guid=' + other },
      { description: 'feishu://task/' + guid + ' guid=' + other },
      descriptionOnly ? { externalTaskId: guid, description: '' } : { externalTaskId: null, description: 'guid=' + guid },
    ]) {
      c.source.properties = { ...original, ...patch };
      await assert.rejects(c.queue(req), /Personal source changed/);
    }
    assert.equal(c.records.length, 0);
    assert.equal(c.handler, undefined);
    c.source.properties = original;
    await c.queue(req);
    assert.equal(c.payload.args.taskId, guid);
    delete c.source.properties.description;
    delete c.source.properties.externalTaskId;
    await assert.rejects(c.run(), /Personal source changed/);
    assert.equal(c.calls(), 0);
  });
}

const expectedTask = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0001';
const otherTask = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeee0002';

async function queuedTransition(t, operation) {
  const complete = operation === 'task_complete';
  const source = {
    ref: { type: 'Task', id: 'local-task' }, revision: 7,
    properties: { title: '个人任务', status: complete ? 'done' : 'todo', isOpen: !complete,
      externalTaskId: expectedTask, accessScope: 'PRIVATE' },
  };
  const c = boundQueue(t, source);
  const request = complete
    ? buildFeishuTaskSyncRequest({ ...source.properties, id: source.ref.id, revision: source.revision }, operation)
    : { input: { syncRecordId: 'reopen', title: '重新打开', connector: 'feishu_task', operation,
      task: source.ref, targetSummary: '个人任务', payloadJson: JSON.stringify({ taskId: expectedTask }) } };
  await c.queue(request);
  return c;
}

for (const operation of ['task_complete', 'task_reopen']) {
  const status = operation === 'task_complete' ? 'done' : 'todo';
  const wrong = status === 'done' ? 'todo' : 'done';
  test(`${operation} 回执只允许原 GUID，重复提交不写第二次`, async t => {
    const c = await queuedTransition(t, operation);
    const receipt = { syncRecord: c.record.ref, expectedRevision: 1, outcome: 'dispatched', externalResourceId: expectedTask };
    for (const externalResourceId of [otherTask, undefined, '', 't104121']) {
      await assert.rejects(c.commit({ ...receipt, externalResourceId }), /Personal source changed/);
    }
    assert.equal(c.changes.length, 0);
    await c.commit(receipt);
    assert.equal(c.changes.length, 1);
    Object.assign(c.record.properties, c.changes[0].patch);
    await c.commit(receipt);
    await assert.rejects(c.commit({ ...receipt, externalResourceId: otherTask }), /Personal source changed/);
    assert.equal(c.changes.length, 1);
    assert.equal(c.record.properties.externalResourceId, expectedTask);
  });

  test(`${operation} 明确确认原 GUID 和状态，只重试提交回执`, async t => {
    const c = await queuedTransition(t, operation);
    process.env.OUTPUT = JSON.stringify({ ok: true, data: { task: { guid: expectedTask, status } } });
    c.offline = true;
    await assert.rejects(c.run(), { retryable: true });
    c.offline = false;
    assert.equal(await c.run(), 'completed');
    assert.equal(await c.run(), 'completed');
    assert.equal(c.operations(), 'W');
    assert.equal(c.writes.length, 2);
    assert.deepEqual(c.writes[0], c.writes[1]);
    assert.equal(c.record.properties.externalResourceId, expectedTask);
  });

  test(`${operation} 快捷命令缺 GUID 时只读核实目标和状态`, async t => {
    const c = await queuedTransition(t, operation);
    process.env.OUTPUT = JSON.stringify({ ok: true, data: { status } });
    process.env.READBACK = JSON.stringify({ ok: true, data: { task: { guid: expectedTask, status } } });
    assert.equal(await c.run(), 'completed');
    assert.equal(await c.run(), 'completed');
    assert.equal(c.operations(), 'WR');
    assert.equal(c.writes.length, 1);
    assert.equal(c.record.properties.externalResourceId, expectedTask);
  });

  for (const [name, data, readback] of [
    ['错误目标', { guid: otherTask, status }],
    ['冲突目标', { guid: expectedTask, task: { guid: otherTask, status } }],
    ['错误状态', { guid: expectedTask, status: wrong }],
    ['状态与完成时间矛盾', { guid: expectedTask, status, completed_at: status === 'done' ? '0' : '123' }],
    ['回读缺 GUID', { status }, { status }],
    ['回读错误目标', { status }, { guid: otherTask, status }],
    ['回读错误状态', { status }, { guid: expectedTask, status: wrong }],
    ['回读缺状态', { guid: expectedTask }, { guid: expectedTask }],
  ]) {
    test(`${operation} ${name} 保持未知，重复领取不再次请求`, async t => {
      const c = await queuedTransition(t, operation);
      process.env.OUTPUT = JSON.stringify({ ok: true, data });
      process.env.READBACK = JSON.stringify({ ok: true, data: { task: readback } });
      await assert.rejects(c.run(), /DELIVERY_UNKNOWN/);
      await assert.rejects(c.run(), /DELIVERY_UNKNOWN/);
      assert.equal(c.operations(), readback ? 'WR' : 'W');
      assert.equal(c.writes.length, 1);
      assert.equal(c.record.properties.status, 'failed');
      assert.equal(c.record.properties.externalResourceId, undefined);
      assert.match(c.record.properties.errorMessage, /^DELIVERY_UNKNOWN/);
    });
  }
}

test('旧版可能仅回显请求的完成回执不可补交，不重发命令', async t => {
  const c = await queuedTransition(t, 'task_complete');
  process.env.OUTPUT = JSON.stringify({ ok: true, data: { guid: expectedTask, status: 'done' } });
  c.offline = true;
  await assert.rejects(c.run(), { retryable: true });
  c.offline = false;
  const dir = join(c.dir, 'effect-receipts-v2');
  const file = join(dir, readdirSync(dir).find(name => name.endsWith('.receipt')));
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  delete saved.taskConfirmed;
  writeFileSync(file, JSON.stringify(saved));
  await assert.rejects(c.run(), /Unverified task receipt/);
  saved.taskConfirmed = true;
  saved.receipt.externalResourceId = otherTask;
  writeFileSync(file, JSON.stringify(saved));
  await assert.rejects(c.run(), /Personal source changed/);
  assert.equal(c.writes.length, 1);
  assert.equal(c.record.properties.status, 'queued');
  assert.equal(c.operations(), 'W');
});
