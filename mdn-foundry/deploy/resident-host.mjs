import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import { mountCrmConsoleRoutes } from './crm-console-api.mjs';
import { installProcessDiagnostics } from './process-diagnostics.mjs';

export const DEFAULT_SENSITIVE_PROPERTIES = Object.freeze([
  { type: 'CommercialMilestone', property: 'amount' },
  { type: 'CommercialMilestone', property: 'invoiceRef' },
  { type: 'CommercialMilestone', property: 'paymentEvidenceRef' },
  { type: 'ExternalDispatch', property: 'payloadJson' },
  { type: 'Opportunity', property: 'amount' },
  { type: 'Person', property: 'channelRef' },
]);

const DATA_SCOPE_POLICY_TYPES = Object.freeze([
  'Project',
  'CommunicationIntake',
  'OutreachThread',
  'SalesCollateralRequest',
  'ScheduleEvent',
  'ExternalDispatch',
  'WebPage',
  'BuyerIntentCluster',
  'GeoCitationRun',
  'DistributionAsset',
  'GrowthHypothesis',
]);

export const DEFAULT_OBJECT_POLICIES = Object.freeze([
  {
    type: 'ProjectSummary',
    policy: {
      read: {
        all: [{ op: 'member', property: 'disclosureLevel' }],
        any: [],
      },
      properties: {},
    },
  },
  ...DATA_SCOPE_POLICY_TYPES.map(type => ({
    type,
    policy: {
      read: {
        all: [],
        any: [
          { op: 'equals', property: 'dataScope', value: null },
          { op: 'member', property: 'dataScope' },
        ],
      },
      properties: {},
    },
  })),
]);

export const ALL_SECURITY_GROUPS = Object.freeze([
  'company_internal',
  'project_restricted',
  'client_confidential',
  'public_safe',
  'executive_only',
  'partner_shareable',
  'public',
]);

export const ALL_SECURITY_MARKINGS = Object.freeze([
  'client_delivery',
  'commercial_finance',
  'contact_pii',
  'executive_reporting',
  'external_dispatch',
]);

export const MACHINERY_RESTRICTED_SERVICES = Object.freeze([
  'machinery_analysis',
  'save_machinery_cases',
  'process_status',
  'machinery_next_actions',
]);
const MACHINERY_RESTRICTED_SERVICES_SET = new Set(MACHINERY_RESTRICTED_SERVICES);

export function propertySecurityGrants(ontologyId, sensitiveProperties = DEFAULT_SENSITIVE_PROPERTIES) {
  return sensitiveProperties.map(({ type, property }) => ({
    resource: `${ontologyId}/property/${type}/${property}`,
    permission: 'view_property',
  }));
}

export function datasourceIngestGrants(ontologyId, model = null) {
  const grants = [];
  const seen = new Set();
  const push = (res, permission) => {
    const key = `${permission}:${res}`;
    if (seen.has(key)) return;
    seen.add(key);
    grants.push({ resource: res, permission });
  };
  const dataSources = model?.resolvedDocument?.dataSources ?? model?.document?.dataSources ?? [];
  for (const ds of dataSources) {
    if (!ds?.apiName) continue;
    push(`${ontologyId}/datasource/${ds.apiName}`, 'ingest_source');
    const readerFn = model?.functions?.get?.(ds.function);
    if (readerFn?.source) {
      push(`${ontologyId}/source/${readerFn.source}`, 'read_source');
    }
    if (ds.function) {
      push(`${ontologyId}/function/${ds.function}`, 'execute_function');
    }
  }
  for (const canonical of ['CrmOrganizationSource', 'CrmPersonSource']) {
    push(`${ontologyId}/datasource/${canonical}`, 'ingest_source');
  }
  return grants;
}

/**
 * Provision Foundry v0.3.0 native row-level (`object_policies`), property-level
 * (`property_security`), and subject group/marking (`security_memberships`) tables
 * idempotently in PostgreSQL.
 */
export async function configureNativeFoundrySecurity(db, ontologyId, options = {}) {
  const {
    sensitiveProperties = DEFAULT_SENSITIVE_PROPERTIES,
    objectPolicies = DEFAULT_OBJECT_POLICIES,
    memberships = [],
    grantSubjects = [],
    additiveGrants = [],
  } = options;

  await db.transaction(async client => {
    for (const subject of [...new Set(grantSubjects.filter(Boolean))]) {
      for (const { type, property } of sensitiveProperties) {
        await db.query(
          `INSERT INTO ${db.schema}.resource_grants(subject, resource, permission)
           VALUES ($1, $2, 'view_property')
           ON CONFLICT DO NOTHING`,
          [subject, `${ontologyId}/property/${type}/${property}`],
          client,
        );
      }
    }

    for (const entry of additiveGrants) {
      const subject = entry?.subject;
      if (!subject || !Array.isArray(entry.grants)) continue;
      for (const g of entry.grants) {
        if (!g?.resource || !g?.permission) continue;
        await db.query(
          `INSERT INTO ${db.schema}.resource_grants(subject, resource, permission)
           VALUES ($1, $2, $3)
           ON CONFLICT DO NOTHING`,
          [subject, g.resource, g.permission],
          client,
        );
      }
    }

    for (const entry of memberships) {
      const subject = entry?.subject;
      if (!subject) continue;
      const groups = [...new Set(entry.groups ?? [])];
      const markings = [...new Set(entry.markings ?? [])];
      await db.query(
        `DELETE FROM ${db.schema}.security_memberships WHERE subject = $1`,
        [subject],
        client,
      );
      for (const name of groups) {
        await db.query(
          `INSERT INTO ${db.schema}.security_memberships(subject, kind, name)
           VALUES ($1, 'group', $2)
           ON CONFLICT DO NOTHING`,
          [subject, name],
          client,
        );
      }
      for (const name of markings) {
        await db.query(
          `INSERT INTO ${db.schema}.security_memberships(subject, kind, name)
           VALUES ($1, 'marking', $2)
           ON CONFLICT DO NOTHING`,
          [subject, name],
          client,
        );
      }
    }

    for (const { type, property } of sensitiveProperties) {
      await db.query(
        `INSERT INTO ${db.schema}.property_security(ontology, type, property)
         VALUES ($1, $2, $3)
         ON CONFLICT (ontology, type, property) DO NOTHING`,
        [ontologyId, type, property],
        client,
      );
    }

    for (const { type, policy } of objectPolicies) {
      await db.query(
        `INSERT INTO ${db.schema}.object_policies(ontology, type, policy)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (ontology, type) DO UPDATE SET policy = EXCLUDED.policy`,
        [ontologyId, type, JSON.stringify(policy)],
        client,
      );
    }
  });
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

export const PRESERVED_MULTI_SOLUTION_ENV_KEYS = Object.freeze([
  'MDN_EXTRA_SOLUTION_IMPLEMENTATIONS',
  'MDN_EXTRA_SOLUTIONS_PARITY_MODE',
  'FOUNDRY_COMPONENT_SOURCE_SECRETS_FILE',
  'FOUNDRY_COMPONENT_SOURCE_SECRETS_KEY_FILE',
  'MDN_FOUNDRY_COMPONENT_SOURCE_SECRETS_FILE',
  'MDN_FOUNDRY_COMPONENT_SOURCE_SECRETS_KEY_FILE',
  'EIGOS_COMPONENT_SOURCE_SECRETS_FILE',
  'EIGOS_COMPONENT_SOURCE_SECRETS_KEY_FILE',
  'FOUNDRY_PIPELINE_SNAPSHOT_DIR',
  'FOUNDRY_PIPELINE_INPUT_ROOTS',
  'EIGOS_PIPELINE_SNAPSHOT_DIR',
  'EIGOS_PIPELINE_INPUT_ROOTS',
]);

export function preserveMultiSolutionEnvLines(existingEnv = {}, fallbackEnv = {}) {
  const lines = [];
  for (const key of PRESERVED_MULTI_SOLUTION_ENV_KEYS) {
    const raw = existingEnv[key] !== undefined ? existingEnv[key] : fallbackEnv[key];
    if (typeof raw !== 'string') continue;
    const value = raw.trim();
    if (!value) continue;
    if (/[\r\n]/.test(value)) {
      throw new Error(`Refusing to persist multiline value for environment key '${key}'`);
    }
    lines.push(`${key}=${value}`);
  }
  return lines;
}

// The resident launcher is also used with committed engine builds that
// predate the FOUNDRY_* compatibility shim. Never accept the engine's
// generic database schema default for this installation.
export function configureResidentEngineEnv(env, defaultManifest) {
  const choose = suffix => env[`FOUNDRY_${suffix}`] || env[`MDN_FOUNDRY_${suffix}`] || env[`EIGOS_${suffix}`];
  const schema = choose('PG_SCHEMA');
  if (!schema || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(schema) || ['eigos', 'public'].includes(schema.toLowerCase())) {
    throw new Error('MDN Company requires an explicit non-default PostgreSQL schema');
  }
  if ([env.FOUNDRY_PG_SCHEMA, env.MDN_FOUNDRY_PG_SCHEMA, env.EIGOS_PG_SCHEMA].some(value => value && value !== schema)) {
    throw new Error('Conflicting MDN Company PostgreSQL schema aliases');
  }
  const manifest = choose('SOLUTION_MANIFEST') || defaultManifest;
  for (const suffix of [
    'PG_SCHEMA',
    'AUTH_MODE',
    'DEV_TOKEN',
    'PIPELINE_SNAPSHOT_DIR',
    'PIPELINE_INPUT_ROOTS',
    'COMPONENT_SOURCE_SECRETS_FILE',
    'COMPONENT_SOURCE_SECRETS_KEY_FILE',
  ]) {
    const value = choose(suffix);
    if (value !== undefined) env[`EIGOS_${suffix}`] = value;
  }
  for (const suffix of ['COMPONENT_SOURCE_SECRETS_FILE', 'COMPONENT_SOURCE_SECRETS_KEY_FILE']) {
    const value = choose(suffix);
    if (value !== undefined) env[`FOUNDRY_${suffix}`] = value;
  }
  env.FOUNDRY_PG_SCHEMA = schema;
  env.FOUNDRY_SOLUTION_MANIFEST = manifest;
  env.EIGOS_SOLUTION_MANIFEST = manifest;
  return manifest;
}

function loadEnvIntoProcess() {
  const homeDir = resolve(process.env.MDN_COMPANY_HOME ?? join(homedir(), '.mdn-company'));
  const envFile = resolve(process.env.MDN_COMPANY_ENV_FILE ?? join(homeDir, 'env'));
  if (existsSync(envFile)) {
    const vars = parseEnvFile(readFileSync(envFile, 'utf8'));
    for (const [key, value] of Object.entries(vars)) {
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  }
  if (!process.env.MDN_COMPANY_HOME) process.env.MDN_COMPANY_HOME = homeDir;
  const manifest = configureResidentEngineEnv(process.env, join(homeDir, 'installation', 'installation.json'));
  if (!process.env.MDN_COMPANY_TOKENS_FILE) {
    process.env.MDN_COMPANY_TOKENS_FILE = join(homeDir, 'tokens.json');
  }
  if (!process.env.MDN_COMPANY_POLICY_FILE) {
    process.env.MDN_COMPANY_POLICY_FILE = join(homeDir, 'runtime', 'mcp-permissions-matrix.json');
  }
  if (!process.env.MDN_FOUNDRY_ENGINE_DIR) {
    process.env.MDN_FOUNDRY_ENGINE_DIR = join(homedir(), 'Documents', 'MDN-Man-Do-Nothing-Foundry', 'dist', 'engine');
  }
  return {
    homeDir: resolve(process.env.MDN_COMPANY_HOME),
    envFile,
    engineDir: resolve(process.env.MDN_FOUNDRY_ENGINE_DIR),
    manifestPath: resolve(manifest),
    tokensFile: resolve(process.env.MDN_COMPANY_TOKENS_FILE),
    policyFile: resolve(process.env.MDN_COMPANY_POLICY_FILE),
  };
}

function sha256Buffer(text) {
  return createHash('sha256').update(String(text)).digest();
}

export function createTokenVerifier(tokensDoc) {
  const entries = [];
  for (const [alias, record] of Object.entries(tokensDoc.tokens ?? {})) {
    if (!record || typeof record.token !== 'string' || record.token.length < 16) continue;
    entries.push({
      alias,
      digest: sha256Buffer(record.token),
      principal: {
        owner: record.owner ?? tokensDoc.owner ?? 'sonic',
        scopes: Array.isArray(record.scopes) ? [...record.scopes] : [],
        clientId: record.clientId ?? alias,
      },
    });
  }
  return async token => {
    if (typeof token !== 'string' || !token) throw new Error('Invalid access token');
    const candidate = sha256Buffer(token);
    let matched = null;
    for (const entry of entries) {
      if (entry.digest.length === candidate.length && timingSafeEqual(entry.digest, candidate)) {
        matched = entry.principal;
      }
    }
    if (!matched) throw new Error('Invalid access token');
    return matched;
  };
}

export function resolveRoleForPrincipal(matrix, principal) {
  if (!principal?.clientId || typeof principal.clientId !== 'string') return null;
  for (const [roleName, profile] of Object.entries(matrix.profiles ?? {})) {
    if (profile.clients?.some(entry => entry.clientId === principal.clientId)) {
      return { roleName, profile };
    }
  }
  return null;
}

function parseSemverTuple(raw) {
  const m = /^v?(\d+)[._](\d+)(?:[._](\d+))?/.exec(String(raw ?? '').trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
}

function compareSemverTuple(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

export function resolveVersionedList(value, ontologyVersion) {
  if (Array.isArray(value)) return [...value];
  if (!value || typeof value !== 'object') return [];
  const target = parseSemverTuple(ontologyVersion);
  if (target) {
    const exactKey = `v${target[0]}_${target[1]}_${target[2]}`;
    if (Array.isArray(value[exactKey])) return [...value[exactKey]];
    const minorBaseKey = `v${target[0]}_${target[1]}_0`;
    if (Array.isArray(value[minorBaseKey])) return [...value[minorBaseKey]];

    // Fail-closed descending semver fallback: only activate keys <= ontologyVersion
    const candidates = [];
    for (const [k, list] of Object.entries(value)) {
      if (!Array.isArray(list)) continue;
      const parsed = parseSemverTuple(k);
      if (parsed && compareSemverTuple(parsed, target) <= 0) {
        candidates.push({ parsed, list });
      }
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => compareSemverTuple(b.parsed, a.parsed));
      return [...candidates[0].list];
    }
    return [];
  }
  return [...(value.v0_3_0 ?? value.v0_2_0 ?? value.v0_1_0 ?? [])];
}

function allowedActionsFor(profile, ontologyVersion) {
  return new Set(resolveVersionedList(profile.allowedActions, ontologyVersion));
}

function allowedScenarioActionsFor(profile, ontologyVersion) {
  return new Set(resolveVersionedList(profile.allowedScenarioActions, ontologyVersion));
}

function allowedObjectsFor(profile, ontologyVersion) {
  if (profile.allowedObjects !== undefined) {
    return new Set(resolveVersionedList(profile.allowedObjects, ontologyVersion));
  }
  return new Set();
}

function allowedInterfacesFor(profile, ontologyVersion) {
  if (profile.allowedInterfaces !== undefined) {
    return new Set(resolveVersionedList(profile.allowedInterfaces, ontologyVersion));
  }
  return new Set();
}

function allowedLinksFor(profile, ontologyVersion) {
  if (profile.allowedLinks !== undefined) {
    return new Set(resolveVersionedList(profile.allowedLinks, ontologyVersion));
  }
  return new Set();
}

function allowedFunctionsFor(profile, ontologyVersion) {
  if (profile.allowedFunctions !== undefined) {
    return new Set(resolveVersionedList(profile.allowedFunctions, ontologyVersion));
  }
  return new Set();
}

function allowedServicesFor(profile, ontologyVersion) {
  if (profile.allowedServices !== undefined) {
    return new Set(resolveVersionedList(profile.allowedServices, ontologyVersion));
  }
  return new Set();
}

function allowedMcpToolsFor(profile, ontologyVersion) {
  if (profile.allowedMcpTools !== undefined) {
    return new Set(resolveVersionedList(profile.allowedMcpTools, ontologyVersion));
  }
  return new Set();
}

function excludedFunctionsFor(profile, ontologyId) {
  const excluded = new Set();
  const prefix = `${ontologyId}/function/`;
  for (const entry of profile.resourceGrants?.functions?.exclude ?? []) {
    excluded.add(entry.startsWith(prefix) ? entry.slice(prefix.length) : entry);
  }
  for (const entry of profile.deniedFunctions ?? []) {
    excluded.add(entry.startsWith(prefix) ? entry.slice(prefix.length) : entry);
  }
  return excluded;
}

function normalizePath(rawPath) {
  if (!rawPath || rawPath === '/') return '/';
  return rawPath.length > 1 && rawPath.endsWith('/') ? rawPath.slice(0, -1) : rawPath;
}

function matchesEndpointRule(rule, method, path) {
  const [ruleMethod, rulePath] = rule.split(' ');
  if (ruleMethod !== '*' && ruleMethod !== method) return false;
  if (rulePath === '*' || rulePath === path) return true;
  if (rulePath === '/a2a' && (path === '/a2a' || path.startsWith('/a2a/'))) return true;
  if (rulePath === '/tasks' && (path === '/tasks' || path.startsWith('/tasks/'))) return true;
  if (rulePath === '/ingest' && (path === '/ingest' || path.startsWith('/ingest/'))) return true;
  if (rulePath === '/ontology/scenarios/:id' && /^\/ontology\/scenarios\/[^/]+$/.test(path)) return true;
  if (rulePath === '/ontology/scenarios/:id/discard' && /^\/ontology\/scenarios\/[^/]+\/discard$/.test(path)) return true;
  if (rulePath === '/ontology/services/:operation' && path.startsWith('/ontology/services/')) return true;
  return false;
}

function matchesEndpointList(rules, method, rawPath) {
  const path = normalizePath(rawPath);
  for (const rule of rules) {
    if (matchesEndpointRule(rule, method, path)) return true;
  }
  return false;
}

function collectPredicateFields(predicate, out = new Set()) {
  if (!predicate || typeof predicate !== 'object') return out;
  if ((predicate.op === 'all' || predicate.op === 'any') && Array.isArray(predicate.predicates)) {
    for (const child of predicate.predicates) collectPredicateFields(child, out);
  } else if (predicate.op === 'not' && predicate.predicate) {
    collectPredicateFields(predicate.predicate, out);
  } else if (typeof predicate.property === 'string') {
    out.add(predicate.property.split('.')[0]);
  }
  return out;
}

function getRowPolicyForType(profile, objectType) {
  const policy = profile?.rowPolicies?.[objectType];
  return policy && typeof policy === 'object' ? policy : null;
}

function hasEffectiveRowPolicy(policy) {
  return Boolean(
    policy &&
      (Array.isArray(policy.allowedDisclosureLevels) || Array.isArray(policy.allowedDataScopes)),
  );
}

function buildRowPolicyPredicate(profile, objectType) {
  const policy = getRowPolicyForType(profile, objectType);
  if (!hasEffectiveRowPolicy(policy)) return null;
  const predicates = [];
  if (Array.isArray(policy.allowedDisclosureLevels)) {
    predicates.push({
      op: 'in',
      property: 'disclosureLevel',
      values: [...policy.allowedDisclosureLevels],
    });
  }
  if (Array.isArray(policy.allowedDataScopes)) {
    predicates.push({
      op: 'in',
      property: 'dataScope',
      values: [null, ...policy.allowedDataScopes],
    });
  }
  if (predicates.length === 0) return null;
  return predicates.length === 1 ? predicates[0] : { op: 'all', predicates };
}

function injectRowPolicyIntoQuery(query, profile) {
  if (!query || typeof query !== 'object' || typeof query.type !== 'string') return;
  const injected = buildRowPolicyPredicate(profile, query.type);
  if (!injected) return;
  if (!query.filter) {
    query.filter = injected;
  } else {
    query.filter = { op: 'all', predicates: [query.filter, injected] };
  }
}

export function rowAllowedForProfile(profile, type, properties) {
  const policy = getRowPolicyForType(profile, type);
  if (!hasEffectiveRowPolicy(policy)) return true;
  if (Array.isArray(policy.allowedDisclosureLevels)) {
    const allowed = new Set(policy.allowedDisclosureLevels);
    const level = properties?.disclosureLevel;
    // Fail-closed: if disclosureLevel is missing or not in the allowlist, hide the row
    if (typeof level !== 'string' || !allowed.has(level)) return false;
  }
  if (Array.isArray(policy.allowedDataScopes)) {
    const allowed = new Set(policy.allowedDataScopes);
    const scope = properties?.dataScope;
    // Null/omitted dataScope defaults to allowed unless explicitly restricted; any string scope must be in allowlist
    if (scope !== undefined && scope !== null && (typeof scope !== 'string' || !allowed.has(scope))) {
      return false;
    }
  }
  return true;
}

export function redactObjectForProfile(profile, item) {
  if (!item || typeof item !== 'object' || !item.ref || !item.properties || typeof item.properties !== 'object') {
    return item;
  }
  const redactedFields = profile.propertyRedactions?.[item.ref.type];
  if (!Array.isArray(redactedFields) || redactedFields.length === 0) return item;
  const nextProps = { ...item.properties };
  let changed = false;
  for (const field of redactedFields) {
    if (Object.hasOwn(nextProps, field) && nextProps[field] !== null) {
      nextProps[field] = null;
      changed = true;
    }
  }
  return changed ? { ...item, properties: nextProps } : item;
}

/**
 * Create a lightweight raw object reader backed by PostgreSQL so Gateway middleware
 * can verify row-policy attributes even on Interface queries, projected `select` queries,
 * `follow_links` / `explore_graph` source refs, and `GetExecutiveOverview` counts.
 */
export function createDbPolicyReader(db, metadata, ontologyId) {
  const runAsOwner = (owner, fn) =>
    typeof db.withOwner === 'function' ? db.withOwner(owner, fn) : fn();

  return {
    async readRawObject(owner, ref) {
      if (!ref?.type || !ref?.id) return null;
      return runAsOwner(owner, async () => {
        const active = await metadata.active(ontologyId);
        const res = await db.query(
          `SELECT properties FROM ${db.schema}.objects
           WHERE projection = $1 AND owner = $2 AND type = $3 AND id = $4`,
          [active.projection, owner, ref.type, ref.id],
        );
        return res.rows[0]?.properties ?? null;
      });
    },
    async listRawObjectsByType(owner, type) {
      return runAsOwner(owner, async () => {
        const active = await metadata.active(ontologyId);
        const res = await db.query(
          `SELECT id, properties FROM ${db.schema}.objects
           WHERE projection = $1 AND owner = $2 AND type = $3`,
          [active.projection, owner, type],
        );
        return res.rows.map(row => ({ id: String(row.id), properties: row.properties }));
      });
    },
  };
}

const MAX_POLICY_DECOMPRESSED_BYTES = 32 * 1024 * 1024;

function decodePolicyResponseBody(rawBuf, contentEncodingHeader) {
  const rawEncoding = Array.isArray(contentEncodingHeader)
    ? contentEncodingHeader.join(',')
    : String(contentEncodingHeader ?? '');
  const normalized = rawEncoding.trim().toLowerCase();
  if (!normalized || normalized === 'identity') {
    return { ok: true, buffer: rawBuf };
  }
  try {
    if (normalized === 'br') {
      return { ok: true, buffer: brotliDecompressSync(rawBuf, { maxOutputLength: MAX_POLICY_DECOMPRESSED_BYTES }) };
    }
    if (normalized === 'gzip' || normalized === 'x-gzip') {
      return { ok: true, buffer: gunzipSync(rawBuf, { maxOutputLength: MAX_POLICY_DECOMPRESSED_BYTES }) };
    }
    if (normalized === 'deflate') {
      return { ok: true, buffer: inflateSync(rawBuf, { maxOutputLength: MAX_POLICY_DECOMPRESSED_BYTES }) };
    }
    return { ok: false, reason: `unsupported content-encoding '${normalized}'` };
  } catch (error) {
    return {
      ok: false,
      reason: `invalid '${normalized}' compressed response body (${error instanceof Error ? error.message : String(error)})`,
    };
  }
}

export function wrapPolicyResponse(res, { roleName, transformFn }) {
  // Signal Foundry's dynamic httpCompressionMiddleware (apps/gateway/http-compression.js)
  // to skip br/gzip compression so this outer policy interceptor receives raw JSON directly.
  res.locals = res.locals || {};
  res.locals.skipDynamicCompression = true;

  const origWriteHead = res.writeHead.bind(res);
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);

  let capturedStatus = null;
  let capturedReason = undefined;
  let capturedHeaders = {};
  const chunks = [];
  let finished = false;

  res.writeHead = (statusCode, reasonOrHeaders, maybeHeaders) => {
    capturedStatus = statusCode;
    let headersObj = null;
    if (typeof reasonOrHeaders === 'string') {
      capturedReason = reasonOrHeaders;
      headersObj = maybeHeaders;
    } else {
      headersObj = reasonOrHeaders;
    }
    if (headersObj && typeof headersObj === 'object') {
      if (Array.isArray(headersObj)) {
        for (let i = 0; i < headersObj.length; i += 2) {
          capturedHeaders[String(headersObj[i]).toLowerCase()] = headersObj[i + 1];
        }
      } else {
        for (const [k, v] of Object.entries(headersObj)) {
          capturedHeaders[k.toLowerCase()] = v;
        }
      }
    }
    return res;
  };

  const toBuffer = (chunk, encoding) => {
    if (Buffer.isBuffer(chunk)) return chunk;
    if (chunk instanceof Uint8Array) return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    return Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : 'utf8');
  };

  res.write = (chunk, encoding) => {
    if (chunk !== undefined && chunk !== null) {
      chunks.push(toBuffer(chunk, encoding));
    }
    return true;
  };

  res.end = (chunk, encoding, callback) => {
    if (finished) return res;
    finished = true;

    let cb = callback;
    let enc = encoding;
    if (typeof chunk === 'function') {
      cb = chunk;
      chunk = undefined;
      enc = undefined;
    } else if (typeof encoding === 'function') {
      cb = encoding;
      enc = undefined;
    }
    if (chunk !== undefined && chunk !== null) {
      chunks.push(toBuffer(chunk, enc));
    }

    const rawBuf = Buffer.concat(chunks);
    const statusCode = capturedStatus ?? res.statusCode ?? 200;
    const mergedHeaders = {};
    for (const [k, v] of Object.entries(res.getHeaders())) {
      mergedHeaders[k.toLowerCase()] = v;
    }
    Object.assign(mergedHeaders, capturedHeaders);
    const contentType = String(mergedHeaders['content-type'] ?? '');

    const flush = (finalStatus, outBuf, overrideContentType) => {
      for (const name of res.getHeaderNames()) {
        res.removeHeader(name);
      }
      delete mergedHeaders['content-length'];
      delete mergedHeaders['transfer-encoding'];
      if (outBuf !== rawBuf || overrideContentType) {
        delete mergedHeaders['content-encoding'];
        delete mergedHeaders['etag'];
      }
      if (overrideContentType) {
        mergedHeaders['content-type'] = overrideContentType;
      }
      mergedHeaders['content-length'] = String(outBuf.length);
      if (capturedReason !== undefined && finalStatus === statusCode) {
        origWriteHead(finalStatus, capturedReason, mergedHeaders);
      } else {
        origWriteHead(finalStatus, mergedHeaders);
      }
      origEnd(outBuf, cb);
    };

    const failClosed = message => {
      const failBuf = Buffer.from(
        JSON.stringify({
          error: message,
          policyRole: roleName,
        }),
        'utf8',
      );
      flush(403, failBuf, 'application/json; charset=utf-8');
    };

    if (statusCode < 200 || statusCode >= 300) {
      flush(statusCode, rawBuf);
      return res;
    }

    // Allow empty 202/204 acks (e.g. MCP notifications/initialized)
    if (rawBuf.length === 0 && (statusCode === 202 || statusCode === 204)) {
      flush(statusCode, rawBuf);
      return res;
    }

    // Fail-closed: non-JSON 2xx responses (including text/event-stream) cannot be sanitized and MUST be rejected with 403
    if (!contentType.toLowerCase().includes('application/json')) {
      failClosed(
        `Policy role '${roleName}' rejected non-JSON response content-type '${contentType || '<missing>'}'`,
      );
      return res;
    }

    const decoded = decodePolicyResponseBody(rawBuf, mergedHeaders['content-encoding']);
    if (!decoded.ok) {
      failClosed(`Policy role '${roleName}' rejected compressed JSON response: ${decoded.reason}`);
      return res;
    }

    let parsed;
    try {
      parsed = JSON.parse(decoded.buffer.toString('utf8'));
    } catch {
      failClosed(`Policy role '${roleName}' rejected malformed JSON response`);
      return res;
    }

    Promise.resolve()
      .then(() => transformFn(statusCode, parsed))
      .then(result => {
        if (!result) {
          flush(statusCode, rawBuf);
          return;
        }
        const finalStatus = result.status ?? statusCode;
        const outBuf = Buffer.from(JSON.stringify(result.body), 'utf8');
        flush(finalStatus, outBuf, 'application/json; charset=utf-8');
      })
      .catch(error => {
        // Fail-closed: never emit unfiltered body if policy transformation fails
        failClosed(
          `Response policy filter failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });

    return res;
  };
}

export function resolveActionCallAgainstModel(model, call) {
  if (!call || typeof call !== 'object' || Array.isArray(call)) {
    return { ok: false, error: 'Action call payload is required', deniedAction: null };
  }
  if (call.interface === undefined || call.interface === null) {
    return {
      ok: true,
      isInterface: false,
      actionName: call.action,
      mappedInput: call.input,
      ifaceName: null,
      ifaceAction: null,
      implType: null,
      targetObject: null,
      normalizedInterface: null,
    };
  }

  let ifaceName = null;
  let ifaceAction = null;
  let targetObject = null;
  let explicitImpl = null;
  let normalizedInterface = null;

  if (typeof call.interface === 'object' && !Array.isArray(call.interface)) {
    // Foundry 0.7.0+ structured InterfaceActionCall: { interface: { type, action, object? | implementation? }, input }
    if (call.action !== undefined) {
      return {
        ok: false,
        error: 'Structured InterfaceActionCall cannot also specify top-level action',
        deniedAction: null,
      };
    }
    ifaceName = typeof call.interface.type === 'string' ? call.interface.type : null;
    ifaceAction = typeof call.interface.action === 'string' ? call.interface.action : null;
    const hasObj = Boolean(
      call.interface.object &&
      typeof call.interface.object === 'object' &&
      typeof call.interface.object.type === 'string' &&
      typeof call.interface.object.id === 'string',
    );
    const hasImpl = typeof call.interface.implementation === 'string' && call.interface.implementation.length > 0;
    if (!ifaceName || !ifaceAction || hasObj === hasImpl) {
      return {
        ok: false,
        error: 'Structured InterfaceActionCall requires interface.{type, action} and exactly one of object or implementation',
        deniedAction: ifaceName && ifaceAction ? `${ifaceName}.${ifaceAction}` : null,
      };
    }
    if (hasObj) targetObject = call.interface.object;
    else explicitImpl = call.interface.implementation;
  } else if (typeof call.interface === 'string' && typeof call.action === 'string') {
    // Legacy { interface: "<InterfaceApiName>", action: "<ifaceActionName>", object?, implementation?, input }
    ifaceName = call.interface;
    ifaceAction = call.action;
    if (
      call.object &&
      typeof call.object === 'object' &&
      typeof call.object.type === 'string' &&
      typeof call.object.id === 'string'
    ) {
      targetObject = call.object;
    } else if (typeof call.implementation === 'string' && call.implementation.length > 0) {
      explicitImpl = call.implementation;
    } else {
      const contract = model?.interfaces?.get?.(ifaceName)?.actions?.[ifaceAction];
      for (const [paramName, expectedType] of Object.entries(contract?.objectParameters ?? {})) {
        const candidate = call.input?.[paramName];
        if (
          candidate &&
          typeof candidate === 'object' &&
          typeof candidate.type === 'string' &&
          typeof candidate.id === 'string' &&
          (typeof model?.implements === 'function' ? model.implements(candidate.type, expectedType) : true)
        ) {
          targetObject = candidate;
          break;
        }
      }
      if (!targetObject && typeof model?.concreteTypes === 'function') {
        const concretes = model.concreteTypes(ifaceName);
        if (concretes.length === 1) explicitImpl = concretes[0];
      }
    }
    if (!targetObject && !explicitImpl) {
      return {
        ok: false,
        error: `Unable to resolve implementing object type for interface action '${ifaceName}.${ifaceAction}'`,
        deniedAction: `${ifaceName}.${ifaceAction}`,
      };
    }
    normalizedInterface = targetObject
      ? { type: ifaceName, action: ifaceAction, object: targetObject }
      : { type: ifaceName, action: ifaceAction, implementation: explicitImpl };
  } else {
    return {
      ok: false,
      error: 'Malformed interface action invocation',
      deniedAction: null,
    };
  }

  const implType = explicitImpl ?? targetObject?.type ?? null;
  if (!model || !implType) {
    return {
      ok: false,
      error: `Ontology model is required to resolve interface action '${ifaceName}.${ifaceAction}'`,
      deniedAction: `${ifaceName}.${ifaceAction}`,
    };
  }

  const contract = model.interfaces?.get?.(ifaceName)?.actions?.[ifaceAction];
  const objDef = model.objects?.get?.(implType);
  const mapping = objDef?.interfaces?.[ifaceName]?.actions?.[ifaceAction];
  if (!contract || !mapping || typeof mapping.action !== 'string' || !model.actions?.has?.(mapping.action)) {
    return {
      ok: false,
      error: `Unmapped interface action '${ifaceName}.${ifaceAction}' on '${implType}'`,
      deniedAction: `${ifaceName}.${ifaceAction}`,
    };
  }

  if (targetObject) {
    const subjects = Object.keys(contract.objectParameters ?? {}).filter(param =>
      typeof model.implements === 'function'
        ? model.implements(targetObject.type, contract.objectParameters[param])
        : true,
    );
    if (
      subjects.length > 0 &&
      !subjects.some(param => {
        const val = call.input?.[param];
        return val?.type === targetObject.type && val?.id === targetObject.id;
      })
    ) {
      return {
        ok: false,
        error: `Interface action '${ifaceName}.${ifaceAction}' must bind selected object ${targetObject.type}:${targetObject.id}`,
        deniedAction: mapping.action,
      };
    }
  }

  const rawInput = call.input && typeof call.input === 'object' ? call.input : {};
  const mappedInput = Object.fromEntries(
    Object.entries(mapping.parameters ?? {}).flatMap(([alias, local]) =>
      rawInput[alias] === undefined ? [] : [[local, rawInput[alias]]],
    ),
  );

  return {
    ok: true,
    isInterface: true,
    actionName: mapping.action,
    mappedInput,
    ifaceName,
    ifaceAction,
    implType,
    targetObject,
    normalizedInterface,
  };
}

function normalizeLegacyInterfaceCallInPlace(model, payload) {
  if (!payload || typeof payload !== 'object' || typeof payload.interface !== 'string') return;
  const resolved = resolveActionCallAgainstModel(model, payload);
  if (resolved.ok && resolved.normalizedInterface) {
    payload.interface = resolved.normalizedInterface;
    delete payload.action;
    delete payload.object;
    delete payload.implementation;
  }
}

export function createPolicyMiddleware(verifyToken, matrix, ontologyId, ontologyVersion, options = {}) {
  const { dbReader = null, model = null } = options;

  return async (req, res, next) => {
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) return next();

    let principal;
    try {
      principal = await verifyToken(token);
    } catch {
      return next();
    }
    if (!principal) return next();

    const resolved = resolveRoleForPrincipal(matrix, principal);

    // P0 FAIL-CLOSED: Any authenticated token whose clientId is NOT registered in matrix MUST get 403!
    if (!resolved) {
      const message = `Unregistered clientId '${principal.clientId ?? '<missing>'}' is denied by fail-closed policy gate`;
      return res.status(403).json({
        error: message,
        policyRole: 'unregistered',
        clientId: principal.clientId ?? null,
      });
    }

    const { roleName, profile } = resolved;
    if (roleName === 'operator') {
      if (req.method === 'POST' && (req.path === '/ontology/actions' || req.path === '/ontology/services/validate_action')) {
        normalizeLegacyInterfaceCallInPlace(model, req.body);
      } else if (req.method === 'POST' && req.path === '/mcp') {
        const rpcs = Array.isArray(req.body) ? req.body : [req.body];
        for (const rpc of rpcs) {
          if (
            rpc?.method === 'tools/call' &&
            (rpc.params?.name === 'apply_ontology_action' || rpc.params?.name === 'ontology_validate_action')
          ) {
            normalizeLegacyInterfaceCallInPlace(model, rpc.params.arguments);
          }
        }
      }
      return next();
    }

    const denyHttp = (message, details = {}) => {
      res.status(403).json({
        error: message,
        policyRole: roleName,
        ...details,
      });
    };

    const buildMcpDenyPayload = (id, message, details = {}) => ({
      jsonrpc: '2.0',
      id: id ?? null,
      result: {
        isError: true,
        content: [{ type: 'text', text: message }],
        structuredContent: {
          status: 403,
          error: message,
          policyRole: roleName,
          ...details,
        },
      },
    });

    // Scoped native-RBAC ontology profiles (e.g. MondayV2 / org:monday):
    // Strictly deny the primary ontology and any unscoped/cross-org access across all HTTP vectors,
    // while passing valid scoped ontology requests through to native Foundry RBAC
    // (resource_grants + object_policies + security_memberships).
    if (profile.nativeRbacScope !== undefined) {
      if (!profile.nativeRbacScope || typeof profile.nativeRbacScope !== 'object') {
        return denyHttp(`Policy role '${roleName}' has invalid nativeRbacScope configuration`);
      }
      const scopedOnt = profile.nativeRbacScope.ontology;
      const scopedOrg = profile.nativeRbacScope.organization;
      if (typeof scopedOnt !== 'string' || !scopedOnt || scopedOnt === ontologyId) {
        return denyHttp(`Policy role '${roleName}' has invalid nativeRbacScope ontology`);
      }
      if (scopedOrg !== undefined && (typeof scopedOrg !== 'string' || !scopedOrg)) {
        return denyHttp(`Policy role '${roleName}' has invalid nativeRbacScope organization`);
      }

      // Fail-closed cross-ontology / cross-organization HTTP header & query-param guard across ALL routes.
      const ontologyHeaders = ['x-foundry-ontology', 'x-ontology', 'x-mdn-ontology', 'x-eigos-ontology'];
      for (const headerName of ontologyHeaders) {
        const headerVal = req.headers?.[headerName];
        if (headerVal !== undefined && (typeof headerVal !== 'string' || (headerVal !== '' && headerVal !== scopedOnt))) {
          return denyHttp(`Policy role '${roleName}' is denied ontology header '${headerName}'`);
        }
      }
      const seenOrgValues = new Set();
      const orgHeaders = [
        'x-foundry-organization',
        'x-organization',
        'x-mdn-organization',
        'x-eigos-organization',
        'x-foundry-organization-id',
        'x-organization-id',
      ];
      for (const headerName of orgHeaders) {
        const headerVal = req.headers?.[headerName];
        if (headerVal !== undefined) {
          if (typeof headerVal !== 'string') {
            return denyHttp(`Policy role '${roleName}' is denied organization header '${headerName}'`);
          }
          if (headerVal !== '') {
            if (!scopedOrg || headerVal !== scopedOrg) {
              return denyHttp(`Policy role '${roleName}' is denied organization header '${headerName}'`);
            }
            seenOrgValues.add(headerVal);
          }
        }
      }
      for (const qKey of ['ontology', '_ontology']) {
        const qVal = req.query?.[qKey];
        if (qVal !== undefined && (typeof qVal !== 'string' || qVal !== scopedOnt)) {
          return denyHttp(`Policy role '${roleName}' is denied ontology query '${String(qVal)}'`);
        }
      }
      for (const qKey of ['organization', '_organization', 'organizationId', '_organizationId']) {
        const qVal = req.query?.[qKey];
        if (qVal !== undefined) {
          if (typeof qVal !== 'string') {
            return denyHttp(`Policy role '${roleName}' is denied organization query '${String(qVal)}'`);
          }
          if (!scopedOrg || qVal !== scopedOrg) {
            return denyHttp(`Policy role '${roleName}' is denied organization query '${String(qVal)}'`);
          }
          seenOrgValues.add(qVal);
        }
      }
      if (seenOrgValues.size > 1) {
        return denyHttp(`Policy role '${roleName}' is denied conflicting organization parameters`);
      }

      const reqPath = normalizePath(req.path);
      if (req.method === 'GET' && (reqPath === '/health' || reqPath === '/identity')) {
        return next();
      }
      if (req.method === 'GET' && reqPath === '/ontology') {
        if (typeof req.query?.ontology !== 'string' || req.query.ontology !== scopedOnt) {
          return denyHttp(`Policy role '${roleName}' is denied ontology '${String(req.query?.ontology ?? ontologyId)}'`);
        }
        return next();
      }
      if (req.method === 'GET' && reqPath === '/ontology/watermarks') {
        if (typeof req.query?.ontology !== 'string' || req.query.ontology !== scopedOnt) {
          return denyHttp(`Policy role '${roleName}' is denied ontology '${String(req.query?.ontology ?? ontologyId)}'`);
        }
        if (scopedOrg) {
          const hasScopedOrg = req.query?.organization === scopedOrg || req.query?.organizationId === scopedOrg;
          if (!hasScopedOrg) {
            return denyHttp(
              `Policy role '${roleName}' is denied organization '${String(req.query?.organizationId ?? req.query?.organization ?? '<none>')}'`,
            );
          }
        }
        return next();
      }
      if (req.method === 'POST' && (reqPath === '/ontology/query' || reqPath === '/ontology/actions' || reqPath === '/ontology/sql')) {
        if (req.body?.ontology !== scopedOnt) {
          return denyHttp(`Policy role '${roleName}' is denied ontology '${req.body?.ontology ?? ontologyId}'`);
        }
        if (req.body?._ontology !== undefined && req.body._ontology !== scopedOnt) {
          return denyHttp(`Policy role '${roleName}' is denied ontology '${req.body._ontology}'`);
        }
        if (scopedOrg && req.body?.organization !== scopedOrg) {
          return denyHttp(`Policy role '${roleName}' is denied organization '${req.body?.organization ?? '<none>'}'`);
        }
        if (scopedOrg && req.body?._organization !== undefined && req.body._organization !== scopedOrg) {
          return denyHttp(`Policy role '${roleName}' is denied organization '${req.body._organization}'`);
        }
        return next();
      }
      const v2SqlMatch = /^\/api\/v2\/ontologies\/([^/]+)\/sql\/query$/.exec(reqPath);
      if (req.method === 'POST' && v2SqlMatch) {
        if (v2SqlMatch[1] !== scopedOnt) {
          return denyHttp(`Policy role '${roleName}' is denied ontology '${v2SqlMatch[1]}'`);
        }
        if (req.body?.ontology !== undefined && req.body.ontology !== scopedOnt) {
          return denyHttp(`Policy role '${roleName}' is denied ontology '${req.body.ontology}'`);
        }
        if (req.body?._ontology !== undefined && req.body._ontology !== scopedOnt) {
          return denyHttp(`Policy role '${roleName}' is denied ontology '${req.body._ontology}'`);
        }
        if (scopedOrg && req.body?.organization !== scopedOrg) {
          return denyHttp(`Policy role '${roleName}' is denied organization '${req.body?.organization ?? '<none>'}'`);
        }
        if (scopedOrg && req.body?._organization !== undefined && req.body._organization !== scopedOrg) {
          return denyHttp(`Policy role '${roleName}' is denied organization '${req.body._organization}'`);
        }
        return next();
      }
      if (req.method === 'POST' && reqPath === '/ontology/functions') {
        if (req.body?.ontology !== scopedOnt) {
          return denyHttp(`Policy role '${roleName}' is denied ontology '${req.body?.ontology ?? ontologyId}'`);
        }
        if (req.body?._ontology !== undefined && req.body._ontology !== scopedOnt) {
          return denyHttp(`Policy role '${roleName}' is denied ontology '${req.body._ontology}'`);
        }
        if (scopedOrg && req.body?.organization !== undefined && req.body.organization !== scopedOrg) {
          return denyHttp(`Policy role '${roleName}' is denied organization '${req.body.organization}'`);
        }
        if (scopedOrg && req.body?._organization !== undefined && req.body._organization !== scopedOrg) {
          return denyHttp(`Policy role '${roleName}' is denied organization '${req.body._organization}'`);
        }
        return next();
      }
      if (req.method === 'POST' && reqPath.startsWith('/ontology/services/')) {
        const op = reqPath.slice('/ontology/services/'.length);
        if (!op || op.includes('/')) {
          return denyHttp(`Policy role '${roleName}' is denied invalid service path '${reqPath}'`);
        }
        const reqOnt = req.body?._ontology;
        const reqOrg = req.body?._organization;
        if (reqOnt !== undefined && reqOnt !== scopedOnt) {
          return denyHttp(`Policy role '${roleName}' is denied ontology '${reqOnt}'`);
        }
        if (scopedOrg && reqOrg !== undefined && reqOrg !== scopedOrg) {
          return denyHttp(`Policy role '${roleName}' is denied organization '${reqOrg}'`);
        }
        // Control-plane ops validate organization/targetOntology/overlay even when _ontology is supplied.
        const orgControlOps = new Set(['list_organizations', 'create_organization', 'get_organization', 'list_organization_members']);
        const installReadOps = new Set(['list_solution_installations', 'list_solution_install_jobs', 'get_solution_installation']);
        const installWriteOps = new Set(['install_solution_package', 'prepare_solution_upgrade', 'activate_solution_upgrade']);
        if (orgControlOps.has(op)) {
          if (scopedOrg && req.body?.organizationId !== undefined && req.body.organizationId !== scopedOrg) {
            return denyHttp(`Policy role '${roleName}' is denied organization '${req.body.organizationId}'`);
          }
          if (scopedOrg && req.body?.id !== undefined && req.body.id !== scopedOrg) {
            return denyHttp(`Policy role '${roleName}' is denied organization '${req.body.id}'`);
          }
          return next();
        }
        if (installReadOps.has(op)) {
          if (scopedOrg && reqOrg !== scopedOrg) {
            return denyHttp(`Policy role '${roleName}' requires organization '${scopedOrg}' for '${op}'`);
          }
          if (req.body?.targetOntology !== undefined && req.body.targetOntology !== scopedOnt) {
            return denyHttp(`Policy role '${roleName}' is denied targetOntology '${req.body.targetOntology}'`);
          }
          if (req.body && typeof req.body === 'object') req.body._ontology = scopedOnt;
          return next();
        }
        if (installWriteOps.has(op)) {
          if (scopedOrg && reqOrg !== scopedOrg) {
            return denyHttp(`Policy role '${roleName}' requires organization '${scopedOrg}' for '${op}'`);
          }
          if (op !== 'activate_solution_upgrade') {
            if (req.body?.overlay?.ontologyId !== scopedOnt) {
              return denyHttp(`Policy role '${roleName}' is denied overlay ontology '${req.body?.overlay?.ontologyId ?? '<missing>'}'`);
            }
            if (scopedOrg && req.body?.overlay?.organizationId !== scopedOrg) {
              return denyHttp(`Policy role '${roleName}' is denied overlay organization '${req.body?.overlay?.organizationId ?? '<missing>'}'`);
            }
          }
          return next();
        }
        if (reqOnt === scopedOnt) {
          return next();
        }
        return denyHttp(`Policy role '${roleName}' requires explicit _ontology='${scopedOnt}' for service '${op}'`);
      }
      if (reqPath === '/ontology/scenarios' || reqPath.startsWith('/ontology/scenarios/')) {
        if (req.method !== 'GET' && req.method !== 'POST') {
          return denyHttp(`Policy role '${roleName}' is denied endpoint '${req.method} ${reqPath}'`);
        }
        const reqOnt = req.method === 'GET' ? req.query?.ontology : req.body?.ontology;
        if (reqOnt !== scopedOnt) {
          return denyHttp(`Policy role '${roleName}' is denied ontology '${reqOnt ?? ontologyId}'`);
        }
        if (req.method === 'POST' && req.body?._ontology !== undefined && req.body._ontology !== scopedOnt) {
          return denyHttp(`Policy role '${roleName}' is denied ontology '${req.body._ontology}'`);
        }
        if (scopedOrg && req.method === 'POST') {
          if (req.body?.organization !== undefined && req.body.organization !== scopedOrg) {
            return denyHttp(`Policy role '${roleName}' is denied organization '${req.body.organization}'`);
          }
          if (req.body?._organization !== undefined && req.body._organization !== scopedOrg) {
            return denyHttp(`Policy role '${roleName}' is denied organization '${req.body._organization}'`);
          }
        }
        return next();
      }
      const streamMatch = /^\/ingest\/streams\/([^/]+)\/[^/]+\/[^/]+$/.exec(reqPath);
      if (req.method === 'POST' && streamMatch) {
        if (streamMatch[1] !== scopedOnt) {
          return denyHttp(`Policy role '${roleName}' is denied stream ontology '${streamMatch[1]}'`);
        }
        return next();
      }
      if (req.method === 'POST' && reqPath === '/mcp') {
        const checkScopedRpc = rpc => {
          if (!rpc || typeof rpc !== 'object' || rpc.method !== 'tools/call') return null;
          const toolName = rpc.params?.name;
          const toolArgs = rpc.params?.arguments && typeof rpc.params.arguments === 'object' ? rpc.params.arguments : {};
          if (toolArgs._ontology !== undefined && toolArgs._ontology !== scopedOnt) {
            return buildMcpDenyPayload(rpc.id, `Policy role '${roleName}' is denied ontology '${toolArgs._ontology}'`);
          }
          if (toolArgs.ontology !== undefined && toolArgs.ontology !== scopedOnt) {
            return buildMcpDenyPayload(rpc.id, `Policy role '${roleName}' is denied ontology '${toolArgs.ontology}'`);
          }
          if (scopedOrg) {
            if (toolArgs._organization !== undefined && toolArgs._organization !== scopedOrg) {
              return buildMcpDenyPayload(rpc.id, `Policy role '${roleName}' is denied organization '${toolArgs._organization}'`);
            }
            if (toolArgs.organization !== undefined && toolArgs.organization !== scopedOrg) {
              return buildMcpDenyPayload(rpc.id, `Policy role '${roleName}' is denied organization '${toolArgs.organization}'`);
            }
          }
          const unscopedOrgTools = new Set([
            'ontology_list_organizations',
            'ontology_get_organization',
            'ontology_list_organization_members',
          ]);
          if (unscopedOrgTools.has(toolName)) {
            if (scopedOrg && toolArgs.organizationId !== undefined && toolArgs.organizationId !== scopedOrg) {
              return buildMcpDenyPayload(rpc.id, `Policy role '${roleName}' is denied organization '${toolArgs.organizationId}'`);
            }
            if (scopedOrg && toolArgs.id !== undefined && toolArgs.id !== scopedOrg) {
              return buildMcpDenyPayload(rpc.id, `Policy role '${roleName}' is denied organization '${toolArgs.id}'`);
            }
            return null;
          }
          const reqOnt = toolArgs._ontology ?? toolArgs.ontology;
          if (reqOnt !== scopedOnt) {
            return buildMcpDenyPayload(
              rpc.id,
              `Policy role '${roleName}' requires explicit ontology '${scopedOnt}' for MCP tool '${toolName ?? '<unspecified>'}'`,
            );
          }
          return null;
        };
        if (Array.isArray(req.body)) {
          const denials = req.body.map(checkScopedRpc);
          if (denials.some(Boolean)) {
            res.status(200).json(req.body.map((e, i) => denials[i] ?? buildMcpDenyPayload(e?.id, `Batch rejected by scoped policy for '${roleName}'`)));
            return;
          }
        } else {
          const denied = checkScopedRpc(req.body);
          if (denied) {
            res.status(200).json(denied);
            return;
          }
        }
        return next();
      }
      return denyHttp(`Policy role '${roleName}' is denied endpoint '${req.method} ${reqPath}'`);
    }

    const allowedObjects = allowedObjectsFor(profile, ontologyVersion);
    const allowedInterfaces = allowedInterfacesFor(profile, ontologyVersion);
    const allowedLinks = allowedLinksFor(profile, ontologyVersion);
    const allowedFunctions = allowedFunctionsFor(profile, ontologyVersion);
    const excludedFunctions = excludedFunctionsFor(profile, ontologyId);
    const allowedActions = allowedActionsFor(profile, ontologyVersion);
    const allowedScenarioActions = allowedScenarioActionsFor(profile, ontologyVersion);
    const deniedActions = new Set(profile.deniedActions ?? []);
    const allowedServices = allowedServicesFor(profile, ontologyVersion);
    const deniedServices = new Set(profile.deniedServices ?? []);
    const allowedTools = allowedMcpToolsFor(profile, ontologyVersion);
    const deniedTools = new Set(profile.deniedMcpTools ?? []);
    const allowedEndpoints = Array.isArray(profile.allowedHttpEndpoints) ? profile.allowedHttpEndpoints : [];
    const deniedEndpoints = Array.isArray(profile.deniedHttpEndpoints) ? profile.deniedHttpEndpoints : [];
    const propertyRedactions = profile.propertyRedactions ?? {};
    const hasPropertyRedactions = Object.values(propertyRedactions).some(
      fields => Array.isArray(fields) && fields.length > 0,
    );
    const hasRowPolicies = Object.values(profile.rowPolicies ?? {}).some(hasEffectiveRowPolicy);
    const hasDataRestrictions = hasPropertyRedactions || hasRowPolicies;
    const allowsExecutiveOnly =
      !Array.isArray(profile.rowPolicies?.ProjectSummary?.allowedDisclosureLevels) ||
      profile.rowPolicies.ProjectSummary.allowedDisclosureLevels.includes('executive_only');

    const isObjectAllowed = typeName => {
      if (!typeName || typeof typeName !== 'string') return false;
      return allowedObjects.has('*') || allowedObjects.has(typeName);
    };
    const isQueryTargetAllowed = typeName => {
      if (!typeName || typeof typeName !== 'string') return false;
      return isObjectAllowed(typeName) || allowedInterfaces.has('*') || allowedInterfaces.has(typeName);
    };
    const isLinkAllowed = linkName => {
      if (!linkName || typeof linkName !== 'string') return false;
      return allowedLinks.has('*') || allowedLinks.has(linkName);
    };
    const isFunctionAllowed = fnName => {
      if (!fnName || typeof fnName !== 'string') return false;
      if (excludedFunctions.has('*') || excludedFunctions.has(fnName)) return false;
      if (
        fnName === 'GetExecutiveOverviewIncludingRestricted' &&
        roleName !== 'operator' &&
        roleName !== 'operator_reviewer'
      ) {
        return false;
      }
      return allowedFunctions.has(fnName);
    };
    const isServiceAllowed = serviceName => {
      if (!serviceName || typeof serviceName !== 'string') return false;
      if (deniedServices.has('*') || deniedServices.has(serviceName)) return false;
      if (hasDataRestrictions && MACHINERY_RESTRICTED_SERVICES_SET.has(serviceName)) return false;
      return allowedServices.has(serviceName);
    };
    const isToolAllowed = toolName => {
      if (!toolName || typeof toolName !== 'string') return false;
      if (deniedTools.has('*') || deniedTools.has(toolName)) return false;
      if (toolName.startsWith('ontology_') && !isServiceAllowed(toolName.slice('ontology_'.length))) {
        return false;
      }
      return allowedTools.has(toolName);
    };
    const isActionDenied = (actionName, { scenarioId } = {}) => {
      if (!actionName || typeof actionName !== 'string') return true;
      if (deniedActions.has('*') || deniedActions.has(actionName)) return true;
      if (allowedActions.has(actionName)) return false;
      if (scenarioId && allowedScenarioActions.has(actionName)) return false;
      return true;
    };

    const checkScenarioSubmitPolicy = (actionName, input) => {
      if (actionName !== 'SubmitScenarioReviewForMerge' && actionName !== 'SubmitScenarioReview') {
        return null;
      }
      if (Array.isArray(input?.reviewers)) {
        if (input.reviewers.includes(principal.owner)) {
          return `Policy role '${roleName}' cannot invite itself as scenario reviewer`;
        }
        if (Array.isArray(profile.allowedScenarioReviewers) && profile.allowedScenarioReviewers.length > 0) {
          const allowedReviewers = new Set(profile.allowedScenarioReviewers);
          const unauthorized = input.reviewers.find(r => !allowedReviewers.has(r));
          if (unauthorized) {
            return `Policy role '${roleName}' cannot invite unauthorized reviewer '${unauthorized}'`;
          }
        }
      }
      if (actionName === 'SubmitScenarioReviewForMerge') {
        const mergeAction = input?.merge?.action;
        const allowedMergeTargets = new Set(
          profile.allowedAuthorizedMergeActions ?? ['MergeScenarioProposal', 'ApplyMDNCompanyScenario'],
        );
        if (!mergeAction || !allowedMergeTargets.has(mergeAction)) {
          return `Policy role '${roleName}' cannot authorize scenario merge action '${mergeAction ?? '<unspecified>'}'`;
        }
      }
      return null;
    };

    const checkRedactedQueryOracle = (typeName, queryObj) => {
      if (!typeName || !queryObj || typeof queryObj !== 'object') return null;
      const redacted = new Set(propertyRedactions[typeName] ?? []);
      if (redacted.size === 0) return null;
      const referenced = new Set();
      if (queryObj.where && typeof queryObj.where === 'object') {
        for (const k of Object.keys(queryObj.where)) referenced.add(k.split('.')[0]);
      }
      collectPredicateFields(queryObj.filter, referenced);
      if (Array.isArray(queryObj.orderBy)) {
        for (const item of queryObj.orderBy) {
          if (typeof item?.property === 'string') referenced.add(item.property.split('.')[0]);
        }
      }
      for (const prop of referenced) {
        if (redacted.has(prop)) {
          return `Policy role '${roleName}' cannot filter or sort on redacted property '${typeName}.${prop}'`;
        }
      }
      return null;
    };

    const validateAndHardenQuery = async queryObj => {
      if (!queryObj || typeof queryObj !== 'object') {
        return 'Query object is required';
      }
      if (!isQueryTargetAllowed(queryObj.type)) {
        return `Policy role '${roleName}' is denied object/interface '${queryObj.type ?? '<unspecified>'}'`;
      }
      if (queryObj.from) {
        if (!isQueryTargetAllowed(queryObj.from.object?.type)) {
          return `Policy role '${roleName}' is denied traversal from object '${queryObj.from.object?.type ?? '<unspecified>'}'`;
        }
        if (!isLinkAllowed(queryObj.from.link)) {
          return `Policy role '${roleName}' is denied link '${queryObj.from.link ?? '<unspecified>'}'`;
        }
        const sourceDeny = await checkSourceRowAccess(queryObj.from.object);
        if (sourceDeny) return sourceDeny;
      }
      const oracleDeny = checkRedactedQueryOracle(queryObj.type, queryObj);
      if (oracleDeny) return oracleDeny;
      // Inject row-policy filter directly onto query so pagination/total/aggregates never include hidden rows
      injectRowPolicyIntoQuery(queryObj, profile);
      return null;
    };

    const checkSourceRowAccess = async refObj => {
      if (!refObj?.type || !refObj?.id) return null;
      if (!isObjectAllowed(refObj.type)) {
        return `Policy role '${roleName}' is denied object type '${refObj.type}'`;
      }
      const hasRowPolicy = hasEffectiveRowPolicy(getRowPolicyForType(profile, refObj.type));
      if (!hasRowPolicy || !dbReader) return null;
      const rawProps = await dbReader.readRawObject(principal.owner, refObj);
      if (rawProps && !rowAllowedForProfile(profile, refObj.type, rawProps)) {
        return `Object policy denied access to ${refObj.type}:${refObj.id}`;
      }
      return null;
    };

    const KNOWN_INTERFACES = new Set(['ProvenanceTracked', 'Accountable', 'Blockable', 'Scenario', 'ProcessLog']);
    const isInterfaceType = typeName => {
      if (!typeName || typeof typeName !== 'string') return false;
      if (model?.interfaces) return model.interfaces.has(typeName);
      return KNOWN_INTERFACES.has(typeName);
    };
    const concreteTypesFor = typeName => {
      if (!typeName || typeof typeName !== 'string') return [];
      if (model && typeof model.concreteTypes === 'function') {
        try {
          return [...model.concreteTypes(typeName)];
        } catch {
          return [];
        }
      }
      return isInterfaceType(typeName) ? [] : [typeName];
    };
    const resolveNavTargets = (sourceTypes, linkName, asInterface) => {
      const targets = new Set();
      if (!model) return targets;
      const candidates = sourceTypes.size > 0
        ? [...sourceTypes]
        : [...(model.objects?.keys?.() ?? [])];
      if (asInterface && model.interfaces?.has(asInterface)) {
        const ifaceLink = model.interfaces.get(asInterface)?.links?.[linkName];
        if (ifaceLink?.target) {
          for (const t of concreteTypesFor(ifaceLink.target)) targets.add(t);
        }
      }
      for (const srcType of candidates) {
        if (typeof model.navigation === 'function') {
          try {
            const nav = model.navigation(srcType, linkName);
            if (nav?.target) {
              for (const t of concreteTypesFor(nav.target)) targets.add(t);
            }
          } catch {
            // Link nav name does not exist on this source type
          }
        }
      }
      if (targets.size === 0 && model.links) {
        for (const linkDef of model.links.values()) {
          if (linkDef.from?.name === linkName && linkDef.to?.type) targets.add(linkDef.to.type);
          if (linkDef.to?.name === linkName && linkDef.from?.type) targets.add(linkDef.from.type);
          if (linkDef.apiName === linkName) {
            if (linkDef.from?.type) targets.add(linkDef.from.type);
            if (linkDef.to?.type) targets.add(linkDef.to.type);
          }
        }
      }
      return targets;
    };

    const rowProtectedTypes = new Set();
    for (const [typeName, policy] of Object.entries(profile.rowPolicies ?? {})) {
      if (hasEffectiveRowPolicy(policy)) {
        rowProtectedTypes.add(typeName);
      }
    }

    const createSetStats = () => ({
      referencedTypes: new Set(),
      traversedTypes: new Set(),
      interfaceNames: new Set(),
      hasTraverse: false,
      hasInterfaceQuery: false,
      unresolvedTraverse: false,
    });

    const validateAndHardenSetExpression = async (expr, stats = createSetStats()) => {
      if (!expr || typeof expr !== 'object') {
        return { error: 'Invalid object set expression', outputTypes: new Set() };
      }
      switch (expr.op) {
        case 'query': {
          const err = await validateAndHardenQuery(expr.query);
          if (err) return { error: err, outputTypes: new Set() };
          const qType = expr.query?.type;
          const outputTypes = new Set();
          if (typeof qType === 'string') {
            if (isInterfaceType(qType)) {
              stats.hasInterfaceQuery = true;
              stats.interfaceNames.add(qType);
              for (const concrete of concreteTypesFor(qType)) {
                stats.referencedTypes.add(concrete);
                outputTypes.add(concrete);
              }
            } else {
              stats.referencedTypes.add(qType);
              outputTypes.add(qType);
            }
          }
          return { error: null, outputTypes };
        }
        case 'refs': {
          const outputTypes = new Set();
          for (const refObj of expr.objects ?? []) {
            if (!isObjectAllowed(refObj?.type)) {
              return {
                error: `Policy role '${roleName}' is denied object type '${refObj?.type ?? '<unspecified>'}'`,
                outputTypes: new Set(),
              };
            }
            stats.referencedTypes.add(refObj.type);
            outputTypes.add(refObj.type);
            const sourceDeny = await checkSourceRowAccess(refObj);
            if (sourceDeny) return { error: sourceDeny, outputTypes: new Set() };
          }
          return { error: null, outputTypes };
        }
        case 'traverse': {
          stats.hasTraverse = true;
          const inner = await validateAndHardenSetExpression(expr.set, stats);
          if (inner.error) return inner;
          let currentTypes = new Set(inner.outputTypes);
          for (const step of expr.path ?? []) {
            if (!isLinkAllowed(step?.link)) {
              return {
                error: `Policy role '${roleName}' is denied link '${step?.link ?? '<unspecified>'}'`,
                outputTypes: new Set(),
              };
            }
            const nextTypes = resolveNavTargets(currentTypes, step.link, step.as);
            if (nextTypes.size === 0) {
              stats.unresolvedTraverse = true;
            } else {
              for (const targetType of nextTypes) {
                if (!isObjectAllowed(targetType)) {
                  return {
                    error: `Policy role '${roleName}' is denied traversed object type '${targetType}' via link '${step.link}'`,
                    outputTypes: new Set(),
                  };
                }
                stats.referencedTypes.add(targetType);
                stats.traversedTypes.add(targetType);
              }
            }
            currentTypes = nextTypes;
          }
          return { error: null, outputTypes: currentTypes };
        }
        case 'union':
        case 'intersection': {
          const combined = new Set();
          for (const child of expr.sets ?? []) {
            const res = await validateAndHardenSetExpression(child, stats);
            if (res.error) return res;
            for (const t of res.outputTypes) combined.add(t);
          }
          return { error: null, outputTypes: combined };
        }
        case 'difference': {
          const leftRes = await validateAndHardenSetExpression(expr.left, stats);
          if (leftRes.error) return leftRes;
          const rightRes = await validateAndHardenSetExpression(expr.right, stats);
          if (rightRes.error) return rightRes;
          return { error: null, outputTypes: leftRes.outputTypes };
        }
        case 'machinery': {
          const targetType = expr.analysis?.type;
          if (targetType && !isObjectAllowed(targetType)) {
            return {
              error: `Policy role '${roleName}' is denied machinery type '${targetType}'`,
              outputTypes: new Set(),
            };
          }
          const outputTypes = new Set();
          if (targetType) {
            stats.referencedTypes.add(targetType);
            outputTypes.add(targetType);
          }
          return { error: null, outputTypes };
        }
        case 'saved':
          return {
            error: `Policy role '${roleName}' cannot evaluate arbitrary saved sets across policy boundaries`,
            outputTypes: new Set(),
          };
        default:
          return {
            error: `Unsupported object set operation '${expr.op}'`,
            outputTypes: new Set(),
          };
      }
    };

    const checkAggregatePolicy = (input, stats) => {
      // 1. Block redacted-property leaks (including via traverse / Interface queries!)
      const props = new Set();
      for (const field of input?.groupBy ?? []) {
        if (typeof field === 'string') props.add(field.split('.')[0]);
      }
      for (const metric of Object.values(input?.metrics ?? {})) {
        if (typeof metric?.property === 'string') props.add(metric.property.split('.')[0]);
      }
      const typesToCheck = new Set(stats.referencedTypes);
      if (
        stats.hasTraverse ||
        stats.hasInterfaceQuery ||
        stats.unresolvedTraverse ||
        typesToCheck.size === 0
      ) {
        for (const t of Object.keys(propertyRedactions)) typesToCheck.add(t);
      }
      for (const typeName of typesToCheck) {
        const redacted = new Set(propertyRedactions[typeName] ?? []);
        for (const prop of props) {
          if (redacted.has(prop)) {
            return `Policy role '${roleName}' cannot aggregate or group by redacted property '${typeName}.${prop}'`;
          }
        }
      }

      // 2. Block row-policy bypasses in SQL aggregate_set (traverse or Interface spanning row-protected types)
      if (rowProtectedTypes.size > 0) {
        if (stats.hasInterfaceQuery) {
          for (const ifaceName of stats.interfaceNames) {
            const concretes = concreteTypesFor(ifaceName);
            const hitsProtected =
              concretes.length === 0 || concretes.some(t => rowProtectedTypes.has(t));
            if (hitsProtected) {
              return `Policy role '${roleName}' cannot run aggregate_set over interface '${ifaceName}' spanning row-policy-protected types`;
            }
          }
        }
        if (stats.hasTraverse) {
          if (stats.unresolvedTraverse || stats.traversedTypes.size === 0) {
            return `Policy role '${roleName}' cannot run aggregate_set over unresolved traverse when row policies are active`;
          }
          for (const t of stats.traversedTypes) {
            if (rowProtectedTypes.has(t)) {
              return `Policy role '${roleName}' cannot run aggregate_set over traverse reaching row-policy-protected type '${t}'`;
            }
          }
        }
        if (input?.view && isInterfaceType(input.view)) {
          const concretes = concreteTypesFor(input.view);
          if (concretes.length === 0 || concretes.some(t => rowProtectedTypes.has(t))) {
            return `Policy role '${roleName}' cannot run aggregate_set with interface view '${input.view}' spanning row-policy-protected types`;
          }
        }
      }
      return null;
    };

    const ensurePolicyPropsForItem = async item => {
      if (!item?.ref?.type || !item?.ref?.id) return item?.properties ?? null;
      const props = item.properties ?? {};
      const policy = getRowPolicyForType(profile, item.ref.type);
      if (!hasEffectiveRowPolicy(policy) || !dbReader) return props;
      const needDisclosure =
        Array.isArray(policy.allowedDisclosureLevels) && typeof props.disclosureLevel !== 'string';
      const needDataScope =
        Array.isArray(policy.allowedDataScopes) && !Object.hasOwn(props, 'dataScope');
      if (!needDisclosure && !needDataScope) return props;
      const raw = await dbReader.readRawObject(principal.owner, item.ref);
      if (!raw) return props;
      return {
        ...props,
        ...(needDisclosure ? { disclosureLevel: raw.disclosureLevel } : {}),
        ...(needDataScope ? { dataScope: raw.dataScope } : {}),
      };
    };

    const redactPropertiesMap = (typeName, props) => {
      if (!props || typeof props !== 'object' || Array.isArray(props)) return props;
      const redactedFields = propertyRedactions[typeName];
      if (!Array.isArray(redactedFields) || redactedFields.length === 0) return props;
      const nextProps = { ...props };
      let changed = false;
      for (const field of redactedFields) {
        if (Object.hasOwn(nextProps, field) && nextProps[field] !== null) {
          nextProps[field] = null;
          changed = true;
        }
      }
      return changed ? nextProps : props;
    };

    const extractObjectRecord = node => {
      if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
      if (
        node.ref &&
        typeof node.ref === 'object' &&
        typeof node.ref.type === 'string' &&
        typeof node.ref.id === 'string' &&
        node.properties &&
        typeof node.properties === 'object' &&
        !Array.isArray(node.properties)
      ) {
        return { kind: 'ref', type: node.ref.type, id: node.ref.id, properties: node.properties };
      }
      if (
        typeof node.type === 'string' &&
        typeof node.id === 'string' &&
        node.properties &&
        typeof node.properties === 'object' &&
        !Array.isArray(node.properties)
      ) {
        return { kind: 'flat', type: node.type, id: node.id, properties: node.properties };
      }
      return null;
    };

    const isRefVisibleByRowPolicy = async (refObj, inlineProps = {}) => {
      if (!refObj?.type || !refObj?.id) return true;
      if (!isObjectAllowed(refObj.type)) return false;
      const policyProps = await ensurePolicyPropsForItem({ ref: refObj, properties: inlineProps });
      return rowAllowedForProfile(profile, refObj.type, policyProps);
    };

    /**
     * Generic recursive response sanitizer for all restricted profiles.
     * - Drops object records (`{ ref: { type, id }, properties }` or `{ type, id, properties }`)
     *   failing allowedObjects or rowPolicies (and returns `{ denied: true }` if root single object fails).
     * - Nulls out any redacted properties per `propertyRedactions` recursively.
     * - Filters explore_graph edges whose endpoints or link types were dropped.
     * - Adjusts pagination `total` / `count` when items are dropped.
     */
    const sanitizeNode = async (node, isRoot) => {
      if (node === null || node === undefined || typeof node !== 'object') {
        return { denied: false, dropped: false, value: node };
      }

      if (Array.isArray(node)) {
        const out = [];
        let droppedCount = 0;
        for (const el of node) {
          const res = await sanitizeNode(el, false);
          if (res.denied || res.dropped) {
            droppedCount += 1;
            continue;
          }
          out.push(res.value);
        }
        return { denied: false, dropped: false, value: out, droppedCount };
      }

      // 1. Object record (`{ ref: { type, id }, properties }` or `{ type, id, properties }`)
      const rec = extractObjectRecord(node);
      if (rec) {
        if (!isObjectAllowed(rec.type)) {
          if (isRoot) {
            return {
              denied: true,
              dropped: true,
              message: `Policy role '${roleName}' is denied object type '${rec.type}'`,
            };
          }
          return { denied: false, dropped: true, value: undefined };
        }
        const policyProps = await ensurePolicyPropsForItem({
          ref: { type: rec.type, id: rec.id },
          properties: rec.properties,
        });
        if (!rowAllowedForProfile(profile, rec.type, policyProps)) {
          if (isRoot) {
            return { denied: true, dropped: true, message: 'Object policy denied access' };
          }
          return { denied: false, dropped: true, value: undefined };
        }
        const redactedProps = redactPropertiesMap(rec.type, rec.properties);
        const sanitizedProps = (await sanitizeNode(redactedProps, false)).value;
        const next = {};
        for (const [k, v] of Object.entries(node)) {
          if (k === 'properties') {
            next.properties = sanitizedProps;
          } else {
            const child = await sanitizeNode(v, false);
            next[k] = child.dropped || child.denied ? null : child.value;
          }
        }
        return { denied: false, dropped: false, value: next };
      }

      // 2. Non-record flat projection / scenario-diff object checks
      if (!isRoot) {
        if (
          node.ref &&
          typeof node.ref === 'object' &&
          typeof node.ref.type === 'string' &&
          typeof node.ref.id === 'string'
        ) {
          if (
            hasEffectiveRowPolicy(getRowPolicyForType(profile, node.ref.type)) ||
            !isObjectAllowed(node.ref.type)
          ) {
            const visible = await isRefVisibleByRowPolicy(node.ref, node);
            if (!visible) return { denied: false, dropped: true, value: undefined };
          }
        }
        if (
          node.projectRef &&
          typeof node.projectRef === 'object' &&
          node.projectRef.type === 'Project' &&
          typeof node.projectRef.id === 'string' &&
          profile.rowPolicies?.Project &&
          dbReader
        ) {
          const visible = await isRefVisibleByRowPolicy(node.projectRef, {});
          if (!visible) return { denied: false, dropped: true, value: undefined };
        }
      }

      // 3. Graph response `{ nodes, edges }`
      if (Array.isArray(node.nodes) && Array.isArray(node.edges)) {
        const nodesRes = await sanitizeNode(node.nodes, false);
        const nodes = nodesRes.value;
        const allowedKeys = new Set(
          nodes
            .map(n => {
              const r = extractObjectRecord(n);
              return r ? `${r.type}:${r.id}` : null;
            })
            .filter(Boolean),
        );
        const edges = node.edges.filter(
          e =>
            allowedKeys.has(`${e.from?.type}:${e.from?.id}`) &&
            allowedKeys.has(`${e.to?.type}:${e.to?.id}`) &&
            (isLinkAllowed(e.type) || isLinkAllowed(e.name)),
        );
        const next = { ...node, nodes, edges };
        return { denied: false, dropped: false, value: next };
      }

      // 4. Generic plain object recursion (including scenario diff `before`/`after` redaction)
      const diffRefType =
        node.ref && typeof node.ref === 'object' && typeof node.ref.type === 'string'
          ? node.ref.type
          : null;
      const next = {};
      let itemsDroppedCount = 0;
      for (const [k, v] of Object.entries(node)) {
        if (diffRefType && (k === 'before' || k === 'after') && v && typeof v === 'object' && !Array.isArray(v)) {
          const redacted = redactPropertiesMap(diffRefType, v);
          const child = await sanitizeNode(redacted, false);
          next[k] = child.dropped || child.denied ? null : child.value;
          continue;
        }
        const child = await sanitizeNode(v, false);
        if (k === 'items' && typeof child.droppedCount === 'number') {
          itemsDroppedCount = child.droppedCount;
        }
        next[k] = child.dropped || child.denied ? null : child.value;
      }
      if (itemsDroppedCount > 0 && Array.isArray(next.items)) {
        if (typeof next.total === 'number') {
          next.total = Math.max(0, next.total - itemsDroppedCount);
        }
        if (typeof next.count === 'number') {
          next.count = next.items.length;
        }
        if (typeof next.blockedCount === 'number') {
          next.blockedCount = next.items.filter(i => i?.isBlocked).length;
        }
        if (typeof next.dueSoonCount === 'number') {
          next.dueSoonCount = next.items.filter(i => i?.isDueSoon).length;
        }
      }
      return { denied: false, dropped: false, value: next };
    };

    const sanitizePayload = async payload => sanitizeNode(payload, true);

    const filterMachineryProcesses = data => {
      if (!data || typeof data !== 'object' || !Array.isArray(data.items)) return data;
      return {
        ...data,
        items: data.items.filter(
          item => isObjectAllowed(item?.type) && isObjectAllowed(item?.objectType),
        ),
      };
    };

    const filterOntologyDocument = doc => {
      if (!doc || typeof doc !== 'object') return doc;
      const next = structuredClone(doc);
      if (Array.isArray(next.objectTypes)) {
        next.objectTypes = next.objectTypes.filter(t => isObjectAllowed(t.apiName));
      }
      if (Array.isArray(next.interfaceTypes) && !allowedObjects.has('*') && !allowedInterfaces.has('*')) {
        next.interfaceTypes = next.interfaceTypes.filter(i => allowedInterfaces.has(i.apiName));
      }
      const visibleObjects = new Set((next.objectTypes ?? []).map(t => t.apiName));
      if (Array.isArray(next.linkTypes)) {
        next.linkTypes = next.linkTypes.filter(
          l =>
            visibleObjects.has(l.from?.type) &&
            visibleObjects.has(l.to?.type) &&
            (isLinkAllowed(l.apiName) || isLinkAllowed(l.from?.name) || isLinkAllowed(l.to?.name)),
        );
      }
      if (Array.isArray(next.functionTypes)) {
        next.functionTypes = next.functionTypes.filter(f => !f.edits && isFunctionAllowed(f.apiName));
      }
      if (Array.isArray(next.actionTypes)) {
        next.actionTypes = next.actionTypes.filter(
          a => !isActionDenied(a.apiName) || !isActionDenied(a.apiName, { scenarioId: 'scenario' }),
        );
      }
      return next;
    };

    const filterDescribeResult = data => {
      if (!data || typeof data !== 'object') return data;
      // Full ontology document
      if (Array.isArray(data.objectTypes)) return filterOntologyDocument(data);
      // Compact ontologyIndex / discoverOntology result
      const next = structuredClone(data);
      if (Array.isArray(next.objects)) {
        next.objects = next.objects.filter(name => isObjectAllowed(typeof name === 'string' ? name : name?.apiName));
      }
      if (Array.isArray(next.interfaces) && !allowedObjects.has('*') && !allowedInterfaces.has('*')) {
        next.interfaces = next.interfaces.filter(name => allowedInterfaces.has(typeof name === 'string' ? name : name?.apiName));
      }
      if (Array.isArray(next.links)) {
        next.links = next.links.filter(name => isLinkAllowed(typeof name === 'string' ? name : name?.apiName));
      }
      if (Array.isArray(next.functions)) {
        next.functions = next.functions.filter(name => isFunctionAllowed(typeof name === 'string' ? name : name?.apiName));
      }
      if (Array.isArray(next.actions)) {
        next.actions = next.actions.filter(entry => {
          const name = typeof entry === 'string' ? entry : entry?.apiName;
          return !isActionDenied(name) || !isActionDenied(name, { scenarioId: 'scenario' });
        });
      }
      if (Array.isArray(next.matches)) {
        next.matches = next.matches.filter(item => {
          if (item.kind === 'object') return isObjectAllowed(item.apiName);
          if (item.kind === 'interface') return isQueryTargetAllowed(item.apiName);
          if (item.kind === 'link') return isLinkAllowed(item.apiName);
          if (item.kind === 'function') return isFunctionAllowed(item.apiName);
          if (item.kind === 'action') return !isActionDenied(item.apiName) || !isActionDenied(item.apiName, { scenarioId: 'scenario' });
          return true;
        });
      }
      return next;
    };

    const filterFunctionOutput = async (fnName, fnInput, data) => {
      if (!data || typeof data !== 'object') return data;
      const next = structuredClone(data);
      if (fnName === 'GetExecutiveOverview' && !allowsExecutiveOnly) {
        if (Array.isArray(next.activeProjectSummaries)) {
          next.activeProjectSummaries = next.activeProjectSummaries.filter(
            item => rowAllowedForProfile(profile, 'ProjectSummary', item.properties ?? item),
          );
          if (typeof next.activeProjectSummariesCount === 'number') {
            next.activeProjectSummariesCount = next.activeProjectSummaries.length;
          }
        } else if (typeof next.activeProjectSummariesCount === 'number' && dbReader) {
          const refMs = Date.parse(fnInput?.referenceTime ?? next.generatedAt ?? new Date().toISOString());
          const allSummaries = await dbReader.listRawObjectsByType(principal.owner, 'ProjectSummary');
          next.activeProjectSummariesCount = allSummaries.filter(row => {
            const p = row.properties;
            if (!p || p.status !== 'active') return false;
            if (p.expiresAt && Date.parse(p.expiresAt) <= refMs) return false;
            return rowAllowedForProfile(profile, 'ProjectSummary', p);
          }).length;
        }
      }
      const outcome = await sanitizePayload(next);
      return outcome.denied ? null : outcome.value;
    };

    const reqPath = normalizePath(req.path);

    // 0. Reject SSE / text/event-stream requests for restricted profiles
    const acceptHeader = String(req.headers.accept ?? '').toLowerCase();
    const wantsSse = acceptHeader.includes('text/event-stream');
    const wantsJson = acceptHeader.includes('application/json');
    if (wantsSse && (reqPath !== '/mcp' || !wantsJson)) {
      return denyHttp(`Policy role '${roleName}' is denied streaming (text/event-stream) responses`);
    }

    // 1. Default-deny HTTP endpoint allowlist + explicit denylist
    if (matchesEndpointList(deniedEndpoints, req.method, reqPath)) {
      return denyHttp(`Policy role '${roleName}' is denied endpoint '${req.method} ${reqPath}'`);
    }
    if (allowedEndpoints.length === 0 || !matchesEndpointList(allowedEndpoints, req.method, reqPath)) {
      return denyHttp(`Policy role '${roleName}' is not allowlisted for endpoint '${req.method} ${reqPath}'`);
    }

    // Prevent switching ontology away from pinned ontologyId (including duplicate/array query params & headers)
    // and prevent shared-owner cross-organization probing on restricted profiles.
    for (const headerName of ['x-foundry-ontology', 'x-ontology', 'x-mdn-ontology', 'x-eigos-ontology']) {
      const headerVal = req.headers?.[headerName];
      if (headerVal !== undefined && (typeof headerVal !== 'string' || (headerVal !== '' && headerVal !== ontologyId))) {
        return denyHttp(`Policy role '${roleName}' is denied ontology header '${headerName}'`);
      }
    }
    for (const qKey of ['ontology', '_ontology']) {
      const qVal = req.query?.[qKey];
      if (qVal !== undefined && (typeof qVal !== 'string' || qVal !== ontologyId)) {
        return denyHttp(`Policy role '${roleName}' is denied ontology '${String(qVal)}'`);
      }
    }
    for (const headerName of [
      'x-foundry-organization',
      'x-organization',
      'x-mdn-organization',
      'x-eigos-organization',
      'x-foundry-organization-id',
      'x-organization-id',
    ]) {
      const headerVal = req.headers?.[headerName];
      if (headerVal !== undefined && (typeof headerVal !== 'string' || headerVal !== '')) {
        return denyHttp(`Policy role '${roleName}' is denied organization header '${headerName}'`);
      }
    }
    for (const qKey of ['organization', '_organization', 'organizationId', '_organizationId']) {
      const qVal = req.query?.[qKey];
      if (qVal !== undefined) {
        return denyHttp(`Policy role '${roleName}' is denied organization '${String(qVal)}'`);
      }
    }
    if (reqPath !== '/mcp' && req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
      for (const bKey of ['ontology', '_ontology']) {
        const bVal = req.body[bKey];
        if (bVal !== undefined && (typeof bVal !== 'string' || bVal !== ontologyId)) {
          return denyHttp(`Policy role '${roleName}' is denied ontology '${String(bVal)}'`);
        }
      }
      for (const bKey of ['organization', '_organization', 'organizationId', '_organizationId']) {
        const bVal = req.body[bKey];
        if (bVal !== undefined) {
          return denyHttp(`Policy role '${roleName}' is denied organization '${String(bVal)}'`);
        }
      }
    }

    // 1b. GET /ontology/watermarks -> pass through without response wrapping so ETag / 304 Not Modified are preserved
    if (req.method === 'GET' && reqPath === '/ontology/watermarks') {
      return next();
    }

    // 2. GET /ontology -> filter returned Ontology document to role's minimal subset
    if (req.method === 'GET' && reqPath === '/ontology') {
      wrapPolicyResponse(res, {
        roleName,
        transformFn: async (_status, body) => ({ body: filterOntologyDocument(body) }),
      });
      return next();
    }

    // 3. POST /ontology/query -> enforce Object/Interface/Link allowlist, oracle block, generic sanitizer
    if (req.method === 'POST' && reqPath === '/ontology/query') {
      const err = await validateAndHardenQuery(req.body?.query);
      if (err) return denyHttp(err);
      wrapPolicyResponse(res, {
        roleName,
        transformFn: async (_status, body) => {
          const outcome = await sanitizePayload(body);
          if (outcome.denied) {
            return { status: 403, body: { error: outcome.message, policyRole: roleName } };
          }
          return { body: outcome.value };
        },
      });
      return next();
    }

    const evaluateActionCallPolicy = async (callPayload, { isValidate = false } = {}) => {
      const resolvedCall = resolveActionCallAgainstModel(model, callPayload);
      if (!resolvedCall.ok) {
        return {
          error: `Policy role '${roleName}' is denied interface action invocation: ${resolvedCall.error}`,
          deniedAction: resolvedCall.deniedAction ?? null,
        };
      }
      if (resolvedCall.isInterface) {
        if (!allowedInterfaces.has('*') && !allowedInterfaces.has(resolvedCall.ifaceName)) {
          return {
            error: `Policy role '${roleName}' is denied interface '${resolvedCall.ifaceName}'`,
            deniedAction: resolvedCall.actionName,
          };
        }
        if (!isObjectAllowed(resolvedCall.implType)) {
          return {
            error: `Policy role '${roleName}' is denied object type '${resolvedCall.implType}'`,
            deniedAction: resolvedCall.actionName,
          };
        }
        if (resolvedCall.targetObject) {
          const srcErr = await checkSourceRowAccess(resolvedCall.targetObject);
          if (srcErr) {
            return { error: srcErr, deniedAction: resolvedCall.actionName };
          }
        }
      }
      const actionName = resolvedCall.actionName;
      const scenarioId = callPayload?.scenarioId;
      if (isActionDenied(actionName, { scenarioId })) {
        return {
          error: `Policy role '${roleName}' is denied ${isValidate ? 'validating ' : ''}action '${actionName ?? '<unspecified>'}'`,
          deniedAction: actionName ?? null,
        };
      }
      if (!isValidate) {
        const scenarioSubmitErr = checkScenarioSubmitPolicy(actionName, resolvedCall.mappedInput);
        if (scenarioSubmitErr) {
          return { error: scenarioSubmitErr, deniedAction: actionName };
        }
      }
      if (resolvedCall.normalizedInterface) {
        callPayload.interface = resolvedCall.normalizedInterface;
        delete callPayload.action;
        delete callPayload.object;
        delete callPayload.implementation;
      }
      return null;
    };

    // 4. POST /ontology/actions -> enforce live vs scenario action allowlist, mapped interface-action resolution, review policy
    if (req.method === 'POST' && reqPath === '/ontology/actions') {
      const actionPolicyErr = await evaluateActionCallPolicy(req.body, { isValidate: false });
      if (actionPolicyErr) {
        return denyHttp(actionPolicyErr.error, { deniedAction: actionPolicyErr.deniedAction });
      }
      wrapPolicyResponse(res, {
        roleName,
        transformFn: async (_status, body) => {
          const outcome = await sanitizePayload(body);
          if (outcome.denied) {
            return { status: 403, body: { error: outcome.message, policyRole: roleName } };
          }
          return { body: outcome.value };
        },
      });
      return next();
    }

    // 5. POST /ontology/functions -> enforce default-deny Function allowlist + generic sanitizer
    if (req.method === 'POST' && reqPath === '/ontology/functions') {
      const fnName = req.body?.function;
      if (!isFunctionAllowed(fnName)) {
        return denyHttp(`Policy role '${roleName}' is denied function '${fnName ?? '<unspecified>'}'`);
      }
      wrapPolicyResponse(res, {
        roleName,
        transformFn: async (_status, body) => {
          const filtered = await filterFunctionOutput(fnName, req.body?.input, body);
          if (filtered === null) {
            return { status: 403, body: { error: 'Object policy denied access', policyRole: roleName } };
          }
          return { body: filtered };
        },
      });
      return next();
    }

    // 6. POST /ontology/services/:operation -> default-deny service allowlist + operation checks + generic sanitizer
    if (req.method === 'POST' && reqPath.startsWith('/ontology/services/')) {
      const operation = reqPath.slice('/ontology/services/'.length);
      if (!isServiceAllowed(operation)) {
        return denyHttp(`Policy role '${roleName}' is denied service '${operation}'`);
      }
      if (operation === 'validate_action') {
        const validateErr = await evaluateActionCallPolicy(req.body, { isValidate: true });
        if (validateErr) {
          return denyHttp(validateErr.error, { deniedAction: validateErr.deniedAction });
        }
      } else if (operation === 'read_object') {
        if (!isObjectAllowed(req.body?.object?.type)) {
          return denyHttp(`Policy role '${roleName}' is denied object type '${req.body?.object?.type ?? '<unspecified>'}'`);
        }
      } else if (operation === 'follow_links') {
        if (!isObjectAllowed(req.body?.object?.type)) {
          return denyHttp(`Policy role '${roleName}' is denied object type '${req.body?.object?.type ?? '<unspecified>'}'`);
        }
        if (!isLinkAllowed(req.body?.link)) {
          return denyHttp(`Policy role '${roleName}' is denied link '${req.body?.link ?? '<unspecified>'}'`);
        }
        const srcErr = await checkSourceRowAccess(req.body?.object);
        if (srcErr) return denyHttp(srcErr);
      } else if (operation === 'explore_graph') {
        if (!isObjectAllowed(req.body?.object?.type)) {
          return denyHttp(`Policy role '${roleName}' is denied object type '${req.body?.object?.type ?? '<unspecified>'}'`);
        }
        const srcErr = await checkSourceRowAccess(req.body?.object);
        if (srcErr) return denyHttp(srcErr);
      } else if (operation === 'evaluate_set') {
        if (req.body?.view && !isQueryTargetAllowed(req.body.view)) {
          return denyHttp(`Policy role '${roleName}' is denied view '${req.body.view}'`);
        }
        const { error: setErr } = await validateAndHardenSetExpression(req.body?.set);
        if (setErr) return denyHttp(setErr);
      } else if (operation === 'aggregate_set') {
        if (req.body?.view && !isQueryTargetAllowed(req.body.view)) {
          return denyHttp(`Policy role '${roleName}' is denied view '${req.body.view}'`);
        }
        const stats = createSetStats();
        const { error: setErr } = await validateAndHardenSetExpression(req.body?.set, stats);
        if (setErr) return denyHttp(setErr);
        const aggErr = checkAggregatePolicy(req.body, stats);
        if (aggErr) return denyHttp(aggErr);
      } else if (operation === 'invite_scenario_reviewers') {
        if (Array.isArray(req.body?.reviewers) && req.body.reviewers.includes(principal.owner)) {
          return denyHttp(`Policy role '${roleName}' cannot invite itself as scenario reviewer`);
        }
      }

      wrapPolicyResponse(res, {
        roleName,
        transformFn: async (_status, body) => {
          const pre = operation === 'machinery_processes' ? filterMachineryProcesses(body) : body;
          const outcome = await sanitizePayload(pre);
          if (outcome.denied) {
            return {
              status: 403,
              body: { error: outcome.message, policyRole: roleName },
            };
          }
          return { body: outcome.value };
        },
      });
      return next();
    }

    // 7. POST /mcp -> default-deny MCP tool allowlist + batch hardening + generic sanitizer (structuredContent & content[].text)
    if (req.method === 'POST' && reqPath === '/mcp') {
      const evaluateRpc = async rpc => {
        if (!rpc || typeof rpc !== 'object' || rpc.method !== 'tools/call') return null;
        const toolName = rpc.params?.name;
        const toolArgs = rpc.params?.arguments ?? {};
        if (!isToolAllowed(toolName)) {
          return buildMcpDenyPayload(rpc.id, `Policy role '${roleName}' is denied MCP tool '${toolName ?? '<unspecified>'}'`);
        }
        if (
          (toolArgs._ontology !== undefined && (typeof toolArgs._ontology !== 'string' || toolArgs._ontology !== ontologyId)) ||
          (toolArgs.ontology !== undefined && (typeof toolArgs.ontology !== 'string' || toolArgs.ontology !== ontologyId)) ||
          toolArgs._organization !== undefined ||
          toolArgs.organization !== undefined ||
          toolArgs._organizationId !== undefined ||
          toolArgs.organizationId !== undefined
        ) {
          return buildMcpDenyPayload(
            rpc.id,
            `Policy role '${roleName}' is denied ontology or organization override '${String(
              toolArgs._ontology ??
                toolArgs.ontology ??
                toolArgs._organization ??
                toolArgs.organization ??
                toolArgs._organizationId ??
                toolArgs.organizationId,
            )}'`,
          );
        }
        if (toolName === 'apply_ontology_action' || toolName === 'ontology_validate_action') {
          const isValidate = toolName === 'ontology_validate_action';
          const actionPolicyErr = await evaluateActionCallPolicy(toolArgs, { isValidate });
          if (actionPolicyErr) {
            return buildMcpDenyPayload(rpc.id, actionPolicyErr.error, {
              deniedAction: actionPolicyErr.deniedAction,
            });
          }
        } else if (toolName === 'evaluate_ontology' || toolName === 'stream_ontology_function') {
          const fnName = toolArgs.function;
          if (!isFunctionAllowed(fnName)) {
            return buildMcpDenyPayload(rpc.id, `Policy role '${roleName}' is denied function '${fnName ?? '<unspecified>'}'`);
          }
        } else if (toolName === 'query_ontology') {
          const err = await validateAndHardenQuery(toolArgs.query);
          if (err) return buildMcpDenyPayload(rpc.id, err);
        } else if (toolName === 'ontology_read_object') {
          if (!isObjectAllowed(toolArgs.object?.type)) {
            return buildMcpDenyPayload(
              rpc.id,
              `Policy role '${roleName}' is denied object type '${toolArgs.object?.type ?? '<unspecified>'}'`,
            );
          }
        } else if (toolName === 'ontology_follow_links') {
          if (!isObjectAllowed(toolArgs.object?.type)) {
            return buildMcpDenyPayload(
              rpc.id,
              `Policy role '${roleName}' is denied object type '${toolArgs.object?.type ?? '<unspecified>'}'`,
            );
          }
          if (!isLinkAllowed(toolArgs.link)) {
            return buildMcpDenyPayload(
              rpc.id,
              `Policy role '${roleName}' is denied link '${toolArgs.link ?? '<unspecified>'}'`,
            );
          }
          const srcErr = await checkSourceRowAccess(toolArgs.object);
          if (srcErr) return buildMcpDenyPayload(rpc.id, srcErr);
        } else if (toolName === 'ontology_explore_graph') {
          if (!isObjectAllowed(toolArgs.object?.type)) {
            return buildMcpDenyPayload(
              rpc.id,
              `Policy role '${roleName}' is denied object type '${toolArgs.object?.type ?? '<unspecified>'}'`,
            );
          }
          const srcErr = await checkSourceRowAccess(toolArgs.object);
          if (srcErr) return buildMcpDenyPayload(rpc.id, srcErr);
        } else if (toolName === 'ontology_evaluate_set') {
          if (toolArgs.view && !isQueryTargetAllowed(toolArgs.view)) {
            return buildMcpDenyPayload(rpc.id, `Policy role '${roleName}' is denied view '${toolArgs.view}'`);
          }
          const { error: setErr } = await validateAndHardenSetExpression(toolArgs.set);
          if (setErr) return buildMcpDenyPayload(rpc.id, setErr);
        } else if (toolName === 'ontology_aggregate_set') {
          if (toolArgs.view && !isQueryTargetAllowed(toolArgs.view)) {
            return buildMcpDenyPayload(rpc.id, `Policy role '${roleName}' is denied view '${toolArgs.view}'`);
          }
          const stats = createSetStats();
          const { error: setErr } = await validateAndHardenSetExpression(toolArgs.set, stats);
          if (setErr) return buildMcpDenyPayload(rpc.id, setErr);
          const aggErr = checkAggregatePolicy(toolArgs, stats);
          if (aggErr) return buildMcpDenyPayload(rpc.id, aggErr);
        } else if (toolName === 'ontology_invite_scenario_reviewers') {
          if (Array.isArray(toolArgs.reviewers) && toolArgs.reviewers.includes(principal.owner)) {
            return buildMcpDenyPayload(rpc.id, `Policy role '${roleName}' cannot invite itself as scenario reviewer`);
          }
        }
        return null;
      };

      const rpcRequests = Array.isArray(req.body) ? req.body : [req.body];
      if (Array.isArray(req.body)) {
        const denials = await Promise.all(req.body.map(entry => evaluateRpc(entry)));
        const firstDenied = denials.find(Boolean);
        if (firstDenied) {
          res.status(200).json(
            req.body.map((entry, idx) =>
              denials[idx] ??
              buildMcpDenyPayload(
                entry?.id,
                `Batch rejected because another JSON-RPC call violated policy for role '${roleName}'`,
              ),
            ),
          );
          return;
        }
      } else {
        const denied = await evaluateRpc(req.body);
        if (denied) {
          res.status(200).json(denied);
          return;
        }
      }

      const rpcById = new Map();
      for (const rpc of rpcRequests) {
        if (rpc && typeof rpc === 'object' && rpc.id !== undefined) {
          rpcById.set(rpc.id, rpc);
        }
      }

      const sanitizeMcpToolPayload = async (toolName, toolArgs, payload) => {
        if (toolName === 'describe_ontology') {
          return { denied: false, value: filterDescribeResult(payload) };
        }
        if (toolName === 'evaluate_ontology') {
          const filtered = await filterFunctionOutput(toolArgs.function, toolArgs.input, payload);
          if (filtered === null) return { denied: true, message: 'Object policy denied access' };
          return { denied: false, value: filtered };
        }
        const pre = toolName === 'ontology_machinery_processes' ? filterMachineryProcesses(payload) : payload;
        return sanitizePayload(pre);
      };

      const transformSingleMcpResponse = async rpcRes => {
        if (!rpcRes || typeof rpcRes !== 'object' || !rpcRes.result) return rpcRes;
        const rpcReq = rpcById.get(rpcRes.id) ?? (rpcRequests.length === 1 ? rpcRequests[0] : null);
        if (!rpcReq) return rpcRes;

        if (rpcReq.method === 'tools/list' && Array.isArray(rpcRes.result.tools)) {
          return {
            ...rpcRes,
            result: {
              ...rpcRes.result,
              tools: rpcRes.result.tools.filter(tool => isToolAllowed(tool.name)),
            },
          };
        }

        if (rpcReq.method !== 'tools/call' || rpcRes.result.isError) return rpcRes;

        const toolName = rpcReq.params?.name;
        const toolArgs = rpcReq.params?.arguments ?? {};
        const nextResult = { ...rpcRes.result };

        // Sanitize structuredContent if present
        if (nextResult.structuredContent !== undefined) {
          const scOutcome = await sanitizeMcpToolPayload(toolName, toolArgs, nextResult.structuredContent);
          if (scOutcome.denied) {
            return buildMcpDenyPayload(rpcRes.id, scOutcome.message);
          }
          nextResult.structuredContent = scOutcome.value;
        }

        // Sanitize EVERY JSON payload inside content[].text
        if (Array.isArray(nextResult.content)) {
          const nextContent = [];
          for (const item of nextResult.content) {
            if (item?.type === 'text' && typeof item.text === 'string') {
              let parsed;
              try {
                parsed = JSON.parse(item.text);
              } catch {
                if (hasDataRestrictions) {
                  return buildMcpDenyPayload(
                    rpcRes.id,
                    `Policy role '${roleName}' rejected non-JSON MCP tool output from '${toolName}'`,
                  );
                }
                nextContent.push(item);
                continue;
              }
              const outcome = await sanitizeMcpToolPayload(toolName, toolArgs, parsed);
              if (outcome.denied) {
                return buildMcpDenyPayload(rpcRes.id, outcome.message);
              }
              nextContent.push({ ...item, text: JSON.stringify(outcome.value) });
            } else {
              nextContent.push(item);
            }
          }
          nextResult.content = nextContent;
        }

        return { ...rpcRes, result: nextResult };
      };

      wrapPolicyResponse(res, {
        roleName,
        transformFn: async (_status, body) => {
          if (Array.isArray(body)) {
            const filtered = await Promise.all(body.map(item => transformSingleMcpResponse(item)));
            return { body: filtered };
          }
          return { body: await transformSingleMcpResponse(body) };
        },
      });
      return next();
    }

    // 8. Any other allowed HTTP endpoint (e.g. /health, /identity, /ontology/scenarios*) -> generic sanitizer + non-JSON rejection
    wrapPolicyResponse(res, {
      roleName,
      transformFn: async (_status, body) => {
        const outcome = await sanitizePayload(body);
        if (outcome.denied) {
          return { status: 403, body: { error: outcome.message, policyRole: roleName } };
        }
        return { body: outcome.value };
      },
    });
    return next();
  };
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

function normalizeExtraOrg(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.startsWith('org:') ? trimmed.slice(4) : trimmed;
}

export function resolveExpectedRuntimeId(db, ontologyId, resolveRuntimeIdFn = null) {
  if (typeof db?.runtimeIdForOntology === 'function') {
    const scoped = db.runtimeIdForOntology(ontologyId);
    if (typeof scoped === 'string' && scoped.length > 0) return scoped;
  }
  if (typeof resolveRuntimeIdFn === 'function') {
    const scoped = resolveRuntimeIdFn(db, ontologyId);
    if (typeof scoped === 'string' && scoped.length > 0) return scoped;
  }
  if (typeof db?.runtimeIdFor === 'function') {
    const scoped = db.runtimeIdFor(ontologyId);
    if (typeof scoped === 'string' && scoped.length > 0) return scoped;
  }
  if (db?.ontologyRuntimeIds instanceof Map && db.ontologyRuntimeIds.has(ontologyId)) {
    const scoped = db.ontologyRuntimeIds.get(ontologyId);
    if (typeof scoped === 'string' && scoped.length > 0) return scoped;
  }
  if (
    db?.ontologyRuntimeIds &&
    typeof db.ontologyRuntimeIds === 'object' &&
    !(db.ontologyRuntimeIds instanceof Map) &&
    typeof db.ontologyRuntimeIds[ontologyId] === 'string' &&
    db.ontologyRuntimeIds[ontologyId].length > 0
  ) {
    return db.ontologyRuntimeIds[ontologyId];
  }
  return db.runtimeId;
}

export function buildHostOntologyRuntimeIds(installation, coreDigest, computeOntologyRuntimeId = null) {
  const details = installation?.extraSolutionDetails;
  if (!coreDigest || !Array.isArray(details) || details.length === 0) return undefined;
  const map = {};
  const primaryId = installation?.model?.document?.id;
  if (primaryId) {
    if (typeof installation.runtimeId === 'function') {
      map[primaryId] = installation.runtimeId(coreDigest);
    } else if (typeof computeOntologyRuntimeId === 'function') {
      map[primaryId] = computeOntologyRuntimeId(coreDigest, null);
    }
  }
  for (const detail of details) {
    let rt = null;
    if (typeof detail?.installation?.runtimeId === 'function') {
      rt = detail.installation.runtimeId(coreDigest);
    } else if (typeof computeOntologyRuntimeId === 'function') {
      rt = computeOntologyRuntimeId(coreDigest, detail?.sha256 ?? null);
    }
    if (rt) {
      map[detail.ontology] = rt;
    }
  }
  return Object.keys(map).length > 0 ? map : undefined;
}

export function buildOpenInstallationOptions(installation, coreDigest, computeOntologyRuntimeId = null) {
  const details = installation?.extraSolutionDetails;
  if (!Array.isArray(details) || details.length === 0) return undefined;
  const extraInstallations = details.map(d => d.installation).filter(Boolean);
  const ontologyRuntimeIds = buildHostOntologyRuntimeIds(installation, coreDigest, computeOntologyRuntimeId);
  return {
    extraInstallations,
    ...(ontologyRuntimeIds ? { ontologyRuntimeIds } : {}),
  };
}

function isComputeAllowLocalHttpEnabled(env = process.env) {
  const raw = env?.MDN_COMPUTE_ALLOW_LOCAL_HTTP;
  if (typeof raw !== 'string') return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === '1' || normalized === 'true';
}

// Foundry 0.20.2 shares the transform deadline across all chunks of a step.
// Allow the full company intake to finish within the 240s client request budget.
const COMPANY_TRANSFORM_TIMEOUT_MS = 180_000;

/**
 * Build HostAppOptions passed to Foundry's `createHostApp(...)`.
 *
 * Strictly fail-closed by default: `dataConnections.allowLocalHttp` is NEVER
 * enabled unless `env.MDN_COMPUTE_ALLOW_LOCAL_HTTP` is explicitly `"1"` or
 * `"true"` (case-insensitive). When enabled, existing DataConnection options
 * (snapshotStorageRoot, allowedInputRoots, secrets) are resolved via
 * `configuredDataConnectionOptions(...)` and preserved alongside
 * `allowLocalHttp: true`.
 */
export function buildGatewayHostAppOptions({
  ontologyId = null,
  hostOntologyRuntimeIds = null,
  db = null,
  env = process.env,
  config = {},
  configuredDataConnectionOptions = null,
  workflowLlmDriver = null,
} = {}) {
  const options = {};
  if (hostOntologyRuntimeIds && typeof db?.runtimeIdForOntology === 'function') {
    options.ontologyRuntimeIds = hostOntologyRuntimeIds;
  }
  if (workflowLlmDriver) {
    options.workflowLlmDriver = workflowLlmDriver;
  }

  // 仅为同机部署的公司桥接预留繁忙时的响应时间，连接与鉴权仍由 Foundry 解析。
  if (ontologyId === 'MDNCompany' && typeof env?.FOUNDRY_AIFDE_URL === 'string') {
    const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/?$/.exec(env.FOUNDRY_AIFDE_URL)?.[1];
    if (port && Number(port) <= 65535) {
      options.aiFde = { timeoutMs: 45_000, statusTimeoutMs: 12_000 };
    }
  }

  const allowLocalHttp = isComputeAllowLocalHttpEnabled(env);
  const companyPipeline = ontologyId === 'MDNCompany' && config?.EIGOS_PIPELINE_SNAPSHOT_DIR;
  if (allowLocalHttp || companyPipeline) {
    const effectiveEnv = env ?? {};
    const effectiveConfig = config ?? {};
    const snapshotDir = effectiveConfig.EIGOS_PIPELINE_SNAPSHOT_DIR;
    const inputRoots = effectiveConfig.EIGOS_PIPELINE_INPUT_ROOTS;
    const secretsFile =
      effectiveEnv.FOUNDRY_COMPONENT_SOURCE_SECRETS_FILE ??
      effectiveEnv.MDN_FOUNDRY_COMPONENT_SOURCE_SECRETS_FILE ??
      effectiveEnv.EIGOS_COMPONENT_SOURCE_SECRETS_FILE;
    const secretsKeyFile =
      effectiveEnv.FOUNDRY_COMPONENT_SOURCE_SECRETS_KEY_FILE ??
      effectiveEnv.MDN_FOUNDRY_COMPONENT_SOURCE_SECRETS_KEY_FILE ??
      effectiveEnv.EIGOS_COMPONENT_SOURCE_SECRETS_KEY_FILE;
    const baseConn =
      typeof configuredDataConnectionOptions === 'function'
        ? configuredDataConnectionOptions({
            FOUNDRY_PIPELINE_SNAPSHOT_DIR: snapshotDir,
            FOUNDRY_PIPELINE_INPUT_ROOTS: inputRoots,
            FOUNDRY_COMPONENT_SOURCE_SECRETS_FILE: secretsFile,
            FOUNDRY_COMPONENT_SOURCE_SECRETS_KEY_FILE: secretsKeyFile,
            // Preserve compatibility with committed engine builds predating foundryEnv()
            EIGOS_PIPELINE_SNAPSHOT_DIR: snapshotDir,
            EIGOS_PIPELINE_INPUT_ROOTS: inputRoots,
            EIGOS_COMPONENT_SOURCE_SECRETS_FILE: secretsFile,
            EIGOS_COMPONENT_SOURCE_SECRETS_KEY_FILE: secretsKeyFile,
          })
        : undefined;
    if (companyPipeline && baseConn?.snapshotStorageRoot) {
      options.dataConnections = { ...baseConn, wasmRowTransformTimeoutMs: COMPANY_TRANSFORM_TIMEOUT_MS, allowLocalHttp };
    } else if (allowLocalHttp) {
      options.dataConnections = { ...baseConn, allowLocalHttp: true };
    }
  }

  return Object.keys(options).length > 0 ? options : undefined;
}

/**
 * Forward-compatible per-ontology runtimeId registration matching MDN-Foundry PR #74:
 * registers per-ontology runtimeIds on Foundry's Database handle ONLY when the engine
 * exposes `db.runtimeIdForOntology` (or legacy `db.runtimeIdFor`), keeping legacy
 * Foundry 0.17/0.18 `db.runtimeId`-only hosts strictly untouched.
 */
export function applyPerOntologyRuntimeIds(db, installation, coreDigest, computeOntologyRuntimeId = null) {
  const supportsPerOntology =
    typeof db?.runtimeIdForOntology === 'function' || typeof db?.runtimeIdFor === 'function';
  if (!db || !supportsPerOntology || !coreDigest) return false;
  const details = installation?.extraSolutionDetails;
  if (!Array.isArray(details) || details.length === 0) return false;

  const map = buildHostOntologyRuntimeIds(installation, coreDigest, computeOntologyRuntimeId);
  if (!map) return false;

  if (typeof db.registerOntologyRuntimeIds === 'function') {
    db.registerOntologyRuntimeIds(map);
    return true;
  }

  let applied = false;
  for (const [ontId, perOntRuntimeId] of Object.entries(map)) {
    if (typeof db.setOntologyRuntimeId === 'function') {
      db.setOntologyRuntimeId(ontId, perOntRuntimeId);
      applied = true;
    } else if (typeof db.setOntologyImplementationDigest === 'function') {
      const detail = details.find(d => d.ontology === ontId);
      if (detail) {
        db.setOntologyImplementationDigest(ontId, detail.sha256 ?? null, coreDigest);
        applied = true;
      }
    } else if (typeof db.registerOntologyRuntimeId === 'function') {
      db.registerOntologyRuntimeId(ontId, perOntRuntimeId);
      applied = true;
    } else if (db.ontologyRuntimeIds instanceof Map) {
      db.ontologyRuntimeIds.set(ontId, perOntRuntimeId);
      applied = true;
    }
  }
  return applied;
}

export function resolveExtraParityMode(env = process.env, { cliMode = null, strictFlag = false } = {}) {
  if (cliMode === 'verify') return 'strict';
  const recovery =
    env?.MDN_RECOVERY_MODE === 'true' ||
    env?.MDN_RECOVERY_MODE === '1' ||
    env?.MDN_ALLOW_EXTRA_DRIFT === 'true' ||
    env?.MDN_ALLOW_EXTRA_DRIFT === '1';
  if (recovery) return 'warn';
  if (strictFlag) return 'strict';
  const configured = env?.MDN_EXTRA_SOLUTIONS_PARITY_MODE?.trim().toLowerCase();
  if (configured === 'strict') return 'strict';
  if (configured === 'warn' || configured === 'degraded') return 'warn';
  if (env?.MDN_STRICT_EXTRA_PARITY === 'true' || env?.MDN_STRICT_EXTRA_PARITY === '1') {
    return 'strict';
  }
  return 'warn';
}

function findOrgForOntologyInMatrix(matrix, ontologyId) {
  if (!matrix?.profiles || typeof matrix.profiles !== 'object') return null;
  for (const profile of Object.values(matrix.profiles)) {
    if (
      profile?.nativeRbacScope?.ontology === ontologyId &&
      typeof profile.nativeRbacScope.organization === 'string' &&
      profile.nativeRbacScope.organization.trim()
    ) {
      return normalizeExtraOrg(profile.nativeRbacScope.organization);
    }
  }
  return null;
}

async function resolveExtraSolutionOrg(db, detail, matrix, orgCache) {
  if (detail.org) return detail.org;
  if (orgCache?.has(detail.ontology)) return orgCache.get(detail.ontology);
  let org = findOrgForOntologyInMatrix(matrix, detail.ontology);
  if (!org && typeof db?.query === 'function' && db?.schema) {
    try {
      const res = await db.query(
        `SELECT owner FROM ${db.schema}.candidate_bundles WHERE ontology = $1 AND state <> 'superseded' ORDER BY sequence DESC LIMIT 1`,
        [detail.ontology],
      );
      const owner = res?.rows?.[0]?.owner;
      if (typeof owner === 'string' && owner.startsWith('org:')) {
        org = owner.slice(4);
      }
    } catch {
      // Ignore optional lookup failures on minimal schemas or mocks
    }
  }
  if (orgCache) orgCache.set(detail.ontology, org ?? null);
  return org ?? null;
}

function checkExtraBindingsCompatible(extraMetadata, activeModel, capabilities) {
  if (typeof extraMetadata?.isContractCompatible === 'function') {
    return Boolean(extraMetadata.isContractCompatible(activeModel, capabilities));
  }
  if (typeof extraMetadata?.checkBindings === 'function') {
    try {
      extraMetadata.checkBindings(activeModel, capabilities, { allowCompatibleRuntime: true });
      return true;
    } catch {
      return false;
    }
  }
  return true;
}

export async function checkExtraSolutionsParity({
  installation,
  db,
  createMetadata,
  capabilities,
  matrix = null,
  orgCache = null,
  metadataCache = null,
  resolveRuntimeId = null,
}) {
  const details = Array.isArray(installation?.extraSolutionDetails) ? installation.extraSolutionDetails : [];
  if (details.length === 0) {
    return {
      ok: true,
      count: 0,
      driftedCount: 0,
      driftedOntologies: [],
      entries: [],
    };
  }

  const entries = [];
  for (const detail of details) {
    const org = await resolveExtraSolutionOrg(db, detail, matrix, orgCache);
    const expectedRuntimeId = resolveExpectedRuntimeId(db, detail.ontology, resolveRuntimeId);
    let extraMetadata = metadataCache?.get(detail.ontology);
    if (!extraMetadata) {
      extraMetadata = createMetadata(db, detail.ontology);
      if (metadataCache && extraMetadata) {
        metadataCache.set(detail.ontology, extraMetadata);
      }
    }
    let active = null;
    let loadError = null;
    try {
      active = await extraMetadata.active();
    } catch (error) {
      loadError = error instanceof Error ? error.message : String(error);
    }

    if (!active) {
      entries.push({
        org,
        ontology: detail.ontology,
        activeReleaseId: null,
        expectedRuntimeId,
        activeRuntimeId: null,
        runtimeIdMatch: false,
        definitionMatch: false,
        bindingsMatch: false,
        actionReady: false,
        reason: loadError ? `Active release unavailable: ${loadError}` : 'Active release not published',
      });
      continue;
    }

    const runtimeIdMatch = active.runtimeId === expectedRuntimeId;
    const definitionMatch = !detail.definitionDigest || active.digest === detail.definitionDigest;
    const bindingsMatch = checkExtraBindingsCompatible(extraMetadata, active, capabilities);
    const actionReady = Boolean(runtimeIdMatch && bindingsMatch);
    let reason = null;
    if (!runtimeIdMatch) {
      reason =
        'runtimeId mismatch (actions will fail with 409 Historical Actions are read-only; run engine-publish.mjs rebind-extras)';
    } else if (!bindingsMatch) {
      reason = 'bindings contract mismatch for co-hosted ontology';
    } else if (!definitionMatch) {
      reason = 'active release definitionDigest differs from pinned extra solution manifest';
    }

    entries.push({
      org,
      ontology: detail.ontology,
      activeReleaseId: active.release,
      expectedRuntimeId,
      activeRuntimeId: active.runtimeId,
      runtimeIdMatch,
      definitionMatch,
      bindingsMatch,
      actionReady,
      ...(reason ? { reason } : {}),
    });
  }

  const drifted = entries.filter(entry => !entry.runtimeIdMatch || !entry.actionReady);
  return {
    ok: drifted.length === 0,
    count: entries.length,
    driftedCount: drifted.length,
    driftedOntologies: drifted.map(entry => entry.ontology),
    entries,
  };
}

export async function verifyInstallationWithExtras({
  installation,
  metadata,
  capabilities,
  db,
  createMetadata,
  checkInstallation,
  matrix = null,
  parityMode = 'warn',
  role = 'gateway',
  logger = console,
  resolveRuntimeId = null,
}) {
  await checkInstallation(installation, metadata, capabilities);
  const parity = await checkExtraSolutionsParity({
    installation,
    db,
    createMetadata,
    capabilities,
    matrix,
    resolveRuntimeId,
  });
  if (!parity.ok) {
    const payload = {
      event: 'extra_solutions_runtime_drift',
      severity: 'CRITICAL',
      role,
      parityMode,
      driftedCount: parity.driftedCount,
      driftedOntologies: parity.driftedOntologies,
      extraSolutions: parity.entries,
      remediation: 'Run engine-publish.mjs rebind-extras to rebind drifted co-hosted ontologies in-place.',
    };
    logger.error(JSON.stringify(payload));
    if (parityMode === 'strict') {
      const summary = parity.entries
        .filter(e => !e.runtimeIdMatch || !e.actionReady)
        .map(
          e =>
            `${e.ontology}(activeRuntimeId=${e.activeRuntimeId ?? 'none'}, expectedRuntimeId=${e.expectedRuntimeId ?? 'none'}, reason=${e.reason ?? 'drift'})`,
        )
        .join('; ');
      throw new Error(`Co-hosted extraSolutions runtimeId parity check failed: ${summary}`);
    }
  }
  return parity;
}

const DEFAULT_HEALTH_PARITY_CACHE_TTL_MS = 5000;

function resolveHealthParityCacheTtlMs(raw) {
  if (raw === undefined || raw === null) {
    return DEFAULT_HEALTH_PARITY_CACHE_TTL_MS;
  }
  if (typeof raw === 'string' && raw.trim() === '') {
    return DEFAULT_HEALTH_PARITY_CACHE_TTL_MS;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_HEALTH_PARITY_CACHE_TTL_MS;
  }
  return parsed;
}

export function createHealthParityMiddleware({
  installation,
  db,
  createMetadata,
  capabilities,
  matrix = null,
  resolveRuntimeId = null,
  ttlMs = resolveHealthParityCacheTtlMs(process.env.MDN_HEALTH_PARITY_CACHE_TTL_MS),
  now = () => Date.now(),
}) {
  const orgCache = new Map();
  const metadataCache = new Map();
  const effectiveTtlMs = resolveHealthParityCacheTtlMs(ttlMs);
  let cachedParity = null;
  let inFlight = null;
  let freshInFlight = null;
  let checkSeq = 0;

  const getParity = ({ bypassCache = false } = {}) => {
    if (!bypassCache && effectiveTtlMs > 0 && cachedParity && now() < cachedParity.expiresAt) {
      return Promise.resolve(cachedParity.parity);
    }
    if (bypassCache) {
      if (freshInFlight) {
        return freshInFlight;
      }
    } else if (inFlight) {
      return inFlight;
    }

    const seq = ++checkSeq;
    const promise = Promise.resolve()
      .then(() =>
        checkExtraSolutionsParity({
          installation,
          db,
          createMetadata,
          capabilities,
          matrix,
          orgCache,
          metadataCache,
          resolveRuntimeId,
        }),
      )
      .then(parity => {
        if (parity?.ok === true && effectiveTtlMs > 0) {
          if (seq === checkSeq) {
            cachedParity = {
              parity,
              expiresAt: now() + effectiveTtlMs,
            };
          }
        } else {
          checkSeq += 1;
          cachedParity = null;
        }
        return parity;
      })
      .catch(error => {
        checkSeq += 1;
        cachedParity = null;
        throw error;
      })
      .finally(() => {
        if (inFlight === promise) {
          inFlight = null;
        }
        if (bypassCache && freshInFlight === promise) {
          freshInFlight = null;
        }
      });

    inFlight = promise;
    if (bypassCache) {
      freshInFlight = promise;
    }
    return promise;
  };

  return (req, res, next) => {
    if (req.method !== 'GET' || normalizePath(req.path) !== '/health') {
      return next();
    }
    const origJson = res.json.bind(res);
    res.json = body => {
      if (res.statusCode >= 400 || !body || typeof body !== 'object' || Array.isArray(body)) {
        return origJson(body);
      }
      const strictRequested =
        req.query?.strict === '1' ||
        req.query?.strict === 'true' ||
        req.query?.strict === 'yes';
      const freshRequested =
        req.query?.fresh === '1' ||
        req.query?.fresh === 'true';
      const bypassCache = freshRequested || strictRequested;

      getParity({ bypassCache })
        .then(parity => {
          // Preserve all upstream Foundry /health fields (including MDN-Foundry PR #74's
          // additive `ontologyRuntimeIds` map when present) alongside extraSolutions parity.
          const enriched = {
            ...body,
            extraSolutions: parity.entries,
            extraSolutionsParity: {
              ok: parity.ok,
              count: parity.count,
              driftedCount: parity.driftedCount,
              driftedOntologies: parity.driftedOntologies,
            },
          };
          if (strictRequested && !parity.ok) {
            res.statusCode = 503;
          }
          return origJson(enriched);
        })
        .catch(error => {
          const message = error instanceof Error ? error.message : String(error);
          res.statusCode = 503;
          return origJson({
            ...body,
            extraSolutions: [],
            extraSolutionsParity: {
              ok: false,
              count: Array.isArray(installation?.extraSolutionDetails) ? installation.extraSolutionDetails.length : 0,
              driftedCount: Array.isArray(installation?.extraSolutionDetails)
                ? installation.extraSolutionDetails.length
                : 0,
              driftedOntologies: Array.isArray(installation?.extraSolutions) ? [...installation.extraSolutions] : [],
              error: message,
            },
          });
        });
      return res;
    };
    return next();
  };
}

export async function loadInstallationWithExtras(manifestPath, loadInstallation, env = process.env) {
  const base = await loadInstallation(manifestPath);
  const rawExtras = env?.MDN_EXTRA_SOLUTION_IMPLEMENTATIONS?.trim();
  if (!rawExtras) return base;
  let specs;
  try {
    specs = JSON.parse(rawExtras);
  } catch (error) {
    throw new Error(`Invalid MDN_EXTRA_SOLUTION_IMPLEMENTATIONS JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!Array.isArray(specs)) {
    throw new Error('MDN_EXTRA_SOLUTION_IMPLEMENTATIONS must be a JSON array');
  }
  const baseOntologyId = base.model?.document?.id;
  const seenNames = new Set(baseOntologyId ? [baseOntologyId] : []);
  const extras = [];
  for (const spec of specs) {
    if (
      !spec ||
      typeof spec !== 'object' ||
      typeof spec.name !== 'string' ||
      !spec.name.trim() ||
      typeof spec.path !== 'string' ||
      !spec.path.trim() ||
      typeof spec.sha256 !== 'string' ||
      !SHA256_HEX_RE.test(spec.sha256)
    ) {
      throw new Error('Each MDN_EXTRA_SOLUTION_IMPLEMENTATIONS entry requires non-empty name, path, and 64-char hex sha256');
    }
    if (spec.manifest !== undefined && (typeof spec.manifest !== 'string' || !spec.manifest.trim())) {
      throw new Error(`Extra solution '${spec.name}' has invalid manifest path`);
    }
    if (seenNames.has(spec.name)) {
      throw new Error(`Duplicate extra solution name: '${spec.name}'`);
    }
    seenNames.add(spec.name);

    const expectedSha = spec.sha256.toLowerCase();
    const implPath = resolve(spec.path);
    const implBytes = await readFile(implPath);
    const actualSha = createHash('sha256').update(implBytes).digest('hex');
    if (actualSha !== expectedSha) {
      throw new Error(`Extra solution '${spec.name}' implementation SHA-256 mismatch: expected ${expectedSha}, got ${actualSha}`);
    }
    const extraManifestPath = spec.manifest ? resolve(spec.manifest) : resolve(dirname(implPath), 'manifest.json');
    if (existsSync(extraManifestPath)) {
      let extraManifest;
      try {
        extraManifest = JSON.parse(await readFile(extraManifestPath, 'utf8'));
      } catch (error) {
        throw new Error(`Extra solution '${spec.name}' manifest is invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (!extraManifest?.implementation?.file || !extraManifest?.implementation?.sha256) {
        throw new Error(`Extra solution '${spec.name}' manifest must declare implementation.file and implementation.sha256`);
      }
      const manifestImplPath = resolve(dirname(extraManifestPath), extraManifest.implementation.file);
      if (manifestImplPath !== implPath) {
        throw new Error(`Extra solution '${spec.name}' manifest implementation path '${manifestImplPath}' does not match pinned '${implPath}'`);
      }
      if (String(extraManifest.implementation.sha256).toLowerCase() !== expectedSha) {
        throw new Error(`Extra solution '${spec.name}' manifest implementation SHA-256 does not match pinned '${expectedSha}'`);
      }
    }
    const extra = await loadInstallation(extraManifestPath);
    if (extra.model?.document?.id !== spec.name) {
      throw new Error(`Extra solution manifest ontology '${extra.model?.document?.id}' does not match expected '${spec.name}'`);
    }
    extras.push({
      name: spec.name,
      org: normalizeExtraOrg(spec.organization ?? spec.org ?? null),
      manifestPath: extraManifestPath,
      implPath,
      sha256: expectedSha,
      extra,
    });
  }
  if (extras.length === 0) return base;
  const extraSolutionDetails = extras.map(item => ({
    name: item.name,
    ontology: item.extra.model.document.id,
    version: item.extra.model.document.version,
    definitionDigest: item.extra.model.digest,
    org: item.org,
    manifestPath: item.manifestPath,
    implPath: item.implPath,
    sha256: item.sha256,
    installation: item.extra,
  }));
  return {
    ...base,
    extraSolutions: extras.map(e => e.name),
    extraSolutionDetails,
    ontologyRuntimeIds(core) {
      const baseId = base.model?.document?.id;
      const baseRuntimeId = typeof base.runtimeId === 'function' ? base.runtimeId(core) : null;
      const map = baseId ? { [baseId]: baseRuntimeId } : {};
      for (const item of extras) {
        map[item.name] =
          typeof item.extra.runtimeId === 'function' ? item.extra.runtimeId(core) : baseRuntimeId;
      }
      return map;
    },
    runtimeIdFor(ontologyId, core) {
      const matched = extras.find(item => item.name === ontologyId);
      if (matched && typeof matched.extra.runtimeId === 'function') {
        return matched.extra.runtimeId(core);
      }
      return typeof base.runtimeId === 'function' ? base.runtimeId(core) : null;
    },
    assemble(db) {
      const caps = base.assemble(db);
      for (const { name, extra } of extras) {
        const extraCaps = extra.assemble(db);
        for (const [key, entry] of extraCaps.functions?.registered ?? []) {
          if (caps.functions.registered.has(key)) {
            throw new Error(`Extra solution '${name}' function handler collision: ${key}`);
          }
          caps.functions.registered.set(key, entry);
        }
        for (const [sourceName, projection] of extraCaps.sources?.projections ?? []) {
          if (caps.sources.projections.has(sourceName)) {
            throw new Error(`Extra solution '${name}' source projection collision: ${sourceName}`);
          }
          caps.sources.projections.set(sourceName, projection);
        }
      }
      return caps;
    },
  };
}

// Foundry 0.20.2 constructs its own pg.Pool. Configure future checkouts on the
// resident primary only. Never replay a query or extend lock/statement budgets.
export function configureResidentPrimaryPool(db, role) {
  const options = db.pool?.options;
  if (!options || !Number.isInteger(options.max) || options.max < 1) {
    throw new Error('Expected a bounded Foundry primary pool');
  }
  // Eight automation scans share the indexer. Keep their established connections
  // through gaps between scans without reserving extra slots at startup.
  const floor = role === 'indexer' ? 8 : role === 'gateway' ? 4 : 2;
  options.min = Math.min(options.max, Math.max(options.min ?? 0, floor));
  options.idleTimeoutMillis = role === 'indexer' ? 240_000 : 90_000;
  options.connectionTimeoutMillis = 20_000;
  options.keepAlive = true;
  options.keepAliveInitialDelayMillis = 30_000;
  console.log(JSON.stringify({
    event: 'resident_primary_pool', role, min: options.min, max: options.max,
    connectMs: options.connectionTimeoutMillis, idleMs: options.idleTimeoutMillis,
  }));
}

export function attachLocalHttpComputeRuntime(
  caps,
  runtimeDb,
  {
    allowLocalHttp = false,
    env = process.env,
    computeRegistryModule = null,
    componentSecretsModule = null,
    modelEgressModule = null,
  } = {},
) {
  if (
    !allowLocalHttp ||
    typeof computeRegistryModule?.ComputeRegistry !== 'function' ||
    typeof caps?.functions?.attachRuntime !== 'function'
  ) {
    return false;
  }
  const secrets =
    typeof componentSecretsModule?.configuredComponentSourceSecrets === 'function'
      ? componentSecretsModule.configuredComponentSourceSecrets(env)
      : undefined;
  const resilience = caps.resilience ?? caps.functions.providerResilience;
  const modelEgress =
    caps.modelEgress ??
    (typeof modelEgressModule?.configuredModelEgress === 'function'
      ? modelEgressModule.configuredModelEgress(runtimeDb, { resilience, env })
      : undefined);
  caps.functions.attachRuntime({
    db: runtimeDb,
    computeRegistry: new computeRegistryModule.ComputeRegistry(runtimeDb, {
      secrets,
      allowLocalHttp: true,
      resilience,
      modelEgress,
    }),
  });
  return true;
}

// startWorker does not forward dataConnections. Use the engine's worker factory
// and the same isolation, installation checks and shutdown path as startWorker.
export async function runResidentWorker(installation, {
  startWorker, createWorker, configuredDataConnectionOptions, openInstallation,
  assertOwnerIsolation, checkInstallation, env = process.env, signals = process,
}) {
  const baseConn = installation.model.document.id === 'MDNCompany' && typeof createWorker === 'function'
    ? configuredDataConnectionOptions?.(env) : undefined;
  const allowLocalHttp = isComputeAllowLocalHttpEnabled(env);
  if (!baseConn?.snapshotStorageRoot) return startWorker(installation);

  const { db, metadata } = openInstallation(installation);
  try {
    await assertOwnerIsolation(db);
    const capabilities = installation.assemble(db);
    await checkInstallation(installation, metadata, capabilities);
    const worker = createWorker(db, metadata, capabilities, installation.driver(), env, {
      configuredWorkflows: true,
      dataConnections: {
        ...baseConn,
        wasmRowTransformTimeoutMs: COMPANY_TRANSFORM_TIMEOUT_MS,
        allowLocalHttp,
      },
    });
    const stop = () => { void worker.stop(); };
    signals.on('SIGTERM', stop);
    signals.on('SIGINT', stop);
    try {
      await worker.run();
    } finally {
      signals.off('SIGTERM', stop);
      signals.off('SIGINT', stop);
    }
  } finally {
    await db.close();
  }
}

async function main() {
  installProcessDiagnostics(process.argv[2] ?? 'resident');
  const mode = process.argv[2];
  const strictFlag = process.argv.slice(3).includes('--strict-extra-parity');
  if (!['gateway', 'worker', 'indexer', 'verify'].includes(mode)) {
    throw new Error('用法: node resident-host.mjs <gateway|worker|indexer|verify> [--strict-extra-parity]');
  }

  const paths = loadEnvIntoProcess();
  const fromEngine = rel => import(pathToFileURL(resolve(paths.engineDir, rel)).href);
  const engineRequire = createRequire(resolve(paths.engineDir, 'apps/gateway/host.js'));
  const importEngineDep = async name => import(pathToFileURL(engineRequire.resolve(name)).href);

  const [
    { loadInstallation },
    { openInstallation, checkInstallation },
    { Metadata },
    implModule,
    databaseModule,
  ] = await Promise.all([
    fromEngine('packages/runtime/installation.js'),
    fromEngine('packages/runtime/open-installation.js'),
    fromEngine('packages/runtime/metadata.js'),
    fromEngine('packages/runtime/implementation.js').catch(() => ({})),
    fromEngine('packages/runtime/database.js').catch(() => ({})),
  ]);
  const coreDigest =
    typeof implModule.implementationDigest === 'function' ? implModule.implementationDigest() : null;
  const computeOntologyRuntimeId =
    typeof databaseModule.computeOntologyRuntimeId === 'function' ? databaseModule.computeOntologyRuntimeId : null;
  const resolveRuntimeIdFn =
    typeof databaseModule.resolveRuntimeId === 'function' ? databaseModule.resolveRuntimeId : null;
  const installation = await loadInstallationWithExtras(paths.manifestPath, loadInstallation);
  const openOpts = buildOpenInstallationOptions(installation, coreDigest, computeOntologyRuntimeId);
  const hostOntologyRuntimeIds = buildHostOntologyRuntimeIds(installation, coreDigest, computeOntologyRuntimeId);
  const matrix = existsSync(paths.policyFile) ? JSON.parse(await readFile(paths.policyFile, 'utf8')) : null;
  const parityMode = resolveExtraParityMode(process.env, { cliMode: mode, strictFlag });
  const createMetadata = (targetDb, ontId) => new Metadata(targetDb, ontId);

  if (mode === 'verify') {
    const { assertOwnerIsolation } = await fromEngine('packages/runtime/owner-isolation.js');
    const { db, metadata } = openInstallation(installation, openOpts);
    try {
      applyPerOntologyRuntimeIds(db, installation, coreDigest, computeOntologyRuntimeId);
      await assertOwnerIsolation(db);
      const capabilities = installation.assemble(db);
      const parity = await verifyInstallationWithExtras({
        installation,
        metadata,
        capabilities,
        db,
        createMetadata,
        checkInstallation,
        matrix,
        parityMode: 'strict',
        role: 'verify',
        resolveRuntimeId: resolveRuntimeIdFn,
      });
      const active = await metadata.active();
      console.log(
        JSON.stringify({
          status: 'ok',
          ontology: installation.model.document.id,
          version: installation.model.document.version,
          release: active.release,
          runtimeId: resolveExpectedRuntimeId(db, installation.model.document.id, resolveRuntimeIdFn),
          ...(hostOntologyRuntimeIds && typeof db.runtimeIdForOntology === 'function'
            ? { ontologyRuntimeIds: db.ontologyRuntimeIds }
            : {}),
          extraSolutions: parity.entries,
          extraSolutionsParity: {
            ok: parity.ok,
            count: parity.count,
            driftedCount: parity.driftedCount,
            driftedOntologies: parity.driftedOntologies,
          },
        }),
      );
    } finally {
      await db.close();
    }
    return;
  }

  if (mode === 'worker' || mode === 'indexer') {
    let extraParity = { ok: true, count: 0, driftedCount: 0, driftedOntologies: [], entries: [] };
    if (Array.isArray(installation.extraSolutionDetails) && installation.extraSolutionDetails.length > 0) {
      const { db, metadata } = openInstallation(installation, openOpts);
      configureResidentPrimaryPool(db, mode + '-preflight');
      try {
        applyPerOntologyRuntimeIds(db, installation, coreDigest, computeOntologyRuntimeId);
        const capabilities = installation.assemble(db);
        extraParity = await verifyInstallationWithExtras({
          installation,
          metadata,
          capabilities,
          db,
          createMetadata,
          checkInstallation,
          matrix,
          parityMode,
          role: mode,
          resolveRuntimeId: resolveRuntimeIdFn,
        });
      } finally {
        await db.close();
      }
    }

    const startPayload = {
      event: 'resident_start',
      role: mode,
      ontology: installation.model.document.id,
      version: installation.model.document.version,
      extraSolutions: installation.extraSolutions ?? [],
      extraSolutionsParity: {
        ok: extraParity.ok,
        count: extraParity.count,
        driftedCount: extraParity.driftedCount,
        driftedOntologies: extraParity.driftedOntologies,
      },
      definitionDigest: installation.model.digest,
      startedAt: new Date().toISOString(),
    };
    console.log(JSON.stringify(startPayload));

    // Load optional ComputeRegistry + secrets helper when local HTTP compute is explicitly enabled (fail-closed by default).
    const allowLocalHttp = isComputeAllowLocalHttpEnabled(process.env);
    const [computeRegistryModule, componentSecretsModule, modelEgressModule] = allowLocalHttp
      ? await Promise.all([
          fromEngine('packages/runtime/compute-registry.js').catch(() => ({})),
          fromEngine('packages/runtime/component-source-secrets.js').catch(() => ({})),
          fromEngine('packages/runtime/model-egress.js').catch(() => ({})),
        ])
      : [{}, {}, {}];

    // The engine opens a different DB handle for the long-running role.
    // Install the same per-Ontology bindings on that handle before it serves work.
    const roleInstallation = {
      ...installation,
      assemble(runtimeDb) {
        configureResidentPrimaryPool(runtimeDb, mode);
        if (applyPerOntologyRuntimeIds(runtimeDb, installation, coreDigest, computeOntologyRuntimeId)) {
          console.log(JSON.stringify({
            event: 'resident_runtime_bindings',
            role: mode,
            ontologyRuntimeIds: Object.fromEntries(
              [installation.model.document.id, ...installation.extraSolutions].map(id =>
                [id, resolveExpectedRuntimeId(runtimeDb, id, resolveRuntimeIdFn)]),
            ),
          }));
        }
        const caps = installation.assemble(runtimeDb);
        attachLocalHttpComputeRuntime(caps, runtimeDb, {
          allowLocalHttp,
          env: process.env,
          computeRegistryModule,
          componentSecretsModule,
          modelEgressModule,
        });
        return caps;
      },
    };
    if (mode === 'worker') {
      const { startWorker, createWorker } = await fromEngine('apps/worker/start.js');
      const { configuredDataConnectionOptions } = await fromEngine('packages/runtime/data-connections.js').catch(() => ({}));
      const { assertOwnerIsolation } = await fromEngine('packages/runtime/owner-isolation.js');
      await runResidentWorker(roleInstallation, {
        startWorker, createWorker, configuredDataConnectionOptions,
        openInstallation, assertOwnerIsolation, checkInstallation,
      });
      return;
    }
    const { startIndexer } = await fromEngine('apps/indexer/start.js');
    await startIndexer(roleInstallation);
    return;
  }

  // Gateway mode with Fail-Closed Layer 3 Action + Row + Property Policy Gate
  const [
    { readConfig },
    { assertOwnerIsolation },
    { createHostApp },
    dataConnectionsModule,
    expressModule,
  ] = await Promise.all([
    fromEngine('packages/core/config.js'),
    fromEngine('packages/runtime/owner-isolation.js'),
    fromEngine('apps/gateway/host.js'),
    fromEngine('packages/runtime/data-connections.js').catch(() => ({})),
    importEngineDep('express'),
  ]);

  const configuredDataConnectionOptions =
    typeof dataConnectionsModule?.configuredDataConnectionOptions === 'function'
      ? dataConnectionsModule.configuredDataConnectionOptions
      : null;
  const express = expressModule.default;
  const config = readConfig();
  const tokensDoc = JSON.parse(await readFile(paths.tokensFile, 'utf8'));
  let verifyToken = createTokenVerifier(tokensDoc);
  let sessions;
  if (process.env.FOUNDRY_AIFDE_URL?.replace(/\/$/, '') === 'http://127.0.0.1:8787') {
    const { assertResident, loadBinding, sessionHost } = await import(join(homedir(), '.local/share/mdn-agents-local/bin/workbench-sessions.mjs'));
    assertResident('MDNCompany', paths);
    sessions = sessionHost(loadBinding('MDNCompany'), tokensDoc.tokens.operator);
    verifyToken = sessions.verify(verifyToken);
  }

  const { db } = openInstallation(installation, openOpts);
  configureResidentPrimaryPool(db, mode);
  applyPerOntologyRuntimeIds(db, installation, coreDigest, computeOntologyRuntimeId);
  await assertOwnerIsolation(db);

  const capabilities = installation.assemble(db);
  const ontologyId = installation.model.document.id;
  const ontologyVersion = installation.model.document.version;
  const hostAppOptions = buildGatewayHostAppOptions({
    ontologyId,
    hostOntologyRuntimeIds,
    db,
    env: process.env,
    config,
    configuredDataConnectionOptions,
    workflowLlmDriver: typeof installation.driver === 'function' ? installation.driver() : null,
  });
  if (sessions) hostAppOptions.aiFde = { ...hostAppOptions.aiFde, env: sessions.env };
  const gateway = createHostApp(config, db, capabilities, ontologyId, verifyToken, undefined, hostAppOptions);
  const startupExtraParity = await verifyInstallationWithExtras({
    installation,
    metadata: gateway.metadata,
    capabilities,
    db,
    createMetadata,
    checkInstallation,
    matrix,
    parityMode,
    role: 'gateway',
    resolveRuntimeId: resolveRuntimeIdFn,
  });

  const dbReader = createDbPolicyReader(db, gateway.metadata, ontologyId);

  const outerApp = express();
  sessions?.install(outerApp);
  outerApp.disable('x-powered-by');
  // Loopback-only read-only preview for P2 generated tailored Pitch Decks & sales visual assets
  outerApp.use('/generated-decks', express.static(join(paths.homeDir, 'generated-decks'), { dotfiles: 'deny', index: false }));
  const salesAssetsDir = (() => {
    if (process.env.FORGE_SALES_DIR) return join(resolve(process.env.FORGE_SALES_DIR), 'assets');
    if (process.env.MDN_FORGE_SALES_DIR) return join(resolve(process.env.MDN_FORGE_SALES_DIR), 'assets');
    const relativeAssets = resolve(dirname(fileURLToPath(import.meta.url)), '../../sales/assets');
    if (existsSync(relativeAssets)) return relativeAssets;
    return join(homedir(), 'Documents', 'Forge', 'sales', 'assets');
  })();
  outerApp.use('/sales-assets', express.static(salesAssetsDir, { dotfiles: 'deny', index: false }));
  // Loopback-only Unified CRM Cockpit & Single-Step Full-Auto Approval API (v0.5.0)
  mountCrmConsoleRoutes(outerApp, {
    homeDir: paths.homeDir,
    port: config.PORT,
    tokensDoc,
    express,
  });
  outerApp.use(
    [
      '/mcp',
      '/ontology/services',
      '/ontology/actions',
      '/ontology/functions',
      '/ontology/query',
      '/ontology/sql',
      '/ontology/scenarios',
      '/api/v2/ontologies',
      '/tasks',
      '/a2a',
    ],
    express.json({ limit: '2mb' }),
  );
  outerApp.use(
    createPolicyMiddleware(verifyToken, matrix, ontologyId, ontologyVersion, {
      dbReader,
      model: installation.model,
    }),
  );
  outerApp.use(
    createHealthParityMiddleware({
      installation,
      db,
      createMetadata,
      capabilities,
      matrix,
      resolveRuntimeId: resolveRuntimeIdFn,
    }),
  );
  outerApp.use(gateway.app);

  const server = outerApp.listen(config.PORT, config.HOST, () => {
    console.log(JSON.stringify({
      event: 'resident_start',
      role: 'gateway',
      host: config.HOST,
      port: config.PORT,
      publicUrl: config.PUBLIC_URL,
      ontology: ontologyId,
      version: ontologyVersion,
      extraSolutions: installation.extraSolutions ?? [],
      extraSolutionsParity: {
        ok: startupExtraParity.ok,
        count: startupExtraParity.count,
        driftedCount: startupExtraParity.driftedCount,
        driftedOntologies: startupExtraParity.driftedOntologies,
      },
      definitionDigest: installation.model.digest,
      owner: tokensDoc.owner ?? process.env.MDN_COMPANY_OWNER ?? 'sonic',
      profilesLoaded: Object.keys(matrix?.profiles ?? {}),
      identitiesLoaded: Object.keys(tokensDoc.tokens ?? {}),
      failClosed: true,
      computeAllowLocalHttp: Boolean(hostAppOptions?.dataConnections?.allowLocalHttp),
      startedAt: new Date().toISOString(),
    }));
  });

  let shuttingDown = false;
  const close = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.close(() => {
      void db.close().finally(() => process.exit(0));
    });
  };
  process.on('SIGTERM', close);
  process.on('SIGINT', close);
}

const isDirectRun =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  main().catch(error => {
    console.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exit(1);
  });
}
