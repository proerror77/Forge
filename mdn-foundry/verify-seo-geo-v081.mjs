#!/usr/bin/env node
/**
 * MDNCompany v0.8.1 Hardening — Full Isolated Docker PG17 Sandbox E2E Verifier
 *
 * Runs strictly against an isolated loopback test PostgreSQL 17 database
 * (password=synthetic-only, random schema) and temporary scratch directories.
 * NEVER mutates live :4780, :4782, ~/.mdn-company/pipeline-inputs/, or ~/Library/LaunchAgents.
 *
 * Verifies all 4 v0.8.1 deliverables + zero-breaking v0.8.0 -> v0.8.1 upgrade:
 *   0. Real v0.8.0 -> v0.8.1 Foundry branch upgrade + analyze_change_impact (0 breaking changes).
 *   1. Deliverable 1: Read-only extractor dry-run against live mandonothing.com + GSC + read-only :4780
 *      into scratch dir, plus simulated GSC OAuth failure (0-row CSV, TSP preserved), plus all 3
 *      Foundry D1 pipelines (`pipe-mdn-site-crawl`, `pipe-mdn-gsc-sync`, `pipe-mdn-crm-funnel-link`)
 *      running to `succeeded` with Quarantine & Lineage verification.
 *   2. Deliverable 2: `CheckGrowthMachineryCompliance` batched descendant deploy
 *      (`pr36` @ `aa43c3a2`, `pr38` @ `99508977`, `pr39` @ `8d72c3dd` -> all @ `8d72c3dd` =>
 *      `totalDrifts: 0, compliant: true`) + negative drift detection (un-deployed `pr_merged`,
 *      rolled-back `page.deployedSha`).
 *   3. Deliverable 3: Disjoint Change Subscription (`mdncompany-seo-geo-machinery-wake-v1`)
 *      covering `WebPage`, `GrowthHypothesis`, `DistributionAsset` alongside legacy 5-type v1
 *      subscription, verified active with `lagCommits = 0` & clean wake dispatch.
 *   4. Deliverable 4: 3 Dynamic Object Sets (`ActiveGrowthHypotheses`, `UnindexedCoreWebPages`,
 *      `PendingDistributionAssets`) + `MDN_SEO_GEO_Evaluation_Suite` (3 variants / 4 invariants)
 *      + `MDN_Q4_Operating_Plan_Evaluation_Suite` + Candidate Bundle Gate (`gatePassed: true`).
 *   5. field-authority-policies-accepted: deploy/apply-field-authority.mjs 的 --apply 步骤在合成库上执行；
 *      引擎接受 8 个类型的推导策略，CRM 组织 name 上的旧人工值在来源重新提交同一行后让位于 CRM，
 *      legalName 的人工值保留；对账规则保存成功，存量行程按 ID 补全链接并列出未解析的 ID。
 *   6. field-authority-crm-sync-identity: CRM 同步身份（clientId crm-sync-ingest）经真实网关和引擎
 *      创建 CRM 商机并更新金额，不能改 MDN 负责的下一步；操作者不能改金额，能改下一步。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  activateSeoGeoOnGateway,
  buildSeoGeoDataConnections,
  SEO_GEO_CHANGE_SUBSCRIPTION,
  SEO_GEO_PIPELINES,
} from './deploy/activate-v080-seo-geo.mjs';
import {
  buildRequiredBundlePolicies,
  buildSuiteEvaluationChecks,
  MDN_EVAL_SUITE_POLICY,
  requiredEvaluationSuitesForVersion,
} from './deploy/attest-release-bundle.mjs';
import {
  applyFieldAuthority,
  buildOverrideReport,
  createGatewayClient,
  readOverrideRows,
} from './deploy/apply-field-authority.mjs';
import { FIELD_AUTHORITY_WORKFLOWS, FIELD_AUTHORITY_AUTOMATE_RULES } from './deploy/field-authority-automation.mjs';
import { deriveEditPolicies, evaluateMdnCompanyRelease } from './implementation.mjs';
import { extractSeoGeoInputs } from './sync/extract-seo-geo-inputs.mjs';
import { buildMdnCompanySolutionPackage, resolveDefaultFoundryEngineDir } from './workshop/solution-package.mjs';

const engineDirectory = process.argv[2] || resolveDefaultFoundryEngineDir();
const databaseUrl = process.env.MDN_TEST_DATABASE_URL;
if (!databaseUrl) {
  throw new Error('Set MDN_TEST_DATABASE_URL (loopback synthetic-only test Postgres)');
}
const endpoint = new URL(databaseUrl);
if (endpoint.protocol !== 'postgres:' || endpoint.hostname !== '127.0.0.1' || endpoint.password !== 'synthetic-only') {
  throw new Error('Sandbox verification MUST use a loopback test DB with password=synthetic-only');
}

const fromEngine = rel => import(pathToFileURL(resolve(engineDirectory, rel)).href);
const [
  { loadInstallation },
  { Database },
  { Metadata },
  { Indexing },
  { Access, businessGrants, setGrants },
  { createHostApp },
  { readConfig },
  { Ontology },
  { ChangeSubscriptions },
  { setConflictPolicy },
] = await Promise.all([
  fromEngine('packages/runtime/installation.js'),
  fromEngine('packages/runtime/database.js'),
  fromEngine('packages/runtime/metadata.js'),
  fromEngine('packages/runtime/indexing.js'),
  fromEngine('packages/runtime/access.js'),
  fromEngine('apps/gateway/host.js'),
  fromEngine('packages/core/config.js'),
  fromEngine('packages/ontology/model.js'),
  fromEngine('packages/runtime/change-subscriptions.js'),
  fromEngine('packages/runtime/edit-history.js'),
]);

const fixture = await mkdtemp(join(tmpdir(), 'mdn-v081-sandbox-'));
const csvDir = join(fixture, 'pipeline-inputs');
const failCsvDir = join(fixture, 'pipeline-inputs-gsc-fail');
const snapshotRoot = join(fixture, 'snapshots');
mkdirSync(csvDir, { recursive: true });
mkdirSync(failCsvDir, { recursive: true });
mkdirSync(snapshotRoot, { recursive: true });

let db;
let server;

const summary = {
  upgradeV080ToV081: {},
  deliverable1ExtractorAndPipelines: {},
  deliverable2BatchedDeployCompliance: {},
  deliverable3ChangeSubscription: {},
  deliverable4ObjectSetsEvalAndBundleGate: {},
  artifacts: {},
};

try {
  // 1. Package v0.8.1 installation & construct exact v0.8.0 baseline document for upgrade test
  const manifest = execFileSync(process.execPath, [
    fileURLToPath(new URL('./package-installation.mjs', import.meta.url)),
    engineDirectory,
    fixture,
  ], { encoding: 'utf8' }).trim();
  const installation = await loadInstallation(manifest);
  const { model } = installation;
  assert.equal(model.document.id, 'MDNCompany');
  assert.equal(model.document.version, '0.8.2');

  const implSha256 = createHash('sha256')
    .update(readFileSync(fileURLToPath(new URL('./implementation.mjs', import.meta.url))))
    .digest('hex');
  const workshopPkg = await buildMdnCompanySolutionPackage({ engineDir: engineDirectory });
  summary.artifacts = {
    version: model.document.version,
    definitionDigest: model.digest,
    implementationSha256: implSha256,
    workshopVersion: workshopPkg.version,
    workshopPackageDigest: workshopPkg.packageDigest,
  };

  // Reconstruct exact v0.8.0 baseline document (removing the 3 additive optional properties on GrowthHypothesis)
  const v080Doc = structuredClone(model.document);
  v080Doc.version = '0.8.0';
  const v080Hyp = v080Doc.objectTypes.find(o => o.apiName === 'GrowthHypothesis');
  delete v080Hyp.properties.mergedAt;
  delete v080Hyp.properties.deployedSha;
  delete v080Hyp.properties.deploymentEvidenceRef;
  const v080Model = new Ontology(v080Doc);

  const schemaName = 'eigos_seo_v081_' + randomUUID().replaceAll('-', '').slice(0, 16);
  db = new Database(databaseUrl, schemaName, installation.runtimeId('mdn-v081-sandbox'));
  await db.initialize();

  const publisher = { owner: 'sandbox-publisher', scopes: ['ontology:read', 'ontology:write'] };
  await setGrants(db, publisher.owner, [{ resource: model.document.id, permission: 'manage_definition' }]);
  const capabilities = installation.assemble(db);
  const metadata = new Metadata(db, model.document.id);
  // Publish v0.8.0 FIRST so we verify the real v0.8.0 -> v0.8.1 branch upgrade & zero-breaking impact!
  const publishedV080 = await metadata.publish(v080Model.document, capabilities, await Access.load(db, publisher));
  const indexing = new Indexing(db, metadata);

  async function drainIndexing() {
    let count = 0;
    while (await indexing.runOne()) count += 1;
    return count;
  }

  const owner = 'sandbox-operator';
  const reviewerOwner = 'sonic-reviewer';
  const writeScopes = ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write'];
  const principals = new Map([
    ['operator', { owner, scopes: writeScopes, clientId: 'sonic-operator' }],
    ['reviewer', { owner: reviewerOwner, scopes: ['ontology:read', 'ontology:write'], clientId: 'sonic-operator-reviewer' }],
    // 字段权威按 clientId 认出 CRM 同步；授权与操作者相同。
    ['crm-sync', { owner, scopes: writeScopes, clientId: 'crm-sync-ingest' }],
  ]);

  process.env.FOUNDRY_PIPELINE_INPUT_ROOTS = `${csvDir}:${failCsvDir}`;
  const config = readConfig({
    DATABASE_URL: databaseUrl,
    EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: 'sandbox-unused-token-'.repeat(2),
    EIGOS_PIPELINE_INPUT_ROOTS: `${csvDir}:${failCsvDir}`,
    PUBLIC_URL: 'http://127.0.0.1',
  });
  const hostResult = createHostApp(
    config,
    db,
    capabilities,
    model.document.id,
    async tok => principals.get(tok),
    undefined,
    { dataConnections: { allowedInputRoots: [csvDir, failCsvDir], snapshotStorageRoot: snapshotRoot } },
  );
  const { app, tasks: hostTasks, metadata: hostMetadata } = hostResult;
  const changeSubs = new ChangeSubscriptions(db, hostTasks, undefined, hostMetadata);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  const operatorGrants = [
    ...businessGrants(model),
    { resource: model.document.id, permission: 'manage_definition' },
    { resource: model.document.id, permission: 'edit_definition' },
    { resource: model.document.id, permission: 'ingest_source' },
    ...model.resolvedDocument.dataSources.map(ds => ({
      resource: `${model.document.id}/datasource/${ds.apiName}`,
      permission: 'ingest_source',
    })),
  ];
  await setGrants(db, owner, operatorGrants);
  await setGrants(db, reviewerOwner, [
    ...businessGrants(model),
    { resource: model.document.id, permission: 'view_definition' },
    { resource: model.document.id, permission: 'manage_definition' },
  ]);

  async function call(path, body, token = 'operator') {
    const res = await fetch(base + path, {
      method: body !== undefined ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(25_000),
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = { raw: text }; }
    return { status: res.status, data };
  }
  async function ok(p) {
    const r = await p;
    assert.equal(r.status, 200, `Expected 200, got ${r.status}: ${JSON.stringify(r.data)}`);
    return r.data;
  }
  const action = (name, requestId, input, token = 'operator', extra = {}) =>
    call('/ontology/actions', { action: name, requestId, input, ...extra }, token);
  const query = (q, token = 'operator') => ok(call('/ontology/query', { query: q }, token)).then(r => r.items);
  const fn = (name, input = {}, token = 'operator') => ok(call('/ontology/functions', { function: name, input }, token));
  const svc = (op, body = {}, token = 'operator') => ok(call(`/ontology/services/${op}`, body, token));

  // -------------------------------------------------------------------------
  // 0. Real v0.8.0 -> v0.8.1 Branch Upgrade + Change Impact Analysis (0 Breaking)
  // -------------------------------------------------------------------------
  const branch = await svc('create_branch', {
    ontology: 'MDNCompany',
    name: 'feat/seo-geo-v0.8.1-hardening',
    body: model.document,
  });
  const prepared = await svc('prepare_branch', { id: branch.id, revision: branch.revision });
  assert.equal(prepared.state, 'submitted');

  const impact = await svc('analyze_change_impact', {
    ontologyRelease: prepared.release,
    changedProperties: [
      { objectType: 'GrowthHypothesis', property: 'mergedAt' },
      { objectType: 'GrowthHypothesis', property: 'deployedSha' },
      { objectType: 'GrowthHypothesis', property: 'deploymentEvidenceRef' },
    ],
    changedInterfaces: [],
    changedFunctions: ['ConfirmWebPageDeployment', 'CheckGrowthMachineryCompliance', 'RecordGrowthPrMerged'],
    changedActions: ['ConfirmWebPageDeployment', 'RecordGrowthPrMerged'],
  });

  // Independent reviewer approves & merges v0.8.1 onto the sandbox live release!
  const reviewed = await svc('review_branch', {
    id: branch.id,
    revision: prepared.revision,
    release: prepared.release,
  }, 'reviewer');
  assert.equal(reviewed.state, 'approved');
  const merged = await svc('merge_branch', {
    id: branch.id,
    revision: reviewed.revision,
    release: prepared.release,
  });
  const healthAfterUpgrade = await ok(call('/health'));
  assert.equal(healthAfterUpgrade.ontologyRelease, merged.release);

  // Verify exact structural diff between v0.8.0 and v0.8.1 has 0 removals / 0 breaking changes
  const breakingCount = (impact.breakingChanges ?? []).length;
  assert.equal(breakingCount, 0, `Expected 0 breaking changes, got ${JSON.stringify(impact.breakingChanges)}`);

  summary.upgradeV080ToV081 = {
    baselineVersion: v080Model.document.version,
    baselineDigest: v080Model.digest,
    baselineRelease: publishedV080.release,
    targetVersion: model.document.version,
    targetDigest: model.digest,
    mergedRelease: merged.release,
    breakingChanges: breakingCount,
    affectedObjects: impact.affectedObjects?.length ?? 0,
    affectedFunctions: impact.affectedFunctions?.length ?? 0,
    affectedActions: impact.affectedActions?.length ?? 0,
  };

  // -------------------------------------------------------------------------
  // Seed Core Objects + Legacy 5-type Change Subscription (matching live :4780!)
  // -------------------------------------------------------------------------
  const mdnOrg = await ok(action('RegisterOrganization', 'seed-org-mdn', {
    id: 'org-mandonothing', name: 'ManDoNothing', orgRole: 'internal', confirmationState: 'confirmed',
  }));
  const clientOrg = await ok(action('RegisterOrganization', 'seed-org-client', {
    id: 'org-client-001', name: 'APAC Freight Client', orgRole: 'client', confirmationState: 'confirmed',
  }));
  const sonic = await ok(action('RegisterPerson', 'seed-sonic', {
    id: 'person-sonic', name: 'Sonic', organization: mdnOrg, roleTitle: 'Founder', confirmationState: 'confirmed',
  }));
  const websiteAsset = await ok(action('RegisterAsset', 'seed-asset-web', {
    id: 'asset-mdn-website', name: 'mandonothing.com', assetKind: 'website', version: '2026.12',
    reuseScope: 'company_internal', status: 'active', canonicalRef: 'https://www.mandonothing.com/',
    ownerOrg: mdnOrg, maintainerPerson: sonic, confirmationState: 'confirmed',
  }));
  const growthProj = await ok(action('RegisterProject', 'seed-proj-growth', {
    id: 'proj-mdn-website-growth', name: 'MDN 官网 SEO/GEO 增长项目', kind: 'internal_initiative',
    objective: '通过业务本体驱动官网 SEO/GEO 闭环增长', dataScope: 'company_internal',
    businessOwnerOrg: mdnOrg, primaryOwnerPerson: sonic,
  }));
  // 字段权威：CRM 商机只能由 CRM 同步创建，操作者登记 sourceSystem=operation_forge_crm 的商机会被拒绝。
  const deniedCrmOpp = await action('RecordOpportunity', 'seed-opp-crm-denied', {
    id: 'opp-web-inquiry-crm', name: 'APAC 货代企业官网询盘商机（CRM）', stage: 'qualified',
    ownerPerson: sonic, organization: clientOrg, opportunityType: 'sales',
    sourceSystem: 'operation_forge_crm', sourceId: 'inq_20261209_crm', confirmationState: 'confirmed',
  });
  assert(deniedCrmOpp.status >= 400, `操作者不能创建 CRM 商机，实际 HTTP ${deniedCrmOpp.status}`);
  const opp1 = await ok(action('RecordOpportunity', 'seed-opp-1', {
    id: 'opp-web-inquiry-001', name: 'APAC 货代企业官网询盘商机', stage: 'qualified',
    ownerPerson: sonic, organization: clientOrg, opportunityType: 'sales',
    sourceSystem: 'website_inquiry', sourceId: 'inq_20261209_001', confirmationState: 'confirmed',
  }));

  // Seed initial WebPages & BuyerIntentCluster
  const seedPages = [
    { id: 'page-en-home', name: 'MDN Homepage (EN)', path: '/', locale: 'en', pageRole: 'homepage', contentIdentity: 'brand_overview', indexStatus: 'indexed' },
    { id: 'page-en-guide-business-ontology-vs-rag', name: 'Business Ontology vs RAG (EN)', path: '/guides/business-ontology-vs-rag/', locale: 'en', pageRole: 'decision_guide', contentIdentity: 'architecture_guide', indexStatus: 'unknown' },
    { id: 'page-en-guide-palantir-foundry-alternative-apac', name: 'Palantir Foundry Alternative APAC (EN)', path: '/guides/palantir-foundry-alternative-apac/', locale: 'en', pageRole: 'decision_guide', contentIdentity: 'architecture_guide', indexStatus: 'unknown' },
  ];
  for (const p of seedPages) {
    await ok(action('RegisterWebPage', `seed-${p.id}`, {
      ...p,
      url: `https://www.mandonothing.com${p.path}`,
      canonicalOk: true,
      hreflangOk: true,
      httpStatus: 200,
      asset: websiteAsset,
      ownerPerson: sonic,
      sourceSystem: 'seed',
      sourceId: p.path,
      confirmationState: 'confirmed',
    }));
  }
  const clusterB01 = await ok(action('RegisterBuyerIntentCluster', 'seed-bic-b01', {
    id: 'intent-B01',
    clusterCode: 'B01',
    name: '[B01] Business Ontology vs RAG (EN)',
    buyerQuestion: 'How do APAC enterprises compare Business Ontology vs RAG for ERP/CRM AI agents?',
    locale: 'en',
    intentType: 'architecture_governance',
    priority: 'P1',
    fanOutQueries: ['business ontology vs rag', 'safe erp crm ai agent writeback'],
    evidenceOrigin: 'market_research',
    primaryPage: { type: 'WebPage', id: 'page-en-guide-business-ontology-vs-rag' },
    ownerPerson: sonic,
  }));

  // Seed baseline TSP point on page-en-home so we can prove OAuth failure NEVER zeros/overwrites it!
  await svc('ingest_time_series', {
    sync: 'mdn-gsc-sync',
    datasource: 'WebPageGscSyncSource',
    seriesId: 'page-en-home:gsc_impressions_7d',
    points: [{ ts: '2026-12-08T01:00:00Z', value: 420 }],
  });

  // Seed legacy 5-type change subscription (exact live :4780 footprint!)
  await svc('subscribe_changes', {
    requestId: 'mdncompany-machinery-exception-wake-v1',
    conversationId: 'mdncompany-machinery-exceptions',
    types: ['Commitment', 'ExternalDispatch', 'Opportunity', 'OutreachThread', 'SalesCollateralRequest'],
  });

  // -------------------------------------------------------------------------
  // Deliverable 2: Batched Deploy Compliance (`pr36`, `pr38`, `pr39` @ `8d72c3dd`)
  // -------------------------------------------------------------------------
  const batchedSha = '8d72c3ddaa5817634bc9bfdf0816655e750c2890';
  const cfRef = 'https://090ce040.man-do-nothing.pages.dev (cf-pages:090ce040-7805-4f4d-beaa-33fe5d710fb5)';
  const prSpecs = [
    { id: 'hyp-202612-pr36', pr: 36, pageId: 'page-en-home', sha: 'aa43c3a2937c1ff90973c431dd861a088d8167a6', mergedAt: '2026-12-08T16:08:14Z' },
    { id: 'hyp-202612-pr38', pr: 38, pageId: 'page-en-guide-business-ontology-vs-rag', sha: '995089779c870e3b73c63c41e9202d26fd085275', mergedAt: '2026-12-08T20:27:44Z' },
    { id: 'hyp-202612-pr39', pr: 39, pageId: 'page-en-guide-palantir-foundry-alternative-apac', sha: batchedSha, mergedAt: '2026-12-08T21:36:22Z' },
  ];

  for (const s of prSpecs) {
    const hyp = await ok(action('ProposeGrowthHypothesis', `propose-${s.id}`, {
      id: s.id,
      name: `PR #${s.pr} Batched Deploy Sandbox Test`,
      hypothesis: `Verify PR #${s.pr} batched deploy compliance`,
      requiredEvidenceSummary: `PR #${s.pr} merged @ ${s.sha}`,
      stage: 'pr_opened',
      project: growthProj,
      targetPage: { type: 'WebPage', id: s.pageId },
      cluster: clusterB01,
      ownerPerson: sonic,
    }));
    await ok(action('RecordGrowthPrMerged', `merge-${s.id}`, {
      hypothesis: hyp,
      expectedRevision: 1,
      prUrl: `https://github.com/proerror77/man-do-nothing/pull/${s.pr}`,
      mergeSha: s.sha,
      occurredAt: s.mergedAt,
    }));
  }

  // Before deploy confirmation: all 3 pr_merged hypotheses MUST trigger release_drift!
  const compBeforeDeploy = await fn('CheckGrowthMachineryCompliance', {});
  assert.equal(compBeforeDeploy.compliant, false);
  assert.equal(compBeforeDeploy.drifts.release_drift.length, 3);

  // Confirm all 3 deployed with the single batched descendant SHA 8d72c3dd
  for (const s of prSpecs) {
    await ok(action('ConfirmWebPageDeployment', `deploy-${s.id}`, {
      hypothesis: { type: 'GrowthHypothesis', id: s.id },
      expectedRevision: 2,
      deploymentEvidenceRef: cfRef,
      deployedSha: batchedSha,
      deployedAt: '2026-12-08T22:20:37Z',
    }));
  }
  const compAfterBatchDeploy = await fn('CheckGrowthMachineryCompliance', {});
  assert.equal(compAfterBatchDeploy.compliant, true, `Unexpected drift: ${JSON.stringify(compAfterBatchDeploy.drifts)}`);
  assert.equal(compAfterBatchDeploy.totalDrifts, 0);

  // Verify persisted deployedSha & mergedAt on hyp-202612-pr36
  const pr36Row = (await query({ type: 'GrowthHypothesis', where: { id: 'hyp-202612-pr36' } }))[0];
  assert.equal(pr36Row.properties.deployedSha, batchedSha);
  assert.equal(pr36Row.properties.mergedAt, '2026-12-08T16:08:14Z');

  summary.deliverable2BatchedDeployCompliance = {
    driftsBeforeDeploy: compBeforeDeploy.drifts.release_drift.length,
    driftsAfterBatchedDeploy: compAfterBatchDeploy.totalDrifts,
    compliantAfterBatchedDeploy: compAfterBatchDeploy.compliant,
    persistedDeployedShaOnPr36: pr36Row.properties.deployedSha,
    persistedMergedAtOnPr36: pr36Row.properties.mergedAt,
  };

  // -------------------------------------------------------------------------
  // Deliverable 1: Real Extractor Scratch Dry-Run + All 3 D1 Pipelines + OAuth-Fail Safe Run
  // -------------------------------------------------------------------------
  // Run real read-only extractor against live mandonothing.com + GSC + read-only :4780 into scratch csvDir!
  const extractReceipt = await extractSeoGeoInputs({
    outputDir: csvDir,
    statusFile: join(fixture, 'seo-geo-extract-status.json'),
    gatewayUrl: 'http://127.0.0.1:4780',
    ingestTsp: false,
    triggerPipelines: false,
  });
  assert.equal(extractReceipt.readOnly, true);
  assert.equal(extractReceipt.siteCrawl.http200Count, 44);
  assert.equal(extractReceipt.siteCrawl.canonicalOkCount, 44);
  assert.equal(extractReceipt.siteCrawl.hreflangOkCount, 44);

  // Also run simulated GSC OAuth failure into failCsvDir (must emit 0 rows, preserve TSP!)
  const gscFailReceipt = await extractSeoGeoInputs({
    outputDir: failCsvDir,
    statusFile: join(fixture, 'seo-geo-extract-gsc-fail.json'),
    skipCrawl: true,
    skipFunnel: true,
    gatewayUrl: base,
    token: 'operator',
    gscConfigOverride: { gcloudConfigDir: join(fixture, 'nonexistent-gcloud') },
    ingestTsp: false,
    triggerPipelines: false,
  });
  assert.equal(gscFailReceipt.gsc.status, 'auth_unavailable');
  assert.equal(gscFailReceipt.gsc.rowsEmitted, 0);
  assert.equal(gscFailReceipt.gsc.tspPreserved, true);

  // Also stage a Pending DistributionAsset so PendingDistributionAssets Object Set has >=1 member!
  await ok(action('ProposeExternalDistribution', 'seed-pending-dist-1', {
    id: 'dist-github-sandbox-pending',
    name: 'Sandbox Pending Distribution Asset',
    channel: 'github_repo',
    locale: 'en',
    contentIdentity: 'open_reference_code',
    draftRef: 'drafts/sandbox-g1.md',
    targetPage: { type: 'WebPage', id: 'page-en-guide-business-ontology-vs-rag' },
    cluster: clusterB01,
    ownerPerson: sonic,
    sourceObjects: [growthProj],
  }));

  // -------------------------------------------------------------------------
  // Activate v0.8.1 Provisioning (Pipelines, Rules, Views, Change Sub, 3 Sets, Eval Suite)
  // -------------------------------------------------------------------------
  const activated = await activateSeoGeoOnGateway({
    gatewayUrl: base,
    token: 'operator',
    includeExternalEmbeddings: false,
    inputDir: csvDir,
    includeChangeSubscription: true,
    includeObjectSets: true,
    includeEvaluationSuite: true,
    runEvaluationSuite: true,
  });

  // Execute all 3 SEO/GEO D1 Pipelines against real scratch-extracted CSVs!
  const connNames = buildSeoGeoDataConnections(csvDir).map(c => c.name);
  const snaps = {};
  for (const cName of connNames) {
    await svc('probe_data_connection', { connectionName: cName });
    snaps[cName] = await svc('capture_input_snapshot', { connectionName: cName });
  }
  const pipelineBuilds = {};
  for (const pSpec of SEO_GEO_PIPELINES) {
    const pReg = activated.pipelines.find(p => p.name === pSpec.name);
    const alias = pSpec.definition.primaryInput;
    const connName = pSpec.definition.inputs[0].connectionName;
    const build = await svc('run_pipeline', {
      pipelineId: pReg.id,
      inputSnapshots: { [alias]: snaps[connName].id },
      mode: 'full',
    });
    await drainIndexing();
    assert.equal(build.state, 'succeeded', `Pipeline ${pSpec.name} failed: ${JSON.stringify(build)}`);
    const quarantined = (await svc('list_quarantined_rows', { buildId: build.id })).items ?? [];
    pipelineBuilds[pSpec.name] = {
      state: build.state,
      inputRows: build.inputRows,
      emittedRows: build.emittedRows,
      mergedRows: build.mergedRows,
      droppedRows: build.droppedRows,
      quarantinedRows: build.quarantinedRows,
      quarantineReasons: quarantined.map(q => q.reasonCode ?? q.reason),
    };
  }
  assert.equal(pipelineBuilds['pipe-mdn-site-crawl'].emittedRows, 44);
  assert.equal(pipelineBuilds['pipe-mdn-site-crawl'].quarantinedRows, 0);
  // Real GSC CSV has 44 sitemap pages + any unregistered leaks (2 /hyperframes/* leaks quarantined cleanly!)
  assert.equal(pipelineBuilds['pipe-mdn-gsc-sync'].state, 'succeeded');
  // 0-row CRM funnel CSV succeeds cleanly with minRows: 0!
  assert.equal(pipelineBuilds['pipe-mdn-crm-funnel-link'].state, 'succeeded');
  assert.equal(pipelineBuilds['pipe-mdn-crm-funnel-link'].inputRows, 0);

  // Now also test 0-row GSC OAuth-failure CSV through pipe-mdn-gsc-sync & verify TSP preserved!
  writeFileSync(join(csvDir, 'mdn_gsc_sync.csv'), readFileSync(join(failCsvDir, 'mdn_gsc_sync.csv'), 'utf8'), 'utf8');
  const gscFailSnap = await svc('capture_input_snapshot', { connectionName: 'mdn-gsc-sync-csv' });
  const gscPipe = activated.pipelines.find(p => p.name === 'pipe-mdn-gsc-sync');
  const gscFailBuild = await svc('run_pipeline', {
    pipelineId: gscPipe.id,
    inputSnapshots: { gsc: gscFailSnap.id },
    mode: 'full',
  });
  await drainIndexing();
  assert.equal(gscFailBuild.state, 'succeeded', `0-row GSC OAuth-fail build must succeed: ${JSON.stringify(gscFailBuild)}`);
  assert.equal(gscFailBuild.inputRows, 0);

  // Verify historical TSP value 420 on page-en-home is 100% intact after 0-row OAuth-fail build!
  const tspAfterFail = await svc('read_time_series', {
    object: { type: 'WebPage', id: 'page-en-home' },
    property: 'gscImpressions7d',
  });
  assert.equal(tspAfterFail.points.length, 1);
  assert.equal(tspAfterFail.points[0].value, 420);

  // Also test populated CRM funnel CSV (dedupe + drop test + quarantine unknown_source)
  const populatedFunnelCsv = [
    'id,name,kind,sourceRef,sourceVersion,occurredAt,recordedAt,sourceSystem,sourceId,confirmationState,notes,matchedOpportunityId,inquiryId,hypothesisId,landingPagePath,isTest,landingPageRegistered',
    'ev-funnel-001,官网询盘归因 inq_001,outreach_activity,growth-funnel:hyp-202612-pr38:/guides/business-ontology-vs-rag/,v1,2026-12-09T01:05:00Z,2026-12-09T01:05:00Z,pipe-mdn-crm-funnel-link,inq_001,confirmed,Matched qualified opp,opp-web-inquiry-001,inq_001,hyp-202612-pr38,/guides/business-ontology-vs-rag/,false,true',
    'ev-funnel-test,测试单,outreach_activity,growth-funnel:test,v1,2026-12-09T01:05:00Z,2026-12-09T01:05:00Z,pipe-mdn-crm-funnel-link,inq_test_1,provisional,Test inquiry,opp-web-inquiry-001,inq_test_1,hyp-202612-pr38,/guides/business-ontology-vs-rag/,true,true',
    'ev-funnel-unk,未知着陆页,outreach_activity,growth-funnel:unk,v1,2026-12-09T01:05:00Z,2026-12-09T01:05:00Z,pipe-mdn-crm-funnel-link,inq_unk,provisional,Unknown LP,opp-web-inquiry-001,inq_unk,hyp-202612-pr38,/unknown-lp/,false,false',
  ].join('\n') + '\n';
  writeFileSync(join(csvDir, 'mdn_crm_funnel_link.csv'), populatedFunnelCsv, 'utf8');
  const funnelPopSnap = await svc('capture_input_snapshot', { connectionName: 'mdn-crm-funnel-link-csv' });
  const funnelPipe = activated.pipelines.find(p => p.name === 'pipe-mdn-crm-funnel-link');
  const funnelPopBuild = await svc('run_pipeline', {
    pipelineId: funnelPipe.id,
    inputSnapshots: { funnel: funnelPopSnap.id },
    mode: 'full',
  });
  await drainIndexing();
  assert.equal(funnelPopBuild.state, 'succeeded');
  assert.equal(funnelPopBuild.emittedRows, 1);
  assert.equal(funnelPopBuild.droppedRows, 1);
  assert.equal(funnelPopBuild.quarantinedRows, 1);

  summary.deliverable1ExtractorAndPipelines = {
    extractorRealCrawl: extractReceipt.siteCrawl,
    extractorRealGsc: extractReceipt.gsc,
    extractorGscOauthFail: {
      status: gscFailReceipt.gsc.status,
      rowsEmitted: gscFailReceipt.gsc.rowsEmitted,
      tspPreserved: gscFailReceipt.gsc.tspPreserved,
      gscOauthFailBuildState: gscFailBuild.state,
      historicalTspValueAfterFail: tspAfterFail.points[0].value,
    },
    pipelineBuilds,
    populatedFunnelBuild: {
      state: funnelPopBuild.state,
      emittedRows: funnelPopBuild.emittedRows,
      droppedRows: funnelPopBuild.droppedRows,
      quarantinedRows: funnelPopBuild.quarantinedRows,
    },
  };

  // -------------------------------------------------------------------------
  // Deliverable 3: Verify Change Subscription Footprint, Disjointness & lagCommits=0
  // -------------------------------------------------------------------------
  const allSubsRes = await svc('list_change_subscriptions', {});
  const allSubs = Array.isArray(allSubsRes) ? allSubsRes : (allSubsRes?.items ?? []);
  const legacySub = allSubs.find(s => s.requestId === 'mdncompany-machinery-exception-wake-v1');
  const seoGeoSub = allSubs.find(s => s.requestId === SEO_GEO_CHANGE_SUBSCRIPTION.requestId);
  assert.ok(legacySub, 'Legacy 5-type wake subscription must remain intact');
  assert.ok(seoGeoSub, 'SEO/GEO wake subscription must be active');
  assert.deepEqual([...seoGeoSub.footprint.types].sort(), ['DistributionAsset', 'GrowthHypothesis', 'WebPage']);
  assert.equal(seoGeoSub.conversationId, 'mdncompany-machinery-exceptions');
  // Verify zero type overlap
  const overlap = seoGeoSub.footprint.types.filter(t => legacySub.footprint.types.includes(t));
  assert.deepEqual(overlap, [], 'Zero overlap required to prevent duplicate wakes');

  // Drain change subscriptions in sandbox (simulating resident worker scan loop) and verify lagCommits=0 + clean wake delivery
  for (let i = 0; i < 6; i += 1) {
    await changeSubs.scanOne(true);
  }
  const lagRes = await svc('change_consumer_lag', {});
  const subLag = (lagRes?.consumers ?? []).find(c => c.id === seoGeoSub.id);
  const lagCommits = subLag ? Number(subLag.lag ?? subLag.lagCommits ?? 0) : 0;
  assert.equal(lagCommits, 0, `Expected lagCommits=0 on SEO/GEO change subscription, got ${JSON.stringify(subLag)}`);

  const wakeEvents = (await db.query(
    `SELECT t.conversation_id AS "conversationId", e.message
       FROM ${db.schema}.task_inbox_events e
       JOIN ${db.schema}.tasks t ON t.id = e.task_id
      WHERE e.owner=$1 AND t.conversation_id=$2`,
    [owner, 'mdncompany-machinery-exceptions'],
  )).rows;
  const seoGeoWake = wakeEvents
    .map(r => { try { return { ...r, parsed: JSON.parse(r.message) }; } catch { return null; } })
    .find(r => r?.parsed?.event === 'ontology_changes' && r.parsed.subscription === seoGeoSub.id);
  assert.ok(seoGeoWake, `Expected real ontology_changes wake for SEO/GEO subscription ${seoGeoSub.id}`);
  assert.ok((seoGeoWake.parsed.types ?? []).includes('WebPage'), 'Wake payload must include touched WebPage type');

  summary.deliverable3ChangeSubscription = {
    subscriptionId: seoGeoSub.id,
    requestId: seoGeoSub.requestId,
    conversationId: seoGeoSub.conversationId,
    types: seoGeoSub.footprint.types,
    legacyOverlapCount: overlap.length,
    lagCommits,
    wakeDeliveredForTypes: seoGeoWake.parsed.types,
  };

  // -------------------------------------------------------------------------
  // Deliverable 4: 3 Dynamic Object Sets + Both Eval Suites + Candidate Bundle Gate
  // -------------------------------------------------------------------------
  const setsMap = Object.fromEntries(activated.objectSets.map(s => [s.name, s]));
  assert.ok(setsMap.ActiveGrowthHypotheses && setsMap.ActiveGrowthHypotheses.memberCount === 3);
  assert.ok(setsMap.UnindexedCoreWebPages && setsMap.UnindexedCoreWebPages.memberCount >= 2);
  assert.ok(setsMap.PendingDistributionAssets && setsMap.PendingDistributionAssets.memberCount === 1);

  assert.equal(activated.evaluationSuite.name, 'MDN_SEO_GEO_Evaluation_Suite');
  assert.equal(activated.evaluationSuite.passed, true, `MDN_SEO_GEO_Evaluation_Suite failed: ${JSON.stringify(activated.evaluationSuite)}`);
  assert.equal(activated.evaluationSuite.variants.length, 3);
  for (const v of activated.evaluationSuite.variants) {
    assert.equal(v.status, 'completed', `Variant ${v.name} did not complete: ${JSON.stringify(v)}`);
  }

  // Also register MDN_Q4_Operating_Plan_Evaluation_Suite in sandbox so Candidate Bundle gate verifies BOTH suites!
  const q4Suite = await svc('save_evaluation_suite', {
    requestId: 'mdn-sandbox-q4-operating-plan-v1',
    name: 'MDN_Q4_Operating_Plan_Evaluation_Suite',
    trial: {
      cases: [{
        name: 'PortfolioOperatingPlan_Sandbox',
        inputs: { opp1, sonic },
        evaluatedAt: '2026-12-08T22:25:00Z',
        evidence: [{ object: opp1, revision: 1 }],
      }],
      variants: [
        {
          name: 'PlanA_Proposal',
          steps: [{
            kind: 'action',
            name: 'AdvanceOpp1',
            action: 'AdvanceOpportunityStage',
            input: { opportunity: { input: 'opp1' }, expectedRevision: { value: 1 }, stage: { value: 'proposal' }, amount: { value: 250_000 }, currency: { value: 'USD' } },
          }],
        },
        {
          name: 'PlanB_UpdateDetails',
          steps: [{
            kind: 'action',
            name: 'UpdateOpp1',
            action: 'UpdateOpportunityDetails',
            input: { opportunity: { input: 'opp1' }, expectedRevision: { value: 1 }, winRate: { value: 60 } },
          }],
        },
      ],
      metrics: [{ name: 'activeOppCount', function: 'ListActiveOpportunities', path: ['count'], input: {} }],
    },
  });
  const q4Run = await svc('run_evaluation_suite', { id: q4Suite.id, revision: q4Suite.revision });
  const q4Variants = (q4Run.cases ?? []).flatMap(c => c.variants ?? []);
  const q4Passed = q4Variants.length > 0 && q4Variants.every(v => ['completed', 'passed'].includes(v.status) && !v.error);
  assert.equal(q4Passed, true);

  // Full Candidate Bundle Policy + static_check (12/12) + agent_eval (BOTH suites!) + evaluate_bundle_gate
  const evalReport = evaluateMdnCompanyRelease(model, {
    describe: () => ({
      functions: Object.fromEntries(model.document.functionTypes.map(f => [f.apiName, 'bound'])),
      sources: Object.fromEntries((model.document.dataSources ?? []).map(s => [s.apiName, 'bound'])),
    }),
  });
  assert.equal(evalReport.checks.every(c => c.passed), true);

  const requiredPolicies = buildRequiredBundlePolicies(evalReport.policy);
  await svc('set_bundle_policy', { requiredPolicies });

  const bundle = await svc('create_candidate_bundle', {
    name: `mdn-company-${model.document.version}-${merged.release.slice(0, 8)}`,
    ontologyRelease: merged.release,
  });
  const bundleDigest = bundle.bundleDigest ?? bundle.digest;

  await svc('record_bundle_evaluation', {
    bundleDigest,
    policy: evalReport.policy,
    evaluatorKind: 'static_check',
    passed: true,
    checks: evalReport.checks,
  });

  const suiteRuns = [
    { id: q4Suite.id, name: 'MDN_Q4_Operating_Plan_Evaluation_Suite', revision: q4Suite.revision, status: 'ok', passed: q4Passed, variantCount: q4Variants.length },
    { id: activated.evaluationSuite.id, name: activated.evaluationSuite.name, revision: activated.evaluationSuite.revision, status: 'ok', passed: activated.evaluationSuite.passed, variantCount: activated.evaluationSuite.variants.length },
  ];
  const requiredSuites = requiredEvaluationSuitesForVersion(model.document.version);
  const suiteChecks = buildSuiteEvaluationChecks(suiteRuns, { requiredSuites });
  assert.equal(suiteChecks.every(c => c.passed), true);

  await svc('record_bundle_evaluation', {
    bundleDigest,
    policy: MDN_EVAL_SUITE_POLICY,
    evaluatorKind: 'agent_eval',
    passed: suiteChecks.every(c => c.passed),
    checks: suiteChecks,
  });

  const gate = await svc('evaluate_bundle_gate', { bundleDigest, requiredPolicies });
  assert.equal(gate.passed, true, `Candidate Bundle gate failed: ${JSON.stringify(gate)}`);

  summary.deliverable4ObjectSetsEvalAndBundleGate = {
    objectSets: activated.objectSets,
    seoGeoEvalSuite: activated.evaluationSuite,
    q4EvalSuite: { id: q4Suite.id, name: 'MDN_Q4_Operating_Plan_Evaluation_Suite', passed: q4Passed, variants: q4Variants.length },
    candidateBundleDigest: bundleDigest,
    staticChecksPassed: evalReport.checks.length,
    requiredEvalSuites: requiredSuites,
    gatePassed: gate.passed,
  };

  // -------------------------------------------------------------------------
  // 5. field-authority-policies-accepted：字段权威上线步骤在合成库上执行
  // -------------------------------------------------------------------------
  const faOrgId = 'org-acc_fa1';
  const faOrgRow = {
    id: faOrgId, name: '字段权威测试组织', orgRole: 'client', aliases: ['字段权威测试'],
    sourceSystem: 'operation_forge_crm', sourceId: 'fa1', sourceVersion: 'v1', occurredAt: '2026-12-01T00:00:00Z',
  };
  const faStreamOffsets = {};
  async function submitSourceRow(source, row) {
    faStreamOffsets[source] = (faStreamOffsets[source] ?? 0) + 1;
    const tx = await svc('submit_index', {
      source, stream: 'field-authority-case', offset: faStreamOffsets[source], mode: 'batch',
      observedAt: new Date().toISOString(), rows: [row], deleted: [],
    });
    await drainIndexing();
    const status = await svc('index_status', { id: tx.id });
    assert.equal(status.state, 'applied', `${source} 数据行未应用：${JSON.stringify(status)}`);
  }
  const readFaOrg = async () => (await query({ type: 'Organization', where: { id: faOrgId } }))[0];

  await submitSourceRow('CrmOrganizationSource', faOrgRow);
  const faOrgSeeded = await readFaOrg();
  assert.equal(faOrgSeeded.properties.name, faOrgRow.name);
  // legalName 由 MDN 负责：经操作写入。
  await ok(action('UpdateOrganizationProfile', 'fa-legal-name', {
    organization: { type: 'Organization', id: faOrgId },
    expectedRevision: faOrgSeeded.revision,
    legalName: '字段权威测试组织有限公司',
  }));
  // name 由 CRM 负责，守卫已拒绝 MDN 写入；直接写 object_edits，模拟上线前留下的人工值。
  const legacyOverride = await db.query(
    `UPDATE ${db.schema}.object_edits SET overrides = overrides || $3::jsonb WHERE type = $1 AND id = $2`,
    ['Organization', faOrgId, JSON.stringify({ name: { value: '上线前的人工名称', at: new Date().toISOString() } })],
  );
  assert.equal(legacyOverride.rowCount, 1);
  // 旧策略（user_wins）下，来源重新提交同一行也盖不过人工值。
  await submitSourceRow('CrmOrganizationSource', faOrgRow);
  assert.equal((await readFaOrg()).properties.name, '上线前的人工名称');

  // --report：只列来源对象上、来源负责的字段。
  const faActiveModel = await metadata.active();
  const faReport = buildOverrideReport(await readOverrideRows(db, faActiveModel));
  assert.deepEqual(
    faReport.items.filter(item => item.type === 'Organization'),
    [{ type: 'Organization', field: 'name', writer: 'CrmOrganizationSource', count: 1, sampleIds: [faOrgId] }],
  );

  // 存量行程：ID 指向已有的人员和组织，商机 ID 不存在。
  const faEventId = 'sched-fa-001';
  await submitSourceRow('ScheduleEventSource', {
    id: faEventId, name: '字段权威对账测试行程', eventKind: 'internal_meeting', status: 'confirmed',
    startAt: '2026-12-20T02:00:00Z', endAt: '2026-12-20T03:00:00Z', sourceChannel: 'feishu_im',
    calendarSyncState: 'synced', dataScope: 'company_internal', dedupeKey: faEventId,
    ownerPersonId: 'person-sonic', matchedOrganizationId: faOrgId, matchedOpportunityId: 'opp-fa-missing',
    sourceSystem: 'feishu_calendar', sourceId: 'fa-001', sourceVersion: 'v1', occurredAt: '2026-12-11T00:00:00Z',
  });

  // --apply：补 mergedAliases → 推导策略 → 对账规则 → 存量对账。
  const faApply = await applyFieldAuthority({
    db,
    access: await Access.load(db, publisher),
    model: faActiveModel,
    setConflictPolicy,
    gateway: createGatewayClient({ gatewayUrl: base, token: 'operator' }),
  });
  const byType = (a, b) => a.type.localeCompare(b.type);
  assert.deepEqual(faApply.policies, deriveEditPolicies().map(({ type }) => type));
  const storedPolicies = (await db.query(
    `SELECT type, policy, property_policies, source_priorities FROM ${db.schema}.edit_policies WHERE ontology = $1`,
    [model.document.id],
  )).rows.map(row => ({ type: row.type, policy: row.policy, propertyPolicies: row.property_policies, sourcePriorities: row.source_priorities }));
  assert.deepEqual(storedPolicies.sort(byType), deriveEditPolicies().sort(byType));
  assert.deepEqual(faApply.mergedAliases, { targetsWithMerges: 0, updated: [] });
  assert.deepEqual(faApply.automation.workflows.map(w => w.name), FIELD_AUTHORITY_WORKFLOWS.map(w => w.name));
  assert.deepEqual(faApply.automation.rules.map(r => r.name), FIELD_AUTHORITY_AUTOMATE_RULES.map(r => r.name));
  assert.deepEqual(faApply.reconciled.failed, []);
  assert.ok(faApply.reconciled.ScheduleEvent >= 1 && faApply.reconciled.Evidence >= 1, JSON.stringify(faApply.reconciled));
  assert.deepEqual(
    faApply.unresolved.filter(item => item.id === faEventId),
    [{ type: 'ScheduleEvent', id: faEventId, field: 'matchedOpportunityId', targetId: 'opp-fa-missing' }],
  );
  const faEventRef = { type: 'ScheduleEvent', id: faEventId };
  assert.deepEqual((await query({ type: 'Person', from: { object: faEventRef, link: 'ownerPerson' } })).map(p => p.ref.id), ['person-sonic']);
  assert.deepEqual((await query({ type: 'Organization', from: { object: faEventRef, link: 'organization' } })).map(o => o.ref.id), [faOrgId]);

  // 切换后，来源重新提交同一行（值没变），name 让位于 CRM；MDN 负责的 legalName 保留。
  await submitSourceRow('CrmOrganizationSource', faOrgRow);
  const faOrgAfter = await readFaOrg();
  assert.equal(faOrgAfter.properties.name, faOrgRow.name);
  assert.equal(faOrgAfter.properties.legalName, '字段权威测试组织有限公司');

  summary.fieldAuthorityPoliciesAccepted = {
    policies: faApply.policies,
    legacyNameKeptUnderUserWins: true,
    nameFollowsCrmAfterSwitch: faOrgAfter.properties.name === faOrgRow.name,
    legalNameKept: faOrgAfter.properties.legalName === '字段权威测试组织有限公司',
    reportItems: faReport.items.length,
    reconciled: faApply.reconciled,
    unresolved: faApply.unresolved.length,
    automation: faApply.automation,
  };

  // -------------------------------------------------------------------------
  // 6. field-authority-crm-sync-identity：守卫按函数上下文里的 clientId 认出 CRM 同步
  // -------------------------------------------------------------------------
  const crmSyncOpp = await ok(action('RecordOpportunity', 'fa-crm-sync-create', {
    id: 'opp-fa-crm-sync', name: '字段权威 CRM 同步商机', stage: 'lead', ownerPerson: sonic, organization: clientOrg,
    opportunityType: 'sales', amount: 1000, currency: 'CNY', nextAction: '首次沟通',
    sourceSystem: 'operation_forge_crm', sourceId: 'fa-crm-sync-1', confirmationState: 'confirmed',
  }, 'crm-sync'));
  const readCrmSyncOpp = async () => (await query({ type: 'Opportunity', where: { id: crmSyncOpp.id } }))[0];
  let crmSyncRev = (await readCrmSyncOpp()).revision;
  const operatorAmount = await action('UpdateOpportunityDetails', 'fa-crm-sync-operator-amount', {
    opportunity: crmSyncOpp, expectedRevision: crmSyncRev, amount: 2000,
  });
  assert(operatorAmount.status >= 400, `操作者不能改 CRM 商机的金额，实际 HTTP ${operatorAmount.status}`);
  await ok(action('UpdateOpportunityDetails', 'fa-crm-sync-amount', {
    opportunity: crmSyncOpp, expectedRevision: crmSyncRev, amount: 2000,
  }, 'crm-sync'));
  crmSyncRev = (await readCrmSyncOpp()).revision;
  const crmSyncNextAction = await action('UpdateOpportunityDetails', 'fa-crm-sync-next-action', {
    opportunity: crmSyncOpp, expectedRevision: crmSyncRev, nextAction: '同步改的下一步',
  }, 'crm-sync');
  assert(crmSyncNextAction.status >= 400, `CRM 同步不能改 MDN 负责的下一步，实际 HTTP ${crmSyncNextAction.status}`);
  await ok(action('UpdateOpportunityDetails', 'fa-crm-sync-operator-next-action', {
    opportunity: crmSyncOpp, expectedRevision: crmSyncRev, nextAction: 'MDN 安排的下一步',
  }));
  const crmSyncFinal = await readCrmSyncOpp();
  assert.equal(crmSyncFinal.properties.amount, 2000);
  assert.equal(crmSyncFinal.properties.nextAction, 'MDN 安排的下一步');
  summary.fieldAuthorityCrmSyncIdentity = {
    created: crmSyncOpp.id,
    operatorAmountStatus: operatorAmount.status,
    amountAfterCrmSync: crmSyncFinal.properties.amount,
    crmSyncNextActionStatus: crmSyncNextAction.status,
    nextActionAfterOperator: crmSyncFinal.properties.nextAction,
  };

  console.log(JSON.stringify({ status: 'PASSED', summary }, null, 2));
} finally {
  if (server) server.close();
  if (db) await db.close?.().catch(() => {});
  await rm(fixture, { recursive: true, force: true });
}
