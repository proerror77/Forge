# MDN Foundry 公司经营与项目交付（`MDNCompany 0.3.0`）

以 MDN Foundry Engine（`v0.10.0`，提交 `0e6aca9`）、Indexing / Object Set / Machinery / Scenario Review / Scenario Evaluation / Automate 运行时与受限 OSDK 承载独立的 `MDNCompany` Ontology。操作者与经分级授权的 PA 用它统一查看待决定事项、临近或受阻承诺、推进中商机、待验收交付物以及自有产品目标与资产清单。Forge 私有仓库持有业务定义及安装验证，Foundry 引擎沿用独立发行和升级流程。[领域术语与规范](CONTEXT.md)

## 系统边界

```mermaid
flowchart LR
    Operator["经营操作者 / Foundry Workbench"] --> Gateway["MDN Foundry Gateway (v0.10.0)"]
    PA["Scoped PA Profiles (Sales / Delivery / Executive / Curator)"] -.->|"Default-Deny Allowlist + Sanitizer + Scenario Review HITL"| Gateway
    Gateway --> Company["MDNCompany 0.3.0 · 公司经营本体"]
    Company --> Store[("公司安装专属 PostgreSQL 17")]
    Company --> Runtime["5 Interfaces / 4 Machineries / 36 Actions / 19 Guards / Object Sets"]
    CRM["Operation Forge CRM · 已有客户与商机"] -.->|"submit_index (user_wins) + LinkCrmRelationships"| Company
    Files["Forge · 合同、交付索引和 D/E/A/P/H 记录"] -.-> Company
    Eigos["EIGOS / TOC / 客户独立本体"] -.->|"ProjectSummary (4-tuple + Evidence idempotent)"| Company
```

| 边界 | 管理范围 |
| --- | --- |
| 公司经营 | 组织（数据源同步字段与人工核实 `legalName` / `confirmationState` 经 `user_wins` 隔离）、M:N 联系人（脱敏渠道）、ISO 币种商机、项目归属链接与五维状态、承诺与 1:N 验收标准、工作项、单目标强类型 `Blockable` 阻塞依赖、决定事项、商业节点、公司资产与联邦摘要。 |
| 项目业务 | 各项目（EIGOS、TOC、客户独立本体）独立管理业务对象、规则、凭据、文件、索引和 Agent 记忆。公司侧仅通过获准披露的 `ProjectSummary` 与绑定 `Evidence` 跟踪进展。 |
| 个人私域 | 独立保管私人事项与原始私聊内容，不直接同步进公司本体。 |

## `MDNCompany 0.3.0` 核心架构（Palantir Ontology 合规）

### 1. Shared Properties、Interfaces 与单一事实源图关系

- **10 个 Shared Properties**：`id`、`name`、`sourceSystem`、`sourceId`、`sourceVersion`、`occurredAt`、`recordedAt`（不可变首次记录时间）、`updatedAt`、`confirmationState`、`dueAt`。
- **5 个正式 Interfaces**：
  - `ProvenanceTracked`（12 类业务对象实现）：统一溯源与 `recordedAt`/`updatedAt` 审计语义；
  - `Accountable`（7 类业务对象实现：`Project`、`Commitment`、`Opportunity`、`WorkItem`、`Decision`、`Dependency`、`Asset`）：零冗余文本属性，统一规范责任人链接 `accountablePerson → Person`；
  - `Blockable`（4 类业务对象实现：`Commitment`、`WorkItem`、`Project`、`CommercialMilestone`）：声明 `blockingDependencies → Dependency` 反向链接与 `recordBlocker` 接口 Action（映射至 `RecordDependency` 的 `target → blockedTarget`）；
  - `Scenario`（`OntologyScenario`）与 `ProcessLog`（4 类 Machinery 日志）。
- **零重复文本所有权 / 证据属性**：所有业务对象均已消除与图链接重复的文本字段（负责人、业务所有者、委托方、执行方、承诺对象、阻塞责任人、决策人、资产所有/维护人、验收人、摘要证据 URI 文本），全部改由强类型 `Person` / `Organization` / `Evidence` 链接作为唯一事实源，并在只读查询中通过 `batchFollow` 派生显示名。
- **48 条业务链接（+ 4 条 ProcessLog 链接 = 52 条）**：
  - 13 条规范 `Person` / `Organization` 归属、委托、执行、决策与验收链接：`ProjectBusinessOwnerOrg`、`ProjectPrimaryOwnerPerson`、`ProjectCommissionerOrg`、`ProjectExecutorOrg`、`CommitmentOwnerPerson`、`CommitmentRecipientOrg`、`OpportunityOwnerPerson`、`WorkItemOwnerPerson`、`DependencyBlockerOwnerPerson`、`DecisionDeciderPerson`、`AssetOwnerOrg`、`AssetMaintainerPerson`、`ReviewReviewerPerson`；
  - 4 条显式单目标阻塞链接：`DependencyBlockedCommitment`、`DependencyBlockedWorkItem`、`DependencyBlockedProject`、`DependencyBlockedMilestone`（`RecordDependency` 仅接受单一 `blockedTarget: Blockable` 并只建立对应唯一链接）；
  - `CommitmentCurrentDelivery`、`DecisionSupersedes`、`SummarySupersedes`、`ProjectSummaryEvidence`、`EvidenceOrganization`、`EvidenceOpportunity`、`OrganizationMergedInto`、`OrganizationMergeDecision`；
  - `CriterionCommitment`（1:N 多项验收标准）与 `PersonOrganization`（M:N 一人多组织）。

### 2. Real Datasource Ingestion（`submit_index` + `user_wins`），无双写路径

| DataSource | 绑定对象 | 快照读函数 | 同步与人工编辑边界 |
| --- | --- | --- | --- |
| `CrmOrganizationSource` | `Organization` | `ReadCrmOrganizationSnapshot` | 仅映射 CRM 系统字段，排除人工编辑态字段（`legalName`、`confirmationState`、`recordedAt`、`updatedAt`）；配合 `edit_policy: user_wins` 经 `submit_index` + Indexer 落盘 |
| `CrmPersonSource` | `Person` | `ReadCrmPersonSnapshot` | 仅映射脱敏 CRM 字段（`channelRef` 等），排除 `confirmationState`、`recordedAt`、`updatedAt`；配合 `edit_policy: user_wins` 经 `submit_index` + Indexer 落盘 |

- **单一写入边界**：已彻底移除所有 CRM 双写 Action；`CanRegisterOrganization` 与 `CanRegisterPerson` 守卫拒绝手工登记保留的 CRM 前缀（`org-acc_`、`org-par_`、`person-con_`），确保手工记录与外部数据源记录互不冲突。
- **纯链接维护**：新增幂等纯链接 Action `LinkCrmRelationships`（`CanLinkCrmRelationships` 校验），用于为已入库的 `Person` 精确替换 M:N `PersonOrganization` 集合，以及维护 `Opportunity` 的 `Organization` / `primaryContact` 链接，永不修改对象属性。

### 3. 强约束 Machinery 状态机、Guards 与原生 Scenario Review

- **共享状态机跃迁表**：`Opportunity` 与 `CommercialMilestone` 由同一份导出表（`OPPORTUNITY_LEGAL_TRANSITIONS`、`MILESTONE_LEGAL_TRANSITIONS`）同时驱动 Machinery 定义与 Action Guard，保证流程定义与执行守卫零偏差：
  - **`Opportunity`**（`research < lead < qualified < proposal < negotiation`；`won` / `lost` 为终态）：允许前推至任意后续活跃阶段或 `won`，任意活跃阶段可转 `lost`，仅允许**回退一步**（如 `negotiation → proposal`）；禁止同阶段空转、跨两步及以上回退及修改终态；
  - **`CommercialMilestone`**：`paid` **仅**可由 `invoiced` 到达（移除 `disputed → paid`）；`disputed` 仅可恢复至 `trigger_met | invoiced | waived`；前置校验正式验收结论、发票引用与收款凭证。
- **核心 Action 必填规范引用**：`RegisterProject`（`businessOwnerOrg`、`primaryOwnerPerson`，可选 `commissionerOrg`/`executorOrg`）、`RecordCommitment`（`ownerPerson`、`recipientOrg`）、`RecordOpportunity`（`ownerPerson`）、`RecordWorkItem`（`ownerPerson`）、`RecordDecision`（`deciderPerson`）、`RegisterAsset`（`ownerOrg`、`maintainerPerson`）、`RecordAcceptance`（`reviewerPerson`）全部在 `parameters.required` 与 `objectParameters` 强制声明。
- **联邦摘要证据闭环**：`PublishProjectSummary` 接收结构化 `evidence` 记录（`sourceRef`、`sourceVersion`、`occurredAt` 等），自动创建 `Evidence(kind: 'project_summary_source')` 并绑定 `ProjectSummaryEvidence`；按四元组与关联证据字段实施同内容幂等返回（200）与篡改拒绝（409）。
- **原生 HITL Scenario Review + Merge + Scenario Evaluation**：内置 `Scenario`、`OntologyScenario`、5 个规范审阅 Action 与声明式合并 Action `MergeScenarioProposal`；全部非数据源 JS handler 声明 `scenarioEvaluation = true` 与确定性评估时间戳，并在多实体写入中原生采用 `graph.createBatch` / `graph.linkBatch`。
- **Workbench 渲染语义与跨流程 Machinery 度量**：共享属性、接口、业务对象与核心属性全面声明 `typeClasses`、`format`（`currency`、`percent`、`number`、`date`）与 `renderHints`；4 套 Machinery 状态机均配备非终态 `dwellSeconds` SLA、`CommitmentStateLog → CommercialMilestoneStatusLog` 子流程（`subprocesses`）、跨流程前置条件（`execution.requires`）以及 `green / amber / red` 颜色阈值度量。

### 4. 只读查询 Functions 与授权解耦

所有 7 个经营只读 Function 均使用 `objects.linkedTargets` 批量遍历规范链接并派生显示名称，业务代码内零身份/Scope 硬编码判断：

| Function | 对应经营问题 | 核心输出与披露边界 |
| --- | --- | --- |
| `ListPendingDecisions` | 1. 哪些事项待我决定？ | 待决定列表 + `deciderName`、`deciderPersonRef`、`projectRef` |
| `ListAttentionCommitments` | 2. 哪些承诺受阻或临近到期？ | 未兑现承诺 + `recipientName`/`recipientOrgRef`、`primaryOwnerName`/`ownerPersonRef` 及阻塞明细 |
| `ListActiveOpportunities` | 3. 哪些商机正在推进？ | 按业务轨道、确认状态和币种分组（`byTrackAndConfirmation`）。`confirmedClientSales` 只统计已确认的客户销售，排除类型或商业分群标注为招聘的记录，即使其轨道为客户销售。原轨道分组仍保留这些记录。`count` 和 `totalsByCurrency` 仍包含筛选后的所有机会，包括招聘和暂定记录。未提供的确认状态为 `unknown`，金额不可见或明确标记为 `unpriced` 时不计入汇总。零金额和未标记定价状态的历史数字金额照常统计。 |
| `ListPendingAcceptances` | 4. 哪些交付物已提交待验收？ | 基于 `CommitmentCurrentDelivery` 链接的待验收交付版本及规范责任人/对象名 |
| `ListOwnedProductsAndAssets` | 5. 自有产品目标与公司资产现状？ | 自有产品（含委托/执行方组织名）与资产台账 + `ownerName`/`maintainerName` 及对应 `ref` |
| `GetExecutiveOverview` | 标准经营首页聚合 | 汇总五问与摘要/商业节点计数；**始终排除** `executive_only` 摘要与 `client_confidential` 项目及其关联项（`disclosureContext: 'standard'`） |
| `GetExecutiveOverviewIncludingRestricted` | 全量经营首页聚合 | 与 `GetExecutiveOverview` 返回结构一致，包含 `executive_only` 摘要与 `client_confidential` 项目（`disclosureContext: 'restricted_included'`）；**严格通过 Foundry Grants 与 Gateway 白名单仅授予 `operator` / `operator_reviewer`** |

> **原生 Object Set API 使用指南**：
> 日常过滤、聚合与图谱遍历优先使用 Foundry `v0.10.0` 原生端点：
> - 多态接口查询：`POST /ontology/query`（支持 `type: 'ProvenanceTracked' | 'Accountable' | 'Blockable'`）；
> - 多跳 Search Around：`POST /ontology/services/evaluate_set`（如 `{ op: 'traverse', set: { op: 'query', query: { type: 'Blockable' } }, path: [{ link: 'blockingDependencies', as: 'Blockable' }] }`）；
> - 原生分组聚合：`POST /ontology/services/aggregate_set`（如按 `currency` 对 `Opportunity` 做 `sum(amount)`）。

## 在 CRM 审批台复核待跟进线程

每 10 分钟的审批值班会把当前 `follow_up_due` 线程和最近一次同名提案流程一起写入本机 `state/crm-approval-watch.json`。操作员和独立审阅人登录审批台后，在「外联复核」查看当前仍可见的线程。若快照已滞后，先核查值班任务和最近一次成功时间。

- 有未结束流程时，先查看原任务或审批，避免重复提审。
- 已取消的继续保留停止决定。过期、失败或缺少流程时，业务负责人先核对客户回复、派发记录与现有审批，决定是否结案或另行提审。
- 流程完成但线程仍待跟进时，核对本轮业务回执。历史派发和 Agent 任务完成均不能单独证明本轮已经联系客户。

值班只发本机汇总提醒，不重放提案、不联系客户、不修改业务对象。线程离开待跟进状态后会从清单移除。

## 用 Foundry `v0.10.0` 验证

本版本核对的引擎为 **Foundry `v0.10.0`**（源码提交 `0e6aca9`），使用本地已构建的 `dist/engine` 打包并通过回环地址临时 PostgreSQL 17 实跑验证。

从 Forge 仓库根目录打包并运行 `engine.js check`（`MDN_PACKAGE_DIR` 需为绝对路径）：

```sh
node mdn-foundry/package-installation.mjs "$FOUNDRY_ENGINE_DIR" "$MDN_PACKAGE_DIR"
EIGOS_SOLUTION_MANIFEST="$MDN_PACKAGE_DIR/installation.json" node "$FOUNDRY_ENGINE_DIR/apps/engine.js" check
```

打包输出固定 `MDNCompany 0.3.0` 定义摘要与 `implementation.mjs` 的 SHA-256，包含 **20 个对象类型**（15 个业务对象 + `OntologyScenario` + 4 个 Machinery ProcessLog）、**5 个接口**（`ProvenanceTracked`、`Accountable`、`Blockable`、`Scenario`、`ProcessLog`）、**10 个共享属性**、**52 条链接**（48 条业务链接 + 4 条 ProcessLog 链接）、**2 个 Backing Data Sources**、**36 个 Action**（30 个业务 Action + 5 个 Scenario Review Action + `MergeScenarioProposal`）与 **58 个 Function**（30 个编辑 + 19 个守卫 + 7 个只读经营查询 + 2 个数据源快照读取）。

使用回环地址的临时 PostgreSQL 17（口令须为 `synthetic-only`）执行全量 24 组验证（含进程内驱动 `Indexing.runOne()`）：

```sh
MDN_TEST_DATABASE_URL="postgres://postgres:synthetic-only@127.0.0.1:<port>/postgres" \
  node mdn-foundry/verify-installation.mjs "$FOUNDRY_ENGINE_DIR"
```

验证脚本全部使用合成数据，启动真实 Foundry `v0.10.0` Gateway HTTP 入口并在退出时自动清理临时 schema 与打包目录，覆盖核心验收用例：
- 数据源入库与边界：`crm-submit-index-and-user-wins`、`crm-prefix-guards`、`link-crm-relationships`；
- 规范关系与接口：`canonical-links-zero-text-dups`、`dependency-single-target-and-blockable-action`、`accountable-7-types-and-object-sets`；
- 强约束状态机与交付闭环：`opportunity-strict-machinery`、`commercial-milestone-strict-machinery`、`authorization`、`owner-isolation`、`acceptance-evidence`、`revision-conflict`、`concurrent-submit`、`idempotency`、`version-lineage`、`commitment-1n-criteria`、`immutable-recorded-at`、`evidence-links`、`org-merge-governance`、`decision-supersedes-preserves-outcome`、`owned-products-assets-update`、`project-summary-evidence-record-and-idempotency`；
- 视图披露隔离与审阅合并：`executive-overview-standard-vs-restricted`、`scenario-review-and-merge-closed-loop`。
