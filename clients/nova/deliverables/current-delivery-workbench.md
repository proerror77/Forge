# 暖哇科技 / NOVA 第一阶段交付工作台

> 基于已发出合约 PDF：`/Users/proerror/Downloads/operation-forge-nova-services-agreement-lawyer-final-vi.pdf`
>
> 合约客户名称：`Nova Technology International Limited / 暖哇科技國際有限公司`
>
> 目的：整理当前应交付给客户的报告、文件、repo 操作材料、缺口资料与下一步行动。
>
> 版本：v0.1

---

## 1. 合约定义的第一阶段范围

根据已发出的正式 PDF，本阶段服务范围是：

> 90-day Operation Forge LLM-Assisted Engineering Workflow Pilot

也就是：协助客户在受控 pilot 中采用 LLM 辅助工程工作流。

合约中明确包含的工作包括：

1. 与 sponsor、product owner、technical owner、reviewers、pilot engineers 进行 discovery / readiness sessions。
2. 审阅客户提供的 workflow documents、repository context、issue tracking、CI/CD、testing、review practices。
3. 设计 pilot workflow，涵盖 issue intake、specification、test planning、LLM-assisted implementation、pull request review、quality review closeout、workflow update。
4. 进行 LLM tools、prompt discipline、repository context、SDD/TDD workflow、review discipline、risk control 培训。
5. 支持一个指定工程团队和一到两个客户选定 repositories 的受控 pilot。

合约中的交付完成方式是：将交付物、材料、会议、录像、workflow notes、governance recommendations 和 final report 合理提供给客户，即可构成交付；客户主观满意、采用效果、商业结果、生产可用性、内部导入成功或人员熟练度，不是交付完成条件。

---

## 2. 你已经提供给我的核心评估判断

以下内容已经记录并进入交付材料：

### 2.1 现况判断

暖哇 / NOVA 当前的主要问题是研发基础建设过于分散，尚未形成统一的工程控制面。

关键表现：

- 缺少统一 CI/CD。
- 基础设施、代码管理、构建、测试、部署、权限与发布验证分散。
- AI Coding 工具如果直接导入，只会停留在个人效率层面，难以变成组织级交付能力。

### 2.2 建议技术底座

建议以重新部署或整理私有 GitLab 为基础，作为研发控制面：

- 代码仓库。
- Merge Request。
- 权限管理。
- GitLab Runner。
- CI/CD。
- 审计记录。

CI/CD 设计不应采用“每个 PR 都全量编译”的粗粒度方式。建议改成组件级、变更感知的 pipeline：

- 前端改动：触发 frontend lint、typecheck、unit test、UI build。
- 后端改动：触发 backend compile、unit test、API test、service image build。
- API contract 改动：同时触发前端契约检查与后端 API 测试。
- 共享模块改动：根据依赖关系触发受影响模块测试，必要时扩大到全量回归。
- `.gitlab-ci.yml` 或 pipeline 配置改动：触发 pipeline config validation / dry run。
- Kubernetes / Helm / deployment 配置改动：触发 manifest lint、Helm lint、staging deploy smoke test。
- release / main 分支：执行全量 build、全量测试和 staging smoke test。

这样 GitLab CI/CD 既是统一验证通道，又不会因为每个小改动都跑全量编译而拖慢团队。

部署环境建议使用阿里云 Kubernetes：

- Dev / Staging / Production 环境。
- 镜像部署。
- 自动化发布。
- Health check。
- Rollback。

### 2.3 AI Agent / Harness Engineering 方向

剩余重点不是只教 AI Coding，而是将 AI Agent 纳入完整 SDLC，并建立 Harness Engineering：

- Context Harness。
- Spec Harness。
- Test Harness。
- Review Harness。
- Deployment Harness。
- Governance Harness。
- Learning Harness。
- Agent Operating Files Harness。

其中需要特别强调：

- `CLAUDE.md`
- `AGENTS.md`
- `SOP.md`
- `governance/agent-permissions.md`
- `governance/review-gates.md`

这些 repo 级文件是 Agent 默认工作边界，不是普通说明文件。

权限原则需要明确为“开放发起、系统验证、策略门禁、受控部署”：

- 授权团队成员都可以让 Agent 创建 issue、补充需求、提出 Agent plan 或生成代码修改建议。
- Agent 生成的代码不得直接进入主分支，必须遵循 GitFlow、branch protection、Merge Request、Policy Gate、Merge Gate 和 approver 规则。
- CI/CD 是 Agent 产出的统一验证通道；测试、扫描、构建或 smoke test 未通过时，不得进入下一步。
- 部署权限需要与环境分级绑定：dev / staging 可以更自动化，production 必须保留人工审批和回滚责任人。
- 修改 `CLAUDE.md`、`AGENTS.md`、CI/CD pipeline、部署脚本、高风险模块或权限配置，应被视为治理级变更，必须进入 L2 / L3 review。

---

## 3. 当前已经起草的文件

| 文件 | 当前状态 | 用途 | 对应合约交付包 |
| --- | --- | --- | --- |
| `../nova-ai-native-sdlc-assessment-report.md` | 已起草 | 管理层评估报告：说明现况问题、目标架构、GitLab/K8S/CI/CD、AI Agent Harness 方向 | Readiness and Scope Pack / Governance and Final Pack |
| `phase-1-deliverables-index.md` | 已起草 | 第一阶段交付文件总索引 | 内部交付管理 |
| `current-delivery-workbench.md` | 已起草 | 当前交付推进工作台，记录已知信息、缺口和下一步 | 内部交付管理 |
| `client-delivery-status-and-weekly-log.md` | 已起草 | 客户可读的当前交付状态、Week 1-4 任务记录和后续资料缺口 | Readiness and Scope Pack / Training and Enablement Pack / Workflow Pack |

当前已经可以拿去继续扩写成客户可读版本的是：

1. `nova-ai-native-sdlc-assessment-report.md`
2. `client-delivery-status-and-weekly-log.md`
3. `01-readiness-and-scope-pack.md`
4. `03-workflow-pack.md`
5. `repo-files/CLAUDE.md`
6. `repo-files/AGENTS.md`

其中第 3 到第 6 项还需要继续生成。

---

## 4. 应交付给客户的文件包

### 4.1 Readiness and Scope Pack

合约要求：

- readiness notes。
- stakeholder interview summary。
- pilot scope definition。

建议实际交付文件：

| 文件 | 客户可见标题 | 当前状态 |
| --- | --- | --- |
| `01-readiness-and-scope-pack.md` | 《Readiness and Scope Pack：现况、范围与试点定义》 | 已起草 v0.1 |
| `../nova-ai-native-sdlc-assessment-report.md` | 《AI-Native SDLC 与研发基础设施现代化评估报告》 | 已起草 |

需要写入的内容：

- 当前基础建设分散的问题。
- GitLab / CI/CD / Kubernetes 目标状态。
- AI Coding 当前应作为受控 pilot，而不是全面自动化。
- pilot team 角色。
- 1-2 个 pilot repositories。
- pilot 成功标准。
- 不在本阶段处理的事项。

### 4.2 Training and Enablement Pack

合约要求：

- training materials。
- remote enablement sessions。
- session recordings，若有。

建议实际交付文件：

| 文件 | 客户可见标题 | 当前状态 |
| --- | --- | --- |
| `02-training-and-enablement-pack.md` | 《Training and Enablement Pack：培训与能力转移材料》 | 已起草 v0.1 |

建议培训主题：

- LLM-assisted development 基础工作方式。
- Prompt discipline。
- Repository context 使用方式。
- SDD/TDD workflow。
- Pull request review discipline。
- Risk control。
- 如何使用 `CLAUDE.md` 与 `AGENTS.md`。
- AI Agent 不能绕过 Spec、Test、Review、Approval。

### 4.3 Workflow Pack

合约要求：

- pilot workflow。
- SDD/TDD process notes。
- repository context guidance。
- specification template。
- review checklist。

建议实际交付文件：

| 文件 | 客户可见标题 | 当前状态 |
| --- | --- | --- |
| `03-workflow-pack.md` | 《Workflow Pack：AI-assisted SDLC Pilot 工作流》 | 已起草 v0.1 |
| `templates/feature-spec-template.md` | Feature Spec Template | 已起草 v0.1 |
| `templates/bugfix-spec-template.md` | Bug Fix Spec Template | 已起草 v0.1 |
| `templates/agent-plan-template.md` | Agent Plan Template | 已起草 v0.1 |
| `templates/review-checklist.md` | AI-assisted MR Review Checklist | 已起草 v0.1 |
| `repo-files/CLAUDE.md` | Claude Code 项目操作文件 | 已起草 v0.1 |
| `repo-files/AGENTS.md` | Codex / Agent 项目操作文件 | 已起草 v0.1 |
| `repo-files/SOP.md` | AI-assisted SDLC SOP | 已起草 v0.1 |

建议 workflow：

```text
Issue Intake
→ Spec
→ Test Planning
→ Agent Plan
→ LLM-assisted Implementation
→ MR
→ CI/Test
→ Policy / Merge Gate
→ Human Final Review if L2 / L3
→ Acceptance
→ Workflow Update / Learn
```

### 4.4 Pilot Execution Pack

合约要求：

- working pilot specification。
- test planning notes。
- LLM-assisted implementation notes。
- pull request / review traceability notes。

建议实际交付文件：

| 文件 | 客户可见标题 | 当前状态 |
| --- | --- | --- |
| `04-pilot-execution-pack.md` | 《Pilot Execution Pack：Multica 数字员工小队上线与试运行》 | 已起草 v0.1，可进入试运行 |

该文件必须等客户提供或确认以下资料后才能完整：

- pilot repo。
- pilot issue / feature / bug。
- acceptance criteria。
- 相关 MR / commit / pipeline 链接。
- test result。
- reviewer comments。

### 4.5 Governance and Final Pack

合约要求：

- LLM governance recommendations。
- permission principles。
- usage restrictions。
- risk controls。
- pilot result report。
- Phase 2 readiness memo。

建议实际交付文件：

| 文件 | 客户可见标题 | 当前状态 |
| --- | --- | --- |
| `05-governance-and-final-pack.md` | 《Governance and Final Pack：治理建议、Pilot 结果与 Phase 2 准备度》 | 部分内容可先写，最终版需等 pilot 后补 |
| `repo-files/governance/agent-permissions.md` | Agent Permission Principles | 已起草 v0.1 |
| `repo-files/governance/review-gates.md` | Review Gates and Risk Controls | 已起草 v0.1 |

可立即先写的内容：

- Agent 读写权限原则。
- 禁止访问生产数据、密钥、客户隐私数据。
- 高风险模块必须进入 L2 / L3 审批。
- MR 必须包含测试、影响范围和回滚说明。
- AI 输出必须通过 CI/CD、Policy Gate 和 Merge Gate；只有 L2 / L3 或例外需要 human final review / deep review。

必须等 pilot 后才能完成的内容：

- pilot result report。
- agent failure modes。
- adoption observations。
- Phase 2 readiness memo。

---

## 5. 当前优先生成的客户文件

当前已可整理为客户交付草案的文件如下：

### 5.1 《AI-Native SDLC 与研发基础设施现代化评估报告》

状态：已起草。

文件：

`../nova-ai-native-sdlc-assessment-report.md`

用途：

- 给管理层说明当前问题。
- 说明为什么需要 GitLab + CI/CD + Kubernetes。
- 说明 AI Coding 不能脱离 SDLC。
- 引出 Harness Engineering、`CLAUDE.md`、`AGENTS.md`。

### 5.2 《Readiness and Scope Pack：现况、范围与试点定义》

状态：已起草 v0.1。

文件：

`01-readiness-and-scope-pack.md`

用途：

- 对齐合约 A.3 的 Readiness and Scope Pack。
- 明确 pilot team、pilot repo、pilot workflow、成功标准。
- 作为 kickoff 后第一份正式交付。

### 5.3 《Workflow Pack：AI-assisted SDLC Pilot 工作流》

状态：已起草 v0.1。

文件：

`03-workflow-pack.md`

用途：

- 对齐合约 A.3 的 Workflow Pack。
- 定义从 issue 到 spec、test、Agent plan、MR、review、learn 的完整流程。
- 搭配模板和 repo-files 使用。

### 5.4 `CLAUDE.md` / `AGENTS.md` 设置包

状态：已起草 v0.1。

文件：

- `repo-files/CLAUDE.md`
- `repo-files/AGENTS.md`
- `repo-files/SOP.md`
- `repo-files/governance/agent-permissions.md`
- `repo-files/governance/review-gates.md`
- `repo-files/governance/agent-cli-policy.md`

用途：

- 把 Harness Engineering 落到 pilot repo。
- 固化 Agent 默认上下文、边界、测试命令、审批规则。
- 作为客户工程团队实际使用的文件。

### 5.5 《流程、组织与工程基础建设改造建议》

状态：已起草 v0.1。

文件：

`06-process-organization-infrastructure-transformation.md`

用途：

- 说明 Jenkins、Kubernetes、GitLab CI/CD 的正确边界。
- 强调真正的 CI/CD 是从 issue / branch / MR / pipeline / deploy / rollback / audit 的完整控制链。
- 给出组织从部门流水线转向 AI-assisted delivery squad 的改造建议。
- 说明 Multica 数字员工小队应按上下文和工程控制点拆分。
- 补充 work workflow、IM / 群组权限限制、Cloud Agent Runtime、预算治理和 Agent + ML 的组合定位。

---

## 6. 客户系统内证据入口

为了把第一阶段交付做完整，接下来不需要把客户内部资料复制到本地文件包，而是需要在交付包中记录客户私有 GitLab / Multica 的统一入口、证据类别、owner 和索引方式。

### 6.1 组织与角色

证据来源：

- executive sponsor / day-to-day owner / product owner / technical owner / pilot owner / reviewers / pilot engineers 可由客户项目群组、GitLab 权限、Multica 任务参与记录确认。

用途：

- 完成 stakeholder interview summary。
- 明确审批和 Review 责任。
- 写入 Readiness and Scope Pack。

### 6.2 Pilot repository

证据来源：

- FWA 正式 repo、技术栈、pipeline job、测试命令、MR / CI / staging trace 以客户私有 GitLab 为事实来源。
- 代码结构说明。
- 当前分支策略。
- 当前测试命令。
- 当前部署方式。
- 是否允许放入 `CLAUDE.md`、`AGENTS.md`、`SOP.md`。

用途：

- 完成 repository context guidance。
- 生成真实可用的 `CLAUDE.md` 和 `AGENTS.md`。
- 生成 Workflow Pack。

### 6.3 当前工程流程

需要：

- issue tracking 工具和流程。
- 当前 PR / MR 流程。
- 当前 code review 规则。
- 当前 CI/CD 流程。
- 当前 staging / sandbox 环境。
- 当前测试实践。
- 当前 release / deployment 流程。

用途：

- 完成 workflow review。
- 确认哪些流程需要先标准化。
- 避免交付文件写成空泛建议。

### 6.4 Pilot use case

需要：

- 一个真实 feature、bug fix 或 refactor task。
- 业务背景。
- acceptance criteria。
- 风险边界。
- 预期测试。
- 谁负责最终验收。

用途：

- 完成 working pilot specification。
- 完成 test planning notes。
- 完成 pilot execution trace。

### 6.5 工具与访问

需要：

- GitLab / repo 访问。
- issue tracker 访问。
- CI/CD context。
- staging / sandbox 访问。
- approved AI tools。
- Claude / Codex / IDE / LLM 账号。
- token 或 compute capacity。

用途：

- 运行受控 pilot。
- 记录 pipeline / MR / review traceability。
- 完成 Pilot Execution Pack。

### 6.6 培训安排

需要：

- 培训对象名单。
- session 时间。
- 是否允许录影。
- 是否需要中文或中英双语材料。
- 客户最想先训练的工具：Claude Code、Codex、Cursor、Copilot 或其他。

用途：

- 完成 Training and Enablement Pack。
- 留存 completion evidence。

---

## 7. 已先完成的 v0.1 文件

不需要更多客户资料、已先整理完成的文件：

1. `01-readiness-and-scope-pack.md` 的初稿。
2. `03-workflow-pack.md` 的通用版。
3. `templates/feature-spec-template.md`。
4. `templates/bugfix-spec-template.md`。
5. `templates/agent-plan-template.md`。
6. `templates/review-checklist.md`。
7. `repo-files/CLAUDE.md` 的通用版。
8. `repo-files/AGENTS.md` 的通用版。
9. `repo-files/SOP.md` 的通用版。
10. `repo-files/governance/agent-permissions.md` 的通用版。
11. `repo-files/governance/review-gates.md` 的通用版。
12. `repo-files/governance/agent-cli-policy.md` 的 Agent CLI / Policy Gate 风险分级版。
13. `04-pilot-execution-pack.md` 的 Multica 数字员工小队上线版。
14. `06-process-organization-infrastructure-transformation.md` 的流程、组织与工程基础建设改造建议。

这些文件可以先作为 v0.1 交付草案。后续不是重新确认是否存在 repo，而是从客户私有 GitLab / Multica 持续补入执行证据。

---

## 8. 必须等资料到位后才能完成的文件

以下文件不能完全凭空写，否则会变成没有证据的交付：

| 文件 | 依赖资料 |
| --- | --- |
| `04-pilot-execution-pack.md` | 已起草 v0.1；需持续补 Multica 小队任务、pilot issue、MR、pipeline、review、测试结果 |
| `05-governance-and-final-pack.md` 的最终版 | pilot 执行结果、失败模式、客户采用情况、Phase 2 讨论结果 |
| final pilot report | pilot 实际结果、指标、客户反馈、下一阶段建议 |
| Phase 2 readiness memo | 是否有足够 workflow、权限、测试、repo context 和组织配合继续扩展 |

---

## 9. 当前建议行动

建议现在先做三件事：

1. 把 `nova-ai-native-sdlc-assessment-report.md` 作为第一份客户评估报告继续润色成可发版本。
2. 把 `01-readiness-and-scope-pack.md`、`02-training-and-enablement-pack.md`、`03-workflow-pack.md` 作为 Week 1-3 的客户交付草案。
3. 把 `04-pilot-execution-pack.md` 作为 Multica 数字员工小队上线 / 试运行的客户交付草案。
4. 把 `06-process-organization-infrastructure-transformation.md` 作为流程、组织与基础建设改造建议草案。
5. 把 `CLAUDE.md` / `AGENTS.md` / `SOP.md` / governance 文件作为 Harness Engineering 的 repo 级交付物草案。

Pilot 执行证据持续到位后，再补：

```text
05-governance-and-final-pack.md
final pilot report
Phase 2 readiness memo
```
