import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from '../implementation.mjs';

const handlers = register().handlers;
const list = handlers.get('ListEvents');
const conflicts = handlers.get('CheckScheduleConflicts');
const match = handlers.get('MatchActiveEventsAndCommitments');
const row = (type, id, properties) => ({ ref: { type, id }, properties, revision: 1 });
const event = (id, startAt, endAt, status = 'confirmed') =>
  row('Event', id, { status, window: startAt ? { startAt, endAt } : null });
const startAfter = '2026-01-02T08:00:00+08:00';
const startBefore = '2026-01-02T09:00:00+08:00';
const rows = [
  event('early', '2026-01-01T23:00:00Z', '2026-01-02T00:00:00Z'),
  event('overlap', '2026-01-01T23:55:00Z', '2026-01-02T00:15:00Z'),
  event('lower', '2026-01-02T00:00:00.000Z', '2026-01-02T00:15:00Z'),
  event('upper', '2026-01-02T01:00:00Z', '2026-01-02T02:00:00Z'),
  event('late', '2026-01-02T01:00:00.001Z', '2026-01-02T02:10:00Z'),
  event('cancelled', startAfter, startBefore, 'cancelled'),
  event('done', startAfter, startBefore, 'completed'),
  event('hidden', null, null),
  event('invalid', 'unknown', 'unknown'),
];

function fixture(push) {
  const queries = [];
  const objects = {
    async queryAll(query) {
      const { type, intervalOverlap, where, filter } = query;
      const candidates = type === 'Event' ? rows : [
        row('Commitment', 'open', { isOpen: true }),
        row('Commitment', 'closed', { isOpen: false }),
      ];
      const kept = !push ? candidates : candidates.filter(({ properties: p }) => {
        if (where && p.isOpen !== where.isOpen) return false;
        if (filter?.op === 'ne' && p.status === filter.value) return false;
        if (filter?.op === 'not' && filter.predicate.values.includes(p.status)) return false;
        if (!intervalOverlap) return true;
        const start = Date.parse(p.window?.startAt);
        const end = Date.parse(p.window?.endAt);
        return start < end
          ? start < Date.parse(intervalOverlap.until) && end > Date.parse(intervalOverlap.from)
          : intervalOverlap.includeUnknown;
      });
      queries.push({ ...query, ids: kept.map(item => item.ref.id) });
      return kept;
    },
    async follow() { return []; },
  };
  return { objects, queries };
}

test('跨时区闭区间按起点筛选，排除提前开始的重叠事件并保留缺失时间的旧结果', async () => {
  for (const includeCancelled of [false, true]) {
    const current = fixture(true);
    const input = { startAfter, startBefore, includeCancelled };
    const result = await list(input, current);
    assert.deepEqual(result, await list(input, fixture(false)));
    const [query] = current.queries;
    assert.deepEqual(query.intervalOverlap, {
      start: 'window.startAt', end: 'window.endAt', includeUnknown: true,
      from: '2026-01-02T00:00:00.000Z', until: '2026-01-02T01:00:00.001Z',
    });
    assert.equal(query.ids.includes('early'), false);
    assert.equal(query.ids.includes('late'), false);
    assert.equal(query.ids.includes('cancelled'), includeCancelled);
    assert.ok(query.ids.includes('overlap'));
    const ids = result.items.map(item => item.ref.id);
    assert.ok(!ids.includes('overlap') && ids.includes('hidden') && ids.includes('invalid'));
    assert.ok(ids.includes('lower') && ids.includes('upper'));
  }
});

test('单边、无效、相同和颠倒窗口保留原筛选语义，不提交非法时间区间', async () => {
  for (const input of [{ startAfter }, { startBefore }, { startAfter: 'bad', startBefore },
    { startAfter, startBefore: startAfter }, { startAfter: startBefore, startBefore: startAfter },
    { startAfter: '1970-01-01T00:00:00Z', startBefore }]) {
    const current = fixture(true);
    assert.deepEqual(await list(input, current), await list(input, fixture(false)));
    const range = current.queries[0].intervalOverlap;
    if (range) assert.ok(Date.parse(range.from) < Date.parse(range.until));
  }
});

test('冲突检查使用开上界，保留排除本人的事件规则', async () => {
  const current = fixture(true);
  const input = { startAt: startAfter, endAt: startBefore, excludeEventId: 'lower' };
  const result = await conflicts(input, current);
  assert.deepEqual(result, await conflicts(input, fixture(false)));
  assert.equal(current.queries[0].intervalOverlap.until, '2026-01-02T01:00:00.000Z');
  assert.deepEqual(result.conflicts.map(c => c.id), ['overlap', 'done']);
});

test('活跃召回将终态与已关承诺排除在读取候选之外', async () => {
  const current = fixture(true);
  assert.deepEqual(await match({}, current), await match({}, fixture(false)));
  const [events, commitments] = current.queries;
  assert.deepEqual(events.filter, { op: 'not', predicate: { op: 'in', property: 'status', values: ['completed', 'cancelled'] } });
  assert.ok(!events.ids.includes('done') && !events.ids.includes('cancelled'));
  assert.deepEqual(commitments.where, { isOpen: true });
  assert.deepEqual(commitments.ids, ['open']);
});

test('外部同步按给定状态查询，未指定状态时保留完整列表', async () => {
  const records = ['queued', 'dispatched'].map(status => row('ExternalSyncRecord', status, { status }));
  const queries = [];
  const objects = {
    async queryAll(query) {
      queries.push(query);
      return records.filter(item => !query.where || item.properties.status === query.where.status);
    },
  };
  const sync = handlers.get('ListExternalSyncRecords');
  assert.equal((await sync({}, { objects })).count, 2);
  const result = await sync({ status: 'dispatched' }, { objects });
  assert.equal(result.count, 1);
  assert.equal(result.dispatchedCount, 1);
  assert.deepEqual(queries, [
    { type: 'ExternalSyncRecord' },
    { type: 'ExternalSyncRecord', where: { status: 'dispatched' } },
  ]);
});
