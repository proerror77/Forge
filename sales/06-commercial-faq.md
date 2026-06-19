# Operation Forge — 商业 FAQ

> 售前阶段高频问题解答。

---

## Q1. 你们会替客户团队编写业务代码吗？

**不会。**

我们负责设计系统、配置 pilot、建立治理与 review 机制，并在关键节点提供指导与把关。客户工程师负责执行。

---

## Q2. 为什么第一个月需要高强度场景导入？

因为 AI-native 研发系统不能靠几次会议建立。第一个月要在客户真实环境中快速完成：

- 代码库、Issue、CI/CD、测试、review flow 理解
- 工程师培训和管理层对齐
- Pilot 选题与成功标准
- SDD/TDD 工作流和 Review Pipeline 搭建

第一个月可最多每周 4 个工作日远程或现场协作，用于场景导入和系统搭建，但这不构成人力派遣、全职工程师派驻或外包开发。

---

## Q3. 前三个月会把六个系统全部建完吗？

**不会。**

Phase 1 的真实目标是：跑通 1 个真实 SDD/TDD Pilot、建立 Review Pipeline v1、形成 Governance Framework v1，并让客户团队具备第一轮独立维护基础能力。

---

## Q4. 为什么主项目设计为 9 个月？

少于 3 个月，通常只能完成启动、培训和局部 Pilot，来不及沉淀成制度化做法。

一个 9 个月周期对应三件事：

- Month 1–3：Training + SDD/TDD Pilot
- Month 4–6：AI-Assisted Delivery System + Agent System Design
- Month 6–9：Agent OS Pilot Implementation

---

## Q5. 9 个月后为什么还有 Retainer？

Retainer 不是继续外包开发，而是托管运营与轻量持续改进。

包含：Agent OS Health Review、Governance Update、Agent Behavior Review、小范围 workflow 调整、Prompt / Spec / SOP 更新、Monthly Advisory、Improvement Backlog、Quarterly Roadmap Review。

不包含：新增大型 Agent workflow、复杂 connector、新团队 onboarding、大规模重构、生产事故响应、企业级 SLA 或自定义平台开发。

---

## Q6. Phase 1 完成后，客户能否自行复制到其他 repo？

可以，但建议先在 Phase 2 中结合真实项目把方法沉淀成可复制模式，再在 Phase 3 中用 Agent OS Pilot 固化 workflow、approval 和 audit。

---

## Q7. 为什么还需要 Phase 2 / Phase 3？

Pilot 跑通不等于组织能力已经形成。Phase 2 / 3 的价值：

- 用真实工作流验证方法不是一次性演示
- 根据实际反馈修正治理框架
- 建立 Adoption Scorecard 与 Agent System Design
- 把 workflow、connector、approval、audit 做成受控 Agent OS Pilot

---

## Q8. 什么情况下需要 Change Order 或单独 SOW？

- 扩展到新的团队或大量新 repo
- 微服务合并、数据库重构、架构级改造
- 引入 specialist 资源
- 明显超出基础节奏的时间压缩或交付加速
- 新增复杂 connector 或大型 Agent workflow

---

## Q9. 你们与大型咨询公司（McKinsey / Deloitte）有什么不同？

最大的区别：**我们不仅交建议，还会在 pilot repo 内留下可运行的配置与流程。**

客户拿到的不只是报告，还包括：repo 内实际配置、SOP 与模板包、review / gate 机制、Governance Framework v1。

---

## Q10. 为什么费用不是"全包月费"或小时包？

因为这不是普通 advisory，也不是卖顾问小时。基础费用绑定阶段交付物和项目成果，而不是固定会议次数或每月小时额度：

- **Initial Program**：9 个月 × $15,000/月 = $135,000
- **Optional Managed Agent OS Retainer**：6 个月 × $10,000/月 = $60,000
- **Microservice Assessment**：$10,000–$20,000，单独 SOW
- **Microservice Implementation**：$20,000–$250,000+，单独 SOW

这样既能支持第一个月高强度场景导入，也能避免把高复杂度项目、外包开发或生产支持混入基础服务中。
