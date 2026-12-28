import assert from 'node:assert/strict';
import fs, { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { withChannelBusLock } from './unified-channel-bus.mjs';

const company = 'mdn-company-comm-intake';
const personal = 'personal-life-wechat-window';

function fixture(t, owner = company) {
  const dir = mkdtempSync(join(tmpdir(), 'channel-bus-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lockPath = join(dir, 'bus.lock');
  const holder = JSON.stringify({ owner, pid: process.pid, acquiredAtMs: Date.now() - 700_000 });
  writeFileSync(lockPath, holder);
  let elapsed = 0;
  const delays = [];
  const clock = { get elapsed() { return elapsed; }, delays };
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.method(globalThis, 'setTimeout', (resolve, ms) => {
    assert.ok(ms > 0 && ms <= 5000);
    delays.push(ms);
    elapsed += ms;
    assert.ok(elapsed <= 300_000);
    clock.onTick?.(elapsed);
    resolve();
  });
  return { lockPath, holder, clock };
}

test('公司采集占用超过两分钟后，个人定时窗口退避并只在释放后执行一次', async t => {
  const { lockPath, holder, clock } = fixture(t);
  clock.onTick = elapsed => {
    assert.equal(readFileSync(lockPath, 'utf8'), holder);
    if (elapsed >= 170_000) unlinkSync(lockPath);
  };
  let runs = 0;
  assert.equal(await withChannelBusLock(personal, () => {
    runs++;
    assert.equal(JSON.parse(readFileSync(lockPath)).owner, personal);
    assert.equal(statSync(lockPath).mode & 0o777, 0o600);
    return 'ok';
  }, { lockPath }), 'ok');
  assert.equal(runs, 1);
  assert.ok(clock.elapsed >= 170_000 && clock.elapsed < 175_000);
  assert.ok(clock.delays.length < 50);
  assert.equal(existsSync(lockPath), false);
});

for (const [reader, owner, timeoutMs, expected] of [
  [personal, company, undefined, 300_000],
  [personal, 'other', undefined, 120_000],
  ['personal-life-gmail', company, undefined, 120_000],
  [personal, company, 455, 455],
]) {
  test(`${reader} 等待 ${owner} 到 ${expected}ms 截止，不能抢占超龄活锁`, async t => {
    const { lockPath, holder, clock } = fixture(t, owner);
    await assert.rejects(withChannelBusLock(reader, assert.fail, { lockPath, timeoutMs }),
      new RegExp(`timed out after ${expected}ms`));
    assert.equal(clock.elapsed, expected);
    assert.equal(readFileSync(lockPath, 'utf8'), holder);
  });
}

test('已退出进程和陈旧空锁可回收，回调抛错也释放锁', async t => {
  const { lockPath } = fixture(t);
  t.mock.method(process, 'kill', () => { throw Object.assign(new Error(), { code: 'ESRCH' }); });
  writeFileSync(lockPath, JSON.stringify({ pid: 12345, owner: company, acquiredAtMs: Date.now() }));
  await assert.rejects(withChannelBusLock(personal, () => { throw new Error('failed'); }, { lockPath }), /failed/);
  assert.equal(existsSync(lockPath), false);
  writeFileSync(lockPath, '');
  utimesSync(lockPath, 1, 1);
  await withChannelBusLock(personal, () => assert.equal(JSON.parse(readFileSync(lockPath)).owner, personal), { lockPath });
  assert.equal(existsSync(lockPath), false);
});

test('刚创建的空文件可能仍在写入，不能清除', async t => {
  const { lockPath } = fixture(t);
  writeFileSync(lockPath, '');
  await assert.rejects(withChannelBusLock(personal, assert.fail, { lockPath, timeoutMs: 500 }), /timed out/);
  assert.equal(readFileSync(lockPath, 'utf8'), '');
});

test('完成时保留已替换锁，包括原地更新所有者和同内容的新文件', async t => {
  const { lockPath, holder } = fixture(t);
  unlinkSync(lockPath);
  await withChannelBusLock(personal, () => writeFileSync(lockPath, holder), { lockPath });
  assert.equal(readFileSync(lockPath, 'utf8'), holder);
  unlinkSync(lockPath);
  await withChannelBusLock(personal, () => {
    writeFileSync(lockPath + '.new', readFileSync(lockPath));
    renameSync(lockPath + '.new', lockPath);
  }, { lockPath });
  assert.equal(existsSync(lockPath), true);
});

test('公司进程在延长等待期间退出，回收后可立即取得锁', async t => {
  const { lockPath, clock } = fixture(t);
  t.mock.method(process, 'kill', () => {
    if (clock.elapsed >= 170_000) throw Object.assign(new Error(), { code: 'ESRCH' });
    return true;
  });
  await withChannelBusLock(personal, () => assert.ok(clock.elapsed >= 170_000), { lockPath });
  assert.equal(existsSync(lockPath), false);
});

test('换成其他持有者后不再延长等待，不重置起始时间', async t => {
  const { lockPath, clock } = fixture(t);
  const replacement = JSON.stringify({ owner: 'other', pid: process.pid });
  clock.onTick = elapsed => {
    if (elapsed >= 100_000) writeFileSync(lockPath, replacement);
  };
  await assert.rejects(withChannelBusLock(personal, assert.fail, { lockPath }), /timed out after 120000ms/);
  assert.equal(clock.elapsed, 120_000);
  assert.equal(readFileSync(lockPath, 'utf8'), replacement);
});

// 在真实文件操作的边界插入另一个等待者，确定性复现原来的时序窗口。
function intercept(t, method, hook) {
  const original = fs[method];
  const mocked = t.mock.method(fs, method, (...args) => hook(original, ...args));
  syncBuiltinESMExports();
  t.after(() => {
    mocked.mock.restore();
    syncBuiltinESMExports();
  });
}

test('回收者在最后一次核对和删除之间暂停，另一等待者不能抢先回收并重入', async t => {
  const { lockPath } = fixture(t);
  writeFileSync(lockPath, JSON.stringify({ pid: 12345, owner: company }));
  t.mock.method(process, 'kill', pid => {
    if (pid === 12345) throw Object.assign(new Error(), { code: 'ESRCH' });
    return true;
  });
  let active = 0, peak = 0, calls = 0;
  const collect = async () => {
    calls++;
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
  };
  let injected = false, second;
  intercept(t, 'unlinkSync', (remove, path) => {
    if (path === lockPath && !injected) {
      injected = true;
      second = withChannelBusLock('second', collect, { lockPath });
    }
    return remove(path);
  });
  await withChannelBusLock('first', collect, { lockPath });
  await second;
  assert.equal(calls, 2);
  assert.equal(peak, 1);
  assert.deepEqual(fs.readdirSync(join(lockPath, '..')), []);
});

test('已等 170 秒后在创建失败和查看锁之间释放，按原预算立即重试', async t => {
  const { lockPath, clock } = fixture(t);
  let releasedAt;
  intercept(t, 'openSync', (open, path, flags, mode) => {
    if (path === lockPath && flags === 'r' && clock.elapsed >= 170_000 && !releasedAt) {
      releasedAt = clock.elapsed;
      unlinkSync(lockPath);
    }
    return open(path, flags, mode);
  });
  await withChannelBusLock(personal, () => assert.equal(clock.elapsed, releasedAt), { lockPath });
  assert.ok(releasedAt >= 170_000);
  assert.equal(existsSync(lockPath), false);
});

test('前一回收进程中断，确认退出后接管并清理旧标记', async t => {
  const { lockPath } = fixture(t);
  const { dev, ino } = statSync(lockPath);
  fs.symlinkSync('54321', `${lockPath}.reap-${dev}-${ino}-0`);
  writeFileSync(lockPath, JSON.stringify({ pid: 12345, owner: company }));
  t.mock.method(process, 'kill', pid => {
    if (pid === 54321 || pid === 12345) throw Object.assign(new Error(), { code: 'ESRCH' });
    return true;
  });
  await withChannelBusLock(personal, () => assert.equal(JSON.parse(readFileSync(lockPath)).owner, personal), { lockPath });
  assert.deepEqual(fs.readdirSync(join(lockPath, '..')), []);
});
