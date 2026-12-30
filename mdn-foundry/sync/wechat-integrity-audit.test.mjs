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
          queueCount: 0, historySourceCount: 0, inboxSourceCount: 0, sourceCount: 0, candidates: 0,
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
    if (key === 'staged' && value === 1) {
      writeQueue(f, 1);
      f.batch.queueCount = 1;
    }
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

// 只读原状态和 CLI 隔离副本。两者均不得推进草稿或改变待投递数量。
async function assertReadOnlyError(f, expected) {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const original = readFileSync(f.file);
  const report = await f.tick(101, { apply: false });
  assert.equal(report.error, expected);
  assert.equal(report.evidencePending, JSON.parse(original).outbox.length);
  assert.deepEqual(readFileSync(f.file), original);
  const dir = join(f.dir, 'state', 'wechat-integrity');
  const file = join(dir, 'state.json');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file, original, { flag: 'wx', mode: 0o600 });
  const cli = spawnSync(process.execPath, [fileURLToPath(new URL('./wechat-integrity.mjs', import.meta.url))],
    { env: { HOME: f.dir, TMPDIR: f.dir, MDN_COMPANY_HOME: f.dir }, timeout: 10_000 });
  assert.equal(cli.status, 1, String(cli.stderr));
  assert.equal(JSON.parse(cli.stdout).error, expected);
  assert.deepEqual(readFileSync(file), original);
}

test('首步或第二步发布后进程退出、归档磁盘满，从草稿恢复全部原始证据且不重做业务', async t => {
  const { spawnSync } = await import('node:child_process');
  for (const kind of ['batch', 'audit', 'disk', 'unresolved', 'preparing']) {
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
        prepare: async ({ run, queuePath }) => {
          if (run && kind === 'preparing') {
            fs.writeFileSync(queuePath, 'changed', { flag: 'wx', mode: 0o600, flush: true });
            process.exit(78);
          }
          return { ...data, archiveSkipped, coverage, queueCount: 0, scopeHash: s.gap.scopeHash };
        },
        reconcile: async () => {
          if (kind === 'unresolved') {
            fs.writeFileSync(dir + '/provider-write', 'created', { flag: 'wx', flush: true });
            process.exit(77);
          }
          return s.reconciliation;
        }, publish: () => process.exit(74), notify: () => process.exit(75) })
        .catch(error => { if (error.code === 'ENOSPC') process.exit(76); throw error; });
    `;
    const crash = spawnSync(process.execPath, ['--input-type=module', '-e', code,
      f.dir, join(f.path(90, kind), '..'), String(start + minutes(90)), kind], { timeout: 10_000 });
    assert.equal(crash.status, ({ disk: 76, unresolved: 77, preparing: 78 })[kind] ?? 73, String(crash.stderr));
    assert.ok(f.state().auditDraft);
    assert.equal(f.state().outbox.length, 0);
    const draft = f.state().auditDraft.value;
    assert.equal(draft.phase, ({ batch: 'preparing', preparing: 'preparing', disk: 'recorded' })[kind] ?? 'running');
    let retries = 0;
    const reconcile = async () => { retries++; return f.state().reconciliation; };
    if (kind === 'preparing') {
      assert.equal(draft.at, at(90));
      assert.equal(draft.days, 3);
      assert.equal(draft.gapId, f.gap);
      for (const n of [91, 120, 780]) await assert.rejects(f.tick(n, { reconcile }), /integrity_backfill_unresolved/);
      assert.equal((await f.tick(780, { apply: false })).error, 'integrity_backfill_pending');
      assert.equal(retries, 0);
      assert.deepEqual(f.calls, [30, 3, 3]);
      assert.deepEqual(f.state().auditDraft.value, draft);
      continue;
    }
    if (kind === 'unresolved') {
      assert.equal(readFileSync(join(f.dir, 'provider-write'), 'utf8'), 'created');
      for (const n of [91, 120, 780]) {
        await assert.rejects(f.tick(n, { reconcile }), /integrity_reconciliation_unresolved/);
      }
      assert.equal((await f.tick(780, { apply: false })).error, 'integrity_reconciliation_pending');
      assert.equal(retries, 0);
      assert.equal(f.state().gap.alert, true);
      assert.deepEqual(f.state().auditDraft.value, draft);
      assert.deepEqual(f.notices, ['alert']);
      assert.deepEqual(f.calls, [30, 3, 3]);
      continue;
    }
    if (kind === 'disk') {
      assert.equal(statSync(f.path(90, 'audit'), { throwIfNoEntry: false }), undefined);
      await assertReadOnlyError(f, 'integrity_evidence_pending');
    }
    const batch = JSON.parse(readFileSync(f.path(90))).event;
    if (kind === 'batch') assert.equal(batch.at, draft.at);
    else assert.deepEqual(batch, draft.events[0]);
    await f.tick(91, { reconcile });
    await f.tick(92, { reconcile });
    assert.equal(retries, kind === 'batch' ? 1 : 0);
    assert.deepEqual(f.calls, [30, 3, 3]);
    assert.deepEqual(f.timestamps(), [0, 0, 30, 30, 60, 60, 90, 90]);
    assert.equal(f.state().auditDraft, undefined);
    assert.equal(f.state().auditSeries, undefined);
    assert.deepEqual(f.series().slice(-2), [batch, JSON.parse(readFileSync(f.path(90, 'audit'))).event]);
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
  let runs = 0;
  const reconcile = async () => { runs++; return f.state().reconciliation; };
  await assert.rejects(f.tick(90, { reconcile }), /invalid_integrity_audit/);
  assert.equal(readFileSync(file, 'utf8'), conflicting);
  assert.equal(f.state().auditDraft.value.phase, 'prepared');
  assert.equal(runs, 0);
  assert.deepEqual(f.notices, ['alert']);
  assert.deepEqual(f.timestamps(), [0, 0, 30, 30]);
  await assert.rejects(f.tick(91, { reconcile }), /invalid_integrity_audit/);
  renameSync(join(file, '..'), join(f.dir, 'conflict'));
  await f.tick(92, { reconcile });
  assert.equal(runs, 1);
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
  writeQueue(f, 14);
  f.batch = { status: 'staged', completeCoverage: true, sourceCount: 1, candidates: 14, staged: 14, queueCount: 14 };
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
  assert.deepEqual(f.timestamps(), [0, 70, 70, 100, 100]);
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

// 每次仅阻断一个指定的落盘操作，进程内恢复原 fs 后再按正常路径重启。
async function interruptWrite(method, matches, tick) {
  const fs = (await import('node:fs')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const original = fs[method];
  let interrupted = false;
  fs[method] = (...args) => {
    if (!interrupted && matches(...args)) {
      interrupted = true;
      throw Object.assign(new Error('full'), { code: 'ENOSPC' });
    }
    return original(...args);
  };
  syncBuiltinESMExports();
  try { await assert.rejects(tick(), { code: 'ENOSPC' }); }
  finally { fs[method] = original; syncBuiltinESMExports(); }
  assert.equal(interrupted, true);
}

test('首步归档失败续办原七天或三十天窗口，未过期的真实候选只落账一次，随后仍有新日历窗口', async t => {
  const { reconcileMessages } = await import('./wechat-reconcile.mjs');
  for (const [days, n, next, nextDays] of [[30, 0, 780, 7], [7, 780, 780 + 5 * 1440, 30]]) {
    const f = setup(t);
    if (n) await f.tick(0);
    const queue = { format: 'wechat-backfill-v1', channels: { wechat: [
      { channel: 'wechat', rawKey: 'wx:fixture', messages: [{ id: 'prior', text: '合成回执', direction: 'inbound',
        occurredAt: at(n - (days - 1) * 1440) }] },
    ] } };
    writeFileSync(join(f.dir, f.gap + '-candidates.json'), JSON.stringify(queue), { mode: 0o600 });
    writeFileSync(join(f.dir, 'snap'), JSON.stringify({ channels: { wechat: [] },
      companyRoutedRawKeys: { 'wx:fixture': { channel: 'wechat', relationshipClass: 'internal' } } }));
    const published = [], windows = [];
    const company = {
      queryAll: async (type, where) => type === 'Evidence'
        ? published.filter(row => Object.keys(where).every(k => row[k] === where[k])).map(properties => ({ properties })) : [],
      applyAction: async (_, __, props) => published.push(props),
    };
    const reconcile = args => {
      windows.push([args.days, args.now]);
      return reconcileMessages({ ...args, overridesPath: null, client: { company, personal: { queryAll: async () => [] } } });
    };
    f.batch = { status: 'staged', sourceCount: 1, candidates: 1, queueCount: 1, staged: 1 };
    await interruptWrite('writeFileSync', path => path.endsWith('/event.json'), () => f.tick(n, { reconcile }));
    assert.equal(windows.length, 0);
    f.batch = { queueCount: 1 };
    await f.tick(next, { reconcile });
    assert.deepEqual(windows, [[days, start + minutes(n)], [nextDays, start + minutes(next)]]);
    assert.equal(published.length, 1);
    const recovered = JSON.parse(readFileSync(f.path(n, 'audit'))).event;
    assert.equal(recovered.at, at(n));
    assert.equal(recovered.details.days, days);
    assert.equal(recovered.details.created, 1);
    assert.equal(recovered.details.expired, 0);
    assert.equal(f.series().filter(e => e.id === recovered.id).length, 1);
    assert.equal(f.state().gap.lastRun, start + minutes(next));
  }
});

test('对账真实写入后状态临时写、状态重命名或独立归档任一路失败，都保留原 created 且不再次写入', async t => {
  for (const fault of ['write', 'rename', 'archive']) {
    const f = setup(t);
    let writes = 0;
    const reconcile = async () => {
      writes++;
      return { total: 1, verified: 1, created: 1, pending: 0, conflicts: 0, company: 1,
        personal: 0, invalid: 0, unknown: 0, failed: 0, expired: 0 };
    };
    await interruptWrite(fault === 'rename' ? 'renameSync' : 'writeFileSync', (path, destination) =>
      writes === 1 && (fault === 'rename' ? destination === f.file :
        fault === 'write' ? path.startsWith(f.file + '.') : path.endsWith('/event.json')), () => f.tick(0, { reconcile }));
    assert.equal(writes, 1);
    await f.tick(1, { reconcile });
    assert.equal(writes, 1);
    assert.deepEqual(f.timestamps(), [0, 0]);
    assert.equal(f.state().reconciliation.created, 1);
    assert.equal(f.series().at(-1).details.created, 1);
    assert.deepEqual(JSON.parse(readFileSync(f.path(0, 'audit'))).event, f.series().at(-1));
    assert.deepEqual(f.notices, []);
  }
});

test('归档损坏期间按时发送已持久化缺口告警，只重试告警的核验，不发送恢复或执行新业务', async t => {
  const f = setup(t);
  await run(f, [0, 30]);
  const state = f.state();
  state.receipts.push({ gapId: 'wx-gap-1234', kind: 'recovery', openedAt: at(-100) });
  f.write(state);
  writeFileSync(f.path(30), '{}');
  const calls = [];
  const previous = { messageId: 'om_fixture', chatId: 'oc_fixture', receiptText: 'test' };
  const notify = async receipt => {
    calls.push(receipt);
    if (!receipt.previous) throw Object.assign(new Error('readback'), previous);
    return { verified: true, messageId: previous.messageId };
  };
  for (const n of [59, 60, 61, 90]) await assert.rejects(f.tick(n, { notify }), /invalid_integrity_audit/);
  assert.deepEqual(calls.map(r => [r.kind, r.now]), [['alert', start + minutes(60)], ['alert', start + minutes(61)]]);
  assert.deepEqual(calls[1].previous, previous);
  assert.equal(f.state().gap.alert, true);
  assert.deepEqual(f.state().receipts, state.receipts);
  assert.deepEqual(f.calls, [30, 3]);
  assert.deepEqual(f.timestamps(), [0, 0, 30, 30]);
});

test('缺口自身损坏不得触发告警，独立审计损坏也不得重发不确定回执', async t => {
  for (const damagedGap of [true, false]) {
    const f = setup(t);
    await run(f, [0, 30]);
    writeFileSync(f.path(30), '{}');
    const state = f.state();
    if (damagedGap) {
      state.gap.openedAt = 'bad';
      f.write(state);
    }
    const sent = [];
    const notify = async input => { sent.push(input.kind); throw new Error('wechat_receipt_send_uncertain'); };
    for (const n of [60, 90]) {
      await assert.rejects(f.tick(n, { notify }), damagedGap ? /invalid_state/ : /invalid_integrity_audit/);
    }
    assert.deepEqual(sent, damagedGap ? [] : ['alert']);
    if (damagedGap) assert.deepEqual(f.state(), state);
    else assert.equal(f.state().receipts[0].uncertain, true);
  }
});

test('未决意图不采信被替换的独立回执，恢复真实原件后仅回读，不重放', async t => {
  const f = setup(t);
  let writes = 0;
  const reconcile = async () => {
    writes++;
    return { total: 1, verified: 1, created: 1, pending: 0, conflicts: 0, company: 1,
      personal: 0, invalid: 0, unknown: 0, failed: 0, expired: 0 };
  };
  await interruptWrite('renameSync', (_, to) => writes === 1 && to === f.file, () => f.tick(0, { reconcile }));
  const file = f.path(0, 'audit');
  const original = readFileSync(file);
  const { event } = JSON.parse(original);
  event.details.days = 7;
  writeFileSync(file, JSON.stringify({ sha256: sha(event), event }) + '\n');
  await assert.rejects(f.tick(1, { reconcile }), /integrity_reconciliation_unresolved/);
  assert.deepEqual(f.timestamps(), []);
  assert.equal(f.state().auditDraft.value.phase, 'running');
  writeFileSync(file, original);
  await f.tick(2, { reconcile });
  assert.equal(writes, 1);
  assert.deepEqual(f.timestamps(), [0, 0]);
  assert.equal(f.state().reconciliation.created, 1);
  assert.deepEqual(f.notices, []);
});

function writeQueue(f, length) {
  const path = join(f.dir, f.gap + '-candidates.json');
  const messages = Array.from({ length }, (_, i) =>
    ({ id: 'item-' + i, direction: 'inbound', text: 'private-body', occurredAt: at(-10) }));
  writeFileSync(path, JSON.stringify({ format: 'wechat-backfill-v1', channels: { wechat: [
    { channel: 'wechat', rawKey: 'wx:fixture', messages },
  ] } }), { mode: 0o600, flag: 'wx' });
  return path;
}

test('真实补录队列已替换或补录报错后，首份状态写、重命名、独立归档单点故障不丢原始结果', async t => {
  const { prepareBackfill } = await import('./wechat-archive.mjs');
  for (const failed of [false, true]) for (const fault of ['write', 'rename', 'archive']) {
    const f = setup(t);
    const inbox = join(f.dir, 'in');
    mkdirSync(inbox, { mode: 0o700 });
    writeFileSync(join(f.dir, 'snap'), JSON.stringify({ generatedAtMs: start, channelStatus: { wechat: 'ok' },
      channelMeta: { wechat: { stale: true, checkedChatCount: 1, staleChatCount: 1, unknownShards: [], ftsFailureCount: 0 } },
      channels: { wechat: [{ rawKey: 'wx:fixture', messages: [] }] } }), { mode: 0o600 });
    writeFileSync(join(inbox, 'input.json'), JSON.stringify({ rawKey: 'wx:fixture', id: 'one',
      text: 'private-body', direction: 'inbound', occurredAt: at(-10) }), { mode: 0o600 });
    let batch;
    const prepare = async opts => {
      const result = await prepareBackfill(opts);
      if (opts.run) {
        batch = result;
        if (failed) throw new Error('private-body');
      }
      return result;
    };
    await interruptWrite(fault === 'rename' ? 'renameSync' : 'writeFileSync', (path, to) =>
      batch && (fault === 'rename' ? to === f.file : fault === 'write' ? path.startsWith(f.file + '.')
        : path.endsWith('/event.json')), () => f.tick(0, { prepare }));
    assert.equal(batch.status, 'staged');
    assert.equal(batch.queueCount, 1);
    assert.equal(f.state().auditDraft.value.phase, fault === 'archive' ? (failed ? 'recorded' : 'prepared') : 'preparing');
    if (failed && fault === 'archive') await assertReadOnlyError(f, 'backfill_failed');
    const report = await f.tick(0);
    assert.deepEqual(f.calls, []);
    assert.equal(report.error, failed ? 'backfill_failed' : null);
    assert.deepEqual(f.timestamps(), failed ? [0] : [0, 0]);
    assert.equal(f.series()[0].details.status, failed ? 'backfill_failed' : 'staged');
    assert.equal(f.series()[0].details.days, 30);
    if (!failed) {
      assert.equal(f.state().gap.candidates, 1);
      assert.equal(f.state().gap.lastRun, start);
      const binding = readFileSync(join(f.path(0), '..', 'binding.json'), 'utf8');
      assert.doesNotMatch(binding + JSON.stringify(f.state()), /private-body|wx:fixture|candidates.json|wx-audit-/);
    }
  }
});

test('续办只允许原候选文件，缺失、新增、换文件、改内容、链接和宽权限都禁止对账', async t => {
  for (const fault of ['lost', 'new', 'replace', 'edit', 'symlink', 'hardlink', 'permission', 'missing-staged', 'invalid-staged', 'absent']) {
    const f = setup(t);
    const path = join(f.dir, f.gap + '-candidates.json');
    const backup = join(f.dir, 'backup');
    let applied = 0;
    const reconcile = async () => { applied++; return { total: 0 }; };
    if (!['new', 'absent'].includes(fault)) {
      f.batch = { status: 'staged', staged: 1, queueCount: 1, candidates: 1, sourceCount: 1 };
      if (fault !== 'missing-staged') writeQueue(f, 1);
    }
    if (fault === 'invalid-staged') {
      const queue = JSON.parse(readFileSync(path));
      queue.channels.wechat[0].messages = [{}];
      writeFileSync(path, JSON.stringify(queue));
    }
    if (fault.endsWith('-staged')) await assert.rejects(f.tick(0, { reconcile }), /integrity_queue_unresolved/);
    else await interruptWrite('writeFileSync', file => file.endsWith('/event.json'), () => f.tick(0, { reconcile }));
    assert.equal(applied, 0);
    if (fault === 'absent') {
      await f.tick(1, { reconcile });
      assert.equal(applied, 1);
      continue;
    }
    if (['lost', 'replace', 'symlink'].includes(fault)) renameSync(path, backup);
    if (['new', 'replace'].includes(fault)) writeQueue(f, 1);
    if (fault === 'edit') writeFileSync(path, readFileSync(path, 'utf8') + '\n');
    if (fault === 'symlink') symlinkSync(backup, path);
    if (fault === 'hardlink') linkSync(path, backup);
    if (fault === 'permission') chmodSync(path, 0o644);
    for (const n of [1, 780]) await assert.rejects(f.tick(n, { reconcile }), /integrity_queue_unresolved/, fault);
    assert.equal(applied, 0);
    assert.deepEqual(f.calls, [30]);
    assert.equal((await f.tick(780, { apply: false })).error, 'integrity_reconciliation_pending');
    assert.equal(f.state().auditDraft.value.phase, 'prepared');
    assert.deepEqual(f.notices, ['alert']);
  }
});

test('续办对账失败即使发布成功仍明确报错，清掉过期计数，跨日新窗口继续处理', async t => {
  for (const n of [31, 780]) {
    const f = setup(t);
    await f.tick(0);
    await interruptWrite('writeFileSync', file => file.endsWith('/event.json'), () => f.tick(30));
    const windows = [];
    const report = await f.tick(n, { reconcile: async ({ days }) => {
      windows.push(days);
      if (days === 3) throw new Error('private-body');
      return { total: 2, verified: 2, created: 1 };
    } });
    assert.deepEqual(windows, n === 31 ? [3] : [3, 7]);
    assert.equal(report.evidencePending, 0);
    assert.equal(report.error, 'reconcile_failed');
    if (n === 31) {
      assert.equal(report.reconciliation, null);
      await assertReadOnlyError(f, 'reconcile_failed');
    } else assert.equal(report.reconciliation.created, 1);
    assert.equal(f.series().filter(e => e.details.status === 'reconcile_failed').length, 1);
    assert.equal((await f.tick(n + 1)).error, null);
  }
});

test('独立首步凭据损坏或与准备意图不符时保持未决，归还原件后续办且不重做首步', async t => {
  const f = setup(t);
  let calls = 0;
  const reconcile = async () => { calls++; return { total: 0 }; };
  await interruptWrite('renameSync', (from, to) => to === f.file &&
    JSON.parse(readFileSync(from)).auditDraft?.value.phase === 'prepared', () => f.tick(0, { reconcile }));
  const binding = join(f.path(0), '..', 'binding.json');
  const raw = readFileSync(binding);
  const doc = JSON.parse(raw);
  doc.value.binding.token = 'other-attempt';
  doc.sha256 = sha(doc.value);
  for (const wrong of ['{}', JSON.stringify(doc) + '\n']) {
    writeFileSync(binding, wrong);
    await assert.rejects(f.tick(1, { reconcile }), /integrity_backfill_unresolved/);
    assert.equal(f.state().auditDraft.value.phase, 'preparing');
    assert.equal(calls, 0);
    assert.deepEqual(f.calls, [30]);
  }
  writeFileSync(binding, raw);
  await f.tick(2, { reconcile });
  assert.equal(calls, 1);
  assert.deepEqual(f.calls, [30]);
  assert.deepEqual(f.timestamps(), [0, 0]);
});
