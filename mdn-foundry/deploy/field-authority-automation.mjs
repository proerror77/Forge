// 字段权威（批次 2）的自动化：数据源对象新增或其 ID 字段变化时，按 ID 对账关系链接。
// 格式与 deploy/activate-v080-seo-geo.mjs 的 SEO_GEO_WORKFLOWS / SEO_GEO_AUTOMATE_RULES 相同，
// 由 deploy/apply-field-authority.mjs 安装。watch 的字段须与 FIELD_AUTHORITY[type].idLinks 一致（静态测试核对）。

export const FIELD_AUTHORITY_WORKFLOWS = [
  {
    name: 'ReconcileSourceLinksWorkflow',
    description: '行程或会议纪要证据新增、或其 ownerPersonId / matchedOrganizationId / matchedOpportunityId 变化时，按 ID 对账关系链接：不一致就替换，ID 为空或目标不存在就移除。',
    steps: [
      {
        name: 'reconcile_source_links',
        action: 'ReconcileSourceLinks',
        input: {
          object: { object: true },
        },
      },
    ],
  },
];

export const FIELD_AUTHORITY_AUTOMATE_RULES = [
  {
    name: 'rule-reconcile-schedule-event-links',
    enabled: true,
    workflowName: 'ReconcileSourceLinksWorkflow',
    query: { type: 'ScheduleEvent' },
    onModified: {
      watch: [{ path: [], properties: ['ownerPersonId', 'matchedOrganizationId', 'matchedOpportunityId'] }],
      includeAdded: true,
    },
  },
  {
    name: 'rule-reconcile-evidence-links',
    enabled: true,
    workflowName: 'ReconcileSourceLinksWorkflow',
    query: { type: 'Evidence' },
    onModified: {
      watch: [{ path: [], properties: ['matchedOrganizationId', 'matchedOpportunityId'] }],
      includeAdded: true,
    },
  },
];
