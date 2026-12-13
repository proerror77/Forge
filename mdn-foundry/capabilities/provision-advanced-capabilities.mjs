import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CAPABILITY_RESOURCE_IDS = Object.freeze({
  objectSets: Object.freeze({
    activePipelineOpportunities: {
      name: 'ActivePipelineOpportunities',
      requestId: 'mdn-cap-set-active-opportunities-v1',
    },
    pendingGovernanceDecisions: {
      name: 'PendingGovernanceDecisions',
      requestId: 'mdn-cap-set-pending-decisions-v1',
    },
  }),
  evaluationSuite: Object.freeze({
    name: 'MDN_Q4_Operating_Plan_Evaluation_Suite',
    requestId: 'mdn-cap-eval-suite-q4-operating-plan-v1',
    caseName: 'PortfolioOperatingPlan_2026Q4',
    variants: Object.freeze({
      enterpriseDelivery: 'PlanA_EnterpriseDeliveryFocus',
      productEcosystem: 'PlanB_ProductEcosystemFocus',
      riskMitigation: 'PlanC_ConservativeRiskMitigation',
    }),
  }),
  workflows: Object.freeze({
    blockedCommitmentTriage: {
      name: 'BlockedCommitmentTriageWorkflow',
      targetType: 'Commitment',
    },
    opportunityQualificationPlaybook: {
      name: 'OpportunityQualificationPlaybookWorkflow',
      targetType: 'Opportunity',
    },
    triageCommunicationIntake: {
      name: 'TriageCommunicationIntakeWorkflow',
      targetType: 'CommunicationIntake',
    },
    aipCommunicationIntakeConsultation: {
      name: 'AipCommunicationIntakeConsultationWorkflow',
      targetType: 'CommunicationIntake',
    },
    executeApprovedExternalDispatch: {
      name: 'ExecuteApprovedExternalDispatchWorkflow',
      targetType: 'ExternalDispatch',
    },
  }),
  rules: Object.freeze({
    commitmentNeedsChangesTriage: 'CommitmentNeedsChangesTriageRule',
    commitmentInReviewNotification: 'CommitmentInReviewNotificationRule',
    opportunityProposalNotification: 'OpportunityProposalNotificationRule',
    highValueProposalOpportunity: 'HighValueProposalOpportunityRule',
    pendingCommunicationIntakeTriage: 'PendingCommunicationIntakeTriageRule',
    communicationIntakeEscalatedNotification: 'CommunicationIntakeEscalatedNotificationRule',
    escalatedCommunicationIntakeAip: 'EscalatedCommunicationIntakeAipRule',
    approvedExternalDispatch: 'ApprovedExternalDispatchRule',
  }),
});

const DEFAULT_BASE_URL = 'http://127.0.0.1:4780';
const DEFAULT_REFERENCE_TIME = '2026-12-01T00:00:00Z';
const DEFAULT_EVALUATED_AT = '2026-11-28T12:00:00Z';

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const keys = Object.keys(value)
    .filter(k => value[k] !== undefined)
    .sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
}

export async function resolveOperatorToken({ token, tokensFile } = {}) {
  if (typeof token === 'string' && token.trim().length > 0) return token.trim();
  if (typeof process.env.MDN_OPERATOR_TOKEN === 'string' && process.env.MDN_OPERATOR_TOKEN.trim().length > 0) {
    return process.env.MDN_OPERATOR_TOKEN.trim();
  }
  const homeDir = resolve(process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'));
  const candidatePath = resolve(tokensFile ?? process.env.MDN_COMPANY_TOKENS_FILE ?? join(homeDir, 'tokens.json'));
  if (existsSync(candidatePath)) {
    const raw = JSON.parse(await readFile(candidatePath, 'utf8'));
    const resolved = raw?.tokens?.operator?.token ?? raw?.tokens?.['sonic-operator']?.token ?? null;
    if (typeof resolved === 'string' && resolved.length >= 16) {
      return resolved;
    }
  }
  throw new Error(
    '缺少 Operator 访问令牌：请通过 --token <token>、环境变量 MDN_OPERATOR_TOKEN 或 --tokens-file 指定',
  );
}

export function createGatewayClient(baseUrl, token) {
  const normalizedBase = baseUrl.replace(/\/+$/, '');

  async function request(path, body) {
    const response = await fetch(normalizedBase + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: response.status, data };
  }

  async function ok(path, body, label = path) {
    const res = await request(path, body);
    assert.equal(res.status, 200, `${label} 期望 HTTP 200，收到 ${res.status}: ${JSON.stringify(res.data)}`);
    return res.data;
  }

  async function queryAll(queryInput) {
    const items = [];
    let cursor = queryInput.cursor;
    for (let page = 0; page < 100; page += 1) {
      const res = await ok(
        '/ontology/query',
        { query: cursor ? { ...queryInput, cursor } : queryInput },
        `query ${queryInput.type}`,
      );
      if (Array.isArray(res.items)) items.push(...res.items);
      const next = res.nextCursor ?? res.cursor;
      if (!next || next === cursor) break;
      cursor = next;
    }
    return items;
  }

  async function readOne(type, id) {
    const items = await queryAll({ type, where: { id } });
    assert(items[0], `账本中缺少必需种子对象 ${type}:${id}`);
    return items[0];
  }

  return {
    baseUrl: normalizedBase,
    request,
    ok,
    service: (op, body = {}) => ok(`/ontology/services/${op}`, body, `service ${op}`),
    serviceRaw: (op, body = {}) => request(`/ontology/services/${op}`, body),
    action: (name, requestId, input, scenarioId) =>
      ok(
        '/ontology/actions',
        { action: name, requestId, input, ...(scenarioId ? { scenarioId } : {}) },
        `action ${name}(${requestId})`,
      ),
    actionRaw: (name, requestId, input, scenarioId) =>
      request('/ontology/actions', { action: name, requestId, input, ...(scenarioId ? { scenarioId } : {}) }),
    fn: (name, input = {}) => ok('/ontology/functions', { function: name, input }, `function ${name}`),
    queryAll,
    readOne,
  };
}

const salesWorkflow = {
  name: 'ProcessCrmSalesSignal', targetType: 'Evidence',
  description: '根据已归户的客户沟通证据登记或关联商机。',
  steps: [{ name: 'AssociateOpportunity', action: 'ApplyCrmSalesSignal', input: { evidence: { object: true } } }],
};
const salesRule = workflow => ({
  name: 'PendingCrmSalesSignal', enabled: true, workflow,
  query: { type: 'Evidence', where: { leadProcessing: 'pending' } },
});

const commIntakeTriageWorkflow = {
  name: CAPABILITY_RESOURCE_IDS.workflows.triageCommunicationIntake.name,
  targetType: CAPABILITY_RESOURCE_IDS.workflows.triageCommunicationIntake.targetType,
  description: '对已摄入的跨渠道脱敏沟通线索单（CommunicationIntake）执行本体确定性自动分诊（归档噪音 / 派发商务信号 / 升级待决事项）。',
  steps: [
    {
      name: 'RunOntologyTriage',
      action: 'TriageCommunicationIntake',
      input: { intake: { object: true } },
    },
  ],
};
const commIntakeTriageRule = workflow => ({
  name: CAPABILITY_RESOURCE_IDS.rules.pendingCommunicationIntakeTriage,
  enabled: true,
  workflow,
  query: { type: 'CommunicationIntake', where: { triageState: 'ingested' } },
});
const commIntakeEscalatedNotificationRule = {
  name: CAPABILITY_RESOURCE_IDS.rules.communicationIntakeEscalatedNotification,
  enabled: true,
  process: {
    type: 'CommunicationIntakeTriageStateLog',
    to: 'decision_escalated',
  },
  notify: {
    message: '跨渠道沟通线索存在归属歧义、低置信度或交付异常，已自动升级为待决事项（Decision），请在 MDNCompany Ontology 审阅定案。',
  },
};

const aipCommunicationIntakeConsultationWorkflow = reviewer => ({
  name: CAPABILITY_RESOURCE_IDS.workflows.aipCommunicationIntakeConsultation.name,
  targetType: CAPABILITY_RESOURCE_IDS.workflows.aipCommunicationIntakeConsultation.targetType,
  description:
    `对经确定性初筛升级为 decision_escalated 的跨渠道沟通线索单自动唤起受控 AIP 认知会诊（${process.env.MDN_AIP_MODEL || 'MDN_AIP_MODEL'}），在隔离 Scenario 中结合企业 CRM 与商机图谱起草处置提案，经确定性校验后提交独立审阅人把关合入。`,
  steps: [],
  proposal: {
    name: 'AipCommunicationIntakeConsultation',
    mergeAction: 'MergeCommunicationIntakeConsultation',
    mergeObjectParameter: 'intake',
    goal: '请先调用 GetCommunicationIntakeContext 读取该 CommunicationIntake 与当前企业 CRM 客户组织/活跃商机上下文，完成审慎的商业/噪音/交付会诊判断，调用 ProposeCommunicationIntakeConsultation 在 Scenario 中暂存中文会诊提案，最后调用 submit_workflow_proposal 提交独立审阅人把关。',
    actions: ['ProposeCommunicationIntakeConsultation'],
    functions: ['GetCommunicationIntakeContext', 'ListActiveOpportunities', 'ListPendingDecisions'],
    validation: {
      function: 'ValidateCommunicationIntakeConsultation',
      objectParameter: 'intake',
    },
    reviewers: [reviewer],
    timeoutSeconds: 86400,
    maxToolCalls: 12,
  },
});

const escalatedCommunicationIntakeAipRule = workflow => ({
  name: CAPABILITY_RESOURCE_IDS.rules.escalatedCommunicationIntakeAip,
  enabled: true,
  workflow,
  query: {
    type: 'CommunicationIntake',
    where: { triageState: 'decision_escalated' },
    filter: {
      op: 'not',
      predicate: {
        op: 'in',
        property: 'aipConsultationStatus',
        values: ['approved', 'dismissed'],
      },
    },
  },
});

const executeApprovedExternalDispatchWorkflow = {
  name: CAPABILITY_RESOURCE_IDS.workflows.executeApprovedExternalDispatch.name,
  targetType: CAPABILITY_RESOURCE_IDS.workflows.executeApprovedExternalDispatch.targetType,
  description:
    '当 Tier 2 外部动作单（ExternalDispatch）经人工审批进入 approved 状态时，自动调用 ExecuteApprovedExternalDispatch 将真实飞书/GWS 写操作写入事务性 action_effects Outbox，交由 indexer 执行并回写凭据。',
  steps: [
    {
      name: 'EnqueueApprovedExternalEffect',
      action: 'ExecuteApprovedExternalDispatch',
      input: {
        dispatch: { object: true },
        expectedRevision: { property: '$revision' },
      },
    },
  ],
};

const approvedExternalDispatchRule = workflow => ({
  name: CAPABILITY_RESOURCE_IDS.rules.approvedExternalDispatch,
  enabled: true,
  process: {
    type: 'ExternalDispatchStatusLog',
    to: 'approved',
  },
  workflow,
});

export function buildWorkflowSpecs(reviewer = 'sonic-reviewer') {
  return [
    salesWorkflow,
    commIntakeTriageWorkflow,
    aipCommunicationIntakeConsultationWorkflow(reviewer),
    executeApprovedExternalDispatchWorkflow,
    {
      name: CAPABILITY_RESOURCE_IDS.workflows.blockedCommitmentTriage.name,
      targetType: CAPABILITY_RESOURCE_IDS.workflows.blockedCommitmentTriage.targetType,
      description:
        '当承诺（Commitment）验收结论为需整改（needs_changes）或交付受阻时，通过动态 Action（TriageBlockedCommitment）沿链接解析关联项目与负责人并按 ctx.now 自动创建整改 WorkItem 与待决 Decision。',
      steps: [
        {
          name: 'DynamicTriageBlockedCommitment',
          action: 'TriageBlockedCommitment',
          input: {
            commitment: { object: true },
            triageReason: {
              literal: 'Automate 动态分诊生成：针对需整改或受阻承诺的专项修复与复验工作项',
            },
          },
        },
      ],
    },
    {
      name: CAPABILITY_RESOURCE_IDS.workflows.opportunityQualificationPlaybook.name,
      targetType: CAPABILITY_RESOURCE_IDS.workflows.opportunityQualificationPlaybook.targetType,
      description:
        '当高价值商机推进至方案报价/商务谈判阶段（proposal / negotiation）或由销售手册触发时，通过动态 Action（RunOpportunityQualificationPlaybook）沿图谱解析项目/组织/负责人并按 ctx.now 自动建档 WorkItem 与 Evidence（手册版本记在 Evidence 上），再把商机标为待确认（provisional）。商机的 sourceVersion 归 CRM，这里不写。',
      steps: [
        {
          name: 'ExecuteOpportunityQualificationPlaybook',
          action: 'RunOpportunityQualificationPlaybook',
          input: {
            opportunity: { object: true },
            playbookVersion: { literal: 'playbook-v2' },
          },
        },
        {
          name: 'StampPlaybookNextAction',
          action: 'UpdateOpportunityDetails',
          input: {
            opportunity: { object: true },
            expectedRevision: { property: '$revision' },
            confirmationState: { literal: 'provisional' },
          },
        },
      ],
    },
  ];
}

function buildRuleSpecs(workflowsByName) {
  const blockedTriageWf = workflowsByName.get(CAPABILITY_RESOURCE_IDS.workflows.blockedCommitmentTriage.name);
  const oppPlaybookWf = workflowsByName.get(CAPABILITY_RESOURCE_IDS.workflows.opportunityQualificationPlaybook.name);
  const commIntakeTriageWf = workflowsByName.get(CAPABILITY_RESOURCE_IDS.workflows.triageCommunicationIntake.name);
  const aipConsultationWf = workflowsByName.get(
    CAPABILITY_RESOURCE_IDS.workflows.aipCommunicationIntakeConsultation.name,
  );
  const execExternalDispatchWf = workflowsByName.get(
    CAPABILITY_RESOURCE_IDS.workflows.executeApprovedExternalDispatch.name,
  );
  assert(blockedTriageWf?.id, '缺少已保存的 BlockedCommitmentTriageWorkflow');
  assert(oppPlaybookWf?.id, '缺少已保存的 OpportunityQualificationPlaybookWorkflow');
  assert(commIntakeTriageWf?.id, '缺少已保存的 TriageCommunicationIntakeWorkflow');
  assert(aipConsultationWf?.id, '缺少已保存的 AipCommunicationIntakeConsultationWorkflow');
  assert(execExternalDispatchWf?.id, '缺少已保存的 ExecuteApprovedExternalDispatchWorkflow');

  return [
    salesRule(workflowsByName.get(salesWorkflow.name).id),
    commIntakeTriageRule(commIntakeTriageWf.id),
    commIntakeEscalatedNotificationRule,
    escalatedCommunicationIntakeAipRule(aipConsultationWf.id),
    approvedExternalDispatchRule(execExternalDispatchWf.id),
    {
      name: CAPABILITY_RESOURCE_IDS.rules.commitmentNeedsChangesTriage,
      enabled: true,
      process: {
        type: 'CommitmentStateLog',
        to: 'needs_changes',
      },
      workflow: blockedTriageWf.id,
    },
    {
      name: CAPABILITY_RESOURCE_IDS.rules.commitmentInReviewNotification,
      enabled: true,
      process: {
        type: 'CommitmentStateLog',
        to: 'in_review',
      },
      notify: {
        message: '承诺已提交交付物进入待验收（in_review），请指派独立于内部验证的验收人完成评审。',
      },
    },
    {
      name: CAPABILITY_RESOURCE_IDS.rules.opportunityProposalNotification,
      enabled: true,
      process: {
        type: 'OpportunityStageLog',
        to: 'proposal',
      },
      notify: {
        message: '商机已进入正式方案报价阶段（proposal），请同步核对签约法律主体（legalName）与商业节点触发条件。',
      },
    },
    {
      name: CAPABILITY_RESOURCE_IDS.rules.highValueProposalOpportunity,
      enabled: true,
      workflow: oppPlaybookWf.id,
      query: {
        type: 'Opportunity',
        where: {},
        filter: {
          op: 'all',
          predicates: [
            { op: 'gte', property: 'amount', value: 100_000 },
            { op: 'in', property: 'stage', values: ['proposal', 'negotiation'] },
          ],
        },
      },
    },
  ];
}

function nextLegalOpportunityStep(opp, preferredTargetStage) {
  const current = opp.properties.stage;
  if (current === 'lead' && preferredTargetStage === 'qualified') return 'qualified';
  if (current === 'qualified' && preferredTargetStage === 'proposal') return 'proposal';
  if (current === 'proposal' && preferredTargetStage === 'negotiation') return 'negotiation';
  if (current === 'research') return 'lead';
  if (current === 'lead') return 'qualified';
  if (current === 'qualified') return 'proposal';
  if (current === 'proposal') return 'negotiation';
  return null;
}

export function buildEvaluationTrialFromLiveObjects({
  setCases,
  lucyOpp,
  meisheOpp,
  qunarOpp,
  didiOpp,
  eigosProj,
  mdnOrg,
  lucyOrg,
  sonicPerson,
  dec03,
  dec07,
  dec10,
  referenceTime = DEFAULT_REFERENCE_TIME,
  evaluatedAt = DEFAULT_EVALUATED_AT,
}) {
  const evidenceMap = new Map();
  const addEvidenceObj = obj => {
    evidenceMap.set(`${obj.ref.type}:${obj.ref.id}`, { object: obj.ref, revision: obj.revision });
  };
  for (const item of setCases ?? []) {
    for (const ev of item.evidence ?? []) {
      evidenceMap.set(`${ev.object.type}:${ev.object.id}`, { object: ev.object, revision: ev.revision });
    }
  }
  for (const obj of [
    lucyOpp,
    meisheOpp,
    qunarOpp,
    didiOpp,
    eigosProj,
    mdnOrg,
    lucyOrg,
    sonicPerson,
    dec03,
    dec07,
    dec10,
  ]) {
    addEvidenceObj(obj);
  }

  const inputs = {
    focalOpportunity: setCases?.[0]?.inputs?.focalOpportunity ?? lucyOpp.ref,
    lucyOpp: lucyOpp.ref,
    lucyOppRev: lucyOpp.revision,
    meisheOpp: meisheOpp.ref,
    meisheOppRev: meisheOpp.revision,
    qunarOpp: qunarOpp.ref,
    qunarOppRev: qunarOpp.revision,
    didiOpp: didiOpp.ref,
    didiOppRev: didiOpp.revision,
    eigosProject: eigosProj.ref,
    mdnOrg: mdnOrg.ref,
    lucyOrg: lucyOrg.ref,
    sonicPerson: sonicPerson.ref,
    dec03: dec03.ref,
    dec03Rev: dec03.revision,
    dec07: dec07.ref,
    dec07Rev: dec07.revision,
    dec10: dec10.ref,
    dec10Rev: dec10.revision,
  };

  const lucyNext = nextLegalOpportunityStep(lucyOpp, 'proposal');
  const meisheNext = nextLegalOpportunityStep(meisheOpp, 'qualified');
  const qunarNext = nextLegalOpportunityStep(qunarOpp, 'qualified');
  const didiNext = nextLegalOpportunityStep(didiOpp, 'qualified');

  const planASteps = [
    lucyNext
      ? {
          kind: 'action',
          name: 'AdvanceLucyPilotToProposal',
          action: 'AdvanceOpportunityStage',
          input: {
            opportunity: { input: 'lucyOpp' },
            expectedRevision: { input: 'lucyOppRev' },
            stage: { value: lucyNext },
            nextAction: { value: '提交南非车机 TPS 一期 SOW 与 T-BOX 协议联调里程碑报价' },
            nextActionDue: { value: '2026-12-10' },
          },
        }
      : {
          kind: 'action',
          name: 'UpdateLucyPilotNextAction',
          action: 'UpdateOpportunityDetails',
          input: {
            opportunity: { input: 'lucyOpp' },
            expectedRevision: { input: 'lucyOppRev' },
            nextAction: { value: '提交南非车机 TPS 一期 SOW 与 T-BOX 协议联调里程碑报价' },
            nextActionDue: { value: '2026-12-10' },
          },
        },
    meisheNext
      ? {
          kind: 'action',
          name: 'QualifyMeisheFreightDemo',
          action: 'AdvanceOpportunityStage',
          input: {
            opportunity: { input: 'meisheOpp' },
            expectedRevision: { input: 'meisheOppRev' },
            stage: { value: meisheNext },
            nextAction: { value: '交付美设多航线运价自动比价 POC 实测样本' },
            nextActionDue: { value: '2026-12-12' },
          },
        }
      : {
          kind: 'action',
          name: 'UpdateMeisheFreightDemoNextAction',
          action: 'UpdateOpportunityDetails',
          input: {
            opportunity: { input: 'meisheOpp' },
            expectedRevision: { input: 'meisheOppRev' },
            nextAction: { value: '交付美设多航线运价自动比价 POC 实测样本' },
            nextActionDue: { value: '2026-12-12' },
          },
        },
    {
      kind: 'action',
      name: 'LaunchLucyPilotProject',
      action: 'RegisterProject',
      input: {
        id: { value: 'proj-lucy-tps-pilot' },
        name: { value: 'Lucy 南非车机 TPS 平台一期试点交付' },
        kind: { value: 'client_delivery' },
        objective: { value: '交付车辆监控后台、车主 APP 与 T-BOX 协议联调一期可验收基线' },
        businessOwnerOrg: { input: 'mdnOrg' },
        primaryOwnerPerson: { input: 'sonicPerson' },
        clientOrganization: { input: 'lucyOrg' },
        originOpportunity: { input: 'lucyOpp' },
        dataScope: { value: 'company_internal' },
        commercialStage: { value: 'scoping' },
        deliveryStage: { value: 'in_progress' },
        acceptanceStage: { value: 'not_started' },
        billingStage: { value: 'unbilled' },
        sourceSystem: { value: 'scenario_evaluation' },
        sourceId: { value: 'plan-a:lucy-tps-pilot' },
        confirmationState: { value: 'provisional' },
      },
    },
    {
      kind: 'action',
      name: 'CommitLucyArchitecturePack',
      action: 'RecordCommitment',
      input: {
        project: { result: 'LaunchLucyPilotProject' },
        id: { value: 'comm-lucy-tps-arch-v1' },
        name: { value: '交付 TPS 车机协议与监控架构确认包' },
        ownerPerson: { input: 'sonicPerson' },
        recipientOrg: { input: 'lucyOrg' },
        dueCondition: { value: '2026-12-10 前完成 T-BOX 协议基线与客户联调确认' },
        criterion: { value: '提供可复现 T-BOX 报文解析联调报告并经客户技术负责人确认' },
        scopeEvidence: {
          value: {
            sourceRef: 'scenario://plan-a/lucy-tps-sow-draft-v1',
            sourceVersion: 'draft-v1',
            occurredAt: evaluatedAt,
            notes: '企业大单交付方案（Plan A）范围基线',
          },
        },
        dueAt: { value: '2026-12-10T00:00:00Z' },
      },
    },
    {
      kind: 'action',
      name: 'ScheduleLucyDepositMilestone',
      action: 'RecordCommercialMilestone',
      input: {
        project: { result: 'LaunchLucyPilotProject' },
        id: { value: 'ms-lucy-tps-deposit-01' },
        name: { value: 'Lucy TPS 一期首付款与架构基线商业节点（30%）' },
        contractRef: { value: 'SOW-LUCY-TPS-2026Q4-01' },
        triggerCondition: { value: 'TPS 车机协议与监控架构确认包获正式验收通过' },
        commitment: { result: 'CommitLucyArchitecturePack' },
        amount: { value: 255_000 },
        currency: { value: 'USD' },
        dueAt: { value: '2026-12-15T00:00:00Z' },
        requiresAcceptedCommitment: { value: true },
      },
    },
  ];

  const planBSteps = [
    qunarNext
      ? {
          kind: 'action',
          name: 'QualifyQunarSupplyChain',
          action: 'AdvanceOpportunityStage',
          input: {
            opportunity: { input: 'qunarOpp' },
            expectedRevision: { input: 'qunarOppRev' },
            stage: { value: qunarNext },
            nextAction: { value: '完成 EIGOS 酒店与机票供应链 API 实时询价沙箱联调' },
            nextActionDue: { value: '2026-12-09' },
          },
        }
      : {
          kind: 'action',
          name: 'UpdateQunarSupplyChainNextAction',
          action: 'UpdateOpportunityDetails',
          input: {
            opportunity: { input: 'qunarOpp' },
            expectedRevision: { input: 'qunarOppRev' },
            nextAction: { value: '完成 EIGOS 酒店与机票供应链 API 实时询价沙箱联调' },
            nextActionDue: { value: '2026-12-09' },
          },
        },
    didiNext
      ? {
          kind: 'action',
          name: 'QualifyDidiDistribution',
          action: 'AdvanceOpportunityStage',
          input: {
            opportunity: { input: 'didiOpp' },
            expectedRevision: { input: 'didiOppRev' },
            stage: { value: didiNext },
            nextAction: { value: '对齐滴滴出行生态分销结算与履约状态回调契约' },
            nextActionDue: { value: '2026-12-14' },
          },
        }
      : {
          kind: 'action',
          name: 'UpdateDidiDistributionNextAction',
          action: 'UpdateOpportunityDetails',
          input: {
            opportunity: { input: 'didiOpp' },
            expectedRevision: { input: 'didiOppRev' },
            nextAction: { value: '对齐滴滴出行生态分销结算与履约状态回调契约' },
            nextActionDue: { value: '2026-12-14' },
          },
        },
    ...(dec03.properties.status === 'pending'
      ? [
          {
            kind: 'action',
            name: 'ResolveFoundryIpGovernance',
            action: 'ResolveDecision',
            input: {
              decision: { input: 'dec03' },
              expectedRevision: { input: 'dec03Rev' },
              status: { value: 'decided' },
              decisionOutcome: {
                value: '签署并归档 MDN Foundry 仓库所有者向 ManDoNothing 的商业使用与客户交付授权书',
              },
              rationale: { value: '彻底解除自有产品 EIGOS 与外部客户交付的 P0 知识产权合规前置约束' },
            },
          },
        ]
      : []),
    ...(dec07.properties.status === 'pending'
      ? [
          {
            kind: 'action',
            name: 'ResolveEigosOperatingEntity',
            action: 'ResolveDecision',
            input: {
              decision: { input: 'dec07' },
              expectedRevision: { input: 'dec07Rev' },
              status: { value: 'decided' },
              decisionOutcome: {
                value: '确认 ManDoNothing 作为 EIGOS 商业化签约运营主体并启用联邦摘要受控发布契约',
              },
              rationale: { value: '支撑去哪儿与滴滴生态接入在 Q4 进入正式结算与生产验收' },
            },
          },
        ]
      : []),
    {
      kind: 'action',
      name: 'ScheduleEigosSupplyChainMilestone',
      action: 'RecordCommercialMilestone',
      input: {
        project: { input: 'eigosProject' },
        id: { value: 'ms-eigos-supplychain-01' },
        name: { value: 'EIGOS 机酒与出行供应链首期分润结算节点' },
        contractRef: { value: 'EIGOS-ECO-2026Q4-01' },
        triggerCondition: { value: '去哪儿与滴滴供应链联调上线并完成首月交易对账' },
        amount: { value: 60_000 },
        currency: { value: 'USD' },
        dueAt: { value: '2026-12-20T00:00:00Z' },
        requiresAcceptedCommitment: { value: false },
      },
    },
    {
      kind: 'check',
      name: 'AssertZeroBlockedCommitments',
      function: 'ListAttentionCommitments',
      path: ['blockedCount'],
      input: {
        referenceTime: { value: referenceTime },
        withinDays: { value: 14 },
      },
      equals: 0,
    },
  ];

  const planCSteps = [
    {
      kind: 'action',
      name: 'HoldLucyPendingLegalDueDiligence',
      action: 'UpdateOpportunityDetails',
      input: {
        opportunity: { input: 'lucyOpp' },
        expectedRevision: { input: 'lucyOppRev' },
        nextAction: { value: '暂停对外正式报价，优先完成南非签约主体法定全称与收款合规核验（OQ-10）' },
        nextActionDue: { value: '2026-12-08' },
      },
    },
    {
      kind: 'action',
      name: 'RecordComplianceGateCommitment',
      action: 'RecordCommitment',
      input: {
        project: { input: 'eigosProject' },
        id: { value: 'comm-q4-compliance-gate' },
        name: { value: '完成全部在途高优商机工商主体与授权链尽调归档' },
        ownerPerson: { input: 'sonicPerson' },
        recipientOrg: { input: 'mdnOrg' },
        dueCondition: { value: '对外签署任何新 SOW 前完成主体核实与授权归档' },
        criterion: { value: '目标客户 Organization.legalName 与 IP 授权文件全部达到 confirmed 状态' },
        scopeEvidence: {
          value: {
            sourceRef: 'scenario://plan-c/risk-mitigation-gate-v1',
            sourceVersion: 'policy-v1',
            occurredAt: evaluatedAt,
            notes: '保守风控方案（Plan C）合规冻结门禁',
          },
        },
        dueAt: { value: '2026-12-08T00:00:00Z' },
      },
    },
    {
      kind: 'action',
      name: 'BlockUnconfirmedCommitmentExecution',
      action: 'RecordDependency',
      input: {
        id: { value: 'dep-hold-unconfirmed-legal' },
        name: { value: '待确认客户工商主体与授权归档前置阻塞' },
        kind: { value: 'blocks' },
        blockedTarget: { result: 'RecordComplianceGateCommitment' },
        project: { input: 'eigosProject' },
        blockerOwnerPerson: { input: 'sonicPerson' },
        reason: { value: '6 个活跃商机签约法定主体尚未核实（OQ-10），在核实前冻结新增外部承诺履约' },
      },
    },
    ...(dec10.properties.status === 'pending'
      ? [
          {
            kind: 'action',
            name: 'EnforceProspectLegalEntityGate',
            action: 'ResolveDecision',
            input: {
              decision: { input: 'dec10' },
              expectedRevision: { input: 'dec10Rev' },
              status: { value: 'decided' },
              decisionOutcome: {
                value: '执行强制合规门禁：未确认 Organization.legalName 前严禁推进至合同签署阶段',
              },
              rationale: { value: '在跨司法辖区大额合作中优先保障合同主体与收款合规安全' },
            },
          },
        ]
      : []),
  ];

  const metrics = [
    {
      name: 'activeUsdPipeline',
      function: 'ListActiveOpportunities',
      path: ['totalsByCurrency', 0, 'totalAmount'],
      input: {},
    },
    {
      name: 'qualifiedOpportunitiesCount',
      function: 'ListActiveOpportunities',
      path: ['count'],
      input: { stage: { value: 'qualified' } },
    },
    {
      name: 'proposalOpportunitiesCount',
      function: 'ListActiveOpportunities',
      path: ['count'],
      input: { stage: { value: 'proposal' } },
    },
    {
      name: 'pendingDecisionsCount',
      function: 'ListPendingDecisions',
      path: ['count'],
      input: {},
    },
    {
      name: 'blockedCommitmentsCount',
      function: 'ListAttentionCommitments',
      path: ['blockedCount'],
      input: { referenceTime: { value: referenceTime }, withinDays: { value: 14 } },
    },
    {
      name: 'pendingMilestonesCount',
      function: 'GetExecutiveOverview',
      path: ['pendingCommercialMilestonesCount'],
      input: { referenceTime: { value: referenceTime }, withinDays: { value: 14 } },
    },
  ];

  return {
    cases: [
      {
        name: CAPABILITY_RESOURCE_IDS.evaluationSuite.caseName,
        inputs,
        evaluatedAt,
        evidence: [...evidenceMap.values()],
      },
    ],
    variants: [
      {
        name: CAPABILITY_RESOURCE_IDS.evaluationSuite.variants.enterpriseDelivery,
        steps: planASteps,
      },
      {
        name: CAPABILITY_RESOURCE_IDS.evaluationSuite.variants.productEcosystem,
        steps: planBSteps,
      },
      {
        name: CAPABILITY_RESOURCE_IDS.evaluationSuite.variants.riskMitigation,
        steps: planCSteps,
      },
    ],
    metrics,
  };
}

function normalizeSetExpression(expr) {
  if (!expr || typeof expr !== 'object') return expr;
  if (expr.op === 'query' && expr.query) {
    return { ...expr, query: { where: {}, ...expr.query } };
  }
  return expr;
}

async function ensureSavedObjectSet(client, { name, requestId, mode, set }) {
  const listed = await client.service('list_sets', { limit: 100 });
  const existing = (listed.items ?? []).find(item => item.name === name);
  if (!existing) {
    const created = await client.service('save_set', { requestId, name, mode, set });
    return { ...created, action: 'created' };
  }
  if (
    existing.mode === mode &&
    stableJson(normalizeSetExpression(existing.set)) === stableJson(normalizeSetExpression(set))
  ) {
    return { ...existing, action: 'unchanged' };
  }
  const updated = await client.service('save_set', {
    id: existing.id,
    revision: existing.revision,
    requestId,
    name,
    mode,
    set,
  });
  return { ...updated, action: 'updated' };
}

/**
 * Carry forward the currently published cognitive proposal's governed `llm` and `goal` fields
 * whenever an existing workflow is re-provisioned. `llm` and `goal` are seeded from code ONLY
 * when creating a brand-new workflow; structural re-provisioning NEVER reverts an evolved or
 * migrated revision.
 */
export function mergeProposalPreservingPublishedConfig(specProposal, publishedProposal) {
  if (!specProposal) return undefined;
  const next = structuredClone(specProposal);
  delete next.llm;
  if (publishedProposal && Object.hasOwn(publishedProposal, 'llm') && publishedProposal.llm !== undefined) {
    next.llm = structuredClone(publishedProposal.llm);
  }
  if (publishedProposal && typeof publishedProposal.goal === 'string' && publishedProposal.goal.length > 0) {
    next.goal = publishedProposal.goal;
  }
  return next;
}

async function resolvePublishedWorkflowBody(client, existing, currentRelease) {
  const publishedRevision = existing?.publication?.revision;
  if (publishedRevision === undefined || publishedRevision === null) {
    return { body: existing, sourceRevision: existing.revision, hasPublication: false };
  }
  if (existing.publishedBody && typeof existing.publishedBody === 'object') {
    return { body: existing.publishedBody, sourceRevision: publishedRevision, hasPublication: true };
  }
  if (Number(publishedRevision) === Number(existing.revision)) {
    return { body: existing, sourceRevision: publishedRevision, hasPublication: true };
  }
  const requestPayload = {
    id: existing.id,
    release: currentRelease,
    revision: Number(publishedRevision),
  };
  if (typeof client.serviceRaw === 'function') {
    const res = await client.serviceRaw('get_workflow_revision', requestPayload);
    if (res.status === 200 && res.data?.body && typeof res.data.body === 'object') {
      return { body: res.data.body, sourceRevision: publishedRevision, hasPublication: true };
    }
    throw new Error(
      `Unable to read currently published revision r${publishedRevision} for workflow ${existing.name} (HTTP ${res.status}); refusing to overwrite without verifying published llm and goal`,
    );
  }
  const rev = await client.service('get_workflow_revision', requestPayload);
  if (!rev?.body || typeof rev.body !== 'object') {
    throw new Error(
      `Unable to read currently published revision r${publishedRevision} for workflow ${existing.name}; refusing to overwrite without verifying published llm and goal`,
    );
  }
  return { body: rev.body, sourceRevision: publishedRevision, hasPublication: true };
}

export async function ensurePublishedWorkflow(client, spec, existingWorkflows, currentRelease) {
  const existing = existingWorkflows.find(w => w.name === spec.name);
  let workflowId;
  let revision;
  let saveAction = 'unchanged';
  let preservedProposalConfig = null;
  let effectiveProposal = spec.proposal;

  if (!existing) {
    const saved = await client.service('save_workflow', {
      revision: 0,
      name: spec.name,
      description: spec.description,
      steps: spec.steps,
      ...(spec.proposal ? { proposal: spec.proposal } : {}),
    });
    workflowId = saved.id;
    revision = saved.revision;
    saveAction = 'created';
  } else {
    const published = await resolvePublishedWorkflowBody(client, existing, currentRelease);
    const publishedProposal = published.body?.proposal;
    effectiveProposal = spec.proposal
      ? mergeProposalPreservingPublishedConfig(spec.proposal, publishedProposal)
      : undefined;

    if (spec.proposal) {
      preservedProposalConfig = {
        carriedForwardLlm: Boolean(effectiveProposal && Object.hasOwn(effectiveProposal, 'llm')),
        carriedForwardGoal: Boolean(
          publishedProposal && typeof publishedProposal.goal === 'string' && publishedProposal.goal.length > 0,
        ),
        sourceRevision: published.sourceRevision,
        fromPublishedRevision: published.hasPublication,
      };
    }

    const sameDefinition =
      (published.body?.description ?? '') === (spec.description ?? '') &&
      stableJson(published.body?.steps ?? []) === stableJson(spec.steps ?? []) &&
      stableJson(publishedProposal ?? null) === stableJson(effectiveProposal ?? null);

    if (sameDefinition) {
      workflowId = existing.id;
      revision = published.hasPublication ? published.sourceRevision : existing.revision;
    } else {
      const updated = await client.service('save_workflow', {
        id: existing.id,
        revision: existing.revision,
        name: spec.name,
        description: spec.description,
        steps: spec.steps,
        ...(effectiveProposal ? { proposal: effectiveProposal } : {}),
      });
      workflowId = updated.id;
      revision = updated.revision;
      saveAction = 'updated';
    }
  }

  const alreadyPublishedAtCurrentRevision =
    existing?.publication?.revision === revision &&
    existing?.publication?.targetType === spec.targetType &&
    saveAction === 'unchanged';

  let publishAction = 'unchanged';
  if (!alreadyPublishedAtCurrentRevision) {
    await client.service('publish_workflow', {
      id: workflowId,
      revision,
      targetType: spec.targetType,
    });
    publishAction = 'published';
  } else {
    // Confirm the published workflow is also visible & compatible on currentRelease
    const publishedList = await client.service('published_workflows', {});
    const visible = (publishedList.items ?? []).some(
      item => item.id === workflowId && item.revision === revision && item.targetType === spec.targetType,
    );
    if (!visible) {
      if (Number(existing.revision) !== Number(revision)) {
        const republishedDraft = await client.service('save_workflow', {
          id: existing.id,
          revision: existing.revision,
          name: spec.name,
          description: spec.description,
          steps: spec.steps,
          ...(effectiveProposal ? { proposal: effectiveProposal } : {}),
        });
        revision = republishedDraft.revision;
        saveAction = 'updated';
      }
      await client.service('publish_workflow', {
        id: workflowId,
        revision,
        targetType: spec.targetType,
      });
      publishAction = 'republished';
    }
  }

  return {
    id: workflowId,
    name: spec.name,
    revision,
    targetType: spec.targetType,
    release: currentRelease,
    saveAction,
    publishAction,
    ...(preservedProposalConfig ? { preservedProposalConfig } : {}),
  };
}

function normalizeRuleQuery(query) {
  if (!query || typeof query !== 'object') return null;
  return { where: {}, ...query };
}

function ruleMatchesSpec(existing, spec) {
  if (!existing || Boolean(existing.enabled) !== Boolean(spec.enabled) || existing.error) {
    return false;
  }
  if ((existing.workflow ?? null) !== (spec.workflow ?? null)) return false;
  if (stableJson(existing.process ?? null) !== stableJson(spec.process ?? null)) return false;
  if (stableJson(normalizeRuleQuery(existing.query)) !== stableJson(normalizeRuleQuery(spec.query))) {
    return false;
  }
  if (stableJson(existing.notify ?? null) !== stableJson(spec.notify ?? null)) return false;
  if (stableJson(existing.effect ?? null) !== stableJson(spec.effect ?? null)) return false;
  if (stableJson(existing.onModified ?? null) !== stableJson(spec.onModified ?? null)) return false;
  if (Boolean(existing.onRemoved) !== Boolean(spec.onRemoved)) return false;
  return true;
}

async function ensureMonitoringRule(client, spec, existingRules) {
  const existing = existingRules.find(r => r.name === spec.name);
  if (!existing) {
    const created = await client.service('save_rule', {
      revision: 0,
      ...spec,
    });
    return { id: created.id, name: spec.name, revision: created.revision, enabled: created.enabled, action: 'created' };
  }
  if (ruleMatchesSpec(existing, spec)) {
    return {
      id: existing.id,
      name: existing.name,
      revision: existing.revision,
      enabled: existing.enabled,
      action: 'unchanged',
    };
  }
  const updated = await client.service('save_rule', {
    id: existing.id,
    revision: existing.revision,
    ...spec,
  });
  return { id: updated.id, name: spec.name, revision: updated.revision, enabled: updated.enabled, action: 'updated' };
}

export async function provisionAdvancedCapabilities(options = {}) {
  const baseUrl = options.baseUrl ?? process.env.MDN_GATEWAY_URL ?? DEFAULT_BASE_URL;
  const token = await resolveOperatorToken(options);
  const referenceTime = options.referenceTime ?? DEFAULT_REFERENCE_TIME;
  const evaluatedAt = options.evaluatedAt ?? DEFAULT_EVALUATED_AT;
  const forceRun = Boolean(options.forceRun);
  const promoteWinner = Boolean(options.promoteWinner);
  const reviewer = options.reviewer ?? 'sonic-reviewer';

  const client = createGatewayClient(baseUrl, token);
  const health = await client.ok('/health', undefined, 'GET /health');
  assert.equal(health.status ?? 'ok', 'ok');
  const currentRelease = health.ontologyRelease;
  assert(currentRelease, 'GET /health 未返回活动 ontologyRelease');

  if (options.salesSignalsOnly) {
    const workflows = await client.service('workflows', {});
    const workflow = await ensurePublishedWorkflow(client, salesWorkflow, workflows.items, currentRelease);
    const rules = await client.service('rules', {});
    const rule = await ensureMonitoringRule(client, salesRule(workflow.id), rules.items);
    return { workflow, rule };
  }

  if (options.commIntakeOnly) {
    const existingWorkflows = await client.service('workflows', {});
    const salesWf = await ensurePublishedWorkflow(
      client,
      salesWorkflow,
      existingWorkflows.items ?? [],
      currentRelease,
    );
    const triageWf = await ensurePublishedWorkflow(
      client,
      commIntakeTriageWorkflow,
      existingWorkflows.items ?? [],
      currentRelease,
    );
    const existingRules = await client.service('rules', {});
    const salesR = await ensureMonitoringRule(client, salesRule(salesWf.id), existingRules.items ?? []);
    const triageR = await ensureMonitoringRule(
      client,
      commIntakeTriageRule(triageWf.id),
      existingRules.items ?? [],
    );
    const escalatedNotifR = await ensureMonitoringRule(
      client,
      commIntakeEscalatedNotificationRule,
      existingRules.items ?? [],
    );
    return {
      workflows: [salesWf, triageWf],
      rules: [salesR, triageR, escalatedNotifR],
    };
  }

  // -------------------------------------------------------------------------
  // 1. Verify Scenario Trial Eligibility (Capability #3 prerequisite check)
  // -------------------------------------------------------------------------
  const trialOptions = await client.service('scenario_trial_options', {});
  assert(
    trialOptions.functions.includes('GetExecutiveOverview') &&
      trialOptions.actions.includes('AdvanceOpportunityStage'),
    `MDNCompany 函数/动作未启用 scenarioEvaluation 支持: ${JSON.stringify(trialOptions)}`,
  );

  // -------------------------------------------------------------------------
  // 2. Provision Grounded Object Sets & Build Evaluation Cases from Set
  // -------------------------------------------------------------------------
  const activeOppsSet = await ensureSavedObjectSet(client, {
    ...CAPABILITY_RESOURCE_IDS.objectSets.activePipelineOpportunities,
    mode: 'dynamic',
    set: {
      op: 'query',
      query: {
        type: 'Opportunity',
        filter: {
          op: 'in',
          property: 'stage',
          values: ['research', 'lead', 'qualified', 'proposal', 'negotiation'],
        },
      },
    },
  });

  const pendingDecisionsSet = await ensureSavedObjectSet(client, {
    ...CAPABILITY_RESOURCE_IDS.objectSets.pendingGovernanceDecisions,
    mode: 'dynamic',
    set: {
      op: 'query',
      query: {
        type: 'Decision',
        where: { status: 'pending' },
      },
    },
  });

  const oppCasesFromSet = await client.service('evaluation_cases_from_set', {
    set: activeOppsSet.id,
    parameter: 'focalOpportunity',
    limit: 4,
  });
  assert(oppCasesFromSet.cases.length >= 1, 'ActivePipelineOpportunities Object Set 应至少生成 1 个评估样本');

  const decisionCasesFromSet = await client.service('evaluation_cases_from_set', {
    set: pendingDecisionsSet.id,
    parameter: 'focalDecision',
    limit: 4,
  });
  assert(decisionCasesFromSet.cases.length >= 1, 'PendingGovernanceDecisions Object Set 应至少生成 1 个评估样本');

  // -------------------------------------------------------------------------
  // 3. Read Real MDNCompany Seed Objects & Save / Run Scenario Evaluation Suite
  // -------------------------------------------------------------------------
  const [
    lucyOpp,
    meisheOpp,
    qunarOpp,
    didiOpp,
    eigosProj,
    mdnOrg,
    lucyOrg,
    sonicPerson,
    dec03,
    dec07,
    dec10,
  ] = await Promise.all([
    client.readOne('Opportunity', 'opp-opp_reczz28SPLyp1uT7'),
    client.readOne('Opportunity', 'opp-opp_local-3acd9cc8b4166a490690'),
    client.readOne('Opportunity', 'opp-opp_reczz28dLjdWGGJT'),
    client.readOne('Opportunity', 'opp-opp_reczz28aaOj8cRDu'),
    client.readOne('Project', 'proj-eigos'),
    client.readOne('Organization', 'org-mandonothing'),
    client.readOne('Organization', 'org-acc_reczz28SPLoX9vsF'),
    client.readOne('Person', 'person-sonic'),
    client.readOne('Decision', 'dec-oq-03'),
    client.readOne('Decision', 'dec-oq-07'),
    client.readOne('Decision', 'dec-oq-10'),
  ]);

  const trial = buildEvaluationTrialFromLiveObjects({
    setCases: oppCasesFromSet.cases,
    lucyOpp,
    meisheOpp,
    qunarOpp,
    didiOpp,
    eigosProj,
    mdnOrg,
    lucyOrg,
    sonicPerson,
    dec03,
    dec07,
    dec10,
    referenceTime,
    evaluatedAt,
  });

  const suitesBefore = await client.service('evaluation_suites', {});
  const existingSuite = (suitesBefore.suites ?? []).find(
    s => s.name === CAPABILITY_RESOURCE_IDS.evaluationSuite.name,
  );

  let savedSuite;
  let suiteAction;
  if (!existingSuite) {
    savedSuite = await client.service('save_evaluation_suite', {
      requestId: CAPABILITY_RESOURCE_IDS.evaluationSuite.requestId,
      name: CAPABILITY_RESOURCE_IDS.evaluationSuite.name,
      machinerySet: activeOppsSet.id,
      trial,
    });
    suiteAction = 'created';
  } else {
    // Attempt idempotent save with same requestId first; if live revisions changed, update revision cleanly
    const attempt = await client.serviceRaw('save_evaluation_suite', {
      requestId: CAPABILITY_RESOURCE_IDS.evaluationSuite.requestId,
      name: CAPABILITY_RESOURCE_IDS.evaluationSuite.name,
      machinerySet: activeOppsSet.id,
      trial,
    });
    if (attempt.status === 200) {
      savedSuite = attempt.data;
      suiteAction = 'unchanged';
    } else if (attempt.status === 409) {
      savedSuite = await client.service('save_evaluation_suite', {
        id: existingSuite.id,
        revision: existingSuite.revision,
        requestId: `${CAPABILITY_RESOURCE_IDS.evaluationSuite.requestId}-r${existingSuite.revision + 1}`,
        name: CAPABILITY_RESOURCE_IDS.evaluationSuite.name,
        machinerySet: activeOppsSet.id,
        trial,
      });
      suiteAction = 'updated';
    } else {
      throw new Error(`save_evaluation_suite 失败 (${attempt.status}): ${JSON.stringify(attempt.data)}`);
    }
  }

  const existingValidRun = (suitesBefore.runs ?? []).find(
    r =>
      r.suite === savedSuite.id &&
      Number(r.revision) === Number(savedSuite.revision) &&
      r.release === currentRelease,
  );

  let evaluationRun;
  let runAction;
  if (existingValidRun && suiteAction === 'unchanged' && !forceRun) {
    const offlinePreview = await client.service('trial_scenarios', trial);
    evaluationRun = {
      ...offlinePreview,
      run: existingValidRun.id,
      suite: savedSuite.id,
      suiteRevision: savedSuite.revision,
    };
    runAction = 'reused';
  } else {
    evaluationRun = await client.service('run_evaluation_suite', {
      id: savedSuite.id,
      revision: savedSuite.revision,
    });
    runAction = 'executed';
  }

  const variantScores = Object.fromEntries(
    (evaluationRun.cases?.[0]?.variants ?? []).map(v => [
      v.name,
      {
        status: v.status,
        metrics: v.metrics ?? null,
        changes: v.changes ?? null,
      },
    ]),
  );

  let promotedScenario = null;
  if (promoteWinner) {
    const winningVariant = CAPABILITY_RESOURCE_IDS.evaluationSuite.variants.productEcosystem;
    promotedScenario = await client.service('promote_evaluation_candidate', {
      run: evaluationRun.run,
      case: CAPABILITY_RESOURCE_IDS.evaluationSuite.caseName,
      variant: winningVariant,
      requestId: `mdn-promote-${evaluationRun.run}-${winningVariant}`,
      reviewers: [reviewer],
    });
  }

  // -------------------------------------------------------------------------
  // 4. Provision & Publish Domain Workflows + Active Automate Monitoring Rules
  // -------------------------------------------------------------------------
  const existingWorkflowsRes = await client.service('workflows', {});
  const workflowSpecs = buildWorkflowSpecs(reviewer);
  const provisionedWorkflows = [];
  const workflowsByName = new Map();

  for (const spec of workflowSpecs) {
    const wf = await ensurePublishedWorkflow(
      client,
      spec,
      existingWorkflowsRes.items ?? [],
      currentRelease,
    );
    provisionedWorkflows.push(wf);
    workflowsByName.set(wf.name, wf);
  }

  const publishedWorkflowsRes = await client.service('published_workflows', {});
  for (const wf of provisionedWorkflows) {
    assert(
      (publishedWorkflowsRes.items ?? []).some(
        p => p.id === wf.id && p.revision === wf.revision && p.targetType === wf.targetType,
      ),
      `已发布工作流列表中未找到 ${wf.name}@r${wf.revision}`,
    );
  }

  const existingRulesRes = await client.service('rules', {});
  const ruleSpecs = buildRuleSpecs(workflowsByName);
  const provisionedRules = [];
  for (const spec of ruleSpecs) {
    const rule = await ensureMonitoringRule(client, spec, existingRulesRes.items ?? []);
    provisionedRules.push(rule);
  }

  const [commitmentBindings, opportunityBindings, commIntakeBindings, suitesAfter] = await Promise.all([
    client.service('machinery_rule_bindings', { type: 'CommitmentStateLog' }),
    client.service('machinery_rule_bindings', { type: 'OpportunityStageLog' }),
    client.service('machinery_rule_bindings', { type: 'CommunicationIntakeTriageStateLog' }),
    client.service('evaluation_suites', {}),
  ]);

  return {
    ontology: 'MDNCompany',
    release: currentRelease,
    definitionDigest: health.definitionDigest,
    objectSets: {
      activePipelineOpportunities: {
        id: activeOppsSet.id,
        revision: activeOppsSet.revision,
        action: activeOppsSet.action,
        casesGenerated: oppCasesFromSet.cases.length,
        totalMembers: oppCasesFromSet.total,
      },
      pendingGovernanceDecisions: {
        id: pendingDecisionsSet.id,
        revision: pendingDecisionsSet.revision,
        action: pendingDecisionsSet.action,
        casesGenerated: decisionCasesFromSet.cases.length,
        totalMembers: decisionCasesFromSet.total,
      },
    },
    scenarioEvaluation: {
      suiteId: savedSuite.id,
      suiteName: CAPABILITY_RESOURCE_IDS.evaluationSuite.name,
      suiteRevision: savedSuite.revision,
      suiteAction,
      runId: evaluationRun.run,
      runAction,
      experimentDigest: evaluationRun.experimentDigest,
      summary: evaluationRun.summary,
      variantScores,
      totalPersistedSuites: (suitesAfter.suites ?? []).length,
      totalPersistedRuns: (suitesAfter.runs ?? []).length,
      ...(promotedScenario ? { promotedScenario } : {}),
    },
    automate: {
      workflows: provisionedWorkflows,
      publishedWorkflowCount: (publishedWorkflowsRes.items ?? []).length,
      rules: provisionedRules,
      machineryBindings: {
        CommitmentStateLog: (commitmentBindings.items ?? []).map(b => ({
          id: b.id,
          name: b.name,
          revision: b.revision,
          enabled: b.enabled,
          effect: b.effect,
        })),
        OpportunityStageLog: (opportunityBindings.items ?? []).map(b => ({
          id: b.id,
          name: b.name,
          revision: b.revision,
          enabled: b.enabled,
          effect: b.effect,
        })),
        CommunicationIntakeTriageStateLog: (commIntakeBindings.items ?? []).map(b => ({
          id: b.id,
          name: b.name,
          revision: b.revision,
          enabled: b.enabled,
          effect: b.effect,
        })),
      },
    },
  };
}

function parseCliArgs(argv) {
  const opts = {
    baseUrl: process.env.MDN_GATEWAY_URL ?? DEFAULT_BASE_URL,
    token: undefined,
    tokensFile: undefined,
    referenceTime: DEFAULT_REFERENCE_TIME,
    evaluatedAt: DEFAULT_EVALUATED_AT,
    forceRun: false,
    promoteWinner: false,
    reviewer: 'sonic-reviewer',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--url') opts.baseUrl = argv[++i];
    else if (arg === '--token') opts.token = argv[++i];
    else if (arg === '--tokens-file') opts.tokensFile = resolve(argv[++i] ?? '');
    else if (arg === '--reference-time') opts.referenceTime = argv[++i];
    else if (arg === '--evaluated-at') opts.evaluatedAt = argv[++i];
    else if (arg === '--reviewer') opts.reviewer = argv[++i];
    else if (arg === '--sales-signals-only') opts.salesSignalsOnly = true;
    else if (arg === '--comm-intake-only') opts.commIntakeOnly = true;
    else if (arg === '--force-run') opts.forceRun = true;
    else if (arg === '--promote-winner') opts.promoteWinner = true;
    else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          '用法: node mdn-foundry/capabilities/provision-advanced-capabilities.mjs [选项]',
          '  --url <http://127.0.0.1:4780>   Gateway 地址（默认 http://127.0.0.1:4780）',
          '  --token <bearer-token>          Operator Bearer 令牌（或设置 MDN_OPERATOR_TOKEN）',
          '  --tokens-file <path>            tokens.json 路径（默认只读读取 ~/.mdn-company/tokens.json）',
          '  --sales-signals-only             仅发布客户沟通工作流和监测规则',
          '  --comm-intake-only               仅发布跨渠道沟通摄入自动分诊与商务信号联动工作流及规则',
          '  --force-run                     即使当前套件修订已有运行回执也强制重新运行评估',
          '  --promote-winner                将胜出候选方案（Plan B）提升为持久化待审阅 OntologyScenario',
          '  --reviewer <owner>              提升候选方案时邀请的审阅人 owner（默认 sonic-reviewer）',
        ].join('\n'),
      );
      process.exit(0);
    } else {
      throw new Error(`未知命令行参数: ${arg}`);
    }
  }
  return opts;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const opts = parseCliArgs(process.argv.slice(2));
  const summary = await provisionAdvancedCapabilities(opts);
  console.log(JSON.stringify(summary, null, 2));
}
