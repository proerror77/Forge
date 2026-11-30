import { createServer } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.MDN_MCP_PORT ?? 4782);
const HOST = process.env.MDN_MCP_HOST ?? '127.0.0.1';
const HOME_DIR = resolve(process.env.MDN_MCP_HOME ?? join(homedir(), '.mdn-mcp'));
const TOKENS_FILE = resolve(process.env.MDN_MCP_TOKENS_FILE ?? join(HOME_DIR, 'tokens.json'));
const APP_SCOPES_FILE = resolve(
  process.env.MDN_MCP_APP_SCOPES_FILE ?? join(__dirname, 'app-scopes.json'),
);
const COMPANY_TOKENS_FILE = resolve(
  process.env.MDN_COMPANY_TOKENS_FILE ?? join(homedir(), '.mdn-company', 'tokens.json'),
);
const PERSONAL_TOKENS_FILE = resolve(
  process.env.MDN_PERSONAL_TOKENS_FILE ?? join(homedir(), '.mdn-personal', 'tokens.json'),
);
const COMPANY_ONTOLOGY_FILE = resolve(
  process.env.MDN_COMPANY_ONTOLOGY_FILE ?? join(homedir(), '.mdn-company', 'installation', 'ontology.json'),
);
const PERSONAL_ONTOLOGY_FILE = resolve(
  process.env.MDN_PERSONAL_ONTOLOGY_FILE ?? join(homedir(), '.mdn-personal', 'installation', 'ontology.json'),
);
const COMPANY_URL = process.env.MDN_COMPANY_MCP_URL ?? 'http://127.0.0.1:4780/mcp';
const PERSONAL_URL = process.env.MDN_PERSONAL_MCP_URL ?? 'http://127.0.0.1:4781/mcp';
const COMPANY_HEALTH_URL = process.env.MDN_COMPANY_HEALTH_URL ?? 'http://127.0.0.1:4780/health';
const PERSONAL_HEALTH_URL = process.env.MDN_PERSONAL_HEALTH_URL ?? 'http://127.0.0.1:4781/health';
const UPSTREAM_TIMEOUT_MS = Number(process.env.MDN_MCP_UPSTREAM_TIMEOUT_MS ?? 60_000);
const MAX_BODY_BYTES = 4 * 1024 * 1024;

const UPSTREAMS = {
  company: {
    key: 'company',
    mcpUrl: COMPANY_URL,
    healthUrl: COMPANY_HEALTH_URL,
    tokensFile: COMPANY_TOKENS_FILE,
    ontologyFile: COMPANY_ONTOLOGY_FILE,
    tokenAlias: process.env.MDN_COMPANY_TOKEN_ALIAS ?? 'operator',
  },
  personal: {
    key: 'personal',
    mcpUrl: PERSONAL_URL,
    healthUrl: PERSONAL_HEALTH_URL,
    tokensFile: PERSONAL_TOKENS_FILE,
    ontologyFile: PERSONAL_ONTOLOGY_FILE,
    tokenAlias: process.env.MDN_PERSONAL_TOKEN_ALIAS ?? 'operator',
  },
};

const SERVER_INSTRUCTIONS = [
  'Palantir Ontology MCP (OMCP) Gateway for MDN (`MDNCompany` + `PersonalLife`).',
  'Architecture: Business-consumption OMCP only — strongly-typed domain Query Function tools, strongly-typed governed Action Type tools, and App-Scoped Object Read tools.',
  'Namespaces (physically isolated PostgreSQL schemas & Foundry gateways):',
  '- `company_*`: MDNCompany 0.3.0 (organizations, people, opportunities, projects, commitments, deliverables, milestones, decisions, company schedules).',
  '- `personal_*`: PersonalLife 1.0.0 (people, multi-context relationships, preferences, matters, interactions, decisions, evidence, bidirectional commitments, tasks, events).',
  'Call `mdn_ontology_overview` to inspect allowed ObjectTypes, key properties, link names, and compiled Query/Action tools.',
  'Prefer dedicated typed Query tools (e.g. `company_GetExecutiveOverview`, `personal_GetPersonalDailyBriefing`) and typed Action tools (e.g. `personal_ScheduleEvent`, `company_AdvanceOpportunityStage`) directly.',
  'Strict isolation rule: NEVER write or leak private PersonalLife facts into MDNCompany records.',
].join('\n');

const fileCache = new Map();
function readJsonCached(filePath) {
  const st = statSync(filePath);
  const prev = fileCache.get(filePath);
  if (prev && prev.mtimeMs === st.mtimeMs) return prev.data;
  const data = JSON.parse(readFileSync(filePath, 'utf8'));
  fileCache.set(filePath, { mtimeMs: st.mtimeMs, data });
  return data;
}

function safeTokenMatch(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function authenticateRequest(req) {
  const auth = req.headers.authorization;
  if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) return null;
  const token = auth.slice('Bearer '.length).trim();
  if (!token) return null;
  const doc = readJsonCached(TOKENS_FILE);
  for (const [alias, rec] of Object.entries(doc.tokens ?? {})) {
    const candidate = typeof rec === 'string' ? rec : rec?.token;
    if (candidate && safeTokenMatch(token, candidate)) {
      return {
        alias,
        clientId: rec?.clientId ?? alias,
        role: rec?.role ?? 'operator',
      };
    }
  }
  return null;
}

function isAllowedHost(hostHeader) {
  if (!hostHeader || typeof hostHeader !== 'string') return false;
  const allowed = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`]);
  return allowed.has(hostHeader.toLowerCase());
}

function getUpstreamToken(up) {
  const doc = readJsonCached(up.tokensFile);
  const rec = doc.tokens?.[up.tokenAlias];
  const token = typeof rec === 'string' ? rec : rec?.token;
  if (!token) {
    throw new Error(`Missing upstream token '${up.tokenAlias}' for ${up.key}`);
  }
  return token;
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

async function callUpstreamMcp(up, method, params = {}) {
  const token = getUpstreamToken(up);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const res = await fetch(up.mcpUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) {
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

function cloneSchema(schema) {
  return JSON.parse(JSON.stringify(schema ?? { type: 'object', properties: {}, additionalProperties: false }));
}

function compileActionInputSchema(rawParams) {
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
      description: 'Optional persisted Scenario UUID to stage this Action as a what-if proposal instead of live state.',
    },
  };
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

let compiledCache = null;
function getCompiledCatalog() {
  const scopeSt = statSync(APP_SCOPES_FILE);
  const compSt = statSync(UPSTREAMS.company.ontologyFile);
  const persSt = statSync(UPSTREAMS.personal.ontologyFile);
  const cacheKey = `${scopeSt.mtimeMs}:${compSt.mtimeMs}:${persSt.mtimeMs}`;
  if (compiledCache && compiledCache.cacheKey === cacheKey) {
    return compiledCache;
  }

  const scopeDoc = readJsonCached(APP_SCOPES_FILE);
  const tools = [];
  const routes = new Map();
  const catalogMeta = {};

  tools.push({
    name: 'mdn_ontology_overview',
    description:
      'Inspect the Palantir OMCP App Scope catalog for both mounted ontologies (`MDNCompany` and `PersonalLife`): live health, active release IDs, allowed ObjectTypes with key properties & outgoing Links, and all compiled typed Query & Action tools.',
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
          description: 'Include property names and link names for each allowed ObjectType (default true).',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, idempotentHint: true },
  });
  routes.set('mdn_ontology_overview', { kind: 'overview' });

  for (const ontKey of ['company', 'personal']) {
    const scope = scopeDoc.ontologies?.[ontKey];
    const up = UPSTREAMS[ontKey];
    const ontRaw = readJsonCached(up.ontologyFile);
    const doc = ontRaw.document;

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
            description: 'Optional structured Foundry filter expression for range/contains/logical conditions.',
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
            description: 'Optional list of outgoing Link apiNames to traverse and return alongside the object.',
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
      });
      compiledQueries.push({ tool: toolName, apiName: fn.apiName, description: fn.description ?? '' });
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
      });
      compiledActions.push({ tool: toolName, apiName: act.apiName, description: act.description ?? '' });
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

async function handleToolCall(name, rawArgs = {}) {
  const catalog = getCompiledCatalog();
  const route = catalog.routes.get(name);
  if (!route) {
    return jsonTextResult(
      {
        error: `Tool "${name}" is not exposed in this Palantir OMCP App Scope. Call tools/list or mdn_ontology_overview to view authorized domain tools.`,
      },
      true,
    );
  }

  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  if (route.kind === 'overview') {
    const filter = args.ontology ?? 'all';
    const includeProps = args.includePropertyDetails !== false;
    const keys = filter === 'all' ? ['company', 'personal'] : [filter];
    const healthEntries = await Promise.all(keys.map(async k => [k, await fetchUpstreamHealth(UPSTREAMS[k])]));
    const healthByKey = Object.fromEntries(healthEntries);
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
        queryTools: m.queryTools,
        actionTools: m.actionTools,
      };
    }
    return jsonTextResult({
      architecture: 'palantir-omcp',
      gateway: { name: 'mdn', version: '2.0.0', endpoint: `http://${HOST}:${PORT}/mcp` },
      totalTools: catalog.tools.length,
      ontologies,
    });
  }

  const up = UPSTREAMS[route.ontKey];

  if (route.kind === 'query_objects') {
    const objectType = args.objectType;
    if (!route.allowedObjectSet.has(objectType)) {
      return jsonTextResult(
        {
          error: `ObjectType "${objectType}" is not allowed in this OMCP App Scope for ${route.ontKey}.`,
          allowedObjectTypes: [...route.allowedObjectSet],
        },
        true,
      );
    }
    const query = { type: objectType };
    if (args.where && typeof args.where === 'object') query.where = args.where;
    if (args.filter && typeof args.filter === 'object') query.filter = args.filter;
    if (Array.isArray(args.orderBy) && args.orderBy.length) query.orderBy = args.orderBy;
    if (Array.isArray(args.select) && args.select.length) query.select = args.select;
    query.limit = typeof args.limit === 'number' ? args.limit : 25;
    if (typeof args.cursor === 'string' && args.cursor) query.cursor = args.cursor;

    const upstreamArgs = { query };
    if (typeof args._scenarioId === 'string') upstreamArgs.scenarioId = args._scenarioId;
    return await callUpstreamMcp(up, 'tools/call', {
      name: 'query_ontology',
      arguments: upstreamArgs,
    });
  }

  if (route.kind === 'get_object') {
    const objectType = args.objectType;
    const id = args.id;
    if (!route.allowedObjectSet.has(objectType)) {
      return jsonTextResult(
        {
          error: `ObjectType "${objectType}" is not allowed in this OMCP App Scope for ${route.ontKey}.`,
          allowedObjectTypes: [...route.allowedObjectSet],
        },
        true,
      );
    }
    const readArgs = { object: { type: objectType, id } };
    if (typeof args._scenarioId === 'string') readArgs.scenarioId = args._scenarioId;
    const objRes = await callUpstreamMcp(up, 'tools/call', {
      name: 'ontology_read_object',
      arguments: readArgs,
    });
    if (objRes?.isError || !Array.isArray(args.followLinks) || args.followLinks.length === 0) {
      return objRes;
    }

    const linksOut = {};
    for (const linkName of args.followLinks.slice(0, 10)) {
      const followArgs = { object: { type: objectType, id }, link: linkName };
      if (typeof args._scenarioId === 'string') followArgs.scenarioId = args._scenarioId;
      const lr = await callUpstreamMcp(up, 'tools/call', {
        name: 'ontology_follow_links',
        arguments: followArgs,
      });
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
    return jsonTextResult({
      object: parseUpstreamTextJson(objRes),
      links: linksOut,
    });
  }

  if (route.kind === 'query_function') {
    const { _scenarioId, ...fnInput } = args;
    const upstreamArgs = {
      function: route.functionName,
      input: fnInput,
    };
    if (typeof _scenarioId === 'string') upstreamArgs.scenarioId = _scenarioId;
    return await callUpstreamMcp(up, 'tools/call', {
      name: 'evaluate_ontology',
      arguments: upstreamArgs,
    });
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
    return await callUpstreamMcp(up, 'tools/call', {
      name: 'apply_ontology_action',
      arguments: upstreamArgs,
    });
  }

  return jsonTextResult({ error: `Unsupported route kind for ${name}` }, true);
}

async function handleJsonRpcMessage(msg) {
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
        const { tools } = getCompiledCatalog();
        return { jsonrpc: '2.0', id: msg.id, result: { tools } };
      }
      case 'tools/call': {
        const result = await handleToolCall(msg.params?.name, msg.params?.arguments ?? {});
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

const server = createServer(async (req, res) => {
  try {
    if (!isAllowedHost(req.headers.host)) {
      sendJson(res, 403, { error: 'Forbidden Host header' });
      return;
    }

    const url = new URL(req.url ?? '/', `http://${HOST}:${PORT}`);

    if (url.pathname === '/health' && req.method === 'GET') {
      const catalog = getCompiledCatalog();
      const [company, personal] = await Promise.all([
        fetchUpstreamHealth(UPSTREAMS.company),
        fetchUpstreamHealth(UPSTREAMS.personal),
      ]);
      sendJson(res, company.ok && personal.ok ? 200 : 503, {
        ok: company.ok && personal.ok,
        service: 'mdn-mcp',
        architecture: 'palantir-omcp',
        version: '2.0.0',
        endpoint: `http://${HOST}:${PORT}/mcp`,
        compiledTools: catalog.tools.length,
        ontologies: {
          company: { ontology: catalog.catalogMeta.company.id, version: catalog.catalogMeta.company.version, ...company },
          personal: { ontology: catalog.catalogMeta.personal.id, version: catalog.catalogMeta.personal.version, ...personal },
        },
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
      if (!authenticateRequest(req)) {
        sendJson(res, 401, { error: 'Unauthorized' }, { 'www-authenticate': 'Bearer realm="mdn-mcp"' });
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

    if (!authenticateRequest(req)) {
      sendJson(
        res,
        401,
        { error: 'Unauthorized: Bearer token required' },
        { 'www-authenticate': 'Bearer realm="mdn-mcp"' },
      );
      return;
    }

    let rawBody;
    try {
      rawBody = await readRequestBody(req);
    } catch (err) {
      sendJson(res, err?.statusCode ?? 400, { error: err instanceof Error ? err.message : 'Bad request' });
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
        sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Empty batch request' } });
        return;
      }
      const results = (await Promise.all(parsed.map(m => handleJsonRpcMessage(m)))).filter(Boolean);
      if (results.length === 0) {
        res.writeHead(202);
        res.end();
        return;
      }
      sendJson(res, 200, results);
      return;
    }

    const response = await handleJsonRpcMessage(parsed);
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

// Warm-compile on boot to fail fast if ontology.json or app-scopes.json is malformed
const initialCatalog = getCompiledCatalog();
server.listen(PORT, HOST, () => {
  console.log(
    JSON.stringify({
      event: 'mdn_omcp_gateway_start',
      architecture: 'palantir-omcp',
      host: HOST,
      port: PORT,
      mcpUrl: `http://${HOST}:${PORT}/mcp`,
      compiledTools: initialCatalog.tools.length,
    }),
  );
});
