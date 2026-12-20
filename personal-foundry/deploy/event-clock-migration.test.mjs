import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareEventClock, previewNativeEventClock, previewNativeEventClockStop, setNativeEventClock, freezeEventRule, previewEventFreeze } from './event-clock-migration.mjs';

const release = 'a'.repeat(64);
const owner = 'sonic-personal';
function fixture() {
  const row = {
    name: 'ConfirmedEventAutoCompleteRule', workflowName: 'AutoCompletePastConfirmedEventWorkflow',
    process: { type: 'EventStatusLog', to: 'confirmed', dwellSeconds: 3600 },
    id: 'rule-1', workflow: 'wf', workflowRevision: 1, generation: '3', enabled: true, revision: 1, published: release, cursor: '5599', commit: '43',
    fingerprint: 'a'.repeat(64), match: true, hasMatches: false, busy: false, hasTriggers: false,
  };
  const statements = [], archive = [];
  const context = {
    binding: { workflowId: 'wf', generation: '3', revision: 1, legacyId: row.id, nativeId: null },
    requireDrain: async () => ({ maintenanceLocked: true, compensationStopped: true,
      indexersStopped: true, inFlight: 0, dueAtSupported: true }),
    principal: { owner, clientId: 'personal-operator', scopes: ['ontology:read', 'ontology:write'] }, release,
    db: {
      schema: 'eigos_personal_v100',
      withOwner: async (o, cb) => { assert.equal(o, owner); return cb(); },
      withTransactionOwner: async (_, o, cb) => { assert.equal(o, owner); return cb(); },
      transaction: async cb => cb({}), lockKey: (...values) => values.join('/'),
      query: async (sql, args) => {
        statements.push(sql);
        if (sql.includes('pg_try_advisory')) return { rows: [{ ok: true }] };
        if (sql.includes('pg_current_xact_id')) return { rows: [{ xid: '123' }] };
        if (sql.includes(' AS fingerprint')) return { rows: [structuredClone(row)] };
        if (sql.startsWith('UPDATE')) {
          assert.equal(archive[0][0], 'intent');
          assert.deepEqual(args, ['rule-1', 1, 'PersonalLife', owner, row.name]);
          row.enabled = false;
          return { rows: [{ id: row.id }] };
        }
        return { rows: [] };
      },
    },
    metadata: { active: async () => ({ release, document: { id: 'PersonalLife' } }) },
    Access: { load: async () => ({ actorOwner: owner, requireWriteScope: () => {}, require: () => {} }) },
  };
  return { row, context, statements, archive, save: async (...args) => archive.push(args) };
}

test('预检只读，事务先记录意图，只冻结唯一旧规则，并独立读回原游标', async () => {
  const f = fixture();
  const before = await previewEventFreeze(f.context);
  assert.equal(f.statements[0], 'SET TRANSACTION READ ONLY');
  const after = await freezeEventRule(f.context, before, f.save);
  assert.deepEqual(after, { ...before, enabled: false });
  assert.deepEqual(f.archive.map(x => x[0]), ['intent', 'confirmed']);
  assert.equal(f.statements.filter(sql => sql === 'SET TRANSACTION READ ONLY').length, 2);
  assert.equal(f.statements.filter(sql => sql.startsWith('UPDATE')).length, 1);
  await assert.rejects(freezeEventRule(f.context, before, f.save));
});

test('拒绝非原角色、在途任务、游标或发布漂移、未知规则和意图写入失败', async () => {
  for (const mutate of [
    f => f.context.principal.owner = 'other',
    f => f.row.busy = true,
    f => f.context.binding.legacyId = null,
    f => f.context.requireDrain = async () => ({ inFlight: 1 }),
    f => f.row.cursor = '5600',
    f => f.row.published = 'other',
    f => f.row.process.dwellSeconds = 600,
    f => f.row.match = false,
    f => f.row.hasTriggers = true,
    f => f.save = async () => { throw Error('archive'); },
  ]) {
    const f = fixture();
    const plan = await previewEventFreeze(f.context);
    mutate(f);
    await assert.rejects(freezeEventRule(f.context, plan, f.save));
    assert.equal(f.row.enabled, true);
    assert(!f.statements.some(sql => sql.startsWith('UPDATE')));
  }
});

function installer() {
  const writes = [];
  const pages = { workflows: [], published_workflows: [], rules: [] };
  const call = async (path, body) => {
    const service = path.split('/').pop();
    if (service in pages) return { items: structuredClone(pages[service]), hasMore: false };
    writes.push(service);
    if (service === 'save_workflow') {
      const draft = { ...body, id: 'wf', revision: 1, publicationGeneration: '1' };
      pages.workflows.push(draft);
      return draft;
    }
    assert.equal(service, 'publish_workflow');
    pages.published_workflows.push({ ...body, name: pages.workflows[0].name });
  };
  return { pages, call, writes };
}

test('安装器只发布新工作流，重装核对固定参数，从不通过 save_rule 改写原游标', async () => {
  const { pages, call, writes } = installer();
  const binding = await prepareEventClock(call);
  assert.deepEqual(binding, { workflowId: 'wf', revision: 1, generation: '1', legacyId: null,
    nativeId: null, mode: 'preview', requiresFreeze: false });
  assert.deepEqual(await prepareEventClock(call), binding);
  const rule = { id: 'old', name: 'ConfirmedEventAutoCompleteRule', enabled: true, workflow: 'wf',
    process: { type: 'EventStatusLog', to: 'confirmed', dwellSeconds: 3600 } };
  pages.rules.push(rule);
  assert.equal((await prepareEventClock(call)).requiresFreeze, true);
  pages.rules.push({ id: 'new', name: 'ConfirmedEventEndAtRule', workflow: 'wf', enabled: true,
    query: { type: 'Event', where: { status: 'confirmed' } }, dueAt: { property: 'window.endAt', graceSeconds: 1800 } });
  await assert.rejects(prepareEventClock(call), /尚未冻结/);
  rule.enabled = false;
  assert.equal((await prepareEventClock(call)).mode, 'native');
  pages.rules[1].dueAt.graceSeconds = 3600;
  await assert.rejects(prepareEventClock(call));
  assert.deepEqual(writes, ['save_workflow', 'publish_workflow']);
});

test('改名、缺发布、参数变化、额外动作、错绑、重名和截断均禁止安装补全', async () => {
  for (const mutate of [
    p => { p.workflows[0].name = p.published_workflows[0].name = 'renamed'; },
    p => p.workflows.pop(),
    p => p.published_workflows.pop(),
    p => p.published_workflows[0].revision++,
    p => p.published_workflows[0].targetType = 'Task',
    p => p.workflows[0].steps[0].input.graceMinutes.literal++,
    p => p.workflows[0].steps[0].input.expectedRevision = { literal: 1 },
    p => p.workflows[0].steps.push({ action: 'Other' }),
    p => p.rules.push({ name: 'renamed', workflow: 'wf' }),
    p => p.rules.push({ name: 'ConfirmedEventAutoCompleteRule', workflow: 'other' }),
    p => p.workflows.push(structuredClone(p.workflows[0])),
  ]) {
    const { pages, call, writes } = installer();
    await prepareEventClock(call);
    mutate(pages);
    await assert.rejects(prepareEventClock(call));
    assert.deepEqual(writes, ['save_workflow', 'publish_workflow']);
  }
  await assert.rejects(prepareEventClock(async () => ({ items: [], hasMore: true })), /列表不完整/);
});

function nativeFixture() {
  const f = fixture();
  const { context, row } = f;
  row.enabled = false;
  f.head = { id: 'wf', name: row.workflowName, revision: 1, generation: '3', published: release, target: 'Event',
    exact: true, busy: false, hasTriggers: false };
  f.rules = [{ id: row.id, name: row.name, actor: owner, body: { workflow: 'wf' } }];
  const original = context.db.query;
  context.db.query = async (sql, args, tx) => {
    if (sql.includes(' AS exact')) return { rows: [structuredClone(f.head)] };
    if (sql.includes(' AS digest')) return { rows: structuredClone(f.rules) };
    return original(sql, args, tx);
  };
  f.page = { items: [{ ref: { type: 'Event', id: 'event' }, revision: 7,
    properties: { status: 'confirmed', window: { endAt: '2026-01-01T11:00:00Z' } } }] };
  context.Objects = class {
    async query(input) {
      assert.deepEqual(input, { type: 'Event', where: { status: 'confirmed' }, select: ['status', 'window'], limit: 100 });
      return f.page;
    }
  };
  f.writes = 0;
  context.automation = { rule: async () => { f.writes++; throw Error('unexpected save'); } };
  return f;
}

test('排空凭证、审批绑定、候选版本或冻结证据不匹配，均不迁移', async () => {
  for (const mutate of [
    f => f.context.binding.generation = '4',
    f => f.context.binding.legacyId = null,
    f => f.context.binding.nativeId = 'missing',
    f => f.head.busy = true,
    f => f.head.exact = false,
    f => f.head.published = 'other',
    f => f.row.enabled = true,
    f => f.row.cursor = 'new',
    f => f.rules.push({ name: 'renamed', actor: owner, body: { workflow: 'wf' } }),
    f => f.page.cursor = 'next',
    f => f.page.items[0].revision++,
    f => f.page.items[0].properties.window.endAt = 'invalid',
    f => f.context.requireDrain = async () => ({ compensationStopped: false }),
    f => f.context.requireDrain = async () => ({ maintenanceLocked: true, compensationStopped: true,
      indexersStopped: true, inFlight: 1, dueAtSupported: true }),
    f => f.save = async () => { throw Error('archive'); },
  ]) {
    const f = nativeFixture();
    const plan = await previewNativeEventClock(f.context);
    mutate(f);
    await assert.rejects(setNativeEventClock(f.context, plan, true, f.save));
    assert.equal(f.writes, 0);
    assert.deepEqual(f.archive, []);
  }
});

test('报错时只能按原清单停用，身份、排空、错误、水位和同数匹配集漂移均中止', async () => {
  for (const mutate of [
    f => f.context.principal.clientId = 'other',
    f => f.context.binding.nativeId = 'other',
    f => f.head.busy = true,
    f => f.head.published = 'other',
    f => f.rules[0].error = 'legacy fault',
    f => f.rules[1].actor = 'other',
    f => f.rules[1].error = 'new fault',
    f => f.rules[1].body.dueAt.graceSeconds++,
    f => f.rules[1].digest = 'new watermark',
    f => f.rules[1].matchDigest = 'replaced match',
    f => f.context.requireDrain = async () => ({ inFlight: 1 }),
  ]) {
    const f = nativeFixture();
    f.context.binding.nativeId = 'native';
    f.rules.push({
      id: 'native', name: 'ConfirmedEventEndAtRule', actor: owner, revision: 1, enabled: true,
      error: 'scan fault', matches: 1, matchDigest: 'old match', digest: 'old watermark',
      body: { name: 'ConfirmedEventEndAtRule', revision: 0, enabled: true, workflow: 'wf',
        query: { type: 'Event', where: { status: 'confirmed' } }, dueAt: { property: 'window.endAt', graceSeconds: 1800 } },
    });
    f.context.Objects = class { constructor() { throw Error('candidate reads unavailable'); } };
    await assert.rejects(previewNativeEventClock(f.context), /绑定/);
    const plan = await previewNativeEventClockStop(f.context);
    await assert.rejects(setNativeEventClock(f.context, plan, true, f.save), /停用预检/);
    mutate(f);
    await assert.rejects(setNativeEventClock(f.context, plan, false, f.save));
    assert.equal(f.statements.filter(sql => sql.startsWith('UPDATE')).length, 0);
    assert.deepEqual(f.archive, []);
  }
});
