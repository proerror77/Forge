// Read-only maintenance helper. The operator supplies an authenticated, pinned Foundry
// graph and a REPEATABLE READ READ ONLY transaction. Never apply a plan from this report.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { FIELD_AUTHORITY_WORKFLOWS, FIELD_AUTHORITY_AUTOMATE_RULES, UNFILTERED_FIELD_AUTHORITY_AUTOMATE_RULES } from './field-authority-automation.mjs';
import { SEO_GEO_WORKFLOWS, SEO_GEO_AUTOMATE_RULES } from './activate-v080-seo-geo.mjs';

const actions = new Map([
  ['rule-reconcile-evidence-links', 'ReconcileSourceLinks'],
  ['rule-reconcile-organization-links', 'ReconcileTargetLinks'],
  ['rule-reconcile-schedule-event-links', 'ReconcileSourceLinks'],
  ['rule-seo-index-regression', 'HandleSeoIndexRegression'],
  ['PendingCommunicationIntakeTriageRule', 'TriageCommunicationIntake'],
  ['AutoScoreNewCommunicationIntakeMlRule', 'RecordCommunicationIntakePriorityScore'],
]);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Accept only the original watch and the page-role migration. Pin the exact
// preimage so rollback cannot silently switch between the two histories.
function legacySeoWatch(input) {
  const properties = ['indexStatus', 'canonicalOk'];
  if (input?.watch?.[0]?.properties?.length === 3) properties.push('pageRole');
  const expected = { watch: [{ path: [], properties }], includeAdded: false };
  assert.deepEqual(input, expected);
  return expected;
}

export function candidateFor(rule) {
  assert.equal(rule.enabled, false, 'rule must be frozen');
  const { name, body } = rule;
  assert.equal(name, body.name);
  assert.ok(actions.has(name) && body.workflow && !body.notify && !body.effect && !body.onRemoved);
  const change = structuredClone(body);
  if (name === 'rule-reconcile-evidence-links') {
    const previous = UNFILTERED_FIELD_AUTHORITY_AUTOMATE_RULES.find(r => r.name === name);
    assert.deepEqual(body.query, { ...previous.query, where: {} });
    assert.deepEqual(body.onModified, previous.onModified);
    change.query = { ...FIELD_AUTHORITY_AUTOMATE_RULES.find(r => r.name === name).query, where: {} };
  }
  if (name === 'rule-seo-index-regression') {
    assert.deepEqual(body.query, { type: 'WebPage', where: {} });
    legacySeoWatch(body.onModified);
    change.onModified = structuredClone(SEO_GEO_AUTOMATE_RULES.find(r => r.name === name).onModified);
  }
  return change;
}

export async function inspectFrozenRule({ graph, automation, saveRuleSchema, name, release, expectedPin }) {
  const { client, access, owner, model } = graph;
  const db = automation.db;
  assert.ok(db.schema === '"eigos_v030"' && model.document.id === 'MDNCompany' && model.release === release);
  const query = async (sql, args = []) => (await db.query(sql, args, client)).rows;
  const [mode] = await query("select current_setting('transaction_read_only') ro, current_setting('transaction_isolation') isolation");
  assert.deepEqual(mode, { ro: 'on', isolation: 'repeatable read' });
  access.requireReadScope(owner);
  access.requireWriteScope(owner);
  const rows = await query(`select r.*, encode(sha256(convert_to(to_jsonb(r)::text,'UTF8')),'hex') pin
    from eigos_v030.object_rules r where owner=$1 and ontology='MDNCompany' and name=$2`, [owner, name]);
  assert.equal(rows.length, 1);
  const [rule] = rows;
  assert.ok(rule.pin === expectedPin && (!rule.actor_owner || rule.actor_owner === owner), 'changed rule or actor');
  const candidate = candidateFor(rule);
  const input = saveRuleSchema.parse(candidate);
  const { definition, publication } = await automation.ruleDefinition(input, graph);
  assert.ok(publication?.published_release === release && !definition.proposal && definition.steps.length === 1);
  assert.equal(definition.steps[0].action, actions.get(name));
  automation.authorize(access, model, definition.steps);
  const visibility = access.visibilityDigest;
  const [head] = await query('select max(commit_seq)::text tip from eigos_v030.change_commits where owner=$1', [owner]);
  const bucket = [];
  const seen = new Set();
  let pos = { commit: rule.process_commit, sequence: rule.process_cursor };
  for (let i = 0; ; i++) {
    assert.ok(i < 50, 'incomplete window');
    const plan = input.process
      ? await automation.planProcessScan(graph, rule, pos, input, definition)
      : await automation.planMatchScan(graph, { ...rule, reconcile_due: true }, input, definition);
    assert.ok(!plan.notificationsToInsert.length && !plan.matchesToUnmatch.length, 'notification or previous matches need review');
    assert.ok(plan.runsToInsert.length <= 100, 'oversize batch');
    for (const run of plan.runsToInsert) {
      const ref = run.objectRef;
      const identity = hash([ref.type, ref.id]);
      assert.ok(!seen.has(identity), 'duplicate target or transition');
      seen.add(identity);
      assert.ok(run.owner === owner && run.release === release && run.workflowId === input.workflow);
      const row = await graph.read(ref);
      assert.ok(Number.isSafeInteger(row.revision) && row.revision > 0);
      bucket.push({ type: ref.type, id: ref.id, revision: row.revision, requestId: run.requestId });
    }
    if (!plan.moreBacklog) break;
    assert.ok(input.process && plan.processCommit && plan.processCursor);
    pos = { commit: plan.processCommit, sequence: plan.processCursor };
  }
  // Check across every rule, including legacy runs with no process_trigger. Never export object IDs.
  const [risk] = await query(`with candidates as (
      select * from jsonb_to_recordset($1::jsonb) as c(type text, id text, "requestId" text)
    ) select count(*)::int historical,
      count(*) filter (where w.state='canceled')::int canceled,
      count(*) filter (where w.state='completed')::int completed
    from candidates c join eigos_v030.workflow_runs w on w.ontology='MDNCompany' and w.owner=$2 and
      (w.request_id=c."requestId" or (w.object_ref->>'type'=c.type and w.object_ref->>'id'=c.id))`,
    [JSON.stringify(bucket), owner]);
  await access.refresh(client);
  assert.ok(await access.canReturn(access.dataRequirements(), client) && visibility === access.visibilityDigest);
  const digest = hash([release, rule.pin, publication, candidate, visibility, head.tip,
    bucket.sort((a, b) => a.requestId.localeCompare(b.requestId)), risk]);
  return { name, release, rulePin: rule.pin, tip: head.tip, planned: bucket.length, ...risk,
    digest, dispatchAllowed: false };
}

// 仅比较同一只读快照导出的原始行。matchesDigest 必须覆盖按 type,id 排序的所有匹配行。
// 此处不生成 SQL、签名或执行许可。回退仅允许已冻结且恰好前进一个版本的同一规则。
export function reviewFrozenMigration({ owner, release, rule, workflow, matchesDigest }, rollbackOf = null) {
  const evidence = rule.name === 'rule-reconcile-evidence-links';
  assert.ok(evidence || rule.name === 'rule-seo-index-regression');
  const def = (evidence ? FIELD_AUTHORITY_AUTOMATE_RULES : SEO_GEO_AUTOMATE_RULES).find(r => r.name === rule.name);
  const { targetType, ...spec } = (evidence ? FIELD_AUTHORITY_WORKFLOWS : SEO_GEO_WORKFLOWS)
    .find(w => w.name === def.workflowName);
  assert.ok(owner && [release, matchesDigest].every(v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)));
  for (const row of [rule, workflow]) {
    assert.ok(row.id && row.owner === owner && row.ontology === 'MDNCompany');
    assert.ok(Number.isSafeInteger(row.revision) && row.revision > 0);
  }
  assert.ok(rule.enabled === false && (!rule.actor_owner || rule.actor_owner === owner));
  assert.ok(workflow.name === spec.name && workflow.published_release === release &&
    workflow.published_target === (targetType ?? 'WebPage') && workflow.published_revision === workflow.revision,
    'draft and publication must agree');
  for (const raw of [workflow.body, workflow.published_body]) {
    const { id, revision, ...body } = raw;
    assert.ok(!id || id === workflow.id);
    assert.deepEqual(body, spec);
  }
  const { body, revision, ...frozen } = rule;
  const { id, revision: inputRevision, enabled, ...definition } = body;
  assert.ok((!id || id === rule.id) && typeof enabled === 'boolean');
  const { workflowName, enabled: defaultEnabled, query, ...target } = def;
  const after = { ...target, workflow: workflow.id, query: { where: {}, ...query } };
  const field = evidence ? 'query' : 'onModified';
  const before = { ...after, [field]: evidence ? { type: 'Evidence', where: {} }
    : legacySeoWatch(rollbackOf ? rollbackOf.before : definition.onModified) };
  assert.deepEqual(definition, rollbackOf ? after : before);
  const plan = {
    name: rule.name, release, ruleId: rule.id, priorRevision: rollbackOf ? revision - 1 : revision,
    field, before: before[field], after: after[field],
    preserved: hash([frozen, id, inputRevision, enabled, matchesDigest, workflow, ...(evidence ? [] : [before[field]])]),
    dispatchAllowed: false,
  };
  if (rollbackOf) {
    assert.ok(revision > 1);
    assert.deepEqual(plan, rollbackOf, 'rollback preimage changed');
    return { ...plan, direction: 'rollback', expectedRevision: revision };
  }
  return plan;
}
