#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const scriptDir = dirname(fileURLToPath(import.meta.url));
const mdnFoundryDir = resolve(scriptDir, '..');
const repoRoot = resolve(mdnFoundryDir, '..');
const migrateScriptPath = join(scriptDir, 'migrate-resident-0.2-to-0.3.mjs');
const setupScriptPath = join(scriptDir, 'setup-local-resident.mjs');
const DEFAULT_ENGINE_DIR = '/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine';
const GENUINE_020_COMMIT = 'f81808b';
const DEFAULT_CRM_STATE_PATH = '/Users/proerror/Documents/operation-forge-ontology/data/state.ttl';

const engineDirectory = resolve(process.argv[2] ?? DEFAULT_ENGINE_DIR);
assert(existsSync(engineDirectory), `Missing Foundry engine directory: ${engineDirectory}`);

const fromEngine = rel => import(pathToFileURL(resolve(engineDirectory, rel)).href);
const engineRequire = createRequire(resolve(engineDirectory, 'apps/gateway/host.js'));
const importEngineDep = async name => import(pathToFileURL(engineRequire.resolve(name)).href);

const [
  { loadInstallation },
  { Database },
  { Metadata },
  { Access, businessGrants, setGrants },
  { implementationDigest },
  { createHostApp },
  { readConfig },
  pgModule,
] = await Promise.all([
  fromEngine('packages/runtime/installation.js'),
  fromEngine('packages/runtime/database.js'),
  fromEngine('packages/runtime/metadata.js'),
  fromEngine('packages/runtime/access.js'),
  fromEngine('packages/runtime/implementation.js'),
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
  assert(ev && typeof ev === 'object', 'Missing evidence');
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

const CLOSED_QUESTION_STATUSES = new Set([
  'resolved', 'closed', 'decided', 'superseded', 'confirmed', 'done',
  'closed_by_operator', 'operator_confirmed',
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

async function startEphemeralPostgres() {
  const containerId = 'mdn-mig-verify-' + randomUUID().slice(0, 12);
  execFileSync(
    'docker',
    [
      'run', '--detach', '--rm',
      '--name', containerId,
      '--publish', '127.0.0.1::5432',
      '--env', 'POSTGRES_PASSWORD=synthetic-only',
      'postgres:17',
    ],
    { stdio: 'ignore' },
  );
  const portMapping = execFileSync('docker', ['port', containerId, '5432/tcp'], { encoding: 'utf8' })
    .trim()
    .split('\n')[0];
  const databaseUrl = `postgres://postgres:synthetic-only@${portMapping}/postgres`;

  const deadline = Date.now() + 60_000;
  for (;;) {
    const probe = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 1000 });
    probe.on('error', () => {});
    try {
      await probe.connect();
      await probe.query('SELECT 1');
      await probe.end();
      break;
    } catch (err) {
      await probe.end().catch(() => {});
      if (Date.now() >= deadline) throw err;
      await delay(200);
    }
  }
  return { containerId, databaseUrl };
}

function exportGenuine020FromGit(destDir) {
  const tarBuf = execFileSync(
    'git',
    ['-C', repoRoot, 'archive', '--format=tar', GENUINE_020_COMMIT, 'mdn-foundry'],
    { maxBuffer: 32 * 1024 * 1024 },
  );
  execFileSync('tar', ['-x', '-C', destDir], { input: tarBuf });
}

async function callGw(baseUrl, token, path, body) {
  const res = await fetch(baseUrl + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

async function okGw(baseUrl, token, path, body, label) {
  const { status, data } = await callGw(baseUrl, token, path, body);
  assert.equal(status, 200, `${label} expected 200, got ${status}: ${JSON.stringify(data)}`);
  return data;
}

async function queryAllGw(baseUrl, token, queryObj) {
  const items = [];
  let cursor;
  for (let page = 0; page < 100; page += 1) {
    const q = cursor ? { ...queryObj, cursor } : queryObj;
    const res = await okGw(baseUrl, token, '/ontology/query', { query: q }, `query(${queryObj.type})`);
    if (Array.isArray(res.items)) items.push(...res.items);
    const next = res.nextCursor ?? res.cursor;
    if (!next || next === cursor) break;
    cursor = next;
  }
  return items;
}

/**
 * Seed a genuine MDNCompany 0.2.0 instance from f81808b's initial-ledger-seed.json.
 */
async function seedGenuine020(baseUrl, token, seed020Path) {
  const seed = JSON.parse(await readFile(seed020Path, 'utf8'));
  assert.equal(seed.targetOntology, 'MDNCompany');
  assert.equal(seed.targetOntologyVersion, '0.2.0');

  const runAction = (action, requestId, input) =>
    okGw(baseUrl, token, '/ontology/actions', { action, requestId, input }, `0.2.0:${action}(${requestId})`);
  const readOne = async (type, id) => {
    const [item] = await queryAllGw(baseUrl, token, { type, where: { id } });
    assert(item, `Missing 0.2.0 ${type}:${id}`);
    return item;
  };

  const orgRefs = new Map();
  for (const org of seed.organizations ?? []) {
    const aliases = Array.isArray(org.aliases)
      ? org.aliases.filter(a => typeof a === 'string' && a.trim().length > 0)
      : undefined;
    const mergedSources = Array.isArray(org.additionalProvenance) && org.additionalProvenance.length > 0
      ? `归并来源: ${org.additionalProvenance.map(p => p.sourceId).filter(Boolean).join(', ')}`
      : undefined;
    const ref = await runAction(
      'RegisterOrganization',
      `seed020:org:${org.id}`,
      compact({
        id: org.id,
        name: org.name,
        orgRole: org.orgRole,
        legalName: org.legalName,
        aliases: aliases?.length ? aliases : undefined,
        partnerType: org.partnerType,
        customerStatus: org.customerStatus,
        notes: org.notes ?? mergedSources,
        ...extractProvenance(org.provenance),
      }),
    );
    orgRefs.set(org.id, ref);
  }

  const oppRefs = new Map();
  for (const opp of seed.opportunities ?? []) {
    const organization = opp.organizationId ? orgRefs.get(opp.organizationId) : undefined;
    const ref = await runAction(
      'RecordOpportunity',
      `seed020:opp:${opp.id}`,
      compact({
        id: opp.id,
        name: opp.name,
        stage: opp.stage,
        primaryOwner: opp.primaryOwner,
        organization,
        opportunityType: opp.opportunityType,
        amountUsd: typeof opp.amountUsd === 'number' && opp.amountUsd >= 0 ? opp.amountUsd : undefined,
        currency: opp.currency,
        pricingStatus: opp.pricingStatus,
        winRate: typeof opp.winRate === 'number' && opp.winRate >= 0 && opp.winRate <= 100 ? opp.winRate : undefined,
        nextAction: opp.nextAction ?? opp.nextActionSummary,
        nextActionDue: opp.nextActionDue,
        ...extractProvenance(opp.provenance),
      }),
    );
    oppRefs.set(opp.id, ref);
  }

  const projectRefs = new Map();
  const projectNames = new Map();
  for (const proj of seed.projects ?? []) {
    const clientOrgId = proj.commissionerOrgId ?? proj.clientOrganizationId;
    const clientOrganization = clientOrgId && orgRefs.has(clientOrgId) ? orgRefs.get(clientOrgId) : undefined;
    const rawOppId = proj.originOpportunityId ?? proj.provenance?.linkedOpportunityId;
    let originOpportunity;
    if (rawOppId) {
      if (oppRefs.has(rawOppId)) originOpportunity = oppRefs.get(rawOppId);
      else if (oppRefs.has(`opp-${rawOppId}`)) originOpportunity = oppRefs.get(`opp-${rawOppId}`);
    }
    const ref = await runAction(
      'RegisterProject',
      `seed020:proj:${proj.id}`,
      compact({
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
        ...extractProvenance(proj.provenance),
      }),
    );
    projectRefs.set(proj.id, ref);
    projectNames.set(proj.id, proj.name);
  }

  for (const c of seed.commitments ?? []) {
    const project = projectRefs.get(c.projectId);
    const commitmentRef = await runAction(
      'RecordCommitment',
      `seed020:commit:${c.id}`,
      compact({
        project,
        id: c.id,
        name: c.name,
        recipient: c.recipient,
        primaryOwner: c.primaryOwner,
        dueCondition: c.dueCondition,
        criterion: c.criterion,
        scopeEvidence: sanitizeEvidence(c.scopeEvidence),
        dueAt: isIsoDateTime(c.dueAt) ? c.dueAt : undefined,
        ...extractProvenance(c.provenance),
      }),
    );

    let deliveryRef = null;
    if (c.deliverableVersion) {
      const dv = c.deliverableVersion;
      const current = await readOne('Commitment', c.id);
      deliveryRef = await runAction(
        'SubmitDeliverable',
        `seed020:deliver:${c.id}:${dv.version}`,
        compact({
          commitment: commitmentRef,
          expectedRevision: current.revision,
          version: dv.version,
          name: dv.name ?? `${c.name} (${dv.version})`,
          artifactRef: dv.artifactRef,
          verification: sanitizeEvidence(dv.verificationEvidence),
        }),
      );
    }

    if (c.acceptanceReview) {
      const ar = c.acceptanceReview;
      const current = await readOne('Commitment', c.id);
      await runAction(
        'RecordAcceptance',
        `seed020:accept:${c.id}:${c.deliverableVersion.version}`,
        compact({
          commitment: commitmentRef,
          expectedRevision: current.revision,
          delivery: deliveryRef,
          result: ar.result,
          reviewer: ar.reviewer,
          authorityBasis: ar.authorityBasis,
          decisionEvidence: sanitizeEvidence(ar.decisionEvidence),
        }),
      );
    }
  }

  for (const asset of seed.assets ?? []) {
    const linkedProjectId = asset.projectId ?? asset.linkedProjectId;
    const project = linkedProjectId && projectRefs.has(linkedProjectId) ? projectRefs.get(linkedProjectId) : undefined;
    await runAction(
      'RegisterAsset',
      `seed020:asset:${asset.id}`,
      compact({
        id: asset.id,
        name: asset.name,
        assetKind: asset.assetKind,
        version: asset.version,
        owner: asset.owner ?? asset.businessOwner,
        maintainer: asset.maintainer ?? asset.primaryOwner,
        reuseScope: asset.reuseScope,
        status: asset.status,
        project,
        canonicalRef: asset.canonicalRef,
        description: asset.description,
        ...extractProvenance(asset.provenance),
      }),
    );
  }

  const summaryRefs = new Map();
  for (const summary of seed.projectSummaries ?? []) {
    const project = summary.projectId && projectRefs.has(summary.projectId)
      ? projectRefs.get(summary.projectId)
      : undefined;
    const supersedes = summary.supersedesId && summaryRefs.has(summary.supersedesId)
      ? summaryRefs.get(summary.supersedesId)
      : undefined;
    // Spread 0.2.0 summary fields directly from the archived f81808b seed without hardcoding legacy field names
    const payload = { ...summary };
    for (const dropKey of ['projectId', 'supersedesId', 'notes', 'recordedAt', 'status', 'dedupeKey']) {
      delete payload[dropKey];
    }
    payload.project = project;
    payload.supersedes = supersedes;
    payload.name = summary.name ?? `${projectNames.get(summary.projectId) ?? summary.projectId} — ${summary.summaryKind ?? summary.summaryVersion}`;
    if (!isIsoDateTime(payload.expiresAt)) delete payload.expiresAt;
    const ref = await runAction('PublishProjectSummary', `seed020:summary:${summary.id}`, compact(payload));
    summaryRefs.set(summary.id, ref);
  }

  const referenceTime = isIsoDateTime(seed.generatedAt) ? seed.generatedAt : '2026-11-28T12:00:00Z';
  for (const oq of (seed.openQuestions ?? []).filter(isOpenQuestionPending)) {
    const decisionId = toDecisionId(oq.id);
    const matchedProjectId = (oq.relatedEntityIds ?? []).find(entityId => projectRefs.has(entityId));
    const project = matchedProjectId ? projectRefs.get(matchedProjectId) : undefined;
    const affectedScope = oq.affectedScope
      ?? (Array.isArray(oq.relatedEntityIds) && oq.relatedEntityIds.length > 0
        ? oq.relatedEntityIds.join(', ')
        : (oq.category ?? 'MDNCompany'));
    const titleSuffix = oq.title ?? oq.category ?? 'pending_decision';
    await runAction(
      'RecordDecision',
      `seed020:decision:${oq.id}`,
      compact({
        id: decisionId,
        name: `[${oq.id}/${oq.severity ?? 'P1'}] ${titleSuffix}`,
        question: oq.summary,
        decider: oq.decider ?? 'Sonic',
        affectedScope,
        project,
        optionsSummary: oq.recommendedResolution,
        dueAt: isIsoDateTime(oq.dueAt) ? oq.dueAt : undefined,
        sourceSystem: 'initial_ledger_audit',
        sourceId: oq.id,
        sourceVersion: seed.generatedAt ?? '2026-11-28',
        occurredAt: referenceTime,
        confirmationState: 'provisional',
      }),
    );
  }
}

async function runCli(args) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [migrateScriptPath, ...args], {
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
    });
    return { exitCode: 0, stdout, stderr, json: JSON.parse(stdout) };
  } catch (error) {
    const stdout = String(error.stdout ?? '');
    const stderr = String(error.stderr ?? '');
    let json = null;
    try {
      if (stdout.trim()) json = JSON.parse(stdout);
    } catch {
      json = null;
    }
    return { exitCode: typeof error.code === 'number' ? error.code : 1, stdout, stderr, json };
  }
}

const tmp020 = await mkdtemp(join(tmpdir(), 'mdn-020-src-'));
const tmpHome = await mkdtemp(join(tmpdir(), 'mdn-mig-home-'));
let containerId = null;
let db020 = null;
let server020 = null;
let db030 = null;
let server030 = null;

try {
  // 1. Export genuine 0.2.0 mdn-foundry/ from commit f81808b
  exportGenuine020FromGit(tmp020);
  const src020Dir = join(tmp020, 'mdn-foundry');
  assert(existsSync(join(src020Dir, 'ontology.mjs')), 'Failed to export 0.2.0 ontology.mjs from f81808b');

  // 2. Spin up ephemeral loopback PG17
  const pgInfo = await startEphemeralPostgres();
  containerId = pgInfo.containerId;
  const { databaseUrl } = pgInfo;

  // 3. Create temp resident home with genuine 0.2.0 installation + runtime + tokens + env
  const installDir = join(tmpHome, 'installation');
  const runtimeDir = join(tmpHome, 'runtime');
  const stateDir = join(tmpHome, 'state');
  const logsDir = join(tmpHome, 'logs');
  const mcpClientsDir = join(tmpHome, 'mcp-clients');
  for (const dir of [tmpHome, installDir, runtimeDir, stateDir, logsDir, mcpClientsDir]) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
  }

  const manifest020 = execFileSync(
    process.execPath,
    [join(src020Dir, 'package-installation.mjs'), engineDirectory, installDir],
    { encoding: 'utf8' },
  ).trim();
  await copyFile(join(src020Dir, 'deploy', 'resident-host.mjs'), join(runtimeDir, 'resident-host.mjs'));
  await copyFile(join(src020Dir, 'pa', 'mcp-permissions-matrix.json'), join(runtimeDir, 'mcp-permissions-matrix.json'));
  await copyFile(join(src020Dir, 'deploy', 'mdn-company-ctl.sh'), join(runtimeDir, 'mdn-company-ctl.sh'));

  const installation020 = await loadInstallation(manifest020);
  assert.equal(installation020.model.document.id, 'MDNCompany');
  assert.equal(installation020.model.document.version, '0.2.0');

  // Initialize schema `eigos` and publish genuine 0.2.0
  db020 = new Database(databaseUrl, 'eigos', installation020.runtimeId(implementationDigest()));
  await db020.initialize();
  const metadata020 = new Metadata(db020, 'MDNCompany');
  const publisher020 = { owner: 'deployment', scopes: [] };
  await setGrants(db020, publisher020.owner, [{ resource: 'MDNCompany', permission: 'manage_definition' }]);
  const capabilities020 = installation020.assemble(db020);
  const published020 = await metadata020.publish(
    installation020.model.document,
    capabilities020,
    await Access.load(db020, publisher020),
  );
  await setGrants(db020, 'sonic', [
    ...businessGrants(installation020.model),
    { resource: 'MDNCompany', permission: 'edit_definition' },
    { resource: 'MDNCompany', permission: 'manage_definition' },
  ]);

  const operatorToken020 = `mdn_operator_${randomBytes(24).toString('hex')}`;
  const dotsToken020 = `mdn_dots_readonly_${randomBytes(24).toString('hex')}`;
  const curatorToken020 = `mdn_pa_curator_${randomBytes(24).toString('hex')}`;

  const config020 = readConfig({
    DATABASE_URL: databaseUrl,
    EIGOS_PG_SCHEMA: 'eigos',
    EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: operatorToken020,
    HOST: '127.0.0.1',
    PORT: '0',
    PUBLIC_URL: 'http://127.0.0.1',
  });
  const tokenMap020 = new Map([
    [operatorToken020, { owner: 'sonic', scopes: ['ontology:read', 'ontology:write'], clientId: 'sonic-operator' }],
  ]);
  const { app: app020 } = createHostApp(
    config020,
    db020,
    capabilities020,
    'MDNCompany',
    async token => {
      const p = tokenMap020.get(token);
      if (!p) throw new Error('Invalid token');
      return p;
    },
  );
  server020 = app020.listen(0, '127.0.0.1');
  await once(server020, 'listening');
  const base020 = `http://127.0.0.1:${server020.address().port}`;

  // Write genuine 0.2.0 tokens.json, env, and setup-receipt.json into tmpHome
  const tokens020Doc = {
    schemaVersion: '1.0.0',
    gatewayUrl: base020,
    mcpUrl: `${base020}/mcp`,
    owner: 'sonic',
    tokens: {
      operator: {
        token: operatorToken020,
        owner: 'sonic',
        clientId: 'sonic-operator',
        profile: 'operator',
        scopes: ['ontology:read', 'ontology:write'],
      },
      'dots-readonly': {
        token: dotsToken020,
        owner: 'sonic',
        clientId: 'pa-dots-readonly',
        profile: 'pa_readonly',
        scopes: ['ontology:read'],
      },
      'pa-curator': {
        token: curatorToken020,
        owner: 'sonic',
        clientId: 'pa-curator-internal',
        profile: 'pa_curator',
        scopes: ['ontology:read', 'ontology:write'],
      },
    },
  };
  await writeFile(join(tmpHome, 'tokens.json'), JSON.stringify(tokens020Doc, null, 2) + '\n', { mode: 0o600 });
  const env020Content = [
    `MDN_COMPANY_HOME=${tmpHome}`,
    `MDN_FOUNDRY_ENGINE_DIR=${engineDirectory}`,
    `EIGOS_SOLUTION_MANIFEST=${manifest020}`,
    `MDN_COMPANY_TOKENS_FILE=${join(tmpHome, 'tokens.json')}`,
    `MDN_COMPANY_POLICY_FILE=${join(runtimeDir, 'mcp-permissions-matrix.json')}`,
    'MDN_COMPANY_OWNER=sonic',
    `MDN_PG_CONTAINER=${containerId}`,
    `DATABASE_URL=${databaseUrl}`,
    'EIGOS_PG_SCHEMA=eigos',
    'HOST=127.0.0.1',
    `PORT=${server020.address().port}`,
    `PUBLIC_URL=${base020}`,
    'EIGOS_AUTH_MODE=development',
    `EIGOS_DEV_TOKEN=${operatorToken020}`,
    '',
  ].join('\n');
  await writeFile(join(tmpHome, 'env'), env020Content, { mode: 0o600 });
  await writeFile(
    join(stateDir, 'setup-receipt.json'),
    JSON.stringify({ status: 'ok', ontology: { id: 'MDNCompany', version: '0.2.0', activeRelease: published020.release } }, null, 2) + '\n',
    { mode: 0o600 },
  );

  // Replay genuine 0.2.0 seed into schema `eigos`
  await seedGenuine020(base020, operatorToken020, join(src020Dir, 'data', 'initial-ledger-seed.json'));

  const commonArgs = [
    '--home', tmpHome,
    '--engine', engineDirectory,
    '--pg-container', containerId,
    '--target-schema', 'eigos_v030',
  ];

  // =========================================================================
  // Case 1: Clean 0.2.0 --dry-run PASS (0 non-derivable, 0 writes)
  // =========================================================================
  const dryRunClean = await runCli(['--dry-run', ...commonArgs]);
  assert.equal(dryRunClean.exitCode, 0, `Clean dry-run expected 0, got ${dryRunClean.exitCode}: ${dryRunClean.stderr}`);
  assert.equal(dryRunClean.json.status, 'dry_run_ok');
  assert.equal(dryRunClean.json.blockingNonDerivableCount, 0);
  assert.equal(dryRunClean.json.zeroWritesConfirmed, true);
  assert.equal(existsSync(join(tmpHome, 'backups')), false, 'Dry-run must never create backups/ dir');

  // =========================================================================
  // Case 2: Wildcard --allow-drop-id must be rejected
  // =========================================================================
  const wildcardRun = await runCli(['--dry-run', ...commonArgs, '--allow-drop-id', 'Organization:*']);
  assert.notEqual(wildcardRun.exitCode, 0, 'Wildcard --allow-drop-id must be rejected');

  // =========================================================================
  // Case 3: Inject non-derivable manual object -> strict --dry-run & --apply MUST ABORT
  // =========================================================================
  const manualId = 'org-manual-unmapped-verify';
  await okGw(
    base020,
    operatorToken020,
    '/ontology/actions',
    {
      action: 'RegisterOrganization',
      requestId: 'verify:inject-manual-org',
      input: {
        id: manualId,
        name: 'Synthetic Manual Unmapped Org',
        orgRole: 'prospect',
        notes: 'Injected to verify strict derivability abort gate',
      },
    },
    'inject manual 0.2.0 org',
  );

  const dryRunBlocked = await runCli(['--dry-run', ...commonArgs]);
  assert.equal(dryRunBlocked.exitCode, 2, `Blocked dry-run expected exit 2, got ${dryRunBlocked.exitCode}`);
  assert.equal(dryRunBlocked.json.status, 'blocked_non_derivable');
  assert.equal(dryRunBlocked.json.blockingNonDerivableCount, 1);
  assert.equal(dryRunBlocked.json.blockingNonDerivable[0].key, `Organization:${manualId}`);
  assert(
    dryRunBlocked.json.suggestedFlags.includes(`--allow-drop-id Organization:${manualId}`),
    'Missing suggested --allow-drop-id flag',
  );

  const applyBlocked = await runCli(['--apply', '--skip-launchd', ...commonArgs]);
  assert.equal(applyBlocked.exitCode, 2, `Blocked apply expected exit 2, got ${applyBlocked.exitCode}`);
  assert.equal(applyBlocked.json.status, 'blocked_non_derivable');
  assert.equal(existsSync(join(tmpHome, 'backups')), false, 'Blocked apply must not write backups');

  // Verify eigos_v030 was NOT created on blocked apply
  const preSchemaCheck = await db020.query(
    `SELECT schema_name FROM information_schema.schemata WHERE schema_name = 'eigos_v030'`,
  );
  assert.equal(preSchemaCheck.rows.length, 0, 'Blocked apply must not create target schema');

  // =========================================================================
  // Case 4: Exact --allow-drop-id passes --dry-run AND executes full --apply
  // =========================================================================
  const dryRunOptIn = await runCli([
    '--dry-run',
    ...commonArgs,
    '--allow-drop-id', `Organization:${manualId}`,
  ]);
  assert.equal(dryRunOptIn.exitCode, 0, `Opt-in dry-run expected 0, got ${dryRunOptIn.exitCode}`);
  assert.equal(dryRunOptIn.json.status, 'dry_run_ok');
  assert.equal(dryRunOptIn.json.acknowledgedDrops.length, 1);
  assert.equal(dryRunOptIn.json.acknowledgedDrops[0].key, `Organization:${manualId}`);

  const applyOk = await runCli([
    '--apply',
    '--skip-launchd',
    ...commonArgs,
    '--allow-drop-id', `Organization:${manualId}`,
  ]);
  assert.equal(
    applyOk.exitCode,
    0,
    `Apply with exact --allow-drop-id expected 0, got ${applyOk.exitCode}: ${applyOk.stderr}\n${applyOk.stdout}`,
  );
  assert.equal(applyOk.json.status, 'migrated_ok');
  assert.equal(applyOk.json.targetOntology.version, '0.3.0');
  assert.equal(applyOk.json.schemas.oldSchema, 'eigos');
  assert.equal(applyOk.json.schemas.targetSchema, 'eigos_v030');
  assert.equal(applyOk.json.schemas.oldSchemaPreserved, true);
  assert(typeof applyOk.json.rollbackCommand === 'string' && applyOk.json.rollbackCommand.includes('snapshot'), 'Missing rollbackCommand');

  // Zero secret leaks on stdout
  assert(!applyOk.stdout.includes(operatorToken020), 'Stdout leaked operator token');
  assert(!applyOk.stdout.includes(dotsToken020), 'Stdout leaked dots-readonly token');
  assert(!applyOk.stdout.includes(curatorToken020), 'Stdout leaked pa-curator token');
  assert(!applyOk.stdout.includes('synthetic-only'), 'Stdout leaked database password');

  // =========================================================================
  // Case 5: Verify Backup Directory Permissions (0700 dir, 0600 files), SQL dump & dropped-objects.json
  // =========================================================================
  const backupDir = applyOk.json.backup.dir;
  const exportFile = applyOk.json.backup.exportFile;
  const sqlFile = applyOk.json.backup.sqlFile;
  const droppedObjectsFile = applyOk.json.backup.droppedObjectsFile;
  assert(backupDir && existsSync(backupDir), 'Backup dir missing');
  assert(exportFile && existsSync(exportFile), 'Export JSON missing');
  assert(sqlFile && existsSync(sqlFile), 'SQL dump missing');
  assert(droppedObjectsFile && existsSync(droppedObjectsFile), 'dropped-objects.json missing');

  assert.equal((await stat(backupDir)).mode & 0o777, 0o700, 'Backup dir must be mode 0700');
  assert.equal((await stat(exportFile)).mode & 0o777, 0o600, 'export-0.2.0.json must be mode 0600');
  assert.equal((await stat(sqlFile)).mode & 0o777, 0o600, 'pg-schema-eigos.sql must be mode 0600');
  assert.equal((await stat(droppedObjectsFile)).mode & 0o777, 0o600, 'dropped-objects.json must be mode 0600');

  const sqlText = await readFile(sqlFile, 'utf8');
  assert(sqlText.includes('CREATE SCHEMA eigos'), 'SQL dump missing CREATE SCHEMA eigos');
  const droppedDoc = JSON.parse(await readFile(droppedObjectsFile, 'utf8'));
  assert.equal(droppedDoc.count, 1);
  assert.equal(droppedDoc.droppedObjects[0].key, `Organization:${manualId}`);
  assert.equal(droppedDoc.droppedObjects[0].object.properties.name, 'Synthetic Manual Unmapped Org');

  // Verify env switched to EIGOS_PG_SCHEMA=eigos_v030 and tokens preserved + crm-sync added
  const updatedEnvText = await readFile(join(tmpHome, 'env'), 'utf8');
  assert(updatedEnvText.includes('EIGOS_PG_SCHEMA=eigos_v030'), 'Updated env missing EIGOS_PG_SCHEMA=eigos_v030');
  assert(updatedEnvText.includes('MDN_CRM_SYNC_TOKEN='), 'Updated env missing MDN_CRM_SYNC_TOKEN');
  const updatedTokensDoc = JSON.parse(await readFile(join(tmpHome, 'tokens.json'), 'utf8'));
  assert.equal(updatedTokensDoc.tokens.operator.token, operatorToken020, 'Existing operator token must be preserved');
  assert.equal(updatedTokensDoc.tokens['dots-readonly'].token, dotsToken020, 'Existing dots-readonly token must be preserved');
  assert.equal(updatedTokensDoc.tokens['pa-curator'].token, curatorToken020, 'Existing pa-curator token must be preserved');
  assert(updatedTokensDoc.tokens['crm-sync']?.token?.length >= 32, 'crm-sync token must be provisioned');
  assert(updatedTokensDoc.tokens['operator-reviewer']?.token?.length >= 32, 'operator-reviewer token must be provisioned');

  // =========================================================================
  // Case 6: Verify BOTH old schema `eigos` (intact 0.2.0) AND new schema `eigos_v030` (active 0.3.0)
  // =========================================================================
  const bothSchemas = await db020.query(
    `SELECT schema_name FROM information_schema.schemata WHERE schema_name IN ('eigos', 'eigos_v030') ORDER BY 1`,
  );
  assert.deepEqual(
    bothSchemas.rows.map(r => r.schema_name),
    ['eigos', 'eigos_v030'],
    'Both old schema eigos and new schema eigos_v030 must exist in PostgreSQL',
  );

  // Confirm old schema eigos STILL serves original 0.2.0 objects including injected manual org
  const oldOrgs = await queryAllGw(base020, operatorToken020, { type: 'Organization' });
  assert.equal(oldOrgs.length, 48, 'Old schema eigos must retain all 47 seed + 1 manual 0.2.0 organizations intact');
  assert(oldOrgs.some(o => o.ref.id === manualId), 'Old schema eigos must retain injected manual org intact');

  // Stop 0.2.0 server and start a 0.3.0 Gateway against tmpHome/installation + schema eigos_v030
  await new Promise(resolveClose => server020.close(resolveClose));
  server020 = null;
  await db020.close();
  db020 = null;

  const installation030 = await loadInstallation(join(tmpHome, 'installation', 'installation.json'));
  assert.equal(installation030.model.document.version, '0.3.0');
  db030 = new Database(databaseUrl, 'eigos_v030', installation030.runtimeId(implementationDigest()));
  const capabilities030 = installation030.assemble(db030);
  const config030 = readConfig({
    DATABASE_URL: databaseUrl,
    EIGOS_PG_SCHEMA: 'eigos_v030',
    EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: operatorToken020,
    HOST: '127.0.0.1',
    PORT: '0',
    PUBLIC_URL: 'http://127.0.0.1',
  });
  const { app: app030 } = createHostApp(
    config030,
    db030,
    capabilities030,
    'MDNCompany',
    async token => {
      if (token === operatorToken020) {
        return { owner: 'sonic', scopes: ['ontology:read', 'ontology:write'], clientId: 'sonic-operator' };
      }
      throw new Error('Invalid token');
    },
  );
  server030 = app030.listen(0, '127.0.0.1');
  await once(server030, 'listening');
  const base030 = `http://127.0.0.1:${server030.address().port}`;

  const [
    orgs030,
    persons030,
    opps030,
    projects030,
    commitments030,
    assets030,
    summaries030,
    decisions030,
    overviewStd,
    overviewRestr,
  ] = await Promise.all([
    queryAllGw(base030, operatorToken020, { type: 'Organization' }),
    queryAllGw(base030, operatorToken020, { type: 'Person' }),
    queryAllGw(base030, operatorToken020, { type: 'Opportunity' }),
    queryAllGw(base030, operatorToken020, { type: 'Project' }),
    queryAllGw(base030, operatorToken020, { type: 'Commitment' }),
    queryAllGw(base030, operatorToken020, { type: 'Asset' }),
    queryAllGw(base030, operatorToken020, { type: 'ProjectSummary' }),
    queryAllGw(base030, operatorToken020, { type: 'Decision' }),
    okGw(base030, operatorToken020, '/ontology/functions', { function: 'GetExecutiveOverview', input: { withinDays: 14 } }, '0.3.0 GetExecutiveOverview'),
    okGw(base030, operatorToken020, '/ontology/functions', { function: 'GetExecutiveOverviewIncludingRestricted', input: { withinDays: 14 } }, '0.3.0 GetExecutiveOverviewIncludingRestricted'),
  ]);

  assert.equal(orgs030.length, 47, `Expected 47 Organizations in eigos_v030, got ${orgs030.length}`);
  assert.equal(opps030.length, 35, `Expected 35 Opportunities in eigos_v030, got ${opps030.length}`);
  assert.equal(projects030.length, 2, `Expected 2 Projects in eigos_v030, got ${projects030.length}`);
  assert.equal(commitments030.length, 2, `Expected 2 Commitments in eigos_v030, got ${commitments030.length}`);
  assert.equal(assets030.length, 5, `Expected 5 Assets in eigos_v030, got ${assets030.length}`);
  assert.equal(summaries030.length, 2, `Expected 2 ProjectSummaries in eigos_v030, got ${summaries030.length}`);
  assert.equal(decisions030.length, 8, `Expected 8 Decisions in eigos_v030, got ${decisions030.length}`);
  if (existsSync(DEFAULT_CRM_STATE_PATH)) {
    assert(persons030.length >= 46, `Expected >=46 Persons (2 seed + 44 CRM) in eigos_v030, got ${persons030.length}`);
  } else {
    assert(persons030.length >= 2, `Expected >=2 seed Persons in eigos_v030, got ${persons030.length}`);
  }

  // Verify NOVA user_wins survival
  const nova030 = orgs030.find(o => o.ref.id === 'org-acc_recvk7RE13eb36');
  assert.equal(nova030?.properties?.legalName, 'Nova Technology International Limited / 暖哇科技國際有限公司');
  assert.equal(nova030?.properties?.confirmationState, 'confirmed');

  // Verify both Executive Overviews
  assert.equal(overviewStd.disclosureContext, 'standard');
  assert.equal(overviewStd.pendingDecisions.count, 7);
  assert.equal(overviewStd.activeProjectSummariesCount, 1);

  assert.equal(overviewRestr.disclosureContext, 'restricted_included');
  assert.equal(overviewRestr.pendingDecisions.count, 8);
  assert.equal(overviewRestr.activeProjectSummariesCount, 2);
  assert.equal(overviewRestr.ownedProductsAndAssets.assets.length, 5);
  assert.equal(overviewRestr.ownedProductsAndAssets.ownedProducts.length, 1);

  // =========================================================================
  // Case 7: Idempotent In-Place Engine Upgrade (Foundry 0.3.0/0.8.1 -> 0.10.0) on Existing eigos_v030
  //         via `setup-local-resident.mjs --skip-seed --skip-launchd` (Zero Data Loss & Zero Token Rotation)
  // =========================================================================
  await new Promise(resolveClose => server030.close(resolveClose));
  server030 = null;

  // Simulate genuine pre-0.10.0 (Foundry 0.3.0/0.8.1) schema state on eigos_v030:
  // 1) Drop tables introduced between Foundry 0.3.0 and 0.10.0 (including 0.8.1 cursors/listeners & 0.9.0/0.10.0 orgs/D1/D2/D4a/materializations)
  // 2) Set active release's runtime_id to a legacy pre-0.10.0 engine runtimeId
  // 3) Add a custom extra alias in tokens.json to prove custom aliases + all role tokens survive unrotated
  await db030.query(`
    DROP TABLE IF EXISTS
      eigos_v030.semantic_index_cursors,
      eigos_v030.inbound_listeners,
      eigos_v030.inbound_listener_buckets,
      eigos_v030.inbound_deliveries,
      eigos_v030.inbound_stream_batches,
      eigos_v030.time_series_points,
      eigos_v030.organization_members,
      eigos_v030.organizations,
      eigos_v030.input_snapshots,
      eigos_v030.data_connections,
      eigos_v030.lineage_edges,
      eigos_v030.pipeline_row_outcomes,
      eigos_v030.quarantined_rows,
      eigos_v030.pipeline_builds,
      eigos_v030.pipeline_definitions,
      eigos_v030.bundle_activation_receipts,
      eigos_v030.bundle_evaluation_policy,
      eigos_v030.candidate_bundle_evaluations,
      eigos_v030.candidate_bundles,
      eigos_v030.solution_installations,
      eigos_v030.materialized_links,
      eigos_v030.materialized_objects,
      eigos_v030.materializations
    CASCADE
  `);
  await db030.query(
    `UPDATE eigos_v030.releases SET runtime_id = $1`,
    ['legacy-foundry-081-runtime-id'],
  );
  await db030.close();
  db030 = null;

  const customAliasToken = `mdn_custom_ext_${randomBytes(24).toString('hex')}`;
  const preUpgradeTokensDoc = JSON.parse(await readFile(join(tmpHome, 'tokens.json'), 'utf8'));
  preUpgradeTokensDoc.tokens['custom-integration'] = {
    token: customAliasToken,
    owner: 'sonic',
    clientId: 'pa-sales-readonly',
    profile: 'pa_sales_readonly',
    scopes: ['ontology:read'],
  };
  await writeFile(join(tmpHome, 'tokens.json'), JSON.stringify(preUpgradeTokensDoc, null, 2) + '\n', { mode: 0o600 });

  const runSetupCli = async extraArgs => {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [setupScriptPath, '--home', tmpHome, '--engine', engineDirectory, '--skip-seed', '--skip-launchd', ...extraArgs],
      { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 },
    );
    return { stdout, stderr, json: JSON.parse(stdout) };
  };

  // First run upgrades release from pre-0.10.0 runtimeId -> 0.10.0 runtimeId and initializes new 0.10.0 tables
  const setupUpgrade1 = await runSetupCli([]);
  assert.equal(setupUpgrade1.json.status, 'ok');
  assert.equal(setupUpgrade1.json.ontology.publishStatus, 'upgraded_release');
  assert.equal(setupUpgrade1.json.postgres.schema, 'eigos_v030');
  assert.equal(setupUpgrade1.json.postgres.action, 'reused_running');
  assert(!setupUpgrade1.stdout.includes(operatorToken020), 'setup-local-resident stdout leaked token');
  assert(!setupUpgrade1.stdout.includes('synthetic-only'), 'setup-local-resident stdout leaked DB password');

  // Second run is strictly idempotent (`reused_active`)
  const setupUpgrade2 = await runSetupCli([]);
  assert.equal(setupUpgrade2.json.status, 'ok');
  assert.equal(setupUpgrade2.json.ontology.publishStatus, 'reused_active');
  assert.equal(setupUpgrade2.json.ontology.activeRelease, setupUpgrade1.json.ontology.activeRelease);

  // Verify ALL tokens (including custom alias) survived unrotated, and runtime/sync + symlink are present
  const postUpgradeTokensDoc = JSON.parse(await readFile(join(tmpHome, 'tokens.json'), 'utf8'));
  for (const [alias, prevRec] of Object.entries(preUpgradeTokensDoc.tokens)) {
    assert.equal(
      postUpgradeTokensDoc.tokens[alias]?.token,
      prevRec.token,
      `Token for alias '${alias}' was rotated or lost during setup-local-resident upgrade`,
    );
  }
  assert(existsSync(join(tmpHome, 'runtime', 'sync', 'sync-crm-state.mjs')), 'Missing runtime/sync/sync-crm-state.mjs');
  const implLinkPath = join(tmpHome, 'runtime', 'implementation.mjs');
  assert((await lstat(implLinkPath)).isSymbolicLink(), 'runtime/implementation.mjs must be a symlink');
  assert.equal(
    await realpath(implLinkPath),
    await realpath(join(tmpHome, 'installation', 'implementation.mjs')),
    'runtime/implementation.mjs symlink must resolve to installation/implementation.mjs',
  );

  // Boot 0.10.0 Gateway against upgraded eigos_v030 and verify zero data loss + live write action works!
  const installation010 = await loadInstallation(join(tmpHome, 'installation', 'installation.json'));
  db030 = new Database(databaseUrl, 'eigos_v030', installation010.runtimeId(implementationDigest()));
  for (const tblName of [
    'semantic_index_cursors',
    'organizations',
    'data_connections',
    'pipeline_definitions',
    'candidate_bundles',
    'solution_installations',
    'materializations',
  ]) {
    const tblCheck = await db030.query(
      `SELECT to_regclass($1) AS tbl`,
      [`eigos_v030.${tblName}`],
    );
    assert(tblCheck.rows[0]?.tbl, `db.initialize() must create eigos_v030.${tblName}`);
  }

  const capabilities010 = installation010.assemble(db030);
  const { app: app010 } = createHostApp(
    config030,
    db030,
    capabilities010,
    'MDNCompany',
    async token => {
      if (token === operatorToken020) {
        return { owner: 'sonic', scopes: ['ontology:read', 'ontology:write'], clientId: 'sonic-operator' };
      }
      throw new Error('Invalid token');
    },
  );
  server030 = app010.listen(0, '127.0.0.1');
  await once(server030, 'listening');
  const base010 = `http://127.0.0.1:${server030.address().port}`;

  const [orgs010, opps010, projects010, commitments010, assets010, summaries010, decisions010] = await Promise.all([
    queryAllGw(base010, operatorToken020, { type: 'Organization' }),
    queryAllGw(base010, operatorToken020, { type: 'Opportunity' }),
    queryAllGw(base010, operatorToken020, { type: 'Project' }),
    queryAllGw(base010, operatorToken020, { type: 'Commitment' }),
    queryAllGw(base010, operatorToken020, { type: 'Asset' }),
    queryAllGw(base010, operatorToken020, { type: 'ProjectSummary' }),
    queryAllGw(base010, operatorToken020, { type: 'Decision' }),
  ]);
  assert.equal(orgs010.length, 47);
  assert.equal(opps010.length, 35);
  assert.equal(projects010.length, 2);
  assert.equal(commitments010.length, 2);
  assert.equal(assets010.length, 5);
  assert.equal(summaries010.length, 2);
  assert.equal(decisions010.length, 8);
  assert.equal(
    orgs010.find(o => o.ref.id === 'org-acc_recvk7RE13eb36')?.properties?.legalName,
    'Nova Technology International Limited / 暖哇科技國際有限公司',
  );

  // Verify write Action succeeds under upgraded 0.10.0 runtimeId!
  const postUpgradeWrite = await okGw(
    base010,
    operatorToken020,
    '/ontology/actions',
    {
      action: 'RecordWorkItem',
      requestId: 'verify-010-upgrade-write-1',
      input: {
        project: { type: 'Project', id: 'proj-eigos' },
        ownerPerson: { type: 'Person', id: 'person-sonic' },
        id: 'wi-post-010-upgrade-check',
        name: 'Foundry 0.10.0 原地升级后写入可用性验证',
        status: 'done',
        progressRatio: 1,
      },
    },
    'post-0.10.0 upgrade RecordWorkItem',
  );
  assert.equal(postUpgradeWrite.id, 'wi-post-010-upgrade-check');

  console.log(
    JSON.stringify(
      {
        status: 'ok',
        verifiedCommit020: GENUINE_020_COMMIT,
        targetVersion: '0.3.0',
        foundryEngineVersion: '0.10.0',
        cases: {
          cleanDryRunPass: true,
          wildcardAllowDropRejected: true,
          injectedNonDerivableAbortsDryRunAndApply: true,
          optInAllowDropApplyPass: true,
          backupPermissions0700And0600: true,
          droppedObjectsArchivedVerbatim: true,
          tokensPreservedAndCrmSyncProvisioned: true,
          oldSchemaEigosPreservedIntact: true,
          newSchemaEigosV030Verified: true,
          novaUserWinsPreserved: true,
          inPlaceResidentTo010UpgradeZeroDataLoss: true,
        },
        oldSchema020OrgCount: oldOrgs.length,
        newSchema030Counts: {
          Organization: orgs030.length,
          Person: persons030.length,
          Opportunity: opps030.length,
          Project: projects030.length,
          Commitment: commitments030.length,
          Asset: assets030.length,
          ProjectSummary: summaries030.length,
          Decision: decisions030.length,
        },
        executiveOverviewStandard: {
          disclosureContext: overviewStd.disclosureContext,
          pendingDecisions: overviewStd.pendingDecisions.count,
          activeProjectSummaries: overviewStd.activeProjectSummariesCount,
        },
        executiveOverviewIncludingRestricted: {
          disclosureContext: overviewRestr.disclosureContext,
          pendingDecisions: overviewRestr.pendingDecisions.count,
          activeProjectSummaries: overviewRestr.activeProjectSummariesCount,
          assets: overviewRestr.ownedProductsAndAssets.assets.length,
          ownedProducts: overviewRestr.ownedProductsAndAssets.ownedProducts.length,
        },
      },
      null,
      2,
    ),
  );
} finally {
  if (server020) await new Promise(resolveClose => server020.close(resolveClose));
  if (server030) await new Promise(resolveClose => server030.close(resolveClose));
  if (db020) await db020.close().catch(() => {});
  if (db030) await db030.close().catch(() => {});
  if (containerId) {
    try {
      execFileSync('docker', ['rm', '-f', containerId], { stdio: 'ignore' });
    } catch {
      // ignore cleanup errors
    }
  }
  await rm(tmp020, { recursive: true, force: true }).catch(() => {});
  await rm(tmpHome, { recursive: true, force: true }).catch(() => {});
}
