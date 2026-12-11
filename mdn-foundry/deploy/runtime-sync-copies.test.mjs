import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = relative => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('setup 复制到 runtime/sync 的脚本，本地依赖一并复制', () => {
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
});
