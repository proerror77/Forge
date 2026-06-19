# AI-Assisted SDLC SOP

## 1. Intake

Every task starts from an issue or PRD-lite.

Required fields:

- goal
- scope
- acceptance criteria
- impacted repo / module
- risk
- expected tests

## 2. Planning

Before code changes, create an Agent Plan.

The plan must identify:

- affected files
- affected modules
- test plan
- CI/CD impact
- approval requirements
- rollback approach

## 3. Implementation

- Work on a feature / fix / agent branch.
- Keep changes scoped.
- Do not mix unrelated refactors.
- Do not touch secrets or production data.

## 4. Validation

Run component-aware validation:

- frontend changes -> frontend checks
- backend changes -> backend checks
- API changes -> contract checks
- deployment changes -> deployment validation
- release / main -> full validation

## 5. Review

Open MR / PR with:

- linked issue
- Agent Plan
- change summary
- test results
- CI/CD results
- risk and rollback
- Multica trace where applicable

## 6. Learn

After completion, update:

- templates
- `CLAUDE.md`
- `AGENTS.md`
- governance rules
- review gates

