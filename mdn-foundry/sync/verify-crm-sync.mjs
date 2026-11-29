#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { DEFAULT_STATE_PATH, scanSensitiveLeakage } from './sync-crm-state.mjs';

const execFileAsync = promisify(execFile);

const syncDir = dirname(fileURLToPath(import.meta.url));
const foundryDir = resolve(syncDir, '..');
const defaultEngineDir = '/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine';
const defaultSeedPath = join(foundryDir, 'data', 'initial-ledger-seed.json');
const syncScriptPath = join(syncDir, 'sync-crm-state.mjs');

function parseArgs(argv) {
  let engineDirectory = defaultEngineDir;
  let statePath = DEFAULT_STATE_PATH;
  let seedPath = defaultSeedPath;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--state') statePath = resolve(argv[++i] ?? '');
    else if (arg === '--seed') seedPath = resolve(argv[++i] ?? '');
    else if (!arg.startsWith('--')) engineDirectory = resolve(arg);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return { engineDirectory, statePath, seedPath };
}

const { engineDirectory, statePath, seedPath } = parseArgs(process.argv.slice(2));

const fromEngine = path => import(pathToFileURL(resolve(engineDirectory, path)).href);
const engineRequire = createRequire(resolve(engineDirectory, 'apps/gateway/host.js'));
const importEngineDep = async name => import(pathToFileURL(engineRequire.resolve(name)).href);

const [
  { loadInstallation },
  { Database },
  { Metadata },
  { Access, businessGrants, setGrants },
  { createHostApp },
  { readConfig },
  pgModule,
] = await Promise.all([
  fromEngine('packages/runtime/installation.js'),
  fromEngine('packages/runtime/database.js'),
  fromEngine('packages/runtime/metadata.js'),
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
      return true;
    }),
  );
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

const seed = JSON.parse(await readFile(seedPath, 'utf8'));
const workDir = await mkdtemp(join(tmpdir(), 'mdn-crm-sync-verify-'));
const installDir = join(workDir, 'installation');
const checkpointPath = join(workDir, 'crm-sync-checkpoint.json');
let db;
let server;
let containerId;

try {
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
  assert.equal(model.document.version, '0.3.0');

  db = new Database(
    databaseUrl,
    'eigos_mdn_crmsync_' + randomUUID().replaceAll('-', ''),
    installation.runtimeId('mdn-company-crm-sync-verify'),
  );
  await db.initialize();

  const publisher = { owner: 'sync-verify-publisher', scopes: [] };
  await setGrants(db, publisher.owner, [{ resource: model.document.id, permission: 'manage_definition' }]);
  const capabilities = installation.assemble(db);
  const published = await new Metadata(db, model.document.id)
    .publish(model.document, capabilities, await Access.load(db, publisher));

  const owner = 'mdn-company-operator';
  await setGrants(db, owner, businessGrants(model));

  const operatorToken = 'verify-operator-token';
  const principals = new Map([
    [operatorToken, { owner, scopes: ['ontology:read', 'ontology:write'], clientId: 'mdn-crm-sync-verifier' }],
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

  async function call(path, body) {
    const res = await fetch(`${gatewayUrl}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${operatorToken}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const data = await res.json();
    assert.equal(res.status, 200, `${path} expected 200, got ${res.status}: ${JSON.stringify(data)}`);
    return data;
  }

  const action = (name, requestId, input) => call('/ontology/actions', { action: name, requestId, input });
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

  // =========================================================================
  // Step 1: Seed baseline ledger (initial-ledger-seed.json 0.3.0: Orgs, Persons, Opps, NOVA & EIGOS)
  // =========================================================================
  const orgRefs = new Map();
  for (const org of seed.organizations ?? []) {
    const aliases = Array.isArray(org.aliases) ? org.aliases.filter(a => typeof a === 'string' && a.trim()) : undefined;
    const mergedSources = Array.isArray(org.additionalProvenance) && org.additionalProvenance.length > 0
      ? `归并来源: ${org.additionalProvenance.map(p => p.sourceId).filter(Boolean).join(', ')}`
      : undefined;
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
      notes: org.notes ?? mergedSources,
      ...extractProvenance(org.provenance),
    }));
    orgRefs.set(org.id, ref);
  }

  const personRefs = new Map();
  for (const person of seed.persons ?? []) {
    const organizations = (person.organizationIds ?? [])
      .filter(oid => orgRefs.has(oid))
      .map(oid => orgRefs.get(oid));
    const ref = await action('RegisterPerson', `seed:person:${person.id}`, compact({
      id: person.id,
      name: person.name,
      organizations: organizations.length ? organizations : undefined,
      roleTitle: person.roleTitle,
      contactValidity: person.contactValidity,
      channelRef: person.channelRef,
      ...extractProvenance(person.provenance),
    }));
    personRefs.set(person.id, ref);
  }

  const oppRefs = new Map();
  for (const opp of seed.opportunities ?? []) {
    const organization = opp.organizationId ? orgRefs.get(opp.organizationId) : undefined;
    const ownerPerson = opp.ownerPersonId ? personRefs.get(opp.ownerPersonId) : undefined;
    const ref = await action('RecordOpportunity', `seed:opp:${opp.id}`, compact({
      id: opp.id,
      name: opp.name,
      stage: opp.stage,
      primaryOwner: opp.primaryOwner,
      organization,
      ownerPerson,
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
    const clientOrgId = proj.commissionerOrgId ?? proj.clientOrganizationId;
    const clientOrganization = clientOrgId && orgRefs.has(clientOrgId) ? orgRefs.get(clientOrgId) : undefined;
    const businessOwnerOrg = proj.businessOwnerOrgId && orgRefs.has(proj.businessOwnerOrgId)
      ? orgRefs.get(proj.businessOwnerOrgId)
      : undefined;
    const primaryOwnerPerson = proj.primaryOwnerPersonId && personRefs.has(proj.primaryOwnerPersonId)
      ? personRefs.get(proj.primaryOwnerPersonId)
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
      businessOwner: proj.businessOwner,
      primaryOwner: proj.primaryOwner,
      commissioner: proj.commissioner,
      executor: proj.executor,
      dataScope: proj.dataScope,
      ipReusePolicy: proj.ipReusePolicy,
      commercialStage: proj.commercialStage,
      deliveryStage: proj.deliveryStage,
      deploymentStage: proj.deploymentStage,
      acceptanceStage: proj.acceptanceStage,
      billingStage: proj.billingStage,
      clientOrganization,
      originOpportunity,
      businessOwnerOrg,
      primaryOwnerPerson,
      ...extractProvenance(proj.provenance),
    }));
    projectRefs.set(proj.id, ref);
  }

  for (const c of seed.commitments ?? []) {
    const project = projectRefs.get(c.projectId);
    const ownerPerson = c.ownerPersonId ? personRefs.get(c.ownerPersonId) : undefined;
    const commitmentRef = await action('RecordCommitment', `seed:commit:${c.id}`, compact({
      project,
      id: c.id,
      name: c.name,
      recipient: c.recipient,
      primaryOwner: c.primaryOwner,
      ownerPerson,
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
      const reviewerPerson = c.acceptanceReview.reviewerPersonId
        ? personRefs.get(c.acceptanceReview.reviewerPersonId)
        : undefined;
      await action('RecordAcceptance', `seed:accept:${c.id}:${c.deliverableVersion.version}`, compact({
        commitment: commitmentRef,
        expectedRevision: cur.revision,
        delivery: deliveryRef,
        result: c.acceptanceReview.result,
        reviewer: c.acceptanceReview.reviewer,
        reviewerPerson,
        authorityBasis: c.acceptanceReview.authorityBasis,
        decisionEvidence: sanitizeEvidence(c.acceptanceReview.decisionEvidence),
      }));
    }
  }

  // Snapshot NOVA & EIGOS & confirmed NOVA Organization before any CRM sync
  const novaBefore = await readOne('Project', 'proj-nova-phase1');
  const eigosBefore = await readOne('Project', 'proj-eigos');
  const novaOrgBefore = await readOne('Organization', 'org-acc_recvk7RE13eb36');
  const lucyOppBefore = await readOne('Opportunity', 'opp-opp_reczz28SPLyp1uT7');
  const commitmentsBefore = await query('Commitment');
  const reviewsBefore = await query('AcceptanceReview');
  const seedOrgCount = (await query('Organization')).length;
  const seedPersonCount = (await query('Person')).length;
  const seedOppCount = (await query('Opportunity')).length;
  assert.equal(seedOrgCount, 47);
  assert.equal(seedPersonCount, 1);
  assert.equal(seedOppCount, 35);

  // =========================================================================
  // Step 2: Dry-run against real state.ttl + live seeded Gateway
  // =========================================================================
  const dryRunReport = await runSyncCli([
    '--state', statePath,
    '--dry-run',
    '--gateway', gatewayUrl,
    '--token', operatorToken,
    '--checkpoint', checkpointPath,
  ]);

  assert.equal(dryRunReport.status, 'ok');
  assert.equal(dryRunReport.mode, 'dry-run');
  assert.equal(dryRunReport.errors.length, 0);
  assert.equal(dryRunReport.desensitizationPassed, true);
  assert.equal(dryRunReport.executedWrites, 0);
  assert.equal(dryRunReport.parsedCounts.accounts, 35);
  assert.equal(dryRunReport.parsedCounts.partners, 13);
  assert.equal(dryRunReport.parsedCounts.dualIdentityMerged, 3);
  assert.equal(dryRunReport.parsedCounts.organizationsCanonical, 45);
  assert.equal(dryRunReport.parsedCounts.contacts, 46);
  assert.equal(dryRunReport.parsedCounts.opportunities, 34);
  assert.equal(dryRunReport.parsedCounts.deliveries, 4);
  assert.equal(dryRunReport.parsedCounts.activities, 95);
  // All 45 CRM orgs & 34 CRM opps already match seed 0.3.0 -> 0 org/opp creates & 0 spurious updates!
  assert.equal(dryRunReport.planSummary.createsByType.Organization, 0);
  assert.equal(dryRunReport.planSummary.updatesByType.Organization, 0);
  assert.equal(dryRunReport.planSummary.createsByType.Opportunity, 0);
  assert.equal(dryRunReport.planSummary.updatesByType.Opportunity, 0);
  assert.equal(dryRunReport.planSummary.stageAdvances, 0);
  assert.equal(dryRunReport.planSummary.createsByType.Person, dryRunReport.parsedCounts.personsMapped);
  assert.equal(dryRunReport.parsedCounts.personsMapped + dryRunReport.parsedCounts.contactsExcludedNonBusiness, 46);
  // Delivery Single Writer check: 3 cancelled/lost excluded + 1 NOVA confirmed readonly
  assert.equal(dryRunReport.deliveryCandidates.length, 4);
  assert.equal(
    dryRunReport.deliveryCandidates.filter(d => d.disposition === 'excluded_historical_lost_or_cancelled').length,
    3,
  );
  const novaDeliveryCandidate = dryRunReport.deliveryCandidates.find(d => d.sourceId === 'del_recvlIDdQQPRak');
  assert.equal(novaDeliveryCandidate?.disposition, 'already_confirmed_in_foundry_readonly');
  assert.equal(novaDeliveryCandidate?.matchedProjectId, 'proj-nova-phase1');
  // Dry-run must NOT write to Gateway
  assert.equal((await query('Person')).length, seedPersonCount);

  // =========================================================================
  // Step 3: First --apply (fills CRM Persons via SyncPersonFromSource, 0 duplicate Orgs/Opps, writes checkpoint)
  // =========================================================================
  const firstApplyReport = await runSyncCli([
    '--state', statePath,
    '--apply',
    '--gateway', gatewayUrl,
    '--token', operatorToken,
    '--checkpoint', checkpointPath,
  ]);

  assert.equal(firstApplyReport.status, 'ok');
  assert.equal(firstApplyReport.errors.length, 0);
  assert.equal(firstApplyReport.skippedByCheckpoint, false);
  assert.equal(firstApplyReport.executedWrites, dryRunReport.parsedCounts.personsMapped);
  assert.equal(firstApplyReport.executedByAction.SyncPersonFromSource, dryRunReport.parsedCounts.personsMapped);
  assert.equal(firstApplyReport.executedByAction.SyncOrganizationFromSource ?? 0, 0);
  assert.equal(firstApplyReport.executedByAction.SyncOpportunityFromSource ?? 0, 0);

  const orgsAfterFirst = await query('Organization');
  const personsAfterFirst = await query('Person');
  const oppsAfterFirst = await query('Opportunity');
  assert.equal(orgsAfterFirst.length, seedOrgCount, 'Organization count must not duplicate seed records');
  assert.equal(oppsAfterFirst.length, seedOppCount, 'Opportunity count must not duplicate seed records');
  assert.equal(personsAfterFirst.length, seedPersonCount + dryRunReport.parsedCounts.personsMapped);

  // Verify M:N PersonOrganization links work (nav name: organizations; including merged dual-identity Didi contact!)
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

  // Verify ZERO sensitive leakage in ALL stored Gateway objects (Person, Organization, Opportunity)
  assert.deepEqual(scanSensitiveLeakage(personsAfterFirst, 'stored_persons'), []);
  assert.deepEqual(scanSensitiveLeakage(orgsAfterFirst, 'stored_orgs'), []);
  assert.deepEqual(scanSensitiveLeakage(oppsAfterFirst, 'stored_opps'), []);

  // Verify checkpoint persisted with stateSha256 & entityDigests
  const savedCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8'));
  assert.equal(savedCheckpoint.stateSha256, firstApplyReport.stateSha256);
  assert.equal(savedCheckpoint.counts.persons, dryRunReport.parsedCounts.personsMapped);
  assert.deepEqual(scanSensitiveLeakage(savedCheckpoint, 'checkpoint'), []);

  // =========================================================================
  // Step 4: Second --apply (same state.ttl -> checkpoint short-circuits with 0 writes)
  // =========================================================================
  const secondApplyReport = await runSyncCli([
    '--state', statePath,
    '--apply',
    '--gateway', gatewayUrl,
    '--token', operatorToken,
    '--checkpoint', checkpointPath,
  ]);
  assert.equal(secondApplyReport.status, 'up_to_date');
  assert.equal(secondApplyReport.skippedByCheckpoint, true);
  assert.equal(secondApplyReport.executedWrites, 0);
  assert.equal(secondApplyReport.errors.length, 0);

  // =========================================================================
  // Step 5: Third --force --apply (reconciles live Gateway -> 0 writes, 0 duplicates, 0 errors)
  // =========================================================================
  const forceApplyReport = await runSyncCli([
    '--state', statePath,
    '--apply',
    '--force',
    '--gateway', gatewayUrl,
    '--token', operatorToken,
    '--checkpoint', checkpointPath,
  ]);
  assert.equal(forceApplyReport.status, 'ok');
  assert.equal(forceApplyReport.skippedByCheckpoint, false);
  assert.equal(forceApplyReport.executedWrites, 0);
  assert.equal(forceApplyReport.errors.length, 0);
  assert.equal((await query('Organization')).length, seedOrgCount);
  assert.equal((await query('Person')).length, seedPersonCount + dryRunReport.parsedCounts.personsMapped);
  assert.equal((await query('Opportunity')).length, seedOppCount);

  // =========================================================================
  // Step 6: Comprehensive MDNCompany 0.3.0 Incremental Delta Test on temp copy of state.ttl
  //   6a. Updates EXISTING confirmed Organization (NOVA: industry + alias) -> verifies confirmed legalName & confirmationState NEVER clobbered!
  //   6b. Updates EXISTING Partner (McDonald's China: partnerStatus 洽谈中->合作中, cooperationMode) -> maps to structured partnerStatus='active', zero Kitchen Sink!
  //   6c. Updates EXISTING Person (NOVA contact: jobTitle + email + 2nd M:N org link) -> verifies M:N PersonOrganization & PII sanitization!
  //   6d. Updates EXISTING same-stage Opportunity (Lucy: amount 800000->850000, winRate 40->55, nextAction) -> verifies SyncOpportunityFromSource!
  //   6e. Advances EXISTING Opportunity stage (Walter: SS_Lead->SS_Qualified) -> verifies AdvanceOpportunityStage + OpportunityStageLog Machinery!
  //   6f. Attempts to mutate terminal Opportunity (NOVA Phase 1: SS_Won->SS_Negotiation) -> verifies terminal lock protects won!
  //   6g. Creates NEW Account + Contact containing raw PII -> verifies structured fields & zero leaks!
  // =========================================================================
  const realTtl = await readFile(statePath, 'utf8');
  assert(realTtl.includes('of:acc_recvk7RE13eb36 a of:Account ;'), 'Expected NOVA Account block in state.ttl');
  assert(realTtl.includes('of:par_local-49552fa8092436b2c7e9 a of:Partner ;'), 'Expected McDonalds Partner block in state.ttl');
  assert(realTtl.includes('of:con_recvk7RKYTV5ix a of:Contact ;'), 'Expected NOVA Contact block in state.ttl');
  assert(realTtl.includes('of:opp_reczz28SPLyp1uT7 a of:Opportunity ;'), 'Expected Lucy Opportunity block in state.ttl');
  assert(realTtl.includes('of:opp_reczz28X6wdrpMSj a of:Opportunity ;'), 'Expected Walter Opportunity block in state.ttl');
  assert(realTtl.includes('of:opp_recvk7RPbPi1R4 a of:Opportunity ;'), 'Expected NOVA Won Opportunity block in state.ttl');

  let deltaTtl = realTtl;
  // 6a: Update NOVA Account industry & add alias (must NOT clobber confirmed legalName or confirmationState!)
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
  // 6e: Advance Walter Opportunity stage (SS_Lead -> SS_Qualified)
  deltaTtl = deltaTtl.replace(
    /(of:opp_reczz28X6wdrpMSj a of:Opportunity ;[\s\S]*?of:hasStage )of:SS_Lead/,
    '$1of:SS_Qualified',
  );
  // 6f: Attempt terminal stage tamper on NOVA Phase 1 (SS_Won -> SS_Negotiation) — syncer must protect terminal 'won'!
  deltaTtl = deltaTtl.replace(
    /(of:opp_recvk7RPbPi1R4 a of:Opportunity ;[\s\S]*?of:hasStage )of:SS_Won/,
    '$1of:SS_Negotiation',
  );
  // 6g: Append synthetic Account + Contact with raw PII
  deltaTtl += `

of:acc_synth_delta_001 a of:Account ;
    of:feishuRecordId "synth_delta_001" ;
    of:hasCustomerStatus of:CS_TargetCustomer ;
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
`;
  const deltaStatePath = join(workDir, 'delta-state.ttl');
  await writeFile(deltaStatePath, deltaTtl, 'utf8');

  const deltaApplyReport = await runSyncCli([
    '--state', deltaStatePath,
    '--apply',
    '--gateway', gatewayUrl,
    '--token', operatorToken,
    '--checkpoint', checkpointPath,
  ]);
  assert.equal(deltaApplyReport.status, 'ok');
  assert.equal(deltaApplyReport.errors.length, 0);
  // Plan summary verification: 1 org create + 2 org updates; 1 person create + 1 person update; 1 same-stage opp update + 1 stage advance!
  assert.equal(deltaApplyReport.planSummary.createsByType.Organization, 1);
  assert.equal(deltaApplyReport.planSummary.updatesByType.Organization, 2);
  assert.equal(deltaApplyReport.planSummary.createsByType.Person, 1);
  assert.equal(deltaApplyReport.planSummary.updatesByType.Person, 1);
  assert.equal(deltaApplyReport.planSummary.updatesByType.Opportunity, 1);
  assert.equal(deltaApplyReport.planSummary.stageAdvances, 1);
  assert.equal(deltaApplyReport.executedByAction.SyncOrganizationFromSource, 3);
  assert.equal(deltaApplyReport.executedByAction.SyncPersonFromSource, 2);
  assert.equal(deltaApplyReport.executedByAction.SyncOpportunityFromSource, 1);
  assert.equal(deltaApplyReport.executedByAction.AdvanceOpportunityStage, 1);

  // Verify 6a: NOVA confirmed legalName, confirmationState & immutable recordedAt PROTECTED while sync fields updated!
  const novaOrgAfter = await readOne('Organization', 'org-acc_recvk7RE13eb36');
  assert.equal(novaOrgAfter.properties.industry, '保险科技与企业AI');
  assert(novaOrgAfter.properties.aliases.includes('暖哇保险科技'));
  assert(novaOrgAfter.properties.aliases.includes('NOVA'));
  assert.equal(
    novaOrgAfter.properties.legalName,
    'Nova Technology International Limited / 暖哇科技國際有限公司',
    'CRM 同步绝不得覆盖已确认的 legalName',
  );
  assert.equal(
    novaOrgAfter.properties.confirmationState,
    'confirmed',
    'CRM 同步绝不得将 confirmationState=confirmed 降级',
  );
  assert.equal(novaOrgAfter.properties.recordedAt, novaOrgBefore.properties.recordedAt, 'recordedAt 必须保持不可变');

  // Verify 6b: McDonald's China updated structured partnerStatus='active' & cooperationMode with zero Kitchen Sink
  const mcdonaldsAfter = await readOne('Organization', 'org-par_local-49552fa8092436b2c7e9');
  assert.equal(mcdonaldsAfter.properties.partnerStatus, 'active');
  assert.equal(mcdonaldsAfter.properties.customerStatus, undefined);
  assert.equal(mcdonaldsAfter.properties.cooperationMode, 'API 直连试点');
  assert.equal(mcdonaldsAfter.properties.notes, undefined);

  // Verify 6c: NOVA contact updated roleTitle, sanitized channelRef & M:N organizations now has 2 orgs!
  const novaContactAfter = await readOne('Person', 'person-con_recvk7RKYTV5ix');
  assert(novaContactAfter.properties.roleTitle?.includes('VP Engineering'));
  assert(novaContactAfter.properties.channelRef?.includes('email'));
  assert.deepEqual(scanSensitiveLeakage(novaContactAfter, 'nova_contact_after'), []);
  const novaContactOrgsAfter = await follow(novaContactAfter.ref, 'organizations', 'Organization');
  assert.deepEqual(
    novaContactOrgsAfter.map(o => o.ref.id).sort(),
    ['org-acc_recvk7RE13eb36', 'org-par_local-d6740ac3e6db2b4e650b'],
  );

  // Verify 6d: Lucy Opportunity same-stage update persisted cleanly with preserved recordedAt!
  const lucyOppAfter = await readOne('Opportunity', 'opp-opp_reczz28SPLyp1uT7');
  assert.equal(lucyOppAfter.properties.stage, 'qualified');
  assert.equal(lucyOppAfter.properties.amount, 850000);
  assert.equal(lucyOppAfter.properties.currency, 'USD');
  assert.equal(lucyOppAfter.properties.winRate, 55);
  assert.equal(lucyOppAfter.properties.nextAction, '已确认 12 月上海访华试车清单与分包范围');
  assert.equal(lucyOppAfter.properties.recordedAt, lucyOppBefore.properties.recordedAt);

  // Verify 6e: Walter stage advance + OpportunityStageLog Machinery lineage!
  const advancedOpp = await readOne('Opportunity', 'opp-opp_reczz28X6wdrpMSj');
  assert.equal(advancedOpp.properties.stage, 'qualified');
  const walterStageLogs = await follow(advancedOpp.ref, 'stageLogs', 'OpportunityStageLog');
  assert.deepEqual(walterStageLogs.map(row => row.properties.newState).sort(), ['lead', 'qualified']);

  // Verify 6f: Terminal NOVA Phase 1 Opportunity stayed locked at 'won'!
  const novaOppAfter = await readOne('Opportunity', 'opp-opp_recvk7RPbPi1R4');
  assert.equal(novaOppAfter.properties.stage, 'won');
  assert.equal(novaOppAfter.properties.confirmationState, 'confirmed');

  // Verify 6g: Synthetic new Account + Contact have structured fields and ZERO PII leakage!
  const synthPerson = await readOne('Person', 'person-con_synth_delta_001');
  assert.equal(synthPerson.properties.channelRef, 'crm:con_synth_delta_001:channels=email,feishu,wechat');
  assert.deepEqual(scanSensitiveLeakage(synthPerson, 'synth_person'), []);
  const synthOrg = await readOne('Organization', 'org-acc_synth_delta_001');
  assert.equal(synthOrg.properties.industry, 'AI/SaaS');
  assert.equal(synthOrg.properties.sourceChannel, '朋友介绍');
  assert.equal(synthOrg.properties.customerType, '软件企业');
  assert.equal(synthOrg.properties.notes, undefined);
  assert.deepEqual(scanSensitiveLeakage(synthOrg, 'synth_org'), []);

  // Re-running --force --apply on the same delta state.ttl must now be 100% idempotent with 0 writes!
  const postDeltaForceReport = await runSyncCli([
    '--state', deltaStatePath,
    '--apply',
    '--force',
    '--gateway', gatewayUrl,
    '--token', operatorToken,
    '--checkpoint', checkpointPath,
  ]);
  assert.equal(postDeltaForceReport.status, 'ok');
  assert.equal(postDeltaForceReport.executedWrites, 0);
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

  console.log(JSON.stringify({
    status: 'ok',
    ontology: model.document.id,
    version: model.document.version,
    release: published.release,
    realStateSha256: firstApplyReport.stateSha256,
    parsedCounts: dryRunReport.parsedCounts,
    checks: {
      dryRunZeroWritesAndZeroLeaks: true,
      firstApplyPersonsFilledWithoutDuplicates: {
        organizations: orgsAfterFirst.length,
        persons: personsAfterFirst.length,
        excludedNonBusinessContacts: dryRunReport.excludedNonBusinessContacts.length,
        opportunities: oppsAfterFirst.length,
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
      incrementalDeltaAndHumanFieldProtection: {
        executedByAction: deltaApplyReport.executedByAction,
        novaIndustryUpdated: novaOrgAfter.properties.industry,
        novaLegalNameProtected: novaOrgAfter.properties.legalName,
        novaConfirmationStateProtected: novaOrgAfter.properties.confirmationState,
        novaRecordedAtImmutable: novaOrgAfter.properties.recordedAt === novaOrgBefore.properties.recordedAt,
        mcdonaldsPartnerStatusUpdated: mcdonaldsAfter.properties.partnerStatus,
        novaContactOrganizationsCount: novaContactOrgsAfter.length,
        lucySameStageAmountUpdated: lucyOppAfter.properties.amount,
        lucySameStageWinRateUpdated: lucyOppAfter.properties.winRate,
        walterNewStage: advancedOpp.properties.stage,
        walterStageLogs: walterStageLogs.map(r => r.properties.newState).sort(),
        novaWonTerminalProtected: novaOppAfter.properties.stage === 'won',
        synthPersonChannelRef: synthPerson.properties.channelRef,
        postDeltaForceWrites: postDeltaForceReport.executedWrites,
        desensitizationLeaks: 0,
      },
      singleWriterBoundaryPreserved: {
        projectCount: projectsAfter.length,
        novaRevisionUnchanged: novaBefore.revision === novaAfter.revision,
        novaAcceptanceStage: novaAfter.properties.acceptanceStage,
        eigosRevisionUnchanged: eigosBefore.revision === eigosAfter.revision,
        commitmentsUnchanged: commitmentsAfter.length,
        reviewsUnchanged: reviewsAfter.length,
        deliveryCandidatesReadOnly: dryRunReport.deliveryCandidates.length,
      },
    },
  }, null, 2));
} finally {
  if (server?.listening) await new Promise(resolveClose => server.close(resolveClose));
  try {
    if (db) await db.query('DROP SCHEMA IF EXISTS ' + db.schema + ' CASCADE');
  } finally {
    try {
      await db?.close();
    } finally {
      if (containerId) {
        try {
          execFileSync('docker', ['rm', '-f', containerId], { stdio: 'ignore' });
        } catch {
          // ignore cleanup errors
        }
      }
      await rm(workDir, { recursive: true, force: true });
    }
  }
}
