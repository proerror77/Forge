import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { syncIntentClusterSignals } from './extract-seo-geo-inputs.mjs';

const gatewayUrl = 'http://127.0.0.1:4780';
const token = 'fixture-only-token';
const referenceTime = '2026-12-27T02:46:07.000Z';
const input = { minPainFrequency: 3, referenceTime };
const read = '/ontology/functions';
const write = '/ontology/services/submit_stream_batch';
const receipt = '/ontology/services/index_status';
const rows = [{ id: 'fixture-cluster' }];
const snapshot = (sourceRows = []) => Response.json({ scannedPainSignals: 138, sourceRows });
const timeout = () => new DOMException('private-detail', 'TimeoutError');

async function run(steps, options = {}) {
  const calls = [];
  const result = await syncIntentClusterSignals({
    gatewayUrl, token, ...input, ...options,
    fetcher: async (url, init) => {
      calls.push({ url, ...init });
      return steps[calls.length - 1](init);
    },
  });
  assert.equal(calls.length, steps.length);
  assert.doesNotMatch(JSON.stringify(result), /fixture-only-token|private-detail/);
  return { calls, result };
}

test('默认地址下，演练及无令牌都不访问网关', async () => {
  for (const [options, reason] of [[{ dryRun: true }, 'dry_run'], [{ token: '' }, 'missing_token']]) {
    const { result } = await run([], { ...options, gatewayUrl: undefined });
    assert.equal(result.status, 'skipped');
    assert.equal(result.reason, reason);
  }
});

test('本机读取允许 32 秒耗时，保留更长的显式时限，空结果无需提交', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const timers = t.mock.method(AbortSignal, 'timeout', ms =>
    ms <= 32_025 ? AbortSignal.abort(timeout()) : new AbortController().signal);
  for (const timeoutMs of [20_000, 110_000]) {
    const { result, calls } = await run([({ signal }) => {
      now += 32_025;
      signal.throwIfAborted();
      return snapshot();
    }], { timeoutMs });
    assert.equal(result.status, 'no_change');
    assert.equal(result.scannedPainSignals, 138);
    assert.equal(result.sourceRowsSubmitted, 0);
    assert.equal(calls[0].redirect, 'error');
  }
  assert.deepEqual(timers.mock.calls.map(c => c.arguments[0]), [40_000, 110_000]);
});

test('相同的只读请求超时后仅重读一次，批次和索引确认各执行一次', async t => {
  const timers = t.mock.method(AbortSignal, 'timeout', () => new AbortController().signal);
  const { result, calls } = await run([
    () => { throw timeout(); }, () => snapshot(rows),
    () => Response.json({ id: 'test-tx' }), () => Response.json({ id: 'test-tx', state: 'applied' }),
  ]);
  assert.equal(result.status, 'ok');
  assert.equal(result.sourceRowsSubmitted, 1);
  assert.deepEqual(calls.map(c => c.url), [read, read, write, receipt].map(path => gatewayUrl + path));
  assert.deepEqual(timers.mock.calls.map(c => c.arguments[0]), [40_000, 40_000, 20_000, 5_000]);
  assert.notEqual(calls[0].signal, calls[1].signal);
  assert.equal(calls[0].body, calls[1].body);
  for (const request of calls.slice(0, 2)) {
    assert.equal(request.method, 'POST');
    assert.equal(request.redirect, 'error');
    assert.equal(request.headers.Authorization, 'Bearer ' + token);
    assert.deepEqual(JSON.parse(request.body), { function: 'SynthesizeIntentClusterPainSignals', input });
  }
  const payload = { source: 'BuyerIntentClusterRefreshSource', stream: 'mdn-intent-cluster-signals',
    mode: 'batch', observedAt: referenceTime, rows, deleted: [] };
  const batchId = 'intent-signals-' + createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 24);
  assert.deepEqual(JSON.parse(calls[2].body), { batchId, ...payload });
  assert.deepEqual(JSON.parse(calls[3].body), { id: 'test-tx' });
});

test('仅本机瞬态网关错误及明确可重试的 500 允许一次重读', async () => {
  for (const status of [500, 502, 503, 504]) {
    const fail = () => status === 500
      ? Response.json({ retryable: true }, { status }) : new Response('private-detail', { status });
    const { result } = await run([fail, status === 504 ? fail : () => snapshot()]);
    assert.equal(result.status, status === 504 ? 'error' : 'no_change');
    if (status === 504) assert.match(result.warning, /504/);
  }
});

test('读取响应体超时可以恢复，迟到的有效正文不能写入', async t => {
  let timer, now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.method(AbortSignal, 'timeout', () => {
    timer = new AbortController();
    return timer.signal;
  });
  const stalled = ({ signal }) => ({ ok: true, status: 200, text: () => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(new DOMException('private-detail', 'AbortError')), { once: true });
    timer.abort(timeout());
  }) });
  const late = () => ({ ok: true, status: 200, text() { now += 40_001; return JSON.stringify({ sourceRows: rows }); } });
  assert.equal((await run([stalled, () => snapshot()])).result.status, 'no_change');
  const { result } = await run([late, late]);
  assert.equal(result.status, 'error');
  assert.match(result.warning, /timeout/i);
  assert.equal(result.sourceRowsSubmitted, 0);
});

test('认证、永久错误、重定向、无效响应和外部取消均不重试或提交', async () => {
  for (const fail of [
    ...[301, 400, 401, 403, 408, 429, 500].map(status => () => new Response('private-detail', { status })),
    ...[500, 502, 503, 504].map(status => () => Response.json({ retryable: false, message: 'private-detail' }, { status })),
    () => Response.json({ error: { retryable: false } }, { status: 502 }),
    () => new Response('private-detail'), () => new Response(''),
    () => new Response('{', { status: 502 }), () => new Response('private-detail',
      { status: 503, headers: { 'Content-Type': 'application/json' } }),
    () => ({ ok: true, status: 200, redirected: true, text: () => JSON.stringify({ sourceRows: rows }) }),
    () => Response.json({ sourceRows: [], error: 'private-detail' }),
    () => Response.json({ sourceRows: [], scannedPainSignals: 'private-detail' }),
    ...[{}, null, { sourceRows: null }, { sourceRows: {} }, { sourceRows: [null] },
      { sourceRows: [{}] }, { sourceRows: [{ id: ' ' }] }].map(value => () => Response.json(value)),
    () => { throw new DOMException('private-detail', 'AbortError'); },
    () => { throw new TypeError('timeout private-detail'); },
  ]) {
    const { result } = await run([fail]);
    assert.equal(result.status, 'error');
    assert.equal(result.sourceRowsSubmitted, 0);
    assert.ok(result.warning);
  }
  const { result } = await run([() => new Response('', { status: 404 })]);
  assert.equal(result.status, 'unsupported');
  assert.equal(result.reason, 'function_not_available');
});

test('其他地址保持单次读取和原超时', async t => {
  const timers = t.mock.method(AbortSignal, 'timeout', () => new AbortController().signal);
  for (const other of [gatewayUrl + '/', gatewayUrl + '/api', 'http://localhost:4780', 'http://127.0.0.1:4781', 'https://gateway.test']) {
    const { result, calls } = await run([() => new Response('', { status: 503 })], { gatewayUrl: other });
    assert.equal(result.status, 'error');
    assert.equal(calls[0].redirect, undefined);
  }
  assert.deepEqual(timers.mock.calls.map(c => c.arguments[0]), Array(5).fill(20_000));
});

test('提交失败或索引失败时不重放读取或写入', async () => {
  for (const steps of [
    [() => new Response('', { status: 503 })],
    [() => { throw new DOMException('write timeout', 'TimeoutError'); }],
    [() => Response.json({ id: 'test-tx' }), () => Response.json({ id: 'test-tx', state: 'failed' })],
  ]) {
    const { result, calls } = await run([() => snapshot(rows), ...steps]);
    assert.equal(result.status, 'error');
    assert.equal(result.sourceRowsSubmitted, 0);
    assert.deepEqual(calls.map(c => c.url), [read, write, receipt].slice(0, calls.length).map(path => gatewayUrl + path));
  }
});

test('重读仅使用整体时限内的剩余时间，预算耗尽后不再请求', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const timers = t.mock.method(AbortSignal, 'timeout', () => new AbortController().signal);
  const slow = () => { now += 65_000; throw timeout(); };
  const late = () => { now += 90_000; throw timeout(); };
  assert.equal((await run([slow, () => snapshot()], { timeoutMs: 65_000 })).result.status, 'no_change');
  assert.equal((await run([late])).result.status, 'error');
  assert.deepEqual(timers.mock.calls.map(c => c.arguments[0]), [65_000, 25_000, 40_000]);
});
