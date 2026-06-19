# 暖哇科技 / NOVA Week 1-3 SOW 对照检查

> 对照依据：已发出合约 PDF `operation-forge-nova-services-agreement-lawyer-final-vi.pdf`
>
> 对照范围：2026-05-25 至 2026-06-14
>
> 结论用途：判断前三周是否已覆盖 SOW 范围，以及还需要补哪些交付文件。
>
> 版本：v0.1

---

## 1. 结论

前三周的工作方向与 SOW 基本一致，但不能直接说“前三周 SOW 已经全部完成”。

更准确的判断是：

> Week 1-3 已覆盖 SOW 中 discovery、readiness review、workflow design、pilot scope definition、training / enablement 的主要工作方向；但正式交付文件仍需整理成 Readiness and Scope Pack、Workflow Pack、Training and Enablement Pack，并补上可交付证据。

当前状态：

| 项目 | 状态 |
| --- | --- |
| SOW 工作范围是否覆盖 | 基本覆盖 |
| Week 1-3 周任务是否合理 | 合理 |
| 客户可读说明是否已有 | 部分已有 |
| SOW 指定交付包是否完整 | 尚未完整 |
| 是否可先发客户阶段说明 | 可以，但建议发“阶段状态 + 初稿”，不要宣称全部完成 |

---

## 2. SOW 时间线对照

SOW A.4 时间安排：

| SOW 时间 | 合约内容 | 当前对应 |
| --- | --- | --- |
| Week 1 | kickoff、discovery、readiness review | 已对应 Week 1：了解现有开发流程、盘点 CI/CD / 部署 / Review / 权限、识别基础设施分散问题 |
| Weeks 2-3 | workflow design、pilot scope definition | 已对应 Week 2-3：基于 FWA repo 手动演练、建立 AI-assisted SDLC、准备 Multica 多 Agent 考核 |
| Weeks 2-5 | training and enablement sessions | 已开始覆盖：Week 2 手动演练、Week 3 多 Agent 能力考核设计 |
| Weeks 4-10 | controlled pilot support | 尚未正式进入，需要客户确认 pilot issue / repo / MR 证据 |
| Weeks 10-12 | governance recommendations、final pilot report、Phase 2 readiness memo | 尚未到阶段，只能先准备治理原则 |

---

## 3. SOW Included Work 对照

SOW A.2 包含 5 类工作。

| SOW Included Work | 当前 Week 1-3 覆盖情况 | 判断 |
| --- | --- | --- |
| Discovery and readiness sessions | Week 1 已覆盖客户现有开发流程、CI/CD、部署、权限、组织流水线问题 | 已覆盖，但需整理 stakeholder / session notes |
| Review of workflow documents, repository context, issue tracking, CI/CD, testing, review practices | 已记录 FWA 平台、GitLab、CI/CD、K8S、测试与 Review 方向 | 部分覆盖，仍需客户提供 repo 路径、目录结构、现有 pipeline、测试命令 |
| Pilot workflow design | Week 2 已形成从 PRD / issue 到 Agent plan、测试、MR、Review 的手动演练路径 | 已覆盖方向，需形成正式 Workflow Pack |
| Training on LLM tools, prompt discipline, repository context, SDD/TDD workflow, review discipline, risk control | Week 2-3 已进入 coding agent / Multica / multi-agent 训练设计 | 部分覆盖，需整理 Training and Enablement Pack |
| Support for one designated team and one to two repositories | 已明确以 FWA 平台 repo 为切入点 | 方向覆盖，但仍需客户确认具体 repo、团队成员、权限 |

---

## 4. SOW Deliverables 对照

SOW A.3 要求 5 个交付包。

| SOW Deliverable | 当前文件 / 内容 | 状态 | 下一步 |
| --- | --- | --- | --- |
| Readiness and Scope Pack | `nova-ai-native-sdlc-assessment-report.md`、`client-delivery-status-and-weekly-log.md`、`01-readiness-and-scope-pack.md` | 已起草 v0.1 | 补 stakeholder / owner / repo 访问确认 |
| Training and Enablement Pack | `02-training-and-enablement-pack.md`、Week 2 手动演练记录、Week 3 Multica 考题 | 已起草 v0.1 | 补 session / 学员 / 录像记录 |
| Workflow Pack | `03-workflow-pack.md`、templates、repo-files、AI-assisted SDLC、GitFlow、CI/CD、MR、Review、Multica 考题 | 已起草 v0.1 | 补客户实际测试命令、branch protection、reviewer 设置 |
| Pilot Execution Pack | FWA 正式 repo、Week 2 手动演练记录、Week 3 学员考核结果均已到位，证据位于客户私有 GitLab / Multica | 已起草 v0.1，可进入试运行 | 使用 `04-pilot-execution-pack.md` 承接 Multica 数字员工小队上线与 pilot trace |
| Governance and Final Pack | 已有开放发起、受控合并、受控部署；CLAUDE / AGENTS / governance 方向 | 早期草案 | Week 4 后形成治理文件；最终版需 pilot 结果 |

---

## 5. Week 1-3 当前可交付材料

### 可以先交付客户

| 文件 | 用途 |
| --- | --- |
| `../nova-ai-native-sdlc-assessment-report.md` | 管理层评估报告：说明现况、目标架构、CI/CD、GitLab、K8S、Agent Harness |
| `client-delivery-status-and-weekly-log.md` | 周任务状态说明：记录 Week 1-3 已做事项和 Week 4 计划 |
| `templates/week-3-multi-agent-exercise-brief.md` | Week 3 Multica 多 Agent 考核题 |

### 不建议直接作为正式客户交付

| 文件 | 原因 |
| --- | --- |
| `current-delivery-workbench.md` | 内部工作台，包含缺口和操作规划 |
| `phase-1-deliverables-index.md` | 内部交付索引，偏管理用途 |

---

## 6. 目前缺口

前三周在 SOW 层面已经可以形成 v0.1 交付包；后续重点是把客户私有 GitLab / Multica 中的证据持续索引进交付包：

1. `01-readiness-and-scope-pack.md`（已起草 v0.1）
   - stakeholder interview summary。
   - readiness notes。
   - pilot scope definition。
   - FWA 平台 repo / team / owner。
   - 正式 repo 位于客户私有 GitLab。

2. `02-training-and-enablement-pack.md`（已起草 v0.1）
   - Week 2 手动演练内容。
   - Week 3 Multica 考核安排。
   - 学员名单与考核结果摘要。
   - session 时间与是否录像。
   - training materials index。

3. `03-workflow-pack.md`（已起草 v0.1）
   - FWA 平台 AI-assisted SDLC workflow。
   - GitFlow / branch / MR / CI/CD gate。
   - 前端 / 后端 / API contract / deployment pipeline 分流。
   - Spec template、Agent plan template、review checklist。

4. `repo-files/CLAUDE.md` 和 `repo-files/AGENTS.md`（已起草 v0.1）
   - 作为 Workflow Pack 的 repo-level 操作文件。
   - 需要填入客户私有 GitLab 中的 FWA repo 结构、测试命令、禁止修改范围、CI/CD 要求。

5. `04-pilot-execution-pack.md`（已起草 v0.1）
   - Multica 数字员工小队上线。
   - Pilot issue / MR / CI/CD / Review trace。
   - Week 4-5 小队试运行记录。

---

## 7. 需要客户或项目侧补充的信息

为了把 Week 1-4 交付包做扎实，需要持续留存：

1. 客户私有 GitLab 中 FWA repo 的证据索引或截图。
2. 前端目录、后端目录、部署配置目录。
3. 当前分支规则：是否有 `main`、`develop/staging`、`feature/*`、`fix/*`、`release/*`、`hotfix/*`。
4. 当前 CI/CD pipeline job 名称和触发条件。
5. 当前测试命令：前端、后端、API、部署配置分别怎么跑。
6. Week 2 手动演练 issue / MR / commit / review 记录摘要。
7. Week 3 参与 Multica 考核的学员名单与结果摘要。
8. Multica 数字员工小队上线后的第一轮任务记录。

---

## 8. 建议表述

对内可以说：

> 前三周工作内容已基本对齐 SOW，但正式交付包还需要整理。

对客户建议说：

> 第一阶段前三周已完成 discovery / readiness review、workflow design 与 training / enablement。FWA 正式 repo 与 Week 2 演练记录位于客户私有 GitLab，Week 3 学员多 Agent 考核结果已到位。下一步将以 Multica 数字员工小队进入受控试运行，并通过 issue、spec、Agent plan、测试、MR、CI/CD、Review gate 与 Learn trace 形成 Pilot Execution Pack。
