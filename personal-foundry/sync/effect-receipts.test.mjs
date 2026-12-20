import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { register } from '../implementation.mjs';
import { buildFeishuTaskSyncRequest, planPersonalCalendarOutboundSync } from './sync-personal-life.mjs';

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
require('node:fs').appendFileSync(${JSON.stringify(log)}, '1');
if (process.env.SLOW) setTimeout(() => {}, 10000);
else console.log(process.env.OUTPUT);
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
    run: (signal, idempotencyKey = 'effect-1') => register().effects
      .get(gws ? 'GwsConnectorEffect' : 'FeishuConnectorEffect')(payload, { signal, idempotencyKey }),
  };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.origin, 'http://127.0.0.1:4781');
    assert.equal(options.redirect, 'error');
    options.signal.throwIfAborted();
    if (url.pathname === '/ontology/query') {
      const { query } = JSON.parse(options.body);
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
    queryAll: async ({ where }) => records.filter(r => r.ref.id === where.id),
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
    deferEffect: ({ payload }) => {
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
      window: { startAt: '2026-12-21T10:00:00Z', endAt: '2026-12-21T11:00:00Z' },
    },
  });
  c.plan = () => planPersonalCalendarOutboundSync({
    events: [c.source], nowDate: new Date('2026-12-19T01:00:00Z'),
  }).creates[0].req;
  c.move = () => {
    c.source.revision++;
    c.source.properties.window = { startAt: '2026-12-23T10:00:00Z', endAt: '2026-12-23T11:00:00Z' };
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
  c.source.properties.window.endAt = '2026-12-21T13:00:00Z';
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
  process.env.OUTPUT = JSON.stringify({ ok: true, data: { status: 'done' } });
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
