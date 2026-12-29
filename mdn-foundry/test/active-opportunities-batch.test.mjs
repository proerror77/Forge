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

test('通信上下文仅一次批量取活跃商机组织，保留清单投影、掩码和直接匹配', async () => {
  const context = register().handlers.get('GetCommunicationIntakeContext');
  const intake = row('CommunicationIntake', 'ci', {});
  const orgs = [
    row('Organization', 'internal', { name: '内部组织', orgRole: 'internal' }),
    row('Organization', 'client', { name: '客户', orgRole: 'client', aliases: Array(10).fill('别名') }),
  ];
  function setup() {
    const run = fixture();
    const follow = run.objects.follow;
    run.objects.read = async () => intake;
    run.objects.follow = (ref, link) => {
      if (link === 'matchedOrganization') return [orgs[0]];
      if (link === 'escalatedDecision') return [];
      return follow(ref, link);
    };
    run.objects.queryAll = async ({ type, from, select }) => {
      if (from) return [];
      if (type === 'Opportunity') return all;
      assert.equal(type, 'Organization');
      run.selected = select;
      if (!run.objects.supportsFollowBatchTargetFields) return orgs;
      return orgs.map(item => ({
        ...item,
        properties: Object.fromEntries(select.map(field => [field, item.properties[field] ?? null])),
      }));
    };
    return run;
  }
  const old = setup();
  delete old.objects.supportsFollowBatchTargetFields;
  const expected = await context({ intake: intake.ref }, old);
  assert.equal(old.singles.length, 47);
  const current = setup();
  const result = await context({ intake: intake.ref }, current);
  assert.deepEqual(result, expected);
  assert.deepEqual(current.singles, []);
  assert.deepEqual(current.batches, [opportunities.map(opp => opp.ref)]);
  assert.deepEqual(current.selected, ['name', 'orgRole', 'customerStatus', 'aliases']);
  assert.equal(result.intake.matchedOrganizationId, 'internal');
  assert.deepEqual(result.organizations.map(org => org.id), ['client']);
  assert.equal(result.organizations[0].aliases.length, 8);
  assert.equal(result.organizations[0].customerStatus, null);
  assert.equal(result.activeOpportunities.find(opp => opp.id === '1').organizationName, null);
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

const nextTurn = () => new Promise(resolve => setImmediate(resolve));

async function assertStopsAfterFailure(source, createScope) {
  const { objects } = fixture();
  const timeout = new Error(source + ' timeout');
  const started = [];
  const settled = [];
  const gate = Promise.withResolvers();
  if (source !== 'followBatch') delete objects.followBatch;
  if (source === 'follow') delete objects.linkedTargets;
  if (source === 'linkedTargets') {
    objects.linkedTargets = async (_, link) => {
      if (link === 'referredByPerson') await gate.promise;
      return undefined;
    };
  }
  if (source === 'followBatch') {
    objects.followBatch = async () => gate.promise;
    delete objects.linkedTargets;
  }
  const drain = Promise.withResolvers();
  objects.follow = async (ref, link) => {
    const index = started.push(link + ':' + ref.id);
    try {
      if (source === 'follow' && index === 1) await gate.promise;
      await drain.promise;
      if (index === 2) throw new Error('在途读取晚到的错误');
      return [];
    } finally {
      settled.push(index);
    }
  };
  const scope = createScope?.(objects);
  const run = list({}, { objects: scope?.objects ?? objects });
  const failed = assert.rejects(run.finally(() => scope?.close()), error => error === timeout);
  await nextTurn();
  const initial = started.length;
  gate.reject(timeout);
  await nextTurn();
  drain.resolve();
  await failed;
  await nextTurn();
  assert.equal(initial, scope && source !== 'follow' ? 3 : 4);
  assert.equal(started.length, initial, source + ' 失败后不得开新请求');
  assert.equal(settled.length, initial);
}

test('首个逐条或批量读取失败后停止同组排队请求，保留首错并允许在途结算', async () => {
  for (const source of ['follow', 'linkedTargets', 'followBatch']) await assertStopsAfterFailure(source);
});

if (process.env.MDN_FOUNDRY_ENGINE_DIR) {
  test('Foundry 限流器关闭时不再启动排队的关联读取', async () => {
    const { pathToFileURL } = await import('node:url');
    const { resolve } = await import('node:path');
    const runtime = pathToFileURL(resolve(process.env.MDN_FOUNDRY_ENGINE_DIR, 'packages/runtime/functions.js'));
    const { createBoundedReadsScope } = await import(runtime.href);
    for (const source of ['follow', 'linkedTargets', 'followBatch']) {
      await assertStopsAfterFailure(source, createBoundedReadsScope);
    }
  });
}

test('批量读取先失败，稍后才确定需降级的关联不再启动', async () => {
  for (const source of ['linkedTargets', 'followBatch']) {
    const { objects } = fixture();
    const failure = new Error('首个批量读取超时');
    if (source === 'linkedTargets') delete objects.followBatch;
    else objects.followBatch = async () => { throw failure; };
    objects.linkedTargets = async (_, link) => {
      if (link === 'organization') throw failure;
      return undefined;
    };
    let calls = 0;
    objects.follow = async () => { calls++; return []; };
    await assert.rejects(list({}, { objects }), error => error === failure);
    await nextTurn();
    assert.equal(calls, 0);
  }
});

test('外联上下文的单条可选组织关联失败时仍能返回商机', async () => {
  const thread = row('OutreachThread', 't', { channel: 'email' });
  const objects = {
    async read() { return thread; },
    async queryAll({ type }) { return type === 'Opportunity' ? [opportunities[0]] : []; },
    async follow(ref, link) {
      if (ref.type === 'Opportunity' && link === 'organization') throw new Error('可选关联不可用');
      return [];
    },
  };
  const context = register().handlers.get('GetOutreachFollowUpContext');
  const result = await context({ thread: thread.ref }, { objects });
  assert.equal(result.opportunity.id, '0');
  assert.equal(result.organization, null);
});
