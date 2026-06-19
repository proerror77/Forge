# 暖哇科技 / NOVA 第一阶段交付文件清单

> 对应 SOW：Operation Forge 90-Day LLM-Assisted Engineering Workflow Pilot
>
> 依据：已发出合约 PDF `/Users/proerror/Downloads/operation-forge-nova-services-agreement-lawyer-final-vi.pdf`
>
> 合约客户名称：`Nova Technology International Limited / 暖哇科技國際有限公司`
>
> 用途：整理第一阶段需要交付的文件、材料、repo 配置与完成证据。
>
> 版本：v1.0 closeout

---

## 1. 第一阶段交付范围

根据当前 SOW，第一阶段不是交付完整生产级 Agent OS，也不是承诺完成生产环境自动化上线，而是交付一个 90 天受控 pilot：

```text
Readiness → Workflow Design → Training → Controlled Pilot → Governance / Final Report
```

交付重点是帮助暖哇 / NOVA 建立一条可治理、可验证、可复制的 AI-assisted engineering workflow。交付内容应围绕以下五个包组织：

1. Readiness and Scope Pack
2. Training and Enablement Pack
3. Workflow Pack
4. Pilot Execution Pack
5. Governance and Final Pack

---

## 2. 总体交付包结构

第一阶段客户交付包整理为以下目录：

```text
clients/nova/deliverables/
├── phase-1-deliverables-index.md
├── 01-readiness-and-scope-pack.md
├── 02-training-and-enablement-pack.md
├── 03-workflow-pack.md
├── 04-pilot-execution-pack.md
├── 05-governance-and-final-pack.md
├── 06-process-organization-infrastructure-transformation.md
├── sow-progress-and-next-week-plan.md
├── final-pilot-report-and-sow-closeout-memo.md
├── evidence-index.md
├── sensitive-access-risk-register.md
├── templates/
│   ├── feature-spec-template.md
│   ├── bugfix-spec-template.md
│   ├── agent-plan-template.md
│   ├── review-checklist.md
│   └── pilot-retro-template.md
└── repo-files/
    ├── CLAUDE.md
    ├── AGENTS.md
    ├── SOP.md
    └── governance/
        ├── agent-permissions.md
        ├── review-gates.md
        └── agent-cli-policy.md
```

其中 `01` 到 `05` 是对客户说明和总结用的交付文件；`templates/` 和 `repo-files/` 是进入 pilot repo 使用的操作文件。

---

## 3. SOW 对应交付清单

| SOW 交付包 | 应交付内容 | 对应交付文件 |
| --- | --- | --- |
| Readiness and Scope Pack | readiness notes、stakeholder interview summary、pilot scope definition | `01-readiness-and-scope-pack.md` |
| Training and Enablement Pack | training materials、remote enablement sessions、session recording index | `02-training-and-enablement-pack.md` |
| Workflow Pack | pilot workflow、SDD/TDD process notes、repository context guidance、specification template、review checklist | `03-workflow-pack.md`、`templates/`、`repo-files/CLAUDE.md`、`repo-files/AGENTS.md` |
| Pilot Execution Pack | approved pilot specification、test planning notes、LLM-assisted implementation notes、pull request / review traceability notes、Multica 数字员工小队上线记录 | `04-pilot-execution-pack.md`、`templates/agent-plan-template.md` |
| Process / Organization / Infrastructure Transformation | 流程改造、组织改造、GitLab CI/CD、Jenkins / Kubernetes 定位、Multica 小队运行建议 | `06-process-organization-infrastructure-transformation.md` |
| Governance and Final Pack | LLM governance recommendations、permission principles、usage restrictions、risk controls、pilot result report、Phase 2 readiness memo | `05-governance-and-final-pack.md`、`repo-files/governance/` |

---

## 4. 已完成文件

| 文件 | 当前作用 | 对应交付包 |
| --- | --- | --- |
| `../nova-ai-native-sdlc-assessment-report.md` | 研发基础设施、CI/CD、Kubernetes、AI Agent Harness 现况评估与目标架构说明 | Readiness and Scope Pack / Governance and Final Pack |
| `phase-1-deliverables-index.md` | 第一阶段交付文件总索引 | SOW Closeout |
| `01-readiness-and-scope-pack.md` | 现况、范围、FWA pilot 定义与 readiness 记录 | Readiness and Scope Pack |
| `02-training-and-enablement-pack.md` | Week 2-3 培训、手动演练、多 Agent 考核与 enablement 材料 | Training and Enablement Pack |
| `03-workflow-pack.md` | AI-assisted SDLC、GitFlow、CI/CD、MR、Review、Multica 工作流 | Workflow Pack |
| `04-pilot-execution-pack.md` | Multica 数字员工小队上线、pilot execution、GitLab traceability | Pilot Execution Pack |
| `05-governance-and-final-pack.md` | Agent 权限、Policy Gate、L0-L3 风险分级、最终报告框架 | Governance and Final Pack |
| `06-process-organization-infrastructure-transformation.md` | 流程、组织与工程基础建设改造建议；明确 Jenkins / Kubernetes / GitLab CI/CD 的边界 | Transformation Recommendations |
| `sow-progress-and-next-week-plan.md` | SOW 当前完成度与结案状态 | SOW Closeout |
| `final-pilot-report-and-sow-closeout-memo.md` | 按签约 SOW Exhibit A 判断本阶段可结案，并记录管理层 closeout 沟通已完成 | Final Pilot Report / SOW Closeout |
| `evidence-index.md` | 客户私有 GitLab / Multica 的统一证据入口、证据类别与 owner 说明 | Evidence Index |
| `sensitive-access-risk-register.md` | token、cookie、AK/SK、内网 IP、内部 URL 外显风险与处置建议 | Governance / Security |

当前交付包已覆盖 SOW Exhibit A 所列 Readiness、Training、Workflow、Pilot Execution、Governance and Final Pack。客户私有 GitLab / Multica 中的执行证据不复制到本地交付包，只通过 `evidence-index.md` 记录统一入口、证据类别与 owner；token、cookie、AK/SK、内网 IP、内部 URL 等敏感信息不记录真实值，只在 `sensitive-access-risk-register.md` 中记录风险类别与处置建议。本阶段可按 Current Services 交付完成处理。

---

## 5. 文件内容覆盖情况

### 5.1 `01-readiness-and-scope-pack.md`

用途：确认第一阶段 pilot 的背景、范围和边界。

覆盖内容：

- 客户现况摘要。
- 基础设施分散问题。
- 当前 CI/CD、部署、测试、Review、AI 工具使用状态。
- stakeholder interview summary。
- pilot team、pilot repo、technical owner、business owner。
- pilot 成功标准。
- 不在本阶段处理的事项。

### 5.2 `02-training-and-enablement-pack.md`

用途：整理培训和能力转移材料。

覆盖内容：

- 培训目标。
- 培训对象。
- 培训主题清单。
- Session 安排。
- LLM-assisted development 工具使用规范。
- Prompt discipline。
- SDD/TDD 基础流程。
- Review discipline。
- 风险控制和常见错误。
- 录像或会议记录索引。

### 5.3 `03-workflow-pack.md`

用途：定义 pilot 工作流。

覆盖内容：

- Issue intake 流程。
- Spec 编写流程。
- Agent plan 审核流程。
- LLM-assisted implementation 流程。
- MR / Review 流程。
- Test planning 流程。
- Acceptance 流程。
- Workflow update / Learn 回写流程。
- GitLab CI/CD 与 Review gate 的关系。
- `CLAUDE.md`、`AGENTS.md` 如何被加载和使用。

### 5.4 `04-pilot-execution-pack.md`

用途：记录真实 pilot 执行过程、Multica 数字员工小队上线和执行证据。

覆盖内容：

- approved pilot specification。
- test planning notes。
- Agent 执行计划。
- LLM-assisted implementation notes。
- 相关 MR / commit / pipeline 链接。
- Review 记录。
- 测试结果。
- 风险与人工审批记录。
- pilot 中发现的问题。
- 下一轮 workflow 修正建议。

当前判断：

- FWA 正式 repo 与 GitLab 位于客户私有部署中。
- Week 2 手动演练记录已位于客户私有 GitLab。
- Week 3 学员多 Agent 考核结果已到位。
- Multica 数字员工小队已进入运作；执行证据位于客户私有 GitLab / Multica。

### 5.5 `05-governance-and-final-pack.md`

用途：交付治理建议、pilot 结果和后续扩展准备度判断。

覆盖内容：

- LLM governance recommendations。
- Agent permission principles。
- usage restrictions。
- risk controls。
- 高风险模块处理原则。
- Prompt、输出、工具调用、MR 的审计建议。
- pilot result report。
- Phase 2 readiness memo。
- 是否建议扩展到更多 repo / team。

---

## 6. Repo 级操作文件

第一阶段除了报告类文件，还应交付一组可以放进 pilot repo 的操作文件。这些文件是 Harness Engineering 的核心。

| 文件 | 用途 |
| --- | --- |
| `repo-files/CLAUDE.md` | Claude Code / Claude 类 Agent 默认读取的项目上下文与执行规则 |
| `repo-files/AGENTS.md` | Codex / 多 Agent 工作流默认读取的项目级指令 |
| `repo-files/SOP.md` | 工程师与 Agent 共用的 AI-assisted SDLC 操作流程 |
| `repo-files/governance/agent-permissions.md` | Agent 权限、禁止事项、风险分级与审批节点 |
| `repo-files/governance/review-gates.md` | Spec、测试、MR、Policy Gate、Merge Gate、部署前门禁 |
| `repo-files/governance/agent-cli-policy.md` | Agent CLI、Tool Broker、Sandbox、Policy Gate 与 L0-L3 风险分级 |

`CLAUDE.md` 与 `AGENTS.md` 应至少包含：

- 项目背景和 pilot 范围。
- 技术栈与架构边界。
- 可修改与禁止修改的目录。
- 高风险模块清单。
- 必须执行的测试命令。
- MR 描述要求。
- 何时可 L0 / L1 自动化，何时必须 L2 / L3 人工审批。
- 密钥、客户数据、生产数据和隐私数据禁区。

---

## 7. 模板类交付物

建议模板统一放在 `templates/`：

| 模板 | 用途 |
| --- | --- |
| `feature-spec-template.md` | 新功能需求进入 Agent 前的标准输入 |
| `bugfix-spec-template.md` | Bug fix 的上下文、复现、期望行为、验收标准 |
| `agent-plan-template.md` | Agent 执行前先输出计划、影响文件和风险点 |
| `review-checklist.md` | L2 / L3 或例外场景下的人类 final review / deep review |
| `pilot-retro-template.md` | Pilot 完成后复盘问题、规则和测试缺口 |

---

## 8. 不属于第一阶段承诺的内容

为避免交付范围被扩大，第一阶段不应被表述为承诺以下事项：

- 不承诺生产环境上线或生产部署 ownership。
- 不承诺 24/7 支持、SLA、事故响应或代管运营。
- 不承诺大型微服务重构、数据库迁移或架构重写。
- 不承诺企业全面 rollout。
- 不承诺完整闭环 AI Agent 系统实施。
- 不承诺源代码交付、技术托管或 repository ownership transfer。
- 不承诺生产力提升、收入增长、成本下降或软件质量改善等商业结果。

第一阶段的正确表述是：

> 交付培训、工作流设计、受控 pilot 支持、治理建议、能力转移和最终 pilot 报告。

---

## 9. 交付完成状态

当前不再需要补齐 SOW 内交付物；以下内容均已完成或已合理提供：

1. `01-readiness-and-scope-pack.md`。
2. `02-training-and-enablement-pack.md`。
3. `03-workflow-pack.md`。
4. `04-pilot-execution-pack.md`。
5. `05-governance-and-final-pack.md`。
6. `06-process-organization-infrastructure-transformation.md`。
7. `final-pilot-report-and-sow-closeout-memo.md`。
8. `evidence-index.md`。
9. `sensitive-access-risk-register.md`。

---

## 10. 当前下一步

当前下一步不是新增 SOW 内交付，而是行政收尾：

1. 提供客户版交付包。
2. 保留客户收件确认。
3. 归档客户私有 GitLab / Multica evidence source。
4. 如客户提出新范围，另行书面确认。
