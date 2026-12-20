import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from '../implementation.mjs';
import { scanEventClock } from './event-clock.mjs';

const now = Date.parse('2026-01-01T00:15:00+08:00');
const minutes = 60_000;
const event = (id, age, status = 'confirmed') => ({
  ref: { type: 'Event', id }, revision: 1,
  properties: { id, status, window: { endAt: new Date(now - age * minutes).toISOString() } },
});

function fixture(rows) {
  const reads = [];
  const client = {
    release: async () => 'f'.repeat(64),
    expectRelease: async release => assert.equal(await client.release(), release),
    call: async (path, { query }) => {
      assert.equal(path, '/ontology/query');
      assert.equal(query.type, 'Event');
      reads.push(query);
      const selected = rows.filter(r => !query.where || query.where.id === r.ref.id);
      return { status: 200, data: { items: structuredClone(selected) } };
    },
  };
  return { client, rows, reads };
}

test('跨日和迟到按结束时间计算，恰满 30 分可执行，提议仅提示，重扫不重复', async () => {
  const f = fixture([event('a', 30), event('late', 999), event('soon', 29), event('future', -999),
    event('ended', 1, 'proposed'), event('cancel', 600, 'cancelled'), event('done', 60, 'completed')]);
  const plan = await scanEventClock(f.client, { now });
  assert.equal(plan.candidateCount, 2);
  assert.equal(plan.nextDueAt, new Date(now + minutes).toISOString());
  assert.equal(plan.proposedForReview.length, 1);
  await assert.rejects(scanEventClock(f.client, { now, apply: true, binding: {} }), /仅可预览/);
  assert.equal(f.reads.length, 1);
  assert.equal((await scanEventClock(f.client, { now })).candidateCount, 2);
});

test('改期、取消、删除后预览只看当前对象', async () => {
  for (const change of [r => r.properties.status = 'cancelled',
    r => r.properties.window = event('a', -5).properties.window, (_, rows) => rows.pop()]) {
    const f = fixture([event('a', 60)]);
    assert.equal((await scanEventClock(f.client, { now })).candidateCount, 1);
    change(f.rows[0], f.rows);
    assert.equal((await scanEventClock(f.client, { now })).candidateCount, 0);
  }
});

test('分页去重，内容冲突或后续页故障不得产生部分写入', async () => {
  for (const mode of ['ok', 'changed', 'repeat', 'error']) {
    const f = fixture([event('a', 60)]);
    const call = f.client.call;
    f.client.call = async (...args) => {
      const page = await call(...args);
      if (f.reads.length === 1) page.data.cursor = 'cursor';
      else if (f.reads.length === 2) {
        if (mode === 'changed') page.data.items[0].revision++;
        if (mode === 'repeat') page.data.cursor = 'cursor';
        if (mode === 'error') page.status = 500;
      }
      return page;
    };
    const run = scanEventClock(f.client, { now });
    if (mode === 'ok') assert.equal((await run).candidateCount, 1);
    else await assert.rejects(run);
  }
});

test('预览拒绝时区缺失或发布漂移', async () => {
  for (const configure of [
    f => f.rows[0].properties.window.endAt = '2026-01-01T00:00:00',
    f => f.client.expectRelease = async () => { throw Error('release'); },
  ]) {
    const f = fixture([event('a', 60)]);
    configure(f);
    await assert.rejects(scanEventClock(f.client, { now }));
  }
});

test('原生时钟和预览均向上取整微秒，跨时区在边界的下一毫秒才到期', async () => {
  const row = event('fine', 30);
  row.properties.window.endAt = '2025-12-31T23:45:00.000001+08:00';
  const f = fixture([row]);
  const plan = await scanEventClock(f.client, { now });
  assert.equal(plan.candidateCount, 0);
  assert.equal(plan.nextDueAt, new Date(now + 1).toISOString());
  assert.equal((await scanEventClock(f.client, { now: now + 1 })).candidateCount, 1);
  row.properties.window.endAt = '2025-12-31T15:45:00.000000Z';
  assert.equal((await scanEventClock(f.client, { now })).candidateCount, 1);
});

test('完结只信任本次事务时钟，拒绝未来基准提前执行，评测仍可独立固定时钟', async t => {
  const handler = register().handlers.get('CompleteEventIfPastImpl');
  const row = event('fine', 30), client = {}, edits = [];
  let dbNow = now;
  const graph = {
    client,
    db: { query: async (sql, args, tx) => {
      assert.match(sql, /clock_timestamp\(\)/);
      assert.deepEqual(args, []);
      assert.equal(tx, client);
      return { rows: [{ ms: String(dbNow) }] };
    } },
    read: async () => row,
    edit: async (ref, revision, changes) => {
      assert.deepEqual(ref, row.ref);
      assert.equal(revision, 1);
      edits.push(changes);
    },
  };
  const run = (referenceTime, scenarioEvaluation) => handler(
    { event: row.ref, expectedRevision: 1, graceMinutes: 30, referenceTime },
    { edit: (_, write) => write(graph), scenarioEvaluation },
  );
  t.mock.timers.enable({ apis: ['Date'], now: now - 4000 });
  row.properties.window.endAt = '2025-12-31T15:45:00.000001Z';
  await run(new Date(now + 10000).toISOString());
  assert.equal(edits.length, 0);
  dbNow++;
  await run(new Date(now - 1).toISOString());
  assert.equal(edits.length, 0);
  await run();
  assert.equal(edits[0].status, 'completed');
  assert.equal(edits[0].updatedAt, new Date(dbNow).toISOString());
  graph.db.query = async () => { throw Error('clock unavailable'); };
  await assert.rejects(run(), /clock unavailable/);
  graph.client = undefined;
  await assert.rejects(run(), /缺少日程动作事务/);
  await run('2026-01-10T00:00:00Z', {});
  assert.equal(edits.length, 2);
  assert.equal(edits[1].updatedAt, '2026-01-01T00:00:00.000Z');
});
