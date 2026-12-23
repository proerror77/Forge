// ===========================================================================
// MDNCompany (v0.9.0) — Root Ontology Composition
// Grounded in Palantir Official Modeling Principles & MDN Foundry 0.20.2:
// - 5 Modular Domain Files under ./ontology/:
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
// - Compiled with 1 OntologyScenario + 19 Machinery ProcessLogs = 47 ObjectTypes,
//   124 LinkTypes, 11 DataSources, 5 InterfaceTypes, 10 SharedProperties,
//   4 ValueTypes, 1 StructType, 7 TypeGroups, 4 AgentProfiles.
// ===========================================================================

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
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

function enrichActionObjectParameters(actions, validObjectTypes) {
  for (const action of actions) {
    if (INTERFACE_ACTION_PARAM_SKIP.has(action.apiName)) continue;
    const props = action.parameters?.properties;
    if (!props || typeof props !== 'object') continue;
    const objParams = { ...(action.objectParameters ?? {}) };
    const listParams = { ...(action.objectListParameters ?? {}) };
    let changedObj = false;
    let changedList = false;
    for (const [paramName, schema] of Object.entries(props)) {
      const singleTypes = schema?.type === 'object' && schema?.properties?.id ? schema?.properties?.type?.enum : null;
      if (Array.isArray(singleTypes) && singleTypes.length === 1 && validObjectTypes.has(singleTypes[0]) && !objParams[paramName]) {
        objParams[paramName] = singleTypes[0];
        changedObj = true;
      }
      const listTypes =
        schema?.type === 'array' && schema?.items?.type === 'object' && schema?.items?.properties?.id
          ? schema?.items?.properties?.type?.enum
          : null;
      if (Array.isArray(listTypes) && listTypes.length === 1 && validObjectTypes.has(listTypes[0]) && !listParams[paramName]) {
        listParams[paramName] = listTypes[0];
        changedList = true;
      }
    }
    if (changedObj) action.objectParameters = objParams;
    if (changedList) action.objectListParameters = listParams;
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

unifyDataScopeEnums(objectTypes);
unifyDataScopeEnums(actionTypes);
unifyDataScopeEnums(functionTypes);
enrichActionObjectParameters(actionTypes, new Set(objectTypes.map(o => o.apiName)));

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
      'RegisterPerson',
      'UpdatePersonProfile',
      'RecordOpportunity',
      'UpdateOpportunityDetails',
      'AdvanceOpportunityStage',
      'SubmitCrmSalesSignal',
      'LinkCrmRelationships',
      'UpsertOutreachThread',
      'ProposeOutreachFollowUp',
      'RequestSalesCollateral',
      'ProposeTailoredSalesCollateral',
      'MarkSalesCollateralDelivered',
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
  ] = await Promise.all([
    fromEngine('packages/ontology/model.js'),
    fromEngine('packages/ontology/process-definition.js'),
    fromEngine('packages/ontology/scenario-definition.js'),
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
