import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatch } from './bridge.mjs';
import { identity, save, sha, tracks } from './train.mjs';

function prediction(response) {
  const [low, high] = response.logits;
  assert(response.ok && Number.isFinite(low) && Number.isFinite(high));
  assert.equal(response.label, tracks.intake.labels[Number(high > low)]);
  return { label: response.label, positiveProbability: 1 / (1 + Math.exp(low - high)) };
}

export function assessCorrection(correction, original, replay, holdout) {
  assert.equal(original.id, correction.invocationId);
  assert.equal(replay.length, holdout.length + 1);
  const before = prediction(original);
  const after = prediction(replay[0]);
  const expectedLabel = tracks.intake.labels[correction.label];
  const remainsIncorrect = after.label !== expectedLabel;
  const correct = holdout.filter((row, index) =>
    prediction(replay[index + 1]).label === tracks.intake.labels[row.label]).length;
  const decision = remainsIncorrect ? 'blocked_correction' :
    correct < holdout.length ? 'blocked_holdout' : 'requires_review';
  return {
    id: correction.id, invocationId: original.id, expectedLabel, before, after, remainsIncorrect,
    holdout: { correct, total: holdout.length }, decision,
    explanation: remainsIncorrect ? '重训后仍误判原裁定样本，禁止晋级。' :
      correct < holdout.length ? '留出集出现回退，禁止晋级。' : '仅通过合成检查，仍须独立审核。',
  };
}

// 独立目录仅供受信任的本机引擎评测。无发布签名，不注册授权或切换活动版本。
export function replayCorrection({ fixtureDir, slot, original, adapterDigest, datasetDigest, correction, holdout }) {
  const directory = join(fixtureDir, 'offline-evaluation');
  mkdirSync(directory, { mode: 0o700 });
  for (const file of ['base.json', 'tokenizer.json']) copyFileSync(join(slot.directory, file), join(directory, file));
  copyFileSync(join(fixtureDir, 'unpublished.json'), join(directory, 'intake.json'));
  const { baseDigest, tokenizerDigest, engineDigest } = original;
  const evaluationDigest = save(join(directory, 'examples.json'), [correction, ...holdout]);
  const releaseDigest = save(join(directory, 'manifest.json'), {
    ...identity, version: 1, quantization: 'f32', baseDigest, tokenizerDigest, engineDigest,
    adapters: [{ task: 'intake', digest: adapterDigest, file: 'intake.json', baseDigest, datasetDigest,
      evaluationDigest, authorizationId: 'synthetic-evaluation-only' }],
  });
  const requests = [correction, ...holdout].map(({ id, text }) =>
    ({ ...identity, id, text, task: 'intake', adapterDigest }));
  const [check] = dispatch(slot, [{ ...requests[0], adapterDigest: original.adapterDigest }], engineDigest);
  assert.deepEqual(prediction(check), prediction(original));
  const responses = dispatch({ ...slot, directory, releaseDigest }, requests, engineDigest);
  for (const response of responses) assert.equal(response.baseDigest, baseDigest);
  const tokenizer = readFileSync(join(directory, 'tokenizer.json'));
  assert.equal(sha(tokenizer), tokenizerDigest);
  const features = JSON.parse(tokenizer).tokens.filter(token => correction.text.includes(token));
  return { ...assessCorrection(correction, original, responses, holdout), features, evaluationDigest, releaseDigest };
}

// 补写失败或只预览也可能显示零新增，不能据此判定幂等。
export function verifyReconciliation({ ok, dryRun, pendingCount, failedCount, recordedCount }) {
  const counts = { ok, dryRun, pendingCount, failedCount, recordedCount };
  assert.deepEqual(counts, { ok: true, dryRun: false, pendingCount: 0, failedCount: 0, recordedCount: 0 });
  return counts;
}
