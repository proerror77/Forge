# MDNCompany Dual-Track ML Priority Scoring Closed Loop

本目录实现 `MDNCompany` 真实双轨机器学习优先级评分闭环，消除 `compute_invocations = 0` 空转，完整打通 Foundry PR #78 不可变 ML 生命周期账本（`register_training_run → complete_training_run → register_model_artifact → bind_endpoint_model`）、本体业务函数 `ctx.compute.invoke()` 显式调用、真实下游结果回写 `record_compute_outcome` 与离线误差分析/候选重训。

## 核心架构与安全边界

- **零合成训练数据**：仅从 `:4780` 只读导出真实历史 `CommunicationIntake`、`Opportunity`、`OutreachThread`、`OutreachThreadStateLog`、`Evidence` 与 `Organization` 进行训练与评估。
- **零 PII / 凭据入库**：原始快照与不可变模型产物仅写入运行期目录（默认 `~/.mdn-company/runtime/ml-artifacts/`，权限 `0600`），绝不提交至 Git。文本分词前强制脱敏（邮箱/手机号/URL/`wxid_`/长数字），TF-IDF 严格要求 `minPeerGroupDf >= 2` 防止单一客户标识进入词表。
- **严格防泄漏切分**：
  - `crm-intake-priority-scorer` 严禁使用任何分诊后字段（`triageState`, `triageOutcome`, `triageReason`, `actionableSales`, `confidence`, `classifierMode`, `proposedNextAction`, `aipConsultation*`）；历史 `peerFingerprint` 活跃特征严格按 `ts_prior < ts_current` 点位计算；按 `peerFingerprint` 分组并按首次出现时间严格单调切分为 `train / calibration-val / locked holdout`，硬断言 **0 `peerFingerprint` 重叠**。
  - `crm-opportunity-priority-scorer` 显式隔离历史 BOSS 岗位面试失利（`historical_boss_interview_lost`）、其他面试失利（`historical_interview_lost`）与招聘通道线索（`recruiting_pipeline`）；因 B2B 商业商机目前仅有 `n_won=1`、`n_qualified=1`，严禁伪造高胜率，而是以强 L2 正则化在真实 `OutreachThread` 回复流转与商业互动信号上校准冷启动互动/推进倾向，输出 `uncertaintyInterval`（90% Laplace Hessian 置信区间）与显式 `coldStartNotice`。
- **仅回环服务**：`ml-scoring-server.mjs` 仅允许绑定 `127.0.0.1` / `::1` / `localhost`，零外部网络请求，启动时校验模型产物 `SHA-256` 摘要，并在 Foundry 传入 `x-mdn-model-artifact-digest` 不匹配时 `HTTP 409` fail-closed。

## 模块清单

| 文件 | 职责 |
|---|---|
| `common.mjs` | Canonical JSON、SHA-256 摘要、PII 脱敏、Foundry 网关只读/服务客户端与 Compute Endpoint JSON Schema 契约 |
| `export-real-dataset.mjs` | 从只读网关导出真实历史快照并计算 `datasetSnapshotDigest`（零写操作） |
| `feature-engineering.mjs` | 双轨无泄漏特征提取、点位历史 `peerFingerprint` 统计、双语中英 char/word n-gram TF-IDF、商机口径分层与 `featureSpecDigest` |
| `linear-model.mjs` | 纯 Node.js（零原生依赖）L-BFGS L2 逻辑回归、Platt 概率校准、Laplace Hessian 不确定性区间、完整指标集与不可变 SHA-256 封印/验签 |
| `train-scorers.mjs` | 双轨训练 CLI，断言 0 `peerFingerprint` 重叠并生成不可变模型产物与评估报告 |
| `ml-scoring-server.mjs` | 回环 HTTP `ml_model` 推理服务（`/health`, `/score/intake`, `/score/opportunity`, `/score`） |
| `register-and-bind.mjs` | 一键调用 Foundry PR #78 生命周期 API 完成注册、训练记录、不可变产物登记与端点原子绑定 |
| `outcome-feedback.mjs` | 下游结果回写对账（`sync-outcomes`）与离线误差切片分析 + 候选重训（`analyze-and-retrain`） |
| `ml-scoring-loop.test.mjs` | 单元测试与集成测试（零外部依赖，CI 可直接运行） |
| `verify-ml-e2e.mjs` | Gate 1 隔离实时端到端验证脚本（只读 `:4780` 导出 + 独立临时 PG17/Foundry 进程 + 真实回环 ML 服务） |

## MDNCompany 本体集成

- **只读评分函数**（调用 `ctx.compute.invoke()`）：
  - `ScoreCommunicationIntakePriority` → `crm_intake_priority_scorer`
  - `ScoreOpportunityPriority` → `crm_opportunity_priority_scorer`
- **落盘评分动作**（调用 `ctx.compute.invoke()` 并持久化 `lastMlComputeInvocationId` 与 `mlModelArtifactDigest`）：
  - `RecordCommunicationIntakePriorityScore`
  - `RecordOpportunityPriorityScore`
- **真实下游反馈闭环**（`RecordMlComputeOutcomeEffect` + `outcome-feedback.mjs`）：
  - `DismissCommunicationIntake` → `dismissed_no_action` / `dismissed_private_only`（`actualValue=0`）
  - `MergeCommunicationIntakeConsultation` → `consultation_merged_*`（via `sync-outcomes` 对账）
  - `SubmitCrmSalesSignal` → `sales_signal_submitted`（`actualValue=1`）
  - `UpsertOutreachThread` / `TriageCommunicationIntake` 外联状态流转 → `outreach_replied`（`1`）/ `outreach_closed`（`0`）
  - `AdvanceOpportunityStage` → `opportunity_stage_<stage>`（`lost=0`, 其余推进=`1`）

## 常用命令（审批后上线 / 隔离验证）

```bash
# 1. 只读导出真实数据并训练双轨不可变模型产物（写入 ~/.mdn-company/runtime/ml-artifacts/）
node mdn-foundry/ml/train-scorers.mjs --version 1.0.0

# 2. 启动仅回环 ML 推理服务（默认 127.0.0.1:4791）
node mdn-foundry/ml/ml-scoring-server.mjs --port 4791

# 3. 审批通过后，一键向目标 Foundry 网关注册端点 + 不可变产物 + 原子绑定
node mdn-foundry/ml/register-and-bind.mjs \
  --gateway-url http://127.0.0.1:4780 \
  --ml-url http://127.0.0.1:4791

# 4. 下游结果回写对账与离线误差分析 + 候选模型重训
node mdn-foundry/ml/outcome-feedback.mjs sync-outcomes --gateway-url http://127.0.0.1:4780 --dry-run
node mdn-foundry/ml/outcome-feedback.mjs analyze-and-retrain --candidate-version 1.0.1-candidate

# 5. 运行单元测试 & Gate 1 隔离端到端验证（零生产变更）
node --test mdn-foundry/ml/ml-scoring-loop.test.mjs
node mdn-foundry/ml/verify-ml-e2e.mjs
```

[私有推理隔离演练](private-inference/README.md) 使用独立合成样本，验证离线发布、双适配器路由与回退，不参与上述真实数据训练。
