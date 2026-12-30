#!/usr/bin/env node
/**
 * MDNCompany v0.8.1 SEO / GEO Data Foundation, Automate Rules, Machinery Reviews,
 * Change Subscription, Dynamic Object Sets, Evaluation Suite & Workshop View Provisioner.
 *
 * Exports declarative specs for sandbox verification AND supports idempotent
 * post-approval production cutover against a target MDNCompany v0.8.1 gateway.
 *
 * NEVER run this directly against production :4780 until Sonic approves Stage 2 cutover!
 *
 * Covers:
 *   - 4 Upstream Data Connections & Pipelines with Quarantine & Lineage:
 *       1. pipe-mdn-site-crawl            (daily 08:50 CST) -> WebPageSiteCrawlSource
 *       2. pipe-mdn-gsc-sync              (daily 09:00 CST) -> WebPageGscSyncSource
 *       3. pipe-mdn-crm-funnel-link       (daily 09:05 CST) -> GrowthFunnelAttributionSource
 *       4. pipe-mdn-intent-cluster-refresh (daily 09:10 CST) -> BuyerIntentClusterRefreshSource
 *   - 5 Event/Dwell Automate Rules + External Distribution Proposal Workflow
 *   - 2 Semantic Search Indexes (+ local zero-egress mirrors)
 *   - 2 Machinery Process Reviews (MDN_Growth_Closed_Loop + DistributionAsset)
 *   - Change Subscription (`mdncompany-seo-geo-machinery-wake-v1` on `mdncompany-machinery-exceptions`,
 *     disjoint footprint: WebPage, GrowthHypothesis, DistributionAsset — zero duplicate wakes)
 *   - 4 Dynamic Object Sets (`ActiveGrowthHypotheses`, `UnindexedCoreWebPages`, `PendingDistributionAssets`, `ConfirmedBuyerPainSignals`)
 *   - `MDN_SEO_GEO_Evaluation_Suite` (bound to `ActiveGrowthHypotheses`, 3 variants regress-testing
 *     unmeasured GEO protection, 28d observation window, batched-deploy compliance + negative drift,
 *     and Dynamic Security isolation)
 *   - Workshop View: MDN Search & GEO Ops (`mdn-search-geo-ops`)
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MDN_SEARCH_GEO_OPS_WORKSHOP_VIEW } from '../workshop/solution-package.mjs';
import { mergeProposalPreservingPublishedConfig } from '../capabilities/provision-advanced-capabilities.mjs';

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
    {
      name: 'mdn-gsc-queries-csv',
      kind: 'file_csv',
      datasource: 'BuyerIntentClusterRefreshSource',
      config: { path: join(inputDir, 'mdn_gsc_queries.csv'), delimiter: ',', hasHeader: true, encoding: 'utf8' },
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
            'indexStatus', 'canonicalOk', 'hreflangOk', 'httpStatus',
            'dataScope', 'http_latency_ms',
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
  {
    name: 'pipe-mdn-intent-cluster-refresh',
    version: '1.0.0',
    targetDatasource: 'BuyerIntentClusterRefreshSource',
    scheduleCronCst: '10 9 * * * Asia/Shanghai',
    scheduleIntervalSeconds: 86400,
    definition: {
      fullSyncBehavior: 'upsert',
      primaryInput: 'gscQueries',
      inputs: [{ alias: 'gscQueries', connectionName: 'mdn-gsc-queries-csv' }],
      steps: [
        {
          id: 'norm_gsc_queries',
          kind: 'normalize',
          rules: [
            { field: 'id', trim: true, unicodeNfc: true },
            { field: 'query', trim: true, unicodeNfc: true },
            { field: 'normalizedQuery', trim: true, lowercase: true, unicodeNfc: true },
            { field: 'locale', trim: true, lowercase: true },
            { field: 'url', trim: true },
            { field: 'path', trim: true },
            { field: 'windowKind', trim: true, lowercase: true },
            { field: 'impressions', parseNumber: true },
            { field: 'clicks', parseNumber: true },
            { field: 'ctr', parseNumber: true },
            { field: 'position', parseNumber: true },
            { field: 'isBrandNav', parseBoolean: true },
            { field: 'sourceSystem', trim: true },
            { field: 'sourceVersion', trim: true },
            { field: 'occurredAt', trim: true },
          ],
        },
        {
          id: 'quarantine_non_canonical_url',
          kind: 'split',
          predicate: { op: 'regex', field: 'url', pattern: '^https://www\\.mandonothing\\.com/[^\\s?#\\\\]*$' },
          onFalse: 'quarantine',
          reasonCode: 'quarantine_unknown_source',
          reasonDetail: 'GSC query URL is outside canonical mandonothing.com host or contains query/fragment noise',
        },
        {
          id: 'quarantine_hyperframes_path',
          kind: 'split',
          predicate: { op: 'regex', field: 'path', pattern: '^/(?!hyperframes(?:/|$)).*$' },
          onFalse: 'quarantine',
          reasonCode: 'quarantine_unknown_source',
          reasonDetail: 'Leaked /hyperframes/* path rejected into native Quarantine (never enters BuyerIntentCluster)',
        },
        {
          id: 'quarantine_invalid_locale',
          kind: 'split',
          predicate: { op: 'in', field: 'locale', values: ['en', 'zh'] },
          onFalse: 'quarantine',
          reasonCode: 'invalid_locale',
          reasonDetail: 'GSC query row locale must be en or zh',
        },
        {
          id: 'quarantine_invalid_window',
          kind: 'split',
          predicate: { op: 'in', field: 'windowKind', values: ['7d', '28d'] },
          onFalse: 'quarantine',
          reasonCode: 'invalid_window_kind',
          reasonDetail: 'GSC query row windowKind must be 7d or 28d',
        },
        {
          id: 'quarantine_invalid_impressions',
          kind: 'split',
          predicate: { op: 'gte', field: 'impressions', value: 0 },
          onFalse: 'quarantine',
          reasonCode: 'invalid_gsc_metrics',
          reasonDetail: 'GSC impressions must be a non-negative number',
        },
        {
          id: 'quarantine_invalid_clicks',
          kind: 'split',
          predicate: { op: 'gte', field: 'clicks', value: 0 },
          onFalse: 'quarantine',
          reasonCode: 'invalid_gsc_metrics',
          reasonDetail: 'GSC clicks must be a non-negative number',
        },
        {
          id: 'quarantine_invalid_ctr_min',
          kind: 'split',
          predicate: { op: 'gte', field: 'ctr', value: 0 },
          onFalse: 'quarantine',
          reasonCode: 'invalid_gsc_metrics',
          reasonDetail: 'GSC ctr must be >= 0',
        },
        {
          id: 'quarantine_invalid_ctr_max',
          kind: 'split',
          predicate: { op: 'lte', field: 'ctr', value: 1 },
          onFalse: 'quarantine',
          reasonCode: 'invalid_gsc_metrics',
          reasonDetail: 'GSC ctr must be <= 1',
        },
        {
          id: 'quarantine_invalid_position',
          kind: 'split',
          predicate: { op: 'gte', field: 'position', value: 1 },
          onFalse: 'quarantine',
          reasonCode: 'invalid_gsc_metrics',
          reasonDetail: 'GSC average position must be >= 1',
        },
        {
          id: 'drop_brand_nav_queries',
          kind: 'split',
          predicate: { op: 'eq', field: 'isBrandNav', value: false },
          onFalse: 'drop',
          reasonCode: 'brand_nav_excluded',
          reasonDetail: 'Pure brand-navigational query excluded from BuyerIntentCluster refresh',
        },
        {
          id: 'resolve_intent_cluster',
          kind: 'wasm_row_transform',
          functionName: 'ResolveIntentClusterRefreshRow',
          outputFields: [
            'id', 'clusterCode', 'name', 'buyerQuestion', 'locale', 'intentType', 'priority',
            'fanOutQueries', 'evidenceOrigin', 'searchVolumeStatus', 'latestGeoCitationGapSummary',
            'gscMetricsSummary', 'cluster_gsc_impressions_7d', 'cluster_gsc_clicks_7d',
            'cluster_gsc_impressions_28d', 'cluster_gsc_clicks_28d', 'cluster_gsc_avg_position_28d',
            'dataScope', 'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState',
            'sourcePath', 'clusterEligible', '_mergeSeq',
          ],
        },
        {
          id: 'drop_below_threshold_queries',
          kind: 'split',
          predicate: { op: 'eq', field: 'clusterEligible', value: true },
          onFalse: 'drop',
          reasonCode: 'below_intent_threshold',
          reasonDetail: 'Unmatched query below 28d impressions >= 3 and uncorroborated by confirmed CRM pain signals',
        },
        {
          id: 'dedup_intent_cluster_id',
          kind: 'deduplicate',
          keys: ['id'],
          orderBy: { field: '_mergeSeq', direction: 'desc' },
          onDuplicate: 'merge_into_winner',
          reason: 'merged_into_buyer_intent_cluster',
        },
        {
          id: 'clean_intent_cluster_fields',
          kind: 'wasm_row_transform',
          functionName: 'NormalizePipelineRow',
          outputFields: [
            'id', 'clusterCode', 'name', 'buyerQuestion', 'locale', 'intentType', 'priority',
            'fanOutQueries', 'evidenceOrigin', 'searchVolumeStatus', 'latestGeoCitationGapSummary',
            'gscMetricsSummary', 'cluster_gsc_impressions_7d', 'cluster_gsc_clicks_7d',
            'cluster_gsc_impressions_28d', 'cluster_gsc_clicks_28d', 'cluster_gsc_avg_position_28d',
            'dataScope', 'sourceSystem', 'sourceId', 'sourceVersion', 'occurredAt', 'confirmationState',
            'sourcePath',
          ],
        },
      ],
      expectations: [
        { name: 'cluster_pk_unique', kind: 'primary_key', field: 'id', onFailure: 'quarantine_row' },
        {
          name: 'cluster_no_hyperframes_leak',
          kind: 'regex',
          field: 'sourcePath',
          pattern: '^/(?!hyperframes(?:/|$)).*$',
          onFailure: 'quarantine_row',
        },
        {
          name: 'cluster_search_volume_valid',
          kind: 'enum_in',
          field: 'searchVolumeStatus',
          values: ['unmeasured', 'measured', 'gsc_observed', 'ads_observed'],
          onFailure: 'quarantine_row',
        },
        {
          name: 'cluster_data_scope_safe',
          kind: 'enum_in',
          field: 'dataScope',
          values: ['public_safe', 'company_internal', 'project_restricted'],
          onFailure: 'quarantine_row',
        },
        { name: 'cluster_refresh_batch_bounds', kind: 'row_count_bounds', minRows: 0, maxQuarantineRatio: 0.6, onFailure: 'abort_build' },
      ],
    },
  },
];

// Separate immutable successor. The legacy installer must never enable two
// schedules or rewrite live workflow drafts as a side effect of this migration.
export function registeredCrawlPipeline() {
  const { name, targetDatasource, definition } = structuredClone(SEO_GEO_PIPELINES[0]);
  const normalizer = definition.steps.find(step => step.id === 'norm_site_crawl');
  const fields = definition.steps.find(step => step.id === 'clean_site_crawl_fields').outputFields;
  fields.push('httpObservedAt');
  const outputFields = [...fields, 'htmlSignalsMeasured'];
  definition.steps = [
    normalizer,
    {
      id: 'verify_registered_observation', kind: 'wasm_row_transform',
      functionName: 'VerifyRegisteredWebPageCrawl', inputFields: fields, outputFields,
    },
    {
      id: 'omit_unmeasured_tags', kind: 'map_fields', dropUnmapped: true,
      mappings: outputFields.map(field => ({ sourceField: field, targetField: field, omitEmpty: true })),
    },
  ];
  definition.expectations = definition.expectations.map(check => check.name === 'webpage_http_200'
    ? { name: 'webpage_verified_response', kind: 'enum_in', field: 'httpStatus', values: [200, 404], onFailure: 'quarantine_row' }
    : check);
  return { name, targetDatasource, version: '1.1.0', definition };
}

// 目标路径只进入原生核验函数。写入对象的字段、旧版本和既有调度均保持不变。
export function registeredRedirectCrawlPipeline() {
  const pipeline = registeredCrawlPipeline();
  pipeline.version = '1.2.0';
  pipeline.definition.steps.find(step => step.id === 'verify_registered_observation')
    .inputFields.push('redirectTargetPath');
  pipeline.definition.expectations.find(check => check.name === 'webpage_verified_response')
    .values.push(301);
  return pipeline;
}

// Separate immutable successor for pipe-mdn-gsc-sync: preserves strict /hyperframes/*
// and unregistered URL quarantine while allowing registered retired pages (inSitemap=false)
// to record GSC observations without triggering false quarantine spikes.
export function registeredGscSyncPipeline() {
  const { name, targetDatasource, definition } = structuredClone(SEO_GEO_PIPELINES[1]);
  const cleanFields = definition.steps.find(step => step.id === 'clean_gsc_fields').outputFields;
  definition.steps = definition.steps.map(step => step.id === 'quarantine_unregistered_leaked_url'
    ? {
        id: 'verify_registered_gsc_page',
        kind: 'wasm_row_transform',
        functionName: 'VerifyRegisteredWebPageGsc',
        inputFields: [...cleanFields, 'inSitemap'],
        outputFields: cleanFields,
      }
    : step);
  return { name, targetDatasource, version: '1.1.0', definition };
}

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
      watch: [{ path: [], properties: ['indexStatus', 'canonicalOk', 'pageRole', 'httpStatus', 'htmlSignalsMeasured'] }],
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
 * Dedicated disjoint SEO/GEO Change Subscription targeting the existing
 * `mdncompany-machinery-exceptions` conversation mapped in `FOUNDRY_AGENTS_SESSION_MAP` (:8787).
 * Strictly disjoint from `mdncompany-machinery-exception-wake-v1` (which watches
 * Commitment, ExternalDispatch, Opportunity, OutreachThread, SalesCollateralRequest)
 * so zero duplicate wakes occur and live in-flight tasks on v1 are never disrupted.
 */
export const SEO_GEO_CHANGE_SUBSCRIPTION = Object.freeze({
  requestId: 'mdncompany-seo-geo-machinery-wake-v1',
  conversationId: 'mdncompany-machinery-exceptions',
  types: Object.freeze(['DistributionAsset', 'GrowthHypothesis', 'WebPage']),
});

function restrictedProjectTraversal(...links) {
  return {
    op: 'traverse',
    set: {
      op: 'query',
      query: {
        type: 'Project',
        filter: { op: 'in', property: 'dataScope', values: ['client_confidential', 'executive_only'] },
      },
    },
    path: links.map(link => ({ link })),
  };
}

export const SEO_GEO_OBJECT_SETS = Object.freeze([
  {
    name: 'ActiveGrowthHypotheses',
    requestId: 'mdn-seo-geo-set-active-growth-hypotheses-v1',
    mode: 'dynamic',
    set: {
      op: 'query',
      query: {
        type: 'GrowthHypothesis',
        filter: {
          op: 'in',
          property: 'stage',
          values: ['identified', 'evidence_ready', 'pr_opened', 'pr_merged', 'deployed', 'recrawled', 'observing'],
        },
      },
    },
  },
  {
    name: 'UnindexedCoreWebPages',
    requestId: 'mdn-seo-geo-set-unindexed-core-webpages-v1',
    mode: 'dynamic',
    set: {
      op: 'query',
      query: {
        type: 'WebPage',
        filter: {
          op: 'all',
          predicates: [
            { op: 'in', property: 'pageRole', values: ['homepage', 'p1_commercial', 'decision_guide'] },
            { op: 'ne', property: 'indexStatus', value: 'indexed' },
          ],
        },
      },
    },
  },
  {
    name: 'PendingDistributionAssets',
    requestId: 'mdn-seo-geo-set-pending-distribution-assets-v1',
    mode: 'dynamic',
    set: {
      op: 'query',
      query: {
        type: 'DistributionAsset',
        where: { status: 'pending_approval' },
      },
    },
  },
  {
    name: 'ConfirmedBuyerPainSignals',
    requestId: 'mdn-seo-geo-set-confirmed-buyer-pain-signals-v1',
    mode: 'dynamic',
    set: {
      op: 'union',
      sets: [
        {
          op: 'difference',
          left: {
            op: 'difference',
            left: {
              op: 'intersection',
              sets: [
                {
                  op: 'traverse',
                  set: {
                    op: 'difference',
                    left: {
                      op: 'query',
                      query: {
                        type: 'Opportunity',
                        filter: {
                          op: 'all',
                          predicates: [
                            { op: 'in', property: 'stage', values: ['research', 'lead', 'qualified', 'proposal', 'negotiation', 'won'] },
                            { op: 'ne', property: 'confirmationState', value: 'revoked' },
                          ],
                        },
                      },
                    },
                    right: restrictedProjectTraversal('originOpportunity'),
                  },
                  path: [{ link: 'evidences' }],
                },
                {
                  op: 'query',
                  query: {
                    type: 'Evidence',
                    filter: {
                      op: 'all',
                      predicates: [
                        { op: 'in', property: 'kind', values: ['meeting_minutes', 'outreach_activity', 'confirmed_scope'] },
                        { op: 'ne', property: 'sourceSystem', value: 'social_job_leads' },
                      ],
                    },
                  },
                },
              ],
            },
            right: {
              op: 'traverse',
              set: {
                op: 'query',
                query: {
                  type: 'CommunicationIntake',
                  filter: { op: 'in', property: 'dataScope', values: ['client_confidential', 'executive_only'] },
                },
              },
              path: [{ link: 'emittedEvidence' }],
            },
          },
          right: {
            op: 'union',
            sets: [
              restrictedProjectTraversal('commitments', 'scopeEvidence'),
              restrictedProjectTraversal('originOpportunity', 'communicationIntakes', 'emittedEvidence'),
            ],
          },
        },
        {
          op: 'difference',
          left: {
            op: 'query',
            query: {
              type: 'CommunicationIntake',
              filter: {
                op: 'all',
                predicates: [
                  { op: 'in', property: 'triageState', values: ['signal_submitted', 'decision_escalated'] },
                  { op: 'ne', property: 'sourceSystem', value: 'social_job_leads' },
                  {
                    op: 'not',
                    predicate: { op: 'in', property: 'dataScope', values: ['client_confidential', 'executive_only'] },
                  },
                ],
              },
            },
          },
          right: {
            op: 'union',
            sets: [
              restrictedProjectTraversal('originOpportunity', 'communicationIntakes'),
              restrictedProjectTraversal('originOpportunity', 'evidences', 'sourceIntake'),
              restrictedProjectTraversal('commitments', 'scopeEvidence', 'sourceIntake'),
            ],
          },
        },
      ],
    },
  },
]);

export const SEO_GEO_EVALUATION_SUITE_SPEC = Object.freeze({
  name: 'MDN_SEO_GEO_Evaluation_Suite',
  requestId: 'mdn-seo-geo-eval-suite-v081',
  caseName: 'SeoGeoInvariants_v081',
  variants: Object.freeze({
    guardsAndSecurity: 'GeoGuardAndDynamicSecurity',
    batchedDeployPositive: 'BatchedDeployCompliancePositive',
    batchedDeployNegative: 'BatchedDeployDriftDetectionNegative',
  }),
});

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const keys = Object.keys(value).filter(k => value[k] !== undefined).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
}

function normalizeSetExpr(expr) {
  if (!expr || typeof expr !== 'object') return expr;
  if (expr.op === 'query' && expr.query) {
    return { ...expr, query: { where: {}, ...expr.query } };
  }
  if ((expr.op === 'union' || expr.op === 'intersection') && Array.isArray(expr.sets)) {
    return { ...expr, sets: expr.sets.map(normalizeSetExpr) };
  }
  if (expr.op === 'difference') {
    return { ...expr, left: normalizeSetExpr(expr.left), right: normalizeSetExpr(expr.right) };
  }
  if (expr.op === 'traverse' && expr.set) {
    return { ...expr, set: normalizeSetExpr(expr.set) };
  }
  return expr;
}

export async function ensureSeoGeoChangeSubscription(svc) {
  const listed = await svc('list_change_subscriptions', {});
  const items = Array.isArray(listed) ? listed : (listed?.items ?? []);
  const requiredTypes = [...SEO_GEO_CHANGE_SUBSCRIPTION.types];
  const existingCovering = items.find(sub => {
    if (sub.conversationId !== SEO_GEO_CHANGE_SUBSCRIPTION.conversationId) return false;
    const types = new Set(sub?.footprint?.types ?? []);
    return requiredTypes.every(t => types.has(t));
  });
  if (existingCovering) {
    return {
      action: 'unchanged',
      id: existingCovering.id,
      requestId: existingCovering.requestId,
      conversationId: existingCovering.conversationId,
      types: existingCovering.footprint?.types ?? requiredTypes,
      position: existingCovering.position ?? null,
    };
  }
  const created = await svc('subscribe_changes', {
    requestId: SEO_GEO_CHANGE_SUBSCRIPTION.requestId,
    conversationId: SEO_GEO_CHANGE_SUBSCRIPTION.conversationId,
    types: requiredTypes,
  });
  return {
    action: 'created',
    id: created.id,
    requestId: SEO_GEO_CHANGE_SUBSCRIPTION.requestId,
    conversationId: SEO_GEO_CHANGE_SUBSCRIPTION.conversationId,
    types: created.footprint?.types ?? requiredTypes,
    position: created.position ?? null,
  };
}

export async function ensureSeoGeoObjectSets(svc) {
  const listed = await svc('list_sets', { limit: 100 });
  const existingItems = listed?.items ?? [];
  const results = [];
  for (const spec of SEO_GEO_OBJECT_SETS) {
    const existing = existingItems.find(item => item.name === spec.name);
    let saved;
    let action;
    if (!existing) {
      saved = await svc('save_set', {
        requestId: spec.requestId,
        name: spec.name,
        mode: spec.mode,
        set: spec.set,
      });
      action = 'created';
    } else if (
      existing.mode === spec.mode &&
      stableJson(normalizeSetExpr(existing.set)) === stableJson(normalizeSetExpr(spec.set))
    ) {
      saved = existing;
      action = 'unchanged';
    } else {
      saved = await svc('save_set', {
        id: existing.id,
        revision: existing.revision,
        requestId: `${spec.requestId}-r${existing.revision + 1}`,
        name: spec.name,
        mode: spec.mode,
        set: spec.set,
      });
      action = 'updated';
    }
    const evaluated = await svc('evaluate_set', { set: { op: 'saved', id: saved.id }, limit: 100 });
    results.push({
      id: saved.id,
      name: spec.name,
      revision: saved.revision,
      action,
      memberCount: evaluated?.total ?? (evaluated?.items ?? []).length,
    });
  }
  return results;
}

export function buildSeoGeoEvaluationTrial({
  mdnOrg,
  sonicPerson,
  growthProject,
  sampleCluster,
  sampleWebPage,
  setCases = [],
  evaluatedAt = '2026-12-08T22:25:00Z',
}) {
  const evidenceMap = new Map();
  const addEvidence = obj => {
    if (!obj?.ref || !obj?.revision) return;
    evidenceMap.set(`${obj.ref.type}:${obj.ref.id}`, { object: obj.ref, revision: obj.revision });
  };
  for (const obj of [mdnOrg, sonicPerson, growthProject, sampleCluster, sampleWebPage]) {
    addEvidence(obj);
  }
  for (const item of setCases ?? []) {
    for (const ev of item.evidence ?? []) {
      if (evidenceMap.size >= 20) break;
      if (ev?.object && ev?.revision) {
        evidenceMap.set(`${ev.object.type}:${ev.object.id}`, { object: ev.object, revision: ev.revision });
      }
    }
  }

  const inputs = {
    mdnOrg: mdnOrg.ref,
    sonicPerson: sonicPerson.ref,
    growthProject: growthProject.ref,
    sampleCluster: sampleCluster.ref,
    sampleWebPage: sampleWebPage.ref,
  };

  // Variant 1: Unmeasured GEO protection + 28d Observation Window guard + Dynamic Security isolation
  const variant1Steps = [
    {
      kind: 'check',
      name: 'RejectFakeFalseOnUnmeasuredGeo',
      function: 'CanRecordGeoCitationRun',
      path: [],
      input: {
        measurementStatus: { value: 'unmeasured_auth_blocked' },
        brandMentioned: { value: false },
        citedUrls: { value: [] },
      },
      equals: false,
    },
    {
      kind: 'action',
      name: 'RecordValidUnmeasuredGeoRun',
      action: 'RecordGeoCitationRun',
      input: {
        id: { value: 'georun-20261208-chatgpt_search-eval-01' },
        name: { value: 'Eval Suite Unmeasured GEO Run' },
        platform: { value: 'chatgpt_search' },
        questionSetVersion: { value: 'eval-v081' },
        runKind: { value: 'baseline_fixed' },
        promptText: { value: 'enterprise business ontology vs RAG' },
        locale: { value: 'en' },
        region: { value: 'SG' },
        webSearchEnabled: { value: true },
        measurementStatus: { value: 'unmeasured_auth_blocked' },
        citedUrls: { value: [] },
        rawAnswerRef: { value: 'eval://geo/unmeasured-v081.txt' },
        dedupeKey: { value: 'eval-suite-unmeasured-v081' },
        cluster: { input: 'sampleCluster' },
        ownerPerson: { input: 'sonicPerson' },
      },
    },
    {
      kind: 'action',
      name: 'RegisterObservationProtectedPage',
      action: 'RegisterWebPage',
      input: {
        id: { value: 'page-en-eval-obs-guard' },
        name: { value: 'Eval Observation Protected Page' },
        url: { value: 'https://www.mandonothing.com/eval-obs-guard/' },
        path: { value: '/eval-obs-guard/' },
        locale: { value: 'en' },
        pageRole: { value: 'decision_guide' },
        contentIdentity: { value: 'architecture_guide' },
        indexStatus: { value: 'indexed' },
        observationWindowEnd: { value: '2099-01-01T00:00:00Z' },
        ownerPerson: { input: 'sonicPerson' },
      },
    },
    {
      kind: 'check',
      name: 'BlockHypothesisInObservationWindow',
      function: 'CanProposeGrowthHypothesis',
      path: [],
      input: {
        targetPage: { result: 'RegisterObservationProtectedPage' },
        cluster: { input: 'sampleCluster' },
      },
      equals: false,
    },
    {
      kind: 'check',
      name: 'AllowOverrideInObservationWindow',
      function: 'CanProposeGrowthHypothesis',
      path: [],
      input: {
        targetPage: { result: 'RegisterObservationProtectedPage' },
        cluster: { input: 'sampleCluster' },
        overrideReason: { value: 'Emergency compliance copy correction' },
      },
      equals: true,
    },
    {
      kind: 'action',
      name: 'CreateConfidentialProject',
      action: 'RegisterProject',
      input: {
        id: { value: 'proj-eval-confidential-guard' },
        name: { value: 'Eval Confidential Client Project' },
        kind: { value: 'client_delivery' },
        objective: { value: 'Verify client_confidential Dynamic Security isolation' },
        dataScope: { value: 'client_confidential' },
        businessOwnerOrg: { input: 'mdnOrg' },
        primaryOwnerPerson: { input: 'sonicPerson' },
      },
    },
    {
      kind: 'check',
      name: 'BlockConfidentialExternalDistribution',
      function: 'CanProposeExternalDistribution',
      path: [],
      input: {
        contentIdentity: { value: 'architecture_guide' },
        dataScope: { value: 'company_internal' },
        targetPage: { input: 'sampleWebPage' },
        cluster: { input: 'sampleCluster' },
        sourceObjects: { value: [{ type: 'Project', id: 'proj-eval-confidential-guard' }] },
        name: { value: 'Eval Confidential Provenance Attempt' },
      },
      equals: false,
    },
    {
      kind: 'check',
      name: 'BlockExecutiveOnlyExternalDistribution',
      function: 'CanProposeExternalDistribution',
      path: [],
      input: {
        contentIdentity: { value: 'architecture_guide' },
        dataScope: { value: 'executive_only' },
        targetPage: { input: 'sampleWebPage' },
        cluster: { input: 'sampleCluster' },
        name: { value: 'Eval Executive Only Attempt' },
      },
      equals: false,
    },
    {
      kind: 'check',
      name: 'AssertCompliantAfterGuardTests',
      function: 'CheckGrowthMachineryCompliance',
      path: ['compliant'],
      input: {},
      equals: true,
    },
  ];

  // Variant 2: Positive batched descendant deploy compliance (PR #36 + PR #38 deployed together @ 8d72c3dd)
  const variant2Steps = [
    {
      kind: 'action',
      name: 'RegisterBatchedTargetPage',
      action: 'RegisterWebPage',
      input: {
        id: { value: 'page-en-eval-batch-target' },
        name: { value: 'Eval Batched Deploy Target Page' },
        url: { value: 'https://www.mandonothing.com/eval-batch-target/' },
        path: { value: '/eval-batch-target/' },
        locale: { value: 'en' },
        pageRole: { value: 'decision_guide' },
        contentIdentity: { value: 'architecture_guide' },
        indexStatus: { value: 'indexed' },
        deployedSha: { value: '1111111aaaaaaa' },
        ownerPerson: { input: 'sonicPerson' },
      },
    },
    {
      kind: 'action',
      name: 'ProposeAncestorPr36',
      action: 'ProposeGrowthHypothesis',
      input: {
        id: { value: 'hyp-202612-eval-pr36' },
        name: { value: 'Eval Batched PR36 Ancestor' },
        hypothesis: { value: 'Verify batched deploy clears ancestor SHA drift' },
        requiredEvidenceSummary: { value: 'Eval suite synthetic PR36 baseline' },
        stage: { value: 'pr_opened' },
        project: { input: 'growthProject' },
        targetPage: { result: 'RegisterBatchedTargetPage' },
        cluster: { input: 'sampleCluster' },
        ownerPerson: { input: 'sonicPerson' },
      },
    },
    {
      kind: 'action',
      name: 'ProposeAncestorPr38',
      action: 'ProposeGrowthHypothesis',
      input: {
        id: { value: 'hyp-202612-eval-pr38' },
        name: { value: 'Eval Batched PR38 Ancestor' },
        hypothesis: { value: 'Verify batched deploy clears second ancestor SHA drift' },
        requiredEvidenceSummary: { value: 'Eval suite synthetic PR38 baseline' },
        stage: { value: 'pr_opened' },
        project: { input: 'growthProject' },
        targetPage: { result: 'RegisterBatchedTargetPage' },
        cluster: { input: 'sampleCluster' },
        ownerPerson: { input: 'sonicPerson' },
      },
    },
    {
      kind: 'action',
      name: 'MergeAncestorPr36',
      action: 'RecordGrowthPrMerged',
      input: {
        hypothesis: { result: 'ProposeAncestorPr36' },
        expectedRevision: { value: 1 },
        prUrl: { value: 'https://github.com/proerror77/man-do-nothing/pull/36' },
        mergeSha: { value: 'aa43c3a2937c1ff90973c431dd861a088d8167a6' },
        occurredAt: { value: '2026-12-08T16:08:14Z' },
      },
    },
    {
      kind: 'action',
      name: 'MergeAncestorPr38',
      action: 'RecordGrowthPrMerged',
      input: {
        hypothesis: { result: 'ProposeAncestorPr38' },
        expectedRevision: { value: 1 },
        prUrl: { value: 'https://github.com/proerror77/man-do-nothing/pull/38' },
        mergeSha: { value: '995089779c870e3b73c63c41e9202d26fd085275' },
        occurredAt: { value: '2026-12-08T20:27:44Z' },
      },
    },
    {
      kind: 'action',
      name: 'ConfirmBatchDeployPr36',
      action: 'ConfirmWebPageDeployment',
      input: {
        hypothesis: { result: 'ProposeAncestorPr36' },
        expectedRevision: { value: 2 },
        deploymentEvidenceRef: { value: 'cf-pages:090ce040-7805-4f4d-beaa-33fe5d710fb5' },
        deployedSha: { value: '8d72c3ddaa5817634bc9bfdf0816655e750c2890' },
        deployedAt: { value: '2026-12-08T22:20:37Z' },
      },
    },
    {
      kind: 'action',
      name: 'ConfirmBatchDeployPr38',
      action: 'ConfirmWebPageDeployment',
      input: {
        hypothesis: { result: 'ProposeAncestorPr38' },
        expectedRevision: { value: 2 },
        deploymentEvidenceRef: { value: 'cf-pages:090ce040-7805-4f4d-beaa-33fe5d710fb5' },
        deployedSha: { value: '8d72c3ddaa5817634bc9bfdf0816655e750c2890' },
        deployedAt: { value: '2026-12-08T22:20:37Z' },
      },
    },
    {
      kind: 'check',
      name: 'AssertZeroReleaseDrifts',
      function: 'CheckGrowthMachineryCompliance',
      path: ['totalDrifts'],
      input: {},
      equals: 0,
    },
    {
      kind: 'check',
      name: 'AssertBatchedDeployCompliant',
      function: 'CheckGrowthMachineryCompliance',
      path: ['compliant'],
      input: {},
      equals: true,
    },
  ];

  // Variant 3: Negative drift detection (un-deployed pr_merged AND rolled-back page.deployedSha mismatch)
  const variant3Steps = [
    {
      kind: 'action',
      name: 'RegisterDriftTargetPage',
      action: 'RegisterWebPage',
      input: {
        id: { value: 'page-en-eval-drift-target' },
        name: { value: 'Eval Drift Target Page' },
        url: { value: 'https://www.mandonothing.com/eval-drift-target/' },
        path: { value: '/eval-drift-target/' },
        locale: { value: 'en' },
        pageRole: { value: 'decision_guide' },
        contentIdentity: { value: 'architecture_guide' },
        indexStatus: { value: 'indexed' },
        deployedSha: { value: '1111111aaaaaaa' },
        ownerPerson: { input: 'sonicPerson' },
      },
    },
    {
      kind: 'action',
      name: 'ProposePrimaryHyp',
      action: 'ProposeGrowthHypothesis',
      input: {
        id: { value: 'hyp-202612-eval-drift-a' },
        name: { value: 'Eval Drift Detection Primary Hypothesis' },
        hypothesis: { value: 'Verify un-deployed pr_merged and rollback drift are caught' },
        requiredEvidenceSummary: { value: 'Eval suite negative drift test' },
        stage: { value: 'pr_opened' },
        project: { input: 'growthProject' },
        targetPage: { result: 'RegisterDriftTargetPage' },
        cluster: { input: 'sampleCluster' },
        ownerPerson: { input: 'sonicPerson' },
      },
    },
    {
      kind: 'action',
      name: 'MergePrimaryHyp',
      action: 'RecordGrowthPrMerged',
      input: {
        hypothesis: { result: 'ProposePrimaryHyp' },
        expectedRevision: { value: 1 },
        prUrl: { value: 'https://github.com/proerror77/man-do-nothing/pull/36' },
        mergeSha: { value: 'aa43c3a2937c1ff90973c431dd861a088d8167a6' },
        occurredAt: { value: '2026-12-08T16:08:14Z' },
      },
    },
    {
      kind: 'check',
      name: 'CatchUndeployedPrMergedDrift',
      function: 'CheckGrowthMachineryCompliance',
      path: ['compliant'],
      input: {},
      equals: false,
    },
    {
      kind: 'action',
      name: 'ConfirmPrimaryBatchDeploy',
      action: 'ConfirmWebPageDeployment',
      input: {
        hypothesis: { result: 'ProposePrimaryHyp' },
        expectedRevision: { value: 2 },
        deploymentEvidenceRef: { value: 'cf-pages:090ce040-7805-4f4d-beaa-33fe5d710fb5' },
        deployedSha: { value: '8d72c3ddaa5817634bc9bfdf0816655e750c2890' },
        deployedAt: { value: '2026-12-08T22:20:37Z' },
      },
    },
    {
      kind: 'check',
      name: 'VerifyCompliantBeforeRollback',
      function: 'CheckGrowthMachineryCompliance',
      path: ['compliant'],
      input: {},
      equals: true,
    },
    {
      kind: 'action',
      name: 'ProposeRollbackHyp',
      action: 'ProposeGrowthHypothesis',
      input: {
        id: { value: 'hyp-202612-eval-drift-rb' },
        name: { value: 'Eval Rollback Overwrite Simulation' },
        hypothesis: { value: 'Simulate page deployedSha rollback mismatch' },
        requiredEvidenceSummary: { value: 'Eval suite rollback test' },
        stage: { value: 'pr_opened' },
        project: { input: 'growthProject' },
        targetPage: { result: 'RegisterDriftTargetPage' },
        cluster: { input: 'sampleCluster' },
        ownerPerson: { input: 'sonicPerson' },
      },
    },
    {
      kind: 'action',
      name: 'MergeRollbackHyp',
      action: 'RecordGrowthPrMerged',
      input: {
        hypothesis: { result: 'ProposeRollbackHyp' },
        expectedRevision: { value: 1 },
        prUrl: { value: 'https://github.com/proerror77/man-do-nothing/pull/999' },
        mergeSha: { value: '0000000deadbeef' },
        occurredAt: { value: '2026-12-08T22:21:00Z' },
      },
    },
    {
      kind: 'action',
      name: 'OverwritePageWithRollbackSha',
      action: 'ConfirmWebPageDeployment',
      input: {
        hypothesis: { result: 'ProposeRollbackHyp' },
        expectedRevision: { value: 2 },
        deploymentEvidenceRef: { value: 'cf-pages:rollback-sim' },
        deployedSha: { value: '0000000deadbeef' },
        deployedAt: { value: '2026-12-08T22:22:00Z' },
      },
    },
    {
      kind: 'check',
      name: 'CatchRolledBackPageShaDrift',
      function: 'CheckGrowthMachineryCompliance',
      path: ['compliant'],
      input: {},
      equals: false,
    },
  ];

  const metrics = [
    {
      name: 'complianceTotalDrifts',
      function: 'CheckGrowthMachineryCompliance',
      path: ['totalDrifts'],
      input: {},
    },
    {
      name: 'totalWebPages',
      function: 'GetSeoGeoOpsOverview',
      path: ['kpis', 'totalWebPages'],
      input: {},
    },
    {
      name: 'activeGrowthHypotheses',
      function: 'GetSeoGeoOpsOverview',
      path: ['kpis', 'activeGrowthHypotheses'],
      input: {},
    },
  ];

  return {
    cases: [
      {
        name: SEO_GEO_EVALUATION_SUITE_SPEC.caseName,
        inputs,
        evaluatedAt,
        evidence: [...evidenceMap.values()],
      },
    ],
    variants: [
      { name: SEO_GEO_EVALUATION_SUITE_SPEC.variants.guardsAndSecurity, steps: variant1Steps },
      { name: SEO_GEO_EVALUATION_SUITE_SPEC.variants.batchedDeployPositive, steps: variant2Steps },
      { name: SEO_GEO_EVALUATION_SUITE_SPEC.variants.batchedDeployNegative, steps: variant3Steps },
    ],
    metrics,
  };
}

export async function ensureSeoGeoEvaluationSuite({
  svc,
  queryAll,
  activeGrowthHypothesesSetId,
  runSuite = true,
  requireSetCases = false,
  existingSuite = null,
}) {
  const [orgs, persons, projects, clusters, pages] = await Promise.all([
    queryAll({ type: 'Organization', limit: 200 }),
    queryAll({ type: 'Person', limit: 200 }),
    queryAll({ type: 'Project', limit: 200 }),
    queryAll({ type: 'BuyerIntentCluster', limit: 200 }),
    queryAll({ type: 'WebPage', limit: 200 }),
  ]);

  const mdnOrg = orgs.find(o => o.ref.id === 'org-mandonothing') ?? orgs[0];
  const sonicPerson = persons.find(p => p.ref.id === 'person-sonic') ?? persons[0];
  const growthProject = projects.find(p => p.ref.id === 'proj-mdn-website-growth') ?? projects.find(p => p.properties?.dataScope !== 'client_confidential') ?? projects[0];
  const sampleCluster = clusters.find(c => c.ref.id === 'intent-A01') ?? clusters[0];
  const sampleWebPage = pages.find(p => p.ref.id === 'page-en-home') ?? pages[0];

  if (!mdnOrg || !sonicPerson || !growthProject || !sampleCluster || !sampleWebPage) {
    throw new Error('Missing prerequisite seed objects (Organization, Person, Project, BuyerIntentCluster, WebPage) to build MDN_SEO_GEO_Evaluation_Suite');
  }

  let setCases = [];
  if (activeGrowthHypothesesSetId) {
    try {
      const fromSet = await svc('evaluation_cases_from_set', {
        set: activeGrowthHypothesesSetId,
        parameter: 'focalHypothesis',
        limit: 4,
      });
      setCases = fromSet?.cases ?? [];
    } catch (err) {
      if (requireSetCases) throw err;
      setCases = [];
    }
    if (requireSetCases && setCases.length === 0) {
      throw new Error(`Machinery Object Set ${activeGrowthHypothesesSetId} returned 0 evaluation cases for ${SEO_GEO_EVALUATION_SUITE_SPEC.name}`);
    }
  }

  const trial = buildSeoGeoEvaluationTrial({
    mdnOrg,
    sonicPerson,
    growthProject,
    sampleCluster,
    sampleWebPage,
    setCases,
  });

  const existing = existingSuite ?? ((await svc('evaluation_suites', {}))?.suites ?? []).find(
    s => s.name === SEO_GEO_EVALUATION_SUITE_SPEC.name,
  );

  let savedSuite;
  let action;
  if (!existing) {
    savedSuite = await svc('save_evaluation_suite', {
      requestId: SEO_GEO_EVALUATION_SUITE_SPEC.requestId,
      name: SEO_GEO_EVALUATION_SUITE_SPEC.name,
      ...(activeGrowthHypothesesSetId ? { machinerySet: activeGrowthHypothesesSetId } : {}),
      trial,
    });
    action = 'created';
  } else {
    savedSuite = await svc('save_evaluation_suite', {
      id: existing.id,
      revision: existing.revision,
      requestId: `${SEO_GEO_EVALUATION_SUITE_SPEC.requestId}-r${existing.revision + 1}`,
      name: SEO_GEO_EVALUATION_SUITE_SPEC.name,
      ...(activeGrowthHypothesesSetId ? { machinerySet: activeGrowthHypothesesSetId } : {}),
      trial,
    });
    action = 'updated';
  }

  let runResult = null;
  if (runSuite) {
    runResult = await svc('run_evaluation_suite', {
      id: savedSuite.id,
      revision: savedSuite.revision,
    });
  }

  const variants = (runResult?.cases ?? []).flatMap(c => c.variants ?? []);
  const passed = runSuite
    ? variants.length > 0 && variants.every(v => ['completed', 'passed'].includes(v.status) && !v.error)
    : null;

  return {
    id: savedSuite.id,
    name: SEO_GEO_EVALUATION_SUITE_SPEC.name,
    revision: savedSuite.revision,
    action,
    machinerySet: activeGrowthHypothesesSetId ?? null,
    passed,
    runId: runResult?.run ?? null,
    variants: variants.map(v => ({ name: v.name, status: v.status, metrics: v.metrics ?? null, error: v.error ?? null })),
  };
}

/**
 * Provision v0.8.1 Automate rules, Workflow, Machinery Reviews, Semantic Indexes (local or external),
 * Workshop View, Change Subscription, 3 Dynamic Object Sets, MDN_SEO_GEO_Evaluation_Suite,
 * and optional Data Connections & Pipelines against a target Foundry gateway URL.
 */
export async function activateSeoGeoOnGateway({
  gatewayUrl,
  token,
  includeExternalEmbeddings = false,
  inputDir = null,
  includeChangeSubscription = true,
  includeObjectSets = true,
  includeEvaluationSuite = true,
  runEvaluationSuite = true,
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

  async function queryAll(query) {
    const maxItems = query?.limit ?? 200;
    const pageLimit = Math.min(maxItems, 100);
    const items = [];
    let cursor;
    do {
      const res = await fetch(`${base}/ontology/query`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: {
            ...query,
            limit: pageLimit,
            ...(cursor ? { cursor } : {}),
          },
        }),
      });
      const text = await res.text();
      const data = text ? JSON.parse(text) : {};
      if (!res.ok) throw new Error(`query ${query.type} HTTP ${res.status}: ${text}`);
      items.push(...(data.items ?? []));
      cursor = data.nextCursor ?? undefined;
    } while (cursor && items.length < maxItems);
    return items.slice(0, maxItems);
  }

  // 编辑冲突策略不在这里设置：HTTP edit_policy 只接受总策略，会清空字段策略与来源优先级。
  // 字段权威策略统一由 deploy/apply-field-authority.mjs 写入。

  // 1. Workflows (saved first so object-set rules can bind workflow UUID)
  const existingWfs = (await svc('workflows', {})).items ?? [];
  const workflows = [];
  const workflowIdByName = new Map();
  for (const def of SEO_GEO_WORKFLOWS) {
    const found = existingWfs.find(w => w.name === def.name);
    let payload;
    if (!found) {
      payload = { ...def, revision: 0 };
    } else {
      const mergedProposal = def.proposal
        ? mergeProposalPreservingPublishedConfig(def.proposal, found.proposal)
        : undefined;
      payload = {
        ...def,
        ...(mergedProposal ? { proposal: mergedProposal } : {}),
        id: found.id,
        revision: found.revision,
      };
    }
    const saved = await svc('save_workflow', payload);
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

  // 7. Change Subscription covering WebPage, GrowthHypothesis, DistributionAsset
  let changeSubscription = null;
  if (includeChangeSubscription) {
    changeSubscription = await ensureSeoGeoChangeSubscription(svc);
  }

  // 8. 3 Dynamic Object Sets (ActiveGrowthHypotheses, UnindexedCoreWebPages, PendingDistributionAssets)
  let objectSets = [];
  if (includeObjectSets) {
    objectSets = await ensureSeoGeoObjectSets(svc);
  }

  // 9. MDN_SEO_GEO_Evaluation_Suite (bound to ActiveGrowthHypotheses dynamic set)
  let evaluationSuite = null;
  if (includeEvaluationSuite) {
    const activeHypsSet = objectSets.find(s => s.name === 'ActiveGrowthHypotheses');
    evaluationSuite = await ensureSeoGeoEvaluationSuite({
      svc,
      queryAll,
      activeGrowthHypothesesSetId: activeHypsSet?.id ?? null,
      runSuite: runEvaluationSuite,
    });
  }

  return {
    rules,
    workflows,
    reviews,
    semanticIndexes,
    workshopView,
    pipelines,
    changeSubscription,
    objectSets,
    evaluationSuite,
  };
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
