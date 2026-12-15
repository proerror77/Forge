import assert from 'node:assert/strict';
import test from 'node:test';
import { createPersonalOntologyClient } from './sync-personal-life.mjs';

const client = () => createPersonalOntologyClient('http://127.0.0.1:1', 'synthetic');

test('ListEvents 可从响应体超时恢复，第二次失败后停止', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, { body, signal }) => {
    calls.push({ body, signal });
    if (calls.length === 2) return Response.json({ items: [{ id: 'event' }] });
    return { status: 200, async text() { throw new DOMException('late', 'TimeoutError'); } };
  });
  const read = () => client().evaluateFunction('ListEvents', { includeCancelled: true });
  assert.deepEqual(await read(), { items: [{ id: 'event' }] });
  assert.equal(calls[0].body, calls[1].body);
  assert.notEqual(calls[0].signal, calls[1].signal);
  await assert.rejects(read(), { name: 'TimeoutError' });
  assert.equal(calls.length, 4);
});

test('只对临时失败的查询重试，拒绝权限时停止，超时不重放动作、服务或未知函数', async t => {
  const paths = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const path = new URL(url).pathname;
    if (path === '/health') return Response.json({ ontologyRelease: 'test' });
    paths.push(path);
    if (path === '/ontology/query') return Response.json({}, { status: paths.length === 1 ? 503 : 403 });
    throw new DOMException('late', 'TimeoutError');
  });
  const c = client();
  await assert.rejects(c.queryAll('Event'), /HTTP 403/);
  assert.equal(paths.length, 2);
  await assert.rejects(c.queryAll('Event'), /HTTP 403/);
  await assert.rejects(c.applyAction('CompleteEventIfPast', 'test-id', {}), { name: 'TimeoutError' });
  await assert.rejects(c.service('example'), { name: 'TimeoutError' });
  await assert.rejects(c.evaluateFunction('Unknown'), { name: 'TimeoutError' });
  assert.deepEqual(paths, [
    '/ontology/query', '/ontology/query', '/ontology/query',
    '/ontology/actions', '/ontology/services/example', '/ontology/functions',
  ]);
});
