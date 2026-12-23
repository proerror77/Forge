// ===========================================================================
// Module 4: Life Operations (P2 Modular Personal Domain Pack)
// Core Objects: Subscription, MediaWatchItem
// Grounded in real personal operational pipelines:
// - Recurring subscriptions / billing alerts (~/.hermes/state/subs-ledger.json + Gmail)
// - Tracked media shows (~/tools/quark-tracker/shows.json + Quark tracker jobs)
// ===========================================================================

import {
  CLS_PERSONAL_PRIVATE,
  accessScopeSchema,
  basisKindSchema,
  bool,
  choices,
  key,
  longText,
  nonNegInt,
  prop,
  record,
  ref,
  revision,
  sharedProp,
  shortText,
  statusGuard,
  stringArray,
  text,
  timestamp,
} from './foundation.mjs';

export const subscriptionStatusSchema = choices(
  'active',
  'watch',
  'cancel_pending',
  'payment_failed',
  'paused',
  'cancelled',
  'resolved',
);
export const SUBSCRIPTION_TERMINAL_STATUSES = new Set(['cancelled', 'resolved']);
const NON_TERMINAL_SUB_STATUSES = subscriptionStatusSchema.enum.filter(
  s => !SUBSCRIPTION_TERMINAL_STATUSES.has(s),
);

export const subscriptionPrioritySchema = choices('P0', 'P1', 'P2', 'normal');

export const mediaKindSchema = choices(
  'tv_series',
  'variety',
  'anime',
  'movie',
  'documentary',
);

export const mediaWatchStatusSchema = choices(
  'tracking',
  'paused',
  'completed',
  'dropped',
);

export const lifeOperationsObjectTypes = [
  {
    apiName: 'Subscription',
    displayName: '个人订阅与周期账单（Subscription）',
    description: '个人持续性订阅、基础设施账单与周期性付款义务；追踪续费状态、扣费失败告警、待取消队列与用户静音策略，实现 EvidencedRecord 证据溯源',
    primaryKey: 'id',
    titleProperty: 'title',
    bitemporal: true,
    groups: ['LifeOperations'],
    properties: {
      id: sharedProp('id', true),
      title: sharedProp('title', true),
      dedupeKey: sharedProp('dedupeKey', true),
      serviceName: prop('订阅服务或账单主体名称', shortText, true),
      status: prop(
        '订阅运行状态（active 正常续费 / watch 观察核对 / cancel_pending 待取消 / payment_failed 扣费失败 / paused 已暂停 / cancelled 已取消 / resolved 已了结）',
        subscriptionStatusSchema,
        true,
      ),
      priority: prop('处理优先级（P0 / P1 / P2 / normal）', subscriptionPrioritySchema, true),
      amount: prop('结构化账单金额（数值，可选；与 amountText 并存以支持聚合查询）', { type: 'number', minimum: 0 }, false),
      currency: prop('结构化账单币种代码（如 USD / CNY / HKD）', { type: 'string', minLength: 1, maxLength: 16 }, false),
      nextDueAt: prop('结构化下期扣款或到期时间（ISO-8601）', timestamp, false, {
        valueType: { name: 'IsoTimestamp', version: '1.0.0' },
      }),
      amountText: prop('账单金额与币种描述', shortText, false),
      billingCycle: prop('计费周期（如 月付 / 年付 / 按量计费）', shortText, false),
      nextDueText: prop('下期扣款或到期时间说明', shortText, false),
      lastPaidText: prop('最近一次成功付款记录', shortText, false),
      paymentMethod: prop('扣款或付款方式（如 Alipay / Stripe / 信用卡）', shortText, false),
      muted: prop('是否已按用户明确指示静音告警', bool, true),
      mutePattern: prop('Gmail 扣费邮件自动静音匹配规则', shortText, false),
      muteReason: prop('静音原因说明', text, false),
      why: prop('当前状态背景与原因说明', longText, false, {
        classification: CLS_PERSONAL_PRIVATE,
      }),
      recommendedAction: prop('建议执行的处理动作', text, false),
      basisKind: prop('状态判断依据类型', basisKindSchema, false),
      accessScope: sharedProp('accessScope', true),
      recordedAt: sharedProp('recordedAt', true),
      updatedAt: sharedProp('updatedAt', true),
    },
    interfaces: {
      EvidencedRecord: {
        properties: {
          id: 'id',
          title: 'title',
          basisKind: 'basisKind',
          accessScope: 'accessScope',
          updatedAt: 'updatedAt',
        },
        links: { supportedBy: 'evidence' },
        actions: {},
      },
    },
  },
  {
    apiName: 'MediaWatchItem',
    displayName: '个人追剧与媒体追踪（MediaWatchItem）',
    description: '个人在追或已完结/停追的剧集与综艺条目（对接夸克追剧追踪器），记录追踪开关、归档路径、追踪季数与入库进度',
    primaryKey: 'id',
    titleProperty: 'title',
    bitemporal: true,
    groups: ['LifeOperations'],
    properties: {
      id: sharedProp('id', true),
      title: sharedProp('title', true),
      dedupeKey: sharedProp('dedupeKey', true),
      originalTitle: prop('英文名或原始片名', shortText, false),
      mediaKind: prop('媒体类型（剧集 / 综艺 / 动漫 / 电影 / 纪录片）', mediaKindSchema, true),
      watchStatus: prop('追踪状态（tracking 追踪中 / paused 暂停 / completed 已完结 / dropped 已停追删除）', mediaWatchStatusSchema, true),
      isTracking: prop('自动化追踪器是否继续巡检并转存新集', bool, true),
      driveBasePath: prop('网盘归档根目录路径', text, false),
      trackedSeasons: prop('当前追踪季号列表', stringArray, false),
      currentProgress: prop('当前入库或观看进度摘要', shortText, false),
      notes: prop('排期、复用源与追踪备注', longText, false, {
        classification: CLS_PERSONAL_PRIVATE,
      }),
      basisKind: prop('条目建立依据类型', basisKindSchema, false),
      accessScope: sharedProp('accessScope', true),
      recordedAt: sharedProp('recordedAt', true),
      updatedAt: sharedProp('updatedAt', true),
    },
    interfaces: {
      EvidencedRecord: {
        properties: {
          id: 'id',
          title: 'title',
          basisKind: 'basisKind',
          accessScope: 'accessScope',
          updatedAt: 'updatedAt',
        },
        links: { supportedBy: 'evidence' },
        actions: {},
      },
    },
  },
];

export const lifeOperationsLinkTypes = [
  {
    apiName: 'SubscriptionSupportedByEvidence',
    description: '支撑订阅状态、扣费失败或付款确认的邮件/对话证据',
    from: { type: 'Subscription', name: 'evidence', cardinality: 'many' },
    to: { type: 'Evidence', name: 'supportedSubscriptions', cardinality: 'many' },
    properties: {
      supportRole: prop('证据用途（billing_notice / payment_failed / payment_confirmed / user_mute）', shortText, false),
    },
  },
  {
    apiName: 'SubscriptionConcernsMatter',
    description: '订阅服务所支撑的个人事项或基础设施项目',
    from: { type: 'Subscription', name: 'matter', cardinality: 'one' },
    to: { type: 'Matter', name: 'subscriptions', cardinality: 'many' },
  },
  {
    apiName: 'MediaWatchItemLinkedPreference',
    description: '追剧条目关联的个人媒体/内容偏好',
    from: { type: 'MediaWatchItem', name: 'relatedPreferences', cardinality: 'many' },
    to: { type: 'Preference', name: 'watchedMedia', cardinality: 'many' },
  },
  {
    apiName: 'MediaWatchItemSupportedByEvidence',
    description: '支撑追剧条目登记或状态变更的来源证据',
    from: { type: 'MediaWatchItem', name: 'evidence', cardinality: 'many' },
    to: { type: 'Evidence', name: 'supportedMediaWatchItems', cardinality: 'many' },
    properties: {
      supportRole: prop('证据用途（discovery / progress_update / user_decision）', shortText, false),
    },
  },
];

export const lifeOperationsFunctionTypes = [
  {
    apiName: 'ListSubscriptions',
    description: '查询个人订阅与周期账单台账（支持按状态、待处理队列与静音过滤，返回活跃静音邮件匹配规则）',
    parameters: record(
      {
        status: subscriptionStatusSchema,
        includeMuted: bool,
        attentionOnly: bool,
      },
      ['status', 'includeMuted', 'attentionOnly'],
    ),
    returns: record({
      count: nonNegInt,
      attentionCount: nonNegInt,
      mutedPatterns: stringArray,
      items: { type: 'array', items: { type: 'object' } },
    }),
    dependencies: {
      objectTypes: ['Subscription', 'Matter'],
      linkTypes: ['SubscriptionConcernsMatter'],
    },
  },
  {
    apiName: 'ListMediaWatchItems',
    description: '查询个人追剧与媒体追踪列表（支持只看在追条目或按状态过滤）',
    parameters: record(
      {
        trackingOnly: bool,
        watchStatus: mediaWatchStatusSchema,
      },
      ['trackingOnly', 'watchStatus'],
    ),
    returns: record({
      count: nonNegInt,
      trackingCount: nonNegInt,
      items: { type: 'array', items: { type: 'object' } },
    }),
    dependencies: {
      objectTypes: ['MediaWatchItem'],
    },
  },
];

export const lifeOperationsActionTypes = [
  {
    apiName: 'UpsertSubscription',
    description: '登记或幂等更新一项个人订阅/周期账单（支持设置计费周期、金额、静音规则与关联事项）',
    parameters: record(
      {
        dedupeKey: key,
        serviceName: shortText,
        status: subscriptionStatusSchema,
        priority: subscriptionPrioritySchema,
        amount: { type: 'number', minimum: 0 },
        currency: { type: 'string', minLength: 1, maxLength: 16 },
        nextDueAt: timestamp,
        amountText: shortText,
        billingCycle: shortText,
        nextDueText: shortText,
        lastPaidText: shortText,
        paymentMethod: shortText,
        muted: bool,
        mutePattern: shortText,
        muteReason: text,
        why: longText,
        recommendedAction: text,
        basisKind: basisKindSchema,
        accessScope: accessScopeSchema,
        matter: ref('Matter'),
        evidenceRefs: { type: 'array', items: ref('Evidence'), maxItems: 20 },
      },
      [
        'status',
        'priority',
        'amount',
        'currency',
        'nextDueAt',
        'amountText',
        'billingCycle',
        'nextDueText',
        'lastPaidText',
        'paymentMethod',
        'muted',
        'mutePattern',
        'muteReason',
        'why',
        'recommendedAction',
        'basisKind',
        'accessScope',
        'matter',
        'evidenceRefs',
      ],
    ),
    objectParameters: { matter: 'Matter' },
    objectListParameters: { evidenceRefs: 'Evidence' },
    submissionCriteria: [],
    function: 'UpsertSubscriptionImpl',
  },
  {
    apiName: 'FlagSubscriptionPaymentFailure',
    description: '将某项订阅标记为扣费失败/欠费预警（payment_failed），提升优先级并记录建议处理动作',
    parameters: record(
      {
        subscription: ref('Subscription'),
        expectedRevision: revision,
        failureDetail: text,
        recommendedAction: text,
        priority: subscriptionPrioritySchema,
        evidenceRefs: { type: 'array', items: ref('Evidence'), maxItems: 20 },
      },
      ['recommendedAction', 'priority', 'evidenceRefs'],
    ),
    objectParameters: { subscription: 'Subscription' },
    objectListParameters: { evidenceRefs: 'Evidence' },
    submissionCriteria: [
      statusGuard(
        'subscription',
        ['active', 'watch', 'cancel_pending', 'payment_failed', 'paused'],
        '已取消或已了结的订阅不可标记为扣费失败',
      ),
    ],
    function: 'FlagSubscriptionPaymentFailureImpl',
  },
  {
    apiName: 'RequestSubscriptionCancellation',
    description: '将某项订阅转入待取消状态（cancel_pending），记录取消理由与后续动作',
    parameters: record(
      {
        subscription: ref('Subscription'),
        expectedRevision: revision,
        reason: text,
        recommendedAction: text,
        priority: subscriptionPrioritySchema,
      },
      ['recommendedAction', 'priority'],
    ),
    objectParameters: { subscription: 'Subscription' },
    submissionCriteria: [
      statusGuard(
        'subscription',
        ['active', 'watch', 'payment_failed', 'paused'],
        '仅运行中、观察中、扣费失败或暂停的订阅可转入待取消队列',
      ),
    ],
    function: 'RequestSubscriptionCancellationImpl',
  },
  {
    apiName: 'MuteSubscriptionAlerts',
    description: '按本人指示静音或取消静音某项订阅提醒，并可登记对应的邮件静音匹配规则',
    parameters: record(
      {
        subscription: ref('Subscription'),
        expectedRevision: revision,
        muted: bool,
        mutePattern: shortText,
        reason: text,
      },
      ['mutePattern', 'reason'],
    ),
    objectParameters: { subscription: 'Subscription' },
    submissionCriteria: [],
    function: 'MuteSubscriptionAlertsImpl',
  },
  {
    apiName: 'ResolveSubscription',
    description: '将订阅状态流转为已了结（resolved）、已取消（cancelled）、已暂停（paused）或恢复正常（active）',
    parameters: record(
      {
        subscription: ref('Subscription'),
        expectedRevision: revision,
        nextStatus: choices('resolved', 'cancelled', 'paused', 'active'),
        resolutionNote: text,
        lastPaidText: shortText,
        muted: bool,
        evidenceRefs: { type: 'array', items: ref('Evidence'), maxItems: 20 },
      },
      ['lastPaidText', 'muted', 'evidenceRefs'],
    ),
    objectParameters: { subscription: 'Subscription' },
    objectListParameters: { evidenceRefs: 'Evidence' },
    submissionCriteria: [
      statusGuard(
        'subscription',
        NON_TERMINAL_SUB_STATUSES,
        '已取消或已了结的终态订阅不可再流转状态',
      ),
    ],
    function: 'ResolveSubscriptionImpl',
  },
  {
    apiName: 'UpsertMediaWatchItem',
    description: '登记或幂等更新一项个人追剧/媒体追踪条目（含网盘目录、追踪季号、开关状态与备注）',
    parameters: record(
      {
        dedupeKey: key,
        title: shortText,
        originalTitle: shortText,
        mediaKind: mediaKindSchema,
        watchStatus: mediaWatchStatusSchema,
        isTracking: bool,
        driveBasePath: text,
        trackedSeasons: stringArray,
        currentProgress: shortText,
        notes: longText,
        basisKind: basisKindSchema,
        accessScope: accessScopeSchema,
        relatedPreferenceRefs: { type: 'array', items: ref('Preference'), maxItems: 10 },
        evidenceRefs: { type: 'array', items: ref('Evidence'), maxItems: 20 },
      },
      [
        'originalTitle',
        'mediaKind',
        'watchStatus',
        'isTracking',
        'driveBasePath',
        'trackedSeasons',
        'currentProgress',
        'notes',
        'basisKind',
        'accessScope',
        'relatedPreferenceRefs',
        'evidenceRefs',
      ],
    ),
    objectParameters: {},
    objectListParameters: {
      relatedPreferenceRefs: 'Preference',
      evidenceRefs: 'Evidence',
    },
    submissionCriteria: [],
    function: 'UpsertMediaWatchItemImpl',
  },
  {
    apiName: 'UpdateMediaWatchStatus',
    description: '更新追剧条目的追踪状态（tracking / paused / completed / dropped），同步更新 isTracking 开关与进度备注',
    parameters: record(
      {
        mediaItem: ref('MediaWatchItem'),
        expectedRevision: revision,
        watchStatus: mediaWatchStatusSchema,
        currentProgress: shortText,
        notes: longText,
      },
      ['currentProgress', 'notes'],
    ),
    objectParameters: { mediaItem: 'MediaWatchItem' },
    submissionCriteria: [
      statusGuard(
        'mediaItem',
        ['tracking', 'paused'],
        '已完成或已弃追的终态媒体条目不可再流转状态',
      ),
    ],
    function: 'UpdateMediaWatchStatusImpl',
  },
];

export const subscriptionMachinery = {
  states: subscriptionStatusSchema.enum.map(name => ({
    name,
    ...(SUBSCRIPTION_TERMINAL_STATUSES.has(name)
      ? { terminal: true }
      : {
          dwellSeconds:
            name === 'payment_failed'
              ? 86400
              : name === 'cancel_pending'
                ? 259200
                : 2592000,
        }),
  })),
  transitions: [
    ...subscriptionStatusSchema.enum.map(to => ({ from: null, to, action: 'UpsertSubscription' })),
    ...NON_TERMINAL_SUB_STATUSES.flatMap(from =>
      subscriptionStatusSchema.enum.map(to => ({ from, to, action: 'UpsertSubscription' })),
    ),
    ...NON_TERMINAL_SUB_STATUSES.map(from => ({
      from,
      to: 'payment_failed',
      action: 'FlagSubscriptionPaymentFailure',
      execution: { subject: 'subscription' },
    })),
    ...['active', 'watch', 'payment_failed', 'paused'].map(from => ({
      from,
      to: 'cancel_pending',
      action: 'RequestSubscriptionCancellation',
      execution: { subject: 'subscription' },
    })),
    ...NON_TERMINAL_SUB_STATUSES.flatMap(from =>
      ['resolved', 'cancelled', 'paused', 'active'].map(to => ({
        from,
        to,
        action: 'ResolveSubscription',
        execution: { subject: 'subscription' },
      })),
    ),
  ],
  metrics: {
    node: {
      label: '订阅台账数',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '项',
      colors: [{ min: 0, color: 'green' }, { min: 15, color: 'amber' }, { min: 30, color: 'red' }],
    },
    edge: {
      label: '订阅状态流转',
      aggregation: { op: 'count' },
      decimals: 0,
      unit: '次',
      colors: [{ min: 0, color: 'green' }, { min: 5, color: 'amber' }, { min: 15, color: 'red' }],
    },
  },
};
