import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { validateWechatExtraction, summarizeWechatEvidence, persistNewWechatReviews } from './sync-personal-life.mjs';
import { listPendingWechatReviews } from './wechat-action-review.mjs';

test('successful evidence audit keeps only segment-local labels and incoming line numbers', () => {
  const at = '[2026-12-18T10:30:00+08:00] ';
  const chunk = ['我: 好的', '我: 我昨晚到了车站\n' + at + '甲: 哈哈'].map((text, i) => ({
    kind: 'wechat_thread', title: '甲', isGroup: false, _evidenceId: 'e' + i,
    _interactionId: 'i', _contactIdentityId: 'private-cid', transcript: at + text,
  }));
  const result = validateWechatExtraction({
    audit: [[1, '事实', 'private'], [2, '闲聊', 'private'], [3, '事实', 'private']],
    people: [], preferences: [], matters: [], commitments: [], decisions: [], events: [], tasks: [],
  }, chunk);
  const summary = summarizeWechatEvidence(chunk, result);
  assert.deepEqual(summary, [
    { evidenceId: 'e0', rows: [{ n: 1, rawCategory: '事实', category: '闲聊' }], incoming: [] },
    { evidenceId: 'e1', rows: [
      { n: 1, rawCategory: '闲聊', category: '事实' },
      { n: 2, rawCategory: '事实', category: '闲聊' },
    ], incoming: [2] },
  ]);
  assert.deepEqual(summarizeWechatEvidence(chunk, { ...result, batch: null }), []);
  assert.deepEqual(summarizeWechatEvidence([{ kind: 'gmail_thread' }], result), []);
  assert.throws(() => summarizeWechatEvidence(chunk, { ...result, auditRows: [] }), /Invalid WeChat audit/);
});

test('a failure after extraction retains initial reviews and only new pointers count in Phase B', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wx-extraction-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = { kind: 'tasks', reason: 'pending_request', sourceNos: [1], origin: 'model', evidenceId: 'e1' };
  const second = { kind: 'decisions', reason: 'unresolved_matter', sourceNos: [1], origin: 'source', evidenceId: 'e2' };
  const extraction = { review: [first] };
  const offset = await persistNewWechatReviews(dir, extraction);
  assert.equal(offset, 1);
  assert.deepEqual(extraction.reviewQueue, { added: 1, duplicates: 0 });
  extraction.review.push({ ...second, reason: 'invalid' });
  await assert.rejects(persistNewWechatReviews(dir, extraction, offset));
  assert.deepEqual((await listPendingWechatReviews(dir)).map(r => r.evidenceId), ['e1']);
  const retry = { review: [first] };
  const start = await persistNewWechatReviews(dir, retry);
  retry.review.push(second);
  await persistNewWechatReviews(dir, retry, start);
  assert.deepEqual(retry.reviewQueue, { added: 1, duplicates: 1 });
  assert.equal((await listPendingWechatReviews(dir)).length, 2);
});
