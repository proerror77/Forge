# TODOS — Operation Forge

> 来自 CEO Review 2026-04-20 的延迟项目

---

## P2 — Stage 2 目标

### Spec-Driven 模板包

**What:** 将 `training/six-systems-playbook.md` 里的 Harness 和 Context System 章节重新组织为标准化的 specs/ 目录结构。

**Why:** 客户工程师需要一个标准化的功能开发流程：每个功能有 spec.md（要做什么）、plan.md（怎么做）、status.md（做到哪了）。这是当前行业最成熟的 AI-native 开发模式。

**Pros:** 客户工程师学一次，终身受益；可复制到所有项目。

**Cons:** 需要客户团队改变工作习惯；有一定采用摩擦。

**Context:** 内容已在 `training/six-systems-playbook.md` 的 Harness 和 Context System 章节，只是标准化结构。参考：Red Hat 的 "Vibes, specs, skills, agents" 框架。

**Effort:** S（人工 ~1天 / CC ~20分钟）

**Priority:** P2

**Target Stage:** Stage 2

---

## P2 — Stage 1 交付前

### Review Pipeline 加入 governance boundaries gate

**What:** 在 `.github/workflows/` 里加一个检查：如果 PR 修改了 `governance/boundaries.md` 里列出的路径，自动标记为需要人工审批。

**Why:** `governance/boundaries.md` 目前是 advisory 文档，没有强制执行机制。AI 修改了禁止修改的模块，现在没有自动拦截。治理规则如果不能执行，就只是建议。

**Pros:** 把治理从"文档"变成"系统"；防止 AI 越权修改高风险模块。

**Cons:** 需要客户 repo 有 GitHub Actions；需要维护 boundaries.md 的路径列表。

**Context:** 这是 Governance-as-Code 交付物的配套机制。没有这个 gate，`governance/boundaries.md` 的价值大打折扣。

**Effort:** S（人工 ~4小时 / CC ~15分钟）

**Priority:** P2

**Depends on:** Governance-as-Code 交付物（Stage 1）
