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
  const matchedOpp = row('Opportunity', 'closed', {});
  function setup() {
    const run = fixture();
    const follow = run.objects.follow;
    const batch = run.objects.followBatch;
    run.matches = [];
    run.objects.followBatch = async (refs, link, type, view, options) => {
      if (type !== 'CommunicationIntake') return batch(refs, link, type, view, options);
      assert.deepEqual(refs, [intake.ref]);
      assert.equal(view, type);
      assert.deepEqual(options.targetFields, ['name']);
      run.matches.push(link);
      const target = link === 'matchedOrganization' ? row('Organization', 'internal', { name: '内部组织' }) : matchedOpp;
      return { bySource: new Map([[intake.ref.id, [target]]]), truncated: false };
    };
    run.objects.read = async () => intake;
    run.objects.follow = (ref, link) => {
      if (link === 'matchedOrganization') {
        assert.ok(!run.objects.supportsFollowBatchTargetFields, '不能补读完整组织');
        return [orgs[0]];
      }
      if (link === 'escalatedDecision') return [];
      return follow(ref, link);
    };
    run.objects.queryAll = async ({ type, from, select }) => {
      if (from?.link === 'matchedOpportunity') {
        assert.ok(!run.objects.supportsFollowBatchTargetFields, '不能补读被隐藏的商机名称');
        return [matchedOpp];
      }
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
  assert.deepEqual(current.matches, ['matchedOrganization', 'matchedOpportunity']);
  assert.deepEqual(current.batches, [opportunities.map(opp => opp.ref)]);
  assert.deepEqual(current.selected, ['name', 'orgRole', 'customerStatus', 'aliases']);
  assert.equal(result.intake.matchedOrganizationId, 'internal');
  assert.equal(result.intake.matchedOpportunityId, 'closed');
  assert.equal(result.intake.matchedOpportunityName, null);
  assert.deepEqual(result.organizations.map(org => org.id), ['client']);
  assert.equal(result.organizations[0].aliases.length, 8);
  assert.equal(result.organizations[0].customerStatus, null);
  assert.equal(result.activeOpportunities.find(opp => opp.id === '1').organizationName, null);

  const incomplete = setup();
  const batch = incomplete.objects.followBatch;
  incomplete.objects.followBatch = (refs, link, ...args) => link === 'matchedOpportunity'
    ? { bySource: new Map(), truncated: true } : batch(refs, link, ...args);
  await assert.rejects(context({ intake: intake.ref }, incomplete), /不完整/);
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
  assert.deepEqual(await list({ stage: 'lost' }, current), {
    count: 0, totalsByCurrency: [], items: [],
  });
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

async function overviewOpportunities(objects) {
  return (await register().handlers.get('GetExecutiveOverview')({}, { objects })).activeOpportunities;
}

test('工作流沿用原商机清单，两份经营总览单独汇总确认状态、业务轨道和币种', async () => {
  const { ontology } = await import('../ontology.mjs');
  const rows = [
    ['a', 'client_sales', 'confirmed', 100, 'CNY'],
    ['b', 'client_sales', 'provisional', 900, 'CNY'],
    ['c', 'talent_recruiting', 'confirmed', 35, 'USD'],
    ['d', undefined, undefined, null, null],
    ['e', 'client_sales', 'confirmed', 0, 'USD'],
  ].map(([id, pipelineTrack, confirmationState, amount, currency]) =>
    row('Opportunity', id, { name: id, stage: 'lead', pipelineTrack, confirmationState, amount, currency }));
  const objects = {
    async queryAll({ type }) { return type === 'Opportunity' ? rows : []; },
    async follow() { return []; },
  };
  const selected = await overviewOpportunities(objects);
  const listing = await list({}, { objects });
  assert.deepEqual(listing, {
    count: selected.count, totalsByCurrency: selected.totalsByCurrency,
    items: selected.items.map(({ confirmationState, ...item }) => item),
  });
  assert.equal(selected.count, 5);
  assert.deepEqual(selected.totalsByCurrency, [
    { currency: 'CNY', totalAmount: 1000 }, { currency: 'USD', totalAmount: 35 },
  ]);
  assert.deepEqual(selected.confirmedClientSales, {
    count: 2, totalsByCurrency: [{ currency: 'CNY', totalAmount: 100 }, { currency: 'USD', totalAmount: 0 }],
  });
  assert.equal(selected.items.find(item => item.id === 'd').confirmationState, 'unknown');
  assert.deepEqual(selected.byTrackAndConfirmation, [
    { pipelineTrack: 'client_sales', confirmationState: 'confirmed', ...selected.confirmedClientSales },
    { pipelineTrack: 'client_sales', confirmationState: 'provisional', count: 1, totalsByCurrency: [{ currency: 'CNY', totalAmount: 900 }] },
    { pipelineTrack: 'talent_recruiting', confirmationState: 'confirmed', count: 1, totalsByCurrency: [{ currency: 'USD', totalAmount: 35 }] },
    { pipelineTrack: 'unknown', confirmationState: 'unknown', count: 1, totalsByCurrency: [] },
  ]);
  const contract = name => ontology.functionTypes.find(f => f.apiName === name).returns;
  const listingSchema = contract('ListActiveOpportunities');
  assert.deepEqual(Object.keys(listingSchema.properties).sort(), ['count', 'items', 'totalsByCurrency']);
  assert.ok(!Object.hasOwn(listingSchema.properties.items.items.properties, 'confirmationState'));
  assert.ok(!listingSchema.properties.items.items.required.includes('confirmationState'));
  const schema = contract('GetExecutiveOverview').properties.activeOpportunities;
  assert.ok(schema.properties.items.items.required.includes('confirmationState'));
  assert.deepEqual(Object.keys(schema.properties).sort(), Object.keys(selected).sort());
  for (const name of ['GetExecutiveOverview', 'GetExecutiveOverviewIncludingRestricted']) {
    assert.deepEqual(contract(name).properties.activeOpportunities, schema);
    assert.deepEqual((await register().handlers.get(name)({}, { objects })).activeOpportunities, selected);
  }
  const recruiting = await list({ pipelineTrack: 'talent_recruiting' }, { objects });
  assert.deepEqual(recruiting.items.map(item => item.id), ['c']);
  for (const item of rows) delete item.properties.amount;
  const masked = await overviewOpportunities(objects);
  assert.deepEqual(masked.totalsByCurrency, []);
  assert.deepEqual(masked.confirmedClientSales.totalsByCurrency, []);
  assert.ok(masked.byTrackAndConfirmation.every(group => group.totalsByCurrency.length === 0));
});

function confirmedSalesFixture(overrides) {
  const rows = overrides.map((fields, i) => row('Opportunity', String(i), {
    name: '商机' + i, stage: 'lead', pipelineTrack: 'client_sales', confirmationState: 'confirmed',
    currency: 'CNY', ...fields,
  }));
  return {
    async queryAll({ type }) { return type === 'Opportunity' ? rows : []; },
    async follow() { return []; },
  };
}

test('明确未定价时不累计旧金额，保留可见的零金额和历史报价', async () => {
  const objects = confirmedSalesFixture([
    { amount: 700, pricingStatus: 'unpriced' }, { amount: 20 }, { amount: 0, currency: 'USD' }, {},
  ]);
  const result = await overviewOpportunities(objects);
  const totals = [{ currency: 'CNY', totalAmount: 20 }, { currency: 'USD', totalAmount: 0 }];
  assert.deepEqual((await list({}, { objects })).totalsByCurrency, totals);
  assert.deepEqual(result.totalsByCurrency, totals);
  assert.deepEqual(result.byTrackAndConfirmation[0].totalsByCurrency, totals);
  assert.deepEqual(result.confirmedClientSales, { count: 4, totalsByCurrency: totals });
});

test('已确认销售排除与销售轨道冲突的招聘标识，全量和原轨道分组保留这些记录', async () => {
  const objects = confirmedSalesFixture([
    { amount: 20 }, { amount: 40, opportunityType: 'recruiting' },
    { amount: 60, mlCommercialSegment: 'recruiting_pipeline' },
  ]);
  const result = await overviewOpportunities(objects);
  assert.deepEqual(result.confirmedClientSales, { count: 1, totalsByCurrency: [{ currency: 'CNY', totalAmount: 20 }] });
  assert.equal(result.count, 3);
  assert.deepEqual(result.byTrackAndConfirmation, [{
    pipelineTrack: 'client_sales', confirmationState: 'confirmed', count: 3,
    totalsByCurrency: [{ currency: 'CNY', totalAmount: 120 }],
  }]);
  assert.ok(result.items.every(item => !Object.hasOwn(item, 'mlCommercialSegment')));
  const filtered = await list({ excludeRecruiting: true }, { objects });
  assert.deepEqual(filtered.items.map(item => item.id), ['0']);
  for (const name of ['GetExecutiveOverview', 'GetExecutiveOverviewIncludingRestricted']) {
    assert.deepEqual((await register().handlers.get(name)({}, { objects })).activeOpportunities, result);
  }
});

const hygiene = register().handlers.get('AnalyzeCrmPipelineHygiene');
const asOfIso = '2026-12-29T12:00:00.000Z';
const old = '2026-11-01T12:00:00.000Z';
const recent = '2026-12-28T12:00:00.000Z';
const lead = (id, extra = {}) => row('Opportunity', id, {
  id, name: id, stage: 'lead', pipelineTrack: 'client_sales', recordedAt: old, updatedAt: old, ...extra,
});

test('917 条证据和 76 个商机按来源 ID 做两次批量关联，保留最新联系与伙伴角色', async () => {
  const opps = Array.from({ length: 76 }, (_, i) => lead('o' + i, { stage: i === 1 ? 'qualified' : 'lead' }));
  const evidence = Array.from({ length: 917 }, (_, i) => row('Evidence', 'e' + i, { occurredAt: i === 0 ? recent : old }));
  const links = {
    opportunity: id => id === 'e0' || id === 'e916' ? [opps[0]] : [],
    organization: id => id === 'o1' ? [row('Organization', 'partner', { name: '合作伙伴', orgRole: 'partner' })] : [],
  };
  const calls = [];
  const selections = {};
  const full = ({ type }) => type === 'Opportunity' ? opps : evidence;
  const objects = {
    supportsFollowBatchTargetFields: true,
    async queryAll({ type, select }) {
      selections[type] = select;
      return full({ type }).map(item => ({
        ...item, properties: Object.fromEntries(select.map(key => [key, item.properties[key] ?? null])),
      }));
    },
    async followBatch(refs, link, type, view, { targetFields }) {
      assert.equal(type, view);
      calls.push([link, refs.length, targetFields]);
      return { truncated: false, bySource: new Map([...refs].reverse().map(({ id }) => [id, links[link](id)])) };
    },
  };
  const actual = await hygiene({ asOfIso }, { objects });
  assert.deepEqual(selections, {
    Opportunity: ['name', 'stage', 'updatedAt', 'recordedAt', 'occurredAt', 'pipelineTrack', 'opportunityType'],
    Evidence: ['occurredAt', 'recordedAt'],
  });
  assert.deepEqual(calls, [['opportunity', 917, ['id']], ['organization', 76, ['name', 'orgRole']]]);
  assert.equal(actual.stagnantCount, 75);
  assert.equal(actual.stagnantOpportunities.length, 20);
  assert.ok(!actual.stagnantOpportunities.some(item => item.id === 'o0'));
  assert.deepEqual(actual.partnerReferralUpdates.map(item => item.id), ['o1']);
  let singles = 0;
  const legacy = { queryAll: full, async follow(ref, link) { singles++; return links[link](ref.id); } };
  assert.deepEqual(await hygiene({ asOfIso }, { objects: legacy }), actual);
  assert.equal(singles, 993);
});

test('读取证据或组织关系失败时不生成停滞结论，也不能创建跟进任务', async () => {
  const failure = new Error('关系读取失败');
  for (const broken of ['opportunity', 'organization']) {
    const objects = {
      async read() { return {}; },
      async queryAll({ type }) { return type === 'Opportunity' ? [lead('o')] : [row('Evidence', 'ev', { occurredAt: recent })]; },
      async follow(_, link) { if (link === broken) throw failure; return []; },
      async create() { assert.fail('不能创建待办'); },
    };
    await assert.rejects(hygiene({ asOfIso }, { objects }), e => e === failure);
    await assert.rejects(register().handlers.get('ScanCrmHygieneAndReferrals')(
      { asOfIso, ownerPerson: { type: 'Person', id: 'owner' } }, { edit: (_, write) => write(objects) }),
      e => e === failure);
    objects.supportsFollowBatchTargetFields = true;
    objects.followBatch = async (refs, link) => ({
      bySource: new Map(refs.map(ref => [ref.id, []])), truncated: link === broken,
    });
    await assert.rejects(hygiene({ asOfIso }, { objects }), /不完整/);
  }
});

test('重复评分只写模型字段，保留与评分同刻及同一毫秒内的真实业务编辑', async () => {
  const rows = [
    lead('old'), lead('legacy', { updatedAt: recent, mlScoredAt: recent }),
    lead('edited', { updatedAt: '2026-12-28T12:00:00.001Z', mlScoredAt: recent }),
    lead('no-time', { recordedAt: undefined, updatedAt: undefined }),
    lead('recorded-only', { updatedAt: undefined }),
    lead('microsecond-edit', {
      updatedAt: '2026-12-28T01:00:00.000513Z', mlScoredAt: '2026-12-28T01:00:00.000100Z',
    }),
  ];
  const objects = {
    async queryAll({ type }) { return type === 'Opportunity' ? rows : [row('Evidence', 'undated', {})]; },
    async read(ref) { return rows.find(item => item.ref.id === ref.id); },
    async follow(ref) { return ref.type === 'Evidence' ? [rows[3]] : []; },
    async edit(ref, revision, patch) {
      const item = await objects.read(ref);
      assert.equal(revision, item.revision++);
      assert.equal(Object.hasOwn(patch, 'updatedAt'), false);
      Object.assign(item.properties, patch);
    },
  };
  const compute = {
    async invoke() {
      return { status: 'succeeded', invocationId: '11111111-1111-4111-8111-111111111111',
        result: { priorityScore: 0.8, engagementProb: 0.7, priorityBand: 'high' } };
    },
  };
  const check = async () => assert.deepEqual(
    (await hygiene({ asOfIso }, { objects })).stagnantOpportunities.map(item => item.id).sort(), ['old', 'recorded-only']);
  await check();
  for (let i = 0; i < 2; i++) {
    for (const item of rows) {
      await register().handlers.get('RecordOpportunityPriorityScore')({ opportunity: item.ref }, {
        objects, compute, edit: (_, write) => write(objects),
      });
      assert.equal(item.properties.mlPriorityScore, 0.8);
    }
    await check();
  }
  assert.equal(rows[0].properties.updatedAt, old);
  assert.equal(rows[2].properties.updatedAt, '2026-12-28T12:00:00.001Z');
  assert.equal(rows[4].properties.updatedAt, undefined);
  assert.equal(rows[1].properties.updatedAt, recent);
  assert.equal(rows[5].properties.updatedAt, '2026-12-28T01:00:00.000513Z');
});
