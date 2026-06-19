# Workflow Pack

> 客户：Nova Technology International Limited / 暖哇科技國際有限公司
>
> 项目：Operation Forge 90-Day LLM-Assisted Engineering Workflow Pilot
>
> 对应 SOW 交付项：pilot workflow、SDD/TDD process notes、repository context guidance、specification template、review checklist
>
> 状态：已完成；正式 repo 与执行证据位于客户私有 GitLab / Multica

---

## 1. Workflow Objective

本 Workflow Pack 定义 FWA 平台第一阶段 AI-assisted SDLC pilot 的工作方式。

目标：

- 让 Agent 参与需求、计划、代码、测试、修 CI 和更新 MR，但不绕过 GitFlow、MR、CI/CD、Policy Gate、Merge Gate 和生产审批。
- 让团队从部门流水线交接，转向以 issue / spec / MR / CI/CD / Learn 为中心的闭环工作流。
- 让 Multica、`CLAUDE.md`、`AGENTS.md`、SOP 和 governance 文件成为可审计的工程操作层。
- 将通过 Week 3 考核的多 Agent 工作方式升级为 Multica 数字员工小队。

---

## 2. Pilot Workflow

```text
Issue Intake
→ PRD-lite / Spec
→ Acceptance Criteria
→ Agent Plan
→ Test Planning
→ LLM-assisted Implementation
→ Branch / MR
→ Component-aware CI/CD
→ Policy / Merge Gate
→ Human Final Review if L2 / L3
→ Staging / Controlled Validation
→ Acceptance
→ Learn / Workflow Update
```

---

## 3. Issue Intake

每个 Agent 任务必须从 issue 或等价任务记录开始。

Issue 至少包含：

- 背景。
- 目标。
- 用户或使用场景。
- 验收标准。
- 不包含事项。
- 风险点。
- 预期测试。

Agent 可以协助创建 issue，但 issue 需要由 Product Owner 或 Pilot Owner 确认后进入实现。

---

## 4. Specification / PRD-lite

Spec 需要回答：

- 要解决什么问题。
- 哪些模块可能受影响。
- 是否涉及前端。
- 是否涉及后端。
- 是否涉及 API contract。
- 是否涉及数据库 / schema。
- 是否涉及部署配置。
- 如何验收。
- 如何回滚。

Spec 模板见：

- `templates/feature-spec-template.md`
- `templates/bugfix-spec-template.md`

---

## 5. Agent Plan

Agent 在修改代码前必须先输出 plan。

Agent Plan 至少包含：

- 影响文件。
- 修改步骤。
- 测试计划。
- 风险。
- 是否需要人工审批。
- 是否需要跨 repo 协作。

Agent Plan 模板见：

- `templates/agent-plan-template.md`

---

## 6. GitFlow / Branch Rules

本项目中的 GitFlow 不是要求照搬重型经典模型，而是要求建立明确分支、合并和发布规则。

建议规则：

```text
main
  受保护分支，不允许直接 push。

develop / staging
  集成或 staging 验证分支，可按客户现状调整。

feature/<issue-id>-<short-name>
  普通功能分支。

fix/<issue-id>-<short-name>
  缺陷修复分支。

agent/<issue-id>-<short-name>
  Agent 协作分支，可选；必须通过 MR。

release/<version>
  发布候选分支。

hotfix/<issue-id>
  生产紧急修复分支，需要更高等级审批。
```

最低要求：

- 所有代码改动必须来自 issue。
- 所有代码改动必须进入 feature / fix / agent 分支。
- 不允许直接 push 到 `main`。
- 所有改动必须通过 MR。
- MR 必须通过对应 CI/CD。
- MR 必须进入风险分级：L0 / L1 可自动合并，L2 需要 human final review，L3 需要 human deep review。
- production release 必须有人类 approver 和 rollback owner。

---

## 7. Component-Aware CI/CD

CI/CD 是统一验证通道，但不应每个 PR 都全量编译。

建议分流：

| 变更类型 | 应触发 |
| --- | --- |
| 前端代码 | frontend lint / typecheck / unit test / build |
| 后端代码 | backend compile / unit test / API test / service build |
| API contract | frontend contract check + backend API test |
| shared / common library | 受影响模块测试，必要时全量回归 |
| `.gitlab-ci.yml` | pipeline config validation / dry run |
| K8S / Helm / deployment | manifest lint / Helm lint / staging smoke test |
| main / release | full validation + staging smoke test |

原则：

- 小范围变更只跑受影响组件。
- 跨模块变更跑依赖链。
- 发布前跑完整验证。
- 失败的 pipeline 不能进入下一步。

---

## 8. Review Workflow

Human 不一定要做每个 PR 的人工 review；Human 应该做最终责任 review、风险审批和规则设计。

更准确的分工是：

```text
Agent 全面执行
System 全面验证
Policy 自动判断风险
Human 只处理例外与最终责任
```

MR 必须包含：

- 变更摘要。
- 关联 issue。
- Agent plan 摘要。
- 影响范围。
- 测试结果。
- CI/CD 结果。
- 风险。
- 回滚方式。
- risk level：L0 / L1 / L2 / L3。
- reviewer / approver，仅在 policy 要求时指定。

Review checklist 见：

- `templates/review-checklist.md`

详细 CLI、Tool Broker 和风险分级规则见：

- `repo-files/governance/agent-cli-policy.md`

---

## 9. Multica Usage

Multica 在本 pilot 中作为可视化 Agent 看板、数字员工小队和审计工具使用。

用途：

- 展示 Agent 正在处理的任务。
- 记录任务拆解、上下文、输出和状态。
- 支持多个 repo 的任务管理。
- 为 reviewer 提供 Agent 行为轨迹。
- 帮助判断哪些步骤未来可以自动化，哪些必须人工审批。

建议上线为以下小队角色：

- Intake / Spec Agent。
- Planning Agent。
- Coding Agent。
- Test Agent。
- Review Agent。
- Release / Ops Agent。
- Learning Agent。

这些角色可以协助完成 SDLC 中不同阶段的工作，但必须遵守 GitFlow、MR、CI/CD、Policy Gate、Merge Gate 和 deployment approval。

Multica 不应绕过：

- issue。
- GitFlow。
- MR。
- CI/CD。
- Policy / Merge Gate。
- deployment approval。

详细上线安排见：

- `04-pilot-execution-pack.md`

---

## 10. Learn / Workflow Update

每次演练或 pilot 完成后，需要记录：

- 哪些 prompt 有效。
- 哪些上下文缺失。
- 哪些测试缺口被发现。
- 哪些规则应写入 `CLAUDE.md` / `AGENTS.md`。
- 哪些 review gate 需要加强。
- 哪些步骤可自动化，哪些必须人工审批。

Retro 模板见：

- `templates/pilot-retro-template.md`

---

## 11. Repository Context Guidance

当前已识别 pilot repo：

| 项目 | 内容 |
| --- | --- |
| Formal Repo | 客户私有 GitLab 内的 FWA 正式 repo |
| Public Reference | `proerror77/nwfwa` / `https://github.com/proerror77/nwfwa`，仅作为当前可见结构参考 |
| API server | `apps/api-server/` |
| Web console | `apps/web-console/` |
| ML service | `apps/ml-service/` |
| Worker | `apps/worker/` |
| Shared crates | `crates/` |
| CI/CD | 客户 GitLab CI / GitLab Runner 配置；公开 GitHub Actions 仅作为参考 |
| K8S staging | `infra/k8s/staging/` |
| Engineering docs | `docs/engineering/` |
| Demo / smoke | `scripts/demo/`、`scripts/ci/check_repo.sh` |

执行证据索引：

- 客户私有 GitLab FWA 正式 repo 的 issue / MR / pipeline / review 证据。
- 当前 branch protection 和 reviewer / approver 设置。
- 当前默认测试命令和 GitLab CI job。
- Multica 如何连接该 repo 或多个 repo。
