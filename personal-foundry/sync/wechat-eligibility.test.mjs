import assert from 'node:assert/strict';
import test from 'node:test';
import { extractPersonalChunk, summarizeWechatEvidence } from './sync-personal-life.mjs';

const at = '[2026-05-01T08:30:00+08:00] ';
const dm = (id, ...lines) => ({
  _evidenceId: id, title: '甲', kind: 'wechat_thread', isGroup: false,
  _interactionId: 'i', _contactIdentityId: 'c', transcript: lines.join('\n'),
});
async function run(chunk) {
  const calls = [];
  const result = await extractPersonalChunk({}, chunk, {}, async (_, __, receipt) => {
    receipt({ id: 'first' });
    return { people: [], preferences: [], matters: [], decisions: [], commitments: [], events: [], tasks: [],
      audit: chunk.flatMap(o => o.transcript.split('\n')).map((_, i) => [i + 1, '事实', '说明']) };
  }, async (segments, _, receipt) => {
    calls.push(segments);
    receipt({ id: 'second' });
    return { review: [] };
  });
  return { result, calls, summaries: summarizeWechatEvidence(chunk, result) };
}

test('明确分享内容获首审确认并保留二审零覆盖回执，不伪造二审调用', async () => {
  const o = dm('a', at + '甲: 标题\u0008引用正文', at + '我: https://example.invalid', at + '我: > 引文');
  const { result, calls, summaries } = await run([o]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.confirmed, ['a']);
  assert.deepEqual(calls, []);
  assert.deepEqual(summaries[0].omissionCoverage, { examined: 0, excluded: 3 });
  assert.doesNotMatch(JSON.stringify(summaries), /标题|引用正文|引文|example/);
});

test('混合批逐段记录范围、撤回和分享，保留局部行号与正常原文', async () => {
  const group = { ...dm('g', '非单聊'), isGroup: true };
  const chunk = [group, dm('a', at + '甲: 麻烦你帮我寄个包裹', at + '甲: 算了'),
    dm('b', at + '我: 图文\u0008链接', at + '我: 我回来了\u0008')];
  const { calls, result, summaries } = await run(chunk);
  assert.deepEqual(result.confirmed, ['g', 'a', 'b']);
  assert.deepEqual(calls, [[
    { evidenceId: 'a', lines: [{ n: 2, speaker: 'peer', text: '算了' }] },
    { evidenceId: 'b', lines: [{ n: 2, speaker: 'self', text: '我回来了' }] },
  ]]);
  assert.deepEqual(summaries.map(s => s.omissionCoverage), [
    { examined: 0, excluded: 1 }, { examined: 1, excluded: 1 }, { examined: 1, excluded: 1 },
  ]);
});

test('单聊无法解析或发言人冲突，整批留待重试且不返回二审覆盖', async () => {
  for (const bad of ['[invalidZ] 我: 在家', at + '甲:   ', '坏行', at + '乙: 我在家',
    at + '乙: 主题\u0008正文', at + '我: \u0008']) {
    const { result, calls, summaries } = await run([dm('a', at + '我: 在家'), dm('b', at + '甲: 你好', bad)]);
    assert.equal(result.ok, false);
    assert.equal(result.batch, null);
    assert.deepEqual(result.confirmed, []);
    assert.equal(result.held.at(-1).reason, 'invalid_omission_input');
    assert.deepEqual(calls, []);
    assert.deepEqual(summaries, []);
    assert.equal(result.omissionCoverage, undefined);
  }
});
