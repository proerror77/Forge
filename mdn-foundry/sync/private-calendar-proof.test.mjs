import test from 'node:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { register } from '../../personal-foundry/implementation.mjs';
import * as schedules from './sync-schedules.mjs';

const { handlers } = register();
const startAt = '2099-08-01T18:00:00+08:00';
const endAt = '2099-08-01T19:00:00+08:00';
const description = [
  '**类型**：私人行程（独立个人本体 PersonalLife 物理隔离）',
  '**PersonalLife ID**：`evt-private`',
  '**地点**：甲地',
  '\n**说明**：仅本人',
  '\n---\n*来源渠道：wechat｜个人隔离键：`priv-synthetic`*',
].join('\n');

function fixture(operation = 'calendar_create') {
  const create = operation === 'calendar_create';
  const cancel = operation === 'calendar_delete';
  const event = {
    ref: { type: 'Event', id: 'evt-private' }, revision: 4,
    properties: {
      id: 'evt-private', title: '预约', sourceChannel: 'wechat', dedupeKey: 'priv-synthetic',
      accessScope: 'PRIVATE', window: { startAt, endAt }, locationText: '甲地', notes: '仅本人',
      timeStatus: 'confirmed', calendarSyncState: 'pending', status: cancel ? 'cancelled' : 'confirmed',
      ...(!create && { calendarProvider: 'feishu_primary', externalCalendarEventId: 'provider-id' }),
    },
  };
  const args = {
    calendarId: 'primary',
    ...(!create && { eventId: 'provider-id' }),
    ...(!cancel && { summary: '[私人] 预约', description, startAt, endAt }),
    _personalPlan: {
      id: event.ref.id, revision: 4, provider: create ? null : 'feishu_primary',
      calendarId: 'primary', eventId: create ? '' : 'provider-id', startAt, endAt,
      ...(create && { sourceChannel: 'wechat', accessScope: 'PRIVATE' }),
      ...(!create && { previous: {
        revision: 3, startAt, endAt, locationText: '甲地', notes: '仅本人', visibility: 'private', allDay: false,
      } }),
    },
  };
  const input = {
    syncRecordId: create ? 'pcal-create-priv-synthetic' : cancel ? 'pcal-del-test' : 'pcal-upd-test',
    title: '测试日程', targetSummary: '测试', event: event.ref, accessScope: 'PRIVATE',
    connector: 'feishu_calendar', operation,
  };
  const changes = [];
  const effects = [];
  let record;
  const graph = {
    read: async ref => ref.type === 'Event' ? event : record,
    readLinks: async () => [], link: async () => {},
    queryAll: async ({ type }) => type === 'Event' ? [event] : [],
    follow: async (_, link) => link === 'event' ? [event] : [],
    create: async (ref, properties) => { record = { ref, revision: 1, properties }; },
    edit: async (ref, revision, patch) => { changes.push({ ref, revision, patch }); },
  };
  const context = {
    now: '2099-08-01T00:00:00Z', edit: (_, apply) => apply(graph),
    deferEffect: effect => effects.push(effect),
  };
  return {
    event, args, input, changes, effects, graph,
    queue: () => handlers.get('RequestSelfSyncImpl')({ ...input, payloadJson: JSON.stringify(args) }, context),
    settle: id => handlers.get('RecordExternalSyncReceiptImpl')({
      syncRecord: record.ref, expectedRevision: 1, outcome: 'dispatched', externalResourceId: id,
    }, context),
    stored: () => record.properties,
  };
}

for (const op of ['calendar_create', 'calendar_update', 'calendar_delete']) {
  test(`私人手动同步 ${op} 必须核实本体，排单不等于已送达`, async () => {
    const f = fixture(op);
    await f.queue();
    assert.equal(f.effects.length, 1);
    const payload = f.effects[0].payload.args;
    assert.equal(payload._personalPlan, undefined);
    assert.equal(payload._personalSources[0].revision, 4);
    assert.deepEqual(payload, JSON.parse(f.stored().payloadJson));
    assert.equal(f.stored().status, 'queued');
    assert.equal(f.event.properties.title, '预约');
    assert.equal(f.changes.length, 0);
    if (op !== 'calendar_create') await assert.rejects(f.settle('wrong'), /Personal source changed/);
    await f.settle('provider-id');
    assert.equal(f.changes[1].patch.calendarSyncState, op === 'calendar_delete' ? 'cancelled' : 'synced');
  });
}

for (const operation of ['calendar_create', 'calendar_update', 'calendar_delete']) {
  test(`${operation} 同步器只用已落账事件生成计划，个人域独立核验`, async () => {
    const { event, args } = fixture(operation);
    const before = structuredClone(event);
    before.revision--;
    Object.assign(before.properties, { status: 'confirmed', calendarSyncState: 'synced' });
    const target = { eventId: 'provider-id', calendarId: 'primary', status: 'confirmed', summary: '[私人] 预约',
      description, startAt, endAt, ownedSingleEvent: true, visibility: 'private', isAllDay: false };
    assert.deepEqual(schedules.buildPersonalCalendarPayload(event, operation, 'primary', args.eventId, before, target), args);
    assert.throws(() => schedules.buildPersonalCalendarPayload(event, operation, 'other', args.eventId));
    assert.throws(() => schedules.buildPersonalCalendarPayload(event, operation, 'primary', 'different'));
  });

  test(`${operation} 缺失或篡改来源、窗口、目标、权限时不排单`, async () => {
    for (const alter of [
      f => { delete f.args._personalPlan; },
      f => { f.event.revision++; },
      f => { f.args._personalPlan.id = 'evt-other'; },
      f => { f.args._personalPlan.provider = 'google_primary'; },
      f => { f.args._personalPlan.eventId = 'spoof'; },
      f => { f.args._personalPlan.startAt = endAt; },
      f => { f.args._personalPlan.endAt = startAt; },
      f => { f.args.calendarId = f.args._personalPlan.calendarId = 'other'; },
      f => { f.event.properties.calendarSyncState = 'synced'; },
      f => { f.input.accessScope = f.event.properties.accessScope = 'WORK'; },
      f => { f.input.connector = 'gws_calendar'; },
      f => { f.input.syncRecordId = operation === 'calendar_create' ? 'pcal-upd-test' : 'pcal-create-test'; },
    ]) {
      const f = fixture(operation);
      alter(f);
      await assert.rejects(f.queue(), /Personal source changed/);
      assert.equal(f.effects.length, 0);
    }
  });

  test(`${operation} 排单后原件版本变化拒绝应用旧回执`, async () => {
    const f = fixture(operation);
    await f.queue();
    f.event.revision++;
    await assert.rejects(f.settle('provider-id'), /Personal source changed/);
    assert.equal(f.changes.length, 0);
  });
}

for (const operation of ['calendar_create', 'calendar_update']) {
  test(`${operation} 手动投影必须逐字匹配，普通同步不能借用手动标识`, async () => {
    for (const alter of [
      f => { f.args.summary = '预约'; },
      f => { f.args.summary = '[私人] 候选名称'; },
      f => { f.args.description = '仅本人'; },
      f => { f.args.description = description.replace('evt-private', 'evt-other'); },
      f => { f.args.description += '额外内容'; },
      f => { f.args.startAt = endAt; },
      f => { f.args.endAt = startAt; },
      f => { f.input.syncRecordId = 'ordinary'; },
      f => { f.event.properties.timeStatus = 'tentative'; },
      f => { f.event.properties.status = 'completed'; },
      f => { f.event.properties.locationText = '乙地'; },
      f => { f.event.properties.sourceChannel = 'manual'; },
      f => { f.event.properties.notes = '变更'; },
      f => { f.event.properties.dedupeKey = 'other'; },
    ]) {
      const f = fixture(operation);
      alter(f);
      await assert.rejects(f.queue(), /Personal source changed/);
      assert.equal(f.effects.length, 0);
    }
    const normal = fixture(operation);
    normal.input.syncRecordId = 'ordinary';
    normal.args.summary = '预约';
    normal.args.description = '仅本人';
    await normal.queue();
    assert.equal(normal.effects.length, 1);
  });
}

test('取消前同一提供方目标仍有其他活跃所有者时不排单', async () => {
  const f = fixture('calendar_delete');
  const other = structuredClone(f.event);
  other.ref.id = other.properties.id = 'evt-other';
  other.properties.status = 'confirmed';
  f.graph.queryAll = async ({ type }) => type === 'Event' ? [f.event, other] : [];
  await assert.rejects(f.queue(), /Personal source changed/);
  assert.equal(f.effects.length, 0);
});

// 仅运行临时模拟 CLI，回执通道在内存中拦截，网络和本机身份都不参与。
async function syntheticEffect(t, operation, result, syncRecordId, change = {}, overrides = {}) {
  const f = fixture(operation);
  if (syncRecordId) f.input.syncRecordId = syncRecordId;
  const dir = mkdtempSync(join(tmpdir(), 'manual-personal-'));
  const log = join(dir, 'attempts');
  const reads = join(dir, 'reads');
  const env = process.env;
  process.env = { HOME: dir, PATH: dir, MDN_PERSONAL_HOME: dir, PERSONAL_EFFECT_CALLBACK_TOKEN: 'synthetic-only' };
  t.after(() => {
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  });
  const replies = {
    calendars: { ok: true, data: { calendar: { calendar_id: 'primary', permissions: 'private', role: 'owner' } } },
    '+list-attendees': { ok: true, data: { has_more: false, attendees: [] } },
    '+get': { ok: true, data: { event: { ...confirmedProjection(), organizer_calendar_id: 'primary',
      visibility: 'private', ...change } } },
    ...overrides,
  };
  writeFileSync(join(dir, 'lark-cli'), `#!${process.execPath}
const reply = ${JSON.stringify(replies)}[process.argv[3]];
if (reply) require('node:fs').appendFileSync(${JSON.stringify(reads)}, process.argv[3] + ' ');
else require('node:fs').appendFileSync(${JSON.stringify(log)}, 'x');
console.log(JSON.stringify(reply || ${JSON.stringify(result)}));
`, { mode: 0o700 });
  await f.queue();
  const { payload, handler } = f.effects[0];
  const record = { ref: { type: 'ExternalSyncRecord', id: payload.syncRecordId }, revision: 1, properties: f.stored() };
  const receipts = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { query, input } = JSON.parse(options.body);
    assert.equal(url.origin, 'http://127.0.0.1:4781');
    if (url.pathname === '/ontology/query') {
      if (query.type === 'Event') return Response.json({ items: [f.event] });
      if (query.type === 'Task' || query.filter) return Response.json({ items: [] });
      return Response.json({ items: [record] });
    }
    assert.equal(url.pathname, '/ontology/actions');
    receipts.push(input);
    record.revision++;
    Object.assign(record.properties, { ...input, status: input.outcome });
    return Response.json({});
  });
  return {
    ...f, receipts, record, dir, payload,
    calls: () => existsSync(log) ? readFileSync(log, 'utf8').length : 0,
    reads: () => existsSync(reads) ? readFileSync(reads, 'utf8').trim().split(' ') : [],
    run: () => register().effects.get(handler)(payload, { idempotencyKey: 'synthetic' }),
  };
}

test('投递前复核个人日程原件，位置改动且版本未更新也禁止发出', async t => {
  const f = await syntheticEffect(t, 'calendar_update', { ok: true, data: { event_id: 'provider-id' } });
  f.event.properties.locationText = '乙地';
  await assert.rejects(f.run(), /Personal source changed/);
  assert.equal(f.calls(), 0);
  assert.equal(f.receipts.length, 0);
});

for (const operation of ['calendar_update', 'calendar_delete']) {
  test(`${operation} 提供方未返回事件标识时不能用请求目标代替回执，也不能重发`, async t => {
    const f = await syntheticEffect(t, operation, { ok: true, data: {} });
    await assert.rejects(f.run(), /DELIVERY_UNKNOWN/);
    await assert.rejects(f.run(), /DELIVERY_UNKNOWN/);
    assert.equal(f.calls(), 1);
    assert.equal(f.receipts.length, 1);
    assert.equal(f.receipts[0].outcome, 'failed');
    assert.equal(f.receipts[0].externalResourceId, undefined);
  });
}

for (const operation of ['calendar_create', 'calendar_update', 'calendar_delete']) {
  test(`${operation} 只签收提供方明确返回的本人日历事件`, async t => {
    const f = await syntheticEffect(t, operation, {
      ok: true, data: operation === 'calendar_delete'
        ? { event_id: 'provider-id', calendar_id: 'primary', deleted: true }
        : { event: confirmedProjection() },
    });
    await f.run();
    assert.equal(f.calls(), 1);
    assert.equal(f.receipts.length, 1);
    assert.equal(f.receipts[0].outcome, 'dispatched');
    assert.equal(f.receipts[0].externalResourceId, 'provider-id');
    assert.deepEqual(f.reads(), operation === 'calendar_create'
      ? ['calendars'] : ['calendars', '+list-attendees', '+get']);
  });
}

for (const [operation, data] of [
  ['calendar_create', { message_id: 'not-event' }],
  ['calendar_create', { event_id: ' provider-id ' }],
  ['calendar_create', { event_id: 'provider-id', deleted: true }],
  ['calendar_update', { event: { event_id: 'provider-id', calendar_id: 'primary' }, calendar_id: 'other' }],
  ['calendar_update', { event: { event_id: 'provider-id' }, event_id: 'other' }],
  ['calendar_update', { event_id: 'other' }],
  ['calendar_delete', { event_id: 'provider-id', deleted: false }],
  ['calendar_delete', { event_id: 'provider-id', calendar_id: 'other', deleted: true }],
]) {
  test(`${operation} 拒绝错误或相互冲突的飞书凭证 ${JSON.stringify(data)}`, async t => {
    const f = await syntheticEffect(t, operation, { ok: true, data });
    await assert.rejects(f.run(), /DELIVERY_UNKNOWN/);
    assert.equal(f.calls(), 1);
    assert.deepEqual(f.receipts.map(r => r.outcome), ['failed']);
  });
}

test('手动单号被规范化后仍按原始去重键验证回执', async t => {
  const f = await syntheticEffect(t, 'calendar_update', { ok: true, data: {} }, 'pcal-upd-' + 'a'.repeat(120));
  assert.doesNotMatch(f.effects[0].payload.syncRecordId, /^psync-pcal-/);
  await assert.rejects(f.run(), /DELIVERY_UNKNOWN/);
  assert.deepEqual(f.receipts.map(r => r.outcome), ['failed']);
});

function confirmedProjection() {
  return { event_id: 'provider-id', calendar_id: 'primary', status: 'confirmed', summary: '[私人] 预约',
    description, start_time: { datetime: startAt }, end_time: { datetime: endAt } };
}

for (const [operation, data] of [
  ['calendar_update', { event: { ...confirmedProjection(), status: 'cancelled' } }],
  ['calendar_update', { event: { ...confirmedProjection(), start_time: { datetime: endAt } } }],
  ['calendar_update', { event: { ...confirmedProjection(), description: '过时' } }],
  ['calendar_update', { event_id: 'provider-id' }],
  ['calendar_create', { event: { ...confirmedProjection(), summary: '标题已不同' } }],
  ['calendar_delete', { event_id: 'provider-id' }],
  ['calendar_delete', { deleted: true, event: confirmedProjection() }],
]) {
  test(`${operation} 不得签收未生效或不完整的目标状态 ${JSON.stringify(data)}`, async t => {
    const f = await syntheticEffect(t, operation, { ok: true, data });
    await assert.rejects(f.run(), /DELIVERY_UNKNOWN/);
    await assert.rejects(f.run(), /DELIVERY_UNKNOWN/);
    assert.equal(f.calls(), 1);
    assert.deepEqual(f.receipts.map(r => r.outcome), ['failed']);
  });
}

for (const kind of ['无来源', '来源错误', '去重键错误', '缺失去重键']) {
  test(`拒绝投递旧手动单：${kind}`, async t => {
    const f = await syntheticEffect(t, 'calendar_update', { ok: true, data: { event: confirmedProjection() } });
    if (kind === '无来源') delete f.payload.args._personalSources;
    if (kind === '来源错误') f.payload.args._personalSources[0].revision++;
    if (kind === '去重键错误') f.record.properties.dedupeKey = 'pcal-upd-other';
    if (kind === '缺失去重键') delete f.record.properties.dedupeKey;
    f.record.properties.payloadJson = JSON.stringify(f.payload.args);
    await assert.rejects(f.run(), /Personal source changed/);
    assert.equal(f.calls(), 0);
    assert.equal(f.receipts.length, 0);
  });
}

test('历史缓存只记录旧请求 ID 不得确认为手动成功，不得再次发送', async t => {
  const f = await syntheticEffect(t, 'calendar_update', { ok: true, data: { event: confirmedProjection() } });
  const digest = v => createHash('sha256').update(v).digest('hex');
  const { syncRecordId, connector, operation } = f.payload;
  const binding = digest(JSON.stringify([syncRecordId, connector, operation, 'synthetic']));
  const dir = join(f.dir, 'effect-receipts-v2');
  mkdirSync(dir, { mode: 0o700 });
  const path = join(dir, digest(syncRecordId));
  writeFileSync(path, JSON.stringify({ binding }));
  writeFileSync(path + '.receipt', JSON.stringify({ binding, receipt: { outcome: 'dispatched', externalResourceId: 'provider-id' } }));
  await assert.rejects(f.run(), /Unverified manual calendar receipt/);
  assert.equal(f.calls(), 0);
  assert.equal(f.receipts.length, 0);
});

test('合并相同行程意图，保留不同改期窗口和地点以供核对', () => {
  const target = { eventId: 'provider-id', calendarId: 'primary', summary: '预约', startAt, endAt };
  const intent = { targetCalendarEventId: target.eventId, operation: 'reschedule', scope: 'personal', confidence: 95,
    startAt, endAt, location: '甲' };
  const raw = [intent, intent, { ...intent, location: '乙' }, { ...intent, endAt: '2099-08-01T20:00:00+08:00' }];
  assert.equal(schedules.sanitizeAndSplitExtractedEvents(raw, {}, [target]).personalMutations.length, 3);
});

for (const operation of ['calendar_update', 'calendar_delete']) {
  for (const change of [{ summary: '被替换' }, { description: '排队后已变化' }, { is_deleted: true },
    { organizer_calendar_id: 'inviter' }, { recurrence: 'daily' }, { end_time: { datetime: startAt } }]) {
    test(`${operation} 排单后飞书目标漂移时零写入 ${JSON.stringify(change)}`, async t => {
      const f = await syntheticEffect(t, operation, { ok: true, data: { event: confirmedProjection() } }, undefined, change);
      await assert.rejects(f.run(), /Personal source changed/);
      assert.equal(f.calls(), 0);
      assert.equal(f.receipts.length, 0);
    });
  }
}
for (const operation of ['calendar_create', 'calendar_update']) {
  for (const change of [{ status: undefined }, { is_deleted: true }]) {
    test(`${operation} 回执必须明确 confirmed 且未删除 ${Object.keys(change)}`, async t => {
      const f = await syntheticEffect(t, operation, { ok: true, data: { event: { ...confirmedProjection(), ...change } } });
      await assert.rejects(f.run(), /DELIVERY_UNKNOWN/);
      assert.equal(f.calls(), 1);
      assert.deepEqual(f.receipts.map(r => r.outcome), ['failed']);
    });
  }
}

test('同一日历目标跨域冲突必须在分流写入前统一拦截', () => {
  const target = { eventId: 'provider-id', calendarId: 'primary', summary: '[私人] 预约', startAt, endAt };
  const input = { targetCalendarEventId: target.eventId, operation: 'cancel', confidence: 99 };
  for (const scopes of [['company', 'personal'], ['personal', 'company'], ['company']]) {
    const split = schedules.sanitizeAndSplitExtractedEvents(scopes.map(scope => ({ ...input, scope })), {}, [target]);
    assert.deepEqual(split.companyMutations, []);
    assert.deepEqual(split.personalMutations, []);
    assert.doesNotMatch(JSON.stringify(split.ignoredEvents), /预约|provider-id/);
  }
});

for (const change of [
  { role: 'writer' }, { permissions: 'public' }, { permissions: 'show_only_free_busy' },
  { is_deleted: true }, { deleted: true }, { calendar_id: 'different-calendar' },
]) {
  test(`私人创建投递前日历权限或身份改变时零写入 ${JSON.stringify(change)}`, async t => {
    const calendar = { calendar_id: 'primary', role: 'owner', permissions: 'private', ...change };
    const f = await syntheticEffect(t, 'calendar_create', { ok: true, data: { event: confirmedProjection() } },
      undefined, {}, { calendars: { ok: true, data: { calendar } } });
    await assert.rejects(f.run(), /Personal source changed/);
    assert.deepEqual(f.reads(), ['calendars']);
    assert.equal(f.calls(), 0);
    assert.equal(f.receipts.length, 0);
    assert.equal(f.record.properties.status, 'queued');
  });
}

for (const [name, response] of [
  ['日历转给他人', { calendars: { ok: true, data: { calendar_id: 'primary', role: 'writer', permissions: 'private' } } }],
  ['新增参与人', { '+list-attendees': { ok: true, data: { attendees: [{ id: 'visitor' }], has_more: false } } }],
  ['缺少最后一页', { '+list-attendees': { ok: true, data: { attendees: [], has_more: true } } }],
  ['读取报错', { '+list-attendees': { ok: true, code: 1, data: { attendees: [], has_more: false } } }],
]) {
  test(`排队后${name}时不能写入或标记成功`, async t => {
    const f = await syntheticEffect(t, 'calendar_delete', { ok: true, data: { event_id: 'provider-id',
      calendar_id: 'primary', deleted: true } }, undefined, {}, response);
    await assert.rejects(f.run(), /Personal source changed/);
    assert.equal(f.calls(), 0);
    assert.equal(f.receipts.length, 0);
  });
}
test('不得对缺少原窗口或版本过期的改期发起排单', async () => {
  for (const change of [f => { delete f.args._personalPlan.previous; },
    f => { f.args._personalPlan.previous.revision--; }, f => { f.args._personalPlan.previous.notes = '不同'; }]) {
    const f = fixture('calendar_update');
    change(f);
    await assert.rejects(f.queue(), /Personal source changed/);
    assert.equal(f.effects.length, 0);
  }
});
