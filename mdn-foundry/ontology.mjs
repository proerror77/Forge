// ===========================================================================
// MDNCompany (v0.8.8) — Root Ontology Composition
// Grounded in Palantir Official Modeling Principles & MDN Foundry 0.18.0:
// - 5 Modular Domain Files under ./ontology/:
//     * foundation.mjs              — SharedProperties, TypeGroups, Interfaces,
//                                     Schema Classifications, Scenario Merge, Cross-Domain Fns
//     * crm-and-outreach.mjs        — Organization, Person, Opportunity, Evidence,
//                                     CommunicationIntake, OutreachThread, SalesCollateralRequest
//     * delivery-governance.mjs     — Project, Commitment, AcceptanceCriterion,
//                                     DeliverableVersion, AcceptanceReview, ProjectSummary
//     * execution-and-commercial.mjs — WorkItem, Dependency, Decision, ScheduleEvent,
//                                     ExternalDispatch, CommercialMilestone, Asset,
//                                     FeishuTaskCompletionSignal
//     * seo-geo-growth.mjs          — WebPage, BuyerIntentCluster, GeoCitationRun,
//                                     DistributionAsset, GrowthHypothesis (v0.8.0 additive)
// - Compiled with 1 OntologyScenario + 11 Machinery ProcessLogs = 38 ObjectTypes,
//   114 LinkTypes, 10 DataSources, 5 InterfaceTypes, 10 SharedProperties, 6 TypeGroups.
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
  typeGroups,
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
  typeGroups,
  webPageIndexStatusMachinery,
  workItemMachinery,
};

const objectTypes = [
  ...deliveryObjectTypes,
  ...crmObjectTypes,
  ...executionObjectTypes,
  ...seoGeoObjectTypes,
];

const linkTypes = [
  ...deliveryLinkTypes,
  ...crmLinkTypes,
  ...executionLinkTypes,
  ...seoGeoLinkTypes,
];

const actionTypes = [
  ...deliveryActionTypes,
  ...crmActionTypes,
  ...executionActionTypes,
  ...seoGeoActionTypes,
];

const functionTypes = [
  ...foundationFunctionTypes,
  ...deliveryFunctionTypes,
  ...crmFunctionTypes,
  ...executionFunctionTypes,
  ...seoGeoFunctionTypes,
];

export const dataSources = [
  ...crmDataSources,
  ...executionDataSources,
  ...seoGeoDataSources,
];

export const businessObjectTypeNames = objectTypes.map(item => item.apiName);
export const businessLinkTypeNames = linkTypes.map(item => item.apiName);
export const scenarioMergeAction = buildScenarioMergeAction(businessObjectTypeNames, businessLinkTypeNames);

export const ontology = {
  id: MDN_COMPANY_ONTOLOGY_ID,
  version: MDN_COMPANY_ONTOLOGY_VERSION,
  sharedProperties,
  typeGroups,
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
 * and all 9 Machinery ProcessLogs attached.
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
