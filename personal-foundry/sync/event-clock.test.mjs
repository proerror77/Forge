import assert from 'node:assert/strict';
import test from 'node:test';
import { scanEventClock } from './event-clock.mjs';

const now = Date.parse('2026-01-01T00:15:00+08:00');
const minutes = 60_000;
const binding = Object.freeze({ release: 'f'.repeat(64), name: 'ConfirmedEventAutoCompleteRule',
  id: '11223344-1234-4567-8989-123456789000', revision: 1, enabled: false,
  workflow: '88888888-2222-3333-4444-555555555555' });
const frozen = () => ({ ...binding, process: { type: 'EventStatusLog', to: 'confirmed', dwellSeconds: 3600 } });
const event = (id, age, status = 'confirmed') => ({
  ref: { type: 'Event', id }, revision: 1,
  properties: { id, status, window: { endAt: new Date(now - age * minutes).toISOString() } },
});

function fixture(rows) {
  const requests = [], reads = [], writes = [];
  const client = {
    release: async () => 'f'.repeat(64),
    expectRelease: async release => assert.equal(await client.release(), release),
    service: async name => {
      assert.equal(name, 'rules');
      return { items: [frozen()], hasMore: false };
    },
    call: async (path, { query }) => {
      assert.equal(path, '/ontology/query');
      assert.equal(query.type, 'Event');
      reads.push(query);
      const selected = rows.filter(r => !query.where || query.where.id === r.ref.id);
      return { status: 200, data: { items: structuredClone(selected) } };
    },
    action: async (name, request, input) => {
      assert.equal(name, 'CompleteEventIfPast');
      requests.push(request);
      const row = rows.find(r => r.ref.id === input.event.id);
      assert.deepEqual(input, { event: row.ref, expectedRevision: row.revision, graceMinutes: 30 });
      assert.equal(row.properties.status, 'confirmed');
      assert(Date.parse(row.properties.window.endAt) <= now - 30 * minutes);
      writes.push(row.ref.id);
      row.properties.status = 'completed';
      row.revision++;
      return row.ref;
    },
  };
  return { client, rows, requests, reads, writes };
}

test('跨日和迟到按结束时间计算，恰满 30 分可执行，提议仅提示，重扫不重复', async () => {
  const f = fixture([event('a', 30), event('late', 999), event('soon', 29), event('future', -999),
    event('ended', 1, 'proposed'), event('cancel', 600, 'cancelled'), event('done', 60, 'completed')]);
  const plan = await scanEventClock(f.client, { now });
  assert.equal(plan.candidateCount, 2);
  assert.equal(plan.nextDueAt, new Date(now + minutes).toISOString());
  assert.equal(plan.proposedForReview.length, 1);
  assert.deepEqual(f.writes, []);
  const readback = await scanEventClock(f.client, { now, apply: true, binding });
  assert.equal(readback.completed, 2);
  assert.deepEqual(readback.verified.map(r => r.revision), [2, 2]);
  assert.equal((await scanEventClock(f.client, { now, apply: true, binding })).completed, 0);
  assert.deepEqual(f.writes, ['a', 'late']);
});

test('提交前重新核对变更、取消和消失的原对象，改期后按新时间处理', async () => {
  for (const change of [r => r.revision++, r => r.properties.status = 'cancelled',
    r => r.properties.window = event('a', -5).properties.window, (_, rows) => rows.pop()]) {
    const f = fixture([event('a', 60)]);
    const call = f.client.call;
    f.client.call = async (...args) => {
      if (f.reads.length === 1) change(f.rows[0], f.rows);
      return call(...args);
    };
    assert.equal((await scanEventClock(f.client, { now, apply: true, binding })).invalidated, 1);
    assert.deepEqual(f.requests, []);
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
    const run = scanEventClock(f.client, { now, apply: true, binding });
    if (mode === 'ok') assert.equal((await run).completed, 1);
    else { await assert.rejects(run); assert.deepEqual(f.requests, []); }
  }
});

test('旧驱动仍启用、权限列表截断、时区缺失或版本漂移均拒绝写入', async () => {
  for (const configure of [
    f => f.client.service = async () => ({ items: [{ name: 'ConfirmedEventAutoCompleteRule', enabled: true }], hasMore: false }),
    f => f.client.service = async () => ({ items: [], hasMore: true }),
    f => f.rows[0].properties.window.endAt = '2026-01-01T00:00:00',
    f => f.client.expectRelease = async () => { throw Error('release'); },
  ]) {
    const f = fixture([event('a', 60)]);
    configure(f);
    await assert.rejects(scanEventClock(f.client, { now, apply: true, binding }));
    assert.deepEqual(f.requests, []);
  }
});

test('空操作、错误对象、错误修订或时间窗漂移不得算作完成', async () => {
  for (const mode of ['noop', 'ref', 'revision', 'window']) {
    const f = fixture([event('a', 60)]);
    const action = f.client.action;
    f.client.action = async (...args) => {
      if (mode === 'noop') return f.rows[0].ref;
      const ref = await action(...args);
      if (mode === 'ref') return { ...ref, id: 'b' };
      if (mode === 'revision') f.rows[0].revision++;
      if (mode === 'window') f.rows[0].properties.window.endAt = '2026-02-01T00:00:00Z';
      return ref;
    };
    await assert.rejects(scanEventClock(f.client, { now, apply: true, binding }));
  }
});

test('按版本稳定去重，未确认的失败不在本轮重试', async () => {
  const f = fixture([event('a', 60)]);
  const ids = [];
  f.client.action = async (_, id) => { ids.push(id); throw Error('timeout'); };
  for (let n = 0; n < 3; n++) {
    if (n === 2) f.rows[0].revision++;
    await assert.rejects(scanEventClock(f.client, { now: now + n, apply: true, binding }), /timeout/);
  }
  assert.equal(ids.length, 3);
  assert.equal(ids[0], ids[1]);
  assert.notEqual(ids[0], ids[2]);
});

test('实写拒绝缺少批准配置、发布不符、规则被替换或变更，预览仍可使用', async () => {
  const f = fixture([event('a', 60)]);
  const scan = pin => scanEventClock(f.client, { now, apply: true, binding: pin });
  for (const pin of [undefined, { ...binding, enabled: true }, { ...binding, release: 'a'.repeat(64) },
    { ...binding, id: binding.workflow }, { ...binding, revision: 2 }, { ...binding, workflow: binding.id }]) {
    await assert.rejects(scan(pin));
  }
  for (const items of [[], [frozen(), frozen()], [{ ...frozen(), enabled: true }], [{ ...frozen(), process: {} }]]) {
    f.client.service = async () => ({ items, hasMore: false });
    await assert.rejects(scan(binding));
  }
  assert.equal((await scanEventClock(f.client, { now })).candidateCount, 1);
  assert.deepEqual(f.requests, []);
});

test('每次写入均复核冻结状态，扫描中途解冻、切版或修订漂移会拦截下一笔', async () => {
  for (const drift of ['release', 'enabled', 'revision']) {
    for (const beforeWrite of [1, 2]) {
      const f = fixture([event('a', 60), event('b', 60)]);
      const read = f.client.call;
      f.client.call = async (...args) => {
        const page = await read(...args);
        if (args[1].query.where?.id === (beforeWrite === 1 ? 'a' : 'b') && f.requests.length === beforeWrite - 1) {
          if (drift === 'release') f.client.release = async () => 'b'.repeat(64);
          else f.client.service = async () => ({
            items: [{ ...frozen(), [drift]: drift === 'revision' ? 2 : true }], hasMore: false,
          });
        }
        return page;
      };
      await assert.rejects(scanEventClock(f.client, { now, apply: true, binding }));
      assert.equal(f.requests.length, beforeWrite - 1);
    }
  }
});

test('动作发出后若旧触发解冻，不对该次结果报成功，不继续下一笔', async () => {
  const f = fixture([event('a', 60), event('b', 60)]);
  const action = f.client.action;
  f.client.action = async (...args) => {
    const result = await action(...args);
    f.client.service = async () => ({ items: [{ ...frozen(), enabled: true }], hasMore: false });
    return result;
  };
  await assert.rejects(scanEventClock(f.client, { now, apply: true, binding }), /旧日程触发/);
  assert.deepEqual(f.writes, ['a']);
});
