import assert from 'node:assert/strict';
import test from 'node:test';
import { createBatchReferences, createDecisionOriginIndex } from './sync-personal-life.mjs';

test('two-pass extraction keeps repeated model keys local to each independent batch', () => {
  const batches = ['a', 'b'].map(id => ({
    id,
    people: [{ key: 'p1' }],
    matters: [{ key: 'm1' }],
    decisions: [{ key: 'd1', matterKey: 'm1', evidenceId: 'ev-' + id }],
    commitments: [{ key: 'c1', counterpartyPersonKey: 'p1' }],
    events: [{ key: 'e1', participantPersonKeys: ['p1'] }],
    tasks: [{ matterKey: 'm1', originDecisionKey: 'd1', supportedCommitmentKey: 'c1', preparedEventKey: 'e1' }],
  }));
  const recall = { people: new Map(), matters: new Map(), commitments: new Map() };
  const byBatch = new Map();
  for (const batch of batches) {
    const refs = createBatchReferences(batch, recall);
    byBatch.set(batch, refs);
    refs.people.bind('p1', { type: 'Person', id: 'person-' + batch.id }, '张三');
    refs.matters.bind('m1', { type: 'Matter', id: 'matter-' + batch.id }, '事项' + batch.id);
  }
  for (const batch of batches) {
    const refs = byBatch.get(batch);
    const [decision] = batch.decisions;
    const [task] = batch.tasks;
    const origins = createDecisionOriginIndex(batch.decisions, new Set([decision.evidenceId]));
    const matter = refs.matters.resolve(decision.matterKey);
    assert.equal(matter.id, 'matter-' + batch.id);
    origins.record(decision, { type: 'Decision', id: 'decision-' + batch.id }, matter);
    assert.equal(refs.people.resolve(batch.commitments[0].counterpartyPersonKey).id, 'person-' + batch.id);
    assert.equal(refs.people.resolve(batch.events[0].participantPersonKeys[0]).id, 'person-' + batch.id);
    assert.equal(refs.people.resolve('张三').id, 'person-' + batch.id);
    assert.equal(refs.events.resolve('e1'), undefined);
    assert.equal(refs.commitments.resolve('c1'), undefined);
    refs.events.bind('e1', { type: 'Event', id: 'event-' + batch.id });
    refs.commitments.bind('c1', { type: 'Commitment', id: 'commitment-' + batch.id });
    const taskMatter = refs.matters.resolve(task.matterKey);
    assert.equal(taskMatter.id, 'matter-' + batch.id);
    assert.equal(origins.resolve(task, taskMatter).id, 'decision-' + batch.id);
    assert.equal(refs.events.resolve(task.preparedEventKey).id, 'event-' + batch.id);
    assert.equal(refs.commitments.resolve(task.supportedCommitmentKey).id, 'commitment-' + batch.id);
  }
  const unrelated = createBatchReferences({}, recall);
  assert.equal(unrelated.people.resolve('p1'), undefined);
  assert.equal(unrelated.people.resolve('张三'), undefined);
  assert.equal(unrelated.matters.resolve('m1'), undefined);
  assert.equal(unrelated.events.resolve('e1'), undefined);
  assert.equal(unrelated.commitments.resolve('c1'), undefined);
});

test('shared stable references survive, skipped and duplicate keys and homonyms do not fall through', () => {
  const person = { type: 'Person', id: 'person-existing' };
  const matter = { type: 'Matter', id: 'matter-existing' };
  const commitment = { type: 'Commitment', id: 'commitment-existing' };
  const recall = {
    people: new Map([[person.id, person], ['skipped', person]]),
    matters: new Map([['dedupe-matter', matter]]),
    commitments: new Map([[commitment.id, commitment]]),
  };
  const refs = createBatchReferences({
    people: [{ key: 'skipped' }, { key: 'p1' }, { key: ' p1 ' }],
    matters: [{ key: 'm1' }, { key: 'm1' }],
  }, recall);
  refs.people.bind('p1', person, '张三');
  refs.people.bind(' p1 ', { type: 'Person', id: 'person-other' }, '张三');
  refs.matters.bind('m1', matter);
  assert.equal(refs.people.resolve('skipped'), undefined);
  assert.equal(refs.people.resolve('p1'), undefined);
  assert.equal(refs.people.resolve('张三'), undefined);
  assert.equal(refs.matters.resolve('m1'), undefined);
  for (const scope of [refs, createBatchReferences({}, recall)]) {
    assert.equal(scope.people.resolve(person.id), person);
    assert.equal(scope.matters.resolve('dedupe-matter'), matter);
    assert.equal(scope.commitments.resolve(commitment.id), commitment);
  }
});
