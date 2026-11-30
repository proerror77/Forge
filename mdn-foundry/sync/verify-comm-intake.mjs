#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  ONTOLOGY_KEY_RE,
  assertLoopbackGatewayUrl,
  buildIngestRequestId,
  buildIntakePlan,
  classifyConversationRules,
  collectAndIngest,
  evaluateUnmatchedGroupPreFilter,
  extractGmailBody,
  matchFoundryEntity,
  resolveJevClassification,
  validateIntakeInputInvariants,
} from './collect-comm-intake.mjs';
import {
  assertNoSensitiveLeakage,
  scanSensitiveLeakage,
} from './sync-crm-state.mjs';
import {
  ALL_SECURITY_GROUPS,
  configureNativeFoundrySecurity,
  createDbPolicyReader,
  createPolicyMiddleware,
  datasourceIngestGrants,
  propertySecurityGrants,
} from '../deploy/resident-host.mjs';

const execFileAsync = promisify(execFile);

const syncDir = dirname(fileURLToPath(import.meta.url));
const foundryDir = resolve(syncDir, '..');
const collectorScriptPath = join(syncDir, 'collect-comm-intake.mjs');
const defaultEngineDir = '/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine';
const seedPath = join(foundryDir, 'data', 'initial-ledger-seed.json');
const engineDirectory = resolve(process.argv[2] ?? defaultEngineDir);

const MEISHE_ORG_ID = 'org-acc_local-310847655db74e5526c8';
const MEISHE_OPP_ID = 'opp-opp_local-3acd9cc8b4166a490690';
const NOVA_ORG_ID = 'org-acc_recvk7RE13eb36';

const RAW_PII_SENTINELS = [
  '13812345678',
  '13900139000',
  'wxid_abc123',
  'ceo@client.com',
  'ops@vendor-api.example',
  'founder@unknown-mfg.example',
  'oc_testchat999',
  'ou_testuser888',
  '99887766@chatroom',
  'secret_token_999',
];

function buildSeedGraph(seed) {
  const organizations = (seed.organizations ?? []).map(org => ({
    ref: { type: 'Organization', id: org.id },
    revision: 1,
    properties: {
      id: org.id,
      name: org.name,
      legalName: org.legalName,
      aliases: org.aliases ?? [],
      orgRole: org.orgRole,
      customerStatus: org.customerStatus,
      partnerType: org.partnerType,
      partnerStatus: org.partnerStatus,
      confirmationState: org.provenance?.confirmationState ?? 'provisional',
    },
  }));

  const persons = (seed.persons ?? []).map(person => ({
    ref: { type: 'Person', id: person.id },
    revision: 1,
    properties: {
      id: person.id,
      name: person.name,
      roleTitle: person.roleTitle,
    },
  }));

  const personOrgIds = new Map();
  for (const person of seed.persons ?? []) {
    const ids = Array.isArray(person.organizationIds)
      ? person.organizationIds
      : person.organizationId
        ? [person.organizationId]
        : [];
    personOrgIds.set(person.id, ids);
  }

  const opportunities = (seed.opportunities ?? []).map(opp => ({
    ref: { type: 'Opportunity', id: opp.id },
    revision: 1,
    properties: {
      id: opp.id,
      name: opp.name,
      stage: opp.stage,
      opportunityType: opp.opportunityType,
    },
  }));

  const opportunityOrgIds = new Map();
  for (const opp of seed.opportunities ?? []) {
    if (opp.organizationId) {
      opportunityOrgIds.set(opp.id, opp.organizationId);
    }
  }

  return { organizations, persons, opportunities, personOrgIds, opportunityOrgIds };
}

function buildFourChannelFixture({ includeGmail = true, gmailError = null } = {}) {
  return {
    channels: {
      wechat: [
        {
          id: 'wx-meishe-01',
          username: 'wxid_abc123',
          peerName: '美设国际物流王总 13812345678',
          occurredAt: '2026-11-30T01:10:00Z',
          messages: [
            {
              id: 'wx-m-1',
              sender: '美设王总',
              text: 'Sonic你好，关于美设国际物流货代报价自动化试点方案，我们希望本周推进报价单确认，联系我 13812345678 或 wxid_abc123，拉群 99887766@chatroom 发 ceo@client.com',
              occurredAt: '2026-11-30T01:10:00Z',
              direction: 'inbound',
            },
          ],
        },
      ],
      feishu_im: [
        {
          id: 'fs-nova-sales-01',
          chatId: 'oc_testchat999',
          peerName: '暖哇科技 NOVA Phase 3 方案讨论',
          partnerNames: ['暖哇负责人'],
          peerIds: ['oc_testchat999', 'ou_testuser888'],
          occurredAt: '2026-11-30T01:20:00Z',
          messages: [
            {
              id: 'fs-m-1',
              sender: '暖哇负责人',
              senderId: 'ou_testuser888',
              text: 'NOVA 这边准备立项 Phase 3 Agent 试点 SOW 与预算评估，请发一下方案报价，资料在 https://docs.example.com/sow?token=secret_token_999&user=ceo@client.com 电话 13812345678',
              occurredAt: '2026-11-30T01:20:00Z',
              direction: 'inbound',
            },
          ],
        },
        {
          id: 'fs-nova-fault-02',
          chatId: 'oc_novafault002',
          peerName: 'NOVA 线上交付支持群',
          partnerNames: ['NOVA 运维'],
          peerIds: ['oc_novafault002', 'ou_novafault002'],
          isGroup: true,
          occurredAt: '2026-11-30T01:25:00Z',
          messages: [
            {
              id: 'fs-m-2',
              sender: 'NOVA 运维',
              senderId: 'ou_novafault002',
              text: '暖哇生产环境接口 503 不可用并且持续报错，请尽快排查线上故障！',
              occurredAt: '2026-11-30T01:25:00Z',
              direction: 'inbound',
            },
          ],
        },
      ],
      feishu_mail: [
        {
          id: 'fmail-supplier-01',
          threadId: 'thread-supplier-01',
          peerName: '外部云厂商客户经理',
          fromAddress: 'ops@vendor-api.example',
          subject: '平台 API 限流与停机维护公告',
          occurredAt: '2026-11-30T01:30:00Z',
          messages: [
            {
              id: 'fm-m-1',
              sender: '外部云厂商',
              text: '尊敬的用户，本周末进行 API 限流配额调整与系统升级维护公告，如有疑问请致电 13900139000',
              occurredAt: '2026-11-30T01:30:00Z',
              direction: 'inbound',
            },
          ],
        },
      ],
      gmail: includeGmail
        ? [
            {
              id: 'gmail-unmatched-01',
              threadId: 'gthread-unknown-01',
              peerName: 'Alex Chen (ceo@client.com)',
              fromAddress: 'founder@unknown-mfg.example',
              subject: 'Inquiry on AI Agent Pilot Proposal & Pricing',
              occurredAt: '2026-11-30T01:40:00Z',
              messages: [
                {
                  id: 'gm-m-1',
                  sender: 'Alex Chen',
                  text: 'Hi Sonic, we want a pilot proposal and quote for our manufacturing workflow automation. Reach me at ceo@client.com or 13812345678.',
                  occurredAt: '2026-11-30T01:40:00Z',
                  direction: 'inbound',
                },
              ],
            },
          ]
        : [],
    },
    ...(gmailError ? { channelErrors: { gmail: gmailError } } : {}),
  };
}

function assertZeroRawPii(text, label) {
  const leaks = scanSensitiveLeakage(text, label);
  assert.deepEqual(leaks, [], `${label} failed scanSensitiveLeakage: ${JSON.stringify(leaks)}`);
  for (const sentinel of RAW_PII_SENTINELS) {
    assert(!text.includes(sentinel), `${label} leaked raw PII sentinel: ${sentinel}`);
  }
}

async function runCollectorCli(args, env = {}) {
  const { stdout } = await execFileAsync(process.execPath, [collectorScriptPath, ...args], {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    env: { ...process.env, ...env },
  });
  assertZeroRawPii(stdout, 'collector_cli_stdout');
  return JSON.parse(stdout);
}

/**
 * Loopback mock Foundry Gateway matching MDNCompany 0.3.0 query & IngestCommunicationIntake contracts.
 */
async function startMockFoundryGateway(graph, expectedToken) {
  const ingestedByRequestId = new Map();
  const ingestedByEntityId = new Map();

  const server = http.createServer(async (req, res) => {
    const auth = req.headers.authorization;
    if (req.url === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', ontologyRelease: 'mock-release-p2' }));
      return;
    }
    if (auth !== `Bearer ${expectedToken}`) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};

    if (req.url === '/ontology/query' && req.method === 'POST') {
      const q = body.query ?? {};
      let items = [];
      if (q.from) {
        const { object, link } = q.from;
        if (object.type === 'Organization' && link === 'people') {
          items = graph.persons.filter(p => (graph.personOrgIds.get(p.ref.id) ?? []).includes(object.id));
        } else if (object.type === 'Opportunity' && link === 'organization') {
          const orgId = graph.opportunityOrgIds.get(object.id);
          items = graph.organizations.filter(o => o.ref.id === orgId);
        }
      } else if (q.type === 'Organization') {
        items = graph.organizations;
      } else if (q.type === 'Person') {
        items = graph.persons;
      } else if (q.type === 'Opportunity') {
        items = graph.opportunities;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ items }));
      return;
    }

    if (req.url === '/ontology/actions' && req.method === 'POST') {
      const { action, requestId, input } = body;
      if (action !== 'IngestCommunicationIntake') {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: `unexpected action ${action}` }));
        return;
      }
      try {
        validateIntakeInputInvariants(input, graph.opportunityOrgIds);
        const expectedReqId = buildIngestRequestId(input.channel, input.sourceId, input.projectKey);
        assert.equal(requestId, expectedReqId, 'requestId mismatch');
      } catch (err) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
        return;
      }
      const entityId = `comm-in-${requestId.slice('comm-intake-'.length)}`;
      if (ingestedByEntityId.has(entityId)) {
        const prev = ingestedByEntityId.get(entityId);
        assert.deepEqual(prev, input, 'idempotent replay payload mismatch');
      } else {
        ingestedByEntityId.set(entityId, input);
      }
      ingestedByRequestId.set(requestId, { entityId, input });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'CommunicationIntake', id: entityId }));
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    baseUrl,
    ingestedByRequestId,
    ingestedByEntityId,
    close: () => new Promise(resolveClose => server.close(resolveClose)),
  };
}

/**
 * Full Gate 8 E2E when IngestCommunicationIntake exists in mdn-foundry/ontology.mjs.
 */
async function runLiveFoundryAutomateE2E(workDir, seed, fixture) {
  assert(existsSync(engineDirectory), `Missing Foundry engine dir: ${engineDirectory}`);
  const fromEngine = rel => import(pathToFileURL(resolve(engineDirectory, rel)).href);
  const engineRequire = createRequire(resolve(engineDirectory, 'apps/gateway/host.js'));
  const importEngineDep = async name => import(pathToFileURL(engineRequire.resolve(name)).href);

  const [
    { loadInstallation },
    { Database },
    { Metadata },
    { Indexing },
    { Automation },
    { ProcessNotifications },
    { Access, businessGrants, setGrants },
    { createHostApp },
    { readConfig },
    expressModule,
    pgModule,
  ] = await Promise.all([
    fromEngine('packages/runtime/installation.js'),
    fromEngine('packages/runtime/database.js'),
    fromEngine('packages/runtime/metadata.js'),
    fromEngine('packages/runtime/indexing.js'),
    fromEngine('packages/runtime/automation.js'),
    fromEngine('packages/runtime/process-notifications.js'),
    fromEngine('packages/runtime/access.js'),
    fromEngine('apps/gateway/host.js'),
    fromEngine('packages/core/config.js'),
    importEngineDep('express'),
    importEngineDep('pg'),
  ]);

  const express = expressModule.default;
  const pg = pgModule.default;

  let containerId = null;
  let db = null;
  let server = null;
  const installDir = join(workDir, 'live-installation');
  const liveFixturePath = join(workDir, 'live-4ch-fixture.json');
  const liveCheckpointPath = join(workDir, 'live-checkpoint.json');
  const emptyOverridesPath = join(workDir, 'live-overrides.json');
  const emptyKnownPath = join(workDir, 'live-known.json');
  await writeFile(liveFixturePath, JSON.stringify(fixture, null, 2), 'utf8');
  await writeFile(emptyOverridesPath, '{}', 'utf8');
  await writeFile(emptyKnownPath, '{"by_wxid":{}}', 'utf8');

  try {
    let url = process.env.MDN_TEST_DATABASE_URL;
    if (!url) {
      containerId = 'mdn-comm-intake-' + randomUUID().slice(0, 12);
      execFileSync(
        'docker',
        [
          'run', '--detach', '--rm',
          '--name', containerId,
          '--publish', '127.0.0.1::5432',
          '--env', 'POSTGRES_PASSWORD=synthetic-only',
          'postgres:17',
        ],
        { stdio: 'ignore' },
      );
      const portMapping = execFileSync('docker', ['port', containerId, '5432/tcp'], { encoding: 'utf8' })
        .trim()
        .split('\n')[0];
      url = `postgres://postgres:synthetic-only@${portMapping}/postgres`;
    }
    const deadline = Date.now() + 60_000;
    for (;;) {
      const probe = new pg.Client({ connectionString: url, connectionTimeoutMillis: 1000 });
      probe.on('error', () => {});
      try {
        await probe.connect();
        await probe.end();
        break;
      } catch (err) {
        await probe.end().catch(() => {});
        if (Date.now() >= deadline) throw err;
        await delay(150);
      }
    }

    const manifest = execFileSync(
      process.execPath,
      [join(foundryDir, 'package-installation.mjs'), engineDirectory, installDir],
      { encoding: 'utf8' },
    ).trim();
    const installation = await loadInstallation(manifest);
    const { model } = installation;
    assert(model.actions.has('IngestCommunicationIntake'), 'Expected IngestCommunicationIntake action in ontology');

    const ontologyId = model.document.id;
    const companyOwner = 'sonic';
    db = new Database(
      url,
      'eigos_comm_' + randomUUID().replaceAll('-', ''),
      installation.runtimeId('mdn-comm-intake-verify'),
    );
    await db.initialize();

    await setGrants(db, companyOwner, [
      ...businessGrants(model),
      ...propertySecurityGrants(ontologyId),
      ...datasourceIngestGrants(ontologyId, model),
      { resource: ontologyId, permission: 'view_definition' },
      { resource: ontologyId, permission: 'edit_definition' },
      { resource: ontologyId, permission: 'manage_definition' },
    ]);
    await configureNativeFoundrySecurity(db, ontologyId, {
      memberships: [{ subject: companyOwner, groups: [...ALL_SECURITY_GROUPS] }],
    });

    const capabilities = installation.assemble(db);
    const metadata = new Metadata(db, ontologyId);
    await metadata.publish(
      model.document,
      capabilities,
      await Access.load(db, { owner: companyOwner, scopes: ['ontology:read', 'ontology:write'] }),
    );
    const indexing = new Indexing(db, metadata);
    const automation = new Automation(db, metadata, capabilities.actions);
    const notifications = new ProcessNotifications(db, metadata);

    const drainIndexing = async () => {
      while (await indexing.runOne()) {
        // drain
      }
    };
    const drainAutomation = async () => {
      let totalSteps = 0;
      for (let round = 0; round < 4; round += 1) {
        await db.query(`UPDATE ${db.schema}.object_rules SET last_scan = NULL WHERE owner = $1`, [companyOwner]);
        let roundWork = 0;
        while (await automation.scanProcessRules()) roundWork += 1;
        while (await automation.scanObjectRules()) roundWork += 1;
        while (await automation.runOne()) {
          roundWork += 1;
          totalSteps += 1;
        }
        while (await notifications.deliverOne()) roundWork += 1;
        if (roundWork === 0) break;
      }
      return totalSteps;
    };

    const matrix = JSON.parse(await readFile(join(foundryDir, 'pa', 'mcp-permissions-matrix.json'), 'utf8'));
    const principals = new Map([
      ['token-operator', { owner: companyOwner, scopes: matrix.profiles.operator.oauthScopes, clientId: 'sonic-operator' }],
      ['token-crm', { owner: companyOwner, scopes: matrix.profiles.crm_sync.oauthScopes, clientId: 'crm-sync-ingest' }],
    ]);
    const verifyToken = async token => {
      const p = principals.get(token);
      if (!p) throw new Error('Invalid token');
      return p;
    };

    const config = readConfig({
      DATABASE_URL: url,
      EIGOS_AUTH_MODE: 'development',
      EIGOS_DEV_TOKEN: 'unused-comm-verify-token-'.repeat(2),
      PUBLIC_URL: 'http://127.0.0.1',
    });
    const gatewayHost = createHostApp(config, db, capabilities, ontologyId, verifyToken);
    const dbReader = createDbPolicyReader(db, gatewayHost.metadata, ontologyId);
    const outerApp = express();
    outerApp.use(express.json({ limit: '2mb' }));
    outerApp.use(
      createPolicyMiddleware(verifyToken, matrix, ontologyId, model.document.version, { dbReader, model }),
    );
    outerApp.use(gatewayHost.app);
    server = outerApp.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const opCall = async (path, body) => {
      const res = await fetch(`${baseUrl}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          authorization: 'Bearer token-operator',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
      const text = await res.text();
      assert.equal(res.status, 200, `${path} expected 200, got ${res.status}: ${text}`);
      return text ? JSON.parse(text) : null;
    };

    // Seed minimal real entities from initial-ledger-seed.json (person-sonic, NOVA, 美设国际物流 + their opps)
    const targetOrgIds = new Set(['org-mandonothing', MEISHE_ORG_ID, NOVA_ORG_ID]);
    const crmOrgRows = [];
    for (const org of seed.organizations ?? []) {
      if (!targetOrgIds.has(org.id)) continue;
      if (org.id.startsWith('org-acc_') || org.id.startsWith('org-par_')) {
        crmOrgRows.push({
          id: org.id,
          name: org.name,
          orgRole: org.orgRole,
          ...(org.aliases?.length ? { aliases: org.aliases } : {}),
          ...(org.customerStatus ? { customerStatus: org.customerStatus } : {}),
          sourceSystem: 'operation_forge_crm',
          sourceId: org.id.replace(/^org-/, ''),
          sourceVersion: 'verify-comm-intake',
          occurredAt: '2026-11-29T00:00:00Z',
        });
      } else {
        await opCall('/ontology/actions', {
          action: 'RegisterOrganization',
          requestId: `seed-comm-org-${org.id}`,
          input: { id: org.id, name: org.name, orgRole: org.orgRole },
        });
      }
    }
    await opCall('/ontology/services/submit_index', {
      source: 'CrmOrganizationSource',
      stream: 'verify-comm-intake-seed',
      offset: 1,
      mode: 'batch',
      observedAt: '2026-11-29T00:00:00Z',
      rows: crmOrgRows,
      deleted: [],
    });
    await drainIndexing();

    await opCall('/ontology/actions', {
      action: 'RegisterPerson',
      requestId: 'seed-comm-person-sonic',
      input: {
        id: 'person-sonic',
        name: 'Sonic',
        organizations: [{ type: 'Organization', id: 'org-mandonothing' }],
      },
    });

    for (const opp of seed.opportunities ?? []) {
      if (!targetOrgIds.has(opp.organizationId)) continue;
      await opCall('/ontology/actions', {
        action: 'RecordOpportunity',
        requestId: `seed-comm-opp-${opp.id}`,
        input: {
          id: opp.id,
          name: opp.name,
          stage: opp.stage,
          ownerPerson: { type: 'Person', id: 'person-sonic' },
          organization: { type: 'Organization', id: opp.organizationId },
          ...(opp.opportunityType ? { opportunityType: opp.opportunityType } : {}),
        },
      });
    }

    // Provision Automate workflows & rules (TriageCommunicationIntakeWorkflow + ProcessCrmSalesSignal)
    const provisionScript = join(foundryDir, 'capabilities', 'provision-advanced-capabilities.mjs');
    try {
      await execFileAsync(
        process.execPath,
        [provisionScript, '--url', baseUrl, '--token', 'token-operator', '--comm-intake-only'],
        { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
      );
    } catch {
      await execFileAsync(
        process.execPath,
        [provisionScript, '--url', baseUrl, '--token', 'token-operator'],
        { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
      );
    }

    // Run real collector CLI --apply via crm-sync token against real policy-protected Gateway!
    const run1 = await runCollectorCli([
      '--apply',
      '--gateway', baseUrl,
      '--token', 'token-crm',
      '--fixture', liveFixturePath,
      '--checkpoint', liveCheckpointPath,
      '--overrides', emptyOverridesPath,
      '--known-contacts', emptyKnownPath,
      '--classifier', 'rules',
    ]);
    assert.equal(run1.status, 'ok', `Live CLI apply failed: ${JSON.stringify(run1)}`);
    assert.equal(run1.executedWrites, 5, `Expected 5 ingested CommunicationIntakes, got ${run1.executedWrites}`);

    // Drain 2-hop Automate (TriageCommunicationIntakeWorkflow -> ProcessCrmSalesSignal)
    const steps = await drainAutomation();
    assert(steps >= 5, `Expected Automate to run triage + sales workflows, steps=${steps}`);

    const intakes = (await opCall('/ontology/query', { query: { type: 'CommunicationIntake' } })).items ?? [];
    assert.equal(intakes.length, 5, `Expected 5 CommunicationIntake objects, got ${intakes.length}`);

    const byChannelRel = new Map(
      intakes.map(i => [`${i.properties.channel}:${i.properties.relationshipClass}`, i]),
    );
    assert.equal(byChannelRel.get('feishu_mail:service')?.properties?.triageState, 'archived_noise');
    assert.equal(byChannelRel.get('wechat:lead')?.properties?.triageState, 'signal_submitted');
    assert.equal(byChannelRel.get('feishu_im:existing_client')?.properties?.triageState, 'signal_submitted');
    assert.equal(byChannelRel.get('feishu_im:delivery_issue')?.properties?.triageState, 'decision_escalated');
    assert.equal(byChannelRel.get('gmail:lead')?.properties?.triageState, 'decision_escalated');

    // Verify 2-hop Automate updated 美设国际物流 existing Opportunity with salesFollowUpOwned=true
    const [meisheOpp] = (
      await opCall('/ontology/query', { query: { type: 'Opportunity', where: { id: MEISHE_OPP_ID } } })
    ).items;
    assert.equal(meisheOpp?.properties?.salesFollowUpOwned, true, 'Meishe opp should be updated by ProcessCrmSalesSignal');
    assert(meisheOpp?.properties?.nextAction, 'Meishe opp should receive sanitized nextAction');
    assertZeroRawPii(JSON.stringify(meisheOpp), 'live_meishe_opp');

    // Verify 2-hop Automate auto-created new active Opportunity for NOVA (did not mutate won/lost opps)
    const novaOpps = (
      await opCall('/ontology/query', {
        query: { type: 'Opportunity', from: { object: { type: 'Organization', id: NOVA_ORG_ID }, link: 'opportunities' } },
      })
    ).items;
    const autoCreatedNovaOpp = novaOpps.find(o => o.ref.id.startsWith('opp-sales-') && o.properties.stage === 'lead');
    assert(autoCreatedNovaOpp, 'Expected new lead Opportunity auto-created under NOVA via 2-hop Automate');

    // Verify escalated Decisions exist for delivery_issue + unmatched gmail lead
    const decisions = (await opCall('/ontology/query', { query: { type: 'Decision', where: { status: 'pending' } } })).items;
    const intakeDecisions = decisions.filter(d => d.ref.id.startsWith('dec-intake-'));
    assert.equal(intakeDecisions.length, 2, `Expected 2 escalated intake Decisions, got ${intakeDecisions.length}`);
    assertZeroRawPii(JSON.stringify(intakes), 'live_communication_intakes');
    assertZeroRawPii(JSON.stringify(intakeDecisions), 'live_intake_decisions');

    // Second run with same checkpoint must skip everything idempotently (0 writes)
    const run2 = await runCollectorCli([
      '--apply',
      '--gateway', baseUrl,
      '--token', 'token-crm',
      '--fixture', liveFixturePath,
      '--checkpoint', liveCheckpointPath,
      '--overrides', emptyOverridesPath,
      '--known-contacts', emptyKnownPath,
      '--classifier', 'rules',
    ]);
    assert.equal(run2.status, 'ok');
    assert.equal(run2.executedWrites, 0);
    assert.equal(run2.skippedCheckpoint, 5);

    // Live PG17 hardening check: unmatched community/lifestyle groups are pre-filtered (and archived cleanly under --include-noise),
    // while matched client group passes through and NOVA delivery_issue stays escalated without false Decisions!
    const polishFixturePath = join(workDir, 'live-polish-fixture.json');
    const polishCheckpointPath = join(workDir, 'live-polish-checkpoint.json');
    const pluginGroupOnlyPath = join(workDir, 'live-plugin-group-only.json');
    const pluginGroupItem = {
      id: 'fs-plugin-qa-01',
      chatId: 'oc_pluginqa001',
      peerName: '多维表格插件交流群',
      partnerNames: ['群友小王'],
      peerIds: ['oc_pluginqa001', 'ou_pluginuser01'],
      isGroup: true,
      occurredAt: '2026-11-30T02:10:00Z',
      messages: [
        {
          id: 'fs-pq-1',
          sender: '群友小王',
          senderId: 'ou_pluginuser01',
          text: '多维表格插件同步接口 503 不可用并且持续报错崩溃，大家遇到过这个线上异常吗？',
          occurredAt: '2026-11-30T02:10:00Z',
          direction: 'inbound',
        },
      ],
    };
    const polishFixture = {
      channels: {
        feishu_im: [pluginGroupItem],
        wechat: [
          {
            id: 'wx-lifestyle-grp-01',
            username: '88776655@chatroom',
            peerName: '泰拳训练门店群',
            isGroup: true,
            occurredAt: '2026-11-30T02:12:00Z',
            messages: [
              {
                id: 'wx-lg-1',
                sender: '教练',
                text: '今晚七点泰拳团课照常开课，门店群福利报名',
                occurredAt: '2026-11-30T02:12:00Z',
                direction: 'inbound',
              },
            ],
          },
          {
            id: 'wx-meishe-grp-01',
            username: '88776644@chatroom',
            peerName: '美设国际物流项目推进群',
            isGroup: true,
            occurredAt: '2026-11-30T02:15:00Z',
            messages: [
              {
                id: 'wx-mg-1',
                sender: '美设项目经理',
                text: '美设国际物流试点报价单和 SOW 确认一下明天拉会评审',
                occurredAt: '2026-11-30T02:15:00Z',
                direction: 'inbound',
              },
            ],
          },
        ],
      },
    };
    await writeFile(polishFixturePath, JSON.stringify(polishFixture, null, 2), 'utf8');
    await writeFile(pluginGroupOnlyPath, JSON.stringify({ channels: { feishu_im: [pluginGroupItem] } }, null, 2), 'utf8');

    const polishDefaultRun = await runCollectorCli([
      '--apply',
      '--gateway', baseUrl,
      '--token', 'token-crm',
      '--fixture', polishFixturePath,
      '--checkpoint', polishCheckpointPath,
      '--overrides', emptyOverridesPath,
      '--known-contacts', emptyKnownPath,
      '--classifier', 'rules',
    ]);
    assert.equal(polishDefaultRun.status, 'ok');
    assert.equal(polishDefaultRun.skippedPreFilter, 2, 'Expected both unmatched community/lifestyle groups pre-filtered');
    assert(
      polishDefaultRun.skippedPreFilterDetails.every(item => item.reason === 'unmatched_community_or_lifestyle_group'),
      `Unexpected pre-filter reasons: ${JSON.stringify(polishDefaultRun.skippedPreFilterDetails)}`,
    );
    assert.equal(polishDefaultRun.executedWrites, 1, 'Matched client WeChat group must pass through');
    assert.equal(polishDefaultRun.executedIngests[0].matchedOrganizationId, MEISHE_ORG_ID);
    await drainAutomation();

    // Even with --include-noise, 多维表格插件交流群 MUST archive as service (archived_noise) and create ZERO Decisions
    const pluginNoiseRun = await runCollectorCli([
      '--apply',
      '--include-noise',
      '--gateway', baseUrl,
      '--token', 'token-crm',
      '--fixture', pluginGroupOnlyPath,
      '--overrides', emptyOverridesPath,
      '--known-contacts', emptyKnownPath,
      '--classifier', 'rules',
    ]);
    assert.equal(pluginNoiseRun.status, 'ok');
    assert.equal(pluginNoiseRun.executedWrites, 1);
    assert.equal(pluginNoiseRun.executedIngests[0].relationshipClass, 'service');
    assert.equal(pluginNoiseRun.executedIngests[0].matchedOrganizationId, null);
    await drainAutomation();

    const pluginIntakeId = pluginNoiseRun.executedIngests[0].resultRef.id;
    const [pluginIntakeObj] = (
      await opCall('/ontology/query', { query: { type: 'CommunicationIntake', where: { id: pluginIntakeId } } })
    ).items;
    assert.equal(pluginIntakeObj?.properties?.relationshipClass, 'service');
    assert.equal(pluginIntakeObj?.properties?.triageState, 'archived_noise');

    const decisionsAfterPolish = (
      await opCall('/ontology/query', { query: { type: 'Decision', where: { status: 'pending' } } })
    ).items.filter(d => d.ref.id.startsWith('dec-intake-'));
    assert.equal(
      decisionsAfterPolish.length,
      2,
      `Unmatched community group must not create false Decision; got ${decisionsAfterPolish.length}`,
    );

    return {
      mode: 'live_pg17_foundry_automate_executed',
      intakesCount: intakes.length,
      automateSteps: steps,
      meisheOppUpdated: true,
      novaNewOppId: autoCreatedNovaOpp.ref.id,
      escalatedDecisionsCount: intakeDecisions.length,
      secondRunIdempotentZeroWrites: true,
      unmatchedCommunityGroupArchivedZeroDecision: true,
      matchedClientGroupPassedThrough: true,
    };
  } finally {
    if (server) await new Promise(resolveClose => server.close(resolveClose));
    if (db) await db.close().catch(() => {});
    if (containerId) {
      try {
        execFileSync('docker', ['rm', '-f', containerId], { stdio: 'ignore' });
      } catch {
        // ignore cleanup
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Main Verification Runner
// ---------------------------------------------------------------------------

const workDir = await mkdtemp(join(tmpdir(), 'mdn-comm-intake-verify-'));
let mockGw = null;

try {
  const seed = JSON.parse(await readFile(seedPath, 'utf8'));
  const seedGraph = buildSeedGraph(seed);
  const emptyOverridesPath = join(workDir, 'empty-overrides.json');
  const emptyKnownPath = join(workDir, 'empty-known.json');
  await writeFile(emptyOverridesPath, '{}', 'utf8');
  await writeFile(emptyKnownPath, '{"by_wxid":{}}', 'utf8');

  // =========================================================================
  // Suite A: 4-Channel Fixture Parsing, PII Stripping, MIME Decode & Loopback Guard
  // =========================================================================
  assert.equal(assertLoopbackGatewayUrl('http://127.0.0.1:4780'), 'http://127.0.0.1:4780');
  assert.throws(() => assertLoopbackGatewayUrl('https://127.0.0.1:4780'));
  assert.throws(() => assertLoopbackGatewayUrl('http://localhost:4780'));
  assert.throws(() => assertLoopbackGatewayUrl('http://192.168.1.10:4780'));

  // Gmail MIME base64url + quoted reply + HTML stripping checks
  const plainGmailPayload = {
    mimeType: 'multipart/alternative',
    parts: [
      {
        mimeType: 'text/plain',
        body: {
          data: Buffer.from(
            'Hi Sonic, let us proceed with the pilot SOW.\n\nOn Mon, Nov 30, 2026 Alex wrote:\n> Old quoted body 13812345678',
            'utf8',
          ).toString('base64url'),
        },
      },
    ],
  };
  const decodedPlain = extractGmailBody(plainGmailPayload);
  assert(decodedPlain.includes('proceed with the pilot SOW'));
  assert(!decodedPlain.includes('Old quoted body'), 'Quoted reply must be stripped');

  const htmlGmailPayload = {
    mimeType: 'text/html',
    body: {
      data: Buffer.from(
        '<div><script>alert(1)</script><p>Need pricing &amp; proposal</p><blockquote>quoted history</blockquote></div>',
        'utf8',
      ).toString('base64url'),
    },
  };
  const decodedHtml = extractGmailBody(htmlGmailPayload);
  assert.equal(decodedHtml, 'Need pricing & proposal');

  const fixtureA = { ...buildFourChannelFixture(), graph: seedGraph };
  const fixtureAPath = join(workDir, 'fixture-a.json');
  await writeFile(fixtureAPath, JSON.stringify(fixtureA, null, 2), 'utf8');

  const dryRunA = await runCollectorCli([
    '--dry-run',
    '--fixture', fixtureAPath,
    '--overrides', emptyOverridesPath,
    '--known-contacts', emptyKnownPath,
    '--classifier', 'rules',
  ]);
  assert.equal(dryRunA.status, 'ok');
  assert.equal(dryRunA.mode, 'dry-run');
  assert.equal(dryRunA.executedWrites, 0);
  assert.deepEqual(dryRunA.collectedCountsByChannel, {
    wechat: 1,
    feishu_im: 2,
    feishu_mail: 1,
    gmail: 1,
  });
  assert.equal(dryRunA.plannedCount, 5);
  assertZeroRawPii(JSON.stringify(dryRunA), 'suite_a_report');

  for (const item of dryRunA.plannedPayloads) {
    assert(ONTOLOGY_KEY_RE.test(item.input.projectKey), `Invalid projectKey: ${item.input.projectKey}`);
    assert(/^peer-[0-9a-f]{16}$/.test(item.input.peerFingerprint), `Invalid peerFingerprint: ${item.input.peerFingerprint}`);
    assert(ONTOLOGY_KEY_RE.test(item.input.peerFingerprint));
    assert.equal(
      item.requestId,
      buildIngestRequestId(item.input.channel, item.input.sourceId, item.input.projectKey),
    );
    validateIntakeInputInvariants(item.input, seedGraph.opportunityOrgIds);
  }

  // =========================================================================
  // Suite B: Deterministic Overrides + Frozen Archive + Bulk Mail + Supplier Announcements
  // =========================================================================
  const overridesBPath = join(workDir, 'overrides-b.json');
  const knownBPath = join(workDir, 'known-b.json');
  await writeFile(
    overridesBPath,
    JSON.stringify({
      'wx:wxid_spam_promo': { rel: 'ads', why: '群发推销号', at: '2026-11-01' },
    }),
    'utf8',
  );
  await writeFile(
    knownBPath,
    JSON.stringify({
      by_wxid: {
        wxid_old_friend: { name: '老同学', rel: 'friend', archive: true, why: '私交朋友' },
      },
    }),
    'utf8',
  );

  const fixtureB = {
    channels: {
      wechat: [
        {
          id: 'b-ov-1',
          username: 'wxid_spam_promo',
          peerName: '茅台直供',
          occurredAt: '2026-11-30T02:00:00Z',
          messages: [{ id: 'm1', text: '年底特惠茅台团购' }],
        },
        {
          id: 'b-known-2',
          username: 'wxid_old_friend',
          peerName: '老同学',
          occurredAt: '2026-11-30T02:01:00Z',
          messages: [{ id: 'm2', text: '周末一起吃顿饭' }],
        },
        {
          id: 'b-lawyer-3',
          username: 'wxid_lawyer_001',
          peerName: '魏蕙玲律师',
          occurredAt: '2026-11-30T02:02:00Z',
          messages: [{ id: 'm3', text: '合同审查意见已发' }],
        },
      ],
      feishu_im: [
        {
          id: 'b-colleague-4',
          chatId: 'oc_internal_qi',
          peerName: '飞书单聊·Qi',
          partnerNames: ['Qi'],
          occurredAt: '2026-11-30T02:03:00Z',
          messages: [{ id: 'm4', sender: 'Qi', text: '下午内部同步一下进度' }],
        },
      ],
      feishu_mail: [
        {
          id: 'b-cursor-5',
          threadId: 'th-cursor-5',
          peerName: 'Cursor Billing',
          fromAddress: 'no-reply@cursor.com',
          subject: 'Your monthly billing statement',
          occurredAt: '2026-11-30T02:04:00Z',
          messages: [{ id: 'm5', text: 'Invoice available for download' }],
        },
        {
          id: 'b-supplier-6',
          threadId: 'th-supplier-6',
          peerName: 'API 供应商客户经理',
          fromAddress: 'account@external-api.example',
          subject: '服务通知：接口限流策略调整与维护公告',
          occurredAt: '2026-11-30T02:05:00Z',
          messages: [{ id: 'm6', text: '下周二凌晨例行停机维护公告及限流调整通知' }],
        },
      ],
      gmail: [
        {
          id: 'b-aliyun-7',
          threadId: 'th-aliyun-7',
          peerName: '阿里云告警',
          fromAddress: 'noreply@aliyun.com',
          subject: '云监控告警与账单通知',
          headers: { 'list-unsubscribe': '<mailto:unsub@aliyun.com>' },
          occurredAt: '2026-11-30T02:06:00Z',
          messages: [{ id: 'm7', text: '您的账单通知已生成' }],
        },
      ],
    },
  };
  const fixtureBPath = join(workDir, 'fixture-b.json');
  await writeFile(fixtureBPath, JSON.stringify(fixtureB, null, 2), 'utf8');

  const dryRunBDefault = await runCollectorCli([
    '--dry-run',
    '--fixture', fixtureBPath,
    '--overrides', overridesBPath,
    '--known-contacts', knownBPath,
    '--classifier', 'rules',
  ]);
  assert.equal(dryRunBDefault.skippedPreFilter, 6, 'Expected 6 pre-known noise items skipped by default');
  assert.equal(dryRunBDefault.plannedCount, 1, 'Newly classified supplier announcement must pass through for Automate archival');
  assert.equal(dryRunBDefault.plannedPayloads[0].input.relationshipClass, 'service');
  assert.equal(dryRunBDefault.plannedPayloads[0].input.sellerSide, false);
  assert.equal(dryRunBDefault.plannedPayloads[0].input.actionableSales, false);

  const dryRunBIncludeNoise = await runCollectorCli([
    '--dry-run',
    '--include-noise',
    '--fixture', fixtureBPath,
    '--overrides', overridesBPath,
    '--known-contacts', knownBPath,
    '--classifier', 'rules',
  ]);
  assert.equal(dryRunBIncludeNoise.skippedPreFilter, 0);
  assert.equal(dryRunBIncludeNoise.plannedCount, 7, '--include-noise must include all 7 items so Automate archives them');
  for (const item of dryRunBIncludeNoise.plannedPayloads) {
    assert.equal(item.input.sellerSide, false);
    assert.equal(item.input.actionableSales, false);
  }

  // =========================================================================
  // Suite C: Live Graph Entity Matching (美设国际物流 org-acc_local-* + NOVA + Unmatched/Ambiguous)
  // =========================================================================
  const mockToken = 'verify-mock-crm-sync-token-0001';
  mockGw = await startMockFoundryGateway(seedGraph, mockToken);

  const fixtureCPath = join(workDir, 'fixture-c.json');
  await writeFile(fixtureCPath, JSON.stringify(buildFourChannelFixture(), null, 2), 'utf8');

  const dryRunC = await runCollectorCli([
    '--dry-run',
    '--gateway', mockGw.baseUrl,
    '--token', mockToken,
    '--fixture', fixtureCPath,
    '--overrides', emptyOverridesPath,
    '--known-contacts', emptyKnownPath,
    '--classifier', 'rules',
  ]);
  assert.equal(dryRunC.gatewayConnected, true);
  assert.equal(dryRunC.plannedCount, 5);

  const byChannelAndRel = new Map(
    dryRunC.plannedPayloads.map(p => [`${p.input.channel}:${p.input.relationshipClass}`, p.input]),
  );

  // 1) 美设国际物流 -> org-acc_local-* + active opp + targetOpportunityRevision=1
  const meishePayload = byChannelAndRel.get('wechat:lead');
  assert(meishePayload, 'Expected wechat:lead payload for 美设国际物流');
  assert.equal(meishePayload.matchedOrganization?.id, MEISHE_ORG_ID);
  assert.equal(meishePayload.matchedOpportunity?.id, MEISHE_OPP_ID);
  assert.equal(meishePayload.targetOpportunityRevision, 1);
  assert.equal(meishePayload.sellerSide, true);
  assert.equal(meishePayload.actionableSales, true);
  assert(meishePayload.confidence >= 70);
  assert(meishePayload.proposedNextAction);

  // 2) NOVA Phase 3 sales -> org-acc_recvk7RE13eb36, NO terminal won/lost opp attached, NO targetOpportunityRevision
  const novaSalesPayload = byChannelAndRel.get('feishu_im:existing_client');
  assert(novaSalesPayload, 'Expected feishu_im:existing_client payload for NOVA');
  assert.equal(novaSalesPayload.matchedOrganization?.id, NOVA_ORG_ID);
  assert.equal(novaSalesPayload.matchedOpportunity, undefined, 'Must not attach terminal won/lost opp');
  assert.equal(novaSalesPayload.targetOpportunityRevision, undefined);
  assert.equal(novaSalesPayload.sellerSide, true);
  assert.equal(novaSalesPayload.actionableSales, true);
  assert(novaSalesPayload.confidence >= 70);

  // 3) NOVA production fault -> delivery_issue
  const novaFaultPayload = byChannelAndRel.get('feishu_im:delivery_issue');
  assert(novaFaultPayload, 'Expected feishu_im:delivery_issue payload for NOVA');
  assert.equal(novaFaultPayload.matchedOrganization?.id, NOVA_ORG_ID);
  assert.equal(novaFaultPayload.sellerSide, false);
  assert.equal(novaFaultPayload.actionableSales, false);

  // 4) Unmatched Gmail lead -> no matchedOrganization / matchedOpportunity
  const unmatchedPayload = byChannelAndRel.get('gmail:lead');
  assert(unmatchedPayload, 'Expected gmail:lead payload');
  assert.equal(unmatchedPayload.matchedOrganization, undefined);
  assert.equal(unmatchedPayload.matchedOpportunity, undefined);
  assert.equal(unmatchedPayload.targetOpportunityRevision, undefined);

  // 5) Ambiguous tie entity match unit check
  const tieGraph = {
    organizations: [
      { ref: { type: 'Organization', id: 'org-tie-a' }, revision: 1, properties: { name: 'AlphaCorp', orgRole: 'prospect' } },
      { ref: { type: 'Organization', id: 'org-tie-b' }, revision: 1, properties: { name: 'BetaCorp', orgRole: 'prospect' } },
    ],
    persons: [],
    opportunities: [],
    personOrgIds: new Map(),
    opportunityOrgIds: new Map(),
  };
  const tieConv = {
    channel: 'feishu_im',
    rawKey: 'fs:oc_tie_01',
    peerName: 'AlphaCorp BetaCorp 联合沟通',
    subject: 'AlphaCorp BetaCorp 合作咨询',
    messages: [{ id: 'm1', text: '咨询联合试点方案报价' }],
    peerIds: ['oc_tie_01'],
    peerDomains: [],
  };
  const tieMatch = matchFoundryEntity(tieConv, tieGraph);
  assert.equal(tieMatch.ambiguous, true);
  assert.equal(tieMatch.matchedOrganization, null);
  const tieClass = classifyConversationRules(tieConv, tieMatch);
  assert.equal(tieClass.relationshipClass, 'ambiguous');
  assert(tieClass.confidence < 70);

  // =========================================================================
  // Suite D: Partial Channel Failure Preserves Failed Channel Watermark + Idempotent Checkpoint
  // =========================================================================
  const checkpointPath = join(workDir, 'comm-intake-checkpoint.json');
  const fixturePartialFailPath = join(workDir, 'fixture-partial-fail.json');
  await writeFile(
    fixturePartialFailPath,
    JSON.stringify(buildFourChannelFixture({ includeGmail: false, gmailError: 'gws_bridge network timeout' }), null, 2),
    'utf8',
  );

  // Run 1: gmail fails, wechat/feishu_im/feishu_mail succeed -> 4 writes, gmail watermark NOT advanced
  const applyRun1 = await runCollectorCli([
    '--apply',
    '--gateway', mockGw.baseUrl,
    '--token', mockToken,
    '--fixture', fixturePartialFailPath,
    '--checkpoint', checkpointPath,
    '--overrides', emptyOverridesPath,
    '--known-contacts', emptyKnownPath,
    '--classifier', 'rules',
  ]);
  assert.equal(applyRun1.status, 'partial_error');
  assert(applyRun1.channelErrors.gmail, 'Expected gmail error recorded');
  assert.equal(applyRun1.executedWrites, 4);

  const cpAfterRun1 = JSON.parse(await readFile(checkpointPath, 'utf8'));
  assertZeroRawPii(JSON.stringify(cpAfterRun1), 'checkpoint_after_run1');
  assert(cpAfterRun1.channels.wechat?.lastCollectedAt, 'wechat watermark must advance');
  assert(cpAfterRun1.channels.feishu_im?.lastCollectedAt, 'feishu_im watermark must advance');
  assert(cpAfterRun1.channels.feishu_mail?.lastCollectedAt, 'feishu_mail watermark must advance');
  assert.equal(cpAfterRun1.channels.gmail, undefined, 'failed gmail channel watermark MUST NOT advance');

  // Run 2: gmail recovers while other 3 channels are unchanged -> 4 skipped by checkpoint, 1 new write (gmail)
  const applyRun2 = await runCollectorCli([
    '--apply',
    '--gateway', mockGw.baseUrl,
    '--token', mockToken,
    '--fixture', fixtureCPath,
    '--checkpoint', checkpointPath,
    '--overrides', emptyOverridesPath,
    '--known-contacts', emptyKnownPath,
    '--classifier', 'rules',
  ]);
  assert.equal(applyRun2.status, 'ok');
  assert.equal(applyRun2.skippedCheckpoint, 4, 'Healthy unchanged channels must be skipped by checkpoint');
  assert.equal(applyRun2.executedWrites, 1, 'Only recovered gmail message should be ingested');
  assert.equal(applyRun2.executedIngests[0].channel, 'gmail');

  const cpAfterRun2 = JSON.parse(await readFile(checkpointPath, 'utf8'));
  assert(cpAfterRun2.channels.gmail?.lastCollectedAt, 'recovered gmail watermark must now advance');

  // Run 3: repeat identical fixture -> 0 writes, 5 skipped by checkpoint
  const applyRun3 = await runCollectorCli([
    '--apply',
    '--gateway', mockGw.baseUrl,
    '--token', mockToken,
    '--fixture', fixtureCPath,
    '--checkpoint', checkpointPath,
    '--overrides', emptyOverridesPath,
    '--known-contacts', emptyKnownPath,
    '--classifier', 'rules',
  ]);
  assert.equal(applyRun3.status, 'ok');
  assert.equal(applyRun3.executedWrites, 0);
  assert.equal(applyRun3.skippedCheckpoint, 5);

  // Run 4: new message appended to existing 美设 WeChat thread -> digest changes -> 1 new write with fresh sourceId
  const fixtureUpdated = buildFourChannelFixture();
  fixtureUpdated.channels.wechat[0].messages.push({
    id: 'wx-m-2',
    sender: '美设王总',
    text: '补充：下周三上午方便拉会评审 SOW 报价吗？',
    occurredAt: '2026-11-30T03:00:00Z',
    direction: 'inbound',
  });
  fixtureUpdated.channels.wechat[0].occurredAt = '2026-11-30T03:00:00Z';
  const fixtureUpdatedPath = join(workDir, 'fixture-updated.json');
  await writeFile(fixtureUpdatedPath, JSON.stringify(fixtureUpdated, null, 2), 'utf8');

  const applyRun4 = await runCollectorCli([
    '--apply',
    '--gateway', mockGw.baseUrl,
    '--token', mockToken,
    '--fixture', fixtureUpdatedPath,
    '--checkpoint', checkpointPath,
    '--overrides', emptyOverridesPath,
    '--known-contacts', emptyKnownPath,
    '--classifier', 'rules',
  ]);
  assert.equal(applyRun4.status, 'ok');
  assert.equal(applyRun4.skippedCheckpoint, 4);
  assert.equal(applyRun4.executedWrites, 1);
  assert.equal(applyRun4.executedIngests[0].channel, 'wechat');
  assert.equal(mockGw.ingestedByRequestId.size, 6);

  await mockGw.close();
  mockGw = null;

  // =========================================================================
  // Suite F: Production Hardening Refinements (delivery_issue org guard, group pre-filter, Gmail metadata-first/concurrency=4, wx history fallback)
  // =========================================================================

  // F1: delivery_issue strictly requires matchedOrganization (rules + Jev structured integration)
  const pluginQaConv = {
    channel: 'feishu_im',
    rawKey: 'fs:oc_plugin_qa_unit',
    rawSourceRef: 'oc_plugin_qa_unit',
    occurredAt: '2026-11-30T03:00:00Z',
    peerName: '多维表格插件交流群',
    subject: '多维表格插件交流群',
    peerIds: ['oc_plugin_qa_unit'],
    peerDomains: [],
    isGroup: true,
    messages: [
      {
        id: 'pq-1',
        sender: '路人甲',
        text: '请问这个多维表格插件导入数据 503 不可用且持续报错崩溃怎么排查？',
        occurredAt: '2026-11-30T03:00:00Z',
        direction: 'inbound',
      },
    ],
  };
  const pluginQaMatch = matchFoundryEntity(pluginQaConv, seedGraph);
  assert.equal(pluginQaMatch.matchedOrganization, null);
  assert.equal(pluginQaMatch.matchedOpportunity, null);

  const pluginQaRuleClass = classifyConversationRules(pluginQaConv, pluginQaMatch);
  assert.notEqual(pluginQaRuleClass.relationshipClass, 'delivery_issue', 'Unmatched community group MUST NOT emit delivery_issue');
  assert.equal(pluginQaRuleClass.relationshipClass, 'service');
  assert.equal(pluginQaRuleClass.sellerSide, false);
  assert.equal(pluginQaRuleClass.actionableSales, false);

  const jevDowngradedExplicit = resolveJevClassification(
    { conv: pluginQaConv, match: pluginQaMatch },
    { relChoice: 'delivery_issue', relConf: 0.88, sellerVal: 0.12, oppVal: 0.05, deliveryVal: 0.91 },
  );
  assert.notEqual(jevDowngradedExplicit.relationshipClass, 'delivery_issue');
  assert.equal(jevDowngradedExplicit.relationshipClass, 'service');
  assert.equal(jevDowngradedExplicit.sellerSide, false);
  assert.equal(jevDowngradedExplicit.actionableSales, false);

  const jevUnmatchedHighDelivery = resolveJevClassification(
    { conv: pluginQaConv, match: pluginQaMatch },
    { relChoice: 'unknown', relConf: 0.72, sellerVal: 0.2, oppVal: 0.1, deliveryVal: 0.86 },
  );
  assert.notEqual(jevUnmatchedHighDelivery.relationshipClass, 'delivery_issue');
  assert.equal(jevUnmatchedHighDelivery.relationshipClass, 'unknown');
  assert.equal(jevUnmatchedHighDelivery.sellerSide, false);

  const novaOrgObj = seedGraph.organizations.find(o => o.ref.id === NOVA_ORG_ID);
  assert(novaOrgObj, 'Expected NOVA org in seed graph');
  const novaDeliveryConv = {
    channel: 'feishu_im',
    rawKey: 'fs:oc_nova_delivery_unit',
    rawSourceRef: 'oc_nova_delivery_unit',
    occurredAt: '2026-11-30T03:05:00Z',
    peerName: 'NOVA 线上交付支持群',
    subject: 'NOVA 线上交付支持群',
    peerIds: ['oc_nova_delivery_unit'],
    peerDomains: [],
    isGroup: true,
    messages: [
      {
        id: 'nd-1',
        sender: 'NOVA 运维',
        text: '暖哇生产环境服务中断报错 503 不可用，请立刻排查！',
        occurredAt: '2026-11-30T03:05:00Z',
        direction: 'inbound',
      },
    ],
  };
  const novaDeliveryMatch = matchFoundryEntity(novaDeliveryConv, seedGraph);
  assert.equal(novaDeliveryMatch.matchedOrganization?.ref?.id, NOVA_ORG_ID);
  const novaDeliveryRuleClass = classifyConversationRules(novaDeliveryConv, novaDeliveryMatch);
  assert.equal(novaDeliveryRuleClass.relationshipClass, 'delivery_issue');
  assert.equal(novaDeliveryRuleClass.sellerSide, false);
  const novaDeliveryJevClass = resolveJevClassification(
    { conv: novaDeliveryConv, match: novaDeliveryMatch },
    { relChoice: 'existing_client', relConf: 0.85, sellerVal: 0.6, oppVal: 0.15, deliveryVal: 0.8 },
  );
  assert.equal(novaDeliveryJevClass.relationshipClass, 'delivery_issue');
  assert.equal(novaDeliveryJevClass.sellerSide, false);
  assert.equal(novaDeliveryJevClass.actionableSales, false);

  // F2: Layer 1 pre-filter for unmatched community/lifestyle/WeChat groups vs matched client groups & strong-sales WeChat groups
  const fdeClientOrgId = 'org-acc_recvvnHKh3otnR';
  const groupCases = [
    pluginQaConv,
    {
      channel: 'wechat',
      rawKey: 'wx:77112233@chatroom',
      rawSourceRef: '77112233@chatroom',
      occurredAt: '2026-11-30T03:06:00Z',
      peerName: 'Muay Thai 泰拳门店群',
      subject: 'Muay Thai 泰拳门店群',
      peerIds: ['77112233@chatroom'],
      peerDomains: [],
      isGroup: true,
      messages: [{ id: 'g1', text: '周六泰拳课报名接龙', occurredAt: '2026-11-30T03:06:00Z', direction: 'inbound' }],
    },
    {
      channel: 'wechat',
      rawKey: 'wx:77112234@chatroom',
      rawSourceRef: '77112234@chatroom',
      occurredAt: '2026-11-30T03:07:00Z',
      peerName: '周末老友闲聊群',
      subject: '周末老友闲聊群',
      peerIds: ['77112234@chatroom'],
      peerDomains: [],
      isGroup: true,
      messages: [{ id: 'g2', text: '下周去哪聚会呀', occurredAt: '2026-11-30T03:07:00Z', direction: 'inbound' }],
    },
    {
      channel: 'feishu_im',
      rawKey: 'fs:oc_supplier_api_relay',
      rawSourceRef: 'oc_supplier_api_relay',
      occurredAt: '2026-11-30T03:08:00Z',
      peerName: '直连｜API中转客服群',
      subject: '直连｜API中转客服群',
      peerIds: ['oc_supplier_api_relay'],
      peerDomains: [],
      isGroup: true,
      messages: [{ id: 'g3', text: '线路已恢复正常', occurredAt: '2026-11-30T03:08:00Z', direction: 'inbound' }],
    },
    {
      channel: 'wechat',
      rawKey: 'wx:77112235@chatroom',
      rawSourceRef: '77112235@chatroom',
      occurredAt: '2026-11-30T03:09:00Z',
      peerName: '新制造AI试点对接群',
      subject: '新制造AI试点对接群',
      peerIds: ['77112235@chatroom'],
      peerDomains: [],
      isGroup: true,
      messages: [
        { id: 'g4', text: '请尽快发一下报价单和 SOW 合同，我们本周准备立项', occurredAt: '2026-11-30T03:09:00Z', direction: 'inbound' },
      ],
    },
    {
      channel: 'wechat',
      rawKey: 'wx:77112236@chatroom',
      rawSourceRef: '77112236@chatroom',
      occurredAt: '2026-11-30T03:10:00Z',
      peerName: 'FDE✘project',
      subject: 'FDE✘project',
      peerIds: ['77112236@chatroom'],
      peerDomains: [],
      isGroup: true,
      messages: [
        { id: 'g5', text: '长沙烟火工厂这边想推进一下二期 AI 试点方案报价', occurredAt: '2026-11-30T03:10:00Z', direction: 'inbound' },
      ],
    },
    novaDeliveryConv,
  ];

  const groupPreFilterDirect = evaluateUnmatchedGroupPreFilter(groupCases[1], {
    matchedOrganization: null,
    matchedOpportunity: null,
    ambiguous: false,
  });
  assert.equal(groupPreFilterDirect.matched, true);
  assert.equal(groupPreFilterDirect.reasonCode, 'unmatched_community_or_lifestyle_group');

  const groupPlanDefault = await buildIntakePlan({
    conversations: groupCases,
    graph: seedGraph,
    includeNoise: false,
    classifier: 'rules',
    allowRemoteJev: false,
  });
  assert.equal(groupPlanDefault.skippedPreFilter.length, 4, 'Expected 4 unmatched community/lifestyle/WeChat groups pre-filtered');
  assert(
    groupPlanDefault.skippedPreFilter.every(s => s.reason === 'unmatched_community_or_lifestyle_group'),
    `Expected unmatched_community_or_lifestyle_group reason for all 4: ${JSON.stringify(groupPlanDefault.skippedPreFilter)}`,
  );
  assert.equal(groupPlanDefault.planned.length, 3, 'Expected 3 surviving groups (strong-sales WeChat + FDE client + NOVA delivery)');
  assert(
    groupPlanDefault.planned.some(p => p.input.matchedOrganization?.id === fdeClientOrgId),
    'Matched client group FDE✘project must pass through',
  );
  assert(
    groupPlanDefault.planned.some(
      p => p.input.matchedOrganization?.id === NOVA_ORG_ID && p.input.relationshipClass === 'delivery_issue',
    ),
    'Matched NOVA group reporting delivery fault must remain delivery_issue',
  );
  assert(
    groupPlanDefault.planned.some(
      p => p.input.channel === 'wechat' && p.input.matchedOrganization === undefined && p.input.relationshipClass === 'lead',
    ),
    'Unmatched WeChat group with strong sales keywords (报价/SOW/合同/立项) must pass through as lead',
  );

  const groupPlanIncludeNoise = await buildIntakePlan({
    conversations: groupCases,
    graph: seedGraph,
    includeNoise: true,
    classifier: 'rules',
    allowRemoteJev: false,
  });
  assert.equal(groupPlanIncludeNoise.skippedPreFilter.length, 0, '--include-noise must override group pre-filter');
  assert.equal(groupPlanIncludeNoise.planned.length, 7);
  const pluginPlannedUnderNoise = groupPlanIncludeNoise.planned.find(p => p.input.peerLabel.includes('多维表格插件交流群'));
  assert(pluginPlannedUnderNoise, 'Expected 多维表格插件交流群 in --include-noise plan');
  assert.equal(pluginPlannedUnderNoise.input.relationshipClass, 'service');
  assert.equal(pluginPlannedUnderNoise.input.sellerSide, false);

  // F3: Gmail metadata-first pre-filter + bounded concurrency (4)
  const mockGmailLogPath = join(workDir, 'mock-gmail-calls.jsonl');
  const mockGmailBridgePath = join(workDir, 'mock_gws_bridge.py');
  await writeFile(
    mockGmailBridgePath,
    `#!/usr/bin/env python3
import base64, json, os, sys, time

log_path = os.environ["MOCK_GMAIL_LOG"]
args = sys.argv[1:]
params = json.loads(args[args.index("--params") + 1]) if "--params" in args else {}
now_ms = int(time.time() * 1000)
old_ms = now_ms - 72 * 3600 * 1000

def b64u(s):
    return base64.urlsafe_b64encode(s.encode("utf-8")).decode("ascii").rstrip("=")

MESSAGES = {
    "gm_draft": {"id": "gm_draft", "threadId": "th_draft", "labelIds": ["DRAFT"], "internalDate": str(now_ms - 1000), "headers": [{"name": "From", "value": "alice@client.example"}, {"name": "Subject", "value": "Draft proposal"}]},
    "gm_spam": {"id": "gm_spam", "threadId": "th_spam", "labelIds": ["SPAM"], "internalDate": str(now_ms - 1000), "headers": [{"name": "From", "value": "promo@spam.example"}, {"name": "Subject", "value": "Spam"}]},
    "gm_old": {"id": "gm_old", "threadId": "th_old", "labelIds": ["INBOX"], "internalDate": str(old_ms), "headers": [{"name": "From", "value": "old@client.example"}, {"name": "Subject", "value": "Old inquiry"}]},
    "gm_bulk_sender": {"id": "gm_bulk_sender", "threadId": "th_bulk1", "labelIds": ["INBOX"], "internalDate": str(now_ms - 1000), "headers": [{"name": "From", "value": "no-reply@cursor.com"}, {"name": "Subject", "value": "Monthly invoice"}]},
    "gm_bulk_list": {"id": "gm_bulk_list", "threadId": "th_bulk2", "labelIds": ["INBOX"], "internalDate": str(now_ms - 1000), "headers": [{"name": "From", "value": "news@vendor.example"}, {"name": "Subject", "value": "Product update"}, {"name": "List-Unsubscribe", "value": "<mailto:unsub@vendor.example>"}]},
    "gm_real_1": {"id": "gm_real_1", "threadId": "th_real1", "labelIds": ["INBOX"], "internalDate": str(now_ms - 3000), "headers": [{"name": "From", "value": "Jane Doe <jane@acme-mfg.example>"}, {"name": "To", "value": "sonic@mandonothing.com"}, {"name": "Subject", "value": "Pilot Proposal Inquiry"}], "body": "Hi Sonic, please share a pilot proposal and quote."},
    "gm_real_2": {"id": "gm_real_2", "threadId": "th_real2", "labelIds": ["INBOX"], "internalDate": str(now_ms - 2000), "headers": [{"name": "From", "value": "Bob Lin <bob@beta-tech.example>"}, {"name": "To", "value": "sonic@mandonothing.com"}, {"name": "Subject", "value": "Agent SOW Follow-up"}], "body": "Ready to review SOW next week."},
    "gm_real_3": {"id": "gm_real_3", "threadId": "th_real3", "labelIds": ["INBOX"], "internalDate": str(now_ms - 1000), "headers": [{"name": "From", "value": "Carol Wu <carol@gamma-io.example>"}, {"name": "To", "value": "sonic@mandonothing.com"}, {"name": "Subject", "value": "Workshop Pricing"}], "body": "Can we schedule an AI workshop and pricing review?"},
}

t0 = time.time()
if "getProfile" in args:
    out = {"emailAddress": "sonic@mandonothing.com"}
elif "list" in args:
    out = {"messages": [{"id": k} for k in MESSAGES.keys()]}
elif "get" in args:
    time.sleep(0.12)
    mid = params["id"]
    fmt = params.get("format")
    m = MESSAGES[mid]
    if fmt == "metadata":
        out = {"id": m["id"], "threadId": m["threadId"], "labelIds": m["labelIds"], "internalDate": m["internalDate"], "payload": {"headers": m["headers"]}}
    else:
        out = {"id": m["id"], "threadId": m["threadId"], "labelIds": m["labelIds"], "internalDate": m["internalDate"], "payload": {"mimeType": "text/plain", "headers": m["headers"], "body": {"data": b64u(m.get("body", ""))}}}
else:
    raise SystemExit(2)
t1 = time.time()
with open(log_path, "a", encoding="utf-8") as fh:
    fh.write(json.dumps({"args": args[:4], "params": params, "start": t0, "end": t1}) + "\\n")
print(json.dumps(out))
`,
    'utf8',
  );

  const gmailHardeningReport = await runCollectorCli(
    [
      '--dry-run',
      '--channels', 'gmail',
      '--classifier', 'rules',
      '--overrides', emptyOverridesPath,
      '--known-contacts', emptyKnownPath,
    ],
    {
      MDN_GWS_BRIDGE: mockGmailBridgePath,
      MOCK_GMAIL_LOG: mockGmailLogPath,
      MDN_COMPANY_HOME: workDir,
      MDN_CRM_SYNC_TOKEN: '',
    },
  );
  assert.equal(gmailHardeningReport.status, 'ok');
  assert.equal(gmailHardeningReport.collectedCountsByChannel.gmail, 3, 'Only 3 surviving human in-window Gmail threads expected');

  const gmailCallEntries = (await readFile(mockGmailLogPath, 'utf8'))
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line));
  const metadataCalls = gmailCallEntries.filter(e => e.params?.format === 'metadata');
  const fullCalls = gmailCallEntries.filter(e => e.params?.format === 'full');
  assert.equal(metadataCalls.length, 8, `Expected 8 metadata calls, got ${metadataCalls.length}`);
  assert.deepEqual(
    metadataCalls[0].params.metadataHeaders,
    ['From', 'To', 'Cc', 'Subject', 'Auto-Submitted', 'List-Id', 'List-Unsubscribe', 'Precedence'],
  );
  assert.deepEqual(
    fullCalls.map(c => c.params.id).sort(),
    ['gm_real_1', 'gm_real_2', 'gm_real_3'],
    'Bulk, draft, spam, and out-of-window Gmail items MUST NEVER trigger format=full fetch',
  );
  // Sweep-line peak concurrency over metadata/full fetch intervals: must be bounded <= 4 and parallel >= 2
  const intervalEvents = [];
  for (const call of [...metadataCalls, ...fullCalls]) {
    intervalEvents.push([call.start, 1], [call.end, -1]);
  }
  intervalEvents.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let curConc = 0;
  let peakConc = 0;
  for (const [, delta] of intervalEvents) {
    curConc += delta;
    if (curConc > peakConc) peakConc = curConc;
  }
  assert(peakConc >= 2 && peakConc <= 4, `Expected Gmail fetch concurrency in [2..4], observed peak=${peakConc}`);

  // F4: WeChat wx history fallback to chatName when wx history <user> fails
  const mockWxLogPath = join(workDir, 'mock-wx-calls.jsonl');
  const mockWxPath = join(workDir, 'mock-wx.mjs');
  await writeFile(
    mockWxPath,
    `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(process.env.MOCK_WX_LOG, JSON.stringify(args) + '\\n');
const nowSec = Math.floor(Date.now() / 1000) - 300;
if (args[0] === 'sessions') {
  console.log(JSON.stringify({
    sessions: [
      { username: 'wxid_fallback_ok', chat: '王总商务对接', is_group: false, timestamp: nowSec },
      { username: 'wxid_both_fail', chat: '离线客户', is_group: false, timestamp: nowSec, summary: '请发一下方案报价单' },
      { username: 'same_id_only', chat: 'same_id_only', is_group: false, timestamp: nowSec, summary: '请发一下报价' },
    ],
  }));
  process.exit(0);
}
if (args[0] === 'history') {
  const target = args[1];
  if (target === '王总商务对接') {
    console.log(JSON.stringify({
      messages: [
        { id: 'wx-fb-1', sender: '王总商务对接', content: '你好，我们想确认 AI 试点方案和报价单', timestamp: nowSec, is_self: false },
      ],
    }));
    process.exit(0);
  }
  console.error('history lookup failed for ' + target);
  process.exit(1);
}
process.exit(1);
`,
    'utf8',
  );
  await chmod(mockWxPath, 0o755);

  const wxFallbackReport = await runCollectorCli(
    [
      '--dry-run',
      '--channels', 'wechat',
      '--classifier', 'rules',
      '--overrides', emptyOverridesPath,
      '--known-contacts', emptyKnownPath,
    ],
    {
      MDN_WX_BIN: mockWxPath,
      MOCK_WX_LOG: mockWxLogPath,
      MDN_COMPANY_HOME: workDir,
      MDN_CRM_SYNC_TOKEN: '',
    },
  );
  assert.equal(wxFallbackReport.status, 'ok');
  assert.equal(wxFallbackReport.collectedCountsByChannel.wechat, 3);
  const wxHistoryTargets = (await readFile(mockWxLogPath, 'utf8'))
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))
    .filter(argv => argv[0] === 'history')
    .map(argv => argv[1]);
  assert.deepEqual(
    wxHistoryTargets,
    ['wxid_fallback_ok', '王总商务对接', 'wxid_both_fail', '离线客户', 'same_id_only'],
    `Unexpected wx history call sequence: ${JSON.stringify(wxHistoryTargets)}`,
  );
  const wxWarnings = wxFallbackReport.channelWarnings.wechat ?? [];
  assert.equal(wxWarnings.length, 2, `Expected exactly 2 warnings (excluding recovered 王总商务对接), got ${JSON.stringify(wxWarnings)}`);
  assert(!wxWarnings.some(w => w.includes('王总商务对接')), 'Recovered fallback session must NOT emit warning');
  assert(
    wxFallbackReport.plannedPayloads.some(p => p.input.topicSummary.includes('AI 试点方案和报价单')),
    'Recovered wx history message must be collected',
  );

  // =========================================================================
  // Suite E: Live Loopback PG17 + Foundry Gateway + Automate Gate 8 (auto-enabled when ontology has IngestCommunicationIntake)
  // =========================================================================
  const ontologySource = await readFile(join(foundryDir, 'ontology.mjs'), 'utf8');
  const ontologySupportsCommIntake = ontologySource.includes('IngestCommunicationIntake');
  let liveAutomateSummary;
  if (ontologySupportsCommIntake) {
    liveAutomateSummary = await runLiveFoundryAutomateE2E(workDir, seed, buildFourChannelFixture());
  } else {
    liveAutomateSummary = {
      mode: 'deferred_until_ontology_merge',
      reason: 'mdn-foundry/ontology.mjs does not yet declare IngestCommunicationIntake; mock loopback contract verified',
    };
  }

  // Final verification of buildIntakePlan export directly
  const directPlan = await buildIntakePlan({
    conversations: [tieConv],
    graph: tieGraph,
    classifier: 'rules',
    allowRemoteJev: false,
  });
  assert.equal(directPlan.planned.length, 1);
  assert.equal(directPlan.planned[0].input.relationshipClass, 'ambiguous');

  const summary = {
    status: 'ok',
    suites: {
      fourChannelFixtureAndPiiStripping: true,
      overridesArchiveBulkAndSupplierFiltering: true,
      liveGraphEntityMatchingMeisheNovaAmbiguous: true,
      partialChannelFailureWatermarkIsolation: true,
      idempotentCheckpointAndThreadAppend: true,
      hardeningDeliveryOrgGuardGroupPrefilterGmailMetadataWxFallback: true,
    },
    liveFoundryAutomate: liveAutomateSummary,
  };
  assertNoSensitiveLeakage(summary, 'verify_comm_intake_summary');
  console.log(JSON.stringify(summary, null, 2));
} finally {
  if (mockGw) await mockGw.close();
  await rm(workDir, { recursive: true, force: true }).catch(() => {});
}
