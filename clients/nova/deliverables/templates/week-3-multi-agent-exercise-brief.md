# Week 3 Multi-Agent Exercise Brief

> 客户：暖哇科技 / NOVA
>
> 适用平台：FWA 平台
>
> 工具：Multica
>
> 用途：第三周自动化导入前能力考核
>
> 版本：交付版

---

## 1. 考核目标

第三周不直接进入自动化。先确认学员是否理解并能使用 multi-agent 完成一个多阶段工程计划。

考核重点不是“让 Agent 写出一段代码”，而是验证学员是否能通过 Multica 这类可视化 Agent 看板，把 FWA 平台的一项真实或模拟需求，拆成可执行、可测试、可 Review、可进入 GitFlow 和 CI/CD 的工程任务。

Multica 在本阶段的定位：

- 作为可视化 Agent 看板，让学员和 reviewer 看见 Agent 正在做什么。
- 记录 Agent 的任务拆解、执行动作、上下文切换和输出结果，形成审计轨迹。
- 支持多个 repo 的任务管理，让 FWA 平台涉及前端、后端、部署配置时可以统一查看。
- 作为自动化前的训练和观察工具，而不是绕过 GitFlow、MR、CI/CD 的执行入口。

---

## 2. 建议考题

### 题目：FWA Case Intake 风险说明与审核流增强

背景：

FWA 平台接收来自 TPA 或内部系统的案件资料，并在后端进行资料接收、标准化、风险判断或评分，前端提供案件查看与审核入口。

本次考题要求学员使用 Multica / multi-agent 设计并执行一个受控改动：

> 为 FWA case intake / case review 流程增加“风险说明与审核备注”的规范化处理方案。

考题可以是实现型，也可以是计划型。如果当前不适合直接改代码，至少需要产出完整工程计划、测试计划、MR 计划和 Review 证据。

---

## 3. 学员需要完成的产出

### 3.1 Issue / PRD-lite

需要说明：

- 业务目标是什么。
- 用户是谁：审核人员、运营人员、技术负责人或其他角色。
- 当前问题是什么。
- 这次变更不包含什么。
- 验收标准是什么。

### 3.2 Agent Plan

需要让 multi-agent 输出：

- 影响的前端模块。
- 影响的后端模块。
- 是否涉及 API contract。
- 是否涉及数据库或 schema。
- 是否涉及部署配置。
- 风险点。
- 测试策略。
- 回滚方式。

### 3.3 前端任务

前端 Agent 需要提出：

- 需要修改的 UI 页面或组件。
- 风险说明如何展示。
- 审核备注如何输入或查看。
- 需要的前端测试：component test、表单校验、状态展示、空值处理。

### 3.4 后端任务

后端 Agent 需要提出：

- 是否需要新增字段、DTO、API response 或 service logic。
- 是否需要保存审核备注。
- 是否需要返回风险说明。
- 需要的后端测试：unit test、API test、service/domain test。

### 3.5 API Contract

如果前后端接口有变化，需要明确：

- request / response 变化。
- 向后兼容性。
- 错误处理。
- 前端如何处理旧数据或空数据。

### 3.6 CI/CD 判断

学员必须说明该任务会触发哪些 pipeline：

| 变更 | 应触发 |
| --- | --- |
| 只改前端 UI | frontend lint / typecheck / test / build |
| 只改后端逻辑 | backend compile / unit test / API test / service build |
| 改 API contract | frontend contract check + backend API test |
| 改部署配置 | manifest / Helm lint + staging smoke test |
| 合并到 main / release | full validation + staging smoke test |

### 3.7 MR / Review Plan

需要产出：

- 建议分支名。
- MR 标题。
- MR 描述。
- 测试结果记录。
- 风险说明。
- 回滚说明。
- 需要哪些 reviewer。

---

## 4. GitFlow 要求

本考题不要求学员背诵经典 GitFlow，而是要求他们理解分支、合并和发布规则。

建议规则：

```text
main
  生产或正式发布分支，受保护，不允许 Agent 或个人直接 push。

develop / staging
  集成与 staging 验证分支，可选。如果客户团队没有 develop，可用 protected staging branch 替代。

feature/<issue-id>-<short-name>
  普通功能或训练任务分支。

fix/<issue-id>-<short-name>
  缺陷修复分支。

agent/<issue-id>-<short-name>
  Agent 生成代码或 Agent 协作任务分支，可选。重点是必须通过 MR。

release/<version>
  发布候选分支。

hotfix/<issue-id>
  生产紧急修复分支，必须更高等级审批。
```

最低要求：

- 所有代码改动必须从 issue 出发。
- 所有代码改动必须进入 feature / fix / agent 分支。
- 不允许直接 push 到 main。
- 所有改动必须通过 MR。
- MR 必须通过对应 CI/CD。
- MR 必须进入 L0 / L1 / L2 / L3 风险分级；L2 / L3 需要人类 final review / deep review。
- 生产发布必须有 release approver。

---

## 5. Multi-Agent 角色分工

建议至少使用以下 Agent 角色：

| Agent 角色 | 任务 |
| --- | --- |
| Product / Spec Agent | 把业务目标写成 issue / PRD-lite / acceptance criteria |
| Architecture Agent | 判断影响范围、模块边界、API contract、风险 |
| Frontend Agent | 提出 UI / component / frontend test 方案 |
| Backend Agent | 提出 service / API / domain / backend test 方案 |
| QA / Test Agent | 设计单测、API test、contract test、smoke test |
| DevOps / CI Agent | 判断需要触发哪些 CI/CD job |
| Review / Governance Agent | 检查 GitFlow、权限、风险、MR 描述和审批要求 |

---

## 6. 评分标准

| 评分项 | 分数 | 判断标准 |
| --- | ---: | --- |
| 需求理解与 PRD-lite | 20 | 能否把业务问题写成清楚的 issue、边界和验收标准 |
| Multi-agent 分工 | 15 | 是否合理分配 Agent，不是让一个 Agent 包办全部 |
| GitFlow 理解 | 15 | 是否知道分支、MR、review、main protection 的关系 |
| CI/CD 判断 | 20 | 是否能按前端、后端、API contract、部署配置判断触发 pipeline |
| 测试计划 | 15 | 是否覆盖前端、后端、API、smoke test 或相关受影响测试 |
| 风险与治理 | 15 | 是否识别高风险变更、权限边界、L0-L3 风险分级、人工审批和回滚 |

通过标准：

- 总分 70 分以上。
- GitFlow、CI/CD、风险治理三项不得有任一项为 0。
- 不能直接要求 Agent 合并 main 或部署 production。

---

## 7. 完成证据

学员需要提交：

- issue / PRD-lite。
- Agent plan。
- Multica 看板记录或 multi-agent 角色分工记录。
- 测试计划。
- MR plan 或实际 MR 链接。
- CI/CD 判断说明。
- Review checklist。
- 风险与回滚说明。
- 简短 retro：本次任务哪些步骤可以 L0 / L1 自动化，哪些必须 L2 / L3 人工审批。

---

## 8. 需要客户确认

正式使用前，需要确认：

1. FWA 平台当前 repo 路径。
2. 前端目录。
3. 后端目录。
4. API contract 位置。
5. 当前 Git 分支策略。
6. 当前 CI/CD 状态。
7. 是否允许用模拟 issue 作为训练题。
8. Multica 的可用账号、repo 连接权限和看板访问权限。
