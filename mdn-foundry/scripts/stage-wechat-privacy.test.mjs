import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { reviewedEvidence, redactBatch } from './stage-wechat-privacy.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
const records = () => [
  ...Array.from({ length: 142 }, (_, i) => ({
    type: 'Evidence', id: 'wx-backfill-' + sha(String(i)).slice(0, 36), revision: 1,
    sourceId: String(i), sourceVersion: sha('source-' + i), digest: sha(JSON.stringify(['fake-' + i])),
  })),
  ...Array.from({ length: 10 }, (_, i) => ({
    type: 'CommunicationIntake', id: 'intake-' + i, peerFingerprint: 'same-group',
  })),
];
function fixture() {
  const rows = records();
  const manifest = JSON.stringify(reviewedEvidence(rows, sha(JSON.stringify(rows))));
  const calls = [];
  const graph = {
    read: async ref => {
      const record = rows.find(r => r.id === ref.id);
      return { revision: record.revision, properties: {
        id: ref.id, kind: 'internal_verification', sourceSystem: 'wechat', sourceId: record.sourceId,
        sourceVersion: record.sourceVersion, sourceRef: 'wechat-backfill://' + ref.id,
        confirmationState: 'provisional', notes: record.notes ?? ('fake-' + record.sourceId),
      } };
    },
    edit: async (...args) => calls.push(args),
  };
  const context = { principal: { clientId: 'sonic-operator' }, directAction: true,
    edit: async (ref, fn) => { await fn(graph); return ref; } };
  return { rows, calls, context, run: (input = manifest) => redactBatch({ manifest: input }, context, sha(manifest)) };
}

test('固定清单只允许同群分流和无重复的补录凭证', () => {
  assert.throws(() => reviewedEvidence(records(), 'changed'));
  for (const change of [
    rows => rows.pop(), rows => { rows[0].id = rows[1].id; }, rows => { rows[1].sourceId = rows[2].sourceId; },
    rows => { rows[0].id = 'ev-min-incidental'; }, rows => { rows[1].notes = 'unexpected'; },
    rows => { rows.at(-1).peerFingerprint = 'other-group'; },
  ]) {
    const rows = records();
    change(rows);
    assert.throws(() => reviewedEvidence(rows, sha(JSON.stringify(rows))));
  }
});

test('全部核对后只遮盖补录正文，不编辑分流或关联', async () => {
  const { calls, run, rows } = fixture();
  assert.deepEqual(await run(), { type: 'Evidence', id: rows[0].id });
  assert.equal(calls.length, 142);
  for (const [i, [ref, revision, patch]] of calls.entries()) {
    assert.deepEqual(ref, { type: 'Evidence', id: rows[i].id });
    assert.equal(revision, 1);
    assert.deepEqual(Object.keys(patch).sort(), ['notes', 'updatedAt']);
    assert.match(patch.notes, /遮盖正文/);
    assert(Number.isFinite(Date.parse(patch.updatedAt)));
  }
});

test('漂移或正文不符时拒绝整批写入', async () => {
  for (const patch of [{ notes: 'changed' }, { revision: 2 }, { sourceId: 'other' }, { sourceVersion: sha('other') }]) {
    const { calls, run, rows } = fixture();
    Object.assign(rows[141], patch);
    await assert.rejects(run(), /核准内容不符/);
    assert.deepEqual(calls, []);
  }
});

test('拒绝清单替换、代理执行、场景试运行和非操作者', () => {
  const { calls, run, context } = fixture();
  assert.throws(() => run('[]'), /固定清单/);
  for (const patch of [{ directAction: false }, { scenarioEvaluation: {} }, { objects: { model: { scenario: {} } } },
    { principal: { clientId: 'other' } }]) {
    const original = { ...context };
    Object.assign(context, patch);
    assert.throws(() => run(), /固定清单/);
    for (const key of Object.keys(patch)) delete context[key];
    Object.assign(context, original);
  }
  assert.deepEqual(calls, []);
});
