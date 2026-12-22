import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  extractPersonalChunk, appendSyncChunkReview, persistNewWechatReviews, resolveLlmConfig,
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

test('真实提取入口自动二审，仅传单聊局部行，不泄露主模型输出、召回或群聊，且二审优先使用 omissionModel', async t => {
  const requests = [];
  const models = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const { messages, model } = JSON.parse(options.body);
    requests.push(messages);
    models.push(model);
    const data = requests.length === 1 ? primary(2) : { review: [visit, visit] };
    return { ok: true, json: async () => ({
      id: String(requests.length), choices: [{ message: { content: JSON.stringify(data) } }],
    }) };
  });
  const chunk = [group, source];
  const got = await extractPersonalChunk(
    { privateRecall: '不传给二审' },
    chunk,
    { baseUrl: 'https://example.invalid', model: 'deepseek-flash', omissionModel: 'deepseek-chat' },
  );
  assert.equal(got.ok, true);
  assert.deepEqual(models, ['deepseek-flash', 'deepseek-chat']);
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

test('义务需要可执行对象，未决、反悔、转述和工作不成为决定或任务；明确的本人停做决定允许入队', async () => {
  for (const [kind, cue, quote] of [
    ['tasks', 'obligation', '我需要休息'], ['tasks', 'obligation', '我不需要买票'],
    ['tasks', 'obligation', "I don't need to renew my passport"],
    ['commitments', 'promise', "I won't send you the book"],
    ['commitments', 'promise', '我没有答应给你寄书'],
    ['tasks', 'obligation', '我需要给客户寄东西'], ['decisions', 'choice', '我还没决定买不买票'],
    ['decisions', 'choice', '我决定去旅行但后来取消了'], ['decisions', 'choice', '我决定采用方案甲,但我已经放弃了'],
    ['decisions', 'choice', '我决定采用方案甲,但现在不想用了'], ['decisions', 'choice', '我决定和客户签合同'],
  ]) {
    const got = await fixture([dm('b', '我: ' + quote)], [{ ...visit, quote, kind, cue }]);
    assert.deepEqual(got.review, [], quote);
  }
  for (const quote of ['哦,我决定不买票了', '我决定放弃这次出行', '我决定不再参加']) {
    const got = await fixture([dm('b', '我: ' + quote)], [{ ...visit, quote, kind: 'decisions', cue: 'choice' }]);
    assert.equal(got.review.length, 1, quote);
    assert.equal(got.review[0].kind, 'decisions');
  }
  const quote = '我需要给孩子交学费';
  const got = await fixture([dm('b', '我: ' + quote)], [{ ...visit, quote, kind: 'tasks', cue: 'obligation' }]);
  assert.equal(got.review[0].kind, 'tasks');
});

test('二审保留口语承诺与将来启动计划，拦截同段后续撤回的求助，并支持已核验单聊联系人绑定与多气泡活动待核', async () => {
  // 1. Spoken Chinese commitments + existential "有没有" not treated as negation
  for (const quote of ['那我寄给你。', '我等下给你确认时间', '忙完我跟你说', '我这两天再查查看有没有备件']) {
    const got = await fixture([dm('b', '我: ' + quote)], [{ ...visit, quote, kind: 'commitments', cue: 'promise' }]);
    assert.equal(got.review.length, 1, quote);
    assert.equal(got.review[0].kind, 'commitments');
  }
  // 2. Standalone or same-subject withdrawal drops the candidate, while an unrelated
  //    later cancellation in the same DM preserves the earlier pending request.
  const withdrawn = await fixture(
    [dm('b', '甲: 要不周末一起去郊外', '甲: 你帮我叫辆车', '我: 我先看看天气情况', '甲: 算了不用了')],
    [{ ...visit, n: 2, quote: '你帮我叫辆车', kind: 'tasks', cue: 'request' }],
  );
  assert.deepEqual(withdrawn.review, []);

  const sameSubjectWithdrawn = await fixture(
    [dm('b', '甲: 明天帮我带一下书', '甲: 明天的书不用带了')],
    [{ ...visit, n: 1, quote: '明天帮我带一下书', kind: 'tasks', cue: 'request' }],
  );
  assert.deepEqual(sameSubjectWithdrawn.review, []);

  for (const unrelated of ['另外今晚的聚餐我不去了', '今晚的聚餐我不去了']) {
    const preserved = await fixture(
      [dm('b', '甲: 明天帮我带一下书', '甲: ' + unrelated)],
      [{ ...visit, n: 1, quote: '明天帮我带一下书', kind: 'tasks', cue: 'request' }],
    );
    assert.equal(preserved.review.length, 1, unrelated);
    assert.equal(preserved.review[0].kind, 'tasks');
    assert.deepEqual(preserved.review[0].sourceNos, [1]);
  }

  const shiftedThenCancelled = await fixture(
    [dm('b', '甲: 明天帮我带一下书', '甲: 另外今晚的聚餐换个地方吧', '甲: 算了不用了')],
    [{ ...visit, n: 1, quote: '明天帮我带一下书', kind: 'tasks', cue: 'request' }],
  );
  assert.equal(shiftedThenCancelled.review.length, 1);
  assert.deepEqual(shiftedThenCancelled.review[0].sourceNos, [1]);

  const shiftedThenExplicitSame = await fixture(
    [dm('b', '甲: 明天帮我带一下书', '甲: 另外今晚的聚餐换个地方吧', '甲: 对了明天的书也不用带了')],
    [{ ...visit, n: 1, quote: '明天帮我带一下书', kind: 'tasks', cue: 'request' }],
  );
  assert.deepEqual(shiftedThenExplicitSame.review, []);
  // 3. Verified 1:1 DM allows commitment peer binding even when peer only sent a brief reply
  const dmChunk = [dm('b', '甲: 好的', '我: 那我寄给你。')];
  const bound = await fixture(dmChunk, [], {
    ...primary(2),
    audit: [[1, '闲聊', '简短回应'], [2, '承诺', '寄给对方']],
    people: [{ key: 'peer1', contactIdentityId: 'private-cid', sourceNos: [1] }],
    commitments: [{ key: 'c1', direction: 'by_self', counterpartyPersonKey: 'peer1', evidenceId: 'b', sourceNos: [2] }],
  });
  assert.equal(bound.batch.commitments.length, 1);
  assert.equal(bound.batch.people.length, 0);
  // 4. Held multi-bubble Pass-1 event proposal safely routes to private review queue (never batch)
  const multi = await fixture(
    [dm('b', '我: 可以帮我约一节游泳课吗', '甲: 今天晚上的那节吗', '我: 是的', '甲: 好的')],
    [],
    {
      ...primary(4),
      audit: [[1, '待办', '请代订'], [2, '不确定', '问时段'], [3, '活动', '确认上课'], [4, '承诺', '应允']],
      events: [{ key: 'e1', operation: 'schedule', evidenceId: 'b', sourceNos: [3, 4] }],
    },
  );
  assert.equal(multi.batch.events.length, 0);
  assert.ok(multi.review.some(r => r.kind === 'events' && r.sourceNos.includes(3)));

  // 4b. Conditional / hypothetical Pass-1 proposals and peer-solo acknowledgments
  //     must never be rescued into the private review queue.
  const condCommit = await fixture(
    [dm('b', '我: 如果你需要，我明天会给你寄两本书')],
    [],
    {
      ...primary(1),
      audit: [[1, '承诺', '条件寄书']],
      commitments: [{ key: 'c1', direction: 'by_self', evidenceId: 'b', sourceNos: [1] }],
    },
  );
  assert.deepEqual(condCommit.review, []);

  const condDecision = await fixture(
    [dm('b', '我: 如果明天不下雨的话，我决定去爬山')],
    [],
    {
      ...primary(1),
      audit: [[1, '决定', '条件爬山']],
      decisions: [{ key: 'd1', evidenceId: 'b', sourceNos: [1] }],
    },
  );
  assert.deepEqual(condDecision.review, []);

  const condEvent = await fixture(
    [dm('b', '我: 要是明晚有空的话，我们一起去打球')],
    [],
    {
      ...primary(1),
      audit: [[1, '活动', '条件打球']],
      events: [{ key: 'e1', operation: 'schedule', evidenceId: 'b', sourceNos: [1] }],
    },
  );
  assert.deepEqual(condEvent.review, []);

  const peerSoloAck = await fixture(
    [dm('b', '甲: 明天下午我去打球', '我: 好的')],
    [],
    {
      ...primary(2),
      audit: [[1, '事实', '对方行程'], [2, '闲聊', '简短回应']],
      events: [{ key: 'e1', operation: 'schedule', evidenceId: 'b', sourceNos: [1, 2] }],
    },
  );
  assert.deepEqual(peerSoloAck.review, []);

  // 4c. Withdrawal included inside sourceNos of a Pass-1 proposal must still
  //     cancel rescue when checking lines after the selected anchor.
  const withdrawnInSourceNos = await fixture(
    [dm('b', '甲: 你明天下午来我家打球', '我: 好的', '甲: 算了不用了')],
    [],
    {
      ...primary(3),
      audit: [[1, '事实', '邀约'], [2, '闲聊', '同意'], [3, '事实', '撤回']],
      events: [{ key: 'e1', operation: 'schedule', evidenceId: 'b', sourceNos: [1, 2, 3] }],
    },
  );
  assert.deepEqual(withdrawnInSourceNos.review, []);

  const withdrawnCommitInSourceNos = await fixture(
    [dm('b', '我: 那我寄给你。', '甲: 算了不用了')],
    [],
    {
      ...primary(2),
      audit: [[1, '事实', '承诺'], [2, '事实', '撤回']],
      commitments: [{ key: 'c1', direction: 'by_self', evidenceId: 'b', sourceNos: [1, 2] }],
    },
  );
  assert.deepEqual(withdrawnCommitInSourceNos.review, []);
  // 5. Structural-only second pass accepts unseen everyday Chinese without verb whitelists,
  //    accepts just-booked future events ("刚刚约了..."), and rejects conditional/laughter banter.
  const plan = await fixture(
    [dm('b', '我: 以后我要开始训练了')],
    [{ ...visit, n: 1, quote: '以后我要开始训练了', kind: 'decisions', cue: 'choice' }],
  );
  assert.equal(plan.review.length, 1);
  assert.equal(plan.review[0].kind, 'decisions');

  const unseen = await fixture(
    [dm('b',
      '我: 明天顺手把发票塞进你信箱',
      '我: 我刚刚约了下午三点去洗牙',
      '甲: 如果有空的话周末顺便来玩',
      '我: 哈哈哈笑死我了明天一定去',
    )],
    [
      { ...visit, n: 1, quote: '明天顺手把发票塞进你信箱', kind: 'commitments', cue: 'promise' },
      { ...visit, n: 2, quote: '我刚刚约了下午三点去洗牙', kind: 'events', cue: 'appointment' },
      { ...visit, n: 3, quote: '如果有空的话周末顺便来玩', kind: 'events', cue: 'appointment' },
      { ...visit, n: 4, quote: '哈哈哈笑死我了明天一定去', kind: 'commitments', cue: 'promise' },
    ],
  );
  assert.deepEqual(unseen.review.map(r => [r.kind, r.sourceNos]), [
    ['commitments', [1]],
    ['events', [2]],
  ]);
});

test('resolveLlmConfig 在支持列表含 deepseek-chat 时为二审自动启用 deepseek-chat', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wx-llm-cfg-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const saved = {
    MDN_AIP_MODEL: process.env.MDN_AIP_MODEL,
    MDN_AIP_SUPPORTED_MODELS: process.env.MDN_AIP_SUPPORTED_MODELS,
    MDN_WECHAT_OMISSION_MODEL: process.env.MDN_WECHAT_OMISSION_MODEL,
  };
  delete process.env.MDN_AIP_MODEL;
  delete process.env.MDN_AIP_SUPPORTED_MODELS;
  delete process.env.MDN_WECHAT_OMISSION_MODEL;
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  await writeFile(join(dir, 'env'), 'MDN_AIP_MODEL=deepseek-flash\nMDN_AIP_SUPPORTED_MODELS=deepseek-flash,deepseek-chat\n');
  const cfg = resolveLlmConfig(dir);
  assert.equal(cfg.model, 'deepseek-flash');
  assert.equal(cfg.omissionModel, 'deepseek-chat');

  await writeFile(join(dir, 'env'), 'MDN_AIP_MODEL=deepseek-flash\nMDN_AIP_SUPPORTED_MODELS=deepseek-flash\n');
  assert.equal(resolveLlmConfig(dir).omissionModel, 'deepseek-flash');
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
