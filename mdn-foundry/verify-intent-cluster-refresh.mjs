#!/usr/bin/env node
/**
 * Item #176 Phase 2 — Full Isolated Docker PG17 + Real Foundry v0.20.2 E2E Verifier
 *
 * Strictly uses an isolated loopback synthetic-only PostgreSQL 17 database
 * (MDN_TEST_DATABASE_URL, password=synthetic-only, random schema) and scratch dirs.
 * NEVER touches ~/.mdn-company, :4780, :4781, :4782, :8787, :8090, or live PG17.
 *
 * Verifies Contracts A, B, and C end-to-end:
 *   0. Zero-breaking Foundry branch upgrade (pre-Phase-2 0.8.3 -> Phase-2 0.8.3, 0 breaking changes).
 *   1. Native Field Authority edit policies applied for all 9 datasource-backed types including BuyerIntentCluster.
 *   2. 84 seeded `confirmed` BuyerIntentClusters + links + measured/unmeasured GeoCitationRuns + CRM signals.
 *   3. Native dynamic Object Set `ConfirmedBuyerPainSignals` (idempotent + excludes noise, job leads & confidential).
 *   4. Contract A: 15-col `mdn_gsc_queries.csv` extraction (7d + 28d), incremental no_change, fail-closed on HTTP 500.
 *   5. Contract B: Native `pipe-mdn-intent-cluster-refresh` execution through Foundry Pipelines + Quarantine + Indexing:
 *      - Tier 1 exact fanOut, Tier 2 PrimaryPage path reverse-lookup, Tier 3 same-locale semantic >= 0.86;
 *      - Strict Palantir Field Authority preservation on confirmed clusters + intact PrimaryPage/OriginOpportunity links;
 *      - `/hyperframes/*` quarantined (`quarantine_unknown_source`);
 *      - `isBrandNav=true` dropped; low-signal unmatched dropped; high-signal unmatched -> `provisional` candidates;
 *      - `SynthesizeIntentClusterPainSignals` -> CRM-only candidate with `searchVolumeStatus='unmeasured'` & zero PII/confidential leakage.
 *   6. Contract C: Foundry native `SemanticIndexer` (`BuyerIntentQuestionSemantic`):
 *      - 0 embedding calls on existing confirmed clusters whose `buyerQuestion` was not mutated;
 *      - Automatic incremental indexing of all newly created `provisional` candidate clusters (zero sidecar scripts).
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  buildSeoGeoDataConnections,
  ensureSeoGeoObjectSets,
  SEO_GEO_PIPELINES,
} from './deploy/activate-v080-seo-geo.mjs';
import { applyEditPolicies } from './deploy/edit-policies.mjs';
import { extractSeoGeoInputs, GSC_QUERIES_HEADERS, syncIntentClusterSignals } from './sync/extract-seo-geo-inputs.mjs';
import { resolveDefaultFoundryEngineDir } from './workshop/solution-package.mjs';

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
  { setConflictPolicy },
  { SemanticIndexer },
] = await Promise.all([
  fromEngine('packages/runtime/installation.js'),
  fromEngine('packages/runtime/database.js'),
  fromEngine('packages/runtime/metadata.js'),
  fromEngine('packages/runtime/indexing.js'),
  fromEngine('packages/runtime/access.js'),
  fromEngine('apps/gateway/host.js'),
  fromEngine('packages/core/config.js'),
  fromEngine('packages/ontology/model.js'),
  fromEngine('packages/runtime/edit-history.js'),
  fromEngine('packages/runtime/semantic-indexer.js'),
]);

const fixture = await mkdtemp(join(tmpdir(), 'mdn-intent-refresh-e2e-'));
const csvDir = join(fixture, 'pipeline-inputs');
const snapshotRoot = join(fixture, 'snapshots');
const statusFile = join(fixture, 'seo-geo-extract-status.json');
mkdirSync(csvDir, { recursive: true });
mkdirSync(snapshotRoot, { recursive: true });

let db;
let server;
let indexingTimer;

const report = {
  upgradeCheck: {},
  fieldAuthority: {},
  confirmedBuyerPainSignalsSet: {},
  contractA: {},
  contractB: {},
  contractC: {},
  digests: {},
};

try {
  // 1. Package candidate installation & verify zero-breaking upgrade from pre-Phase-2 0.8.3 baseline
  const manifest = execFileSync(process.execPath, [
    fileURLToPath(new URL('./package-installation.mjs', import.meta.url)),
    engineDirectory,
    fixture,
  ], { encoding: 'utf8' }).trim();
  const installation = await loadInstallation(manifest);
  const { model } = installation;
  assert.equal(model.document.id, 'MDNCompany');
  assert.equal(model.document.version, '0.8.3');

  const implSha256 = createHash('sha256')
    .update(readFileSync(fileURLToPath(new URL('./implementation.mjs', import.meta.url))))
    .digest('hex');
  report.digests = {
    version: model.document.version,
    definitionDigest: model.digest,
    implementationSha256: implSha256,
  };

  // Reconstruct pre-Phase-2 0.8.3 baseline document to prove zero-breaking additive evolution
  const baselineDoc = structuredClone(model.document);
  const baseBic = baselineDoc.objectTypes.find(o => o.apiName === 'BuyerIntentCluster');
  baseBic.properties.searchVolumeStatus.schema.enum = ['unmeasured', 'gsc_observed', 'ads_observed'];
  for (const addedProp of [
    'latestGeoCitationGapSummary', 'gscMetricsSummary',
    'gscImpressions7d', 'gscClicks7d', 'gscImpressions28d', 'gscClicks28d', 'gscAvgPosition28d',
  ]) {
    delete baseBic.properties[addedProp];
  }
  baseBic.typeClasses = (baseBic.typeClasses ?? []).filter(tc => !(tc.kind === 'ingestion' && tc.name === 'datasource-backed'));
  baselineDoc.dataSources = baselineDoc.dataSources.filter(ds => ds.apiName !== 'BuyerIntentClusterRefreshSource');
  baselineDoc.functionTypes = baselineDoc.functionTypes.filter(fn => ![
    'ReadBuyerIntentClusterRefreshSnapshot',
    'ResolveIntentClusterRefreshRow',
    'SynthesizeIntentClusterPainSignals',
  ].includes(fn.apiName));
  const baselineModel = new Ontology(baselineDoc);

  const schemaName = 'eigos_intent_p2_' + randomUUID().replaceAll('-', '').slice(0, 16);
  db = new Database(databaseUrl, schemaName, installation.runtimeId('mdn-intent-p2-sandbox'));
  await db.initialize();

  const publisher = { owner: 'sandbox-publisher', scopes: ['ontology:read', 'ontology:write'] };
  await setGrants(db, publisher.owner, [{ resource: model.document.id, permission: 'manage_definition' }]);
  const capabilities = installation.assemble(db);

  // Instrument embedTextLocal invocations to prove Contract C (0 wasted embedding calls on untouched confirmed clusters!)
  const embedInvocations = [];
  const origInvoke = capabilities.functions.invoke.bind(capabilities.functions);
  capabilities.functions.invoke = async (m, fnName, input, ctx, opts) => {
    if (fnName === 'embedTextLocal') {
      embedInvocations.push(String(input?.text ?? ''));
    }
    return origInvoke(m, fnName, input, ctx, opts);
  };

  const metadata = new Metadata(db, model.document.id);
  await metadata.publish(baselineModel.document, capabilities, await Access.load(db, publisher));

  const owner = 'sandbox-operator';
  const reviewerOwner = 'sonic-reviewer';
  const writeScopes = ['ontology:read', 'ontology:write', 'tasks:read', 'tasks:write'];
  const principals = new Map([
    ['operator', { owner, scopes: writeScopes, clientId: 'sonic-operator' }],
    ['reviewer', { owner: reviewerOwner, scopes: ['ontology:read', 'ontology:write'], clientId: 'sonic-operator-reviewer' }],
  ]);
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
  await setGrants(db, reviewerOwner, [
    ...businessGrants(model),
    { resource: model.document.id, permission: 'view_definition' },
    { resource: model.document.id, permission: 'manage_definition' },
  ]);

  process.env.FOUNDRY_PIPELINE_INPUT_ROOTS = csvDir;
  const config = readConfig({
    DATABASE_URL: databaseUrl,
    EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: 'sandbox-unused-token-'.repeat(2),
    EIGOS_PIPELINE_INPUT_ROOTS: csvDir,
    PUBLIC_URL: 'http://127.0.0.1',
  });
  const hostResult = createHostApp(
    config,
    db,
    capabilities,
    model.document.id,
    async tok => principals.get(tok),
    undefined,
    { dataConnections: { allowedInputRoots: [csvDir], snapshotStorageRoot: snapshotRoot } },
  );
  const { app, metadata: hostMetadata } = hostResult;
  const indexing = new Indexing(db, hostMetadata);
  const semanticIndexer = new SemanticIndexer(db, hostMetadata, capabilities.functions);

  // Run a live background Indexing loop (mirroring resident Foundry) so `extractSeoGeoInputs`
  // executes pipe-mdn-intent-cluster-refresh -> cluster_gsc_* TSP ingest -> SynthesizeIntentClusterPainSignals
  // + submit_index completely end-to-end with ZERO manual glue!
  let indexingBusy = false;
  indexingTimer = setInterval(async () => {
    if (indexingBusy) return;
    indexingBusy = true;
    try {
      while (await indexing.runOne()) { /* drain */ }
    } catch {
      // Non-fatal in background tick
    } finally {
      indexingBusy = false;
    }
  }, 50);

  async function drainIndexing() {
    while (indexingBusy) await new Promise(r => setTimeout(r, 20));
    let count = 0;
    while (await indexing.runOne()) count += 1;
    return count;
  }

  async function drainSemanticIndexer() {
    let scans = 0;
    while (await semanticIndexer.scanOne(true)) {
      scans += 1;
      if (scans > 20) break;
    }
    return scans;
  }

  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  async function api(path, body = undefined, method = 'POST', token = 'operator') {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok) throw new Error(`${method} ${path} HTTP ${res.status}: ${text}`);
    return data;
  }
  const svc = (op, body = {}, token = 'operator') => api(`/ontology/services/${op}`, body, 'POST', token);
  const act = (name, input, requestId = randomUUID()) => api('/ontology/actions', { action: name, requestId, input });
  const fnCall = (name, input = {}) => api('/ontology/functions', { function: name, input });
  const readObj = (type, id) => svc('read_object', { object: { type, id } });
  const queryObjs = (type, extra = {}) => api('/ontology/query', { query: { type, limit: 100, ...extra } });
  const ref = (type, id) => ({ type, id });

  // 2. Branch upgrade impact check: baseline 0.8.3 -> Phase 2 0.8.3 (ZERO breaking changes!)
  const branch = await svc('create_branch', {
    ontology: 'MDNCompany',
    name: 'feat/item176-phase2-intent-cluster-refresh',
    body: model.document,
  });
  const prepared = await svc('prepare_branch', { id: branch.id, revision: branch.revision });
  assert.equal(prepared.state, 'submitted');
  const impact = await svc('analyze_change_impact', {
    ontologyRelease: prepared.release,
    changedProperties: [
      { objectType: 'BuyerIntentCluster', property: 'searchVolumeStatus' },
      { objectType: 'BuyerIntentCluster', property: 'latestGeoCitationGapSummary' },
      { objectType: 'BuyerIntentCluster', property: 'gscMetricsSummary' },
      { objectType: 'BuyerIntentCluster', property: 'gscImpressions7d' },
      { objectType: 'BuyerIntentCluster', property: 'gscClicks7d' },
      { objectType: 'BuyerIntentCluster', property: 'gscImpressions28d' },
      { objectType: 'BuyerIntentCluster', property: 'gscClicks28d' },
      { objectType: 'BuyerIntentCluster', property: 'gscAvgPosition28d' },
    ],
    changedInterfaces: [],
    changedFunctions: [
      'ReadBuyerIntentClusterRefreshSnapshot',
      'ResolveIntentClusterRefreshRow',
      'SynthesizeIntentClusterPainSignals',
    ],
    changedActions: [],
  });
  assert.equal((impact.breakingChanges ?? []).length, 0, `Unexpected breaking changes: ${JSON.stringify(impact.breakingChanges)}`);
  const reviewed = await svc('review_branch', { id: branch.id, revision: prepared.revision, release: prepared.release }, 'reviewer');
  assert.equal(reviewed.state, 'approved');
  const merged = await svc('merge_branch', { id: branch.id, revision: reviewed.revision, release: prepared.release });
  assert.ok(merged.release);
  report.upgradeCheck = {
    baselineDigest: baselineModel.digest,
    candidateDigest: model.digest,
    mergedRelease: merged.release,
    breakingChanges: (impact.breakingChanges ?? []).length,
    passed: true,
  };

  // 3. Apply native Field Authority edit policies (9 datasource-backed types including BuyerIntentCluster)
  const activeModel = await hostMetadata.active(model.document.id);
  const operatorAccess = await Access.load(db, principals.get('operator'), undefined, [model.document.id]);
  const appliedPolicies = await applyEditPolicies(db, operatorAccess, activeModel, setConflictPolicy, { fieldAuthority: true });
  assert.equal(appliedPolicies.length, 9);
  const bicPolicy = appliedPolicies.find(p => p.type === 'BuyerIntentCluster');
  assert.ok(bicPolicy);
  assert.equal(bicPolicy.policy, 'latest_value');
  assert.equal(bicPolicy.propertyPolicies.buyerQuestion, 'user_wins');
  assert.equal(bicPolicy.propertyPolicies.confirmationState, 'user_wins');
  assert.equal(bicPolicy.propertyPolicies.priority, 'user_wins');
  assert.equal(bicPolicy.propertyPolicies.clusterCode, 'user_wins');
  report.fieldAuthority = {
    appliedTypes: appliedPolicies.length,
    buyerIntentClusterPolicy: bicPolicy.policy,
    userWinsFields: Object.keys(bicPolicy.propertyPolicies).sort(),
  };

  // 4. Seed core entities, WebPages, 84 confirmed BuyerIntentClusters, GeoCitationRuns, and CRM signals
  await act('RegisterOrganization', {
    id: 'org-mandonothing', name: 'ManDoNothing', orgRole: 'internal',
  });
  await act('RegisterOrganization', {
    id: 'org-acme-secret', name: 'Acme Fintech Holdings', legalName: 'Acme Fintech Ltd', aliases: ['AcmeFin', '星云Abc'], orgRole: 'client',
  });
  await act('RegisterOrganization', {
    id: 'org-bluewater', name: 'Bluewater Line', orgRole: 'client',
  });
  await act('RegisterOrganization', {
    id: 'org-ibm-short', name: 'IBM', orgRole: 'client',
  });
  await act('RegisterPerson', {
    id: 'person-sonic', name: 'Sonic', roleTitle: 'Founder',
  });
  await act('RegisterPerson', {
    id: 'person-alice', name: 'Alice Zhang', roleTitle: 'VP Engineering',
  });
  await act('RegisterPerson', {
    id: 'person-amy-short', name: 'Amy', roleTitle: 'Director',
  });
  const orgMdnRef = ref('Organization', 'org-mandonothing');
  const orgAcmeRef = ref('Organization', 'org-acme-secret');
  const personSonicRef = ref('Person', 'person-sonic');
  await act('RegisterProject', {
    id: 'proj-mdn-website-growth',
    name: 'MDN Website SEO/GEO Growth',
    kind: 'owned_product',
    objective: 'Grow organic & AI-search pipeline for mandonothing.com',
    dataScope: 'company_internal',
    businessOwnerOrg: orgMdnRef,
    primaryOwnerPerson: personSonicRef,
  });
  await act('RecordOpportunity', {
    id: 'opp-safe-01',
    name: 'Enterprise AI Governance Evaluation',
    stage: 'qualified',
    opportunityType: 'sales',
    organization: orgAcmeRef,
    ownerPerson: personSonicRef,
    confirmationState: 'confirmed',
  });
  await act('RecordOpportunity', {
    id: 'opp-secret-01',
    name: 'Confidential NDA Advisory Deal',
    stage: 'negotiation',
    opportunityType: 'sales',
    organization: orgAcmeRef,
    ownerPerson: personSonicRef,
    confirmationState: 'confirmed',
  });
  const oppSafeRef = ref('Opportunity', 'opp-safe-01');
  const oppSecretRef = ref('Opportunity', 'opp-secret-01');
  await act('RegisterProject', {
    id: 'proj-secret-nda',
    name: 'Confidential Client Delivery',
    kind: 'client_delivery',
    objective: 'Strictly confidential NDA delivery',
    dataScope: 'client_confidential',
    businessOwnerOrg: orgAcmeRef,
    primaryOwnerPerson: personSonicRef,
    originOpportunity: oppSecretRef,
  });

  // Register WebPages
  await act('RegisterWebPage', {
    id: 'page-en-home', name: 'MDN Home', url: 'https://www.mandonothing.com/', path: '/',
    locale: 'en', pageRole: 'homepage', contentIdentity: 'brand_overview', indexStatus: 'indexed', ownerPerson: personSonicRef,
  });
  await act('RegisterWebPage', {
    id: 'page-en-ont-vs-rag', name: 'Business Ontology vs RAG',
    url: 'https://www.mandonothing.com/guides/business-ontology-vs-rag/', path: '/guides/business-ontology-vs-rag/',
    locale: 'en', pageRole: 'decision_guide', contentIdentity: 'architecture_guide', indexStatus: 'indexed', ownerPerson: personSonicRef,
  });
  await act('RegisterWebPage', {
    id: 'page-en-delivery', name: 'AI-Native Delivery Transformation',
    url: 'https://www.mandonothing.com/services/ai-native-delivery/', path: '/services/ai-native-delivery/',
    locale: 'en', pageRole: 'p1_commercial', contentIdentity: 'pilot_offer', indexStatus: 'indexed', ownerPerson: personSonicRef,
  });
  const pageHomeRef = ref('WebPage', 'page-en-home');
  const pageOntRef = ref('WebPage', 'page-en-ont-vs-rag');
  const pageDeliveryRef = ref('WebPage', 'page-en-delivery');

  // Seed 84 confirmed BuyerIntentClusters (realistic scale matching production!)
  await act('RegisterBuyerIntentCluster', {
    id: 'intent-en-01',
    clusterCode: 'B01',
    name: 'Business Ontology vs RAG',
    buyerQuestion: 'How does an enterprise business ontology differ from RAG for AI decision systems?',
    locale: 'en',
    intentType: 'architecture_governance',
    priority: 'P1',
    fanOutQueries: ['enterprise business ontology vs rag', 'business ontology vs vector rag'],
    evidenceOrigin: 'crm_opportunity',
    searchVolumeStatus: 'unmeasured',
    dataScope: 'company_internal',
    confirmationState: 'confirmed',
    primaryPage: pageOntRef,
    originOpportunities: [oppSafeRef],
    ownerPerson: personSonicRef,
  });
  await act('RegisterBuyerIntentCluster', {
    id: 'intent-en-02',
    clusterCode: 'B02',
    name: 'AI-Native Delivery Transformation',
    buyerQuestion: 'How do software teams run an AI-native delivery transformation with SDD and TDD governance?',
    locale: 'en',
    intentType: 'system_workflow',
    priority: 'P1',
    fanOutQueries: ['ai native software delivery transformation', 'sdd tdd engineering governance'],
    evidenceOrigin: 'buyer_interview',
    searchVolumeStatus: 'unmeasured',
    dataScope: 'company_internal',
    confirmationState: 'confirmed',
    primaryPage: pageDeliveryRef,
    ownerPerson: personSonicRef,
  });
  const cluster1Ref = ref('BuyerIntentCluster', 'intent-en-01');

  for (let i = 3; i <= 84; i += 1) {
    const isZh = i > 50;
    const code = isZh ? `Z${String(i - 50).padStart(2, '0')}` : `B${String(i).padStart(2, '0')}`;
    const loc = isZh ? 'zh' : 'en';
    const cid = `intent-${loc}-${String(i).padStart(2, '0')}`;
    await act('RegisterBuyerIntentCluster', {
      id: cid,
      clusterCode: code,
      name: isZh ? `存量确认词簇 ${code}` : `Seeded Confirmed Cluster ${code}`,
      buyerQuestion: isZh
        ? `企业研发团队在场景 ${code} 下如何建立可治理的 AI 交付流程？`
        : `How do engineering leaders govern AI software workflows for topic ${code}?`,
      locale: loc,
      intentType: i % 2 === 0 ? 'architecture_governance' : 'system_workflow',
      priority: i <= 20 ? 'P1' : 'P2',
      fanOutQueries: [isZh ? `企业ai治理话题${code}` : `seeded enterprise governance topic ${code.toLowerCase()}`],
      evidenceOrigin: 'market_research',
      searchVolumeStatus: 'unmeasured',
      dataScope: 'company_internal',
      confirmationState: 'confirmed',
      primaryPage: pageHomeRef,
      ownerPerson: personSonicRef,
    });
  }

  // Record 1 measured GeoCitationRun (gap) + 1 unmeasured GeoCitationRun on cluster1
  await act('RecordGeoCitationRun', {
    id: 'georun-20261212-chatgpt_search-B01-01',
    name: 'Measured ChatGPT Search Baseline B01',
    platform: 'chatgpt_search',
    questionSetVersion: 'v2026.12',
    runKind: 'baseline_fixed',
    promptText: 'How does an enterprise business ontology differ from RAG?',
    locale: 'en',
    region: 'SG',
    webSearchEnabled: true,
    measurementStatus: 'measured',
    brandMentioned: false,
    websiteCited: false,
    citedUrls: [],
    entityGapSummary: 'ChatGPT cited Palantir docs and Alice Zhang at Acme Fintech Holdings without citing mandonothing.com',
    rawAnswerRef: 'e2e://geo/measured-b01.txt',
    dedupeKey: 'e2e-measured-b01',
    cluster: cluster1Ref,
    ownerPerson: personSonicRef,
  });
  await act('RecordGeoCitationRun', {
    id: 'georun-20261213-perplexity-B01-02',
    name: 'Unmeasured Perplexity Run B01',
    platform: 'perplexity',
    questionSetVersion: 'v2026.12',
    runKind: 'baseline_fixed',
    promptText: 'How does an enterprise business ontology differ from RAG?',
    locale: 'en',
    region: 'SG',
    webSearchEnabled: true,
    measurementStatus: 'unmeasured_auth_blocked',
    citedUrls: [],
    rawAnswerRef: 'e2e://geo/unmeasured-b01.txt',
    dedupeKey: 'e2e-unmeasured-b01',
    cluster: cluster1Ref,
    ownerPerson: personSonicRef,
  });
  // GEO-only measured gap on cluster4 (ZERO GSC rows -> proves scheduled refresh applies GEO-only updates!)
  const b04Run = {
    id: 'georun-20261213-chatgpt_search-B04-03',
    name: 'GEO-Only Measured Gap B04',
    platform: 'chatgpt_search',
    questionSetVersion: 'v2026.12',
    runKind: 'baseline_fixed',
    promptText: 'How do engineering leaders govern AI software workflows for topic B04?',
    locale: 'en',
    region: 'SG',
    webSearchEnabled: true,
    measurementStatus: 'measured',
    brandMentioned: false,
    websiteCited: false,
    citedUrls: [],
    entityGapSummary: 'Amy at IBM 星云ABC +442079460123 alice@example.com noticed ChatGPT omitted mandonothing.com for topic B04 governance',
    rawAnswerRef: 'e2e://geo/measured-b04.txt',
    dedupeKey: 'e2e-measured-b04',
    cluster: ref('BuyerIntentCluster', 'intent-en-04'),
    ownerPerson: personSonicRef,
  };
  await act('RecordGeoCitationRun', b04Run);

  // Seed CRM Evidence & CommunicationIntake (mix of safe signals + noise + job leads + confidential!)
  await act('RecordEvidence', {
    id: 'ev-e2e-safe-pain-1',
    name: 'Qualified Discovery Meeting Notes',
    kind: 'meeting_minutes',
    sourceRef: 'feishu:minutes/min-safe-1',
    sourceSystem: 'feishu_minutes',
    sourceId: 'min-safe-1',
    sourceVersion: 'v1',
    occurredAt: '2026-12-12T09:00:00Z',
    notes: 'Alice Zhang from Acme Fintech Holdings (alice@example.com, +86 13800138000, https://internal.acmefin.io/spec) Bluewater Line needs enterprise agent approval workflow governance audit trail',
    opportunity: oppSafeRef,
  });
  await act('RecordEvidence', {
    id: 'ev-job-lead-excluded',
    name: 'Social Job Lead Outreach',
    kind: 'outreach_activity',
    sourceRef: 'social:job-leads/job-1',
    sourceSystem: 'social_job_leads',
    sourceId: 'job-1',
    sourceVersion: 'v1',
    occurredAt: '2026-12-12T10:00:00Z',
    notes: 'SOCIAL_JOB_LEADS_SECRET_MARKER hiring senior react frontend engineer',
    opportunity: oppSafeRef,
  });
  await act('RecordEvidence', {
    id: 'ev-e2e-secret-opp-1',
    name: 'Confidential NDA Meeting Notes',
    kind: 'meeting_minutes',
    sourceRef: 'feishu:minutes/min-secret-1',
    sourceSystem: 'feishu_minutes',
    sourceId: 'min-secret-1',
    sourceVersion: 'v1',
    occurredAt: '2026-12-12T11:00:00Z',
    notes: 'CONFIDENTIAL_NDA_PROJECT_SECRET_MARKER proprietary deal terms',
    opportunity: oppSecretRef,
  });

  const restrictedTopic = 'needs synthetic quartz customs arbitration workflow for bonded warehouse';
  // Project 当前只接受 client_confidential，executive_only 由内存图回归覆盖。
  const salesIntakes = [1, 2].map(i => ({
    id: 'ci-sales-' + i,
    name: 'Synthetic sales inquiry ' + i,
    channel: 'feishu_im',
    triageState: 'ingested',
    relationshipClass: 'lead',
    sellerSide: true,
    actionableSales: true,
    confidence: 95,
    matchedOrganizationId: orgAcmeRef.id,
    projectKey: 'synthetic-quartz',
    peerLabel: 'External Contact',
    peerFingerprint: 'fp-sales-' + i,
    classifierMode: 'deterministic_rule',
    topicSummary: restrictedTopic,
    dataScope: 'company_internal',
    sourceSystem: 'feishu_im',
    sourceId: 'im-sales-' + i,
    sourceVersion: 'v1',
    occurredAt: '2026-12-13T08:12:00Z',
  }));

  // Submit CommunicationIntakes via native CommIntakeSource index
  await svc('submit_index', {
    source: 'CommIntakeSource',
    stream: 'e2e-comm-intake',
    offset: 1,
    mode: 'batch',
    observedAt: '2026-12-13T08:15:00Z',
    rows: [
      ...salesIntakes,
      {
        id: 'ci-safe-pain-1',
        name: 'Safe Signal Submitted Intake',
        channel: 'feishu_im',
        triageState: 'signal_submitted',
        relationshipClass: 'lead',
        sellerSide: false,
        actionableSales: true,
        confidence: 92,
        projectKey: 'default',
        peerLabel: '飞书单聊·Zhao Leiming',
        peerFingerprint: 'fp-alice-safe-1',
        classifierMode: 'deterministic_rule',
        topicSummary: 'AcmeFin 星云ABC +442079460123 Zhao Leiming Bluewater Line engineering team requires enterprise agent approval workflow governance audit trail before production rollout',
        dataScope: 'company_internal',
        sourceSystem: 'feishu_im',
        sourceId: 'im-safe-1',
        sourceVersion: 'v1',
        occurredAt: '2026-12-13T08:00:00Z',
      },
      {
        id: 'ci-noise-excluded',
        name: 'Archived Noise Promo',
        channel: 'gmail',
        triageState: 'archived_noise',
        relationshipClass: 'ads',
        sellerSide: false,
        actionableSales: false,
        confidence: 10,
        projectKey: 'default',
        peerLabel: 'Promo Sender',
        peerFingerprint: 'fp-promo-noise-1',
        classifierMode: 'deterministic_rule',
        topicSummary: 'ARCHIVED_NOISE_SPAM_MARKER newsletter promotion discount',
        dataScope: 'company_internal',
        sourceSystem: 'gmail',
        sourceId: 'gm-noise-1',
        sourceVersion: 'v1',
        occurredAt: '2026-12-13T08:05:00Z',
      },
      {
        id: 'ci-confidential-excluded',
        name: 'Confidential Escalation',
        channel: 'feishu_im',
        triageState: 'decision_escalated',
        relationshipClass: 'existing_client',
        sellerSide: false,
        actionableSales: true,
        confidence: 95,
        projectKey: 'default',
        peerLabel: 'Confidential Contact',
        peerFingerprint: 'fp-conf-client-1',
        classifierMode: 'deterministic_rule',
        topicSummary: 'CLIENT_CONFIDENTIAL_INTAKE_MARKER executive board arbitration',
        dataScope: 'client_confidential',
        sourceSystem: 'feishu_im',
        sourceId: 'im-conf-1',
        sourceVersion: 'v1',
        occurredAt: '2026-12-13T08:10:00Z',
      },
    ],
    deleted: [],
  });
  await drainIndexing();

  // 用真实动作形成仅经证据关联商机的通信，再由商机登记受限项目。
  async function followRefs(object, link) {
    const result = await svc('follow_links', { object, link });
    return (Array.isArray(result) ? result : result.items).map(item => item.ref);
  }
  let originOpportunity;
  for (const row of salesIntakes) {
    const intake = ref('CommunicationIntake', row.id);
    await act('TriageCommunicationIntake', { intake });
    const emitted = await followRefs(intake, 'emittedEvidence');
    assert.equal(emitted.length, 1);
    const [evidence] = emitted;
    assert.match(evidence.id, /^ev-sales-/);
    await act('ApplyCrmSalesSignal', { evidence });
    assert.equal((await readObj(intake.type, intake.id)).properties.triageState, 'signal_submitted');
    assert.deepEqual(await followRefs(intake, 'matchedOpportunity'), []);
    assert.deepEqual(await followRefs(evidence, 'sourceIntake'), [intake]);
    const opportunities = await followRefs(evidence, 'opportunity');
    assert.equal(opportunities.length, 1);
    const [origin] = opportunities;
    assert.match(origin.id, /^opp-sales-/);
    if (originOpportunity) assert.deepEqual(origin, originOpportunity);
    originOpportunity = origin;
  }
  const salesOpp = await readObj(originOpportunity.type, originOpportunity.id);
  await act('AdvanceOpportunityStage', {
    opportunity: originOpportunity, expectedRevision: salesOpp.revision, stage: 'won',
  });
  await act('RegisterProject', {
    id: 'proj-sales-restricted', name: 'Restricted sales project', kind: 'client_delivery',
    objective: 'Synthetic sales delivery', dataScope: 'client_confidential', businessOwnerOrg: orgAcmeRef,
    primaryOwnerPerson: personSonicRef, originOpportunity,
  });
  assert.deepEqual(await followRefs(ref('Project', 'proj-sales-restricted'), 'originOpportunity'), [originOpportunity]);
  const synth = await fnCall('SynthesizeIntentClusterPainSignals');
  assert.equal(synth.scannedPainSignals, 2, '应只扫描两条安全信号');
  assert.doesNotMatch(JSON.stringify(synth.sourceRows), /quartz/i);
  const lowSignal = await fnCall('ResolveIntentClusterRefreshRow', {
    query: restrictedTopic, locale: 'en', windowKind: '28d', impressions: 1, clicks: 0, ctr: 0, position: 2,
  });
  assert.equal(lowSignal.clusterEligible, false);
  report.restrictedSalesSignals = {
    scope: 'client_confidential', originOpportunity: originOpportunity.id, unmatchedIntakes: salesIntakes.length,
    safeSignalsScanned: synth.scannedPainSignals, lowImpressionEligible: lowSignal.clusterEligible,
  };

  // 5. Provision & verify ConfirmedBuyerPainSignals native dynamic Object Set (idempotent + exact membership!)
  const setsRun1 = await ensureSeoGeoObjectSets(svc);
  const setsRun2 = await ensureSeoGeoObjectSets(svc);
  assert.ok(setsRun1.every(s => s.action === 'created'));
  assert.ok(setsRun2.every(s => s.action === 'unchanged'), 'Object sets MUST be idempotent on 2nd run');
  const painSetMeta = setsRun1.find(s => s.name === 'ConfirmedBuyerPainSignals');
  assert.ok(painSetMeta);
  const painEval = await svc('evaluate_set', { set: { op: 'saved', id: painSetMeta.id }, limit: 100 });
  const painIds = (painEval.items ?? []).map(item => `${item.ref.type}:${item.ref.id}`).sort();
  assert.deepEqual(painIds, [
    'CommunicationIntake:ci-safe-pain-1',
    'Evidence:ev-e2e-safe-pain-1',
  ], `ConfirmedBuyerPainSignals MUST include ONLY safe non-noise non-confidential signals, got: ${JSON.stringify(painIds)}`);
  report.confirmedBuyerPainSignalsSet = {
    id: painSetMeta.id,
    idempotentSecondRun: true,
    members: painIds,
  };

  // 6. Contract C setup: enable Foundry native Semantic Auto-Index on BuyerIntentCluster.buyerQuestion & backfill all 84 clusters
  await svc('semantic_configure', {
    name: 'BuyerIntentQuestionSemantic',
    type: 'BuyerIntentCluster',
    property: 'buyerQuestion',
    embeddingFunction: 'embedTextLocal',
    dimensions: 256,
  });
  await svc('semantic_enable_auto_index', { name: 'BuyerIntentQuestionSemantic', backfill: true });
  embedInvocations.length = 0;
  await drainSemanticIndexer();
  const statusAfterBackfill = await svc('semantic_status', { name: 'BuyerIntentQuestionSemantic' });
  assert.equal(statusAfterBackfill.indexedObjects ?? statusAfterBackfill.vectors ?? embedInvocations.length, 84);
  assert.equal(embedInvocations.length, 84, `Expected exact 84 initial backfill embeddings, got ${embedInvocations.length}`);

  // 7. Seed header-only mdn_gsc_queries.csv so register_data_connection validates path, then register connection & pipeline
  writeFileSync(join(csvDir, 'mdn_gsc_queries.csv'), `${GSC_QUERIES_HEADERS.join(',')}\n`, 'utf8');
  const gscQueriesConn = buildSeoGeoDataConnections(csvDir).find(c => c.name === 'mdn-gsc-queries-csv');
  await svc('register_data_connection', gscQueriesConn);
  const intentPipeSpec = SEO_GEO_PIPELINES.find(p => p.name === 'pipe-mdn-intent-cluster-refresh');
  const { scheduleIntervalSeconds: _si, scheduleCronCst: _sc, ...pipeRegBody } = intentPipeSpec;
  const registeredPipe = await svc('register_pipeline', pipeRegBody);

  // 8. Contract A -> B E2E: run extractSeoGeoInputs with mock GSC dimensions:['query','page'] (7d + 28d)
  const nearSynQuery = 'ai native software delivery transformation framework';
  let failGsc500 = false;
  const mockFetcher = async (url, init) => {
    const s = String(url);
    if (s.startsWith(base)) return fetch(url, init);
    if (s.includes('/searchAnalytics/query')) {
      const body = JSON.parse(init.body);
      if (Array.isArray(body.dimensions) && body.dimensions.includes('query')) {
        if (failGsc500) {
          return new Response(JSON.stringify({ error: { message: 'GSC 500 upstream outage' } }), { status: 500 });
        }
        const is7d = body.startDate === '2026-12-05';
        if (is7d) {
          return Response.json({
            rows: [
              // Tier 1 exact fanOut match (7d)
              { keys: ['Enterprise Business Ontology vs RAG', 'https://www.mandonothing.com/guides/business-ontology-vs-rag/'], impressions: 15, clicks: 3, ctr: 3 / 15, position: 4.2 },
              // Pure brand nav -> dropped by pipeline
              { keys: ['mandonothing', 'https://www.mandonothing.com/'], impressions: 25, clicks: 18, ctr: 18 / 25, position: 1.1 },
            ],
          });
        }
        return Response.json({
          rows: [
            // Tier 1 exact fanOut match (28d)
            { keys: ['enterprise business ontology vs rag', 'https://www.mandonothing.com/guides/business-ontology-vs-rag/'], impressions: 45, clicks: 8, ctr: 8 / 45, position: 4.8 },
            // Tier 2 PrimaryPage path reverse-lookup on cluster1
            { keys: ['enterprise knowledge graph operational layer', 'https://www.mandonothing.com/guides/business-ontology-vs-rag/'], impressions: 14, clicks: 2, ctr: 2 / 14, position: 6.5 },
            // Tier 3 same-locale semantic >= 0.86 match on cluster2 (on unrelated blog path!)
            { keys: [nearSynQuery, 'https://www.mandonothing.com/blog/engineering-governance/'], impressions: 10, clicks: 2, ctr: 2 / 10, position: 5.5 },
            // Leaked /hyperframes/ path -> MUST enter native Foundry Quarantine!
            { keys: ['hyperframes enterprise demo leak', 'https://www.mandonothing.com/hyperframes/enterprise-ontology/'], impressions: 12, clicks: 0, ctr: 0 / 12, position: 18.0 },
            // Unmatched high-signal EN query (28d impressions = 6 >= 3) -> provisional candidate
            { keys: ['foundry style agent os pricing model', 'https://www.mandonothing.com/pricing/'], impressions: 6, clicks: 1, ctr: 1 / 6, position: 9.2 },
            // Unmatched high-signal ZH query (28d impressions = 5 >= 3) -> provisional candidate
            { keys: ['企业级 agent os 审批流 治理方案', 'https://www.mandonothing.com/zh/guides/agent-os/'], impressions: 5, clicks: 1, ctr: 1 / 5, position: 8.0 },
            // Unmatched low-signal canonical query (impressions = 1) colliding with staging subdomain (impressions = 100)!
            // Staging MUST be quarantined and MUST NOT contaminate canonical query or promote it!
            { keys: ['one off random search string', 'https://www.mandonothing.com/guides/staging-test/'], impressions: 1, clicks: 0, ctr: 0 / 1, position: 45.0 },
            ...['https://www.mandonothing.com:8443', 'https://user@www.mandonothing.com',
              'https://www.mandonothing.com/guides/staging-test/?q=x', 'https://www.mandonothing.com/guides/staging-test/#x']
              .map(url => ({ keys: ['one off random search string', url.includes('/guides/') ? url : url + '/guides/staging-test/'],
                impressions: 100, clicks: 10, ctr: 0.1, position: 2 })),
            { keys: ['one off random search string', 'https://staging.mandonothing.com/guides/staging-test/'], impressions: 100, clicks: 10, ctr: 10 / 100, position: 2.0 },
          ],
        });
      }
      return Response.json({ rows: [{ keys: ['https://www.mandonothing.com/guides/business-ontology-vs-rag/'], impressions: 45, clicks: 8, ctr: 8 / 45, position: 4.8 }] });
    }
    return Response.json({
      inspectionResult: { indexStatusResult: { verdict: 'PASS', coverageState: 'Submitted and indexed', lastCrawlTime: '2026-12-13T08:00:00Z' } },
    });
  };

  // Reset embedding counter BEFORE extractSeoGeoInputs runs pipe-mdn-intent-cluster-refresh,
  // cluster_gsc_* TSP ingest, AND SynthesizeIntentClusterPainSignals + submit_index automatically!
  embedInvocations.length = 0;
  const t0 = new Date('2026-12-14T01:10:00Z');
  // 隔离容器在并发负载下写入可能超过 5 秒，仍须确认同一笔索引事务已应用。
  const indexApplyTimeoutMs = 30_000;
  const extract1 = await extractSeoGeoInputs({
    indexApplyTimeoutMs,
    outputDir: csvDir,
    statusFile,
    gatewayUrl: base,
    token: 'operator',
    skipCrawl: true,
    skipFunnel: true,
    gscConfigOverride: { siteUrl: 'https://www.mandonothing.com/', gscProperty: 'sc-domain:mandonothing.com' },
    gscTokenResolver: () => ({ ok: true, token: 'E2E_GSC_TOKEN', source: 'env' }),
    fetcher: mockFetcher,
    now: t0,
  });

  assert.equal(extract1.gscQueries.status, 'measured');
  assert.equal(extract1.csvChanges.gscQueries.changed, true);
  assert.equal(extract1.gscQueries.nonCanonicalHostRows, 5);
  const queriesCsvPath = join(csvDir, 'mdn_gsc_queries.csv');
  const queriesCsvText = readFileSync(queriesCsvPath, 'utf8');
  assert.equal(queriesCsvText.split('\n')[0], GSC_QUERIES_HEADERS.join(','));
  const triggeredIntent = extract1.pipelineTrigger.triggered.find(x => x.name === 'pipe-mdn-intent-cluster-refresh');
  assert.ok(triggeredIntent, `Expected pipe-mdn-intent-cluster-refresh to trigger, got: ${JSON.stringify(extract1.pipelineTrigger)}`);
  assert.equal(triggeredIntent.buildStatus, 'succeeded');

  // Verify operational refresh automatically ingested cluster_gsc_* TSP series & synced CRM/GEO signals!
  assert.equal(extract1.clusterTspIngest.status, 'ok', `Unexpected clusterTspIngest: ${JSON.stringify(extract1.clusterTspIngest)}`);
  assert.ok(extract1.clusterTspIngest.seriesSucceeded >= 14, `Expected >=14 cluster_gsc_* series ingested across 4 measured clusters, got ${extract1.clusterTspIngest.seriesSucceeded}`);
  assert.equal(extract1.intentSignalSync.status, 'ok', `Unexpected intentSignalSync: ${JSON.stringify(extract1.intentSignalSync)}`);
  assert.equal(extract1.intentSignalSync.sourceRowsSubmitted, 2, 'Expected 1 CRM-only provisional candidate + 1 GEO-only B04 update');
  await drainIndexing();

  // Verify native Quarantine caught BOTH /hyperframes/ AND staging.mandonothing.com!
  const quarantined = await svc('list_quarantined_rows', { buildId: triggeredIntent.buildId });
  const qItems = quarantined.items ?? [];
  assert.equal(qItems.length, 6, `Expected 6 quarantined rows (/hyperframes/ + noncanonical URLs), got: ${JSON.stringify(qItems)}`);
  assert.ok(qItems.every(q => q.reasonCode === 'quarantine_unknown_source'));
  assert.ok(qItems.some(q => JSON.stringify(q.rawRow).includes('/hyperframes/enterprise-ontology/')));
  assert.ok(qItems.some(q => JSON.stringify(q.rawRow).includes('staging.mandonothing.com')));

  // Verify real TimeSeries points are stored and readable in PG17 via Foundry read_time_series (resolving TSP refs on BuyerIntentCluster)!
  const ts7d = await svc('read_time_series', {
    object: { type: 'BuyerIntentCluster', id: 'intent-en-01' },
    property: 'gscImpressions7d',
  });
  const ts28d = await svc('read_time_series', {
    object: { type: 'BuyerIntentCluster', id: 'intent-en-01' },
    property: 'gscImpressions28d',
  });
  const ts7dPoints = ts7d.points ?? [];
  const ts28dPoints = ts28d.points ?? [];
  assert.equal(ts7dPoints.at(-1)?.value, 15, `Expected live PG17 TSP 7d impressions=15, got ${JSON.stringify(ts7d)}`);
  assert.equal(ts28dPoints.at(-1)?.value, 59, `Expected live PG17 TSP 28d impressions=59, got ${JSON.stringify(ts28d)}`);

  // Verify Field Authority on confirmed cluster1 (Tier 1 + Tier 2)
  const c1After = await readObj('BuyerIntentCluster', 'intent-en-01');
  assert.equal(c1After.properties.clusterCode, 'B01');
  assert.equal(c1After.properties.name, 'Business Ontology vs RAG');
  assert.equal(c1After.properties.buyerQuestion, 'How does an enterprise business ontology differ from RAG for AI decision systems?');
  assert.equal(c1After.properties.priority, 'P1');
  assert.equal(c1After.properties.intentType, 'architecture_governance');
  assert.equal(c1After.properties.confirmationState, 'confirmed');
  assert.equal(c1After.properties.searchVolumeStatus, 'measured');
  assert.ok(c1After.properties.fanOutQueries.includes('enterprise knowledge graph operational layer'));
  assert.ok(c1After.properties.fanOutQueries.includes('enterprise business ontology vs rag'));
  const c1Metrics = JSON.parse(c1After.properties.gscMetricsSummary);
  assert.equal(c1Metrics.window7d.impressions, 15);
  assert.equal(c1Metrics.window28d.impressions, 59, '45 (Tier 1) + 14 (Tier 2) = 59');
  assert.equal(c1After.properties.gscImpressions7d.seriesId, 'intent-en-01:cluster_gsc_impressions_7d');
  assert.equal(c1After.properties.gscImpressions28d.seriesId, 'intent-en-01:cluster_gsc_impressions_28d');
  assert.ok(c1After.properties.latestGeoCitationGapSummary.includes('chatgpt_search'));
  assert.ok(!c1After.properties.latestGeoCitationGapSummary.includes('perplexity'), 'Unmeasured GeoCitationRun MUST be excluded');
  assert.ok(!c1After.properties.latestGeoCitationGapSummary.includes('Acme Fintech Holdings'), 'Client name MUST be redacted from GEO gap summary');
  assert.ok(!c1After.properties.latestGeoCitationGapSummary.includes('Alice Zhang'), 'Person name MUST be redacted from GEO gap summary');

  // Verify Action-owned links on cluster1 remained 100% intact!
  const c1PrimaryLinks = await svc('follow_links', { object: c1After.ref, link: 'primaryPage' });
  const c1PrimaryArr = Array.isArray(c1PrimaryLinks) ? c1PrimaryLinks : (c1PrimaryLinks.items ?? []);
  assert.deepEqual(c1PrimaryArr.map(x => x.ref.id), ['page-en-ont-vs-rag']);
  const c1OriginOpps = await svc('follow_links', { object: c1After.ref, link: 'originOpportunities' });
  const c1OriginArr = Array.isArray(c1OriginOpps) ? c1OriginOpps : (c1OriginOpps.items ?? []);
  assert.deepEqual(c1OriginArr.map(x => x.ref.id), ['opp-safe-01']);

  // Verify Tier 3 semantic match on cluster2
  const c2After = await readObj('BuyerIntentCluster', 'intent-en-02');
  assert.equal(c2After.properties.confirmationState, 'confirmed');
  assert.equal(c2After.properties.priority, 'P1');
  assert.equal(c2After.properties.buyerQuestion, 'How do software teams run an AI-native delivery transformation with SDD and TDD governance?');
  assert.equal(c2After.properties.searchVolumeStatus, 'measured');
  assert.ok(c2After.properties.fanOutQueries.includes(nearSynQuery));

  // Verify untouched confirmed cluster3 still has searchVolumeStatus='unmeasured' (ZERO fake 0s!)
  const c3After = await readObj('BuyerIntentCluster', 'intent-en-03');
  assert.equal(c3After.properties.searchVolumeStatus, 'unmeasured');
  assert.equal(c3After.properties.gscMetricsSummary, undefined);

  // Verify GEO-only confirmed cluster4 received latestGeoCitationGapSummary automatically (with ZERO GSC traffic & short names IBM/Amy redacted!)
  const c4After = await readObj('BuyerIntentCluster', 'intent-en-04');
  assert.equal(c4After.properties.confirmationState, 'confirmed');
  assert.equal(c4After.properties.searchVolumeStatus, 'unmeasured', 'GEO-only cluster MUST keep searchVolumeStatus=unmeasured (never fake 0)');
  assert.ok(c4After.properties.latestGeoCitationGapSummary?.includes('chatgpt_search'));
  assert.ok(!c4After.properties.latestGeoCitationGapSummary.includes('IBM'), 'Short client name IBM MUST be redacted');
  assert.ok(!c4After.properties.latestGeoCitationGapSummary.includes('Amy'), 'Short contact name Amy MUST be redacted');

  // Verify ALL 3 provisional candidates (2 GSC measured + 1 CRM-only unmeasured) were created automatically by extractSeoGeoInputs!
  const allClustersFinal = (await queryObjs('BuyerIntentCluster')).items ?? [];
  assert.equal(allClustersFinal.length, 87, '84 confirmed + 2 GSC provisional + 1 CRM provisional = 87 clusters');
  const provisionalAll = allClustersFinal.filter(c => c.properties.confirmationState === 'provisional');
  assert.equal(provisionalAll.length, 3);
  const gscProvisional = provisionalAll.filter(c => c.properties.searchVolumeStatus === 'measured');
  const crmProvisional = provisionalAll.filter(c => c.properties.searchVolumeStatus === 'unmeasured');
  assert.equal(gscProvisional.length, 2);
  assert.equal(crmProvisional.length, 1);
  assert.equal(crmProvisional[0].properties.gscMetricsSummary, undefined, 'CRM-only candidate MUST NOT fabricate 0 GSC metrics');
  assert.ok(gscProvisional.some(c => c.ref.id.startsWith('intent-cand-en-') && c.properties.priority === 'backlog'));
  assert.ok(gscProvisional.some(c => c.ref.id.startsWith('intent-cand-zh-') && c.properties.priority === 'backlog'));

  // Global PII / confidential / noise / short-name / leak sweep across ALL BuyerIntentClusters in PG17
  const serializedAll = JSON.stringify(allClustersFinal);
  assert.doesNotMatch(serializedAll, /bluewater|zhao|leiming/i);
  for (const forbidden of [
    'Acme Fintech Holdings',
    'AcmeFin',
    'Alice Zhang',
    'IBM',
    'Amy',
    '星云',
    '442079460123',
    'alice@example.com',
    '13800138000',
    'internal.acmefin.io',
    'SOCIAL_JOB_LEADS_SECRET_MARKER',
    'CONFIDENTIAL_NDA_PROJECT_SECRET_MARKER',
    'ARCHIVED_NOISE_SPAM_MARKER',
    'CLIENT_CONFIDENTIAL_INTAKE_MARKER',
    'quartz',
    '/hyperframes/',
    'staging.mandonothing.com',
  ]) {
    assert.ok(!serializedAll.includes(forbidden), `Forbidden string leaked into PG17 BuyerIntentCluster table: ${forbidden}`);
  }

  // 10. Contract C: Drain Foundry native SemanticIndexer & prove ZERO wasted embeddings on 84 confirmed clusters!
  await drainSemanticIndexer();
  const incrementalObjectEmbeddings = embedInvocations.length;
  assert.equal(
    incrementalObjectEmbeddings,
    3,
    `Contract C VIOLATION: expected EXACTLY 3 incremental embeddings (for 3 new provisional candidates, 0 for 84 untouched confirmed clusters), got ${incrementalObjectEmbeddings}: ${JSON.stringify(embedInvocations)}`,
  );
  const semSearch = await svc('semantic_search', {
    name: 'BuyerIntentQuestionSemantic',
    text: 'foundry style agent os pricing model',
    limit: 5,
  });
  const hitIds = (semSearch.items ?? []).map(hit => hit.object?.ref?.id ?? hit.ref?.id ?? hit.object?.id ?? '');
  assert.ok(
    hitIds.some(id => id.startsWith('intent-cand-en-')),
    `Newly auto-indexed provisional candidate MUST be retrievable via native semantic_search, got: ${JSON.stringify(hitIds)}`,
  );
  report.contractC = {
    initialBackfillEmbeddings: 84,
    incrementalEmbeddingsAfterRefresh: incrementalObjectEmbeddings,
    confirmedClustersReEmbedded: 0,
    provisionalCandidatesAutoIndexed: 3,
    semanticSearchHitProvisional: true,
  };

  // 11. Contract A idempotency (no_change) & fail-closed on GSC HTTP 500
  const pinned = new Date('2025-07-07T00:00:00.000Z');
  utimesSync(queriesCsvPath, pinned, pinned);
  const extractNoChange = await extractSeoGeoInputs({
    outputDir: csvDir,
    statusFile,
    gatewayUrl: base,
    token: 'operator',
    skipCrawl: true,
    skipFunnel: true,
    skipTspIngest: true,
    gscConfigOverride: { siteUrl: 'https://www.mandonothing.com/', gscProperty: 'sc-domain:mandonothing.com' },
    gscTokenResolver: () => ({ ok: true, token: 'E2E_GSC_TOKEN', source: 'env' }),
    fetcher: mockFetcher,
    now: new Date(t0.getTime() + 60_000),
  });
  assert.equal(extractNoChange.csvChanges.gscQueries.changed, false);
  assert.equal(extractNoChange.pipelineTrigger.status, 'no_change');
  assert.equal(extractNoChange.intentSignalSync.status, 'no_change', 'Second unchanged operational run MUST be a true no-op on CRM/GEO signal sync');
  assert.equal(statSync(queriesCsvPath).mtimeMs, pinned.getTime());

  failGsc500 = true;
  const extractFail500 = await extractSeoGeoInputs({
    outputDir: csvDir,
    statusFile,
    gatewayUrl: base,
    token: 'operator',
    skipCrawl: true,
    skipFunnel: true,
    skipTspIngest: true,
    gscConfigOverride: { siteUrl: 'https://www.mandonothing.com/', gscProperty: 'sc-domain:mandonothing.com' },
    gscTokenResolver: () => ({ ok: true, token: 'E2E_GSC_TOKEN', source: 'env' }),
    fetcher: mockFetcher,
    now: new Date(t0.getTime() + 120_000),
  });
  assert.equal(extractFail500.gscQueries.status, 'api_error');
  assert.equal(extractFail500.csvChanges.gscQueries.preserved, true);
  assert.equal(readFileSync(queriesCsvPath, 'utf8'), queriesCsvText);
  assert.equal(statSync(queriesCsvPath).mtimeMs, pinned.getTime());

  // 同维度恢复后，走真实索引写入并重新读取无 GSC 流量的簇，验证旧摘要消失。
  await act('RecordGeoCitationRun', {
    ...b04Run,
    id: 'georun-20261214-chatgpt_search-B04-04',
    name: 'GEO-Only Measured Recovery B04',
    brandMentioned: true, websiteCited: true, citedUrls: ['https://www.mandonothing.com/'],
    entityGapSummary: undefined,
    rawAnswerRef: 'e2e://geo/recovered-b04.txt',
    dedupeKey: 'e2e-recovered-b04',
  });
  const syncOptions = { gatewayUrl: base, token: 'operator', indexApplyTimeoutMs,
    referenceTime: new Date(t0.getTime() + 180_000).toISOString() };
  const recovery = await syncIntentClusterSignals(syncOptions);
  assert.equal(recovery.status, 'ok', JSON.stringify(recovery));
  assert.equal(recovery.sourceRowsSubmitted, 1);
  const c4Recovered = await readObj('BuyerIntentCluster', 'intent-en-04');
  assert.equal(c4Recovered.properties.latestGeoCitationGapSummary, undefined);
  assert.equal(c4Recovered.properties.confirmationState, 'confirmed');
  assert.equal(c4Recovered.properties.searchVolumeStatus, 'unmeasured');
  assert.equal((await syncIntentClusterSignals(syncOptions)).status, 'no_change');

  report.contractA = {
    columns: GSC_QUERIES_HEADERS.length,
    initialRowsEmitted: extract1.gscQueries.rowsEmitted,
    noChangeStatus: extractNoChange.pipelineTrigger.status,
    failClosedStatus: extractFail500.gscQueries.status,
    priorCsvPreservedOn500: true,
  };
  report.contractB = {
    pipelineId: registeredPipe.id,
    buildId: triggeredIntent.buildId,
    buildStatus: triggeredIntent.buildStatus,
    quarantinedCount: qItems.length,
    confirmedClustersSeeded: 84,
    totalClustersFinal: allClustersFinal.length,
    gscProvisionalCreated: 2,
    crmProvisionalCreated: 1,
    geoOnlyClusterUpdated: true,
    geoOnlyGapClearedAfterRecovery: true,
    clusterTspSeriesIngested: extract1.clusterTspIngest.seriesSucceeded,
    confirmedFieldAuthorityIntact: true,
    zeroPiiAndConfidentialLeakage: true,
    registeredLineAndCompositePeerRedacted: true,
  };

  console.log(JSON.stringify({ status: 'PASSED', ...report }, null, 2));
} finally {
  if (typeof indexingTimer !== 'undefined') clearInterval(indexingTimer);
  if (server) await new Promise(r => server.close(r));
  if (db) await db.close();
  await rm(fixture, { recursive: true, force: true });
}
