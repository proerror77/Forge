import assert from 'node:assert/strict';
import test from 'node:test';
import * as impl from '../implementation.mjs';
import { ontology } from '../ontology.mjs';

const {
  CRM_OPPORTUNITY_SYNC,
  FIELD_AUTHORITY,
  FIELD_AUTHORITY_WRITERS,
  deriveEditPolicies,
  fieldOwner,
  isSourceObject,
} = impl;

const AUTHORITY_TYPES = [
  'Organization', 'Person', 'Asset', 'Opportunity', 'CommunicationIntake',
  'Evidence', 'ScheduleEvent', 'WebPage', 'BuyerIntentCluster', 'FeishuTaskCompletionSignal',
];
const objectType = type => ontology.objectTypes.find(item => item.apiName === type);
const mappedFields = ds => Object.keys(ds.properties ?? {}).filter(field => field !== 'id');
const writersOf = owner => (owner.kind === 'sources' ? owner.writers : owner.kind === 'mdn' ? [] : [owner.writer]);

test('每类对象的每个属性都有负责方', () => {
  assert.deepEqual(Object.keys(FIELD_AUTHORITY).sort(), [...AUTHORITY_TYPES].sort());
  for (const type of AUTHORITY_TYPES) {
    const properties = Object.keys(objectType(type).properties).filter(field => field !== 'id');
    for (const field of properties) {
      assert.notEqual(fieldOwner(type, field), undefined, `${type}.${field} 没有负责方`);
    }
    for (const field of Object.keys(FIELD_AUTHORITY[type].fields)) {
      assert.ok(properties.includes(field), `规则中的 ${type}.${field} 不是本体属性`);
    }
    assert.equal(typeof FIELD_AUTHORITY[type].represents, 'string');
    assert.equal(typeof FIELD_AUTHORITY[type].identity, 'string');
  }
});

test('数据源映射的字段由该数据源负责', () => {
  for (const ds of ontology.dataSources) {
    for (const field of mappedFields(ds)) {
      const owner = fieldOwner(ds.objectType, field);
      assert.ok(['source', 'sources', 'initial'].includes(owner?.kind), `${ds.objectType}.${field} 由 ${ds.apiName} 映射，却归 ${owner?.kind}`);
      assert.ok(writersOf(owner).includes(ds.apiName), `${ds.objectType}.${field} 的负责方不含 ${ds.apiName}`);
    }
  }
});

test('多个数据源映射的字段必须写明优先级', () => {
  const mappers = new Map();
  for (const ds of ontology.dataSources) {
    for (const field of mappedFields(ds)) {
      const key = `${ds.objectType}.${field}`;
      mappers.set(key, [...(mappers.get(key) ?? []), ds.apiName]);
    }
  }
  for (const [key, writers] of mappers) {
    const [type, field] = key.split('.');
    const owner = fieldOwner(type, field);
    if (writers.length > 1) {
      assert.equal(owner.kind, 'sources', `${key} 被 ${writers.join('、')} 映射，必须写明优先级`);
      assert.deepEqual([...owner.writers].sort(), [...writers].sort(), `${key} 的优先级与映射它的数据源不一致`);
    } else {
      assert.notEqual(owner.kind, 'sources', `${key} 只有 ${writers[0]} 映射，不应写成多来源`);
    }
  }
});

test('写入方都有说明文字', () => {
  for (const rule of Object.values(FIELD_AUTHORITY)) {
    for (const owner of Object.values(rule.fields)) {
      for (const writer of writersOf(owner)) {
        assert.ok(FIELD_AUTHORITY_WRITERS[writer]?.label, `${writer} 缺少 label`);
        assert.ok(FIELD_AUTHORITY_WRITERS[writer]?.changeVia, `${writer} 缺少 changeVia`);
      }
    }
  }
  const dataSourceNames = ontology.dataSources.map(ds => ds.apiName);
  assert.deepEqual(Object.keys(FIELD_AUTHORITY_WRITERS).sort(), [...dataSourceNames, CRM_OPPORTUNITY_SYNC].sort());
});

test('数据源投影与本体映射一致', () => {
  const { sources } = impl.register();
  assert.deepEqual([...sources.keys()].sort(), ontology.dataSources.map(ds => ds.apiName).sort());
  for (const ds of ontology.dataSources) {
    assert.deepEqual(
      [...new Set(sources.get(ds.apiName).fields)].sort(),
      Object.keys(ds.properties).sort(),
      `${ds.apiName} 的投影字段与本体映射不一致`,
    );
  }
});

test('推导出的策略与规则一致', () => {
  const policies = deriveEditPolicies();
  const dataSourceTypes = [...new Set(ontology.dataSources.map(ds => ds.objectType))].sort();
  assert.deepEqual(policies.map(item => item.type).sort(), dataSourceTypes);
  assert.equal(dataSourceTypes.length, 9);
  assert.ok(!policies.some(item => item.type === 'Opportunity'));
  const byType = Object.fromEntries(policies.map(item => [item.type, item]));
  for (const item of policies) {
    assert.equal(item.policy, 'latest_value');
    const properties = Object.keys(objectType(item.type).properties);
    for (const field of [...Object.keys(item.propertyPolicies), ...Object.keys(item.sourcePriorities)]) {
      assert.ok(properties.includes(field), `${item.type}.${field} 不是本体属性`);
    }
    for (const [field, owner] of Object.entries(FIELD_AUTHORITY[item.type].fields)) {
      assert.equal(item.propertyPolicies[field], owner.kind === 'initial' ? 'user_wins' : undefined, `${item.type}.${field} 的字段策略`);
      assert.deepEqual(item.sourcePriorities[field], owner.kind === 'sources' ? owner.writers : undefined, `${item.type}.${field} 的来源优先级`);
    }
  }
  assert.equal(byType.Asset.propertyPolicies.confirmationState, 'user_wins');
  assert.deepEqual(byType.WebPage.sourcePriorities.indexStatus, ['WebPageGscSyncSource', 'WebPageSiteCrawlSource']);
  assert.equal(byType.BuyerIntentCluster.policy, 'latest_value');
  for (const actionOwned of ['clusterCode', 'name', 'buyerQuestion', 'locale', 'intentType', 'priority', 'evidenceOrigin', 'dataScope', 'confirmationState']) {
    assert.equal(byType.BuyerIntentCluster.propertyPolicies[actionOwned], 'user_wins', `BuyerIntentCluster.${actionOwned} 必须 user_wins`);
  }
  for (const pipelineOwned of ['searchVolumeStatus', 'fanOutQueries', 'latestGeoCitationGapSummary', 'gscMetricsSummary', 'sourceSystem', 'sourceVersion', 'occurredAt']) {
    assert.equal(byType.BuyerIntentCluster.propertyPolicies[pipelineOwned], undefined, `BuyerIntentCluster.${pipelineOwned} 必须由流水线 latest_value 更新`);
  }
});

test('来源对象判定', () => {
  assert.equal(isSourceObject('Organization', 'org-acc_1', {}), true);
  assert.equal(isSourceObject('Organization', 'org-par_1', {}), true);
  assert.equal(isSourceObject('Organization', 'org-acme', {}), false);
  assert.equal(isSourceObject('Person', 'person-con_1', {}), true);
  assert.equal(isSourceObject('Person', 'person-sonic', {}), false);
  assert.equal(isSourceObject('Asset', 'a', { sourceSystem: 'forge_sales_repo' }), true);
  assert.equal(isSourceObject('Asset', 'a', { sourceSystem: 'manual' }), false);
  assert.equal(isSourceObject('Opportunity', 'o', { sourceSystem: 'operation_forge_crm' }), true);
  assert.equal(isSourceObject('Opportunity', 'o', {}), false);
  assert.equal(isSourceObject('Evidence', 'ev-min-abc', {}), true);
  assert.equal(isSourceObject('Evidence', 'ev-funnel-abc', {}), true);
  assert.equal(isSourceObject('Evidence', 'ev-deploy-abc', {}), false);
  assert.equal(isSourceObject('ScheduleEvent', 'x', {}), true);
  assert.equal(isSourceObject('WebPage', 'page-en-home', {}), true);
  assert.equal(isSourceObject('BuyerIntentCluster', 'intent-B01', {}), true);
  assert.equal(isSourceObject('Decision', 'd', {}), false);
});

test('每个 ID 字段都有对账规则', async () => {
  const { FIELD_AUTHORITY_AUTOMATE_RULES, FIELD_AUTHORITY_WORKFLOWS } = await import('../deploy/field-authority-automation.mjs');
  const ID_FIELD = /^(ownerPersonId|matched[A-Z][A-Za-z]*Id)$/;
  for (const source of ontology.dataSources) {
    const rule = FIELD_AUTHORITY[source.objectType];
    if (!rule) continue;
    for (const field of Object.values(source.properties).filter(name => ID_FIELD.test(name))) {
      assert.ok(
        Object.hasOwn(rule.idLinks ?? {}, field) || (rule.idSuggestions ?? []).includes(field),
        `${source.apiName} 映射的 ${source.objectType}.${field} 不在 idLinks 或 idSuggestions 中`,
      );
    }
  }
  for (const [type, rule] of Object.entries(FIELD_AUTHORITY)) {
    if (!rule.idLinks) continue;
    for (const [field, spec] of Object.entries(rule.idLinks)) {
      const linkType = ontology.linkTypes.find(candidate => candidate.apiName === spec.link);
      assert.ok(linkType, `${type}.${field} 的链接 ${spec.link} 不存在`);
      assert.equal(linkType.from.type, type, `${spec.link}.from.type`);
      assert.equal(linkType.from.name, spec.end, `${spec.link}.from.name`);
      assert.equal(linkType.to.type, spec.target, `${spec.link}.to.type`);
    }
    const rules = FIELD_AUTHORITY_AUTOMATE_RULES.filter(candidate => candidate.query?.type === type);
    assert.equal(rules.length, 1, `${type} 应有一条对账自动化规则`);
    const [automate] = rules;
    assert.equal(automate.onModified.includeAdded, true);
    assert.deepEqual(
      [...new Set(automate.onModified.watch.flatMap(watch => watch.properties))].sort(),
      [...Object.keys(rule.idLinks), 'relationshipReview'].sort(),
    );
    const workflow = FIELD_AUTHORITY_WORKFLOWS.find(candidate => candidate.name === automate.workflowName);
    assert.deepEqual(workflow?.steps.map(step => step.action), ['ReconcileSourceLinks']);
    assert.deepEqual(workflow.steps[0].input, { object: { object: true } });
  }
  const targets = new Set(Object.values(FIELD_AUTHORITY).flatMap(rule =>
    Object.values(rule.idLinks ?? {}).map(spec => spec.target)));
  const targetRules = FIELD_AUTHORITY_AUTOMATE_RULES.filter(rule => targets.has(rule.query.type));
  assert.equal(targetRules.length, targets.size);
  assert.deepEqual(new Set(targetRules.map(rule => rule.query.type)), targets);
  for (const rule of targetRules) {
    const workflow = FIELD_AUTHORITY_WORKFLOWS.find(candidate => candidate.name === rule.workflowName);
    assert.equal(workflow.targetType, rule.query.type);
    assert.deepEqual(workflow.steps.map(step => step.action), ['ReconcileTargetLinks']);
    assert.deepEqual(workflow.steps[0].input, { object: { object: true } });
  }
});
