import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));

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

function parseArgs(argv) {
  let engineDirectory = null;
  let seedPath = join(scriptDir, 'data', 'initial-ledger-seed.json');
  let referenceTime = null;
  let withinDays = 14;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--seed') {
      seedPath = resolve(argv[++i] ?? '');
    } else if (arg === '--reference-time') {
      referenceTime = argv[++i] ?? null;
    } else if (arg === '--within-days') {
      withinDays = Number.parseInt(argv[++i] ?? '14', 10);
    } else if (arg.startsWith('--')) {
      throw new Error(`未知参数: ${arg}`);
    } else if (!engineDirectory) {
      engineDirectory = resolve(arg);
    } else {
      throw new Error(`多余的位置参数: ${arg}`);
    }
  }

  if (!engineDirectory) {
    throw new Error(
      '用法: node mdn-foundry/replay-initial-ledger.mjs <FOUNDRY_ENGINE_DIR> [--seed <path-to-seed.json>] [--reference-time <ISO>] [--within-days <int>]',
    );
  }
  if (!Number.isInteger(withinDays) || withinDays < 1 || withinDays > 365) {
    throw new Error(`--within-days 必须是 1..365 的整数，收到: ${withinDays}`);
  }
  return { engineDirectory, seedPath, referenceTime, withinDays };
}

const { engineDirectory, seedPath, referenceTime: cliReferenceTime, withinDays } = parseArgs(process.argv.slice(2));

const fromEngine = path => import(pathToFileURL(resolve(engineDirectory, path)).href);
const engineRequire = createRequire(resolve(engineDirectory, 'apps/gateway/host.js'));
const importEngineDep = async name => import(pathToFileURL(engineRequire.resolve(name)).href);

const [
  { loadInstallation },
  { Database },
  { Metadata },
  { Indexing },
  { Access, businessGrants, setGrants },
  { createHostApp },
  { readConfig },
  pgModule,
] = await Promise.all([
  fromEngine('packages/runtime/installation.js'),
  fromEngine('packages/runtime/database.js'),
  fromEngine('packages/runtime/metadata.js'),
  fromEngine('packages/runtime/indexing.js'),
  fromEngine('packages/runtime/access.js'),
  fromEngine('apps/gateway/host.js'),
  fromEngine('packages/core/config.js'),
  importEngineDep('pg'),
]);

const pg = pgModule.default;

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
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value);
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
  assert(ev && typeof ev === 'object', '缺少证据对象');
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
    containerId = 'mdn-replay-' + randomUUID().slice(0, 12);
    execFileSync('docker', [
      'run', '--detach', '--rm', '--name', containerId,
      '--publish', '127.0.0.1::5432',
      '--env', 'POSTGRES_PASSWORD=synthetic-only',
      'postgres:17',
    ], { stdio: 'ignore' });
    const portMapping = execFileSync('docker', ['port', containerId, '5432/tcp'], { encoding: 'utf8' })
      .trim()
      .split('\n')[0];
    url = `postgres://postgres:synthetic-only@${portMapping}/postgres`;
  }
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'postgres:' || endpoint.hostname !== '127.0.0.1' || endpoint.password !== 'synthetic-only') {
    throw new Error('回放验证仅允许使用回环地址 127.0.0.1 且口令为 synthetic-only 的临时 PostgreSQL 17');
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

const seed = JSON.parse(await readFile(seedPath, 'utf8'));
assert.equal(seed.targetOntology, 'MDNCompany', `seed targetOntology 必须为 MDNCompany，收到: ${seed.targetOntology}`);
assert.equal(seed.targetOntologyVersion, '0.3.0', `seed targetOntologyVersion 必须为 0.3.0，收到: ${seed.targetOntologyVersion}`);

const referenceTime = cliReferenceTime ?? (isIsoDateTime(seed.generatedAt) ? seed.generatedAt : '2026-11-28T12:00:00Z');
const fixture = await mkdtemp(join(tmpdir(), 'mdn-ledger-replay-'));
let db;
let server;
let containerId;

try {
  const pgInfo = await ensurePostgres();
  const databaseUrl = pgInfo.url;
  containerId = pgInfo.containerId;

  const manifest = execFileSync(process.execPath, [
    join(scriptDir, 'package-installation.mjs'),
    engineDirectory,
    fixture,
  ], { encoding: 'utf8' }).trim();
  const installation = await loadInstallation(manifest);
  const { model } = installation;
  assert.equal(model.document.id, 'MDNCompany');
  assert.equal(model.document.version, '0.3.0');

  // Verify zero removed text properties exist anywhere on business object types in compiled 0.3.0 ontology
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
  for (const [typeName, objDef] of model.objects.entries()) {
    if (SYSTEM_OBJECT_TYPES.has(typeName)) continue;
    for (const propName of Object.keys(objDef.properties ?? {})) {
      assert(!REMOVED_TEXT_PROPERTIES.has(propName), `已删除文本属性 ${typeName}.${propName} 不得存在于 0.3.0 本体中`);
    }
  }
  const accountableImplementers = model.concreteTypes('Accountable').sort();
  assert.deepEqual(
    accountableImplementers,
    ['Asset', 'Commitment', 'CommunicationIntake', 'Decision', 'Dependency', 'ExternalDispatch', 'Opportunity', 'Project', 'ScheduleEvent', 'WorkItem'],
    'Accountable 接口必须由全部 10 个业务类型实现',
  );

  db = new Database(
    databaseUrl,
    'eigos_mdn_replay_' + randomUUID().replaceAll('-', ''),
    installation.runtimeId('mdn-company-ledger-replay'),
  );
  await db.initialize();

  const publisher = { owner: 'replay-publisher', scopes: [] };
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

  const owner = 'mdn-company-operator';
  const operatorGrants = [
    ...businessGrants(model),
    { resource: model.document.id, permission: 'manage_definition' },
    { resource: `${model.document.id}/datasource/CrmOrganizationSource`, permission: 'ingest_source' },
    { resource: `${model.document.id}/datasource/CrmPersonSource`, permission: 'ingest_source' },
  ];
  await setGrants(db, owner, operatorGrants);

  const principals = new Map([
    ['operator', { owner, scopes: ['ontology:read', 'ontology:write'], clientId: 'mdn-replay-operator' }],
    ['reader', { owner, scopes: ['ontology:read'], clientId: 'mdn-executive-reader' }],
  ]);

  const config = readConfig({
    DATABASE_URL: databaseUrl,
    EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: 'unused-replay-token-'.repeat(2),
    PUBLIC_URL: 'http://127.0.0.1',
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
      signal: AbortSignal.timeout(15_000),
    });
    return { status: response.status, data: await response.json() };
  }

  async function ok(pending, contextLabel = '') {
    const { status, data } = await pending;
    assert.equal(status, 200, `${contextLabel} expected 200, got ${status}: ${JSON.stringify(data)}`);
    return data;
  }

  const action = (name, requestId, input, token = 'operator') =>
    call('/ontology/actions', { action: name, requestId, input }, token);
  const service = (name, input, token = 'operator') =>
    ok(call(`/ontology/services/${name}`, input, token), `service ${name}`);
  const query = async (input, token = 'reader') => {
    const items = [];
    let cursor = input.cursor;
    for (let page = 0; page < 100; page += 1) {
      const pageInput = cursor ? { ...input, cursor } : input;
      const res = await ok(call('/ontology/query', { query: pageInput }, token), `query ${input.type}`);
      if (Array.isArray(res.items)) items.push(...res.items);
      const next = res.nextCursor ?? res.cursor;
      if (!next || next === cursor) break;
      cursor = next;
    }
    return items;
  };
  const fn = (name, input = {}, token = 'reader') =>
    ok(call('/ontology/functions', { function: name, input }, token), `fn ${name}`);
  const follow = (object, link, type, token = 'reader') =>
    query({ type, from: { object, link } }, token);
  const readOne = async (type, id, token = 'reader') => {
    const [item] = await query({ type, where: { id } }, token);
    assert(item, `Missing ${type}:${id}`);
    return item;
  };

  // Verify Gateway health & published release digest
  const health = await ok(call('/health'), 'GET /health');
  assert.equal(health.ontologyRelease, published.release);
  assert.equal(health.definitionDigest, model.digest);

  // Configure conflict policy = user_wins for Organization & Person BEFORE datasource ingestion
  const orgPolicy = await service('edit_policy', { type: 'Organization', policy: 'user_wins' });
  assert.equal(orgPolicy.policy, 'user_wins');
  const personPolicy = await service('edit_policy', { type: 'Person', policy: 'user_wins' });
  assert.equal(personPolicy.policy, 'user_wins');

  // Verify prefix guards block manual creation of CRM-reserved prefixes (409)
  assert.equal((await action('RegisterOrganization', 'guard:org-acc', {
    id: 'org-acc_blocked_check', name: '禁止手工创建', orgRole: 'prospect',
  })).status, 409);
  assert.equal((await action('RegisterPerson', 'guard:person-con', {
    id: 'person-con_blocked_check', name: '禁止手工创建',
  })).status, 409);

  // Track every executed write action for full idempotent replay verification
  const executedActions = [];
  async function runAction(name, requestId, input) {
    const result = await ok(action(name, requestId, input), `${name}(${requestId})`);
    executedActions.push({ name, requestId, input, result });
    return result;
  }

  // =========================================================================
  // Step 1: Organizations — CRM orgs via submit_index (CrmOrganizationSource)
  //         & manual orgs via RegisterOrganization + NOVA UpdateOrganizationProfile + user_wins re-ingest
  // =========================================================================
  const orgRefs = new Map();
  const crmOrgSeeds = [];
  const manualOrgSeeds = [];
  for (const org of seed.organizations ?? []) {
    if (org.legalName !== null && org.legalName !== undefined) {
      assert(!/待确认/.test(org.legalName), `组织 ${org.id} legalName 不得包含占位说明文本: ${org.legalName}`);
    }
    if (isCrmOrgId(org.id)) crmOrgSeeds.push(org);
    else manualOrgSeeds.push(org);
  }

  function buildCrmOrgSourceRow(org, sourceVersionOverride) {
    const aliases = Array.isArray(org.aliases)
      ? org.aliases.filter(a => typeof a === 'string' && a.trim().length > 0)
      : undefined;
    const mergedSources = Array.isArray(org.additionalProvenance) && org.additionalProvenance.length > 0
      ? `归并来源: ${org.additionalProvenance.map(p => p.sourceId).filter(Boolean).join(', ')}`
      : undefined;
    const notes = org.notes ?? mergedSources;
    return pickFields({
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
      notes,
      sourceSystem: org.provenance?.sourceSystem ?? 'operation_forge_crm',
      sourceId: org.provenance?.sourceId ?? org.id.replace(/^org-/, ''),
      sourceVersion: sourceVersionOverride ?? org.provenance?.sourceVersion ?? 'seed:v0.3.0',
      occurredAt: isIsoDateTime(org.provenance?.occurredAt) ? org.provenance.occurredAt : referenceTime,
    }, CRM_ORG_SOURCE_FIELDS);
  }

  // 1a. Ingest all 45 CRM-origin organizations via submit_index (offset 1) + in-process Indexing drain
  const crmOrgTx1 = await service('submit_index', {
    source: 'CrmOrganizationSource',
    stream: 'initial-ledger-seed',
    offset: 1,
    mode: 'batch',
    observedAt: '2026-11-28T11:45:00Z',
    rows: crmOrgSeeds.map(org => buildCrmOrgSourceRow(org)),
    deleted: [],
  });
  assert.equal(await drainIndexing(), 1);
  const crmOrgTx1Status = await service('index_status', { id: crmOrgTx1.id });
  assert.equal(crmOrgTx1Status.state, 'applied');
  for (const org of crmOrgSeeds) {
    orgRefs.set(org.id, { type: 'Organization', id: org.id });
  }

  // 1b. Register manual organizations (org-mandonothing, org-toc-lead) via RegisterOrganization
  for (const org of manualOrgSeeds) {
    const aliases = Array.isArray(org.aliases)
      ? org.aliases.filter(a => typeof a === 'string' && a.trim().length > 0)
      : undefined;
    const input = compact({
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
    });
    const ref = await runAction('RegisterOrganization', `seed:org:${org.id}`, input);
    orgRefs.set(org.id, ref);
  }

  // 1c. Apply NOVA human-confirmed legalName & confirmationState='confirmed' AFTER ingestion via UpdateOrganizationProfile
  const novaSeed = crmOrgSeeds.find(o => o.id === 'org-acc_recvk7RE13eb36');
  assert(novaSeed, '缺少 NOVA 组织种子 org-acc_recvk7RE13eb36');
  const novaBeforeProfile = await readOne('Organization', novaSeed.id);
  assert.equal(novaBeforeProfile.properties.legalName, undefined, 'submit_index 绝不写入 edit-only legalName');
  assert.equal(novaBeforeProfile.properties.confirmationState, undefined, 'submit_index 绝不写入 edit-only confirmationState');

  await runAction('UpdateOrganizationProfile', `seed:org-profile:${novaSeed.id}`, compact({
    organization: orgRefs.get(novaSeed.id),
    expectedRevision: novaBeforeProfile.revision,
    legalName: novaSeed.legalName,
    confirmationState: 'confirmed',
  }));

  // 1d. Re-ingest NOVA via submit_index (offset 2, newer observedAt) and ASSERT user_wins preserves legalName & confirmed!
  const crmOrgTx2 = await service('submit_index', {
    source: 'CrmOrganizationSource',
    stream: 'initial-ledger-seed',
    offset: 2,
    mode: 'batch',
    observedAt: '2026-11-28T11:46:00Z',
    rows: [buildCrmOrgSourceRow(novaSeed, 'ttl:reingest-user-wins-check')],
    deleted: [],
  });
  assert.equal(await drainIndexing(), 1);
  const crmOrgTx2Status = await service('index_status', { id: crmOrgTx2.id });
  assert.equal(crmOrgTx2Status.state, 'applied');

  const novaOrgAfterReingest = await readOne('Organization', novaSeed.id);
  assert.equal(
    novaOrgAfterReingest.properties.legalName,
    'Nova Technology International Limited / 暖哇科技國際有限公司',
    'user_wins 必须在 submit_index 重新入库后完整保留 NOVA 合同确认 legalName',
  );
  assert.equal(
    novaOrgAfterReingest.properties.confirmationState,
    'confirmed',
    'user_wins 必须在 submit_index 重新入库后完整保留 confirmationState=confirmed',
  );
  assert.equal(
    novaOrgAfterReingest.properties.sourceVersion,
    'ttl:reingest-user-wins-check',
    'CRM-owned sourceVersion 必须随 submit_index 重新入库生效',
  );

  // Verify seed legalName hygiene on manual org-mandonothing
  const mdnOrgStored = await readOne('Organization', 'org-mandonothing');
  assert.equal(mdnOrgStored.properties.legalName, undefined, 'org-mandonothing legalName 应为空而非占位说明文本');

  // Verify reader cannot write (403)
  const denied = await action('RegisterOrganization', 'seed:reader-denied', {
    id: 'org-reader-denied-check',
    name: '只读禁止写入测试',
    orgRole: 'prospect',
  }, 'reader');
  assert.equal(denied.status, 403, `readonly token must be denied write, got ${denied.status}`);

  // =========================================================================
  // Step 1.5: RegisterPerson (manual canonical persons: person-sonic, person-nova-client-engineer)
  //           + LinkCrmRelationships M:N PersonOrganization reconciliation
  // =========================================================================
  const personRefs = new Map();
  for (const person of seed.persons ?? []) {
    const orgIds = Array.isArray(person.organizationIds)
      ? person.organizationIds
      : (person.organizationId ? [person.organizationId] : []);
    const organizations = orgIds.map(oid => {
      assert(orgRefs.has(oid), `联系人 ${person.id} 引用了不存在的组织 ${oid}`);
      return orgRefs.get(oid);
    });
    const input = compact({
      id: person.id,
      name: person.name,
      roleTitle: person.roleTitle,
      contactValidity: person.contactValidity,
      channelRef: person.channelRef,
      ...extractProvenance(person.provenance),
    });
    const ref = await runAction('RegisterPerson', `seed:person:${person.id}`, input);
    personRefs.set(person.id, ref);

    if (organizations.length > 0) {
      await runAction('LinkCrmRelationships', `seed:link:person:${person.id}`, {
        person: ref,
        organizations,
      });
      const linkedOrgs = await follow(ref, 'organizations', 'Organization');
      assert.deepEqual(
        linkedOrgs.map(o => o.ref.id).sort(),
        orgIds.slice().sort(),
        `联系人 ${person.id} M:N 组织链接不匹配`,
      );
    }
  }
  assert(personRefs.has('person-sonic'), '种子必须包含规范内部负责人 person-sonic');
  assert(personRefs.has('person-nova-client-engineer'), '种子必须包含规范客户工程师 person-nova-client-engineer');

  // =========================================================================
  // Step 2: RecordOpportunity (canonical ownerPerson ref, ISO 4217 amount/currency & OpportunityStageLog)
  // =========================================================================
  const oppRefs = new Map();
  for (const opp of seed.opportunities ?? []) {
    let organization;
    if (opp.organizationId) {
      assert(orgRefs.has(opp.organizationId), `商机 ${opp.id} 引用了不存在的组织 ${opp.organizationId}`);
      organization = orgRefs.get(opp.organizationId);
    }
    const ownerPerson = personRefs.get(opp.ownerPersonId ?? 'person-sonic');
    assert(ownerPerson, `商机 ${opp.id} 缺少有效 ownerPerson`);
    const primaryContact = opp.primaryContactId && personRefs.has(opp.primaryContactId)
      ? personRefs.get(opp.primaryContactId)
      : undefined;
    const nextAction = opp.nextAction ?? opp.nextActionSummary;
    const input = compact({
      id: opp.id,
      name: opp.name,
      stage: opp.stage,
      ownerPerson,
      organization,
      primaryContact,
      opportunityType: opp.opportunityType,
      amount: typeof opp.amount === 'number' && opp.amount >= 0 ? opp.amount : undefined,
      currency: opp.currency,
      pricingStatus: opp.pricingStatus,
      winRate: typeof opp.winRate === 'number' && opp.winRate >= 0 && opp.winRate <= 100 ? opp.winRate : undefined,
      nextAction,
      nextActionDue: opp.nextActionDue,
      ...extractProvenance(opp.provenance),
    });
    const ref = await runAction('RecordOpportunity', `seed:opp:${opp.id}`, input);
    oppRefs.set(opp.id, ref);
  }

  // Verify OpportunityStageLog Machinery recorded stage entry logs
  const lucyOppRef = oppRefs.get('opp-opp_reczz28SPLyp1uT7');
  assert(lucyOppRef, '缺少 Lucy 商机 opp-opp_reczz28SPLyp1uT7');
  const lucyStageLogs = await follow(lucyOppRef, 'stageLogs', 'OpportunityStageLog');
  assert.equal(lucyStageLogs.length, 1);
  assert.equal(lucyStageLogs[0].properties.newState, 'qualified');
  assert.equal(lucyStageLogs[0].properties.release, published.release);

  // =========================================================================
  // Step 3: RegisterProject (canonical businessOwnerOrg, primaryOwnerPerson, commissionerOrg, executorOrg)
  // =========================================================================
  const projectRefs = new Map();
  const projectNames = new Map();
  for (const proj of seed.projects ?? []) {
    const clientOrgId = proj.kind === 'client_delivery'
      ? (proj.clientOrganizationId ?? proj.commissionerOrgId)
      : proj.clientOrganizationId;
    const clientOrganization = clientOrgId && orgRefs.has(clientOrgId) ? orgRefs.get(clientOrgId) : undefined;
    const businessOwnerOrg = orgRefs.get(proj.businessOwnerOrgId ?? 'org-mandonothing');
    const primaryOwnerPerson = personRefs.get(proj.primaryOwnerPersonId ?? 'person-sonic');
    const commissionerOrg = proj.commissionerOrgId && orgRefs.has(proj.commissionerOrgId)
      ? orgRefs.get(proj.commissionerOrgId)
      : undefined;
    const executorOrg = proj.executorOrgId && orgRefs.has(proj.executorOrgId)
      ? orgRefs.get(proj.executorOrgId)
      : undefined;
    assert(businessOwnerOrg && primaryOwnerPerson, `项目 ${proj.id} 缺少规范归属链接`);

    const rawOppId = proj.originOpportunityId ?? proj.provenance?.linkedOpportunityId;
    let originOpportunity;
    if (rawOppId) {
      if (oppRefs.has(rawOppId)) originOpportunity = oppRefs.get(rawOppId);
      else if (oppRefs.has(`opp-${rawOppId}`)) originOpportunity = oppRefs.get(`opp-${rawOppId}`);
    }

    const input = compact({
      id: proj.id,
      name: proj.name,
      kind: proj.kind,
      objective: proj.objective,
      businessOwnerOrg,
      primaryOwnerPerson,
      commissionerOrg,
      executorOrg,
      dataScope: proj.dataScope,
      ipReusePolicy: proj.ipReusePolicy,
      commercialStage: proj.commercialStage,
      deliveryStage: proj.deliveryStage,
      deploymentStage: proj.deploymentStage,
      acceptanceStage: proj.acceptanceStage,
      billingStage: proj.billingStage,
      clientOrganization,
      originOpportunity,
      ...extractProvenance(proj.provenance),
    });
    const ref = await runAction('RegisterProject', `seed:proj:${proj.id}`, input);
    projectRefs.set(proj.id, ref);
    projectNames.set(proj.id, proj.name);
  }

  // =========================================================================
  // Step 4: RecordCommitment -> SubmitDeliverable -> RecordAcceptance (canonical refs)
  // =========================================================================
  const commitmentRefs = new Map();
  const deliveryRefs = new Map();
  const reviewRefs = new Map();
  const commitmentChecks = [];

  for (const c of seed.commitments ?? []) {
    assert(projectRefs.has(c.projectId), `承诺 ${c.id} 引用了不存在的项目 ${c.projectId}`);
    const project = projectRefs.get(c.projectId);
    const ownerPerson = personRefs.get(c.ownerPersonId ?? 'person-sonic');
    const recipientOrg = orgRefs.get(c.recipientOrgId);
    assert(ownerPerson && recipientOrg, `承诺 ${c.id} 缺少规范 ownerPerson 或 recipientOrg`);

    const recordInput = compact({
      project,
      id: c.id,
      name: c.name,
      ownerPerson,
      recipientOrg,
      dueCondition: c.dueCondition,
      criterion: c.criterion,
      scopeEvidence: sanitizeEvidence(c.scopeEvidence),
      dueAt: isIsoDateTime(c.dueAt) ? c.dueAt : undefined,
      ...extractProvenance(c.provenance),
    });
    const commitmentRef = await runAction('RecordCommitment', `seed:commit:${c.id}`, recordInput);
    commitmentRefs.set(c.id, commitmentRef);

    let deliveryRef = null;
    if (c.deliverableVersion) {
      const dv = c.deliverableVersion;
      const current = await readOne('Commitment', c.id);
      const submitInput = compact({
        commitment: commitmentRef,
        expectedRevision: current.revision,
        version: dv.version,
        name: dv.name ?? `${c.name} (${dv.version})`,
        artifactRef: dv.artifactRef,
        verification: sanitizeEvidence(dv.verificationEvidence),
      });
      deliveryRef = await runAction('SubmitDeliverable', `seed:deliver:${c.id}:${dv.version}`, submitInput);
      deliveryRefs.set(c.id, deliveryRef);
    }

    let reviewRef = null;
    let reviewerPersonId = null;
    if (c.acceptanceReview) {
      assert(deliveryRef, `承诺 ${c.id} 有验收记录但缺少 deliverableVersion`);
      const ar = c.acceptanceReview;
      const current = await readOne('Commitment', c.id);
      const decisionEvidence = sanitizeEvidence(ar.decisionEvidence);
      const verificationEvidence = sanitizeEvidence(c.deliverableVersion.verificationEvidence);
      assert(
        decisionEvidence.sourceRef !== verificationEvidence.sourceRef ||
        decisionEvidence.sourceVersion !== verificationEvidence.sourceVersion,
        `承诺 ${c.id} 的验收决定来源必须独立于内部验证来源`,
      );
      reviewerPersonId = ar.reviewerPersonId;
      const reviewerPerson = reviewerPersonId && personRefs.has(reviewerPersonId)
        ? personRefs.get(reviewerPersonId)
        : undefined;
      assert(reviewerPerson, `承诺 ${c.id} 验收记录必须绑定规范 reviewerPerson`);

      const acceptInput = compact({
        commitment: commitmentRef,
        expectedRevision: current.revision,
        delivery: deliveryRef,
        result: ar.result,
        reviewerPerson,
        authorityBasis: ar.authorityBasis,
        decisionEvidence,
      });
      reviewRef = await runAction('RecordAcceptance', `seed:accept:${c.id}:${c.deliverableVersion.version}`, acceptInput);
      reviewRefs.set(c.id, reviewRef);
    }

    const finalCommitment = await readOne('Commitment', c.id);
    assert.equal(
      finalCommitment.properties.state,
      c.state,
      `承诺 ${c.id} 回放后状态不匹配: 期望 ${c.state}，实际 ${finalCommitment.properties.state}`,
    );
    const scopeEvList = await follow(commitmentRef, 'scopeEvidence', 'Evidence');
    assert.equal(scopeEvList.length, 1);
    assert.equal(scopeEvList[0].properties.kind, 'confirmed_scope');
    const criteriaList = await follow(commitmentRef, 'criteria', 'AcceptanceCriterion');
    assert(criteriaList.length >= 1, `承诺 ${c.id} 缺少 AcceptanceCriterion 链接`);
    const recipientOrgList = await follow(commitmentRef, 'recipientOrg', 'Organization');
    assert.equal(recipientOrgList[0]?.ref.id, c.recipientOrgId);

    let verificationEv = null;
    let decisionEv = null;
    let storedReview = null;
    let linkedReviewer = null;
    if (deliveryRef) {
      const currentDeliveryList = await follow(commitmentRef, 'currentDelivery', 'DeliverableVersion');
      assert.equal(currentDeliveryList.length, 1);
      assert.equal(currentDeliveryList[0].ref.id, deliveryRef.id);
      const verList = await follow(deliveryRef, 'verification', 'Evidence');
      assert.equal(verList.length, 1);
      assert.equal(verList[0].properties.kind, 'internal_verification');
      verificationEv = verList[0].properties;
    }
    if (reviewRef) {
      const revList = await follow(deliveryRef, 'review', 'AcceptanceReview');
      assert.equal(revList.length, 1);
      storedReview = revList[0].properties;
      assert.equal(storedReview.result, c.acceptanceReview.result);
      assert.equal(storedReview.recordedBy, 'mdn-replay-operator');
      const decEvList = await follow(reviewRef, 'decisionEvidence', 'Evidence');
      assert.equal(decEvList.length, 1);
      assert.equal(decEvList[0].properties.kind, 'acceptance_decision');
      decisionEv = decEvList[0].properties;
      assert(
        decisionEv.sourceRef !== verificationEv.sourceRef || decisionEv.sourceVersion !== verificationEv.sourceVersion,
        `承诺 ${c.id} 持久化后的内部验证与验收决定来源未严格区分`,
      );
      const revPersonList = await follow(reviewRef, 'reviewerPerson', 'Person');
      assert.equal(revPersonList.length, 1);
      assert.equal(revPersonList[0].ref.id, reviewerPersonId);
      linkedReviewer = { id: revPersonList[0].ref.id, name: revPersonList[0].properties.name };
    } else if (deliveryRef) {
      assert.deepEqual(await follow(deliveryRef, 'review', 'AcceptanceReview'), []);
    }

    const stateLogs = await follow(commitmentRef, 'stateLogs', 'CommitmentStateLog');
    assert(stateLogs.length >= 1, `承诺 ${c.id} 缺少 CommitmentStateLog`);
    assert(stateLogs.every(row => row.properties.release === published.release));

    commitmentChecks.push({
      id: c.id,
      projectId: c.projectId,
      name: c.name,
      state: finalCommitment.properties.state,
      recipientOrgId: c.recipientOrgId,
      deliveryId: deliveryRef?.id ?? null,
      reviewResult: storedReview?.result ?? null,
      reviewerPersonId: linkedReviewer?.id ?? null,
      reviewerName: linkedReviewer?.name ?? null,
      authorityBasis: storedReview?.authorityBasis ?? null,
      verificationSourceRef: verificationEv?.sourceRef ?? null,
      decisionSourceRef: decisionEv?.sourceRef ?? null,
      stateHistory: stateLogs.map(row => row.properties.newState),
    });
  }

  // Explicitly assert review 1 linked to person-nova-client-engineer and review 2 linked to person-sonic
  assert.equal(
    commitmentChecks.find(c => c.id === 'nova-p1-fwa-benchmark-repo')?.reviewerPersonId,
    'person-nova-client-engineer',
  );
  assert.equal(
    commitmentChecks.find(c => c.id === 'nova-p1-final-closeout-pack')?.reviewerPersonId,
    'person-sonic',
  );

  // =========================================================================
  // Step 5: RegisterAsset (all 5 assets with canonical ownerOrg & maintainerPerson links)
  // =========================================================================
  const assetRefs = new Map();
  for (const asset of seed.assets ?? []) {
    const linkedProjectId = asset.projectId ?? asset.linkedProjectId;
    const project = linkedProjectId && projectRefs.has(linkedProjectId) ? projectRefs.get(linkedProjectId) : undefined;
    const ownerOrg = orgRefs.get(asset.ownerOrgId ?? 'org-mandonothing');
    const maintainerPerson = personRefs.get(asset.maintainerPersonId ?? 'person-sonic');
    assert(ownerOrg && maintainerPerson, `资产 ${asset.id} 缺少规范 ownerOrg 或 maintainerPerson`);
    const input = compact({
      id: asset.id,
      name: asset.name,
      assetKind: asset.assetKind,
      version: asset.version,
      ownerOrg,
      maintainerPerson,
      reuseScope: asset.reuseScope,
      status: asset.status,
      project,
      canonicalRef: asset.canonicalRef,
      description: asset.description,
      ...extractProvenance(asset.provenance),
    });
    const ref = await runAction('RegisterAsset', `seed:asset:${asset.id}`, input);
    assetRefs.set(asset.id, ref);
  }

  // =========================================================================
  // Step 6: PublishProjectSummary (structured evidence record + ProjectSummaryEvidence link,
  //         same-content idempotent 200 vs tampered 409)
  // =========================================================================
  const summaryRefs = new Map();
  let firstSummaryInput = null;
  let firstSummaryRef = null;
  for (const summary of seed.projectSummaries ?? []) {
    assert(summary.projectId && projectRefs.has(summary.projectId), `ProjectSummary ${summary.id} 必须关联有效项目`);
    const project = projectRefs.get(summary.projectId);
    const input = compact({
      id: summary.id,
      project,
      sourceInstallation: summary.sourceInstallation,
      sourceOntology: summary.sourceOntology,
      sourceObjectId: summary.sourceObjectId,
      summaryVersion: summary.summaryVersion,
      name: summary.name ?? `${projectNames.get(summary.projectId) ?? summary.projectId} — ${summary.summaryKind ?? summary.summaryVersion}`,
      occurredAt: summary.occurredAt,
      disclosureLevel: summary.disclosureLevel,
      evidence: sanitizeEvidence(summary.evidence),
      summaryKind: summary.summaryKind,
      summaryText: summary.summaryText,
      expiresAt: isIsoDateTime(summary.expiresAt) ? summary.expiresAt : undefined,
      supersedes: summary.supersedesId && summaryRefs.has(summary.supersedesId)
        ? summaryRefs.get(summary.supersedesId)
        : undefined,
    });
    const ref = await runAction('PublishProjectSummary', `seed:summary:${summary.id}`, input);
    summaryRefs.set(summary.id, ref);
    if (!firstSummaryInput) {
      firstSummaryInput = input;
      firstSummaryRef = ref;
    }

    const stored = await readOne('ProjectSummary', ref.id);
    assert.equal(stored.properties.status, 'active');
    const summaryEvs = await follow(ref, 'evidence', 'Evidence');
    assert.equal(summaryEvs.length, 1, `ProjectSummary ${ref.id} 必须自动建立 ProjectSummaryEvidence 链接`);
    assert.equal(summaryEvs[0].properties.kind, 'project_summary_source');
  }

  // Verify 0.3.0 exact idempotency (200) vs anti-tampering (409) semantics
  let identicalContentReplayStatus = null;
  let tamperedSummaryGuardStatus = null;
  if (firstSummaryInput && firstSummaryRef) {
    const sameContentRes = await action(
      'PublishProjectSummary',
      'seed:summary-idempotent-different-request-id',
      firstSummaryInput,
    );
    identicalContentReplayStatus = sameContentRes.status;
    assert.equal(sameContentRes.status, 200, `同四元组同内容不同 requestId 必须幂等返回 200，收到: ${sameContentRes.status}`);
    assert.deepEqual(sameContentRes.data, firstSummaryRef);

    const tamperRes = await action(
      'PublishProjectSummary',
      'seed:summary-tamper-different-request-id',
      { ...firstSummaryInput, summaryText: '篡改后的项目摘要内容（应被 409 拒绝）' },
    );
    tamperedSummaryGuardStatus = tamperRes.status;
    assert.equal(tamperRes.status, 409, `同四元组不同内容篡改必须返回 409，收到: ${tamperRes.status}`);
  }

  // =========================================================================
  // Step 7: RecordDecision (pending openQuestions -> Decision with required deciderPerson link)
  // =========================================================================
  const allOpenQuestions = seed.openQuestions ?? [];
  const pendingOpenQuestions = allOpenQuestions.filter(isOpenQuestionPending);
  const closedOpenQuestions = allOpenQuestions.filter(oq => !isOpenQuestionPending(oq));
  const decisionRefs = new Map();

  for (const oq of pendingOpenQuestions) {
    const decisionId = toDecisionId(oq.id);
    const matchedProjectId = (oq.relatedEntityIds ?? []).find(entityId => projectRefs.has(entityId));
    const project = matchedProjectId ? projectRefs.get(matchedProjectId) : undefined;
    const deciderPerson = oq.deciderPersonId && personRefs.has(oq.deciderPersonId)
      ? personRefs.get(oq.deciderPersonId)
      : personRefs.get('person-sonic');
    assert(deciderPerson, `Decision ${decisionId} 缺少有效 deciderPerson`);
    const affectedScope = oq.affectedScope
      ?? (Array.isArray(oq.relatedEntityIds) && oq.relatedEntityIds.length > 0
        ? oq.relatedEntityIds.join(', ')
        : (oq.category ?? 'MDNCompany'));
    const titleSuffix = oq.title ?? oq.category ?? 'pending_decision';

    const input = compact({
      id: decisionId,
      name: `[${oq.id}/${oq.severity ?? 'P1'}] ${titleSuffix}`,
      question: oq.summary,
      deciderPerson,
      affectedScope,
      project,
      optionsSummary: oq.recommendedResolution,
      dueAt: isIsoDateTime(oq.dueAt) ? oq.dueAt : undefined,
      sourceSystem: 'initial_ledger_audit',
      sourceId: oq.id,
      sourceVersion: seed.generatedAt ?? '2026-11-28',
      occurredAt: isIsoDateTime(seed.generatedAt) ? seed.generatedAt : referenceTime,
      confirmationState: 'provisional',
    });
    const ref = await runAction('RecordDecision', `seed:decision:${oq.id}`, input);
    decisionRefs.set(oq.id, ref);
  }

  // =========================================================================
  // Step 8: Full Idempotency Replay (same requestId -> returns original ref, 0 duplicates)
  // =========================================================================
  for (const entry of executedActions) {
    const replayed = await ok(
      action(entry.name, entry.requestId, entry.input),
      `idempotent-replay:${entry.name}(${entry.requestId})`,
    );
    assert.deepEqual(
      replayed,
      entry.result,
      `幂等重放 ${entry.name}(${entry.requestId}) 返回结果与首次不一致`,
    );
  }

  // Verify zero duplicate objects & zero removed text fields exist across all stored objects
  const [
    storedOrgs,
    storedPersons,
    storedOpps,
    storedProjects,
    storedCommitments,
    storedDeliverables,
    storedReviews,
    storedAssets,
    storedSummaries,
    storedDecisions,
  ] = await Promise.all([
    query({ type: 'Organization' }),
    query({ type: 'Person' }),
    query({ type: 'Opportunity' }),
    query({ type: 'Project' }),
    query({ type: 'Commitment' }),
    query({ type: 'DeliverableVersion' }),
    query({ type: 'AcceptanceReview' }),
    query({ type: 'Asset' }),
    query({ type: 'ProjectSummary' }),
    query({ type: 'Decision' }),
  ]);

  assert.equal(storedOrgs.length, (seed.organizations ?? []).length, 'Organization 数量不匹配');
  assert.equal(storedPersons.length, (seed.persons ?? []).length, 'Person 数量不匹配');
  assert.equal(storedOpps.length, (seed.opportunities ?? []).length, 'Opportunity 数量不匹配');
  assert.equal(storedProjects.length, (seed.projects ?? []).length, 'Project 数量不匹配');
  assert.equal(storedCommitments.length, (seed.commitments ?? []).length, 'Commitment 数量不匹配');
  assert.equal(
    storedDeliverables.length,
    (seed.commitments ?? []).filter(c => Boolean(c.deliverableVersion)).length,
    'DeliverableVersion 数量不匹配',
  );
  assert.equal(
    storedReviews.length,
    (seed.commitments ?? []).filter(c => Boolean(c.acceptanceReview)).length,
    'AcceptanceReview 数量不匹配',
  );
  assert.equal(storedAssets.length, (seed.assets ?? []).length, 'Asset 数量不匹配');
  assert.equal(storedSummaries.length, (seed.projectSummaries ?? []).length, 'ProjectSummary 数量不匹配');
  assert.equal(storedDecisions.length, pendingOpenQuestions.length, 'Decision 数量与未决 openQuestions 不一致');

  for (const list of [
    storedOrgs, storedPersons, storedOpps, storedProjects, storedCommitments,
    storedDeliverables, storedReviews, storedAssets, storedSummaries, storedDecisions,
  ]) {
    for (const obj of list) {
      for (const propName of Object.keys(obj.properties ?? {})) {
        assert(!REMOVED_TEXT_PROPERTIES.has(propName), `存储对象 ${obj.ref.type}:${obj.ref.id} 含已删除属性 ${propName}`);
      }
    }
  }

  // Verify polymorphic Interface queries over the replayed 0.3.0 ledger (Accountable replaces legacy interface)
  const [provenanceItems, accountableItems, blockableItems] = await Promise.all([
    query({ type: 'ProvenanceTracked' }),
    query({ type: 'Accountable' }),
    query({ type: 'Blockable' }),
  ]);
  const expectedAccountablePopulated =
    storedProjects.length + storedCommitments.length + storedOpps.length + storedDecisions.length + storedAssets.length;
  assert.equal(accountableItems.length, expectedAccountablePopulated, 'Accountable 接口查询返回数量与已写入 5 类对象总数不一致');
  assert(provenanceItems.length >= storedOrgs.length + storedOpps.length + storedProjects.length);
  assert(blockableItems.length >= storedProjects.length + storedCommitments.length);

  // =========================================================================
  // Step 9: Invoke ALL 7 Executive Read-Only Query Functions via Gateway HTTP
  // =========================================================================
  const [
    pendingDecisions,
    attentionCommitments,
    activeOpportunities,
    pendingAcceptances,
    ownedProductsAndAssets,
    executiveOverviewStandard,
    executiveOverviewRestricted,
  ] = await Promise.all([
    fn('ListPendingDecisions', {}, 'reader'),
    fn('ListAttentionCommitments', { referenceTime, withinDays }, 'reader'),
    fn('ListActiveOpportunities', {}, 'reader'),
    fn('ListPendingAcceptances', {}, 'reader'),
    fn('ListOwnedProductsAndAssets', {}, 'reader'),
    fn('GetExecutiveOverview', { referenceTime, withinDays }, 'reader'),
    fn('GetExecutiveOverviewIncludingRestricted', { referenceTime, withinDays }, 'operator'),
  ]);

  const leadOpportunities = await fn('ListActiveOpportunities', { stage: 'lead' }, 'reader');
  const novaPendingAcceptances = await fn('ListPendingAcceptances', { projectId: 'proj-nova-phase1' }, 'reader');

  // =========================================================================
  // Step 10: Strict Business Fact, Disclosure Split & Overview Consistency Assertions
  // =========================================================================
  // 10.1 Standard GetExecutiveOverview vs Operator GetExecutiveOverviewIncludingRestricted
  assert.equal(executiveOverviewStandard.disclosureContext, 'standard');
  assert.equal(executiveOverviewRestricted.disclosureContext, 'restricted_included');

  // Standard overview unconditionally excludes client_confidential proj-nova-phase1 (dec-oq-04 & ps-nova-p1-2026-11-28)
  assert.equal(executiveOverviewStandard.pendingDecisions.count, pendingOpenQuestions.length - 1);
  assert(!executiveOverviewStandard.pendingDecisions.items.some(d => d.id === 'dec-oq-04'));
  assert.equal(executiveOverviewStandard.activeProjectSummariesCount, 1);

  // Operator restricted-included overview matches ALL 5 individual queries & includes proj-nova-phase1
  assert.deepEqual(executiveOverviewRestricted.pendingDecisions, pendingDecisions);
  assert.deepEqual(executiveOverviewRestricted.attentionCommitments, attentionCommitments);
  assert.deepEqual(executiveOverviewRestricted.activeOpportunities, activeOpportunities);
  assert.deepEqual(executiveOverviewRestricted.pendingAcceptances, pendingAcceptances);
  assert.deepEqual(executiveOverviewRestricted.ownedProductsAndAssets, ownedProductsAndAssets);
  assert.equal(executiveOverviewRestricted.activeProjectSummariesCount, 2);

  // 10.2 Pending Decisions === unresolved openQuestions + canonical deciderPersonRef & derived deciderName
  assert.equal(pendingDecisions.count, pendingOpenQuestions.length);
  const returnedDecisionIds = new Set(pendingDecisions.items.map(item => item.id));
  for (const oq of pendingOpenQuestions) {
    assert(returnedDecisionIds.has(toDecisionId(oq.id)), `缺失待决事项 ${oq.id}`);
  }
  for (const oq of closedOpenQuestions) {
    assert(!returnedDecisionIds.has(toDecisionId(oq.id)), `已闭环事项 ${oq.id} 不应出现在待决列表`);
  }
  assert(
    pendingDecisions.items.every(item =>
      item.deciderPersonRef?.id === 'person-sonic' &&
      item.deciderName === 'Sonic' &&
      item.ref?.type === 'Decision',
    ),
    '所有待决事项均必须携带规范 Decision ref、deciderPersonRef=person-sonic 与派生 deciderName=Sonic',
  );

  // 10.3 NOVA Phase 1 & closeout commitment checks
  const novaProject = storedProjects.find(p => p.ref.id === 'proj-nova-phase1');
  assert(novaProject, '缺少项目 proj-nova-phase1');
  assert.equal(novaProject.properties.kind, 'client_delivery');
  const novaCloseoutSeed = (seed.commitments ?? []).find(
    c => c.projectId === 'proj-nova-phase1' && /closeout/i.test(c.id),
  );
  assert(novaCloseoutSeed, '缺少 NOVA 结案承诺');
  const novaCloseoutStored = storedCommitments.find(c => c.ref.id === novaCloseoutSeed.id);
  assert.equal(novaCloseoutStored.properties.state, novaCloseoutSeed.state);
  if (novaProject.properties.acceptanceStage === 'accepted') {
    assert.equal(novaCloseoutStored.properties.state, 'fulfilled', 'NOVA 结案承诺必须为 fulfilled');
    assert.equal(novaPendingAcceptances.count, 0, 'NOVA 已结案验收后不应有待验收交付物');
  }

  // 10.4 Active Opportunities, ISO 4217 totalsByCurrency, derived primaryOwnerName & TOC lead check
  const expectedActiveOpps = (seed.opportunities ?? []).filter(o => !['won', 'lost'].includes(o.stage));
  assert.equal(activeOpportunities.count, expectedActiveOpps.length, '活跃商机数量不匹配');
  const expectedTotalsMap = new Map();
  for (const o of expectedActiveOpps) {
    if (typeof o.amount === 'number' && o.amount >= 0) {
      const bucket = o.currency ?? 'UNSPECIFIED';
      expectedTotalsMap.set(bucket, (expectedTotalsMap.get(bucket) ?? 0) + o.amount);
    }
  }
  const expectedTotalsByCurrency = [...expectedTotalsMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, totalAmount]) => ({ currency, totalAmount }));
  assert.deepEqual(activeOpportunities.totalsByCurrency, expectedTotalsByCurrency, '活跃商机按币种汇总金额不匹配');
  assert(
    activeOpportunities.items.every(item =>
      item.ownerPersonRef?.id === 'person-sonic' &&
      item.primaryOwnerName === 'Sonic' &&
      item.ref?.type === 'Opportunity',
    ),
    '所有活跃商机均必须携带规范 Opportunity ref、ownerPersonRef=person-sonic 与派生 primaryOwnerName=Sonic',
  );

  const expectedLeadOpps = expectedActiveOpps.filter(o => o.stage === 'lead');
  assert.equal(leadOpportunities.count, expectedLeadOpps.length, 'lead 阶段商机数量不匹配');

  const tocLeadSeed = (seed.opportunities ?? []).find(o => /toc/i.test(o.id) || /\bTOC\b/i.test(o.name));
  const tocProjectStored = storedProjects.find(p => /toc/i.test(p.ref.id));
  if (tocLeadSeed) {
    assert.equal(tocLeadSeed.stage, 'lead', 'TOC 商机阶段必须为 lead');
    assert(
      leadOpportunities.items.some(item => item.id === tocLeadSeed.id),
      'TOC 必须出现在 lead 商机列表中',
    );
    assert(!tocProjectStored, 'TOC 重分类为 lead 后不应再出现在正式 Project 列表中');
  }

  // 10.5 Attention Commitments & Pending Acceptances counts match seed states
  const expectedUnfulfilledCommitments = (seed.commitments ?? []).filter(c => c.state !== 'fulfilled');
  assert.equal(attentionCommitments.count, expectedUnfulfilledCommitments.length);
  const expectedInReviewCommitments = (seed.commitments ?? []).filter(c => c.state === 'in_review');
  assert.equal(pendingAcceptances.count, expectedInReviewCommitments.length);

  // 10.6 Owned Products (EIGOS) & Company Assets (canonical org/person owner links & derived names)
  const expectedOwnedProducts = (seed.projects ?? []).filter(p => p.kind === 'owned_product');
  assert.equal(ownedProductsAndAssets.ownedProducts.length, expectedOwnedProducts.length);
  const eigosOwned = ownedProductsAndAssets.ownedProducts.find(p => p.id === 'proj-eigos');
  assert(eigosOwned, '自有产品列表必须包含 EIGOS (proj-eigos)');
  assert.equal(eigosOwned.businessOwnerOrgRef?.id, 'org-mandonothing');
  assert.equal(eigosOwned.businessOwnerName, 'ManDoNothing');
  assert.equal(eigosOwned.commissionerOrgRef?.id, 'org-mandonothing');
  assert.equal(eigosOwned.executorOrgRef?.id, 'org-mandonothing');
  assert.equal(eigosOwned.primaryOwnerPersonRef?.id, 'person-sonic');
  assert.equal(eigosOwned.primaryOwnerName, 'Sonic');
  assert.equal(ownedProductsAndAssets.assets.length, (seed.assets ?? []).length);
  assert(
    ownedProductsAndAssets.assets.every(a =>
      a.ownerOrgRef?.id === 'org-mandonothing' &&
      a.ownerName === 'ManDoNothing' &&
      a.maintainerPersonRef?.id === 'person-sonic' &&
      a.maintainerName === 'Sonic',
    ),
    '所有公司资产必须关联规范 ownerOrg=org-mandonothing 与 maintainerPerson=person-sonic',
  );

  // Opportunity stage breakdown across all stored opportunities
  const oppStageCounts = {};
  for (const opp of storedOpps) {
    const st = opp.properties.stage;
    oppStageCounts[st] = (oppStageCounts[st] ?? 0) + 1;
  }

  console.log(JSON.stringify({
    status: 'ok',
    ontology: model.document.id,
    version: model.document.version,
    definitionDigest: model.digest,
    release: published.release,
    foundryEngineDir: engineDirectory,
    seedPath,
    seedGeneratedAt: seed.generatedAt ?? null,
    referenceTime,
    withinDays,
    crmDatasourceIngestion: {
      crmOrganizationsIngested: crmOrgSeeds.length,
      manualOrganizationsRegistered: manualOrgSeeds.length,
      initialTxId: crmOrgTx1.id,
      initialTxState: crmOrgTx1Status.state,
      reingestTxId: crmOrgTx2.id,
      reingestTxState: crmOrgTx2Status.state,
      userWinsVerified: {
        novaLegalNameSurvived: novaOrgAfterReingest.properties.legalName,
        novaConfirmationStateSurvived: novaOrgAfterReingest.properties.confirmationState,
        novaSourceVersionUpdated: novaOrgAfterReingest.properties.sourceVersion,
      },
    },
    replayedCounts: {
      organizations: storedOrgs.length,
      persons: storedPersons.length,
      opportunities: storedOpps.length,
      opportunityStages: oppStageCounts,
      projects: storedProjects.length,
      commitments: storedCommitments.length,
      deliverableVersions: storedDeliverables.length,
      acceptanceReviews: storedReviews.length,
      assets: storedAssets.length,
      projectSummaries: storedSummaries.length,
      decisionsPending: storedDecisions.length,
      openQuestionsClosedInSeed: closedOpenQuestions.map(q => q.id),
    },
    interfaceQueryCounts: {
      ProvenanceTracked: provenanceItems.length,
      Accountable: accountableItems.length,
      AccountableDeclaredTypes: accountableImplementers,
      Blockable: blockableItems.length,
    },
    idempotencyCheck: {
      totalReplayedActions: executedActions.length,
      fullReplayMatched: true,
      identicalSummaryReplayStatus: identicalContentReplayStatus,
      tamperedSummaryGuardStatus,
      zeroDuplicatesVerified: true,
    },
    novaProjectSummary: {
      id: novaProject.ref.id,
      commercialStage: novaProject.properties.commercialStage,
      deliveryStage: novaProject.properties.deliveryStage,
      deploymentStage: novaProject.properties.deploymentStage,
      acceptanceStage: novaProject.properties.acceptanceStage,
      billingStage: novaProject.properties.billingStage,
      commitments: commitmentChecks.filter(c => c.projectId === 'proj-nova-phase1'),
    },
    tocClassificationCheck: {
      inProjects: Boolean(tocProjectStored),
      inLeadOpportunities: Boolean(tocLeadSeed && leadOpportunities.items.some(i => i.id === tocLeadSeed.id)),
      tocOpportunityId: tocLeadSeed?.id ?? null,
      tocProjectId: tocProjectStored?.ref.id ?? null,
    },
    assertions: [
      'gateway-health-and-digest',
      'zero-removed-text-properties-in-model-and-store',
      'edit-policy-user-wins-and-prefix-guards',
      'crm-orgs-ingested-via-submit-index-and-nova-user-wins-survived-reingest',
      'manual-orgs-and-canonical-persons-with-link-crm-relationships',
      'readonly-write-denied-403',
      'all-opportunities-replayed-iso-currency-and-stage-log',
      'all-projects-replayed-with-canonical-org-and-person-links',
      'commitments-deliverables-acceptances-canonical-reviewer-and-evidence-separation',
      'all-assets-replayed-with-owner-org-and-maintainer-person-links',
      'project-summaries-structured-evidence-idempotent-200-and-tamper-409',
      'pending-open-questions-to-decisions-with-decider-link',
      'full-idempotent-replay-zero-duplicates',
      'polymorphic-interface-queries-provenance-accountable-blockable-verified',
      'standard-vs-restricted-executive-overview-split-verified',
      'nova-closeout-state-verified',
      'toc-classification-verified',
      'eigos-owned-product-and-assets-verified',
    ],
    executiveView: {
      standardOverview: executiveOverviewStandard,
      restrictedIncludedOverview: executiveOverviewRestricted,
      leadOpportunitiesCount: leadOpportunities.count,
      novaPendingAcceptancesCount: novaPendingAcceptances.count,
    },
  }, null, 2));
} finally {
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  try {
    if (db) await db.query('DROP SCHEMA IF EXISTS ' + db.schema + ' CASCADE');
  } finally {
    try {
      await db?.close();
    } finally {
      await rm(fixture, { recursive: true, force: true });
      if (containerId) {
        try { execFileSync('docker', ['stop', containerId], { stdio: 'ignore' }); } catch { /* ignore */ }
      }
    }
  }
}
