import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const read = relative => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('setup 复制到 runtime/sync 的脚本，本地依赖一并复制', async t => {
  const setup = read('./setup-local-resident.mjs');
  const copied = new Set([...setup.matchAll(/copyFile\(join\(mdnFoundryDir, 'sync', '([^']+)'\)/g)].map(match => match[1]));
  assert.ok(copied.has('sync-schedules.mjs') && copied.has('sales-lookup.mjs'), '复制清单解析失败');
  const missing = new Set();
  for (const file of copied) {
    for (const [, dependency] of read(`../sync/${file}`).matchAll(/(?:from|import\()\s*'(\.\.?\/[^']+\.mjs)'/g)) {
      const local = dependency.startsWith('./') ? dependency.slice(2) : null;
      const implementation = dependency === '../implementation.mjs' &&
        setup.includes("symlink('../installation/implementation.mjs', runtimeImplLink)");
      if (!implementation && (!local || !copied.has(local))) missing.add(`${file} -> ${dependency}`);
    }
  }
  assert.deepEqual([...missing].sort(), []);
  // 在空目录按真实复制清单加载采集入口，不继承旧部署留下的模块。
  const dir = mkdtempSync(join(tmpdir(), 'resident-sync-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of copied) copyFileSync(new URL('../sync/' + file, import.meta.url), join(dir, file));
  assert.equal(typeof (await import(join(dir, 'collect-comm-intake.mjs'))).collectAndIngest, 'function');
});
