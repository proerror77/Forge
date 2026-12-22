// 已发布的 Workflow 只为一种对象类型绑定触发对象。原工作流的定义仅用于识别旧规则。
export const LEGACY_SOURCE_LINK_WORKFLOW = {
  name: 'ReconcileSourceLinksWorkflow',
  description: '行程或会议纪要证据新增、或其 ownerPersonId / matchedOrganizationId / matchedOpportunityId 变化时，按 ID 对账关系链接：不一致就替换，ID 为空或目标不存在就移除。',
  steps: [{
    name: 'reconcile_source_links',
    action: 'ReconcileSourceLinks',
    input: { object: { object: true } },
  }],
};

const triggers = [
  { type: 'ScheduleEvent', slug: 'schedule-event', watch: ['ownerPersonId', 'matchedOrganizationId', 'matchedOpportunityId'] },
  { type: 'Evidence', slug: 'evidence', watch: ['matchedOrganizationId', 'matchedOpportunityId'] },
  { type: 'Person', slug: 'person' },
  { type: 'Organization', slug: 'organization' },
  { type: 'Opportunity', slug: 'opportunity' },
];
const workflowName = type => `ReconcileLinksOn${type}Workflow`;

export const FIELD_AUTHORITY_WORKFLOWS = triggers.map(({ type, watch }) => ({
  targetType: type,
  name: workflowName(type),
  description: watch ? LEGACY_SOURCE_LINK_WORKFLOW.description : `${type} 新增后补全当前引用它的来源链接。`,
  steps: watch ? LEGACY_SOURCE_LINK_WORKFLOW.steps : [{
    name: 'reconcile_target_links',
    action: 'ReconcileTargetLinks',
    input: { object: { object: true } },
  }],
}));

const onModified = properties => ({ watch: [{ path: [], properties }], includeAdded: true });
export const PREVIOUS_FIELD_AUTHORITY_AUTOMATE_RULES = triggers.map(({ type, slug, watch }) => ({
  name: `rule-reconcile-${slug}-links`,
  enabled: true,
  workflowName: workflowName(type),
  query: { type },
  ...(watch && { onModified: onModified(watch) }),
}));

export const UNFILTERED_FIELD_AUTHORITY_AUTOMATE_RULES = PREVIOUS_FIELD_AUTHORITY_AUTOMATE_RULES.map(rule => ({
  ...rule,
  ...(rule.onModified && { onModified: onModified([...rule.onModified.watch[0].properties, 'relationshipReview']) }),
  ...(rule.query.type === 'Organization' && { onModified: onModified(['confirmationState']) }),
}));

// Match isSourceObject('Evidence', id) exactly. Other writers own historical Evidence.
// Keep this independent of implementation.mjs so the deployment bundle stays portable.
export const FIELD_AUTHORITY_AUTOMATE_RULES = UNFILTERED_FIELD_AUTHORITY_AUTOMATE_RULES.map(rule =>
  rule.query.type === 'Evidence' ? {
    ...rule,
    query: { ...rule.query, filter: { op: 'regex', property: 'id', value: '^ev-(?:min|cal|funnel)-' } },
  } : rule);
