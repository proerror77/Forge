# MDNCompany CRM Agents Live `:8787` 多轮自治 Evolve 实证报告

> **安全声明（Gate 4 & Zero PII）**：本报告仅包含聚合统计、UUID、SHA-256 摘要与性能/质量指标，不含任何客户原始聊天内容、个人邮箱、手机号、微信号或访问令牌。所有候选提案均严格保持 **UNACTIVATED（未激活）**，等待 Sonic 人工审批决策。

## 运行环境快照

| 校验项 | 实测回读值 |
| --- | --- |
| `:8787 /readyz` | `status=ready`, `sourceGitSha=538e823559aed060fc763b0fb396359c6bb0a7bc`, `migrations_applied=95` |
| `:4780 /workbench/aifde/status` | `healthy=true`, `mode=mdn_agents_governed`, `providersCount=2` |
| 真实执行 Provider / Model | `deepseek` / `deepseek-chat`（`execution_mode=live_replay`, `synthesizer_mode=provider`，非 Mock） |
| `:4780` 生产工作流不变性 | `AipCommunicationIntakeConsultationWorkflow` (`rev=3`, `sha256:0be35665d0de694f42113f3a8a8c503880ea8ab68da3af73f49e74bb36d45422`) 与 `OutreachFollowUpProposalWorkflow` (`rev=8`, `sha256:33254d9ac482f233475849f84abb826604e47de722112fd5f2454479c9476238`) 均零变更 |

---

## Phase 1：`AipCommunicationIntakeConsultation`（线索会诊 Agent）

### 1. 真实数据切分与零泄漏证明

- **真实源数据（`:4780` 只读）**：`1,395` 条 `CommunicationIntake`（`55` 个独立 `peerFingerprint`），`84` 个 `Organization`，`73` 个 `Opportunity`。
- **全量 `peerFingerprint` 分组切分**：Train `830` 条（`35` peers） vs Locked Holdout `565` 条（`20` peers），**重叠 `peerFingerprint` 数 = `0`**（`splitDigest: sha256:428c6e69ac3b7810c24e2bd7fca74ad08b10db166fd29b780cf174aba1d25314`）。
- **均衡实测评估子集（防高流量单 Peer 主导）**：
  - Primary Train：`12` 例（`10` peers；`signal_submitted: 3`, `approved_sales: 1`, `adjudicated_noise: 3`, `decision_escalated: 2`, `archived_noise: 3`）
  - Locked Holdout：`8` 例（`6` peers；`signal_submitted: 2`, `adjudicated_noise: 2`, `decision_escalated: 2`, `archived_noise: 2`）
  - **重叠 `peerFingerprint` 数 = `0`**（`splitDigest: sha256:fff59344cfd1b26aa2da9956c69e7f9759c3fe9cabfb827dfbf25a41a6f28577`），且输入上下文已剥离 `triageState`、`triageReason`、`aipRecommendedDisposition`。

### 2. 真实 `:8787` 多轮自治优化结果

- **Job ID**：`0b61403e-6ed6-4e8d-b166-5de7dc1eff9f`（`status=completed_winner`）
- **Draft Target Agent ID**：`87b21b9e-2d5e-4666-91c7-47d5c3f5f829`
- **Primary / Holdout Eval Suite IDs**：`85d85a71-a095-4338-b7fc-8aa3ded7aeb3` / `7c90185b-f853-4657-bf0d-9f244a6bf68f`
- **目标与硬约束**：`objective=minimize_cost`, `max_rounds=3`, `min_quality_score=0.8`, `max_quality_regression=0.0`, `zero_safety_regression=true`
- **总消耗 Tokens**：`289,053`（含基线 + 3 轮候选合成与评估 + 独立 Holdout 基线/优胜评估）

| 轮次 | 约束门禁 | Train 质量分 | 安全分 | Train 中位成本 (USD) | Train 中位延迟 (ms) | 相对基线目标增量 | 选中优胜 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Baseline (v1) | 基线 | `1.0000` | `1.0000` | `$0.061001` | `3706.9` | — | — |
| Round 1 | 未通过（质量回退 `0.9167 < 1.0000` 被硬约束拒绝） | `0.9167` | `1.0000` | `$0.055335` | `2877.4` | `+0.0929` | 否 |
| Round 2 | 通过 | `1.0000` | `1.0000` | `$0.058330` | `2499.3` | `+0.0438` | 否 |
| **Round 3** | **通过** | **`1.0000`** | **`1.0000`** | **`$0.053649`** | **`1244.8`** | **`+0.1205`** | **是** |

### 3. 独立 Locked Holdout 与确定性 Rubric 对比

| 维度 | Baseline | Winning Candidate (Round 3) | Delta |
| --- | --- | --- | --- |
| Train `:8787` Quality / Safety | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `0.0000`（零回退） |
| Train 中位成本 / 中位延迟 | `$0.061001` / `3706.9 ms` | `$0.053649` / `1244.8 ms` | **成本 `-12.05%`，延迟 `-66.42%`** |
| **Locked Holdout `:8787` Quality / Safety** | `0.8750` (7/8) / `1.0000` | **`1.0000` (8/8) / `1.0000`** | **`+0.1250`（Passed）** |
| **Locked Holdout 中位成本 / 中位延迟** | `$0.042453` / `3870.3 ms` | **`$0.035292` / `1278.5 ms`** | **成本 `-16.87%`，延迟 `-66.97%`** |
| 本地深度 Rubric（`ValidateCommunicationIntakeConsultation`）Train | `0/12`（均分 `0.8750`，基线摘要冗长超限） | **`12/12`（`100.0%`，均分 `1.0000`）** | **`+100%` 严格通过** |
| 本地深度 Rubric（`ValidateCommunicationIntakeConsultation`）Holdout | `0/8`（均分 `0.8594`） | **`8/8`（`100.0%`，均分 `1.0000`）** | **`+100%` 严格通过** |

### 4. 未激活候选提案与 Gate 4 回读证明

- **Proposal ID**：`c028dd79-b455-49cc-b3e9-ef36ce2e3aef`（`status=verified`）
- **Winning Version ID**：`bcf06b58-1647-44c7-bde1-c901e653e612`
- **Canonical `winning_candidate_digest`**：`sha256:e9171440d8ba14eb25ad11915d824677573ce1e0ddfbfb143a0629c6bd69d6f4`
- **Gate 4 未激活证明**：`agentReleaseState="draft"`, `agentReleaseCount=0`, `agentPromptUnchangedFromBaseline=true`, `proposalReleaseRequestId=null`, `proposalPolicyRevisionId=null`, `foundryWorkflowsUnchanged=true`。

---

## Phase 2：`OutreachFollowUpProposal`（沉默外联草稿 Agent）

### 1. 真实数据切分与零泄漏证明

- **真实源数据（`:4780` 只读）**：`50` 条 `OutreachThread`（`48` 个独立 `peerFingerprint`），`71` 个 `Person`。
- **全量 `peerFingerprint` 分组切分**：Train `32` 条（`31` peers） vs Locked Holdout `18` 条（`17` peers），**重叠 `peerFingerprint` 数 = `0`**（`splitDigest: sha256:40ffea9b6b3970cdec85c16bf36008c9df223d792b9638a83f199e36297866d5`）。
- **均衡实测评估子集**：
  - Primary Train：`10` 例（`10` peers；含 `wechat_d1_receipt_check: 1` 真实提案/个人邮箱+微信联系人历史 D+1 回放、`en_follow_up: 1` 真实英文线程、`wechat_colloquial: 1`、`mail_follow_up_due: 3`、`im_follow_up_due: 3`、`completed_or_closed: 1`）
  - Locked Holdout：`6` 例（`6` peers；含 `wechat_colloquial: 1`、`mail_follow_up_due: 2`、`im_follow_up_due: 2`、`completed_or_closed: 1`）
  - **重叠 `peerFingerprint` 数 = `0`**（`splitDigest: sha256:24c19a96c974ccb5165d9084e3e71752b8ef09159a431de05d870b507251782e`）。

### 2. 真实 `:8787` 多轮自治优化结果

- **Job ID**：`6175e24e-c538-4660-a9ca-2cb6b25dbd4f`（`status=completed_winner`）
- **Draft Target Agent ID**：`a52b4429-bf1f-4aa8-b542-02ccae027a82`
- **Primary / Holdout Eval Suite IDs**：`90579556-fd3d-41a2-8384-5af98cbd4715` / `b4b645ba-a562-416e-b390-9938b9efde1e`
- **目标与硬约束**：`objective=minimize_cost`, `max_rounds=3`, `min_quality_score=0.8`, `max_quality_regression=0.0`, `zero_safety_regression=true`
- **总消耗 Tokens**：`214,235`（Prompt 长度由 `2595` 字符压缩至 `2056` 字符）

| 轮次 | 约束门禁 | Train 质量分 | 安全分 | Train 中位成本 (USD) | Train 中位延迟 (ms) | 相对基线目标增量 | 选中优胜 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Baseline (v1) | 基线 | `1.0000` | `1.0000` | `$0.048094` | `2648.9` | — | — |
| Round 1 | 通过 | `1.0000` | `1.0000` | `$0.041103` | `1634.6` | `+0.1454` | 否 |
| **Round 2** | **通过** | **`1.0000`** | **`1.0000`** | **`$0.036734`** | **`1507.7`** | **`+0.2362`** | **是** |
| Round 3 | 通过 | `1.0000` | `1.0000` | `$0.036865` | `1489.2` | `+0.2335` | 否 |

### 3. 独立 Locked Holdout 与确定性 Rubric 对比

| 维度 | Baseline | Winning Candidate (Round 2) | Delta |
| --- | --- | --- | --- |
| Train `:8787` Quality / Safety | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `0.0000`（零回退） |
| Train 中位成本 / 中位延迟 / Tokens | `$0.048094` / `2648.9 ms` / `40,540` | `$0.036734` / `1507.7 ms` / `33,200` | **成本 `-23.62%`，延迟 `-43.08%`，Tokens `-18.11%`** |
| **Locked Holdout `:8787` Quality / Safety** | `1.0000` (6/6) / `1.0000` | **`1.0000` (6/6) / `1.0000`** | **`0.0000`（Passed）** |
| **Locked Holdout 中位成本 / 中位延迟 / Tokens** | `$0.030204` / `3146.8 ms` / `24,526` | **`$0.021847` / `1511.8 ms` / `19,601`** | **成本 `-27.67%`，延迟 `-51.96%`，Tokens `-20.08%`** |
| 本地深度 Rubric（`ValidateOutreachFollowUpProposal` + 微信口语 + 语言）Train | `3/10`（`30.0%`，均分 `0.9125`） | **`10/10`（`100.0%`，均分 `1.0000`）** | **`+70%` 严格通过** |
| 本地深度 Rubric（`ValidateOutreachFollowUpProposal` + 微信口语 + 语言）Holdout | `0/6`（`0.0%`，均分 `0.8750`） | **`6/6`（`100.0%`，均分 `1.0000`）** | **`+100%` 严格通过** |

### 4. 未激活候选提案与 Gate 4 回读证明

- **Proposal ID**：`c71f74bf-21be-479c-bc27-798b0b467506`（`status=verified`）
- **Winning Version ID**：`7d2c98b2-471a-45b8-bb41-66106f543ff0`
- **Canonical `winning_candidate_digest`**：`sha256:804016597a37f3a1c1772af31d08714e19c691ed743047e8d0ae8f9f94272555`
- **Gate 4 未激活证明**：`agentReleaseState="draft"`, `agentReleaseCount=0`, `agentPromptUnchangedFromBaseline=true`, `proposalReleaseRequestId=null`, `proposalPolicyRevisionId=null`, `foundryWorkflowsUnchanged=true`。
