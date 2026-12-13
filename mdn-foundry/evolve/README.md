# MDNCompany CRM Agents Evolve 自治闭环套件（已退役 / Retired）

> **状态声明（RETIRED / SUPERSEDED）**：本目录下的影子 Agent CLI 运行器（`run-crm-evolve.mjs`）以及外挂提示词覆盖层（`createPromotedPromptLoader` / `DEFAULT_PROMOTED_AGENT_IDS`）**已针对 Foundry 工作流目标正式退役**，由 **Palantir 对齐的 AIP Evolve 架构**取代（参见 `2026-12-10-aip-evolve-palantir-alignment-design.md`）：
>
> - **配置归属工作流本身**：每个认知提案步骤的 `model`、`systemPrompt` 与可选 `noToolReminder` 直接保存在 Foundry 不可变工作流修订（`proposal.llm`）中，并由 `createDeepSeekAgentDriver().runConfigured(...)` 严格按每轮 `ModelEgress` 授权执行；不再通过 `:8787` 外挂覆盖层隐式注入或回退。
> - **Phase 1 保行为迁移工具**：使用 `node mdn-foundry/scripts/migrate-workflow-llm.mjs`（默认 `--dry-run` 只读输出差异与摘要；需显式 `--apply` + 操作人确认与 `planDigest` 校验）将现有生产行为无损迁移至不可变已发布工作流修订。
> - **生产保真验证闭环**：由 Foundry 隔离 Scenario 试跑服务 `trial_workflow_step` 在真实生产模型（`deepseek-flash`）与真实工具/校验函数上对比基线与候选修订，彻底关闭旧 `live_replay` 零工具 + `deepseek-chat` 验证缺口。
> - **统一入口与四眼发布**：从 Foundry Workbench 的 **AIP Evolve** 页面发起 MDN Agents AI FDE（`mode=evolve`）运行，经独立审批人审批后通过 `workflow_revision` 路径发布精确候选修订；`run-crm-evolve.mjs` 直接运行默认以非零退出码（exit 2）拒绝执行。
>
> 以下内容仅保留作为历史归档参考（Historical Reference）。

---

## 历史架构（已退役，仅作归档参考）

面向 **MDNCompany CRM Agents** 的历史多轮优化脚本（原对接本地 `:8787` `MDN-Agents` Evolve Engine PR #117 / Item #89，`migrations_applied=95`）。

## 目标 Agent

| 阶段 | 目标工作流 / Proposal | 真实数据源（`:4780` 只读） | 确定性校验对齐 |
| --- | --- | --- | --- |
| **Phase 1（优先）** | `AipCommunicationIntakeConsultation`（线索会诊 Agent） | `CommunicationIntake` + `Organization` + `Opportunity` | `ValidateCommunicationIntakeConsultation`（合法处置枚举、0–100 置信度、简洁中文摘要、零漏判 `submit_sales_signal`、组织/商机精准匹配、零 PII） |
| **Phase 2（次级）** | `OutreachFollowUpProposal`（沉默外联草稿 Agent） | `OutreachThread` + `Person` + `Organization` + `Opportunity` | `ValidateOutreachFollowUpProposal`（WeChat D+1/直接微信口语约束 ≤2 句且禁用正式邮件腔、`preferredReplyLanguage` `en`/`zh` 严格遵循、异步邮件禁约电话、零 PII） |

## 架构与文件清单

```text
mdn-foundry/evolve/
├── pii-guard.mjs          # PII 与密钥脱敏/静态扫描守卫（手机号/邮箱/wxid_/飞书ID/Bearer/API Key）
├── splitter.mjs           # 按 peerFingerprint 分组、分层、确定性 Train/Holdout 切分器与 0 重叠证明
├── rubrics.mjs            # Phase 1 与 Phase 2 确定性本地校验器与 EvalRun 深度审计器
├── prompts.mjs            # 源自 :4780 生产工作流的基线 System Prompt 与目标定义
├── dataset-builder.mjs    # :4780 严格只读数据抽取、去标签泄漏与 EvalCase 编译器
├── evolve-client.mjs      # :8787 非激活 Evolve 客户端（不暴露任何 release/promote/activate 接口）
├── run-crm-evolve.mjs     # 端到端可复现多轮 Evolve 编排 CLI（原始快照仅落盘 ~/.mdn-company/runtime/evolve-runs/）
├── verify-readback.mjs    # 独立 Gate 1 + Gate 4 回读校验脚本（验证真实 Provider、Holdout 与未激活态）
├── LIVE-EVOLVE-REPORT.md  # 真实 :8787 多轮闭环聚合指标与未激活回读证据报告（零 PII）
└── README.md              # 本说明文档
```

单元测试位于 `mdn-foundry/test/crm-evolve.test.mjs`。

## 安全边界与硬约束

1. **零生产激活 / 零切流（Gate 4）**：
   - 本套件创建的 `:8787` 优化目标 Agent 严格使用 `release_state: "draft"`；`evolve-client.mjs` 刻意不暴露任何 `request-release` / `approve` / `promote` / `draft-policy-revision` 接口。
   - Evolve 引擎仅在 `agent_versions` 生成未激活候选版本并创建 `status="verified"` 且绑定规范 `winning_candidate_digest` 的 `EvalEvolveProposal`，不修改 `agents.system_prompt` 或 `agents.release_state`，不产生任何 `AgentRelease`。
   - 对 `:4780` 严格只读（仅调用 `POST /ontology/query`、`POST /ontology/functions` 只读白名单、`POST /ontology/services/workflows`），绝不写入任何 CRM 对象或发送外部消息。
2. **零合成数据 & 零数据泄漏**：
   - 仅从 `:4780` 实时读取真实 `MDNCompany` 记录。
   - 先按规范 `peerFingerprint` 原子分组再分层切分 Train 与 Locked Holdout，经 `assertZeroPeerOverlap` 数学证明 **0 `peerFingerprint` 重叠**，并剔除 `triageState` / `triageReason` / `aipRecommendedDisposition` 等后分诊字段防止目标泄漏。
3. **Git 零 PII / 零密钥**：
   - 原始脱敏抽取数据集与运行轨迹仅保存于 `~/.mdn-company/runtime/evolve-runs/<runTag>/`（Git 仓库外）。
   - Git 仅提交可复现代码、匿名化单元测试与聚合指标报告，并由单元测试 `scanFilesForLeakage` 自动门禁校验。

## 使用方法

```bash
# 运行全部单元测试（含 Git 静态 PII/密钥扫描）
node --test mdn-foundry/test/crm-evolve.test.mjs

# 执行 Phase 1（线索会诊 Agent）真实 :8787 多轮 Evolve（严格非激活）
node mdn-foundry/evolve/run-crm-evolve.mjs --phase intake --objective minimize_cost --max-rounds 3 --min-quality 0.8

# 执行 Phase 2（沉默外联 Agent）真实 :8787 多轮 Evolve（严格非激活）
node mdn-foundry/evolve/run-crm-evolve.mjs --phase outreach --objective minimize_cost --max-rounds 3 --min-quality 0.8

# 独立 Gate 1 + Gate 4 回读验证指定 Job（默认相对固定生产基线核验 :4780 工作流未变更，亦支持 --expected-workflow-snapshot）
node mdn-foundry/evolve/verify-readback.mjs --job-id <evolve-job-uuid> --check-foundry
```

## Sonic 审批发布说明（不在本脚本自动执行）

如需在独立审阅后将某个已验证的候选提案推进至发布流程，请由负责人基于 `LIVE-EVOLVE-REPORT.md` 中的 `proposalId`、`winningVersionId` 与 `winningCandidateDigest` 核对候选 Prompt 差异后，通过 MDN-Agents 四眼发布治理流程发起审批，切勿绕过 `candidate_digest` 校验。
