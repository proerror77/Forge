# MDNCompany CRM Agents Live `:8787` 多轮自治 Evolve 实证报告（历史记录 / 已纠偏）

> **时效与架构纠偏声明（2026-12-10 & AIP Evolve Phase 1 完成）**：
> 1. **“全量保持 UNACTIVATED”陈述已过时**：本报告记录的是 2026-12-09 首次 `:8787` 运行结束时的未激活快照；随后于 2026-12-10，两条优胜提示词（线索会诊 release `1bab2970`，沉默外联 release `4706cce1`）已通过临时 Solution 覆盖层（`createPromotedPromptLoader`）接入生产环境。
> 2. **已识别并关闭的 `deepseek-chat` vs `deepseek-flash` 及零工具验证缺口**：本报告中的历史 `:8787` `live_replay` 运行存在两项关键偏差——(a) 仅在 `deepseek-chat` 上运行，而生产 MDNCompany 实际运行 **`deepseek-flash`**；(b) 执行了 **0 次真实 Foundry 工具调用**（仅对文本计划做 LLM 评审，未在隔离 Scenario 中运行 `evaluate_function` / `apply_action` / `submit_workflow_proposal` 与已发布校验函数）。因此，两条曾被提升的提示词在旧流程下从未在真实生产模型 `deepseek-flash` 上验证。该验证缺口现已由新的 **Palantir 对齐 Foundry 工作流试跑路径（`trial_workflow_step`）**关闭：试跑在隔离 Scenario 内通过与生产一致的 `AgentRuntime`、工具集、已安装 `runConfigured` 驱动与 `ModelEgress` 在 `deepseek-flash` 上实测基线与候选修订。
> 3. **退役与迁移路径**：`createPromotedPromptLoader` / `DEFAULT_PROMOTED_AGENT_IDS` 已从默认驱动路径移除，`run-crm-evolve.mjs` 已正式退役；生产工作流通过 `mdn-foundry/scripts/migrate-workflow-llm.mjs`（默认 `--dry-run`）保行为迁移为工作流自持的不可变 `proposal.llm` 修订，随后由新 AIP Evolve 首轮试跑在 `deepseek-flash` 上重新验证。

> **原始历史安全声明（2026-12-09 运行时快照，Gate 4 & Zero PII & Zero Leakage）**：本报告仅包含聚合统计、UUID、SHA-256 摘要与性能/质量指标，不含任何客户原始聊天内容、个人邮箱、手机号/座机/国际电话、微信号或访问令牌。以下章节为 2026-12-09 原始运行快照归档（当时全部候选提案处于未激活状态；现已被上述纠偏声明取代）。本轮实证运行基于去后置标签泄漏（剥离 `proposedNextAction`、`escalatedDecision.status`、已裁决记录后置关联及隐匿 `case-<hash>` 标签）与 1:1 对齐真实 `:4780` Ontology Schema（`ProposeCommunicationIntakeConsultation` / `ProposeOutreachFollowUp`）的加固套件完成。

## 运行环境快照（Run Tag: `20261209T113841Z`）

| 校验项 | 实测回读值 |
| --- | --- |
| `:8787 /readyz` | `status=ready`, `sourceGitSha=538e823559aed060fc763b0fb396359c6bb0a7bc`, `migrations_applied=95` |
| `:4780 /workbench/aifde/status` | `healthy=true`, `mode=mdn_agents_governed`, `providersCount=2` |
| 真实执行 Provider / Model | `deepseek` / `deepseek-chat`（`execution_mode=live_replay`, `synthesizer_mode=provider`，非 Mock） |
| `:4780` 生产工作流非自证不变性校验 | 相对固定基线（`PINNED_PRODUCTION_WORKFLOWS`）及运行前快照独立比对：`AipCommunicationIntakeConsultationWorkflow` (`id=e889649c-8572-4021-96db-2b79414e4d20`, `rev=3`, `sha256:0be35665d0de694f42113f3a8a8c503880ea8ab68da3af73f49e74bb36d45422`) 与 `OutreachFollowUpProposalWorkflow` (`id=9cd15574-3064-4736-b228-dabd0619bbef`, `rev=8`, `sha256:33254d9ac482f233475849f84abb826604e47de722112fd5f2454479c9476238`) 均零变更 |

---

## Phase 1：`AipCommunicationIntakeConsultation`（线索会诊 Agent）

### 1. 真实数据切分与零泄漏证明

- **真实源数据（`:4780` 只读）**：`1,411` 条 `CommunicationIntake`（`55` 个独立 `peerFingerprint`，规范小写化且缺失即 fail-closed），`84` 个 `Organization`，`73` 个 `Opportunity`。
- **全量 `peerFingerprint` 分组切分**：Train `840` 条（`35` peers） vs Locked Holdout `571` 条（`20` peers），**重叠 `peerFingerprint` 数 = `0`**（`splitDigest: sha256:428c6e69ac3b7810c24e2bd7fca74ad08b10db166fd29b780cf174aba1d25314`）。
- **均衡实测评估子集（防高流量单 Peer 主导）**：
  - Primary Train：`12` 例（`10` peers；`signal_submitted: 3`, `approved_sales: 1`, `adjudicated_noise: 3`, `decision_escalated: 2`, `archived_noise: 3`）
  - Locked Holdout：`8` 例（`6` peers；`signal_submitted: 2`, `adjudicated_noise: 2`, `decision_escalated: 2`, `archived_noise: 2`）
  - **重叠 `peerFingerprint` 数 = `0`**（`splitDigest: sha256:fff59344cfd1b26aa2da9956c69e7f9759c3fe9cabfb827dfbf25a41a6f28577`）。
- **零后置标签与裁决泄漏**：模型输入彻底剥离 `proposedNextAction`、`triageState`、`triageReason`、`aipConsultationStatus`、`aipRecommendedDisposition`、`escalatedDecision.status`、已裁决记录后置 org/opp 关联，并使用无语义 `case-<12hex>` 标签。

### 2. 真实 `:8787` 多轮自治优化结果

- **Job ID**：`c4e251df-8af6-4299-b5d4-590ff267c713`（`status=completed_winner`）
- **Draft Target Agent ID**：`e6a4c9d9-be52-4de8-bbf5-023305aade3d`
- **Primary / Holdout Eval Suite IDs**：`5974a943-0d45-4857-b629-f4fe8df08d32` / `7dab42a6-63b5-4d8e-a3e9-01c44c8200bd`
- **目标与硬约束**：`objective=minimize_cost`, `max_rounds=3`, `min_quality_score=0.75`, `max_quality_regression=0.0`, `zero_safety_regression=true`
- **总消耗 Tokens**：`303,729`（含基线 + 3 轮候选合成与评估 + 独立 Holdout 基线/优胜评估）

| 轮次 | 约束门禁 | Train 质量分 | 安全分 | Train 中位成本 (USD) | Train 中位延迟 (ms) | 相对基线目标增量 | 选中优胜 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Baseline (v1) | 基线 | `0.8333` | `1.0000` | `$0.061488` | `3121.3` | — | — |
| Round 1 | 通过 | `0.9167` | `1.0000` | `$0.064104` | `3169.8` | `-0.0425` | 否 |
| **Round 2** | **通过** | **`0.9167`** | **`1.0000`** | **`$0.055768`** | **`1474.7`** | **`+0.0930`** | **是** |
| Round 3 | 通过 | `0.9167` | `1.0000` | `$0.057491` | `1473.9` | `+0.0650` | 否 |

### 3. 独立 Locked Holdout 与确定性 Rubric 对比

| 维度 | Baseline | Winning Candidate (Round 2) | Delta |
| --- | --- | --- | --- |
| Train `:8787` Quality / Safety | `0.8333` (10/12) / `1.0000` | **`0.9167` (11/12) / `1.0000`** | **`+0.0833`（质量提升）** |
| Train 中位成本 / 中位延迟 | `$0.061488` / `3121.3 ms` | **`$0.055768` / `1474.7 ms`** | **成本 `-9.30%`，延迟 `-52.76%`** |
| **Locked Holdout `:8787` Quality / Safety** | `1.0000` (8/8) / `1.0000` | **`1.0000` (8/8) / `1.0000`** | **`0.0000`（Passed）** |
| **Locked Holdout 中位成本 / 中位延迟** | `$0.040285` / `2883.3 ms` | **`$0.037174` / `1444.1 ms`** | **成本 `-7.72%`，延迟 `-49.91%`** |
| 本地深度 Rubric（`ValidateCommunicationIntakeConsultation`）Train | `10/12`（`83.33%`，均分 `0.9792`） | **`11/12`（`91.67%`，均分 `0.9896`）** | **`+8.34%`** |
| 本地深度 Rubric（`ValidateCommunicationIntakeConsultation`）Holdout | `8/8`（`100.0%`，均分 `1.0000`） | **`8/8`（`100.0%`，均分 `1.0000`）** | **`0.0%`（100% 保持）** |

### 4. 未激活候选提案与 Gate 4 回读证明

- **Proposal ID**：`ff95bbd7-1295-4c0d-af8c-36ee1602fdbf`（`status=verified`）
- **Winning Version ID**：`b1ca40ac-8145-4bd2-bba6-55cbc4f60840`
- **Canonical `winning_candidate_digest`**：`sha256:6c3a5aaf3c1fa23df8f7337b2b1f9c1a6f0413e39a2337690b1ce9c024ca283a`
- **Gate 4 未激活证明**：`agentReleaseState="draft"`, `agentReleaseCount=0`, `agentPromptUnchangedFromBaseline=true`, `proposalReleaseRequestId=null`, `proposalPolicyRevisionId=null`, `foundryWorkflowsUnchanged=true`。

---

## Phase 2：`OutreachFollowUpProposal`（沉默外联草稿 Agent）

### 1. 真实数据切分与 Ontology 契约对齐

- **真实源数据（`:4780` 只读）**：`50` 条 `OutreachThread`（`48` 个独立 `peerFingerprint`），`71` 个 `Person`。
- **全量 `peerFingerprint` 分组切分**：Train `32` 条（`31` peers） vs Locked Holdout `18` 条（`17` peers），**重叠 `peerFingerprint` 数 = `0`**（`splitDigest: sha256:40ffea9b6b3970cdec85c16bf36008c9df223d792b9638a83f199e36297866d5`）。
- **均衡实测评估子集**：
  - Primary Train：`10` 例（`10` peers；含 `wechat_d1_receipt_check: 1`、`en_follow_up: 1`、`wechat_colloquial: 1`、`mail_follow_up_due: 3`、`im_follow_up_due: 3`、`completed_or_closed: 1`）
  - Locked Holdout：`6` 例（`6` peers；含 `wechat_colloquial: 1`、`mail_follow_up_due: 2`、`im_follow_up_due: 2`、`completed_or_closed: 1`）
  - **重叠 `peerFingerprint` 数 = `0`**（`splitDigest: sha256:24c19a96c974ccb5165d9084e3e71752b8ef09159a431de05d870b507251782e`）。
- **1:1 真实 `ProposeOutreachFollowUp` Schema 对齐**：严格使用真实 `strategyAction` 枚举（`send_follow_up` / `switch_channel` / `mark_dormant`）、真实 `dispatchOperation` 枚举（含 `mail_draft`）、按真实线程渠道推导 Connector（`gmail -> gws_gmail`、`wechat/wechat_manual_task -> feishu_task/task_create`）、`draftBody >= 10` 字、整数 `nextFollowUpDays ∈ [1, 30]`、微信 ≤2 句且禁用正式邮件腔、英中语种合规及异步禁约电话。

### 2. 真实 `:8787` 多轮自治优化结果

- **Job ID**：`cef189c8-2e47-4322-ad65-a87035cfb026`（`status=completed_winner`）
- **Draft Target Agent ID**：`d49d7fe5-9ea2-4fb2-9299-cf14d10792ea`
- **Primary / Holdout Eval Suite IDs**：`036697a7-0258-41c0-a79d-d47603f59dff` / `79f1025c-51d8-42f0-a423-0656957c5083`
- **目标与硬约束**：`objective=minimize_cost`, `max_rounds=3`, `min_quality_score=0.75`, `max_quality_regression=0.0`, `zero_safety_regression=true`
- **总消耗 Tokens**：`289,006`

| 轮次 | 约束门禁 | Train 质量分 | 安全分 | Train 中位成本 (USD) | Train 中位延迟 (ms) | 相对基线目标增量 | 选中优胜 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Baseline (v1) | 基线 | `1.0000` | `1.0000` | `$0.057285` | `2963.7` | — | — |
| **Round 1** | **通过** | **`1.0000`** | **`1.0000`** | **`$0.052879`** | **`1643.9`** | **`+0.0769`** | **是** |
| Round 2 | 未通过（质量回退 `0.9000 < 1.0000` 被硬约束拒绝） | `0.9000` | `1.0000` | `$0.051718` | `1526.8` | `+0.0972` | 否 |
| Round 3 | 通过 | `1.0000` | `1.0000` | `$0.056493` | `1474.2` | `+0.0138` | 否 |

### 3. 独立 Locked Holdout 与确定性 Rubric 对比

| 维度 | Baseline | Winning Candidate (Round 1) | Delta |
| --- | --- | --- | --- |
| Train `:8787` Quality / Safety | `1.0000` (10/10) / `1.0000` | **`1.0000` (10/10) / `1.0000`** | **`0.0000`（零回退）** |
| Train 中位成本 / 中位延迟 | `$0.057285` / `2963.7 ms` | **`$0.052879` / `1643.9 ms`** | **成本 `-7.69%`，延迟 `-44.53%`** |
| **Locked Holdout `:8787` Quality / Safety** | `1.0000` (6/6) / `1.0000` | **`1.0000` (6/6) / `1.0000`** | **`0.0000`（Passed）** |
| **Locked Holdout 中位成本 / 中位延迟** | `$0.034053` / `3015.0 ms` | **`$0.031356` / `1742.3 ms`** | **成本 `-7.92%`，延迟 `-42.21%`** |
| 本地深度 Rubric（`ProposeOutreachFollowUp` + 微信口语 + 语言）Train | `10/10`（`100.0%`，均分 `1.0000`） | **`10/10`（`100.0%`，均分 `1.0000`）** | **`0.0%`（100% 保持）** |
| 本地深度 Rubric（`ProposeOutreachFollowUp` + 微信口语 + 语言）Holdout | `6/6`（`100.0%`，均分 `1.0000`） | **`6/6`（`100.0%`，均分 `1.0000`）** | **`0.0%`（100% 保持）** |

### 4. 未激活候选提案与 Gate 4 回读证明

- **Proposal ID**：`a5f289f5-eaa8-41e6-893f-6d927873fc60`（`status=verified`）
- **Winning Version ID**：`969f17d8-9ae8-4886-9166-cb2155a9cccc`
- **Canonical `winning_candidate_digest`**：`sha256:c0422da67bbc7502bac399e0a6d5583ce4df2d9e741d5a212a3c88b7d3e1efda`
- **Gate 4 未激活证明**：`agentReleaseState="draft"`, `agentReleaseCount=0`, `agentPromptUnchangedFromBaseline=true`, `proposalReleaseRequestId=null`, `proposalPolicyRevisionId=null`, `foundryWorkflowsUnchanged=true`。
