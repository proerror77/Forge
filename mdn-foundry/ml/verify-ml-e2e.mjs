#!/usr/bin/env node
/**
 * Gate 1 Real Live End-to-End Verification Harness for MDNCompany Dual-Track ML Scoring Loop.
 *
 * Strictly adheres to all safety boundaries:
 * - Performs ONLY read-only queries against live http://127.0.0.1:4780 to export real historical data.
 * - NEVER mutates, restarts, or redeploys live :4780 or mdn-company-pg17.
 * - Spins up an isolated ephemeral Foundry runtime process + ephemeral loopback PG17 test DB
 *   (password=synthetic-only, random schema) + real child-process loopback ML HTTP server.
 *
 * Proves all 4 mandatory closed-loop steps in a single verified run:
 *   1. Real read-only :4780 export -> leak-free dual-track training (0 peerFingerprint overlap)
 *      -> immutable SHA-256 artifacts + featureSpecDigest + datasetSnapshotDigest.
 *   2. Foundry PR #78 lifecycle: register_compute_endpoint -> register_training_run ->
 *      complete_training_run -> register_model_artifact (plus 409 immutability check) ->
 *      bind_endpoint_model.
 *   3. Real MDNCompany business Functions & Actions calling `ctx.compute.invoke()` against
 *      the live loopback ML HTTP server -> verified non-zero `compute_invocations` in PG with
 *      exact bound `modelArtifactDigest` and real model scores.
 *   4. Real downstream business transitions (`DismissCommunicationIntake`, `AdvanceOpportunityStage`,
 *      `UpsertOutreachThread`) + `record_compute_outcome` -> verified `list_compute_outcomes` &
 *      `get_compute_invocation(includeOutcomes=true)` readback + offline error-analysis &
 *      candidate `1.0.1-candidate` immutable artifact retraining!
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveDefaultFoundryEngineDir } from '../workshop/solution-package.mjs';
import {
  DEFAULT_GATEWAY_URL,
  INTAKE_MODEL_NAME,
  OPPORTUNITY_MODEL_NAME,
} from './common.mjs';
import {
  runErrorAnalysisAndRetrain,
  syncDownstreamOutcomes,
} from './outcome-feedback.mjs';
import { registerAndBindDualTrackModels } from './register-and-bind.mjs';
import { runDualTrackTraining } from './train-scorers.mjs';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const MDN_FOUNDRY_DIR = resolve(THIS_DIR, '..');

function findFreeLoopbackPort() {
  return new Promise((resolvePort, rejectPort) => {
    const srv = net.createServer();
    srv.once('error', rejectPort);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(err => (err ? rejectPort(err) : resolvePort(port)));
    });
  });
}

async function waitForHttpHealth(url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return res.json();
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${url}: ${lastErr?.message || 'unknown'}`);
}

async function startEphemeralDockerPostgres() {
  const port = await findFreeLoopbackPort();
  const containerName = `mdn-ml-e2e-pg17-${randomUUID().slice(0, 8)}`;
  execFileSync('docker', [
    'run', '-d', '--rm',
    '--name', containerName,
    '-e', 'POSTGRES_USER=postgres',
    '-e', 'POSTGRES_PASSWORD=synthetic-only',
    '-e', 'POSTGRES_DB=foundry_ml_e2e',
    '-p', `127.0.0.1:${port}:5432`,
    'postgres:17',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    try {
      execFileSync('docker', ['exec', containerName, 'pg_isready', '-U', 'postgres', '-d', 'foundry_ml_e2e'], {
        stdio: 'ignore',
      });
      return {
        containerName,
        databaseUrl: `postgres://postgres:synthetic-only@127.0.0.1:${port}/foundry_ml_e2e`,
      };
    } catch {
      await new Promise(r => setTimeout(r, 300));
    }
  }
  try { execFileSync('docker', ['rm', '-f', containerName], { stdio: 'ignore' }); } catch {}
  throw new Error('Timed out waiting for ephemeral Docker PG17 container to become ready');
}

async function spawnLoopbackMlServer(manifestPath, port) {
  const serverScript = join(THIS_DIR, 'ml-scoring-server.mjs');
  const child = spawn(process.execPath, [
    serverScript,
    '--host', '127.0.0.1',
    '--port', String(port),
    '--manifest', manifestPath,
  ], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env },
  });
  let stderrBuf = '';
  child.stderr.on('data', chunk => { stderrBuf += chunk.toString('utf8'); });
  child.once('exit', code => {
    if (code && code !== 0) {
      stderrBuf += `\n(exited with code ${code})`;
    }
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const health = await waitForHttpHealth(`${baseUrl}/health`, 15_000);
    return { child, baseUrl, health };
  } catch (err) {
    child.kill('SIGTERM');
    throw new Error(`ML scoring server failed to start: ${err.message}\n${stderrBuf}`);
  }
}

async function main() {
  const engineDir = process.env.MDN_FOUNDRY_ENGINE_DIR || resolveDefaultFoundryEngineDir();
  const prodReadOnlyUrl = process.env.MDN_READONLY_GATEWAY_URL || DEFAULT_GATEWAY_URL;
  const fixtureDir = await mkdtemp(join(tmpdir(), 'mdn-ml-e2e-'));
  const runtimeArtifactsDir = join(fixtureDir, 'ml-artifacts');
  const installationDir = join(fixtureDir, 'installation');

  let dockerContainer = null;
  let mlChild = null;
  let foundryServer = null;
  let db = null;
  let schemaName = null;

  try {
    // -----------------------------------------------------------------------
    // Step 1: Read-only export from live :4780 -> leak-free dual-track training
    // -----------------------------------------------------------------------
    const trained = await runDualTrackTraining({
      gatewayUrl: prodReadOnlyUrl,
      outDir: runtimeArtifactsDir,
      modelVersion: '1.0.0',
      writeArtifacts: true,
    });

    assert.equal(trained.intakeArtifact.splitAudit.trainHoldoutOverlapCount, 0, 'Must have 0 peerFingerprint overlap (train/holdout)');
    assert.equal(trained.intakeArtifact.splitAudit.trainValOverlapCount, 0, 'Must have 0 peerFingerprint overlap (train/val)');
    assert.equal(trained.intakeArtifact.splitAudit.valHoldoutOverlapCount, 0, 'Must have 0 peerFingerprint overlap (val/holdout)');
    assert.ok(trained.intakeArtifact.splitAudit.counts.totalLabeled >= 1000, 'Expected real historical CommunicationIntake volume');
    assert.ok(trained.opportunityArtifact.segmentAudit.segmentCounts.historical_boss_interview_lost >= 10, 'Expected separated BOSS job-interview lost records');

    // -----------------------------------------------------------------------
    // Step 2: Start real loopback ML HTTP scoring server child process
    // -----------------------------------------------------------------------
    const mlPort = await findFreeLoopbackPort();
    const mlProc = await spawnLoopbackMlServer(trained.paths.latestManifestPath, mlPort);
    mlChild = mlProc.child;
    assert.equal(mlProc.health.status, 'ok');
    assert.equal(mlProc.health.loopbackOnly, true);
    assert.equal(mlProc.health.models.intake.artifactDigest, trained.intakeArtifact.artifactDigest);
    assert.equal(mlProc.health.models.opportunity.artifactDigest, trained.opportunityArtifact.artifactDigest);

    // -----------------------------------------------------------------------
    // Step 3: Start isolated ephemeral PG17 + isolated Foundry gateway
    // -----------------------------------------------------------------------
    let databaseUrl = process.env.MDN_TEST_DATABASE_URL;
    if (!databaseUrl) {
      const pg = await startEphemeralDockerPostgres();
      dockerContainer = pg.containerName;
      databaseUrl = pg.databaseUrl;
    } else {
      const parsed = new URL(databaseUrl);
      if (parsed.protocol !== 'postgres:' || parsed.hostname !== '127.0.0.1' || parsed.password !== 'synthetic-only') {
        throw new Error('MDN_TEST_DATABASE_URL must be loopback 127.0.0.1 with password=synthetic-only');
      }
    }

    const fromEngine = rel => import(pathToFileURL(resolve(engineDir, rel)).href);
    const [
      { loadInstallation },
      { Database },
      { Metadata },
      { Indexing },
      { Access, businessGrants, setGrants },
      { createHostApp },
      { readConfig },
    ] = await Promise.all([
      fromEngine('packages/runtime/installation.js'),
      fromEngine('packages/runtime/database.js'),
      fromEngine('packages/runtime/metadata.js'),
      fromEngine('packages/runtime/indexing.js'),
      fromEngine('packages/runtime/access.js'),
      fromEngine('apps/gateway/host.js'),
      fromEngine('packages/core/config.js'),
    ]);

    const manifest = execFileSync(process.execPath, [
      join(MDN_FOUNDRY_DIR, 'package-installation.mjs'),
      engineDir,
      installationDir,
    ], { encoding: 'utf8' }).trim();
    const installation = await loadInstallation(manifest);
    const { model } = installation;
    assert.equal(model.document.id, 'MDNCompany');

    schemaName = 'eigos_ml_e2e_' + randomUUID().replaceAll('-', '').slice(0, 16);
    db = new Database(databaseUrl, schemaName, installation.runtimeId('mdn-ml-e2e'));
    await db.initialize();

    const publisher = { owner: 'ml-e2e-publisher', scopes: ['ontology:read', 'ontology:write'] };
    await setGrants(db, publisher.owner, [{ resource: model.document.id, permission: 'manage_definition' }]);
    const capabilities = installation.assemble(db);
    const metadata = new Metadata(db, model.document.id);
    await metadata.publish(model.document, capabilities, await Access.load(db, publisher));
    const indexing = new Indexing(db, metadata);

    async function drainIndexing() {
      let count = 0;
      while (await indexing.runOne()) count += 1;
      return count;
    }

    const owner = 'ml-e2e-operator';
    const writeScopes = ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write'];
    const principals = new Map([
      ['ml-e2e-operator-token', { owner, scopes: writeScopes, clientId: 'ml-e2e-operator' }],
    ]);

    const config = readConfig({
      DATABASE_URL: databaseUrl,
      EIGOS_AUTH_MODE: 'development',
      EIGOS_DEV_TOKEN: 'e2e-unused-token-'.repeat(2),
      PUBLIC_URL: 'http://127.0.0.1',
    });

    const snapshotStorageRoot = join(fixtureDir, 'pipeline-snapshots');
    const hostResult = createHostApp(
      config,
      db,
      capabilities,
      model.document.id,
      async tok => principals.get(tok),
      undefined,
      { dataConnections: { allowLocalHttp: true, snapshotStorageRoot, allowedInputRoots: [fixtureDir] } },
    );
    foundryServer = hostResult.app.listen(0, '127.0.0.1');
    await once(foundryServer, 'listening');
    const sandboxBase = `http://127.0.0.1:${foundryServer.address().port}`;
    const sandboxToken = 'ml-e2e-operator-token';

    await setGrants(db, owner, [
      ...businessGrants(model),
      { resource: model.document.id, permission: 'manage_definition' },
      { resource: model.document.id, permission: 'edit_definition' },
      { resource: model.document.id, permission: 'ingest_source' },
      ...model.resolvedDocument.dataSources.map(ds => ({
        resource: `${model.document.id}/datasource/${ds.apiName}`,
        permission: 'ingest_source',
      })),
    ]);

    // Configure deferred effect callback strictly toward our isolated sandbox (NEVER :4780!)
    process.env.MDN_EFFECT_CALLBACK_URL = sandboxBase;
    process.env.MDN_EFFECT_CALLBACK_TOKEN = sandboxToken;

    async function gwPost(path, body) {
      const res = await fetch(`${sandboxBase}${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${sandboxToken}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
      const text = await res.text();
      let data;
      try { data = JSON.parse(text); } catch { data = { raw: text }; }
      return { status: res.status, data };
    }
    async function gwOk(path, body) {
      const r = await gwPost(path, body);
      assert.equal(r.status, 200, `POST ${path} failed (${r.status}): ${JSON.stringify(r.data)}`);
      return r.data;
    }

    // -----------------------------------------------------------------------
    // Step 4: Foundry PR #78 Immutable ML Lifecycle Registration & Binding
    // -----------------------------------------------------------------------
    const regResult = await registerAndBindDualTrackModels({
      gatewayUrl: sandboxBase,
      token: sandboxToken,
      mlServerBaseUrl: mlProc.baseUrl,
      manifestPath: trained.paths.latestManifestPath,
    });
    assert.equal(regResult.intake.binding.bindingStatus, 'active');
    assert.equal(regResult.intake.binding.artifactDigest, trained.intakeArtifact.artifactDigest);
    assert.equal(regResult.opportunity.binding.bindingStatus, 'active');
    assert.equal(regResult.opportunity.binding.artifactDigest, trained.opportunityArtifact.artifactDigest);

    // Immutability check: re-registering same (modelName, modelVersion) with DIFFERENT digest MUST fail 409!
    const immutabilityCheck = await gwPost('/ontology/services/register_model_artifact', {
      artifactDigest: 'f'.repeat(64),
      modelName: INTAKE_MODEL_NAME,
      modelVersion: '1.0.0',
      artifactKind: 'weights_bundle',
      artifactUri: 'file:///tampered.json',
    });
    assert.equal(immutabilityCheck.status, 409, 'Immutable ModelArtifact must fail closed with 409 on digest overwrite');

    // -----------------------------------------------------------------------
    // Step 5: Seed anonymized test entities into isolated sandbox DB
    // -----------------------------------------------------------------------
    await gwOk('/ontology/actions', {
      action: 'RegisterOrganization',
      requestId: 'seed-org-comm',
      input: {
        id: 'org-e2e-comm',
        name: 'Sandbox Commercial Prospect',
        orgRole: 'prospect',
        customerStatus: 'contacted',
        sourceChannel: '朋友介绍',
      },
    });
    await gwOk('/ontology/actions', {
      action: 'RegisterOrganization',
      requestId: 'seed-org-boss',
      input: {
        id: 'org-e2e-boss',
        name: 'Sandbox Historical Interview Org',
        orgRole: 'prospect',
        sourceChannel: '招聘/面试',
      },
    });
    await gwOk('/ontology/actions', {
      action: 'RegisterPerson',
      requestId: 'seed-person-owner',
      input: {
        id: 'person-e2e-owner',
        name: 'Sandbox Operator',
        organizations: [{ type: 'Organization', id: 'org-e2e-comm' }],
      },
    });
    await gwOk('/ontology/actions', {
      action: 'RecordOpportunity',
      requestId: 'seed-opp-comm',
      input: {
        id: 'opp-e2e-comm-1',
        name: 'Enterprise AI-Native R&D Transformation Pilot',
        stage: 'lead',
        pipelineTrack: 'client_sales',
        opportunityType: 'sales',
        pricingStatus: 'unpriced',
        amount: 135000,
        currency: 'USD',
        nextAction: '发送 9 个月试点方案与报价 SOW',
        nextActionDue: '2026-12-15T10:00:00Z',
        sourceSystem: 'operation_forge_crm',
        sourceId: 'e2e-opp-comm-1',
        occurredAt: '2026-12-01T10:00:00Z',
        ownerPerson: { type: 'Person', id: 'person-e2e-owner' },
        organization: { type: 'Organization', id: 'org-e2e-comm' },
      },
    });
    await gwOk('/ontology/actions', {
      action: 'RecordOpportunity',
      requestId: 'seed-opp-boss',
      input: {
        id: 'opp-e2e-boss-lost',
        name: 'BOSS直聘技术总监面试未推进',
        stage: 'lost',
        sourceSystem: 'operation_forge_crm',
        sourceId: 'e2e-opp-boss-lost',
        occurredAt: '2026-11-20T10:00:00Z',
        ownerPerson: { type: 'Person', id: 'person-e2e-owner' },
        organization: { type: 'Organization', id: 'org-e2e-boss' },
      },
    });

    // Seed CommunicationIntake via native Foundry CommIntakeSource submit_index + Indexing
    await gwOk('/ontology/services/submit_index', {
      source: 'CommIntakeSource',
      stream: 'ml-e2e-intake-seed',
      offset: 1,
      mode: 'batch',
      observedAt: '2026-12-08T10:00:00Z',
      rows: [
        {
          id: 'ci-e2e-commercial-1',
          name: 'Feishu 商业咨询线索',
          channel: 'feishu_im',
          triageState: 'ingested',
          relationshipClass: 'lead',
          sellerSide: true,
          actionableSales: false,
          confidence: 60,
          projectKey: 'ai-rd-pilot',
          peerLabel: 'Sandbox Prospect',
          peerFingerprint: 'fp-e2e-peer-1',
          topicSummary: '讨论企业 AI 原生研发转型 9 个月试点方案、SOW 交付与顾问报价',
          classifierMode: 'jev_structured',
          dataScope: 'company_internal',
          direction: 'bidirectional',
          threadRef: 'feishu:thread-e2e-1',
          lastInboundAt: '2026-12-08T09:50:00Z',
          lastOutboundAt: '2026-12-08T09:00:00Z',
          replyState: 'awaiting_reply',
          collateralIntent: 'company_intro',
          ownerPersonId: 'person-e2e-owner',
          matchedOrganizationId: 'org-e2e-comm',
          matchedOpportunityId: 'opp-e2e-comm-1',
          sourceSystem: 'feishu_im',
          sourceId: 'src-e2e-comm-1',
          sourceVersion: 'v1',
          occurredAt: '2026-12-08T10:00:00Z',
          confirmationState: 'provisional',
        },
        {
          id: 'ci-e2e-noise-1',
          name: '系统登录验证码通知',
          channel: 'feishu_im',
          triageState: 'ingested',
          relationshipClass: 'service',
          sellerSide: false,
          actionableSales: false,
          confidence: 10,
          projectKey: 'system-noise',
          peerLabel: 'System Alert',
          peerFingerprint: 'fp-e2e-peer-noise',
          topicSummary: '您的账号首次登录验证码提醒，如非本人操作请忽略',
          classifierMode: 'jev_structured',
          dataScope: 'company_internal',
          direction: 'inbound',
          threadRef: 'feishu:thread-e2e-noise',
          lastInboundAt: '2026-12-08T10:05:00Z',
          replyState: 'no_reply_needed',
          collateralIntent: 'none',
          ownerPersonId: 'person-e2e-owner',
          sourceSystem: 'feishu_im',
          sourceId: 'src-e2e-noise-1',
          sourceVersion: 'v1',
          occurredAt: '2026-12-08T10:05:00Z',
          confirmationState: 'provisional',
        },
      ],
      deleted: [],
    });
    await drainIndexing();

    // -----------------------------------------------------------------------
    // Step 6: Invoke real MDNCompany Functions & Actions (`ctx.compute.invoke()`)
    // -----------------------------------------------------------------------
    const fnIntakeComm = await gwOk('/ontology/functions', {
      function: 'ScoreCommunicationIntakePriority',
      input: { intake: { type: 'CommunicationIntake', id: 'ci-e2e-commercial-1' } },
    });
    assert.equal(fnIntakeComm.artifactDigest, trained.intakeArtifact.artifactDigest);
    assert.equal(fnIntakeComm.modelName, INTAKE_MODEL_NAME);
    assert.ok(fnIntakeComm.priorityScore >= 0 && fnIntakeComm.priorityScore <= 100);

    const fnIntakeNoise = await gwOk('/ontology/functions', {
      function: 'ScoreCommunicationIntakePriority',
      input: { intake: { type: 'CommunicationIntake', id: 'ci-e2e-noise-1' } },
    });
    assert.ok(
      fnIntakeComm.calibratedProbability > fnIntakeNoise.calibratedProbability,
      `Expected commercial intake prob (${fnIntakeComm.calibratedProbability}) > system noise prob (${fnIntakeNoise.calibratedProbability})`,
    );

    const fnOppComm = await gwOk('/ontology/functions', {
      function: 'ScoreOpportunityPriority',
      input: { opportunity: { type: 'Opportunity', id: 'opp-e2e-comm-1' } },
    });
    assert.equal(fnOppComm.artifactDigest, trained.opportunityArtifact.artifactDigest);
    assert.equal(fnOppComm.commercialSegment, 'b2b_commercial');
    assert.equal(fnOppComm.isHistoricalJobInterviewLost, false);
    assert.match(fnOppComm.coldStartNotice, /n_won=1/);

    const fnOppBoss = await gwOk('/ontology/functions', {
      function: 'ScoreOpportunityPriority',
      input: { opportunity: { type: 'Opportunity', id: 'opp-e2e-boss-lost' } },
    });
    assert.equal(fnOppBoss.commercialSegment, 'historical_boss_interview_lost');
    assert.equal(fnOppBoss.isHistoricalJobInterviewLost, true);
    assert.equal(fnOppBoss.priorityBand, 'excluded_non_commercial');
    assert.equal(fnOppBoss.priorityScore, 0);

    // Persisted scoring Actions (persist `lastMlComputeInvocationId` on objects!)
    await gwOk('/ontology/actions', {
      action: 'RecordCommunicationIntakePriorityScore',
      requestId: 'act-score-intake-1',
      input: { intake: { type: 'CommunicationIntake', id: 'ci-e2e-commercial-1' } },
    });
    await gwOk('/ontology/actions', {
      action: 'RecordOpportunityPriorityScore',
      requestId: 'act-score-opp-1',
      input: { opportunity: { type: 'Opportunity', id: 'opp-e2e-comm-1' } },
    });

    const scoredIntakeObj = await gwOk('/ontology/services/read_object', {
      object: { type: 'CommunicationIntake', id: 'ci-e2e-commercial-1' },
    });
    const scoredOppObj = await gwOk('/ontology/services/read_object', {
      object: { type: 'Opportunity', id: 'opp-e2e-comm-1' },
    });
    const intakeInvocationId = scoredIntakeObj.properties.lastMlComputeInvocationId;
    const oppInvocationId = scoredOppObj.properties.lastMlComputeInvocationId;
    assert.ok(intakeInvocationId, 'CommunicationIntake must store lastMlComputeInvocationId');
    assert.ok(oppInvocationId, 'Opportunity must store lastMlComputeInvocationId');

    // Verify non-zero persisted `compute_invocations` in isolated PostgreSQL!
    const pgCounts = (await db.query(
      `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status='succeeded')::int AS succeeded
       FROM ${schemaName}.compute_invocations`,
    )).rows[0];
    assert.ok(pgCounts.total >= 6 && pgCounts.succeeded >= 6, `Expected >= 6 succeeded compute_invocations, got ${JSON.stringify(pgCounts)}`);

    const invReadback = await gwOk('/ontology/services/get_compute_invocation', {
      invocationId: intakeInvocationId,
    });
    assert.equal(invReadback.status, 'succeeded');
    assert.equal(invReadback.modelArtifactDigest, trained.intakeArtifact.artifactDigest);

    // P0-3 live PG verification: CONFIDENTIAL Opportunity.amount must NEVER be stored in INTERNAL compute_invocations.request_payload!
    const oppInvRow = (await db.query(
      `SELECT request_payload FROM ${schemaName}.compute_invocations WHERE id = $1`,
      [oppInvocationId],
    )).rows[0];
    assert.ok(oppInvRow?.request_payload?.input, 'Expected persisted request_payload.input');
    for (const forbidden of ['amount', 'hasAmount', 'amountUsdApprox', 'currency', 'pricingStatus', 'orgCustomerStatus', 'linkedEvidenceCount', 'linkedIntakeCount', 'daysSinceLastTouch']) {
      assert.equal(
        Object.hasOwn(oppInvRow.request_payload.input, forbidden),
        false,
        `Persisted compute_invocations.request_payload.input must NEVER contain ${forbidden}`,
      );
    }

    // -----------------------------------------------------------------------
    // Step 7: Real Downstream Transitions + `record_compute_outcome` Closed Loop
    // -----------------------------------------------------------------------
    // 7a. Triage CommunicationIntake (escalates to Decision) -> DismissCommunicationIntake (human override)
    await gwOk('/ontology/actions', {
      action: 'TriageCommunicationIntake',
      requestId: 'act-triage-intake-1',
      input: { intake: { type: 'CommunicationIntake', id: 'ci-e2e-commercial-1' } },
    });
    const triagedIntake = await gwOk('/ontology/services/read_object', {
      object: { type: 'CommunicationIntake', id: 'ci-e2e-commercial-1' },
    });
    const linkedDecisions = await gwOk('/ontology/services/follow_links', {
      object: { type: 'CommunicationIntake', id: 'ci-e2e-commercial-1' },
      link: 'escalatedDecision',
    });
    const decisionList = Array.isArray(linkedDecisions) ? linkedDecisions : (linkedDecisions.items || []);
    assert.equal(decisionList.length, 1, 'Expected TriageCommunicationIntake to create 1 escalated Decision');

    await gwOk('/ontology/actions', {
      action: 'DismissCommunicationIntake',
      requestId: 'act-dismiss-intake-1',
      input: {
        intake: { type: 'CommunicationIntake', id: 'ci-e2e-commercial-1' },
        decision: decisionList[0].ref,
        expectedIntakeRevision: triagedIntake.revision,
        expectedDecisionRevision: decisionList[0].revision,
        disposition: 'no_action',
      },
    });

    // 7b. AdvanceOpportunityStage (lead -> qualified) on scored commercial Opportunity
    await gwOk('/ontology/actions', {
      action: 'AdvanceOpportunityStage',
      requestId: 'act-advance-opp-1',
      input: {
        opportunity: { type: 'Opportunity', id: 'opp-e2e-comm-1' },
        expectedRevision: scoredOppObj.revision,
        stage: 'qualified',
      },
    });

    // 7c. UpsertOutreachThread reaching `replied` linked to scored Opportunity
    await gwOk('/ontology/actions', {
      action: 'UpsertOutreachThread',
      requestId: 'act-upsert-outreach-1',
      input: {
        channel: 'feishu_im',
        threadRef: 'feishu:thread-e2e-1',
        name: 'Sandbox Prospect · feishu_im · Pilot',
        peerLabel: 'Sandbox Prospect',
        peerFingerprint: 'fp-e2e-peer-1',
        subject: 'Enterprise AI-Native R&D Transformation Pilot',
        direction: 'bidirectional',
        lastOutboundAt: '2026-12-08T09:00:00Z',
        lastInboundAt: '2026-12-08T11:00:00Z',
        lastMessageSummary: '客户已回复确认本周安排深度方案沟通',
        ownerPerson: { type: 'Person', id: 'person-e2e-owner' },
        organization: { type: 'Organization', id: 'org-e2e-comm' },
        opportunity: { type: 'Opportunity', id: 'opp-e2e-comm-1' },
      },
    });

    // Execute all queued Foundry `action_effects` (`RecordMlComputeOutcomeEffect`) -> real POST /ontology/services/record_compute_outcome!
    let effectsDrained = 0;
    while (await capabilities.effects.runOne()) {
      effectsDrained += 1;
    }
    assert.ok(effectsDrained >= 3, `Expected >= 3 RecordMlComputeOutcomeEffect executions, got ${effectsDrained}`);

    // Verify `syncDownstreamOutcomes` reconciler is idempotent (0 duplicates for already-recorded outcomes)
    const syncCheck = await syncDownstreamOutcomes({
      gatewayUrl: sandboxBase,
      token: sandboxToken,
    });
    assert.equal(syncCheck.recordedCount, 0, 'Reconciler must not duplicate outcomes already persisted by RecordMlComputeOutcomeEffect');

    // Read back persisted outcomes via Foundry PR #78 APIs!
    const outcomesListRes = await gwOk('/ontology/services/list_compute_outcomes', { limit: 100 });
    const outcomes = outcomesListRes.items || [];
    assert.ok(outcomes.length >= 3, `Expected >= 3 persisted outcomes in list_compute_outcomes, got ${outcomes.length}`);

    const intakeInvWithOutcomes = await gwOk('/ontology/services/get_compute_invocation', {
      invocationId: intakeInvocationId,
      includeOutcomes: true,
    });
    assert.ok((intakeInvWithOutcomes.outcomes || []).length >= 1, 'Expected outcome attached to intake invocation');

    const oppInvWithOutcomes = await gwOk('/ontology/services/get_compute_invocation', {
      invocationId: oppInvocationId,
      includeOutcomes: true,
    });
    assert.ok((oppInvWithOutcomes.outcomes || []).length >= 2, 'Expected stage + outreach outcomes attached to opp invocation');

    // -----------------------------------------------------------------------
    // Step 8: Offline Error-Analysis & Candidate Immutable Retraining (`1.0.1-candidate`)
    // -----------------------------------------------------------------------
    const retrainRes = await runErrorAnalysisAndRetrain({
      gatewayUrl: sandboxBase,
      token: sandboxToken,
      snapshotPath: trained.paths.snapshotPath,
      baselineReportPath: trained.paths.reportPath,
      outDir: runtimeArtifactsDir,
      candidateVersion: '1.0.1-candidate',
      writeArtifacts: true,
    });
    assert.equal(retrainRes.ok, true);
    assert.ok(retrainRes.errorAnalysis.totalBinaryEvaluated >= 3);
    assert.ok(retrainRes.candidateTrain.intakeArtifact.artifactDigest);
    assert.ok(retrainRes.candidateTrain.opportunityArtifact.artifactDigest);

    // Final E2E summary (strictly anonymized aggregate metrics & IDs — ZERO PII!)
    const proofSummary = {
      ok: true,
      readOnlySourceGateway: prodReadOnlyUrl,
      prodMutated: false,
      isolatedSandboxGateway: sandboxBase,
      loopbackMlServer: mlProc.baseUrl,
      datasetCounts: trained.report.datasetCounts,
      datasetSnapshotDigest: trained.datasetSnapshotDigest,
      featureSpecDigest: trained.featureSpecDigest,
      models: {
        intake: {
          modelName: trained.intakeArtifact.modelName,
          modelVersion: trained.intakeArtifact.modelVersion,
          artifactDigest: trained.intakeArtifact.artifactDigest,
          endpointId: regResult.intake.endpoint.id,
          endpointRid: regResult.intake.endpoint.rid,
          trainingRunId: regResult.intake.trainingRun.id,
          modelArtifactId: regResult.intake.modelArtifact.id,
          bindingId: regResult.intake.binding.id,
          bindingStatus: regResult.intake.binding.bindingStatus,
          splitAudit: trained.intakeArtifact.splitAudit,
          holdoutMetrics: trained.intakeArtifact.evaluation.holdout,
          holdoutDismissedSlice: trained.intakeArtifact.evaluation.holdoutDismissedSlice,
          grouped5FoldCvAllPeers: trained.intakeArtifact.evaluation.grouped5FoldCvAllPeers,
        },
        opportunity: {
          modelName: trained.opportunityArtifact.modelName,
          modelVersion: trained.opportunityArtifact.modelVersion,
          artifactDigest: trained.opportunityArtifact.artifactDigest,
          endpointId: regResult.opportunity.endpoint.id,
          endpointRid: regResult.opportunity.endpoint.rid,
          trainingRunId: regResult.opportunity.trainingRun.id,
          modelArtifactId: regResult.opportunity.modelArtifact.id,
          bindingId: regResult.opportunity.binding.id,
          bindingStatus: regResult.opportunity.binding.bindingStatus,
          segmentAudit: trained.opportunityArtifact.segmentAudit,
          splitAudit: trained.opportunityArtifact.splitAudit,
          coldStartNotice: trained.opportunityArtifact.coldStartNotice,
          holdoutMetrics: trained.opportunityArtifact.evaluation.holdout,
          grouped5FoldCvCommercial: trained.opportunityArtifact.evaluation.grouped5FoldCvCommercial,
        },
      },
      immutabilityConflict409Verified: immutabilityCheck.status === 409,
      liveComputeProof: {
        computeInvocationsTableCounts: pgCounts,
        intakeFunctionInvocationId: fnIntakeComm.computeInvocationId,
        intakeFunctionPriorityScore: fnIntakeComm.priorityScore,
        intakeNoisePriorityScore: fnIntakeNoise.priorityScore,
        opportunityFunctionInvocationId: fnOppComm.computeInvocationId,
        opportunityFunctionPriorityScore: fnOppComm.priorityScore,
        bossInterviewLostSegment: fnOppBoss.commercialSegment,
        bossInterviewLostBand: fnOppBoss.priorityBand,
        persistedIntakeInvocationId: intakeInvocationId,
        persistedOpportunityInvocationId: oppInvocationId,
      },
      outcomeClosedLoopProof: {
        actionEffectsDrained: effectsDrained,
        reconcilerRecordedExtra: syncCheck.recordedCount,
        totalPersistedOutcomes: outcomes.length,
        outcomeIds: outcomes.map(o => ({
          id: o.id,
          invocationId: o.invocationId,
          outcomeLabel: o.outcomeLabel,
          actualValue: o.actualValue,
          modelArtifactDigest: o.modelArtifactDigest,
        })),
        errorAnalysisOverall: retrainRes.errorAnalysis.overall,
        candidateRetrainVersion: retrainRes.comparison.candidateVersion,
        candidateIntakeArtifactDigest: retrainRes.comparison.intake.artifactDigest,
        candidateOpportunityArtifactDigest: retrainRes.comparison.opportunity.artifactDigest,
      },
    };

    console.log(JSON.stringify(proofSummary, null, 2));
  } finally {
    if (foundryServer) {
      await new Promise(resolveClose => foundryServer.close(() => resolveClose()));
    }
    if (mlChild) {
      mlChild.kill('SIGTERM');
    }
    if (db && schemaName) {
      await db.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`).catch(() => {});
      await db.close().catch(() => {});
    }
    if (dockerContainer) {
      try { execFileSync('docker', ['rm', '-f', dockerContainer], { stdio: 'ignore' }); } catch {}
    }
    await rm(fixtureDir, { recursive: true, force: true }).catch(() => {});
  }
}

await main();
