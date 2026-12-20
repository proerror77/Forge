import assert from 'node:assert/strict';
import test from 'node:test';
import { eventClockPlist, freezeEventRule, previewEventFreeze } from './event-clock-migration.mjs';

const release = 'a'.repeat(64);
const owner = 'sonic-personal';
function fixture() {
  const row = {
    name: 'ConfirmedEventAutoCompleteRule', workflowName: 'AutoCompletePastConfirmedEventWorkflow',
    process: { type: 'EventStatusLog', to: 'confirmed', dwellSeconds: 3600 },
    id: 'rule-1', enabled: true, revision: 1, published: release, cursor: '5599', commit: '43',
    fingerprint: 'a'.repeat(64), match: true, hasMatches: false, busy: false, hasTriggers: false,
  };
  const statements = [], archive = [];
  const context = {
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

test('仅生成本机独立作业配置，不启动排程', () => {
  const approved = { release, enabled: false, name: 'ConfirmedEventAutoCompleteRule',
    id: '11223344-1234-4567-8989-123456789000', revision: 3, workflow: '88888888-2222-3333-4444-555555555555' };
  assert.throws(() => eventClockPlist('/tmp/personal', '/tmp/node'));
  assert.throws(() => eventClockPlist('/tmp/personal', '/tmp/node', { ...approved, enabled: true }));
  const spec = eventClockPlist('/tmp/personal', '/tmp/node', approved);
  assert(spec.includes(approved.id) && spec.includes(release) && spec.includes(approved.workflow));
  assert.match(spec, /&quot;revision&quot;:3/);
  assert.match(spec, /event-clock<\/string>/);
  assert.match(spec, /<integer>300<\/integer>/);
  assert.doesNotMatch(spec, /meeting-reminder|morning-brief|process-alerts|life-sync/);
});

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
