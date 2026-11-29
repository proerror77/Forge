import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ALL_SECURITY_GROUPS,
  configureNativeFoundrySecurity,
  createDbPolicyReader,
  createPolicyMiddleware,
  propertySecurityGrants,
} from '../deploy/resident-host.mjs';
import {
  ContractPinMismatchError,
  ScopeBoundaryError,
  createScopedOntologyClient,
  generateScopedTypeBindings,
} from './scoped-osdk.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const engineDirectory = process.argv[2];
const mdnFoundryDirectory = resolve(process.argv[3] ?? join(scriptDir, '..'));
if (!engineDirectory) {
  throw new Error('用法: node mdn-foundry/pa/verify-pa-mcp.mjs <Foundry dist/engine> [mdn-foundry目录]');
}

const fromEngine = path => import(pathToFileURL(resolve(engineDirectory, path)).href);
const engineRequire = createRequire(resolve(engineDirectory, 'apps/gateway/host.js'));
const importEngineDep = async name => import(pathToFileURL(engineRequire.resolve(name)).href);

const [
  { loadInstallation },
  { Database },
  { Metadata },
  { Access, businessGrants, resource, setGrants },
  { createHostApp },
  { readConfig },
  expressModule,
  mcpClientModule,
  pgModule,
] = await Promise.all([
  fromEngine('packages/runtime/installation.js'),
  fromEngine('packages/runtime/database.js'),
  fromEngine('packages/runtime/metadata.js'),
  fromEngine('packages/runtime/access.js'),
  fromEngine('apps/gateway/host.js'),
  fromEngine('packages/core/config.js'),
  importEngineDep('express'),
  importEngineDep('@modelcontextprotocol/client'),
  importEngineDep('pg'),
]);

const express = expressModule.default;
const { Client: McpClient, StreamableHTTPClientTransport } = mcpClientModule;
const pg = pgModule.default;

const matrix = JSON.parse(await readFile(join(scriptDir, 'mcp-permissions-matrix.json'), 'utf8'));

async function ensurePostgres() {
  let url = process.env.MDN_TEST_DATABASE_URL;
  let containerId = null;
  if (!url) {
    containerId = 'mdn-pa-verify-' + randomUUID().slice(0, 12);
    execFileSync('docker', [
      'run', '--detach', '--rm', '--name', containerId,
      '--publish', '127.0.0.1::5432',
      '--env', 'POSTGRES_PASSWORD=synthetic-only',
      'postgres:17',
    ], { stdio: 'ignore' });
    const portMapping = execFileSync('docker', ['port', containerId, '5432/tcp'], { encoding: 'utf8' }).trim().split('\n')[0];
    url = `postgres://postgres:synthetic-only@${portMapping}/postgres`;
  }
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'postgres:' || endpoint.hostname !== '127.0.0.1' || endpoint.password !== 'synthetic-only') {
    throw new Error('验证仅允许使用回环地址 127.0.0.1 且口令为 synthetic-only 的临时 PostgreSQL 17');
  }
  const deadline = Date.now() + 60_000;
  for (;;) {
    const probe = new pg.Client({ connectionString: url, connectionTimeoutMillis: 1000 });
    probe.on('error', () => {});
    try {
      await probe.connect();
      await probe.end();
      break;
    } catch (error) {
      await probe.end().catch(() => {});
      if (Date.now() >= deadline) throw error;
      await delay(150);
    }
  }
  return { url, containerId };
}

function parseMcpToolResult(res) {
  const first = res.content?.[0];
  if (res.isError) {
    return {
      isError: true,
      status: res.structuredContent?.status ?? null,
      text: first?.type === 'text' ? first.text : JSON.stringify(res),
      structuredContent: res.structuredContent ?? null,
    };
  }
  assert.equal(first?.type, 'text', JSON.stringify(res));
  return { isError: false, status: 200, data: JSON.parse(first.text) };
}

const fixture = await mkdtemp(join(tmpdir(), 'mdn-pa-mcp-verify-'));
let db;
let gatewayServer;
let nativeServer;
let containerId;
const mcpClients = [];
const verifiedCases = [];

try {
  const pgInfo = await ensurePostgres();
  const databaseUrl = pgInfo.url;
  containerId = pgInfo.containerId;

  const manifest = execFileSync(process.execPath, [
    join(mdnFoundryDirectory, 'package-installation.mjs'),
    engineDirectory,
    fixture,
  ], { encoding: 'utf8' }).trim();
  const installation = await loadInstallation(manifest);
  const { model } = installation;
  const ontologyId = model.document.id;
  const ontologyVersion = model.document.version;
  assert.equal(ontologyId, 'MDNCompany');
  assert.equal(ontologyVersion, '0.3.0');

  db = new Database(databaseUrl, 'eigos_pa_' + randomUUID().replaceAll('-', ''), installation.runtimeId('mdn-pa-mcp-verify'));
  await db.initialize();

  const publisher = { owner: 'fixture-publisher', scopes: [] };
  await setGrants(db, publisher.owner, [{ resource: ontologyId, permission: 'manage_definition' }]);
  const capabilities = installation.assemble(db);
  const metadata = new Metadata(db, ontologyId);
  const published = await metadata.publish(model.document, capabilities, await Access.load(db, publisher));

  const companyOwner = 'mdn-company-owner';
  const reviewerOwner = 'mdn-operator-reviewer';
  const nativeRestrictedOwner = 'mdn-native-restricted';

  // 1. Grants for companyOwner (shared ledger) + reviewerOwner (distinct HITL reviewer)
  await setGrants(db, companyOwner, [
    ...businessGrants(model),
    ...propertySecurityGrants(ontologyId),
  ]);

  await setGrants(db, reviewerOwner, [
    { resource: ontologyId, permission: 'view_definition' },
    ...model.resolvedDocument.objectTypes.map(t => ({
      resource: resource(ontologyId, 'object', t.apiName),
      permission: 'view_objects',
    })),
    ...propertySecurityGrants(ontologyId),
    ...model.resolvedDocument.functionTypes
      .filter(fn => !fn.edits)
      .map(fn => ({
        resource: resource(ontologyId, 'function', fn.apiName),
        permission: 'execute_function',
      })),
    ...['ApproveScenarioReview', 'ApproveAndMergeScenarioReview', 'RejectScenarioReview'].map(name => ({
      resource: resource(ontologyId, 'action', name),
      permission: 'apply_action',
    })),
  ]);

  // Initially give nativeRestrictedOwner full grants/groups ONLY to seed its own isolated partition,
  // then we will strip RecordAcceptance, view_property, executive_only & client_confidential to test pure Foundry SQL enforcement!
  await setGrants(db, nativeRestrictedOwner, [
    ...businessGrants(model),
    ...propertySecurityGrants(ontologyId),
  ]);

  // Provision REAL Foundry v0.3.0 native object_policies, property_security & security_memberships
  await configureNativeFoundrySecurity(db, ontologyId, {
    memberships: [
      { subject: companyOwner, groups: [...ALL_SECURITY_GROUPS] },
      { subject: reviewerOwner, groups: [...ALL_SECURITY_GROUPS] },
      { subject: nativeRestrictedOwner, groups: [...ALL_SECURITY_GROUPS] },
    ],
  });

  const readOnlyScopes = matrix.profiles.pa_readonly.oauthScopes;
  const curatorScopes = matrix.profiles.pa_curator.oauthScopes;
  const reviewerScopes = matrix.profiles.operator_reviewer.oauthScopes;
  const operatorScopes = matrix.profiles.operator.oauthScopes;

  const principals = new Map([
    ['token-operator', { owner: companyOwner, scopes: operatorScopes, clientId: 'sonic-operator' }],
    ['token-reviewer', { owner: reviewerOwner, scopes: reviewerScopes, clientId: 'sonic-operator-reviewer' }],
    ['token-dots', { owner: companyOwner, scopes: readOnlyScopes, clientId: 'pa-dots-readonly' }],
    ['token-grok', { owner: companyOwner, scopes: readOnlyScopes, clientId: 'pa-grok-readonly' }],
    ['token-hermes', { owner: companyOwner, scopes: readOnlyScopes, clientId: 'pa-hermes-readonly' }],
    ['token-sales', { owner: companyOwner, scopes: readOnlyScopes, clientId: 'pa-sales-readonly' }],
    ['token-delivery', { owner: companyOwner, scopes: readOnlyScopes, clientId: 'pa-delivery-readonly' }],
    ['token-executive', { owner: companyOwner, scopes: readOnlyScopes, clientId: 'pa-executive-readonly' }],
    ['token-curator', { owner: companyOwner, scopes: curatorScopes, clientId: 'pa-curator-internal' }],
    ['token-unregistered', { owner: companyOwner, scopes: operatorScopes, clientId: 'rogue-unregistered-client' }],
    ['token-native-restricted', { owner: nativeRestrictedOwner, scopes: curatorScopes, clientId: 'native-restricted-subject' }],
  ]);
  const verifyToken = async token => {
    const p = principals.get(token);
    if (!p) throw new Error('Invalid access token');
    return p;
  };

  const config = readConfig({
    DATABASE_URL: databaseUrl,
    EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: 'unused-pa-verify-token-'.repeat(2),
    PUBLIC_URL: 'http://127.0.0.1',
  });

  // Server A: Full Gateway with REAL resident-host.mjs Fail-Closed Policy Middleware
  const gatewayHost = createHostApp(config, db, capabilities, ontologyId, verifyToken);
  const dbReader = createDbPolicyReader(db, gatewayHost.metadata, ontologyId);
  const outerApp = express();
  outerApp.use(express.json({ limit: '2mb' }));
  outerApp.use(createPolicyMiddleware(verifyToken, matrix, ontologyId, ontologyVersion, { dbReader, model }));
  outerApp.use(gatewayHost.app);

  gatewayServer = outerApp.listen(0, '127.0.0.1');
  await once(gatewayServer, 'listening');
  const baseUrl = `http://127.0.0.1:${gatewayServer.address().port}`;

  // Server B: Pure Foundry v0.3.0 Host WITHOUT Layer 3 middleware (proves native Layer 2 PG policies/grants)
  const nativeHost = createHostApp(config, db, capabilities, ontologyId, verifyToken);
  nativeServer = nativeHost.app.listen(0, '127.0.0.1');
  await once(nativeServer, 'listening');
  const nativeBaseUrl = `http://127.0.0.1:${nativeServer.address().port}`;

  async function httpCall(path, body, token = 'token-operator', url = baseUrl) {
    const response = await fetch(url + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: 'Bearer ' + token,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: response.status, data };
  }

  async function connectMcp(name, token, url = baseUrl) {
    const client = new McpClient({ name, version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL('/mcp', url), {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
    });
    await client.connect(transport);
    mcpClients.push(client);
    return {
      name,
      async call(toolName, args = {}) {
        const raw = await client.callTool({ name: toolName, arguments: args });
        return parseMcpToolResult(raw);
      },
      async listTools() {
        const res = await client.listTools();
        return res.tools.map(t => t.name);
      },
    };
  }

  const [
    mcpOperator,
    mcpReviewer,
    mcpDots,
    mcpGrok,
    mcpHermes,
    mcpSales,
    mcpDelivery,
    mcpExecutive,
    mcpCurator,
    mcpNativeRestricted,
  ] = await Promise.all([
    connectMcp('sonic-operator', 'token-operator'),
    connectMcp('sonic-operator-reviewer', 'token-reviewer'),
    connectMcp('pa-dots-readonly', 'token-dots'),
    connectMcp('pa-grok-readonly', 'token-grok'),
    connectMcp('pa-hermes-readonly', 'token-hermes'),
    connectMcp('pa-sales-readonly', 'token-sales'),
    connectMcp('pa-delivery-readonly', 'token-delivery'),
    connectMcp('pa-executive-readonly', 'token-executive'),
    connectMcp('pa-curator-internal', 'token-curator'),
    connectMcp('native-restricted-subject', 'token-native-restricted', nativeBaseUrl),
  ]);

  // =========================================================================
  // 0. Health, Identity, P0 Fail-Closed Unregistered ClientId & MCP Surface
  // =========================================================================
  const health = await httpCall('/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.ontologyRelease, published.release);
  assert.equal(health.data.definitionDigest, model.digest);

  const dotsIdentity = await httpCall('/identity', undefined, 'token-dots');
  assert.equal(dotsIdentity.status, 200);
  assert.deepEqual(dotsIdentity.data, { owner: companyOwner, scopes: ['ontology:read'], clientId: 'pa-dots-readonly' });

  // P0 FAIL-CLOSED: Authenticated token whose clientId is NOT in mcp-permissions-matrix.json MUST get 403!
  const unregisteredQuery = await httpCall('/ontology/query', { query: { type: 'Project' } }, 'token-unregistered');
  assert.equal(unregisteredQuery.status, 403, `Unregistered clientId query MUST be 403: ${JSON.stringify(unregisteredQuery)}`);
  assert.equal(unregisteredQuery.data?.policyRole, 'unregistered');

  const unregisteredAction = await httpCall('/ontology/actions', {
    action: 'RegisterOrganization',
    requestId: 'rogue-org-1',
    input: { id: 'org-rogue', name: 'Rogue', orgRole: 'client' },
  }, 'token-unregistered');
  assert.equal(unregisteredAction.status, 403, `Unregistered clientId action MUST be 403: ${JSON.stringify(unregisteredAction)}`);

  const unregisteredFn = await httpCall('/ontology/functions', {
    function: 'GetExecutiveOverview',
    input: {},
  }, 'token-unregistered');
  assert.equal(unregisteredFn.status, 403, `Unregistered clientId function MUST be 403: ${JSON.stringify(unregisteredFn)}`);

  const unregisteredMcp = await httpCall('/mcp', {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'query_ontology', arguments: { query: { type: 'Project' } } },
  }, 'token-unregistered');
  assert.equal(unregisteredMcp.status, 403, `Unregistered clientId MCP MUST be 403: ${JSON.stringify(unregisteredMcp)}`);
  verifiedCases.push('p0-fail-closed-unregistered-client-id-403-http-and-mcp');

  // MCP tools/list surface checks (filtered per role!)
  const dotsTools = await mcpDots.listTools();
  assert(dotsTools.includes('query_ontology'));
  assert(dotsTools.includes('describe_ontology'));
  assert(!dotsTools.includes('execute_ontology'), 'Restricted shared-owner PA must not expose execute_ontology');
  assert(!dotsTools.includes('execute_ontology_action'));
  assert(!dotsTools.includes('apply_ontology_action'));
  assert(!dotsTools.includes('ontology_edit_history'));

  const operatorTools = await mcpOperator.listTools();
  assert(operatorTools.includes('execute_ontology'));
  assert(operatorTools.includes('execute_ontology_action'));
  assert(operatorTools.includes('apply_ontology_action'));
  assert(operatorTools.includes('ontology_edit_history'));

  // Calling execute_ontology directly from restricted shared-owner PA MUST be 403
  const dotsCodeDeny = await mcpDots.call('execute_ontology', {
    code: 'async ({ query }) => query({ type: "ProjectSummary" })',
  });
  assert.equal(dotsCodeDeny.isError, true);
  assert.equal(dotsCodeDeny.status, 403, `pa_readonly execute_ontology must be 403: ${JSON.stringify(dotsCodeDeny)}`);
  verifiedCases.push('p0-shared-owner-code-mode-bypass-blocked-403');

  // =========================================================================
  // 1. Seed Rich MDNCompany 0.3.0 Synthetic Graph as Operator
  // =========================================================================
  const source = (kind, version) => ({
    sourceRef: `synthetic:${kind}/pa-verify`,
    sourceVersion: version,
    occurredAt: '2026-11-28T08:00:00Z',
  });

  const orgRes = await mcpOperator.call('apply_ontology_action', {
    action: 'RegisterOrganization',
    requestId: 'op-reg-org',
    input: {
      id: 'org-pa-client',
      name: '示例委托方集团',
      orgRole: 'client',
      customerStatus: 'negotiation',
      industry: '金融科技',
    },
  });
  assert.equal(orgRes.status, 200, JSON.stringify(orgRes));
  const orgRef = orgRes.data;

  const sonicRes = await mcpOperator.call('apply_ontology_action', {
    action: 'RegisterPerson',
    requestId: 'op-reg-person-sonic',
    input: {
      id: 'person-sonic',
      name: 'Sonic',
      roleTitle: 'Operator',
      contactValidity: 'reachable',
      channelRef: 'internal:sonic-direct-channel',
    },
  });
  assert.equal(sonicRes.status, 200, JSON.stringify(sonicRes));
  const sonicRef = sonicRes.data;

  const contactRes = await mcpOperator.call('apply_ontology_action', {
    action: 'RegisterPerson',
    requestId: 'op-reg-person-contact',
    input: {
      id: 'person-pa-contact',
      name: '客户对接人 A',
      organization: orgRef,
      roleTitle: 'VP Engineering',
      contactValidity: 'reachable',
      channelRef: 'feishu:redacted-test-channel-01',
    },
  });
  assert.equal(contactRes.status, 200, JSON.stringify(contactRes));
  const contactRef = contactRes.data;

  const oppRes = await mcpOperator.call('apply_ontology_action', {
    action: 'RecordOpportunity',
    requestId: 'op-rec-opp',
    input: {
      id: 'opp-pa-deal',
      name: 'PA 安全治理合作商机',
      stage: 'proposal',
      primaryOwner: 'Sonic',
      organization: orgRef,
      primaryContact: contactRef,
      ownerPerson: sonicRef,
      opportunityType: 'sales',
      amount: 120000,
      currency: 'USD',
      pricingStatus: 'quoted',
      winRate: 60,
      nextAction: '发送架构评审纪要',
      nextActionDue: '2026-12-05',
    },
  });
  assert.equal(oppRes.status, 200, JSON.stringify(oppRes));
  const oppRef = oppRes.data;

  const projectRes = await mcpOperator.call('apply_ontology_action', {
    action: 'RegisterProject',
    requestId: 'op-register-project',
    input: {
      id: 'proj-pa-internal',
      name: 'PA 多入口受控接入试点项目',
      kind: 'client_delivery',
      objective: '验证 Dots / Grok / Hermes 共享事实底座与服务端权限硬边界',
      businessOwner: '示例委托方集团',
      primaryOwner: 'Sonic',
      dataScope: 'company_internal',
      clientOrganization: orgRef,
      originOpportunity: oppRef,
      primaryOwnerPerson: sonicRef,
    },
  });
  assert.equal(projectRes.status, 200, JSON.stringify(projectRes));
  const projectRef = projectRes.data;

  const confidentialProjRes = await mcpOperator.call('apply_ontology_action', {
    action: 'RegisterProject',
    requestId: 'op-register-confidential-project',
    input: {
      id: 'proj-pa-confidential',
      name: '客户机密交付项目（client_confidential）',
      kind: 'client_delivery',
      objective: '验证 client_confidential 项目行级访问隔离',
      businessOwner: '示例委托方集团',
      primaryOwner: 'Sonic',
      dataScope: 'client_confidential',
      clientOrganization: orgRef,
      primaryOwnerPerson: sonicRef,
    },
  });
  assert.equal(confidentialProjRes.status, 200, JSON.stringify(confidentialProjRes));
  const confidentialProjRef = confidentialProjRes.data;

  const commitmentRes = await mcpOperator.call('apply_ontology_action', {
    action: 'RecordCommitment',
    requestId: 'op-record-commitment',
    input: {
      project: projectRef,
      id: 'comm-pa-verify',
      name: '交付多入口一致性与权限硬边界验证套件',
      recipient: '示例委托方集团',
      primaryOwner: 'Sonic',
      ownerPerson: sonicRef,
      dueCondition: 'PA 接入评审通过',
      criterion: '三入口读回一致且越权写操作全部 403',
      scopeEvidence: source('scope', 'sow-v1'),
    },
  });
  assert.equal(commitmentRes.status, 200, JSON.stringify(commitmentRes));
  const commitmentRef = commitmentRes.data;

  const initialCommit = (await mcpOperator.call('query_ontology', {
    query: { type: 'Commitment', where: { id: commitmentRef.id } },
  })).data.items[0];
  const v1Res = await mcpOperator.call('apply_ontology_action', {
    action: 'SubmitDeliverable',
    requestId: 'op-submit-v1',
    input: {
      commitment: commitmentRef,
      expectedRevision: initialCommit.revision,
      version: 'v1',
      name: '验证包 v1',
      artifactRef: 'synthetic:artifact/v1',
      verification: source('internal-verification', 'v1-check'),
    },
  });
  assert.equal(v1Res.status, 200, JSON.stringify(v1Res));
  const v1Ref = v1Res.data;

  // CommercialMilestone with sensitive amount / invoiceRef / paymentEvidenceRef
  const msRes = await mcpOperator.call('apply_ontology_action', {
    action: 'RecordCommercialMilestone',
    requestId: 'op-rec-ms-1',
    input: {
      project: projectRef,
      id: 'ms-pa-stage1',
      name: '第一期商业结算节点',
      contractRef: 'synthetic:sow/stage-1',
      triggerCondition: '签约后首付',
      amount: 50000,
      currency: 'USD',
      requiresAcceptedCommitment: false,
    },
  });
  assert.equal(msRes.status, 200, JSON.stringify(msRes));
  const msRef = msRes.data;

  let msObj = (await mcpOperator.call('ontology_read_object', { object: msRef })).data;
  assert.equal(
    (await mcpOperator.call('apply_ontology_action', {
      action: 'AdvanceCommercialMilestone',
      requestId: 'op-ms-trigger',
      input: { milestone: msRef, expectedRevision: msObj.revision, status: 'trigger_met' },
    })).status,
    200,
  );
  msObj = (await mcpOperator.call('ontology_read_object', { object: msRef })).data;
  assert.equal(
    (await mcpOperator.call('apply_ontology_action', {
      action: 'AdvanceCommercialMilestone',
      requestId: 'op-ms-invoiced',
      input: { milestone: msRef, expectedRevision: msObj.revision, status: 'invoiced', invoiceRef: 'INV-2026-SECRET-001' },
    })).status,
    200,
  );
  msObj = (await mcpOperator.call('ontology_read_object', { object: msRef })).data;
  assert.equal(
    (await mcpOperator.call('apply_ontology_action', {
      action: 'AdvanceCommercialMilestone',
      requestId: 'op-ms-paid',
      input: {
        milestone: msRef,
        expectedRevision: msObj.revision,
        status: 'paid',
        paymentEvidenceRef: 'BANK-WIRE-SECRET-999',
        paymentReceipt: source('billing-receipt', 'wire-999'),
      },
    })).status,
    200,
  );

  // Two ProjectSummaries: one company_internal, one executive_only
  const internalSummaryRes = await mcpOperator.call('apply_ontology_action', {
    action: 'PublishProjectSummary',
    requestId: 'op-pub-sum-internal',
    input: {
      id: 'ps-pa-internal',
      project: projectRef,
      sourceInstallation: 'inst-pa-verify',
      sourceOntology: 'ProjectSubOntology',
      sourceObjectId: 'proj-pa-internal',
      summaryVersion: 'v1',
      name: '项目常规内部进展摘要',
      occurredAt: '2026-11-28T09:00:00Z',
      disclosureLevel: 'company_internal',
      evidenceRef: 'synthetic:summary/internal-v1',
      summaryKind: 'status_snapshot',
      summaryText: '公司内部常规可见摘要',
    },
  });
  assert.equal(internalSummaryRes.status, 200, JSON.stringify(internalSummaryRes));
  const internalSummaryRef = internalSummaryRes.data;

  const execSummaryRes = await mcpOperator.call('apply_ontology_action', {
    action: 'PublishProjectSummary',
    requestId: 'op-pub-sum-exec',
    input: {
      id: 'ps-pa-executive-secret',
      project: projectRef,
      sourceInstallation: 'inst-pa-verify',
      sourceOntology: 'ProjectSubOntology',
      sourceObjectId: 'proj-pa-internal',
      summaryVersion: 'v1-exec',
      name: '仅高管可见机密摘要',
      occurredAt: '2026-11-28T09:05:00Z',
      disclosureLevel: 'executive_only',
      evidenceRef: 'synthetic:summary/exec-v1',
      summaryKind: 'risk',
      summaryText: 'TOP_SECRET_EXECUTIVE_ONLY_BOARD_NOTE',
    },
  });
  assert.equal(execSummaryRes.status, 200, JSON.stringify(execSummaryRes));
  const execSummaryRef = execSummaryRes.data;

  // =========================================================================
  // 2. Real Row-Level & Property-Level Security (Shared-Owner Gateway Layer 3)
  // =========================================================================
  // 2A. Operator sees ALL rows & ALL sensitive properties unredacted
  const opSummaries = await httpCall('/ontology/query', { query: { type: 'ProjectSummary' } }, 'token-operator');
  assert.equal(opSummaries.status, 200);
  assert.equal(opSummaries.data.items.length, 2, 'Operator should see both internal & executive_only summaries');

  const opOverview = await httpCall('/ontology/functions', {
    function: 'GetExecutiveOverview',
    input: { referenceTime: '2026-11-28T10:00:00Z', includeExecutiveOnly: true },
  }, 'token-operator');
  assert.equal(opOverview.status, 200, JSON.stringify(opOverview));
  assert.equal(opOverview.data.disclosureContext, 'executive_only_included');
  assert.equal(opOverview.data.activeProjectSummariesCount, 2);

  const opMs = await httpCall('/ontology/services/read_object', { object: msRef }, 'token-operator');
  assert.equal(opMs.status, 200);
  assert.equal(opMs.data.properties.amount, 50000);
  assert.equal(opMs.data.properties.invoiceRef, 'INV-2026-SECRET-001');
  assert.equal(opMs.data.properties.paymentEvidenceRef, 'BANK-WIRE-SECRET-999');

  const opContact = await httpCall('/ontology/services/read_object', { object: contactRef }, 'token-operator');
  assert.equal(opContact.status, 200);
  assert.equal(opContact.data.properties.channelRef, 'feishu:redacted-test-channel-01');

  // 2B. ALL non-operator PAs MUST NEVER see executive_only ProjectSummary across HTTP & MCP
  for (const [label, token, mcpClient] of [
    ['pa_readonly(dots)', 'token-dots', mcpDots],
    ['pa_sales_readonly', 'token-sales', mcpSales],
    ['pa_delivery_readonly', 'token-delivery', mcpDelivery],
    ['pa_executive_readonly', 'token-executive', mcpExecutive],
    ['pa_curator', 'token-curator', mcpCurator],
  ]) {
    // HTTP /ontology/query
    const qRes = await httpCall('/ontology/query', { query: { type: 'ProjectSummary' } }, token);
    assert.equal(qRes.status, 200, `${label} query ProjectSummary failed: ${JSON.stringify(qRes)}`);
    assert.deepEqual(qRes.data.items.map(i => i.ref.id), ['ps-pa-internal'], `${label} leaked executive_only via HTTP query`);

    // MCP query_ontology (including projected select omitting disclosureLevel!)
    const mcpQ = await mcpClient.call('query_ontology', {
      query: { type: 'ProjectSummary', select: ['name', 'summaryText'] },
    });
    assert.equal(mcpQ.status, 200, `${label} MCP query ProjectSummary failed: ${JSON.stringify(mcpQ)}`);
    assert.deepEqual(mcpQ.data.items.map(i => i.ref.id), ['ps-pa-internal'], `${label} leaked executive_only via projected MCP query`);

    // HTTP read_object on executive_only -> 403
    const readExecHttp = await httpCall('/ontology/services/read_object', { object: execSummaryRef }, token);
    assert.equal(readExecHttp.status, 403, `${label} HTTP read_object executive_only must be 403: ${JSON.stringify(readExecHttp)}`);

    // MCP ontology_read_object on executive_only -> 403
    const readExecMcp = await mcpClient.call('ontology_read_object', { object: execSummaryRef });
    assert.equal(readExecMcp.isError, true);
    assert.equal(readExecMcp.status, 403, `${label} MCP read_object executive_only must be 403: ${JSON.stringify(readExecMcp)}`);

    // HTTP & MCP follow_links from Project -> summaries must omit executive_only
    const followHttp = await httpCall('/ontology/services/follow_links', { object: projectRef, link: 'summaries' }, token);
    assert.equal(followHttp.status, 200, `${label} follow_links failed: ${JSON.stringify(followHttp)}`);
    assert.deepEqual(followHttp.data.map(i => i.ref.id), ['ps-pa-internal'], `${label} leaked executive_only via follow_links`);

    const followMcp = await mcpClient.call('ontology_follow_links', { object: projectRef, link: 'summaries' });
    assert.equal(followMcp.status, 200);
    assert.deepEqual(followMcp.data.map(i => i.ref.id), ['ps-pa-internal'], `${label} leaked executive_only via MCP follow_links`);

    // Person.channelRef MUST be redacted to null across HTTP & MCP
    const personHttp = await httpCall('/ontology/services/read_object', { object: contactRef }, token);
    assert.equal(personHttp.status, 200, `${label} read Person failed: ${JSON.stringify(personHttp)}`);
    assert.equal(personHttp.data.properties.channelRef, null, `${label} leaked Person.channelRef via HTTP`);

    const personMcp = await mcpClient.call('ontology_read_object', { object: contactRef });
    assert.equal(personMcp.status, 200);
    assert.equal(personMcp.data.properties.channelRef, null, `${label} leaked Person.channelRef via MCP`);
  }

  // GetExecutiveOverview for non-operator PAs (pa_readonly, pa_executive_readonly, pa_curator) excludes executive_only & denies elevation
  for (const [label, token, mcpClient] of [
    ['pa_readonly(dots)', 'token-dots', mcpDots],
    ['pa_executive_readonly', 'token-executive', mcpExecutive],
    ['pa_curator', 'token-curator', mcpCurator],
  ]) {
    const ov = await httpCall('/ontology/functions', {
      function: 'GetExecutiveOverview',
      input: { referenceTime: '2026-11-28T10:00:00Z' },
    }, token);
    assert.equal(ov.status, 200, `${label} GetExecutiveOverview failed: ${JSON.stringify(ov)}`);
    assert.equal(ov.data.disclosureContext, 'standard');
    assert.equal(ov.data.activeProjectSummariesCount, 1, `${label} GetExecutiveOverview leaked executive_only count`);

    const ovElevateHttp = await httpCall('/ontology/functions', {
      function: 'GetExecutiveOverview',
      input: { referenceTime: '2026-11-28T10:00:00Z', includeExecutiveOnly: true },
    }, token);
    assert.equal(ovElevateHttp.status, 403, `${label} includeExecutiveOnly=true HTTP must be 403`);

    const ovElevateMcp = await mcpClient.call('evaluate_ontology', {
      function: 'GetExecutiveOverview',
      input: { referenceTime: '2026-11-28T10:00:00Z', includeExecutiveOnly: true },
    });
    assert.equal(ovElevateMcp.isError, true);
    assert.equal(ovElevateMcp.status, 403, `${label} includeExecutiveOnly=true MCP must be 403`);

    // CommercialMilestone sensitive properties redacted to null across HTTP & MCP
    const msHttp = await httpCall('/ontology/services/read_object', { object: msRef }, token);
    assert.equal(msHttp.status, 200, `${label} read CommercialMilestone failed`);
    assert.equal(msHttp.data.properties.amount, null, `${label} leaked CommercialMilestone.amount`);
    assert.equal(msHttp.data.properties.invoiceRef, null, `${label} leaked CommercialMilestone.invoiceRef`);
    assert.equal(msHttp.data.properties.paymentEvidenceRef, null, `${label} leaked CommercialMilestone.paymentEvidenceRef`);

    const msMcp = await mcpClient.call('query_ontology', { query: { type: 'CommercialMilestone' } });
    assert.equal(msMcp.status, 200);
    assert.equal(msMcp.data.items[0].properties.amount, null);
    assert.equal(msMcp.data.items[0].properties.invoiceRef, null);
    assert.equal(msMcp.data.items[0].properties.paymentEvidenceRef, null);
  }

  // Project.dataScope === 'client_confidential' enforcement:
  // Hidden from pa_readonly & pa_sales_readonly, visible to pa_delivery_readonly & operator!
  for (const [label, token] of [['pa_readonly', 'token-dots'], ['pa_sales_readonly', 'token-sales']]) {
    const projs = await httpCall('/ontology/query', { query: { type: 'Project' } }, token);
    assert.equal(projs.status, 200);
    assert.deepEqual(projs.data.items.map(i => i.ref.id), ['proj-pa-internal'], `${label} leaked client_confidential Project`);
    const readConf = await httpCall('/ontology/services/read_object', { object: confidentialProjRef }, token);
    assert.equal(readConf.status, 403, `${label} read_object client_confidential Project must be 403`);
  }
  const deliveryProjs = await httpCall('/ontology/query', { query: { type: 'Project' } }, 'token-delivery');
  assert.equal(deliveryProjs.status, 200);
  assert.equal(deliveryProjs.data.items.length, 2, 'pa_delivery_readonly should see delivery projects incl. client_confidential');

  // Interface query (`ProvenanceTracked`) from pa_sales_readonly must still drop disallowed concrete types & hidden rows!
  const salesIfaceQuery = await httpCall('/ontology/query', { query: { type: 'ProvenanceTracked' } }, 'token-sales');
  assert.equal(salesIfaceQuery.status, 200, JSON.stringify(salesIfaceQuery));
  const salesIfaceIds = new Set(salesIfaceQuery.data.items.map(i => `${i.ref.type}:${i.ref.id}`));
  assert(!salesIfaceIds.has('ProjectSummary:ps-pa-executive-secret'), 'Interface query leaked executive_only ProjectSummary');
  assert(!salesIfaceIds.has('Project:proj-pa-confidential'), 'Interface query leaked client_confidential Project');
  assert(!salesIfaceIds.has('CommercialMilestone:ms-pa-stage1'), 'Interface query leaked CommercialMilestone to pa_sales_readonly');
  assert(salesIfaceIds.has('Opportunity:opp-pa-deal'), 'Interface query should still return authorized Opportunity');

  // Redacted-property oracle prevention (filter & aggregate_set -> 403)
  const oracleFilter = await httpCall('/ontology/query', {
    query: { type: 'CommercialMilestone', filter: { op: 'gt', property: 'amount', value: 1000 } },
  }, 'token-dots');
  assert.equal(oracleFilter.status, 403, `Redacted property filter oracle must be 403: ${JSON.stringify(oracleFilter)}`);

  const oracleAgg = await httpCall('/ontology/services/aggregate_set', {
    set: { op: 'query', query: { type: 'CommercialMilestone' } },
    metrics: { total: { op: 'sum', property: 'amount' } },
  }, 'token-dots');
  assert.equal(oracleAgg.status, 403, `Redacted property aggregate_set oracle must be 403: ${JSON.stringify(oracleAgg)}`);

  const oraclePersonWhere = await httpCall('/ontology/query', {
    query: { type: 'Person', where: { channelRef: 'feishu:redacted-test-channel-01' } },
  }, 'token-sales');
  assert.equal(oraclePersonWhere.status, 403, `Redacted Person.channelRef where oracle must be 403`);

  // P0 Regression: aggregate_set MUST block traverse & Interface bypasses for redacted properties AND row-policy-protected types (HTTP & MCP)
  const traverseMilestoneAgg = {
    set: {
      op: 'traverse',
      set: { op: 'query', query: { type: 'Project' } },
      path: [{ link: 'commercialMilestones' }],
    },
    metrics: { leaked: { op: 'sum', property: 'amount' } },
  };
  const traversePeopleAgg = {
    set: {
      op: 'traverse',
      set: { op: 'query', query: { type: 'Organization' } },
      path: [{ link: 'people' }],
    },
    groupBy: ['channelRef'],
    metrics: { total: { op: 'count' } },
  };
  const traverseSummariesAgg = {
    set: {
      op: 'traverse',
      set: { op: 'query', query: { type: 'Project' } },
      path: [{ link: 'summaries' }],
    },
    metrics: { total: { op: 'count' } },
  };
  const interfaceAgg = {
    set: { op: 'query', query: { type: 'ProvenanceTracked' } },
    metrics: { total: { op: 'count' } },
  };

  for (const [label, token, mcpClient] of [
    ['pa_readonly(dots)', 'token-dots', mcpDots],
    ['pa_executive_readonly', 'token-executive', mcpExecutive],
    ['pa_curator', 'token-curator', mcpCurator],
  ]) {
    assert.equal(
      (await httpCall('/ontology/services/aggregate_set', traverseMilestoneAgg, token)).status,
      403,
      `${label} HTTP traverse->commercialMilestones sum(amount) must be 403`,
    );
    const mcpMsAgg = await mcpClient.call('ontology_aggregate_set', traverseMilestoneAgg);
    assert.equal(mcpMsAgg.isError, true);
    assert.equal(mcpMsAgg.status, 403, `${label} MCP traverse->commercialMilestones sum(amount) must be 403`);

    assert.equal(
      (await httpCall('/ontology/services/aggregate_set', traversePeopleAgg, token)).status,
      403,
      `${label} HTTP traverse->people groupBy(channelRef) must be 403`,
    );
    const mcpPeopleAgg = await mcpClient.call('ontology_aggregate_set', traversePeopleAgg);
    assert.equal(mcpPeopleAgg.isError, true);
    assert.equal(mcpPeopleAgg.status, 403, `${label} MCP traverse->people groupBy(channelRef) must be 403`);

    assert.equal(
      (await httpCall('/ontology/services/aggregate_set', traverseSummariesAgg, token)).status,
      403,
      `${label} HTTP traverse->summaries count must be 403`,
    );
    const mcpSumAgg = await mcpClient.call('ontology_aggregate_set', traverseSummariesAgg);
    assert.equal(mcpSumAgg.isError, true);
    assert.equal(mcpSumAgg.status, 403, `${label} MCP traverse->summaries count must be 403`);

    assert.equal(
      (await httpCall('/ontology/services/aggregate_set', interfaceAgg, token)).status,
      403,
      `${label} HTTP interface ProvenanceTracked aggregate_set must be 403`,
    );
    const mcpIfaceAgg = await mcpClient.call('ontology_aggregate_set', interfaceAgg);
    assert.equal(mcpIfaceAgg.isError, true);
    assert.equal(mcpIfaceAgg.status, 403, `${label} MCP interface ProvenanceTracked aggregate_set must be 403`);
  }

  // Also verify pa_sales_readonly cannot leak via traverse->summaries or interface aggregate_set,
  // while safe concrete ProjectSummary aggregate_set excludes executive_only (count === 1)
  assert.equal((await httpCall('/ontology/services/aggregate_set', traverseSummariesAgg, 'token-sales')).status, 403);
  assert.equal((await httpCall('/ontology/services/aggregate_set', interfaceAgg, 'token-sales')).status, 403);
  const safeSummaryAgg = await httpCall('/ontology/services/aggregate_set', {
    set: { op: 'query', query: { type: 'ProjectSummary' } },
    metrics: { total: { op: 'count' } },
  }, 'token-dots');
  assert.equal(safeSummaryAgg.status, 200, JSON.stringify(safeSummaryAgg));
  assert.equal(safeSummaryAgg.data.count, 1, 'Safe concrete ProjectSummary aggregate_set must exclude executive_only');

  verifiedCases.push(
    'p0-gateway-executive-only-project-summary-hidden-across-http-and-mcp',
    'p0-gateway-client-confidential-project-visibility-enforced',
    'p0-gateway-sensitive-properties-redacted-and-oracles-blocked-403',
    'p0-gateway-aggregate-set-traverse-and-interface-bypasses-blocked-403',
  );

  // =========================================================================
  // 3. Pure Native Foundry v0.3.0 Layer 2 Security (NO Gateway Middleware!)
  // =========================================================================
  const natProj = await mcpNativeRestricted.call('apply_ontology_action', {
    action: 'RegisterProject',
    requestId: 'nat-proj-internal',
    input: {
      id: 'proj-nat-internal',
      name: 'Native 内部项目',
      kind: 'client_delivery',
      objective: '验证原生 object_policies',
      businessOwner: 'Native Org',
      primaryOwner: 'Native Owner',
      dataScope: 'company_internal',
    },
  });
  assert.equal(natProj.status, 200, JSON.stringify(natProj));
  const natConfProj = await mcpNativeRestricted.call('apply_ontology_action', {
    action: 'RegisterProject',
    requestId: 'nat-proj-conf',
    input: {
      id: 'proj-nat-conf',
      name: 'Native 客户机密项目',
      kind: 'client_delivery',
      objective: '验证原生 client_confidential 隐藏',
      businessOwner: 'Native Org',
      primaryOwner: 'Native Owner',
      dataScope: 'client_confidential',
    },
  });
  assert.equal(natConfProj.status, 200, JSON.stringify(natConfProj));
  const natPerson = await mcpNativeRestricted.call('apply_ontology_action', {
    action: 'RegisterPerson',
    requestId: 'nat-person',
    input: { id: 'person-nat-1', name: 'Native 联系人', channelRef: 'native:secret-channel' },
  });
  assert.equal(natPerson.status, 200, JSON.stringify(natPerson));
  const natMs = await mcpNativeRestricted.call('apply_ontology_action', {
    action: 'RecordCommercialMilestone',
    requestId: 'nat-ms',
    input: {
      project: natProj.data,
      id: 'ms-nat-1',
      name: 'Native 商业节点',
      contractRef: 'synthetic:nat-sow',
      triggerCondition: '签约',
      amount: 88000,
      currency: 'USD',
      requiresAcceptedCommitment: false,
    },
  });
  assert.equal(natMs.status, 200, JSON.stringify(natMs));
  const natSumInt = await mcpNativeRestricted.call('apply_ontology_action', {
    action: 'PublishProjectSummary',
    requestId: 'nat-sum-int',
    input: {
      id: 'ps-nat-internal',
      project: natProj.data,
      sourceInstallation: 'inst-nat',
      sourceOntology: 'NatSub',
      sourceObjectId: 'proj-nat-internal',
      summaryVersion: 'v1',
      name: 'Native 内部摘要',
      occurredAt: '2026-11-28T09:00:00Z',
      disclosureLevel: 'company_internal',
      evidenceRef: 'synthetic:nat/int',
      summaryKind: 'status_snapshot',
    },
  });
  assert.equal(natSumInt.status, 200, JSON.stringify(natSumInt));
  const natSumExec = await mcpNativeRestricted.call('apply_ontology_action', {
    action: 'PublishProjectSummary',
    requestId: 'nat-sum-exec',
    input: {
      id: 'ps-nat-exec',
      project: natProj.data,
      sourceInstallation: 'inst-nat',
      sourceOntology: 'NatSub',
      sourceObjectId: 'proj-nat-internal',
      summaryVersion: 'v1-exec',
      name: 'Native 机密高管摘要',
      occurredAt: '2026-11-28T09:05:00Z',
      disclosureLevel: 'executive_only',
      evidenceRef: 'synthetic:nat/exec',
      summaryKind: 'risk',
    },
  });
  assert.equal(natSumExec.status, 200, JSON.stringify(natSumExec));

  // Seed commitment + v1 delivery in native partition to test native apply_action:RecordAcceptance 403
  const natCommit = await mcpNativeRestricted.call('apply_ontology_action', {
    action: 'RecordCommitment',
    requestId: 'nat-commit',
    input: {
      project: natProj.data,
      id: 'comm-nat-1',
      name: 'Native 承诺',
      recipient: 'Native Org',
      primaryOwner: 'Native Owner',
      dueCondition: '测试',
      criterion: '测试标准',
      scopeEvidence: source('nat-scope', 'v1'),
    },
  });
  assert.equal(natCommit.status, 200);
  const natCommitData = (await mcpNativeRestricted.call('ontology_read_object', { object: natCommit.data })).data;
  const natV1 = await mcpNativeRestricted.call('apply_ontology_action', {
    action: 'SubmitDeliverable',
    requestId: 'nat-v1',
    input: {
      commitment: natCommit.data,
      expectedRevision: natCommitData.revision,
      version: 'v1',
      name: 'Native v1',
      artifactRef: 'synthetic:nat/v1',
      verification: source('nat-verify', 'v1'),
    },
  });
  assert.equal(natV1.status, 200);

  // Now DOWNGRADE nativeRestrictedOwner to restricted PG grants (NO RecordAcceptance, NO view_property)
  // and restricted PG security_memberships (NO executive_only, NO client_confidential)!
  await setGrants(
    db,
    nativeRestrictedOwner,
    businessGrants(model).filter(
      grant => !(grant.permission === 'apply_action' && grant.resource === resource(ontologyId, 'action', 'RecordAcceptance')),
    ),
  );
  await configureNativeFoundrySecurity(db, ontologyId, {
    memberships: [
      { subject: nativeRestrictedOwner, groups: ['company_internal', 'partner_shareable', 'public', 'public_safe'] },
    ],
  });

  // Verify PURE Foundry PG SQL native enforcement (against nativeServer with ZERO outer middleware!)
  const natSummaries = await httpCall('/ontology/query', { query: { type: 'ProjectSummary' } }, 'token-native-restricted', nativeBaseUrl);
  assert.equal(natSummaries.status, 200);
  assert.deepEqual(natSummaries.data.items.map(i => i.ref.id), ['ps-nat-internal'], 'Native object_policies failed to hide executive_only ProjectSummary');

  const natReadExec = await httpCall('/ontology/services/read_object', { object: natSumExec.data }, 'token-native-restricted', nativeBaseUrl);
  assert.equal(natReadExec.status, 403, `Native object_policies read_object executive_only must be 403: ${JSON.stringify(natReadExec)}`);

  const natProjects = await httpCall('/ontology/query', { query: { type: 'Project' } }, 'token-native-restricted', nativeBaseUrl);
  assert.equal(natProjects.status, 200);
  assert.deepEqual(natProjects.data.items.map(i => i.ref.id), ['proj-nat-internal'], 'Native object_policies failed to hide client_confidential Project');

  const natReadMs = await httpCall('/ontology/services/read_object', { object: natMs.data }, 'token-native-restricted', nativeBaseUrl);
  assert.equal(natReadMs.status, 200);
  assert.equal(natReadMs.data.properties.amount, null, 'Native property_security failed to mask CommercialMilestone.amount');

  const natReadPerson = await httpCall('/ontology/services/read_object', { object: natPerson.data }, 'token-native-restricted', nativeBaseUrl);
  assert.equal(natReadPerson.status, 200);
  assert.equal(natReadPerson.data.properties.channelRef, null, 'Native property_security failed to mask Person.channelRef');

  const natCommitRev = (await httpCall('/ontology/services/read_object', { object: natCommit.data }, 'token-native-restricted', nativeBaseUrl)).data.revision;
  const natDenyAccept = await httpCall('/ontology/actions', {
    action: 'RecordAcceptance',
    requestId: 'nat-deny-accept',
    input: {
      commitment: natCommit.data,
      expectedRevision: natCommitRev,
      delivery: natV1.data,
      result: 'accepted',
      reviewer: '越权测试',
      authorityBasis: '无权限',
      decisionEvidence: source('nat-decision', 'v1'),
    },
  }, 'token-native-restricted', nativeBaseUrl);
  assert.equal(natDenyAccept.status, 403, `Native resource_grants RecordAcceptance must be 403: ${JSON.stringify(natDenyAccept)}`);
  assert.match(String(natDenyAccept.data?.error ?? ''), /apply_action/i);

  verifiedCases.push(
    'p0-native-foundry-object-policies-and-property-security-sql-enforced',
    'p0-native-resource-grants-record-acceptance-denied-403',
  );

  // =========================================================================
  // 4. P2 Role-Scoped Minimal Subsets + Typed Scoped OSDK (`scoped-osdk.mjs`)
  // =========================================================================
  // 4A. Server-side least-privilege subset checks (pa_sales_readonly vs pa_delivery_readonly)
  const salesDesc = await httpCall('/ontology', undefined, 'token-sales');
  assert.equal(salesDesc.status, 200);
  const salesObjNames = salesDesc.data.objectTypes.map(o => o.apiName);
  assert(salesObjNames.includes('Opportunity'));
  assert(salesObjNames.includes('Organization'));
  assert(!salesObjNames.includes('CommercialMilestone'), 'pa_sales_readonly must not expose CommercialMilestone');
  assert(!salesObjNames.includes('Commitment'), 'pa_sales_readonly must not expose Commitment');

  const salesDenyComm = await httpCall('/ontology/query', { query: { type: 'Commitment' } }, 'token-sales');
  assert.equal(salesDenyComm.status, 403);
  const salesDenyMs = await httpCall('/ontology/query', { query: { type: 'CommercialMilestone' } }, 'token-sales');
  assert.equal(salesDenyMs.status, 403);
  const salesDenyOverview = await httpCall('/ontology/functions', { function: 'GetExecutiveOverview', input: {} }, 'token-sales');
  assert.equal(salesDenyOverview.status, 403);
  const salesAllowOpps = await httpCall('/ontology/functions', { function: 'ListActiveOpportunities', input: {} }, 'token-sales');
  assert.equal(salesAllowOpps.status, 200);
  assert.equal(salesAllowOpps.data.count, 1);

  const deliveryDenyOpp = await httpCall('/ontology/query', { query: { type: 'Opportunity' } }, 'token-delivery');
  assert.equal(deliveryDenyOpp.status, 403);
  const deliveryDenyMs = await httpCall('/ontology/query', { query: { type: 'CommercialMilestone' } }, 'token-delivery');
  assert.equal(deliveryDenyMs.status, 403);
  const deliveryDenyOppFn = await httpCall('/ontology/functions', { function: 'ListActiveOpportunities', input: {} }, 'token-delivery');
  assert.equal(deliveryDenyOppFn.status, 403);
  const deliveryAllowPending = await httpCall('/ontology/functions', { function: 'ListPendingAcceptances', input: {} }, 'token-delivery');
  assert.equal(deliveryAllowPending.status, 200);
  assert.equal(deliveryAllowPending.data.count, 1);

  // 4B. Scoped OSDK client wrapper (contract pin + subset boundary + native Search Around + TS codegen)
  const salesSdk = await createScopedOntologyClient({
    baseUrl,
    token: 'token-sales',
    profile: 'pa_sales_readonly',
    expectedOntology: 'MDNCompany',
    expectedVersion: '0.3.0',
    expectedDefinitionDigest: model.digest,
  });
  const salesContract = await salesSdk.verifyContract();
  assert.equal(salesContract.definitionDigest, model.digest);
  assert.equal(salesContract.identity.clientId, 'pa-sales-readonly');

  const badDigestSdk = await createScopedOntologyClient({
    baseUrl,
    token: 'token-sales',
    profile: 'pa_sales_readonly',
    expectedDefinitionDigest: '0'.repeat(64),
  });
  await assert.rejects(() => badDigestSdk.verifyContract(), ContractPinMismatchError);

  const sdkOpps = await salesSdk.objects.Opportunity.list({ where: { stage: 'proposal' } });
  assert.equal(sdkOpps.items.length, 1);
  assert.equal(sdkOpps.items[0].properties.amount, 120000);
  assert.equal(sdkOpps.items[0].properties.currency, 'USD');

  // Native Object Set Search Around (`traverse`) via Scoped OSDK
  const traversedOrgs = await salesSdk.objects.Opportunity
    .where({ stage: 'proposal' })
    .traverse('organization')
    .evaluate();
  assert.equal(traversedOrgs.items.length, 1);
  assert.equal(traversedOrgs.items[0].ref.id, 'org-pa-client');

  // Client-side ScopeBoundaryError on out-of-subset ObjectType, Function, Action, and redacted filter
  assert.throws(() => salesSdk.objects.CommercialMilestone, ScopeBoundaryError);
  assert.throws(() => salesSdk.functions.GetExecutiveOverview, ScopeBoundaryError);
  assert.throws(() => salesSdk.actions.RecordAcceptance, ScopeBoundaryError);
  await assert.rejects(
    () => salesSdk.objects.Person.list({ where: { channelRef: 'feishu:redacted-test-channel-01' } }),
    ScopeBoundaryError,
  );
  // Server-side 403 STILL holds even when bypassing client-side SDK via rawFetch
  const bypassedMs = await salesSdk.rawFetch('/ontology/query', { query: { type: 'CommercialMilestone' } });
  assert.equal(bypassedMs.status, 403);

  // Scoped TS Bindings generation via Foundry v0.3.0 packages/sdk/generate.js
  const salesTsBindings = await generateScopedTypeBindings({
    engineDir: engineDirectory,
    document: model.document,
    definitionDigest: model.digest,
    profile: 'pa_sales_readonly',
  });
  assert(salesTsBindings.includes('"Opportunity":'), 'Scoped TS bindings missing Opportunity');
  assert(salesTsBindings.includes('"ListActiveOpportunities":'), 'Scoped TS bindings missing ListActiveOpportunities');
  assert(!salesTsBindings.includes('"CommercialMilestone":'), 'Scoped TS bindings must omit CommercialMilestone');
  assert(!salesTsBindings.includes('"RecordAcceptance":'), 'Scoped TS bindings must omit RecordAcceptance');

  verifiedCases.push(
    'p2-role-scoped-minimal-subsets-least-privilege-403',
    'p2-scoped-osdk-contract-pin-search-around-and-ts-bindings',
  );

  // =========================================================================
  // 5. Dots / Grok / Hermes Multi-PA Consistency + Read-Only 403
  // =========================================================================
  async function readSnapshotViaMcp(paClient) {
    const desc = await paClient.call('describe_ontology', {});
    assert.equal(desc.status, 200, JSON.stringify(desc));
    const commits = await paClient.call('query_ontology', {
      query: { type: 'Commitment', where: { id: commitmentRef.id } },
    });
    assert.equal(commits.status, 200, JSON.stringify(commits));
    const commitment = commits.data.items[0];
    assert(commitment, 'Commitment missing for ' + paClient.name);

    const [deliveries, currentDeliveryArr, scopeEv, logs] = await Promise.all([
      paClient.call('ontology_follow_links', { object: commitment.ref, link: 'deliveryVersions' }),
      paClient.call('ontology_follow_links', { object: commitment.ref, link: 'currentDelivery' }),
      paClient.call('ontology_follow_links', { object: commitment.ref, link: 'scopeEvidence' }),
      paClient.call('ontology_follow_links', { object: commitment.ref, link: 'stateLogs' }),
    ]);
    assert.equal(deliveries.status, 200);
    assert.equal(currentDeliveryArr.status, 200);
    assert.equal(scopeEv.status, 200);
    assert.equal(logs.status, 200);

    const currentDelivery = currentDeliveryArr.data[0] ?? null;
    let verificationEv = null;
    let review = null;
    let decisionEv = null;
    if (currentDelivery) {
      const verRes = await paClient.call('ontology_follow_links', { object: currentDelivery.ref, link: 'verification' });
      assert.equal(verRes.status, 200);
      verificationEv = verRes.data;
      const revRes = await paClient.call('ontology_follow_links', { object: currentDelivery.ref, link: 'review' });
      assert.equal(revRes.status, 200);
      review = revRes.data;
      if (review[0]) {
        const decRes = await paClient.call('ontology_follow_links', { object: review[0].ref, link: 'decisionEvidence' });
        assert.equal(decRes.status, 200);
        decisionEv = decRes.data;
      }
    }

    return {
      ontology: desc.data.ontology,
      version: desc.data.version,
      definitionDigest: desc.data.definition,
      commitment,
      currentDelivery,
      deliveries: deliveries.data,
      scopeEvidence: scopeEv.data,
      verificationEvidence: verificationEv,
      review,
      decisionEvidence: decisionEv,
      stateLogs: logs.data,
    };
  }

  const [dotsSnap1, grokSnap1, hermesSnap1] = await Promise.all([
    readSnapshotViaMcp(mcpDots),
    readSnapshotViaMcp(mcpGrok),
    readSnapshotViaMcp(mcpHermes),
  ]);
  assert.equal(dotsSnap1.commitment.properties.state, 'in_review');
  assert.equal(dotsSnap1.currentDelivery?.ref.id, v1Ref.id);
  assert.equal(dotsSnap1.scopeEvidence[0].properties.sourceVersion, 'sow-v1');
  assert.equal(dotsSnap1.verificationEvidence[0].properties.sourceVersion, 'v1-check');
  assert.deepEqual(grokSnap1, dotsSnap1);
  assert.deepEqual(hermesSnap1, dotsSnap1);

  const acceptanceAttemptInput = {
    commitment: commitmentRef,
    expectedRevision: dotsSnap1.commitment.revision,
    delivery: v1Ref,
    result: 'accepted',
    reviewer: '未经授权的PA',
    authorityBasis: '越权测试',
    decisionEvidence: source('acceptance', 'unauthorized-pa'),
  };
  for (const [token, mcpClient] of [
    ['token-dots', mcpDots],
    ['token-grok', mcpGrok],
    ['token-hermes', mcpHermes],
  ]) {
    const httpDeny = await httpCall('/ontology/actions', {
      action: 'RecordAcceptance',
      requestId: 'deny-http-' + mcpClient.name,
      input: acceptanceAttemptInput,
    }, token);
    assert.equal(httpDeny.status, 403);

    const mcpDenyAction = await mcpClient.call('apply_ontology_action', {
      action: 'RecordAcceptance',
      requestId: 'deny-mcp-' + mcpClient.name,
      input: acceptanceAttemptInput,
    });
    assert.equal(mcpDenyAction.isError, true);
    assert.equal(mcpDenyAction.status, 403);

    const mcpDenyScenario = await mcpClient.call('create_scenario', {
      requestId: 'deny-scenario-' + mcpClient.name,
      name: 'unauthorized-scenario',
    });
    assert.equal(mcpDenyScenario.isError, true);
    assert.equal(mcpDenyScenario.status, 403);
  }
  verifiedCases.push(
    'mcp-multi-pa-read-consistency-pre-acceptance',
    'readonly-pa-write-and-scenario-denied-403-http-and-mcp',
  );

  // =========================================================================
  // 6. Controlled Curator PA vs Operator Exclusive Actions + Batch Hardening
  // =========================================================================
  assert.equal(
    (await httpCall('/ontology/actions', {
      action: 'RecordAcceptance',
      requestId: 'curator-deny-http-accept',
      input: acceptanceAttemptInput,
    }, 'token-curator')).status,
    403,
  );
  const curatorDenyMcp = await mcpCurator.call('apply_ontology_action', {
    action: 'RecordAcceptance',
    requestId: 'curator-deny-mcp-accept',
    input: acceptanceAttemptInput,
  });
  assert.equal(curatorDenyMcp.status, 403);

  // Mixed batch JSON-RPC on /mcp MUST be rejected (cannot smuggle forbidden action in a batch!)
  const curatorBatchDeny = await httpCall('/mcp', [
    { jsonrpc: '2.0', id: 101, method: 'tools/call', params: { name: 'query_ontology', arguments: { query: { type: 'Project' } } } },
    { jsonrpc: '2.0', id: 102, method: 'tools/call', params: { name: 'apply_ontology_action', arguments: { action: 'RecordAcceptance', requestId: 'batch-smuggle', input: acceptanceAttemptInput } } },
  ], 'token-curator');
  assert.equal(curatorBatchDeny.status, 200);
  assert(Array.isArray(curatorBatchDeny.data));
  assert.equal(curatorBatchDeny.data[1]?.result?.isError, true);
  assert.equal(curatorBatchDeny.data[1]?.result?.structuredContent?.status, 403);
  verifiedCases.push('p0-mcp-batch-jsonrpc-smuggling-blocked-403');

  // Curator denied on undo_action, merge_branch, RecordCommercialMilestone, AdvanceCommercialMilestone, /a2a
  assert.equal((await mcpCurator.call('ontology_undo_action', { originalRequestId: 'op-submit-v1', requestId: 'curator-deny-undo' })).status, 403);
  assert.equal((await mcpCurator.call('ontology_merge_branch', { id: randomUUID(), revision: 1 })).status, 403);
  assert.equal((await mcpCurator.call('apply_ontology_action', {
    action: 'AdvanceCommercialMilestone',
    requestId: 'curator-deny-adv-ms',
    input: { milestone: msRef, expectedRevision: 1, status: 'disputed' },
  })).status, 403);
  assert.equal((await httpCall('/a2a', { jsonrpc: '2.0', id: 'c1', method: 'SendMessage', params: {} }, 'token-curator')).status, 403);

  // Operator records needs_changes -> Curator submits v2 -> Operator accepts v2
  assert.equal((await mcpOperator.call('apply_ontology_action', {
    action: 'RecordAcceptance',
    requestId: 'op-review-v1-changes',
    input: {
      commitment: commitmentRef,
      expectedRevision: dotsSnap1.commitment.revision,
      delivery: v1Ref,
      result: 'needs_changes',
      reviewer: '客户授权验收人',
      authorityBasis: '示例 SOW 验收条款',
      decisionEvidence: source('acceptance', 'review-v1-changes'),
    },
  })).status, 200);

  const afterChanges = (await mcpCurator.call('query_ontology', {
    query: { type: 'Commitment', where: { id: commitmentRef.id } },
  })).data.items[0];
  assert.equal(afterChanges.properties.state, 'needs_changes');

  const curatorV2Res = await mcpCurator.call('apply_ontology_action', {
    action: 'SubmitDeliverable',
    requestId: 'curator-submit-v2',
    input: {
      commitment: commitmentRef,
      expectedRevision: afterChanges.revision,
      version: 'v2',
      name: '验证包 v2（整理助手内部修订）',
      artifactRef: 'synthetic:artifact/v2',
      verification: source('internal-verification', 'v2-check'),
    },
  });
  assert.equal(curatorV2Res.status, 200, JSON.stringify(curatorV2Res));
  const v2Ref = curatorV2Res.data;

  // Curator allowlisted 0.3.0 curation actions: WorkItem, Dependency (Blockable), pending Decision
  const wiRes = await mcpCurator.call('apply_ontology_action', {
    action: 'RecordWorkItem',
    requestId: 'curator-workitem-1',
    input: {
      project: projectRef,
      commitment: commitmentRef,
      id: 'wi-pa-1',
      name: '整理交付证据与验收核对表',
      primaryOwner: 'Sonic',
      ownerPerson: sonicRef,
      status: 'in_progress',
    },
  });
  assert.equal(wiRes.status, 200, JSON.stringify(wiRes));
  const wiItem = (await mcpCurator.call('ontology_read_object', { object: wiRes.data })).data;
  assert.equal((await mcpCurator.call('apply_ontology_action', {
    action: 'UpdateWorkItemStatus',
    requestId: 'curator-workitem-1-done',
    input: { workItem: wiRes.data, expectedRevision: wiItem.revision, status: 'done' },
  })).status, 200);

  const depRes = await mcpCurator.call('apply_ontology_action', {
    action: 'RecordDependency',
    requestId: 'curator-dep-1',
    input: {
      id: 'dep-pa-1',
      name: '等待客户回执确认',
      kind: 'external_wait',
      blockedTarget: commitmentRef,
      reason: '需客户邮件确认收悉',
      project: projectRef,
    },
  });
  assert.equal(depRes.status, 200, JSON.stringify(depRes));

  const decRes = await mcpCurator.call('apply_ontology_action', {
    action: 'RecordDecision',
    requestId: 'curator-decision-1',
    input: {
      id: 'dec-pa-1',
      name: '是否开放外部 PA 整理写权限',
      question: '是否允许整理 PA 写入项目工作项？',
      decider: 'Sonic',
      deciderPerson: sonicRef,
      affectedScope: 'MDNCompany PA 接入',
      project: projectRef,
    },
  });
  assert.equal(decRes.status, 200, JSON.stringify(decRes));
  const decItem = (await mcpOperator.call('ontology_read_object', { object: decRes.data })).data;

  // Curator MUST be denied ResolveDecision -> 403
  assert.equal((await mcpCurator.call('apply_ontology_action', {
    action: 'ResolveDecision',
    requestId: 'curator-deny-resolve-decision',
    input: {
      decision: decRes.data,
      expectedRevision: decItem.revision,
      status: 'decided',
      decisionOutcome: '越权定案',
      rationale: '禁止整理 PA 定案',
    },
  })).status, 403);

  // Operator resolves Decision & records final Acceptance on v2
  assert.equal((await mcpOperator.call('apply_ontology_action', {
    action: 'ResolveDecision',
    requestId: 'op-resolve-decision-1',
    input: {
      decision: decRes.data,
      expectedRevision: decItem.revision,
      status: 'decided',
      decisionOutcome: '仅允许白名单内部整理与 HITL Scenario Review',
      rationale: '服务端策略门禁验证通过',
    },
  })).status, 200);

  const beforeFinalAccept = (await mcpOperator.call('ontology_read_object', { object: commitmentRef })).data;
  assert.equal((await mcpOperator.call('apply_ontology_action', {
    action: 'RecordAcceptance',
    requestId: 'op-accept-v2',
    input: {
      commitment: commitmentRef,
      expectedRevision: beforeFinalAccept.revision,
      delivery: v2Ref,
      result: 'accepted',
      reviewer: '客户授权验收人',
      authorityBasis: '示例 SOW 验收条款',
      decisionEvidence: source('acceptance', 'review-v2-accepted'),
    },
  })).status, 200);

  verifiedCases.push(
    'shared-owner-curator-pa-exclusive-actions-denied-403',
    'shared-owner-curator-pa-allowlisted-internal-curation-200',
    'operator-exclusive-record-acceptance-and-resolve-decision-200',
  );

  // =========================================================================
  // 7. P2 HITL Scenario Review Closed Loop (pa_curator -> operator_reviewer)
  // =========================================================================
  const oppBefore = (await mcpOperator.call('ontology_read_object', { object: oppRef })).data;
  assert.equal(oppBefore.properties.winRate, 60);

  // 7A. Curator CANNOT run UpdateOpportunityDetails directly on live ledger -> 403
  const curatorLiveOppDeny = await mcpCurator.call('apply_ontology_action', {
    action: 'UpdateOpportunityDetails',
    requestId: 'curator-deny-live-opp',
    input: {
      opportunity: oppRef,
      expectedRevision: oppBefore.revision,
      winRate: 75,
      nextAction: '直接写现网应被拦截',
    },
  });
  assert.equal(curatorLiveOppDeny.isError, true);
  assert.equal(curatorLiveOppDeny.status, 403, `pa_curator live UpdateOpportunityDetails must be 403: ${JSON.stringify(curatorLiveOppDeny)}`);

  // 7B. Curator creates persisted Scenario
  const scenarioCreateRes = await mcpCurator.call('create_scenario', {
    requestId: 'curator-scenario-opp-proposal',
    name: '商机赢单率与跟进计划 HITL 修订提案',
    kind: 'persisted',
    description: '整理助手在隔离 Scenario 内起草商机跟进更新，待 Operator 独立审阅批准合入',
  });
  assert.equal(scenarioCreateRes.status, 200, JSON.stringify(scenarioCreateRes));
  const scenarioId = scenarioCreateRes.data.id;
  assert.equal(scenarioCreateRes.data.revision, 1);

  // 7C. Curator STILL cannot stage forbidden RecordAcceptance even inside a Scenario -> 403
  const curatorScenarioForbidden = await mcpCurator.call('apply_ontology_action', {
    action: 'RecordAcceptance',
    requestId: 'curator-scenario-deny-accept',
    scenarioId,
    input: acceptanceAttemptInput,
  });
  assert.equal(curatorScenarioForbidden.isError, true);
  assert.equal(curatorScenarioForbidden.status, 403);

  // 7D. Curator stages UpdateOpportunityDetails INSIDE the Scenario -> 200
  const stageRes = await mcpCurator.call('apply_ontology_action', {
    action: 'UpdateOpportunityDetails',
    requestId: 'curator-stage-opp-update',
    scenarioId,
    input: {
      opportunity: oppRef,
      expectedRevision: oppBefore.revision,
      winRate: 75,
      nextAction: '经 HITL Scenario Review 审批后更新跟进计划',
    },
  });
  assert.equal(stageRes.status, 200, JSON.stringify(stageRes));

  // Inspect scenario -> revision advanced after staging, live Opportunity still untouched (winRate === 60)
  const inspectedCurator = await mcpCurator.call('inspect_scenario', { scenarioId });
  assert.equal(inspectedCurator.status, 200, JSON.stringify(inspectedCurator));
  const stagedRev = inspectedCurator.data.revision;
  assert(stagedRev >= 2, `Expected staged scenario revision >= 2, got ${stagedRev}`);
  const liveOppStillOld = (await mcpOperator.call('ontology_read_object', { object: oppRef })).data;
  assert.equal(liveOppStillOld.properties.winRate, 60, 'Live object must remain untouched before HITL merge');

  // 7E. Curator CANNOT call MergeScenarioProposal directly -> 403
  const curatorDirectMergeDeny = await mcpCurator.call('apply_ontology_action', {
    action: 'MergeScenarioProposal',
    requestId: 'curator-deny-direct-merge',
    input: { scenarioId, expectedRevision: stagedRev },
  });
  assert.equal(curatorDirectMergeDeny.isError, true);
  assert.equal(curatorDirectMergeDeny.status, 403);

  // 7F. Curator submits Scenario for HITL review + authorized merge inviting distinct reviewerOwner
  const submitForMergeRes = await mcpCurator.call('apply_ontology_action', {
    action: 'SubmitScenarioReviewForMerge',
    requestId: 'curator-submit-hitl-merge',
    input: {
      id: scenarioId,
      revision: stagedRev,
      reviewers: [reviewerOwner],
      merge: {
        action: 'MergeScenarioProposal',
        input: {
          scenarioId,
          expectedRevision: stagedRev + 1,
        },
      },
    },
  });
  assert.equal(submitForMergeRes.status, 200, JSON.stringify(submitForMergeRes));

  // 7G. Distinct operator_reviewer inspects pending reviews and exact diff snapshot
  const pendingReviews = await mcpReviewer.call('ontology_pending_scenario_reviews', { page: 1 });
  assert.equal(pendingReviews.status, 200, JSON.stringify(pendingReviews));
  const targetReview = pendingReviews.data.items.find(item => item.id === scenarioId);
  assert(targetReview, `Reviewer did not see pending scenario ${scenarioId}: ${JSON.stringify(pendingReviews.data)}`);
  assert.equal(targetReview.conflicts, false);

  const reviewDetail = await mcpReviewer.call('ontology_inspect_scenario_review', { id: scenarioId });
  assert.equal(reviewDetail.status, 200, JSON.stringify(reviewDetail));
  assert.equal(reviewDetail.data.revision, stagedRev + 1);
  assert.equal(reviewDetail.data.conflicts, false);
  const oppDiff = reviewDetail.data.objects.find(o => o.ref.type === 'Opportunity' && o.ref.id === oppRef.id);
  assert(oppDiff, 'Expected Opportunity diff in scenario review');
  assert.equal(oppDiff.before.winRate, 60);
  assert.equal(oppDiff.after.winRate, 75);

  // 7H. Curator CANNOT self-approve or approve via ApproveAndMergeScenarioReview / approve_scenario_review -> 403!
  const curatorSelfApproveAction = await mcpCurator.call('apply_ontology_action', {
    action: 'ApproveAndMergeScenarioReview',
    requestId: 'curator-deny-self-approve',
    input: { id: scenarioId, revision: reviewDetail.data.revision, snapshot: reviewDetail.data.snapshot },
  });
  assert.equal(curatorSelfApproveAction.isError, true);
  assert.equal(curatorSelfApproveAction.status, 403);

  const curatorSelfApproveSvc = await mcpCurator.call('ontology_approve_scenario_review', {
    id: scenarioId,
    revision: reviewDetail.data.revision,
    snapshot: reviewDetail.data.snapshot,
  });
  assert.equal(curatorSelfApproveSvc.isError, true);
  assert.equal(curatorSelfApproveSvc.status, 403);

  // 7I. Operator Reviewer approves & atomically merges Scenario into live ledger!
  const approveAndMergeRes = await mcpReviewer.call('apply_ontology_action', {
    action: 'ApproveAndMergeScenarioReview',
    requestId: 'reviewer-approve-and-merge',
    input: {
      id: scenarioId,
      revision: reviewDetail.data.revision,
      snapshot: reviewDetail.data.snapshot,
    },
  });
  assert.equal(approveAndMergeRes.status, 200, JSON.stringify(approveAndMergeRes));

  // Verify LIVE Opportunity now reflects approved Scenario edits!
  const oppAfterMerge = (await mcpOperator.call('ontology_read_object', { object: oppRef })).data;
  assert.equal(oppAfterMerge.properties.winRate, 75);
  assert.equal(oppAfterMerge.properties.nextAction, '经 HITL Scenario Review 审批后更新跟进计划');

  // Verify edit_history records reviewer attribution on the merged Opportunity
  const oppHistory = await mcpOperator.call('ontology_edit_history', { object: oppRef, limit: 20 });
  assert.equal(oppHistory.status, 200, JSON.stringify(oppHistory));
  const mergeEdit = oppHistory.data.items.find(item => item.action === 'MergeScenarioProposal');
  assert(mergeEdit, `Expected MergeScenarioProposal in edit_history: ${JSON.stringify(oppHistory.data)}`);
  assert.deepEqual(mergeEdit.executor, { kind: 'client', id: 'sonic-operator-reviewer' });

  verifiedCases.push('p2-hitl-scenario-review-curator-to-operator-approve-and-merge-closed-loop');

  // =========================================================================
  // 8. Post-Acceptance Multi-PA Read Consistency & Operator Audit Readback
  // =========================================================================
  const [dotsSnap2, grokSnap2, hermesSnap2] = await Promise.all([
    readSnapshotViaMcp(mcpDots),
    readSnapshotViaMcp(mcpGrok),
    readSnapshotViaMcp(mcpHermes),
  ]);
  assert.equal(dotsSnap2.commitment.properties.state, 'fulfilled');
  assert.equal(dotsSnap2.currentDelivery?.ref.id, v2Ref.id);
  assert.equal(dotsSnap2.review[0].properties.result, 'accepted');
  assert.equal(dotsSnap2.decisionEvidence[0].properties.sourceVersion, 'review-v2-accepted');
  assert.deepEqual(grokSnap2, dotsSnap2);
  assert.deepEqual(hermesSnap2, dotsSnap2);

  const actionLogRes = await mcpOperator.call('ontology_list_action_log', { limit: 50 });
  assert.equal(actionLogRes.status, 200, JSON.stringify(actionLogRes));
  assert.equal(actionLogRes.data.release, published.release);
  const loggedRequestIds = new Set(actionLogRes.data.items.map(item => item.requestId));
  for (const expectedId of ['op-register-project', 'op-record-commitment', 'op-submit-v1', 'op-review-v1-changes', 'curator-submit-v2', 'op-accept-v2']) {
    assert(loggedRequestIds.has(expectedId), `Missing action log entry: ${expectedId}`);
  }

  const editHistoryRes = await mcpOperator.call('ontology_edit_history', { object: commitmentRef, limit: 20 });
  assert.equal(editHistoryRes.status, 200, JSON.stringify(editHistoryRes));
  const historyByRequest = new Map(editHistoryRes.data.items.map(item => [item.requestId, item]));
  assert.deepEqual(historyByRequest.get('curator-submit-v2')?.executor, { kind: 'client', id: 'pa-curator-internal' });
  assert.deepEqual(historyByRequest.get('op-accept-v2')?.executor, { kind: 'client', id: 'sonic-operator' });

  verifiedCases.push(
    'mcp-multi-pa-read-consistency-post-acceptance',
    'operator-audit-readback-action-log-and-edit-history-attribution',
  );

  console.log(JSON.stringify({
    status: 'ok',
    ontology: ontologyId,
    version: ontologyVersion,
    release: published.release,
    definitionDigest: model.digest,
    foundryEngineDir: engineDirectory,
    mdnFoundryDir: mdnFoundryDirectory,
    verifiedClients: [
      'pa-dots-readonly',
      'pa-grok-readonly',
      'pa-hermes-readonly',
      'pa-sales-readonly',
      'pa-delivery-readonly',
      'pa-executive-readonly',
      'pa-curator-internal',
      'sonic-operator-reviewer',
      'sonic-operator',
      'rogue-unregistered-client (403 fail-closed)',
      'native-restricted-subject (native Foundry PG policies)',
    ],
    caseCount: verifiedCases.length,
    cases: verifiedCases,
  }, null, 2));
} finally {
  await Promise.allSettled(mcpClients.map(client => client.close()));
  if (gatewayServer?.listening) {
    gatewayServer.closeAllConnections?.();
    await new Promise(resolve => gatewayServer.close(resolve));
  }
  if (nativeServer?.listening) {
    nativeServer.closeAllConnections?.();
    await new Promise(resolve => nativeServer.close(resolve));
  }
  try {
    if (db) await db.query('DROP SCHEMA IF EXISTS ' + db.schema + ' CASCADE');
  } finally {
    try {
      await db?.close();
    } finally {
      await rm(fixture, { recursive: true, force: true });
      if (containerId) {
        try { execFileSync('docker', ['stop', containerId], { stdio: 'ignore' }); } catch { /* ignore */ }
      }
    }
  }
}
