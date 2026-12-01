import { createServer } from 'node:http';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MAX_BODY_BYTES = 4 * 1024 * 1024;

export const VALID_ROLES = Object.freeze(['viewer', 'reviewer', 'operator']);
export const VALID_ONTOLOGIES = Object.freeze(['company', 'personal']);
export const DEFAULT_RESTRICTED_QUERIES = Object.freeze(['GetExecutiveOverviewIncludingRestricted']);

const VALID_ROLE_SET = new Set(VALID_ROLES);
const VALID_ONTOLOGY_SET = new Set(VALID_ONTOLOGIES);
const SECRET_KEY_RE = /token|secret|password|authorization|api[_-]?key|credential|cookie|private[_-]?key/i;
const SECRET_VALUE_RE = /^(Bearer\s+\S+|mdn_mcp_\S+|(?:mdn|pers)_[A-Za-z0-9_-]{24,})/i;
const RESTRICTED_PA_CLIENT_RE = /^(pa-|crm-sync)|-reviewer$/i;

export class GatewayAuthzError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'GatewayAuthzError';
    this.status = status;
    this.code = code;
  }
}

const SERVER_INSTRUCTIONS = [
  'Palantir Ontology MCP (OMCP) Gateway for MDN (`MDNCompany` + `PersonalLife`).',
  'Architecture: Business-consumption OMCP only — strongly-typed domain Query Function tools, strongly-typed governed Action Type tools, and App-Scoped Object Read tools.',
  'Effective Permission Model: Caller Permission ∩ App Scope ∩ Upstream Authorization (fail-closed, non-escalating).',
  'Namespaces (physically isolated PostgreSQL schemas & Foundry gateways):',
  '- `company_*`: MDNCompany 0.3.0 (organizations, people, opportunities, projects, commitments, deliverables, milestones, decisions, company schedules).',
  '- `personal_*`: PersonalLife 1.0.0 (people, multi-context relationships, preferences, matters, interactions, decisions, evidence, bidirectional commitments, tasks, events).',
  'Call `mdn_whoami` to verify caller identity (`clientId`, `role`, `ontologies`) or `mdn_ontology_overview` to inspect authorized ObjectTypes and compiled Query/Action tools.',
  'Prefer dedicated typed Query tools (e.g. `company_GetExecutiveOverview`, `personal_GetPersonalDailyBriefing`) and typed Action tools (e.g. `personal_ScheduleEvent`, `company_AdvanceOpportunityStage`) directly.',
  'Strict isolation rule: NEVER write or leak private PersonalLife facts into MDNCompany records.',
].join('\n');

export function redactSecrets(value, depth = 0) {
  if (depth > 6) return '[TRUNCATED]';
  if (typeof value === 'string') {
    return SECRET_VALUE_RE.test(value.trim()) ? '[REDACTED]' : value;
  }
  if (Array.isArray(value)) {
    return value.map(item => redactSecrets(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY_RE.test(k) ? '[REDACTED]' : redactSecrets(v, depth + 1);
    }
    return out;
  }
  return value;
}

function safeTokenMatch(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validateStringArray(value, label) {
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string' && item.trim().length > 0)) {
    throw new GatewayAuthzError(403, 'INVALID_PRINCIPAL_CONFIG', `Invalid '${label}' on token record`);
  }
  return value.map(item => item.trim());
}

function validateOntologyMap(value, label) {
  if (value === undefined || value === null) return {};
  if (!isPlainObject(value)) {
    throw new GatewayAuthzError(403, 'INVALID_PRINCIPAL_CONFIG', `Invalid '${label}' on token record`);
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (!VALID_ONTOLOGY_SET.has(k) || typeof v !== 'string' || v.trim().length === 0) {
      throw new GatewayAuthzError(
        403,
        'INVALID_PRINCIPAL_CONFIG',
        `Invalid '${label}.${k}' on token record`,
      );
    }
    out[k] = v.trim();
  }
  return out;
}

function parsePrincipalFromRecord(alias, rec) {
  if (typeof rec === 'string') {
    if (alias !== 'operator') {
      throw new GatewayAuthzError(
        403,
        'INVALID_PRINCIPAL_ROLE',
        `Legacy string token record '${alias}' requires structured role and ontologies`,
      );
    }
    return {
      alias,
      clientId: alias,
      role: 'operator',
      ontologies: ['company', 'personal'],
      allowedTools: null,
      deniedTools: new Set(),
      upstreamTokens: {},
      upstreamAliases: {},
      allowLiveActions: true,
    };
  }

  if (!isPlainObject(rec)) {
    throw new GatewayAuthzError(403, 'INVALID_PRINCIPAL_CONFIG', `Malformed token record '${alias}'`);
  }

  const rawRole = rec.role === undefined && alias === 'operator' ? 'operator' : rec.role;
  if (typeof rawRole !== 'string' || !VALID_ROLE_SET.has(rawRole)) {
    throw new GatewayAuthzError(
      403,
      'INVALID_PRINCIPAL_ROLE',
      `Unsupported or missing caller role '${String(rawRole)}' for token '${alias}'`,
    );
  }

  let ontologies;
  if (rec.ontologies === undefined) {
    // Backward compatibility ONLY for local operator tokens; non-operators fail closed to []
    ontologies = rawRole === 'operator' ? ['company', 'personal'] : [];
  } else {
    const rawOntologies = validateStringArrayOrEmpty(rec.ontologies, 'ontologies');
    for (const ont of rawOntologies) {
      if (!VALID_ONTOLOGY_SET.has(ont)) {
        throw new GatewayAuthzError(
          403,
          'INVALID_PRINCIPAL_ONTOLOGY',
          `Unknown ontology '${ont}' on token '${alias}'`,
        );
      }
    }
    ontologies = VALID_ONTOLOGIES.filter(k => rawOntologies.includes(k));
  }

  const clientId =
    typeof rec.clientId === 'string' && rec.clientId.trim().length > 0 ? rec.clientId.trim() : alias;

  const allowedTools =
    rec.allowedTools === undefined || rec.allowedTools === null
      ? null
      : new Set(validateStringArrayOrEmpty(rec.allowedTools, 'allowedTools'));

  const deniedTools =
    rec.deniedTools === undefined || rec.deniedTools === null
      ? new Set()
      : new Set(validateStringArrayOrEmpty(rec.deniedTools, 'deniedTools'));

  const upstreamTokens = validateOntologyMap(rec.upstreamTokens, 'upstreamTokens');
  const upstreamAliases = validateOntologyMap(rec.upstreamAliases, 'upstreamAliases');

  return {
    alias,
    clientId,
    role: rawRole,
    ontologies,
    allowedTools,
    deniedTools,
    upstreamTokens,
    upstreamAliases,
    allowLiveActions: rawRole === 'operator' || rec.allowLiveActions === true,
  };
}

function validateStringArrayOrEmpty(value, label) {
  if (!Array.isArray(value)) {
    throw new GatewayAuthzError(403, 'INVALID_PRINCIPAL_CONFIG', `Invalid '${label}' on token record`);
  }
  if (value.length === 0) return [];
  return validateStringArray(value, label);
}

function extractTokenValue(rec) {
  if (typeof rec === 'string') return rec.trim() || null;
  if (isPlainObject(rec) && typeof rec.token === 'string') return rec.token.trim() || null;
  return null;
}

function cloneSchema(schema) {
  return JSON.parse(
    JSON.stringify(schema ?? { type: 'object', properties: {}, additionalProperties: false }),
  );
}

function compileActionInputSchema(rawParams, { requireScenarioId = false } = {}) {
  const schema = cloneSchema(rawParams);
  if (schema.type !== 'object') {
    return { type: 'object', properties: {}, additionalProperties: true };
  }
  schema.properties = {
    ...(schema.properties ?? {}),
    _requestId: {
      type: 'string',
      minLength: 1,
      maxLength: 128,
      description: 'Optional idempotency key for this Action submission. Auto-generated UUID if omitted.',
    },
    _scenarioId: {
      type: 'string',
      format: 'uuid',
      description:
        'Optional persisted Scenario UUID to stage this Action as a what-if proposal instead of live state.',
    },
  };
  if (requireScenarioId) {
    const reqSet = new Set(Array.isArray(schema.required) ? schema.required : []);
    reqSet.add('_scenarioId');
    schema.required = [...reqSet];
  }
  return schema;
}

function compileQueryInputSchema(rawParams) {
  const schema = cloneSchema(rawParams);
  if (schema.type !== 'object') {
    return { type: 'object', properties: {}, additionalProperties: false };
  }
  schema.properties = {
    ...(schema.properties ?? {}),
    _scenarioId: {
      type: 'string',
      format: 'uuid',
      description: 'Optional Scenario UUID to evaluate this Query Function against staged edits.',
    },
  };
  return schema;
}

function parseMcpResponseText(text) {
  const trimmed = text.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith('data:') || trimmed.startsWith('event:')) {
    const dataLines = trimmed
      .split(/\r?\n/)
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trim())
      .filter(Boolean);
    if (dataLines.length === 0) throw new Error('Empty SSE payload from upstream MCP');
    return JSON.parse(dataLines[dataLines.length - 1]);
  }
  return JSON.parse(trimmed);
}

function jsonTextResult(payload, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    ...(isError ? { isError: true } : {}),
  };
}

function parseUpstreamTextJson(result) {
  const txt = (result?.content ?? [])
    .filter(c => c.type === 'text')
    .map(c => c.text)
    .join('\n');
  try {
    return JSON.parse(txt);
  } catch {
    return txt;
  }
}

function readRequestBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        rejectBody(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', rejectBody);
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(data));
}

export function createGatewayConfig(overrides = {}, env = process.env) {
  const port = Number(overrides.port ?? env.MDN_MCP_PORT ?? 4782);
  const host = overrides.host ?? env.MDN_MCP_HOST ?? '127.0.0.1';
  const homeDir = resolve(overrides.homeDir ?? env.MDN_MCP_HOME ?? join(homedir(), '.mdn-mcp'));
  const tokensFile = resolve(
    overrides.tokensFile ?? env.MDN_MCP_TOKENS_FILE ?? join(homeDir, 'tokens.json'),
  );
  const appScopesFile = resolve(
    overrides.appScopesFile ?? env.MDN_MCP_APP_SCOPES_FILE ?? join(__dirname, 'app-scopes.json'),
  );
  const companyTokensFile = resolve(
    overrides.companyTokensFile ??
      env.MDN_COMPANY_TOKENS_FILE ??
      join(homedir(), '.mdn-company', 'tokens.json'),
  );
  const personalTokensFile = resolve(
    overrides.personalTokensFile ??
      env.MDN_PERSONAL_TOKENS_FILE ??
      join(homedir(), '.mdn-personal', 'tokens.json'),
  );
  const companyOntologyFile = resolve(
    overrides.companyOntologyFile ??
      env.MDN_COMPANY_ONTOLOGY_FILE ??
      join(homedir(), '.mdn-company', 'installation', 'ontology.json'),
  );
  const personalOntologyFile = resolve(
    overrides.personalOntologyFile ??
      env.MDN_PERSONAL_ONTOLOGY_FILE ??
      join(homedir(), '.mdn-personal', 'installation', 'ontology.json'),
  );
  const companyMcpUrl =
    overrides.companyMcpUrl ?? env.MDN_COMPANY_MCP_URL ?? 'http://127.0.0.1:4780/mcp';
  const personalMcpUrl =
    overrides.personalMcpUrl ?? env.MDN_PERSONAL_MCP_URL ?? 'http://127.0.0.1:4781/mcp';
  const companyHealthUrl =
    overrides.companyHealthUrl ?? env.MDN_COMPANY_HEALTH_URL ?? 'http://127.0.0.1:4780/health';
  const personalHealthUrl =
    overrides.personalHealthUrl ?? env.MDN_PERSONAL_HEALTH_URL ?? 'http://127.0.0.1:4781/health';
  const upstreamTimeoutMs = Number(
    overrides.upstreamTimeoutMs ?? env.MDN_MCP_UPSTREAM_TIMEOUT_MS ?? 60_000,
  );

  const upstreams = {
    company: {
      key: 'company',
      mcpUrl: companyMcpUrl,
      healthUrl: companyHealthUrl,
      tokensFile: companyTokensFile,
      ontologyFile: companyOntologyFile,
      tokenAlias: overrides.companyTokenAlias ?? env.MDN_COMPANY_TOKEN_ALIAS ?? 'operator',
    },
    personal: {
      key: 'personal',
      mcpUrl: personalMcpUrl,
      healthUrl: personalHealthUrl,
      tokensFile: personalTokensFile,
      ontologyFile: personalOntologyFile,
      tokenAlias: overrides.personalTokenAlias ?? env.MDN_PERSONAL_TOKEN_ALIAS ?? 'operator',
    },
  };

  return {
    port,
    host,
    homeDir,
    tokensFile,
    appScopesFile,
    upstreamTimeoutMs,
    upstreams,
  };
}

export function createGatewayServer(options = {}) {
  const config = createGatewayConfig(options, options.env ?? process.env);
  const auditLogger =
    typeof options.auditLogger === 'function'
      ? options.auditLogger
      : entry => console.log(JSON.stringify(entry));

  const fileCache = new Map();
  let compiledCache = null;

  function readJsonCached(filePath) {
    const st = statSync(filePath);
    const prev = fileCache.get(filePath);
    if (
      prev &&
      prev.mtimeMs === st.mtimeMs &&
      prev.ctimeMs === st.ctimeMs &&
      prev.size === st.size
    ) {
      return prev.data;
    }
    const data = JSON.parse(readFileSync(filePath, 'utf8'));
    fileCache.set(filePath, {
      mtimeMs: st.mtimeMs,
      ctimeMs: st.ctimeMs,
      size: st.size,
      data,
    });
    return data;
  }

  function getActivePort() {
    const addr = server.address();
    if (addr && typeof addr === 'object' && typeof addr.port === 'number') {
      return addr.port;
    }
    return config.port;
  }

  function isAllowedHost(hostHeader) {
    if (!hostHeader || typeof hostHeader !== 'string') return false;
    const activePort = getActivePort();
    const allowed = new Set([
      `127.0.0.1:${activePort}`,
      `localhost:${activePort}`,
      `[::1]:${activePort}`,
    ]);
    return allowed.has(hostHeader.toLowerCase());
  }

  function inspectAuth(req) {
    const auth = req.headers.authorization;
    if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) {
      return { status: 'missing', principal: null, error: null };
    }
    const token = auth.slice('Bearer '.length).trim();
    if (!token) {
      return { status: 'missing', principal: null, error: null };
    }
    let doc;
    try {
      doc = readJsonCached(config.tokensFile);
    } catch {
      return {
        status: 'error',
        httpStatus: 503,
        principal: null,
        error: 'Gateway token store unavailable',
      };
    }

    let matchedAlias = null;
    let matchedRec = null;
    for (const [alias, rec] of Object.entries(doc?.tokens ?? {})) {
      const candidate = extractTokenValue(rec);
      if (candidate && safeTokenMatch(token, candidate)) {
        matchedAlias = alias;
        matchedRec = rec;
      }
    }

    if (matchedAlias === null) {
      return { status: 'invalid_token', principal: null, error: 'Invalid Bearer token' };
    }

    try {
      const principal = parsePrincipalFromRecord(matchedAlias, matchedRec);
      return { status: 'authenticated', principal, error: null };
    } catch (err) {
      return {
        status: 'invalid_principal',
        httpStatus: err instanceof GatewayAuthzError ? err.status : 403,
        principal: null,
        error: err instanceof Error ? err.message : 'Invalid caller principal',
      };
    }
  }

  function authenticateRequest(req) {
    const res = inspectAuth(req);
    return res.status === 'authenticated' ? res.principal : null;
  }

  function callerSummary(principal) {
    return {
      clientId: principal.clientId,
      role: principal.role,
      ontologies: [...principal.ontologies],
    };
  }

  function isOperatorUpstreamEntry(up, alias, rec) {
    if (alias === 'operator' || alias === up.tokenAlias) return true;
    if (isPlainObject(rec) && rec.profile === 'operator') return true;
    return false;
  }

  function matchesAnyOperatorUpstreamToken(up, tokensObj, candidateToken) {
    for (const [alias, rec] of Object.entries(tokensObj)) {
      if (!isOperatorUpstreamEntry(up, alias, rec)) continue;
      const opTok = extractTokenValue(rec);
      if (opTok && safeTokenMatch(candidateToken, opTok)) return true;
    }
    return false;
  }

  function getUpstreamToken(up, principal) {
    if (!principal || !VALID_ROLE_SET.has(principal.role)) {
      throw new GatewayAuthzError(403, 'UNAUTHENTICATED_CALLER', 'Valid caller principal is required');
    }
    if (!principal.ontologies.includes(up.key)) {
      throw new GatewayAuthzError(
        403,
        'FORBIDDEN_ONTOLOGY',
        `Forbidden (403): caller '${principal.clientId}' is not authorized for ontology '${up.key}'`,
      );
    }

    const canUseOperatorToken =
      principal.role === 'operator' && !RESTRICTED_PA_CLIENT_RE.test(principal.clientId);

    let upDoc = null;
    if (existsSync(up.tokensFile)) {
      upDoc = readJsonCached(up.tokensFile);
    }
    const upTokens = isPlainObject(upDoc?.tokens) ? upDoc.tokens : null;

    // 1) Explicit token bound in principal.upstreamTokens[up.key]
    const inlineToken = principal.upstreamTokens?.[up.key];
    if (typeof inlineToken === 'string' && inlineToken.length > 0) {
      if (!canUseOperatorToken && upTokens && matchesAnyOperatorUpstreamToken(up, upTokens, inlineToken)) {
        throw new GatewayAuthzError(
          403,
          'UPSTREAM_ESCALATION_BLOCKED',
          `Forbidden (403): caller '${principal.clientId}' (role '${principal.role}') cannot bind upstream operator token for '${up.key}'`,
        );
      }
      return { token: inlineToken, upstreamAliasUsed: 'inline:upstreamTokens' };
    }

    if (!upTokens) {
      throw new GatewayAuthzError(
        403,
        'UPSTREAM_TOKENS_MISSING',
        `Forbidden (403): upstream token store unavailable for '${up.key}'`,
      );
    }

    // 2) Explicit alias bound in principal.upstreamAliases[up.key]
    const explicitAlias = principal.upstreamAliases?.[up.key];
    if (typeof explicitAlias === 'string' && explicitAlias.length > 0) {
      const rec = upTokens[explicitAlias];
      const tok = extractTokenValue(rec);
      if (!tok) {
        throw new GatewayAuthzError(
          403,
          'UPSTREAM_ALIAS_MISSING',
          `Forbidden (403): upstream token alias '${explicitAlias}' not found for '${up.key}'`,
        );
      }
      if (
        !canUseOperatorToken &&
        (isOperatorUpstreamEntry(up, explicitAlias, rec) ||
          matchesAnyOperatorUpstreamToken(up, upTokens, tok))
      ) {
        throw new GatewayAuthzError(
          403,
          'UPSTREAM_ESCALATION_BLOCKED',
          `Forbidden (403): caller '${principal.clientId}' (role '${principal.role}') cannot escalate to upstream operator alias '${explicitAlias}'`,
        );
      }
      return { token: tok, upstreamAliasUsed: explicitAlias };
    }

    // 3) Lookup principal.clientId or principal.alias in up.tokensFile.tokens
    //    (supports both direct key match and resident-host per-PA record.clientId match)
    const step3Candidates = [];
    if (Object.hasOwn(upTokens, principal.clientId)) {
      step3Candidates.push([principal.clientId, upTokens[principal.clientId]]);
    }
    for (const [k, rec] of Object.entries(upTokens)) {
      if (isPlainObject(rec) && rec.clientId === principal.clientId) {
        step3Candidates.push([k, rec]);
      }
    }
    if (Object.hasOwn(upTokens, principal.alias)) {
      step3Candidates.push([principal.alias, upTokens[principal.alias]]);
    }
    for (const [k, rec] of Object.entries(upTokens)) {
      if (isPlainObject(rec) && rec.clientId === principal.alias) {
        step3Candidates.push([k, rec]);
      }
    }

    for (const [candAlias, candRec] of step3Candidates) {
      const tok = extractTokenValue(candRec);
      if (!tok) continue;
      if (
        !canUseOperatorToken &&
        (isOperatorUpstreamEntry(up, candAlias, candRec) ||
          matchesAnyOperatorUpstreamToken(up, upTokens, tok))
      ) {
        continue;
      }
      return { token: tok, upstreamAliasUsed: candAlias };
    }

    // 4) Lookup principal.role in up.tokensFile.tokens (e.g. 'viewer' or 'reviewer')
    if (Object.hasOwn(upTokens, principal.role)) {
      const roleRec = upTokens[principal.role];
      const roleTok = extractTokenValue(roleRec);
      if (
        roleTok &&
        (canUseOperatorToken ||
          (!isOperatorUpstreamEntry(up, principal.role, roleRec) &&
            !matchesAnyOperatorUpstreamToken(up, upTokens, roleTok)))
      ) {
        return { token: roleTok, upstreamAliasUsed: principal.role };
      }
    }

    // 5) ONLY fall back to up.tokenAlias ('operator') for true operator principals authorized on up.key
    if (canUseOperatorToken && principal.ontologies.includes(up.key)) {
      const opRec = upTokens[up.tokenAlias];
      const opTok = extractTokenValue(opRec);
      if (!opTok) {
        throw new GatewayAuthzError(
          403,
          'UPSTREAM_OPERATOR_TOKEN_MISSING',
          `Missing upstream token '${up.tokenAlias}' for '${up.key}'`,
        );
      }
      return { token: opTok, upstreamAliasUsed: up.tokenAlias };
    }

    throw new GatewayAuthzError(
      403,
      'UPSTREAM_CREDENTIAL_UNAVAILABLE',
      `Forbidden (403): no non-operator upstream credential available in '${up.key}' for caller '${principal.clientId}' (role '${principal.role}'); refusing fallback to '${up.tokenAlias}'`,
    );
  }

  async function callUpstreamMcp(up, method, params = {}, principal, auditCtx = null) {
    const { token, upstreamAliasUsed } = getUpstreamToken(up, principal);
    if (auditCtx) {
      auditCtx.upstreamAliasUsed = upstreamAliasUsed;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.upstreamTimeoutMs);
    try {
      const res = await fetch(up.mcpUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${token}`,
          'x-mdn-caller-client-id': principal.clientId,
          'x-mdn-caller-role': principal.role,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          throw new GatewayAuthzError(
            res.status,
            'UPSTREAM_FORBIDDEN',
            `Upstream ${up.key} HTTP ${res.status}: ${text.slice(0, 300)}`,
          );
        }
        throw new Error(`Upstream ${up.key} HTTP ${res.status}: ${text.slice(0, 300)}`);
      }
      const payload = parseMcpResponseText(text);
      if (payload.error) {
        const msg = payload.error.message ?? JSON.stringify(payload.error);
        throw new Error(`Upstream ${up.key} MCP error (${payload.error.code ?? -32000}): ${msg}`);
      }
      return payload.result;
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchUpstreamHealth(up) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(up.healthUrl, { signal: controller.signal });
      const body = await res.json().catch(() => null);
      return {
        ok: res.ok && (body?.ok === true || body?.status === 'ok'),
        status: res.status,
        releaseId: body?.ontologyRelease ?? body?.releaseId ?? null,
        definitionDigest: body?.definitionDigest ?? null,
        endpoint: up.mcpUrl,
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        error: err instanceof Error ? err.message : String(err),
        endpoint: up.mcpUrl,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  function getCompiledCatalog() {
    const scopeSt = statSync(config.appScopesFile);
    const compSt = statSync(config.upstreams.company.ontologyFile);
    const persSt = statSync(config.upstreams.personal.ontologyFile);
    const cacheKey = `${scopeSt.mtimeMs}:${scopeSt.size}:${compSt.mtimeMs}:${compSt.size}:${persSt.mtimeMs}:${persSt.size}`;
    if (compiledCache && compiledCache.cacheKey === cacheKey) {
      return compiledCache;
    }

    const scopeDoc = readJsonCached(config.appScopesFile);
    const tools = [];
    const routes = new Map();
    const catalogMeta = {};

    tools.push({
      name: 'mdn_ontology_overview',
      description:
        'Inspect the Palantir OMCP App Scope catalog for your authorized ontologies (`MDNCompany` and/or `PersonalLife`): caller identity, live health, active release IDs, allowed ObjectTypes with key properties & outgoing Links, and compiled typed Query & Action tools.',
      inputSchema: {
        type: 'object',
        properties: {
          ontology: {
            type: 'string',
            enum: ['all', 'company', 'personal'],
            description: 'Filter overview to "company", "personal", or "all" (default).',
          },
          includePropertyDetails: {
            type: 'boolean',
            description:
              'Include property names and link names for each allowed ObjectType (default true).',
          },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    });
    routes.set('mdn_ontology_overview', { kind: 'overview' });

    tools.push({
      name: 'mdn_whoami',
      description:
        'Return the authenticated OMCP caller identity (`clientId`, `role`, `ontologies`) and effective authorized tool surface for the current Bearer token.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    });
    routes.set('mdn_whoami', { kind: 'whoami' });

    for (const ontKey of VALID_ONTOLOGIES) {
      const scope = scopeDoc.ontologies?.[ontKey];
      const up = config.upstreams[ontKey];
      const ontRaw = readJsonCached(up.ontologyFile);
      const doc = ontRaw.document;

      const restrictedQueriesSet = new Set([
        ...DEFAULT_RESTRICTED_QUERIES,
        ...(Array.isArray(scope?.restrictedQueries) ? scope.restrictedQueries : []),
      ]);

      const objectMap = new Map((doc.objectTypes ?? []).map(o => [o.apiName, o]));
      const functionMap = new Map((doc.functionTypes ?? []).map(f => [f.apiName, f]));
      const actionMap = new Map((doc.actionTypes ?? []).map(a => [a.apiName, a]));
      const linksBySource = new Map();
      for (const l of doc.linkTypes ?? []) {
        const fromType = l.from ?? l.sourceType ?? l.source?.objectType;
        const toType = l.to ?? l.targetType ?? l.target?.objectType;
        if (fromType) {
          if (!linksBySource.has(fromType)) linksBySource.set(fromType, []);
          linksBySource.get(fromType).push({ apiName: l.apiName, targetType: toType ?? null });
        }
      }

      const allowedObjectTypes = (scope.allowedObjectTypes ?? []).filter(name => {
        const obj = objectMap.get(name);
        return Boolean(obj) && obj.renderHints?.visibility !== 'hidden';
      });
      const allowedObjectSet = new Set(allowedObjectTypes);

      // 1. Scoped Object Query tool (Palantir OMCP Object Reader)
      const queryObjectsName = `${scope.prefix}query_objects`;
      tools.push({
        name: queryObjectsName,
        description: `[${scope.label} · Object Reader] Query authorized ${scope.id} objects with equality filters, sorting, field projection, or pagination. Strictly scoped to App-approved ObjectTypes (${allowedObjectTypes.join(', ')}).`,
        inputSchema: {
          type: 'object',
          properties: {
            objectType: {
              type: 'string',
              enum: allowedObjectTypes,
              description: `Authorized ${scope.id} ObjectType to query.`,
            },
            where: {
              type: 'object',
              description: 'Optional exact-match property filter map (e.g. { "status": "active" }).',
              additionalProperties: { type: ['string', 'number', 'boolean', 'null'] },
            },
            filter: {
              type: 'object',
              description:
                'Optional structured Foundry filter expression for range/contains/logical conditions.',
              additionalProperties: true,
            },
            orderBy: {
              type: 'array',
              maxItems: 5,
              items: {
                type: 'object',
                properties: {
                  property: { type: 'string' },
                  direction: { type: 'string', enum: ['asc', 'desc'] },
                },
                required: ['property'],
                additionalProperties: false,
              },
            },
            select: {
              type: 'array',
              maxItems: 30,
              items: { type: 'string' },
              description: 'Optional list of property names to project.',
            },
            limit: {
              type: 'integer',
              minimum: 1,
              maximum: 100,
              default: 25,
            },
            cursor: {
              type: 'string',
              description: 'Optional pagination cursor returned by a previous call.',
            },
            _scenarioId: {
              type: 'string',
              format: 'uuid',
              description: 'Optional Scenario UUID.',
            },
          },
          required: ['objectType'],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      });
      routes.set(queryObjectsName, {
        kind: 'query_objects',
        ontKey,
        allowedObjectSet,
      });

      // 2. Scoped Single Object + Link Traversal tool
      const getObjectName = `${scope.prefix}get_object`;
      tools.push({
        name: getObjectName,
        description: `[${scope.label} · Object Reader] Read one authorized ${scope.id} object by { objectType, id }, optionally traversing specified outgoing Link apiNames in the same call.`,
        inputSchema: {
          type: 'object',
          properties: {
            objectType: {
              type: 'string',
              enum: allowedObjectTypes,
              description: `Authorized ${scope.id} ObjectType.`,
            },
            id: {
              type: 'string',
              minLength: 1,
              maxLength: 200,
              description: 'Primary key / object ID.',
            },
            followLinks: {
              type: 'array',
              maxItems: 10,
              items: { type: 'string', minLength: 1 },
              description:
                'Optional list of outgoing Link apiNames to traverse and return alongside the object.',
            },
            _scenarioId: {
              type: 'string',
              format: 'uuid',
              description: 'Optional Scenario UUID.',
            },
          },
          required: ['objectType', 'id'],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      });
      routes.set(getObjectName, {
        kind: 'get_object',
        ontKey,
        allowedObjectSet,
      });

      // 3. Compiled Strongly-Typed Query Function Tools
      const compiledQueries = [];
      for (const fnApiName of scope.exposedQueries ?? []) {
        const fn = functionMap.get(fnApiName);
        if (!fn) throw new Error(`App Scope references unknown query function ${scope.id}.${fnApiName}`);
        const toolName = `${scope.prefix}${fn.apiName}`;
        const restricted = restrictedQueriesSet.has(fn.apiName);
        tools.push({
          name: toolName,
          description: `[${scope.label} · Query] ${fn.description ?? `Execute ${scope.id} query function ${fn.apiName}.`}`,
          inputSchema: compileQueryInputSchema(fn.parameters),
          annotations: { readOnlyHint: true, idempotentHint: true },
        });
        routes.set(toolName, {
          kind: 'query_function',
          ontKey,
          functionName: fn.apiName,
          restricted,
        });
        compiledQueries.push({
          tool: toolName,
          apiName: fn.apiName,
          description: fn.description ?? '',
          restricted,
        });
      }

      // 4. Compiled Strongly-Typed Action Type Tools
      const compiledActions = [];
      for (const actApiName of scope.exposedActions ?? []) {
        const act = actionMap.get(actApiName);
        if (!act) throw new Error(`App Scope references unknown action type ${scope.id}.${actApiName}`);
        const backingFn = functionMap.get(act.function ?? act.apiName);
        const rawParams = act.parameters ?? backingFn?.parameters;
        const toolName = `${scope.prefix}${act.apiName}`;
        tools.push({
          name: toolName,
          description: `[${scope.label} · Action] ${act.description ?? `Apply governed ${scope.id} action ${act.apiName}.`}`,
          inputSchema: compileActionInputSchema(rawParams),
          annotations: {
            readOnlyHint: false,
            destructiveHint: /^(Cancel|Drop|Revoke|Reject|Retract)/.test(act.apiName),
            idempotentHint: false,
          },
        });
        routes.set(toolName, {
          kind: 'action',
          ontKey,
          actionName: act.apiName,
          rawParams,
        });
        compiledActions.push({
          tool: toolName,
          apiName: act.apiName,
          description: act.description ?? '',
        });
      }

      catalogMeta[ontKey] = {
        id: doc.id ?? scope.id,
        version: doc.version ?? ontRaw.version ?? null,
        digest: ontRaw.digest ?? null,
        label: scope.label,
        prefix: scope.prefix,
        allowedObjectTypes: allowedObjectTypes.map(name => {
          const obj = objectMap.get(name);
          return {
            apiName: name,
            description: obj?.description ?? '',
            properties: Object.keys(obj?.properties ?? {}),
            outgoingLinks: (linksBySource.get(name) ?? [])
              .filter(l => !l.targetType || allowedObjectSet.has(l.targetType))
              .map(l => l.apiName),
          };
        }),
        queryTools: compiledQueries,
        actionTools: compiledActions,
      };
    }

    compiledCache = { cacheKey, tools, routes, catalogMeta };
    return compiledCache;
  }

  function checkToolDiscoveryPermission(toolName, route, principal) {
    if (!principal || !VALID_ROLE_SET.has(principal.role)) {
      return { allowed: false, reason: 'Unauthenticated or invalid caller role' };
    }
    if (principal.deniedTools.has('*') || principal.deniedTools.has(toolName)) {
      return {
        allowed: false,
        reason: `Forbidden (403): tool '${toolName}' is denied for caller '${principal.clientId}'`,
      };
    }
    if (
      principal.allowedTools !== null &&
      !principal.allowedTools.has('*') &&
      !principal.allowedTools.has(toolName)
    ) {
      return {
        allowed: false,
        reason: `Forbidden (403): tool '${toolName}' is not in allowedTools for caller '${principal.clientId}'`,
      };
    }
    if (route.ontKey && !principal.ontologies.includes(route.ontKey)) {
      return {
        allowed: false,
        reason: `Forbidden (403): caller '${principal.clientId}' (role '${principal.role}') is not authorized for ontology '${route.ontKey}'`,
      };
    }
    if (principal.role === 'viewer') {
      if (route.kind === 'action') {
        return {
          allowed: false,
          reason: `Forbidden (403): role 'viewer' is read-only and cannot execute action tool '${toolName}'`,
        };
      }
      if (route.kind === 'query_function' && route.restricted) {
        return {
          allowed: false,
          reason: `Forbidden (403): role 'viewer' is not authorized to execute restricted query '${toolName}'`,
        };
      }
    }
    return { allowed: true, reason: null };
  }

  function getToolsForPrincipal(principal, catalog = getCompiledCatalog()) {
    const visible = [];
    for (const tool of catalog.tools) {
      const route = catalog.routes.get(tool.name);
      if (!route) continue;
      const perm = checkToolDiscoveryPermission(tool.name, route, principal);
      if (!perm.allowed) continue;

      if (tool.name === 'mdn_ontology_overview') {
        const enumValues = ['all', ...principal.ontologies];
        visible.push({
          ...tool,
          inputSchema: {
            ...tool.inputSchema,
            properties: {
              ...tool.inputSchema.properties,
              ontology: {
                ...tool.inputSchema.properties.ontology,
                enum: enumValues,
              },
            },
          },
        });
        continue;
      }

      if (route.kind === 'action' && principal.role === 'reviewer' && !principal.allowLiveActions) {
        visible.push({
          ...tool,
          inputSchema: compileActionInputSchema(route.rawParams, { requireScenarioId: true }),
        });
        continue;
      }

      visible.push(tool);
    }
    return visible;
  }

  function emitToolAudit({ principal, tool, ontology, upstreamAliasUsed, allowed, isError, args }) {
    auditLogger({
      event: 'mdn_omcp_tool_call',
      timestamp: new Date().toISOString(),
      clientId: principal?.clientId ?? null,
      role: principal?.role ?? null,
      tool,
      ontology: ontology ?? null,
      upstreamAliasUsed: upstreamAliasUsed ?? null,
      allowed,
      isError,
      args: redactSecrets(args),
    });
  }

  async function handleToolCall(name, rawArgs = {}, principal) {
    const args = isPlainObject(rawArgs) ? rawArgs : {};
    if (!principal || !VALID_ROLE_SET.has(principal.role)) {
      const res = jsonTextResult(
        { status: 401, error: 'Unauthorized: valid caller principal is required.' },
        true,
      );
      emitToolAudit({
        principal,
        tool: name,
        ontology: null,
        upstreamAliasUsed: null,
        allowed: false,
        isError: true,
        args,
      });
      return res;
    }

    const catalog = getCompiledCatalog();
    const route = catalog.routes.get(name);
    if (!route) {
      const res = jsonTextResult(
        {
          status: 403,
          error: `Tool "${name}" is not exposed in this Palantir OMCP App Scope. Call tools/list or mdn_ontology_overview to view authorized domain tools.`,
        },
        true,
      );
      emitToolAudit({
        principal,
        tool: name,
        ontology: null,
        upstreamAliasUsed: null,
        allowed: false,
        isError: true,
        args,
      });
      return res;
    }

    const perm = checkToolDiscoveryPermission(name, route, principal);
    if (!perm.allowed) {
      const res = jsonTextResult(
        {
          status: 403,
          code: 'FORBIDDEN_TOOL',
          error: perm.reason,
        },
        true,
      );
      emitToolAudit({
        principal,
        tool: name,
        ontology: route.ontKey ?? null,
        upstreamAliasUsed: null,
        allowed: false,
        isError: true,
        args,
      });
      return res;
    }

    const activePort = getActivePort();
    const auditCtx = { upstreamAliasUsed: null };

    try {
      if (route.kind === 'whoami') {
        const effectiveTools = getToolsForPrincipal(principal, catalog).map(t => t.name);
        const res = jsonTextResult({
          architecture: 'palantir-omcp',
          gateway: {
            name: 'mdn',
            version: '2.0.0',
            endpoint: `http://${config.host}:${activePort}/mcp`,
          },
          tokenAlias: principal.alias,
          caller: callerSummary(principal),
          effectiveToolCount: effectiveTools.length,
          effectiveTools,
        });
        emitToolAudit({
          principal,
          tool: name,
          ontology: null,
          upstreamAliasUsed: null,
          allowed: true,
          isError: false,
          args,
        });
        return res;
      }

      if (route.kind === 'overview') {
        const filter = args.ontology ?? 'all';
        if (filter !== 'all' && !VALID_ONTOLOGY_SET.has(filter)) {
          const res = jsonTextResult(
            {
              status: 400,
              error: `Invalid ontology filter "${String(filter)}". Expected "all", "company", or "personal".`,
            },
            true,
          );
          emitToolAudit({
            principal,
            tool: name,
            ontology: String(filter),
            upstreamAliasUsed: null,
            allowed: false,
            isError: true,
            args,
          });
          return res;
        }
        if (filter !== 'all' && !principal.ontologies.includes(filter)) {
          const res = jsonTextResult(
            {
              status: 403,
              code: 'FORBIDDEN_ONTOLOGY',
              error: `Forbidden (403): caller '${principal.clientId}' (role '${principal.role}') is not authorized for ontology '${filter}'.`,
            },
            true,
          );
          emitToolAudit({
            principal,
            tool: name,
            ontology: filter,
            upstreamAliasUsed: null,
            allowed: false,
            isError: true,
            args,
          });
          return res;
        }

        const includeProps = args.includePropertyDetails !== false;
        const keys = filter === 'all' ? [...principal.ontologies] : [filter];
        const healthEntries = await Promise.all(
          keys.map(async k => [k, await fetchUpstreamHealth(config.upstreams[k])]),
        );
        const healthByKey = Object.fromEntries(healthEntries);
        const visibleToolSet = new Set(getToolsForPrincipal(principal, catalog).map(t => t.name));
        const ontologies = {};
        for (const k of keys) {
          const m = catalog.catalogMeta[k];
          ontologies[k] = {
            id: m.id,
            version: m.version,
            label: m.label,
            namespacePrefix: m.prefix,
            health: healthByKey[k],
            objectTypes: includeProps
              ? m.allowedObjectTypes
              : m.allowedObjectTypes.map(o => ({ apiName: o.apiName, description: o.description })),
            queryTools: m.queryTools
              .filter(qt => visibleToolSet.has(qt.tool))
              .map(({ tool, apiName, description }) => ({ tool, apiName, description })),
            actionTools: m.actionTools.filter(at => visibleToolSet.has(at.tool)),
          };
        }
        const res = jsonTextResult({
          architecture: 'palantir-omcp',
          gateway: {
            name: 'mdn',
            version: '2.0.0',
            endpoint: `http://${config.host}:${activePort}/mcp`,
          },
          caller: callerSummary(principal),
          totalTools: visibleToolSet.size,
          ontologies,
        });
        emitToolAudit({
          principal,
          tool: name,
          ontology: filter,
          upstreamAliasUsed: null,
          allowed: true,
          isError: false,
          args,
        });
        return res;
      }

      if (route.kind === 'action' && principal.role === 'reviewer' && !principal.allowLiveActions) {
        if (typeof args._scenarioId !== 'string' || args._scenarioId.trim().length === 0) {
          const res = jsonTextResult(
            {
              status: 403,
              code: 'SCENARIO_ID_REQUIRED',
              error: `Forbidden (403): role 'reviewer' requires a non-empty '_scenarioId' to stage action '${name}' and cannot mutate live state directly.`,
            },
            true,
          );
          emitToolAudit({
            principal,
            tool: name,
            ontology: route.ontKey,
            upstreamAliasUsed: null,
            allowed: false,
            isError: true,
            args,
          });
          return res;
        }
      }

      const up = config.upstreams[route.ontKey];

      if (route.kind === 'query_objects') {
        const objectType = args.objectType;
        if (!route.allowedObjectSet.has(objectType)) {
          const res = jsonTextResult(
            {
              status: 403,
              error: `ObjectType "${objectType}" is not allowed in this OMCP App Scope for ${route.ontKey}.`,
              allowedObjectTypes: [...route.allowedObjectSet],
            },
            true,
          );
          emitToolAudit({
            principal,
            tool: name,
            ontology: route.ontKey,
            upstreamAliasUsed: null,
            allowed: false,
            isError: true,
            args,
          });
          return res;
        }
        const query = { type: objectType };
        if (isPlainObject(args.where)) query.where = args.where;
        if (isPlainObject(args.filter)) query.filter = args.filter;
        if (Array.isArray(args.orderBy) && args.orderBy.length) query.orderBy = args.orderBy;
        if (Array.isArray(args.select) && args.select.length) query.select = args.select;
        query.limit = typeof args.limit === 'number' ? args.limit : 25;
        if (typeof args.cursor === 'string' && args.cursor) query.cursor = args.cursor;

        const upstreamArgs = { query };
        if (typeof args._scenarioId === 'string') upstreamArgs.scenarioId = args._scenarioId;
        const result = await callUpstreamMcp(
          up,
          'tools/call',
          { name: 'query_ontology', arguments: upstreamArgs },
          principal,
          auditCtx,
        );
        emitToolAudit({
          principal,
          tool: name,
          ontology: route.ontKey,
          upstreamAliasUsed: auditCtx.upstreamAliasUsed,
          allowed: true,
          isError: Boolean(result?.isError),
          args,
        });
        return result;
      }

      if (route.kind === 'get_object') {
        const objectType = args.objectType;
        const id = args.id;
        if (!route.allowedObjectSet.has(objectType)) {
          const res = jsonTextResult(
            {
              status: 403,
              error: `ObjectType "${objectType}" is not allowed in this OMCP App Scope for ${route.ontKey}.`,
              allowedObjectTypes: [...route.allowedObjectSet],
            },
            true,
          );
          emitToolAudit({
            principal,
            tool: name,
            ontology: route.ontKey,
            upstreamAliasUsed: null,
            allowed: false,
            isError: true,
            args,
          });
          return res;
        }
        const readArgs = { object: { type: objectType, id } };
        if (typeof args._scenarioId === 'string') readArgs.scenarioId = args._scenarioId;
        const objRes = await callUpstreamMcp(
          up,
          'tools/call',
          { name: 'ontology_read_object', arguments: readArgs },
          principal,
          auditCtx,
        );
        if (objRes?.isError || !Array.isArray(args.followLinks) || args.followLinks.length === 0) {
          emitToolAudit({
            principal,
            tool: name,
            ontology: route.ontKey,
            upstreamAliasUsed: auditCtx.upstreamAliasUsed,
            allowed: true,
            isError: Boolean(objRes?.isError),
            args,
          });
          return objRes;
        }

        const linksOut = {};
        for (const linkName of args.followLinks.slice(0, 10)) {
          const followArgs = { object: { type: objectType, id }, link: linkName };
          if (typeof args._scenarioId === 'string') followArgs.scenarioId = args._scenarioId;
          const lr = await callUpstreamMcp(
            up,
            'tools/call',
            { name: 'ontology_follow_links', arguments: followArgs },
            principal,
            auditCtx,
          );
          const parsed = parseUpstreamTextJson(lr);
          if (lr?.isError) {
            linksOut[linkName] = { error: parsed };
          } else if (Array.isArray(parsed?.items)) {
            linksOut[linkName] = parsed.items.filter(
              item => !item?.type || route.allowedObjectSet.has(item.type),
            );
          } else if (Array.isArray(parsed)) {
            linksOut[linkName] = parsed.filter(
              item => !item?.type || route.allowedObjectSet.has(item.type),
            );
          } else {
            linksOut[linkName] = parsed;
          }
        }
        const res = jsonTextResult({
          object: parseUpstreamTextJson(objRes),
          links: linksOut,
        });
        emitToolAudit({
          principal,
          tool: name,
          ontology: route.ontKey,
          upstreamAliasUsed: auditCtx.upstreamAliasUsed,
          allowed: true,
          isError: false,
          args,
        });
        return res;
      }

      if (route.kind === 'query_function') {
        const { _scenarioId, ...fnInput } = args;
        const upstreamArgs = {
          function: route.functionName,
          input: fnInput,
        };
        if (typeof _scenarioId === 'string') upstreamArgs.scenarioId = _scenarioId;
        const result = await callUpstreamMcp(
          up,
          'tools/call',
          { name: 'evaluate_ontology', arguments: upstreamArgs },
          principal,
          auditCtx,
        );
        emitToolAudit({
          principal,
          tool: name,
          ontology: route.ontKey,
          upstreamAliasUsed: auditCtx.upstreamAliasUsed,
          allowed: true,
          isError: Boolean(result?.isError),
          args,
        });
        return result;
      }

      if (route.kind === 'action') {
        const { _requestId, _scenarioId, ...actionInput } = args;
        const requestId =
          typeof _requestId === 'string' && _requestId.trim().length > 0
            ? _requestId.trim()
            : `mdn-omcp-${randomUUID()}`;
        const upstreamArgs = {
          action: route.actionName,
          input: actionInput,
          requestId,
        };
        if (typeof _scenarioId === 'string') upstreamArgs.scenarioId = _scenarioId;
        const result = await callUpstreamMcp(
          up,
          'tools/call',
          { name: 'apply_ontology_action', arguments: upstreamArgs },
          principal,
          auditCtx,
        );
        emitToolAudit({
          principal,
          tool: name,
          ontology: route.ontKey,
          upstreamAliasUsed: auditCtx.upstreamAliasUsed,
          allowed: true,
          isError: Boolean(result?.isError),
          args,
        });
        return result;
      }

      const unsupported = jsonTextResult(
        { status: 400, error: `Unsupported route kind for ${name}` },
        true,
      );
      emitToolAudit({
        principal,
        tool: name,
        ontology: route.ontKey ?? null,
        upstreamAliasUsed: null,
        allowed: false,
        isError: true,
        args,
      });
      return unsupported;
    } catch (err) {
      if (err instanceof GatewayAuthzError) {
        const denied = jsonTextResult(
          {
            status: err.status,
            code: err.code,
            error: err.message,
          },
          true,
        );
        emitToolAudit({
          principal,
          tool: name,
          ontology: route.ontKey ?? null,
          upstreamAliasUsed: auditCtx.upstreamAliasUsed,
          allowed: false,
          isError: true,
          args,
        });
        return denied;
      }
      emitToolAudit({
        principal,
        tool: name,
        ontology: route.ontKey ?? null,
        upstreamAliasUsed: auditCtx.upstreamAliasUsed,
        allowed: true,
        isError: true,
        args,
      });
      throw err;
    }
  }

  async function handleJsonRpcMessage(msg, principal) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') {
      return {
        jsonrpc: '2.0',
        id: msg?.id ?? null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
      };
    }
    const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
    if (!hasId) return null;

    try {
      switch (msg.method) {
        case 'initialize': {
          const reqVer = msg.params?.protocolVersion;
          const supported = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
          return {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: supported.has(reqVer) ? reqVer : '2025-03-26',
              capabilities: { tools: { listChanged: true } },
              serverInfo: { name: 'mdn', version: '2.0.0' },
              instructions: SERVER_INSTRUCTIONS,
            },
          };
        }
        case 'ping':
          return { jsonrpc: '2.0', id: msg.id, result: {} };
        case 'tools/list': {
          const catalog = getCompiledCatalog();
          const tools = getToolsForPrincipal(principal, catalog);
          return { jsonrpc: '2.0', id: msg.id, result: { tools } };
        }
        case 'tools/call': {
          const result = await handleToolCall(
            msg.params?.name,
            msg.params?.arguments ?? {},
            principal,
          );
          return { jsonrpc: '2.0', id: msg.id, result };
        }
        case 'resources/list':
          return { jsonrpc: '2.0', id: msg.id, result: { resources: [] } };
        case 'resources/templates/list':
          return { jsonrpc: '2.0', id: msg.id, result: { resourceTemplates: [] } };
        case 'prompts/list':
          return { jsonrpc: '2.0', id: msg.id, result: { prompts: [] } };
        default:
          return {
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32601, message: `Method not found: ${msg.method}` },
          };
      }
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
      };
    }
  }

  const server = createServer(async (req, res) => {
    try {
      if (!isAllowedHost(req.headers.host)) {
        sendJson(res, 403, { error: 'Forbidden Host header' });
        return;
      }

      const activePort = getActivePort();
      const url = new URL(req.url ?? '/', `http://${config.host}:${activePort}`);

      if (url.pathname === '/health' && req.method === 'GET') {
        const auth = inspectAuth(req);
        if (auth.status !== 'authenticated' || !auth.principal) {
          const [company, personal] = await Promise.all([
            fetchUpstreamHealth(config.upstreams.company),
            fetchUpstreamHealth(config.upstreams.personal),
          ]);
          const allOk = company.ok && personal.ok;
          sendJson(res, allOk ? 200 : 503, {
            ok: allOk,
            service: 'mdn-mcp',
            status: allOk ? 'ok' : 'degraded',
          });
          return;
        }

        const principal = auth.principal;
        const catalog = getCompiledCatalog();
        const keys = [...principal.ontologies];
        const healthPairs = await Promise.all(
          keys.map(async k => [k, await fetchUpstreamHealth(config.upstreams[k])]),
        );
        const ontologies = {};
        for (const [k, h] of healthPairs) {
          ontologies[k] = {
            ontology: catalog.catalogMeta[k].id,
            version: catalog.catalogMeta[k].version,
            ...h,
          };
        }
        const scopedOk = keys.every(k => ontologies[k].ok);
        sendJson(res, scopedOk ? 200 : 503, {
          ok: scopedOk,
          service: 'mdn-mcp',
          status: scopedOk ? 'ok' : 'degraded',
          architecture: 'palantir-omcp',
          version: '2.0.0',
          endpoint: `http://${config.host}:${activePort}/mcp`,
          caller: callerSummary(principal),
          compiledTools: getToolsForPrincipal(principal, catalog).length,
          ontologies,
        });
        return;
      }

      if (url.pathname !== '/mcp') {
        sendJson(res, 404, { error: 'Not found' });
        return;
      }

      if (req.method === 'GET') {
        res.writeHead(405, { Allow: 'POST, DELETE' });
        res.end();
        return;
      }

      if (req.method === 'DELETE') {
        const auth = inspectAuth(req);
        if (auth.status === 'invalid_principal' || auth.status === 'error') {
          sendJson(res, auth.httpStatus ?? 403, { error: auth.error ?? 'Forbidden' });
          return;
        }
        if (auth.status !== 'authenticated' || !auth.principal) {
          sendJson(
            res,
            401,
            { error: 'Unauthorized' },
            { 'www-authenticate': 'Bearer realm="mdn-mcp"' },
          );
          return;
        }
        res.writeHead(204);
        res.end();
        return;
      }

      if (req.method !== 'POST') {
        res.writeHead(405, { Allow: 'POST, DELETE' });
        res.end();
        return;
      }

      const auth = inspectAuth(req);
      if (auth.status === 'invalid_principal' || auth.status === 'error') {
        sendJson(res, auth.httpStatus ?? 403, { error: auth.error ?? 'Forbidden' });
        return;
      }
      if (auth.status !== 'authenticated' || !auth.principal) {
        sendJson(
          res,
          401,
          { error: 'Unauthorized: Bearer token required' },
          { 'www-authenticate': 'Bearer realm="mdn-mcp"' },
        );
        return;
      }
      const principal = auth.principal;

      let rawBody;
      try {
        rawBody = await readRequestBody(req);
      } catch (err) {
        sendJson(res, err?.statusCode ?? 400, {
          error: err instanceof Error ? err.message : 'Bad request',
        });
        return;
      }

      let parsed;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        sendJson(res, 400, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error: invalid JSON' },
        });
        return;
      }

      if (Array.isArray(parsed)) {
        if (parsed.length === 0) {
          sendJson(res, 400, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Empty batch request' },
          });
          return;
        }
        const results = (
          await Promise.all(parsed.map(m => handleJsonRpcMessage(m, principal)))
        ).filter(Boolean);
        if (results.length === 0) {
          res.writeHead(202);
          res.end();
          return;
        }
        sendJson(res, 200, results);
        return;
      }

      const response = await handleJsonRpcMessage(parsed, principal);
      if (response === null) {
        res.writeHead(202);
        res.end();
        return;
      }
      sendJson(res, 200, response);
    } catch (err) {
      sendJson(res, 500, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32603, message: err instanceof Error ? err.message : 'Internal error' },
      });
    }
  });

  function listen(port = config.port, host = config.host) {
    // Warm-compile on boot to fail fast if ontology.json or app-scopes.json is malformed
    const initialCatalog = getCompiledCatalog();
    return new Promise((resolveListen, rejectListen) => {
      const onError = err => {
        server.off('listening', onListening);
        rejectListen(err);
      };
      const onListening = () => {
        server.off('error', onError);
        const boundPort = getActivePort();
        resolveListen({
          host,
          port: boundPort,
          baseUrl: `http://${host}:${boundPort}`,
          mcpUrl: `http://${host}:${boundPort}/mcp`,
          healthUrl: `http://${host}:${boundPort}/health`,
          compiledTools: initialCatalog.tools.length,
        });
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });
  }

  function close() {
    return new Promise((resolveClose, rejectClose) => {
      if (!server.listening) {
        resolveClose();
        return;
      }
      server.close(err => (err ? rejectClose(err) : resolveClose()));
    });
  }

  return {
    server,
    config,
    authenticateRequest,
    getCompiledCatalog,
    getToolsForPrincipal,
    getUpstreamToken,
    handleToolCall,
    handleJsonRpcMessage,
    listen,
    close,
  };
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isDirectExecution()) {
  const gw = createGatewayServer();
  gw.listen()
    .then(info => {
      console.log(
        JSON.stringify({
          event: 'mdn_omcp_gateway_start',
          architecture: 'palantir-omcp',
          host: info.host,
          port: info.port,
          mcpUrl: info.mcpUrl,
          compiledTools: info.compiledTools,
        }),
      );
    })
    .catch(err => {
      console.error(err instanceof Error ? err.stack ?? err.message : String(err));
      process.exit(1);
    });
}
