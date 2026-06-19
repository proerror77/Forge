# 暖哇科技 / NOVA 第一阶段交付状态与周任务记录

> 对应合约：Operation Forge 90-Day LLM-Assisted Engineering Workflow Pilot
>
> 周期起点：2026-05-25
>
> 文件用途：整理当前可交付给客户的文件、已完成工作、每周任务发布与后续工作重点。
>
> 版本：v0.1

---

## 1. 当前可以交付给客户的内容

### 1.1 可作为客户交付初稿的文件

| 文件 | 建议客户标题 | 当前状态 | 交付用途 |
| --- | --- | --- | --- |
| `../nova-ai-native-sdlc-assessment-report.md` | 《AI-Native SDLC 与研发基础设施现代化评估报告》 | 已起草，可继续润色后交付 | 说明现况问题、目标架构、GitLab / CI/CD / K8S、AI Agent Harness、权限与工作流改造 |
| `client-delivery-status-and-weekly-log.md` | 《第一阶段交付状态与周任务记录》 | 已起草 | 向客户说明目前已做工作、正在推进事项、下一步上线安排 |
| `sow-progress-and-next-week-plan.md` | 《SOW 当前进度与剩余工作判断》 | 已起草 | 明确前三周 v0.1 交付、数字员工小队运作与后续组织 / workflow 改造重点 |
| `04-pilot-execution-pack.md` | 《Pilot Execution Pack：Multica 数字员工小队上线与试运行》 | 已起草 v0.1 | 承接 Week 2 / Week 3 证据到位后的 pilot execution 与数字员工小队上线 |
| `05-governance-and-final-pack.md` | 《Governance and Final Pack：治理框架与最终报告框架》 | 已起草治理框架 v0.1 | 先交付 Agent 权限、Policy Gate、L0-L3 风险分级；最终报告待 pilot 后补齐 |
| `06-process-organization-infrastructure-transformation.md` | 《流程、组织与工程基础建设改造建议》 | 已起草 v0.1 | 说明 GitLab CI/CD、Jenkins、Kubernetes、组织流程和 Multica 小队的改造建议 |

### 1.2 目前不建议直接发客户，但可作为内部管理依据的文件

| 文件 | 当前用途 | 原因 |
| --- | --- | --- |
| `phase-1-deliverables-index.md` | 第一阶段交付文件总索引 | 偏内部交付规划，适合我们自己管理 SOW 对应文件 |
| `current-delivery-workbench.md` | 当前交付推进工作台 | 包含内部判断、缺口和下一步生产顺序，适合内部使用 |

### 1.3 可交付但需标注证据入口的文件

| 文件 | 对应 SOW 交付包 | 当前状态 | 交付口径 |
| --- | --- | --- | --- |
| `01-readiness-and-scope-pack.md` | Readiness and Scope Pack | 已起草 v0.1 | stakeholder / owner / access evidence 可由客户群组成员、GitLab 权限和统一入口说明承接 |
| `02-training-and-enablement-pack.md` | Training and Enablement Pack | 已起草 v0.1 | 学员名单即客户群组与参与者名单；session / 录像只需记录客户系统入口或索引 |
| `03-workflow-pack.md` | Workflow Pack | 已起草 v0.1 | 实际测试命令、pipeline job 位于客户 GitLab repo；交付文件只记录位置和引用方式 |
| `04-pilot-execution-pack.md` | Pilot Execution Pack | 已起草 v0.1，数字员工小队已进入运作 | MR / CI / staging trace 位于客户私有 GitLab / Multica；交付时提供一个入口地址和 evidence index 即可 |
| `05-governance-and-final-pack.md` | Governance and Final Pack | 治理框架 v0.1 已起草 | 最终版重点不是补执行证据，而是提炼失败模式、组织流程改造、Phase 2 readiness |
| `repo-files/CLAUDE.md` | Workflow Pack / Harness Engineering | 已起草 v0.1 | 已改为以客户私有 GitLab FWA repo 为正式来源；测试命令以 repo 内配置为准 |
| `repo-files/AGENTS.md` | Workflow Pack / Harness Engineering | 已起草 v0.1 | 已写入多 Agent、Multica、GitFlow、CI/CD gate、审批边界 |
| `repo-files/SOP.md` | Workflow Pack / Training | 已起草 v0.1 | 已写入 AI-assisted SDLC 操作流程；仍需结合客户实际 MR 流程微调 |
| `repo-files/governance/agent-cli-policy.md` | Governance / Agent Runtime | 已起草 v0.1 | 已写入 Agent CLI、Tool Broker、Sandbox、Policy Gate 与 L0-L3 风险分级 |

---

## 2. 当前对客户可说明的阶段成果

截至目前，可对客户说明的成果如下：

1. 已完成第一轮现况评估，确认当前主要问题不只是缺少 CI/CD，而是研发组织、权限、部署和工作流仍围绕传统部门流水线运作。
2. 已形成建议方向：以私有 GitLab 作为研发控制面，以阿里云 Kubernetes 作为部署环境，以 CI/CD 作为统一验证通道。
3. 已明确 CI/CD 不应采用每次 PR 全量编译，而应采用组件级、变更感知 pipeline：
   - 前端变更跑前端 lint / typecheck / test / build。
   - 后端变更跑后端 compile / unit test / API test / service build。
   - API contract 变更同时验证前后端契约。
   - K8S / Helm / deployment 变更跑 manifest / Helm lint 和 staging smoke test。
   - release / main 分支再执行全量验证。
4. 已明确 Agent 权限模型：开放发起、受控合并、受控部署。
   - 授权团队成员都可以让 Agent 创建 issue、补充需求、提出 Agent plan 或生成代码修改建议。
   - 所有代码变更必须通过 GitFlow、Merge Request、branch protection、CI/CD 和 review gate。
   - 生产发布必须保留人工审批和回滚责任人。
5. 已明确第一阶段需要落地的 Harness Engineering 文件：
   - `CLAUDE.md`
   - `AGENTS.md`
   - `SOP.md`
   - `governance/agent-permissions.md`
   - `governance/review-gates.md`
6. 已确认 FWA 正式 repo 与 GitLab 位于客户私有部署环境，Week 2 手动演练记录也保存在该环境中。
7. 已确认 Week 3 学员多 Agent 考核结果到位，Multica 数字员工小队已进入运作。
8. 已根据本周群组与蒋臻 P2P 讨论补充流程、组织与基础建设改造判断：Jenkins 和 Kubernetes 不应被等同于 CI/CD，真正的 CI/CD 应落在 GitLab issue / branch / MR / pipeline / deployment / rollback / audit 的完整控制链。
9. 已补充 work workflow 改造判断：Agent 不只用于 coding，也应逐步承接会议、日程、群组、信息摘要、任务分发、GitLab issue 与 CI/CD 状态回收等工作流，但必须处理 IM / 群组机器人权限限制与 fallback。
10. 已补充 Cloud Agent Runtime 判断：如需让 Agent 成为数字员工，应建立阿里云受控运行环境、预算边界、权限边界、资源申请与审计机制。

---

## 3. 每周任务发布与工作记录

### Week 1：2026-05-25 至 2026-05-31

主题：现况理解、开发流程盘点、基础设施改造方向。

已发布 / 已推进任务：

1. 了解客户现有开发流程。
2. 盘点当前开发、测试、部署、Review、权限和 CI/CD 状态。
3. 判断当前主要瓶颈不是单点工具缺失，而是基础设施和组织工作流分散。
4. 建议重新建立开发基础设施，以 GitLab 作为研发控制面。
5. 建议将 CI/CD、部署权限、GitLab 权限、MR 审批和测试验证纳入统一工程流程。

阶段产出：

- 当前问题判断：缺少统一 CI/CD，且组织仍按部门职能流水线交接。
- 初步建议：重构为 AI-native software delivery workflow。
- 初步技术方向：GitLab + CI/CD + Kubernetes + Agent Harness。

证据位置：

- 当前 repositories 清单。
- 当前 issue / task 管理方式。
- 当前 CI/CD 或部署脚本。
- 当前 review / approval 流程。
- 当前 GitLab / Git 权限结构。

### Week 2：2026-06-01 至 2026-06-07

主题：基于客户 FWA 平台 repo 进行手动演练，建立从 PRD 到开发、测试、Review 的规范。

已发布 / 已推进任务：

1. 基于客户 FWA 平台 repo 进行一次手动 pilot 演练。
2. 用 coding agent 模拟从零开始的工作流：
   - PRD / issue 提出。
   - 需求澄清。
   - Agent plan。
   - 代码修改建议。
   - 测试规划。
   - MR / PR 准备。
   - Review 与验收。
3. 建立开发规范草案，明确 Agent 不应绕过 GitFlow、MR、CI/CD 和 Review。
4. 建立 `CLAUDE.md` / Agent 操作规则方向。
5. 明确团队需要一套 repo 级默认规则，而不是每次靠临时 prompt。

阶段产出：

- AI-assisted SDLC 流程雏形。
- `CLAUDE.md` / `AGENTS.md` 设置方向。
- Spec、Agent Plan、Review、Test 的流程要求。
- “开放发起、受控合并、受控部署”的权限原则。

证据位置：

- FWA 正式 repo、issue、MR、commit、pipeline、review 等记录位于客户私有 GitLab。
- 交付时应由客户或项目 owner 导出必要截图、链接或记录摘要。

### Week 3：2026-06-08 至 2026-06-14

主题：准备引入自动化；自动化前先考核学员是否理解并能使用多 Agent 完成多阶段计划。

已推进 / 计划任务：

1. 建立自动化前的能力检查标准。
2. 要求学员使用 Multica 或客户指定 multi-agent 工具，完成一个围绕 FWA 平台的多阶段计划。
3. 建议考题：《FWA Case Intake 风险说明与审核流增强》。
4. 多阶段计划至少应包含：
   - 目标定义。
   - Spec / issue 拆解。
   - Agent plan。
   - 代码或配置修改建议。
   - 测试规划。
   - Review 与风险说明。
   - Learn / retro。
5. 检查学员是否理解 GitFlow、MR、CI/CD gate 与部署权限边界。
6. 在通过能力检查后，再逐步引入更自动化的 Agent workflow。
7. 基于已到位的学员考核结果，准备将 Multica 上线为受控的数字员工小队。

计划产出：

- `templates/week-3-multi-agent-exercise-brief.md`。
- 学员能力检查表。
- Agent plan template。
- Review checklist。
- 自动化导入前 readiness checklist。

证据位置：

- Week 3 学员考核结果已到位。
- 相关记录应在客户私有 GitLab / Multica / 培训记录中索引。

### Week 4：2026-06-15 至 2026-06-21

主题：Multica 数字员工小队进入运作，并将已跑通的流程转为半自动化工作流和组织改造建议。

已完成 / 正在整理任务：

1. 建立第一支 Multica 数字员工小队，并进入运作。
2. 复盘 Week 3 多 Agent 演练结果。
3. 识别学员在 Spec、Agent Plan、Test、Review、GitFlow、CI/CD 理解上的改进点。
4. 将可重复流程写入 `CLAUDE.md`、`AGENTS.md`、`SOP.md`。
5. 将低风险 pilot issue、MR、CI/CD、staging trace 记录在客户私有 GitLab / Multica 中。
6. 按 L0 / L1 / L2 / L3 定义哪些步骤可自动化、哪些步骤需要 human final review 或 human deep review。
7. 验证 Agent CLI 只能通过 Tool Broker / Sandbox / Policy Gate 调用，不直接持有 production 裸权限。

计划产出：

- Training and enablement notes。
- Multi-agent exercise result summary。
- `CLAUDE.md` / `AGENTS.md` v0.1。
- AI-assisted SDLC SOP v0.1。
- `04-pilot-execution-pack.md` v0.1。
- `05-governance-and-final-pack.md` governance v0.1。
- Multica 数字员工小队试运行记录。

证据记录口径：

- 不复制客户内部名单、repo、pipeline、MR 或 staging 细节。
- 交付文件记录客户私有 GitLab / Multica 的统一入口、证据类别、owner 和索引方式。
- `CLAUDE.md` / `AGENTS.md` / SOP 的更新记录以客户 repo 内版本为准。

---

## 4. 当前下一步建议

建议立即整理并交付以下文件：

1. `01-readiness-and-scope-pack.md`
   - 已起草；用于交付 Week 1 的现况盘点、范围定义和 pilot 方向。
2. `03-workflow-pack.md`
   - 已起草；用于交付 Week 2 的手动演练流程和 AI-assisted SDLC 规范。
3. `02-training-and-enablement-pack.md`
   - 已起草；用于记录 Week 2 到 Week 4 的培训主题、学员任务和 session 证据。
4. `repo-files/CLAUDE.md`
   - 已起草；用于固化 Claude Code / Claude Agent 的 repo 规则。
5. `repo-files/AGENTS.md`
   - 已起草；用于固化 Codex / multi-agent 工作流规则。
6. `templates/agent-plan-template.md`
   - 已起草；用于 Week 3 多 Agent 多阶段计划训练。
7. `templates/review-checklist.md`
   - 已起草；用于 MR / PR review 和学员能力检查。
8. `04-pilot-execution-pack.md`
   - 已起草；用于承接 Multica 数字员工小队上线、pilot issue 执行和 GitLab traceability。

---

## 5. 后续需要整理的证据入口

由于 FWA 正式 repo 与 GitLab 位于客户私有部署中，后续交付重点不是再次确认是否存在，也不是复制客户内部资料，而是整理一个 evidence index：

1. Multica 小队任务记录。
2. GitLab issue / MR / commit / pipeline / review 链接或截图。
3. Week 2 手动演练记录摘要。
4. Week 3 学员考核结果摘要。
5. `CLAUDE.md` / `AGENTS.md` / SOP 在客户 repo 中的落地位置。
6. 第一轮 pilot issue 的验收与 Learn / retro 记录。

这些证据入口到位后，Week 1-4 的任务记录即可转成正式的 Training / Workflow / Pilot Execution 交付包。剩余工作重点是组织流程改造、基础 workflow 重构和 Governance / Final Pack 的结论化。
