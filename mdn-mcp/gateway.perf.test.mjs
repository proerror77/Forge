import assert from 'node:assert/strict';
import { Agent as HttpAgent, createServer, request as httpRequest } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';

import { createGatewayServer, selectContentEncoding } from './gateway.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_SCOPES_PATH = join(__dirname, 'app-scopes.json');
const APP_SCOPES_DOC = JSON.parse(readFileSync(APP_SCOPES_PATH, 'utf8'));

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const companyLinks = ['alpha', 'beta', 'gamma', 'delta'];

function buildSyntheticOntologyFixture(ontKey, { version, releaseDigest }) {
  const scope = APP_SCOPES_DOC.ontologies[ontKey];
  const objectTypes = scope.allowedObjectTypes.map(apiName => ({
    apiName,
    description: `Synthetic ${scope.id} ${apiName} object`,
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      status: { type: 'string' },
    },
  }));
  const functionTypes = scope.exposedQueries.map(apiName => ({
    apiName,
    description: `Synthetic query ${apiName}`,
    parameters: {
      type: 'object',
      properties: { limit: { type: 'integer' } },
      additionalProperties: false,
    },
  }));
  const actionTypes = scope.exposedActions.map(apiName => ({
    apiName,
    description: `Synthetic action ${apiName}`,
    parameters: {
      type: 'object',
      properties: { note: { type: 'string' } },
      additionalProperties: false,
    },
  }));
  const linkTypes =
    ontKey === 'personal'
      ? [{ apiName: 'MatterHasTask', from: 'Matter', to: 'Task' }]
      : companyLinks.map(name => ({
          apiName: name, from: { type: 'Project', name }, to: { type: 'Organization', name: 'owner' + name },
        }));

  return {
    version,
    digest: releaseDigest,
    document: {
      id: scope.id,
      version,
      objectTypes,
      functionTypes,
      actionTypes,
      linkTypes,
    },
  };
}

function rawHttpRequest(urlStr, { method = 'GET', headers = {}, body = null, agent = undefined, signal } = {}) {
  return new Promise((resolveReq, rejectReq) => {
    const target = new URL(urlStr);
    const bodyBuf = body === null || body === undefined ? null : Buffer.from(body, 'utf8');
    const reqHeaders = { ...headers };
    if (bodyBuf !== null) {
      reqHeaders['content-length'] = String(bodyBuf.length);
    }
    const start = performance.now();
    const req = httpRequest(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method,
        headers: reqHeaders,
        agent,
        signal,
      },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const elapsedMs = performance.now() - start;
          resolveReq({
            status: res.statusCode ?? 0,
            headers: res.headers,
            bodyBuffer: Buffer.concat(chunks),
            elapsedMs,
          });
        });
      },
    );
    req.on('error', rejectReq);
    if (bodyBuf !== null) req.end(bodyBuf);
    else req.end();
  });
}

async function startInstrumentedUpstream(ontKey, { releaseId, definitionDigest }) {
  const state = {
    healthy: true,
    release: { ontologyRelease: releaseId, definitionDigest },
    healthDelayMs: 0,
    mcpFailStatus: null,
    mcpRequests: [],
    healthRequests: [],
    connectionCount: 0,
  };

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString('utf8');

    if (req.url === '/health' && req.method === 'GET') {
      state.healthRequests.push({
        connection: req.headers.connection ?? null,
        ts: Date.now(),
      });
      if (state.healthDelayMs > 0) {
        await sleep(state.healthDelayMs);
      }
      if (!state.healthy) {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, status: 'degraded' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          status: 'ok',
          ...state.release,
        }),
      );
      return;
    }

    if (req.url === '/mcp' && req.method === 'POST') {
      const parsed = rawBody ? JSON.parse(rawBody) : null;
      state.mcpRequests.push({
        connection: req.headers.connection ?? null,
        authorization: req.headers.authorization ?? null,
        callerClientId: req.headers['x-mdn-caller-client-id'] ?? null,
        callerRole: req.headers['x-mdn-caller-role'] ?? null,
        rpc: parsed,
      });

      if (state.onMcp) await state.onMcp(parsed.params);
      if (state.mcpFailStatus) {
        res.writeHead(state.mcpFailStatus, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Injected upstream failure' }));
        return;
      }

      const payload = {
        upstream: ontKey,
        caller: req.headers['x-mdn-caller-client-id'] ?? null,
        seq: state.mcpRequests.length,
        items: [{ id: `${ontKey}-item-${state.mcpRequests.length}`, type: 'Organization' }],
      };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: parsed?.id ?? 1,
          result: {
            content: [{ type: 'text', text: JSON.stringify(payload) }],
            structuredContent: payload,
          },
        }),
      );
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  server.keepAliveTimeout = 60_000;
  server.on('connection', () => {
    state.connectionCount += 1;
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });

  const port = server.address().port;
  return {
    port,
    mcpUrl: `http://127.0.0.1:${port}/mcp`,
    healthUrl: `http://127.0.0.1:${port}/health`,
    state,
    close() {
      return new Promise(resolveClose => {
        server.close(() => resolveClose());
        server.closeIdleConnections?.();
      });
    },
  };
}

async function createPerfHarness(t, gatewayOverrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-mcp-perf-test-'));
  const companyMock = await startInstrumentedUpstream('company', {
    releaseId: 'rel_company_perf_1',
    definitionDigest: 'sha256_company_perf_v1',
  });
  const personalMock = await startInstrumentedUpstream('personal', {
    releaseId: 'rel_personal_perf_1',
    definitionDigest: 'sha256_personal_perf_v1',
  });

  const OPERATOR_TOKEN = 'mdn_mcp_perf_operator_11111111111111111111';
  const VIEWER_TOKEN = 'mdn_mcp_perf_viewer_2222222222222222222222';
  const REVIEWER_TOKEN = 'mdn_mcp_perf_reviewer_33333333333333333333';

  const gatewayTokensFile = join(dir, 'gateway-tokens.json');
  const companyTokensFile = join(dir, 'company-tokens.json');
  const personalTokensFile = join(dir, 'personal-tokens.json');
  const companyOntologyFile = join(dir, 'company-ontology.json');
  const personalOntologyFile = join(dir, 'personal-ontology.json');

  writeFileSync(
    gatewayTokensFile,
    JSON.stringify(
      {
        tokens: {
          operator: {
            token: OPERATOR_TOKEN,
            clientId: 'mdn-perf-operator',
            role: 'operator',
            ontologies: ['company', 'personal'],
          },
          viewer: {
            token: VIEWER_TOKEN,
            clientId: 'pa-perf-viewer',
            role: 'viewer',
            ontologies: ['company'],
            upstreamAliases: { company: 'viewer' },
          },
          reviewer: {
            token: REVIEWER_TOKEN,
            clientId: 'pa-perf-reviewer',
            role: 'reviewer',
            ontologies: ['company'],
            upstreamAliases: { company: 'reviewer' },
          },
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(
    companyTokensFile,
    JSON.stringify(
      {
        tokens: {
          operator: { token: 'mdn_up_op_1111111111111111111111111111' },
          viewer: { token: 'mdn_up_viewer_222222222222222222222222' },
          reviewer: { token: 'mdn_up_reviewer_3333333333333333333333' },
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(
    personalTokensFile,
    JSON.stringify(
      {
        tokens: {
          operator: { token: 'pers_up_op_111111111111111111111111111' },
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(
    companyOntologyFile,
    JSON.stringify(
      buildSyntheticOntologyFixture('company', {
        version: '0.7.2',
        releaseDigest: 'sha256_company_perf_v1',
      }),
      null,
      2,
    ),
  );
  writeFileSync(
    personalOntologyFile,
    JSON.stringify(
      buildSyntheticOntologyFixture('personal', {
        version: '1.4.0',
        releaseDigest: 'sha256_personal_perf_v1',
      }),
      null,
      2,
    ),
  );

  const gw = createGatewayServer({
    port: 0,
    host: '127.0.0.1',
    homeDir: dir,
    tokensFile: gatewayTokensFile,
    appScopesFile: APP_SCOPES_PATH,
    companyTokensFile,
    personalTokensFile,
    companyOntologyFile,
    personalOntologyFile,
    companyMcpUrl: companyMock.mcpUrl,
    personalMcpUrl: personalMock.mcpUrl,
    companyHealthUrl: companyMock.healthUrl,
    personalHealthUrl: personalMock.healthUrl,
    auditLogger: () => {},
    ...gatewayOverrides,
  });
  const info = await gw.listen();

  const clientAgent = new HttpAgent({ keepAlive: true, maxSockets: 32 });

  t.after(async () => {
    clientAgent.destroy();
    await gw.close();
    await companyMock.close();
    await personalMock.close();
    rmSync(dir, { recursive: true, force: true });
  });

  return {
    dir,
    gw,
    info,
    clientAgent,
    companyMock,
    personalMock,
    companyOntologyFile,
    personalOntologyFile,
    OPERATOR_TOKEN,
    VIEWER_TOKEN,
    REVIEWER_TOKEN,
  };
}

test('Perf 1: single-flight health probe coalescing and 3s TTL cache (< 2 ms cached hit)', async t => {
  const h = await createPerfHarness(t, { healthCacheTtlMs: 3_000 });
  // Simulate slow upstream health probes (~80 ms each)
  h.companyMock.state.healthDelayMs = 80;
  h.personalMock.state.healthDelayMs = 80;

  // 12 concurrent cold /health requests must coalesce into exactly 1 probe per upstream
  const coldStart = performance.now();
  const coldResults = await Promise.all(
    Array.from({ length: 12 }, () =>
      rawHttpRequest(h.info.healthUrl, { agent: h.clientAgent }),
    ),
  );
  const coldMs = performance.now() - coldStart;

  for (const r of coldResults) {
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.bodyBuffer.toString('utf8')), {
      ok: true,
      service: 'mdn-mcp',
      status: 'ok',
    });
  }
  assert.equal(h.companyMock.state.healthRequests.length, 1, 'Company health probe must be single-flight coalesced');
  assert.equal(h.personalMock.state.healthRequests.length, 1, 'Personal health probe must be single-flight coalesced');

  // Warm cached hits within 3s TTL must make 0 upstream calls and finish in < 2 ms
  const warmLatencies = [];
  for (let i = 0; i < 10; i++) {
    const r = await rawHttpRequest(h.info.healthUrl, { agent: h.clientAgent });
    assert.equal(r.status, 200);
    warmLatencies.push(r.elapsedMs);
  }
  const secondHitMs = warmLatencies[0];
  warmLatencies.sort((a, b) => a - b);
  const medianWarmMs = warmLatencies[Math.floor(warmLatencies.length / 2)];

  assert.equal(h.companyMock.state.healthRequests.length, 1, 'TTL cache must serve warm /health without re-probing company');
  assert.equal(h.personalMock.state.healthRequests.length, 1, 'TTL cache must serve warm /health without re-probing personal');
  assert.ok(medianWarmMs < 2, `Expected median warm /health < 2 ms, got ${medianWarmMs.toFixed(3)} ms`);
  assert.ok(secondHitMs < 5, `Expected second /health hit < 5 ms, got ${secondHitMs.toFixed(3)} ms`);

  // Authenticated /health for company-only viewer reuses cached company probe and never touches personal
  const authHealth = await rawHttpRequest(h.info.healthUrl, {
    agent: h.clientAgent,
    headers: { authorization: `Bearer ${h.VIEWER_TOKEN}` },
  });
  assert.equal(authHealth.status, 200);
  const authBody = JSON.parse(authHealth.bodyBuffer.toString('utf8'));
  assert.equal(authBody.ok, true);
  assert.equal(authBody.ontologies.company.releaseId, 'rel_company_perf_1');
  assert.equal(authBody.ontologies.personal, undefined);
  assert.equal(h.companyMock.state.healthRequests.length, 1, 'Authenticated /health should reuse warm company cache');

  console.log(
    `[perf-bench] /health cold (80ms upstream, 12x single-flight)=${coldMs.toFixed(2)}ms | warm median=${medianWarmMs.toFixed(3)}ms (${(coldMs / Math.max(medianWarmMs, 0.001)).toFixed(0)}x faster)`,
  );
});

test('Perf 2: ?fresh=1 bypass, active failure invalidation, TTL expiry, and 503 degraded without stale ok', async t => {
  const h = await createPerfHarness(t, { healthCacheTtlMs: 3_000 });

  // Warm cache with healthy status
  const first = await rawHttpRequest(h.info.healthUrl, { agent: h.clientAgent });
  assert.equal(first.status, 200);
  assert.equal(h.companyMock.state.healthRequests.length, 1);

  // Upstream goes down; ?fresh=1 must bypass cache, clear stale ok, and surface 503 degraded
  h.companyMock.state.healthy = false;
  const freshDown = await rawHttpRequest(`${h.info.healthUrl}?fresh=1`, { agent: h.clientAgent });
  assert.equal(freshDown.status, 503);
  assert.deepEqual(JSON.parse(freshDown.bodyBuffer.toString('utf8')), {
    ok: false,
    service: 'mdn-mcp',
    status: 'degraded',
  });
  assert.equal(h.companyMock.state.healthRequests.length, 2, '?fresh=1 must bypass TTL cache');

  // Subsequent normal /health must NOT return stale ok; failure is not cached so it re-probes
  const stillDown = await rawHttpRequest(h.info.healthUrl, { agent: h.clientAgent });
  assert.equal(stillDown.status, 503);
  assert.equal(h.companyMock.state.healthRequests.length, 3, 'Failed health status must not stick in cache');

  // Upstream recovers; next normal /health immediately observes recovery (200 ok)
  h.companyMock.state.healthy = true;
  const recovered = await rawHttpRequest(h.info.healthUrl, { agent: h.clientAgent });
  assert.equal(recovered.status, 200);
  assert.equal(h.companyMock.state.healthRequests.length, 4);

  // Active MCP failure must immediately invalidate cached healthy status so /health surfaces 503 without waiting for TTL
  h.companyMock.state.mcpFailStatus = 503;
  h.companyMock.state.healthy = false;
  const failedMcp = await rawHttpRequest(h.info.mcpUrl, {
    method: 'POST',
    agent: h.clientAgent,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${h.OPERATOR_TOKEN}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'company_query_objects', arguments: { objectType: 'Organization' } },
    }),
  });
  assert.equal(failedMcp.status, 200);
  const failedMcpJson = JSON.parse(failedMcp.bodyBuffer.toString('utf8'));
  assert.ok(failedMcpJson.error, 'Expected JSON-RPC error on upstream 503');

  const postFailureHealth = await rawHttpRequest(h.info.healthUrl, { agent: h.clientAgent });
  assert.equal(postFailureHealth.status, 503, 'Active upstream failure must invalidate health cache immediately');
  assert.equal(h.companyMock.state.healthRequests.length, 5);

  // Short TTL expiry verification
  const shortHarness = await createPerfHarness(t, { healthCacheTtlMs: 80 });
  const r1 = await rawHttpRequest(shortHarness.info.healthUrl, { agent: shortHarness.clientAgent });
  assert.equal(r1.status, 200);
  assert.equal(shortHarness.companyMock.state.healthRequests.length, 1);
  await sleep(110);
  const r2 = await rawHttpRequest(shortHarness.info.healthUrl, { agent: shortHarness.clientAgent });
  assert.equal(r2.status, 200);
  assert.equal(shortHarness.companyMock.state.healthRequests.length, 2, 'Expired TTL must trigger fresh upstream probe');
});

test('Perf 3: HTTP Keep-Alive connection pooling reuses single warm TCP socket and never caches across principals', async t => {
  const h = await createPerfHarness(t);

  const callTool = async (token, id) => {
    const res = await rawHttpRequest(h.info.mcpUrl, {
      method: 'POST',
      agent: h.clientAgent,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name: 'company_query_objects', arguments: { objectType: 'Organization' } },
      }),
    });
    assert.equal(res.status, 200);
    return {
      elapsedMs: res.elapsedMs,
      payload: JSON.parse(res.bodyBuffer.toString('utf8')),
    };
  };

  // Run 15 sequential calls alternating operator and viewer principals
  const latencies = [];
  for (let i = 1; i <= 15; i++) {
    const token = i % 2 === 1 ? h.OPERATOR_TOKEN : h.VIEWER_TOKEN;
    const expectedClientId = i % 2 === 1 ? 'mdn-perf-operator' : 'pa-perf-viewer';
    const expectedUpstreamTok =
      i % 2 === 1
        ? 'Bearer mdn_up_op_1111111111111111111111111111'
        : 'Bearer mdn_up_viewer_222222222222222222222222';

    const { elapsedMs, payload } = await callTool(token, i);
    latencies.push(elapsedMs);
    assert.equal(payload.error, undefined);
    assert.equal(payload.result.structuredContent.caller, expectedClientId);
    assert.equal(payload.result.structuredContent.seq, i, 'Tool call results must never be cached across calls/principals');

    const lastReq = h.companyMock.state.mcpRequests.at(-1);
    assert.equal(lastReq.authorization, expectedUpstreamTok);
    assert.equal(lastReq.callerClientId, expectedClientId);
    assert.equal(lastReq.connection, 'keep-alive');
  }

  assert.equal(h.companyMock.state.mcpRequests.length, 15);
  assert.equal(
    h.companyMock.state.connectionCount,
    1,
    `Expected exactly 1 pooled keep-alive TCP connection to upstream, got ${h.companyMock.state.connectionCount}`,
  );

  const warmAvgMs = latencies.slice(1).reduce((a, b) => a + b, 0) / (latencies.length - 1);
  console.log(
    `[perf-bench] /mcp keep-alive pool: 15 sequential calls over ${h.companyMock.state.connectionCount} TCP socket | avg warm RTT=${warmAvgMs.toFixed(3)}ms`,
  );
});

test('Perf 4: getCompiledCatalog memoizes per release digest and pre-compiles reviewer schemas', async t => {
  const h = await createPerfHarness(t);

  const c1 = h.gw.getCompiledCatalog();
  const c2 = h.gw.getCompiledCatalog();
  assert.strictEqual(c1, c2, 'Unchanged files must return identical catalog object');
  assert.ok(c1.releaseDigest.includes('company:sha256_company_perf_v1'));

  // Rewrite company ontology file with different formatting (changes mtime & size) but SAME release digest
  const sameDoc = buildSyntheticOntologyFixture('company', {
    version: '0.7.2',
    releaseDigest: 'sha256_company_perf_v1',
  });
  await sleep(15);
  writeFileSync(h.companyOntologyFile, JSON.stringify(sameDoc, null, 4) + '\n   \n');

  const c3 = h.gw.getCompiledCatalog();
  assert.equal(c3.releaseDigest, c1.releaseDigest);
  assert.strictEqual(c3.tools, c1.tools, 'Same release digest must reuse compiled tools without recompiling');
  assert.strictEqual(c3.routes, c1.routes, 'Same release digest must reuse compiled routes without recompiling');

  // Reviewer tools must use pre-compiled _scenarioId required schema without per-request cloning
  const reviewerPrincipal = {
    alias: 'reviewer',
    clientId: 'pa-perf-reviewer',
    role: 'reviewer',
    ontologies: ['company'],
    allowedTools: null,
    deniedTools: new Set(),
    upstreamTokens: {},
    upstreamAliases: {},
    allowLiveActions: false,
  };
  const revTools1 = h.gw.getToolsForPrincipal(reviewerPrincipal, c3);
  const revTools2 = h.gw.getToolsForPrincipal(reviewerPrincipal, c3);
  const actionIdx = revTools1.findIndex(tool => tool.name === 'company_RecordCommitment');
  assert.ok(actionIdx >= 0);
  assert.ok(revTools1[actionIdx].inputSchema.required.includes('_scenarioId'));
  assert.strictEqual(
    revTools1[actionIdx],
    revTools2[actionIdx],
    'Reviewer action tool schema must be pre-compiled and reused across calls',
  );

  // Updating release digest triggers clean recompilation
  const nextDoc = buildSyntheticOntologyFixture('company', {
    version: '0.7.3',
    releaseDigest: 'sha256_company_perf_v2',
  });
  await sleep(15);
  writeFileSync(h.companyOntologyFile, JSON.stringify(nextDoc, null, 2));

  const c4 = h.gw.getCompiledCatalog();
  assert.notEqual(c4.releaseDigest, c1.releaseDigest);
  assert.notStrictEqual(c4.tools, c1.tools, 'New release digest must compile fresh catalog');
  assert.equal(c4.catalogMeta.company.version, '0.7.3');

  // Reverting to v1 digest hits LRU release-digest memo cache
  await sleep(15);
  writeFileSync(h.companyOntologyFile, JSON.stringify(sameDoc, null, 2));
  const c5 = h.gw.getCompiledCatalog();
  assert.strictEqual(c5.tools, c1.tools, 'Returning to previously compiled release digest should hit memo cache');
});

test('Perf 5: native node:zlib gzip/brotli compression (>= 1024 B) and Vary: Accept-Encoding', async t => {
  // Unit tests for RFC 9110 Accept-Encoding negotiation
  assert.equal(selectContentEncoding(undefined), null);
  assert.equal(selectContentEncoding('identity'), null);
  assert.equal(selectContentEncoding('gzip'), 'gzip');
  assert.equal(selectContentEncoding('br'), 'br');
  assert.equal(selectContentEncoding('gzip, deflate, br'), 'br');
  assert.equal(selectContentEncoding('br;q=0.5, gzip;q=0.9'), 'gzip');
  assert.equal(selectContentEncoding('br;q=0, gzip;q=1'), 'gzip');
  assert.equal(selectContentEncoding('br;q=0, gzip;q=0'), null);
  assert.equal(selectContentEncoding('*'), 'br');

  const h = await createPerfHarness(t);
  const toolsListBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });

  // 1) Plain (no Accept-Encoding): uncompressed, Vary: Accept-Encoding set
  const plainRes = await rawHttpRequest(h.info.mcpUrl, {
    method: 'POST',
    agent: h.clientAgent,
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${h.OPERATOR_TOKEN}`,
    },
    body: toolsListBody,
  });
  assert.equal(plainRes.status, 200);
  assert.equal(plainRes.headers['content-encoding'], undefined);
  assert.equal(plainRes.headers.vary, 'Accept-Encoding');
  assert.ok(plainRes.bodyBuffer.length >= 1024, 'Expected tools/list JSON payload >= 1024 bytes');
  const plainJson = JSON.parse(plainRes.bodyBuffer.toString('utf8'));
  assert.ok(Array.isArray(plainJson.result.tools) && plainJson.result.tools.length > 20);

  // 2) Gzip compression
  const gzipRes = await rawHttpRequest(h.info.mcpUrl, {
    method: 'POST',
    agent: h.clientAgent,
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'accept-encoding': 'gzip',
      authorization: `Bearer ${h.OPERATOR_TOKEN}`,
    },
    body: toolsListBody,
  });
  assert.equal(gzipRes.status, 200);
  assert.equal(gzipRes.headers['content-encoding'], 'gzip');
  assert.equal(gzipRes.headers.vary, 'Accept-Encoding');
  assert.ok(gzipRes.bodyBuffer.length < plainRes.bodyBuffer.length);
  const gzipDecoded = JSON.parse(gunzipSync(gzipRes.bodyBuffer).toString('utf8'));
  assert.deepEqual(gzipDecoded, plainJson);

  // 3) Brotli compression (preferred when br & gzip both offered)
  const brRes = await rawHttpRequest(h.info.mcpUrl, {
    method: 'POST',
    agent: h.clientAgent,
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'accept-encoding': 'gzip, deflate, br',
      authorization: `Bearer ${h.OPERATOR_TOKEN}`,
    },
    body: toolsListBody,
  });
  assert.equal(brRes.status, 200);
  assert.equal(brRes.headers['content-encoding'], 'br');
  assert.equal(brRes.headers.vary, 'Accept-Encoding');
  assert.ok(brRes.bodyBuffer.length < plainRes.bodyBuffer.length);
  const brDecoded = JSON.parse(brotliDecompressSync(brRes.bodyBuffer).toString('utf8'));
  assert.deepEqual(brDecoded, plainJson);

  // 4) Explicitly rejected encodings (q=0) stay uncompressed
  const q0Res = await rawHttpRequest(h.info.mcpUrl, {
    method: 'POST',
    agent: h.clientAgent,
    headers: {
      'content-type': 'application/json',
      'accept-encoding': 'br;q=0, gzip;q=0',
      authorization: `Bearer ${h.OPERATOR_TOKEN}`,
    },
    body: toolsListBody,
  });
  assert.equal(q0Res.status, 200);
  assert.equal(q0Res.headers['content-encoding'], undefined);
  assert.equal(q0Res.headers.vary, 'Accept-Encoding');

  // 5) Small JSON response (< 1024 B, e.g. unauthenticated /health) is NEVER compressed
  const smallHealth = await rawHttpRequest(h.info.healthUrl, {
    agent: h.clientAgent,
    headers: { 'accept-encoding': 'br, gzip' },
  });
  assert.equal(smallHealth.status, 200);
  assert.ok(smallHealth.bodyBuffer.length < 1024);
  assert.equal(smallHealth.headers['content-encoding'], undefined);
  assert.equal(smallHealth.headers.vary, 'Accept-Encoding');
  assert.deepEqual(JSON.parse(smallHealth.bodyBuffer.toString('utf8')), {
    ok: true,
    service: 'mdn-mcp',
    status: 'ok',
  });

  console.log(
    `[perf-bench] tools/list compression: raw=${plainRes.bodyBuffer.length}B | gzip=${gzipRes.bodyBuffer.length}B (${((1 - gzipRes.bodyBuffer.length / plainRes.bodyBuffer.length) * 100).toFixed(1)}% saved) | br=${brRes.bodyBuffer.length}B (${((1 - brRes.bodyBuffer.length / plainRes.bodyBuffer.length) * 100).toFixed(1)}% saved)`,
  );
});

async function callBatch(h, calls, token = h.OPERATOR_TOKEN) {
  const res = await rawHttpRequest(h.info.mcpUrl, {
    method: 'POST',
    agent: h.clientAgent,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(calls.map(([name, args], id) => ({
      jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args },
    }))),
  });
  assert.equal(res.status, 200);
  return JSON.parse(res.bodyBuffer.toString('utf8'));
}

test('静态身份随配置轮换、撤销与权限变更立即更新，重复值沿用最后一条', async t => {
  const h = await createPerfHarness(t);
  const authenticate = token => h.gw.authenticateRequest({ headers: { authorization: `Bearer ${token}` } });
  const save = tokens => writeFileSync(h.gw.config.tokensFile, JSON.stringify({ tokens }));
  assert.equal(authenticate(h.OPERATOR_TOKEN).role, 'operator');
  const profiles = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [
    `agent-${i}`, { token: `test-profile-${i}`, role: 'viewer', ontologies: ['company'] },
  ]));
  save({ ...profiles, operator: h.OPERATOR_TOKEN, last: { token: ` ${h.OPERATOR_TOKEN} `, role: 'viewer', ontologies: ['personal'] } });
  for (const i of [0, 2453, 4999]) assert.equal(authenticate(`test-profile-${i}`).alias, `agent-${i}`);
  const restricted = authenticate(h.OPERATOR_TOKEN);
  assert.equal(restricted.role, 'viewer');
  assert.deepEqual(restricted.ontologies, ['personal']);
  assert.equal(authenticate(h.VIEWER_TOKEN), null);
  save({ operator: h.OPERATOR_TOKEN, invalid: { token: h.OPERATOR_TOKEN, role: 'invalid' } });
  assert.equal(authenticate(h.OPERATOR_TOKEN), null);
  save({ operator: h.REVIEWER_TOKEN });
  assert.equal(authenticate(h.OPERATOR_TOKEN), null);
  assert.equal(authenticate(h.REVIEWER_TOKEN).role, 'operator');
  writeFileSync(h.gw.config.tokensFile, '{');
  assert.equal(authenticate(h.REVIEWER_TOKEN), null);
});

const point = ['company_get_object', { objectType: 'Organization', id: 'o' }];
const personalPoint = ['personal_get_object', { objectType: 'Person', id: 'p' }];
const heavy = ['company_query_objects', { objectType: 'Organization' }];

async function callSingle(h, token, [name, args], signal) {
  const res = await rawHttpRequest(h.info.mcpUrl, {
    method: 'POST', agent: false, signal,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  assert.equal(res.status, 200);
  return JSON.parse(res.bodyBuffer);
}

// 等待指定数量的独立 POST 读完并进入网关，避免用固定延时猜测排队顺序。
function arrivals(h, count) {
  const tokens = [];
  return new Promise(resolve => {
    const observe = req => req.once('end', () => {
      tokens.push(req.headers.authorization.slice(7));
      if (tokens.length === count) {
        h.gw.server.off('request', observe);
        setImmediate(() => resolve(tokens));
      }
    });
    h.gw.server.on('request', observe);
  });
}

test('同域满载后按身份轮转，不让单个批次占满等候队列', { timeout: 10000 }, async t => {
  const h = await createPerfHarness(t);
  const { state } = h.companyMock;
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), next = Promise.withResolvers();
  state.onMcp = () => {
    if (state.mcpRequests.length === 1) return release.promise;
    if (state.mcpRequests.length === 2) {
      entered.resolve();
      return next.promise;
    }
  };
  const batch = callBatch(h, Array(14).fill(heavy));
  await entered.promise;
  const arrived = arrivals(h, 2);
  const others = [h.VIEWER_TOKEN, h.REVIEWER_TOKEN].map(token => callSingle(h, token, heavy));
  try {
    const order = await arrived;
    next.resolve();
    const rows = await Promise.all(others);
    assert.deepEqual(rows.map(row => row.result.structuredContent.caller), ['pa-perf-viewer', 'pa-perf-reviewer']);
    assert.deepEqual(state.mcpRequests.slice(2, 5).map(row => row.callerClientId), [
      'mdn-perf-operator', ...order.map(token => token === h.VIEWER_TOKEN ? 'pa-perf-viewer' : 'pa-perf-reviewer'),
    ]);
  } finally {
    release.resolve();
    next.resolve();
    await batch;
  }
  assert.equal(state.mcpRequests.length, 16);
});

test('大批次目录不可读时逐条报错，保留 ping、通知与请求 ID 语义', async t => {
  const h = await createPerfHarness(t);
  rmSync(h.companyOntologyFile);
  const messages = [
    { jsonrpc: '2.0', id: 'before', method: 'ping' },
    { jsonrpc: '2.0', method: 'tools/call', params: { name: heavy[0], arguments: heavy[1] } },
    ...Array.from({ length: 8 }, (_, id) => ({
      jsonrpc: '2.0', id, method: 'tools/call', params: { name: point[0], arguments: point[1] },
    })),
    { jsonrpc: '2.0', id: 'after', method: 'ping' },
  ];
  const res = await rawHttpRequest(h.info.mcpUrl, {
    method: 'POST', headers: { authorization: `Bearer ${h.OPERATOR_TOKEN}` }, body: JSON.stringify(messages),
  });
  assert.equal(res.status, 200);
  const rows = JSON.parse(res.bodyBuffer);
  assert.deepEqual(rows.map(r => r.id), ['before', 0, 1, 2, 3, 4, 5, 6, 7, 'after']);
  assert.deepEqual(rows[0].result, {});
  assert.deepEqual(rows.at(-1).result, {});
  assert.ok(rows.slice(1, -1).every(r => r.error?.code === -32000 && !r.result));
  assert.equal(h.companyMock.state.mcpRequests.length, 0);
  assert.equal(h.personalMock.state.mcpRequests.length, 0);
});

test('多身份共用的每域重查询队列最多等待 24 项，另一域仍立即可用', { timeout: 10000 }, async t => {
  const entered = Promise.withResolvers(), full = Promise.withResolvers(), release = Promise.withResolvers();
  const h = await createPerfHarness(t, { auditLogger: entry => {
    if (entry.clientId === 'pa-perf-viewer' && entry.overloaded) full.resolve();
  } });
  const { state } = h.companyMock;
  state.onMcp = () => {
    if (state.mcpRequests.length === 2) entered.resolve();
    return release.promise;
  };
  const calls = [callBatch(h, Array(14).fill(heavy))];
  try {
    await entered.promise;
    // 确认第一批占用两个活动名额，再用第二批第 13 项的拒绝确认 12 项已经入队。
    calls.push(callBatch(h, Array(13).fill(heavy), h.VIEWER_TOKEN));
    await full.promise;
    const busy = await callSingle(h, h.REVIEWER_TOKEN, heavy);
    assert.equal(busy.result.structuredContent.status, 429);
    const personal = await callSingle(h, h.OPERATOR_TOKEN, ['personal_ListEvents', {}]);
    assert.equal(personal.result.structuredContent.upstream, 'personal');
  } finally {
    release.resolve();
  }
  const rows = (await Promise.all(calls)).flat();
  assert.equal(rows.at(-1).result.structuredContent.status, 429);
  assert.equal(rows.filter(row => row.result.structuredContent.upstream === 'company').length, 26);
  assert.equal(state.mcpRequests.length, 26);
});

test('大请求体在每队列按批次计一次，单客户等候超过 8 MiB 即拒绝', async t => {
  const h = await createPerfHarness(t);
  const { state } = h.companyMock;
  const release = Promise.withResolvers();
  state.onMcp = () => release.promise;
  const body = JSON.stringify(Array.from({ length: 3 }, (_, id) => ({
    jsonrpc: '2.0', id, method: 'tools/call', params: { name: heavy[0], arguments: heavy[1] },
  }))).padEnd(3 * 1024 * 1024);
  const post = async () => {
    const res = await rawHttpRequest(h.info.mcpUrl, {
      method: 'POST', headers: { authorization: `Bearer ${h.VIEWER_TOKEN}` }, body,
    });
    return JSON.parse(res.bodyBuffer);
  };
  const arrived = arrivals(h, 2);
  const calls = [post(), post()];
  try {
    await arrived;
    const overflow = await post();
    assert.ok(overflow.every(row => row.result.structuredContent.status === 429));
  } finally {
    release.resolve();
  }
  const rows = (await Promise.all(calls)).flat();
  assert.equal(rows.filter(row => row.result.structuredContent.upstream === 'company').length, 6);
  assert.equal(state.mcpRequests.length, 6);
});

test('遍历过程中上游身份绑定变化，禁止换凭据继续取关联', async t => {
  const h = await createPerfHarness(t);
  const { state } = h.companyMock;
  state.onMcp = () => {
    const { tokensFile } = h.gw.config.upstreams.company;
    const bindings = JSON.parse(readFileSync(tokensFile));
    bindings.tokens.viewer.token = 'rotated';
    writeFileSync(tokensFile, JSON.stringify(bindings));
  };
  const row = await callSingle(h, h.VIEWER_TOKEN,
    ['company_get_object', { objectType: 'Project', id: 'p', followLinks: companyLinks }]);
  assert.equal(row.result.structuredContent.status, 403);
  assert.deepEqual(state.mcpRequests.map(r => r.rpc.params.name), ['ontology_read_object']);
});

test('独立重查询排队后重新核对授权、上游绑定与路由', async t => {
  const audit = [];
  const h = await createPerfHarness(t, { auditLogger: row => audit.push(row) });
  const { state } = h.companyMock;
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  state.onMcp = () => {
    if (state.mcpRequests.length === 2) entered.resolve();
    return release.promise;
  };
  const active = callBatch(h, [heavy, heavy]);
  await entered.promise;
  const arrived = arrivals(h, 3);
  const calls = [
    callSingle(h, h.VIEWER_TOKEN, heavy),
    callSingle(h, h.REVIEWER_TOKEN, heavy),
    callSingle(h, h.OPERATOR_TOKEN, ['company_ListActiveOpportunities', {}]),
  ];
  await arrived;
  const { tokensFile, upstreams } = h.gw.config;
  const auth = JSON.parse(readFileSync(tokensFile));
  delete auth.tokens.viewer;
  writeFileSync(tokensFile, JSON.stringify(auth));
  const bindings = JSON.parse(readFileSync(upstreams.company.tokensFile));
  bindings.tokens.reviewer.token = 'rotated';
  writeFileSync(upstreams.company.tokensFile, JSON.stringify(bindings));
  h.gw.getCompiledCatalog().routes.delete('company_ListActiveOpportunities');
  release.resolve();
  await active;
  const rows = await Promise.all(calls);
  assert.ok(rows.every(row => row.result.structuredContent.status === 403));
  assert.equal(state.mcpRequests.length, 2);
  assert.equal(audit.filter(row => !row.allowed && row.isError && !row.overloaded).length, 3);
});

test('同一身份重查询满载时拒绝多余请求，断连立即腾出队位', { timeout: 10000 }, async t => {
  const cancelled = Promise.withResolvers();
  const h = await createPerfHarness(t, { auditLogger: row => {
    if (row.isError && !row.overloaded) cancelled.resolve();
  } });
  const { state } = h.companyMock;
  const release = Promise.withResolvers();
  state.onMcp = () => release.promise;
  const initial = arrivals(h, 13);
  const calls = Array.from({ length: 13 }, () => callSingle(h, h.VIEWER_TOKEN, heavy));
  await initial;
  const arrived = arrivals(h, 1);
  const controller = new AbortController();
  const aborted = assert.rejects(callSingle(h, h.VIEWER_TOKEN, heavy, controller.signal), { name: 'AbortError' });
  try {
    await arrived;
    const busy = await callSingle(h, h.VIEWER_TOKEN, heavy);
    assert.equal(busy.result.structuredContent.code, 'ONTOLOGY_READ_BUSY');
    controller.abort();
    await Promise.all([aborted, cancelled.promise]);
    const replacement = arrivals(h, 1);
    calls.push(callSingle(h, h.VIEWER_TOKEN, heavy));
    await replacement;
  } finally {
    release.resolve();
  }
  assert.ok((await Promise.all(calls)).every(row => row.result.structuredContent.caller === 'pa-perf-viewer'));
  assert.equal(state.mcpRequests.length, 14);
});

test('定时器延后时即使上游超时较长或关闭，独立读取排队仍限两秒', async t => {
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  for (const [upstreamTimeoutMs, elapsed] of [[60_000, 2_001], [0, 2_001], [200, 201]]) {
    const h = await createPerfHarness(t, { upstreamTimeoutMs });
    const { state } = h.companyMock;
    const release = Promise.withResolvers();
    state.onMcp = () => release.promise;
    const arrived = arrivals(h, 3);
    const calls = Array.from({ length: 3 }, () => callSingle(h, h.VIEWER_TOKEN, heavy));
    await arrived;
    now += elapsed;
    release.resolve();
    const rows = await Promise.all(calls);
    assert.equal(rows.filter(row => row.result.structuredContent.code === 'ONTOLOGY_READ_BUSY').length, 1);
    assert.equal(state.mcpRequests.length, 2);
  }
});

test('独立重查询排队与上游传输共享同一个超时预算', async t => {
  const h = await createPerfHarness(t, { upstreamTimeoutMs: 500 });
  const { state } = h.companyMock;
  state.onMcp = () => sleep(320);
  const rows = await Promise.all(Array.from({ length: 3 }, () => callSingle(h, h.VIEWER_TOKEN, heavy)));
  assert.equal(rows.filter(row => row.result?.structuredContent.caller === 'pa-perf-viewer').length, 2);
  assert.match(rows.find(row => row.error).error.message, /timed out/);
  assert.equal(state.mcpRequests.length, 3);
});

test('千条点读按需启动，保持顺序、逐条权限与通知语义', async t => {
  const h = await createPerfHarness(t);
  let active = 0, peak = 0;
  h.companyMock.state.onMcp = async () => {
    peak = Math.max(peak, ++active);
    await sleep(2);
    active--;
  };
  const messages = Array.from({ length: 1000 }, (_, id) => ({
    jsonrpc: '2.0', id, method: 'tools/call', params: { name: point[0], arguments: { ...point[1], id: String(id) } },
  }));
  delete messages[1].id;
  messages[2].params = { name: personalPoint[0], arguments: personalPoint[1] };
  const response = await rawHttpRequest(h.info.mcpUrl, {
    method: 'POST', headers: { authorization: `Bearer ${h.VIEWER_TOKEN}` }, body: JSON.stringify(messages),
  });
  const rows = JSON.parse(response.bodyBuffer);
  assert.equal(response.status, 200);
  assert.deepEqual(rows.map(r => r.id), messages.filter(m => m.id !== undefined).map(m => m.id));
  assert.equal(rows[1].result.structuredContent.status, 403);
  assert.ok(rows.every(r => r.id === 2 || r.result.structuredContent.caller === 'pa-perf-viewer'));
  assert.equal(h.personalMock.state.mcpRequests.length, 0);
  assert.equal(h.companyMock.state.mcpRequests.length, 998);
  assert.equal(peak, 8);
});

test('批次执行中目录切换时拒绝将剩余点读改为动作', async t => {
  const h = await createPerfHarness(t);
  const routes = h.gw.getCompiledCatalog().routes;
  const state = h.companyMock.state;
  state.onMcp = async () => {
    if (state.mcpRequests.length === 1) routes.set(point[0], routes.get('company_RegisterProject'));
  };
  const rows = await callBatch(h, Array(12).fill(point));
  assert.equal(state.mcpRequests.length, 8);
  assert.ok(rows.slice(8).every(r => r.result.structuredContent.status === 403));
});

test('首波派发后撤销身份或收窄范围，未派发与排队中的点读均重新核对权限', async t => {
  const audit = [];
  const h = await createPerfHarness(t, { auditLogger: entry => audit.push(entry) });
  const original = readFileSync(h.gw.config.tokensFile, 'utf8');
  const state = h.companyMock.state;
  for (const queued of [false, true]) {
    writeFileSync(h.gw.config.tokensFile, original);
    state.mcpRequests.length = 0;
    state.onMcp = async () => {
      if (state.mcpRequests.length !== 1) return;
      const config = JSON.parse(original);
      if (queued) config.tokens.viewer.ontologies = [];
      else delete config.tokens.viewer;
      writeFileSync(h.gw.config.tokensFile, JSON.stringify(config));
    };
    const calls = Array(12).fill(point);
    // 混合批次直接入队，第 9 至 12 条需在取得名额后重新核对。
    if (queued) calls.push(['mdn_whoami', {}]);
    const rows = await callBatch(h, calls, h.VIEWER_TOKEN);
    assert.equal(state.mcpRequests.length, 8);
    assert.ok(rows.slice(0, 8).every(r => r.result.structuredContent.caller === 'pa-perf-viewer'));
    assert.ok(rows.slice(8, 12).every(r => r.result.isError && r.result.structuredContent.status === 403));
  }
  assert.equal(audit.filter(a => !a.allowed && a.isError).length, 8);
  assert.ok(!JSON.stringify(audit).includes(h.VIEWER_TOKEN));
});

test('慢点读大批次共享上游超时，到期后不再派发且计入等待时间', async t => {
  const audit = [];
  const h = await createPerfHarness(t, { upstreamTimeoutMs: 200, auditLogger: entry => audit.push(entry) });
  const state = h.companyMock.state;
  state.onMcp = () => sleep(350);
  const rows = await callBatch(h, Array(100).fill(point));
  assert.equal(state.mcpRequests.length, 8);
  assert.equal(rows.length, 100);
  assert.ok(rows.slice(0, 8).every(r => r.error?.message.includes('timed out')));
  assert.ok(rows.slice(8).every(r => r.result?.structuredContent.code === 'ONTOLOGY_READ_BUSY'));
  const expired = audit.filter(a => a.overloaded);
  assert.equal(expired.length, 92);
  assert.ok(expired.every(a => a.queueWaitMs >= 190 && a.durationMs >= a.queueWaitMs));
  state.onMcp = null;
  assert.equal((await callBatch(h, [point]))[0].result.structuredContent.upstream, 'company');
});

test('点读满载时保留其他域、重查询、写入和健康探针，释放后恢复', { timeout: 10000 }, async t => {
  const audit = [];
  const h = await createPerfHarness(t, { auditLogger: row => audit.push(row) });
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let reads = 0;
  h.companyMock.state.onMcp = async ({ name }) => {
    if (name !== 'ontology_read_object') return;
    if (++reads === 8) entered.resolve();
    await release.promise;
  };
  const query = ['company_query_objects', { objectType: 'Organization' }];
  const mixed = callBatch(h, [...Array(76).fill(point), query, personalPoint, ['company_RegisterProject', {}]]);
  let competitor;
  try {
    await entered.promise;
    const arrived = arrivals(h, 1);
    competitor = callSingle(h, h.VIEWER_TOKEN, point);
    await arrived;
    const [busy, personal, heavy, action] = await callBatch(h, [point, personalPoint, query, ['company_RegisterProject', {}]]);
    assert.equal(busy.result.structuredContent.status, 429);
    assert.equal(busy.result.structuredContent.retryable, true);
    assert.equal(personal.result.structuredContent.upstream, 'personal');
    assert.equal(heavy.result.structuredContent.upstream, 'company');
    assert.equal(action.result.structuredContent.upstream, 'company');
    assert.equal((await rawHttpRequest(h.info.healthUrl)).status, 200);
    assert.equal(reads, 8);
  } finally {
    release.resolve();
  }
  const rows = await mixed;
  assert.ok(rows.slice(72, 76).every(r => r.result.structuredContent.code === 'ONTOLOGY_READ_BUSY'));
  assert.deepEqual(rows.slice(76).map(r => r.result.structuredContent.upstream), ['company', 'personal', 'company']);
  assert.equal((await competitor).result.structuredContent.caller, 'pa-perf-viewer');
  assert.equal(reads, 73);
  assert.equal(audit.filter(a => a.overloaded && a.allowed && a.isError).length, 5);
  assert.ok(audit.some(a => a.queueWaitMs > 0));
  assert.equal((await callBatch(h, [point]))[0].result.structuredContent.upstream, 'company');
});

test('客户端断开后不继续派发大批次点读', { timeout: 10000 }, async t => {
  const drained = Promise.withResolvers(), entered = Promise.withResolvers(), release = Promise.withResolvers();
  let finished = 0;
  const h = await createPerfHarness(t, { auditLogger: () => { if (++finished === 8) drained.resolve(); } });
  const { state } = h.companyMock;
  state.onMcp = async () => {
    if (state.mcpRequests.length === 8) entered.resolve();
    await release.promise;
  };
  const closed = Promise.withResolvers();
  h.gw.server.once('request', (_req, res) => res.once('close', closed.resolve));
  const request = httpRequest(h.info.mcpUrl, { method: 'POST', headers: { authorization: `Bearer ${h.OPERATOR_TOKEN}` } });
  request.on('error', () => {});
  request.end(JSON.stringify(Array.from({ length: 100 }, (_, id) => ({
    jsonrpc: '2.0', id, method: 'tools/call', params: { name: point[0], arguments: point[1] },
  }))));
  try {
    await entered.promise;
    request.destroy();
    await closed.promise;
  } finally {
    release.resolve();
  }
  await drained.promise;
  await callBatch(h, [point]);
  assert.equal(state.mcpRequests.length, 9);
});

test('Concurrent RPC batches bound reads per ontology and preserve caller identity and link results', async t => {
  const audit = [];
  const h = await createPerfHarness(t, { auditLogger: entry => audit.push(entry) });
  const links = companyLinks;
  const state = h.companyMock.state;
  let active = 0;
  let peak = 0;
  state.onMcp = async () => {
    peak = Math.max(peak, ++active);
    await sleep(20);
    active--;
  };
  const calls = [
    ['company_get_object', { objectType: 'Project', id: 'p', followLinks: [...links, links[0]] }],
    ['company_query_objects', { objectType: 'Organization' }],
    ['company_ListActiveOpportunities', {}],
    ['company_ListActiveOpportunities', {}],
  ];
  const batches = await Promise.all([h.VIEWER_TOKEN, h.OPERATOR_TOKEN].map(token => callBatch(h, calls, token)));
  assert.equal(peak, 2);
  for (const [i, batch] of batches.entries()) {
    const caller = i ? 'mdn-perf-operator' : 'pa-perf-viewer';
    assert.deepEqual(Object.keys(batch[0].result.structuredContent.links), links);
    assert.equal(batch[0].result.structuredContent.object.caller, caller);
    for (const link of links) assert.equal(batch[0].result.structuredContent.links[link].length, 1);
    for (const row of batch.slice(1)) assert.equal(row.result.structuredContent.caller, caller);
    assert.equal(state.mcpRequests.filter(r => r.callerClientId === caller).length, 8);
  }
  assert.equal(audit.length, 8);
  assert.ok(audit.some(a => a.queueWaitMs > 0));
  assert.ok(audit.every(a => !a.overloaded && a.durationMs >= a.queueWaitMs));
});

test('A full or expired read queue fails explicitly without retrying or blocking other operations', async t => {
  const audit = [];
  const h = await createPerfHarness(t, { auditLogger: entry => audit.push(entry) });
  // 模拟分组和鉴权耗时。审计包含批内等待，容量拒绝不保证恰好为 0 ms。
  let now = 1000;
  t.mock.method(performance, 'now', () => now++);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const state = h.companyMock.state;
  let reads = 0;
  state.onMcp = async ({ name }) => {
    if (name !== 'query_ontology') return;
    if (++reads === 2) entered.resolve();
    await release.promise;
  };
  const query = ['company_query_objects', { objectType: 'Organization' }];
  const batch = callBatch(h, Array(15).fill(query));
  try {
    await entered.promise;
    const other = await callBatch(h, [
      ['personal_ListEvents', {}],
      ['company_get_object', { objectType: 'Organization', id: 'o' }],
      ['company_RegisterProject', {}],
    ]);
    assert.ok(other.every(row => row.result?.structuredContent?.caller === 'mdn-perf-operator'));
    assert.equal((await rawHttpRequest(h.info.healthUrl)).status, 200);
    const [denied] = await callBatch(h, [['personal_ListEvents', {}]], h.VIEWER_TOKEN);
    assert.equal(denied.result.structuredContent.status, 403);
    const [busy] = await callBatch(h, [query]);
    assert.equal(busy.result.structuredContent.status, 429);
    assert.equal(reads, 2);
    assert.equal(audit.filter(a => a.overloaded).length, 2);
    now += 1_999;
    t.mock.timers.tick(1_999);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(audit.filter(a => a.overloaded).length, 2);
    now += 1;
    t.mock.timers.tick(1);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(audit.filter(a => a.overloaded).length, 14);
  } finally {
    release.resolve();
  }
  const results = await batch;
  assert.equal(reads, 2);
  for (const row of results.slice(2)) {
    assert.equal(row.result.isError, true);
    assert.equal(row.result.structuredContent.code, 'ONTOLOGY_READ_BUSY');
    assert.equal(row.result.structuredContent.retryable, true);
  }
  const overloaded = audit.filter(a => a.overloaded);
  assert.equal(overloaded.length, 14);
  assert.equal(overloaded.filter(a => a.queueWaitMs < 2_000).length, 2);
  assert.equal(overloaded.filter(a => a.queueWaitMs >= 2_000).length, 12);
  assert.ok(overloaded.every(a => a.isError && a.allowed));
  state.mcpFailStatus = 503;
  const failures = await callBatch(h, [query, query, query]);
  assert.ok(failures.every(row => row.error?.message.includes('HTTP 503')));
  state.mcpFailStatus = null;
  const recovered = await callBatch(h, [query, query, query]);
  assert.ok(recovered.every(row => row.result?.structuredContent?.upstream === 'company'));
  assert.equal(reads, 8);
});

test('Serial link traversal shares one upstream deadline and releases slots on transport timeout', async t => {
  const h = await createPerfHarness(t, { upstreamTimeoutMs: 400 });
  let followed = 0;
  h.companyMock.state.onMcp = async ({ name }) => {
    if (name === 'ontology_follow_links') {
      followed++;
      await sleep(170);
    }
  };
  const [result] = await callBatch(h, [
    ['company_get_object', { objectType: 'Project', id: 'p', followLinks: companyLinks }],
  ]);
  assert.match(result.error.message, /timed out/);
  assert.ok(followed > 0 && followed < companyLinks.length);
  const query = ['company_query_objects', { objectType: 'Organization' }];
  const recovered = await callBatch(h, [query, query]);
  assert.ok(recovered.every(row => row.result?.structuredContent?.upstream === 'company'));
});

test('Object and link reads reject a release change even if the definition stays the same', async t => {
  const audit = [];
  const h = await createPerfHarness(t, { auditLogger: entry => audit.push(entry) });
  const state = h.companyMock.state;
  const original = state.release;
  const read = async followLinks => {
    const [row] = await callBatch(h, [
      ['company_get_object', { objectType: 'Project', id: 'p', followLinks }],
    ]);
    return row.result;
  };
  await read([]);
  const unknown = await read(['outOfScope']);
  assert.equal(unknown.structuredContent.links.outOfScope.error.status, 400);
  assert.equal(state.healthRequests.length, 0);

  for (const [step, next] of [
    ['ontology_read_object', { ...original, ontologyRelease: 'new-release' }],
    ['ontology_follow_links', { ...original, definitionDigest: 'new-definition' }],
    ['ontology_follow_links', { definitionDigest: original.definitionDigest, releaseId: 'new-release' }],
    ['ontology_follow_links', { definitionDigest: original.definitionDigest }],
  ]) {
    state.release = original;
    const before = state.healthRequests.length;
    state.onMcp = async ({ name }) => {
      if (name === step) state.release = next;
    };
    const result = await read(companyLinks);
    assert.equal(state.healthRequests.length - before, 2);
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.status, 503);
    assert.equal(result.structuredContent.retryable, true);
    assert.equal(result.structuredContent.object, undefined);
    assert.equal(result.structuredContent.links, undefined);
    assert.equal(audit.at(-1).isError, true);
    assert.equal(audit.at(-1).overloaded, false);
  }

  state.onMcp = null;
  state.release = { definitionDigest: original.definitionDigest };
  const legacy = await read(companyLinks);
  assert.deepEqual(Object.keys(legacy.structuredContent.links), companyLinks);
  assert.equal(h.personalMock.state.healthRequests.length, 0);
});
