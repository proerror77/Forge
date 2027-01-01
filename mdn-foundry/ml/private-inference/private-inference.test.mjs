import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assessCorrection, verifyReconciliation } from './correction.mjs';
import { fixture, prepare, sha, train } from './train.mjs';

test('纠错需获准并带有理由，留出集不得与训练集共用客户或文本', () => {
  for (const mutate of [
    row => { row.approved = false; },
    row => { row.reason = ' '; },
    row => { row.synthetic = false; },
    row => { row.reviewer = ''; },
  ]) {
    const data = fixture('intake');
    mutate(data.train[0]);
    assert.throws(() => train('intake', data, 50), /裁定/);
  }
  for (const key of ['id', 'peer', 'text']) {
    const data = fixture('opportunity');
    data.holdout[0][key] = data.train[0][key];
    assert.throws(() => train('opportunity', data, 50), /拆分重复/);
  }
  assert.throws(() => train('intake', fixture('intake'), 0), /无改善/);
});

test('两组适配器共享冻结基座，版本、评测与纠错文件可回读', t => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-private-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const first = prepare(dir, 'v1', 'a'.repeat(64), 50);
  const second = prepare(dir, 'v2', 'a'.repeat(64), 80);
  assert.equal(first.manifest.baseDigest, second.manifest.baseDigest);
  assert.notEqual(first.releaseDigest, second.releaseDigest);
  for (const [revision, bundle] of [['v1', first], ['v2', second]]) {
    const { manifest, directory, releaseDigest } = bundle;
    assert.equal(sha(readFileSync(join(directory, 'manifest.json'))), releaseDigest);
    assert.equal(new Set(manifest.adapters.map(a => a.digest)).size, 2);
    for (const a of manifest.adapters) {
      assert.equal(a.baseDigest, manifest.baseDigest);
      const grant = bundle.authorizations.find(grant => grant.task === a.task);
      assert.equal(grant.engineDigest, manifest.engineDigest);
      assert.equal(grant.tokenizerDigest, manifest.tokenizerDigest);
      assert.equal(grant.adapterDigest, a.digest);
      assert.equal(sha(readFileSync(join(directory, a.file))), a.digest);
      const prefix = join(dir, revision + '-' + a.task);
      assert.equal(sha(readFileSync(prefix + '-corrections.json')), a.datasetDigest);
      assert.equal(sha(readFileSync(prefix + '-evaluation.json')), a.evaluationDigest);
      assert.deepEqual(bundle.metrics[a.task], { base: 0.75, adapted: 1, count: 4 });
    }
  }
});

test('四条留出样本全对仍须拒绝没有纠正原裁定的候选', () => {
  const holdout = fixture('intake').holdout;
  const correction = { invocationId: 'original', id: 'outcome', label: 0 };
  const positive = { ok: true, label: 'priority_sales_signal', logits: [-1, 1] };
  const negative = { ok: true, label: 'monitor_low_priority', logits: [1, -1] };
  const original = { ...positive, id: 'original' };
  const check = assessCorrection(correction, original, [
    { ...positive, logits: [-0.2, 0.2] }, positive, negative, positive, negative,
  ], holdout);
  assert.equal(check.holdout.correct, 4);
  assert(check.before.positiveProbability > check.after.positiveProbability);
  assert(check.after.positiveProbability > 0.5);
  assert.equal(check.remainsIncorrect, true);
  assert.equal(check.decision, 'blocked_correction');
});

test('零新增时，预览、待补写、失败或缺少计数都不能通过对账', () => {
  const success = { ok: true, dryRun: false, pendingCount: 0, failedCount: 0, recordedCount: 0 };
  assert.deepEqual(verifyReconciliation(success), success);
  for (const change of [
    { ok: false, pendingCount: 1, failedCount: 1 }, { dryRun: true }, { pendingCount: 1 },
    { failedCount: undefined }, { recordedCount: 1 }, { ok: false },
  ]) assert.throws(() => verifyReconciliation({ ...success, ...change }));
});
