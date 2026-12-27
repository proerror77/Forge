import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from '../implementation.mjs';

const handlers = register().handlers;
const portfolio = handlers.get('GetActiveMattersPortfolio');
const events = handlers.get('ListEvents');
const row = (type, id, properties = {}) => ({ ref: { type, id }, revision: 2, properties: { id, ...properties } });
const matters = [
  row('Matter', 'm2', { isOpen: true, status: 'active' }),
  row('Matter', 'm1', { isOpen: true, status: 'active' }),
  row('Matter', 'm3', { isOpen: true, status: 'archived' }),
  row('Matter', 'm4', { isOpen: false, status: 'completed' }),
];
const at = day => '2026-11-' + day + 'T12:00:00Z';
const eventRows = [
  row('Event', 'e3', { status: 'planned', window: { startAt: at(13) } }),
  row('Event', 'e2', { status: 'planned', window: { startAt: at(12), endAt: at(13) } }),
  row('Event', 'e1', { status: 'planned', window: { startAt: at(12) } }),
  row('Event', 'e4', { status: 'cancelled', window: { startAt: at(12) } }),
  row('Event', 'e5', { status: 'planned' }),
];
const people = [row('Person', 'a', { name: null }), row('Person', 'z', { name: '参与人' })];
const details = [
  { target: people[0], properties: { role: 'owner', active: true, responsibility: null } },
  { target: people[1], properties: { role: 'advisor', active: false, joinedAt: at(10) } },
];
function targets(ref, link) {
  const { id } = ref;
  if (id === 'm1' || id === 'e1') return [];
  switch (link) {
    case 'participants': return people;
    case 'decisions': return [
      row('Decision', 'd1', { status: 'adopted' }),
      row('Decision', 'd2', { status: 'revoked' }),
    ];
    case 'commitments': return [
      row('Commitment', 'c1', { isOpen: true, direction: 'to_self', deliverable: '交付' }),
      row('Commitment', 'c2', { isOpen: true, direction: 'by_self' }),
      row('Commitment', 'c3', { isOpen: false, direction: 'to_self' }),
      row('Commitment', 'c4', { isOpen: true, direction: 'to_self' }),
    ];
    case 'promisedBy': return id === 'c1' ? [people[1]] : [];
    case 'spawnedTasks':
    case 'tasks': return [row('Task', 't1', { isOpen: true }), row('Task', 't2', { isOpen: false })];
    case 'spawnedCommitments': return [row('Commitment', 'c1')];
    case 'spawnedEvents':
    case 'events': return [eventRows[0], eventRows[3]];
    case 'matter': return [row('Matter', 'm1', { title: '有关事项' })];
    case 'externalSyncRecords': return [
      row('ExternalSyncRecord', 'r1', { connector: 'test', operation: 'update', status: 'dispatched', externalResourceId: 'r' }),
      row('ExternalSyncRecord', 'r2', { connector: 'second', operation: 'create', status: 'pending' }),
    ];
    default: throw new Error('意外关联 ' + link);
  }
}

function graph(rows, { batch = true, dedicated = false, scopes = ['owner'] } = {}) {
  const reads = { single: [], details: [], batches: [], max: 0, scopes: [] };
  let active = 0;
  const observe = async () => {
    reads.max = Math.max(reads.max, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
  };
  const pool = {};
  const objects = {
    client: dedicated ? {} : pool,
    db: { pool },
    async queryAll({ where }) {
      return where ? rows.filter(r => r.properties.isOpen) : rows;
    },
    async follow(ref, link) {
      reads.single.push([ref.id, link]);
      await observe();
      return targets(ref, link);
    },
    async readLinks(ref, link) {
      reads.details.push([ref.id, link]);
      await observe();
      return targets(ref, link).length ? details : [];
    },
    readScopesForTypes() { return scopes; },
    withAllowedScopes([scope]) {
      return {
        async queryAmong({ type }, ids) {
          reads.scopes.push([scope, type, ids]);
          await observe();
          return ids.filter(id => scope === 'shared' || !id.endsWith('1')).map(id => row(type, id));
        },
      };
    },
    async followBatch(refs, link, type, view, options) {
      assert.equal(view, type);
      assert.ok(refs.every(r => r.type === type));
      assert.equal(new Set(refs.map(r => r.id)).size, refs.length);
      reads.batches.push({ ids: refs.map(r => r.id), link, type, options });
      await observe();
      const bySource = new Map(refs.map(ref => [ref.id, targets(ref, link)]).reverse());
      return { bySource, truncated: false };
    },
  };
  if (!batch) delete objects.followBatch;
  return { objects, reads };
}

test('日程先筛选后批量展开，保持相同开始时间的原序及可见字段', async () => {
  for (const input of [{}, { startAfter: at(12), startBefore: at(12) }, { includeCancelled: true }]) {
    const current = graph(eventRows);
    const legacy = graph(eventRows, { batch: false });
    const output = await events(input, current);
    assert.deepEqual(output, await events(input, legacy));
    const ids = eventRows.filter(r => output.items.some(v => v.ref.id === r.ref.id)).map(r => r.ref.id);
    assert.deepEqual(current.reads.single, []);
    assert.deepEqual(current.reads.batches.map(b => b.link), ['participants', 'matter', 'externalSyncRecords']);
    for (const b of current.reads.batches) assert.deepEqual(b.ids, ids);
    assert.deepEqual(output.items.slice(0, 3).map(e => e.id), ['e5', 'e2', 'e1']);
    assert.deepEqual(output.items[1].participantNames, [null, '参与人']);
    assert.deepEqual(output.items[2].externalSyncs, []);
    assert.equal(output.items[1].externalSyncs[1].externalResourceId, null);
  }
});

test('事项只展开已采纳决定与他人未结承诺，保留边属性和脱敏结果', async () => {
  for (const includeClosed of [false, true]) {
    const current = graph(matters);
    const legacy = graph(matters, { batch: false });
    const result = await portfolio({ includeClosed }, current);
    assert.deepEqual(result, await portfolio({ includeClosed }, legacy));
    assert.deepEqual(current.reads.single, []);
    assert.equal(current.reads.batches.length, 9);
    for (const b of current.reads.batches) {
      if (b.type === 'Decision') assert.deepEqual(b.ids, ['d1']);
      else if (b.type === 'Commitment') assert.deepEqual(b.ids, ['c1', 'c4']);
      else assert.deepEqual(b.ids, includeClosed ? ['m2', 'm1', 'm3', 'm4'] : ['m2', 'm1']);
    }
    assert.deepEqual(current.reads.details.map(([id]) => id), includeClosed ? ['m2', 'm3', 'm4'] : ['m2']);
    const first = result.matters[0];
    assert.deepEqual(first.participants, details.map(({ properties, target }) => ({
      id: target.ref.id, name: target.properties.name, ...properties,
    })));
    assert.deepEqual(first.waitingOnOthers.map(c => c.waitingOnPerson), ['参与人', 'unknown']);
    assert.deepEqual(first.adoptedDecisions[0].spawnedTaskIds, ['t1', 't2']);
    assert.deepEqual(first.openTasks.map(t => t.id), ['t1']);
    assert.deepEqual(first.myOpenCommitments.map(c => c.id), ['c2']);
    assert.deepEqual(first.upcomingEvents.map(e => e.id), ['e3']);
    assert.ok(current.reads.max <= 4);
  }
});

test('过滤后为空不读关联，只有空关联不读取边属性或下一级', async () => {
  for (const [fn, rows] of [[portfolio, matters.slice(2)], [events, [eventRows[3]]]]) {
    const context = graph(rows);
    assert.equal((await fn({}, context)).count, 0);
    assert.deepEqual(context.reads.batches, []);
    assert.deepEqual(context.reads.details, []);
  }
  const context = graph([matters[1]]);
  assert.equal((await portfolio({}, context)).count, 1);
  assert.equal(context.reads.batches.length, 5);
  assert.deepEqual(context.reads.details, []);
});

test('多范围逐层选择同 ID 的优先来源，专用连接串行核验', async () => {
  const context = graph(matters, { scopes: ['owner', 'shared'], dedicated: true });
  await portfolio({}, context);
  assert.equal(context.reads.max, 1);
  assert.equal(context.reads.batches.length, 9);
  for (const { ids, options } of context.reads.batches) {
    assert.equal(options.sourcesVerified, true);
    assert.equal(options.sourceOwners.size, ids.length);
    for (const id of ids) assert.equal(options.sourceOwners.get(id), id.endsWith('1') ? 'shared' : 'owner');
  }
  assert.deepEqual(context.reads.scopes.filter(([, type]) => type === 'Matter'), [
    ['owner', 'Matter', ['m2', 'm1']], ['shared', 'Matter', ['m1']],
  ]);
});

test('来源不可读时拒绝扩展，不能改读较低优先级的同 ID 对象', async () => {
  for (const denied of [true, false]) {
    const context = graph(eventRows, { scopes: ['owner', 'shared'] });
    const checked = [];
    context.objects.withAllowedScopes = ([scope]) => ({
      async batchCheckLiveReadable() {
        checked.push(scope);
        if (denied) throw new Error('禁止读取');
        return new Set();
      },
    });
    await assert.rejects(events({}, context), denied ? /禁止读取/ : /来源/);
    assert.deepEqual(checked, denied ? ['owner'] : ['owner', 'shared']);
    assert.deepEqual(context.reads.batches, []);
  }
});

test('截断、缺少来源、拒绝读取及参与人变更均中止，不改为逐条重试', async () => {
  for (const [fn, rows, link] of [[portfolio, matters, 'spawnedTasks'], [events, eventRows, 'participants']]) {
    for (const fault of ['truncated', 'missing', 'denied']) {
      const context = graph(rows);
      const batch = context.objects.followBatch;
      context.objects.followBatch = async (...args) => {
        const result = await batch(...args);
        if (args[1] === link) {
          if (fault === 'denied') throw new Error('拒绝读取');
          if (fault === 'truncated') result.truncated = true;
          if (fault === 'missing') result.bySource.delete(args[0][0].id);
        }
        return result;
      };
      await assert.rejects(fn({}, context), fault === 'denied' ? /拒绝读取/ : new RegExp(link));
      assert.deepEqual(context.reads.single, []);
    }
  }
  const changed = graph(matters);
  changed.objects.readLinks = async () => details.slice(1);
  await assert.rejects(portfolio({}, changed), /参与人/);
});

test('上千条日程按有界批次读取，同一来源顺序跨批保持', async () => {
  const rows = Array.from({ length: 1031 }, (_, i) => row('Event', String(1031 - i)));
  const context = graph(rows);
  const result = await events({}, context);
  assert.deepEqual(result.items.map(item => item.ref.id), rows.map(r => r.ref.id));
  assert.deepEqual(context.reads.single, []);
  assert.equal(context.reads.batches.length, 9);
  assert.ok(context.reads.batches.every(b => b.ids.length <= 512));
  assert.ok(context.reads.max <= 4);
});

test('单范围来源在读取日程后消失时不能当作空关联', async () => {
  const context = graph(eventRows);
  context.objects.batchCheckLiveReadable = async refs => new Set(
    refs.slice(1).map(r => JSON.stringify([r.type, r.id])),
  );
  await assert.rejects(events({}, context), /来源/);
  assert.deepEqual(context.reads.batches, []);
});

test('按原生来源可读性回执选择个人或共享日程，按优先级缩小待核列表', async () => {
  const context = graph(eventRows, { scopes: ['owner', 'shared'] });
  const checked = [];
  context.objects.withAllowedScopes = ([scope]) => ({
    async batchCheckLiveReadable(refs) {
      checked.push([scope, refs.map(r => r.id)]);
      return new Set(refs.filter(r => scope === 'shared' || r.id !== 'e1').map(r => JSON.stringify([r.type, r.id])));
    },
  });
  const output = await events({}, context);
  assert.deepEqual(output, await events({}, graph(eventRows, { batch: false })));
  assert.deepEqual(checked, [['owner', ['e3', 'e2', 'e1', 'e5']], ['shared', ['e1']]]);
  for (const { options, ids } of context.reads.batches) {
    assert.equal(options.sourcesVerified, true);
    for (const id of ids) assert.equal(options.sourceOwners.get(id), id === 'e1' ? 'shared' : 'owner');
  }
});

const turn = () => new Promise(resolve => setImmediate(resolve));

// 用两道信号控制读请求的先后，不依赖延时猜测。后到的异常不能替换第一个错误。
async function verifyDrain(run, install) {
  const started = Promise.withResolvers();
  const failed = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const first = new Error('先失败的读取');
  let settled = false;
  const late = [];
  let active = 0;
  const pending = async label => {
    if (settled) late.push(label);
    active++;
    started.resolve();
    try {
      await resume.promise;
    } finally {
      active--;
    }
  };
  const fail = async () => {
    await started.promise;
    failed.resolve();
    throw first;
  };
  install({ pending, fail });
  const result = run().catch(error => error).finally(() => { settled = true; });
  await failed.promise;
  await turn();
  const early = settled;
  const pendingAtFailure = active;
  resume.resolve();
  const error = await result;
  await turn();
  assert.equal(error, first);
  assert.ok(pendingAtFailure > 0);
  assert.equal(early, false);
  assert.equal(active, 0);
  assert.deepEqual(late, []);
}

test('事项的承诺核验失败时等待决定的后续范围读取结束，保留首次异常', async () => {
  const context = graph(matters, { scopes: ['owner', 'shared'] });
  const checked = [];
  await verifyDrain(() => portfolio({}, context), ({ pending, fail }) => {
    context.objects.withAllowedScopes = ([scope]) => ({
      async batchCheckLiveReadable(refs) {
        const { type } = refs[0];
        if (type === 'Matter') return new Set(refs.map(r => JSON.stringify([type, r.id])));
        if (type === 'Commitment') return fail();
        checked.push([type, scope]);
        await pending(scope);
        if (scope === 'shared') throw new Error('后到的读取失败');
        return new Set();
      },
    });
  });
  assert.deepEqual(checked, [['Decision', 'owner'], ['Decision', 'shared']]);
});

test('日简报其它分支先失败时也等待日程和事项的范围读取结束', async () => {
  const briefing = handlers.get('GetPersonalDailyBriefing');
  const context = graph([], { scopes: ['owner', 'shared'] });
  const checked = [];
  await verifyDrain(() => briefing({ referenceTime: at(12) }, context), ({ pending, fail }) => {
    context.objects.queryAll = async ({ type }) => {
      if (type === 'Preference') return fail();
      if (type === 'Event') return eventRows;
      if (type === 'Matter') return matters;
      return [];
    };
    context.objects.withAllowedScopes = ([scope]) => ({
      async batchCheckLiveReadable(refs) {
        checked.push(refs[0].type + '-' + scope);
        await pending(scope);
        return new Set();
      },
    });
  });
  assert.deepEqual(checked.sort(), ['Event-owner', 'Event-shared', 'Matter-owner', 'Matter-shared']);
});

for (const method of ['followBatch', 'readLinks', 'follow']) {
  test('关联读取失败后等待本组在途和排队读取结束 ' + method, async () => {
    const rows = Array.from({ length: 9 }, (_, i) => row('Matter', 'x' + i, { isOpen: true }));
    const context = graph(rows, { batch: method !== 'follow' });
    let issued = 0;
    await verifyDrain(() => portfolio({}, context), ({ pending, fail }) => {
      context.objects[method] = async () => {
        if (++issued === 1) return fail();
        await pending(method);
        throw new Error('后到的读取失败');
      };
    });
    assert.equal(issued, method === 'followBatch' ? 5 : method === 'readLinks' ? rows.length : rows.length * 4);
  });
}

test('日简报等待日程的同组读取时，不把稍后失败的偏好查询当作首个错误', async () => {
  const context = graph([]);
  const failed = Promise.withResolvers();
  const later = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const first = new Error('日程参与人读取失败');
  context.objects.queryAll = async ({ type }) => {
    if (type === 'Event') return eventRows;
    if (type === 'Preference') {
      await failed.promise;
      await turn();
      later.resolve();
      throw new Error('稍后失败的偏好查询');
    }
    return [];
  };
  context.objects.followBatch = async (refs, link) => {
    if (link === 'participants') {
      failed.resolve();
      throw first;
    }
    await resume.promise;
    return { bySource: new Map(refs.map(r => [r.id, []])), truncated: false };
  };
  const result = handlers.get('GetPersonalDailyBriefing')({ referenceTime: at(12) }, context).catch(e => e);
  await later.promise;
  await turn();
  resume.resolve();
  assert.equal(await result, first);
});

test('日程和事项为空时，偏好查询先失败也必须等任务的跨范围核验结束', async () => {
  const context = graph([], { scopes: ['owner', 'shared'] });
  const checked = [];
  await verifyDrain(() => handlers.get('GetPersonalDailyBriefing')({ referenceTime: at(12) }, context), ({ pending, fail }) => {
    context.objects.queryAll = async ({ type }) => {
      if (type === 'Preference') return fail();
      return type === 'Task' ? [row(type, 't1', { isOpen: true })] : [];
    };
    context.objects.withAllowedScopes = ([scope]) => ({
      async queryAmong({ type }) {
        checked.push([type, scope]);
        await pending(scope);
        return [];
      },
    });
  });
  assert.deepEqual(checked, [['Task', 'owner'], ['Task', 'shared']]);
  assert.equal(context.reads.batches.length, 0);
});

for (const branch of ['Task', 'Commitment', 'Subscription']) {
  test('日简报等待分支内部的在途关联读取 ' + branch, async () => {
    const context = graph([], { batch: branch === 'Task' });
    let issued = 0;
    await verifyDrain(() => handlers.get('GetPersonalDailyBriefing')({ referenceTime: at(12) }, context), ({ pending, fail }) => {
      context.objects.queryAll = async ({ type }) => type === branch
        ? ['a', 'b'].map(id => row(type, id, { isOpen: true, serviceName: id })) : [];
      context.objects[branch === 'Task' ? 'followBatch' : 'follow'] = async () => {
        if (++issued === 1) return fail();
        await pending(branch);
        throw new Error('后续关联读取错误');
      };
    });
  });
}

test('日简报八项读取的发起顺序、并行上限和汇总保持不变', async () => {
  for (const dedicated of [false, true]) {
    const context = graph([], { dedicated });
    const order = [];
    let active = 0, peak = 0;
    context.objects.queryAll = async ({ type }) => {
      order.push(type);
      peak = Math.max(peak, ++active);
      await turn();
      active--;
      if (type === 'Preference' || type === 'Relationship') return [row(type, 'p', { status: 'candidate' })];
      if (type === 'MediaWatchItem') return [row(type, 'w', { isTracking: true })];
      if (type === 'Subscription') return [row(type, 's', { status: 'payment_failed' })];
      return [];
    };
    const result = await handlers.get('GetPersonalDailyBriefing')({ referenceTime: at(12) }, context);
    assert.equal(peak, dedicated ? 1 : 4);
    assert.deepEqual(order, ['Event', 'Commitment', 'Task', 'Matter', 'Preference', 'Relationship', 'Subscription', 'MediaWatchItem']);
    assert.deepEqual(result, {
      referenceTime: at(12), todayEvents: [], upcomingEvents: [], myDueCommitments: [], waitingOnOthersCommitments: [],
      openTasks: [], activeMatters: [], candidatePreferencesCount: 1, candidateRelationshipsCount: 1,
      tbdLocationUpcomingEvents: [], attentionSubscriptionsCount: 1, activeMediaTrackingCount: 1,
    });
  }
});
