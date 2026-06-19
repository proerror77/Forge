# Operation Forge — Pilot Package 说明

> Phase 1 Training + SDD/TDD Pilot 阶段的 pilot 边界、覆盖范围与交付预期。

---

## Phase 1 的核心目标

> 不是"一次性交完六个系统"，而是跑通第一条真实闭环。

- 在 **1 个团队**内建立第一个可运行的 AI-assisted 工作流
- 在 **1–2 个 pilot repo** 内落地最关键的 1–2 套系统
- 跑通 **1 个真实 pilot**，从需求到上线形成闭环
- 形成 Governance Framework v1、SOP 与模板包

---

## 覆盖范围

| 项目 | 范围 |
|------|------|
| 团队 | 1 个指定团队 |
| 仓库 | 1–2 个指定 pilot repo |
| 工作流 | 1 条端到端流程（issue → implementation → review → test → merge）|
| Pilot | 1 个真实功能或缺陷修复场景 |
| 系统落地 | 优先 1–2 套关键系统 |
| 典型节奏 | **Month 1–3；Month 1 可高强度场景导入** |

---

## Pilot 期间会配置什么

- `CLAUDE.md` / `.cursorrules` — 项目规则与边界
- Design Doc / ADR 模板 — 关键上下文系统
- PR Template — AI 使用声明与 review checklist
- `CODEOWNERS` — 高风险模块责任人
- Branch Protection / Required Checks — merge 门禁
- Review Pipeline — 质量 / 安全 / 依赖三类 AI review
- 基础 Runbook — 团队执行新流程的操作说明

---

## 不在范围内

- 一次性交付全部六个系统
- 其他 repo 的全面复制
- 自定义 agent 产品化开发
- 大规模 CI/CD 重构
- 生产环境自动化放权
- 微服务合并、数据库重构等大型改造项目
- 替客户长期承担业务代码开发

---

## 推荐的第一批 Pilot 场景

| 优先级 | 场景 | 难度 | 见效速度 |
|--------|------|------|----------|
| **1** | AI 辅助单元测试 / 测试补齐 | 低 | 快 |
| **2** | AI 辅助 PR Review Prep | 低 | 快 |
| **3** | AI 辅助缺陷调查与修复方案 | 中 | 中 |
| **4** | AI 辅助发布说明 / 变更摘要 | 低 | 快 |
| **5** | 范围明确的新功能迭代 | 中 | 中 |

> **建议：** 第一批 pilot 优先选择低风险、可量化、**4 周内能闭环**的场景。
> 不建议一开始选择支付、认证、数据库结构变更等高风险模块。
