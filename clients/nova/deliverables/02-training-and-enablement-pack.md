# Training and Enablement Pack

> 客户：Nova Technology International Limited / 暖哇科技國際有限公司
>
> 项目：Operation Forge 90-Day LLM-Assisted Engineering Workflow Pilot
>
> 对应 SOW 交付项：training materials、remote enablement sessions
>
> 状态：已完成；学员名单、session 时间和录像 / 会议记录以客户群组、日程、GitLab / Multica 记录为事实来源

---

## 1. Training Objective

本阶段培训目标不是让学员单纯学会使用某个 AI 工具，而是让学员理解如何在 FWA 平台的软件开发流程中，安全、可审计、可验证地使用 LLM / coding agent / Multica。

培训后，学员应理解：

- AI Agent 可以协助创建 issue、补充需求、提出 Agent plan 和生成代码修改建议。
- Agent 生成代码不得绕过 GitFlow、MR、CI/CD、Review。
- CI/CD 是 Agent 产出的统一验证通道。
- `CLAUDE.md`、`AGENTS.md`、SOP 和 governance 文件是 repo 级操作边界。
- Multica 用于可视化 Agent 动作、审计轨迹和多 repo 管理。

---

## 2. Training Audience

具体名单以客户项目群组、培训参与者记录、GitLab / Multica 参与记录为准。

建议参与角色：

| 角色 | 训练重点 |
| --- | --- |
| Product Owner | issue / PRD-lite、acceptance criteria、验收责任 |
| Technical Owner | 架构边界、repo context、CI/CD、风险控制 |
| Pilot Engineers | Agent plan、代码修改、测试、MR |
| Reviewers | Review checklist、risk review、approval gate |
| Release / DevOps Owner | CI/CD、deployment、rollback、environment gate |

---

## 3. Training Topics

### 3.1 LLM-Assisted Development Basics

内容：

- Agent 适合做什么，不适合做什么。
- 为什么不能直接把 Agent 输出视为可发布代码。
- Agent 工作必须经过 spec、test、review、CI/CD。

### 3.2 Prompt Discipline

内容：

- prompt 必须包含背景、目标、边界、验收标准。
- 不用临时口头指令替代 repo context。
- 对高风险模块必须要求 Agent 先输出 plan。

### 3.3 Repository Context

内容：

- 如何读取 repo 结构。
- 如何识别前端、后端、API contract、deployment 配置。
- 如何判断修改影响范围。
- 如何把项目规则写入 `CLAUDE.md` 和 `AGENTS.md`。

### 3.4 SDD/TDD Workflow

内容：

```text
Issue
→ PRD-lite / Spec
→ Acceptance Criteria
→ Test Plan
→ Agent Plan
→ Implementation
→ MR
→ CI/CD
→ Review
→ Learn
```

### 3.5 Review Discipline

内容：

- MR 描述必须包含变更摘要、影响范围、测试结果、风险、回滚方式。
- reviewer 需要看业务正确性、架构边界、测试覆盖、权限风险。
- AI 生成代码不得降低 review 标准。

### 3.6 Risk Control

内容：

- 生产数据、密钥、客户隐私数据不得给未授权 Agent。
- `main` / production / deployment 配置必须保护。
- `CLAUDE.md`、`AGENTS.md`、CI/CD 和 governance 文件修改属于治理级变更。

### 3.7 Multica Enablement

内容：

- 使用 Multica 看见 Agent 任务拆解和动作。
- 用看板追踪多 Agent 多阶段计划。
- 用 Multica 记录审计轨迹。
- 用 Multica 支持 FWA 平台多个 repo 的任务管理。

---

## 4. Week 2 Enablement Record

主题：基于 FWA 平台 repo 的手动演练。

已覆盖内容：

- PRD / issue 提出。
- 需求澄清。
- Agent plan。
- 代码修改建议。
- 测试规划。
- MR / PR 准备。
- Review 与验收。
- `CLAUDE.md` / `AGENTS.md` 规则方向。

证据来源：

- FWA repo 名称以客户私有 GitLab 为准。
- 演练 issue / feature / bug 以客户私有 GitLab 记录为准。
- MR / commit / pipeline 记录以客户私有 GitLab 为准。
- 参与人员以客户群组、培训参与记录和 Multica / GitLab trace 为准。
- session 时间以客户日程、群组或会议记录为准。
- 录像或会议记录只记录客户系统入口或索引方式，不复制到交付包。

---

## 5. Week 3 Enablement Plan

主题：Multica 多 Agent 多阶段计划能力考核。

考题：

> FWA Case Intake 风险说明与审核流增强

参考文件：

`templates/week-3-multi-agent-exercise-brief.md`

学员需要提交：

- issue / PRD-lite。
- Agent plan。
- Multica 看板记录。
- 前端影响分析。
- 后端影响分析。
- API contract 判断。
- CI/CD 判断。
- 测试计划。
- MR / Review plan。
- 风险与回滚说明。

---

## 6. Completion Evidence

当前可作为 completion evidence 的材料：

| 材料 | 状态 |
| --- | --- |
| `templates/week-3-multi-agent-exercise-brief.md` | 已纳入交付包 |
| `03-workflow-pack.md` | 已纳入交付包 |
| `04-pilot-execution-pack.md` | 已纳入交付包 |
| 客户私有 GitLab / Multica 记录 | 作为执行证据事实来源 |

证据记录口径：

- 培训日程以客户群组 / 日程记录为准。
- 学员名单以客户群组成员、培训参与者和 Multica / GitLab 参与记录为准。
- 会议记录或录像不复制到本地交付包，只记录客户系统入口或索引方式。
- 学员提交的 Multica 演练记录以 Multica / GitLab 中的任务记录为准。
- training attendance / completion notes 可在 `evidence-index.md` 中统一引用。
