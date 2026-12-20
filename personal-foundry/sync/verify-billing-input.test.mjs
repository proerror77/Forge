import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readBillingMessages } from './run-life-automation.mjs';
import { verifyBillingSnapshot } from './verify-billing-input.mjs';

const ok = data => ({ ok: true, stdout: JSON.stringify(data) });
const metadata = (id, subject = 'Receipt') => ok({ id, payload: { headers: [
  { name: 'from', value: 'billing@example.invalid' },
  { name: 'Subject', value: subject },
  { name: 'DATE', value: '2026-12-01' },
] } });
function bridge(list, get = metadata) {
  return { bridgePath: 'fixture', runCommand: async (cmd, args) => {
    assert.equal(cmd, 'python3');
    assert.equal(args[0], 'fixture');
    const params = JSON.parse(args.at(-1));
    return args[4] === 'list' ? list(params) : get(params.id);
  } };
}

test('账单日常任务遍历第九条之后的数据，独立重采不继承一天的时间窗口', async () => {
  let fullScan = false;
  const opts = bridge(({ pageToken, q }) => {
    assert.equal(q.includes('newer_than:'), !fullScan);
    return ok(pageToken ? { messages: [{ id: 'ninth' }] } :
      { messages: Array.from({ length: 8 }, (_, i) => ({ id: 'fixture' + i })), nextPageToken: 'second' });
  }, id => metadata(id, id === 'ninth' ? 'Payment failed' : 'Receipt'));
  const { messages, coverage } = await readBillingMessages(opts);
  assert.equal(messages.length, 9);
  assert.equal(coverage.pages, 2);
  assert.equal(coverage.messages, 9);
  assert.ok(!JSON.stringify(coverage).includes('ninth'));
  fullScan = true;
  await assert.rejects(verifyBillingSnapshot(opts), /不能证明空批次/);
});

test('只有明确空结果或完整读取后无扣费失败的结果可核实空文件', async () => {
  for (const data of [{ resultSizeEstimate: 0 }, { messages: [{ id: 'test' }] }]) {
    const result = await verifyBillingSnapshot(bridge(() => ok(data)));
    assert.equal(result.confirmedEmpty, true);
    assert.equal(result.csv, 'id,dedupeKey,updatedAt,row_json\n');
    assert.equal(result.coverage.fullScan, true);
  }
});

test('空响应、缺页、重复、伪空、异常退出、缺邮件头与身份错误不能变成空证据', async () => {
  for (const data of [{}, { messages: [] }, { messages: [], resultSizeEstimate: 2 },
    { messages: [{ id: 'x' }], nextPageToken: 'loop' }, { messages: [{ id: 'x' }], hasMore: true },
    { messages: [{ id: 'x' }, { id: 'x' }] }, { messages: [{}] }, { error: {}, resultSizeEstimate: 0 }]) {
    await assert.rejects(verifyBillingSnapshot(bridge(() => ok(data))));
  }
  await assert.rejects(verifyBillingSnapshot(bridge(() => ({ ok: false }))), /列表失败/);
  const read = () => ok({ messages: [{ id: 'sensitive' }] });
  for (const get of [() => ok({}), () => metadata('wrong'), () => ({ ok: false }), () => metadata('sensitive', '')])
    await assert.rejects(verifyBillingSnapshot(bridge(read, get)), /元数据读取失败/);
});

test('汇总逐条失败的摘要，不暴露消息标识、内容或下游异常明文', async () => {
  const ids = ['sensitive-a', 'sensitive-b'];
  await assert.rejects(verifyBillingSnapshot(bridge(() => ok({ messages: ids.map(id => ({ id })) }),
    () => { throw new Error('sensitive'); })), err => {
    assert.ok(!err.message.includes('sensitive'));
    return ids.every(id => err.message.includes(createHash('sha256').update(id).digest('hex').slice(0, 14)));
  });
});

test('Gmail 桥接缺失时保留独立提醒预览，失败退出且无外部写入', async t => {
  const { runLifeAutomation, resolveCliExitCode } = await import('./run-life-automation.mjs');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const home = mkdtempSync(join(tmpdir(), 'billing-read-'));
  const previous = process.env.MDN_GWS_BRIDGE_PATH;
  process.env.MDN_GWS_BRIDGE_PATH = join(home, 'absent');
  t.after(() => {
    rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.MDN_GWS_BRIDGE_PATH;
    else process.env.MDN_GWS_BRIDGE_PATH = previous;
  });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls.push([url, JSON.parse(opts.body).function]);
    return Response.json({ items: [{ id: 's-a', status: 'payment_failed', serviceName: 'fixture' }] });
  });
  const result = await runLifeAutomation({ job: 'subs-alert', mode: 'dry-run', personalHomeDir: home,
    personalGatewayUrl: 'http://mock.invalid', personalToken: 'fixture', companyToken: 'fixture', companyGatewayUrl: 'http://mock.invalid' });
  assert.equal(resolveCliExitCode(result), 1);
  assert.equal(result.billingCoverage, null);
  assert.equal(result.delivery.dispatched, false);
  assert.deepEqual(calls, [['http://mock.invalid/ontology/functions', 'ListSubscriptions']]);
});
