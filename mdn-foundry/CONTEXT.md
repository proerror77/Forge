# MDN 公司经营本体（`MDNCompany 0.3.0`）

ManDoNothing 用 `MDNCompany 0.3.0` 统一管理客户关系、商机推进、项目交付与多维状态、多项验收标准与交付版本、依赖阻塞、经营决定、商业款项节点、公司资产复用及跨项目联邦摘要。

## 共享属性、接口与规范标识

### Shared Properties 与 Interfaces（组合优于重复）

`MDNCompany 0.3.0` 通过 11 个 `sharedProperties`（`id`、`name`、`sourceSystem`、`sourceId`、`sourceVersion`、`occurredAt`、`recordedAt`、`updatedAt`、`confirmationState`、`primaryOwner`、`dueAt`）和 5 个正式接口消除重复定义并支持多态查询与 Search Around：

| Interface | 语义契约 | 实现对象类型 |
| --- | --- | --- |
| `ProvenanceTracked` | 统一来源系统、来源标识、来源版本、发生时间、不可变首次记录时间（`recordedAt`）、最后更新时间（`updatedAt`）与确认状态（`confirmationState`） | `Project`、`Commitment`、`Evidence`、`Organization`、`Person`、`Opportunity`、`WorkItem`、`Dependency`、`Decision`、`Asset`、`ProjectSummary`、`CommercialMilestone`（12 类） |
| `OwnedRecord` | 统一主负责人显示名（`primaryOwner`）与强类型 `ownerPerson → Person` 链接 | `Project`、`Commitment`、`Opportunity`、`WorkItem`、`Asset`（5 类） |
| `Blockable` | 可被前置依赖或阻塞关系阻断的对象接口，声明 `blockingDependencies → Dependency` 多态反向链接，并作为 `RecordDependency.blockedTarget` 的强类型 `objectParameters` 约束 | `Commitment`、`WorkItem`、`Project`、`CommercialMilestone`（4 类） |
| `Scenario` | Foundry `v0.3.0` 原生提案审阅接口，配合 `OntologyScenario` 支撑 HITL `Scenario Review` + `MergeScenarioProposal` 闭环 | `OntologyScenario` |
| `ProcessLog` | Foundry Machinery 不可变流程日志接口 | `CommitmentStateLog`、`DecisionStatusLog`、`OpportunityStageLog`、`CommercialMilestoneStatusLog`（4 类） |

### Canonical ID 规范

所有跨源映射与主账本对象均使用单一、确定性的连字符前缀键（符合 `^[A-Za-z0-9][A-Za-z0-9._-]*$`）：

- `Organization`：`org-<sourceId>`（如 `org-acc_recvk7RE13eb36`、`org-par_local-...`）或手工 `org-<slug>`（如 `org-mandonothing`）
- `Person`：`person-<sourceId>`（如 `person-con_reczz28X54ZbqwIW`）或内部 `person-<slug>`（如 `person-sonic`）
- `Opportunity`：`opp-<sourceId>`（如 `opp-opp_recvk7RPbPi1R4`）或手工 `opp-<slug>`（如 `opp-toc-lead`）
- `Evidence`：`ev-<sourceId>`（如 `ev-act_rec...`）；动作派生证据使用 `scope:<commitmentId>`、`verification:<deliveryId>`、`decision:<deliveryId>`、`decision-basis:<decisionId>:<rev>`、`billing-receipt:<milestoneId>:<rev>`、`summary-source:<summaryId>`
- `Project`：`proj-<sourceId>`（如 `proj-del_recvlIDdQQPRak`）或手工 `proj-<slug>` / `prod-<slug>`
- `Commitment` / `AcceptanceCriterion` / `DeliverableVersion` / `AcceptanceReview`：`comm-<slug>`（或约定交付键）、`<commitmentId>` / `<commitmentId>:ac-<k>`、`<commitmentId>:<version>`、`<deliveryId>`
- `WorkItem` / `Dependency` / `Decision` / `Asset` / `CommercialMilestone` / `ProjectSummary`：`wi-<slug>`、`dep-<slug>`、`dec-<slug>`、`asset-<slug>`、`ms-<slug>`、`ps-<sha256(4-tuple)[:24]>`

### Backing Data Sources 与人工编辑分离

externally synced master entities（`Organization`、`Person`、`Opportunity`、`Evidence`）声明 4 个 Foundry `dataSources`（`CrmOrganizationSource`、`CrmPersonSource`、`CrmOpportunitySource`、`CrmActivityEvidenceSource`）：
- **系统同步字段**通过 `SyncOrganizationFromSource`、`SyncPersonFromSource`、`SyncOpportunityFromSource` 增量同步；
- **人工核实字段**（如 `Organization.legalName` 与 `confirmationState = 'confirmed'`）严禁被外部同步覆盖，仅能通过 `UpdateOrganizationProfile`、`UpdatePersonProfile`、`UpdateOpportunityDetails` 或治理归并 `MergeOrganizations` 修改；
- **时间不变式**：`recordedAt` 仅在对象创建时写入一次，后续所有编辑仅更新 `updatedAt`，绝不篡改 `recordedAt`。

## 经营与关系层

### 组织（Organization）

可作为客户、合作方、供应商、潜在客户或内部主体的机构（`orgRole`：`client | partner | vendor | internal | prospect | mixed`）。
- 区分人工核实的法定名称（`legalName`）与历史别名（`aliases`）；
- 结构化拆分为 CRM 客户状态（`customerStatus`：`target | contacted | proposal_sent | negotiation | signed | paused | churned`）、合作方状态（`partnerStatus`：`discussing | onboarding | active | paused | terminated`）、合作类别（`partnerType`：`channel | delivery | tech | referral | supplier | other`）、`industry`、`sourceChannel`、`customerType`、`cooperationMode`，严禁将结构化字段拼入 `notes`；
- 双身份或重复组织归并须通过 `MergeOrganizations` 并绑定已定案（`status = 'decided'`）的治理 `Decision`，建立 `OrganizationMergedInto` 与 `OrganizationMergeDecision` 链接。

### 联系人（Person）

参与商业协作或项目交付的自然人。通过 **M:N** `PersonOrganization`（`Person.organizations ↔ Organization.people`）支持一人归属多个组织；仅记录脱敏渠道引用（`channelRef`）和可达状态（`contactValidity`），不存储私人明文微信号或手机号。同时作为 `Project`、`Commitment`、`Opportunity`、`WorkItem`、`Dependency`、`Decision`、`Asset`、`AcceptanceReview` 的规范责任人/决策人/验收人链接目标。

### 商机（Opportunity）

有出处、责任人（`OpportunityOwnerPerson`）、客户组织（`OpportunityOrganization`）、主联系人（`OpportunityPrimaryContact`）、受控类别（`opportunityType`：`sales | recruiting | financing | channel | research`）、规范金额与 ISO 4217 币种（`amount` + `currency`）、报价状态（`pricingStatus`）与下一步计划的潜在商业合作。
- 通过 `opportunityMachinery` 管理状态机并写入 `OpportunityStageLog`（`research | lead | qualified | proposal | negotiation → won / lost`）；
- `won` / `lost` 为终态；推进阶段使用 `AdvanceOpportunityStage`，同阶段更新明细使用 `UpdateOpportunityDetails`，来源增量同步使用 `SyncOpportunityFromSource`。

### 项目（Project）

有明确目标、业务所有者（`ProjectBusinessOwnerOrg`）和主负责人（`ProjectPrimaryOwnerPerson`）的工作范围（`client_delivery | owned_product | internal_initiative`）。实现 `ProvenanceTracked`、`OwnedRecord` 与 `Blockable`，维护归属边界（`commissioner`、`executor`、`dataScope`、`ipReusePolicy`）与五维解耦状态（`commercialStage`、`deliveryStage`、`deploymentStage`、`acceptanceStage`、`billingStage`）。

### 项目摘要（ProjectSummary）

来自 EIGOS、TOC 或客户独立项目本体获准发布的跨项目经营摘要。
- 必须通过 `ProjectSummaryProject` 关联公司侧 `Project`，并通过 `ProjectSummaryEvidence` 关联来源 `Evidence`；
- `summaryKind` 为受控枚举（`milestone | blocker | risk | release | status_snapshot`），`expiresAt` 须严格晚于 `occurredAt`；
- 按四元组 `(sourceInstallation, sourceOntology, sourceObjectId, summaryVersion)` 实施精确幂等：同四元组同内容返回原对象，同四元组异内容返回 409 Conflict；
- 新版本通过 `SummarySupersedes` 链接替代旧版本并自动将旧版标为 `stale`；撤销（`RevokeProjectSummary`）保留审计且不可复活；`disclosureLevel = 'executive_only'` 对通用只读及 PA 默认不可见。

## 交付、执行与决策层

### 承诺（Commitment）、验收标准（AcceptanceCriterion）、交付版本（DeliverableVersion）与验收结论（AcceptanceReview）

- `Commitment` 实现 `ProvenanceTracked`、`OwnedRecord`、`Blockable`，经 `commitmentMachinery` 写入 `CommitmentStateLog`（`open → in_review → needs_changes / fulfilled`）；当前待验收/已验收版本通过强类型 `CommitmentCurrentDelivery` 链接管理（取消字符串 `currentDeliveryId`）。
- `AcceptanceCriterion` 与 `Commitment` 为 **1:N** 关系（`CriterionCommitment`），支持通过 `AddAcceptanceCriterion` 为未完结承诺追加多项验收标准。
- `DeliverableVersion` 每次提交绑定独立 `version` 与 `internal_verification` 证据；需修改后再次提交必须使用新版本，旧版本不可被验收。
- `AcceptanceReview` 绑定当前版本、指定验收标准（`ReviewCriterion`）、独立于内部验证的 `acceptance_decision` 证据，以及可选规范验收人 `ReviewReviewerPerson`。

### 工作项（WorkItem）与依赖阻塞（Dependency）

- `WorkItem` 实现 `ProvenanceTracked`、`OwnedRecord`、`Blockable`，关联 `Project`、`Commitment` 与 `WorkItemOwnerPerson`。
- `Dependency` 彻底移除字符串多态字段，通过 `RecordDependency(blockedTarget: Blockable)` 及 4 条强类型链接（`DependencyBlockedCommitment`、`DependencyBlockedWorkItem`、`DependencyBlockedProject`、`DependencyBlockedMilestone`）直接指向受阻对象，并支持 `DependencyBlockerOwnerPerson`。

### 决定事项（Decision）

需要明确决策人（`DecisionDeciderPerson`）、影响范围、结论与依据的经营或交付决定，经 `decisionMachinery` 写入 `DecisionStatusLog`。
- 当已定案决定被替代（`decided → superseded`）时，**永久保留原 `decisionOutcome`、`rationale`、`decidedAt`、`decidedBy` 与原 `DecisionEvidence`**，仅写入 `supersededAt`、`supersededByActor`、`supersededReason` 并通过 `DecisionSupersedes` 链接指向新 `Decision`。

### 证据（Evidence）

可追溯来源引用，覆盖 `confirmed_scope | internal_verification | acceptance_decision | outreach_activity | delivery_dispatch | poc_learning | handover_drill | project_summary_source | billing_receipt`。支持通过 `RecordEvidence` 独立登记并链接 `EvidenceOrganization` 与 `EvidenceOpportunity`。

## 商业节点与公司资产层

### 商业节点（CommercialMilestone）

实现 `ProvenanceTracked` 与 `Blockable`，衔接合同/SOW 条款、ISO 4217 金额与付款条件，经 `commercialMilestoneMachinery` 写入 `CommercialMilestoneStatusLog`。
- 严格执行合法状态机流转（`scheduled → trigger_met → invoiced → paid`，及 `disputed` / `waived` 分支）；
- 正式验收校验、开票引用校验与收款凭证校验全部前置在 `CanAdvanceCommercialMilestone` Guard（不满足统一返回 409 Conflict）。

### 公司资产（Asset）

实现 `ProvenanceTracked` 与 `OwnedRecord`，通过 `AssetOwnerOrg`、`AssetMaintainerPerson` 与 `AssetProject` 管理网站、引擎、连接器、模板与方法论资产，支持 `RegisterAsset` 与 `UpdateAsset` 全生命周期维护。
