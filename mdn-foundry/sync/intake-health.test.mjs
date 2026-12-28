import assert from 'node:assert/strict';
import test from 'node:test';
import timers from 'node:timers/promises';
import { collectAndIngest, readIntakeHealth, readIntakePage } from './collect-comm-intake.mjs';

test('retry only a timed out health GET once', async () => {
  for (const mode of ['recover', 'timeout', 'forbidden', 'other']) {
    let calls = 0;
    const run = readIntakeHealth(async (...args) => {
      calls++;
      assert.deepEqual(args, ['/health', undefined, 35000]);
      if (mode === 'other') throw new Error('unavailable');
      if (mode === 'forbidden') return { status: 403 };
      if (calls === 1 || mode === 'timeout') throw new DOMException('late', 'TimeoutError');
      return { status: 200, data: { status: 'ok' } };
    });
    if (mode === 'recover') assert.deepEqual(await run, { status: 'ok' });
    else await assert.rejects(run, /late|HTTP 403|unavailable/);
    assert.equal(calls, ['recover', 'timeout'].includes(mode) ? 2 : 1);
  }
});

test('图查询收到响应头后超时，重新读取同一页且不重放其他查询', async t => {
  const controller = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  let injected = false;
  t.mock.method(AbortSignal, 'timeout', ms => {
    if (ms !== 120_000 || injected) return timeout(ms);
    injected = true;
    return controller.signal;
  });
  const pages = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/health')) return Response.json({ status: 'ok' });
    assert.ok(url.endsWith('/ontology/query'));
    const type = JSON.parse(options.body).query.type;
    pages.push(type);
    if (type === 'Organization' && !controller.signal.aborted) {
      return { status: 200, async text() {
        controller.abort(new DOMException('deadline', 'TimeoutError'));
        throw new DOMException('body', 'AbortError');
      } };
    }
    return Response.json({ items: [] });
  });
  await collectAndIngest({
    fixtureData: {}, token: 'synthetic', classifier: 'rules', gatewayExplicit: true,
    overridesPath: null, knownContactsPath: null,
  });
  assert.deepEqual(pages.sort(), ['CommunicationIntake', 'Opportunity', 'Organization', 'Organization', 'Person']);
});

test('总扫描预算耗尽后不再发请求，取消与语法错误不会导致重试', async () => {
  for (const reason of [new DOMException('timeout', 'TimeoutError'), new DOMException('cancel', 'AbortError'), new SyntaxError()]) {
    const controller = new AbortController();
    let attempts = 0;
    await assert.rejects(readIntakePage(async () => {
      attempts++;
      if (reason.name === 'TimeoutError') controller.abort(reason);
      throw reason;
    }, controller.signal), error => error === reason);
    assert.equal(attempts, 1);
  }
});

test('分页只有连续 502 延长退避，其他错误不增加重试次数', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const statuses of [[503, 502], ['timeout', 502], [502, 503], [502, 'timeout'], [403]]) {
    let calls = 0;
    const read = readIntakePage(async () => {
      const status = statuses[calls++];
      if (status === 'timeout') throw new DOMException('late', 'TimeoutError');
      return { status };
    }, new AbortController().signal, 'http://127.0.0.1:4780');
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(400);
    if (statuses.at(-1) === 'timeout') await assert.rejects(read, { name: 'TimeoutError' });
    else assert.equal((await read).status, statuses.at(-1));
    assert.equal(calls, statuses.length);
  }
});

test('502 退避中取消扫描立即保留取消原因，不再请求', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const budget = new AbortController();
  const read = t.mock.fn(async () => ({ status: 502 }));
  const result = readIntakePage(read, budget.signal, 'http://127.0.0.1:4780');
  await new Promise(resolve => setImmediate(resolve));
  budget.abort(new DOMException('deadline', 'TimeoutError'));
  await assert.rejects(result, error => error === budget.signal.reason);
  assert.equal(read.mock.callCount(), 1);
});

test('图查询仅公司本机延长 502 退避，未指定读取地址只重试一次', async t => {
  const waits = [];
  t.mock.method(timers, 'setTimeout', async ms => { waits.push(ms); });
  const read = t.mock.fn(async () => ({ status: 502 }));
  assert.equal((await readIntakePage(read, new AbortController().signal)).status, 502);
  assert.equal(read.mock.callCount(), 2);
  assert.deepEqual(waits.splice(0), [400]);

  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/health')) return Response.json({ status: 'ok' });
    assert.ok(url.endsWith('/ontology/query'));
    if (JSON.parse(options.body).query.type !== 'Organization') return Response.json({ items: [] });
    requests.push(url);
    return new Response(null, { status: 502 });
  });
  for (const port of [4781, 4780]) {
    const gatewayUrl = 'http://127.0.0.1:' + port;
    await assert.rejects(collectAndIngest({
      fixtureData: {}, token: 'synthetic', classifier: 'rules', gatewayExplicit: true,
      gatewayUrl, overridesPath: null, knownContactsPath: null,
    }), /Organization HTTP 502/);
    const delays = port === 4780 ? [400, 3_600, 8_000, 14_000, 16_000] : [400];
    assert.deepEqual(waits.splice(0), delays);
    assert.deepEqual(requests.splice(0), Array(delays.length + 1).fill(gatewayUrl + '/ontology/query'));
  }
});
