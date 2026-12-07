import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
export const MDN_FOUNDRY_DIR = resolve(THIS_DIR, '..');
export const DEFAULT_MDN_COMPANY_ONTOLOGY_SNAPSHOT_PATH = resolve(
  THIS_DIR,
  'mdn-company-v0.7.2-ontology.json',
);

export const MDN_COMPANY_WORKSHOP_ID = 'mdn-company-workshop';
export const MDN_COMPANY_WORKSHOP_VERSION = '0.7.2';
export const MDN_COMPANY_DEFAULT_CUSTOMER_ID = 'mdn-company';

export const MDN_COMPANY_PARAMETERS = [
  {
    name: 'workspaceLabel',
    kind: 'string',
    required: false,
    default: 'MDNCompany Workshop',
    description: 'ManDoNothing 企业经营与 CRM 业务应用展示名称',
  },
  {
    name: 'defaultTimeZone',
    kind: 'string',
    required: false,
    default: 'Asia/Shanghai',
    description: '企业运营与外联跟进视图默认时区标识',
  },
];

export const MDN_COMPANY_WORKSHOP_VIEWS = [
  // ---- Metrics (4) ----
  {
    id: 'metric-pending-decisions',
    title: '待决策事项',
    kind: 'metric',
    objectType: 'Decision',
    where: { status: 'pending' },
  },
  {
    id: 'metric-due-outreach',
    title: '到期外联跟进',
    kind: 'metric',
    objectType: 'OutreachThread',
    where: { replyState: 'follow_up_due' },
  },
  {
    id: 'metric-requested-collateral',
    title: '待交付销售物料',
    kind: 'metric',
    objectType: 'SalesCollateralRequest',
    where: { status: 'requested' },
  },
  {
    id: 'metric-pending-dispatches',
    title: '待审批外部外发',
    kind: 'metric',
    objectType: 'ExternalDispatch',
    where: { status: 'pending_approval' },
  },

  // ---- Decision: list + detail + ResolveDecision ----
  {
    id: 'list-pending-decisions',
    title: '待决策队列',
    kind: 'list',
    objectType: 'Decision',
    where: { status: 'pending' },
    columns: ['name', 'question', 'affectedScope', 'dueAt', 'updatedAt'],
  },
  {
    id: 'detail-decision',
    title: '决策详情',
    kind: 'detail',
    objectType: 'Decision',
    columns: [
      'name',
      'status',
      'question',
      'affectedScope',
      'optionsSummary',
      'decisionOutcome',
      'rationale',
      'dueAt',
      'decidedAt',
      'decidedBy',
      'updatedAt',
    ],
  },
  {
    id: 'action-resolve-decision',
    title: '裁定决策',
    kind: 'action_form',
    objectType: 'Decision',
    where: { status: 'pending' },
    action: 'ResolveDecision',
    columns: ['name', 'question', 'affectedScope', 'dueAt'],
  },

  // ---- OutreachThread: list + detail + ProposeOutreachFollowUp + CheckOutreachSilence ----
  {
    id: 'list-due-outreach',
    title: '到期外联跟进列表',
    kind: 'list',
    objectType: 'OutreachThread',
    where: { replyState: 'follow_up_due' },
    columns: ['name', 'peerLabel', 'channel', 'cadenceStage', 'nextFollowUpAt', 'followUpAttemptCount'],
  },
  {
    id: 'detail-outreach-thread',
    title: '外联线程详情',
    kind: 'detail',
    objectType: 'OutreachThread',
    columns: [
      'name',
      'channel',
      'peerLabel',
      'subject',
      'replyState',
      'cadenceStage',
      'followUpAttemptCount',
      'lastOutboundAt',
      'lastInboundAt',
      'nextFollowUpAt',
      'lastMessageSummary',
      'followUpStrategySummary',
      'targetRecipientHint',
      'updatedAt',
    ],
  },
  {
    id: 'action-propose-outreach-followup',
    title: '拟定外联跟进',
    kind: 'action_form',
    objectType: 'OutreachThread',
    where: { replyState: 'follow_up_due' },
    action: 'ProposeOutreachFollowUp',
    columns: ['name', 'peerLabel', 'channel', 'cadenceStage', 'nextFollowUpAt'],
  },
  {
    id: 'action-check-outreach-silence',
    title: '检查外联静默',
    kind: 'action_form',
    objectType: 'OutreachThread',
    where: { replyState: 'follow_up_due' },
    action: 'CheckOutreachSilence',
    columns: ['name', 'peerLabel', 'channel', 'lastOutboundAt', 'lastInboundAt'],
  },

  // ---- Opportunity: qualified + lead + detail + UpdateOpportunityDetails + AdvanceOpportunityStage ----
  {
    id: 'list-qualified-opportunities',
    title: '已验证商机',
    kind: 'list',
    objectType: 'Opportunity',
    where: { stage: 'qualified' },
    columns: ['name', 'pipelineTrack', 'amount', 'currency', 'pricingStatus', 'nextAction', 'nextActionDue'],
  },
  {
    id: 'list-lead-opportunities',
    title: '线索阶段商机',
    kind: 'list',
    objectType: 'Opportunity',
    where: { stage: 'lead' },
    columns: ['name', 'pipelineTrack', 'opportunityType', 'pricingStatus', 'nextAction', 'nextActionDue'],
  },
  {
    id: 'detail-opportunity',
    title: '商机详情',
    kind: 'detail',
    objectType: 'Opportunity',
    columns: [
      'name',
      'stage',
      'pipelineTrack',
      'opportunityType',
      'amount',
      'currency',
      'pricingStatus',
      'winRate',
      'salesFollowUpOwned',
      'nextAction',
      'nextActionDue',
      'confirmationState',
      'updatedAt',
    ],
  },
  {
    id: 'action-update-opportunity',
    title: '更新商机信息',
    kind: 'action_form',
    objectType: 'Opportunity',
    action: 'UpdateOpportunityDetails',
    columns: ['name', 'stage', 'amount', 'currency', 'nextAction', 'nextActionDue'],
  },
  {
    id: 'action-advance-opportunity-stage',
    title: '推进商机阶段',
    kind: 'action_form',
    objectType: 'Opportunity',
    action: 'AdvanceOpportunityStage',
    columns: ['name', 'stage', 'pricingStatus', 'nextAction', 'nextActionDue'],
  },

  // ---- SalesCollateralRequest: list + detail + MarkSalesCollateralDelivered ----
  {
    id: 'list-requested-collateral',
    title: '待交付销售物料列表',
    kind: 'list',
    objectType: 'SalesCollateralRequest',
    where: { status: 'requested' },
    columns: ['name', 'collateralKind', 'targetIndustry', 'language', 'deliveryChannel', 'updatedAt'],
  },
  {
    id: 'detail-sales-collateral',
    title: '销售物料需求详情',
    kind: 'detail',
    objectType: 'SalesCollateralRequest',
    columns: [
      'name',
      'status',
      'collateralKind',
      'targetIndustry',
      'painPointsSummary',
      'language',
      'deliveryChannel',
      'customHeadline',
      'proposalSummary',
      'generatedArtifactPath',
      'previewUrl',
      'updatedAt',
    ],
  },
  {
    id: 'action-mark-collateral-delivered',
    title: '标记物料已交付',
    kind: 'action_form',
    objectType: 'SalesCollateralRequest',
    where: { status: 'requested' },
    action: 'MarkSalesCollateralDelivered',
    columns: ['name', 'collateralKind', 'targetIndustry', 'deliveryChannel'],
  },

  // ---- CommunicationIntake: decision_escalated + ingested + detail + ProposeCommunicationIntakeConsultation ----
  {
    id: 'list-escalated-intakes',
    title: '待人工复核沟通线索',
    kind: 'list',
    objectType: 'CommunicationIntake',
    where: { triageState: 'decision_escalated' },
    columns: [
      'name',
      'channel',
      'peerLabel',
      'relationshipClass',
      'aipConsultationStatus',
      'aipRecommendedDisposition',
      'updatedAt',
    ],
  },
  {
    id: 'list-ingested-intakes',
    title: '待分拣沟通线索',
    kind: 'list',
    objectType: 'CommunicationIntake',
    where: { triageState: 'ingested' },
    columns: ['name', 'channel', 'peerLabel', 'relationshipClass', 'confidence', 'updatedAt'],
  },
  {
    id: 'detail-communication-intake',
    title: '沟通线索详情',
    kind: 'detail',
    objectType: 'CommunicationIntake',
    columns: [
      'name',
      'channel',
      'triageState',
      'relationshipClass',
      'peerLabel',
      'topicSummary',
      'actionableSales',
      'confidence',
      'proposedNextAction',
      'triageReason',
      'aipConsultationStatus',
      'aipRecommendedDisposition',
      'aipConsultationSummary',
      'updatedAt',
    ],
  },
  {
    id: 'action-consult-communication-intake',
    title: '拟定线索处置建议',
    kind: 'action_form',
    objectType: 'CommunicationIntake',
    where: { triageState: 'decision_escalated' },
    action: 'ProposeCommunicationIntakeConsultation',
    columns: ['name', 'channel', 'peerLabel', 'aipConsultationStatus', 'topicSummary'],
  },

  // ---- ExternalDispatch: approval_queue + detail + RejectExternalDispatch ----
  {
    id: 'approval-external-dispatches',
    title: '外部外发审批队列',
    kind: 'approval_queue',
    objectType: 'ExternalDispatch',
    where: { status: 'pending_approval' },
    action: 'ApproveExternalDispatch',
    columns: ['name', 'connector', 'operation', 'governanceTier', 'targetSummary', 'updatedAt'],
  },
  {
    id: 'detail-external-dispatch',
    title: '外部外发详情',
    kind: 'detail',
    objectType: 'ExternalDispatch',
    columns: [
      'name',
      'status',
      'connector',
      'operation',
      'governanceTier',
      'targetSummary',
      'payloadJson',
      'approvalNote',
      'dispatchReceipt',
      'externalResourceId',
      'updatedAt',
    ],
  },
  {
    id: 'action-reject-external-dispatch',
    title: '驳回外部外发',
    kind: 'action_form',
    objectType: 'ExternalDispatch',
    where: { status: 'pending_approval' },
    action: 'RejectExternalDispatch',
    columns: ['name', 'connector', 'operation', 'targetSummary'],
  },
];

export const MDN_COMPANY_OBJECT_VIEWS = [
  {
    type: 'Decision',
    title: '决定事项（Decision）',
    properties: [
      'name',
      'status',
      'question',
      'affectedScope',
      'optionsSummary',
      'decisionOutcome',
      'rationale',
      'dueAt',
      'decidedAt',
      'decidedBy',
      'updatedAt',
    ],
    links: ['project', 'deciderPerson', 'sourceIntakes', 'basisEvidence', 'statusLogs'],
    actions: ['ResolveDecision'],
  },
  {
    type: 'Opportunity',
    title: '商机（Opportunity）',
    properties: [
      'name',
      'stage',
      'pipelineTrack',
      'opportunityType',
      'amount',
      'currency',
      'pricingStatus',
      'winRate',
      'salesFollowUpOwned',
      'nextAction',
      'nextActionDue',
      'updatedAt',
    ],
    links: [
      'organization',
      'primaryContact',
      'ownerPerson',
      'outreachThreads',
      'salesCollateralRequests',
      'communicationIntakes',
      'externalDispatches',
      'projects',
    ],
    actions: ['UpdateOpportunityDetails', 'AdvanceOpportunityStage'],
  },
  {
    type: 'OutreachThread',
    title: '外联跟进线程（OutreachThread）',
    properties: [
      'name',
      'channel',
      'peerLabel',
      'subject',
      'replyState',
      'cadenceStage',
      'followUpAttemptCount',
      'lastOutboundAt',
      'lastInboundAt',
      'nextFollowUpAt',
      'lastMessageSummary',
      'followUpStrategySummary',
      'updatedAt',
    ],
    links: ['organization', 'opportunity', 'ownerPerson', 'latestIntake', 'externalDispatches'],
    actions: ['ProposeOutreachFollowUp', 'CheckOutreachSilence', 'MergeOutreachFollowUpProposal'],
  },
  {
    type: 'SalesCollateralRequest',
    title: '销售物料需求单（SalesCollateralRequest）',
    properties: [
      'name',
      'status',
      'collateralKind',
      'targetIndustry',
      'painPointsSummary',
      'language',
      'deliveryChannel',
      'customHeadline',
      'proposalSummary',
      'generatedArtifactPath',
      'previewUrl',
      'updatedAt',
    ],
    links: [
      'organization',
      'opportunity',
      'ownerPerson',
      'sourceIntake',
      'templateAsset',
      'deliverable',
      'externalDispatch',
    ],
    actions: ['ProposeTailoredSalesCollateral', 'MergeSalesCollateralProposal', 'MarkSalesCollateralDelivered'],
  },
  {
    type: 'CommunicationIntake',
    title: '沟通线索摄入单（CommunicationIntake）',
    properties: [
      'name',
      'channel',
      'triageState',
      'relationshipClass',
      'peerLabel',
      'topicSummary',
      'actionableSales',
      'confidence',
      'proposedNextAction',
      'aipConsultationStatus',
      'aipRecommendedDisposition',
      'aipConsultationSummary',
      'updatedAt',
    ],
    links: [
      'matchedOrganization',
      'matchedOpportunity',
      'ownerPerson',
      'escalatedDecision',
      'outreachThreads',
      'salesCollateralRequests',
    ],
    actions: [
      'TriageCommunicationIntake',
      'ProposeCommunicationIntakeConsultation',
      'MergeCommunicationIntakeConsultation',
    ],
  },
];

export function resolveDefaultFoundryEngineDir() {
  if (process.env.MDN_FOUNDRY_ENGINE_DIR) return resolve(process.env.MDN_FOUNDRY_ENGINE_DIR);
  const companyEnv = join(process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company'), 'env');
  if (existsSync(companyEnv)) {
    const match = readFileSync(companyEnv, 'utf8').match(/^MDN_FOUNDRY_ENGINE_DIR=(.+)$/m);
    if (match?.[1]) return resolve(match[1].trim().replace(/^['"]|['"]$/g, ''));
  }
  throw new Error('Set MDN_FOUNDRY_ENGINE_DIR or configure ~/.mdn-company/env');
}

export function loadMdnCompanyOntologyPackage(explicitPath) {
  const candidates = [
    explicitPath ? resolve(explicitPath) : null,
    join(process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company'), 'installation', 'ontology.json'),
    DEFAULT_MDN_COMPANY_ONTOLOGY_SNAPSHOT_PATH,
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return JSON.parse(readFileSync(candidate, 'utf8'));
    }
  }
  throw new Error(`Unable to locate MDNCompany v0.7.2 ontology package in: ${candidates.join(', ')}`);
}

export async function buildMdnCompanySolutionPackage(options = {}) {
  const engineDir = resolve(options.engineDir ?? resolveDefaultFoundryEngineDir());
  const { packageSolution } = await import(
    pathToFileURL(resolve(engineDir, 'packages/runtime/solution-packages.js')).href
  );
  const ontologyPackage =
    options.ontologyPackage ?? loadMdnCompanyOntologyPackage(options.ontologyPackagePath);

  return packageSolution({
    solutionId: options.solutionId ?? MDN_COMPANY_WORKSHOP_ID,
    version: options.version ?? MDN_COMPANY_WORKSHOP_VERSION,
    description:
      'MDNCompany v0.7.2 Workshop 业务应用方案包：覆盖待决策队列、到期外联跟进、商机推进、销售物料交付、沟通线索复核与外部外发审批队列五类声明式视图。',
    ontologyPackage,
    parameters: MDN_COMPANY_PARAMETERS,
    pipelineTemplates: [],
    requiredPolicies: [],
    views: MDN_COMPANY_WORKSHOP_VIEWS,
  });
}

export function buildMdnCompanyOverlay(overrides = {}) {
  return {
    format: 'mdn-solution-overlay-v1',
    customerId: overrides.customerId ?? MDN_COMPANY_DEFAULT_CUSTOMER_ID,
    ...(overrides.organizationId ? { organizationId: overrides.organizationId } : {}),
    ...(overrides.ontologyId ? { ontologyId: overrides.ontologyId } : {}),
    parameters: {
      workspaceLabel: 'MDNCompany Workshop',
      defaultTimeZone: 'Asia/Shanghai',
      ...(overrides.parameters ?? {}),
    },
    dataConnections: overrides.dataConnections ?? [],
    datasourcePropertyOverrides: overrides.datasourcePropertyOverrides ?? {},
    pipelineInputOverrides: overrides.pipelineInputOverrides ?? {},
    extraRequiredPolicies: overrides.extraRequiredPolicies ?? [],
  };
}
