import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runIntegrity } from './wechat-integrity.mjs';

const start = Date.parse('2026-12-15T03:00:00Z');
const min = 60_000;
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wechat-tick-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = {
    dir, calls: [], events: [], receipts: [], failed: false, health: false, sources: 1,
    audit: { total: 1, verified: 1, created: 0, pending: 0, conflicts: 0, company: 1,
      personal: 0, invalid: 0, unknown: 0, failed: 0, expired: 0 },
  };
  const queues = new Set();
  const options = {
    dir, inbox: join(dir, 'input'), snapshotPath: join(dir, 'test'), apply: true,
    prepare: async args => {
      env.calls.push(args);
      const coverage = { gap: !env.health, expired: false, checkedChatCount: 9, staleChatCount: env.health ? 0 : 1,
        ftsFailureCount: 0, unknownShardCount: env.health ? 0 : 1 };
      const staged = args.run && env.sources && !queues.has(args.queuePath) ? 1 : 0;
      if (staged) {
        writeFileSync(args.queuePath, JSON.stringify({ format: 'wechat-backfill-v1', channels: { wechat: [
          { channel: 'wechat', rawKey: 'wx:fixture', messages: [
            { id: 'one', text: '合成', direction: 'inbound', occurredAt: new Date(args.now).toISOString() },
          ] },
        ] } }), { flag: 'wx', mode: 0o600 });
        queues.add(args.queuePath);
      }
      return { coverage, scopeHash: env.scopeHash ?? 'test-scope',
        completeCoverage: !!args.gapOpenedAt && args.expectedScopeHash === (env.scopeHash ?? 'test-scope'),
        sourceCount: env.sources, invalid: 0, unknownChat: 0, outsideWindow: 0, ambiguous: 0,
        conflicts: 0, queueCount: queues.has(args.queuePath) ? 1 : 0, candidates: staged, staged, queuePath: args.queuePath, secret: 'sensitive',
        status: !env.sources ? 'waiting_source' : staged ? 'staged' : 'no_change', ...env.batch };
    },
    reconcile: async args => {
      assert.equal(args.apply, true);
      return { ...env.audit, raw: 'sensitive' };
    },
    notify: async receipt => {
      env.receipts.push(receipt);
      return { verified: true, messageId: 'om_secret' };
    },
    publish: async event => {
      if (env.failed) throw new Error('sensitive');
      env.events.push(event);
      return { verified: true };
    },
  };
  env.tick = (minutes, extra) => runIntegrity({ ...options, now: start + min * minutes, ...extra });
  return env;
}

test('只读不建状态，按上海日历执行 3/7/30 天批次，健康检查不重复发证据', async t => {
  const f = fixture(t);
  assert.equal((await f.tick(0, { apply: false })).status, 'not_checked');
  assert.deepEqual(readdirSync(f.dir), []);
  for (const minutes of [0, 10, 20, 30, 13 * 60, 6 * 24 * 60]) await f.tick(minutes);
  assert.deepEqual(f.calls.filter(c => c.run).map(c => c.days), [30, 3, 7, 30]);
  assert.equal(f.calls.filter(c => !c.run).length, 6);
  assert.equal(f.events.filter(e => e.type === 'DataSourceHealth').length, 1);
  assert.equal(f.events.filter(e => e.type === 'DataReconciliation').length, 4);
  assert.equal(statSync(join(f.dir, 'state.json')).mode & 0o777, 0o600);
  assert.doesNotMatch(JSON.stringify(f.events), /sensitive|om_secret/);
});

test('网关失败时先保存缺口、独立告警，原始证据重试，补全后一次恢复', async t => {
  const f = fixture(t);
  f.failed = true;
  const first = await f.tick(0);
  assert.equal(first.evidencePending, 4);
  await f.tick(50);
  assert.equal(f.receipts.length, 0);
  await f.tick(60);
  await f.tick(70);
  assert.deepEqual(f.receipts.map(r => r.kind), ['alert']);
  f.failed = false;
  f.health = true;
  const next = await f.tick(80);
  assert.equal(next.status, 'healthy');
  assert.equal(next.batch.completeCoverage, true);
  assert.equal(next.evidencePending, 0);
  assert.equal(f.events[0].at, new Date(start).toISOString());
  assert.equal(new Set(f.events.map(e => e.id)).size, f.events.length);
  assert.deepEqual(f.events.filter(e => e.type === 'DataGap').map(e => e.details.status), ['open', 'closed']);
  await f.tick(90);
  assert.deepEqual(f.receipts.map(r => r.kind), ['alert', 'recovery']);
  assert.doesNotMatch(JSON.stringify(next), /sensitive|om_secret/);
  f.health = false;
  await f.tick(100);
  const queues = f.calls.filter(c => c.run).map(c => c.queuePath);
  assert.notEqual(queues.at(-1), queues[0]);
});

test('首次登记沿用已证实的开始时间，发送后失败仅回读，未知发送结果不重发', async t => {
  const f = fixture(t);
  const firstObservedAt = new Date(start - 60 * min).toISOString();
  const previous = { messageId: 'om_a', chatId: 'oc_a', receiptText: 'sensitive' };
  const result = await f.tick(0, { firstObservedAt, notify: async () => {
    throw Object.assign(new Error('sensitive'), previous);
  } });
  assert.equal(result.receiptsPending, 1);
  assert.equal(result.openedAt, firstObservedAt);
  assert.doesNotMatch(JSON.stringify(result), /sensitive|om_a/);
  await f.tick(10);
  await f.tick(20);
  assert.deepEqual(f.receipts.map(r => r.previous), [previous]);
  const g = fixture(t);
  let during;
  await g.tick(0, { firstObservedAt, notify: async () => {
    during = await g.tick(0, { apply: false });
    throw new Error('wechat_receipt_send_uncertain');
  } });
  assert.equal(during.uncertain, 1);
  assert.equal((await g.tick(10)).uncertain, 1);
  assert.equal(g.receipts.length, 0);
});

test('旧队列、缺少来源、窗口滚过、覆盖不明、过期及冲突均不能关闭', async t => {
  for (const issue of ['none', 'gone', 'expired', 'failed', 'unknown', 'invalid', 'pending', 'conflicts',
    'partial', 'scope', 'proof', 'outsideWindow', 'archiveSkipped', 'coverage', 'rolled']) {
    const f = fixture(t);
    if (issue === 'none') f.sources = 0;
    await f.tick(0);
    f.health = true;
    if (issue === 'gone') f.sources = 0;
    else if (issue in f.audit) f.audit[issue] = 1;
    else if (issue === 'scope') f.scopeHash = 'different';
    else if (issue === 'proof') f.batch = { completeCoverage: false };
    else if (issue === 'partial') f.audit.total++;
    else if (issue === 'coverage') f.batch = { coverage: { gap: false } };
    else if (issue === 'outsideWindow') f.batch = { outsideWindow: 1 };
    else if (issue === 'archiveSkipped') f.batch = { archiveSkipped: true };
    const report = await f.tick(issue === 'rolled' ? 91 * 24 * 60 : 30);
    assert.equal(report.status, 'open', issue);
  }
});

test('运行互斥，异常脱敏，后续可继续检查并告警', async t => {
  const f = fixture(t);
  const result = await f.tick(0, { prepare: async () => {
    assert.equal((await f.tick(0)).status, 'busy');
    throw new Error('sensitive');
  } });
  assert.equal(result.status, 'open');
  assert.equal(result.error, 'archive_failed');
  assert.doesNotMatch(JSON.stringify(result), /sensitive/);
  assert.equal((await f.tick(60)).error, null);
  assert.equal(f.receipts.length, 1);
});

test('遗留的死进程锁可回收，未知锁不动', async t => {
  const f = fixture(t);
  const lock = join(f.dir, '.running');
  mkdirSync(lock);
  writeFileSync(join(lock, '99999999-12345678-1234-1234-1234-123456789012'), '');
  assert.equal((await f.tick(0)).status, 'open');
  mkdirSync(lock);
  writeFileSync(join(lock, 'unknown'), '');
  assert.equal((await f.tick(10)).status, 'busy');
  assert.deepEqual(readdirSync(lock), ['unknown']);
});

test('账本未确认关闭时不发恢复通知，重试只发一次', async t => {
  const f = fixture(t);
  await f.tick(0);
  await f.tick(60);
  f.health = true;
  f.failed = true;
  const pending = await f.tick(70);
  assert.ok(pending.evidencePending > 0);
  assert.deepEqual(f.receipts.map(r => r.kind), ['alert']);
  f.failed = false;
  await f.tick(80);
  await f.tick(90);
  assert.deepEqual(f.receipts.map(r => r.kind), ['alert', 'recovery']);
});

test('候选先于状态落盘，重跑按现有队列核账', async t => {
  const f = fixture(t);
  f.batch = { staged: 0, status: 'no_change', queueCount: 1 };
  await f.tick(0);
  f.health = true;
  assert.equal((await f.tick(30)).status, 'healthy');
});

test('首次缺快照或读快照失败时延迟绑定首个有效作用域，补全后可关闭且绑定后不可改写', async t => {
  // 场景 1：首次缺少统一快照（waiting_snapshot / scopeHash=null），后续快照恢复并提供匹配完整导出后可正常关闭并发恢复回执
  const f = fixture(t);
  const open = await f.tick(0, {
    prepare: async () => ({
      status: 'waiting_snapshot',
      scopeHash: null,
      coverage: { gap: true, expired: true, checkedChatCount: 0, staleChatCount: 0, unknownShardCount: 0, ftsFailureCount: 0 },
    }),
  });
  assert.equal(open.status, 'open');
  await f.tick(60, {
    prepare: async () => ({
      status: 'waiting_snapshot',
      scopeHash: null,
      coverage: { gap: true, expired: true, checkedChatCount: 0, staleChatCount: 0, unknownShardCount: 0, ftsFailureCount: 0 },
    }),
  });
  assert.deepEqual(f.receipts.map(r => r.kind), ['alert']);

  // 健康快照恢复并携带有效 scopeHash：一次性绑定 scopeHash，通过覆盖证明并关闭缺口、发恢复通知
  f.health = true;
  const closed = await f.tick(70);
  assert.equal(closed.status, 'healthy');
  assert.equal(closed.batch.completeCoverage, true);
  assert.deepEqual(f.receipts.map(r => r.kind), ['alert', 'recovery']);

  // 场景 2：首次读取快照抛错（archive_failed），后续有效快照绑定一次后，若作用域再次漂移仍拒绝关闭
  const g = fixture(t);
  const failed = await g.tick(0, { prepare: async () => { throw new Error('missing_snapshot'); } });
  assert.equal(failed.status, 'open');
  assert.equal(failed.error, 'archive_failed');
  g.scopeHash = 'bound-scope';
  await g.tick(30); // 仍不健康，但此时一次性绑定 bound-scope
  g.health = true;
  g.scopeHash = 'drifted-scope';
  const blocked = await g.tick(60);
  assert.equal(blocked.status, 'open');
  assert.equal(g.calls.at(-1).expectedScopeHash, 'bound-scope');
});
