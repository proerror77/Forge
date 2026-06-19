# 暖哇科技 / NOVA AI-Native SDLC 与研发基础设施现代化评估报告

> 副标题：从分散式基础建设到 GitLab + Kubernetes + AI Agent Harness 的统一交付体系
>
> 文件用途：客户交付初稿 / 评估报告母版
>
> 版本：v0.1

---

## 1. 执行摘要

暖哇 / NOVA 当前的软件交付瓶颈，不是单一工具缺失，也不是工程师是否会使用 AI Coding 工具，而是研发基础设施、交付流程、测试验证、发布控制与 AI 使用方式尚未形成统一的工程控制面。

目前观察到的核心问题是：基础建设过于分散，缺少统一的代码管理、CI/CD、部署环境、测试验证、权限控制和发布审计机制。团队即使开始使用 AI Coding Agent，也容易停留在个人效率层面，难以转化为组织级、可治理、可复制的软件交付能力。

这里需要特别区分“工具”和“流程”：Jenkins、Kubernetes、脚本或服务器本身都不是 CI/CD。真正的 CI/CD 是从 issue、branch、Merge Request、自动测试、构建制品、部署、验证、回滚到审计的工程控制链。既然 NOVA 已具备私有 GitLab，本阶段应优先建设 GitLab 原生 CI/CD，而不是再把 Jenkins 作为新的中心系统。

因此，本次建议的改造方向不是单纯“导入 AI Coding 工具”，而是先建立一套可自动化、可审计、可度量的研发交付底座，再将 AI Agent 纳入标准 SDLC 流程。私有 GitLab 可作为代码、权限、流水线和审计的统一控制面；阿里云 Kubernetes 可作为标准化部署环境；CI/CD 流水线则作为所有人类开发与 AI Agent 产出的共同验证通道。

目标状态是让暖哇 / NOVA 从“分散式研发与人工部署”升级为“GitLab + CI/CD + Kubernetes + AI Agent Harness”的 AI-native 软件交付体系。

---

## 2. 当前问题判断

### 2.1 基础建设分散

当前暖哇 / NOVA 的研发基础设施尚未形成统一平台。代码、构建、测试、部署、环境、权限和发布验证如果分别依赖不同工具或人工流程，会带来以下问题：

- 代码变更无法稳定追溯到需求、测试和发布记录。
- 构建与部署流程依赖个人经验，难以复现。
- 测试与发布验证不足，质量风险在上线后暴露。
- 环境差异导致“本地可用、线上不可用”的问题反复发生。
- 权限、密钥、部署凭证和生产操作缺少统一管理。
- 团队难以量化交付效率、质量、返工率和发布稳定性。

这类问题在传统研发中已经会造成交付不稳定；在 AI Coding 导入后，问题会进一步放大。因为 AI 能显著提高代码生成速度，如果缺少统一测试、Review、部署和治理机制，团队会更快地产生更多未经充分验证的变更。

### 2.2 CI/CD 缺失或不统一

统一 CI/CD 是 AI-native SDLC 的基础条件。没有统一流水线，AI Agent 的产出就无法被系统化验证，只能依赖人工检查。

CI/CD 不应被理解为“安装 Jenkins”或“有 Kubernetes”。Jenkins 是历史上常见的自动化工具，Kubernetes 是标准化运行环境；它们都不是完整交付流程本身。对 NOVA 当前阶段来说，更重要的是把 GitLab 的 issue、repo、branch、MR、CI/CD、Runner、environment、approval 和 audit 串成一条完整链路。

暖哇 / NOVA 后续应避免以下状态：

- 每个项目各自维护部署脚本。
- 构建、测试、发布由不同人员手动执行。
- 生产部署缺少自动健康检查和回滚机制。
- Merge Request 没有强制测试、扫描和审批规则。
- AI 生成代码绕过标准 Review 或测试流程。

建议将 GitLab CI/CD 作为研发流程的统一入口。所有代码变更，无论来自工程师还是 AI Agent，都必须经过同一条 pipeline：构建、测试、扫描、镜像、部署、验证和发布记录。

若历史项目仍有 Jenkins，可以暂时作为兼容系统保留；但新 pilot、新 workflow 和 AI-assisted delivery 不建议再以 Jenkins 为中心。原因是 GitLab 已经同时承载代码、MR、权限、CI/CD、Runner、environment 和 audit，能够减少系统数量和治理复杂度。

### 2.3 AI Coding 尚未进入受控 SDLC

AI Coding 的价值不在于“让个人更快写代码”，而在于让团队可以更快、更安全、更可控地完成从需求到上线的闭环。

如果缺少工程护栏，AI Coding 常见风险包括：

- Agent 修改不该修改的模块。
- Agent 对业务上下文理解不足，输出偏离真实需求。
- 生成代码缺少测试或只覆盖表面路径。
- 引入不必要依赖、漏洞或不符合内部规范的实现。
- 无法追溯 AI 指令、输出、人工审批和最终变更之间的关系。
- 团队不知道哪些任务适合 AI，哪些必须由人类主导。

因此，暖哇 / NOVA 的 AI Agent 导入必须与 SDLC、CI/CD、测试体系和治理框架同步设计，而不是作为独立工具培训处理。

---

## 3. 目标架构

建议暖哇 / NOVA 的目标架构分为三层：研发控制面、标准部署面、AI Agent Harness。

```text
需求 / Issue / Spec
        ↓
私有 GitLab
代码仓库 / Merge Request / 权限 / 审计
        ↓
GitLab CI/CD
构建 / 测试 / 安全扫描 / 镜像构建 / 部署
        ↓
阿里云 Kubernetes
Dev / Staging / Production / Health Check / Rollback
        ↓
运行观测与复盘
日志 / 指标 / 发布记录 / 问题回写

AI Agent 进入同一条 SDLC 流程：
Spec → Plan → Code → Test → Review → Deploy Assist → Learn
```

### 3.1 私有 GitLab：研发控制面

私有 GitLab 应作为暖哇 / NOVA 的统一研发控制面，承载以下能力：

| 能力 | 说明 |
| --- | --- |
| 代码仓库管理 | 统一管理后端、前端、基础设施、部署配置和内部工具代码 |
| 权限控制 | 按项目、团队、角色配置访问权限 |
| Merge Request | 所有变更通过 MR 进入 Review 和审批流程 |
| GitLab CI/CD | 每次提交或 MR 自动触发构建、测试、扫描和部署 |
| Runner 管理 | 统一管理构建节点、执行环境和流水线资源 |
| 审计记录 | 保留提交、审批、测试、发布和回滚记录 |
| AI 协作入口 | 让 AI Agent 的产出通过 MR、测试、policy gate、merge gate 和必要的人类责任审批进入系统 |

权限设计不应简单理解为“只有少数人可以使用 Agent”。更合理的原则是：团队成员都可以让 Agent 协助创建 issue、补充需求说明、提出修改方案或生成代码变更，但这些变更必须进入 GitFlow、Merge Request、CI/CD、Policy Gate 和 Merge Gate。也就是说，Agent 使用入口可以开放，代码合并、环境部署、生产发布和高风险变更必须受 GitLab 权限、branch protection、risk policy、approver 规则和 pipeline 结果约束。

Human 不一定要做每个 PR 的人工 review；Human 应该做最终责任 review、风险审批和规则设计。更准确的分工是：Agent 全面执行，System 全面验证，Policy 自动判断风险，Human 只处理例外与最终责任。

### 3.2 阿里云 Kubernetes：标准部署面

阿里云 Kubernetes 应作为应用部署和运行环境的标准化载体。

建议至少建立以下环境：

| 环境 | 用途 |
| --- | --- |
| Dev | 工程师和 Agent 进行低风险功能验证 |
| Staging | 模拟生产环境，进行集成测试、回归测试和发布前验证 |
| Production | 正式生产环境，需具备审批、监控、回滚和审计机制 |

Kubernetes 相关交付应包含：

- Namespace 设计。
- Deployment / Service / Ingress 配置。
- ConfigMap / Secret 管理原则。
- 镜像仓库与版本标签规则。
- Helm 或 K8S manifests 部署标准。
- Health Check、Readiness Probe、Liveness Probe。
- 滚动发布与回滚机制。
- 基础日志和监控接入。

### 3.3 GitLab CI/CD：自动化交付流水线

CI/CD 是连接 GitLab 与 Kubernetes 的关键层。建议标准流水线包含：

| 阶段 | 目标 |
| --- | --- |
| Validate | 检查配置、依赖、代码格式和基础规范 |
| Build | 构建后端、前端或服务镜像 |
| Test | 执行单元测试、集成测试、API 合约测试和关键回归测试 |
| Security Scan | 扫描密钥、依赖漏洞和基础安全风险 |
| Package | 构建并推送容器镜像 |
| Deploy Staging | 自动部署到 Staging 环境 |
| Smoke Test | 验证服务健康、关键 API 和基础页面可用 |
| Approval | 生产发布前人工审批 |
| Deploy Production | 发布到生产环境 |
| Rollback | 支持基于版本的快速回滚 |

原则上，重型验证应放在 GitLab Runner 中执行，而不是依赖本地 hook 或个人电脑环境。

本阶段建议以 GitLab 原生 CI/CD 替代新增 Jenkins 中心化建设：

| 历史做法 | 建议方向 |
| --- | --- |
| Jenkins 作为构建与部署中心 | GitLab CI/CD + GitLab Runner |
| Jenkinsfile / 插件连接 Git 仓库 | `.gitlab-ci.yml` 与 repo 同版本管理 |
| 外部系统维护部署凭证 | GitLab protected variables / protected environment |
| Jenkins job 人工触发 | MR / branch / tag / environment rules 自动触发 |
| 构建、部署、审批分散记录 | GitLab commit、MR、pipeline、deployment、approval 统一审计 |

同时，CI/CD 不应设计成每个小 PR 都全量编译、全量测试、全量部署。更合理的做法是建立“变更感知”的组件级流水线：根据变更路径、模块依赖和目标分支，决定触发前端、后端、部署配置或全量验证。

建议拆分如下：

| 变更类型 | 触发流水线 | 说明 |
| --- | --- | --- |
| 前端代码变更 | Frontend lint / typecheck / unit test / build | 只验证前端应用、UI 组件、前端依赖和静态资源 |
| 后端代码变更 | Backend compile / unit test / API test / service build | 只验证后端服务、业务逻辑、接口契约和服务镜像 |
| API contract 变更 | Frontend contract check + Backend API test | 前后端都受影响时触发契约测试，避免接口漂移 |
| 共享模块 / common library 变更 | 受影响模块测试 + 必要时全量回归 | 根据依赖关系扩大验证范围 |
| CI/CD 配置变更 | Pipeline config validation + dry run | 修改 `.gitlab-ci.yml`、runner、cache、artifact、rules 时单独验证流水线配置 |
| Kubernetes / Helm / deployment 变更 | Manifest / Helm lint + staging deploy smoke test | 验证部署配置、环境变量、health check 和回滚路径 |
| release / main 分支变更 | 全量 build + 全量测试 + staging smoke test | 合并到主线或发布前执行完整验证 |

这种设计的原则是：小范围变更只跑受影响组件，跨模块变更跑依赖链，发布前再跑全量验证。这样既能避免每个 PR 都拖慢，又不会牺牲主线质量。

---

## 4. AI-Native SDLC 设计

暖哇 / NOVA 后续的 AI Coding 导入，应以完整 SDLC 为单位，而不是以单次代码生成任务为单位。

推荐流程如下：

```text
Intent → Spec → Agent Plan → Build → Test → Policy Gate → Merge Gate → Ship → Learn
```

| 阶段 | 人类职责 | AI Agent 职责 | 必要产出 |
| --- | --- | --- | --- |
| Intent | 定义业务目标、边界和优先级 | 协助整理背景和问题陈述 | 目标说明、成功标准 |
| Spec | 确认需求、验收标准和风险边界 | 草拟 PRD-lite、任务拆解和测试点 | Spec、Acceptance Criteria |
| Agent Plan | 审核执行计划和影响范围 | 提出修改文件、实现路径和风险点 | Agent Plan |
| Build | 判断关键设计和业务正确性 | 编码、补文档、生成测试草稿 | MR、代码变更 |
| Test | 定义高风险场景和验收样例 | 补齐单测、集成测试和回归测试 | Test Report |
| Policy Gate | 定义风险规则，处理 L2 / L3 例外 | 协助识别风险、解释 diff、修复问题 | Risk Level、Policy Result |
| Merge Gate | 对 L2 / L3 做最终责任 review | 协助回应 comment、更新 MR | Merge Decision |
| Ship | 批准生产发布、观察结果 | 协助生成发布说明和验证清单 | Release Note |
| Learn | 复盘问题并调整规则 | 总结失败模式、更新模板建议 | SOP / Test / Governance 更新 |

核心原则：AI Agent 可以全面接管执行，但不能全面接管授权。Agent 可以调用 CLI，但 CLI 必须被包进受控的 Workflow / Sandbox / Policy Gate 里。最终形态应是 Agent-executed、Policy-gated、Human-accountable、Git-audited。

---

## 5. Harness Engineering 框架

Harness Engineering 是本次交付的关键概念。它指的不是单纯写 Prompt，而是为 AI Agent 建立可靠工作的工程环境、上下文、测试、评审、部署和治理护栏。

对暖哇 / NOVA 来说，建议建立八类 Harness。其中最关键的是把 Agent 的工作规则写入 repo 内的固定操作文件，例如 `CLAUDE.md` 与 `AGENTS.md`，让每一次 AI Coding 工作都能自动读取同一套项目上下文、权限边界、测试要求和 Review 规则。

### 5.1 Context Harness

让 Agent 理解项目，不依赖口头背景。

建议交付内容：

- 项目架构说明。
- 模块边界和依赖关系。
- 关键业务流程。
- 禁止修改区域。
- 高风险模块清单。
- 编码规范和命名规则。
- 第三方接口和内部 API 约定。

### 5.2 Spec Harness

让需求可以被 Agent 正确执行。

建议交付内容：

- PRD-lite 模板。
- Feature Spec 模板。
- Bug Fix Spec 模板。
- Acceptance Criteria 模板。
- Impact Analysis 模板。
- Rollback Plan 模板。

### 5.3 Test Harness

让 AI 产出可以被自动验证。

建议交付内容：

- 单元测试标准。
- API 合约测试标准。
- 集成测试标准。
- 关键业务流程回归测试。
- Staging Smoke Test。
- 测试数据与 mock 策略。

### 5.4 Review Harness

让 Review 从“看代码”升级为“看风险、边界和业务正确性”。

建议交付内容：

- MR 模板。
- AI 生成代码 Review Checklist。
- 架构边界 Review Checklist。
- 安全 Review Checklist。
- 生产发布前 Review Checklist。

### 5.5 Deployment Harness

让部署可重复、可回滚、可审计。

建议交付内容：

- GitLab CI/CD 配置。
- Kubernetes 部署配置。
- 环境变量和 Secret 管理规范。
- 镜像标签规则。
- Staging / Production 发布流程。
- 回滚 Runbook。

### 5.6 Governance Harness

让 AI 使用有权限、审批和审计边界。

建议交付内容：

- Agent 权限分级。
- Agent 发起权限与合并 / 部署权限分离：任何授权成员都可发起 Agent issue、Agent plan 或代码修改建议，但不能绕过 GitFlow、MR、CI/CD 与审批门禁。
- 可读 / 可写 repo 范围。
- 高风险文件和模块保护规则。
- 人工审批节点。
- Prompt、输出、工具调用和 MR 的审计要求。
- 密钥、客户数据、生产数据使用边界。

### 5.7 Learning Harness

让每次交付经验回写到系统，而不是停留在人脑里。

建议交付内容：

- Incident / Delivery Retro 模板。
- Agent Failure Mode 记录表。
- 测试缺口回写机制。
- SOP 更新机制。
- 模板版本管理机制。

### 5.8 Agent Operating Files Harness

让 AI Agent 的行为规则固定在 repo 内，而不是依赖口头说明、临时 prompt 或个人习惯。

建议为 Pilot Repo 建立或修订以下文件：

| 文件 | 作用 |
| --- | --- |
| `CLAUDE.md` | 面向 Claude Code / Claude 类 Agent 的项目上下文、执行边界、代码规范、测试要求和禁止事项 |
| `AGENTS.md` | 面向 Codex / 多 Agent 工作流的项目级指令、角色分工、工具边界、审批规则和协作方式 |
| `SOP.md` | 工程师与 Agent 共用的 AI-assisted SDLC 操作流程 |
| `governance/agent-permissions.md` | 定义 Agent 可读、可写、可执行和必须人工审批的范围 |
| `governance/review-gates.md` | 定义 MR、测试、安全扫描、架构 Review 和生产发布门禁 |
| `specs/templates/` | 存放 Feature Spec、Bug Fix Spec、Impact Analysis、Rollback Plan 等模板 |

`CLAUDE.md` 与 `AGENTS.md` 不应只是工具说明文件，而应成为 Agent 进入项目时的“工程宪法”。它们至少应包含：

- 项目背景、业务目标和当前 Pilot 范围。
- 技术栈、架构边界、模块依赖和高风险区域。
- Agent 可以修改与禁止修改的目录、文件和系统。
- 需求进入实现前必须具备的 Spec 与验收标准。
- Agent 可以创建 issue、提出实现计划和生成代码修改，但必须遵循 GitFlow、MR、CI/CD、review gate 和 branch protection。
- 每次代码变更必须执行的测试、构建和验证命令。
- MR 描述、测试报告、风险说明和回滚说明要求。
- 密钥、生产数据、客户数据和隐私数据的使用禁区。
- 何时必须停止并请求人工审批。

完成该 Harness 后，AI Coding 不再是“工程师临时叫 Agent 做事”，而是 Agent 在同一套项目规则、同一条 CI/CD 流水线和同一组治理门禁下参与交付。

---

## 6. 建议实施路线

### Phase 0：现况评估与架构确认

目标：确认当前代码、环境、部署、权限、测试和 AI 使用状态。

主要工作：

- 盘点现有代码仓库、分支策略和权限。
- 盘点当前部署方式、服务器、环境和依赖。
- 检查是否已有 CI/CD、Runner、镜像仓库和测试流程。
- 识别生产部署风险、密钥管理风险和高风险模块。
- 选择一个 Pilot Repo 作为第一条闭环样板。

交付物：

- 《研发基础设施现况诊断报告》。
- 《架构差距分析》。
- 《Pilot Repo 选择建议》。
- 《风险与优先级清单》。

### Phase 1：GitLab 与 CI/CD 基础底座

目标：建立统一代码与流水线控制面。

主要工作：

- 重新部署或整理私有 GitLab。
- 配置项目、权限、分组和 MR 流程。
- 配置 GitLab Runner。
- 建立基础 CI pipeline。
- 接入构建、测试、扫描和 artifact 管理。
- 建立 MR 模板与 Review 规则。

交付物：

- GitLab 项目结构与权限配置。
- GitLab Runner 配置。
- `.gitlab-ci.yml` 基础流水线。
- MR / Review 模板。
- CI/CD Runbook。

### Phase 2：阿里云 Kubernetes 部署标准化

目标：建立可重复、可回滚、可审计的部署环境。

主要工作：

- 建立 Dev / Staging / Production 环境规划。
- 配置 Kubernetes namespace、deployment、service、ingress。
- 接入镜像仓库和镜像标签规则。
- 建立 Helm 或 manifests 部署标准。
- 接入 health check、smoke test 和 rollback。

交付物：

- Kubernetes 部署架构图。
- Helm / manifests 配置。
- 环境变量与 Secret 管理规范。
- Staging 自动部署流水线。
- Production 发布与回滚 Runbook。

### Phase 3：AI Coding Agent 导入

目标：让 AI Agent 在受控 SDLC 内参与真实交付。

主要工作：

- 建立项目 Context 文件。
- 建立 Spec、Plan、Review、Test 模板。
- 定义 Agent 可执行任务类型和禁止任务类型。
- 配置 Pilot Repo 的 `CLAUDE.md` 与 `AGENTS.md`，将项目上下文、禁止事项、测试命令和审批边界写入 Agent 默认加载文件。
- 选择 1-2 个低风险真实需求进行 Pilot。
- 让 Agent 通过 MR、测试和 Review 进入交付流程。

交付物：

- AI Coding SOP v1。
- `CLAUDE.md` / `AGENTS.md` repo 级 Agent 操作文件。
- Agent 权限与边界规则。
- Prompt / Spec 模板包。
- Pilot MR 样例。
- Pilot 成效报告。

### Phase 4：Harness Engineering 与治理闭环

目标：形成可复制、可审计、可扩张的 AI-native SDLC。

主要工作：

- 完善 Context / Spec / Test / Review / Deployment / Governance / Learning / Agent Operating Files Harness。
- 建立 Agent 行为审计要求。
- 建立 AI 产出质量指标。
- 将失败案例回写为测试、模板或治理规则。
- 评估是否扩展到更多 repo 或团队。

交付物：

- SDLC Harness 工程框架。
- Governance Framework v1。
- Adoption Scorecard。
- Agent Behavior Review。
- 下一阶段扩展路线图。

---

## 7. 交付物清单

建议本项目交付物如下：

| 交付物 | 形式 | 用途 |
| --- | --- | --- |
| 暖哇 / NOVA 研发基础设施现况诊断报告 | Markdown / PDF | 管理层理解当前瓶颈、风险和优先级 |
| 目标工程架构设计 | Markdown / 架构图 | 定义 GitLab + CI/CD + Kubernetes 目标状态 |
| CI/CD 流水线设计与实施方案 | Repo 配置 / Runbook | 统一构建、测试、扫描、部署和回滚 |
| 组件级 CI/CD 分层方案 | `.gitlab-ci.yml` / Runbook | 按前端、后端、API contract、部署配置和 release 分流，避免每个 PR 全量编译 |
| Kubernetes 部署标准与环境规范 | Repo 配置 / Runbook | 标准化 Dev / Staging / Production 环境 |
| AI Coding Agent 导入规范 | Markdown | 定义 Agent 可做、不可做和必须审批的事项 |
| SDLC Harness 工程框架 | Markdown / Repo 文件 | 建立 Spec、Test、Review、Deploy、Governance 护栏 |
| `CLAUDE.md` / `AGENTS.md` 设置包 | Repo 文件 | 固化 Agent 默认上下文、工作边界、测试命令、审批规则和禁止事项 |
| Pilot Repo 改造与验证报告 | PDF / 数据摘要 | 证明一条真实交付闭环可以跑通 |
| 阶段性成效报告 | PDF / Scorecard | 衡量交付周期、测试、发布、采用率和风险改善 |

---

## 8. 成功指标

建议从工程效率、质量、治理和 AI 采用四类指标衡量项目成效。

### 8.1 工程效率指标

- MR 从创建到合并的平均周期。
- 构建成功率。
- Staging 部署成功率。
- 从提交到 Staging 可验证的平均时间。
- 人工部署次数下降比例。

### 8.2 质量指标

- 单元测试与集成测试执行次数。
- 关键业务流程 Smoke Test 覆盖情况。
- 发布后缺陷数量。
- 回归问题数量。
- 回滚次数和平均恢复时间。

### 8.3 治理指标

- 通过 MR 进入系统的变更比例。
- 有测试报告的 MR 比例。
- 有 Review 记录的 MR 比例。
- 高风险模块变更是否触发人工审批。
- 密钥、依赖漏洞和安全扫描结果。
- Pilot Repo 是否具备有效的 `CLAUDE.md`、`AGENTS.md`、SOP 和治理文件。

### 8.4 AI 采用指标

- AI-assisted MR 数量。
- AI 生成代码被接受、修改或废弃的比例。
- AI 补齐测试的数量和通过率。
- Agent 输出触发人工修正的主要原因。
- Agent Failure Mode 是否回写到 SOP、测试或模板。

---

## 9. 风险与边界

### 9.1 不应承诺的事项

本项目不应承诺以下结果：

- 不承诺 AI Agent 可以完全替代工程师。
- 不承诺一次性解决所有遗留系统问题。
- 不承诺所有系统立即迁移到 Kubernetes。
- 不承诺在缺少测试和业务验收的情况下自动上线。
- 不承诺直接改造生产核心系统而不经过 Pilot。
- 不承诺商业结果，只承诺工程交付物、流程、控制框架和可验证闭环。

### 9.2 应坚持的边界

- 所有 AI Agent 产出必须进入 GitLab MR。
- 所有部署必须经过 CI/CD 记录。
- 生产发布必须保留人工审批节点。
- 高风险模块必须有人类 owner 复核。
- 密钥、生产数据、客户隐私数据不得直接暴露给未授权 Agent。
- 没有测试或 smoke test 的变更不得进入生产发布。

---

## 10. 建议结论

暖哇 / NOVA 的第一阶段改造重点，应放在统一研发交付底座，而不是直接扩大 AI Coding 工具使用范围。

私有 GitLab 应成为暖哇 / NOVA 的研发控制面，阿里云 Kubernetes 应成为标准化部署环境，GitLab CI/CD 应成为所有变更共同通过的验证通道。在此基础上，AI Coding Agent 才能作为受控执行者进入 SDLC，参与需求拆解、代码生成、测试补齐、Review 辅助、部署验证和复盘学习。

换句话说，暖哇 / NOVA 要建设的不是一个“会写代码的 AI 工具链”，而是一套“允许 AI 安全参与软件交付的工程操作系统”。

建议后续从一个 Pilot Repo 开始，先跑通：

```text
Issue / Spec → AI-assisted Implementation → MR → CI Test → Staging Deploy → Smoke Test → Review → Learn
```

只要这条链路稳定成立，再逐步扩展到更多 repo、更多团队和更高自动化等级。
