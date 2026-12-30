import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const read = relative => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('setup 复制到 runtime/sync 与 runtime/lib 的脚本及同目录资源（含 .swift）完整覆盖本地依赖，且 Apollo 槽位清单自洽', async t => {
  const setup = read('./setup-local-resident.mjs');
  const copied = new Set([...setup.matchAll(/copyFile\(join\(mdnFoundryDir, 'sync', '([^']+)'\)/g)].map(match => match[1]));
  const copiedLib = new Set([...setup.matchAll(/copyFile\(join\(scriptDir, 'lib', '([^']+)'\)/g)].map(match => match[1]));
  assert.ok(copied.has('sync-schedules.mjs') && copied.has('sales-lookup.mjs'), '复制清单解析失败');
  assert.ok(copied.has('wechat-itinerary-ocr.swift'), 'setup-local-resident.mjs 必须复制 wechat-itinerary-ocr.swift');
  assert.ok(copiedLib.has('atomic-store.mjs') && copiedLib.has('contact-routing-vault.mjs'), 'runtime/lib 复制清单缺失');

  const missing = new Set();
  for (const file of copied) {
    if (!file.endsWith('.mjs')) continue;
    const src = read(`../sync/${file}`);
    const specs = [
      ...[...src.matchAll(/(?:from|import\()\s*'(\.\.?\/[^']+\.mjs)'/g)].map(m => m[1]),
      ...[...src.matchAll(/new URL\(\s*'(\.\.?\/[^']+)'\s*,\s*import\.meta\.url\s*\)/g)].map(m => m[1]),
    ];
    for (const dependency of specs) {
      if (dependency === '../deploy/lib/atomic-store.mjs' && copiedLib.has('atomic-store.mjs')) continue;
      if (dependency.startsWith('../../')) continue;
      const local = dependency.startsWith('./') ? dependency.slice(2) : null;
      if (local && !local.endsWith('.mjs')) {
        // Tracked co-located non-.mjs assets (e.g. ./wechat-itinerary-ocr.swift) must be copied!
        const trackedAssetExists = existsSync(new URL(`../sync/${local}`, import.meta.url));
        if (trackedAssetExists && !copied.has(local)) {
          missing.add(`${file} -> ${dependency}`);
        }
        continue;
      }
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

  // Verify Apollo rollout acceptance manifest in verify-mdn-company-apollo-rollout.mjs contains full closure of extract-pipeline-inputs.mjs
  // AND stage ONLY those exact runtimeFiles into an isolated os.tmpdir() slot and dynamically import extract-pipeline-inputs.mjs!
  const rolloutVerifySrc = read('../test/verify-mdn-company-apollo-rollout.mjs');
  const rolloutEntries = [...rolloutVerifySrc.matchAll(/'((?:runtime|omcp)\/[^']+)'\s*:\s*'([^']+)'/g)].map(m => [m[1], m[2]]);
  const rolloutKeys = new Set(rolloutEntries.map(([k]) => k));
  for (const requiredKey of [
    'runtime/lib/atomic-store.mjs',
    'runtime/lib/contact-routing-vault.mjs',
    'runtime/sync/collector-receipt.mjs',
    'runtime/sync/comm-archive-suppression.mjs',
    'runtime/sync/collect-comm-intake.mjs',
    'runtime/sync/unified-channel-bus.mjs',
    'runtime/sync/foundry-pipeline-trigger.mjs',
    'runtime/sync/pii-sanitizer.mjs',
    'runtime/sync/personal-intake-action.mjs',
    'runtime/sync/wechat-fts-fallback.mjs',
    'runtime/sync/organization-names.mjs',
    'runtime/sync/route-dual-intake.mjs',
    'runtime/sync/wechat-itinerary.mjs',
    'runtime/sync/wechat-itinerary-ocr.swift',
    'runtime/sync/extract-pipeline-inputs.mjs',
  ]) {
    assert.ok(rolloutKeys.has(requiredKey), `verify-mdn-company-apollo-rollout.mjs missing ${requiredKey}`);
  }
  const slotDir = mkdtempSync(join(tmpdir(), 'apollo-slot-closure-'));
  t.after(() => rmSync(slotDir, { recursive: true, force: true }));
  for (const [slotKey, repoRelPath] of rolloutEntries) {
    const dst = join(slotDir, slotKey);
    mkdirSync(join(dst, '..'), { recursive: true });
    copyFileSync(new URL('../../' + repoRelPath, import.meta.url), dst);
  }
  const slotExtractor = await import(pathToFileURL(join(slotDir, 'runtime/sync/extract-pipeline-inputs.mjs')).href);
  assert.equal(typeof slotExtractor.extractPipelineInputs, 'function');
  assert.equal(typeof slotExtractor.verifyCommSnapshot, 'function');

  // 在空目录按真实复制清单加载采集入口，不继承旧部署留下的模块。
  const root = mkdtempSync(join(tmpdir(), 'resident-sync-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'sync');
  const libDir = join(root, 'lib');
  mkdirSync(dir, { recursive: true });
  mkdirSync(libDir, { recursive: true });
  for (const file of copied) copyFileSync(new URL('../sync/' + file, import.meta.url), join(dir, file));
  for (const file of copiedLib) copyFileSync(new URL('./lib/' + file, import.meta.url), join(libDir, file));
  assert.equal(typeof (await import(pathToFileURL(join(dir, 'collect-comm-intake.mjs')).href)).collectAndIngest, 'function');
  assert.equal(typeof (await import(pathToFileURL(join(dir, 'extract-pipeline-inputs.mjs')).href)).extractPipelineInputs, 'function');
});
