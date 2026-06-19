# 收费体系 v7 — Delivery-System Deployment + Managed Retainer

> 版本：v7 | 2026-05-15
> 状态：当前主方案。对应 `contracts/sow-template.md` 与 `contracts/sow-template-zh.md`。
> 目标：不卖小时，不卖普通顾问 advisory；按阶段成果、真实 use case、Agent OS 导入和后续托管运营收费。

---

## 核心原则

这个服务不是“AI coding 培训”，也不是“每周一次顾问电话”。

收费逻辑是：

1. 前期高强度场景导入，在客户真实 repo、Issue、CI/CD、测试和 review 流程之上建立第一个 SDD/TDD Pilot。
2. 中期把实践系统化，形成 Review Pipeline、Governance、Agent System Design。
3. 后期导入受控的 Agent OS Pilot，让 workflow、connector、approval、audit 可运行。
4. 项目结束后进入轻量托管运营，而不是继续外包开发。
5. 微服务重构、数据库迁移、架构级改造永远单独评估、单独报价。

---

## 主项目：9 个月

Initial Program:

```
9 months x USD $15,000/month = USD $135,000
```

| 阶段 | 时间 | 费用 | 目标 |
|------|------|------|------|
| Phase 1 | Month 1-3 | $15,000/月 | Training + SDD/TDD Pilot；Month 1 高强度场景导入 |
| Phase 2 | Month 4-6 | $15,000/月 | AI-Assisted Delivery System + Agent System Design |
| Phase 3 | Month 6-9 | $15,000/月 | Agent OS Pilot 导入 |

### Phase 1：Training + SDD/TDD Pilot

Month 1 是高强度场景导入期，可最多每周 4 个工作日，远程或现场均可，具体以双方排期和客户准备情况为准。

包含：
- Kickoff、访谈、代码库理解
- 工程师培训和管理层对齐
- Pilot 选题和成功标准
- SDD/TDD 工作流搭建
- Prompt / Spec / SOP / Test / Review 模板
- Review Pipeline v1
- Governance Framework v1

保护边界：
- 高强度场景导入只针对 Month 1 的启动和建制需要
- 不构成全职驻场
- 不构成人力派遣
- 不包含大型开发或生产支持

### Phase 2：AI-Assisted Delivery System + Agent System Design

Month 4-6 从高强度场景导入转为结构化交付系统设计。

包含：
- Workshop、流程校准 session、review session
- 交付系统审查
- Governance Framework v2
- Agent workflow opportunity mapping
- Agent System Design
- Adoption Scorecard
- Improvement Backlog

### Phase 3：Agent OS Pilot Implementation

Month 6-9 进入 Agent OS Pilot 导入。

包含：
- Agent OS Pilot workspace
- 选定 use case 的 workflow
- Connector 范围定义和配置
- Approval gate
- Audit model
- Agent Behavior Review
- Agent OS Readiness Package
- Capability Transfer Report

---

## Optional Phase 4：Managed Agent OS Retainer

Retainer:

```
6 months x USD $10,000/month = USD $60,000
```

完整路线图：

```
Initial Program: 9 months x $15,000 = $135,000
Managed Retainer: 6 months x $10,000 = $60,000
Total 15-month roadmap value = $195,000
```

合同表达建议：

> The initial Program term is nine (9) months. Following completion of the initial Program, Client may enter into a six (6)-month Managed Agent OS Retainer at USD $10,000 per month, subject to written confirmation.

中文：

> 初始项目期限为九（9）个月。初始项目完成后，客户方可经书面确认进入六（6）个月 Managed Agent OS Retainer 阶段，费用为 USD $10,000/月。

### Retainer 包含

| 项目 | 内容 |
|------|------|
| Agent OS Health Review | 每月检查 Agent workflow、权限、审计日志、错误案例 |
| Governance Update | 根据实际使用情况更新权限、审批、数据边界 |
| Agent Behavior Review | 检查 Agent 输出质量、越权风险、错误模式 |
| Minor Workflow Adjustments | 对已有 Agent workflow 做小范围调整 |
| Prompt / Spec / SOP Update | 更新已有 Prompt、Spec、SOP、Review Checklist |
| Monthly Advisory | 与客户核心负责人讨论 adoption、风险、下阶段 |
| Improvement Backlog | 每月整理后续优化列表 |
| Quarterly Roadmap Review | 每季度调整 Agent OS 扩展路线 |

### Retainer 不包含

| 不包含事项 | 处理方式 |
|------------|----------|
| 新增大型 Agent workflow | Change Order |
| 新增复杂 connector | Change Order |
| 新增团队 / 新增 repo onboarding | Change Order |
| 微服务重构 | 单独项目报价 |
| 数据库迁移 | 单独项目报价 |
| 生产事故响应 / 7x24 | 不包含，或另签 SLA |
| 私有化部署 / 企业级 SLA | 单独报价 |
| 大规模平台功能开发 | 单独 SOW |

---

## 交付强度而不是服务容量

不要再写：

```
Weekly sync call
Monthly Governance Review
Ad-hoc advisory up to 8 hours
每月一个 P1 项目
额外 $300/hour
```

这会让客户按小时和会议次数来判断价值。

新版应写：

| 阶段 | 交付强度 |
|------|----------|
| Month 1 | 高强度场景导入，可最多每周 4 个工作日 |
| Month 2-3 | 结构化系统搭建，围绕 Pilot、SDD/TDD、Review Pipeline、Governance |
| Month 4-6 | AI-Assisted Delivery System + Agent System Design，以 workshop、review、design session 为主 |
| Month 6-9 | Agent OS Pilot 导入，以 workspace、connector、workflow、approval、audit 为主 |
| Month 10-15 Retainer | 轻量托管运营，以月度 review、治理更新、小幅调整为主 |

保护语：

> The engagement is not a staff augmentation arrangement. Consultant is not providing a full-time engineer, outsourced development team, or on-call production support unless separately agreed.

中文：

> 本服务不构成人力派遣或外包驻场开发安排。除非另有书面约定，顾问方不提供全职工程师、外包开发团队或生产环境值班支持。

---

## 现场与差旅

| 类型 | 处理 |
|------|------|
| 同城现场 | 可包含在月费中，需双方排期确认 |
| 跨城市 / 跨国差旅 | 另行报销 |
| 酒店 / 交通 / 餐费 | 客户预先批准后实报实销 |
| 临时追加现场天数 | 双方排期确认 |

合同表达：

> On-site participation is subject to mutually agreed scheduling. Travel, lodging, and reasonable out-of-pocket expenses outside the primary engagement city are not included in the Base Program Fee and shall be reimbursed at cost with prior Client approval.

---

## 微服务重构：单独评估、单独报价

微服务整合、数据库重组、架构级重构、生产迁移及大规模服务重设不包含在 $15K/月主项目或 $10K/月 Retainer 中。

SOW #001 只写排除和定价机制。

后续单独做：

```
SOW #002 — Microservice Refactoring Assessment
SOW #003 — Microservice Refactoring Implementation
```

### Microservice Refactoring Assessment

| 项目 | 内容 |
|------|------|
| Duration | 2-4 weeks |
| Fee | USD $10,000-$20,000 |
| Deliverables | Service Inventory、Dependency Map、Risk Classification、Refactoring Roadmap、Pricing Proposal |

可选抵扣：

> If Client proceeds to the refactoring implementation within 30 days, 50% of the assessment fee may be credited against the first implementation invoice.

### 重构项目分级

| 等级 | 范围 | 特征 | 时间 | 价格 |
|------|------|------|------|------|
| P2 — 小型多服务重构 | 2-5 个服务 | 无重大数据库变更；接口清楚；生产风险低 | 4-8 周 | USD $20,000-$40,000 |
| P3 — 中型微服务整合 / 重构 | 5-15 个服务 | 跨服务依赖、API 合约、测试策略、部署流程 | 8-16 周 | USD $45,000-$90,000 |
| P4 — 架构级重构 | 15+ 个服务 | 核心链路、数据库、权限、部署策略、生产迁移 | 3-6 个月以上 | USD $100,000-$250,000+ |

### 内部估价因素

```
Project Fee =
Base Complexity Fee
+ Service Count Fee
+ Integration Risk Fee
+ Data / Migration Risk Fee
+ Testing / CI/CD Fee
+ Specialist Resource Fee
```

| 项目 | 价格参考 |
|------|----------|
| Base Complexity Fee | $10K-$30K |
| 每个服务分析与改造 | $3K-$8K/service |
| 跨服务 integration risk | $5K-$20K |
| 数据库 / schema risk | $10K-$50K |
| 测试与 CI/CD 补强 | $5K-$25K |
| 生产迁移 / cutover planning | $10K-$40K |
| 专家资源 | $5K-$15K/人/月 |

---

## 对客户的简洁报价口径

```
SOW #001 — 9-Month SDD/TDD AI Engineering & Agent OS Adoption Program
USD $15,000/month
Month 1 high-intensity use-case deployment
Month 2-9 progressive delivery-system design + Agent OS pilot

Optional Phase 4 — 6-Month Managed Agent OS Retainer
USD $10,000/month

SOW #002 — Microservice Refactoring Assessment
USD $10,000-$20,000

SOW #003 — Microservice Refactoring Implementation
USD $20,000-$250,000+
```

客户听到的不是“买顾问小时”，而是：

```
前 9 个月建立一套可运行、可治理、可审计的 AI-native 研发作业系统。
第 1 个月高强度导入真实场景。
第 2-9 个月逐步平台化。
后 6 个月可选托管运营。
大型重构另行评估，避免互相锁死。
```
