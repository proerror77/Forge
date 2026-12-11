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
- **人工编辑字段隔离**：两类数据源的 `properties` 映射与投影白名单均**不包含** `legalName`、`confirmationState`、`recordedAt`、`updatedAt`；运行时为 `Organization` 与 `Person` 配置 `edit_policy: 'user_wins'`，确保 `UpdateOrganizationProfile` / `UpdatePersonProfile` / `MergeOrganizations` 写入的人工核实值在后续 `submit_index` 重放后持续保留。这是字段权威上线前的策略，上线后的规则见下文“字段权威”。
- **保留前缀守卫**：`CanRegisterOrganization` 与 `CanRegisterPerson` 拒绝手工登记 `org-acc_`、`org-par_`、`person-con_` 前缀 ID；CRM 实体间图谱关系（`PersonOrganization`、`OpportunityOrganization`、`OpportunityPrimaryContact`）由纯链接幂等 Action `LinkCrmRelationships` 维护，不触碰对象属性。
- **人/组织/证据单一事实源**：所有业务对象不存冗余的负责人/组织/验收人/证据 URI 文本属性，统一通过强类型 `Person`、`Organization`、`Evidence` 链接表达，只读查询按需遍历派生显示名。审计身份字段（`Decision.decidedBy`、`Decision.supersededByActor`、`AcceptanceReview.recordedBy`）记录操作主体标识（`principal.clientId ?? principal.owner`），不属于自然人链接。

## 字段权威

每个字段只有一个负责方：某个数据源、几个数据源按优先级、来源给起始值后归 MDN（`initial`），或者 MDN。设计与实现记录见 `docs/FIELD-AUTHORITY-DESIGN.md`。

### 规则在哪里

- `implementation.mjs` 的 `FIELD_AUTHORITY`：`Organization`、`Person`、`Asset`、`Opportunity`、`CommunicationIntake`、`Evidence`、`ScheduleEvent`、`WebPage`、`FeishuTaskCompletionSignal` 各自代表什么、怎样判定来源对象、每个字段由谁负责。`test/field-authority.test.mjs` 校验它与本体一致。
- 守卫：全部操作和编辑函数注册时都经过 `guarded()`。MDN 内部写来源负责的字段、创建来源对象，或者 CRM 同步身份写 MDN 负责的字段，都会抛出 `FieldAuthorityError`，消息写明该到哪里修改。经 HTTP 或 MCP 调用时，引擎只返回 500 “Internal server error”，具体消息在网关日志里。
- 引擎冲突策略由 `deriveEditPolicies()` 推导，统一经 `deploy/edit-policies.mjs` 的 `applyEditPolicies()` 写入，每次都传完整的字段策略与来源优先级。

### 来源字段到哪里修改

| 负责方 | 修改位置 |
| --- | --- |
| CRM（组织、联系人，以及商机的 CRM 字段） | 在 CRM 中修改，下一次同步后生效 |
| 销售资料库 | Forge `sales/` 目录 |
| 会议纪要 | 会议纪要原文 |
| 日历（行程的时间、地点、议程） | 在日历中修改；改期用 `RequestScheduleEventReschedule`，没有外部组织的内部行程自动发送更新，客户或外部组织的行程先审批，新时间在日历同步回来后显示 |
| 站点巡检 | 修改并部署站点 |
| Google Search Console、沟通采集、增长归因 | 采集到的观测，不能在 MDN 中修改 |
| 飞书任务 | 飞书任务 |

- 商机：CRM 同步只更新 `name`、`opportunityType`、`amount`、`currency`、`pricingStatus`、`winRate` 等 CRM 字段。`stage`、`nextAction`、`nextActionDue` 在新建时取 CRM 的起始值，之后归 MDN。
- 合并进来的组织名称记在 MDN 负责的 `mergedAliases`；按名称匹配组织的脚本统一用 `sync/organization-names.mjs` 的 `organizationNames()`。
- 行程和来源证据上的 `ownerPersonId`、`matchedOrganizationId`、`matchedOpportunityId` 由 `ReconcileSourceLinks` 对账成链接。规则 `rule-reconcile-schedule-event-links`、`rule-reconcile-evidence-links` 在这些 ID 变化或对象新增时触发。
- 人员、组织或商机新增时，另外三条规则调用 `ReconcileTargetLinks`，按当前来源字段中的规范 ID 精确补链。人工登记证据与未列入 `FIELD_AUTHORITY.idLinks` 的链接继续由各自操作管理。

### 上线步骤（需负责人单独批准）

1. 安装 `MDNCompany 0.8.2`，同时更新运行时副本：`pa/mcp-permissions-matrix.json` 复制为 `$MDN_COMPANY_HOME/runtime/mcp-permissions-matrix.json`；`sync/` 下本次改过的脚本（`sync-crm-state`、`sync-schedules`、`sales-lookup`、`collect-comm-intake`、`collect-social-job-leads`、`extract-pipeline-inputs`、`extract-aux-pipeline-inputs`、`run-pre-meeting-brief`、`bridge-personal-business-commitments`）连同新增的 `organization-names.mjs` 复制到 `$MDN_COMPANY_HOME/runtime/sync/`。然后运行 `node capabilities/provision-advanced-capabilities.mjs`，更新已保存的商机推进手册工作流和 Q4 经营方案评估套件：旧定义会改 CRM 商机的 `sourceVersion`、金额和赢率，装上 0.8.2 后会被拒绝，发布证明也会因此不通过。
2. 运行 `node deploy/apply-field-authority.mjs --report`（只读），由负责人逐条决定导出的人工值保留还是放弃；要保留的值先在来源系统里改好。报告里的 `crmWriteback` 必须没有 MDN 登记的对象：`pipeline-inputs/` 下的 `crm_organizations.csv`、`crm_persons.csv` 经 D1 管道写回 CRM 数据源，切换策略后，回写的旧值会盖掉 MDN 登记的组织和人员上的修改。新的 `extract-pipeline-inputs.mjs` 只导出 CRM 对象，约 10 分钟内会重写这两个文件；没重写之前 `--apply` 会拒绝执行。
3. 运行 `node deploy/apply-field-authority.mjs --apply`。脚本先检查名称和发布权限，按触发对象类型准备五个已发布的工作流，再补 `mergedAliases`、写策略、绑定对账规则并回填存量链接。输出包含绑定的工作流、发布修订号和未解析的 ID。
4. 策略写入之后，再用 `deploy/install-seo-geo-extract-launchd.mjs` 重新安装站点巡检抽取器；顺序反过来时，巡检的 `unknown` 可能盖过 GSC 的 `indexed`。
5. 某个来源下一次提交某一行时，这一行上的旧人工值让位于来源的值；来源不再提交的行、或数据行里没有的字段，人工值会一直保留，需要清除的另行处理并取得批准。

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
