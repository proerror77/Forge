import { createServer } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const PORT = Number(process.env.MDN_MCP_PORT ?? 4782);
const HOST = process.env.MDN_MCP_HOST ?? '127.0.0.1';
const HOME_DIR = resolve(process.env.MDN_MCP_HOME ?? join(homedir(), '.mdn-mcp'));
const TOKENS_FILE = resolve(process.env.MDN_MCP_TOKENS_FILE ?? join(HOME_DIR, 'tokens.json'));
const COMPANY_TOKENS_FILE = resolve(
  process.env.MDN_COMPANY_TOKENS_FILE ?? join(homedir(), '.mdn-company', 'tokens.json'),
);
const PERSONAL_TOKENS_FILE = resolve(
  process.env.MDN_PERSONAL_TOKENS_FILE ?? join(homedir(), '.mdn-personal', 'tokens.json'),
);
const COMPANY_URL = process.env.MDN_COMPANY_MCP_URL ?? 'http://127.0.0.1:4780/mcp';
const PERSONAL_URL = process.env.MDN_PERSONAL_MCP_URL ?? 'http://127.0.0.1:4781/mcp';
const COMPANY_HEALTH_URL = process.env.MDN_COMPANY_HEALTH_URL ?? 'http://127.0.0.1:4780/health';
const PERSONAL_HEALTH_URL = process.env.MDN_PERSONAL_HEALTH_URL ?? 'http://127.0.0.1:4781/health';
const UPSTREAM_TIMEOUT_MS = Number(process.env.MDN_MCP_UPSTREAM_TIMEOUT_MS ?? 60_000);
const SCHEMA_CACHE_TTL_MS = 60_000;
const MAX_BODY_BYTES = 4 * 1024 * 1024;

const ONTOLOGIES = {
  company: {
    key: 'company',
    id: 'MDNCompany',
    label: 'MDNCompany · 公司经营本体',
    mcpUrl: COMPANY_URL,
    healthUrl: COMPANY_HEALTH_URL,
    tokensFile: COMPANY_TOKENS_FILE,
    tokenAlias: process.env.MDN_COMPANY_TOKEN_ALIAS ?? 'operator',
    prefix: 'company_',
  },
  personal: {
    key: 'personal',
    id: 'PersonalLife',
    label: 'PersonalLife · 个人生活本体',
    mcpUrl: PERSONAL_URL,
    healthUrl: PERSONAL_HEALTH_URL,
    tokensFile: PERSONAL_TOKENS_FILE,
    tokenAlias: process.env.MDN_PERSONAL_TOKEN_ALIAS ?? 'operator',
    prefix: 'personal_',
  },
};

const CORE_TOOL_MAP = [
  { suffix: 'describe_ontology', upstream: 'describe_ontology' },
  { suffix: 'query_ontology', upstream: 'query_ontology' },
  { suffix: 'evaluate_ontology', upstream: 'evaluate_ontology' },
  { suffix: 'apply_action', upstream: 'apply_ontology_action' },
  { suffix: 'execute_ontology', upstream: 'execute_ontology' },
  { suffix: 'execute_action', upstream: 'execute_ontology_action' },
  { suffix: 'read_object', upstream: 'ontology_read_object' },
  { suffix: 'follow_links', upstream: 'ontology_follow_links' },
  { suffix: 'explore_graph', upstream: 'ontology_explore_graph' },
  { suffix: 'evaluate_set', upstream: 'ontology_evaluate_set' },
  { suffix: 'aggregate_set', upstream: 'ontology_aggregate_set' },
  { suffix: 'create_scenario', upstream: 'create_scenario' },
];

const SERVER_INSTRUCTIONS = [
  'Unified MDN Ontology MCP Gateway mounting two physically isolated Palantir-style Foundry ontologies:',
  '1. `company_*` -> MDNCompany (company operations, CRM, projects, commitments, deliverables, milestones, decisions, evidence).',
  '2. `personal_*` -> PersonalLife (people, relationships, preferences, matters, interactions, decisions, commitments, tasks, events across WeChat/Feishu/Gmail/AI sessions).',
  'Start with `mdn_list_ontologies`, `company_describe_ontology`, or `personal_describe_ontology` to inspect exact ObjectTypes, Interfaces, Links, Functions, and Actions.',
  'Use `mdn_list_upstream_tools` and `mdn_call_upstream_tool` to reach any of the 176 full operator Foundry tools (edit history, action log, scenario review/merge, machinery, indexing, semantic search, etc.) on either ontology.',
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
  const allowed = new Set([
    `127.0.0.1:${PORT}`,
    `localhost:${PORT}`,
    `[::1]:${PORT}`,
  ]);
  return allowed.has(hostHeader.toLowerCase());
}

function getUpstreamToken(ont) {
  const doc = readJsonCached(ont.tokensFile);
  const rec = doc.tokens?.[ont.tokenAlias];
  const token = typeof rec === 'string' ? rec : rec?.token;
  if (!token) {
    throw new Error(`Missing upstream token '${ont.tokenAlias}' for ${ont.id}`);
  }
  return token;
}

function parseMcpResponseText(text) {
  const trimmed = text.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith('data:') || trimmed.startsWith('event:')) {
    const lines = trimmed.split(/\r?\n/);
    const dataLines = [];
    for (const line of lines) {
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    for (let i = dataLines.length - 1; i >= 0; i--) {
      if (dataLines[i]) {
        return JSON.parse(dataLines[i]);
      }
    }
    throw new Error('Empty SSE payload from upstream MCP');
  }
  return JSON.parse(trimmed);
}

async function callUpstreamMcp(ont, method, params = {}) {
  const token = getUpstreamToken(ont);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const res = await fetch(ont.mcpUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        params,
      }),
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Upstream ${ont.id} HTTP ${res.status}: ${text.slice(0, 300)}`);
    }
    const payload = parseMcpResponseText(text);
    if (payload.error) {
      const msg = payload.error.message ?? JSON.stringify(payload.error);
      throw new Error(`Upstream ${ont.id} MCP error (${payload.error.code ?? -32000}): ${msg}`);
    }
    return payload.result;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchUpstreamHealth(ont) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(ont.healthUrl, { signal: controller.signal });
    const body = await res.json().catch(() => null);
    return {
      ok: res.ok && (body?.ok === true || body?.status === 'ok'),
      status: res.status,
      ontology: body?.ontology ?? ont.id,
      releaseId: body?.ontologyRelease ?? body?.releaseId ?? body?.activeReleaseId ?? null,
      definitionDigest: body?.definitionDigest ?? null,
      endpoint: ont.mcpUrl,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      ontology: ont.id,
      error: err instanceof Error ? err.message : String(err),
      endpoint: ont.mcpUrl,
    };
  } finally {
    clearTimeout(timer);
  }
}

const upstreamToolsCache = new Map();
async function getUpstreamTools(ont, forceRefresh = false) {
  const now = Date.now();
  const cached = upstreamToolsCache.get(ont.key);
  if (!forceRefresh && cached && now - cached.fetchedAt < SCHEMA_CACHE_TTL_MS) {
    return cached.tools;
  }
  const result = await callUpstreamMcp(ont, 'tools/list', {});
  const tools = Array.isArray(result?.tools) ? result.tools : [];
  upstreamToolsCache.set(ont.key, { fetchedAt: now, tools });
  return tools;
}

const META_TOOLS = [
  {
    name: 'mdn_list_ontologies',
    description:
      'List all ontologies mounted in the unified MDN MCP gateway (`company` = MDNCompany, `personal` = PersonalLife) with live health, active release metadata, and tool namespace guide.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'mdn_list_upstream_tools',
    description:
      'Discover any of the 176 full operator Foundry MCP tools available on `company` (MDNCompany) or `personal` (PersonalLife), such as edit history, action log, scenario review/merge, machinery, indexing, or semantic search.',
    inputSchema: {
      type: 'object',
      properties: {
        ontology: {
          type: 'string',
          enum: ['company', 'personal'],
          description: 'Target ontology namespace: "company" (MDNCompany) or "personal" (PersonalLife).',
        },
        filter: {
          type: 'string',
          description: 'Optional case-insensitive substring to filter tool names or descriptions.',
        },
        includeSchema: {
          type: 'boolean',
          description: 'Include full JSON inputSchema for each matched tool (default false).',
        },
      },
      required: ['ontology'],
      additionalProperties: false,
    },
  },
  {
    name: 'mdn_call_upstream_tool',
    description:
      'Invoke any upstream Foundry operator MCP tool by exact name on `company` (MDNCompany, port 4780) or `personal` (PersonalLife, port 4781). Discover tool names and schemas via `mdn_list_upstream_tools`.',
    inputSchema: {
      type: 'object',
      properties: {
        ontology: {
          type: 'string',
          enum: ['company', 'personal'],
          description: 'Target ontology namespace: "company" (MDNCompany) or "personal" (PersonalLife).',
        },
        tool: {
          type: 'string',
          description: 'Exact upstream Foundry MCP tool name (e.g. "ontology_edit_history", "ontology_list_action_log").',
        },
        arguments: {
          type: 'object',
          description: 'Tool arguments object matching the upstream tool inputSchema.',
          additionalProperties: true,
        },
      },
      required: ['ontology', 'tool'],
      additionalProperties: false,
    },
  },
];

async function buildAggregatedToolList() {
  const tools = [...META_TOOLS];
  for (const ont of [ONTOLOGIES.company, ONTOLOGIES.personal]) {
    let upstreamMap = new Map();
    try {
      const upstreamTools = await getUpstreamTools(ont);
      upstreamMap = new Map(upstreamTools.map(t => [t.name, t]));
    } catch {
      // Fallback to minimal schemas if one upstream is temporarily unavailable
    }
    for (const entry of CORE_TOOL_MAP) {
      const up = upstreamMap.get(entry.upstream);
      const toolDef = {
        name: `${ont.prefix}${entry.suffix}`,
        description: `[${ont.label}] ${up?.description ?? `Proxy to ${ont.id} MCP tool ${entry.upstream}.`}`,
        inputSchema: up?.inputSchema ?? {
          type: 'object',
          additionalProperties: true,
        },
      };
      if (up?.annotations) toolDef.annotations = up.annotations;
      tools.push(toolDef);
    }
  }
  return tools;
}

function resolveCoreRoute(toolName) {
  for (const ont of [ONTOLOGIES.company, ONTOLOGIES.personal]) {
    if (!toolName.startsWith(ont.prefix)) continue;
    const suffix = toolName.slice(ont.prefix.length);
    const hit = CORE_TOOL_MAP.find(item => item.suffix === suffix);
    if (hit) return { ont, upstreamTool: hit.upstream };
  }
  return null;
}

function jsonTextResult(payload, isError = false) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
    structuredContent: payload,
    ...(isError ? { isError: true } : {}),
  };
}

async function handleToolCall(name, args = {}) {
  if (name === 'mdn_list_ontologies') {
    const [company, personal] = await Promise.all([
      fetchUpstreamHealth(ONTOLOGIES.company),
      fetchUpstreamHealth(ONTOLOGIES.personal),
    ]);
    return jsonTextResult({
      gateway: {
        name: 'mdn',
        version: '1.0.0',
        endpoint: `http://${HOST}:${PORT}/mcp`,
        isolation: 'Separate PostgreSQL schemas & loopback gateways (4780 vs 4781); operator access per ontology.',
      },
      ontologies: {
        company: {
          namespace: 'company_*',
          ...company,
          coreTools: CORE_TOOL_MAP.map(m => `company_${m.suffix}`),
        },
        personal: {
          namespace: 'personal_*',
          ...personal,
          coreTools: CORE_TOOL_MAP.map(m => `personal_${m.suffix}`),
        },
      },
    });
  }

  if (name === 'mdn_list_upstream_tools') {
    const ont = ONTOLOGIES[args?.ontology];
    if (!ont) {
      return jsonTextResult({ error: 'Invalid ontology. Expected "company" or "personal".' }, true);
    }
    const upstreamTools = await getUpstreamTools(ont);
    const filter = typeof args?.filter === 'string' ? args.filter.trim().toLowerCase() : '';
    const includeSchema = Boolean(args?.includeSchema);
    const matched = upstreamTools
      .filter(t => {
        if (!filter) return true;
        return (
          t.name.toLowerCase().includes(filter) ||
          (t.description ?? '').toLowerCase().includes(filter)
        );
      })
      .map(t => ({
        name: t.name,
        description: t.description ?? '',
        ...(includeSchema ? { inputSchema: t.inputSchema } : {}),
      }));
    return jsonTextResult({
      ontology: ont.id,
      namespace: ont.key,
      totalUpstreamTools: upstreamTools.length,
      matchedCount: matched.length,
      tools: matched,
    });
  }

  if (name === 'mdn_call_upstream_tool') {
    const ont = ONTOLOGIES[args?.ontology];
    if (!ont) {
      return jsonTextResult({ error: 'Invalid ontology. Expected "company" or "personal".' }, true);
    }
    const tool = typeof args?.tool === 'string' ? args.tool.trim() : '';
    if (!tool) {
      return jsonTextResult({ error: 'Missing required string parameter "tool".' }, true);
    }
    const toolArgs = args?.arguments && typeof args.arguments === 'object' ? args.arguments : {};
    return await callUpstreamMcp(ont, 'tools/call', { name: tool, arguments: toolArgs });
  }

  const route = resolveCoreRoute(name);
  if (!route) {
    return jsonTextResult(
      {
        error: `Unknown tool "${name}". Call tools/list or mdn_list_upstream_tools.`,
      },
      true,
    );
  }
  return await callUpstreamMcp(route.ont, 'tools/call', {
    name: route.upstreamTool,
    arguments: args && typeof args === 'object' ? args : {},
  });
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
  const method = msg.method;

  if (!hasId) {
    // JSON-RPC notification (e.g. notifications/initialized, notifications/cancelled)
    return null;
  }

  try {
    switch (method) {
      case 'initialize': {
        const requestedVersion = msg.params?.protocolVersion;
        const supported = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
        const protocolVersion = supported.has(requestedVersion) ? requestedVersion : '2025-03-26';
        return {
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion,
            capabilities: {
              tools: { listChanged: true },
            },
            serverInfo: {
              name: 'mdn',
              version: '1.0.0',
            },
            instructions: SERVER_INSTRUCTIONS,
          },
        };
      }
      case 'ping':
        return { jsonrpc: '2.0', id: msg.id, result: {} };
      case 'tools/list': {
        const tools = await buildAggregatedToolList();
        return { jsonrpc: '2.0', id: msg.id, result: { tools } };
      }
      case 'tools/call': {
        const toolName = msg.params?.name;
        const toolArgs = msg.params?.arguments ?? {};
        const result = await handleToolCall(toolName, toolArgs);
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
          error: { code: -32601, message: `Method not found: ${method}` },
        };
    }
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id: msg.id,
      error: {
        code: -32000,
        message: err instanceof Error ? err.message : String(err),
      },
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
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

const server = createServer(async (req, res) => {
  try {
    if (!isAllowedHost(req.headers.host)) {
      sendJson(res, 403, { error: 'Forbidden Host header' });
      return;
    }

    const url = new URL(req.url ?? '/', `http://${HOST}:${PORT}`);

    if (url.pathname === '/health' && req.method === 'GET') {
      const [company, personal] = await Promise.all([
        fetchUpstreamHealth(ONTOLOGIES.company),
        fetchUpstreamHealth(ONTOLOGIES.personal),
      ]);
      sendJson(res, company.ok && personal.ok ? 200 : 503, {
        ok: company.ok && personal.ok,
        service: 'mdn-mcp',
        version: '1.0.0',
        endpoint: `http://${HOST}:${PORT}/mcp`,
        ontologies: { company, personal },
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
      const principal = authenticateRequest(req);
      if (!principal) {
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

    const principal = authenticateRequest(req);
    if (!principal) {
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
        sendJson(res, 400, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Empty batch request' },
        });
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

server.listen(PORT, HOST, () => {
  console.log(
    JSON.stringify({
      event: 'mdn_mcp_gateway_start',
      host: HOST,
      port: PORT,
      mcpUrl: `http://${HOST}:${PORT}/mcp`,
      upstreams: {
        company: COMPANY_URL,
        personal: PERSONAL_URL,
      },
    }),
  );
});
