import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  extractPersonalChunk, appendSyncChunkReview, persistNewWechatReviews,
  PALANTIR_EXTRACTION_PROMPT, WECHAT_OMISSION_PROMPT,
} from './sync-personal-life.mjs';
import { listPendingWechatReviews } from './wechat-action-review.mjs';

const at = '2026-05-01T08:30:00+08:00';
const dm = (id, ...lines) => ({
  kind: 'wechat_thread', isGroup: false, title: '甲', _evidenceId: id,
  _interactionId: 'private-day', _contactIdentityId: 'private-cid',
  transcript: lines.map(text => '[' + at + '] ' + text).join('\n'),
});
const primary = n => ({
  people: [], preferences: [], matters: [], decisions: [], commitments: [], events: [], tasks: [],
  audit: Array.from({ length: n }, (_, i) => [i + 1, '事实', '模型摘要']),
});
const fixture = (chunk, review, data = primary(chunk.flatMap(o => o.transcript.split('\n')).length)) =>
  extractPersonalChunk({}, chunk, {}, async (_, __, record) => {
    record({ id: 'first' });
    return data;
  }, typeof review === 'function' ? review : async (_, __, record) => {
    record({ id: 'second' });
    return { review };
  });
const visit = { kind: 'events', cue: 'appointment', evidenceId: 'b', n: 1, quote: '你在家吗,我一会过去看你' };
const source = dm('b', '甲: ' + visit.quote);
const group = { ...dm('a', '我: 群消息'), isGroup: true };

test('真实提取入口自动二审，仅传单聊局部行，不泄露主模型输出、召回或群聊', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const { messages } = JSON.parse(options.body);
    requests.push(messages);
    const data = requests.length === 1 ? primary(2) : { review: [visit, visit] };
    return { ok: true, json: async () => ({
      id: String(requests.length), choices: [{ message: { content: JSON.stringify(data) } }],
    }) };
  });
  const chunk = [group, source];
  const got = await extractPersonalChunk({ privateRecall: '不传给二审' }, chunk, { baseUrl: 'https://example.invalid' });
  assert.equal(got.ok, true);
  assert.deepEqual(requests.map(m => m[0].content), [PALANTIR_EXTRACTION_PROMPT, WECHAT_OMISSION_PROMPT]);
  assert.deepEqual(JSON.parse(requests[1][1].content), [
    { evidenceId: 'b', lines: [{ n: 1, speaker: 'peer', text: visit.quote }] },
  ]);
  assert.equal(got.omissionReview, 1);
  assert.deepEqual(got.review[0].sourceNos, [2]);
  assert.ok(Object.values(got.batch).every(a => !a.length));
  const extraction = { review: [] };
  appendSyncChunkReview(extraction, chunk, got);
  const dir = await mkdtemp(join(tmpdir(), 'wx-independent-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await persistNewWechatReviews(dir, extraction);
  const pending = await listPendingWechatReviews(dir);
  assert.deepEqual(pending[0].sourceNos, [1]);
  assert.doesNotMatch(JSON.stringify(pending), /在家|模型摘要|private-/);
});

test('缺独立回执、跨段引用、错误引文或异常不确认批次，不丢已校验线索', async () => {
  const chunk = [dm('a', '我: 我等一下要去游泳'), source];
  for (const bad of [
    async () => ({ review: [visit] }),
    async (_, __, record) => { record({ id: 'first' }); return { review: [visit] }; },
    async () => { throw new Error('offline'); },
    null, [{ ...visit, cue: 'request' }], [{ ...visit, evidenceId: 'a' }], [{ ...visit, n: '1' }], [{ ...visit, quote: '编造' }],
  ]) {
    const got = await fixture(chunk, bad);
    assert.equal(got.ok, false);
    assert.deepEqual(got.confirmed, []);
    assert.equal(got.batch, null);
    const extraction = { review: [] };
    appendSyncChunkReview(extraction, chunk, got);
    assert.deepEqual(extraction.review.map(r => r.reason), ['activity_without_time']);
  }
});

test('不接受第三方、工作、撤销、已完成活动，不能把对方的独自行动归给本人', async () => {
  const texts = ['她说明天过去看你', '客户明天一起过来', '取消明天来访', '我们昨天已经见面了', '我明天去旅行', '好的'];
  const got = await fixture([dm('b', ...texts.map(s => '甲: ' + s))],
    texts.map((quote, i) => ({ ...visit, quote, n: i + 1 })));
  assert.deepEqual(got.review, []);
  const mismatch = await fixture([group, dm('c', '乙: 来访')], async () => assert.fail('不可发送'));
  assert.deepEqual(mismatch.review, []);
});

test('服务预约与估计时段、对方求助和待安排配置只增加核实指针', async () => {
  const lines = ['我: 今天店里有空吗', '我: 可能下午三点左右', '甲: 你能帮忙修车吗', '我: 改天配置一下'];
  const review = lines.map((text, i) => ({ ...visit, n: i + 1, quote: text.slice(3),
    ...(i > 1 && { kind: 'tasks', cue: i === 2 ? 'request' : 'obligation' }) }));
  const got = await fixture([dm('b', ...lines)], review);
  assert.deepEqual(got.review.map(r => [r.kind, r.sourceNos]), [
    ['events', [1]], ['events', [2]], ['tasks', [3]], ['tasks', [4]],
  ]);
});

test('已通过任务核验的原文行不重复入队', async () => {
  const text = '我需要给孩子交学费';
  const data = { ...primary(1), audit: [[1, '待办', '缴费']],
    tasks: [{ evidenceId: 'b', sourceNos: [1], sourceTimestamp: at, actionQuote: '交学费' }] };
  const got = await fixture([dm('b', '我: ' + text)],
    [{ ...visit, quote: text, kind: 'tasks', cue: 'obligation' }], data);
  assert.equal(got.batch.tasks.length, 1);
  assert.deepEqual(got.review, []);
});

test('对方补充求助时段不重复记为活动，单独来访邀请仍可待核', async () => {
  const request = '麻烦你帮我搬一下箱子';
  for (const [text, extra] of [['上午十点过来可以', 0], ['上午10点过来可以', 0], ['你上午10点过来可以', 0], ['上午10点你过来可以', 0], ['明天我到你家看你', 1]]) {
    const got = await fixture([dm('b', '甲: ' + request, '甲: ' + text)], [
      { ...visit, n: 2, quote: text },
      { ...visit, kind: 'tasks', cue: 'request', quote: request },
    ]);
    assert.deepEqual(got.review.filter(r => r.kind === 'events').map(r => r.sourceNos), extra ? [[2]] : []);
    assert.ok(got.review.some(r => r.kind === 'tasks' && r.sourceNos.includes(1)));
  }
});

test('对方个人出行、工作、转述、撤销和无关问句不能支持本人的时段', async () => {
  for (const quote of ['明天公司的会议几点', '不用过来见面了', '我明天过去看妈妈', '朋友说要你明天来访',
    '明天过去', '今天几点', '他说你明天过来看我']) {
    const got = await fixture([dm('b', '甲: ' + quote, '我: 下午三点')],
      [{ ...visit, quote }, { ...visit, n: 2, quote: '下午三点' }]);
    assert.deepEqual(got.review, [], quote);
  }
});

test('义务需要可执行对象，否定、转述和工作不成为决定或任务', async () => {
  for (const [kind, cue, quote] of [
    ['tasks', 'obligation', '我需要休息'], ['tasks', 'obligation', '我不需要买票'],
    ['tasks', 'obligation', '我需要给客户寄东西'], ['decisions', 'choice', '我决定不买票了'],
    ['decisions', 'choice', '我决定放弃这次出行'], ['decisions', 'choice', '我决定不再参加'],
  ]) {
    const got = await fixture([dm('b', '我: ' + quote)], [{ ...visit, quote, kind, cue }]);
    assert.deepEqual(got.review, [], quote);
  }
  const quote = '我需要给孩子交学费';
  const got = await fixture([dm('b', '我: ' + quote)], [{ ...visit, quote, kind: 'tasks', cue: 'obligation' }]);
  assert.equal(got.review[0].kind, 'tasks');
});

test('回执标识不能通过增加空白字符冒充独立请求', async () => {
  const got = await fixture([source], async (_, __, record) => {
    record({ id: ' first ' });
    return { review: [visit] };
  });
  assert.equal(got.ok, false);
  assert.deepEqual(got.confirmed, []);
  assert.equal(got.held.at(-1).reason, 'missing_omission_receipt');
});
