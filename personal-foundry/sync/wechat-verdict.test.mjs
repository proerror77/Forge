import assert from 'node:assert/strict';
import test from 'node:test';
import { extractPersonalChunk, summarizeWechatEvidence, validateWechatExtraction } from './sync-personal-life.mjs';

const stamp = '2026-12-13T16:00:00+08:00';
const segment = (id, texts) => ({
  kind: 'wechat_thread', _evidenceId: id, _interactionId: 'i' + id, _contactIdentityId: 'c' + id,
  transcript: texts.map(text => `[${stamp}] 我: ${text}`).join('\n'),
});

async function replay(chunk, labels, extra = {}) {
  const proposal = {
    people: [], tasks: [], events: [], decisions: [], preferences: [], commitments: [], matters: [],
    audit: labels.map((label, i) => [i + 1, label, '摘要']), ...extra,
  };
  const checked = validateWechatExtraction(proposal, chunk);
  const report = await extractPersonalChunk({}, chunk, {}, async (_, __, receipt) => {
    receipt({ id: 'fixture' });
    return proposal;
  });
  assert.equal(report.ok, true);
  assert.deepEqual(report.batch, checked.batch);
  assert.deepEqual(report.held, checked.held);
  assert.deepEqual(report.peerAnchors, checked.peerAnchors);
  assert.deepEqual(report.auditRows.map(r => r.rawCategory), labels);
  for (const [i, r] of report.auditRows.entries()) {
    if (r.reason === 'grounded_action') assert.deepEqual(r, checked.auditRows[i]);
    else {
      assert.equal(r.checkedCategory, checked.auditRows[i].category);
      assert.equal(r.checkedReason, checked.auditRows[i].reason);
    }
  }
  return report;
}

test('reporting stays local to the utterance across model disagreement and six segments', async () => {
  const examples = [
    ['真的很舒服', '闲聊'], ['你也这样想吗？', '闲聊'], ['太好了', '闲聊'],
    ['请把你的航班号给我', '不确定'], ['晚上去车站接他吗？', '不确定'],
    ['合同还得签', '不确定'], ['[已遮盖]', '不确定'], ['我最近去了一个展览', '事实'],
    ['我最近到家了', '事实'], ['最近头痛', '事实'], ['我一直喜欢绿茶', '偏好'],
  ];
  const texts = examples.map(([text]) => text);
  const expected = examples.map(([, category]) => category);
  for (const size of [1, 6]) {
    const chunk = Array.from({ length: size }, (_, i) => segment('e' + i, texts));
    for (const label of ['事实', '闲聊', '不确定', '偏好', '活动']) {
      const result = await replay(chunk, Array(size * texts.length).fill(label));
      for (const item of summarizeWechatEvidence(chunk, result)) {
        assert.deepEqual(item.rows.map(r => r.category), expected);
        assert.ok(item.rows.every(r => r.rawCategory === label && r.checkedCategory));
      }
      assert.deepEqual(result.batch.events, []);
    }
  }
});

test('a validated action remains authoritative, a speculative action cannot borrow its evidence', async () => {
  const chunk = [segment('e', ['送回书本', '什么时候还？'])];
  const task = { evidenceId: 'e', sourceNos: [1], sourceTimestamp: stamp, actionQuote: '送回书本' };
  const result = await replay(chunk, ['待办', '待办'], { tasks: [task] });
  assert.equal(result.batch.tasks.length, 1);
  assert.deepEqual(result.auditRows.map(r => r.category), ['待办', '不确定']);
  assert.equal(result.auditRows[0].reason, 'grounded_action');
});

test('unknown predicates retain checked context rather than becoming small talk', async () => {
  const chunk = [segment('e', ['湖面结冰', '玻璃磨砂', '窗帘浅灰', '乐谱装订', '陌生符号'])];
  const result = await replay(chunk, ['事实', '不确定', '偏好', '闲聊', '活动']);
  assert.deepEqual(result.auditRows.map(r => r.category),
    ['事实', '不确定', '偏好', '闲聊', '不确定']);
  assert.ok(result.auditRows.every(r => r.reason === 'checked_fallback'));
  assert.deepEqual(result.batch.events, []);
});

test('explanatory answers and reported changes survive reaction punctuation', async () => {
  const chunk = [segment('e', ['什么是潮汐？海面周期性升降是潮汐现象。', '他已经出发了，哈哈', '挺漂亮', '你看哪种方便？'])];
  const result = await replay(chunk, ['闲聊', '闲聊', '事实', '事实']);
  assert.deepEqual(result.auditRows.map(r => r.category), ['事实', '事实', '闲聊', '不确定']);
});
