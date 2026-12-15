import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { runBridge } from './bridge-personal-business-commitments.mjs';

const row = (id, properties = {}) => ({ ref: { id }, properties });
const work = (id, extra = {}) => row(id, {
  status: 'active', accessScope: 'WORK', isOpen: true, title: '准备材料',
  recordedAt: '2026-12-10T00:00:00Z', ...extra,
});
const digest = id => createHash('sha256').update(id).digest('hex').slice(0, 14);
const timeout = () => { throw new DOMException('private-data', 'TimeoutError'); };
const ok = (items, nextCursor) => Response.json({ items, nextCursor });

function fixture(serve) {
  const calls = [];
  let inFlight = 0, peak = 0;
  async function fetcher(url, opts) {
    const body = JSON.parse(opts.body);
    calls.push(body);
    peak = Math.max(peak, ++inFlight);
    try {
      await Promise.resolve();
      return await serve(body, calls.length);
    } finally { inFlight--; }
  }
  return {
    calls, peak: () => peak, types: () => calls.map(b => b.query?.type || b.action),
    run: apply => runBridge({ apply, fetcher, tokenFor: () => 'synthetic' }),
  };
}

test('only active open WORK rows may reach company, even if server ignores filters', async () => {
  const f = fixture(() => ok([
    work('a', { accessScope: 'PRIVATE', title: 'private-data PPT' }),
    work('b', { accessScope: null }), work('c', { status: 'fulfilled' }), work('d', { isOpen: 'true' }),
  ]));
  const result = await f.run(true);
  assert.deepEqual(f.calls[0].query.where, { status: 'active', isOpen: true, accessScope: 'WORK' });
  assert.deepEqual(f.types(), ['Commitment']);
  assert.equal(result.activeWorkCommitments, 0);
  assert.doesNotMatch(JSON.stringify(result), /private-data/);
});

test('complete pages and both legacy and modern markers prevent enrichment or duplicate writes', async () => {
  const f = fixture(({ query: q }) => {
    if (q.type === 'Commitment') return q.cursor ? ok([work('b'), work('c', { title: '公司介绍' })])
      : ok([work('a')], 'next');
    if (q.type === 'Evidence') return q.cursor ? ok([row('e2', { sourceSystem: 'personal_life_bridge', summary: '旧记录（personal-bridge:b，截止明天）' })])
      : ok([row('e1', { sourceSystem: 'personal_life_bridge', sourceRef: 'personal-bridge:a' })], 'next');
    if (q.type === 'SalesCollateralRequest') return ok([row('colreq-bridge-' + digest('c'), { painPointsSummary: '来源（personal-bridge:c）' })]);
    throw Error('unexpected request');
  });
  const result = await f.run(true);
  assert.equal(result.skippedCount, 3);
  assert.deepEqual(f.types(), ['Commitment', 'Commitment', 'Evidence', 'Evidence', 'SalesCollateralRequest']);
  assert.equal(f.peak(), 1);
});

test('malformed or looping pagination stops before writes without leaking diagnostics', async () => {
  for (const bad of [() => Response.json({ private: 'private-data' }), () => ok([], 'more'),
    (_, n) => ok([work('id-' + n)], 'same'), () => new Response('private-data', { status: 403 })]) {
    const f = fixture(bad);
    await assert.rejects(f.run(true), /^Error: query_Commitment_(invalid_response|bad_pagination|http_403)$/);
    assert.ok(f.calls.every(c => c.query.type === 'Commitment'));
  }
});

test('one bounded retry on timeout or transient status, dry run by default', async () => {
  const f = fixture(({ query: q }, n) => {
    if (n === 1) timeout();
    if (n === 3) return new Response('private-data', { status: 503 });
    return ok(q.type === 'Commitment' ? [work('a')] : []);
  });
  const r = await f.run();
  assert.equal(r.plannedCount, 1);
  assert.equal(r.metrics.retries, 2);
  assert.deepEqual(f.types(), ['Commitment', 'Commitment', 'Evidence', 'Evidence', 'Organization']);
  assert.equal(f.peak(), 1);
  const broken = fixture(timeout);
  await assert.rejects(broken.run(true), /^Error: query_Commitment_timeout$/);
  assert.equal(broken.calls.length, 2);
});

test('write exactly once and verify success, timeout or 409 by the exact company object and source', async () => {
  for (const collateral of [false, true]) {
    for (const status of [200, 409, 0]) {
      for (const correct of [true, false]) {
        let written;
        const f = fixture(({ query, input }) => {
          if (input) {
            written = input;
            if (!status) timeout();
            return new Response('private-data', { status });
          }
          if (query.type === 'Commitment') return ok([work('a', { title: collateral ? '公司介绍' : '备忘' })]);
          if (query.where?.id) return ok([row(query.where.id, correct ? written : {})]);
          return ok([]);
        });
        const result = await f.run(true);
        assert.equal(result.errorCount, correct ? 0 : 1);
        assert.equal(result.appliedCount, correct && status !== 409 ? 1 : 0);
        assert.equal(result.skippedCount, correct && status === 409 ? 1 : 0);
        const writes = f.calls.filter(c => c.action);
        assert.equal(writes.length, 1);
        assert.equal(writes[0].action, collateral ? 'RequestSalesCollateral' : 'RecordEvidence');
        if (collateral) assert.equal(writes[0].input.deliveryChannel, 'manual');
        assert.equal(f.calls.at(-1).query.where.id, (collateral ? 'colreq-bridge-' : 'bridge-ev-') + digest('a'));
        assert.doesNotMatch(JSON.stringify(result), /private-data/);
      }
    }
  }
});

test('matching ID with a different source blocks both actions', async () => {
  const f = fixture(({ query: q }) => {
    if (q.type === 'Commitment') return ok([work('a'), work('b', { title: '公司介绍' })]);
    if (q.type === 'Evidence') return ok([row('bridge-ev-' + digest('a'),
      { sourceSystem: 'personal_life_bridge', sourceRef: 'personal-bridge:another' })]);
    return ok([row('colreq-bridge-' + digest('b'), { painPointsSummary: '来源（personal-bridge:another）' })]);
  });
  const result = await f.run(true);
  assert.equal(result.skippedCount, 0);
  assert.deepEqual(result.errors.map(e => e.reason), ['source_conflict', 'source_conflict']);
  assert.deepEqual(f.types(), ['Commitment', 'Evidence', 'SalesCollateralRequest']);
});

test('read budget tolerates observed 87s stalls and remains within a ten-minute tick', async t => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const limits = [];
  t.mock.method(AbortSignal, 'timeout', ms => { limits.push(ms); return timeout(ms); });
  await fixture(() => ok([])).run();
  assert.deepEqual(limits, [480000, 120000]);
});
