# MDN 公司经营本体（`MDNCompany 0.3.0`）

ManDoNothing 用 `MDNCompany 0.3.0` 统一管理客户关系、商机推进、项目交付与多维状态、多项验收标准与交付版本、单目标依赖阻塞、经营决定、商业款项节点、公司资产复用及跨项目联邦摘要。

## 共享属性、接口与规范标识

### Shared Properties 与 Interfaces（组合优于重复）

`MDNCompany 0.3.0` 通过 **10 个 `sharedProperties`**（`id`、`name`、`sourceSystem`、`sourceId`、`sourceVersion`、`occurredAt`、`recordedAt`、`updatedAt`、`confirmationState`、`dueAt`）和 **5 个正式接口**消除重复定义并支持多态查询与 Search Around：

| Interface | 语义契约 | 实现对象类型 |
| --- | --- | --- |
| `ProvenanceTracked` | 统一来源系统、来源标识、来源版本、发生时间、不可变首次记录时间（`recordedAt`）、最后更新时间（`updatedAt`）与确认状态（`confirmationState`） | `Project`、`Commitment`、`Evidence`、`Organization`、`Person`、`Opportunity`、`WorkItem`、`Dependency`、`Decision`、`Asset`、`ProjectSummary`、`CommercialMilestone`（12 类） |
| `Accountable` | 无冗余文本属性，声明规范责任人链接 `accountablePerson → Person`（`cardinality: 'one', required: false`） | `Project`、`Commitment`、`Opportunity`、`WorkItem`、`Decision`、`Dependency`、`Asset`（7 类） |
| `Blockable` | 可被前置依赖或阻塞关系阻断的对象接口，声明 `blockingDependencies → Dependency` 反向链接与 `recordBlocker` 接口 Action（映射至 `RecordDependency.blockedTarget`） | `Commitment`、`WorkItem`、`Project`、`CommercialMilestone`（4 类） |
| `Scenario` | Foundry `v0.10.0` 原生提案审阅接口，配合 `OntologyScenario` 支撑 HITL `Scenario Review` + `MergeScenarioProposal` 闭环 | `OntologyScenario` |
| `ProcessLog` | Foundry Machinery 不可变流程日志接口 | `CommitmentStateLog`、`DecisionStatusLog`、`OpportunityStageLog`、`CommercialMilestoneStatusLog`（4 类） |

### Canonical ID 规范

所有跨源映射与主账本对象均使用单一、确定性的连字符前缀键（符合 `^[A-Za-z0-9][A-Za-z0-9._-]*$`）：

- `Organization`：CRM 数据源保留前缀 `org-acc_<id>` / `org-par_<id>`（仅允许经 `CrmOrganizationSource` 入库）；手工或内部组织使用 `org-<slug>`（如 `org-mandonothing`）
- `Person`：CRM 数据源保留前缀 `person-con_<id>`（仅允许经 `CrmPersonSource` 入库）；手工或内部人员使用 `person-<slug>`（如 `person-sonic`）
- `Opportunity`：`opp-<sourceId>` 或手工 `opp-<slug>`
- `Evidence`：`ev-<sourceId>`；动作派生证据使用 `scope:<commitmentId>`、`verification:<deliveryId>`、`decision:<deliveryId>`、`decision-basis:<decisionId>:<rev>`、`billing-receipt:<milestoneId>:<rev>`、`summary-source:<summaryId>`
- `Project`：`proj-<sourceId>` 或手工 `proj-<slug>` / `prod-<slug>`
- `Commitment` / `AcceptanceCriterion` / `DeliverableVersion` / `AcceptanceReview`：`comm-<slug>`、`<commitmentId>` / `<commitmentId>:ac-<k>`、`<commitmentId>:<version>`、`<deliveryId>`
- `WorkItem` / `Dependency` / `Decision` / `Asset` / `CommercialMilestone` / `ProjectSummary`：`wi-<slug>`、`dep-<slug>`、`dec-<slug>`、`asset-<slug>`、`ms-<slug>`、`ps-<sha256(4-tuple)[:24]>`

### Backing Data Sources、单一事实源与 `user_wins` 冲突策略

- **仅声明 2 个真实 CRM Backing Data Sources**：`CrmOrganizationSource`（绑定 `Organization`）与 `CrmPersonSource`（绑定 `Person`），通过 `POST /ontology/services/submit_index` 提交有序批次并由 Foundry Indexer 落盘。
- **人工编辑字段隔离**：两类数据源的 `properties` 映射与投影白名单均**不包含** `legalName`、`confirmationState`、`recordedAt`、`updatedAt`；运行时为 `Organization` 与 `Person` 配置 `edit_policy: 'user_wins'`，确保 `UpdateOrganizationProfile` / `UpdatePersonProfile` / `MergeOrganizations` 写入的人工核实值在后续 `submit_index` 重放后持续保留。
- **保留前缀守卫**：`CanRegisterOrganization` 与 `CanRegisterPerson` 拒绝手工登记 `org-acc_`、`org-par_`、`person-con_` 前缀 ID；CRM 实体间图谱关系（`PersonOrganization`、`OpportunityOrganization`、`OpportunityPrimaryContact`）由纯链接幂等 Action `LinkCrmRelationships` 维护，不触碰对象属性。
- **人/组织/证据单一事实源**：所有业务对象不存冗余的负责人/组织/验收人/证据 URI 文本属性，统一通过强类型 `Person`、`Organization`、`Evidence` 链接表达，只读查询按需遍历派生显示名。审计身份字段（`Decision.decidedBy`、`Decision.supersededByActor`、`AcceptanceReview.recordedBy`）记录操作主体标识（`principal.clientId ?? principal.owner`），不属于自然人链接。

## 经营与关系层

### 组织（Organization）

可作为客户、合作方、供应商、潜在客户或内部主体的机构（`orgRole`：`client | partner | vendor | internal | prospect | mixed`）。
- 区分人工核实的法定名称（`legalName`）与别名列表（`aliases`）；
- 结构化字段：`customerStatus`、`partnerStatus`、`partnerType`、`industry`、`sourceChannel`、`customerType`、`cooperationMode`；
- 重复或双身份组织归并须经 `MergeOrganizations` 并绑定状态为 `decided` 的治理 `Decision`，建立 `OrganizationMergedInto` 与 `OrganizationMergeDecision` 链接。

### 联系人（Person）

参与商业协作或项目交付的自然人。通过 **M:N** `PersonOrganization`（`Person.organizations ↔ Organization.people`）支持一人归属多个组织；仅记录脱敏渠道引用（`channelRef`）与 `contactValidity`，不存储明文私聊或手机号。作为 `Accountable` 与验收人的规范链接目标。

### 商机（Opportunity）

有出处、规范责任人（`OpportunityOwnerPerson`，必填）、客户组织（`OpportunityOrganization`）、主联系人（`OpportunityPrimaryContact`）、受控类别（`opportunityType`）、规范金额与 ISO 4217 币种（`amount` + `currency`）、报价状态与下一步计划的潜在商业合作。
- 通过 `opportunityMachinery` 与共享跃迁表 `OPPORTUNITY_LEGAL_TRANSITIONS` 约束状态机（`research < lead < qualified < proposal < negotiation`；`won` / `lost` 为终态）：允许前推任意步或 `won`、`lost`，仅允许回退一步，禁止同阶段空转、跨两步及以上回退及修改终态；
- 推进阶段使用 `AdvanceOpportunityStage`，同阶段更新明细使用 `UpdateOpportunityDetails`。

### 项目（Project）

有明确目标与多维状态（`commercialStage`、`deliveryStage`、`deploymentStage`、`acceptanceStage`、`billingStage`、`dataScope`、`ipReusePolicy`）的工作范围（`client_delivery | owned_product | internal_initiative`）。实现 `ProvenanceTracked`、`Accountable` 与 `Blockable`。
- `RegisterProject` 强制绑定 `businessOwnerOrg`（`ProjectBusinessOwnerOrg`）与 `primaryOwnerPerson`（`ProjectPrimaryOwnerPerson`），可选绑定 `commissionerOrg`（`ProjectCommissionerOrg`）、`executorOrg`（`ProjectExecutorOrg`）、`clientOrganization` 与 `originOpportunity`，无硬编码默认组织文本。

### 项目摘要（ProjectSummary）

来自 EIGOS、TOC 或客户独立项目本体获准发布的跨项目经营摘要。
- 必须通过 `ProjectSummaryProject` 关联公司侧 `Project`，并在 `PublishProjectSummary` 提交结构化 `evidence` 记录以创建 `Evidence(kind: 'project_summary_source')` 及 `ProjectSummaryEvidence` 链接；
- `expiresAt` 须严格晚于 `occurredAt`；按四元组 `(sourceInstallation, sourceOntology, sourceObjectId, summaryVersion)` 及关联证据字段实施同内容幂等返回（200）与异内容防篡改冲突（409）；
- 新版本通过 `SummarySupersedes` 替代旧版并自动标旧版为 `stale`；撤销（`RevokeProjectSummary`）保留审计且不可复活。

## 交付、执行与决策层

### 承诺（Commitment）、验收标准（AcceptanceCriterion）、交付版本（DeliverableVersion）与验收结论（AcceptanceReview）

- `Commitment` 实现 `ProvenanceTracked`、`Accountable`、`Blockable`，强制绑定 `ownerPerson`（`CommitmentOwnerPerson`）与 `recipientOrg`（`CommitmentRecipientOrg`），经 `commitmentMachinery` 写入 `CommitmentStateLog`（`open → in_review → needs_changes / fulfilled`），通过 `CommitmentCurrentDelivery` 链接管理当前版本。
- `AcceptanceCriterion` 与 `Commitment` 为 **1:N**（`CriterionCommitment`），未完结承诺可通过 `AddAcceptanceCriterion` 追加验收标准。
- `DeliverableVersion` 绑定唯一 `version` 与 `internal_verification` 证据；旧版本不可被验收。
- `AcceptanceReview` 强制绑定当前版本、验收标准（`ReviewCriterion`）、独立于内部验证的 `acceptance_decision` 证据以及规范验收人 `reviewerPerson`（`ReviewReviewerPerson`）。

### 工作项（WorkItem）与依赖阻塞（Dependency）

- `WorkItem` 实现 `ProvenanceTracked`、`Accountable`、`Blockable`，强制绑定 `project` 与 `ownerPerson`。
- `Dependency` 实现 `ProvenanceTracked`、`Accountable`，`RecordDependency` 仅接受单一 `blockedTarget: Blockable`（及可选 `project`、`blockerOwnerPerson`），只创建对应的唯一具体阻塞链接（`DependencyBlockedCommitment`、`DependencyBlockedWorkItem`、`DependencyBlockedProject` 或 `DependencyBlockedMilestone`），也可通过 `Blockable.recordBlocker` 接口 Action 调用。

### 决定事项（Decision）

实现 `ProvenanceTracked` 与 `Accountable`，强制绑定 `deciderPerson`（`DecisionDeciderPerson`），经 `decisionMachinery` 写入 `DecisionStatusLog`。
- 当已定案决定被替代（`decided → superseded`）时，永久保留原 `decisionOutcome`、`rationale`、`decidedAt`、`decidedBy` 与原 `DecisionEvidence`，仅写入 `supersededAt`、`supersededByActor`、`supersededReason` 并连结 `DecisionSupersedes`。

### 证据（Evidence）

可追溯来源引用，覆盖 `confirmed_scope | internal_verification | acceptance_decision | outreach_activity | delivery_dispatch | poc_learning | handover_drill | project_summary_source | billing_receipt`。支持通过 `RecordEvidence` 独立登记并链接 `EvidenceOrganization` 与 `EvidenceOpportunity`。

## 商业节点、公司资产与经营视图隔离

### 商业节点（CommercialMilestone）

实现 `ProvenanceTracked` 与 `Blockable`，经 `commercialMilestoneMachinery` 与共享跃迁表 `MILESTONE_LEGAL_TRANSITIONS` 严格约束流转：`paid` 仅可由 `invoiced` 到达（禁止 `disputed → paid`），`disputed` 仅可恢复至 `trigger_met | invoiced | waived`；正式验收、发票引用与收款凭证校验全部前置在 `CanAdvanceCommercialMilestone`。

### 公司资产（Asset）

实现 `ProvenanceTracked` 与 `Accountable`，强制绑定 `ownerOrg`（`AssetOwnerOrg`）与 `maintainerPerson`（`AssetMaintainerPerson`），可选关联 `AssetProject`，支持 `RegisterAsset` 与 `UpdateAsset`。

### 经营概览视图分离（授权移出业务代码）

- `GetExecutiveOverview`：标准经营视图，**无条件**排除 `disclosureLevel = 'executive_only'` 的 `ProjectSummary` 与 `dataScope = 'client_confidential'` 的 `Project` 及其关联项，业务逻辑不读取 `clientId` 或权限 Scope；
- `GetExecutiveOverviewIncludingRestricted`：返回同构全量视图（含受限项目与高管摘要），访问权限完全交由 Foundry Grants 与 Gateway 策略白名单控制（仅 `operator` / `operator_reviewer` 可调用，所有 PA 角色拒绝）。
