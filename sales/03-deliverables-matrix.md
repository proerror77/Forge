# Operation Forge — 交付物矩阵

> 每个阶段会交付什么、用于什么、哪些是进入下一阶段的判断依据。

---

## Phase 1 — Training + SDD/TDD Pilot（Month 1-3）

| 交付物 | 形式 | 用途 | 下阶段门槛 |
|--------|------|------|-----------|
| 现况诊断报告 | PDF，8–12 页 | 管理层理解现况与主要瓶颈 | ✅ |
| AI Readiness Scorecard | 评分表 + PDF 摘要 | 判断客户适合 AI 助手、流程型 Agent、跨部门数位员工，还是企业级 Agent OS | ✅ |
| 架构差距分析 | PDF，4–6 页 | 明确现状与目标状态之间的差距 | ✅ |
| Pilot 范围与成功标准 | Markdown + PDF 摘要 | 选定最适合的真实 pilot 场景、边界和验收标准 | ✅ |
| 数据资产地图 / 权限与风险初评 | Markdown + PDF 摘要 | 梳理关键数据位置、owner、质量、权限边界和高风险动作 | ✅ |
| Company Queryability / 闭环机会清单 | Markdown + PDF 摘要 | 识别信息不可读、流程未闭环、人力中间件和 Token ROI 缺口 | ✅ |
| Pilot Workflow 配置 | Repo 配置 + Runbook | 在 pilot repo 内建立可运行工作流 | — |
| Context System 配置 | `.claude/CLAUDE.md`（Repo 文件） | 让 AI 理解项目背景、架构约束与禁止修改模块 | — |
| AI Coding SOP v1 | `SOP.md`（Repo 文件）+ 流程图 | 第一版作业规范，工程师直接在 repo 里查阅 | — |
| Prompt / Spec 模板包 | `specs/` 目录（Repo 文件） | 标准化高频任务输入方式 | — |
| Review Pipeline 配置 | `.github/workflows/`（Repo 配置） | AI review 与人工 review 协同；含 boundaries gate | — |
| Pilot 成效报告 | PDF + 数据摘要 | 判断 pilot 是否值得扩大 | ✅ |
| **Governance Framework v1** | `governance/` 目录（4 个 Repo 文件） | 建立 AI 使用边界、权限与审计要求；被 CLAUDE.md 引用，每次 AI 启动自动加载 | ✅ |
| 培训包 | `training/` 目录 + Slides | 第一轮能力转移 | — |
| 能力转移清单 | `training/skill-checklist.md` + `onboarding-runbook.md` + `self-assessment.md` | 工程师能力评估与自评；客户可自行运行，不依赖顾问 | ✅ |

---

## Phase 2 — AI-Assisted Delivery System + Agent System Design（Month 4-6）

| 交付物 | 形式 | 用途 | 下阶段门槛 |
|--------|------|------|-----------|
| 交付系统审查报告 | PDF / 项目摘要 | 复盘真实工作流中的风险、质量问题、治理缺口和经验教训 | — |
| Governance Framework 更新版 | `governance/` 目录更新（Redline + 说明） | 根据真实项目迭代治理规则 | — |
| Agent System Design | Markdown + 架构图 | 定义 workspace、工具、权限、审批、审计和评估机制 | ✅ |
| Adoption Scorecard | 自动化脚本（每周从 git + GitHub API 拉取数据） | 跟踪团队采用进度与成熟度；指标：AI-assisted commits 占比、Review gate 通过率、Spec 覆盖率、平均 PR 周期 | — |
| 改进建议 | 优先级说明 | 明确下一阶段优化顺序 | ✅ |

---

## Phase 3 — Agent OS Pilot Implementation（Month 6-9）

| 交付物 | 形式 | 用途 |
|--------|------|------|
| Agent OS Pilot Workflow | Repo 配置 + Runbook | 面向选定 use case 的受控工作流 |
| Approval and Audit Model | Markdown + 配置说明 | 人工审批规则、审计日志预期和异常处理 |
| Agent Behavior Review | PDF + 案例记录 | 复盘输出质量、越权风险、错误模式 |
| Agent OS Readiness Package | PDF + checklist | 判断是否适合扩大 rollout |
| Capability Transfer Report | PDF | 明确客户可独立运营和仍需支持的范围 |

---

## Optional Phase 4 — Managed Agent OS Retainer（Month 10-15）

| 交付物 | 形式 | 用途 |
|--------|------|------|
| Agent OS Health Review | PDF / Markdown | 检查 workflow、权限、审计日志和错误案例 |
| Governance Update | Changelog | 根据实际使用情况更新权限、审批、数据边界 |
| Minor Workflow Adjustment Log | Changelog | 记录既有 workflow 的小范围调整 |
| Quarterly Roadmap Review | PDF / roadmap | 调整 Agent OS 扩展路线 |

---

> **边界说明**
> 六个系统是完整目标架构，不代表 Phase 1 会一次性交付全部六项。
> Phase 1 的核心目标：优先落地 1–2 套关键系统，跑通一个真实 pilot，并建立 Governance Framework v1。
>
> **交付物形态说明**
> Phase 1 的核心交付物以 **Repo 文件**为主（不是 PDF），直接存在客户 repo 里，工程师打开就能用。
> PDF 报告保留用于管理层决策（诊断报告、Pilot 成效报告）。
> Governance Framework v1 以 `governance/` 目录形式交付，被 `CLAUDE.md` 引用，每次 AI 启动自动加载。
