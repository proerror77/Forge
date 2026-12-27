import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { installIntegrity } from './install-wechat-integrity.mjs';

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'wx-&-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const calls = [];
  const source = join(home, 'source');
  const execute = (file, args, options) => {
    if (file === '/usr/bin/plutil') {
      if (process.platform === 'darwin') return execFileSync(file, args, options);
      return;
    }
    assert.equal(file, '/bin/launchctl');
    calls.push(args);
    return 'state = waiting';
  };
  const install = (...args) => installIntegrity({ home, args, source, execute, owner: 'ou_self' });
  const plan = install();
  assert.deepEqual(readdirSync(home), []);
  mkdirSync(source);
  mkdirSync(plan.runtime, { recursive: true });
  for (const file of plan.modules) writeFileSync(join(source, file), file);
  for (const dep of ['wechat-backfill', 'foundry-pipeline-trigger', 'sync-crm-state', 'collect-comm-intake'])
    writeFileSync(join(plan.runtime, dep + '.mjs'), 'existing');
  return { ...plan, install, home, source, calls };
}

test('预演不写入，分阶段安装仅复制指定文件和有效的私有 plist', t => {
  const { home, runtime, modules, plist, calls, install } = fixture(t);
  assert.equal(install('--stage-only').mode, 'preview');
  assert.equal(existsSync(plist), false);
  assert.equal(install('--apply', '--stage-only').mode, 'stage');
  assert.deepEqual(calls, []);
  const config = readFileSync(plist, 'utf8');
  for (const value of ['&amp;', '.local/bin', '.hermes/node/bin', 'ou_self', 'Background',
    '<integer>600</integer>', 'wechat-integrity.mjs', '--apply', '<key>RunAtLoad</key><true/>'])
    assert.ok(config.includes(value), value);
  assert.equal(statSync(plist).mode & 0o777, 0o600);
  for (const sub of ['logs', 'state/wechat-integrity', 'backfill-input'])
    assert.equal(statSync(join(home, '.mdn-company', sub)).mode & 0o777, 0o700);
  assert.deepEqual(modules, [
    'wechat-backfill.mjs', 'wechat-archive.mjs', 'wechat-health-receipt.mjs',
    'wechat-integrity-evidence.mjs', 'wechat-integrity-audit.mjs', 'wechat-reconcile.mjs', 'wechat-integrity.mjs',
  ]);
  for (const file of modules) {
    assert.equal(readFileSync(join(runtime, file), 'utf8'), file);
    assert.equal(statSync(join(runtime, file)).mode & 0o777, 0o700);
  }
  assert.equal(readFileSync(join(runtime, 'wechat-backfill.mjs'), 'utf8'), 'wechat-backfill.mjs');
});

test('缺件或冲突参数不改运行文件', t => {
  const { install, source, runtime, plist, calls } = fixture(t);
  assert.throws(() => install('--apply', '--dry-run'));
  rmSync(join(source, 'wechat-integrity.mjs'));
  assert.throws(() => install('--apply'), { code: 'ENOENT' });
  assert.equal(existsSync(join(runtime, 'wechat-archive.mjs')), false);
  assert.equal(existsSync(plist), false);
  assert.deepEqual(calls, []);
});

test('缺少审计模块时保留原入口，拒绝部分安装', t => {
  const { install, source, runtime, plist, calls } = fixture(t);
  const entry = join(runtime, 'wechat-integrity.mjs');
  writeFileSync(entry, '原入口');
  rmSync(join(source, 'wechat-integrity-audit.mjs'), { force: true });
  assert.throws(() => install('--apply', '--stage-only'), { code: 'ENOENT' });
  assert.equal(readFileSync(entry, 'utf8'), '原入口');
  assert.equal(readFileSync(join(runtime, 'wechat-backfill.mjs'), 'utf8'), 'existing');
  assert.equal(existsSync(plist), false);
  assert.deepEqual(calls, []);
});

test('只重新加载本次独立服务，并验证注册状态', t => {
  const { install, label, calls, plist } = fixture(t);
  const domain = 'gui/' + process.getuid();
  const target = domain + '/' + label;
  assert.equal(install('--apply').mode, 'activate');
  assert.deepEqual(calls, [['print', target], ['bootout', target], ['bootstrap', domain, plist], ['print', target]]);
});
