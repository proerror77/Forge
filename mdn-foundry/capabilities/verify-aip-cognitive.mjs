#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ALL_SECURITY_GROUPS,
  configureNativeFoundrySecurity,
  createDbPolicyReader,
  createPolicyMiddleware,
  datasourceIngestGrants,
  propertySecurityGrants,
} from '../deploy/resident-host.mjs';
import {
  CAPABILITY_RESOURCE_IDS,
  createGatewayClient,
  provisionAdvancedCapabilities,
} from './provision-advanced-capabilities.mjs';

const engineDirectory = process.argv[2];
const databaseUrl = process.env.MDN_TEST_DATABASE_URL;
if (!engineDirectory || !databaseUrl) {
  throw new Error('用法: MDN_TEST_DATABASE_URL=... node capabilities/verify-aip-cognitive.mjs <Foundry dist/engine>');
}
const dbEndpoint = new URL(databaseUrl);
if (dbEndpoint.protocol !== 'postgres:' || dbEndpoint.hostname !== '127.0.0.1' || dbEndpoint.password !== 'synthetic-only') {
  throw new Error('验证仅允许连接 127.0.0.1 上口令为 synthetic-only 的临时测试库');
}

const scriptDir = dirname(fileURLToPath(import.meta.url));
const mdnFoundryDir = resolve(scriptDir, '..');
const fromEngine = rel => import(pathToFileURL(resolve(engineDirectory, rel)).href);
const engineRequire = createRequire(resolve(engineDirectory, 'apps/gateway/host.js'));
const importEngineDep = async name => import(pathToFileURL(engineRequire.resolve(name)).href);

const [
  { loadInstallation },
  { Database },
  { Metadata },
  { Automation },
  { Tasks },
  { OntologyAgent },
  { Worker },
  { Access, businessGrants, resource, setGrants },
  { setModelClearance },
  { createHostApp },
  { readConfig },
  expressModule,
  pgModule,
] = await Promise.all([
  fromEngine('packages/runtime/installation.js'),
  fromEngine('packages/runtime/database.js'),
  fromEngine('packages/runtime/metadata.js'),
  fromEngine('packages/runtime/automation.js'),
  fromEngine('packages/runtime/tasks.js'),
  fromEngine('packages/runtime/agent.js'),
  fromEngine('apps/worker/worker.js'),
  fromEngine('packages/runtime/access.js'),
  fromEngine('packages/runtime/model-egress.js'),
  fromEngine('apps/gateway/host.js'),
  fromEngine('packages/core/config.js'),
  importEngineDep('express'),
  importEngineDep('pg'),
]);

const express = expressModule.default;
const pg = pgModule.default;

function startDeepSeekStubServer() {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404).end('not found');
      return;
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requests.push({
      model: body.model,
      authorization: req.headers.authorization,
      messageCount: body.messages?.length ?? 0,
      toolNames: (body.tools ?? []).map(t => t?.function?.name),
    });

    const userMsg = (body.messages ?? []).find(m => m.role === 'user')?.content ?? '';
    const jsonLine = userMsg.split('\n').reverse().find(l => l.trim().startsWith('{')) ?? '{}';
    const ctxPayload = JSON.parse(jsonLine);
    const scenarioId = ctxPayload.scenarioId;
    const targetObject = ctxPayload.object;
    const toolMsgs = (body.messages ?? []).filter(m => m.role === 'tool');

    let replyMessage;
    if (toolMsgs.length === 0) {
      // Turn 1: Read full Ontology context via GetCommunicationIntakeContext
      replyMessage = {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_ctx_1',
            type: 'function',
            function: {
              name: 'evaluate_function',
              arguments: JSON.stringify({
                function: 'GetCommunicationIntakeContext',
                scenarioId,
                input: { intake: targetObject },
              }),
            },
          },
        ],
      };
    } else if (toolMsgs.length === 1) {
      // Turn 2: Deliberately try submit_workflow_proposal BEFORE staging edits to prove deterministic validation gate rejects it!
      replyMessage = {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_premature_submit',
            type: 'function',
            function: {
              name: 'submit_workflow_proposal',
              arguments: '{}',
            },
          },
        ],
      };
    } else if (toolMsgs.length === 2) {
      // Turn 3: Stage valid ProposeCommunicationIntakeConsultation using context read in Turn 1
      const ctxData = JSON.parse(toolMsgs[0].content);
      const isSalesCase = ctxData?.intake?.peerLabel?.includes('美设') || ctxData?.intake?.topicSummary?.includes('SOW');
      const meisheOrg = (ctxData?.organizations ?? []).find(o => o.id === 'org-meishe');
      const meisheOpp = (ctxData?.activeOpportunities ?? []).find(o => o.id === 'opp-meishe-ai');
      const actionInput = isSalesCase
        ? {
            intake: targetObject,
            recommendedDisposition: 'submit_sales_signal',
            consultationSummary:
              '结合企业 CRM 图谱确认对方为既有客户美设国际物流，沟通涉及一期 AI 顾问 SOW 报价与周四签约评审，建议派发正式商务信号推进商机。',
            aipConfidence: 89,
            matchedOrganization: meisheOrg.ref,
            matchedOpportunity: meisheOpp.ref,
            proposedNextAction: '周四前发出美设国际物流一期 AI 顾问 SOW 报价单并确认签约评审',
          }
        : {
            intake: targetObject,
            recommendedDisposition: 'archive_noise',
            consultationSummary:
              '对照企业 CRM 客户与活跃商机图谱确认该会话属于公开社区技术互助交流，与 ManDoNothing 卖方商务交付无关，建议审阅归档噪音。',
            aipConfidence: 92,
          };

      replyMessage = {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_propose_1',
            type: 'function',
            function: {
              name: 'apply_action',
              arguments: JSON.stringify({
                action: 'ProposeCommunicationIntakeConsultation',
                scenarioId,
                input: actionInput,
              }),
            },
          },
        ],
      };
    } else {
      // Turn 4: Submit validated Scenario proposal for independent human review
      replyMessage = {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_submit_final',
            type: 'function',
            function: {
              name: 'submit_workflow_proposal',
              arguments: '{}',
            },
          },
        ],
      };
    }

    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'chatcmpl-' + randomUUID(),
        object: 'chat.completion',
        model: body.model,
        choices: [{ index: 0, message: replyMessage, finish_reason: 'tool_calls' }],
      }),
    );
  });

  return { server, requests };
}

const schema = `eigos_aip_${randomUUID().slice(0, 8)}`;
const workDir = await mkdtemp(join(tmpdir(), 'mdn-aip-verify-'));
const stub = startDeepSeekStubServer();
let db;
let gatewayServer;

const prevEnv = {
  MDN_AIP_PROVIDER: process.env.MDN_AIP_PROVIDER,
  MDN_AIP_MODEL: process.env.MDN_AIP_MODEL,
  MDN_AIP_BASE_URL: process.env.MDN_AIP_BASE_URL,
  MDN_AIP_API_KEY: process.env.MDN_AIP_API_KEY,
};

try {
  stub.server.listen(0, '127.0.0.1');
  await once(stub.server, 'listening');
  const stubPort = stub.server.address().port;

  process.env.MDN_AIP_PROVIDER = 'deepseek';
  process.env.MDN_AIP_MODEL = 'deepseek-flash';
  process.env.MDN_AIP_BASE_URL = `http://127.0.0.1:${stubPort}/v1`;
  process.env.MDN_AIP_API_KEY = 'synthetic-only-deepseek-key';

  execFileSync(process.execPath, [join(mdnFoundryDir, 'package-installation.mjs'), engineDirectory, workDir], {
    stdio: 'pipe',
  });
  const installation = await loadInstallation(join(workDir, 'installation.json'));
  const driver = installation.driver();
  assert.equal(driver.provider, 'deepseek');
  assert.equal(driver.model, 'deepseek-flash');

  const adminClient = new pg.Client({ connectionString: databaseUrl });
  await adminClient.connect();
  await adminClient.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
  await adminClient.end();

  db = new Database(databaseUrl, schema, installation.runtimeId('mdn-aip-verify'));
  await db.initialize();

  const companyOwner = 'sonic';
  const reviewerOwner = 'sonic-reviewer';
  const publisher = { owner: 'deployment', scopes: [] };
  const ontologyId = installation.model.document.id;
  await setGrants(db, publisher.owner, [{ resource: ontologyId, permission: 'manage_definition' }]);

  const metadata = new Metadata(db);
  const capabilities = installation.assemble(db);
  const published = await metadata.publish(
    installation.model.document,
    capabilities,
    await Access.load(db, publisher),
  );

  await setGrants(db, companyOwner, [
    ...businessGrants(installation.model),
    ...propertySecurityGrants(ontologyId),
    ...datasourceIngestGrants(ontologyId, installation.model),
    { resource: ontologyId, permission: 'edit_definition' },
    { resource: ontologyId, permission: 'manage_definition' },
  ]);

  await setGrants(db, reviewerOwner, [
    { resource: ontologyId, permission: 'view_definition' },
    ...installation.model.resolvedDocument.objectTypes.map(t => ({
      resource: resource(ontologyId, 'object', t.apiName),
      permission: 'view_objects',
    })),
    ...propertySecurityGrants(ontologyId),
    ...installation.model.resolvedDocument.functionTypes
      .filter(fn => !fn.edits)
      .map(fn => ({
        resource: resource(ontologyId, 'function', fn.apiName),
        permission: 'execute_function',
      })),
    ...['ApproveScenarioReview', 'ApproveAndMergeScenarioReview', 'RejectScenarioReview']
      .filter(name => installation.model.actions.has(name))
      .map(name => ({
        resource: resource(ontologyId, 'action', name),
        permission: 'apply_action',
      })),
  ]);

  await configureNativeFoundrySecurity(db, ontologyId, {
    memberships: [
      { subject: companyOwner, groups: [...ALL_SECURITY_GROUPS] },
      { subject: reviewerOwner, groups: [...ALL_SECURITY_GROUPS] },
    ],
  });

  const matrix = JSON.parse(await readFile(join(mdnFoundryDir, 'pa', 'mcp-permissions-matrix.json'), 'utf8'));
  const principals = new Map([
    ['token-operator', { owner: companyOwner, scopes: matrix.profiles.operator.oauthScopes, clientId: 'sonic-operator' }],
    ['token-reviewer', { owner: reviewerOwner, scopes: matrix.profiles.operator_reviewer.oauthScopes, clientId: 'sonic-operator-reviewer' }],
    ['token-sales', { owner: companyOwner, scopes: matrix.profiles.pa_sales_readonly.oauthScopes, clientId: 'pa-sales-readonly' }],
    ['token-curator', { owner: companyOwner, scopes: matrix.profiles.pa_curator.oauthScopes, clientId: 'pa-curator-internal' }],
    ['token-crm', { owner: companyOwner, scopes: matrix.profiles.crm_sync.oauthScopes, clientId: 'crm-sync-ingest' }],
  ]);

  const verifyToken = async tok => {
    const p = principals.get(tok);
    if (!p) throw new Error('Invalid token');
    return p;
  };

  const config = readConfig({
    DATABASE_URL: databaseUrl,
    EIGOS_PG_SCHEMA: schema,
    EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: 'unused-aip-verify-token-'.repeat(2),
    PUBLIC_URL: 'http://127.0.0.1:4780',
  });
  const gatewayHost = createHostApp(config, db, capabilities, ontologyId, verifyToken);
  const dbReader = createDbPolicyReader(db, gatewayHost.metadata, ontologyId);
  const outerApp = express();
  outerApp.use(express.json({ limit: '2mb' }));
  outerApp.use(
    createPolicyMiddleware(verifyToken, matrix, ontologyId, installation.model.document.version, {
      dbReader,
      model: installation.model,
    }),
  );
  outerApp.use(gatewayHost.app);
  gatewayServer = outerApp.listen(0, '127.0.0.1');
  await once(gatewayServer, 'listening');
  const baseUrl = `http://127.0.0.1:${gatewayServer.address().port}`;

  const op = createGatewayClient(baseUrl, 'token-operator');
  const reviewer = createGatewayClient(baseUrl, 'token-reviewer');
  const salesPa = createGatewayClient(baseUrl, 'token-sales');
  const curatorPa = createGatewayClient(baseUrl, 'token-curator');
  const crmSync = createGatewayClient(baseUrl, 'token-crm');

  const automation = new Automation(db, metadata, capabilities.actions);
  const tasks = new Tasks(db, metadata);
  const agent = new OntologyAgent(db, metadata, tasks, capabilities, driver);
  const worker = new Worker(tasks, agent);

  async function drainAutomationAndWorker() {
    let steps = 0;
    for (let pass = 0; pass < 12; pass += 1) {
      await db.query(`UPDATE ${db.schema}.object_rules SET last_scan = NULL WHERE owner = $1`, [companyOwner]);
      while (await automation.scanProcessRules()) {}
      while (await automation.scanObjectRules()) {}
      let progressed = 0;
      while (await automation.runOne()) {
        progressed += 1;
        steps += 1;
      }
      while (await worker.runOne()) {
        progressed += 1;
        steps += 1;
      }
      while (await automation.runOne()) {
        progressed += 1;
        steps += 1;
      }
      if (progressed === 0) break;
    }
    return steps;
  }

  // Seed baseline entities needed by provisionAdvancedCapabilities + AIP test
  await op.action('RegisterOrganization', 'seed:org-mdn', {
    id: 'org-mandonothing',
    name: 'ManDoNothing',
    orgRole: 'internal',
  });
  await op.action('RegisterOrganization', 'seed:org-meishe', {
    id: 'org-meishe',
    name: '美设国际物流',
    orgRole: 'client',
    customerStatus: 'signed',
    aliases: ['美设', 'Franziska'],
  });
  await op.action('RegisterPerson', 'seed:person-sonic', {
    id: 'person-sonic',
    name: 'Sonic',
    organization: { type: 'Organization', id: 'org-mandonothing' },
    roleTitle: 'Founder',
  });
  await op.action('RecordOpportunity', 'seed:opp-meishe', {
    id: 'opp-meishe-ai',
    name: '美设国际物流 AI 顾问试点',
    organization: { type: 'Organization', id: 'org-meishe' },
    ownerPerson: { type: 'Person', id: 'person-sonic' },
    stage: 'qualified',
    amount: 120000,
    currency: 'USD',
    nextAction: '等待需求确认',
  });

  // Save & publish ONLY the comm-intake + AIP + sales workflows directly to keep Gate 9 fast & crisp
  const existingWfs = await op.service('workflows', {});
  assert.equal((existingWfs.items ?? []).length, 0);

  const salesWf = await op.service('save_workflow', {
    revision: 0,
    name: 'ProcessCrmSalesSignal',
    description: 'CRM sales signal processor',
    steps: [{ name: 'AssociateOpportunity', action: 'ApplyCrmSalesSignal', input: { evidence: { object: true } } }],
  });
  await op.service('publish_workflow', { id: salesWf.id, revision: salesWf.revision, targetType: 'Evidence' });
  await op.service('save_rule', {
    revision: 0,
    name: 'PendingCrmSalesSignal',
    enabled: true,
    workflow: salesWf.id,
    query: { type: 'Evidence', where: { leadProcessing: 'pending' } },
  });

  const triageWf = await op.service('save_workflow', {
    revision: 0,
    name: CAPABILITY_RESOURCE_IDS.workflows.triageCommunicationIntake.name,
    description: 'Deterministic communication intake triage',
    steps: [{ name: 'RunOntologyTriage', action: 'TriageCommunicationIntake', input: { intake: { object: true } } }],
  });
  await op.service('publish_workflow', { id: triageWf.id, revision: triageWf.revision, targetType: 'CommunicationIntake' });
  await op.service('save_rule', {
    revision: 0,
    name: CAPABILITY_RESOURCE_IDS.rules.pendingCommunicationIntakeTriage,
    enabled: true,
    workflow: triageWf.id,
    query: { type: 'CommunicationIntake', where: { triageState: 'ingested' } },
  });

  const aipWf = await op.service('save_workflow', {
    revision: 0,
    name: CAPABILITY_RESOURCE_IDS.workflows.aipCommunicationIntakeConsultation.name,
    description: 'DeepSeek 4.1 Flash AIP Cognitive Consultation Workflow',
    steps: [],
    proposal: {
      name: 'AipCommunicationIntakeConsultation',
      mergeAction: 'MergeCommunicationIntakeConsultation',
      mergeObjectParameter: 'intake',
      goal: 'Read GetCommunicationIntakeContext, stage ProposeCommunicationIntakeConsultation, and submit_workflow_proposal.',
      actions: ['ProposeCommunicationIntakeConsultation'],
      functions: ['GetCommunicationIntakeContext', 'ListActiveOpportunities', 'ListPendingDecisions'],
      validation: {
        function: 'ValidateCommunicationIntakeConsultation',
        objectParameter: 'intake',
      },
      reviewers: [reviewerOwner],
      timeoutSeconds: 86400,
      maxToolCalls: 12,
    },
  });
  await op.service('publish_workflow', { id: aipWf.id, revision: aipWf.revision, targetType: 'CommunicationIntake' });
  await op.service('save_rule', {
    revision: 0,
    name: CAPABILITY_RESOURCE_IDS.rules.escalatedCommunicationIntakeAip,
    enabled: true,
    workflow: aipWf.id,
    query: {
      type: 'CommunicationIntake',
      where: { triageState: 'decision_escalated' },
      filter: {
        op: 'not',
        predicate: {
          op: 'in',
          property: 'aipConsultationStatus',
          values: ['approved', 'dismissed'],
        },
      },
    },
  });

  const cases = [];

  // =========================================================================
  // Case 1: Noise Intake -> archived_noise -> ZERO DeepSeek AIP calls!
  // =========================================================================
  const noiseRef = await crmSync.action('IngestCommunicationIntake', 'aip-case-1-noise', {
    channel: 'wechat',
    sourceId: 'wechat-noise-ads-1',
    occurredAt: '2026-11-30T03:00:00Z',
    name: '微信单聊·推广广告',
    projectKey: 'wechat-ads-001',
    peerLabel: '推广号',
    peerFingerprint: 'peer-1111111111111111',
    topicSummary: '批量营销广告推广消息',
    relationshipClass: 'ads',
    sellerSide: false,
    actionableSales: false,
    confidence: 98,
    classifierMode: 'deterministic_rule',
    ownerPerson: { type: 'Person', id: 'person-sonic' },
  });
  await drainAutomationAndWorker();
  const noiseObj = await op.readOne('CommunicationIntake', noiseRef.id);
  assert.equal(noiseObj.properties.triageState, 'archived_noise');
  assert.equal(stub.requests.length, 0, 'Noise intake must NEVER invoke DeepSeek AIP model');
  cases.push('noise-archived-zero-llm-calls');

  // =========================================================================
  // Case 2: ModelEgress Gate — WITHOUT setModelClearance, DeepSeek is blocked before any HTTP egress!
  // =========================================================================
  const blockedRef = await crmSync.action('IngestCommunicationIntake', 'aip-case-2-egress-deny', {
    channel: 'feishu_im',
    sourceId: 'feishu-community-deny-1',
    occurredAt: '2026-11-30T03:05:00Z',
    name: '飞书开发者互助交流群',
    projectKey: 'feishu-community-001',
    peerLabel: '飞书开发者互助交流群',
    peerFingerprint: 'peer-2222222222222222',
    topicSummary: '群内讨论开源插件配置技巧，非客户商务沟通',
    relationshipClass: 'unknown',
    sellerSide: true,
    actionableSales: false,
    confidence: 45,
    classifierMode: 'jev_structured',
    ownerPerson: { type: 'Person', id: 'person-sonic' },
  });
  await drainAutomationAndWorker();
  assert.equal(stub.requests.length, 0, 'Without ModelEgress clearance, Worker MUST block before any HTTP egress to DeepSeek');
  const blockedRuns = (await op.service('workflow_runs', {})).items.filter(
    r => r.object?.id === blockedRef.id && r.name === CAPABILITY_RESOURCE_IDS.workflows.aipCommunicationIntakeConsultation.name,
  );
  assert(blockedRuns.some(r => r.state === 'failed'), `Expected failed run when clearance missing, got: ${JSON.stringify(blockedRuns)}`);
  cases.push('model-egress-denied-without-clearance-zero-outbound-http');

  // =========================================================================
  // Case 3: Grant ModelEgress clearance -> Real DeepSeek AgentDriver executes on escalated sales lead ->
  //         Validation rejects premature submit -> Stages valid proposal -> waiting-approval ->
  //         Live CRM stays untouched until sonic-reviewer approves -> Merge -> 2-Hop CRM Opportunity Update!
  // =========================================================================
  await setModelClearance(db, {
    owner: companyOwner,
    provider: 'deepseek',
    model: 'deepseek-flash',
    clearance: { sensitivity: 'INTERNAL', compartments: [] },
    active: true,
  });

  const salesIntakeRef = await crmSync.action('IngestCommunicationIntake', 'aip-case-3-sales-lead', {
    channel: 'wechat',
    sourceId: 'wechat-meishe-sow-1',
    occurredAt: '2026-11-30T03:10:00Z',
    name: '微信单聊·Franziska（美设）',
    projectKey: 'meishe-ai-pilot',
    peerLabel: 'Franziska（美设）',
    peerFingerprint: 'peer-3333333333333333',
    topicSummary: '对方询问一期 AI 顾问 SOW 报价并希望周四安排签约评审',
    relationshipClass: 'lead',
    sellerSide: true,
    actionableSales: false,
    confidence: 58,
    classifierMode: 'jev_structured',
    ownerPerson: { type: 'Person', id: 'person-sonic' },
  });

  await drainAutomationAndWorker();
  assert(stub.requests.length >= 4, `Expected >=4 DeepSeek tool-calling turns (incl. premature submit rejection), got ${stub.requests.length}`);
  assert.equal(stub.requests[0].model, 'deepseek-flash');
  assert.equal(stub.requests[0].authorization, 'Bearer synthetic-only-deepseek-key');

  const waitingRuns = (await op.service('workflow_runs', {})).items.filter(
    r =>
      r.object?.id === salesIntakeRef.id &&
      r.name === CAPABILITY_RESOURCE_IDS.workflows.aipCommunicationIntakeConsultation.name &&
      r.state === 'waiting-approval',
  );
  assert.equal(waitingRuns.length, 1, `Expected 1 waiting-approval cognitive run, got ${JSON.stringify(waitingRuns)}`);
  const run = waitingRuns[0];
  assert(run.proposal?.scenarioId, 'waiting-approval run must expose proposal.scenarioId');

  // Live Ontology MUST remain unmutated before independent reviewer approval!
  const intakeBeforeMerge = await op.readOne('CommunicationIntake', salesIntakeRef.id);
  assert.equal(intakeBeforeMerge.properties.aipConsultationStatus, 'pending');
  const oppBeforeMerge = await op.readOne('Opportunity', 'opp-meishe-ai');
  assert.equal(oppBeforeMerge.properties.nextAction, '等待需求确认');
  cases.push('deepseek-agent-driver-validation-and-waiting-approval-isolation');

  // Independent reviewer (`sonic-reviewer`) inspects Scenario review diff & approves!
  const pendingReviews = await reviewer.service('pending_scenario_reviews', {});
  const pendingItem = (pendingReviews.items ?? []).find(item => item.id === run.proposal.scenarioId);
  assert(pendingItem, 'sonic-reviewer must see AIP proposal in pending_scenario_reviews');
  assert.equal(pendingItem.conflicts, false);

  const reviewDiff = await reviewer.service('inspect_scenario_review', { id: run.proposal.scenarioId });
  assert.equal(reviewDiff.conflicts, false);
  assert(reviewDiff.snapshot, 'inspect_scenario_review must provide snapshot digest');

  await reviewer.action('ApproveScenarioReview', 'aip-reviewer-approve-1', {
    id: run.proposal.scenarioId,
    revision: reviewDiff.revision,
    snapshot: reviewDiff.snapshot,
  });

  // Operator merges approved AIP proposal via MergeCommunicationIntakeConsultation!
  await op.action('MergeCommunicationIntakeConsultation', 'aip-operator-merge-1', {
    intake: salesIntakeRef,
    scenarioId: run.proposal.scenarioId,
    revision: reviewDiff.revision,
  });

  const completedRun = (await op.service('workflow_runs', {})).items.find(r => r.id === run.id);
  assert.equal(completedRun?.state, 'completed', `Merged workflow run must be completed, got ${completedRun?.state}`);

  const intakeAfterMerge = await op.readOne('CommunicationIntake', salesIntakeRef.id);
  assert.equal(intakeAfterMerge.properties.aipConsultationStatus, 'approved');
  assert.equal(intakeAfterMerge.properties.aipRecommendedDisposition, 'submit_sales_signal');
  assert.equal(intakeAfterMerge.properties.aipModel, 'deepseek-flash');
  assert.equal(intakeAfterMerge.properties.aipConfidence, 89);

  // Drain automation -> 2-hop PendingCrmSalesSignal -> ProcessCrmSalesSignal -> ApplyCrmSalesSignal updates Opportunity!
  const reqCountBeforeDrain = stub.requests.length;
  await drainAutomationAndWorker();
  const oppAfterMerge = await op.readOne('Opportunity', 'opp-meishe-ai');
  assert.equal(
    oppAfterMerge.properties.nextAction,
    '周四前发出美设国际物流一期 AI 顾问 SOW 报价单并确认签约评审',
  );
  // Confirm approved intake does NOT re-trigger AIP rule!
  assert.equal(stub.requests.length, reqCountBeforeDrain, 'Approved intake must NOT re-trigger DeepSeek AIP rule');
  cases.push('hitl-reviewer-approval-merge-and-2hop-crm-update');

  // =========================================================================
  // Case 4: PA & Reviewer Security Isolation (403 checks)
  // =========================================================================
  const salesDenyCtx = await salesPa.request('/ontology/functions', {
    function: 'GetCommunicationIntakeContext',
    input: { intake: salesIntakeRef },
  });
  assert.equal(salesDenyCtx.status, 403, 'pa_sales_readonly must get 403 on GetCommunicationIntakeContext');

  const curatorDenyPropose = await curatorPa.actionRaw('ProposeCommunicationIntakeConsultation', 'deny-curator-1', {
    intake: salesIntakeRef,
    recommendedDisposition: 'archive_noise',
    consultationSummary: '越权测试提案内容必须被服务端拒绝',
    aipConfidence: 50,
  });
  assert.equal(curatorDenyPropose.status, 403, 'pa_curator must get 403 on ProposeCommunicationIntakeConsultation');

  const opCtx = await op.fn('GetCommunicationIntakeContext', { intake: salesIntakeRef });
  assert.equal(opCtx.intake.id, salesIntakeRef.id);
  assert.equal(opCtx.intake.aipConsultationStatus, 'approved');
  assert.equal(opCtx.intake.aipModel, 'deepseek-flash');

  // Distinct reviewer identity passes Gateway allowlist for GetCommunicationIntakeContext (not 403),
  // yet Foundry native owner isolation still returns 404 on sonic's private live intake outside Scenario Review!
  const reviewerOwnerIsolatedCtx = await reviewer.request('/ontology/functions', {
    function: 'GetCommunicationIntakeContext',
    input: { intake: salesIntakeRef },
  });
  assert.equal(
    reviewerOwnerIsolatedCtx.status,
    404,
    'operator_reviewer must stay isolated by distinct owner partition (404, not 200 leak and not 403 policy error)',
  );

  const reviewerDenyMerge = await reviewer.actionRaw('MergeCommunicationIntakeConsultation', 'deny-rev-merge', {
    intake: salesIntakeRef,
    scenarioId: run.proposal.scenarioId,
    revision: reviewDiff.revision,
  });
  assert.equal(reviewerDenyMerge.status, 403, 'operator_reviewer must get 403 on MergeCommunicationIntakeConsultation');
  cases.push('aip-pa-and-reviewer-separation-of-duties-403');

  console.log(
    JSON.stringify(
      {
        status: 'ok',
        ontology: 'MDNCompany',
        release: published.release,
        definitionDigest: installation.model.digest,
        aipDriver: {
          provider: driver.provider,
          model: driver.model,
          stubTurnsExecuted: stub.requests.length,
        },
        caseCount: cases.length,
        cases,
      },
      null,
      2,
    ),
  );
} finally {
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  if (gatewayServer) await new Promise(r => gatewayServer.close(r));
  await new Promise(r => stub.server.close(r));
  if (db) await db.close();
  try {
    const admin = new pg.Client({ connectionString: databaseUrl });
    await admin.connect();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  } catch {
    // ignore cleanup errors
  }
  await rm(workDir, { recursive: true, force: true });
}
