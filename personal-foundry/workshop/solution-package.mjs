import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  commitmentMachinery,
  eventMachinery,
  externalSyncMachinery,
  ontology,
  scenarioMergeAction,
  subscriptionMachinery,
  taskMachinery,
} from '../ontology.mjs';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
export const PERSONAL_FOUNDRY_DIR = resolve(THIS_DIR, '..');

export const PERSONAL_LIFE_WORKSHOP_ID = 'personal-life-workshop';
export const PERSONAL_LIFE_WORKSHOP_VERSION = '1.5.0';
export const PERSONAL_LIFE_DEFAULT_CUSTOMER_ID = 'sonic-personal';

export const PERSONAL_LIFE_PARAMETERS = [
  {
    name: 'workspaceLabel',
    kind: 'string',
    required: false,
    default: 'PersonalLife Workshop',
    description: '个人生活与日程业务应用展示名称',
  },
  {
    name: 'defaultTimeZone',
    kind: 'string',
    required: false,
    default: 'Asia/Shanghai',
    description: '个人任务与日程视图默认时区标识',
  },
];

export const PERSONAL_LIFE_WORKSHOP_VIEWS = [
  // ---- Metrics (6) ----
  {
    id: 'metric-todo-tasks',
    title: '待办个人任务',
    kind: 'metric',
    objectType: 'Task',
    where: { status: 'todo' },
  },
  {
    id: 'metric-active-commitments',
    title: '未结个人承诺',
    kind: 'metric',
    objectType: 'Commitment',
    where: { status: 'active' },
  },
  {
    id: 'metric-active-matters',
    title: '活跃个人事项',
    kind: 'metric',
    objectType: 'Matter',
    where: { status: 'active' },
  },
  {
    id: 'metric-pending-external-syncs',
    title: '待审批外部同步',
    kind: 'metric',
    objectType: 'ExternalSyncRecord',
    where: { status: 'pending_approval' },
  },
  {
    id: 'metric-active-people',
    title: '活跃人物',
    kind: 'metric',
    objectType: 'Person',
  },
  {
    id: 'metric-candidate-relationships',
    title: '待复核候选关系',
    kind: 'metric',
    objectType: 'Relationship',
    where: { status: 'candidate' },
  },

  // ---- Task: list + detail + CompleteTask + DropTask ----
  {
    id: 'list-todo-tasks',
    title: '待办任务列表',
    kind: 'list',
    objectType: 'Task',
    where: { status: 'todo' },
    columns: ['title', 'priority', 'dueAt', 'sourceChannel', 'updatedAt'],
  },
  {
    id: 'detail-task',
    title: '任务详情',
    kind: 'detail',
    objectType: 'Task',
    columns: [
      'title',
      'status',
      'priority',
      'dueAt',
      'description',
      'sourceChannel',
      'externalTaskId',
      'completedAt',
      'updatedAt',
    ],
  },
  {
    id: 'action-complete-task',
    title: '完成任务',
    kind: 'action_form',
    objectType: 'Task',
    where: { status: 'todo' },
    action: 'CompleteTask',
    columns: ['title', 'priority', 'dueAt', 'updatedAt'],
  },
  {
    id: 'action-drop-task',
    title: '放弃任务',
    kind: 'action_form',
    objectType: 'Task',
    where: { status: 'todo' },
    action: 'DropTask',
    columns: ['title', 'priority', 'dueAt', 'updatedAt'],
  },

  // ---- Commitment: list + detail + FulfillCommitment (self-attested v1.4.0) + CancelCommitment ----
  {
    id: 'list-active-commitments',
    title: '未结承诺列表',
    kind: 'list',
    objectType: 'Commitment',
    where: { status: 'active' },
    columns: ['title', 'direction', 'deliverable', 'dueAt', 'updatedAt'],
  },
  {
    id: 'detail-commitment',
    title: '承诺详情',
    kind: 'detail',
    objectType: 'Commitment',
    columns: [
      'title',
      'status',
      'direction',
      'deliverable',
      'fulfillmentCriteria',
      'basisKind',
      'dueAt',
      'confirmedAt',
      'fulfilledAt',
      'fulfillmentSummary',
      'supportingTaskCount',
      'updatedAt',
    ],
  },
  {
    id: 'action-fulfill-commitment',
    title: '履约结项',
    kind: 'action_form',
    objectType: 'Commitment',
    where: { status: 'active' },
    action: 'FulfillCommitment',
    columns: ['title', 'direction', 'deliverable', 'dueAt'],
  },
  {
    id: 'action-cancel-commitment',
    title: '取消或豁免承诺',
    kind: 'action_form',
    objectType: 'Commitment',
    where: { status: 'active' },
    action: 'CancelCommitment',
    columns: ['title', 'direction', 'dueAt'],
  },

  // ---- Event: confirmed + proposed + detail + ConfirmEvent + CompleteEventIfPast + CancelEvent ----
  {
    id: 'list-confirmed-events',
    title: '已确认日程',
    kind: 'list',
    objectType: 'Event',
    where: { status: 'confirmed' },
    columns: ['title', 'eventKind', 'locationText', 'calendarSyncState', 'updatedAt'],
  },
  {
    id: 'list-proposed-events',
    title: '待确认日程',
    kind: 'list',
    objectType: 'Event',
    where: { status: 'proposed' },
    columns: ['title', 'eventKind', 'timeStatus', 'locationText', 'updatedAt'],
  },
  {
    id: 'detail-event',
    title: '日程详情',
    kind: 'detail',
    objectType: 'Event',
    columns: [
      'title',
      'status',
      'eventKind',
      'window',
      'locationText',
      'timeStatus',
      'locationStatus',
      'calendarSyncState',
      'calendarProvider',
      'notes',
      'participantCount',
      'updatedAt',
    ],
  },
  {
    id: 'action-confirm-event',
    title: '确认日程',
    kind: 'action_form',
    objectType: 'Event',
    where: { status: 'proposed' },
    action: 'ConfirmEvent',
    columns: ['title', 'eventKind', 'locationText', 'timeStatus'],
  },
  {
    id: 'action-complete-event-if-past',
    title: '完结已过期日程',
    kind: 'action_form',
    objectType: 'Event',
    where: { status: 'confirmed' },
    action: 'CompleteEventIfPast',
    columns: ['title', 'eventKind', 'locationText', 'calendarSyncState'],
  },
  {
    id: 'action-cancel-event',
    title: '取消日程',
    kind: 'action_form',
    objectType: 'Event',
    action: 'CancelEvent',
    columns: ['title', 'status', 'eventKind', 'locationText'],
  },

  // ---- Matter: active + waiting + detail + ArchiveMatter + CompleteMatter ----
  {
    id: 'list-active-matters',
    title: '活跃个人事项',
    kind: 'list',
    objectType: 'Matter',
    where: { status: 'active' },
    columns: ['title', 'matterKind', 'personalRole', 'dueAt', 'currentSummary'],
  },
  {
    id: 'list-waiting-matters',
    title: '等待中个人事项',
    kind: 'list',
    objectType: 'Matter',
    where: { status: 'waiting' },
    columns: ['title', 'matterKind', 'blockingSummary', 'dueAt', 'updatedAt'],
  },
  {
    id: 'detail-matter',
    title: '事项详情',
    kind: 'detail',
    objectType: 'Matter',
    columns: [
      'title',
      'status',
      'matterKind',
      'purpose',
      'personalRole',
      'currentSummary',
      'blockingSummary',
      'dueAt',
      'commitmentCount',
      'taskCount',
      'eventCount',
      'updatedAt',
    ],
  },
  {
    id: 'action-archive-matter',
    title: '归档事项',
    kind: 'action_form',
    objectType: 'Matter',
    where: { isOpen: true },
    action: 'ArchiveMatter',
    columns: ['title', 'status', 'matterKind', 'dueAt'],
  },
  {
    id: 'action-complete-matter',
    title: '完结事项',
    kind: 'action_form',
    objectType: 'Matter',
    where: { isOpen: true },
    action: 'CompleteMatter',
    columns: ['title', 'status', 'matterKind', 'dueAt'],
  },

  // ---- ExternalSyncRecord: approval_queue + detail + RejectExternalSync ----
  {
    id: 'approval-external-syncs',
    title: '外部同步审批队列',
    kind: 'approval_queue',
    objectType: 'ExternalSyncRecord',
    where: { status: 'pending_approval' },
    action: 'ApproveExternalSync',
    columns: ['title', 'connector', 'operation', 'governanceTier', 'targetSummary', 'requestedBy', 'updatedAt'],
  },
  {
    id: 'detail-external-sync',
    title: '外部同步详情',
    kind: 'detail',
    objectType: 'ExternalSyncRecord',
    columns: [
      'title',
      'status',
      'connector',
      'operation',
      'governanceTier',
      'targetSummary',
      'rationale',
      'requestedBy',
      'reviewedBy',
      'reviewNotes',
      'externalUrl',
      'errorMessage',
      'updatedAt',
    ],
  },
  {
    id: 'action-reject-external-sync',
    title: '驳回外部同步',
    kind: 'action_form',
    objectType: 'ExternalSyncRecord',
    where: { status: 'pending_approval' },
    action: 'RejectExternalSync',
    columns: ['title', 'connector', 'operation', 'targetSummary'],
  },

  // ---- Person: list + detail + EstablishRelationship + ResolvePersonIdentity ----
  {
    id: 'list-people',
    title: '人物列表',
    kind: 'list',
    objectType: 'Person',
    columns: ['name', 'aliases', 'recordStatus', 'identityCount', 'relationshipCount', 'matterCount', 'updatedAt'],
  },
  {
    id: 'detail-person',
    title: '人物详情',
    kind: 'detail',
    objectType: 'Person',
    columns: [
      'name',
      'dedupeKey',
      'isSelf',
      'aliases',
      'summary',
      'recordStatus',
      'mergedIntoPersonId',
      'accessScope',
      'identityCount',
      'relationshipCount',
      'outboundRelationshipCount',
      'matterCount',
      'commitmentsFromThemCount',
      'recordedAt',
      'updatedAt',
    ],
  },
  {
    id: 'action-establish-relationship',
    title: '建立/更新人物关系',
    kind: 'action_form',
    objectType: 'Person',
    action: 'EstablishRelationship',
    columns: ['name', 'aliases', 'recordStatus', 'relationshipCount', 'updatedAt'],
  },
  {
    id: 'action-resolve-person-identity',
    title: '维护人物信息与别名',
    kind: 'action_form',
    objectType: 'Person',
    action: 'ResolvePersonIdentity',
    columns: ['name', 'dedupeKey', 'aliases', 'recordStatus', 'updatedAt'],
  },

  // ---- Relationship: active + candidate + detail + ReviewCandidateRelationship ----
  {
    id: 'list-active-relationships',
    title: '活跃关系列表',
    kind: 'list',
    objectType: 'Relationship',
    where: { status: 'active' },
    columns: ['title', 'relationshipType', 'contextScope', 'basisKind', 'accessScope', 'updatedAt'],
  },
  {
    id: 'list-candidate-relationships',
    title: '候选关系列表',
    kind: 'list',
    objectType: 'Relationship',
    where: { status: 'candidate' },
    columns: ['title', 'relationshipType', 'contextScope', 'basisKind', 'reviewNotes', 'updatedAt'],
  },
  {
    id: 'detail-relationship',
    title: '关系详情',
    kind: 'detail',
    objectType: 'Relationship',
    columns: [
      'title',
      'status',
      'relationshipType',
      'contextScope',
      'basisKind',
      'effectiveFrom',
      'effectiveTo',
      'notes',
      'reviewNotes',
      'accessScope',
      'recordedAt',
      'updatedAt',
    ],
  },
  {
    id: 'action-review-candidate-relationship',
    title: '复核候选关系',
    kind: 'action_form',
    objectType: 'Relationship',
    where: { status: 'candidate' },
    action: 'ReviewCandidateRelationship',
    columns: ['title', 'relationshipType', 'contextScope', 'basisKind', 'updatedAt'],
  },
];

export const PERSONAL_LIFE_OBJECT_VIEWS = [
  {
    type: 'Commitment',
    title: '双向承诺（Commitment）',
    properties: [
      'title',
      'status',
      'direction',
      'deliverable',
      'fulfillmentCriteria',
      'dueAt',
      'fulfillmentSummary',
      'supportingTaskCount',
      'updatedAt',
    ],
    links: ['matter', 'promisedBy', 'promisedTo', 'supportingTasks', 'evidence', 'originDecision'],
    actions: ['ActivateCommitment', 'FulfillCommitment', 'CancelCommitment'],
  },
  {
    type: 'Task',
    title: '执行任务（Task）',
    properties: [
      'title',
      'status',
      'priority',
      'dueAt',
      'description',
      'sourceChannel',
      'externalTaskId',
      'completedAt',
      'updatedAt',
    ],
    links: ['matter', 'supportedCommitments', 'preparedEvent', 'scheduledBlocks', 'externalSyncRecords'],
    actions: ['StartTask', 'CompleteTask', 'DropTask'],
  },
  {
    type: 'Event',
    title: '活动安排（Event）',
    properties: [
      'title',
      'status',
      'eventKind',
      'window',
      'locationText',
      'timeStatus',
      'locationStatus',
      'calendarSyncState',
      'calendarProvider',
      'notes',
      'updatedAt',
    ],
    links: ['matter', 'participants', 'preparationTasks', 'externalSyncRecords', 'evidence'],
    actions: ['ConfirmEvent', 'RescheduleEvent', 'CompleteEventIfPast', 'CancelEvent'],
  },
  {
    type: 'Matter',
    title: '个人事项（Matter）',
    properties: [
      'title',
      'status',
      'matterKind',
      'purpose',
      'personalRole',
      'currentSummary',
      'blockingSummary',
      'dueAt',
      'commitmentCount',
      'taskCount',
      'eventCount',
      'updatedAt',
    ],
    links: ['commitments', 'tasks', 'events', 'decisions', 'interactions', 'participants'],
    actions: ['CompleteMatter', 'ArchiveMatter', 'RecordDecision'],
  },
  {
    type: 'Person',
    title: '自然人（Person）',
    properties: [
      'name',
      'dedupeKey',
      'isSelf',
      'aliases',
      'summary',
      'recordStatus',
      'accessScope',
      'identityCount',
      'relationshipCount',
      'outboundRelationshipCount',
      'matterCount',
      'commitmentsFromThemCount',
      'updatedAt',
    ],
    links: [
      'identities',
      'inboundRelationships',
      'outboundRelationships',
      'matters',
      'events',
      'commitmentsPromisedBy',
      'commitmentsPromisedTo',
      'interactions',
      'preferences',
    ],
    actions: ['ResolvePersonIdentity', 'EstablishRelationship', 'MergePerson'],
  },
  {
    type: 'Relationship',
    title: '人物关系（Relationship）',
    properties: [
      'title',
      'status',
      'relationshipType',
      'contextScope',
      'basisKind',
      'effectiveFrom',
      'effectiveTo',
      'notes',
      'reviewNotes',
      'accessScope',
      'updatedAt',
    ],
    links: ['subject', 'counterparty', 'evidence'],
    actions: ['ReviewCandidateRelationship', 'EstablishRelationship'],
  },
];

export function resolveDefaultFoundryEngineDir() {
  if (process.env.MDN_FOUNDRY_ENGINE_DIR) return resolve(process.env.MDN_FOUNDRY_ENGINE_DIR);
  const personalEnv = join(process.env.MDN_PERSONAL_HOME || join(homedir(), '.mdn-personal'), 'env');
  if (existsSync(personalEnv)) {
    const match = readFileSync(personalEnv, 'utf8').match(/^MDN_FOUNDRY_ENGINE_DIR=(.+)$/m);
    if (match?.[1]) return resolve(match[1].trim().replace(/^['"]|['"]$/g, ''));
  }
  throw new Error('Set MDN_FOUNDRY_ENGINE_DIR or configure ~/.mdn-personal/env');
}

export async function buildPersonalLifeOntologyPackage(engineDir = resolveDefaultFoundryEngineDir()) {
  const fromEngine = rel => import(pathToFileURL(resolve(engineDir, rel)).href);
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
  definition.interfaceTypes.push(structuredClone(scenarioInterface));
  definition.objectTypes.push(structuredClone(scenarioObjectType));
  definition.actionTypes.push(
    ...structuredClone(scenarioReviewDefinitions),
    structuredClone(scenarioMergeAction),
  );

  addProcessLogs(definition, [
    { type: 'Commitment', property: 'status' },
    { type: 'Task', property: 'status' },
    { type: 'Event', property: 'status' },
    { type: 'ExternalSyncRecord', property: 'status' },
    { type: 'Subscription', property: 'status' },
  ]);

  definition.objectTypes.find(t => t.apiName === 'CommitmentStatusLog').machinery = commitmentMachinery;
  definition.objectTypes.find(t => t.apiName === 'TaskStatusLog').machinery = taskMachinery;
  definition.objectTypes.find(t => t.apiName === 'EventStatusLog').machinery = eventMachinery;
  definition.objectTypes.find(t => t.apiName === 'ExternalSyncRecordStatusLog').machinery = externalSyncMachinery;
  definition.objectTypes.find(t => t.apiName === 'SubscriptionStatusLog').machinery = subscriptionMachinery;

  const { document, digest } = new Ontology(definition);
  return {
    format: 'eigos-ontology-package-v1',
    ontology: document.id,
    version: document.version,
    digest,
    document,
  };
}

export async function buildPersonalLifeSolutionPackage(options = {}) {
  const engineDir = resolve(options.engineDir ?? resolveDefaultFoundryEngineDir());
  const { packageSolution } = await import(
    pathToFileURL(resolve(engineDir, 'packages/runtime/solution-packages.js')).href
  );
  const ontologyPackage =
    options.ontologyPackage ??
    (options.ontologyPackagePath
      ? JSON.parse(readFileSync(resolve(options.ontologyPackagePath), 'utf8'))
      : await buildPersonalLifeOntologyPackage(engineDir));

  return packageSolution({
    solutionId: options.solutionId ?? PERSONAL_LIFE_WORKSHOP_ID,
    version: options.version ?? PERSONAL_LIFE_WORKSHOP_VERSION,
    description:
      'PersonalLife v1.5.0 Workshop 业务应用方案包：覆盖待办任务、未结承诺、日程安排、个人事项、外部同步审批队列及人物与关系管理七类声明式视图。',
    ontologyPackage,
    parameters: PERSONAL_LIFE_PARAMETERS,
    pipelineTemplates: [],
    requiredPolicies: [],
    views: PERSONAL_LIFE_WORKSHOP_VIEWS,
  });
}

export function buildPersonalLifeOverlay(overrides = {}) {
  return {
    format: 'mdn-solution-overlay-v1',
    customerId: overrides.customerId ?? PERSONAL_LIFE_DEFAULT_CUSTOMER_ID,
    ...(overrides.organizationId ? { organizationId: overrides.organizationId } : {}),
    ...(overrides.ontologyId ? { ontologyId: overrides.ontologyId } : {}),
    parameters: {
      workspaceLabel: 'PersonalLife Workshop',
      defaultTimeZone: 'Asia/Shanghai',
      ...(overrides.parameters ?? {}),
    },
    dataConnections: overrides.dataConnections ?? [],
    datasourcePropertyOverrides: overrides.datasourcePropertyOverrides ?? {},
    pipelineInputOverrides: overrides.pipelineInputOverrides ?? {},
    extraRequiredPolicies: overrides.extraRequiredPolicies ?? [],
  };
}
