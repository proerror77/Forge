import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  bindPersistedInteractionContexts, buildInteractionParticipantResolver, buildPipelineIngestionRows,
  createDecisionOriginIndex, loadPersonalBackfillParticipants, PALANTIR_EXTRACTION_PROMPT,
  reconcileFeishuTaskReadback,
} from './sync-personal-life.mjs';

const owner = { id: 'person-self', isSelf: true };
const peer = { id: 'p1', recordStatus: 'active', isSelf: false };
const peerRef = { type: 'Person', id: peer.id };
const selfRef = { type: 'Person', id: owner.id };
const identity = { id: 'c1', externalId: 'wxid_sample', resolutionStatus: 'verified',
  platform: 'wechat', accountScope: 'personal_wechat' };
const dm = { channel: 'wechat', sessionKey: identity.externalId, topicTags: ['wechat_dm'] };
const link = { from_id: peer.id, to_id: identity.id };
function resolver(extra = {}) {
  return buildInteractionParticipantResolver({
    people: [owner, peer], identities: [{ properties: identity }], links: [link], ...extra,
  });
}

test('only verified scoped personal DM identities with a unique active non-self owner bind', () => {
  assert.deepEqual(resolver()({ properties: dm }), peerRef);
  assert.deepEqual(resolver({ people: [{ ...peer, recordStatus: null }] })(dm), peerRef);
  for (const change of [{ resolutionStatus: 'unresolved' }, { accountScope: 'other' }, { platform: 'email' }]) {
    assert.equal(resolver({ identities: [{ ...identity, ...change }] })(dm), null);
  }
  for (const change of [{ sessionKey: 'wxid_other' }, { topicTags: null }, { topicTags: ['wechat_group'] },
    { _contactIdentityId: 'c-other' }, { sourceRef: {sourceSystem:'wechat',externalId:'someone_else'} }, { isGroup: true }]) {
    assert.equal(resolver()({ ...dm, ...change }), null);
  }
  for (const change of [{ isSelf: true }, { recordStatus: 'merged' }, { mergedIntoPersonId: 'p2' }]) {
    assert.equal(resolver({ people: [{ ...peer, ...change }] })(dm), null);
  }
  assert.equal(resolver({ links: [link, { ...link, from_id: 'p2' }] })(dm), null);
  assert.equal(resolver({ identities: [identity, { ...identity, id: 'c2' }] })(dm), null);
  const gmail = { ...identity, platform: 'email', accountScope: 'personal_gmail', externalId: 'peer@example.org' };
  const fromMail = resolver({ identities: [gmail] });
  assert.deepEqual(fromMail({ channel: 'gmail', senderEmail: gmail.externalId }), peerRef);
  assert.equal(fromMail({ channel: 'gmail', sessionKey: gmail.externalId, senderName: gmail.externalId }), null);
});

test('bind after ingestion retains self, honors rejected identities, and never binds excluded evidence', async () => {
  const calls = [];
  const thread = { ...dm, _contactIdentityId: identity.id, _interactionId: 'i1', _evidenceId: 'e1' };
  await bindPersistedInteractionContexts({
    client: { applyAction: async (_, __, input) => calls.push(input) },
    observedAt: '2026-12-20T09:00:00+08:00', selfRef, resolveParticipant: resolver(),
    validCidIds: new Set([identity.id]), validInteractionIds: new Set(['i1', 'i2']),
    validEvidenceIds: new Set(['e1', 'e2']),
    wechat: { threads: [thread, { ...thread, _interactionId: 'i2', _contactIdentityId: 'quarantined', _evidenceId: 'e2' },
      { ...thread, _evidenceId: 'excluded' }] },
  });
  assert.deepEqual(calls.map(x => x.participantRefs), [[selfRef, peerRef], [selfRef]]);
  assert.deepEqual(calls[0].evidenceRefs, [{ type: 'Evidence', id: 'e1' }]);
});

test('archive requires exact digest, object identity and locator, never infers group peers', async () => {
  const directory = await loadPersonalBackfillParticipants({
    async evaluateFunction(fn, args) {
      if (fn === 'ListPeopleAndRelationships') return { people: [owner, peer] };
      assert.equal(fn, 'GetPersonContext');
      return args.personId === owner.id ? { person: owner, identities: [] } : { person: peer, identities: [identity] };
    },
    async queryAll(type) { assert.equal(type, 'ContactIdentity'); return [{ properties: identity }]; },
  });
  const dedupeKey = 'wx-backfill-' + 'a'.repeat(36);
  const hash = createHash('sha256').update('wechat|thread|' + dm.sessionKey).digest('hex').slice(0, 12);
  const sourceRef = { sourceSystem: 'wechat', externalId: 'wechat-' + hash + '-' + 'd'.repeat(12),
    locator: 'wechat-backfill://' + dedupeKey + '/' + 'b'.repeat(64) };
  const archived = { channel: 'wechat', dedupeKey, sessionKey: dm.sessionKey, sourceRef, accessScope: 'PRIVATE' };
  assert.deepEqual(directory(archived), [selfRef, peerRef]);
  for (const change of [{ dedupeKey: 'abc' }, { sourceRef: { ...sourceRef, externalId: 'wechat-other' } },
    { sourceRef: { ...sourceRef, locator: 'other' } }, { sessionKey: 'group@chatroom' }, { accessScope: 'WORK' }]) {
    assert.deepEqual(directory({ ...archived, ...change }), [selfRef]);
  }
});

test('explicit origin is batch-local, unique, and supported by evidence or non-conflicting matter', () => {
  const decision = { key: 'adopt', evidenceId: 'e1' };
  const ref = { type: 'Decision', id: 'd' };
  const matter = { type: 'Matter', id: 'm' };
  const proposed = { originDecisionKey: 'adopt', evidenceId: 'e1' };
  const inputs = new Map([['e1', 'first'], ['e2', 'next']]);
  const origins = createDecisionOriginIndex([decision], inputs);
  assert.equal(origins.resolve(proposed, matter), undefined);
  origins.record(decision, ref, matter);
  assert.deepEqual(origins.resolve(proposed), ref);
  assert.deepEqual(origins.resolve({ ...proposed, evidenceId: 'e2' }, matter), ref);
  assert.equal(origins.resolve({ ...proposed, evidenceId: 'e2' }), undefined);
  assert.equal(origins.resolve({ ...proposed, evidenceId: 'foreign' }, matter), undefined);
  assert.equal(origins.resolve(proposed, { type: 'Matter', id: 'other' }), undefined);
  assert.equal(origins.resolve({ evidenceId: 'e1' }, matter), undefined);
  const duplicate = createDecisionOriginIndex([decision, decision], inputs);
  duplicate.record(decision, ref, matter);
  assert.equal(duplicate.resolve(proposed, matter), undefined);
  const template = JSON.parse(PALANTIR_EXTRACTION_PROMPT.split('【输出严格 JSON Schema】')[1].split('只输出合法 JSON')[0]);
  for (const key of ['tasks', 'commitments', 'events']) assert.ok(template[key][0].originDecisionKey);
});

test('Feishu task readback attaches only its own persisted evidence and skips owned echoes', async () => {
  const openTasks = Array.from({ length: 4 }, (_, i) => ({
    taskId: '10000000-1111-4111-8111-00000000000' + i, summary: '准备野餐' + i,
  }));
  const rows = buildPipelineIngestionRows({ wechat: {}, gmail: {}, aiSessions: {}, feishu: { openTasks },
    observedAt: '2026-12-20T09:00:00+08:00' });
  const calls = [];
  openTasks[2]._evidenceId = openTasks[0]._evidenceId;
  const result = await reconcileFeishuTaskReadback({
    client: { applyAction: async (name, _, input) => { assert.equal(name, 'CreateTask'); calls.push(input); } },
    feishuOpenTasks: openTasks,
    existingTasks: [{ id: 'task-existing', sourceChannel: 'wechat', externalTaskId: openTasks[3].taskId }],
    validEvidenceIds: new Set(rows.evidences.filter((_, i) => i !== 1).map(row => row.id)),
  });
  assert.equal(calls.length, 1);
  assert.equal(result.ownedSkipped, 1);
  assert.deepEqual(calls[0].evidenceRefs, [{ type: 'Evidence', id: openTasks[0]._evidenceId }]);
});
