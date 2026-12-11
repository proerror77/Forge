// 已保存的自动化（工作流和 Scenario 评估套件）同样受字段权威约束：这里用真实的编辑函数逐步执行，
// 确认它们在 CRM 来源的对象上不会被守卫拒绝。
import assert from 'node:assert/strict';
import test from 'node:test';
import { FieldAuthorityError, register } from '../implementation.mjs';
import {
  CAPABILITY_RESOURCE_IDS,
  buildEvaluationTrialFromLiveObjects,
  buildWorkflowSpecs,
} from '../capabilities/provision-advanced-capabilities.mjs';
import { makeFakeContext } from './fake-graph.mjs';

const { handlers } = register();
const AT = '2026-12-01T08:00:00.000Z';
/** 规则触发的工作流以自动化身份运行，不带 clientId，按 MDN 写入处理。 */
const AUTOMATION = { owner: 'sonic' };
const OPERATOR = { owner: 'sonic', clientId: 'mdn-operator' };

const row = (type, id, properties, revision = 3) => ({ type, id, revision, properties: { id, ...properties } });
const crmOpportunity = (id, stage, amount) =>
  row('Opportunity', id, {
    name: `CRM 商机 ${id}`, stage, amount, currency: 'USD', pricingStatus: 'unpriced', winRate: 20,
    nextAction: '跟进', sourceSystem: 'operation_forge_crm', sourceId: id, sourceVersion: 'crm-v1',
    occurredAt: AT, recordedAt: AT, updatedAt: AT, confirmationState: 'confirmed',
  });
const baseObjects = [
  row('Project', 'proj-internal', { name: '内部平台', kind: 'internal_product', dataScope: 'company_internal' }),
  row('Organization', 'org-mdn', { name: 'MDN', orgRole: 'internal', confirmationState: 'confirmed' }),
  row('Organization', 'org-acc_1', {
    name: 'CRM 客户', orgRole: 'client', sourceSystem: 'operation_forge_crm', sourceId: '1', occurredAt: AT,
    confirmationState: 'confirmed',
  }),
  row('Person', 'person-owner', { name: '负责人' }),
  ...['dec-a', 'dec-b', 'dec-c'].map(id => row('Decision', id, { name: id, status: 'open', question: `${id}？` })),
];
/** 商机处在能推进的阶段时，方案走“推进阶段”分支；处在 negotiation 时没有下一步，走“只更新”分支。 */
const opportunitiesAt = stages => stages.map((stage, index) =>
  crmOpportunity(`opp-crm-${'abcd'[index]}`, stage, index === 0 ? 800_000 : null));
let objects = [...opportunitiesAt(['qualified', 'lead', 'lead', 'lead']), ...baseObjects];
const live = item => ({ ref: { type: item.type, id: item.id }, revision: item.revision, properties: item.properties });
const byId = id => live(objects.find(item => item.id === id));

/** 依次执行动作步骤：每一步沿用上一步之后的图，返回每步结果或错误。 */
async function runActionSteps(steps, { principal, scenarioEvaluation = false, resolve }) {
  let rows = objects;
  let links = [];
  const outcomes = [];
  const results = new Map();
  for (const step of steps) {
    const fake = makeFakeContext({ objects: rows, links, principal, scenarioEvaluation });
    const input = Object.fromEntries(
      Object.entries(step.input ?? {}).map(([key, spec]) => [key, resolve(spec, { fake, results })]),
    );
    try {
      const result = await handlers.get(step.action)(input, fake.context);
      results.set(step.name, result);
      outcomes.push({ step: step.name, ok: true });
    } catch (error) {
      outcomes.push({ step: step.name, ok: false, error });
    }
    rows = [...fake.objects.values()].map(item => ({ ...item.ref, properties: item.properties, revision: item.revision }));
    links = fake.links;
  }
  return outcomes;
}

/** 失败的步骤；字段权威拒绝标出 FieldAuthorityError，便于和其他错误区分。 */
const failures = outcomes =>
  outcomes
    .filter(outcome => !outcome.ok)
    .map(outcome => {
      const kind = outcome.error instanceof FieldAuthorityError ? 'FieldAuthorityError' : outcome.error?.name;
      return `${outcome.step}: ${kind}: ${outcome.error?.message}`;
    });

test('商机推进手册工作流在 CRM 商机上能执行完', async () => {
  const workflow = buildWorkflowSpecs().find(
    spec => spec.name === CAPABILITY_RESOURCE_IDS.workflows.opportunityQualificationPlaybook.name,
  );
  const target = { type: 'Opportunity', id: 'opp-crm-a' };
  const outcomes = await runActionSteps(workflow.steps, {
    principal: AUTOMATION,
    resolve: (spec, { fake }) => {
      if (spec.object) return target;
      if (spec.property === '$revision') return fake.objects.get('Opportunity/opp-crm-a').revision;
      if ('literal' in spec) return spec.literal;
      throw new Error(`未处理的输入 ${JSON.stringify(spec)}`);
    },
  });
  assert.deepEqual(failures(outcomes), []);
});

test('Q4 经营方案评估的各个方案在 CRM 商机上能执行完', async () => {
  const rejections = [];
  for (const stages of [['qualified', 'lead', 'lead', 'lead'], ['negotiation', 'negotiation', 'negotiation', 'negotiation']]) {
    objects = [...opportunitiesAt(stages), ...baseObjects];
    rejections.push(...(await variantRejections()));
  }
  assert.deepEqual(rejections, []);
});

async function variantRejections() {
  const trial = buildEvaluationTrialFromLiveObjects({
    lucyOpp: byId('opp-crm-a'),
    meisheOpp: byId('opp-crm-b'),
    qunarOpp: byId('opp-crm-c'),
    didiOpp: byId('opp-crm-d'),
    eigosProj: byId('proj-internal'),
    mdnOrg: byId('org-mdn'),
    lucyOrg: byId('org-acc_1'),
    sonicPerson: byId('person-owner'),
    dec03: byId('dec-a'),
    dec07: byId('dec-b'),
    dec10: byId('dec-c'),
  });
  const [{ inputs }] = trial.cases;
  const rejections = [];
  for (const variant of trial.variants) {
    const outcomes = await runActionSteps(variant.steps.filter(step => step.kind === 'action'), {
      principal: OPERATOR,
      scenarioEvaluation: true,
      resolve: (spec, { results }) => {
        if ('value' in spec) return spec.value;
        if ('input' in spec) return inputs[spec.input];
        if ('result' in spec) return results.get(spec.result);
        throw new Error(`未处理的输入 ${JSON.stringify(spec)}`);
      },
    });
    rejections.push(...failures(outcomes).map(line => `${variant.name} ${line}`));
  }
  return rejections;
}
