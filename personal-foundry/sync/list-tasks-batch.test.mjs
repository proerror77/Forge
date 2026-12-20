import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from '../implementation.mjs';

const listTasks = register().handlers.get('ListTasks');
const links = ['supportedCommitments', 'preparedEvent', 'scheduledBlocks', 'matter', 'evidence', 'originDecision'];

function fixture(count) {
  const rows = Array.from({ length: count }, (_, i) => {
    const id = 'task-' + (count - i);
    return {
      ref: { type: 'Task', id },
      revision: i + 1,
      properties: {
        id, title: '任务 ' + i, status: ['todo', 'done', 'dropped', 'in_progress'][i % 4],
        isOpen: i % 5 !== 0, description: null,
      },
    };
  });
  const targets = (ref, link) => {
    const id = ref.id;
    if (id === 'task-1') return [];
    const make = suffix => ({ ref: { id: link + '-' + suffix }, properties: { window: { startAt: suffix }, title: suffix } });
    return ['supportedCommitments', 'scheduledBlocks', 'evidence'].includes(link)
      ? [make(id + '-1'), make(id + '-2')] : [make(id)];
  };
  const reads = { queries: [], batches: [], single: 0 };
  const objects = {
    async queryAll(input) {
      reads.queries.push(input);
      return input.where ? rows.filter(r => r.properties.isOpen) : rows;
    },
    async follow(ref, link) {
      reads.single++;
      return targets(ref, link);
    },
    readScopesForTypes(types) {
      assert.deepEqual(types, ['Task']);
      return ['owner'];
    },
    async followBatch(refs, link) {
      reads.batches.push({ link, refs });
      // 引擎按来源 ID 索引。返回顺序可以与任务列表不同。
      const bySource = new Map(refs.map(r => [r.id, targets(r, link)]).reverse());
      return { bySource, truncated: false };
    },
  };
  return { objects, reads, rows, targets };
}

// 1.6.0 逐条 follow 的完整返回合同。
function expected(rows, targets) {
  const items = rows.map(({ properties, revision, ref }) => ({
    ...properties,
    revision, ref,
    matterTitle: targets(ref, 'matter')[0]?.properties.title ?? null,
    evidenceIds: targets(ref, 'evidence').map(r => r.ref.id),
    originDecisionId: targets(ref, 'originDecision')[0]?.ref.id ?? null,
    preparedEventId: targets(ref, 'preparedEvent')[0]?.ref.id ?? null,
    supportedCommitmentIds: targets(ref, 'supportedCommitments').map(r => r.ref.id),
    scheduledWindows: targets(ref, 'scheduledBlocks').map(r => r.properties.window),
  }));
  return { count: rows.length, items };
}

for (const count of [132, 317]) {
  test('全量 ' + count + ' 条任务保留全部页与逐字段输出，每种关系仅读一次', async () => {
    const { objects, reads, rows, targets } = fixture(count);
    const result = await listTasks({ includeClosed: true }, { objects });
    assert.deepEqual(result, expected(rows, targets));
    assert.deepEqual(reads.queries, [{ type: 'Task' }]);
    assert.equal(reads.single, 0);
    assert.deepEqual(reads.batches.map(b => b.link), links);
    for (const batch of reads.batches) assert.deepEqual(batch.refs, rows.map(r => r.ref));
  });
}

test('开放任务在扩展前排除终态与非开放任务，空集合不读关联', async () => {
  for (const count of [0, 132]) {
    const { objects, reads, rows, targets } = fixture(count);
    const result = await listTasks({}, { objects });
    const open = rows.filter(r => r.properties.isOpen && ['todo', 'in_progress'].includes(r.properties.status));
    assert.deepEqual(result, expected(open, targets));
    assert.deepEqual(reads.queries, [{ type: 'Task', where: { isOpen: true } }]);
    assert.equal(reads.batches.length, count ? 6 : 0);
    for (const batch of reads.batches) assert.deepEqual(batch.refs, open.map(r => r.ref));
  }
});

test('批量读取拒绝部分结果或权限错误，不以逐条重试绕过', async () => {
  for (const fault of ['truncated', 'missing', 'denied']) {
    const { objects, reads } = fixture(4);
    const follow = objects.followBatch;
    objects.followBatch = async (refs, link) => {
      const result = await follow(refs, link);
      if (link === 'evidence') {
        if (fault === 'denied') throw new Error('denied');
        if (fault === 'truncated') result.truncated = true;
        if (fault === 'missing') result.bySource.delete(refs[0].id);
      }
      return result;
    };
    await assert.rejects(listTasks({ includeClosed: true }, { objects }), fault === 'denied' ? /denied/ : /evidence/);
    assert.equal(reads.single, 0);
  }
});

test('旧查询接口仍返回相同内容', async () => {
  const { objects, reads, rows, targets } = fixture(132);
  delete objects.followBatch;
  assert.deepEqual(await listTasks({ includeClosed: true }, { objects }), expected(rows, targets));
  assert.equal(reads.single, 792);
  assert.equal(reads.batches.length, 0);
});

test('同 ID 的共享任务被个人任务遮蔽，不合并两者的关联', async () => {
  const { objects, reads, rows, targets } = fixture(132);
  objects.readScopesForTypes = () => ['owner', 'shared'];
  const selections = [];
  objects.withAllowedScopes = ([scope]) => ({
    async queryAmong(query, ids) {
      assert.deepEqual(query, { type: 'Task' });
      selections.push([scope, ids.length]);
      return rows.filter(r => ids.includes(r.ref.id) && (scope === 'shared' || r.ref.id !== 'task-1'));
    },
  });
  const follow = objects.followBatch;
  objects.followBatch = async (refs, link, type, view, options) => {
    assert.equal(type, 'Task');
    assert.equal(view, 'Task');
    assert.equal(options.sourcesVerified, true);
    assert.equal(options.sourceOwners.size, refs.length);
    for (const { id } of refs) assert.equal(options.sourceOwners.get(id), id === 'task-1' ? 'shared' : 'owner');
    return follow(refs, link);
  };
  assert.deepEqual(await listTasks({ includeClosed: true }, { objects }), expected(rows, targets));
  assert.deepEqual(selections, [['owner', 132], ['shared', 1]]);
  assert.equal(reads.single, 0);
  assert.equal(reads.batches.length, 6);
});

test('查询后来源丢失，拒绝扩展未经核实的来源', async () => {
  const { objects, reads } = fixture(3);
  objects.readScopesForTypes = () => ['owner', 'shared'];
  objects.withAllowedScopes = () => ({ async queryAmong() { return []; } });
  await assert.rejects(listTasks({ includeClosed: true }, { objects }), /来源已变更/);
  assert.equal(reads.batches.length, 0);
  assert.equal(reads.single, 0);
});
