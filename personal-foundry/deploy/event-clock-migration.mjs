// 仅由持有维护锁的发布控制器调用。此模块不创建数据库连接、不读取本机凭据、不注册作业。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const ontology = 'PersonalLife';
const owner = 'sonic-personal';
const schema = 'eigos_personal_v100';
const legacy = 'ConfirmedEventAutoCompleteRule';
const flow = 'AutoCompletePastConfirmedEventWorkflow';
const trigger = { type: 'EventStatusLog', to: 'confirmed', dwellSeconds: 3600 };

const clock = 'ConfirmedEventEndAtRule';
const steps = [{
  name: 'CompleteEventIfPastStep', action: 'CompleteEventIfPast',
  input: { event: { object: true }, expectedRevision: { property: '$revision' }, graceMinutes: { literal: 30 } },
}];
const predicate = { type: 'Event', where: { status: 'confirmed' } };
const dueAt = { property: 'window.endAt', graceSeconds: 1800 };
const nativeSpec = workflow => structuredClone({ name: clock, revision: 0, enabled: true, workflow, query: predicate, dueAt });

// 安装器只交接。已有工作流不能因同名而重新发布，部分安装也不能自动补全。
export async function prepareEventClock(call) {
  async function list(name) {
    const result = await call('/ontology/services/' + name, {});
    assert(result.hasMore === false && Array.isArray(result.items), '日程规则或工作流列表不完整');
    return result.items;
  }
  const inspect = async () => {
    const workflows = (await list('workflows')).filter(w => w.name === flow ||
      w.steps?.some(step => step.action === 'CompleteEventIfPast'));
    const publications = (await list('published_workflows')).filter(w => w.name === flow ||
      workflows.some(draft => draft.id === w.id));
    const rules = (await list('rules')).filter(r => [legacy, clock].includes(r.name) ||
      workflows.some(w => r.workflow === w.id) || r.effect?.action === 'CompleteEventIfPast' ||
      (r.process?.type === 'EventStatusLog' && r.process.to === 'confirmed' && r.workflow) ||
      (r.query?.type === 'Event' && r.dueAt?.property === dueAt.property));
    if (!workflows.length && !publications.length && !rules.length) return null;
    assert(workflows.length === 1 && publications.length === 1, '日程工作流未完整安装或重名');
    const [draft] = workflows, [published] = publications;
    assert(draft.name === flow && published.name === flow && !draft.proposal && draft.id &&
      draft.id === published.id && draft.revision === published.revision && published.targetType === 'Event',
      '日程工作流发布或目标不一致');
    assert.deepEqual(draft.steps, steps);
    assert.equal(new Set(rules.map(r => r.name)).size, rules.length);
    for (const rule of rules) {
      assert(rule.id && typeof rule.enabled === 'boolean' && [legacy, clock].includes(rule.name) &&
        rule.workflow === draft.id && !rule.error &&
        !rule.effect && !rule.notify && !rule.onModified && rule.onRemoved === undefined, '日程规则绑定冲突');
      if (rule.name === legacy) {
        assert.deepEqual(rule.process, trigger);
        assert(!rule.query && !rule.dueAt);
      } else {
        assert(!rule.process);
        assert.deepEqual(rule.query, predicate);
        assert.deepEqual(rule.dueAt, dueAt);
      }
    }
    const prior = rules.find(r => r.name === legacy), current = rules.find(r => r.name === clock);
    assert(!current || !prior || prior.enabled === false, '原日程规则尚未冻结');
    return { workflowId: draft.id, revision: draft.revision, generation: draft.publicationGeneration,
      legacyId: prior?.id ?? null, nativeId: current?.id ?? null,
      mode: current?.enabled ? 'native' : 'preview', requiresFreeze: prior?.enabled === true };
  };
  const installed = await inspect();
  if (installed) return installed;
  const created = await call('/ontology/services/save_workflow', { name: flow, revision: 0,
    description: '确认日程结束满 30 分钟后完结，不表示已出席', steps: structuredClone(steps) });
  await call('/ontology/services/publish_workflow', { id: created.id, revision: created.revision, targetType: 'Event' });
  const result = await inspect();
  assert(result && result.workflowId === created.id && result.revision === created.revision &&
    !result.legacyId && !result.nativeId, '新装日程工作流读回不一致');
  return result;
}

function verifyBinding(rows, release) {
  assert.equal(rows.length, 1, '预期唯一旧规则');
  const [row] = rows;
  assert.equal(row.name, legacy);
  assert.deepEqual(row.process, trigger);
  assert.equal(row.workflowName, flow);
  assert.equal(row.published, release);
  assert(Number.isSafeInteger(row.workflowRevision) && row.workflowRevision > 0 && /^[1-9]\d*$/.test(row.generation));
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
      w.name AS "workflowName",w.revision AS "workflowRevision",w.published_release AS published,
      w.publication_generation::text AS generation,
      (w.revision=w.published_revision AND w.published_target='Event'
       AND w.published_body->'steps'=$4::jsonb AND NOT w.body ? 'proposal'
       AND w.body->>'name'=w.name AND r.body->>'name'=r.name AND NOT r.body ?| ARRAY['query','dueAt','effect','notify'] AND w.body=w.published_body
       AND r.error IS NULL AND (r.actor_owner IS NULL OR r.actor_owner=r.owner)
       AND NOT EXISTS (SELECT FROM ${schema}.workflows other WHERE other.owner=$2 AND other.ontology=$1
         AND other.id<>w.id AND (other.name=w.name OR other.body->'steps' @> '[{"action":"CompleteEventIfPast"}]'
           OR other.published_body->'steps' @> '[{"action":"CompleteEventIfPast"}]'))
       AND NOT EXISTS (SELECT FROM ${schema}.object_rules other WHERE other.owner=$2 AND other.ontology=$1
         AND other.id<>r.id AND (other.body->>'workflow'=w.id::text OR other.name=$5
           OR other.body->'effect'->>'action'='CompleteEventIfPast'
           OR other.body->'query'->>'type'='Event' AND other.body->'dueAt'->>'property'='window.endAt')
         AND (r.enabled OR other.name<>$5))) AS match,
      EXISTS(SELECT FROM ${schema}.workflow_runs WHERE ontology=$1 AND owner=$2
        AND (process_trigger->>'ruleId'=r.id::text OR workflow_id=w.id OR body->>'name'=w.name)
        AND state NOT IN ('expired','completed','canceled')) AS busy,
      EXISTS(SELECT FROM pg_trigger WHERE tgrelid='${schema}.object_rules'::regclass AND NOT tgisinternal) AS "hasTriggers",
      EXISTS(SELECT FROM ${schema}.rule_matches WHERE rule_id=r.id) AS "hasMatches"
    FROM ${schema}.object_rules r LEFT JOIN ${schema}.workflows w
      ON w.owner=r.owner AND w.ontology=r.ontology AND w.id::text=r.body->>'workflow'
    WHERE r.ontology=$1 AND r.owner=$2 AND (r.name=$3 OR r.body->'process' @> '{"type":"EventStatusLog","to":"confirmed"}'
      AND (r.body ? 'workflow' OR r.body ? 'effect'))`, [ontology, owner, legacy, JSON.stringify(steps), clock]);
  return { release, ...verifyBinding(rows, release) };
}

async function transaction(context, mutate, read = capture) {
  const { db, Access, principal, metadata, release } = context;
  assert([schema, '"' + schema + '"'].includes(db.schema));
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
      const runtime = { context, access, model, tx };
      const before = await read(query, release, runtime);
      if (!mutate) return before;
      const expectedAfter = await mutate(query, before, runtime);
      const after = await read(query, release, runtime);
      expectedAfter(after);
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
    assert(context.binding?.workflowId === before.workflow && context.binding.legacyId === before.id &&
      context.binding.revision === before.workflowRevision && context.binding.generation === before.generation &&
      context.binding.nativeId === null, '旧日程规则未获安装清单确认');
    await verifyDrain(context);
    const [stamp] = await query('SELECT pg_current_xact_id()::text AS xid,clock_timestamp() AS at');
    await archive('intent', { before, ...stamp });
    const changed = await query(`UPDATE ${schema}.object_rules SET enabled=false
      WHERE id=$1 AND revision=$2 AND ontology=$3 AND owner=$4 AND name=$5 AND enabled RETURNING id`,
      [before.id, before.revision, ontology, owner, legacy]);
    assert.deepEqual(changed, [{ id: before.id }]);
    return after => assert.deepEqual(after, { ...before, enabled: false });
  });
  const actual = await previewEventFreeze(context);
  assert.deepEqual(actual, result, '提交后独立读回不一致');
  await archive('confirmed', actual);
  return actual;
}

// binding 来自发布控制器保留的安装清单。只有明确记录 legacyId:null 的新装可无旧规则。
async function captureNative(query, release, { context, access, model, tx }, disableOnly = false) {
  const { binding, Objects, db } = context;
  const heads = await query(`
    SELECT id,name,revision,publication_generation::text AS generation,
      published_release AS published,published_target AS target,
      (body=published_body AND revision=published_revision AND body->>'name'=name
        AND body->'steps'=$4::jsonb AND NOT body ? 'proposal') AS exact,
      EXISTS(SELECT FROM ${schema}.workflow_runs WHERE ontology=$1 AND owner=$2
        AND (workflow_id=w.id OR body->>'name'=$3 OR request_id LIKE 'rule:due:%')
        AND state NOT IN ('expired','completed','canceled')) AS busy,
      EXISTS(SELECT FROM pg_trigger WHERE tgrelid='${schema}.object_rules'::regclass AND NOT tgisinternal) AS "hasTriggers"
    FROM ${schema}.workflows w WHERE ontology=$1 AND owner=$2 AND
      (name=$3 OR body->'steps' @> '[{"action":"CompleteEventIfPast"}]'
        OR published_body->'steps' @> '[{"action":"CompleteEventIfPast"}]')`,
  [ontology, owner, flow, JSON.stringify(steps)]);
  assert.equal(heads.length, 1, '日程工作流缺失、改名或重复');
  const [head] = heads;
  assert(head.exact && head.name === flow && head.target === 'Event' && head.published === release &&
    !head.busy && !head.hasTriggers, '日程工作流未排空或发布不一致');
  assert(binding && binding.workflowId === head.id && binding.revision === head.revision &&
    binding.generation === head.generation && /^[1-9]\d*$/.test(head.generation), '日程工作流绑定已改变');
  const rows = await query(`
    SELECT id,name,body,enabled,revision,error,coalesce(actor_owner,owner) AS actor,
      encode(sha256(convert_to((to_jsonb(r)-'enabled')::text,'UTF8')),'hex') AS digest,
      (SELECT count(*)::int FROM ${schema}.rule_matches WHERE rule_id=r.id) AS matches,
      (SELECT encode(sha256(convert_to(jsonb_agg(to_jsonb(m) ORDER BY to_jsonb(m))::text,'UTF8')),'hex')
        FROM ${schema}.rule_matches m WHERE rule_id=r.id) AS "matchDigest"
    FROM ${schema}.object_rules r WHERE ontology=$1 AND owner=$2 AND
      (name IN ($3,$4) OR body->>'workflow'=$5 OR body->'effect'->>'action'='CompleteEventIfPast'
       OR body->'process' @> '{"type":"EventStatusLog","to":"confirmed"}' AND body ? 'workflow'
       OR body->'query'->>'type'='Event' AND body->'dueAt'->>'property'='window.endAt')`,
  [ontology, owner, legacy, clock, head.id]);
  assert.equal(new Set(rows.map(r => r.name)).size, rows.length);
  for (const r of rows) assert([legacy, clock].includes(r.name) &&
    (r.error == null || (disableOnly && r.name === clock)) && r.actor === owner &&
    r.body.workflow === head.id, '额外触发、绑定或执行身份不一致');
  const prior = rows.find(r => r.name === legacy);
  assert.equal(prior?.id ?? null, binding.legacyId, '原规则缺失或遭替换');
  const frozen = prior ? await capture(query, release) : null;
  if (prior) assert.equal(frozen.workflow, head.id);
  assert(!frozen || frozen.enabled === false, '旧日程触发尚未冻结');
  const current = rows.find(r => r.name === clock) ?? null;
  if (current) {
    assert.deepEqual(current.body, nativeSpec(head.id));
    assert.equal(current.revision, 1);
  }
  assert.equal(current?.id ?? null, binding.nativeId, '原生规则缺失或遭替换');
  // 故障态只允许停用原绑定。错误和水位保存在整行指纹里，不依赖故障中的候选读取。
  if (disableOnly) {
    assert(current, '原生规则不存在，无法停用');
    return { release, head, frozen, current, disableOnly: true };
  }
  const graph = new Objects(db, model, access, tx);
  const page = await graph.query({ ...predicate, select: ['status', 'window'], limit: 100 });
  // 首次扫描也会处理已过期的活动。固定对象、版本和时间，避免同样数量掩盖候选替换。
  if (!current) assert(!page.cursor && page.items.length <= 100, 'confirmed 全集超过原生上限');
  const candidates = page.items.map(row => {
    const end = row.properties.window?.endAt;
    assert(row.ref.type === 'Event' && row.ref.id && Number.isSafeInteger(row.revision) &&
      row.properties.status === 'confirmed' && typeof end === 'string' &&
      /(Z|[+-]\d\d:\d\d)$/.test(end) && Number.isFinite(Date.parse(end)), '日程版本或结束时间不可核验');
    return JSON.stringify([row.ref.id, row.revision, end]);
  }).sort();
  return { release, head, frozen, current, confirmed: candidates.length, hasMore: Boolean(page.cursor),
    candidateDigest: createHash('sha256').update(JSON.stringify(candidates)).digest('hex') };
}

export const previewNativeEventClock = context => transaction(context, undefined, captureNative);
const captureStop = (query, release, runtime) => captureNative(query, release, runtime, true);
export const previewNativeEventClockStop = context => transaction(context, undefined, captureStop);

// requireDrain 须在持有双锁、停止补偿和索引器并清点所有属主在途请求之后返回。
async function verifyDrain(context) {
  assert.deepEqual(await context.requireDrain(), {
    maintenanceLocked: true, compensationStopped: true, indexersStopped: true, inFlight: 0, dueAtSupported: true,
  });
}

export async function setNativeEventClock(context, expected, enable, archive) {
  assert.equal(typeof enable, 'boolean');
  assert.equal(typeof archive, 'function');
  assert.equal(typeof context.requireDrain, 'function');
  if (enable) assert(!expected.disableOnly, '停用预检不得用于开通');
  const read = expected.disableOnly ? captureStop : captureNative;
  const next = { ...context, binding: { ...context.binding } };
  const result = await transaction(next, async (query, before, { access, model, tx }) => {
    assert.deepEqual(before, expected, '预检后绑定或游标发生变化');
    await verifyDrain(context);
    if (enable) assert(!before.hasMore && before.confirmed <= 100, 'confirmed 全集超过原生上限');
    if (before.current?.enabled === enable) return after => assert.deepEqual(after, before);
    assert(enable ? !before.current : before.current?.enabled, '禁止自动重置已冻结的原生规则或部分安装');
    const [stamp] = await query('SELECT pg_current_xact_id()::text AS xid,clock_timestamp() AS at');
    await archive('intent', { before, enable, ...stamp });
    if (enable) {
      const created = await context.automation.rule(access, model, nativeSpec(before.head.id), tx);
      assert(created.id && created.revision === 1);
      next.binding.nativeId = created.id;
    } else {
      const changed = await query(`UPDATE ${schema}.object_rules SET enabled=false
        WHERE id=$1 AND revision=$2 AND ontology=$3 AND owner=$4 AND name=$5 AND enabled RETURNING id`,
      [before.current.id, before.current.revision, ontology, owner, clock]);
      assert.deepEqual(changed, [{ id: before.current.id }]);
    }
    return after => {
      assert.deepEqual(after, { ...before, current: enable ? after.current : { ...before.current, enabled: false } });
      assert.equal(after.current.enabled, enable);
      if (enable) assert.equal(after.current.matches, 0);
    };
  }, read);
  const actual = await transaction(next, undefined, read);
  assert.deepEqual(actual, result, '原生规则独立读回不一致');
  if (expected.current?.enabled !== enable) await archive('confirmed', actual);
  return actual;
}
