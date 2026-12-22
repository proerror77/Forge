import assert from 'node:assert/strict';
import test from 'node:test';
import {
  chunkPersonalObservations, buildWechatExtractionPayload, validateWechatExtraction,
  extractPersonalChunk, createBatchReferences, bindPersistedInteractionContexts,
} from './sync-personal-life.mjs';
import { confirmedWindow } from './wechat-window.mjs';

const at = '2026-12-18T10:30:00+08:00';
const first = {
  kind: 'wechat_thread', _contactIdentityId: 'c', _evidenceId: 'e1', _interactionId: 'i',
  transcript: `[${at}] 我: 送回书本\n[${at}] 甲: 好的\n[${at}] 甲: 可能再约`,
};
const second = { ...first, _evidenceId: 'e2', transcript: `[${at}] 我: 已定明天跑步` };
const observations = [first, second];
const cited = { sourceNos: [1], evidenceId: 'e1' };
const task = { ...cited, actionQuote: '送回书本', sourceTimestamp: at };
const event = { sourceNos: [4], evidenceId: 'e2' };
function good() {
  return {
    audit: [[1, '待办', '还书'], [2, '闲聊', '回应'], [3, '不确定', '再约'], [4, '活动', '跑步']],
    people: [], preferences: [], matters: [], decisions: [], commitments: [], events: [event], tasks: [task],
  };
}

test('numbering is request-local, keeps the source unchanged and separates Gmail', async () => {
  const email = { kind: 'gmail_thread', transcript: 'email' };
  const chunks = chunkPersonalObservations([...Array(6).fill(first), second, email]);
  assert.deepEqual(chunks.map(c => c.length), [6, 1, 1]);
  const payload = buildWechatExtractionPayload({ existingPeople: [] }, observations);
  assert.match(payload.context.audit, /sourceNos/);
  assert.deepEqual(payload.context.existingPeople, []);
  assert.ok(payload.observations[0].transcript.startsWith('#1 ['));
  assert.equal(payload.observations[1].transcript, '#4 ' + second.transcript);
  assert.ok(first.transcript.startsWith('['));
  const mail = await extractPersonalChunk({}, [email], {}, async input => {
    assert.deepEqual(input, { context: {}, observations: [email] });
    return { tasks: [] };
  });
  assert.deepEqual(mail.batch.tasks, []);
  assert.deepEqual(mail.confirmed, []);
});

test('no success by tasks array alone or by malformed, incomplete or reordered audits', () => {
  const a = good().audit;
  for (const audit of [undefined, a.slice(0, 3), [...a].reverse(), [...a, a[3]],
    [[1, 'unknown', 'text'], ...a.slice(1)], [[1, '事实', ' '], ...a.slice(1)],
    [[1, '事实', 'text', 'extra'], ...a.slice(1)], [a[0], a[0], ...a.slice(2)]]) {
    assert.equal(validateWechatExtraction({ ...good(), audit }, observations).batch, null);
  }
  for (const input of [{ tasks: [] }, { ...good(), preferences: null }, { ...good(), people: [null] }]) {
    assert.equal(validateWechatExtraction(input, observations).ok, false);
  }
  assert.equal(validateWechatExtraction(good(), [first, first]).ok, false);
});

test('same-day segments sharing an Interaction still require their own source lines and Evidence', () => {
  for (const sourceNos of [null, [], [1, 4], [1, 1], ['1'], [1.5], [0], [5], [4], [1, 2], [1, 3]]) {
    const checked = validateWechatExtraction({ ...good(), tasks: [{ ...task, sourceNos }] }, observations);
    assert.equal(checked.ok, true);
    assert.deepEqual(checked.batch.tasks, []);
    assert.deepEqual(checked.batch.events, [event]);
    assert.equal(checked.held.length, 1);
  }
  for (const changes of [{ sourceTimestamp: 'elsewhere' }, { actionQuote: '我' }, { evidenceId: 'e2' }]) {
    const row = { ...task, ...changes };
    assert.equal(validateWechatExtraction({ ...good(), tasks: [row] }, observations).batch.tasks.length, 0);
  }
  const r = good();
  r.audit[0][1] = '事实';
  assert.equal(validateWechatExtraction(r, observations).held[0].reason, 'wrong_action_class');
  assert.deepEqual(validateWechatExtraction(good(), observations).batch.tasks, [task]);
});

test('hold weak, missing and foreign sources across object types, including nested relationships', () => {
  const data = {
    ...good(),
    people: [
      { contactIdentityId: 'c', sourceNos: [1], relationships: [event, cited, { ...cited, sourceNos: [3] }] },
      { contactIdentityId: 'other', sourceNos: [1], relationships: [cited] },
      { contactIdentityId: 'c', relationships: [cited] },
    ],
    preferences: [cited, { ...cited, evidenceId: 'foreign' }],
    matters: [{ interactionIds: ['i'] }, { sourceNos: [1], interactionIds: ['i', 'foreign'] },
      { sourceNos: [1], interactionIds: ['i'] }],
    events: [event, { sourceNos: [4] }, { ...event, sourceNos: [4, 2] }],
    decisions: [cited], commitments: [{ ...cited, sourceNos: [3] }],
  };
  const { batch, held } = validateWechatExtraction(data, observations);
  assert.equal(batch.people.length, 1);
  assert.deepEqual(batch.people[0].relationships, []);
  assert.equal(data.people[0].relationships.length, 3);
  assert.deepEqual(batch.preferences, []);
  assert.deepEqual(batch.matters, []);
  assert.deepEqual(batch.events, [event]);
  assert.deepEqual(batch.decisions, []);
  assert.deepEqual(batch.commitments, []);
  assert.equal(held.length, 14);
});

test('missing provider receipt or partial extraction cannot advance the message checkpoint', async () => {
  const wechat = { checkpoint: { owner: 'test', seen: {} },
    threads: observations.map(o => ({ ...o, messageKeys: [[o._evidenceId, 9]] })) };
  const run = async (result, receipt) => {
    const chunk = await extractPersonalChunk({}, observations, {}, async (_, __, record) => {
      if (receipt) record(receipt);
      return result;
    });
    return confirmedWindow(wechat, new Set(chunk.confirmed), new Set(['e1', 'e2']), new Set(['i'])).seen;
  };
  assert.deepEqual(await run(good(), null), {});
  assert.deepEqual(await run(good(), { id: '' }), {});
  assert.deepEqual(await run({ tasks: [] }, { id: 'provider-id' }), {});
  for (const change of [{ evidenceId: 'e2' }, { sourceNos: [1, 4] }, { sourceNos: [] }]) {
    const misplaced = { ...good(), tasks: [{ ...task, ...change }] };
    assert.deepEqual(await run(misplaced, { id: 'provider-id' }), {});
    const rejected = await extractPersonalChunk({}, observations, {}, async (_, __, record) => {
      record({ id: 'provider-id' });
      return misplaced;
    });
    assert.equal(rejected.batch, null);
    assert.equal(rejected.ok, false);
    assert.equal(rejected.declarations, undefined);
  }
  assert.deepEqual(await run(good(), { id: 'provider-id' }), { e1: 9, e2: 9 });
});

test('held aliases cannot resolve through stable recall keys', async () => {
  const result = { ...good(), matters: [{ key: 'held', interactionIds: ['i'] }] };
  const { declarations, batch } = await extractPersonalChunk({}, observations, {}, async (_, __, record) => {
    record({ id: 'valid-id' });
    return result;
  });
  assert.deepEqual(batch.matters, []);
  const refs = createBatchReferences(declarations, { matters: new Map([['held', { id: 'unrelated' }]]) });
  assert.equal(refs.matters.resolve('held'), undefined);
});

test('a Gmail batch cannot reuse an out-of-scope WeChat source or bypass numbering through a mixed chunk', async () => {
  const mail = { kind: 'gmail_thread', _evidenceId: 'mail', _interactionId: 'mail-inter' };
  await assert.rejects(extractPersonalChunk({}, [mail, first], {}, async () => ({})), /scope/);
  for (const foreign of [{ preferences: [cited] }, { people: [{ relationships: [cited] }] },
      { matters: [{ interactionIds: ['i'] }] }]) {
    const result = await extractPersonalChunk({}, [mail], {}, async () => foreign);
    assert.equal(result.batch, null);
  }
  const original = { preferences: [{ evidenceId: 'mail' }], matters: [{ interactionIds: ['mail-inter'] }] };
  const local = await extractPersonalChunk({}, [mail], {}, async () => original);
  assert.deepEqual(local.batch, original);
});

function verifyOne(kind, text, speaker, overrides = {}) {
  const label = { events: '活动', decisions: '决定', tasks: '待办', commitments: '承诺' }[kind];
  const proposed = { ...cited, ...(kind === 'tasks' ? { actionQuote: text, sourceTimestamp: at } : {}), ...overrides };
  const r = { ...good(), tasks: [], events: [], audit: [[1, label, '摘要']], [kind]: [proposed] };
  let transcript = `[${at}] ${speaker}: ${text}`;
  if (kind === 'commitments') {
    proposed.counterpartyPersonKey = 'peer';
    transcript += `\n[${at}] 甲: 文件清单在这里`;
    r.audit.push([2, '事实', '清单']);
    r.people.push({ key: 'peer', contactIdentityId: 'c', sourceNos: [2] });
  }
  return validateWechatExtraction(r, [{ ...first, transcript }], {
    existingActiveEvents: [
      { id: 'evt1', title: '游泳课', window: { startAt: at } },
      { id: 'evt2', title: '牙医复诊', window: { startAt: at } },
    ],
  });
}

test('prompt and row attribution keep each segment independent across six observations', () => {
  const six = Array.from({ length: 6 }, (_, i) => ({ ...first, _evidenceId: 'ev' + i }));
  const input = buildWechatExtractionPayload({}, six);
  assert.equal(input.context.auditCount, 18);
  assert.deepEqual(input.observations.map(o => o.sourceRange), [[1,3], [4,6], [7,9], [10,12], [13,15], [16,18]]);
  const raw = six.flatMap((_, i) => [[3*i+1, '待办', '还书'], [3*i+2, '承诺', '收到'], [3*i+3, '活动', '未定']]);
  const full = validateWechatExtraction({ ...good(), events: [], audit: raw, tasks: six.map((o, i) =>
    ({ ...task, evidenceId: o._evidenceId, sourceNos: [3*i+1] })) }, six);
  assert.equal(full.batch.tasks.length, 6);
  const single = validateWechatExtraction({ ...good(), events: [], audit: raw.slice(0, 3) }, [first]);
  assert.deepEqual(single.auditRows.map(r => r.category), ['待办', '闲聊', '不确定']);
  assert.deepEqual(full.auditRows.map(r => r.category), six.flatMap(() => single.auditRows.map(r => r.category)));
  assert.deepEqual(full.auditRows.map(r => r.rawCategory), raw.map(r => r[1]));
});

test('action-specific evidence gates preserve explicit first-person obligations and confirmed plans', () => {
  for (const [kind, text, speaker, props] of [
    ['decisions', '已经决定了采用方案甲', '我'],
    ['decisions', '我决定采用周六上午的小班游泳课，不再考虑其他课程。', '我'],
    ['decisions', '哦，我决定不去上课了', '我'],
    ['decisions', '哦，我现在决定放弃这次出行', '我'],
    ['decisions', 'I decided to use the evening class.', 'Sonic'],
    ['commitments', '我明天会把文件发给你', '我', { direction: 'by_self' }],
    ['commitments', '那我寄给你。', '我', { direction: 'by_self' }],
    ['commitments', '我给你寄过去', '我', { direction: 'by_self' }],
    ['commitments', '弄完我跟你说', '我', { direction: 'by_self' }],
    ['commitments', '我给你查，我还给你整理一份清单。', '我', { direction: 'by_self' }],
    ['commitments', '我这两天再查查看有没有备件', '我', { direction: 'by_self' }],
    ['commitments', 'I will send you the form tomorrow.', '甲', { direction: 'to_self' }],
    ['tasks', '我今天得去取药', '我'],
    ['tasks', 'I need to pick up the prescription', 'Sonic'],
    ['events', '已订好了明天的游泳课', '我'],
    ['events', 'We booked dinner tomorrow at 7pm.', '甲'],
    ['events', '我已取消2026-12-18 10:30 游泳课', '我', { operation: 'cancel', matchedExistingEventId: 'evt1' }],
    ['events', '2026-12-18 10:30 牙医复诊已改到2026-12-19 09:00至2026-12-19 10:00', '我',
      { operation: 'reschedule', matchedExistingEventId: 'evt2',
        startAt: '2026-12-19T09:00:00+08:00', endAt: '2026-12-19T10:00:00+08:00' }],
  ]) {
    const checked = verifyOne(kind, text, speaker, props);
    assert.equal(checked.batch[kind].length, 1, text);
    assert.equal(checked.auditRows[0].reason, 'grounded_action');
  }
});

test('requests, other speakers, completed work, tentative timing and unsupported decisions do not authorize actions', () => {
  for (const [kind, text, speaker, props] of [
    ['decisions', 'I decided to book a room', '甲'],
    ['decisions', '我还没决定去不去上课', '我'],
    ['decisions', '我决定去上课，但后来取消了', '我'],
    ['decisions', '我决定采用方案甲，但我已经放弃了', '我'],
    ['decisions', '我决定采用方案甲，但现在不想用了', '我'],
    ['decisions', '我决定采用方案甲，现在放弃了', '我'],
    ['decisions', '我决定采用方案甲。已经放弃了', '我'],
    ['decisions', '我也在慢慢改变', '我'],
    ['commitments', '你下次要提醒我', '我', { direction: 'by_self' }],
    ['commitments', '我给你寄了两本书', '我', { direction: 'by_self' }],
    ['commitments', '我给你寄过去了两本书', '我', { direction: 'by_self' }],
    ['commitments', '我把书寄给你了', '我', { direction: 'by_self' }],
    ['commitments', '我给你买了个礼物', '我', { direction: 'by_self' }],
    ['commitments', '我给你查过价格', '我', { direction: 'by_self' }],
    ['commitments', '上次我给你找那个资料', '我', { direction: 'by_self' }],
    ['commitments', '我妈明天给你寄两本书', '我', { direction: 'by_self' }],
    ['commitments', '我朋友等下给你发资料', '我', { direction: 'by_self' }],
    ['commitments', '我让同事明天帮你办', '我', { direction: 'by_self' }],
    ['commitments', '等下我妈跟你说', '我', { direction: 'by_self' }],
    ['commitments', '明天我妈给你寄两本书', '我', { direction: 'by_self' }],
    ['commitments', '我答应给你寄出证件', '甲', { direction: 'by_self' }],
    ['commitments', '下次我会帮你弄好', '我', { direction: 'by_self' }],
    ['tasks', 'I need to order more supplies', '甲'],
    ['tasks', '我今天得去取药吗？', '我'],
    ['tasks', '我等下再看看', '我'],
    ['tasks', '我需要你把地址发给我', '我'],
    ['tasks', '记得给我发详细地址', '我'],
    ['tasks', 'I need you to send the address', '我'],
    ['events', '你帮我确认明天的课', '我'],
    ['events', '请确认明天上课的时间', '我'],
    ['events', '请你取消明天的接机', '我', { operation: 'cancel', matchedExistingEventId: 'evt1' }],
    ['tasks', 'I need to file it but I already finished it.', '我'],
    ['events', 'I have dinner at 7pm', '甲'],
    ['events', '已订好了明天的课.pdf', '我'],
    ['events', '没有确认明天的课程', '我'],
    ['events', '我今天想去训练', '我'],
    ['events', '明天晚上应该约好七点上课', '我'],
    ['events', '约好今晚看电影', '我', { operation: 'cancel', matchedExistingEventId: 'evt1' }],
    ['events', '我取消明晚的课程', '我', { operation: 'cancel' }],
  ]) {
    const checked = verifyOne(kind, text, speaker, props);
    assert.equal(checked.batch[kind].length, 0, text);
    assert.equal(checked.held.length, 1);
    assert.notEqual(checked.auditRows[0].category, checked.auditRows[0].rawCategory);
  }
});

test('a model fact cannot use questions and ambiguous replies to authorize relationship or preference writes', () => {
  for (const [line, category] of [
    [`[${at}] 我: 可以吗？`, '不确定'], [`[${at}] 甲: 嗯`, '闲聊'],
    [`[${at}] 我: 我还没决定`, '不确定'], ['unparseable', '不确定'],
  ]) {
    const observation = { ...first, transcript: line };
    const checked = validateWechatExtraction({ ...good(), audit: [[1, '决定', '模型断言']],
      tasks: [], events: [], preferences: [cited], people: [{ ...cited, contactIdentityId: 'c', relationships: [cited] }] }, [observation]);
    assert.deepEqual(checked.batch.people, []);
    assert.deepEqual(checked.batch.preferences, []);
    assert.equal(checked.auditRows[0].category, category);
  }
  assert.equal(verifyOne('decisions', '之后怎么调整都可以', '我').auditRows[0].reason, 'open_options');
  assert.equal(verifyOne('decisions', '怎么调整都可以吗？', '我').auditRows[0].reason, 'question');
  for (const [text, label] of [['[网址]', '事实'], ['boarding.pdf', '事实'], ['I finished training.', '事实'], ['我正在等车', '事实'], ['我喜欢红茶', '偏好']]) {
    assert.equal(verifyOne('tasks', text, '我').auditRows[0].category, label);
  }
});

test('event changes require an active target and cannot become schedules', async () => {
  for (const [operation, text] of [['cancel', '我取消明天的接机'], ['reschedule', '我们改到明天七点见']]) {
    const event = { ...cited, operation, matchedExistingEventId: 'unknown', startAt: at };
    const result = { ...good(), audit: [[1, '活动', text]], tasks: [], events: [event] };
    const obs = [{ ...first, transcript: `[${at}] 我: ${text}` }];
    const checked = await extractPersonalChunk({ existingActiveEvents: [{ id: 'other' }] }, obs, {},
      async (_, __, cb) => { cb({ id: 'provider' }); return result; });
    assert.equal(checked.held[0].reason, 'missing_event_target');
    assert.deepEqual(checked.batch.events, []);
    assert.notEqual(checked.auditRows[0].category, '活动');
  }
});

test('self preferences require an explicit subject and cannot be comments about a peer', () => {
  for (const [speaker, text, subjectKey, count] of [
    ['我', '她喜欢草莓蛋糕', 'cake', 0],
    ['我', 'She likes strawberry cake', 'cake', 0],
    ['甲', '我喜欢草莓蛋糕', 'cake', 0],
    ['我', '我喜欢草莓蛋糕', '', 0],
    ['我', '我喜欢草莓蛋糕', 'cake', 1],
    ['Sonic', 'I prefer oat milk.', 'milk', 1],
  ]) {
    const pref = { ...cited, basisKind: 'stated', polarity: 'like', subjectKey };
    const result = { ...good(), audit: [[1, '偏好', text]], tasks: [], events: [], preferences: [pref] };
    const checked = validateWechatExtraction(result, [{ ...first, transcript: `[${at}] ${speaker}: ${text}` }]);
    assert.equal(checked.batch.preferences.length, count, text);
  }
});

test('explicit request, unresolved intent and third-party wish do not change with incidental labels', () => {
  for (const [speaker, body, expected] of [
    ['我', '下次见面，你要提醒我一下', '事实'],
    ['我', '这件事我晚点再看看', '不确定'],
    ['我', '下个月就到啦', '不确定'],
    ['甲', '我只是想听你唱歌', '事实'],
    ['甲', '请不要再评论我的衣服', '事实'],
    ['我', '平安就好，别的无所谓', '偏好'],
  ]) {
    const input = [{ ...first, transcript: `[${at}] ${speaker}: ${body}` }];
    for (const rawCategory of ['闲聊', '事实', '偏好', '待办']) {
      const r = validateWechatExtraction({ ...good(), tasks: [], events: [],
        audit: [[1, rawCategory, '释义']] }, input);
      assert.equal(r.auditRows[0].category, expected, body);
      assert.equal(r.auditRows[0].rawCategory, rawCategory);
    }
  }
});

test('WeChat action aliases require a unique validated declaration from the same DM, across segments', () => {
  const from = { ...first, transcript: `[${at}] 甲: I will send you the form tomorrow.\n[${at}] 我: 已定明天跑步` };
  const other = { ...second, transcript: `[${at}] 乙: 文件清单在这里` };
  const person = { key: 'peer', contactIdentityId: 'c', sourceNos: [3], evidenceId: 'e2', name: '乙' };
  const promise = { ...cited, direction: 'to_self', counterpartyPersonKey: 'peer' };
  const plan = { ...cited, sourceNos: [2], participantPersonKeys: ['peer'] };
  const data = { ...good(), tasks: [], audit: [[1, '承诺', '发送'], [2, '活动', '跑步'], [3, '事实', '清单']],
    people: [person], commitments: [promise], events: [plan] };
  const check = (patch, a = from, b = other) => validateWechatExtraction({ ...data, ...patch }, [a, b],
    { existingPeople: [{ id: 'known', name: '乙' }] });
  const ok = check({});
  assert.deepEqual(ok.batch.commitments, [promise]);
  assert.deepEqual(ok.batch.events, [plan]);
  assert.equal(ok.held.length, 0);
  const reject = result => {
    assert.deepEqual(result.batch.commitments, []);
    assert.deepEqual(result.batch.events, []);
    assert.equal(result.held.filter(h => h.reason === 'wrong_action_contact').length, 2);
    assert.ok(result.auditRows.slice(0, 2).every(a => a.reason !== 'grounded_action'));
  };
  reject(check({}, { ...from, _contactIdentityId: 'different' }));
  reject(check({}, { ...from, isGroup: true }));
  reject(check({}, { ...from, _contactIdentityId: null }));
  reject(check({}, from, { ...other, isGroup: true }));
  reject(check({}, from, { ...other, _contactIdentityId: 'different' }));
  reject(check({ people: [person, { ...person, key: ' peer ', contactIdentityId: 'different' }] }));
  reject(check({ people: [{ ...person, evidenceId: 'e1' }] }));
  for (const key of [undefined, '', 'unknown', 'known', '乙', ['peer']]) {
    reject(check({ commitments: [{ ...promise, counterpartyPersonKey: key }],
      events: [{ ...plan, participantPersonKeys: ['peer', key] }] }));
  }
  assert.equal(check({ events: [{ ...plan, participantPersonKeys: 'peer' }] }).batch.events.length, 0);
  // Removing a bad commitment also withdraws its authority as the sole
  // source of the participant used by the other, otherwise valid action.
  reject(check({ commitments: [{ ...promise, counterpartyPersonKey: 'other' }],
    people: [{ ...person, ...cited }] }));
});

test('only successfully bound, unique WeChat Evidence can authorize the resolved action peer', async () => {
  const boundWechatPeers = new Map();
  const peer = { type: 'Person', id: 'peer' };
  await bindPersistedInteractionContexts({
    client: { applyAction: async () => {} }, selfRef: { id: 'self' }, resolveParticipant: () => peer,
    validCidIds: new Set(['c']), validInteractionIds: new Set(['i']), validEvidenceIds: new Set(['e1', 'e2', 'e3']),
    wechat: { threads: [first, second, second, { ...first, _evidenceId: 'e3', _contactIdentityId: 'excluded' },
      { ...first, _evidenceId: 'excluded' }] }, boundWechatPeers,
  });
  assert.deepEqual([...boundWechatPeers], [['e1', peer], ['e2', null], ['e3', null]]);
  const refs = createBatchReferences({ people: [{ key: 'alias' }, { key: 'unbound' }] },
    { people: new Map([['known', peer], ['unbound', peer]]) });
  refs.people.bind('alias', peer, '甲');
  assert.equal(refs.resolveWechatPeer('alias', boundWechatPeers.get('e1')), peer);
  for (const id of ['e2', 'e3', 'excluded']) {
    assert.equal(refs.resolveWechatPeer('alias', boundWechatPeers.get(id)), undefined);
  }
  assert.equal(refs.resolveWechatPeer('alias', { id: 'foreign' }), undefined);
  for (const key of ['known', 'unbound', '甲', ['alias']]) {
    assert.equal(refs.resolveWechatPeer(key, peer), undefined);
  }
});

test('a valid event ID cannot redirect a cancellation to another title or time', () => {
  for (const text of ['我已取消明天的订单', '我已取消2026-12-18 10:30 游泳课', '我已取消2026-12-19 10:30 牙医复诊']) {
    const result = verifyOne('events', text, '我', { operation: 'cancel', matchedExistingEventId: 'evt2' });
    assert.equal(result.held[0].reason, 'unverified_event_target');
  }
});

test('only a missing Task line with a unique literal speaker, time, Evidence and label can be recovered', () => {
  const { sourceNos, ...missing } = task;
  const check = (changes, obs = observations) => validateWechatExtraction(
    { ...good(), tasks: [{ ...missing, ...changes }] }, obs);
  assert.deepEqual(check({}).batch.tasks, [task]);
  assert.equal(Object.hasOwn(missing, 'sourceNos'), false);
  for (const change of [{ evidenceId: 'e2' }, { sourceNos: [] }, { sourceNos: [4] },
    { actionQuote: '书' }, { sourceTimestamp: 'yesterday' }]) assert.deepEqual(check(change).batch.tasks, []);
  const ambiguous = first.transcript.replace('甲: 好的', '我: 送回书本');
  assert.deepEqual(check({}, [{ ...first, transcript: ambiguous }, second]).batch.tasks, []);
  assert.deepEqual(check({}, [{ ...first, transcript: first.transcript.replace('我:', '乙:') }, second]).batch.tasks, []);
});
