export function addCommercialContracts(doc, decisionInterfaces) {
  const byType = name => {
    const t = doc.objectTypes.find(x => x.apiName === name);
    if (!t) throw new Error(`缺少商业派生属性的对象类型 ${name}`);
    return t;
  };

  const org = byType('Organization');
  org.properties.activeOpportunityCount = {
    description: '当前处于活跃推进阶段（非 won/lost）的关联商机数量（OSv2 条件派生属性）',
    schema: { type: 'integer', minimum: 0 },
    required: false,
    derived: {
      op: 'linked',
      path: [{ link: 'opportunities' }],
      aggregate: 'count',
      where: { op: 'not', predicate: { op: 'in', field: 'stage', values: ['won', 'lost'] } },
    },
  };
  org.properties.openPipelineAmount = {
    description: '当前在途商机总金额，无商机时自动兜底为 0（OSv2 条件聚合 + coalesce）',
    schema: { type: 'number', minimum: 0 },
    required: false,
    derived: {
      op: 'coalesce',
      value: {
        op: 'linked',
        path: [{ link: 'opportunities' }],
        aggregate: 'sum',
        property: 'amount',
        where: { op: 'not', predicate: { op: 'in', field: 'stage', values: ['won', 'lost'] } },
      },
      fallback: { op: 'literal', value: 0 },
    },
  };
  org.properties.silentOutreachCount = {
    description: '当前待回复或逾期需跟进的外联线程数量（OSv2 条件派生属性）',
    schema: { type: 'integer', minimum: 0 },
    required: false,
    derived: {
      op: 'linked',
      path: [{ link: 'outreachThreads' }],
      aggregate: 'count',
      where: { op: 'in', field: 'replyState', values: ['awaiting_reply', 'follow_up_due'] },
    },
  };
  org.properties.accountCommercialTier = {
    description: '按在途商机金额自动分级的客户商业层级（OSv2 本地零回表 case 派生）',
    schema: { type: 'string', enum: ['strategic', 'growth', 'active', 'prospect'] },
    required: false,
    derived: {
      op: 'case',
      branches: [
        {
          when: { op: 'compare', comparator: 'gte', left: { op: 'property', property: 'openPipelineAmount' }, right: { op: 'literal', value: 500000 } },
          then: { op: 'literal', value: 'strategic' },
        },
        {
          when: { op: 'compare', comparator: 'gte', left: { op: 'property', property: 'openPipelineAmount' }, right: { op: 'literal', value: 100000 } },
          then: { op: 'literal', value: 'growth' },
        },
        {
          when: { op: 'compare', comparator: 'gt', left: { op: 'property', property: 'openPipelineAmount' }, right: { op: 'literal', value: 0 } },
          then: { op: 'literal', value: 'active' },
        },
      ],
      else: { op: 'literal', value: 'prospect' },
    },
  };

  const project = byType('Project');
  project.properties.openCommitmentCount = {
    description: '项目下仍处于未履约/待评审状态的承诺数量（OSv2 条件派生属性）',
    schema: { type: 'integer', minimum: 0 },
    required: false,
    derived: {
      op: 'linked',
      path: [{ link: 'commitments' }],
      aggregate: 'count',
      where: { op: 'in', field: 'state', values: ['open', 'in_review', 'needs_changes'] },
    },
  };
  project.properties.openWorkItemCount = {
    description: '项目下未完结的工作项数量（OSv2 条件派生属性）',
    schema: { type: 'integer', minimum: 0 },
    required: false,
    derived: {
      op: 'linked',
      path: [{ link: 'workItems' }],
      aggregate: 'count',
      where: { op: 'in', field: 'status', values: ['todo', 'in_progress', 'blocked'] },
    },
  };
  project.properties.activeBlockerCount = {
    description: '项目下处于 active 状态的活跃阻塞依赖数（OSv2 条件派生属性）',
    schema: { type: 'integer', minimum: 0 },
    required: false,
    derived: {
      op: 'linked',
      path: [{ link: 'dependencies' }],
      aggregate: 'count',
      where: { op: 'eq', field: 'status', value: 'active' },
    },
  };
  project.properties.deliveryHealthTier = {
    description: '基于阻塞依赖与未完结承诺的交付健康分层（OSv2 本地 case 派生）',
    schema: { type: 'string', enum: ['blocked', 'active', 'clear'] },
    required: false,
    derived: {
      op: 'case',
      branches: [
        {
          when: { op: 'compare', comparator: 'gt', left: { op: 'property', property: 'activeBlockerCount' }, right: { op: 'literal', value: 0 } },
          then: { op: 'literal', value: 'blocked' },
        },
        {
          when: { op: 'compare', comparator: 'gt', left: { op: 'property', property: 'openCommitmentCount' }, right: { op: 'literal', value: 0 } },
          then: { op: 'literal', value: 'active' },
        },
      ],
      else: { op: 'literal', value: 'clear' },
    },
  };

  const opp = byType('Opportunity');
  opp.properties.pendingDispatchCount = {
    description: '商机下尚未发送完成的外部外联草稿/待审批派发数（OSv2 条件派生属性）',
    schema: { type: 'integer', minimum: 0 },
    required: false,
    derived: {
      op: 'linked',
      path: [{ link: 'externalDispatches' }],
      aggregate: 'count',
      where: { op: 'in', field: 'status', values: ['draft', 'pending_approval', 'approved', 'queued'] },
    },
  };

  doc.functionTypes.push({
    apiName: 'SummarizePipelineByStageSql',
    version: '1.0.1',
    description: '使用原生 DataFusion Ontology SQL 按阶段聚合全部商机数量、总金额与平均赢单率（零 JS/Wasm 开销，自动执行行级权限与敏感字段掩码）',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    returns: { type: 'object' },
    implementation: {
      kind: 'ontology_sql',
      sql: 'SELECT stage, count(*) AS "opportunityCount", coalesce(sum(amount), 0) AS "totalAmount", avg("winRate") AS "avgWinRate" FROM "Opportunity" GROUP BY stage ORDER BY "totalAmount" DESC',
      maxRows: 50,
    },
  });
  doc.functionTypes.push({
    apiName: 'SummarizeOutreachCadenceSql',
    version: '1.0.1',
    description: '使用原生 DataFusion Ontology SQL 按渠道与回复状态聚合外联线程分布',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    returns: { type: 'object' },
    implementation: {
      kind: 'ontology_sql',
      sql: 'SELECT channel, "replyState", count(*) AS "threadCount" FROM "OutreachThread" GROUP BY channel, "replyState" ORDER BY "threadCount" DESC',
      maxRows: 200,
    },
  });

  doc.interfaceTypes.push(...structuredClone(decisionInterfaces));
  const text = { type: 'string' };
  const timestamp = { type: 'string', format: 'date-time' };
  const refJson = {
    type: 'object',
    properties: { type: text, id: text },
    required: ['type', 'id'],
    additionalProperties: false,
  };
  const lessonRefJson = {
    type: 'object',
    properties: { decision: refJson, version: { type: 'string', pattern: '^[a-f0-9]{64}$' } },
    required: ['decision', 'version'],
    additionalProperties: false,
  };
  const judgmentJson = {
    type: 'object',
    properties: {
      reason: text,
      alternative: text,
      rejectedBecause: text,
      assumption: text,
      assumptions: { type: 'array', items: text },
      expectedMetrics: { type: 'object' },
    },
    required: ['reason', 'alternative', 'rejectedBecause'],
  };
  const outcomeJson = {
    type: 'object',
    properties: {
      assessment: { type: 'string', enum: ['supported', 'refuted', 'insufficient'] },
      lesson: text,
      appliesWhen: text,
      actualMetrics: { type: 'object' },
      observationRevision: { type: 'integer', minimum: 1 },
      observationDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
      reviewer: text,
      reviewedAt: timestamp,
    },
    required: ['assessment', 'lesson', 'appliesWhen', 'observationRevision', 'observationDigest', 'reviewer', 'reviewedAt'],
  };

  doc.objectTypes.push({
    apiName: 'CommercialDecisionRecord',
    displayName: 'Commercial Decision Record',
    description: '商业外联、报价与商机推进 HITL 审阅合入后自动沉淀的闭环决策记录（实现 DecisionRecord 标准接口）',
    primaryKey: 'id',
    titleProperty: 'name',
    interfaces: {
      DecisionRecord: {
        properties: {
          id: 'id',
          name: 'name',
          decisionKind: 'decisionKind',
          matchKey: 'matchKey',
          date: 'date',
          release: 'release',
          scenarioId: 'scenarioId',
          scenarioRevision: 'scenarioRevision',
          snapshot: 'snapshot',
          reviewer: 'reviewer',
          approvedAt: 'approvedAt',
          verifyBy: 'verifyBy',
          state: 'state',
          judgment: 'judgment',
          adoptedLesson: 'adoptedLesson',
          outcome: 'outcome',
        },
        links: {
          observation: 'observation',
          adoptedFrom: 'adoptedFrom',
        },
        actions: {},
      },
    },
    properties: {
      id: { description: '决策记录主键', schema: text, required: true },
      name: { description: '决策标题', schema: text, required: true },
      decisionKind: { description: '决策策略分类', schema: text, required: false },
      matchKey: { description: '历史经验召回匹配键', schema: text, required: true },
      date: { description: '决策日期', schema: { type: 'string', format: 'date' }, required: false },
      release: { description: '审阅生效本体版本摘要', schema: text, required: true },
      scenarioId: { description: '关联 Scenario ID', schema: { type: 'string', format: 'uuid' }, required: true },
      scenarioRevision: { description: '关联 Scenario 版本号', schema: { type: 'integer', minimum: 1 }, required: true },
      snapshot: { description: 'Scenario 快照摘要', schema: text, required: true },
      reviewer: { description: '批准审阅人', schema: text, required: true },
      approvedAt: { description: '批准时间', schema: timestamp, required: true },
      verifyBy: { description: '结果复盘观测截止时间', schema: timestamp, required: true },
      state: {
        description: '决策闭环状态',
        schema: { type: 'string', enum: ['pending_observation', 'ready_for_review', 'verified', 'expired'] },
        required: false,
      },
      judgment: { description: '审阅理由、被拒备选与预期指标', schema: judgmentJson, required: true },
      adoptedLesson: { description: '采纳的历史决策经验引用', schema: lessonRefJson, required: false },
      outcome: { description: '绑定观测版本与摘要的复盘结论', schema: outcomeJson, required: false },
    },
  });

  doc.objectTypes.push({
    apiName: 'CommercialDecisionObservation',
    displayName: 'Commercial Decision Observation',
    description: '独立观测到的商业推进结果（客户回复、商机阶段跃迁、外联送达回执等），用于验证 CommercialDecisionRecord',
    primaryKey: 'id',
    titleProperty: 'id',
    interfaces: {
      DecisionOutcomeObservation: {
        properties: {
          id: 'id',
          decisionId: 'decisionId',
          observedAt: 'observedAt',
          evidence: 'evidence',
          metrics: 'metrics',
        },
        links: {},
        actions: {},
      },
    },
    properties: {
      id: { description: '观测记录主键', schema: text, required: true },
      decisionId: { description: '关联 CommercialDecisionRecord 主键', schema: text, required: true },
      observedAt: { description: '观测时间', schema: timestamp, required: true },
      evidence: {
        description: '观测证据来源渠道',
        schema: { type: 'string', enum: ['live_readonly', 'provider_webhook', 'pa_reported', 'synthetic'] },
        required: true,
      },
      metrics: { description: '结构化实测结果指标', schema: { type: 'object' }, required: false },
    },
  });

  doc.linkTypes.push({
    apiName: 'CommercialDecisionObservationLink',
    description: '将商业决策记录与其独立观测结果绑定',
    from: { type: 'CommercialDecisionRecord', name: 'observation', cardinality: 'one' },
    to: { type: 'CommercialDecisionObservation', name: 'decision', cardinality: 'one' },
  });
  doc.linkTypes.push({
    apiName: 'CommercialDecisionAdoptedFrom',
    description: '记录本次商业决策采纳了哪条历史已验证决策经验',
    from: { type: 'CommercialDecisionRecord', name: 'adoptedFrom', cardinality: 'one' },
    to: { type: 'CommercialDecisionRecord', name: 'adoptions', cardinality: 'many' },
  });
}
