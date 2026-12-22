import assert from 'node:assert/strict';
import test from 'node:test';
import { createPersonalOntologyClient, loadPersonalBackfillParticipants } from './sync-personal-life.mjs';

const identity = {
  id: 'identity-1', platform: 'wechat', accountScope: 'personal_wechat',
  externalId: 'wxid_peer', resolutionStatus: 'verified',
};
const owner = { id: 'person-self', isSelf: true };
const peer = { id: 'person-peer', isSelf: false };

function directory(t, response) {
  const client = createPersonalOntologyClient('http://127.0.0.1:1', 'synthetic');
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const { query } = JSON.parse(body);
    assert.equal(query.type, 'ContactIdentity');
    return Response.json(response(query));
  });
  return loadPersonalBackfillParticipants({
    queryAll: client.queryAll,
    async evaluateFunction(fn, input) {
      if (fn === 'ListPeopleAndRelationships') return { people: [owner, peer] };
      assert.equal(fn, 'GetPersonContext');
      return input.personId === owner.id
        ? { person: owner, identities: [] } : { person: peer, identities: [identity] };
    },
  });
}

test('verified duplicate at row 2501 prevents a false unique participant from the first 25 pages', async t => {
  let pages = 0;
  const resolve = await directory(t, ({ cursor, limit }) => {
    const offset = Number(cursor ?? 0);
    assert.equal(offset, pages++ * 100);
    if (offset === 2500) return { items: [{ ...identity, id: 'identity-2501' }] };
    const items = Array.from({ length: limit }, (_, index) => {
      const row = offset + index;
      return row ? { ...identity, id: 'other-' + row, externalId: 'other-' + row } : identity;
    });
    return { items, nextCursor: String(offset + limit) };
  });
  assert.equal(pages, 26);
  assert.deepEqual(resolve({ channel: 'wechat', sessionKey: identity.externalId, topicTags: ['wechat_dm'] }),
    [{ type: 'Person', id: owner.id }]);
});

test('incomplete identity pages cannot produce a backfill resolver', async t => {
  for (const [name, response, reason] of [
    ['repeated cursor', () => ({ items: [identity], cursor: 'same' }), /pagination stalled/],
    ['empty nonterminal page', () => ({ items: [], cursor: 'more' }), /pagination stalled/],
    ['missing items', () => ({}), /invalid page/],
    ['page cap', ({ cursor }) => ({ items: [identity], cursor: String(Number(cursor ?? 0) + 1) }), /page limit/],
  ]) {
    await t.test(name, async sub => {
      await assert.rejects(directory(sub, response), reason);
    });
  }
});
