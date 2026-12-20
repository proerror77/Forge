import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deriveEditPolicies } from '../implementation.mjs';
import { ontology } from '../ontology.mjs';
import {
  applyFieldAuthority,
  buildOverrideReport,
  inspectCrmWriteback,
  planMergedAliasBackfill,
  reconcileBackfillRequestId,
  saveFieldAuthorityAutomation,
} from './apply-field-authority.mjs';
import { applyEditPolicies, LEGACY_EDIT_POLICIES } from './edit-policies.mjs';
import { FIELD_AUTHORITY_WORKFLOWS, FIELD_AUTHORITY_AUTOMATE_RULES, LEGACY_SOURCE_LINK_WORKFLOW } from './field-authority-automation.mjs';

const DB = Object.freeze({ name: 'db' });
const ACCESS = Object.freeze({ name: 'access' });
const AT = '2026-12-01T00:00:00.000Z';

/** 按本体文档构造的模型替身，接口与引擎模型的 object()/action() 一致。 */
function ontologyModel({ withoutTypes = [], withoutActions = [] } = {}) {
  const objects = new Map(ontology.objectTypes.filter(o => !withoutTypes.includes(o.apiName)).map(o => [o.apiName, o]));
  const actions = new Set(ontology.actionTypes.map(a => a.apiName).filter(name => !withoutActions.includes(name)));
  return {
    functions: new Map(ontology.functionTypes.map(fn => [fn.apiName, fn])),
    object(name) {
      if (!objects.has(name)) throw new Error(`Unknown ontology resource ${name}`);
      return objects.get(name);
    },
    action(name) {
      if (!actions.has(name)) throw new Error(`Unknown ontology resource ${name}`);
      return { apiName: name };
    },
  };
}

function recordingSetConflictPolicy(calls, log) {
  return async (...args) => {
    calls.push(args);
    log?.push(`policy:${args[3]}`);
    const [, , , type, policy, options] = args;
    return { type, policy, ...options };
  };
}

test('旧策略只设两个类型且传空映射', async () => {
  const calls = [];
  const model = ontologyModel();
  const applied = await applyEditPolicies(DB, ACCESS, model, recordingSetConflictPolicy(calls), { fieldAuthority: false });
  assert.deepEqual(calls, [
    [DB, ACCESS, model, 'Organization', 'user_wins', { propertyPolicies: {}, sourcePriorities: {} }],
    [DB, ACCESS, model, 'Person', 'user_wins', { propertyPolicies: {}, sourcePriorities: {} }],
  ]);
  assert.equal(applied.length, 2);
  assert.deepEqual(LEGACY_EDIT_POLICIES.map(({ type, policy }) => [type, policy]), [['Organization', 'user_wins'], ['Person', 'user_wins']]);
});

test('字段权威策略逐类型下发完整映射', async () => {
  const calls = [];
  const model = ontologyModel();
  const applied = await applyEditPolicies(DB, ACCESS, model, recordingSetConflictPolicy(calls), { fieldAuthority: true });
  assert.equal(calls.length, 9);
  for (const call of calls) {
    assert.equal(call[0], DB);
    assert.equal(call[1], ACCESS);
    assert.equal(call[2], model);
    assert.deepEqual(Object.keys(call[5]).sort(), ['propertyPolicies', 'sourcePriorities']);
  }
  assert.deepEqual(
    calls.map(([, , , type, policy, options]) => ({ type, policy, ...options })),
    deriveEditPolicies(),
  );
  assert.equal(applied.length, 9);
});

test('模型缺类型时报错', async () => {
  const calls = [];
  await assert.rejects(
    applyEditPolicies(DB, ACCESS, ontologyModel({ withoutTypes: ['WebPage'] }), recordingSetConflictPolicy(calls), { fieldAuthority: true }),
    /WebPage/,
  );
  assert.equal(calls.length, 0, '任何类型校验失败时一条策略都不写');
});

test('报告只列来源对象上的来源字段', () => {
  const report = buildOverrideReport([
    {
      type: 'Organization',
      id: 'org-acc_1',
      overrides: { name: { value: '人工名称', at: AT }, legalName: { value: '合同名称', at: AT } },
      properties: { name: '人工名称' },
    },
    { type: 'Organization', id: 'org-acme', overrides: { name: { value: 'Acme', at: AT } }, properties: { name: 'Acme' } },
  ]);
  assert.deepEqual(report, {
    items: [{ type: 'Organization', field: 'name', writer: 'CrmOrganizationSource', count: 1, sampleIds: ['org-acc_1'] }],
  });
});

test('报告样例最多三个，证据按前缀归到实际来源，已删除对象和商机不计入', () => {
  const rows = ['org-acc_1', 'org-acc_2', 'org-acc_3', 'org-par_4'].map(id => ({
    type: 'Organization', id, overrides: { aliases: { value: ['人工别名'], at: AT } }, properties: {},
  }));
  rows.push(
    { type: 'Evidence', id: 'ev-funnel-001', overrides: { notes: { value: '人工备注', at: AT } }, properties: {} },
    { type: 'Evidence', id: 'ev-min-001', overrides: { notes: { at: AT } }, properties: {} },
    { type: 'Evidence', id: 'ev-mdn-001', overrides: { notes: { value: 'MDN 证据', at: AT } }, properties: {} },
    { type: 'Person', id: 'person-con_9', deleted: true, overrides: { name: { value: '已删除', at: AT } }, properties: {} },
    {
      type: 'Opportunity', id: 'opp-crm-1', overrides: { name: { value: 'CRM 写入', at: AT } },
      properties: { sourceSystem: 'operation_forge_crm' },
    },
  );
  assert.deepEqual(buildOverrideReport(rows).items, [
    { type: 'Evidence', field: 'notes', writer: 'GrowthFunnelAttributionSource', count: 1, sampleIds: ['ev-funnel-001'] },
    { type: 'Evidence', field: 'notes', writer: 'MeetingMinutesSource', count: 1, sampleIds: ['ev-min-001'] },
    { type: 'Organization', field: 'aliases', writer: 'CrmOrganizationSource', count: 4, sampleIds: ['org-acc_1', 'org-acc_2', 'org-acc_3'] },
  ]);
});

test('合并名称回填只处理 CRM 目标，并保留已写进 aliases 的旧合并名称', () => {
  const plan = planMergedAliasBackfill([
    {
      // 旧合并把“乙分公司”写进了 CRM 组织的 aliases；切换策略后 aliases 会回到 CRM 的值，所以要记进 mergedAliases。
      target: { id: 'org-acc_1', revision: 4, properties: { name: '甲公司', aliases: ['甲', '乙分公司'], mergedAliases: ['旧名'] } },
      merged: [{ id: 'org-yi', properties: { name: '乙分公司', aliases: ['乙', '甲公司'], mergedAliases: [] } }],
    },
    {
      target: { id: 'org-acme', revision: 2, properties: { name: 'Acme', aliases: ['Acme Ltd'] } },
      merged: [{ id: 'org-acme-old', properties: { name: 'Acme Ltd' } }],
    },
    {
      target: { id: 'org-acc_2', revision: 1, properties: { name: '丙', mergedAliases: ['丁'] } },
      merged: [{ id: 'org-ding', properties: { name: '丁' } }],
    },
  ]);
  assert.deepEqual(plan, [
    { organization: { type: 'Organization', id: 'org-acc_1' }, expectedRevision: 4, mergedAliases: ['乙', '乙分公司', '旧名'] },
  ]);
});

function fakeGateway(data, log) {
  const ids = { workflow: 0, rule: 0 };
  const saved = { workflows: [], rules: [] };
  return {
    saved,
    async queryAll(type) {
      return data[type] ?? [];
    },
    async follow(objectRef, link, targetType) {
      assert.equal(targetType, 'Organization');
      return data.follow?.[`${objectRef.id}:${link}`] ?? [];
    },
    async evaluate(name, { object }) {
      assert.equal(name, 'InspectSourceLinks');
      return {
        object,
        differences: object.id === 'sched-1'
          ? [{ field: 'ownerPersonId', sourceId: 'person-missing', issue: 'target_missing_or_unreadable' }]
          : [],
      };
    },
    async action(name, requestId, input) {
      log.push(`action:${name}:${requestId}`);
      return input.organization ?? input.object;
    },
    async svc(op, body = {}) {
      if (op === 'workflows' || op === 'rules') return { items: saved[op] };
      if (op === 'workbench_access') return { canPublishWorkflows: true };
      if (op === 'published_workflows') return { items: saved.workflows.filter(w => w.publication)
        .map(w => ({ id: w.id, ...w.publication })) };
      if (op === 'save_workflow') {
        log.push(`svc:save_workflow:${body.name}`);
        const item = { ...body, id: `wf-${++ids.workflow}`, revision: 1 };
        saved.workflows.push(item);
        return item;
      }
      if (op === 'publish_workflow') {
        log.push(`svc:publish_workflow:${body.id}`);
        const item = saved.workflows.find(w => w.id === body.id);
        assert.equal(item.revision, body.revision);
        item.publication = { revision: body.revision, targetType: body.targetType };
        return body;
      }
      if (op === 'save_rule') {
        log.push(`svc:save_rule:${body.name}`);
        const workflow = saved.workflows.find(w => w.id === body.workflow);
        assert.equal(workflow.publication?.targetType, body.query.type);
        const item = { ...body, query: { where: {}, ...body.query }, id: `rule-${++ids.rule}`, revision: 1 };
        saved.rules.push(item);
        return item;
      }
      throw new Error(`unexpected service ${op}`);
    },
  };
}

/** 网关查询结果的形状与引擎一致：{ ref: { type, id }, revision, properties }。 */
const item = (type, id, properties, revision = 1) => ({ ref: { type, id }, revision, properties });
const APPLY_DATA = {
  Organization: [
    item('Organization', 'org-acc_1', { name: '甲公司', aliases: ['乙分公司'] }, 4),
    item('Organization', 'org-yi', { name: '乙分公司' }, 2),
  ],
  Person: [item('Person', 'person-sonic', { name: 'Sonic' })],
  Opportunity: [item('Opportunity', 'opp-1', { name: '商机' })],
  ScheduleEvent: [
    item('ScheduleEvent', 'sched-1', { ownerPersonId: 'person-missing', matchedOrganizationId: 'org-acc_1' }),
  ],
  Evidence: [
    item('Evidence', 'ev-min-1', { matchedOpportunityId: 'opp-1' }),
    item('Evidence', 'ev-mdn-2', { matchedOpportunityId: 'opp-1' }),
  ],
  follow: { 'org-acc_1:mergedAliases': [item('Organization', 'org-yi', { name: '乙分公司' }, 2)] },
};

test('上线预先发布工作流，再补合并名称、切换策略、绑定规则和回填', async () => {
  const log = [];
  const calls = [];
  const gateway = fakeGateway(APPLY_DATA, log);
  const summary = await applyFieldAuthority({
    db: DB,
    access: ACCESS,
    model: ontologyModel(),
    setConflictPolicy: recordingSetConflictPolicy(calls, log),
    gateway,
    pipelineInputDir: writebackDir({ mdnOrganization: false }),
  });
  const backfillAt = log.findIndex(line => line.startsWith('action:ReconcileSourceLinks:'));
  assert.deepEqual(log.slice(0, backfillAt), [
    ...FIELD_AUTHORITY_WORKFLOWS.flatMap(({ name }, i) => [`svc:save_workflow:${name}`, `svc:publish_workflow:wf-${i + 1}`]),
    'action:UpdateOrganizationProfile:field-authority-merged-aliases-org-acc_1-r4',
    ...deriveEditPolicies().map(({ type }) => `policy:${type}`),
    ...FIELD_AUTHORITY_AUTOMATE_RULES.map(({ name }) => `svc:save_rule:${name}`),
  ]);
  assert.equal(log.length - backfillAt, 2);
  for (const [i, rule] of gateway.saved.rules.entries()) {
    assert.equal(rule.workflow, `wf-${i + 1}`);
    assert.equal(Object.hasOwn(rule, 'workflowName'), false);
  }
  assert.deepEqual(summary.mergedAliases, { targetsWithMerges: 1, updated: ['org-acc_1'] });
  assert.deepEqual(summary.policies, deriveEditPolicies().map(({ type }) => type));
  assert.deepEqual(summary.reconciled, { ScheduleEvent: 1, Evidence: 1, failed: [] });
  assert.deepEqual(summary.unresolved, [
    { object: { type: 'ScheduleEvent', id: 'sched-1' }, field: 'ownerPersonId', sourceId: 'person-missing', issue: 'target_missing_or_unreadable' },
  ]);
});

/** D1 回写文件（pipeline-inputs 目录）：组织文件里可放一个 MDN 登记的组织；备注带引号、逗号和换行，换行后像一行 MDN 组织。 */
function writebackDir({ mdnOrganization = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fa-writeback-'));
  const orgRows = ['externalId,id,name,notes', 'crm:1,org-acc_1,甲,"第一行\nx,org-trap,假行, 含逗号 ""引号"""'];
  if (mdnOrganization) orgRows.push('org-mandonothing,org-mandonothing,MDN,');
  writeFileSync(join(dir, 'crm_organizations.csv'), `${orgRows.join('\n')}\n`);
  writeFileSync(join(dir, 'crm_persons.csv'), 'externalId,id,name\ncrm:9,person-con_9,张三\n');
  return dir;
}

test('报告列出 CRM 回写文件里 MDN 登记的对象', () => {
  assert.deepEqual(inspectCrmWriteback(writebackDir()), [
    { file: 'crm_organizations.csv', type: 'Organization', rows: 2, mdnObjects: 1, sampleIds: ['org-mandonothing'] },
    { file: 'crm_persons.csv', type: 'Person', rows: 1, mdnObjects: 0, sampleIds: [] },
  ]);
  assert.deepEqual(inspectCrmWriteback(writebackDir({ mdnOrganization: false }))[0].mdnObjects, 0);
  assert.deepEqual(inspectCrmWriteback(join(tmpdir(), 'fa-writeback-missing')), [
    { file: 'crm_organizations.csv', type: 'Organization', rows: 0, mdnObjects: 0, sampleIds: [] },
    { file: 'crm_persons.csv', type: 'Person', rows: 0, mdnObjects: 0, sampleIds: [] },
  ]);
});

test('CRM 回写仍导出 MDN 登记的对象时拒绝上线，不做任何写入', async () => {
  const log = [];
  await assert.rejects(
    applyFieldAuthority({
      db: DB,
      access: ACCESS,
      model: ontologyModel(),
      setConflictPolicy: recordingSetConflictPolicy([], log),
      gateway: fakeGateway(APPLY_DATA, log),
      pipelineInputDir: writebackDir(),
    }),
    /crm_organizations\.csv.*org-mandonothing/s,
  );
  assert.deepEqual(log, []);
});

test('方案版本缺少对账操作时拒绝上线，不做任何写入', async () => {
  const log = [];
  await assert.rejects(
    applyFieldAuthority({
      db: DB,
      access: ACCESS,
      model: ontologyModel({ withoutActions: ['ReconcileSourceLinks'] }),
      setConflictPolicy: recordingSetConflictPolicy([], log),
      gateway: fakeGateway(APPLY_DATA, log),
    }),
    /0\.8\.3/,
  );
  assert.deepEqual(log, []);
});

test('对账请求号不超过 128 个字符', () => {
  assert.equal(reconcileBackfillRequestId('ScheduleEvent', 'sched-1', 'run'), 'reconcile-backfill-ScheduleEvent-sched-1-run');
  const longA = reconcileBackfillRequestId('ScheduleEvent', `sched-${'a'.repeat(190)}`, 'run');
  const longB = reconcileBackfillRequestId('ScheduleEvent', `sched-${'b'.repeat(190)}`, 'run');
  assert.ok(longA.length <= 128, longA);
  assert.ok(longA.startsWith('reconcile-backfill-ScheduleEvent-'));
  assert.notEqual(longA, longB);
  assert.equal(longA, reconcileBackfillRequestId('ScheduleEvent', `sched-${'a'.repeat(190)}`, 'run'));
});

test('重复安装复用发布和绑定，同名人工定义拒绝接管', async () => {
  const log = [];
  const gateway = fakeGateway(APPLY_DATA, log);
  const first = await saveFieldAuthorityAutomation(gateway.svc);
  log.length = 0;
  assert.deepEqual(await saveFieldAuthorityAutomation(gateway.svc), first);
  assert.deepEqual(log, []);

  const workflow = gateway.saved.workflows[1];
  workflow.revision += 1;
  await assert.rejects(saveFieldAuthorityAutomation(gateway.svc), /草稿与发布指针不同/);
  workflow.revision -= 1;
  workflow.steps = [{ name: 'manual', action: 'UpdateOrganizationProfile', input: {} }];
  await assert.rejects(saveFieldAuthorityAutomation(gateway.svc), /同名工作流的定义不同/);
  assert.deepEqual(log, []);
});

test('旧来源规则必须走保留游标的独立迁移，冻结和未知定义不接管', async () => {
  const log = [];
  const gateway = fakeGateway(APPLY_DATA, log);
  await saveFieldAuthorityAutomation(gateway.svc);
  log.length = 0;
  const evidence = gateway.saved.rules.find(rule => rule.query.type === 'Evidence');
  delete evidence.query.filter;
  evidence.enabled = false;
  await assert.rejects(saveFieldAuthorityAutomation(gateway.svc), /冻结/);
  evidence.enabled = true;
  evidence.query.where = { status: 'manual' };
  await assert.rejects(saveFieldAuthorityAutomation(gateway.svc), /同名规则/);
  assert.deepEqual(log, []);
  evidence.query.where = {};
  await assert.rejects(saveFieldAuthorityAutomation(gateway.svc), /保留游标/);
  assert.equal(evidence.revision, 1);
  assert.deepEqual(log, []);
});

test('对账绑定改名、残缺、复用或冲突时，在业务回填与第一笔定义写入前停止', async () => {
  for (const mutate of [
    ({ rules }) => { Object.assign(rules[1], { name: 'renamed-frozen', enabled: false }); },
    ({ rules }) => { rules.splice(1, 1); },
    ({ rules }) => { rules.length = 0; },
    ({ rules, workflows }) => { rules.splice(1, 1); workflows.splice(1, 1); },
    ({ rules }) => { delete rules[1].workflow; },
    ({ rules, workflows }) => {
      workflows.length = 0;
      rules.splice(0, rules.length, { ...rules[1], name: 'renamed-frozen', enabled: false });
    },
    ({ rules }) => { rules.push({ ...rules[1], id: 'collision' }); },
    ({ rules }) => { rules.push({ ...rules[1], name: 'other', id: 'other', enabled: false }); },
    ({ rules }) => { rules[1].workflow = rules[0].workflow; },
    ({ workflows }) => { workflows[1].name = 'renamed-workflow'; },
    ({ rules, workflows }) => {
      rules.forEach(r => { r.name += '-old'; });
      workflows.forEach(w => { w.name += '-old'; });
    },
  ]) {
    const log = [];
    const gateway = fakeGateway(APPLY_DATA, log);
    await saveFieldAuthorityAutomation(gateway.svc);
    mutate(gateway.saved);
    const before = structuredClone(gateway.saved);
    log.length = 0;
    await assert.rejects(applyFieldAuthority({
      db: DB, access: ACCESS, model: ontologyModel(), setConflictPolicy: recordingSetConflictPolicy([], log), gateway,
    }), /对账|绑定|同名/);
    assert.deepEqual(log, []);
    assert.deepEqual(gateway.saved, before);
  }
});

test('相同对象类型的独立业务规则不阻挡全新安装或重复核验', async () => {
  const log = [];
  const gateway = fakeGateway(APPLY_DATA, log);
  gateway.saved.workflows.push({ name: 'Manual', revision: 1, id: 'manual',
    steps: [{ action: 'Manual' }], publication: { revision: 1, targetType: 'Evidence' } });
  gateway.saved.rules.push({ name: 'manual', query: { type: 'Evidence' }, enabled: false, workflow: 'manual', revision: 1, id: 'm' });
  const first = await saveFieldAuthorityAutomation(gateway.svc);
  assert.equal(first.rules.length, 5);
  log.length = 0;
  assert.deepEqual(await saveFieldAuthorityAutomation(gateway.svc), first);
  assert.deepEqual(log, []);
});

test('旧版无绑定草稿不影响新装，已有发布或改名冻结绑定不得接管', async () => {
  for (const mode of ['draft', 'published', 'frozen']) {
    const log = [];
    const gateway = fakeGateway(APPLY_DATA, log);
    const legacy = { ...structuredClone(LEGACY_SOURCE_LINK_WORKFLOW), id: 'legacy', revision: 1 };
    if (mode === 'published') legacy.publication = { revision: 1, targetType: 'Evidence' };
    if (mode === 'frozen') gateway.saved.rules.push({ id: 'other', name: 'other', revision: 1,
      enabled: false, workflow: legacy.id, query: { type: 'Evidence' } });
    gateway.saved.workflows.push(legacy);
    if (mode === 'draft') {
      const installed = await saveFieldAuthorityAutomation(gateway.svc);
      assert.equal(installed.rules.length, 5);
      assert.ok(installed.rules.every(r => r.workflow !== legacy.id));
      assert.equal(legacy.publication, undefined);
    } else {
      await assert.rejects(saveFieldAuthorityAutomation(gateway.svc), /异名对账/);
      assert.deepEqual(log, []);
    }
  }
});

test('预检后出现异名冻结绑定时停止，首次规则写入前复查完整绑定', async () => {
  const log = [];
  const gateway = fakeGateway(APPLY_DATA, log);
  let reads = 0;
  await assert.rejects(saveFieldAuthorityAutomation(async (op, input) => {
    if (op === 'rules' && ++reads === 2) {
      gateway.saved.rules.push({ id: 'other', name: 'other', revision: 1, enabled: false,
        workflow: gateway.saved.workflows[1].id, query: { type: 'Evidence' } });
    }
    return gateway.svc(op, input);
  }), /安装期间已变化/);
  assert.equal(log.some(entry => entry.startsWith('svc:save_rule:')), false);
});
