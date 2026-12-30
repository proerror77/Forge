// ===========================================================================
// MDNCompany — Root Ontology Composition
// Grounded in Palantir Official Modeling Principles & MDN Foundry 0.20.2:
// - Modular Domain Files under ./ontology/:
//     * foundation.mjs              — SharedProperties, ValueTypes, StructTypes,
//                                     TypeGroups, Interfaces, Schema Classifications,
//                                     Scenario Merge, Cross-Domain Fns
//     * crm-and-outreach.mjs        — Organization, Person, Opportunity, Evidence,
//                                     CommunicationIntake, OutreachThread, SalesCollateralRequest
//     * delivery-governance.mjs     — Project, Commitment, AcceptanceCriterion,
//                                     DeliverableVersion, AcceptanceReview, ProjectSummary
//     * execution-and-commercial.mjs — WorkItem, Dependency, Decision, ScheduleEvent,
//                                     ExternalDispatch, CommercialMilestone, Asset,
//                                     FeishuTaskCompletionSignal, OperationalTelemetryRecord
//     * seo-geo-growth.mjs          — WebPage, BuyerIntentCluster, GeoCitationRun,
//                                     DistributionAsset, GrowthHypothesis
//     * commercial-contracts.mjs — 商业决策、派生属性和 SQL 汇总
// ===========================================================================

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { addCommercialContracts } from './ontology/commercial-contracts.mjs';
import {
  EXTERNAL_DISPATCH_TERMINAL_STATUSES,
  MILESTONE_LEGAL_TRANSITIONS,
  MILESTONE_TERMINAL_STATUSES,
  OPPORTUNITY_ACTIVE_STAGES,
  OPPORTUNITY_LEGAL_TRANSITIONS,
  OPPORTUNITY_TERMINAL_STAGES,
  SCHEDULE_EVENT_LEGAL_TRANSITIONS,
  SCHEDULE_EVENT_TERMINAL_STATUSES,
} from './implementation.mjs';
import {
  communicationIntakeMachinery,
  crmActionTypes,
  crmDataSources,
  crmFunctionTypes,
  crmLinkTypes,
  crmObjectTypes,
  evidenceMeetingFollowThroughMachinery,
  opportunityMachinery,
  organizationCustomerMachinery,
  outreachThreadMachinery,
  salesCollateralMachinery,
} from './ontology/crm-and-outreach.mjs';
import {
  commitmentMachinery,
  deliveryActionTypes,
  deliveryFunctionTypes,
  deliveryLinkTypes,
  deliveryObjectTypes,
  projectDeliveryStageMachinery,
  projectSummaryMachinery,
} from './ontology/delivery-governance.mjs';
import {
  assetMachinery,
  commercialMilestoneMachinery,
  decisionMachinery,
  dependencyMachinery,
  executionActionTypes,
  executionDataSources,
  executionFunctionTypes,
  executionLinkTypes,
  executionObjectTypes,
  externalDispatchMachinery,
  scheduleEventMachinery,
  workItemMachinery,
} from './ontology/execution-and-commercial.mjs';
import {
  distributionAssetMachinery,
  growthHypothesisMachinery,
  seoGeoActionTypes,
  seoGeoDataSources,
  seoGeoFunctionTypes,
  seoGeoLinkTypes,
  seoGeoObjectTypes,
  webPageIndexStatusMachinery,
} from './ontology/seo-geo-growth.mjs';
import {
  MDN_CLASSIFICATIONS,
  MDN_COMPANY_ONTOLOGY_ID,
  MDN_COMPANY_ONTOLOGY_VERSION,
  buildScenarioMergeAction,
  communicationIntakeMergeAction,
  foundationFunctionTypes,
  interfaceTypes,
  outreachThreadStateLogLinkType,
  outreachThreadStateLogObjectType,
  sharedProperties,
  structTypes,
  typeGroups,
  valueTypes,
} from './ontology/foundation.mjs';

export {
  EXTERNAL_DISPATCH_TERMINAL_STATUSES,
  MDN_CLASSIFICATIONS,
  MDN_COMPANY_ONTOLOGY_ID,
  MDN_COMPANY_ONTOLOGY_VERSION,
  MILESTONE_LEGAL_TRANSITIONS,
  MILESTONE_TERMINAL_STATUSES,
  OPPORTUNITY_ACTIVE_STAGES,
  OPPORTUNITY_LEGAL_TRANSITIONS,
  OPPORTUNITY_TERMINAL_STAGES,
  SCHEDULE_EVENT_LEGAL_TRANSITIONS,
  SCHEDULE_EVENT_TERMINAL_STATUSES,
  assetMachinery,
  commercialMilestoneMachinery,
  commitmentMachinery,
  communicationIntakeMachinery,
  communicationIntakeMergeAction,
  decisionMachinery,
  dependencyMachinery,
  distributionAssetMachinery,
  evidenceMeetingFollowThroughMachinery,
  externalDispatchMachinery,
  growthHypothesisMachinery,
  interfaceTypes,
  opportunityMachinery,
  organizationCustomerMachinery,
  outreachThreadMachinery,
  projectDeliveryStageMachinery,
  projectSummaryMachinery,
  salesCollateralMachinery,
  scheduleEventMachinery,
  sharedProperties,
  structTypes,
  typeGroups,
  valueTypes,
  webPageIndexStatusMachinery,
  workItemMachinery,
};

const UNIFIED_DATA_SCOPE_ENUM = [
  'public_safe',
  'company_internal',
  'project_restricted',
  'client_confidential',
  'executive_only',
];

function unifyDataScopeEnums(node) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) unifyDataScopeEnums(item);
    return;
  }
  if (
    node.dataScope &&
    typeof node.dataScope === 'object'
  ) {
    const schema = node.dataScope.schema ?? node.dataScope;
    if (
      Array.isArray(schema?.enum) &&
      schema.enum.includes('company_internal') &&
      schema.enum.includes('public_safe') &&
      !schema.enum.includes('executive_only')
    ) {
      schema.enum = [...schema.enum, 'executive_only'];
    }
  }
  for (const val of Object.values(node)) {
    if (val && typeof val === 'object') unifyDataScopeEnums(val);
  }
}

const INTERFACE_ACTION_PARAM_SKIP = new Set(['RecordDependency']);

export const SYSTEM_ORCHESTRATION_ACTIONS = Object.freeze([
  'ApplyCrmSalesSignal',
  'TriageCommunicationIntake',
  'ProposeCommunicationIntakeConsultation',
  'TriageBlockedCommitment',
  'RunOpportunityQualificationPlaybook',
  'ScanDueOutreachAndOpportunities',
  'CheckOutreachSilence',
  'ScanCrmHygieneAndReferrals',
  'ReconcileSourceLinks',
  'ReconcileTargetLinks',
  'RecordScheduleObservation',
  'RequestScheduleEventReschedule',
  'RequestSelfExternalAction',
  'StageExternalDispatch',
  'RecordExternalDispatchReceipt',
  'ApplyFeishuTaskCompletion',
  'ReconcileFeishuTaskCompletionSignal',
  'RecordCommunicationIntakePriorityScore',
  'RecordOpportunityPriorityScore',
  'RecordOperationalTelemetry',
  'ReconcileGrowthFunnelAttribution',
  'HandleSeoIndexRegression',
  'HandleSeoPipelineAuthStale',
]);

export const HITL_APPROVAL_GATE_ACTIONS = Object.freeze([
  'ApproveExternalDispatch',
  'RejectExternalDispatch',
  'ExecuteApprovedExternalDispatch',
  'ApproveScenarioReview',
  'RejectScenarioReview',
  'ApproveAndMergeScenarioReview',
  'MergeScenarioProposal',
  'MergeOutreachFollowUpProposal',
  'MergeSalesCollateralProposal',
  'MergePostMeetingFollowThrough',
  'MergeExternalDistributionProposal',
  'MergeCommunicationIntakeConsultation',
]);

const SYSTEM_ORCHESTRATION_SET = new Set(SYSTEM_ORCHESTRATION_ACTIONS);
const HITL_APPROVAL_GATE_SET = new Set(HITL_APPROVAL_GATE_ACTIONS);

export function classifyActionGovernanceTier(actionName) {
  if (HITL_APPROVAL_GATE_SET.has(actionName)) return 'hitl_approval_gate';
  if (SYSTEM_ORCHESTRATION_SET.has(actionName)) return 'system_orchestration';
  return 'business_intent';
}

function stampActionGovernanceTiers(actions) {
  for (const action of actions) {
    const tier = classifyActionGovernanceTier(action.apiName);
    const visibility =
      tier === 'system_orchestration'
        ? 'internal'
        : tier === 'hitl_approval_gate'
          ? 'approval_gate'
          : 'primary';
    const existingClasses = (action.typeClasses ?? []).filter(c => c.kind !== 'action-tier');
    action.typeClasses = [...existingClasses, { kind: 'action-tier', name: tier }];
    action.renderHints = {
      ...(action.renderHints ?? {}),
      actionTier: tier,
      visibility: action.renderHints?.visibility ?? visibility,
    };
  }
}

function enrichActionObjectParameters(actions, validObjectTypes) {
  for (const action of actions) {
    if (INTERFACE_ACTION_PARAM_SKIP.has(action.apiName)) continue;
    const props = action.parameters?.properties;
    const required = new Set(action.parameters?.required ?? []);
    if (!props || typeof props !== 'object') continue;
    const objParams = { ...(action.objectParameters ?? {}) };
    let changedObj = false;
    for (const [paramName, schema] of Object.entries(props)) {
      if (!required.has(paramName)) continue;
      const singleTypes = schema?.type === 'object' && schema?.properties?.id ? schema?.properties?.type?.enum : null;
      if (Array.isArray(singleTypes) && singleTypes.length === 1 && validObjectTypes.has(singleTypes[0]) && !objParams[paramName]) {
        objParams[paramName] = singleTypes[0];
        changedObj = true;
      }
    }
    if (changedObj) action.objectParameters = objParams;
  }
}

const objectTypes = structuredClone([
  ...deliveryObjectTypes,
  ...crmObjectTypes,
  ...executionObjectTypes,
  ...seoGeoObjectTypes,
]);

const linkTypes = [
  ...deliveryLinkTypes,
  ...crmLinkTypes,
  ...executionLinkTypes,
  ...seoGeoLinkTypes,
];

const actionTypes = structuredClone([
  ...deliveryActionTypes,
  ...crmActionTypes,
  ...executionActionTypes,
  ...seoGeoActionTypes,
]);

const functionTypes = structuredClone([
  ...foundationFunctionTypes,
  ...deliveryFunctionTypes,
  ...crmFunctionTypes,
  ...executionFunctionTypes,
  ...seoGeoFunctionTypes,
]);

// 三个查询共享同一份经营口径，保留原 count 和 totalsByCurrency 供旧调用方使用。
const opportunityList = functionTypes.find(fn => fn.apiName === 'ListActiveOpportunities').returns;
const confirmationState = {
  type: 'string',
  enum: [...sharedProperties.find(p => p.apiName === 'confirmationState').schema.enum, 'unknown'],
};
const { count, totalsByCurrency, items } = opportunityList.properties;
const salesSummary = {
  type: 'object',
  properties: { count, totalsByCurrency },
  required: ['count', 'totalsByCurrency'],
  additionalProperties: false,
};
opportunityList.description = 'count 和 totalsByCurrency 包含筛选后的全部记录，含招聘及暂定记录。已确认客户销售请看 confirmedClientSales。';
items.items.properties.confirmationState = confirmationState;
items.items.required.push('confirmationState');
opportunityList.properties.confirmedClientSales = salesSummary;
opportunityList.properties.byTrackAndConfirmation = {
  type: 'array',
  items: {
    ...salesSummary,
    properties: { pipelineTrack: { type: 'string' }, confirmationState, count, totalsByCurrency },
    required: ['pipelineTrack', 'confirmationState', 'count', 'totalsByCurrency'],
  },
};
opportunityList.required.push('confirmedClientSales', 'byTrackAndConfirmation');
for (const name of ['GetExecutiveOverview', 'GetExecutiveOverviewIncludingRestricted']) {
  functionTypes.find(fn => fn.apiName === name).returns.properties.activeOpportunities = structuredClone(opportunityList);
}

unifyDataScopeEnums(objectTypes);
unifyDataScopeEnums(actionTypes);
unifyDataScopeEnums(functionTypes);
enrichActionObjectParameters(actionTypes, new Set(objectTypes.map(o => o.apiName)));
stampActionGovernanceTiers(actionTypes);

export const dataSources = [
  ...crmDataSources,
  ...executionDataSources,
  ...seoGeoDataSources,
];

export const businessObjectTypeNames = objectTypes.map(item => item.apiName);
export const businessLinkTypeNames = linkTypes.map(item => item.apiName);
export const scenarioMergeAction = buildScenarioMergeAction(businessObjectTypeNames, businessLinkTypeNames);

const linkNamesForObjects = allowedObjects => {
  const set = new Set(allowedObjects);
  return linkTypes
    .filter(l => set.has(l.from.type) && set.has(l.to.type))
    .map(l => l.apiName);
};

const salesObjects = [
  'Organization',
  'Person',
  'Opportunity',
  'Evidence',
  'CommunicationIntake',
  'OutreachThread',
  'SalesCollateralRequest',
  'ScheduleEvent',
  'ExternalDispatch',
  'Project',
  'Asset',
  'Decision',
];

const deliveryObjects = [
  'Project',
  'Commitment',
  'AcceptanceCriterion',
  'DeliverableVersion',
  'AcceptanceReview',
  'ProjectSummary',
  'WorkItem',
  'Dependency',
  'Decision',
  'CommercialMilestone',
  'Asset',
  'ScheduleEvent',
  'Evidence',
  'Organization',
  'Person',
  'Opportunity',
];

const seoGeoObjects = [
  'WebPage',
  'BuyerIntentCluster',
  'GeoCitationRun',
  'DistributionAsset',
  'GrowthHypothesis',
  'Project',
  'Opportunity',
  'Person',
  'Evidence',
  'Decision',
  'Dependency',
  'DeliverableVersion',
  'ExternalDispatch',
  'Asset',
];

const executiveObjects = [
  'Project',
  'Commitment',
  'AcceptanceReview',
  'ProjectSummary',
  'Organization',
  'Person',
  'Opportunity',
  'WorkItem',
  'Dependency',
  'Decision',
  'CommercialMilestone',
  'ScheduleEvent',
  'ExternalDispatch',
  'OutreachThread',
  'SalesCollateralRequest',
  'WebPage',
  'BuyerIntentCluster',
  'GrowthHypothesis',
];

export const agentProfiles = [
  {
    apiName: 'SalesCrmAgent',
    terms: ['商机', '客户', '外联', '销售物料', '沟通线索', '会后跟进', 'CRM', '沉默跟进'],
    objects: salesObjects,
    interfaces: ['ProvenanceTracked', 'Accountable'],
    links: linkNamesForObjects(salesObjects),
    actions: [
      'RegisterOrganization',
      'UpdateOrganizationProfile',
      'MergeOrganizations',
      'RegisterPerson',
      'UpdatePersonProfile',
      'MergePersons',
      'RecordOpportunity',
      'UpdateOpportunityDetails',
      'AdvanceOpportunityStage',
      'ReopenOpportunity',
      'SubmitCrmSalesSignal',
      'DismissCommunicationIntake',
      'LinkCrmRelationships',
      'UpsertOutreachThread',
      'ProposeOutreachFollowUp',
      'RequestSalesCollateral',
      'ProposeTailoredSalesCollateral',
      'MarkSalesCollateralDelivered',
      'CancelSalesCollateralRequest',
      'ProposePostMeetingFollowThrough',
      'UpdateExternalDispatchDraft',
      'SubmitScenarioReview',
      'SubmitScenarioReviewForMerge',
    ],
    functions: [
      'ListActiveOpportunities',
      'ListOutreachThreads',
      'ListPendingCommunicationIntakes',
      'ListSalesCollateralRequests',
      'AnalyzeCrmPipelineHygiene',
      'GetCommunicationIntakeContext',
      'GetOutreachFollowUpContext',
      'GetSalesCollateralContext',
      'GetMeetingFollowThroughContext',
      'GeneratePreMeetingBrief',
    ],
    instructions: [
      {
        action: 'ProposeOutreachFollowUp',
        text: '外联沉默跟进须在 Scenario 中草拟并提交独立审阅，严禁绕过 Tier-2 审批直接外发。',
      },
      {
        action: 'ProposeTailoredSalesCollateral',
        text: '定制销售物料提案须先绑定目标组织与商机上下文，审批后再标记交付。',
      },
    ],
  },
  {
    apiName: 'DeliveryGovernanceAgent',
    terms: ['项目', '交付', '承诺', '验收', '工作项', '阻塞依赖', '决策', '商业节点', '行程'],
    objects: deliveryObjects,
    interfaces: ['ProvenanceTracked', 'Accountable', 'Blockable'],
    links: linkNamesForObjects(deliveryObjects),
    actions: [
      'RegisterProject',
      'UpdateProjectDimensions',
      'RecordCommitment',
      'CancelCommitment',
      'AddAcceptanceCriterion',
      'UpdateCommitmentMetadata',
      'SubmitDeliverable',
      'RecordAcceptance',
      'RecordWorkItem',
      'UpdateWorkItemStatus',
      'RecordDependency',
      'ResolveDependency',
      'RecordDecision',
      'ResolveDecision',
      'RecordEvidence',
      'RetractEvidence',
      'RegisterAsset',
      'UpdateAsset',
      'RecordCommercialMilestone',
      'AdvanceCommercialMilestone',
      'PublishProjectSummary',
      'MarkProjectSummaryStale',
      'RevokeProjectSummary',
      'UpdateScheduleEventStatus',
      'SubmitScenarioReview',
    ],
    functions: [
      'ListAttentionCommitments',
      'ListPendingAcceptances',
      'ListPendingDecisions',
      'ListUpcomingCompanySchedules',
      'ListOwnedProductsAndAssets',
      'GetExecutiveOverview',
    ],
    instructions: [
      {
        action: 'RecordAcceptance',
        text: '交付验收须提供独立于内部验证来源的客户验收证据，禁止自验自批。',
      },
    ],
  },
  {
    apiName: 'SeoGeoGrowthAgent',
    terms: ['SEO', 'GEO', '网页索引', '意图词簇', 'AI引用', '站外分发', '增长假设'],
    objects: seoGeoObjects,
    interfaces: ['ProvenanceTracked', 'Accountable', 'Blockable'],
    links: linkNamesForObjects(seoGeoObjects),
    actions: [
      'RegisterWebPage',
      'ConfirmWebPageDeployment',
      'VerifySearchRecrawl',
      'RegisterBuyerIntentCluster',
      'RecordGeoCitationRun',
      'ProposeExternalDistribution',
      'VerifyExternalDistribution',
      'ProposeGrowthHypothesis',
      'AdvanceGrowthHypothesisStage',
      'RecordGrowthPrMerged',
      'SubmitScenarioReview',
    ],
    functions: [
      'GetSeoGeoOpsOverview',
      'ListWebPages',
      'ListBuyerIntentClusters',
      'ListGeoCitationRuns',
      'ListDistributionAssets',
      'ListGrowthHypotheses',
      'CheckGrowthMachineryCompliance',
    ],
    instructions: [
      {
        action: 'ProposeExternalDistribution',
        text: '站外分发资产默认 company_internal，经审阅核验后方可转为 public_safe；严禁包含 client_confidential 内容。',
      },
    ],
  },
  {
    apiName: 'ExecutiveReadonlyAgent',
    terms: ['经营总览', '风险', '待决事项', '待验收', '商机管线', '增长概览', '只读查询'],
    objects: executiveObjects,
    interfaces: ['ProvenanceTracked', 'Accountable', 'Blockable'],
    links: linkNamesForObjects(executiveObjects),
    actions: [],
    functions: [
      'GetExecutiveOverview',
      'GetExecutiveOverviewIncludingRestricted',
      'ListActiveOpportunities',
      'ListAttentionCommitments',
      'ListPendingAcceptances',
      'ListPendingDecisions',
      'ListPendingCommunicationIntakes',
      'ListExternalDispatches',
      'ListUpcomingCompanySchedules',
      'AnalyzeCrmPipelineHygiene',
      'GetSeoGeoOpsOverview',
      'CheckGrowthMachineryCompliance',
    ],
    instructions: [
      {
        function: 'GetExecutiveOverview',
        text: '只读经营态势分析角色不具备任何账本写入权限；如需变更请转交对应业务 Agent 或走 Scenario 审批。',
      },
    ],
  },
];

export const ontology = {
  id: MDN_COMPANY_ONTOLOGY_ID,
  version: MDN_COMPANY_ONTOLOGY_VERSION,
  classification: { sensitivity: 'INTERNAL', compartments: [] },
  valueTypes,
  structTypes,
  sharedProperties,
  typeGroups,
  agentProfiles,
  objectTypes,
  interfaceTypes,
  linkTypes,
  functionTypes,
  actionTypes,
  dataSources,
};

/**
 * Compile the modular MDNCompany source definition into an immutable Foundry
 * `eigos-ontology-package-v1` bundle with native Scenario review/merge contracts
 * and all 19 Machinery ProcessLogs attached.
 */
export async function compileMdnCompanyOntology(engineDirectory) {
  const fromEngine = rel => import(pathToFileURL(resolve(engineDirectory, rel)).href);
  const [
    { Ontology },
    { addProcessLogs },
    { scenarioInterface, scenarioObjectType, scenarioReviewDefinitions },
    { decisionInterfaces },
  ] = await Promise.all([
    fromEngine('packages/ontology/model.js'),
    fromEngine('packages/ontology/process-definition.js'),
    fromEngine('packages/ontology/scenario-definition.js'),
    fromEngine('packages/ontology/decision-definition.js'),
  ]);

  const definition = structuredClone(ontology);

  // Attach Foundry native Scenario & HITL Scenario Review + Merge contracts
  if (!definition.interfaceTypes.some(t => t.apiName === scenarioInterface.apiName)) {
    definition.interfaceTypes.push(structuredClone(scenarioInterface));
  }
  if (!definition.objectTypes.some(t => t.apiName === scenarioObjectType.apiName)) {
    definition.objectTypes.push(structuredClone(scenarioObjectType));
  }
  const existingActionNames = new Set(definition.actionTypes.map(a => a.apiName));
  for (const action of [
    ...structuredClone(scenarioReviewDefinitions),
    structuredClone(scenarioMergeAction),
    structuredClone(communicationIntakeMergeAction),
  ]) {
    if (!existingActionNames.has(action.apiName)) {
      definition.actionTypes.push(action);
      existingActionNames.add(action.apiName);
    }
  }
  stampActionGovernanceTiers(definition.actionTypes);

  // Attach 18 standard Foundry Machinery ProcessLogs via addProcessLogs
  addProcessLogs(definition, [
    { type: 'Commitment', property: 'state' },
    { type: 'Decision', property: 'status' },
    { type: 'Opportunity', property: 'stage' },
    { type: 'CommercialMilestone', property: 'status' },
    { type: 'CommunicationIntake', property: 'triageState' },
    { type: 'ScheduleEvent', property: 'status' },
    { type: 'ExternalDispatch', property: 'status' },
    { type: 'SalesCollateralRequest', property: 'status' },
    { type: 'GrowthHypothesis', property: 'stage' },
    { type: 'DistributionAsset', property: 'status' },
    { type: 'Project', property: 'deliveryStage' },
    { type: 'WorkItem', property: 'status' },
    { type: 'Dependency', property: 'status' },
    { type: 'WebPage', property: 'indexStatus' },
    { type: 'Asset', property: 'status' },
    { type: 'ProjectSummary', property: 'status' },
    { type: 'Organization', property: 'customerStatus' },
    { type: 'Evidence', property: 'meetingFollowThroughStatus' },
  ]);

  // Attach OutreachThreadStateLog preserving canonical apiName used by live dwell rules
  if (!definition.objectTypes.some(t => t.apiName === outreachThreadStateLogObjectType.apiName)) {
    definition.objectTypes.push(structuredClone(outreachThreadStateLogObjectType));
  }
  if (!definition.linkTypes.some(l => l.apiName === outreachThreadStateLogLinkType.apiName)) {
    definition.linkTypes.push(structuredClone(outreachThreadStateLogLinkType));
  }

  // Attach all 19 Machinery process models (100% of stateful business objects)
  const machineryByLogName = {
    CommitmentStateLog: commitmentMachinery,
    DecisionStatusLog: decisionMachinery,
    OpportunityStageLog: opportunityMachinery,
    CommercialMilestoneStatusLog: commercialMilestoneMachinery,
    CommunicationIntakeTriageStateLog: communicationIntakeMachinery,
    ScheduleEventStatusLog: scheduleEventMachinery,
    ExternalDispatchStatusLog: externalDispatchMachinery,
    OutreachThreadStateLog: outreachThreadMachinery,
    SalesCollateralRequestStatusLog: salesCollateralMachinery,
    GrowthHypothesisStageLog: growthHypothesisMachinery,
    DistributionAssetStatusLog: distributionAssetMachinery,
    ProjectDeliveryStageLog: projectDeliveryStageMachinery,
    WorkItemStatusLog: workItemMachinery,
    DependencyStatusLog: dependencyMachinery,
    WebPageIndexStatusLog: webPageIndexStatusMachinery,
    AssetStatusLog: assetMachinery,
    ProjectSummaryStatusLog: projectSummaryMachinery,
    OrganizationCustomerStatusLog: organizationCustomerMachinery,
    EvidenceMeetingFollowThroughStatusLog: evidenceMeetingFollowThroughMachinery,
  };
  for (const [logName, machinery] of Object.entries(machineryByLogName)) {
    const obj = definition.objectTypes.find(type => type.apiName === logName);
    if (!obj) {
      throw new Error(`Missing ProcessLog ObjectType while attaching machinery: ${logName}`);
    }
    obj.machinery = structuredClone(machinery);
  }

  // 决策由 Foundry 管理，不能加入通用 Scenario 的可写对象范围。
  addCommercialContracts(definition, decisionInterfaces);
  const compiled = new Ontology(definition);
  return {
    model: compiled,
    bundle: {
      format: 'eigos-ontology-package-v1',
      ontology: compiled.document.id,
      version: compiled.document.version,
      digest: compiled.digest,
      document: compiled.document,
    },
  };
}
