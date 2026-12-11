import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { MDN_COMPANY_ONTOLOGY_VERSION } from './ontology/foundation.mjs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const engineDirectory = process.argv[2];
const databaseUrl = process.env.MDN_TEST_DATABASE_URL;
if (!engineDirectory || !databaseUrl) throw new Error('需要 Foundry dist/engine 路径和 MDN_TEST_DATABASE_URL');
const endpoint = new URL(databaseUrl);
if (endpoint.protocol !== 'postgres:' || endpoint.hostname !== '127.0.0.1' || endpoint.password !== 'synthetic-only') {
  throw new Error('验证使用回环地址上的临时测试数据库');
}

const fromEngine = path => import(pathToFileURL(resolve(engineDirectory, path)).href);
const [
  { loadInstallation },
  { Database },
  { Metadata },
  { Indexing },
  { Access, businessGrants, setGrants },
  { createHostApp },
  { readConfig },
] = await Promise.all([
  fromEngine('packages/runtime/installation.js'),
  fromEngine('packages/runtime/database.js'),
  fromEngine('packages/runtime/metadata.js'),
  fromEngine('packages/runtime/indexing.js'),
  fromEngine('packages/runtime/access.js'),
  fromEngine('apps/gateway/host.js'),
  fromEngine('packages/core/config.js'),
]);

const REMOVED_TEXT_PROPERTIES = new Set([
  'primaryOwner',
  'businessOwner',
  'commissioner',
  'executor',
  'recipient',
  'blockerOwner',
  'decider',
  'owner',
  'maintainer',
  'reviewer',
  'evidence' + 'Ref',
]);

const ENGINE_BUILT_IN_TYPES = new Set([
  'OntologyScenario',
  'CommitmentStateLog',
  'DecisionStatusLog',
  'OpportunityStageLog',
  'CommercialMilestoneStatusLog',
  'CommunicationIntakeTriageStateLog',
  'ScheduleEventStatusLog',
  'ExternalDispatchStatusLog',
]);
const ENGINE_BUILT_IN_INTERFACES = new Set(['Scenario', 'ProcessLog']);

const fixture = await mkdtemp(join(tmpdir(), 'mdn-company-test-'));
let db;
let server;

try {
  const manifest = execFileSync(process.execPath, [
    fileURLToPath(new URL('./package-installation.mjs', import.meta.url)), engineDirectory, fixture,
  ], { encoding: 'utf8' }).trim();
  const installation = await loadInstallation(manifest);
  const { model } = installation;
  assert.equal(model.document.id, 'MDNCompany');
  assert.equal(model.document.version, MDN_COMPANY_ONTOLOGY_VERSION);
  for (const name of ['RecordCompanyScheduleEvent', 'MarkScheduleEventSynced']) assert(!model.actions.has(name));
  for (const name of ['RecordScheduleObservation', 'RequestScheduleEventReschedule', 'UpdateScheduleEventStatus', 'RecordExternalDispatchReceipt']) {
    assert(model.actions.has(name), name);
  }
  assert(model.functions.has('InspectSourceLinks'));
  assert(model.sources.has('ScheduleEventSource'));
  if (process.argv.includes('--schedule-contract-only')) {
    console.log(JSON.stringify({ status: 'PASS', version: model.document.version, definitionDigest: model.digest }));
    process.exitCode = 0;
  } else {


  // =========================================================================
  // Structural 0.3.0 Contract Assertions (Items 3, 4, 5, 6, 7)
  // =========================================================================
  // Item 3: Only 2 real CRM dataSources; edit-only fields excluded; no Sync* dual-writer actions
  assert.deepEqual(
    model.resolvedDocument.dataSources.map(ds => ds.apiName).sort(),
    ['CommIntakeSource', 'CrmOrganizationSource', 'CrmPersonSource', 'FeishuTaskCompletionSource', 'GrowthFunnelAttributionSource',
      'MeetingMinutesSource', 'SalesAssetSource', 'ScheduleEventSource', 'WebPageGscSyncSource', 'WebPageSiteCrawlSource'],
  );
  for (const ds of model.resolvedDocument.dataSources.filter(ds => ['CrmOrganizationSource', 'CrmPersonSource'].includes(ds.apiName))) {
    for (const forbidden of ['legalName', 'confirmationState', 'recordedAt', 'updatedAt']) {
      assert.equal(
        Object.hasOwn(ds.properties, forbidden),
        false,
        `DataSource ${ds.apiName} must not map edit-only property ${forbidden}`,
      );
    }
  }
  assert.deepEqual(
    [...model.actions.keys()].filter(name => name.startsWith('Sync')),
    [],
    'No Sync* dual-writer actions may exist',
  );
  for (const deletedFn of ['ReadCrmOpportunitySnapshot', 'ReadCrmActivityEvidenceSnapshot']) {
    assert.equal(model.functions.has(deletedFn), false, `Deleted function ${deletedFn} must not exist`);
  }
  assert(model.actions.has('LinkCrmRelationships'));
  assert(model.functions.has('CanRegisterOrganization'));
  assert(model.functions.has('CanRegisterPerson'));
  assert(model.functions.has('CanLinkCrmRelationships'));

  // Item 4: Zero removed text properties anywhere in compiled business ontology
  for (const sp of model.document.sharedProperties ?? []) {
    assert.equal(
      REMOVED_TEXT_PROPERTIES.has(sp.apiName),
      false,
      `Removed sharedProperty ${sp.apiName} must not exist`,
    );
  }
  for (const objType of model.resolvedDocument.objectTypes) {
    if (ENGINE_BUILT_IN_TYPES.has(objType.apiName)) continue;
    for (const propName of Object.keys(objType.properties)) {
      assert.equal(
        REMOVED_TEXT_PROPERTIES.has(propName),
        false,
        `Removed property ${objType.apiName}.${propName} must not exist`,
      );
    }
  }
  for (const iface of model.resolvedDocument.interfaceTypes) {
    if (ENGINE_BUILT_IN_INTERFACES.has(iface.apiName)) continue;
    for (const propName of Object.keys(iface.properties)) {
      assert.equal(
        REMOVED_TEXT_PROPERTIES.has(propName),
        false,
        `Removed interface property ${iface.apiName}.${propName} must not exist`,
      );
    }
  }

  // Item 5: Exact interface set (Accountable replaces old ownership interface); Blockable has recordBlocker; RecordDependency single-target only
  assert.deepEqual(
    [...model.interfaces.keys()].sort(),
    ['Accountable', 'Blockable', 'ProcessLog', 'ProvenanceTracked', 'Scenario'],
  );
  assert(model.interfaces.get('Blockable').actions.recordBlocker);
  assert.deepEqual(
    model.concreteTypes('Accountable').sort(),
    ['Asset', 'BuyerIntentCluster', 'Commitment', 'CommunicationIntake', 'Decision', 'Dependency', 'DistributionAsset',
      'ExternalDispatch', 'GeoCitationRun', 'GrowthHypothesis', 'Opportunity', 'OutreachThread', 'Project',
      'SalesCollateralRequest', 'ScheduleEvent', 'WebPage', 'WorkItem'],
  );
  const depParams = Object.keys(model.actions.get('RecordDependency').parameters.properties);
  for (const forbidden of ['blockedCommitment', 'blockedWorkItem', 'blockedProject', 'blockedMilestone', 'blockerOwner']) {
    assert.equal(depParams.includes(forbidden), false, `RecordDependency must not accept ${forbidden}`);
  }

  // Item 7: GetExecutiveOverview only takes referenceTime & withinDays; GetExecutiveOverviewIncludingRestricted exists
  assert.deepEqual(
    Object.keys(model.functions.get('GetExecutiveOverview').parameters.properties).sort(),
    ['referenceTime', 'withinDays'],
  );
  assert(model.functions.has('GetExecutiveOverviewIncludingRestricted'));

  assert(model.objects.has('OntologyScenario'));
  assert(model.objects.has('CommitmentStateLog'));
  assert(model.objects.has('DecisionStatusLog'));
  assert(model.objects.has('OpportunityStageLog'));
  assert(model.objects.has('CommercialMilestoneStatusLog'));
  assert(model.objects.has('CommunicationIntake'));
  assert(model.objects.has('CommunicationIntakeTriageStateLog'));
  assert(model.objects.has('ScheduleEvent'));
  assert(model.objects.has('ScheduleEventStatusLog'));
  assert(model.objects.has('ExternalDispatch'));
  assert(model.objects.has('ExternalDispatchStatusLog'));
  assert(!model.actions.has('IngestCommunicationIntake'));
  assert(model.actions.has('TriageCommunicationIntake'));
  assert(model.functions.has('ListPendingCommunicationIntakes'));
  assert(model.actions.has('UpdateScheduleEventStatus'));
  assert(model.functions.has('ListUpcomingCompanySchedules'));
  assert(model.actions.has('RequestSelfExternalAction'));
  assert(model.actions.has('StageExternalDispatch'));
  assert(model.actions.has('ApproveExternalDispatch'));
  assert(model.actions.has('RejectExternalDispatch'));
  assert(model.actions.has('ExecuteApprovedExternalDispatch'));
  assert(model.actions.has('RecordExternalDispatchReceipt'));
  assert(model.functions.has('ListExternalDispatches'));
  assert(model.actions.has('MergeScenarioProposal'));
  assert(model.actions.has('SubmitScenarioReviewForMerge'));
  assert(model.actions.has('ApproveAndMergeScenarioReview'));

  // Palantir Capability #1: Workbench typeClasses, format, and renderHints
  for (const objType of model.resolvedDocument.objectTypes) {
    if (ENGINE_BUILT_IN_TYPES.has(objType.apiName)) continue;
    assert(Array.isArray(objType.typeClasses) && objType.typeClasses.length > 0, `${objType.apiName} missing typeClasses`);
    assert(objType.renderHints?.icon && objType.renderHints?.group, `${objType.apiName} missing renderHints`);
  }
  assert.equal(model.objects.get('Opportunity').properties.amount.format?.kind, 'currency');
  assert.equal(model.objects.get('Opportunity').properties.winRate.format?.kind, 'number');
  assert.equal(model.objects.get('CommercialMilestone').properties.amount.format?.kind, 'currency');
  assert.equal(model.objects.get('WorkItem').properties.progressRatio.format?.kind, 'percent');
  assert.equal(model.objects.get('Commitment').properties.dueAt.format?.kind, 'date');

  // Palantir Capability #2: Machinery dwellSeconds, subprocesses, cross-process requires & metric colors
  const machByApi = new Map(
    model.resolvedDocument.objectTypes
      .filter(o => o.machinery)
      .map(o => [o.apiName, o.machinery]),
  );
  assert.equal(machByApi.size, 7);
  for (const [procName, proc] of machByApi) {
    const nonTerminalWithDwell = proc.states.filter(s => !s.terminal && typeof s.dwellSeconds === 'number' && s.dwellSeconds > 0);
    assert(nonTerminalWithDwell.length > 0, `${procName} missing dwellSeconds on non-terminal states`);
    assert(proc.metrics?.node?.colors?.some(c => c.color === 'green'), `${procName} missing node metric colors`);
  }
  assert.equal(machByApi.get('CommitmentStateLog').subprocesses?.[0]?.process, 'CommercialMilestoneStatusLog');
  assert.equal(machByApi.get('CommunicationIntakeTriageStateLog').subprocesses?.[0]?.process, 'DecisionStatusLog');
  assert(
    machByApi.get('CommercialMilestoneStatusLog').transitions.some(
      t => t.to === 'trigger_met' && t.execution?.requires?.[0]?.process === 'CommitmentStateLog',
    ),
  );

  db = new Database(databaseUrl, 'eigos_mdn_' + randomUUID().replaceAll('-', ''), installation.runtimeId('mdn-company-test'));
  await db.initialize();
  const publisher = { owner: 'fixture-publisher', scopes: [] };
  await setGrants(db, publisher.owner, [{ resource: model.document.id, permission: 'manage_definition' }]);
  const capabilities = installation.assemble(db);
  const metadata = new Metadata(db, model.document.id);
  const published = await metadata.publish(model.document, capabilities, await Access.load(db, publisher));
  const indexing = new Indexing(db, metadata);

  async function drainIndexing() {
    let applied = 0;
    while (await indexing.runOne()) {
      applied += 1;
    }
    return applied;
  }

  const owner = 'fixture-operator';
  const otherOwner = 'fixture-other';
  const write = ['ontology:read', 'ontology:write'];
  const principals = new Map([
    ['operator', { owner, scopes: write, clientId: 'fixture-console' }],
    ['reader', { owner, scopes: ['ontology:read'], clientId: 'fixture-reader' }],
    ['other', { owner: otherOwner, scopes: write, clientId: 'fixture-other-console' }],
  ]);
  const config = readConfig({
    DATABASE_URL: databaseUrl, EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: 'unused-fixture-token-'.repeat(2), PUBLIC_URL: 'http://127.0.0.1',
  });
  const { app } = createHostApp(config, db, capabilities, model.document.id, async token => principals.get(token));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;

  async function call(path, body, token = 'operator') {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
    return { status: response.status, data: await response.json() };
  }

  async function ok(pending) {
    const { status, data } = await pending;
    assert.equal(status, 200, JSON.stringify(data));
    return data;
  }

  const action = (name, requestId, input, token) => call('/ontology/actions', { action: name, requestId, input }, token);
  const query = (input, token) => ok(call('/ontology/query', { query: input }, token)).then(result => result.items);
  const fn = (name, input = {}, token = 'operator') => ok(call('/ontology/functions', { function: name, input }, token));
  const service = (op, body, token = 'operator') => ok(call('/ontology/services/' + op, body, token));
  const follow = (object, link, type, token) => query({ type, from: { object, link } }, token);
  const readOne = async (type, id, token) => {
    const [item] = await query({ type, where: { id } }, token);
    assert(item, `Missing ${type}:${id}`);
    return item;
  };
  const source = (type, version) => ({
    sourceRef: 'fixture:' + type, sourceVersion: version, occurredAt: '2026-11-01T04:00:00Z',
  });

  // =========================================================================
  // Part 1: Health, Auth, Grants & Item 3 — Real Datasource Ingestion + user_wins + Prefix Guards
  // =========================================================================
  const health = await ok(call('/health'));
  assert.equal(health.ontologyRelease, published.release);
  assert.equal(health.definitionDigest, model.digest);
  assert.equal((await fetch(base + '/workbench/')).status, 200);

  const mdnOrgInput = {
    id: 'org-mandonothing',
    name: 'ManDoNothing',
    orgRole: 'internal',
    sourceSystem: 'forge_repo',
    sourceId: 'Forge/AGENTS.md',
    sourceVersion: 'git:synth',
    confirmationState: 'confirmed',
  };
  assert.equal((await action('RegisterOrganization', 'org-mdn-unauth', mdnOrgInput, 'unknown')).status, 401);
  assert.equal((await action('RegisterOrganization', 'org-mdn-no-grant', mdnOrgInput)).status, 403);

  const operatorGrants = [
    ...businessGrants(model),
    { resource: model.document.id, permission: 'manage_definition' },
    { resource: `${model.document.id}/datasource/CrmOrganizationSource`, permission: 'ingest_source' },
    { resource: `${model.document.id}/datasource/CrmPersonSource`, permission: 'ingest_source' },
  ];
  await setGrants(db, owner, operatorGrants);
  await setGrants(db, otherOwner, businessGrants(model));

  // Configure edit_policy = 'user_wins' for Organization & Person BEFORE ingestion
  const orgPolicy = await service('edit_policy', { type: 'Organization', policy: 'user_wins' });
  assert.equal(orgPolicy.policy, 'user_wins');
  const personPolicy = await service('edit_policy', { type: 'Person', policy: 'user_wins' });
  assert.equal(personPolicy.policy, 'user_wins');

  // Prefix guards: RegisterOrganization / RegisterPerson MUST reject CRM reserved prefixes (409)
  assert.equal((await action('RegisterOrganization', 'org-reserved-acc', {
    id: 'org-acc_forbidden', name: '禁止手工创建 CRM 客户', orgRole: 'client',
  })).status, 409);
  assert.equal((await action('RegisterOrganization', 'org-reserved-par', {
    id: 'org-par_forbidden', name: '禁止手工创建 CRM 伙伴', orgRole: 'partner',
  })).status, 409);
  assert.equal((await action('RegisterPerson', 'person-reserved-con', {
    id: 'person-con_forbidden', name: '禁止手工创建 CRM 联系人',
  })).status, 409);

  // Manual records succeed via RegisterOrganization / RegisterPerson
  const mdnOrg = await ok(action('RegisterOrganization', 'org-mdn', mdnOrgInput));
  assert.equal((await action('RegisterOrganization', 'reader-org', mdnOrgInput, 'reader')).status, 403);
  assert.equal((await query({ type: 'Organization' }, 'reader')).length, 1);
  assert.deepEqual(await query({ type: 'Organization' }, 'other'), []);

  const internalOwner = await ok(action('RegisterPerson', 'person-owner', {
    id: 'person-sonic',
    name: '示例负责人',
    organization: mdnOrg,
    roleTitle: 'MDN Operator',
    contactValidity: 'reachable',
    sourceSystem: 'mdn_company_manual',
    sourceId: 'internal:sonic',
    confirmationState: 'confirmed',
  }));

  // Real CRM Datasource Ingestion via POST /ontology/services/submit_index + in-process Indexing drain
  const orgTx1 = await service('submit_index', {
    source: 'CrmOrganizationSource',
    stream: 'crm-verify-orgs',
    offset: 1,
    mode: 'batch',
    observedAt: '2026-11-01T00:00:00Z',
    rows: [
      {
        id: 'org-acc_synth_001',
        name: '合成客户集团',
        orgRole: 'prospect',
        aliases: ['SynthClient'],
        customerStatus: 'negotiation',
        industry: '企业软件',
        sourceChannel: '合作伙伴引荐',
        customerType: '中大型企业',
        sourceSystem: 'operation_forge_crm',
        sourceId: 'acc_synth_001',
        sourceVersion: 'ttl:v1',
        occurredAt: '2026-11-01T00:00:00Z',
      },
      {
        id: 'org-par_synth_001',
        name: '合成渠道伙伴（双身份）',
        orgRole: 'partner',
        partnerType: 'channel',
        partnerStatus: 'active',
        cooperationMode: '联合交付与渠道分成',
        sourceSystem: 'operation_forge_crm',
        sourceId: 'par_synth_001',
        sourceVersion: 'ttl:v1',
        occurredAt: '2026-11-01T00:00:00Z',
      },
    ],
  });
  const personTx1 = await service('submit_index', {
    source: 'CrmPersonSource',
    stream: 'crm-verify-persons',
    offset: 1,
    mode: 'batch',
    observedAt: '2026-11-01T00:00:00Z',
    rows: [
      {
        id: 'person-con_synth_001',
        name: '合成业务负责人',
        roleTitle: 'VP Engineering',
        contactValidity: 'reachable',
        channelRef: 'crm:contact/con_synth_001',
        sourceSystem: 'operation_forge_crm',
        sourceId: 'con_synth_001',
        sourceVersion: 'ttl:v1',
        occurredAt: '2026-11-01T00:00:00Z',
      },
    ],
  });
  assert.equal(await drainIndexing(), 2);
  assert.equal((await service('index_status', { id: orgTx1.id })).state, 'applied');
  assert.equal((await service('index_status', { id: personTx1.id })).state, 'applied');

  const org = { type: 'Organization', id: 'org-acc_synth_001' };
  const dupPartnerOrg = { type: 'Organization', id: 'org-par_synth_001' };
  const person = { type: 'Person', id: 'person-con_synth_001' };

  const orgV1 = await readOne('Organization', org.id);
  assert.equal(orgV1.properties.legalName, undefined);
  assert.equal(orgV1.properties.confirmationState, undefined);
  assert.equal(orgV1.properties.industry, '企业软件');
  assert.equal(orgV1.properties.customerStatus, 'negotiation');

  // Human operator confirms legalName & confirmationState via UpdateOrganizationProfile
  await ok(action('UpdateOrganizationProfile', 'org-human-confirm', {
    organization: org,
    expectedRevision: orgV1.revision,
    legalName: 'Synthetic Client Holdings Ltd.',
    orgRole: 'client',
    confirmationState: 'confirmed',
  }));
  const orgConfirmed = await readOne('Organization', org.id);
  assert.equal(orgConfirmed.properties.legalName, 'Synthetic Client Holdings Ltd.');
  assert.equal(orgConfirmed.properties.confirmationState, 'confirmed');
  assert.equal(orgConfirmed.properties.orgRole, 'client');

  // Subsequent submit_index re-ingest updates unedited CRM fields while user_wins preserves legalName, confirmationState & orgRole!
  const orgTx2 = await service('submit_index', {
    source: 'CrmOrganizationSource',
    stream: 'crm-verify-orgs',
    offset: 2,
    mode: 'batch',
    observedAt: '2026-11-10T00:00:00Z',
    rows: [
      {
        id: 'org-acc_synth_001',
        name: '合成客户集团',
        orgRole: 'prospect', // user_wins MUST preserve user's 'client' override
        aliases: ['SynthClient', 'SynthGroup'],
        customerStatus: 'signed',
        industry: '企业级 AI 软件',
        sourceChannel: '合作伙伴引荐',
        customerType: '中大型企业',
        sourceSystem: 'operation_forge_crm',
        sourceId: 'acc_synth_001',
        sourceVersion: 'ttl:v2',
        occurredAt: '2026-11-10T00:00:00Z',
      },
    ],
  });
  assert.equal(await drainIndexing(), 1);
  assert.equal((await service('index_status', { id: orgTx2.id })).state, 'applied');

  const orgAfterReingest = await readOne('Organization', org.id);
  assert.equal(orgAfterReingest.properties.customerStatus, 'signed');
  assert.equal(orgAfterReingest.properties.industry, '企业级 AI 软件');
  assert.deepEqual(orgAfterReingest.properties.aliases, ['SynthClient', 'SynthGroup']);
  assert.equal(orgAfterReingest.properties.sourceVersion, 'ttl:v2');
  assert.equal(orgAfterReingest.properties.legalName, 'Synthetic Client Holdings Ltd.');
  assert.equal(orgAfterReingest.properties.confirmationState, 'confirmed');
  assert.equal(orgAfterReingest.properties.orgRole, 'client');

  // LinkCrmRelationships: link-only, idempotent M:N PersonOrganization replacement
  assert.equal((await action('LinkCrmRelationships', 'crm-link-empty', {})).status, 409);
  assert.equal((await action('LinkCrmRelationships', 'crm-link-missing-ref', {
    person,
    organizations: [{ type: 'Organization', id: 'org-does-not-exist' }],
  })).status, 409);

  const personBeforeLink = await readOne('Person', person.id);
  await ok(action('LinkCrmRelationships', 'crm-link-person-1', {
    person,
    organizations: [org, dupPartnerOrg],
  }));
  assert.equal((await follow(person, 'organizations', 'Organization')).length, 2);
  // Link-only guarantee: Person properties and revision MUST remain untouched!
  const personAfterLink = await readOne('Person', person.id);
  assert.deepEqual(personAfterLink.properties, personBeforeLink.properties);
  assert.equal(personAfterLink.revision, personBeforeLink.revision);

  // Replace M:N set to [org] only (removes dupPartnerOrg) & idempotent replay
  await ok(action('LinkCrmRelationships', 'crm-link-person-2', {
    person,
    organizations: [org],
  }));
  assert.deepEqual(
    (await follow(person, 'organizations', 'Organization')).map(o => o.ref.id),
    [org.id],
  );
  await ok(action('LinkCrmRelationships', 'crm-link-person-2-idempotent', {
    person,
    organizations: [org],
  }));
  assert.deepEqual(
    (await follow(person, 'organizations', 'Organization')).map(o => o.ref.id),
    [org.id],
  );

  // UpdatePersonProfile edits roleTitle cleanly
  await ok(action('UpdatePersonProfile', 'person-update-1', {
    person,
    expectedRevision: personAfterLink.revision,
    roleTitle: 'SVP Engineering',
  }));
  assert.equal((await readOne('Person', person.id)).properties.roleTitle, 'SVP Engineering');

  // =========================================================================
  // Part 2: Core Delivery Loop (Canonical Org/Person Links, 1:N Criteria, Acceptance Evidence)
  // =========================================================================
  // Required object refs enforced (missing primaryOwnerPerson / businessOwnerOrg -> 400)
  assert.equal((await action('RegisterProject', 'proj-missing-refs', {
    id: 'bad-project', name: '缺少规范链接', kind: 'client_delivery', objective: '应被拒绝',
  })).status, 400);

  const projectInput = {
    id: 'demo-project',
    name: '合成交付项目',
    kind: 'client_delivery',
    objective: '交付合成数据的演示',
    businessOwnerOrg: org,
    primaryOwnerPerson: internalOwner,
    commissionerOrg: org,
    executorOrg: mdnOrg,
  };
  const project = await ok(action('RegisterProject', 'project', projectInput));
  assert.equal((await action('RegisterProject', 'reader-project', projectInput, 'reader')).status, 403);
  assert.equal((await query({ type: 'Project' }, 'reader')).length, 1);
  assert.deepEqual(await query({ type: 'Project' }, 'other'), []);

  const projectDoc = await readOne('Project', project.id);
  const projectOrigRecordedAt = projectDoc.properties.recordedAt;
  assert(projectOrigRecordedAt);
  assert.equal(projectDoc.properties.commercialStage, 'uncontracted');
  assert.equal(projectDoc.properties.deliveryStage, 'in_progress');
  assert.equal(projectDoc.properties.acceptanceStage, 'not_started');
  assert.equal((await follow(project, 'businessOwnerOrg', 'Organization'))[0].ref.id, org.id);
  assert.equal((await follow(project, 'primaryOwnerPerson', 'Person'))[0].ref.id, internalOwner.id);
  assert.equal((await follow(project, 'commissionerOrg', 'Organization'))[0].ref.id, org.id);
  assert.equal((await follow(project, 'executorOrg', 'Organization'))[0].ref.id, mdnOrg.id);

  // Missing required ownerPerson / recipientOrg on RecordCommitment -> 400
  assert.equal((await action('RecordCommitment', 'comm-missing-refs', {
    project, id: 'bad-comm', name: '缺少链接', dueCondition: '明天', criterion: '标准',
    scopeEvidence: source('scope', 'v0'),
  })).status, 400);

  const commitmentInput = {
    project,
    id: 'demo-commitment',
    name: '展示样本风险',
    ownerPerson: internalOwner,
    recipientOrg: org,
    dueCondition: '下次样本评审',
    criterion: '识别约定样本风险',
    scopeEvidence: source('scope', 'signed-v1'),
  };
  assert.equal((await action('RecordCommitment', 'isolation', commitmentInput, 'other')).status, 404);
  const commitment = await ok(action('RecordCommitment', 'commitment', commitmentInput));
  assert.deepEqual(await ok(action('RecordCommitment', 'commitment', commitmentInput)), commitment);
  assert.equal((await action('RecordCommitment', 'commitment', { ...commitmentInput, name: '变更内容' })).status, 409);
  assert.equal((await follow(commitment, 'recipientOrg', 'Organization'))[0].ref.id, org.id);
  assert.equal((await follow(commitment, 'ownerPerson', 'Person'))[0].ref.id, internalOwner.id);

  // 1:N AcceptanceCriterion per Commitment
  const extraCriterion = await ok(action('AddAcceptanceCriterion', 'ac-extra-1', {
    commitment,
    id: 'demo-commitment-ac-2',
    name: '脱敏合规检查',
    requirement: '所有样本数据均不含真实客户 PII',
  }));
  assert.equal((await follow(commitment, 'criteria', 'AcceptanceCriterion')).length, 2);

  // UpdateCommitmentMetadata preserves recordedAt and updates updatedAt
  const commBeforeMeta = await readOne('Commitment', commitment.id);
  await ok(action('UpdateCommitmentMetadata', 'comm-meta-1', {
    commitment,
    expectedRevision: commBeforeMeta.revision,
    dueCondition: '下次样本评审（已更新口径）',
  }));
  const commAfterMeta = await readOne('Commitment', commitment.id);
  assert.equal(commAfterMeta.properties.recordedAt, commBeforeMeta.properties.recordedAt);
  assert(commAfterMeta.properties.updatedAt >= commBeforeMeta.properties.updatedAt);

  const currentCommitment = () => readOne('Commitment', commitment.id);
  const submitInput = (version, expectedRevision) => ({
    commitment, expectedRevision, version, name: '样本演示 ' + version,
    artifactRef: 'fixture:artifact/' + version, verification: source('test', version),
  });
  const reviewInput = (delivery, expectedRevision, result, decisionEvidence, extra = {}) => ({
    commitment, delivery, expectedRevision, result, reviewerPerson: person,
    authorityBasis: '示例范围确认', decisionEvidence, ...extra,
  });

  let current = await currentCommitment();
  assert.equal(current.properties.state, 'open');
  const v1Input = submitInput('v1', current.revision);
  const v1 = await ok(action('SubmitDeliverable', 'v1', v1Input));
  current = await currentCommitment();
  assert.equal(current.properties.state, 'in_review');
  assert.equal((await follow(commitment, 'currentDelivery', 'DeliverableVersion'))[0].ref.id, v1.id);
  assert.deepEqual(await follow(v1, 'review', 'AcceptanceReview'), []);
  // Cannot reuse internal verification as acceptance decision evidence
  assert.equal((await action('RecordAcceptance', 'test-as-acceptance',
    reviewInput(v1, current.revision, 'accepted', v1Input.verification))).status, 409);
  const changes = await ok(action('RecordAcceptance', 'needs-changes',
    reviewInput(v1, current.revision, 'needs_changes', source('decision', 'v1'))));
  current = await currentCommitment();
  assert.equal(current.properties.state, 'needs_changes');
  assert.equal((await action('SubmitDeliverable', 'reuse-v1', submitInput('v1', current.revision))).status, 409);
  assert.equal((await action('SubmitDeliverable', 'stale-v2', submitInput('v2', current.revision - 1))).status, 409);
  const v2Input = submitInput('v2', current.revision);
  const submissions = await Promise.all([
    action('SubmitDeliverable', 'v2-first', v2Input), action('SubmitDeliverable', 'v2-second', v2Input),
  ]);
  assert.deepEqual(submissions.map(item => item.status).sort(), [200, 409]);
  const v2 = submissions.find(item => item.status === 200).data;
  current = await currentCommitment();
  assert.equal((await follow(commitment, 'currentDelivery', 'DeliverableVersion'))[0].ref.id, v2.id);
  assert.equal((await action('RecordAcceptance', 'old-version',
    reviewInput(v1, current.revision, 'accepted', source('decision', 'wrong-version')))).status, 409);

  const decision = reviewInput(v2, current.revision, 'accepted', source('decision', 'v2'), { criterion: extraCriterion });
  const review = await ok(action('RecordAcceptance', 'accepted', decision));
  assert.deepEqual(await ok(action('RecordAcceptance', 'accepted', decision)), review);
  assert.equal((await currentCommitment()).properties.state, 'fulfilled');
  assert.equal((await readOne('AcceptanceReview', review.id)).properties.recordedBy, 'fixture-console');
  assert.equal((await follow(review, 'reviewerPerson', 'Person'))[0].ref.id, person.id);
  assert.equal((await follow(v1, 'review', 'AcceptanceReview'))[0].ref.id, changes.id);
  assert.equal((await follow(review, 'criterion', 'AcceptanceCriterion'))[0].ref.id, extraCriterion.id);
  assert.equal((await follow(review, 'decisionEvidence', 'Evidence'))[0].properties.kind, 'acceptance_decision');
  assert.equal((await follow(review, 'delivery', 'DeliverableVersion'))[0].properties.version, 'v2');
  assert.equal((await follow(commitment, 'scopeEvidence', 'Evidence'))[0].properties.kind, 'confirmed_scope');

  // Fulfilled commitment rejects adding criteria or editing metadata
  assert.equal((await action('AddAcceptanceCriterion', 'ac-after-fulfilled', {
    commitment, id: 'demo-commitment-ac-3', name: '事后追加', requirement: '不应允许',
  })).status, 409);
  assert.equal((await action('UpdateCommitmentMetadata', 'meta-after-fulfilled', {
    commitment, expectedRevision: (await currentCommitment()).revision, dueCondition: '事后修改',
  })).status, 409);

  const logs = await follow(commitment, 'stateLogs', 'CommitmentStateLog');
  assert.deepEqual(logs.map(row => row.properties.newState).sort(),
    ['fulfilled', 'in_review', 'in_review', 'needs_changes', 'open']);

  // UpdateProjectDimensions sets dataScope = 'client_confidential' (tested later in Item 7 overview!)
  await ok(action('UpdateProjectDimensions', 'proj-dim-1', {
    project,
    expectedRevision: projectDoc.revision,
    commercialStage: 'contracted',
    deliveryStage: 'delivered',
    deploymentStage: 'pilot',
    acceptanceStage: 'accepted',
    billingStage: 'invoiced',
    dataScope: 'client_confidential',
    ipReusePolicy: 'company_reusable',
    clientOrganization: org,
    confirmationState: 'confirmed',
  }));
  assert.equal((await action('UpdateProjectDimensions', 'proj-dim-stale', {
    project, expectedRevision: projectDoc.revision, billingStage: 'paid',
  })).status, 409);
  assert.equal((await readOne('Project', project.id)).properties.recordedAt, projectOrigRecordedAt);

  // =========================================================================
  // Part 3: Item 6 — Constraining Opportunity Machinery (Forward, Backward-1, Backward-2+ Rejected, Terminal)
  //         + LinkCrmRelationships on Opportunity
  // =========================================================================
  const oppWon = await ok(action('RecordOpportunity', 'opp-1', {
    id: 'opp-opp_synth_001',
    name: '合成一期咨询商机',
    stage: 'qualified',
    ownerPerson: internalOwner,
    opportunityType: 'sales',
    amount: 45000,
    currency: 'USD',
    pricingStatus: 'quoted',
    winRate: 70,
    nextAction: '确认一期 SOW 范围',
    nextActionDue: '2026-11-15',
    sourceSystem: 'operation_forge_crm',
    sourceId: 'opp_synth_001',
    sourceVersion: 'ttl:v1',
    confirmationState: 'confirmed',
  }));
  // Link Opportunity -> Organization & PrimaryContact via LinkCrmRelationships (link-only)
  const oppWonBeforeLink = await readOne('Opportunity', oppWon.id);
  await ok(action('LinkCrmRelationships', 'crm-link-opp-1', {
    opportunity: oppWon,
    organization: org,
    primaryContact: person,
  }));
  assert.equal((await follow(oppWon, 'organization', 'Organization'))[0].ref.id, org.id);
  assert.equal((await follow(oppWon, 'primaryContact', 'Person'))[0].ref.id, person.id);
  assert.equal((await readOne('Opportunity', oppWon.id)).revision, oppWonBeforeLink.revision);

  // Same-stage detail update via UpdateOpportunityDetails
  await ok(action('UpdateOpportunityDetails', 'opp-details-1', {
    opportunity: oppWon,
    expectedRevision: oppWonBeforeLink.revision,
    nextAction: '发送最终版一期 SOW 签字',
    winRate: 85,
  }));
  let oppDoc = await readOne('Opportunity', oppWon.id);
  assert.equal(oppDoc.properties.recordedAt, oppWonBeforeLink.properties.recordedAt);
  assert.equal(oppDoc.properties.winRate, 85);

  // Illegal same-stage transition (qualified -> qualified) -> 409
  assert.equal((await action('AdvanceOpportunityStage', 'opp-same-stage', {
    opportunity: oppWon, expectedRevision: oppDoc.revision, stage: 'qualified',
  })).status, 409);

  // Illegal backward-2 transition (qualified -> research is 2 steps back!) -> 409
  assert.equal((await action('AdvanceOpportunityStage', 'opp-back-2-from-qual', {
    opportunity: oppWon, expectedRevision: oppDoc.revision, stage: 'research',
  })).status, 409);

  // Legal forward jump: qualified -> negotiation -> 200
  await ok(action('AdvanceOpportunityStage', 'opp-fwd-neg', {
    opportunity: oppWon, expectedRevision: oppDoc.revision, stage: 'negotiation',
  }));
  oppDoc = await readOne('Opportunity', oppWon.id);

  // Illegal backward-2+ from negotiation: negotiation -> qualified / lead / research -> 409
  assert.equal((await action('AdvanceOpportunityStage', 'opp-back-2-neg-qual', {
    opportunity: oppWon, expectedRevision: oppDoc.revision, stage: 'qualified',
  })).status, 409);
  assert.equal((await action('AdvanceOpportunityStage', 'opp-back-3-neg-lead', {
    opportunity: oppWon, expectedRevision: oppDoc.revision, stage: 'lead',
  })).status, 409);

  // Legal backward-1: negotiation -> proposal -> 200
  await ok(action('AdvanceOpportunityStage', 'opp-back-1-neg-prop', {
    opportunity: oppWon, expectedRevision: oppDoc.revision, stage: 'proposal',
  }));
  oppDoc = await readOne('Opportunity', oppWon.id);
  assert.equal(oppDoc.properties.stage, 'proposal');

  // Legal forward to terminal: proposal -> won -> 200
  await ok(action('AdvanceOpportunityStage', 'opp-win', {
    opportunity: oppWon, expectedRevision: oppDoc.revision, stage: 'won', pricingStatus: 'contracted', winRate: 100,
  }));
  oppDoc = await readOne('Opportunity', oppWon.id);
  assert.equal(oppDoc.properties.stage, 'won');

  // Terminal 'won' rejects AdvanceOpportunityStage & UpdateOpportunityDetails -> 409
  assert.equal((await action('AdvanceOpportunityStage', 'opp-after-won', {
    opportunity: oppWon, expectedRevision: oppDoc.revision, stage: 'negotiation',
  })).status, 409);
  assert.equal((await action('AdvanceOpportunityStage', 'opp-won-to-lost', {
    opportunity: oppWon, expectedRevision: oppDoc.revision, stage: 'lost',
  })).status, 409);
  assert.equal((await action('UpdateOpportunityDetails', 'opp-details-after-won', {
    opportunity: oppWon, expectedRevision: oppDoc.revision, winRate: 50,
  })).status, 409);

  const oppStageLogs = await follow(oppWon, 'stageLogs', 'OpportunityStageLog');
  assert.deepEqual(oppStageLogs.map(row => row.properties.newState).sort(), ['negotiation', 'proposal', 'qualified', 'won']);

  // Active -> lost terminal test
  const oppLost = await ok(action('RecordOpportunity', 'opp-lost-create', {
    id: 'opp-opp_synth_lost',
    name: '合成输单商机',
    stage: 'lead',
    ownerPerson: internalOwner,
    organization: org,
  }));
  const oppLostDoc1 = await readOne('Opportunity', oppLost.id);
  await ok(action('AdvanceOpportunityStage', 'opp-to-lost', {
    opportunity: oppLost, expectedRevision: oppLostDoc1.revision, stage: 'lost',
  }));
  const oppLostDoc2 = await readOne('Opportunity', oppLost.id);
  assert.equal((await action('AdvanceOpportunityStage', 'opp-lost-reopen', {
    opportunity: oppLost, expectedRevision: oppLostDoc2.revision, stage: 'lead',
  })).status, 409);

  // Active opportunity in USD for executive overview + RecordEvidence
  const oppActive = await ok(action('RecordOpportunity', 'opp-2', {
    id: 'opp-opp_synth_002',
    name: '合成二期平台化商机',
    stage: 'negotiation',
    ownerPerson: internalOwner,
    organization: org,
    primaryContact: person,
    opportunityType: 'sales',
    amount: 135000,
    currency: 'USD',
    pricingStatus: 'quoted',
    winRate: 65,
    nextAction: '二期商务条款最终核对',
    nextActionDue: '2026-12-06',
    sourceSystem: 'operation_forge_crm',
    sourceId: 'opp_synth_002',
    sourceVersion: 'ttl:v2',
    confirmationState: 'provisional',
  }));

  const actEvidence = await ok(action('RecordEvidence', 'ev-act-1', {
    id: 'ev-act_synth_001',
    name: '二期报价对齐会议纪要',
    kind: 'outreach_activity',
    sourceRef: 'crm://activity/act_synth_001',
    sourceVersion: 'ttl:v2',
    occurredAt: '2026-11-27T09:00:00Z',
    organization: org,
    opportunity: oppActive,
    sourceSystem: 'operation_forge_crm',
    sourceId: 'act_synth_001',
    confirmationState: 'provisional',
    notes: '客户认可阶段二交付方案，等待内部预算终审。',
  }));
  assert.equal((await follow(actEvidence, 'organization', 'Organization'))[0].ref.id, org.id);
  assert.equal((await follow(actEvidence, 'opportunity', 'Opportunity'))[0].ref.id, oppActive.id);

  // Check machinery_next_actions on active Opportunity
  const oppNextActions = await service('machinery_next_actions', { object: oppActive });
  assert(oppNextActions);

  // =========================================================================
  // Part 4: Item 5 — Strict Single-Target Blockable Dependency + Interface Action
  //         & Item 6 — CommercialMilestone disputed->paid Rejected, disputed->invoiced->paid Passes
  // =========================================================================
  const deliveryCommitment = await ok(action('RecordCommitment', 'commit-2', {
    project,
    id: 'demo-commitment-2',
    name: '完成二期接入验收包',
    ownerPerson: internalOwner,
    recipientOrg: org,
    dueCondition: '2026-12-05 前提交并验收',
    dueAt: '2026-12-05T08:00:00Z',
    criterion: '通过客户环境接入验收检查',
    scopeEvidence: source('scope-2', 'sow-v2'),
    sourceSystem: 'forge_repo',
    sourceId: 'synth:D-002',
    confirmationState: 'confirmed',
  }));
  const workItem = await ok(action('RecordWorkItem', 'wi-1', {
    project,
    commitment: deliveryCommitment,
    ownerPerson: internalOwner,
    id: 'wi-synth-connector',
    name: '配置客户侧只读凭据映射',
    status: 'in_progress',
    dueCondition: '依赖客户安全团队批复',
    dueAt: '2026-12-03T08:00:00Z',
  }));
  const wiRev1 = (await readOne('WorkItem', workItem.id)).revision;
  await ok(action('UpdateWorkItemStatus', 'wi-block', {
    workItem, expectedRevision: wiRev1, status: 'blocked',
  }));

  // Non-Blockable target rejected (400)
  assert.equal((await action('RecordDependency', 'dep-bad-target', {
    id: 'dep-invalid',
    name: '非法阻塞目标',
    kind: 'blocks',
    blockedTarget: org,
    reason: '应被拒绝',
  })).status, 400);

  // Removed multi-target parameter rejected (400)
  assert.equal((await action('RecordDependency', 'dep-multi-target-rejected', {
    id: 'dep-multi',
    name: '禁止多目标参数',
    kind: 'blocks',
    blockedTarget: deliveryCommitment,
    blockedWorkItem: workItem,
    reason: '已移除多目标参数',
  })).status, 400);

  // RecordDependency creates EXACTLY ONE concrete link (Commitment only; other 3 links empty!)
  const dep = await ok(action('RecordDependency', 'dep-1', {
    id: 'dep-synth-sec',
    name: '等待客户只读测试账号开通',
    kind: 'blocks',
    blockedTarget: deliveryCommitment,
    reason: '缺少客户测试租户 OAuth Client ID',
    project,
    blockerOwnerPerson: person,
  }));
  assert.equal((await follow(dep, 'blockedCommitment', 'Commitment')).length, 1);
  assert.equal((await follow(dep, 'blockedWorkItem', 'WorkItem')).length, 0);
  assert.equal((await follow(dep, 'blockedProject', 'Project')).length, 0);
  assert.equal((await follow(dep, 'blockedMilestone', 'CommercialMilestone')).length, 0);
  assert.equal((await follow(deliveryCommitment, 'blockingDependencies', 'Dependency'))[0].ref.id, dep.id);

  // Invoke Blockable interface action `recordBlocker` on Project
  const depProject = await ok(call('/ontology/actions', {
    interface: { type: 'Blockable', action: 'recordBlocker', object: project },
    requestId: 'dep-proj-via-iface',
    input: {
      id: 'dep-synth-proj',
      name: '等待客户安全架构评审',
      kind: 'external_wait',
      target: project,
      reason: '需客户安全委员会确认接入范围',
      project,
    },
  }));
  assert.equal((await follow(project, 'blockingDependencies', 'Dependency'))[0].ref.id, depProject.id);
  assert.equal((await follow(depProject, 'blockedProject', 'Project')).length, 1);
  assert.equal((await follow(depProject, 'blockedCommitment', 'Commitment')).length, 0);

  // ListAttentionCommitments derives canonical names via link traversal
  const blockedBefore = await fn('ListAttentionCommitments', {
    projectId: project.id, referenceTime: '2026-11-28T10:00:00Z', withinDays: 14,
  }, 'reader');
  assert.equal(blockedBefore.blockedCount, 1);
  assert.equal(blockedBefore.dueSoonCount, 1);
  assert.equal(blockedBefore.items[0].id, deliveryCommitment.id);
  assert.equal(blockedBefore.items[0].recipientName, '合成客户集团');
  assert.deepEqual(blockedBefore.items[0].recipientOrgRef, org);
  assert.equal(blockedBefore.items[0].primaryOwnerName, '示例负责人');
  assert.deepEqual(blockedBefore.items[0].ownerPersonRef, internalOwner);
  assert.equal(blockedBefore.items[0].activeBlockers[0].blockerOwnerName, '合成业务负责人');
  assert.deepEqual(blockedBefore.items[0].activeBlockers[0].blockerOwnerPersonRef, person);

  // Resolve dependency & verify repeat resolve rejected
  const depDoc = await readOne('Dependency', dep.id);
  await ok(action('ResolveDependency', 'dep-resolve', {
    dependency: dep, expectedRevision: depDoc.revision, status: 'resolved', resolutionNote: '客户已下发测试只读账号',
  }));
  const depRev2 = (await readOne('Dependency', dep.id)).revision;
  assert.equal((await action('ResolveDependency', 'dep-resolve-again', {
    dependency: dep, expectedRevision: depRev2, status: 'waived',
  })).status, 409);

  // Submit deliverable for commitment-2
  const c2Rev1 = (await readOne('Commitment', deliveryCommitment.id)).revision;
  const c2Delivery = await ok(action('SubmitDeliverable', 'c2-v1', {
    commitment: deliveryCommitment,
    expectedRevision: c2Rev1,
    version: 'v1',
    name: '二期接入验收包 v1',
    artifactRef: 'fixture:artifact/c2-v1',
    verification: source('internal-test-c2', 'v1'),
  }));

  const pendingAcc = await fn('ListPendingAcceptances', { projectId: project.id }, 'reader');
  assert.equal(pendingAcc.count, 1);
  assert.equal(pendingAcc.items[0].deliveryId, c2Delivery.id);
  assert.equal(pendingAcc.items[0].recipientName, '合成客户集团');
  assert.equal(pendingAcc.items[0].primaryOwnerName, '示例负责人');

  // CommercialMilestone #1: standard scheduled -> trigger_met -> invoiced -> paid
  const milestone = await ok(action('RecordCommercialMilestone', 'ms-1', {
    project,
    commitment: deliveryCommitment,
    id: 'ms-synth-final',
    name: '二期验收尾款节点',
    contractRef: 'SOW-SYNTH-2026-02',
    triggerCondition: '客户书面确认二期接入验收包后 15 日内付款',
    amount: 30000,
    currency: 'USD',
    dueAt: '2026-12-20T00:00:00Z',
    requiresAcceptedCommitment: true,
  }));
  const depMs = await ok(action('RecordDependency', 'dep-ms-1', {
    id: 'dep-synth-ms',
    name: '等待客户采购单号',
    kind: 'requires_input',
    blockedTarget: milestone,
    reason: '开票前需采购单号',
    project,
  }));
  assert.equal((await follow(milestone, 'blockingDependencies', 'Dependency'))[0].ref.id, depMs.id);

  const msDoc1 = await readOne('CommercialMilestone', milestone.id);
  const machProcesses = await service('machinery_processes', {});
  const commProc = (machProcesses.items ?? []).find(p => p.type === 'CommitmentStateLog');
  assert.equal(commProc?.reference?.subprocesses?.[0]?.process, 'CommercialMilestoneStatusLog');
  const msNextBeforeAccept = await service('machinery_next_actions', { object: milestone });
  const triggerBefore = (msNextBeforeAccept.items ?? []).find(t => t.to === 'trigger_met');
  assert.equal(triggerBefore?.status, 'blocked');
  assert.equal((await action('AdvanceCommercialMilestone', 'ms-premature-trigger', {
    milestone, expectedRevision: msDoc1.revision, status: 'trigger_met',
  })).status, 409);

  // Accept commitment-2
  const c2Rev2 = (await readOne('Commitment', deliveryCommitment.id)).revision;
  await ok(action('RecordAcceptance', 'c2-accept', {
    commitment: deliveryCommitment,
    expectedRevision: c2Rev2,
    delivery: c2Delivery,
    result: 'accepted',
    reviewerPerson: person,
    authorityBasis: 'SOW-SYNTH-2026-02 第 4 条',
    decisionEvidence: source('client-signoff-c2', 'signed-2026-12-04'),
  }));
  const msNextAfterAccept = await service('machinery_next_actions', { object: milestone });
  const triggerAfter = (msNextAfterAccept.items ?? []).find(t => t.to === 'trigger_met');
  assert(triggerAfter && triggerAfter.status !== 'blocked', `Expected trigger_met unblocked, got ${JSON.stringify(triggerAfter)}`);

  // Illegal skip scheduled -> invoiced -> 409
  assert.equal((await action('AdvanceCommercialMilestone', 'ms-skip-trigger', {
    milestone, expectedRevision: msDoc1.revision, status: 'invoiced', invoiceRef: 'INV-SKIP',
  })).status, 409);
  await ok(action('AdvanceCommercialMilestone', 'ms-trigger-ok', {
    milestone, expectedRevision: msDoc1.revision, status: 'trigger_met',
  }));
  const msDoc2 = await readOne('CommercialMilestone', milestone.id);
  assert.equal((await action('AdvanceCommercialMilestone', 'ms-skip-invoice', {
    milestone, expectedRevision: msDoc2.revision, status: 'paid', paymentReceipt: source('wire', 'v1'),
  })).status, 409);
  assert.equal((await action('AdvanceCommercialMilestone', 'ms-no-inv-ref', {
    milestone, expectedRevision: msDoc2.revision, status: 'invoiced',
  })).status, 409);
  await ok(action('AdvanceCommercialMilestone', 'ms-invoice-ok', {
    milestone, expectedRevision: msDoc2.revision, status: 'invoiced', invoiceRef: 'INV-SYNTH-002',
  }));
  const msDoc3 = await readOne('CommercialMilestone', milestone.id);
  assert.equal((await action('AdvanceCommercialMilestone', 'ms-paid-no-receipt', {
    milestone, expectedRevision: msDoc3.revision, status: 'paid',
  })).status, 409);
  await ok(action('AdvanceCommercialMilestone', 'ms-paid-ok', {
    milestone, expectedRevision: msDoc3.revision, status: 'paid',
    paymentReceipt: source('bank-wire-c2', 'wire-2026-12-10'),
  }));
  const msDoc4 = await readOne('CommercialMilestone', milestone.id);
  assert.equal((await follow(milestone, 'paymentReceipt', 'Evidence'))[0].properties.kind, 'billing_receipt');
  assert.equal((await action('AdvanceCommercialMilestone', 'ms-after-paid', {
    milestone, expectedRevision: msDoc4.revision, status: 'disputed',
  })).status, 409);

  // CommercialMilestone #2 (Item 6): disputed -> paid REJECTED 409; disputed -> invoiced -> paid PASSES!
  const disputedMs = await ok(action('RecordCommercialMilestone', 'ms-dispute-create', {
    project,
    commitment: deliveryCommitment,
    id: 'ms-synth-disputed',
    name: '争议恢复开票收款测试节点',
    contractRef: 'SOW-SYNTH-2026-02',
    triggerCondition: '争议解决后须经开票方可入账',
    amount: 10000,
    currency: 'USD',
    requiresAcceptedCommitment: true,
  }));
  let dms = await readOne('CommercialMilestone', disputedMs.id);
  await ok(action('AdvanceCommercialMilestone', 'dms-to-disputed', {
    milestone: disputedMs, expectedRevision: dms.revision, status: 'disputed',
  }));
  dms = await readOne('CommercialMilestone', disputedMs.id);
  // disputed -> paid MUST be rejected 409 (even with receipt!)
  assert.equal((await action('AdvanceCommercialMilestone', 'dms-disputed-to-paid-rejected', {
    milestone: disputedMs, expectedRevision: dms.revision, status: 'paid',
    paymentReceipt: source('wire-disputed', 'v1'),
  })).status, 409);
  // disputed -> invoiced -> paid MUST succeed!
  await ok(action('AdvanceCommercialMilestone', 'dms-disputed-to-invoiced', {
    milestone: disputedMs, expectedRevision: dms.revision, status: 'invoiced', invoiceRef: 'INV-DISPUTE-RES-001',
  }));
  dms = await readOne('CommercialMilestone', disputedMs.id);
  await ok(action('AdvanceCommercialMilestone', 'dms-invoiced-to-paid', {
    milestone: disputedMs, expectedRevision: dms.revision, status: 'paid',
    paymentReceipt: source('wire-disputed-ok', 'v2'),
  }));
  assert.equal((await readOne('CommercialMilestone', disputedMs.id)).properties.status, 'paid');

  // Create one more in_review commitment on client_confidential project (for restricted overview test)
  const pendingReviewCommit = await ok(action('RecordCommitment', 'commit-3', {
    project,
    id: 'demo-commitment-3',
    name: '提交阶段三治理清单',
    ownerPerson: internalOwner,
    recipientOrg: org,
    dueCondition: '2026-12-06 客户审阅',
    dueAt: '2026-12-06T08:00:00Z',
    criterion: '覆盖权限边界与回滚演练项',
    scopeEvidence: source('scope-3', 'sow-v3'),
  }));
  const c3Rev1 = (await readOne('Commitment', pendingReviewCommit.id)).revision;
  await ok(action('SubmitDeliverable', 'c3-v1', {
    commitment: pendingReviewCommit,
    expectedRevision: c3Rev1,
    version: 'v1',
    name: '治理清单 v1',
    artifactRef: 'fixture:artifact/c3-v1',
    verification: source('internal-test-c3', 'v1'),
  }));

  // =========================================================================
  // Part 5: Decision Lifecycle & MergeOrganizations
  // =========================================================================
  const dec1 = await ok(action('RecordDecision', 'dec-1', {
    id: 'dec-synth-crm-sync',
    name: '确定 CRM 来源同步策略',
    question: 'Operation Forge CRM 保留独立运行并同步，还是直接迁入 Foundry？',
    deciderPerson: internalOwner,
    affectedScope: 'CRM 与 MDNCompany 经营台账',
    project,
    optionsSummary: 'A: 保留独立运行+数据源入库；B: 一次性迁入',
    dueAt: '2026-12-01T10:00:00Z',
  }));
  const dec2 = await ok(action('RecordDecision', 'dec-2', {
    id: 'dec-synth-pa-write',
    name: '决定 PA 整理写入授权边界',
    question: '是否允许整理类 PA 写入非验收类草稿对象？',
    deciderPerson: internalOwner,
    affectedScope: 'PA MCP 接入权限矩阵',
    project, // linked to client_confidential project!
    dueAt: '2026-12-02T10:00:00Z',
  }));
  const decPublic = await ok(action('RecordDecision', 'dec-public', {
    id: 'dec-synth-company-std',
    name: '确认公司标准交付模板版本',
    question: '是否升级公司级标准交付模板到 v2？',
    deciderPerson: internalOwner,
    affectedScope: '公司通用模板',
    dueAt: '2026-12-03T10:00:00Z',
  }));
  const mergeDec = await ok(action('RecordDecision', 'dec-merge', {
    id: 'dec-synth-org-merge',
    name: '批准合成客户与双身份伙伴归并',
    question: '是否将 org-par_synth_001 归并至 org-acc_synth_001？',
    deciderPerson: internalOwner,
    affectedScope: 'Organization 双身份实体归并',
  }));

  assert.equal((await action('MergeOrganizations', 'merge-pending-dec', {
    sourceOrganization: dupPartnerOrg,
    sourceExpectedRevision: (await readOne('Organization', dupPartnerOrg.id)).revision,
    targetOrganization: org,
    targetExpectedRevision: (await readOne('Organization', org.id)).revision,
    decision: mergeDec,
  })).status, 409);

  await ok(action('ResolveDecision', 'dec-merge-decide', {
    decision: mergeDec,
    expectedRevision: (await readOne('Decision', mergeDec.id)).revision,
    status: 'decided',
    decisionOutcome: '批准将双身份伙伴归并至客户主组织',
    rationale: '经人工核对为同一机构，按 ID 映射归并并保留合作方属性',
  }));
  await ok(action('MergeOrganizations', 'merge-ok', {
    sourceOrganization: dupPartnerOrg,
    sourceExpectedRevision: (await readOne('Organization', dupPartnerOrg.id)).revision,
    targetOrganization: org,
    targetExpectedRevision: (await readOne('Organization', org.id)).revision,
    decision: mergeDec,
  }));
  const mergedSrc = await readOne('Organization', dupPartnerOrg.id);
  const mergedDst = await readOne('Organization', org.id);
  assert.equal(mergedSrc.properties.confirmationState, 'superseded');
  assert.equal(mergedDst.properties.orgRole, 'mixed');
  assert.equal(mergedDst.properties.partnerStatus, 'active');
  assert(mergedDst.properties.aliases.includes('合成渠道伙伴（双身份）'));
  assert.equal((await follow(dupPartnerOrg, 'mergedInto', 'Organization'))[0].ref.id, org.id);
  assert.equal((await follow(dupPartnerOrg, 'mergeDecision', 'Decision'))[0].ref.id, mergeDec.id);

  // Superseded org survives re-ingest with user_wins & rejects profile edit
  assert.equal((await action('UpdateOrganizationProfile', 'edit-merged-src', {
    organization: dupPartnerOrg, expectedRevision: mergedSrc.revision, notes: '不应编辑',
  })).status, 409);

  // Resolve dec1 -> decided -> superseded preserving original audit fields
  const dec1Doc1 = await readOne('Decision', dec1.id);
  await ok(action('ResolveDecision', 'dec-1-decide', {
    decision: dec1,
    expectedRevision: dec1Doc1.revision,
    status: 'decided',
    decisionOutcome: '保留 CRM 独立运行，通过数据源入库同步到 MDNCompany',
    rationale: '降低切换风险并保留飞书 Base 投影工作流',
    basisEvidence: source('adr-crm', 'v1'),
  }));
  const dec1Decided = await readOne('Decision', dec1.id);
  assert.equal((await action('ResolveDecision', 'dec-1-sup-self', {
    decision: dec1, expectedRevision: dec1Decided.revision, status: 'superseded',
    supersededBy: dec1, supersededReason: '不能自我替代',
  })).status, 409);
  await ok(action('ResolveDecision', 'dec-1-supersede', {
    decision: dec1, expectedRevision: dec1Decided.revision, status: 'superseded',
    supersededBy: dec2, supersededReason: '阶段二统一架构 ADR 替代旧口径',
  }));
  const dec1Superseded = await readOne('Decision', dec1.id);
  assert.equal(dec1Superseded.properties.status, 'superseded');
  assert.equal(dec1Superseded.properties.decisionOutcome, dec1Decided.properties.decisionOutcome);
  assert.equal(dec1Superseded.properties.rationale, dec1Decided.properties.rationale);
  assert.equal(dec1Superseded.properties.decidedAt, dec1Decided.properties.decidedAt);
  assert.equal(dec1Decided.properties.decidedBy, 'fixture-console');
  assert.equal(dec1Superseded.properties.decidedBy, dec1Decided.properties.decidedBy);
  assert.equal(dec1Superseded.properties.supersededByActor, 'fixture-console');
  assert.equal((await follow(dec1, 'supersededBy', 'Decision'))[0].ref.id, dec2.id);

  // =========================================================================
  // Part 6: Owned Product, Assets & Federated ProjectSummary (Evidence Record)
  // =========================================================================
  const ownedProduct = await ok(action('RegisterProject', 'owned-prod-1', {
    id: 'prod-eigos-synth',
    name: 'EIGOS 自有产品（合成）',
    kind: 'owned_product',
    objective: '构建可复用的企业级 Ontology 与 Agent 运行时底座',
    businessOwnerOrg: mdnOrg,
    primaryOwnerPerson: internalOwner,
    commissionerOrg: mdnOrg,
    executorOrg: mdnOrg,
    dataScope: 'company_internal',
    ipReusePolicy: 'company_reusable',
    commercialStage: 'uncontracted',
    deliveryStage: 'in_progress',
    deploymentStage: 'production',
    acceptanceStage: 'accepted',
    billingStage: 'not_applicable',
  }));
  const engineAsset = await ok(action('RegisterAsset', 'asset-1', {
    id: 'asset-foundry-engine',
    name: 'MDN Foundry Engine',
    assetKind: 'engine',
    version: '0.3.0',
    ownerOrg: mdnOrg,
    maintainerPerson: internalOwner,
    reuseScope: 'company_internal',
    status: 'active',
    project: ownedProduct,
    canonicalRef: 'repo:MDN-Man-Do-Nothing-Foundry@v0.3.0',
    description: '公司核心本体与运行时引擎',
  }));
  const assetDoc1 = await readOne('Asset', engineAsset.id);
  await ok(action('UpdateAsset', 'asset-update-1', {
    asset: engineAsset,
    expectedRevision: assetDoc1.revision,
    description: '公司核心本体与运行时引擎（v0.3.0 硬化版）',
  }));
  assert.equal((await readOne('Asset', engineAsset.id)).properties.recordedAt, assetDoc1.properties.recordedAt);

  await ok(action('RegisterAsset', 'asset-2', {
    id: 'asset-forge-landing',
    name: 'Forge Landing Website',
    assetKind: 'website',
    version: '1.2.0',
    ownerOrg: mdnOrg,
    maintainerPerson: internalOwner,
    reuseScope: 'open_source',
    status: 'active',
    canonicalRef: 'https://mandonothing.example.com',
  }));

  // PublishProjectSummary uses evidence record -> creates Evidence(kind: 'project_summary_source')
  const summaryV1Input = {
    project: ownedProduct,
    sourceInstallation: 'eigos-prod-synth',
    sourceOntology: 'Eigos',
    sourceObjectId: 'release-0.3.0',
    summaryVersion: 'v1',
    name: 'EIGOS 0.3.0 稳定版摘要',
    occurredAt: '2026-11-28T09:00:00Z',
    disclosureLevel: 'company_internal',
    evidence: {
      sourceRef: 'eigos:release/v0.3.0#sha256:abc123',
      sourceVersion: 'v1',
      occurredAt: '2026-11-28T09:00:00Z',
      notes: 'CI 验收与构建产物校验通过',
    },
    summaryKind: 'release',
    summaryText: 'Foundry 0.3.0 引擎通过硬化测试套件并标记发版。',
  };
  const { project: _omitProj, ...summaryNoProj } = summaryV1Input;
  assert.equal((await action('PublishProjectSummary', 'sum-no-proj', summaryNoProj)).status, 400);
  assert.equal((await action('PublishProjectSummary', 'sum-bad-ttl', {
    ...summaryV1Input, summaryVersion: 'v-bad-ttl', expiresAt: '2026-11-28T08:00:00Z',
  })).status, 409);

  const summaryV1 = await ok(action('PublishProjectSummary', 'sum-v1', summaryV1Input));
  const summaryEv = await follow(summaryV1, 'evidence', 'Evidence');
  assert.equal(summaryEv.length, 1);
  assert.equal(summaryEv[0].properties.kind, 'project_summary_source');
  assert.equal(summaryEv[0].properties.sourceRef, 'eigos:release/v0.3.0#sha256:abc123');
  // Idempotent replay with same content & evidence -> 200 returning existing ref
  assert.deepEqual(await ok(action('PublishProjectSummary', 'sum-v1-idempotent-replay', summaryV1Input)), summaryV1);
  // Tampered summary text -> 409
  assert.equal((await action('PublishProjectSummary', 'sum-v1-tamper-text', {
    ...summaryV1Input, summaryText: '篡改后的摘要正文',
  })).status, 409);
  // Tampered evidence sourceVersion -> 409
  assert.equal((await action('PublishProjectSummary', 'sum-v1-tamper-ev', {
    ...summaryV1Input,
    evidence: { ...summaryV1Input.evidence, sourceVersion: 'v1-tampered' },
  })).status, 409);

  // Supersede & revoke lifecycle
  const summaryV2 = await ok(action('PublishProjectSummary', 'sum-v2', {
    ...summaryV1Input,
    summaryVersion: 'v2',
    name: 'EIGOS 0.3.0 修订版摘要',
    occurredAt: '2026-11-28T10:00:00Z',
    supersedes: summaryV1,
  }));
  assert.equal((await readOne('ProjectSummary', summaryV1.id)).properties.status, 'stale');
  const v2Rev = (await readOne('ProjectSummary', summaryV2.id)).revision;
  await ok(action('RevokeProjectSummary', 'sum-v2-revoke', {
    summary: summaryV2, expectedRevision: v2Rev, revocationReason: '上游口径修正撤回',
  }));
  assert.equal((await readOne('ProjectSummary', summaryV2.id)).properties.status, 'revoked');

  // Publish v3 (company_internal, valid), v4 (expired), v5 (executive_only, valid)
  await ok(action('PublishProjectSummary', 'sum-v3', {
    ...summaryV1Input,
    summaryVersion: 'v3',
    name: 'EIGOS 0.3.0 正式口径摘要',
    occurredAt: '2026-11-28T11:00:00Z',
    expiresAt: '2026-12-28T00:00:00Z',
  }));
  await ok(action('PublishProjectSummary', 'sum-v4-expired', {
    ...summaryV1Input,
    summaryVersion: 'v4',
    name: 'EIGOS 0.3.0 过期测试摘要',
    occurredAt: '2026-11-20T11:00:00Z',
    expiresAt: '2026-11-25T00:00:00Z',
  }));
  await ok(action('PublishProjectSummary', 'sum-v5-exec-only', {
    ...summaryV1Input,
    summaryVersion: 'v5',
    name: 'EIGOS 经营高管专属财务风险摘要',
    occurredAt: '2026-11-28T11:30:00Z',
    disclosureLevel: 'executive_only',
    summaryKind: 'risk',
    expiresAt: '2026-12-28T00:00:00Z',
  }));

  // =========================================================================
  // Part 7: Item 5 — Accountable Interface Query (all 7 types) & Object Sets
  // =========================================================================
  const accountableItems = await query({ type: 'Accountable' }, 'reader');
  const accountableTypes = new Set(accountableItems.map(item => item.ref.type));
  for (const expectedType of ['Project', 'Commitment', 'Opportunity', 'WorkItem', 'Decision', 'Dependency', 'Asset']) {
    assert(accountableTypes.has(expectedType), `Accountable query missing ${expectedType}`);
  }

  const crmTracked = await query({ type: 'ProvenanceTracked', where: { sourceSystem: 'operation_forge_crm' } }, 'reader');
  const crmTrackedTypes = new Set(crmTracked.map(item => item.ref.type));
  assert(crmTrackedTypes.has('Organization'));
  assert(crmTrackedTypes.has('Person'));
  assert(crmTrackedTypes.has('Opportunity'));
  assert(crmTrackedTypes.has('Evidence'));

  const blockedTraverse = await service('evaluate_set', {
    set: {
      op: 'traverse',
      set: { op: 'query', query: { type: 'Blockable' } },
      path: [{ link: 'blockingDependencies', as: 'Blockable' }],
    },
  }, 'reader');
  assert(blockedTraverse.total >= 3);

  const oppAgg = await service('aggregate_set', {
    set: { op: 'query', query: { type: 'Opportunity' } },
    groupBy: ['currency'],
    metrics: { totalAmount: { op: 'sum', property: 'amount' }, count: { op: 'count' } },
  }, 'reader');
  assert(oppAgg.items.some(item => item.group.currency === 'USD' && item.metrics.totalAmount === 180000));

  // =========================================================================
  // Part 8: Item 7 — GetExecutiveOverview vs GetExecutiveOverviewIncludingRestricted
  // =========================================================================
  // Unknown elevation flag rejected with 400 (GetExecutiveOverview takes only referenceTime & withinDays)
  assert.equal((await call('/ontology/functions', {
    function: 'GetExecutiveOverview',
    input: { referenceTime: '2026-11-28T10:00:00Z', ['include' + 'ExecutiveOnly']: true },
  }, 'operator')).status, 400);

  // GetExecutiveOverview ALWAYS excludes executive_only summaries & client_confidential projects (even for operator!)
  const overviewStandard = await fn('GetExecutiveOverview', {
    referenceTime: '2026-11-28T10:00:00Z', withinDays: 14,
  }, 'operator');
  assert.equal(overviewStandard.disclosureContext, 'standard');
  assert.equal(overviewStandard.activeProjectSummariesCount, 1); // only v3 (excludes v5 executive_only & v4 expired)
  assert.equal(overviewStandard.pendingDecisions.count, 1); // only decPublic (excludes dec2 on client_confidential demo-project!)
  assert.equal(overviewStandard.pendingDecisions.items[0].id, decPublic.id);
  assert.equal(overviewStandard.pendingDecisions.items[0].deciderName, '示例负责人');
  assert.equal(overviewStandard.attentionCommitments.count, 0); // excludes pendingReviewCommit on client_confidential demo-project!
  assert.equal(overviewStandard.pendingAcceptances.count, 0); // excludes pendingReviewCommit on client_confidential demo-project!
  assert.equal(overviewStandard.activeOpportunities.count, 1);
  assert.equal(overviewStandard.activeOpportunities.items[0].primaryOwnerName, '示例负责人');
  assert.equal(overviewStandard.activeOpportunities.items[0].organizationName, '合成客户集团');
  assert.equal(overviewStandard.activeOpportunities.items[0].primaryContactName, '合成业务负责人');
  assert.deepEqual(overviewStandard.activeOpportunities.totalsByCurrency, [{ currency: 'USD', totalAmount: 135000 }]);
  assert.equal(overviewStandard.ownedProductsAndAssets.ownedProducts.length, 1);
  assert.equal(overviewStandard.ownedProductsAndAssets.ownedProducts[0].businessOwnerName, 'ManDoNothing');
  assert.equal(overviewStandard.ownedProductsAndAssets.ownedProducts[0].primaryOwnerName, '示例负责人');
  assert.equal(overviewStandard.ownedProductsAndAssets.ownedProducts[0].commissionerName, 'ManDoNothing');
  assert.equal(overviewStandard.ownedProductsAndAssets.ownedProducts[0].executorName, 'ManDoNothing');
  assert.equal(overviewStandard.ownedProductsAndAssets.assets.length, 2);
  assert.equal(overviewStandard.ownedProductsAndAssets.assets[0].ownerName, 'ManDoNothing');
  assert.equal(overviewStandard.ownedProductsAndAssets.assets[0].maintainerName, '示例负责人');

  // GetExecutiveOverviewIncludingRestricted INCLUDES executive_only summaries & client_confidential projects!
  const overviewRestricted = await fn('GetExecutiveOverviewIncludingRestricted', {
    referenceTime: '2026-11-28T10:00:00Z', withinDays: 14,
  }, 'operator');
  assert.equal(overviewRestricted.disclosureContext, 'restricted_included');
  assert.equal(overviewRestricted.activeProjectSummariesCount, 2); // v3 + v5 executive_only!
  assert.equal(overviewRestricted.pendingDecisions.count, 2); // dec2 (client_confidential) + decPublic!
  assert.equal(overviewRestricted.attentionCommitments.count, 1); // pendingReviewCommit (client_confidential)!
  assert.equal(overviewRestricted.pendingAcceptances.count, 1); // pendingReviewCommit (client_confidential)!

  // Individual read-only functions work with reader token & canonical owner filters
  assert.equal((await fn('ListPendingDecisions', {}, 'reader')).count, 2);
  assert.equal((await fn('ListActiveOpportunities', { stage: 'negotiation', ownerPersonId: internalOwner.id }, 'reader')).count, 1);
  assert.equal((await fn('ListOwnedProductsAndAssets', { assetKind: 'website' }, 'reader')).assets.length, 1);

  // =========================================================================
  // Part 9: Native HITL Scenario Review + MergeScenarioProposal Closed Loop
  // =========================================================================
  const createdScenario = await ok(call('/ontology/scenarios', {
    requestId: 'scen-create-1',
    name: 'synth-org-proposal',
    description: '合成提案：通过 Scenario Review 合并新增组织',
    kind: 'persisted',
  }, 'operator'));
  await ok(call('/ontology/actions', {
    action: 'RegisterOrganization',
    requestId: 'scen-stage-org',
    scenarioId: createdScenario.id,
    input: {
      id: 'org-scen-proposal',
      name: '场景审阅提案组织',
      orgRole: 'prospect',
      customerStatus: 'target',
      sourceSystem: 'mdn_company_manual',
      sourceId: 'scen:org-proposal',
      confirmationState: 'provisional',
    },
  }, 'operator'));
  assert.deepEqual(await query({ type: 'Organization', where: { id: 'org-scen-proposal' } }, 'operator'), []);

  const beforeSubmit = await ok(call('/ontology/scenarios/' + createdScenario.id, undefined, 'operator'));
  await ok(action('SubmitScenarioReviewForMerge', 'scen-submit-merge', {
    id: createdScenario.id,
    revision: beforeSubmit.revision,
    reviewers: [otherOwner],
    merge: {
      action: 'MergeScenarioProposal',
      input: {
        scenarioId: createdScenario.id,
        expectedRevision: beforeSubmit.revision + 1,
      },
    },
  }, 'operator'));

  const pendingReviews = await service('pending_scenario_reviews', {}, 'other');
  assert(pendingReviews.items.some(item => item.id === createdScenario.id));
  const inspected = await service('inspect_scenario_review', { id: createdScenario.id }, 'other');
  assert.equal(inspected.conflicts, false);
  await ok(action('ApproveAndMergeScenarioReview', 'scen-approve-merge', {
    id: createdScenario.id,
    revision: inspected.revision,
    snapshot: inspected.snapshot,
  }, 'other'));
  const mergedLiveOrg = await readOne('Organization', 'org-scen-proposal', 'operator');
  assert.equal(mergedLiveOrg.properties.name, '场景审阅提案组织');

  console.log(JSON.stringify({
    ontology: model.document.id,
    version: model.document.version,
    definitionDigest: model.digest,
    release: published.release,
    counts: {
      objectTypes: model.resolvedDocument.objectTypes.length,
      interfaceTypes: model.resolvedDocument.interfaceTypes.length,
      linkTypes: model.resolvedDocument.linkTypes.length,
      actionTypes: model.resolvedDocument.actionTypes.length,
      functionTypes: model.resolvedDocument.functionTypes.length,
      dataSources: model.resolvedDocument.dataSources.length,
      sharedProperties: model.document.sharedProperties.length,
    },
    cases: [
      'authorization', 'owner-isolation', 'crm-submit-index-and-user-wins',
      'crm-prefix-guards', 'link-crm-relationships', 'canonical-links-zero-text-dups',
      'acceptance-evidence', 'revision-conflict', 'concurrent-submit', 'idempotency',
      'version-lineage', 'commitment-1n-criteria', 'immutable-recorded-at',
      'opportunity-strict-machinery', 'evidence-links', 'dependency-single-target-and-blockable-action',
      'commercial-milestone-strict-machinery', 'org-merge-governance',
      'decision-supersedes-preserves-outcome', 'owned-products-assets-update',
      'project-summary-evidence-record-and-idempotency', 'accountable-7-types-and-object-sets',
      'executive-overview-standard-vs-restricted', 'scenario-review-and-merge-closed-loop',
    ],
  }));
  }
} finally {
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  try {
    if (db) await db.query('DROP SCHEMA IF EXISTS ' + db.schema + ' CASCADE');
  } finally {
    try { await db?.close(); } finally { await rm(fixture, { recursive: true, force: true }); }
  }
}
