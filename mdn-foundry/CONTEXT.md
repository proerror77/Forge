# MDN 公司经营本体（`MDNCompany 0.2.0`）

ManDoNothing 用这个本体管理从客户关系、商机推进、承诺兑现、阻塞与决策、商业款项节点到自有产品与资产复用的完整经营活动。所有来源映射对象均支持统一 Provenance 字段（`sourceSystem`、`sourceId`、`sourceVersion`、`occurredAt`、`recordedAt`、`confirmationState`）。

## 经营与关系层

### 组织（Organization）

可作为客户、合作方、供应商、潜在客户或内部主体的机构（`orgRole`：`client | partner | vendor | internal | prospect | mixed`）。支持区分法定名称（`legalName`）与历史别名（`aliases`），具体业务角色由其在商机或项目中的关系决定。

### 联系人（Person）

参与商业协作或项目交付的自然人。通过 `PersonOrganization` 关联所属组织，仅记录脱敏渠道引用（`channelRef`）和可达状态（`contactValidity`），不存储私人明文微信号或手机号。

### 商机（Opportunity）

有出处、责任人、阶段（`research | lead | qualified | proposal | negotiation | won | lost`）、金额/报价状态与下一步动作的潜在商业合作。`won` 和 `lost` 为终态，不可再推进；赢单商机仍需签署版合同/SOW 确认正式交付范围。

### 项目（Project）

有明确目标、业务所有者（`businessOwner`）和主负责人（`primaryOwner`）的工作范围，按 `client_delivery | owned_product | internal_initiative` 分类。`0.2.0` 补齐归属边界（`commissioner`、`executor`、`dataScope`、`ipReusePolicy`）与五维解耦状态（`commercialStage`、`deliveryStage`、`deploymentStage`、`acceptanceStage`、`billingStage`），避免把内部完成、交付发出、上线部署、客户验收或回款混为一谈。

### 项目摘要（ProjectSummary）

来自 EIGOS、TOC 或客户独立项目本体获准发布的跨项目经营摘要。包含 `sourceInstallation`、`sourceOntology`、`sourceObjectId`、`summaryVersion`、`occurredAt`、`disclosureLevel`、`status`（`active | stale | revoked`）与 `evidenceRef`。以 `(sourceInstallation, sourceOntology, sourceObjectId, summaryVersion)` 为去重键防重复发布；新版本通过 `supersedesId` 替代旧版本时自动将旧版置为 `stale`；撤销操作（`RevokeProjectSummary`）保留审计记录且终态不可复活。

## 交付、执行与决策层

### 承诺（Commitment）

对明确对象作出的业务约定，具有负责人、日期或触发条件（`dueCondition` / `dueAt`）及已确认的范围依据。通过 `commitmentMachinery` 管理状态机（`open → in_review → needs_changes / fulfilled`），所有状态跃迁写入只读 `CommitmentStateLog`。

### 工作项（WorkItem）

为兑现承诺或达成项目目标安排的具体执行事项（`todo | in_progress | blocked | done | cancelled`），可关联 `Project` 与 `Commitment`。

### 依赖与阻塞（Dependency）

显式标注阻碍承诺、工作项、项目或商业节点推进的前置依赖（`blocks | requires_input | depends_on | external_wait`），维护 `active | resolved | waived` 状态及解除责任人与说明。经营查询基于活动依赖识别受阻承诺。

### 决定事项（Decision）

需要明确决策人（`decider`）、影响范围（`affectedScope`）、结论（`decisionOutcome`）与依据（`rationale` / `basisEvidence`）的经营或交付决定。通过 `decisionMachinery` 管理状态机（`pending → decided → superseded` 或 `pending → superseded`），状态跃迁写入 `DecisionStatusLog`。

### 交付版本（DeliverableVersion）

对某项交付物的一次可定位提交，带有制品引用（`artifactRef`）、唯一版本标识（`version`）与提交时核对的承诺修订（`submittedAgainstRevision`）。需修改后再次提交必须使用新版本，旧版本不可被验收。

### 验收标准（AcceptanceCriterion）

由合同、确认范围或适用验收规则约定的可核对条件，绑定对应承诺与验收结论。

### 验收结论（AcceptanceReview）

适格确认人或约定规则对当前待验收交付版本及对应标准作出的结论（`accepted | needs_changes`），必须提供独立于内部验证的来源证据（`decisionEvidence`）与确认权依据（`authorityBasis`）。

### 证据（Evidence）

支持具体业务事实的可追溯来源引用，包含 `kind`（`confirmed_scope | internal_verification | acceptance_decision | outreach_activity | delivery_dispatch | poc_learning | handover_drill | project_summary_source | billing_receipt`）、`sourceRef`、`sourceVersion`、`occurredAt`、`recordedAt` 以及可选的来源系统与脱敏摘要说明。

## 商业节点与公司资产层

### 商业节点（CommercialMilestone）

轻量衔接合同/SOW 条款（`contractRef`）、付款触发条件（`triggerCondition`）、关联承诺与应收/收款凭证状态（`scheduled | trigger_met | invoiced | paid | disputed | waived`）。当 `requiresAcceptedCommitment` 为真时，引擎守卫强制校验关联承诺已 `fulfilled` 且当前版本具有 `accepted` 验收结论，严禁将内部验证通过混同为满足付款条件。

### 公司资产（Asset）

由公司拥有或获准维护使用的可管理成果（`website | engine | connector | template | ontology_pack | methodology | tool`），记录版本号、所有者、维护责任人、复用范围（`reuseScope`）、规范引用（`canonicalRef`）与状态。
