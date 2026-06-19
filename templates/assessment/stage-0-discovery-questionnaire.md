# Stage 0 Discovery Sprint — 诊断问卷

> 用途：Stage 0 访谈、资料收集和现况诊断。
> 输出：现况诊断报告、AI Readiness Scorecard、架构差距分析、Stage 1 路线图、首个 Pilot 建议、Company Queryability / 闭环机会清单。

---

## 使用方式

每个问题都应尽量收集证据，而不是只记录主观回答。

评分建议：

| 分数 | 含义 |
|------|------|
| 0 | 没有机制，主要依赖个人经验 |
| 1 | 有局部实践，但不稳定、不可复制 |
| 2 | 有明确流程，但自动化、审计或指标不足 |
| 3 | 有稳定流程、可审计记录和持续改进机制 |

---

## AI Readiness 总分

定义：

> AI Ready = 企业的工作流程可被描述，数据可被检索，权限可被控制，结果可被评估，风险可被治理。

| 模块 | 分数 | 评估内容 | 得分 |
|------|-----:|----------|------|
| 战略清晰度 | 15 | 是否有明确 AI 场景、ROI、优先级、负责人 |  |
| 流程标准化 | 15 | 是否有 SOP、流程图、异常处理、审批机制 |  |
| 数据可用性 | 20 | 数据是否集中、结构化、可检索、可追溯 |  |
| 权限与安全 | 15 | 是否有数据分级、访问控制、审计、脱敏 |  |
| 系统连接能力 | 10 | CRM / ERP / 邮件 / 工单 / 财务等是否可 API 化 |  |
| 组织接受度 | 10 | 管理层是否支持，中层是否配合，员工是否愿意使用 |  |
| AI 治理能力 | 10 | 是否有 AI 使用规范、风险分级、人工复核 |  |
| 评估与迭代能力 | 5 | 是否能衡量 AI 产出质量并持续改进 |  |
| **总分** | **100** |  |  |

分数解释：

| 分数 | 成熟度判断 | 建议切入 |
|------|------------|----------|
| 0-30 | 不适合直接导入数位员工 | 培训、AI 使用规范、个人效率工具 |
| 31-50 | 可以做部门级 AI 助手 | 客服知识库、销售话术助手、合同摘要、会议纪要 |
| 51-70 | 可以做流程型 Agent | 自动报价、工单处理、客户资料整理、报表生成 |
| 71-85 | 可以做跨部门数位员工 | 销售 Agent 联动 CRM、财务、法务、交付系统 |
| 86+ | 可以建设企业级 Agent OS | 多 Agent 协同、权限治理、流程编排、持续评估、自动执行闭环 |

---

## 1. 战略清晰度

目标：判断 AI 是为了降本、增效、控风险，还是创造新收入。

| 问题 | 证据 | 分数 |
|------|------|------|
| 哪些岗位或流程最耗人？ | 组织图、工时统计、流程访谈 |  |
| 哪些工作重复性高、规则明确、数据依赖强？ | SOP、工单样本、数据字段 |  |
| 哪些场景只能辅助决策，哪些可以自动执行？ | 风险分级、审批规则 |  |
| 成功指标是什么？ | 人力节省、错误率、响应速度、转化率、交付周期 |  |
| 是否有明确 sponsor、DRI 和预算边界？ | 管理层访谈、项目授权 |  |

---

## 2. 研发流程现况

| 问题 | 证据 | 分数 |
|------|------|------|
| 需求从提出到上线通常经过哪些步骤？ | PRD、issue、看板、release note |  |
| 每个需求是否有明确 owner、边界和验收标准？ | spec、ticket、acceptance criteria |  |
| Code review 是否有固定标准和 owner？ | PR 模板、CODEOWNERS、review policy |  |
| 测试与发布是否可以追踪到具体需求？ | CI 记录、test report、release record |  |
| 线上问题是否能回溯到需求、PR、测试和发布？ | incident report、rollback record |  |

---

## 3. AI 使用现况

| 问题 | 证据 | 分数 |
|------|------|------|
| 当前使用哪些 AI coding 工具？ | 工具清单、账号权限、团队使用说明 |  |
| AI 主要用于哪些任务？ | PR、commit、prompt、任务样本 |  |
| 是否定义了 AI 可以读写哪些 repo / 文件 / 数据？ | access policy、repo 权限、secrets policy |  |
| 是否记录 AI 指令、输出和人工批准？ | agent logs、PR 描述、approval record |  |
| 是否发生过 AI 相关质量、安全或泄密事件？ | incident、postmortem、security ticket |  |

---

## 4. 数据可用性

目标：判断企业不是"有没有数据"，而是 AI 能不能安全、准确、可控地使用数据。

| 维度 | 关键问题 | 不成熟状态 | AI Ready 状态 | 分数 |
|------|----------|------------|---------------|------|
| 数据位置 | 数据在哪里？ | 散在 Excel、微信、个人电脑、ERP、邮件 | 有数据地图 / 数据目录 |  |
| 数据归属 | 谁负责？ | 没人负责，出错互相推 | 每类数据有 owner |  |
| 数据结构 | AI 看得懂吗？ | 文件名混乱、字段不统一、口径不一致 | 有标准字段、标签、元数据 |  |
| 数据权限 | 谁能看？ | 靠人工转发、权限混乱 | RBAC / ABAC / 分级授权 |  |
| 数据质量 | 准不准？ | 重复、过期、冲突 | 有质量检测和更新机制 |  |
| 数据语义 | 知道含义吗？ | 只存文件，不懂业务关系 | 有业务 ontology / 知识图谱 / 数据字典 |  |

---

## 5. Company Queryability

目标：判断公司是否对 AI 可读。

| 问题 | 证据 | 分数 |
|------|------|------|
| 会议是否自动记录，并沉淀为决策 artifact？ | meeting notes、decision log |  |
| 关键决策是否能被搜索到，并连接到后续执行？ | ADR、PRD、issue link |  |
| 客户反馈、销售反馈、产品决策是否有结构化记录？ | CRM、support ticket、product backlog |  |
| 工程状态是否能通过 dashboard 查询，而不是靠人同步？ | dashboard、CI、GitHub/Jira metrics |  |
| 新加入的人或 agent 是否能在 1 小时内理解项目边界？ | onboarding doc、context file、architecture map |  |

---

## 6. Closed-loop Readiness

目标：判断关键流程是否能形成目标、执行、观测、复盘、迭代闭环。

| 问题 | 证据 | 分数 |
|------|------|------|
| 每个需求是否定义成功指标？ | KPI、acceptance criteria、eval cases |  |
| 上线后是否有观测指标和反馈入口？ | logs、analytics、support feedback |  |
| 复盘结果是否会回写到 spec、SOP 或模板？ | changelog、SOP update、retro notes |  |
| 失败案例是否能转化为新的 gate 或测试？ | regression test、policy update |  |
| 是否存在从 Learn 回到下一轮 Intent / Spec 的机制？ | roadmap update、backlog link |  |

---

## 7. Human Middleware Map

目标：找出只负责转发信息、同步状态、补 context、催审批的人力中间件。

| 问题 | 证据 | 分数 |
|------|------|------|
| 哪些状态更新必须靠人手动整理？ | 周报、日报、项目状态表 |  |
| 哪些审批等待时间最长？ | approval timestamp、PR wait time |  |
| 哪些人经常被要求“解释背景”？ | Slack/飞书记录、会议纪要 |  |
| 哪些报告可以由 agent 自动生成初稿？ | weekly report、release report、incident summary |  |
| 哪些 handoff 可以改成 dashboard、artifact 或自动通知？ | workflow map、notification rule |  |

---

## 8. 权限、安全与 AI 治理

目标：判断数位员工可以建议、草拟、提交审批，还是可以直接执行。

| 问题 | 证据 | 分数 |
|------|------|------|
| 是否有数据分级和访问控制？ | RBAC / ABAC、权限表、审计记录 |  |
| Agent 可以读取哪些系统和数据？ | access policy、connector config |  |
| Agent 可以写入、提交或执行哪些动作？ | 权限矩阵、审批流、操作日志 |  |
| 哪些动作必须人工审批？ | risk tier、approval policy |  |
| AI 做错时，谁负责复核和纠正？ | owner map、incident process |  |
| 是否记录 prompt、输出、工具调用和人工批准？ | audit log、agent log、PR record |  |

---

## 9. 系统连接能力

目标：判断 AI 是否能从聊天窗口进入真实业务系统。

| 问题 | 证据 | 分数 |
|------|------|------|
| CRM、ERP、邮件、工单、财务系统是否有 API？ | API doc、integration list |  |
| 是否有统一身份认证和权限继承？ | SSO、IAM、SCIM、audit trail |  |
| 是否能把客户、订单、合同、产品映射到唯一 ID？ | master data、ID policy |  |
| 是否有 sandbox / staging 环境供 Agent 测试？ | test env、mock data |  |
| 是否能追踪一次 Agent 操作跨系统造成的影响？ | trace id、event log、workflow run |  |

---

## 10. Token ROI Baseline

目标：建立 AI 投入的经济解释，不把 API 账单简单看成成本。

| 问题 | 证据 | 分数 |
|------|------|------|
| 当前每月 AI 工具和 API 成本是多少？ | invoice、usage dashboard |  |
| 哪些 workflow 已经有 token spend 记录？ | provider logs、agent logs |  |
| Agent 产出有多少被接受、修改或废弃？ | PR acceptance、review comments |  |
| Token spend 替代了多少人工时间或等待时间？ | cycle time、manual effort estimate |  |
| 是否统计 AI 引入的返工、安全或质量成本？ | bug report、rework ticket |  |

---

## 11. Pilot 选择

优先选择 4 周内能闭环、风险可控、证据完整的场景。

| 问题 | 证据 | 分数 |
|------|------|------|
| 这个 pilot 是否有清晰业务目标？ | owner statement、success metric |  |
| 是否有明确 DRI？ | owner、sponsor、approval path |  |
| 是否有足够测试或验收样例？ | test suite、sample data、eval cases |  |
| 是否避开支付、权限、风控、隐私等高风险核心模块？ | risk map、boundary doc |  |
| 成功后是否能复制到第二个团队或 repo？ | expansion candidate、SOP outline |  |

---

## 快速成熟度问题

这组问题用于 CEO / CTO 访谈，可以快速判断企业是否已经具备"流程可被 AI 接管"的条件。

| 问题 | 记录 |
|------|------|
| 你们最核心的 10 个业务流程有没有流程图？ |  |
| 每个流程的输入、输出、负责人是否清楚？ |  |
| 关键数据在哪里？谁负责维护？ |  |
| 同一个客户、订单、合同、产品有没有唯一 ID？ |  |
| 员工离职后，经验是否还留在系统里？ |  |
| 审批规则是写在制度里，还是只存在主管脑子里？ |  |
| 数据权限有没有分级？ |  |
| 有没有 API 或系统连接能力？ |  |
| AI 做错时，谁负责复核和纠正？ |  |
| 有没有衡量 AI 效果的指标？ |  |

---

## 诊断输出结构

建议 Stage 0 报告按以下结构输出：

1. AI Readiness 总分与成熟度判断
2. 当前研发流程与 AI 使用现况
3. 主要瓶颈：coding、验证、治理、context、协作、发布
4. 数据资产地图、数据 owner 和权限初评
5. Company Queryability 评分与缺口
6. Closed-loop Readiness 评分与缺口
7. Human Middleware Map
8. Token ROI baseline
9. Stage 1 推荐 pilot 与落地顺序
