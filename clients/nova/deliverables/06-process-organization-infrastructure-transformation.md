# 流程、组织与工程基础建设改造建议

> 客户：Nova Technology International Limited / 暖哇科技國際有限公司
>
> 项目：Operation Forge 90-Day LLM-Assisted Engineering Workflow Pilot
>
> 文件用途：补充 Readiness / Workflow / Pilot Execution 之后的流程改造、组织改造与基础建设建议
>
> 状态：已完成，基于客户群组讨论、管理层 closeout 沟通与现有交付文件整理

---

## 1. 执行结论

NOVA 当前需要改造的不是单一工具，而是软件交付的工作系统。

Jenkins、Kubernetes、脚本、服务器、手动部署入口，都是历史上为了解决局部问题累积出来的工具或环境；它们本身不等于 CI/CD，也不等于现代软件交付体系。真正的 CI/CD 是一套从需求、代码、测试、构建、制品、部署、验证、回滚到审计的工程控制流程。

对 NOVA 来说，当前更合理的方向是：

> 以客户私有 GitLab 作为研发控制面，以 GitLab CI/CD / Runner 作为自动化验证和部署入口，以 Kubernetes 作为标准运行环境，以 Multica 数字员工小队和 `CLAUDE.md` / `AGENTS.md` 作为 AI-assisted SDLC 的工作层。

这意味着：不需要再额外引入或维护 Jenkins 作为新的中心系统。既然客户已经具备私有 GitLab，CI/CD 的主要建设应优先落在 GitLab 内部，用 `.gitlab-ci.yml`、Runner、branch protection、MR approval、environment、artifact、container registry 和 deployment record 建立统一交付链路。

---

## 2. 本周讨论中可纳入交付判断的事实

根据 2026-06-08 至 2026-06-13 的客户群组讨论，可整理出以下交付相关事实：

| 日期 | 事实 | 对交付文件的意义 |
| --- | --- | --- |
| 2026-06-08 | Multica self-host 已安装到客户内网环境，并完成 backend health、readiness、frontend、nginx proxy 等基础验证 | Multica 已具备进入数字员工小队试运行的基础 |
| 2026-06-09 | 讨论多 Agent 不应只按角色拆分，而应重新审视小队拆分方式 | Multica 小队应按上下文、任务阶段和工程控制点拆分，而不是简单按职能命名 |
| 2026-06-10 | 与蒋臻讨论将更多工作 workflow 交给 Agent 完成，并从零散事务自动化开始 | 组织改造不只限于 coding，应扩展到会议、日程、群组、信息整理、任务分发等工作基础设施 |
| 2026-06-10 | 蒋臻反馈 IM / 群组机器人自动化存在权限问题，部分群不允许拉 robot | Agent 工作流需要权限治理、群组策略和 fallback channel，不能假设所有协作入口都可自动化 |
| 2026-06-10 | 讨论 GitHub / GitLab 不只是 repo，而是企业集成发布环境和事实规范 | GitLab 应被定义为研发控制面，不只是代码仓库 |
| 2026-06-10 | 讨论云端 Agent 运行环境应由阿里云开设受控资源，并设置 budget 限制 | 基础设施改造应包含 cloud sandbox、预算边界、资源申请和审计机制 |
| 2026-06-11 | 客户私有 GitLab 入口与前后端 repo 信息已提供 | FWA / 相关项目正式执行证据应以客户私有 GitLab 为准 |
| 2026-06-11 | 明确讨论“已有 GitLab 时不需要额外维护 Jenkins，可用 GitLab CI/CD 承接构建、测试、部署” | 基础建设建议应从“部署 Jenkins”调整为“建设 GitLab 原生 CI/CD” |
| 2026-06-12 | 开始验证 GitLab 小队流程，包括创建分支、提交 MR、观察评论、handoff 与 CI/CD 状态回收 | Pilot Execution Pack 可以进入 GitLab 小队流程试运行 |
| 2026-06-12 | 蒋臻提出 Agent + ML 的组合方式更合理，ML 提供基础能力，Agent 负责调度与整合 | 后续架构应避免把 ML 模型当成完整系统，应设计 Agent orchestration + ML capability 的组合 |

注意：群组中出现的 token、cookie、AK/SK、内网 IP、内部 URL 和访问细节不应进入客户交付正文；只应在交付中保留证据类别、日期、结论、owner、处置建议和必要的非敏感索引。真实值应保留在客户受控系统中，并由客户 technical owner 执行 rotation / revoke / 权限收敛。

---

## 3. 基础建设缺失与改造方向

### 3.1 当前缺失不是“没有 Jenkins”，而是缺少统一工程控制面

如果把 CI/CD 理解成“有没有 Jenkins”，会把问题看窄。

NOVA 当前真正缺的是：

- 所有代码变更是否都从 issue / spec 开始。
- 是否所有变更都通过 branch 和 MR。
- 是否所有 MR 都触发自动测试和构建。
- 是否能根据前端、后端、API contract、deployment 变更触发不同验证。
- 是否有 artifact / image / version 记录。
- 是否有 staging 环境验证。
- 是否有 production approval。
- 是否有 rollback 机制。
- 是否有 audit trail。
- 是否能把 Agent 的动作、输出、MR 和 CI/CD 结果串起来。
- 是否有一套受控的 Agent 运行环境、权限边界、预算边界和资源审计。
- 是否能处理 IM / 群组 / 邮件 / 任务系统中的权限限制和自动化 fallback。

这些不是 Jenkins 单独能解决的问题；它们是 GitLab、CI/CD、Runner、Kubernetes、权限、MR、review 和组织流程共同构成的系统。

### 3.2 Jenkins 的定位

Jenkins 可以作为历史系统继续保留在需要兼容的旧项目中，但不建议作为 NOVA 新一轮 AI-native SDLC 改造的中心。

原因：

- Jenkins 通常需要额外维护插件、凭证、节点、Groovy/Jenkinsfile 和系统升级。
- Jenkins 与 GitLab repo、MR、branch protection、review、environment、artifact 和 audit 的整合需要额外连接层。
- 对 AI Agent 来说，越多外部系统和隐式配置，越难建立可审计、可重复、可治理的工作流。
- NOVA 已经有私有 GitLab，直接使用 GitLab CI/CD 可减少系统数量和治理复杂度。

建议：

| 场景 | 建议 |
| --- | --- |
| 新 pilot / 新 workflow | 优先使用 GitLab CI/CD |
| 旧项目已有 Jenkins 且迁移成本高 | 暂时保留，但纳入迁移盘点 |
| Jenkins 只做构建触发 | 迁移到 `.gitlab-ci.yml` + GitLab Runner |
| Jenkins 承载部署凭证 | 改为 GitLab protected variables / environment approval / Kubernetes service account |
| Jenkins 缺少审计 | 由 GitLab MR、pipeline、deployment record 承接审计 |

### 3.3 Kubernetes 的定位

Kubernetes 是标准运行环境，不是 CI/CD 本身。

Kubernetes 应解决：

- 应用运行在哪里。
- 环境如何隔离。
- 服务如何发现。
- 配置和密钥如何管理。
- health check 如何执行。
- 如何滚动发布和回滚。
- 如何观察运行状态。

CI/CD 应解决：

- 什么变更触发什么验证。
- 如何构建。
- 如何测试。
- 如何生成制品。
- 如何部署到 Kubernetes。
- 部署前谁审批。
- 部署后如何验证。
- 失败时如何回滚。

因此，报告中应避免把“有 K8S”写成“完成 CI/CD”。正确表述应是：

> Kubernetes 提供标准化部署面；GitLab CI/CD 提供从代码到部署的自动化控制链路。

---

## 4. 真正的 CI/CD 应该包含什么

真正的 CI/CD 不只是“自动构建”或“自动部署”，而是一条工程控制链：

```text
Issue / Spec
→ Branch
→ Commit
→ Merge Request
→ Component-aware Pipeline
→ Test / Build / Scan
→ Artifact / Image
→ Staging Deploy
→ Smoke Test
→ Policy / Merge Gate
→ Human Final Review if L2 / L3
→ Production Deploy
→ Rollback / Audit
→ Learn
```

建议 NOVA 使用 GitLab 建立以下最小闭环：

| 控制点 | GitLab 实现方式 |
| --- | --- |
| 需求入口 | GitLab issue 或与 GitLab issue 绑定的任务系统 |
| 分支规则 | protected branch、feature / fix / agent branch |
| 代码审查 | Merge Request、AI reviewer、policy gate、risk-based human review |
| 自动验证 | `.gitlab-ci.yml` + GitLab Runner |
| 组件级触发 | GitLab CI `rules:changes` |
| 构建产物 | artifacts、container registry、image tag |
| 环境部署 | GitLab environment + Kubernetes deploy job |
| 发布审批 | protected environment、risk-based manual approval job |
| 回滚 | versioned image / Helm release / rollback job |
| 审计 | commit、MR、pipeline、deployment、approval record |

---

## 5. 组件级 CI/CD 改造建议

NOVA 不应让每个小 PR 都触发全量编译、全量测试、全量部署。这样会拖慢开发，也会让团队为了速度绕过 CI/CD。

建议建立变更感知 pipeline：

| 变更类型 | 应触发的 pipeline |
| --- | --- |
| 前端代码 | frontend lint、typecheck、unit test、build |
| 后端代码 | backend compile、unit test、API test、service image build |
| API contract | frontend contract check + backend API test |
| shared / common library | 受影响模块测试，必要时全量回归 |
| CI/CD 配置 | pipeline lint、dry run、runner config check |
| Kubernetes / Helm / deployment | manifest lint、Helm lint、staging deploy、smoke test |
| main / release | full validation、staging smoke test、manual approval |

GitLab 可用 `rules:changes`、`needs`、`cache`、`artifacts`、`workflow rules` 来完成这些分流。Codex / Claude / Multica 小队可以协助生成和维护 `.gitlab-ci.yml`，但变更必须经过 MR、CI/CD、Policy Gate 和风险分级；L0 / L1 可自动合并，L2 / L3 才进入人类 final review 或 deep review。

---

## 6. Agent / System / Policy / Human 分工

Human 不一定要做每个 PR 的人工 review；Human 应该做最终责任 review、风险审批和规则设计。

更准确的分工是：

```text
Agent 全面执行
System 全面验证
Policy 自动判断风险
Human 只处理例外与最终责任
```

但不能理解成：

```text
Agent 拿到所有 CLI 权限
→ 自己改代码
→ 自己测试
→ 自己 merge
→ 自己 deploy production
```

正确做法是：

```text
Agent 可以调用 CLI
但 CLI 必须被包进受控的 Workflow / Sandbox / Policy Gate 里
```

推荐控制流：

```text
Issue / Spec
→ Planner Agent
→ Coding Agent
→ Agent Sandbox
→ Pull Request / Merge Request
→ CI Gate
→ Reviewer Agent
→ Fix Agent Loop
→ Merge Gate
   ├─ L0 / L1 → auto merge
   ├─ L2 → human final review
   └─ L3 → human deep review
→ Build Image
→ Push Registry
→ GitOps Deploy
→ Dev / Staging auto
→ Production risk-based approval
```

最推荐的一句话设计原则：

> Agent 可以全面接管执行，但不能全面接管授权。

NOVA 要建设的是：

```text
Agent-executed
Policy-gated
Human-accountable
Git-audited
```

---

## 7. 流程改造建议

### 7.1 从部门流水线改为工作流闭环

传统部门流水线常见形态是：

```text
业务提需求 → 产品写文档 → 开发写代码 → 测试验证 → 运维部署
```

这种方式在 AI-assisted delivery 中会放大问题，因为 Agent 需要连续上下文，而部门交接会产生上下文断点。

建议改为：

```text
Issue Owner
→ Spec Owner
→ Agent Plan
→ Engineer + Agent
→ MR Reviewer
→ CI/CD Gate
→ Staging Owner
→ Release Approver
→ Learn Owner
```

重点不是取消角色，而是让所有角色围绕同一个 issue、同一个 MR、同一条 pipeline 和同一份 evidence 工作。

### 7.2 每个任务必须有可追溯链路

每个 AI-assisted 任务至少应有：

- issue / task。
- spec / acceptance criteria。
- Agent plan。
- branch。
- MR。
- CI/CD result。
- policy result。
- reviewer comment，仅 L2 / L3 或例外需要。
- staging validation。
- learn / retro。

没有这条链路，Agent 产出就只是个人效率工具，不是组织级交付能力。

### 7.3 以 MR 作为组织协作中心

建议把 MR 从“代码合并请求”升级为“工程事实包”：

- 需求背景。
- Agent plan。
- 影响范围。
- 测试结果。
- pipeline 结果。
- 风险与回滚。
- policy result。
- reviewer 意见，仅 L2 / L3 或例外需要。
- 部署与验证记录。

Multica 小队的输出也应回到 MR 或 issue，而不是停留在聊天窗口或个人本地。

### 7.4 从 coding workflow 扩展到 work workflow

本阶段虽然从软件开发切入，但组织改造不应只停留在“让 Agent 写代码”。

从本周讨论看，客户侧已经开始思考将更多零散工作交给 Agent，例如：

- 会议时间确认。
- 日历建立。
- 群组通知。
- 信息摘要。
- 任务分发。
- GitLab issue 创建。
- MR / CI/CD 状态回收。

这类工作说明，AI-native 改造的真正对象是“工作流”，不是单一代码生成工具。

建议后续将 workflow 分成两类：

| 类型 | 示例 | 建议控制点 |
| --- | --- | --- |
| Engineering workflow | issue、spec、branch、MR、CI/CD、review、deploy | GitLab / Multica / SOP |
| Work coordination workflow | 会议、日程、群组、邮件、任务、摘要 | IM / Calendar / Email / Task system + permission governance |

由于 IM 和群组机器人常受权限限制，应预设 fallback：

- 如果 bot 无法进群，则由 user identity 或人工转发承接。
- 如果 IM API 权限不足，则将任务落到 GitLab issue 或文档。
- 如果群组自动化不可行，则使用邮件、日历或任务系统作为替代入口。
- 所有自动化结果仍需有可追溯记录。

---

## 8. 组织改造建议

### 8.1 建立 AI-assisted Delivery Squad

建议第一阶段建立一个小型 AI-assisted delivery squad：

| 角色 | 责任 |
| --- | --- |
| Pilot Owner | 管理试点范围、节奏和成果 |
| Product / Issue Owner | 定义需求、验收标准和业务优先级 |
| Technical Owner | 确认架构边界、测试策略和风险 |
| GitLab / CI Owner | 管理 branch、MR、pipeline、runner 和权限 |
| Reviewers | 审查 MR、风险、测试结果和回滚方案 |
| Multica Squad Operator | 管理数字员工小队任务、状态和 handoff |
| Learning Owner | 把试运行经验写回 SOP、`CLAUDE.md`、`AGENTS.md` |

这个 squad 不是新增一个传统部门，而是围绕 pilot workflow 的跨职能责任单元。

### 8.2 权限改造原则

建议采用：

> 开放发起，受控合并，受控部署。

具体含义：

- 团队成员可以让 Agent 创建 issue、补充 spec、提出 plan、生成代码建议。
- Agent 可以协助创建分支和 MR，但不能绕过 MR。
- MR 必须通过 CI/CD、Policy Gate 和 Merge Gate；只有 L2 / L3 或例外需要人类 final review / deep review。
- staging 可以自动化，但 production 必须保留审批。
- 高风险任务必须提升审批等级。

### 8.3 数字员工小队不应按“人类部门”复制

Multica 小队不建议简单复制“前端 Agent、后端 Agent、测试 Agent、运维 Agent”这种传统部门切法。

更合理的拆分是按上下文和控制点：

- Intake / Spec Agent：把模糊需求变成可执行任务。
- Planning Agent：识别影响范围、测试策略和风险。
- Implementation Agent：在受控分支提出代码或配置修改。
- Test / CI Agent：维护测试计划、pipeline 触发和失败回收。
- Review Agent：协助 reviewer 检查风险、边界和回滚。
- Release / Ops Agent：准备 staging、release note、rollback checklist。
- Learning Agent：把失败模式和新规则写回 SOP。

这样小队的价值不是替代某个部门，而是让 SDLC 中每个控制点都可见、可审计、可改进。

### 8.4 Cloud Agent Runtime 与预算治理

如果要让 Agent 真正作为数字员工运行，不能只在个人电脑或临时服务器上执行。

建议 NOVA 建立受控的 Cloud Agent Runtime：

| 项目 | 建议 |
| --- | --- |
| 运行环境 | 阿里云内受控 workspace / runner / sandbox |
| 预算边界 | 为 Agent 任务设置 budget、quota、并发数和审批阈值 |
| 资源申请 | Agent 可提出资源申请，但高风险资源需要人工审批 |
| 凭证管理 | 使用 GitLab protected variables、Kubernetes secrets 或专用 vault |
| 网络边界 | 区分内网 repo、staging、production、外部 API |
| 审计 | 记录 Agent 任务、工具调用、资源创建、部署动作和回滚 |

这能避免 Agent 运行依赖个人设备，也能避免“谁都能开资源、谁都能连生产”的风险。

### 8.5 Agent + ML 的组合定位

后续如果涉及 ML，不建议把 ML 当成完整的业务流程自动化系统。

更合理的分工是：

- ML 提供分类、预测、检索、排序、识别、评分等基础能力。
- Agent 负责任务理解、工具调用、上下文整合、流程推进、异常处理和结果解释。
- GitLab / CI/CD / Multica / SOP 提供工程控制、审计和治理。

因此，NOVA 的 AI-native 体系应被设计为：

```text
Workflow / Issue
→ Agent Orchestration
→ ML / Tool Capability
→ GitLab / CI/CD / Review Gate
→ Evidence / Learn
```

这样可以避免“训练一个模型解决所有问题”的误区，也更容易逐步落地。

---

## 9. 如另行约定可纳入后续工作的产物

以下内容不属于本阶段 SOW 自动新增交付；如客户需要扩大范围，应另行书面确认：

1. GitLab CI/CD 目标蓝图。
2. Jenkins / 历史部署系统盘点表。
3. GitLab Runner 与 Kubernetes deployment 设计。
4. Component-aware pipeline 设计稿。
5. `.gitlab-ci.yml` 初版模板。
6. MR 模板与 review gate。
7. Protected branch / protected environment 建议。
8. Multica 数字员工小队运行手册。
9. GitLab issue / MR / pipeline / Multica traceability 证据索引。
10. SOP、`CLAUDE.md`、`AGENTS.md` 的更新记录。
11. Cloud Agent Runtime 与预算治理建议。
12. IM / Calendar / Email / Task 自动化权限与 fallback 设计。
13. Agent + ML capability map。
14. Agent CLI / Tool Broker / Policy Gate 风险分级规则。

---

## 10. 对客户建议表述

可以对客户这样说明：

> 本阶段我们不建议把重点放在新增 Jenkins 或继续堆叠更多部署工具，而是建议以既有私有 GitLab 为统一研发控制面，直接建设 GitLab 原生 CI/CD。Kubernetes 作为标准运行环境继续保留，但 CI/CD 的核心应是从 issue、branch、MR、test、artifact、deploy、rollback 到 audit 的完整控制流程。Multica 数字员工小队与 AI Coding Agent 必须进入同一条 GitLab 工作流。Agent 可以全面接管执行，但不能全面接管授权；CLI 必须被包进受控的 Workflow / Sandbox / Policy Gate，最终形成 Agent-executed、Policy-gated、Human-accountable、Git-audited 的交付体系。
