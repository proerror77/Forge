import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from '../implementation.mjs';

const handlers = register().handlers;
const ledger = handlers.get('ListOpenCommitmentsLedger');
const subscriptions = handlers.get('ListSubscriptions');
const daily = handlers.get('GetPersonalDailyBriefing');
const now = '2026-12-27T12:00:00+08:00';
const row = (type, id, properties = {}) => ({ ref: { type, id }, revision: 7, properties: { id, ...properties } });
const commitment = (id, fields) => row('Commitment', id, { isOpen: true, direction: 'by_self', ...fields });
const subscription = (id, fields) => row('Subscription', id, { serviceName: id, priority: 'P1', ...fields });
const turn = () => new Promise(resolve => setImmediate(resolve));
const rows = {
  Commitment: [
    commitment('a', { dueAt: now }),
    commitment('b', { direction: 'to_self', dueAt: '2026-12-27T03:59:59Z' }),
    commitment('c', { dueAt: now }),
    commitment('d', { status: 'fulfilled' }),
    commitment('e', { isOpen: false }),
  ],
  Subscription: [
    subscription('b', { status: 'payment_failed' }),
    subscription('a', { status: 'cancel_pending', muted: true, mutePattern: '月费' }),
    subscription('c', { priority: 'P0', status: 'cancel_pending' }),
    subscription('d', { muted: true, mutePattern: '月费' }),
  ],
};
const commitmentLinks = ['promisedBy', 'promisedTo', 'matter', 'supportingTasks', 'evidence'];

function targets({ type, id }, link) {
  if (id === 'a') return [];
  switch (link) {
    case 'promisedBy': return [row('Person', 'p', { name: null })];
    case 'promisedTo': return [row('Person', 'q', { name: '收件人' })];
    case 'matter': return [row('Matter', 'm', { title: type + id })];
    case 'supportingTasks': return ['t2', 't1'].map(t => row('Task', t, { title: t, status: 'active' }));
    case 'evidence': return [row('Evidence', 'e', { excerpt: null, sourceRef: { locator: id } })];
    default: assert.fail('意外关联 ' + link);
  }
}

function graph(data = rows, batch = true) {
  const reads = { single: [], batches: [], queries: [] };
  const objects = {
    async queryAll(query) {
      reads.queries.push(query);
      return data[query.type] ?? [];
    },
    async follow(ref, link) {
      reads.single.push([ref.type, ref.id, link]);
      return targets(ref, link);
    },
    readScopesForTypes() { return ['personal']; },
    async followBatch(refs, link, type, view, options) {
      assert.equal(type, view);
      assert.ok(refs.every(ref => ref.type === type));
      const ids = refs.map(ref => ref.id);
      reads.batches.push({ type, link, ids, options });
      // 故意打乱来源顺序，目标顺序应原样保留。
      return { truncated: false, bySource: new Map(refs.map(r => [r.id, targets(r, link)]).reverse()) };
    },
  };
  if (!batch) delete objects.followBatch;
  return { objects, reads };
}

test('承诺按方向和状态筛选后查五组关联，保留逾期边界、空关联、字段遮蔽与同日排序', async () => {
  for (const input of [{}, { direction: 'to_self' }, { includeClosed: true, direction: 'by_self' }]) {
    const current = graph(), prior = graph(rows, false);
    const args = { asOfTime: now, ...input };
    const result = await ledger(args, current);
    assert.deepEqual(result, await ledger(args, prior));
    assert.deepEqual(current.reads.queries, prior.reads.queries);
    assert.equal(current.reads.single.length, 0);
    const kept = input.includeClosed ? ['a', 'c', 'd', 'e'] : input.direction ? ['b'] : ['a', 'b', 'c'];
    assert.deepEqual(current.reads.batches.map(b => [b.link, b.ids]), commitmentLinks.map(k => [k, kept]));
    assert.deepEqual(prior.reads.single, kept.flatMap(id => commitmentLinks.map(link => ['Commitment', id, link])));
    if (input.direction) continue;
    assert.deepEqual(result.items.map(c => [c.id, c.isOverdue]), [['b', true], ['a', false], ['c', false]]);
    const [first, second] = result.items;
    assert.equal(first.promisedByName, null);
    assert.equal(first.promisedToName, '收件人');
    assert.equal(first.matterTitle, 'Commitmentb');
    assert.deepEqual(first.supportingTasks.map(t => t.id), ['t2', 't1']);
    assert.deepEqual(first.evidenceExcerpts, [{ id: 'e', excerpt: null, sourceRef: { locator: 'b' } }]);
    assert.equal(second.matterTitle, null);
  }
});

test('订阅只扩展筛选后的来源，保留全量提醒数、去重静音模式与优先级排序', async () => {
  for (const [input, kept, order] of [
    [{}, ['b', 'a', 'c', 'd'], ['c', 'a', 'b', 'd']],
    [{ includeMuted: false }, ['b', 'c'], ['c', 'b']],
    [{ attentionOnly: true, status: 'cancel_pending' }, ['c'], ['c']],
  ]) {
    const current = graph(), prior = graph(rows, false);
    const result = await subscriptions(input, current);
    assert.deepEqual(result, await subscriptions(input, prior));
    assert.equal(result.attentionCount, 2);
    assert.deepEqual(result.mutedPatterns, ['月费']);
    assert.deepEqual(result.items.map(s => s.id), order);
    assert.equal(result.items[0].matterTitle, 'Subscriptionc');
    assert.deepEqual(current.reads.batches.map(b => [b.link, b.ids]), [['matter', kept]]);
    assert.equal(current.reads.single.length, 0);
  }
});

test('日简报保留两种承诺、订阅提醒和原结果，仅六组关联读取', async () => {
  const current = graph(), prior = graph(rows, false);
  const result = await daily({ referenceTime: now }, current);
  assert.deepEqual(result, await daily({ referenceTime: now }, prior));
  assert.equal(result.attentionSubscriptionsCount, 2);
  assert.deepEqual(result.myDueCommitments.map(c => c.id), ['a', 'c']);
  assert.deepEqual(result.waitingOnOthersCommitments.map(c => c.id), ['b']);
  assert.equal(current.reads.batches.length, 6);
  assert.equal(current.reads.single.length, 0);
});

test('筛选后没有来源时不核验范围或发出关联请求', async () => {
  const context = graph({ Commitment: [commitment('a')], Subscription: [subscription('a', { muted: true })] });
  context.objects.readScopesForTypes = () => assert.fail('不应读取来源范围');
  assert.equal((await ledger({ direction: 'to_self' }, context)).count, 0);
  assert.equal((await subscriptions({ includeMuted: false }, context)).count, 0);
  assert.deepEqual(context.reads.batches, []);
  assert.equal(context.reads.single.length, 0);
});

for (const [type, read, make, links] of [
  ['Commitment', ledger, commitment, commitmentLinks],
  ['Subscription', subscriptions, subscription, ['matter']],
]) {
  test(type + ' 超过 512 个来源时逐批展开，保持来源与关联一一对应', async () => {
    const items = Array.from({ length: 515 }, (_, i) => make(String(i).padStart(3, '0')));
    const context = graph({ [type]: items });
    const prior = graph({ [type]: items }, false);
    const result = await read({}, context);
    assert.deepEqual(result, await read({}, prior));
    assert.equal(prior.reads.single.length, 515 * links.length);
    assert.equal(result.count, items.length);
    assert.ok(result.items.every(r => r.matterTitle === type + r.id));
    assert.equal(context.reads.single.length, 0);
    assert.deepEqual(context.reads.batches.map(b => [b.link, b.ids.length]),
      [512, 3].flatMap(n => links.map(link => [link, n])));
  });

  test(type + ' 按优先级核验个人、共享同名来源，拒绝后不向低优先级重试', async () => {
    const context = graph({ [type]: [make('a'), make('b')] });
    const checks = [];
    context.objects.readScopesForTypes = () => ['personal', 'shared'];
    context.objects.withAllowedScopes = ([scope]) => ({
      async batchCheckLiveReadable(refs) {
        checks.push([scope, refs.map(r => r.id)]);
        return new Set([JSON.stringify([type, scope === 'personal' ? 'b' : 'a'])]);
      },
    });
    await read({}, context);
    assert.deepEqual(checks, [['personal', ['a', 'b']], ['shared', ['a']]]);
    assert.equal(context.reads.batches.length, links.length);
    for (const b of context.reads.batches) {
      assert.deepEqual(b.options, { sourcesVerified: true, sourceOwners: new Map([['b', 'personal'], ['a', 'shared']]) });
    }
    const denied = new Error('来源不可读');
    context.objects.withAllowedScopes = ([scope]) => ({
      async batchCheckLiveReadable() { assert.equal(scope, 'personal'); throw denied; },
    });
    await assert.rejects(read({}, context), e => e === denied);
    assert.equal(context.reads.batches.length, links.length);
    assert.equal(context.reads.single.length, 0);
  });

  test(type + ' 截断或缺少来源必须失败，不能悄悄回退为单条读取', async () => {
    for (const truncated of [false, true, undefined]) {
      const context = graph();
      context.objects.followBatch = async () => ({ truncated, bySource: new Map() });
      await assert.rejects(read({}, context), truncated === false ? /关联缺少来源/ : /关联结果不完整/);
      assert.equal(context.reads.single.length, 0);
    }
  });
}

test('承诺单独查询保留首错立即返回，不等待其它关联', async () => {
  const first = new Error('承诺读取失败');
  for (const batch of [false, true]) {
    const pending = Promise.withResolvers();
    const context = graph({ Commitment: [commitment('a')] }, batch);
    context.objects[batch ? 'followBatch' : 'follow'] = async (_, link) => {
      if (link === 'promisedTo') throw first;
      await pending.promise;
      throw new Error('其它承诺读取失败');
    };
    const result = ledger({}, context).catch(e => e);
    try {
      assert.equal(await Promise.race([result, turn()]), first);
    } finally {
      pending.resolve();
    }
  }
});

for (const firstType of ['Subscription', 'Commitment']) {
  test('日简报在 ' + firstType + ' 批量读取先失败后排空两个分支并保留首错', async () => {
    const context = graph();
    const first = new Error('首个异常');
    const pending = Promise.withResolvers();
    const finished = [];
    let settled = false;
    const readBatch = context.objects.followBatch;
    context.objects.followBatch = async (refs, link, type, view, options) => {
      // 只阻塞两条事项关联，让其它读取先归还连接，避免耗尽四个并发槽。
      if (link !== 'matter') return readBatch(refs, link, type, view, options);
      if (type === firstType) throw first;
      await pending.promise;
      finished.push([type, link, settled]);
      throw new Error('稍后失败的读取');
    };
    const result = daily({ referenceTime: now }, context).catch(e => e).finally(() => { settled = true; });
    await turn();
    const early = settled;
    pending.resolve();
    assert.equal(await result, first);
    assert.equal(early, false);
    assert.equal(context.reads.batches.length, 4);
    assert.deepEqual(finished, [[firstType === 'Commitment' ? 'Subscription' : 'Commitment', 'matter', false]]);
  });
}

test('偏好查询失败时日简报仍等待承诺和订阅的跨范围核验完成', async () => {
  const context = graph();
  const first = new Error('偏好查询失败');
  const pending = Promise.withResolvers();
  const checked = [];
  let settled = false;
  context.objects.queryAll = async ({ type }) => {
    if (type === 'Preference') throw first;
    return rows[type] ?? [];
  };
  context.objects.readScopesForTypes = () => ['personal', 'shared'];
  context.objects.withAllowedScopes = ([scope]) => ({
    async queryAmong({ type }) {
      await pending.promise;
      checked.push([type, scope, settled]);
      return [];
    },
  });
  const result = daily({ referenceTime: now }, context).catch(e => e).finally(() => { settled = true; });
  await turn();
  const early = settled;
  pending.resolve();
  assert.equal(await result, first);
  assert.equal(early, false);
  assert.deepEqual(checked.sort(), [
    ['Commitment', 'personal', false], ['Commitment', 'shared', false],
    ['Subscription', 'personal', false], ['Subscription', 'shared', false],
  ]);
  assert.deepEqual(context.reads.batches, []);
  assert.equal(context.reads.single.length, 0);
});

test('订阅单独查询原样传递读取错误，不改读其他来源', async () => {
  for (const batch of [false, true]) {
    const context = graph({ Subscription: [subscription('b')] }, batch);
    const first = new Error('关联不可读');
    context.objects[batch ? 'followBatch' : 'follow'] = async () => { throw first; };
    await assert.rejects(subscriptions({}, context), e => e === first);
    if (batch) assert.equal(context.reads.single.length, 0);
  }
});
