# MDNCompany 0.3.0 多入口 PA 受控接入、默认拒绝安全边界与 Scoped OSDK 指南

本指南定义 Dots、Grok、Hermes、垂直角色 PA（销售 / 交付 / 高管看板 / 受控整理助手）以及 **`crm_sync`** 摄入管道接入 **`MDNCompany 0.3.0`**（运行于 **MDN Foundry `v0.10.0`**，源码提交 `0e6aca9`）的统一协议、默认拒绝（Default-Deny）最小权限白名单、通用响应脱敏器、Scoped OSDK 绑定与 HITL Scenario Review 闭环。

配套文件：
- 权限矩阵与默认拒绝白名单：[mcp-permissions-matrix.json](mcp-permissions-matrix.json)（`schemaVersion: 2.0.0`）
- 角色子集强类型 OSDK 封装：[scoped-osdk.mjs](scoped-osdk.mjs)
- 服务端默认拒绝策略门禁与通用脱敏宿主：[resident-host.mjs](../deploy/resident-host.mjs)
- 自动化端到端安全与覆盖率回归套件：[verify-pa-mcp.mjs](verify-pa-mcp.mjs)

---

## 1. 架构总览与诚实的安全边界说明

所有 PA 与 `crm_sync` 均不维护独立经营状态副本，也不直连 PostgreSQL 或客户目录，统一通过 Foundry `v0.10.0` Gateway 访问当前已激活（active）的 `MDNCompany 0.3.0` release 与 projection：

```mermaid
flowchart LR
    Sales["Sales PA\npa-sales-readonly"] --> Gate["Default-Deny Gateway Policy Gate\nresident-host.mjs\nAllowlists · Sanitizer · Non-JSON 403"]
    Delivery["Delivery PA\npa-delivery-readonly"] --> Gate
    Exec["Executive / Dots / Grok / Hermes\npa-executive-readonly · pa-*-readonly"] --> Gate
    Curator["Curator PA\npa-curator-internal"] --> Gate
    CrmSync["CRM Sync Pipeline\ncrm-sync-ingest"] --> Gate
    Reviewer["HITL Reviewer\nsonic-operator-reviewer\nowner: sonic-reviewer"] --> Gate
    Sonic["Operator\nsonic-operator\nowner: sonic"] --> Gate
    Unknown["Unregistered clientId"] -. "403 Fail-Closed" .-> Gate
    Gate --> Host["Foundry v0.10.0 Gateway\nOAuth Scope Gates · /mcp · /ontology/*"]
    Host --> Access["Runtime Access\nDistinct-Owner resource_grants · object_policies · property_security"]
    Access --> PG[("PostgreSQL 17\nobjects · links · scenarios · edit_history")]
```

### 生产强制边界（诚实表述，绝不依赖 Prompt）

1. **单 Owner 共享账本部署的生产强制边界（Gateway 默认拒绝策略 + OAuth Scope 门禁）**：
   - 在单公司账本部署中，所有 PA 角色与 `crm_sync` 共享同一个数据归属分区 `owner: "sonic"`。
   - 在此拓扑下，**真正的生产强制边界是默认拒绝 Gateway 策略门禁（`resident-host.mjs` + `mcp-permissions-matrix.json`）与 OAuth 传输 Scope 门禁（`requireScope()`）**：
     - **Fail-Closed 未知客户端拦截**：任何未注册于 `mcp-permissions-matrix.json` 的 `clientId`，在 HTTP 与 MCP 均直接返回 **`403 Forbidden`**。
     - **全维度默认拒绝白名单**：每个非 `operator` 角色均必须显式声明 `allowedHttpEndpoints`、`allowedServices`、`allowedMcpTools`、`allowedFunctions`、`allowedActions`、`allowedObjects`、`allowedInterfaces` 与 `allowedLinks`；任何未显式列入白名单的端点、服务（含未来新增的引擎服务）、MCP 工具、函数或动作一律返回 **`403`**。对 `InterfaceActionCall`（含 `0.7.0+` 结构化 `{ interface: { type, action, object | implementation }, input }` 与旧格式 `{ interface, action, input }`），网关按本体模型解析对应的具体 Action（如 `Blockable.recordBlocker → RecordDependency`），仅当接口、目标对象类型、行级策略与映射后的具体 Action 全部放行时才予通过。
     - **Machinery 泄漏面封堵**：对任何配置了 `rowPolicies` 或 `propertyRedactions` 的受限角色，服务端同时在 HTTP `/ontology/services/*` 与 MCP `ontology_*` 硬性禁止 `machinery_analysis`、`save_machinery_cases`、`process_status` 与 `machinery_next_actions`（全部返回 `403`），避免流程分析汇总绕过字段或行级脱敏；`aggregate_set` 同步保持 `traverse` 与 `Interface` 跨受保护类型聚合拦截。
     - **受限经营总览函数隔离**：`GetExecutiveOverview` 始终仅返回标准视图（排除 `executive_only` 摘要与 `client_confidential` 项目）；包含受限内容的 **`GetExecutiveOverviewIncludingRestricted`** 仅对 `operator` 与 `operator_reviewer` 放行，所有 PA 与 `crm_sync` 调用均返回 `403`。
     - **单一通用递归响应脱敏器 + 非 JSON 拒绝**：对受限角色的所有放行读响应（涵盖全部 HTTP JSON 端点以及 MCP `structuredContent` 与 `content[].text` 中的每一段 JSON）统一执行递归脱敏——自动丢弃违反 `rowPolicies` 或不在 `allowedObjects` 内的对象记录（若顶层单对象违规则返回 `403`；若从 `{ items, count, blockedCount, dueSoonCount }` 列表中丢弃受限项则同步重算 `count`、`blockedCount` 与 `dueSoonCount`，消除侧信道计数残留），并将 `propertyRedactions` 字段递归置为 `null`；同时拒绝受限角色请求 `Accept: text/event-stream`（`403`），且对任何非 JSON 2xx 响应 Fail-Closed 返回 `403`。
2. **Foundry 原生 PostgreSQL 安全策略（仅区分不同 `owner`）**：
   - `setup-local-resident.mjs` 会幂等配置 Foundry `v0.10.0` 原生 `eigos.resource_grants`、`eigos.object_policies`、`eigos.property_security` 与 `eigos.security_memberships`，并在测试套件中对**独立 `owner`**（例如 `operator_reviewer` 的 `owner: "sonic-reviewer"` 以及独立受限测试主体）完成无外层中间件的纯 SQL 验证。
   - **必须明确**：Foundry 引擎当前将原生授权主体与数据归属分区 `owner` 耦合，因此原生 PG `object_policies` / `property_security` / `resource_grants` **无法区分共享同一个 `owner: "sonic"` 的不同 PA `clientId`**，在共享账本部署中不承担多 PA 之间的角色隔离职责。
3. **HITL Scenario Review 审批合入闭环**：
   - `pa_curator` 无法直接修改现网高影响字段，也无法直接调用 `MergeScenarioProposal` 或自审自批；必须在持久化 Scenario 内起草变更，通过 `SubmitScenarioReviewForMerge` 邀请独立主体 `sonic-reviewer`（`clientId: sonic-operator-reviewer`）核对精确 diff 快照并调用 `ApproveAndMergeScenarioReview` 原子合入。

### 已知限制与引擎特性需求（Known Limitations）

- **单 Owner 主体耦合限制（`FOUNDRY-OWNER-SUBJECT-COUPLING`）**：当前 Foundry `v0.10.0` 引擎在单公司单分区模式下，`resource_grants`、`object_policies`、`property_security` 与 `security_memberships` 按 `principal.owner`（或共享组织分区）求值，而未按 `principal.clientId` / 独立安全主体求值。因此在单公司共享账本模式下，各 PA 角色隔离由默认拒绝 Gateway 中间件 + OAuth Scopes 承担生产强制责任。
- **Engine Feature Request**：
  > Decouple security subject (`principal.subject` / `clientId`) from data owner (`objects.owner`) in Foundry engine so native `resource_grants`, `object_policies`, and `property_security` enforce per-PA natively without Gateway middleware.

---

## 2. 最小权限角色白名单矩阵（`MDNCompany 0.3.0`）

所有非 `operator` 角色均采用严格默认拒绝白名单；原有 `pa_readonly`（`pa-dots-readonly` / `pa-grok-readonly` / `pa-hermes-readonly`）保留作为兼容别名，默认开启完整行级与字段级脱敏：

| Profile | 推荐 `clientId` | `owner` | 最小对象 / 接口 / 函数白名单 | 行级可见性 | 字段级脱敏（强制 `null`） | 写入 / 服务 / 特殊门禁 |
| --- | --- | --- | --- | --- | --- | --- |
| `pa_sales_readonly` | `pa-sales-readonly` | `sonic` | `Organization`, `Person`, `Opportunity`, `OpportunityStageLog`, `Evidence`, `Project`, `ProjectSummary`；接口 `ProvenanceTracked`, `Accountable`；函数限 `ListActiveOpportunities` 等 3 个 | 隐藏 `executive_only` 摘要；隐藏 `client_confidential` 与 `project_restricted` 项目 | `Person.channelRef`（`CommercialMilestone` 整表 `403`） | 全部写 Action、Scenario、`GetExecutiveOverview*`、`machinery_analysis` / `save_machinery_cases` / `process_status` / `machinery_next_actions` 与 SSE 一律 `403` |
| `pa_delivery_readonly` | `pa-delivery-readonly` | `sonic` | `Project`, `Commitment`, `AcceptanceCriterion`, `DeliverableVersion`, `Evidence`, `AcceptanceReview`, `WorkItem`, `Dependency`, `Decision`, `Asset`, `ProjectSummary`, `Organization`, `Person`, `CommitmentStateLog`, `DecisionStatusLog`；接口 `ProvenanceTracked`, `Accountable`, `Blockable` | 隐藏 `executive_only` 摘要；允许查看交付 `client_confidential` 项目 | `Person.channelRef`（`Opportunity` / `CommercialMilestone` 整表 `403`） | 全部写 Action、Scenario、`GetExecutiveOverview*`、`machinery_analysis` 等 4 项 Machinery 服务与 SSE 一律 `403` |
| `pa_executive_readonly` | `pa-executive-readonly` | `sonic` | 15 类经营对象 + 4 个 ProcessLog + 标准 `GetExecutiveOverview` 等看板只读函数 | 隐藏 `executive_only` 摘要 | `CommercialMilestone.{amount,invoiceRef,paymentEvidenceRef}`, `Person.channelRef` | `GetExecutiveOverviewIncludingRestricted`、`machinery_analysis` 等 4 项服务、全部写 Action 与 SSE 一律 `403` |
| `pa_readonly`（兼容别名） | `pa-dots-readonly`<br>`pa-grok-readonly`<br>`pa-hermes-readonly` | `sonic` | 同 `pa_executive_readonly`（向后兼容 Dots/Grok/Hermes） | 隐藏 `executive_only` 摘要；隐藏 `client_confidential` 项目 | `CommercialMilestone.{amount,invoiceRef,paymentEvidenceRef}`, `Person.channelRef` | 同 `pa_executive_readonly`，且隐藏 `client_confidential` 项目 |
| `pa_curator` | `pa-curator-internal` | `sonic` | 15 类经营对象 + `OntologyScenario` + 4 个 ProcessLog + 标准 `GetExecutiveOverview` | 隐藏 `executive_only` 摘要 | `CommercialMilestone.{amount,invoiceRef,paymentEvidenceRef}`, `Person.channelRef` | 现网仅放行 7 个内部整理 Action + `SubmitScenarioReview*`；Scenario 内可起草 8 个高影响提案；`RecordAcceptance` / `ResolveDecision` / `CommercialMilestone` / `MergeScenarioProposal` / `Approve*` / `GetExecutiveOverviewIncludingRestricted` / `machinery_analysis` 等一律 `403` |
| `crm_sync` | `crm-sync-ingest` | `sonic` | `Organization`, `Person`, `Opportunity`, `OpportunityStageLog`；接口 `ProvenanceTracked`, `Accountable`；函数 `ListActiveOpportunities` + 商机守卫 | 不可访问 `Project` / `ProjectSummary`（对象类型层 `403`） | `Person.channelRef`（`CommercialMilestone` 整表 `403`） | 服务仅放行 `read_object` / `follow_links` / `evaluate_set` / `submit_index` / `index_status`；Action 仅放行 `LinkCrmRelationships` / `RecordOpportunity` / `AdvanceOpportunityStage` / `UpdateOpportunityDetails`；其余动作（含 `UpdateOrganizationProfile` / `MergeOrganizations` / `RecordAcceptance` / `ResolveDecision` / `RegisterProject`）及 `GetExecutiveOverviewIncludingRestricted` 一律 `403` |
| `operator_reviewer` | `sonic-operator-reviewer` | `sonic-reviewer`（独立审阅主体） | 全量只读审阅视图 + Scenario Review 服务 + `GetExecutiveOverviewIncludingRestricted` | 完整可见待审提案与关联上下文 | 无脱敏（用于人工核验真实 diff） | 仅放行 `ApproveScenarioReview` / `ApproveAndMergeScenarioReview` / `RejectScenarioReview`；禁止直写业务对象与未列入白名单服务 |
| `operator` | `sonic-operator` | `sonic` | 全量对象 / 接口 / 链接 / 函数（含 `GetExecutiveOverviewIncludingRestricted`） / 动作 / 服务 | 完整可见（含 `executive_only` 与 `client_confidential`） | 无脱敏 | 完整独占治理权限、`user_wins` 冲突策略管理、数据源摄入与全量审计回读 |

> **为什么受限 PA 禁用 `execute_ontology`（Code Mode）？**  
> 在共享 `owner: "sonic"` 模式下，`execute_ontology` 运行在 `owner` 的完整数据库上下文中且可返回任意拼接 JSON，外层策略网关无法对任意代码组合实施防泄漏审计。因此受限角色统一使用受默认拒绝白名单与通用脱敏器保护的结构化接口。

---

## 3. Role-Scoped Typed OSDK（`scoped-osdk.mjs`）使用指南

`mdn-foundry/pa/scoped-osdk.mjs` 提供绑定到 **`MDNCompany 0.3.0` + 固定 `definitionDigest` + 角色默认拒绝白名单** 的轻量客户端封装（支持 `pa_*`、`crm_sync`、`operator_reviewer`、`operator`），并可直接联动 Foundry `v0.10.0` 原生 `packages/sdk/generate.js` 输出角色裁剪版 TypeScript `Bindings`：

```js
import { createScopedOntologyClient, generateScopedTypeBindings } from './scoped-osdk.mjs';

const salesClient = await createScopedOntologyClient({
  baseUrl: 'http://127.0.0.1:4780',
  token: () => process.env.MDN_SALES_PA_TOKEN,
  profile: 'pa_sales_readonly',
  expectedOntology: 'MDNCompany',
  expectedVersion: '0.3.0',
  expectedDefinitionDigest: '7010d9d81d1d5a43294ed8ac6963646b72c129b0b6153b3f95b622f9674dfb4c',
});

// 1. 强契约校验（核对 /health definitionDigest 与 /identity clientId）
await salesClient.verifyContract();

// 2. 子集内对象查询 + 原生 Object Set Search Around (traverse)
const activeDeals = await salesClient.objects.Opportunity.list({ where: { stage: 'proposal' } });
const dealOrgs = await salesClient.objects.Opportunity
  .where({ stage: 'proposal' })
  .traverse('organization')
  .evaluate();

// 3. 越界访问在客户端立即抛 ScopeBoundaryError；即使绕过 SDK 直调 HTTP，Gateway 默认拒绝门禁仍返回 403
// salesClient.objects.CommercialMilestone -> throws ScopeBoundaryError
// salesClient.functions.GetExecutiveOverviewIncludingRestricted -> throws ScopeBoundaryError
// salesClient.actions.RecordAcceptance -> throws ScopeBoundaryError
```

`crm_sync` 专用数据源摄入与关系链接示例：

```js
const crmClient = await createScopedOntologyClient({
  baseUrl: 'http://127.0.0.1:4780',
  token: () => process.env.MDN_CRM_SYNC_TOKEN,
  profile: 'crm_sync',
  expectedOntology: 'MDNCompany',
  expectedVersion: '0.3.0',
});
const tx = await crmClient.indexing.submit({ source: 'CrmOrganizationSource', stream: 'crm-state', offset: 1, mode: 'batch', observedAt, rows, deleted: [] });
const status = await crmClient.indexing.status(tx.id);
await crmClient.actions.LinkCrmRelationships({ person, organizations }, { requestId: 'crm-link-1' });
```

---

## 4. HITL Scenario Review 审批合入标准闭环

当 `pa_curator` 需要提出现网受限的高影响变更（例如 `UpdateOpportunityDetails`、`UpdateOrganizationProfile` 或 `UpdateProjectDimensions`）时，严格按以下 4 步执行：

1. **创建持久化 Scenario（`pa_curator`）**：调用 MCP `create_scenario`（`kind: "persisted"`），获得 `{ id: scenarioId, revision: 1 }`。
2. **在隔离 Scenario 内起草变更（`pa_curator`）**：调用 `apply_ontology_action` 并携带 `scenarioId`，现网数据保持不变，Scenario 推进至 `revision: 2`。尝试在 Scenario 内起草 `RecordAcceptance` / `ResolveDecision` / `AdvanceCommercialMilestone` 仍会被网关 `403` 拦截。
3. **提交审批并绑定唯一合法合入动作（`pa_curator`）**：调用 `SubmitScenarioReviewForMerge`，邀请 `["sonic-reviewer"]` 并绑定 `MergeScenarioProposal`（`expectedRevision = revision + 1`）。`pa_curator` 无法邀请自己，也无法直接调用 `MergeScenarioProposal` 或 `ApproveAndMergeScenarioReview`（均返回 `403`）。
4. **独立人工审阅者检查 Diff 并原子合入（`operator_reviewer`，`owner: "sonic-reviewer"`）**：
   - 调用 `ontology_pending_scenario_reviews` 查看待审列表；
   - 调用 `ontology_inspect_scenario_review({ id: scenarioId })` 逐字段核验 `before`/`after`、`conflicts: false` 与精确哈希 `snapshot`；
   - 调用 `ApproveAndMergeScenarioReview({ id: scenarioId, revision: 3, snapshot })` 原子合入，并在 `edit_history` 中归因 `executor: { kind: "client", id: "sonic-operator-reviewer" }`。

---

## 5. 标准只读查询流与审计回读（`MDNCompany 0.3.0`）

1. **版本、责任人与证据回查（纯 Link 单一事实来源）**：
   - 责任人与组织统一通过 canonical Link 关联（不再存在冗余文本副本字段），并可通过 `Accountable` 接口跨 7 类责任对象统一查询；
   - `Commitment` → `currentDelivery` → `verification` / `review` → `decisionEvidence`，以及 `Commitment` → `recipientOrg` / `ownerPerson`；
   - `ProjectSummary` → `evidence`（结构化 `Evidence` 对象，替代历史纯文本引用）。
2. **经营操作者审计回读（`sonic-operator`）**：
   - `ontology_list_action_log`、`ontology_edit_history`、`ontology_execution_trace`；
   - **4 个 Machinery ProcessLog**：`CommitmentStateLog`、`DecisionStatusLog`、`OpportunityStageLog`、`CommercialMilestoneStatusLog`（受限 PA 仅可查询允许的日志对象，禁止调用 `machinery_analysis` 等分析服务）。

---

## 6. 自动化端到端安全与覆盖率回归验收

```sh
node mdn-foundry/pa/verify-pa-mcp.mjs \
  /Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine \
  "$PWD/mdn-foundry"
```

验证套件在临时回环 Docker PostgreSQL 17（口令 `synthetic-only`，结束后自动清理）与真实 Foundry `v0.10.0` Gateway 上完整验证：
1. **未注册 `clientId` Fail-Closed `403`**（HTTP 与 MCP 全路径）；
2. **全量默认拒绝覆盖率扫描**（覆盖 `pa_sales_readonly`、`pa_delivery_readonly`、`pa_executive_readonly`、`pa_readonly`、`pa_curator`、`crm_sync`）：
   - 逐一调用不在 `allowedMcpTools` 内的全部 MCP 工具（通过服务端全量工具清单核验），断言全部返回 `403`；
   - 动态解析引擎 `packages/runtime/services.js` 注册的全部 `register('<name>'` 服务，逐一调用不在 `allowedServices` 内的每个 `/ontology/services/<name>`，断言全部返回 `403`；
3. **显式安全回归**：
   - `pa_executive_readonly` 调用 `POST /ontology/services/machinery_analysis` 与 MCP `ontology_machinery_analysis`（目标 `CommercialMilestoneStatusLog`）断言 `403`；
   - 受限角色携带 `Accept: text/event-stream` 请求 `/ontology/functions` 与 `/mcp` 断言 `403`；
   - `GetExecutiveOverviewIncludingRestricted` 对所有 PA 与 `crm_sync` 返回 `403`，对 `operator` 与 `operator_reviewer` 返回 `200`；
   - `crm_sync` 最小权限验证（`submit_index` / `index_status` / `LinkCrmRelationships` / `RecordOpportunity` 放行；`RecordAcceptance` / `UpdateOrganizationProfile` / `MergeOrganizations` / `GetExecutiveOverviewIncludingRestricted` 返回 `403`）；
4. **独立 Owner 原生 PG `object_policies` / `property_security` / `resource_grants` 验证**（无外层中间件，验证不同 `owner` 场景）；
5. **Scoped OSDK 摘要锁定、Search Around、裁剪 TS Bindings 与 HITL Scenario Review 完整闭环**。
