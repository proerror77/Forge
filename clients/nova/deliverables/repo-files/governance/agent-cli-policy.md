# Agent CLI, Policy Gate, and Human Accountability

## Core Principle

Human 不一定要做每个 PR 的人工 review；Human 应该做最终责任 review、风险审批和规则设计。

更准确的分工是：

```text
Agent 全面执行
System 全面验证
Policy 自动判断风险
Human 只处理例外与最终责任
```

但不能理解成：

```text
Agent 拿到所有 CLI 权限
→ 自己改代码
→ 自己测试
→ 自己 merge
→ 自己 deploy production
```

这会失控。

正确做法是：

```text
Agent 可以调用 CLI
但 CLI 必须被包进受控的 Workflow / Sandbox / Policy Gate 里
```

最推荐的一句话设计原则：

> Agent 可以全面接管执行，但不能全面接管授权。

目标架构应是：

```text
Agent-executed
Policy-gated
Human-accountable
Git-audited
```

---

## 1. Recommended Control Flow

```text
Issue / Spec
→ Planner Agent
→ Coding Agent
→ Agent Sandbox
   ├─ git
   ├─ test
   ├─ build
   ├─ docker
   └─ local validation
→ Pull Request / Merge Request
→ CI Gate
   ├─ lint
   ├─ typecheck
   ├─ unit test
   ├─ integration test
   ├─ docker build
   ├─ secret scan
   ├─ dependency scan
   └─ policy check
→ Reviewer Agent
→ Fix Agent Loop
→ Merge Gate
   ├─ L0 / L1 → auto merge
   ├─ L2 → human final review
   └─ L3 → human deep review
→ Build Image
→ Push Registry
→ GitOps Deploy
→ Dev / Staging auto
→ Production risk-based approval
```

---

## 2. Tool Broker Pattern

Agent 可以调用 CLI，但不能直接持有裸权限。

Recommended path:

```text
Agent
→ Tool Broker
→ Policy Check
→ Ephemeral Runner / Sandbox
→ CLI
→ Audit Log
```

Do not allow:

```text
Agent
→ production AK/SK
→ aliyun CLI
→ modify production resources
```

---

## 3. CLI Permission Boundaries

Agent may use these commands through a Tool Broker / Sandbox:

- `git checkout -b agent/<issue>`
- `git commit`
- `gh pr create` / `glab mr create`
- `npm test` / `pnpm test`
- `cargo test`
- `go test`
- `docker build`
- `kubectl diff`
- `helm template`
- `terraform plan`
- read-only `aliyun` query commands

Agent must not automatically execute:

- direct push to `main` or any protected branch.
- merge high-risk PR / MR.
- `kubectl apply` against production.
- `helm upgrade` against production.
- `terraform apply` against production.
- destructive or modifying `aliyun` commands against production resources.
- read production secrets.
- modify GitHub Actions / GitLab CI workflow without governance review.
- modify RAM / IAM permissions.

---

## 4. Risk Levels

### L0: Fully Automatic

Examples:

- docs.
- README.
- comments.
- formatting.
- test completion.
- non-core UI copy.

Allowed:

- Agent writes change.
- Agent opens PR / MR.
- CI passes.
- AI review passes.
- auto merge.
- auto deploy to dev / staging.

### L1: Automatic Execution + Automatic Merge

Examples:

- small bugfix.
- small CRUD.
- non-sensitive API.
- small frontend component.
- internal tool.

Conditions:

- diff under 300 lines.
- changed files under 8.
- no migration.
- no auth, payment, security, infra, production, or deployment change.
- CI all passed.
- AI reviewer has no critical finding.
- policy pass.

### L2: Agent Completes, Human Final Review

Examples:

- database migration.
- API contract change.
- core business logic.
- order state.
- permission boundary.
- multi-service call.

Agent may complete:

- implementation.
- tests.
- PR / MR.
- CI fixes.
- review-comment fixes.

Human final review means:

- approve or reject.
- confirm release window.
- confirm rollback plan.
- accept final business responsibility.

Human final review does not mean line-by-line review of every PR.

### L3: Agent Assists Only

Examples:

- auth.
- payment.
- security.
- CI/CD workflow.
- Terraform.
- Kubernetes production config.
- RAM / IAM.
- secrets.
- large refactor.
- production database.

Required:

- CODEOWNER review.
- Tech Lead review.
- manual merge.
- production manual approval.

---

## 5. Human Responsibility

Human should retain:

1. Spec definition.
2. Risk rule definition.
3. L2 / L3 approval.
4. Production approval.
5. Incident handling.
6. Agent policy updates.
7. Final business accountability.

Recommended role split:

```text
Human = Product Owner + Architect + Risk Owner
Agent = Engineer Worker
CI / Policy = Judge
Merge Bot = Executor
```

Final target:

```text
Agent handles 80%-90% execution.
CI / Policy handles 80% validation.
Human handles 10%-20% high-risk judgment.
```

