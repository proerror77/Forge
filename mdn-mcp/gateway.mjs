import { Agent as HttpAgent, createServer, request as httpRequest } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import { createOAuth21Controller } from './oauth21.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const COMPRESSION_MIN_BYTES = 1024;
const DEFAULT_HEALTH_CACHE_TTL_MS = 3_000;
const DEFAULT_HEALTH_PROBE_TIMEOUT_MS = 5_000;
const DEFAULT_UPSTREAM_TIMEOUT_MS = 60_000;
const DEFAULT_UPSTREAM_KEEPALIVE_MS = 30_000;
const DEFAULT_UPSTREAM_MAX_SOCKETS = 64;
const DEFAULT_UPSTREAM_MAX_FREE_SOCKETS = 16;
const MAX_COMPILED_CATALOG_CACHE = 8;
const DEFAULT_HANDOFF_MAX_PER_CLIENT_PER_HOUR = 10;
const DEFAULT_HANDOFF_MAX_GLOBAL_PER_HOUR = 20;
const DEFAULT_HANDOFF_DEDUPE_WINDOW_MS = 1800_000;
const HANDOFF_RATE_WINDOW_MS = 3600_000;
const HANDOFF_MIN_RETENTION_MS = 24 * 3600_000;
const HANDOFF_DEGRADED_WARN_INTERVAL_MS = 60_000;

export const VALID_ROLES = Object.freeze(['viewer', 'reviewer', 'operator']);
export const VALID_ONTOLOGIES = Object.freeze(['company', 'personal']);
export const DEFAULT_RESTRICTED_QUERIES = Object.freeze(['GetExecutiveOverviewIncludingRestricted']);
const SCENARIO_SUBMISSION_ACTIONS = new Set(['SubmitScenarioReview', 'SubmitScenarioReviewForMerge']);

const VALID_ROLE_SET = new Set(VALID_ROLES);
const VALID_ONTOLOGY_SET = new Set(VALID_ONTOLOGIES);
const SECRET_KEY_RE = /token|secret|password|authorization|api[_-]?key|credential|cookie|private[_-]?key/i;
const SECRET_VALUE_RE = /^(Bearer\s+\S+|mdn_mcp_\S+|(?:mdn|pers)_[A-Za-z0-9_-]{24,})/i;
const RESTRICTED_PA_CLIENT_RE = /^(pa-|crm-sync|geo-bot)|-reviewer$/i;

// 点读和重查询各自限流，健康探针、写入和场景操作不占读取名额。
const HEAVY_READS = new Set([
  'query_ontology', 'evaluate_ontology', 'query_ontology_sql', 'ontology_semantic_search',
  'ontology_follow_links', 'ontology_evaluate_set', 'ontology_aggregate_set',
]);
const READ_CONCURRENCY = 2;
const READ_PER_CLIENT = 12;
const POINT_CONCURRENCY = 8;
const POINT_PER_CLIENT = 64;
// 每域每类保留两份单客户等候额度，单个请求体最多 4 MiB。
const QUEUED_BYTES_PER_CLIENT = 2 * MAX_BODY_BYTES;
const READ_QUEUE_WAIT_MS = 2_000;

class ReadBusyError extends Error {}

class ReadQueue {
  active = 0;
  clients = new Map();
  queued = 0;
  bytes = 0;

  constructor(concurrency, perClient) {
    this.concurrency = concurrency;
    this.perClient = perClient;
  }

  async acquire(ctx, clientId) {
    const { request } = ctx;
    if (request?.response.destroyed) throw new Error('Client disconnected');
    if (this.active < this.concurrency) {
      this.active++;
      return;
    }
    const started = performance.now();
    const deadline = Math.min(
      started + READ_QUEUE_WAIT_MS - ctx.queueWaitMs,
      ctx.linkDeadline ?? request?.deadline ?? Infinity,
    );
    const client = this.clients.get(clientId) ?? { waiting: new Set(), bodies: new Map(), bytes: 0 };
    // 同一 HTTP 批次在该队列只计一次请求体，最后一项离开时归还。
    const body = request?.response;
    const refs = client.bodies.get(body) ?? 0;
    const bytes = request?.bodyBytes ?? 0;
    if (deadline <= started || client.waiting.size >= this.perClient || this.queued >= 2 * this.perClient ||
        (!refs && (client.bytes + bytes > QUEUED_BYTES_PER_CLIENT || this.bytes + bytes > 2 * QUEUED_BYTES_PER_CLIENT))) {
      throw new ReadBusyError();
    }
    ctx.queued = true;
    try {
      await new Promise((resolve, reject) => {
        const finish = error => {
          if (!client.waiting.delete(waiter)) return;
          clearTimeout(timer);
          request?.pending.delete(cancel);
          this.queued--;
          const remaining = client.bodies.get(body) - 1;
          if (remaining) client.bodies.set(body, remaining);
          else {
            client.bodies.delete(body);
            client.bytes -= bytes;
            this.bytes -= bytes;
          }
          if (!client.waiting.size) this.clients.delete(clientId);
          if (error) reject(error);
          else resolve();
        };
        const cancel = () => finish(new Error('Client disconnected'));
        const waiter = { deadline, finish };
        const timer = setTimeout(() => finish(new ReadBusyError()), Math.ceil(deadline - started));
        this.clients.set(clientId, client);
        client.bodies.set(body, refs + 1);
        if (!refs) {
          client.bytes += bytes;
          this.bytes += bytes;
        }
        this.queued++;
        client.waiting.add(waiter);
        request?.pending.add(cancel);
      });
    } finally {
      ctx.queueWaitMs += performance.now() - started;
    }
  }

  release() {
    // 身份间轮转，同一身份按到达顺序。定时器即使延迟，也不派发过期项。
    while (this.clients.size) {
      const [id, client] = this.clients.entries().next().value;
      const waiter = client.waiting.values().next().value;
      if (performance.now() >= waiter.deadline) {
        waiter.finish(new ReadBusyError());
        continue;
      }
      waiter.finish();
      if (client.waiting.size) {
        this.clients.delete(id);
        this.clients.set(id, client);
      }
      return;
    }
    this.active--;
  }
}

export class GatewayAuthzError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'GatewayAuthzError';
    this.status = status;
    this.code = code;
  }
}

// 不在初始化说明里硬编码其他域或调用方已被禁用的工具。
function ontologyInstructions(principal, visible, catalog) {
  const names = new Set(visible.map(tool => tool.name));
  const domains = principal.ontologies.map(key => {
    const { id, version, prefix } = catalog.catalogMeta[key];
    return `${prefix}* ${id} ${version}`;
  });
  return [
    `MDN Ontology MCP. Authorized namespaces: ${domains.join(', ') || 'none'}.`,
    names.has('mdn_ontology_overview')
      ? 'Start each task with mdn_ontology_overview for its namespace. Check the active definition, object and interface attributes, named link paths and permitted actions before choosing a tool.'
      : 'Start each task by inspecting tools/list and the object bindings of the permitted tools.',
    'Read the current target and relevant linked facts before an action. Never guess a path or act on missing evidence. Refresh discovery after a definition change.',
    'Use only tools listed for this caller. Keep facts isolated between namespaces.',
    principal.role === 'reviewer' && !principal.allowLiveActions
      ? 'Stage business edits in the assigned Scenario with _scenarioId and submit for independent review.' : '',
  ].filter(Boolean).join('\n');
}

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

const tokenDigest = value => createHash('sha256').update(value).digest('hex');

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

/** The ObjectType at one end of a LinkType: ends are `{ type, name, cardinality }` objects, or plain type names. */
function linkEndType(end) {
  if (typeof end === 'string') return end;
  return isPlainObject(end) ? end.type ?? end.objectType ?? null : null;
}

function linkNavigations(linkTypes) {
  const byType = new Map();
  for (const link of linkTypes) {
    const from = link.from, to = link.to;
    for (const [source, target, forward] of [[from, to, true], [to, from, false]]) {
      if (!source?.type || !source.name || !target?.type) continue;
      if (!byType.has(source.type)) byType.set(source.type, []);
      byType.get(source.type).push({
        // The catalog advertises the outgoing end of a self-link. Its inverse
        // is available explicitly by relationship name.
        apiName: forward || source.type !== target.type ? link.apiName : null,
        link: link.apiName,
        end: source.name,
        targetType: target.type,
        forward,
      });
    }
  }
  return byType;
}

/**
 * Identifiers of an Ontology SQL query, in order: double-quoted identifiers unescaped, bare words as written.
 * String literals and comments are skipped, so values and remarks never count as table names.
 */
export function sqlIdentifierTokens(sql) {
  const tokens = [];
  const re = /'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\/|"((?:[^"]|"")*)"|([A-Za-z_][A-Za-z0-9_$]*)/g;
  let m;
  while ((m = re.exec(sql)) !== null) {
    if (m[1] !== undefined) tokens.push(m[1].replace(/""/g, '"'));
    else if (m[2] !== undefined) tokens.push(m[2]);
  }
  return tokens;
}

/**
 * Tables outside the App Scope that a query names: ObjectTypes and Interfaces anywhere as identifiers, and
 * LinkTypes after `links.`. Names compare case-insensitively, so a match can only over-block. This check runs before
 * the upstream call so out-of-scope data is never read; the upstream read evidence is checked again afterwards.
 */
export function sqlAppScopeViolations(sql, route) {
  const deniedTables =
    route.deniedTableMap ?? new Map([...route.deniedTableNames].map(n => [n.toLowerCase(), n]));
  const deniedLinks =
    route.deniedLinkMap ?? new Map([...route.deniedLinkNames].map(n => [n.toLowerCase(), n]));
  const tokens = sqlIdentifierTokens(sql).map(t => t.toLowerCase());
  const hits = new Set();
  tokens.forEach((t, i) => {
    if (deniedTables.has(t)) hits.add(deniedTables.get(t));
    const next = tokens[i + 1];
    if (t === 'links' && next !== undefined && deniedLinks.has(next)) hits.add(`links.${deniedLinks.get(next)}`);
  });
  return [...hits];
}

/** Read evidence an upstream Ontology SQL answer reports outside the App Scope; missing evidence counts as outside. */
export function sqlEvidenceViolations(evidence, route) {
  if (!isPlainObject(evidence)) return ['(upstream read evidence missing)'];
  const list = value => (Array.isArray(value) ? value.map(String) : []);
  return [
    ...list(evidence.objectTypes).filter(t => !route.allowedObjectSet.has(t)),
    ...list(evidence.interfaces).filter(t => !route.allowedInterfaceSet.has(t)),
    ...list(evidence.linkTypes).filter(t => !route.allowedLinkSet.has(t)).map(t => `links.${t}`),
  ];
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

export function selectContentEncoding(acceptEncodingHeader) {
  if (typeof acceptEncodingHeader !== 'string' || !acceptEncodingHeader.trim()) return null;
  let brQ = null;
  let gzipQ = null;
  let wildcardQ = null;
  for (const part of acceptEncodingHeader.split(',')) {
    const segments = part.trim().split(';');
    const coding = segments[0]?.trim().toLowerCase();
    if (!coding) continue;
    let q = 1;
    let validQ = true;
    for (let i = 1; i < segments.length; i++) {
      const [k, v] = segments[i].split('=');
      if (k?.trim().toLowerCase() === 'q') {
        const parsed = Number(v?.trim());
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
          validQ = false;
        } else {
          q = parsed;
        }
      }
    }
    if (!validQ) continue;
    if (coding === 'br') brQ = q;
    else if (coding === 'gzip') gzipQ = q;
    else if (coding === '*') wildcardQ = q;
  }
  const effectiveBr = brQ !== null ? brQ : wildcardQ ?? 0;
  const effectiveGzip = gzipQ !== null ? gzipQ : wildcardQ ?? 0;
  if (effectiveBr <= 0 && effectiveGzip <= 0) return null;
  return effectiveBr >= effectiveGzip ? 'br' : 'gzip';
}

function mergeVaryHeader(existingVary, token) {
  if (!existingVary) return token;
  const parts = String(existingVary)
    .split(',')
    .map(p => p.trim())
    .filter(Boolean);
  if (parts.some(p => p.toLowerCase() === token.toLowerCase() || p === '*')) {
    return parts.join(', ');
  }
  parts.push(token);
  return parts.join(', ');
}

function sendJson(res, status, data, extraHeaders = {}, req = null, { compressionMinBytes = COMPRESSION_MIN_BYTES } = {}) {
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
    'access-control-allow-headers': 'Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id',
    'access-control-expose-headers': 'WWW-Authenticate, Mcp-Session-Id',
    ...extraHeaders,
  };

  const contentTypeKey = Object.keys(headers).find(k => k.toLowerCase() === 'content-type');
  const contentTypeVal = contentTypeKey ? String(headers[contentTypeKey]).toLowerCase() : '';
  const hasContentEncoding = Object.keys(headers).some(k => k.toLowerCase() === 'content-encoding');
  const isEventStream = contentTypeVal.startsWith('text/event-stream');

  let payload = Buffer.from(JSON.stringify(data), 'utf8');

  if (!isEventStream && !hasContentEncoding) {
    const varyKey = Object.keys(headers).find(k => k.toLowerCase() === 'vary');
    headers[varyKey ?? 'vary'] = mergeVaryHeader(varyKey ? headers[varyKey] : null, 'Accept-Encoding');

    if (req && payload.length >= compressionMinBytes) {
      const encoding = selectContentEncoding(req.headers?.['accept-encoding']);
      if (encoding === 'br') {
        const compressed = brotliCompressSync(payload, {
          params: {
            [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
            [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
            [zlibConstants.BROTLI_PARAM_SIZE_HINT]: payload.length,
          },
        });
        if (compressed.length < payload.length) {
          payload = compressed;
          headers['content-encoding'] = 'br';
        }
      } else if (encoding === 'gzip') {
        const compressed = gzipSync(payload, { level: 6 });
        if (compressed.length < payload.length) {
          payload = compressed;
          headers['content-encoding'] = 'gzip';
        }
      }
    }
  }

  headers['content-length'] = String(payload.length);
  res.writeHead(status, headers);
  res.end(payload);
}

function parsePositiveInt(raw, fallback) {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'string' && raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function nonEmptyTrimmed(...candidates) {
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

class CorruptHandoffStateError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CorruptHandoffStateError';
  }
}

export function computeHandoffContentHash(principal, args = {}) {
  const tuple = [
    principal?.clientId || 'unknown',
    String(args.ontology || 'company'),
    String(args.subject || '').trim().slice(0, 140),
    String(args.message || '').trim().slice(0, 3000),
    String(args.relatedObjectType || '-'),
    String(args.relatedObjectId || '-'),
    String(args.scenarioId || '-'),
  ];
  return createHash('sha256').update(JSON.stringify(tuple), 'utf8').digest('hex');
}

function createPersistentHandoffGuard({
  stateFile,
  maxPerClientPerHour,
  maxGlobalPerHour,
  dedupeWindowMs,
  nowFn = () => Date.now(),
  warnFn = msg => console.error(msg),
}) {
  function emptyState() {
    return {
      version: 1,
      updatedAt: null,
      globalDeliveries: [],
      clientDeliveries: Object.create(null),
      dedupe: Object.create(null),
    };
  }

  function cloneState(st) {
    const clientDeliveries = Object.create(null);
    for (const [cid, arr] of Object.entries(st.clientDeliveries)) {
      clientDeliveries[cid] = [...arr];
    }
    const dedupe = Object.create(null);
    for (const [h, rec] of Object.entries(st.dedupe)) {
      dedupe[h] = { ...rec };
    }
    return {
      version: 1,
      updatedAt: st.updatedAt ?? null,
      globalDeliveries: [...st.globalDeliveries],
      clientDeliveries,
      dedupe,
    };
  }

  function validateAndNormalizeState(parsed) {
    if (!isPlainObject(parsed)) {
      throw new CorruptHandoffStateError('Handoff guard state root must be a JSON object');
    }
    if (parsed.globalDeliveries !== undefined && !Array.isArray(parsed.globalDeliveries)) {
      throw new CorruptHandoffStateError('Invalid globalDeliveries array');
    }
    if (parsed.clientDeliveries !== undefined && !isPlainObject(parsed.clientDeliveries)) {
      throw new CorruptHandoffStateError('Invalid clientDeliveries object');
    }
    if (parsed.dedupe !== undefined && !isPlainObject(parsed.dedupe)) {
      throw new CorruptHandoffStateError('Invalid dedupe object');
    }

    const globalDeliveries = (parsed.globalDeliveries ?? []).filter(
      ts => typeof ts === 'number' && Number.isFinite(ts),
    );
    const clientDeliveries = Object.create(null);
    for (const [cid, list] of Object.entries(parsed.clientDeliveries ?? {})) {
      if (!Array.isArray(list)) {
        throw new CorruptHandoffStateError(`Invalid clientDeliveries entry for '${cid}'`);
      }
      const valid = list.filter(ts => typeof ts === 'number' && Number.isFinite(ts));
      if (valid.length > 0) clientDeliveries[cid] = valid;
    }
    const dedupe = Object.create(null);
    for (const [hash, rec] of Object.entries(parsed.dedupe ?? {})) {
      if (
        !isPlainObject(rec) ||
        typeof rec.handoffId !== 'string' ||
        typeof rec.firstDeliveredAt !== 'string' ||
        typeof rec.deliveredAtMs !== 'number' ||
        !Number.isFinite(rec.deliveredAtMs)
      ) {
        throw new CorruptHandoffStateError(`Invalid dedupe entry for '${hash.slice(0, 16)}'`);
      }
      dedupe[hash] = {
        handoffId: rec.handoffId,
        firstDeliveredAt: rec.firstDeliveredAt,
        deliveredAtMs: rec.deliveredAtMs,
        clientId: typeof rec.clientId === 'string' ? rec.clientId : 'unknown',
      };
    }

    return {
      version: 1,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
      globalDeliveries,
      clientDeliveries,
      dedupe,
    };
  }

  let fallbackState = emptyState();
  let inMemoryFallbackActive = false;
  let lastDegradedWarnKey = null;
  let lastDegradedWarnAtMs = -Infinity;

  function warnDegradedOnce(key, message, nowMs) {
    if (
      lastDegradedWarnKey === key &&
      nowMs - lastDegradedWarnAtMs < HANDOFF_DEGRADED_WARN_INTERVAL_MS
    ) {
      return;
    }
    lastDegradedWarnKey = key;
    lastDegradedWarnAtMs = nowMs;
    warnFn(message);
  }

  function backupCorruptStateFile(err, nowMs) {
    let isRegularFile = false;
    try {
      isRegularFile = lstatSync(stateFile).isFile();
    } catch {
      isRegularFile = false;
    }
    if (!isRegularFile) {
      warnDegradedOnce(
        'corrupt_non_regular_file',
        `[mdn-mcp] Warning: handoff guard state path (${stateFile}) is not a regular file; refusing to rename and using in-memory fallback.`,
        nowMs,
      );
      return { backedUp: false, backupPath: null };
    }

    let backupPath = `${stateFile}.corrupt.${nowMs}`;
    if (existsSync(backupPath)) {
      backupPath = `${backupPath}.${randomUUID().slice(0, 8)}`;
    }
    try {
      renameSync(stateFile, backupPath);
      warnFn(
        `[mdn-mcp] Warning: handoff guard state file corrupt or unreadable (${stateFile}): ${
          err instanceof Error ? err.message : String(err)
        }; backed up to ${backupPath} and recovered with empty state.`,
      );
      return { backedUp: true, backupPath };
    } catch (renameErr) {
      warnDegradedOnce(
        `corrupt_backup_failed:${renameErr?.code ?? 'ERR'}`,
        `[mdn-mcp] Warning: handoff guard state file corrupt (${stateFile}): ${
          err instanceof Error ? err.message : String(err)
        }; backup rename failed (${
          renameErr instanceof Error ? renameErr.message : String(renameErr)
        }); continuing with in-memory fallback guard.`,
        nowMs,
      );
      return { backedUp: false, backupPath };
    }
  }

  function writeJsonAtomic0600(data, nowMs) {
    mkdirSync(dirname(stateFile), { recursive: true, mode: 0o700 });
    const tmp = `${stateFile}.tmp.${process.pid}.${nowMs}.${randomUUID().slice(0, 8)}`;
    try {
      writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, stateFile);
    } catch (err) {
      try {
        if (existsSync(tmp)) unlinkSync(tmp);
      } catch {}
      throw err;
    }
  }

  function pruneState(state, nowMs) {
    const retentionMs = Math.max(HANDOFF_MIN_RETENTION_MS, dedupeWindowMs);
    const cutoff = nowMs - retentionMs;
    state.globalDeliveries = state.globalDeliveries.filter(ts => ts > cutoff);
    for (const [cid, arr] of Object.entries(state.clientDeliveries)) {
      const kept = arr.filter(ts => ts > cutoff);
      if (kept.length > 0) state.clientDeliveries[cid] = kept;
      else delete state.clientDeliveries[cid];
    }
    for (const [hash, rec] of Object.entries(state.dedupe)) {
      if (rec.deliveredAtMs <= cutoff) {
        delete state.dedupe[hash];
      }
    }
    state.updatedAt = new Date(nowMs).toISOString();
    return state;
  }

  function loadState(nowMs = nowFn()) {
    if (inMemoryFallbackActive) {
      return cloneState(fallbackState);
    }

    let st;
    try {
      st = lstatSync(stateFile);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        fallbackState = emptyState();
        return emptyState();
      }
      inMemoryFallbackActive = true;
      warnDegradedOnce(
        `stat_failed:${err?.code ?? 'ERR'}`,
        `[mdn-mcp] Warning: failed to inspect handoff guard state file (${stateFile}): ${
          err instanceof Error ? err.message : String(err)
        }; keeping in-memory fallback guard.`,
        nowMs,
      );
      return cloneState(fallbackState);
    }

    if (!st.isFile()) {
      inMemoryFallbackActive = true;
      warnDegradedOnce(
        'not_regular_file',
        `[mdn-mcp] Warning: handoff guard state path (${stateFile}) is not a regular file; refusing to rename and keeping in-memory fallback guard.`,
        nowMs,
      );
      return cloneState(fallbackState);
    }

    let raw;
    try {
      raw = readFileSync(stateFile, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') {
        fallbackState = emptyState();
        return emptyState();
      }
      inMemoryFallbackActive = true;
      warnDegradedOnce(
        `read_failed:${err?.code ?? 'ERR'}`,
        `[mdn-mcp] Warning: transient OS error reading handoff guard state file (${stateFile}): ${
          err instanceof Error ? err.message : String(err)
        }; refusing to rename and keeping in-memory fallback guard.`,
        nowMs,
      );
      return cloneState(fallbackState);
    }

    try {
      const parsed = JSON.parse(raw);
      const normalized = validateAndNormalizeState(parsed);
      fallbackState = cloneState(normalized);
      return normalized;
    } catch (err) {
      if (err instanceof SyntaxError || err instanceof CorruptHandoffStateError) {
        const { backedUp } = backupCorruptStateFile(err, nowMs);
        if (backedUp) {
          fallbackState = emptyState();
          inMemoryFallbackActive = false;
          return emptyState();
        }
        inMemoryFallbackActive = true;
        return cloneState(fallbackState);
      }
      inMemoryFallbackActive = true;
      warnDegradedOnce(
        `load_unexpected:${err?.code ?? 'ERR'}`,
        `[mdn-mcp] Warning: unexpected error loading handoff guard state file (${stateFile}): ${
          err instanceof Error ? err.message : String(err)
        }; keeping in-memory fallback guard.`,
        nowMs,
      );
      return cloneState(fallbackState);
    }
  }

  // Load existing state on startup so corrupt files are recovered proactively
  loadState(nowFn());

  function check({ clientId, contentHash, nowMs = nowFn() }) {
    const state = loadState(nowMs);
    const existing = Object.hasOwn(state.dedupe, contentHash)
      ? state.dedupe[contentHash]
      : undefined;
    if (existing && nowMs - existing.deliveredAtMs < dedupeWindowMs) {
      return {
        allowed: false,
        kind: 'deduplicated',
        previousHandoffId: existing.handoffId,
        firstDeliveredAt: existing.firstDeliveredAt,
      };
    }

    const clientEntries = Object.hasOwn(state.clientDeliveries, clientId)
      ? state.clientDeliveries[clientId]
      : [];
    const clientRecent = clientEntries.filter(ts => nowMs - ts < HANDOFF_RATE_WINDOW_MS);
    if (clientRecent.length >= maxPerClientPerHour) {
      return {
        allowed: false,
        kind: 'rate_limit_client',
        count: clientRecent.length,
        limit: maxPerClientPerHour,
      };
    }

    const globalRecent = state.globalDeliveries.filter(ts => nowMs - ts < HANDOFF_RATE_WINDOW_MS);
    if (globalRecent.length >= maxGlobalPerHour) {
      return {
        allowed: false,
        kind: 'rate_limit_global',
        count: globalRecent.length,
        limit: maxGlobalPerHour,
      };
    }

    return { allowed: true };
  }

  function recordDelivery({ clientId, contentHash, handoffId, deliveredAtMs, deliveredAtIso }) {
    const state = loadState(deliveredAtMs);
    state.globalDeliveries.push(deliveredAtMs);
    if (
      !Object.hasOwn(state.clientDeliveries, clientId) ||
      !Array.isArray(state.clientDeliveries[clientId])
    ) {
      state.clientDeliveries[clientId] = [];
    }
    state.clientDeliveries[clientId].push(deliveredAtMs);
    state.dedupe[contentHash] = {
      handoffId,
      firstDeliveredAt: deliveredAtIso,
      deliveredAtMs,
      clientId,
    };
    pruneState(state, deliveredAtMs);
    fallbackState = cloneState(state);
    try {
      writeJsonAtomic0600(state, deliveredAtMs);
      inMemoryFallbackActive = false;
      lastDegradedWarnKey = null;
      lastDegradedWarnAtMs = -Infinity;
      return { persisted: true };
    } catch (err) {
      inMemoryFallbackActive = true;
      warnDegradedOnce(
        `persist_failed:${err?.code ?? 'ERR'}`,
        `[mdn-mcp] Warning: failed to persist handoff guard state (${stateFile}): ${
          err instanceof Error ? err.message : String(err)
        }; continuing with in-memory fallback guard.`,
        deliveredAtMs,
      );
      return { persisted: false };
    }
  }

  return {
    stateFile,
    check,
    recordDelivery,
  };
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
    overrides.upstreamTimeoutMs ?? env.MDN_MCP_UPSTREAM_TIMEOUT_MS ?? DEFAULT_UPSTREAM_TIMEOUT_MS,
  );
  const rawHealthCacheTtlMs = Number(
    overrides.healthCacheTtlMs ?? env.MDN_MCP_HEALTH_CACHE_TTL_MS ?? DEFAULT_HEALTH_CACHE_TTL_MS,
  );
  const healthCacheTtlMs =
    Number.isFinite(rawHealthCacheTtlMs) && rawHealthCacheTtlMs >= 0
      ? rawHealthCacheTtlMs
      : DEFAULT_HEALTH_CACHE_TTL_MS;
  const rawHealthProbeTimeoutMs = Number(
    overrides.healthProbeTimeoutMs ??
      env.MDN_MCP_HEALTH_PROBE_TIMEOUT_MS ??
      DEFAULT_HEALTH_PROBE_TIMEOUT_MS,
  );
  const healthProbeTimeoutMs =
    Number.isFinite(rawHealthProbeTimeoutMs) && rawHealthProbeTimeoutMs > 0
      ? rawHealthProbeTimeoutMs
      : DEFAULT_HEALTH_PROBE_TIMEOUT_MS;
  const rawCompressionMinBytes = Number(
    overrides.compressionMinBytes ?? env.MDN_MCP_COMPRESSION_MIN_BYTES ?? COMPRESSION_MIN_BYTES,
  );
  const compressionMinBytes =
    Number.isFinite(rawCompressionMinBytes) && rawCompressionMinBytes >= 0
      ? rawCompressionMinBytes
      : COMPRESSION_MIN_BYTES;
  const rawUpstreamKeepAliveMsecs = Number(
    overrides.upstreamKeepAliveMsecs ??
      env.MDN_MCP_UPSTREAM_KEEPALIVE_MS ??
      DEFAULT_UPSTREAM_KEEPALIVE_MS,
  );
  const upstreamKeepAliveMsecs =
    Number.isFinite(rawUpstreamKeepAliveMsecs) && rawUpstreamKeepAliveMsecs > 0
      ? rawUpstreamKeepAliveMsecs
      : DEFAULT_UPSTREAM_KEEPALIVE_MS;
  const rawUpstreamMaxSockets = Number(
    overrides.upstreamMaxSockets ??
      env.MDN_MCP_UPSTREAM_MAX_SOCKETS ??
      DEFAULT_UPSTREAM_MAX_SOCKETS,
  );
  const upstreamMaxSockets =
    Number.isFinite(rawUpstreamMaxSockets) && rawUpstreamMaxSockets > 0
      ? rawUpstreamMaxSockets
      : DEFAULT_UPSTREAM_MAX_SOCKETS;
  const rawUpstreamMaxFreeSockets = Number(
    overrides.upstreamMaxFreeSockets ??
      env.MDN_MCP_UPSTREAM_MAX_FREE_SOCKETS ??
      DEFAULT_UPSTREAM_MAX_FREE_SOCKETS,
  );
  const upstreamMaxFreeSockets =
    Number.isFinite(rawUpstreamMaxFreeSockets) && rawUpstreamMaxFreeSockets > 0
      ? rawUpstreamMaxFreeSockets
      : DEFAULT_UPSTREAM_MAX_FREE_SOCKETS;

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

  const publicOrigin = String(
    overrides.publicOrigin ??
      env.MDN_MCP_PUBLIC_ORIGIN ??
      `http://${host}:${port}`,
  ).replace(/\/+$/, '');
  const publicHost = new URL(publicOrigin).host.toLowerCase();
  const hermesWebhookSecretsFile = resolve(
    overrides.hermesWebhookSecretsFile ??
      env.MDN_HERMES_WEBHOOK_SECRETS_FILE ??
      join(homedir(), '.mdn-company', 'state', 'hermes-webhook-secrets.json'),
  );
  const defaultHandoffGuardStateFile = join(
    dirname(tokensFile || hermesWebhookSecretsFile || '.'),
    'state',
    'hermes-handoff-guard.json',
  );
  const handoffGuardStateFile = resolve(
    nonEmptyTrimmed(overrides.handoffGuardStateFile, env.MDN_MCP_HANDOFF_STATE_FILE) ??
      defaultHandoffGuardStateFile,
  );
  const handoffMaxPerClientPerHour = parsePositiveInt(
    overrides.handoffMaxPerClientPerHour ??
      overrides.maxPerClientPerHour ??
      env.MDN_HANDOFF_MAX_PER_HOUR,
    DEFAULT_HANDOFF_MAX_PER_CLIENT_PER_HOUR,
  );
  const handoffMaxGlobalPerHour = parsePositiveInt(
    overrides.handoffMaxGlobalPerHour ??
      overrides.maxGlobalPerHour ??
      env.MDN_HANDOFF_GLOBAL_MAX_PER_HOUR,
    DEFAULT_HANDOFF_MAX_GLOBAL_PER_HOUR,
  );
  const handoffDedupeWindowMs = parsePositiveInt(
    overrides.handoffDedupeWindowMs ??
      overrides.dedupeWindowMs ??
      env.MDN_HANDOFF_DEDUPE_WINDOW_MS,
    DEFAULT_HANDOFF_DEDUPE_WINDOW_MS,
  );

  return {
    port,
    host,
    homeDir,
    tokensFile,
    appScopesFile,
    upstreamTimeoutMs,
    healthCacheTtlMs,
    healthProbeTimeoutMs,
    compressionMinBytes,
    upstreamKeepAliveMsecs,
    upstreamMaxSockets,
    upstreamMaxFreeSockets,
    upstreams,
    publicOrigin,
    publicHost,
    hermesWebhookSecretsFile,
    handoffGuardStateFile,
    handoffMaxPerClientPerHour,
    handoffMaxGlobalPerHour,
    handoffDedupeWindowMs,
  };
}

export function createGatewayServer(options = {}) {
  const config = createGatewayConfig(options, options.env ?? process.env);
  const oauth = createOAuth21Controller({
    homeDir: config.homeDir,
    publicOrigin: config.publicOrigin,
    readRequestBody,
  });
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();
  const warnLogger =
    typeof options.warnLogger === 'function' ? options.warnLogger : msg => console.error(msg);
  const handoffGuard = createPersistentHandoffGuard({
    stateFile: config.handoffGuardStateFile,
    maxPerClientPerHour: config.handoffMaxPerClientPerHour,
    maxGlobalPerHour: config.handoffMaxGlobalPerHour,
    dedupeWindowMs: config.handoffDedupeWindowMs,
    nowFn,
    warnFn: warnLogger,
  });
  let handoffMutex = Promise.resolve();
  function withHandoffLock(fn) {
    const next = handoffMutex.then(fn, fn);
    handoffMutex = next.then(
      () => {},
      () => {},
    );
    return next;
  }
  const auditLogger =
    typeof options.auditLogger === 'function'
      ? options.auditLogger
      : entry => console.log(JSON.stringify(entry));

  // Persistent HTTP/HTTPS Keep-Alive pools for upstream Foundry gateways (:4780 / :4781) and webhooks
  const httpAgent = new HttpAgent({
    keepAlive: true,
    keepAliveMsecs: config.upstreamKeepAliveMsecs,
    maxSockets: config.upstreamMaxSockets,
    maxFreeSockets: config.upstreamMaxFreeSockets,
    scheduling: 'lifo',
  });
  const httpsAgent = new HttpsAgent({
    keepAlive: true,
    keepAliveMsecs: config.upstreamKeepAliveMsecs,
    maxSockets: config.upstreamMaxSockets,
    maxFreeSockets: config.upstreamMaxFreeSockets,
    scheduling: 'lifo',
  });

  const readTimeoutMs = Number.isFinite(config.upstreamTimeoutMs) && config.upstreamTimeoutMs > 0
    ? config.upstreamTimeoutMs : null;
  const readQueues = new Map(VALID_ONTOLOGIES.map(key => [key, new ReadQueue(READ_CONCURRENCY, READ_PER_CLIENT)]));
  const pointQueues = new Map(VALID_ONTOLOGIES.map(key => [key, new ReadQueue(POINT_CONCURRENCY, POINT_PER_CLIENT)]));
  const fileCache = new Map();
  let compiledCache = null;
  const compiledByDigest = new Map(); // releaseDigest -> compiled catalog (LRU-capped)
  const healthCache = new Map(); // ontKey -> { value, expiresAt }
  const healthEpoch = new Map(); // ontKey -> monotonically increasing invalidation epoch
  const healthInFlight = new Map(); // ontKey -> Promise<HealthStatus>
  const freshHealthInFlight = new Map(); // ontKey -> Promise<HealthStatus>

  function readJsonEntryCached(filePath) {
    const st = statSync(filePath);
    const prev = fileCache.get(filePath);
    if (
      prev &&
      prev.mtimeMs === st.mtimeMs &&
      prev.ctimeMs === st.ctimeMs &&
      prev.size === st.size
    ) {
      return prev;
    }
    const raw = readFileSync(filePath, 'utf8');
    const data = JSON.parse(raw);
    const contentDigest = createHash('sha256').update(raw, 'utf8').digest('hex');
    const entry = {
      mtimeMs: st.mtimeMs,
      ctimeMs: st.ctimeMs,
      size: st.size,
      data,
      contentDigest,
    };
    fileCache.set(filePath, entry);
    return entry;
  }

  function readJsonCached(filePath) {
    return readJsonEntryCached(filePath).data;
  }

  function getActivePort() {
    const addr = server.address();
    if (addr && typeof addr === 'object' && typeof addr.port === 'number') {
      return addr.port;
    }
    return config.port;
  }

  function isLoopbackHost(hostHeader) {
    if (!hostHeader || typeof hostHeader !== 'string') return false;
    const activePort = getActivePort();
    const allowed = new Set([
      `127.0.0.1:${activePort}`,
      `localhost:${activePort}`,
      `[::1]:${activePort}`,
    ]);
    return allowed.has(hostHeader.toLowerCase());
  }

  function isPublicHost(hostHeader) {
    if (!hostHeader || typeof hostHeader !== 'string') return false;
    const lower = hostHeader.toLowerCase().trim();
    return lower === config.publicHost || lower === `${config.publicHost}:443`;
  }

  function isAllowedHost(hostHeader) {
    return isLoopbackHost(hostHeader) || isPublicHost(hostHeader);
  }

  function isPublicRequest(req) {
    return (
      isPublicHost(req.headers.host) ||
      Boolean(req.headers['x-forwarded-for']) ||
      Boolean(req.headers['x-forwarded-host'])
    );
  }

  function applyRouteModeConstraints(principal, { requiredMode = 'default', isPublic = false } = {}) {
    if (isPublic && principal.role === 'operator') {
      throw new GatewayAuthzError(
        403,
        'OPERATOR_LOOPBACK_ONLY',
        'Forbidden (403): operator credentials are strictly loopback-only and cannot be used over public hosts',
      );
    }
    if (requiredMode === 'readonly') {
      return {
        ...principal,
        role: 'viewer',
        allowLiveActions: false,
      };
    }
    if (requiredMode === 'editor') {
      if (principal.role === 'viewer') {
        throw new GatewayAuthzError(
          403,
          'EDITOR_ROLE_REQUIRED',
          'Forbidden (403): /mdn-editor/mcp requires reviewer/editor scope; use /mdn-readonly/mcp for viewer tokens',
        );
      }
      return {
        ...principal,
        role: 'reviewer',
        allowLiveActions: false,
      };
    }
    return principal;
  }

  function inspectAuth(req, { requiredMode = 'default' } = {}) {
    const auth = req.headers.authorization;
    if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) {
      return { status: 'missing', principal: null, error: null };
    }
    const token = auth.slice('Bearer '.length).trim();
    if (!token) {
      return { status: 'missing', principal: null, error: null };
    }
    const isPublic = isPublicRequest(req);

    // 1) Check OAuth 2.1 access tokens first (mdn_oat_*)
    if (token.startsWith('mdn_oat_')) {
      const oauthRes = oauth.verifyAccessToken(token, requiredMode === 'editor' ? 'editor' : 'readonly');
      if (!oauthRes) {
        return { status: 'invalid_token', principal: null, error: 'Invalid or expired OAuth access token' };
      }
      if (oauthRes.forbidden) {
        return { status: 'invalid_principal', httpStatus: 403, principal: null, error: oauthRes.error };
      }
      try {
        const constrained = applyRouteModeConstraints(oauthRes.principal, { requiredMode, isPublic });
        return { status: 'authenticated', principal: constrained, error: null };
      } catch (err) {
        return {
          status: 'invalid_principal',
          httpStatus: err instanceof GatewayAuthzError ? err.status : 403,
          principal: null,
          error: err instanceof Error ? err.message : 'Forbidden',
        };
      }
    }

    // 2) Static Bearer tokens from ~/.mdn-mcp/tokens.json
    let match;
    try {
      const entry = readJsonEntryCached(config.tokensFile);
      // 索引随文件缓存一起失效。只索引配置中的记录，重复值沿用最后一条。
      if (!entry.tokenIndex) {
        const index = new Map();
        for (const [alias, rec] of Object.entries(entry.data?.tokens ?? {})) {
          const candidate = extractTokenValue(rec);
          if (candidate) index.set(tokenDigest(candidate), { alias, rec });
        }
        entry.tokenIndex = index;
      }
      match = entry.tokenIndex.get(tokenDigest(token));
    } catch {
      return {
        status: 'error',
        httpStatus: 503,
        principal: null,
        error: 'Gateway token store unavailable',
      };
    }

    if (!match || !safeTokenMatch(token, extractTokenValue(match.rec))) {
      return { status: 'invalid_token', principal: null, error: 'Invalid Bearer token' };
    }

    try {
      const principal = applyRouteModeConstraints(parsePrincipalFromRecord(match.alias, match.rec), {
        requiredMode,
        isPublic,
      });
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

  function invalidateUpstreamHealth(ontKey) {
    if (ontKey) {
      healthEpoch.set(ontKey, (healthEpoch.get(ontKey) ?? 0) + 1);
      healthCache.delete(ontKey);
    } else {
      for (const k of VALID_ONTOLOGIES) {
        healthEpoch.set(k, (healthEpoch.get(k) ?? 0) + 1);
      }
      healthCache.clear();
    }
  }

  function pooledHttpRequestOnce(urlStr, { method = 'GET', headers = {}, body = null, timeoutMs = 60_000 } = {}) {
    return new Promise((resolveReq, rejectReq) => {
      let target;
      try {
        target = new URL(urlStr);
      } catch (err) {
        rejectReq(err);
        return;
      }
      const isHttps = target.protocol === 'https:';
      const requestFn = isHttps ? httpsRequest : httpRequest;
      const agent = isHttps ? httpsAgent : httpAgent;
      const bodyBuf =
        body === null || body === undefined
          ? null
          : Buffer.isBuffer(body)
            ? body
            : Buffer.from(String(body), 'utf8');

      const reqHeaders = {
        connection: 'keep-alive',
        ...headers,
      };
      if (bodyBuf !== null && !Object.keys(reqHeaders).some(k => k.toLowerCase() === 'content-length')) {
        reqHeaders['content-length'] = String(bodyBuf.length);
      }

      let settled = false;
      let timer = null;
      const finishResolve = val => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolveReq(val);
      };
      const finishReject = err => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        rejectReq(err);
      };

      const req = requestFn(
        {
          protocol: target.protocol,
          hostname: target.hostname,
          port: target.port || (isHttps ? 443 : 80),
          path: `${target.pathname}${target.search}`,
          method,
          headers: reqHeaders,
          agent,
        },
        res => {
          const chunks = [];
          res.on('data', chunk => chunks.push(chunk));
          res.on('end', () => {
            const status = res.statusCode ?? 0;
            const buf = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
            finishResolve({
              ok: status >= 200 && status < 300,
              status,
              headers: res.headers,
              text: () => buf.toString('utf8'),
              json: () => JSON.parse(buf.toString('utf8')),
            });
          });
          res.on('error', err => finishReject(err));
        },
      );

      req.on('socket', socket => {
        socket.setNoDelay(true);
      });

      req.on('error', err => {
        if (err && typeof err === 'object') {
          err.reusedSocket = Boolean(req.reusedSocket);
        }
        finishReject(err);
      });

      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        timer = setTimeout(() => {
          const timeoutErr = Object.assign(
            new Error(`Upstream request timed out after ${timeoutMs}ms`),
            { name: 'TimeoutError', code: 'ETIMEDOUT' },
          );
          req.destroy(timeoutErr);
          finishReject(timeoutErr);
        }, timeoutMs);
        timer.unref?.();
      }

      if (bodyBuf !== null) {
        req.end(bodyBuf);
      } else {
        req.end();
      }
    });
  }

  async function pooledHttpRequest(urlStr, opts = {}) {
    try {
      return await pooledHttpRequestOnce(urlStr, opts);
    } catch (err) {
      if (
        opts.retryOnStaleSocket &&
        err &&
        err.reusedSocket === true &&
        (err.code === 'ECONNRESET' || err.code === 'EPIPE')
      ) {
        return await pooledHttpRequestOnce(urlStr, { ...opts, retryOnStaleSocket: false });
      }
      throw err;
    }
  }

  function recheckDispatch(up, principal, ctx, binding, write = false) {
    if (ctx.request?.response.destroyed) throw new Error('Client disconnected');
    ctx.request?.reauthorize();
    if ((write || ctx.queued || ctx.linkDeadline) &&
        (getCompiledCatalog().routes.get(ctx.tool) !== ctx.route ||
         !isDeepStrictEqual(getUpstreamToken(up, principal), binding))) {
      throw new GatewayAuthzError(403, 'FORBIDDEN_TOOL', 'Tool authorization changed');
    }
  }

  async function callUpstreamMcp(up, method, params = {}, principal, auditCtx = null) {
    const request = auditCtx?.request;
    const pointRead = params.name === 'ontology_read_object' && !auditCtx?.linkDeadline;
    const heavyRead = HEAVY_READS.has(params.name) || (params.name === 'ontology_read_object' && !pointRead);
    const queue = pointRead ? pointQueues.get(up.key) : heavyRead ? readQueues.get(up.key) : null;
    const deadline = auditCtx?.linkDeadline ?? (queue && request?.deadline);
    if (deadline && deadline <= performance.now()) throw new ReadBusyError();
    const binding = auditCtx?.linkBinding ?? getUpstreamToken(up, principal);
    if (auditCtx) auditCtx.upstreamAliasUsed = binding.upstreamAliasUsed;
    if (queue) await queue.acquire(auditCtx, principal.clientId);
    let res;
    let dispatched = false;
    try {
      if (params.name === 'ontology_read_object' && auditCtx?.linkDeadline) {
        // Probe only after admission, before the object read. A cached or in-flight probe
        // could belong to a different release window.
        if (request && auditCtx.queued) recheckDispatch(up, principal, auditCtx, binding);
        auditCtx.linkBinding = binding;
        auditCtx.linkStart = await probeUpstreamHealth(up, auditCtx.linkDeadline);
      }
      if (queue && request) recheckDispatch(up, principal, auditCtx, binding);
      if (params.name === 'apply_ontology_action' || params.name === 'create_scenario') {
        // 单独检查本次写入，不能复用发现阶段的缓存或更早开始的探针。
        const health = await probeUpstreamHealth(up, request?.deadline);
        recheckDispatch(up, principal, auditCtx, binding, true);
        const digest = auditCtx.route.definitionDigest;
        if (!health.ok || typeof digest !== 'string' || !digest.trim() || health.definitionDigest !== digest) {
          invalidateUpstreamHealth(up.key);
          throw new GatewayAuthzError(503, 'ONTOLOGY_DEFINITION_UNAVAILABLE',
            'Cannot verify the active Ontology definition. Refresh discovery before acting.');
        }
      }
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
      const now = performance.now();
      const timeoutMs = deadline ? Math.ceil(deadline - now) : config.upstreamTimeoutMs;
      if (auditCtx?.linkDeadline && timeoutMs <= 0) throw new Error('Upstream link traversal timed out');
      if (deadline && timeoutMs <= 0) throw new ReadBusyError();
      dispatched = true;
      res = await pooledHttpRequest(up.mcpUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${binding.token}`,
          'x-mdn-caller-client-id': principal.clientId,
          'x-mdn-caller-role': principal.role,
        },
        body,
        timeoutMs,
      });
    } catch (err) {
      // Active transport/timeout failure: immediately invalidate cached health so /health re-probes
      if (dispatched) invalidateUpstreamHealth(up.key);
      throw err;
    } finally {
      queue?.release();
    }

    const text = res.text();
    if (!res.ok) {
      if (res.status >= 500) {
        invalidateUpstreamHealth(up.key);
      }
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
  }

  async function probeUpstreamHealth(up, deadline = undefined) {
    const timeoutMs = Math.min(config.healthProbeTimeoutMs, (deadline ?? Infinity) - performance.now());
    if (timeoutMs <= 0) return { ok: false };
    try {
      const res = await pooledHttpRequest(up.healthUrl, {
        method: 'GET',
        headers: { accept: 'application/json' },
        timeoutMs,
        retryOnStaleSocket: deadline === undefined,
      });
      let body = null;
      try {
        body = res.json();
      } catch {
        body = null;
      }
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
    }
  }

  async function fetchUpstreamHealth(up, { fresh = false } = {}) {
    const ttlMs = config.healthCacheTtlMs;
    if (!fresh && ttlMs > 0) {
      const cached = healthCache.get(up.key);
      if (cached && cached.value.ok === true && Date.now() < cached.expiresAt) {
        return cached.value;
      }
      const inFlight = healthInFlight.get(up.key);
      if (inFlight) {
        return await inFlight;
      }
    } else if (fresh) {
      const inFlightFresh = freshHealthInFlight.get(up.key);
      if (inFlightFresh) {
        return await inFlightFresh;
      }
    } else {
      const inFlight = healthInFlight.get(up.key);
      if (inFlight) {
        return await inFlight;
      }
    }

    const startEpoch = healthEpoch.get(up.key) ?? 0;
    const probePromise = (async () => {
      const result = Object.freeze(await probeUpstreamHealth(up));
      if (result.ok && ttlMs > 0) {
        if ((healthEpoch.get(up.key) ?? 0) === startEpoch) {
          healthCache.set(up.key, { value: result, expiresAt: Date.now() + ttlMs });
        }
      } else {
        invalidateUpstreamHealth(up.key);
      }
      return result;
    })();

    healthInFlight.set(up.key, probePromise);
    if (fresh) {
      freshHealthInFlight.set(up.key, probePromise);
    }

    try {
      return await probePromise;
    } finally {
      if (healthInFlight.get(up.key) === probePromise) {
        healthInFlight.delete(up.key);
      }
      if (fresh && freshHealthInFlight.get(up.key) === probePromise) {
        freshHealthInFlight.delete(up.key);
      }
    }
  }

  function getCompiledCatalog() {
    const scopeSt = statSync(config.appScopesFile);
    const compSt = statSync(config.upstreams.company.ontologyFile);
    const persSt = statSync(config.upstreams.personal.ontologyFile);
    const statKey = `${scopeSt.mtimeMs}:${scopeSt.ctimeMs}:${scopeSt.size}|${compSt.mtimeMs}:${compSt.ctimeMs}:${compSt.size}|${persSt.mtimeMs}:${persSt.ctimeMs}:${persSt.size}`;
    if (compiledCache && compiledCache.cacheKey === statKey) {
      return compiledCache;
    }

    const scopeEntry = readJsonEntryCached(config.appScopesFile);
    const compEntry = readJsonEntryCached(config.upstreams.company.ontologyFile);
    const persEntry = readJsonEntryCached(config.upstreams.personal.ontologyFile);
    const compReleaseDigest =
      typeof compEntry.data?.digest === 'string' && compEntry.data.digest.trim().length > 0
        ? compEntry.data.digest.trim()
        : compEntry.contentDigest;
    const persReleaseDigest =
      typeof persEntry.data?.digest === 'string' && persEntry.data.digest.trim().length > 0
        ? persEntry.data.digest.trim()
        : persEntry.contentDigest;
    const releaseDigest = `${scopeEntry.contentDigest}|company:${compReleaseDigest}|personal:${persReleaseDigest}`;

    const memoized = compiledByDigest.get(releaseDigest);
    if (memoized) {
      compiledByDigest.delete(releaseDigest);
      compiledByDigest.set(releaseDigest, memoized);
      compiledCache = { ...memoized, cacheKey: statKey };
      return compiledCache;
    }

    const scopeDoc = scopeEntry.data;
    const ontEntries = { company: compEntry.data, personal: persEntry.data };
    const tools = [];
    const routes = new Map();
    const catalogMeta = {};

    tools.push({
      name: 'mdn_ontology_overview',
      description:
        'Start here before acting. Inspect authorized object and interface attributes, named directional paths, action bindings and the active release for the task namespace.',
      inputSchema: {
        type: 'object',
        properties: {
          ontology: {
            type: 'string',
            enum: ['all', 'company', 'personal'],
            description: 'Select one authorized namespace or all (default).',
          },
          includePropertyDetails: {
            type: 'boolean',
            description:
              'Include attributes, directional link paths and interface mappings for each allowed ObjectType (default true).',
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

    tools.push({
      name: 'mdn_handoff_to_hermes_pa',
      description:
        'Send a structured alert, question, or follow-up handoff directly to Sonic’s local Hermes PA (which verifies via local OMCP and reports to Sonic in Feishu DM). Safe for read-only and proposal-editor agents; never sends external client emails directly.',
      inputSchema: {
        type: 'object',
        properties: {
          subject: {
            type: 'string',
            minLength: 2,
            maxLength: 140,
            description: 'Short Chinese or English headline summarizing the issue or request.',
          },
          message: {
            type: 'string',
            minLength: 4,
            maxLength: 3000,
            description: 'Detailed observations, evidence, or requested action for Hermes PA to verify and report.',
          },
          urgency: {
            type: 'string',
            enum: ['low', 'normal', 'high'],
            default: 'normal',
            description: 'Urgency level for Sonic’s PA.',
          },
          ontology: {
            type: 'string',
            enum: ['company', 'personal', 'both'],
            default: 'company',
            description: 'Related ontology namespace.',
          },
          relatedObjectType: {
            type: 'string',
            maxLength: 80,
            description: 'Optional ObjectType name (e.g. Opportunity, OutreachThread, Task).',
          },
          relatedObjectId: {
            type: 'string',
            maxLength: 160,
            description: 'Optional Object ID related to this handoff.',
          },
          scenarioId: {
            type: 'string',
            maxLength: 80,
            description: 'Optional Scenario UUID if you staged a proposal for Sonic to review.',
          },
        },
        required: ['subject', 'message'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    });
    routes.set('mdn_handoff_to_hermes_pa', { kind: 'hermes_handoff' });

    for (const ontKey of VALID_ONTOLOGIES) {
      const scope = scopeDoc.ontologies?.[ontKey];
      const ontRaw = ontEntries[ontKey];
      const doc = ontRaw.document;

      const restrictedQueriesSet = new Set([
        ...DEFAULT_RESTRICTED_QUERIES,
        ...(Array.isArray(scope?.restrictedQueries) ? scope.restrictedQueries : []),
      ]);

      const objectMap = new Map((doc.objectTypes ?? []).map(o => [o.apiName, o]));
      const functionMap = new Map((doc.functionTypes ?? []).map(f => [f.apiName, f]));
      const actionMap = new Map((doc.actionTypes ?? []).map(a => [a.apiName, a]));
      const linksBySource = linkNavigations(doc.linkTypes ?? []);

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
                'Link apiNames or relationship names to traverse from this ObjectType. Results use the supplied names.',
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
        linksBySource,
        definitionDigest: ontRaw.digest,
      });

      // 2b. Scoped read-only Ontology SQL (native DataFusion Query Kernel). An Interface is in scope when every
      // implementing ObjectType is; a LinkType when both of its ends are.
      const implementersByInterface = new Map();
      for (const o of doc.objectTypes ?? []) {
        for (const ifaceName of Object.keys(o.interfaces ?? {})) {
          if (!implementersByInterface.has(ifaceName)) implementersByInterface.set(ifaceName, []);
          implementersByInterface.get(ifaceName).push(o.apiName);
        }
      }
      const interfaceMap = new Map((doc.interfaceTypes ?? []).map(i => [i.apiName ?? i.name, i]));
      const interfaceNames = [...interfaceMap.keys()].filter(Boolean);
      // Scenario metadata is not queryable through Ontology SQL; leave it out of the SQL tables offered.
      const scenarioMetadataTypes = new Set(implementersByInterface.get('Scenario') ?? []);
      const allowedInterfaceSet = new Set(
        interfaceNames.filter(n => {
          const impl = implementersByInterface.get(n) ?? [];
          return n !== 'Scenario' && impl.length > 0 && impl.every(t => allowedObjectSet.has(t));
        }),
      );
      const sqlObjectTypes = allowedObjectTypes.filter(t => !scenarioMetadataTypes.has(t));
      const linkEnds = l => [linkEndType(l.from ?? l.sourceType ?? l.source), linkEndType(l.to ?? l.targetType ?? l.target)];
      const allowedLinkSet = new Set(
        (doc.linkTypes ?? []).filter(l => linkEnds(l).every(t => allowedObjectSet.has(t))).map(l => l.apiName),
      );
      const sqlQueryName = `${scope.prefix}sql_query`;
      tools.push({
        name: sqlQueryName,
        description: `[${scope.label} · Ontology SQL] Run one read-only SQL SELECT (Apache DataFusion dialect) over App-approved ${scope.id} data, for counts, joins, grouping and trends. Tables: each ObjectType as "Type" (${sqlObjectTypes.join(', ')}); Interfaces as "Interface" with a "$objectType" column (${[...allowedInterfaceSet].join(', ') || 'none'}); LinkTypes as "links"."LinkType" with "from_id" and "to_id", for links whose two ends are App-approved. Double-quote type and property names. Use "parameters" with $name placeholders for values. Upstream row, property and marking security still applies.`,
        inputSchema: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              minLength: 1,
              maxLength: 65536,
              description: 'One SQL SELECT statement, e.g. SELECT "stage", count(*) AS n FROM "Opportunity" GROUP BY "stage".',
            },
            parameters: {
              type: 'object',
              description: 'Optional values for $name placeholders in the query.',
              additionalProperties: { type: ['string', 'number', 'boolean', 'null'] },
            },
            maxRows: { type: 'integer', minimum: 1, maximum: 1000, default: 200 },
            timeoutMs: { type: 'integer', minimum: 100, maximum: 30000 },
            explain: { type: 'boolean', description: 'Also return the DataFusion execution plan.' },
            _scenarioId: {
              type: 'string',
              format: 'uuid',
              description: 'Optional Scenario UUID: query the Scenario with its staged edits.',
            },
          },
          required: ['query'],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      });
      const deniedTableNames = new Set([
        ...[...objectMap.keys()].filter(n => !allowedObjectSet.has(n)),
        ...interfaceNames.filter(n => !allowedInterfaceSet.has(n)),
      ]);
      const deniedLinkNames = new Set(
        (doc.linkTypes ?? []).map(l => l.apiName).filter(n => !allowedLinkSet.has(n)),
      );
      routes.set(sqlQueryName, {
        kind: 'sql_query',
        ontKey,
        allowedObjectSet,
        allowedInterfaceSet,
        allowedLinkSet,
        deniedTableNames,
        deniedLinkNames,
        deniedTableMap: new Map([...deniedTableNames].map(n => [n.toLowerCase(), n])),
        deniedLinkMap: new Map([...deniedLinkNames].map(n => [n.toLowerCase(), n])),
      });

      // 2c. Semantic search over the App Scope's approved semantic indexes (`semanticIndexes`), each over an
      // App-approved ObjectType. Offered only when the scope approves at least one index.
      const semanticIndexes = (Array.isArray(scope.semanticIndexes) ? scope.semanticIndexes : []).filter(
        ix => isPlainObject(ix) && typeof ix.name === 'string' && ix.name && allowedObjectSet.has(ix.type),
      );
      if (semanticIndexes.length > 0) {
        const semanticSearchName = `${scope.prefix}semantic_search`;
        const indexList = semanticIndexes
          .map(ix => `${ix.name} (${ix.type}.${ix.property ?? '?'}${ix.description ? `: ${ix.description}` : ''})`)
          .join('; ');
        tools.push({
          name: semanticSearchName,
          description: `[${scope.label} · Semantic Search] Find ${scope.id} objects whose indexed text is closest in meaning to a natural-language query (Chinese or English), ranked by similarity score. Use it when exact filters do not fit, e.g. "who asked about pricing last month". Indexes: ${indexList}.`,
          inputSchema: {
            type: 'object',
            properties: {
              index: {
                type: 'string',
                enum: semanticIndexes.map(ix => ix.name),
                description: 'Semantic index to search.',
              },
              text: {
                type: 'string',
                minLength: 1,
                maxLength: 4000,
                description: 'Natural-language query.',
              },
              limit: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
              _scenarioId: {
                type: 'string',
                format: 'uuid',
                description: 'Optional Scenario UUID: search the Scenario with its staged edits.',
              },
            },
            required: ['index', 'text'],
            additionalProperties: false,
          },
          annotations: { readOnlyHint: true, idempotentHint: true },
        });
        routes.set(semanticSearchName, {
          kind: 'semantic_search',
          ontKey,
          allowedObjectSet,
          indexes: new Map(semanticIndexes.map(ix => [ix.name, ix])),
        });
      }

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
        const bindings = Object.fromEntries(Object.entries({ ...act.objectParameters, ...act.objectListParameters })
          .filter(([, type]) => allowedObjectSet.has(type) || allowedInterfaceSet.has(type)));
        const targets = Object.entries(bindings).map(([param, type]) => `${param} → ${type}`);
        if (allowedObjectSet.has(act.result?.type)) targets.push(`result → ${act.result.type}`);
        const tool = {
          name: toolName,
          description: `[${scope.label} · Action] ${act.description ?? `Apply governed ${scope.id} action ${act.apiName}.`}` +
            (targets.length ? ` Verify bindings before acting (${targets.join(', ')}).` : ''),
          inputSchema: compileActionInputSchema(rawParams),
          annotations: {
            readOnlyHint: false,
            destructiveHint: /^(Cancel|Drop|Revoke|Reject|Retract)/.test(act.apiName),
            idempotentHint: false,
          },
        };
        tools.push(tool);
        const reviewerTool = SCENARIO_SUBMISSION_ACTIONS.has(act.apiName)
          ? tool
          : {
              ...tool,
              inputSchema: compileActionInputSchema(rawParams, { requireScenarioId: true }),
            };
        routes.set(toolName, {
          kind: 'action',
          ontKey,
          actionName: act.apiName,
          definitionDigest: ontRaw.digest,
          rawParams,
          reviewerTool,
        });
        compiledActions.push({
          tool: toolName,
          apiName: act.apiName,
          description: act.description ?? '',
          bindings,
        });
      }

      // 5. Scenario Staging Lifecycle Tools (for reviewer / operator roles; blocked for viewer)
      const createScenarioName = `${scope.prefix}create_scenario`;
      tools.push({
        name: createScenarioName,
        description: `[${scope.label} · Scenario Staging] Create a new isolated Scenario UUID so you can stage Action proposals (pass the returned scenarioId as '_scenarioId' to ${scope.prefix}* Action tools) for Sonic to review and approve.`,
        inputSchema: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              minLength: 2,
              maxLength: 120,
              description: 'Short descriptive name for this proposed change set.',
            },
            description: {
              type: 'string',
              maxLength: 1000,
              description: 'Optional rationale / context explaining why this proposal is being staged.',
            },
          },
          required: ['name'],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      });
      routes.set(createScenarioName, { kind: 'scenario_op', ontKey, upstreamTool: 'create_scenario', definitionDigest: ontRaw.digest });

      const listScenariosName = `${scope.prefix}list_scenarios`;
      tools.push({
        name: listScenariosName,
        description: `[${scope.label} · Scenario Staging] List active Scenarios in ${scope.id}.`,
        inputSchema: {
          type: 'object',
          properties: {
            cursor: { type: 'string', description: 'Optional pagination cursor.' },
          },
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      });
      routes.set(listScenariosName, { kind: 'scenario_op', ontKey, upstreamTool: 'list_scenarios' });

      const inspectScenarioName = `${scope.prefix}inspect_scenario`;
      tools.push({
        name: inspectScenarioName,
        description: `[${scope.label} · Scenario Staging] Inspect staged changes inside a ${scope.id} Scenario by scenarioId.`,
        inputSchema: {
          type: 'object',
          properties: {
            scenarioId: { type: 'string', format: 'uuid', description: 'Scenario UUID to inspect.' },
          },
          required: ['scenarioId'],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      });
      routes.set(inspectScenarioName, { kind: 'scenario_op', ontKey, upstreamTool: 'inspect_scenario' });

      catalogMeta[ontKey] = {
        id: doc.id ?? scope.id,
        version: doc.version ?? ontRaw.version ?? null,
        digest: ontRaw.digest ?? null,
        label: scope.label,
        prefix: scope.prefix,
        allowedObjectTypes: allowedObjectTypes.map(name => {
          const obj = objectMap.get(name);
          const properties = Object.keys(obj.properties ?? {}).filter(key => obj.properties[key]?.renderHints?.visibility !== 'hidden');
          const paths = (linksBySource.get(name) ?? []).filter(l => allowedObjectSet.has(l.targetType))
            .map(({ link, end, targetType, forward }) => ({ link, end, targetType, direction: forward ? 'out' : 'in' }));
          // 单个可见实现的映射不代表有权查询该接口的所有实现。
          const interfaces = Object.create(null);
          for (const [iface, mapping] of Object.entries(obj.interfaces ?? {})) {
            const def = interfaceMap.get(iface);
            if (!def || def.renderHints?.visibility === 'hidden') continue;
            interfaces[iface] = {
              properties: Object.fromEntries(Object.entries(mapping.properties ?? {})
                .filter(([key, field]) => Object.hasOwn(def.properties ?? {}, key) && properties.includes(field))),
              links: Object.fromEntries(Object.entries(mapping.links ?? {})
                .filter(([key, end]) => Object.hasOwn(def.links ?? {}, key) && paths.some(path => path.end === end))),
              actions: Object.fromEntries(Object.entries(mapping.actions ?? {})
                .filter(([key, value]) => Object.hasOwn(def.actions ?? {}, key) && actionMap.has(value.action))
                .map(([key, value]) => [key, scope.prefix + value.action])),
            };
          }
          return {
            apiName: name, description: obj.description ?? '', properties,
            outgoingLinks: paths.filter(path => path.direction === 'out').map(path => path.link),
            paths, interfaces,
          };
        }),
        queryTools: compiledQueries,
        actionTools: compiledActions,
        sqlTool: sqlQueryName,
        sqlInterfaces: [...allowedInterfaceSet],
        semanticTool: semanticIndexes.length > 0 ? `${scope.prefix}semantic_search` : null,
        semanticIndexes: semanticIndexes.map(ix => ({ name: ix.name, objectType: ix.type, property: ix.property ?? null })),
      };
    }

    const compiled = { releaseDigest, tools, routes, catalogMeta };
    compiledByDigest.set(releaseDigest, compiled);
    if (compiledByDigest.size > MAX_COMPILED_CATALOG_CACHE) {
      const oldestKey = compiledByDigest.keys().next().value;
      if (oldestKey !== undefined) compiledByDigest.delete(oldestKey);
    }
    compiledCache = { ...compiled, cacheKey: statKey };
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
      if (route.kind === 'action' || route.kind === 'scenario_op' || route.kind === 'hermes_handoff') {
        return {
          allowed: false,
          reason: `Forbidden (403): role 'viewer' is read-only and cannot execute tool '${toolName}'`,
        };
      }
    }
    // Upstream PA profiles enforce their row policies and property redactions per known read tool, and the company
    // policy denies Ontology SQL to them; SQL is offered to operators, who are loopback-only.
    if (principal.role !== 'operator' && route.kind === 'sql_query') {
      return {
        allowed: false,
        reason: `Forbidden (403): Ontology SQL tool '${toolName}' is available to the operator role only`,
      };
    }
    // Semantic results come back as whole objects outside the PA profiles' per-tool redaction; operators only.
    if (principal.role !== 'operator' && route.kind === 'semantic_search') {
      return {
        allowed: false,
        reason: `Forbidden (403): semantic search tool '${toolName}' is available to the operator role only`,
      };
    }
    if (principal.role !== 'operator' && route.kind === 'query_function' && route.restricted) {
      return {
        allowed: false,
        reason: `Forbidden (403): role '${principal.role}' is not authorized to execute restricted query '${toolName}'`,
      };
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

      if (
        route.kind === 'action' &&
        principal.role === 'reviewer' &&
        !principal.allowLiveActions &&
        !SCENARIO_SUBMISSION_ACTIONS.has(route.actionName)
      ) {
        visible.push(
          route.reviewerTool ?? {
            ...tool,
            inputSchema: compileActionInputSchema(route.rawParams, { requireScenarioId: true }),
          },
        );
        continue;
      }

      visible.push(tool);
    }
    return visible;
  }

  function writeToolAudit(ctx, { principal, tool, ontology, upstreamAliasUsed, allowed, isError, args }) {
    auditLogger({
      event: 'mdn_omcp_tool_call',
      durationMs: Math.round(performance.now() - ctx.started),
      queueWaitMs: Math.round(ctx.queueWaitMs + ctx.batchWaitMs),
      overloaded: ctx.overloaded,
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

  async function handleToolCall(name, rawArgs = {}, principal, request) {
    const args = isPlainObject(rawArgs) ? rawArgs : {};
    const now = performance.now();
    const started = request?.batchStarted ?? now;
    const auditCtx = {
      started, batchWaitMs: now - started, queueWaitMs: 0, overloaded: false, upstreamAliasUsed: null,
      request,
    };
    const emitToolAudit = entry => writeToolAudit(auditCtx, entry);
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
    auditCtx.tool = name;
    auditCtx.route = route;
    // 目录刷新后，延后执行的读取不能改为其他操作或切到另一域。
    if (!route || (request?.expectedRoute && route !== request.expectedRoute)) {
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
          const canNavigate = visibleToolSet.has(m.prefix + 'get_object') || visibleToolSet.has(m.sqlTool);
          const canReadObjects = canNavigate || visibleToolSet.has(m.prefix + 'query_objects');
          ontologies[k] = {
            id: m.id,
            version: m.version,
            label: m.label,
            namespacePrefix: m.prefix,
            health: healthByKey[k],
            definitionDigest: m.digest,
            objectTypes: !canReadObjects ? [] : m.allowedObjectTypes.map(o => {
              if (!includeProps) return { apiName: o.apiName, description: o.description };
              const interfaces = Object.fromEntries(Object.entries(o.interfaces).map(([key, mapping]) => [
                key, { ...mapping, links: canNavigate ? mapping.links : {}, actions: Object.fromEntries(Object.entries(mapping.actions)
                  .filter(([, tool]) => visibleToolSet.has(tool))) },
              ]));
              return { ...o, interfaces, ...(!canNavigate && { paths: [], outgoingLinks: [] }) };
            }),
            queryTools: m.queryTools
              .filter(qt => visibleToolSet.has(qt.tool))
              .map(({ tool, apiName, description }) => ({ tool, apiName, description })),
            actionTools: m.actionTools.filter(at => visibleToolSet.has(at.tool)),
            sqlTool: visibleToolSet.has(m.sqlTool)
              ? { tool: m.sqlTool, interfaces: m.sqlInterfaces }
              : null,
            semanticSearchTool: m.semanticTool && visibleToolSet.has(m.semanticTool)
              ? { tool: m.semanticTool, indexes: m.semanticIndexes }
              : null,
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

      if (
        route.kind === 'action' &&
        principal.role === 'reviewer' &&
        !principal.allowLiveActions &&
        !SCENARIO_SUBMISSION_ACTIONS.has(route.actionName)
      ) {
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
        const navigations = route.linksBySource.get(objectType) ?? [];
        const names = Array.isArray(args.followLinks) ? args.followLinks.slice(0, 10) : [];
        const links = [...new Set(names)].map(linkName => {
          const matches = navigations.filter(link => link.apiName === linkName || link.end === linkName);
          if (matches.length > 1 || (matches.length && navigations.filter(link => link.end === matches[0].end).length > 1)) {
            return { linkName, error: { status: 400, error: `Ambiguous relationship ${objectType}.${linkName}` } };
          }
          const [navigation] = matches;
          if (!navigation || !route.allowedObjectSet.has(navigation.targetType)) {
            return { linkName, error: { status: 400, error: `Unknown or unavailable relationship ${objectType}.${linkName}` } };
          }
          return { linkName, navigation };
        });
        if (links.some(link => link.navigation)) {
          // One budget for both release probes, the object and all of its relationships.
          auditCtx.linkDeadline = request?.deadline ?? (performance.now() + (readTimeoutMs ?? Infinity));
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
        if (objRes?.isError || !links.length) {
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

        const start = auditCtx.linkStart;
        const canFollow = start?.ok && route.definitionDigest && start.definitionDigest === route.definitionDigest;
        const follow = async ({ linkName, navigation, error }) => {
          if (error) return [linkName, { error }];
          if (!canFollow) {
            return [linkName, { error: { status: 503, error: 'Link schema does not match the active Ontology release' } }];
          }
          const followArgs = { object: { type: objectType, id }, link: navigation.end };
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
            return [linkName, { error: parsed }];
          }
          const items = Array.isArray(parsed) ? parsed : parsed?.items;
          if (!Array.isArray(items)) {
            return [linkName, { error: { status: 502, error: 'Invalid upstream relationship response' } }];
          }
          return [linkName, items.filter(item => (item?.ref?.type ?? item?.type) === navigation.targetType)];
        };
        const linkEntries = [];
        for (const link of links) linkEntries.push(await follow(link));
        // Discard the entire traversal if either the definition or its active release changed.
        // Older hosts may omit the release ID on both probes, but must still prove the digest.
        const end = canFollow ? await probeUpstreamHealth(up, auditCtx.linkDeadline) : null;
        const changed = canFollow && (!end.ok || start.releaseId !== end.releaseId ||
          start.definitionDigest !== end.definitionDigest || performance.now() >= auditCtx.linkDeadline);
        if (changed) invalidateUpstreamHealth(up.key);
        const res = changed
          ? jsonTextResult({
              status: 503, code: 'ONTOLOGY_RELEASE_CHANGED', retryable: true,
              error: 'Could not verify a single Ontology release for the object and its links. Retry later.',
            }, true)
          : jsonTextResult({ object: parseUpstreamTextJson(objRes), links: Object.fromEntries(linkEntries) });
        emitToolAudit({
          principal,
          tool: name,
          ontology: route.ontKey,
          upstreamAliasUsed: auditCtx.upstreamAliasUsed,
          allowed: true,
          isError: Boolean(res.isError),
          args,
        });
        return res;
      }

      if (route.kind === 'semantic_search') {
        const ix = typeof args.index === 'string' ? route.indexes.get(args.index) : undefined;
        const text = typeof args.text === 'string' ? args.text.trim() : '';
        if (!ix || !text) {
          emitToolAudit({
            principal,
            tool: name,
            ontology: route.ontKey,
            upstreamAliasUsed: null,
            allowed: false,
            isError: true,
            args,
          });
          return jsonTextResult(
            {
              status: ix ? 400 : 403,
              code: ix ? 'SEMANTIC_TEXT_REQUIRED' : 'SEMANTIC_INDEX_NOT_IN_SCOPE',
              error: ix
                ? 'A non-empty search text is required.'
                : `Semantic index "${String(args.index)}" is not approved in this OMCP App Scope for ${route.ontKey}.`,
              indexes: [...route.indexes.keys()],
            },
            true,
          );
        }
        const upstreamArgs = {
          name: ix.name,
          text,
          limit: Number.isInteger(args.limit) ? Math.min(Math.max(args.limit, 1), 50) : 10,
        };
        if (typeof args._scenarioId === 'string' && args._scenarioId) upstreamArgs.scenarioId = args._scenarioId;
        const result = await callUpstreamMcp(
          up,
          'tools/call',
          { name: 'ontology_semantic_search', arguments: upstreamArgs },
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
        if (result?.isError) return result;
        const parsed = parseUpstreamTextJson(result);
        const items = Array.isArray(parsed?.items) ? parsed.items : [];
        // Return only objects of App-approved ObjectTypes, whatever the index holds.
        const kept = items.filter(it => route.allowedObjectSet.has(it?.object?.ref?.type ?? it?.object?.type));
        return jsonTextResult({
          index: ix.name,
          objectType: ix.type,
          property: ix.property ?? null,
          embedding: { modelVersion: parsed?.modelVersion ?? null, dimensions: parsed?.dimensions ?? null },
          search: parsed?.search ?? null,
          backend: parsed?.backend ?? null,
          items: kept.map(it => ({ score: it.score, object: it.object, ...(it.citation ? { citation: it.citation } : {}) })),
          ...(kept.length < items.length ? { withheldOutsideAppScope: items.length - kept.length } : {}),
        });
      }

      if (route.kind === 'sql_query') {
        const query = typeof args.query === 'string' ? args.query : '';
        const scopeDenied = (code, error, extra = {}) => {
          emitToolAudit({
            principal,
            tool: name,
            ontology: route.ontKey,
            upstreamAliasUsed: auditCtx.upstreamAliasUsed,
            allowed: false,
            isError: true,
            args,
          });
          return jsonTextResult(
            {
              status: code === 'SQL_QUERY_REQUIRED' ? 400 : 403,
              code,
              error,
              allowedObjectTypes: [...route.allowedObjectSet],
              allowedInterfaces: [...route.allowedInterfaceSet],
              ...extra,
            },
            true,
          );
        };
        if (!query.trim()) return scopeDenied('SQL_QUERY_REQUIRED', 'A non-empty SQL query is required.');
        const named = sqlAppScopeViolations(query, route);
        if (named.length) {
          return scopeDenied(
            'SQL_APP_SCOPE_DENIED',
            `Query names ${route.ontKey} tables outside this OMCP App Scope: ${named.join(', ')}`,
          );
        }
        const upstreamArgs = {
          query,
          maxRows: Number.isInteger(args.maxRows) ? Math.min(Math.max(args.maxRows, 1), 1000) : 200,
        };
        if (isPlainObject(args.parameters)) upstreamArgs.parameters = args.parameters;
        if (Number.isInteger(args.timeoutMs)) upstreamArgs.timeoutMs = Math.min(Math.max(args.timeoutMs, 100), 30000);
        if (args.explain === true) upstreamArgs.explain = true;
        if (typeof args._scenarioId === 'string' && args._scenarioId) upstreamArgs.scenarioId = args._scenarioId;
        const result = await callUpstreamMcp(
          up,
          'tools/call',
          { name: 'query_ontology_sql', arguments: upstreamArgs },
          principal,
          auditCtx,
        );
        if (!result?.isError) {
          const read = sqlEvidenceViolations(parseUpstreamTextJson(result)?.readEvidence, route);
          if (read.length) {
            // Withhold the rows: the upstream read something this App Scope does not grant.
            return scopeDenied(
              'SQL_APP_SCOPE_DENIED',
              `Ontology SQL read ${route.ontKey} data outside this OMCP App Scope: ${read.join(', ')}`,
            );
          }
        }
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

      if (route.kind === 'hermes_handoff') {
        return await withHandoffLock(async () => {
          const now = nowFn();
          const key = principal.clientId || 'unknown';
          const contentHash = computeHandoffContentHash(principal, args);
          const verdict = handoffGuard.check({ clientId: key, contentHash, nowMs: now });

          if (!verdict.allowed) {
            if (verdict.kind === 'deduplicated') {
              const dedupedRes = jsonTextResult({
                ok: true,
                deduplicated: true,
                deliveredTo: 'hermes-pa',
                route: 'dots-handoff',
                previousHandoffId: verdict.previousHandoffId,
                firstDeliveredAt: verdict.firstDeliveredAt,
                contentHash: contentHash.slice(0, 16),
                note: 'Duplicate handoff suppressed within dedupe window.',
              });
              emitToolAudit({
                principal,
                tool: name,
                ontology: null,
                upstreamAliasUsed: 'hermes-webhook-deduped',
                allowed: true,
                isError: false,
                args,
              });
              return dedupedRes;
            }

            const errorMsg =
              verdict.kind === 'rate_limit_global'
                ? `Rate limit exceeded: max ${verdict.limit} Hermes PA handoffs per hour globally`
                : `Rate limit exceeded: max ${verdict.limit} Hermes PA handoffs per hour per client`;
            const limited = jsonTextResult(
              {
                status: 429,
                code: 'HANDOFF_RATE_LIMIT_EXCEEDED',
                scope: verdict.kind === 'rate_limit_global' ? 'global' : 'client',
                limit: verdict.limit,
                windowMs: HANDOFF_RATE_WINDOW_MS,
                error: errorMsg,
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
            return limited;
          }

          if (!existsSync(config.hermesWebhookSecretsFile)) {
            const missing = jsonTextResult(
              { status: 503, error: 'Hermes PA handoff bridge is not configured on this host' },
              true,
            );
            emitToolAudit({ principal, tool: name, ontology: null, upstreamAliasUsed: null, allowed: false, isError: true, args });
            return missing;
          }
          const secretsDoc = readJsonCached(config.hermesWebhookSecretsFile);
          const routeCfg = secretsDoc?.routes?.['dots-handoff'];
          if (!routeCfg?.url || !routeCfg?.secret) {
            const missing = jsonTextResult(
              { status: 503, error: 'Hermes dots-handoff webhook route is not configured' },
              true,
            );
            emitToolAudit({ principal, tool: name, ontology: null, upstreamAliasUsed: null, allowed: false, isError: true, args });
            return missing;
          }

          const handoffId = `ho-${now}-${randomUUID().slice(0, 8)}`;
          const deliveredAtIso = new Date(now).toISOString();
          const payload = {
            handoffId,
            event_type: 'dots_handoff',
            callerClientId: principal.clientId,
            callerRole: principal.role,
            authSource: principal.authSource ?? 'static_token',
            urgency: String(args.urgency || 'normal'),
            ontology: String(args.ontology || 'company'),
            subject: String(args.subject || '').trim().slice(0, 140),
            message: String(args.message || '').trim().slice(0, 3000),
            relatedObjectType: String(args.relatedObjectType || '-'),
            relatedObjectId: String(args.relatedObjectId || '-'),
            scenarioId: String(args.scenarioId || '-'),
            timestamp: deliveredAtIso,
          };
          const rawBody = JSON.stringify(payload);
          const ts = String(Math.floor(now / 1000));
          const sig = createHmac('sha256', routeCfg.secret).update(`${ts}.${rawBody}`, 'utf8').digest('hex');
          const whRes = await pooledHttpRequest(routeCfg.url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Webhook-Timestamp': ts,
              'X-Webhook-Signature-V2': sig,
              'X-Request-ID': handoffId,
              'X-Webhook-Event': 'dots_handoff',
            },
            body: rawBody,
            timeoutMs: 15_000,
          });
          const whText = whRes.text();
          if (!whRes.ok) {
            const failed = jsonTextResult(
              { status: whRes.status, error: `Hermes PA webhook rejected handoff: ${whText.slice(0, 240)}` },
              true,
            );
            emitToolAudit({ principal, tool: name, ontology: null, upstreamAliasUsed: 'hermes-webhook', allowed: true, isError: true, args });
            return failed;
          }

          handoffGuard.recordDelivery({
            clientId: key,
            contentHash,
            handoffId,
            deliveredAtMs: now,
            deliveredAtIso,
          });

          const okRes = jsonTextResult({
            ok: true,
            deliveredTo: 'hermes-pa',
            route: 'dots-handoff',
            handoffId,
            contentHash: contentHash.slice(0, 16),
            httpStatus: whRes.status,
            note: 'Message queued for Sonic’s local Hermes PA to verify via local OMCP and report in Feishu.',
          });
          emitToolAudit({ principal, tool: name, ontology: null, upstreamAliasUsed: 'hermes-webhook', allowed: true, isError: false, args });
          return okRes;
        });
      }

      if (route.kind === 'scenario_op') {
        const up = config.upstreams[route.ontKey];
        const result = await callUpstreamMcp(
          up,
          'tools/call',
          { name: route.upstreamTool, arguments: args },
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
      auditCtx.overloaded = err instanceof ReadBusyError;
      emitToolAudit({
        principal,
        tool: name,
        ontology: route.ontKey ?? null,
        upstreamAliasUsed: auditCtx.upstreamAliasUsed,
        allowed: true,
        isError: true,
        args,
      });
      if (auditCtx.overloaded) {
        return jsonTextResult({
          status: 429, code: 'ONTOLOGY_READ_BUSY', retryable: true,
          error: 'Ontology read capacity reached. Retry later.',
        }, true);
      }
      throw err;
    }
  }

  async function handleJsonRpcMessage(msg, principal, request) {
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
          const catalog = getCompiledCatalog();
          const reqVer = msg.params?.protocolVersion;
          const supported = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
          return {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: supported.has(reqVer) ? reqVer : '2025-03-26',
              capabilities: { tools: { listChanged: true } },
              serverInfo: { name: 'mdn', version: '2.0.0' },
              instructions: ontologyInstructions(principal, getToolsForPrincipal(principal, catalog), catalog),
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
            request,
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

  async function handleBatch(messages, principal, request) {
    if (messages.length <= POINT_CONCURRENCY) {
      return Promise.all(messages.map(m => handleJsonRpcMessage(m, principal, request)));
    }
    const batchStarted = performance.now();
    const results = new Array(messages.length);
    const workers = [];
    const groups = new Map();
    let routes;
    let onlyPoints = true;
    for (const [i, msg] of messages.entries()) {
      if (!routes && msg?.method === 'tools/call') {
        try {
          routes = getCompiledCatalog().routes;
        } catch {
          // 预分类只用于调度。禁用分组，由每条 RPC 自行读取当前目录、核验权限或返回错误。
          routes = new Map();
        }
      }
      const route = msg?.method === 'tools/call' && routes.get(msg.params?.name);
      const point = route?.kind === 'get_object' && !msg.params.arguments?.followLinks?.length;
      if (!point) onlyPoints = false;
      const queue = point ? pointQueues.get(route.ontKey)
        : ['get_object', 'query_objects', 'query_function', 'sql_query', 'semantic_search'].includes(route?.kind)
          ? readQueues.get(route.ontKey) : null;
      if (!queue) {
        // 写入、场景和协议消息不等待任一域的读取。
        workers.push(handleJsonRpcMessage(msg, principal, request).then(row => { results[i] = row; }));
        continue;
      }
      if (!groups.has(queue)) groups.set(queue, []);
      groups.get(queue).push({ i, route });
    }
    const deadline = request.deadline ?? (onlyPoints ? batchStarted + DEFAULT_UPSTREAM_TIMEOUT_MS : undefined);
    for (const [queue, entries] of groups) {
      // 纯点读按活动名额取下一项。混合批次多给一个工位返回原有的 429，
      // 避免整个大批次同时创建读取 Promise，也不在队列外另等一轮。
      const width = onlyPoints ? queue.concurrency : queue.concurrency + queue.perClient + 1;
      let next = 0;
      const run = async () => {
        while (!request.response.destroyed && next < entries.length) {
          const { i, route } = entries[next++];
          results[i] = await handleJsonRpcMessage(messages[i], principal, {
            ...request, expectedRoute: route, batchStarted, deadline,
          });
        }
      };
      for (let i = 0; i < Math.min(width, entries.length); i++) workers.push(run());
    }
    await Promise.all(workers);
    return results;
  }

  const server = createServer({ noDelay: true, keepAlive: true }, async (req, res) => {
    const respondJson = (status, data, extraHeaders = {}) =>
      sendJson(res, status, data, extraHeaders, req, {
        compressionMinBytes: config.compressionMinBytes,
      });

    try {
      if (!isAllowedHost(req.headers.host)) {
        respondJson(403, { error: 'Forbidden Host header' });
        return;
      }

      const activePort = getActivePort();
      const url = new URL(req.url ?? '/', `http://${config.host}:${activePort}`);
      const isPublic = isPublicRequest(req);

      // OAuth 2.1 + RFC 9728 / RFC 8414 discovery + Dynamic Client Registration
      if (await oauth.handleRequest(req, res, url)) {
        return;
      }

      if (url.pathname === '/health' && req.method === 'GET') {
        const freshParam = url.searchParams.get('fresh');
        const fresh = freshParam === '1' || freshParam === 'true';
        const auth = inspectAuth(req);
        if (auth.status !== 'authenticated' || !auth.principal) {
          const [company, personal] = await Promise.all([
            fetchUpstreamHealth(config.upstreams.company, { fresh }),
            fetchUpstreamHealth(config.upstreams.personal, { fresh }),
          ]);
          const allOk = company.ok && personal.ok;
          respondJson(allOk ? 200 : 503, {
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
          keys.map(async k => [k, await fetchUpstreamHealth(config.upstreams[k], { fresh })]),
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
        respondJson(scopedOk ? 200 : 503, {
          ok: scopedOk,
          service: 'mdn-mcp',
          status: scopedOk ? 'ok' : 'degraded',
          architecture: 'palantir-omcp',
          version: '2.1.0',
          endpoint: isPublic ? `${config.publicOrigin}/mdn-readonly/mcp` : `http://${config.host}:${activePort}/mcp`,
          caller: callerSummary(principal),
          compiledTools: getToolsForPrincipal(principal, catalog).length,
          ontologies,
        });
        return;
      }

      let routeMode = null;
      if (url.pathname === '/mdn-readonly/mcp' || url.pathname === '/mdn-readonly') {
        routeMode = 'readonly';
      } else if (url.pathname === '/mdn-editor/mcp' || url.pathname === '/mdn-editor') {
        routeMode = 'editor';
      } else if (url.pathname === '/mcp' && !isPublic) {
        routeMode = 'default';
      }

      if (!routeMode) {
        respondJson(404, { error: 'Not found' });
        return;
      }

      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
          'access-control-allow-headers': 'Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id',
          'access-control-expose-headers': 'WWW-Authenticate, Mcp-Session-Id',
        });
        res.end();
        return;
      }

      const wwwAuth =
        routeMode === 'default'
          ? 'Bearer realm="mdn-mcp"'
          : oauth.wwwAuthenticateHeader(routeMode);

      if (req.method === 'GET') {
        res.writeHead(405, {
          Allow: 'POST, DELETE, OPTIONS',
          'access-control-allow-origin': '*',
        });
        res.end();
        return;
      }

      if (req.method === 'DELETE') {
        const auth = inspectAuth(req, { requiredMode: routeMode });
        if (auth.status === 'invalid_principal' || auth.status === 'error') {
          respondJson(auth.httpStatus ?? 403, { error: auth.error ?? 'Forbidden' });
          return;
        }
        if (auth.status !== 'authenticated' || !auth.principal) {
          respondJson(401, { error: 'Unauthorized' }, { 'www-authenticate': wwwAuth });
          return;
        }
        res.writeHead(204);
        res.end();
        return;
      }

      if (req.method !== 'POST') {
        res.writeHead(405, { Allow: 'POST, DELETE, OPTIONS' });
        res.end();
        return;
      }

      const auth = inspectAuth(req, { requiredMode: routeMode });
      if (auth.status === 'invalid_principal' || auth.status === 'error') {
        respondJson(auth.httpStatus ?? 403, { error: auth.error ?? 'Forbidden' });
        return;
      }
      if (auth.status !== 'authenticated' || !auth.principal) {
        respondJson(
          401,
          { error: 'Unauthorized: Bearer token or OAuth 2.1 access token required' },
          { 'www-authenticate': wwwAuth },
        );
        return;
      }
      const principal = auth.principal;
      const request = {
        response: res,
        pending: new Set(),
        reauthorize() {
          const current = inspectAuth(req, { requiredMode: routeMode });
          if (current.status !== 'authenticated' || !isDeepStrictEqual(current.principal, principal)) {
            throw new GatewayAuthzError(403, 'FORBIDDEN_TOOL', 'Tool authorization changed');
          }
        },
      };

      let rawBody;
      try {
        rawBody = await readRequestBody(req);
      } catch (err) {
        respondJson(err?.statusCode ?? 400, {
          error: err instanceof Error ? err.message : 'Bad request',
        });
        return;
      }

      let parsed;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        respondJson(400, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error: invalid JSON' },
        });
        return;
      }

      if (readTimeoutMs) request.deadline = performance.now() + readTimeoutMs;
      request.bodyBytes = Buffer.byteLength(rawBody);
      res.once('close', () => {
        for (const cancel of request.pending) cancel();
      });
      if (res.destroyed) return;
      if (Array.isArray(parsed)) {
        if (parsed.length === 0) {
          respondJson(400, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Empty batch request' },
          });
          return;
        }
        const results = (await handleBatch(parsed, principal, request)).filter(Boolean);
        if (res.destroyed) return;
        if (results.length === 0) {
          res.writeHead(202);
          res.end();
          return;
        }
        respondJson(200, results);
        return;
      }

      const response = await handleJsonRpcMessage(parsed, principal, request);
      if (res.destroyed) return;
      if (response === null) {
        res.writeHead(202);
        res.end();
        return;
      }
      respondJson(200, response);
    } catch (err) {
      respondJson(500, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32603, message: err instanceof Error ? err.message : 'Internal error' },
      });
    }
  });
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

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
    httpAgent.destroy();
    httpsAgent.destroy();
    healthCache.clear();
    healthInFlight.clear();
    freshHealthInFlight.clear();
    return new Promise((resolveClose, rejectClose) => {
      if (!server.listening) {
        resolveClose();
        return;
      }
      server.close(err => (err ? rejectClose(err) : resolveClose()));
      server.closeIdleConnections?.();
    });
  }

  return {
    server,
    config,
    authenticateRequest,
    getCompiledCatalog,
    getToolsForPrincipal,
    getUpstreamToken,
    invalidateUpstreamHealth,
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
