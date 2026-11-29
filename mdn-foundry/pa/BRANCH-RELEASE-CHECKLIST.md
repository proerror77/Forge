# MDNCompany 0.3.0 分支整合与发布门禁核查清单

> 适用版本：`MDNCompany 0.3.0`（运行于 MDN Foundry `v0.3.0`，基准主干 `main @ f81808b`）  
> 适用范围：将 `MDNCompany 0.3.0` Palantir 全面整改的三条并行工作线无冲突合入集成验证分支 `swarm/mdn-030-integration`，完成端到端门禁验收，并为后续人工批准合入 `main` 提供发布清单。  
> **安全红线：本清单全部步骤严禁自动执行 `git push`，严禁修改主工作区 `/Users/proerror/Documents/Forge`、`/Users/proerror/.codex/worktrees/mdn-foundry-company/Forge`、`/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry` 或 `/Users/proerror/Documents/operation-forge-ontology`。**

---

## 1. `MDNCompany 0.3.0` 三条并行 Swarm 工作线与文件所有权

所有作者分支均从 `main`（`f81808b`）分叉，文件所有权严格互不重叠：

| Swarm 分支 | 负责人 | 专属文件所有权 | 关键整改范围 |
| --- | --- | --- | --- |
| `swarm/ontology-core` | `@ontology-core` | `mdn-foundry/ontology.mjs`、`implementation.mjs`、`package-installation.mjs`、`verify-installation.mjs`、`CONTEXT.md`、`README.md` | 5 个 Interface、11 个 SharedProperties、4 个 Backing `dataSources`、49 条 Links（消除 `Dependency` 字符串多态与伪外键）、4 个 Machinery ProcessLog、完整生命周期与同步安全 Action、HITL Scenario Review & `MergeScenarioProposal` 声明 |
| `swarm/security-pa` | `@security-pa` | `mdn-foundry/pa/mcp-permissions-matrix.json`、`PA-ACCESS-GUIDE.md`、`verify-pa-mcp.mjs`、`BRANCH-RELEASE-CHECKLIST.md`、`scoped-osdk.mjs`、`mdn-foundry/deploy/resident-host.mjs`、`setup-local-resident.mjs`、`LOCAL-RESIDENT-GUIDE.md`、`mdn-company-ctl.sh` | P0 Fail-Closed 未知 `clientId` 403、原生 `object_policies` / `property_security` + 网关层双轨行/字段脱敏、最小权限角色子集、强类型 `scoped-osdk.mjs`、HITL Scenario Review 审批合入端到端闭环 |
| `swarm/sync-ledger` | `@sync-ledger` | `mdn-foundry/docs/CRM-INTEGRATION-ADR.md`、`CRM-MAPPING-SPEC.md`、`INITIAL-LEDGER-AUDIT.md`、`EXECUTIVE-VIEW-READBACK.md`、`data/initial-ledger-seed.json`、`replay-initial-ledger.mjs`、`sync/sync-crm-state.mjs`、`sync/verify-crm-sync.mjs`、`sync/README.md` | 统一 Canonical ID 规范、增量更新现有 Org/Person/Opportunity 且保护已确认 `legalName`/`confirmationState='confirmed'`、消除 `notes` 杂糅与 `amountUsd` 误命名、种子脱敏清洗与 `0.3.0` 全量回放验收 |

---

## 2. 集成合入步骤（在独立干净集成 Worktree 执行）

```sh
# 1. 核查三条分支的文件边界（确保互不重叠且仅触及 mdn-foundry/）
for b in swarm/ontology-core swarm/security-pa swarm/sync-ledger; do
  echo "=== $b ==="
  git log --oneline main.."$b"
  git diff --name-only main.."$b"
done

# 2. 在独立集成 worktree 上依次合入
git checkout -b swarm/mdn-030-integration main
git merge --no-edit swarm/ontology-core
git merge --no-edit swarm/security-pa
git merge --no-edit swarm/sync-ledger
git status -sb
```

---

## 3. 完整端到端发布门禁（Release Gates）

所有门禁必须针对真实 `/Users/proerror/Documents/MDN-Man-Do-Nothing-Foundry/dist/engine` + 临时回环 Docker PostgreSQL 17（`POSTGRES_PASSWORD=synthetic-only`，结束后销毁容器与临时目录）逐条实测通过并留存输出证据：

- [ ] **Gate 1 — Git 卫生与主工作区保护**：
  - `git -C /Users/proerror/Documents/Forge status --porcelain` 与开工前完全一致，主工作区未发生任何写入或切分支；
  - `git diff --name-only main..swarm/mdn-030-integration` 仅包含 `mdn-foundry/**` 变更，零明文密钥、零真实手机/微信/飞书原始 ID 或 PII 泄露；
  - 未执行任何未经授权的 `git push`。

- [ ] **Gate 2 — Foundry `v0.3.0` 安装打包与静态定义校验**：
  - `MANIFEST="$(node mdn-foundry/package-installation.mjs "$FOUNDRY_ENGINE_DIR" "$TMP_PKG")"` 成功产出 `ontology.json`、`implementation.mjs`、`installation.json`；
  - `EIGOS_SOLUTION_MANIFEST="$MANIFEST" node "$FOUNDRY_ENGINE_DIR/apps/engine.js" check` 退出码 `0`，报告 `MDNCompany 0.3.0`（20 objectTypes、5 interfaceTypes、49 linkTypes、38 actionTypes、61 functionTypes）与预期 `definitionDigest`。

- [ ] **Gate 3 — `MDNCompany 0.3.0` 核心本体与 4 个 Machinery 闭环验收**：
  - `node mdn-foundry/verify-installation.mjs "$FOUNDRY_ENGINE_DIR"` 全部用例通过：
    - 5 个 Interface + 11 个 SharedProperties + 4 个 Backing `dataSources`；
    - 1:N `AcceptanceCriterion`、M:N `PersonOrganization`、`Blockable` 4 类型链接、`CommitmentCurrentDelivery` / `DecisionSupersedes` / `SummarySupersedes` / `ProjectSummaryEvidence`；
    - `recordedAt` 不可变 + `updatedAt` 更新、`ResolveDecision` 保留原始结论、`AdvanceCommercialMilestone` Guard 校验合法跃迁与收款凭证、`PublishProjectSummary` 4 元组幂等与 409 冲突；
    - 4 个 Machinery ProcessLogs（`CommitmentStateLog`、`DecisionStatusLog`、`OpportunityStageLog`、`CommercialMilestoneStatusLog`）与 Object Set `traverse`/`aggregate_set`。

- [ ] **Gate 4 — P0/P1/P2 动态安全、Scoped OSDK 与 HITL Scenario Review 验收**：
  - `node mdn-foundry/pa/verify-pa-mcp.mjs "$FOUNDRY_ENGINE_DIR" "$PWD/mdn-foundry"` 全部用例通过：
    - **P0 Fail-Closed**：未注册 `clientId` 在 HTTP `/ontology/*` 与 MCP `/mcp` 全部返回 `403`；批量 JSON-RPC 偷渡与受限角色 Code Mode 旁路均 `403`；
    - **P0 行级与字段级安全（双轨验证）**：
      - 原生 Foundry PostgreSQL `object_policies` / `property_security` / `security_memberships` / `resource_grants` 在无外层中间件时独立生效；
      - 共享 Owner 网关策略层在 HTTP 与 MCP 全路径隐藏 `executive_only` `ProjectSummary`（含 `GetExecutiveOverview` 默认过滤与拒绝 `includeExecutiveOnly=true`）、按角色隔离 `client_confidential` `Project`、将 `CommercialMilestone.{amount,invoiceRef,paymentEvidenceRef}` 与 `Person.channelRef` 脱敏为 `null`，并阻断侧信道过滤/聚合枚举（`403`）；
    - **P2 最小子集与 Scoped OSDK**：`pa_sales_readonly` / `pa_delivery_readonly` 越权查询与函数调用均 `403`；`scoped-osdk.mjs` 摘要锁定、客户端 `ScopeBoundaryError`、原生 Object Set `traverse` 及 `generateScopedTypeBindings` 全部通过；
    - **P2 HITL Scenario Review 闭环**：`pa_curator` 无法直写现网受限字段或直调 `MergeScenarioProposal`/自批（`403`），在 Scenario 内起草变更并通过 `SubmitScenarioReviewForMerge` 提交给独立主体 `sonic-operator-reviewer` 审阅 Diff 后执行 `ApproveAndMergeScenarioReview` 原子合入，且 `edit_history` 准确归因 `executor.id = "sonic-operator-reviewer"`。

- [ ] **Gate 5 — 台账全量回放与 CRM 增量同步回归**：
  - `node mdn-foundry/replay-initial-ledger.mjs "$FOUNDRY_ENGINE_DIR"` 全绿并核对 `EXECUTIVE-VIEW-READBACK.md`；
  - `node mdn-foundry/sync/verify-crm-sync.mjs` 全绿：增量更新既有 `Organization`/`Person`/同阶段 `Opportunity` 成功、已确认 `legalName` 与 `confirmationState='confirmed'` 永不被覆盖、`notes` 零结构化拼接、零 PII 泄露、Canonical ID 在文档/种子/同步器 100% 一致。

- [ ] **Gate 6 — 人工批准发布与本机常驻升级（非自动）**：
  - 仅在操作者明确批准后执行本地合入主干、按需运行 `node mdn-foundry/deploy/setup-local-resident.mjs` 升级 `~/.mdn-company/` 并执行 `git push`。
