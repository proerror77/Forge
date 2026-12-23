import test from 'node:test';
import assert from 'node:assert/strict';
import { ontology } from '../ontology.mjs';
import { register } from '../implementation.mjs';

// 从模型的实际导航名解析双向边，拒绝实现与本体不一致的引用。
function fixture() {
  const handlers = register().handlers;
  const rows = new Map();
  const links = [];
  const key = ref => ref.type + '/' + ref.id;
  const add = (type, id, properties = {}) => {
    const ref = { type, id };
    rows.set(key(ref), { ref, revision: 1, properties: { id, ...properties } });
    return ref;
  };
  const graph = {
    async queryAll({ type, where = {} }) {
      return [...rows.values()].filter(r => r.ref.type === type &&
        Object.entries(where).every(([k, v]) => r.properties[k] === v));
    },
    async read(ref) {
      const row = rows.get(key(ref));
      assert.ok(row, key(ref));
      return row;
    },
    async create(ref, properties) { add(ref.type, ref.id, properties); },
    async edit(ref, revision, properties) {
      const row = await graph.read(ref);
      assert.equal(row.revision, revision);
      Object.assign(row.properties, properties);
      row.revision++;
    },
    async unlink(edge) {
      const index = links.findIndex(l => l.type === edge.type &&
        key(l.from) === key(edge.from) && key(l.to) === key(edge.to));
      assert.notEqual(index, -1);
      links.splice(index, 1);
    },
    async link(edge) {
      const link = ontology.linkTypes.find(l => l.apiName === edge.type);
      assert.equal(link.from.type, edge.from.type);
      assert.equal(link.to.type, edge.to.type);
      assert.ok(!links.some(l => l.type === edge.type && key(l.from) === key(edge.from) && key(l.to) === key(edge.to)));
      links.push(edge);
    },
    async readLinks(ref, name) {
      const link = ontology.linkTypes.find(l =>
        [l.from, l.to].some(side => side.type === ref.type && side.name === name));
      assert.ok(link, ref.type + '.' + name);
      const [a, b] = link.from.type === ref.type && link.from.name === name ? ['from', 'to'] : ['to', 'from'];
      return links.filter(l => l.type === link.apiName && key(l[a]) === key(ref))
        .map(l => ({ target: rows.get(key(l[b])), properties: l.properties }));
    },
    async follow(ref, name) { return (await graph.readLinks(ref, name)).map(l => l.target); },
  };
  const run = async (name, input) => handlers.get(name)(input, {
    objects: graph,
    edit: async (_subject, fn) => fn(graph),
  });
  return { add, run, graph, links };
}

test('Task evidence schema and reverse navigation are included in the live query contracts', () => {
  const create = ontology.actionTypes.find(a => a.apiName === 'CreateTask');
  assert.ok(create.parameters.properties.evidenceRefs);
  assert.ok(!create.parameters.required.includes('evidenceRefs'));
  const task = ontology.objectTypes.find(o => o.apiName === 'Task');
  assert.equal(task.interfaces.EvidencedRecord.links.supportedBy, 'evidence');
  for (const name of ['ListTasks', 'InspectEvidenceImpact']) {
    const query = ontology.functionTypes.find(f => f.apiName === name);
    assert.ok(query.dependencies.linkTypes.includes('TaskSupportedByEvidence'));
  }
});

test('all three create actions link their adopted decision, and Task evidence reads in both directions', async () => {
  const { run, graph, add, links } = fixture();
  const decision = add('Decision', 'd', { status: 'adopted' });
  const evidence = add('Evidence', 'ev', { status: 'active' });
  await graph.link({ type: 'DecisionSupportedByEvidence', from: decision, to: evidence });
  const common = { title: '测试', dedupeKey: 'new', evidenceRefs: [evidence, evidence], originDecision: decision };
  const task = await run('CreateTaskImpl', common);
  const commitment = await run('MakeCommitmentImpl', {
    ...common, promisedBy: add('Person', 'me', { isSelf: true }), promisedTo: add('Person', 'other'),
  });
  const event = await run('ScheduleEventImpl', {
    ...common, eventKind: 'other', window: { startAt: '2026-12-18T01:00:00Z', endAt: '2026-12-18T02:00:00Z' },
  });
  for (const target of [task, event, commitment]) {
    assert.deepEqual((await graph.follow(target, 'originDecision')).map(r => r.ref), [decision]);
    assert.deepEqual((await graph.follow(target, 'evidence')).map(r => r.ref), [evidence]);
  }
  assert.equal(links.find(l => l.type === 'EventSupportedByEvidence').properties.supportRole, 'confirmation');
  assert.equal(links.find(l => l.type === 'CommitmentSupportedByEvidence').properties.supportRole, 'establishment');
  const { items } = await run('ListTasks', {});
  assert.deepEqual(items[0].evidenceIds, [evidence.id]);
  assert.equal(items[0].originDecisionId, decision.id);
  const impact = await run('InspectEvidenceImpact', { evidenceId: evidence.id });
  assert.deepEqual(impact.supportedTasks.map(t => t.id), [task.id]);
});

test('backfill adds links once, preserving closed objects and prior evidence properties', async () => {
  const { run, graph, add, links } = fixture();
  const decision = add('Decision', 'd', { status: 'adopted' });
  const evidence = add('Evidence', 'ev', { status: 'active' });
  await graph.link({ type: 'DecisionSupportedByEvidence', from: decision, to: evidence });
  for (const [type, status] of [['Task', 'dropped'], ['Event', 'completed'], ['Commitment', 'fulfilled']]) {
    const target = add(type, 'old', { status, isOpen: false });
    const input = { [type.toLowerCase()]: target, originDecision: decision, evidenceRefs: [evidence] };
    const before = structuredClone(await graph.read(target));
    if (type === 'Commitment') {
      await graph.link({ type: 'CommitmentSupportedByEvidence', from: target, to: evidence,
        properties: { supportRole: 'fulfillment' } });
    }
    assert.deepEqual(await run('BindExecutionContextImpl', input), target);
    await run('BindExecutionContextImpl', input);
    assert.deepEqual(await graph.read(target), before);
    assert.equal((await graph.follow(target, 'originDecision')).length, 1);
    assert.equal((await graph.follow(target, 'evidence')).length, 1);
  }
  assert.equal(links.find(l => l.type === 'CommitmentSupportedByEvidence').properties.supportRole, 'fulfillment');
});

test('same matter supports a decision but conflicting matters, inactive evidence and replacement are refused', async () => {
  const { run, graph, add, links } = fixture();
  const task = add('Task', 't');
  const active = add('Evidence', 'ev', { status: 'active' });
  const originDecision = add('Decision', 'd', { status: 'adopted' });
  const other = add('Decision', 'other', { status: 'adopted' });
  const bind = input => run('BindExecutionContextImpl', { task, ...input });
  await assert.rejects(bind({}), /必须提供/);
  await assert.rejects(bind({ event: add('Event', 'e'), originDecision }), /只能指定一个/);
  await assert.rejects(bind({ originDecision: add('Decision', 'old', { status: 'revoked' }) }), /已采纳/);
  await assert.rejects(bind({ evidenceRefs: [active, add('Evidence', 'invalid', { status: 'retracted' })] }), /有效/);
  await assert.rejects(bind({ originDecision }), /共同有效证据/);
  assert.equal(links.length, 0);
  const matter = add('Matter', 'm');
  await graph.link({ type: 'TaskForMatter', from: task, to: matter });
  await graph.link({ type: 'DecisionConcernsMatter', from: other, to: add('Matter', 'other') });
  await graph.link({ type: 'DecisionSupportedByEvidence', from: other, to: active });
  await assert.rejects(bind({ originDecision: other, evidenceRefs: [active] }), /所属事项冲突/);
  assert.equal((await graph.follow(task, 'evidence')).length, 0);
  await graph.link({ type: 'DecisionConcernsMatter', from: originDecision, to: matter });
  await bind({ originDecision });
  await assert.rejects(bind({ originDecision: other }), /原有关系冲突/);
  assert.deepEqual((await graph.follow(task, 'originDecision')).map(row => row.ref), [originDecision]);
});

for (const action of ['CreateTaskImpl', 'ScheduleEventImpl', 'MakeCommitmentImpl']) {
  test(`${action} 与来源 Decision 重放时均不得改到冲突事项`, async () => {
    const { run, graph, add, links } = fixture();
    const matter = add('Matter', 'm1');
    const other = add('Matter', 'm2');
    const evidenceRefs = [add('Evidence', 'ev', { status: 'active' })];
    const decisionInput = {
      dedupeKey: 'd1', title: '决定', decisionStatement: '执行', rationale: '依据', matter, evidenceRefs,
    };
    const originDecision = await run('RecordDecisionImpl', decisionInput);
    const input = { dedupeKey: 'work', title: '执行', matter };
    if (action === 'ScheduleEventImpl') {
      input.eventKind = 'other';
      input.window = { startAt: '2026-12-18T01:00:00Z', endAt: '2026-12-18T02:00:00Z' };
    } else if (action === 'MakeCommitmentImpl') {
      input.promisedBy = add('Person', 'me', { isSelf: true });
      input.promisedTo = add('Person', 'other');
      input.evidenceRefs = evidenceRefs;
    }
    const target = await run(action, { ...input, originDecision });
    assert.deepEqual(await run(action, input), target);
    assert.deepEqual(await run('RecordDecisionImpl', decisionInput), originDecision);
    const snapshot = async () => structuredClone([await graph.read(target), await graph.read(originDecision), links]);
    const before = await snapshot();
    await assert.rejects(run(action, { ...input, matter: other, title: '变更' }), /所属事项冲突/);
    assert.deepEqual(await snapshot(), before);
    await assert.rejects(run('RecordDecisionImpl', { ...decisionInput, matter: other, title: '变更' }), /所属事项冲突/);
    assert.deepEqual(await snapshot(), before);
  });
}

test('ResolvePersonIdentityImpl 将历史无 recordStatus 的 Person 激活为 active，并保留既有状态', async () => {
  const { run, graph, add } = fixture();
  const legacy = add('Person', 'person-p-legacy1', {
    name: '历史联系人',
    dedupeKey: 'p-legacy1',
    isSelf: false,
    recordStatus: null,
  });
  const active = add('Person', 'person-p-active1', {
    name: '正常联系人',
    dedupeKey: 'p-active1',
    isSelf: false,
    recordStatus: 'active',
  });
  const res1 = await run('ResolvePersonIdentityImpl', {
    name: '历史联系人',
    dedupeKey: 'p-legacy1',
    identityRefs: [],
  });
  assert.deepEqual(res1, legacy);
  assert.equal((await graph.read(legacy)).properties.recordStatus, 'active');

  const res2 = await run('ResolvePersonIdentityImpl', {
    name: '正常联系人',
    dedupeKey: 'p-active1',
    identityRefs: [],
  });
  assert.deepEqual(res2, active);
  assert.equal((await graph.read(active)).properties.recordStatus, 'active');
});
