# MDN Foundry 公司经营与项目交付（`MDNCompany 0.2.0`）

以 MDN Foundry Engine（已升级适配 `v0.3.0`）、SDK 和 Workbench 承载独立的 `MDNCompany` Ontology。操作者与经授权的 PA 用它统一查看待决定事项、临近或受阻承诺、推进中商机、待验收交付物以及自有产品目标与资产清单。Forge 私有仓库持有业务定义及安装验证，Foundry 引擎沿用独立发行和升级流程。[领域术语](CONTEXT.md)

## 系统边界

```mermaid
flowchart LR
    Operator["经营操作者 / Foundry Workbench"] --> Gateway["MDN Foundry Gateway (v0.3.0)"]
    PA["Dots / Grok / Hermes · 分级授权接入"] -.-> Gateway
    Gateway --> Company["MDNCompany 0.2.0 · 公司经营本体"]
    Company --> Store[("公司安装专属 PostgreSQL 17")]
    Company --> Runtime["Actions / Guards / Query Functions / Machinery"]
    CRM["Operation Forge CRM · 已有客户与商机"] -.-> Import["带 Provenance 版本的来源映射"]
    Files["Forge · 合同、交付索引和 D/E/A/P/H 记录"] -.-> Import
    Eigos["EIGOS / TOC 独立业务本体"] -.-> Summary["获准发布的 ProjectSummary"]
    Client["客户项目独立业务本体"] -.-> Summary
    Summary -.-> Import
    Import -.-> Company
```

| 边界 | 管理范围 |
| --- | --- |
| 公司经营 | 组织、联系人（脱敏渠道）、商机、公司项目归属与五维状态、承诺、工作项、阻塞依赖、决定事项、商业节点、公司资产与联邦摘要。 |
| 项目业务 | 各项目（EIGOS、TOC、客户独立本体）独立管理业务对象、规则、凭据、文件、索引和 Agent 记忆。公司侧仅通过获准披露的 `ProjectSummary` 跟踪进展。 |
| 个人私域 | 独立保管私人事项与原始私聊内容，不直接同步进公司本体。 |

## `MDNCompany 0.2.0` 核心能力与向后兼容

`0.2.0` **100% 保留并兼容 `0.1.0` 交付闭环**（原有对象、链接、Action 签名与参数均保持向后兼容），并补齐公司经营层、执行阻塞层、决策层、资产层、联邦摘要层与商业节点层：

### 1. 保留并扩展的核心交付闭环（`0.1.0` 兼容）

`Project → Commitment → DeliverableVersion → AcceptanceReview` 完整延续：
- `Project` 在保留 `kind / objective / businessOwner / primaryOwner` 的基础上，新增有默认值的归属边界（`commissioner / executor / dataScope / ipReusePolicy`）与五维解耦状态（`commercialStage / deliveryStage / deploymentStage / acceptanceStage / billingStage`），支持 `UpdateProjectDimensions` 按维度独立更新。
- `Commitment` 延续 `commitmentMachinery`（`open → in_review → needs_changes / fulfilled`）与 `CommitmentStateLog`、`CanSubmitDeliverable`、`CanRecordAcceptance` 守卫：内部验证证据不可冒充客户验收，旧版本不可验收，乐观锁与请求键幂等继续由 Foundry 事务保证。

### 2. 新增业务对象、写 Actions 与守卫

| 分层 | 对象 | Actions | 关键守卫 / 规则 |
| --- | --- | --- | --- |
| CRM 经营层 | `Organization`、`Person`、`Opportunity` | `RegisterOrganization`、`RegisterPerson`、`RecordOpportunity`、`AdvanceOpportunityStage` | 携带 6 字段 Provenance；`CanAdvanceOpportunityStage` 防止终态 `won / lost` 被再次推进或无意义重复流转 |
| 项目与执行层 | `Project`（扩展）、`WorkItem`、`Dependency` | `UpdateProjectDimensions`、`RecordWorkItem`、`UpdateWorkItemStatus`、`RecordDependency`、`ResolveDependency` | `CanResolveDependency` 限制仅 `active` 依赖可解除/豁免；支持直接标注并链接受阻 `Commitment` / `WorkItem` |
| 决策层 | `Decision`（+ `DecisionStatusLog`） | `RecordDecision`、`ResolveDecision` | `CanResolveDecision` + `decisionMachinery`（`pending → decided → superseded`），终态 `superseded` 不可再改 |
| 公司资产层 | `Asset` | `RegisterAsset` | 管理网站、引擎、连接器、模板等资产的版本、所有者、维护人与复用范围 |
| 跨项目联邦摘要 | `ProjectSummary` | `PublishProjectSummary`、`MarkProjectSummaryStale`、`RevokeProjectSummary` | `CanPublishProjectSummary` 按 `(sourceInstallation, sourceOntology, sourceObjectId, summaryVersion)` 去重防重；`supersedesId` 自动将旧版置 `stale`；撤销后终态不可复活 |
| 商业款项节点 | `CommercialMilestone` | `RecordCommercialMilestone`、`AdvanceCommercialMilestone` | `CanAdvanceCommercialMilestone` 强制核验：要求正式验收的节点必须关联已 `fulfilled` 且存在 `accepted` 结论的 `Commitment`，严禁内部验证冒充触发付款 |

### 3. 经营首页五问只读查询 Functions

以下 6 个只读 Function 均可通过 Gateway `POST /ontology/functions` 或 MCP/SDK 调用（只需 `ontology:read` 权限，可直接提供给只读 PA）：

| Function | 对应经营问题 | 核心输出 |
| --- | --- | --- |
| `ListPendingDecisions` | 1. 哪些事项待我决定？ | 按截止时间排序的 `pending` 决定列表及关联项目/修订 |
| `ListAttentionCommitments` | 2. 哪些承诺受阻或临近到期？ | 未兑现承诺、是否受活动 `Dependency` 阻塞、阻塞明细与是否临近到期 |
| `ListActiveOpportunities` | 3. 哪些商机正在推进？ | 未终结商机列表、所属组织、阶段、下一步与预计金额汇总 |
| `ListPendingAcceptances` | 4. 哪些交付物已提交待验收？ | `in_review` 承诺的当前交付版本及内部验证来源（尚无验收结论） |
| `ListOwnedProductsAndAssets` | 5. 自有产品目标与公司资产现状？ | `owned_product` 项目目标、部署/交付阶段及公司 `Asset` 台账清单 |
| `GetExecutiveOverview` | 经营首页一键聚合 | 汇总上述五问 + 有效非过期 `ProjectSummary` 数与未结清 `CommercialMilestone` 数 |

## 用 Foundry `v0.3.0` 验证

本版本核对的引擎为 **Foundry `v0.3.0`**（源码提交 `5b8a42c`），使用本地已构建的 `dist/engine` 打包并通过回环地址临时 PostgreSQL 17 实跑验证。

从 Forge 仓库根目录打包并运行 `engine.js check`（`MDN_PACKAGE_DIR` 需为绝对路径）：

```sh
node mdn-foundry/package-installation.mjs "$FOUNDRY_ENGINE_DIR" "$MDN_PACKAGE_DIR"
EIGOS_SOLUTION_MANIFEST="$MDN_PACKAGE_DIR/installation.json" node "$FOUNDRY_ENGINE_DIR/apps/engine.js" check
```

打包器调用引擎的模型校验器与 Machinery 日志生成器生成 `installation.json`（固定 `MDNCompany 0.2.0` 定义摘要与 `implementation.mjs` 的 SHA-256），共包含 17 个对象类型（15 个业务对象 + `CommitmentStateLog` + `DecisionStatusLog`）、1 个 `ProcessLog` 接口、27 条链接、21 个 Action 与 36 个 Function（21 个编辑 Function + 9 个守卫 Function + 6 个只读查询 Function）。

使用回环地址的临时 PostgreSQL 17（口令须为 `synthetic-only`）执行完整回归与 `0.2.0` 验证：

```sh
MDN_TEST_DATABASE_URL="postgres://postgres:synthetic-only@127.0.0.1:<port>/postgres" \
  node mdn-foundry/verify-installation.mjs "$FOUNDRY_ENGINE_DIR"
```

验证脚本全部使用合成数据，启动真实 Foundry `v0.3.0` Gateway HTTP 入口并在退出时自动清理临时 schema 与打包目录，覆盖 16 组用例：
- `0.1.0` 全量回归：`authorization`、`owner-isolation`、`acceptance-evidence`、`revision-conflict`、`concurrent-submit`、`idempotency`、`version-lineage`、`machinery-log`；
- `0.2.0` 新增能力：`project-dimensions`、`crm-entities`、`workitem-dependency-blocking`、`decision-lifecycle`、`owned-products-assets`、`project-summary-federation`、`commercial-milestone-guard`、`executive-query-functions`。
