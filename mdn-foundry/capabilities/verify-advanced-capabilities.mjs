import assert from 'node:assert/strict';
import { computeSyncPlan } from '../sync/sync-crm-state.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ALL_SECURITY_GROUPS,
  configureNativeFoundrySecurity,
  createDbPolicyReader,
  createPolicyMiddleware,
  datasourceIngestGrants,
  propertySecurityGrants,
} from '../deploy/resident-host.mjs';
import {
  CAPABILITY_RESOURCE_IDS,
  createGatewayClient,
  provisionAdvancedCapabilities,
} from './provision-advanced-capabilities.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const mdnFoundryDir = resolve(scriptDir, '..');
const engineDirectory = process.argv[2] ? resolve(process.argv[2]) : null;
if (!engineDirectory) {
  throw new Error(
    '用法: node mdn-foundry/capabilities/verify-advanced-capabilities.mjs <FOUNDRY_DIST_ENGINE_DIR>',
  );
}

const fromEngine = relPath => import(pathToFileURL(resolve(engineDirectory, relPath)).href);
const engineRequire = createRequire(resolve(engineDirectory, 'apps/gateway/host.js'));
const importEngineDep = async pkgName => import(pathToFileURL(engineRequire.resolve(pkgName)).href);

const [
  { loadInstallation },
  { Database },
  { Metadata },
  { Indexing },
  { Automation },
  { ProcessNotifications },
  { Access, businessGrants, resource, setGrants },
  { createHostApp },
  { readConfig },
  expressModule,
  mcpClientModule,
  pgModule,
] = await Promise.all([
  fromEngine('packages/runtime/installation.js'),
  fromEngine('packages/runtime/database.js'),
  fromEngine('packages/runtime/metadata.js'),
  fromEngine('packages/runtime/indexing.js'),
  fromEngine('packages/runtime/automation.js'),
  fromEngine('packages/runtime/process-notifications.js'),
  fromEngine('packages/runtime/access.js'),
  fromEngine('apps/gateway/host.js'),
  fromEngine('packages/core/config.js'),
  importEngineDep('express'),
  importEngineDep('@modelcontextprotocol/client'),
  importEngineDep('pg'),
]);

const express = expressModule.default;
const { Client: McpClient, StreamableHTTPClientTransport } = mcpClientModule;
const pg = pgModule.default;

const TYPE_CLASS_TOKEN_RE = /^[A-Za-z][A-Za-z0-9_.-]*$/;
const SYSTEM_OBJECT_TYPES = new Set([
  'OntologyScenario',
  'CommitmentStateLog',
  'DecisionStatusLog',
  'OpportunityStageLog',
  'CommercialMilestoneStatusLog',
  'CommunicationIntakeTriageStateLog',
  'ScheduleEventStatusLog',
  'ExternalDispatchStatusLog',
]);
const SYSTEM_INTERFACE_TYPES = new Set(['Scenario', 'ProcessLog']);
const SEEDED_PROCESS_LOG_TYPES = [
  'CommitmentStateLog',
  'DecisionStatusLog',
  'OpportunityStageLog',
  'CommercialMilestoneStatusLog',
];
const PROCESS_LOG_TYPES = [
  ...SEEDED_PROCESS_LOG_TYPES,
  'CommunicationIntakeTriageStateLog',
  'ScheduleEventStatusLog',
  'ExternalDispatchStatusLog',
];

const CRM_ORG_SOURCE_FIELDS = [
  'id',
  'name',
  'orgRole',
  'aliases',
  'partnerType',
  'customerStatus',
  'partnerStatus',
  'industry',
  'sourceChannel',
  'customerType',
  'cooperationMode',
  'notes',
  'sourceSystem',
  'sourceId',
  'sourceVersion',
  'occurredAt',
];

function compact(fields) {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => {
      if (value === undefined || value === null) return false;
      if (typeof value === 'string' && value.trim().length === 0) return false;
      if (Array.isArray(value) && value.length === 0) return false;
      return true;
    }),
  );
}

function pickFields(obj, allowlist) {
  const out = {};
  for (const field of allowlist) {
    const value = obj[field];
    if (value === undefined || value === null) continue;
    if (typeof value === 'string' && value.trim().length === 0) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    out[field] = value;
  }
  return out;
}

function isIsoDateTime(value) {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value)
  );
}

function extractProvenance(provenance) {
  if (!provenance || typeof provenance !== 'object') return {};
  return compact({
    sourceSystem: provenance.sourceSystem,
    sourceId: provenance.sourceId,
    sourceVersion: provenance.sourceVersion,
    occurredAt: isIsoDateTime(provenance.occurredAt) ? provenance.occurredAt : undefined,
    confirmationState: provenance.confirmationState,
  });
}

function sanitizeEvidence(ev) {
  return compact({
    sourceRef: ev.sourceRef,
    sourceVersion: ev.sourceVersion,
    occurredAt: ev.occurredAt,
    sourceSystem: ev.sourceSystem,
    sourceId: ev.sourceId,
    confirmationState: ev.confirmationState,
    notes: ev.notes,
  });
}

function isCrmOrgId(id) {
  return typeof id === 'string' && (id.startsWith('org-acc_') || id.startsWith('org-par_'));
}

const CLOSED_QUESTION_STATUSES = new Set([
  'resolved',
  'closed',
  'decided',
  'superseded',
  'confirmed',
  'done',
  'closed_by_operator',
  'operator_confirmed',
]);

function isOpenQuestionPending(oq) {
  if (!oq || typeof oq !== 'object') return false;
  if (oq.resolved === true || oq.closed === true) return false;
  if (typeof oq.status === 'string' && CLOSED_QUESTION_STATUSES.has(oq.status.toLowerCase())) return false;
  return true;
}

function toDecisionId(rawId) {
  const cleaned = String(rawId).toLowerCase().replace(/[^a-z0-9._-]/g, '-');
  return `dec-${cleaned}`.slice(0, 80);
}

async function ensurePostgres() {
  let url = process.env.MDN_TEST_DATABASE_URL;
  let containerId = null;
  if (!url) {
    containerId = 'mdn-4cap-' + randomUUID().slice(0, 12);
    execFileSync(
      'docker',
      [
        'run',
        '--detach',
        '--rm',
        '--name',
        containerId,
        '--publish',
        '127.0.0.1::5432',
        '--env',
        'POSTGRES_PASSWORD=synthetic-only',
        'postgres:17',
      ],
      { stdio: 'ignore' },
    );
    const portMapping = execFileSync('docker', ['port', containerId, '5432/tcp'], { encoding: 'utf8' })
      .trim()
      .split('\n')[0];
    url = `postgres://postgres:synthetic-only@${portMapping}/postgres`;
  }
  const endpoint = new URL(url);
  if (
    endpoint.protocol !== 'postgres:' ||
    endpoint.hostname !== '127.0.0.1' ||
    endpoint.password !== 'synthetic-only'
  ) {
    throw new Error('高阶能力验证仅允许使用回环地址 127.0.0.1 且口令为 synthetic-only 的临时 PostgreSQL 17');
  }
  const deadline = Date.now() + 60_000;
  for (;;) {
    const probe = new pg.Client({ connectionString: url, connectionTimeoutMillis: 1000 });
    probe.on('error', () => {});
    try {
      await probe.connect();
      await probe.end();
      break;
    } catch (error) {
      await probe.end().catch(() => {});
      if (Date.now() >= deadline) throw error;
      await delay(150);
    }
  }
  return { url, containerId };
}

function parseMcpToolResult(res) {
  const first = res.content?.[0];
  if (res.isError) {
    return {
      isError: true,
      status: res.structuredContent?.status ?? null,
      text: first?.type === 'text' ? first.text : JSON.stringify(res),
    };
  }
  assert.equal(first?.type, 'text', JSON.stringify(res));
  return { isError: false, status: 200, data: JSON.parse(first.text) };
}

function assertValidTypeClasses(list, contextLabel, forbidMachineryLog = false) {
  assert(Array.isArray(list) && list.length >= 1, `${contextLabel} 必须声明非空 typeClasses`);
  for (const tc of list) {
    assert(
      typeof tc?.kind === 'string' &&
        TYPE_CLASS_TOKEN_RE.test(tc.kind) &&
        typeof tc?.name === 'string' &&
        TYPE_CLASS_TOKEN_RE.test(tc.name),
      `${contextLabel} 包含非法 typeClass: ${JSON.stringify(tc)}`,
    );
    if (forbidMachineryLog) {
      assert.notEqual(tc.kind, 'machinery-log', `${contextLabel} 不得误用引擎保留 machinery-log`);
    }
    assert(
      !(tc.kind === 'agent-capability' && tc.name === 'sandbox'),
      `${contextLabel} 不得标记为开发沙箱专属资源`,
    );
  }
}

function assertValidRenderHints(hints, contextLabel) {
  assert(hints && typeof hints === 'object' && !Array.isArray(hints), `${contextLabel} 缺少 renderHints 对象`);
  const entries = Object.entries(hints);
  assert(entries.length >= 1, `${contextLabel} renderHints 不能为空对象`);
  for (const [key, val] of entries) {
    assert(
      typeof val === 'string' || typeof val === 'boolean' || typeof val === 'number',
      `${contextLabel}.renderHints.${key} 必须为标量原始值，收到: ${JSON.stringify(val)}`,
    );
  }
}

async function seedLedger(client, seed, drainIndexing) {
  const referenceTime = isIsoDateTime(seed.generatedAt) ? seed.generatedAt : '2026-11-28T12:00:00Z';
  await client.service('edit_policy', { type: 'Organization', policy: 'user_wins' });
  await client.service('edit_policy', { type: 'Person', policy: 'user_wins' });

  const orgRefs = new Map();
  const crmOrgs = [];
  const manualOrgs = [];
  for (const org of seed.organizations ?? []) {
    if (isCrmOrgId(org.id)) crmOrgs.push(org);
    else manualOrgs.push(org);
  }

  const tx = await client.service('submit_index', {
    source: 'CrmOrganizationSource',
    stream: 'cap-verify-seed',
    offset: 1,
    mode: 'batch',
    observedAt: '2026-11-28T11:45:00Z',
    rows: crmOrgs.map(org => {
      const aliases = Array.isArray(org.aliases)
        ? org.aliases.filter(a => typeof a === 'string' && a.trim().length > 0)
        : undefined;
      return pickFields(
        {
          id: org.id,
          name: org.name,
          orgRole: org.orgRole,
          aliases: aliases?.length ? aliases : undefined,
          partnerType: org.partnerType,
          customerStatus: org.customerStatus,
          partnerStatus: org.partnerStatus,
          industry: org.industry,
          sourceChannel: org.sourceChannel,
          customerType: org.customerType,
          cooperationMode: org.cooperationMode,
          notes: org.notes,
          sourceSystem: org.provenance?.sourceSystem ?? 'operation_forge_crm',
          sourceId: org.provenance?.sourceId ?? org.id.replace(/^org-/, ''),
          sourceVersion: org.provenance?.sourceVersion ?? 'seed:v0.10.0',
          occurredAt: isIsoDateTime(org.provenance?.occurredAt)
            ? org.provenance.occurredAt
            : referenceTime,
        },
        CRM_ORG_SOURCE_FIELDS,
      );
    }),
    deleted: [],
  });
  await drainIndexing();
  const txStatus = await client.service('index_status', { id: tx.id });
  assert.equal(txStatus.state, 'applied');
  for (const org of crmOrgs) {
    orgRefs.set(org.id, { type: 'Organization', id: org.id });
  }

  for (const org of manualOrgs) {
    const aliases = Array.isArray(org.aliases)
      ? org.aliases.filter(a => typeof a === 'string' && a.trim().length > 0)
      : undefined;
    const ref = await client.action(
      'RegisterOrganization',
      `seed:org:${org.id}`,
      compact({
        id: org.id,
        name: org.name,
        orgRole: org.orgRole,
        legalName: org.legalName,
        aliases: aliases?.length ? aliases : undefined,
        partnerType: org.partnerType,
        customerStatus: org.customerStatus,
        partnerStatus: org.partnerStatus,
        industry: org.industry,
        sourceChannel: org.sourceChannel,
        customerType: org.customerType,
        cooperationMode: org.cooperationMode,
        notes: org.notes,
        ...extractProvenance(org.provenance),
      }),
    );
    orgRefs.set(org.id, ref);
  }

  const personRefs = new Map();
  for (const person of seed.persons ?? []) {
    const ref = await client.action(
      'RegisterPerson',
      `seed:person:${person.id}`,
      compact({
        id: person.id,
        name: person.name,
        roleTitle: person.roleTitle,
        contactValidity: person.contactValidity,
        channelRef: person.channelRef,
        ...extractProvenance(person.provenance),
      }),
    );
    personRefs.set(person.id, ref);
    const orgIds = Array.isArray(person.organizationIds)
      ? person.organizationIds
      : person.organizationId
        ? [person.organizationId]
        : [];
    if (orgIds.length > 0) {
      await client.action(`LinkCrmRelationships`, `seed:link:person:${person.id}`, {
        person: ref,
        organizations: orgIds.map(oid => orgRefs.get(oid)),
      });
    }
  }

  const oppRefs = new Map();
  for (const opp of seed.opportunities ?? []) {
    const ref = await client.action(
      'RecordOpportunity',
      `seed:opp:${opp.id}`,
      compact({
        id: opp.id,
        name: opp.name,
        stage: opp.stage,
        ownerPerson: personRefs.get(opp.ownerPersonId ?? 'person-sonic'),
        organization: opp.organizationId ? orgRefs.get(opp.organizationId) : undefined,
        primaryContact:
          opp.primaryContactId && personRefs.has(opp.primaryContactId)
            ? personRefs.get(opp.primaryContactId)
            : undefined,
        opportunityType: opp.opportunityType,
        amount: typeof opp.amount === 'number' && opp.amount >= 0 ? opp.amount : undefined,
        currency: opp.currency,
        pricingStatus: opp.pricingStatus,
        winRate:
          typeof opp.winRate === 'number' && opp.winRate >= 0 && opp.winRate <= 100
            ? opp.winRate
            : undefined,
        nextAction: opp.nextAction ?? opp.nextActionSummary,
        nextActionDue: opp.nextActionDue,
        ...extractProvenance(opp.provenance),
      }),
    );
    oppRefs.set(opp.id, ref);
  }

  const projectRefs = new Map();
  for (const proj of seed.projects ?? []) {
    const clientOrgId =
      proj.kind === 'client_delivery'
        ? (proj.clientOrganizationId ?? proj.commissionerOrgId)
        : proj.clientOrganizationId;
    const rawOppId = proj.originOpportunityId ?? proj.provenance?.linkedOpportunityId;
    const originOpportunity = rawOppId
      ? (oppRefs.get(rawOppId) ?? oppRefs.get(`opp-${rawOppId}`))
      : undefined;
    const ref = await client.action(
      'RegisterProject',
      `seed:proj:${proj.id}`,
      compact({
        id: proj.id,
        name: proj.name,
        kind: proj.kind,
        objective: proj.objective,
        businessOwnerOrg: orgRefs.get(proj.businessOwnerOrgId ?? 'org-mandonothing'),
        primaryOwnerPerson: personRefs.get(proj.primaryOwnerPersonId ?? 'person-sonic'),
        commissionerOrg: proj.commissionerOrgId ? orgRefs.get(proj.commissionerOrgId) : undefined,
        executorOrg: proj.executorOrgId ? orgRefs.get(proj.executorOrgId) : undefined,
        dataScope: proj.dataScope,
        ipReusePolicy: proj.ipReusePolicy,
        commercialStage: proj.commercialStage,
        deliveryStage: proj.deliveryStage,
        deploymentStage: proj.deploymentStage,
        acceptanceStage: proj.acceptanceStage,
        billingStage: proj.billingStage,
        clientOrganization: clientOrgId ? orgRefs.get(clientOrgId) : undefined,
        originOpportunity,
        ...extractProvenance(proj.provenance),
      }),
    );
    projectRefs.set(proj.id, ref);
  }

  for (const c of seed.commitments ?? []) {
    const commitmentRef = await client.action(
      'RecordCommitment',
      `seed:commit:${c.id}`,
      compact({
        project: projectRefs.get(c.projectId),
        id: c.id,
        name: c.name,
        ownerPerson: personRefs.get(c.ownerPersonId ?? 'person-sonic'),
        recipientOrg: orgRefs.get(c.recipientOrgId),
        dueCondition: c.dueCondition,
        criterion: c.criterion,
        scopeEvidence: sanitizeEvidence(c.scopeEvidence),
        dueAt: isIsoDateTime(c.dueAt) ? c.dueAt : undefined,
        ...extractProvenance(c.provenance),
      }),
    );
    if (c.deliverableVersion) {
      const dv = c.deliverableVersion;
      const cur1 = await client.readOne('Commitment', c.id);
      const deliveryRef = await client.action(
        'SubmitDeliverable',
        `seed:deliver:${c.id}:${dv.version}`,
        compact({
          commitment: commitmentRef,
          expectedRevision: cur1.revision,
          version: dv.version,
          name: dv.name ?? `${c.name} (${dv.version})`,
          artifactRef: dv.artifactRef,
          verification: sanitizeEvidence(dv.verificationEvidence),
        }),
      );
      if (c.acceptanceReview) {
        const ar = c.acceptanceReview;
        const cur2 = await client.readOne('Commitment', c.id);
        await client.action(
          'RecordAcceptance',
          `seed:accept:${c.id}:${dv.version}`,
          compact({
            commitment: commitmentRef,
            expectedRevision: cur2.revision,
            delivery: deliveryRef,
            result: ar.result,
            reviewerPerson: personRefs.get(ar.reviewerPersonId),
            authorityBasis: ar.authorityBasis,
            decisionEvidence: sanitizeEvidence(ar.decisionEvidence),
          }),
        );
      }
    }
  }

  for (const asset of seed.assets ?? []) {
    const linkedProjectId = asset.projectId ?? asset.linkedProjectId;
    await client.action(
      'RegisterAsset',
      `seed:asset:${asset.id}`,
      compact({
        id: asset.id,
        name: asset.name,
        assetKind: asset.assetKind,
        version: asset.version,
        ownerOrg: orgRefs.get(asset.ownerOrgId ?? 'org-mandonothing'),
        maintainerPerson: personRefs.get(asset.maintainerPersonId ?? 'person-sonic'),
        reuseScope: asset.reuseScope,
        status: asset.status,
        project: linkedProjectId ? projectRefs.get(linkedProjectId) : undefined,
        canonicalRef: asset.canonicalRef,
        description: asset.description,
        ...extractProvenance(asset.provenance),
      }),
    );
  }

  for (const summary of seed.projectSummaries ?? []) {
    await client.action(
      'PublishProjectSummary',
      `seed:summary:${summary.id}`,
      compact({
        id: summary.id,
        project: projectRefs.get(summary.projectId),
        sourceInstallation: summary.sourceInstallation,
        sourceOntology: summary.sourceOntology,
        sourceObjectId: summary.sourceObjectId,
        summaryVersion: summary.summaryVersion,
        name: summary.name ?? `${summary.projectId} — ${summary.summaryVersion}`,
        occurredAt: summary.occurredAt,
        disclosureLevel: summary.disclosureLevel,
        evidence: sanitizeEvidence(summary.evidence),
        summaryKind: summary.summaryKind,
        summaryText: summary.summaryText,
        expiresAt: isIsoDateTime(summary.expiresAt) ? summary.expiresAt : undefined,
      }),
    );
  }

  for (const oq of (seed.openQuestions ?? []).filter(isOpenQuestionPending)) {
    const decisionId = toDecisionId(oq.id);
    const relatedProj = (oq.relatedEntityIds ?? []).find(id => projectRefs.has(id));
    await client.action(
      'RecordDecision',
      `seed:dec:${decisionId}`,
      compact({
        id: decisionId,
        name: `${oq.id} (${oq.severity ?? 'P1'}): ${(oq.summary ?? '').slice(0, 60)}`,
        question: oq.summary,
        deciderPerson: personRefs.get(oq.deciderPersonId ?? 'person-sonic'),
        affectedScope: oq.category ?? 'company_governance',
        project: relatedProj ? projectRefs.get(relatedProj) : undefined,
        optionsSummary: oq.recommendedResolution,
        sourceSystem: 'forge_seed',
        sourceId: oq.id,
        confirmationState: 'provisional',
      }),
    );
  }
}

const fixture = await mkdtemp(join(tmpdir(), 'mdn-palantir-4cap-'));
let db;
let server;
let containerId;
const mcpClients = [];
const verifiedCases = [];

try {
  const pgInfo = await ensurePostgres();
  containerId = pgInfo.containerId;
  const databaseUrl = pgInfo.url;

  const manifest = execFileSync(
    process.execPath,
    [join(mdnFoundryDir, 'package-installation.mjs'), engineDirectory, fixture],
    { encoding: 'utf8' },
  ).trim();

  const installation = await loadInstallation(manifest);
  const { model } = installation;
  const ontologyId = model.document.id;
  assert.equal(ontologyId, 'MDNCompany');

  db = new Database(
    databaseUrl,
    'eigos_4cap_' + randomUUID().replaceAll('-', ''),
    installation.runtimeId('mdn-palantir-4cap-verify'),
  );
  await db.initialize();

  const companyOwner = 'sonic';
  const reviewerOwner = 'sonic-reviewer';

  await setGrants(db, companyOwner, [
    ...businessGrants(model),
    ...propertySecurityGrants(ontologyId),
    ...datasourceIngestGrants(ontologyId, model),
    { resource: ontologyId, permission: 'view_definition' },
    { resource: ontologyId, permission: 'edit_definition' },
    { resource: ontologyId, permission: 'manage_definition' },
  ]);

  await setGrants(db, reviewerOwner, [
    { resource: ontologyId, permission: 'view_definition' },
    ...model.resolvedDocument.objectTypes.map(obj => ({
      resource: resource(ontologyId, 'object', obj.apiName),
      permission: 'view_objects',
    })),
    ...propertySecurityGrants(ontologyId),
    ...model.resolvedDocument.functionTypes
      .filter(fn => !fn.edits)
      .map(fn => ({
        resource: resource(ontologyId, 'function', fn.apiName),
        permission: 'execute_function',
      })),
    ...['ApproveScenarioReview', 'ApproveAndMergeScenarioReview', 'RejectScenarioReview'].map(name => ({
      resource: resource(ontologyId, 'action', name),
      permission: 'apply_action',
    })),
  ]);

  await configureNativeFoundrySecurity(db, ontologyId, {
    memberships: [
      { subject: companyOwner, groups: [...ALL_SECURITY_GROUPS] },
      { subject: reviewerOwner, groups: [...ALL_SECURITY_GROUPS] },
    ],
  });

  const capabilities = installation.assemble(db);
  const metadata = new Metadata(db, ontologyId);
  const published = await metadata.publish(
    model.document,
    capabilities,
    await Access.load(db, { owner: companyOwner, scopes: ['ontology:read', 'ontology:write'] }),
  );
  const indexing = new Indexing(db, metadata);
  const automation = new Automation(db, metadata, capabilities.actions);
  const notifications = new ProcessNotifications(db, metadata);

  async function drainIndexing() {
    let count = 0;
    while (await indexing.runOne()) count += 1;
    return count;
  }

  async function drainAutomation(owner = companyOwner) {
    let processScans = 0;
    let objectScans = 0;
    let workflowSteps = 0;
    let deliveredNotifications = 0;
    for (let pass = 0; pass < 5; pass += 1) {
      await db.query(`UPDATE ${db.schema}.object_rules SET last_scan = NULL WHERE owner = $1`, [owner]);
      let passWorkflowSteps = 0;
      let passNotifications = 0;
      while (await automation.scanProcessRules()) processScans += 1;
      while (await automation.scanObjectRules()) objectScans += 1;
      while (await automation.runOne()) passWorkflowSteps += 1;
      while (await notifications.deliverOne()) passNotifications += 1;
      workflowSteps += passWorkflowSteps;
      deliveredNotifications += passNotifications;
      if (passWorkflowSteps === 0 && passNotifications === 0) break;
    }
    return { processScans, objectScans, workflowSteps, deliveredNotifications };
  }

  const matrix = JSON.parse(
    await readFile(join(mdnFoundryDir, 'pa', 'mcp-permissions-matrix.json'), 'utf8'),
  );
  const principals = new Map([
    [
      'token-operator',
      { owner: companyOwner, scopes: matrix.profiles.operator.oauthScopes, clientId: 'sonic-operator' },
    ],
    ['token-crm', { owner: companyOwner, scopes: matrix.profiles.crm_sync.oauthScopes, clientId: 'crm-sync-ingest' }],
    [
      'token-reviewer',
      {
        owner: reviewerOwner,
        scopes: matrix.profiles.operator_reviewer.oauthScopes,
        clientId: 'sonic-operator-reviewer',
      },
    ],
    [
      'token-dots',
      {
        owner: companyOwner,
        scopes: matrix.profiles.pa_readonly.oauthScopes,
        clientId: 'pa-dots-readonly',
      },
    ],
    [
      'token-sales',
      {
        owner: companyOwner,
        scopes: matrix.profiles.pa_sales_readonly.oauthScopes,
        clientId: 'pa-sales-readonly',
      },
    ],
  ]);
  const verifyToken = async token => {
    const p = principals.get(token);
    if (!p) throw new Error('Invalid access token');
    return p;
  };

  const config = readConfig({
    DATABASE_URL: databaseUrl,
    EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: 'unused-4cap-verify-token-'.repeat(2),
    PUBLIC_URL: 'http://127.0.0.1',
  });

  const gatewayHost = createHostApp(config, db, capabilities, ontologyId, verifyToken);
  const dbReader = createDbPolicyReader(db, gatewayHost.metadata, ontologyId);
  const outerApp = express();
  outerApp.use(express.json({ limit: '2mb' }));
  outerApp.use(
    createPolicyMiddleware(verifyToken, matrix, ontologyId, model.document.version, {
      dbReader,
      model,
    }),
  );
  outerApp.use(gatewayHost.app);

  server = outerApp.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const operatorClient = createGatewayClient(baseUrl, 'token-operator');
  const reviewerClient = createGatewayClient(baseUrl, 'token-reviewer');
  const readonlyPaClient = createGatewayClient(baseUrl, 'token-dots');

  async function connectMcp(name, token) {
    const client = new McpClient({ name, version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL('/mcp', baseUrl), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    await client.connect(transport);
    mcpClients.push(client);
    return {
      call: async (toolName, args = {}) =>
        parseMcpToolResult(await client.callTool({ name: toolName, arguments: args })),
    };
  }

  const mcpOperator = await connectMcp('sonic-operator', 'token-operator');

  const seed = JSON.parse(
    await readFile(join(mdnFoundryDir, 'data', 'initial-ledger-seed.json'), 'utf8'),
  );
  await seedLedger(operatorClient, seed, drainIndexing);
  verifiedCases.push('seed-ledger-replayed');

  // =========================================================================
  // CAPABILITY #1: typeClasses + format + renderHints (HTTP GET /ontology,
  //                raw_definition, MCP describe_ontology & live object_view)
  // =========================================================================
  const [compiledOntology, rawOntology, mcpIndex, mcpDescribed] = await Promise.all([
    operatorClient.ok('/ontology', undefined, 'GET /ontology'),
    operatorClient.service('raw_definition', {}),
    mcpOperator.call('describe_ontology', {}),
    mcpOperator.call('describe_ontology', {
      names: [
        'Opportunity',
        'CommercialMilestone',
        'Commitment',
        'Project',
        'Decision',
        'ProvenanceTracked',
        'Accountable',
        'Blockable',
        'CommercialMilestoneCommitment',
        'AdvanceCommercialMilestone',
        'SubmitDeliverable',
      ],
    }),
  ]);

  assert.equal(mcpIndex.isError, false);
  assert.equal(mcpIndex.data.ontology, 'MDNCompany');
  assert.equal(mcpDescribed.isError, false);
  assert(mcpDescribed.data.resources.length >= 10, 'MCP describe_ontology 应返回请求的完整资源契约');

  // 1a. SharedProperties in raw_definition + inheritance into compiled objectTypes/interfaceTypes
  const sharedPropsWithTypeClasses = (rawOntology.sharedProperties ?? []).filter(
    sp => Array.isArray(sp.typeClasses) && sp.typeClasses.length > 0,
  );
  assert(
    sharedPropsWithTypeClasses.length >= 4,
    `sharedProperties 应配置类属性（typeClasses），当前仅 ${sharedPropsWithTypeClasses.length} 项`,
  );
  for (const sp of sharedPropsWithTypeClasses) {
    assertValidTypeClasses(sp.typeClasses, `sharedProperty:${sp.apiName}`, true);
    if (sp.renderHints) assertValidRenderHints(sp.renderHints, `sharedProperty:${sp.apiName}`);
  }

  // 1b. All 17 Business ObjectTypes have valid typeClasses + key property format & renderHints
  const businessObjects = compiledOntology.objectTypes.filter(o => !SYSTEM_OBJECT_TYPES.has(o.apiName));
  assert.equal(businessObjects.length, 18, 'MDNCompany 必须包含全部 18 个业务 ObjectType');
  let formattedPropertyCount = 0;
  let hintedPropertyCount = 0;
  let prominentPropertyCount = 0;

  for (const obj of businessObjects) {
    assertValidTypeClasses(obj.typeClasses, `objectType:${obj.apiName}`, true);
    for (const [propName, propDef] of Object.entries(obj.properties ?? {})) {
      if (Array.isArray(propDef.typeClasses) && propDef.typeClasses.length > 0) {
        assertValidTypeClasses(propDef.typeClasses, `${obj.apiName}.${propName}`, true);
      }
      if (propDef.format) {
        formattedPropertyCount += 1;
        assert(
          ['number', 'date', 'currency', 'percent', 'text'].includes(propDef.format.kind),
          `${obj.apiName}.${propName} 非法 format.kind: ${JSON.stringify(propDef.format)}`,
        );
        if (propDef.format.kind === 'currency') {
          assert(
            typeof propDef.format.currency === 'string' && propDef.format.currency.length === 3,
            `${obj.apiName}.${propName} currency format 必须声明 3 位 ISO 币种`,
          );
        }
      }
      if (propDef.renderHints) {
        hintedPropertyCount += 1;
        assertValidRenderHints(propDef.renderHints, `${obj.apiName}.${propName}`);
        if (propDef.renderHints.prominent === true || propDef.renderHints.visibility === 'prominent') {
          prominentPropertyCount += 1;
        }
      }
    }
  }
  assert(formattedPropertyCount >= 4, `至少 4 个数值/金额/日期属性应声明 format，当前 ${formattedPropertyCount}`);
  assert(hintedPropertyCount >= 15, `属性级 renderHints 覆盖不足，当前 ${hintedPropertyCount}`);
  assert(prominentPropertyCount >= 5, `至少 5 个核心业务属性应配置 prominent renderHints，当前 ${prominentPropertyCount}`);

  // Explicitly check Opportunity.amount & CommercialMilestone.amount currency format + Opportunity.winRate number format
  const oppType = compiledOntology.objectTypes.find(o => o.apiName === 'Opportunity');
  const msType = compiledOntology.objectTypes.find(o => o.apiName === 'CommercialMilestone');
  assert.equal(oppType.properties.amount.format?.kind, 'currency');
  assert.equal(msType.properties.amount.format?.kind, 'currency');
  assert(
    ['number', 'percent'].includes(oppType.properties.winRate.format?.kind),
    `Opportunity.winRate 应具备数值格式化，当前: ${JSON.stringify(oppType.properties.winRate.format)}`,
  );

  // 1c. InterfaceTypes, LinkTypes & ActionTypes typeClasses
  const businessInterfaces = compiledOntology.interfaceTypes.filter(
    i => !SYSTEM_INTERFACE_TYPES.has(i.apiName),
  );
  assert.equal(businessInterfaces.length, 3);
  for (const iface of businessInterfaces) {
    assertValidTypeClasses(iface.typeClasses, `interfaceType:${iface.apiName}`, true);
  }

  const classifiedLinks = compiledOntology.linkTypes.filter(
    l => Array.isArray(l.typeClasses) && l.typeClasses.length > 0,
  );
  assert(
    classifiedLinks.length >= 48,
    `全部 48 条业务 LinkType 应具备语义 typeClasses，当前 ${classifiedLinks.length}`,
  );
  for (const l of classifiedLinks) {
    assertValidTypeClasses(l.typeClasses, `linkType:${l.apiName}`, true);
  }

  const classifiedActions = compiledOntology.actionTypes.filter(
    a => Array.isArray(a.typeClasses) && a.typeClasses.length > 0,
  );
  assert(
    classifiedActions.length >= 30,
    `全部业务 ActionType 应具备语义 typeClasses，当前 ${classifiedActions.length}`,
  );
  for (const a of classifiedActions) {
    assertValidTypeClasses(a.typeClasses, `actionType:${a.apiName}`, true);
  }

  // 1d. Verify MCP describe_ontology preserves compiled typeClasses, format & renderHints identically
  const mcpOppResource = mcpDescribed.data.resources.find(r => r.apiName === 'Opportunity');
  assert(mcpOppResource, 'MCP describe_ontology 缺少 Opportunity');
  assert.deepEqual(mcpOppResource.definition.typeClasses, oppType.typeClasses);
  assert.deepEqual(
    mcpOppResource.definition.properties.amount.format,
    oppType.properties.amount.format,
  );
  assert.deepEqual(
    mcpOppResource.definition.properties.stage.renderHints,
    oppType.properties.stage.renderHints,
  );

  // 1e. Live Workbench Object View Proof: prominent properties sort FIRST in object_view
  const opportunityObjectView = await operatorClient.service('object_view', {
    type: 'Opportunity',
  });
  const viewProps = opportunityObjectView.properties ?? [];
  assert(Array.isArray(viewProps) && viewProps.length >= 2, 'object_view 应返回非空属性列表');
  const firstNonProminentIdx = viewProps.findIndex(propKey => {
    const def = oppType.properties[propKey];
    return !(def?.renderHints?.prominent === true || def?.renderHints?.visibility === 'prominent');
  });
  const lastProminentIdx = viewProps.reduce((acc, propKey, idx) => {
    const def = oppType.properties[propKey];
    return def?.renderHints?.prominent === true || def?.renderHints?.visibility === 'prominent'
      ? idx
      : acc;
  }, -1);
  assert(lastProminentIdx >= 0, 'Opportunity object_view 必须包含至少 1 个 prominent 属性');
  if (firstNonProminentIdx >= 0) {
    assert(
      lastProminentIdx < firstNonProminentIdx,
      `object_view 中 prominent 属性必须排在普通属性之前 (lastProminent=${lastProminentIdx}, firstNormal=${firstNonProminentIdx})`,
    );
  }
  verifiedCases.push('cap1-typeclasses-format-renderhints-and-mcp');

  // =========================================================================
  // CAPABILITY #2: Machinery Cross-Process Gating (execution.requires / subprocesses)
  //                & Color-Band Metrics (metrics + colors + dwellSeconds)
  // =========================================================================
  const machineryProcesses = await operatorClient.service('machinery_processes', {});
  const processItemsByType = new Map((machineryProcesses.items ?? []).map(p => [p.type, p]));

  for (const logType of PROCESS_LOG_TYPES) {
    assert(processItemsByType.has(logType), `machinery_processes 缺少流程 ${logType}`);
    const procItem = processItemsByType.get(logType);
    const nonTerminalStates = (procItem.reference?.states ?? []).filter(s => !s.terminal);
    assert(nonTerminalStates.length >= 1, `${logType} 缺少非终态定义`);
    assert(
      nonTerminalStates.every(s => typeof s.dwellSeconds === 'number' && s.dwellSeconds > 0),
      `${logType} 所有非终态必须配置 dwellSeconds SLA: ${JSON.stringify(nonTerminalStates)}`,
    );

    const compiledLogObj = compiledOntology.objectTypes.find(o => o.apiName === logType);
    const nodeMetric = compiledLogObj?.machinery?.metrics?.node;
    assert(nodeMetric, `${logType} 必须配置 machinery.metrics.node`);
    const configuredColors = new Set((nodeMetric.colors ?? []).map(c => c.color));
    for (const band of ['green', 'amber', 'red']) {
      assert(
        configuredColors.has(band),
        `${logType} metrics.node.colors 必须覆盖 green/amber/red 三档色阶，当前: ${JSON.stringify(nodeMetric.colors)}`,
      );
    }
  }

  // Assert subprocesses & cross-process execution.requires on CommitmentStateLog <-> CommercialMilestoneStatusLog
  const commitmentProcRef = processItemsByType.get('CommitmentStateLog').reference;
  assert(
    (commitmentProcRef.subprocesses ?? []).some(
      sp => sp.process === 'CommercialMilestoneStatusLog' && sp.link === 'commercialMilestones',
    ),
    `CommitmentStateLog 必须声明指向 CommercialMilestoneStatusLog 的 subprocesses`,
  );

  // Assert subprocesses on CommunicationIntakeTriageStateLog -> DecisionStatusLog
  const commIntakeProcRef = processItemsByType.get('CommunicationIntakeTriageStateLog').reference;
  assert(
    (commIntakeProcRef.subprocesses ?? []).some(
      sp => sp.process === 'DecisionStatusLog' && sp.link === 'escalatedDecision',
    ),
    `CommunicationIntakeTriageStateLog 必须声明指向 DecisionStatusLog 的 subprocesses`,
  );

  const milestoneProcRef = processItemsByType.get('CommercialMilestoneStatusLog').reference;
  const gatedTriggerMetEdge = (milestoneProcRef.transitions ?? []).find(
    t => t.from === 'scheduled' && t.to === 'trigger_met',
  );
  assert(gatedTriggerMetEdge, 'CommercialMilestoneStatusLog 缺少 scheduled -> trigger_met 跃迁');
  assert(
    (gatedTriggerMetEdge.execution?.requires ?? []).some(
      req => req.process === 'CommitmentStateLog' && req.states?.includes('fulfilled'),
    ),
    `CommercialMilestoneStatusLog scheduled -> trigger_met 必须声明跨流程 execution.requires(CommitmentStateLog in fulfilled)`,
  );

  // 2a. LIVE CROSS-PROCESS GATING PROOF
  const gateProjRef = await operatorClient.action('RegisterProject', 'cap2:proj-gate', {
    id: 'proj-cap2-gate-proof',
    name: 'Machinery 跨流程门控实证项目',
    kind: 'client_delivery',
    objective: '验证承诺未兑现前商业节点 AdvanceCommercialMilestone -> trigger_met 被跨流程门控阻断',
    businessOwnerOrg: { type: 'Organization', id: 'org-mandonothing' },
    primaryOwnerPerson: { type: 'Person', id: 'person-sonic' },
    clientOrganization: { type: 'Organization', id: 'org-acc_recvk7RE13eb36' },
    dataScope: 'company_internal',
    commercialStage: 'contracted',
    deliveryStage: 'in_progress',
  });

  const gateCommRef = await operatorClient.action('RecordCommitment', 'cap2:comm-gate', {
    project: gateProjRef,
    id: 'comm-cap2-gate-proof',
    name: '一期核心验收里程碑前置承诺',
    ownerPerson: { type: 'Person', id: 'person-sonic' },
    recipientOrg: { type: 'Organization', id: 'org-acc_recvk7RE13eb36' },
    dueCondition: '完成系统集成联调并获客户工程师独立验收通过',
    criterion: '联调基准测试 100% 通过且具备独立验收回执',
    scopeEvidence: {
      sourceRef: 'cap2://sow/gate-proof-scope',
      sourceVersion: 'v1',
      occurredAt: '2026-11-28T10:00:00Z',
    },
    dueAt: '2026-12-10T00:00:00Z',
  });

  const gateMsRef = await operatorClient.action('RecordCommercialMilestone', 'cap2:ms-gate', {
    project: gateProjRef,
    id: 'ms-cap2-gate-proof',
    name: '一期联调验收触发款项节点',
    contractRef: 'SOW-CAP2-GATE-001',
    triggerCondition: '关联承诺 comm-cap2-gate-proof 达到 fulfilled 终态',
    commitment: gateCommRef,
    amount: 150_000,
    currency: 'USD',
    dueAt: '2026-12-15T00:00:00Z',
    requiresAcceptedCommitment: true,
  });

  // Step 1: Commitment is 'open' -> machinery_next_actions MUST report trigger_met as 'blocked'!
  const nextActionsWhenOpen = await operatorClient.service('machinery_next_actions', {
    object: gateMsRef,
    process: 'CommercialMilestoneStatusLog',
  });
  const triggerMetWhenOpen = (nextActionsWhenOpen.items ?? []).find(i => i.to === 'trigger_met');
  assert(triggerMetWhenOpen, 'machinery_next_actions 应包含 to=trigger_met 条目');
  assert.equal(
    triggerMetWhenOpen.status,
    'blocked',
    `当关联 Commitment 处于 open 时，trigger_met 必须被跨流程门控标记为 blocked，实际: ${JSON.stringify(triggerMetWhenOpen)}`,
  );

  // Direct execution of AdvanceCommercialMilestone -> trigger_met MUST also fail with 409
  const gateMsInitial = await operatorClient.readOne('CommercialMilestone', gateMsRef.id);
  const prematureAdvance = await operatorClient.actionRaw(
    'AdvanceCommercialMilestone',
    'cap2:ms-premature-blocked',
    {
      milestone: gateMsRef,
      expectedRevision: gateMsInitial.revision,
      status: 'trigger_met',
    },
  );
  assert.equal(prematureAdvance.status, 409, '承诺未兑现前直接推进 trigger_met 必须被 409 拦截');

  // Step 2: Submit deliverable (Commitment -> 'in_review') -> STILL 'blocked'!
  const gateCommOpen = await operatorClient.readOne('Commitment', gateCommRef.id);
  const gateDeliveryRef = await operatorClient.action('SubmitDeliverable', 'cap2:deliver-gate', {
    commitment: gateCommRef,
    expectedRevision: gateCommOpen.revision,
    version: 'v1.0.0',
    name: '一期联调交付包 v1.0.0',
    artifactRef: 'cap2://artifacts/integration-pack-v1.0.0',
    verification: {
      sourceRef: 'cap2://ci/internal-verification-v1',
      sourceVersion: 'ci-pass-01',
      occurredAt: '2026-11-28T11:00:00Z',
    },
  });

  const nextActionsWhenInReview = await operatorClient.service('machinery_next_actions', {
    object: gateMsRef,
    process: 'CommercialMilestoneStatusLog',
  });
  const triggerMetWhenInReview = (nextActionsWhenInReview.items ?? []).find(i => i.to === 'trigger_met');
  assert.equal(
    triggerMetWhenInReview?.status,
    'blocked',
    '当关联 Commitment 处于 in_review（尚未 fulfilled）时，trigger_met 仍须保持 blocked',
  );

  // Step 3: Record independent acceptance (Commitment -> 'fulfilled') -> UNLOCKED!
  const gateCommInReview = await operatorClient.readOne('Commitment', gateCommRef.id);
  await operatorClient.action('RecordAcceptance', 'cap2:accept-gate', {
    commitment: gateCommRef,
    expectedRevision: gateCommInReview.revision,
    delivery: gateDeliveryRef,
    result: 'accepted',
    reviewerPerson: { type: 'Person', id: 'person-nova-client-engineer' },
    authorityBasis: 'SOW-CAP2-GATE-001 客户侧联调签收授权',
    decisionEvidence: {
      sourceRef: 'cap2://client/acceptance-signoff-v1',
      sourceVersion: 'signed-01',
      occurredAt: '2026-11-28T12:00:00Z',
    },
  });

  const nextActionsAfterFulfilled = await operatorClient.service('machinery_next_actions', {
    object: gateMsRef,
    process: 'CommercialMilestoneStatusLog',
  });
  const triggerMetAfterFulfilled = (nextActionsAfterFulfilled.items ?? []).find(
    i => i.to === 'trigger_met',
  );
  assert(
    ['ready', 'needs_input'].includes(triggerMetAfterFulfilled?.status),
    `Commitment 达到 fulfilled 后，trigger_met 必须解锁（ready 或 needs_input），实际: ${JSON.stringify(triggerMetAfterFulfilled)}`,
  );

  // Now AdvanceCommercialMilestone -> trigger_met succeeds cleanly!
  await operatorClient.action('AdvanceCommercialMilestone', 'cap2:ms-advance-unlocked', {
    milestone: gateMsRef,
    expectedRevision: gateMsInitial.revision,
    status: 'trigger_met',
  });
  const gateMsAfter = await operatorClient.readOne('CommercialMilestone', gateMsRef.id);
  assert.equal(gateMsAfter.properties.status, 'trigger_met');
  verifiedCases.push('cap2-machinery-cross-process-gating-live-proof');

  // 2b. LIVE COLOR-BAND METRICS & SUBPROCESS ALIGNMENT PROOF across the 4 seeded Machinery processes
  //     (CommunicationIntakeTriageStateLog live analysis & DecisionStatusLog alignment are proven in Phase 2 Intake E2E below)
  const windowFrom = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const windowTo = new Date(Date.now() + 60_000).toISOString();
  const analysisByProcess = {};

  for (const logType of SEEDED_PROCESS_LOG_TYPES) {
    const analysis = await operatorClient.service('machinery_analysis', {
      type: logType,
      from: windowFrom,
      to: windowTo,
      view: { kind: 'duration', scope: 'current' },
    });
    analysisByProcess[logType] = analysis;
    assert(analysis.casesTotal >= 1, `${logType} machinery_analysis 应包含真实账本实例`);
    assert(analysis.metrics?.node, `${logType} machinery_analysis 必须返回 metrics.node 计算结果`);
    const nonEmptyNodeValues = (analysis.metrics.node.values ?? []).filter(v => v.cases > 0);
    assert(nonEmptyNodeValues.length >= 1, `${logType} metrics.node.values 至少应有 1 个非空状态聚合值`);
    for (const entry of nonEmptyNodeValues) {
      assert.equal(typeof entry.value, 'number', `${logType}.${entry.state} 指标值应为数值`);
      assert(
        ['green', 'amber', 'red'].includes(entry.color),
        `${logType}.${entry.state} 必须计算出有效色阶 (green/amber/red)，收到: ${JSON.stringify(entry)}`,
      );
    }
    assert(
      (analysis.states ?? []).some(s => typeof s.dwellSeconds === 'number' && s.dwellSeconds > 0),
      `${logType} machinery_analysis.states 必须携带 dwellSeconds`,
    );
  }

  // Verify subprocess alignment on CommitmentStateLog -> CommercialMilestoneStatusLog
  const commitmentAlignment = analysisByProcess.CommitmentStateLog.alignment ?? [];
  assert(
    commitmentAlignment.some(
      a =>
        a.process === 'CommercialMilestoneStatusLog' &&
        a.link === 'commercialMilestones' &&
        a.states.some(s => s.state === 'fulfilled' && s.with.some(w => w.state === 'trigger_met')),
    ),
    `CommitmentStateLog machinery_analysis 必须返回父子流程对齐矩阵 (fulfilled <-> trigger_met): ${JSON.stringify(commitmentAlignment)}`,
  );
  verifiedCases.push('cap2-machinery-color-band-metrics-and-subprocess-alignment');

  // =========================================================================
  // CAPABILITY #3: Scenario Multi-Plan Evaluation + Idempotent Provisioning +
  //                Candidate Promotion + compare_scenarios Side-by-Side
  // =========================================================================
  const provisionRun1 = await provisionAdvancedCapabilities({
    baseUrl,
    token: 'token-operator',
  });
  assert.equal(provisionRun1.scenarioEvaluation.suiteAction, 'created');
  assert.equal(provisionRun1.scenarioEvaluation.runAction, 'executed');

  // Re-run provisioner immediately to prove 100% idempotency!
  const provisionRun2 = await provisionAdvancedCapabilities({
    baseUrl,
    token: 'token-operator',
  });
  assert.equal(provisionRun2.scenarioEvaluation.suiteId, provisionRun1.scenarioEvaluation.suiteId);
  assert.equal(
    provisionRun2.scenarioEvaluation.suiteRevision,
    provisionRun1.scenarioEvaluation.suiteRevision,
  );
  assert.equal(provisionRun2.scenarioEvaluation.suiteAction, 'unchanged');
  assert.equal(provisionRun2.scenarioEvaluation.runAction, 'reused');
  assert(
    provisionRun2.automate.workflows.every(w => w.saveAction === 'unchanged'),
    `二次幂等重跑时工作流不应重复创建或递增版本: ${JSON.stringify(provisionRun2.automate.workflows)}`,
  );
  assert(
    provisionRun2.automate.rules.every(r => r.action === 'unchanged'),
    `二次幂等重跑时监测规则不应重复创建或重置游标: ${JSON.stringify(provisionRun2.automate.rules)}`,
  );

  // Verify side-by-side KPI scores across all 3 operating plans
  const scores = provisionRun1.scenarioEvaluation.variantScores;
  const planA = scores[CAPABILITY_RESOURCE_IDS.evaluationSuite.variants.enterpriseDelivery];
  const planB = scores[CAPABILITY_RESOURCE_IDS.evaluationSuite.variants.productEcosystem];
  const planC = scores[CAPABILITY_RESOURCE_IDS.evaluationSuite.variants.riskMitigation];
  assert.equal(planA?.status, 'completed');
  assert.equal(planB?.status, 'completed');
  assert.equal(planC?.status, 'completed');

  // Plan B ($1,130,000) > Plan A ($970,000) > Plan C ($800,000)
  assert.equal(planB.metrics.activeUsdPipeline, 1_130_000);
  assert.equal(planA.metrics.activeUsdPipeline, 970_000);
  assert.equal(planC.metrics.activeUsdPipeline, 800_000);
  assert.equal(planA.metrics.proposalOpportunitiesCount, 1);
  assert.equal(planB.metrics.qualifiedOpportunitiesCount, 3);
  assert(
    planB.metrics.pendingDecisionsCount < planA.metrics.pendingDecisionsCount,
    'Plan B 解决了 2 项 P0/P1 治理待决事项，pendingDecisionsCount 必须低于 Plan A',
  );
  assert.equal(planB.metrics.blockedCommitmentsCount, 0);
  assert.equal(planC.metrics.blockedCommitmentsCount, 1);

  // Verify evaluation_suites lists the saved suite and release-bound run receipt
  const listedSuites = await operatorClient.service('evaluation_suites', {});
  assert(
    listedSuites.suites.some(s => s.id === provisionRun1.scenarioEvaluation.suiteId),
    'evaluation_suites 必须包含已保存的评估套件',
  );
  assert(
    listedSuites.runs.some(
      r =>
        r.id === provisionRun1.scenarioEvaluation.runId &&
        r.suite === provisionRun1.scenarioEvaluation.suiteId &&
        r.release === published.release,
    ),
    'evaluation_suites.runs 必须包含绑定当前 release 的评估运行回执',
  );

  // Promote Plan B (winning candidate) AND Plan A into persisted reviewable OntologyScenarios
  const promotedPlanB = await operatorClient.service('promote_evaluation_candidate', {
    run: provisionRun1.scenarioEvaluation.runId,
    case: CAPABILITY_RESOURCE_IDS.evaluationSuite.caseName,
    variant: CAPABILITY_RESOURCE_IDS.evaluationSuite.variants.productEcosystem,
    requestId: `verify-promote-plan-b-${provisionRun1.scenarioEvaluation.runId}`,
    reviewers: [reviewerOwner],
  });
  assert(promotedPlanB.id && promotedPlanB.revision >= 2);
  assert.deepEqual(promotedPlanB.reviewers, [reviewerOwner]);

  const promotedPlanA = await operatorClient.service('promote_evaluation_candidate', {
    run: provisionRun1.scenarioEvaluation.runId,
    case: CAPABILITY_RESOURCE_IDS.evaluationSuite.caseName,
    variant: CAPABILITY_RESOURCE_IDS.evaluationSuite.variants.enterpriseDelivery,
    requestId: `verify-promote-plan-a-${provisionRun1.scenarioEvaluation.runId}`,
    reviewers: [reviewerOwner],
  });
  assert(promotedPlanA.id && promotedPlanA.revision >= 2);

  // Reviewer sees the promoted candidate in pending_scenario_reviews & can inspect it cleanly
  const reviewerPending = await reviewerClient.service('pending_scenario_reviews', {});
  assert(
    (reviewerPending.items ?? []).some(item => item.id === promotedPlanB.id),
    'operator_reviewer 必须在 pending_scenario_reviews 中看到被提升的候选方案 Scenario',
  );

  // Execute compare_scenarios across promoted Plan A & Plan B against live baseline (metrics + aggregates)
  const scenarioComparison = await operatorClient.service('compare_scenarios', {
    scenarios: [
      { id: promotedPlanA.id, revision: promotedPlanA.revision },
      { id: promotedPlanB.id, revision: promotedPlanB.revision },
    ],
    metrics: [
      {
        name: 'activeUsdPipeline',
        function: 'GetExecutiveOverview',
        path: ['activeOpportunities', 'totalsByCurrency', 0, 'totalAmount'],
        input: { referenceTime: '2026-12-01T00:00:00Z', withinDays: 14 },
      },
      {
        name: 'pendingDecisionsCount',
        function: 'GetExecutiveOverview',
        path: ['pendingDecisions', 'count'],
        input: { referenceTime: '2026-12-01T00:00:00Z', withinDays: 14 },
      },
    ],
    aggregates: [
      {
        set: {
          op: 'query',
          query: {
            type: 'Opportunity',
            filter: {
              op: 'in',
              property: 'stage',
              values: ['lead', 'qualified', 'proposal', 'negotiation'],
            },
          },
        },
        groupBy: ['stage'],
        metrics: {
          dealCount: { op: 'count' },
          totalAmount: { op: 'sum', property: 'amount' },
        },
      },
    ],
  });
  assert.equal(scenarioComparison.baseline.metrics.activeUsdPipeline, 800_000);
  assert.equal(scenarioComparison.scenarios.length, 2);
  assert.equal(scenarioComparison.scenarios[0].metrics.activeUsdPipeline, 970_000);
  assert.equal(scenarioComparison.scenarios[1].metrics.activeUsdPipeline, 1_130_000);
  verifiedCases.push('cap3-scenario-evaluation-suite-promote-and-compare');

  // =========================================================================
  // CAPABILITY #4: Automate Published Workflows, Scenario Preview & Live Firing
  // =========================================================================
  // Prime initial object-set baseline before live triggering commits
  await drainAutomation(companyOwner);

  const scopedProvision = await provisionAdvancedCapabilities({ baseUrl, token: 'token-operator', salesSignalsOnly: true });
  assert.equal(scopedProvision.rule.action, 'unchanged');
  assert.equal(scopedProvision.workflow.saveAction, 'unchanged');
  const crmSignalClient = createGatewayClient(baseUrl, 'token-crm');
  const salesSignal = {
    sourceSystem: 'gmail', sourceId: 'synthetic-message-1', occurredAt: '2026-11-29T08:00:00Z',
    name: 'Synthetic CRM inquiry', projectKey: 'sample-delivery',
    ownerPerson: { type: 'Person', id: 'person-sonic' },
    organization: { type: 'Organization', id: 'org-acc_recvk7RE13eb36' },
  };
  const submit = spawn(process.execPath, [join(mdnFoundryDir, 'sync', 'submit-sales-signal.mjs')], {
    env: { ...process.env, MDN_GATEWAY_URL: baseUrl, MDN_CRM_SYNC_TOKEN: 'token-crm' },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const closed = once(submit, 'close');
  submit.stdin.end(JSON.stringify(salesSignal));
  let submission = '';
  for await (const chunk of submit.stdout) submission += chunk;
  assert.equal((await closed)[0], 0);
  const submitted = JSON.parse(submission);
  assert.equal(submitted.status, 'submitted');

  async function collectText(stream) {
    let out = '';
    for await (const chunk of stream) out += chunk;
    return out;
  }

  async function runSalesLookup(args, extraEnv = {}) {
    const child = spawn(process.execPath, [join(mdnFoundryDir, 'sync', 'sales-lookup.mjs'), ...args], {
      env: {
        ...process.env,
        MDN_GATEWAY_URL: baseUrl,
        MDN_SALES_READONLY_TOKEN: 'token-sales',
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const [stdout, stderr, [code]] = await Promise.all([
      collectText(child.stdout),
      collectText(child.stderr),
      once(child, 'close'),
    ]);
    return { code, stdout, stderr, json: stdout.trim() ? JSON.parse(stdout) : null };
  }

  const pendingReceipt = await runSalesLookup(['receipt', submitted.evidenceId], {
    MDN_RECEIPT_ATTEMPTS: '1',
    MDN_RECEIPT_POLL_MS: '0',
  });
  assert.equal(pendingReceipt.code, 2, `pending receipt 应退出码 2，stderr=${pendingReceipt.stderr}`);
  assert.deepEqual(pendingReceipt.json, { state: 'pending', evidenceId: submitted.evidenceId });

  await drainAutomation();
  const readSalesLeads = () => operatorClient.queryAll({ type: 'Opportunity', where: { name: salesSignal.name } });
  const [lead] = await readSalesLeads();
  assert.equal(lead?.properties.stage, 'lead');
  await crmSignalClient.action('SubmitCrmSalesSignal', 'synthetic-sales-replay', salesSignal);
  const replyEvidenceRef = await crmSignalClient.action('SubmitCrmSalesSignal', 'synthetic-sales-reply', {
    ...salesSignal, sourceSystem: 'wechat', sourceId: 'synthetic-message-2', opportunity: lead.ref,
    nextAction: 'Prepare revised estimate', expectedRevision: lead.revision,
  });
  await drainAutomation();
  const updatedLeads = await readSalesLeads();
  assert.equal(updatedLeads.length, 1);
  assert.equal(updatedLeads[0].properties.nextAction, 'Prepare revised estimate');
  assert.equal(updatedLeads[0].properties.salesFollowUpOwned, true);

  // Verify sales-lookup.mjs CLI (organization exact + name/alias fallback, find, opportunities, receipt)
  const novaOrgLookup = await runSalesLookup(['organization', 'org-acc_recvk7RE13eb36']);
  assert.equal(novaOrgLookup.code, 0, novaOrgLookup.stderr);
  assert.equal(novaOrgLookup.json.length, 1);
  assert.equal(novaOrgLookup.json[0].ref.id, 'org-acc_recvk7RE13eb36');
  assert(novaOrgLookup.json[0].name.includes('NOVA'));
  assert(Array.isArray(novaOrgLookup.json[0].aliases) && novaOrgLookup.json[0].aliases.includes('NOVA'));
  assert.equal(novaOrgLookup.json[0].role, 'client');
  assert.equal(novaOrgLookup.json[0].sourceId, 'acc_recvk7RE13eb36');

  const missingMeisheByRecId = await runSalesLookup(['organization', 'org-acc_reczz28ccC1SehKg']);
  assert.equal(missingMeisheByRecId.code, 0, missingMeisheByRecId.stderr);
  assert.deepEqual(missingMeisheByRecId.json, []);

  const meisheOrgLookup = await runSalesLookup(['organization', '美设国际物流']);
  assert.equal(meisheOrgLookup.code, 0, meisheOrgLookup.stderr);
  assert.equal(meisheOrgLookup.json.length, 1);
  assert.equal(meisheOrgLookup.json[0].ref.id, 'org-acc_local-310847655db74e5526c8');
  assert.equal(meisheOrgLookup.json[0].name, '美设国际物流');
  assert.equal(meisheOrgLookup.json[0].sourceId, 'acc_local-310847655db74e5526c8');

  const meisheFindLookup = await runSalesLookup(['find', '美设']);
  assert.equal(meisheFindLookup.code, 0, meisheFindLookup.stderr);
  assert.equal(meisheFindLookup.json.length, 1);
  assert.equal(meisheFindLookup.json[0].organization.ref.id, 'org-acc_local-310847655db74e5526c8');
  assert.equal(meisheFindLookup.json[0].organization.name, '美设国际物流');
  const meisheOpp = meisheFindLookup.json[0].opportunities.find(
    opp => opp.ref.id === 'opp-opp_local-3acd9cc8b4166a490690',
  );
  assert(meisheOpp, 'find 美设 应返回 opp-opp_local-3acd9cc8b4166a490690');
  assert.equal(meisheOpp.salesFollowUpOwned, false);

  const novaAliasFind = await runSalesLookup(['find', 'nova']);
  assert.equal(novaAliasFind.code, 0, novaAliasFind.stderr);
  assert(novaAliasFind.json.some(entry => entry.organization.ref.id === 'org-acc_recvk7RE13eb36'));

  const novaOppsLookup = await runSalesLookup(['opportunities', 'org-acc_recvk7RE13eb36']);
  assert.equal(novaOppsLookup.code, 0, novaOppsLookup.stderr);
  const lookedUpSalesOpp = novaOppsLookup.json.find(opp => opp.ref.id === lead.ref.id);
  assert(lookedUpSalesOpp, 'opportunities org-acc_recvk7RE13eb36 应包含新建/更新的商务商机');
  assert.equal(lookedUpSalesOpp.stage, 'lead');
  assert.equal(lookedUpSalesOpp.nextAction, 'Prepare revised estimate');
  assert.equal(lookedUpSalesOpp.salesFollowUpOwned, true);

  const appliedReceipt = await runSalesLookup(['receipt', replyEvidenceRef.id], {
    MDN_RECEIPT_ATTEMPTS: '3',
    MDN_RECEIPT_POLL_MS: '100',
  });
  assert.equal(appliedReceipt.code, 0, appliedReceipt.stderr);
  assert.deepEqual(appliedReceipt.json, {
    state: 'applied',
    evidenceId: replyEvidenceRef.id,
    opportunityId: lead.ref.id,
    stage: 'lead',
    nextActionUpdated: true,
  });
  verifiedCases.push('crm-sales-lookup-and-receipt');
  for (const stage of ['lead', 'qualified']) {
    const incoming = { id: lead.ref.id, stage, sourceId: 'synthetic', payload: { name: 'Updated title', nextAction: 'Old CRM text' } };
    const plan = computeSyncPlan({
      organizations: [], persons: [], opportunities: [incoming], deliveryCandidates: [],
    }, { opportunities: updatedLeads });
    assert.equal(plan.opportunityOperations.length, 1);
    assert(!Object.hasOwn(plan.opportunityOperations[0].input, 'nextAction'));
  }
  const receipts = await operatorClient.queryAll({ type: 'Evidence', where: { name: salesSignal.name } });
  assert.equal(receipts.length, 2);
  assert(receipts.every(item => item.properties.leadProcessing === 'applied'));
  for (const item of receipts) {
    const associated = await operatorClient.queryAll({ type: 'Opportunity', from: { object: item.ref, link: 'opportunity' } });
    assert.deepEqual(associated.map(row => row.ref), [lead.ref]);
  }
  assert.equal((await crmSignalClient.actionRaw('ApplyCrmSalesSignal', 'deny-direct-process', { evidence: receipts[0].ref })).status, 403);
  await crmSignalClient.action('SubmitCrmSalesSignal', 'synthetic-stale-reply', {
    ...salesSignal, sourceSystem: 'feishu_im', sourceId: 'synthetic-stale', opportunity: lead.ref,
    nextAction: 'Obsolete next step', expectedRevision: lead.revision,
  });
  await drainAutomation();
  assert.equal((await readSalesLeads())[0].properties.nextAction, 'Prepare revised estimate');
  const [stale] = await operatorClient.queryAll({ type: 'Evidence', where: { sourceId: 'synthetic-stale' } });
  assert.equal(stale.properties.salesFollowUpApplied, false);
  assert.equal(stale.properties.leadProcessing, 'applied');
  verifiedCases.push('crm-sales-signal-auto-lead-reply-and-replay');

  // =========================================================================
  // PHASE 2: Promptless Communication Intake & Ontology-Native Automate Triage
  //          (Noise Archive, TWO-HOP Signal->Opportunity Chain, Decision Escalation + Notification + Alignment, 403 Guard)
  // =========================================================================
  const commIntakeScopedProvision = await provisionAdvancedCapabilities({
    baseUrl,
    token: 'token-operator',
    commIntakeOnly: true,
  });
  assert.deepEqual(
    commIntakeScopedProvision.workflows.map(w => w.name),
    ['ProcessCrmSalesSignal', 'TriageCommunicationIntakeWorkflow'],
  );
  assert(commIntakeScopedProvision.workflows.every(w => w.saveAction === 'unchanged'));
  assert(commIntakeScopedProvision.rules.every(r => r.action === 'unchanged'));
  assert(
    (provisionRun1.automate.machineryBindings.CommunicationIntakeTriageStateLog ?? []).some(
      b => b.name === CAPABILITY_RESOURCE_IDS.rules.communicationIntakeEscalatedNotification,
    ),
    'machineryBindings 应包含 CommunicationIntakeTriageStateLog 通知规则绑定',
  );

  // Branch 1: Noise (ads) -> Automate archives without emitting Evidence or Decision
  const noiseIntakeRef = await crmSignalClient.action('IngestCommunicationIntake', 'p2-intake-noise-1', {
    channel: 'feishu_mail',
    sourceId: 'mail-ads-promo-001',
    occurredAt: '2026-11-30T01:00:00Z',
    name: '季度云资源促销广告通知',
    projectKey: 'ads-promo-q4',
    peerLabel: '某营销推广通道',
    peerFingerprint: 'peer-aaaa1111bbbb2222',
    topicSummary: '营销推广活动与折扣广告，无真实商务合作需求',
    relationshipClass: 'ads',
    sellerSide: false,
    actionableSales: false,
    confidence: 95,
    classifierMode: 'deterministic_rule',
    ownerPerson: { type: 'Person', id: 'person-sonic' },
    triageReason: '命中营销推广广告规则',
  });
  await drainAutomation(companyOwner);
  const noiseIntakeAfter = await operatorClient.readOne('CommunicationIntake', noiseIntakeRef.id);
  assert.equal(noiseIntakeAfter.properties.triageState, 'archived_noise');
  assert.equal(
    (await operatorClient.queryAll({ type: 'Evidence', from: { object: noiseIntakeRef, link: 'emittedEvidence' } })).length,
    0,
    '噪音摄入单不得派生 Evidence',
  );
  assert.equal(
    (await operatorClient.queryAll({ type: 'Decision', from: { object: noiseIntakeRef, link: 'escalatedDecision' } })).length,
    0,
    '噪音摄入单不得升级 Decision',
  );

  // Branch 2: Qualified seller-side client inquiry -> TWO-HOP Automate:
  //   PendingCommunicationIntakeTriageRule -> TriageCommunicationIntakeWorkflow
  //   -> PendingCrmSalesSignal -> ProcessCrmSalesSignal -> Opportunity(salesFollowUpOwned: true)
  const qualifiedIntakeInput = {
    channel: 'wechat',
    sourceId: 'wx-nova-phase2-001',
    occurredAt: '2026-11-30T02:00:00Z',
    name: 'NOVA 二期企业级智能体工作流试点商务推进',
    projectKey: 'nova-phase2-promptless-intake',
    peerLabel: 'NOVA 技术负责人',
    peerFingerprint: 'peer-1111222233334444',
    topicSummary: '客户确认二期智能体工作流范围并约本周评审报价与交付排期',
    relationshipClass: 'existing_client',
    sellerSide: true,
    actionableSales: true,
    confidence: 92,
    classifierMode: 'deterministic_rule',
    ownerPerson: { type: 'Person', id: 'person-sonic' },
    matchedOrganization: { type: 'Organization', id: 'org-acc_recvk7RE13eb36' },
    proposedNextAction: '提交 NOVA 二期智能体工作流 SOW 报价单并安排周四联调评审',
    triageReason: '已匹配现网客户组织 NOVA，置信度 92%，存在明确报价推进动作',
  };
  const qualifiedIntakeRef = await crmSignalClient.action(
    'IngestCommunicationIntake',
    'p2-intake-qualified-1',
    qualifiedIntakeInput,
  );
  // Idempotent replay with identical payload succeeds (200); mismatched replay fails
  await crmSignalClient.action(
    'IngestCommunicationIntake',
    'p2-intake-qualified-1-replay',
    qualifiedIntakeInput,
  );
  const tamperedIntakeReplay = await crmSignalClient.actionRaw(
    'IngestCommunicationIntake',
    'p2-intake-qualified-1-tamper',
    { ...qualifiedIntakeInput, topicSummary: '篡改后的摘要内容' },
  );
  assert(
    tamperedIntakeReplay.status >= 400,
    `重放不一致内容必须被拒绝，收到 ${tamperedIntakeReplay.status}`,
  );

  await drainAutomation(companyOwner);
  const qualifiedIntakeAfter = await operatorClient.readOne('CommunicationIntake', qualifiedIntakeRef.id);
  assert.equal(qualifiedIntakeAfter.properties.triageState, 'signal_submitted');
  const emittedEvidences = await operatorClient.queryAll({
    type: 'Evidence',
    from: { object: qualifiedIntakeRef, link: 'emittedEvidence' },
  });
  assert.equal(emittedEvidences.length, 1, '合格商务线索必须派生唯一 Evidence');
  assert.equal(emittedEvidences[0].properties.leadProcessing, 'applied');
  assert.equal(emittedEvidences[0].properties.salesFollowUpApplied, true);

  const autoChainedOpps = await operatorClient.queryAll({
    type: 'Opportunity',
    from: { object: emittedEvidences[0].ref, link: 'opportunity' },
  });
  assert.equal(autoChainedOpps.length, 1, '两跳 Automate 必须自动创建并关联商机 Opportunity');
  assert.equal(autoChainedOpps[0].properties.stage, 'lead');
  assert.equal(
    autoChainedOpps[0].properties.nextAction,
    '提交 NOVA 二期智能体工作流 SOW 报价单并安排周四联调评审',
  );
  assert.equal(autoChainedOpps[0].properties.salesFollowUpOwned, true);

  // Follow-up reply targeting existing Opportunity with targetOpportunityRevision updates it via TWO-HOP Automate
  const replyIntakeRef = await crmSignalClient.action('IngestCommunicationIntake', 'p2-intake-qualified-reply-2', {
    ...qualifiedIntakeInput,
    channel: 'gmail',
    sourceId: 'gmail-nova-phase2-reply-002',
    occurredAt: '2026-11-30T02:30:00Z',
    topicSummary: '客户邮件回复确认周四下午评审并请附带一期验收里程碑映射',
    matchedOpportunity: autoChainedOpps[0].ref,
    proposedNextAction: '发送含里程碑映射的 NOVA 二期终版报价包并锁定周四评审',
    targetOpportunityRevision: autoChainedOpps[0].revision,
  });
  await drainAutomation(companyOwner);
  const replyIntakeAfter = await operatorClient.readOne('CommunicationIntake', replyIntakeRef.id);
  assert.equal(replyIntakeAfter.properties.triageState, 'signal_submitted');
  const updatedChainedOpp = await operatorClient.readOne('Opportunity', autoChainedOpps[0].ref.id);
  assert.equal(
    updatedChainedOpp.properties.nextAction,
    '发送含里程碑映射的 NOVA 二期终版报价包并锁定周四评审',
  );
  assert.equal(updatedChainedOpp.properties.salesFollowUpOwned, true);

  // Branch 3: Ambiguous / unmatched business signal -> decision_escalated + Decision + Machinery Alignment + Notification
  const ambiguousIntakeRef = await crmSignalClient.action('IngestCommunicationIntake', 'p2-intake-ambiguous-1', {
    channel: 'feishu_im',
    sourceId: 'feishu-im-ambiguous-001',
    occurredAt: '2026-11-30T03:00:00Z',
    name: '未归户跨渠道潜在企业 AI 转型咨询',
    projectKey: 'ambiguous-ai-advisory',
    peerLabel: '某物流科技对接群',
    peerFingerprint: 'peer-5555666677778888',
    topicSummary: '对方询问企业 Agent 治理顾问服务但主体与已有客户简称存在歧义',
    relationshipClass: 'ambiguous',
    sellerSide: true,
    actionableSales: true,
    confidence: 55,
    classifierMode: 'deterministic_rule',
    ownerPerson: { type: 'Person', id: 'person-sonic' },
    triageReason: '置信度低于 70 且未匹配唯一组织，需人工会诊归户',
  });
  await drainAutomation(companyOwner);
  const ambiguousIntakeAfter = await operatorClient.readOne('CommunicationIntake', ambiguousIntakeRef.id);
  assert.equal(ambiguousIntakeAfter.properties.triageState, 'decision_escalated');

  const escalatedDecisions = await operatorClient.queryAll({
    type: 'Decision',
    from: { object: ambiguousIntakeRef, link: 'escalatedDecision' },
  });
  assert.equal(escalatedDecisions.length, 1, '歧义线索必须升级生成唯一待决 Decision');
  assert(escalatedDecisions[0].ref.id.startsWith('dec-intake-'));
  assert.equal(escalatedDecisions[0].properties.status, 'pending');
  assert(escalatedDecisions[0].properties.name.startsWith('[沟通会诊] '));
  const deciders = await operatorClient.queryAll({
    type: 'Person',
    from: { object: escalatedDecisions[0].ref, link: 'deciderPerson' },
  });
  assert.deepEqual(deciders.map(d => d.ref.id), ['person-sonic']);

  // Verify CommunicationIntakeTriageStateLog machinery_analysis (cases, color bands, dwellSeconds, DecisionStatusLog alignment!)
  const commIntakeAnalysis = await operatorClient.service('machinery_analysis', {
    type: 'CommunicationIntakeTriageStateLog',
    from: windowFrom,
    to: new Date(Date.now() + 60_000).toISOString(),
    view: { kind: 'duration', scope: 'current' },
  });
  assert(commIntakeAnalysis.casesTotal >= 3, `CommunicationIntakeTriageStateLog 至少应包含 3 个分诊案例，实际 ${commIntakeAnalysis.casesTotal}`);
  assert(
    (commIntakeAnalysis.states ?? []).some(s => typeof s.dwellSeconds === 'number' && s.dwellSeconds > 0),
    'CommunicationIntakeTriageStateLog machinery_analysis.states 必须携带 dwellSeconds',
  );
  const intakeNodeValues = (commIntakeAnalysis.metrics?.node?.values ?? []).filter(v => v.cases > 0);
  assert(intakeNodeValues.length >= 3, '应覆盖 archived_noise / signal_submitted / decision_escalated 三个分诊状态指标');
  for (const entry of intakeNodeValues) {
    assert(['green', 'amber', 'red'].includes(entry.color));
  }
  const intakeAlignment = commIntakeAnalysis.alignment ?? [];
  assert(
    intakeAlignment.some(
      a =>
        a.process === 'DecisionStatusLog' &&
        a.link === 'escalatedDecision' &&
        a.states.some(s => s.state === 'decision_escalated' && s.with.some(w => w.state === 'pending')),
    ),
    `CommunicationIntakeTriageStateLog machinery_analysis 必须返回与 DecisionStatusLog 的父子对齐矩阵: ${JSON.stringify(intakeAlignment)}`,
  );

  // Verify CommunicationIntakeEscalatedNotificationRule delivered a Process Notification!
  const intakeNotifs = await operatorClient.service('process_notifications', {
    unread: true,
    limit: 50,
  });
  const escalatedNotif = (intakeNotifs.items ?? []).find(
    n =>
      n.object?.id === ambiguousIntakeRef.id &&
      n.process?.type === 'CommunicationIntakeTriageStateLog' &&
      n.process?.to === 'decision_escalated',
  );
  assert(
    escalatedNotif,
    `CommunicationIntakeEscalatedNotificationRule 必须送达 decision_escalated 流程通知: ${JSON.stringify(intakeNotifs.items)}`,
  );

  // Verify ListPendingCommunicationIntakes read-only function counts & items
  const listedIntakes = await operatorClient.fn('ListPendingCommunicationIntakes', {});
  assert.equal(listedIntakes.totalCount, 4);
  assert.equal(listedIntakes.ingestedCount, 0);
  assert.equal(listedIntakes.signalSubmittedCount, 2);
  assert.equal(listedIntakes.decisionEscalatedCount, 1);
  assert.equal(listedIntakes.archivedNoiseCount, 1);

  // Branch 4: Security gate — token-crm calling TriageCommunicationIntake directly MUST return 403!
  const crmDirectTriageDeny = await crmSignalClient.actionRaw(
    'TriageCommunicationIntake',
    'p2-deny-crm-direct-triage',
    { intake: ambiguousIntakeRef },
  );
  assert.equal(
    crmDirectTriageDeny.status,
    403,
    `crm_sync 直接调用 TriageCommunicationIntake 必须返回 403，实际 ${crmDirectTriageDeny.status}`,
  );
  verifiedCases.push('comm-intake-promptless-automate-triage-3-branches');

  const publishedWfs = await operatorClient.service('published_workflows', {});
  const blockedTriagePub = (publishedWfs.items ?? []).find(
    w => w.name === CAPABILITY_RESOURCE_IDS.workflows.blockedCommitmentTriage.name,
  );
  const oppPlaybookPub = (publishedWfs.items ?? []).find(
    w => w.name === CAPABILITY_RESOURCE_IDS.workflows.opportunityQualificationPlaybook.name,
  );
  assert(blockedTriagePub, 'published_workflows 缺少 BlockedCommitmentTriageWorkflow');
  assert(oppPlaybookPub, 'published_workflows 缺少 OpportunityQualificationPlaybookWorkflow');

  // 4a. Direct execution of run_published_workflow on opp-toc-lead
  const manualWfRun = await operatorClient.service('run_published_workflow', {
    workflow: oppPlaybookPub.id,
    revision: oppPlaybookPub.revision,
    object: { type: 'Opportunity', id: 'opp-toc-lead' },
    requestId: 'verify-run-published-wf-opp-toc-lead',
  });
  assert(manualWfRun.id);
  await drainAutomation(companyOwner);

  const runsAfterManual = await operatorClient.service('workflow_runs', {});
  const completedManualRun = (runsAfterManual.items ?? []).find(r => r.id === manualWfRun.id);
  assert.equal(
    completedManualRun?.state,
    'completed',
    `run_published_workflow 应完成全部步骤，实际: ${JSON.stringify(completedManualRun)}`,
  );
  assert.equal(completedManualRun.results.length, 3);
  const tocWorkItem = await operatorClient.readOne('WorkItem', 'opp-toc-lead');
  const tocEvidence = await operatorClient.readOne('Evidence', 'opp-toc-lead');
  const tocOppUpdated = await operatorClient.readOne('Opportunity', 'opp-toc-lead');
  assert.equal(tocWorkItem.properties.sourceSystem, 'foundry_automate');
  assert.equal(tocEvidence.properties.kind, 'outreach_activity');
  assert.equal(tocOppUpdated.properties.sourceVersion, 'automate:qualification-playbook-v1');
  verifiedCases.push('cap4-published-workflow-direct-execution');

  // 4b. preview_automation against a Scenario draft (assert zero live side effects!)
  const allRulesBefore = await operatorClient.service('rules', {});
  const rulesByName = new Map((allRulesBefore.items ?? []).map(r => [r.name, r]));
  const highValRule = rulesByName.get(CAPABILITY_RESOURCE_IDS.rules.highValueProposalOpportunity);
  const triageRule = rulesByName.get(CAPABILITY_RESOURCE_IDS.rules.commitmentNeedsChangesTriage);
  assert(highValRule && triageRule, '缺少已保存的 Automate 规则');

  // Create a live commitment in 'in_review' so Scenario can transition it -> 'needs_changes'
  const previewCommRef = await operatorClient.action('RecordCommitment', 'cap4:comm-preview-base', {
    project: { type: 'Project', id: 'proj-eigos' },
    id: 'comm-cap4-preview',
    name: 'Automate 预演测试承诺',
    ownerPerson: { type: 'Person', id: 'person-sonic' },
    recipientOrg: { type: 'Organization', id: 'org-mandonothing' },
    dueCondition: '提交预演测试制品',
    criterion: '预演标准',
    scopeEvidence: {
      sourceRef: 'cap4://preview/scope',
      sourceVersion: 'v1',
      occurredAt: '2026-11-28T10:00:00Z',
    },
  });
  const previewCommRev1 = await operatorClient.readOne('Commitment', previewCommRef.id);
  const previewDelivRef = await operatorClient.action(
    'SubmitDeliverable',
    'cap4:deliver-preview-base',
    {
      commitment: previewCommRef,
      expectedRevision: previewCommRev1.revision,
      version: 'v0.9',
      name: '预演交付包 v0.9',
      artifactRef: 'cap4://preview/artifact-v0.9',
      verification: {
        sourceRef: 'cap4://preview/verify-v0.9',
        sourceVersion: 'v0.9',
        occurredAt: '2026-11-28T10:30:00Z',
      },
    },
  );
  // Drain notification generated by previewCommRef entering 'in_review' so live firing assertions below stay crisp
  await drainAutomation(companyOwner);

  const previewScenario = await operatorClient.ok('/ontology/scenarios', {
    requestId: 'cap4-preview-scenario-1',
    name: 'automate-dry-run-preview',
    description: '预演高价值商机进入 proposal 与承诺进入 needs_changes 的自动化触发效果',
    kind: 'persisted',
  });

  await operatorClient.action(
    'RecordOpportunity',
    'cap4:scen-opp-highval',
    {
      id: 'opp-cap4-preview-highval',
      name: 'Automate 场景预演高价值商机（$260k）',
      stage: 'proposal',
      ownerPerson: { type: 'Person', id: 'person-sonic' },
      organization: { type: 'Organization', id: 'org-mandonothing' },
      amount: 260_000,
      currency: 'USD',
      pricingStatus: 'quoted',
      winRate: 55,
    },
    previewScenario.id,
  );

  const previewCommInRev = await operatorClient.readOne('Commitment', previewCommRef.id);
  await operatorClient.action(
    'RecordAcceptance',
    'cap4:scen-comm-needs-changes',
    {
      commitment: previewCommRef,
      expectedRevision: previewCommInRev.revision,
      delivery: previewDelivRef,
      result: 'needs_changes',
      reviewerPerson: { type: 'Person', id: 'person-nova-client-engineer' },
      authorityBasis: '场景预演验收复核',
      decisionEvidence: {
        sourceRef: 'cap4://preview/review-needs-changes',
        sourceVersion: 'rev-1',
        occurredAt: '2026-11-28T11:00:00Z',
      },
    },
    previewScenario.id,
  );

  const refreshedScenario = await operatorClient.ok(
    `/ontology/scenarios/${previewScenario.id}`,
    undefined,
  );

  const highValPreview = await operatorClient.service('preview_automation', {
    rule: highValRule.id,
    revision: highValRule.revision,
    scenarios: [{ id: previewScenario.id, revision: refreshedScenario.revision }],
  });
  assert.equal(highValPreview.mode, 'scenario_preview');
  assert.equal(highValPreview.scenarios[0].results.length, 1);
  assert.equal(highValPreview.scenarios[0].results[0].object.id, 'opp-cap4-preview-highval');
  assert.equal(highValPreview.scenarios[0].results[0].status, 'completed');
  assert.equal(highValPreview.scenarios[0].results[0].steps.length, 3);

  const triagePreview = await operatorClient.service('preview_automation', {
    rule: triageRule.id,
    revision: triageRule.revision,
    scenarios: [{ id: previewScenario.id, revision: refreshedScenario.revision }],
  });
  assert.equal(triagePreview.mode, 'scenario_preview');
  assert.equal(triagePreview.scenarios[0].results.length, 1);
  assert.equal(triagePreview.scenarios[0].results[0].object.id, previewCommRef.id);
  assert.equal(triagePreview.scenarios[0].results[0].status, 'completed');
  assert.equal(triagePreview.scenarios[0].results[0].steps.length, 2);

  // Confirm ZERO live side effects from preview_automation!
  assert.deepEqual(
    await operatorClient.queryAll({ type: 'WorkItem', where: { id: 'opp-cap4-preview-highval' } }),
    [],
    'preview_automation 绝不能在实时账本写入 WorkItem',
  );
  assert.deepEqual(
    await operatorClient.queryAll({ type: 'Decision', where: { id: previewCommRef.id } }),
    [],
    'preview_automation 绝不能在实时账本写入 Decision',
  );
  verifiedCases.push('cap4-preview-automation-zero-side-effects');

  // 4c. LIVE END-TO-END AUTOMATION FIRING PROOF on Real Ledger Commits
  // Trigger 1: Create live Commitment -> SubmitDeliverable (fires CommitmentInReviewNotificationRule)
  //            -> RecordAcceptance needs_changes (fires CommitmentNeedsChangesTriageRule -> Workflow)
  const liveCommRef = await operatorClient.action('RecordCommitment', 'cap4:live-comm', {
    project: { type: 'Project', id: 'proj-eigos' },
    id: 'comm-cap4-live-fire',
    name: 'EIGOS 渠道对账接口交付承诺（实时监测触发验证）',
    ownerPerson: { type: 'Person', id: 'person-sonic' },
    recipientOrg: { type: 'Organization', id: 'org-mandonothing' },
    dueCondition: '对账差错率低于 0.01% 并通过压力回归',
    criterion: '连续 7 日沙箱对账零差异',
    scopeEvidence: {
      sourceRef: 'cap4://live/comm-scope',
      sourceVersion: 'v1',
      occurredAt: '2026-11-29T01:00:00Z',
    },
  });
  const liveCommRev1 = await operatorClient.readOne('Commitment', liveCommRef.id);
  const liveDelivRef = await operatorClient.action('SubmitDeliverable', 'cap4:live-deliver', {
    commitment: liveCommRef,
    expectedRevision: liveCommRev1.revision,
    version: 'v1.0-rc1',
    name: '对账接口候选包 v1.0-rc1',
    artifactRef: 'cap4://live/reconcile-v1.0-rc1',
    verification: {
      sourceRef: 'cap4://live/verify-rc1',
      sourceVersion: 'rc1',
      occurredAt: '2026-11-29T02:00:00Z',
    },
  });
  const liveCommRev2 = await operatorClient.readOne('Commitment', liveCommRef.id);
  await operatorClient.action('RecordAcceptance', 'cap4:live-needs-changes', {
    commitment: liveCommRef,
    expectedRevision: liveCommRev2.revision,
    delivery: liveDelivRef,
    result: 'needs_changes',
    reviewerPerson: { type: 'Person', id: 'person-nova-client-engineer' },
    authorityBasis: '独立回归抽检结论',
    decisionEvidence: {
      sourceRef: 'cap4://live/review-needs-changes',
      sourceVersion: 'review-1',
      occurredAt: '2026-11-29T03:00:00Z',
      notes: '跨时区切日边界需补充幂等重试保护',
    },
  });

  // Trigger 2: Create qualified Opportunity -> AdvanceOpportunityStage to 'proposal' with amount = $320,000
  //            (fires BOTH OpportunityProposalNotificationRule AND HighValueProposalOpportunityRule!)
  const liveOppRef = await operatorClient.action('RecordOpportunity', 'cap4:live-opp-create', {
    id: 'opp-cap4-live-fire',
    name: '跨国航司动态打包供应链合作（实时监测触发验证）',
    stage: 'qualified',
    ownerPerson: { type: 'Person', id: 'person-sonic' },
    organization: { type: 'Organization', id: 'org-mandonothing' },
    amount: 320_000,
    currency: 'USD',
    pricingStatus: 'indicative',
    winRate: 45,
  });
  // Let object-set rule observe 'qualified' first, then advance to 'proposal'
  await drainAutomation(companyOwner);

  const liveOppRev1 = await operatorClient.readOne('Opportunity', liveOppRef.id);
  await operatorClient.action('AdvanceOpportunityStage', 'cap4:live-opp-proposal', {
    opportunity: liveOppRef,
    expectedRevision: liveOppRev1.revision,
    stage: 'proposal',
    amount: 320_000,
    currency: 'USD',
    pricingStatus: 'quoted',
    winRate: 60,
    nextAction: '提交正式商业方案与 SLA 附件',
  });

  // Drive in-process Foundry 0.10.0 Automation + ProcessNotifications runner!
  await drainAutomation(companyOwner);

  // Assert 1: rules state healthy & scanned
  const rulesAfterFire = await operatorClient.service('rules', {});
  for (const r of rulesAfterFire.items ?? []) {
    assert.equal(r.enabled, true);
    assert.equal(r.error, null, `规则 ${r.name} 运行不得报错: ${JSON.stringify(r)}`);
    assert(r.lastScan, `规则 ${r.name} 必须记录 lastScan 时间戳`);
  }

  // Assert 2: machinery_rule_bindings shows latestRun completed for CommitmentNeedsChangesTriageRule
  const commBindingsAfter = await operatorClient.service('machinery_rule_bindings', {
    type: 'CommitmentStateLog',
  });
  const triageBinding = (commBindingsAfter.items ?? []).find(
    b => b.name === CAPABILITY_RESOURCE_IDS.rules.commitmentNeedsChangesTriage,
  );
  assert.equal(
    triageBinding?.latestRun?.state,
    'completed',
    `machinery_rule_bindings 必须显示 CommitmentNeedsChangesTriageRule 最新运行 completed: ${JSON.stringify(triageBinding)}`,
  );

  // Assert 3: process_notifications delivered unread notifications & read_process_notification marks read
  const unreadBeforeRead = await operatorClient.service('process_notifications', {
    unread: true,
    limit: 50,
  });
  const commInReviewNotif = (unreadBeforeRead.items ?? []).find(
    n =>
      n.object?.id === liveCommRef.id &&
      n.process?.type === 'CommitmentStateLog' &&
      n.process?.to === 'in_review',
  );
  const oppProposalNotif = (unreadBeforeRead.items ?? []).find(
    n =>
      n.object?.id === liveOppRef.id &&
      n.process?.type === 'OpportunityStageLog' &&
      n.process?.to === 'proposal',
  );
  assert(commInReviewNotif, 'process_notifications 必须送达承诺进入 in_review 的实时通知');
  assert(oppProposalNotif, 'process_notifications 必须送达商机进入 proposal 的实时通知');
  assert.equal(commInReviewNotif.readAt, null);

  const markedRead = await operatorClient.service('read_process_notification', {
    id: commInReviewNotif.id,
  });
  assert.equal(markedRead.read, true);

  const unreadAfterRead = await operatorClient.service('process_notifications', {
    unread: true,
    limit: 50,
  });
  assert(
    !(unreadAfterRead.items ?? []).some(n => n.id === commInReviewNotif.id),
    'read_process_notification 后该通知不应再出现在 unread 列表中',
  );

  // Assert 4: workflow_runs & target domain objects created/updated on live ledger!
  const allWorkflowRuns = await operatorClient.service('workflow_runs', {});
  const autoTriageRun = (allWorkflowRuns.items ?? []).find(
    r =>
      r.name === CAPABILITY_RESOURCE_IDS.workflows.blockedCommitmentTriage.name &&
      r.object?.id === liveCommRef.id,
  );
  const autoOppPlaybookRun = (allWorkflowRuns.items ?? []).find(
    r =>
      r.name === CAPABILITY_RESOURCE_IDS.workflows.opportunityQualificationPlaybook.name &&
      r.object?.id === liveOppRef.id,
  );
  assert.equal(autoTriageRun?.state, 'completed');
  assert.equal(autoOppPlaybookRun?.state, 'completed');

  const autoCreatedWorkItem = await operatorClient.readOne('WorkItem', liveCommRef.id);
  const autoCreatedDecision = await operatorClient.readOne('Decision', liveCommRef.id);
  const autoOppWorkItem = await operatorClient.readOne('WorkItem', liveOppRef.id);
  const autoOppEvidence = await operatorClient.readOne('Evidence', liveOppRef.id);
  const autoOppAfter = await operatorClient.readOne('Opportunity', liveOppRef.id);

  assert.equal(autoCreatedWorkItem.properties.status, 'in_progress');
  assert.equal(autoCreatedDecision.properties.status, 'pending');
  assert.equal(autoOppWorkItem.properties.status, 'todo');
  assert.equal(autoOppEvidence.properties.kind, 'outreach_activity');
  assert.equal(autoOppAfter.properties.sourceVersion, 'automate:qualification-playbook-v1');
  verifiedCases.push('cap4-live-rule-firing-notifications-and-workflow-runs');

  // 4d. Restricted PA Default-Deny Check on Scenario Evaluation & Automate Mutation Services
  for (const [serviceOp, payload] of [
    ['save_workflow', { revision: 0, name: 'rogue', steps: [] }],
    ['save_rule', { revision: 0, name: 'rogue', enabled: true }],
    ['save_evaluation_suite', { requestId: 'rogue', name: 'rogue', trial: {} }],
    ['run_evaluation_suite', { id: provisionRun1.scenarioEvaluation.suiteId, revision: 1 }],
    [
      'promote_evaluation_candidate',
      {
        run: provisionRun1.scenarioEvaluation.runId,
        case: CAPABILITY_RESOURCE_IDS.evaluationSuite.caseName,
        variant: CAPABILITY_RESOURCE_IDS.evaluationSuite.variants.productEcosystem,
        requestId: 'rogue-promote',
        reviewers: [reviewerOwner],
      },
    ],
  ]) {
    const denied = await readonlyPaClient.serviceRaw(serviceOp, payload);
    assert.equal(
      denied.status,
      403,
      `受限 PA (pa_readonly) 调用 ${serviceOp} 必须返回 403，实际: ${denied.status}`,
    );
  }
  verifiedCases.push('pa-least-privilege-default-deny-4cap');

  console.log(
    JSON.stringify(
      {
        ok: true,
        ontology: ontologyId,
        version: model.document.version,
        release: published.release,
        definitionDigest: model.digest,
        capabilitiesVerified: {
          capability1_typeClassesAndFormatting: {
            businessObjectTypesClassified: businessObjects.length,
            sharedPropertiesClassified: sharedPropsWithTypeClasses.length,
            formattedProperties: formattedPropertyCount,
            renderHintedProperties: hintedPropertyCount,
            prominentProperties: prominentPropertyCount,
            classifiedLinks: classifiedLinks.length,
            classifiedActions: classifiedActions.length,
          },
          capability2_machineryCrossProcessAndColors: {
            processesVerified: PROCESS_LOG_TYPES,
            crossProcessGateBlockedBeforeFulfill: triggerMetWhenOpen.status,
            crossProcessGateStatusAfterFulfill: triggerMetAfterFulfilled.status,
            subprocessAlignmentVerified: true,
          },
          capability3_scenarioMultiPlanEvaluation: {
            suiteId: provisionRun1.scenarioEvaluation.suiteId,
            runId: provisionRun1.scenarioEvaluation.runId,
            idempotentReRunVerified: true,
            variantPipelinesUsd: {
              PlanA_EnterpriseDeliveryFocus: planA.metrics.activeUsdPipeline,
              PlanB_ProductEcosystemFocus: planB.metrics.activeUsdPipeline,
              PlanC_ConservativeRiskMitigation: planC.metrics.activeUsdPipeline,
            },
            promotedScenarios: [promotedPlanB.id, promotedPlanA.id],
          },
          capability4_automateWorkflowsAndRules: {
            publishedWorkflows: publishedWfs.items.map(workflow => workflow.name),
            activeRules: (rulesAfterFire.items ?? []).map(r => r.name),
            machineryRuleBindingLatestRun: triageBinding.latestRun.state,
            notificationsDeliveredAndRead: true,
            completedWorkflowRuns: (allWorkflowRuns.items ?? []).filter(r => r.state === 'completed')
              .length,
          },
        },
        verifiedCases,
      },
      null,
      2,
    ),
  );
} finally {
  for (const client of mcpClients) {
    await client.close().catch(() => {});
  }
  if (server?.listening) {
    await new Promise(r => server.close(r));
  }
  try {
    if (db) await db.query(`DROP SCHEMA IF EXISTS ${db.schema} CASCADE`);
  } catch {
    // ignore cleanup error
  } finally {
    await db?.close().catch(() => {});
    if (containerId) {
      try {
        execFileSync('docker', ['rm', '-f', containerId], { stdio: 'ignore' });
      } catch {
        // container may already be removed
      }
    }
    await rm(fixture, { recursive: true, force: true }).catch(() => {});
  }
}
