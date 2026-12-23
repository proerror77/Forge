// ===========================================================================
// MDNCompany v0.8.1 — SEO / GEO Growth & External Entity Module
// Strictly Additive-Only Extension (Palantir Foundry / AIP Tri-Layer Standard)
// ObjectTypes: WebPage, BuyerIntentCluster, GeoCitationRun,
//              DistributionAsset, GrowthHypothesis
// ProcessLogs: GrowthHypothesisStageLog (MDN_Growth_Closed_Loop),
//              DistributionAssetStatusLog
// DataSources: WebPageSiteCrawlSource, WebPageGscSyncSource,
//              GrowthFunnelAttributionSource
// ===========================================================================

const DATA_SCOPE_ENUM = [
  'public_safe',
  'company_internal',
  'project_restricted',
  'client_confidential',
  'executive_only',
];

const CONFIRMATION_STATE_ENUM = [
  'unconfirmed',
  'provisional',
  'confirmed',
  'superseded',
  'revoked',
];

const TIME_SERIES_REF_SCHEMA = {
  type: 'object',
  format: 'eigos-timeseries-ref',
  properties: {
    sync: { type: 'string', minLength: 1, maxLength: 80 },
    seriesId: { type: 'string', minLength: 1, maxLength: 200 },
    valueKind: { type: 'string', enum: ['numeric', 'string'] },
    unit: { type: 'string', minLength: 1, maxLength: 40 },
  },
  required: ['sync', 'seriesId'],
  additionalProperties: false,
};

function sharedProp(apiName, required = false) {
  return {
    description: 'Shared property',
    schema: {},
    required,
    sharedProperty: apiName,
  };
}

function provenanceProperties() {
  return {
    sourceSystem: sharedProp('sourceSystem', false),
    sourceId: sharedProp('sourceId', false),
    sourceVersion: sharedProp('sourceVersion', false),
    occurredAt: sharedProp('occurredAt', false),
    recordedAt: sharedProp('recordedAt', false),
    updatedAt: sharedProp('updatedAt', false),
    confirmationState: sharedProp('confirmationState', false),
  };
}

function provenanceInterfaceBinding() {
  return {
    properties: {
      sourceSystem: 'sourceSystem',
      sourceId: 'sourceId',
      sourceVersion: 'sourceVersion',
      occurredAt: 'occurredAt',
      recordedAt: 'recordedAt',
      updatedAt: 'updatedAt',
      confirmationState: 'confirmationState',
    },
    links: {},
    actions: {},
  };
}

function accountableInterfaceBinding(linkName = 'ownerPerson') {
  return {
    properties: {},
    links: { accountablePerson: linkName },
    actions: {},
  };
}

function blockableInterfaceBinding() {
  return {
    properties: { id: 'id', name: 'name' },
    links: { blockingDependencies: 'blockingDependencies' },
    actions: {
      recordBlocker: {
        action: 'RecordDependency',
        parameters: {
          id: 'id',
          name: 'name',
          kind: 'kind',
          target: 'blockedTarget',
          reason: 'reason',
          project: 'project',
          blockerOwnerPerson: 'blockerOwnerPerson',
          sourceSystem: 'sourceSystem',
          sourceId: 'sourceId',
          sourceVersion: 'sourceVersion',
          occurredAt: 'occurredAt',
          confirmationState: 'confirmationState',
        },
      },
    },
  };
}

function refParam(typeName) {
  return {
    type: 'object',
    properties: {
      type: { type: 'string', enum: [typeName] },
      id: { type: 'string', minLength: 1, maxLength: 200 },
    },
    required: ['type', 'id'],
    additionalProperties: false,
  };
}

function anyRefParam() {
  return {
    type: 'object',
    properties: {
      type: { type: 'string', minLength: 1, maxLength: 120 },
      id: { type: 'string', minLength: 1, maxLength: 200 },
    },
    required: ['type', 'id'],
    additionalProperties: false,
  };
}

function provenanceActionParams() {
  return {
    sourceSystem: { type: 'string', minLength: 1, maxLength: 200 },
    sourceId: { type: 'string', minLength: 1, maxLength: 200 },
    sourceVersion: { type: 'string', minLength: 1, maxLength: 2000 },
    occurredAt: { type: 'string', format: 'date-time' },
    confirmationState: { type: 'string', enum: CONFIRMATION_STATE_ENUM },
  };
}

function tspProp(description, metricKey, unit) {
  return {
    description,
    schema: TIME_SERIES_REF_SCHEMA,
    required: false,
    typeClasses: [
      { kind: 'metric', name: 'time-series-property' },
      { kind: 'metric', name: metricKey },
      { kind: 'domain', name: 'seo-geo' },
    ],
    renderHints: { group: 'telemetry', unit },
  };
}

// ---------------------------------------------------------------------------
// 1. ObjectTypes (5 Domain Objects)
// ---------------------------------------------------------------------------

export const seoGeoObjectTypes = [
  {
    apiName: 'WebPage',
    displayName: '官网规范页面',
    description: 'mandonothing.com 官网规范页面数字孪生，承载页面身份、索引状态、线上回读 SHA、观察期保护与 GSC/HTTP 时序指标（TSP）',
    primaryKey: 'id',
    titleProperty: 'name',
    properties: {
      id: sharedProp('id', true),
      name: sharedProp('name', true),
      url: {
        description: '规范 HTTPS 页面 URL（全站唯一）',
        schema: { type: 'string', minLength: 8, maxLength: 1000, pattern: '^https://[^\\s?#]+$' },
        required: true,
        typeClasses: [{ kind: 'identity', name: 'canonical-url' }],
        renderHints: { prominent: true, group: 'identity' },
      },
      path: {
        description: '规范站内路径（例如 /guides/business-ontology-vs-rag/）',
        schema: { type: 'string', minLength: 1, maxLength: 500, pattern: '^/' },
        required: true,
        renderHints: { prominent: true, group: 'identity' },
      },
      locale: {
        description: '页面语言区域',
        schema: { type: 'string', enum: ['en', 'zh', 'zh-Hant', 'ja'] },
        required: true,
        typeClasses: [{ kind: 'formatting', name: 'badge' }],
        renderHints: { prominent: true, badge: true, group: 'seo' },
      },
      pageRole: {
        description: '页面战略角色',
        schema: {
          type: 'string',
          enum: ['homepage', 'p1_commercial', 'decision_guide', 'p2_vertical', 'about_legal', 'embed_noindex'],
        },
        required: true,
        typeClasses: [{ kind: 'hubble', name: 'status' }, { kind: 'formatting', name: 'badge' }],
        renderHints: { prominent: true, badge: true, tone: 'status', group: 'seo' },
      },
      contentIdentity: {
        description: '内容披露身份（严禁混淆自用实践、工作流演示与获准客户案例；approved_client_case 仅限 operator 写入且须关联已确认 Evidence）',
        schema: {
          type: 'string',
          enum: [
            'brand_overview',
            'self_used_prod',
            'architecture_guide',
            'workflow_demo',
            'pilot_offer',
            'approved_client_case',
            'internal_embed',
          ],
        },
        required: true,
        typeClasses: [{ kind: 'governance', name: 'content-identity' }, { kind: 'formatting', name: 'badge' }],
        renderHints: { prominent: true, badge: true, group: 'governance' },
      },
      indexStatus: {
        description: '搜索引擎索引状态（缺测显式标 unmeasured / unknown，禁止编造）',
        schema: {
          type: 'string',
          enum: ['indexed', 'discovered_not_indexed', 'crawled_not_indexed', 'unknown', 'noindex_intended', 'unmeasured'],
        },
        required: true,
        typeClasses: [{ kind: 'hubble', name: 'status' }, { kind: 'formatting', name: 'badge' }],
        renderHints: { prominent: true, badge: true, tone: 'status', group: 'seo' },
      },
      canonicalOk: {
        description: 'Canonical 规范标签巡检是否通过（未测时省略）',
        schema: { type: 'boolean' },
        required: false,
        renderHints: { group: 'seo' },
      },
      hreflangOk: {
        description: 'Hreflang 多语互指巡检是否通过（未测时省略）',
        schema: { type: 'boolean' },
        required: false,
        renderHints: { group: 'seo' },
      },
      htmlSignalsMeasured: {
        description: '本次 HTTP 观测是否可核验 HTML 标签。为 false 时 canonicalOk、hreflangOk 的历史编辑不可作为当前结论',
        schema: { type: 'boolean' },
        required: false,
        renderHints: { group: 'seo' },
      },
      httpObservedAt: {
        description: '最近一次确认当前 HTTP 状态变化的直接 GET 时间，独立于 GSC 抓取时间',
        schema: { type: 'string', format: 'date-time' },
        required: false,
        renderHints: { group: 'seo' },
      },
      httpStatus: {
        description: '最近一次 HTTP 巡检状态码',
        schema: { type: 'integer', minimum: 100, maximum: 599 },
        required: false,
        renderHints: { group: 'seo' },
      },
      lastCrawlAt: {
        description: '搜索引擎最近一次核验抓取时间',
        schema: { type: 'string', format: 'date-time' },
        required: false,
        format: { kind: 'date', locale: 'zh-CN' },
        typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
        renderHints: { prominent: true, group: 'seo' },
      },
      deployedSha: {
        description: '线上实际回读确认的部署 Commit SHA',
        schema: { type: 'string', minLength: 7, maxLength: 64, pattern: '^[0-9a-fA-F]{7,64}$' },
        required: false,
        renderHints: { group: 'release' },
      },
      observationWindowEnd: {
        description: '28 天效果观察期截止时间（观察期内禁止未升级决策的重复改页）',
        schema: { type: 'string', format: 'date-time' },
        required: false,
        format: { kind: 'date', locale: 'zh-CN' },
        typeClasses: [{ kind: 'temporal', name: 'deadline' }],
        renderHints: { prominent: true, group: 'governance' },
      },
      dataScope: {
        description: '数据披露边界（WebPage 默认 public_safe）',
        schema: { type: 'string', enum: DATA_SCOPE_ENUM },
        required: true,
        renderHints: { badge: true, group: 'governance' },
      },
      // 5 Time Series Properties (native Foundry eigos-timeseries-ref; Foundry property keys require /^[A-Za-z][A-Za-z0-9]*$/ while seriesId & source columns preserve RFC snake_case names)
      gscImpressions7d: tspProp('GSC 7 日滚动曝光量时序指标（TSP: gsc_impressions_7d）', 'gsc_impressions_7d', 'impressions'),
      gscClicks7d: tspProp('GSC 7 日滚动点击量时序指标（TSP: gsc_clicks_7d）', 'gsc_clicks_7d', 'clicks'),
      gscAvgPosition7d: tspProp('GSC 7 日平均排名时序指标（TSP: gsc_avg_position_7d）', 'gsc_avg_position_7d', 'position'),
      gscImpressions28d: tspProp('GSC 28 日滚动曝光量时序指标（TSP: gsc_impressions_28d）', 'gsc_impressions_28d', 'impressions'),
      httpLatencyMs: tspProp('官网页面 HTTP 巡检延迟时序指标（TSP: http_latency_ms）', 'http_latency_ms', 'ms'),
      ...provenanceProperties(),
    },
    typeClasses: [
      { kind: 'domain', name: 'seo-geo' },
      { kind: 'ingestion', name: 'datasource-backed' },
      { kind: 'role', name: 'digital-twin' },
    ],
    renderHints: { prominent: true, group: 'seo-geo', icon: 'globe' },
    interfaces: {
      ProvenanceTracked: provenanceInterfaceBinding(),
      Accountable: accountableInterfaceBinding('ownerPerson'),
      Blockable: blockableInterfaceBinding(),
    },
  },
  {
    apiName: 'BuyerIntentCluster',
    displayName: '买家意图词簇',
    description: 'B2B 买家大问题与 Query Fan-Out 扇出子查询词簇，通过 N:1 主承接页基数约束从结构上杜绝页面关键词自相残杀',
    primaryKey: 'id',
    titleProperty: 'name',
    properties: {
      id: sharedProp('id', true),
      clusterCode: {
        description: '词簇唯一编号（例如 A01 / B01 / C01 / D01）',
        schema: { type: 'string', minLength: 2, maxLength: 64, pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$' },
        required: true,
        typeClasses: [{ kind: 'identity', name: 'business-code' }],
        renderHints: { prominent: true, badge: true, group: 'identity' },
      },
      name: sharedProp('name', true),
      buyerQuestion: {
        description: '买家核心业务问题（接入语义索引 BuyerIntentQuestionEmbedding）',
        schema: { type: 'string', minLength: 1, maxLength: 2000 },
        required: true,
        renderHints: { prominent: true, group: 'seo' },
      },
      locale: {
        description: '词簇覆盖语言',
        schema: { type: 'string', enum: ['en', 'zh', 'bilingual'] },
        required: true,
        renderHints: { badge: true, group: 'seo' },
      },
      intentType: {
        description: '买家意图类别',
        schema: {
          type: 'string',
          enum: [
            'alternative_comparison',
            'architecture_governance',
            'system_workflow',
            'vertical_pain',
            'pilot_scoping',
          ],
        },
        required: true,
        typeClasses: [{ kind: 'hubble', name: 'status' }, { kind: 'formatting', name: 'badge' }],
        renderHints: { prominent: true, badge: true, tone: 'status', group: 'seo' },
      },
      priority: {
        description: '词簇业务优先级',
        schema: { type: 'string', enum: ['P1', 'P2', 'backlog', 'retired'] },
        required: true,
        typeClasses: [{ kind: 'hubble', name: 'status' }, { kind: 'formatting', name: 'badge' }],
        renderHints: { prominent: true, badge: true, tone: 'status', group: 'seo' },
      },
      fanOutQueries: {
        description: 'AI 引擎扇出子查询列表（4-12 条高意图查询）',
        schema: {
          type: 'array',
          items: { type: 'string', minLength: 1, maxLength: 500 },
          minItems: 1,
          maxItems: 24,
        },
        required: true,
        renderHints: { group: 'seo' },
      },
      evidenceOrigin: {
        description: '问题来源证据类型',
        schema: {
          type: 'string',
          enum: ['crm_opportunity', 'gsc_query', 'buyer_interview', 'market_research'],
        },
        required: true,
        renderHints: { badge: true, group: 'provenance' },
      },
      searchVolumeStatus: {
        description: '搜索量测量口径（仅真实 GSC 观测切 measured，未接入实测数据源前必须保持 unmeasured 绝不填假 0）',
        schema: { type: 'string', enum: ['unmeasured', 'measured', 'gsc_observed', 'ads_observed'] },
        required: true,
        renderHints: { badge: true, group: 'telemetry' },
      },
      latestGeoCitationGapSummary: {
        description: '最近一次真实 GEO 引用观测缺口摘要（Pipeline 维护，取自 GeoCitationRun，严禁含客户机密或 PII）',
        schema: { type: 'string', minLength: 1, maxLength: 4000 },
        required: false,
        renderHints: { group: 'geo' },
      },
      gscMetricsSummary: {
        description: '词簇真实 GSC 7d/28d 观测指标聚合摘要（Pipeline 维护；无观测时省略，绝不填假 0）',
        schema: { type: 'string', minLength: 1, maxLength: 2000 },
        required: false,
        renderHints: { group: 'telemetry' },
      },
      gscImpressions7d: tspProp('词簇 GSC 7 日汇总曝光时序指标（TSP: cluster_gsc_impressions_7d）', 'cluster_gsc_impressions_7d', 'impressions'),
      gscClicks7d: tspProp('词簇 GSC 7 日汇总点击时序指标（TSP: cluster_gsc_clicks_7d）', 'cluster_gsc_clicks_7d', 'clicks'),
      gscImpressions28d: tspProp('词簇 GSC 28 日汇总曝光时序指标（TSP: cluster_gsc_impressions_28d）', 'cluster_gsc_impressions_28d', 'impressions'),
      gscClicks28d: tspProp('词簇 GSC 28 日汇总点击时序指标（TSP: cluster_gsc_clicks_28d）', 'cluster_gsc_clicks_28d', 'clicks'),
      gscAvgPosition28d: tspProp('词簇 GSC 28 日平均排名时序指标（TSP: cluster_gsc_avg_position_28d）', 'cluster_gsc_avg_position_28d', 'position'),
      dataScope: {
        description: '数据披露边界（默认 company_internal）',
        schema: { type: 'string', enum: DATA_SCOPE_ENUM },
        required: true,
        renderHints: { badge: true, group: 'governance' },
      },
      ...provenanceProperties(),
    },
    typeClasses: [
      { kind: 'domain', name: 'seo-geo' },
      { kind: 'ingestion', name: 'datasource-backed' },
      { kind: 'role', name: 'intent-taxonomy' },
    ],
    renderHints: { prominent: true, group: 'seo-geo', icon: 'target' },
    interfaces: {
      ProvenanceTracked: provenanceInterfaceBinding(),
      Accountable: accountableInterfaceBinding('ownerPerson'),
    },
  },
  {
    apiName: 'GeoCitationRun',
    displayName: 'GEO 引用观测记录',
    description: '多平台 AI 搜索引擎引用实测记录（由 BuyerIntentCluster × Platform × WebPage 关系升格为一等公民对象）；严格禁止缺测填 false/0',
    primaryKey: 'id',
    titleProperty: 'name',
    properties: {
      id: sharedProp('id', true),
      name: sharedProp('name', true),
      platform: {
        description: '被测 AI 搜索/问答平台',
        schema: {
          type: 'string',
          enum: ['chatgpt_search', 'perplexity', 'google_aio', 'bing_ai', 'doubao', 'kimi'],
        },
        required: true,
        typeClasses: [{ kind: 'hubble', name: 'status' }, { kind: 'formatting', name: 'badge' }],
        renderHints: { prominent: true, badge: true, group: 'geo' },
      },
      questionSetVersion: {
        description: '测试题集版本（例如 apac-v2 / fanout-v1）',
        schema: { type: 'string', minLength: 1, maxLength: 80 },
        required: true,
        renderHints: { prominent: true, group: 'geo' },
      },
      runKind: {
        description: '测试类别（固定题与核心复测严格分开统计，防止重复加权）',
        schema: { type: 'string', enum: ['baseline_fixed', 'core_retest', 'ad_hoc'] },
        required: true,
        renderHints: { badge: true, group: 'geo' },
      },
      promptText: {
        description: '实际提问文本',
        schema: { type: 'string', minLength: 1, maxLength: 4000 },
        required: true,
        renderHints: { group: 'geo' },
      },
      locale: {
        description: '提问语言',
        schema: { type: 'string', enum: ['en', 'zh'] },
        required: true,
        renderHints: { badge: true, group: 'geo' },
      },
      region: {
        description: '观测地区标识（例如 SG / CN / APAC）',
        schema: { type: 'string', minLength: 1, maxLength: 40 },
        required: true,
        renderHints: { group: 'geo' },
      },
      webSearchEnabled: {
        description: '本次观测是否启用实时联网检索',
        schema: { type: 'boolean' },
        required: true,
        renderHints: { group: 'geo' },
      },
      measurementStatus: {
        description: '观测测量状态（非 measured 时禁止写入任何引用布尔值）',
        schema: {
          type: 'string',
          enum: [
            'measured',
            'unmeasured_auth_blocked',
            'unmeasured_platform_unavailable',
            'unmeasured_timeout',
          ],
        },
        required: true,
        typeClasses: [{ kind: 'hubble', name: 'status' }, { kind: 'formatting', name: 'badge' }],
        renderHints: { prominent: true, badge: true, tone: 'status', group: 'geo' },
      },
      brandMentioned: {
        description: '是否提及 ManDoNothing/MDN 品牌（缺测时必须为空/省略）',
        schema: { type: 'boolean' },
        required: false,
        renderHints: { prominent: true, group: 'telemetry' },
      },
      entityAccurate: {
        description: '对 MDN 定位与产品关系的实体描述是否准确（缺测时必须为空/省略）',
        schema: { type: 'boolean' },
        required: false,
        renderHints: { group: 'telemetry' },
      },
      websiteCited: {
        description: '是否引用 mandonothing.com 官网链接（true 时 citedUrls 必须非空；缺测时省略）',
        schema: { type: 'boolean' },
        required: false,
        renderHints: { prominent: true, group: 'telemetry' },
      },
      vendorRecommended: {
        description: '是否将 MDN 列为推荐供应商/短名单（缺测时必须为空/省略）',
        schema: { type: 'boolean' },
        required: false,
        renderHints: { group: 'telemetry' },
      },
      citedUrls: {
        description: '平台实际引用的 URL 列表',
        schema: {
          type: 'array',
          items: { type: 'string', minLength: 8, maxLength: 1000 },
          maxItems: 50,
        },
        required: true,
        renderHints: { group: 'geo' },
      },
      rawAnswerRef: {
        description: '观测原始回答归档路径或对象引用',
        schema: { type: 'string', minLength: 1, maxLength: 1000 },
        required: true,
        renderHints: { group: 'provenance' },
      },
      entityGapSummary: {
        description: '本次观测发现的实体缺口或竞品差异摘要',
        schema: { type: 'string', minLength: 1, maxLength: 4000 },
        required: false,
        renderHints: { group: 'geo' },
      },
      dedupeKey: {
        description: '观测幂等去重键',
        schema: { type: 'string', minLength: 1, maxLength: 200 },
        required: true,
        typeClasses: [{ kind: 'identity', name: 'dedupe-key' }],
        renderHints: { group: 'identity' },
      },
      dataScope: {
        description: '数据披露边界（默认 company_internal）',
        schema: { type: 'string', enum: DATA_SCOPE_ENUM },
        required: true,
        renderHints: { badge: true, group: 'governance' },
      },
      ...provenanceProperties(),
    },
    typeClasses: [
      { kind: 'domain', name: 'seo-geo' },
      { kind: 'role', name: 'observation-record' },
    ],
    renderHints: { prominent: true, group: 'seo-geo', icon: 'radar' },
    interfaces: {
      ProvenanceTracked: provenanceInterfaceBinding(),
      Accountable: accountableInterfaceBinding('ownerPerson'),
    },
  },
  {
    apiName: 'DistributionAsset',
    displayName: '站外实体分发资产',
    description: 'GitHub / LinkedIn 等站外实体共现资产，对称复用 SalesCollateralRequest 治理模式，强制 Scenario 审阅与 Tier-2 ExternalDispatch 人工放行',
    primaryKey: 'id',
    titleProperty: 'name',
    properties: {
      id: sharedProp('id', true),
      name: sharedProp('name', true),
      channel: {
        description: '站外分发渠道',
        schema: {
          type: 'string',
          enum: [
            'github_repo',
            'github_release',
            'linkedin_company',
            'linkedin_founder',
            'zhihu',
            'wechat_oa',
            'youtube',
          ],
        },
        required: true,
        typeClasses: [{ kind: 'formatting', name: 'badge' }],
        renderHints: { prominent: true, badge: true, group: 'distribution' },
      },
      status: {
        description: '站外资产审批与发布核验状态',
        schema: {
          type: 'string',
          enum: ['draft', 'pending_approval', 'published', 'verified', 'retired'],
        },
        required: true,
        typeClasses: [{ kind: 'hubble', name: 'status' }, { kind: 'formatting', name: 'badge' }],
        renderHints: { prominent: true, badge: true, tone: 'status', group: 'distribution' },
      },
      locale: {
        description: '内容语言',
        schema: { type: 'string', enum: ['en', 'zh', 'bilingual'] },
        required: true,
        renderHints: { badge: true, group: 'distribution' },
      },
      contentIdentity: {
        description: '内容披露身份（严禁混淆演示/架构指南与已交付客户案例）',
        schema: {
          type: 'string',
          enum: [
            'self_used_prod',
            'architecture_guide',
            'open_reference_code',
            'workflow_demo',
            'approved_client_case',
          ],
        },
        required: true,
        typeClasses: [{ kind: 'governance', name: 'content-identity' }, { kind: 'formatting', name: 'badge' }],
        renderHints: { prominent: true, badge: true, group: 'governance' },
      },
      draftRef: {
        description: '待审草稿文档或制品引用路径',
        schema: { type: 'string', minLength: 1, maxLength: 1000 },
        required: true,
        renderHints: { group: 'distribution' },
      },
      publishedUrl: {
        description: '已核验的站外公开 URL（仅在 published/verified 且回读通过后非空）',
        schema: { type: 'string', minLength: 8, maxLength: 1000, pattern: '^https://' },
        required: false,
        renderHints: { prominent: true, group: 'distribution' },
      },
      publishedAt: {
        description: '对外发布时间',
        schema: { type: 'string', format: 'date-time' },
        required: false,
        format: { kind: 'date', locale: 'zh-CN' },
        typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
        renderHints: { prominent: true, group: 'schedule' },
      },
      utmCampaign: {
        description: '归因 UTM Campaign 标识',
        schema: { type: 'string', minLength: 1, maxLength: 200 },
        required: false,
        renderHints: { group: 'distribution' },
      },
      reviewDueAt: {
        description: 'D+14 抓取与共现复查截止时间（VerifyExternalDistribution 自动写入 publishedAt + 14d）',
        schema: { type: 'string', format: 'date-time' },
        required: false,
        format: { kind: 'date', locale: 'zh-CN' },
        typeClasses: [{ kind: 'temporal', name: 'deadline' }],
        renderHints: { prominent: true, group: 'schedule' },
      },
      verificationReceipt: {
        description: '公网回读核验回执（HTTP 状态/摘要/核验时间）',
        schema: { type: 'string', minLength: 1, maxLength: 2000 },
        required: false,
        renderHints: { group: 'provenance' },
      },
      dataScope: {
        description: '数据披露边界（草稿默认 company_internal，发布核验后可转为 public_safe；严禁包含 client_confidential）',
        schema: { type: 'string', enum: DATA_SCOPE_ENUM },
        required: true,
        renderHints: { badge: true, group: 'governance' },
      },
      ...provenanceProperties(),
    },
    typeClasses: [
      { kind: 'domain', name: 'seo-geo' },
      { kind: 'lifecycle', name: 'machinery-managed' },
      { kind: 'governance', name: 'hitl-gated' },
    ],
    renderHints: { prominent: true, group: 'seo-geo', icon: 'share-2' },
    interfaces: {
      ProvenanceTracked: provenanceInterfaceBinding(),
      Accountable: accountableInterfaceBinding('ownerPerson'),
      Blockable: blockableInterfaceBinding(),
    },
  },
  {
    apiName: 'GrowthHypothesis',
    displayName: '增长假设与闭环实验',
    description: '决策驱动的 SEO/GEO 增长假设与闭环实验，受 MDN_Growth_Closed_Loop Machinery 状态机与 28 天观察期门禁保护',
    primaryKey: 'id',
    titleProperty: 'name',
    properties: {
      id: sharedProp('id', true),
      name: sharedProp('name', true),
      hypothesis: {
        description: '结构化增长假设陈述（接入语义索引 GrowthHypothesisEmbedding）',
        schema: { type: 'string', minLength: 1, maxLength: 4000 },
        required: true,
        renderHints: { prominent: true, group: 'growth' },
      },
      stage: {
        description: 'MDN_Growth_Closed_Loop 闭环阶段',
        schema: {
          type: 'string',
          enum: [
            'identified',
            'evidence_ready',
            'pr_opened',
            'pr_merged',
            'deployed',
            'recrawled',
            'observing',
            'closed_won',
            'closed_inconclusive',
            'cancelled',
          ],
        },
        required: true,
        typeClasses: [{ kind: 'hubble', name: 'status' }, { kind: 'formatting', name: 'badge' }],
        renderHints: { prominent: true, badge: true, tone: 'status', group: 'growth' },
      },
      requiredEvidenceSummary: {
        description: '本实验立项前必须完备的核验依据摘要',
        schema: { type: 'string', minLength: 1, maxLength: 4000 },
        required: true,
        renderHints: { group: 'growth' },
      },
      prUrl: {
        description: '关联代码 PR 链接（进入 pr_merged 时必填）',
        schema: { type: 'string', minLength: 8, maxLength: 1000, pattern: '^https://' },
        required: false,
        renderHints: { prominent: true, group: 'release' },
      },
      mergeSha: {
        description: '已核验合并的 Commit SHA（进入 pr_merged 时必填）',
        schema: { type: 'string', minLength: 7, maxLength: 64, pattern: '^[0-9a-fA-F]{7,64}$' },
        required: false,
        renderHints: { group: 'release' },
      },
      mergedAt: {
        description: 'PR 合并进入主干的时间戳（用于与 deployedAt 核对部署时间线）',
        schema: { type: 'string', format: 'date-time' },
        required: false,
        format: { kind: 'date', locale: 'zh-CN' },
        typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
        renderHints: { group: 'release' },
      },
      deployedSha: {
        description: '线上回读确认生效的部署 Commit SHA（单 PR 部署等于 mergeSha；合批部署为包含该 PR 的后代部署 SHA）',
        schema: { type: 'string', minLength: 7, maxLength: 64, pattern: '^[0-9a-fA-F]{7,64}$' },
        required: false,
        renderHints: { group: 'release' },
      },
      deploymentEvidenceRef: {
        description: '线上部署回读证据引用（如 Cloudflare Pages deployment ID / 线上 URL 回读回执）',
        schema: { type: 'string', minLength: 1, maxLength: 1000 },
        required: false,
        renderHints: { group: 'release' },
      },
      deployedAt: {
        description: '线上回读确认部署生效时间',
        schema: { type: 'string', format: 'date-time' },
        required: false,
        format: { kind: 'date', locale: 'zh-CN' },
        typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
        renderHints: { prominent: true, group: 'release' },
      },
      recrawlVerifiedAt: {
        description: 'GSC 独立确认引擎重抓时间',
        schema: { type: 'string', format: 'date-time' },
        required: false,
        format: { kind: 'date', locale: 'zh-CN' },
        typeClasses: [{ kind: 'temporal', name: 'timestamp' }],
        renderHints: { prominent: true, group: 'seo' },
      },
      observationWindowEnd: {
        description: '28 天观察期结束时间（同步写入目标 WebPage）',
        schema: { type: 'string', format: 'date-time' },
        required: false,
        format: { kind: 'date', locale: 'zh-CN' },
        typeClasses: [{ kind: 'temporal', name: 'deadline' }],
        renderHints: { prominent: true, group: 'governance' },
      },
      outcomeSummary: {
        description: '实验结项结论摘要',
        schema: { type: 'string', minLength: 1, maxLength: 4000 },
        required: false,
        renderHints: { group: 'growth' },
      },
      overrideReason: {
        description: '观察期内强行覆盖改页的升级理由（必须关联 Decision）',
        schema: { type: 'string', minLength: 1, maxLength: 2000 },
        required: false,
        renderHints: { group: 'governance' },
      },
      dataScope: {
        description: '数据披露边界（默认 company_internal）',
        schema: { type: 'string', enum: DATA_SCOPE_ENUM },
        required: true,
        renderHints: { badge: true, group: 'governance' },
      },
      ...provenanceProperties(),
    },
    typeClasses: [
      { kind: 'domain', name: 'seo-geo' },
      { kind: 'lifecycle', name: 'machinery-managed' },
      { kind: 'role', name: 'accountability' },
    ],
    renderHints: { prominent: true, group: 'seo-geo', icon: 'flask-conical' },
    interfaces: {
      ProvenanceTracked: provenanceInterfaceBinding(),
      Accountable: accountableInterfaceBinding('ownerPerson'),
      Blockable: blockableInterfaceBinding(),
    },
  },
];

// ---------------------------------------------------------------------------
// 2. Explicit Cardinality-Checked LinkTypes (26 Links, incl. 3 Blockable on Dependency)
// ---------------------------------------------------------------------------

function makeLink(apiName, description, from, to, category = 'seo-geo') {
  return {
    apiName,
    description,
    typeClasses: [
      { kind: 'domain', name: 'seo-geo' },
      { kind: 'role', name: 'relationship' },
    ],
    renderHints: { prominent: true, category },
    from,
    to,
  };
}

export const seoGeoLinkTypes = [
  // WebPage links
  makeLink('WebPageAsset', '官网页面所属网站资产（N:1 → Asset）',
    { type: 'WebPage', name: 'asset', cardinality: 'one' },
    { type: 'Asset', name: 'webPages', cardinality: 'many' }),
  makeLink('WebPageOwnerPerson', '官网页面负责人（N:1 → Person）',
    { type: 'WebPage', name: 'ownerPerson', cardinality: 'one' },
    { type: 'Person', name: 'ownedWebPages', cardinality: 'many' }),
  makeLink('WebPageAlternateLocale', '官网页面多语言互指对等页（N:N → WebPage）',
    { type: 'WebPage', name: 'alternateLocales', cardinality: 'many' },
    { type: 'WebPage', name: 'alternateLocaleOf', cardinality: 'many' }),
  makeLink('WebPageEvidence', '官网页面内容披露核验依据（N:N → Evidence；approved_client_case 强制要求已确认 Evidence）',
    { type: 'WebPage', name: 'evidences', cardinality: 'many' },
    { type: 'Evidence', name: 'webPages', cardinality: 'many' }),

  // BuyerIntentCluster links
  makeLink('BuyerIntentClusterPrimaryPage', '词簇唯一主承接页（N:1 → WebPage，结构上杜绝关键词自相残杀）',
    { type: 'BuyerIntentCluster', name: 'primaryPage', cardinality: 'one' },
    { type: 'WebPage', name: 'primaryIntentClusters', cardinality: 'many' }),
  makeLink('BuyerIntentClusterSupportingPages', '词簇可选辅助支撑页（N:N → WebPage）',
    { type: 'BuyerIntentCluster', name: 'supportingPages', cardinality: 'many' },
    { type: 'WebPage', name: 'supportingIntentClusters', cardinality: 'many' }),
  makeLink('BuyerIntentClusterOriginOpportunity', '词簇脱敏来源商机（N:N → Opportunity，仅限内部访问）',
    { type: 'BuyerIntentCluster', name: 'originOpportunities', cardinality: 'many' },
    { type: 'Opportunity', name: 'buyerIntentClusters', cardinality: 'many' }),
  makeLink('BuyerIntentClusterOwnerPerson', '词簇负责人（N:1 → Person）',
    { type: 'BuyerIntentCluster', name: 'ownerPerson', cardinality: 'one' },
    { type: 'Person', name: 'ownedBuyerIntentClusters', cardinality: 'many' }),

  // GeoCitationRun links
  makeLink('GeoCitationRunCluster', 'GEO 观测所属买家意图词簇（N:1 → BuyerIntentCluster）',
    { type: 'GeoCitationRun', name: 'cluster', cardinality: 'one' },
    { type: 'BuyerIntentCluster', name: 'geoCitationRuns', cardinality: 'many' }),
  makeLink('GeoCitationRunCitedPages', 'GEO 观测中被 AI 引用的官网页面（N:N → WebPage）',
    { type: 'GeoCitationRun', name: 'citedPages', cardinality: 'many' },
    { type: 'WebPage', name: 'geoCitationRuns', cardinality: 'many' }),
  makeLink('GeoCitationRunOwnerPerson', 'GEO 观测执行/负责人（N:1 → Person）',
    { type: 'GeoCitationRun', name: 'ownerPerson', cardinality: 'one' },
    { type: 'Person', name: 'ownedGeoCitationRuns', cardinality: 'many' }),

  // DistributionAsset links (symmetric with SalesCollateralRequest)
  makeLink('DistributionAssetTargetPage', '站外分发资产回流目标官网页（N:1 → WebPage）',
    { type: 'DistributionAsset', name: 'targetPage', cardinality: 'one' },
    { type: 'WebPage', name: 'distributionAssets', cardinality: 'many' }),
  makeLink('DistributionAssetCluster', '站外分发资产服务的意图词簇（N:1 → BuyerIntentCluster）',
    { type: 'DistributionAsset', name: 'cluster', cardinality: 'one' },
    { type: 'BuyerIntentCluster', name: 'distributionAssets', cardinality: 'many' }),
  makeLink('DistributionAssetDeliverable', '站外分发资产关联的可选交付版本（N:1 → DeliverableVersion）',
    { type: 'DistributionAsset', name: 'deliverable', cardinality: 'one' },
    { type: 'DeliverableVersion', name: 'distributionAssets', cardinality: 'many' }),
  makeLink('DistributionAssetDispatch', '站外分发资产强制关联的 Tier-2 外部放行审批单（N:1 → ExternalDispatch）',
    { type: 'DistributionAsset', name: 'externalDispatch', cardinality: 'one' },
    { type: 'ExternalDispatch', name: 'distributionAssets', cardinality: 'many' }),
  makeLink('DistributionAssetOwnerPerson', '站外分发资产负责人（N:1 → Person）',
    { type: 'DistributionAsset', name: 'ownerPerson', cardinality: 'one' },
    { type: 'Person', name: 'ownedDistributionAssets', cardinality: 'many' }),

  // GrowthHypothesis links
  makeLink('GrowthHypothesisProject', '增长假设所属项目（N:1 → Project，如 proj-mdn-website-growth）',
    { type: 'GrowthHypothesis', name: 'project', cardinality: 'one' },
    { type: 'Project', name: 'growthHypotheses', cardinality: 'many' }),
  makeLink('GrowthHypothesisTargetPage', '增长假设目标官网页（N:1 → WebPage）',
    { type: 'GrowthHypothesis', name: 'targetPage', cardinality: 'one' },
    { type: 'WebPage', name: 'growthHypotheses', cardinality: 'many' }),
  makeLink('GrowthHypothesisCluster', '增长假设绑定的买家意图词簇（N:1 → BuyerIntentCluster）',
    { type: 'GrowthHypothesis', name: 'cluster', cardinality: 'one' },
    { type: 'BuyerIntentCluster', name: 'growthHypotheses', cardinality: 'many' }),
  makeLink('GrowthHypothesisEvidence', '增长假设关联的核验与上线证据（N:N → Evidence）',
    { type: 'GrowthHypothesis', name: 'evidences', cardinality: 'many' },
    { type: 'Evidence', name: 'growthHypotheses', cardinality: 'many' }),
  makeLink('GrowthHypothesisAttributedOpportunities', '增长假设归因回溯的已有 MDNCompany 商机（N:N → Opportunity）',
    { type: 'GrowthHypothesis', name: 'attributedOpportunities', cardinality: 'many' },
    { type: 'Opportunity', name: 'attributedGrowthHypotheses', cardinality: 'many' }),
  makeLink('GrowthHypothesisOwnerPerson', '增长假设负责人（N:1 → Person）',
    { type: 'GrowthHypothesis', name: 'ownerPerson', cardinality: 'one' },
    { type: 'Person', name: 'ownedGrowthHypotheses', cardinality: 'many' }),
  makeLink('GrowthHypothesisOverrideDecision', '观察期内覆盖改页所关联的升级决策（N:1 → Decision）',
    { type: 'GrowthHypothesis', name: 'overrideDecision', cardinality: 'one' },
    { type: 'Decision', name: 'overriddenGrowthHypotheses', cardinality: 'many' }),

  // 3 Additive Blockable links on existing Dependency (leaving existing 4 untouched)
  makeLink('DependencyBlockedWebPage', '阻塞目标官网页面的依赖项（N:1 → WebPage）',
    { type: 'Dependency', name: 'blockedWebPage', cardinality: 'one' },
    { type: 'WebPage', name: 'blockingDependencies', cardinality: 'many' },
    'execution'),
  makeLink('DependencyBlockedDistributionAsset', '阻塞站外分发资产的依赖项（N:1 → DistributionAsset）',
    { type: 'Dependency', name: 'blockedDistributionAsset', cardinality: 'one' },
    { type: 'DistributionAsset', name: 'blockingDependencies', cardinality: 'many' },
    'execution'),
  makeLink('DependencyBlockedGrowthHypothesis', '阻塞增长假设推进的依赖项（N:1 → GrowthHypothesis）',
    { type: 'Dependency', name: 'blockedGrowthHypothesis', cardinality: 'one' },
    { type: 'GrowthHypothesis', name: 'blockingDependencies', cardinality: 'many' },
    'execution'),
];

// ---------------------------------------------------------------------------
// 3. Machinery Process Models (MDN_Growth_Closed_Loop + DistributionAsset)
// ---------------------------------------------------------------------------

export const growthHypothesisMachinery = {
  states: [
    { name: 'identified', dwellSeconds: 604800 },
    { name: 'evidence_ready', dwellSeconds: 432000 },
    { name: 'pr_opened', dwellSeconds: 259200 },
    { name: 'pr_merged', dwellSeconds: 86400 },     // 24h -> rule-seo-merge-deploy-drift
    { name: 'deployed', dwellSeconds: 604800 },     // 7d -> rule-seo-deploy-recrawl-check
    { name: 'recrawled', dwellSeconds: 259200 },
    { name: 'observing', dwellSeconds: 2419200 },   // 28d observation window
    { name: 'closed_won', terminal: true },
    { name: 'closed_inconclusive', terminal: true },
    { name: 'cancelled', terminal: true },
  ],
  transitions: [
    { from: null, to: 'identified', action: 'ProposeGrowthHypothesis' },
    { from: null, to: 'evidence_ready', action: 'ProposeGrowthHypothesis' },
    { from: null, to: 'pr_opened', action: 'ProposeGrowthHypothesis' },
    { from: 'identified', to: 'evidence_ready', action: 'AdvanceGrowthHypothesisStage', execution: { subject: 'hypothesis' } },
    { from: 'identified', to: 'cancelled', action: 'AdvanceGrowthHypothesisStage', execution: { subject: 'hypothesis' } },
    { from: 'evidence_ready', to: 'pr_opened', action: 'AdvanceGrowthHypothesisStage', execution: { subject: 'hypothesis' } },
    { from: 'evidence_ready', to: 'pr_merged', action: 'RecordGrowthPrMerged', execution: { subject: 'hypothesis' } },
    { from: 'evidence_ready', to: 'cancelled', action: 'AdvanceGrowthHypothesisStage', execution: { subject: 'hypothesis' } },
    { from: 'pr_opened', to: 'pr_merged', action: 'RecordGrowthPrMerged', execution: { subject: 'hypothesis' } },
    { from: 'pr_opened', to: 'cancelled', action: 'AdvanceGrowthHypothesisStage', execution: { subject: 'hypothesis' } },
    { from: 'pr_merged', to: 'deployed', action: 'ConfirmWebPageDeployment', execution: { subject: 'hypothesis' } },
    { from: 'deployed', to: 'recrawled', action: 'VerifySearchRecrawl', execution: { subject: 'hypothesis' } },
    { from: 'recrawled', to: 'observing', action: 'AdvanceGrowthHypothesisStage', execution: { subject: 'hypothesis' } },
    { from: 'observing', to: 'closed_won', action: 'AdvanceGrowthHypothesisStage', execution: { subject: 'hypothesis' } },
    { from: 'observing', to: 'closed_inconclusive', action: 'AdvanceGrowthHypothesisStage', execution: { subject: 'hypothesis' } },
    { from: 'observing', to: 'cancelled', action: 'AdvanceGrowthHypothesisStage', execution: { subject: 'hypothesis' } },
  ],
  metrics: {
    node: {
      label: '增长假设数',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '项',
      colors: [
        { min: 0, color: 'green' },
        { min: 5, color: 'amber' },
        { min: 15, color: 'red' },
      ],
    },
    edge: {
      label: '闭环推进次数',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '次',
      colors: [
        { min: 0, color: 'green' },
        { min: 5, color: 'amber' },
        { min: 15, color: 'red' },
      ],
    },
  },
};

export const distributionAssetMachinery = {
  states: [
    { name: 'draft', dwellSeconds: 259200 },
    { name: 'pending_approval', dwellSeconds: 86400 },
    { name: 'published', dwellSeconds: 1209600 },   // D+14 -> rule-geo-distribution-d14-review
    { name: 'verified', terminal: true },
    { name: 'retired', terminal: true },
  ],
  transitions: [
    { from: null, to: 'draft', action: 'ProposeExternalDistribution' },
    { from: null, to: 'pending_approval', action: 'ProposeExternalDistribution' },
    { from: 'draft', to: 'pending_approval', action: 'MergeExternalDistributionProposal' },
    { from: 'draft', to: 'retired', action: 'VerifyExternalDistribution', execution: { subject: 'distributionAsset' } },
    { from: 'pending_approval', to: 'published', action: 'VerifyExternalDistribution', execution: { subject: 'distributionAsset' } },
    { from: 'published', to: 'published', action: 'VerifyExternalDistribution', execution: { subject: 'distributionAsset' } },
    { from: 'pending_approval', to: 'verified', action: 'VerifyExternalDistribution', execution: { subject: 'distributionAsset' } },
    { from: 'pending_approval', to: 'retired', action: 'VerifyExternalDistribution', execution: { subject: 'distributionAsset' } },
    { from: 'published', to: 'verified', action: 'VerifyExternalDistribution', execution: { subject: 'distributionAsset' } },
    { from: 'published', to: 'retired', action: 'VerifyExternalDistribution', execution: { subject: 'distributionAsset' } },
  ],
  metrics: {
    node: {
      label: '站外实体资产数',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '项',
      colors: [
        { min: 0, color: 'green' },
        { min: 4, color: 'amber' },
        { min: 12, color: 'red' },
      ],
    },
    edge: {
      label: '站外资产流转次数',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '次',
      colors: [
        { min: 0, color: 'green' },
        { min: 4, color: 'amber' },
        { min: 12, color: 'red' },
      ],
    },
  },
};

const WEBPAGE_ACTIVE_STATUSES = ['indexed', 'discovered_not_indexed', 'crawled_not_indexed', 'unknown', 'unmeasured'];
const WEBPAGE_ALL_STATUSES = [...WEBPAGE_ACTIVE_STATUSES, 'noindex_intended'];

export const webPageIndexStatusMachinery = {
  states: [
    { name: 'unknown', dwellSeconds: 604800 },
    { name: 'unmeasured', dwellSeconds: 604800 },
    { name: 'discovered_not_indexed', dwellSeconds: 1209600 },
    { name: 'crawled_not_indexed', dwellSeconds: 1209600 },
    { name: 'indexed', dwellSeconds: 7776000 },
    { name: 'noindex_intended', terminal: true },
  ],
  transitions: [
    ...WEBPAGE_ALL_STATUSES.map(to => ({ from: null, to })),
    ...WEBPAGE_ALL_STATUSES.map(to => ({ from: null, to, action: 'RegisterWebPage' })),
    ...WEBPAGE_ACTIVE_STATUSES.flatMap(from =>
      WEBPAGE_ALL_STATUSES.filter(to => to !== from).map(to => ({ from, to })),
    ),
    ...WEBPAGE_ACTIVE_STATUSES.map(s => ({ from: s, to: s, action: 'HandleSeoIndexRegression', execution: { subject: 'webPage' } })),
    { from: 'indexed', to: 'discovered_not_indexed', action: 'HandleSeoIndexRegression', execution: { subject: 'webPage' } },
    { from: 'indexed', to: 'crawled_not_indexed', action: 'HandleSeoIndexRegression', execution: { subject: 'webPage' } },
    { from: 'discovered_not_indexed', to: 'indexed', action: 'VerifySearchRecrawl' },
    { from: 'crawled_not_indexed', to: 'indexed', action: 'VerifySearchRecrawl' },
    { from: 'unknown', to: 'indexed', action: 'VerifySearchRecrawl' },
    { from: 'unmeasured', to: 'indexed', action: 'VerifySearchRecrawl' },
  ],
  metrics: {
    node: {
      label: '官网页面收录态数',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '页',
      colors: [
        { min: 0, color: 'green' },
        { min: 25, color: 'amber' },
        { min: 60, color: 'red' },
      ],
    },
    edge: {
      label: '收录状态流转次数',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '次',
      colors: [
        { min: 0, color: 'green' },
        { min: 10, color: 'amber' },
        { min: 30, color: 'red' },
      ],
    },
  },
};

// ---------------------------------------------------------------------------
// 4. DataSources (3 Upstream D1 Pipeline Backing Sources)
// ---------------------------------------------------------------------------

export const seoGeoDataSources = [
  {
    apiName: 'WebPageSiteCrawlSource',
    objectType: 'WebPage',
    function: 'ReadWebPageSiteCrawlSnapshot',
    properties: {
      id: 'id',
      name: 'name',
      url: 'url',
      path: 'path',
      locale: 'locale',
      pageRole: 'pageRole',
      contentIdentity: 'contentIdentity',
      indexStatus: 'indexStatus',
      canonicalOk: 'canonicalOk',
      hreflangOk: 'hreflangOk',
      httpStatus: 'httpStatus',
      httpObservedAt: 'httpObservedAt',
      htmlSignalsMeasured: 'htmlSignalsMeasured',
      dataScope: 'dataScope',
      httpLatencyMs: 'http_latency_ms',
      sourceSystem: 'sourceSystem',
      sourceId: 'sourceId',
      sourceVersion: 'sourceVersion',
      occurredAt: 'occurredAt',
    },
  },
  {
    apiName: 'WebPageGscSyncSource',
    objectType: 'WebPage',
    function: 'ReadWebPageGscSyncSnapshot',
    properties: {
      id: 'id',
      name: 'name',
      url: 'url',
      path: 'path',
      locale: 'locale',
      pageRole: 'pageRole',
      contentIdentity: 'contentIdentity',
      indexStatus: 'indexStatus',
      lastCrawlAt: 'lastCrawlAt',
      dataScope: 'dataScope',
      gscImpressions7d: 'gsc_impressions_7d',
      gscClicks7d: 'gsc_clicks_7d',
      gscAvgPosition7d: 'gsc_avg_position_7d',
      gscImpressions28d: 'gsc_impressions_28d',
      sourceSystem: 'sourceSystem',
      sourceId: 'sourceId',
      sourceVersion: 'sourceVersion',
      occurredAt: 'occurredAt',
    },
  },
  {
    apiName: 'GrowthFunnelAttributionSource',
    objectType: 'Evidence',
    function: 'ReadGrowthFunnelAttributionSnapshot',
    properties: {
      id: 'id',
      name: 'name',
      kind: 'kind',
      sourceRef: 'sourceRef',
      sourceVersion: 'sourceVersion',
      occurredAt: 'occurredAt',
      recordedAt: 'recordedAt',
      sourceSystem: 'sourceSystem',
      sourceId: 'sourceId',
      confirmationState: 'confirmationState',
      notes: 'notes',
      matchedOpportunityId: 'matchedOpportunityId',
    },
  },
  {
    apiName: 'BuyerIntentClusterRefreshSource',
    objectType: 'BuyerIntentCluster',
    function: 'ReadBuyerIntentClusterRefreshSnapshot',
    properties: {
      id: 'id',
      clusterCode: 'clusterCode',
      name: 'name',
      buyerQuestion: 'buyerQuestion',
      locale: 'locale',
      intentType: 'intentType',
      priority: 'priority',
      fanOutQueries: 'fanOutQueries',
      evidenceOrigin: 'evidenceOrigin',
      searchVolumeStatus: 'searchVolumeStatus',
      latestGeoCitationGapSummary: 'latestGeoCitationGapSummary',
      gscMetricsSummary: 'gscMetricsSummary',
      gscImpressions7d: 'cluster_gsc_impressions_7d',
      gscClicks7d: 'cluster_gsc_clicks_7d',
      gscImpressions28d: 'cluster_gsc_impressions_28d',
      gscClicks28d: 'cluster_gsc_clicks_28d',
      gscAvgPosition28d: 'cluster_gsc_avg_position_28d',
      dataScope: 'dataScope',
      sourceSystem: 'sourceSystem',
      sourceId: 'sourceId',
      sourceVersion: 'sourceVersion',
      occurredAt: 'occurredAt',
      confirmationState: 'confirmationState',
    },
  },
];

// ---------------------------------------------------------------------------
// 5. Intent-Driven Actions (8 Core RFC Actions + Scenario Merge & Support Actions)
// ---------------------------------------------------------------------------

const registerWebPageParams = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 5, maxLength: 160, pattern: '^page-(en|zh|zh-Hant|ja)-[a-z0-9-]+$' },
    name: { type: 'string', minLength: 1, maxLength: 500 },
    url: { type: 'string', minLength: 8, maxLength: 1000, pattern: '^https://[^\\s?#]+$' },
    path: { type: 'string', minLength: 1, maxLength: 500, pattern: '^/' },
    locale: { type: 'string', enum: ['en', 'zh', 'zh-Hant', 'ja'] },
    pageRole: { type: 'string', enum: ['homepage', 'p1_commercial', 'decision_guide', 'p2_vertical', 'about_legal', 'embed_noindex'] },
    contentIdentity: {
      type: 'string',
      enum: ['brand_overview', 'self_used_prod', 'architecture_guide', 'workflow_demo', 'pilot_offer', 'approved_client_case', 'internal_embed'],
    },
    indexStatus: {
      type: 'string',
      enum: ['indexed', 'discovered_not_indexed', 'crawled_not_indexed', 'unknown', 'noindex_intended', 'unmeasured'],
    },
    canonicalOk: { type: 'boolean' },
    hreflangOk: { type: 'boolean' },
    httpStatus: { type: 'integer', minimum: 100, maximum: 599 },
    lastCrawlAt: { type: 'string', format: 'date-time' },
    deployedSha: { type: 'string', minLength: 7, maxLength: 64, pattern: '^[0-9a-fA-F]{7,64}$' },
    observationWindowEnd: { type: 'string', format: 'date-time' },
    dataScope: { type: 'string', enum: DATA_SCOPE_ENUM },
    asset: refParam('Asset'),
    ownerPerson: refParam('Person'),
    alternateLocales: { type: 'array', items: refParam('WebPage'), maxItems: 10 },
    evidences: { type: 'array', items: refParam('Evidence'), maxItems: 20 },
    ...provenanceActionParams(),
  },
  required: ['id', 'name', 'url', 'path', 'locale', 'pageRole', 'contentIdentity', 'ownerPerson'],
  additionalProperties: false,
};

const registerBuyerIntentClusterParams = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 4, maxLength: 160, pattern: '^intent-[A-Za-z0-9][A-Za-z0-9._-]*$' },
    clusterCode: { type: 'string', minLength: 2, maxLength: 64, pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$' },
    name: { type: 'string', minLength: 1, maxLength: 500 },
    buyerQuestion: { type: 'string', minLength: 1, maxLength: 2000 },
    locale: { type: 'string', enum: ['en', 'zh', 'bilingual'] },
    intentType: {
      type: 'string',
      enum: ['alternative_comparison', 'architecture_governance', 'system_workflow', 'vertical_pain', 'pilot_scoping'],
    },
    priority: { type: 'string', enum: ['P1', 'P2', 'backlog', 'retired'] },
    fanOutQueries: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 500 }, minItems: 1, maxItems: 24 },
    evidenceOrigin: { type: 'string', enum: ['crm_opportunity', 'gsc_query', 'buyer_interview', 'market_research'] },
    searchVolumeStatus: { type: 'string', enum: ['unmeasured', 'measured', 'gsc_observed', 'ads_observed'] },
    dataScope: { type: 'string', enum: DATA_SCOPE_ENUM },
    primaryPage: refParam('WebPage'),
    supportingPages: { type: 'array', items: refParam('WebPage'), maxItems: 20 },
    originOpportunities: { type: 'array', items: refParam('Opportunity'), maxItems: 20 },
    ownerPerson: refParam('Person'),
    ...provenanceActionParams(),
  },
  required: ['id', 'clusterCode', 'name', 'buyerQuestion', 'locale', 'intentType', 'priority', 'fanOutQueries', 'evidenceOrigin', 'primaryPage', 'ownerPerson'],
  additionalProperties: false,
};

const proposeGrowthHypothesisParams = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 6, maxLength: 160, pattern: '^hyp-[0-9]{6}-[a-z0-9-]+$' },
    name: { type: 'string', minLength: 1, maxLength: 500 },
    hypothesis: { type: 'string', minLength: 1, maxLength: 4000 },
    requiredEvidenceSummary: { type: 'string', minLength: 1, maxLength: 4000 },
    stage: { type: 'string', enum: ['identified', 'evidence_ready', 'pr_opened'] },
    project: refParam('Project'),
    targetPage: refParam('WebPage'),
    cluster: refParam('BuyerIntentCluster'),
    ownerPerson: refParam('Person'),
    evidences: { type: 'array', items: refParam('Evidence'), maxItems: 20 },
    overrideReason: { type: 'string', minLength: 1, maxLength: 2000 },
    overrideDecision: refParam('Decision'),
    dataScope: { type: 'string', enum: DATA_SCOPE_ENUM },
    ...provenanceActionParams(),
  },
  required: ['id', 'name', 'hypothesis', 'requiredEvidenceSummary', 'project', 'targetPage', 'cluster', 'ownerPerson'],
  additionalProperties: false,
};

const advanceGrowthHypothesisStageParams = {
  type: 'object',
  properties: {
    hypothesis: refParam('GrowthHypothesis'),
    expectedRevision: { type: 'integer', minimum: 1 },
    stage: {
      type: 'string',
      enum: ['evidence_ready', 'pr_opened', 'observing', 'closed_won', 'closed_inconclusive', 'cancelled'],
    },
    outcomeSummary: { type: 'string', minLength: 1, maxLength: 4000 },
    prUrl: { type: 'string', minLength: 8, maxLength: 1000, pattern: '^https://' },
  },
  required: ['hypothesis', 'expectedRevision', 'stage'],
  additionalProperties: false,
};

const recordGrowthPrMergedParams = {
  type: 'object',
  properties: {
    hypothesis: refParam('GrowthHypothesis'),
    expectedRevision: { type: 'integer', minimum: 1 },
    prUrl: { type: 'string', minLength: 8, maxLength: 1000, pattern: '^https://' },
    mergeSha: { type: 'string', minLength: 7, maxLength: 64, pattern: '^[0-9a-fA-F]{7,64}$' },
    sourceVersion: { type: 'string', minLength: 1, maxLength: 2000 },
    occurredAt: { type: 'string', format: 'date-time' },
  },
  required: ['hypothesis', 'expectedRevision', 'prUrl', 'mergeSha'],
  additionalProperties: false,
};

const confirmWebPageDeploymentParams = {
  type: 'object',
  properties: {
    hypothesis: refParam('GrowthHypothesis'),
    expectedRevision: { type: 'integer', minimum: 1 },
    deploymentEvidenceRef: { type: 'string', minLength: 1, maxLength: 1000 },
    deployedSha: { type: 'string', minLength: 7, maxLength: 64, pattern: '^[0-9a-fA-F]{7,64}$' },
    deployedAt: { type: 'string', format: 'date-time' },
    verificationNote: { type: 'string', minLength: 1, maxLength: 2000 },
  },
  required: ['hypothesis', 'expectedRevision', 'deploymentEvidenceRef', 'deployedSha'],
  additionalProperties: false,
};

const verifySearchRecrawlParams = {
  type: 'object',
  properties: {
    hypothesis: refParam('GrowthHypothesis'),
    expectedRevision: { type: 'integer', minimum: 1 },
    recrawlVerifiedAt: { type: 'string', format: 'date-time' },
    observationWindowDays: { type: 'integer', minimum: 28, maximum: 90 },
  },
  required: ['hypothesis', 'expectedRevision'],
  additionalProperties: false,
};

const recordGeoCitationRunParams = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 10, maxLength: 180, pattern: '^georun-[0-9]{8}-[a-z0-9_]+-[A-Za-z0-9_-]+-[0-9]+$' },
    name: { type: 'string', minLength: 1, maxLength: 500 },
    platform: { type: 'string', enum: ['chatgpt_search', 'perplexity', 'google_aio', 'bing_ai', 'doubao', 'kimi'] },
    questionSetVersion: { type: 'string', minLength: 1, maxLength: 80 },
    runKind: { type: 'string', enum: ['baseline_fixed', 'core_retest', 'ad_hoc'] },
    promptText: { type: 'string', minLength: 1, maxLength: 4000 },
    locale: { type: 'string', enum: ['en', 'zh'] },
    region: { type: 'string', minLength: 1, maxLength: 40 },
    webSearchEnabled: { type: 'boolean' },
    measurementStatus: {
      type: 'string',
      enum: ['measured', 'unmeasured_auth_blocked', 'unmeasured_platform_unavailable', 'unmeasured_timeout'],
    },
    brandMentioned: { type: ['boolean', 'null'] },
    entityAccurate: { type: ['boolean', 'null'] },
    websiteCited: { type: ['boolean', 'null'] },
    vendorRecommended: { type: ['boolean', 'null'] },
    citedUrls: { type: 'array', items: { type: 'string', minLength: 8, maxLength: 1000 }, maxItems: 50 },
    rawAnswerRef: { type: 'string', minLength: 1, maxLength: 1000 },
    entityGapSummary: { type: 'string', minLength: 1, maxLength: 4000 },
    dedupeKey: { type: 'string', minLength: 1, maxLength: 200 },
    cluster: refParam('BuyerIntentCluster'),
    citedPages: { type: 'array', items: refParam('WebPage'), maxItems: 30 },
    ownerPerson: refParam('Person'),
    dataScope: { type: 'string', enum: DATA_SCOPE_ENUM },
    ...provenanceActionParams(),
  },
  required: [
    'id', 'name', 'platform', 'questionSetVersion', 'runKind', 'promptText',
    'locale', 'region', 'webSearchEnabled', 'measurementStatus',
    'rawAnswerRef', 'dedupeKey', 'cluster', 'ownerPerson',
  ],
  additionalProperties: false,
};

const proposeExternalDistributionParams = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 6, maxLength: 160, pattern: '^dist-[a-z0-9_]+-[a-z0-9-]+$' },
    name: { type: 'string', minLength: 1, maxLength: 500 },
    channel: {
      type: 'string',
      enum: ['github_repo', 'github_release', 'linkedin_company', 'linkedin_founder', 'zhihu', 'wechat_oa', 'youtube'],
    },
    locale: { type: 'string', enum: ['en', 'zh', 'bilingual'] },
    contentIdentity: {
      type: 'string',
      enum: ['self_used_prod', 'architecture_guide', 'open_reference_code', 'workflow_demo', 'approved_client_case'],
    },
    draftRef: { type: 'string', minLength: 1, maxLength: 1000 },
    draftSummary: { type: 'string', minLength: 1, maxLength: 4000 },
    utmCampaign: { type: 'string', minLength: 1, maxLength: 200 },
    targetPage: refParam('WebPage'),
    cluster: refParam('BuyerIntentCluster'),
    ownerPerson: refParam('Person'),
    deliverable: refParam('DeliverableVersion'),
    sourceObjects: { type: 'array', items: anyRefParam(), maxItems: 30 },
    dataScope: { type: 'string', enum: DATA_SCOPE_ENUM },
    ...provenanceActionParams(),
  },
  required: ['id', 'name', 'channel', 'locale', 'contentIdentity', 'draftRef', 'targetPage', 'cluster', 'ownerPerson'],
  additionalProperties: false,
};

const verifyExternalDistributionParams = {
  type: 'object',
  properties: {
    distributionAsset: refParam('DistributionAsset'),
    expectedRevision: { type: 'integer', minimum: 1 },
    publishedUrl: { type: 'string', minLength: 8, maxLength: 1000, pattern: '^https://' },
    publishedAt: { type: 'string', format: 'date-time' },
    verificationReceipt: { type: 'string', minLength: 1, maxLength: 2000 },
    targetStatus: { type: 'string', enum: ['published', 'verified'] },
    reviewDays: { type: 'integer', minimum: 7, maximum: 90 },
  },
  required: ['distributionAsset', 'expectedRevision', 'publishedUrl', 'verificationReceipt'],
  additionalProperties: false,
};

const reconcileGrowthFunnelAttributionParams = {
  type: 'object',
  properties: {
    hypothesis: refParam('GrowthHypothesis'),
    opportunity: refParam('Opportunity'),
    evidence: refParam('Evidence'),
    inquiryId: { type: 'string', minLength: 1, maxLength: 200 },
  },
  required: ['hypothesis', 'opportunity', 'inquiryId'],
  additionalProperties: false,
};

const handleSeoIndexRegressionParams = {
  type: 'object',
  properties: {
    webPage: refParam('WebPage'),
    project: refParam('Project'),
    blockerOwnerPerson: refParam('Person'),
    reason: { type: 'string', minLength: 1, maxLength: 2000 },
  },
  required: ['webPage'],
  additionalProperties: false,
};

const handleSeoPipelineAuthStaleParams = {
  type: 'object',
  properties: {
    dependencyId: { type: 'string', minLength: 1, maxLength: 80, pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$' },
    pipelineName: { type: 'string', minLength: 1, maxLength: 120 },
    reason: { type: 'string', minLength: 1, maxLength: 2000 },
    project: refParam('Project'),
    blockedTarget: anyRefParam(),
    blockerOwnerPerson: refParam('Person'),
  },
  required: ['pipelineName', 'reason'],
  additionalProperties: false,
};

export const seoGeoActionTypes = [
  {
    apiName: 'RegisterWebPage',
    description: '登记新上线或拟建的官网规范页面；强制校验规范 HTTPS URL、contentIdentity 必填，且 approved_client_case 仅限 operator 权限并关联已确认 Evidence',
    typeClasses: [{ kind: 'domain', name: 'seo-geo' }, { kind: 'action-kind', name: 'registration' }],
    renderHints: { prominent: true, category: 'seo-geo' },
    parameters: registerWebPageParams,
    objectParameters: { ownerPerson: 'Person' },
    submissionCriteria: [
      {
        function: 'CanRegisterWebPage',
        arguments: {
          url: { parameter: 'url' },
          path: { parameter: 'path' },
          contentIdentity: { parameter: 'contentIdentity' },
          evidences: { parameter: 'evidences' },
          dataScope: { parameter: 'dataScope' },
        },
        message: '页面登记前置校验未通过：需提供规范 HTTPS URL、合法 contentIdentity；approved_client_case 仅限 operator 身份且必须关联已确认 Evidence',
      },
    ],
    function: 'RegisterWebPage',
  },
  {
    apiName: 'RegisterBuyerIntentCluster',
    description: '登记买家大问题与 Query Fan-Out 词簇，强制绑定唯一主承接页（BuyerIntentClusterPrimaryPage）以杜绝关键词自相残杀',
    typeClasses: [{ kind: 'domain', name: 'seo-geo' }, { kind: 'action-kind', name: 'registration' }],
    renderHints: { prominent: true, category: 'seo-geo' },
    parameters: registerBuyerIntentClusterParams,
    objectParameters: { primaryPage: 'WebPage', ownerPerson: 'Person' },
    submissionCriteria: [],
    function: 'RegisterBuyerIntentCluster',
  },
  {
    apiName: 'ProposeGrowthHypothesis',
    description: '基于买家意图词簇发起页面优化或新建假设；若目标页仍在 28 天 observationWindowEnd 观察期内，无 overrideReason 与升级 Decision 时强制拒绝',
    typeClasses: [{ kind: 'domain', name: 'seo-geo' }, { kind: 'action-kind', name: 'registration' }],
    renderHints: { prominent: true, category: 'seo-geo' },
    parameters: proposeGrowthHypothesisParams,
    objectParameters: { project: 'Project', targetPage: 'WebPage', cluster: 'BuyerIntentCluster', ownerPerson: 'Person' },
    submissionCriteria: [
      {
        function: 'CanProposeGrowthHypothesis',
        arguments: {
          targetPage: { parameter: 'targetPage' },
          cluster: { parameter: 'cluster' },
          overrideReason: { parameter: 'overrideReason' },
          overrideDecision: { parameter: 'overrideDecision' },
        },
        message: '增长假设立项前置校验未通过：必须绑定 BuyerIntentCluster，且目标页面处于 28 天观察期保护内时须提供 overrideReason 并升级 Decision',
      },
    ],
    function: 'ProposeGrowthHypothesis',
  },
  {
    apiName: 'AdvanceGrowthHypothesisStage',
    description: '推进增长假设非发布/非重抓的合法阶段转换（identified → evidence_ready → pr_opened；recrawled → observing → closed_won/closed_inconclusive/cancelled），禁止绕过 PR 合并、部署回读与重抓核验门禁',
    typeClasses: [{ kind: 'domain', name: 'seo-geo' }, { kind: 'action-kind', name: 'lifecycle' }],
    renderHints: { prominent: true, category: 'seo-geo' },
    parameters: advanceGrowthHypothesisStageParams,
    objectParameters: { hypothesis: 'GrowthHypothesis' },
    submissionCriteria: [
      {
        function: 'CanAdvanceGrowthHypothesisStage',
        arguments: {
          hypothesis: { parameter: 'hypothesis' },
          stage: { parameter: 'stage' },
        },
        message: '不允许的增长假设阶段转换（pr_merged/deployed/recrawled 必须通过各自专用核验 Action 执行）',
      },
    ],
    function: 'AdvanceGrowthHypothesisStage',
  },
  {
    apiName: 'RecordGrowthPrMerged',
    description: '记录经核验的增长改动 PR 合并（prUrl 与 mergeSha 必填；仅允许从 evidence_ready 或 pr_opened → pr_merged）',
    typeClasses: [{ kind: 'domain', name: 'seo-geo' }, { kind: 'action-kind', name: 'lifecycle' }],
    renderHints: { prominent: true, category: 'seo-geo' },
    parameters: recordGrowthPrMergedParams,
    objectParameters: { hypothesis: 'GrowthHypothesis' },
    submissionCriteria: [
      {
        function: 'CanRecordGrowthPrMerged',
        arguments: {
          hypothesis: { parameter: 'hypothesis' },
          prUrl: { parameter: 'prUrl' },
          mergeSha: { parameter: 'mergeSha' },
        },
        message: 'PR 合并记录未满足门禁：状态须为 evidence_ready 或 pr_opened，且 prUrl 与 mergeSha 合法必填',
      },
    ],
    function: 'RecordGrowthPrMerged',
  },
  {
    apiName: 'ConfirmWebPageDeployment',
    description: '传入线上 HTTP/SHA 回读证据确认部署生效（仅允许 pr_merged → deployed），并同步刷新目标 WebPage.deployedSha',
    typeClasses: [{ kind: 'domain', name: 'seo-geo' }, { kind: 'action-kind', name: 'verification' }],
    renderHints: { prominent: true, category: 'seo-geo' },
    parameters: confirmWebPageDeploymentParams,
    objectParameters: { hypothesis: 'GrowthHypothesis' },
    submissionCriteria: [
      {
        function: 'CanConfirmWebPageDeployment',
        arguments: {
          hypothesis: { parameter: 'hypothesis' },
          deploymentEvidenceRef: { parameter: 'deploymentEvidenceRef' },
          deployedSha: { parameter: 'deployedSha' },
        },
        message: '部署确认门禁未通过：状态须为 pr_merged，且必须提供线上 HTTP/SHA 回读证据引用与合法 deployedSha',
      },
    ],
    function: 'ConfirmWebPageDeployment',
  },
  {
    apiName: 'VerifySearchRecrawl',
    description: '独立核实搜索引擎重抓（校验 WebPage.lastCrawlAt >= deployedAt 且 indexStatus == indexed；仅允许 deployed → recrawled）并写入 28 天观察期保护 observationWindowEnd',
    typeClasses: [{ kind: 'domain', name: 'seo-geo' }, { kind: 'action-kind', name: 'verification' }],
    renderHints: { prominent: true, category: 'seo-geo' },
    parameters: verifySearchRecrawlParams,
    objectParameters: { hypothesis: 'GrowthHypothesis' },
    submissionCriteria: [
      {
        function: 'CanVerifySearchRecrawl',
        arguments: {
          hypothesis: { parameter: 'hypothesis' },
        },
        message: '搜索引擎重抓核验未通过：状态须为 deployed，且目标页须满足 indexStatus == indexed 与 lastCrawlAt >= deployedAt',
      },
    ],
    function: 'VerifySearchRecrawl',
  },
  {
    apiName: 'RecordGeoCitationRun',
    description: '录入一次真实多平台 GEO 观测；当 measurementStatus != measured 时严格拒绝任何非空引用布尔值（严禁缺测填 false/0）；websiteCited == true 时强制 citedUrls 非空',
    typeClasses: [{ kind: 'domain', name: 'seo-geo' }, { kind: 'action-kind', name: 'observation' }],
    renderHints: { prominent: true, category: 'seo-geo' },
    parameters: recordGeoCitationRunParams,
    objectParameters: { cluster: 'BuyerIntentCluster', ownerPerson: 'Person' },
    submissionCriteria: [
      {
        function: 'CanRecordGeoCitationRun',
        arguments: {
          measurementStatus: { parameter: 'measurementStatus' },
          brandMentioned: { parameter: 'brandMentioned' },
          entityAccurate: { parameter: 'entityAccurate' },
          websiteCited: { parameter: 'websiteCited' },
          vendorRecommended: { parameter: 'vendorRecommended' },
          citedUrls: { parameter: 'citedUrls' },
        },
        message: 'GEO 观测数据口径校验失败：缺测状态严禁填写非空布尔值或 citedUrls；websiteCited=true 时必须提供非空 citedUrls',
      },
    ],
    function: 'RecordGeoCitationRun',
  },
  {
    apiName: 'ProposeExternalDistribution',
    description: '在隔离 Scenario 中起草 GitHub / LinkedIn 站外实体资产；严格校验溯源不含任何 client_confidential / executive_only 对象，自动创建 DistributionAsset(pending_approval) + Tier-2 ExternalDispatch（零自动外发）',
    typeClasses: [
      { kind: 'domain', name: 'seo-geo' },
      { kind: 'action-kind', name: 'registration' },
      { kind: 'governance', name: 'hitl-gated' },
    ],
    renderHints: { prominent: true, category: 'seo-geo', confirmRequired: true },
    parameters: proposeExternalDistributionParams,
    objectParameters: { targetPage: 'WebPage', cluster: 'BuyerIntentCluster', ownerPerson: 'Person' },
    submissionCriteria: [
      {
        function: 'CanProposeExternalDistribution',
        arguments: {
          contentIdentity: { parameter: 'contentIdentity' },
          dataScope: { parameter: 'dataScope' },
          targetPage: { parameter: 'targetPage' },
          cluster: { parameter: 'cluster' },
          sourceObjects: { parameter: 'sourceObjects' },
          name: { parameter: 'name' },
          draftSummary: { parameter: 'draftSummary' },
        },
        message: '站外分发安全隔离门禁未通过：严禁包含 client_confidential/executive_only 溯源对象或未脱敏敏感信息；approved_client_case 仅限 operator 授权',
      },
    ],
    function: 'ProposeExternalDistribution',
  },
  {
    apiName: 'MergeExternalDistributionProposal',
    description: '将经独立审阅人批准的站外实体分发 Scenario 提案原子合并至 MDNCompany 实盘账本（含 DistributionAsset 与 Tier-2 ExternalDispatch 外发审批单）',
    typeClasses: [
      { kind: 'domain', name: 'seo-geo' },
      { kind: 'action-kind', name: 'scenario-merge' },
      { kind: 'governance', name: 'hitl-gated' },
      { kind: 'governance', name: 'operator-exclusive' },
    ],
    renderHints: { prominent: true, category: 'seo-geo', confirmRequired: true },
    parameters: {
      type: 'object',
      properties: {
        targetPage: refParam('WebPage'),
        scenarioId: { type: 'string', format: 'uuid' },
        revision: { type: 'integer', minimum: 1 },
      },
      required: ['targetPage', 'scenarioId', 'revision'],
      additionalProperties: false,
    },
    objectParameters: { targetPage: 'WebPage' },
    submissionCriteria: [],
    rules: [
      {
        op: 'applyScenario',
        scenario: { parameter: 'scenarioId' },
        expectedRevision: { parameter: 'revision' },
        objectTypes: ['DistributionAsset', 'ExternalDispatch', 'DeliverableVersion', 'Evidence'],
        linkTypes: [
          'DistributionAssetTargetPage',
          'DistributionAssetCluster',
          'DistributionAssetDeliverable',
          'DistributionAssetDispatch',
          'DistributionAssetOwnerPerson',
          'ExternalDispatchOwner',
        ],
      },
    ],
    result: { type: 'OntologyScenario', id: { parameter: 'scenarioId' } },
  },
  {
    apiName: 'VerifyExternalDistribution',
    description: '站外内容获批发布后回填并核验公网 URL（校验关联 ExternalDispatch 已批准且回读回执非空），自动写入 D+14 复查日期 reviewDueAt = publishedAt + 14d',
    typeClasses: [{ kind: 'domain', name: 'seo-geo' }, { kind: 'action-kind', name: 'verification' }],
    renderHints: { prominent: true, category: 'seo-geo' },
    parameters: verifyExternalDistributionParams,
    objectParameters: { distributionAsset: 'DistributionAsset' },
    submissionCriteria: [
      {
        function: 'CanVerifyExternalDistribution',
        arguments: {
          distributionAsset: { parameter: 'distributionAsset' },
          publishedUrl: { parameter: 'publishedUrl' },
          verificationReceipt: { parameter: 'verificationReceipt' },
        },
        message: '站外发布核验门禁未通过：关联 ExternalDispatch 必须已获批准（approved/dispatched），且须提供合法 HTTPS publishedUrl 与回读回执',
      },
    ],
    function: 'VerifyExternalDistribution',
  },
  {
    apiName: 'ReconcileGrowthFunnelAttribution',
    description: '由 pipe-mdn-crm-funnel-link 驱动：仅更新 GrowthHypothesisAttributedOpportunities 归因链接指向已有 MDNCompany.Opportunity，不自建第二套 CRM',
    typeClasses: [{ kind: 'domain', name: 'seo-geo' }, { kind: 'action-kind', name: 'reconciliation' }],
    renderHints: { category: 'seo-geo' },
    parameters: reconcileGrowthFunnelAttributionParams,
    objectParameters: { hypothesis: 'GrowthHypothesis', opportunity: 'Opportunity' },
    submissionCriteria: [],
    function: 'ReconcileGrowthFunnelAttribution',
  },
  {
    apiName: 'HandleSeoIndexRegression',
    description: 'Automate rule-seo-index-regression 动作：当核心商业页/首页/决策页失去 indexed 状态或 canonicalOk=false 时，幂等打开/更新去重 Dependency 并指向阻塞页面',
    typeClasses: [{ kind: 'domain', name: 'seo-geo' }, { kind: 'action-kind', name: 'automation' }],
    renderHints: { category: 'seo-geo' },
    parameters: handleSeoIndexRegressionParams,
    objectParameters: { webPage: 'WebPage' },
    submissionCriteria: [],
    function: 'HandleSeoIndexRegression',
  },
  {
    apiName: 'HandleSeoPipelineAuthStale',
    description: 'Automate rule-seo-pipeline-auth-stale 动作：当 pipe-mdn-gsc-sync 失败或 TSP 滞后 > 48h 时，幂等更新单条去重 Dependency(dep-gsc-oauth)，绝不重复建新告警',
    typeClasses: [{ kind: 'domain', name: 'seo-geo' }, { kind: 'action-kind', name: 'automation' }],
    renderHints: { category: 'seo-geo' },
    parameters: handleSeoPipelineAuthStaleParams,
    // Foundry requires every named object parameter. These two references are optional.
    objectParameters: {},
    submissionCriteria: [],
    function: 'HandleSeoPipelineAuthStale',
  },
];

// ---------------------------------------------------------------------------
// 6. FunctionTypes (Mutation Handlers, Guards, Validators, Pipeline Readers & Ops Queries)
// ---------------------------------------------------------------------------

function mutationFn(apiName, description, parameters, returnsType) {
  return {
    apiName,
    description,
    parameters,
    returns: returnsType
      ? refParam(returnsType)
      : { type: 'object', additionalProperties: true },
    typeClasses: [{ kind: 'domain', name: 'seo-geo' }, { kind: 'function-kind', name: 'action-handler' }],
    renderHints: { category: 'mutation' },
    edits: true,
  };
}

function guardFn(apiName, description, properties) {
  return {
    apiName,
    description,
    parameters: { type: 'object', properties, required: [], additionalProperties: false },
    returns: { type: 'boolean' },
    typeClasses: [{ kind: 'domain', name: 'seo-geo' }, { kind: 'function-kind', name: 'submission-guard' }],
    renderHints: { category: 'validation' },
    edits: false,
  };
}

function readerFn(apiName, description) {
  return {
    apiName,
    description,
    parameters: {
      type: 'object',
      properties: {
        items: { type: 'array', items: { type: 'object' }, maxItems: 1000 },
      },
      required: [],
      additionalProperties: false,
    },
    returns: {
      type: 'object',
      properties: {
        sourceSystem: { type: 'string', minLength: 1, maxLength: 200 },
        items: { type: 'array', items: { type: 'object' } },
      },
      required: ['sourceSystem', 'items'],
      additionalProperties: false,
    },
    typeClasses: [{ kind: 'function-kind', name: 'datasource-reader' }, { kind: 'domain', name: 'seo-geo' }],
    renderHints: { category: 'ingestion' },
  };
}

function queryFn(apiName, description, properties = {}) {
  return {
    apiName,
    description,
    parameters: { type: 'object', properties, required: [], additionalProperties: false },
    returns: { type: 'object', additionalProperties: true },
    typeClasses: [{ kind: 'domain', name: 'seo-geo' }, { kind: 'function-kind', name: 'query' }],
    renderHints: { prominent: true, category: 'seo-geo' },
    edits: false,
  };
}

export const seoGeoFunctionTypes = [
  {
    apiName: 'VerifyRegisteredWebPageCrawl',
    description: '核验已登记站点的直连 HTTP 观测，阻断过期、冒名、未测和非法恢复',
    parameters: { type: 'object', additionalProperties: true },
    returns: { type: 'object', additionalProperties: true },
    typeClasses: [{ kind: 'function-kind', name: 'pipeline-transform' }],
    renderHints: { category: 'ingestion' },
  },
  {
    apiName: 'VerifyRegisteredWebPageGsc',
    description: '核验 GSC 同步行归属：保留已登记退役页面而不误判泄漏，继续阻断未登记与 /hyperframes/* 泄漏 URL',
    parameters: { type: 'object', additionalProperties: true },
    returns: { type: 'object', additionalProperties: true },
    typeClasses: [{ kind: 'function-kind', name: 'pipeline-transform' }],
    renderHints: { category: 'ingestion' },
  },
  // Action handlers
  mutationFn('RegisterWebPage', '登记官网规范页面与初始 TSP 引用', registerWebPageParams, 'WebPage'),
  mutationFn('RegisterBuyerIntentCluster', '登记买家意图词簇与唯一主承接页链接', registerBuyerIntentClusterParams, 'BuyerIntentCluster'),
  mutationFn('ProposeGrowthHypothesis', '创建增长假设并执行观察期保护与决策升级', proposeGrowthHypothesisParams, 'GrowthHypothesis'),
  mutationFn('AdvanceGrowthHypothesisStage', '推进增长假设合法非核验阶段', advanceGrowthHypothesisStageParams, 'GrowthHypothesis'),
  mutationFn('RecordGrowthPrMerged', '记录增长改动 PR 合并', recordGrowthPrMergedParams, 'GrowthHypothesis'),
  mutationFn('ConfirmWebPageDeployment', '回读线上确认部署并刷新 WebPage.deployedSha', confirmWebPageDeploymentParams, 'GrowthHypothesis'),
  mutationFn('VerifySearchRecrawl', '独立核实搜索引擎重抓并写入 28 天观察期', verifySearchRecrawlParams, 'GrowthHypothesis'),
  mutationFn('RecordGeoCitationRun', '录入真实 GEO 观测记录', recordGeoCitationRunParams, 'GeoCitationRun'),
  mutationFn('ProposeExternalDistribution', '起草站外分发资产并暂存 Tier-2 ExternalDispatch', proposeExternalDistributionParams, 'DistributionAsset'),
  mutationFn('VerifyExternalDistribution', '回填核验站外发布 URL 并写入 D+14 复查时间', verifyExternalDistributionParams, 'DistributionAsset'),
  mutationFn('ReconcileGrowthFunnelAttribution', '更新 GrowthHypothesisAttributedOpportunities 归因链接', reconcileGrowthFunnelAttributionParams, 'GrowthHypothesis'),
  mutationFn('HandleSeoIndexRegression', '处理核心页面索引回退并幂等打开去重 Dependency', handleSeoIndexRegressionParams, 'Dependency'),
  mutationFn('HandleSeoPipelineAuthStale', '处理 GSC Pipeline 凭据过期/滞后并幂等更新 dep-gsc-oauth', handleSeoPipelineAuthStaleParams, 'Dependency'),

  // Submission Criteria Guards
  guardFn('CanRegisterWebPage', '校验官网页面登记前置条件与 approved_client_case 权限/已确认 Evidence 门禁', {
    url: { type: 'string' },
    path: { type: 'string' },
    contentIdentity: { type: 'string' },
    evidences: { type: 'array', items: refParam('Evidence') },
    dataScope: { type: 'string' },
  }),
  guardFn('CanProposeGrowthHypothesis', '校验增长假设词簇绑定与目标页 28 天观察期保护门禁', {
    targetPage: refParam('WebPage'),
    cluster: refParam('BuyerIntentCluster'),
    overrideReason: { type: 'string' },
    overrideDecision: refParam('Decision'),
  }),
  guardFn('CanAdvanceGrowthHypothesisStage', '校验增长假设非发布/非重抓合法状态转换', {
    hypothesis: refParam('GrowthHypothesis'),
    stage: { type: 'string' },
  }),
  guardFn('CanRecordGrowthPrMerged', '校验 PR 合并前置状态与参数合法性', {
    hypothesis: refParam('GrowthHypothesis'),
    prUrl: { type: 'string' },
    mergeSha: { type: 'string' },
  }),
  guardFn('CanConfirmWebPageDeployment', '校验线上部署确认前置状态与回读证据引用', {
    hypothesis: refParam('GrowthHypothesis'),
    deploymentEvidenceRef: { type: 'string' },
    deployedSha: { type: 'string' },
  }),
  guardFn('CanVerifySearchRecrawl', '校验搜索引擎重抓核验前置条件（indexStatus==indexed & lastCrawlAt>=deployedAt）', {
    hypothesis: refParam('GrowthHypothesis'),
  }),
  guardFn('CanRecordGeoCitationRun', '校验 GEO 观测口径（缺测禁止填布尔值；websiteCited=true 须 citedUrls 非空）', {
    measurementStatus: { type: 'string' },
    brandMentioned: { type: ['boolean', 'null'] },
    entityAccurate: { type: ['boolean', 'null'] },
    websiteCited: { type: ['boolean', 'null'] },
    vendorRecommended: { type: ['boolean', 'null'] },
    citedUrls: { type: 'array', items: { type: 'string' } },
  }),
  guardFn('CanProposeExternalDistribution', '校验站外分发动态安全边界（零 client_confidential/executive_only 溯源）', {
    contentIdentity: { type: 'string' },
    dataScope: { type: 'string' },
    targetPage: refParam('WebPage'),
    cluster: refParam('BuyerIntentCluster'),
    sourceObjects: { type: 'array', items: anyRefParam() },
    name: { type: 'string' },
    draftSummary: { type: 'string' },
  }),
  guardFn('CanVerifyExternalDistribution', '校验站外发布核验前置条件（关联 ExternalDispatch 已批准且 URL/回执合法）', {
    distributionAsset: refParam('DistributionAsset'),
    publishedUrl: { type: 'string' },
    verificationReceipt: { type: 'string' },
  }),

  // Scenario Proposal Validator
  queryFn('ValidateExternalDistributionProposal', '校验站外分发 Scenario 提案完整性（DistributionAsset=pending_approval、Tier-2 ExternalDispatch 已暂存、零保密泄露）', {
    distributionAsset: refParam('DistributionAsset'),
    targetPage: refParam('WebPage'),
  }),

  // Pipeline Snapshot Readers (4)
  readerFn('ReadWebPageSiteCrawlSnapshot', 'D1 Pipeline Backing DataSource 读取器：用于 pipe-mdn-site-crawl 官网巡检快照摄入'),
  readerFn('ReadWebPageGscSyncSnapshot', 'D1 Pipeline Backing DataSource 读取器：用于 pipe-mdn-gsc-sync GSC 索引与时序快照摄入'),
  readerFn('ReadGrowthFunnelAttributionSnapshot', 'D1 Pipeline Backing DataSource 读取器：用于 pipe-mdn-crm-funnel-link 商机归因摄入'),
  readerFn('ReadBuyerIntentClusterRefreshSnapshot', 'D1 Pipeline Backing DataSource 读取器：用于 pipe-mdn-intent-cluster-refresh 买家意图词簇增量刷新'),

  // Pipeline Row Transform for pipe-mdn-intent-cluster-refresh
  {
    apiName: 'ResolveIntentClusterRefreshRow',
    description: 'D1 Pipeline 确定性三源买家意图词簇归并变换：按精确 fanOutQueries → BuyerIntentClusterPrimaryPage 路径反查 → 同语种语义相似度 >= 0.86 单一归并至既有词簇，未归并高信号词或 CRM 高频脱敏痛点生成 provisional 候选簇，严格执行 Field Authority 与零 PII/机密泄露',
    parameters: { type: 'object', additionalProperties: true },
    returns: { type: 'object', additionalProperties: true },
    typeClasses: [{ kind: 'function-kind', name: 'pipeline-transform' }, { kind: 'domain', name: 'seo-geo' }],
    renderHints: { category: 'ingestion' },
    edits: false,
  },

  // Read-Only Workshop & GEO Ops Queries (8)
  queryFn('SynthesizeIntentClusterPainSignals', '只读汇总 ConfirmedBuyerPainSignals（活跃商机 Evidence + 高信号非噪声 CommunicationIntake 脱敏痛点）与 GeoCitationRun 引用缺口，生成零 PII、零 client_confidential 泄露的候选词簇与缺口摘要', {
    minPainFrequency: { type: 'integer', minimum: 1, maximum: 50 },
    referenceTime: { type: 'string', format: 'date-time' },
  }),
  queryFn('GetSeoGeoOpsOverview', '读取 MDN Search & GEO Ops 驾驶舱汇总（已索引规范页数、活跃增长假设、商机归因数、GEO 实测率不含缺测、待审站外资产与合规漂移告警）', {
    referenceTime: { type: 'string', format: 'date-time' },
  }),
  queryFn('ListWebPages', '按语言、角色、索引状态或内容身份查询官网规范页面列表', {
    locale: { type: 'string', enum: ['en', 'zh', 'zh-Hant', 'ja'] },
    pageRole: { type: 'string', enum: ['homepage', 'p1_commercial', 'decision_guide', 'p2_vertical', 'about_legal', 'embed_noindex'] },
    indexStatus: { type: 'string', enum: ['indexed', 'discovered_not_indexed', 'crawled_not_indexed', 'unknown', 'noindex_intended', 'unmeasured'] },
  }),
  queryFn('ListBuyerIntentClusters', '按优先级、意图类型或语言查询买家意图词簇与主承接页映射', {
    priority: { type: 'string', enum: ['P1', 'P2', 'backlog', 'retired'] },
    intentType: { type: 'string', enum: ['alternative_comparison', 'architecture_governance', 'system_workflow', 'vertical_pain', 'pilot_scoping'] },
    locale: { type: 'string', enum: ['en', 'zh', 'bilingual'] },
  }),
  queryFn('ListGeoCitationRuns', '查询多平台 GEO 引用观测记录，固定题与核心复测分开汇总，缺测单独列示绝不计入 0% 引用率', {
    platform: { type: 'string', enum: ['chatgpt_search', 'perplexity', 'google_aio', 'bing_ai', 'doubao', 'kimi'] },
    runKind: { type: 'string', enum: ['baseline_fixed', 'core_retest', 'ad_hoc'] },
    measurementStatus: { type: 'string', enum: ['measured', 'unmeasured_auth_blocked', 'unmeasured_platform_unavailable', 'unmeasured_timeout'] },
  }),
  queryFn('ListDistributionAssets', '查询站外实体分发资产及关联 Tier-2 ExternalDispatch 审批状态', {
    channel: { type: 'string', enum: ['github_repo', 'github_release', 'linkedin_company', 'linkedin_founder', 'zhihu', 'wechat_oa', 'youtube'] },
    status: { type: 'string', enum: ['draft', 'pending_approval', 'published', 'verified', 'retired'] },
  }),
  queryFn('ListGrowthHypotheses', '查询 MDN_Growth_Closed_Loop 增长假设列表及各阶段瓶颈计数', {
    stage: {
      type: 'string',
      enum: ['identified', 'evidence_ready', 'pr_opened', 'pr_merged', 'deployed', 'recrawled', 'observing', 'closed_won', 'closed_inconclusive', 'cancelled'],
    },
  }),
  queryFn('CheckGrowthMachineryCompliance', '运行 MDN_Growth_Closed_Loop 4 类合规漂移检测：发布漂移（release_drift）、声称漂移（claim_drift）、回执漂移（receipt_drift）与口径漂移（metric_definition_drift）', {
    referenceTime: { type: 'string', format: 'date-time' },
  }),
];
