# MDN Foundry 公司经营与项目交付（`MDNCompany 0.3.0`）

以 MDN Foundry Engine（`v0.3.0`）、Object Set / Machinery / Scenario Review 运行时与受限 OSDK 承载独立的 `MDNCompany` Ontology。操作者与经分级授权的 PA 用它统一查看待决定事项、临近或受阻承诺、推进中商机、待验收交付物以及自有产品目标与资产清单。Forge 私有仓库持有业务定义及安装验证，Foundry 引擎沿用独立发行和升级流程。[领域术语与规范](CONTEXT.md)

## 系统边界

```mermaid
flowchart LR
    Operator["经营操作者 / Foundry Workbench"] --> Gateway["MDN Foundry Gateway (v0.3.0)"]
    PA["Scoped PA Profiles (Sales / Delivery / Executive / Curator)"] -.->|"Fail-Closed Policy + Scenario Review HITL"| Gateway
    Gateway --> Company["MDNCompany 0.3.0 · 公司经营本体"]
    Company --> Store[("公司安装专属 PostgreSQL 17")]
    Company --> Runtime["Interfaces / 4 Machineries / 38 Actions / Guards / Object Sets"]
    CRM["Operation Forge CRM · 已有客户与商机"] -.->|"Backing Data Sources + Sync Actions"| Company
    Files["Forge · 合同、交付索引和 D/E/A/P/H 记录"] -.-> Company
    Eigos["EIGOS / TOC / 客户独立本体"] -.->|"ProjectSummary (4-tuple idempotent)"| Company
```

| 边界 | 管理范围 |
| --- | --- |
| 公司经营 | 组织（结构化字段与人工核实 `legalName` 分离）、M:N 联系人（脱敏渠道）、ISO 币种商机、项目归属与五维状态、承诺与 1:N 验收标准、工作项、强类型 `Blockable` 阻塞依赖、决定事项、商业节点、公司资产与联邦摘要。 |
| 项目业务 | 各项目（EIGOS、TOC、客户独立本体）独立管理业务对象、规则、凭据、文件、索引和 Agent 记忆。公司侧仅通过获准披露的 `ProjectSummary` 跟踪进展。 |
| 个人私域 | 独立保管私人事项与原始私聊内容，不直接同步进公司本体。 |

## `MDNCompany 0.3.0` 核心架构升级（Palantir Ontology 合规）

### 1. Shared Properties、Interfaces 与强类型图关系

- **11 个 Shared Properties**：`id`、`name`、`sourceSystem`、`sourceId`、`sourceVersion`、`occurredAt`、`recordedAt`（不可变首次记录时间）、`updatedAt`、`confirmationState`、`primaryOwner`、`dueAt`。
- **5 个正式 Interfaces**：
  - `ProvenanceTracked`（12 类业务对象实现）：统一溯源与 `recordedAt`/`updatedAt` 审计语义；
  - `OwnedRecord`（`Project`、`Commitment`、`Opportunity`、`WorkItem`、`Asset`）：统一 `primaryOwner` 与 `ownerPerson → Person` 链接；
  - `Blockable`（`Commitment`、`WorkItem`、`Project`、`CommercialMilestone`）：统一 `blockingDependencies → Dependency` 反向链接并约束 `RecordDependency.blockedTarget`；
  - `Scenario`（`OntologyScenario`）与 `ProcessLog`（4 类 Machinery 日志）。
- **45 条业务链接（零字符串伪外键）**：
  - `CommitmentCurrentDelivery` 取代 `currentDeliveryId`；`DecisionSupersedes` 取代 `supersededById`；`SummarySupersedes` 取代 `supersedesId`；新增 `ProjectSummaryEvidence`、`EvidenceOrganization`、`EvidenceOpportunity`、`OrganizationMergedInto`、`OrganizationMergeDecision`；
  - 4 条显式阻塞链接（`DependencyBlockedCommitment`、`DependencyBlockedWorkItem`、`DependencyBlockedProject`、`DependencyBlockedMilestone`）彻底取代 `blockingTargetType`/`blockingTargetId` 字符串多态；
  - 10 条规范 `Person` / `Organization` 归属与审批链接（`ProjectBusinessOwnerOrg`、`ProjectPrimaryOwnerPerson`、`CommitmentOwnerPerson`、`OpportunityOwnerPerson`、`WorkItemOwnerPerson`、`DependencyBlockerOwnerPerson`、`DecisionDeciderPerson`、`AssetOwnerOrg`、`AssetMaintainerPerson`、`ReviewReviewerPerson`）；
  - `CriterionCommitment` 升级为 **1:N**（多项验收标准）；`PersonOrganization` 升级为 **M:N**（一人多组织）。

### 2. Backing `dataSources` 与管道同步 / 人工编辑分离

| DataSource | 绑定对象 | 同步读函数 | 人工拥有 / 受保护边界 |
| --- | --- | --- | --- |
| `CrmOrganizationSource` | `Organization` | `ReadCrmOrganizationSnapshot` | 排除 `legalName`；`SyncOrganizationFromSource` 永不覆写人工 `legalName`、`confirmationState='confirmed'` 或已归并 `superseded` 组织 |
| `CrmPersonSource` | `Person` | `ReadCrmPersonSnapshot` | 仅脱敏 `channelRef`；`SyncPersonFromSource` 永不降级 `confirmed` |
| `CrmOpportunitySource` | `Opportunity` | `ReadCrmOpportunitySnapshot` | `SyncOpportunityFromSource` 支持同阶段明细同步，严禁篡改 `won`/`lost` 终态 |
| `CrmActivityEvidenceSource` | `Evidence` | `ReadCrmActivityEvidenceSnapshot` | 仅存脱敏关键结论与来源指针，通过 `RecordEvidence` 关联 `Organization`/`Opportunity` |

### 3. 完整业务 Action 生命周期、Guards 与 4 套 Machinery 状态机

- **全量 `objectParameters`**：所有 32 个业务 Action 的必填对象引用均在 `objectParameters` 声明（含 `RecordDependency.blockedTarget: 'Blockable'` 接口级约束）；可选对象引用由 Guard 与 Handler 显式校验。
- **补齐生命周期 Action**：`UpdateOrganizationProfile`、`SyncOrganizationFromSource`、`MergeOrganizations`（强制关联已定案 `Decision`）、`UpdatePersonProfile`、`SyncPersonFromSource`、`UpdateOpportunityDetails`（同阶段更新）、`SyncOpportunityFromSource`、`RecordEvidence`、`AddAcceptanceCriterion`、`UpdateCommitmentMetadata`、`UpdateAsset`。
- **关键 Guard 硬化**：
  - `ResolveDecision`（`CanResolveDecision`）：`decided → superseded` 永久保留原 `decisionOutcome`/`rationale`/`decidedAt`/`decidedBy`，仅记录 `supersededAt`/`supersededByActor`/`supersededReason` 并连结 `DecisionSupersedes`；
  - `AdvanceCommercialMilestone`（`CanAdvanceCommercialMilestone`）：将正式验收核验、开票引用与 `paid` 收款凭证校验全部前置到 Guard，严格执行 `scheduled → trigger_met → invoiced → paid`（及 `disputed`/`waived`）状态机；
  - `PublishProjectSummary`（`CanPublishProjectSummary`）：强制 `project` 必填、校验 `expiresAt > occurredAt`，按四元组实现同内容幂等返回（200）与异内容防篡改冲突（409）。
- **4 套 Machinery ProcessLogs**：`CommitmentStateLog`、`DecisionStatusLog`、`OpportunityStageLog`、`CommercialMilestoneStatusLog`（均配置 `execution` 可执行边与金额聚合指标，支持 `machinery_next_actions` 与 `machinery_analysis`）。
- **原生 HITL Scenario Review + Merge**：内置 `Scenario`、`OntologyScenario`、5 个规范审阅 Action（`SubmitScenarioReview`、`ApproveScenarioReview`、`RejectScenarioReview`、`SubmitScenarioReviewForMerge`、`ApproveAndMergeScenarioReview`）与声明式合并 Action `MergeScenarioProposal`。

### 4. 查询 Functions 优化、披露级别过滤与原生 Object Set API 指南

以下 6 个经营只读 Function 均使用 `objects.linkedTargets` 批量关联遍历消除 N+1 查询，并在返回项中携带强类型对象引用（`ref`、`projectRef`、`organizationRef`、`ownerPersonRef` 等）：

| Function | 对应经营问题 | 核心输出与改进 |
| --- | --- | --- |
| `ListPendingDecisions` | 1. 哪些事项待我决定？ | 待决定列表 + `ref`、`projectRef`、`deciderPersonRef` |
| `ListAttentionCommitments` | 2. 哪些承诺受阻或临近到期？ | 未兑现承诺、基于 `DependencyBlockedCommitment` 的阻塞明细与责任人 `ref` |
| `ListActiveOpportunities` | 3. 哪些商机正在推进？ | 未终结商机 + 规范 `amount`/`currency` + 按币种分组的 `totalsByCurrency` |
| `ListPendingAcceptances` | 4. 哪些交付物已提交待验收？ | 基于 `CommitmentCurrentDelivery` 链接的待验收当前交付版本 |
| `ListOwnedProductsAndAssets` | 5. 自有产品目标与公司资产现状？ | 自有产品与资产台账 + `ownerOrgRef` / `maintainerPersonRef` |
| `GetExecutiveOverview` | 经营首页一键聚合 | 汇总五问 + 有效摘要数与未结清商业节点数；默认过滤 `disclosureLevel='executive_only'`，仅经授权非 PA 操作者显式传 `includeExecutiveOnly: true` 方可包含 |

> **原生 Object Set API 使用指南（标准列表、过滤、聚合与跨接口 Search Around）**：
> 日常筛选、分组统计与图谱遍历无需新增自定义 Query Function，请优先使用 Foundry `v0.3.0` 原生只读端点（或对应 MCP 工具）：
> - **条件过滤与多态接口查询**：`POST /ontology/query`（支持 `type: 'ProvenanceTracked' | 'OwnedRecord' | 'Blockable'`、`where`、`filter` 谓词、`orderBy`、`select`、`limit`/`cursor`）；
> - **多跳 Search Around**：`POST /ontology/services/evaluate_set`（使用 `{ op: 'traverse', set, path: [{ link: 'blockingDependencies', as: 'Blockable' }] }` 跨 4 类可阻塞对象一键回查活动依赖）；
> - **原生分组聚合**：`POST /ontology/services/aggregate_set`（例如按 `currency` 对 `Opportunity` 做 `sum(amount)` 与 `count` 聚合）；
> - **流程下一步动作查询**：`POST /ontology/services/machinery_next_actions` 与 `POST /ontology/services/machinery_analysis`。

## 用 Foundry `v0.3.0` 验证

本版本核对的引擎为 **Foundry `v0.3.0`**（源码提交 `5b8a42c`），使用本地已构建的 `dist/engine` 打包并通过回环地址临时 PostgreSQL 17 实跑验证。

从 Forge 仓库根目录打包并运行 `engine.js check`（`MDN_PACKAGE_DIR` 需为绝对路径）：

```sh
node mdn-foundry/package-installation.mjs "$FOUNDRY_ENGINE_DIR" "$MDN_PACKAGE_DIR"
EIGOS_SOLUTION_MANIFEST="$MDN_PACKAGE_DIR/installation.json" node "$FOUNDRY_ENGINE_DIR/apps/engine.js" check
```

打包输出固定 `MDNCompany 0.3.0` 定义摘要与 `implementation.mjs` 的 SHA-256，包含 **20 个对象类型**（15 个业务对象 + `OntologyScenario` + 4 个 Machinery ProcessLog）、**5 个接口**（`ProvenanceTracked`、`OwnedRecord`、`Blockable`、`Scenario`、`ProcessLog`）、**11 个共享属性**、**49 条链接**（45 条业务链接 + 4 条 ProcessLog 链接）、**4 个 Backing Data Sources**、**38 个 Action**（32 个业务 Action + 5 个 Scenario Review Action + `MergeScenarioProposal`）与 **61 个 Function**（32 个编辑 + 19 个守卫 + 6 个只读经营查询 + 4 个数据源快照读取）。

使用回环地址的临时 PostgreSQL 17（口令须为 `synthetic-only`）执行全量 22 组验证：

```sh
MDN_TEST_DATABASE_URL="postgres://postgres:synthetic-only@127.0.0.1:<port>/postgres" \
  node mdn-foundry/verify-installation.mjs "$FOUNDRY_ENGINE_DIR"
```

验证脚本全部使用合成数据，启动真实 Foundry `v0.3.0` Gateway HTTP 入口并在退出时自动清理临时 schema 与打包目录，覆盖 22 组用例：
- `0.1.0` 交付闭环回归：`authorization`、`owner-isolation`、`acceptance-evidence`、`revision-conflict`、`concurrent-submit`、`idempotency`、`version-lineage`；
- `0.3.0` Palantir 合规与治理验证：`commitment-1n-criteria`、`immutable-recorded-at`、`crm-sync-protects-human-fields`、`org-merge-governance`、`person-mn-organizations`、`opportunity-currency-details-machinery`、`evidence-links`、`blockable-interface-dependencies`、`commercial-milestone-guard-machinery`、`decision-supersedes-preserves-outcome`、`owned-products-assets-update`、`project-summary-idempotency-and-links`、`interfaces-and-object-sets`、`executive-query-disclosure-filtering`、`scenario-review-and-merge-closed-loop`。
