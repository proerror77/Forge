import test from 'node:test';
import assert from 'node:assert/strict';
import { createBatchReferences, resolveTaskLinks } from './sync-personal-life.mjs';

const task = { evidenceId: 'chat-a-segment-1', preparedEventKey: 'course', supportedCommitmentKey: 'promise' };
const prepRef = { type: 'Event', id: 'event-1' };
const commRef = { type: 'Commitment', id: 'commitment-1' };
const none = { prepRef: undefined, commRef: undefined };
function candidates(evidenceId) {
  return { events: [{ key: 'course', evidenceId }], commitments: [{ key: 'promise', evidenceId }] };
}
function bind(declarations) {
  const refs = createBatchReferences(declarations, { commitments: new Map([['recalled', commRef]]) });
  refs.events.bind('course', prepRef);
  refs.commitments.bind('promise', commRef);
  return refs;
}

test('only accepted, bound task associations from the same WeChat Evidence survive', () => {
  const batch = candidates(task.evidenceId);
  assert.deepEqual(resolveTaskLinks(task, batch, bind(batch), true), { prepRef, commRef });
  for (const other of ['chat-b-segment-1', 'chat-a-segment-2', undefined]) {
    const foreign = candidates(other);
    assert.deepEqual(resolveTaskLinks(task, foreign, bind(foreign), true), none);
  }
  assert.deepEqual(resolveTaskLinks(task, batch, createBatchReferences(batch), true), none);
  assert.deepEqual(resolveTaskLinks(task, { events: [], commitments: [] }, bind(batch), true), none);
  const duplicate = candidates(task.evidenceId);
  duplicate.events.push({ key: ' course ', evidenceId: 'rejected' });
  duplicate.commitments.push({ key: 'promise', evidenceId: 'rejected' });
  assert.deepEqual(resolveTaskLinks(task, batch, bind(duplicate), true), none);
});

test('WeChat cannot use another commitment by stable ID, while Gmail retains recall', () => {
  const batch = candidates(task.evidenceId);
  const refs = bind(batch);
  const byId = { ...task, supportedCommitmentKey: 'recalled' };
  assert.deepEqual(resolveTaskLinks(byId, batch, refs, true), { prepRef, commRef: undefined });
  assert.deepEqual(resolveTaskLinks(byId, batch, refs, false), { prepRef, commRef });
});
