// ===========================================================================
// Module 1: People & Relationships
// Core Objects: Person, ContactIdentity, Relationship, Preference
// ===========================================================================

import {
  CLS_PERSONAL_PII,
  CLS_PERSONAL_PRIVATE,
  accessScopeSchema,
  basisKindSchema,
  bool,
  choices,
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
  statusGuard,
  stringArray,
  text,
  timestamp,
} from './foundation.mjs';

export const personRecordStatusSchema = choices('active', 'merged');

export const identityPlatformSchema = choices(
  'wechat',
  'feishu',
  'email',
  'phone',
  'github',
  'ai_agent',
  'other',
);

export const identityResolutionStatusSchema = choices(
  'unresolved',
  'verified',
  'ambiguous',
);

export const relationshipTypeSchema = choices(
  'self',
  'partner',
  'family',
  'close_friend',
  'friend',
  'business_partner',
  'client_contact',
  'collaborator',
  'hobby_partner',
  'coach',
  'service_provider',
  'acquaintance',
);

export const relationshipStatusSchema = choices(
  'candidate',
  'active',
  'historical',
  'rejected',
);

export const preferencePolaritySchema = choices(
  'like',
  'prefer',
  'dislike',
  'avoid',
);

export const preferenceSubjectKindSchema = choices(
  'brand_or_place',
  'food_and_drink',
  'activity_or_sport',
  'media_genre',
  'communication_style',
  'schedule_rhythm',
  'workflow_tool',
  'topic',
);

export const preferenceStatusSchema = choices(
  'active',
  'candidate',
  'superseded',
  'rejected',
);

export const peopleObjectTypes = [
  {
    apiName: 'Person',
    displayName: '自然人（Person）',
    description: '现实中的单一自然人实体（isSelf=true 表示本人）；仅在具备已核实跨平台账号或人工确认时合并，禁止仅凭同名自动合并',
    primaryKey: 'id',
    titleProperty: 'name',
    bitemporal: true,
    groups: ['PeopleAndRelationships'],
    properties: {
      id: sharedProp('id', true),
      name: prop('人物姓名或常用称呼', shortText, true),
      dedupeKey: sharedProp('dedupeKey', true),
      isSelf: prop('是否为个人本体所有者本人', bool, true),
      aliases: prop('已知别名或备注称呼列表', stringArray, false),
      summary: prop('人物简要背景摘要（不含虚构推断）', text, false, {
        classification: CLS_PERSONAL_PRIVATE,
      }),
      recordStatus: prop('人物记录状态（active 活跃 / merged 已人工合并归档）', personRecordStatusSchema, false),
      mergedIntoPersonId: prop('若已合并归档，指向合并后的权威 Person ID（已弃用，优先使用 PersonMergedIntoPerson 链接）', id, false, {
        renderHints: { visibility: 'hidden' },
      }),
      accessScope: sharedProp('accessScope', true),
      recordedAt: sharedProp('recordedAt', true),
      updatedAt: sharedProp('updatedAt', true),
      identityCount: prop('关联平台身份数量', nonNegInt, false, {
        derived: { op: 'linked', path: [{ link: 'identities' }], aggregate: 'count' },
      }),
      relationshipCount: prop('作为关系对方（inbound）关联的关系记录数量', nonNegInt, false, {
        derived: { op: 'linked', path: [{ link: 'inboundRelationships' }], aggregate: 'count' },
      }),
      outboundRelationshipCount: prop('作为关系主体（outbound）关联的关系记录数量（含本人 Self）', nonNegInt, false, {
        derived: { op: 'linked', path: [{ link: 'outboundRelationships' }], aggregate: 'count' },
      }),
      matterCount: prop('共同参与个人事项数量', nonNegInt, false, {
        derived: { op: 'linked', path: [{ link: 'matters' }], aggregate: 'count' },
      }),
      commitmentsFromThemCount: prop('该人物作为承诺人承担的承诺总数', nonNegInt, false, {
        derived: { op: 'linked', path: [{ link: 'commitmentsPromisedBy' }], aggregate: 'count' },
      }),
    },
    interfaces: {},
  },
  {
    apiName: 'ContactIdentity',
    displayName: '跨平台身份标识（ContactIdentity）',
    description: '特定平台与账号范围内的唯一身份标识（微信、飞书、邮箱等）；支持由 Pipeline 直接幂等写入，未知归属保持 unresolved 而不盲建空壳 Person',
    primaryKey: 'id',
    titleProperty: 'title',
    groups: ['PeopleAndRelationships'],
    properties: {
      id: sharedProp('id', true),
      title: sharedProp('title', true),
      dedupeKey: sharedProp('dedupeKey', true),
      platform: prop('所属平台', identityPlatformSchema, true),
      accountScope: prop('账号命名空间或租户范围（如 personal_wechat / mdn_feishu / public_email）', shortText, true),
      externalId: prop('平台内唯一账号 ID', { type: 'string', minLength: 1, maxLength: 180 }, true, {
        valueType: { name: 'ExternalAccountHandle', version: '1.0.0' },
        classification: CLS_PERSONAL_PII,
      }),
      displayName: prop('平台展示名或备注名', shortText, false),
      resolutionStatus: prop('身份归属确认状态', identityResolutionStatusSchema, true),
      accessScope: sharedProp('accessScope', true),
      recordedAt: sharedProp('recordedAt', true),
      updatedAt: sharedProp('updatedAt', true),
    },
    interfaces: {},
  },
  {
    apiName: 'Relationship',
    displayName: '人物关系（Relationship）',
    description: '一等关系对象：表达本人与某位自然人在特定语境下的关系类型、有效区间与证据依据；同一人物可并行拥有多条不同语境的关系（如朋友 + 合作方 + 拳友）',
    primaryKey: 'id',
    titleProperty: 'title',
    bitemporal: true,
    groups: ['PeopleAndRelationships'],
    properties: {
      id: sharedProp('id', true),
      title: sharedProp('title', true),
      dedupeKey: sharedProp('dedupeKey', true),
      relationshipType: prop('关系类型', relationshipTypeSchema, true),
      contextScope: prop('关系适用语境（如 personal_friendship / mdn_partnership / muay_thai / family）', shortText, true),
      status: prop('关系状态', relationshipStatusSchema, true),
      basisKind: prop('关系判断依据', basisKindSchema, true),
      effectiveFrom: prop('关系生效或起始时间', timestamp, false, {
        valueType: { name: 'IsoTimestamp', version: '1.0.0' },
      }),
      effectiveTo: prop('关系结束时间（仍在延续则为空）', timestamp, false, {
        valueType: { name: 'IsoTimestamp', version: '1.0.0' },
      }),
      notes: prop('相处背景与语境说明', longText, false, {
        classification: CLS_PERSONAL_PRIVATE,
      }),
      reviewNotes: prop('候选关系审核意见或人工确认说明', text, false, {
        classification: CLS_PERSONAL_PRIVATE,
      }),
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
    apiName: 'Preference',
    displayName: '个人偏好（Preference）',
    description: '本人针对具体对象、类别或体验的喜好与反感；严格区分用户直述（stated -> active）与行为推断（inferred -> candidate），绝不混入系统访问授权政策',
    primaryKey: 'id',
    titleProperty: 'title',
    bitemporal: true,
    groups: ['PeopleAndRelationships'],
    properties: {
      id: sharedProp('id', true),
      title: sharedProp('title', true),
      dedupeKey: sharedProp('dedupeKey', true),
      polarity: prop('偏好极性（喜欢/倾向/不喜欢/规避）', preferencePolaritySchema, true),
      subjectKind: prop('偏好对象类别', preferenceSubjectKindSchema, true),
      subjectKey: prop('偏好指向的具体对象或主题标识（如 M_Stand / muay_thai / sci_fi_thriller）', shortText, true),
      applicableContext: prop('适用场景与条件说明（如工作日早晨、周末聚餐等）', text, true),
      statement: prop('偏好完整语义表述', text, true, {
        classification: CLS_PERSONAL_PRIVATE,
      }),
      basisKind: prop('来源性质（stated 用户明确陈述 / inferred 行为推断 / observed 观察记录）', basisKindSchema, true),
      status: prop('当前采纳状态（active 生效 / candidate 待核实 / superseded 已更新替代 / rejected 已否定）', preferenceStatusSchema, true),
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

export const peopleLinkTypes = [
  {
    apiName: 'PersonMergedIntoPerson',
    description: '已合并归档的人物节点指向合并后的权威 Person 节点',
    from: { type: 'Person', name: 'mergedInto', cardinality: 'one' },
    to: { type: 'Person', name: 'mergedAliases', cardinality: 'many' },
    properties: {
      mergedAt: prop('合并归档时间', timestamp, false),
      reason: prop('合并说明', text, false),
    },
  },
  {
    apiName: 'PersonHasIdentity',
    description: '自然人拥有的已验证跨平台账号标识',
    from: { type: 'Person', name: 'identities', cardinality: 'many' },
    to: { type: 'ContactIdentity', name: 'person', cardinality: 'one' },
    properties: {
      verifiedAt: prop('身份归属确认时间', timestamp, false),
      matchBasis: prop('归属确认依据（exact_handle / self_declared / manual_merge）', shortText, false),
    },
  },
  {
    apiName: 'RelationshipSubject',
    description: '关系记录的主体人物（通常为本人 Self）',
    from: { type: 'Relationship', name: 'subject', cardinality: 'one' },
    to: { type: 'Person', name: 'outboundRelationships', cardinality: 'many' },
  },
  {
    apiName: 'RelationshipCounterparty',
    description: '关系记录的对方人物',
    from: { type: 'Relationship', name: 'counterparty', cardinality: 'one' },
    to: { type: 'Person', name: 'inboundRelationships', cardinality: 'many' },
  },
  {
    apiName: 'PersonHoldsPreference',
    description: '本人持有的个人偏好记录',
    from: { type: 'Person', name: 'preferences', cardinality: 'many' },
    to: { type: 'Preference', name: 'holder', cardinality: 'one' },
  },
];

export const peopleDataSources = [
  {
    apiName: 'ContactIdentityStreamSource',
    objectType: 'ContactIdentity',
    function: 'NormalizeContactIdentitySource',
    classification: CLS_PERSONAL_PII,
    properties: {
      id: 'id',
      title: 'title',
      dedupeKey: 'dedupeKey',
      platform: 'platform',
      accountScope: 'accountScope',
      externalId: 'externalId',
      displayName: 'displayName',
      resolutionStatus: 'resolutionStatus',
      accessScope: 'accessScope',
      recordedAt: 'recordedAt',
      updatedAt: 'updatedAt',
    },
  },
];

export const peopleFunctionTypes = [
  {
    apiName: 'NormalizeContactIdentitySource',
    description: '标准化外部连接器采集的跨平台账号记录以供 Indexing 批量/流式入库',
    parameters: record({ rows: { type: 'array', items: { type: 'object' } } }, ['rows']),
    returns: record({ normalizedCount: nonNegInt }),
  },
  {
    apiName: 'GetPersonContext',
    description: '读取指定自然人的统一视图：跨平台账号、全部并行语境关系、共同参与事项、双向承诺与近期活动',
    parameters: record({ personId: id }),
    returns: record({
      person: { type: 'object' },
      identities: { type: 'array', items: { type: 'object' } },
      relationships: { type: 'array', items: { type: 'object' } },
      matters: { type: 'array', items: { type: 'object' } },
      commitmentsFromThem: { type: 'array', items: { type: 'object' } },
      commitmentsToThem: { type: 'array', items: { type: 'object' } },
      events: { type: 'array', items: { type: 'object' } },
    }),
    dependencies: {
      objectTypes: ['Person', 'ContactIdentity', 'Relationship', 'Matter', 'Commitment', 'Event'],
      linkTypes: [
        'PersonHasIdentity',
        'RelationshipCounterparty',
        'PersonParticipatesInMatter',
        'CommitmentPromisedBy',
        'CommitmentPromisedTo',
        'EventInvolvesPerson',
      ],
    },
  },
  {
    apiName: 'ListPeopleAndRelationships',
    description: '查询个人本体中的自然人、跨平台身份、多语境关系与个人偏好摘要',
    parameters: record({ includeCandidates: bool, includeIdentityLinks: bool }, ['includeCandidates', 'includeIdentityLinks']),
    returns: record({
      peopleCount: nonNegInt,
      people: { type: 'array', items: { type: 'object' } },
      relationships: { type: 'array', items: { type: 'object' } },
      preferences: { type: 'array', items: { type: 'object' } },
      identityLinks: {
        type: 'array',
        items: record({ personId: id, identities: { type: 'array', items: { type: 'object' } } }),
      },
    }, ['identityLinks']),
    dependencies: {
      objectTypes: ['Person', 'ContactIdentity', 'Relationship', 'Preference'],
      linkTypes: ['PersonHasIdentity'],
    },
  },
];

export const peopleActionTypes = [
  {
    apiName: 'ResolvePersonIdentity',
    description: '基于已验证账号或明确依据建立/更新自然人（Person）并绑定对应的跨平台身份（ContactIdentity）；禁止仅凭同名盲目合并',
    parameters: record(
      {
        dedupeKey: key,
        name: shortText,
        isSelf: bool,
        aliases: stringArray,
        summary: text,
        accessScope: accessScopeSchema,
        identityRefs: { type: 'array', items: ref('ContactIdentity'), maxItems: 20 },
        matchBasis: shortText,
      },
      ['isSelf', 'aliases', 'summary', 'accessScope', 'identityRefs', 'matchBasis'],
    ),
    objectParameters: {},
    submissionCriteria: [],
    function: 'ResolvePersonIdentityImpl',
  },
  {
    apiName: 'EstablishRelationship',
    description: '建立或更新本人与指定自然人在特定语境下的关系（支持同一人物并存多条不同语境关系，并挂载证据）',
    parameters: record(
      {
        subject: ref('Person'),
        counterparty: ref('Person'),
        relationshipType: relationshipTypeSchema,
        contextScope: shortText,
        status: relationshipStatusSchema,
        basisKind: basisKindSchema,
        effectiveFrom: timestamp,
        effectiveTo: timestamp,
        notes: longText,
        accessScope: accessScopeSchema,
        evidenceRefs: { type: 'array', items: ref('Evidence'), maxItems: 20 },
      },
      ['status', 'effectiveFrom', 'effectiveTo', 'notes', 'accessScope', 'evidenceRefs'],
    ),
    objectParameters: {
      subject: 'Person',
      counterparty: 'Person',
    },
    submissionCriteria: [],
    function: 'EstablishRelationshipImpl',
  },
  {
    apiName: 'StatePreference',
    description: '记录本人明确陈述的个人偏好（直接标记为 stated + active，若替代同主题旧偏好则将旧项标为 superseded）',
    parameters: record(
      {
        holder: ref('Person'),
        polarity: preferencePolaritySchema,
        subjectKind: preferenceSubjectKindSchema,
        subjectKey: shortText,
        applicableContext: text,
        statement: text,
        accessScope: accessScopeSchema,
        evidenceRefs: { type: 'array', items: ref('Evidence'), maxItems: 20 },
      },
      ['accessScope', 'evidenceRefs'],
    ),
    objectParameters: { holder: 'Person' },
    submissionCriteria: [],
    function: 'StatePreferenceImpl',
  },
  {
    apiName: 'ProposeInferredPreference',
    description: '基于互动或行为证据提出候选偏好（强制标记为 inferred + candidate，必须附带至少一条 Evidence，不直接冒充用户已确认陈述）',
    parameters: record(
      {
        holder: ref('Person'),
        polarity: preferencePolaritySchema,
        subjectKind: preferenceSubjectKindSchema,
        subjectKey: shortText,
        applicableContext: text,
        statement: text,
        accessScope: accessScopeSchema,
        evidenceRefs: { type: 'array', items: ref('Evidence'), minItems: 1, maxItems: 20 },
      },
      ['accessScope'],
    ),
    objectParameters: { holder: 'Person' },
    submissionCriteria: [],
    function: 'ProposeInferredPreferenceImpl',
  },
  {
    apiName: 'ReviewCandidatePreference',
    description: '审核系统推断的候选偏好（Preference）：采纳为 active、替代为 superseded，或驳回为 rejected 以阻止重复推断',
    parameters: record(
      {
        preference: ref('Preference'),
        expectedRevision: revision,
        decision: choices('accept', 'reject', 'supersede'),
        updatedStatement: text,
      },
      ['updatedStatement'],
    ),
    objectParameters: { preference: 'Preference' },
    submissionCriteria: [
      statusGuard('preference', ['candidate'], '仅 candidate 状态的候选偏好可进行审核'),
    ],
    function: 'ReviewCandidatePreferenceImpl',
  },
  {
    apiName: 'ReviewCandidateRelationship',
    description: '审核系统推断的候选人物关系（Relationship）：采纳为 active、归档为 historical，或驳回为 rejected 以阻止自动复活',
    parameters: record(
      {
        relationship: ref('Relationship'),
        expectedRevision: revision,
        decision: choices('accept', 'reject', 'archive'),
        updatedNotes: longText,
        reviewNotes: text,
      },
      ['updatedNotes', 'reviewNotes'],
    ),
    objectParameters: { relationship: 'Relationship' },
    submissionCriteria: [
      statusGuard('relationship', ['candidate'], '仅 candidate 状态的候选关系可进行审核'),
    ],
    function: 'ReviewCandidateRelationshipImpl',
  },
  {
    apiName: 'MergePerson',
    description: '在人工核实确认两笔自然人记录指向同一人后，将 sourcePerson 的跨平台身份、关系、事项、互动、承诺、活动与偏好安全迁移至 targetPerson，并归档 sourcePerson 为 merged',
    parameters: record(
      {
        sourcePerson: ref('Person'),
        sourceExpectedRevision: revision,
        targetPerson: ref('Person'),
        targetExpectedRevision: revision,
        reason: text,
      },
      [],
    ),
    objectParameters: {
      sourcePerson: 'Person',
      targetPerson: 'Person',
    },
    submissionCriteria: [
      {
        function: 'CheckPersonMergeAllowed',
        arguments: {
          sourcePerson: { parameter: 'sourcePerson' },
          targetPerson: { parameter: 'targetPerson' },
        },
        message: '不允许合并本人（isSelf）作为源节点、自合并或合并已归档人物',
      },
    ],
    function: 'MergePersonImpl',
  },
  {
    apiName: 'UnlinkContactIdentity',
    description: '解除误绑定的跨平台账号与自然人关联，并将该 ContactIdentity 恢复为 unresolved 或 ambiguous 状态',
    parameters: record(
      {
        person: ref('Person'),
        identity: ref('ContactIdentity'),
        identityExpectedRevision: revision,
        nextResolutionStatus: choices('unresolved', 'ambiguous'),
        reason: text,
      },
      ['nextResolutionStatus'],
    ),
    objectParameters: {
      person: 'Person',
      identity: 'ContactIdentity',
    },
    submissionCriteria: [],
    function: 'UnlinkContactIdentityImpl',
  },
];
