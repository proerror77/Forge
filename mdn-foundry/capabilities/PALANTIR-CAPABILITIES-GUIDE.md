# MDNCompany 高阶 Palantir 能力运行与核验指南（Foundry `0.10.0`）

本文档说明 `MDNCompany` 本体在 **MDN Foundry `0.10.0`（`0e6aca9`）** 上装备并实证生效的四项 Palantir 高阶能力、资源清单、幂等装配命令、端到端验证命令以及在 Foundry Workbench 中的巡检路径。

---

## 1. 目录职责与组件清单

`mdn-foundry/capabilities/` 独立承载运行时高阶能力编排与端到端实证套件：

- `provision-advanced-capabilities.mjs`：生产级幂等装配器（既可作为 CLI 对接本地常驻实例 `http://127.0.0.1:4780`，也可由测试套件作为模块导入调用）。自动装配动态 Object Sets、多方案 Scenario 评估套件与运行回执、已发布领域 Workflows 以及实时监测 Automate Rules。
- `verify-advanced-capabilities.mjs`：全链路端到端验证器。在回环临时 PostgreSQL 17（`127.0.0.1`、`POSTGRES_PASSWORD=synthetic-only`）上重放真实脱敏业务台账，逐项实证四项高阶能力真实生效并自动清理容器与临时目录。
- `PALANTIR-CAPABILITIES-GUIDE.md`：本运行手册。

---

## 2. 四项高阶能力架构与精确资源标识

### 能力一：`typeClasses` 类属性、`format` 数值/币种格式化与 `renderHints` 视图提示

编译进 `MDNCompany` 本体模型，统一赋能 Foundry Runtime、MCP `describe_ontology` 与 Workbench 对象视图：

- **覆盖范围**：
  - `sharedProperties`：溯源、时间线与确认状态共享属性声明语义 `typeClasses` 与标量 `renderHints`，自动向实现对象与接口继承。
  - 全部 **15 个业务 `objectTypes`**、**3 个业务 `interfaceTypes`**（`ProvenanceTracked`、`Accountable`、`Blockable`）、**48 条 `linkTypes`** 与全部业务 **`actionTypes`**：均携带符合 `^[A-Za-z][A-Za-z0-9_.-]*$` 规范的领域/治理/动作语义分类标签（规避引擎保留 `machinery-log` 与 `agent-capability:sandbox`）。
  - **`format` 精确格式化**：
    - `Opportunity.amount`、`CommercialMilestone.amount`：`{ kind: 'currency', currency: 'USD', locale: 'en-US' }`（配合对象自身的 ISO 4217 `currency` 字段）。
    - `Opportunity.winRate`（`0..100` 区间）与修订/计数字段：`{ kind: 'number', ... }`。
  - **`renderHints` 运行时排序生效**：核心状态、阶段、金额与到期属性配置 `prominent: true`，在 `POST /ontology/services/object_view` 与 Workbench 对象详情页自动置顶展示。

---

### 能力二：Machinery 跨流程门控（`execution.requires` / `subprocesses`）与三档色阶指标（`metrics` + `colors` + `dwellSeconds`）

全部 **4 个 Machinery 流程模型**均已配置非终态驻留 SLA（`dwellSeconds`）与 `green` / `amber` / `red` 三档节点指标色阶：

| ProcessLog 类型 | 监控业务对象 | 状态属性 | 跨流程编排与门控 | 节点聚合指标（`metrics.node`） |
| --- | --- | --- | --- | --- |
| `CommitmentStateLog` | `Commitment` | `state` | `subprocesses`: 通过 `commercialMilestones` 关联子流程 `CommercialMilestoneStatusLog` | 承诺数量（`count`）+ `green/amber/red` 色阶 |
| `CommercialMilestoneStatusLog` | `CommercialMilestone` | `status` | 正向收款跃迁（`trigger_met` / `invoiced` / `paid`）配置 `execution.requires`，要求关联 `commitment` 在 `CommitmentStateLog` 中处于 `['fulfilled']` | 商业节点金额汇总（`sum(amount)`）+ 三档色阶 |
| `OpportunityStageLog` | `Opportunity` | `stage` | 严格合法阶段跃迁与终态保护 | 预计商机金额汇总（`sum(amount)`）+ 三档色阶 |
| `DecisionStatusLog` | `Decision` | `status` | 待决事项定案与替代留痕状态机 | 治理决定事项数量（`count`）+ 三档色阶 |

- **跨流程门控实证行为**：
  - 当关联 `Commitment` 处于 `open` 或 `in_review` 时，对 `CommercialMilestone` 调用 `machinery_next_actions` 会将 `AdvanceCommercialMilestone -> trigger_met` 标记为 `status: 'blocked'`，直接调用动作返回 `409 Conflict`；
  - 当关联 `Commitment` 经独立验收人 `RecordAcceptance(result='accepted')` 进入 `fulfilled` 后，`machinery_next_actions` 自动将该跃迁解锁为 `needs_input` / `ready`，商业节点可正常推进至 `trigger_met`。

---

### 能力三：Scenario 多方案评估指标与真实经营比选套件

基于真实台账种子对象（南非车机 TPS 试点商机 `opp-opp_reczz28SPLyp1uT7`、美设国际物流货代自动化 `opp-opp_local-3acd9cc8b4166a490690`、去哪儿供应链接入 `opp-opp_reczz28dLjdWGGJT`、滴滴分销接入 `opp-opp_reczz28aaOj8cRDu`、`proj-eigos` 以及治理待决项 `dec-oq-03`、`dec-oq-07`、`dec-oq-10`）构建可复现离线比选：

- **动态 Object Sets（`save_set`）**：
  1. `ActivePipelineOpportunities`（`requestId`: `mdn-cap-set-active-opportunities-v1`）
  2. `PendingGovernanceDecisions`（`requestId`: `mdn-cap-set-pending-decisions-v1`）
  - 通过 `evaluation_cases_from_set` 从授权 Object Set 提取带实时修订号（`revision`）的评估基准证据。
- **评估套件（`save_evaluation_suite` + `run_evaluation_suite`）**：
  - 套件名称：`MDN_Q4_Operating_Plan_Evaluation_Suite`
  - 幂等 `requestId`：`mdn-cap-eval-suite-q4-operating-plan-v1`
  - 评估样本名：`PortfolioOperatingPlan_2026Q4`
  - **三套候选经营方案（`variants`）**：
    1. `PlanA_EnterpriseDeliveryFocus`（企业大单交付优先）：推进 Lucy TPS 试点至 `proposal`（`$850k`）、资格化美设货代 POC（`$120k`）、立项 `proj-lucy-tps-pilot` 并排定架构承诺与 `$255k` 首付款节点。
    2. `PlanB_ProductEcosystemFocus`（自有产品生态与治理清障）：资格化去哪儿（`$180k`）与滴滴（`$150k`）生态商机、定案解除 `dec-oq-03`（P0 IP 授权）与 `dec-oq-07`（P1 EIGOS 运营主体）、排定 `$60k` 供应链结算节点，并通过 `AssertZeroBlockedCommitments` 校验零受阻承诺。
    3. `PlanC_ConservativeRiskMitigation`（保守风控挂起）：下调未核实主体商机赢率、建立合规门禁承诺并挂载 `Dependency` 阻塞（`blockedCommitmentsCount = 1`）、定案执行 `dec-oq-10` 法定名称硬门禁。
  - **六项量化评估指标（`metrics`）**：
    `activeUsdPipeline`、`qualifiedOpportunitiesCount`、`proposalOpportunitiesCount`、`pendingDecisionsCount`、`blockedCommitmentsCount`、`pendingMilestonesCount`。
  - **候选提升与横向对比**：支持通过 `promote_evaluation_candidate` 将胜出方案一键提升为邀请 `sonic-reviewer` 审阅的持久化 `OntologyScenario`，并通过 `compare_scenarios` 执行基线与多方案指标及分组聚合对比。

---

### 能力四：Automate 实时监测规则与已发布领域工作流

#### 已发布工作流（`save_workflow` + `publish_workflow`）

| 工作流名称 | 目标类型（`targetType`） | 编排步骤（`steps`） | 业务作用 |
| --- | --- | --- | --- |
| `BlockedCommitmentTriageWorkflow` | `Commitment` | `CreateRemediationWorkItem` (`RecordWorkItem`) -> `EscalateRemediationDecision` (`RecordDecision`) | 承诺验收退回整改时，自动生成专项修复工作项并升级经营决策 |
| `OpportunityQualificationPlaybookWorkflow` | `Opportunity` | `CreateQualificationScopingWorkItem` (`RecordWorkItem`) -> `RecordQualificationOutreachEvidence` (`RecordEvidence`) -> `StampPlaybookNextAction` (`UpdateOpportunityDetails`) | 高价值商机进入方案/谈判阶段时，自动生成售前范围核验工作项、留存接触证据并更新跟进版本标记 |

#### 实时监测规则（`save_rule`，全部 `enabled: true`）

| 规则名称 | 触发模式 | 监测条件 | 触发动作 / 通知 |
| --- | --- | --- | --- |
| `CommitmentNeedsChangesTriageRule` | 流程跃迁（`process`） | `CommitmentStateLog` 进入 `to: 'needs_changes'` | 自动触发 `BlockedCommitmentTriageWorkflow`（写入 `machinery_rule_bindings.latestRun` 与 `workflow_runs`） |
| `CommitmentInReviewNotificationRule` | 流程跃迁（`process`） | `CommitmentStateLog` 进入 `to: 'in_review'` | 投递 `process_notifications` 待验收提醒 |
| `OpportunityProposalNotificationRule` | 流程跃迁（`process`） | `OpportunityStageLog` 进入 `to: 'proposal'` | 投递 `process_notifications` 方案报价合规核对提醒 |
| `HighValueProposalOpportunityRule` | 对象集阈值（`query`） | `Opportunity` 满足 `amount >= 100000` 且 `stage IN ['proposal', 'negotiation']` | 自动触发 `OpportunityQualificationPlaybookWorkflow` |

---

## 3. CLI 运行命令

### 3.1 端到端全量实证（回环临时 Docker PG17，零污染自动清理）

```bash
node mdn-foundry/capabilities/verify-advanced-capabilities.mjs \
  /Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine
```

- 若未设置 `MDN_TEST_DATABASE_URL`，脚本自动在 `127.0.0.1` 随机端口拉起临时 `postgres:17` 容器（`POSTGRES_PASSWORD=synthetic-only`），并在退出时强制销毁临时 Schema、容器与临时目录。
- 成功时输出结构化 JSON 报告（`ok: true`），涵盖四项能力的逐项实证计数与 `verifiedCases` 列表。

### 3.2 对接本地常驻 Gateway（`http://127.0.0.1:4780`）幂等装配

当本地常驻服务已升级至 Foundry `0.10.0` 并处于运行态时，执行以下命令即可幂等装配全部 Scenario 评估套件、已发布工作流与 Automate 监测规则：

```bash
# 自动只读读取 ~/.mdn-company/tokens.json 中的 operator 令牌（或通过 MDN_OPERATOR_TOKEN 传入）
node mdn-foundry/capabilities/provision-advanced-capabilities.mjs \
  --url http://127.0.0.1:4780

# 如需同时将胜出方案（PlanB_ProductEcosystemFocus）提升为待审阅 OntologyScenario：
node mdn-foundry/capabilities/provision-advanced-capabilities.mjs \
  --url http://127.0.0.1:4780 \
  --promote-winner \
  --reviewer sonic-reviewer
```

重复执行该命令不会重复创建工作流、规则或评估套件：若台账对象修订未变，返回 `suiteAction: "unchanged"`、`runAction: "reused"` 及规则 `action: "unchanged"`；若台账对象修订已演进，自动平滑递增评估套件修订并刷新绑定当前 `release` 的评估回执。

---

## 4. 在 Foundry Workbench 与 API 中巡检四项能力

打开 `http://127.0.0.1:4780/workbench/` 并使用 Operator 令牌登录：

1. **巡检 `typeClasses`、`format` 与 `renderHints`**：
   - 在 **Ontology Explorer** 中查看 `Opportunity`、`CommercialMilestone`、`Commitment` 等对象类型、接口及动作上的分类徽标；
   - 打开任意 `Opportunity`（如 `opp-opp_reczz28SPLyp1uT7`）详情视图，确认 `prominent` 属性置顶显示，`amount` 按货币格式渲染；
   - 或调用 `GET /ontology` 与 MCP `describe_ontology`（传入 `names: ["Opportunity", "CommercialMilestone"]`）核对编译定义。
2. **巡检 Machinery 跨流程门控与色阶图谱**：
   - 进入 **Machinery** 视图，切换 `CommitmentStateLog`、`CommercialMilestoneStatusLog`、`OpportunityStageLog`、`DecisionStatusLog`；
   - 查看各状态节点的 `green` / `amber` / `red` 色阶渲染、非终态 `dwellSeconds` SLA 指标以及 `CommitmentStateLog -> CommercialMilestoneStatusLog` 子流程对齐矩阵；
   - 选中某条 `CommercialMilestone` 查看 **Next Actions** 面板中受 `CommitmentStateLog` 门控的实时阻塞/就绪状态，并在 **Rule Bindings** 中查看绑定的流程监测规则及 `latestRun`。
3. **巡检 Scenario 多方案评估套件**：
   - 进入 **Scenarios / Evaluations** 面板，打开 `MDN_Q4_Operating_Plan_Evaluation_Suite`，对比 `PlanA_EnterpriseDeliveryFocus`、`PlanB_ProductEcosystemFocus`、`PlanC_ConservativeRiskMitigation` 三套方案的六项经营指标得分与变更足迹；
   - 在 **Pending Reviews**（使用 `sonic-reviewer` 身份或调用 `pending_scenario_reviews`）审阅由评估胜出方案提升生成的 `OntologyScenario` 提案。
4. **巡检 Automate 工作流、监测规则与通知收件箱**：
   - 进入 **Automate / Workflows & Rules** 面板，查看 `BlockedCommitmentTriageWorkflow` 与 `OpportunityQualificationPlaybookWorkflow` 的已发布版本及 `workflow_runs` 执行步骤回执；
   - 对任一草稿 Scenario 运行 **Preview Automation**（`preview_automation`）以无副作用预演规则触发；
   - 查看右上角流程通知收件箱（或调用 `POST /ontology/services/process_notifications` `{ "unread": true }`）核验实时状态跃迁通知。
