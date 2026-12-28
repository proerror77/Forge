import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from '../implementation.mjs';
import { peopleFunctionTypes } from '../ontology/people-and-relationships.mjs';
import {
  createPersonalOntologyClient, loadSyncIdentityContexts, loadIdentityContexts, loadPersonalBackfillParticipants,
  buildInteractionParticipantResolver, buildPipelineIngestionRows, planWechatPeerWrite, resolveSyncOwner,
} from './sync-personal-life.mjs';

const handlers = register().handlers;
const fn = 'ListPeopleAndRelationships';
const list = handlers.get(fn);
const options = { includeCandidates: true, includeIdentityLinks: true };
const definition = peopleFunctionTypes.find(f => f.apiName === fn);
const row = (type, id, rest = {}) => ({ ref: { type, id }, revision: 2, properties: { id, ...rest } });
const identity = id => row('ContactIdentity', id, {
  platform: 'wechat', accountScope: 'personal_wechat', externalId: 'fake-' + id, resolutionStatus: 'verified',
});
const observedAt = '2026-01-01T00:00:00.000Z';
const ownerAccount = () => buildPipelineIngestionRows({
  wechat: { threads: [] }, feishu: {}, gmail: {}, aiSessions: [], observedAt,
}).contactIdentities[0];

function actionFixture() {
  const account = row('ContactIdentity', 'cid-feishu-self', ownerAccount());
  const people = [];
  const holders = [];
  const writes = [];
  const graph = {
    async read(ref) {
      assert.deepEqual(ref, account.ref);
      return account;
    },
    async queryAll({ type, where }) {
      assert.equal(type, 'Person');
      return people.filter(p => Object.entries(where).every(([k, v]) => p.properties[k] === v));
    },
    async follow(ref, link) {
      assert.equal(link, 'person');
      assert.deepEqual(ref, account.ref);
      return holders;
    },
    async readLinks(ref, link) {
      assert.equal(link, 'identities');
      return holders.some(p => p.ref.id === ref.id) ? [{ target: account }] : [];
    },
    async create(ref, props) {
      writes.push('create');
      people.push(row(ref.type, ref.id, props));
    },
    async edit(ref, revision, props) {
      writes.push('edit');
      const p = people.find(p => p.ref.id === ref.id);
      assert.equal(revision, p.revision);
      Object.assign(p.properties, props);
    },
    async link({ from, to }) {
      writes.push('link');
      assert.deepEqual(to, account.ref);
      holders.push(people.find(p => p.ref.id === from.id));
    },
    async unlink() {
      writes.push('unlink');
      holders.length = 0;
    },
  };
  const client = {
    async applyAction(name, key, input) {
      assert.equal(name, 'ResolvePersonIdentity');
      return handlers.get('ResolvePersonIdentityImpl')(input, { objects: graph, edit: (_ref, write) => write(graph) });
    },
  };
  return { account, people, holders, writes, client };
}

test('本人首次创建及重跑保持同一人，普通联系人和没有飞书参数的既有调用仍可创建', async () => {
  const { client, people, holders } = actionFixture();
  const owner = { type: 'Person', id: 'person-self' };
  assert.deepEqual(await resolveSyncOwner(client, observedAt), owner);
  assert.deepEqual(await resolveSyncOwner(client, observedAt), owner);
  assert.deepEqual(people.map(p => p.ref), [owner]);
  assert.deepEqual(holders, people);
  const input = { name: '测试联系人', dedupeKey: 'contact' };
  const contact = await client.applyAction('ResolvePersonIdentity', 'first', input);
  assert.equal(contact.id, 'person-contact');
  assert.deepEqual(await client.applyAction('ResolvePersonIdentity', 'again', input), contact);
  assert.equal(people.length, 2);
  assert.deepEqual(await actionFixture().client.applyAction('ResolvePersonIdentity', 'legacy', {
    name: '测试本人', isSelf: true, dedupeKey: 'self-owner',
  }), owner);
});

test('写入前拦截错绑普通人、本人标志矛盾、重复归属和来源错误，禁止修改任何资料或关联', async () => {
  const contact = () => row('Person', 'person-contact', { isSelf: false, dedupeKey: 'contact' });
  const owner = () => row('Person', 'person-self', { isSelf: true, dedupeKey: 'self-owner' });
  for (const change of [
    d => { d.people.push(contact()); d.holders.push(d.people[0]); },
    d => { d.people.push(owner(), contact()); d.holders.push(...d.people); },
    d => { d.people.push(owner(), row('Person', 'other', { isSelf: true })); },
    d => { d.people.push(row('Person', 'person-self', { isSelf: false, dedupeKey: 'self-owner' })); },
    d => { d.people.push(row('Person', 'other', { isSelf: false, dedupeKey: 'self-owner' })); },
    d => { d.people.push(owner()); d.people[0].properties.recordStatus = 'merged'; },
    d => { d.account.properties.externalId = 'wrong'; },
    d => { d.account.properties.resolutionStatus = 'unresolved'; },
    d => { d.account.properties.accountScope = 'wrong'; },
    d => { d.account.properties.dedupeKey = 'wrong'; },
    d => { d.account.properties.platform = 'other'; },
  ]) {
    const d = actionFixture();
    change(d);
    await assert.rejects(resolveSyncOwner(d.client, observedAt), /本人|归属/);
    assert.deepEqual(d.writes, []);
  }
  const d = actionFixture();
  for (const input of [
    { dedupeKey: 'self-owner' }, { dedupeKey: 'self' }, { dedupeKey: 'person-self' },
    { dedupeKey: 'contact', isSelf: false, identityRefs: [d.account.ref] },
  ]) {
    await assert.rejects(d.client.applyAction('ResolvePersonIdentity', 'contact', { name: '测试联系人', ...input }), /本人/);
  }
  assert.deepEqual(d.writes, []);
});

test('ResolvePersonIdentity 的空回执、错误类型或错误人员均不能用作本人', async () => {
  for (const result of [null, {}, { type: 'Person', id: 'p-1' }, { type: 'ContactIdentity', id: 'person-self' }]) {
    await assert.rejects(resolveSyncOwner({ applyAction: async () => result }, observedAt), /回执/);
  }
});

function directory(count = 3) {
  const people = Array.from({ length: count }, (_, i) =>
    row('Person', i ? 'p-' + i : 'person-self', { name: '对象' + i, isSelf: !i, identityCount: i % 3 }));
  const associations = new Map(people.map(p => [p.ref.id,
    Array.from({ length: p.properties.identityCount }, (_, i) => identity('account-' + p.ref.id + '-' + (2 - i)))]));
  people[0].properties.dedupeKey = 'self-owner';
  people[0].properties.identityCount = 1;
  associations.set('person-self', [row('ContactIdentity', 'cid-feishu-self', ownerAccount())]);
  const calls = [];
  const model = { document: { id: 'PersonalLife' } };
  const objects = {
    model, access: { function(m, name) { assert.equal(m, model); assert.equal(name, 'GetPersonContext'); } },
    async queryAll({ type }) {
      if (type === 'Person') return [...people, row('Person', 'merged', { recordStatus: 'merged' })];
      return [row(type, 'candidate', { status: 'candidate' }), row(type, 'active', { status: 'active' })];
    },
    async read(ref) { return people.find(p => p.ref.id === ref.id); },
    async follow(ref, link) { return link === 'identities' ? associations.get(ref.id) : []; },
    async readLinks() { return []; },
    readScopesForTypes(types) { assert.deepEqual(types, ['Person']); return ['private']; },
    async batchCheckLiveReadable(refs) { return new Set(refs.map(r => JSON.stringify([r.type, r.id]))); },
    async followBatch(refs, link, source, view, opts) {
      assert.equal(link, 'identities');
      assert.equal(source, 'Person');
      assert.equal(view, 'Person');
      assert.deepEqual(opts, {});
      calls.push(refs.length);
      return { truncated: false, bySource: new Map(refs.map(r => [r.id, associations.get(r.id)]).reverse()) };
    },
  };
  return { objects, people, associations, calls };
}

test('默认不查身份，旧的请求与结果均保留，显式开启才检查详情权限', async () => {
  const { objects, calls } = directory();
  assert.deepEqual(definition.parameters.properties.includeIdentityLinks, { type: 'boolean' });
  assert.deepEqual(definition.parameters.required, []);
  assert.ok(!definition.returns.required.includes('identityLinks'));
  assert.deepEqual(definition.dependencies.linkTypes, ['PersonHasIdentity']);
  objects.access.function = () => { throw new Error('denied'); };
  const prior = await list({}, { objects });
  assert.equal(prior.peopleCount, 3);
  assert.equal(prior.relationships.length, 2);
  assert.equal(Object.hasOwn(prior, 'identityLinks'), false);
  assert.deepEqual(await list({ includeIdentityLinks: false }, { objects }), prior);
  assert.equal((await list({ includeCandidates: false }, { objects })).preferences.length, 1);
  await assert.rejects(list(options, { objects }), /denied/);
  assert.deepEqual(calls, []);
});

test('38 人只用一次函数读取，按旧详情逐项核对可见身份、空集合、顺序，写后只重读变更人', async () => {
  const { objects, associations, people, calls } = directory(38);
  associations.set('person-self', []);
  people[0].properties.identityCount = 0;
  const before = (await list({}, { objects })).people;
  associations.set('person-self', [row('ContactIdentity', 'cid-feishu-self', ownerAccount())]);
  people[0].properties.identityCount = 1;
  const reads = [];
  const client = {
    async call(path, body) {
      assert.equal(path, '/ontology/functions');
      assert.deepEqual(body, { function: fn, input: options });
      reads.push(fn);
      return { status: 200, data: await list(body.input, { objects }) };
    },
    async evaluateFunction(name, input) {
      reads.push(name);
      return handlers.get(name)(input, { objects });
    },
  };
  const contexts = await loadSyncIdentityContexts(client, before);
  assert.deepEqual(reads, [fn]);
  assert.deepEqual(calls, [38]);
  const legacy = await loadIdentityContexts(client, before);
  assert.equal(reads.length, 39);
  assert.deepEqual([...contexts], [...legacy].map(([id, { person, identities }]) => {
    const { revision, identityCount, ...matched } = person;
    assert.equal(revision, 2);
    assert.equal(identityCount, identities.length);
    return [id, { person: matched, identities }];
  }));
  assert.equal(contexts.get('person-self').identities[0].id, 'cid-feishu-self');
  associations.set('p-1', [identity('after-resolve')]);
  await loadIdentityContexts(client, [{ id: 'p-1' }], contexts);
  assert.equal(reads.length, 40);
  assert.equal(contexts.get('p-1').identities[0].id, 'after-resolve');
  const peer = row('Person', 'new-peer', { name: '新联系人', isSelf: false, identityCount: 1 });
  people.push(peer);
  associations.set(peer.ref.id, [identity('after-wechat')]);
  await loadIdentityContexts(client, [peer.ref], contexts);
  assert.equal(reads.length, 41);
  assert.equal(contexts.get(peer.ref.id).identities[0].id, 'after-wechat');
});

test('跨批不串人，不遗漏，禁止一个身份指向多人', async () => {
  const { objects, associations, calls } = directory(515);
  const data = await list(options, { objects });
  assert.deepEqual(calls, [512, 3]);
  assert.equal(data.identityLinks.length, 515);
  associations.get('p-514')[0] = associations.get('p-1')[0];
  await assert.rejects(list(options, { objects }), /身份/);
});

test('截断、人员或身份不可见、来源冲突均阻断批量读取', async () => {
  for (const damage of [
    d => { d.objects.batchCheckLiveReadable = async () => new Set(); },
    d => { d.objects.followBatch = async () => { throw new Error('拒绝读取'); }; },
    d => { d.objects.followBatch = async () => ({ bySource: d.associations, truncated: true }); },
    d => { d.objects.followBatch = async () => ({ bySource: d.associations }); },
    d => { d.objects.followBatch = async () => ({ bySource: d.associations.set('other', []), truncated: false }); },
    d => { delete d.objects.followBatch; },
    d => { d.associations.delete('person-self'); },
    d => { d.people[2].properties.id = 'p-1'; },
    d => { d.people[2].properties.identityCount = 0; },
    d => { d.associations.get('p-2').pop(); },
    d => { d.associations.get('p-2')[0].ref.type = 'Person'; },
    d => { delete d.associations.get('p-2')[0].properties.id; },
  ]) {
    const d = directory();
    damage(d);
    await assert.rejects(list(options, { objects: d.objects }));
  }
});

test('跨范围按可读来源绑定，字段遮蔽不由原始记录补全，身份不全时同步拒绝继续', async () => {
  const { objects, associations } = directory();
  const first = await list({}, { objects });
  const target = associations.get('p-1')[0];
  target.raw = { ...target.properties };
  delete target.properties.externalId;
  objects.readScopesForTypes = () => ['private', 'shared'];
  objects.withAllowedScopes = ([scope]) => ({
    async batchCheckLiveReadable(refs) {
      return new Set(refs.filter(r => (r.id === 'p-1') === (scope === 'shared'))
        .map(r => JSON.stringify([r.type, r.id])));
    },
  });
  objects.followBatch = async (refs, link, source, view, opts) => {
    assert.equal(link, 'identities');
    assert.deepEqual(opts, { sourcesVerified: true, sourceOwners: new Map([
      ['person-self', 'private'], ['p-2', 'private'], ['p-1', 'shared'],
    ]) });
    return { truncated: false, bySource: associations };
  };
  const data = await list(options, { objects });
  assert.equal('externalId' in data.identityLinks[1].identities[0], false);
  assert.deepEqual(data.identityLinks[1].identities, (await handlers.get('GetPersonContext')({ personId: 'p-1' }, { objects })).identities);
  await assert.rejects(loadSyncIdentityContexts({ call: async () => ({ status: 200, data }) }, first.people), /身份信息缺失/);
});

const invalidInput = { status: 400, code: 'INVALID_INPUT', error: 'Invalid request', retryable: false };
function priorContract() {
  const old = structuredClone(definition);
  delete old.parameters.properties.includeIdentityLinks;
  delete old.returns.properties.identityLinks;
  delete old.dependencies.linkTypes;
  return { id: 'PersonalLife', functionTypes: [old] };
}

test('列表投影的 null 与旧详情缺省在同步中等价，既不还原遮蔽字段，也不影响写后复核', async () => {
  const { objects, people } = directory();
  people[1].properties.dedupeKey = 'known-peer';
  Object.assign(people[2].properties, { recordStatus: 'active', aliases: ['曾用名'], summary: '可见但同步不需要' });
  const data = await list(options, { objects });
  for (const person of data.people) {
    for (const key of ['aliases', 'mergedIntoPersonId', 'recordStatus', 'summary']) person[key] ??= null;
  }
  const before = structuredClone(data.people);
  // 早期名单中的字段不能补回本次读取未返回的资料。
  before[2].dedupeKey = 'stale-key';
  const client = {
    async call() { return { status: 200, data }; },
    async evaluateFunction(name, input) { return handlers.get(name)(input, { objects }); },
  };
  const batch = await loadSyncIdentityContexts(client, before);
  const fallback = await loadSyncIdentityContexts({
    ...client,
    async call(path) {
      return path === '/ontology' ? { status: 200, data: priorContract() } : { status: 400, data: invalidInput };
    },
  }, before);
  assert.deepEqual([...batch], [...fallback]);
  assert.deepEqual(batch.get('p-1').person, { id: 'p-1', name: '对象1', isSelf: false, dedupeKey: 'known-peer' });
  assert.deepEqual(batch.get('p-2').person, { id: 'p-2', name: '对象2', isSelf: false, recordStatus: 'active' });
  assert.equal(data.people[1].recordStatus, null);
  assert.equal(data.people[2].summary, '可见但同步不需要');

  const verifyPeer = ({ person, identities }) => {
    const [{ id, externalId: sessionKey }] = identities;
    const ref = { type: 'Person', id: 'p-1' };
    const plan = planWechatPeerWrite({ evidenceId: 'e', interactionId: 'i', contactIdentityId: id },
      { _evidenceId: 'e', _interactionId: 'i', _contactIdentityId: id, sessionKey }, person, identities, []);
    assert.deepEqual(plan, { name: '对象1', ref });
    const resolve = buildInteractionParticipantResolver({
      people: [person], identities, links: [{ from_id: person.id, to_id: id }],
    });
    assert.deepEqual(resolve({ channel: 'wechat', sessionKey, topicTags: ['wechat_dm'] }), ref);
  };
  verifyPeer(batch.get('p-1'));
  verifyPeer(fallback.get('p-1'));
  people[1].properties.recordStatus = null;
  await loadIdentityContexts(client, [people[1].ref], batch);
  assert.equal(batch.get('p-1').person.recordStatus, null);
  verifyPeer(batch.get('p-1'));
});

test('批量与旧版路径都须证明本人唯一拥有指定来源的已核验账号', async () => {
  const { objects } = directory();
  const base = await list(options, { objects });
  for (const damage of [
    d => { d.identityLinks[0].identities = []; d.people[0].identityCount = 0; },
    d => { const [a, b] = d.identityLinks; [a.identities, b.identities] = [b.identities, a.identities]; },
    d => { d.identityLinks[1].identities[0] = { ...d.identityLinks[0].identities[0] }; },
    d => { d.identityLinks[1].identities[0] = { ...d.identityLinks[0].identities[0], id: 'alias' }; },
    d => { d.people[0].dedupeKey = 'other'; },
    ...['id', 'platform', 'accountScope', 'externalId', 'dedupeKey', 'resolutionStatus'].map(key =>
      d => { d.identityLinks[0].identities[0][key] = key === 'resolutionStatus' ? 'unresolved' : 'other'; }),
  ]) {
    const data = structuredClone(base);
    damage(data);
    for (const legacy of [false, true]) {
      const client = {
        async call(path) {
          if (path === '/ontology') return { status: 200, data: priorContract() };
          return legacy ? { status: 400, data: invalidInput } : { status: 200, data };
        },
        async evaluateFunction(name, { personId }) {
          assert.equal(name, 'GetPersonContext');
          const i = data.people.findIndex(p => p.id === personId);
          return { person: data.people[i], identities: data.identityLinks[i].identities };
        },
      };
      await assert.rejects(loadSyncIdentityContexts(client, base.people), /身份/);
    }
  }
});

test('只有明确的旧契约才按人员顺序回退，回填仍走原路径', async t => {
  const { objects } = directory();
  const { people } = await list({}, { objects });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, { method, body }) => {
    const path = new URL(url).pathname;
    if (path === '/ontology') {
      assert.equal(method, 'GET');
      requests.push(path);
      return Response.json(priorContract());
    }
    assert.equal(method, 'POST');
    if (path === '/ontology/query') {
      assert.equal(JSON.parse(body).query.type, 'ContactIdentity');
      requests.push(path);
      return Response.json({ items: [] });
    }
    assert.equal(path, '/ontology/functions');
    const { function: name, input } = JSON.parse(body);
    requests.push(input.personId ?? input);
    if (name === fn && input.includeIdentityLinks) return Response.json(invalidInput, { status: 400 });
    return Response.json(await handlers.get(name)(input, { objects }));
  });
  const client = createPersonalOntologyClient('http://127.0.0.1:1', 'synthetic');
  const contexts = await loadSyncIdentityContexts(client, people);
  assert.deepEqual([...contexts.keys()], people.map(p => p.id));
  assert.deepEqual(requests, [options, '/ontology', 'person-self', 'p-1', 'p-2']);
  requests.length = 0;
  await loadPersonalBackfillParticipants(client);
  assert.deepEqual(requests, [{ includeCandidates: false }, 'person-self', 'p-1', 'p-2', '/ontology/query']);
  client.evaluateFunction = async () => { throw new Error('permission denied'); };
  await assert.rejects(loadSyncIdentityContexts(client, people), /permission denied/);
});

test('非版本错误、元数据权限不足、契约缺失或不匹配时不逐人重试', async () => {
  const { objects } = directory();
  const { people } = await list({}, { objects });
  const old = priorContract();
  const wrongReturn = priorContract();
  delete wrongReturn.functionTypes[0].returns.properties.people;
  const permissive = priorContract();
  permissive.functionTypes[0].parameters.additionalProperties = true;
  for (const [status, data, metadata] of [
    [403, invalidInput], [422, invalidInput], [503, invalidInput], [400, {}],
    [400, { ...invalidInput, reason: 'denied' }], [400, { ...invalidInput, error: 'Invalid JSON' }],
    [400, invalidInput, { status: 403, data: old }],
    ...[
      { ...old, id: 'Company' }, { ...old, functionTypes: [] }, { id: 'PersonalLife' },
      { ...old, functionTypes: [definition] }, { ...old, functionTypes: old.functionTypes.concat(old.functionTypes) },
      permissive, wrongReturn,
    ].map(contract => [400, invalidInput, { status: 200, data: contract }]),
  ]) {
    const calls = [];
    const client = {
      async call(path) { calls.push(path); return path === '/ontology' ? metadata : { status, data }; },
      async evaluateFunction() { calls.push('unexpected fallback'); },
    };
    await assert.rejects(loadSyncIdentityContexts(client, people), /HTTP/);
    assert.deepEqual(calls, ['/ontology/functions', ...(metadata ? ['/ontology'] : [])]);
  }
});

test('完整响应按原名单排序，新增本人可读，缺人、截断、多义或畸形响应不能静默降级', async () => {
  const { objects } = directory();
  const base = await list(options, { objects });
  const read = (data, people = base.people) =>
    loadSyncIdentityContexts({ call: async () => ({ status: 200, data }) }, people);
  const reordered = base.people.slice(1).reverse();
  assert.deepEqual([...(await read(base, reordered)).keys()], ['p-2', 'p-1', 'person-self']);
  await assert.rejects(read(base, [...base.people, base.people[0]]), /名单/);
  for (const damage of [
    d => { d.truncated = true; },
    d => { d.peopleCount--; },
    d => { d.people.pop(); },
    d => { d.people[1].id = d.identityLinks[1].personId = 'unknown'; },
    d => { d.people[1].id = d.identityLinks[1].personId = 'person-self'; },
    d => { d.people[1].recordStatus = 'merged'; },
    d => { d.people[0].isSelf = false; },
    d => { delete d.people[1].name; },
    d => { delete d.identityLinks; },
    d => { d.identityLinks.reverse(); },
    d => { d.identityLinks.pop(); },
    d => { d.identityLinks[1].truncated = true; },
    d => { d.identityLinks[0].identities = null; },
    d => { d.identityLinks[2].identities.pop(); },
    d => { d.identityLinks[2].identities[0].id = d.identityLinks[1].identities[0].id; },
    d => { d.identityLinks[2].identities[0].externalId = d.identityLinks[1].identities[0].externalId; },
    d => { d.identityLinks[2].identities[0].resolutionStatus = 'ambiguous'; },
    d => { d.identityLinks[2].identities[0].resolutionStatus = 'unknown'; },
    d => { d.identityLinks[2].identities[0].platform = 'unknown'; },
  ]) {
    const data = structuredClone(base);
    damage(data);
    await assert.rejects(read(data), /身份/);
  }
});
