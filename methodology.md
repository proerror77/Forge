# Operation Forge Methodology v3 — AI-Native 研发导入与交付体系构建

> 版本：v3 | 2026-04-18
> 核心转变：从"顾问教学"转为"帮客户建立 AI-native 研发作业系统"

---

## 一句话定位

你不是在卖"我来教你们用 AI 写程式"。
你是在卖"我帮你们建立一套企业级 AI-native 研发管理系统，
让团队可以稳定、安全、可度量地使用 AI 交付软件"。

更底层的判断是：

> AI Ready = 企业的工作流程可被描述，数据可被检索，权限可被控制，结果可被评估，风险可被治理。

企业能不能导入 AI，不取决于它有没有买模型、有没有知识库、有没有上 Copilot，
而取决于它的组织、流程、数据、权限和评估机制，是否已经能被 AI 接管一部分。

---

## 服务本质：参考 Palantir 的五层模型

Palantir 不是卖咨询建议，而是卖"客户在你的方法和系统里
持续运转起来"的能力。它的公开模式有五层：

1. 先有平台骨架（Foundry/AIP/Ontology），不是纯咨询
2. 先做 use case（Palantir 用 Bootcamp 跑通首个场景），不是先做大蓝图
3. 伴飞型服务（professional services 贯穿合同期按需提供）
4. 软件和服务商业上捆绑（高度相互依赖）
5. 追求 follow-on expansion（先进一个部门，再扩到全公司）

翻译成你的服务：

```
Palantir 的做法              →  你的对应
─────────────────────────────────────────────
平台骨架 (Foundry/Ontology)  →  研发作业系统（流程+制度+模板+门禁）
Bootcamp 式首个场景导入       →  Month 1 高强度场景导入 + SDD/TDD Pilot
伴飞型 professional services →  Retainer 治理、轻量维护与路线图审查
软件+服务捆绑               →  方法论+落地+持续支持 一体交付
Follow-on expansion          →  从1个团队扩到多个团队/多个场景
```

你没有 Palantir 的平台，但你有方法论+制度+模板+流程设计。
这就是你的"operating system"——不是软件平台，
而是一套让 AI coding 在企业里稳定运转的作业体系。

---

## YC 公司 OS 视角：补上目标形态

Palantir 参考回答的是"怎么卖、怎么导入、怎么扩张"。
YC 这组 AI-native 公司观点补上的，是"未来公司应该长成什么样"：

```text
人驱动 + AI 辅助
      ↓
AI 可读 + AI 可执行 + AI 可反馈，人类负责意图、判断、边界和责任
```

对 Operation Forge 来说，正确解释不是"我们要一开始改造客户全公司"。
更稳的说法是：

> 以研发交付为第一切口，帮客户建立可治理、可查询、可闭环的 AI-native operating system。

这个 operating system 有四个上层特征：

1. **Company Queryability**：会议、决策、spec、PR、测试、发布、指标都留下 AI 可读 artifact。
2. **Closed Loops Everywhere**：关键流程不是"执行完就结束"，而是目标、执行、观测、复盘、再迭代。
3. **No Human Middleware**：减少只负责转发信息、确认状态、等待批示的人力中间层。
4. **Token ROI Governance**：不只看 headcount，也看 token spend 替代了多少等待、返工和协调成本。

因此，Operation Forge 的长期叙事可以从"AI-assisted 软件交付体系"升级为
"AI-native 公司操作系统的研发切入点"。但 Phase 1 的交付边界仍然保守：
先在一个团队、一个 repo、一条真实工作流里证明闭环成立。

---

## AI Readiness 判断框架

企业导入 AI 的顺序不是先把全公司的数据中台一次性建完，
再开始做 AI。正确切入是先选 1-3 个高价值流程，
把这些流程所需的数据、SOP、权限、评价标准先结构化，
然后逐步扩张成企业级 Agent OS。

判断企业是否适合导入数位员工，要看 8 个维度：

| 维度 | 分数 | 判断重点 |
| --- | ---: | --- |
| 战略清晰度 | 15 | 是否有明确 AI 场景、ROI、优先级和负责人 |
| 流程标准化 | 15 | 是否有 SOP、流程图、异常处理和审批机制 |
| 数据可用性 | 20 | 数据是否集中、结构化、可检索、可追溯 |
| 权限与安全 | 15 | 是否有数据分级、访问控制、审计和脱敏 |
| 系统连接能力 | 10 | CRM、ERP、邮件、工单、财务等是否可 API 化 |
| 组织接受度 | 10 | 管理层是否支持，中层是否配合，员工是否愿意使用 |
| AI 治理能力 | 10 | 是否有 AI 使用规范、风险分级和人工复核 |
| 评估与迭代能力 | 5 | 是否能衡量 AI 产出质量并持续改进 |

分数解释：

| 分数 | 成熟度判断 | 建议切入 |
| ---: | --- | --- |
| 0-30 | 不适合直接导入数位员工 | 做培训、AI 使用规范、个人效率工具 |
| 31-50 | 可以做部门级 AI 助手 | 客服知识库、销售话术助手、合同摘要、会议纪要 |
| 51-70 | 可以做流程型 Agent | 自动报价、工单处理、客户资料整理、报表生成 |
| 71-85 | 可以做跨部门数位员工 | 销售 Agent 联动 CRM、财务、法务、交付系统 |
| 86+ | 可以建设企业级 Agent OS | 多 Agent 协同、权限治理、流程编排、持续评估、自动执行闭环 |

这个评分的核心不是给客户贴标签，而是决定应该卖什么：

- 如果客户答不上流程、数据、权限和评估问题，不要直接卖"数位员工"。
- 先卖 AI Readiness Assessment，帮助客户把管理系统和数据系统整理到可接入 AI 的状态。
- 一旦 1-3 个流程具备可描述、可检索、可控制、可评估的条件，再进入 Digital Employee Pilot。

数位员工真正需要的不是单纯知识库，而是五层企业可操作系统：

| 层级 | 作用 |
| --- | --- |
| 知识层 | 知道公司有什么资料：制度、合同、产品、客户、历史项目、FAQ |
| 语义层 | 理解资料之间的业务关系：客户、产品、合同、审批、交付流程 |
| 工具层 | 能调用 CRM、ERP、飞书、企微、邮件、工单、财务等系统 |
| 权限层 | 知道自己能看什么、写什么、执行什么、何时必须人工审批 |
| 评估层 | 通过日志、审计、人工复核、错误率、召回率和满意度被检查 |

核心判断公式：

```text
AI 导入成功率 = 场景清晰度 × 数据可用性 × 流程标准化 × 权限治理 × 组织执行力
```

任何一项接近 0，整体结果都会接近 0。

---

## 六大原则（核心不变，新增 YC 补强）

1. **先做 use case，不先做大蓝图**
   不讲三年战略，先用 2 周把一个真实场景跑通。

2. **Harness Engineering — 建系统，不是写 Prompt**
   工程团队的核心工作从写代码变成设计让 agent 可靠工作的环境。

3. **同一条流水线处理所有变更**
   新功能和 bug fix 走同一条 pipeline，一套标准，一套 gate。

4. **分层采用，不跳级**
   Tier 1（个人助手）→ Tier 2（受控 agent）→ Tier 3（团队 workflow）→ Tier 4（受治理自动化）

5. **治理先行，不是事后补**
   权限、数据边界、人审节点、审计留痕从 Tier 1 就开始建。

6. **人升到更高抽象层**
   Architect 设计系统和规则，Operator 验证和审批。

### YC 补强原则

1. **让公司对 AI 可读**
   不让关键知识只存在会议、聊天记录和个人脑子里；每个关键决定都要有 artifact。

2. **先闭环，再扩张**
   单点提效不算转型。只有从目标到执行、验证、复盘、下一轮改进都能跑通，才叫系统能力。

3. **用 Token ROI 解释投入**
   高 API 账单本身不是问题；问题是 token 是否换来了更快反馈、更少人力中间件和更低返工。

---

## 服务结构（交付系统导入）

不卖“一次性培训”，也不卖“无限责任月费”。
卖的是一个前期高强度场景导入、中期系统化、后期平台化与托管运营的导入路径。

```
Phase 1                 Phase 2                    Phase 3                    Optional Phase 4
Training + SDD/TDD      Delivery System +          Agent OS Pilot             Managed Agent OS
Pilot                   Agent System Design        Implementation             Retainer
──────────────────      ───────────────────        ───────────────────        ───────────────────
Month 1-3               Month 4-6                  Month 6-9                  Month 10-15
$15K/月                 $15K/月                    $15K/月                    $10K/月
Month 1 高强度场景导入  交付系统设计               平台化 Pilot               托管治理与轻量维护
──────────────────      ───────────────────        ───────────────────        ───────────────────
培训 + 真实 Pilot        真实项目审查               workflow / connector       health review
SDD/TDD 工作流           Agent System Design        approval / audit           minor adjustments
Review Pipeline v1       Governance v2              readiness package          roadmap review
```

成交逻辑：
```
Month 1 use-case deployment → SDD/TDD Pilot → Delivery System Design → Agent OS Pilot → Managed Retainer
真实场景进入             跑通第一条闭环     设计可复制系统        平台化控制层       做 recurring
```

---

## 每个阶段的具体内容

### Phase 1：Training + SDD/TDD Pilot（Month 1-3）

像 Palantir 的首个 use case deployment，但更强调把 pilot 变成可治理的系统，而不是只做一次展示。Month 1 可最多每周 4 个工作日远程或现场协作，用于快速导入客户真实场景。

你做什么：
- 判断企业 AI Readiness：战略、流程、数据、权限、系统连接、组织接受度、治理和评估能力
- 看客户现在怎么写 PRD、拆 task、写 code、做 review、做 test、做 deployment
- 看他们用哪些 AI 工具、怎么用、有没有出过事
- 看权限、风险、合规、知识库、工程文化
- 看代码库结构、CI/CD、文档、测试覆盖
- 看公司是否对 AI 可读：会议、决策、spec、指标、incident、客户反馈是否有可检索 artifact
- 看哪些流程依赖人力中间件：谁在转发信息、催状态、补 context、人工整理报告
- 选 1 个团队、1–2 个 pilot repo、1 条真实工作流
- 优先落地 1–2 套关键系统，而不是一口气交完六个系统
- 跑通完整链路：issue / spec → implementation → review → test → merge
- 把 pilot 设计成闭环：Learn 必须回写到下一轮 spec、模板、治理规则和 dashboard
- 建 AI 使用边界和人机分工规则
- 建 prompt / spec / test 模板
- 做一次真实迭代并量化结果

你交什么：
- D1.1 《Current-State Engineering Diagnostic》
- D1.2 《Pilot Scope and Success Criteria》
- D1.3 《SDD/TDD Workflow Pack》
- D1.4 《Prompt / Spec / SOP Template Pack》
- D1.5 《Review Pipeline v1》
- D1.6 《Governance Framework v1》
- D1.7 《Pilot Results Report》

关键设计：
- 客户工程师动手做，你在旁边指导和 review
- 前 90 天的目标是跑通第一条闭环，并建立 Governance v1
- Month 1 高强度场景导入不等于 staff augmentation、全职工程师或外包开发

### Phase 2：AI-Assisted Delivery System + Agent System Design（Month 4-6）

把 pilot 变成可复制的真实交付能力。

你做什么：
- 用真实工作流验证系统设计
- 根据真实项目迭代治理框架和作业规范
- 把 pilot 经验沉淀成可复制 SOP
- 建立 project review、governance update 和 adoption scorecard
- 设计 Agent System：workspace、工具、权限、审批、审计、评估
- 训练 Builder-Operator / DRI 工作方式：每个项目有明确结果负责人，会议产出 prototype、spec 或测试证据

你交什么：
- D2.1 《真实项目执行报告》
- D2.2 《Governance Framework v2》
- D2.3 《Agent System Design》
- D2.4 《Adoption Scorecard》
- D2.5 《Improvement Backlog》

关键设计：
- 不再只是“跑通一次”，而是证明这套做法能跟真实项目一起工作
- pilot repo 之外的扩展逐步推进，不承诺一次性全量覆盖
- 目标是建立组织能力，不是制造对顾问的操作依赖

### Phase 3：Agent OS Pilot Implementation（Month 6-9）

把 Phase 1-2 的工作流、治理和 review model 操作化为受控 Agent OS Pilot。

你做什么：
- Agent OS Pilot workspace 设计
- 为选定低至中风险 use case 实施 workflow
- 定义和配置 approved connector
- 实施 approval gate、audit model 和 review checklist
- 做 Agent Behavior Review：输出质量、越权风险、错误模式
- 完成 Agent OS Readiness Package

你交什么：
- D3.1 《Agent OS Pilot Workflow》
- D3.2 《Approval and Audit Model》
- D3.3 《Agent Behavior Review》
- D3.4 《Agent OS Readiness Package》
- D3.5 《Capability Transfer Report》

关键设计：
- 只在受控 use case 中导入，不承诺全企业 rollout
- connector、审批、审计必须先于自动化扩张
- 生产事故响应、微服务重构、数据库迁移不包含在主项目内

### Optional Phase 4：Managed Agent OS Retainer（Month 10-15）

这是托管运营与轻量持续改进，不是继续帮客户开发。

包含：
- Agent OS Health Review
- Governance Update
- Agent Behavior Review
- Minor Workflow Adjustments
- Prompt / Spec / SOP / Review Checklist 更新
- Monthly Advisory
- Improvement Backlog
- Quarterly Roadmap Review

不包含：
- 新增大型 Agent workflow
- 新增复杂 connector
- 新增团队或新 repo onboarding
- 微服务重构、数据库迁移、架构级改造
- 生产事故响应或 7x24
- 私有化部署、企业级 SLA、大规模平台功能开发

---

## 商业保护设计

### 费用结构

```
费用类型                   何时收             说明
──────────────────────────────────────────────────────
(a) Initial Program Fee   按月预付           9 个月，$15K/月
(b) Optional Retainer     按月预付           6 个月，$10K/月，书面确认
(c) Assessment Fee        单独 SOW           Microservice Assessment，$10K–$20K
(d) Implementation Fee    单独 SOW / CO      Microservice / architecture work，$20K–$250K+
(e) Expense Reimbursement 事先批准           差旅、住宿、合理自付费用
```

### 提前终止规则

- 任一方提前 30 天书面通知
- 已发生费用不退
- 已完成里程碑全额支付
- 进行中阶段按比例结算
- 已开始执行的阶段费用不退；大型项目按单独 SOW / Change Order 约定结算

### Background IP 保护

你的方法论、模板逻辑、框架、agent orchestration 思路、
prompt library 架构、管理模型 = Consultant Background IP

客户只能内部使用，不得：
- 转售或提供给第三方
- 据此培训其他顾问来替代你
- 公开发布或分享

### 不承诺结果

不写"保证提升 50% 效率"。
写"提供 framework、training、governance、templates、
review mechanism、adoption support。实际成效受客户团队
执行、管理配合、工具基础、工程成熟度等因素影响。"

---

## IP 声明

Operation Forge Methodology 的六大原则、Tier 模型、交付系统导入结构、
评估框架、治理模板、培训体系和交付流程，
均为 Consultant 的 Background IP。
客户获得的是基于此方法论定制的交付物的内部使用权，
不是方法论本身的所有权。
