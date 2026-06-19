# Agent Permission Principles

## Principle

Open initiation, system verification, policy-gated merge, controlled deployment.

Authorized team members may ask Agent tools to create issues, draft specs, propose plans, generate code suggestions, run allowed CLI commands through a Tool Broker, and prepare MR / PR updates.

Human 不一定要做每个 PR 的人工 review；Human 应该做最终责任 review、风险审批和规则设计。

The operating split is:

```text
Agent 全面执行
System 全面验证
Policy 自动判断风险
Human 只处理例外与最终责任
```

No Agent may bypass GitFlow, MR / PR, CI/CD, policy gates, merge gates, or deployment approval.

## Allowed

- Read repository context.
- Draft issue / PRD-lite.
- Draft Agent Plan.
- Propose code changes on a branch.
- Draft tests.
- Draft MR / PR description.
- Draft documentation updates.
- Run allowed CLI commands through Tool Broker / Sandbox.
- Fix CI failures when policy allows.
- Update PR / MR based on CI and reviewer feedback.

## Restricted

Requires policy gate or human approval depending on risk level:

- CI/CD changes.
- K8S / deployment changes.
- auth / permission changes.
- scoring / audit logic changes.
- production data access.
- secrets / credentials handling.
- broad refactors.
- changes to `CLAUDE.md`, `AGENTS.md`, SOP, or governance files.

## Prohibited

- Direct push to protected branches.
- Production deployment without production approver.
- Direct production CLI access outside Tool Broker / Sandbox.
- `terraform apply`, `kubectl apply`, `helm upgrade`, or destructive cloud commands against production.
- Reading production secrets.
- Exposing secrets or customer data to unapproved tools.
- Deleting audit evidence.
- Changing scope without issue / spec update.

## Risk Levels

| Level | Automation | Human Role |
| --- | --- | --- |
| L0 | Agent may execute, CI / policy may auto merge | No routine human PR review |
| L1 | Agent may execute and auto merge if policy passes | Human handles exceptions |
| L2 | Agent executes implementation and fixes | Human final review and accountability |
| L3 | Agent assists only | Human deep review, manual merge, production approval |
