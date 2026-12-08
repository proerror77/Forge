#!/usr/bin/env node
/**
 * MDNCompany v0.8.0 SEO / GEO Data Foundation, Automate Rules, Machinery Reviews
 * & Workshop View Declarative Provisioner.
 *
 * Exports declarative specs for sandbox verification AND supports idempotent
 * post-approval production cutover against a target MDNCompany v0.8.0 gateway.
 *
 * NEVER run this directly against production :4780 until Sonic merges v0.8.0!
 *
 * Covers:
 *   - 3 Upstream Data Connections & Pipelines with Quarantine & Lineage:
 *       1. pipe-mdn-site-crawl      (daily 08:50 CST) -> WebPageSiteCrawlSource
 *       2. pipe-mdn-gsc-sync        (daily 09:00 CST) -> WebPageGscSyncSource
 *       3. pipe-mdn-crm-funnel-link (daily 09:05 CST) -> GrowthFunnelAttributionSource
 *   - 5 Event/Dwell Automate Rules + External Distribution Proposal Workflow:
 *       1. rule-seo-index-regression
 *       2. rule-seo-pipeline-auth-stale
 *       3. rule-seo-merge-deploy-drift
 *       4. rule-seo-deploy-recrawl-check
 *       5. rule-geo-distribution-d14-review
 *   - 2 Semantic Search Indexes (+ local zero-egress mirrors):
 *       1. BuyerIntentQuestionEmbedding  (BuyerIntentCluster.buyerQuestion)
 *       2. GrowthHypothesisEmbedding     (GrowthHypothesis.hypothesis)
 *   - 2 Machinery Process Reviews (MDN_Growth_Closed_Loop + DistributionAsset)
 *   - Workshop View: MDN Search & GEO Ops (`mdn-search-geo-ops`)
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MDN_SEARCH_GEO_OPS_WORKSHOP_VIEW } from '../workshop/solution-package.mjs';

export function buildSeoGeoDataConnections(inputDir) {
  return [
    {
      name: 'mdn-site-crawl-csv',
      kind: 'file_csv',
      datasource: 'WebPageSiteCrawlSource',
      config: { path: join(inputDir, 'mdn_site_crawl.csv'), delimiter: ',', hasHeader: true, encoding: 'utf8' },
      syncMode: 'snapshot',
    },
    {
      name: 'mdn-gsc-sync-csv',
      kind: 'file_csv',
      datasource: 'WebPageGscSyncSource',
      config: { path: join(inputDir, 'mdn_gsc_sync.csv'), delimiter: ',', hasHeader: true, encoding: 'utf8' },
      syncMode: 'snapshot',
    },
    {
      name: 'mdn-crm-funnel-link-csv',
      kind: 'file_csv',
      datasource: 'GrowthFunnelAttributionSource',
      config: { path: join(inputDir, 'mdn_crm_funnel_link.csv'), delimiter: ',', hasHeader: true, encoding: 'utf8' },
      syncMode: 'snapshot',
    },
  ];
}

export const SEO_GEO_PIPELINES = [
  {
    name: 'pipe-mdn-site-crawl',
    version: '1.0.0',
    targetDatasource: 'WebPageSiteCrawlSource',
    scheduleCronCst: '50 8 * * * Asia/Shanghai',
    scheduleIntervalSeconds: 86400,
    definition: {
      fullSyncBehavior: 'upsert',
      primaryInput: 'crawl',
      inputs: [{ alias: 'crawl', connectionName: 'mdn-site-crawl-csv' }],
      steps: [
        {
          id: 'norm_site_crawl',
          kind: 'normalize',
          rules: [
            { field: 'id', trim: true, unicodeNfc: true },
            { field: 'name', trim: true, unicodeNfc: true },
            { field: 'url', trim: true },
            { field: 'path', trim: true },
            { field: 'locale', trim: true },
            { field: 'pageRole', trim: true, lowercase: true },
            { field: 'contentIdentity', trim: true, lowercase: true },
            { field: 'indexStatus', trim: true, lowercase: true },
            { field: 'canonicalOk', parseBoolean: true },
            { field: 'hreflangOk', parseBoolean: true },
            { field: 'httpStatus', parseNumber: true },
            { field: 'dataScope', trim: true, lowercase: true },
          ],
        },
        {
          id: 'dedup_webpage_id',
          kind: 'deduplicate',
          keys: ['id'],
          orderBy: { field: 'occurredAt', direction: 'desc' },
          onDuplicate: 'merge_into_winner',
          reason: 'duplicate_webpage_crawl_id',
        },
        {
          id: 'quarantine_canonical_mismatch',
          kind: 'split',
          predicate: { op: 'eq', field: 'canonicalOk', value: true },
          onFalse: 'quarantine',
          reasonCode: 'canonical_mismatch',
          reasonDetail: 'Canonical tag check failed (canonicalOk !== true)',
        },
        {
          id: 'quarantine_hreflang_mismatch',
          kind: 'split',
          predicate: { op: 'eq', field: 'hreflangOk', value: true },
          onFalse: 'quarantine',
          reasonCode: 'hreflang_mismatch',
          reasonDetail: 'Hreflang reciprocity check failed (hreflangOk !== true)',
        },
        {
          id: 'clean_site_crawl_fields',
          kind: 'wasm_row_transform',
          functionName: 'NormalizePipelineRow',
          outputFields: [
            'id', 'name', 'url', 'path', 'locale', 'pageRole', 'contentIdentity',
            'indexStatus', 'canonicalOk', 'hreflangOk', 'httpStatus', 'lastCrawlAt',
            'deployedSha', 'dataScope', 'http_latency_ms',
            'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt',
          ],
        },
      ],
      expectations: [
        { name: 'webpage_pk_unique', kind: 'primary_key', field: 'id', onFailure: 'quarantine_row' },
        {
          name: 'webpage_canonical_https_url',
          kind: 'regex',
          field: 'url',
          pattern: '^https://(www\\.)?mandonothing\\.com/[^\\s?#]*$',
          onFailure: 'quarantine_row',
        },
        { name: 'webpage_http_200', kind: 'range', field: 'httpStatus', min: 200, max: 200, onFailure: 'quarantine_row' },
        { name: 'webpage_content_identity_required', kind: 'not_null', field: 'contentIdentity', onFailure: 'quarantine_row' },
        {
          name: 'webpage_content_identity_valid',
          kind: 'enum_in',
          field: 'contentIdentity',
          values: [
            'brand_overview', 'self_used_prod', 'architecture_guide',
            'workflow_demo', 'pilot_offer', 'approved_client_case', 'internal_embed',
          ],
          onFailure: 'quarantine_row',
        },
        { name: 'webpage_crawl_batch_bounds', kind: 'row_count_bounds', minRows: 0, maxQuarantineRatio: 0.5, onFailure: 'abort_build' },
      ],
    },
  },
  {
    name: 'pipe-mdn-gsc-sync',
    version: '1.0.0',
    targetDatasource: 'WebPageGscSyncSource',
    scheduleCronCst: '0 9 * * * Asia/Shanghai',
    scheduleIntervalSeconds: 86400,
    definition: {
      fullSyncBehavior: 'upsert',
      primaryInput: 'gsc',
      inputs: [{ alias: 'gsc', connectionName: 'mdn-gsc-sync-csv' }],
      steps: [
        {
          id: 'norm_gsc_sync',
          kind: 'normalize',
          rules: [
            { field: 'id', trim: true, unicodeNfc: true },
            { field: 'url', trim: true },
            { field: 'path', trim: true },
            { field: 'indexStatus', trim: true, lowercase: true },
            { field: 'inSitemap', parseBoolean: true },
            { field: 'dataScope', trim: true, lowercase: true },
          ],
        },
        {
          id: 'dedup_gsc_page_id',
          kind: 'deduplicate',
          keys: ['id'],
          orderBy: { field: 'occurredAt', direction: 'desc' },
          onDuplicate: 'merge_into_winner',
          reason: 'duplicate_gsc_page_id',
        },
        {
          id: 'quarantine_unregistered_leaked_url',
          kind: 'split',
          predicate: { op: 'eq', field: 'inSitemap', value: true },
          onFalse: 'quarantine',
          reasonCode: 'sitemap_unregistered_leaked_url',
          reasonDetail: 'URL is not registered in mandonothing.com sitemap.xml (e.g. /hyperframes/* leak)',
        },
        {
          id: 'clean_gsc_fields',
          kind: 'wasm_row_transform',
          functionName: 'NormalizePipelineRow',
          outputFields: [
            'id', 'name', 'url', 'path', 'locale', 'pageRole', 'contentIdentity',
            'indexStatus', 'lastCrawlAt', 'dataScope',
            'gsc_impressions_7d', 'gsc_clicks_7d', 'gsc_avg_position_7d', 'gsc_impressions_28d',
            'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt',
          ],
        },
      ],
      expectations: [
        { name: 'gsc_pk_unique', kind: 'primary_key', field: 'id', onFailure: 'quarantine_row' },
        {
          name: 'gsc_index_status_valid',
          kind: 'enum_in',
          field: 'indexStatus',
          values: ['indexed', 'discovered_not_indexed', 'crawled_not_indexed', 'unknown', 'noindex_intended', 'unmeasured'],
          onFailure: 'quarantine_row',
        },
        {
          name: 'gsc_no_hyperframes_leak',
          kind: 'regex',
          field: 'path',
          pattern: '^/(?!hyperframes(?:/|$)).*$',
          onFailure: 'quarantine_row',
        },
        { name: 'gsc_batch_bounds', kind: 'row_count_bounds', minRows: 0, maxQuarantineRatio: 0.5, onFailure: 'abort_build' },
      ],
    },
  },
  {
    name: 'pipe-mdn-crm-funnel-link',
    version: '1.0.0',
    targetDatasource: 'GrowthFunnelAttributionSource',
    scheduleCronCst: '5 9 * * * Asia/Shanghai',
    scheduleIntervalSeconds: 86400,
    definition: {
      fullSyncBehavior: 'upsert',
      primaryInput: 'funnel',
      inputs: [{ alias: 'funnel', connectionName: 'mdn-crm-funnel-link-csv' }],
      steps: [
        {
          id: 'norm_funnel',
          kind: 'normalize',
          rules: [
            { field: 'id', trim: true, unicodeNfc: true },
            { field: 'inquiryId', trim: true },
            { field: 'matchedOpportunityId', trim: true },
            { field: 'hypothesisId', trim: true },
            { field: 'landingPagePath', trim: true },
            { field: 'isTest', parseBoolean: true },
            { field: 'landingPageRegistered', parseBoolean: true },
            { field: 'kind', trim: true, lowercase: true },
          ],
        },
        {
          id: 'drop_test_inquiries',
          kind: 'split',
          predicate: { op: 'eq', field: 'isTest', value: false },
          onFalse: 'drop',
          reasonCode: 'test_inquiry_excluded',
          reasonDetail: 'Excluded test inquiry from B2B conversion attribution',
        },
        {
          id: 'quarantine_unknown_source_landing_page',
          kind: 'split',
          predicate: { op: 'eq', field: 'landingPageRegistered', value: true },
          onFalse: 'quarantine',
          reasonCode: 'unknown_source',
          reasonDetail: 'Landing page is not registered in WebPage (tagged unknown_source)',
        },
        {
          id: 'dedup_inquiry_id',
          kind: 'deduplicate',
          keys: ['inquiryId'],
          orderBy: { field: 'occurredAt', direction: 'desc' },
          onDuplicate: 'merge_into_winner',
          reason: 'duplicate_inquiry_id',
        },
        {
          id: 'clean_funnel_fields',
          kind: 'wasm_row_transform',
          functionName: 'NormalizePipelineRow',
          outputFields: [
            'id', 'name', 'kind', 'sourceRef', 'sourceVersion', 'occurredAt', 'recordedAt',
            'sourceSystem', 'sourceId', 'confirmationState', 'notes', 'matchedOpportunityId',
            'inquiryId', 'hypothesisId',
          ],
        },
      ],
      expectations: [
        { name: 'funnel_pk_unique', kind: 'primary_key', field: 'id', onFailure: 'quarantine_row' },
        { name: 'funnel_inquiry_id_required', kind: 'not_null', field: 'inquiryId', onFailure: 'quarantine_row' },
        { name: 'funnel_opportunity_id_required', kind: 'not_null', field: 'matchedOpportunityId', onFailure: 'quarantine_row' },
        { name: 'funnel_batch_bounds', kind: 'row_count_bounds', minRows: 0, maxQuarantineRatio: 0.6, onFailure: 'abort_build' },
      ],
    },
  },
];

export const SEO_GEO_SEMANTIC_INDEXES = [
  {
    name: 'BuyerIntentQuestionEmbedding',
    type: 'BuyerIntentCluster',
    property: 'buyerQuestion',
    embeddingFunction: 'embedTextExternal',
    dimensions: 1024,
  },
  {
    name: 'GrowthHypothesisEmbedding',
    type: 'GrowthHypothesis',
    property: 'hypothesis',
    embeddingFunction: 'embedTextExternal',
    dimensions: 1024,
  },
  {
    name: 'BuyerIntentQuestionSemantic',
    type: 'BuyerIntentCluster',
    property: 'buyerQuestion',
    embeddingFunction: 'embedTextLocal',
    dimensions: 256,
  },
  {
    name: 'GrowthHypothesisSemantic',
    type: 'GrowthHypothesis',
    property: 'hypothesis',
    embeddingFunction: 'embedTextLocal',
    dimensions: 256,
  },
];

export const SEO_GEO_WORKFLOWS = [
  {
    name: 'SeoIndexRegressionWorkflow',
    description: '当核心商业页/首页/决策页失去 indexed 状态或 canonicalOk=false 时，幂等打开或更新去重 Dependency 并指向阻塞页面。',
    steps: [
      {
        name: 'handle_seo_index_regression',
        action: 'HandleSeoIndexRegression',
        input: {
          webPage: { object: true },
        },
      },
    ],
  },
  {
    name: 'SeoPipelineAuthStaleWorkflow',
    description: '当 pipe-mdn-gsc-sync 失败或最新 TSP 滞后 > 48h 时，幂等更新单条去重 Dependency(dep-gsc-oauth)，绝不重复建新告警。',
    steps: [
      {
        name: 'handle_gsc_auth_stale',
        action: 'HandleSeoPipelineAuthStale',
        input: {
          dependencyId: { literal: 'dep-gsc-oauth' },
          pipelineName: { literal: 'pipe-mdn-gsc-sync' },
          reason: { literal: 'GSC OAuth 同步失败或 TSP 时间戳滞后超过 48 小时，请刷新 OAuth 凭据（幂等去重告警）' },
          blockedTarget: { object: true },
        },
      },
    ],
  },
  {
    name: 'ExternalDistributionProposalWorkflow',
    description: '当 GEO Bot 起草 GitHub / LinkedIn 站外实体共现资产时，在隔离 Scenario 中执行 ProposeExternalDistribution，校验零保密信息泄露与 Tier-2 ExternalDispatch 暂存后提交独立审阅人把关（零自动外发）。',
    steps: [],
    proposal: {
      name: 'ExternalDistributionProposal',
      goal: '检查目标 WebPage、BuyerIntentCluster 与素材溯源均不含 client_confidential 或 executive_only 信息；调用 ProposeExternalDistribution 在隔离 Scenario 创建 DistributionAsset(pending_approval) 与 Tier-2 ExternalDispatch；调用 ValidateExternalDistributionProposal 校验通过后提交独立审阅人审阅。',
      actions: ['ProposeExternalDistribution'],
      functions: ['ListWebPages', 'ListBuyerIntentClusters', 'ListDistributionAssets', 'ValidateExternalDistributionProposal'],
      reviewers: ['sonic-reviewer'],
      validation: {
        function: 'ValidateExternalDistributionProposal',
        objectParameter: 'targetPage',
      },
      mergeAction: 'MergeExternalDistributionProposal',
      mergeObjectParameter: 'targetPage',
      maxToolCalls: 10,
      timeoutSeconds: 86400,
    },
  },
];

export const SEO_GEO_AUTOMATE_RULES = [
  {
    name: 'rule-seo-index-regression',
    enabled: true,
    workflowName: 'SeoIndexRegressionWorkflow',
    query: { type: 'WebPage' },
    onModified: {
      watch: [{ path: [], properties: ['indexStatus', 'canonicalOk'] }],
      includeAdded: false,
    },
  },
  {
    name: 'rule-seo-pipeline-auth-stale',
    enabled: true,
    workflowName: 'SeoPipelineAuthStaleWorkflow',
    query: { type: 'WebPage', where: { indexStatus: 'unmeasured' } },
    onModified: {
      watch: [{ path: [], properties: ['indexStatus', 'lastCrawlAt'] }],
      includeAdded: false,
    },
  },
  {
    name: 'rule-seo-merge-deploy-drift',
    enabled: true,
    process: { type: 'GrowthHypothesisStageLog', to: 'pr_merged', dwellSeconds: 86400 },
    notify: {
      message: 'GrowthHypothesis 在 pr_merged 停留超过 24 小时仍未调用 ConfirmWebPageDeployment 回读确认线上部署，请提醒 Sonic 安排部署。',
    },
  },
  {
    name: 'rule-seo-deploy-recrawl-check',
    enabled: true,
    process: { type: 'GrowthHypothesisStageLog', to: 'deployed', dwellSeconds: 604800 },
    notify: {
      message: 'GrowthHypothesis 在 deployed 停留满 7 天仍未 recrawled，请触发 seo:inspect 复核搜索引擎重抓状态并记录原因。',
    },
  },
  {
    name: 'rule-geo-distribution-d14-review',
    enabled: true,
    process: { type: 'DistributionAssetStatusLog', to: 'published', dwellSeconds: 1209600 },
    notify: {
      message: 'DistributionAsset 发布已满 D+14（到达 reviewDueAt），请自动发起定向 GeoCitationRun 复查验证站外共现是否被 AI 引擎抓取。',
    },
  },
];

export const SEO_GEO_MACHINERY_REVIEWS = [
  {
    name: 'MDN_Growth_Closed_Loop_Review',
    type: 'GrowthHypothesisStageLog',
    periodDays: 30,
    durationClock: 'recordedAt',
    minCases: 1,
    enabled: true,
  },
  {
    name: 'DistributionAssetTurnaroundReview',
    type: 'DistributionAssetStatusLog',
    periodDays: 14,
    durationClock: 'recordedAt',
    minCases: 1,
    enabled: true,
  },
];

/**
 * Provision v0.8.0 Automate rules, Workflow, Machinery Reviews, Semantic Indexes (local or external),
 * and Workshop View against a target Foundry gateway URL.
 */
export async function activateSeoGeoOnGateway({
  gatewayUrl,
  token,
  includeExternalEmbeddings = false,
  inputDir = null,
}) {
  const base = gatewayUrl.replace(/\/+$/, '');
  async function svc(op, body = {}) {
    const res = await fetch(`${base}/ontology/services/${op}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok) throw new Error(`${op} HTTP ${res.status}: ${text}`);
    return data;
  }

  // 0. Configure WebPage latest_value conflict policy so GSC/site-crawl pipelines refresh indexStatus & lastCrawlAt cleanly while Actions own deployedSha & observationWindowEnd
  await svc('edit_policy', {
    type: 'WebPage',
    policy: 'latest_value',
  });

  // 1. Workflows (saved first so object-set rules can bind workflow UUID)
  const existingWfs = (await svc('workflows', {})).items ?? [];
  const workflows = [];
  const workflowIdByName = new Map();
  for (const def of SEO_GEO_WORKFLOWS) {
    const found = existingWfs.find(w => w.name === def.name);
    const saved = await svc('save_workflow', found ? { ...def, id: found.id, revision: found.revision } : { ...def, revision: 0 });
    workflows.push({ id: saved.id, name: saved.name });
    workflowIdByName.set(saved.name, saved.id);
  }

  // 2. Automate Rules
  const existingRules = (await svc('rules', {})).items ?? [];
  const rules = [];
  for (const rawDef of SEO_GEO_AUTOMATE_RULES) {
    const { workflowName, ...rest } = rawDef;
    const def = workflowName ? { ...rest, workflow: workflowIdByName.get(workflowName) } : rest;
    const found = existingRules.find(r => r.name === def.name);
    const saved = await svc('save_rule', found ? { ...def, id: found.id, revision: found.revision } : { ...def, revision: 0 });
    rules.push({ id: saved.id, name: saved.name });
  }

  // 3. Machinery Reviews
  const existingReviews = (await svc('machinery_reviews', {})).items ?? [];
  const reviews = [];
  for (const def of SEO_GEO_MACHINERY_REVIEWS) {
    const found = existingReviews.find(r => r.name === def.name);
    const saved = await svc('save_machinery_review', found ? { ...def, id: found.id, revision: found.revision } : { ...def, revision: 0 });
    reviews.push({ id: saved.id, name: saved.name, type: def.type });
  }

  // 4. Semantic Indexes
  const semanticIndexes = [];
  for (const def of SEO_GEO_SEMANTIC_INDEXES) {
    if (def.embeddingFunction === 'embedTextExternal' && !includeExternalEmbeddings) continue;
    await svc('semantic_configure', def);
    await svc('semantic_enable_auto_index', { name: def.name, backfill: true });
    const st = await svc('semantic_status', { name: def.name });
    semanticIndexes.push({ name: def.name, type: def.type, property: def.property, status: st });
  }

  // 5. Workshop View (`MDN Search & GEO Ops`)
  const workshopView = await svc('save_workshop_view', MDN_SEARCH_GEO_OPS_WORKSHOP_VIEW);

  // 6. Optional Data Connections & Pipelines
  const pipelines = [];
  if (inputDir) {
    const existingConns = (await svc('list_data_connections', {})).items ?? [];
    for (const cSpec of buildSeoGeoDataConnections(inputDir)) {
      if (!existingConns.some(c => c.name === cSpec.name)) {
        await svc('register_data_connection', cSpec);
      }
    }
    const existingPipes = (await svc('list_pipelines', {})).items ?? [];
    for (const pSpec of SEO_GEO_PIPELINES) {
      const { scheduleIntervalSeconds, scheduleCronCst: _cron, ...registerBody } = pSpec;
      const found = existingPipes.find(p => p.name === pSpec.name && p.version === pSpec.version);
      const pipe = found ?? await svc('register_pipeline', registerBody);
      const schedule = await svc('configure_pipeline_sync_schedule', {
        pipelineId: pipe.id,
        intervalSeconds: scheduleIntervalSeconds,
        mode: 'full',
        enabled: true,
        startImmediately: false,
        skipUnchanged: true,
      });
      pipelines.push({ id: pipe.id, name: pipe.name, version: pipe.version, scheduleId: schedule.id });
    }
  }

  return { rules, workflows, reviews, semanticIndexes, workshopView, pipelines };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const HOME = process.env.MDN_COMPANY_HOME || join(homedir(), '.mdn-company');
  const GATEWAY = (process.env.MDN_GATEWAY_URL || 'http://127.0.0.1:4780').replace(/\/+$/, '');
  const tokens = JSON.parse(readFileSync(join(HOME, 'tokens.json'), 'utf8'));
  const result = await activateSeoGeoOnGateway({
    gatewayUrl: GATEWAY,
    token: tokens.tokens.operator.token,
    includeExternalEmbeddings: process.env.INCLUDE_EXTERNAL_EMBEDDINGS !== 'false',
    inputDir: process.env.MDN_PIPELINE_INPUT_DIR || join(HOME, 'pipeline-inputs'),
  });
  console.log(JSON.stringify({ status: 'ok', ...result }, null, 2));
}
