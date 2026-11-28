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

function parseArgs(argv) {
  let engineDirectory = null;
  let seedPath = join(scriptDir, 'data', 'initial-ledger-seed.json');
  let referenceTime = null;
  let withinDays = 14;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--seed') {
      seedPath = resolve(argv[++i] ?? '');
    } else if (arg === '--reference-time') {
      referenceTime = argv[++i] ?? null;
    } else if (arg === '--within-days') {
      withinDays = Number.parseInt(argv[++i] ?? '14', 10);
    } else if (arg.startsWith('--')) {
      throw new Error(`未知参数: ${arg}`);
    } else if (!engineDirectory) {
      engineDirectory = resolve(arg);
    } else {
      throw new Error(`多余的位置参数: ${arg}`);
    }
  }

  if (!engineDirectory) {
    throw new Error(
      '用法: node mdn-foundry/replay-initial-ledger.mjs <FOUNDRY_ENGINE_DIR> [--seed <path-to-seed.json>] [--reference-time <ISO>] [--within-days <int>]',
    );
  }
  if (!Number.isInteger(withinDays) || withinDays < 1 || withinDays > 365) {
    throw new Error(`--within-days 必须是 1..365 的整数，收到: ${withinDays}`);
  }
  return { engineDirectory, seedPath, referenceTime, withinDays };
}

const { engineDirectory, seedPath, referenceTime: cliReferenceTime, withinDays } = parseArgs(process.argv.slice(2));

const fromEngine = path => import(pathToFileURL(resolve(engineDirectory, path)).href);
const engineRequire = createRequire(resolve(engineDirectory, 'apps/gateway/host.js'));
const importEngineDep = async name => import(pathToFileURL(engineRequire.resolve(name)).href);

const [
  { loadInstallation },
  { Database },
  { Metadata },
  { Access, businessGrants, setGrants },
  { createHostApp },
  { readConfig },
  pgModule,
] = await Promise.all([
  fromEngine('packages/runtime/installation.js'),
  fromEngine('packages/runtime/database.js'),
  fromEngine('packages/runtime/metadata.js'),
  fromEngine('packages/runtime/access.js'),
  fromEngine('apps/gateway/host.js'),
  fromEngine('packages/core/config.js'),
  importEngineDep('pg'),
]);

const pg = pgModule.default;

function compact(fields) {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => {
      if (value === undefined || value === null) return false;
      if (typeof value === 'string' && value.trim().length === 0) return false;
      return true;
    }),
  );
}

function isIsoDateTime(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value);
}

function extractProvenance(provenance) {
  if (!provenance || typeof provenance !== 'object') return {};
  return compact({
    sourceSystem: provenance.sourceSystem,
    sourceId: provenance.sourceId,
    sourceVersion: provenance.sourceVersion,
    occurredAt: isIsoDateTime(provenance.occurredAt) ? provenance.occurredAt : undefined,
    confirmationState: provenance.confirmationState,
  });
}

function sanitizeEvidence(ev) {
  assert(ev && typeof ev === 'object', '缺少证据对象');
  return compact({
    sourceRef: ev.sourceRef,
    sourceVersion: ev.sourceVersion,
    occurredAt: ev.occurredAt,
    sourceSystem: ev.sourceSystem,
    sourceId: ev.sourceId,
    confirmationState: ev.confirmationState,
    notes: ev.notes,
  });
}

const CLOSED_QUESTION_STATUSES = new Set([
  'resolved',
  'closed',
  'decided',
  'superseded',
  'confirmed',
  'done',
  'closed_by_operator',
  'operator_confirmed',
]);

function isOpenQuestionPending(oq) {
  if (!oq || typeof oq !== 'object') return false;
  if (oq.resolved === true || oq.closed === true) return false;
  if (typeof oq.status === 'string' && CLOSED_QUESTION_STATUSES.has(oq.status.toLowerCase())) return false;
  return true;
}

function toDecisionId(rawId) {
  const cleaned = String(rawId).toLowerCase().replace(/[^a-z0-9._-]/g, '-');
  return `dec-${cleaned}`.slice(0, 80);
}

async function ensurePostgres() {
  let url = process.env.MDN_TEST_DATABASE_URL;
  let containerId = null;
  if (!url) {
    containerId = 'mdn-replay-' + randomUUID().slice(0, 12);
    execFileSync('docker', [
      'run', '--detach', '--rm', '--name', containerId,
      '--publish', '127.0.0.1::5432',
      '--env', 'POSTGRES_PASSWORD=synthetic-only',
      'postgres:17',
    ], { stdio: 'ignore' });
    const portMapping = execFileSync('docker', ['port', containerId, '5432/tcp'], { encoding: 'utf8' })
      .trim()
      .split('\n')[0];
    url = `postgres://postgres:synthetic-only@${portMapping}/postgres`;
  }
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'postgres:' || endpoint.hostname !== '127.0.0.1' || endpoint.password !== 'synthetic-only') {
    throw new Error('回放验证仅允许使用回环地址 127.0.0.1 且口令为 synthetic-only 的临时 PostgreSQL 17');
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

const seed = JSON.parse(await readFile(seedPath, 'utf8'));
assert.equal(seed.targetOntology, 'MDNCompany', `seed targetOntology 必须为 MDNCompany，收到: ${seed.targetOntology}`);
assert.equal(seed.targetOntologyVersion, '0.2.0', `seed targetOntologyVersion 必须为 0.2.0，收到: ${seed.targetOntologyVersion}`);

const referenceTime = cliReferenceTime ?? (isIsoDateTime(seed.generatedAt) ? seed.generatedAt : '2026-11-28T12:00:00Z');
const fixture = await mkdtemp(join(tmpdir(), 'mdn-ledger-replay-'));
let db;
let server;
let containerId;

try {
  const pgInfo = await ensurePostgres();
  const databaseUrl = pgInfo.url;
  containerId = pgInfo.containerId;

  const manifest = execFileSync(process.execPath, [
    join(scriptDir, 'package-installation.mjs'),
    engineDirectory,
    fixture,
  ], { encoding: 'utf8' }).trim();
  const installation = await loadInstallation(manifest);
  const { model } = installation;
  assert.equal(model.document.id, 'MDNCompany');
  assert.equal(model.document.version, '0.2.0');

  db = new Database(
    databaseUrl,
    'eigos_mdn_replay_' + randomUUID().replaceAll('-', ''),
    installation.runtimeId('mdn-company-ledger-replay'),
  );
  await db.initialize();

  const publisher = { owner: 'replay-publisher', scopes: [] };
  await setGrants(db, publisher.owner, [{ resource: model.document.id, permission: 'manage_definition' }]);
  const capabilities = installation.assemble(db);
  const published = await new Metadata(db, model.document.id)
    .publish(model.document, capabilities, await Access.load(db, publisher));

  const owner = 'mdn-company-operator';
  await setGrants(db, owner, businessGrants(model));

  const principals = new Map([
    ['operator', { owner, scopes: ['ontology:read', 'ontology:write'], clientId: 'mdn-replay-operator' }],
    ['reader', { owner, scopes: ['ontology:read'], clientId: 'mdn-executive-reader' }],
  ]);

  const config = readConfig({
    DATABASE_URL: databaseUrl,
    EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: 'unused-replay-token-'.repeat(2),
    PUBLIC_URL: 'http://127.0.0.1',
  });
  const { app } = createHostApp(config, db, capabilities, model.document.id, async token => principals.get(token));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;

  async function call(path, body, token = 'operator') {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    return { status: response.status, data: await response.json() };
  }

  async function ok(pending, contextLabel = '') {
    const { status, data } = await pending;
    assert.equal(status, 200, `${contextLabel} expected 200, got ${status}: ${JSON.stringify(data)}`);
    return data;
  }

  const action = (name, requestId, input, token = 'operator') =>
    call('/ontology/actions', { action: name, requestId, input }, token);
  const query = (input, token = 'reader') =>
    ok(call('/ontology/query', { query: input }, token), `query ${input.type}`).then(res => res.items);
  const fn = (name, input = {}, token = 'reader') =>
    ok(call('/ontology/functions', { function: name, input }, token), `fn ${name}`);
  const follow = (object, link, type, token = 'reader') =>
    query({ type, from: { object, link } }, token);
  const readOne = async (type, id, token = 'reader') => {
    const [item] = await query({ type, where: { id } }, token);
    assert(item, `Missing ${type}:${id}`);
    return item;
  };

  // Verify Gateway health & published release digest
  const health = await ok(call('/health'), 'GET /health');
  assert.equal(health.ontologyRelease, published.release);
  assert.equal(health.definitionDigest, model.digest);

  // Track every executed write action for full idempotent replay verification
  const executedActions = [];
  async function runAction(name, requestId, input) {
    const result = await ok(action(name, requestId, input), `${name}(${requestId})`);
    executedActions.push({ name, requestId, input, result });
    return result;
  }

  // =========================================================================
  // Step 1: RegisterOrganization (all organizations)
  // =========================================================================
  const orgRefs = new Map();
  for (const org of seed.organizations ?? []) {
    const aliases = Array.isArray(org.aliases)
      ? org.aliases.filter(a => typeof a === 'string' && a.trim().length > 0)
      : undefined;
    const mergedSources = Array.isArray(org.additionalProvenance) && org.additionalProvenance.length > 0
      ? `归并来源: ${org.additionalProvenance.map(p => p.sourceId).filter(Boolean).join(', ')}`
      : undefined;
    const notes = org.notes ?? mergedSources;

    const input = compact({
      id: org.id,
      name: org.name,
      orgRole: org.orgRole,
      legalName: org.legalName,
      aliases: aliases?.length ? aliases : undefined,
      partnerType: org.partnerType,
      customerStatus: org.customerStatus,
      notes,
      ...extractProvenance(org.provenance),
    });
    const ref = await runAction('RegisterOrganization', `seed:org:${org.id}`, input);
    orgRefs.set(org.id, ref);
  }

  // Verify reader cannot write (403)
  if ((seed.organizations ?? []).length > 0) {
    const firstOrg = seed.organizations[0];
    const denied = await action('RegisterOrganization', 'seed:reader-denied', {
      id: firstOrg.id,
      name: firstOrg.name,
      orgRole: firstOrg.orgRole,
    }, 'reader');
    assert.equal(denied.status, 403, `readonly token must be denied write, got ${denied.status}`);
  }

  // =========================================================================
  // Step 2: RecordOpportunity (all opportunities, including TOC lead, active & historical)
  // =========================================================================
  const oppRefs = new Map();
  for (const opp of seed.opportunities ?? []) {
    let organization;
    if (opp.organizationId) {
      assert(orgRefs.has(opp.organizationId), `商机 ${opp.id} 引用了不存在的组织 ${opp.organizationId}`);
      organization = orgRefs.get(opp.organizationId);
    }
    const nextAction = opp.nextAction ?? opp.nextActionSummary;
    const input = compact({
      id: opp.id,
      name: opp.name,
      stage: opp.stage,
      primaryOwner: opp.primaryOwner,
      organization,
      opportunityType: opp.opportunityType,
      amountUsd: typeof opp.amountUsd === 'number' && opp.amountUsd >= 0 ? opp.amountUsd : undefined,
      currency: opp.currency,
      pricingStatus: opp.pricingStatus,
      winRate: typeof opp.winRate === 'number' && opp.winRate >= 0 && opp.winRate <= 100 ? opp.winRate : undefined,
      nextAction,
      nextActionDue: opp.nextActionDue,
      ...extractProvenance(opp.provenance),
    });
    const ref = await runAction('RecordOpportunity', `seed:opp:${opp.id}`, input);
    oppRefs.set(opp.id, ref);
  }

  // =========================================================================
  // Step 3: RegisterProject (real projects: e.g. NOVA Phase 1, EIGOS)
  // =========================================================================
  const projectRefs = new Map();
  const projectNames = new Map();
  for (const proj of seed.projects ?? []) {
    const clientOrgId = proj.commissionerOrgId ?? proj.clientOrganizationId;
    const clientOrganization = clientOrgId && orgRefs.has(clientOrgId) ? orgRefs.get(clientOrgId) : undefined;

    const rawOppId = proj.originOpportunityId ?? proj.provenance?.linkedOpportunityId;
    let originOpportunity;
    if (rawOppId) {
      if (oppRefs.has(rawOppId)) originOpportunity = oppRefs.get(rawOppId);
      else if (oppRefs.has(`opp-${rawOppId}`)) originOpportunity = oppRefs.get(`opp-${rawOppId}`);
    }

    const input = compact({
      id: proj.id,
      name: proj.name,
      kind: proj.kind,
      objective: proj.objective,
      businessOwner: proj.businessOwner,
      primaryOwner: proj.primaryOwner,
      commissioner: proj.commissioner,
      executor: proj.executor,
      dataScope: proj.dataScope,
      ipReusePolicy: proj.ipReusePolicy,
      commercialStage: proj.commercialStage,
      deliveryStage: proj.deliveryStage,
      deploymentStage: proj.deploymentStage,
      acceptanceStage: proj.acceptanceStage,
      billingStage: proj.billingStage,
      clientOrganization,
      originOpportunity,
      ...extractProvenance(proj.provenance),
    });
    const ref = await runAction('RegisterProject', `seed:proj:${proj.id}`, input);
    projectRefs.set(proj.id, ref);
    projectNames.set(proj.id, proj.name);
  }

  // =========================================================================
  // Step 4: RecordCommitment -> SubmitDeliverable -> RecordAcceptance
  // =========================================================================
  const commitmentRefs = new Map();
  const deliveryRefs = new Map();
  const reviewRefs = new Map();
  const commitmentChecks = [];

  for (const c of seed.commitments ?? []) {
    assert(projectRefs.has(c.projectId), `承诺 ${c.id} 引用了不存在的项目 ${c.projectId}`);
    const project = projectRefs.get(c.projectId);

    const recordInput = compact({
      project,
      id: c.id,
      name: c.name,
      recipient: c.recipient,
      primaryOwner: c.primaryOwner,
      dueCondition: c.dueCondition,
      criterion: c.criterion,
      scopeEvidence: sanitizeEvidence(c.scopeEvidence),
      dueAt: isIsoDateTime(c.dueAt) ? c.dueAt : undefined,
      ...extractProvenance(c.provenance),
    });
    const commitmentRef = await runAction('RecordCommitment', `seed:commit:${c.id}`, recordInput);
    commitmentRefs.set(c.id, commitmentRef);

    let deliveryRef = null;
    if (c.deliverableVersion) {
      const dv = c.deliverableVersion;
      const current = await readOne('Commitment', c.id);
      const submitInput = compact({
        commitment: commitmentRef,
        expectedRevision: current.revision,
        version: dv.version,
        name: dv.name ?? `${c.name} (${dv.version})`,
        artifactRef: dv.artifactRef,
        verification: sanitizeEvidence(dv.verificationEvidence),
      });
      deliveryRef = await runAction('SubmitDeliverable', `seed:deliver:${c.id}:${dv.version}`, submitInput);
      deliveryRefs.set(c.id, deliveryRef);
    }

    let reviewRef = null;
    if (c.acceptanceReview) {
      assert(deliveryRef, `承诺 ${c.id} 有验收记录但缺少 deliverableVersion`);
      const ar = c.acceptanceReview;
      const current = await readOne('Commitment', c.id);
      const decisionEvidence = sanitizeEvidence(ar.decisionEvidence);
      const verificationEvidence = sanitizeEvidence(c.deliverableVersion.verificationEvidence);
      assert(
        decisionEvidence.sourceRef !== verificationEvidence.sourceRef ||
        decisionEvidence.sourceVersion !== verificationEvidence.sourceVersion,
        `承诺 ${c.id} 的验收决定来源必须独立于内部验证来源`,
      );

      const acceptInput = compact({
        commitment: commitmentRef,
        expectedRevision: current.revision,
        delivery: deliveryRef,
        result: ar.result,
        reviewer: ar.reviewer,
        authorityBasis: ar.authorityBasis,
        decisionEvidence,
      });
      reviewRef = await runAction('RecordAcceptance', `seed:accept:${c.id}:${c.deliverableVersion.version}`, acceptInput);
      reviewRefs.set(c.id, reviewRef);
    }

    // Verify stored commitment state, evidence kinds, and state log lineage
    const finalCommitment = await readOne('Commitment', c.id);
    assert.equal(
      finalCommitment.properties.state,
      c.state,
      `承诺 ${c.id} 回放后状态不匹配: 期望 ${c.state}，实际 ${finalCommitment.properties.state}`,
    );
    const scopeEvList = await follow(commitmentRef, 'scopeEvidence', 'Evidence');
    assert.equal(scopeEvList.length, 1);
    assert.equal(scopeEvList[0].properties.kind, 'confirmed_scope');

    let verificationEv = null;
    let decisionEv = null;
    let storedReview = null;
    if (deliveryRef) {
      const verList = await follow(deliveryRef, 'verification', 'Evidence');
      assert.equal(verList.length, 1);
      assert.equal(verList[0].properties.kind, 'internal_verification');
      verificationEv = verList[0].properties;
    }
    if (reviewRef) {
      const revList = await follow(deliveryRef, 'review', 'AcceptanceReview');
      assert.equal(revList.length, 1);
      storedReview = revList[0].properties;
      assert.equal(storedReview.result, c.acceptanceReview.result);
      const decEvList = await follow(reviewRef, 'decisionEvidence', 'Evidence');
      assert.equal(decEvList.length, 1);
      assert.equal(decEvList[0].properties.kind, 'acceptance_decision');
      decisionEv = decEvList[0].properties;
      assert(
        decisionEv.sourceRef !== verificationEv.sourceRef || decisionEv.sourceVersion !== verificationEv.sourceVersion,
        `承诺 ${c.id} 持久化后的内部验证与验收决定来源未严格区分`,
      );
    } else if (deliveryRef) {
      assert.deepEqual(await follow(deliveryRef, 'review', 'AcceptanceReview'), []);
    }

    const stateLogs = await follow(commitmentRef, 'stateLogs', 'CommitmentStateLog');
    assert(stateLogs.length >= 1, `承诺 ${c.id} 缺少 CommitmentStateLog`);
    assert(stateLogs.every(row => row.properties.release === published.release));

    commitmentChecks.push({
      id: c.id,
      projectId: c.projectId,
      name: c.name,
      state: finalCommitment.properties.state,
      deliveryId: deliveryRef?.id ?? null,
      reviewResult: storedReview?.result ?? null,
      reviewer: storedReview?.reviewer ?? null,
      authorityBasis: storedReview?.authorityBasis ?? null,
      verificationSourceRef: verificationEv?.sourceRef ?? null,
      decisionSourceRef: decisionEv?.sourceRef ?? null,
      stateHistory: stateLogs.map(row => row.properties.newState),
    });
  }

  // =========================================================================
  // Step 5: RegisterAsset (all company assets)
  // =========================================================================
  const assetRefs = new Map();
  for (const asset of seed.assets ?? []) {
    const linkedProjectId = asset.projectId ?? asset.linkedProjectId;
    const project = linkedProjectId && projectRefs.has(linkedProjectId) ? projectRefs.get(linkedProjectId) : undefined;
    const input = compact({
      id: asset.id,
      name: asset.name,
      assetKind: asset.assetKind,
      version: asset.version,
      owner: asset.owner ?? asset.businessOwner,
      maintainer: asset.maintainer ?? asset.primaryOwner,
      reuseScope: asset.reuseScope,
      status: asset.status,
      project,
      canonicalRef: asset.canonicalRef,
      description: asset.description,
      ...extractProvenance(asset.provenance),
    });
    const ref = await runAction('RegisterAsset', `seed:asset:${asset.id}`, input);
    assetRefs.set(asset.id, ref);
  }

  // =========================================================================
  // Step 6: PublishProjectSummary (all project summaries + dedupe verification)
  // =========================================================================
  const summaryRefs = new Map();
  let firstSummaryInput = null;
  for (const summary of seed.projectSummaries ?? []) {
    let project;
    if (summary.projectId) {
      assert(
        projectRefs.has(summary.projectId),
        `ProjectSummary ${summary.id} 存在悬空项目引用 projectId=${summary.projectId}`,
      );
      project = projectRefs.get(summary.projectId);
    }
    const expectedDedupeKey =
      `${summary.sourceInstallation}::${summary.sourceOntology}::${summary.sourceObjectId}::${summary.summaryVersion}`;
    if (summary.dedupeKey) {
      assert.equal(
        summary.dedupeKey,
        expectedDedupeKey,
        `ProjectSummary ${summary.id} dedupeKey 格式不一致: ${summary.dedupeKey} !== ${expectedDedupeKey}`,
      );
    }
    const input = compact({
      id: summary.id,
      project,
      sourceInstallation: summary.sourceInstallation,
      sourceOntology: summary.sourceOntology,
      sourceObjectId: summary.sourceObjectId,
      summaryVersion: summary.summaryVersion,
      name: summary.name ?? `${projectNames.get(summary.projectId) ?? summary.projectId ?? 'Company'} — ${summary.summaryKind ?? summary.summaryVersion}`,
      occurredAt: summary.occurredAt,
      disclosureLevel: summary.disclosureLevel,
      evidenceRef: summary.evidenceRef,
      summaryKind: summary.summaryKind,
      summaryText: summary.summaryText,
      expiresAt: isIsoDateTime(summary.expiresAt) ? summary.expiresAt : undefined,
      supersedesId: summary.supersedesId,
    });
    const ref = await runAction('PublishProjectSummary', `seed:summary:${summary.id}`, input);
    summaryRefs.set(summary.id, ref);
    if (!firstSummaryInput) firstSummaryInput = input;

    const stored = await readOne('ProjectSummary', ref.id);
    assert.equal(stored.properties.dedupeKey, expectedDedupeKey);
    assert.equal(stored.properties.status, 'active');
  }

  // Verify CanPublishProjectSummary guard rejects duplicate (new requestId, same dedupe tuple) with 409
  let duplicateSummaryGuardStatus = null;
  if (firstSummaryInput) {
    const dupRes = await action('PublishProjectSummary', 'seed:summary-dedupe-check-different-request-id', firstSummaryInput);
    duplicateSummaryGuardStatus = dupRes.status;
    assert.equal(dupRes.status, 409, `重复发布同来源与版本摘要必须返回 409，收到: ${dupRes.status}`);
  }

  // =========================================================================
  // Step 7: RecordDecision (pending openQuestions -> Decision with status=pending)
  // =========================================================================
  const allOpenQuestions = seed.openQuestions ?? [];
  const pendingOpenQuestions = allOpenQuestions.filter(isOpenQuestionPending);
  const closedOpenQuestions = allOpenQuestions.filter(oq => !isOpenQuestionPending(oq));
  const decisionRefs = new Map();

  for (const oq of pendingOpenQuestions) {
    const decisionId = toDecisionId(oq.id);
    const matchedProjectId = (oq.relatedEntityIds ?? []).find(entityId => projectRefs.has(entityId));
    const project = matchedProjectId ? projectRefs.get(matchedProjectId) : undefined;
    const affectedScope = oq.affectedScope
      ?? (Array.isArray(oq.relatedEntityIds) && oq.relatedEntityIds.length > 0
        ? oq.relatedEntityIds.join(', ')
        : (oq.category ?? 'MDNCompany'));
    const titleSuffix = oq.title ?? oq.category ?? 'pending_decision';

    const input = compact({
      id: decisionId,
      name: `[${oq.id}/${oq.severity ?? 'P1'}] ${titleSuffix}`,
      question: oq.summary,
      decider: oq.decider ?? 'Sonic (MDN Operator)',
      affectedScope,
      project,
      optionsSummary: oq.recommendedResolution,
      dueAt: isIsoDateTime(oq.dueAt) ? oq.dueAt : undefined,
      sourceSystem: 'initial_ledger_audit',
      sourceId: oq.id,
      sourceVersion: seed.generatedAt ?? '2026-11-28',
      occurredAt: isIsoDateTime(seed.generatedAt) ? seed.generatedAt : referenceTime,
      confirmationState: 'provisional',
    });
    const ref = await runAction('RecordDecision', `seed:decision:${oq.id}`, input);
    decisionRefs.set(oq.id, ref);
  }

  // =========================================================================
  // Step 8: Full Idempotency Replay (same requestId -> returns original ref, 0 duplicates)
  // =========================================================================
  for (const entry of executedActions) {
    const replayed = await ok(
      action(entry.name, entry.requestId, entry.input),
      `idempotent-replay:${entry.name}(${entry.requestId})`,
    );
    assert.deepEqual(
      replayed,
      entry.result,
      `幂等重放 ${entry.name}(${entry.requestId}) 返回结果与首次不一致`,
    );
  }

  // Verify zero duplicate objects exist after full idempotent replay
  const [
    storedOrgs,
    storedOpps,
    storedProjects,
    storedCommitments,
    storedDeliverables,
    storedReviews,
    storedAssets,
    storedSummaries,
    storedDecisions,
  ] = await Promise.all([
    query({ type: 'Organization' }),
    query({ type: 'Opportunity' }),
    query({ type: 'Project' }),
    query({ type: 'Commitment' }),
    query({ type: 'DeliverableVersion' }),
    query({ type: 'AcceptanceReview' }),
    query({ type: 'Asset' }),
    query({ type: 'ProjectSummary' }),
    query({ type: 'Decision' }),
  ]);

  assert.equal(storedOrgs.length, (seed.organizations ?? []).length, 'Organization 数量不匹配');
  assert.equal(storedOpps.length, (seed.opportunities ?? []).length, 'Opportunity 数量不匹配');
  assert.equal(storedProjects.length, (seed.projects ?? []).length, 'Project 数量不匹配');
  assert.equal(storedCommitments.length, (seed.commitments ?? []).length, 'Commitment 数量不匹配');
  assert.equal(
    storedDeliverables.length,
    (seed.commitments ?? []).filter(c => Boolean(c.deliverableVersion)).length,
    'DeliverableVersion 数量不匹配',
  );
  assert.equal(
    storedReviews.length,
    (seed.commitments ?? []).filter(c => Boolean(c.acceptanceReview)).length,
    'AcceptanceReview 数量不匹配',
  );
  assert.equal(storedAssets.length, (seed.assets ?? []).length, 'Asset 数量不匹配');
  assert.equal(storedSummaries.length, (seed.projectSummaries ?? []).length, 'ProjectSummary 数量不匹配');
  assert.equal(storedDecisions.length, pendingOpenQuestions.length, 'Decision 数量与未决 openQuestions 不一致');

  // =========================================================================
  // Step 9: Invoke ALL 6 Executive Read-Only Query Functions via Gateway HTTP
  // =========================================================================
  const [
    pendingDecisions,
    attentionCommitments,
    activeOpportunities,
    pendingAcceptances,
    ownedProductsAndAssets,
    executiveOverview,
  ] = await Promise.all([
    fn('ListPendingDecisions', {}, 'reader'),
    fn('ListAttentionCommitments', { referenceTime, withinDays }, 'reader'),
    fn('ListActiveOpportunities', {}, 'reader'),
    fn('ListPendingAcceptances', {}, 'reader'),
    fn('ListOwnedProductsAndAssets', {}, 'reader'),
    fn('GetExecutiveOverview', { referenceTime, withinDays }, 'reader'),
  ]);

  // Also test filtered variants of the query functions
  const leadOpportunities = await fn('ListActiveOpportunities', { stage: 'lead' }, 'reader');
  const novaPendingAcceptances = await fn('ListPendingAcceptances', { projectId: 'proj-nova-phase1' }, 'reader');

  // =========================================================================
  // Step 10: Strict Business Fact & Overview Consistency Assertions
  // =========================================================================
  // 10.1 GetExecutiveOverview matches all 5 individual queries
  assert.deepEqual(executiveOverview.pendingDecisions, pendingDecisions);
  assert.deepEqual(executiveOverview.attentionCommitments, attentionCommitments);
  assert.deepEqual(executiveOverview.activeOpportunities, activeOpportunities);
  assert.deepEqual(executiveOverview.pendingAcceptances, pendingAcceptances);
  assert.deepEqual(executiveOverview.ownedProductsAndAssets, ownedProductsAndAssets);

  // 10.2 Pending Decisions === unresolved openQuestions
  assert.equal(pendingDecisions.count, pendingOpenQuestions.length);
  const returnedDecisionIds = new Set(pendingDecisions.items.map(item => item.id));
  for (const oq of pendingOpenQuestions) {
    assert(returnedDecisionIds.has(toDecisionId(oq.id)), `缺失待决事项 ${oq.id}`);
  }
  for (const oq of closedOpenQuestions) {
    assert(!returnedDecisionIds.has(toDecisionId(oq.id)), `已闭环事项 ${oq.id} 不应出现在待决列表`);
  }

  // 10.3 NOVA Phase 1 & closeout commitment checks
  const novaProject = storedProjects.find(p => p.ref.id === 'proj-nova-phase1');
  assert(novaProject, '缺少项目 proj-nova-phase1');
  assert.equal(novaProject.properties.kind, 'client_delivery');
  const novaCloseoutSeed = (seed.commitments ?? []).find(
    c => c.projectId === 'proj-nova-phase1' && /closeout/i.test(c.id),
  );
  assert(novaCloseoutSeed, '缺少 NOVA 结案承诺');
  const novaCloseoutStored = storedCommitments.find(c => c.ref.id === novaCloseoutSeed.id);
  assert.equal(novaCloseoutStored.properties.state, novaCloseoutSeed.state);
  if (novaProject.properties.acceptanceStage === 'accepted') {
    assert.equal(novaCloseoutStored.properties.state, 'fulfilled', 'NOVA 结案承诺必须为 fulfilled');
    assert.equal(novaPendingAcceptances.count, 0, 'NOVA 已结案验收后不应有待验收交付物');
  }

  // 10.4 Active Opportunities & TOC lead check
  const expectedActiveOpps = (seed.opportunities ?? []).filter(o => !['won', 'lost'].includes(o.stage));
  assert.equal(activeOpportunities.count, expectedActiveOpps.length, '活跃商机数量不匹配');
  const expectedTotalAmountUsd = expectedActiveOpps.reduce(
    (sum, o) => sum + (typeof o.amountUsd === 'number' && o.amountUsd >= 0 ? o.amountUsd : 0),
    0,
  );
  assert.equal(activeOpportunities.totalAmountUsd, expectedTotalAmountUsd, '活跃商机预计金额汇总不匹配');

  const expectedLeadOpps = expectedActiveOpps.filter(o => o.stage === 'lead');
  assert.equal(leadOpportunities.count, expectedLeadOpps.length, 'lead 阶段商机数量不匹配');

  const tocLeadSeed = (seed.opportunities ?? []).find(o => /toc/i.test(o.id) || /\bTOC\b/i.test(o.name));
  const tocProjectStored = storedProjects.find(p => /toc/i.test(p.ref.id));
  if (tocLeadSeed) {
    assert.equal(tocLeadSeed.stage, 'lead', 'TOC 商机阶段必须为 lead');
    assert(
      leadOpportunities.items.some(item => item.id === tocLeadSeed.id),
      'TOC 必须出现在 lead 商机列表中',
    );
    assert(!tocProjectStored, 'TOC 重分类为 lead 后不应再出现在正式 Project 列表中');
  }
  assert(
    !storedProjects.some(p => p.properties.kind === 'client_delivery' && /toc/i.test(p.ref.id)),
    'TOC 不得作为 client_delivery 项目出现',
  );

  // 10.5 Attention Commitments & Pending Acceptances counts match seed states
  const expectedUnfulfilledCommitments = (seed.commitments ?? []).filter(c => c.state !== 'fulfilled');
  assert.equal(attentionCommitments.count, expectedUnfulfilledCommitments.length);
  const expectedInReviewCommitments = (seed.commitments ?? []).filter(c => c.state === 'in_review');
  assert.equal(pendingAcceptances.count, expectedInReviewCommitments.length);

  // 10.6 Owned Products (EIGOS) & Company Assets
  const expectedOwnedProducts = (seed.projects ?? []).filter(p => p.kind === 'owned_product');
  assert.equal(ownedProductsAndAssets.ownedProducts.length, expectedOwnedProducts.length);
  assert(
    ownedProductsAndAssets.ownedProducts.some(p => p.id === 'proj-eigos'),
    '自有产品列表必须包含 EIGOS (proj-eigos)',
  );
  assert.equal(ownedProductsAndAssets.assets.length, (seed.assets ?? []).length);

  // 10.7 Active non-expired ProjectSummaries count
  const refMs = Date.parse(referenceTime);
  const expectedActiveSummaries = (seed.projectSummaries ?? []).filter(
    s => (!s.status || s.status === 'active') && (!s.expiresAt || Date.parse(s.expiresAt) > refMs),
  );
  assert.equal(executiveOverview.activeProjectSummariesCount, expectedActiveSummaries.length);

  // Opportunity stage breakdown across all stored opportunities
  const oppStageCounts = {};
  for (const opp of storedOpps) {
    const st = opp.properties.stage;
    oppStageCounts[st] = (oppStageCounts[st] ?? 0) + 1;
  }

  console.log(JSON.stringify({
    status: 'ok',
    ontology: model.document.id,
    version: model.document.version,
    definitionDigest: model.digest,
    release: published.release,
    foundryEngineDir: engineDirectory,
    seedPath,
    seedGeneratedAt: seed.generatedAt ?? null,
    referenceTime,
    withinDays,
    replayedCounts: {
      organizations: storedOrgs.length,
      opportunities: storedOpps.length,
      opportunityStages: oppStageCounts,
      projects: storedProjects.length,
      commitments: storedCommitments.length,
      deliverableVersions: storedDeliverables.length,
      acceptanceReviews: storedReviews.length,
      assets: storedAssets.length,
      projectSummaries: storedSummaries.length,
      decisionsPending: storedDecisions.length,
      openQuestionsClosedInSeed: closedOpenQuestions.map(q => q.id),
    },
    idempotencyCheck: {
      totalReplayedActions: executedActions.length,
      fullReplayMatched: true,
      duplicateSummaryGuardStatus,
      zeroDuplicatesVerified: true,
    },
    novaProjectSummary: {
      id: novaProject.ref.id,
      commercialStage: novaProject.properties.commercialStage,
      deliveryStage: novaProject.properties.deliveryStage,
      deploymentStage: novaProject.properties.deploymentStage,
      acceptanceStage: novaProject.properties.acceptanceStage,
      billingStage: novaProject.properties.billingStage,
      commitments: commitmentChecks.filter(c => c.projectId === 'proj-nova-phase1'),
    },
    tocClassificationCheck: {
      inProjects: Boolean(tocProjectStored),
      inLeadOpportunities: Boolean(tocLeadSeed && leadOpportunities.items.some(i => i.id === tocLeadSeed.id)),
      tocOpportunityId: tocLeadSeed?.id ?? null,
      tocProjectId: tocProjectStored?.ref.id ?? null,
    },
    assertions: [
      'gateway-health-and-digest',
      'readonly-write-denied-403',
      'all-organizations-replayed',
      'all-opportunities-replayed',
      'all-projects-replayed',
      'commitments-deliverables-acceptances-and-evidence-separation',
      'all-assets-replayed',
      'project-summaries-and-dedupe-guard-409',
      'pending-open-questions-to-decisions',
      'full-idempotent-replay-zero-duplicates',
      'executive-overview-matches-5-query-functions',
      'nova-closeout-state-verified',
      'toc-classification-verified',
      'eigos-owned-product-and-assets-verified',
    ],
    executiveView: {
      overview: executiveOverview,
      leadOpportunitiesCount: leadOpportunities.count,
      novaPendingAcceptancesCount: novaPendingAcceptances.count,
    },
  }, null, 2));
} finally {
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
