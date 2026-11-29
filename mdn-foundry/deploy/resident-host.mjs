import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DEFAULT_SENSITIVE_PROPERTIES = Object.freeze([
  { type: 'CommercialMilestone', property: 'amount' },
  { type: 'CommercialMilestone', property: 'invoiceRef' },
  { type: 'CommercialMilestone', property: 'paymentEvidenceRef' },
  { type: 'Person', property: 'channelRef' },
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
  {
    type: 'Project',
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
  },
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

export function propertySecurityGrants(ontologyId, sensitiveProperties = DEFAULT_SENSITIVE_PROPERTIES) {
  return sensitiveProperties.map(({ type, property }) => ({
    resource: `${ontologyId}/property/${type}/${property}`,
    permission: 'view_property',
  }));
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
  } = options;

  await db.transaction(async client => {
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
  if (!process.env.EIGOS_SOLUTION_MANIFEST) {
    process.env.EIGOS_SOLUTION_MANIFEST = join(homeDir, 'installation', 'installation.json');
  }
  if (!process.env.MDN_COMPANY_TOKENS_FILE) {
    process.env.MDN_COMPANY_TOKENS_FILE = join(homeDir, 'tokens.json');
  }
  if (!process.env.MDN_COMPANY_POLICY_FILE) {
    process.env.MDN_COMPANY_POLICY_FILE = join(homeDir, 'runtime', 'mcp-permissions-matrix.json');
  }
  if (!process.env.MDN_FOUNDRY_ENGINE_DIR) {
    process.env.MDN_FOUNDRY_ENGINE_DIR = '/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine';
  }
  return {
    homeDir: resolve(process.env.MDN_COMPANY_HOME),
    envFile,
    engineDir: resolve(process.env.MDN_FOUNDRY_ENGINE_DIR),
    manifestPath: resolve(process.env.EIGOS_SOLUTION_MANIFEST),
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

function resolveVersionedList(value, ontologyVersion) {
  if (Array.isArray(value)) return [...value];
  if (!value || typeof value !== 'object') return [];
  const versionKey = ontologyVersion.startsWith('0.1.')
    ? 'v0_1_0'
    : ontologyVersion.startsWith('0.2.')
      ? 'v0_2_0'
      : 'v0_3_0';
  if (Array.isArray(value[versionKey])) return [...value[versionKey]];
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
  return new Set(['*']);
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
  return new Set(['*']);
}

function allowedFunctionsFor(profile, ontologyVersion) {
  if (profile.allowedFunctions !== undefined) {
    return new Set(resolveVersionedList(profile.allowedFunctions, ontologyVersion));
  }
  return new Set(['*']);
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
  if (rulePath === path) return true;
  if (rulePath === '/a2a' && (path === '/a2a' || path.startsWith('/a2a/'))) return true;
  if (rulePath === '/tasks' && (path === '/tasks' || path.startsWith('/tasks/'))) return true;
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

function buildRowPolicyPredicate(profile, objectType) {
  const rowPolicies = profile.rowPolicies ?? {};
  if (objectType === 'ProjectSummary' && Array.isArray(rowPolicies.ProjectSummary?.allowedDisclosureLevels)) {
    return {
      op: 'in',
      property: 'disclosureLevel',
      values: [...rowPolicies.ProjectSummary.allowedDisclosureLevels],
    };
  }
  if (objectType === 'Project' && Array.isArray(rowPolicies.Project?.allowedDataScopes)) {
    return {
      op: 'in',
      property: 'dataScope',
      values: [null, ...rowPolicies.Project.allowedDataScopes],
    };
  }
  return null;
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
  const rowPolicies = profile.rowPolicies ?? {};
  if (type === 'ProjectSummary' && Array.isArray(rowPolicies.ProjectSummary?.allowedDisclosureLevels)) {
    const allowed = new Set(rowPolicies.ProjectSummary.allowedDisclosureLevels);
    const level = properties?.disclosureLevel;
    // Fail-closed: if disclosureLevel is missing or not in the allowlist, hide the row
    if (typeof level !== 'string' || !allowed.has(level)) return false;
  }
  if (type === 'Project' && Array.isArray(rowPolicies.Project?.allowedDataScopes)) {
    const allowed = new Set(rowPolicies.Project.allowedDataScopes);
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

function wrapJsonResponse(res, transformFn) {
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

    if (statusCode < 200 || statusCode >= 300 || !contentType.includes('application/json') || rawBuf.length === 0) {
      flush(statusCode, rawBuf);
      return res;
    }

    let parsed;
    try {
      parsed = JSON.parse(rawBuf.toString('utf8'));
    } catch {
      flush(statusCode, rawBuf);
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
        const failBuf = Buffer.from(
          JSON.stringify({
            error: `Response policy filter failed: ${error instanceof Error ? error.message : String(error)}`,
          }),
          'utf8',
        );
        flush(403, failBuf, 'application/json; charset=utf-8');
      });

    return res;
  };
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
    if (roleName === 'operator') return next();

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

    const allowedObjects = allowedObjectsFor(profile, ontologyVersion);
    const allowedInterfaces = allowedInterfacesFor(profile, ontologyVersion);
    const allowedLinks = allowedLinksFor(profile, ontologyVersion);
    const allowedFunctions = allowedFunctionsFor(profile, ontologyVersion);
    const excludedFunctions = excludedFunctionsFor(profile, ontologyId);
    const allowedActions = allowedActionsFor(profile, ontologyVersion);
    const allowedScenarioActions = allowedScenarioActionsFor(profile, ontologyVersion);
    const deniedActions = new Set(profile.deniedActions ?? []);
    const allowedTools = profile.allowedMcpTools ? new Set(profile.allowedMcpTools) : null;
    const deniedTools = new Set(profile.deniedMcpTools ?? []);
    const allowedEndpoints = Array.isArray(profile.allowedHttpEndpoints) ? profile.allowedHttpEndpoints : null;
    const deniedEndpoints = Array.isArray(profile.deniedHttpEndpoints) ? profile.deniedHttpEndpoints : [];
    const propertyRedactions = profile.propertyRedactions ?? {};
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
      if (excludedFunctions.has(fnName)) return false;
      if (allowedFunctions.has('*')) return true;
      return allowedFunctions.has(fnName);
    };
    const isToolAllowed = toolName => {
      if (!toolName || typeof toolName !== 'string') return false;
      if (deniedTools.has('*') || deniedTools.has(toolName)) return false;
      if (allowedTools && !allowedTools.has('*')) return allowedTools.has(toolName);
      return true;
    };
    const isActionDenied = (actionName, { scenarioId } = {}) => {
      if (!actionName || typeof actionName !== 'string') return true;
      if (deniedActions.has('*') || deniedActions.has(actionName)) return true;
      if (allowedActions.has('*')) return false;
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
      const hasRowPolicy =
        (refObj.type === 'ProjectSummary' && profile.rowPolicies?.ProjectSummary) ||
        (refObj.type === 'Project' && profile.rowPolicies?.Project);
      if (!hasRowPolicy || !dbReader) return null;
      const rawProps = await dbReader.readRawObject(principal.owner, refObj);
      if (rawProps && !rowAllowedForProfile(profile, refObj.type, rawProps)) {
        return `Object policy denied access to ${refObj.type}:${refObj.id}`;
      }
      return null;
    };

    const KNOWN_INTERFACES = new Set(['ProvenanceTracked', 'OwnedRecord', 'Blockable', 'Scenario', 'ProcessLog']);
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
    if (Array.isArray(profile.rowPolicies?.ProjectSummary?.allowedDisclosureLevels)) {
      rowProtectedTypes.add('ProjectSummary');
    }
    if (Array.isArray(profile.rowPolicies?.Project?.allowedDataScopes)) {
      rowProtectedTypes.add('Project');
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
      if (
        item.ref.type === 'ProjectSummary' &&
        profile.rowPolicies?.ProjectSummary &&
        typeof props.disclosureLevel !== 'string' &&
        dbReader
      ) {
        const raw = await dbReader.readRawObject(principal.owner, item.ref);
        return raw ? { ...props, disclosureLevel: raw.disclosureLevel } : props;
      }
      if (
        item.ref.type === 'Project' &&
        profile.rowPolicies?.Project &&
        !Object.hasOwn(props, 'dataScope') &&
        dbReader
      ) {
        const raw = await dbReader.readRawObject(principal.owner, item.ref);
        return raw ? { ...props, dataScope: raw.dataScope } : props;
      }
      return props;
    };

    const filterObjectItems = async items => {
      if (!Array.isArray(items)) return items;
      const out = [];
      for (const item of items) {
        if (!item?.ref?.type) continue;
        if (!isObjectAllowed(item.ref.type)) continue;
        const policyProps = await ensurePolicyPropsForItem(item);
        if (!rowAllowedForProfile(profile, item.ref.type, policyProps)) continue;
        out.push(redactObjectForProfile(profile, item));
      }
      return out;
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
          // Recompute visible active ProjectSummary count directly from DB so executive_only never leaks in count
          const refMs = Date.parse(fnInput?.referenceTime ?? next.generatedAt ?? new Date().toISOString());
          const allSummaries = await dbReader.listRawObjectsByType(principal.owner, 'ProjectSummary');
          next.activeProjectSummariesCount = allSummaries.filter(row => {
            const p = row.properties;
            if (!p || p.status !== 'active') return false;
            if (p.expiresAt && Date.parse(p.expiresAt) <= refMs) return false;
            return rowAllowedForProfile(profile, 'ProjectSummary', p);
          }).length;
        }
        // Also filter ownedProducts if Project dataScope restricts them
        if (Array.isArray(next.ownedProductsAndAssets?.ownedProducts) && profile.rowPolicies?.Project && dbReader) {
          const visibleProducts = [];
          for (const prod of next.ownedProductsAndAssets.ownedProducts) {
            const raw = await dbReader.readRawObject(principal.owner, { type: 'Project', id: prod.id });
            if (!raw || rowAllowedForProfile(profile, 'Project', raw)) {
              visibleProducts.push(prod);
            }
          }
          next.ownedProductsAndAssets.ownedProducts = visibleProducts;
        }
      }
      return next;
    };

    const filterServiceResponse = async (operation, data) => {
      if (operation === 'read_object') {
        if (!data?.ref?.type || !isObjectAllowed(data.ref.type)) {
          return { denied: true, message: `Policy role '${roleName}' is denied object type '${data?.ref?.type ?? '<unknown>'}'` };
        }
        const policyProps = await ensurePolicyPropsForItem(data);
        if (!rowAllowedForProfile(profile, data.ref.type, policyProps)) {
          return { denied: true, message: 'Object policy denied access' };
        }
        return { denied: false, data: redactObjectForProfile(profile, data) };
      }
      if (operation === 'follow_links') {
        return { denied: false, data: await filterObjectItems(data) };
      }
      if (operation === 'evaluate_set') {
        const items = await filterObjectItems(data?.items ?? []);
        const dropped = (data?.items?.length ?? 0) - items.length;
        const total = typeof data?.total === 'number' ? Math.max(0, data.total - dropped) : items.length;
        return { denied: false, data: { ...data, items, total } };
      }
      if (operation === 'explore_graph') {
        const nodes = await filterObjectItems(data?.nodes ?? []);
        const allowedKeys = new Set(nodes.map(n => `${n.ref.type}:${n.ref.id}`));
        const edges = (data?.edges ?? []).filter(
          e =>
            allowedKeys.has(`${e.from?.type}:${e.from?.id}`) &&
            allowedKeys.has(`${e.to?.type}:${e.to?.id}`) &&
            (isLinkAllowed(e.type) || isLinkAllowed(e.name)),
        );
        return { denied: false, data: { ...data, nodes, edges } };
      }
      return { denied: false, data };
    };

    const reqPath = normalizePath(req.path);

    // 1. Enforce denied and allowlisted HTTP endpoints
    if (matchesEndpointList(deniedEndpoints, req.method, reqPath)) {
      return denyHttp(`Policy role '${roleName}' is denied endpoint '${req.method} ${reqPath}'`);
    }
    if (
      allowedEndpoints &&
      !allowedEndpoints.includes('*') &&
      !matchesEndpointList(allowedEndpoints, req.method, reqPath)
    ) {
      return denyHttp(`Policy role '${roleName}' is not allowlisted for endpoint '${req.method} ${reqPath}'`);
    }

    // 2. GET /ontology -> filter returned Ontology document to role's minimal subset
    if (req.method === 'GET' && reqPath === '/ontology') {
      wrapJsonResponse(res, async (_status, body) => ({ body: filterOntologyDocument(body) }));
      return next();
    }

    // 3. POST /ontology/query -> enforce Object/Interface/Link allowlist, oracle block, row & property filter
    if (req.method === 'POST' && reqPath === '/ontology/query') {
      const err = await validateAndHardenQuery(req.body?.query);
      if (err) return denyHttp(err);
      wrapJsonResponse(res, async (_status, body) => {
        if (!body || !Array.isArray(body.items)) return { body };
        const items = await filterObjectItems(body.items);
        return { body: { ...body, items } };
      });
      return next();
    }

    // 4. POST /ontology/actions -> enforce live vs scenario action allowlist, interface-action block, review policy
    if (req.method === 'POST' && reqPath === '/ontology/actions') {
      if (req.body?.interface) {
        return denyHttp(`Policy role '${roleName}' is denied unmapped interface action invocation`);
      }
      const actionName = req.body?.action;
      const scenarioId = req.body?.scenarioId;
      if (isActionDenied(actionName, { scenarioId })) {
        return denyHttp(
          `Policy role '${roleName}' is denied action '${actionName ?? '<unspecified>'}'`,
          { deniedAction: actionName ?? null },
        );
      }
      const scenarioSubmitErr = checkScenarioSubmitPolicy(actionName, req.body?.input);
      if (scenarioSubmitErr) {
        return denyHttp(scenarioSubmitErr, { deniedAction: actionName });
      }
      return next();
    }

    // 5. POST /ontology/functions -> enforce Function allowlist/denylist, executive_only guard, response filter
    if (req.method === 'POST' && reqPath === '/ontology/functions') {
      const fnName = req.body?.function;
      if (!isFunctionAllowed(fnName)) {
        return denyHttp(`Policy role '${roleName}' is denied function '${fnName ?? '<unspecified>'}'`);
      }
      if (fnName === 'GetExecutiveOverview' && !allowsExecutiveOnly) {
        if (req.body?.input?.includeExecutiveOnly === true) {
          return denyHttp(`Policy role '${roleName}' is denied executive_only disclosure on GetExecutiveOverview`);
        }
        const acceptsFlag = Boolean(
          model?.functions?.get('GetExecutiveOverview')?.parameters?.properties?.includeExecutiveOnly,
        );
        if (acceptsFlag && req.body?.input && typeof req.body.input === 'object') {
          req.body.input.includeExecutiveOnly = false;
        }
      }
      // Force JSON response (disable SSE bypass) so policy filter inspects full payload atomically
      if (String(req.headers.accept ?? '').includes('text/event-stream')) {
        req.headers.accept = 'application/json';
      }
      wrapJsonResponse(res, async (_status, body) => ({
        body: await filterFunctionOutput(fnName, req.body?.input, body),
      }));
      return next();
    }

    // 6. POST /ontology/services/:operation -> enforce tool allowlist/denylist + operation-specific checks + response filter
    if (req.method === 'POST' && reqPath.startsWith('/ontology/services/')) {
      const operation = reqPath.slice('/ontology/services/'.length);
      const serviceTool = `ontology_${operation}`;
      if (!isToolAllowed(serviceTool)) {
        return denyHttp(`Policy role '${roleName}' is denied service '${operation}'`);
      }
      if (operation === 'validate_action') {
        if (req.body?.interface || isActionDenied(req.body?.action, { scenarioId: req.body?.scenarioId })) {
          return denyHttp(
            `Policy role '${roleName}' is denied validating action '${req.body?.action ?? '<unspecified>'}'`,
            { deniedAction: req.body?.action ?? null },
          );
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
      } else if (
        operation === 'process_status' ||
        operation === 'machinery_next_actions' ||
        operation === 'machinery_analysis'
      ) {
        const targetType = req.body?.object?.type ?? req.body?.type;
        if (targetType && !isObjectAllowed(targetType)) {
          return denyHttp(`Policy role '${roleName}' is denied machinery access to '${targetType}'`);
        }
      }

      if (['read_object', 'follow_links', 'evaluate_set', 'explore_graph'].includes(operation)) {
        wrapJsonResponse(res, async (_status, body) => {
          const outcome = await filterServiceResponse(operation, body);
          if (outcome.denied) {
            return {
              status: 403,
              body: { error: outcome.message, policyRole: roleName },
            };
          }
          return { body: outcome.data };
        });
      }
      return next();
    }

    // 7. POST /mcp -> harden single & batch JSON-RPC calls + filter MCP responses
    if (req.method === 'POST' && reqPath === '/mcp') {
      const evaluateRpc = async rpc => {
        if (!rpc || typeof rpc !== 'object' || rpc.method !== 'tools/call') return null;
        const toolName = rpc.params?.name;
        const toolArgs = rpc.params?.arguments ?? {};
        if (!isToolAllowed(toolName)) {
          return buildMcpDenyPayload(rpc.id, `Policy role '${roleName}' is denied MCP tool '${toolName ?? '<unspecified>'}'`);
        }
        if (toolName === 'apply_ontology_action' || toolName === 'ontology_validate_action') {
          if (toolArgs.interface) {
            return buildMcpDenyPayload(rpc.id, `Policy role '${roleName}' is denied unmapped interface action invocation`);
          }
          const actionName = toolArgs.action;
          const scenarioId = toolArgs.scenarioId;
          if (isActionDenied(actionName, { scenarioId })) {
            return buildMcpDenyPayload(
              rpc.id,
              `Policy role '${roleName}' is denied action '${actionName ?? '<unspecified>'}'`,
              { deniedAction: actionName ?? null },
            );
          }
          const scenarioSubmitErr = checkScenarioSubmitPolicy(actionName, toolArgs.input);
          if (scenarioSubmitErr) {
            return buildMcpDenyPayload(rpc.id, scenarioSubmitErr, { deniedAction: actionName });
          }
        } else if (toolName === 'evaluate_ontology' || toolName === 'stream_ontology_function') {
          const fnName = toolArgs.function;
          if (!isFunctionAllowed(fnName)) {
            return buildMcpDenyPayload(rpc.id, `Policy role '${roleName}' is denied function '${fnName ?? '<unspecified>'}'`);
          }
          if (fnName === 'GetExecutiveOverview' && !allowsExecutiveOnly) {
            if (toolArgs.input?.includeExecutiveOnly === true) {
              return buildMcpDenyPayload(
                rpc.id,
                `Policy role '${roleName}' is denied executive_only disclosure on GetExecutiveOverview`,
              );
            }
            const acceptsFlag = Boolean(
              model?.functions?.get('GetExecutiveOverview')?.parameters?.properties?.includeExecutiveOnly,
            );
            if (acceptsFlag && toolArgs.input && typeof toolArgs.input === 'object') {
              toolArgs.input.includeExecutiveOnly = false;
            }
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
        const first = rpcRes.result.content?.[0];
        if (first?.type !== 'text' || typeof first.text !== 'string') return rpcRes;

        const toolName = rpcReq.params?.name;
        const toolArgs = rpcReq.params?.arguments ?? {};
        let payload;
        try {
          payload = JSON.parse(first.text);
        } catch {
          return rpcRes;
        }

        let transformed = payload;
        if (toolName === 'describe_ontology') {
          transformed = filterDescribeResult(payload);
        } else if (toolName === 'query_ontology') {
          if (payload && Array.isArray(payload.items)) {
            transformed = { ...payload, items: await filterObjectItems(payload.items) };
          }
        } else if (toolName === 'ontology_read_object') {
          const outcome = await filterServiceResponse('read_object', payload);
          if (outcome.denied) {
            return buildMcpDenyPayload(rpcRes.id, outcome.message);
          }
          transformed = outcome.data;
        } else if (toolName === 'ontology_follow_links') {
          const outcome = await filterServiceResponse('follow_links', payload);
          transformed = outcome.data;
        } else if (toolName === 'ontology_evaluate_set') {
          const outcome = await filterServiceResponse('evaluate_set', payload);
          transformed = outcome.data;
        } else if (toolName === 'ontology_explore_graph') {
          const outcome = await filterServiceResponse('explore_graph', payload);
          transformed = outcome.data;
        } else if (toolName === 'evaluate_ontology') {
          transformed = await filterFunctionOutput(toolArgs.function, toolArgs.input, payload);
        } else {
          return rpcRes;
        }

        return {
          ...rpcRes,
          result: {
            ...rpcRes.result,
            content: [{ type: 'text', text: JSON.stringify(transformed) }, ...rpcRes.result.content.slice(1)],
          },
        };
      };

      wrapJsonResponse(res, async (_status, body) => {
        if (Array.isArray(body)) {
          const filtered = await Promise.all(body.map(item => transformSingleMcpResponse(item)));
          return { body: filtered };
        }
        return { body: await transformSingleMcpResponse(body) };
      });
      return next();
    }

    return next();
  };
}

async function main() {
  const mode = process.argv[2];
  if (!['gateway', 'worker', 'indexer'].includes(mode)) {
    throw new Error('用法: node resident-host.mjs <gateway|worker|indexer>');
  }

  const paths = loadEnvIntoProcess();
  const fromEngine = rel => import(pathToFileURL(resolve(paths.engineDir, rel)).href);
  const engineRequire = createRequire(resolve(paths.engineDir, 'apps/gateway/host.js'));
  const importEngineDep = async name => import(pathToFileURL(engineRequire.resolve(name)).href);

  const [{ loadInstallation }] = await Promise.all([
    fromEngine('packages/runtime/installation.js'),
  ]);
  const installation = await loadInstallation(paths.manifestPath);

  if (mode === 'worker') {
    const { startWorker } = await fromEngine('apps/worker/start.js');
    console.log(JSON.stringify({
      event: 'resident_start',
      role: 'worker',
      ontology: installation.model.document.id,
      version: installation.model.document.version,
      definitionDigest: installation.model.digest,
      startedAt: new Date().toISOString(),
    }));
    await startWorker(installation);
    return;
  }

  if (mode === 'indexer') {
    const { startIndexer } = await fromEngine('apps/indexer/start.js');
    console.log(JSON.stringify({
      event: 'resident_start',
      role: 'indexer',
      ontology: installation.model.document.id,
      version: installation.model.document.version,
      definitionDigest: installation.model.digest,
      startedAt: new Date().toISOString(),
    }));
    await startIndexer(installation);
    return;
  }

  // Gateway mode with Fail-Closed Layer 3 Action + Row + Property Policy Gate
  const [
    { readConfig },
    { openInstallation, checkInstallation },
    { assertOwnerIsolation },
    { createHostApp },
    expressModule,
  ] = await Promise.all([
    fromEngine('packages/core/config.js'),
    fromEngine('packages/runtime/open-installation.js'),
    fromEngine('packages/runtime/owner-isolation.js'),
    fromEngine('apps/gateway/host.js'),
    importEngineDep('express'),
  ]);

  const express = expressModule.default;
  const config = readConfig();
  const tokensDoc = JSON.parse(await readFile(paths.tokensFile, 'utf8'));
  const matrix = JSON.parse(await readFile(paths.policyFile, 'utf8'));
  const verifyToken = createTokenVerifier(tokensDoc);

  const { db } = openInstallation(installation);
  await assertOwnerIsolation(db);

  const capabilities = installation.assemble(db);
  const ontologyId = installation.model.document.id;
  const ontologyVersion = installation.model.document.version;
  const gateway = createHostApp(config, db, capabilities, ontologyId, verifyToken);
  await checkInstallation(installation, gateway.metadata, capabilities);

  const dbReader = createDbPolicyReader(db, gateway.metadata, ontologyId);

  const outerApp = express();
  outerApp.disable('x-powered-by');
  outerApp.use(
    [
      '/mcp',
      '/ontology/services',
      '/ontology/actions',
      '/ontology/functions',
      '/ontology/query',
      '/ontology/scenarios',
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
      definitionDigest: installation.model.digest,
      owner: tokensDoc.owner ?? process.env.MDN_COMPANY_OWNER ?? 'sonic',
      profilesLoaded: Object.keys(matrix.profiles ?? {}),
      identitiesLoaded: Object.keys(tokensDoc.tokens ?? {}),
      failClosed: true,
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
