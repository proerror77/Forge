#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, copyFile, cp, lstat, mkdir, readFile, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ALL_SECURITY_GROUPS,
  configureNativeFoundrySecurity,
  createDbPolicyReader,
  createPolicyMiddleware,
  createTokenVerifier,
  datasourceIngestGrants,
  preserveMultiSolutionEnvLines,
  propertySecurityGrants,
} from './resident-host.mjs';
import {
  buildSyncModel,
  DEFAULT_STATE_PATH,
  runSync,
} from '../sync/sync-crm-state.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const mdnFoundryDir = resolve(scriptDir, '..');

const DEFAULT_ENGINE_DIR = '/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine';
const DEFAULT_HOME_DIR = resolve(process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'));
const DEFAULT_SEED_PATH = join(mdnFoundryDir, 'data', 'initial-ledger-seed.json');
const DEFAULT_TARGET_SCHEMA = 'eigos_v030';
const PG_SCHEMA_RE = /^eigos(?:_[a-z0-9]+)*$/;
const ALLOW_DROP_ID_RE = /^[A-Za-z][A-Za-z0-9]*:[^\s*]+$/;
const CRM_ORG_PREFIX_RE = /^org-(?:acc|par)_/;
const CRM_PERSON_PREFIX_RE = /^person-con_/;

const LAUNCHD_LABELS = {
  gateway: 'com.mandonothing.mdn-company.gateway',
  worker: 'com.mandonothing.mdn-company.worker',
  indexer: 'com.mandonothing.mdn-company.indexer',
};

const VALID_CUSTOMER_STATUSES = new Set([
  'target', 'contacted', 'proposal_sent', 'negotiation', 'signed', 'paused', 'churned',
]);
const VALID_PARTNER_STATUSES = new Set([
  'discussing', 'onboarding', 'active', 'paused', 'terminated',
]);
const VALID_PARTNER_TYPES = new Set([
  'channel', 'delivery', 'tech', 'referral', 'supplier', 'other',
]);
const VALID_CURRENCIES = new Set([
  'USD', 'CNY', 'HKD', 'SGD', 'EUR', 'GBP', 'JPY', 'ZAR', 'AUD', 'CAD', 'CHF', 'INR', 'KRW', 'TWD',
]);
const VALID_OPP_TYPES = new Set([
  'sales', 'recruiting', 'financing', 'channel', 'research',
]);
const VALID_SUMMARY_KINDS = new Set([
  'milestone', 'blocker', 'risk', 'release', 'status_snapshot',
]);
const CLOSED_QUESTION_STATUSES = new Set([
  'resolved', 'closed', 'decided', 'superseded', 'confirmed', 'done',
  'closed_by_operator', 'operator_confirmed',
]);

function usageText() {
  return [
    'Usage: node mdn-foundry/deploy/migrate-resident-0.2-to-0.3.mjs [options]',
    '',
    'Strategy: Backup + Fresh-Schema Replay + Atomic Switch (old schema preserved for instant rollback).',
    '',
    'Options:',
    '  --dry-run                    Read-only export + derivability diff report (default; zero writes)',
    '  --apply                      Execute backup, fresh-schema 0.3.0 replay, verification, and switch',
    `  --home <dir>                 Resident home directory (default: ${DEFAULT_HOME_DIR})`,
    `  --engine <dir>               Foundry v0.10.0 dist/engine directory (default: ${DEFAULT_ENGINE_DIR})`,
    `  --seed <path>                0.3.0 initial-ledger-seed.json path (default: ${DEFAULT_SEED_PATH})`,
    `  --crm-state <path>           CRM state.ttl path (default: ${DEFAULT_STATE_PATH})`,
    `  --target-schema <name>       New PostgreSQL schema name matching /^eigos(?:_[a-z0-9]+)*$/ (default: ${DEFAULT_TARGET_SCHEMA})`,
    '  --allow-drop-id <Type:id>    Repeatable exact-match opt-in for non-derivable 0.2.0 objects (no wildcards)',
    '  --pg-container <name>        Docker PG17 container name for pg_dump (default: env MDN_PG_CONTAINER or mdn-company-pg17)',
    '  --gateway-url <url>          Override running 0.2.0 Gateway URL',
    '  --skip-launchd               Skip launchd plist reload/restart after switch',
    '  --skip-backup                Skip writing backup artifacts on --apply (not recommended for production)',
    '  --skip-crm-sync              Skip CRM state.ttl replay into target schema',
    '  -h, --help                   Show this help message',
  ].join('\n');
}

export function parseArgs(argv) {
  const opts = {
    mode: 'dry-run',
    homeDir: DEFAULT_HOME_DIR,
    engineDir: DEFAULT_ENGINE_DIR,
    seedPath: DEFAULT_SEED_PATH,
    crmStatePath: DEFAULT_STATE_PATH,
    targetSchema: DEFAULT_TARGET_SCHEMA,
    allowDropIds: [],
    pgContainer: null,
    gatewayUrl: null,
    skipLaunchd: false,
    skipBackup: false,
    skipCrmSync: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.mode = 'dry-run';
    else if (arg === '--apply') opts.mode = 'apply';
    else if (arg === '--home') opts.homeDir = resolve(argv[++i] ?? '');
    else if (arg === '--engine') opts.engineDir = resolve(argv[++i] ?? '');
    else if (arg === '--seed') opts.seedPath = resolve(argv[++i] ?? '');
    else if (arg === '--crm-state') opts.crmStatePath = resolve(argv[++i] ?? '');
    else if (arg === '--target-schema') opts.targetSchema = String(argv[++i] ?? '').trim();
    else if (arg === '--allow-drop-id') {
      const value = String(argv[++i] ?? '').trim();
      if (!ALLOW_DROP_ID_RE.test(value)) {
        throw new Error(`Invalid --allow-drop-id '${value}': must be exact '<Type>:<id>' with no wildcards`);
      }
      opts.allowDropIds.push(value);
    } else if (arg === '--pg-container') opts.pgContainer = String(argv[++i] ?? '').trim();
    else if (arg === '--gateway-url') opts.gatewayUrl = String(argv[++i] ?? '').trim();
    else if (arg === '--skip-launchd') opts.skipLaunchd = true;
    else if (arg === '--skip-backup') opts.skipBackup = true;
    else if (arg === '--skip-crm-sync') opts.skipCrmSync = true;
    else if (arg === '-h' || arg === '--help') opts.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }

  if (!opts.help && !PG_SCHEMA_RE.test(opts.targetSchema)) {
    throw new Error(`Invalid --target-schema '${opts.targetSchema}': must match ${PG_SCHEMA_RE}`);
  }
  return opts;
}

function parseEnvFile(content) {
  const parsed = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    parsed[key] = value;
  }
  return parsed;
}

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
  assert(ev && typeof ev === 'object', 'Missing evidence record');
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

function generateSecret(prefix) {
  return `${prefix}_${randomBytes(32).toString('hex')}`;
}

function timestampSlug(date = new Date()) {
  return date.toISOString().replaceAll(':', '').replaceAll('-', '').replace(/\.\d+Z$/, 'Z');
}

function shellQuote(str) {
  return `'${String(str).replaceAll("'", "'\\''")}'`;
}

function xmlEscape(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function buildLaunchdPlist({ label, nodeBin, hostScript, role, homeDir, logsDir }) {
  const pathEnv = [
    dirname(nodeBin),
    '/usr/local/bin',
    '/opt/homebrew/bin',
    '/usr/bin',
    '/bin',
  ].join(':');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(nodeBin)}</string>
    <string>${xmlEscape(hostScript)}</string>
    <string>${xmlEscape(role)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(homeDir)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>StandardOutPath</key>
  <string>${xmlEscape(join(logsDir, `${role}.out.log`))}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(join(logsDir, `${role}.err.log`))}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${xmlEscape(homedir())}</string>
    <key>MDN_COMPANY_HOME</key>
    <string>${xmlEscape(homeDir)}</string>
    <key>PATH</key>
    <string>${xmlEscape(pathEnv)}</string>
  </dict>
</dict>
</plist>
`;
}

async function writePrivateFile(filePath, content, mode = 0o600) {
  await writeFile(filePath, content, { encoding: 'utf8', mode });
  await chmod(filePath, mode);
}

async function writePrivateFileAtomic(filePath, content, mode = 0o600) {
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmpPath, content, { encoding: 'utf8', mode });
  await chmod(tmpPath, mode);
  await rename(tmpPath, filePath);
}

async function mkdirPrivate(dirPath) {
  await mkdir(dirPath, { recursive: true, mode: 0o700 });
  await chmod(dirPath, 0o700);
}

async function gwFetch(baseUrl, token, path, body) {
  const res = await fetch(baseUrl.replace(/\/$/, '') + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

async function gwOk(baseUrl, token, path, body, label) {
  const { status, data } = await gwFetch(baseUrl, token, path, body);
  assert.equal(status, 200, `${label} expected 200, got ${status}: ${JSON.stringify(data)}`);
  return data;
}

async function gwQueryAll(baseUrl, token, queryObj) {
  const items = [];
  let cursor = queryObj.cursor;
  for (let page = 0; page < 200; page += 1) {
    const q = cursor ? { ...queryObj, cursor } : queryObj;
    const res = await gwOk(baseUrl, token, '/ontology/query', { query: q }, `query(${queryObj.type})`);
    if (Array.isArray(res.items)) items.push(...res.items);
    const next = res.nextCursor ?? res.cursor;
    if (!next || next === cursor) break;
    cursor = next;
  }
  return items;
}

function isProcessLogType(typeDef) {
  const apiName = typeDef?.apiName ?? '';
  const interfaces = Array.isArray(typeDef?.interfaces) ? typeDef.interfaces : [];
  if (interfaces.includes('ProcessLog')) return true;
  return apiName.endsWith('Log');
}

/**
 * Step 1 (Read-Only): Export ALL objects and links from the running 0.2.0 Gateway.
 */
async function exportCurrentResident(gatewayUrl, operatorToken) {
  const health = await gwOk(gatewayUrl, operatorToken, '/health', undefined, 'GET /health');
  const ontologyRaw = await gwOk(gatewayUrl, operatorToken, '/ontology', undefined, 'GET /ontology');
  const doc = ontologyRaw.document ?? ontologyRaw;
  const objectTypes = Array.isArray(doc.objectTypes) ? doc.objectTypes : [];
  const linkTypes = Array.isArray(doc.linkTypes) ? doc.linkTypes : [];

  const objectsByType = {};
  const countsByType = {};
  const logTypes = new Set();

  for (const ot of objectTypes) {
    const typeName = ot.apiName;
    if (isProcessLogType(ot)) logTypes.add(typeName);
    const items = await gwQueryAll(gatewayUrl, operatorToken, { type: typeName });
    objectsByType[typeName] = items;
    countsByType[typeName] = items.length;
  }

  const links = [];
  for (const lt of linkTypes) {
    const fromType = lt.from?.type;
    const fromNav = lt.from?.name;
    const toType = lt.to?.type;
    if (!fromType || !fromNav || !toType) continue;
    const sourceItems = objectsByType[fromType] ?? [];
    for (const src of sourceItems) {
      if (!src?.ref) continue;
      let targets = [];
      try {
        targets = await gwQueryAll(gatewayUrl, operatorToken, {
          type: toType,
          from: { object: src.ref, link: fromNav },
        });
      } catch {
        continue;
      }
      for (const dst of targets) {
        if (!dst?.ref) continue;
        links.push({
          link: lt.apiName,
          from: src.ref,
          to: dst.ref,
        });
      }
    }
  }

  return {
    exportedAt: new Date().toISOString(),
    gatewayUrl,
    health,
    ontology: {
      id: doc.id ?? null,
      version: doc.version ?? null,
      definitionDigest: health.definitionDigest ?? null,
      activeRelease: health.ontologyRelease ?? null,
    },
    logTypes: [...logTypes],
    countsByType,
    objectsByType,
    links,
  };
}

/**
 * Step 2: Compute exact set of business object IDs derivable from 0.3.0 seed + CRM state.ttl.
 */
async function computeDerivableIds(seedPath, crmStatePath) {
  const seed = JSON.parse(await readFile(seedPath, 'utf8'));
  assert.equal(seed.targetOntology, 'MDNCompany', `Unsupported seed targetOntology: ${seed.targetOntology}`);
  assert.equal(seed.targetOntologyVersion, '0.3.0', `Seed must target MDNCompany 0.3.0, got: ${seed.targetOntologyVersion}`);

  const derivable = new Map();
  const add = (type, id) => {
    if (!type || !id) return;
    if (!derivable.has(type)) derivable.set(type, new Set());
    derivable.get(type).add(String(id));
  };

  for (const org of seed.organizations ?? []) add('Organization', org.id);
  for (const person of seed.persons ?? seed.people ?? []) add('Person', person.id);
  for (const opp of seed.opportunities ?? []) add('Opportunity', opp.id);
  for (const proj of seed.projects ?? []) add('Project', proj.id);

  for (const c of seed.commitments ?? []) {
    add('Commitment', c.id);
    add('AcceptanceCriterion', c.id);
    add('Evidence', `scope:${c.id}`);
    if (c.deliverableVersion) {
      const dvId = `${c.id}:${c.deliverableVersion.version}`;
      add('DeliverableVersion', dvId);
      add('Evidence', `verification:${dvId}`);
      if (c.acceptanceReview) {
        add('AcceptanceReview', dvId);
        add('Evidence', `decision:${dvId}`);
      }
    }
  }

  for (const asset of seed.assets ?? []) add('Asset', asset.id);
  for (const summary of seed.projectSummaries ?? []) {
    add('ProjectSummary', summary.id);
    add('Evidence', `summary:${summary.id}`);
  }
  for (const oq of (seed.openQuestions ?? []).filter(isOpenQuestionPending)) {
    add('Decision', toDecisionId(oq.id));
  }

  let crmModel = null;
  if (crmStatePath && existsSync(crmStatePath)) {
    const ttlText = await readFile(crmStatePath, 'utf8');
    crmModel = buildSyncModel(ttlText, { statePath: crmStatePath });
    for (const org of crmModel.organizations ?? []) add('Organization', org.id);
    for (const person of crmModel.persons ?? []) add('Person', person.id);
    for (const opp of crmModel.opportunities ?? []) add('Opportunity', opp.id);
  }

  return { seed, crmModel, derivable };
}

function evaluateDerivabilityDiff(exported, derivable, allowDropIdList) {
  const logTypeSet = new Set(exported.logTypes ?? []);
  const allowDropSet = new Set(allowDropIdList);
  const matchedAllowDrop = new Set();

  let totalBusinessObjects = 0;
  let derivableCount = 0;
  let autoGeneratedLogCount = 0;
  const blockingNonDerivable = [];
  const acknowledgedDrops = [];
  const acknowledgedDropRecords = [];

  for (const [type, items] of Object.entries(exported.objectsByType ?? {})) {
    if (logTypeSet.has(type)) {
      autoGeneratedLogCount += items.length;
      continue;
    }
    const allowedSet = derivable.get(type) ?? new Set();
    for (const item of items) {
      totalBusinessObjects += 1;
      const id = item?.ref?.id ?? item?.properties?.id;
      if (allowedSet.has(id)) {
        derivableCount += 1;
        continue;
      }
      const key = `${type}:${id}`;
      const summaryEntry = {
        type,
        id,
        key,
        name: item?.properties?.name ?? null,
        status: item?.properties?.status ?? null,
        revocationReason: item?.properties?.revocationReason ?? null,
      };
      if (allowDropSet.has(key)) {
        matchedAllowDrop.add(key);
        acknowledgedDrops.push(summaryEntry);
        const relatedLinks = (exported.links ?? []).filter(
          edge =>
            (edge.from?.type === type && edge.from?.id === id) ||
            (edge.to?.type === type && edge.to?.id === id),
        );
        acknowledgedDropRecords.push({
          ...summaryEntry,
          object: item,
          links: relatedLinks,
        });
      } else {
        blockingNonDerivable.push(summaryEntry);
      }
    }
  }

  const unusedAllowDropIds = [...allowDropSet].filter(k => !matchedAllowDrop.has(k));

  return {
    totalBusinessObjects,
    derivableCount,
    autoGeneratedLogCount,
    blockingNonDerivable,
    acknowledgedDrops,
    acknowledgedDropRecords,
    unusedAllowDropIds,
    suggestedFlags: blockingNonDerivable.map(entry => `--allow-drop-id ${entry.key}`),
  };
}

function dockerContainerRunning(name) {
  if (!name) return false;
  try {
    const out = execFileSync('docker', ['inspect', '--format', '{{.State.Running}}', name], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out === 'true';
  } catch {
    return false;
  }
}

function dumpSchemaSql({ databaseUrl, schema, pgContainer }) {
  assert(PG_SCHEMA_RE.test(schema), `Invalid schema name for pg_dump: ${schema}`);
  const parsed = new URL(databaseUrl);
  const pgUser = decodeURIComponent(parsed.username || 'postgres');
  const pgPassword = decodeURIComponent(parsed.password || '');
  const pgDb = decodeURIComponent(parsed.pathname.replace(/^\//, '') || 'postgres');
  const pgHost = parsed.hostname || '127.0.0.1';
  const pgPort = parsed.port || '5432';

  if (dockerContainerRunning(pgContainer)) {
    return execFileSync(
      'docker',
      [
        'exec',
        '-e', `PGPASSWORD=${pgPassword}`,
        pgContainer,
        'pg_dump',
        '-U', pgUser,
        '-d', pgDb,
        `--schema=${schema}`,
        '--no-owner',
        '--no-privileges',
      ],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] },
    );
  }

  return execFileSync(
    'pg_dump',
    [
      '-h', pgHost,
      '-p', pgPort,
      '-U', pgUser,
      '-d', pgDb,
      `--schema=${schema}`,
      '--no-owner',
      '--no-privileges',
    ],
    {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, PGPASSWORD: pgPassword },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
}

async function createBackupArtifacts({
  homeDir,
  timestamp,
  oldSchema,
  databaseUrl,
  pgContainer,
  exported,
  acknowledgedDropRecords,
}) {
  const backupsRoot = join(homeDir, 'backups');
  const backupDir = join(backupsRoot, timestamp);
  const snapshotDir = join(backupDir, 'snapshot');
  await mkdirPrivate(backupsRoot);
  await mkdirPrivate(backupDir);
  await mkdirPrivate(snapshotDir);

  const exportFile = join(backupDir, 'export-0.2.0.json');
  await writePrivateFile(exportFile, JSON.stringify(exported, null, 2) + '\n', 0o600);

  const sqlDump = dumpSchemaSql({ databaseUrl, schema: oldSchema, pgContainer });
  assert(sqlDump && sqlDump.trim().length > 0, `pg_dump for schema '${oldSchema}' produced empty output`);
  const sqlFile = join(backupDir, `pg-schema-${oldSchema}.sql`);
  await writePrivateFile(sqlFile, sqlDump, 0o600);

  let droppedObjectsFile = null;
  if (acknowledgedDropRecords.length > 0) {
    droppedObjectsFile = join(backupDir, 'dropped-objects.json');
    await writePrivateFile(
      droppedObjectsFile,
      JSON.stringify(
        {
          recordedAt: new Date().toISOString(),
          sourceSchema: oldSchema,
          sourceOntology: exported.ontology,
          count: acknowledgedDropRecords.length,
          droppedObjects: acknowledgedDropRecords,
        },
        null,
        2,
      ) + '\n',
      0o600,
    );
  }

  // Snapshot pre-migration files & directories for instant rollback
  const fileSnapshots = [
    ['env', join(homeDir, 'env')],
    ['tokens.json', join(homeDir, 'tokens.json')],
    ['setup-receipt.json', join(homeDir, 'state', 'setup-receipt.json')],
    ['crm-sync-checkpoint.json', join(homeDir, 'state', 'crm-sync-checkpoint.json')],
  ];
  for (const [name, src] of fileSnapshots) {
    if (existsSync(src)) {
      const dst = join(snapshotDir, name);
      await copyFile(src, dst);
      await chmod(dst, 0o600);
    }
  }

  for (const dirName of ['installation', 'runtime']) {
    const srcDir = join(homeDir, dirName);
    if (existsSync(srcDir)) {
      const dstDir = join(snapshotDir, dirName);
      await cp(srcDir, dstDir, { recursive: true });
      await chmod(dstDir, 0o700);
    }
  }

  return {
    backupDir,
    snapshotDir,
    exportFile,
    sqlFile,
    droppedObjectsFile,
  };
}

function buildNextTokensDoc(existingTokensDoc, { publicUrl, companyOwner, reviewerOwner }) {
  const existingTokens = existingTokensDoc?.tokens ?? {};
  const roleSpecs = {
    operator: {
      owner: companyOwner,
      clientId: 'sonic-operator',
      profile: 'operator',
      scopes: ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write'],
    },
    'operator-reviewer': {
      owner: reviewerOwner,
      clientId: 'sonic-operator-reviewer',
      profile: 'operator_reviewer',
      scopes: ['ontology:read', 'ontology:write'],
    },
    'dots-readonly': {
      owner: companyOwner,
      clientId: 'pa-dots-readonly',
      profile: 'pa_readonly',
      scopes: ['ontology:read'],
    },
    'grok-readonly': {
      owner: companyOwner,
      clientId: 'pa-grok-readonly',
      profile: 'pa_readonly',
      scopes: ['ontology:read'],
    },
    'hermes-readonly': {
      owner: companyOwner,
      clientId: 'pa-hermes-readonly',
      profile: 'pa_readonly',
      scopes: ['ontology:read'],
    },
    'sales-readonly': {
      owner: companyOwner,
      clientId: 'pa-sales-readonly',
      profile: 'pa_sales_readonly',
      scopes: ['ontology:read'],
    },
    'delivery-readonly': {
      owner: companyOwner,
      clientId: 'pa-delivery-readonly',
      profile: 'pa_delivery_readonly',
      scopes: ['ontology:read'],
    },
    'executive-readonly': {
      owner: companyOwner,
      clientId: 'pa-executive-readonly',
      profile: 'pa_executive_readonly',
      scopes: ['ontology:read'],
    },
    'pa-curator': {
      owner: companyOwner,
      clientId: 'pa-curator-internal',
      profile: 'pa_curator',
      scopes: ['ontology:read', 'ontology:write'],
    },
    'crm-sync': {
      owner: companyOwner,
      clientId: 'crm-sync-ingest',
      profile: 'crm_sync',
      scopes: ['ontology:read', 'ontology:write'],
    },
  };

  const tokens = {};
  const preservedAliases = [];
  const createdAliases = [];

  // Preserve any extra custom aliases that already existed
  for (const [alias, record] of Object.entries(existingTokens)) {
    if (!Object.hasOwn(roleSpecs, alias) && record && typeof record.token === 'string') {
      tokens[alias] = { ...record };
      preservedAliases.push(alias);
    }
  }

  for (const [alias, spec] of Object.entries(roleSpecs)) {
    const prev = existingTokens[alias];
    const hasValidExisting = typeof prev?.token === 'string' && prev.token.length >= 32;
    const tokenValue = hasValidExisting
      ? prev.token
      : generateSecret(`mdn_${alias.replaceAll('-', '_')}`);
    if (hasValidExisting) preservedAliases.push(alias);
    else createdAliases.push(alias);
    tokens[alias] = {
      token: tokenValue,
      owner: spec.owner,
      clientId: spec.clientId,
      profile: spec.profile,
      scopes: spec.scopes,
    };
  }

  return {
    tokensDoc: {
      schemaVersion: '2.0.0',
      gatewayUrl: publicUrl,
      mcpUrl: `${publicUrl}/mcp`,
      owner: companyOwner,
      reviewerOwner,
      tokens,
    },
    preservedAliases,
    createdAliases,
  };
}

async function replaySeed030ViaGateway({ gatewayUrl, operatorToken, crmSyncToken, seed }) {
  const runAction = (action, requestId, input, token = operatorToken) =>
    gwOk(gatewayUrl, token, '/ontology/actions', { action, requestId, input }, `${action}(${requestId})`);
  const query = q => gwQueryAll(gatewayUrl, operatorToken, q);
  const follow = (object, link, type) => query({ type, from: { object, link } });
  const readOne = async (type, id) => {
    const [item] = await query({ type, where: { id } });
    assert(item, `Missing ${type}:${id}`);
    return item;
  };

  async function submitAndAwaitIndex(source, stream, offset, observedAt, rows) {
    if (!rows.length) return null;
    const submitted = await gwOk(
      gatewayUrl,
      crmSyncToken,
      '/ontology/services/submit_index',
      { source, stream, offset, mode: 'batch', observedAt, rows, deleted: [] },
      `submit_index(${source}:${stream}#${offset})`,
    );
    const deadline = Date.now() + 60_000;
    for (;;) {
      const status = await gwOk(
        gatewayUrl,
        crmSyncToken,
        '/ontology/services/index_status',
        { id: submitted.id },
        `index_status(${submitted.id})`,
      );
      if (status.state === 'applied') return status;
      if (status.state === 'failed' || status.state === 'canceled') {
        throw new Error(`Datasource index ${source}#${offset} ended in state='${status.state}': ${status.error ?? ''}`);
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for datasource index ${source}#${offset} (${submitted.id})`);
      }
      await delay(100);
    }
  }

  let actionCalls = 0;
  let indexTransactions = 0;
  const seedObservedAt = isIsoDateTime(seed.generatedAt) ? seed.generatedAt : '2026-11-29T00:00:00Z';

  // Step 1: Organizations
  const orgRefs = new Map();
  const crmOrgRows = [];
  const postIngestOrgConfirmations = [];

  for (const org of seed.organizations ?? []) {
    const aliases = Array.isArray(org.aliases)
      ? org.aliases.filter(a => typeof a === 'string' && a.trim().length > 0)
      : undefined;
    const mergedSources = Array.isArray(org.additionalProvenance) && org.additionalProvenance.length > 0
      ? `归并来源: ${org.additionalProvenance.map(p => p.sourceId).filter(Boolean).join(', ')}`
      : undefined;
    const notes = org.notes ?? mergedSources;
    const legalName =
      typeof org.legalName === 'string' && !/^待确认/.test(org.legalName.trim())
        ? org.legalName.trim()
        : undefined;
    const prov = extractProvenance(org.provenance);

    if (CRM_ORG_PREFIX_RE.test(org.id)) {
      crmOrgRows.push(compact({
        id: org.id,
        name: org.name,
        orgRole: org.orgRole,
        aliases: aliases?.length ? aliases : undefined,
        partnerType: VALID_PARTNER_TYPES.has(org.partnerType) ? org.partnerType : undefined,
        customerStatus: VALID_CUSTOMER_STATUSES.has(org.customerStatus) ? org.customerStatus : undefined,
        partnerStatus: VALID_PARTNER_STATUSES.has(org.partnerStatus) ? org.partnerStatus : undefined,
        industry: org.industry,
        sourceChannel: org.sourceChannel,
        customerType: org.customerType,
        cooperationMode: org.cooperationMode,
        notes,
        sourceSystem: prov.sourceSystem,
        sourceId: prov.sourceId,
        sourceVersion: prov.sourceVersion,
        occurredAt: prov.occurredAt,
      }));
      orgRefs.set(org.id, { type: 'Organization', id: org.id });
      if (legalName || prov.confirmationState === 'confirmed') {
        postIngestOrgConfirmations.push({
          id: org.id,
          legalName,
          confirmationState: prov.confirmationState,
        });
      }
    } else {
      const ref = await runAction(
        'RegisterOrganization',
        `seed:org:${org.id}`,
        compact({
          id: org.id,
          name: org.name,
          orgRole: org.orgRole,
          legalName,
          aliases: aliases?.length ? aliases : undefined,
          partnerType: VALID_PARTNER_TYPES.has(org.partnerType) ? org.partnerType : undefined,
          customerStatus: VALID_CUSTOMER_STATUSES.has(org.customerStatus) ? org.customerStatus : undefined,
          partnerStatus: VALID_PARTNER_STATUSES.has(org.partnerStatus) ? org.partnerStatus : undefined,
          industry: org.industry,
          sourceChannel: org.sourceChannel,
          customerType: org.customerType,
          cooperationMode: org.cooperationMode,
          notes,
          ...prov,
        }),
      );
      actionCalls += 1;
      orgRefs.set(org.id, ref);
    }
  }

  if (crmOrgRows.length > 0) {
    await submitAndAwaitIndex('CrmOrganizationSource', 'seed-initial-ledger', 1, seedObservedAt, crmOrgRows);
    indexTransactions += 1;
  }

  for (const confirmSpec of postIngestOrgConfirmations) {
    const current = await readOne('Organization', confirmSpec.id);
    const needsLegal = confirmSpec.legalName && current.properties.legalName !== confirmSpec.legalName;
    const needsState = confirmSpec.confirmationState && current.properties.confirmationState !== confirmSpec.confirmationState;
    if (needsLegal || needsState) {
      await runAction(
        'UpdateOrganizationProfile',
        `seed:org-confirm:${confirmSpec.id}`,
        compact({
          organization: current.ref,
          expectedRevision: current.revision,
          legalName: confirmSpec.legalName,
          confirmationState: confirmSpec.confirmationState,
        }),
      );
      actionCalls += 1;
    }
  }

  // Step 1.5: Persons
  const personRefs = new Map();
  const crmPersonRows = [];
  const crmPersonOrgLinks = [];

  for (const person of seed.persons ?? seed.people ?? []) {
    const orgIds = Array.isArray(person.organizationIds)
      ? person.organizationIds
      : (person.organizationId ? [person.organizationId] : []);
    const organizations = orgIds.map(oid => orgRefs.get(oid)).filter(Boolean);
    const prov = extractProvenance(person.provenance);

    if (CRM_PERSON_PREFIX_RE.test(person.id)) {
      crmPersonRows.push(compact({
        id: person.id,
        name: person.name,
        roleTitle: person.roleTitle,
        contactValidity: person.contactValidity,
        sourceSystem: prov.sourceSystem,
        sourceId: prov.sourceId,
        sourceVersion: prov.sourceVersion,
        occurredAt: prov.occurredAt,
      }));
      personRefs.set(person.id, { type: 'Person', id: person.id });
      if (organizations.length > 0) {
        crmPersonOrgLinks.push({ person: { type: 'Person', id: person.id }, organizations });
      }
    } else {
      const ref = await runAction(
        'RegisterPerson',
        `seed:person:${person.id}`,
        compact({
          id: person.id,
          name: person.name,
          organizations: organizations.length > 0 ? organizations : undefined,
          roleTitle: person.roleTitle,
          contactValidity: person.contactValidity,
          channelRef: person.channelRef,
          ...prov,
        }),
      );
      actionCalls += 1;
      personRefs.set(person.id, ref);
    }
  }

  if (crmPersonRows.length > 0) {
    await submitAndAwaitIndex('CrmPersonSource', 'seed-initial-ledger', 1, seedObservedAt, crmPersonRows);
    indexTransactions += 1;
  }
  for (const rel of crmPersonOrgLinks) {
    await runAction(
      'LinkCrmRelationships',
      `seed:link-person-orgs:${rel.person.id}`,
      { person: rel.person, organizations: rel.organizations },
      crmSyncToken,
    );
    actionCalls += 1;
  }

  const defaultOwnerPersonRef = personRefs.get('person-sonic');
  const defaultInternalOrgRef = orgRefs.get('org-mandonothing');

  // Step 2: Opportunities
  const oppRefs = new Map();
  for (const opp of seed.opportunities ?? []) {
    const organization = opp.organizationId ? orgRefs.get(opp.organizationId) : undefined;
    assert(!opp.organizationId || organization, `Opportunity ${opp.id} references missing Organization ${opp.organizationId}`);
    const ownerPerson = (opp.ownerPersonId ? personRefs.get(opp.ownerPersonId) : null) ?? defaultOwnerPersonRef;
    assert(ownerPerson, `Opportunity ${opp.id} missing canonical ownerPerson`);
    const primaryContact = opp.primaryContactId ? personRefs.get(opp.primaryContactId) : undefined;
    const rawAmount = typeof opp.amount === 'number' ? opp.amount : opp.amountUsd;
    const rawCurrency = typeof opp.currency === 'string' ? opp.currency.toUpperCase() : undefined;
    const ref = await runAction(
      'RecordOpportunity',
      `seed:opp:${opp.id}`,
      compact({
        id: opp.id,
        name: opp.name,
        stage: opp.stage,
        organization,
        primaryContact,
        ownerPerson,
        opportunityType: VALID_OPP_TYPES.has(opp.opportunityType) ? opp.opportunityType : undefined,
        amount: typeof rawAmount === 'number' && rawAmount >= 0 ? rawAmount : undefined,
        currency: VALID_CURRENCIES.has(rawCurrency) ? rawCurrency : undefined,
        pricingStatus: opp.pricingStatus,
        winRate: typeof opp.winRate === 'number' && opp.winRate >= 0 && opp.winRate <= 100 ? opp.winRate : undefined,
        nextAction: opp.nextAction ?? opp.nextActionSummary,
        nextActionDue: opp.nextActionDue,
        ...extractProvenance(opp.provenance),
      }),
    );
    actionCalls += 1;
    oppRefs.set(opp.id, ref);
  }

  // Step 3: Projects
  const projectRefs = new Map();
  const projectNames = new Map();
  for (const proj of seed.projects ?? []) {
    const clientOrgId = proj.clientOrganizationId ?? proj.commissionerOrgId;
    const clientOrganization = clientOrgId && orgRefs.has(clientOrgId) ? orgRefs.get(clientOrgId) : undefined;
    const businessOwnerOrg = (proj.businessOwnerOrgId && orgRefs.get(proj.businessOwnerOrgId)) ?? defaultInternalOrgRef;
    const commissionerOrg = proj.commissionerOrgId && orgRefs.has(proj.commissionerOrgId)
      ? orgRefs.get(proj.commissionerOrgId)
      : undefined;
    const executorOrg = proj.executorOrgId && orgRefs.has(proj.executorOrgId)
      ? orgRefs.get(proj.executorOrgId)
      : defaultInternalOrgRef;
    const primaryOwnerPerson = (proj.primaryOwnerPersonId && personRefs.get(proj.primaryOwnerPersonId)) ?? defaultOwnerPersonRef;
    assert(businessOwnerOrg, `Project ${proj.id} missing canonical businessOwnerOrg`);
    assert(primaryOwnerPerson, `Project ${proj.id} missing canonical primaryOwnerPerson`);
    const rawOppId = proj.originOpportunityId ?? proj.provenance?.linkedOpportunityId;
    let originOpportunity;
    if (rawOppId) {
      if (oppRefs.has(rawOppId)) originOpportunity = oppRefs.get(rawOppId);
      else if (oppRefs.has(`opp-${rawOppId}`)) originOpportunity = oppRefs.get(`opp-${rawOppId}`);
    }
    const ref = await runAction(
      'RegisterProject',
      `seed:proj:${proj.id}`,
      compact({
        id: proj.id,
        name: proj.name,
        kind: proj.kind,
        objective: proj.objective,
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
        commissionerOrg,
        executorOrg,
        primaryOwnerPerson,
        ...extractProvenance(proj.provenance),
      }),
    );
    actionCalls += 1;
    projectRefs.set(proj.id, ref);
    projectNames.set(proj.id, proj.name);
  }

  // Step 4: Commitments -> DeliverableVersion -> AcceptanceReview
  for (const c of seed.commitments ?? []) {
    const project = projectRefs.get(c.projectId);
    assert(project, `Commitment ${c.id} references missing Project ${c.projectId}`);
    const ownerPerson = (c.ownerPersonId ? personRefs.get(c.ownerPersonId) : null) ?? defaultOwnerPersonRef;
    const recipientOrg = c.recipientOrgId ? orgRefs.get(c.recipientOrgId) : defaultInternalOrgRef;
    assert(ownerPerson, `Commitment ${c.id} missing canonical ownerPerson`);
    assert(recipientOrg, `Commitment ${c.id} missing canonical recipientOrg`);
    const commitmentRef = await runAction(
      'RecordCommitment',
      `seed:commit:${c.id}`,
      compact({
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
      }),
    );
    actionCalls += 1;

    let deliveryRef = null;
    if (c.deliverableVersion) {
      const dv = c.deliverableVersion;
      const existingDeliveries = await follow(commitmentRef, 'deliveryVersions', 'DeliverableVersion');
      const foundDelivery = existingDeliveries.find(item => item.properties.version === dv.version);
      if (foundDelivery) {
        deliveryRef = foundDelivery.ref;
      } else {
        const current = await readOne('Commitment', c.id);
        deliveryRef = await runAction(
          'SubmitDeliverable',
          `seed:deliver:${c.id}:${dv.version}`,
          compact({
            commitment: commitmentRef,
            expectedRevision: current.revision,
            version: dv.version,
            name: dv.name ?? `${c.name} (${dv.version})`,
            artifactRef: dv.artifactRef,
            verification: sanitizeEvidence(dv.verificationEvidence),
          }),
        );
        actionCalls += 1;
      }
    }

    if (c.acceptanceReview) {
      assert(deliveryRef, `Commitment ${c.id} has acceptanceReview without deliverableVersion`);
      const existingReviews = await follow(deliveryRef, 'review', 'AcceptanceReview');
      if (existingReviews.length === 0) {
        const ar = c.acceptanceReview;
        const current = await readOne('Commitment', c.id);
        const reviewerPerson = (ar.reviewerPersonId ? personRefs.get(ar.reviewerPersonId) : null) ?? defaultOwnerPersonRef;
        assert(reviewerPerson, `AcceptanceReview ${c.id} missing canonical reviewerPerson`);
        await runAction(
          'RecordAcceptance',
          `seed:accept:${c.id}:${c.deliverableVersion.version}`,
          compact({
            commitment: commitmentRef,
            expectedRevision: current.revision,
            delivery: deliveryRef,
            result: ar.result,
            reviewerPerson,
            authorityBasis: ar.authorityBasis,
            decisionEvidence: sanitizeEvidence(ar.decisionEvidence),
          }),
        );
        actionCalls += 1;
      }
    }
  }

  // Step 5: Assets
  for (const asset of seed.assets ?? []) {
    const linkedProjectId = asset.projectId ?? asset.linkedProjectId;
    const project = linkedProjectId && projectRefs.has(linkedProjectId) ? projectRefs.get(linkedProjectId) : undefined;
    const ownerOrg = (asset.ownerOrgId ? orgRefs.get(asset.ownerOrgId) : null) ?? defaultInternalOrgRef;
    const maintainerPerson = (asset.maintainerPersonId ? personRefs.get(asset.maintainerPersonId) : null) ?? defaultOwnerPersonRef;
    assert(ownerOrg, `Asset ${asset.id} missing canonical ownerOrg`);
    assert(maintainerPerson, `Asset ${asset.id} missing canonical maintainerPerson`);
    await runAction(
      'RegisterAsset',
      `seed:asset:${asset.id}`,
      compact({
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
      }),
    );
    actionCalls += 1;
  }

  // Step 6: ProjectSummaries
  const summaryRefs = new Map();
  for (const summary of seed.projectSummaries ?? []) {
    const project = summary.projectId ? projectRefs.get(summary.projectId) : undefined;
    assert(project, `ProjectSummary ${summary.id} requires a registered Project (${summary.projectId})`);
    const supersedes = summary.supersedesId && summaryRefs.has(summary.supersedesId)
      ? summaryRefs.get(summary.supersedesId)
      : undefined;
    assert(summary.evidence && typeof summary.evidence === 'object', `ProjectSummary ${summary.id} requires structured evidence`);
    const ref = await runAction(
      'PublishProjectSummary',
      `seed:summary:${summary.id}`,
      compact({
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
        summaryKind: VALID_SUMMARY_KINDS.has(summary.summaryKind) ? summary.summaryKind : 'status_snapshot',
        summaryText: summary.summaryText,
        expiresAt: isIsoDateTime(summary.expiresAt) ? summary.expiresAt : undefined,
        supersedes,
      }),
    );
    actionCalls += 1;
    summaryRefs.set(summary.id, ref);
  }

  // Step 7: Pending Decisions
  const referenceTime = isIsoDateTime(seed.generatedAt) ? seed.generatedAt : new Date().toISOString();
  for (const oq of (seed.openQuestions ?? []).filter(isOpenQuestionPending)) {
    const decisionId = toDecisionId(oq.id);
    const matchedProjectId = (oq.relatedEntityIds ?? []).find(entityId => projectRefs.has(entityId));
    const project = matchedProjectId ? projectRefs.get(matchedProjectId) : undefined;
    const deciderPerson = (oq.deciderPersonId ? personRefs.get(oq.deciderPersonId) : null) ?? defaultOwnerPersonRef;
    assert(deciderPerson, `Decision ${oq.id} missing canonical deciderPerson`);
    const affectedScope = oq.affectedScope
      ?? (Array.isArray(oq.relatedEntityIds) && oq.relatedEntityIds.length > 0
        ? oq.relatedEntityIds.join(', ')
        : (oq.category ?? 'MDNCompany'));
    const titleSuffix = oq.title ?? oq.category ?? 'pending_decision';
    await runAction(
      'RecordDecision',
      `seed:decision:${oq.id}`,
      compact({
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
        sourceVersion: seed.generatedAt ?? '2026-11-29',
        occurredAt: referenceTime,
        confirmationState: 'provisional',
      }),
    );
    actionCalls += 1;
  }

  return { actionCalls, indexTransactions, referenceTime };
}

async function waitForLiveGatewayHealth(publicUrl, expectedDigest) {
  const deadline = Date.now() + 90_000;
  let lastError = 'gateway unreachable';
  for (;;) {
    try {
      const res = await fetch(`${publicUrl.replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(3000) });
      if (res.status === 200) {
        const data = await res.json();
        if (data.status === 'ok' && data.definitionDigest === expectedDigest) {
          return data;
        }
        lastError = `unexpected health digest=${data.definitionDigest ?? 'null'} (expected ${expectedDigest})`;
      } else {
        lastError = `HTTP ${res.status}`;
      }
    } catch (err) {
      lastError = err.message;
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for live Gateway ${publicUrl}/health: ${lastError}`);
    }
    await delay(300);
  }
}

function buildRollbackCommand({ homeDir, snapshotDir, skipLaunchd }) {
  const parts = [
    `cp -a ${shellQuote(join(snapshotDir, 'env'))} ${shellQuote(join(homeDir, 'env'))}`,
    `cp -a ${shellQuote(join(snapshotDir, 'tokens.json'))} ${shellQuote(join(homeDir, 'tokens.json'))}`,
    `rm -rf ${shellQuote(join(homeDir, 'installation'))} ${shellQuote(join(homeDir, 'runtime'))}`,
    `cp -a ${shellQuote(join(snapshotDir, 'installation'))} ${shellQuote(join(homeDir, 'installation'))}`,
    `cp -a ${shellQuote(join(snapshotDir, 'runtime'))} ${shellQuote(join(homeDir, 'runtime'))}`,
  ];
  if (existsSync(join(snapshotDir, 'setup-receipt.json'))) {
    parts.push(
      `cp -a ${shellQuote(join(snapshotDir, 'setup-receipt.json'))} ${shellQuote(join(homeDir, 'state', 'setup-receipt.json'))}`,
    );
  }
  if (existsSync(join(snapshotDir, 'crm-sync-checkpoint.json'))) {
    parts.push(
      `cp -a ${shellQuote(join(snapshotDir, 'crm-sync-checkpoint.json'))} ${shellQuote(join(homeDir, 'state', 'crm-sync-checkpoint.json'))}`,
    );
  }
  if (!skipLaunchd) {
    parts.push(`${shellQuote(join(homeDir, 'runtime', 'mdn-company-ctl.sh'))} restart`);
  }
  return parts.join(' && ');
}

export async function runMigration(opts) {
  const envFile = join(opts.homeDir, 'env');
  const tokensFile = join(opts.homeDir, 'tokens.json');
  assert(existsSync(tokensFile), `Missing tokens file: ${tokensFile}`);

  const existingEnv = existsSync(envFile) ? parseEnvFile(readFileSync(envFile, 'utf8')) : {};
  const existingTokensDoc = JSON.parse(readFileSync(tokensFile, 'utf8'));
  const operatorToken = existingTokensDoc?.tokens?.operator?.token;
  assert(typeof operatorToken === 'string' && operatorToken.length >= 16, `Missing operator token in ${tokensFile}`);

  const oldSchema = existingEnv.EIGOS_PG_SCHEMA || 'eigos';
  assert(PG_SCHEMA_RE.test(oldSchema), `Existing schema '${oldSchema}' does not match ${PG_SCHEMA_RE}`);
  assert(
    opts.targetSchema !== oldSchema,
    `--target-schema ('${opts.targetSchema}') must differ from current schema ('${oldSchema}') to preserve rollback safety`,
  );

  const gatewayUrl = opts.gatewayUrl || existingTokensDoc.gatewayUrl || existingEnv.PUBLIC_URL || 'http://127.0.0.1:4780';
  const companyOwner = existingEnv.MDN_COMPANY_OWNER || existingTokensDoc.owner || 'sonic';
  const reviewerOwner = existingEnv.MDN_COMPANY_REVIEWER_OWNER || existingTokensDoc.reviewerOwner || 'sonic-reviewer';
  const pgContainer = opts.pgContainer || existingEnv.MDN_PG_CONTAINER || 'mdn-company-pg17';
  const databaseUrl = existingEnv.DATABASE_URL || null;

  // Step 1: Read-only export from running 0.2.0 Gateway
  const exported = await exportCurrentResident(gatewayUrl, operatorToken);

  // Step 2: Strict derivability diff gate (runs BEFORE any write or backup mutation)
  const { seed, crmModel, derivable } = await computeDerivableIds(opts.seedPath, opts.crmStatePath);
  const diff = evaluateDerivabilityDiff(exported, derivable, opts.allowDropIds);

  if (diff.blockingNonDerivable.length > 0) {
    const blockedReport = {
      status: 'blocked_non_derivable',
      mode: opts.mode,
      homeDir: opts.homeDir,
      oldSchema,
      targetSchema: opts.targetSchema,
      sourceOntology: exported.ontology,
      exportedCounts: exported.countsByType,
      totalBusinessObjects: diff.totalBusinessObjects,
      derivableCount: diff.derivableCount,
      autoGeneratedLogCount: diff.autoGeneratedLogCount,
      blockingNonDerivableCount: diff.blockingNonDerivable.length,
      blockingNonDerivable: diff.blockingNonDerivable,
      acknowledgedDrops: diff.acknowledgedDrops,
      unusedAllowDropIds: diff.unusedAllowDropIds,
      suggestedFlags: diff.suggestedFlags,
      zeroWritesConfirmed: true,
    };
    return { exitCode: 2, report: blockedReport };
  }

  if (opts.mode === 'dry-run') {
    const dryRunReport = {
      status: 'dry_run_ok',
      mode: 'dry-run',
      homeDir: opts.homeDir,
      oldSchema,
      targetSchema: opts.targetSchema,
      sourceOntology: exported.ontology,
      targetOntology: { id: 'MDNCompany', version: '0.3.0' },
      seedPath: opts.seedPath,
      crmStatePath: existsSync(opts.crmStatePath) ? opts.crmStatePath : null,
      crmSyncAvailable: Boolean(crmModel),
      exportedCounts: exported.countsByType,
      exportedLinksCount: exported.links.length,
      totalBusinessObjects: diff.totalBusinessObjects,
      derivableCount: diff.derivableCount,
      autoGeneratedLogCount: diff.autoGeneratedLogCount,
      blockingNonDerivableCount: 0,
      blockingNonDerivable: [],
      acknowledgedDrops: diff.acknowledgedDrops,
      unusedAllowDropIds: diff.unusedAllowDropIds,
      willPreserveOldSchema: true,
      zeroWritesConfirmed: true,
    };
    return { exitCode: 0, report: dryRunReport };
  }

  // =========================================================================
  // --apply path: Backup -> Fresh-Schema 0.3.0 Replay & Verify -> Atomic Switch
  // =========================================================================
  assert(existsSync(opts.engineDir), `Missing Foundry engine directory: ${opts.engineDir}`);
  assert(databaseUrl, `Missing DATABASE_URL in ${envFile}`);

  const timestamp = timestampSlug();
  let backupInfo = null;
  if (!opts.skipBackup) {
    backupInfo = await createBackupArtifacts({
      homeDir: opts.homeDir,
      timestamp,
      oldSchema,
      databaseUrl,
      pgContainer,
      exported,
      acknowledgedDropRecords: diff.acknowledgedDropRecords,
    });
  }

  // Stage 0.3.0 installation package without modifying active <home>/installation
  const stagingInstallDir = join(opts.homeDir, `installation.staging.${timestamp}`);
  const stagedManifestPath = join(stagingInstallDir, 'installation.json');
  const stagedCheckpointPath = join(opts.homeDir, 'state', `crm-sync-checkpoint.staging.${timestamp}.json`);
  await mkdirPrivate(stagingInstallDir);
  await mkdirPrivate(join(opts.homeDir, 'state'));

  let db;
  let server;
  let indexerAbort;
  let indexerTask;

  try {
    const packagedManifest = execFileSync(
      process.execPath,
      [join(mdnFoundryDir, 'package-installation.mjs'), opts.engineDir, stagingInstallDir],
      { encoding: 'utf8' },
    ).trim();
    assert.equal(resolve(packagedManifest), resolve(stagedManifestPath));

    // Load Foundry v0.3.0 engine modules
    const fromEngine = rel => import(pathToFileURL(resolve(opts.engineDir, rel)).href);
    const [
      { loadInstallation },
      { Database },
      { Metadata },
      { Access, businessGrants, resource, setGrants },
      { setConflictPolicy },
      { Indexing },
      { implementationDigest },
      { createHostApp },
      { readConfig },
    ] = await Promise.all([
      fromEngine('packages/runtime/installation.js'),
      fromEngine('packages/runtime/database.js'),
      fromEngine('packages/runtime/metadata.js'),
      fromEngine('packages/runtime/access.js'),
      fromEngine('packages/runtime/edit-history.js'),
      fromEngine('packages/runtime/indexing.js'),
      fromEngine('packages/runtime/implementation.js'),
      fromEngine('apps/gateway/host.js'),
      fromEngine('packages/core/config.js'),
    ]);

    const installation = await loadInstallation(stagedManifestPath);
    const { model } = installation;
    const ontologyId = model.document.id;
    assert.equal(ontologyId, 'MDNCompany');
    assert.equal(model.document.version, '0.3.0');

    // Open target schema ONLY — never touch or drop oldSchema!
    db = new Database(
      databaseUrl,
      opts.targetSchema,
      installation.runtimeId(implementationDigest()),
    );

    // Ensure target schema does not already hold an active publication
    const existingSchemaCheck = await db.query(
      `SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = 'releases'`,
      [opts.targetSchema],
    );
    if (existingSchemaCheck.rows.length > 0) {
      const existingReleases = await db.query(`SELECT COUNT(*)::int AS cnt FROM ${db.schema}.releases`);
      if ((existingReleases.rows[0]?.cnt ?? 0) > 0) {
        throw new Error(
          `Target schema '${opts.targetSchema}' already contains published releases; choose a fresh --target-schema`,
        );
      }
    }

    await db.initialize();
    const metadata = new Metadata(db, ontologyId);
    const publisher = { owner: 'deployment', scopes: [] };
    await setGrants(db, publisher.owner, [{ resource: ontologyId, permission: 'manage_definition' }]);
    const capabilities = installation.assemble(db);
    const published = await metadata.publish(
      model.document,
      capabilities,
      await Access.load(db, publisher),
    );

    // Provision grants for COMPANY_OWNER & REVIEWER_OWNER
    await setGrants(db, companyOwner, [
      ...businessGrants(model),
      ...propertySecurityGrants(ontologyId),
      ...datasourceIngestGrants(ontologyId, model),
      { resource: ontologyId, permission: 'edit_definition' },
      { resource: ontologyId, permission: 'manage_definition' },
    ]);

    const reviewerGrants = [
      { resource: ontologyId, permission: 'view_definition' },
      ...model.resolvedDocument.objectTypes.map(t => ({
        resource: resource(ontologyId, 'object', t.apiName),
        permission: 'view_objects',
      })),
      ...propertySecurityGrants(ontologyId),
      ...model.resolvedDocument.functionTypes
        .filter(fn => !fn.edits)
        .map(fn => ({
          resource: resource(ontologyId, 'function', fn.apiName),
          permission: 'execute_function',
        })),
      ...['ApproveScenarioReview', 'ApproveAndMergeScenarioReview', 'RejectScenarioReview']
        .filter(name => model.actions.has(name))
        .map(name => ({
          resource: resource(ontologyId, 'action', name),
          permission: 'apply_action',
        })),
    ];
    await setGrants(db, reviewerOwner, reviewerGrants);

    await configureNativeFoundrySecurity(db, ontologyId, {
      memberships: [
        { subject: companyOwner, groups: [...ALL_SECURITY_GROUPS] },
        { subject: reviewerOwner, groups: [...ALL_SECURITY_GROUPS] },
      ],
    });

    // Configure edit_policy = user_wins for Organization & Person
    const activeModel = await metadata.active();
    const publisherAccess = await Access.load(db, publisher);
    await setConflictPolicy(db, publisherAccess, activeModel, 'Organization', 'user_wins');
    await setConflictPolicy(db, publisherAccess, activeModel, 'Person', 'user_wins');

    // Prepare next tokensDoc in memory (preserving all existing tokens verbatim)
    const publicUrl = existingEnv.PUBLIC_URL || existingTokensDoc.gatewayUrl || 'http://127.0.0.1:4780';
    const { tokensDoc: nextTokensDoc, preservedAliases, createdAliases } = buildNextTokensDoc(
      existingTokensDoc,
      { publicUrl, companyOwner, reviewerOwner },
    );

    // Start ephemeral in-process 0.3.0 Gateway + in-process Indexing pump against targetSchema
    const policyMatrix = JSON.parse(
      await readFile(join(mdnFoundryDir, 'pa', 'mcp-permissions-matrix.json'), 'utf8'),
    );
    const verifyToken = createTokenVerifier(nextTokensDoc);
    const dbReader = createDbPolicyReader(db, metadata, ontologyId);
    const policyMiddleware = createPolicyMiddleware(
      verifyToken,
      policyMatrix,
      ontologyId,
      model.document.version,
      { dbReader, model },
    );

    const ephemeralConfig = readConfig({
      DATABASE_URL: databaseUrl,
      EIGOS_PG_SCHEMA: opts.targetSchema,
      EIGOS_AUTH_MODE: 'development',
      EIGOS_DEV_TOKEN: nextTokensDoc.tokens.operator.token,
      HOST: '127.0.0.1',
      PORT: '0',
      PUBLIC_URL: 'http://127.0.0.1',
    });

    const { app } = createHostApp(ephemeralConfig, db, capabilities, ontologyId, verifyToken);
    if (app?._router?.stack) {
      app.use(policyMiddleware);
      const inserted = app._router.stack.pop();
      app._router.stack.unshift(inserted);
    }

    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const ephemeralBase = `http://127.0.0.1:${server.address().port}`;

    // Redirect Foundry Indexing's console.info logs to stderr so stdout remains pure JSON
    const origConsoleInfo = console.info;
    console.info = (...args) => process.stderr.write(args.map(String).join(' ') + '\n');

    let seedReplayStats;
    let crmSyncReport = null;
    let verification;

    try {
      const indexing = new Indexing(db, metadata);
      indexerAbort = new AbortController();
      indexerTask = indexing.run(indexerAbort.signal);

      // Replay 0.3.0 seed
      seedReplayStats = await replaySeed030ViaGateway({
        gatewayUrl: ephemeralBase,
        operatorToken: nextTokensDoc.tokens.operator.token,
        crmSyncToken: nextTokensDoc.tokens['crm-sync'].token,
        seed,
      });

      // Run CRM sync into targetSchema if state.ttl exists and not skipped
      if (!opts.skipCrmSync && existsSync(opts.crmStatePath)) {
        crmSyncReport = await runSync({
          statePath: opts.crmStatePath,
          mode: 'apply',
          gatewayUrl: ephemeralBase,
          token: nextTokensDoc.tokens['crm-sync'].token,
          checkpointPath: stagedCheckpointPath,
          force: true,
        });
        assert.equal(
          (crmSyncReport.errors ?? []).length,
          0,
          `CRM sync produced errors: ${JSON.stringify(crmSyncReport.errors)}`,
        );
      }

      // Drain any remaining indexing transactions
      while (await indexing.runOne()) {
        // drained
      }

      // Verify targetSchema completeness, user_wins preservation, and both Executive Overviews
      const opToken = nextTokensDoc.tokens.operator.token;
      const [
        orgs,
        persons,
        opps,
        projects,
        commitments,
        deliverables,
        reviews,
        assets,
        summaries,
        decisions,
        standardOverview,
        restrictedOverview,
      ] = await Promise.all([
        gwQueryAll(ephemeralBase, opToken, { type: 'Organization' }),
        gwQueryAll(ephemeralBase, opToken, { type: 'Person' }),
        gwQueryAll(ephemeralBase, opToken, { type: 'Opportunity' }),
        gwQueryAll(ephemeralBase, opToken, { type: 'Project' }),
        gwQueryAll(ephemeralBase, opToken, { type: 'Commitment' }),
        gwQueryAll(ephemeralBase, opToken, { type: 'DeliverableVersion' }),
        gwQueryAll(ephemeralBase, opToken, { type: 'AcceptanceReview' }),
        gwQueryAll(ephemeralBase, opToken, { type: 'Asset' }),
        gwQueryAll(ephemeralBase, opToken, { type: 'ProjectSummary' }),
        gwQueryAll(ephemeralBase, opToken, { type: 'Decision' }),
        gwOk(
          ephemeralBase,
          opToken,
          '/ontology/functions',
          { function: 'GetExecutiveOverview', input: { referenceTime: seedReplayStats.referenceTime, withinDays: 14 } },
          'fn(GetExecutiveOverview)',
        ),
        gwOk(
          ephemeralBase,
          opToken,
          '/ontology/functions',
          { function: 'GetExecutiveOverviewIncludingRestricted', input: { referenceTime: seedReplayStats.referenceTime, withinDays: 14 } },
          'fn(GetExecutiveOverviewIncludingRestricted)',
        ),
      ]);

      // Verify seed baseline counts
      const expectedMinOrgs = (seed.organizations ?? []).length;
      const expectedMinOpps = (seed.opportunities ?? []).length;
      const expectedProjects = (seed.projects ?? []).length;
      const expectedCommitments = (seed.commitments ?? []).length;
      const expectedAssets = (seed.assets ?? []).length;
      const expectedSummaries = (seed.projectSummaries ?? []).length;
      const expectedDecisions = (seed.openQuestions ?? []).filter(isOpenQuestionPending).length;

      assert(orgs.length >= expectedMinOrgs, `Organization count ${orgs.length} < ${expectedMinOrgs}`);
      assert(opps.length >= expectedMinOpps, `Opportunity count ${opps.length} < ${expectedMinOpps}`);
      assert.equal(projects.length, expectedProjects, `Project count mismatch: ${projects.length} !== ${expectedProjects}`);
      assert.equal(commitments.length, expectedCommitments, `Commitment count mismatch: ${commitments.length} !== ${expectedCommitments}`);
      assert.equal(assets.length, expectedAssets, `Asset count mismatch: ${assets.length} !== ${expectedAssets}`);
      assert.equal(summaries.length, expectedSummaries, `ProjectSummary count mismatch: ${summaries.length} !== ${expectedSummaries}`);
      assert.equal(decisions.length, expectedDecisions, `Decision count mismatch: ${decisions.length} !== ${expectedDecisions}`);

      // Verify NOVA user_wins preservation after CRM sync
      const novaOrg = orgs.find(o => o.ref?.id === 'org-acc_recvk7RE13eb36');
      assert(novaOrg, 'Missing NOVA organization org-acc_recvk7RE13eb36 after replay');
      assert.equal(
        novaOrg.properties?.legalName,
        'Nova Technology International Limited / 暖哇科技國際有限公司',
        'NOVA confirmed legalName must survive CRM sync under user_wins',
      );
      assert.equal(
        novaOrg.properties?.confirmationState,
        'confirmed',
        'NOVA confirmationState must remain confirmed under user_wins',
      );

      // Verify both Executive Overviews
      assert.equal(standardOverview.disclosureContext, 'standard');
      assert.equal(restrictedOverview.disclosureContext, 'restricted_included');
      assert.equal(restrictedOverview.pendingDecisions?.count, expectedDecisions);
      assert.equal(restrictedOverview.activeProjectSummariesCount, expectedSummaries);
      assert.equal(restrictedOverview.ownedProductsAndAssets?.assets?.length, expectedAssets);

      verification = {
        counts: {
          Organization: orgs.length,
          Person: persons.length,
          Opportunity: opps.length,
          Project: projects.length,
          Commitment: commitments.length,
          DeliverableVersion: deliverables.length,
          AcceptanceReview: reviews.length,
          Asset: assets.length,
          ProjectSummary: summaries.length,
          Decision: decisions.length,
        },
        novaUserWinsVerified: true,
        executiveOverviewStandard: {
          disclosureContext: standardOverview.disclosureContext,
          pendingDecisionsCount: standardOverview.pendingDecisions?.count ?? null,
          attentionCommitmentsCount: standardOverview.attentionCommitments?.count ?? null,
          activeOpportunitiesCount: standardOverview.activeOpportunities?.count ?? null,
          pendingAcceptancesCount: standardOverview.pendingAcceptances?.count ?? null,
          assetsCount: standardOverview.ownedProductsAndAssets?.assets?.length ?? null,
          activeProjectSummariesCount: standardOverview.activeProjectSummariesCount ?? null,
        },
        executiveOverviewIncludingRestricted: {
          disclosureContext: restrictedOverview.disclosureContext,
          pendingDecisionsCount: restrictedOverview.pendingDecisions?.count ?? null,
          attentionCommitmentsCount: restrictedOverview.attentionCommitments?.count ?? null,
          activeOpportunitiesCount: restrictedOverview.activeOpportunities?.count ?? null,
          activeOpportunitiesTotalsByCurrency: restrictedOverview.activeOpportunities?.totalsByCurrency ?? null,
          pendingAcceptancesCount: restrictedOverview.pendingAcceptances?.count ?? null,
          ownedProductsCount: restrictedOverview.ownedProductsAndAssets?.ownedProducts?.length ?? null,
          assetsCount: restrictedOverview.ownedProductsAndAssets?.assets?.length ?? null,
          activeProjectSummariesCount: restrictedOverview.activeProjectSummariesCount ?? null,
        },
      };
    } finally {
      if (indexerAbort) indexerAbort.abort();
      if (indexerTask) await indexerTask.catch(() => {});
      console.info = origConsoleInfo;
      if (server) await new Promise(resolveClose => server.close(resolveClose));
      server = null;
      await db.close();
      db = null;
    }

    // =========================================================================
    // Step 4: Atomic Switch (<home>/installation, runtime, tokens.json, env, launchd)
    // =========================================================================
    const installDir = join(opts.homeDir, 'installation');
    const runtimeDir = join(opts.homeDir, 'runtime');
    const logsDir = join(opts.homeDir, 'logs');
    const stateDir = join(opts.homeDir, 'state');
    const mcpClientsDir = join(opts.homeDir, 'mcp-clients');
    for (const dir of [runtimeDir, logsDir, stateDir, mcpClientsDir]) {
      await mkdirPrivate(dir);
    }

    // Swap staged installation into <home>/installation
    const prevInstallTmp = join(opts.homeDir, `installation.previous.${timestamp}`);
    if (existsSync(installDir)) {
      await rename(installDir, prevInstallTmp);
    }
    await rename(stagingInstallDir, installDir);
    await chmod(installDir, 0o700);
    if (existsSync(prevInstallTmp)) {
      await rm(prevInstallTmp, { recursive: true, force: true });
    }

    // Update runtime files (including runtime/sync/sync-crm-state.mjs & runtime/implementation.mjs symlink)
    const runtimeSyncDir = join(runtimeDir, 'sync');
    await mkdirPrivate(runtimeSyncDir);
    const runtimeHostDst = join(runtimeDir, 'resident-host.mjs');
    const runtimePolicyDst = join(runtimeDir, 'mcp-permissions-matrix.json');
    const runtimeOsdkDst = join(runtimeDir, 'scoped-osdk.mjs');
    const runtimeCtlDst = join(runtimeDir, 'mdn-company-ctl.sh');
    const runtimeSyncDst = join(runtimeSyncDir, 'sync-crm-state.mjs');
    const runtimeImplLink = join(runtimeDir, 'implementation.mjs');

    await copyFile(join(scriptDir, 'resident-host.mjs'), runtimeHostDst);
    await copyFile(join(mdnFoundryDir, 'pa', 'mcp-permissions-matrix.json'), runtimePolicyDst);
    await copyFile(join(mdnFoundryDir, 'pa', 'scoped-osdk.mjs'), runtimeOsdkDst);
    await copyFile(join(scriptDir, 'mdn-company-ctl.sh'), runtimeCtlDst);
    await copyFile(join(mdnFoundryDir, 'sync', 'sync-crm-state.mjs'), runtimeSyncDst);
    await chmod(runtimeHostDst, 0o644);
    await chmod(runtimePolicyDst, 0o644);
    await chmod(runtimeOsdkDst, 0o644);
    await chmod(runtimeCtlDst, 0o755);
    await chmod(runtimeSyncDst, 0o755);

    try {
      await lstat(runtimeImplLink);
      await unlink(runtimeImplLink);
    } catch {
      // Does not exist yet
    }
    await symlink('../installation/implementation.mjs', runtimeImplLink);

    // Move staged CRM checkpoint into place if generated
    if (existsSync(stagedCheckpointPath)) {
      const liveCheckpointPath = join(stateDir, 'crm-sync-checkpoint.json');
      await chmod(stagedCheckpointPath, 0o600);
      await rename(stagedCheckpointPath, liveCheckpointPath);
    }

    // Atomically write tokens.json + mcp-clients/*.json
    await writePrivateFileAtomic(tokensFile, JSON.stringify(nextTokensDoc, null, 2) + '\n', 0o600);
    const mcpClientFiles = {};
    for (const [alias, record] of Object.entries(nextTokensDoc.tokens)) {
      const clientFile = join(mcpClientsDir, `${alias}.json`);
      const configPayload = {
        mcpServers: {
          'mdn-company': {
            transport: 'streamable-http',
            url: `${publicUrl}/mcp`,
            headers: {
              Authorization: `Bearer ${record.token}`,
            },
          },
        },
      };
      await writePrivateFileAtomic(clientFile, JSON.stringify(configPayload, null, 2) + '\n', 0o600);
      mcpClientFiles[alias] = clientFile;
    }

    // Atomically write <home>/env with EIGOS_PG_SCHEMA=<targetSchema>
    const manifestPath = join(installDir, 'installation.json');
    const pgUrlParsed = new URL(databaseUrl);
    const nextEnvLines = [
      '# MDNCompany 0.3.0 (Foundry 0.10.0) local resident runtime environment (chmod 600, never commit to git)',
      `MDN_COMPANY_HOME=${opts.homeDir}`,
      `MDN_FOUNDRY_ENGINE_DIR=${opts.engineDir}`,
      `EIGOS_SOLUTION_MANIFEST=${manifestPath}`,
      `MDN_COMPANY_TOKENS_FILE=${tokensFile}`,
      `MDN_COMPANY_POLICY_FILE=${runtimePolicyDst}`,
      `MDN_COMPANY_OWNER=${companyOwner}`,
      `MDN_COMPANY_REVIEWER_OWNER=${reviewerOwner}`,
      `MDN_PG_CONTAINER=${pgContainer}`,
      `MDN_PG_VOLUME=${existingEnv.MDN_PG_VOLUME || 'mdn_company_pg17_data'}`,
      `MDN_PG_PORT=${existingEnv.MDN_PG_PORT || pgUrlParsed.port || '5439'}`,
      ...(existingEnv.MDN_PG_PASSWORD ? [`MDN_PG_PASSWORD=${existingEnv.MDN_PG_PASSWORD}`] : []),
      `DATABASE_URL=${databaseUrl}`,
      `EIGOS_PG_SCHEMA=${opts.targetSchema}`,
      `HOST=${existingEnv.HOST || '127.0.0.1'}`,
      `PORT=${existingEnv.PORT || '4780'}`,
      `PUBLIC_URL=${publicUrl}`,
      `EIGOS_AUTH_MODE=${existingEnv.EIGOS_AUTH_MODE || 'development'}`,
      `EIGOS_DEV_TOKEN=${nextTokensDoc.tokens.operator.token}`,
      `MDN_CRM_SYNC_TOKEN=${nextTokensDoc.tokens['crm-sync'].token}`,
      ...preserveMultiSolutionEnvLines(existingEnv, process.env),
      '',
    ];
    await writePrivateFileAtomic(envFile, nextEnvLines.join('\n'), 0o600);

    // Reload launchd services unless --skip-launchd
    let liveHealth = null;
    const plistPaths = {};
    if (!opts.skipLaunchd) {
      const launchAgentsDir = join(homedir(), 'Library', 'LaunchAgents');
      await mkdir(launchAgentsDir, { recursive: true });
      const uid = process.getuid();
      const nodeBin = process.execPath;

      for (const [role, label] of Object.entries(LAUNCHD_LABELS)) {
        const plistPath = join(launchAgentsDir, `${label}.plist`);
        const plistXml = buildLaunchdPlist({
          label,
          nodeBin,
          hostScript: runtimeHostDst,
          role,
          homeDir: opts.homeDir,
          logsDir,
        });
        await writePrivateFile(plistPath, plistXml, 0o600);
        plistPaths[role] = plistPath;

        try {
          execFileSync('launchctl', ['bootout', `gui/${uid}/${label}`], { stdio: 'ignore' });
        } catch {
          // Not loaded yet
        }
        let bootstrapped = false;
        for (let attempt = 1; attempt <= 5; attempt += 1) {
          try {
            execFileSync('launchctl', ['bootstrap', `gui/${uid}`, plistPath], { stdio: 'ignore' });
            bootstrapped = true;
            break;
          } catch (err) {
            if (attempt === 5) throw err;
            await delay(400 * attempt);
          }
        }
        assert(bootstrapped, `Failed to reload launchd service ${label}`);
      }
      liveHealth = await waitForLiveGatewayHealth(publicUrl, model.digest);
    }

    const rollbackCommand = backupInfo
      ? buildRollbackCommand({
          homeDir: opts.homeDir,
          snapshotDir: backupInfo.snapshotDir,
          skipLaunchd: opts.skipLaunchd,
        })
      : `Set EIGOS_PG_SCHEMA=${oldSchema} in ${envFile}, restore 0.2.0 installation/runtime, and restart launchd`;

    const setupReceipt = {
      status: 'ok',
      installedAt: new Date().toISOString(),
      migratedFrom: {
        version: exported.ontology.version,
        schema: oldSchema,
        definitionDigest: exported.ontology.definitionDigest,
      },
      ontology: {
        id: ontologyId,
        version: model.document.version,
        definitionDigest: model.digest,
        activeRelease: published.release,
        publishStatus: 'migrated_fresh_schema',
      },
      security: {
        failClosedGatewayPolicy: true,
        defaultDenyNonOperatorAllowlists: true,
        nativePropertySecurityForDistinctOwners: true,
        nativeObjectPoliciesForDistinctOwners: true,
        conflictPolicies: { Organization: 'user_wins', Person: 'user_wins' },
        datasourceIngestGrants: ['CrmOrganizationSource', 'CrmPersonSource'],
        reviewerOwner,
        profilesProvisioned: Object.keys(nextTokensDoc.tokens),
      },
      postgres: {
        container: pgContainer,
        host: pgUrlParsed.hostname,
        port: Number(pgUrlParsed.port || 5432),
        schema: opts.targetSchema,
        preservedOldSchema: oldSchema,
      },
      gateway: {
        url: publicUrl,
        health: liveHealth,
      },
      paths: {
        homeDir: opts.homeDir,
        envFile,
        tokensFile,
        manifestPath,
        runtimeDir,
        logsDir,
        stateDir,
        mcpClientFiles,
        plists: plistPaths,
        backupDir: backupInfo?.backupDir ?? null,
      },
      seed: {
        actionCalls: seedReplayStats.actionCalls,
        indexTransactions: seedReplayStats.indexTransactions,
        counts: verification.counts,
        executiveOverview: verification.executiveOverviewIncludingRestricted,
      },
    };
    await writePrivateFileAtomic(
      join(stateDir, 'setup-receipt.json'),
      JSON.stringify(setupReceipt, null, 2) + '\n',
      0o600,
    );

    const migrationReport = {
      status: 'migrated_ok',
      mode: 'apply',
      migratedAt: new Date().toISOString(),
      homeDir: opts.homeDir,
      sourceOntology: exported.ontology,
      targetOntology: {
        id: ontologyId,
        version: model.document.version,
        definitionDigest: model.digest,
        activeRelease: published.release,
      },
      schemas: {
        oldSchema,
        oldSchemaPreserved: true,
        targetSchema: opts.targetSchema,
      },
      backup: backupInfo
        ? {
            dir: backupInfo.backupDir,
            exportFile: backupInfo.exportFile,
            sqlFile: backupInfo.sqlFile,
            droppedObjectsFile: backupInfo.droppedObjectsFile,
            snapshotDir: backupInfo.snapshotDir,
          }
        : null,
      derivability: {
        totalBusinessObjects: diff.totalBusinessObjects,
        derivableCount: diff.derivableCount,
        autoGeneratedLogCount: diff.autoGeneratedLogCount,
        acknowledgedDrops: diff.acknowledgedDrops,
      },
      tokens: {
        preservedAliases,
        createdAliases,
      },
      replay: {
        seedActionCalls: seedReplayStats.actionCalls,
        seedIndexTransactions: seedReplayStats.indexTransactions,
        crmSyncStatus: crmSyncReport?.status ?? 'skipped',
        crmSyncExecutedWrites: crmSyncReport?.executedWrites ?? 0,
        crmSyncIllegalTransitions: (crmSyncReport?.illegalTransitions ?? []).length,
      },
      verification,
      launchdReloaded: !opts.skipLaunchd,
      liveHealth,
      rollbackCommand,
    };

    await writePrivateFileAtomic(
      join(stateDir, 'migration-receipt.json'),
      JSON.stringify(migrationReport, null, 2) + '\n',
      0o600,
    );

    return { exitCode: 0, report: migrationReport };
  } catch (error) {
    if (indexerAbort) indexerAbort.abort();
    if (indexerTask) await indexerTask.catch(() => {});
    if (server) await new Promise(resolveClose => server.close(resolveClose));
    if (db) await db.close().catch(() => {});
    await rm(stagingInstallDir, { recursive: true, force: true }).catch(() => {});
    await rm(stagedCheckpointPath, { force: true }).catch(() => {});
    throw error;
  }
}

const isCli = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(usageText());
    process.exit(0);
  }
  runMigration(opts)
    .then(({ exitCode, report }) => {
      console.log(JSON.stringify(report, null, 2));
      process.exit(exitCode);
    })
    .catch(error => {
      console.error(error instanceof Error ? error.stack ?? error.message : String(error));
      process.exit(1);
    });
}
