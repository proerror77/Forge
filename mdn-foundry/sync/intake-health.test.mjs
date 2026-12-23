import assert from 'node:assert/strict';
import test from 'node:test';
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
