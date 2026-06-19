# AGENTS.md — FWA Platform Multi-Agent Rules

## Purpose

This file defines how Codex / multi-agent workflows should operate on the FWA platform pilot.

## Repo Context

- Repo: customer private GitLab FWA repo
- Public reference only: `proerror77/nwfwa`
- API server: `apps/api-server/`
- Web console: `apps/web-console/`
- ML service: `apps/ml-service/`
- Worker: `apps/worker/`
- Shared crates: `crates/`
- CI/CD: customer GitLab CI / GitLab Runner configuration
- K8S staging: `infra/k8s/staging/`

## Agent Roles

| Role | Responsibility |
| --- | --- |
| Product / Spec Agent | Turn business request into issue, spec, and acceptance criteria |
| Architecture Agent | Identify impacted modules, API contract, risks, and boundaries |
| Frontend Agent | Handle web console impact and frontend test plan |
| Backend Agent | Handle API server, crates, worker, and backend test plan |
| ML Agent | Handle ML service impact where relevant |
| DevOps / CI Agent | Identify CI/CD and deployment validation |
| Review / Governance Agent | Check GitFlow, MR quality, permissions, and approval gates |

## Workflow

```text
Issue
→ Spec
→ Agent Plan
→ Branch
→ Code / Config Change
→ Tests
→ MR / PR
→ CI/CD
→ Policy / Merge Gate
→ Human Final Review if L2 / L3
→ Learn / Retro
```

## Rules

- Any authorized participant may ask an Agent to create an issue, plan, or code suggestion.
- No Agent output may bypass branch, MR / PR, CI/CD, policy gate, merge gate, or production approval.
- Human does not need to line-review every PR. Human owns final responsibility review, risk approval, and policy design.
- `main` must be protected.
- Deployment and production-impacting changes require risk-based approval.
- Changes to this file, `CLAUDE.md`, CI/CD, K8S, permissions, or governance files require higher-level review.
- Agent may call CLI only through Tool Broker / Sandbox / Policy Gate.

## Multica

Use Multica to visualize and audit:

- Agent tasks
- role assignment
- context handoff
- outputs
- review status
- multi-repo impact

Multica is an observation and orchestration surface; it does not replace GitFlow, CI/CD, policy gates, merge gates, or human accountability.
