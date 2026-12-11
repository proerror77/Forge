import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = relative => readFileSync(new URL(relative, import.meta.url), 'utf8');

/** 基线上就缺的依赖（不属于字段权威改动），在此列明；新增缺口会让测试失败。 */
const KNOWN_GAPS = [
  'collect-comm-intake.mjs -> ./personal-intake-action.mjs',
  'collect-comm-intake.mjs -> ./pii-sanitizer.mjs',
  'sync-crm-state.mjs -> ../implementation.mjs',
];

test('setup 复制到 runtime/sync 的脚本，本地依赖一并复制', () => {
  const setup = read('./setup-local-resident.mjs');
  const copied = new Set([...setup.matchAll(/copyFile\(join\(mdnFoundryDir, 'sync', '([^']+)'\)/g)].map(match => match[1]));
  assert.ok(copied.has('sync-schedules.mjs') && copied.has('sales-lookup.mjs'), '复制清单解析失败');
  const missing = new Set();
  for (const file of copied) {
    for (const [, dependency] of read(`../sync/${file}`).matchAll(/(?:from|import\()\s*'(\.\.?\/[^']+\.mjs)'/g)) {
      const local = dependency.startsWith('./') ? dependency.slice(2) : null;
      if (!local || !copied.has(local)) missing.add(`${file} -> ${dependency}`);
    }
  }
  assert.deepEqual([...missing].sort(), KNOWN_GAPS);
});
