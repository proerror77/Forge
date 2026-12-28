import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from '../implementation.mjs';

const list = register().handlers.get('ListActiveOpportunities');
const row = (type, id, properties) => ({ ref: { type, id }, revision: 1, properties });
const opportunities = Array.from({ length: 47 }, (_, i) => row('Opportunity', String(i), {
  name: '商机' + i, stage: i % 2 ? 'lead' : 'proposal', amount: i % 5, currency: i % 2 ? 'USD' : 'CNY',
  opportunityType: i === 2 ? 'recruiting' : 'service',
}));
const all = [...opportunities, row('Opportunity', 'closed', { stage: 'won' })];

function organizations(id) {
  if (id === '0') return [];
  return [row('Organization', 'org-' + id, id === '1' ? {} : { name: '组织' + id })];
}

function fixture() {
  const batches = [];
  const singles = [];
  const objects = {
    supportsFollowBatchTargetFields: true,
    async queryAll({ type, where }) {
      assert.equal(type, 'Opportunity');
      return where ? all.filter(item => item.properties.stage === where.stage) : all;
    },
    async linkedTargets(refs, link) {
      if (link === 'organization') return undefined;
      return new Map(refs.map(({ id }) => {
        const person = link + (Number(id) % 3);
        return [id, [row('Person', person, { name: person })]];
      }));
    },
    async follow(ref, link) {
      assert.equal(link, 'organization');
      singles.push(ref.id);
      return organizations(ref.id);
    },
    async followBatch(refs, ...args) {
      batches.push(refs);
      assert.deepEqual(args, ['organization', 'Opportunity', 'Opportunity', { targetFields: ['name'] }]);
      const bySource = new Map([...refs].reverse().map(({ id }) => [id, organizations(id)]));
      return { bySource, truncated: false };
    },
  };
  return { objects, batches, singles };
}

test('47 条商机按来源 ID 一次读取组织，保留排序、币种汇总、人员关系和不可见名称', async () => {
  const previous = fixture();
  delete previous.objects.supportsFollowBatchTargetFields;
  const expected = await list({}, previous);
  assert.equal(previous.batches.length, 0);
  assert.equal(previous.singles.length, 47);
  const current = fixture();
  const result = await list({}, current);
  assert.deepEqual(result, expected);
  assert.deepEqual(current.batches, [opportunities.map(item => item.ref)]);
  assert.deepEqual(current.singles, []);
  assert.equal(result.count, 47);
  assert.equal(result.items.find(item => item.id === '0').organizationRef, null);
  const hidden = result.items.find(item => item.id === '1');
  assert.equal(hidden.organizationId, 'org-1');
  assert.equal(hidden.organizationName, null);
  assert.equal(result.items.find(item => item.id === '46').organizationName, '组织46');
});

test('过滤后才扩展关联，兼容没有 followBatch 的环境，空集不查询', async () => {
  const previous = fixture();
  delete previous.objects.followBatch;
  const current = fixture();
  const input = { stage: 'proposal', excludeRecruiting: true, ownerName: 'ownerPerson1' };
  const expected = await list(input, previous);
  assert.ok(expected.count > 0);
  assert.deepEqual(await list(input, current), expected);
  assert.deepEqual(current.batches[0].map(ref => ref.id), previous.singles);
  assert.ok(!previous.singles.includes('2'));
  assert.deepEqual(await list({ stage: 'lost' }, current), { count: 0, totalsByCurrency: [], items: [] });
  assert.equal(current.batches.length, 1);
});

test('截断、遗漏来源或无效组织均报错，不可回退逐条读取', async () => {
  for (const damage of [
    batch => { batch.truncated = true; },
    batch => { delete batch.truncated; },
    batch => { batch.bySource.delete('0'); },
    batch => { batch.bySource.delete('0'); batch.bySource.set('extra', []); },
    batch => { batch.bySource.set('0', new Array(1)); },
    batch => { batch.bySource.set('0', [row('Person', 'p', {})]); },
    batch => { batch.bySource.set('0', [row('Organization', 'o', { name: 3 })]); },
    batch => { batch.bySource.set('0', [{ ref: { type: 'Organization', id: 'o' } }]); },
  ]) {
    const current = fixture();
    const run = current.objects.followBatch;
    current.objects.followBatch = async (...args) => {
      const result = await run(...args);
      damage(result);
      return result;
    };
    await assert.rejects(list({}, current), /组织关联/);
    assert.deepEqual(current.singles, []);
  }
});

test('批量读取的权限异常原样传出', async () => {
  const current = fixture();
  const denied = new Error('无权读取组织');
  current.objects.followBatch = async () => { throw denied; };
  await assert.rejects(list({}, current), error => error === denied);
  assert.deepEqual(current.singles, []);
});

test('推荐人关联超时或缺少来源时拒绝，不把故障解释为没有推荐人', async () => {
  for (const fail of [true, false]) {
    const { objects } = fixture();
    const load = objects.linkedTargets;
    objects.linkedTargets = async (refs, link) => {
      if (link !== 'referredByPerson') return load(refs, link);
      if (fail) throw new Error('读取超时');
      return new Map();
    };
    await assert.rejects(list({}, { objects }), fail ? /读取超时/ : /referredByPerson/);
  }
});

test('旧环境四条关系共用四个逐条读取名额，场景评估依旧串行', async () => {
  for (const scenarioEvaluation of [false, true]) {
    const { objects } = fixture();
    delete objects.linkedTargets;
    delete objects.followBatch;
    let active = 0;
    let peak = 0;
    const visits = [];
    objects.follow = async (ref, link) => {
      visits.push(link + ':' + ref.id);
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setImmediate(resolve));
      active--;
      return link === 'organization' ? organizations(ref.id) : [];
    };
    const result = await list({}, { objects, scenarioEvaluation });
    assert.equal(peak, scenarioEvaluation ? 1 : 4);
    assert.equal(result.count, 47);
    assert.equal(result.items.find(item => item.id === '2').organizationName, '组织2');
    assert.equal(result.items[0].referredByPersonName, null);
    assert.equal(visits.length, 47 * 4);
    if (scenarioEvaluation) {
      assert.deepEqual(visits, ['organization', 'ownerPerson', 'primaryContact', 'referredByPerson']
        .flatMap(link => opportunities.map(item => link + ':' + item.ref.id)));
    }
  }
});
