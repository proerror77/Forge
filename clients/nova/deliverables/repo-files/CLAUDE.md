# CLAUDE.md — FWA Platform Agent Operating Guide

## Project

FWA platform pilot repo: customer private GitLab FWA repo.

Public reference only: `proerror77/nwfwa`. The official source of truth for pilot execution, issues, branches, MRs, CI/CD, review, and evidence is the customer's private GitLab deployment.

Primary areas:

- API server: `apps/api-server/`
- Web console: `apps/web-console/`
- ML service: `apps/ml-service/`
- Worker: `apps/worker/`
- Shared Rust crates: `crates/`
- CI/CD: customer GitLab CI / GitLab Runner configuration
- K8S staging: `infra/k8s/staging/`
- Docs: `docs/`

## Operating Rules

- Start from an issue, PRD-lite, or approved task.
- Produce an Agent Plan before modifying code.
- Do not push directly to `main`.
- Use feature / fix / agent branches and open an MR / PR.
- Include test results, risk, and rollback notes in the MR / PR.
- Human does not need to line-review every PR; human owns final responsibility review, risk approval, and policy design.
- Do not modify production deployment or secrets without explicit production approval.
- CLI access must go through Tool Broker / Sandbox / Policy Gate.

## Required Checks

Run checks according to impact:

- Frontend: lint / typecheck / tests / build for `apps/web-console/`
- Backend: compile / unit / API tests for `apps/api-server/` and `crates/`
- ML service: Python tests for `apps/ml-service/`
- Deployment: manifest / K8S validation for `infra/k8s/staging/`
- Full validation: use repo CI or `scripts/ci/check_repo.sh` where applicable

Exact commands must be confirmed from the repo and CI configuration before execution.

## Stop and Ask

Stop and request human approval before:

- Editing GitLab CI / runner / workflow configuration
- Editing `infra/k8s/`
- Touching secrets, credentials, production data, or customer private data
- Changing auth, permission, scoring, audit, or deployment behavior
- Making broad refactors outside the issue scope
