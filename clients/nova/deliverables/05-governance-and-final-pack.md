# NOVA Governance and Final Pack

> 客户：Nova Technology International Limited / 暖哇科技國際有限公司
>
> 对应 SOW：Operation Forge 90-Day LLM-Assisted Engineering Workflow Pilot
>
> 当前日期：2026-06-17
>
> 当前状态：治理框架 v1；最终结案判断见 `final-pilot-report-and-sow-closeout-memo.md`

---

## 1. 当前结论

本文件可作为本阶段 Governance and Final Pack 的治理部分。当前执行证据、MR / CI / staging trace 已在客户私有 GitLab / Multica 中留存；最终结案判断、管理层 closeout 议程和本阶段是否完成，另见 `final-pilot-report-and-sow-closeout-memo.md`。

当前交付的是治理框架 v1：

> Agent 可以全面接管执行，但不能全面接管授权。正确形态应是 Agent-executed、Policy-gated、Human-accountable、Git-audited。

换句话说：

- Agent 全面执行。
- System 全面验证。
- Policy 自动判断风险。
- Human 只处理例外与最终责任。

但这不代表 Agent 可以直接拿到所有 CLI 权限、自己改代码、自己测试、自己 merge、自己 deploy production。Agent 可以调用 CLI，但 CLI 必须被包进受控的 Workflow / Sandbox / Policy Gate。

---

## 2. 治理目标

第一阶段治理目标不是建立完整生产级 Agent OS，而是让 NOVA 团队形成一条可审计、可复制、可逐步扩展的 AI-assisted delivery workflow。

治理重点包括：

1. 明确 Agent 的执行权限与授权边界。
2. 明确 GitLab issue / branch / MR / CI/CD / Merge Gate / deployment 的控制链。
3. 明确 L0 / L1 / L2 / L3 风险分级与人工介入条件。
4. 明确 repo 级规则文件如何约束 Agent 行为。
5. 明确 production 权限、secrets、RAM / IAM、Kubernetes prod config 等高风险区域不可被裸权限自动化。
6. 明确 token、cookie、AK/SK、内网 IP、内部 URL 和 CI/CD secret 不进入对外交付文件，只保留在客户受控系统并进行访问治理。

---

## 3. 推荐控制流

```text
Issue / Spec
  ↓
Planner Agent
  ↓
Coding Agent
  ↓
Agent Sandbox
  ├─ git
  ├─ test
  ├─ build
  ├─ docker
  └─ local validation
  ↓
Pull Request / Merge Request
  ↓
CI Gate
  ├─ lint
  ├─ typecheck
  ├─ unit test
  ├─ integration test
  ├─ docker build
  ├─ secret scan
  ├─ dependency scan
  └─ policy check
  ↓
Reviewer Agent
  ↓
Fix Agent Loop
  ↓
Merge Gate
  ├─ L0 / L1 → auto merge
  ├─ L2 → human final review
  └─ L3 → human deep review
  ↓
Build Image
  ↓
Push Registry
  ↓
GitOps Deploy
  ↓
Dev / Staging auto
  ↓
Production risk-based approval
```

---

## 4. Human Final Review 定义

Human final review 不应被定义为每个 PR 逐行 code review。

更合理的定义是：

1. 是否符合业务目标。
2. 是否触碰高风险区域。
3. 是否需要生产审批。
4. 是否接受这个版本进入 release。
5. 出事谁负责、如何回滚。

逐行代码检查、格式检查、测试覆盖、静态分析、安全扫描、依赖扫描、policy 判断，应尽量由 CI、AI reviewer、static analysis、test coverage、security scan 和 Policy Gate 承接。

Human 重点负责责任、边界、风险、架构和业务语义。

---

## 5. 权限分级

### L0：完全自动

适用范围：

- docs。
- README。
- 注释。
- 格式化。
- 测试补全。
- 非核心 UI 文案。

条件：

- CI 通过。
- Policy Gate 通过。
- 不触碰敏感路径。

### L1：自动执行 + 自动合并

适用范围：

- 小型 bugfix。
- 小型 CRUD。
- 非敏感 API。
- 小型前端组件。
- 内部工具。

建议条件：

- diff 小于 300 lines。
- changed files 小于 8。
- 无 migration。
- 无 auth / payment / security。
- 无 infra / prod / deploy 修改。
- CI 全过。
- AI reviewer 无 critical finding。
- Policy Gate 通过。

### L2：Agent 做完，人类 final review

适用范围：

- 数据库 migration。
- API contract change。
- 核心业务逻辑。
- 订单状态。
- 权限边界。
- 多服务调用。

Agent 可以完成实现、测试、MR、修 CI、修 review comment。Human 只做 approve / reject、确认上线窗口和 rollback plan。

### L3：Agent 只能辅助，不能自动合并

适用范围：

- auth。
- payment。
- security。
- CI/CD workflow。
- Terraform。
- Kubernetes production config。
- RAM / IAM。
- secrets。
- large refactor。
- 生产数据库。

这些必须经过 CODEOWNER review、Tech Lead review、manual merge 和 production manual approval。

---

## 6. CLI 使用原则

Agent 可以调用 CLI，但不能直接持有 production 裸权限。

推荐路径：

```text
Agent → Tool Broker → Policy Check → Ephemeral Runner / Sandbox → CLI → Audit Log
```

允许通过受控 workflow 调用：

- `git checkout -b agent/xxx`
- `git commit`
- `gh pr create` / `glab mr create`
- `npm test` / `pnpm test` / `cargo test` / `go test`
- `docker build`
- `kubectl diff`
- `helm template`
- `terraform plan`
- `aliyun` 查询类命令

不应自动执行：

- `git push main`
- high-risk PR / MR 自动合并。
- `kubectl apply` production。
- `helm upgrade` production。
- `terraform apply` production。
- 删除或修改生产云资源。
- 读取 production secrets。
- 未经 review 修改 CI/CD workflow。
- 修改 RAM / IAM 权限。

详细规则见 `repo-files/governance/agent-cli-policy.md`。

---

## 7. Repo 级规则文件

NOVA 的 FWA pilot repo 建议至少落地以下文件：

| 文件 | 用途 |
| --- | --- |
| `CLAUDE.md` | Claude Code / Claude Agent 的 repo 级上下文、边界、测试命令、禁止事项 |
| `AGENTS.md` | Codex / multi-agent 工作流规则、任务拆解、handoff 和审计要求 |
| `SOP.md` | 工程师与 Agent 共用的 AI-assisted SDLC 操作流程 |
| `governance/agent-permissions.md` | Agent 权限、禁止事项、审批节点 |
| `governance/review-gates.md` | Spec、Test、MR、Policy Gate、Merge Gate、Deploy Gate |
| `governance/agent-cli-policy.md` | Tool Broker、Sandbox、CLI allowlist、L0-L3 风险分级 |

---

## 8. Sensitive Access Governance

本阶段观察到群组、调试上下文、GitLab / Multica trace 或 CI/CD 过程中可能出现 token、cookie、API key、内网 IP、服务入口和内部 URL。

治理原则：

1. 不在交付文件中记录真实 token、cookie、AK/SK、password、session、内网 IP 或完整 URL。
2. 若敏感资料曾在群组或截图中外显，应由客户 technical owner 执行 rotation / revoke。
3. CI/CD 凭证应收敛到 GitLab protected / masked variables 或客户 secret manager。
4. Agent 不应直接持有 production credential；所有 CLI 调用必须通过 Tool Broker / Sandbox / Policy Gate。
5. 交付文件只记录风险类别、证据入口、owner、处置建议和状态。

详细记录见 `sensitive-access-risk-register.md`。

---

## 9. Final Pack 完成状态

controlled pilot 与数字员工小队已进入运作；以下内容已通过客户私有 GitLab / Multica evidence source、管理层 closeout 沟通和本交付包完成索引：

1. Pilot issue 清单。
2. GitLab issue / branch / MR / pipeline / review / staging evidence 的统一入口和索引方式。
3. Multica 小队任务记录。
4. L0 / L1 / L2 / L3 风险分类结果。
5. Agent 成功执行事项。
6. Agent 失败或需要人工介入事项。
7. CI/CD 与测试缺口。
8. 权限和审计缺口。
9. 组织流程缺口。
10. Readiness judgment。
11. 敏感访问治理处置结果，包括 token rotation、secret 收敛、Agent CLI 权限边界和内部入口外显处理。

---

## 10. 后续扩展准备度判断框架

如双方后续另行书面确认扩大范围，是否适合继续扩展应依据以下条件判断。本节仅为 readiness judgment，不代表本 SOW 自动包含后续实施：

| 条件 | 判断方式 |
| --- | --- |
| GitLab workflow 是否稳定 | issue、branch、MR、CI/CD、review、merge gate 可重复执行 |
| Multica 小队是否可审计 | 每个任务可回溯到 issue、Agent plan、MR、pipeline、review |
| Repo 级规则是否生效 | `CLAUDE.md` / `AGENTS.md` / SOP 被实际使用并持续更新 |
| CI/CD 是否足够细分 | 前端、后端、API contract、deployment 变更可分别触发对应验证 |
| Policy Gate 是否有效 | L0 / L1 / L2 / L3 分类可解释，并能阻止高风险自动化 |
| Human review 是否聚焦 | Human 处理最终责任、风险审批和例外，而不是重复低价值逐行检查 |
| Sensitive access 是否收敛 | token、cookie、AK/SK、内网 IP、内部 URL 不再进入群组、repo、CI log 或 Agent 上下文 |

---

## 11. 当前对客户建议说法

> 本阶段已形成 governance v1，并且 Multica 数字员工小队已进入运作。相关 issue、MR、CI/CD、staging trace 保存在客户私有 GitLab / Multica 中，交付文件只记录统一入口和证据索引方式。群组或调试上下文中出现的 token、内部 IP、访问入口等不复制到交付包，而是作为敏感访问风险进行 rotation、收敛和治理。本阶段 SOW 可按交付完成处理；任何后续更大范围实施、生产级系统、企业 rollout 或托管运营，均需另行书面约定。
