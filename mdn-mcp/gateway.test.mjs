import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createGatewayServer } from './gateway.mjs';
import { buildProvisionedTokensDoc } from './setup-mdn-mcp.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_SCOPES_PATH = join(__dirname, 'app-scopes.json');
const GATEWAY_SCRIPT_PATH = join(__dirname, 'gateway.mjs');
const APP_SCOPES_DOC = JSON.parse(readFileSync(APP_SCOPES_PATH, 'utf8'));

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

  // Add a hidden object type and an unscoped internal log type to verify App Scope filtering
  objectTypes.push(
    {
      apiName: 'ExternalSyncRecord',
      description: 'Hidden internal sync state',
      renderHints: { visibility: 'hidden' },
      properties: { id: { type: 'string' } },
    },
    {
      apiName: 'CommitmentStateLog',
      description: 'Unscoped internal process log',
      properties: { id: { type: 'string' } },
    },
  );

  const functionTypes = scope.exposedQueries.map(apiName => ({
    apiName,
    description: `Synthetic query ${apiName}`,
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'integer' },
      },
      additionalProperties: false,
    },
  }));

  const actionTypes = scope.exposedActions.map(apiName => ({
    apiName,
    description: `Synthetic action ${apiName}`,
    parameters: {
      type: 'object',
      properties:
        apiName === 'ScheduleEvent'
          ? {
              title: { type: 'string' },
              window: { type: 'object' },
              timeStatus: { type: 'string' },
            }
          : apiName === 'AdvanceOpportunityStage'
            ? {
                opportunity: { type: 'string' },
                stage: { type: 'string' },
              }
            : {
                note: { type: 'string' },
              },
      additionalProperties: false,
    },
  }));

  const linkTypes =
    ontKey === 'personal'
      ? [{ apiName: 'MatterHasTask', from: 'Matter', to: 'Task' }]
      : [{ apiName: 'ProjectCommitment', from: 'Project', to: 'Commitment' }];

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

async function startMockUpstream(ontKey, { releaseId, definitionDigest }) {
  const mcpRequests = [];
  const healthRequests = [];

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString('utf8');

    if (req.url === '/health' && req.method === 'GET') {
      healthRequests.push({
        method: req.method,
        url: req.url,
        headers: { ...req.headers },
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          status: 'ok',
          ontologyRelease: releaseId,
          definitionDigest,
        }),
      );
      return;
    }

    if (req.url === '/mcp' && req.method === 'POST') {
      const parsed = rawBody ? JSON.parse(rawBody) : null;
      mcpRequests.push({
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization ?? null,
        callerClientId: req.headers['x-mdn-caller-client-id'] ?? null,
        callerRole: req.headers['x-mdn-caller-role'] ?? null,
        headers: { ...req.headers },
        rpc: parsed,
      });

      const toolName = parsed?.params?.name;
      const toolArgs = parsed?.params?.arguments ?? {};
      const mockPayload = {
        upstream: ontKey,
        upstreamTool: toolName,
        upstreamArgs: toolArgs,
        items: [{ id: `${ontKey}-obj-1`, type: toolArgs?.query?.type ?? toolArgs?.object?.type ?? 'Item' }],
      };

      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: parsed?.id ?? 1,
          result: {
            content: [{ type: 'text', text: JSON.stringify(mockPayload) }],
            structuredContent: mockPayload,
          },
        }),
      );
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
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
    mcpRequests,
    healthRequests,
    reset() {
      mcpRequests.length = 0;
      healthRequests.length = 0;
    },
    close() {
      return new Promise(r => server.close(() => r()));
    },
  };
}

async function createTestHarness(t, { gatewayTokens, companyTokens, personalTokens }) {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-omcp-test-'));
  const companyMock = await startMockUpstream('company', {
    releaseId: 'rel_company_030_secret',
    definitionDigest: 'sha256_company_digest_secret',
  });
  const personalMock = await startMockUpstream('personal', {
    releaseId: 'rel_personal_100_secret',
    definitionDigest: 'sha256_personal_digest_secret',
  });

  const gatewayTokensFile = join(dir, 'gateway-tokens.json');
  const companyTokensFile = join(dir, 'company-tokens.json');
  const personalTokensFile = join(dir, 'personal-tokens.json');
  const companyOntologyFile = join(dir, 'company-ontology.json');
  const personalOntologyFile = join(dir, 'personal-ontology.json');

  writeFileSync(gatewayTokensFile, JSON.stringify({ tokens: gatewayTokens }, null, 2));
  writeFileSync(companyTokensFile, JSON.stringify({ tokens: companyTokens }, null, 2));
  writeFileSync(personalTokensFile, JSON.stringify({ tokens: personalTokens }, null, 2));
  writeFileSync(
    companyOntologyFile,
    JSON.stringify(
      buildSyntheticOntologyFixture('company', {
        version: '0.3.0',
        releaseDigest: 'sha256_company_digest_secret',
      }),
      null,
      2,
    ),
  );
  writeFileSync(
    personalOntologyFile,
    JSON.stringify(
      buildSyntheticOntologyFixture('personal', {
        version: '1.0.0',
        releaseDigest: 'sha256_personal_digest_secret',
      }),
      null,
      2,
    ),
  );

  const auditEntries = [];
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
    auditLogger: entry => auditEntries.push(entry),
  });
  const info = await gw.listen();

  t.after(async () => {
    await gw.close();
    await companyMock.close();
    await personalMock.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function rpc(token, method, params = {}, id = 1) {
    const res = await fetch(info.mcpUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    assert.equal(res.status, 200, `Expected HTTP 200 for ${method}, got ${res.status}`);
    const payload = await res.json();
    assert.equal(payload.error, undefined, `Unexpected JSON-RPC error: ${JSON.stringify(payload.error)}`);
    return payload.result;
  }

  return {
    dir,
    info,
    gw,
    companyMock,
    personalMock,
    auditEntries,
    gatewayTokensFile,
    companyTokensFile,
    personalTokensFile,
    companyOntologyFile,
    personalOntologyFile,
    rpc,
  };
}

test('Test 1: viewer token calling company_RecordAcceptance or company_ResolveDecision is rejected with 0 upstream requests', async t => {
  const h = await createTestHarness(t, {
    gatewayTokens: {
      viewer_client: {
        token: 'mdn_mcp_viewer_token_1111111111111111',
        clientId: 'pa-delivery-readonly',
        role: 'viewer',
        ontologies: ['company'],
      },
      sneaky_viewer: {
        token: 'mdn_mcp_viewer_sneaky_222222222222222',
        clientId: 'pa-sneaky-viewer',
        role: 'viewer',
        ontologies: ['company'],
        // Even if allowedTools mistakenly lists an action, role ∩ allowedTools must block it!
        allowedTools: ['company_RecordAcceptance', 'company_query_objects'],
      },
    },
    companyTokens: {
      operator: { token: 'mdn_operator_secret_000000000000000000000000', profile: 'operator' },
      'delivery-readonly': {
        token: 'mdn_delivery_ro_secret_11111111111111111111',
        clientId: 'pa-delivery-readonly',
      },
      viewer: { token: 'mdn_generic_viewer_secret_22222222222222222' },
    },
    personalTokens: {
      operator: { token: 'pers_operator_secret_00000000000000000000000' },
    },
  });

  const listed = await h.rpc('mdn_mcp_viewer_token_1111111111111111', 'tools/list', {});
  const toolNames = listed.tools.map(tool => tool.name);
  assert.equal(toolNames.includes('company_RecordAcceptance'), false);
  assert.equal(toolNames.includes('company_ResolveDecision'), false);
  assert.equal(
    listed.tools.some(tool => tool.annotations?.readOnlyHint === false),
    false,
    'viewer must not see any non-readonly Action tools in tools/list',
  );

  for (const actionTool of ['company_RecordAcceptance', 'company_ResolveDecision']) {
    const res = await h.rpc('mdn_mcp_viewer_token_1111111111111111', 'tools/call', {
      name: actionTool,
      arguments: { note: 'attempt mutation' },
    });
    assert.equal(res.isError, true, `${actionTool} must fail closed for viewer`);
    assert.equal(res.structuredContent?.status, 403);
  }

  // Intersection check: sneaky_viewer with allowedTools containing company_RecordAcceptance is still blocked
  const sneakyListed = await h.rpc('mdn_mcp_viewer_sneaky_222222222222222', 'tools/list', {});
  assert.deepEqual(
    sneakyListed.tools.map(tool => tool.name),
    ['company_query_objects'],
  );
  const sneakyCall = await h.rpc('mdn_mcp_viewer_sneaky_222222222222222', 'tools/call', {
    name: 'company_RecordAcceptance',
    arguments: {},
  });
  assert.equal(sneakyCall.isError, true);
  assert.equal(sneakyCall.structuredContent?.status, 403);

  assert.equal(h.companyMock.mcpRequests.length, 0, 'Company upstream must receive 0 MCP requests');
  assert.equal(h.personalMock.mcpRequests.length, 0, 'Personal upstream must receive 0 MCP requests');
});

test('Test 2: viewer token calling company_GetExecutiveOverviewIncludingRestricted is rejected with 0 upstream requests', async t => {
  const h = await createTestHarness(t, {
    gatewayTokens: {
      exec_viewer: {
        token: 'mdn_mcp_exec_viewer_token_33333333333333',
        clientId: 'pa-executive-readonly',
        role: 'viewer',
        ontologies: ['company'],
      },
    },
    companyTokens: {
      operator: { token: 'mdn_operator_secret_000000000000000000000000', profile: 'operator' },
      'executive-readonly': {
        token: 'mdn_exec_ro_secret_333333333333333333333333',
        clientId: 'pa-executive-readonly',
      },
    },
    personalTokens: {
      operator: { token: 'pers_operator_secret_00000000000000000000000' },
    },
  });

  const listed = await h.rpc('mdn_mcp_exec_viewer_token_33333333333333', 'tools/list', {});
  const names = new Set(listed.tools.map(tool => tool.name));
  assert.equal(names.has('company_GetExecutiveOverviewIncludingRestricted'), false);
  assert.equal(names.has('company_GetExecutiveOverview'), true);

  const overview = await h.rpc('mdn_mcp_exec_viewer_token_33333333333333', 'tools/call', {
    name: 'mdn_ontology_overview',
    arguments: { ontology: 'company' },
  });
  assert.notEqual(overview.isError, true);
  const overviewQueryTools = overview.structuredContent.ontologies.company.queryTools.map(q => q.tool);
  assert.equal(overviewQueryTools.includes('company_GetExecutiveOverviewIncludingRestricted'), false);
  assert.deepEqual(overview.structuredContent.ontologies.company.actionTools, []);

  // Reset health check call from mdn_ontology_overview and attempt restricted query
  h.companyMock.reset();

  const denied = await h.rpc('mdn_mcp_exec_viewer_token_33333333333333', 'tools/call', {
    name: 'company_GetExecutiveOverviewIncludingRestricted',
    arguments: {},
  });
  assert.equal(denied.isError, true);
  assert.equal(denied.structuredContent?.status, 403);
  assert.equal(h.companyMock.mcpRequests.length, 0, 'Company upstream must receive 0 requests on restricted query');
});

test('Test 3: viewer token never escalates to upstream operator token; uses viewer or per-PA clientId token + caller headers', async t => {
  const OPERATOR_UPSTREAM_TOKEN = 'mdn_operator_TOP_SECRET_99999999999999999999';
  const GENERIC_VIEWER_UPSTREAM_TOKEN = 'mdn_viewer_SCOPED_TOKEN_77777777777777777777';
  const SALES_PA_UPSTREAM_TOKEN = 'mdn_sales_readonly_PA_TOKEN_88888888888888888';
  const GATEWAY_VIEWER_TOKEN = 'mdn_mcp_sales_viewer_gateway_444444444444444';

  // Phase A: Upstream ONLY has operator token -> viewer MUST fail closed with 0 upstream requests
  const h = await createTestHarness(t, {
    gatewayTokens: {
      sales_viewer: {
        token: GATEWAY_VIEWER_TOKEN,
        clientId: 'pa-sales-readonly',
        role: 'viewer',
        ontologies: ['company'],
      },
      escalating_alias_viewer: {
        token: 'mdn_mcp_bad_alias_viewer_55555555555555555',
        clientId: 'pa-bad-viewer',
        role: 'viewer',
        ontologies: ['company'],
        upstreamAliases: { company: 'operator' },
      },
      escalating_inline_viewer: {
        token: 'mdn_mcp_bad_inline_viewer_6666666666666666',
        clientId: 'pa-bad-inline-viewer',
        role: 'viewer',
        ontologies: ['company'],
        upstreamTokens: { company: OPERATOR_UPSTREAM_TOKEN },
      },
    },
    companyTokens: {
      operator: {
        token: OPERATOR_UPSTREAM_TOKEN,
        clientId: 'sonic-operator',
        profile: 'operator',
      },
    },
    personalTokens: {
      operator: { token: 'pers_operator_secret_00000000000000000000000' },
    },
  });

  const failClosedRes = await h.rpc(GATEWAY_VIEWER_TOKEN, 'tools/call', {
    name: 'company_query_objects',
    arguments: { objectType: 'Opportunity', limit: 5 },
  });
  assert.equal(failClosedRes.isError, true, 'viewer must fail closed when only operator token exists upstream');
  assert.equal(failClosedRes.structuredContent?.status, 403);
  assert.equal(h.companyMock.mcpRequests.length, 0, 'Upstream must receive 0 requests when viewer has no non-operator credential');

  // Verify explicit escalation attempts via upstreamAliases or upstreamTokens also fail closed
  for (const badTok of [
    'mdn_mcp_bad_alias_viewer_55555555555555555',
    'mdn_mcp_bad_inline_viewer_6666666666666666',
  ]) {
    const badRes = await h.rpc(badTok, 'tools/call', {
      name: 'company_query_objects',
      arguments: { objectType: 'Opportunity', limit: 1 },
    });
    assert.equal(badRes.isError, true);
    assert.equal(badRes.structuredContent?.status, 403);
  }
  assert.equal(h.companyMock.mcpRequests.length, 0);

  // Phase B: Add 'viewer' role token to upstream -> viewer succeeds using Bearer <viewer_token>
  writeFileSync(
    h.companyTokensFile,
    JSON.stringify(
      {
        tokens: {
          operator: {
            token: OPERATOR_UPSTREAM_TOKEN,
            clientId: 'sonic-operator',
            profile: 'operator',
          },
          viewer: {
            token: GENERIC_VIEWER_UPSTREAM_TOKEN,
            clientId: 'generic-viewer',
          },
        },
      },
      null,
      2,
    ),
  );

  const roleMatchedRes = await h.rpc(GATEWAY_VIEWER_TOKEN, 'tools/call', {
    name: 'company_query_objects',
    arguments: { objectType: 'Opportunity', limit: 3 },
  });
  assert.notEqual(roleMatchedRes.isError, true);
  assert.equal(h.companyMock.mcpRequests.length, 1);
  assert.equal(h.companyMock.mcpRequests[0].authorization, `Bearer ${GENERIC_VIEWER_UPSTREAM_TOKEN}`);
  assert.notEqual(h.companyMock.mcpRequests[0].authorization, `Bearer ${OPERATOR_UPSTREAM_TOKEN}`);
  assert.equal(h.companyMock.mcpRequests[0].callerClientId, 'pa-sales-readonly');
  assert.equal(h.companyMock.mcpRequests[0].callerRole, 'viewer');

  // Phase C: Add per-PA 'sales-readonly' entry matching record.clientId === 'pa-sales-readonly'
  //          Step 3 (clientId match) must take precedence over Step 4 (generic role 'viewer')!
  writeFileSync(
    h.companyTokensFile,
    JSON.stringify(
      {
        tokens: {
          operator: {
            token: OPERATOR_UPSTREAM_TOKEN,
            clientId: 'sonic-operator',
            profile: 'operator',
          },
          'sales-readonly': {
            token: SALES_PA_UPSTREAM_TOKEN,
            clientId: 'pa-sales-readonly',
            profile: 'pa_sales_readonly',
          },
          viewer: {
            token: GENERIC_VIEWER_UPSTREAM_TOKEN,
            clientId: 'generic-viewer',
          },
        },
      },
      null,
      2,
    ),
  );

  const paMatchedRes = await h.rpc(GATEWAY_VIEWER_TOKEN, 'tools/call', {
    name: 'company_query_objects',
    arguments: { objectType: 'Organization', limit: 2 },
  });
  assert.notEqual(paMatchedRes.isError, true);
  assert.equal(h.companyMock.mcpRequests.length, 2);
  assert.equal(h.companyMock.mcpRequests[1].authorization, `Bearer ${SALES_PA_UPSTREAM_TOKEN}`);
  assert.equal(h.companyMock.mcpRequests[1].callerClientId, 'pa-sales-readonly');
  assert.equal(h.companyMock.mcpRequests[1].callerRole, 'viewer');

  // Verify audit log entries contain structured fields and ZERO secret token material
  const lastAudit = h.auditEntries.at(-1);
  assert.equal(lastAudit.clientId, 'pa-sales-readonly');
  assert.equal(lastAudit.role, 'viewer');
  assert.equal(lastAudit.tool, 'company_query_objects');
  assert.equal(lastAudit.ontology, 'company');
  assert.equal(lastAudit.upstreamAliasUsed, 'sales-readonly');
  const serializedAudit = JSON.stringify(h.auditEntries);
  assert.equal(serializedAudit.includes(OPERATOR_UPSTREAM_TOKEN), false);
  assert.equal(serializedAudit.includes(SALES_PA_UPSTREAM_TOKEN), false);
  assert.equal(serializedAudit.includes(GATEWAY_VIEWER_TOKEN), false);

  // Phase D: Verify Step 1 (upstreamTokens) > Step 2 (upstreamAliases) > Step 3 (clientId) > Step 4 (role),
  //          get_object + followLinks token propagation, and restricted PA clientId anti-escalation
  const INLINE_BOUND_TOKEN = 'mdn_inline_bound_PA_TOKEN_121212121212121212';
  const ALIAS_BOUND_TOKEN = 'mdn_alias_bound_PA_TOKEN_3434343434343434343';
  writeFileSync(
    h.gatewayTokensFile,
    JSON.stringify(
      {
        tokens: {
          inline_viewer: {
            token: 'mdn_mcp_inline_viewer_token_121212121212121',
            clientId: 'pa-sales-readonly',
            role: 'viewer',
            ontologies: ['company'],
            upstreamTokens: { company: INLINE_BOUND_TOKEN },
            upstreamAliases: { company: 'custom-alias-ro' },
          },
          alias_viewer: {
            token: 'mdn_mcp_alias_viewer_token_3434343434343434',
            clientId: 'pa-sales-readonly',
            role: 'viewer',
            ontologies: ['company'],
            upstreamAliases: { company: 'custom-alias-ro' },
          },
          misconfigured_pa_op: {
            token: 'mdn_mcp_misconfig_pa_op_token_5656565656565',
            clientId: 'pa-unprovisioned-readonly',
            role: 'operator',
            ontologies: ['company'],
          },
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(
    h.companyTokensFile,
    JSON.stringify(
      {
        tokens: {
          operator: { token: OPERATOR_UPSTREAM_TOKEN, profile: 'operator' },
          'custom-alias-ro': { token: ALIAS_BOUND_TOKEN, clientId: 'pa-custom-ro' },
          'sales-readonly': { token: SALES_PA_UPSTREAM_TOKEN, clientId: 'pa-sales-readonly' },
          viewer: { token: GENERIC_VIEWER_UPSTREAM_TOKEN },
        },
      },
      null,
      2,
    ),
  );

  h.companyMock.reset();
  const inlineRes = await h.rpc('mdn_mcp_inline_viewer_token_121212121212121', 'tools/call', {
    name: 'company_query_objects',
    arguments: { objectType: 'Organization', limit: 1 },
  });
  assert.notEqual(inlineRes.isError, true);
  assert.equal(h.companyMock.mcpRequests[0].authorization, `Bearer ${INLINE_BOUND_TOKEN}`);

  const aliasAndLinksRes = await h.rpc('mdn_mcp_alias_viewer_token_3434343434343434', 'tools/call', {
    name: 'company_get_object',
    arguments: { objectType: 'Project', id: 'proj-1', followLinks: ['ProjectCommitment'] },
  });
  assert.notEqual(aliasAndLinksRes.isError, true);
  assert.equal(h.companyMock.mcpRequests.length, 3);
  assert.equal(h.companyMock.mcpRequests[1].authorization, `Bearer ${ALIAS_BOUND_TOKEN}`);
  assert.equal(h.companyMock.mcpRequests[2].authorization, `Bearer ${ALIAS_BOUND_TOKEN}`);
  assert.equal(h.companyMock.mcpRequests[2].rpc.params.name, 'ontology_follow_links');

  // Restricted PA clientId ('pa-*') without its own upstream token never falls back to operator even if role='operator'
  const misconfigPaRes = await h.rpc('mdn_mcp_misconfig_pa_op_token_5656565656565', 'tools/call', {
    name: 'company_query_objects',
    arguments: { objectType: 'Organization', limit: 1 },
  });
  assert.equal(misconfigPaRes.isError, true);
  assert.equal(misconfigPaRes.structuredContent?.status, 403);
  assert.equal(h.companyMock.mcpRequests.length, 3);
});

test('Test 4: company-only token cannot discover or call personal_* tools (and symmetric personal-only isolation)', async t => {
  const COMPANY_ONLY_TOKEN = 'mdn_mcp_company_only_77777777777777777777';
  const PERSONAL_ONLY_TOKEN = 'mdn_mcp_personal_only_8888888888888888888';

  const h = await createTestHarness(t, {
    gatewayTokens: {
      company_only_op: {
        token: COMPANY_ONLY_TOKEN,
        clientId: 'company-scoped-agent',
        role: 'operator',
        ontologies: ['company'],
      },
      personal_only_viewer: {
        token: PERSONAL_ONLY_TOKEN,
        clientId: 'personal-scoped-viewer',
        role: 'viewer',
        ontologies: ['personal'],
      },
    },
    companyTokens: {
      operator: { token: 'mdn_company_op_secret_1111111111111111111111' },
    },
    personalTokens: {
      operator: { token: 'pers_op_secret_11111111111111111111111111111' },
      viewer: { token: 'pers_viewer_secret_2222222222222222222222222' },
    },
  });

  // 1) tools/list for company-only caller has ZERO personal_* tools
  const listed = await h.rpc(COMPANY_ONLY_TOKEN, 'tools/list', {});
  const names = listed.tools.map(tool => tool.name);
  assert.equal(names.some(n => n.startsWith('personal_')), false, 'personal_* tools must be absent from tools/list');
  assert.equal(names.some(n => n.startsWith('company_')), true);

  // 2) mdn_ontology_overview({ ontology: 'all' }) omits personal completely and does not hit personal /health
  const ovAll = await h.rpc(COMPANY_ONLY_TOKEN, 'tools/call', {
    name: 'mdn_ontology_overview',
    arguments: { ontology: 'all' },
  });
  assert.notEqual(ovAll.isError, true);
  assert.ok(ovAll.structuredContent.ontologies.company);
  assert.equal(ovAll.structuredContent.ontologies.personal, undefined);
  assert.equal(h.personalMock.healthRequests.length, 0, 'Personal health endpoint must not be queried');

  // 3) mdn_ontology_overview({ ontology: 'personal' }) returns authorization error (isError: true)
  const ovPersonal = await h.rpc(COMPANY_ONLY_TOKEN, 'tools/call', {
    name: 'mdn_ontology_overview',
    arguments: { ontology: 'personal' },
  });
  assert.equal(ovPersonal.isError, true);
  assert.equal(ovPersonal.structuredContent?.status, 403);

  // 4) Hand-crafted personal_* calls fail closed with 0 requests to personal upstream
  for (const callSpec of [
    { name: 'personal_query_objects', arguments: { objectType: 'Matter', limit: 1 } },
    { name: 'personal_get_object', arguments: { objectType: 'Matter', id: 'matter-1' } },
    { name: 'personal_GetPersonalDailyBriefing', arguments: {} },
    { name: 'personal_ScheduleEvent', arguments: { title: 'Leak', window: {}, timeStatus: 'confirmed' } },
  ]) {
    const res = await h.rpc(COMPANY_ONLY_TOKEN, 'tools/call', callSpec);
    assert.equal(res.isError, true, `${callSpec.name} must be rejected for company-only token`);
    assert.equal(res.structuredContent?.status, 403);
  }
  assert.equal(h.personalMock.mcpRequests.length, 0, 'Personal upstream must receive 0 MCP requests');

  // 5) Symmetric check: personal-only viewer cannot discover or call company_* tools
  h.companyMock.reset();
  const persListed = await h.rpc(PERSONAL_ONLY_TOKEN, 'tools/list', {});
  assert.equal(persListed.tools.some(tool => tool.name.startsWith('company_')), false);
  const compAttempt = await h.rpc(PERSONAL_ONLY_TOKEN, 'tools/call', {
    name: 'company_query_objects',
    arguments: { objectType: 'Project', limit: 1 },
  });
  assert.equal(compAttempt.isError, true);
  assert.equal(compAttempt.structuredContent?.status, 403);
  assert.equal(h.companyMock.mcpRequests.length, 0, 'Company upstream must receive 0 MCP requests from personal-only token');
});

test('Test 5: caller readback (whoami & overview), /health redaction, reviewer staging, fail-closed roles, and operator backward compatibility', async t => {
  const LEGACY_OPERATOR_TOKEN = 'mdn_mcp_legacy_operator_999999999999999999';
  const COMPANY_VIEWER_TOKEN = 'mdn_mcp_company_viewer_aaaaaaaaaaaaaaaaaa';
  const REVIEWER_TOKEN = 'mdn_mcp_curator_reviewer_bbbbbbbbbbbbbbbb';
  const NO_ONT_VIEWER_TOKEN = 'mdn_mcp_no_ont_viewer_ccccccccccccccccccc';
  const BAD_ROLE_TOKEN = 'mdn_mcp_bad_role_dddddddddddddddddddddddd';

  const h = await createTestHarness(t, {
    gatewayTokens: {
      // Legacy local operator record without explicit ontologies -> backward compatible ['company', 'personal']
      hermes: {
        token: LEGACY_OPERATOR_TOKEN,
        clientId: 'mdn-hermes-operator',
        role: 'operator',
      },
      company_viewer: {
        token: COMPANY_VIEWER_TOKEN,
        clientId: 'pa-hermes-readonly',
        role: 'viewer',
        ontologies: ['company'],
      },
      curator_reviewer: {
        token: REVIEWER_TOKEN,
        clientId: 'pa-curator-internal',
        role: 'reviewer',
        ontologies: ['company'],
        allowedTools: [
          'mdn_whoami',
          'company_query_objects',
          'company_UpdateProjectDimensions',
        ],
        deniedTools: ['company_RecordAcceptance'],
      },
      // Non-operator omitting ontologies -> defaults fail-closed to []
      viewer_missing_ontologies: {
        token: NO_ONT_VIEWER_TOKEN,
        clientId: 'pa-unconfigured-viewer',
        role: 'viewer',
      },
      // Unknown role -> rejected fail-closed with HTTP 403
      unknown_role_client: {
        token: BAD_ROLE_TOKEN,
        clientId: 'rogue-admin',
        role: 'superadmin',
        ontologies: ['company'],
      },
    },
    companyTokens: {
      operator: { token: 'mdn_company_op_secret_1111111111111111111111', profile: 'operator' },
      'hermes-readonly': {
        token: 'mdn_hermes_ro_secret_2222222222222222222222',
        clientId: 'pa-hermes-readonly',
      },
      'pa-curator': {
        token: 'mdn_curator_secret_333333333333333333333333',
        clientId: 'pa-curator-internal',
      },
    },
    personalTokens: {
      operator: { token: 'pers_op_secret_11111111111111111111111111111' },
    },
  });

  // 5a. Unauthenticated & invalid-token GET /health must redact digests, releaseIds, versions, and upstream URLs
  for (const headers of [{}, { authorization: 'Bearer invalid-token' }, { authorization: `Bearer ${BAD_ROLE_TOKEN}` }]) {
    const res = await fetch(h.info.healthUrl, { headers });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body, {
      ok: true,
      service: 'mdn-mcp',
      status: 'ok',
    });
    const raw = JSON.stringify(body);
    assert.equal(raw.includes('sha256_company_digest_secret'), false);
    assert.equal(raw.includes('rel_company_030_secret'), false);
    assert.equal(raw.includes(String(h.companyMock.port)), false);
    assert.equal(raw.includes(String(h.personalMock.port)), false);
  }

  // 5b. Authenticated GET /health scopes metadata strictly to principal.ontologies
  const viewerHealthRes = await fetch(h.info.healthUrl, {
    headers: { authorization: `Bearer ${COMPANY_VIEWER_TOKEN}` },
  });
  assert.equal(viewerHealthRes.status, 200);
  const viewerHealth = await viewerHealthRes.json();
  assert.deepEqual(viewerHealth.caller, {
    clientId: 'pa-hermes-readonly',
    role: 'viewer',
    ontologies: ['company'],
  });
  assert.equal(viewerHealth.ontologies.company.releaseId, 'rel_company_030_secret');
  assert.equal(viewerHealth.ontologies.personal, undefined, 'company-only health must not expose personal');

  const opHealthRes = await fetch(h.info.healthUrl, {
    headers: { authorization: `Bearer ${LEGACY_OPERATOR_TOKEN}` },
  });
  assert.equal(opHealthRes.status, 200);
  const opHealth = await opHealthRes.json();
  assert.equal(opHealth.ontologies.company.releaseId, 'rel_company_030_secret');
  assert.equal(opHealth.ontologies.personal.releaseId, 'rel_personal_100_secret');

  // 5c. Legacy operator backward compatibility + exact caller readback in mdn_whoami & mdn_ontology_overview
  const opTools = await h.rpc(LEGACY_OPERATOR_TOKEN, 'tools/list', {});
  assert.equal(opTools.tools.length, 139);
  const opToolNames = new Set(opTools.tools.map(t => t.name));
  assert.equal(opToolNames.has('company_RegisterWebPage'), true);
  assert.equal(opToolNames.has('company_ProposeExternalDistribution'), true);
  assert.equal(opToolNames.has('company_GetSeoGeoOpsOverview'), true);
  assert.equal(opToolNames.has('company_MergeExternalDistributionProposal'), false);

  const whoamiOp = await h.rpc(LEGACY_OPERATOR_TOKEN, 'tools/call', { name: 'mdn_whoami', arguments: {} });
  assert.deepEqual(whoamiOp.structuredContent.caller, {
    clientId: 'mdn-hermes-operator',
    role: 'operator',
    ontologies: ['company', 'personal'],
  });

  const ovViewer = await h.rpc(COMPANY_VIEWER_TOKEN, 'tools/call', {
    name: 'mdn_ontology_overview',
    arguments: {},
  });
  assert.deepEqual(ovViewer.structuredContent.caller, {
    clientId: 'pa-hermes-readonly',
    role: 'viewer',
    ontologies: ['company'],
  });

  // 5d. Reviewer _scenarioId staging enforcement + allowedTools whitelist
  const revTools = await h.rpc(REVIEWER_TOKEN, 'tools/list', {});
  assert.deepEqual(
    revTools.tools.map(tool => tool.name),
    ['mdn_whoami', 'company_query_objects', 'company_UpdateProjectDimensions'],
  );
  const updateToolSchema = revTools.tools.find(tool => tool.name === 'company_UpdateProjectDimensions');
  assert.ok(updateToolSchema.inputSchema.required.includes('_scenarioId'));

  h.companyMock.reset();
  const unstagedAction = await h.rpc(REVIEWER_TOKEN, 'tools/call', {
    name: 'company_UpdateProjectDimensions',
    arguments: { note: 'direct live edit attempt' },
  });
  assert.equal(unstagedAction.isError, true, 'reviewer live action without _scenarioId must be rejected');
  assert.equal(h.companyMock.mcpRequests.length, 0);

  const stagedAction = await h.rpc(REVIEWER_TOKEN, 'tools/call', {
    name: 'company_UpdateProjectDimensions',
    arguments: {
      note: 'staged scenario proposal',
      _scenarioId: '550e8400-e29b-41d4-a716-446655440000',
    },
  });
  assert.notEqual(stagedAction.isError, true);
  assert.equal(h.companyMock.mcpRequests.length, 1);
  assert.equal(
    h.companyMock.mcpRequests[0].authorization,
    'Bearer mdn_curator_secret_333333333333333333333333',
  );
  assert.equal(h.companyMock.mcpRequests[0].callerClientId, 'pa-curator-internal');
  assert.equal(h.companyMock.mcpRequests[0].callerRole, 'reviewer');
  assert.equal(
    h.companyMock.mcpRequests[0].rpc.params.arguments.scenarioId,
    '550e8400-e29b-41d4-a716-446655440000',
  );

  // 5e. Non-operator without ontologies defaults fail-closed to []; unknown role returns HTTP 403
  const noOntWhoami = await h.rpc(NO_ONT_VIEWER_TOKEN, 'tools/call', { name: 'mdn_whoami', arguments: {} });
  assert.deepEqual(noOntWhoami.structuredContent.caller, {
    clientId: 'pa-unconfigured-viewer',
    role: 'viewer',
    ontologies: [],
  });
  const noOntCall = await h.rpc(NO_ONT_VIEWER_TOKEN, 'tools/call', {
    name: 'company_query_objects',
    arguments: { objectType: 'Project', limit: 1 },
  });
  assert.equal(noOntCall.isError, true);

  const badRoleHttp = await fetch(h.info.mcpUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${BAD_ROLE_TOKEN}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  assert.equal(badRoleHttp.status, 403);
});

test('Test 6: child-process CLI startup via MDN_* env vars and setup-mdn-mcp token preservation', async t => {
  // Verify setup-mdn-mcp buildProvisionedTokensDoc preserves existing operator & custom scoped tokens
  const provisioned = buildProvisionedTokensDoc(
    {
      tokens: {
        operator: { token: 'mdn_mcp_preserved_operator_token_1234567890' },
        custom_partner_viewer: {
          token: 'mdn_mcp_custom_partner_token_1234567890',
          clientId: 'pa-partner-viewer',
          role: 'viewer',
          ontologies: ['company'],
        },
      },
    },
    4782,
  );
  assert.equal(provisioned.tokens.operator.token, 'mdn_mcp_preserved_operator_token_1234567890');
  assert.deepEqual(provisioned.tokens.operator.ontologies, ['company', 'personal']);
  assert.equal(provisioned.tokens['company-viewer'].role, 'viewer');
  assert.deepEqual(provisioned.tokens['company-viewer'].ontologies, ['company']);
  assert.equal(
    provisioned.tokens.custom_partner_viewer.token,
    'mdn_mcp_custom_partner_token_1234567890',
  );

  // Verify standalone child-process boot of gateway.mjs using MDN_* environment variables
  const h = await createTestHarness(t, {
    gatewayTokens: {
      operator: {
        token: 'mdn_mcp_child_proc_op_token_123456789012',
        clientId: 'child-proc-op',
        role: 'operator',
        ontologies: ['company'],
      },
    },
    companyTokens: {
      operator: { token: 'mdn_company_child_op_token_12345678901234' },
    },
    personalTokens: {
      operator: { token: 'pers_child_op_token_12345678901234567890' },
    },
  });

  const child = spawn(process.execPath, [GATEWAY_SCRIPT_PATH], {
    env: {
      ...process.env,
      MDN_MCP_PORT: '0',
      MDN_MCP_HOST: '127.0.0.1',
      MDN_MCP_HOME: h.dir,
      MDN_MCP_TOKENS_FILE: h.gatewayTokensFile,
      MDN_COMPANY_TOKENS_FILE: h.companyTokensFile,
      MDN_PERSONAL_TOKENS_FILE: h.personalTokensFile,
      MDN_COMPANY_ONTOLOGY_FILE: h.companyOntologyFile,
      MDN_PERSONAL_ONTOLOGY_FILE: h.personalOntologyFile,
      MDN_COMPANY_MCP_URL: h.companyMock.mcpUrl,
      MDN_PERSONAL_MCP_URL: h.personalMock.mcpUrl,
      MDN_COMPANY_HEALTH_URL: h.companyMock.healthUrl,
      MDN_PERSONAL_HEALTH_URL: h.personalMock.healthUrl,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(() => {
    if (!child.killed) child.kill('SIGTERM');
  });

  const startLine = await new Promise((resolveLine, rejectLine) => {
    let buf = '';
    const timer = setTimeout(() => rejectLine(new Error('Timed out waiting for child gateway boot')), 5000);
    child.stdout.on('data', chunk => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl !== -1) {
        clearTimeout(timer);
        resolveLine(JSON.parse(buf.slice(0, nl)));
      }
    });
    child.once('exit', code => {
      clearTimeout(timer);
      rejectLine(new Error(`Child gateway exited early with code ${code}`));
    });
  });

  assert.equal(startLine.event, 'mdn_omcp_gateway_start');
  assert.ok(startLine.port > 0);

  const res = await fetch(`http://127.0.0.1:${startLine.port}/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, service: 'mdn-mcp', status: 'ok' });

  child.kill('SIGTERM');

  // Verify setup-mdn-mcp preserves explicit ontology/role/upstreamAliases restrictions on standard clients (hermes, codex)
  const restrictedExisting = {
    tokens: {
      hermes: {
        token: 'mdn_mcp_restricted_hermes_token_1234567890',
        clientId: 'pa-hermes-readonly',
        role: 'viewer',
        ontologies: ['company'],
        upstreamAliases: { company: 'hermes-readonly' },
      },
      codex: {
        token: 'mdn_mcp_restricted_codex_token_12345678901',
        clientId: 'codex-company-scoped',
        role: 'operator',
        ontologies: [],
      },
    },
  };
  const reprovisioned = buildProvisionedTokensDoc(restrictedExisting, 4782);
  assert.equal(reprovisioned.tokens.hermes.token, 'mdn_mcp_restricted_hermes_token_1234567890');
  assert.equal(reprovisioned.tokens.hermes.clientId, 'pa-hermes-readonly');
  assert.equal(reprovisioned.tokens.hermes.role, 'viewer');
  assert.deepEqual(reprovisioned.tokens.hermes.ontologies, ['company']);
  assert.deepEqual(reprovisioned.tokens.hermes.upstreamAliases, { company: 'hermes-readonly' });
  assert.deepEqual(reprovisioned.tokens.codex.ontologies, []);
});
