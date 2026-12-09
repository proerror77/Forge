#!/usr/bin/env node
/**
 * MDNCompany v0.8.1 — AIP Cognitive Workflow Egress & Classification Regression Verifier (Item #77)
 *
 * Runs strictly against an isolated synthetic-only 127.0.0.1 Postgres test database.
 * Verifies:
 *   1. All 4 AIP cognitive workflow context functions (`GetCommunicationIntakeContext`,
 *      `GetOutreachFollowUpContext`, `GetSalesCollateralContext`, `GetMeetingFollowThroughContext`)
 *      and their `Validate*` guards stay strictly `INTERNAL` (`isProtected(classification) === false`)
 *      under BOTH `INTERNAL` model clearance and unrestricted `measureEgress`, returning non-null
 *      redacted summaries (`topicSummary` / `notes`) without reading or leaking `Opportunity.amount`,
 *      `Person.channelRef`, or `ExternalDispatch.payloadJson`.
 *   2. End-to-end `AipCommunicationIntakeConsultationWorkflow` completes cleanly through Foundry's
 *      `Automation` + `Tasks` + `OntologyAgent` + `Worker` with ZERO `ModelEgressDenied`, ZERO
 *      contract validation errors, and produces a valid `waiting-approval` Scenario proposal.
 *   3. Negative security regression checks: all 8 truly `CONFIDENTIAL` targets (`Opportunity.amount`,
 *      `Person.channelRef`, `ExternalDispatch.payloadJson`, `CommercialMilestone.{amount,invoiceRef,
 *      paymentEvidenceRef}`, `Project`, `ProjectSummary`) STILL trigger `isProtected(classification)`,
 *      mask values to `null` under `INTERNAL` clearance, and trip `ModelEgressDenied` under
 *      `workflow && isProtected(classification)`.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ALL_SECURITY_GROUPS,
  configureNativeFoundrySecurity,
  datasourceIngestGrants,
  propertySecurityGrants,
} from '../deploy/resident-host.mjs';

const engineDirectory = process.argv[2];
const databaseUrl = process.env.MDN_TEST_DATABASE_URL;
if (!engineDirectory || !databaseUrl) {
  throw new Error('用法: MDN_TEST_DATABASE_URL=... node capabilities/verify-aip-egress-classification.mjs <Foundry dist/engine>');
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
  { Access, businessGrants, setGrants },
  { Objects },
  { setModelClearance },
  { isProtected },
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
  fromEngine('packages/runtime/objects.js'),
  fromEngine('packages/runtime/model-egress.js'),
  fromEngine('packages/ontology/classification.js'),
  importEngineDep('pg'),
]);

const pg = pgModule.default;

function startDeepSeekStubServer(modeRef) {
  const requests = [];
  const toolResults = [];
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404).end('not found');
      return;
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requests.push({ model: body.model, messageCount: body.messages?.length ?? 0 });

    const userMsg = (body.messages ?? []).find(m => m.role === 'user')?.content ?? '';
    const jsonLine = userMsg.split('\n').reverse().find(l => l.trim().startsWith('{')) ?? '{}';
    const ctxPayload = JSON.parse(jsonLine);
    const scenarioId = ctxPayload.scenarioId;
    const targetObject = ctxPayload.object;
    const toolMsgs = (body.messages ?? []).filter(m => m.role === 'tool');
    if (toolMsgs.length > 0) {
      toolResults.push(toolMsgs[toolMsgs.length - 1].content);
    }

    let replyMessage;
    if (modeRef.mode === 'probe_confidential_opp') {
      if (toolMsgs.length === 0) {
        replyMessage = {
          role: 'assistant',
          content: null,
          tool_calls: [{
            id: 'call_list_opps',
            type: 'function',
            function: {
              name: 'evaluate_function',
              arguments: JSON.stringify({
                function: 'ListActiveOpportunities',
                scenarioId,
                input: {},
              }),
            },
          }],
        };
      } else {
        replyMessage = { role: 'assistant', content: 'Probe completed.' };
      }
    } else if (toolMsgs.length === 0) {
      replyMessage = {
        role: 'assistant',
        content: null,
        tool_calls: [{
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
        }],
      };
    } else if (toolMsgs.length === 1) {
      const ctxData = JSON.parse(toolMsgs[0].content);
      assert.equal(ctxData.error, undefined, `GetCommunicationIntakeContext failed in workflow: ${toolMsgs[0].content}`);
      assert.equal(
        ctxData.intake?.topicSummary,
        '对方询问一期 AI 顾问 SOW 报价并希望周四安排签约评审',
        'AIP LLM must receive non-null redacted topicSummary',
      );
      const acmeOrg = (ctxData.organizations ?? []).find(o => o.id === 'org-acme');
      const acmeOpp = (ctxData.activeOpportunities ?? []).find(o => o.id === 'opp-acme');
      assert(acmeOrg, 'Expected org-acme in organizations');
      assert(acmeOpp, 'Expected opp-acme in activeOpportunities');
      assert.equal(acmeOpp.amount, undefined, 'activeOpportunities must not expose Opportunity.amount');

      replyMessage = {
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: 'call_propose_1',
          type: 'function',
          function: {
            name: 'apply_action',
            arguments: JSON.stringify({
              action: 'ProposeCommunicationIntakeConsultation',
              scenarioId,
              input: {
                intake: targetObject,
                recommendedDisposition: 'submit_sales_signal',
                consultationSummary:
                  '结合企业 CRM 商机图谱确认该沟通来自目标潜在客户 Acme Logistics，明确询问一期 AI 顾问 SOW 报价与周四签约评审，建议提交商务信号推进。',
                aipConfidence: 91,
                matchedOrganization: acmeOrg.ref,
                matchedOpportunity: acmeOpp.ref,
                proposedNextAction: '周四前向 Acme Logistics 发出 SOW 报价并确认签约评审时间',
              },
            }),
          },
        }],
      };
    } else {
      const proposeRes = JSON.parse(toolMsgs[1].content);
      assert.equal(proposeRes.error, undefined, `ProposeCommunicationIntakeConsultation failed: ${toolMsgs[1].content}`);
      replyMessage = {
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: 'call_submit_1',
          type: 'function',
          function: {
            name: 'submit_workflow_proposal',
            arguments: '{}',
          },
        }],
      };
    }

    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      id: 'chatcmpl-' + randomUUID(),
      object: 'chat.completion',
      model: body.model,
      choices: [{ index: 0, message: replyMessage, finish_reason: replyMessage.tool_calls ? 'tool_calls' : 'stop' }],
    }));
  });

  return { server, requests, toolResults };
}

const workDir = mkdtempSync(join(tmpdir(), 'mdn-aip-egress-verify-'));
const schema = `eigos_egress_${randomUUID().slice(0, 8)}`;
const modeRef = { mode: 'intake_consultation' };
const stub = startDeepSeekStubServer(modeRef);
const prevEnv = {
  MDN_AIP_PROVIDER: process.env.MDN_AIP_PROVIDER,
  MDN_AIP_MODEL: process.env.MDN_AIP_MODEL,
  MDN_AIP_BASE_URL: process.env.MDN_AIP_BASE_URL,
  MDN_AIP_API_KEY: process.env.MDN_AIP_API_KEY,
};
let db;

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
  const admin = new pg.Client({ connectionString: databaseUrl });
  await admin.connect();
  await admin.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
  await admin.end();

  db = new Database(databaseUrl, schema, installation.runtimeId('mdn-aip-egress-verify'));
  await db.initialize();
  const ontologyId = installation.model.document.id;
  await setGrants(db, 'deployment', [{ resource: ontologyId, permission: 'manage_definition' }]);

  const metadata = new Metadata(db);
  const capabilities = installation.assemble(db);
  const active = await metadata.publish(
    installation.model.document,
    capabilities,
    await Access.load(db, { owner: 'deployment', scopes: [] }),
  );

  const owner = 'sonic';
  const reviewerOwner = 'sonic-reviewer';
  const scopes = ['tasks:write', 'tasks:read', 'ontology:write', 'ontology:read', 'actions:write'];
  await setGrants(db, owner, [
    ...businessGrants(installation.model),
    ...propertySecurityGrants(ontologyId),
    ...datasourceIngestGrants(ontologyId, installation.model),
    { resource: ontologyId, permission: 'edit_definition' },
    { resource: ontologyId, permission: 'manage_definition' },
  ]);
  await setGrants(db, reviewerOwner, [
    { resource: ontologyId, permission: 'view_definition' },
    ...installation.model.resolvedDocument.objectTypes.map(t => ({
      resource: `${ontologyId}/object/${t.apiName}`,
      permission: 'view_objects',
    })),
    ...propertySecurityGrants(ontologyId),
    ...installation.model.resolvedDocument.functionTypes
      .filter(fn => !fn.edits)
      .map(fn => ({
        resource: `${ontologyId}/function/${fn.apiName}`,
        permission: 'execute_function',
      })),
    ...['ApproveScenarioReview', 'ApproveAndMergeScenarioReview', 'RejectScenarioReview']
      .filter(name => installation.model.actions.has(name))
      .map(name => ({
        resource: `${ontologyId}/action/${name}`,
        permission: 'apply_action',
      })),
  ]);
  await configureNativeFoundrySecurity(db, ontologyId, {
    memberships: [
      { subject: owner, groups: [...ALL_SECURITY_GROUPS] },
      { subject: reviewerOwner, groups: [...ALL_SECURITY_GROUPS] },
    ],
  });

  const access = await Access.load(db, { owner, scopes });
  const ctrl = new AbortController();

  // Seed realistic CRM + Commercial + Delivery graph containing ALL classified fields
  await capabilities.actions.apply(access, active, 'RegisterOrganization', {
    id: 'org-mandonothing', name: 'ManDoNothing', orgRole: 'internal',
  }, 'seed-org-mdn', undefined, undefined, ctrl.signal);
  await capabilities.actions.apply(access, active, 'RegisterOrganization', {
    id: 'org-acme', name: 'Acme Logistics', orgRole: 'prospect', customerStatus: 'proposal_sent', industry: '跨境物流',
  }, 'seed-org-acme', undefined, undefined, ctrl.signal);
  await capabilities.actions.apply(access, active, 'RegisterPerson', {
    id: 'person-sonic', name: 'Sonic', roleTitle: 'Founder',
    organization: { type: 'Organization', id: 'org-mandonothing' },
    channelRef: 'wechat:sonic_private_pii',
  }, 'seed-p-sonic', undefined, undefined, ctrl.signal);
  await capabilities.actions.apply(access, active, 'RegisterPerson', {
    id: 'person-alice', name: 'Alice', roleTitle: 'VP Ops',
    organization: { type: 'Organization', id: 'org-acme' },
    channelRef: 'wechat:alice_pii_13800138000',
  }, 'seed-p-alice', undefined, undefined, ctrl.signal);
  await capabilities.actions.apply(access, active, 'RecordOpportunity', {
    id: 'opp-acme', name: 'Acme AI Pilot', stage: 'proposal',
    amount: 185000, currency: 'USD',
    organization: { type: 'Organization', id: 'org-acme' },
    ownerPerson: { type: 'Person', id: 'person-sonic' },
    primaryContact: { type: 'Person', id: 'person-alice' },
    nextAction: '周四确认 SOW 报价',
  }, 'seed-opp-acme', undefined, undefined, ctrl.signal);
  await capabilities.actions.apply(access, active, 'RegisterProject', {
    id: 'proj-secret-1', name: 'Acme 保密项目', kind: 'client_delivery',
    objective: '机密客户交付范围',
    dataScope: 'client_confidential',
    businessOwnerOrg: { type: 'Organization', id: 'org-mandonothing' },
    executorOrg: { type: 'Organization', id: 'org-mandonothing' },
    commissionerOrg: { type: 'Organization', id: 'org-acme' },
    clientOrganization: { type: 'Organization', id: 'org-acme' },
    primaryOwnerPerson: { type: 'Person', id: 'person-sonic' },
  }, 'seed-proj-1', undefined, undefined, ctrl.signal);

  const intakeRef = { type: 'CommunicationIntake', id: 'intake-acme-1' };
  const threadRef = { type: 'OutreachThread', id: 'outreach-acme-1' };
  const dispatchRef = { type: 'ExternalDispatch', id: 'disp-acme-1' };
  const colReqRef = { type: 'SalesCollateralRequest', id: 'colreq-acme-1' };
  const mtgEvRef = { type: 'Evidence', id: 'ev-mtg-acme-1' };
  const milestoneRef = { type: 'CommercialMilestone', id: 'ms-secret-1' };
  const projSumRef = { type: 'ProjectSummary', id: 'projsum-secret-1' };

  await db.transaction(async client => {
    const g = new Objects(db, active, access, client);
    await g.create(intakeRef, {
      id: intakeRef.id,
      name: '微信单聊·Alice（Acme）',
      channel: 'wechat',
      sourceSystem: 'comm-intake-pipeline',
      sourceId: 'wx-acme-1',
      occurredAt: '2026-12-09T01:00:00Z',
      recordedAt: '2026-12-09T01:00:00Z',
      updatedAt: '2026-12-09T01:00:00Z',
      triageState: 'decision_escalated',
      projectKey: 'acme-pilot',
      peerLabel: 'Alice',
      peerFingerprint: 'peer-acme-001',
      topicSummary: '对方询问一期 AI 顾问 SOW 报价并希望周四安排签约评审',
      relationshipClass: 'lead',
      sellerSide: true,
      actionableSales: false,
      confidence: 58,
      classifierMode: 'jev_structured',
      aipConsultationStatus: 'pending',
      dataScope: 'company_internal',
    });
    await g.link({ type: 'CommunicationIntakeOwner', from: intakeRef, to: { type: 'Person', id: 'person-sonic' } });
    await g.link({ type: 'CommunicationIntakeOrganization', from: intakeRef, to: { type: 'Organization', id: 'org-acme' } });
    await g.link({ type: 'CommunicationIntakeOpportunity', from: intakeRef, to: { type: 'Opportunity', id: 'opp-acme' } });

    await g.create(threadRef, {
      id: threadRef.id,
      name: '外联·Acme AI Pilot 方案跟进',
      channel: 'gmail',
      threadRef: 'gmail-thread-acme-1',
      peerLabel: 'Alice (Acme)',
      peerFingerprint: 'peer-acme-001',
      subject: 'Operation Front Pilot Proposal for Acme Logistics',
      direction: 'outbound',
      replyState: 'follow_up_due',
      cadenceStage: 'initial',
      followUpAttemptCount: 0,
      lastOutboundAt: '2026-12-05T01:00:00Z',
      lastMessageSummary: 'Sent Operation Front pilot proposal deck and asked for feedback.',
      targetRecipientHint: 'alice@acme.example',
      dataScope: 'company_internal',
      recordedAt: '2026-12-05T01:00:00Z',
      updatedAt: '2026-12-09T01:00:00Z',
    });
    await g.link({ type: 'OutreachThreadOwner', from: threadRef, to: { type: 'Person', id: 'person-sonic' } });
    await g.link({ type: 'OutreachThreadOrganization', from: threadRef, to: { type: 'Organization', id: 'org-acme' } });
    await g.link({ type: 'OutreachThreadOpportunity', from: threadRef, to: { type: 'Opportunity', id: 'opp-acme' } });
    await g.link({ type: 'OutreachThreadLatestIntake', from: threadRef, to: intakeRef });

    await g.create(dispatchRef, {
      id: dispatchRef.id,
      name: '[外发草稿] Acme 跟进邮件',
      connector: 'gws_gmail',
      operation: 'mail_send',
      governanceTier: 'tier2_hitl',
      status: 'pending_approval',
      targetSummary: 'Alice (Acme)',
      payloadJson: JSON.stringify({ to: ['secret@acme.example'], body: 'CONFIDENTIAL QUOTE $185,000' }),
      dataScope: 'company_internal',
      dedupeKey: 'dedupe-acme-disp-1',
      sourceSystem: 'aip_outreach_followup',
      sourceId: mtgEvRef.id,
      occurredAt: '2026-12-08T01:00:00Z',
      recordedAt: '2026-12-08T01:00:00Z',
      updatedAt: '2026-12-08T01:00:00Z',
      confirmationState: 'provisional',
    });
    await g.link({ type: 'ExternalDispatchOutreachThread', from: dispatchRef, to: threadRef });

    await g.create(colReqRef, {
      id: colReqRef.id,
      name: 'Acme 跨境物流定制 Pitch Deck',
      collateralKind: 'pitch_deck',
      status: 'requested',
      targetIndustry: '跨境物流',
      painPointsSummary: '多系统研发协同慢，需建立 AI 原生研发治理体系',
      language: 'zh',
      deliveryChannel: 'gmail',
      dataScope: 'company_internal',
      recordedAt: '2026-12-08T01:00:00Z',
      updatedAt: '2026-12-08T01:00:00Z',
    });
    await g.link({ type: 'SalesCollateralRequestOwner', from: colReqRef, to: { type: 'Person', id: 'person-sonic' } });
    await g.link({ type: 'SalesCollateralRequestOrganization', from: colReqRef, to: { type: 'Organization', id: 'org-acme' } });
    await g.link({ type: 'SalesCollateralRequestOpportunity', from: colReqRef, to: { type: 'Opportunity', id: 'opp-acme' } });
    await g.link({ type: 'SalesCollateralRequestIntake', from: colReqRef, to: intakeRef });
    await g.link({ type: 'SalesCollateralRequestDispatch', from: colReqRef, to: dispatchRef });

    await g.create(mtgEvRef, {
      id: mtgEvRef.id,
      name: 'Acme 试点需求评审会纪要',
      kind: 'meeting_minutes',
      sourceSystem: 'feishu_vc',
      sourceId: 'vc-mtg-acme-1',
      sourceRef: 'feishu_vc:vc-mtg-acme-1',
      sourceVersion: 'v1',
      occurredAt: '2026-12-08T09:00:00Z',
      recordedAt: '2026-12-08T10:00:00Z',
      updatedAt: '2026-12-08T10:00:00Z',
      notes: '客户确认 3 个月试点目标并希望周五前提供定制方案与排期',
      meetingFollowThroughStatus: 'pending',
      confirmationState: 'confirmed',
    });
    await g.link({ type: 'EvidenceOrganization', from: mtgEvRef, to: { type: 'Organization', id: 'org-acme' } });
    await g.link({ type: 'EvidenceOpportunity', from: mtgEvRef, to: { type: 'Opportunity', id: 'opp-acme' } });

    await g.create(milestoneRef, {
      id: milestoneRef.id,
      name: 'Acme 一期首付款里程碑',
      contractRef: 'SOW-ACME-001',
      triggerCondition: 'Signed SOW',
      status: 'invoiced',
      amount: 95000,
      currency: 'USD',
      invoiceRef: 'INV-SECRET-001',
      paymentEvidenceRef: 'WIRE-SECRET-999',
      recordedAt: '2026-12-08T10:00:00Z',
      updatedAt: '2026-12-08T10:00:00Z',
    });

    await g.create(projSumRef, {
      id: projSumRef.id,
      name: '高管保密项目汇总',
      status: 'active',
      sourceInstallation: 'acme-tenant',
      sourceOntology: 'AcmeTenant',
      sourceObjectId: 'proj-secret-1',
      summaryVersion: 'v1',
      disclosureLevel: 'executive_only',
      occurredAt: '2026-12-08T10:00:00Z',
      recordedAt: '2026-12-08T10:00:00Z',
      updatedAt: '2026-12-08T10:00:00Z',
      confirmationState: 'confirmed',
    });
  });

  const cases = [];

  // =========================================================================
  // Suite 1: All 4 AIP context query functions & Validate* guards stay INTERNAL
  //          under BOTH INTERNAL clearance AND unrestricted measureEgress!
  // =========================================================================
  const invokeMeasured = async (fnName, input, clearance) => {
    const acc = await Access.load(db, { owner, scopes });
    const g = new Objects(db, active, acc);
    return acc.measureEgress(
      () => capabilities.functions.invoke(active, fnName, input, { principal: { owner, scopes }, objects: g, signal: ctrl.signal }),
      clearance,
    );
  };

  for (const [label, clearance] of [
    ['internal_clearance', { sensitivity: 'INTERNAL', compartments: [] }],
    ['unrestricted_egress_audit', undefined],
  ]) {
    const intakeCtx = await invokeMeasured('GetCommunicationIntakeContext', { intake: intakeRef }, clearance);
    assert.equal(isProtected(intakeCtx.classification), false, `GetCommunicationIntakeContext (${label}) must NOT be protected: ${JSON.stringify(intakeCtx.classification)}`);
    assert.deepEqual(intakeCtx.classification, { sensitivity: 'INTERNAL', compartments: [] });
    assert.equal(intakeCtx.result.intake.topicSummary, '对方询问一期 AI 顾问 SOW 报价并希望周四安排签约评审');
    assert.equal(JSON.stringify(intakeCtx.result).includes('185000'), false, 'Opportunity.amount must not leak');

    const outreachCtx = await invokeMeasured('GetOutreachFollowUpContext', { thread: threadRef }, clearance);
    assert.equal(isProtected(outreachCtx.classification), false, `GetOutreachFollowUpContext (${label}) must NOT be protected: ${JSON.stringify(outreachCtx.classification)}`);
    assert.deepEqual(outreachCtx.classification, { sensitivity: 'INTERNAL', compartments: [] });
    assert.equal(outreachCtx.result.latestIntake?.topicSummary, '对方询问一期 AI 顾问 SOW 报价并希望周四安排签约评审');
    assert.equal(outreachCtx.result.opportunity?.amount, null);
    assert(outreachCtx.result.contacts.every(c => c.channelRef === null), 'Person.channelRef must never leak in GetOutreachFollowUpContext');
    const outreachJson = JSON.stringify(outreachCtx.result);
    assert.equal(outreachJson.includes('185000'), false, 'Opportunity.amount must not leak in GetOutreachFollowUpContext');
    assert.equal(outreachJson.includes('alice_pii_13800138000'), false, 'Person.channelRef must not leak');
    assert.equal(outreachJson.includes('CONFIDENTIAL QUOTE'), false, 'ExternalDispatch.payloadJson must not leak');

    const collateralCtx = await invokeMeasured('GetSalesCollateralContext', { request: colReqRef }, clearance);
    assert.equal(isProtected(collateralCtx.classification), false, `GetSalesCollateralContext (${label}) must NOT be protected: ${JSON.stringify(collateralCtx.classification)}`);
    assert.deepEqual(collateralCtx.classification, { sensitivity: 'INTERNAL', compartments: [] });
    assert.equal(collateralCtx.result.sourceIntake?.topicSummary, '对方询问一期 AI 顾问 SOW 报价并希望周四安排签约评审');
    assert.equal(collateralCtx.result.opportunity?.amount, null);
    assert.equal(JSON.stringify(collateralCtx.result).includes('185000'), false);

    const meetingCtx = await invokeMeasured('GetMeetingFollowThroughContext', { evidence: mtgEvRef }, clearance);
    assert.equal(isProtected(meetingCtx.classification), false, `GetMeetingFollowThroughContext (${label}) must NOT be protected: ${JSON.stringify(meetingCtx.classification)}`);
    assert.deepEqual(meetingCtx.classification, { sensitivity: 'INTERNAL', compartments: [] });
    assert.equal(meetingCtx.result.evidence?.notes, '客户确认 3 个月试点目标并希望周五前提供定制方案与排期');
    assert.equal(meetingCtx.result.opportunity?.amount, null);
    assert.equal(JSON.stringify(meetingCtx.result).includes('185000'), false);

    // Validation functions must ALSO stay strictly INTERNAL (never reading ExternalDispatch.payloadJson)
    const valOutreach = await invokeMeasured('ValidateOutreachFollowUpProposal', { thread: threadRef }, clearance);
    assert.equal(isProtected(valOutreach.classification), false, `ValidateOutreachFollowUpProposal (${label}) must NOT be protected`);
    const valCollateral = await invokeMeasured('ValidateSalesCollateralProposal', { request: colReqRef }, clearance);
    assert.equal(isProtected(valCollateral.classification), false, `ValidateSalesCollateralProposal (${label}) must NOT be protected`);
    const valMeeting = await invokeMeasured('ValidatePostMeetingFollowThrough', { evidence: mtgEvRef }, clearance);
    assert.equal(isProtected(valMeeting.classification), false, `ValidatePostMeetingFollowThrough (${label}) must NOT be protected`);
    const valIntake = await invokeMeasured('ValidateCommunicationIntakeConsultation', { intake: intakeRef }, clearance);
    assert.equal(isProtected(valIntake.classification), false, `ValidateCommunicationIntakeConsultation (${label}) must NOT be protected`);

    cases.push(`all-4-aip-contexts-and-validators-internal:${label}`);
  }

  // =========================================================================
  // Suite 2: Full E2E AipCommunicationIntakeConsultationWorkflow via OntologyAgent
  //          with INTERNAL model clearance AND active taskWorkflow guard!
  // =========================================================================
  await setModelClearance(db, {
    owner,
    provider: 'deepseek',
    model: 'deepseek-flash',
    clearance: { sensitivity: 'INTERNAL', compartments: [] },
    active: true,
  });

  const automation = new Automation(db, metadata, capabilities.actions);
  const tasks = new Tasks(db, metadata);
  // Attach a minimal taskWorkflow hook so Foundry agent.js line 244 activates BOTH `!decision.allowed` AND `workflow && isProtected(classification)`!
  const workflowGuardedCapabilities = {
    ...capabilities,
    taskWorkflow: () => ({
      replay: false,
      start: async () => ({
        recordEvent: async () => {},
        recordAction: () => {},
        complete: async output => output,
        fail: async () => {},
      }),
      checkTool: () => {},
      checkAction: () => {},
      allowsAction: () => true,
      instructions: [],
    }),
  };
  const agent = new OntologyAgent(db, metadata, tasks, workflowGuardedCapabilities, installation.driver());
  const worker = new Worker(tasks, agent);

  const wf = await automation.workflow(access, active, {
    revision: 0,
    name: 'AipCommunicationIntakeConsultationWorkflow',
    description: 'Regression E2E cognitive intake consultation workflow',
    steps: [],
    proposal: {
      name: 'AipCommunicationIntakeConsultation',
      mergeAction: 'MergeCommunicationIntakeConsultation',
      mergeObjectParameter: 'intake',
      goal: 'Read GetCommunicationIntakeContext, stage ProposeCommunicationIntakeConsultation, and submit_workflow_proposal.',
      actions: ['ProposeCommunicationIntakeConsultation'],
      functions: ['GetCommunicationIntakeContext', 'ListActiveOpportunities', 'ListPendingDecisions'],
      validation: { function: 'ValidateCommunicationIntakeConsultation', objectParameter: 'intake' },
      reviewers: ['sonic-reviewer'],
      timeoutSeconds: 86400,
      maxToolCalls: 10,
    },
  });
  const runCreated = await automation.run(access, active, {
    workflow: wf.id,
    object: intakeRef,
    requestId: 'egress-e2e-intake-1',
  });

  for (let i = 0; i < 8; i += 1) {
    while (await automation.runOne(ctrl.signal)) {}
    while (await worker.runOne(ctrl.signal)) {}
  }

  const { rows: runRows } = await db.query(
    `SELECT id, state, error, proposal_scenario FROM ${schema}.workflow_runs WHERE id = $1`,
    [runCreated.id],
  );
  assert.equal(runRows.length, 1);
  assert.equal(runRows[0].state, 'waiting-approval', `Expected waiting-approval, got: ${JSON.stringify(runRows[0])}`);
  assert(runRows[0].proposal_scenario, 'Expected staged Scenario ID on waiting-approval proposal');

  const { rows: blockedTraces } = await db.query(
    `SELECT event FROM ${schema}.execution_trace WHERE event->>'kind' = 'egress' AND event->>'state' = 'blocked'`,
  );
  assert.equal(blockedTraces.length, 0, `Expected ZERO blocked egress traces during intake workflow, got: ${JSON.stringify(blockedTraces)}`);

  const liveIntakeAfter = await new Objects(db, active, access).read(intakeRef);
  assert.equal(liveIntakeAfter.properties.aipConsultationStatus, 'pending', 'Live CommunicationIntake must remain unmutated until reviewer approves');
  cases.push('e2e-aip-intake-cognitive-workflow-waiting-approval-zero-egress-denied');

  // =========================================================================
  // Suite 3: Negative Security Regressions — All 8 Truly CONFIDENTIAL Targets
  //          STILL trigger isProtected(classification) & ModelEgressDenied!
  // =========================================================================
  const measureDirectRead = async (op) => {
    const acc = await Access.load(db, { owner, scopes });
    const g = new Objects(db, active, acc);
    return acc.measureEgress(() => op(g), undefined);
  };

  const oppAmountRes = await measureDirectRead(g => g.queryAll({ type: 'Opportunity', select: ['id', 'amount'] }));
  assert.equal(isProtected(oppAmountRes.classification), true);
  assert.deepEqual(oppAmountRes.classification, { sensitivity: 'CONFIDENTIAL', compartments: ['commercial_finance'] });

  const listOppsRes = await invokeMeasured('ListActiveOpportunities', {}, undefined);
  assert.equal(isProtected(listOppsRes.classification), true, 'ListActiveOpportunities reads Opportunity.amount and MUST remain CONFIDENTIAL');
  assert.deepEqual(listOppsRes.classification, {
    sensitivity: 'CONFIDENTIAL',
    compartments: ['commercial_finance', 'contact_pii'],
  });

  const personPiiRes = await measureDirectRead(g => g.queryAll({ type: 'Person', select: ['id', 'channelRef'] }));
  assert.equal(isProtected(personPiiRes.classification), true);
  assert.deepEqual(personPiiRes.classification, { sensitivity: 'CONFIDENTIAL', compartments: ['contact_pii'] });

  const dispatchPayloadRes = await measureDirectRead(g => g.queryAll({ type: 'ExternalDispatch', select: ['id', 'payloadJson'] }));
  assert.equal(isProtected(dispatchPayloadRes.classification), true);
  assert.deepEqual(dispatchPayloadRes.classification, { sensitivity: 'CONFIDENTIAL', compartments: ['external_dispatch'] });

  for (const field of ['amount', 'invoiceRef', 'paymentEvidenceRef']) {
    const msRes = await measureDirectRead(g => g.queryAll({ type: 'CommercialMilestone', select: ['id', field] }));
    assert.equal(isProtected(msRes.classification), true, `CommercialMilestone.${field} must remain CONFIDENTIAL`);
    assert.deepEqual(msRes.classification, { sensitivity: 'CONFIDENTIAL', compartments: ['commercial_finance'] });
  }

  const projRes = await measureDirectRead(g => g.read({ type: 'Project', id: 'proj-secret-1' }));
  assert.equal(isProtected(projRes.classification), true);
  assert.deepEqual(projRes.classification, { sensitivity: 'CONFIDENTIAL', compartments: ['client_delivery'] });

  const projSumRes = await measureDirectRead(g => g.read(projSumRef));
  assert.equal(isProtected(projSumRes.classification), true);
  assert.deepEqual(projSumRes.classification, { sensitivity: 'CONFIDENTIAL', compartments: ['executive_reporting'] });

  // Under INTERNAL clearance, Opportunity.amount MUST be masked to null and Project MUST deny access
  const listOppsInternal = await invokeMeasured('ListActiveOpportunities', {}, { sensitivity: 'INTERNAL', compartments: [] });
  assert.equal(listOppsInternal.result.items[0].amount, null, 'Opportunity.amount MUST be masked to null under INTERNAL clearance');
  assert.deepEqual(listOppsInternal.result.totalsByCurrency, [], 'Opportunity totals MUST not leak under INTERNAL clearance');

  await assert.rejects(
    async () => {
      const acc = await Access.load(db, { owner, scopes });
      const g = new Objects(db, active, acc);
      await acc.measureEgress(() => g.read({ type: 'Project', id: 'proj-secret-1' }), { sensitivity: 'INTERNAL', compartments: [] });
    },
    err => /denied|unavailable/i.test(err.message),
    'Project must be denied under INTERNAL model clearance',
  );

  // With CONFIDENTIAL clearance + active workflow guard (`workflow && isProtected(classification)`),
  // calling ListActiveOpportunities (which touches Opportunity.amount) MUST trip ModelEgressDenied!
  await setModelClearance(db, {
    owner,
    provider: 'deepseek',
    model: 'deepseek-flash',
    clearance: { sensitivity: 'CONFIDENTIAL', compartments: ['commercial_finance'] },
    active: true,
  });
  modeRef.mode = 'probe_confidential_opp';
  const beforeToolCount = stub.toolResults.length;
  await automation.run(access, active, {
    workflow: wf.id,
    object: intakeRef,
    requestId: 'egress-negative-confidential-probe',
  });
  for (let i = 0; i < 6; i += 1) {
    while (await automation.runOne(ctrl.signal)) {}
    while (await worker.runOne(ctrl.signal)) {}
  }
  const probeToolReply = stub.toolResults[beforeToolCount] ?? '';
  assert(
    probeToolReply.includes('Data is unavailable to the selected model'),
    `Expected ModelEgressDenied when accessing Opportunity.amount in workflow, got: ${probeToolReply}`,
  );
  const { rows: blockedAfterProbe } = await db.query(
    `SELECT event FROM ${schema}.execution_trace WHERE event->>'kind' = 'egress' AND event->>'state' = 'blocked'`,
  );
  assert(blockedAfterProbe.length >= 1, 'Expected blocked egress trace when confidential Opportunity.amount is read inside cognitive workflow');
  cases.push('negative-security-all-8-confidential-targets-still-protected-and-block-egress');

  console.log(JSON.stringify({ ok: true, cases }, null, 2));
} finally {
  stub.server.close();
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  if (db) await db.close().catch(() => {});
  rmSync(workDir, { recursive: true, force: true });
}
