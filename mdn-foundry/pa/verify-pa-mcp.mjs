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

function resolveRoleForPrincipal(principal) {
  for (const [roleName, profile] of Object.entries(matrix.profiles)) {
    if (profile.clients?.some(entry => entry.clientId === principal.clientId)) {
      return { roleName, profile };
    }
  }
  return null;
}

function allowedActionsFor(profile, ontologyVersion) {
  if (Array.isArray(profile.allowedActions)) return new Set(profile.allowedActions);
  const actions = new Set();
  if (ontologyVersion.startsWith('0.1.')) {
    for (const name of profile.allowedActions?.v0_1_0 ?? []) actions.add(name);
  } else {
    for (const name of profile.allowedActions?.v0_2_0 ?? []) actions.add(name);
  }
  return actions;
}

function createPolicyMiddleware(verifyToken, ontologyVersion) {
  return async (req, res, next) => {
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) return next();
    let principal;
    try {
      principal = await verifyToken(token);
    } catch {
      return next();
    }
    if (!principal) return next();
    const resolved = resolveRoleForPrincipal(principal);
    if (!resolved || resolved.roleName === 'operator') return next();

    const { roleName, profile } = resolved;
    const denyHttp = (message, actionName) => {
      res.status(403).json({
        error: message,
        policyRole: roleName,
        ...(actionName ? { deniedAction: actionName } : {}),
      });
    };
    const denyMcp = (id, message, actionName) => {
      res.status(200).json({
        jsonrpc: '2.0',
        id: id ?? null,
        result: {
          isError: true,
          content: [{ type: 'text', text: message }],
          structuredContent: {
            status: 403,
            error: message,
            policyRole: roleName,
            ...(actionName ? { deniedAction: actionName } : {}),
          },
        },
      });
    };

    const allowedActions = allowedActionsFor(profile, ontologyVersion);
    const deniedActions = new Set(profile.deniedActions ?? []);
    const deniedTools = new Set(profile.deniedMcpTools ?? []);
    const isActionDenied = actionName => {
      if (!actionName) return true;
      if (deniedActions.has('*') || deniedActions.has(actionName)) return true;
      if (allowedActions.has('*')) return false;
      return !allowedActions.has(actionName);
    };

    // Enforce denied HTTP endpoints (e.g. POST /a2a, POST /tasks, POST /ontology/function-artifacts)
    const deniedEndpoints = new Set(profile.deniedHttpEndpoints ?? []);
    if (roleName === 'pa_curator' && deniedEndpoints.has(`${req.method} ${req.path}`)) {
      return denyHttp(`Policy role '${roleName}' is denied endpoint '${req.method} ${req.path}'`);
    }

    // Enforce action-level policy on HTTP /ontology/actions
    if (req.method === 'POST' && req.path === '/ontology/actions') {
      const actionName = req.body?.action;
      if (roleName === 'pa_curator' && isActionDenied(actionName)) {
        return denyHttp(`Policy role '${roleName}' is denied action '${actionName}'`, actionName);
      }
      // Let pa_readonly fall through to Foundry Gateway requireScope('ontology:write') -> 403
      return next();
    }

    // Enforce service-level policy on HTTP /ontology/services/:operation
    if (req.method === 'POST' && req.path.startsWith('/ontology/services/')) {
      const operation = req.path.slice('/ontology/services/'.length);
      if (roleName === 'pa_curator' && deniedTools.has('ontology_' + operation)) {
        return denyHttp(`Policy role '${roleName}' is denied service '${operation}'`);
      }
      return next();
    }

    // Enforce tool/action policy on MCP POST /mcp
    if (req.method === 'POST' && req.path === '/mcp' && req.body?.method === 'tools/call') {
      const toolName = req.body?.params?.name;
      const toolArgs = req.body?.params?.arguments ?? {};
      if (roleName === 'pa_curator') {
        if (deniedTools.has(toolName)) {
          return denyMcp(req.body.id, `Policy role '${roleName}' is denied MCP tool '${toolName}'`);
        }
        if (toolName === 'apply_ontology_action') {
          const actionName = toolArgs.action;
          if (isActionDenied(actionName)) {
            return denyMcp(req.body.id, `Policy role '${roleName}' is denied action '${actionName}'`, actionName);
          }
        }
      }
      return next();
    }

    return next();
  };
}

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
let server;
let containerId;
const mcpClients = [];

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

  db = new Database(databaseUrl, 'eigos_pa_' + randomUUID().replaceAll('-', ''), installation.runtimeId('mdn-pa-mcp-verify'));
  await db.initialize();

  const publisher = { owner: 'fixture-publisher', scopes: [] };
  await setGrants(db, publisher.owner, [{ resource: ontologyId, permission: 'manage_definition' }]);
  const capabilities = installation.assemble(db);
  const published = await new Metadata(db, ontologyId)
    .publish(model.document, capabilities, await Access.load(db, publisher));

  // Company shared owner (Operator + Dots/Grok/Hermes readonly PAs + Curator PA)
  const companyOwner = 'mdn-company-owner';
  await setGrants(db, companyOwner, businessGrants(model));

  // Isolated owner with native Foundry v0.3.0 per-Action resource_grants (NO RecordAcceptance grant)
  const isolatedCuratorOwner = 'mdn-isolated-curator';
  const isolatedGrants = businessGrants(model).filter(
    grant => !(grant.permission === 'apply_action' && grant.resource === resource(ontologyId, 'action', 'RecordAcceptance')),
  );
  await setGrants(db, isolatedCuratorOwner, isolatedGrants);

  const readOnlyScopes = matrix.profiles.pa_readonly.oauthScopes;
  const curatorScopes = matrix.profiles.pa_curator.oauthScopes;
  const operatorScopes = matrix.profiles.operator.oauthScopes;

  const principals = new Map([
    ['token-operator', { owner: companyOwner, scopes: operatorScopes, clientId: 'sonic-operator' }],
    ['token-dots', { owner: companyOwner, scopes: readOnlyScopes, clientId: 'pa-dots-readonly' }],
    ['token-grok', { owner: companyOwner, scopes: readOnlyScopes, clientId: 'pa-grok-readonly' }],
    ['token-hermes', { owner: companyOwner, scopes: readOnlyScopes, clientId: 'pa-hermes-readonly' }],
    ['token-curator', { owner: companyOwner, scopes: curatorScopes, clientId: 'pa-curator-internal' }],
    ['token-isolated-curator', { owner: isolatedCuratorOwner, scopes: curatorScopes, clientId: 'isolated-curator-native' }],
  ]);
  const verifyToken = async token => principals.get(token);

  const config = readConfig({
    DATABASE_URL: databaseUrl,
    EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: 'unused-pa-verify-token-'.repeat(2),
    PUBLIC_URL: 'http://127.0.0.1',
  });
  const { app: hostApp } = createHostApp(config, db, capabilities, ontologyId, verifyToken);

  const outerApp = express();
  outerApp.use(express.json({ limit: '2mb' }));
  outerApp.use(createPolicyMiddleware(verifyToken, ontologyVersion));
  outerApp.use(hostApp);

  server = outerApp.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function httpCall(path, body, token = 'token-operator') {
    const response = await fetch(baseUrl + path, {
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

  async function connectMcp(name, token) {
    const client = new McpClient({ name, version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL('/mcp', baseUrl), {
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

  const [mcpOperator, mcpDots, mcpGrok, mcpHermes, mcpCurator, mcpIsolatedCurator] = await Promise.all([
    connectMcp('sonic-operator', 'token-operator'),
    connectMcp('pa-dots-readonly', 'token-dots'),
    connectMcp('pa-grok-readonly', 'token-grok'),
    connectMcp('pa-hermes-readonly', 'token-hermes'),
    connectMcp('pa-curator-internal', 'token-curator'),
    connectMcp('isolated-curator-native', 'token-isolated-curator'),
  ]);

  // 0. Health, Identity & MCP Tool Surface Checks
  const health = await httpCall('/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.ontologyRelease, published.release);
  assert.equal(health.data.definitionDigest, model.digest);

  const dotsIdentity = await httpCall('/identity', undefined, 'token-dots');
  assert.equal(dotsIdentity.status, 200);
  assert.deepEqual(dotsIdentity.data, { owner: companyOwner, scopes: ['ontology:read'], clientId: 'pa-dots-readonly' });

  // Read-only PAs must not even see execute_ontology_action in MCP tools list
  const dotsTools = await mcpDots.listTools();
  assert(dotsTools.includes('query_ontology'));
  assert(dotsTools.includes('describe_ontology'));
  assert(dotsTools.includes('execute_ontology'));
  assert(!dotsTools.includes('execute_ontology_action'));

  const operatorTools = await mcpOperator.listTools();
  assert(operatorTools.includes('execute_ontology_action'));
  assert(operatorTools.includes('apply_ontology_action'));

  // 1. Seed synthetic company delivery chain as Operator via real MCP apply_ontology_action
  const source = (kind, version) => ({
    sourceRef: `synthetic:${kind}/pa-verify`,
    sourceVersion: version,
    occurredAt: '2026-11-28T08:00:00Z',
  });
  const projectInput = {
    id: 'pa-verify-project',
    name: 'PA 多入口受控接入试点项目',
    kind: 'client_delivery',
    objective: '验证 Dots / Grok / Hermes 共享事实底座与服务端权限硬边界',
    businessOwner: '示例委托方',
    primaryOwner: 'Sonic',
  };
  const projectRes = await mcpOperator.call('apply_ontology_action', {
    action: 'RegisterProject',
    requestId: 'op-register-project',
    input: projectInput,
  });
  assert.equal(projectRes.status, 200, JSON.stringify(projectRes));
  const projectRef = projectRes.data;

  const commitmentInput = {
    project: projectRef,
    id: 'pa-verify-commitment',
    name: '交付多入口一致性与权限硬边界验证套件',
    recipient: '示例委托方',
    primaryOwner: 'Sonic',
    dueCondition: 'PA 接入评审通过',
    criterion: '三入口读回一致且越权写操作全部 403',
    scopeEvidence: source('scope', 'sow-v1'),
  };
  const commitmentRes = await mcpOperator.call('apply_ontology_action', {
    action: 'RecordCommitment',
    requestId: 'op-record-commitment',
    input: commitmentInput,
  });
  assert.equal(commitmentRes.status, 200, JSON.stringify(commitmentRes));
  const commitmentRef = commitmentRes.data;

  async function readSnapshotViaMcp(paClient) {
    const desc = await paClient.call('describe_ontology', {});
    assert.equal(desc.status, 200, JSON.stringify(desc));
    const commits = await paClient.call('query_ontology', {
      query: { type: 'Commitment', where: { id: commitmentRef.id } },
    });
    assert.equal(commits.status, 200, JSON.stringify(commits));
    const commitment = commits.data.items[0];
    assert(commitment, 'Commitment missing for ' + paClient.name);

    const deliveries = await paClient.call('ontology_follow_links', {
      object: commitment.ref,
      link: 'deliveryVersions',
    });
    assert.equal(deliveries.status, 200, JSON.stringify(deliveries));

    const scopeEv = await paClient.call('ontology_follow_links', {
      object: commitment.ref,
      link: 'scopeEvidence',
    });
    assert.equal(scopeEv.status, 200, JSON.stringify(scopeEv));

    const logs = await paClient.call('ontology_follow_links', {
      object: commitment.ref,
      link: 'stateLogs',
    });
    assert.equal(logs.status, 200, JSON.stringify(logs));

    // Also verify MCP Code Mode execute_ontology composite read
    const codeRead = await paClient.call('execute_ontology', {
      code: `async ({ query }) => {
        const c = await query({ type: 'Commitment', where: { id: '${commitmentRef.id}' } });
        const d = await query({ type: 'DeliverableVersion' });
        const r = await query({ type: 'AcceptanceReview' });
        return { commitmentState: c.items[0]?.properties?.state, currentDeliveryId: c.items[0]?.properties?.currentDeliveryId, deliveryCount: d.items.length, reviewCount: r.items.length };
      }`,
    });
    assert.equal(codeRead.status, 200, JSON.stringify(codeRead));

    const currentDelivery = deliveries.data.find(d => d.ref.id === commitment.properties.currentDeliveryId) ?? null;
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
      deliveries: deliveries.data,
      scopeEvidence: scopeEv.data,
      verificationEvidence: verificationEv,
      review,
      decisionEvidence: decisionEv,
      stateLogs: logs.data,
      codeRead: codeRead.data,
    };
  }

  // Operator submits v1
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

  // 2. Dots / Grok / Hermes read-only consistency via REAL MCP
  const [dotsSnap1, grokSnap1, hermesSnap1] = await Promise.all([
    readSnapshotViaMcp(mcpDots),
    readSnapshotViaMcp(mcpGrok),
    readSnapshotViaMcp(mcpHermes),
  ]);
  assert.equal(dotsSnap1.commitment.properties.state, 'in_review');
  assert.equal(dotsSnap1.commitment.properties.currentDeliveryId, v1Ref.id);
  assert.equal(dotsSnap1.scopeEvidence[0].properties.sourceVersion, 'sow-v1');
  assert.equal(dotsSnap1.verificationEvidence[0].properties.sourceVersion, 'v1-check');
  assert.deepEqual(grokSnap1, dotsSnap1);
  assert.deepEqual(hermesSnap1, dotsSnap1);

  // 3. Read-only PAs (Dots / Grok / Hermes) MUST get 403 on ALL write Actions (HTTP + MCP)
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
    assert.equal(httpDeny.status, 403, `${mcpClient.name} HTTP action should be 403: ${JSON.stringify(httpDeny)}`);

    const mcpDenyAction = await mcpClient.call('apply_ontology_action', {
      action: 'RecordAcceptance',
      requestId: 'deny-mcp-' + mcpClient.name,
      input: acceptanceAttemptInput,
    });
    assert.equal(mcpDenyAction.isError, true, `${mcpClient.name} MCP action should fail`);
    assert.equal(mcpDenyAction.status, 403, `${mcpClient.name} MCP action should be 403: ${JSON.stringify(mcpDenyAction)}`);

    const mcpDenyScenario = await mcpClient.call('create_scenario', {
      requestId: 'deny-scenario-' + mcpClient.name,
      name: 'unauthorized-scenario',
    });
    assert.equal(mcpDenyScenario.isError, true);
    assert.equal(mcpDenyScenario.status, 403, `${mcpClient.name} create_scenario should be 403`);
  }

  // 4. Native Foundry v0.3.0 resource_grants per-Action 403 (NO middleware involved, pure Engine Access.action)
  const isoProj = await mcpIsolatedCurator.call('apply_ontology_action', {
    action: 'RegisterProject',
    requestId: 'iso-project',
    input: { ...projectInput, id: 'iso-project' },
  });
  assert.equal(isoProj.status, 200, JSON.stringify(isoProj));
  const isoCommit = await mcpIsolatedCurator.call('apply_ontology_action', {
    action: 'RecordCommitment',
    requestId: 'iso-commit',
    input: { ...commitmentInput, project: isoProj.data, id: 'iso-commit' },
  });
  assert.equal(isoCommit.status, 200, JSON.stringify(isoCommit));
  const isoCommitData = (await mcpIsolatedCurator.call('query_ontology', {
    query: { type: 'Commitment', where: { id: 'iso-commit' } },
  })).data.items[0];
  const isoV1 = await mcpIsolatedCurator.call('apply_ontology_action', {
    action: 'SubmitDeliverable',
    requestId: 'iso-submit-v1',
    input: {
      commitment: isoCommit.data,
      expectedRevision: isoCommitData.revision,
      version: 'v1',
      name: '隔离区交付 v1',
      artifactRef: 'synthetic:iso/v1',
      verification: source('iso-verify', 'v1'),
    },
  });
  assert.equal(isoV1.status, 200, JSON.stringify(isoV1));
  const isoCommitInReview = (await mcpIsolatedCurator.call('query_ontology', {
    query: { type: 'Commitment', where: { id: 'iso-commit' } },
  })).data.items[0];
  const isoAcceptInput = {
    commitment: isoCommit.data,
    expectedRevision: isoCommitInReview.revision,
    delivery: isoV1.data,
    result: 'accepted',
    reviewer: '隔离区整理助手',
    authorityBasis: '原生 resource_grants 测试',
    decisionEvidence: source('iso-decision', 'v1-decision'),
  };
  // Pure Foundry Engine Access.action() 403 over HTTP
  const nativeHttpDeny = await httpCall('/ontology/actions', {
    action: 'RecordAcceptance',
    requestId: 'iso-deny-http-accept',
    input: isoAcceptInput,
  }, 'token-isolated-curator');
  assert.equal(nativeHttpDeny.status, 403, `Native resource_grants HTTP RecordAcceptance should be 403: ${JSON.stringify(nativeHttpDeny)}`);
  assert.match(String(nativeHttpDeny.data?.error ?? ''), /apply_action/i);

  // Pure Foundry Engine Access.action() 403 over MCP
  const nativeMcpDeny = await mcpIsolatedCurator.call('apply_ontology_action', {
    action: 'RecordAcceptance',
    requestId: 'iso-deny-mcp-accept',
    input: isoAcceptInput,
  });
  assert.equal(nativeMcpDeny.isError, true);
  assert.equal(nativeMcpDeny.status, 403, `Native resource_grants MCP RecordAcceptance should be 403: ${JSON.stringify(nativeMcpDeny)}`);

  // 5. Shared-Owner Controlled Curator PA vs Operator Exclusive RecordAcceptance
  // Curator PA MUST get 403 on RecordAcceptance (both HTTP & MCP), RecordCommitment, and undo_action
  const curatorDenyHttp = await httpCall('/ontology/actions', {
    action: 'RecordAcceptance',
    requestId: 'curator-deny-http-accept',
    input: acceptanceAttemptInput,
  }, 'token-curator');
  assert.equal(curatorDenyHttp.status, 403, JSON.stringify(curatorDenyHttp));

  const curatorDenyMcp = await mcpCurator.call('apply_ontology_action', {
    action: 'RecordAcceptance',
    requestId: 'curator-deny-mcp-accept',
    input: acceptanceAttemptInput,
  });
  assert.equal(curatorDenyMcp.isError, true);
  assert.equal(curatorDenyMcp.status, 403, JSON.stringify(curatorDenyMcp));

  const curatorDenyCommit = await mcpCurator.call('apply_ontology_action', {
    action: 'RecordCommitment',
    requestId: 'curator-deny-commitment',
    input: { ...commitmentInput, id: 'unauthorized-commitment' },
  });
  assert.equal(curatorDenyCommit.isError, true);
  assert.equal(curatorDenyCommit.status, 403, JSON.stringify(curatorDenyCommit));

  const curatorDenyUndo = await mcpCurator.call('ontology_undo_action', {
    originalRequestId: 'op-submit-v1',
    requestId: 'curator-deny-undo',
  });
  assert.equal(curatorDenyUndo.isError, true);
  assert.equal(curatorDenyUndo.status, 403, JSON.stringify(curatorDenyUndo));

  const curatorDenyA2A = await httpCall('/a2a', {
    jsonrpc: '2.0',
    id: 'curator-a2a',
    method: 'SendMessage',
    params: { message: { messageId: 'curator-a2a-1', role: 'ROLE_USER', parts: [{ text: 'unauthorized' }] } },
  }, 'token-curator');
  assert.equal(curatorDenyA2A.status, 403, JSON.stringify(curatorDenyA2A));

  // Operator records needs_changes on v1 so Curator PA can execute an allowed internal delivery action (v2)
  const opChangesRes = await mcpOperator.call('apply_ontology_action', {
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
  });
  assert.equal(opChangesRes.status, 200, JSON.stringify(opChangesRes));

  const afterChanges = (await mcpCurator.call('query_ontology', {
    query: { type: 'Commitment', where: { id: commitmentRef.id } },
  })).data.items[0];
  assert.equal(afterChanges.properties.state, 'needs_changes');

  // Curator PA executes allowlisted internal delivery action (SubmitDeliverable v2) via MCP -> 200
  const curatorV2Res = await mcpCurator.call('apply_ontology_action', {
    action: 'SubmitDeliverable',
    requestId: 'curator-submit-v2',
    input: {
      commitment: commitmentRef,
      expectedRevision: afterChanges.revision,
      version: 'v2',
      name: '验证包 v2（整理助手提交内部修订）',
      artifactRef: 'synthetic:artifact/v2',
      verification: source('internal-verification', 'v2-check'),
    },
  });
  assert.equal(curatorV2Res.status, 200, JSON.stringify(curatorV2Res));
  const v2Ref = curatorV2Res.data;

  // Curator PA still gets 403 if trying to accept its own v2 submission
  const beforeFinalAccept = (await mcpOperator.call('query_ontology', {
    query: { type: 'Commitment', where: { id: commitmentRef.id } },
  })).data.items[0];
  const curatorSelfAccept = await mcpCurator.call('apply_ontology_action', {
    action: 'RecordAcceptance',
    requestId: 'curator-deny-self-accept',
    input: {
      commitment: commitmentRef,
      expectedRevision: beforeFinalAccept.revision,
      delivery: v2Ref,
      result: 'accepted',
      reviewer: '整理助手越权自验',
      authorityBasis: '不应允许',
      decisionEvidence: source('acceptance', 'curator-self-accept'),
    },
  });
  assert.equal(curatorSelfAccept.isError, true);
  assert.equal(curatorSelfAccept.status, 403, JSON.stringify(curatorSelfAccept));

  // Operator executes exclusive RecordAcceptance (accepted on v2) via MCP -> 200
  const opAcceptRes = await mcpOperator.call('apply_ontology_action', {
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
  });
  assert.equal(opAcceptRes.status, 200, JSON.stringify(opAcceptRes));

  // 0.2.0 extended PA checks (automatically exercised when running against MDNCompany 0.2.0+)
  const v020Checks = [];
  if (model.actions.has('RecordWorkItem') && model.actions.has('RecordDecision')) {
    // Curator PA can create & update internal WorkItem, record Dependency, and raise pending Decision
    const wiRes = await mcpCurator.call('apply_ontology_action', {
      action: 'RecordWorkItem',
      requestId: 'curator-workitem-1',
      input: {
        project: projectRef,
        commitment: commitmentRef,
        id: 'pa-wi-1',
        name: '整理交付证据与验收核对表',
        primaryOwner: 'Sonic',
        status: 'in_progress',
      },
    });
    assert.equal(wiRes.status, 200, JSON.stringify(wiRes));
    const wiItem = (await mcpCurator.call('query_ontology', {
      query: { type: 'WorkItem', where: { id: 'pa-wi-1' } },
    })).data.items[0];
    const wiDone = await mcpCurator.call('apply_ontology_action', {
      action: 'UpdateWorkItemStatus',
      requestId: 'curator-workitem-1-done',
      input: { workItem: wiRes.data, expectedRevision: wiItem.revision, status: 'done' },
    });
    assert.equal(wiDone.status, 200, JSON.stringify(wiDone));

    const depRes = await mcpCurator.call('apply_ontology_action', {
      action: 'RecordDependency',
      requestId: 'curator-dep-1',
      input: {
        id: 'pa-dep-1',
        name: '等待客户回执确认',
        kind: 'external_wait',
        blockingTargetType: 'Commitment',
        blockingTargetId: commitmentRef.id,
        reason: '需客户邮件确认收悉',
        project: projectRef,
        blockedCommitment: commitmentRef,
      },
    });
    assert.equal(depRes.status, 200, JSON.stringify(depRes));

    const decRes = await mcpCurator.call('apply_ontology_action', {
      action: 'RecordDecision',
      requestId: 'curator-decision-1',
      input: {
        id: 'pa-dec-1',
        name: '是否开放外部 PA 整理写权限',
        question: '是否允许整理 PA 写入项目工作项？',
        decider: 'Sonic',
        affectedScope: 'MDNCompany PA 接入',
        project: projectRef,
      },
    });
    assert.equal(decRes.status, 200, JSON.stringify(decRes));
    const decItem = (await mcpOperator.call('query_ontology', {
      query: { type: 'Decision', where: { id: 'pa-dec-1' } },
    })).data.items[0];

    // Curator PA MUST get 403 on ResolveDecision & RecordCommercialMilestone
    const curatorDenyResolve = await mcpCurator.call('apply_ontology_action', {
      action: 'ResolveDecision',
      requestId: 'curator-deny-resolve-decision',
      input: {
        decision: decRes.data,
        expectedRevision: decItem.revision,
        status: 'decided',
        decisionOutcome: '越权定案',
        rationale: '不应允许整理 PA 定案',
      },
    });
    assert.equal(curatorDenyResolve.isError, true);
    assert.equal(curatorDenyResolve.status, 403, JSON.stringify(curatorDenyResolve));

    const curatorDenyMilestone = await mcpCurator.call('apply_ontology_action', {
      action: 'RecordCommercialMilestone',
      requestId: 'curator-deny-milestone',
      input: {
        project: projectRef,
        id: 'pa-ms-denied',
        name: '未授权商业节点',
        contractRef: 'synthetic:sow',
        triggerCondition: '验收后开票',
      },
    });
    assert.equal(curatorDenyMilestone.isError, true);
    assert.equal(curatorDenyMilestone.status, 403, JSON.stringify(curatorDenyMilestone));

    // Read-only PAs (Dots / Grok / Hermes) call 0.2.0 read-only executive query Functions and get identical results
    const [dotsPendingDec, grokPendingDec, hermesPendingDec] = await Promise.all([
      mcpDots.call('evaluate_ontology', { function: 'ListPendingDecisions', input: {} }),
      mcpGrok.call('evaluate_ontology', { function: 'ListPendingDecisions', input: {} }),
      mcpHermes.call('evaluate_ontology', { function: 'ListPendingDecisions', input: {} }),
    ]);
    assert.equal(dotsPendingDec.status, 200, JSON.stringify(dotsPendingDec));
    assert.equal(dotsPendingDec.data.count, 1);
    assert.deepEqual(grokPendingDec.data, dotsPendingDec.data);
    assert.deepEqual(hermesPendingDec.data, dotsPendingDec.data);

    const [dotsOverview, grokOverview, hermesOverview] = await Promise.all([
      mcpDots.call('evaluate_ontology', { function: 'GetExecutiveOverview', input: { referenceTime: '2026-11-28T09:00:00Z' } }),
      mcpGrok.call('evaluate_ontology', { function: 'GetExecutiveOverview', input: { referenceTime: '2026-11-28T09:00:00Z' } }),
      mcpHermes.call('evaluate_ontology', { function: 'GetExecutiveOverview', input: { referenceTime: '2026-11-28T09:00:00Z' } }),
    ]);
    assert.equal(dotsOverview.status, 200, JSON.stringify(dotsOverview));
    const stripGeneratedAt = o => ({ ...o, generatedAt: '<normalized>' });
    assert.deepEqual(stripGeneratedAt(grokOverview.data), stripGeneratedAt(dotsOverview.data));
    assert.deepEqual(stripGeneratedAt(hermesOverview.data), stripGeneratedAt(dotsOverview.data));

    // Operator resolves the pending decision -> 200
    const opResolveDec = await mcpOperator.call('apply_ontology_action', {
      action: 'ResolveDecision',
      requestId: 'op-resolve-decision-1',
      input: {
        decision: decRes.data,
        expectedRevision: decItem.revision,
        status: 'decided',
        decisionOutcome: '仅允许白名单内部整理动作，禁止越权验收与定案',
        rationale: '服务端策略门禁验证通过',
      },
    });
    assert.equal(opResolveDec.status, 200, JSON.stringify(opResolveDec));

    v020Checks.push(
      'v020-curator-workitem-dependency-pending-decision-200',
      'v020-curator-resolve-decision-and-milestone-denied-403',
      'v020-readonly-pa-executive-query-functions-consistent-200',
      'v020-operator-resolve-decision-200',
    );
  }

  // 6. Dots / Grok / Hermes post-acceptance consistency check via REAL MCP
  const [dotsSnap2, grokSnap2, hermesSnap2] = await Promise.all([
    readSnapshotViaMcp(mcpDots),
    readSnapshotViaMcp(mcpGrok),
    readSnapshotViaMcp(mcpHermes),
  ]);
  assert.equal(dotsSnap2.commitment.properties.state, 'fulfilled');
  assert.equal(dotsSnap2.commitment.properties.currentDeliveryId, v2Ref.id);
  assert.equal(dotsSnap2.review[0].properties.result, 'accepted');
  assert.equal(dotsSnap2.decisionEvidence[0].properties.sourceVersion, 'review-v2-accepted');
  assert.equal(dotsSnap2.codeRead.reviewCount, 2);
  assert.deepEqual(grokSnap2, dotsSnap2);
  assert.deepEqual(hermesSnap2, dotsSnap2);

  // 7. Operator Audit Readback (Action Log + Edit History executorId attribution)
  const actionLogRes = await mcpOperator.call('ontology_list_action_log', { limit: 20 });
  assert.equal(actionLogRes.status, 200, JSON.stringify(actionLogRes));
  assert.equal(actionLogRes.data.release, published.release);
  const loggedRequestIds = new Set(actionLogRes.data.items.map(item => item.requestId));
  for (const expectedId of ['op-register-project', 'op-record-commitment', 'op-submit-v1', 'op-review-v1-changes', 'curator-submit-v2', 'op-accept-v2']) {
    assert(loggedRequestIds.has(expectedId), `Missing action log entry: ${expectedId}`);
  }

  const editHistoryRes = await mcpOperator.call('ontology_edit_history', {
    object: commitmentRef,
    limit: 20,
  });
  assert.equal(editHistoryRes.status, 200, JSON.stringify(editHistoryRes));
  const historyByRequest = new Map(editHistoryRes.data.items.map(item => [item.requestId, item]));
  assert.deepEqual(historyByRequest.get('curator-submit-v2')?.executor, { kind: 'client', id: 'pa-curator-internal' });
  assert.deepEqual(historyByRequest.get('op-accept-v2')?.executor, { kind: 'client', id: 'sonic-operator' });

  console.log(JSON.stringify({
    status: 'ok',
    ontology: ontologyId,
    version: ontologyVersion,
    release: published.release,
    definitionDigest: model.digest,
    foundryEngineDir: engineDirectory,
    mdnFoundryDir: mdnFoundryDirectory,
    verifiedClients: ['pa-dots-readonly', 'pa-grok-readonly', 'pa-hermes-readonly', 'pa-curator-internal', 'isolated-curator-native', 'sonic-operator'],
    cases: [
      'mcp-multi-pa-read-consistency-pre-acceptance',
      'readonly-pa-write-denied-403-http-and-mcp',
      'native-resource-grants-record-acceptance-denied-403',
      'shared-owner-curator-pa-record-acceptance-denied-403',
      'shared-owner-curator-pa-allowlisted-internal-submit-200',
      'operator-exclusive-record-acceptance-200',
      'mcp-multi-pa-read-consistency-post-acceptance',
      'operator-audit-readback-action-log-and-edit-history-attribution',
      ...v020Checks,
    ],
  }, null, 2));
} finally {
  await Promise.allSettled(mcpClients.map(client => client.close()));
  if (server?.listening) await new Promise(resolve => server.close(resolve));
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
