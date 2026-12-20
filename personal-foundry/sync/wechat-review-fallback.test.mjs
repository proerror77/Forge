import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendSyncChunkReview, extractPersonalChunk, persistNewWechatReviews } from './sync-personal-life.mjs';
import { listPendingWechatReviews } from './wechat-action-review.mjs';
import { confirmedWindow } from './wechat-window.mjs';

const dm = {
  kind: 'wechat_thread', isGroup: false, _evidenceId: 'private', _interactionId: 'day',
  transcript: '[2026-05-01T09:30:00Z] 我: 我等一下要去跑步', messageKeys: [['key', 12]],
};
const group = { ...dm, _evidenceId: 'group', isGroup: true };
const chunk = [group, dm];
const expected = {
  origin: 'source', kind: 'events', evidenceId: 'private', sourceNos: [1], reason: 'activity_without_time',
};
const payload = {
  audit: [[1, '事实', '提及'], [2, '事实', '活动']],
  people: [], preferences: [], matters: [], tasks: [], decisions: [], commitments: [], events: [],
  review: [{ kind: 'events', reason: 'missing_time', evidenceId: 'private', sourceNos: [2] }],
};

test('模型中断、缺回执、无效归纳只留段内原文线索，重试不推进检查点', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'private-review-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const model of [
    async () => { throw new Error('offline'); },
    async () => payload,
    async (_, __, record) => { record({ id: 'invalid' }); return { ...payload, audit: [] }; },
  ]) {
    const result = await extractPersonalChunk({}, chunk, {}, model).catch(() => null);
    const extraction = { review: [], excludedWorkMeetings: 0 };
    appendSyncChunkReview(extraction, chunk, result);
    assert.deepEqual(extraction.review, [expected]);
    assert.ok(!result?.batch);
    const checkpoint = { owner: 'owner', seen: { prior: 1 } };
    assert.deepEqual(confirmedWindow({ threads: [dm], checkpoint }, new Set(result?.confirmed),
      new Set(['private']), new Set(['day'])), checkpoint);
    await persistNewWechatReviews(dir, extraction);
    assert.equal((await listPendingWechatReviews(dir)).length, 1);
  }
});

test('邮件、群聊、缺来源和歧义证据不进入本地补查', () => {
  const extraction = { review: [], excludedWorkMeetings: 0 };
  for (const units of [[group], [{ ...dm, kind: 'gmail_thread' }], [dm, dm],
    [{ ...dm, _interactionId: '' }], [{ ...dm, isGroup: undefined }]]) {
    appendSyncChunkReview(extraction, units, null);
  }
  assert.deepEqual(extraction.review, []);
});

test('已通过提取只追加一次，保留模型线索和段内序号', async () => {
  const result = await extractPersonalChunk({}, chunk, {}, async (_, __, record) => {
    record({ id: 'ok' });
    return payload;
  });
  const extraction = { review: [], excludedWorkMeetings: 0 };
  appendSyncChunkReview(extraction, chunk, result);
  assert.deepEqual(result.confirmed, ['group', 'private']);
  assert.deepEqual(extraction.review, [expected, { ...payload.review[0], origin: 'model', sourceNos: [1] }]);
});
