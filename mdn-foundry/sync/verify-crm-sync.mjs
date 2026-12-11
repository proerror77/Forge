#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  CRM_ORG_SOURCE,
  CRM_PERSON_SOURCE,
  DEFAULT_STATE_PATH,
  assertNoSensitiveLeakage,
  buildSyncModel,
  computeSyncPlan,
  scanSensitiveLeakage,
} from './sync-crm-state.mjs';
import { createDbPolicyReader, createPolicyMiddleware } from '../deploy/resident-host.mjs';
import { deriveEditPolicies } from '../implementation.mjs';

const execFileAsync = promisify(execFile);

const syncDir = dirname(fileURLToPath(import.meta.url));
const foundryDir = resolve(syncDir, '..');
const defaultEngineDir = '/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine';
const defaultSeedPath = join(foundryDir, 'data', 'initial-ledger-seed.json');
const syncScriptPath = join(syncDir, 'sync-crm-state.mjs');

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
  let engineDirectory = defaultEngineDir;
  let statePath = DEFAULT_STATE_PATH;
  let seedPath = defaultSeedPath;
  let sourceIdentityOnly = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--state') statePath = resolve(argv[++i] ?? '');
    else if (arg === '--seed') seedPath = resolve(argv[++i] ?? '');
    else if (arg === '--source-identity-only') sourceIdentityOnly = true;
    else if (!arg.startsWith('--')) engineDirectory = resolve(arg);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return { engineDirectory, statePath, seedPath, sourceIdentityOnly };
}

const { engineDirectory, statePath, seedPath, sourceIdentityOnly } = parseArgs(process.argv.slice(2));

const fromEngine = path => import(pathToFileURL(resolve(engineDirectory, path)).href);
const engineRequire = createRequire(resolve(engineDirectory, 'apps/gateway/host.js'));
const importEngineDep = async name => import(pathToFileURL(engineRequire.resolve(name)).href);

const [
  { loadInstallation },
  { Database },
  { Metadata },
  { Indexing },
  { setConflictPolicy },
  { Access, businessGrants, setGrants },
  { createHostApp },
  { readConfig },
  expressModule,
  pgModule,
] = await Promise.all([
  fromEngine('packages/runtime/installation.js'),
  fromEngine('packages/runtime/database.js'),
  fromEngine('packages/runtime/metadata.js'),
  fromEngine('packages/runtime/indexing.js'),
  fromEngine('packages/runtime/edit-history.js'),
  fromEngine('packages/runtime/access.js'),
  fromEngine('apps/gateway/host.js'),
  fromEngine('packages/core/config.js'),
  importEngineDep('express'),
  importEngineDep('pg'),
]);

const express = expressModule.default;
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

function isCrmOrgId(id) {
  return typeof id === 'string' && (id.startsWith('org-acc_') || id.startsWith('org-par_'));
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

async function ensurePostgres() {
  let url = process.env.MDN_TEST_DATABASE_URL;
  let containerId = null;
  if (!url) {
    containerId = 'mdn-crm-sync-verify-' + randomUUID().slice(0, 12);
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
    throw new Error('Verification requires loopback 127.0.0.1 ephemeral PG17 with password synthetic-only');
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

async function runSyncCli(args, env = {}) {
  const { stdout } = await execFileAsync(process.execPath, [syncScriptPath, ...args], {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
    env: { ...process.env, ...env },
  });
  const leaks = scanSensitiveLeakage(stdout, 'cli_stdout');
  assert.deepEqual(leaks, [], `CLI stdout leaked sensitive token(s): ${JSON.stringify(leaks)}`);
  return JSON.parse(stdout);
}

async function runSyncCliExpectFailure(args, env = {}) {
  try {
    await execFileAsync(process.execPath, [syncScriptPath, ...args], {
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
      env: { ...process.env, ...env },
    });
    assert.fail('Expected sync CLI to fail with non-zero exit code');
  } catch (error) {
    assert(error.code !== 0, 'Expected non-zero exit code');
    return { code: error.code, stderr: String(error.stderr ?? ''), stdout: String(error.stdout ?? '') };
  }
}

const seed = sourceIdentityOnly ? null : JSON.parse(await readFile(seedPath, 'utf8'));

// Regression check: cryptographic hex digests & UUIDs containing 1[3-9]\d{9} must NOT false-positive,
// while real Chinese mobile phone numbers in free text MUST still be blocked!
{
  const safeCryptoSample = {
    entityDigest16: 'a13812345678bcde',
    gatewayRelease64: '0123456789abcdefa13812345678bcde0123456789abcdef0123456789abcdef',
    sourceVersionTtl: 'ttl:a13812345678',
    transactionUuid: '00000000-0000-4000-8000-a13812345678',
  };
  assertNoSensitiveLeakage(safeCryptoSample, 'safe_crypto_sample');
  assertNoSensitiveLeakage(JSON.stringify(safeCryptoSample), 'safe_crypto_json');
  for (const leaky of ['13812345678', '手机13812345678', 'VX13812345678', 'tel:13812345678', '备注 13900139000 测试']) {
    assert.throws(
      () => assertNoSensitiveLeakage({ text: leaky }, 'leaky_mobile_regression'),
      /cn_mobile_phone/,
      `Expected assertNoSensitiveLeakage to catch real mobile number in: ${leaky}`,
    );
  }
}

const workDir = await mkdtemp(join(tmpdir(), 'mdn-crm-sync-verify-'));
const installDir = join(workDir, 'installation');
const checkpointPath = join(workDir, 'crm-sync-checkpoint.json');
let db;
let server;
let policyServer;
let containerId;
let indexerAbort;
let indexerTask;

async function verify() {
  const pgInfo = await ensurePostgres();
  const databaseUrl = pgInfo.url;
  containerId = pgInfo.containerId;

  const manifest = execFileSync(process.execPath, [
    join(foundryDir, 'package-installation.mjs'),
    engineDirectory,
    installDir,
  ], { encoding: 'utf8' }).trim();
  const installation = await loadInstallation(manifest);
  const { model } = installation;
  assert.equal(model.document.id, 'MDNCompany');
  if (!sourceIdentityOnly) assert.equal(model.document.version, '0.3.0');

  db = new Database(
    databaseUrl,
    'eigos_mdn_crmsync_' + randomUUID().replaceAll('-', ''),
    installation.runtimeId('mdn-company-crm-sync-verify'),
  );
  await db.initialize();

  const publisher = { owner: 'sync-verify-publisher', scopes: [] };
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
  await setGrants(db, owner, [
    ...businessGrants(model),
    { resource: model.document.id, permission: 'manage_definition' },
    { resource: `${model.document.id}/datasource/${CRM_ORG_SOURCE}`, permission: 'ingest_source' },
    { resource: `${model.document.id}/datasource/${CRM_PERSON_SOURCE}`, permission: 'ingest_source' },
  ]);

  const operatorToken = 'verify-operator-token';
  const crmSyncToken = 'verify-crm-sync-token';
  const principals = new Map([
    [operatorToken, { owner, scopes: ['ontology:read', 'ontology:write'], clientId: 'mdn-crm-sync-verifier' }],
    [crmSyncToken, { owner, scopes: ['ontology:read', 'ontology:write'], clientId: 'crm-sync-ingest' }],
  ]);

  const config = readConfig({
    DATABASE_URL: databaseUrl,
    EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: 'unused-sync-verify-token-'.repeat(2),
    PUBLIC_URL: 'http://127.0.0.1',
  });
  const { app } = createHostApp(config, db, capabilities, model.document.id, async token => principals.get(token));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const gatewayUrl = `http://127.0.0.1:${server.address().port}`;

  async function call(path, body, token = operatorToken) {
    const res = await fetch(`${gatewayUrl}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const data = await res.json();
    assert.equal(res.status, 200, `${path} expected 200, got ${res.status}: ${JSON.stringify(data)}`);
    return data;
  }

  const action = (name, requestId, input) => call('/ontology/actions', { action: name, requestId, input });
  const service = (name, input) => call(`/ontology/services/${name}`, input);
  const query = async type => {
    const items = [];
    let cursor;
    for (let page = 0; page < 100; page += 1) {
      const res = await call('/ontology/query', { query: cursor ? { type, cursor } : { type } });
      if (Array.isArray(res.items)) items.push(...res.items);
      const next = res.nextCursor ?? res.cursor;
      if (!next || next === cursor) break;
      cursor = next;
    }
    return items;
  };
  const follow = (object, link, type) => call('/ontology/query', { query: { type, from: { object, link } } }).then(r => r.items);
  const readOne = async (type, id) => {
    const items = await call('/ontology/query', { query: { type, where: { id } } }).then(r => r.items);
    assert.equal(items.length, 1, `Expected 1 ${type}:${id}, found ${items.length}`);
    return items[0];
  };

  if (sourceIdentityOnly) {
    const access = await Access.load(db, publisher);
    for (const { type, policy, propertyPolicies, sourcePriorities } of deriveEditPolicies()) {
      if (type === 'Organization' || type === 'Person') {
        await setConflictPolicy(db, access, model, type, policy, { propertyPolicies, sourcePriorities });
      }
    }
    const manualOrg = await action('RegisterOrganization', 'ingest-test-manual-org', {
      id: 'org-manual', name: 'MDN 手工组织', orgRole: 'client', sourceId: 'acc_synthetic',
    });
    const manualPerson = await action('RegisterPerson', 'ingest-test-manual-person', {
      id: 'person-manual', name: 'MDN 手工联系人', organization: manualOrg, sourceId: 'con_synthetic',
    });
    const manualBefore = await Promise.all([
      readOne('Organization', manualOrg.id), readOne('Person', manualPerson.id),
    ]);
    assert.deepEqual(manualBefore.map(row => row.properties.sourceId), ['acc_synthetic', 'con_synthetic']);
    const syntheticStatePath = join(workDir, 'synthetic-state.ttl');
    await writeFile(syntheticStatePath, `of:acc_synthetic a of:Account ;
    of:name "CRM 合成组织" .

of:con_synthetic a of:Contact ;
    of:contactOfAccount of:acc_synthetic ;
    of:name "CRM 合成联系人" .
`);
    indexerAbort = new AbortController();
    indexerTask = indexing.run(indexerAbort.signal);
    const args = ['--state', syntheticStatePath, '--apply', '--gateway', gatewayUrl, '--checkpoint', checkpointPath];
    const env = { MDN_CRM_SYNC_TOKEN: crmSyncToken };
    const first = await runSyncCli(args, env);
    assert.deepEqual(first.errors, []);
    assert.deepEqual(first.executedIndexTransactions.map(tx => [tx.source, tx.rowCount]), [
      [CRM_ORG_SOURCE, 1], [CRM_PERSON_SOURCE, 1],
    ]);
    const org = await readOne('Organization', 'org-acc_synthetic');
    const person = await readOne('Person', 'person-con_synthetic');
    assert.equal(org.properties.name, 'CRM 合成组织');
    assert.equal(person.properties.name, 'CRM 合成联系人');
    assert.deepEqual((await follow(person.ref, 'organizations', 'Organization')).map(row => row.ref), [org.ref]);
    assert.deepEqual(await Promise.all([
      readOne('Organization', manualOrg.id), readOne('Person', manualPerson.id),
    ]), manualBefore);
    const replay = await runSyncCli([...args, '--force'], env);
    assert.deepEqual(replay.errors, []);
    assert.equal(replay.executedWrites, 0);
    console.log(JSON.stringify({ status: 'PASS', gate: 'crm-source-identities', ingestedRows: 2 }));
    return;
  }

  // Configure user_wins conflict policy for Organization & Person BEFORE ingestion
  assert.equal((await service('edit_policy', { type: 'Organization', policy: 'user_wins' })).policy, 'user_wins');
  assert.equal((await service('edit_policy', { type: 'Person', policy: 'user_wins' })).policy, 'user_wins');

  // =========================================================================
  // Step 1: Seed baseline ledger (CRM orgs via submit_index, manual orgs/persons via Register*,
  //         NOVA legalName & confirmed via UpdateOrganizationProfile, canonical link refs everywhere)
  // =========================================================================
  const orgRefs = new Map();
  const crmOrgSeeds = [];
  const manualOrgSeeds = [];
  for (const org of seed.organizations ?? []) {
    if (isCrmOrgId(org.id)) crmOrgSeeds.push(org);
    else manualOrgSeeds.push(org);
  }

  const crmSeedRows = crmOrgSeeds.map(org => {
    const aliases = Array.isArray(org.aliases) ? org.aliases.filter(a => typeof a === 'string' && a.trim()) : undefined;
    const mergedSources = Array.isArray(org.additionalProvenance) && org.additionalProvenance.length > 0
      ? `归并来源: ${org.additionalProvenance.map(p => p.sourceId).filter(Boolean).join(', ')}`
      : undefined;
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
      notes: org.notes ?? mergedSources,
      sourceSystem: org.provenance?.sourceSystem ?? 'operation_forge_crm',
      sourceId: org.provenance?.sourceId ?? org.id.replace(/^org-/, ''),
      sourceVersion: org.provenance?.sourceVersion ?? 'seed:v0.3.0',
      occurredAt: isIsoDateTime(org.provenance?.occurredAt) ? org.provenance.occurredAt : '2026-11-28T11:45:00Z',
    }, CRM_ORG_SOURCE_FIELDS);
  });

  const seedOrgTx = await service('submit_index', {
    source: CRM_ORG_SOURCE,
    stream: 'initial-ledger-seed',
    offset: 1,
    mode: 'batch',
    observedAt: '2026-11-28T11:45:00Z',
    rows: crmSeedRows,
    deleted: [],
  });
  assert.equal(await drainIndexing(), 1);
  assert.equal((await service('index_status', { id: seedOrgTx.id })).state, 'applied');
  for (const org of crmOrgSeeds) {
    orgRefs.set(org.id, { type: 'Organization', id: org.id });
  }

  for (const org of manualOrgSeeds) {
    const aliases = Array.isArray(org.aliases) ? org.aliases.filter(a => typeof a === 'string' && a.trim()) : undefined;
    const ref = await action('RegisterOrganization', `seed:org:${org.id}`, compact({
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
    }));
    orgRefs.set(org.id, ref);
  }

  // Apply human-confirmed NOVA legalName & confirmationState='confirmed' via UpdateOrganizationProfile
  const novaSeed = crmOrgSeeds.find(o => o.id === 'org-acc_recvk7RE13eb36');
  const novaSeeded = await readOne('Organization', novaSeed.id);
  await action('UpdateOrganizationProfile', `seed:org-profile:${novaSeed.id}`, compact({
    organization: orgRefs.get(novaSeed.id),
    expectedRevision: novaSeeded.revision,
    legalName: novaSeed.legalName,
    confirmationState: 'confirmed',
  }));

  const personRefs = new Map();
  for (const person of seed.persons ?? []) {
    const organizations = (person.organizationIds ?? [])
      .filter(oid => orgRefs.has(oid))
      .map(oid => orgRefs.get(oid));
    const ref = await action('RegisterPerson', `seed:person:${person.id}`, compact({
      id: person.id,
      name: person.name,
      roleTitle: person.roleTitle,
      contactValidity: person.contactValidity,
      channelRef: person.channelRef,
      ...extractProvenance(person.provenance),
    }));
    personRefs.set(person.id, ref);
    if (organizations.length > 0) {
      await action('LinkCrmRelationships', `seed:link:person:${person.id}`, {
        person: ref,
        organizations,
      });
    }
  }

  const oppRefs = new Map();
  for (const opp of seed.opportunities ?? []) {
    const organization = opp.organizationId ? orgRefs.get(opp.organizationId) : undefined;
    const ownerPerson = personRefs.get(opp.ownerPersonId ?? 'person-sonic');
    const ref = await action('RecordOpportunity', `seed:opp:${opp.id}`, compact({
      id: opp.id,
      name: opp.name,
      stage: opp.stage,
      ownerPerson,
      organization,
      opportunityType: opp.opportunityType,
      amount: typeof opp.amount === 'number' && opp.amount >= 0 ? opp.amount : undefined,
      currency: opp.currency,
      pricingStatus: opp.pricingStatus,
      winRate: typeof opp.winRate === 'number' && opp.winRate >= 0 && opp.winRate <= 100 ? opp.winRate : undefined,
      nextAction: opp.nextAction ?? opp.nextActionSummary,
      nextActionDue: opp.nextActionDue,
      ...extractProvenance(opp.provenance),
    }));
    oppRefs.set(opp.id, ref);
  }

  const projectRefs = new Map();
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
    const rawOppId = proj.originOpportunityId ?? proj.provenance?.linkedOpportunityId;
    const originOpportunity = rawOppId
      ? (oppRefs.get(rawOppId) ?? oppRefs.get(`opp-${rawOppId}`))
      : undefined;
    const ref = await action('RegisterProject', `seed:proj:${proj.id}`, compact({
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
    }));
    projectRefs.set(proj.id, ref);
  }

  for (const c of seed.commitments ?? []) {
    const project = projectRefs.get(c.projectId);
    const ownerPerson = personRefs.get(c.ownerPersonId ?? 'person-sonic');
    const recipientOrg = orgRefs.get(c.recipientOrgId);
    const commitmentRef = await action('RecordCommitment', `seed:commit:${c.id}`, compact({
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
    }));
    let deliveryRef = null;
    if (c.deliverableVersion) {
      const cur = await readOne('Commitment', c.id);
      deliveryRef = await action('SubmitDeliverable', `seed:deliver:${c.id}:${c.deliverableVersion.version}`, compact({
        commitment: commitmentRef,
        expectedRevision: cur.revision,
        version: c.deliverableVersion.version,
        name: c.deliverableVersion.name ?? `${c.name} (${c.deliverableVersion.version})`,
        artifactRef: c.deliverableVersion.artifactRef,
        verification: sanitizeEvidence(c.deliverableVersion.verificationEvidence),
      }));
    }
    if (c.acceptanceReview && deliveryRef) {
      const cur = await readOne('Commitment', c.id);
      const reviewerPerson = personRefs.get(c.acceptanceReview.reviewerPersonId);
      await action('RecordAcceptance', `seed:accept:${c.id}:${c.deliverableVersion.version}`, compact({
        commitment: commitmentRef,
        expectedRevision: cur.revision,
        delivery: deliveryRef,
        result: c.acceptanceReview.result,
        reviewerPerson,
        authorityBasis: c.acceptanceReview.authorityBasis,
        decisionEvidence: sanitizeEvidence(c.acceptanceReview.decisionEvidence),
      }));
    }
  }

  // Start real Foundry v0.10.0 in-process Indexing worker loop to process CLI submit_index transactions!
  indexerAbort = new AbortController();
  indexerTask = indexing.run(indexerAbort.signal);

  // Snapshot NOVA & EIGOS & confirmed NOVA Organization before any CRM sync
  const novaBefore = await readOne('Project', 'proj-nova-phase1');
  const eigosBefore = await readOne('Project', 'proj-eigos');
  const lucyOppBefore = await readOne('Opportunity', 'opp-opp_reczz28SPLyp1uT7');
  const commitmentsBefore = await query('Commitment');
  const reviewsBefore = await query('AcceptanceReview');
  const seedOrgs = await query('Organization');
  const seedPersons = await query('Person');
  const seedOpps = await query('Opportunity');
  const seedProjects = await query('Project');
  const seedOrgCount = seedOrgs.length;
  const seedPersonCount = seedPersons.length;
  const seedOppCount = seedOpps.length;
  assert.equal(seedOrgCount, 47);
  assert.equal(seedPersonCount, 2);
  assert.equal(seedOppCount, 35);

  // Compute expected baseline sync plan directly from live state.ttl vs seeded Gateway
  // so legitimate live state.ttl updates since seed freeze are verified deterministically!
  const seedPersonOrgIds = new Map();
  for (const p of seedPersons) {
    const linked = await follow(p.ref, 'organizations', 'Organization');
    seedPersonOrgIds.set(p.ref.id, new Set(linked.map(item => item.ref.id)));
  }
  const seedOppLinks = new Map();
  for (const opp of seedOpps) {
    if (opp.properties.stage === 'won' || opp.properties.stage === 'lost') continue;
    const [orgs, contacts, owners] = await Promise.all([
      follow(opp.ref, 'organization', 'Organization'),
      follow(opp.ref, 'primaryContact', 'Person'),
      follow(opp.ref, 'ownerPerson', 'Person'),
    ]);
    seedOppLinks.set(opp.ref.id, {
      organizationId: orgs[0]?.ref.id ?? null,
      primaryContactId: contacts[0]?.ref.id ?? null,
      ownerPersonId: owners[0]?.ref.id ?? null,
    });
  }
  const initialStateTtl = await readFile(statePath, 'utf8');
  const expectedInitialModel = buildSyncModel(initialStateTtl, { statePath });
  const expectedInitialPlan = computeSyncPlan(expectedInitialModel, {
    organizations: seedOrgs,
    persons: seedPersons,
    opportunities: seedOpps,
    projects: seedProjects,
    personOrgIds: seedPersonOrgIds,
    opportunityLinks: seedOppLinks,
  });

  // =========================================================================
  // Step 2: Dry-run against real state.ttl + live seeded Gateway (via MDN_CRM_SYNC_TOKEN env!)
  // =========================================================================
  const dryRunReport = await runSyncCli([
    '--state', statePath,
    '--dry-run',
    '--gateway', gatewayUrl,
    '--checkpoint', checkpointPath,
  ], { MDN_CRM_SYNC_TOKEN: crmSyncToken });

  assert.equal(dryRunReport.status, 'ok');
  assert.equal(dryRunReport.mode, 'dry-run');
  assert.equal(dryRunReport.projectCrossReferenceSkippedByPolicy, false);
  assert.equal(dryRunReport.errors.length, 0);
  assert.equal(dryRunReport.desensitizationPassed, true);
  assert.equal(dryRunReport.executedWrites, 0);
  assert(dryRunReport.parsedCounts.accounts >= 35);
  assert(dryRunReport.parsedCounts.partners >= 13);
  assert(dryRunReport.parsedCounts.dualIdentityMerged >= 3);
  assert(dryRunReport.parsedCounts.organizationsCanonical >= 45);
  assert(dryRunReport.parsedCounts.contacts >= 46);
  assert(dryRunReport.parsedCounts.opportunities >= 34);
  assert(dryRunReport.parsedCounts.deliveries >= 4);
  assert(dryRunReport.parsedCounts.activities >= 95);
  assert.deepEqual(dryRunReport.planSummary, expectedInitialPlan.summary);
  assert.equal(dryRunReport.planSummary.illegalTransitionsCount, 0);
  assert.equal(dryRunReport.planSummary.createsByType.Person, dryRunReport.parsedCounts.personsMapped);
  assert.equal(dryRunReport.planSummary.plannedIndexRowsBySource[CRM_PERSON_SOURCE], dryRunReport.parsedCounts.personsMapped);
  assert.equal(
    dryRunReport.parsedCounts.personsMapped + dryRunReport.parsedCounts.contactsExcludedNonBusiness,
    dryRunReport.parsedCounts.contacts,
  );
  // Delivery Single Writer check: >=3 cancelled/lost excluded + 1 NOVA confirmed readonly
  assert(dryRunReport.deliveryCandidates.length >= 4);
  assert(
    dryRunReport.deliveryCandidates.filter(d => d.disposition === 'excluded_historical_lost_or_cancelled').length >= 3,
  );
  const novaDeliveryCandidate = dryRunReport.deliveryCandidates.find(d => d.sourceId === 'del_recvlIDdQQPRak');
  assert.equal(novaDeliveryCandidate?.disposition, 'already_confirmed_in_foundry_readonly');
  assert.equal(novaDeliveryCandidate?.matchedProjectId, 'proj-nova-phase1');
  assert.equal((await query('Person')).length, seedPersonCount);

  // =========================================================================
  // Step 3: First --apply (ingests CRM Persons + any live state.ttl deltas via submit_index + LinkCrmRelationships,
  //         0 duplicate Orgs/Opps, persists streamOffsets in checkpoint)
  // =========================================================================
  const firstApplyReport = await runSyncCli([
    '--state', statePath,
    '--apply',
    '--gateway', gatewayUrl,
    '--checkpoint', checkpointPath,
  ], { MDN_CRM_SYNC_TOKEN: crmSyncToken });

  const initialOrgRows = dryRunReport.planSummary.plannedIndexRowsBySource[CRM_ORG_SOURCE] ?? 0;
  const initialOrgTxCount = initialOrgRows > 0 ? 1 : 0;

  assert.equal(firstApplyReport.status, 'ok');
  assert.equal(firstApplyReport.errors.length, 0);
  assert.equal(firstApplyReport.skippedByCheckpoint, false);
  assert.equal(firstApplyReport.executedIndexTransactions.length, 1 + initialOrgTxCount);
  const personInitTx = firstApplyReport.executedIndexTransactions.find(t => t.source === CRM_PERSON_SOURCE);
  assert(personInitTx, 'Expected CrmPersonSource submit_index transaction');
  assert.equal(personInitTx.offset, 1);
  assert.equal(personInitTx.state, 'applied');
  if (initialOrgTxCount > 0) {
    const orgInitTx = firstApplyReport.executedIndexTransactions.find(t => t.source === CRM_ORG_SOURCE);
    assert(orgInitTx, 'Expected CrmOrganizationSource submit_index transaction');
    assert.equal(orgInitTx.offset, 1);
    assert.equal(orgInitTx.state, 'applied');
  }
  assert.equal(firstApplyReport.executedIndexRowsBySource[CRM_PERSON_SOURCE], dryRunReport.parsedCounts.personsMapped);
  assert.equal(firstApplyReport.executedIndexRowsBySource[CRM_ORG_SOURCE] ?? 0, initialOrgRows);
  assert(firstApplyReport.executedByAction.LinkCrmRelationships > 0, 'Expected LinkCrmRelationships to link CRM Persons');

  const orgsAfterFirst = await query('Organization');
  const personsAfterFirst = await query('Person');
  const oppsAfterFirst = await query('Opportunity');
  assert.equal(
    orgsAfterFirst.length,
    seedOrgCount + dryRunReport.planSummary.createsByType.Organization,
    'Organization count must match seed + net new CRM orgs without duplicates',
  );
  assert.equal(
    oppsAfterFirst.length,
    seedOppCount + dryRunReport.planSummary.createsByType.Opportunity,
    'Opportunity count must match seed + net new CRM opps without duplicates',
  );
  assert.equal(personsAfterFirst.length, seedPersonCount + dryRunReport.parsedCounts.personsMapped);

  // Verify M:N PersonOrganization links reconciled via LinkCrmRelationships (including merged Didi contact!)
  const novaContact = await readOne('Person', 'person-con_recvk7RKYTV5ix');
  const novaContactOrgs = await follow(novaContact.ref, 'organizations', 'Organization');
  assert.equal(novaContactOrgs[0]?.ref.id, 'org-acc_recvk7RE13eb36');

  const didiContact = await readOne('Person', 'person-con_reczz28aaVQuW3aO');
  const didiContactOrgs = await follow(didiContact.ref, 'organizations', 'Organization');
  assert.equal(didiContactOrgs[0]?.ref.id, 'org-acc_reczz28aaOaKk7pq');

  // Verify structured Organization fields & ZERO Kitchen Sink / Chinese customerStatus pollution
  for (const orgObj of orgsAfterFirst) {
    const p = orgObj.properties;
    if (p.notes) {
      assert(
        !/(行业|来源渠道|客户类型|合作状态|合作模式):/.test(p.notes),
        `Organization ${orgObj.ref.id} notes contains Kitchen Sink pollution: ${p.notes}`,
      );
    }
    if (p.customerStatus) {
      assert(
        !/[\u4e00-\u9fa5]/.test(p.customerStatus),
        `Organization ${orgObj.ref.id} customerStatus contains non-enum Chinese text: ${p.customerStatus}`,
      );
    }
  }
  const mcdonaldsOrg = await readOne('Organization', 'org-par_local-49552fa8092436b2c7e9');
  assert.equal(mcdonaldsOrg.properties.partnerStatus, 'discussing');
  assert.equal(mcdonaldsOrg.properties.customerStatus, undefined);
  assert.equal(mcdonaldsOrg.properties.cooperationMode, '未定');
  assert.equal(mcdonaldsOrg.properties.notes, undefined);

  const didiOrg = await readOne('Organization', 'org-acc_reczz28aaOaKk7pq');
  assert.equal(didiOrg.properties.orgRole, 'mixed');
  assert.equal(didiOrg.properties.customerStatus, 'contacted');
  assert.equal(didiOrg.properties.partnerStatus, 'onboarding');
  assert.equal(didiOrg.properties.industry, '出行平台');
  assert.equal(didiOrg.properties.sourceChannel, '朋友介绍');
  assert.equal(didiOrg.properties.cooperationMode, '分销／生态接入');

  // Verify structured Opportunity amount + ISO 4217 currency (no amountUsd)
  assert.equal(lucyOppBefore.properties.amount, 800000);
  assert.equal(lucyOppBefore.properties.currency, 'USD');
  assert.equal(lucyOppBefore.properties.amountUsd, undefined);

  // Verify ZERO sensitive leakage in ALL stored Gateway objects
  assert.deepEqual(scanSensitiveLeakage(personsAfterFirst, 'stored_persons'), []);
  assert.deepEqual(scanSensitiveLeakage(orgsAfterFirst, 'stored_orgs'), []);
  assert.deepEqual(scanSensitiveLeakage(oppsAfterFirst, 'stored_opps'), []);

  // Verify checkpoint persisted with streamOffsets, stateSha256 & entityDigests
  const savedCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8'));
  assert.equal(savedCheckpoint.stateSha256, firstApplyReport.stateSha256);
  assert.equal(savedCheckpoint.streamName, 'crm-state');
  assert.equal(savedCheckpoint.streamOffsets[CRM_ORG_SOURCE], initialOrgTxCount);
  assert.equal(savedCheckpoint.streamOffsets[CRM_PERSON_SOURCE], 1);
  assert.equal(savedCheckpoint.counts.persons, dryRunReport.parsedCounts.personsMapped);
  assert.deepEqual(scanSensitiveLeakage(savedCheckpoint, 'checkpoint'), []);

  // =========================================================================
  // Step 4: Second --apply (same state.ttl -> checkpoint short-circuits with 0 writes)
  // =========================================================================
  const secondApplyReport = await runSyncCli([
    '--state', statePath,
    '--apply',
    '--gateway', gatewayUrl,
    '--checkpoint', checkpointPath,
  ], { MDN_CRM_SYNC_TOKEN: crmSyncToken });
  assert.equal(secondApplyReport.status, 'up_to_date');
  assert.equal(secondApplyReport.skippedByCheckpoint, true);
  assert.equal(secondApplyReport.executedWrites, 0);
  assert.equal(secondApplyReport.errors.length, 0);

  // =========================================================================
  // Step 5: Third --force --apply (reconciles converged live Gateway -> strict 0 pending writes, 0 creates/updates/stageAdvances, 0 duplicates, 0 errors)
  // =========================================================================
  const forceApplyReport = await runSyncCli([
    '--state', statePath,
    '--apply',
    '--force',
    '--gateway', gatewayUrl,
    '--checkpoint', checkpointPath,
  ], { MDN_CRM_SYNC_TOKEN: crmSyncToken });
  assert.equal(forceApplyReport.status, 'ok');
  assert.equal(forceApplyReport.skippedByCheckpoint, false);
  assert.equal(forceApplyReport.executedWrites, 0);
  assert.equal(forceApplyReport.executedIndexTransactions.length, 0);
  assert.equal(forceApplyReport.planSummary.createsByType.Organization, 0);
  assert.equal(forceApplyReport.planSummary.updatesByType.Organization, 0);
  assert.equal(forceApplyReport.planSummary.createsByType.Person, 0);
  assert.equal(forceApplyReport.planSummary.updatesByType.Person, 0);
  assert.equal(forceApplyReport.planSummary.createsByType.Opportunity, 0);
  assert.equal(forceApplyReport.planSummary.updatesByType.Opportunity, 0);
  assert.equal(forceApplyReport.planSummary.stageAdvances, 0);
  assert.equal(forceApplyReport.errors.length, 0);
  assert.equal((await query('Organization')).length, orgsAfterFirst.length);
  assert.equal((await query('Person')).length, seedPersonCount + dryRunReport.parsedCounts.personsMapped);
  assert.equal((await query('Opportunity')).length, oppsAfterFirst.length);

  // =========================================================================
  // Step 6: Comprehensive Incremental Delta Test on temp copy of state.ttl
  //   6a. Re-ingests EXISTING confirmed Organization (NOVA: industry + alias) via submit_index
  //       -> verifies user_wins preserves confirmed legalName & confirmationState='confirmed'!
  //   6b. Re-ingests EXISTING Partner (McDonald's China: partnerStatus 洽谈中->合作中, cooperationMode)
  //       -> maps to structured partnerStatus='active', zero Kitchen Sink!
  //   6c. Re-ingests EXISTING Person (NOVA contact: jobTitle + email + 2nd M:N org link)
  //       -> scalar fields via submit_index, M:N PersonOrganization via LinkCrmRelationships, 0 PII leaks!
  //   6d. Updates EXISTING same-stage Opportunity (Lucy: amount 800000->850000, winRate 40->55, nextAction)
  //       -> verifies UpdateOpportunityDetails!
  //   6e. Advances EXISTING Opportunity stage legally (Walter: SS_Lead->SS_Qualified)
  //       -> verifies AdvanceOpportunityStage + OpportunityStageLog Machinery!
  //   6f. ILLEGAL CRM TRANSITIONS (Item 6):
  //       - Active backward >= 2 steps: advance Manner Coffee in Gateway to 'negotiation', while CRM TTL
  //         still sends SS_Lead (negotiation -> lead, backward 3 steps!) -> MUST NOT write, report illegal_transition!
  //       - Terminal stage tamper: NOVA Phase 1 (SS_Won -> SS_Negotiation) -> MUST NOT write, report illegal_transition!
  //   6g. Creates NEW Account + Contact containing raw PII + NEW Opportunity -> verifies submit_index,
  //       LinkCrmRelationships, RecordOpportunity (with required ownerPerson) & zero leaks!
  // =========================================================================
  // Advance Manner Coffee in Gateway to 'negotiation' to set up active backward-3 illegal CRM transition test
  const mannerBefore = await readOne('Opportunity', 'opp-opp_reczz28X70z0ZhHE');
  assert.equal(mannerBefore.properties.stage, 'lead');
  await action('AdvanceOpportunityStage', 'verify:setup:manner-to-negotiation', {
    opportunity: mannerBefore.ref,
    expectedRevision: mannerBefore.revision,
    stage: 'negotiation',
  });
  const mannerAtNegotiation = await readOne('Opportunity', 'opp-opp_reczz28X70z0ZhHE');
  assert.equal(mannerAtNegotiation.properties.stage, 'negotiation');

  const realTtl = await readFile(statePath, 'utf8');
  assert(realTtl.includes('of:acc_recvk7RE13eb36 a of:Account ;'), 'Expected NOVA Account block in state.ttl');
  assert(realTtl.includes('of:par_local-49552fa8092436b2c7e9 a of:Partner ;'), 'Expected McDonalds Partner block in state.ttl');
  assert(realTtl.includes('of:con_recvk7RKYTV5ix a of:Contact ;'), 'Expected NOVA Contact block in state.ttl');
  assert(realTtl.includes('of:opp_reczz28SPLyp1uT7 a of:Opportunity ;'), 'Expected Lucy Opportunity block in state.ttl');
  assert(realTtl.includes('of:opp_reczz28X6wdrpMSj a of:Opportunity ;'), 'Expected Walter Opportunity block in state.ttl');
  assert(realTtl.includes('of:opp_recvk7RPbPi1R4 a of:Opportunity ;'), 'Expected NOVA Won Opportunity block in state.ttl');

  let deltaTtl = realTtl;
  // 6a: Update NOVA Account industry & add alias (user_wins MUST preserve legalName & confirmationState='confirmed'!)
  deltaTtl = deltaTtl.replace(
    'of:acc_recvk7RE13eb36 a of:Account ;',
    'of:acc_recvk7RE13eb36 a of:Account ;\n    of:industry "保险科技与企业AI" ;\n    of:alias "暖哇保险科技" ;',
  );
  // 6b: Update McDonald's China Partner partnerStatus (洽谈中 -> 合作中) & cooperationMode
  deltaTtl = deltaTtl.replace(
    /(of:par_local-49552fa8092436b2c7e9 a of:Partner ;[\s\S]*?of:cooperationMode )"未定"([\s\S]*?of:partnerStatus )"洽谈中"/,
    '$1"API 直连试点"$2"合作中"',
  );
  // 6c: Update NOVA Contact jobTitle, add email (PII-sanitized into channelRef) & add 2nd M:N Partner org link
  deltaTtl = deltaTtl.replace(
    'of:con_recvk7RKYTV5ix a of:Contact ;',
    'of:con_recvk7RKYTV5ix a of:Contact ;\n    of:jobTitle "VP Engineering" ;\n    of:email "vp.delta.secret@example.com" ;\n    of:contactOfPartner of:par_local-d6740ac3e6db2b4e650b ;',
  );
  // 6d: Update Lucy Opportunity same-stage details (amount, winRate, nextAction)
  deltaTtl = deltaTtl.replace(
    /(of:opp_reczz28SPLyp1uT7 a of:Opportunity ;[\s\S]*?of:amountUSD )800000\.0/,
    '$1850000.0',
  );
  deltaTtl = deltaTtl.replace(
    /(of:opp_reczz28SPLyp1uT7 a of:Opportunity ;[\s\S]*?of:nextAction )"[^"]*"/,
    '$1"已确认 12 月上海访华试车清单与分包范围"',
  );
  deltaTtl = deltaTtl.replace(
    /(of:opp_reczz28SPLyp1uT7 a of:Opportunity ;[\s\S]*?of:winRate )40\.0/,
    '$155.0',
  );
  // 6e: Advance Walter Opportunity stage legally (SS_Lead -> SS_Qualified)
  deltaTtl = deltaTtl.replace(
    /(of:opp_reczz28X6wdrpMSj a of:Opportunity ;[\s\S]*?of:hasStage )of:SS_Lead/,
    '$1of:SS_Qualified',
  );
  // 6f (terminal tamper): Attempt terminal stage tamper on NOVA Phase 1 (SS_Won -> SS_Negotiation)
  deltaTtl = deltaTtl.replace(
    /(of:opp_recvk7RPbPi1R4 a of:Opportunity ;[\s\S]*?of:hasStage )of:SS_Won/,
    '$1of:SS_Negotiation',
  );
  // 6g: Append synthetic Account + Contact with raw PII + Opportunity
  deltaTtl += `

of:acc_synth_delta_001 a of:Account ;
    of:feishuRecordId "synth_delta_001" ;
    of:hasCustomerStatus of:CS_TargetCustomer ;
    of:hasPrimaryContact of:con_synth_delta_001 ;
    of:industry "AI/SaaS" ;
    of:sourceChannel "朋友介绍" ;
    of:customerType "软件企业" ;
    of:lastContactDate "2026-11-28"^^xsd:date ;
    of:name "合成增量测试公司" ;
    of:notes "私聊原话 手机 13800138000 wxid_secret_999 群 123456@chatroom" .

of:con_synth_delta_001 a of:Contact ;
    of:contactOfAccount of:acc_synth_delta_001 ;
    of:contactValidity of:CV_Reachable ;
    of:email "secret.person@example.com" ;
    of:feishuOpenId "ou_secret_delta_001" ;
    of:feishuRecordId "con_synth_delta_001" ;
    of:name "增量测试联系人" ;
    of:role "CTO（微信 wxid_secret_999 手机 13800138000）" ;
    of:wechatId "wxid_secret_999" .

of:opp_synth_delta_001 a of:Opportunity ;
    of:feishuRecordId "opp_synth_delta_001" ;
    of:opportunityOfAccount of:acc_synth_delta_001 ;
    of:hasStage of:SS_Lead ;
    of:opportunityType of:OT_Sales ;
    of:amountUSD 120000.0 ;
    of:currency "USD" ;
    of:pricingStatus of:PS_Priced ;
    of:winRate 25.0 ;
    of:name "合成增量测试商机" ;
    of:nextAction "联系增量测试联系人（邮箱 secret.person@example.com）安排架构评审" .
`;
  const deltaStatePath = join(workDir, 'delta-state.ttl');
  await writeFile(deltaStatePath, deltaTtl, 'utf8');

  const deltaApplyReport = await runSyncCli([
    '--state', deltaStatePath,
    '--apply',
    '--gateway', gatewayUrl,
    '--checkpoint', checkpointPath,
  ], { MDN_CRM_SYNC_TOKEN: crmSyncToken });

  assert.equal(deltaApplyReport.status, 'ok');
  assert.equal(deltaApplyReport.errors.length, 0);
  // Plan summary verification:
  //   Orgs: 1 create + 2 updates via CrmOrganizationSource submit_index (3 rows, offset 1)
  //   Persons: 1 create + 1 update via CrmPersonSource submit_index (2 rows, offset 2) + 2 LinkCrmRelationships
  //   Opps: 1 create (RecordOpportunity) + 1 same-stage update (UpdateOpportunityDetails) + 1 legal stage advance (AdvanceOpportunityStage)
  //   Illegal transitions: 2 (Manner Coffee negotiation->lead + NOVA Phase 1 won->negotiation)
  assert.equal(deltaApplyReport.planSummary.createsByType.Organization, 1);
  assert.equal(deltaApplyReport.planSummary.updatesByType.Organization, 2);
  assert.equal(deltaApplyReport.planSummary.createsByType.Person, 1);
  assert.equal(deltaApplyReport.planSummary.updatesByType.Person, 1);
  assert.equal(deltaApplyReport.planSummary.createsByType.Opportunity, 1);
  assert.equal(deltaApplyReport.planSummary.updatesByType.Opportunity, 1);
  assert.equal(deltaApplyReport.planSummary.stageAdvances, 1);
  assert.equal(deltaApplyReport.planSummary.illegalTransitionsCount, 2);
  assert.equal(deltaApplyReport.executedIndexRowsBySource[CRM_ORG_SOURCE], 3);
  assert.equal(deltaApplyReport.executedIndexRowsBySource[CRM_PERSON_SOURCE], 2);
  assert.equal(deltaApplyReport.streamOffsets[CRM_ORG_SOURCE], initialOrgTxCount + 1);
  assert.equal(deltaApplyReport.streamOffsets[CRM_PERSON_SOURCE], 2);
  assert.equal(deltaApplyReport.executedByAction.LinkCrmRelationships, 2);
  assert.equal(deltaApplyReport.executedByAction.RecordOpportunity, 1);
  assert.equal(deltaApplyReport.executedByAction.UpdateOpportunityDetails, 1);
  assert.equal(deltaApplyReport.executedByAction.AdvanceOpportunityStage, 1);

  // Verify 6a: NOVA confirmed legalName & confirmationState='confirmed' SURVIVED submit_index re-ingest under user_wins!
  const novaOrgAfter = await readOne('Organization', 'org-acc_recvk7RE13eb36');
  assert.equal(novaOrgAfter.properties.industry, '保险科技与企业AI');
  assert(novaOrgAfter.properties.aliases.includes('暖哇保险科技'));
  assert(novaOrgAfter.properties.aliases.includes('NOVA'));
  assert.equal(
    novaOrgAfter.properties.legalName,
    'Nova Technology International Limited / 暖哇科技國際有限公司',
    'user_wins 必须在 submit_index 重新入库后完整保护已确认的 legalName',
  );
  assert.equal(
    novaOrgAfter.properties.confirmationState,
    'confirmed',
    'user_wins 必须在 submit_index 重新入库后完整保护 confirmationState=confirmed',
  );

  // Verify 6b: McDonald's China updated structured partnerStatus='active' & cooperationMode with zero Kitchen Sink
  const mcdonaldsAfter = await readOne('Organization', 'org-par_local-49552fa8092436b2c7e9');
  assert.equal(mcdonaldsAfter.properties.partnerStatus, 'active');
  assert.equal(mcdonaldsAfter.properties.customerStatus, undefined);
  assert.equal(mcdonaldsAfter.properties.cooperationMode, 'API 直连试点');
  assert.equal(mcdonaldsAfter.properties.notes, undefined);

  // Verify 6c: NOVA contact updated roleTitle, sanitized channelRef & M:N organizations now has 2 orgs via LinkCrmRelationships!
  const novaContactAfter = await readOne('Person', 'person-con_recvk7RKYTV5ix');
  assert(novaContactAfter.properties.roleTitle?.includes('VP Engineering'));
  assert(novaContactAfter.properties.channelRef?.includes('email'));
  assert.deepEqual(scanSensitiveLeakage(novaContactAfter, 'nova_contact_after'), []);
  const novaContactOrgsAfter = await follow(novaContactAfter.ref, 'organizations', 'Organization');
  assert.deepEqual(
    novaContactOrgsAfter.map(o => o.ref.id).sort(),
    ['org-acc_recvk7RE13eb36', 'org-par_local-d6740ac3e6db2b4e650b'],
  );

  // Verify 6d: Lucy Opportunity same-stage update persisted cleanly via UpdateOpportunityDetails!
  const lucyOppAfter = await readOne('Opportunity', 'opp-opp_reczz28SPLyp1uT7');
  assert.equal(lucyOppAfter.properties.stage, 'qualified');
  assert.equal(lucyOppAfter.properties.amount, 850000);
  assert.equal(lucyOppAfter.properties.currency, 'USD');
  assert.equal(lucyOppAfter.properties.winRate, 55);
  assert.equal(lucyOppAfter.properties.nextAction, '已确认 12 月上海访华试车清单与分包范围');
  assert.equal(lucyOppAfter.properties.recordedAt, lucyOppBefore.properties.recordedAt);

  // Verify 6e: Walter legal stage advance + OpportunityStageLog Machinery lineage!
  const advancedOpp = await readOne('Opportunity', 'opp-opp_reczz28X6wdrpMSj');
  assert.equal(advancedOpp.properties.stage, 'qualified');
  const walterStageLogs = await follow(advancedOpp.ref, 'stageLogs', 'OpportunityStageLog');
  assert.deepEqual(walterStageLogs.map(row => row.properties.newState).sort(), ['lead', 'qualified']);

  // Verify 6f: BOTH illegal CRM transitions NOT written & reported with reason='illegal_transition'!
  assert.equal(deltaApplyReport.illegalTransitions.length, 2);
  const mannerIllegal = deltaApplyReport.illegalTransitions.find(t => t.id === 'opp-opp_reczz28X70z0ZhHE');
  assert(mannerIllegal, 'Expected active backward-3 illegal_transition report entry for Manner Coffee');
  assert.equal(mannerIllegal.reason, 'illegal_transition');
  assert.equal(mannerIllegal.fromStage, 'negotiation');
  assert.equal(mannerIllegal.toStage, 'lead');
  const mannerAfter = await readOne('Opportunity', 'opp-opp_reczz28X70z0ZhHE');
  assert.equal(mannerAfter.properties.stage, 'negotiation', 'Illegal backward-3 CRM transition must NOT overwrite stage');
  assert.equal(mannerAfter.revision, mannerAtNegotiation.revision);

  const novaIllegal = deltaApplyReport.illegalTransitions.find(t => t.id === 'opp-opp_recvk7RPbPi1R4');
  assert(novaIllegal, 'Expected terminal tamper illegal_transition report entry for NOVA Phase 1');
  assert.equal(novaIllegal.reason, 'illegal_transition');
  assert.equal(novaIllegal.fromStage, 'won');
  assert.equal(novaIllegal.toStage, 'negotiation');
  const novaOppAfter = await readOne('Opportunity', 'opp-opp_recvk7RPbPi1R4');
  assert.equal(novaOppAfter.properties.stage, 'won');
  assert.equal(novaOppAfter.properties.confirmationState, 'confirmed');

  // Verify 6g: Synthetic new Account + Contact + Opportunity have canonical links and ZERO PII leakage!
  const synthPerson = await readOne('Person', 'person-con_synth_delta_001');
  assert.equal(synthPerson.properties.channelRef, 'crm:con_synth_delta_001:channels=email,feishu,wechat');
  assert.deepEqual(scanSensitiveLeakage(synthPerson, 'synth_person'), []);
  const synthPersonOrgs = await follow(synthPerson.ref, 'organizations', 'Organization');
  assert.deepEqual(synthPersonOrgs.map(o => o.ref.id), ['org-acc_synth_delta_001']);

  const synthOrg = await readOne('Organization', 'org-acc_synth_delta_001');
  assert.equal(synthOrg.properties.industry, 'AI/SaaS');
  assert.equal(synthOrg.properties.sourceChannel, '朋友介绍');
  assert.equal(synthOrg.properties.customerType, '软件企业');
  assert.equal(synthOrg.properties.notes, undefined);
  assert.deepEqual(scanSensitiveLeakage(synthOrg, 'synth_org'), []);

  const synthOpp = await readOne('Opportunity', 'opp-opp_synth_delta_001');
  assert.equal(synthOpp.properties.amount, 120000);
  assert.equal(synthOpp.properties.currency, 'USD');
  assert.deepEqual(scanSensitiveLeakage(synthOpp, 'synth_opp'), []);
  assert.equal((await follow(synthOpp.ref, 'ownerPerson', 'Person'))[0]?.ref.id, 'person-sonic');
  assert.equal((await follow(synthOpp.ref, 'organization', 'Organization'))[0]?.ref.id, 'org-acc_synth_delta_001');
  assert.equal((await follow(synthOpp.ref, 'primaryContact', 'Person'))[0]?.ref.id, 'person-con_synth_delta_001');

  // Verify missing-checkpoint protection on already-occupied stream (fails cleanly, never guesses offsets)
  const noCkptTtl = deltaTtl.replace(
    'of:industry "AI/SaaS" ;',
    'of:industry "AI/SaaS Enterprise" ;',
  );
  const noCkptStatePath = join(workDir, 'no-ckpt-state.ttl');
  await writeFile(noCkptStatePath, noCkptTtl, 'utf8');
  const missingCkptFail = await runSyncCliExpectFailure([
    '--state', noCkptStatePath,
    '--apply',
    '--gateway', gatewayUrl,
  ], { MDN_CRM_SYNC_TOKEN: crmSyncToken });
  assert(/checkpoint|offset/i.test(missingCkptFail.stderr), `Expected actionable checkpoint/offset error, got: ${missingCkptFail.stderr}`);

  // Re-running --force --apply on the same delta state.ttl with checkpoint must be 100% idempotent (0 writes)
  const postDeltaForceReport = await runSyncCli([
    '--state', deltaStatePath,
    '--apply',
    '--force',
    '--gateway', gatewayUrl,
    '--checkpoint', checkpointPath,
  ], { MDN_CRM_SYNC_TOKEN: crmSyncToken });
  assert.equal(postDeltaForceReport.status, 'ok');
  assert.equal(postDeltaForceReport.executedWrites, 0);
  assert.equal(postDeltaForceReport.illegalTransitions.length, 2);
  assert.equal(postDeltaForceReport.errors.length, 0);

  // =========================================================================
  // Step 7: Single Writer Guard — NOVA closed Project/Commitments & EIGOS untouched!
  // =========================================================================
  const novaAfter = await readOne('Project', 'proj-nova-phase1');
  const eigosAfter = await readOne('Project', 'proj-eigos');
  const commitmentsAfter = await query('Commitment');
  const reviewsAfter = await query('AcceptanceReview');
  const projectsAfter = await query('Project');

  assert.equal(projectsAfter.length, 2, 'CRM sync must NEVER create or delete Projects');
  assert.deepEqual(novaAfter, novaBefore, 'NOVA Project must remain completely untouched by CRM sync');
  assert.deepEqual(eigosAfter, eigosBefore, 'EIGOS Project must remain completely untouched by CRM sync');
  assert.deepEqual(commitmentsAfter, commitmentsBefore, 'Commitments must remain completely untouched by CRM sync');
  assert.deepEqual(reviewsAfter, reviewsBefore, 'AcceptanceReviews must remain completely untouched by CRM sync');
  assert.equal(novaAfter.properties.acceptanceStage, 'accepted');
  assert(commitmentsAfter.every(c => c.properties.state === 'fulfilled'));

  // =========================================================================
  // Step 8: Least-Privilege `crm_sync` Behind Real `resident-host.mjs` `createPolicyMiddleware`
  //         - Direct Project query remains 403 (`crm_sync` denied Project)
  //         - `sync-crm-state.mjs --apply` succeeds with `projectCrossReferenceSkippedByPolicy === true`
  //         - `sync-crm-state.mjs --apply --force` stays 0-write idempotent despite `Person.channelRef` redaction (`null`)
  // =========================================================================
  const matrix = JSON.parse(await readFile(join(foundryDir, 'pa', 'mcp-permissions-matrix.json'), 'utf8'));
  const verifyPolicyToken = async token => {
    const p = principals.get(token);
    if (!p) throw new Error('Invalid access token');
    return p;
  };
  const policyGatewayHost = createHostApp(config, db, capabilities, model.document.id, verifyPolicyToken);
  const dbReader = createDbPolicyReader(db, policyGatewayHost.metadata, model.document.id);
  const policyApp = express();
  policyApp.use(express.json({ limit: '2mb' }));
  policyApp.use(createPolicyMiddleware(verifyPolicyToken, matrix, model.document.id, model.document.version, { dbReader, model }));
  policyApp.use(policyGatewayHost.app);
  policyServer = policyApp.listen(0, '127.0.0.1');
  await once(policyServer, 'listening');
  const policyGatewayUrl = `http://127.0.0.1:${policyServer.address().port}`;

  // Confirm direct `POST /ontology/query { type: 'Project' }` with `crm_sync` token STILL returns 403!
  const directProjectDenyRes = await fetch(`${policyGatewayUrl}/ontology/query`, {
    method: 'POST',
    headers: { authorization: `Bearer ${crmSyncToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query: { type: 'Project' } }),
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(directProjectDenyRes.status, 403, 'crm_sync must remain denied 403 on direct Project query');

  // Confirm Person.channelRef is redacted to null through createPolicyMiddleware for crm_sync
  const redactedPersonRes = await fetch(`${policyGatewayUrl}/ontology/query`, {
    method: 'POST',
    headers: { authorization: `Bearer ${crmSyncToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query: { type: 'Person', where: { id: 'person-con_synth_delta_001' } } }),
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(redactedPersonRes.status, 200);
  const redactedPersonJson = await redactedPersonRes.json();
  assert.equal(redactedPersonJson.items?.[0]?.properties?.channelRef, null, 'crm_sync must see redacted channelRef=null');

  // Copy converged checkpoint & apply a real delta through policyGatewayUrl using crm-sync-ingest token
  const policyCheckpointPath = join(workDir, 'crm-sync-policy-checkpoint.json');
  await copyFile(checkpointPath, policyCheckpointPath);
  const policyDeltaTtl = deltaTtl.replace(
    'of:customerType "软件企业" ;',
    'of:customerType "AI原生软件企业" ;',
  );
  const policyStatePath = join(workDir, 'policy-delta-state.ttl');
  await writeFile(policyStatePath, policyDeltaTtl, 'utf8');

  const policyApplyReport = await runSyncCli([
    '--state', policyStatePath,
    '--apply',
    '--gateway', policyGatewayUrl,
    '--checkpoint', policyCheckpointPath,
  ], { MDN_CRM_SYNC_TOKEN: crmSyncToken });
  assert.equal(policyApplyReport.status, 'ok');
  assert.equal(policyApplyReport.errors.length, 0);
  assert.equal(policyApplyReport.projectCrossReferenceSkippedByPolicy, true);
  assert.equal(policyApplyReport.executedWrites, 1);

  // Second pass with --apply --force behind createPolicyMiddleware MUST be 0-write idempotent!
  const policyForceReport = await runSyncCli([
    '--state', policyStatePath,
    '--apply',
    '--force',
    '--gateway', policyGatewayUrl,
    '--checkpoint', policyCheckpointPath,
  ], { MDN_CRM_SYNC_TOKEN: crmSyncToken });
  assert.equal(policyForceReport.status, 'ok');
  assert.equal(policyForceReport.errors.length, 0);
  assert.equal(policyForceReport.projectCrossReferenceSkippedByPolicy, true);
  assert.equal(policyForceReport.executedWrites, 0, `Expected 0 writes on crm_sync --force, got ${JSON.stringify(policyForceReport.planSummary)}`);
  assert.equal(policyForceReport.planSummary.updatesByType.Person, 0, 'Redacted channelRef=null must not trigger spurious Person update');

  console.log(JSON.stringify({
    status: 'ok',
    ontology: model.document.id,
    version: model.document.version,
    release: published.release,
    realStateSha256: firstApplyReport.stateSha256,
    parsedCounts: dryRunReport.parsedCounts,
    checks: {
      dryRunZeroWritesAndZeroLeaks: true,
      firstApplyPersonsIngestedViaSubmitIndexAndLinked: {
        organizations: orgsAfterFirst.length,
        persons: personsAfterFirst.length,
        excludedNonBusinessContacts: dryRunReport.excludedNonBusinessContacts.length,
        opportunities: oppsAfterFirst.length,
        personIndexTxOffset: personInitTx.offset,
        linkCrmRelationshipsCalls: firstApplyReport.executedByAction.LinkCrmRelationships,
        didiDualIdentityContactLinkedTo: didiContactOrgs[0]?.ref.id,
        novaContactLinkedTo: novaContactOrgs[0]?.ref.id,
      },
      structuredFieldsZeroKitchenSinkVerified: {
        mcdonaldsPartnerStatus: mcdonaldsOrg.properties.partnerStatus,
        didiIndustry: didiOrg.properties.industry,
        didiPartnerStatus: didiOrg.properties.partnerStatus,
        lucyAmount: lucyOppBefore.properties.amount,
        lucyCurrency: lucyOppBefore.properties.currency,
      },
      secondApplyCheckpointSkipped: {
        status: secondApplyReport.status,
        skippedByCheckpoint: secondApplyReport.skippedByCheckpoint,
        executedWrites: secondApplyReport.executedWrites,
      },
      forceApplyIdempotentZeroDuplicates: {
        status: forceApplyReport.status,
        executedWrites: forceApplyReport.executedWrites,
        errors: forceApplyReport.errors.length,
      },
      incrementalDeltaUserWinsAndIllegalTransitions: {
        executedIndexRowsBySource: deltaApplyReport.executedIndexRowsBySource,
        streamOffsets: deltaApplyReport.streamOffsets,
        executedByAction: deltaApplyReport.executedByAction,
        novaIndustryUpdated: novaOrgAfter.properties.industry,
        novaLegalNameSurvivedUserWins: novaOrgAfter.properties.legalName,
        novaConfirmationStateSurvivedUserWins: novaOrgAfter.properties.confirmationState,
        mcdonaldsPartnerStatusUpdated: mcdonaldsAfter.properties.partnerStatus,
        novaContactMnOrgCount: novaContactOrgsAfter.length,
        lucyUpdatedAmount: lucyOppAfter.properties.amount,
        lucyUpdatedWinRate: lucyOppAfter.properties.winRate,
        walterStageAdvanced: advancedOpp.properties.stage,
        walterStageLogsCount: walterStageLogs.length,
        illegalTransitionsBlocked: deltaApplyReport.illegalTransitions.map(t => ({
          id: t.id,
          fromStage: t.fromStage,
          toStage: t.toStage,
          reason: t.reason,
        })),
        synthOrgCreated: synthOrg.ref.id,
        synthPersonCreatedAndLinked: synthPerson.ref.id,
        synthOppCreatedAndLinked: synthOpp.ref.id,
        missingCheckpointOffsetConflictRejected: true,
        postDeltaForceWrites: postDeltaForceReport.executedWrites,
      },
      singleWriterProtected: {
        projectsCount: projectsAfter.length,
        novaProjectUntouched: true,
        eigosProjectUntouched: true,
        commitmentsUntouched: commitmentsAfter.length,
        reviewsUntouched: reviewsAfter.length,
      },
      policyMiddlewareLeastPrivilegeCrmSync: {
        directProjectQueryStatus: directProjectDenyRes.status,
        projectCrossReferenceSkippedByPolicy: policyApplyReport.projectCrossReferenceSkippedByPolicy,
        applyExecutedWrites: policyApplyReport.executedWrites,
        forceApplyExecutedWrites: policyForceReport.executedWrites,
        forcePersonUpdates: policyForceReport.planSummary.updatesByType.Person,
      },
      zeroSensitiveLeakage: true,
    },
  }, null, 2));
}

try {
  await verify();
} finally {
  if (indexerAbort) {
    indexerAbort.abort();
    await indexerTask?.catch(() => {});
  }
  if (policyServer?.listening) await new Promise(resolve => policyServer.close(resolve));
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  try {
    if (db) await db.query('DROP SCHEMA IF EXISTS ' + db.schema + ' CASCADE');
  } finally {
    try {
      await db?.close();
    } finally {
      await rm(workDir, { recursive: true, force: true });
      if (containerId) {
        try { execFileSync('docker', ['stop', containerId], { stdio: 'ignore' }); } catch { /* ignore */ }
      }
    }
  }
}
