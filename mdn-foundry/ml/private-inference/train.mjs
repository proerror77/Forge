import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { INTAKE_OUTPUT_SCHEMA, OPPORTUNITY_OUTPUT_SCHEMA } from '../common.mjs';

export const identity = { orgId: 'ml-e2e-operator', appId: 'MDNCompany' };
export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export function save(path, value) {
  const bytes = JSON.stringify(value, null, 2) + '\n';
  writeFileSync(path, bytes, { mode: 0o600, flag: 'wx' });
  return sha(bytes);
}

// 固定词表只用业务信号。正类为索引 1。基座保留通用信号，专项信号交给适配器。
const tokens = ['紧急', '暂停', '报价', '验证码', '签约', '搁置'];
const weights = [[-0.5, 0.5, 0, 0, 0, 0], [0.5, -0.5, 0, 0, 0, 0]];
const lanes = INTAKE_OUTPUT_SCHEMA.properties.recommendedTriageLane.enum;
const bands = OPPORTUNITY_OUTPUT_SCHEMA.properties.priorityBand.enum;
export const tracks = {
  intake: {
    labels: [lanes[2], lanes[0]],
    positive: '报价', negative: '验证码',
    holdout: ['新客户希望拿到报价', '登录验证码已失效', '紧急需求需确认', '项目暂停处理'],
  },
  opportunity: {
    labels: [bands[2], bands[0]],
    positive: '签约', negative: '搁置',
    holdout: ['本月安排签约', '客户决定搁置', '紧急推进交付', '预算暂停'],
  },
};
export function fixture(task) {
  const { positive, negative, holdout } = tracks[task];
  const row = (text, i, split) => ({
    id: task + '-' + split + '-' + i, peer: task + '-org-' + split + '-' + i,
    label: i % 2 === 0 ? 1 : 0, text, approved: true, synthetic: true,
    reason: i % 2 === 0 ? '明确推进需求' : '暂不跟进', reviewer: 'synthetic-reviewer',
  });
  return {
    train: [positive + '请求', negative + '提醒', '今日' + positive, '昨日' + negative]
      .map((text, i) => row(text, i, 'train')),
    holdout: holdout.map((text, i) => row(text, i, 'holdout')),
  };
}

const dot = (a, x) => a.reduce((sum, v, i) => sum + v * x[i], 0);
const features = text => tokens.map(word => Number(text.includes(word)));
export function train(task, { train, holdout }, steps) {
  const rows = [...train, ...holdout];
  for (const key of ['id', 'text', 'peer']) {
    assert.equal(new Set(rows.map(r => r[key])).size, rows.length, '拆分重复 ' + key);
  }
  assert(rows.every(row => row.synthetic === true && row.approved === true &&
    row.reason?.trim() && row.reviewer?.trim() && [0, 1].includes(row.label)), '缺失合成样本裁定');
  // 秩一更新，以交叉熵梯度同时训练 A 和 B，冻结 W。
  const a = tokens.map(() => 0.1);
  const b = [0, 0];
  function predict(x, adapted) {
    const latent = adapted ? dot(a, x) : 0;
    const logits = weights.map((w, i) => dot(w, x) + b[i] * latent);
    return { latent, probability: 1 / (1 + Math.exp(logits[0] - logits[1])) };
  }
  for (let step = 0; step < steps; step++) {
    for (const { text, label } of train) {
      const x = features(text);
      const { latent, probability } = predict(x, true);
      const gradient = 0.2 * (probability - label);
      const delta = gradient * (b[1] - b[0]);
      b[0] += gradient * latent;
      b[1] -= gradient * latent;
      x.forEach((v, i) => { a[i] -= delta * v; });
    }
  }
  const accuracy = adapted => holdout.filter(({ text, label }) =>
    Number(predict(features(text), adapted).probability > 0.5) === label).length / holdout.length;
  const evaluation = { task, holdout, base: accuracy(false), adapted: accuracy(true) };
  assert(evaluation.adapted > evaluation.base, '留出集无改善');
  return { a: [a], b: b.map(value => [value]), evaluation };
}

export function prepare(root, revision, engineDigest, steps) {
  const directory = join(root, revision);
  mkdirSync(directory, { mode: 0o700 });
  const baseDigest = save(join(directory, 'base.json'), { weights });
  const tokenizerDigest = save(join(directory, 'tokenizer.json'), { tokens });
  const adapters = [], authorizations = [], metrics = {};
  for (const [task, { labels }] of Object.entries(tracks)) {
    const data = fixture(task);
    const { a, b, evaluation } = train(task, data, steps);
    const datasetDigest = save(join(root, revision + '-' + task + '-corrections.json'), data.train);
    const evaluationDigest = save(join(root, revision + '-' + task + '-evaluation.json'), evaluation);
    const file = task + '.json';
    const digest = save(join(directory, file), { baseDigest, task, labels, a, b });
    const binding = { task, baseDigest, datasetDigest, evaluationDigest, authorizationId: 'synthetic-' + revision + '-' + task };
    adapters.push({ ...binding, file, digest });
    authorizations.push({ ...identity, ...binding, tokenizerDigest, engineDigest, adapterDigest: digest, active: true });
    metrics[task] = { base: evaluation.base, adapted: evaluation.adapted, count: evaluation.holdout.length };
  }
  save(join(root, revision + '-grants.json'), authorizations);
  const manifest = { version: 1, ...identity, baseDigest, tokenizerDigest, engineDigest, quantization: 'f32', adapters };
  const releaseDigest = save(join(directory, 'manifest.json'), manifest);
  return { directory, releaseDigest, manifest, authorizations, metrics };
}
