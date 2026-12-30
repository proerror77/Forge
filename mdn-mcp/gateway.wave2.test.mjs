import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createGatewayConfig, createGatewayServer } from './gateway.mjs';
import {
  createPolicyMiddleware,
  createTokenVerifier,
} from '../mdn-foundry/deploy/resident-host.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_SCOPES_PATH = join(__dirname, 'app-scopes.json');
const APP_SCOPES_DOC = JSON.parse(readFileSync(APP_SCOPES_PATH, 'utf8'));

function buildSyntheticOntologyFixture(ontKey, { includeOptionalSql = false } = {}) {
  const scope = APP_SCOPES_DOC.ontologies[ontKey];
  const objectTypes = scope.allowedObjectTypes.map(apiName => ({
    apiName,
    description: `Synthetic ${scope.id} ${apiName}`,
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      status: { type: 'string' },
    },
  }));
  const queryNames = [
    ...scope.exposedQueries,
    ...(includeOptionalSql ? (scope.optionalExposedQueries ?? []) : []),
  ];
  const functionTypes = queryNames.map(apiName => ({
    apiName,
    description: `Synthetic query ${apiName}`,
    parameters: { type: 'object', properties: { limit: { type: 'integer' } }, additionalProperties: false },
  }));
  const actionTypes = scope.exposedActions.map(apiName => ({
    apiName,
    description: `Synthetic action ${apiName}`,
    parameters: { type: 'object', properties: { note: { type: 'string' } }, additionalProperties: false },
  }));
  return {
    version: ontKey === 'company' ? '0.10.1' : '1.8.3',
    digest: `digest_${ontKey}_wave2`,
    document: {
      id: scope.id,
      version: ontKey === 'company' ? '0.10.1' : '1.8.3',
      objectTypes,
      functionTypes,
      actionTypes,
      linkTypes: [],
    },
  };
}

function rawRpcPost(urlStr, token, payload, { signal } = {}) {
  return new Promise((resolveReq, rejectReq) => {
    const u = new URL(urlStr);
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const req = httpRequest(
      {
        hostname: u.hostname,
        port: u.port,
        path: `${u.pathname}${u.search}`,
        method: 'POST',
        agent: false,
        signal,
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'content-length': String(body.length),
        },
      },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          resolveReq({
            status: res.statusCode ?? 0,
            json: JSON.parse(Buffer.concat(chunks).toString('utf8')),
          });
        });
      },
    );
    req.on('error', rejectReq);
    req.end(body);
  });
}

test('Wave 2 [P1-1]: resident-host permits GET /ontology/watermarks across all 8 read-capable profiles (preserving ETag & 304) and enforces nativeRbacScope parity', async t => {
  const matrix = JSON.parse(
    readFileSync(join(__dirname, '../mdn-foundry/pa/mcp-permissions-matrix.json'), 'utf8'),
  );
  const readProfiles = [
    ['pa_sales_readonly', 'pa-sales-readonly'],
    ['pa_delivery_readonly', 'pa-delivery-readonly'],
    ['pa_executive_readonly', 'pa-executive-readonly'],
    ['pa_readonly', 'pa-hermes-readonly'],
    ['pa_curator', 'pa-hermes-curator'],
    ['crm_sync', 'crm-sync'],
    ['operator_reviewer', 'sonic-operator-reviewer'],
    ['pa_geo_agent', 'geo-bot'],
  ];
  const tokens = {
    operator: {
      token: 'tok_op_wave2_00000000000000000000',
      owner: 'sonic',
      clientId: 'sonic-operator',
      profile: 'operator',
      scopes: ['ontology:read', 'ontology:write'],
    },
    monday_research: {
      token: 'tok_monday_wave2_0000000000000000',
      owner: 'monday-owner',
      clientId: 'monday-research-agent',
      profile: 'monday_research_agent',
      scopes: ['ontology:read'],
    },
  };
  for (const [profile] of readProfiles) {
    assert.ok(
      matrix.profiles[profile].allowedHttpEndpoints.includes('GET /ontology/watermarks'),
      `${profile} must allow GET /ontology/watermarks`,
    );
    const registeredClientId = matrix.profiles[profile].clients[0].clientId;
    tokens[profile] = {
      token: `tok_${profile}_wave2_111111111111111`,
      owner: profile === 'operator_reviewer' ? 'sonic-reviewer' : 'sonic',
      clientId: registeredClientId,
      profile,
      scopes: ['ontology:read', ...(profile === 'pa_curator' || profile === 'crm_sync' || profile === 'pa_geo_agent' ? ['ontology:write'] : [])],
    };
  }

  const verifyToken = createTokenVerifier({ owner: 'sonic', tokens });
  const mw = createPolicyMiddleware(verifyToken, matrix, 'MDNCompany', '0.10.1', {
    dbReader: {
      async readRawObject() { return null; },
      async listRawObjectsByType() { return []; },
    },
  });

  const currentEtag = '"wm:MDNCompany:seq-42"';
  const parseExpressQuery = urlObj => {
    const out = {};
    for (const [k, v] of urlObj.searchParams) {
      if (Object.hasOwn(out, k)) {
        out[k] = Array.isArray(out[k]) ? [...out[k], v] : [out[k], v];
      } else {
        out[k] = v;
      }
    }
    return out;
  };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const parsedBody = rawBody ? JSON.parse(rawBody) : {};
    const urlObj = new URL(req.url, 'http://127.0.0.1');
    const exprReq = {
      method: req.method,
      path: urlObj.pathname,
      url: req.url,
      headers: req.headers,
      query: parseExpressQuery(urlObj),
      body: parsedBody,
    };
    const exprRes = {
      statusCode: 200,
      headers: {},
      headersSent: false,
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      getHeader(k) { return this.headers[k.toLowerCase()]; },
      getHeaders() { return { ...this.headers }; },
      getHeaderNames() { return Object.keys(this.headers); },
      removeHeader(k) { delete this.headers[k.toLowerCase()]; },
      status(code) { this.statusCode = code; return this; },
      writeHead(code, reasonOrHeaders, maybeHeaders) {
        this.statusCode = code;
        const h = typeof reasonOrHeaders === 'string' ? maybeHeaders : reasonOrHeaders;
        if (h) for (const [k, v] of Object.entries(h)) this.headers[k.toLowerCase()] = v;
        if (!res.headersSent) res.writeHead(this.statusCode, this.headers);
        this.headersSent = true;
        return this;
      },
      write(chunk) {
        if (!res.headersSent) res.writeHead(this.statusCode, this.headers);
        this.headersSent = true;
        return res.write(chunk);
      },
      json(obj) {
        this.setHeader('content-type', 'application/json');
        this.end(JSON.stringify(obj));
      },
      send(payload) {
        this.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
      },
      end(chunk) {
        if (!res.headersSent) res.writeHead(this.statusCode, this.headers);
        this.headersSent = true;
        res.end(chunk);
      },
    };
    mw(exprReq, exprRes, () => {
      if (urlObj.pathname === '/ontology/watermarks') {
        if (req.headers['if-none-match'] === currentEtag) {
          res.writeHead(304, { etag: currentEtag });
          res.end();
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json', etag: currentEtag });
        res.end(JSON.stringify({ watermarkToken: currentEtag, maxCommitSeq: 42 }));
        return;
      }
      if (urlObj.pathname === '/ontology') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'MDNCompany', version: '0.10.1', objectTypes: [], actionTypes: [], functionTypes: [], linkTypes: [] }));
        return;
      }
      if (urlObj.pathname === '/mcp' && req.method === 'POST') {
        const payload = { items: [] };
        const rpcRes = {
          jsonrpc: '2.0',
          id: exprReq.body?.id ?? 1,
          result: {
            content: [{ type: 'text', text: JSON.stringify(payload) }],
            structuredContent: payload,
          },
        };
        exprRes.status(200).json(rpcRes);
        return;
      }
      res.writeHead(404).end();
    });
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => { server.close(() => r()); server.closeAllConnections?.(); }));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  for (const [profile] of readProfiles) {
    const tok = tokens[profile].token;
    const r200 = await fetch(`${baseUrl}/ontology/watermarks`, {
      headers: { authorization: `Bearer ${tok}` },
    });
    assert.equal(r200.status, 200, `${profile} GET /ontology/watermarks must return 200`);
    assert.equal(r200.headers.get('etag'), currentEtag, `${profile} ETag must be preserved`);
    const body = await r200.json();
    assert.equal(body.watermarkToken, currentEtag);

    const r304 = await fetch(`${baseUrl}/ontology/watermarks`, {
      headers: { authorization: `Bearer ${tok}`, 'if-none-match': currentEtag },
    });
    assert.equal(r304.status, 304, `${profile} If-None-Match must return 304`);

    const rCross = await fetch(`${baseUrl}/ontology/watermarks?ontology=OtherOnt`, {
      headers: { authorization: `Bearer ${tok}` },
    });
    assert.equal(rCross.status, 403, `${profile} cross-ontology watermark probe must 403`);
  }

  // Adversarial query-array & shared-owner cross-org checks on restricted MDNCompany profiles
  for (const restrictedProfile of ['pa_sales_readonly', 'pa_geo_agent']) {
    const tok = tokens[restrictedProfile].token;
    assert.equal(
      (await fetch(`${baseUrl}/ontology/watermarks`, { headers: { authorization: `Bearer ${tok}` } })).status,
      200,
      `${restrictedProfile} GET /ontology/watermarks -> 200`,
    );
    assert.equal(
      (await fetch(`${baseUrl}/ontology/watermarks?ontology=MDNCompany`, { headers: { authorization: `Bearer ${tok}` } })).status,
      200,
      `${restrictedProfile} GET /ontology/watermarks?ontology=MDNCompany -> 200`,
    );
    assert.equal(
      (await fetch(`${baseUrl}/ontology/watermarks?ontology=MondayV2&ontology=MondayV2`, { headers: { authorization: `Bearer ${tok}` } })).status,
      403,
      `${restrictedProfile} duplicate MondayV2 array query on /ontology/watermarks -> 403`,
    );
    assert.equal(
      (await fetch(`${baseUrl}/ontology/watermarks?ontology=MDNCompany&ontology=MondayV2`, { headers: { authorization: `Bearer ${tok}` } })).status,
      403,
      `${restrictedProfile} mixed array query on /ontology/watermarks -> 403`,
    );
    assert.equal(
      (await fetch(`${baseUrl}/ontology?ontology=MondayV2&ontology=MondayV2`, { headers: { authorization: `Bearer ${tok}` } })).status,
      403,
      `${restrictedProfile} duplicate MondayV2 array query on /ontology -> 403`,
    );
    assert.equal(
      (await fetch(`${baseUrl}/ontology/watermarks?organization=monday`, { headers: { authorization: `Bearer ${tok}` } })).status,
      403,
      `${restrictedProfile} ?organization=monday on /ontology/watermarks -> 403`,
    );
    assert.equal(
      (await fetch(`${baseUrl}/ontology/watermarks?organizationId=monday`, { headers: { authorization: `Bearer ${tok}` } })).status,
      403,
      `${restrictedProfile} ?organizationId=monday on /ontology/watermarks -> 403`,
    );
    assert.equal(
      (await fetch(`${baseUrl}/ontology/watermarks`, {
        headers: { authorization: `Bearer ${tok}`, 'x-foundry-organization': 'monday' },
      })).status,
      403,
      `${restrictedProfile} x-foundry-organization: monday -> 403`,
    );
    assert.equal(
      (await fetch(`${baseUrl}/ontology/watermarks`, {
        headers: { authorization: `Bearer ${tok}`, 'x-foundry-ontology': 'MondayV2' },
      })).status,
      403,
      `${restrictedProfile} x-foundry-ontology: MondayV2 -> 403`,
    );

    // POST /mcp tools/call query_ontology org-override checks (must reject organization, _organization='', organizationId, _organizationId)
    const allowedType = restrictedProfile === 'pa_geo_agent' ? 'WebPage' : 'Organization';
    for (const badOrgArgs of [
      { organization: 'monday', query: { type: allowedType } },
      { _organization: '', query: { type: allowedType } },
      { organizationId: 'monday', query: { type: allowedType } },
      { _organizationId: 'monday', query: { type: allowedType } },
    ]) {
      const mcpDenied = await rawRpcPost(`${baseUrl}/mcp`, tok, {
        jsonrpc: '2.0',
        id: 501,
        method: 'tools/call',
        params: { name: 'query_ontology', arguments: badOrgArgs },
      });
      assert.equal(mcpDenied.status, 200);
      assert.equal(mcpDenied.json.result?.isError, true, `${restrictedProfile} POST /mcp org override ${JSON.stringify(badOrgArgs)} must be denied`);
      assert.equal(mcpDenied.json.result?.structuredContent?.status, 403);
    }

    const mcpAllowed = await rawRpcPost(`${baseUrl}/mcp`, tok, {
      jsonrpc: '2.0',
      id: 502,
      method: 'tools/call',
      params: { name: 'query_ontology', arguments: { query: { type: allowedType } } },
    });
    assert.equal(mcpAllowed.status, 200);
    assert.notEqual(mcpAllowed.json.result?.isError, true, `${restrictedProfile} POST /mcp query_ontology without org override -> allowed`);
    assert.deepEqual(mcpAllowed.json.result?.structuredContent, { items: [] });
  }

  // nativeRbacScope (MondayV2 / org:monday): unscoped, wrong org, conflicting orgs, or duplicate ontology array must 403;
  // exact ontology + organization OR organizationId must 200
  const mondayTok = tokens.monday_research.token;
  assert.equal(
    (await fetch(`${baseUrl}/ontology/watermarks`, { headers: { authorization: `Bearer ${mondayTok}` } })).status,
    403,
  );
  assert.equal(
    (await fetch(`${baseUrl}/ontology/watermarks?ontology=MondayV2`, { headers: { authorization: `Bearer ${mondayTok}` } })).status,
    403,
  );
  assert.equal(
    (await fetch(`${baseUrl}/ontology/watermarks?ontology=MondayV2&organization=other`, { headers: { authorization: `Bearer ${mondayTok}` } })).status,
    403,
  );
  assert.equal(
    (await fetch(`${baseUrl}/ontology/watermarks?ontology=MondayV2&organization=monday`, { headers: { authorization: `Bearer ${mondayTok}` } })).status,
    200,
    'monday_research_agent ?ontology=MondayV2&organization=monday -> 200',
  );
  assert.equal(
    (await fetch(`${baseUrl}/ontology/watermarks?ontology=MondayV2&organizationId=monday`, { headers: { authorization: `Bearer ${mondayTok}` } })).status,
    200,
    'monday_research_agent ?ontology=MondayV2&organizationId=monday -> 200',
  );
  assert.equal(
    (await fetch(`${baseUrl}/ontology/watermarks?ontology=MondayV2&organization=monday&organizationId=other`, { headers: { authorization: `Bearer ${mondayTok}` } })).status,
    403,
    'monday_research_agent conflicting organization & organizationId -> 403',
  );
  assert.equal(
    (await fetch(`${baseUrl}/ontology/watermarks?ontology=MondayV2&ontology=MondayV2&organization=monday`, { headers: { authorization: `Bearer ${mondayTok}` } })).status,
    403,
    'monday_research_agent duplicate ?ontology= array -> 403',
  );
});

test('Wave 2 [P1-2] & [P2-4]: OMCP readInFlight follower falls back when leader disconnects or times out on tight batch budget, and watermarkCache evicts past maxEntries', { timeout: 10_000 }, async t => {
  assert.equal(createGatewayConfig().watermarkCacheMaxEntries, 64);

  const dir = mkdtempSync(join(tmpdir(), 'mdn-mcp-wave2-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let wmToken = '"wm:company:1"';
  const watermarkHits = [];
  const mcpCalls = [];
  let onMcpHook = null;

  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, status: 'ok', ontologyRelease: 'rel_w2', definitionDigest: 'dig_w2' }));
      return;
    }
    if (req.url === '/ontology/watermarks') {
      watermarkHits.push({
        auth: req.headers.authorization,
        ifNoneMatch: req.headers['if-none-match'] ?? null,
      });
      if (req.headers['if-none-match'] === wmToken) {
        res.writeHead(304, { etag: wmToken }).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', etag: wmToken });
      res.end(JSON.stringify({ watermarkToken: wmToken }));
      return;
    }
    if (req.url === '/mcp') {
      const rpc = JSON.parse(raw);
      mcpCalls.push(rpc);
      const seq = mcpCalls.length;
      if (onMcpHook) await onMcpHook(rpc, seq);
      const payload = { items: [{ id: `org-${seq}` }], seq };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: rpc.id ?? 1,
        result: {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
          structuredContent: payload,
        },
      }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => { upstream.close(() => r()); upstream.closeAllConnections?.(); }));
  const upBase = `http://127.0.0.1:${upstream.address().port}`;

  const gatewayTokensFile = join(dir, 'tokens.json');
  const companyTokensFile = join(dir, 'company-tokens.json');
  const personalTokensFile = join(dir, 'personal-tokens.json');
  const companyOntologyFile = join(dir, 'company-ont.json');
  const personalOntologyFile = join(dir, 'personal-ont.json');

  const gwTokens = {};
  const upTokens = { operator: { token: 'mdn_up_op_token_000000000000000000', profile: 'operator' } };
  for (let i = 1; i <= 5; i += 1) {
    gwTokens[`viewer_${i}`] = {
      token: `mdn_mcp_v${i}_token_0000000000000000000`,
      clientId: `pa-viewer-${i}`,
      role: 'viewer',
      ontologies: ['company'],
      upstreamAliases: { company: `up_v_${i}` },
    };
    upTokens[`up_v_${i}`] = {
      token: `mdn_up_v${i}_secret_000000000000000000`,
      clientId: `pa-viewer-${i}`,
      profile: 'pa_readonly',
    };
  }
  writeFileSync(gatewayTokensFile, JSON.stringify({ tokens: gwTokens }));
  writeFileSync(companyTokensFile, JSON.stringify({ tokens: upTokens }));
  writeFileSync(personalTokensFile, JSON.stringify({ tokens: upTokens }));
  writeFileSync(companyOntologyFile, JSON.stringify(buildSyntheticOntologyFixture('company', { includeOptionalSql: true })));
  writeFileSync(personalOntologyFile, JSON.stringify(buildSyntheticOntologyFixture('personal', { includeOptionalSql: true })));

  const auditEntries = [];
  const gw = createGatewayServer({
    port: 0,
    homeDir: dir,
    tokensFile: gatewayTokensFile,
    appScopesFile: APP_SCOPES_PATH,
    companyTokensFile,
    personalTokensFile,
    companyOntologyFile,
    personalOntologyFile,
    companyMcpUrl: `${upBase}/mcp`,
    companyHealthUrl: `${upBase}/health`,
    personalMcpUrl: `${upBase}/mcp`,
    personalHealthUrl: `${upBase}/health`,
    watermarkCacheMaxEntries: 3,
    readCacheTtlMs: 5_000,
    auditLogger: entry => auditEntries.push(entry),
  });
  const info = await gw.listen(0, '127.0.0.1');
  t.after(() => gw.close());

  const tok1 = gwTokens.viewer_1.token;
  // Verify optionalExposedQueries compiled when present in ontology.json
  const listRes = await rawRpcPost(info.mcpUrl, tok1, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  const listedNames = new Set(listRes.json.result.tools.map(x => x.name));
  assert.equal(listedNames.has('company_SummarizePipelineByStageSql'), true);

  // 1. Prime watermarkCache for viewer_1, then verify watermarkCache LRU cap (max 3 entries across 4 viewers)
  for (let i = 1; i <= 4; i += 1) {
    const r = await rawRpcPost(info.mcpUrl, gwTokens[`viewer_${i}`].token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: i } },
    });
    assert.equal(r.status, 200);
    assert.notEqual(r.json.result.isError, true);
  }
  watermarkHits.length = 0;
  // viewer_4 is still in LRU cache -> sends If-None-Match
  await rawRpcPost(info.mcpUrl, gwTokens.viewer_4.token, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'company_query_objects', arguments: { objectType: 'Project', limit: 2 } },
  });
  assert.equal(watermarkHits.at(-1)?.ifNoneMatch, wmToken, 'Most-recent watermark entry must remain cached');

  // viewer_1 was evicted by the 3-entry cap -> cold probe without If-None-Match, then re-populates cache!
  await rawRpcPost(info.mcpUrl, tok1, {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'company_query_objects', arguments: { objectType: 'Project', limit: 1 } },
  });
  assert.equal(watermarkHits.at(-1)?.ifNoneMatch, null, 'Evicted oldest watermark entry must re-probe without stale If-None-Match');

  // 2. [P1-2] Leader disconnects while queued behind 2 active heavy reads -> follower falls back and succeeds!
  wmToken = '"wm:company:2"';
  // Warm tok1 on wm:company:2
  await rawRpcPost(info.mcpUrl, tok1, {
    jsonrpc: '2.0',
    id: 10,
    method: 'tools/call',
    params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: 9 } },
  });

  let blockerGate = Promise.withResolvers();
  let blockersEntered = Promise.withResolvers();
  let activeBlockers = 0;
  onMcpHook = async rpc => {
    const lim = rpc.params?.arguments?.query?.limit ?? rpc.params?.arguments?.limit;
    if (lim === 91 || lim === 92) {
      activeBlockers += 1;
      if (activeBlockers === 2) blockersEntered.resolve();
      await blockerGate.promise;
    }
  };

  const b1 = rawRpcPost(info.mcpUrl, tok1, {
    jsonrpc: '2.0',
    id: 91,
    method: 'tools/call',
    params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: 91 } },
  });
  const b2 = rawRpcPost(info.mcpUrl, tok1, {
    jsonrpc: '2.0',
    id: 92,
    method: 'tools/call',
    params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: 92 } },
  });
  await blockersEntered.promise;

  // Now both heavy read slots are occupied! Launch leader (with AbortController) + follower for identical limit=77
  const leaderAbort = new AbortController();
  const leaderPromise = rawRpcPost(
    info.mcpUrl,
    tok1,
    {
      jsonrpc: '2.0',
      id: 77,
      method: 'tools/call',
      params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: 77 } },
    },
    { signal: leaderAbort.signal },
  ).catch(err => ({ aborted: true, name: err?.name }));

  await new Promise(r => setTimeout(r, 25));
  const followerPromise = rawRpcPost(info.mcpUrl, tok1, {
    jsonrpc: '2.0',
    id: 78,
    method: 'tools/call',
    params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: 77 } },
  });

  await new Promise(r => setTimeout(r, 25));
  // Disconnect leader while both leader and follower are queued on the same readInFlight key!
  leaderAbort.abort();
  const leaderOutcome = await leaderPromise;
  assert.equal(leaderOutcome.aborted, true);

  // Release the 2 heavy blockers so follower's fallback callUpstreamMcpRaw executes!
  onMcpHook = null;
  blockerGate.resolve();
  await Promise.all([b1, b2]);

  const followerOutcome = await followerPromise;
  assert.equal(followerOutcome.status, 200);
  assert.notEqual(followerOutcome.json.result?.isError, true, 'Follower MUST succeed via fallback when leader disconnects');
  assert.ok(Array.isArray(followerOutcome.json.result?.structuredContent?.items));
});

test('Codex Item 6: 8 concurrent identical reads coalesce upstream 403 into 1 POST (matching 500), re-elect 1 single retry POST on leader disconnect for 7 followers, respect cold watermark deadline budget, and isolate distinct tokens', { timeout: 10_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-mcp-item6-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let wmToken = '"wm:item6:1"';
  let watermarkDelayMs = 0;
  let mcpMode = 'ok'; // 'ok' | '403' | '500' | 'hold_blockers'
  let mcpPostCount = 0;
  let blockerGate = Promise.withResolvers();
  let blockersEntered = Promise.withResolvers();
  let enteredBlockers = 0;

  const upstream = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, status: 'ok', ontologyRelease: 'rel_i6', definitionDigest: 'dig_i6' }));
      return;
    }
    if (req.url === '/ontology/watermarks') {
      if (watermarkDelayMs > 0) {
        await new Promise(r => setTimeout(r, watermarkDelayMs));
      }
      if (req.headers['if-none-match'] === wmToken) {
        res.writeHead(304, { etag: wmToken }).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', etag: wmToken });
      res.end(JSON.stringify({ watermarkToken: wmToken }));
      return;
    }
    if (req.url === '/mcp') {
      const rpc = JSON.parse(raw);
      const lim = rpc.params?.arguments?.query?.limit ?? rpc.params?.arguments?.limit;
      if (mcpMode === 'hold_blockers' && lim >= 901 && lim <= 904) {
        enteredBlockers += 1;
        if (enteredBlockers === 2) blockersEntered.resolve();
        await blockerGate.promise;
      } else {
        mcpPostCount += 1;
      }
      if (mcpMode === '403') {
        await new Promise(r => setTimeout(r, 35));
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Policy denied object read' }));
        return;
      }
      if (mcpMode === '500') {
        await new Promise(r => setTimeout(r, 35));
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Internal upstream error' }));
        return;
      }
      if (mcpMode === 'ok') {
        await new Promise(r => setTimeout(r, 25));
      }
      const payload = { items: [{ id: `org-lim-${lim}` }], postSeq: mcpPostCount };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: rpc.id ?? 1,
        result: {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
          structuredContent: payload,
        },
      }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => { upstream.close(() => r()); upstream.closeAllConnections?.(); }));
  const upBase = `http://127.0.0.1:${upstream.address().port}`;

  const gatewayTokensFile = join(dir, 'tokens.json');
  const companyTokensFile = join(dir, 'company-tokens.json');
  const personalTokensFile = join(dir, 'personal-tokens.json');
  const companyOntologyFile = join(dir, 'company-ont.json');
  const personalOntologyFile = join(dir, 'personal-ont.json');

  const gwTokens = {
    viewer_a: {
      token: 'mdn_mcp_item6_va_000000000000000000',
      clientId: 'pa-sales-a',
      role: 'viewer',
      ontologies: ['company'],
      upstreamAliases: { company: 'up_va' },
    },
    viewer_b: {
      token: 'mdn_mcp_item6_vb_000000000000000000',
      clientId: 'pa-sales-b',
      role: 'viewer',
      ontologies: ['company'],
      upstreamAliases: { company: 'up_vb' },
    },
  };
  const upTokens = {
    operator: { token: 'mdn_up_item6_op_0000000000000000000', profile: 'operator' },
    up_va: { token: 'mdn_up_item6_va_0000000000000000000', clientId: 'pa-sales-a', profile: 'pa_sales_readonly' },
    up_vb: { token: 'mdn_up_item6_vb_0000000000000000000', clientId: 'pa-sales-b', profile: 'pa_readonly' },
  };
  writeFileSync(gatewayTokensFile, JSON.stringify({ tokens: gwTokens }));
  writeFileSync(companyTokensFile, JSON.stringify({ tokens: upTokens }));
  writeFileSync(personalTokensFile, JSON.stringify({ tokens: upTokens }));
  writeFileSync(companyOntologyFile, JSON.stringify(buildSyntheticOntologyFixture('company')));
  writeFileSync(personalOntologyFile, JSON.stringify(buildSyntheticOntologyFixture('personal')));

  const gw = createGatewayServer({
    port: 0,
    homeDir: dir,
    tokensFile: gatewayTokensFile,
    appScopesFile: APP_SCOPES_PATH,
    companyTokensFile,
    personalTokensFile,
    companyOntologyFile,
    personalOntologyFile,
    companyMcpUrl: `${upBase}/mcp`,
    companyHealthUrl: `${upBase}/health`,
    personalMcpUrl: `${upBase}/mcp`,
    personalHealthUrl: `${upBase}/health`,
    readCacheTtlMs: 5_000,
    upstreamTimeoutMs: 250,
    auditLogger: () => {},
  });
  const info = await gw.listen(0, '127.0.0.1');
  t.after(() => gw.close());

  const tokA = gwTokens.viewer_a.token;
  const tokB = gwTokens.viewer_b.token;

  // 1. Cold watermark prewarm respects remaining budget (250ms upstreamTimeoutMs vs 1500ms slow watermark probe)
  watermarkDelayMs = 1_500;
  const coldStart = Date.now();
  const coldRes = await rawRpcPost(info.mcpUrl, tokB, {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: 1 } },
  });
  const coldElapsedMs = Date.now() - coldStart;
  assert.equal(coldRes.status, 200);
  assert.ok(coldElapsedMs < 800, `Cold watermark prewarm MUST respect caller deadline budget (<800ms, got ${coldElapsedMs}ms)`);
  watermarkDelayMs = 0;

  // Warm tokA watermark
  await rawRpcPost(info.mcpUrl, tokA, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: 2 } },
  });

  // 2. 8 concurrent identical-identity reads hitting upstream 403 -> MUST fire strictly 1 upstream POST (matching 500)!
  mcpMode = '403';
  mcpPostCount = 0;
  const burst403 = await Promise.all(
    Array.from({ length: 8 }, (_, idx) =>
      rawRpcPost(info.mcpUrl, tokA, {
        jsonrpc: '2.0',
        id: 100 + idx,
        method: 'tools/call',
        params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: 403 } },
      }),
    ),
  );
  assert.equal(mcpPostCount, 1, '8 concurrent identical reads hitting upstream 403 MUST coalesce into strictly 1 POST');
  assert.ok(burst403.every(r => r.json.result?.isError === true || r.json.error));

  mcpMode = '500';
  mcpPostCount = 0;
  await Promise.all(
    Array.from({ length: 8 }, (_, idx) =>
      rawRpcPost(info.mcpUrl, tokA, {
        jsonrpc: '2.0',
        id: 200 + idx,
        method: 'tools/call',
        params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: 500 } },
      }),
    ),
  );
  assert.equal(mcpPostCount, 1, '8 concurrent identical reads hitting upstream 500 coalesce into 1 POST');

  // Re-warm tokA watermark after 500 invalidated upstream health/watermark cache
  mcpMode = 'ok';
  await rawRpcPost(info.mcpUrl, tokA, {
    jsonrpc: '2.0',
    id: 299,
    method: 'tools/call',
    params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: 3 } },
  });

  // 3. 8 concurrent identical-identity reads where leader #1 disconnects while queued -> remaining 7 followers coalesce onto 1 single retry POST!
  mcpMode = 'hold_blockers';
  const b1 = rawRpcPost(info.mcpUrl, tokA, {
    jsonrpc: '2.0',
    id: 901,
    method: 'tools/call',
    params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: 901 } },
  });
  const b2 = rawRpcPost(info.mcpUrl, tokA, {
    jsonrpc: '2.0',
    id: 902,
    method: 'tools/call',
    params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: 902 } },
  });
  await blockersEntered.promise;

  mcpPostCount = 0;
  const leaderAbort = new AbortController();
  const leaderReq = rawRpcPost(
    info.mcpUrl,
    tokA,
    {
      jsonrpc: '2.0',
      id: 300,
      method: 'tools/call',
      params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: 88 } },
    },
    { signal: leaderAbort.signal },
  ).catch(() => ({ aborted: true }));

  await new Promise(r => setTimeout(r, 15));
  const followerReqs = Array.from({ length: 7 }, (_, idx) =>
    rawRpcPost(info.mcpUrl, tokA, {
      jsonrpc: '2.0',
      id: 301 + idx,
      method: 'tools/call',
      params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: 88 } },
    }),
  );

  await new Promise(r => setTimeout(r, 15));
  leaderAbort.abort();
  await leaderReq;

  mcpMode = 'ok';
  blockerGate.resolve();
  await Promise.all([b1, b2]);

  const followerResults = await Promise.all(followerReqs);
  assert.equal(mcpPostCount, 1, '7 surviving followers MUST coalesce onto 1 re-elected upstream POST instead of 7 separate POSTs');
  assert.ok(followerResults.every(r => r.status === 200 && r.json.result?.structuredContent?.items?.[0]?.id === 'org-lim-88'));

  // 4. Distinct identity/token (tokB vs tokA) never shares tokA cached response (triggers its own POST)
  await rawRpcPost(info.mcpUrl, tokB, {
    jsonrpc: '2.0',
    id: 400,
    method: 'tools/call',
    params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: 88 } },
  });
  assert.equal(mcpPostCount, 2, 'Distinct token/identity MUST NOT reuse another identity single-flight or readCache entry');

  // 5. Queued Leader #1 tight request.deadline expiry inside ReadQueue.acquire:
  // Warm tokB first so tokB blockers take the warm path immediately.
  await rawRpcPost(info.mcpUrl, tokB, {
    jsonrpc: '2.0',
    id: 499,
    method: 'tools/call',
    params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: 3 } },
  });

  // Leader #1 (tokA) arrives at t=0 (deadline=250ms) and spends 150ms in /ontology/watermarks;
  // at t=60ms, tokB blockers b3 & b4 occupy ReadQueue (deadline=310ms);
  // at t=150ms, Leader #1 queues in ReadQueue.acquire with ~100ms left (deadline=250ms);
  // at t=180ms, 7 Followers (tokA, deadline=430ms) coalesce onto Leader #1;
  // at t=250ms, Leader #1 expires inside ReadQueue.acquire (ONTOLOGY_READ_BUSY), while b3 & b4 still hold slots;
  // once b3 & b4 release at ~t=265ms, the 7 healthy Followers MUST re-elect 1 shared flight and succeed!
  enteredBlockers = 0;
  blockersEntered = Promise.withResolvers();
  blockerGate = Promise.withResolvers();
  mcpMode = 'hold_blockers';
  mcpPostCount = 0;

  watermarkDelayMs = 150;
  const queuedLeaderPromise = rawRpcPost(info.mcpUrl, tokA, {
    jsonrpc: '2.0',
    id: 500,
    method: 'tools/call',
    params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: 77 } },
  });

  await new Promise(r => setTimeout(r, 60));
  watermarkDelayMs = 0;
  const b3 = rawRpcPost(info.mcpUrl, tokB, {
    jsonrpc: '2.0',
    id: 903,
    method: 'tools/call',
    params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: 903 } },
  });
  const b4 = rawRpcPost(info.mcpUrl, tokB, {
    jsonrpc: '2.0',
    id: 904,
    method: 'tools/call',
    params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: 904 } },
  });
  await blockersEntered.promise;

  // Wait until t=180ms (Leader #1 has entered ReadQueue.acquire at t=150ms and is waiting on its ~70ms timer)
  await new Promise(r => setTimeout(r, 115));
  const queuedFollowersPromise = Promise.all(
    Array.from({ length: 7 }, (_, idx) =>
      rawRpcPost(info.mcpUrl, tokA, {
        jsonrpc: '2.0',
        id: 501 + idx,
        method: 'tools/call',
        params: { name: 'company_query_objects', arguments: { objectType: 'Organization', limit: 77 } },
      }),
    ),
  );

  // Wait for Leader #1 to time out inside ReadQueue.acquire (~t=250ms)
  const queuedLeaderRes = await queuedLeaderPromise;
  assert.equal(queuedLeaderRes.json.result?.isError, true, 'Expired queued Leader #1 must receive ONTOLOGY_READ_BUSY');

  // Now release the 2 ReadQueue blockers (~t=260ms, well within b3/b4 310ms deadline)
  mcpMode = 'ok';
  blockerGate.resolve();
  await Promise.all([b3, b4]);

  const queuedFollowerResults = await queuedFollowersPromise;
  assert.equal(
    mcpPostCount,
    1,
    '7 healthy followers MUST re-elect 1 shared flight after queued Leader #1 request.deadline expires in ReadQueue',
  );
  assert.ok(
    queuedFollowerResults.every(
      r => r.status === 200 && r.json.result?.structuredContent?.items?.[0]?.id === 'org-lim-77',
    ),
    'All 7 healthy followers MUST succeed via the re-elected flight instead of failing with Leader #1 ReadBusyError',
  );
});
