# Operation Forge — 六系统客户说明

> 为什么企业在导入 AI 后仍然会停在 pilot 阶段，以及为什么需要一套系统化的解法。

---

## 核心判断

> **Operation Forge 帮助企业建立一套让 AI 可以可靠参与软件交付的研发系统。**

这不是"学会使用 AI 写代码"，而是重构研发团队的工作方式。

更上层的判断是：AI-native 公司不会只是在旧流程里多一个工具，
而是把关键工作流改造成 AI 可读、可执行、可反馈的 operating system。

研发交付是最适合先改造的切口，因为它有天然的 artifact：
spec、repo、test、review、CI、release 和 incident。

---

## 企业导入 AI，通常需要多久？

| 阶段 | 时间 | 目标 |
|------|------|------|
| 看清现状 | **2–4 周** | 确认切入点 |
| 跑通第一条闭环 | **前 90 天** | 建立 Governance Framework v1 |
| 形成组织能力 | **6–12 个月** | 可复制、可扩展 |

> **管理层判断：** 成功的 AI 导入，重点不在模型本身，而在人、流程、治理和验证机制是否同步升级。

---

## YC 公司 OS 视角下的补充

| 概念 | 对企业 AI 导入的含义 |
|------|----------------------|
| AI as Operating System | AI 不只是工具，而要进入关键工作流、决策和反馈链路 |
| Closed Loops Everywhere | 每个重要流程都要能观察目标、执行动作、发现偏差并迭代 |
| Make Company Queryable | 会议、决策、指标、工程状态和客户反馈都要留下 AI 可读 artifact |
| No Human Middleware | 减少只负责转发信息、同步状态和补 context 的组织层级 |
| Token-max, not Headcount-max | 管理层要看 token spend 换来了多少速度、质量和人力替代 |

Operation Forge 的切入方式是保守的：不一开始承诺"全公司自动化"，而是先在研发交付里跑通第一条可治理闭环，再复制到更多团队和流程。

---

## 为什么很多企业的 AI 导入停在 Pilot 阶段？

常见原因不是技术，而是组织设计不足：

**1. Pilot 跑通了，但没有制度化**
试点团队会用，其他团队不会；试点结束后，组织回到旧习惯。

**2. 没有治理，出了问题没人敢担责**
AI 生成代码引入缺陷、不该输入的数据被发送给外部模型、高风险模块被越权修改——边界不清晰，组织最终倾向于保守停用。

**3. 工具换了，但交付链没有重构**
如果 PRD、review、test、release 还是旧流程，AI 只能加速局部，不会真正改变整体交付效率。

---

## 我们的做法：交付系统导入

| 阶段 | 周期 | 重点 |
|------|------|------|
| **Phase 1** Training + SDD/TDD Pilot | **Month 1–3** | Month 1 高强度场景导入，跑通首个真实 pilot |
| **Phase 2** AI-Assisted Delivery System + Agent System Design | **Month 4–6** | 把 Pilot 实践沉淀为可复制交付系统，并设计 Agent System |
| **Phase 3** Agent OS Pilot Implementation | **Month 6–9** | 导入受控 Agent OS Pilot |
| **Optional Phase 4** Managed Agent OS Retainer | **Month 10–15** | 托管治理、轻量维护、路线图审查 |

---

## 为什么强调"六个系统"？

企业级 AI 导入不是一个工具项目，而是一套系统工程。

| 系统 | 解决的问题 |
|------|------------|
| **Harness** | AI 不知道边界在哪里 |
| **Context System** | AI 不理解架构和历史决策 |
| **Review Pipeline** | AI 写得快，审查跟不上 |
| **CI/CD Harness** | 流程不可预测，AI 无法稳定参与 |
| **Observability** | 问题发现慢、定位慢、归因难 |
| **Feature Flag** | 新功能上线后出问题，回滚代价过高 |

---

## 前 90 天后，企业通常处于什么状态？

- 一份可供管理层决策的诊断报告与阶段路线图
- 一个 pilot repo 内已落地的 1–2 套关键系统
- 一条真实跑通过的 AI-assisted 交付闭环
- Governance Framework v1
- 第一版 SOP、模板包与培训材料
- 第一批可复盘的量化数据

---

## 双方分工

| 我们负责 | 客户负责 |
|----------|----------|
| 判断先落哪 1–2 套系统 | 指定 sponsor 与 champion |
| 配置 pilot repo 的关键机制 | 提供系统访问与关键人员时间 |
| 设计 SOP / Governance / 模板 | 工程师执行新流程 |
| 带一次真实 pilot 跑通 | 提供反馈并推动内部 adoption |
| 月度 review 与改进建议 | 做内部决策与资源协调 |

---

> **我们承诺的是：交付物、控制框架、可运行 workflow 和可验证的治理机制。**
