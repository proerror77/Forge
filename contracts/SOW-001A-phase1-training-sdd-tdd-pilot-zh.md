# SOW #001A — 第一阶段导入与 SDD/TDD AI 工程 Pilot

**ManDoNothing / Operation Forge**  
**面向软件企业的 AI-native 研发作业系统导入服务**

**依据双方于 [DATE] 签订的主服务协议 / Master Services Agreement**  
**[CONSULTANT LEGAL NAME] 与 [CLIENT LEGAL NAME] 之间**

---

## 1. 项目定位

本 SOW 是一项为期三（3）个月的 **第一阶段导入与 SDD/TDD AI 工程 Pilot**。顾问方将在客户方真实软件研发环境中，围绕指定团队、指定代码仓库和一个受控 Pilot 场景，导入一套可执行、可审查、可复用的 AI-assisted 软件交付工作流。

本阶段的目标不是一次性完成企业级 Agent OS 全量建设，也不是提供 AI coding 培训课、外包开发团队或长期人力派遣；本阶段的重点是帮助客户方团队在真实 repo、Issue、测试、PR、CI/CD 和代码审查流程上，建立第一条可运行的 SDD/TDD AI Engineering 闭环。

本阶段完成后，客户方应获得：
- 一套适配客户当前工程环境的 SDD/TDD AI-assisted delivery workflow；
- 一组可复用的 Spec、Test Plan、Prompt、SOP 和 Review Checklist 模板；
- 一个真实 Pilot 从需求到验收的执行证据；
- 一套 AI Coding Governance Framework v1；
- 对后续 Agent OS / Delivery System Design 阶段是否继续推进的 readiness 判断。

---

## 2. 保密、免责声明与使用边界

本 SOW 及其相关报价、工作计划、模板、方法论、评估框架、治理建议和交付物均为保密客户文件。未经顾问方事先书面同意，客户方不得向本项目无关第三方披露、复制、分发、公开展示或用于本项目范围以外的用途。客户方可在其内部业务、法务、财务、安全和项目团队范围内，为评审和执行本项目之目的使用本 SOW 及相关交付物。

顾问方提供的服务属于 AI-native 软件交付体系导入、工程流程设计、治理框架、培训、Pilot 支持和能力转移服务。本 SOW 及交付物不构成法律、税务、监管、正式安全审计、渗透测试、医疗合规、保险合规或财务审计意见。客户方应自行就其业务、法律、合规、数据安全、医疗 / 保险监管要求和生产环境决策取得内部或外部专业意见。

如项目涉及保险、医疗、理赔、健康数据、个人信息、生产日志、密钥、token 或其他敏感数据，客户方应在提供访问前完成必要的脱敏、授权、分级和内部审批。除非双方另行书面确认，顾问方不需要访问生产环境、生产数据库、生产密钥或未脱敏敏感数据。

Claude、Codex、Cursor、GitHub Copilot、模型 API 或类似 AI coding / agent 工具的账号、seat、API token、模型额度、token / credit 消耗和第三方工具费用不包含在本 SOW 项目费用中，应由客户方提供或承担。客户方应负责决定哪些客户方代码、数据或文档可被提交至第三方 AI 工具，并负责其内部安全和合规审批。

本 SOW 当前以“Nuanwa International Technology Limited / 暖哇国际科技有限公司”作为客户主体。正式签署前，注册地址、注册号、签署人、开票信息和付款主体仍须由客户方确认；正式合同抬头以客户方最终书面确认的信息为准。

---

## 3. 项目期限与商业条款

| 项目 | 内容 |
|------|------|
| SOW 编号 | SOW #001A |
| 阶段 | Phase 1：第一阶段导入与 SDD/TDD AI 工程 Pilot |
| 项目期限 | 九十（90）天，自项目开始日期起算 |
| 预计开始日期 | [START DATE] |
| 预计结束日期 | [START DATE + 89 DAYS] |
| 服务模式 | 远程 / 现场 / 混合，以双方排期确认方式为准 |
| 基础项目费用 | USD 15,000 / 月 |
| 项目总费用 | USD 45,000，不含税费、第三方工具费用、AI 模型使用费、AI token / credit 消耗、AI 编码工具账号费用及经批准的差旅费用 |
| Package Commitment | 本 SOW 为三（3）个月固定 package commitment；客户方签署后应支付项目总费用 USD 45,000 |
| 启动预付款 | USD 5,000，于本 SOW 签署后或项目启动前支付；该款项不可退还，并抵扣第 1 个月费用 |
| 付款安排 | 启动预付款 USD 5,000 于签署后或项目启动前支付；Kickoff / Day 15 款项 USD 10,000 于 kickoff 前或项目 Day 15 前支付；Midpoint 款项 USD 15,000 于项目 Day 45 前支付；Final Pack 款项 USD 15,000 于项目 Day 75 前支付，或按双方另行书面确认的付款计划支付 |

如双方另行签署订单、报价单、付款附件或其他商业条款文件，费用、付款节点、税费、发票和差旅报销安排以该等商业条款文件为准；服务范围、交付物、验收标准、责任边界及排除事项以本 SOW 为准。

客户方确认，本 SOW 项下的三（3）个月项目为不可撤销的固定 package commitment。除顾问方发生重大违约且未在适用补救期内纠正外，客户方不得单方面取消未开始月份或减少项目总费用。如客户方要求提前结束、暂停、取消或不继续使用服务，客户方仍应支付项目总费用中尚未支付的全部余额，以及已批准或不可取消的费用。启动预付款不予退还。

Phase 2、Phase 3、Managed Agent OS Retainer、微服务重构、数据库迁移、架构级改造或生产系统实施项目均不包含在本 SOW 中，除非双方通过后续 SOW 或 Change Order 另行书面确认。

---

## 4. 项目范围

本 SOW 覆盖以下范围：

| 范围项 | 本阶段约定 |
|--------|------------|
| 团队范围 | 一个（1）指定软件研发团队 |
| 代码库范围 | 一至两个（1-2）指定 pilot repo |
| Pilot 范围 | 一个（1）真实、边界清楚、低至中风险的软件开发 Pilot |
| 工作流范围 | Issue / Requirement -> Spec -> Test Plan -> AI-assisted Implementation -> PR -> Review -> Acceptance -> SOP Update |
| 培训范围 | 管理层对齐、工程师训练、Pilot 团队操作训练 |
| 治理范围 | AI 使用边界、数据边界、权限、审批、审计、review gate |
| 交付形式 | Markdown / PDF / Slides / Repo 文件 / Runbook / Review Checklist / 报告 |

适合本阶段 Pilot 的任务类型包括：

| 类型 | 推荐度 | 说明 |
|------|--------|------|
| 单元测试补齐 / 测试质量提升 | 高 | 风险低，便于用 TDD 验证 |
| 小功能迭代 | 高 | 业务价值清楚，适合跑完整闭环 |
| 缺陷调查与修复方案 | 中高 | 适合建立 Spec、Test 和 Review discipline |
| 单模块重构 | 中高 | 需边界清楚，并有足够测试保护 |
| 依赖升级 / 小型框架升级 | 中 | 需确认兼容性与 CI/CD 状态 |

不建议作为第一期 Pilot 的任务包括：支付、认证、权限核心链路、数据库 schema 重大变更、大规模微服务重构、多团队并行改造、生产事故处理、缺少测试保护的核心系统重写。

---

## 5. 交付强度与服务模式

第 1 个月为高强度场景导入与系统搭建期，可包括每周最多四（4）个工作日的远程或现场协作，具体安排以双方排期、客户方准备情况及顾问方可用性为准。

第 1 个月工作可包括 kickoff、利益相关方访谈、工程师培训、代码库审查、Pilot 范围定义、SDD/TDD 工作流搭建及 Review Pipeline 设计。

第 2-3 个月转入结构化 Pilot 执行、模板沉淀、治理设计、review pipeline 校准、能力转移和结果总结。本项目与约定交付物和项目成果绑定，而非固定小时额度。双方确认，每周投入时间可根据项目需要、客户方可用性及交付进度有所变化。

---

## 6. 月度路线图

| 月份 | 重点 | 主要成果 |
|------|------|----------|
| Month 1 | 工程诊断、培训、场景导入、Pilot 选题 | Readiness Assessment、Pilot Candidate List、Pilot Scope、Training Pack、SDD/TDD Workflow v1 |
| Month 2 | Spec + TDD + AI-assisted implementation | Approved Pilot Spec、Test Plan、Traceability Matrix、Repo Context Package、PR Review Checklist |
| Month 3 | Pilot 完成、治理、复盘、能力转移 | Completed Pilot Evidence、Review Pipeline v1、SDD/TDD SOP v1、Governance v1、Pilot Result Report、Phase 2 Readiness Memo |

### 90 天预计里程碑

| 项目日程 | 预计时间 | 阶段目标 | 付款节点 |
|----------|----------|----------|----------|
| Signature / Day 0 | SOW 签署后或项目启动前 | 锁定项目排期、启动准备、资料清单确认 | USD 5,000 down payment |
| Day 1-15 | Kickoff 与启动导入 | Kickoff、关键访谈、访问权限、初始诊断、training plan | Kickoff / Day 15 前支付 USD 10,000 |
| Day 16-45 | 诊断、培训、Pilot Scope 与 Workflow Pack | Readiness Assessment、Pilot Candidate List、Pilot Scope、SDD/TDD Workflow v1、Training Pack | Day 45 前支付 USD 15,000 |
| Day 46-75 | Pilot 执行、模板、Repo Context 与 Review Pipeline | Approved Pilot Spec、Test Plan、Repository Context、PR Review Checklist、Mid-Pilot Review | Day 75 前支付 USD 15,000 |
| Day 76-90 | 治理、复盘、能力转移与最终报告 | Completed Pilot Evidence、Governance v1、SOP v1、Pilot Result Report、Capability Transfer、Phase 2 Readiness Memo | Final pack delivery |

---

## 7. 交付物与验收标准

### Month 1：工程诊断 + 培训 + Pilot 选题

| 编号 | 交付物 | 内容 | 格式 | 客户依赖 | 验收标准 |
|------|--------|------|------|----------|----------|
| M1-D1 | AI Engineering Readiness Assessment | 代码库、CI/CD、测试、文档、Issue / PR、AI 工具现状诊断 | PDF / Markdown | 提供 1-2 个代表性 repo、CI/CD、Issue tracker、文档访问 | 报告覆盖约定范围，并列出主要风险和优先级 |
| M1-D2 | Stakeholder Interview Notes | 管理层、Tech Lead、工程师访谈摘要 | Markdown | 安排关键人员访谈 | 记录当前瓶颈、目标、风险和约束 |
| M1-D3 | Pilot Candidate List | 3-5 个适合做 Pilot 的开发任务候选 | Markdown / Table | 提供候选任务和业务优先级 | 每个候选项有适合度、风险、预计范围 |
| M1-D4 | Pilot Scope Spec | 选定一个 Pilot，定义范围、非范围、验收标准 | Markdown / PDF | 指定业务 owner、技术 owner、pilot repo | 双方确认 Pilot 范围、非范围和验收标准 |
| M1-D5 | Training Pack v1 | 管理层与工程师培训材料 | Slides / Markdown | 安排管理层和工程师参加培训 | 培训材料覆盖目标、流程、边界和角色 |
| M1-D6 | SDD/TDD Workflow v1 | 软件开发专用 Spec -> Test -> Code -> Review 流程 | Repo 文件 + Runbook | 确认现有开发流程和审批规则 | 工作流可被 pilot 团队按步骤执行 |
| M1-D7 | Tooling & Access Memo | AI 工具、repo 权限、CI/CD、协作工具访问清单 | Markdown | 提供工具、权限、owner 信息 | 权限和工具缺口被明确记录 |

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

进入 AI-assisted implementation 前，Pilot 应具备 Approved Spec、Test Plan、Repo Context、Coding Rules、Architecture Constraints、Non-Scope 和 Risk Boundary。

### Month 3：Pilot 完成 + 治理 + 能力转移

| 编号 | 交付物 | 内容 | 格式 | 客户依赖 | 验收标准 |
|------|--------|------|------|----------|----------|
| M3-D1 | Completed Pilot Evidence | 一个约定 Pilot 完成到约定验收点；不等于生产上线承诺 | Demo / PR / Report | 客户工程团队执行、review、验收 | 达到 Pilot Scope Spec 的约定验收点 |
| M3-D2 | Review Pipeline v1 | Spec Review、Test Review、Code Review、Security Review、Architecture Review | Repo 配置 / Markdown | 提供 review owner 和分支规则 | Pipeline 可被执行或模拟执行 |
| M3-D3 | SDD/TDD SOP v1 | 客户后续如何按 SDD/TDD 流程进行 AI-assisted development | Markdown / Runbook | 客户确认内部流程 | SOP 可被工程团队复用 |
| M3-D4 | AI Coding Governance Framework v1 | AI 使用边界、数据策略、Prompt 策略、工具规则、审批、审计 | Markdown / PDF | 提供安全、合规、权限要求 | Governance v1 被客户核心 owner 审阅 |
| M3-D5 | Pilot Result Report | 完成内容、测试结果、问题、风险、经验 | PDF / Markdown | 提供测试、PR、review 记录 | 报告能支持下一阶段决策 |
| M3-D6 | Capability Transfer Report | 客户团队能自己做什么，还需要什么支持 | PDF / Markdown | 指定内部 owner | 明确可独立运营范围 |
| M3-D7 | Phase 2 Readiness Memo | 是否进入 Delivery System Design / Agent System Design | Markdown / PDF | 提供候选流程和风险偏好 | 明确建议继续、暂停或调整的依据 |

---

## 8. 客户方义务

客户方应：

1. 在本 SOW 签署后三（3）个工作日内指定执行发起人、日常负责人、技术 owner 和 Pilot owner。
2. 在收到请求后五（5）个工作日内提供对约定代码仓库、CI/CD、Issue tracker、文档、PR 记录和相关工作流材料的合理访问权限。
3. 根据已批准 Pilot 活动需要，提供指定 pilot repo、sandbox 系统或 staging 环境访问权限。
4. 安排管理层、Tech Lead、工程师参加 kickoff、访谈、培训、workshop、review session 和验收会议。
5. 对 Spec、Test Plan、Pilot Scope、Governance Framework 和关键交付物提供及时书面反馈。
6. 负责客户方内部审批、生产代码所有权、业务判断、发布决策和生产环境操作。
7. 负责第三方工具许可证、AI 工具订阅、AI 模型使用费、AI token / credit 消耗、基础设施费用、内部账号权限及安全审批。
8. 如 Pilot 或开发类工作需要使用 Claude、Codex 或类似 AI coding / agent 工具，客户方负责提供或承担相应账号、seat、API token、模型额度或使用配额。

如客户方未在约定时间内履行配合义务，顾问方有权顺延交付时间表，且不承担因此产生的延期责任。对商业条款的影响以双方另行确认的商业条款文件为准。

---

## 9. 范围外事项

本 SOW 不包含：

1. 人力派遣、全职工程师派驻、外包开发团队服务。
2. 客户方工程经理、CTO、产品负责人或安全负责人的替代职责。
3. 超出约定 Pilot 的软件开发服务、长期代码实现或生产维护。
4. 生产环境值班、7x24 支持、生产事故响应或 SLA。
5. 大规模微服务重构、数据库迁移、架构级改造、生产迁移或核心系统重写。
6. 新的大型 Agent workflow、复杂 connector、私有化平台开发或全企业 rollout。
7. 正式法律、税务、监管、渗透测试或安全审计意见。
8. 对商业成果、效率提升比例、成本降低比例、上线结果或人员变动的保证。
9. 第三方软件许可证、基础设施费用、云资源费用、AI 工具订阅费、AI 模型使用费、AI token / credit 消耗，或 Claude / Codex / 类似 AI 编码工具账号费用。
10. 向客户方子公司、关联公司或第三方提供服务，除非通过 SOW 或 Change Order 另行约定。

---

## 10. 变更单机制

以下事项需要通过 Change Order 或单独 SOW 处理：

- 新增团队或新增 repo；
- 新增 Pilot 或明显扩大 Pilot 范围；
- 明显加速交付节奏；
- 新增专家资源；
- 新增大型 Agent workflow 或复杂 connector；
- 微服务重构、数据库迁移、架构级改造、生产迁移；
- 生产事故响应或 SLA；
- 超出本 SOW 交付物范围的新增交付物。

口头请求、即时通讯消息或非正式会议讨论不构成范围变更。范围、时间、费用或责任边界的任何变更均须经双方书面确认。

---

## 11. 现场与差旅

现场参与须经双方排期确认。主要服务城市以外的差旅、住宿及合理自付费用不包含在基础项目费用内，经客户方事先批准后按实际成本报销或按双方另行确认的商业条款处理。

超出已确认排期的额外现场天数，须经双方另行书面确认。

---

## 12. 验收

客户方应在交付物提交后五（5）个工作日内完成审查，书面接受或提供具体、可操作的修改意见。

顾问方应处理合理修改意见并重新提交。每项交付物最多两（2）轮合理修改。额外修改、方向性重写或因客户方新增要求导致的返工，需通过 Change Order 或双方另行书面确认处理。

审查期内未回复视为接受。

---

## 13. 后续阶段

本 SOW 完成后，客户方可选择进入后续阶段：

| 后续阶段 | 说明 | 启动方式 |
|----------|------|----------|
| Phase 2：AI-Assisted Delivery System + Agent System Design | 将 Phase 1 的 Pilot 固化为可复制交付系统，并抽象 Agent System | 单独 SOW 或 Change Order |
| Phase 3：Agent OS Pilot for Software Engineering | 导入有限范围 Agent OS Pilot、workflow、connector、approval、audit | 单独 SOW 或 Change Order |
| Managed Agent OS Retainer | 对已部署工作流进行持续治理、审查、轻量维护和路线图更新 | 单独 SOW、续约或商业条款确认 |

后续阶段不自动启动。顾问方无义务在未签署后续 SOW 或 Change Order 前提供后续阶段服务。

---

## 14. 假设条件

1. 客户方使用 [GitHub / GitLab / Bitbucket] 或同等工具进行源代码管理。
2. 客户方拥有基础 CI/CD 流水线，即使当前成熟度较低。
3. Pilot 团队规模约为 [N] 名工程师。
4. 主要沟通语言为 [中文 / 英文 / 双语]。
5. 顾问方需要访问 sandbox 或 staging 环境；除非另行约定，不需要生产环境访问权限。
6. 客户方会在合理时间内提供内部审批、权限、会议参与和书面反馈。
7. Pilot 目标以学习、系统导入、流程闭环和交付证据为主，不以生产上线或商业 KPI 作为唯一验收条件。

---

## 15. 签字

双方授权代表同意本 SOW 的项目范围、交付物、商业条款、验收标准和责任边界。

| | |
|---|---|
| **顾问方 / Consultant** | **客户方 / Client** |
| 签字：_________________ | 签字：_________________ |
| 姓名：_________________ | 姓名：_________________ |
| 职务：_________________ | 职务：_________________ |
| 日期：_________________ | 日期：_________________ |
