// 仅由持有维护锁的发布控制器调用。此模块不创建数据库连接、不读取本机凭据、不注册作业。
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { eventClockBinding } from '../sync/event-clock.mjs';
import { buildScheduledLaunchdPlist } from './setup-personal-resident.mjs';

const ontology = 'PersonalLife';
const owner = 'sonic-personal';
const schema = 'eigos_personal_v100';
const legacy = 'ConfirmedEventAutoCompleteRule';
const flow = 'AutoCompletePastConfirmedEventWorkflow';
const trigger = { type: 'EventStatusLog', to: 'confirmed', dwellSeconds: 3600 };

export function eventClockPlist(homeDir, nodeBin, approvedFreeze) {
  const binding = eventClockBinding(approvedFreeze);
  return buildScheduledLaunchdPlist({
    label: 'com.mandonothing.personal-life.event-clock',
    runnerPath: join(homeDir, 'runtime/run-life-automation.sh'),
    args: ['--job', 'event-clock', '--apply', '--event-clock-binding', JSON.stringify(binding)], startIntervalSeconds: 300,
    homeDir, logsDir: join(homeDir, 'logs'), logFile: 'event-clock.log', nodeBin,
  });
}

function verifyBinding(rows, release) {
  assert.equal(rows.length, 1, '预期唯一旧规则');
  const [row] = rows;
  assert.equal(row.name, legacy);
  assert.deepEqual(row.process, trigger);
  assert.equal(row.workflowName, flow);
  assert.equal(row.published, release);
  assert.equal(row.match, true, '旧工作流或绑定已改变');
  assert.equal(row.busy, false, '等待在途任务自然排空');
  assert.equal(row.hasTriggers, false, '发现额外数据库触发器');
  assert.equal(row.hasMatches, false, '流程规则不应有对象匹配记录');
  return row;
}

async function capture(query, release) {
  // 只返回受控字段及整行摘要。保留 process_cursor、process_commit、revision 和完整 body。
  const rows = await query(`
    SELECT r.id,r.revision,r.enabled,r.name,r.body->'process' AS process,r.body->>'workflow' AS workflow,
      r.process_cursor::text AS cursor,r.process_commit::text AS "commit",
      encode(sha256(convert_to((to_jsonb(r)-'enabled')::text,'UTF8')),'hex') AS fingerprint,
      w.name AS "workflowName",w.published_release AS published,
      (w.revision=w.published_revision AND w.published_target='Event'
       AND w.published_body->'steps'=$4::jsonb AND w.body=w.published_body
       AND r.error IS NULL AND (r.actor_owner IS NULL OR r.actor_owner=r.owner)) AS match,
      EXISTS(SELECT FROM ${schema}.workflow_runs WHERE ontology=$1 AND owner=$2
        AND (process_trigger->>'ruleId'=r.id::text OR body->>'name'=w.name)
        AND state NOT IN ('expired','completed','canceled')) AS busy,
      EXISTS(SELECT FROM pg_trigger WHERE tgrelid='${schema}.object_rules'::regclass AND NOT tgisinternal) AS "hasTriggers",
      EXISTS(SELECT FROM ${schema}.rule_matches WHERE rule_id=r.id) AS "hasMatches"
    FROM ${schema}.object_rules r LEFT JOIN ${schema}.workflows w
      ON w.owner=r.owner AND w.ontology=r.ontology AND w.id::text=r.body->>'workflow'
    WHERE r.ontology=$1 AND r.owner=$2 AND r.name=$3`, [ontology, owner, legacy, JSON.stringify([{
      name: 'CompleteEventIfPastStep', action: 'CompleteEventIfPast',
      input: { event: { object: true }, expectedRevision: { property: '$revision' }, graceMinutes: { literal: 30 } },
    }])]);
  return { release, ...verifyBinding(rows, release) };
}

async function transaction({ db, Access, principal, metadata, release }, mutate) {
  assert.equal(db.schema, schema);
  assert.match(release, /^[a-f0-9]{64}$/);
  assert.equal(principal.owner, owner);
  assert.equal(principal.clientId, 'personal-operator');
  assert(['ontology:read', 'ontology:write'].every(scope => principal.scopes.includes(scope)));
  return db.withOwner(owner, () => db.transaction(async tx => {
    const query = async (sql, args = []) => (await db.query(sql, args, tx)).rows;
    if (!mutate) await query('SET TRANSACTION READ ONLY');
    await query("SET LOCAL lock_timeout='350ms'");
    await query("SET LOCAL statement_timeout='3500ms'");
    if (mutate) {
      const [lock] = await query('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS ok',
        [db.lockKey('publication', ontology)]);
      assert(lock.ok, '发布锁繁忙');
      await query(`LOCK TABLE ${schema}.object_rules,${schema}.workflow_runs,${schema}.rule_matches IN EXCLUSIVE MODE NOWAIT`);
      const tables = ['workflows', 'ontology', 'releases', 'security_epoch', 'security_memberships', 'resource_grants',
        'property_security', 'object_policies', 'ontology_projects', 'ontology_resource_projects'];
      await query('LOCK TABLE ' + tables.map(t => schema + '.' + t).join(',') + ' IN SHARE MODE NOWAIT');
    }
    return db.withTransactionOwner(tx, owner, async () => {
      const access = await Access.load(db, principal, tx);
      assert.equal(access.actorOwner, owner);
      access.requireWriteScope(owner);
      for (const grant of ['view_definition', 'manage_definition']) access.require(ontology, grant, ontology);
      const model = await metadata.active(ontology, tx, Boolean(mutate));
      assert(model.document.id === ontology && !model.scenario && model.release === release, '现役发布漂移');
      const before = await capture(query, release);
      if (!mutate) return before;
      await mutate(query, before);
      const after = await capture(query, release);
      assert.deepEqual(after, { ...before, enabled: false });
      return after;
    });
  }));
}

export const previewEventFreeze = context => transaction(context);

// 仅接受已在锁内核对的预检。归档回调必须独占创建文件并 fsync，遇到结果未知先查证，禁止自动重试。
export async function freezeEventRule(context, expected, archive) {
  assert.equal(expected.enabled, true);
  assert.equal(typeof archive, 'function');
  const result = await transaction(context, async (query, before) => {
    assert.deepEqual(before, expected, '预检后旧规则发生变化');
    const [stamp] = await query('SELECT pg_current_xact_id()::text AS xid,clock_timestamp() AS at');
    await archive('intent', { before, ...stamp });
    const changed = await query(`UPDATE ${schema}.object_rules SET enabled=false
      WHERE id=$1 AND revision=$2 AND ontology=$3 AND owner=$4 AND name=$5 AND enabled RETURNING id`,
      [before.id, before.revision, ontology, owner, legacy]);
    assert.deepEqual(changed, [{ id: before.id }]);
  });
  const actual = await previewEventFreeze(context);
  assert.deepEqual(actual, result, '提交后独立读回不一致');
  await archive('confirmed', actual);
  return actual;
}
