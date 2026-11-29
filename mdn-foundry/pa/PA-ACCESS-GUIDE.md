# MDNCompany 0.3.0 多入口 PA 受控接入、动态安全与 Scoped OSDK 指南

本指南定义 Dots、Grok、Hermes 及垂直角色 PA（销售 / 交付 / 高管看板 / 受控整理助手）接入 **`MDNCompany 0.3.0`**（运行于 **MDN Foundry `v0.3.0`**，源码提交 `5b8a42c`）的统一协议、最小权限子集、Fail-Closed 动态安全边界、Scoped OSDK 绑定与 HITL Scenario Review 闭环。

配套文件：
- 权限矩阵与角色子集定义：[mcp-permissions-matrix.json](mcp-permissions-matrix.json)（`schemaVersion: 2.0.0`）
- 角色子集强类型 OSDK 封装：[scoped-osdk.mjs](scoped-osdk.mjs)
- 服务端 Fail-Closed 策略与原生安全配置宿主：[resident-host.mjs](../deploy/resident-host.mjs)
- 自动化端到端安全与 HITL 验证套件：[verify-pa-mcp.mjs](verify-pa-mcp.mjs)

---

## 1. 架构总览：四层 Fail-Closed 纵深防御

所有 PA 均不维护独立经营状态副本，也不直连 PostgreSQL 或客户目录，统一通过 Foundry `v0.3.0` Gateway 访问当前已激活（active）的 `MDNCompany 0.3.0` release 与 projection：

```mermaid
flowchart LR
    Sales["Sales PA\npa-sales-readonly"] --> Gate["Layer 3: Fail-Closed Policy Gate\nresident-host.mjs"]
    Delivery["Delivery PA\npa-delivery-readonly"] --> Gate
    Exec["Executive / Dots / Grok / Hermes\npa-executive-readonly · pa-*-readonly"] --> Gate
    Curator["Curator PA\npa-curator-internal"] --> Gate
    Reviewer["HITL Reviewer\nsonic-operator-reviewer\nowner: sonic-reviewer"] --> Gate
    Sonic["Operator\nsonic-operator\nowner: sonic"] --> Gate
    Unknown["Unregistered clientId"] -. "403 Fail-Closed" .-> Gate
    Gate --> Host["Layer 1: Foundry v0.3.0 Gateway\nOAuth Scopes · /mcp · /ontology/*"]
    Host --> Access["Layer 2: Runtime Access\nresource_grants · object_policies · property_security"]
    Access --> PG[("PostgreSQL 17\nobjects · links · scenarios · edit_history")]
```

### 四层服务端硬边界（绝不依赖 Prompt）

1. **Layer 1 — OAuth Transport Scopes（Gateway 硬门禁）**：
   - 所有只读 PA Token 仅含 `ontology:read`，不含 `ontology:write` / `tasks:write`；任何写端点、Scenario 或写服务均被 `requireScope()` 直接拦截返回 `403`。
2. **Layer 2 — Foundry 原生行级与字段级安全（PostgreSQL 级强制执行）**：
   - `eigos.resource_grants`：精确控制 `view_definition`、`view_objects`、`view_property`、`execute_function`、`apply_action`。
   - `eigos.object_policies` + `eigos.security_memberships`：
     - `ProjectSummary` 强制按 `disclosureLevel` 的 `member` 组策略过滤——无 `executive_only` 组的主体在 SQL `WHERE` 阶段即不可见 `executive_only` 摘要，`read_object` 直接抛 `PermissionDenied (403)`。
     - `Project` 按 `dataScope`（`null` 或 `member` 组策略）过滤——无 `client_confidential` 组的主体在 SQL 层不可见客户机密项目。
   - `eigos.property_security`：保护 `CommercialMilestone.amount`、`CommercialMilestone.invoiceRef`、`CommercialMilestone.paymentEvidenceRef` 与 `Person.channelRef`；缺乏显式 `view_property` 授权的主体读取这些字段时由引擎原生置为 `null`。
3. **Layer 3 — Fail-Closed Gateway 子集与响应脱敏门禁（`resident-host.mjs`）**：
   - **P0 Fail-Closed**：任何已认证 Token，只要其 `clientId` **未注册**于 `mcp-permissions-matrix.json`，在 HTTP 与 MCP 均立即返回 **`403 Forbidden`**，绝不放行。
   - **共享 Owner 场景完整对齐**：在多 PA 共享同一公司台账 `owner: "sonic"` 时，对每个请求与响应强制执行角色最小子集白名单（ObjectType / Interface / Link / Function / Action / MCP Tool）、阻断批量 JSON-RPC 偷渡、阻断针对脱敏字段的 `where`/`filter`/`orderBy`/`aggregate_set` 侧信道枚举（403）、阻断受限角色调用 `execute_ontology` Code Mode 旁路（403）、并在 `/ontology/query`、`/ontology/services/read_object`、`/ontology/services/follow_links`、`/ontology/services/evaluate_set`、`/ontology/services/explore_graph`、`/ontology/functions`（含 `GetExecutiveOverview`）与 `/mcp` 全路径强制过滤 `executive_only` 摘要、`client_confidential` 项目与敏感字段。
4. **Layer 4 — HITL Scenario Review 审批合入闭环**：
   - 受控整理助手 `pa_curator` 无法直接对现网修改商机/组织/项目维度等高影响字段，也无法直接调用 `MergeScenarioProposal` 或自批自审；必须在持久化 Scenario 内起草变更，通过 `SubmitScenarioReviewForMerge` 邀请独立主体 `sonic-reviewer`（`clientId: sonic-operator-reviewer`）核对精确 diff 快照并调用 `ApproveAndMergeScenarioReview` 原子合入。

---

## 2. 最小权限角色子集矩阵（`MDNCompany 0.3.0`）

新接入场景应按职责选用最窄角色子集；原有 `pa_readonly`（`pa-dots-readonly` / `pa-grok-readonly` / `pa-hermes-readonly`）保留作为兼容别名，但默认开启全部行级与字段级脱敏保护：

| Profile | 推荐 `clientId` | `owner` | 最小对象/函数子集 | 行级可见性 | 字段级脱敏（强制 `null`） | 写入与 Scenario 策略 |
| --- | --- | --- | --- | --- | --- | --- |
| `pa_sales_readonly` | `pa-sales-readonly` | `sonic` | `Organization`, `Person`, `Opportunity`, `OpportunityStageLog`, `Evidence`, `Project`, `ProjectSummary`；函数限 `ListActiveOpportunities` 等 3 个 | 隐藏 `executive_only` 摘要；隐藏 `client_confidential` 与 `project_restricted` 项目 | `Person.channelRef`（`CommercialMilestone` 整表 `403`） | 全部写 Action 与 Scenario `403` |
| `pa_delivery_readonly` | `pa-delivery-readonly` | `sonic` | `Project`, `Commitment`, `AcceptanceCriterion`, `DeliverableVersion`, `Evidence`, `AcceptanceReview`, `WorkItem`, `Dependency`, `Decision`, `Asset`, `ProjectSummary`, `Organization`, `Person`, `CommitmentStateLog`, `DecisionStatusLog`；函数限交付/待决/验收/资产 4 个 | 隐藏 `executive_only` 摘要；允许查看交付 `client_confidential` 项目 | `Person.channelRef`（`Opportunity` / `CommercialMilestone` 整表 `403`） | 全部写 Action 与 Scenario `403` |
| `pa_executive_readonly` | `pa-executive-readonly` | `sonic` | 15 类经营对象 + 4 个 Machinery ProcessLog + 6 个看板只读函数 | 隐藏 `executive_only` 摘要；拒绝 `GetExecutiveOverview(includeExecutiveOnly:true)` (`403`) | `CommercialMilestone.{amount,invoiceRef,paymentEvidenceRef}`, `Person.channelRef` | 全部写 Action 与 Scenario `403` |
| `pa_readonly`（兼容别名） | `pa-dots-readonly`<br>`pa-grok-readonly`<br>`pa-hermes-readonly` | `sonic` | 同 `pa_executive_readonly`（向后兼容 Dots/Grok/Hermes） | 隐藏 `executive_only` 摘要；隐藏 `client_confidential` 项目 | `CommercialMilestone.{amount,invoiceRef,paymentEvidenceRef}`, `Person.channelRef` | 全部写 Action 与 Scenario `403` |
| `pa_curator` | `pa-curator-internal` | `sonic` | 15 类经营对象 + `OntologyScenario` + 4 个 ProcessLog | 隐藏 `executive_only` 摘要；拒绝 `includeExecutiveOnly:true` | `CommercialMilestone.{amount,invoiceRef,paymentEvidenceRef}`, `Person.channelRef` | 现网仅放行 7 个内部整理 Action + `SubmitScenarioReview*`；Scenario 内可起草 8 个高影响更新提案；`RecordAcceptance` / `ResolveDecision` / `CommercialMilestone` / `MergeScenarioProposal` / `Approve*` / `merge_branch` 一律 `403` |
| `operator_reviewer` | `sonic-operator-reviewer` | `sonic-reviewer`（独立审阅主体） | 全量只读审阅视图 + Scenario Review 服务 | 完整可见待审提案与关联上下文 | 无脱敏（用于人工核验真实 diff） | 仅放行 `ApproveScenarioReview` / `ApproveAndMergeScenarioReview` / `RejectScenarioReview`；禁止直接写业务对象 |
| `operator` | `sonic-operator` | `sonic` | 全量 20 个 ObjectTypes / 5 个 Interfaces / 49 个 LinkTypes / 61 个 Functions / 38 个 Actions | 完整可见（含 `executive_only` 与 `client_confidential`） | 无脱敏 | 完整独占治理权限 + 全量审计回读 |

> **为什么共享 Owner 下的受限 PA 禁用 `execute_ontology`（Code Mode）？**  
> 在共享 `owner: "sonic"` 模式下，`execute_ontology` 运行在 `owner` 的完整数据库上下文中且可返回任意自定义 JSON 结构，外层策略网关无法对任意拼接字符串实施防泄漏审计。因此受限角色统一使用受策略保护的 `query_ontology`、`ontology_read_object`、`ontology_follow_links`、`ontology_evaluate_set`、`ontology_aggregate_set` 与 `evaluate_ontology`；仅 `operator`（或采用独立 `owner` + 原生 PG `object_policies`/`property_security` 的隔离部署）可安全启用 `execute_ontology`。

---

## 3. Role-Scoped Typed OSDK（`scoped-osdk.mjs`）使用指南

`mdn-foundry/pa/scoped-osdk.mjs` 提供绑定到 **`MDNCompany 0.3.0` + 固定 `definitionDigest` + 角色子集清单** 的轻量客户端封装，并可直接联动 Foundry `v0.3.0` 原生 `packages/sdk/generate.js` 输出角色裁剪版 TypeScript `Bindings`：

```js
import { createScopedOntologyClient, generateScopedTypeBindings } from './scoped-osdk.mjs';

const salesClient = await createScopedOntologyClient({
  baseUrl: 'http://127.0.0.1:4780',
  token: () => process.env.MDN_SALES_PA_TOKEN,
  profile: 'pa_sales_readonly',
  expectedOntology: 'MDNCompany',
  expectedVersion: '0.3.0',
  expectedDefinitionDigest: 'bc0b3bf832b54da1406fd63cb3a6f26045b874afa179118fdde5844ffd50922c',
});

// 1. 强契约校验（核对 /health definitionDigest 与 /identity clientId）
await salesClient.verifyContract();

// 2. 子集内对象查询 + 原生 Object Set Search Around (traverse)
const activeDeals = await salesClient.objects.Opportunity.list({ where: { stage: 'proposal' } });
const dealOrgs = await salesClient.objects.Opportunity
  .where({ stage: 'proposal' })
  .traverse('organization')
  .evaluate();

// 3. 越界访问在客户端立即抛 ScopeBoundaryError；即使绕过 SDK 直调 HTTP，服务端仍返回 403
// salesClient.objects.CommercialMilestone -> throws ScopeBoundaryError
// salesClient.actions.RecordAcceptance    -> throws ScopeBoundaryError
```

导出角色裁剪版 TypeScript 类型绑定：

```js
const tsSource = await generateScopedTypeBindings({
  engineDir: '/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine',
  document: publishedDocument,
  definitionDigest,
  profile: 'pa_sales_readonly',
});
```

---

## 4. HITL Scenario Review 审批合入标准闭环

当 `pa_curator` 需要提出现网受限的高影响变更（例如更新商机赢单率/跟进计划 `UpdateOpportunityDetails`、修订组织画像 `UpdateOrganizationProfile` 或项目维度 `UpdateProjectDimensions`）时，严格按以下 4 步执行：

1. **创建持久化 Scenario（`pa_curator`）**：调用 MCP `create_scenario`（`kind: "persisted"`），获得 `{ id: scenarioId, revision: 1 }`。
2. **在隔离 Scenario 内起草变更（`pa_curator`）**：调用 `apply_ontology_action` 并携带 `scenarioId`（例如 `UpdateOpportunityDetails`），现网数据保持不变，Scenario 推进至 `revision: 2`。尝试在 Scenario 内起草 `RecordAcceptance` / `ResolveDecision` / `AdvanceCommercialMilestone` 仍会被网关 `403` 拦截。
3. **提交审批并绑定唯一合法合入动作（`pa_curator`）**：调用 `apply_ontology_action` 执行 `SubmitScenarioReviewForMerge`：
   ```json
   {
     "action": "SubmitScenarioReviewForMerge",
     "requestId": "curator-submit-<slug>",
     "input": {
       "id": "<scenarioId>",
       "revision": 2,
       "reviewers": ["sonic-reviewer"],
       "merge": {
         "action": "MergeScenarioProposal",
         "input": { "scenarioId": "<scenarioId>", "expectedRevision": 3 }
       }
     }
   }
   ```
   > 注意：`merge.input.expectedRevision` 必须为提交后的新修订号 `revision + 1`；`pa_curator` 无法邀请自己，也无法直接调用 `MergeScenarioProposal` 或 `ApproveAndMergeScenarioReview`（均返回 `403`）。
4. **独立人工审阅者检查 Diff 并原子合入（`operator_reviewer`，`owner: "sonic-reviewer"`）**：
   - 调用 `ontology_pending_scenario_reviews` 查看待审列表；
   - 调用 `ontology_inspect_scenario_review({ id: scenarioId })` 逐字段核验 `before`/`after`、`conflicts: false` 与精确哈希 `snapshot`；
   - 调用 `apply_ontology_action` 执行 `ApproveAndMergeScenarioReview({ id: scenarioId, revision: 3, snapshot })`；
   - Foundry 原子批准并把提案合入 `owner: "sonic"` 的现网账本，同时在 `edit_history` 中记录 `action: "MergeScenarioProposal"`、`executor: { kind: "client", id: "sonic-operator-reviewer" }`。

---

## 5. 标准只读查询流与审计回读（`MDNCompany 0.3.0`）

1. **版本与证据回查**：
   - `Commitment` → `currentDelivery` Link（已取代 `0.2.0` 的 `currentDeliveryId` 字符串字段）→ `verification` / `review` → `decisionEvidence`；
   - `Commitment` → `criteria`（1:N 验收标准）与 `scopeEvidence`；
   - 优先使用原生 Object Set（`ontology_evaluate_set` / `ontology_aggregate_set` + `traverse`）执行跨对象图遍历与聚合，减少 N+1 往返。
2. **经营操作者审计回读（`sonic-operator`）**：
   - `ontology_list_action_log`：全量 Action 提交收据与 release 绑定；
   - `ontology_edit_history`：逐修订属性 `before`/`after` 快照与精确 `executor.id`（区分 `pa-curator-internal`、`sonic-operator-reviewer` 与 `sonic-operator`）；
   - `ontology_execution_trace`：因果链追踪；
   - **4 个 Machinery ProcessLog**：`CommitmentStateLog`、`DecisionStatusLog`、`OpportunityStageLog`、`CommercialMilestoneStatusLog`。

---

## 6. 自动化端到端安全验收

```sh
node mdn-foundry/pa/verify-pa-mcp.mjs \
  /Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine \
  "$PWD/mdn-foundry"
```

验证套件在临时回环 Docker PostgreSQL 17（口令 `synthetic-only`，结束后自动清理）与真实 Foundry `v0.3.0` Gateway 上完整验证：
1. 未注册 `clientId` 在 HTTP 与 MCP 全部 Fail-Closed `403`；
2. 共享 Owner 网关层 + Foundry 原生 SQL 层（`object_policies` / `property_security` / `security_memberships` / `resource_grants`）双重验证：`executive_only` `ProjectSummary` 彻底隐藏、`client_confidential` `Project` 按角色隔离、`CommercialMilestone.{amount,invoiceRef,paymentEvidenceRef}` 与 `Person.channelRef` 置空脱敏、侧信道过滤/聚合与 Code Mode 旁路均 `403`；
3. `pa_sales_readonly` / `pa_delivery_readonly` 最小子集越权 `403` 及 `scoped-osdk.mjs` 摘要锁定、Search Around 与裁剪 TS Bindings 生成；
4. 批量 JSON-RPC 偷渡阻断、`pa_curator` 白名单内部整理与独占动作 `403`；
5. `pa_curator → sonic-operator-reviewer` 完整 HITL Scenario Review（起草 → 提审 → 禁止自批/直合 → 独立审阅 Diff → `ApproveAndMergeScenarioReview` 原子合入 → `edit_history` 归因）闭环。
