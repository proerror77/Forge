import assert from 'node:assert/strict';
import test from 'node:test';
import {
  chunkPersonalObservations, buildWechatExtractionPayload, validateWechatExtraction,
  extractPersonalChunk, createBatchReferences,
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
  assert.deepEqual(batch.people[0].relationships, [cited]);
  assert.equal(data.people[0].relationships.length, 3);
  assert.deepEqual(batch.preferences, [cited]);
  assert.deepEqual(batch.matters, [data.matters[2]]);
  assert.deepEqual(batch.events, [event]);
  assert.deepEqual(batch.decisions, []);
  assert.deepEqual(batch.commitments, []);
  assert.equal(held.length, 11);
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
