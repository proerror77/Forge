<!-- Generated client package: SOW + Deliverables Appendix -->

# SOW #001 — 9 个月 SDD/TDD AI Engineering & Agent OS Adoption Program

**依据双方于 [DATE] 签订的主服务协议**  
**[CONSULTANT] 与 [CLIENT] 之间**

---

## 1. 项目定位

本 SOW 是一项基于阶段的 **AI-native 研发交付系统导入项目**。顾问方将在客户方真实 repo、Issue、CI/CD、测试、review 和研发管理流程之上，导入一套面向软件开发组织的 SDD/TDD AI Engineering 工作系统，并逐步扩展为可运行、可治理、可审计、可复制的 Agent OS Pilot。

本项目的重点是把 AI-assisted software delivery 从个人工具使用，升级为团队级研发作业系统：将需求、规格、测试、实现、代码审查、风险审批、审计记录和能力转移组织成一套可执行的交付流程。客户方团队在该流程中保留业务判断、代码所有权、内部审批和生产发布责任；顾问方负责系统导入、流程设计、治理机制、审查框架、模板资产、Agent System 设计和 Pilot 落地支持。

本项目的核心成果包括：
- SDD/TDD 工作流
- Review Pipeline
- Governance Framework
- Prompt / Spec / SOP / Review Checklist
- Agent System Design
- Agent OS Pilot
- Capability Transfer

本 SOW 的详细交付物、格式、客户依赖和验收标准见附件：`deliverables-appendix-zh-v2.md`。

---

## 2. 项目结构、期限与商业条款

| 阶段 | 时间 | 目标 |
|------|------|------|
| Phase 1：SDD/TDD AI Engineering Foundation | Month 1-3 | 真实 Pilot 选题、SDD/TDD 工作流、Review Pipeline、Governance v1 |
| Phase 2：AI-Assisted Delivery System + Agent System Design | Month 4-6 | 将 Pilot 固化为可复制交付系统，并抽象 Agent System |
| Phase 3：Agent OS Pilot for Software Engineering | Month 6-9 | 导入有限范围 Agent OS Pilot、workflow、connector、approval、audit |
| Optional Phase 4：Managed Agent OS Retainer | Month 10-15 | 持续治理、轻量维护、小范围优化、路线图审查 |

初始项目期限为九（9）个月，覆盖 Phase 1 至 Phase 3。

本 SOW 不载明具体费用、付款节点、税费或发票安排。该等商业条款以双方另行签署或书面确认的商业条款附件、订单、付款附件或其他书面文件为准。

如商业条款文件与本 SOW 存在不一致：服务范围、交付物、验收标准、责任边界及排除事项以本 SOW 及其附件为准；费用、付款节点、税费及发票安排以双方另行确认的商业条款文件为准。

初始项目完成后，客户方可经双方书面确认进入六（6）个月 Managed Agent OS Retainer。该 Retainer 不自动启动，且须以双方另行签署或书面确认的商业条款为准。

---

## 3. 交付强度与服务模式

第 1 个月为高强度场景导入与系统搭建期，可包括每周最多四（4）个工作日的远程或现场协作，具体安排以双方排期和客户方准备情况为准。

第 1 个月工作可包括：kickoff、利益相关方访谈、工程师培训、代码库审查、Pilot 范围定义、SDD/TDD 工作流搭建及 Review Pipeline 设计。

自第 2 个月起，服务强度将逐步转向结构化工作坊、交付系统审查、治理设计、交付物编制、Agent System 设计、Agent OS Pilot 实施及能力转移。

本项目与阶段交付物和项目成果绑定，而非固定小时额度。双方确认，每周投入时间可根据项目需要、客户方可用性和交付进度有所变化。

---

## 4. 1-9 个月路线图摘要

| 月份 | 重点 | 主要结果 |
|------|------|----------|
| Month 1 | 工程诊断、场景导入、Pilot 选题 | AI Engineering Readiness Assessment、Pilot Scope、SDD/TDD Workflow v1 |
| Month 2 | Spec + TDD + AI-assisted implementation | Approved Pilot Spec、Test Plan、Repo Context、PR Review Checklist |
| Month 3 | Pilot 完成、治理、Agent OS readiness | Completed Pilot Delivery、Review Pipeline、SDD/TDD SOP、AI Coding Governance |
| Month 4 | 将 SDD/TDD 方法应用到更多软件开发工作流 | Delivery System Application Plan、SOP v2 draft、Agent Role Design |
| Month 5 | 软件工程对象模型、权限、审批 | Software Engineering Ontology、Permission & Approval Model、Agent Workflow Candidate List |
| Month 6 | Agent System MVP 设计与 Agent OS Pilot 准备 | Agent System MVP Design、Dry Run Report、Agent OS Pilot Scope |
| Month 7 | Agent OS workspace、connector、context | Workspace、Role/Permission、Context Ingestion、First Connector |
| Month 8 | 第一个 Agent workflow、审批、审计 | First Agent Workflow、Approval Flow、Audit Event Log、Agent Behavior Review |
| Month 9 | 小范围扩展、总结、后续托管计划 | Second Workflow or Second Repo、Runbook、Final Adoption Report、Managed Operations Proposal |

---

## 5. 非劳务派遣与责任边界

本项目不构成：
- 人力派遣
- 全职工程师派驻
- 外包开发团队
- 客户方工程经理或 CTO 替代
- 生产环境值班支持
- 7x24 事故响应

客户方团队仍负责生产代码所有权、业务判断、内部审批、最终执行和生产发布责任。顾问方负责交付系统设计、流程治理、模板、审查机制、Agent OS Pilot 设计和能力转移。

---

## 6. Retainer 范围

Managed Agent OS Retainer 仅用于已部署 Agent OS 工作流的持续治理、审查、轻量维护及小幅优化。

Retainer 包含：
- Agent OS Health Review
- Governance Update
- Agent Behavior Review
- Minor Workflow Adjustments
- Prompt / Spec / SOP / Review Checklist 更新
- Monthly Advisory
- Improvement Backlog
- Quarterly Roadmap Review

Retainer 不包含：
- 新的大型 Agent workflow
- 新的复杂 connector
- 新团队或新 repo onboarding
- 大规模软件重构
- 微服务重构或数据库迁移
- 生产事故响应或 7x24 支持
- 私有化部署、企业级 SLA 或自定义平台开发
- 全企业推广

任何范围外工作须通过变更单或单独 SOW 处理。

---

## 7. 微服务重构与大型项目

微服务整合、数据库重组、架构级重构、生产迁移及大规模服务重设不包含在本 SOW 的初始项目或 Managed Agent OS Retainer 中。

### 7.1 Microservice Refactoring Assessment

| 项目 | 内容 |
|------|------|
| 时长 | 2-4 周 |
| 商业条款 | 通过单独 SOW、Change Order 或双方另行书面确认的商业条款确定 |
| 交付物 | Service Inventory、Dependency Map、Risk Classification、Refactoring Roadmap、Implementation Proposal |

如客户方在评估完成后三十（30）天内继续进入重构实施，任何费用抵扣、付款节点或商业安排均须由双方另行书面确认。

### 7.2 Refactoring Implementation

| 等级 | 范围 | 周期 | 处理方式 |
|------|------|------|----------|
| P2 — 小型多服务重构 | 2-5 个服务；接口清楚；低生产风险；无重大数据库变更 | 4-8 周 | 单独 SOW 或 Change Order |
| P3 — 中型微服务整合或重构 | 5-15 个服务；跨服务依赖；API 合约；测试和部署流程 | 8-16 周 | 单独 SOW 或 Change Order |
| P4 — 架构级重构 | 15+ 个服务；核心链路；数据库、权限、部署策略或迁移风险 | 3-6+ 个月 | 单独 SOW 或 Change Order |

任何重构实施项目的范围、交付物、验收标准、资源安排、排期及商业条款，均须通过单独 SOW 或 Change Order 另行书面约定。

---

## 8. Change Order 机制

以下事项需要通过 Change Order 或单独 SOW 处理：
- 新增团队或大量新增 repo
- 新增大型 Agent workflow
- 新增复杂 connector
- 明显加速交付节奏
- 新增专家资源
- 微服务重构、数据库迁移、架构级改造
- 生产事故响应或 SLA
- 超出附件交付物范围的新增交付物

---

## 9. 现场与差旅

现场参与须经双方排期确认。主要服务城市以外的差旅、住宿及合理自付费用不包含在本 SOW 范围内，经客户方事先批准后按双方另行确认的商业条款处理。

---

## 10. 验收

客户方应在交付物提交后五（5）个工作日内完成审查，书面接受或提供具体、可操作的修改意见。每项交付物最多两（2）轮合理修改。审查期内未回复视为接受。

---

## 11. 签字

| | |
|---|---|
| **顾问方** | **客户方** |
| 签字：_________________ | 签字：_________________ |
| 姓名：_________________ | 姓名：_________________ |
| 日期：_________________ | 日期：_________________ |


<div class="page-break"></div>

# 附件 B — 软件开发客户交付物清单与验收标准

本附件适用于 `SOW-001-zh-v2.md`。本附件围绕软件开发组织的真实工程流程设计：repo、Issue / Requirement、Spec / Design Doc、TDD、自动化测试、PR / Code Review、CI/CD、架构治理、微服务 / 模块重构边界，以及 Agent OS 在软件开发流程中的有限范围导入。

本附件不构成外包开发承诺。客户方团队仍负责生产代码所有权、业务判断、内部审批、最终执行和生产发布责任。

---

## Phase 1：SDD/TDD AI Engineering Foundation（Month 1-3）

目标：建立软件开发团队的 SDD/TDD AI-native engineering workflow，并用一个真实小项目跑通完整闭环。

闭环路径：

```text
Issue / Requirement
→ Spec
→ Test Plan
→ Failing Tests
→ AI-assisted Implementation
→ PR
→ AI + Human Review
→ Refactor
→ Acceptance
→ SOP / Governance Update
```

### Month 1：工程诊断 + 场景导入 + Pilot 选题

| 编号 | 交付物 | 内容 | 格式 | 客户依赖 | 验收标准 |
|------|--------|------|------|----------|----------|
| M1-D1 | AI Engineering Readiness Assessment | 代码库、CI/CD、测试、文档、Issue / PR、AI 工具现状诊断 | PDF / Markdown | 提供 1-3 个代表性 repo、CI/CD、Issue tracker、文档访问 | 报告覆盖约定范围，并列出主要风险和优先级 |
| M1-D2 | Pilot Candidate List | 3-5 个适合做 Pilot 的开发任务候选 | Markdown / Table | CTO / Tech Lead 提供候选任务和业务优先级 | 每个候选项有适合度、风险、预计范围 |
| M1-D3 | Pilot Scope Spec | 选定一个 P1/P2-lite 项目，定义范围、非范围、验收标准 | Markdown / PDF | 指定业务 owner、技术 owner、pilot repo | 双方确认 Pilot 范围、非范围和验收标准 |
| M1-D4 | SDD/TDD Workflow v1 | 软件开发专用 Spec -> Test -> Code -> Review 流程 | Repo 文件 + Runbook | 客户确认现有开发流程和审批规则 | 工作流可被 pilot 团队按步骤执行 |
| M1-D5 | Training Pack v1 | 管理层与工程师培训材料 | Slides / Markdown | 安排管理层和工程师参加培训 | 培训材料覆盖目标、流程、边界和角色 |
| M1-D6 | Tooling & Access Memo | AI 工具、repo 权限、CI/CD、协作工具访问清单 | Markdown | 提供工具、权限、owner 信息 | 权限和工具缺口被明确记录 |

适合第一个 Pilot 的类型：

| 类型 | 适合度 | 说明 |
|------|--------|------|
| 单模块重构 | 高 | 容易验证，不影响大范围系统 |
| 测试补全 | 高 | 适合 TDD 和 AI-assisted workflow |
| 小功能迭代 | 高 | 业务价值清楚 |
| 依赖升级 | 中 | 可控，但需确认兼容性 |
| 单服务框架升级 | 中 | 取决于 CI/CD 和测试基础 |
| 多服务重构 | 低 | 不适合前三个月直接做 |
| 数据库重构 | 低 | 风险高，须单独 SOW 或 Change Order |

### Month 2：Spec + TDD + AI-assisted Implementation

| 编号 | 交付物 | 内容 | 格式 | 客户依赖 | 验收标准 |
|------|--------|------|------|----------|----------|
| M2-D1 | Approved Pilot Spec | 背景、目标、范围、非范围、功能需求、验收标准、风险 | Markdown / PDF | 业务 owner 和技术 owner 审阅 | Spec 被客户书面确认 |
| M2-D2 | Test Plan + Traceability Matrix | Acceptance Criteria 对应 Unit / Integration / Regression Test | Spreadsheet / Markdown | 提供现有测试结构和 CI 约束 | 每项验收标准有对应测试策略 |
| M2-D3 | Spec Template Pack | Feature Spec、Refactor Spec、Bug Fix Spec、Technical Task Spec | Repo 文件 | 提供典型任务样本 | 模板覆盖约定任务类型 |
| M2-D4 | Repository Context Package | CLAUDE.md / Cursor Rules / Repo Guide / ADR / README Checklist | Repo 文件 | 提供架构文档、ADR、README、代码边界 | AI 可读上下文文件在 pilot repo 可用 |
| M2-D5 | AI-assisted Implementation Notes | 记录 AI 如何参与实现、人工决策、风险与限制 | Markdown | 提供实现过程记录和 review 反馈 | 关键 AI 决策和人工判断可追溯 |
| M2-D6 | PR Review Checklist v1 | Spec Compliance、Test Adequacy、Security、Architecture Review | Markdown / PR template | 提供当前 PR 模板和 review 规则 | Checklist 可用于 pilot PR 审查 |
| M2-D7 | Mid-Pilot Review Memo | 中期进度、问题、范围变化、下月计划 | Markdown / PDF | 提供 pilot 状态和阻塞信息 | 明确是否调整范围或节奏 |

Month 2 原则：

AI 不应直接无约束修改代码。进入 AI-assisted implementation 前，必须具备：
- Approved Spec
- Test Plan
- Repo Context
- Coding Rules
- Architecture Constraints
- Non-Scope
- Risk Boundary

### Month 3：Pilot 完成 + 治理 + Agent OS Readiness

| 编号 | 交付物 | 内容 | 格式 | 客户依赖 | 验收标准 |
|------|--------|------|------|----------|----------|
| M3-D1 | Completed Pilot Delivery | 一个 P1/P2-lite 小项目完成到约定验收点；不等于生产上线承诺 | Demo / PR / Report | 客户工程团队执行、review、验收 | 达到 Pilot Scope Spec 的约定验收点 |
| M3-D2 | Review Pipeline v1 | Spec Review、Test Review、Code Review、Security Review、Architecture Review | Repo 配置 / Markdown | 提供 review owner 和分支规则 | Pipeline 可被执行或模拟执行 |
| M3-D3 | SDD/TDD SOP v1 | 客户后续如何按 SDD/TDD 流程进行 AI-assisted development | Markdown / Runbook | 客户确认内部流程 | SOP 可被工程团队复用 |
| M3-D4 | AI Coding Governance Framework v1 | AI 使用边界、数据策略、Prompt 策略、工具规则、审批、审计 | Markdown / PDF | 提供安全、合规、权限要求 | Governance v1 被客户核心 owner 审阅 |
| M3-D5 | Pilot Result Report | 完成内容、测试结果、问题、风险、经验 | PDF / Markdown | 提供测试、PR、review 记录 | 报告能支持 Phase 2 决策 |
| M3-D6 | Capability Transfer Report | 客户团队能自己做什么，还需要什么支持 | PDF / Markdown | 指定内部 owner | 明确可独立运营范围 |
| M3-D7 | Agent OS Readiness Memo | 哪些开发流程适合 Agent 化，哪些不适合 | Markdown / PDF | 提供候选流程和风险偏好 | 明确 Phase 2 / 3 的 Agent 方向 |

Phase 1 完成后，客户应获得：
- 一个真实小项目完成到约定验收点
- 一套 SDD/TDD AI 工程流程
- 一组 Spec / Test / Review 模板
- 一个 pilot repo 的 AI context package
- AI coding governance v1
- Agent OS readiness 判断

---

## Phase 2：AI-Assisted Delivery System + Agent System Design（Month 4-6）

目标：把 Phase 1 的 SDD/TDD AI 工程方法应用到更多软件开发工作流，并把这些流程抽象成 Agent System 架构。该阶段从“人执行流程”过渡到“流程可被 Agent 理解、调用、审查和记录”。

### Month 4：更多软件开发工作流应用 + Agent 角色设计

可进入本月范围的项目类型：
- 小功能迭代
- 测试补全
- 单模块重构
- 依赖升级
- CI/CD 小改造
- 代码质量治理
- 技术债梳理

不包含：
- 大规模微服务重构
- 数据库迁移
- 核心系统改造
- 生产事故处理
- 全新产品模块开发

| 编号 | 交付物 | 内容 | 格式 | 客户依赖 | 验收标准 |
|------|--------|------|------|----------|----------|
| M4-D1 | Delivery System Application Plan | 选择 1-2 个开发工作流，定义应用方式、范围、风险 | Markdown / Plan | 提供候选项目、owner、优先级 | 范围、非范围和风险清楚 |
| M4-D2 | SDD/TDD SOP v2 Draft | 基于 Pilot 经验更新 SOP | Markdown / Redline | 提供 Phase 1 使用反馈 | v2 draft 反映真实使用问题 |
| M4-D3 | Monthly Delivery System Review Report #1 | 进度、阻塞、风险、建议 | PDF / Markdown | 提供项目反馈、PR / issue 样本 | 给出可执行改进建议 |
| M4-D4 | Agent Role Design v1 | Manager Agent、Spec Agent、Test Agent、Review Agent、Governance Agent | Markdown / Diagram | 客户确认角色边界 | 每个 Agent 角色有输入、输出、权限、风险 |
| M4-D5 | Tool / Connector Inventory v1 | GitHub/GitLab、Jira、Slack/飞书、CI/CD、文档库清单 | Spreadsheet / Markdown | 提供工具和 owner 信息 | 工具、权限和集成风险清楚 |

### Month 5：Software Engineering Ontology + 权限 / 审批模型

软件开发对象模型：

| 对象 | 说明 |
|------|------|
| Repository | 代码库 |
| Service | 服务 / 微服务 |
| Module | 模块 |
| Issue | 需求 / Bug / Task |
| Spec | 规格文档 |
| Test Case | 测试用例 |
| Pull Request | PR |
| Build | CI build |
| Deployment | 部署 |
| Owner | 负责人 |
| Risk | 风险等级 |
| Approval | 审批 |
| Audit Event | 审计事件 |

| 编号 | 交付物 | 内容 | 格式 | 客户依赖 | 验收标准 |
|------|--------|------|------|----------|----------|
| M5-D1 | Software Engineering Ontology v1 | Repo、Service、Issue、Spec、Test、PR、Build、Owner、Risk、Approval 等对象关系 | Markdown + Diagram | 提供系统结构和流程样本 | 对象、关系、动作和安全边界清楚 |
| M5-D2 | Permission & Approval Model v1 | Agent 可读、可写、可执行、必须人工审批的动作 | Markdown / Matrix | 客户确认权限和审批责任人 | 每类动作有权限和审批规则 |
| M5-D3 | Agent Workflow Candidate List | 3-5 个软件开发 Agent workflow 候选 | Markdown / Table | 提供流程痛点和优先级 | 每个 workflow 有价值、风险和复杂度判断 |
| M5-D4 | Agent Workflow Prototype Spec | 选择第一个 workflow，定义输入、输出、步骤、风险 | Markdown | 确认目标 workflow | 可作为 Month 6 dry run 依据 |
| M5-D5 | Monthly Delivery System Review Report #2 | 项目进度、经验、治理调整建议 | PDF / Markdown | 提供项目反馈和异常案例 | 明确下一步治理和系统设计调整 |

### Month 6：Agent System MVP Design + Agent OS Pilot 准备

推荐第一个 Agent workflow：

| Workflow | 推荐度 | 原因 |
|----------|--------|------|
| Issue Triage Agent | 高 | 风险低，能减轻工程管理负担 |
| Spec Draft Agent | 高 | 直接连接 SDD |
| Test Plan Agent | 高 | 直接连接 TDD |
| PR Review Agent | 中高 | 价值高，但必须人工审批 |
| Codebase Q&A Agent | 高 | 安全，适合内部知识查询 |
| Auto-fix Agent | 低 | 初期不建议 |

| 编号 | 交付物 | 内容 | 格式 | 客户依赖 | 验收标准 |
|------|--------|------|------|----------|----------|
| M6-D1 | Agent System MVP Design | 架构图、数据流、工具流、审批流、事件流 | Markdown + Architecture Diagram | 确认目标系统和权限边界 | 设计可进入 Phase 3 Pilot |
| M6-D2 | Agent Workflow Dry Run Report | 半自动模拟 Issue -> Spec -> Test -> Review 流程 | PDF / Markdown | 提供样本 issue、spec、测试资料 | dry run 结果、失败点和限制清楚 |
| M6-D3 | Agent OS Pilot Scope | 定义 Phase 3 的 workspace、repo、connector、workflow 范围 | Markdown / PDF | 确认 pilot repo、connector、owner | Scope 被双方确认 |
| M6-D4 | Risk & Automation Boundary Memo | 哪些动作可自动化，哪些必须 human-in-the-loop | Markdown / Matrix | 提供风险偏好和审批要求 | 自动化边界明确 |
| M6-D5 | Agent OS Deployment Plan | Month 6-9 的部署计划 | Roadmap / Markdown | 确认排期和资源 | 计划包含里程碑、依赖、风险 |

Phase 2 完成后，客户应获得：
- SDD/TDD 方法开始应用到更多软件开发工作流
- 软件开发对象模型初版
- Agent 角色设计
- Agent workflow 候选清单
- 权限和审批模型
- Agent OS Pilot 范围和部署计划

---

## Phase 3：Agent OS Pilot for Software Engineering（Month 6-9）

目标：导入软件开发场景下的有限范围 Agent OS Pilot。

范围限定：
- 1 个工程团队
- 1-2 个代码库
- 1-2 个连接器
- 1-2 个 Agent workflow
- human-in-the-loop
- audit event log
- 不承诺全企业 rollout
- 不承诺生产级 SLA
- 不做自动生产部署
- 不做数据库自动变更

### Month 6-7：Agent OS Workspace + Connector + Context

| 编号 | 交付物 | 内容 | 格式 | 客户依赖 | 验收标准 |
|------|--------|------|------|----------|----------|
| M7-D1 | Agent OS Workspace Setup | 客户独立 workspace / project space | 配置说明 / Runbook | 确认 workspace owner | workspace 可用于 pilot |
| M7-D2 | User / Role / Permission Setup | 管理员、工程师、Reviewer、Agent 权限 | Matrix / 配置说明 | 提供用户和角色清单 | 权限符合 Permission Model |
| M7-D3 | Context Ingestion v1 | repo docs、ADR、Issue、PR、Spec、SOP 接入 | 配置说明 / Index | 提供文档和访问权限 | 关键上下文可被查询 |
| M7-D4 | First Connector v1 | GitHub/GitLab/Jira/Slack/飞书/CI/CD 中接入 1-2 个 | 配置说明 | 提供 API/token/权限 | connector 在约定范围内可运行 |
| M7-D5 | Security & Data Boundary Review | token、权限、敏感数据、禁止动作 review | PDF / Markdown | 提供安全要求 | 无越权动作进入 pilot |

### Month 8：第一个 Agent Workflow + 审批 + 审计

建议第一个正式 workflow：

```text
Issue Triage Agent
+ Spec Draft Agent
+ Review / Governance Gate
```

如客户测试基础较好，可加入 Test Plan Agent。

示例流程：

```text
Jira / GitHub Issue 创建
→ Agent 读取 Issue
→ 判断类型：Bug / Feature / Refactor / Test
→ 生成 Spec Draft
→ 生成 Test Plan Draft
→ 标记风险等级
→ 请求 Tech Lead 审批
→ 通过后进入工程师实现或 AI-assisted implementation
→ PR 阶段由 Review Agent 做初审
→ 所有动作写入 Audit Log
```

| 编号 | 交付物 | 内容 | 格式 | 客户依赖 | 验收标准 |
|------|--------|------|------|----------|----------|
| M8-D1 | First Agent Workflow v1 | 第一个正式软件开发 Agent workflow | 配置说明 / Runbook | 确认 workflow owner 和权限 | workflow 可在受控环境中运行 |
| M8-D2 | Approval Flow v1 | 高风险动作人工审批流程 | Matrix / SOP | 指定审批人 | 高风险动作必须 human-in-the-loop |
| M8-D3 | Audit Event Log v1 | Agent 决策、工具调用、审批、错误留痕 | Log schema / 配置说明 | 确认审计字段 | 关键动作可追踪 |
| M8-D4 | Agent Behavior Review #1 | 输出质量、错误案例、越权风险、改进建议 | PDF / Markdown | 提供运行样本和失败案例 | 风险和改进建议明确 |
| M8-D5 | User Training for Agent Workflow | 教客户使用和审批 Agent workflow | Training Pack / Runbook | 安排使用者和审批人 | 用户能按 runbook 操作 |

### Month 9：第二个 Workflow 或第二个 Repo + 总结

本月只承诺二选一：
- A. 第二个 Agent workflow
- B. 第二个 repo onboarding

除非双方通过 Change Order 扩大范围，否则不同时承诺两者。

| 编号 | 交付物 | 内容 | 格式 | 客户依赖 | 验收标准 |
|------|--------|------|------|----------|----------|
| M9-D1 | Second Workflow or Second Repo Onboarding | 第二个 workflow 或第二个 repo，二选一 | 配置说明 / Report | 确认扩展选项 | 小范围扩展完成或完成模拟验证 |
| M9-D2 | Agent OS Runbook | 使用手册、异常处理、权限维护、升级流程 | Runbook | 指定内部 owner | 客户可按 runbook 运营 pilot |
| M9-D3 | Final Adoption Report | 9 个月总结、采纳情况、风险、建议 | PDF / Markdown | 提供最终反馈 | 可支持管理层决策 |
| M9-D4 | Managed Operations Proposal | 后续 retainer 方案 | Proposal / Markdown | 确认后续目标 | Retainer 范围和排除项清楚 |
| M9-D5 | Roadmap v2 | 下一 6-12 个月 Agent OS 扩展路线 | Roadmap | 提供业务优先级 | 下一阶段选项明确 |

Phase 3 完成后，客户应获得：
- 一个有限范围 Agent OS workspace
- 1-2 个工具连接
- 1 个正式 Agent workflow
- 第二 workflow 或第二 repo 的小范围扩展
- 审批流程
- 审计日志
- Agent OS Runbook
- 后续 Managed Operations 计划

---

## Optional Phase 4：Managed Agent OS Retainer（Month 10-15）

Retainer 目标：托管维护、治理、轻量优化，不是继续大开发。

| 频率 | 交付物 | 内容 | 格式 | 客户依赖 | 验收标准 |
|------|--------|------|------|----------|----------|
| 每月 | Agent OS Health Review | workflow、错误、权限、审计检查 | PDF / Markdown | 提供运行记录和异常案例 | 明确健康状态、风险和建议动作 |
| 每月 | Governance Update | 权限、审批、数据边界更新 | Changelog / Markdown | 提供政策或流程变化 | 更新不引入新大型实施范围 |
| 每月 | Agent Behavior Review | Agent 输出质量、越权风险、错误模式 | Markdown | 提供样本和反馈 | 明确是否需修正 workflow |
| 每月 | Minor Workflow Adjustments | 小幅调整已有 workflow | Changelog | 确认调整范围 | 不涉及新大型 workflow、复杂 connector 或新团队 onboarding |
| 每月 | Prompt / Spec / SOP Update | 更新模板、SOP、Review Checklist | Repo 文件 / Markdown | 提供使用反馈 | 更新可被现有团队使用 |
| 每月 | Monthly Advisory | adoption、风险、路线图讨论 | Meeting Notes | 核心 owner 参与 | 形成当月决策和 backlog |
| 每月 | Improvement Backlog | 优化列表 | Backlog / Markdown | 提供反馈 | backlog 有优先级 |
| 每季度 | Quarterly Roadmap Review | 扩展路线、风险、后续 SOW / Change Order 建议 | PDF / Roadmap | 确认业务优先级 | 形成下一季度决策清单 |

Retainer 不包含：
- 新的大型 Agent workflow
- 复杂 connector
- 新团队 onboarding
- 微服务重构
- 数据库迁移
- 生产事故响应
- 私有化部署
- 企业级 SLA
- 大规模平台功能开发

---

## 微服务重构与大型项目

以下事项不包含在 9 个月主项目或 Retainer 内：
- 微服务整合
- 数据库重组
- 架构级重构
- 生产迁移
- 核心链路重构
- 大规模服务拆分 / 合并

### Microservice Refactoring Assessment

| 项目 | 内容 |
|------|------|
| 时长 | 2-4 周 |
| 商业条款 | 通过单独 SOW、Change Order 或双方另行书面确认的商业条款确定 |
| 交付物 | Service Inventory、Dependency Map、Risk Classification、Refactoring Roadmap、Implementation Proposal |

### Refactoring Implementation 复杂度分级

| 等级 | 范围 | 典型风险 | 处理方式 |
|------|------|----------|----------|
| P2 | 2-5 个服务，小型多服务重构，无重大 DB 变更 | 接口兼容、测试覆盖、部署顺序 | 单独 SOW 或 Change Order |
| P3 | 5-15 个服务，涉及跨服务依赖、API 合约、测试策略 | 跨服务依赖、回归测试、CI/CD 与灰度发布 | 单独 SOW 或 Change Order |
| P4 | 15+ 服务，涉及核心链路、DB、权限、生产迁移 | 核心业务链路、数据迁移、权限模型、生产切换 | 单独 SOW 或 Change Order |

任何 Refactoring Implementation 的范围、交付物、验收标准、资源安排、排期及商业条款，均须通过单独 SOW 或 Change Order 另行书面约定。

---

## 明确不包含

以下事项不属于本附件交付物范围：
- 新的大型 Agent workflow
- 新复杂 connector
- 新团队或大量新 repo onboarding
- 微服务重构、数据库迁移、架构级改造
- 生产事故响应或 7x24 SLA
- 私有化部署或企业级平台开发
- 自动生产部署
- 数据库自动变更
- 客户生产代码所有权、业务判断和最终发布责任

以上事项须通过 Change Order 或单独 SOW 处理。
