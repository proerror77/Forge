import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from '../implementation.mjs';
import { createPersonalOntologyClient, preparePersonalSync } from './sync-personal-life.mjs';

const directoryRow = (id, fields) => ({
  ref: { type: 'Matter', id }, revision: 3,
  properties: { id, title: '同名事项', dedupeKey: 'key-' + id, accessScope: 'PRIVATE', status: 'active', isOpen: true, ...fields },
});
const project = { ontologyOrSystem: 'internal', entityType: 'Project', externalId: 'example', displayName: '示例' };
function prepare(client) {
  return preparePersonalSync({ client, opts: { apply: false } });
}

test('同一批可见事项与实际事项汇总的召回字段、顺序、重名和终态筛选一致', async () => {
  const rows = [
    directoryRow('m2', { externalProjectRef: project, accessScope: 'WORK', purpose: '不用于召回' }),
    directoryRow('m3', { status: 'archived', dedupeKey: 'key-m2' }),
    directoryRow('m1', { status: 'waiting', accessScope: 'SHARED', externalProjectRef: null }),
    directoryRow('m0', { status: 'completed' }),
    directoryRow('m4', { status: 'paused' }),
    directoryRow('m5', { isOpen: false }),
    directoryRow('m6', { externalProjectRef: { ...project, workspacePath: '/synthetic/workspace' } }),
  ];
  const original = structuredClone(rows);
  const portfolio = await register().handlers.get('GetActiveMattersPortfolio')({ includeClosed: false }, {
    objects: {
      async queryAll(query) {
        assert.deepEqual(query, { type: 'Matter', where: { isOpen: true } });
        return rows.filter(m => m.properties.isOpen);
      },
      async follow() { return []; },
      async readLinks() { return []; },
    },
  });
  const reads = [];
  const { existingMattersRes, allExistingMatters } = await prepare({
    async queryAll(type) { reads.push(type); return type === 'Matter' ? rows : []; },
    async evaluateFunction(name) { reads.push(name); return {}; },
  });
  assert.deepEqual(reads, ['Matter', 'MatchActiveEventsAndCommitments', 'ListPeopleAndRelationships', 'Task']);
  assert.deepEqual(existingMattersRes, {
    count: portfolio.count,
    matters: portfolio.matters.map(({ id, title, dedupeKey, accessScope, externalProjectRef }) =>
      ({ id, title, dedupeKey, accessScope, externalProjectRef })),
  });
  assert.deepEqual(existingMattersRes.matters.map(m => m.id), ['m2', 'm1', 'm4', 'm6']);
  assert.deepEqual(allExistingMatters, original);
  assert.deepEqual(rows, original);
});

function gateway(t, respond) {
  const client = createPersonalOntologyClient('http://127.0.0.1:1', 'synthetic');
  t.mock.method(globalThis, 'fetch', async (url, { body, headers }) => {
    assert.equal(new URL(url).pathname, '/ontology/query');
    assert.equal(headers.authorization, 'Bearer synthetic');
    const { query } = JSON.parse(body);
    assert.equal(query.type, 'Matter');
    assert.equal(query.limit, 100);
    assert.equal(query.where, undefined);
    return respond(query);
  });
  return client;
}

test('超过 25 页仍保留末页，重试仅针对相同的临时失败查询', async t => {
  let page = 0, retried = false;
  const client = gateway(t, ({ cursor }) => {
    assert.equal(cursor, page ? String(page) : undefined);
    if (page === 2 && !retried) {
      retried = true;
      return Response.json({}, { status: 503 });
    }
    const items = [directoryRow('m' + page++)];
    return Response.json(page === 26 ? { items } : { items, [page % 2 ? 'cursor' : 'nextCursor']: String(page) });
  });
  const rows = await client.queryAll('Matter');
  assert.equal(retried, true);
  assert.equal(rows.length, 26);
  assert.equal(rows.at(-1).ref.id, 'm25');
});

test('分页不完整、游标异常或权限拒绝均阻止后续读取', async t => {
  const item = directoryRow('m1');
  for (const [label, respond, expected] of [
    ['拒绝', () => Response.json({}, { status: 403 }), /403/],
    ['缺少列表', () => Response.json({}), /invalid page/],
    ['次页缺失', ({ cursor }) => Response.json(cursor ? {} : { items: [item], cursor: 'a' }), /invalid page/],
    ['游标承诺的下一页为空', ({ cursor }) => Response.json(cursor ? { items: [] } : { items: [item], cursor: 'a' }), /invalid page/],
    ['跨页重复身份', ({ cursor }) => Response.json(cursor
      ? { items: [directoryRow('m1', { status: 'archived' })] }
      : { items: [item], cursor: 'a' }), /duplicate item/],
    ['超出页大小', () => Response.json({ items: Array(101).fill(item) }), /invalid page/],
    ['截断', () => Response.json({ items: [], truncated: true }), /invalid page/],
    ['非终页为空', () => Response.json({ items: [], cursor: 'a' }), /pagination stalled/],
    ['空白游标', () => Response.json({ items: [item], cursor: '  ' }), /invalid page/],
    ['游标类型错误', () => Response.json({ items: [item], cursor: 1 }), /invalid page/],
    ['游标冲突', () => Response.json({ items: [item], cursor: 'a', nextCursor: 'b' }), /invalid page/],
    ['游标环', ({ cursor }) => Response.json({ items: [item], cursor: cursor === 'a' ? 'b' : 'a' }), /pagination stalled/],
    ['页数上限', ({ cursor }) => Response.json({ items: [item], cursor: String(Number(cursor ?? 0) + 1) }), /page limit/],
  ]) {
    await t.test(label, async sub => {
      await assert.rejects(prepare(gateway(sub, respond)), expected);
    });
  }
});

test('拒绝重复身份、无效行和必需字段被遮蔽的事项，不能当作空召回', async () => {
  const row = directoryRow('m');
  for (const rows of [
    null, {}, [null], [row, structuredClone(row)],
    [{ ...row, ref: { type: 'Task', id: 'm' } }], [{ ...row, ref: { type: 'Matter', id: 'other' } }],
    ...['id', 'dedupeKey', 'title', 'status', 'isOpen', 'accessScope'].map(k => [directoryRow('m', { [k]: null })]),
    [directoryRow('m', { isOpen: 'true' })], [directoryRow('m', { status: 'new-status' })],
    [directoryRow('m', { accessScope: 'unknown' })],
  ]) {
    const reads = [];
    await assert.rejects(prepare({
      async queryAll(type) { reads.push(type); return rows; },
      async evaluateFunction(name) { reads.push(name); return {}; },
    }), /Matter/);
    assert.deepEqual(reads, ['Matter']);
  }
});
