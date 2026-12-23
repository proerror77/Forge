// ===========================================================================
// Module 2: Matters & Decisions
// Core Objects: Matter, Interaction, Decision, Evidence
// ===========================================================================

import {
  CLS_PERSONAL_PRIVATE,
  accessScopeSchema,
  basisKindSchema,
  bool,
  choices,
  externalEntityRefInputSchema,
  id,
  key,
  longText,
  nonNegInt,
  prop,
  record,
  ref,
  revision,
  sharedProp,
  shortText,
  sourceRefInputSchema,
  sourceSystemSchema,
  statusGuard,
  stringArray,
  text,
  timeWindowInputSchema,
  timestamp,
} from './foundation.mjs';

export const matterKindSchema = choices(
  'product_initiative',
  'engineering_workstream',
  'research_exploration',
  'client_engagement',
  'personal_practice',
  'social_arrangement',
  'life_admin',
);

export const matterStatusSchema = choices(
  'active',
  'waiting',
  'paused',
  'completed',
  'archived',
);

export const interactionChannelSchema = choices(
  'wechat',
  'feishu_im',
  'feishu_mail',
  'gmail',
  'sms',
  'phone_notif',
  'ai_session',
  'calendar_signal',
  'manual',
);

export const decisionStatusSchema = choices(
  'adopted',
  'superseded',
  'revoked',
);

export const evidenceStatusSchema = choices(
  'active',
  'retracted',
  'superseded',
);

export const mattersObjectTypes = [
  {
    apiName: 'Matter',
    displayName: '个人事项（Matter）',
    description: '本人持续参与、关注或推进的一项具体个人事务（具有独立目的、个人角色与进展）；权威项目实体通过 externalProjectRef 引用，单次会议使用 Event 表达',
    primaryKey: 'id',
    titleProperty: 'title',
    bitemporal: true,
    groups: ['MattersAndDecisions'],
    properties: {
      id: sharedProp('id', true),
      title: sharedProp('title', true),
      dedupeKey: sharedProp('dedupeKey', true),
      matterKind: prop('事项类别', matterKindSchema, true),
      purpose: prop('该个人事项要达成的具体目标或目的', text, true),
      personalRole: prop('本人在该事项中的职责与角色（如架构主责、决策人、参与者）', shortText, true),
      status: prop('当前进展状态', matterStatusSchema, true),
      isOpen: prop('是否处于未完结开放状态', bool, true),
      externalProjectRef: prop('关联的外部权威项目或本地工作区引用（不强制经过 MDNCompany）', {}, false, {
        struct: { type: 'ExternalEntityRef' },
      }),
      currentSummary: prop('当前进展摘要', longText, false),
      blockingSummary: prop('当前等待或受阻原因摘要', text, false),
      dueAt: prop('事项期望节点期限（非日程占用时段）', timestamp, false, {
        valueType: { name: 'IsoTimestamp', version: '1.0.0' },
      }),
      accessScope: sharedProp('accessScope', true),
      recordedAt: sharedProp('recordedAt', true),
      updatedAt: sharedProp('updatedAt', true),
      interactionCount: prop('关联沟通与 AI 协作切片数', nonNegInt, false, {
        derived: { op: 'linked', path: [{ link: 'interactions' }], aggregate: 'count' },
      }),
      decisionCount: prop('已采纳决定数量', nonNegInt, false, {
        derived: { op: 'linked', path: [{ link: 'decisions' }], aggregate: 'count' },
      }),
      commitmentCount: prop('关联双向承诺数量', nonNegInt, false, {
        derived: { op: 'linked', path: [{ link: 'commitments' }], aggregate: 'count' },
      }),
      taskCount: prop('关联具体任务数量', nonNegInt, false, {
        derived: { op: 'linked', path: [{ link: 'tasks' }], aggregate: 'count' },
      }),
      eventCount: prop('关联活动安排数量', nonNegInt, false, {
        derived: { op: 'linked', path: [{ link: 'events' }], aggregate: 'count' },
      }),
    },
    interfaces: {
      OpenWorkItem: {
        properties: {
          id: 'id',
          title: 'title',
          isOpen: 'isOpen',
          dueAt: 'dueAt',
          accessScope: 'accessScope',
          updatedAt: 'updatedAt',
        },
        links: {},
        actions: {},
      },
    },
  },
  {
    apiName: 'Interaction',
    displayName: '互动切片（Interaction）',
    description: '一次可追溯的人际沟通段（微信、飞书、邮件）或本机 AI 协作会话切片（Antigravity、Codex、Claude、Hermes）；由 Pipeline 标准化去重写入',
    primaryKey: 'id',
    titleProperty: 'title',
    groups: ['MattersAndDecisions'],
    properties: {
      id: sharedProp('id', true),
      title: sharedProp('title', true),
      dedupeKey: sharedProp('dedupeKey', true),
      channel: prop('互动来源渠道', interactionChannelSchema, true),
      sessionKey: prop('所属会话或对话线程标识', shortText, true),
      occurredWindow: prop('互动实际发生的时间窗口', {}, true, {
        struct: { type: 'TimeWindow' },
      }),
      sourceRef: prop('指向原始聊天或本机 AI 会话日志的指针', {}, true, {
        struct: { type: 'SourceRef' },
      }),
      participantSummary: prop('参与方简要说明', shortText, false),
      summary: prop('客观互动内容摘要（不把对方单方推测写成既定事实）', longText, true, {
        classification: CLS_PERSONAL_PRIVATE,
      }),
      topicTags: prop('讨论主题标签', stringArray, false),
      accessScope: sharedProp('accessScope', true),
      recordedAt: sharedProp('recordedAt', true),
      updatedAt: sharedProp('updatedAt', true),
    },
    interfaces: {},
  },
  {
    apiName: 'Evidence',
    displayName: '事实证据（Evidence）',
    description: '独立证据对象：可同时支撑多项承诺、决定、关系或偏好，支持反向溯源查询（哪些判断依赖该证据）、独立撤回与独立密级控制',
    primaryKey: 'id',
    titleProperty: 'title',
    groups: ['MattersAndDecisions'],
    properties: {
      id: sharedProp('id', true),
      title: sharedProp('title', true),
      dedupeKey: sharedProp('dedupeKey', true),
      sourceRef: prop('原始消息或会话片段定位指针', {}, true, {
        struct: { type: 'SourceRef' },
      }),
      excerpt: prop('支撑后续判断的关键摘录或核实摘要', longText, true, {
        classification: CLS_PERSONAL_PRIVATE,
      }),
      excerptHash: prop('证据内容 SHA-256 指纹', shortText, true),
      observedAt: prop('证据观察时间', timestamp, true, {
        valueType: { name: 'IsoTimestamp', version: '1.0.0' },
      }),
      status: prop('证据有效性状态（active 有效 / retracted 已撤回 / superseded 已更新）', evidenceStatusSchema, true),
      retractionReason: prop('证据撤回或失效原因（保留 excerpt 原文不可变）', text, false, {
        classification: CLS_PERSONAL_PRIVATE,
      }),
      retractedAt: prop('证据撤回或失效时间', timestamp, false, {
        valueType: { name: 'IsoTimestamp', version: '1.0.0' },
      }),
      accessScope: sharedProp('accessScope', true),
      recordedAt: sharedProp('recordedAt', true),
      updatedAt: sharedProp('updatedAt', true),
    },
    interfaces: {},
  },
  {
    apiName: 'Decision',
    displayName: '已采纳决定（Decision）',
    description: '本人对某项 Matter 已明确拍板采纳的决定及理由；AI 提出的未采纳建议或未定论探讨不得记录为 Decision',
    primaryKey: 'id',
    titleProperty: 'title',
    bitemporal: true,
    groups: ['MattersAndDecisions'],
    properties: {
      id: sharedProp('id', true),
      title: sharedProp('title', true),
      dedupeKey: sharedProp('dedupeKey', true),
      decisionStatement: prop('已采纳决定的明确内容', longText, true),
      rationale: prop('采纳该决定的背景与判断理由', longText, true),
      status: prop('决定状态（adopted 已生效 / superseded 已被新决定替代 / revoked 已撤销）', decisionStatusSchema, true),
      basisKind: prop('成立依据类型', basisKindSchema, true),
      decidedAt: prop('拍板决定时间', timestamp, true, {
        valueType: { name: 'IsoTimestamp', version: '1.0.0' },
      }),
      revokedAt: prop('决定撤销时间（status=revoked 时记录）', timestamp, false, {
        valueType: { name: 'IsoTimestamp', version: '1.0.0' },
      }),
      revocationReason: prop('撤销该决定的原因说明', text, false),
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

export const mattersLinkTypes = [
  {
    apiName: 'PersonParticipatesInMatter',
    description: '自然人参与个人事项的角色、职责与在任状态',
    from: { type: 'Person', name: 'matters', cardinality: 'many' },
    to: { type: 'Matter', name: 'participants', cardinality: 'many' },
    properties: {
      role: prop('参与角色（owner / collaborator / client / advisor / companion）', shortText, true),
      responsibility: prop('具体职责说明', text, false),
      active: prop('当前是否仍在参与该事项', bool, true),
      joinedAt: prop('加入时间', timestamp, false),
    },
  },
  {
    apiName: 'InteractionInvolvesPerson',
    description: '互动切片涉及的参与人物',
    from: { type: 'Interaction', name: 'participants', cardinality: 'many' },
    to: { type: 'Person', name: 'interactions', cardinality: 'many' },
    properties: {
      participationRole: prop('互动角色（self / interlocutor / mentioned）', shortText, false),
    },
  },
  {
    apiName: 'InteractionConcernsMatter',
    description: '沟通或 AI 会话切片所讨论/推进的个人事项',
    from: { type: 'Interaction', name: 'matters', cardinality: 'many' },
    to: { type: 'Matter', name: 'interactions', cardinality: 'many' },
  },
  {
    apiName: 'EvidenceFromInteraction',
    description: '从某次互动切片中提取的事实证据',
    from: { type: 'Evidence', name: 'interaction', cardinality: 'one' },
    to: { type: 'Interaction', name: 'extractedEvidence', cardinality: 'many' },
  },
  {
    apiName: 'RelationshipSupportedByEvidence',
    description: '支撑人物关系判断的证据',
    from: { type: 'Relationship', name: 'evidence', cardinality: 'many' },
    to: { type: 'Evidence', name: 'supportedRelationships', cardinality: 'many' },
    properties: {
      supportRole: prop('证据作用说明', shortText, false),
    },
  },
  {
    apiName: 'PreferenceSupportedByEvidence',
    description: '支撑个人偏好记录的证据',
    from: { type: 'Preference', name: 'evidence', cardinality: 'many' },
    to: { type: 'Evidence', name: 'supportedPreferences', cardinality: 'many' },
    properties: {
      supportRole: prop('证据作用说明', shortText, false),
    },
  },
  {
    apiName: 'DecisionConcernsMatter',
    description: '已采纳决定适用的个人事项',
    from: { type: 'Decision', name: 'matter', cardinality: 'one' },
    to: { type: 'Matter', name: 'decisions', cardinality: 'many' },
  },
  {
    apiName: 'DecisionSupportedByEvidence',
    description: '支撑某项决定已获本人采纳的证据',
    from: { type: 'Decision', name: 'evidence', cardinality: 'many' },
    to: { type: 'Evidence', name: 'supportedDecisions', cardinality: 'many' },
    properties: {
      supportRole: prop('证据作用说明', shortText, false),
    },
  },
  {
    apiName: 'DecisionSupersedesDecision',
    description: '新决定替代旧决定的演进链',
    from: { type: 'Decision', name: 'supersedes', cardinality: 'one' },
    to: { type: 'Decision', name: 'supersededBy', cardinality: 'many' },
  },
  {
    apiName: 'DecisionSpawnsCommitment',
    description: '由某项已采纳决定直接催生的双向承诺',
    from: { type: 'Decision', name: 'spawnedCommitments', cardinality: 'many' },
    to: { type: 'Commitment', name: 'originDecision', cardinality: 'one' },
  },
  {
    apiName: 'DecisionSpawnsTask',
    description: '由某项已采纳决定直接催生的可执行任务',
    from: { type: 'Decision', name: 'spawnedTasks', cardinality: 'many' },
    to: { type: 'Task', name: 'originDecision', cardinality: 'one' },
  },
  {
    apiName: 'DecisionSpawnsEvent',
    description: '由某项已采纳决定直接催生的活动或时间安排',
    from: { type: 'Decision', name: 'spawnedEvents', cardinality: 'many' },
    to: { type: 'Event', name: 'originDecision', cardinality: 'one' },
  },
];

export const mattersDataSources = [
  {
    apiName: 'InteractionStreamSource',
    objectType: 'Interaction',
    function: 'NormalizeInteractionSource',
    classification: CLS_PERSONAL_PRIVATE,
    properties: {
      id: 'id',
      title: 'title',
      dedupeKey: 'dedupeKey',
      channel: 'channel',
      sessionKey: 'sessionKey',
      occurredWindow: 'occurredWindow',
      sourceRef: 'sourceRef',
      participantSummary: 'participantSummary',
      summary: 'summary',
      topicTags: 'topicTags',
      accessScope: 'accessScope',
      recordedAt: 'recordedAt',
      updatedAt: 'updatedAt',
    },
  },
  {
    apiName: 'EvidenceStreamSource',
    objectType: 'Evidence',
    function: 'NormalizeEvidenceSource',
    classification: CLS_PERSONAL_PRIVATE,
    properties: {
      id: 'id',
      title: 'title',
      dedupeKey: 'dedupeKey',
      sourceRef: 'sourceRef',
      excerpt: 'excerpt',
      excerptHash: 'excerptHash',
      observedAt: 'observedAt',
      status: 'status',
      accessScope: 'accessScope',
      recordedAt: 'recordedAt',
      updatedAt: 'updatedAt',
    },
  },
];

export const mattersFunctionTypes = [
  {
    apiName: 'NormalizeInteractionSource',
    description: '标准化微信、飞书及本机 AI 会话切片数据以供 Indexing 入库',
    parameters: record({ rows: { type: 'array', items: { type: 'object' } } }, ['rows']),
    returns: record({ normalizedCount: nonNegInt }),
  },
  {
    apiName: 'NormalizeEvidenceSource',
    description: '标准化证据记录以供 Indexing 入库',
    parameters: record({ rows: { type: 'array', items: { type: 'object' } } }, ['rows']),
    returns: record({ normalizedCount: nonNegInt }),
  },
  {
    apiName: 'GetActiveMattersPortfolio',
    description: '回答“我现在推进哪些事项/项目，分别在等什么、有哪些已采纳决定和未完成任务？”',
    parameters: record({ includeClosed: bool }, ['includeClosed']),
    returns: record({
      count: nonNegInt,
      matters: { type: 'array', items: { type: 'object' } },
    }),
    dependencies: {
      objectTypes: ['Matter', 'Decision', 'Commitment', 'Task', 'Event', 'Person'],
      linkTypes: [
        'PersonParticipatesInMatter',
        'DecisionConcernsMatter',
        'CommitmentConcernsMatter',
        'TaskForMatter',
        'EventConcernsMatter',
      ],
    },
  },
  {
    apiName: 'InspectEvidenceImpact',
    description: '查询指定 Evidence 支撑了哪些关系、偏好、决定、承诺、任务、活动安排、订阅与追剧媒体记录（用于证据核查与撤回影响评估）',
    parameters: record({ evidenceId: id }),
    returns: record({
      evidence: { type: 'object' },
      supportedRelationships: { type: 'array', items: { type: 'object' } },
      supportedPreferences: { type: 'array', items: { type: 'object' } },
      supportedDecisions: { type: 'array', items: { type: 'object' } },
      supportedCommitments: { type: 'array', items: { type: 'object' } },
      supportedTasks: { type: 'array', items: { type: 'object' } },
      supportedEvents: { type: 'array', items: { type: 'object' } },
      supportedSubscriptions: { type: 'array', items: { type: 'object' } },
      supportedMediaWatchItems: { type: 'array', items: { type: 'object' } },
    }),
    dependencies: {
      objectTypes: ['Evidence', 'Relationship', 'Preference', 'Decision', 'Commitment', 'Task', 'Event', 'Subscription', 'MediaWatchItem'],
      linkTypes: [
        'RelationshipSupportedByEvidence',
        'PreferenceSupportedByEvidence',
        'DecisionSupportedByEvidence',
        'CommitmentSupportedByEvidence',
        'TaskSupportedByEvidence',
        'EventSupportedByEvidence',
        'SubscriptionSupportedByEvidence',
        'MediaWatchItemSupportedByEvidence',
      ],
    },
  },
];

export const mattersActionTypes = [
  {
    apiName: 'UpsertMatter',
    description: '创建或更新一项个人持续事务（Matter），维护目的、个人角色、状态、外部项目引用及参与人关系',
    parameters: record(
      {
        dedupeKey: key,
        title: shortText,
        matterKind: matterKindSchema,
        purpose: text,
        personalRole: shortText,
        status: matterStatusSchema,
        externalProjectRef: externalEntityRefInputSchema,
        currentSummary: longText,
        blockingSummary: text,
        dueAt: timestamp,
        accessScope: accessScopeSchema,
        participants: {
          type: 'array',
          items: record(
            {
              person: ref('Person'),
              role: shortText,
              responsibility: text,
              active: bool,
            },
            ['responsibility', 'active'],
          ),
          maxItems: 30,
        },
      },
      ['status', 'externalProjectRef', 'currentSummary', 'blockingSummary', 'dueAt', 'accessScope', 'participants'],
    ),
    objectParameters: {},
    submissionCriteria: [],
    function: 'UpsertMatterImpl',
  },
  {
    apiName: 'ArchiveMatter',
    description: '轻量归档个人事项（Matter）：仅需传入 matter 与 expectedRevision（及可选 reason/notes），无需重填创建时的必填字段',
    parameters: record(
      {
        matter: ref('Matter'),
        expectedRevision: revision,
        reason: text,
        notes: longText,
      },
      ['reason', 'notes'],
    ),
    objectParameters: { matter: 'Matter' },
    submissionCriteria: [
      statusGuard('matter', ['active', 'waiting', 'paused', 'completed'], '已归档的事项不可重复归档'),
    ],
    function: 'ArchiveMatterImpl',
  },
  {
    apiName: 'CompleteMatter',
    description: '轻量完结个人事项（Matter）：将事项状态置为 completed 并关闭开放标记（isOpen=false），保留乐观锁校验与可选收尾摘要',
    parameters: record(
      {
        matter: ref('Matter'),
        expectedRevision: revision,
        completionSummary: longText,
        notes: longText,
      },
      ['completionSummary', 'notes'],
    ),
    objectParameters: { matter: 'Matter' },
    submissionCriteria: [
      statusGuard('matter', ['active', 'waiting', 'paused'], '已完结或已归档的事项不可重复标记完成'),
    ],
    function: 'CompleteMatterImpl',
  },
  {
    apiName: 'RecordInteraction',
    description: '记录或补充一次可追溯的互动切片（关联参与人物、关联个人事项，并可提取独立 Evidence 对象）',
    parameters: record(
      {
        dedupeKey: key,
        title: shortText,
        channel: interactionChannelSchema,
        sessionKey: shortText,
        occurredWindow: timeWindowInputSchema,
        sourceRef: sourceRefInputSchema,
        participantSummary: shortText,
        summary: longText,
        topicTags: stringArray,
        accessScope: accessScopeSchema,
        participantRefs: { type: 'array', items: ref('Person'), maxItems: 30 },
        matterRefs: { type: 'array', items: ref('Matter'), maxItems: 10 },
      },
      ['participantSummary', 'topicTags', 'accessScope', 'participantRefs', 'matterRefs'],
    ),
    objectParameters: {},
    objectListParameters: {
      participantRefs: 'Person',
      matterRefs: 'Matter',
    },
    submissionCriteria: [],
    function: 'RecordInteractionImpl',
  },
  {
    apiName: 'BindInteractionContext',
    description: '将 Pipeline 已入库的 Interaction 与 Evidence 关联至对应的 Person 及 Matter 图谱节点',
    parameters: record(
      {
        interaction: ref('Interaction'),
        participantRefs: { type: 'array', items: ref('Person'), maxItems: 30 },
        matterRefs: { type: 'array', items: ref('Matter'), maxItems: 10 },
        evidenceRefs: { type: 'array', items: ref('Evidence'), maxItems: 30 },
      },
      ['participantRefs', 'matterRefs', 'evidenceRefs'],
    ),
    objectParameters: { interaction: 'Interaction' },
    objectListParameters: {
      participantRefs: 'Person',
      matterRefs: 'Matter',
      evidenceRefs: 'Evidence',
    },
    submissionCriteria: [],
    function: 'BindInteractionContextImpl',
  },
  {
    apiName: 'RecordDecision',
    description: '记录本人针对某项 Matter 已明确采纳的决定及拍板依据（必须附带至少一条 Evidence；若替代旧决定则自动标记旧决定为 superseded）',
    parameters: record(
      {
        dedupeKey: key,
        matter: ref('Matter'),
        title: shortText,
        decisionStatement: longText,
        rationale: longText,
        basisKind: basisKindSchema,
        decidedAt: timestamp,
        accessScope: accessScopeSchema,
        evidenceRefs: { type: 'array', items: ref('Evidence'), minItems: 1, maxItems: 20 },
        supersedesDecision: ref('Decision'),
      },
      ['basisKind', 'decidedAt', 'accessScope', 'supersedesDecision'],
    ),
    objectParameters: {
      matter: 'Matter',
      supersedesDecision: 'Decision',
    },
    objectListParameters: { evidenceRefs: 'Evidence' },
    submissionCriteria: [],
    function: 'RecordDecisionImpl',
  },
  {
    apiName: 'RevokeDecision',
    description: '撤销一项已采纳决定（adopted -> revoked），记录撤销原因与可选佐证 Evidence',
    parameters: record(
      {
        decision: ref('Decision'),
        expectedRevision: revision,
        reason: text,
        evidenceRefs: { type: 'array', items: ref('Evidence'), maxItems: 20 },
      },
      ['evidenceRefs'],
    ),
    objectParameters: { decision: 'Decision' },
    objectListParameters: { evidenceRefs: 'Evidence' },
    submissionCriteria: [
      statusGuard('decision', ['adopted'], '仅 adopted 状态的决定可被撤销'),
    ],
    function: 'RevokeDecisionImpl',
  },
  {
    apiName: 'RetractEvidence',
    description: '撤回或标记某条 Evidence 已失效（保留 excerpt 原文与 excerptHash 不可变，写入 retractionReason 与 retractedAt，供 Automate 触发下游依赖告警）',
    parameters: record({
      evidence: ref('Evidence'),
      expectedRevision: revision,
      status: choices('retracted', 'superseded'),
      reason: text,
    }),
    objectParameters: { evidence: 'Evidence' },
    submissionCriteria: [
      statusGuard('evidence', ['active'], '仅 active 状态的证据可被撤回或标为失效'),
    ],
    function: 'RetractEvidenceImpl',
  },
  {
    apiName: 'ReportRetractedEvidenceImpact',
    description: '由 Automate 调用：扫描已撤回 Evidence 仍关联的活跃关系/偏好/决定/承诺/活动，并幂等派发本人自提醒告警',
    renderHints: { visibility: 'hidden' },
    parameters: record({
      evidence: ref('Evidence'),
    }),
    objectParameters: { evidence: 'Evidence' },
    submissionCriteria: [
      statusGuard('evidence', ['retracted'], '仅 retracted 状态的证据可触发影响告警'),
    ],
    function: 'ReportRetractedEvidenceImpactImpl',
  },
];
