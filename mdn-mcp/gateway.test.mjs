import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createGatewayConfig, createGatewayServer } from './gateway.mjs';
import { buildProvisionedTokensDoc, GEO_BOT_ALLOWED_TOOLS } from './setup-mdn-mcp.mjs';
import { deliveryObjectTypes } from '../mdn-foundry/ontology/delivery-governance.mjs';
import { interfaceTypes } from '../mdn-foundry/ontology/foundation.mjs';
import {
  createPolicyMiddleware,
  createTokenVerifier,
} from '../mdn-foundry/deploy/resident-host.mjs';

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
      ? [{ apiName: 'MatterHasTask', from: { type: 'Matter', name: 'tasks' }, to: { type: 'Task', name: 'matter' } }]
      : [
          { apiName: 'ProjectCommitment', from: { type: 'Project', name: 'commitments' }, to: { type: 'Commitment', name: 'project' } },
          { apiName: 'OpportunityOrganization', from: { type: 'Opportunity', name: 'organization' }, to: { type: 'Organization', name: 'opportunities' } },
          { apiName: 'EvidenceOrganization', from: { type: 'Evidence', name: 'organization' }, to: { type: 'Organization', name: 'evidences' } },
          { apiName: 'EvidenceOpportunity', from: { type: 'Evidence', name: 'opportunity' }, to: { type: 'Opportunity', name: 'evidences' } },
          { apiName: 'EvidenceInternal', from: { type: 'Evidence', name: 'internal' }, to: { type: 'ExternalSyncRecord', name: 'evidence' } },
          { apiName: 'OrganizationMerge', from: { type: 'Organization', name: 'mergedAliases' }, to: { type: 'Organization', name: 'mergedInto' } },
        ];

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
  let onProbe;

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString('utf8');

    if (req.url === '/health' && req.method === 'GET') {
      onProbe?.();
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

      let isError = false;
      if (toolName === 'ontology_follow_links') {
        const targetType = {
          commitments: 'Commitment', organization: 'Organization', opportunity: 'Opportunity',
          opportunities: 'Opportunity', mergedAliases: 'Organization', mergedInto: 'Organization',
        }[toolArgs.link];
        isError = !targetType;
        if (isError) mockPayload.error = `Unknown relationship ${toolArgs.object.type}.${toolArgs.link}`;
        mockPayload.items = toolArgs.object.id === 'empty' ? [] : [
          { ref: { type: targetType, id: toolArgs.link } },
          { ref: { type: 'ExternalSyncRecord', id: 'hidden' } },
          { ref: { type: 'Person', id: 'another-visible-type' } },
        ];
      }

      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: parsed?.id ?? 1,
          result: {
            ...(isError && { isError }),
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
    setProbe(callback) { onProbe = callback; },
    setDigest(value) { definitionDigest = value; },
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
    arguments: { objectType: 'Project', id: 'proj-1', followLinks: ['ProjectCommitment'], _scenarioId: '2c47c65f-1e0e-4b4b-9038-4bc84abe9871' },
  });
  assert.notEqual(aliasAndLinksRes.isError, true);
  assert.equal(h.companyMock.mcpRequests.length, 3);
  assert.equal(h.companyMock.mcpRequests[1].authorization, `Bearer ${ALIAS_BOUND_TOKEN}`);
  assert.equal(h.companyMock.mcpRequests[2].authorization, `Bearer ${ALIAS_BOUND_TOKEN}`);
  assert.equal(h.companyMock.mcpRequests[2].rpc.params.name, 'ontology_follow_links');
  assert.deepEqual(h.companyMock.mcpRequests[2].rpc.params.arguments, {
    object: { type: 'Project', id: 'proj-1' }, link: 'commitments', scenarioId: '2c47c65f-1e0e-4b4b-9038-4bc84abe9871',
  });

  // Restricted PA clientId ('pa-*') without its own upstream token never falls back to operator even if role='operator'
  const misconfigPaRes = await h.rpc('mdn_mcp_misconfig_pa_op_token_5656565656565', 'tools/call', {
    name: 'company_query_objects',
    arguments: { objectType: 'Organization', limit: 1 },
  });
  assert.equal(misconfigPaRes.isError, true);
  assert.equal(misconfigPaRes.structuredContent?.status, 403);
  assert.equal(h.companyMock.mcpRequests.length, 3);
});

test('任务启动按身份提供对象、接口属性、有向路径与允许的动作绑定', async t => {
  const op = 'mdn_mcp_orientation_operator_111111111111';
  const limited = 'mdn_mcp_orientation_limited_2222222222222';
  const viewer = 'mdn_mcp_orientation_viewer_33333333333333';
  const catalogOnly = 'mdn_mcp_orientation_catalog_444444444444';
  const h = await createTestHarness(t, {
    gatewayTokens: {
      operator: { token: op, role: 'operator', ontologies: ['company'] },
      limited: { token: limited, role: 'operator', ontologies: ['company'], deniedTools: ['company_AdvanceOpportunityStage'] },
      viewer: { token: viewer, role: 'viewer', ontologies: ['company'] },
      catalogOnly: { token: catalogOnly, role: 'viewer', ontologies: ['company'], allowedTools: ['mdn_ontology_overview'] },
    },
    companyTokens: { operator: { token: 'synthetic-operator' } }, personalTokens: {},
  });
  const installed = JSON.parse(readFileSync(h.companyOntologyFile, 'utf8'));
  const { document } = installed;
  document.interfaceTypes = [{
    apiName: 'Commercial', properties: { phase: {}, internal: {} },
    links: { customer: {}, internalLink: {} }, actions: { advance: {}, hidden: {} },
  }];
  const opp = document.objectTypes.find(x => x.apiName === 'Opportunity');
  opp.properties.internal = { renderHints: { visibility: 'hidden' } };
  opp.interfaces = {
    Commercial: {
      properties: { phase: 'status', internal: 'internal' },
      links: { customer: 'organization', internalLink: 'private' },
      actions: { advance: { action: 'AdvanceOpportunityStage' }, hidden: { action: 'PrivateAction' } },
    },
  };
  document.actionTypes.find(x => x.apiName === 'AdvanceOpportunityStage').objectParameters = {
    opportunity: 'Opportunity', internal: 'ExternalSyncRecord',
  };
  installed.digest = 'updated-synthetic';
  h.companyMock.setDigest(installed.digest);
  writeFileSync(h.companyOntologyFile, JSON.stringify(installed));
  const init = await h.rpc(op, 'initialize');
  assert.match(init.instructions, /Start each task with mdn_ontology_overview/);
  assert.match(init.instructions, /company_.*MDNCompany/);
  assert.doesNotMatch(init.instructions, /personal_|PersonalLife/);
  const list = await h.rpc(op, 'tools/list');
  const action = list.tools.find(x => x.name === 'company_AdvanceOpportunityStage');
  assert.match(action.description, /opportunity → Opportunity/);
  assert.doesNotMatch(action.description, /ExternalSyncRecord/);
  const overview = async (token, includePropertyDetails = true) =>
    (await h.rpc(token, 'tools/call', { name: 'mdn_ontology_overview', arguments: { includePropertyDetails } }))
      .structuredContent.ontologies.company;
  const catalog = await overview(op);
  assert.equal(catalog.definitionDigest, installed.digest);
  const entry = (catalog, type) => catalog.objectTypes.find(x => x.apiName === type);
  const item = entry(catalog, 'Opportunity');
  assert.deepEqual(item.interfaces.Commercial, {
    properties: { phase: 'status' }, links: { customer: 'organization' },
    actions: { advance: 'company_AdvanceOpportunityStage' },
  });
  assert.ok(!item.properties.includes('internal'));
  assert.deepEqual(item.paths.find(p => p.end === 'organization'), {
    link: 'OpportunityOrganization', direction: 'out', end: 'organization', targetType: 'Organization',
  });
  const org = entry(catalog, 'Organization');
  assert.equal(org.paths.find(p => p.end === 'opportunities').targetType, 'Opportunity');
  assert.equal(org.paths.find(p => p.end === 'mergedInto').direction, 'in');
  assert.doesNotMatch(JSON.stringify(catalog), /ExternalSyncRecord|EvidenceInternal|PrivateAction/);
  for (const token of [limited, viewer]) {
    const scoped = await overview(token);
    assert.deepEqual(entry(scoped, 'Opportunity').interfaces.Commercial.actions, {});
    assert.doesNotMatch(JSON.stringify(scoped), /AdvanceOpportunityStage/);
  }
  assert.deepEqual((await overview(catalogOnly)).objectTypes, []);
  const compact = entry(await overview(op, false), 'Opportunity');
  assert.deepEqual(Object.keys(compact).sort(), ['apiName', 'description']);
  assert.equal(h.companyMock.mcpRequests.length, 0);
  assert.equal(h.personalMock.healthRequests.length, 0);
});

test('直接写入前核实当前本体定义，拒绝缓存过期、未提供摘要和检查过程中路由漂移', async t => {
  const token = 'mdn_mcp_probe_operator_777777777777777';
  const h = await createTestHarness(t, {
    gatewayTokens: { operator: { token, role: 'operator', ontologies: ['company'] } },
    companyTokens: { operator: { token: 'synthetic-operator' } }, personalTokens: {},
  });
  const call = name => h.rpc(token, 'tools/call', { name, arguments: { note: 'synthetic' } });
  const action = 'company_UpdateProjectDimensions';
  await call('mdn_ontology_overview');
  for (const digest of ['different-definition', null]) {
    h.companyMock.setDigest(digest);
    for (const name of [action, 'company_create_scenario']) {
      const denied = await call(name);
      assert.equal(denied.isError, true);
      assert.equal(denied.structuredContent.code, 'ONTOLOGY_DEFINITION_UNAVAILABLE');
      assert.equal(h.companyMock.mcpRequests.length, 0);
    }
  }
  const installed = JSON.parse(readFileSync(h.companyOntologyFile, 'utf8'));
  h.companyMock.setDigest(installed.digest);
  h.companyMock.setProbe(() => {
    writeFileSync(h.companyOntologyFile, JSON.stringify({ ...installed, digest: 'new-definition' }));
  });
  const stale = await call(action);
  assert.equal(stale.structuredContent.code, 'FORBIDDEN_TOOL');
  assert.equal(h.companyMock.mcpRequests.length, 0);
  h.companyMock.setProbe(undefined);
  h.companyMock.setDigest('new-definition');
  assert.notEqual((await call(action)).isError, true);
  assert.equal(h.companyMock.mcpRequests.length, 1);
  assert.equal(h.companyMock.mcpRequests[0].rpc.params.name, 'apply_ontology_action');
  const local = {
    role: 'operator', alias: 'operator', clientId: 'local-test', ontologies: ['company'],
    allowedTools: null, deniedTools: new Set(),
  };
  assert.notEqual((await h.gw.handleToolCall(action, {}, local)).isError, true);
  assert.equal(h.companyMock.mcpRequests.length, 2);
  h.companyMock.setProbe(() => {
    const doc = JSON.parse(readFileSync(h.gatewayTokensFile, 'utf8'));
    doc.tokens.operator.deniedTools = [action];
    writeFileSync(h.gatewayTokensFile, JSON.stringify(doc));
  });
  assert.equal((await call(action)).structuredContent.code, 'FORBIDDEN_TOOL');
  assert.equal(h.companyMock.mcpRequests.length, 2);
  assert.equal(h.personalMock.healthRequests.length, 0);
});

test('接口动作写入前核实活动定义和当前身份，摘要缺失或变更时禁止派发', async t => {
  const token = 'mdn_mcp_interface_operator_777777777777777';
  const h = await createTestHarness(t, {
    gatewayTokens: { operator: { token, role: 'operator', ontologies: ['company'] } },
    companyTokens: { operator: { token: 'synthetic-operator' } }, personalTokens: {},
  });
  const installed = JSON.parse(readFileSync(h.companyOntologyFile, 'utf8'));
  installed.digest = 'synthetic-blockable';
  h.companyMock.setDigest(installed.digest);
  const project = deliveryObjectTypes.find(x => x.apiName === 'Project');
  installed.document.interfaceTypes = interfaceTypes.filter(x => x.apiName === 'Blockable');
  installed.document.objectTypes.find(x => x.apiName === 'Project').interfaces = {
    Blockable: project.interfaces.Blockable,
  };
  writeFileSync(h.companyOntologyFile, JSON.stringify(installed));
  const name = 'company_execute_interface_action';
  const args = {
    interface: 'Blockable', action: 'recordBlocker', object: { type: 'Project', id: 'synthetic-project' },
    parameters: { id: 'synthetic-dependency', name: '等待评审', kind: 'external_wait', reason: '等待评审' },
  };
  const call = () => h.rpc(token, 'tools/call', { name, arguments: args });
  await h.rpc(token, 'tools/call', { name: 'mdn_ontology_overview', arguments: {} });
  for (const digest of [undefined, 'changed-definition']) {
    h.companyMock.setDigest(digest);
    const result = await call();
    assert.equal(h.companyMock.mcpRequests.length, 0);
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.code, 'ONTOLOGY_DEFINITION_UNAVAILABLE');
  }

  h.companyMock.setDigest(installed.digest);
  assert.notEqual((await call()).isError, true);
  assert.equal(h.companyMock.mcpRequests.length, 1);
  const dispatched = h.companyMock.mcpRequests[0].rpc.params;
  assert.equal(dispatched.name, 'ontology_execute_interface_action');
  assert.equal(dispatched.arguments.interface, 'Blockable');
  assert.equal(dispatched.arguments.action, 'recordBlocker');
  assert.deepEqual(dispatched.arguments.object, args.object);

  h.companyMock.setProbe(() => {
    const doc = JSON.parse(readFileSync(h.gatewayTokensFile, 'utf8'));
    doc.tokens.operator.deniedTools = [name];
    writeFileSync(h.gatewayTokensFile, JSON.stringify(doc));
  });
  assert.equal((await call()).structuredContent.code, 'FORBIDDEN_TOOL');
  assert.equal(h.companyMock.mcpRequests.length, 1);
});

test('catalog Link apiNames and relationship ends traverse the scoped source type', async t => {
  const token = 'mdn_mcp_link_operator_777777777777777';
  const h = await createTestHarness(t, {
    gatewayTokens: { operator: { token, role: 'operator', ontologies: ['company'] } },
    companyTokens: { operator: { token: 'foundry-link-operator' } },
    personalTokens: {},
  });
  const call = (name, args) => h.rpc(token, 'tools/call', { name, arguments: args });
  const overview = await call('mdn_ontology_overview', { ontology: 'company' });
  const { objectTypes } = overview.structuredContent.ontologies.company;
  const follow = (objectType, id, followLinks) => call('company_get_object', { objectType, id, followLinks });
  const expected = (type, end) => [{ ref: { type, id: end } }];

  const opportunity = objectTypes.find(item => item.apiName === 'Opportunity');
  assert.ok(opportunity.outgoingLinks.includes('OpportunityOrganization'));
  const opp = await follow('Opportunity', 'opp', ['OpportunityOrganization', 'organization', 'EvidenceOrganization']);
  assert.deepEqual(opp.structuredContent.links.OpportunityOrganization, expected('Organization', 'organization'));
  assert.deepEqual(opp.structuredContent.links.organization, expected('Organization', 'organization'));
  assert.match(opp.structuredContent.links.EvidenceOrganization.error.error, /Unknown.*Opportunity/);

  const evidence = objectTypes.find(item => item.apiName === 'Evidence');
  assert.deepEqual(evidence.outgoingLinks, ['EvidenceOrganization', 'EvidenceOpportunity']);
  const ev = await follow('Evidence', 'ev', [...evidence.outgoingLinks, 'opportunity', 'internal']);
  assert.deepEqual(ev.structuredContent.links.EvidenceOrganization, expected('Organization', 'organization'));
  assert.deepEqual(ev.structuredContent.links.EvidenceOpportunity, expected('Opportunity', 'opportunity'));
  assert.deepEqual(ev.structuredContent.links.opportunity, expected('Opportunity', 'opportunity'));
  assert.match(ev.structuredContent.links.internal.error.error, /Unknown or unavailable/);

  const org = await follow('Organization', 'org', ['OpportunityOrganization', 'OrganizationMerge', 'mergedInto']);
  assert.deepEqual(org.structuredContent.links.OpportunityOrganization, expected('Opportunity', 'opportunities'));
  assert.deepEqual(org.structuredContent.links.OrganizationMerge, expected('Organization', 'mergedAliases'));
  assert.deepEqual(org.structuredContent.links.mergedInto, expected('Organization', 'mergedInto'));

  const empty = await follow('Evidence', 'empty', ['EvidenceOpportunity', 'notAnEnd']);
  assert.deepEqual(empty.structuredContent.links.EvidenceOpportunity, []);
  assert.equal(empty.structuredContent.links.notAnEnd.error.status, 400);
  assert.equal(h.companyMock.mcpRequests.filter(req => req.rpc.params.name === 'ontology_follow_links').length, 9);

  const mismatched = { ...JSON.parse(readFileSync(h.companyOntologyFile, 'utf8')), digest: 'different-definition' };
  writeFileSync(h.companyOntologyFile, JSON.stringify(mismatched));
  const stale = await follow('Evidence', 'ev', ['EvidenceOpportunity', 'opportunity']);
  assert.equal(stale.structuredContent.links.EvidenceOpportunity.error.status, 503);
  assert.equal(stale.structuredContent.links.opportunity.error.status, 503);
  assert.equal(h.companyMock.mcpRequests.filter(req => req.rpc.params.name === 'ontology_follow_links').length, 9);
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
  assert.equal(opTools.tools.length, 163);
  const opToolNames = new Set(opTools.tools.map(t => t.name));
  assert.equal(opToolNames.has('company_evaluate_object_set'), true);
  assert.equal(opToolNames.has('company_aggregate_object_set'), true);
  assert.equal(opToolNames.has('company_analyze_scenario_impact'), true);
  assert.equal(opToolNames.has('personal_evaluate_object_set'), true);
  assert.equal(opToolNames.has('personal_aggregate_object_set'), true);
  assert.equal(opToolNames.has('personal_analyze_scenario_impact'), true);
  assert.equal(opToolNames.has('company_RegisterWebPage'), true);
  assert.equal(opToolNames.has('company_ProposeExternalDistribution'), true);
  assert.equal(opToolNames.has('company_GetSeoGeoOpsOverview'), true);
  assert.equal(opToolNames.has('company_CancelSalesCollateralRequest'), true);
  assert.equal(opToolNames.has('company_MergePersons'), true);
  assert.equal(opToolNames.has('company_RetractEvidence'), true);
  assert.equal(opToolNames.has('company_CancelCommitment'), true);
  assert.equal(opToolNames.has('company_ReopenOpportunity'), true);
  assert.equal(opToolNames.has('company_MergeExternalDistributionProposal'), false);
  assert.equal(opToolNames.has('company_ApproveExternalDispatch'), false);
  assert.equal(opToolNames.has('personal_VerifyFlightArrival'), true);
  assert.equal(opToolNames.has('personal_CorrectEventFlight'), true);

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

  // Newly provisioned geo-bot gets pa_geo_agent least-privilege defaults; existing admin overrides are preserved
  assert.equal(reprovisioned.tokens['geo-bot'].clientId, 'geo-bot');
  assert.equal(reprovisioned.tokens['geo-bot'].role, 'reviewer');
  assert.deepEqual(reprovisioned.tokens['geo-bot'].ontologies, ['company']);
  assert.deepEqual(reprovisioned.tokens['geo-bot'].upstreamAliases, { company: 'geo-bot' });
  assert.equal(reprovisioned.tokens['geo-bot'].allowLiveActions, true);
  assert.deepEqual(reprovisioned.tokens['geo-bot'].allowedTools, [...GEO_BOT_ALLOWED_TOOLS]);

  const customGeoBot = buildProvisionedTokensDoc(
    {
      tokens: {
        'geo-bot': {
          token: 'mdn_mcp_custom_geobot_token_123456789012',
          clientId: 'geo-bot',
          role: 'reviewer',
          ontologies: ['company'],
          upstreamAliases: { company: 'geo-bot' },
          allowLiveActions: false,
          allowedTools: ['mdn_whoami', 'company_ListWebPages'],
        },
      },
    },
    4782,
  );
  assert.equal(customGeoBot.tokens['geo-bot'].token, 'mdn_mcp_custom_geobot_token_123456789012');
  assert.equal(customGeoBot.tokens['geo-bot'].allowLiveActions, false);
  assert.deepEqual(customGeoBot.tokens['geo-bot'].allowedTools, ['mdn_whoami', 'company_ListWebPages']);
});

test('Test 7: geo-bot (pa_geo_agent) end-to-end least-privilege OMCP + resident-host dynamic security isolation', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-omcp-geobot-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const matrix = JSON.parse(
    readFileSync(join(__dirname, '../mdn-foundry/pa/mcp-permissions-matrix.json'), 'utf8'),
  );
  const upstreamTokensDoc = {
    owner: 'sonic',
    tokens: {
      operator: {
        token: 'mdn_operator_test_upstream_token_111111111111',
        owner: 'sonic',
        clientId: 'sonic-operator',
        profile: 'operator',
        scopes: ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write'],
      },
      'geo-bot': {
        token: 'mdn_geo_bot_test_upstream_token_2222222222222',
        owner: 'sonic',
        clientId: 'geo-bot',
        profile: 'pa_geo_agent',
        scopes: ['ontology:read', 'ontology:write'],
      },
    },
  };

  const rawObjects = new Map([
    ['Project:proj-growth', { id: 'proj-growth', name: 'MDN Website Growth', dataScope: 'company_internal' }],
    ['Project:proj-confidential', { id: 'proj-confidential', name: 'Client NDA Deal', dataScope: 'client_confidential' }],
    ['Project:proj-exec', { id: 'proj-exec', name: 'Board Plan', dataScope: 'executive_only' }],
    ['WebPage:page-home', { id: 'page-home', path: '/', dataScope: 'public_safe' }],
    ['WebPage:page-secret', { id: 'page-secret', path: '/nda-case/', dataScope: 'client_confidential' }],
  ]);
  const mutations = [];
  const companyCalls = [];

  const verifyUpstreamToken = createTokenVerifier(upstreamTokensDoc);
  const policyMiddleware = createPolicyMiddleware(verifyUpstreamToken, matrix, 'MDNCompany', '0.8.2', {
    dbReader: {
      async readRawObject(_owner, ref) {
        return rawObjects.get(`${ref.type}:${ref.id}`) ?? null;
      },
      async listRawObjectsByType(_owner, type) {
        return [...rawObjects.entries()]
          .filter(([k]) => k.startsWith(`${type}:`))
          .map(([k, properties]) => ({ id: k.slice(type.length + 1), properties }));
      },
    },
  });

  const companyServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    const urlObj = new URL(req.url, 'http://127.0.0.1');

    if (urlObj.pathname === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, status: 'ok', ontologyRelease: 'rel-v082', definitionDigest: 'dig-v082' }));
      return;
    }

    const exprReq = {
      method: req.method,
      path: urlObj.pathname,
      url: req.url,
      headers: req.headers,
      query: Object.fromEntries(urlObj.searchParams.entries()),
      body: raw ? JSON.parse(raw) : {},
    };
    const exprRes = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) {
        this.headers[k.toLowerCase()] = v;
      },
      getHeaders() {
        return { ...this.headers };
      },
      getHeaderNames() {
        return Object.keys(this.headers);
      },
      removeHeader(k) {
        delete this.headers[k.toLowerCase()];
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      writeHead(code, reasonOrHeaders, maybeHeaders) {
        this.statusCode = code;
        const h = typeof reasonOrHeaders === 'string' ? maybeHeaders : reasonOrHeaders;
        if (h && typeof h === 'object') {
          for (const [k, v] of Object.entries(h)) this.headers[k.toLowerCase()] = v;
        }
        return this;
      },
      write() {
        return true;
      },
      end(body) {
        if (!res.writableEnded) {
          res.writeHead(this.statusCode, this.headers);
          res.end(body);
        }
      },
      json(obj) {
        this.setHeader('content-type', 'application/json');
        this.end(JSON.stringify(obj));
      },
    };

    await policyMiddleware(exprReq, exprRes, () => {
      companyCalls.push({
        authorization: exprReq.headers.authorization,
        callerClientId: exprReq.headers['x-mdn-caller-client-id'],
        callerRole: exprReq.headers['x-mdn-caller-role'],
        principal: exprReq.policyContext?.principal,
        rpc: exprReq.body,
      });

      const rpc = exprReq.body;
      const toolName = rpc?.params?.name;
      const args = rpc?.params?.arguments ?? {};
      let payload;

      if (toolName === 'evaluate_ontology') {
        payload =
          args.function === 'ListWebPages'
            ? { total: 44, pages: [{ ref: { type: 'WebPage', id: 'page-home' }, properties: rawObjects.get('WebPage:page-home') }] }
            : { ok: true, function: args.function, totalWebPages: 44 };
      } else if (toolName === 'query_ontology') {
        const type = args.query?.type;
        const items = [...rawObjects.entries()]
          .filter(([k]) => k.startsWith(`${type}:`))
          .map(([k, properties]) => ({ ref: { type, id: k.slice(type.length + 1) }, properties }));
        payload = { items, total: items.length };
      } else if (toolName === 'ontology_read_object') {
        const { type, id } = args.object ?? {};
        const props = rawObjects.get(`${type}:${id}`);
        payload = props ? { ref: { type, id }, properties: props } : null;
      } else if (toolName === 'apply_ontology_action') {
        const principal = exprReq.policyContext?.principal;
        const isOp = principal?.clientId === 'sonic-operator';
        if (args.action === 'RegisterWebPage' && args.input?.contentIdentity === 'approved_client_case' && !isOp) {
          exprRes.status(200).json({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    status: 409,
                    error: 'WebPage.contentIdentity=approved_client_case 仅限 operator 权限写入',
                  }),
                },
              ],
            },
          });
          return;
        }
        mutations.push({ action: args.action, input: args.input, clientId: principal?.clientId });
        payload = { ok: true, action: args.action, appliedBy: principal?.clientId };
      } else {
        payload = { ok: true, toolName };
      }

      exprRes.status(200).json({
        jsonrpc: '2.0',
        id: rpc.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
          structuredContent: payload,
        },
      });
    });
  });

  await new Promise(resolveListen => companyServer.listen(0, '127.0.0.1', resolveListen));
  t.after(() => new Promise(resolveClose => companyServer.close(resolveClose)));
  const companyPort = companyServer.address().port;

  const personalUp = await startMockUpstream('personal', {
    releaseId: 'rel-personal-1',
    definitionDigest: 'dig-personal-1',
  });
  t.after(() => personalUp.close());

  const tokensDoc = buildProvisionedTokensDoc({}, 0);
  // Also test defense-in-depth: a misconfigured geo-bot with role=operator must never escalate to upstream operator
  tokensDoc.tokens['geo-bot-misconfigured'] = {
    token: 'mdn_mcp_geobot_misconfigured_token_1234567890',
    clientId: 'geo-bot',
    role: 'operator',
    ontologies: ['company'],
    upstreamAliases: { company: 'operator' },
  };
  const tokensFile = join(dir, 'tokens.json');
  const companyTokensFile = join(dir, 'company-tokens.json');
  const personalTokensFile = join(dir, 'personal-tokens.json');
  const companyOntologyFile = join(dir, 'company-ontology.json');
  const personalOntologyFile = join(dir, 'personal-ontology.json');

  writeFileSync(tokensFile, JSON.stringify(tokensDoc, null, 2));
  writeFileSync(companyTokensFile, JSON.stringify(upstreamTokensDoc, null, 2));
  writeFileSync(
    personalTokensFile,
    JSON.stringify({ tokens: { operator: { token: 'pers_operator_tok_1111111111111111' } } }),
  );
  const compOnt = buildSyntheticOntologyFixture('company', { version: '0.8.2', releaseDigest: 'dig-v082' });
  // Ensure RegisterWebPage accepts contentIdentity in schema for test clarity
  const regAction = compOnt.document.actionTypes.find(a => a.apiName === 'RegisterWebPage');
  if (regAction) {
    regAction.parameters = {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        url: { type: 'string' },
        path: { type: 'string' },
        contentIdentity: { type: 'string' },
      },
      additionalProperties: true,
    };
  }
  writeFileSync(companyOntologyFile, JSON.stringify(compOnt));
  writeFileSync(
    personalOntologyFile,
    JSON.stringify(buildSyntheticOntologyFixture('personal', { version: '1.2.0', releaseDigest: 'dig-personal-1' })),
  );

  const gw = createGatewayServer({
    port: 0,
    homeDir: dir,
    tokensFile,
    appScopesFile: APP_SCOPES_PATH,
    companyTokensFile,
    personalTokensFile,
    companyOntologyFile,
    personalOntologyFile,
    companyMcpUrl: `http://127.0.0.1:${companyPort}/mcp`,
    companyHealthUrl: `http://127.0.0.1:${companyPort}/health`,
    personalMcpUrl: `${personalUp.baseUrl}/mcp`,
    personalHealthUrl: `${personalUp.baseUrl}/health`,
    auditLogger: () => {},
  });
  const info = await gw.listen(0, '127.0.0.1');
  t.after(() => gw.close());

  const geoToken = tokensDoc.tokens['geo-bot'].token;
  const misconfiguredToken = tokensDoc.tokens['geo-bot-misconfigured'].token;
  let rpcSeq = 1;
  async function mcpCall(mcpUrl, token, method, params) {
    const res = await fetch(mcpUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: rpcSeq++, method, params }),
    });
    return { status: res.status, body: await res.json() };
  }

  // 1. mdn_whoami returns dedicated geo-bot identity and non-operator role
  const whoami = await mcpCall(info.mcpUrl, geoToken, 'tools/call', { name: 'mdn_whoami', arguments: {} });
  assert.equal(whoami.status, 200);
  const whoamiData = whoami.body.result.structuredContent;
  assert.equal(whoamiData.tokenAlias, 'geo-bot');
  assert.equal(whoamiData.caller.clientId, 'geo-bot');
  assert.notEqual(whoamiData.caller.clientId, 'mdn-operator');
  assert.equal(whoamiData.caller.role, 'reviewer');
  assert.notEqual(whoamiData.caller.role, 'operator');
  assert.deepEqual(whoamiData.caller.ontologies, ['company']);

  // 2. tools/list scope boundary
  const listed = await mcpCall(info.mcpUrl, geoToken, 'tools/list', {});
  const tools = listed.body.result.tools;
  const toolNames = tools.map(x => x.name);
  assert.equal(toolNames.length, GEO_BOT_ALLOWED_TOOLS.length);
  assert.equal(toolNames.filter(n => n.startsWith('personal_')).length, 0, '0 personal_* tools');
  assert.equal(toolNames.includes('company_GetExecutiveOverviewIncludingRestricted'), false);
  assert.equal(toolNames.includes('company_GetExecutiveOverview'), false);
  assert.equal(toolNames.includes('company_sql_query'), false);
  assert.equal(toolNames.includes('company_semantic_search'), false);
  assert.equal(
    toolNames.some(n => /^company_(Approve|Reject|ExecuteApproved|Merge)/.test(n)),
    false,
    '0 Tier-2 approval/execution/merge actions',
  );
  assert.equal(toolNames.includes('company_RecordGrowthPrMerged'), true);
  assert.equal(toolNames.includes('company_SubmitScenarioReviewForMerge'), true);
  assert.equal(toolNames.includes('company_GetSeoGeoOpsOverview'), true);
  assert.equal(toolNames.includes('company_ListWebPages'), true);
  assert.equal(toolNames.includes('company_RegisterWebPage'), true);
  // Live SEO/GEO actions must NOT require _scenarioId
  const regTool = tools.find(x => x.name === 'company_RegisterWebPage');
  assert.equal(Array.isArray(regTool.inputSchema.required) && regTool.inputSchema.required.includes('_scenarioId'), false);

  // 3. Positive read verification
  const overviewRes = await mcpCall(info.mcpUrl, geoToken, 'tools/call', {
    name: 'company_GetSeoGeoOpsOverview',
    arguments: {},
  });
  assert.equal(overviewRes.body.result.isError, undefined);
  const pagesRes = await mcpCall(info.mcpUrl, geoToken, 'tools/call', {
    name: 'company_ListWebPages',
    arguments: {},
  });
  assert.equal(pagesRes.body.result.isError, undefined);
  assert.equal(JSON.parse(pagesRes.body.result.content[0].text).total, 44);
  assert.equal(personalUp.mcpRequests.length, 0, '0 personal upstream requests');
  assert.ok(
    companyCalls.every(c => c.authorization === `Bearer ${upstreamTokensDoc.tokens['geo-bot'].token}`),
    'All company calls must use geo-bot upstream token, never operator',
  );

  // 4. Negative Check 1: Confidentiality isolation (query_objects + get_object + sql_query)
  const projQuery = await mcpCall(info.mcpUrl, geoToken, 'tools/call', {
    name: 'company_query_objects',
    arguments: { objectType: 'Project' },
  });
  assert.equal(projQuery.body.result.isError, undefined);
  const projIds = JSON.parse(projQuery.body.result.content[0].text).items.map(i => i.ref.id);
  assert.deepEqual(projIds, ['proj-growth']);

  const confRead = await mcpCall(info.mcpUrl, geoToken, 'tools/call', {
    name: 'company_get_object',
    arguments: { objectType: 'Project', id: 'proj-confidential' },
  });
  assert.equal(confRead.body.result.isError, true, 'Reading confidential Project must be denied');

  const sqlBefore = companyCalls.length;
  const sqlAttempt = await mcpCall(info.mcpUrl, geoToken, 'tools/call', {
    name: 'company_sql_query',
    arguments: { query: 'SELECT * FROM "Project"' },
  });
  assert.equal(sqlAttempt.body.result.isError, true);
  assert.equal(sqlAttempt.body.result.structuredContent.status, 403);
  assert.equal(companyCalls.length, sqlBefore, 'sql_query must be blocked at gateway with 0 upstream calls');

  // 5. Negative Check 2: approved_client_case operator-only gate rejects geo-bot without mutating state
  const approvedCaseAttempt = await mcpCall(info.mcpUrl, geoToken, 'tools/call', {
    name: 'company_RegisterWebPage',
    arguments: {
      id: 'page-client-case-attempt',
      name: 'Client Case Attempt',
      url: 'https://www.mandonothing.com/cases/nda/',
      path: '/cases/nda/',
      contentIdentity: 'approved_client_case',
    },
  });
  assert.equal(approvedCaseAttempt.body.result.isError, true);
  assert.match(approvedCaseAttempt.body.result.content[0].text, /approved_client_case/);
  assert.equal(mutations.length, 0, 'Rejected approved_client_case must not mutate state');

  // 6. Defense-in-depth: geo-bot clientId can never escalate to upstream operator token even if misconfigured
  const escRes = await mcpCall(info.mcpUrl, misconfiguredToken, 'tools/call', {
    name: 'company_GetSeoGeoOpsOverview',
    arguments: {},
  });
  assert.equal(escRes.body.result.isError, true);
  assert.equal(escRes.body.result.structuredContent.code, 'UPSTREAM_ESCALATION_BLOCKED');
});

async function startMockHermesWebhook() {
  const requests = [];
  let nextStatus = 200;
  let nextBody = { ok: true, queued: true };

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    requests.push({
      method: req.method,
      url: req.url,
      headers: { ...req.headers },
      rawBody,
      body: rawBody ? JSON.parse(rawBody) : null,
    });
    res.writeHead(nextStatus, { 'content-type': 'application/json' });
    res.end(typeof nextBody === 'string' ? nextBody : JSON.stringify(nextBody));
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });

  const port = server.address().port;
  return {
    url: `http://127.0.0.1:${port}/hooks/dots-handoff`,
    requests,
    setResponse(status, body) {
      nextStatus = status;
      nextBody = body;
    },
    close() {
      return new Promise(r => server.close(() => r()));
    },
  };
}

async function createHandoffTestFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mdn-omcp-handoff-'));
  const companyMock = await startMockUpstream('company', {
    releaseId: 'rel_company_handoff',
    definitionDigest: 'sha256_company_handoff',
  });
  const personalMock = await startMockUpstream('personal', {
    releaseId: 'rel_personal_handoff',
    definitionDigest: 'sha256_personal_handoff',
  });
  const hermesMock = await startMockHermesWebhook();

  const gatewayTokensFile = join(dir, 'gateway-tokens.json');
  const companyTokensFile = join(dir, 'company-tokens.json');
  const personalTokensFile = join(dir, 'personal-tokens.json');
  const companyOntologyFile = join(dir, 'company-ontology.json');
  const personalOntologyFile = join(dir, 'personal-ontology.json');
  const hermesWebhookSecretsFile = join(dir, 'hermes-webhook-secrets.json');
  const handoffGuardStateFile = join(dir, 'state', 'hermes-handoff-guard.json');

  const CLIENT_A_TOKEN = 'mdn_mcp_handoff_client_a_11111111111111';
  const CLIENT_B_TOKEN = 'mdn_mcp_handoff_client_b_22222222222222';
  const CLIENT_C_TOKEN = 'mdn_mcp_handoff_client_c_33333333333333';

  writeFileSync(
    gatewayTokensFile,
    JSON.stringify(
      {
        tokens: {
          client_a: {
            token: CLIENT_A_TOKEN,
            clientId: 'dots-client-alpha',
            role: 'reviewer',
            ontologies: ['company'],
          },
          client_b: {
            token: CLIENT_B_TOKEN,
            clientId: 'dots-client-beta',
            role: 'reviewer',
            ontologies: ['company'],
          },
          client_c: {
            token: CLIENT_C_TOKEN,
            clientId: 'dots-client-gamma',
            role: 'operator',
            ontologies: ['company', 'personal'],
          },
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(
    companyTokensFile,
    JSON.stringify({ tokens: { operator: { token: 'mdn_company_op_tok_1111111111111111' } } }),
  );
  writeFileSync(
    personalTokensFile,
    JSON.stringify({ tokens: { operator: { token: 'pers_op_tok_111111111111111111111' } } }),
  );
  writeFileSync(
    companyOntologyFile,
    JSON.stringify(
      buildSyntheticOntologyFixture('company', {
        version: '0.8.1',
        releaseDigest: 'sha256_company_handoff',
      }),
    ),
  );
  writeFileSync(
    personalOntologyFile,
    JSON.stringify(
      buildSyntheticOntologyFixture('personal', {
        version: '1.2.0',
        releaseDigest: 'sha256_personal_handoff',
      }),
    ),
  );
  writeFileSync(
    hermesWebhookSecretsFile,
    JSON.stringify(
      {
        routes: {
          'dots-handoff': {
            url: hermesMock.url,
            secret: 'test_hermes_webhook_hmac_secret_value_001',
          },
        },
      },
      null,
      2,
    ),
  );

  t.after(async () => {
    await hermesMock.close();
    await companyMock.close();
    await personalMock.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function bootServer(extraOptions = {}) {
    const auditEntries = [];
    const warnings = [];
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
      hermesWebhookSecretsFile,
      handoffGuardStateFile,
      auditLogger: entry => auditEntries.push(entry),
      warnLogger: msg => warnings.push(msg),
      ...extraOptions,
    });
    const info = await gw.listen();

    async function callHandoff(token, args, id = 1) {
      const res = await fetch(info.mcpUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name: 'mdn_handoff_to_hermes_pa', arguments: args },
        }),
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.error, undefined);
      return body.result;
    }

    return { gw, info, auditEntries, warnings, callHandoff };
  }

  return {
    dir,
    hermesMock,
    handoffGuardStateFile,
    CLIENT_A_TOKEN,
    CLIENT_B_TOKEN,
    CLIENT_C_TOKEN,
    bootServer,
  };
}

test('Test 8: Hermes PA handoff persistent content-hash dedupe survives restart and expires cleanly', async t => {
  const fx = await createHandoffTestFixture(t);
  let nowMs = Date.parse('2026-12-10T02:00:00.000Z');

  const s1 = await fx.bootServer({
    nowFn: () => nowMs,
    handoffDedupeWindowMs: 1800_000,
    handoffMaxPerClientPerHour: 10,
    handoffMaxGlobalPerHour: 20,
  });

  const baseArgs = {
    ontology: 'company',
    subject: '  Escalate Opportunity X  ',
    message: '  Please review pricing addendum before Friday.  ',
    relatedObjectType: 'Opportunity',
    relatedObjectId: 'opp-42',
    scenarioId: '550e8400-e29b-41d4-a716-446655440000',
    urgency: 'normal',
  };

  // 1. First call delivers to Hermes webhook and persists 0600 state
  const first = await s1.callHandoff(fx.CLIENT_A_TOKEN, baseArgs, 1);
  assert.notEqual(first.isError, true);
  assert.equal(first.structuredContent.ok, true);
  assert.equal(first.structuredContent.deduplicated, undefined);
  assert.equal(first.structuredContent.deliveredTo, 'hermes-pa');
  assert.equal(first.structuredContent.route, 'dots-handoff');
  assert.equal(fx.hermesMock.requests.length, 1);
  assert.equal(fx.hermesMock.requests[0].body.subject, 'Escalate Opportunity X');
  assert.equal(
    fx.hermesMock.requests[0].body.message,
    'Please review pricing addendum before Friday.',
  );
  assert.ok(existsSync(fx.handoffGuardStateFile));
  assert.equal(statSync(fx.handoffGuardStateFile).mode & 0o777, 0o600);
  const rawGuardText = readFileSync(fx.handoffGuardStateFile, 'utf8');
  assert.equal(
    rawGuardText.includes('Escalate Opportunity X'),
    false,
    'State file must never persist raw subject',
  );
  assert.equal(
    rawGuardText.includes('Please review pricing addendum before Friday.'),
    false,
    'State file must never persist raw message',
  );
  assert.equal(
    rawGuardText.includes('test_hermes_webhook_hmac_secret_value_001'),
    false,
    'State file must never persist webhook secret',
  );
  const firstHandoffId = first.structuredContent.handoffId;
  assert.equal(s1.auditEntries.at(-1).upstreamAliasUsed, 'hermes-webhook');
  assert.equal(s1.auditEntries.at(-1).allowed, true);
  assert.equal(s1.auditEntries.at(-1).isError, false);

  // 2. Duplicate normalized content (trimmed + different urgency) within window is suppressed without calling webhook
  nowMs += 60_000;
  const dupSameServer = await s1.callHandoff(
    fx.CLIENT_A_TOKEN,
    {
      ...baseArgs,
      subject: 'Escalate Opportunity X',
      message: 'Please review pricing addendum before Friday.',
      urgency: 'high',
    },
    2,
  );
  assert.notEqual(dupSameServer.isError, true);
  assert.equal(dupSameServer.structuredContent.ok, true);
  assert.equal(dupSameServer.structuredContent.deduplicated, true);
  assert.equal(dupSameServer.structuredContent.deliveredTo, 'hermes-pa');
  assert.equal(dupSameServer.structuredContent.route, 'dots-handoff');
  assert.equal(dupSameServer.structuredContent.previousHandoffId, firstHandoffId);
  assert.equal(dupSameServer.structuredContent.firstDeliveredAt, '2026-12-10T02:00:00.000Z');
  assert.equal(dupSameServer.structuredContent.contentHash.length, 16);
  assert.equal(dupSameServer.structuredContent.note, 'Duplicate handoff suppressed within dedupe window.');
  assert.equal(fx.hermesMock.requests.length, 1, 'Webhook must NOT be called for duplicate handoff');
  assert.equal(s1.auditEntries.at(-1).upstreamAliasUsed, 'hermes-webhook-deduped');
  assert.equal(s1.auditEntries.at(-1).allowed, true);
  assert.equal(s1.auditEntries.at(-1).isError, false);

  await s1.gw.close();

  // 3. Fresh server restart pointing at the same state file STILL deduplicates!
  const s2 = await fx.bootServer({
    nowFn: () => nowMs,
    handoffDedupeWindowMs: 1800_000,
    handoffMaxPerClientPerHour: 10,
    handoffMaxGlobalPerHour: 20,
  });
  t.after(() => s2.gw.close());

  nowMs += 60_000;
  const dupAfterRestart = await s2.callHandoff(fx.CLIENT_A_TOKEN, baseArgs, 3);
  assert.notEqual(dupAfterRestart.isError, true);
  assert.equal(dupAfterRestart.structuredContent.ok, true);
  assert.equal(dupAfterRestart.structuredContent.deduplicated, true);
  assert.equal(dupAfterRestart.structuredContent.previousHandoffId, firstHandoffId);
  assert.equal(dupAfterRestart.structuredContent.firstDeliveredAt, '2026-12-10T02:00:00.000Z');
  assert.equal(fx.hermesMock.requests.length, 1, 'Restarted gateway must preserve dedupe window');
  assert.equal(s2.auditEntries.at(-1).upstreamAliasUsed, 'hermes-webhook-deduped');

  // 4. Different subject DOES deliver
  const diffSubject = await s2.callHandoff(
    fx.CLIENT_A_TOKEN,
    { ...baseArgs, subject: 'Escalate Opportunity Y' },
    4,
  );
  assert.notEqual(diffSubject.isError, true);
  assert.equal(diffSubject.structuredContent.ok, true);
  assert.equal(diffSubject.structuredContent.deduplicated, undefined);
  assert.equal(fx.hermesMock.requests.length, 2);

  // 5. Concurrent identical calls serialize cleanly and only deliver ONCE
  const [par1, par2] = await Promise.all([
    s2.callHandoff(fx.CLIENT_A_TOKEN, { ...baseArgs, subject: 'Concurrent Check' }, 5),
    s2.callHandoff(fx.CLIENT_A_TOKEN, { ...baseArgs, subject: 'Concurrent Check' }, 6),
  ]);
  assert.equal(fx.hermesMock.requests.length, 3, 'Concurrent identical handoffs must deliver only once');
  const dedupFlags = [Boolean(par1.structuredContent.deduplicated), Boolean(par2.structuredContent.deduplicated)].sort();
  assert.deepEqual(dedupFlags, [false, true]);

  // 6. Expired dedupe window DOES deliver again
  nowMs = Date.parse('2026-12-10T02:00:00.000Z') + 1800_001;
  const afterExpiry = await s2.callHandoff(fx.CLIENT_A_TOKEN, baseArgs, 7);
  assert.notEqual(afterExpiry.isError, true);
  assert.equal(afterExpiry.structuredContent.ok, true);
  assert.equal(afterExpiry.structuredContent.deduplicated, undefined);
  assert.notEqual(afterExpiry.structuredContent.handoffId, firstHandoffId);
  assert.equal(fx.hermesMock.requests.length, 4);
});

test('Test 9: Hermes PA handoff per-client & global rate caps persist across restarts, 500s do not poison guard, corrupt state recovers', async t => {
  const fx = await createHandoffTestFixture(t);
  let nowMs = Date.parse('2026-12-10T04:00:00.000Z');

  const s1 = await fx.bootServer({
    nowFn: () => nowMs,
    handoffMaxPerClientPerHour: 2,
    handoffMaxGlobalPerHour: 3,
    handoffDedupeWindowMs: 1800_000,
  });

  // 1. Failed Hermes webhook (500) must NOT consume rate limit or poison dedupe cache
  fx.hermesMock.setResponse(500, { error: 'hermes internal error' });
  const failed500 = await s1.callHandoff(
    fx.CLIENT_A_TOKEN,
    { subject: 'Retryable Alert', message: 'Check failed sync' },
    1,
  );
  assert.equal(failed500.isError, true);
  assert.equal(failed500.structuredContent.status, 500);
  assert.equal(fx.hermesMock.requests.length, 1);
  assert.equal(existsSync(fx.handoffGuardStateFile), false, 'Failed delivery must not write guard state');

  // Restore 200 and retry identical payload -> must succeed (not deduped!) and count as only 1/2
  fx.hermesMock.setResponse(200, { ok: true });
  const retriedOk = await s1.callHandoff(
    fx.CLIENT_A_TOKEN,
    { subject: 'Retryable Alert', message: 'Check failed sync' },
    2,
  );
  assert.notEqual(retriedOk.isError, true);
  assert.equal(retriedOk.structuredContent.ok, true);
  assert.equal(retriedOk.structuredContent.deduplicated, undefined);
  assert.equal(fx.hermesMock.requests.length, 2);

  // Deduplicated suppression must NOT consume hourly rate-limit budget
  const dedupCheck = await s1.callHandoff(
    fx.CLIENT_A_TOKEN,
    { subject: 'Retryable Alert', message: 'Check failed sync' },
    3,
  );
  assert.equal(dedupCheck.structuredContent.deduplicated, true);
  assert.equal(fx.hermesMock.requests.length, 2);

  // 2nd distinct delivery from client A succeeds (client A = 2/2, global = 2/3)
  nowMs += 1000;
  const alphaSecond = await s1.callHandoff(
    fx.CLIENT_A_TOKEN,
    { subject: 'Alpha Second', message: 'Distinct message 2' },
    4,
  );
  assert.notEqual(alphaSecond.isError, true);
  assert.equal(alphaSecond.structuredContent.ok, true);
  assert.equal(fx.hermesMock.requests.length, 3);

  // 3rd distinct delivery from client A hits per-client 429 WITHOUT calling webhook
  nowMs += 1000;
  const alphaLimited = await s1.callHandoff(
    fx.CLIENT_A_TOKEN,
    { subject: 'Alpha Third', message: 'Should hit per-client 429' },
    5,
  );
  assert.equal(alphaLimited.isError, true);
  assert.equal(alphaLimited.structuredContent.status, 429);
  assert.equal(alphaLimited.structuredContent.scope, 'client');
  assert.equal(fx.hermesMock.requests.length, 3, '429 must not invoke webhook');
  assert.equal(s1.auditEntries.at(-1).allowed, false);
  assert.equal(s1.auditEntries.at(-1).isError, true);

  await s1.gw.close();

  // 2. Restart server: per-client 429 STILL enforced for client A; client B can still use remaining global slot
  const s2 = await fx.bootServer({
    nowFn: () => nowMs,
    handoffMaxPerClientPerHour: 2,
    handoffMaxGlobalPerHour: 3,
    handoffDedupeWindowMs: 1800_000,
  });

  nowMs += 1000;
  const alphaStillLimited = await s2.callHandoff(
    fx.CLIENT_A_TOKEN,
    { subject: 'Alpha After Restart', message: 'Still blocked by persisted per-client cap' },
    6,
  );
  assert.equal(alphaStillLimited.isError, true);
  assert.equal(alphaStillLimited.structuredContent.status, 429);
  assert.equal(alphaStillLimited.structuredContent.scope, 'client');
  assert.equal(fx.hermesMock.requests.length, 3);

  const betaFirst = await s2.callHandoff(
    fx.CLIENT_B_TOKEN,
    { subject: 'Beta First', message: 'Uses 3rd and final global slot' },
    7,
  );
  assert.notEqual(betaFirst.isError, true);
  assert.equal(betaFirst.structuredContent.ok, true);
  assert.equal(fx.hermesMock.requests.length, 4);

  await s2.gw.close();

  // 3. Restart server again: global cap (3/hr) persists and blocks client B (only 1/2 per-client) and client C (0/2)!
  const s3 = await fx.bootServer({
    nowFn: () => nowMs,
    handoffMaxPerClientPerHour: 2,
    handoffMaxGlobalPerHour: 3,
    handoffDedupeWindowMs: 1800_000,
  });

  nowMs += 1000;
  const betaGlobalLimited = await s3.callHandoff(
    fx.CLIENT_B_TOKEN,
    { subject: 'Beta Second', message: 'Blocked by global hourly cap' },
    8,
  );
  assert.equal(betaGlobalLimited.isError, true);
  assert.equal(betaGlobalLimited.structuredContent.status, 429);
  assert.equal(betaGlobalLimited.structuredContent.scope, 'global');
  assert.equal(fx.hermesMock.requests.length, 4);
  assert.equal(s3.auditEntries.at(-1).allowed, false);
  assert.equal(s3.auditEntries.at(-1).isError, true);

  const gammaGlobalLimited = await s3.callHandoff(
    fx.CLIENT_C_TOKEN,
    { subject: 'Gamma First', message: 'Also blocked by global hourly cap' },
    9,
  );
  assert.equal(gammaGlobalLimited.isError, true);
  assert.equal(gammaGlobalLimited.structuredContent.status, 429);
  assert.equal(gammaGlobalLimited.structuredContent.scope, 'global');
  assert.equal(fx.hermesMock.requests.length, 4);

  // 4. Advance past 24h retention -> sliding window resets AND old entries are pruned on save
  nowMs += 25 * 3600_000;
  const afterWindowAndRetention = await s3.callHandoff(
    fx.CLIENT_A_TOKEN,
    { subject: 'Fresh Next Day', message: 'Old timestamps should prune on save' },
    10,
  );
  assert.notEqual(afterWindowAndRetention.isError, true);
  assert.equal(afterWindowAndRetention.structuredContent.ok, true);
  assert.equal(fx.hermesMock.requests.length, 5);

  const prunedState = JSON.parse(readFileSync(fx.handoffGuardStateFile, 'utf8'));
  assert.equal(prunedState.globalDeliveries.length, 1);
  assert.deepEqual(Object.keys(prunedState.clientDeliveries), ['dots-client-alpha']);
  assert.equal(Object.keys(prunedState.dedupe).length, 1);

  await s3.gw.close();

  // 5. Corrupt state file recovery: backs up corrupt file, warns, and allows new events immediately
  writeFileSync(fx.handoffGuardStateFile, '{corrupt-json-payload', 'utf8');
  const s4 = await fx.bootServer({
    nowFn: () => nowMs,
    handoffMaxPerClientPerHour: 2,
    handoffMaxGlobalPerHour: 3,
    handoffDedupeWindowMs: 1800_000,
  });
  t.after(() => s4.gw.close());

  assert.ok(
    s4.warnings.some(w => w.includes('corrupt or unreadable')),
    'Startup must warn when backing up corrupt handoff guard state file',
  );
  const stateDirFiles = readdirSync(join(fx.dir, 'state'));
  assert.ok(
    stateDirFiles.some(f => f.startsWith('hermes-handoff-guard.json.corrupt.')),
    'Corrupt state file must be backed up',
  );

  nowMs += 1000;
  const afterCorruptRecovery = await s4.callHandoff(
    fx.CLIENT_A_TOKEN,
    { subject: 'After Corrupt Recovery', message: 'Guard recovers cleanly' },
    11,
  );
  assert.notEqual(afterCorruptRecovery.isError, true);
  assert.equal(afterCorruptRecovery.structuredContent.ok, true);
  assert.equal(fx.hermesMock.requests.length, 6);
  const recoveredState = JSON.parse(readFileSync(fx.handoffGuardStateFile, 'utf8'));
  assert.equal(recoveredState.globalDeliveries.length, 1);

  // 6. Env var configuration & invalid positive-int fallback verification
  const envCfg = createGatewayConfig(
    {},
    {
      MDN_MCP_HANDOFF_STATE_FILE: join(fx.dir, 'custom-state.json'),
      MDN_HANDOFF_MAX_PER_HOUR: '7',
      MDN_HANDOFF_GLOBAL_MAX_PER_HOUR: '14',
      MDN_HANDOFF_DEDUPE_WINDOW_MS: '60000',
    },
  );
  assert.equal(envCfg.handoffGuardStateFile, join(fx.dir, 'custom-state.json'));
  assert.equal(envCfg.handoffMaxPerClientPerHour, 7);
  assert.equal(envCfg.handoffMaxGlobalPerHour, 14);
  assert.equal(envCfg.handoffDedupeWindowMs, 60_000);

  const invalidEnvCfg = createGatewayConfig(
    {},
    {
      MDN_HANDOFF_MAX_PER_HOUR: '0',
      MDN_HANDOFF_GLOBAL_MAX_PER_HOUR: '-5',
      MDN_HANDOFF_DEDUPE_WINDOW_MS: 'not-a-number',
    },
  );
  assert.equal(invalidEnvCfg.handoffMaxPerClientPerHour, 10);
  assert.equal(invalidEnvCfg.handoffMaxGlobalPerHour, 20);
  assert.equal(invalidEnvCfg.handoffDedupeWindowMs, 1800_000);
});

test('Test 10: PR #38 regressions — blank state path, read-only corrupt fallback, non-regular/OS-error preservation, network throw, prototype-key clientIds', async t => {
  const fx = await createHandoffTestFixture(t);
  let nowMs = Date.parse('2026-12-10T06:00:00.000Z');

  // 1. Blank/whitespace MDN_MCP_HANDOFF_STATE_FILE & override fall back to default path (NEVER process.cwd())
  const expectedDefault = join(fx.dir, 'state', 'hermes-handoff-guard.json');
  for (const blankVal of ['', '   ', '\t\n']) {
    const cfgFromEnv = createGatewayConfig(
      { tokensFile: join(fx.dir, 'gateway-tokens.json') },
      { MDN_MCP_HANDOFF_STATE_FILE: blankVal },
    );
    assert.equal(cfgFromEnv.handoffGuardStateFile, expectedDefault);
    assert.notEqual(cfgFromEnv.handoffGuardStateFile, process.cwd());

    const cfgFromOverride = createGatewayConfig(
      {
        tokensFile: join(fx.dir, 'gateway-tokens.json'),
        handoffGuardStateFile: blankVal,
      },
      { MDN_MCP_HANDOFF_STATE_FILE: blankVal },
    );
    assert.equal(cfgFromOverride.handoffGuardStateFile, expectedDefault);
    assert.notEqual(cfgFromOverride.handoffGuardStateFile, process.cwd());
  }

  // 2. Non-regular path (directory) and transient OS read error (EACCES) must NEVER be renamed
  const dirAsStatePath = join(fx.dir, 'dir-as-state');
  mkdirSync(dirAsStatePath, { recursive: true });
  const dirSrv = await fx.bootServer({
    nowFn: () => nowMs,
    handoffGuardStateFile: dirAsStatePath,
    handoffMaxPerClientPerHour: 2,
    handoffMaxGlobalPerHour: 5,
  });
  assert.equal(existsSync(dirAsStatePath), true, 'Directory path must never be renamed');
  assert.equal(
    readdirSync(fx.dir).some(f => f.startsWith('dir-as-state.corrupt.')),
    false,
    'Directory must not be backed up as .corrupt',
  );
  await dirSrv.gw.close();

  const eaccesStateFile = join(fx.dir, 'unreadable-valid-state.json');
  writeFileSync(
    eaccesStateFile,
    JSON.stringify({ version: 1, globalDeliveries: [nowMs], clientDeliveries: {}, dedupe: {} }),
    { mode: 0o600 },
  );
  chmodSync(eaccesStateFile, 0o000);
  t.after(() => {
    try {
      chmodSync(eaccesStateFile, 0o600);
    } catch {}
  });
  const eaccesSrv = await fx.bootServer({
    nowFn: () => nowMs,
    handoffGuardStateFile: eaccesStateFile,
    handoffMaxPerClientPerHour: 2,
    handoffMaxGlobalPerHour: 5,
  });
  assert.equal(existsSync(eaccesStateFile), true, 'Valid unreadable file must NEVER be renamed on EACCES');
  assert.equal(
    readdirSync(fx.dir).some(f => f.startsWith('unreadable-valid-state.json.corrupt.')),
    false,
    'Valid unreadable file must not be backed up as .corrupt',
  );
  await eaccesSrv.gw.close();
  chmodSync(eaccesStateFile, 0o600);

  // 3. Corrupt stateFile inside a read-only directory (backup rename fails):
  //    preserves in-memory fallbackState and STILL enforces dedupe + rate limit without warning spam!
  const roDir = join(fx.dir, 'ro-state-dir');
  mkdirSync(roDir, { recursive: true, mode: 0o700 });
  const roStateFile = join(roDir, 'hermes-handoff-guard.json');
  writeFileSync(roStateFile, '{corrupt-in-readonly-dir', 'utf8');
  chmodSync(roDir, 0o500);
  t.after(() => {
    try {
      chmodSync(roDir, 0o700);
    } catch {}
  });

  const roSrv = await fx.bootServer({
    nowFn: () => nowMs,
    handoffGuardStateFile: roStateFile,
    handoffMaxPerClientPerHour: 2,
    handoffMaxGlobalPerHour: 5,
    handoffDedupeWindowMs: 1800_000,
  });
  const warningsAfterBoot = roSrv.warnings.length;
  assert.equal(warningsAfterBoot, 1, 'Startup in read-only corrupt dir should emit exactly 1 warning');

  const reqBeforeRo = fx.hermesMock.requests.length;
  const roFirst = await roSrv.callHandoff(
    fx.CLIENT_A_TOKEN,
    { subject: 'RO Fallback 1', message: 'First message in degraded mode' },
    1,
  );
  assert.notEqual(roFirst.isError, true);
  assert.equal(roFirst.structuredContent.ok, true);
  assert.equal(fx.hermesMock.requests.length, reqBeforeRo + 1);

  // Duplicate in degraded read-only mode MUST still be deduplicated!
  nowMs += 1000;
  const roDup = await roSrv.callHandoff(
    fx.CLIENT_A_TOKEN,
    { subject: 'RO Fallback 1', message: 'First message in degraded mode' },
    2,
  );
  assert.notEqual(roDup.isError, true);
  assert.equal(roDup.structuredContent.deduplicated, true);
  assert.equal(fx.hermesMock.requests.length, reqBeforeRo + 1, 'Degraded mode must preserve dedupe');

  // Second distinct delivery succeeds (hits cap 2/2)
  nowMs += 1000;
  const roSecond = await roSrv.callHandoff(
    fx.CLIENT_A_TOKEN,
    { subject: 'RO Fallback 2', message: 'Second message in degraded mode' },
    3,
  );
  assert.notEqual(roSecond.isError, true);
  assert.equal(roSecond.structuredContent.ok, true);
  assert.equal(fx.hermesMock.requests.length, reqBeforeRo + 2);

  // Third distinct delivery MUST hit 429 (never fails open!)
  nowMs += 1000;
  const roRateLimited = await roSrv.callHandoff(
    fx.CLIENT_A_TOKEN,
    { subject: 'RO Fallback 3', message: 'Must hit 429 in degraded mode' },
    4,
  );
  assert.equal(roRateLimited.isError, true);
  assert.equal(roRateLimited.structuredContent.status, 429);
  assert.equal(fx.hermesMock.requests.length, reqBeforeRo + 2, 'Degraded mode must enforce 429');
  assert.ok(
    roSrv.warnings.length <= 2,
    `Degraded warnings must be rate-limited (expected <=2, got ${roSrv.warnings.length})`,
  );
  await roSrv.gw.close();
  chmodSync(roDir, 0o700);

  // 4. Network/rejected error on Hermes webhook (pooledHttpRequest throws) does NOT consume rate limit or poison dedupe
  const deadServer = createServer((_req, res) => res.end());
  await new Promise(resolveListen => deadServer.listen(0, '127.0.0.1', resolveListen));
  const deadPort = deadServer.address().port;
  await new Promise(resolveClose => deadServer.close(resolveClose));

  const netErrSecretsFile = join(fx.dir, 'hermes-webhook-dead.json');
  const netErrStateFile = join(fx.dir, 'state', 'net-err-guard.json');
  writeFileSync(
    netErrSecretsFile,
    JSON.stringify({
      routes: {
        'dots-handoff': {
          url: `http://127.0.0.1:${deadPort}/hooks/dots-handoff`,
          secret: 'dead_port_webhook_secret_001',
        },
      },
    }),
  );

  const netErrSrv = await fx.bootServer({
    nowFn: () => nowMs,
    hermesWebhookSecretsFile: netErrSecretsFile,
    handoffGuardStateFile: netErrStateFile,
    handoffMaxPerClientPerHour: 1,
    handoffMaxGlobalPerHour: 2,
  });

  const rawNetErrRes = await fetch(netErrSrv.info.mcpUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: `Bearer ${fx.CLIENT_A_TOKEN}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 99,
      method: 'tools/call',
      params: {
        name: 'mdn_handoff_to_hermes_pa',
        arguments: { subject: 'Network Failure Retry', message: 'Must not consume budget or dedupe' },
      },
    }),
  });
  assert.equal(rawNetErrRes.status, 200);
  const netErrBody = await rawNetErrRes.json();
  assert.ok(netErrBody.error, 'Network failure should return JSON-RPC error');
  assert.equal(existsSync(netErrStateFile), false, 'Thrown webhook error must not persist guard state');
  await netErrSrv.gw.close();

  // Retry exact same payload against live webhook with maxPerClientPerHour=1 -> must deliver cleanly (not deduped, not 429)
  const retryLiveSrv = await fx.bootServer({
    nowFn: () => nowMs,
    handoffGuardStateFile: netErrStateFile,
    handoffMaxPerClientPerHour: 1,
    handoffMaxGlobalPerHour: 2,
  });
  const reqBeforeRetry = fx.hermesMock.requests.length;
  const retryLiveRes = await retryLiveSrv.callHandoff(
    fx.CLIENT_A_TOKEN,
    { subject: 'Network Failure Retry', message: 'Must not consume budget or dedupe' },
    100,
  );
  assert.notEqual(retryLiveRes.isError, true);
  assert.equal(retryLiveRes.structuredContent.ok, true);
  assert.equal(retryLiveRes.structuredContent.deduplicated, undefined);
  assert.equal(fx.hermesMock.requests.length, reqBeforeRetry + 1);
  await retryLiveSrv.gw.close();

  // 5. Prototype-key clientIds ("constructor", "toString", "__proto__") never collide or throw
  const protoTokensFile = join(fx.dir, 'proto-tokens.json');
  const protoStateFile = join(fx.dir, 'state', 'proto-guard.json');
  const CTOR_TOKEN = 'mdn_mcp_proto_ctor_11111111111111111111';
  const TOSTRING_TOKEN = 'mdn_mcp_proto_tostr_222222222222222222';
  const PROTO_TOKEN = 'mdn_mcp_proto_dunder_33333333333333333';
  writeFileSync(
    protoTokensFile,
    JSON.stringify({
      tokens: {
        ctor_alias: {
          token: CTOR_TOKEN,
          clientId: 'constructor',
          role: 'reviewer',
          ontologies: ['company'],
        },
        tostring_alias: {
          token: TOSTRING_TOKEN,
          clientId: 'toString',
          role: 'reviewer',
          ontologies: ['company'],
        },
        proto_alias: {
          token: PROTO_TOKEN,
          clientId: '__proto__',
          role: 'reviewer',
          ontologies: ['company'],
        },
      },
    }),
  );

  const protoSrv1 = await fx.bootServer({
    nowFn: () => nowMs,
    tokensFile: protoTokensFile,
    handoffGuardStateFile: protoStateFile,
    handoffMaxPerClientPerHour: 1,
    handoffMaxGlobalPerHour: 10,
  });

  for (const [tok, label] of [
    [CTOR_TOKEN, 'constructor'],
    [TOSTRING_TOKEN, 'toString'],
    [PROTO_TOKEN, '__proto__'],
  ]) {
    const ok = await protoSrv1.callHandoff(
      tok,
      { subject: `Proto ${label} 1`, message: `Safe delivery for ${label}` },
      1,
    );
    assert.notEqual(ok.isError, true, `clientId=${label} first call must succeed`);
    assert.equal(ok.structuredContent.ok, true);

    const dup = await protoSrv1.callHandoff(
      tok,
      { subject: `Proto ${label} 1`, message: `Safe delivery for ${label}` },
      2,
    );
    assert.equal(dup.structuredContent.deduplicated, true, `clientId=${label} duplicate must dedupe`);

    const limited = await protoSrv1.callHandoff(
      tok,
      { subject: `Proto ${label} 2`, message: `Second distinct call for ${label}` },
      3,
    );
    assert.equal(limited.isError, true, `clientId=${label} over cap must 429`);
    assert.equal(limited.structuredContent.status, 429);
  }
  await protoSrv1.gw.close();

  // Verify persisted prototype-key state reloads cleanly after restart
  const protoSrv2 = await fx.bootServer({
    nowFn: () => nowMs,
    tokensFile: protoTokensFile,
    handoffGuardStateFile: protoStateFile,
    handoffMaxPerClientPerHour: 1,
    handoffMaxGlobalPerHour: 10,
  });
  t.after(() => protoSrv2.gw.close());

  const ctorAfterRestart = await protoSrv2.callHandoff(
    CTOR_TOKEN,
    { subject: 'Proto constructor after restart', message: 'Still rate limited' },
    4,
  );
  assert.equal(ctorAfterRestart.isError, true);
  assert.equal(ctorAfterRestart.structuredContent.status, 429);
});
