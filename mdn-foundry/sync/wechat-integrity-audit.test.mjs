import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync,
  statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runIntegrity } from './wechat-integrity.mjs';
import { publishEvidence } from './wechat-integrity-evidence.mjs';

const start = Date.parse('2026-12-15T03:00:00Z');
const minutes = n => n * 60_000;
const at = n => new Date(start + minutes(n)).toISOString();
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wx-audit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'state.json');
  const root = join(dir, 'audit-v1');
  const gap = 'wx-gap-' + start;
  const calls = [], events = [], notices = [];
  const f = {
    dir, file, root, gap, calls, events, notices, scope: 'fixture-scope', batch: {}, audit: {}, health: {},
    state: () => JSON.parse(readFileSync(file)),
    write: state => writeFileSync(file, JSON.stringify(state), { mode: 0o600 }),
    path: (n, kind = 'batch') => join(root, gap + '-' + kind + '-' + (start + minutes(n)), 'event.json'),
    series: () => events.filter(e => e.type === 'BackfillRun' || e.type === 'DataReconciliation'),
    timestamps: () => f.series().map(e => (Date.parse(e.at) - start) / minutes(1)),
    tick: (n, extra) => runIntegrity({
      dir, now: start + minutes(n), apply: true, inbox: join(dir, 'in'), snapshotPath: join(dir, 'snap'),
      prepare: async ({ run, days, queuePath }) => {
        if (run) calls.push(days);
        if (run && f.rejectBatch) throw new Error('private-body');
        return {
          status: 'waiting_source', coverage: { gap: true, expired: false, checkedChatCount: 35,
            staleChatCount: 12, unknownShardCount: 1, ftsFailureCount: 0, ...f.health },
          scopeHash: f.scope, queuePath, completeCoverage: false,
          archiveCount: n + 1, archiveBytes: n + 300, archiveSkipped: false,
          queueCount: 14, historySourceCount: 0, inboxSourceCount: 0, sourceCount: 0, candidates: 0,
          staged: 0, invalid: 0, unknownChat: 0, outsideWindow: 0, ambiguous: 0, conflicts: 0,
          duplicates: 0, ...(run && f.batch),
        };
      },
      reconcile: async () => {
        if (f.rejectAudit) throw new Error('private-body');
        return { total: 0, verified: 0, created: 0, pending: 0, conflicts: 0, company: 0, personal: 0,
          invalid: 0, unknown: 0, failed: 0, expired: 14, planned: 0, duplicates: 0, ...f.audit };
      },
      publish: async event => { events.push(event); return { verified: true }; },
      notify: async ({ kind }) => { notices.push(kind); return { verified: true, messageId: 'private-receipt' }; },
      ...extra,
    }),
  };
  return f;
}

async function run(f, times) {
  for (const n of times) await f.tick(n);
}

test('相同空配对只提交首尾，保持原有日历、健康和告警，逐次审计可用原发布器重放', async t => {
  const f = setup(t);
  await run(f, [0, 10, 30, 60, 60, 80, 90, 120]);
  assert.deepEqual(f.calls, [30, 3, 3, 3, 3]);
  assert.deepEqual(f.timestamps(), [0, 0, 30, 30]);
  assert.deepEqual(f.notices, ['alert']);
  assert.equal(f.events.filter(e => e.type === 'DataSourceHealth').length, 1);
  assert.equal(f.events.filter(e => e.type === 'DataGap').length, 1);
  assert.equal(f.state().outbox.length, 0);
  const rows = new Map();
  const client = { queryAll: async (_, { id }) => rows.has(id) ? [rows.get(id)] : [],
    applyAction: async (_, __, properties) => rows.set(properties.id, { properties }) };
  assert.equal(statSync(f.root).mode & 0o777, 0o700);
  assert.equal(readdirSync(f.root).length, 10);
  for (const n of [0, 30, 60, 90, 120]) {
    for (const kind of ['batch', 'audit']) {
      const file = f.path(n, kind);
      assert.equal(statSync(join(file, '..')).mode & 0o777, 0o700);
      assert.equal(statSync(file).mode & 0o777, 0o600);
      const raw = readFileSync(file, 'utf8');
      assert.doesNotMatch(raw, /private|fixture-scope|queuePath|archiveBytes|sender/);
      const { sha256, event } = JSON.parse(raw);
      assert.equal(sha256, sha(event));
      assert.equal(event.at, at(n));
      assert.equal(event.id, f.gap + '-' + kind + '-' + (start + minutes(n)));
      assert.deepEqual(await publishEvidence(event, client), await publishEvidence(event, client));
    }
  }
  assert.equal(rows.size, 10);
  f.audit.expired = 15;
  await run(f, [150, 180, 210]);
  assert.deepEqual(f.timestamps(), [0, 0, 30, 30, 120, 120, 150, 150]);
  assert.deepEqual(f.series().slice(4, 6), ['batch', 'audit'].map(k => JSON.parse(readFileSync(f.path(120, k))).event));
  f.audit.failed = 1;
  await f.tick(240);
  assert.deepEqual(f.timestamps().slice(-4), [210, 210, 240, 240]);
  assert.equal(f.series().at(-1).details.failed, 1);
  assert.equal(f.state().gap.alert, true);
});

test('非空、不完整、新指标、非数值和异常计数不得压缩或泄漏敏感字段', async t => {
  for (const [side, key, value] of [
    ...'sourceCount candidates staged invalid unknownChat outsideWindow ambiguous conflicts duplicates historySourceCount inboxSourceCount'
      .split(' ').map(k => ['batch', k, 1]),
    ...'total verified created pending conflicts company personal invalid unknown failed duplicates planned'
      .split(' ').map(k => ['audit', k, 1]),
    ['batch', 'completeCoverage', true], ['batch', 'completeCoverage', null], ['batch', 'status', 'unknown'],
    ['batch', 'archiveSkipped', null], ['batch', 'invalid', null], ['batch', 'staged', '0'], ['batch', 'scopeHash', 'other'],
    ['batch', 'unexpectedMetric', 0], ['audit', 'extraField', 'private-body'], ['audit', 'failed', undefined],
    ['audit', 'expired', -1], ['audit', 'expired', null], ['audit', 'expired', 0.5],
    ['audit', 'expired', Number.MAX_SAFE_INTEGER + 1],
  ]) {
    const f = setup(t);
    f[side][key] = value;
    await run(f, [0, 30, 60, 90]);
    assert.deepEqual(f.timestamps(), [0, 0, 30, 30, 60, 60, 90, 90], key);
    assert.doesNotMatch(JSON.stringify(f.events), /private-body/);
    assert.equal(f.state().gap.alert, true);
  }
});

test('已投递一半的旧队列完全保留，当前待定末次遇故障按原顺序重试', async t => {
  const f = setup(t);
  await run(f, [0, 30, 60]);
  const old = { ...f.series()[1], at: at(-10), id: 'legacy-unpaired-audit' };
  const state = f.state();
  state.outbox.push(old);
  f.write(state);
  await f.tick(90, { publish: async () => { throw new Error('offline'); } });
  assert.deepEqual(f.state().outbox, [old]);
  f.rejectAudit = true;
  await f.tick(120, { publish: async () => ({ verified: false }) });
  const pending = f.state().outbox;
  assert.deepEqual(pending.map(e => e.at), [-10, 90, 90, 120, 120].map(at));
  assert.equal(pending.at(-1).details.status, 'reconcile_failed');
  assert.deepEqual(JSON.parse(readFileSync(f.path(120, 'failed'))).event, pending.at(-1));
  await f.tick(121);
  await f.tick(122);
  assert.deepEqual(f.events.slice(-5), pending);
  assert.deepEqual(f.notices, ['alert']);
  f.rejectBatch = true;
  await f.tick(150);
  assert.equal(f.series().at(-1).details.status, 'backfill_failed');
  assert.deepEqual(JSON.parse(readFileSync(f.path(150, 'failed'))).event, f.series().at(-1));
});

test('上海跨日、跨周、间隔满一小时、健康或作用域变化保留边界，未运行新批次也能清尾', async t => {
  for (const mode of ['midnight', 'week', 'timeout', 'health', 'scope', 'interrupt', 'missing']) {
    const f = setup(t);
    await run(f, [0, 30, 60, 90]);
    if (mode === 'health') f.health.staleChatCount++;
    if (mode === 'scope') f.scope = 'drift';
    if (mode === 'missing') f.scope = null;
    const n = ({ midnight: 780, week: 6 * 24 * 60, timeout: 150 })[mode] ?? 100;
    const extra = mode === 'interrupt' ? { prepare: async () => { throw new Error('probe failed'); } } : {};
    await f.tick(n, extra);
    assert.deepEqual(f.timestamps().slice(4, 6), [90, 90], mode);
    assert.equal(f.state().gap.scopeHash, 'fixture-scope');
    if (n > 100) assert.equal(f.calls.at(-1), mode === 'week' ? 30 : mode === 'midnight' ? 7 : 3);
    else assert.equal(f.calls.length, 4);
    await f.tick(n + 1);
    assert.equal(f.timestamps().filter(v => v === 90).length, 2);
  }
});

test('首步或第二步发布后进程退出、归档磁盘满，从草稿恢复全部原始证据且不重做业务', async t => {
  const { spawnSync } = await import('node:child_process');
  for (const kind of ['batch', 'audit', 'disk']) {
    const f = setup(t);
    await run(f, [0, 30, 60]);
    // 子进程在目标目录已发布而决策未提交时退出，真实遗留 PID 锁。
    const code = `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const [dir, target, now, kind] = process.argv.slice(1);
      const write = fs.writeFileSync;
      fs.writeFileSync = (file, body, options) => {
        if (kind === 'disk' && file.endsWith('/event.json') &&
            JSON.parse(body).event.type === 'DataReconciliation') throw Object.assign(new Error('full'), { code: 'ENOSPC' });
        return write(file, body, options);
      };
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        rename(from, to);
        if (to === target && kind !== 'disk') process.exit(73);
      };
      syncBuiltinESMExports();
      const { runIntegrity } = await import(${JSON.stringify(new URL('./wechat-integrity.mjs', import.meta.url).href)});
      const s = JSON.parse(fs.readFileSync(dir + '/state.json'));
      const { days, ...data } = s.batch;
      const { archiveSkipped, ...coverage } = s.health;
      await runIntegrity({ dir, now: Number(now), apply: true,
        prepare: async () => ({ ...data, archiveSkipped, coverage, queueCount: 14, scopeHash: s.gap.scopeHash }),
        reconcile: async () => s.reconciliation, publish: () => process.exit(74), notify: () => process.exit(75) })
        .catch(error => { if (error.code === 'ENOSPC') process.exit(76); throw error; });
    `;
    const crash = spawnSync(process.execPath, ['--input-type=module', '-e', code,
      f.dir, join(f.path(90, kind), '..'), String(start + minutes(90)), kind], { timeout: 10_000 });
    assert.equal(crash.status, kind === 'disk' ? 76 : 73, String(crash.stderr));
    assert.ok(f.state().auditDraft);
    assert.equal(f.state().outbox.length, 0);
    const staged = f.state().auditDraft.value.events.at(-1);
    const file = f.path(90, kind === 'disk' ? 'audit' : kind);
    if (kind === 'disk') assert.equal(statSync(file, { throwIfNoEntry: false }), undefined);
    else assert.deepEqual(JSON.parse(readFileSync(file)).event, staged);
    await run(f, [91, 92]);
    assert.deepEqual(f.calls, [30, 3, 3]);
    assert.deepEqual(f.timestamps(), [0, 0, 30, 30, 60, 60, 90, ...(kind === 'batch' ? [] : [90])]);
    assert.equal(f.state().auditDraft, undefined);
    assert.equal(f.state().auditSeries, undefined);
    assert.deepEqual(JSON.parse(readFileSync(file)).event, staged);
    assert.deepEqual(f.notices, ['alert']);
  }
});

test('同 ID 不同内容不能覆盖，归档故障不触发关闭，排障后按草稿保守交付', async t => {
  const f = setup(t);
  await run(f, [0, 30, 60]);
  const file = f.path(90, 'audit');
  mkdirSync(join(file, '..'), { mode: 0o700 });
  const event = JSON.parse(readFileSync(f.path(60, 'audit'))).event;
  event.at = at(90);
  event.id = f.gap + '-audit-' + (start + minutes(90));
  event.details.failed = 1;
  const conflicting = JSON.stringify({ event, sha256: sha(event) }) + '\n';
  writeFileSync(file, conflicting, { mode: 0o600 });
  await assert.rejects(f.tick(90), /invalid_integrity_audit/);
  assert.equal(readFileSync(file, 'utf8'), conflicting);
  assert.equal(f.state().auditDraft.value.events[1].details.failed, 0);
  assert.deepEqual(f.notices, ['alert']);
  assert.deepEqual(f.timestamps(), [0, 0, 30, 30]);
  await assert.rejects(f.tick(91), /invalid_integrity_audit/);
  renameSync(join(file, '..'), join(f.dir, 'conflict'));
  await f.tick(92);
  assert.deepEqual(f.timestamps(), [0, 0, 30, 30, 60, 60, 90, 90]);
  assert.equal(JSON.parse(readFileSync(file)).event.details.failed, 0);
  assert.equal(f.state().gap.alert, true);
});

test('审计或尾部校验异常拒绝继续，不能经软链接、硬链接或宽权限文件写入', async t => {
  for (const fault of ['root', 'folder', 'file', 'hardlink', 'permission', 'truncated', 'checksum']) {
    const f = setup(t);
    await run(f, [0, 30, 60]);
    const file = f.path(60);
    const backup = join(f.dir, 'backup');
    if (fault === 'hardlink') linkSync(file, backup);
    else if (fault === 'permission') chmodSync(file, 0o644);
    else if (fault === 'truncated') writeFileSync(file, '{}');
    else if (fault === 'checksum') {
      const state = f.state();
      state.auditSeries.value.held = false;
      f.write(state);
    } else {
      const path = fault === 'root' ? f.root : fault === 'folder' ? join(file, '..') : file;
      renameSync(path, backup);
      symlinkSync(backup, path);
    }
    const prior = readFileSync(f.file);
    await assert.rejects(f.tick(90), /invalid_integrity_audit/, fault);
    assert.deepEqual(readFileSync(f.file), prior);
    assert.deepEqual(f.timestamps(), [0, 0, 30, 30]);
  }
});

test('真实补录关闭前先送出待定末次，健康事件与恢复通知只发送一次', async t => {
  const f = setup(t);
  await run(f, [0, 30, 60, 90]);
  f.health = { gap: false, staleChatCount: 0, unknownShardCount: 0 };
  f.batch = { status: 'staged', completeCoverage: true, sourceCount: 1, candidates: 14, staged: 14 };
  f.audit = { total: 14, verified: 14, created: 14, expired: 0, company: 14 };
  const report = await f.tick(100, { publish: async () => ({ verified: false }) });
  assert.equal(report.status, 'healthy');
  assert.deepEqual(f.notices, ['alert']);
  assert.deepEqual(f.state().outbox.map(e => e.type),
    ['BackfillRun', 'DataReconciliation', 'DataSourceHealth', 'BackfillRun', 'DataReconciliation', 'DataGap']);
  await run(f, [110, 120]);
  assert.deepEqual(f.timestamps(), [0, 0, 30, 30, 90, 90, 100, 100]);
  assert.deepEqual(f.notices, ['alert', 'recovery']);
  assert.deepEqual(f.events.filter(e => e.type === 'DataGap').map(e => e.details.status), ['open', 'closed']);
  assert.equal(f.state().auditSeries, undefined);
});

test('重复失败时钟不重发，时钟回退不得替换已归档结果', async t => {
  const f = setup(t);
  f.rejectBatch = true;
  await run(f, [0, 0]);
  assert.deepEqual(f.timestamps(), [0]);
  f.rejectBatch = false;
  await run(f, [10, 40, 70, 100]);
  const prior = readFileSync(f.file);
  await assert.rejects(f.tick(40), /integrity_clock/);
  assert.deepEqual(readFileSync(f.file), prior);
  assert.deepEqual(f.timestamps(), [0, 10, 10, 40, 40]);
});

test('真实生产者在当前观测范围内归并，保留历史缺口范围、过期队列及实际健康变化', async t => {
  const { prepareBackfill } = await import('./wechat-archive.mjs');
  const { reconcileMessages } = await import('./wechat-reconcile.mjs');
  const f = setup(t);
  await f.tick(0);
  const snapshotPath = join(f.dir, 'snap');
  const queuePath = join(f.dir, f.gap + '-candidates.json');
  const messages = Array.from({ length: 14 }, (_, i) =>
    ({ id: 'old-' + i, text: 'private-body-' + i, direction: 'inbound', occurredAt: at(-6_000 - i) }));
  const queue = JSON.stringify({ format: 'wechat-backfill-v1', channels: { wechat: [
    { channel: 'wechat', rawKey: 'wx:fixture-0', messages },
  ] } });
  writeFileSync(queuePath, queue, { mode: 0o600 });
  let gateway = 0;
  const client = new Proxy({}, { get() { gateway++; throw new Error('unexpected_gateway'); } });
  const batches = [];
  for (const n of [30, 60, 90, 100, 120, 150, 180]) {
    // 覆盖计数可能包含未读到的会话。原作用域不再匹配时仍不能凭空关闭。
    const chats = Array.from({ length: 32 }, (_, i) =>
      ({ rawKey: 'wx:fixture-' + (n >= 100 && i === 31 ? 32 : i), messages: [] }));
    writeFileSync(snapshotPath, JSON.stringify({ generatedAtMs: start + minutes(n), channelStatus: { wechat: 'ok' },
      channelMeta: { wechat: { stale: true, checkedChatCount: 35, staleChatCount: 12,
        unknownShards: ['missing'], ftsFailureCount: 0 } }, channels: { wechat: chats } }), { mode: 0o600 });
    const report = await f.tick(n, {
      prepare: async opts => {
        const result = await prepareBackfill(opts);
        if (opts.run) batches.push(result);
        return result;
      },
      reconcile: opts => reconcileMessages({ ...opts, overridesPath: null, client }),
    });
    assert.equal(report.status, 'open');
    assert.equal(report.error, null);
    assert.equal(report.reconciliation.expired, 14);
    assert.equal(report.reconciliation.total, 0);
    assert.equal(report.batch.status, 'waiting_source');
    assert.equal(report.coverage.staleChatCount, 12);
    assert.equal(report.coverage.checkedChatCount, 35);
    assert.equal(report.coverage.unknownShardCount, 1);
    assert.equal(f.state().gap.scopeHash, 'fixture-scope');
  }
  assert.equal(gateway, 0);
  assert.equal(batches.length, 6);
  assert.equal(new Set(batches.map(b => b.scopeHash)).size, 2);
  assert.ok(batches.every(b => b.queueCount === 14 && b.queuePath === queuePath && !b.archiveSkipped));
  assert.equal(readFileSync(queuePath, 'utf8'), queue);
  assert.deepEqual(f.timestamps(), [0, 0, 30, 30, 90, 90, 120, 120]);
  assert.deepEqual(f.notices, ['alert']);
  assert.equal(f.state().gap.alert, true);
});

test('相邻 59 分钟仍同段，满一小时新开段，上海日界前后仅一分钟也必须分段', async t => {
  const f = setup(t);
  await run(f, [0, 30, 89, 148, 208]);
  assert.deepEqual(f.timestamps(), [0, 0, 30, 30, 148, 148, 208, 208]);
  for (const [boundary, days] of [[780, 7], [780 + 5 * 1440, 30]]) {
    const g = setup(t);
    await run(g, [0, boundary - 61, boundary - 31, boundary - 1, boundary]);
    assert.deepEqual(g.timestamps().slice(-4), [boundary - 1, boundary - 1, boundary, boundary]);
    assert.equal(g.calls.at(-1), days);
    assert.equal(g.state().gap.alert, true);
  }
});
