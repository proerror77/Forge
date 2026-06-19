# Readiness and Scope Pack

> 客户：Nova Technology International Limited / 暖哇科技國際有限公司
>
> 项目：Operation Forge 90-Day LLM-Assisted Engineering Workflow Pilot
>
> 对应 SOW 交付项：Readiness notes、stakeholder interview summary、pilot scope definition
>
> 状态：已完成；FWA 正式 repo 位于客户私有 GitLab，团队成员、owner 和访问权限证据以客户群组 / GitLab / Multica 统一入口为事实来源

---

## 1. Executive Summary

本阶段 Readiness 判断如下：

暖哇 / NOVA 当前并不是单纯缺少某一个 AI coding 工具，而是研发基础设施、组织工作流、代码权限、部署权限和验证机制需要收敛到统一工程控制面。当前团队仍较多围绕传统部门职能流水线协作，需求、开发、测试、部署、Review 和发布之间存在人工交接与上下文断点。

因此，第一阶段不应直接追求生产级自动化或完整 Agent OS，而应先围绕 FWA 平台建立一条受控的 AI-assisted engineering workflow：

```text
Issue / PRD-lite
→ Spec
→ Agent Plan
→ Code Change
→ Test Plan
→ Merge Request
→ CI/CD
→ Policy / Merge Gate
→ Human Final Review if L2 / L3
→ Staging / Controlled Validation
→ Learn / Workflow Update
```

---

## 2. Readiness Notes

### 2.1 已识别问题

| 维度 | 当前观察 | 风险 |
| --- | --- | --- |
| CI/CD | 缺少统一或足够细分的 CI/CD 验证通道 | Agent 产出无法稳定被自动验证 |
| 组织工作流 | 仍按部门职能流水线交接 | AI-native workflow 需要连续上下文，传统交接会放大等待和返工 |
| Git / GitLab 权限 | 需要重新设计 repo、branch、MR、policy gate、approver、deployment 权限 | Agent 或人员可能绕过 MR、Policy Gate、Merge Gate 或发布门禁 |
| 部署权限 | 需要区分 dev / staging / production 权限 | 生产环境风险无法通过流程隔离 |
| 测试结构 | 需要拆分前端、后端、API contract、部署配置和 release 验证 | 每次全量编译会拖慢；没有分层验证则质量风险上升 |
| Agent 使用 | 需要从个人 prompt 使用升级为 repo 级 Harness Engineering | 缺少 `CLAUDE.md`、`AGENTS.md`、SOP 和 governance 文件时，Agent 行为不可控 |

### 2.2 建议基础设施方向

1. 以 GitLab 作为研发控制面：
   - repository 权限
   - branch protection
   - Merge Request
   - reviewer / approver
   - CI/CD
   - Policy Gate / Merge Gate
   - audit trail

2. 以阿里云 Kubernetes 作为标准部署环境：
   - dev / staging / production 分层
   - health check
   - rollback
   - deployment audit

3. 以组件级 CI/CD 作为验证通道：
   - 前端变更触发前端 lint / typecheck / test / build
   - 后端变更触发 backend compile / unit test / API test / build
   - API contract 变更触发前后端契约验证
   - K8S / Helm / deployment 变更触发 manifest / Helm lint 与 staging smoke test
   - release / main 分支执行 full validation

4. 以 Harness Engineering 固化 Agent 工作方式：
   - `CLAUDE.md`
   - `AGENTS.md`
   - `SOP.md`
   - `governance/agent-permissions.md`
   - `governance/review-gates.md`
   - `governance/agent-cli-policy.md`

---

## 3. Stakeholder Interview Summary

当前 stakeholder 类型如下；具体姓名、角色和权限记录以客户项目群组、私有 GitLab 与 Multica 统一入口为事实来源。

| 角色 | 责任 | 当前状态 |
| --- | --- | --- |
| Executive Sponsor | 授权第一阶段 pilot、确认组织优先级 | 以客户项目记录为准 |
| Day-to-day Owner | 日常协调、会议安排、资料收集 | 以客户项目记录为准 |
| Product Owner | 定义 FWA 业务需求、验收标准 | 以客户项目记录为准 |
| Technical Owner | 确认架构边界、代码结构、CI/CD、部署约束 | 以客户项目记录为准 |
| Pilot Owner | 管理 pilot issue、节奏、输出物 | 以客户项目记录为准 |
| Reviewers | Review MR、风险、测试结果和发布条件 | 以客户项目记录为准 |
| Pilot Engineers | 使用 Agent / Multica 参与演练和训练 | 以客户项目记录为准 |

已形成的初步判断：

- 客户需要先理解现有开发流程与基础设施缺口。
- FWA 平台适合作为第一阶段软件开发切入点。
- 组织改造应以 GitLab 权限、CI/CD 门禁、部署权限和 Agent 操作边界为核心。
- 第三周应通过 Multica 多 Agent 演练检查学员是否具备自动化前的基本工程理解。

---

## 4. Pilot Scope Definition

### 4.1 Pilot Scope

建议第一阶段 pilot 聚焦客户私有 GitLab 内的 FWA 正式 repo。公开可见的 `proerror77/nwfwa` 只能作为当前可见工程结构参考，不作为正式执行证据来源。

FWA 正式 repo 当前确认位于客户自己的私有部署环境中，Week 2 手动演练记录也保存在该私有 GitLab 内。

Pilot 范围：

- FWA 平台的 issue intake / PRD-lite。
- Agent plan。
- 前端 / 后端 / API contract / deployment 影响分析。
- 测试计划。
- Merge Request / Policy Gate / Risk-based Review 规范。
- CI/CD 分层判断。
- Multica 看板记录。
- `CLAUDE.md` / `AGENTS.md` / SOP / governance 文件设置。

当前已识别 repo 结构：

| 区域 | 路径 |
| --- | --- |
| API server | `apps/api-server/` |
| Web console | `apps/web-console/` |
| ML service | `apps/ml-service/` |
| Worker | `apps/worker/` |
| Shared Rust crates | `crates/` |
| CI/CD | 客户 GitLab CI / GitLab Runner 配置；公开 GitHub Actions 仅作为参考 |
| K8S staging | `infra/k8s/staging/` |
| Engineering docs | `docs/engineering/` |
| Product / project docs | `docs/product/`、`docs/project/` |
| Demo / smoke scripts | `scripts/demo/`、`scripts/ci/` |

### 4.2 Out of Scope

本阶段不承诺：

- 生产环境上线 ownership。
- 24/7 支持或生产事故响应。
- 大型架构重写或数据库迁移。
- 完整企业级 Agent OS。
- 全公司 rollout。
- 自动化替代所有人工审批。
- 商业结果或生产力提升保证。

### 4.3 Pilot Success Criteria

建议成功标准如下：

| 类别 | 标准 |
| --- | --- |
| Workflow | 学员能从 issue / PRD-lite 拆出 Agent plan、测试计划、MR plan |
| GitFlow | 所有代码变更理解为必须通过 branch、MR、CI/CD、Policy Gate、Merge Gate |
| CI/CD | 学员能判断前端、后端、API contract、deployment、release 变更对应的 pipeline |
| Governance | 学员知道哪些动作可由 Agent 发起，哪些可 L0 / L1 自动化，哪些必须 L2 / L3 人类审批 |
| Repo Harness | 初版 `CLAUDE.md`、`AGENTS.md`、SOP、governance 文件可用于 pilot repo |
| Traceability | Multica 或等价记录能展示 Agent 动作、输出、policy result、merge gate 和 review 轨迹 |

---

## 5. Evidence and Inputs Index

正式执行证据以客户私有 GitLab / Multica 为事实来源；本交付包只记录证据类别和索引方式，不复制客户内部资料。

1. FWA 私有 GitLab repo 证据索引。
2. 客户确认前端、后端、部署配置目录是否采用本文件识别的路径。
3. 当前分支规则。
4. 当前 CI/CD job 和触发条件。
5. 当前测试命令。
6. pilot team 成员与 reviewer。
7. Week 2 手动演练 issue / MR / review 证据摘要。
8. Week 3 学员 Multica 考核结果摘要。
9. Multica 数字员工小队上线后的第一轮任务记录。
