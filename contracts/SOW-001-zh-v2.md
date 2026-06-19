# SOW #001 — 9 个月 SDD/TDD AI Engineering & Agent OS Adoption Program（中文 v2）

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
