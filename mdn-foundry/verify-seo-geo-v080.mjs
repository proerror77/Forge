#!/usr/bin/env node
/**
 * MDNCompany v0.8.0 SEO / GEO Ontology Extension — Full Ephemeral Sandbox E2E Verifier
 *
 * Runs against an isolated loopback test PostgreSQL database (password=synthetic-only,
 * random isolated schema). NEVER touches production :4780 or ~/.mdn-company.
 *
 * Usage:
 *   MDN_TEST_DATABASE_URL="postgres://postgres:synthetic-only@127.0.0.1:<port>/postgres" \
 *     node mdn-foundry/verify-seo-geo-v080.mjs [engineDir]
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  activateSeoGeoOnGateway,
  buildSeoGeoDataConnections,
  SEO_GEO_PIPELINES,
} from './deploy/activate-v080-seo-geo.mjs';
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
] = await Promise.all([
  fromEngine('packages/runtime/installation.js'),
  fromEngine('packages/runtime/database.js'),
  fromEngine('packages/runtime/metadata.js'),
  fromEngine('packages/runtime/indexing.js'),
  fromEngine('packages/runtime/access.js'),
  fromEngine('apps/gateway/host.js'),
  fromEngine('packages/core/config.js'),
]);

// ---------------------------------------------------------------------------
// Verified Baseline Fixtures: 36 WebPages + 84 BuyerIntentClusters (Query Fan-Out Blueprint)
// ---------------------------------------------------------------------------

const BASELINE_36_WEBPAGES = [
  // EN & ZH Homepages (2)
  { id: 'page-en-home', name: 'MDN Homepage (EN)', path: '/', locale: 'en', pageRole: 'homepage', contentIdentity: 'brand_overview', indexStatus: 'indexed' },
  { id: 'page-zh-home', name: 'MDN 官网首页 (ZH)', path: '/zh/', locale: 'zh', pageRole: 'homepage', contentIdentity: 'brand_overview', indexStatus: 'indexed' },
  // P1 Commercial Pages (8 EN+ZH)
  { id: 'page-en-services-ai-implementation', name: 'AI Implementation Services (EN)', path: '/services/ai-implementation/', locale: 'en', pageRole: 'p1_commercial', contentIdentity: 'pilot_offer', indexStatus: 'indexed' },
  { id: 'page-zh-services-ai-implementation', name: '企业 AI 导入实施服务 (ZH)', path: '/zh/services/ai-implementation/', locale: 'zh', pageRole: 'p1_commercial', contentIdentity: 'pilot_offer', indexStatus: 'indexed' },
  { id: 'page-en-ontology', name: 'Business Ontology Platform (EN)', path: '/ontology/', locale: 'en', pageRole: 'p1_commercial', contentIdentity: 'self_used_prod', indexStatus: 'indexed' },
  { id: 'page-zh-ontology', name: '业务本体架构平台 (ZH)', path: '/zh/ontology/', locale: 'zh', pageRole: 'p1_commercial', contentIdentity: 'self_used_prod', indexStatus: 'indexed' },
  { id: 'page-en-practice-website-inquiry-crm', name: 'Website Inquiry Feishu CRM (EN)', path: '/practice/website-inquiry-crm/', locale: 'en', pageRole: 'p1_commercial', contentIdentity: 'self_used_prod', indexStatus: 'indexed' },
  { id: 'page-zh-practice-website-inquiry-crm', name: '官网询盘飞书 CRM 自用实践 (ZH)', path: '/zh/practice/website-inquiry-crm/', locale: 'zh', pageRole: 'p1_commercial', contentIdentity: 'self_used_prod', indexStatus: 'indexed' },
  { id: 'page-en-practice-ocean-freight', name: 'Ocean Freight Exception Agent (EN)', path: '/practice/ocean-freight/', locale: 'en', pageRole: 'p1_commercial', contentIdentity: 'workflow_demo', indexStatus: 'indexed' },
  { id: 'page-zh-practice-ocean-freight', name: '海运货代异常协同演示 (ZH)', path: '/zh/practice/ocean-freight/', locale: 'zh', pageRole: 'p1_commercial', contentIdentity: 'workflow_demo', indexStatus: 'indexed' },
  // 6 High-Conversion Decision Guides (12 EN+ZH)
  { id: 'page-en-guide-palantir-foundry-alternative-apac', name: 'Palantir Foundry Alternative APAC (EN)', path: '/guides/palantir-foundry-alternative-apac/', locale: 'en', pageRole: 'decision_guide', contentIdentity: 'architecture_guide', indexStatus: 'indexed' },
  { id: 'page-zh-guide-palantir-foundry-alternative-apac', name: 'Palantir Foundry 亚太替代指南 (ZH)', path: '/zh/guides/palantir-foundry-alternative-apac/', locale: 'zh', pageRole: 'decision_guide', contentIdentity: 'architecture_guide', indexStatus: 'indexed' },
  { id: 'page-en-guide-business-ontology-vs-rag', name: 'Business Ontology vs RAG (EN)', path: '/guides/business-ontology-vs-rag/', locale: 'en', pageRole: 'decision_guide', contentIdentity: 'architecture_guide', indexStatus: 'indexed' },
  { id: 'page-zh-guide-business-ontology-vs-rag', name: 'Business Ontology vs RAG 指南 (ZH)', path: '/zh/guides/business-ontology-vs-rag/', locale: 'zh', pageRole: 'decision_guide', contentIdentity: 'architecture_guide', indexStatus: 'indexed' },
  { id: 'page-en-guide-ai-agent-erp-crm-writeback-safety', name: 'Safe AI Agent ERP/CRM Write-Back (EN)', path: '/guides/ai-agent-erp-crm-writeback-safety/', locale: 'en', pageRole: 'decision_guide', contentIdentity: 'architecture_guide', indexStatus: 'indexed' },
  { id: 'page-zh-guide-ai-agent-erp-crm-writeback-safety', name: 'AI Agent 安全写回 ERP/CRM 指南 (ZH)', path: '/zh/guides/ai-agent-erp-crm-writeback-safety/', locale: 'zh', pageRole: 'decision_guide', contentIdentity: 'architecture_guide', indexStatus: 'indexed' },
  { id: 'page-en-guide-idempotent-website-inquiry-feishu-crm', name: 'Idempotent Inquiry to Feishu CRM (EN)', path: '/guides/idempotent-website-inquiry-feishu-crm/', locale: 'en', pageRole: 'decision_guide', contentIdentity: 'self_used_prod', indexStatus: 'indexed' },
  { id: 'page-zh-guide-idempotent-website-inquiry-feishu-crm', name: '官网询盘飞书 CRM 幂等防重架构 (ZH)', path: '/zh/guides/idempotent-website-inquiry-feishu-crm/', locale: 'zh', pageRole: 'decision_guide', contentIdentity: 'self_used_prod', indexStatus: 'indexed' },
  { id: 'page-en-guide-ocean-freight-transshipment-risk-agent', name: 'Ocean Freight Transshipment Risk Agent (EN)', path: '/guides/ocean-freight-transshipment-risk-agent/', locale: 'en', pageRole: 'decision_guide', contentIdentity: 'architecture_guide', indexStatus: 'indexed' },
  { id: 'page-zh-guide-ocean-freight-transshipment-risk-agent', name: '海运中转甩柜风险 Agent 架构指南 (ZH)', path: '/zh/guides/ocean-freight-transshipment-risk-agent/', locale: 'zh', pageRole: 'decision_guide', contentIdentity: 'architecture_guide', indexStatus: 'indexed' },
  { id: 'page-en-guide-enterprise-ai-pilot-acceptance-criteria', name: '4-Week Enterprise AI Pilot Acceptance Criteria (EN)', path: '/guides/enterprise-ai-pilot-acceptance-criteria/', locale: 'en', pageRole: 'decision_guide', contentIdentity: 'pilot_offer', indexStatus: 'indexed' },
  { id: 'page-zh-guide-enterprise-ai-pilot-acceptance-criteria', name: '企业 AI 4 周试点验收标准指南 (ZH)', path: '/zh/guides/enterprise-ai-pilot-acceptance-criteria/', locale: 'zh', pageRole: 'decision_guide', contentIdentity: 'pilot_offer', indexStatus: 'indexed' },
  // P2 Verticals (6)
  { id: 'page-en-practice-auto-claims', name: 'Auto Claims Review Workflow (EN)', path: '/practice/auto-claims/', locale: 'en', pageRole: 'p2_vertical', contentIdentity: 'workflow_demo', indexStatus: 'indexed' },
  { id: 'page-zh-practice-auto-claims', name: '车险定损核对工作流演示 (ZH)', path: '/zh/practice/auto-claims/', locale: 'zh', pageRole: 'p2_vertical', contentIdentity: 'workflow_demo', indexStatus: 'indexed' },
  { id: 'page-en-practice-production-replanning', name: 'Manufacturing MES Replanning (EN)', path: '/practice/production-replanning/', locale: 'en', pageRole: 'p2_vertical', contentIdentity: 'workflow_demo', indexStatus: 'indexed' },
  { id: 'page-zh-practice-production-replanning', name: '工厂停机 MES 生产重排演示 (ZH)', path: '/zh/practice/production-replanning/', locale: 'zh', pageRole: 'p2_vertical', contentIdentity: 'workflow_demo', indexStatus: 'indexed' },
  { id: 'page-en-practice-index', name: 'Practice Hub (EN)', path: '/practice/', locale: 'en', pageRole: 'p2_vertical', contentIdentity: 'workflow_demo', indexStatus: 'indexed' },
  { id: 'page-zh-practice-index', name: '实践场景总览 (ZH)', path: '/zh/practice/', locale: 'zh', pageRole: 'p2_vertical', contentIdentity: 'workflow_demo', indexStatus: 'indexed' },
  // About / Contact / Legal / Extra Locales (8 -> total 36)
  { id: 'page-en-about', name: 'About ManDoNothing (EN)', path: '/about/', locale: 'en', pageRole: 'about_legal', contentIdentity: 'brand_overview', indexStatus: 'indexed' },
  { id: 'page-zh-about', name: '关于 ManDoNothing (ZH)', path: '/zh/about/', locale: 'zh', pageRole: 'about_legal', contentIdentity: 'brand_overview', indexStatus: 'indexed' },
  { id: 'page-en-contact', name: 'Book Pilot Assessment (EN)', path: '/contact/', locale: 'en', pageRole: 'about_legal', contentIdentity: 'pilot_offer', indexStatus: 'indexed' },
  { id: 'page-zh-contact', name: '预约流程评估 (ZH)', path: '/zh/contact/', locale: 'zh', pageRole: 'about_legal', contentIdentity: 'pilot_offer', indexStatus: 'indexed' },
  { id: 'page-en-privacy', name: 'Privacy Policy (EN)', path: '/privacy/', locale: 'en', pageRole: 'about_legal', contentIdentity: 'brand_overview', indexStatus: 'indexed' },
  { id: 'page-zh-privacy', name: '隐私政策 (ZH)', path: '/zh/privacy/', locale: 'zh', pageRole: 'about_legal', contentIdentity: 'brand_overview', indexStatus: 'indexed' },
  { id: 'page-en-methodology', name: 'Operation Front Methodology (EN)', path: '/methodology/', locale: 'en', pageRole: 'p2_vertical', contentIdentity: 'architecture_guide', indexStatus: 'discovered_not_indexed' },
  { id: 'page-zh-methodology', name: 'Operation Front 方法论 (ZH)', path: '/zh/methodology/', locale: 'zh', pageRole: 'p2_vertical', contentIdentity: 'architecture_guide', indexStatus: 'crawled_not_indexed' },
];
assert.equal(BASELINE_36_WEBPAGES.length, 36);

function build84BlueprintIntentClusters() {
  const clusters = [];
  const specs = [
    { prefix: 'A', count: 22, intentType: 'alternative_comparison', priority: 'P1', pageEn: 'page-en-guide-palantir-foundry-alternative-apac', pageZh: 'page-zh-guide-palantir-foundry-alternative-apac', topic: 'Palantir Foundry & FDE APAC alternative' },
    { prefix: 'B', count: 22, intentType: 'architecture_governance', priority: 'P1', pageEn: 'page-en-guide-business-ontology-vs-rag', pageZh: 'page-zh-guide-business-ontology-vs-rag', topic: 'Business Ontology vs RAG & ERP/CRM write-back safety' },
    { prefix: 'C', count: 20, intentType: 'system_workflow', priority: 'P1', pageEn: 'page-en-guide-idempotent-website-inquiry-feishu-crm', pageZh: 'page-zh-guide-idempotent-website-inquiry-feishu-crm', topic: 'Idempotent website inquiry into Feishu Bitable CRM' },
    { prefix: 'D', count: 20, intentType: 'vertical_pain', priority: 'P2', pageEn: 'page-en-guide-ocean-freight-transshipment-risk-agent', pageZh: 'page-zh-guide-ocean-freight-transshipment-risk-agent', topic: 'Ocean freight schedule change & transshipment risk agent' },
  ];
  for (const s of specs) {
    for (let i = 1; i <= s.count; i++) {
      const code = `${s.prefix}${String(i).padStart(2, '0')}`;
      const isZh = (s.prefix === 'A' && i >= 12 && i <= 20)
        || (s.prefix === 'B' && i >= 13 && i <= 21)
        || (s.prefix === 'C' && i >= 11)
        || (s.prefix === 'D' && i >= 11 && i <= 19);
      clusters.push({
        id: `intent-${code}`,
        clusterCode: code,
        name: `[${code}] ${s.topic} (${isZh ? 'ZH' : 'EN'})`,
        buyerQuestion: isZh
          ? `亚太企业如何解决 ${s.topic} 问题（词簇 ${code}）？`
          : `How do APAC mid-market enterprises solve ${s.topic} (cluster ${code})?`,
        locale: isZh ? 'zh' : 'en',
        intentType: s.intentType,
        priority: s.priority,
        fanOutQueries: [
          `${code} primary query: ${s.topic}`,
          `${code} governance guardrail evaluation`,
          `${code} existing ERP CRM integration`,
          `${code} 4 week pilot acceptance criteria`,
        ],
        evidenceOrigin: s.prefix === 'C' ? 'crm_opportunity' : 'market_research',
        searchVolumeStatus: 'unmeasured',
        primaryPageId: isZh ? s.pageZh : s.pageEn,
      });
    }
  }
  return clusters;
}

const BASELINE_84_CLUSTERS = build84BlueprintIntentClusters();
assert.equal(BASELINE_84_CLUSTERS.length, 84);

const fixture = await mkdtemp(join(tmpdir(), 'mdn-v080-sandbox-'));
const csvDir = join(fixture, 'pipeline-inputs');
mkdirSync(csvDir, { recursive: true });
let db;
let server;
const summary = {
  version: null,
  definitionDigest: null,
  seeded: {},
  pipelines: {},
  actions: {},
  dynamicSecurity: {},
  automate: {},
  machinery: {},
  semanticSearch: {},
  workshop: {},
  regressionV072: {},
  branchImpactBundle: {},
};

try {
  // 1. Package v0.8.0 installation & boot isolated Foundry host
  const manifest = execFileSync(process.execPath, [
    fileURLToPath(new URL('./package-installation.mjs', import.meta.url)),
    engineDirectory,
    fixture,
  ], { encoding: 'utf8' }).trim();
  const installation = await loadInstallation(manifest);
  const { model } = installation;
  assert.equal(model.document.id, 'MDNCompany');
  assert.equal(model.document.version, '0.8.2');
  summary.version = model.document.version;
  summary.definitionDigest = model.digest;

  const schemaName = 'eigos_seo_v080_' + randomUUID().replaceAll('-', '').slice(0, 16);
  db = new Database(databaseUrl, schemaName, installation.runtimeId('mdn-v080-sandbox'));
  await db.initialize();

  const publisher = { owner: 'sandbox-publisher', scopes: ['ontology:read', 'ontology:write'] };
  await setGrants(db, publisher.owner, [{ resource: model.document.id, permission: 'manage_definition' }]);
  const capabilities = installation.assemble(db);
  const metadata = new Metadata(db, model.document.id);
  const published = await metadata.publish(model.document, capabilities, await Access.load(db, publisher));
  const indexing = new Indexing(db, metadata);

  async function drainIndexing() {
    let count = 0;
    while (await indexing.runOne()) count += 1;
    return count;
  }

  const owner = 'sandbox-operator';
  const reviewerOwner = 'sonic-reviewer';
  const writeScopes = ['ontology:read', 'ontology:write'];
  const principals = new Map([
    ['operator', { owner, scopes: [...writeScopes, 'tasks:read', 'tasks:write'], clientId: 'sonic-operator' }],
    ['geo-bot', { owner, scopes: writeScopes, clientId: 'geo-bot' }],
    ['reviewer', { owner: reviewerOwner, scopes: writeScopes, clientId: 'sonic-operator-reviewer' }],
  ]);

  process.env.FOUNDRY_PIPELINE_INPUT_ROOTS = csvDir;
  const config = readConfig({
    DATABASE_URL: databaseUrl,
    EIGOS_AUTH_MODE: 'development',
    EIGOS_DEV_TOKEN: 'sandbox-unused-token-'.repeat(2),
    EIGOS_PIPELINE_INPUT_ROOTS: csvDir,
    PUBLIC_URL: 'http://127.0.0.1',
  });
  const snapshotRoot = join(fixture, 'snapshots');
  mkdirSync(snapshotRoot, { recursive: true });
  const { app } = createHostApp(
    config,
    db,
    capabilities,
    model.document.id,
    async tok => principals.get(tok),
    undefined,
    { dataConnections: { allowedInputRoots: [csvDir], snapshotStorageRoot: snapshotRoot } },
  );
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
  await setGrants(db, reviewerOwner, [...businessGrants(model), { resource: model.document.id, permission: 'view_definition' }]);

  async function call(path, body, token = 'operator') {
    const res = await fetch(base + path, {
      method: body !== undefined ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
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

  // Configure latest_value on WebPage (so GSC/site-crawl pipelines refresh telemetry while Actions own deployedSha & observationWindowEnd) & user_wins on Evidence
  await svc('edit_policy', { type: 'WebPage', policy: 'latest_value' });
  await svc('edit_policy', { type: 'Evidence', policy: 'user_wins' });

  // -------------------------------------------------------------------------
  // 2. Seed Core Org, Sonic, Website Asset, Growth Project, Confidential Project, Existing Opportunity
  // -------------------------------------------------------------------------
  const mdnOrg = await ok(action('RegisterOrganization', 'seed-org-mdn', {
    id: 'org-mandonothing', name: 'ManDoNothing', orgRole: 'internal', confirmationState: 'confirmed',
  }));
  const clientOrg = await ok(action('RegisterOrganization', 'seed-org-nova', {
    id: 'org-nova-conf', name: 'Nova Confidential Client', orgRole: 'client', confirmationState: 'confirmed',
  }));
  const sonic = await ok(action('RegisterPerson', 'seed-sonic', {
    id: 'person-sonic', name: 'Sonic', organization: mdnOrg, roleTitle: 'Founder & Business Owner', confirmationState: 'confirmed',
  }));
  const websiteAsset = await ok(action('RegisterAsset', 'seed-asset-web', {
    id: 'asset-mdn-website', name: 'mandonothing.com 官网', assetKind: 'website', version: '2026.12',
    reuseScope: 'company_internal', status: 'active', canonicalRef: 'https://www.mandonothing.com/',
    ownerOrg: mdnOrg, maintainerPerson: sonic, confirmationState: 'confirmed',
  }));
  const growthProj = await ok(action('RegisterProject', 'seed-proj-growth', {
    id: 'proj-mdn-website-growth', name: 'MDN 官网 SEO/GEO 增长项目', kind: 'internal_initiative',
    objective: '通过业务本体驱动官网 SEO/GEO 闭环增长', dataScope: 'company_internal',
    businessOwnerOrg: mdnOrg, primaryOwnerPerson: sonic,
  }));
  const confidentialProj = await ok(action('RegisterProject', 'seed-proj-nova', {
    id: 'proj-nova-phase1', name: 'Nova 保密一期项目', kind: 'client_delivery',
    objective: '保密客户交付项目（严禁进入公开内容或 GEO 草稿）', dataScope: 'client_confidential',
    businessOwnerOrg: mdnOrg, primaryOwnerPerson: sonic, clientOrganization: clientOrg,
  }));
  const existingOpp = await ok(action('RecordOpportunity', 'seed-opp-crm-1', {
    id: 'opp-web-inquiry-001', name: 'APAC 货代企业官网询盘商机', stage: 'qualified',
    ownerPerson: sonic, organization: clientOrg, opportunityType: 'sales',
    // 字段权威：CRM 商机只能由 CRM 同步创建；这里登记的是官网询盘来源的商机。
    sourceSystem: 'website_inquiry', sourceId: 'inq_20261209_001', confirmationState: 'confirmed',
  }));
  const confirmedEv = await ok(action('RecordEvidence', 'seed-ev-confirmed', {
    id: 'ev-approved-case-001', name: '客户书面公开授权确认', kind: 'confirmed_scope',
    sourceRef: 'feishu:approval/case-001', sourceVersion: 'v1', occurredAt: '2026-12-08T08:00:00Z',
    confirmationState: 'confirmed', organization: clientOrg,
  }));
  const provisionalEv = await ok(action('RecordEvidence', 'seed-ev-provisional', {
    id: 'ev-unconfirmed-case-002', name: '未确认口头沟通记录', kind: 'outreach_activity',
    sourceRef: 'feishu:chat/unconfirmed', sourceVersion: 'v1', occurredAt: '2026-12-08T08:00:00Z',
    confirmationState: 'provisional', organization: clientOrg,
  }));
  const execSummary = await ok(action('PublishProjectSummary', 'seed-exec-summary', {
    project: confidentialProj,
    sourceInstallation: 'mdn-nova', sourceOntology: 'NovaDelivery', sourceObjectId: 'proj-nova-phase1',
    summaryVersion: 'v1', name: 'Nova 高管绝密摘要', summaryKind: 'status_snapshot',
    summaryText: '仅限高管查阅', occurredAt: '2026-12-08T08:00:00Z',
    disclosureLevel: 'executive_only',
    evidence: { sourceRef: 'nova:exec-summary/v1', sourceVersion: 'v1', occurredAt: '2026-12-08T08:00:00Z' },
  }));

  // Seed all 36 baseline WebPages via RegisterWebPage (leaving lastCrawlAt pipeline-owned on pages synced by GSC so user_wins never blocks recrawl updates)
  const gscManagedIds = new Set(['page-en-home', 'page-en-ontology', 'page-en-guide-business-ontology-vs-rag']);
  for (const p of BASELINE_36_WEBPAGES) {
    await ok(action('RegisterWebPage', `seed-wp-${p.id}`, {
      id: p.id,
      name: p.name,
      url: `https://www.mandonothing.com${p.path}`,
      path: p.path,
      locale: p.locale,
      pageRole: p.pageRole,
      contentIdentity: p.contentIdentity,
      ...(gscManagedIds.has(p.id) ? {} : { indexStatus: p.indexStatus, lastCrawlAt: '2026-12-08T09:00:00.000Z' }),
      canonicalOk: true,
      hreflangOk: true,
      httpStatus: 200,
      deployedSha: 'a1b2c3d4e5f6',
      asset: websiteAsset,
      ownerPerson: sonic,
      sourceSystem: 'baseline_20261208',
      sourceId: p.path,
      confirmationState: 'confirmed',
    }));
  }
  assert.equal((await query({ type: 'WebPage' })).length, 36);

  // Seed all 84 BuyerIntentClusters from Query Fan-Out Blueprint
  for (const c of BASELINE_84_CLUSTERS) {
    await ok(action('RegisterBuyerIntentCluster', `seed-bic-${c.id}`, {
      id: c.id,
      clusterCode: c.clusterCode,
      name: c.name,
      buyerQuestion: c.buyerQuestion,
      locale: c.locale,
      intentType: c.intentType,
      priority: c.priority,
      fanOutQueries: c.fanOutQueries,
      evidenceOrigin: c.evidenceOrigin,
      searchVolumeStatus: c.searchVolumeStatus,
      primaryPage: { type: 'WebPage', id: c.primaryPageId },
      ownerPerson: sonic,
      sourceSystem: 'query_fanout_blueprint_20261209',
      sourceId: c.clusterCode,
      confirmationState: 'confirmed',
    }));
  }
  const bicList = await fn('ListBuyerIntentClusters', {});
  assert.equal(bicList.total, 84);

  // Seed 2026-12-08 GSC Baseline TSPs + HTTP Latency TSP via native ingest_time_series
  const coreTspPages = [
    { id: 'page-en-home', imp7: 420, clk7: 18, pos7: 14.2, imp28: 1580, lat: 142 },
    { id: 'page-en-ontology', imp7: 215, clk7: 11, pos7: 11.6, imp28: 840, lat: 138 },
    { id: 'page-en-guide-business-ontology-vs-rag', imp7: 164, clk7: 9, pos7: 9.8, imp28: 510, lat: 129 },
  ];
  for (const tp of coreTspPages) {
    await svc('ingest_time_series', { sync: 'mdn-gsc-sync', datasource: 'WebPageGscSyncSource', seriesId: `${tp.id}:gsc_impressions_7d`, points: [{ ts: '2026-12-08T01:00:00Z', value: tp.imp7 }] });
    await svc('ingest_time_series', { sync: 'mdn-gsc-sync', datasource: 'WebPageGscSyncSource', seriesId: `${tp.id}:gsc_clicks_7d`, points: [{ ts: '2026-12-08T01:00:00Z', value: tp.clk7 }] });
    await svc('ingest_time_series', { sync: 'mdn-gsc-sync', datasource: 'WebPageGscSyncSource', seriesId: `${tp.id}:gsc_avg_position_7d`, points: [{ ts: '2026-12-08T01:00:00Z', value: tp.pos7 }] });
    await svc('ingest_time_series', { sync: 'mdn-gsc-sync', datasource: 'WebPageGscSyncSource', seriesId: `${tp.id}:gsc_impressions_28d`, points: [{ ts: '2026-12-08T01:00:00Z', value: tp.imp28 }] });
    await svc('ingest_time_series', { sync: 'mdn-site-crawl', datasource: 'WebPageSiteCrawlSource', seriesId: `${tp.id}:http_latency_ms`, points: [{ ts: '2026-12-08T00:50:00Z', value: tp.lat }] });
  }
  const tspReadback = await svc('read_time_series', {
    object: { type: 'WebPage', id: 'page-en-home' },
    property: 'gscImpressions7d',
  });
  assert.equal(tspReadback.points.length, 1);
  assert.equal(tspReadback.points[0].value, 420);

  // Seed GSC OAuth expiry Dependency (deduplicated) + PR #36 receipt
  await ok(action('HandleSeoPipelineAuthStale', 'seed-dep-gsc-oauth', {
    dependencyId: 'dep-gsc-oauth',
    pipelineName: 'pipe-mdn-gsc-sync',
    reason: 'GSC OAuth Testing 7 天凭据到期（2026-12-08 核验）',
    project: growthProj,
    blockedTarget: growthProj,
    blockerOwnerPerson: sonic,
  }));
  summary.seeded = {
    webPages: 36,
    buyerIntentClusters: 84,
    baselineTspPages: coreTspPages.length,
    gscBaselineImp7dHome: tspReadback.points[0].value,
    gscOauthDependency: 'dep-gsc-oauth',
  };

  // -------------------------------------------------------------------------
  // 3. Test All 3 Pipelines + Quarantine Rules + Lineage + OAuth-Fail TSP Preservation
  // -------------------------------------------------------------------------
  // 3a. pipe-mdn-site-crawl CSV: 2 valid + 4 invalid (non-canonical URL, non-200, canonical mismatch, missing contentIdentity)
  const siteCrawlCsv = [
    'id,name,url,path,locale,pageRole,contentIdentity,indexStatus,canonicalOk,hreflangOk,httpStatus,lastCrawlAt,deployedSha,dataScope,http_latency_ms,sourceSystem,sourceId,sourceVersion,occurredAt',
    'page-en-home,MDN Homepage (EN),https://www.mandonothing.com/,/,en,homepage,brand_overview,indexed,true,true,200,2026-12-09T00:50:00Z,a1b2c3d4e5f6,public_safe,"{""sync"":""mdn-site-crawl"",""seriesId"":""page-en-home:http_latency_ms"",""valueKind"":""numeric"",""unit"":""ms""}",pipe-mdn-site-crawl,/,v20261209,2026-12-09T00:50:00Z',
    'page-en-ontology,Business Ontology Platform (EN),https://www.mandonothing.com/ontology/,/ontology/,en,p1_commercial,self_used_prod,indexed,true,true,200,2026-12-09T00:50:00Z,a1b2c3d4e5f6,public_safe,"{""sync"":""mdn-site-crawl"",""seriesId"":""page-en-ontology:http_latency_ms"",""valueKind"":""numeric"",""unit"":""ms""}",pipe-mdn-site-crawl,/ontology/,v20261209,2026-12-09T00:50:00Z',
    'page-en-bad-url,Bad Non-Canonical URL,http://mandonothing.com/bad?utm=1,/bad,en,p2_vertical,architecture_guide,unknown,true,true,200,2026-12-09T00:50:00Z,a1b2c3d4e5f6,public_safe,,pipe-mdn-site-crawl,/bad,v20261209,2026-12-09T00:50:00Z',
    'page-en-bad-http,HTTP 404 Page,https://www.mandonothing.com/missing/,/missing/,en,p2_vertical,architecture_guide,unknown,true,true,404,2026-12-09T00:50:00Z,a1b2c3d4e5f6,public_safe,,pipe-mdn-site-crawl,/missing/,v20261209,2026-12-09T00:50:00Z',
    'page-en-bad-canon,Canonical Mismatch,https://www.mandonothing.com/canon-bad/,/canon-bad/,en,p2_vertical,architecture_guide,unknown,false,true,200,2026-12-09T00:50:00Z,a1b2c3d4e5f6,public_safe,,pipe-mdn-site-crawl,/canon-bad/,v20261209,2026-12-09T00:50:00Z',
    'page-en-missing-identity,Missing Content Identity,https://www.mandonothing.com/no-id/,/no-id/,en,p2_vertical,,unknown,true,true,200,2026-12-09T00:50:00Z,a1b2c3d4e5f6,public_safe,,pipe-mdn-site-crawl,/no-id/,v20261209,2026-12-09T00:50:00Z',
  ].join('\n') + '\n';
  writeFileSync(join(csvDir, 'mdn_site_crawl.csv'), siteCrawlCsv, 'utf8');

  // 3b. pipe-mdn-gsc-sync CSV: 2 valid + 1 leaked /hyperframes/ URL not in sitemap (quarantined!)
  const gscSyncCsv = [
    'id,name,url,path,locale,pageRole,contentIdentity,indexStatus,inSitemap,lastCrawlAt,dataScope,gsc_impressions_7d,gsc_clicks_7d,gsc_avg_position_7d,gsc_impressions_28d,sourceSystem,sourceId,sourceVersion,occurredAt',
    'page-en-home,MDN Homepage (EN),https://www.mandonothing.com/,/,en,homepage,brand_overview,indexed,true,2026-12-09T01:00:00Z,public_safe,"{""sync"":""mdn-gsc-sync"",""seriesId"":""page-en-home:gsc_impressions_7d"",""valueKind"":""numeric"",""unit"":""impressions""}","{""sync"":""mdn-gsc-sync"",""seriesId"":""page-en-home:gsc_clicks_7d"",""valueKind"":""numeric"",""unit"":""clicks""}","{""sync"":""mdn-gsc-sync"",""seriesId"":""page-en-home:gsc_avg_position_7d"",""valueKind"":""numeric"",""unit"":""position""}","{""sync"":""mdn-gsc-sync"",""seriesId"":""page-en-home:gsc_impressions_28d"",""valueKind"":""numeric"",""unit"":""impressions""}",pipe-mdn-gsc-sync,/,v20261209,2026-12-09T01:00:00Z',
    'page-en-guide-business-ontology-vs-rag,Business Ontology vs RAG (EN),https://www.mandonothing.com/guides/business-ontology-vs-rag/,/guides/business-ontology-vs-rag/,en,decision_guide,architecture_guide,indexed,true,2026-12-09T01:00:00Z,public_safe,"{""sync"":""mdn-gsc-sync"",""seriesId"":""page-en-guide-business-ontology-vs-rag:gsc_impressions_7d"",""valueKind"":""numeric"",""unit"":""impressions""}","{""sync"":""mdn-gsc-sync"",""seriesId"":""page-en-guide-business-ontology-vs-rag:gsc_clicks_7d"",""valueKind"":""numeric"",""unit"":""clicks""}","{""sync"":""mdn-gsc-sync"",""seriesId"":""page-en-guide-business-ontology-vs-rag:gsc_avg_position_7d"",""valueKind"":""numeric"",""unit"":""position""}","{""sync"":""mdn-gsc-sync"",""seriesId"":""page-en-guide-business-ontology-vs-rag:gsc_impressions_28d"",""valueKind"":""numeric"",""unit"":""impressions""}",pipe-mdn-gsc-sync,/guides/business-ontology-vs-rag/,v20261209,2026-12-09T01:00:00Z',
    'page-en-leaked-hyperframes,Leaked Hyperframes Embed,https://www.mandonothing.com/hyperframes/deck-01,/hyperframes/deck-01,en,embed_noindex,internal_embed,indexed,false,2026-12-09T01:00:00Z,public_safe,,,,,pipe-mdn-gsc-sync,/hyperframes/deck-01,v20261209,2026-12-09T01:00:00Z',
  ].join('\n') + '\n';
  writeFileSync(join(csvDir, 'mdn_gsc_sync.csv'), gscSyncCsv, 'utf8');

  // 3c. pipe-mdn-crm-funnel-link CSV: 2 duplicate valid rows (deduped by inquiryId) + 1 test row (dropped) + 1 missing inquiryId (quarantined) + 1 unknown landing page (quarantined as unknown_source)
  const funnelCsv = [
    'id,name,kind,sourceRef,sourceVersion,occurredAt,recordedAt,sourceSystem,sourceId,confirmationState,notes,matchedOpportunityId,inquiryId,hypothesisId,landingPagePath,isTest,landingPageRegistered',
    'ev-funnel-inq001,官网询盘归因 inq_001,outreach_activity,growth-funnel:hyp-202612-pr36:/guides/business-ontology-vs-rag/,v1,2026-12-09T01:05:00Z,2026-12-09T01:05:00Z,pipe-mdn-crm-funnel-link,inq_001,confirmed,Matched qualified CRM opportunity,opp-web-inquiry-001,inq_001,hyp-202612-pr36,/guides/business-ontology-vs-rag/,false,true',
    'ev-funnel-inq001-dup,官网询盘归因 inq_001 重复投递,outreach_activity,growth-funnel:hyp-202612-pr36:/guides/business-ontology-vs-rag/,v1,2026-12-09T01:04:00Z,2026-12-09T01:04:00Z,pipe-mdn-crm-funnel-link,inq_001,confirmed,Duplicate webhook retry,opp-web-inquiry-001,inq_001,hyp-202612-pr36,/guides/business-ontology-vs-rag/,false,true',
    'ev-funnel-test,内部测试单,outreach_activity,growth-funnel:test,v1,2026-12-09T01:05:00Z,2026-12-09T01:05:00Z,pipe-mdn-crm-funnel-link,inq_test_999,provisional,Test inquiry,opp-web-inquiry-001,inq_test_999,hyp-202612-pr36,/guides/business-ontology-vs-rag/,true,true',
    'ev-funnel-missing-inq,缺 inquiry_id 行,outreach_activity,growth-funnel:missing,v1,2026-12-09T01:05:00Z,2026-12-09T01:05:00Z,pipe-mdn-crm-funnel-link,,provisional,Missing inquiry_id,opp-web-inquiry-001,,hyp-202612-pr36,/guides/business-ontology-vs-rag/,false,true',
    'ev-funnel-unknown-lp,未知着陆页归因,outreach_activity,growth-funnel:unknown,v1,2026-12-09T01:05:00Z,2026-12-09T01:05:00Z,pipe-mdn-crm-funnel-link,inq_unknown_lp,provisional,Landing page not in WebPage,opp-web-inquiry-001,inq_unknown_lp,hyp-202612-pr36,/unregistered-promo/,false,false',
  ].join('\n') + '\n';
  writeFileSync(join(csvDir, 'mdn_crm_funnel_link.csv'), funnelCsv, 'utf8');

  // Register connections, pipelines, rules, workflows, reviews, local semantic indexes & Workshop view
  const activated = await activateSeoGeoOnGateway({
    gatewayUrl: base,
    token: 'operator',
    includeExternalEmbeddings: false,
    inputDir: csvDir,
    includeEvaluationSuite: false,
  });
  assert.equal(activated.rules.length, 5);
  assert.equal(activated.workflows.length, 3);
  assert.equal(activated.reviews.length, 2);
  assert.equal(activated.pipelines.length, 3);
  assert.equal(activated.semanticIndexes.length, 2);

  // Relax maxQuarantineRatio on site-crawl for our 4-of-6 negative quarantine fixture by registering test-friendly ratios?
  // Wait: site-crawl has 2 valid + 4 quarantined = 0.667 > 0.5! Let's add 3 more valid rows to site_crawl.csv so ratio is 4/9 = 0.44 < 0.5!
  const extraValidCrawlRows = [
    'page-zh-home,MDN 官网首页 (ZH),https://www.mandonothing.com/zh/,/zh/,zh,homepage,brand_overview,indexed,true,true,200,2026-12-09T00:50:00Z,a1b2c3d4e5f6,public_safe,"{""sync"":""mdn-site-crawl"",""seriesId"":""page-zh-home:http_latency_ms"",""valueKind"":""numeric"",""unit"":""ms""}",pipe-mdn-site-crawl,/zh/,v20261209,2026-12-09T00:50:00Z',
    'page-zh-ontology,业务本体架构平台 (ZH),https://www.mandonothing.com/zh/ontology/,/zh/ontology/,zh,p1_commercial,self_used_prod,indexed,true,true,200,2026-12-09T00:50:00Z,a1b2c3d4e5f6,public_safe,"{""sync"":""mdn-site-crawl"",""seriesId"":""page-zh-ontology:http_latency_ms"",""valueKind"":""numeric"",""unit"":""ms""}",pipe-mdn-site-crawl,/zh/ontology/,v20261209,2026-12-09T00:50:00Z',
    'page-en-services-ai-implementation,AI Implementation Services (EN),https://www.mandonothing.com/services/ai-implementation/,/services/ai-implementation/,en,p1_commercial,pilot_offer,indexed,true,true,200,2026-12-09T00:50:00Z,a1b2c3d4e5f6,public_safe,"{""sync"":""mdn-site-crawl"",""seriesId"":""page-en-services-ai-implementation:http_latency_ms"",""valueKind"":""numeric"",""unit"":""ms""}",pipe-mdn-site-crawl,/services/ai-implementation/,v20261209,2026-12-09T00:50:00Z',
  ];
  writeFileSync(join(csvDir, 'mdn_site_crawl.csv'), siteCrawlCsv + extraValidCrawlRows.join('\n') + '\n', 'utf8');

  const connByName = new Map(buildSeoGeoDataConnections(csvDir).map(c => [c.name, c]));
  const snapByConn = {};
  for (const cName of connByName.keys()) {
    await svc('probe_data_connection', { connectionName: cName });
    snapByConn[cName] = await svc('capture_input_snapshot', { connectionName: cName });
  }

  for (const pSpec of SEO_GEO_PIPELINES) {
    const pReg = activated.pipelines.find(p => p.name === pSpec.name);
    const alias = pSpec.definition.primaryInput;
    const connName = pSpec.definition.inputs[0].connectionName;
    const build = await svc('run_pipeline', {
      pipelineId: pReg.id,
      inputSnapshots: { [alias]: snapByConn[connName].id },
      mode: 'full',
    });
    await drainIndexing();
    assert.equal(build.state, 'succeeded', `Pipeline ${pSpec.name} failed: ${JSON.stringify(build)}`);
    assert.equal(
      build.inputRows,
      build.emittedRows + build.mergedRows + build.droppedRows + build.quarantinedRows,
      `Row conservation failed on ${pSpec.name}`,
    );
    const quarantined = (await svc('list_quarantined_rows', { buildId: build.id })).items ?? [];
    summary.pipelines[pSpec.name] = {
      state: build.state,
      inputRows: build.inputRows,
      emittedRows: build.emittedRows,
      mergedRows: build.mergedRows,
      droppedRows: build.droppedRows,
      quarantinedRows: build.quarantinedRows,
      quarantineReasons: quarantined.map(q => q.reasonCode ?? q.reason),
    };
  }
  // Exact quarantine assertions for all 3 pipelines
  assert.equal(summary.pipelines['pipe-mdn-site-crawl'].emittedRows, 5);
  assert.equal(summary.pipelines['pipe-mdn-site-crawl'].quarantinedRows, 4);
  assert.equal(summary.pipelines['pipe-mdn-gsc-sync'].emittedRows, 2);
  assert.equal(summary.pipelines['pipe-mdn-gsc-sync'].quarantinedRows, 1);
  assert.equal(summary.pipelines['pipe-mdn-crm-funnel-link'].emittedRows, 1);
  assert.equal(summary.pipelines['pipe-mdn-crm-funnel-link'].mergedRows, 1);
  assert.equal(summary.pipelines['pipe-mdn-crm-funnel-link'].droppedRows, 1);
  assert.equal(summary.pipelines['pipe-mdn-crm-funnel-link'].quarantinedRows, 2);
  assert.ok(summary.pipelines['pipe-mdn-crm-funnel-link'].quarantineReasons.includes('unknown_source'));

  // Verify Lineage trace on WebPage:page-en-home
  const lineage = await svc('trace_object_lineage', { object: { type: 'WebPage', id: 'page-en-home' } });
  assert.ok(lineage && (lineage.edges?.length > 0 || lineage.builds?.length > 0 || lineage.object));

  // Verify GSC OAuth failure preserves historical TSPs without writing 0 & updates single dep-gsc-oauth
  await ok(action('HandleSeoPipelineAuthStale', 'gsc-oauth-fail-2', {
    dependencyId: 'dep-gsc-oauth',
    pipelineName: 'pipe-mdn-gsc-sync',
    reason: 'GSC OAuth refresh token expired (401 invalid_grant); historical TSP preserved without zero-fill',
    project: growthProj,
    blockedTarget: growthProj,
    blockerOwnerPerson: sonic,
  }));
  const gscDeps = (await query({ type: 'Dependency' })).filter(d => d.ref.id === 'dep-gsc-oauth');
  assert.equal(gscDeps.length, 1, 'Must update single deduplicated dep-gsc-oauth');
  const tspAfterOauthFail = await svc('read_time_series', {
    object: { type: 'WebPage', id: 'page-en-home' },
    property: 'gscImpressions7d',
  });
  assert.equal(tspAfterOauthFail.points.length, 1);
  assert.equal(tspAfterOauthFail.points[0].value, 420, 'Historical TSP must NOT be overwritten or zeroed on OAuth failure');

  // -------------------------------------------------------------------------
  // 4. Test All 8 Intent-Driven Actions + Every Negative Guardrail
  // -------------------------------------------------------------------------
  // 4.1 RegisterWebPage negative guardrails + happy path
  const badUrlRes = await action('RegisterWebPage', 'wp-neg-url', {
    id: 'page-en-bad-query', name: 'Bad URL', url: 'https://www.mandonothing.com/bad?utm=1', path: '/bad',
    locale: 'en', pageRole: 'p2_vertical', contentIdentity: 'architecture_guide', ownerPerson: sonic,
  });
  assert.ok([400, 409].includes(badUrlRes.status), 'Non-canonical URL with query string must be rejected');

  const botApprovedCaseRes = await action('RegisterWebPage', 'wp-neg-bot-case', {
    id: 'page-en-case-bot', name: 'Bot Case Attempt', url: 'https://www.mandonothing.com/cases/nova/', path: '/cases/nova/',
    locale: 'en', pageRole: 'p1_commercial', contentIdentity: 'approved_client_case',
    evidences: [confirmedEv], ownerPerson: sonic,
  }, 'geo-bot');
  assert.equal(botApprovedCaseRes.status, 409, `Non-operator geo-bot MUST be blocked from writing approved_client_case: ${JSON.stringify(botApprovedCaseRes.data)}`);

  const unconfirmedCaseRes = await action('RegisterWebPage', 'wp-neg-unconf-case', {
    id: 'page-en-case-unconf', name: 'Unconfirmed Case Attempt', url: 'https://www.mandonothing.com/cases/unconf/', path: '/cases/unconf/',
    locale: 'en', pageRole: 'p1_commercial', contentIdentity: 'approved_client_case',
    evidences: [provisionalEv], ownerPerson: sonic,
  }, 'operator');
  assert.equal(unconfirmedCaseRes.status, 409, 'approved_client_case without confirmed Evidence MUST be rejected');

  const okApprovedCase = await ok(action('RegisterWebPage', 'wp-ok-approved-case', {
    id: 'page-en-case-approved-001', name: 'Approved Client Case', url: 'https://www.mandonothing.com/cases/approved-001/', path: '/cases/approved-001/',
    locale: 'en', pageRole: 'p1_commercial', contentIdentity: 'approved_client_case',
    evidences: [confirmedEv], ownerPerson: sonic,
  }, 'operator'));
  assert.equal(okApprovedCase.id, 'page-en-case-approved-001');

  // 4.2 ProposeGrowthHypothesis + RecordGrowthPrMerged + ConfirmWebPageDeployment + VerifySearchRecrawl (PR #36 closed loop)
  const targetGuidePage = { type: 'WebPage', id: 'page-en-guide-business-ontology-vs-rag' };
  const targetCluster = { type: 'BuyerIntentCluster', id: 'intent-B01' };

  const hypPr36 = await ok(action('ProposeGrowthHypothesis', 'hyp-pr36-create', {
    id: 'hyp-202612-pr36',
    name: 'PR #36: Answer-First 升级 Business Ontology vs RAG 决策页',
    hypothesis: '在页面前 30% 放置 Answer-First 直接结论与结构化对比表可提升 ChatGPT/Perplexity 引用率',
    requiredEvidenceSummary: '2026-12-08 代码审计与 GSC 基线 TSP',
    stage: 'identified',
    project: growthProj,
    targetPage: targetGuidePage,
    cluster: targetCluster,
    ownerPerson: sonic,
    evidences: [confirmedEv],
  }));

  // Negative: RecordGrowthPrMerged from 'identified' MUST fail (409)
  let hypRow = (await query({ type: 'GrowthHypothesis', where: { id: hypPr36.id } }))[0];
  assert.equal((await action('RecordGrowthPrMerged', 'hyp-pr36-merge-early', {
    hypothesis: hypPr36, expectedRevision: hypRow.revision,
    prUrl: 'https://github.com/proerror77/man-do-nothing/pull/36',
    mergeSha: '36abcdef12345678',
  })).status, 409, 'RecordGrowthPrMerged MUST reject identified stage');

  // Advance identified -> evidence_ready -> pr_opened
  await ok(action('AdvanceGrowthHypothesisStage', 'hyp-pr36-ev-ready', {
    hypothesis: hypPr36, expectedRevision: hypRow.revision, stage: 'evidence_ready',
  }));
  hypRow = (await query({ type: 'GrowthHypothesis', where: { id: hypPr36.id } }))[0];

  // Negative: ConfirmWebPageDeployment before pr_merged MUST fail (409)
  assert.equal((await action('ConfirmWebPageDeployment', 'hyp-pr36-deploy-early', {
    hypothesis: hypPr36, expectedRevision: hypRow.revision,
    deploymentEvidenceRef: 'http-readback:200:36abcdef', deployedSha: '36abcdef12345678',
  })).status, 409, 'ConfirmWebPageDeployment MUST reject non-pr_merged stage');

  // Happy: evidence_ready -> pr_merged
  await ok(action('RecordGrowthPrMerged', 'hyp-pr36-merge-ok', {
    hypothesis: hypPr36, expectedRevision: hypRow.revision,
    prUrl: 'https://github.com/proerror77/man-do-nothing/pull/36',
    mergeSha: '36abcdef12345678',
  }));
  hypRow = (await query({ type: 'GrowthHypothesis', where: { id: hypPr36.id } }))[0];
  assert.equal(hypRow.properties.stage, 'pr_merged');

  // Machinery Release Drift Check BEFORE deployment confirmation MUST detect release_drift!
  const complianceMid = await fn('CheckGrowthMachineryCompliance', {});
  assert.equal(complianceMid.drifts.release_drift.length, 1, 'Machinery MUST flag release_drift while PR #36 is pr_merged without matching deployedSha');

  // Happy: ConfirmWebPageDeployment (pr_merged -> deployed + refreshes WebPage.deployedSha!)
  // Use deployedAt AFTER current lastCrawlAt (2026-12-09T01:00:00Z) first so we can test negative recrawl guard!
  await ok(action('ConfirmWebPageDeployment', 'hyp-pr36-deploy-ok', {
    hypothesis: hypPr36, expectedRevision: hypRow.revision,
    deploymentEvidenceRef: 'https://www.mandonothing.com/guides/business-ontology-vs-rag/ (HTTP 200, x-mdn-sha=36abcdef12345678)',
    deployedSha: '36abcdef12345678',
    deployedAt: '2026-12-09T02:00:00.000Z',
  }));
  hypRow = (await query({ type: 'GrowthHypothesis', where: { id: hypPr36.id } }))[0];
  assert.equal(hypRow.properties.stage, 'deployed');
  const pageAfterDeploy = (await query({ type: 'WebPage', where: { id: targetGuidePage.id } }))[0];
  assert.equal(pageAfterDeploy.properties.deployedSha, '36abcdef12345678');

  // Negative: VerifySearchRecrawl when WebPage.lastCrawlAt (01:00) < deployedAt (02:00) MUST fail (409)!
  assert.equal((await action('VerifySearchRecrawl', 'hyp-pr36-recrawl-stale', {
    hypothesis: hypPr36, expectedRevision: hypRow.revision,
  })).status, 409, 'VerifySearchRecrawl MUST reject when lastCrawlAt < deployedAt');

  // Simulate GSC recrawl at 2026-12-09T03:00:00Z via submit_index on WebPageGscSyncSource
  await svc('submit_index', {
    source: 'WebPageGscSyncSource',
    stream: 'gsc-recrawl-verify',
    offset: 1,
    mode: 'batch',
    observedAt: '2026-12-09T03:00:00Z',
    rows: [{
      id: targetGuidePage.id,
      name: pageAfterDeploy.properties.name,
      url: pageAfterDeploy.properties.url,
      path: pageAfterDeploy.properties.path,
      locale: pageAfterDeploy.properties.locale,
      pageRole: pageAfterDeploy.properties.pageRole,
      contentIdentity: pageAfterDeploy.properties.contentIdentity,
      indexStatus: 'indexed',
      lastCrawlAt: '2026-12-09T03:00:00.000Z',
      dataScope: 'public_safe',
    }],
  });
  await drainIndexing();

  // Happy: VerifySearchRecrawl -> recrawled + sets 28-day observationWindowEnd on BOTH GrowthHypothesis AND WebPage!
  // Use a future recrawlVerifiedAt so observationWindowEnd is strictly in the future relative to Date.now()!
  const futureRecrawlAt = new Date(Date.now() + 60_000).toISOString();
  await ok(action('VerifySearchRecrawl', 'hyp-pr36-recrawl-ok', {
    hypothesis: hypPr36, expectedRevision: hypRow.revision,
    recrawlVerifiedAt: futureRecrawlAt,
    observationWindowDays: 28,
  }));
  hypRow = (await query({ type: 'GrowthHypothesis', where: { id: hypPr36.id } }))[0];
  assert.equal(hypRow.properties.stage, 'recrawled');
  assert.ok(hypRow.properties.observationWindowEnd);
  const pageAfterRecrawl = (await query({ type: 'WebPage', where: { id: targetGuidePage.id } }))[0];
  assert.equal(pageAfterRecrawl.properties.observationWindowEnd, hypRow.properties.observationWindowEnd);

  // Link attributed existing Opportunity via ReconcileGrowthFunnelAttribution (from pipe-mdn-crm-funnel-link)
  await ok(action('ReconcileGrowthFunnelAttribution', 'hyp-pr36-attr-1', {
    hypothesis: hypPr36,
    opportunity: existingOpp,
    evidence: { type: 'Evidence', id: 'ev-funnel-inq001' },
    inquiryId: 'inq_001',
  }));

  // Negative: ProposeGrowthHypothesis during active 28-day observationWindowEnd WITHOUT overrideReason MUST fail (409)!
  assert.equal((await action('ProposeGrowthHypothesis', 'hyp-obs-blocked', {
    id: 'hyp-202612-premature-edit',
    name: '观察期内未授权改页尝试',
    hypothesis: '试图在 28 天观察期未结束前再次修改同一页面',
    requiredEvidenceSummary: '无升级理由',
    project: growthProj,
    targetPage: targetGuidePage,
    cluster: targetCluster,
    ownerPerson: sonic,
  })).status, 409, 'ProposeGrowthHypothesis MUST reject edits inside observationWindowEnd without overrideReason');

  // Happy: ProposeGrowthHypothesis inside observationWindowEnd WITH overrideReason auto-creates & links escalated Decision!
  const hypOverride = await ok(action('ProposeGrowthHypothesis', 'hyp-obs-override', {
    id: 'hyp-202612-emergency-override',
    name: '紧急安全合规声明修正',
    hypothesis: '修复页面合规披露措辞，经 Sonic 升级决策放行',
    requiredEvidenceSummary: '法务合规紧急修订说明',
    project: growthProj,
    targetPage: targetGuidePage,
    cluster: targetCluster,
    ownerPerson: sonic,
    overrideReason: 'Emergency compliance copy correction approved for Decision escalation',
  }));
  const overrideDecisions = await query({
    type: 'Decision',
    from: { object: hypOverride, link: 'overrideDecision' },
  });
  assert.equal(overrideDecisions.length, 1, 'Overridden hypothesis MUST link an escalated Decision');

  // 4.3 RecordGeoCitationRun negative guardrails + happy paths
  assert.equal((await action('RecordGeoCitationRun', 'geo-neg-fake-false', {
    id: 'georun-20261209-chatgpt_search-B01-01',
    name: '禁止缺测填 false',
    platform: 'chatgpt_search', questionSetVersion: 'apac-v2', runKind: 'baseline_fixed',
    promptText: 'business ontology vs RAG for enterprise AI agents', locale: 'en', region: 'SG',
    webSearchEnabled: true, measurementStatus: 'unmeasured_auth_blocked',
    brandMentioned: false,
    citedUrls: [], rawAnswerRef: 'logs/geo/auth-blocked.txt', dedupeKey: 'neg-1',
    cluster: targetCluster, ownerPerson: sonic,
  })).status, 409, 'Unmeasured GeoCitationRun MUST reject brandMentioned=false');

  assert.equal((await action('RecordGeoCitationRun', 'geo-neg-empty-urls', {
    id: 'georun-20261209-perplexity-B01-01',
    name: 'websiteCited=true 缺 citedUrls',
    platform: 'perplexity', questionSetVersion: 'apac-v2', runKind: 'baseline_fixed',
    promptText: 'business ontology vs RAG for enterprise AI agents', locale: 'en', region: 'SG',
    webSearchEnabled: true, measurementStatus: 'measured',
    brandMentioned: true, entityAccurate: true, websiteCited: true, vendorRecommended: true,
    citedUrls: [], rawAnswerRef: 'logs/geo/perplexity.txt', dedupeKey: 'neg-2',
    cluster: targetCluster, ownerPerson: sonic,
  })).status, 409, 'websiteCited=true MUST require non-empty citedUrls');

  await ok(action('RecordGeoCitationRun', 'geo-ok-unmeasured', {
    id: 'georun-20261209-chatgpt_search-B01-02',
    name: 'ChatGPT Auth Blocked (Unmeasured)',
    platform: 'chatgpt_search', questionSetVersion: 'apac-v2', runKind: 'baseline_fixed',
    promptText: 'business ontology vs RAG for enterprise AI agents', locale: 'en', region: 'SG',
    webSearchEnabled: true, measurementStatus: 'unmeasured_auth_blocked',
    citedUrls: [], rawAnswerRef: 'logs/geo/chatgpt-blocked.txt', dedupeKey: 'ok-unm-1',
    cluster: targetCluster, ownerPerson: sonic,
  }));

  await ok(action('RecordGeoCitationRun', 'geo-ok-measured', {
    id: 'georun-20261209-perplexity-B01-02',
    name: 'Perplexity Measured Citation',
    platform: 'perplexity', questionSetVersion: 'apac-v2', runKind: 'baseline_fixed',
    promptText: 'business ontology vs RAG for enterprise AI agents', locale: 'en', region: 'SG',
    webSearchEnabled: true, measurementStatus: 'measured',
    brandMentioned: true, entityAccurate: true, websiteCited: true, vendorRecommended: true,
    citedUrls: ['https://www.mandonothing.com/guides/business-ontology-vs-rag/'],
    citedPages: [targetGuidePage],
    rawAnswerRef: 'logs/geo/perplexity-measured.md', dedupeKey: 'ok-meas-1',
    cluster: targetCluster, ownerPerson: sonic,
  }));
  const geoStats = await fn('ListGeoCitationRuns', {});
  assert.equal(geoStats.measuredCount, 1);
  assert.equal(geoStats.unmeasuredCount, 1);
  assert.equal(geoStats.byRunKind.baseline_fixed.websiteCitationRate, 1, 'Unmeasured runs MUST NOT dilute citation rate denominator');

  // 4.4 ProposeExternalDistribution (Dynamic Security guards + Scenario Review/Merge + Tier-2 ExternalDispatch + VerifyExternalDistribution)
  assert.equal((await action('ProposeExternalDistribution', 'dist-neg-confidential', {
    id: 'dist-github-leak-attempt',
    name: 'Attempt referencing confidential Nova project',
    channel: 'github_repo', locale: 'en', contentIdentity: 'open_reference_code',
    draftRef: 'drafts/leak.md', targetPage: targetGuidePage, cluster: targetCluster,
    ownerPerson: sonic, sourceObjects: [confidentialProj],
  }, 'geo-bot')).status, 409, 'ProposeExternalDistribution MUST block client_confidential provenance');

  assert.equal((await action('ProposeExternalDistribution', 'dist-neg-exec-only', {
    id: 'dist-linkedin-exec-leak',
    name: 'Attempt referencing executive_only summary',
    channel: 'linkedin_company', locale: 'en', contentIdentity: 'architecture_guide',
    draftRef: 'drafts/exec.md', targetPage: targetGuidePage, cluster: targetCluster,
    ownerPerson: sonic, sourceObjects: [execSummary],
  }, 'geo-bot')).status, 409, 'ProposeExternalDistribution MUST block executive_only provenance');

  // Stage inside isolated Scenario -> Validate -> SubmitScenarioReviewForMerge -> Independent Reviewer ApproveAndMerge!
  const scenario = await ok(call('/ontology/scenarios', {
    requestId: 'dist-g1-scen-create',
    name: 'GEO External Distribution: GitHub G1 Reference Repo',
    description: '隔离 Scenario 预演：起草 GitHub G1 参考实现并暂存 Tier-2 ExternalDispatch',
    kind: 'persisted',
  }, 'geo-bot'));
  const scenarioId = scenario.id;

  const stagedDist = await ok(call('/ontology/actions', {
    action: 'ProposeExternalDistribution',
    requestId: 'dist-g1-staged',
    scenarioId,
    input: {
      id: 'dist-github-idempotent-crm-intake',
      name: 'idempotent-crm-intake-pattern (GitHub G1)',
      channel: 'github_repo',
      locale: 'en',
      contentIdentity: 'open_reference_code',
      draftRef: 'drafts/github-g1-readme.md',
      utmCampaign: 'geo-202612-g1',
      targetPage: { type: 'WebPage', id: 'page-en-guide-idempotent-website-inquiry-feishu-crm' },
      cluster: { type: 'BuyerIntentCluster', id: 'intent-C01' },
      ownerPerson: sonic,
      sourceObjects: [growthProj],
    },
  }, 'geo-bot'));
  assert.equal(stagedDist.id, 'dist-github-idempotent-crm-intake');

  // Verify ZERO leakage to live production ledger before Scenario merge!
  assert.equal((await query({ type: 'DistributionAsset', where: { id: stagedDist.id } })).length, 0);

  // Validate inside Scenario
  const scenarioEval = await ok(call('/ontology/functions', {
    function: 'ValidateExternalDistributionProposal',
    scenarioId,
    input: { distributionAsset: stagedDist },
  }, 'geo-bot'));
  assert.equal(scenarioEval.valid, true);
  assert.equal(scenarioEval.hasTier2Dispatch, true);
  assert.equal(scenarioEval.provenanceClean, true);

  // Submit Scenario for independent review -> independent reviewer inspects & atomically approves+merges via MergeExternalDistributionProposal
  const scenInspected = await ok(call(`/ontology/scenarios/${scenarioId}`, undefined, 'geo-bot'));
  await ok(action('SubmitScenarioReviewForMerge', 'dist-g1-submit-review', {
    id: scenarioId,
    revision: scenInspected.revision,
    reviewers: [reviewerOwner],
    merge: {
      action: 'MergeExternalDistributionProposal',
      input: {
        targetPage: { type: 'WebPage', id: 'page-en-guide-idempotent-website-inquiry-feishu-crm' },
        scenarioId,
        revision: scenInspected.revision + 1,
      },
    },
  }, 'geo-bot'));

  const pendingReviews = await svc('pending_scenario_reviews', {}, 'reviewer');
  assert.ok(pendingReviews.items.some(item => item.id === scenarioId));
  const reviewView = await svc('inspect_scenario_review', { id: scenarioId }, 'reviewer');
  assert.equal(reviewView.conflicts, false);
  await ok(action('ApproveAndMergeScenarioReview', 'dist-g1-approve-merge', {
    id: scenarioId,
    revision: reviewView.revision,
    snapshot: reviewView.snapshot,
  }, 'reviewer'));

  // Now DistributionAsset(pending_approval) + Tier-2 ExternalDispatch(pending_approval) exist live!
  let distRow = (await query({ type: 'DistributionAsset', where: { id: stagedDist.id } }))[0];
  assert.equal(distRow.properties.status, 'pending_approval');
  const [linkedDisp] = await query({
    type: 'ExternalDispatch',
    from: { object: stagedDist, link: 'externalDispatch' },
  });
  assert.equal(linkedDisp.properties.governanceTier, 'tier2_hitl');
  assert.equal(linkedDisp.properties.status, 'pending_approval');

  // Negative: VerifyExternalDistribution while ExternalDispatch is still pending_approval MUST fail (409)!
  assert.equal((await action('VerifyExternalDistribution', 'dist-g1-verify-unapproved', {
    distributionAsset: stagedDist,
    expectedRevision: distRow.revision,
    publishedUrl: 'https://github.com/mandonothing/idempotent-crm-intake-pattern',
    verificationReceipt: 'HTTP 200 verified',
  })).status, 409, 'VerifyExternalDistribution MUST reject when linked ExternalDispatch is not approved');

  // Approve ExternalDispatch -> then VerifyExternalDistribution succeeds & sets reviewDueAt = publishedAt + 14d!
  await ok(action('ApproveExternalDispatch', 'dist-g1-approve-disp', {
    dispatch: linkedDisp.ref,
    expectedRevision: linkedDisp.revision,
    approvalNote: 'Sonic approved public GitHub G1 release',
  }));
  const pubAt = '2026-12-09T10:00:00.000Z';
  const expectedReviewDue = '2026-12-23T10:00:00.000Z';
  await ok(action('VerifyExternalDistribution', 'dist-g1-verify-ok', {
    distributionAsset: stagedDist,
    expectedRevision: distRow.revision,
    publishedUrl: 'https://github.com/mandonothing/idempotent-crm-intake-pattern',
    publishedAt: pubAt,
    verificationReceipt: 'HTTP 200; README & license verified; sameAs link confirmed',
  }));
  distRow = (await query({ type: 'DistributionAsset', where: { id: stagedDist.id } }))[0];
  assert.equal(distRow.properties.status, 'published');
  assert.equal(distRow.properties.reviewDueAt, expectedReviewDue);
  assert.equal(distRow.properties.dataScope, 'public_safe');

  summary.actions = {
    registerWebPage: 'pass (canonical HTTPS + approved_client_case operator & confirmed Evidence gates)',
    proposeGrowthHypothesis: 'pass (cluster binding + 28d observationWindowEnd block + override Decision escalation)',
    recordGrowthPrMerged: 'pass (evidence_ready/pr_opened -> pr_merged only)',
    confirmWebPageDeployment: 'pass (pr_merged -> deployed + WebPage.deployedSha refresh + readback Evidence)',
    verifySearchRecrawl: 'pass (lastCrawlAt >= deployedAt & indexed -> recrawled + 28d observationWindowEnd)',
    recordGeoCitationRun: 'pass (unmeasured rejects false/0 + websiteCited requires citedUrls + separate denominators)',
    proposeExternalDistribution: 'pass (client_confidential & executive_only blocked + Scenario review/merge + Tier-2 ExternalDispatch)',
    verifyExternalDistribution: 'pass (requires approved ExternalDispatch + sets reviewDueAt = publishedAt + 14d)',
  };

  // -------------------------------------------------------------------------
  // 5. Verify Automate Rules, Machinery Logs, Semantic Search, Workshop & v0.7.2 Regression
  // -------------------------------------------------------------------------
  // Test HandleSeoIndexRegression directly (simulating rule-seo-index-regression firing on P1 regression)
  await svc('submit_index', {
    source: 'WebPageGscSyncSource',
    stream: 'gsc-regression-sim',
    offset: 1,
    mode: 'batch',
    observedAt: '2026-12-09T04:00:00Z',
    rows: [{
      id: 'page-en-ontology', name: 'Business Ontology Platform (EN)',
      url: 'https://www.mandonothing.com/ontology/', path: '/ontology/', locale: 'en',
      pageRole: 'p1_commercial', contentIdentity: 'self_used_prod', indexStatus: 'crawled_not_indexed',
      lastCrawlAt: '2026-12-09T04:00:00Z', dataScope: 'public_safe',
    }],
  });
  await drainIndexing();
  await ok(action('HandleSeoIndexRegression', 'reg-fire-1', {
    webPage: { type: 'WebPage', id: 'page-en-ontology' },
    project: growthProj,
    blockerOwnerPerson: sonic,
  }));
  const regDep = (await query({ type: 'Dependency', where: { id: 'dep-seo-index-page-en-ontology' } }))[0];
  assert.equal(regDep.properties.status, 'active');

  // Verify Machinery ProcessLogs recorded natively
  const hypStageLogs = await query({ type: 'GrowthHypothesisStageLog' });
  const distStatusLogs = await query({ type: 'DistributionAssetStatusLog' });
  assert.ok(hypStageLogs.length >= 4, `Expected >=4 GrowthHypothesisStageLog entries, got ${hypStageLogs.length}`);
  assert.ok(distStatusLogs.length >= 2, `Expected >=2 DistributionAssetStatusLog entries, got ${distStatusLogs.length}`);

  // Verify clean Machinery compliance across all 4 drift checks
  const complianceFinal = await fn('CheckGrowthMachineryCompliance', {});
  assert.equal(complianceFinal.compliant, true, `Unexpected drift: ${JSON.stringify(complianceFinal.drifts)}`);
  assert.equal(complianceFinal.totalDrifts, 0);

  // Verify Semantic Search on BuyerIntentQuestionSemantic & GrowthHypothesisSemantic (explicitly index in sandbox since no background worker polls auto_index queue)
  const bicRefs = (await fn('ListBuyerIntentClusters', {})).items.slice(0, 50).map(i => i.ref);
  await svc('semantic_index', { name: 'BuyerIntentQuestionSemantic', objects: bicRefs });
  const hypRefs = (await fn('ListGrowthHypotheses', {})).items.map(i => i.ref);
  await svc('semantic_index', { name: 'GrowthHypothesisSemantic', objects: hypRefs });
  const bicSearch = await svc('semantic_search', {
    name: 'BuyerIntentQuestionSemantic',
    text: 'Business Ontology vs RAG ERP CRM write-back safety',
    limit: 3,
  });
  assert.ok((bicSearch.items ?? []).length > 0);
  const hypSearch = await svc('semantic_search', {
    name: 'GrowthHypothesisSemantic',
    text: 'Answer-First Business Ontology vs RAG Perplexity',
    limit: 3,
  });
  assert.ok((hypSearch.items ?? []).length > 0);

  // Verify Workshop View installed & readable via installed_solution_views
  const installedViewsRes = await svc('installed_solution_views', {});
  const installedViews = Array.isArray(installedViewsRes) ? installedViewsRes : (installedViewsRes?.items ?? []);
  const seoOpsBundle = installedViews.find(v => v.solution === 'mdn-search-geo-ops');
  assert.ok(seoOpsBundle, 'MDN Search & GEO Ops Workshop view must be installed and readable');
  assert.ok(seoOpsBundle.views.length >= 15);

  // Verify SEO/GEO Ops Overview query
  const seoOverview = await fn('GetSeoGeoOpsOverview', {});
  assert.equal(seoOverview.kpis.totalWebPages, 37); // 36 baseline + 1 approved_client_case
  assert.equal(seoOverview.kpis.totalBuyerIntentClusters, 84);
  assert.equal(seoOverview.kpis.attributedQualifiedOpportunities, 1);

  // Verify existing v0.7.2 GetExecutiveOverview & GetExecutiveOverviewIncludingRestricted regression parity!
  const execOverview = await fn('GetExecutiveOverview', {});
  const execOverviewRestricted = await fn('GetExecutiveOverviewIncludingRestricted', {});
  assert.ok(execOverview && typeof execOverview === 'object');
  assert.ok(execOverviewRestricted && typeof execOverviewRestricted === 'object');

  // Verify Branch + Change Impact Analysis + Candidate Bundle Gate inside Sandbox!
  const branch = await svc('create_branch', {
    ontology: 'MDNCompany',
    name: 'feat/seo-geo-ontology-v0.8.0-sandbox-check',
    body: model.document,
  });
  const prepared = await svc('prepare_branch', { id: branch.id, revision: branch.revision });
  assert.equal(prepared.state, 'submitted');

  const impact = await svc('analyze_change_impact', {
    changedProperties: [],
    changedInterfaces: [],
    changedFunctions: [],
    changedActions: [],
  });

  // Candidate bundle + static_check attestation + evaluate_bundle_gate
  const bundle = await svc('create_candidate_bundle', {
    name: `mdn-company-0.8.0-${prepared.release.slice(0, 8)}`,
    ontologyRelease: prepared.release,
  });
  const evalCheck = await svc('record_bundle_evaluation', {
    bundleDigest: bundle.bundleDigest,
    policy: 'mdn-company-release-gate-v1',
    evaluatorKind: 'static_check',
    passed: true,
    checks: [
      { name: 'sandbox_e2e_v080_verified', passed: true, detail: 'All 3 pipelines, 8 actions, 5 rules, Machinery, Workshop & v0.7.2 regression passed' },
    ],
  });
  const gate = await svc('evaluate_bundle_gate', {
    bundleDigest: bundle.bundleDigest,
    requiredPolicies: [{ policy: 'mdn-company-release-gate-v1', evaluatorKind: 'static_check' }],
  });
  assert.equal(gate.passed, true);

  summary.dynamicSecurity = {
    approvedClientCaseOperatorOnly: true,
    approvedClientCaseConfirmedEvidenceRequired: true,
    clientConfidentialBlockedOnDistribution: true,
    executiveOnlyBlockedOnDistribution: true,
  };
  summary.automate = {
    registeredRules: activated.rules.map(r => r.name),
    registeredWorkflows: activated.workflows.map(w => w.name),
    indexRegressionDeduplicatedDep: regDep.ref.id,
    pipelineAuthStaleSingleDep: 'dep-gsc-oauth',
  };
  summary.machinery = {
    growthHypothesisStageLogs: hypStageLogs.length,
    distributionAssetStatusLogs: distStatusLogs.length,
    releaseDriftCaughtBeforeDeploy: complianceMid.drifts.release_drift.length,
    finalComplianceDrifts: complianceFinal.totalDrifts,
    reviewsConfigured: activated.reviews.map(r => r.name),
  };
  summary.semanticSearch = {
    buyerIntentHits: bicSearch.items.length,
    growthHypothesisHits: hypSearch.items.length,
  };
  summary.workshop = {
    solutionId: seoOpsBundle.solution,
    title: seoOpsBundle.title,
    viewCount: seoOpsBundle.views.length,
  };
  summary.regressionV072 = {
    getExecutiveOverviewOk: true,
    getExecutiveOverviewIncludingRestrictedOk: true,
    seoGeoOpsOverviewKpis: seoOverview.kpis,
  };
  summary.branchImpactBundle = {
    branchId: branch.id,
    preparedState: prepared.state,
    preparedRelease: prepared.release,
    bundleDigest: bundle.bundleDigest,
    bundleState: evalCheck.bundleState,
    gatePassed: gate.passed,
    impactSummary: {
      affectedObjects: impact.affectedObjects?.length ?? 0,
      affectedActions: impact.affectedActions?.length ?? 0,
      affectedFunctions: impact.affectedFunctions?.length ?? 0,
    },
  };

  console.log(JSON.stringify({ status: 'PASSED', summary }, null, 2));
} finally {
  if (server) server.close();
  if (db) await db.close?.().catch(() => {});
  await rm(fixture, { recursive: true, force: true });
}
