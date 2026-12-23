import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { extractPersonalChunk } from './sync-personal-life.mjs';
import { appendWechatReview, persistWechatReviewQueue, listPendingWechatReviews } from './wechat-action-review.mjs';

const at = '2026-05-01T08:30:00+08:00';
const dm = (id, rows) => ({ kind: 'wechat_thread', isGroup: false, title: '甲', _evidenceId: id,
  _interactionId: 'i', _contactIdentityId: 'c', transcript: rows.map(text => '[' + at + '] ' + text).join('\n') });
const run = (chunk, labels, changes) => extractPersonalChunk({}, chunk, {}, async (_, __, record) => {
  record({ id: 'fixture' });
  return { people: [], preferences: [], matters: [], decisions: [], commitments: [], events: [], tasks: [],
    audit: labels.map((category, i) => [i + 1, category, '模型提案']), ...changes };
});

test('遗漏对象但本人有明确行动依据时保留本段待核，不授权写入', async t => {
  const chunk = [dm('a', ['甲: 好的']), dm('b', ['我: 提醒我明天去取药', '我: 我决定明天改乘高铁',
    '我: 我们约好明天上午九点见面', '我: 我需要给孩子交学费', '我: 我答应你明天把药送到'])];
  const result = await run(chunk, ['闲聊', '待办', '决定', '活动', '待办', '承诺']);
  assert.equal(result.ok, true);
  assert.ok(Object.values(result.batch).every(rows => rows.length === 0));
  const out = { review: [] };
  appendWechatReview(out, chunk, result.review);
  assert.deepEqual(out.review.map(r => [r.kind, r.evidenceId, r.sourceNos]), [
    ['tasks', 'b', [1]], ['decisions', 'b', [2]], ['events', 'b', [3]], ['tasks', 'b', [4]], ['commitments', 'b', [5]],
  ]);
  const dir = await mkdtemp(join(tmpdir(), 'wx-orphan-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal((await persistWechatReviewQueue(dir, out.review)).added, 5);
  assert.equal((await listPendingWechatReviews(dir)).length, 5);
});

test('已锚定的任务不再按同一行重复待核，缺失的其他行仍需核实', async () => {
  const chunk = [dm('a', ['我: 我需要续费会员', '我: 我需要给孩子交学费'])];
  const task = { evidenceId: 'a', sourceNos: [1], sourceTimestamp: at, actionQuote: '续费会员' };
  const result = await run(chunk, ['待办', '待办'], { tasks: [task] });
  assert.equal(result.batch.tasks.length, 1);
  assert.deepEqual(result.review.map(r => r.sourceNos), [[2]]);
});

test('模型单独的行动标签不能替代证据、本人发言或私聊来源', async () => {
  const chunk = [dm('a', ['甲: 我决定去旅行', '我: 我还没决定去旅行', '我: 他说明天要买书',
    '我: “我决定去旅行”', '我: 我答应你明天送客户资料', '我: 我需要休息', '我: 好的',
    '我: 我决定去旅行']), { ...dm('b', ['我: 我决定去旅行']), isGroup: true }];
  const result = await run(chunk, ['决定', '决定', '待办', '决定', '承诺', '待办', '活动', '活动', '决定']);
  assert.equal(result.ok, true);
  assert.deepEqual(result.review, []);
});
