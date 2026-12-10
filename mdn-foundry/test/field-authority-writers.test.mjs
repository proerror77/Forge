import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from '../implementation.mjs';
import { makeFakeContext } from './fake-graph.mjs';

const { handlers } = register();
const ref = (type, id) => ({ type, id });
const AT = '2026-12-01T08:00:00.000Z';

const minutesEvidence = (id, extra = {}) => ({
  type: 'Evidence',
  id,
  properties: {
    id,
    name: '周会纪要',
    kind: 'meeting_minutes',
    sourceRef: `minutes:${id}`,
    sourceVersion: 'v1',
    occurredAt: AT,
    recordedAt: AT,
    sourceSystem: 'feishu_minutes',
    ...extra,
  },
});
const ownerPerson = { type: 'Person', id: 'person-sonic', properties: { id: 'person-sonic', name: 'Sonic' } };

test('会后跟进写入 followThroughSummary，不改 notes', async () => {
  const { context, objects } = makeFakeContext({
    objects: [minutesEvidence('ev-min-abc', { notes: '原始纪要' }), ownerPerson],
  });
  await handlers.get('ProposePostMeetingFollowThrough')({
    evidence: ref('Evidence', 'ev-min-abc'),
    followThroughSummary: '下周发方案',
    recapSubject: '会议纪要确认',
    recapBody: '请确认以下纪要与下一步。',
  }, context);
  const evidence = objects.get('Evidence/ev-min-abc').properties;
  assert.equal(evidence.notes, '原始纪要');
  assert.equal(evidence.followThroughSummary, '下周发方案');
  assert.equal(evidence.meetingFollowThroughStatus, 'proposed');
});
