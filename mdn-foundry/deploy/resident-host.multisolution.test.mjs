import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  configureResidentEngineEnv,
  createPolicyMiddleware,
  createTokenVerifier,
  loadInstallationWithExtras,
  preserveMultiSolutionEnvLines,
} from './resident-host.mjs';

const testDir = dirname(fileURLToPath(import.meta.url));
const matrixPath = resolve(testDir, '../pa/mcp-permissions-matrix.json');
const realMatrix = JSON.parse(readFileSync(matrixPath, 'utf8'));

const TOKENS = {
  operator: 'test_mdn_operator_token_aaaaaaaaaaaaaaaaaaaaaa',
  paReadonly: 'test_mdn_pa_readonly_token_bbbbbbbbbbbbbbbbbbb',
  mondayOperator: 'test_monday_operator_token_ccccccccccccccccccc',
  mondayResearch: 'test_monday_research_token_ddddddddddddddddddd',
  mondayEvaluator: 'test_monday_evaluator_token_eeeeeeeeeeeeeeeeee',
};

function makeTestTokensDoc() {
  return {
    owner: 'sonic',
    tokens: {
      operator: {
        token: TOKENS.operator,
        owner: 'sonic',
        clientId: 'sonic-operator',
        scopes: ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write'],
      },
      'dots-readonly': {
        token: TOKENS.paReadonly,
        owner: 'sonic',
        clientId: 'pa-dots-readonly',
        scopes: ['ontology:read'],
      },
      'monday-operator': {
        token: TOKENS.mondayOperator,
        owner: 'monday-operator',
        clientId: 'monday-operator',
        scopes: ['ontology:read', 'ontology:write'],
      },
      'monday-research-agent': {
        token: TOKENS.mondayResearch,
        owner: 'monday-research-agent',
        clientId: 'monday-research-agent',
        scopes: ['ontology:read', 'ontology:write'],
      },
      'monday-independent-evaluator': {
        token: TOKENS.mondayEvaluator,
        owner: 'monday-independent-evaluator',
        clientId: 'monday-independent-evaluator',
        scopes: ['ontology:read', 'ontology:write'],
      },
    },
  };
}

function parseQueryParams(searchParams) {
  const query = {};
  for (const [key, value] of searchParams.entries()) {
    if (Object.hasOwn(query, key)) {
      query[key] = Array.isArray(query[key]) ? [...query[key], value] : [query[key], value];
    } else {
      query[key] = value;
    }
  }
  return query;
}

async function startPolicyTestServer(matrix = realMatrix, tokensDoc = makeTestTokensDoc()) {
  const verifyToken = createTokenVerifier(tokensDoc);
  const middleware = createPolicyMiddleware(verifyToken, matrix, 'MDNCompany', '0.7.2');
  const forwarded = [];

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url, 'http://127.0.0.1');
    req.path = parsedUrl.pathname;
    req.query = parseQueryParams(parsedUrl.searchParams);

    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    if (rawBody) {
      try {
        req.body = JSON.parse(rawBody);
      } catch {
        req.body = rawBody;
      }
    } else {
      req.body = undefined;
    }

    res.status = code => {
      res.statusCode = code;
      return res;
    };
    res.json = payload => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(payload));
      return res;
    };

    try {
      await new Promise((resolveNext, rejectNext) => {
        Promise.resolve(
          middleware(req, res, err => {
            if (err) rejectNext(err);
            else resolveNext();
          }),
        ).catch(rejectNext);
      });
      if (res.writableEnded) return;
      forwarded.push({
        method: req.method,
        path: req.path,
        query: req.query,
        body: req.body,
      });
      res.status(200).json({ ok: true, passedToNativeRbac: true, path: req.path, body: req.body });
    } catch (error) {
      if (!res.writableEnded) {
        res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
      }
    }
  });

  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    forwarded,
    async request(method, path, { token, body, headers = {} } = {}) {
      const reqHeaders = { ...headers };
      if (token) reqHeaders.Authorization = `Bearer ${token}`;
      if (body !== undefined) reqHeaders['Content-Type'] = 'application/json';
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: reqHeaders,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = text;
      }
      return { status: res.status, data };
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise(resolveClose => server.close(resolveClose));
    },
  };
}

function makeFakeInstallation(ontologyId, { handlers = [], sources = [] } = {}) {
  return {
    model: { document: { id: ontologyId, version: '1.0.0' }, digest: `digest-${ontologyId}` },
    assemble() {
      return {
        functions: { registered: new Map(handlers) },
        sources: { projections: new Map(sources) },
      };
    },
  };
}

function sha256Hex(content) {
  return createHash('sha256').update(content).digest('hex');
}

test('loadInstallationWithExtras preserves single-solution behavior when MDN_EXTRA_SOLUTION_IMPLEMENTATIONS is unset or empty', async () => {
  const base = makeFakeInstallation('MDNCompany', {
    handlers: [['GetExecutiveOverview', () => 'mdn-overview']],
    sources: [['CrmOrganizationSource', { apply() {}, assertCurrent() {} }]],
  });
  let loadCalls = 0;
  const loader = async path => {
    loadCalls += 1;
    assert.equal(path, '/tmp/base-manifest.json');
    return base;
  };

  const unsetResult = await loadInstallationWithExtras('/tmp/base-manifest.json', loader, {});
  assert.equal(unsetResult, base);
  assert.equal(loadCalls, 1);

  const blankResult = await loadInstallationWithExtras('/tmp/base-manifest.json', loader, {
    MDN_EXTRA_SOLUTION_IMPLEMENTATIONS: '   ',
  });
  assert.equal(blankResult, base);
  assert.equal(loadCalls, 2);

  const emptyArrayResult = await loadInstallationWithExtras('/tmp/base-manifest.json', loader, {
    MDN_EXTRA_SOLUTION_IMPLEMENTATIONS: '[]',
  });
  assert.equal(emptyArrayResult, base);
  assert.equal(loadCalls, 3);
});

test('loadInstallationWithExtras verifies SHA-256 and merges extra handlers + sources cleanly', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-multisolution-ok-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const implPath = join(dir, 'implementation.mjs');
  const implBytes = 'export function register() { return { handlers: new Map(), sources: new Map() }; }\n';
  writeFileSync(implPath, implBytes, 'utf8');
  const digest = sha256Hex(implBytes);

  const manifestPath = join(dir, 'manifest.json');
  writeFileSync(
    manifestPath,
    JSON.stringify({
      format: 'ontology-installation-v1',
      definition: 'ontology.json',
      definitionDigest: 'a'.repeat(64),
      implementation: { file: 'implementation.mjs', sha256: digest },
    }),
    'utf8',
  );

  const base = makeFakeInstallation('MDNCompany', {
    handlers: [['GetExecutiveOverview', () => 'mdn-overview']],
    sources: [['CrmOrganizationSource', { kind: 'mdn-crm' }]],
  });
  const extra = makeFakeInstallation('MondayV2', {
    handlers: [['RunMondayResearch', () => 'monday-research']],
    sources: [['MondayMarketSource', { kind: 'monday-market' }]],
  });

  const loadedPaths = [];
  const loader = async p => {
    loadedPaths.push(p);
    if (p === '/tmp/base-manifest.json') return base;
    if (p === manifestPath) return extra;
    throw new Error(`Unexpected manifest path: ${p}`);
  };

  const merged = await loadInstallationWithExtras('/tmp/base-manifest.json', loader, {
    MDN_EXTRA_SOLUTION_IMPLEMENTATIONS: JSON.stringify([
      { name: 'MondayV2', path: implPath, sha256: digest.toUpperCase() },
    ]),
  });

  assert.deepEqual(loadedPaths, ['/tmp/base-manifest.json', manifestPath]);
  assert.deepEqual(merged.extraSolutions, ['MondayV2']);

  const caps = merged.assemble({});
  assert.equal(caps.functions.registered.has('GetExecutiveOverview'), true);
  assert.equal(caps.functions.registered.has('RunMondayResearch'), true);
  assert.equal(caps.sources.projections.has('CrmOrganizationSource'), true);
  assert.equal(caps.sources.projections.has('MondayMarketSource'), true);
});

test('loadInstallationWithExtras fails closed on bad JSON, bad SHA-256, missing file, manifest mismatch, and handler/source collisions', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-multisolution-fail-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const implPath = join(dir, 'implementation.mjs');
  const implBytes = 'export function register() { return {}; }\n';
  writeFileSync(implPath, implBytes, 'utf8');
  const goodSha = sha256Hex(implBytes);
  const wrongSha = '0'.repeat(64);

  const base = makeFakeInstallation('MDNCompany', {
    handlers: [['SharedFn', () => 'base']],
    sources: [['SharedSource', { kind: 'base' }]],
  });

  // 1. Malformed JSON
  await assert.rejects(
    loadInstallationWithExtras('/tmp/base.json', async () => base, {
      MDN_EXTRA_SOLUTION_IMPLEMENTATIONS: '{not-valid-json',
    }),
    /Invalid MDN_EXTRA_SOLUTION_IMPLEMENTATIONS JSON/,
  );

  // 2. Non-array JSON
  await assert.rejects(
    loadInstallationWithExtras('/tmp/base.json', async () => base, {
      MDN_EXTRA_SOLUTION_IMPLEMENTATIONS: JSON.stringify({ name: 'MondayV2' }),
    }),
    /must be a JSON array/,
  );

  // 3. Wrong SHA-256 must fail closed BEFORE calling loadInstallation for the extra manifest
  let extraLoaderInvoked = false;
  await assert.rejects(
    loadInstallationWithExtras(
      '/tmp/base.json',
      async p => {
        if (p === '/tmp/base.json') return base;
        extraLoaderInvoked = true;
        return makeFakeInstallation('MondayV2');
      },
      {
        MDN_EXTRA_SOLUTION_IMPLEMENTATIONS: JSON.stringify([
          { name: 'MondayV2', path: implPath, sha256: wrongSha },
        ]),
      },
    ),
    /SHA-256 mismatch/,
  );
  assert.equal(extraLoaderInvoked, false, 'Extra manifest must NOT be imported after SHA-256 mismatch');

  // 4. Missing implementation file
  await assert.rejects(
    loadInstallationWithExtras('/tmp/base.json', async () => base, {
      MDN_EXTRA_SOLUTION_IMPLEMENTATIONS: JSON.stringify([
        { name: 'MondayV2', path: join(dir, 'missing.mjs'), sha256: goodSha },
      ]),
    }),
    /ENOENT/,
  );

  // 5. Duplicate solution name / base ontology collision
  await assert.rejects(
    loadInstallationWithExtras('/tmp/base.json', async () => base, {
      MDN_EXTRA_SOLUTION_IMPLEMENTATIONS: JSON.stringify([
        { name: 'MDNCompany', path: implPath, sha256: goodSha },
      ]),
    }),
    /Duplicate extra solution name/,
  );

  // 6. Manifest implementation path mismatch fails closed
  const tamperedManifest = join(dir, 'tampered-manifest.json');
  writeFileSync(
    tamperedManifest,
    JSON.stringify({
      format: 'ontology-installation-v1',
      definition: 'ontology.json',
      definitionDigest: 'a'.repeat(64),
      implementation: { file: 'other.mjs', sha256: goodSha },
    }),
    'utf8',
  );
  await assert.rejects(
    loadInstallationWithExtras('/tmp/base.json', async () => base, {
      MDN_EXTRA_SOLUTION_IMPLEMENTATIONS: JSON.stringify([
        { name: 'MondayV2', path: implPath, sha256: goodSha, manifest: tamperedManifest },
      ]),
    }),
    /manifest implementation path/,
  );

  // 7. Duplicate function handler name fails closed
  const validManifest = join(dir, 'manifest.json');
  writeFileSync(
    validManifest,
    JSON.stringify({
      format: 'ontology-installation-v1',
      definition: 'ontology.json',
      definitionDigest: 'a'.repeat(64),
      implementation: { file: 'implementation.mjs', sha256: goodSha },
    }),
    'utf8',
  );
  const fnCollisionMerged = await loadInstallationWithExtras(
    '/tmp/base.json',
    async p =>
      p === '/tmp/base.json'
        ? base
        : makeFakeInstallation('MondayV2', { handlers: [['SharedFn', () => 'evil']] }),
    {
      MDN_EXTRA_SOLUTION_IMPLEMENTATIONS: JSON.stringify([
        { name: 'MondayV2', path: implPath, sha256: goodSha },
      ]),
    },
  );
  assert.throws(() => fnCollisionMerged.assemble({}), /function handler collision: SharedFn/);

  // 8. Duplicate source projection name fails closed
  const srcCollisionMerged = await loadInstallationWithExtras(
    '/tmp/base.json',
    async p =>
      p === '/tmp/base.json'
        ? base
        : makeFakeInstallation('MondayV2', { sources: [['SharedSource', { kind: 'evil' }]] }),
    {
      MDN_EXTRA_SOLUTION_IMPLEMENTATIONS: JSON.stringify([
        { name: 'MondayV2', path: implPath, sha256: goodSha },
      ]),
    },
  );
  assert.throws(() => srcCollisionMerged.assemble({}), /source projection collision: SharedSource/);
});

test('configureResidentEngineEnv forwards COMPONENT_SOURCE_SECRETS_* and preserveMultiSolutionEnvLines keeps multi-solution env intact', () => {
  const env = {
    FOUNDRY_PG_SCHEMA: 'eigos_v030',
    FOUNDRY_COMPONENT_SOURCE_SECRETS_FILE: '/var/lib/foundry/component-secrets.enc.json',
    FOUNDRY_COMPONENT_SOURCE_SECRETS_KEY_FILE: '/var/lib/foundry/component-secrets.key',
    MDN_EXTRA_SOLUTION_IMPLEMENTATIONS: '[{"name":"MondayV2","path":"/opt/monday/implementation.mjs","sha256":"' + 'a'.repeat(64) + '"}]',
  };
  configureResidentEngineEnv(env, '/var/lib/foundry/installation.json');
  assert.equal(env.EIGOS_COMPONENT_SOURCE_SECRETS_FILE, '/var/lib/foundry/component-secrets.enc.json');
  assert.equal(env.EIGOS_COMPONENT_SOURCE_SECRETS_KEY_FILE, '/var/lib/foundry/component-secrets.key');
  assert.equal(env.FOUNDRY_COMPONENT_SOURCE_SECRETS_FILE, '/var/lib/foundry/component-secrets.enc.json');
  assert.equal(env.FOUNDRY_COMPONENT_SOURCE_SECRETS_KEY_FILE, '/var/lib/foundry/component-secrets.key');
  assert.ok(env.MDN_EXTRA_SOLUTION_IMPLEMENTATIONS.includes('MondayV2'));

  // Empty/unset -> no-op
  assert.deepEqual(preserveMultiSolutionEnvLines({}, {}), []);

  // Existing env values preserved over fallback and formatted cleanly
  const preserved = preserveMultiSolutionEnvLines(
    {
      MDN_EXTRA_SOLUTION_IMPLEMENTATIONS: env.MDN_EXTRA_SOLUTION_IMPLEMENTATIONS,
      FOUNDRY_COMPONENT_SOURCE_SECRETS_FILE: '/var/lib/foundry/component-secrets.enc.json',
    },
    {
      FOUNDRY_COMPONENT_SOURCE_SECRETS_FILE: '/should/not/override',
      FOUNDRY_COMPONENT_SOURCE_SECRETS_KEY_FILE: '/var/lib/foundry/component-secrets.key',
    },
  );
  assert.deepEqual(preserved, [
    `MDN_EXTRA_SOLUTION_IMPLEMENTATIONS=${env.MDN_EXTRA_SOLUTION_IMPLEMENTATIONS}`,
    'FOUNDRY_COMPONENT_SOURCE_SECRETS_FILE=/var/lib/foundry/component-secrets.enc.json',
    'FOUNDRY_COMPONENT_SOURCE_SECRETS_KEY_FILE=/var/lib/foundry/component-secrets.key',
  ]);

  // Reject multiline env-injection
  assert.throws(
    () => preserveMultiSolutionEnvLines({ FOUNDRY_COMPONENT_SOURCE_SECRETS_FILE: '/tmp/a\nEIGOS_AUTH_MODE=none' }),
    /multiline value/,
  );
});

test('createPolicyMiddleware with nativeRbacScope strictly isolates MondayV2 profiles from MDNCompany & other organizations across all HTTP vectors', async t => {
  const srv = await startPolicyTestServer();
  t.after(() => srv.close());

  const mondayTokens = [
    ['monday_operator', TOKENS.mondayOperator],
    ['monday_research_agent', TOKENS.mondayResearch],
    ['monday_independent_evaluator', TOKENS.mondayEvaluator],
  ];

  for (const [roleName, token] of mondayTokens) {
    srv.forwarded.length = 0;

    // --- DENY cases (all must return 403 and NEVER reach native handler) ---
    const denyCases = [
      ['GET /ontology without query param', 'GET', '/ontology', {}],
      ['GET /ontology?ontology=MDNCompany', 'GET', '/ontology?ontology=MDNCompany', {}],
      ['GET /ontology duplicate query param smuggling', 'GET', '/ontology?ontology=MondayV2&ontology=MDNCompany', {}],
      ['GET /ontology cross-org header', 'GET', '/ontology?ontology=MondayV2', { headers: { 'X-Organization': 'other-org' } }],
      ['POST /ontology/query omitted ontology', 'POST', '/ontology/query', { body: { organization: 'monday', query: { type: 'Project' } } }],
      ['POST /ontology/query MDNCompany', 'POST', '/ontology/query', { body: { ontology: 'MDNCompany', organization: 'monday', query: { type: 'Project' } } }],
      ['POST /ontology/query omitted organization', 'POST', '/ontology/query', { body: { ontology: 'MondayV2', query: { type: 'Project' } } }],
      ['POST /ontology/query cross-org', 'POST', '/ontology/query', { body: { ontology: 'MondayV2', organization: 'acme', query: { type: 'Project' } } }],
      ['POST /ontology/query query-param override', 'POST', '/ontology/query?ontology=MDNCompany', { body: { ontology: 'MondayV2', organization: 'monday', query: { type: 'Task' } } }],
      ['POST /ontology/query cross-ontology header', 'POST', '/ontology/query', { headers: { 'X-Foundry-Ontology': 'MDNCompany' }, body: { ontology: 'MondayV2', organization: 'monday', query: { type: 'Task' } } }],
      ['POST /ontology/actions MDNCompany', 'POST', '/ontology/actions', { body: { ontology: 'MDNCompany', organization: 'monday', action: 'RegisterProject' } }],
      ['POST /ontology/sql omitted organization', 'POST', '/ontology/sql', { body: { ontology: 'MondayV2', query: 'SELECT 1' } }],
      ['POST /api/v2/ontologies/MDNCompany/sql/query', 'POST', '/api/v2/ontologies/MDNCompany/sql/query', { body: { organization: 'monday', query: 'SELECT 1' } }],
      ['POST /api/v2/ontologies/MondayV2/sql/query cross-org', 'POST', '/api/v2/ontologies/MondayV2/sql/query', { body: { organization: 'other', query: 'SELECT 1' } }],
      ['POST /ontology/functions omitted ontology', 'POST', '/ontology/functions', { body: { function: 'GetExecutiveOverview', input: {} } }],
      ['POST /ontology/functions MDNCompany', 'POST', '/ontology/functions', { body: { ontology: 'MDNCompany', function: 'GetExecutiveOverview', input: {} } }],
      ['POST /ontology/functions cross-org', 'POST', '/ontology/functions', { body: { ontology: 'MondayV2', organization: 'other', function: 'RunMondayResearch', input: {} } }],
      ['POST /ontology/services/read_object omitted _ontology', 'POST', '/ontology/services/read_object', { body: { type: 'Project', id: 'p1' } }],
      ['POST /ontology/services/read_object _ontology=MDNCompany', 'POST', '/ontology/services/read_object', { body: { _ontology: 'MDNCompany', type: 'Project', id: 'p1' } }],
      ['POST /ontology/services/read_object _organization=other', 'POST', '/ontology/services/read_object', { body: { _ontology: 'MondayV2', _organization: 'other', type: 'Item', id: 'i1' } }],
      ['POST /ontology/services/get_organization cross-org even with _ontology=MondayV2', 'POST', '/ontology/services/get_organization', { body: { _ontology: 'MondayV2', id: 'other' } }],
      ['POST /ontology/services/list_solution_installations wrong targetOntology', 'POST', '/ontology/services/list_solution_installations', { body: { _organization: 'monday', targetOntology: 'MDNCompany' } }],
      ['POST /ontology/services/install_solution_package wrong overlay ontology', 'POST', '/ontology/services/install_solution_package', { body: { _organization: 'monday', overlay: { ontologyId: 'MDNCompany', organizationId: 'monday' } } }],
      ['GET /ontology/scenarios omitted ontology', 'GET', '/ontology/scenarios', {}],
      ['POST /ontology/scenarios MDNCompany', 'POST', '/ontology/scenarios', { body: { ontology: 'MDNCompany', name: 'x' } }],
      ['POST /ingest/streams/MDNCompany/ds/s1', 'POST', '/ingest/streams/MDNCompany/ds/s1', { body: { rows: [] } }],
      ['POST /tasks disallowed endpoint', 'POST', '/tasks', { body: { ontology: 'MondayV2' } }],
    ];

    for (const [label, method, path, opts] of denyCases) {
      const res = await srv.request(method, path, { token, ...opts });
      assert.equal(res.status, 403, `${roleName}: ${label} must return 403, got ${res.status}`);
      assert.equal(res.data?.policyRole, roleName);
    }
    assert.equal(srv.forwarded.length, 0, `${roleName}: zero denied HTTP requests should reach native RBAC handler`);

    // --- MCP JSON-RPC DENY cases (HTTP 200 with structuredContent.status=403 & isError=true) ---
    const mcpDenyPayloads = [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'query_ontology', arguments: { query: { type: 'Project' } } } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'query_ontology', arguments: { ontology: 'MDNCompany', query: { type: 'Project' } } } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'ontology_read_object', arguments: { _ontology: 'MDNCompany', type: 'Project', id: 'p1' } } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'query_ontology', arguments: { _ontology: 'MondayV2', ontology: 'MDNCompany' } } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'query_ontology', arguments: { ontology: 'MondayV2', organization: 'other' } } },
      { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'ontology_get_organization', arguments: { id: 'other' } } },
    ];
    for (const rpc of mcpDenyPayloads) {
      const res = await srv.request('POST', '/mcp', { token, body: rpc });
      assert.equal(res.status, 200);
      assert.equal(res.data?.result?.isError, true, `${roleName}: MCP id=${rpc.id} must be denied`);
      assert.equal(res.data?.result?.structuredContent?.status, 403);
    }
    // Batch MCP with one disallowed call must reject entire batch
    const batchRes = await srv.request('POST', '/mcp', {
      token,
      body: [
        { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'query_ontology', arguments: { ontology: 'MondayV2', organization: 'monday' } } },
        { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'query_ontology', arguments: { ontology: 'MDNCompany' } } },
      ],
    });
    assert.equal(batchRes.status, 200);
    assert.equal(Array.isArray(batchRes.data), true);
    assert.equal(batchRes.data.every(item => item?.result?.isError === true), true);
    assert.equal(srv.forwarded.length, 0, `${roleName}: zero denied MCP calls should reach native RBAC handler`);

    // --- ALLOW cases targeting MondayV2 / org:monday (must pass through to native Foundry RBAC) ---
    const allowCases = [
      ['GET /health', 'GET', '/health', {}],
      ['GET /identity', 'GET', '/identity', {}],
      ['GET /ontology?ontology=MondayV2', 'GET', '/ontology?ontology=MondayV2', {}],
      ['POST /ontology/query MondayV2/monday', 'POST', '/ontology/query', { body: { ontology: 'MondayV2', organization: 'monday', query: { type: 'Item' } } }],
      ['POST /ontology/actions MondayV2/monday', 'POST', '/ontology/actions', { body: { ontology: 'MondayV2', organization: 'monday', action: 'RecordItem', input: {} } }],
      ['POST /ontology/sql MondayV2/monday', 'POST', '/ontology/sql', { body: { ontology: 'MondayV2', organization: 'monday', query: 'SELECT 1' } }],
      ['POST /api/v2/ontologies/MondayV2/sql/query', 'POST', '/api/v2/ontologies/MondayV2/sql/query', { body: { organization: 'monday', query: 'SELECT 1' } }],
      ['POST /ontology/functions MondayV2', 'POST', '/ontology/functions', { body: { ontology: 'MondayV2', organization: 'monday', function: 'RunMondayResearch', input: {} } }],
      ['POST /ontology/services/read_object MondayV2', 'POST', '/ontology/services/read_object', { body: { _ontology: 'MondayV2', _organization: 'monday', type: 'Item', id: 'i1' } }],
      ['POST /ontology/services/list_organizations', 'POST', '/ontology/services/list_organizations', { body: {} }],
      ['POST /ontology/services/list_solution_installations', 'POST', '/ontology/services/list_solution_installations', { body: { _organization: 'monday' } }],
      ['POST /ontology/services/install_solution_package', 'POST', '/ontology/services/install_solution_package', { body: { _organization: 'monday', overlay: { ontologyId: 'MondayV2', organizationId: 'monday' } } }],
      ['GET /ontology/scenarios?ontology=MondayV2', 'GET', '/ontology/scenarios?ontology=MondayV2', {}],
      ['POST /ontology/scenarios MondayV2', 'POST', '/ontology/scenarios', { body: { ontology: 'MondayV2', name: 'monday-scenario' } }],
      ['POST /ingest/streams/MondayV2/ds/s1', 'POST', '/ingest/streams/MondayV2/ds/s1', { body: { rows: [] } }],
      ['POST /mcp tools/call MondayV2', 'POST', '/mcp', { body: { jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name: 'query_ontology', arguments: { ontology: 'MondayV2', organization: 'monday' } } } }],
      ['POST /mcp ontology_list_organizations', 'POST', '/mcp', { body: { jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'ontology_list_organizations', arguments: {} } } }],
    ];

    for (const [label, method, path, opts] of allowCases) {
      const res = await srv.request(method, path, { token, ...opts });
      assert.equal(res.status, 200, `${roleName}: ${label} should pass to native RBAC, got ${res.status}: ${JSON.stringify(res.data)}`);
      assert.equal(res.data?.passedToNativeRbac, true);
    }

    // Verify installReadOps injected _ontology='MondayV2' when omitted
    const installListCall = srv.forwarded.find(c => c.path === '/ontology/services/list_solution_installations');
    assert.equal(installListCall?.body?._ontology, 'MondayV2');
  }
});

test('createPolicyMiddleware fails closed on misconfigured nativeRbacScope and preserves existing MDNCompany profiles unchanged', async t => {
  const badMatrix = {
    ...realMatrix,
    profiles: {
      ...realMatrix.profiles,
      bad_scope_same_ontology: {
        nativeRbacScope: { ontology: 'MDNCompany', organization: 'sonic' },
        clients: [{ clientId: 'bad-same-ont', owner: 'bad-same-ont' }],
      },
      bad_scope_malformed: {
        nativeRbacScope: 'invalid',
        clients: [{ clientId: 'bad-malformed', owner: 'bad-malformed' }],
      },
    },
  };
  const tokensDoc = makeTestTokensDoc();
  tokensDoc.tokens['bad-same-ont'] = {
    token: 'test_bad_same_ont_token_1111111111111111111111',
    owner: 'bad-same-ont',
    clientId: 'bad-same-ont',
    scopes: ['ontology:read'],
  };
  tokensDoc.tokens['bad-malformed'] = {
    token: 'test_bad_malformed_token_222222222222222222222',
    owner: 'bad-malformed',
    clientId: 'bad-malformed',
    scopes: ['ontology:read'],
  };

  const srv = await startPolicyTestServer(badMatrix, tokensDoc);
  t.after(() => srv.close());

  // Misconfigured nativeRbacScope profiles must fail closed with 403
  const sameOntRes = await srv.request('GET', '/health', { token: tokensDoc.tokens['bad-same-ont'].token });
  assert.equal(sameOntRes.status, 403);
  const malformedRes = await srv.request('GET', '/health', { token: tokensDoc.tokens['bad-malformed'].token });
  assert.equal(malformedRes.status, 403);

  // Existing MDNCompany operator profile passes through unchanged
  const opRes = await srv.request('POST', '/ontology/query', {
    token: TOKENS.operator,
    body: { query: { type: 'Project' } },
  });
  assert.equal(opRes.status, 200);
  assert.equal(opRes.data?.passedToNativeRbac, true);

  // Existing MDNCompany pa_readonly profile still denies restricted functions & allows /health
  const paDenied = await srv.request('POST', '/ontology/functions', {
    token: TOKENS.paReadonly,
    body: { function: 'GetExecutiveOverviewIncludingRestricted', input: {} },
  });
  assert.equal(paDenied.status, 403);
  const paHealth = await srv.request('GET', '/health', { token: TOKENS.paReadonly });
  assert.equal(paHealth.status, 200);
});

test('mcp-permissions-matrix.json declares all 3 MondayV2 nativeRbacScope profiles with zero secrets or host paths', () => {
  const raw = readFileSync(matrixPath, 'utf8');
  const parsed = JSON.parse(raw);

  // Existing MDNCompany profiles remain intact
  for (const requiredMdnProfile of ['operator', 'operator_reviewer', 'pa_readonly', 'pa_curator', 'crm_sync']) {
    assert.ok(parsed.profiles?.[requiredMdnProfile], `Missing existing MDNCompany profile '${requiredMdnProfile}'`);
    assert.equal(parsed.profiles[requiredMdnProfile].nativeRbacScope, undefined);
  }

  // All 3 MondayV2 profiles are present and strictly scoped
  const expectedMondayProfiles = [
    ['monday_operator', 'monday-operator'],
    ['monday_research_agent', 'monday-research-agent'],
    ['monday_independent_evaluator', 'monday-independent-evaluator'],
  ];
  for (const [profileKey, clientId] of expectedMondayProfiles) {
    const profile = parsed.profiles?.[profileKey];
    assert.ok(profile, `Missing MondayV2 profile '${profileKey}'`);
    assert.deepEqual(profile.nativeRbacScope, {
      ontology: 'MondayV2',
      organization: 'monday',
    });
    assert.ok(Array.isArray(profile.clients) && profile.clients.length === 1);
    assert.deepEqual(profile.clients[0], { clientId, owner: clientId });
    assert.equal('token' in profile.clients[0], false);
  }

  // Zero secret tokens or machine-specific paths in the committed matrix
  assert.equal(/\/Users\//.test(raw), false, 'mcp-permissions-matrix.json must not contain host-specific /Users/ paths');
  assert.equal(/"token"\s*:/.test(raw), false, 'mcp-permissions-matrix.json must not contain raw token fields');
  assert.equal(/mdn_[a-z_]+_[0-9a-f]{32,}/i.test(raw), false, 'mcp-permissions-matrix.json must not contain bearer token literals');
});
