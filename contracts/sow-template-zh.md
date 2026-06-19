# 附件 A — 工作说明书 #[001] / SCHEDULE A — STATEMENT OF WORK #[001]

**9 个月 SDD/TDD AI Engineering & Agent OS Adoption Program**

**依据双方于 [DATE] 签订的主服务协议**
**[CONSULTANT] 与 [CLIENT] 之间**

---

## 1. 项目概述

| 项目 | 详情 |
|------|------|
| 客户联系人（发起人） | [Name, Title, Email] |
| 客户联系人（日常对接） | [Name, Title, Email] |
| 顾问方负责人 | [Name, Email] |
| 开始日期 | [DATE] |
| 方法论 | Operation Forge Methodology v3 |
| 客户团队规模 | 约 [N] 名工程师 |
| 主要技术栈 | [Language / Framework] |
| 源代码管理 | [GitHub / GitLab / Bitbucket] |

**服务模式：** 本项目是一项基于阶段的系统交付服务，目标是在客户方真实代码库、Issue、CI/CD、测试、评审和研发管理流程之上，建立一套可运行、可治理、可审计、可复制的 AI-native 软件交付系统。项目重点包括 SDD/TDD 实践、可治理的 AI-assisted delivery，以及 Agent OS Pilot。

本项目不是一次性培训课，不是人力派遣，不是外包开发，也不是普通顾问小时包。项目将从前期深度场景导入，逐步转向交付系统设计、Agent OS Pilot 实施和能力转移。

---

## 2. 项目结构、期限与商业条款

| 阶段 | 时间 | 主要目标 |
|------|------|----------|
| Phase 1：SDD/TDD AI Engineering Foundation | 第 1-3 月 | 真实 Pilot 选题、SDD/TDD 工作流、Review Pipeline、Governance v1 |
| Phase 2：AI-Assisted Delivery System + Agent System Design | 第 4-6 月 | 交付系统固化、治理迭代、Agent System 设计 |
| Phase 3：Agent OS Pilot for Software Engineering | 第 6-9 月 | 有限范围 Agent OS Pilot 导入、连接器、审批、审计、readiness package |
| Optional Phase 4：Managed Agent OS Retainer | 第 10-15 月 | 持续治理、轻量维护、小范围工作流调整、路线图审查 |

初始项目期限为九（9）个月，覆盖 Phase 1 至 Phase 3。

本 SOW 不载明具体费用、付款节点、税费或发票安排。该等商业条款以双方另行签署或书面确认的商业条款附件、订单、付款附件或其他书面文件为准。

如商业条款文件与本 SOW 存在不一致：服务范围、交付物、验收标准、责任边界及排除事项以本 SOW 及其附件为准；费用、付款节点、税费及发票安排以双方另行确认的商业条款文件为准。

初始项目完成后，客户方可经双方书面确认进入六（6）个月 Managed Agent OS Retainer。该 Retainer 不自动启动，且须以双方另行签署或书面确认的商业条款为准。

---

## 3. 交付强度与服务模式

本项目为基于阶段的系统交付服务。顾问方参与强度将根据阶段不同而变化。

第 1 个月，顾问方将提供高强度场景导入与系统搭建支持，可包括每周最多四（4）个工作日的远程或现场协作，具体安排以双方排期及客户方准备情况为准。第 1 个月工作可包括 kickoff、利益相关方访谈、工程师培训、代码库审查、Pilot 范围定义、SDD/TDD 工作流搭建及 Review Pipeline 设计。

自第 2 个月起，服务强度将逐步从高强度场景导入转为结构化工作坊、交付系统审查、治理设计、交付物编制、Agent System 设计、Agent OS Pilot 实施及能力转移。

本项目与约定阶段交付物和项目成果绑定，而非固定小时额度。双方确认，每周投入时间可根据项目需要、客户方可用性及交付进度有所变化。

本服务不构成人力派遣、全职工程师派驻、外包开发团队或生产支持安排。除非另有书面约定，顾问方不提供生产环境值班支持。

---

## 4. PHASE 1：TRAINING + SDD/TDD PILOT

**时间：** 第 1-3 月

**目的：** 在客户方真实交付环境中建立 AI-native engineering 基础。Phase 1 包含培训、代码库理解、Pilot 选题、SDD/TDD 工作流搭建、Review Pipeline 设计和 Governance v1。

**活动：**
- Kickoff 与利益相关方访谈
- 工程流程与代码库审查
- 管理层和工程师培训
- 基于客户真实 Issue 和代码库选择 Pilot use case
- 为 Pilot 团队搭建 SDD/TDD 工作流
- 为 Pilot 工作流建立 prompt、spec、test、review 模板
- 设计 AI-assisted development 的 Review Pipeline
- 建立数据、权限、审批、审计治理边界

**交付物：**

| 编号 | 交付物 | 描述 |
|------|--------|------|
| D1.1 | 当前工程状态诊断 | 代码库、CI/CD、测试、Issue flow、review flow、AI 使用情况评估 |
| D1.2 | Pilot 范围与成功标准 | Pilot use case、范围边界、验收标准和风险控制 |
| D1.3 | SDD/TDD Workflow Pack | 适配客户环境的 spec、design、test、implementation、review 工作流 |
| D1.4 | Prompt / Spec / SOP Template Pack | 针对客户常见任务类型的可复用模板 |
| D1.5 | Review Pipeline v1 | AI-assisted review flow、PR checklist、风险 gate、人工审批规则 |
| D1.6 | Governance Framework v1 | 数据边界、权限模型、审批规则、审计要求 |
| D1.7 | Pilot Results Report | 结果、证据、发现的问题、经验教训和下一阶段建议 |

---

## 5. PHASE 2：DELIVERY SYSTEM DESIGN + AGENT SYSTEM DESIGN

**时间：** 第 4-6 月

**目的：** 将 Phase 1 的 Pilot 实践固化为可复制的交付系统，并转化为更稳定的 Agent System 设计。客户方团队仍负责生产代码所有权、业务判断和最终执行责任。顾问方负责设计流程、交付控制框架、审查机制、治理规则和 Agent OS Pilot 系统架构。

**活动：**
- 结构化工作坊和交付系统 review session
- 围绕 SDD/TDD、review discipline 和治理边界的流程校准 session
- 基于真实使用情况更新治理框架
- 梳理 Agent workflow 机会
- 设计 workspace、工具、权限、审批、审计和评估机制
- 建立 improvement backlog

**交付物：**

| 编号 | 交付物 | 描述 |
|------|--------|------|
| D2.1 | Delivery System Review Reports | 对选定工作流的风险、质量问题、治理缺口和经验教训进行审查 |
| D2.2 | Governance Framework v2 | 基于观察到的工作流行为更新治理框架 |
| D2.3 | Agent System Design | Agent OS Pilot 的 workflow、权限、审批和审计目标架构 |
| D2.4 | Adoption Scorecard | 采纳进度、阻力点、能力缺口和补救计划 |
| D2.5 | Improvement Backlog | 工作流、工具、治理和 Agent OS Pilot 的优先级优化列表 |

---

## 6. PHASE 3：AGENT OS PILOT IMPLEMENTATION

**时间：** 第 6-9 月

**目的：** 实施一个受控的 Agent OS Pilot，把 Phase 1-2 建立的工作流、治理和 review model 操作化。Pilot 可包括 workspace 设置、connector、workflow routing、approval gate、audit record、review checklist 和运营 readiness 文档。

**活动：**
- Agent OS Pilot workspace 设计
- 为选定的低至中风险 use case 实施工作流
- 为已批准系统进行 connector 范围定义和配置
- 实施审批、审计和 review gate
- Agent 行为审查和错误模式分析
- 更大范围采纳前的 readiness assessment

**交付物：**

| 编号 | 交付物 | 描述 |
|------|--------|------|
| D3.1 | Agent OS Pilot Workflow | 面向选定 use case 的 Pilot 工作流 |
| D3.2 | Approval and Audit Model | 人工审批规则、审计日志预期和异常处理 |
| D3.3 | Agent Behavior Review | 输出质量、风险、失败模式和控制建议 |
| D3.4 | Agent OS Readiness Package | Readiness assessment、rollout 约束、团队能力图和下一步路线图 |
| D3.5 | Capability Transfer Report | 客户可独立运营的范围，以及仍需持续支持的范围 |

---

## 7. OPTIONAL PHASE 4：MANAGED AGENT OS RETAINER

初始九个月项目完成后，客户方可经双方书面确认进入六（6）个月 Managed Agent OS Retainer 阶段。该 Retainer 不自动启动，且须以双方另行确认的商业条款为准。

Managed Agent OS Retainer 用于已部署 Agent OS 工作流的持续治理、审查、轻量维护及小幅优化。

**Retainer 包含：**
- Agent OS Health Review
- 基于实际使用情况更新治理框架
- Agent Behavior Review
- 对既有 Agent OS 工作流进行小范围调整
- Prompt、Spec、SOP 和 Review Checklist 更新
- 与客户核心负责人进行月度 advisory
- Improvement Backlog 维护
- 季度路线图审查

**Retainer 不包含：**
- 新的大型 Agent workflow
- 新的复杂 connector
- 新团队或新代码仓库 onboarding
- 大规模软件重构
- 微服务重构或数据库迁移
- 生产事故响应或 7x24 支持
- 私有化部署、企业级 SLA 或自定义平台开发
- 全企业推广，除非另行约定

任何范围外工作均需通过变更单或单独 SOW 处理。

---

## 8. 微服务重构与大型项目

微服务整合、数据库重组、架构级重构、生产迁移及大规模服务重设不包含在本 SOW 的初始项目或 Managed Agent OS Retainer 中。该等工作须通过单独 SOW 或变更单处理，范围、交付物、验收标准、资源安排、排期及商业条款均须另行书面约定。

### 8.1 Microservice Refactoring Assessment

任何微服务重构实施前，顾问方可先进行单独评估。

| 项目 | 详情 |
|------|------|
| 时长 | 二（2）至四（4）周 |
| 商业条款 | 通过单独 SOW、Change Order 或双方另行书面确认的商业条款确定 |
| 交付物 | Service Inventory、Dependency Map、Risk Classification、Refactoring Roadmap、Implementation Proposal |

如客户方在评估完成后三十（30）天内继续进入重构实施，任何费用抵扣、付款节点或商业安排均须由双方另行书面确认。

### 8.2 重构实施复杂度分级

| 复杂度 | 典型范围 | 典型周期 | 处理方式 |
|--------|----------|----------|----------|
| P2 — 小型多服务重构 | 2-5 个服务；接口清楚；生产风险低；无重大数据库变更 | 4-8 周 | 单独 SOW 或 Change Order |
| P3 — 中型微服务整合或重构 | 5-15 个服务；跨服务依赖；API 合约；测试和部署流程 | 8-16 周 | 单独 SOW 或 Change Order |
| P4 — 架构级重构 | 15+ 个服务；核心业务链路；数据库、权限、部署策略或迁移风险 | 3-6+ 个月 | 单独 SOW 或 Change Order |

任何重构实施项目的范围、交付物、验收标准、资源安排、排期及商业条款，均须通过单独 SOW 或 Change Order 另行书面约定。

---

## 9. 现场参与与费用

现场参与须经双方排期确认。主要服务城市以外的差旅、住宿及合理自付费用不包含在本 SOW 范围内，经客户方事先批准后按双方另行确认的商业条款处理。

超出已确认排期的额外现场天数，须经双方另行确认。

---

## 10. 客户方义务

10.1 在工作说明书签署后三（3）个工作日内指定执行发起人和日常负责人。

10.2 在收到请求后五（5）个工作日内提供对代表性代码仓库、CI/CD 配置、Issue tracking、文档及相关工作流材料的访问权限。

10.3 根据已批准 Pilot 活动需要，提供指定 Pilot 仓库、sandbox 系统或 staging 环境访问权限。

10.4 在合理提前通知下，安排人员参加访谈、工作坊、流程校准 session 和 review session。

10.5 指定至少一（1）名内部负责人，负责移交后的 AI 治理和 Agent OS 运营。

10.6 在交付物提交后五（5）个工作日内提供书面反馈。

10.7 如客户方未在约定时间内履行配合义务，顾问方有权顺延交付时间表，且不承担责任。对商业条款的影响以双方另行确认的商业条款文件为准。

---

## 11. 范围外事项

11.1 人力派遣、全职工程师派驻或外包开发团队服务。

11.2 超出已约定 Pilot 工作流、配置、审查、模板和 enablement 活动的软件开发服务。

11.3 7x24 小时值班支持或生产事故响应。

11.4 法律、税务、监管或正式安全审计意见。

11.5 保证商业成果、效率指标、生产部署结果或人员变动。

11.6 第三方软件许可证、基础设施费用或 AI 工具订阅费。

11.7 向客户方子公司、关联公司或第三方提供服务，除非通过 SOW 或变更单另行约定。

11.8 微服务整合、数据库重组、架构级重构、生产迁移或大规模服务重设，除非通过单独 SOW 或变更单约定。

---

## 12. 验收

12.1 客户方在交付物提交后五（5）个工作日内进行审查。

12.2 客户方以书面形式接受或提供具体、可操作的意见。顾问方在三（3）个工作日内处理合理意见。

12.3 每项交付物最多两（2）轮修改。额外修改需通过变更单处理。

12.4 审查期内未回复视为已接受。

---

## 13. 假设条件

13.1 客户方使用 [GitHub / GitLab / Bitbucket] 进行源代码管理。

13.2 客户方拥有现有 CI/CD 流水线，即使是基础版本。

13.3 Pilot 团队规模约为 [N] 名工程师。

13.4 所有会议以 [远程 / 现场 / 混合] 方式进行。

13.5 主要沟通语言：[英文 / 中文 / 双语]。

13.6 顾问方需要 sandbox 或 staging 环境访问权限；除非另行约定，不需要生产环境访问权限。

---

## 14. 签字

| | |
|---|---|
| **顾问方** | **客户方** |
| | |
| 签字：_________________ | 签字：_________________ |
| 姓名：_________________ | 姓名：_________________ |
| 职务：_________________ | 职务：_________________ |
| 日期：_________________ | 日期：_________________ |
