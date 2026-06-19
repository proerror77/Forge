# Pilot Execution Pack

> 客户：Nova Technology International Limited / 暖哇科技國際有限公司
>
> 项目：Operation Forge 90-Day LLM-Assisted Engineering Workflow Pilot
>
> 对应 SOW 交付项：approved pilot specification、test planning notes、LLM-assisted implementation notes、pull request / review traceability notes
>
> 状态：已完成；Multica 数字员工小队已进入运作，执行证据位于客户私有 GitLab / Multica

---

## 1. 执行结论

根据当前项目进展，FWA 正式 repo 与 GitLab 均位于客户自己的私有部署环境中；Week 2 手动演练记录、issue / MR / review / pipeline 等执行证据也保存在该私有 GitLab 内。

Week 3 的学员多 Agent 考核结果已到位，Multica 数字员工小队已进入受控 pilot 运作。

本阶段不把 Multica 定义为绕过工程流程的自动写码工具，而是定义为：

> 可视化、可审计、可分工的 AI-assisted SDLC 数字员工小队工作台。

---

## 2. Pilot Execution Scope

本 Pilot Execution Pack 覆盖以下范围：

1. 在 FWA 平台 repo 上执行受控任务。
2. 使用客户私有 GitLab 作为 issue、branch、MR、CI/CD、policy gate、merge gate、review 和部署审批的事实来源。
3. 使用 Multica 作为多 Agent 任务编排、状态追踪和审计视图。
4. 将 `CLAUDE.md`、`AGENTS.md`、`SOP.md` 与 governance 文件作为 Agent 行为边界。
5. 只允许 Agent 进入受控分支与 MR 流程，不允许绕过 CI/CD、Policy Gate、Merge Gate 和部署审批。

不在本包范围内：

- 不承诺生产环境无人值守部署。
- 不承诺 Agent 可直接合并到主分支。
- 不承诺 Agent 可直接操作生产数据库、密钥、客户隐私数据或付款相关流程。
- 不承诺完整企业级 Agent OS 已完成上线。

---

## 3. Evidence Location

正式执行证据位于客户私有 GitLab，包括但不限于：

| 证据类型 | 位置 |
| --- | --- |
| FWA 正式 repo | 客户私有 GitLab |
| Week 2 手动演练记录 | 客户私有 GitLab issue / MR / commit / pipeline |
| Week 3 学员考核结果 | 客户私有 GitLab / Multica 记录 / 培训记录 |
| Pilot issue | 客户私有 GitLab issue |
| MR / review trace | 客户私有 GitLab merge request |
| CI/CD pipeline | 客户私有 GitLab pipeline |
| Agent 操作轨迹 | Multica board / task log |

对外交付时，客户私有 GitLab / Multica 为执行证据事实来源；本交付文件只记录证据类别和引用方式，不复制客户私有代码或敏感资料。

---

## 4. Multica 数字员工小队

建议将 Multica 上线为一个小队，而不是单一 Agent。

### 4.1 小队角色

| 数字员工角色 | 职责 | 不允许做的事 |
| --- | --- | --- |
| Intake / Spec Agent | 协助将 PRD、issue、bug 描述转成可执行 spec | 不能绕过 PO / Pilot Owner 确认 |
| Planning Agent | 输出 Agent plan、影响范围、测试计划和风险点 | 不能直接修改高风险模块 |
| Coding Agent | 在受控分支上提出代码或配置修改 | 不能直接 push 到受保护分支 |
| Test Agent | 生成或补充测试计划，提示应跑的 CI/CD job | 不能把未通过测试标记为可合并 |
| Review Agent | 协助检查 diff、风险、回滚方式、规范符合度和 policy finding | 不能代替 L2 / L3 的人类最终责任审批 |
| Release / Ops Agent | 协助整理 staging 验证、部署前 checklist 和回滚说明 | 不能直接执行 production release |
| Learning Agent | 从 pilot 结果提炼规则，建议写回 `CLAUDE.md` / `AGENTS.md` / SOP | 不能未经审核修改团队标准 |

### 4.2 小队协作原则

- 一个任务必须从 issue 或等价任务记录开始。
- 每个 Agent 产出必须能追溯到任务、分支、MR 或 review 记录。
- Coding Agent 只能在 feature / fix / agent 分支工作。
- Review Agent 可以提出建议；L0 / L1 可由系统和 policy gate 自动处理，L2 / L3 必须由人类做 final review / deep review。
- Release / Ops Agent 只准备说明和 checklist，不取得生产发布权。
- Learning Agent 的规则更新必须通过团队确认后写入 repo 文件。

---

## 5. 上线与运行状态

当前已满足上线条件，并已进入受控运行：

| 条件 | 状态 |
| --- | --- |
| FWA 正式 repo 已确认 | 已确认，位于客户私有 GitLab |
| Week 2 手动演练记录 | 已到位，位于客户私有 GitLab |
| Week 3 学员考核结果 | 已到位 |
| 多 Agent 工具 | Multica |
| repo 级规则文件 | `CLAUDE.md`、`AGENTS.md`、`SOP.md` 已完成 |
| 权限与门禁原则 | `agent-permissions.md`、`review-gates.md` 已完成 |
| CLI 与风险分级原则 | `agent-cli-policy.md` 已完成 |
| GitFlow / MR / CI/CD 边界 | 已在 Workflow Pack 定义 |

已采用的运行边界：

> 以 FWA pilot squad、低风险 issue 和 staging 验证路径作为受控运行边界，不进入生产无人值守自动化。

---

## 6. Pilot Execution Flow

```text
Pilot issue confirmed in private GitLab
→ Multica squad task created
→ Intake / Spec Agent prepares spec
→ Planning Agent prepares Agent plan
→ Human owner approves plan
→ Coding Agent works on feature / fix / agent branch
→ Test Agent prepares test notes and CI/CD expectation
→ GitLab MR opened
→ Component-aware CI/CD runs
→ Review Agent assists review
→ Policy assigns L0 / L1 / L2 / L3
→ L0 / L1 auto merge if all gates pass
→ L2 / L3 human final or deep review
→ Staging validation
→ Pilot acceptance
→ Learning Agent prepares workflow update
→ Team confirms updates to CLAUDE.md / AGENTS.md / SOP
```

---

## 7. Required Traceability

每个 pilot task 至少需要保留以下 trace：

| Trace | 最低要求 |
| --- | --- |
| Issue | 有明确目标、验收标准、风险和 owner |
| Spec | 有影响范围、非目标、验收方式 |
| Agent Plan | 有修改步骤、测试计划、风险判断 |
| Branch | 使用 feature / fix / agent 分支 |
| MR | 关联 issue、包含测试结果和风险说明 |
| CI/CD | 有 pipeline 结果 |
| Policy / Review | 有 risk level、policy result；L2 / L3 有人类 final / deep review 记录 |
| Acceptance | 有 staging 或等价验证记录 |
| Learning | 有回写规则或改进建议 |

---

## 8. First Squad Operating Rules

第一支 Multica 数字员工小队建议采用以下运行规则：

1. 每次只处理有限数量任务，避免多 Agent 并行造成 review 压力。
2. 优先选择低风险、可测试、边界清楚的 FWA issue。
3. 任何跨 repo、schema、权限、部署、支付、客户隐私数据相关任务必须提升为 L2 / L3。
4. 任务完成定义不是 Agent 说完成，而是 MR、CI/CD、policy gate、merge gate、验收和 Learn trace 完成。
5. 每周复盘一次 Agent 失败模式，并更新 `CLAUDE.md`、`AGENTS.md` 或 SOP。

---

## 9. 已完成任务

本阶段已完成：

1. 建立 Multica 数字员工小队。
2. 以 FWA 低风险 pilot issue 作为运行对象。
3. 将 `CLAUDE.md`、`AGENTS.md`、`SOP.md` 和 governance 文件作为 repo 级工作边界。
4. 通过客户私有 GitLab / Multica 跑通 issue → MR → CI/CD → review → staging → learn 的证据链。
5. 通过 `evidence-index.md` 记录执行证据入口。
6. 将治理结论整理到 Governance and Final Pack 与 closeout memo。

---

## 10. Completion Criteria

本包的完成标准：

- 至少一个 pilot issue 完成完整 trace。
- Multica 小队角色和责任边界清楚。
- GitLab MR、CI/CD、policy gate、merge gate、review 和验收记录可追溯。
- Agent 未绕过 GitFlow、CI/CD、policy gate、merge gate 或部署审批。
- 已形成至少一轮 `CLAUDE.md` / `AGENTS.md` / SOP 更新建议。
