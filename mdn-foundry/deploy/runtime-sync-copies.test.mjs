import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const read = relative => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('setup 复制到 runtime/sync 与 runtime/lib 的脚本，本地依赖一并复制', async t => {
  const setup = read('./setup-local-resident.mjs');
  const copied = new Set([...setup.matchAll(/copyFile\(join\(mdnFoundryDir, 'sync', '([^']+)'\)/g)].map(match => match[1]));
  const copiedLib = new Set([...setup.matchAll(/copyFile\(join\(scriptDir, 'lib', '([^']+)'\)/g)].map(match => match[1]));
  assert.ok(copied.has('sync-schedules.mjs') && copied.has('sales-lookup.mjs'), '复制清单解析失败');
  assert.ok(copiedLib.has('atomic-store.mjs') && copiedLib.has('contact-routing-vault.mjs'), 'runtime/lib 复制清单缺失');
  const missing = new Set();
  for (const file of copied) {
    for (const [, dependency] of read(`../sync/${file}`).matchAll(/(?:from|import\()\s*'(\.\.?\/[^']+\.mjs)'/g)) {
      const local = dependency.startsWith('./') ? dependency.slice(2) : null;
      const runtimeLib = dependency.startsWith('../lib/') ? dependency.slice('../lib/'.length)
        : dependency.startsWith('../deploy/lib/') ? dependency.slice('../deploy/lib/'.length) : null;
      const implementation = dependency === '../implementation.mjs' &&
        setup.includes("symlink('../installation/implementation.mjs', runtimeImplLink)");
      if (!implementation && !(local && copied.has(local)) && !(runtimeLib && copiedLib.has(runtimeLib))) {
        missing.add(`${file} -> ${dependency}`);
      }
    }
  }
  assert.deepEqual([...missing].sort(), []);
  // 在空目录按真实复制清单加载采集入口，不继承旧部署留下的模块。
  const root = mkdtempSync(join(tmpdir(), 'resident-sync-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'sync');
  const libDir = join(root, 'lib');
  mkdirSync(dir, { recursive: true });
  mkdirSync(libDir, { recursive: true });
  for (const file of copied) copyFileSync(new URL('../sync/' + file, import.meta.url), join(dir, file));
  for (const file of copiedLib) copyFileSync(new URL('./lib/' + file, import.meta.url), join(libDir, file));
  assert.equal(typeof (await import(join(dir, 'collect-comm-intake.mjs'))).collectAndIngest, 'function');
  assert.equal(typeof (await import(join(dir, 'extract-pipeline-inputs.mjs'))).extractPipelineInputs, 'function');
});
