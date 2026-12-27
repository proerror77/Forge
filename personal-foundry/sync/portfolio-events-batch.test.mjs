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

// 模拟支持边属性的引擎。目标用独立副本，映射插入顺序与 bySource 不同。
function withParticipantEdges(context, change = () => {}) {
  const batch = context.objects.followBatch;
  context.objects.followBatch = async (...args) => {
    const result = await batch(...args);
    const [refs, link, type, , options] = args;
    if (type === 'Matter' && link === 'participants' && options.includeLinkProperties === true) {
      result.edgesBySource = new Map(refs.map(({ id }) => [
        id, result.bySource.get(id).length ? structuredClone(details) : [],
      ]));
      change(result, options, refs);
    }
    return result;
  };
  return context;
}

test('日简报仅对事项参与人请求边属性，保留各来源优先级、同人不同角色与脱敏值', async () => {
  const rows = ['m2', 's1', 'm3', 'm1'].map(id => row('Matter', id, { isOpen: true }));
  const roles = {
    owner: { m2: { role: 'owner', active: false }, m3: { role: null, active: null } },
    shared: { m2: { role: '不可回填' }, s1: { role: 'advisor' } },
  };
  const current = withParticipantEdges(graph([], { scopes: ['owner', 'shared'] }), (result, options) => {
    assert.equal(options.sourcesVerified, true);
    for (const [id, edges] of result.edgesBySource) {
      if (edges.length) edges[0].properties = roles[options.sourceOwners.get(id)][id];
    }
  });
  const legacy = graph([], { batch: false });
  legacy.objects.readLinks = async ({ id }) => id === 'm1' ? [] : [
    { target: people[0], properties: roles.owner[id] ?? roles.shared[id] }, details[1],
  ];
  for (const context of [legacy, current]) {
    context.objects.queryAll = async ({ type }) => type === 'Matter' ? rows : type === 'Event' ? eventRows : [];
  }
  const run = context => handlers.get('GetPersonalDailyBriefing')({ referenceTime: at(12) }, context);
  const daily = await run(current);
  assert.deepEqual(daily, await run(legacy));
  assert.deepEqual(daily.activeMatters.map(m => m.participants.map(p => p.role)), [
    ['owner', 'advisor'], ['advisor', 'advisor'], [null, 'advisor'], [],
  ]);
  assert.deepEqual(current.reads.details, []);
  assert.deepEqual(current.reads.single, []);
  assert.ok(current.reads.max <= 4);
  for (const { type, link, options } of current.reads.batches) {
    if (type === 'Matter' && link === 'participants') assert.equal(options.includeLinkProperties, true);
    else assert.ok(!Object.hasOwn(options, 'includeLinkProperties'));
  }
});

test('参与人整批为空时也必须提供来源对应的空数组', async () => {
  const rows = [matters[1]];
  const empty = withParticipantEdges(graph(rows));
  assert.deepEqual(await portfolio({}, empty), await portfolio({}, graph(rows, { batch: false })));
  assert.deepEqual(empty.reads.details, []);
  const missing = withParticipantEdges(graph(rows), result => result.edgesBySource.clear());
  await assert.rejects(portfolio({}, missing), /参与人/);
  assert.deepEqual(missing.reads.details, []);
});

test('跨批按来源配对，只有未提供边属性的批次回退，空关联不补读', async () => {
  const rows = Array.from({ length: 1025 }, (_, i) => row('Matter', i === 513 ? 'm1' : 'x' + i, { isOpen: true }));
  const current = withParticipantEdges(graph(rows), (result, options, refs) => {
    if (refs[0].id === 'x512') delete result.edgesBySource;
    if (refs[0].id === 'x1024') result.edgesBySource.get('x1024')[0].properties = {};
  });
  const legacy = graph(rows);
  const read = legacy.objects.readLinks;
  legacy.objects.readLinks = async (ref, link) => ref.id === 'x1024'
    ? [{ target: people[0], properties: {} }, details[1]] : read(ref, link);
  const result = await portfolio({}, current);
  assert.deepEqual(result, await portfolio({}, legacy));
  assert.deepEqual(current.reads.batches.filter(b => b.link === 'participants').map(b => b.ids.length), [512, 512, 1]);
  assert.deepEqual(current.reads.details, rows.slice(512, 1024).filter(r => r.ref.id !== 'm1').map(r => [r.ref.id, 'participants']));
  assert.deepEqual(result.matters.at(-1).participants[0], { id: 'a', name: null });
  assert.ok(current.reads.max <= 4);
});

test('显式边映射有误时拒绝整批，不能逐项补读或丢弃多余内容', async () => {
  for (const [reason, corrupt] of Object.entries({
    截断: r => { r.truncated = true; },
    未定义: r => { r.edgesBySource = undefined; },
    空值: r => { r.edgesBySource = null; },
    伪映射: r => { r.edgesBySource = Object.fromEntries(r.edgesBySource); },
    来源缺失: r => r.edgesBySource.delete('m1'),
    多余来源: r => r.edgesBySource.set('m0', []),
    多余目标来源: r => r.bySource.set('m0', []),
    来源数量一致但键不同: r => {
      r.edgesBySource.delete('m1');
      r.edgesBySource.set('m0', []);
    },
    非数组: r => r.edgesBySource.set('m1', {}),
    空关联不符: r => r.edgesBySource.set('m1', details),
    少边: (r, edges) => edges.pop(),
    多边: (r, edges) => edges.push(edges[0]),
    错序: (r, edges) => edges.reverse(),
    空洞: (r, edges) => { delete edges[0]; },
    目标版本变化: (r, edges) => { edges[0].target.revision++; },
    目标属性变化: (r, edges) => { edges[0].target.properties.name = '非可见值'; },
    目标类型错误: (r, edges) => {
      edges[0].target.ref.type = 'Matter';
      r.bySource.set('m2', edges.map(e => e.target));
    },
    同一来源重复参与人: (r, edges) => {
      edges[1] = edges[0];
      r.bySource.set('m2', edges.map(e => e.target));
    },
    目标版本错误: (r, edges) => {
      edges[0].target.revision = -1;
      r.bySource.set('m2', edges.map(e => e.target));
    },
    缺少属性: (r, edges) => { delete edges[0].properties; },
    属性为空: (r, edges) => { edges[0].properties = null; },
    属性为数组: (r, edges) => { edges[0].properties = []; },
    属性为映射: (r, edges) => { edges[0].properties = new Map(); },
    属性类型错误: (r, edges) => { edges[0].properties.role = {}; },
    在任标志类型错误: (r, edges) => { edges[0].properties.active = 'false'; },
    属性覆盖姓名: (r, edges) => { edges[0].properties.name = '非可见值'; },
    属性覆盖身份: (r, edges) => { edges[0].properties.id = '其他'; },
  })) {
    const context = withParticipantEdges(graph(matters), r => corrupt(r, r.edgesBySource.get('m2')));
    await assert.rejects(portfolio({}, context), /参与人|participants/, reason);
    assert.deepEqual(context.reads.single, [], reason);
    assert.deepEqual(context.reads.details, [], reason);
  }
});

test('参与人边映射异常时等待同组其余关联结束并保留原始错误', async () => {
  const context = withParticipantEdges(graph(matters), result => result.edgesBySource.delete('m1'));
  const read = context.objects.followBatch;
  const resume = Promise.withResolvers();
  const started = Promise.withResolvers();
  let settled = false;
  context.objects.followBatch = async (...args) => {
    const result = await read(...args);
    if (args[1] !== 'participants') {
      started.resolve();
      await resume.promise;
      throw new Error('稍后失败的读取');
    }
    return result;
  };
  const response = portfolio({}, context).catch(error => error).finally(() => { settled = true; });
  await started.promise;
  await turn();
  const early = settled;
  resume.resolve();
  const error = await response;
  assert.match(error.message, /参与人|participants/);
  assert.equal(early, false);
  assert.deepEqual(context.reads.details, []);
});
