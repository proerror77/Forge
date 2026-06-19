# 商业模式、防流失策略与 Palantir 参考分析

> 版本：v2 | 2026-04-20

---

## 一、核心问题：怎么防止客户学一个月就把你踢掉？

这是顾问业务最现实的问题。
Palantir 值得参考，但不能照搬。

### Palantir 给你的真正启发

Palantir 的强项不只是技术，而是把客户逐步带进一个越来越难退出的系统里：

1. 先用短周期场景导入证明价值
2. 再把成功经验制度化
3. 然后通过持续治理和扩展放大依赖

你没有 Ontology，也没有大规模 FDE 团队。
所以你不能靠平台锁定，只能靠下面三件事：

- 方法论和判断力
- 阶段化交付设计
- 持续治理与扩张支持

### YC AI-native 公司观点给你的补充

Palantir 参考解决的是商业进入方式：先用场景证明价值，再制度化，再扩张。

YC 这组 AI-native 公司观点解决的是目标形态：未来公司不只是"员工使用 AI 工具"，而是把目标、知识、执行和反馈变成 AI 可读、可执行、可迭代的 operating system。

对你的商业模式来说，这不是推翻交付结构，而是把上层叙事补完整：前 9 个月建立研发切口的 operating layer，后 6 个月用 Retainer 做托管治理和轻量持续改进。

| 原有口径 | 补强后口径 |
|----------|------------|
| AI-assisted 软件交付体系 | AI-native company OS 的研发切入点 |
| 先跑通一个 pilot | 先跑通一个 closed-loop workflow |
| Context System 理解 repo | Company Queryability 理解会议、决策、指标和交付状态 |
| Observability 看工程链路 | Dashboard 同时看速度、质量、风险和 token ROI |
| 防流失靠方法论和治理 | 防流失还靠持续维护客户的 AI-readable operating layer |

这会让销售对象更容易从 CTO 扩到技术型 CEO：你卖的不是"工程效率项目"，而是公司从人力中间件模式升级到 AI-native operating system 的第一阶段。

---

## 二、你该卖的，不是“Bootcamp”，而是交付系统导入

统一后的商业结构应该是：

```text
SOW #001：9-Month SDD/TDD AI Engineering & Agent OS Adoption Program
  $15,000/月，共 9 个月，主项目总额 $135,000

Phase 1：Month 1–3
  Training + SDD/TDD Pilot，第 1 个月高强度场景导入

Phase 2：Month 4–6
  AI-Assisted Delivery System + Agent System Design

Phase 3：Month 6–9
  Agent OS Pilot Implementation

Optional Phase 4：Month 10–15
  Managed Agent OS Retainer，$10,000/月，共 $60,000

Microservice Assessment / Implementation
  单独 SOW，$10K–$20K 评估，$20K–$250K+ 实施
```

这比旧的 `Package 1-4` 更好，原因有三个：

1. 更符合 Palantir-style forward deployment / use-case deployment：先高强度导入真实场景，再系统化、平台化、维护化
2. 避免客户按“每周一次电话、每月 8 小时咨询”来衡量价值
3. 更容易解释“为什么第一个月强场景导入，但不构成人力派遣或外包开发”

---

## 三、适合你的八层防流失设计

### 第 1 层：方法论锁定

客户真正买到的是：
- 针对他们组织定制的交付物
- 你基于经验做出的优先级判断
- 你对风险和边界的把握

客户拿不到的是：
- 你的底层方法论所有权
- 你的模板结构和治理设计逻辑
- 你持续更新这些东西的能力

这意味着你卖的不是“某份文档”，而是“让这些文档在企业里成立的判断系统”。

### 第 2 层：持续演进锁定

AI 工具和最佳实践变化太快，客户很难自己跟上。

所以续约基础不是“帮忙写代码”，而是：
- Optional Retainer 的 Agent OS Health Review 和治理更新
- policy / template / workflow 的持续更新
- 新模型和新工具的选择建议
- 小范围 workflow 调整和路线图审查

### 第 3 层：Phase-Based 合同结构

不要一次性交付所有东西。

正确做法：
- SOW #001 锁定 9 个月主项目，避免前三个月做完就被切断
- Retainer 写成 Optional Phase 4，由客户在主项目完成后书面确认
- 微服务重构和数据库迁移单独 Assessment + Implementation SOW
- 如果客户不进入 Retainer，他们拿到的是 Agent OS Pilot 和 capability transfer，不是长期托管运营

### 第 4 层：交付物“第一版”设计

这不是偷工减料，而是合理商业设计。

比如：
- Governance Framework 先交 v1，后面真实项目里继续迭代
- Adoption Scorecard 需要按月更新，天然绑定持续服务
- SOP 会随着场景变化和组织反馈不断修订

你交付的不是“一次性成品”，而是“第一版可运行系统 + 后续迭代机制”。

### 第 5 层：组织系统锁定

你虽然不是 FDE，也不是驻场劳务，但要让交付系统进入客户的真实管理节奏。

具体表现为：
- 参加月度治理 review
- 参与关键 sprint review / retro
- 成为客户 AI 决策的外部顾问
- 新团队启动时由你做 kickoff

### 第 6 层：扩张路径锁定

一个团队做完，不代表全公司做完。

扩张天然需要你，原因是：
- 每个团队成熟度不同
- 每个团队风险边界不同
- 复制如果没人看，很容易劣化

所以新团队扩张、重要 repo 覆盖、复杂场景升级，都应该进入新一轮 SOW 或 Change Order。

### 第 7 层：知识壁垒

你真正的壁垒不是“会不会用某个 AI 工具”，而是：

- 知道什么场景该先做，什么不该先做
- 知道什么时候该上治理，什么时候先跑 pilot
- 知道什么能自动化，什么必须留人审
- 知道怎么处理 AI 相关 incident
- 知道怎么在效率和风险之间取平衡

这些不是一个月能学走的。

### 第 8 层：Company OS 与 Token ROI 锁定

一旦客户开始把会议、决策、spec、PR、测试、发布、指标和 incident 都变成 AI 可读 artifact，你的服务就不再只是"给工程团队上工具"。

你开始维护的是客户的 AI-readable operating layer：

- 哪些信息应该结构化
- 哪些流程应该闭环化
- 哪些人工 handoff 可以被 agent 替代
- 哪些 dashboard 能让管理层判断投入是否有效
- token spend 是否真的换来了更快反馈、更少等待和更低返工

这层锁定比单个模板更强，因为客户后续要持续面对模型升级、工具替换、权限边界变化和组织扩张。Optional Retainer 可以把这部分包装成月度 `Agent OS Health Review + Closed-loop Governance Review`。

---

## 四、定价策略：按阶段推进，不卖人天

### 核心原则

不卖“顾问工时”，卖阶段成果和控制机制。

| Phase | 内容 | 建议定价 (USD) | 周期 | 商业意义 |
|-------|------|---------------|------|----------|
| Phase 1 | Training + SDD/TDD Pilot，Month 1 高强度场景导入 | $15K/月 | Month 1-3 | 建立第一条真实闭环 |
| Phase 2 | AI-Assisted Delivery System + Agent System Design | $15K/月 | Month 4-6 | 证明可复制并形成系统设计 |
| Phase 3 | Agent OS Pilot Implementation | $15K/月 | Month 6-9 | 把 workflow、approval、audit 平台化 |
| Optional Phase 4 | Managed Agent OS Retainer | $10K/月 | Month 10-15 | recurring revenue，轻量托管运营 |
| Microservice Assessment | 重构前评估 | $10K-$20K | 2-4 周 | 不把高风险项目混入主项目 |
| Microservice Implementation | 微服务/数据库/架构级改造 | $20K-$250K+ | 按项目 | 提高客单价，风险单独定价 |

### 我建议的主模型

**主模型：9 个月 Initial Program + 6 个月 Optional Retainer**

原因：

1. Month 1 的高强度场景导入最容易建立信任和真实场景理解
2. 9 个月主项目避免客户把你当作一次性培训或短期顾问
3. Retainer 才是长期收入基础，但必须限定为托管治理和轻量优化
4. 这条路径最接近 Palantir 的“先跑通第一个场景，再扩张”，但不把你锁成人力派遣

### 备用模型

当前正式定价口径见 [pricing-v6.md](/Users/proerror/Documents/Forge/pricing-v6.md:1)。

---

## 五、关键风险与机会

### 维度 1：市场定位

**机会：**
企业 AI coding 治理是一个真实、正在放大的需求。

**风险：**
大型咨询公司也在做类似叙事。

**建议：**
你要定位成 `hands-on engineering advisor`，不是传统管理咨询。
你的优势是能把规则、repo 配置、review gate 和 workflow 真正落下去。

### 维度 2：交付能力

**机会：**
你一个人可以交付 Phase 1-2 的大部分内容。

**风险：**
Phase 3、Retainer 中的复杂 connector，以及大型重构项目会更深地碰到客户的 CI/CD、infra 和组织协作，可能需要 specialist。

**建议：**
第一个客户可以卖完整 9 个月主项目，但要严格保留边界：Month 1 高强度场景导入不等于全职驻场；大型重构单独 Assessment + SOW。

### 维度 3：客户类型

**最适合：**
- 50–500 人的软件公司
- 已有成熟 code review 和 CI/CD
- 管理层已经意识到 AI 治理问题
- 有预算，不是“先试试看”
- 创始人或 CTO 愿意亲自使用 coding agent，不把 AI 转型完全外包给下属
- 组织里已经出现大量人力中间件：反复同步状态、整理信息、转发 context、等待审批

**不适合：**
- 10 人以下的小团队
- 1000+ 人、天然找 Big 4 的大企业
- 基础工程流程极弱的团队

### 维度 4：合同风险

**最大风险：**
客户把 Month 1 高强度场景导入理解成“买了一个全职顾问/工程经理”，或者前三个月 Pilot 跑通后要求你继续无边界支持。

**对策：**
1. 合同明确 Month 1 可高强度场景导入，但不构成 staff augmentation、full-time engineer、outsourced development team 或 production support
2. 基础项目费用绑定阶段交付物和成果，不绑定固定小时或会议次数
3. Retainer 只做托管治理、轻量维护和小范围优化，不继续承担大型开发
4. 微服务重构、数据库迁移、架构级改造通过 Assessment + Implementation SOW 单独定价

### 维度 5：IP 保护现实

现实是：没有任何条款能 100% 防客户学习你的方法。

真正保护你的，是：
- 你的判断力
- 你的持续更新
- 你的客户案例积累
- 客户内部普遍没人愿意长期做“治理设计”这件事

### 维度 6：第一个客户怎么拿

建议路径：

1. 找一个愿意做 9 个月标杆项目的客户，Month 1 可高强度场景导入换取真实案例
2. 把 Phase 1 的 Pilot 结果写成脱敏案例
3. 在 LinkedIn / 技术社区持续输出你的治理观点
4. 找一个愿意做标杆客户的公司
5. 用第一个客户成果拿第二个客户

---

## 六、下一步行动清单

1. 立即用 `/office-hours` 或你自己的框架再挑战一次客户画像
2. 把 SOW #001 的 9 个月主项目和 Optional Retainer 用客户语言再收一遍
3. 让香港律师按现有 SOW / MSA 架构审条款
4. 尽快完成第一个 Month 1 高强度场景导入 + Phase 1 Pilot，即使是标杆价
5. 每次客户对话后，回写这些文档，不让口径再次分裂
6. 把 `Company Queryability`、`Closed-loop Workflow`、`Token ROI` 加入 Phase 1 诊断和 Pilot 成效报告

Sources:
- [Palantir AIP & Foundry Negotiation Analysis](https://redresscompliance.com/palantir-aip-foundry-negotiation.html)
- [Palantir's Bootcamp GTM Strategy](https://www.gtmfoundry.vc/p/palantirs-bootcamp-gtm-strategy)
- [The Palantir Model - Compounding Machine](https://oliverlow.substack.com/p/the-palantir-model)
- [Palantir Bootcamp Flywheel 2026](https://www.ainvest.com/news/palantir-bootcamp-driven-flywheel-ai-operating-system-dominance-2026-2601/)
