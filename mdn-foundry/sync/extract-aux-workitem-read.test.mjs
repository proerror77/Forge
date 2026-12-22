import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractBoundFeishuCompletions } from './extract-aux-pipeline-inputs.mjs';

const row = id => ({
  ref: { type: 'WorkItem', id },
  properties: { sourceSystem: 'feishu_task', status: 'todo', sourceId: '33333333-4444-4555-8666-000000000001' },
});

function options(page) {
  return {
    gatewayUrl: 'http://127.0.0.1:4780',
    dryRun: true,
    fetchImpl: async (_, { body, signal }) => ({
      ok: true,
      json: () => page(JSON.parse(body).query, signal),
    }),
    runCommand: () => assert.fail('must validate all bindings before calling Feishu'),
  };
}

test('short WorkItem pages still exclude duplicate GUIDs, with one scan budget', async t => {
  const timeout = t.mock.method(AbortSignal, 'timeout');
  const result = await extractBoundFeishuCompletions('test', options(({ cursor }, signal) => {
    assert.ok(signal instanceof AbortSignal);
    if (!cursor) return { items: [row('wi-a')], nextCursor: 'page-two' };
    assert.equal(cursor, 'page-two');
    return { items: [row('wi-b')] };
  }));
  assert.equal(result.scopedWorkItems, 0);
  assert.deepEqual(timeout.mock.calls.map(c => c.arguments[0]), [120_000, 35_000, 35_000]);
});

test('incomplete WorkItem scans cannot overwrite an existing completion snapshot', async t => {
  const outputDir = mkdtempSync(join(tmpdir(), 'workitem-read-'));
  t.after(() => rmSync(outputDir, { recursive: true, force: true }));
  const file = join(outputDir, 'feishu_task_completion_signals.csv');
  writeFileSync(file, 'previous');
  for (const page of [
    () => ({}),
    () => ({ items: [], nextCursor: 'more' }),
    () => ({ items: [row('wi-a')], hasMore: true }),
    () => ({ items: [row('wi-a')], nextCursor: 'repeat' }),
    ({ cursor }) => ({ items: [row('wi-a')], nextCursor: String(Number(cursor ?? 0) + 1) }),
    () => { throw new DOMException('WorkItem timeout', 'TimeoutError'); },
  ]) {
    await assert.rejects(extractBoundFeishuCompletions('test', {
      ...options(page), outputDir, dryRun: false,
    }), /WorkItem/);
    assert.equal(readFileSync(file, 'utf8'), 'previous');
  }
});
