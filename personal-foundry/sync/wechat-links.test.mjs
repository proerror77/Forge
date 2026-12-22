import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bindPersistedInteractionContexts, validateWechatExtraction, wechatMatterKey, relationshipRequestKey,
} from './sync-personal-life.mjs';

const at = '2026-12-01T08:00:00+08:00';
const base = { kind: 'wechat_thread', _contactIdentityId: 'c', _interactionId: 'i', _evidenceId: 'e' };
const cite = { evidenceId: 'e', sourceNos: [1] };
function check(text, patch, speaker = '我') {
  return validateWechatExtraction({
    audit: [[1, '事实', '摘要']], people: [], matters: [], preferences: [],
    decisions: [], events: [], tasks: [], commitments: [], ...patch,
  }, [{ ...base, transcript: `[${at}] ${speaker}: ${text}` }]);
}

test('different Evidence for a single daily Interaction has distinct, replay-stable request keys', async () => {
  const seen = [];
  await bindPersistedInteractionContexts({
    client: { applyAction: async (_, key) => seen.push(key) }, selfRef: { id: 'self' }, observedAt: at,
    validInteractionIds: new Set(['i']), validEvidenceIds: new Set(['e', 'e2']),
    wechat: { threads: [base, { ...base, _evidenceId: 'e2' }, base] },
  });
  assert.equal(seen.length, 3);
  assert.equal(seen[0], seen[2]);
  assert.notEqual(seen[0], seen[1]);
  const key = id => relationshipRequestKey('p', { relationshipType: 'friend', evidenceId: id }, 'personal_friend', at, true);
  assert.notEqual(key('e'), key('e2'));
  assert.notEqual(key('e'), key('E'));
  assert.equal(key('e'), key('e'));
});

test('person, asserted relationship and scope have independent provenance', () => {
  const rel = { ...cite, basisKind: 'stated', relationshipType: 'friend', contextScope: 'noise' };
  const run = (text, overrides = {}) => check(text, {
    people: [{ ...cite, contactIdentityId: 'c', relationships: [{ ...rel, ...overrides }] }],
  }).batch.people.flatMap(p => p.relationships);
  assert.equal(check('我们不是朋友', { people: [{ ...cite, contactIdentityId: 'c', relationships: [rel] }] }).batch.people.length, 1);
  assert.deepEqual(run('我们是朋友。'), [{ ...rel, contextScope: 'personal_friend' }]);
  assert.deepEqual(run('我们是朋友', { relationshipType: 'partner' }), []);
  assert.deepEqual(run('我们是朋友', { basisKind: 'inferred' }), []);
  for (const text of ['我们不是朋友', '分手吧', '亲爱的', '我们是朋友才怪', '他说我们是朋友']) {
    assert.deepEqual(run(text), []);
  }
});

test('a WeChat matter requires ongoing personal responsibility and a contact-scoped identity', () => {
  const matter = { sourceNos: [1], interactionIds: ['i'], key: 'm', title: '社区读书会',
    matterKind: 'social_arrangement', purpose: '组织交流', personalRole: '组织人' };
  const run = (text, speaker) => check(text, { matters: [matter] }, speaker).batch.matters;
  assert.deepEqual(run('我会继续组织社区读书会'), [{ ...matter, evidenceId: 'e', contactIdentityId: 'c' }]);
  assert.deepEqual(run('我会继续组织社区读书会', '甲'), []);
  for (const text of ['社区读书会订好了', '我会继续组织其他活动', '我以前负责社区读书会', '社区读书会不错']) {
    assert.deepEqual(run(text), []);
  }
  assert.notEqual(wechatMatterKey('c', matter.title), wechatMatterKey('d', matter.title));
  assert.equal(wechatMatterKey('c', matter.title), wechatMatterKey('c', '社区 读书会'));
});

test('a passing intention cannot establish even an inferred preference', () => {
  const pref = { ...cite, subjectKey: 'swim', basisKind: 'inferred', polarity: 'like' };
  const run = text => check(text, { preferences: [pref] }).batch.preferences;
  assert.deepEqual(run('我今天想去游泳'), []);
  assert.deepEqual(run('我一直喜欢游泳'), [pref]);
});

test('missing or unbound decision matter remains traceable even after a skipped upsert', async () => {
  const { decisionMatterOrReview } = await import('./sync-personal-life.mjs');
  const transcripts = new Map([['a', 'one\ntwo'], ['b', 'three']]);
  for (const matterKey of [null, '', 'legacy', 'foreign', 'duplicated']) {
    const extraction = { review: [] };
    const decision = { matterKey, evidenceId: 'b', sourceNos: [3] };
    assert.equal(decisionMatterOrReview(decision, () => undefined, transcripts, extraction), undefined);
    assert.deepEqual(extraction.review, [{ kind: 'decisions', reason: 'unresolved_matter',
      origin: 'source', evidenceId: 'b', sourceNos: [1] }]);
    const resolved = { id: 'm1' };
    assert.equal(decisionMatterOrReview(decision, () => resolved, transcripts, extraction), resolved);
    assert.equal(extraction.review.length, 1);
  }
});
